//! Who may do what in a server: `requireServerMember` and `requirePermission`.

use pqp_platform::db::{Db, Statement};
use pqp_platform::error::ApiError;
use pqp_protocol::permissions::{self, Inputs, Permissions};
use tokio_postgres::types::Type;
use uuid::Uuid;

static MEMBER: Statement = Statement {
    name: "membership.member",
    sql: "SELECT s.owner_id = $2
            FROM servers s
            JOIN server_members sm ON sm.server_id = s.id AND sm.user_id = $2
           WHERE s.id = $1",
    params: &[Type::UUID, Type::UUID],
};
/// `@everyone` and the cargos this member holds, and no others.
static HELD_ROLES: Statement = Statement {
    name: "membership.heldRoles",
    sql: "SELECT r.permissions, r.is_everyone
            FROM roles r
            LEFT JOIN member_roles mr
              ON mr.role_id = r.id AND mr.server_id = r.server_id AND mr.user_id = $2
           WHERE r.server_id = $1 AND (r.is_everyone OR mr.user_id IS NOT NULL)",
    params: &[Type::UUID, Type::UUID],
};
pub static STATEMENTS: [&Statement; 2] = [&MEMBER, &HELD_ROLES];

/// Whether they own it. Somebody who is not a member hears 404 and not 403, so
/// a server's existence is not something a stranger can test for.
pub async fn require_member(db: &Db, server: Uuid, user: Uuid) -> Result<bool, ApiError> {
    let rows = db.query(&MEMBER, &[&server, &user]).await?;
    rows.first()
        .map(|row| row.get(0))
        .ok_or(ApiError::not_found("Server not found"))
}

pub async fn require_permission(
    db: &Db,
    server: Uuid,
    user: Uuid,
    bit: Permissions,
) -> Result<(), ApiError> {
    let is_owner = require_member(db, server, user).await?;
    let mut everyone = 0;
    let mut roles = Vec::new();
    for row in db.query(&HELD_ROLES, &[&server, &user]).await? {
        match row.get(1) {
            true => everyone = row.get(0),
            false => roles.push(row.get(0)),
        }
    }
    let held = permissions::compute(&Inputs {
        is_owner,
        everyone,
        roles: &roles,
        ..Inputs::default()
    });
    if permissions::has(held, bit) {
        Ok(())
    } else {
        Err(ApiError::forbidden("You do not have permission to do that"))
    }
}
