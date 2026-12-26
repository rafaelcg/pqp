//! One request, from the socket to the answer: `handleApi` in Rust.
//!
//! Whatever this process cannot answer for certain, it gives to Node.
//!
//! The order of the gates is Node's and is part of the contract. Which refusal
//! somebody gets when two apply is something clients can see.
//!
//! # Time, and who asks Node
//!
//! Caddy gives this process five seconds to begin an answer and then asks Node
//! itself, which is what saves everybody when this process hangs. So:
//!
//! - Our own answer has [`OWN_ANSWER`], everything included. After that the
//!   statement is stopped and Node is asked, through a gate ([`AT_NODE`]).
//! - Node's answer may take longer than five seconds, as it may today. A read
//!   that is Node's goes back to Caddy at once ([`Next::Node`]), which asks Node
//!   the way it asks for everything else: once, and for as long as it takes.
//! - Where we have to talk to Node ourselves, Caddy asks us again without the
//!   five seconds ([`Next::Again`]): to compare the two answers in shadow, and
//!   to keep that gate while our database is slow or away.
//!
//! A proxy that does not say which of the two it is doing gets everything from
//! here, Node's answers included.

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::body::{Body, Bytes};
use axum::extract::{ConnectInfo, Request, State};
use axum::http::header::{self, HeaderMap, HeaderValue};
use axum::http::{Response, StatusCode};
use pqp_platform::auth::Verifier;
use pqp_platform::breaker::Breaker;
use pqp_platform::bus::Bus;
use pqp_platform::config::{Bucket, Config};
use pqp_platform::db::{Db, DbError};
use pqp_platform::drain::Drain;
use pqp_platform::error::ApiError;
use pqp_platform::event;
use pqp_platform::flags::{Flag, Flags};
use pqp_platform::http::security_headers;
use pqp_platform::limiter::{RateLimiter, client_address};
use pqp_platform::metrics::Metrics;
use pqp_platform::pool_health::PoolHealth;
use serde::Serialize;
use serde_json::json;
use tokio::sync::Semaphore;

use crate::accounts::Accounts;
use crate::forward::Nodes;
use crate::gate::Gate;
use crate::identity::Account;
use crate::routes::{self, Handler, Route};
use crate::{config_reads, membership, server_admin, shadow};

const READY_POSTGRES_TIMEOUT: Duration = Duration::from_secs(2);
const READY_BUDGET: Bucket = Bucket {
    capacity: 5.0,
    refill_per_second: 2.0,
};

/// Shadow comparisons at once. One more than this is skipped and counted: they
/// use the same connections as real requests and must never crowd them out.
const COMPARISONS: usize = 2;

/// These reads take milliseconds. The worst we could make on a healthy database,
/// 20,000 bans on eight cold connections at once, took 0.2 s, and about 1.2 s
/// with 0.3 s added to every reply. Shorter would send busy but healthy reads to
/// a gate that holds four; longer is only a longer wait before Node is asked.
const OWN_ANSWER: Duration = Duration::from_secs(2);

/// Requests at Node at once because our database did not answer in time or is
/// away. If only we lost it, Node answers in milliseconds and these are plenty.
///
/// If everybody lost it, this number is what bounds the damage. Our statement
/// was cancelled first, so that Postgres is not asked twice at once, but a
/// database that says nothing cannot confirm that. At worst it then has four
/// questions of ours a second time, whatever the number of people waiting.
const AT_NODE: usize = 4;

/// Our database, slow or gone. Which of the two is in the log.
const DATABASE_AWAY: &str = "database-unavailable";

/// Set by the proxy, over whatever the caller sent. The Caddyfile has both sides.
const PROXY: &str = "x-pqp-proxy";
const NEXT: &str = "x-pqp-next";

#[derive(Clone, Copy, PartialEq, Eq)]
enum Hop {
    /// Not Caddy, or a Caddyfile from before this.
    Only,
    First,
    Again,
}

impl Hop {
    fn take(headers: &mut HeaderMap) -> Self {
        match headers.remove(PROXY).as_ref().map(HeaderValue::as_bytes) {
            Some(b"first") => Self::First,
            Some(b"again") => Self::Again,
            _ => Self::Only,
        }
    }
}

/// What the proxy is to do instead of delivering this answer.
enum Next {
    Node,
    Again,
}

