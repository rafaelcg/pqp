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
//!    took effect, and the caller hears that it failed. A read may be asked
//!    again, once of each Node.
//! 3. **No wait without a bound** for an answer to begin. The bound includes
//!    sending the request. The answer's body then takes as long as it takes, as
//!    it does behind the proxy today.
//!
//! Connections are kept for reads only. Node can close a kept one at the very
//! moment it is used, and then nobody can say whether it saw the request: a read
//! is asked again on a new connection, and a write would break rule 2, so each
//! write gets a connection of its own. One per read as well would leave a closed
//! connection behind for every request, for half a minute or more, and the
//! kernel clearing those away by the thousand holds up everybody's traffic.

use std::fmt;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use axum::body::{Body, HttpBody};
use axum::http::header::{self, HeaderMap, HeaderName, HeaderValue};
use axum::http::{Method, Request, Response, StatusCode, Uri, Version};
use hyper::client::conn::http1::{self, SendRequest};
use hyper_util::rt::TokioIo;
use pqp_platform::{drain, event};
use tokio::net::TcpStream;
use tokio::time::{Instant, sleep, timeout};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(2);
/// How long to go on looking for a Node that accepts a connection. Caddy's
/// `lb_try_duration`, for the same reason: a replica that is being replaced.
const SEARCH: Duration = Duration::from_secs(5);
const SEARCH_PAUSE: Duration = Duration::from_millis(250);
/// Until the first byte of the answer. Caddy sets no such bound for Node, and
/// Cloudflare gives up after 100 seconds: it ends a wait nobody is left in, and
/// never cuts off a Node that is only slow.
const ANSWER_TIMEOUT: Duration = Duration::from_secs(120);
/// Below the time between `/health` turning red and the first connection being
/// closed, as in the Caddyfile: a Node that is leaving has to be noticed first.
const HEALTH_INTERVAL: Duration = Duration::from_secs(1);
const _: () = assert!(HEALTH_INTERVAL.as_millis() < drain::SETTLE.as_millis());
/// How long a connection is kept with nothing to do. `server/src/index.ts` does
/// not set `keepAliveTimeout`, so Node closes them after its default, 5 seconds.
/// We have to be the ones who let go first.
const KEPT_FOR: Duration = Duration::from_secs(3);
const KEPT_PER_NODE: usize = 64;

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
    /// Ready for another read, the latest used last.
    kept: Mutex<Vec<Kept>>,
}

struct Kept {
    sender: SendRequest<Body>,
    since: Instant,
}

