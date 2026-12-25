//! The read half of a server's settings: cargos, invites, bans.
//!
//! Chosen as the first group because it is small and still exercises all of
//! it: membership, two permissions, nullable columns, timestamps, big integers
//! and orderings. Column lists and `ORDER BY` are Node's, to the letter.

use pqp_platform::db::Statement;
use pqp_protocol::permissions;
use pqp_protocol::server_admin::{
    Ban, BanList, Invite, InviteList, Role, RoleList, SYSTEM_KEYS, format_user_tag,
};
use pqp_protocol::time::to_iso_string;
use tokio_postgres::Row;
use uuid::Uuid;

use crate::gated;
use crate::membership::{LIST, List, PARAMS};

pub static ROLES: List = List {
    needs: None,
    statement: &Statement {
        name: "serverAdmin.roles",
        sql: gated!(
            "id, server_id, name, color, hoist, mentionable, permissions, position,
             is_everyone, system_key, show_badge"
            FROM "(SELECT server_id AS of_server, * FROM roles) r"
            ORDER BY "list.position ASC, list.name ASC"
        ),
        params: PARAMS,
    },
};
pub static INVITES: List = List {
    needs: Some(permissions::MANAGE_SERVER),
    statement: &Statement {
        name: "serverAdmin.invites",
        sql: gated!(
            "id, code, server_id, max_uses, uses, expires_at, created_at"
            FROM "(SELECT server_id AS of_server, * FROM server_invites) i"
            ORDER BY "list.created_at DESC"
        ),
        params: PARAMS,
    },
};
pub static BANS: List = List {
    needs: Some(permissions::BAN_MEMBERS),
    statement: &Statement {
        name: "serverAdmin.bans",
        sql: gated!(
            "user_id, display_name, username, discriminator, reason, created_at"
            FROM "(SELECT b.server_id AS of_server, b.user_id, u.display_name, u.username,
                          u.discriminator, b.reason, b.created_at
                     FROM server_bans b JOIN users u ON u.id = b.user_id) b"
            ORDER BY "list.created_at DESC"
        ),
        params: PARAMS,
    },
};

pub fn roles(rows: &[Row]) -> RoleList {
    RoleList {
        roles: rows.iter().map(role).collect(),
    }
}

pub fn invites(rows: &[Row]) -> InviteList {
    InviteList {
        invites: rows.iter().map(invite).collect(),
    }
}

pub fn bans(rows: &[Row]) -> BanList {
    BanList {
        bans: rows.iter().map(ban).collect(),
    }
}

fn role(row: &Row) -> Role {
    Role {
        id: row.get::<_, Uuid>(LIST).to_string(),
        server_id: row.get::<_, Uuid>(LIST + 1).to_string(),
        name: row.get(LIST + 2),
        color: row.get(LIST + 3),
        hoist: row.get(LIST + 4),
        mentionable: row.get(LIST + 5),
        permissions: row.get::<_, i64>(LIST + 6).to_string(),
        position: row.get(LIST + 7),
        is_everyone: row.get(LIST + 8),
        system_key: row
            .get::<_, Option<String>>(LIST + 9)
            .filter(|key| SYSTEM_KEYS.contains(&key.as_str())),
        show_badge: row.get(LIST + 10),
    }
}

fn invite(row: &Row) -> Invite {
    Invite {
        id: row.get::<_, Uuid>(LIST).to_string(),
        code: row.get(LIST + 1),
        server_id: row.get::<_, Uuid>(LIST + 2).to_string(),
        max_uses: row.get(LIST + 3),
        uses: row.get(LIST + 4),
        expires_at: row.get::<_, Option<_>>(LIST + 5).map(to_iso_string),
        created_at: to_iso_string(row.get(LIST + 6)),
    }
}

fn ban(row: &Row) -> Ban {
    Ban {
        user_id: row.get::<_, Uuid>(LIST).to_string(),
        display_name: row.get(LIST + 1),
        tag: format_user_tag(row.get(LIST + 2), row.get(LIST + 3)),
        reason: row.get(LIST + 4),
        created_at: to_iso_string(row.get(LIST + 5)),
    }
}
