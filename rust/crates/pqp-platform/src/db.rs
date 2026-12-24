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
//!    (`57014`, the connection is fine). One second later we stop waiting for a
//!    reply that is never coming and destroy the connection: handed back, the
//!    next caller would read this one's answer.
//! 4. **No prepared statements.** `query_typed` sends the text every time, as
//!    node-postgres does, so a column added by the other process mid-deploy can
//!    never fail us with "cached plan must not change result type".

use std::fmt;
use std::sync::Arc;
use std::time::{Duration, Instant};

use deadpool_postgres::{
    Manager, ManagerConfig, Object, Pool, PoolError, RecyclingMethod, Runtime,
};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use tokio_postgres::config::SslMode;
use tokio_postgres::types::{ToSql, Type};
use tokio_postgres::{Client, NoTls, Row};
use tokio_postgres_rustls::MakeRustlsConnect;

use crate::breaker::{Breaker, PROBE_BUDGET, PROBE_INTERVAL};
use crate::config;

const READ_ONLY: bool = true;
const ACQUIRE_TIMEOUT: Duration = Duration::from_secs(10);
const IDLE_TIMEOUT: Duration = Duration::from_secs(30);
const KEEPALIVE_IDLE: Duration = Duration::from_secs(10);
/// How much longer than Postgres we wait before giving up on the reply.
const REPLY_GRACE: Duration = Duration::from_secs(1);
/// Per statement at boot, whatever `PG_QUERY_TIMEOUT_MS` says.
const VERIFY_TIMEOUT: Duration = Duration::from_secs(10);
const PROBE_CONNECT_TIMEOUT: Duration = Duration::from_secs(2);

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
    /// Nobody gave a connection back in ten seconds, or none could be opened.
    Acquire(String),
    /// The reply never came. The connection is gone.
    NoReply(&'static str),
    Query(&'static str, tokio_postgres::Error),
}

impl fmt::Display for DbError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unavailable => f.write_str("database_unavailable"),
            Self::Acquire(why) => write!(f, "no database connection: {why}"),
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

pub struct Db {
    pool: Pool,
    pub breaker: Arc<Breaker>,
    connect: tokio_postgres::Config,
    tls: Option<MakeRustlsConnect>,
    reply_timeout: Option<Duration>,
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

        let wants_tls = settings.tls || connect.get_ssl_mode() == SslMode::Require;
        let tls = wants_tls.then(tls_connector).transpose()?;
        if wants_tls {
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
        if !self.breaker.admits() {
            return Err(DbError::Unavailable);
        }
        let client = self.acquire().await?;
        let typed: Vec<_> = params
            .iter()
            .copied()
            .zip(statement.params.iter().cloned())
            .collect();
        let reply = client.query_typed(statement.sql, &typed);
        let result = match self.reply_timeout {
            Some(bound) => match tokio::time::timeout(bound, reply).await {
                Ok(result) => result,
                Err(_) => {
                    destroy(client, "no-reply");
                    return Err(DbError::NoReply(statement.name));
                }
            },
            None => reply.await,
        };
        result.map_err(|error| {
            if connection_is_suspect(&error) {
                destroy(client, "connection-error");
            }
            DbError::Query(statement.name, error)
        })
    }

    async fn acquire(&self) -> Result<Object, DbError> {
        // The pool bounds waiting and connecting separately; a caller waits
        // for the sum, and ten seconds is the promise.
        match tokio::time::timeout(ACQUIRE_TIMEOUT, self.pool.get()).await {
            Ok(Ok(client)) => Ok(client),
            Ok(Err(PoolError::Timeout(_))) | Err(_) => {
                Err(DbError::Acquire("timed out waiting for the pool".into()))
            }
            Ok(Err(error)) => Err(DbError::Acquire(error.to_string())),
        }
    }

    /// Asks Postgres to plan every statement this process can run.
    ///
    /// `Err` means the schema and this build disagree, which no retry fixes and
    /// no traffic should discover. `Ok(false)` means Postgres did not answer.
    pub async fn verify(&self, statements: &[&'static Statement]) -> Result<bool, String> {
        let client = match self.acquire().await {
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
                Ok(Err(error)) if error.as_db_error().is_some() => {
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
            if !self.breaker.wants_probe(Instant::now()) {
                continue;
            }
            let ok = self.probe(&mut probe).await;
            self.breaker
                .observe(Instant::now(), ok, self.stats().waiting);
        }
    }

    async fn probe(&self, slot: &mut Option<Client>) -> bool {
        let client = match slot.take().filter(|client| !client.is_closed()) {
            Some(client) => client,
            None => match tokio::time::timeout(PROBE_CONNECT_TIMEOUT, self.dial()).await {
                Ok(Ok(client)) => client,
                _ => return false,
            },
        };
        let answer = tokio::time::timeout(PROBE_BUDGET, client.simple_query("SELECT 1")).await;
        // Kept only after an answer in time. A late one would be read as the
        // answer to the next probe.
        let ok = matches!(answer, Ok(Ok(_)));
        if ok {
            *slot = Some(client);
        }
        ok
    }

    async fn dial(&self) -> Result<Client, tokio_postgres::Error> {
        fn drive<S, T>(connection: tokio_postgres::Connection<S, T>)
        where
            tokio_postgres::Connection<S, T>:
                Future<Output = Result<(), tokio_postgres::Error>> + Send + 'static,
        {
            tokio::spawn(async move { drop(connection.await) });
        }
        match &self.tls {
            Some(tls) => {
                let (client, connection) = self.connect.connect(tls.clone()).await?;
                drive(connection);
                Ok(client)
            }
            None => {
                let (client, connection) = self.connect.connect(NoTls).await?;
                drive(connection);
                Ok(client)
            }
        }
    }
}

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

fn tls_connector() -> Result<MakeRustlsConnect, String> {
    // Deprecated for having no post-quantum key exchange. The alternative is a
    // C and assembly build of AWS-LC; `ring` is what the HTTP client and the
    // token check already link, and this link never leaves the provider's
    // network.
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let config = rustls::ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .map_err(|error| format!("TLS: {error}"))?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(AcceptAnyCertificate(provider)))
        .with_no_client_auth();
    Ok(MakeRustlsConnect::new(config))
}

/// Encrypted, not authenticated: `ssl: { rejectUnauthorized: false }`, which is
/// what the Node API does with the managed cluster's private CA today. Pinning
/// that CA is an improvement to make in both at once, not a difference to
/// introduce here.
#[derive(Debug)]
struct AcceptAnyCertificate(Arc<rustls::crypto::CryptoProvider>);

impl ServerCertVerifier for AcceptAnyCertificate {
    fn verify_server_cert(
        &self,
        _: &CertificateDer<'_>,
        _: &[CertificateDer<'_>],
        _: &ServerName<'_>,
        _: &[u8],
        _: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        signature: &rustls::DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        let algorithms = &self.0.signature_verification_algorithms;
        rustls::crypto::verify_tls12_signature(message, cert, signature, algorithms)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        signature: &rustls::DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        let algorithms = &self.0.signature_verification_algorithms;
        rustls::crypto::verify_tls13_signature(message, cert, signature, algorithms)
    }

    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}
