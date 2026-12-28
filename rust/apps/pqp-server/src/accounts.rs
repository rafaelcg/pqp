//! The accounts that asked a moment ago, for the reads that need nothing else.
//!
//! The configs are asked for by everybody at once, when the app opens and after
//! every deploy, and Node answers them without the database: it remembers the
//! account for a minute and the age gate for half of one. Without this each of
//! them would be a query that Node does not make, and an outage would take away
//! answers that Node still gives.
//!
//! What is remembered is that an account exists and may use the app. Nobody is
//! remembered as refused. What it may do in a server is never remembered
//! (`membership.rs`), and none of that is asked here: these answers are the same
//! for everybody.
//!
//! - After [`FRESH`] an account is read again, behind the answer.
//! - After [`KEPT`], which is as long as Node keeps one, it is gone, whatever the
//!   database is doing.
//! - `auth.evictUser` on the bus drops it at once. Frames missed while the bus
//!   was away are why everything is dropped when it is back. A process that does
//!   not listen to the bus remembers nobody.
//!
//! Everybody arrives at once after a deploy, so requests of one person that find
//! nothing here share a query, and at most [`BEHIND`] are read again at a time.
//! Otherwise either crowd would open as many connections as the pool may have.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::{Duration, Instant};

use pqp_platform::db::{Db, DbError, Statement};
use tokio::sync::{OnceCell, Semaphore};
use tokio_postgres::types::Type;
use uuid::Uuid;

use crate::identity::{Account, AgeGate};

const FRESH: Duration = Duration::from_secs(30);
const KEPT: Duration = Duration::from_secs(60);
/// Between two attempts to read the same account again.
const AGAIN: Duration = Duration::from_secs(5);
/// How many are read again at a time.
const BEHIND: usize = 2;
/// For reading one again behind the answer, the wait for its turn included.
const BUDGET: Duration = Duration::from_secs(2);

/// An account whose deletion has begun is nobody here, as in `membership.rs`.
pub static ACCOUNT: Statement = Statement {
    name: "accounts.one",
    sql: "SELECT id, age_checked_at IS NOT NULL, age_check_passed FROM users
           WHERE clerk_id = $1 AND deletion_started_at IS NULL",
    params: &[Type::TEXT],
};

struct Entry {
    id: Uuid,
    /// When the question was asked, not when the answer came.
    read: Instant,
    /// When it is to be read again.
    due: Instant,
}

/// A query that several requests may be waiting for, and how it ended. That it
/// failed is for all of them: one after another they would each wait in vain.
type Lookup = OnceCell<Result<Option<Account>, Failed>>;

/// A failure that can be told more than once. Whoever asked has the whole error.
#[derive(Debug, Clone, Copy)]
enum Failed {
    Away,
    Slow,
    Otherwise,
}

impl From<&DbError> for Failed {
    fn from(error: &DbError) -> Self {
        match error {
            DbError::Unavailable => Self::Away,
            DbError::PoolTimeout | DbError::NoReply(_) => Self::Slow,
            stopped if stopped.is_cancelled() => Self::Slow,
            _ => Self::Otherwise,
        }
    }
}

impl From<Failed> for DbError {
    fn from(failed: Failed) -> Self {
        match failed {
            Failed::Away => Self::Unavailable,
            Failed::Slow => Self::NoReply(ACCOUNT.name),
            Failed::Otherwise => Self::Connect("the lookup it shared failed".into()),
        }
    }
}

#[derive(Default)]
struct Kept {
    entries: HashMap<String, Entry>,
    lookups: HashMap<String, Weak<Lookup>>,
    /// Counts what was dropped, so that an answer that was on its way meanwhile
    /// is not put back.
    dropped: u64,
}

pub struct Accounts {
    db: Arc<Db>,
    /// Whether this process hears that an account is gone.
    listening: bool,
    kept: Mutex<Kept>,
    behind: Semaphore,
}

impl Accounts {
    pub fn new(db: Arc<Db>, listening: bool) -> Self {
        Self {
            db,
            listening,
            kept: Mutex::default(),
            behind: Semaphore::new(BEHIND),
        }
    }

