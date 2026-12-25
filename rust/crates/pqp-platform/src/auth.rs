//! Who is asking: the token half of `server/src/auth/clerk.ts`.
//!
//! The rules are `@clerk/backend`'s, in its order, because "the same token is
//! accepted by both" is the whole requirement. A general JWT library would
//! disagree at the edges (what a missing `nbf` means, how much clock skew).

use std::collections::HashMap;
use std::fmt;
use std::sync::{PoisonError, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::Engine;
use base64::alphabet::URL_SAFE;
use base64::engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig};
use ring::signature::{self, RsaParameters, RsaPublicKeyComponents};
use serde::Deserialize;
use serde_json::Value;
use tokio::sync::Mutex;

use crate::config::{self, Secret};

const CLOCK_SKEW_SECONDS: f64 = 5.0;
/// Clerk's own cache lifetime for signing keys.
const JWKS_TTL: Duration = Duration::from_secs(300);
/// A known key keeps working this long while Clerk cannot be reached. Clerk's
/// library drops its keys at the first failed refresh and refuses everybody.
const JWKS_STALE_LIMIT: Duration = Duration::from_secs(3_600);
/// The least time between two fetches, whatever asked for the second: an
/// unknown `kid`, or a fetch that failed. Clerk's library has no such pause,
/// which lets anybody with a made-up token spend our API quota.
const JWKS_COOLDOWN: Duration = Duration::from_secs(5);
const JWKS_TIMEOUT: Duration = Duration::from_secs(5);
const JWKS_ATTEMPTS: u32 = 3;

const DEV_TOKEN: &str = "dev-local-token";
const CHARACTER_PREFIX: &str = "character:";

/// Padding optional and stray trailing bits ignored, like Clerk's decoder.
const BASE64: GeneralPurpose = GeneralPurpose::new(
    &URL_SAFE,
    GeneralPurposeConfig::new()
        .with_decode_padding_mode(DecodePaddingMode::Indifferent)
        .with_decode_allow_trailing_bits(true),
);

/// Why a token was refused. Safe to log: it never carries token material.
#[derive(Debug, PartialEq, Eq)]
pub enum Rejection {
    Malformed,
    Header,
    Subject,
    AuthorizedParty,
    Expired,
    NotYetValid,
    IssuedInTheFuture,
    UnknownKey,
    Signature,
    KeysUnavailable(String),
    /// A real identity this build does not serve yet. See `docs/plans/RUST_BACKEND.md`.
    NotPorted(&'static str),
}

impl fmt::Display for Rejection {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Malformed => f.write_str("malformed"),
            Self::Header => f.write_str("header"),
            Self::Subject => f.write_str("subject"),
            Self::AuthorizedParty => f.write_str("authorized-party"),
            Self::Expired => f.write_str("expired"),
            Self::NotYetValid => f.write_str("not-yet-valid"),
            Self::IssuedInTheFuture => f.write_str("issued-in-the-future"),
            Self::UnknownKey => f.write_str("unknown-key"),
            Self::Signature => f.write_str("signature"),
            Self::KeysUnavailable(why) => write!(f, "keys-unavailable ({why})"),
            Self::NotPorted(kind) => write!(f, "not-ported ({kind})"),
        }
    }
}

#[derive(Default)]
struct KeyCache {
    keys: HashMap<String, Jwk>,
    fetched_at: Option<Instant>,
}

impl KeyCache {
    /// The key, and whether it is due for a refresh.
    fn get(&self, kid: &str, ttl: Duration) -> Option<(Jwk, bool)> {
        let age = self.fetched_at?.elapsed();
        let key = self.keys.get(kid).filter(|_| age < JWKS_STALE_LIMIT)?;
        Some((key.clone(), age >= ttl))
    }
}

/// The last time we asked Clerk, and whether it answered.
#[derive(Clone, Copy)]
struct Asked {
    at: Instant,
    answered: bool,
}

