//! One request, from the socket to the answer: `handleApi` in Rust.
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
            // Never a 404. Node owns this path, so a request for it here is a
            // proxy sending traffic to the wrong place, and an app that hears
            // "not found" about a real server would believe it.
            None => {
                event!("http.notPorted", method = request.method(), path = path);
                ("not-ported", not_ported())
            }
        },
    };
    app.metrics
        .request(label, response.status().as_u16(), started.elapsed());
    response
}

pub async fn metrics(State(app): State<Arc<App>>) -> String {
    app.metrics.render(app.db.stats(), &app.db.breaker)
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
    let (parts, _) = request.into_parts();
    let origin = parts.headers.get(header::ORIGIN).cloned();
    let work = tokio::spawn({
        let app = app.clone();
        async move {
            if parts.method == "OPTIONS" {
                return Ok(None);
            }
            answer(&app, route, &params, &parts.headers, socket)
                .await
                .map(Some)
        }
    });
    let outcome = work.await.unwrap_or_else(|panic| {
        Err(Refusal::from(ApiError::Internal(format!(
            "handler panicked: {panic}"
        ))))
    });

    let mut response = match outcome {
        Ok(None) => empty(StatusCode::NO_CONTENT),
        Ok(Some(body)) => json_response(StatusCode::OK, body),
        Err(refusal) => refusal.into_response(route),
    };
    app.config
        .cors
        .headers(origin.as_ref(), response.headers_mut());
    response
}

struct Refusal {
    error: ApiError,
    retry_after: Option<u64>,
}

impl<E: Into<ApiError>> From<E> for Refusal {
    fn from(error: E) -> Self {
        Self {
            error: error.into(),
            retry_after: None,
        }
    }
}

impl Refusal {
    fn too_many(retry_after: u64) -> Self {
        Self {
            error: ApiError::Refused(429, "Too many requests".into()),
            retry_after: Some(retry_after),
        }
    }

    fn into_response(self, route: &Route) -> Response<Body> {
        let (status, message, retry_after) = match self.error {
            ApiError::Refused(status, message) => (status, message, self.retry_after),
            ApiError::DatabaseUnavailable => (503, "database_unavailable".into(), Some(5)),
            ApiError::Internal(reason) => {
                event!("http.internalError", route = route.label, reason = reason);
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
    let unauthorized = || ApiError::Refused(401, "Unauthorized".into());
    let clerk_id = app
        .verifier
        .clerk_id(authorization)
        .await
        .ok_or_else(unauthorized)?;
    let unresolved = || ApiError::Refused(503, "Authentication temporarily unavailable".into());
    let account = match identity::load(&app.db, &clerk_id).await {
        Ok(Some(account)) => account,
        // A valid token for an account Node has not created yet. Saying 401
        // would sign a new person out in the middle of signing up.
        Ok(None) => {
            event!("auth.unknownAccount");
            return Err(unresolved().into());
        }
        Err(DbError::Unavailable) => return Err(DbError::Unavailable.into()),
        Err(error) => {
            event!("auth.resolveFailed", reason = error);
            return Err(unresolved().into());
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

fn not_ported() -> Response<Body> {
    json_response(
        StatusCode::NOT_IMPLEMENTED,
        encode(&json!({ "error": "not_ported" })),
    )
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
