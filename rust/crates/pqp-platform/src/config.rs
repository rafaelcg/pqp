//! The environment, read once at boot and never again.
//!
//! Names and defaults are the ones the Node API already uses, so both
//! processes can share one `.env`. A value that cannot be parsed falls back to
//! its default, as Node does, except where the wrong answer is dangerous:
//! those refuse to boot.

use std::fmt;
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;

/// A credential. It can be used, and it cannot be printed.
#[derive(Clone, PartialEq, Eq)]
pub struct Secret(String);

impl Secret {
    pub fn new(value: impl Into<String>) -> Self {
        Self(value.into())
    }

    /// The only way out, named so that a review can grep for it.
    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("[secret]")
    }
}

#[derive(Debug, Clone)]
pub struct Config {
    pub production: bool,
    /// `None` listens on every interface, IPv4 and IPv6, as Node does.
    pub listen_host: Option<String>,
    pub port: u16,
    /// `host:port` of the metrics listener. Unset, there is none.
    pub metrics_listen: Option<String>,
    pub version: String,
    pub trusted_proxy_hops: usize,
    /// `host:port` of every Node API. Empty, whatever is not ported is refused.
    pub nodes: Vec<String>,
    pub cors: Cors,
    pub auth: Auth,
    pub database: Database,
    pub breaker_enabled: bool,
    /// `CLUSTER_BUS=postgres`.
    pub bus_enabled: bool,
    pub flags_every: Duration,
    pub limits: Limits,
}

#[derive(Debug, Clone)]
pub struct Cors {
    /// `None` answers every origin with `*`.
    pub allowed: Option<Vec<String>>,
}

#[derive(Debug, Clone)]
pub struct Auth {
    pub dev_bypass: bool,
    pub clerk_secret_key: Option<Secret>,
    pub clerk_api_url: String,
    /// Instead of five minutes, for a test that withdraws a key.
    pub jwks_ttl: Option<Duration>,
    /// Empty accepts a token minted for any origin.
    pub authorized_parties: Vec<String>,
}

const FLAGS_CONNECTION: usize = 1;

#[derive(Debug, Clone)]
pub struct Database {
    pub url: Secret,
    pub tls: bool,
    /// The provider's authority, as PEM. With it the server's certificate and
    /// host name are checked; without it any certificate is believed.
    pub ca: Option<String>,
    /// One less than `PG_POOL_MAX`: the flags have a connection of their own
    /// (`flags.rs`), which Node does not need. With it, a server set to N holds
    /// N, the bus and the breaker's probe, on both sides.
    pub pool_max: usize,
    /// `None` is `PG_QUERY_TIMEOUT_MS=0`: no bound at all.
    pub query_timeout: Option<Duration>,
}

#[derive(Debug, Clone, Copy)]
pub struct Bucket {
    pub capacity: f64,
    pub refill_per_second: f64,
}

#[derive(Debug, Clone)]
pub struct Limits {
    pub anonymous: Bucket,
    pub api: Bucket,
}

const CLERK_API: &str = "https://api.clerk.com";

impl Config {
    pub fn from_env() -> Result<Self, String> {
        Self::from_lookup(|name| std::env::var(name).ok())
    }

