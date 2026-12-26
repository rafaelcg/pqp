//! `server/src/lib/flags.ts`, the reading half: is this on, for this server?
//!
//! Same rows and same order: the server's own row, the global row, the
//! environment, the flag's own default. The dashboard writes them through Node. A
//! read is a map lookup and never waits; the rows are read again every
//! `FEATURE_FLAGS_TTL_MS`, and at once when the bus says that one changed.
//! While Postgres is away the last answer stands.
//!
//! They are read outside the pool ([`Db::query_alone`]). These are the switches
//! somebody reaches for when things are stuck, and requests that hold every
//! pooled connection must not be able to hold the switch as well.

use std::collections::HashMap;
use std::fmt::Write;
use std::sync::{RwLock, RwLockReadGuard};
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

/// How a flag's variable is read. Node keeps two vocabularies, `exactTrue` and
/// `onUnlessOff`, and a word one of them does not know says nothing.
#[derive(Debug, Clone, Copy)]
pub enum Variable {
    ExactTrue,
    OnUnlessOff,
}

impl Variable {
    fn says(self, raw: &str) -> Option<bool> {
        match self {
            Self::ExactTrue => match raw {
                "true" => Some(true),
                "false" => Some(false),
                _ => None,
            },
            Self::OnUnlessOff => match raw.trim().to_lowercase().as_str() {
                "" => None,
                "false" | "0" | "off" => Some(false),
                _ => Some(true),
            },
        }
    }
}

/// A flag as `FEATURE_FLAGS` in Node defines it. Its variable is its key in
/// capitals.
#[derive(Debug, Clone, Copy)]
pub struct Flag {
    pub key: &'static str,
    pub variable: Variable,
    /// With no row, and no variable that says anything.
    pub default: bool,
    /// Whether a server's own row counts.
    pub per_server: bool,
}

impl Flag {
    /// Off until somebody says exactly `true`.
    pub const fn off(key: &'static str) -> Self {
        Self {
            key,
            variable: Variable::ExactTrue,
            default: false,
            per_server: false,
        }
    }

    /// On until somebody says it is not.
    pub const fn on(key: &'static str) -> Self {
        Self {
            key,
            variable: Variable::OnUnlessOff,
            default: true,
            per_server: false,
        }
    }

    pub const fn per_server(mut self) -> Self {
        self.per_server = true;
        self
    }
}

type Rows = HashMap<(&'static str, Option<Uuid>), bool>;

pub struct Flags {
    known: Vec<Flag>,
    /// What each says with no row at all.
    without_rows: HashMap<&'static str, bool>,
    rows: RwLock<Rows>,
    loaded: RwLock<Option<Instant>>,
    changed: Notify,
    every: Duration,
    line: Mutex<Option<Client>>,
}

/// Every flag as it was at one moment. An answer made of several has to come
/// from one of these: the rows may be replaced between two reads.
pub struct Reading<'a> {
    flags: &'a Flags,
    rows: RwLockReadGuard<'a, Rows>,
}

impl Reading<'_> {
    pub fn is_on(&self, flag: &Flag, server: Option<Uuid>) -> bool {
        let row = |server| self.rows.get(&(flag.key, server)).copied();
        server
            .filter(|_| flag.per_server)
            .and_then(|server| row(Some(server)))
            .or_else(|| row(None))
            .or_else(|| self.flags.without_rows.get(flag.key).copied())
            .unwrap_or(flag.default)
    }
}

impl Flags {
    pub fn new(
        known: &[Flag],
        every: Duration,
        environment: impl Fn(&str) -> Option<String>,
    ) -> Self {
        let read = |flag: &Flag| {
            let said =
                environment(&flag.key.to_uppercase()).and_then(|raw| flag.variable.says(&raw));
            (flag.key, said.unwrap_or(flag.default))
        };
        Self {
            known: known.to_vec(),
            without_rows: known.iter().map(read).collect(),
            rows: RwLock::default(),
            loaded: RwLock::default(),
            changed: Notify::new(),
            every,
            line: Mutex::default(),
        }
    }

    pub fn read(&self) -> Reading<'_> {
        Reading {
            flags: self,
            rows: self.rows.read().unwrap_or_else(|p| p.into_inner()),
        }
    }

    pub fn is_on(&self, flag: &Flag, server: Option<Uuid>) -> bool {
        self.read().is_on(flag, server)
    }

    /// Read them again now. Said by the bus, and by a bus that has just come
    /// back and does not know what it missed.
    pub fn refresh(&self) {
        self.changed.notify_one();
    }

    pub async fn load(&self, db: &Db) -> Result<(), DbError> {
        let keys: Vec<_> = self.known.iter().map(|flag| flag.key).collect();
        let mut line = self.line.lock().await;
        let rows = db.query_alone(&mut line, &ROWS, &[&keys], BUDGET).await?;
        let next = rows
            .iter()
            .filter_map(|row| {
                let key = keys.iter().find(|key| **key == row.get::<_, &str>(0))?;
                Some(((*key, row.get(1)), row.get(2)))
            })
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
        let reading = self.read();
        for flag in &self.known {
            let key = flag.key;
            let on = u8::from(reading.is_on(flag, None));
            let servers = reading
                .rows
                .keys()
                .filter(|(row, server)| *row == key && server.is_some());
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

    const SWITCH: Flag = Flag::off("rust_x").per_server();

    fn flags(flag: Flag, variable: Option<&'static str>, rows: &[(Option<Uuid>, bool)]) -> Flags {
        let flags = Flags::new(&[flag], Duration::from_secs(10), |name| {
            assert_eq!(name, flag.key.to_uppercase());
            variable.map(str::to_owned)
        });
        let rows = rows.iter().map(|(id, on)| ((flag.key, *id), *on));
        *flags.rows.write().unwrap() = rows.collect();
        flags
    }

    #[test]
    fn the_nearest_answer_wins() {
        let (here, there) = (Some(Uuid::from_u128(1)), Some(Uuid::from_u128(2)));
        let on = |flags: &Flags, server| flags.is_on(&SWITCH, server);

        assert!(!on(&flags(SWITCH, None, &[]), here));
        assert!(on(&flags(SWITCH, Some("true"), &[]), here));
        assert!(!on(&flags(SWITCH, Some("true"), &[(None, false)]), here));

        let one_server = flags(SWITCH, None, &[(None, true), (here, false)]);
        assert!(!on(&one_server, here));
        assert!(on(&one_server, there));
        assert!(on(&one_server, None));
    }

    #[test]
    fn a_servers_row_counts_only_where_node_lets_it() {
        let here = Some(Uuid::from_u128(1));
        let everywhere = Flag::on("voice_x");
        assert!(flags(everywhere, None, &[(here, false)]).is_on(&everywhere, here));
        let rows = [(here, true), (None, false)];
        assert!(!flags(everywhere, None, &rows).is_on(&everywhere, here));
    }

    #[test]
    fn each_kind_of_variable_has_its_own_words() {
        let says = |flag: Flag, raw| flags(flag, Some(raw), &[]).is_on(&flag, None);
        for raw in ["TRUE", " true", "1", "on", "", "false"] {
            assert!(!says(SWITCH, raw), "{raw:?}");
        }
        let on = Flag::on("voice_x");
        for raw in ["", " ", "no", "banana", "true"] {
            assert!(says(on, raw), "{raw:?}");
        }
        for raw in ["false", " Off ", "0", "FALSE"] {
            assert!(!says(on, raw), "{raw:?}");
        }
    }
}
