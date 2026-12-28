//! Postgres: `server/src/db.ts` without the DDL.
//!
//! Four rules this module exists to keep.
//!
//! 1. **The schema is not ours.** Node applies `schema.sql`. This process only
//!    checks, at boot, that every statement it will ever run still fits.
//! 2. **Read-only until a piece needs to write.** Every connection is opened
//!    with `default_transaction_read_only=on`, so a mistake in a ported read is
//!    an error in Postgres and not a row. The pull request that ports the first
//!    write removes [`READ_ONLY`], in the open; it is not a setting.
//! 3. **No wait without a bound.** Postgres cancels a slow statement itself
//!    (`57014`, the connection is fine). One second later, or when the caller's
//!    own deadline passes, we stop waiting for the reply and destroy the
//!    connection: handed back, the next caller would read this one's answer.
//! 4. **Each connection plans a statement once.** Our statements ask everything
//!    in one go, and planning one costs Postgres more than running it. Only the
//!    plan is kept, never a row: every answer is read from the tables as they
//!    are. A new column cannot upset a plan, because every statement names its
//!    columns. If one changes its type, Postgres says so, and we plan again.

use std::fmt;
use std::future::poll_fn;
use std::pin::pin;
use std::sync::{Arc, Mutex, PoisonError, Weak};
use std::time::{Duration, Instant};

use deadpool_postgres::{
    Manager, ManagerConfig, Object, Pool, PoolError, QueueMode, RecyclingMethod, Runtime,
};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::mpsc::Sender;
use tokio::task::{AbortHandle, JoinHandle};
use tokio_postgres::config::SslMode;
use tokio_postgres::error::SqlState;
use tokio_postgres::types::{ToSql, Type};
use tokio_postgres::{AsyncMessage, Client, NoTls, Row};
use tokio_postgres_rustls::MakeRustlsConnect;

use crate::breaker::{Breaker, PROBE_BUDGET, PROBE_INTERVAL};
use crate::{config, db_tls};

const READ_ONLY: bool = true;
const ACQUIRE_TIMEOUT: Duration = Duration::from_secs(10);
const IDLE_TIMEOUT: Duration = Duration::from_secs(30);
const KEEPALIVE_IDLE: Duration = Duration::from_secs(10);
/// How much longer than Postgres we wait before giving up on the reply.
const REPLY_GRACE: Duration = Duration::from_secs(1);
/// Per statement at boot, whatever `PG_QUERY_TIMEOUT_MS` says.
const VERIFY_TIMEOUT: Duration = Duration::from_secs(10);
const CERTIFICATE_TIMEOUT: Duration = Duration::from_secs(5);
/// For telling Postgres to stop, which takes a connection of its own.
const CANCEL_TIMEOUT: Duration = Duration::from_secs(2);
/// How long the caller waits to hear that it did.
const STOPPED_WAIT: Duration = Duration::from_millis(250);

/// One statement, written down once: what `verify` checks is what `query` runs.
pub struct Statement {
    pub name: &'static str,
    pub sql: &'static str,
    pub params: &'static [Type],
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PoolStats {
    pub in_use: usize,
    pub max: usize,
    pub waiting: usize,
}

#[derive(Debug)]
pub enum DbError {
    /// Refused by the breaker, without touching the pool.
    Unavailable,
    /// No connection was to be had in ten seconds, or before the deadline.
    PoolTimeout,
    /// No connection could be opened.
    Connect(String),
    /// The reply never came. The connection is gone.
    NoReply(&'static str),
    Query(&'static str, tokio_postgres::Error),
}

impl fmt::Display for DbError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unavailable => f.write_str("database_unavailable"),
            Self::PoolTimeout => f.write_str("timed out waiting for a database connection"),
            Self::Connect(why) => write!(f, "no database connection: {why}"),
            Self::NoReply(name) => write!(f, "{name}: no reply from Postgres"),
            // The driver's own text can quote a value out of the row; the
            // SQLSTATE and the server's one-line message are what we need.
            Self::Query(name, error) => match error.as_db_error() {
                Some(db) => write!(f, "{name}: {} {}", db.code().code(), db.message()),
                None => write!(f, "{name}: {error}"),
            },
        }
    }
}