impl Next {
    fn into_response(self) -> Response<Body> {
        let next = match self {
            Self::Node => "node",
            Self::Again => "again",
        };
        let mut response = empty(StatusCode::MISDIRECTED_REQUEST);
        response
            .headers_mut()
            .insert(NEXT, HeaderValue::from_static(next));
        response
    }
}

/// The switches of what has moved, and the flags that are themselves an answer.
fn flags() -> Vec<Flag> {
    let groups = routes::GROUPS.iter();
    groups
        .flat_map(|group| [group.live, group.shadow])
        .chain(config_reads::FLAGS)
        .collect()
}

pub struct App {
    pub config: Config,
    pub db: Arc<Db>,
    pub drain: Drain,
    pub pool_health: PoolHealth,
    /// Where a request goes that is not answered here. Without it, nowhere:
    /// that is the contract harness, which wants our own answer or a refusal.
    pub nodes: Option<Arc<Nodes>>,
    pub flags: Flags,
    pub bus: Bus,
    pub metrics: Metrics,
    pub accounts: Arc<Accounts>,
    comparing: Arc<Semaphore>,
    at_node: Gate,
    verifier: Verifier,
    anonymous: RateLimiter,
    api: RateLimiter,
    ready: RateLimiter,
}

impl App {
    pub fn new(config: Config) -> Result<Self, String> {
        let breaker = Arc::new(Breaker::new(config.breaker_enabled));
        let db = Arc::new(Db::new(&config.database, breaker)?);
        Ok(Self {
            accounts: Arc::new(Accounts::new(db.clone(), config.bus_enabled)),
            db,
            drain: Drain::default(),
            pool_health: PoolHealth::default(),
            nodes: (!config.nodes.is_empty()).then(|| Arc::new(Nodes::new(&config.nodes))),
            flags: Flags::new(&flags(), config.flags_every, |name| {
                std::env::var(name).ok()
            }),
            bus: Bus::default(),
            comparing: Arc::new(Semaphore::new(COMPARISONS)),
            at_node: Gate::new(AT_NODE),
            metrics: Metrics::default(),
            verifier: Verifier::new(&config.auth)?,
            anonymous: RateLimiter::new(config.limits.anonymous),
            api: RateLimiter::new(config.limits.api),
            ready: RateLimiter::new(READY_BUDGET),
            config,
        })
    }

    fn respond(
        &self,
        outcome: Result<Response<Body>, Refusal>,
        origin: Option<&HeaderValue>,
    ) -> Response<Body> {
        let mut response = outcome.unwrap_or_else(Refusal::into_response);
        self.config.cors.headers(origin, response.headers_mut());
        response
    }