pub struct Nodes {
    nodes: Vec<Arc<Node>>,
    next: AtomicUsize,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Failure {
    /// No Node accepted a connection. Nothing was sent.
    Unreachable,
    /// Sent, and no answer came.
    Lost(&'static str),
}

const CLOSED: &str = "connection closed";
const TIMEOUT: &str = "timeout";

impl Failure {
    pub fn status(&self) -> StatusCode {
        match self {
            Self::Lost(TIMEOUT) => StatusCode::GATEWAY_TIMEOUT,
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
        let node = |address: &String| {
            Arc::new(Node {
                address: address.clone(),
                healthy: AtomicBool::new(true),
                kept: Mutex::default(),
            })
        };
        Self {
            nodes: addresses.iter().map(node).collect(),
            next: AtomicUsize::new(0),
        }
    }

    pub async fn send(&self, request: Request<Body>) -> Result<Response<Body>, Failure> {
        let (mut parts, body) = request.into_parts();
        strip_hop_by_hop(&mut parts.headers);
        parts.version = Version::HTTP_11;
        parts.uri = origin_form(&parts.uri);

        let safe = matches!(parts.method, Method::GET | Method::HEAD | Method::OPTIONS);
        let mut last = Failure::Unreachable;
        if safe && body.is_end_stream() {
            let give_up = Instant::now() + SEARCH;
            // Who has been given it on a new connection and failed. Looking for
            // a Node goes on for a while, asking one does not: a request that
            // brings a Node down must not be handed round until none is left.
            let mut asked: Vec<&Arc<Node>> = Vec::new();
            loop {
                for node in self.in_order() {
                    if asked.iter().any(|one| Arc::ptr_eq(one, node)) {
                        continue;
                    }
                    let request = || Request::from_parts(parts.clone(), Body::empty());
                    if let Some(kept) = node.take_kept() {
                        match node.read(kept, request()).await {
                            Ok(response) => return Ok(response),
                            // Closed while it was idle, most likely. That says
                            // nothing about this Node: a new connection will.
                            Err(Failure::Lost(CLOSED)) => {}
                            Err(failure) => {
                                node.set_healthy(false);
                                return Err(failure);
                            }
                        }
                    }
                    let Some(connection) = node.connect().await else {
                        continue;
                    };
                    let answer = match open(connection).await {
                        Ok(sender) => node.read(sender, request()).await,
                        Err(failure) => Err(failure),
                    };
                    match answer {
                        Ok(response) => return Ok(response),
                        Err(failure) => {
                            node.set_healthy(false);
                            // Minutes have gone by. Nobody is waiting any more.
                            if failure == Failure::Lost(TIMEOUT) {
                                return Err(failure);
                            }
                            last = failure;
                            asked.push(node);
                        }
                    }
                }
                if asked.len() == self.nodes.len() || Instant::now() >= give_up {
                    return Err(last);
                }
                sleep(SEARCH_PAUSE).await;
            }
        }

        let connection = self.connect().await.ok_or(Failure::Unreachable)?;
        exchange(connection, Request::from_parts(parts, body), ANSWER_TIMEOUT).await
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
    fn in_order(&self) -> Vec<&Arc<Node>> {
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
                if node.set_healthy(healthy) != healthy {
                    event!("node.health", node = node.address, healthy = healthy);
                }
                node.drop_stale();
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
                self.set_healthy(false);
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
            .body(Body::empty());
        match request {
            Ok(request) => exchange(connection, request, CONNECT_TIMEOUT)
                .await
                .is_ok_and(|response| response.status().is_success()),
            Err(_) => false,
        }
    }

    /// Returns what it was. Whatever is kept to a Node that is going away, or
    /// gone, is let go of.
    fn set_healthy(&self, healthy: bool) -> bool {
        let before = self.healthy.swap(healthy, Ordering::Relaxed);
        if !healthy {
            self.kept().clear();
        }
        before
    }

    fn kept(&self) -> std::sync::MutexGuard<'_, Vec<Kept>> {
        self.kept.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn take_kept(&self) -> Option<SendRequest<Body>> {
        let mut kept = self.kept();
        while let Some(Kept { sender, since }) = kept.pop() {
            if since.elapsed() < KEPT_FOR && sender.is_ready() {
                return Some(sender);
            }
        }
        None
    }

    fn drop_stale(&self) {
        self.kept()
            .retain(|one| one.since.elapsed() < KEPT_FOR && one.sender.is_ready());
    }

    /// Asks, and keeps the connection once the whole answer has been read.
    async fn read(
        self: &Arc<Self>,
        mut sender: SendRequest<Body>,
        request: Request<Body>,
    ) -> Result<Response<Body>, Failure> {
        let response = ask(&mut sender, request, ANSWER_TIMEOUT).await?;
        let node = self.clone();
        tokio::spawn(async move {
            // An error when Node said it would close, or when the caller went
            // away in the middle of the answer.
            if sender.ready().await.is_err() {
                return;
            }
            let mut kept = node.kept();
            // Looked at under the lock, or one could slip in after the rest
            // were let go of.
            if node.healthy.load(Ordering::Relaxed) && kept.len() < KEPT_PER_NODE {
                let since = Instant::now();
                kept.push(Kept { sender, since });
            }
        });
        Ok(response)
    }
}

async fn open(connection: TcpStream) -> Result<SendRequest<Body>, Failure> {
    let (sender, connection) = http1::handshake(TokioIo::new(connection))
        .await
        .map_err(|_| Failure::Lost(CLOSED))?;
    // Ends when Node closes it, or when the sender and the answer are both
    // finished with or dropped, because the caller went away.
    tokio::spawn(connection);
    Ok(sender)
}

/// One request on a connection of its own.
async fn exchange(
    connection: TcpStream,
    mut request: Request<Body>,
    patience: Duration,
) -> Result<Response<Body>, Failure> {
    // Node closes first, so the port is free again on our side.
    request
        .headers_mut()
        .insert(header::CONNECTION, HeaderValue::from_static("close"));
    ask(&mut open(connection).await?, request, patience).await
}

async fn ask(
    sender: &mut SendRequest<Body>,
    request: Request<Body>,
    patience: Duration,
) -> Result<Response<Body>, Failure> {
    match timeout(patience, sender.send_request(request)).await {
        Ok(Ok(response)) => {
            let mut response = response.map(Body::new);
            strip_hop_by_hop(response.headers_mut());
            Ok(response)
        }
        Ok(Err(_)) => Err(Failure::Lost(CLOSED)),
        Err(_) => Err(Failure::Lost(TIMEOUT)),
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
