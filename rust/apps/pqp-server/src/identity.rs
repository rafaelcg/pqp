//! The account behind a verified token.
//!
//! Read only. Node's `resolveDbUser` also creates the account on a first
//! sign-in, copies profile changes from Clerk, and knows character and
//! load-test identities. Until accounts move (step 7 of
//! `docs/plans/RUST_BACKEND.md`) a request from one of those has to be forwarded
//! to Node, and forwarding is step 1: nothing here can be live before it.

use pqp_platform::db::{Db, DbError, Statement};
use tokio_postgres::types::Type;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AgeGate {
    Pending,
    Passed,
    Blocked,
}

impl AgeGate {
    /// The refusal every route but a handful gives to an account that is not
    /// through the gate. None of the exempt ones is served here.
    pub fn refusal(self) -> Option<&'static str> {
        match self {
            Self::Passed => None,
            Self::Pending => {
                Some("Confirm your date of birth to continue. pqp is for people aged 18 and over.")
            }
            Self::Blocked => {
                Some("This account cannot be used. The date of birth on file is under 18.")
            }
        }
    }
}

pub struct Account {
    pub id: Uuid,
    pub age_gate: AgeGate,
}

static ACCOUNT: Statement = Statement {
    name: "identity.account",
    sql: "SELECT id, age_checked_at IS NOT NULL, age_check_passed FROM users WHERE clerk_id = $1",
    params: &[Type::TEXT],
};
pub static STATEMENTS: [&Statement; 1] = [&ACCOUNT];

pub async fn load(db: &Db, clerk_id: &str) -> Result<Option<Account>, DbError> {
    let rows = db.query(&ACCOUNT, &[&clerk_id]).await?;
    Ok(rows.first().map(|row| Account {
        id: row.get(0),
        age_gate: match (row.get(1), row.get(2)) {
            (false, _) => AgeGate::Pending,
            (true, Some(true)) => AgeGate::Passed,
            // Answered and not passed, whatever is in the column.
            (true, _) => AgeGate::Blocked,
        },
    }))
}