    pub fn from_lookup(get: impl Fn(&str) -> Option<String>) -> Result<Self, String> {
        // `FOO=` in an env file is "unset" everywhere in this codebase.
        let text = |name: &str| get(name).filter(|value| !value.is_empty());
        let production = text("NODE_ENV").as_deref() == Some("production");

        let dev_bypass = text("DEV_AUTH_BYPASS").as_deref() == Some("true");
        if dev_bypass && production {
            return Err(
                "DEV_AUTH_BYPASS=true with NODE_ENV=production would sign anybody in. \
                 Refusing to start."
                    .into(),
            );
        }
        let clerk_secret_key = text("CLERK_SECRET_KEY").map(Secret::new);
        if clerk_secret_key.is_none() && !dev_bypass {
            return Err("CLERK_SECRET_KEY is required (or DEV_AUTH_BYPASS=true locally)".into());
        }
        // The secret key travels to whatever host this names, so production
        // has exactly one answer.
        let clerk_api_url = match text("CLERK_API_URL") {
            Some(_) if production => {
                return Err("CLERK_API_URL is a test hook and is refused in production".into());
            }
            Some(url) => url.trim_end_matches('/').to_owned(),
            None => CLERK_API.to_owned(),
        };
        let jwks_ttl = text("CLERK_JWKS_TTL_MS")
            .and_then(|ms| ms.parse().ok())
            .map(Duration::from_millis);
        if jwks_ttl.is_some() && production {
            return Err("CLERK_JWKS_TTL_MS is a test hook and is refused in production".into());
        }

        let database_url = text("DATABASE_URL").ok_or("DATABASE_URL is required")?;
        let ca = text("DATABASE_CA_CERT").and_then(pem);

        Ok(Self {
            production,
            listen_host: text("LISTEN_HOST"),
            port: text("PORT").and_then(|p| p.parse().ok()).unwrap_or(3001),
            metrics_listen: text("METRICS_LISTEN"),
            version: text("APP_VERSION").unwrap_or_else(|| "dev".into()),
            trusted_proxy_hops: proxy_hops(text("TRUST_PROXY").as_deref()),
            nodes: list(text("NODE_UPSTREAMS")),
            cors: Cors {
                allowed: allowed_origins(text("CORS_ALLOWED_ORIGINS"), get("JAM_SITE_ORIGIN")),
            },
            auth: Auth {
                dev_bypass,
                clerk_secret_key,
                clerk_api_url,
                jwks_ttl,
                authorized_parties: list(text("CLERK_AUTHORIZED_PARTIES")),
            },
            database: Database {
                url: Secret::new(database_url),
                tls: text("DATABASE_SSL").as_deref() == Some("true")
                    || text("PGSSLMODE").as_deref() == Some("require"),
                ca,
                pool_max: text("PG_POOL_MAX")
                    .and_then(|n| n.parse().ok())
                    .filter(|n| *n > 0)
                    .unwrap_or(10_usize)
                    .saturating_sub(FLAGS_CONNECTION)
                    .max(1),
                query_timeout: query_timeout(text("PG_QUERY_TIMEOUT_MS").as_deref()),
            },
            breaker_enabled: !matches!(text("DB_BREAKER").as_deref(), Some("off" | "false" | "0")),
            bus_enabled: text("CLUSTER_BUS").as_deref() == Some("postgres"),
            // Never quite zero: this side polls, where Node waits for a read.
            flags_every: text("FEATURE_FLAGS_TTL_MS")
                .and_then(|ms| ms.parse().ok())
                .map_or(Duration::from_secs(10), Duration::from_millis)
                .max(Duration::from_millis(100)),
            limits: Limits {
                anonymous: Bucket {
                    capacity: positive(text("RATE_LIMIT_ANON_CAPACITY"), 240.0),
                    refill_per_second: positive(text("RATE_LIMIT_ANON_REFILL"), 60.0),
                },
                api: Bucket {
                    capacity: positive(text("RATE_LIMIT_API_CAPACITY"), 120.0),
                    refill_per_second: positive(text("RATE_LIMIT_API_REFILL"), 10.0),
                },
            },
        })
    }
}

/// PEM as it is, or PEM in base64, which is one line and survives an env file.
/// Something that is neither is kept, so that boot can say it is wrong instead
/// of carrying on unchecked.
fn pem(raw: String) -> Option<String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return None;
    }
    let decoded = STANDARD
        .decode(raw)
        .ok()
        .and_then(|bytes| String::from_utf8(bytes).ok());
    Some(decoded.unwrap_or_else(|| raw.to_owned()))
}

fn list(raw: Option<String>) -> Vec<String> {
    raw.unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .map(str::to_owned)
        .collect()
}

fn positive(raw: Option<String>, fallback: f64) -> f64 {
    raw.and_then(|value| value.trim().parse::<f64>().ok())
        .filter(|value| value.is_finite() && *value > 0.0)
        .unwrap_or(fallback)
}

fn proxy_hops(raw: Option<&str>) -> usize {
    match raw {
        None | Some("false") => 0,
        Some("true") => 1,
        Some(depth) => depth.parse().unwrap_or(0),
    }
}

fn query_timeout(raw: Option<&str>) -> Option<Duration> {
    const DEFAULT: Duration = Duration::from_millis(15_000);
    match raw.map(str::parse::<u64>) {
        None => Some(DEFAULT),
        Some(Ok(0)) => None,
        Some(Ok(ms)) => Some(Duration::from_millis(ms)),
        Some(Err(_)) => {
            crate::event!(
                "db.queryTimeout.invalid",
                name = "PG_QUERY_TIMEOUT_MS",
                using = 15_000
            );
            Some(DEFAULT)
        }
    }
}

