//! `server/src/lib/rate-limit.ts`: token buckets held in this process.
//!
//! Per process is a property to remember while two backends run side by side:
//! an account spending its budget on Node still has a whole one here.

use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::config::Bucket;

const IDLE_TTL: Duration = Duration::from_secs(600);

struct Entry {
    tokens: f64,
    updated_at: Instant,
}

struct State {
    entries: HashMap<String, Entry>,
    last_sweep: Instant,
}

pub struct RateLimiter {
    budget: Bucket,
    state: Mutex<State>,
}

impl RateLimiter {
    pub fn new(budget: Bucket) -> Self {
        let state = State {
            entries: HashMap::new(),
            last_sweep: Instant::now(),
        };
        Self {
            budget,
            state: Mutex::new(state),
        }
    }

    /// Spends a token, or says how many whole seconds until there is one.
    pub fn take(&self, key: &str) -> Result<(), u64> {
        self.take_at(key, Instant::now())
    }

    fn take_at(&self, key: &str, now: Instant) -> Result<(), u64> {
        let Bucket {
            capacity,
            refill_per_second,
        } = self.budget;
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if now.duration_since(state.last_sweep) >= IDLE_TTL {
            state.last_sweep = now;
            state
                .entries
                .retain(|_, entry| now.duration_since(entry.updated_at) <= IDLE_TTL);
        }
        let entry = state.entries.entry(key.to_owned()).or_insert(Entry {
            tokens: capacity,
            updated_at: now,
        });
        let elapsed = now.duration_since(entry.updated_at).as_secs_f64();
        entry.tokens = capacity.min(entry.tokens + elapsed * refill_per_second);
        entry.updated_at = now;
        if entry.tokens < 1.0 {
            return Err(((1.0 - entry.tokens) / refill_per_second).ceil() as u64);
        }
        entry.tokens -= 1.0;
        Ok(())
    }
}

/// Who is calling, for the address-keyed buckets.
///
/// The Nth hop from the RIGHT of `X-Forwarded-For`, where N is how many proxies
/// are ours: everything to its left was typed by the caller. A shorter chain
/// than configured falls through to the socket rather than guessing.
pub fn client_address<'a>(
    forwarded: impl Iterator<Item = &'a str>,
    hops: usize,
    socket: IpAddr,
) -> String {
    if hops > 0 {
        let chain: Vec<&str> = forwarded
            .flat_map(|line| line.split(','))
            .map(str::trim)
            .filter(|p| !p.is_empty())
            .collect();
        if let Some(hop) = chain
            .len()
            .checked_sub(hops)
            .and_then(|index| chain.get(index))
        {
            return (*hop).to_owned();
        }
    }
    socket.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_burst_is_spent_then_refills_at_the_rate() {
        let limiter = RateLimiter::new(Bucket {
            capacity: 2.0,
            refill_per_second: 0.5,
        });
        let start = Instant::now();
        assert_eq!(limiter.take_at("a", start), Ok(()));
        assert_eq!(limiter.take_at("a", start), Ok(()));
        assert_eq!(limiter.take_at("a", start), Err(2));
        assert_eq!(
            limiter.take_at("b", start),
            Ok(()),
            "one caller never spends another's"
        );
        assert_eq!(limiter.take_at("a", start + Duration::from_secs(2)), Ok(()));
    }

    #[test]
    fn idle_callers_are_forgotten() {
        let limiter = RateLimiter::new(Bucket {
            capacity: 1.0,
            refill_per_second: 1.0,
        });
        let start = Instant::now();
        for i in 0..50 {
            let _ = limiter.take_at(&i.to_string(), start);
        }
        let _ = limiter.take_at("late", start + IDLE_TTL + Duration::from_secs(1));
        assert_eq!(limiter.state.lock().unwrap().entries.len(), 1);
    }

    #[test]
    fn a_caller_cannot_choose_their_own_address() {
        let socket: IpAddr = "10.0.0.9".parse().unwrap();
        let spoofed = ["1.1.1.1, 203.0.113.7"];
        assert_eq!(
            client_address(spoofed.into_iter(), 1, socket),
            "203.0.113.7"
        );
        assert_eq!(client_address(spoofed.into_iter(), 0, socket), "10.0.0.9");
        assert_eq!(client_address(spoofed.into_iter(), 3, socket), "10.0.0.9");
        assert_eq!(
            client_address(["1.1.1.1", "2.2.2.2"].into_iter(), 1, socket),
            "2.2.2.2"
        );
    }
}