#[derive(Clone, Deserialize)]
struct Jwk {
    kid: String,
    alg: Option<String>,
    #[serde(default)]
    n: String,
    #[serde(default)]
    e: String,
}

pub struct Verifier {
    dev_bypass: bool,
    secret: Option<Secret>,
    api_url: String,
    keys_ttl: Duration,
    authorized_parties: Vec<String>,
    http: reqwest::Client,
    cache: RwLock<KeyCache>,
    /// When we last asked Clerk. Locked for the whole fetch, so a hundred
    /// requests on a cold cache are one call; known keys never wait for it.
    fetching: Mutex<Option<Asked>>,
}

impl Verifier {
    pub fn new(settings: &config::Auth) -> Result<Self, String> {
        let http = reqwest::Client::builder()
            .timeout(JWKS_TIMEOUT)
            // The secret key is in a header. It goes to the host we were
            // given and nowhere that host points us.
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|error| format!("HTTP client: {error}"))?;
        Ok(Self {
            dev_bypass: settings.dev_bypass,
            secret: settings.clerk_secret_key.clone(),
            api_url: settings.clerk_api_url.clone(),
            keys_ttl: settings.jwks_ttl.unwrap_or(JWKS_TTL),
            authorized_parties: settings.authorized_parties.clone(),
            http,
            cache: RwLock::default(),
            fetching: Mutex::default(),
        })
    }

    /// The Clerk id behind an `Authorization` header, or `None` for a 401.
    ///
    /// `Err` is a 503: we could not get Clerk's keys, which says nothing about
    /// the token. Node answers 401 there, and an app that hears 401 signs the
    /// person out. This is the one place this module differs on purpose.
    pub async fn clerk_id(&self, authorization: Option<&str>) -> Result<Option<String>, Rejection> {
        let Some(token) = authorization.and_then(|value| value.strip_prefix("Bearer ")) else {
            return Ok(None);
        };
        if self.dev_bypass
            && let Some(id) = dev_identity(token)
        {
            return Ok(Some(id));
        }
        let verified = if token.starts_with(CHARACTER_PREFIX) {
            Err(Rejection::NotPorted("character"))
        } else {
            self.verify(token).await
        };
        match verified {
            Ok(id) => Ok(Some(id)),
            Err(reason) => {
                crate::event!("auth.tokenRejected", reason = reason);
                match reason {
                    Rejection::KeysUnavailable(_) => Err(reason),
                    _ => Ok(None),
                }
            }
        }
    }

    async fn verify(&self, token: &str) -> Result<String, Rejection> {
        let parsed = Parsed::from_token(token)?;
        let key = self
            .key(parsed.header.get("kid").and_then(Value::as_str))
            .await?;
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs_f64();
        parsed.check(&key, &self.authorized_parties, now)
    }

    async fn key(&self, kid: Option<&str>) -> Result<Jwk, Rejection> {
        let kid = kid.ok_or(Rejection::UnknownKey)?;
        match self.cached(kid) {
            Some((key, false)) => Ok(key),
            // Due for a refresh: one request does it and the rest carry on.
            Some((key, true)) => {
                if let Ok(mut asked) = self.fetching.try_lock() {
                    let _ = self.refresh(&mut asked).await;
                    // Clerk answered without this key: it was withdrawn.
                    if asked.is_some_and(|last| last.answered) && self.cached(kid).is_none() {
                        return Err(Rejection::UnknownKey);
                    }
                }
                Ok(key)
            }
            None => {
                let mut asked = self.fetching.lock().await;
                // Whoever held the lock before us may have brought it.
                if self.cached(kid).is_none() {
                    self.refresh(&mut asked).await?;
                }
                self.cached(kid)
                    .map(|(key, _)| key)
                    .ok_or(Rejection::UnknownKey)
            }
        }
    }

    /// Asks Clerk, unless somebody just did.
    async fn refresh(&self, asked: &mut Option<Asked>) -> Result<(), Rejection> {
        if let Some(last) = asked.filter(|last| last.at.elapsed() < JWKS_COOLDOWN) {
            return match last.answered {
                true => Ok(()),
                false => Err(Rejection::KeysUnavailable("failed a moment ago".into())),
            };
        }
        let fetched = self.fetch_keys().await;
        *asked = Some(Asked {
            at: Instant::now(),
            answered: fetched.is_ok(),
        });
        let keys = fetched.map_err(Rejection::KeysUnavailable)?;
        *self.cache.write().unwrap_or_else(PoisonError::into_inner) = KeyCache {
            keys: keys.into_iter().map(|key| (key.kid.clone(), key)).collect(),
            fetched_at: Some(Instant::now()),
        };
        Ok(())
    }

    fn cached(&self, kid: &str) -> Option<(Jwk, bool)> {
        self.cache
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .get(kid, self.keys_ttl)
    }

    async fn fetch_keys(&self) -> Result<Vec<Jwk>, String> {
        let secret = self.secret.as_ref().ok_or("no CLERK_SECRET_KEY")?;
        let mut failure = String::new();
        for attempt in 0..JWKS_ATTEMPTS {
            if attempt > 0 {
                tokio::time::sleep(Duration::from_millis(100 << attempt)).await;
            }
            let sent = self
                .http
                .get(format!("{}/v1/jwks", self.api_url))
                .bearer_auth(secret.expose())
                .send()
                .await;
            match sent {
                Ok(response) if response.status().is_success() => match response.bytes().await {
                    Ok(body) => return parse_keys(&body),
                    Err(error) => failure = error.without_url().to_string(),
                },
                Ok(response) => failure = format!("status {}", response.status().as_u16()),
                Err(error) => failure = error.without_url().to_string(),
            }
        }
        Err(failure)
    }
}