fn allowed_origins(raw: Option<String>, jam: Option<String>) -> Option<Vec<String>> {
    let strip = |origin: &str| origin.strip_suffix('/').unwrap_or(origin).to_owned();
    let mut origins: Vec<String> = list(raw).iter().map(|origin| strip(origin)).collect();
    if origins.is_empty() {
        return None;
    }
    // A single space turns the hosted Jam site off, for a self-host.
    let jam = strip(jam.as_deref().unwrap_or("https://jam.pqp.gg").trim());
    if !jam.is_empty() && !origins.contains(&jam) {
        origins.push(jam);
    }
    Some(origins)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(pairs: &[(&str, &str)]) -> Result<Config, String> {
        Config::from_lookup(|name| {
            pairs
                .iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| value.to_string())
        })
    }

    const BASE: [(&str, &str); 2] = [
        ("DATABASE_URL", "postgres://u:hunter2@db/pqp"),
        ("CLERK_SECRET_KEY", "sk_live_abc"),
    ];

    fn with(extra: &[(&str, &str)]) -> Result<Config, String> {
        read(&[&BASE[..], extra].concat())
    }

    #[test]
    fn the_dev_bypass_cannot_exist_in_production() {
        assert!(with(&[("DEV_AUTH_BYPASS", "true"), ("NODE_ENV", "production")]).is_err());
        assert!(
            with(&[("DEV_AUTH_BYPASS", "true")])
                .unwrap()
                .auth
                .dev_bypass
        );
        assert!(!with(&[("DEV_AUTH_BYPASS", "1")]).unwrap().auth.dev_bypass);
    }

    #[test]
    fn the_flags_connection_is_inside_the_budget() {
        let pooled = |max| with(&[("PG_POOL_MAX", max)]).unwrap().database.pool_max;
        assert_eq!((pooled("32"), pooled("8")), (31, 7));
        // Nothing can be answered without one.
        assert_eq!(pooled("1"), 1);
        assert_eq!(with(&[]).unwrap().database.pool_max, 9);
    }

    #[test]
    fn it_will_not_start_unable_to_tell_who_anybody_is() {
        assert!(read(&[("DATABASE_URL", "postgres://db/pqp")]).is_err());
    }

    #[test]
    fn the_clerk_key_goes_to_clerk_in_production() {
        let elsewhere = ("CLERK_API_URL", "http://127.0.0.1:9/");
        assert!(with(&[elsewhere, ("NODE_ENV", "production")]).is_err());
        let hurried = ("CLERK_JWKS_TTL_MS", "500");
        assert!(with(&[hurried, ("NODE_ENV", "production")]).is_err());
        assert_eq!(
            with(&[elsewhere]).unwrap().auth.clerk_api_url,
            "http://127.0.0.1:9"
        );
        assert_eq!(
            with(&[]).unwrap().auth.clerk_api_url,
            "https://api.clerk.com"
        );
    }

    #[test]
    fn debug_output_holds_no_credential() {
        let shown = format!("{:?}", with(&[]).unwrap());
        assert!(
            !shown.contains("hunter2") && !shown.contains("sk_live"),
            "{shown}"
        );
    }

    #[test]
    fn the_authority_is_pem_or_pem_in_base64_and_never_silently_absent() {
        let ca = |value| with(&[("DATABASE_CA_CERT", value)]).unwrap().database.ca;
        assert_eq!(ca(" "), None);
        assert_eq!(
            ca("-----BEGIN CERTIFICATE-----\n").as_deref(),
            Some("-----BEGIN CERTIFICATE-----")
        );
        assert_eq!(ca("LS0tLS1CRUdJTg==").as_deref(), Some("-----BEGIN"));
        assert_eq!(
            ca("not a certificate").as_deref(),
            Some("not a certificate")
        );
    }

    #[test]
    fn zero_means_no_query_bound_and_nonsense_means_the_default() {
        let timeout = |value| {
            with(&[("PG_QUERY_TIMEOUT_MS", value)])
                .unwrap()
                .database
                .query_timeout
        };
        assert_eq!(timeout("0"), None);
        assert_eq!(timeout("250"), Some(Duration::from_millis(250)));
        assert_eq!(timeout("soon"), Some(Duration::from_millis(15_000)));
    }

    #[test]
    fn the_jam_site_joins_a_configured_list_only() {
        assert_eq!(with(&[]).unwrap().cors.allowed, None);
        let listed = with(&[("CORS_ALLOWED_ORIGINS", "https://pqp.gg/, ")])
            .unwrap()
            .cors
            .allowed;
        assert_eq!(listed.unwrap(), ["https://pqp.gg", "https://jam.pqp.gg"]);
        let own = with(&[
            ("CORS_ALLOWED_ORIGINS", "https://a.b"),
            ("JAM_SITE_ORIGIN", " "),
        ]);
        assert_eq!(own.unwrap().cors.allowed.unwrap(), ["https://a.b"]);
    }
}
