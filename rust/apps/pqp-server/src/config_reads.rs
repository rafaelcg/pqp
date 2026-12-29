//! The configs every client asks for when it opens and again every ten minutes:
//! `GET /api/{fun,onboarding,voice}/config`. Flags and nothing else.
//!
//! The flags are Node's (`server/src/lib/flags.ts`), defaults and all. The
//! contract run asks for each with no row and no variable, so a default that is
//! changed there and not here turns it red.

use pqp_platform::flags::{Flag, Reading};
use pqp_protocol::configs::{FunConfig, OnboardingConfig, VoiceConfig};
use uuid::Uuid;

const NUDGE: Flag = Flag::off("nudge");
const RETRO_LOOK: Flag = Flag::on("retro_look");
const PQP_LOOK: Flag = Flag::off("pqp_look");

const INVITE_MOMENT: Flag = Flag::off("newcomer_invite_moment");
const DISCORD_IMPORT_NOTICE: Flag = Flag::off("discord_import_notice");
const HINT_DIET: Flag = Flag::off("hint_diet");
const HINT_BUDGET: Flag = Flag::off("hint_budget");
const REDESIGN: Flag = Flag::off("redesign");

const AUDIENCE_MODE: Flag = Flag::off("audience_mode").per_server();
const AUDIO_SELF_HEAL: Flag = Flag::on("voice_audio_self_heal");
const CALM_DETECTOR: Flag = Flag::on("voice_calm_detector");
const SOUNDBOARD: Flag = Flag::off("soundboard").per_server();
const CLEAN_VOICE_DEFAULT: Flag = Flag::on("clean_voice_default");
const VOICE_GATE: Flag = Flag::on("voice_gate");
const ONE_PREFLIGHT: Flag = Flag::off("one_preflight");
const RAISED_HAND_STICKY: Flag = Flag::on("raised_hand_sticky");
const MESSAGE_LIST_WINDOWING: Flag = Flag::on("message_list_windowing");
const FAST_JOIN: Flag = Flag::off("voice_fast_join");
const INSTANT_SWITCH: Flag = Flag::off("instant_switch");

pub const FLAGS: [Flag; 18] = [
    NUDGE,
    RETRO_LOOK,
    PQP_LOOK,
    INVITE_MOMENT,
    DISCORD_IMPORT_NOTICE,
    HINT_DIET,
    HINT_BUDGET,
    REDESIGN,
    AUDIENCE_MODE,
    AUDIO_SELF_HEAL,
    CALM_DETECTOR,
    SOUNDBOARD,
    CLEAN_VOICE_DEFAULT,
    VOICE_GATE,
    ONE_PREFLIGHT,
    RAISED_HAND_STICKY,
    MESSAGE_LIST_WINDOWING,
    FAST_JOIN,
    INSTANT_SWITCH,
];

pub fn fun(flags: &Reading, server: Option<Uuid>) -> FunConfig {
    let on = |flag| flags.is_on(flag, server);
    FunConfig {
        nudge: on(&NUDGE),
        retro_look: on(&RETRO_LOOK),
        pqp_look: on(&PQP_LOOK),
    }
}

pub fn onboarding(flags: &Reading, server: Option<Uuid>) -> OnboardingConfig {
    let on = |flag| flags.is_on(flag, server);
    OnboardingConfig {
        invite_moment: on(&INVITE_MOMENT),
        discord_import_notice: on(&DISCORD_IMPORT_NOTICE),
        hint_diet: on(&HINT_DIET),
        hint_budget: on(&HINT_BUDGET),
        redesign: on(&REDESIGN),
    }
}

pub fn voice(flags: &Reading, server: Option<Uuid>) -> VoiceConfig {
    let on = |flag| flags.is_on(flag, server);
    VoiceConfig {
        audience_mode: on(&AUDIENCE_MODE),
        audio_self_heal: on(&AUDIO_SELF_HEAL),
        calm_detector: on(&CALM_DETECTOR),
        soundboard: on(&SOUNDBOARD),
        clean_voice_default: on(&CLEAN_VOICE_DEFAULT),
        voice_gate: on(&VOICE_GATE),
        one_preflight: on(&ONE_PREFLIGHT),
        raised_hand_sticky: on(&RAISED_HAND_STICKY),
        message_list_windowing: on(&MESSAGE_LIST_WINDOWING),
        fast_join: on(&FAST_JOIN),
        instant_switch: on(&INSTANT_SWITCH),
    }
}

/// The server a query names, if a row could be about it.
///
/// Node takes the first `serverId`, and only a hyphenated one, and then looks it
/// up as text. Rows are in lower case, so an id in capitals finds none.
pub fn server_in(query: &str) -> Option<Uuid> {
    let raw = form_urlencoded::parse(query.as_bytes())
        .find(|(name, _)| name == "serverId")
        .map(|(_, value)| value)?;
    Uuid::try_parse(&raw)
        .ok()
        .filter(|id| id.to_string() == raw)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_server_is_the_first_one_named_and_spelled_as_a_row_is() {
        const ID: &str = "0a1b2c3d-0000-4000-8000-00000000000a";
        let id = Uuid::try_parse(ID).ok();
        assert_eq!(server_in(&format!("serverId={ID}")), id);
        assert_eq!(
            server_in(&format!("x=%zz&server%49d={}", ID.replace('-', "%2D"))),
            id
        );
        assert_eq!(server_in(&format!("serverId={ID}&serverId=x")), id);
        for query in [
            String::new(),
            "serverId=".into(),
            format!("serverId=x&serverId={ID}"),
            format!("serverid={ID}"),
            format!("serverId={}", ID.to_uppercase()),
            format!("serverId={}", ID.replace('-', "")),
            format!("serverId=%7B{ID}%7D"),
            format!("serverId={ID}+"),
        ] {
            assert_eq!(server_in(&query), None, "{query}");
        }
    }
}
