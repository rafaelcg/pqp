//! `GET /api/{fun,onboarding,voice}/config`: what a client may show right now.

use serde::Serialize;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FunConfig {
    pub nudge: bool,
    pub retro_look: bool,
    pub pqp_look: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OnboardingConfig {
    pub invite_moment: bool,
    pub discord_import_notice: bool,
    pub hint_diet: bool,
    pub hint_budget: bool,
    pub redesign: bool,
}

/// What each means: `server/src/lib/voice-config.ts`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceConfig {
    pub audience_mode: bool,
    pub audio_self_heal: bool,
    pub calm_detector: bool,
    pub soundboard: bool,
    pub clean_voice_default: bool,
    pub voice_gate: bool,
    pub one_preflight: bool,
    pub raised_hand_sticky: bool,
    pub message_list_windowing: bool,
    pub fast_join: bool,
    pub instant_switch: bool,
}
