//! The pool half of `/ready` (`server/src/services/ready.ts`): a queue or a
//! full pool is normal for a moment and a fault when it lasts.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::db::PoolStats;

const QUEUE_GRACE: Duration = Duration::from_secs(10);
const FULL_GRACE: Duration = Duration::from_secs(30);
pub const SAMPLE_INTERVAL: Duration = Duration::from_secs(1);

#[derive(Default)]
struct Since {
    queued: Option<Instant>,
    full: Option<Instant>,
}

#[derive(Default)]
pub struct PoolHealth(Mutex<Since>);

impl PoolHealth {
    /// Records one sample and says whether the pool is healthy.
    pub fn sample(&self, now: Instant, stats: PoolStats) -> bool {
        let mut since = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mark = |was: Option<Instant>, bad: bool| bad.then(|| was.unwrap_or(now));
        since.queued = mark(since.queued, stats.waiting > 0);
        since.full = mark(since.full, stats.in_use >= stats.max);
        let within = |start: Option<Instant>, grace| {
            start.is_none_or(|start| now.duration_since(start) <= grace)
        };
        within(since.queued, QUEUE_GRACE) && within(since.full, FULL_GRACE)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_lasting_queue_or_a_lasting_full_pool_is_a_fault() {
        let health = PoolHealth::default();
        let start = Instant::now();
        let queued = PoolStats {
            in_use: 1,
            max: 4,
            waiting: 1,
        };
        let full = PoolStats {
            in_use: 4,
            max: 4,
            waiting: 0,
        };
        assert!(health.sample(start, queued));
        assert!(!health.sample(start + Duration::from_secs(11), queued));
        assert!(health.sample(start + Duration::from_secs(12), full));
        assert!(health.sample(start + Duration::from_secs(40), full));
        assert!(!health.sample(start + Duration::from_secs(43), full));
    }
}