    /// Node was needed and could not be had.
    fn unavailable(&self, status: StatusCode, origin: Option<&HeaderValue>) -> Response<Body> {
        let body = encode(&json!({ "error": "Service unavailable" }));
        self.respond(Ok(json_response(status, body)), origin)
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
    // It comes back in a moment, and is counted then.
    if response
        .headers()
        .get(NEXT)
        .is_none_or(|next| next != "again")
    {
        app.metrics
            .request(label, response.status().as_u16(), started.elapsed());
    }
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
    app.flags.render(&mut text);
    let (connected, frames) = (u8::from(app.bus.is_connected()), app.bus.frames());
    text.push_str(&format!(
        "# TYPE pqp_bus_connected gauge\npqp_bus_connected {connected}\n\
         # TYPE pqp_bus_frames_total counter\npqp_bus_frames_total {frames}\n"
    ));
    text
}

async fn forward(
    app: &App,
    nodes: &Nodes,
    label: &'static str,
    reason: &'static str,
    request: Request,
) -> Response<Body> {
    app.metrics.forwarded(label, reason);
    let origin = request.headers().get(header::ORIGIN).cloned();
    match nodes.send(request).await {
        Ok(response) => response,
        Err(failure) => {
            event!("node.failed", route = label, reason = failure);
            app.unavailable(failure.status(), origin.as_ref())
        }
    }
}

/// A request for a route that has moved: ours, Node's, or Node's with ours
/// worked out beside it.
async fn api(
    app: &Arc<App>,
    route: &'static Route,
    params: Vec<String>,
    mut request: Request,
    socket: SocketAddr,
) -> Response<Body> {
    let hop = Hop::take(request.headers_mut());
    let ask = Ask::new(&request, params, socket);
    let Some(nodes) = &app.nodes else {
        let origin = ask.origin();
        let outcome = own(app, route, ask, Limits::Apply).await;
        return app.respond(outcome, origin.as_ref());
    };
    let is_read = request.method() == "GET";
    // A route that is about a server names it first. An id that is not one
    // cannot have a row of its own, and follows the global answer.
    let server = ask.params.first().and_then(|raw| routes::id(raw).ok());
    let to_node = async |reason, request| {
        if is_read && hop == Hop::First {
            app.metrics.forwarded(route.label, reason);
            return Next::Node.into_response();
        }
        forward(app, nodes, route.label, reason, request).await
    };
    if !app.flags.is_on(&route.group.live, server) {
        return match is_read && app.flags.is_on(&route.group.shadow, server) {
            true if hop == Hop::First => Next::Again.into_response(),
            true => shadowed(app, nodes, route, ask, request).await,
            false => to_node("flag-off", request).await,
        };
    }
    if is_read && hop == Hop::Again {
        // Judged the first time, and it was our database.
        return sparingly(app, nodes, route, request).await;
    }
    let origin = ask.origin();
    let outcome = own(app, route, ask, Limits::Apply).await;
    let reason = outcome.as_ref().err().and_then(|r| r.for_node(is_read));
    match reason {
        Some(DATABASE_AWAY) if is_read && hop == Hop::First => Next::Again.into_response(),
        Some(DATABASE_AWAY) => sparingly(app, nodes, route, request).await,
        Some(reason) => to_node(reason, request).await,
        None => app.respond(outcome, origin.as_ref()),
    }
}

/// Node, a few at a time. Whoever finds them all busy hears what Node would say
/// if its database were away as well.
async fn sparingly(app: &App, nodes: &Nodes, route: &Route, request: Request) -> Response<Body> {
    match app.at_node.enter().await {
        Some(_turn) => forward(app, nodes, route.label, DATABASE_AWAY, request).await,
        None => {
            app.metrics.forwarded(route.label, "refused");
            let refusal = Refusal::from(ApiError::DatabaseUnavailable);
            app.respond(Err(refusal), request.headers().get(header::ORIGIN))
        }
    }
}

/// Node's answer, and then ours, compared once the caller has theirs.
async fn shadowed(
    app: &Arc<App>,
    nodes: &Nodes,
    route: &'static Route,
    ask: Ask,
    request: Request,
) -> Response<Body> {
    let response = forward(app, nodes, route.label, "shadow", request).await;
    if !shadow::is_comparable(response.status()) {
        return response;
    }
    // Before the body is read: only an answer that will be compared is held.
    let Ok(turn) = app.comparing.clone().try_acquire_owned() else {
        app.metrics.shadowed(route.label, "skipped");
        return response;
    };
    let (parts, body) = response.into_parts();
    // These answers are small lists. Whatever is behind a shadow flag has to be.
    let Ok(body) = axum::body::to_bytes(body, usize::MAX).await else {
        event!(
            "node.failed",
            route = route.label,
            reason = "answer cut short"
        );
        return app.unavailable(StatusCode::BAD_GATEWAY, ask.origin().as_ref());
    };
    let node = Response::from_parts(parts, body);
    let (app, copy) = (app.clone(), node.clone());
    tokio::spawn(async move {
        let result = compare(&app, route, ask, copy).await;
        app.metrics.shadowed(route.label, result);
        drop(turn);
    });
    node.map(Body::from)
}

async fn compare(
    app: &Arc<App>,
    route: &'static Route,
    ask: Ask,
    node: Response<Bytes>,
) -> &'static str {
    let origin = ask.origin();
    let outcome = own(app, route, ask, Limits::Skip).await;
    // Live, this would have been Node's to answer.
    if outcome.as_ref().is_err_and(|r| r.for_node(true).is_some()) {
        return "not-ours";
    }
    let (parts, body) = app.respond(outcome, origin.as_ref()).into_parts();
    let body = axum::body::to_bytes(body, usize::MAX)
        .await
        .unwrap_or_default();
    match shadow::difference(&node, &Response::from_parts(parts, body)) {
        None => "same",
        Some(place) => {
            event!("shadow.different", route = route.label, place = place);
            "different"
        }
    }
}

