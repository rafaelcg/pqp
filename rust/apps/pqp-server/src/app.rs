//! One request, from the socket to the answer: `handleApi` in Rust.
//!
//! Whatever this process cannot answer for certain, it gives to Node.
//!
//! The order of the gates is Node's and is part of the contract. Which refusal
//! somebody gets when two apply is something clients can see.

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::extract::{ConnectInfo, Request, State};
use axum::http::header::{self, HeaderMap, HeaderValue};
use axum::http::{Response, StatusCode};
use pqp_platform::auth::Verifier;
use pqp_platform::breaker::Breaker;
use pqp_platform::config::{Bucket, Config};
use pqp_platform::db::{Db, DbError};
use pqp_platform::drain::Drain;
use pqp_platform::error::ApiError;
use pqp_platform::event;
use pqp_platform::http::security_headers;
use pqp_platform::limiter::{RateLimiter, client_address};
use pqp_platform::metrics::Metrics;
use pqp_platform::pool_health::PoolHealth;
use serde::Serialize;
use serde_json::json;

use crate::forward::Nodes;
use crate::routes::{self, Handler, Route};
use crate::{identity, server_admin};

const READY_POSTGRES_TIMEOUT: Duration = Duration::from_secs(2);
const READY_BUDGET: Bucket = Bucket {
    capacity: 5.0,
    refill_per_second: 2.0,
};

pub struct App {
    pub config: Config,
    pub db: Arc<Db>,
    pub drain: Drain,
    pub pool_health: PoolHealth,
    /// Where a request goes that is not answered here. Without it, nowhere:
    /// that is the contract harness, which wants our own answer or a refusal.
    pub nodes: Option<Arc<Nodes>>,
    metrics: Metrics,
    verifier: Verifier,
    anonymous: RateLimiter,
    api: RateLimiter,
    ready: RateLimiter,
}

impl App {
    pub fn new(config: Config) -> Result<Self, String> {
        let breaker = Arc::new(Breaker::new(config.breaker_enabled));
        Ok(Self {
            db: Arc::new(Db::new(&config.database, breaker)?),
            drain: Drain::default(),
            pool_health: PoolHealth::default(),
            nodes: (!config.nodes.is_empty()).then(|| Arc::new(Nodes::new(&config.nodes))),
            metrics: Metrics::default(),
            verifier: Verifier::new(&config.auth)?,
            anonymous: RateLimiter::new(config.limits.anonymous),
            api: RateLimiter::new(config.limits.api),
            ready: RateLimiter::new(READY_BUDGET),
            config,
        })
    }

    fn address(&self, headers: &HeaderMap, socket: SocketAddr) -> String {
        let forwarded = headers
            .get_all("x-forwarded-for")
            .iter()
            .filter_map(|v| v.to_str().ok());
        client_address(
            forwarded,
            self.config.trusted_proxy_hops,
            socket.ip().to_canonical(),
        )
    }
}

pub async fn handle(
    State(app): State<Arc<App>>,
    ConnectInfo(socket): ConnectInfo<SocketAddr>,
    request: Request,
) -> Response<Body> {
    let started = Instant::now();
    let (label, response) = match request.uri().path() {
        "/health" => ("/health", health(&app)),
        "/ready" => ("/ready", ready(&app, request.headers(), socket).await),
        path => match routes::find(request.method().as_str(), path) {
            Some((route, params)) => {
                let params: Vec<String> = params.into_iter().map(str::to_owned).collect();
                let label = route.label;
                (label, api(&app, route, params, request, socket).await)
            }
            // Node owns this path, so a request for it here is a proxy sending
            // traffic to the wrong place. It is passed on, and never a 404: an
            // app that hears "not found" about a real server would believe it.
            None => ("not-ported", not_ported(&app, request).await),
        },
    };
    app.metrics
        .request(label, response.status().as_u16(), started.elapsed());
    response
}

pub async fn metrics(State(app): State<Arc<App>>) -> String {
    let mut text = app.metrics.render(app.db.stats(), &app.db.breaker);
    text.push_str("# TYPE pqp_node_healthy gauge\n");
    for (node, healthy) in app.nodes.iter().flat_map(|nodes| nodes.health()) {
        text.push_str(&format!(
            "pqp_node_healthy{{node=\"{node}\"}} {}\n",
            u8::from(healthy)
        ));
    }
    text
}

