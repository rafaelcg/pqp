//! `server/src/lib/flags.ts`, the reading half: is this on, for this server?
//!
//! Same rows and same order: the server's own row, the global row, the
//! environment, off. The dashboard writes them through Node. A read is a map
//! lookup and never waits; the rows are read again every
//! `FEATURE_FLAGS_TTL_MS`, and at once when the bus says that one changed.
//! While Postgres is away the last answer stands.
//!
//! They are read outside the pool ([`Db::query_alone`]). These are the switches
//! somebody reaches for when things are stuck, and requests that hold every
//! pooled connection must not be able to hold the switch as well.

use std::collections::HashMap;
use std::fmt::Write;
use std::sync::RwLock;
use std::time::{Duration, Instant};

use tokio::sync::{Mutex, Notify};
use tokio_postgres::Client;
use tokio_postgres::types::Type;
use uuid::Uuid;

use crate::db::{Db, DbError, Statement};

/// For one reading, a new connection included.
const BUDGET: Duration = Duration::from_secs(2);
/// After a reading that failed, instead of the whole interval.
const RETRY: Duration = Duration::from_secs(1);

static ROWS: Statement = Statement {
    name: "flags.rows",
    sql: "SELECT key, NULL::uuid, enabled FROM feature_flags
           WHERE enabled IS NOT NULL AND key = ANY($1)
          UNION ALL
          SELECT key, server_id, enabled FROM feature_flag_overrides WHERE key = ANY($1)",
    params: &[Type::TEXT_ARRAY],
};
pub static STATEMENTS: [&Statement; 1] = [&ROWS];

type Rows = HashMap<(String, Option<Uuid>), bool>;

pub struct Flags {
    keys: Vec<&'static str>,
    /// What each says with no row at all. Only the exact word `true` is on.
    environment: HashMap<&'static str, bool>,
    rows: RwLock<Rows>,
    loaded: RwLock<Option<Instant>>,
    changed: Notify,
    every: Duration,
    line: Mutex<Option<Client>>,
}

impl Flags {
    /// A flag's variable is its key in capitals.
    pub fn new(
        keys: &[&'static str],
        every: Duration,
        environment: impl Fn(&str) -> Option<String>,
    ) -> Self {
        let read = |key: &&'static str| {
            let value = environment(&key.to_uppercase());
            (*key, value.as_deref() == Some("true"))
        };
        Self {
            keys: keys.to_vec(),
            environment: keys.iter().map(read).collect(),
            rows: RwLock::default(),
            loaded: RwLock::default(),
            changed: Notify::new(),
            every,
            line: Mutex::default(),
        }
    }

    pub fn is_on(&self, key: &'static str, server: Option<Uuid>) -> bool {
        let rows = self.rows.read().unwrap_or_else(|p| p.into_inner());
        let row = |server| rows.get(&(key.to_owned(), server)).copied();
        server
            .and_then(|server| row(Some(server)))
            .or_else(|| row(None))
            .unwrap_or_else(|| self.environment.get(key).copied().unwrap_or(false))
    }

    /// Read them again now. Said by the bus, and by a bus that has just come
    /// back and does not know what it missed.
    pub fn refresh(&self) {
        self.changed.notify_one();
    }

    pub async fn load(&self, db: &Db) -> Result<(), DbError> {
        let mut line = self.line.lock().await;
        let rows = db
            .query_alone(&mut line, &ROWS, &[&self.keys], BUDGET)
            .await?;
        let next = rows
            .iter()
            .map(|row| ((row.get(0), row.get(1)), row.get(2)))
            .collect();
        *self.rows.write().unwrap_or_else(|p| p.into_inner()) = next;
        *self.loaded.write().unwrap_or_else(|p| p.into_inner()) = Some(Instant::now());
        Ok(())
    }

    pub async fn watch(&self, db: &Db) {
        let mut failing = false;
        loop {
            let pause = if failing {
                RETRY.min(self.every)
            } else {
                self.every
            };
            let _ = tokio::time::timeout(pause, self.changed.notified()).await;
            let result = self.load(db).await;
            if let Err(error) = &result
                && !failing
            {
                crate::event!("flags.loadFailed", error = error);
            }
            failing = result.is_err();
        }
    }

    /// Whether each is on for everybody, how many servers differ, and how old
    /// the answer is: the numbers that show a flip has arrived here.
    pub fn render(&self, out: &mut String) {
        out.push_str("# TYPE pqp_flag_on gauge\n# TYPE pqp_flag_servers gauge\n");
        for key in &self.keys {
            let on = u8::from(self.is_on(key, None));
            let rows = self.rows.read().unwrap_or_else(|p| p.into_inner());
            let servers = rows
                .keys()
                .filter(|(row, server)| row == key && server.is_some());
            let _ = writeln!(out, "pqp_flag_on{{flag=\"{key}\"}} {on}");
            let _ = writeln!(
                out,
                "pqp_flag_servers{{flag=\"{key}\"}} {}",
                servers.count()
            );
        }
        let loaded = *self.loaded.read().unwrap_or_else(|p| p.into_inner());
        if let Some(loaded) = loaded {
            let age = loaded.elapsed().as_secs();
            let _ = writeln!(
                out,
                "# TYPE pqp_flags_age_seconds gauge\npqp_flags_age_seconds {age}"
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "rust_x";

    fn flags(environment: Option<&'static str>, rows: &[(Option<Uuid>, bool)]) -> Flags {
        let flags = Flags::new(&[KEY], Duration::from_secs(10), |name| {
            assert_eq!(name, "RUST_X");
            environment.map(str::to_owned)
        });
        let rows = rows.iter().map(|(id, on)| ((KEY.to_owned(), *id), *on));
        *flags.rows.write().unwrap() = rows.collect();
        flags
    }

    #[test]
    fn the_nearest_answer_wins() {
        let (here, there) = (Some(Uuid::from_u128(1)), Some(Uuid::from_u128(2)));
        let on = |flags: &Flags, server| flags.is_on(KEY, server);

        assert!(!on(&flags(None, &[]), here));
        assert!(!on(&flags(Some("TRUE"), &[]), here), "Node's exact word");
        assert!(on(&flags(Some("true"), &[]), here));
        assert!(!on(&flags(Some("true"), &[(None, false)]), here));

        let one_server = flags(None, &[(None, true), (here, false)]);
        assert!(!on(&one_server, here));
        assert!(on(&one_server, there));
        assert!(on(&one_server, None));
    }
}
