//! Handing a request to the Node API and its answer back, unchanged.
//!
//! Three rules.
//!
//! 1. **What Node sees is what the proxy sent.** Every header goes through as it
//!    came, `X-Forwarded-For` included: the proxy has already put the person's
//!    address in it once, and Node counts entries from the right. Only the
//!    headers about the connection itself stay behind.
//! 2. **A write is sent once.** It moves on to the other Node only while no Node
//!    has accepted a connection for it. After that nobody can say whether it
//!    took effect, and the caller hears that it failed. A read may be asked again.
//! 3. **No wait without a bound** for an answer to begin. The bound includes
//!    sending the request. The answer's body then takes as long as it takes, as
//!    it does behind the proxy today.
//!
//! Each request gets a connection of its own. A kept one can be closed by Node
//! at the moment it is used, and then rule 2 has no answer. Node closes first
//! (`Connection: close`), so no local ports pile up. The cost is a handshake
//! inside one machine; add a pool for reads if that is ever worth measuring.

use std::fmt;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::Duration;

use axum::body::{Body, HttpBody};
use axum::http::header::{self, HeaderMap, HeaderName, HeaderValue};
use axum::http::{Method, Request, Response, StatusCode, Uri, Version};
use hyper::client::conn::http1;
use hyper_util::rt::TokioIo;
use pqp_platform::event;
use tokio::net::TcpStream;
use tokio::time::{Instant, sleep, timeout};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(2);
/// How long to go on looking for a Node that accepts a connection. Caddy's
/// `lb_try_duration`, for the same reason: a replica that is being replaced.
const SEARCH: Duration = Duration::from_secs(5);
const SEARCH_PAUSE: Duration = Duration::from_millis(250);
/// Until the first byte of the answer. Longer than Node's own bound on a query.
const READ_TIMEOUT: Duration = Duration::from_secs(20);
const WRITE_TIMEOUT: Duration = Duration::from_secs(120);
const HEALTH_INTERVAL: Duration = Duration::from_secs(2);

/// Headers about this connection and not about the request (RFC 9110, 7.6.1).
const HOP_BY_HOP: [HeaderName; 8] = [
    header::CONNECTION,
    HeaderName::from_static("keep-alive"),
    HeaderName::from_static("proxy-connection"),
    header::TE,
    header::TRAILER,
    header::TRANSFER_ENCODING,
    header::UPGRADE,
    // Answered by our own listener when the body is first read.
    header::EXPECT,
];

struct Node {
    /// `host:port`, resolved at every connection: a replaced container comes
    /// back under the same name with another address.
    address: String,
    healthy: AtomicBool,
}

pub struct Nodes {
    nodes: Vec<Node>,
    next: AtomicUsize,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Failure {
    /// No Node accepted a connection. Nothing was sent.
    Unreachable,
    /// Sent, and no answer came.
    Lost(&'static str),
}

impl Failure {
    pub fn status(&self) -> StatusCode {
        match self {
            Self::Lost("timeout") => StatusCode::GATEWAY_TIMEOUT,
            _ => StatusCode::BAD_GATEWAY,
        }
    }
}

impl fmt::Display for Failure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unreachable => f.write_str("unreachable"),
            Self::Lost(why) => write!(f, "lost: {why}"),
        }
    }
}

impl Nodes {
    pub fn new(addresses: &[String]) -> Self {
        let node = |address: &String| Node {
            address: address.clone(),
            healthy: AtomicBool::new(true),
        };
        Self {
            nodes: addresses.iter().map(node).collect(),
            next: AtomicUsize::new(0),
        }
    }

    pub async fn send(&self, request: Request<Body>) -> Result<Response<Body>, Failure> {
        let (mut parts, body) = request.into_parts();
        strip_hop_by_hop(&mut parts.headers);
        parts
            .headers
            .insert(header::CONNECTION, HeaderValue::from_static("close"));
        parts.version = Version::HTTP_11;
        parts.uri = origin_form(&parts.uri);

        let safe = matches!(parts.method, Method::GET | Method::HEAD | Method::OPTIONS);
        let mut last = Failure::Unreachable;
        if safe && body.is_end_stream() {
            let give_up = Instant::now() + SEARCH;
            loop {
                for node in self.in_order() {
                    let request = Request::from_parts(parts.clone(), Body::empty());
                    let Some(connection) = node.connect().await else {
                        continue;
                    };
                    match exchange(connection, request, READ_TIMEOUT).await {
                        Ok(response) => return Ok(response),
                        Err(failure) => {
                            node.healthy.store(false, Ordering::Relaxed);
                            last = failure;
                        }
                    }
                }
                if Instant::now() >= give_up {
                    return Err(last);
                }
                sleep(SEARCH_PAUSE).await;
            }
        }

        let connection = self.connect().await.ok_or(Failure::Unreachable)?;
        let request = Request::from_parts(parts, body);
        exchange(connection, request, WRITE_TIMEOUT).await
    }

