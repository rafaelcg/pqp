//! The read half of a server's settings: cargos, invites, bans.
//!
//! Chosen as the first group because it is small and still exercises all of
//! it: membership, two permissions, nullable columns, timestamps, big integers
//! and orderings. Column lists and `ORDER BY` are Node's, to the letter.

use pqp_platform::db::{Db, Statement};
use pqp_platform::error::ApiError;
use pqp_protocol::permissions;
use pqp_protocol::server_admin::{
    Ban, BanList, Invite, InviteList, Role, RoleList, SYSTEM_KEYS, format_user_tag,
};
use pqp_protocol::time::to_iso_string;
use tokio_postgres::Row;
use tokio_postgres::types::Type;
use uuid::Uuid;

use crate::membership::{require_member, require_permission};

static ROLES: Statement = Statement {
    name: "serverAdmin.roles",
    sql: "SELECT id, server_id, name, color, hoist, mentionable, permissions, position,
                 is_everyone, system_key, show_badge
            FROM roles WHERE server_id = $1 ORDER BY position ASC, name ASC",
    params: &[Type::UUID],
};
static INVITES: Statement = Statement {
    name: "serverAdmin.invites",
    sql: "SELECT id, code, server_id, max_uses, uses, expires_at, created_at
            FROM server_invites WHERE server_id = $1 ORDER BY created_at DESC",
    params: &[Type::UUID],
};
static BANS: Statement = Statement {
    name: "serverAdmin.bans",
    sql: "SELECT b.user_id, u.display_name, u.username, u.discriminator, b.reason, b.created_at
            FROM server_bans b
            JOIN users u ON u.id = b.user_id
           WHERE b.server_id = $1
           ORDER BY b.created_at DESC",
    params: &[Type::UUID],
};
pub static STATEMENTS: [&Statement; 3] = [&ROLES, &INVITES, &BANS];

pub async fn roles(db: &Db, user: Uuid, server: Uuid) -> Result<RoleList, ApiError> {
    require_member(db, server, user).await?;
    let rows = db.query(&ROLES, &[&server]).await?;
    Ok(RoleList {
        roles: rows.iter().map(role).collect(),
    })
}

pub async fn invites(db: &Db, user: Uuid, server: Uuid) -> Result<InviteList, ApiError> {
    require_permission(db, server, user, permissions::MANAGE_SERVER).await?;
    let rows = db.query(&INVITES, &[&server]).await?;
    Ok(InviteList {
        invites: rows.iter().map(invite).collect(),
    })
}

pub async fn bans(db: &Db, user: Uuid, server: Uuid) -> Result<BanList, ApiError> {
    require_permission(db, server, user, permissions::BAN_MEMBERS).await?;
    let rows = db.query(&BANS, &[&server]).await?;
    Ok(BanList {
        bans: rows.iter().map(ban).collect(),
    })
}

fn role(row: &Row) -> Role {
    Role {
        id: row.get::<_, Uuid>(0).to_string(),
        server_id: row.get::<_, Uuid>(1).to_string(),
        name: row.get(2),
        color: row.get(3),
        hoist: row.get(4),
        mentionable: row.get(5),
        permissions: row.get::<_, i64>(6).to_string(),
        position: row.get(7),
        is_everyone: row.get(8),
        system_key: row
            .get::<_, Option<String>>(9)
            .filter(|key| SYSTEM_KEYS.contains(&key.as_str())),
        show_badge: row.get(10),
    }
}

fn invite(row: &Row) -> Invite {
    Invite {
        id: row.get::<_, Uuid>(0).to_string(),
        code: row.get(1),
        server_id: row.get::<_, Uuid>(2).to_string(),
        max_uses: row.get(3),
        uses: row.get(4),
        expires_at: row.get::<_, Option<_>>(5).map(to_iso_string),
        created_at: to_iso_string(row.get(6)),
    }
}

fn ban(row: &Row) -> Ban {
    Ban {
        user_id: row.get::<_, Uuid>(0).to_string(),
        display_name: row.get(1),
        tag: format_user_tag(row.get(2), row.get(3)),
        reason: row.get(4),
        created_at: to_iso_string(row.get(5)),
    }
}
