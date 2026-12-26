//! The permission bits and how they add up. The Rust copy of
//! `packages/shared/src/permissions.ts`.
//!
//! `rust/fixtures/permissions.json` is generated from that file and replayed by
//! the test at the bottom, so a bit added or a step reordered on the TypeScript
//! side fails here instead of letting somebody through a door in production.

/// A permission set. Postgres stores it as `BIGINT`, so the sign bit exists and
/// means nothing.
pub type Permissions = i64;

/// Every named bit, in the order the TypeScript declares them.
pub const NAMED: [(&str, Permissions); 30] = [
    ("CREATE_INVITE", CREATE_INVITE),
    ("KICK_MEMBERS", KICK_MEMBERS),
    ("BAN_MEMBERS", BAN_MEMBERS),
    ("ADMINISTRATOR", ADMINISTRATOR),
    ("MANAGE_CHANNELS", MANAGE_CHANNELS),
    ("MANAGE_SERVER", MANAGE_SERVER),
    ("VIEW_CHANNEL", VIEW_CHANNEL),
    ("SEND_MESSAGES", SEND_MESSAGES),
    ("MANAGE_MESSAGES", MANAGE_MESSAGES),
    ("ATTACH_FILES", ATTACH_FILES),
    ("READ_MESSAGE_HISTORY", READ_MESSAGE_HISTORY),
    ("MENTION_EVERYONE", MENTION_EVERYONE),
    ("CONNECT", CONNECT),
    ("SPEAK", SPEAK),
    ("MUTE_MEMBERS", MUTE_MEMBERS),
    ("CHANGE_NICKNAME", CHANGE_NICKNAME),
    ("MANAGE_NICKNAMES", MANAGE_NICKNAMES),
    ("MANAGE_ROLES", MANAGE_ROLES),
    ("MODERATE_MEMBERS", MODERATE_MEMBERS),
    ("ADD_REACTIONS", ADD_REACTIONS),
    ("MANAGE_WEBHOOKS", MANAGE_WEBHOOKS),
    ("STREAM", STREAM),
    ("MOVE_MEMBERS", MOVE_MEMBERS),
    ("START_WATCH_PARTY", START_WATCH_PARTY),
    ("MANAGE_MUSIC", MANAGE_MUSIC),
    ("POST_STORIES", POST_STORIES),
    ("USE_SOUNDBOARD", USE_SOUNDBOARD),
    ("MANAGE_SOUNDBOARD", MANAGE_SOUNDBOARD),
    ("MANAGE_EMOJI", MANAGE_EMOJI),
    ("USE_APPS", USE_APPS),
];

pub const CREATE_INVITE: Permissions = 1 << 0;
pub const KICK_MEMBERS: Permissions = 1 << 1;
pub const BAN_MEMBERS: Permissions = 1 << 2;
pub const ADMINISTRATOR: Permissions = 1 << 3;
pub const MANAGE_CHANNELS: Permissions = 1 << 4;
pub const MANAGE_SERVER: Permissions = 1 << 5;
pub const VIEW_CHANNEL: Permissions = 1 << 6;
pub const SEND_MESSAGES: Permissions = 1 << 7;
pub const MANAGE_MESSAGES: Permissions = 1 << 8;
pub const ATTACH_FILES: Permissions = 1 << 9;
pub const READ_MESSAGE_HISTORY: Permissions = 1 << 10;
pub const MENTION_EVERYONE: Permissions = 1 << 11;
pub const CONNECT: Permissions = 1 << 12;
pub const SPEAK: Permissions = 1 << 13;
pub const MUTE_MEMBERS: Permissions = 1 << 14;
pub const CHANGE_NICKNAME: Permissions = 1 << 15;
pub const MANAGE_NICKNAMES: Permissions = 1 << 16;
pub const MANAGE_ROLES: Permissions = 1 << 17;
pub const MODERATE_MEMBERS: Permissions = 1 << 18;
pub const ADD_REACTIONS: Permissions = 1 << 19;
pub const MANAGE_WEBHOOKS: Permissions = 1 << 20;
pub const STREAM: Permissions = 1 << 21;
pub const MOVE_MEMBERS: Permissions = 1 << 22;
pub const START_WATCH_PARTY: Permissions = 1 << 23;
pub const MANAGE_MUSIC: Permissions = 1 << 24;
pub const POST_STORIES: Permissions = 1 << 25;
pub const USE_SOUNDBOARD: Permissions = 1 << 26;
pub const MANAGE_SOUNDBOARD: Permissions = 1 << 27;
pub const MANAGE_EMOJI: Permissions = 1 << 28;
pub const USE_APPS: Permissions = 1 << 29;

pub const ALL: Permissions = (1 << 30) - 1;