    async fn connect(&self) -> Option<TcpStream> {
        let give_up = Instant::now() + SEARCH;
        loop {
            for node in self.in_order() {
                if let Some(connection) = node.connect().await {
                    return Some(connection);
                }
            }
            if Instant::now() >= give_up {
                return None;
            }
            sleep(SEARCH_PAUSE).await;
        }
    }

    /// Takes turns, the healthy ones first. An unhealthy Node is still asked
    /// when there is nobody else: `/health` can be wrong and a try is cheap.
    fn in_order(&self) -> Vec<&Node> {
        let turn = self.next.fetch_add(1, Ordering::Relaxed) % self.nodes.len().max(1);
        let mut nodes: Vec<_> = self.nodes[turn..]
            .iter()
            .chain(&self.nodes[..turn])
            .collect();
        nodes.sort_by_key(|node| !node.healthy.load(Ordering::Relaxed));
        nodes
    }

    /// Asks every Node's `/health`, for ever. It is how a Node that accepts
    /// connections and answers nothing stops being chosen.
    pub async fn watch(self: Arc<Self>) {
        let mut ticks = tokio::time::interval(HEALTH_INTERVAL);
        loop {
            ticks.tick().await;
            for node in &self.nodes {
                let healthy = node.is_healthy().await;
                if node.healthy.swap(healthy, Ordering::Relaxed) != healthy {
                    event!("node.health", node = node.address, healthy = healthy);
                }
            }
        }
    }

    pub fn health(&self) -> impl Iterator<Item = (&str, bool)> {
        self.nodes
            .iter()
            .map(|node| (&*node.address, node.healthy.load(Ordering::Relaxed)))
    }
}

impl Node {
    async fn connect(&self) -> Option<TcpStream> {
        match timeout(CONNECT_TIMEOUT, TcpStream::connect(&self.address)).await {
            Ok(Ok(stream)) => {
                let _ = stream.set_nodelay(true);
                Some(stream)
            }
            _ => {
                self.healthy.store(false, Ordering::Relaxed);
                None
            }
        }
    }

    async fn is_healthy(&self) -> bool {
        let Some(connection) = self.connect().await else {
            return false;
        };
        let request = Request::builder()
            .uri("/health")
            .header(header::HOST, &self.address)
            .header(header::CONNECTION, "close")
            .body(Body::empty());
        match request {
            Ok(request) => exchange(connection, request, CONNECT_TIMEOUT)
                .await
                .is_ok_and(|response| response.status().is_success()),
            Err(_) => false,
        }
    }
}

async fn exchange(
    connection: TcpStream,
    request: Request<Body>,
    patience: Duration,
) -> Result<Response<Body>, Failure> {
    let answer = async {
        let (mut sender, connection) = http1::handshake(TokioIo::new(connection)).await?;
        // Ends with the exchange: when the answer has been read, or when either
        // half of this is dropped because the caller went away.
        tokio::spawn(connection);
        sender.send_request(request).await
    };
    match timeout(patience, answer).await {
        Ok(Ok(response)) => {
            let mut response = response.map(Body::new);
            strip_hop_by_hop(response.headers_mut());
            Ok(response)
        }
        Ok(Err(_)) => Err(Failure::Lost("connection closed")),
        Err(_) => Err(Failure::Lost("timeout")),
    }
}

fn strip_hop_by_hop(headers: &mut HeaderMap) {
    let named: Vec<HeaderName> = headers
        .get_all(header::CONNECTION)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .filter_map(|name| name.trim().parse().ok())
        .collect();
    for name in HOP_BY_HOP.iter().chain(&named) {
        headers.remove(name);
    }
}

fn origin_form(uri: &Uri) -> Uri {
    uri.path_and_query()
        .and_then(|path| Uri::builder().path_and_query(path.clone()).build().ok())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests;