fn parse_keys(body: &[u8]) -> Result<Vec<Jwk>, String> {
    #[derive(Deserialize)]
    struct Jwks {
        keys: Vec<Jwk>,
    }
    let jwks: Jwks = serde_json::from_slice(body).map_err(|_| "unreadable key set")?;
    if jwks.keys.is_empty() {
        Err("empty key set".into())
    } else {
        Ok(jwks.keys)
    }
}

/// `dev-local-token` or `dev-local-token:<suffix>`, only behind the bypass.
fn dev_identity(token: &str) -> Option<String> {
    let rest = token.strip_prefix(DEV_TOKEN)?;
    if rest.is_empty() {
        return Some("dev_local_user".into());
    }
    let suffix = rest.strip_prefix(':')?;
    let allowed = |c: u8| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_' || c == b'-';
    ((1..=32).contains(&suffix.len()) && suffix.bytes().all(allowed))
        .then(|| format!("dev_local_user_{suffix}"))
}

struct Parsed<'a> {
    header: Value,
    payload: Value,
    signature: Vec<u8>,
    /// `header.payload`, the bytes that were signed.
    signed: &'a str,
}

impl<'a> Parsed<'a> {
    fn from_token(token: &'a str) -> Result<Self, Rejection> {
        let mut parts = token.split('.');
        let (Some(header), Some(payload), Some(mac), None) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            return Err(Rejection::Malformed);
        };
        let bytes = |part: &str| BASE64.decode(part).map_err(|_| Rejection::Malformed);
        let json = |part: &str| -> Result<Value, Rejection> {
            serde_json::from_slice(&bytes(part)?).map_err(|_| Rejection::Malformed)
        };
        Ok(Self {
            header: json(header)?,
            payload: json(payload)?,
            signature: bytes(mac)?,
            signed: &token[..header.len() + 1 + payload.len()],
        })
    }

    fn check(&self, key: &Jwk, parties: &[String], now: f64) -> Result<String, Rejection> {
        if self.header.get("typ").is_some_and(|typ| typ != "JWT") {
            return Err(Rejection::Header);
        }
        // An allowlist, so `none` and the HMAC family are not a question.
        let algorithm: &RsaParameters = match self.header.get("alg").and_then(Value::as_str) {
            Some("RS256") => &signature::RSA_PKCS1_2048_8192_SHA256,
            Some("RS384") => &signature::RSA_PKCS1_2048_8192_SHA384,
            Some("RS512") => &signature::RSA_PKCS1_2048_8192_SHA512,
            _ => return Err(Rejection::Header),
        };
        let claim = |name: &str| self.payload.get(name);
        let subject = claim("sub")
            .and_then(Value::as_str)
            .filter(|sub| !sub.is_empty());
        let subject = subject.ok_or(Rejection::Subject)?;

        // A token with no `azp` passes: native apps do not send one.
        if !parties.is_empty()
            && let Some(azp) = claim("azp").filter(|azp| is_truthy(azp))
            && !parties.iter().any(|party| azp == party)
        {
            return Err(Rejection::AuthorizedParty);
        }
        let expires = claim("exp")
            .and_then(Value::as_f64)
            .ok_or(Rejection::Expired)?;
        if expires <= now - CLOCK_SKEW_SECONDS {
            return Err(Rejection::Expired);
        }
        for (name, refusal) in [
            ("nbf", Rejection::NotYetValid),
            ("iat", Rejection::IssuedInTheFuture),
        ] {
            match claim(name).map(Value::as_f64) {
                None => {}
                Some(Some(at)) if at <= now + CLOCK_SKEW_SECONDS => {}
                Some(_) => return Err(refusal),
            }
        }

        // A key says which algorithm it is for, and WebCrypto will not load it
        // for another one.
        if key.alg.is_some() && key.alg.as_deref() != self.header["alg"].as_str() {
            return Err(Rejection::Signature);
        }
        let number = |text: &str| BASE64.decode(text).map_err(|_| Rejection::Signature);
        RsaPublicKeyComponents {
            n: number(&key.n)?,
            e: number(&key.e)?,
        }
        .verify(algorithm, self.signed.as_bytes(), &self.signature)
        .map_err(|_| Rejection::Signature)?;
        Ok(subject.to_owned())
    }
}

