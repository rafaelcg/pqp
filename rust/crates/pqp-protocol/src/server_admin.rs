//! `GET /api/servers/:serverId/{roles,invites,bans}`.

use serde::Serialize;

/// The cargos the server creates itself. Anything else in the column is
/// answered as `null`, which is what `asSystemKey` in `services/roles.ts` does.
pub const SYSTEM_KEYS: [&str; 6] = ["everyone", "owner", "admin", "manager", "moderator", "vip"];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Role {
    pub id: String,
    pub server_id: String,
    pub name: String,
    pub color: Option<String>,
    pub hoist: bool,
    pub mentionable: bool,
    /// A decimal string: the bits outgrow what a JavaScript number can hold.
    pub permissions: String,
    pub position: i32,
    pub is_everyone: bool,
    pub system_key: Option<String>,
    pub show_badge: bool,
}

#[derive(Debug, Serialize)]
pub struct RoleList {
    pub roles: Vec<Role>,
}

/// `serverName` is absent, not null: `listInvites` does not select it, and
/// `JSON.stringify` drops an undefined key.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Invite {
    pub id: String,
    pub code: String,
    pub server_id: String,
    pub max_uses: Option<i32>,
    pub uses: i32,
    pub expires_at: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Serialize)]
pub struct InviteList {
    pub invites: Vec<Invite>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ban {
    pub user_id: String,
    pub display_name: String,
    pub tag: Option<String>,
    pub reason: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Serialize)]
pub struct BanList {
    pub bans: Vec<Ban>,
}

/// `name#1234`, or nothing while either half is missing or empty.
pub fn format_user_tag(username: Option<&str>, discriminator: Option<&str>) -> Option<String> {
    match (username, discriminator) {
        (Some(name), Some(number)) if !name.is_empty() && !number.is_empty() => {
            Some(format!("{name}#{number}"))
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tag_needs_both_halves() {
        assert_eq!(
            format_user_tag(Some("rafa"), Some("0001")).as_deref(),
            Some("rafa#0001")
        );
        assert_eq!(format_user_tag(Some("rafa"), None), None);
        assert_eq!(format_user_tag(Some(""), Some("0001")), None);
    }

    #[test]
    fn an_invite_never_mentions_a_server_name() {
        let json = serde_json::to_string(&Invite {
            id: "i".into(),
            code: "c".into(),
            server_id: "s".into(),
            max_uses: None,
            uses: 0,
            expires_at: None,
            created_at: "t".into(),
        })
        .unwrap();
        assert_eq!(
            json,
            r#"{"id":"i","code":"c","serverId":"s","maxUses":null,"uses":0,"expiresAt":null,"createdAt":"t"}"#
        );
    }
}
