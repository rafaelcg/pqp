//! `server/src/lib/db-breaker.ts`: stop asking a database that is not there.
//!
//! While the breaker is not closed every statement is refused in microseconds
//! instead of queueing for ten seconds. Half-open refuses ordinary traffic too:
//! only the breaker's own probe is allowed to find out whether it is over.

use std::fmt;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

/// More callers than this waiting for a connection is a queue, not a burst.
pub const QUEUE_THRESHOLD: usize = 8;
/// How long it must stay bad before the breaker opens.
pub const GRACE: Duration = Duration::from_millis(5_000);
/// Open and silent for this long, then one trial.
pub const COOLDOWN: Duration = Duration::from_millis(5_000);
pub const PROBE_INTERVAL: Duration = Duration::from_millis(2_000);
/// A probe slower than this counts as a failed one.
pub const PROBE_BUDGET: Duration = Duration::from_millis(750);
const SUCCESSES_TO_CLOSE: u32 = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    Closed,
    Open,
    HalfOpen,
}

impl fmt::Display for State {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Closed => "closed",
            Self::Open => "open",
            Self::HalfOpen => "half-open",
        })
    }
}

struct Core {
    state: State,
    queue_bad_since: Option<Instant>,
    probe_bad_since: Option<Instant>,
    opened_at: Instant,
    good_trials: u32,
}

pub struct Breaker {
    /// `DB_BREAKER=off`: still watches and logs, refuses nobody.
    enabled: bool,
    core: Mutex<Core>,
    opened: AtomicU64,
    rejected: AtomicU64,
}

impl Breaker {
    pub fn new(enabled: bool) -> Self {
        Self {
            enabled,
            core: Mutex::new(Core {
                state: State::Closed,
                queue_bad_since: None,
                probe_bad_since: None,
                opened_at: Instant::now(),
                good_trials: 0,
            }),
            opened: AtomicU64::new(0),
            rejected: AtomicU64::new(0),
        }
    }

    pub fn state(&self) -> State {
        self.lock().state
    }

    pub fn opened(&self) -> u64 {
        self.opened.load(Ordering::Relaxed)
    }

    pub fn rejected(&self) -> u64 {
        self.rejected.load(Ordering::Relaxed)
    }

    /// Asked before every statement. False means do not touch the pool.
    pub fn admits(&self) -> bool {
        if !self.enabled || self.state() == State::Closed {
            return true;
        }
        self.rejected.fetch_add(1, Ordering::Relaxed);
        false
    }

    /// Start of a tick. False while the breaker is open and cooling down, when
    /// even a probe would be one more knock on a door that is shut.
    pub fn wants_probe(&self, now: Instant) -> bool {
        let mut core = self.lock();
        if core.state != State::Open {
            return true;
        }
        if now.duration_since(core.opened_at) < COOLDOWN {
            return false;
        }
        core.good_trials = 0;
        self.go(&mut core, State::HalfOpen, now);
        true
    }

    /// End of a tick: what the probe found, and how long the queue is.
    pub fn observe(&self, now: Instant, probe_ok: bool, waiting: usize) {
        let mut core = self.lock();
        let queue_bad = waiting > QUEUE_THRESHOLD;
        match core.state {
            State::Open => {}
            State::HalfOpen if !probe_ok || queue_bad => self.go(&mut core, State::Open, now),
            State::HalfOpen => {
                core.good_trials += 1;
                if core.good_trials >= SUCCESSES_TO_CLOSE {
                    core.queue_bad_since = None;
                    core.probe_bad_since = None;
                    self.go(&mut core, State::Closed, now);
                }
            }
            State::Closed => {
                let mark = |since: Option<Instant>, bad: bool| bad.then(|| since.unwrap_or(now));
                core.queue_bad_since = mark(core.queue_bad_since, queue_bad);
                core.probe_bad_since = mark(core.probe_bad_since, !probe_ok);
                let too_long = |since: Option<Instant>| {
                    since.is_some_and(|since| now.duration_since(since) >= GRACE)
                };
                if too_long(core.queue_bad_since) || too_long(core.probe_bad_since) {
                    self.go(&mut core, State::Open, now);
                }
            }
        }
    }

    fn go(&self, core: &mut Core, to: State, now: Instant) {
        crate::event!("db.breaker.stateChange", from = core.state, to = to);
        if to == State::Open {
            core.opened_at = now;
            self.opened.fetch_add(1, Ordering::Relaxed);
        }
        core.state = to;
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Core> {
        self.core
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Ticks once per probe interval until `ticks` have passed.
    fn run(breaker: &Breaker, from: Instant, ticks: u32, ok: bool, waiting: usize) -> Instant {
        let mut now = from;
        for _ in 0..ticks {
            if breaker.wants_probe(now) {
                breaker.observe(now, ok, waiting);
            }
            now += PROBE_INTERVAL;
        }
        now
    }

    #[test]
    fn one_bad_probe_is_not_an_outage() {
        let breaker = Breaker::new(true);
        let now = run(&breaker, Instant::now(), 2, false, 0);
        let now = run(&breaker, now, 1, true, 0);
        run(&breaker, now, 2, false, 0);
        assert_eq!(breaker.state(), State::Closed);
        assert!(breaker.admits());
    }

    #[test]
    fn a_sustained_failure_opens_it_and_everybody_is_refused() {
        let breaker = Breaker::new(true);
        run(&breaker, Instant::now(), 4, false, 0);
        assert_eq!(breaker.state(), State::Open);
        assert!(!breaker.admits());
        assert_eq!((breaker.opened(), breaker.rejected()), (1, 1));
    }

    #[test]
    fn a_queue_alone_opens_it() {
        let breaker = Breaker::new(true);
        run(&breaker, Instant::now(), 4, true, QUEUE_THRESHOLD);
        assert_eq!(breaker.state(), State::Closed);
        run(&breaker, Instant::now(), 4, true, QUEUE_THRESHOLD + 1);
        assert_eq!(breaker.state(), State::Open);
    }

    #[test]
    fn it_closes_on_the_second_good_trial_and_refuses_until_then() {
        let breaker = Breaker::new(true);
        let now = run(&breaker, Instant::now(), 4, false, 0);
        let later = now + COOLDOWN;
        assert!(breaker.wants_probe(later));
        breaker.observe(later, true, 0);
        assert_eq!(breaker.state(), State::HalfOpen);
        assert!(!breaker.admits(), "a trial is not an invitation");
        run(&breaker, later + PROBE_INTERVAL, 1, true, 0);
        assert_eq!(breaker.state(), State::Closed);
    }

    #[test]
    fn a_bad_trial_starts_the_cooldown_again() {
        let breaker = Breaker::new(true);
        let later = run(&breaker, Instant::now(), 4, false, 0) + COOLDOWN;
        assert!(breaker.wants_probe(later));
        breaker.observe(later, false, 0);
        assert_eq!(breaker.state(), State::Open);
        assert!(!breaker.wants_probe(later + COOLDOWN / 2));
    }

    #[test]
    fn switched_off_it_watches_and_refuses_nobody() {
        let breaker = Breaker::new(false);
        run(&breaker, Instant::now(), 4, false, 0);
        assert_eq!(breaker.state(), State::Open);
        assert!(breaker.admits());
    }
}
