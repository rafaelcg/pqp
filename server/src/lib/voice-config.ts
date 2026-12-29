import { z } from "zod";
import { isEnabled } from "./flags.js";

/**
 * What a voice call's controls need to know that the operator can change
 * without a deploy. Served by `GET /api/voice/config?serverId=`, read per
 * request, asked by the web client with the server the call is in.
 *
 * `audienceMode`: whether a host in this server is offered "Modo plateia"
 * (`docs/plans/AUDIENCE_MODE.md`). Runtime flag `audience_mode`, default off,
 * `AUDIENCE_MODE` as its environment default, per-server override so it goes
 * on for one server first. It gates turning audience mode ON; a session that
 * is already on is shown (and can be turned off) from the room's own state,
 * which the client gets on `welcome` and `voice-audience`, whatever this says.
 *
 * `audioSelfHeal`: the client watches its own audio (a microphone that stopped
 * reaching the room, a call that stopped playing), repairs it quietly, and
 * offers "Arrumar" when that did not work. Runtime flag
 * `voice_audio_self_heal`, global, on by default, `VOICE_AUDIO_SELF_HEAL` as
 * its environment default. Global because half of what it is for is DM calls,
 * which have no server. It doubles as the client's proof that this API accepts
 * `mediaQuality.audioHealth` on a call rating: a client that never heard
 * `true` from here never sends the field.
 *
 * `calmDetector`: the web call's speaking ring reads its analysers on a timer
 * (20 Hz, 4 Hz while the window is hidden) instead of on every animation
 * frame, which woke the renderer and the GPU process 120 times a second alone
 * in a silent call. Runtime flag `voice_calm_detector`, global, on by default,
 * `VOICE_CALM_DETECTOR` as its environment default. Client only: nothing on
 * the server changes with it, and off restores the per-frame loop on the
 * client's next config refresh, mid-call, with no reload. Global because the
 * detector belongs to the device, not to a server, and DM calls have none.
 *
 * `soundboard`: whether this server's calls offer the soundboard and its
 * settings tab. Runtime flag `soundboard`, per server, default off,
 * `SOUNDBOARD` as its environment default. The call's button and the settings
 * tab read it here, and the play gate reads it on every click, so a flip
 * either way needs no rejoin. The seat's `canUseSoundboard` is the bit alone.
 *
 * `cleanVoiceDefault`: a device with no stored noise-suppression choice
 * starts on "Voz limpa" (RNNoise, `docs/NOISE_SUPPRESSION.md` §"The default")
 * instead of the browser's suppressor, when the browser can run it and the
 * machine has the cores. Runtime flag `clean_voice_default`, global, on by
 * default, `CLEAN_VOICE_DEFAULT` as its environment default. Global because
 * the microphone belongs to the device, not to a server. Off is the kill
 * switch: a default is never persisted, so every device that never chose
 * goes back to the browser's suppressor on its next config refresh.
 *
 * `voiceGate`: Voz limpa's adaptive gate after RNNoise (`docs/NOISE_SUPPRESSION.md`
 * §"The voice gate"). Runtime flag `voice_gate`, global, on by default,
 * `VOICE_GATE` as its environment default. Off is the kill switch: every
 * running gate is bypassed on the client's next config refresh, mid-call, and
 * none is built, so Voz limpa is plain RNNoise again.
 *
 * `raisedHandSticky`: a raised hand stays up until the person, a moderator
 * or leaving the call takes it down (`docs/RAISED_HANDS.md` §"What lowers a
 * hand"). Runtime flag `raised_hand_sticky`, global, on by default,
 * `RAISED_HAND_STICKY` as its environment default. The server enforces the
 * lowering rules itself (allowing somebody to speak in audience mode no
 * longer lowers their hand); the client reads this only to show the new
 * controls (click your own hand to lower it, "Baixar todas" for a moderator),
 * so off hides them and restores the old audience-mode behaviour.
 *
 * `messageListWindowing`: the chat transcript mounts only the rows near the
 * viewport and builds a row's hover toolbar on hover or focus instead of up
 * front (`client/src/lib/message-list-windowing.ts`). Runtime flag
 * `message_list_windowing`, global, on by default, `MESSAGE_LIST_WINDOWING` as
 * its environment default. It rides this config only because the client
 * already asks it globally and refreshes it (`clean_voice_default` does the
 * same); nothing about it is a voice feature. Off is the kill switch: the
 * transcript goes back to mounting every loaded row.
 *
 * `onePreflight`: signed-in reads all go to one address, so a browser on another
 * origin asks permission once and not once per URL (`lib/read-door.ts`, and
 * `client/src/lib/read-door.ts`). Runtime flag `one_preflight`, global, default
 * off, `ONE_PREFLIGHT` as its environment default. Client only: the address
 * answers either way. Not about voice: the client already asks for this config.
 *
 * `fastJoin`: joining a call on a computer opens the microphone and takes the
 * seat at the click, instead of waiting about 0.58 s for the join sound to end
 * (`client/src/lib/voice-fast-join.ts`). Runtime flag `voice_fast_join`,
 * global, default off, `VOICE_FAST_JOIN` as its environment default. Client
 * only. Global because it belongs to the device, and DM calls have no server.
 *
 * `instantSwitch`: going back to a channel or a server opened a moment ago shows
 * what it held at once, while the fresh copy is read behind it
 * (`client/src/lib/recent-places.ts`). Runtime flag `instant_switch`, global,
 * default off, `INSTANT_SWITCH` as its environment default. Client only and not
 * about voice: it is here because the client already asks for this config.
 *
 * `serverId` absent (a DM call) or not a uuid is read as absent: the answer is
 * then the global value, and a DM call has no audience mode anyway.
 */
export interface VoiceConfig {
  audienceMode: boolean;
  audioSelfHeal: boolean;
  calmDetector: boolean;
  soundboard: boolean;
  cleanVoiceDefault: boolean;
  voiceGate: boolean;
  onePreflight: boolean;
  raisedHandSticky: boolean;
  messageListWindowing: boolean;
  fastJoin: boolean;
  instantSwitch: boolean;
}

const serverIdSchema = z.string().guid();

export function voiceConfigForServer(rawServerId: string | null): VoiceConfig {
  const parsed = serverIdSchema.safeParse(rawServerId);
  const serverId = parsed.success ? parsed.data : null;
  return {
    audienceMode: isEnabled("audience_mode", { serverId }),
    audioSelfHeal: isEnabled("voice_audio_self_heal"),
    calmDetector: isEnabled("voice_calm_detector"),
    soundboard: isEnabled("soundboard", { serverId }),
    cleanVoiceDefault: isEnabled("clean_voice_default"),
    voiceGate: isEnabled("voice_gate"),
    onePreflight: isEnabled("one_preflight"),
    raisedHandSticky: isEnabled("raised_hand_sticky"),
    messageListWindowing: isEnabled("message_list_windowing"),
    fastJoin: isEnabled("voice_fast_join"),
    instantSwitch: isEnabled("instant_switch"),
  };
}
