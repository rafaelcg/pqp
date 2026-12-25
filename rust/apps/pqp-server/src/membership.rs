//! Who is asking, what they may do in a server, and what they asked for:
//! `resolveAuthSession`, `requireServerMember` and `requirePermission`, in one
//! question to Postgres.
//!
//! Node remembers the account and the membership for up to a minute, and
//! listens for the messages that say one of them changed. We remember neither.
//! Everything is read by one statement from one moment of the database, so
//! there is nothing that can be out of date and no message that can be missed.
//!
//! The statement leaves the list out for somebody who may not have it, which
//! saves the work. It does not decide: [`Caller::may`] does, and the statement
//! only has to let through everybody that would.

use std::time::Instant;

use pqp_platform::db::{Db, DbError, Statement};
use pqp_platform::error::ApiError;
use pqp_protocol::permissions::{self, Inputs, Permissions};
use tokio_postgres::Row;
use tokio_postgres::types::Type;
use uuid::Uuid;

use crate::identity::{Account, AgeGate};

/// A list of one server's rows. `$1` is the caller's Clerk id, `$2` the server.
/// The caller comes first in every row, and is there even when no list is.
/// An account whose deletion has begun is nobody here: whether it may still be
/// let in is Node's to say.
macro_rules! gated {
    ($columns:literal FROM $table:literal ORDER BY $order:literal) => {
        concat!(
            "WITH person AS (
               SELECT u.id, u.age_checked_at IS NOT NULL AS asked, u.age_check_passed AS passed,
                      s.owner_id = u.id AS is_owner
                 FROM users u
                 LEFT JOIN (servers s JOIN server_members sm ON sm.server_id = s.id)
                   ON s.id = $2 AND sm.user_id = u.id
                WHERE u.clerk_id = $1 AND u.deletion_started_at IS NULL
             ), caller AS MATERIALIZED (
               SELECT person.*,
                      CASE WHEN is_owner IS NOT NULL AND $3::bigint <> 0 THEN (
                        SELECT bit_or(r.permissions)
                          FROM roles r
                          LEFT JOIN member_roles mr
                            ON mr.role_id = r.id AND mr.server_id = r.server_id
                           AND mr.user_id = person.id
                         WHERE r.server_id = $2 AND (r.is_everyone OR mr.user_id IS NOT NULL)
                      ) END AS held
                 FROM person
             )
             SELECT caller.id, asked, passed, is_owner, held, list.*
               FROM caller
               LEFT JOIN LATERAL (
                 SELECT ",
            $columns,
            " FROM ",
            $table,
            " WHERE of_server = $2 AND passed AND is_owner IS NOT NULL
                    AND ($3 = 0 OR is_owner OR held & $3 <> 0)
                 OFFSET 0
               ) list ON TRUE
              ORDER BY ",
            $order
        )
    };
}
pub(crate) use gated;

/// Where the list's own columns begin.
pub const LIST: usize = 5;
pub const PARAMS: &[Type] = &[Type::TEXT, Type::UUID, Type::INT8];

/// What a route reads, and what it takes to read it. No bit is any member.
pub struct List {
    pub statement: &'static Statement,
    pub needs: Option<Permissions>,
}

pub struct Caller {
    pub account: Account,
    /// `None` for somebody who is not in the server, or a server that is not.
    is_owner: Option<bool>,
    held: Permissions,
}

/// The caller, if Node has created their account and is not deleting it, and the
/// rows of the list.
pub async fn ask(
    db: &Db,
    clerk_id: &str,
    server: Option<Uuid>,
    list: &List,
    deadline: Instant,
) -> Result<Option<(Caller, Vec<Row>)>, DbError> {
    let any_of = worth_reading_for(list.needs);
    let mut rows = db
        .query_by(
            Some(deadline),
            list.statement,
            &[&clerk_id, &server, &any_of],
        )
        .await?;
    let Some(row) = rows.first() else {
        return Ok(None);
    };
    let caller = Caller {
        account: Account {
            id: row.get(0),
            age_gate: AgeGate::new(row.get(1), row.get(2)),
        },
        is_owner: row.get(3),
        held: row.get::<_, Option<_>>(4).unwrap_or(0),
    };
    // One row with nothing beside the caller: an empty list, or none for them.
    rows.retain(|row| !matches!(row.try_get::<_, Option<Uuid>>(LIST), Ok(None)));
    Ok(Some((caller, rows)))
}

/// Without one of these bits nobody but the owner gets through [`Caller::may`].
fn worth_reading_for(needs: Option<Permissions>) -> Permissions {
    needs.map_or(0, |bit| bit | permissions::ADMINISTRATOR)
}

impl Caller {
    /// Somebody who is not a member hears 404 and not 403, so a server's
    /// existence is not something a stranger can test for.
    pub fn may(&self, needs: Option<Permissions>) -> Result<(), ApiError> {
        let is_owner = self
            .is_owner
            .ok_or(ApiError::not_found("Server not found"))?;
        let Some(bit) = needs else { return Ok(()) };
        let held = permissions::compute(&Inputs {
            is_owner,
            everyone: self.held,
            ..Inputs::default()
        });
        if permissions::has(held, bit) {
            Ok(())
        } else {
            Err(ApiError::forbidden("You do not have permission to do that"))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// If the statement were ever stricter than the rule, somebody allowed
    /// would be shown an empty list. Every bit, alone and with every other.
    #[test]
    fn the_statement_reads_the_list_for_everybody_the_rule_lets_in() {
        let bits: Vec<_> = permissions::NAMED.iter().map(|(_, bit)| *bit).collect();
        for needs in &bits {
            for one in &bits {
                for other in &bits {
                    let held = one | other | permissions::VIEW_CHANNEL;
                    let caller = Caller {
                        account: Account {
                            id: Uuid::nil(),
                            age_gate: AgeGate::Passed,
                        },
                        is_owner: Some(false),
                        held,
                    };
                    let reads = held & worth_reading_for(Some(*needs)) != 0;
                    assert!(reads || caller.may(Some(*needs)).is_err());
                }
            }
        }
    }
}