/// Gives the request to Node. `None` when there is no Node to give it to.
async fn forward(
    app: &App,
    label: &'static str,
    reason: &'static str,
    request: Request,
) -> Option<Response<Body>> {
    let nodes = app.nodes.as_ref()?;
    app.metrics.forwarded(label, reason);
    let origin = request.headers().get(header::ORIGIN).cloned();
    Some(nodes.send(request).await.unwrap_or_else(|failure| {
        event!("node.failed", route = label, reason = failure);
        let body = encode(&json!({ "error": "Service unavailable" }));
        let mut response = json_response(failure.status(), body);
        app.config
            .cors
            .headers(origin.as_ref(), response.headers_mut());
        response
    }))
}

/// Runs the request to its end even if the caller hangs up.
///
/// Node does that without trying: a handler is not cancelled when its socket
/// closes. Hyper drops the future, which would abandon a request between two
/// statements. Harmless for a read, and wrong the day the first write lands, so
/// the difference is closed here, once. It also turns a panic into a 500.
async fn api(
    app: &Arc<App>,
    route: &'static Route,
    params: Vec<String>,
    request: Request,
    socket: SocketAddr,
) -> Response<Body> {
    let origin = request.headers().get(header::ORIGIN).cloned();
    let is_read = request.method() == "GET";
    let work = tokio::spawn({
        let app = app.clone();
        let (preflight, headers) = (request.method() == "OPTIONS", request.headers().clone());
        async move {
            if preflight {
                return Ok(None);
            }
            answer(&app, route, &params, &headers, socket)
                .await
                .map(Some)
        }
    });
    let outcome = work.await.unwrap_or_else(|panic| {
        Err(Refusal::from(ApiError::Internal(format!(
            "handler panicked: {panic}"
        ))))
    });
    if let Err(refusal) = &outcome {
        refusal.log(route);
        if let Some(reason) = refusal.for_node(is_read)
            && app.nodes.is_some()
        {
            return forward(app, route.label, reason, request)
                .await
                .unwrap_or_else(|| empty(StatusCode::BAD_GATEWAY));
        }
    }

    let mut response = match outcome {
        Ok(None) => empty(StatusCode::NO_CONTENT),
        Ok(Some(body)) => json_response(StatusCode::OK, body),
        Err(refusal) => refusal.into_response(),
    };
    app.config
        .cors
        .headers(origin.as_ref(), response.headers_mut());
    response
}

struct Refusal {
    error: ApiError,
    retry_after: Option<u64>,
    /// Somebody this process cannot place. Node may know them.
    stranger: Option<&'static str>,
    /// The handler had begun, so a write may have taken effect.
    started: bool,
}

impl<E: Into<ApiError>> From<E> for Refusal {
    fn from(error: E) -> Self {
        Self {
            error: error.into(),
            retry_after: None,
            stranger: None,
            started: true,
        }
    }
}

impl Refusal {
    fn too_many(retry_after: u64) -> Self {
        Self {
            retry_after: Some(retry_after),
            ..ApiError::Refused(429, "Too many requests".into()).into()
        }
    }

    fn stranger(why: &'static str, error: ApiError) -> Self {
        Self {
            stranger: Some(why),
            started: false,
            ..error.into()
        }
    }