    /// `None` for an account that Node has not created yet or is deleting.
    pub async fn find(
        self: &Arc<Self>,
        clerk_id: &str,
        deadline: Instant,
    ) -> Result<Option<Account>, DbError> {
        let Some((id, due)) = self.recall(clerk_id, Instant::now()) else {
            return self.look_up(clerk_id, deadline).await;
        };
        if due {
            let (accounts, clerk_id) = (self.clone(), clerk_id.to_owned());
            // If it fails, there is another attempt in a moment.
            tokio::spawn(async move {
                let deadline = Instant::now() + BUDGET;
                let turn = tokio::time::timeout_at(deadline.into(), accounts.behind.acquire());
                if let Ok(Ok(_turn)) = turn.await {
                    drop(accounts.ask(&clerk_id, deadline).await);
                }
            });
        }
        Ok(Some(Account {
            id,
            age_gate: AgeGate::Passed,
        }))
    }

    /// If whoever is asking goes away, the next one waiting asks.
    async fn look_up(&self, clerk_id: &str, deadline: Instant) -> Result<Option<Account>, DbError> {
        let mut waited = false;
        loop {
            let (lookup, mut own, mut error) = (self.board(clerk_id), waited, None);
            let outcome = lookup
                .get_or_init(|| async {
                    own = true;
                    let asked = self.ask(clerk_id, deadline).await;
                    asked.map_err(|why| Failed::from(&*error.insert(why)))
                })
                .await;
            let account = outcome.map_err(|failed| error.unwrap_or_else(|| failed.into()))?;
            // A refusal may have been read before this request was made, and
            // somebody who has just said their age has to be let in. The next
            // one began after that.
            if own || account.is_some_and(|account| account.age_gate == AgeGate::Passed) {
                return Ok(account);
            }
            waited = true;
        }
    }

    fn board(&self, clerk_id: &str) -> Arc<Lookup> {
        let mut kept = self.lock();
        let under_way = kept.lookups.get(clerk_id).and_then(Weak::upgrade);
        under_way
            .filter(|lookup| !lookup.initialized())
            .unwrap_or_else(|| {
                let lookup = Arc::default();
                kept.lookups
                    .insert(clerk_id.to_owned(), Arc::downgrade(&lookup));
                lookup
            })
    }

    async fn ask(&self, clerk_id: &str, deadline: Instant) -> Result<Option<Account>, DbError> {
        let (asked, dropped) = (Instant::now(), self.lock().dropped);
        let rows = self
            .db
            .query_by(Some(deadline), &ACCOUNT, &[&clerk_id])
            .await?;
        let account = rows.first().map(|row| Account {
            id: row.get(0),
            age_gate: AgeGate::new(row.get(1), row.get(2)),
        });
        self.note(clerk_id, account.as_ref(), asked, dropped);
        Ok(account)
    }

    /// The account, and whether it is this caller's turn to read it again.
    fn recall(&self, clerk_id: &str, now: Instant) -> Option<(Uuid, bool)> {
        let mut kept = self.lock();
        let entry = kept.entries.get_mut(clerk_id)?;
        if now >= entry.read + KEPT {
            return None;
        }
        let due = now >= entry.due;
        if due {
            entry.due = now + AGAIN;
        }
        Some((entry.id, due))
    }

    fn note(&self, clerk_id: &str, account: Option<&Account>, asked: Instant, dropped: u64) {
        let mut kept = self.lock();
        match account.filter(|account| account.age_gate == AgeGate::Passed) {
            Some(account) if self.listening && kept.dropped == dropped => {
                let entry = Entry {
                    id: account.id,
                    read: asked,
                    due: asked + FRESH,
                };
                kept.entries.insert(clerk_id.to_owned(), entry);
            }
            Some(_) => {}
            None => drop(kept.entries.remove(clerk_id)),
        }
    }