impl DbError {
    /// `57014`: Postgres stopped the statement for taking too long.
    pub fn is_cancelled(&self) -> bool {
        matches!(self, Self::Query(_, error) if error.code() == Some(&SqlState::QUERY_CANCELED))
    }
}

pub struct Db {
    pool: Pool,
    pub breaker: Arc<Breaker>,
    connect: tokio_postgres::Config,
    tls: Option<MakeRustlsConnect>,
    reply_timeout: Option<Duration>,
    /// The bus's session, for as long as the bus holds on to it, and how to end it.
    listener: Mutex<Option<(Weak<Client>, AbortHandle)>>,
}

impl Db {
    /// Opens nothing yet: a database that is down is the breaker's business,
    /// not a reason to refuse to boot.
    pub fn new(settings: &config::Database, breaker: Arc<Breaker>) -> Result<Self, String> {
        // The driver's parse error can quote the URL, password included.
        let mut connect: tokio_postgres::Config = settings
            .url
            .expose()
            .parse()
            .map_err(|_| "DATABASE_URL cannot be parsed")?;
        let mut options = connect.get_options().unwrap_or_default().to_owned();
        if let Some(bound) = settings.query_timeout {
            options.push_str(&format!(" -c statement_timeout={}", bound.as_millis()));
        }
        if READ_ONLY {
            options.push_str(" -c default_transaction_read_only=on");
        }
        connect
            .options(options.trim_start())
            .application_name("pqp-server-rs")
            .connect_timeout(ACQUIRE_TIMEOUT)
            .keepalives(true)
            .keepalives_idle(KEEPALIVE_IDLE);

        let tls = match &settings.ca {
            Some(ca) => Some(db_tls::checked(ca)?),
            None if settings.tls || connect.get_ssl_mode() == SslMode::Require => {
                Some(db_tls::unchecked()?)
            }
            None => None,
        };
        if tls.is_some() {
            connect.ssl_mode(SslMode::Require);
        }
        let recycling = ManagerConfig {
            recycling_method: RecyclingMethod::Fast,
        };
        let manager = match &tls {
            Some(tls) => Manager::from_config(connect.clone(), tls.clone(), recycling),
            None => Manager::from_config(connect.clone(), NoTls, recycling),
        };
        let pool = Pool::builder(manager)
            .max_size(settings.pool_max)
            // The warmest first, as node-postgres does. In turn, a trickle of
            // queries would keep every connection a burst has opened in use,
            // and none would ever be idle for long enough to be closed.
            .queue_mode(QueueMode::Lifo)
            .wait_timeout(Some(ACQUIRE_TIMEOUT))
            .create_timeout(Some(ACQUIRE_TIMEOUT))
            .runtime(Runtime::Tokio1)
            .build()
            .map_err(|error| format!("database pool: {error}"))?;
        let reply_timeout = settings.query_timeout.map(|bound| bound + REPLY_GRACE);
        Ok(Self {
            pool,
            breaker,
            connect,
            tls,
            reply_timeout,
            listener: Mutex::default(),
        })
    }

    pub fn stats(&self) -> PoolStats {
        let status = self.pool.status();
        PoolStats {
            in_use: status.size.saturating_sub(status.available),
            max: status.max_size,
            waiting: status.waiting,
        }
    }

    pub async fn query(
        &self,
        statement: &'static Statement,
        params: &[&(dyn ToSql + Sync)],
    ) -> Result<Vec<Row>, DbError> {
        self.query_by(None, statement, params).await
    }