/// What our own answer is worked out from. The request itself stays whole, in
/// case it has to go to Node.
struct Ask {
    preflight: bool,
    params: Vec<String>,
    query: String,
    headers: HeaderMap,
    socket: SocketAddr,
}

impl Ask {
    fn new(request: &Request, params: Vec<String>, socket: SocketAddr) -> Self {
        Self {
            preflight: request.method() == "OPTIONS",
            params,
            query: request.uri().query().unwrap_or_default().to_owned(),
            headers: request.headers().clone(),
            socket,
        }
    }

    fn origin(&self) -> Option<HeaderValue> {
        self.headers.get(header::ORIGIN).cloned()
    }
}

/// A shadow spends nobody's allowance: Node's limiter has already judged it.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Limits {
    Apply,
    Skip,
}

/// Our own answer, run to its end even if the caller hangs up.
///
/// Node does that without trying: a handler is not cancelled when its socket
/// closes. Hyper drops the future, which would abandon a request between two
/// statements. Harmless for a read, and wrong the day the first write lands, so
/// the difference is closed here, once. It also turns a panic into a 500.
async fn own(
    app: &Arc<App>,
    route: &'static Route,
    ask: Ask,
    limits: Limits,
) -> Result<Response<Body>, Refusal> {
    let deadline = Instant::now() + OWN_ANSWER;
    let work = tokio::spawn({
        let app = app.clone();
        async move {
            if ask.preflight {
                return Ok(empty(StatusCode::NO_CONTENT));
            }
            answer(&app, route, &ask, limits, deadline)
                .await
                .map(|body| json_response(StatusCode::OK, body))
        }
    });
    let outcome = work.await.unwrap_or_else(|panic| {
        Err(Refusal::from(ApiError::Internal(format!(
            "handler panicked: {panic}"
        ))))
    });
    if let Err(refusal) = &outcome {
        refusal.log(route);
    }
    outcome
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
    /// A refusal we are sure of is final. A database that *we* cannot reach, or
    /// not in time, is not: that may be our problem alone. When it is not, only
    /// a few are sent to find out, which is [`sparingly`]'s business.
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
            ApiError::DatabaseUnavailable | ApiError::DatabaseSlow(_) => Some(DATABASE_AWAY),
            ApiError::Refused(..) => None,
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
    app: &Arc<App>,
    route: &Route,
    ask: &Ask,
    limits: Limits,
    deadline: Instant,
) -> Result<Vec<u8>, Refusal> {
    let take = |bucket: &RateLimiter, key: String| match limits {
        Limits::Apply => bucket.take(&key).map_err(Refusal::too_many),
        Limits::Skip => Ok(()),
    };
    let address = app.address(&ask.headers, ask.socket);
    take(&app.anonymous, format!("ip:{address}"))?;

    let authorization = ask
        .headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok());
    let unresolved = || ApiError::Refused(503, "Authentication temporarily unavailable".into());
    // On its own, so that a fetch of Clerk's keys is not dropped halfway with
    // us, and the next request does not begin the same one again.
    let check = tokio::spawn({
        let (app, authorization) = (app.clone(), authorization.map(str::to_owned));
        async move { app.verifier.clerk_id(authorization.as_deref()).await }
    });
    let clerk_id = match tokio::time::timeout_at(deadline.into(), check).await {
        Ok(checked) => checked
            .map_err(|panic| ApiError::Internal(panic.to_string()))?
            .ok(),
        Err(_) => None,
    };
    let clerk_id = clerk_id
        .ok_or_else(|| Refusal::stranger("no-keys", unresolved()))?
        // Not a Clerk token we accept. It may still be a character's.
        .ok_or_else(|| Refusal::stranger("token", ApiError::Refused(401, "Unauthorized".into())))?;
    let let_in = |account: &Account| -> Result<(), Refusal> {
        take(&app.api, format!("user:{}", account.id))?;
        match account.age_gate.refusal() {
            Some(message) => Err(ApiError::forbidden(message).into()),
            None => Ok(()),
        }
    };
    let list = match route.handler {
        Handler::Roles => &server_admin::ROLES,
        Handler::Invites => &server_admin::INVITES,
        Handler::Bans => &server_admin::BANS,
        Handler::Fun | Handler::Onboarding | Handler::Voice => {
            let_in(&known(app.accounts.find(&clerk_id, deadline).await)?)?;
            let (flags, server) = (app.flags.read(), config_reads::server_in(&ask.query));
            return Ok(match route.handler {
                Handler::Fun => encode(&config_reads::fun(&flags, server)),
                Handler::Onboarding => encode(&config_reads::onboarding(&flags, server)),
                _ => encode(&config_reads::voice(&flags, server)),
            });
        }
    };
    // An id that is not one is answered below, after the refusals that come
    // first. Until then it is a server that nobody is in.
    let server = routes::id(ask.params.first().map_or("", String::as_str));
    let asked = membership::ask(
        &app.db,
        &clerk_id,
        server.as_ref().ok().copied(),
        list,
        deadline,
    );
    let (caller, rows) = known(asked.await)?;
    let_in(&caller.account)?;

    server?;
    caller.may(list.needs)?;
    Ok(match route.handler {
        Handler::Roles => encode(&server_admin::roles(&rows)),
        Handler::Invites => encode(&server_admin::invites(&rows)),
        _ => encode(&server_admin::bans(&rows)),
    })
}