    /// Why Node should answer instead, if it should.
    ///
    /// A refusal we are sure of is final. So is a slow database: Node would ask
    /// the same one the same question. A database *we* cannot reach is not: that
    /// may be our problem alone, and when it is not, Node says so at once.
    /// A write that had begun is never handed on.
    fn for_node(&self, is_read: bool) -> Option<&'static str> {
        if self.stranger.is_some() {
            return self.stranger;
        }
        if self.started && !is_read {
            return None;
        }
        match self.error {
            ApiError::Internal(_) => Some("failed"),
            ApiError::DatabaseUnavailable => Some("database-unavailable"),
            ApiError::Refused(..) | ApiError::DatabaseSlow(_) => None,
        }
    }

    fn log(&self, route: &Route) {
        if let ApiError::Internal(reason) | ApiError::DatabaseSlow(reason) = &self.error {
            event!("http.internalError", route = route.label, reason = reason);
        }
    }

    fn into_response(self) -> Response<Body> {
        let (status, message, retry_after) = match self.error {
            ApiError::Refused(status, message) => (status, message, self.retry_after),
            ApiError::DatabaseUnavailable => (503, "database_unavailable".into(), Some(5)),
            ApiError::Internal(_) | ApiError::DatabaseSlow(_) => {
                (500, "Internal server error".into(), None)
            }
        };
        let status = StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
        let mut response = json_response(status, encode(&json!({ "error": message })));
        if let Some(seconds) = retry_after {
            response
                .headers_mut()
                .insert(header::RETRY_AFTER, seconds.into());
        }
        response
    }
}

async fn answer(
    app: &App,
    route: &Route,
    params: &[String],
    headers: &HeaderMap,
    socket: SocketAddr,
) -> Result<Vec<u8>, Refusal> {
    let address = app.address(headers, socket);
    app.anonymous
        .take(&format!("ip:{address}"))
        .map_err(Refusal::too_many)?;

    let authorization = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok());
    let unresolved = || ApiError::Refused(503, "Authentication temporarily unavailable".into());
    let clerk_id = app
        .verifier
        .clerk_id(authorization)
        .await
        .map_err(|_| Refusal::stranger("no-keys", unresolved()))?
        // Not a Clerk token we accept. It may still be a character's.
        .ok_or_else(|| Refusal::stranger("token", ApiError::Refused(401, "Unauthorized".into())))?;
    let account = match identity::load(&app.db, &clerk_id).await {
        Ok(Some(account)) => account,
        // A valid token for an account Node has not created yet. Saying 401
        // would sign a new person out in the middle of signing up.
        Ok(None) => {
            event!("auth.unknownAccount");
            return Err(Refusal::stranger("unknown-account", unresolved()));
        }
        Err(DbError::Unavailable) => {
            let error = ApiError::DatabaseUnavailable;
            return Err(Refusal::stranger("database-unavailable", error));
        }
        Err(error) => {
            event!("auth.resolveFailed", reason = error);
            let slow = matches!(ApiError::from(error), ApiError::DatabaseSlow(_));
            return Err(Refusal {
                stranger: (!slow).then_some("failed"),
                ..unresolved().into()
            });
        }
    };

    app.api
        .take(&format!("user:{}", account.id))
        .map_err(Refusal::too_many)?;
    if let Some(message) = account.age_gate.refusal() {
        return Err(ApiError::forbidden(message).into());
    }

    let id = |index: usize| routes::id(params.get(index).map_or("", String::as_str));
    let (db, user) = (&*app.db, account.id);
    Ok(match route.handler {
        Handler::Roles => encode(&server_admin::roles(db, user, id(0)?).await?),
        Handler::Invites => encode(&server_admin::invites(db, user, id(0)?).await?),
        Handler::Bans => encode(&server_admin::bans(db, user, id(0)?).await?),
    })
}

/// Is this process alive and staying? Nothing about Postgres, ever: the proxy
/// routes on this answer, and a database outage is not a reason to stop
/// sending traffic to a process that can still explain itself (pitfall 17).
fn health(app: &App) -> Response<Body> {
    #[derive(Serialize)]
    struct Draining {
        ok: bool,
        error: &'static str,
    }
    #[derive(Serialize)]
    struct Health<'a> {
        ok: bool,
        version: &'a str,
    }
    if app.drain.is_draining() {
        let body = encode(&Draining {
            ok: false,
            error: "draining",
        });
        return json_response(StatusCode::SERVICE_UNAVAILABLE, body);
    }
    json_response(
        StatusCode::OK,
        encode(&Health {
            ok: true,
            version: &app.config.version,
        }),
    )
}