    pub fn forget(&self, clerk_id: &str) {
        let mut kept = self.lock();
        kept.entries.remove(clerk_id);
        kept.lookups.remove(clerk_id);
        kept.dropped += 1;
    }

    pub fn forget_everybody(&self) {
        let mut kept = self.lock();
        kept.entries.clear();
        kept.lookups.clear();
        kept.dropped += 1;
    }

    /// Lets go of the memory of people who have left.
    pub fn sweep(&self, now: Instant) {
        let mut kept = self.lock();
        kept.entries.retain(|_, entry| now < entry.read + KEPT);
        kept.lookups.retain(|_, lookup| lookup.strong_count() > 0);
    }

    fn lock(&self) -> MutexGuard<'_, Kept> {
        self.kept.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pqp_platform::breaker::Breaker;
    use pqp_platform::config::{Database, Secret};

    const ANA: &str = "user_ana";

    fn accounts(listening: bool) -> Accounts {
        let nowhere = Database {
            url: Secret::new("postgres://nobody@127.0.0.1:1/nothing"),
            tls: false,
            ca: None,
            pool_max: 1,
            query_timeout: None,
        };
        let db = Db::new(&nowhere, Arc::new(Breaker::new(true))).unwrap();
        Accounts::new(Arc::new(db), listening)
    }

    fn account(age_gate: AgeGate) -> Account {
        Account {
            id: Uuid::from_u128(1),
            age_gate,
        }
    }

    #[test]
    fn an_account_is_read_again_in_time_and_never_kept_past_its_minute() {
        let (all, start) = (accounts(true), Instant::now());
        all.note(ANA, Some(&account(AgeGate::Passed)), start, 0);
        let due = |after| all.recall(ANA, start + after).map(|(_, due)| due);
        assert_eq!(due(FRESH - Duration::from_millis(1)), Some(false));
        assert_eq!(due(FRESH), Some(true));
        assert_eq!(due(FRESH), Some(false), "one caller at a time");
        assert_eq!(due(FRESH + AGAIN), Some(true), "the first attempt failed");
        assert_eq!(due(KEPT), None);
        all.sweep(start + KEPT);
        assert!(all.lock().entries.is_empty());
    }

    #[test]
    fn an_answer_that_was_on_its_way_does_not_bring_somebody_back() {
        let (all, now) = (accounts(true), Instant::now());
        for forget in [
            (|all: &Accounts| all.forget(ANA)) as fn(&Accounts),
            Accounts::forget_everybody,
        ] {
            let before = all.lock().dropped;
            all.note(ANA, Some(&account(AgeGate::Passed)), now, before);
            assert!(all.recall(ANA, now).is_some());
            forget(&all);
            assert!(all.recall(ANA, now).is_none());
            all.note(ANA, Some(&account(AgeGate::Passed)), now, before);
            assert!(all.recall(ANA, now).is_none());
        }
    }

    #[test]
    fn requests_share_a_lookup_until_it_is_answered_or_the_account_is_gone() {
        let all = accounts(true);
        let first = all.board(ANA);
        assert!(Arc::ptr_eq(&first, &all.board(ANA)));
        all.forget(ANA);
        let second = all.board(ANA);
        assert!(!Arc::ptr_eq(&first, &second));
        second.set(Ok(None)).unwrap();
        assert!(!Arc::ptr_eq(&second, &all.board(ANA)));
        all.sweep(Instant::now());
        assert!(all.lock().lookups.is_empty());
    }

    #[test]
    fn nobody_is_remembered_as_refused_or_without_the_bus() {
        let now = Instant::now();
        let all = accounts(true);
        all.note(ANA, Some(&account(AgeGate::Passed)), now, 0);
        for gone in [
            Some(account(AgeGate::Blocked)),
            Some(account(AgeGate::Pending)),
            None,
        ] {
            all.note(ANA, gone.as_ref(), now, 0);
            assert!(all.recall(ANA, now).is_none());
        }
        let deaf = accounts(false);
        deaf.note(ANA, Some(&account(AgeGate::Passed)), now, 0);
        assert!(deaf.recall(ANA, now).is_none());
    }
}