/// Whoever the database found, or why Node has to be asked about them.
fn known<T>(found: Result<Option<T>, DbError>) -> Result<T, Refusal> {
    let unresolved = || ApiError::Refused(503, "Authentication temporarily unavailable".into());
    match found {
        Ok(Some(found)) => Ok(found),
        // A valid token for an account Node has not created yet. Saying 401
        // would sign a new person out in the middle of signing up.
        Ok(None) => {
            event!("auth.unknownAccount");
            Err(Refusal::stranger("unknown-account", unresolved()))
        }
        Err(DbError::Unavailable) => {
            let error = ApiError::DatabaseUnavailable;
            Err(Refusal::stranger(DATABASE_AWAY, error))
        }
        Err(error) => {
            event!("auth.resolveFailed", reason = error);
            let slow = matches!(ApiError::from(error), ApiError::DatabaseSlow(_));
            Err(Refusal {
                stranger: Some(if slow { DATABASE_AWAY } else { "failed" }),
                ..unresolved().into()
            })
        }
    }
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
    if !is_socket && let Some(nodes) = &app.nodes {
        return forward(app, nodes, "not-ported", "not-ported", request).await;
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

    /// `api-rust` gets its variables one by one, so a new one that is read here
    /// and not passed there would silently be its default in production.
    #[test]
    fn compose_passes_every_variable_this_binary_reads() {
        let asked =
            std::cell::RefCell::new(flags().iter().map(|flag| flag.key.to_uppercase()).collect());
        let note = |name: &str| {
            let asked: &mut Vec<String> = &mut asked.borrow_mut();
            asked.push(name.to_owned());
            matches!(name, "DATABASE_URL" | "CLERK_SECRET_KEY").then(|| "x".to_owned())
        };
        Config::from_lookup(note).unwrap();

        let compose = include_str!("../../../../tools/api-host/compose.yaml");
        let service = compose.split("\n  api-rust:").nth(1).unwrap();
        let service = service.split("\n  caddy:").next().unwrap();
        let passed = |name: &String| {
            service.lines().any(|line| {
                let line = line.trim().strip_prefix("- ").unwrap_or_default();
                line.split('=').next() == Some(name)
            })
        };
        // For a laptop and for tests; production refuses or ignores them.
        const LOCAL: [&str; 4] = [
            "DEV_AUTH_BYPASS",
            "CLERK_API_URL",
            "CLERK_JWKS_TTL_MS",
            "LISTEN_HOST",
        ];
        let missing: Vec<_> = asked
            .into_inner()
            .into_iter()
            .filter(|name| !LOCAL.contains(&name.as_str()) && !passed(name))
            .collect();
        assert_eq!(missing, Vec::<String>::new());
    }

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
    fn an_answer_we_are_sure_of_stays_ours_and_a_database_that_fails_us_does_not() {
        for error in [
            ApiError::not_found("Server not found"),
            ApiError::forbidden("No"),
        ] {
            assert_eq!(Refusal::from(error).for_node(true), None);
        }
        for error in [
            ApiError::DatabaseUnavailable,
            ApiError::DatabaseSlow("no reply".into()),
        ] {
            let refusal = Refusal::from(error);
            assert_eq!(refusal.for_node(true), Some(DATABASE_AWAY));
            // Begun and not known to have stopped: a write is never repeated.
            assert_eq!(refusal.for_node(false), None);
        }
    }
}