    /// The same, for somebody who stops waiting at `deadline`: for a connection,
    /// for the reply, for both together. The statement is then stopped in
    /// Postgres too, or giving up would leave the work behind. We wait a moment
    /// to hear that it was, because the caller may be about to have the same
    /// question asked elsewhere. A database that says nothing cannot confirm it.
    pub async fn query_by(
        &self,
        deadline: Option<Instant>,
        statement: &'static Statement,
        params: &[&(dyn ToSql + Sync)],
    ) -> Result<Vec<Row>, DbError> {
        if !self.breaker.admits() {
            return Err(DbError::Unavailable);
        }
        let left = || deadline.map(|at| at.saturating_duration_since(Instant::now()));
        let client = self.acquire(left().unwrap_or(ACQUIRE_TIMEOUT)).await?;
        let bound = self.reply_timeout.into_iter().chain(left()).min();
        let result = {
            let mut reply = pin!(run(&client, statement, params));
            match bound {
                Some(bound) => match tokio::time::timeout(bound, &mut reply).await {
                    Ok(result) => Ok(result),
                    // Without a deadline Postgres stopped it a second ago, if it
                    // is there at all.
                    Err(_) if left() != Some(Duration::ZERO) => Err(None),
                    Err(_) => {
                        let mut stop = self.stop(&client);
                        let stopped = async {
                            let _ = (&mut stop).await;
                            let _ = reply.await;
                        };
                        let heard = tokio::time::timeout(STOPPED_WAIT, stopped).await;
                        Err(heard.is_err().then_some(stop))
                    }
                },
                None => Ok(reply.await),
            }
        };
        let result = match result {
            Ok(result) => result,
            Err(unheard) => {
                // Never used again: a cancel that is still on its way would stop
                // the next caller's statement. Until it has been sent its place
                // in the pool stays taken, so that what Postgres may still be
                // doing for us never exceeds the pool.
                match unheard {
                    None => destroy(client, "no-reply"),
                    Some(stop) => drop(tokio::spawn(async move {
                        let _ = stop.await;
                        destroy(client, "no-reply");
                    })),
                }
                return Err(DbError::NoReply(statement.name));
            }
        };
        result.map_err(|error| {
            if connection_is_suspect(&error) {
                destroy(client, "connection-error");
            }
            DbError::Query(statement.name, error)
        })
    }

    /// Asks outside the pool: for a question that has to get through while every
    /// pooled connection is stuck, so the breaker, which speaks for the pool, is
    /// not consulted either.
    ///
    /// The bus's session is quiet almost always, so while there is one it is
    /// asked there, and costs the database no connection. Without one it gets a
    /// connection of its own, kept in `line` for the next time.
    pub async fn query_alone(
        &self,
        line: &mut Option<Client>,
        statement: &'static Statement,
        params: &[&(dyn ToSql + Sync)],
        budget: Duration,
    ) -> Result<Vec<Row>, DbError> {
        let typed: Vec<_> = params
            .iter()
            .copied()
            .zip(statement.params.iter().cloned())
            .collect();
        if let Some((client, session)) = self.listener() {
            *line = None;
            let reply = client.query_typed(statement.sql, &typed);
            return match tokio::time::timeout(budget, reply).await {
                Ok(result) => result.map_err(|error| DbError::Query(statement.name, error)),
                Err(_) => {
                    // It would not have brought any news either. The bus opens
                    // another; until it has, we have a connection of our own.
                    session.abort();
                    Err(DbError::NoReply(statement.name))
                }
            };
        }
        // Taken out first: after a failure, or a reply that is late, it is gone.
        let kept = line.take().filter(|client| !client.is_closed());
        let ask = async {
            let client = match kept {
                Some(client) => client,
                None => self
                    .dial()
                    .await
                    .map_err(|error| DbError::Connect(error.to_string()))?,
            };
            let rows = client
                .query_typed(statement.sql, &typed)
                .await
                .map_err(|error| DbError::Query(statement.name, error))?;
            Ok((client, rows))
        };
        match tokio::time::timeout(budget, ask).await {
            Ok(Ok((client, rows))) => {
                *line = Some(client);
                Ok(rows)
            }
            Ok(Err(error)) => Err(error),
            Err(_) => Err(DbError::NoReply(statement.name)),
        }
    }