/// Can this process do its job? For monitors and deploy checks.
async fn ready(app: &App, headers: &HeaderMap, socket: SocketAddr) -> Response<Body> {
    if let Err(seconds) = app.ready.take(&app.address(headers, socket)) {
        let body = json!({ "error": "Too many requests" });
        let mut response = json_response(StatusCode::TOO_MANY_REQUESTS, encode(&body));
        response
            .headers_mut()
            .insert(header::RETRY_AFTER, seconds.into());
        return response;
    }

    #[derive(Serialize)]
    struct Postgres {
        ok: bool,
        ms: u64,
    }
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Pool {
        ok: bool,
        in_use: usize,
        max: usize,
        queued: usize,
    }
    #[derive(Serialize)]
    struct Skipped {
        ok: bool,
        skipped: bool,
    }
    /// Same keys as Node, so one monitor reads both. What this process does
    /// not use yet is skipped, which is Node's word for "not configured".
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Checks {
        postgres: Postgres,
        pool: Pool,
        livekit: Skipped,
        storage: Skipped,
        live_hls: Skipped,
    }
    #[derive(Serialize)]
    struct Ready<'a> {
        ok: bool,
        checks: Checks,
        version: &'a str,
    }

    let started = Instant::now();
    let ping = tokio::time::timeout(READY_POSTGRES_TIMEOUT, app.db.ping()).await;
    let postgres = Postgres {
        ok: matches!(ping, Ok(Ok(()))),
        ms: started.elapsed().as_millis() as u64,
    };
    let stats = app.db.stats();
    let pool = Pool {
        ok: app.pool_health.sample(Instant::now(), stats),
        in_use: stats.in_use,
        max: stats.max,
        queued: stats.waiting,
    };
    let ok = postgres.ok && pool.ok;
    let skipped = || Skipped {
        ok: true,
        skipped: true,
    };
    let checks = Checks {
        postgres,
        pool,
        livekit: skipped(),
        storage: skipped(),
        live_hls: skipped(),
    };
    let status = if ok {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };
    json_response(
        status,
        encode(&Ready {
            ok,
            checks,
            version: &app.config.version,
        }),
    )
}

async fn not_ported(app: &App, request: Request) -> Response<Body> {
    // A socket is not a request that can be passed on, and none is due here.
    let is_socket = request.headers().contains_key(header::UPGRADE);
    let (method, path) = (request.method().clone(), request.uri().path().to_owned());
    if !is_socket && let Some(response) = forward(app, "not-ported", "not-ported", request).await {
        return response;
    }
    event!("http.notPorted", method = method, path = path);
    let body = encode(&json!({ "error": "not_ported" }));
    json_response(StatusCode::NOT_IMPLEMENTED, body)
}

/// These types hold strings, numbers and lists, which always serialize.
///
/// Give it a struct whenever there is more than one key: `json!` sorts them,
/// and the order is part of what clients and `ETag`s see.
fn encode(value: &impl Serialize) -> Vec<u8> {
    serde_json::to_vec(value).unwrap_or_default()
}

fn json_response(status: StatusCode, body: Vec<u8>) -> Response<Body> {
    let mut response = empty(status);
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    // Hyper adds Content-Length: the body is one buffer.
    *response.body_mut() = body.into();
    response
}

fn empty(status: StatusCode) -> Response<Body> {
    let mut response = Response::new(Body::empty());
    *response.status_mut() = status;
    security_headers(response.headers_mut());
    response
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_write_that_had_begun_is_never_handed_on() {
        let broke = || Refusal::from(ApiError::Internal("bug".into()));
        assert_eq!(broke().for_node(true), Some("failed"));
        assert_eq!(broke().for_node(false), None);
        // Nothing had begun: Node may take it, whatever it is.
        let who = Refusal::stranger("token", ApiError::Refused(401, "Unauthorized".into()));
        assert_eq!(who.for_node(false), Some("token"));
    }

    #[test]
    fn an_answer_we_are_sure_of_stays_ours_and_a_slow_database_is_not_asked_twice() {
        for error in [
            ApiError::not_found("Server not found"),
            ApiError::forbidden("No"),
            ApiError::DatabaseSlow("no reply".into()),
        ] {
            assert_eq!(Refusal::from(error).for_node(true), None);
        }
        let away = Refusal::from(ApiError::DatabaseUnavailable);
        assert_eq!(away.for_node(true), Some("database-unavailable"));
    }
}
