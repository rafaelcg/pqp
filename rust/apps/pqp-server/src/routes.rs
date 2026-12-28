//! What has moved. A path that is not in [`ROUTES`] still belongs to Node.

use pqp_platform::db::Statement;
use pqp_platform::error::ApiError;
use pqp_platform::flags::Flag;
use pqp_platform::{bus, flags};
use uuid::Uuid;

use crate::{accounts, server_admin};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Handler {
    Roles,
    Invites,
    Bans,
    Fun,
    Onboarding,
    Voice,
}

/// Routes that are switched together, by one flag, and compared by another.
pub struct Group {
    pub live: Flag,
    pub shadow: Flag,
}

/// Also in `FEATURE_FLAGS` (`server/src/lib/flags.ts`), which is what puts them
/// on the dashboard.
pub static SERVER_SETTINGS: Group = Group {
    live: Flag::off("rust_server_settings").per_server(),
    shadow: Flag::off("rust_server_settings_shadow").per_server(),
};
/// For everybody or for nobody: two of the three do not say for which server.
pub static CONFIG_READS: Group = Group {
    live: Flag::off("rust_config_reads"),
    shadow: Flag::off("rust_config_reads_shadow"),
};
pub static GROUPS: [&Group; 2] = [&SERVER_SETTINGS, &CONFIG_READS];

pub struct Route {
    /// Method and template: the metrics label, and what `pqp-server routes`
    /// prints for the contract harness.
    pub label: &'static str,
    method: &'static str,
    template: &'static str,
    pub group: &'static Group,
    pub handler: Handler,
}

macro_rules! route {
    ($method:literal, $template:literal, $group:expr, $handler:expr) => {
        Route {
            label: concat!($method, " ", $template),
            method: $method,
            template: $template,
            group: &$group,
            handler: $handler,
        }
    };
}

pub static ROUTES: [Route; 6] = [
    route!(
        "GET",
        "/api/servers/:serverId/roles",
        SERVER_SETTINGS,
        Handler::Roles
    ),
    route!(
        "GET",
        "/api/servers/:serverId/invites",
        SERVER_SETTINGS,
        Handler::Invites
    ),
    route!(
        "GET",
        "/api/servers/:serverId/bans",
        SERVER_SETTINGS,
        Handler::Bans
    ),
    route!("GET", "/api/fun/config", CONFIG_READS, Handler::Fun),
    route!(
        "GET",
        "/api/onboarding/config",
        CONFIG_READS,
        Handler::Onboarding
    ),
    route!("GET", "/api/voice/config", CONFIG_READS, Handler::Voice),
];

/// Every statement this build can run, checked against the schema at boot.
pub fn statements() -> Vec<&'static Statement> {
    [
        &[
            server_admin::ROLES.statement,
            server_admin::INVITES.statement,
            server_admin::BANS.statement,
            &accounts::ACCOUNT,
        ][..],
        &bus::STATEMENTS[..],
        &flags::STATEMENTS[..],
    ]
    .concat()
}

/// The route for a request, with its raw parameters.
///
/// `OPTIONS` finds the path whatever the method, because a preflight is
/// answered before anything else is asked.
pub fn find<'p>(method: &str, path: &'p str) -> Option<(&'static Route, Vec<&'p str>)> {
    ROUTES.iter().find_map(|route| {
        (method == route.method || method == "OPTIONS")
            .then(|| capture(route.template, path))
            .flatten()
            .map(|params| (route, params))
    })
}

fn capture<'p>(template: &str, path: &'p str) -> Option<Vec<&'p str>> {
    let (mut wanted, mut given) = (template.split('/'), path.split('/'));
    let mut params = Vec::new();
    loop {
        match (wanted.next(), given.next()) {
            (None, None) => return Some(params),
            (Some(name), Some(value)) if name.starts_with(':') && !value.is_empty() => {
                params.push(value);
            }
            (Some(literal), Some(value)) if literal == value => {}
            _ => return None,
        }
    }
}

/// A path parameter that names a row. `lib/router.ts` percent-decodes first
/// (a broken escape is the caller's error) and answers 404 for anything that
/// is not a hyphenated UUID, so an id is never sent to Postgres to be refused.
pub fn id(raw: &str) -> Result<Uuid, ApiError> {
    let decoded = percent_decode(raw).ok_or(ApiError::Refused(400, "Invalid path".into()))?;
    (decoded.len() == 36)
        .then(|| Uuid::try_parse(&decoded).ok())
        .flatten()
        .ok_or(ApiError::not_found("Not found"))
}

/// `decodeURIComponent`: `None` for a truncated escape or invalid UTF-8.
fn percent_decode(raw: &str) -> Option<String> {
    let mut bytes = raw.bytes();
    let mut out = Vec::with_capacity(raw.len());
    while let Some(byte) = bytes.next() {
        if byte != b'%' {
            out.push(byte);
            continue;
        }
        let mut digit = || char::from(bytes.next()?).to_digit(16);
        out.push((digit()? * 16 + digit()?) as u8);
    }
    String::from_utf8(out).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "0a1b2c3d-0000-4000-8000-00000000000a";

    #[test]
    fn a_path_is_ours_only_when_every_segment_is() {
        let path = format!("/api/servers/{ID}/roles");
        assert_eq!(find("GET", &path).unwrap().0.handler, Handler::Roles);
        assert!(find("POST", &path).is_none(), "the write is still Node's");
        assert!(find("GET", &format!("{path}/")).is_none());
        assert!(find("GET", &format!("{path}/{ID}")).is_none());
        assert!(find("GET", "/api/servers//roles").is_none());
        assert!(find("GET", "/api/voice/config").is_some());
        assert!(find("HEAD", "/api/voice/config").is_none());
        assert!(find("GET", "/api/voice/backend").is_none());
    }

    #[test]
    fn an_id_is_a_uuid_or_a_404() {
        let status = |raw: &str| match id(raw) {
            Ok(_) => 200,
            Err(ApiError::Refused(status, _)) => status,
            Err(other) => panic!("{other:?}"),
        };
        assert_eq!(status(ID), 200);
        assert_eq!(status(&ID.to_uppercase()), 200);
        assert_eq!(status(&ID.replace('-', "%2D")), 200);
        assert_eq!(status(&ID.replace('-', "")), 404);
        assert_eq!(status("nope"), 404);
        assert_eq!(status("100%"), 400);
        assert_eq!(status("%ff"), 400);
    }
}