/// What a timeout leaves: reading, not speaking.
pub const TIMEOUT_KEEP: Permissions = VIEW_CHANNEL | READ_MESSAGE_HISTORY;

pub fn has(permissions: Permissions, bit: Permissions) -> bool {
    permissions & bit == bit
}

#[derive(Debug, Clone, Copy, Default)]
pub struct Overwrite {
    pub allow: Permissions,
    pub deny: Permissions,
}

impl Overwrite {
    fn apply(self, base: Permissions) -> Permissions {
        (base & !self.deny) | self.allow
    }
}

#[derive(Debug, Default)]
pub struct Inputs<'a> {
    pub is_owner: bool,
    pub everyone: Permissions,
    /// The other cargos held. Their order never matters.
    pub roles: &'a [Permissions],
    pub everyone_overwrite: Option<Overwrite>,
    pub role_overwrites: &'a [Overwrite],
    pub member_overwrite: Option<Overwrite>,
    pub timed_out: bool,
}

/// The eight steps of `computePermissions`, in its order.
///
/// Two of them surprise people. An owner or an ADMINISTRATOR has everything
/// and no overwrite can take it back; and somebody who cannot VIEW has
/// NOTHING, so a cargo that grants MANAGE_SERVER to a member who cannot see
/// the server grants nothing at all.
pub fn compute(input: &Inputs<'_>) -> Permissions {
    if input.is_owner {
        return ALL;
    }
    let mut permissions = input
        .roles
        .iter()
        .fold(input.everyone, |acc, role| acc | role);
    if has(permissions, ADMINISTRATOR) {
        return ALL;
    }
    if let Some(overwrite) = input.everyone_overwrite {
        permissions = overwrite.apply(permissions);
    }
    // Every cargo's overwrite is one overwrite: denies first, then allows, so
    // one cargo allowing beats another denying.
    let union = input
        .role_overwrites
        .iter()
        .fold(Overwrite::default(), |acc, one| Overwrite {
            allow: acc.allow | one.allow,
            deny: acc.deny | one.deny,
        });
    permissions = union.apply(permissions);
    if let Some(overwrite) = input.member_overwrite {
        permissions = overwrite.apply(permissions);
    }
    if !has(permissions, VIEW_CHANNEL) {
        return 0;
    }
    if input.timed_out {
        return permissions & TIMEOUT_KEEP;
    }
    permissions
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;
    use std::collections::BTreeMap;

    const FIXTURE: &str = include_str!("../../../fixtures/permissions.json");

    #[derive(Deserialize)]
    struct Fixture {
        bits: BTreeMap<String, String>,
        all: String,
        #[serde(rename = "timeoutKeep")]
        timeout_keep: String,
        vectors: Vec<Vector>,
    }

    #[derive(Deserialize)]
    struct Pair {
        allow: String,
        deny: String,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Vector {
        name: String,
        is_owner: bool,
        everyone: String,
        roles: Vec<String>,
        everyone_overwrite: Option<Pair>,
        role_overwrites: Vec<Pair>,
        member_overwrite: Option<Pair>,
        timed_out: bool,
        expected: String,
    }

    fn bits(text: &str) -> Permissions {
        text.parse().unwrap()
    }

    fn pair(one: &Pair) -> Overwrite {
        Overwrite {
            allow: bits(&one.allow),
            deny: bits(&one.deny),
        }
    }

    fn fixture() -> Fixture {
        serde_json::from_str(FIXTURE).unwrap()
    }

    #[test]
    fn the_bits_are_the_ones_typescript_declares() {
        let fixture = fixture();
        let ours: BTreeMap<String, String> = NAMED
            .iter()
            .map(|(name, bit)| (name.to_string(), bit.to_string()))
            .collect();
        assert_eq!(ours, fixture.bits);
        assert_eq!(ALL, bits(&fixture.all));
        assert_eq!(TIMEOUT_KEEP, bits(&fixture.timeout_keep));
    }

    #[test]
    fn every_vector_resolves_as_typescript_resolved_it() {
        let vectors = fixture().vectors;
        assert!(vectors.len() > 200, "the fixture lost its vectors");
        for vector in &vectors {
            let roles: Vec<_> = vector.roles.iter().map(|role| bits(role)).collect();
            let role_overwrites: Vec<_> = vector.role_overwrites.iter().map(pair).collect();
            let answer = compute(&Inputs {
                is_owner: vector.is_owner,
                everyone: bits(&vector.everyone),
                roles: &roles,
                everyone_overwrite: vector.everyone_overwrite.as_ref().map(pair),
                role_overwrites: &role_overwrites,
                member_overwrite: vector.member_overwrite.as_ref().map(pair),
                timed_out: vector.timed_out,
            });
            assert_eq!(answer, bits(&vector.expected), "{}", vector.name);
        }
    }
}