    /// Asks Postgres to stop what this connection is doing. There is no answer
    /// to that: the statement's own error is how one knows.
    fn stop(&self, client: &Object) -> JoinHandle<()> {
        let (token, tls) = (client.cancel_token(), self.tls.clone());
        tokio::spawn(async move {
            let ask = async {
                match tls {
                    Some(tls) => token.cancel_query(tls).await,
                    None => token.cancel_query(NoTls).await,
                }
            };
            let _ = tokio::time::timeout(CANCEL_TIMEOUT, ask).await;
        })
    }

    async fn acquire(&self, bound: Duration) -> Result<Object, DbError> {
        // The pool bounds waiting and connecting separately; a caller waits
        // for the sum, and the bound is the promise.
        let bound = bound.min(ACQUIRE_TIMEOUT);
        match tokio::time::timeout(bound, self.pool.get()).await {
            Ok(Ok(client)) => Ok(client),
            Ok(Err(PoolError::Timeout(_))) | Err(_) => Err(DbError::PoolTimeout),
            Ok(Err(error)) => Err(DbError::Connect(error.to_string())),
        }
    }

    /// Asks Postgres to plan every statement this process can run.
    ///
    /// `Err` means the schema and this build disagree, which no retry fixes and
    /// no traffic should discover. `Ok(false)` means Postgres did not answer.
    pub async fn verify(&self, statements: &[&'static Statement]) -> Result<bool, String> {
        let client = match self.acquire(ACQUIRE_TIMEOUT).await {
            Ok(client) => client,
            Err(error) => {
                crate::event!("db.verify.skipped", reason = error);
                return Ok(false);
            }
        };
        for statement in statements {
            let prepared = client.prepare_typed(statement.sql, statement.params);
            match tokio::time::timeout(VERIFY_TIMEOUT, prepared).await {
                Ok(Ok(_)) => {}
                Ok(Err(error)) if !connection_is_suspect(&error) => {
                    return Err(DbError::Query(statement.name, error).to_string());
                }
                Ok(Err(error)) => {
                    crate::event!("db.verify.skipped", reason = error);
                    destroy(client, "connection-error");
                    return Ok(false);
                }
                Err(_) => {
                    crate::event!("db.verify.skipped", reason = "no reply");
                    destroy(client, "no-reply");
                    return Ok(false);
                }
            }
        }
        Ok(true)
    }

    /// Why this process must not talk to the database, if its certificate is
    /// not acceptable. A database that is merely down is not judged.
    pub async fn certificate_problem(&self) -> Option<String> {
        match tokio::time::timeout(CERTIFICATE_TIMEOUT, self.dial()).await {
            Ok(Err(error)) => db_tls::refusal(&error),
            _ => None,
        }
    }

    /// `SELECT 1` through the pool, for `/ready`.
    pub async fn ping(&self) -> Result<(), DbError> {
        static PING: Statement = Statement {
            name: "ping",
            sql: "SELECT 1",
            params: &[],
        };
        self.query(&PING, &[]).await.map(drop)
    }

    /// Returns idle connections. The database's connection budget is shared
    /// with the Node replicas and the worker, so a quiet pool must shrink.
    pub fn close_idle(&self) {
        self.pool
            .retain(|_, metrics| metrics.last_used() < IDLE_TIMEOUT);
    }

    pub fn close(&self) {
        self.pool.close();
    }

    /// Drives the breaker, for ever. The probe has a connection of its own: a
    /// stuck pool must not be able to stop us from noticing.
    pub async fn watch(self: Arc<Self>) {
        let mut probe: Option<Client> = None;
        let mut ticks = tokio::time::interval(PROBE_INTERVAL);
        ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            ticks.tick().await;
            // The clock and the queue as they were before the probe, as in Node:
            // the breaker counts from when it began to look.
            let (now, waiting) = (Instant::now(), self.stats().waiting);
            if self.breaker.wants_probe(now) {
                let ok = self.probe(&mut probe).await;
                self.breaker.observe(now, ok, waiting);
            }
        }
    }