fn is_truthy(value: &Value) -> bool {
    !matches!(value, Value::Null | Value::Bool(false)) && value != "" && value != 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_dev_suffix_is_a_short_safe_word() {
        assert_eq!(
            dev_identity("dev-local-token").as_deref(),
            Some("dev_local_user")
        );
        assert_eq!(
            dev_identity("dev-local-token:bob").as_deref(),
            Some("dev_local_user_bob")
        );
        for bad in [
            "dev-local-token:",
            "dev-local-token:Bob",
            "dev-local-tokenx",
            "x",
        ] {
            assert_eq!(dev_identity(bad), None, "{bad}");
        }
        assert_eq!(
            dev_identity(&format!("dev-local-token:{}", "a".repeat(33))),
            None
        );
    }

    fn verifier(dev_bypass: bool) -> Verifier {
        Verifier::new(&config::Auth {
            dev_bypass,
            clerk_secret_key: None,
            clerk_api_url: "http://127.0.0.1:1".into(),
            jwks_ttl: None,
            authorized_parties: vec![],
        })
        .unwrap()
    }

    #[tokio::test]
    async fn the_dev_token_opens_nothing_when_the_bypass_is_off() {
        let ask = async |bypass, header| verifier(bypass).clerk_id(Some(header)).await.unwrap();
        assert!(ask(true, "Bearer dev-local-token").await.is_some());
        assert!(ask(false, "Bearer dev-local-token").await.is_none());
        assert!(ask(true, "dev-local-token").await.is_none());
    }

    #[tokio::test]
    async fn a_known_key_outlives_a_clerk_outage_but_not_for_ever() {
        let verifier = verifier(false);
        let aged = |age: Duration| KeyCache {
            keys: [(
                "k".to_owned(),
                Jwk {
                    kid: "k".into(),
                    alg: None,
                    n: "".into(),
                    e: "".into(),
                },
            )]
            .into(),
            fetched_at: Instant::now().checked_sub(age),
        };
        *verifier.cache.write().unwrap() = aged(JWKS_TTL);
        assert!(verifier.key(Some("k")).await.is_ok());
        *verifier.cache.write().unwrap() = aged(JWKS_STALE_LIMIT);
        assert!(matches!(
            verifier.key(Some("k")).await,
            Err(Rejection::KeysUnavailable(_))
        ));
    }

    /// With Clerk down, requests must not line up behind one another's retries.
    #[tokio::test]
    async fn a_failed_fetch_is_not_repeated_for_every_caller() {
        let mut verifier = verifier(false);
        verifier.secret = Some(Secret::new("sk_test"));
        let first = verifier.key(Some("k")).await.err();
        assert!(matches!(first, Some(Rejection::KeysUnavailable(_))));
        let started = Instant::now();
        for _ in 0..50 {
            let again = verifier.key(Some("k")).await.err();
            assert!(matches!(again, Some(Rejection::KeysUnavailable(_))));
        }
        assert!(started.elapsed() < Duration::from_millis(50));
    }

    fn check(header: &str, payload: &str) -> Rejection {
        let token = format!("{}.{}.AAAA", BASE64.encode(header), BASE64.encode(payload));
        let key = Jwk {
            kid: "k".into(),
            alg: None,
            n: "AQAB".into(),
            e: "AQAB".into(),
        };
        let parsed = Parsed::from_token(&token).unwrap();
        parsed
            .check(&key, &["https://pqp.gg".into()], 1000.0)
            .unwrap_err()
    }

    /// Reaching `Signature` means every claim before it was accepted. Tokens
    /// that really verify are in the contract harness, with a real key.
    #[test]
    fn claims_are_refused_for_their_own_reason() {
        const RS256: &str = r#"{"alg":"RS256","typ":"JWT","kid":"k"}"#;
        let claims = |payload| check(RS256, payload);
        assert_eq!(claims(r#"{"sub":"u","exp":1060}"#), Rejection::Signature);
        assert_eq!(claims(r#"{"sub":"u","exp":996}"#), Rejection::Signature);
        assert_eq!(claims(r#"{"sub":"u","exp":995}"#), Rejection::Expired);
        assert_eq!(claims(r#"{"sub":"u"}"#), Rejection::Expired);
        assert_eq!(claims(r#"{"exp":1060}"#), Rejection::Subject);
        assert_eq!(
            claims(r#"{"sub":"u","exp":1060,"nbf":1006}"#),
            Rejection::NotYetValid
        );
        assert_eq!(
            claims(r#"{"sub":"u","exp":1060,"iat":1006}"#),
            Rejection::IssuedInTheFuture
        );
        assert_eq!(
            claims(r#"{"sub":"u","exp":1060,"iat":"1"}"#),
            Rejection::IssuedInTheFuture
        );
        assert_eq!(
            claims(r#"{"sub":"u","exp":1060,"azp":"https://evil.example"}"#),
            Rejection::AuthorizedParty
        );
    }

    #[test]
    fn only_rsa_signatures_are_considered() {
        let claims = r#"{"sub":"u","exp":1060}"#;
        for alg in ["none", "HS256", "ES256", "RS1"] {
            assert_eq!(
                check(&format!(r#"{{"alg":"{alg}"}}"#), claims),
                Rejection::Header
            );
        }
        assert_eq!(
            check(r#"{"alg":"RS256","typ":"at+jwt"}"#, claims),
            Rejection::Header
        );
    }

    #[test]
    fn a_token_that_is_not_one_is_malformed() {
        for bad in ["", "a", "a.b", "a.b.c", "a.b.c.d", "e30.e30"] {
            assert_eq!(
                Parsed::from_token(bad).err(),
                Some(Rejection::Malformed),
                "{bad}"
            );
        }
    }
}