    /// `SELECT 1` on a connection of its own, opened if there is none, all
    /// within the budget. The connection is kept only after an answer in time:
    /// a late one would be read as the answer to the next probe.
    async fn probe(&self, slot: &mut Option<Client>) -> bool {
        let kept = slot.take().filter(|client| !client.is_closed());
        let ask = async {
            let client = match kept {
                Some(client) => client,
                None => self.dial().await?,
            };
            client.simple_query("SELECT 1").await?;
            Ok::<_, tokio_postgres::Error>(client)
        };
        if let Ok(Ok(client)) = tokio::time::timeout(PROBE_BUDGET, ask).await {
            *slot = Some(client);
        }
        slot.is_some()
    }

    async fn dial(&self) -> Result<Client, tokio_postgres::Error> {
        self.open(None).await.map(|(client, _)| client)
    }

    fn listener(&self) -> Option<(Arc<Client>, AbortHandle)> {
        let listener = self.listener.lock().unwrap_or_else(PoisonError::into_inner);
        let (client, session) = listener.as_ref()?;
        let client = client.upgrade().filter(|client| !client.is_closed())?;
        Some((client, session.clone()))
    }

    /// A session outside the pool that hands over every notification on one
    /// channel. The sender is dropped when the connection ends.
    pub async fn listen(
        &self,
        channel: &'static str,
        payloads: Sender<String>,
    ) -> Result<Arc<Client>, tokio_postgres::Error> {
        let (client, session) = self.open(Some((channel, payloads))).await?;
        client.batch_execute(&format!("LISTEN {channel}")).await?;
        let client = Arc::new(client);
        *self.listener.lock().unwrap_or_else(PoisonError::into_inner) =
            Some((Arc::downgrade(&client), session));
        Ok(client)
    }

    async fn open(
        &self,
        listener: Listener,
    ) -> Result<(Client, AbortHandle), tokio_postgres::Error> {
        async fn drive<S, T>(mut connection: tokio_postgres::Connection<S, T>, listener: Listener)
        where
            S: AsyncRead + AsyncWrite + Unpin,
            T: AsyncRead + AsyncWrite + Unpin,
        {
            while let Some(Ok(message)) = poll_fn(|cx| connection.poll_message(cx)).await {
                if let AsyncMessage::Notification(note) = message
                    && let Some((channel, payloads)) = &listener
                    && note.channel() == *channel
                {
                    // Full or gone: hang up, and the listener starts over.
                    if payloads.try_send(note.payload().to_owned()).is_err() {
                        return;
                    }
                }
            }
        }
        match &self.tls {
            Some(tls) => {
                let (client, connection) = self.connect.connect(tls.clone()).await?;
                let session = tokio::spawn(drive(connection, listener));
                Ok((client, session.abort_handle()))
            }
            None => {
                let (client, connection) = self.connect.connect(NoTls).await?;
                let session = tokio::spawn(drive(connection, listener));
                Ok((client, session.abort_handle()))
            }
        }
    }
}

async fn run(
    client: &Object,
    statement: &Statement,
    params: &[&(dyn ToSql + Sync)],
) -> Result<Vec<Row>, tokio_postgres::Error> {
    let Statement {
        sql, params: types, ..
    } = statement;
    let planned = client.prepare_typed_cached(sql, types).await?;
    match client.query(&planned, params).await {
        // "Cached plan must not change result type". It had not run.
        Err(error) if error.code() == Some(&SqlState::FEATURE_NOT_SUPPORTED) => {
            client.statement_cache.remove(sql, types);
            let planned = client.prepare_typed_cached(sql, types).await?;
            client.query(&planned, params).await
        }
        result => result,
    }
}

type Listener = Option<(&'static str, Sender<String>)>;

/// Drops the socket instead of returning it to the pool.
fn destroy(client: Object, reason: &str) {
    crate::event!("db.pool.clientDestroyed", reason = reason);
    drop(Object::take(client));
}

/// `57014` is a cancelled statement on a healthy connection. Class 08 and the
/// shutdown codes are a connection that is over, and so is any error that did
/// not come from Postgres at all.
fn connection_is_suspect(error: &tokio_postgres::Error) -> bool {
    match error.code() {
        Some(code) => {
            let code = code.code();
            code.starts_with("08") || matches!(code, "57P01" | "57P02" | "57P03")
        }
        None => true,
    }
}
