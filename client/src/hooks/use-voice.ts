import {
  CAMERA_LIMIT,
  MESH_VOICE_WARNING,
  SCREEN_SHARE_LIMIT,
  meshVideoLimit,
  type CallRingStateMessage,
  type ClientRelayMessage,
  type ChannelMusicTrack,
  type VoiceParticipant,
  type VoiceRoomTransport,
  type LiveHlsStream,
  type VoiceSessionInfo,
  type VoiceSignalingMessage,
  type LiveReactionEmoji,
  type WatchPartyGuestsMode,
  type SpeakReason,
  type VoiceAudienceChange,
  type VoiceAudienceState,
  watchersWithoutSeat,
} from "@pqp/shared";
import {
  deafenToggle,
  micLock,
  muteSet,
  muteToggle,
  type MicDeafen,
  type MicLocks,
} from "@/lib/deafen-mute";
import { publishLiveReactions } from "@/lib/live-reactions";
import { notifyIncomingCall } from "@/lib/notifications";
import { endRadioSeat } from "@/lib/music-prefs";
import { receiveMusic, setMusicSession } from "@/lib/music-store";
import {
  isSoundboardUserMuted,
  noteOwnSoundboardEcho,
  playSoundboardClip,
  registerSoundboardSender,
  showSoundboardMark,
  silenceSoundboardClips,
  stopSoundboardClips,
} from "@/lib/soundboard";
import {
  audibleScreenPeerIds,
  isCameraAtCap,
  isScreenShareAtCap,
  nextScreenShareFocus,
  type MeshRoomLink,
} from "@/lib/screen-share-roster";
import {
  screenShareUnavailableMessage,
  supportsScreenShare,
} from "@/components/voice/capabilities";
import {
  desktopContext,
  desktopPredatesScreenShare,
  getDesktop,
  isDesktopApp,
} from "@/lib/desktop";
import {
  enforceCaptureFrameRate,
  startShareGuard,
  type ShareGuardHandle,
} from "@/lib/share-guard-runtime";
import { setShareHealthSource } from "@/lib/share-health";
import {
  confirmExclusiveFullscreen,
  earlyEndIsHint,
  isShareGameCaptureHintSilenced,
  shouldWatchSharePicture,
  type ShareCaptureHint,
} from "@/lib/share-game-capture-hint";
import {
  startSharePictureWatch,
  type SharePictureWatch,
} from "@/lib/share-picture-watch";
import {
  capturesSystemAudio,
  ensureConfirmedOldWindowsFromUa,
  ensureOsCanExcludeCallAudio,
  liveScreenCaptureEnvironment,
  screenCaptureOptions,
  stripLeakedSystemAudioTracks,
  systemAudioStrippedNoticeKey,
  type ScreenCaptureIntent,
} from "@/lib/screen-capture-audio";
import { shareFailedBecauseElevated } from "@/lib/desktop-elevation";
import { lostSoundToFailure, retryShareWithoutSound } from "@/lib/share-silent-fallback";
import {
  isChromiumUserAgent,
  shareNoSoundHint,
  shareNoSoundHintKey,
} from "@/lib/share-no-sound-hint";
import {
  readShellRefusal,
  reportShellRefusal,
  shellRefusalMessageKey,
} from "@/lib/share-shell-refusal";
import {
  armOrFallBackToChromiumAudio,
  attachNativeShareAudio,
  discardPrimedNativeShareAudio,
  releaseNativeShareAudioFor,
} from "@/lib/native-share-audio";
import { detectPlatform, readPlatformSignals } from "@/lib/downloads";
import {
  armLinuxShellShareAudio,
  attachLinuxShellShareAudio,
  ensureLinuxShellShareAudio,
} from "@/lib/linux-shell-share-audio";
import {
  armMacShellShareAudio,
  ensureMacShellShareAudio,
  settleMacShareAudio,
} from "@/lib/mac-shell-share-audio";
import {
  clearMacShareAudioPermission,
  raiseMacShareAudioPermission,
} from "@/lib/mac-share-audio-permission";
import { rememberShareAudioTrack } from "@/lib/share-audio-probe";
import {
  canControlShareCursor,
  cursorConstraintFor,
  cursorRidesAlong,
  getShareCursor,
  type ShareCursor,
} from "@/lib/screen-capture-cursor";
import { createScreenMix, type ScreenMix } from "@/lib/screen-mix";
import {
  createStageMix,
  stageMixInputUserIds,
  type StageMix,
} from "@/lib/stage-mix";
import { loadLiveHlsConfig } from "@/hooks/use-live-hls-config";
import { writeStreamMixLevels } from "@/lib/stream-mix-levels";
import { getMicInStream, saveMicInStream } from "@/lib/mic-in-stream";
import {
  screenPublishState,
  shouldRepublishScreen,
} from "@/lib/screen-publish-recovery";
import {
  getVoiceTrackMode,
  saveVoiceTrackMode,
  type VoiceTrackMode,
} from "@/lib/voice-track-mode";
import { translateMessage, type MessageKey } from "@/lib/i18n";
import {
  buildAudioConstraints,
  defaultMicProcessing,
  listAudioDevices,
  sameMicProcessing,
  type MicProcessing,
} from "@/lib/audio-devices";
import {
  ADVANCED_SAMPLE_RATE,
  advancedNoiseSuppressionSupported,
  connectMicChain,
  createRnnoiseNode,
  loadRnnoiseBinary,
} from "../lib/noise-suppression";
import { createVoiceGate } from "../lib/voice-gate/voice-gate-node";
import {
  isOptimisticVoiceEntry,
  markOptimisticVoiceEntry,
  moveOccupantSeat,
} from "@/lib/voice-occupant-dnd";
import {
  connectLiveKit,
  type LiveKitIdentity,
  type LiveKitSession,
} from "@/lib/livekit-session";
import {
  createPeerConnectionManager,
  getDefaultIceServers,
  type PeerConnectionState,
  type RemotePeer,
} from "@/lib/peer-connection-manager";
import { planMeshHandoff } from "@/lib/mesh-handoff";
import type { RealtimeTransport } from "@/lib/realtime";
import {
  remoteAudioPlan,
  sameAudioPlan,
  type RemoteAudioPlan,
} from "@/lib/remote-audio-delivery";
import {
  getReceiveQuality,
  subscribeReceiveQuality,
} from "@/lib/receive-quality";
import {
  getSharePriority,
  sharePriorityContentHint,
  subscribeSharePriority,
} from "@/lib/share-priority";
import { beaconVoiceLeave } from "@/lib/voice-leave-beacon";
import { resolveLiveHlsStream } from "@/lib/hls-playback";
import {
  applyCameraQuality,
  cameraBitrateFor,
  captureCamera,
  DEFAULT_VIDEO_QUALITY,
  effectiveCameraQuality,
  presenterCameraQualityFor,
  WATCH_PARTY_PRESENTER_CAMERA_QUALITY,
  type VideoQuality,
} from "@/lib/video-quality";
import {
  hlsSourceFor,
  hlsSourceInputsKey,
  readPresenterHlsFeed,
  watchPartyCameraCapWanted,
} from "@/lib/hls-source-quality";
import {
  readWatchPartyStreamQuality,
  watchPartyPublishCeilingHeight,
} from "@/lib/watch-party-stream-quality";
import {
  createSpeakingTracker,
  createStreamAnalyser,
  parseVadThreshold,
  readAnalyserLevel,
  SPEAKING_HANGOVER_MS,
  SPEAKING_THRESHOLD,
  tuneAnalyserForPoll,
} from "@/lib/voice-audio";
import {
  publishVoiceActivity,
  type VoiceActivity,
} from "@/lib/voice-activity-store";
import { reuseEqual } from "@/lib/reuse-equal";
import { calmDetectorEnabled } from "@/lib/calm-detector-flag";
import { joinWaitsForCue } from "@/lib/voice-fast-join";
import { joinsBeforeMic } from "@/lib/voice-join-early";
import {
  createGateClock,
  createSpeakingScheduler,
} from "@/lib/speaking-clock";
import { playCue, stopAllSoundLoops, whenCueSettled } from "@/lib/sounds";
import {
  createMicRecoveryBudget,
  watchMicHealth,
  type MicFault,
} from "@/lib/mic-health";
import { reportFaroEvent } from "@/lib/faro";
import {
  buildShareEndedEarly,
  reasonFromCaptureError,
  reportShareEndedEarly,
  shareSurface,
  shareTransport,
  type ShareAudio,
  type ShareEndReason,
  type ShareSurface,
} from "@/lib/share-ended-early";
import type { AudioHealthPrompt } from "@/lib/audio-health";
import {
  createAudioHealthMonitor,
  registerAudioHealthSummary,
  type AudioHealthView,
} from "@/lib/audio-health-monitor";
import {
  replayAllPlayback,
  stuckPlaybackCount,
  takeOutputMissingEvents,
} from "@/lib/audio-playback-health";
import { audioSelfHealEnabled } from "@/lib/audio-self-heal-flag";
import { subscribeVoiceStats } from "@/lib/voice-stats-probe";
import {
  joinLeaveAutoMuteEnabled,
  shouldSuppressJoinLeaveSound,
} from "@/lib/large-room-sounds";
import {
  loadPeerVolumes,
  savePeerVolumes,
  withPeerVolume,
} from "@/lib/peer-volume-pref";

export type VoiceStatus = "idle" | "joining" | "connected";

/** Aligned with the server orphan TTL (`VOICE_RESUME_TTL_MS`). */
const VOICE_RESUME_GRACE_MS = 90_000;

/**
 * How long after a reconnect the occupancy this client already held may stand
 * in for the new socket's catch-up before a room it never mentions is dropped.
 * The catch-up is a handful of queries (and, after a deploy, a queue of them),
 * so it is generous; the cost of too short is a badge that blinks, and of too
 * long is a ghost that lasts this much longer.
 */
const OCCUPANCY_RESYNC_GRACE_MS = 15_000;

/** WebSocket handshake to `welcome`. Signalling only, so 12s is generous. */
const JOIN_TIMEOUT_MS = 12_000;
/**
 * Voice-activity gate poll. `requestAnimationFrame` is frozen on a hidden
 * tab (and on a minimized Electron window), which is exactly when people
 * talk into this app. An interval still fires; Chrome may later clamp it
 * toward 1s, which is a late open, not a stuck one.
 */
const VOICE_ACTIVITY_POLL_MS = 50;
/**
 * How often the audio self-repair reads the local meter to learn whether this
 * person spoke since the last stats tick (`lib/audio-health.ts`). An interval
 * rather than the speaking loop's frame, because the frame stops on a hidden
 * tab and people talk with this app in the background; Chrome clamps a hidden
 * interval toward 1s, which is still a reading every stats tick.
 */
const AUDIO_HEALTH_LEVEL_POLL_MS = 250;
/**
 * `welcome` to media up on an SFU room. This used to share the 12s above,
 * which was sized for a handful of peers. On 2026-09-05 a ~90-person watch
 * party showed what that does on a phone on mobile data: fetch a token, pull
 * the ~530kB livekit-client chunk, connect to a room carrying ninety
 * participants, publish, all inside 12s. Many did not make it, the timer
 * called the SFU unreachable, the client left, the person tapped join again,
 * and LiveKit logged 552 unique participants in 41 minutes for a room of 90.
 * The black-holed-host case this timer exists for still ends, just later.
 */
const SFU_JOIN_TIMEOUT_MS = 45_000;

/**
 * FOLLOWING A PROMOTION (`voice-transport-changed`) WITHOUT A GAP.
 *
 * The mesh stays up while the SFU session comes up, and each peer's mesh
 * connection is retired the moment the SFU carries that peer
 * (`lib/mesh-handoff.ts`). This is how long a mesh connection may outlive our
 * own SFU session being up, for a peer whose media never showed up on the SFU
 * (a phone that could not follow, somebody whose connect is slow): long
 * enough for a slow peer's connect, short enough that a room is not paying
 * for two copies of everything for long.
 */
export const MESH_HANDOFF_GRACE_MS = 8_000;

/**
 * Retries for the SFU session a promotion asks for, before giving up and
 * leaving. A promotion is not a join: the person did not ask for anything and
 * is mid-sentence, so one transient failure (a token request that landed on
 * the API replica the promotion had not reached yet, a 503 while permissions
 * were being read, a connect that hit a blip) must not hang up their call.
 * The mesh keeps their audio flowing between attempts.
 */
export const PROMOTION_RETRY_DELAYS_MS = [1_000, 3_000] as const;

/**
 * One wording for "this browser cannot capture a screen", shared with the UI.
 *
 * A function, not a constant: a constant is evaluated when this module is
 * imported, which is before the non-English catalogue chunk has loaded, and
 * would pin the sentence to English for the whole session.
 */
function screenShareUnsupportedMessage(): string {
  return screenShareUnavailableMessage("no-api");
}

/**
 * Why a join was refused because of the room's transport.
 *
 * - `unsupported` — this build cannot run the transport at all (mesh-forced
 *   build, or no way to obtain an SFU session). The server refused the join
 *   before creating a peer, so nobody saw us arrive.
 * - `unreachable` — we can run it in principle but could not establish it:
 *   token request failed, or the SFU is not reachable from this network.
 *
 * Either way the user is **not** in the call and is told so. There is
 * deliberately no third option where we join on the other transport instead;
 * that is the partition this type exists to prevent.
 */
export interface VoiceTransportFailure {
  transport: VoiceRoomTransport;
  /**
   * `promoted` is the one that is not this client's fault and not the
   * network's: the room moved to a voice server mid-call so more cameras
   * would fit, and this build could not follow it in place. Rejoining works.
   */
  reason: "unsupported" | "unreachable" | "promoted";
}

const TRANSPORT_FAILURE_KEY: Record<
  VoiceTransportFailure["reason"],
  MessageKey
> = {
  unsupported: "voice.error.transportUnsupported",
  unreachable: "voice.error.transportUnreachable",
  promoted: "voice.error.transportPromoted",
};

/**
 * How the microphone decides whether to transmit.
 *
 * - `voice-activity` — open while the local speaking tracker is above the
 *   sensitivity threshold (plus a short hold-open tail). Mute and deafen
 *   still close it.
 * - `push-to-talk` — closed unless a key (or the hold button) is down.
 */
export type VoiceInputMode = "voice-activity" | "push-to-talk";

export interface VoiceAudioOptions {
  inputDeviceId?: string;
  inputVolume?: number;
  /**
   * Join with the microphone already off. Applied before the track is published
   * so "mute on join" is muted from the very first sample. Ignored when
   * already in a call: a drag or a second join() is not an unmute.
   */
  startMuted?: boolean;
  inputMode?: VoiceInputMode;
  /** Local voice-activity sensitivity. Same 0..1 scale as the speaking tracker. */
  vadThreshold?: number;
  processing?: MicProcessing;
  /**
   * TAKE A SEAT AS AUDIENCE: NO MICROPHONE, AND NO ASKING FOR ONE.
   *
   * Not the same thing as the listen-only fallback below it. That one asks,
   * fails, and explains itself ("Entrou sem microfone, então dá pra ouvir mas
   * não pra falar. O acesso ao microfone foi bloqueado..."). For somebody who
   * only wants to watch a watch party, every word of that is noise about a
   * permission they should never have been asked for, and it frames watching
   * as a broken call. Rafael saw exactly that banner and it is the reason this
   * option exists.
   *
   * So an audience join opens no `getUserMedia` at all: no prompt, no device,
   * no notice, and no permission failure to report because none was possible.
   * Speaking becomes a deliberate second act (`takeTheMicrophone`), which is
   * the only place a microphone question belongs and the only place a
   * permission problem is worth a sentence.
   *
   * Everything downstream already tolerates a null pipeline, because the
   * listen-only path built that tolerance: mesh skips `addTrack`, the SFU
   * skips publish, and the mute controls no-op.
   */
  audienceOnly?: boolean;
}

/** `VoiceState.micFallback`. */
export interface MicFallbackNotice {
  /** Label of the microphone actually in use, or null when it has none. */
  label: string | null;
}

/**
 * What the app draws the call from. Who is talking, and whether our own voice
 * is going out, are not here: they change several times a second, and this is
 * `App`'s state. Read them from `lib/voice-activity-store.ts`.
 */
export interface VoiceState {
  status: VoiceStatus;
  peerId: string | null;
  remotePeers: RemotePeer[];
  /** The user's explicit mute. Independent of push-to-talk. */
  isMuted: boolean;
  /** Deafened silences everyone else and forces your own mic off, as in Discord. */
  isDeafened: boolean;
  /**
   * Whether the room's rules let this person talk: `Permission.SPEAK`, as the
   * server resolved it for this channel. Unlike `isMuted` it is not a choice.
   * False means: joined muted, the unmute control is locked, push-to-talk
   * does not open the mic. Flips mid-call on `voice-speak-changed`. Always
   * true in a conversation call.
   */
  canSpeak: boolean;
  /**
   * In this room as audience, with no microphone open and none requested.
   * The UI shows "Falar" rather than a mute button, and never a permission
   * complaint: nothing was refused, nothing was asked.
   */
  isAudienceSeat: boolean;
  /**
   * Why this seat has no microphone, in words, when the join could not open
   * one (permission refused, no device, another app holding it); null
   * otherwise. The same sentence the join's notice carries, kept here
   * because the notice strip is drawn only over the call stage, and an
   * audio-only call has none: the call bar reads this one, so a seat that is
   * listening only says so, and says why, wherever the person is looking.
   * Optional so a state built by hand (tests) need not name it.
   */
  micUnavailableReason?: string | null;
  /**
   * Whether the room's rules let this person present: `Permission.STREAM`.
   * False hides camera and screen share. Absent on an older server is
   * treated as `canSpeak`.
   */
  canStream: boolean;
  /** `Permission.MANAGE_MUSIC` in this room, from `welcome`. Older servers: true. */
  canManageMusic: boolean;
  /** `Permission.USE_SOUNDBOARD`. False until welcome, and false in a DM. */
  canUseSoundboard: boolean;
  /** `Permission.MANAGE_SOUNDBOARD`. False until welcome says otherwise. */
  canManageSoundboard: boolean;
  inputMode: VoiceInputMode;
  error: string | null;
  /**
   * What `error` is about, when the stage can do something with that.
   * `mic`: the stage offers a way into voice settings next to the message,
   * since picking another device is the fix for every one of those.
   * `share`: a screen share that did not start. The next share that does
   * start clears it, because the strip would otherwise sit over a working
   * share saying it failed.
   */
  errorKind: "mic" | "connection" | "share" | null;
  /**
   * Good news worth a line: the saved microphone could not start and the
   * call went ahead on another one. Says which, so nobody wonders why the
   * headset is silent. Cleared on leave.
   */
  notice: string | null;
  /**
   * The saved microphone did not start and the call is running on a
   * different one instead. Split out of `notice` on 2026-09-14: a bare
   * rotating string cannot carry a close button, cannot remember it was
   * already closed, and cannot notice on its own that the saved device
   * came back — a reconnect's mic recapture, or any later status line,
   * silently overwrote it before anyone could act on it or dismiss it.
   *
   * Null while nothing fell back, once the saved device is usable again
   * (`tryRecoverPreferredMic`, or the person picking a device by hand), or
   * once the person has closed it — closing is remembered per device pair
   * for the rest of the call, so a reconnect's recapture landing on the
   * same substitute does not reopen it. Cleared on leave, so a new call
   * always starts able to show it again.
   */
  micFallback: MicFallbackNotice | null;
  /**
   * The audio self-repair's card (`lib/audio-health.ts`): `mic` when our
   * voice stopped reaching the room and the quiet repairs did not bring it
   * back, `hearing` when the call stopped playing here, `micUnavailable` when
   * the call was joined without a microphone. Null otherwise, with
   * `voice_audio_self_heal` off, and after the card was closed for the call.
   */
  audioHealthPrompt: AudioHealthPrompt | null;
  /**
   * A card about the microphone itself, above the call bar (`MicNotice`):
   * "lost" is a capture that could not be brought back, "muted-by-system" a
   * source that stays muted by the headset or the OS. Not `notice`, whose
   * strip is only drawn on an expanded stage. Absent is null.
   */
  micNotice?: "lost" | "muted-by-system" | null;
  voiceChannelId: string | null;
  self: VoiceParticipant | null;
  /**
   * peerIds in OUR room that a moderator has muted for everyone, from the
   * roster's `serverMuted`. Never includes our own peer id: that case is
   * `self.serverMuted`, and it changes what the mute button does rather than
   * what we play.
   *
   * This is the receiving half of the server mute, and it is the same
   * enforcement point as eviction: the server changed the roster, and this
   * client obeys it. The audio sinks play these peers at zero whatever the
   * person's own volume slider says (the slider's value is kept, so it
   * restores the moment the flag clears), and the speaking loop never lights
   * them up, because on a mesh their packets still arrive; only the playback
   * stops. Both transports set the flag, so a LiveKit room reads identically
   * even though its SFU also stopped forwarding the track.
   */
  serverMutedPeerIds: string[];
  /**
   * When OUR OWN hand went up, in epoch milliseconds, or null when it is down.
   *
   * The room's whole queue is not duplicated here: it is already on the
   * roster, one `handRaisedAt` per participant, and `raisedHandQueue` in
   * @pqp/shared turns `occupancy[voiceChannelId]` into the ordered list
   * wherever one is drawn. Holding a second copy would be a second thing to
   * keep in sync with the first.
   *
   * This one field exists because the raise BUTTON cannot wait for a round
   * trip to look pressed. It is set the moment the person clicks and
   * reconciled against the roster (`applySelfHand`), which is also how a
   * moderator lowering it reaches us: nothing else can change it.
   *
   * Talking does not lower it. It used to, and a table playing RPG over a
   * call asked for the opposite: the hand is their place in the turn order,
   * and it has to stay up while they chat until somebody takes it down.
   */
  handRaisedAt: number | null;
  /**
   * Why `canSpeak` is false, when it is: `permission` (the channel does not
   * give this person SPEAK) or `audience` (audience mode is on and they are
   * not on the stage; raising a hand is how to ask). Null when the mic is not
   * locked, and when an older server did not say. From `welcome` and
   * `voice-speak-changed`. `docs/plans/AUDIENCE_MODE.md`.
   */
  speakReason: SpeakReason | null;
  /**
   * The room's audience mode, from `welcome` and `voice-audience`; null is
   * off. Everybody in the call holds it: the audience draws the badge, a host
   * draws the controls and `unenforcedUserIds` (a mic the media server has
   * not confirmed closed yet).
   */
  audience: VoiceAudienceState | null;
  /**
   * The last audience mode change, for the transient notice in the call
   * ("Fulano ligou o modo plateia"). `at` is this client's clock, so the
   * notice can age out; null until something changes during the call.
   */
  audienceChange: (VoiceAudienceChange & { at: number }) | null;
  /**
   * peerIds in OUR room whose roster entry says `canSpeak: false`: the room's
   * rule (a channel's SPEAK, or audience mode) says they may not talk. Their
   * VOICE sink plays at zero and their speaking ring never lights, exactly as
   * for `serverMutedPeerIds`. On LiveKit the media server already refuses
   * their microphone; on a mesh room this IS the enforcement, which is the
   * server mute's trust boundary (a modified sender is heard only by a
   * modified receiver). Never includes our own peer id.
   */
  speakLockedPeerIds: string[];
  /** channelId → participants currently in that voice channel */
  occupancy: Record<string, VoiceParticipant[]>;
  /**
   * userId → 0..1 playback multiplier. Remembered in this browser across
   * reloads (`peer-volume-pref.ts`); before issue 1592 it lasted only until the
   * page reloaded.
   */
  peerVolumes: Record<string, number>;
  /**
   * userId → 0..1 multiplier for that person's SCREEN audio, separate from
   * their voice.
   *
   * Separate because the two are different sounds with different problems. A
   * game is mixed for a living room and a voice is a microphone in a bedroom,
   * so the useful move is almost always "turn the game down and keep hearing
   * the person", and one slider cannot do that. Asked for in the QG on
   * 4 Sep 2026: "a separacao das faixas de audio entre a live do amigo e a voz
   * do amigo".
   *
   * Keyed on userId like `peerVolumes`, and remembered the same way.
   */
  screenVolumes: Record<string, number>;
  /** True when media is flowing through an SFU rather than a peer mesh. */
  usingSfu: boolean;
  /**
   * Set when the last join was refused because this client could not use the
   * room's transport. Distinct from `error` so the UI (and tests) can tell this
   * apart from a mic failure or a dropped socket.
   */
  transportFailure: VoiceTransportFailure | null;
  /**
   * The room's media path, as stated on `welcome` / `voice-roster`. Null
   * before the first join. The screen-share cap is keyed off this, not off
   * `usingSfu`, which stays false until LiveKit actually connects.
   */
  roomTransport: VoiceRoomTransport | null;
  /**
   * True when this room is on mesh AND this deployment has a voice server to
   * move it to, so the camera and share caps are the server's to enforce, not
   * this client's.
   *
   * The local caps exist so a button is disabled rather than a claim refused
   * a round trip later. That is still right on a room that cannot move. On a
   * mesh room that can, refusing locally is what made "nao da pra ter mais de
   * 3 cameras" true for everyone: the fourth camera never reached the server,
   * so the server never got to promote the room.
   */
  canPromoteTransport: boolean;
  /**
   * The transport this room ran on before it changed underneath us, or null.
   *
   * Set only from `voice-transport-changed`, which the server sends to the
   * sockets that were already seated. That is exactly the audience for "the
   * limits just went up": somebody who joins after the move gets `welcome`
   * instead, never this, and is told nothing, because nothing changed for
   * them. Cleared with the seat, so it does not follow us into the next room.
   *
   * Whether the change actually RAISED anything is not decided here: that is
   * `lib/voice-capacity.ts`, off the shared limit maps.
   */
  capacityRoseFrom: VoiceRoomTransport | null;
  /** True when this client is the one presenting. */
  isSharingScreen: boolean;
  /**
   * The share going out carries this person's microphone, mixed into its
   * audio track, so the people watching from outside hear them. See
   * `lib/screen-mix.ts`.
   */
  isSharingMic: boolean;
  /** The standing preference behind `isSharingMic` (`lib/mic-in-stream.ts`). */
  micInStream: boolean;
  /**
   * Whether the mic riding the stream ("junto") is FOLDED INTO the film's own
   * audio track, or kept apart so it rides its own rung instead
   * (`liveStream.cameraHlsUrl` with `cameraHasVoiceAudio`, "separada"). Only
   * meaningful while `isSharingMic` is true; the standing preference behind
   * it lives in `lib/voice-track-mode.ts`. A host panel offers the choice
   * only once `useLiveHlsConfig` says this deployment's `voiceTrack` flag is
   * on — see `docs/plans/WATCH_PARTY_SEPARATE_TRACKS.md`.
   */
  voiceTrackMode: VoiceTrackMode;
  /** peerIds currently sharing, in roster order. */
  screenSharePeerIds: string[];
  /**
   * LiveKit egress playlist for the room's current screen share, or null.
   * Remote tiles play this instead of the WebRTC screen track.
   */
  liveStream: LiveHlsStream | null;
  /**
   * channelId -> what the server last said about that channel's HLS stream,
   * for every channel this socket may view, seat or no seat (`channel-live`).
   * `liveStream` above is the room we are IN; this is the sidebar's and the
   * seatless watcher's view of every room. `watching` counts the people on
   * the playlist without a seat; the room's own people are in `occupancy`.
   */
  channelLive: Record<string, ChannelLive>;
  /**
   * channelId -> what that room is playing, from `channel-music`, for the
   * sidebar row. Channel-level like `channelLive`: reaches this client for
   * every room it may view, in or out of the call.
   */
  channelMusic: Record<string, ChannelMusicTrack | null>;
  /** peerIds whose camera is on, from the roster's `cameraStreamId`. */
  cameraPeerIds: string[];
  /**
   * What this machine's uplink last measured, in bit/s, or null before there
   * has been anything to measure.
   *
   * PREDICTION, NOT ENFORCEMENT. The buttons use it to grey themselves at the
   * number this link can actually carry (`meshVideoLimit`), which is why it is
   * on the state at all. The server holds every seat's report and takes the
   * narrowest of them, so its answer can be smaller than this one, and its
   * answer is the one that decides. Null everywhere on the voice server, where
   * no client number is read.
   */
  uplinkBps: number | null;
  /**
   * Who occupies the large tile. Hook-owned so the audio sinks (mounted at
   * the app root) and both stage mounts can read the same value.
   */
  focusedScreenPeerId: string | null;
  /**
   * Shares this person has said no to. Peer ids, not user ids, and that is
   * deliberate: a dismissal is about the share in front of you, not a grudge
   * against its presenter. When they stop sharing the id leaves this list, so
   * their next share arrives visible instead of mysteriously blank.
   *
   * Asked for in the QG on 4 Sep 2026: "e se eu apenas nao quiser assistir a
   * transmissao do amigo".
   *
   * HONEST LIMIT: this hides and silences locally. On the mesh the bytes still
   * arrive, because declining them properly means renegotiating with that peer
   * (and on an SFU, unsubscribing). So it buys quiet and screen space, not
   * bandwidth, and the day voice moves to LiveKit this is where the real
   * saving gets wired in.
   */
  dismissedSharePeerIds: string[];
  /**
   * Cameras this viewer hid from their own stage, by peer id. The same deal
   * as `dismissedSharePeerIds`: the tile stays and says so, nothing about the
   * call changes for anybody else, and it lasts only as long as that camera
   * is on.
   */
  dismissedCameraPeerIds: string[];
  /**
   * Whose screen audio to play. Derived from the sharing set + focus, not
   * from whether the stage is on screen — navigating to a text channel must
   * not mute a live share.
   */
  audibleScreenPeerIds: string[];
  /** Our own outgoing capture, for a local preview of what's being shared. */
  localScreenStream: MediaStream | null;
  /**
   * Whether *our* live share is carrying sound.
   *
   * False for most shares and that is not a fault: only a Chromium browser
   * gives display audio at all, and on macOS only for a tab. The UI uses this
   * to say so once, quietly, instead of leaving people to discover the silence
   * from the other side of the call.
   */
  isSharingScreenAudio: boolean;
  /**
   * Whether our live share is carrying the MACHINE'S output rather than one
   * tab's, i.e. the shape that re-broadcasts everybody's voices back at them.
   *
   * Read off what the picker actually returned (`displaySurface === "monitor"`
   * with an audio track), not off what was asked for: the person may have opted
   * in and then picked a tab, and a warning about a capture that is not
   * happening is how a true warning gets ignored. Only ever true when the user
   * opted in, because nothing else asks for system audio any more.
   */
  isSharingSystemAudio: boolean;
  /**
   * True when the person asked for their mouse to be left out and this
   * capture carries it anyway.
   *
   * Read off the surface the picker returned, for the same reason as the line
   * above: a tab share genuinely has no pointer in it, so saying otherwise
   * would be crying wolf. What can and cannot be done about it on each engine
   * is in `lib/screen-capture-cursor.ts`.
   */
  isShareCursorVisible: boolean;
  /**
   * The presenter's own share looks dead (black, no frames) or ended by
   * itself within its first minute, while Windows says a Direct3D app holds
   * the display in exclusive fullscreen: on the Windows desktop app, under
   * `share_game_capture_hint`. Raised by `share-picture-watch.ts` or the
   * capture's `ended`, read by `ShareGameCaptureNotice`, cleared by the next
   * share and by leaving the call. Never set in a browser, with the flag off,
   * or after "não mostrar de novo" (`lib/share-game-capture-hint.ts`).
   */
  shareCaptureHint: ShareCaptureHint | null;
  /**
   * True when the last attempt asked for sound and died AFTER the picker
   * closed, which is the one share failure a person cannot act on by reading:
   * they chose a screen, got nothing, and the culprit is a toggle they armed
   * minutes ago on a different bar.
   *
   * The UI turns this into a button that shares the same screen without sound.
   * It has to be a button and not a silent second attempt: `getDisplayMedia`
   * consumes the click that authorised it, so a retry fired from inside this
   * failure has no user activation left and would be refused on the spot. A
   * click has one, and it also explains itself, which a picker reopening on
   * its own does not.
   */
  screenShareAudioFailed: boolean;
  /**
   * The message of the last screen share that failed to start, the same
   * string as `error`. The docked call bar shows the share error only while
   * `error` still equals this, so another error or a cleared one hides it.
   */
  screenShareError: string | null;
  /**
   * Our own watch party share is live without the film's sound because the
   * computer's sound failed to open (PQP-31). The host's warning stays up for
   * as long as this is true instead of auto-hiding like `notice`: the whole
   * audience is affected and the host is the only one who can fix it.
   */
  watchPartyShareSilent: boolean;
  /**
   * We are the SFU presenter of a watch party and our OWN screen-share
   * publication is not currently live — a reconnect dropped it and the client
   * is re-establishing it. The presenter's surfaces (the AO VIVO pill, the
   * transmission health and uptime, the sidebar live block) read this to stop
   * claiming "live" while the party is actually dead at the source, instead of
   * trusting the server's `party.state`, which lags by minutes. False for
   * everyone who is not the presenter, so it never touches a viewer's UI. See
   * `lib/screen-publish-recovery.ts`.
   */
  sharePublishRecovering: boolean;
  // --- conversation calls ---
  /**
   * Conversations currently ringing this device, oldest first. Lives on the
   * voice controller because the frames arrive on the voice signaling path,
   * and survives joins/leaves of *other* calls — an invitation is not call
   * state of ours until we accept it.
   */
  incomingCalls: IncomingCall[];
  /** True while our camera capture is live and being sent to the call. */
  isCameraOn: boolean;
  /** Our own camera capture, for the self tile. */
  localCameraStream: MediaStream | null;
  /** Users who declined the current call's ring (cleared on join/leave). */
  callDeclinedUserIds: string[];
  /** When this seat rang the conversation. Absent when it did not. */
  callRungAt?: number | null;
  /** Who has been in this mesh call with us, gone or not (cleared on join/leave). */
  callMetUserIds?: string[];
  /**
   * What the server last said about our ring (`call-ring-state`). Absent on a
   * server that never says, and then the 45 seconds are ours to count.
   */
  callRing?: Pick<CallRingStateMessage, "state" | "busyUserIds" | "reason"> | null;
}

/** One channel's `channel-live` answer. `stream: null` is "nothing live". */
export interface ChannelLive {
  stream: LiveHlsStream | null;
  watching: number;
  /**
   * `stream` is null because the server SAID SO, not because nothing has
   * arrived yet: a `channel-live { stream: null }` that followed a stream
   * this client had seen, or the one-time `GET /api/channels/:id/live`
   * answering null. Absent or false on an entry that has only ever carried
   * null from a frame means "not told yet". Read by the audience-seat
   * backstop (`shouldReleaseAudienceWatchSeat`), which must not hang up a
   * seat over a frame that is merely late.
   */
  streamEnded?: boolean;
}

/** One ringing invitation, as shown on the incoming-call surface. */
export interface IncomingCall {
  conversationId: string;
  kind: "dm" | "group";
  caller: { userId: string; displayName: string; avatarUrl: string | null };
}

interface MicPipeline {
  rawStream: MediaStream;
  processedStream: MediaStream;
  audioContext: AudioContext;
  gainNode: GainNode;
  analyser: AnalyserNode;
  /**
   * The RNNoise worklet, when advanced suppression is on and it loaded.
   * Held only so teardown can free the wasm state it owns on the render
   * thread; closing the context alone leaves that to the collector.
   */
  noiseSuppressor: { destroy(): void } | null;
  /**
   * The voice gate after the suppressor (`lib/voice-gate/`), when Voz limpa
   * built one. Held so teardown unregisters it from the kill switch.
   */
  voiceGate?: { destroy(): void } | null;
}

interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

function clampVolume(value: number): number {
  if (Number.isNaN(value)) {
    return 1;
  }
  return Math.min(2, Math.max(0, value));
}

/** How deep an unchanged field is recognised. One level is the default. */
const REUSE_DEPTH: Partial<Record<keyof VoiceState, number>> = {
  // channel, then seat, then the seat's own fields
  occupancy: 3,
  channelLive: 2,
  remotePeers: 2,
  incomingCalls: 2,
};

/**
 * `next`, holding `previous`'s copy of every field that says the same. Always
 * a new object: the app also reads the controller while it draws (the mic
 * meter), so an `emit` must still redraw it.
 */
function reuseSnapshot(previous: VoiceState, next: VoiceState): VoiceState {
  const merged = { ...next };
  const keep = <K extends keyof VoiceState>(key: K) => {
    merged[key] = reuseEqual(previous[key], next[key], REUSE_DEPTH[key] ?? 1);
  };
  (Object.keys(next) as (keyof VoiceState)[]).forEach(keep);
  return merged;
}

/** Field by field, by identity: `reuseSnapshot` already kept what is equal. */
function sameFields(a: VoiceState, b: VoiceState): boolean {
  const keys = Object.keys(b) as (keyof VoiceState)[];
  return (
    Object.keys(a).length === keys.length &&
    keys.every((key) => Object.is(a[key], b[key]))
  );
}

function sameSpeaking(a: string[], b: string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

/**
 * A saved input device that no longer exists.
 *
 * `buildAudioConstraints` asks for a chosen device with `deviceId: { exact }`,
 * which is right: a person who picked a microphone means that microphone, and
 * silently using a different one is worse than failing. But the id is stored in
 * `localStorage` and the device is not: unplug a USB headset, let a Bluetooth
 * one drop, or reset site permissions and the browser rotates the ids, and the
 * saved id now points at nothing.
 *
 * `exact` then rejects with `NotFoundError` ("Requested device not found") and
 * the whole join fails, every time, until the person happens to open Settings
 * and re-pick a microphone. They did not change anything; their headphones did.
 *
 * The output side already knew this: `applyAudioOutputDevice` swallows the same
 * failure with "Device may have been unplugged; keep default output". The input
 * side did not, which is the whole bug.
 */
function isMissingDeviceError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === "NotFoundError" || err.name === "OverconstrainedError")
  );
}

/**
 * The device is there but will not start.
 *
 * `NotReadableError` ("Could not start audio source") is what Chromium and
 * Firefox throw when the microphone exists and permission is granted but the
 * OS will not hand it over: another app holds it exclusively, a driver
 * hiccup, a Bluetooth headset that is paired but asleep, a USB interface
 * that answered enumeration and then died. `AbortError` is the same story
 * from Safari. A person in the QG hit this on 1 Sep 2026 and found the fix
 * themselves: pick a different microphone. So do that for them.
 */
function isUnreadableDeviceError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === "NotReadableError" ||
      err.name === "AbortError" ||
      err.name === "TrackStartError")
  );
}

/** Every microphone on the machine failed to start. Carries the first error. */
export class MicUnreadableError extends Error {
  constructor(readonly original: unknown) {
    super("No microphone could be started");
    this.name = "MicUnreadableError";
  }
}

/** How many other microphones to try after the chosen one and the default. */
const MIC_FALLBACK_ATTEMPTS = 3;

/**
 * Waits between reopens of a microphone that would not open (another app
 * holds it, the device is still gone). Two waits for three attempts, which is
 * the whole of `createMicRecoveryBudget`'s allowance; past that the person is
 * told. A `devicechange` after that tries once more.
 */
const MIC_RECOVERY_RETRY_MS = [3_000, 10_000];
/** How often a fault that arrived mid-join or mid-resume asks if the call is up yet. */
const MIC_RECOVERY_WAIT_MS = 2_000;
/** What `swapPipeline` came to; see its doc. */
interface SwapResult {
  outcome: "installed" | "failed" | "superseded";
  installed: MicPipeline | null;
}
/**
 * How long after a muted episode's one reopen a second `mute` still counts as
 * the same episode (muted on purpose) rather than a new fault.
 */
const MIC_MUTED_EPISODE_MS = 2 * 60_000;
/**
 * How long a muted episode's replacement must stay un-muted before the
 * episode counts as over. Longer than the delay with which a source can
 * report a mute after opening (hundreds of ms), far shorter than the episode.
 */
const MIC_MUTED_SETTLE_MS = 3_000;

async function openMic(
  deviceId: string | undefined,
  processing: MicProcessing,
): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({
    audio: buildAudioConstraints(deviceId, processing),
    video: false,
  });
}

/** The label of the microphone behind a live stream, for the notice. */
function micLabel(stream: MediaStream): string | null {
  const track = stream.getAudioTracks()[0];
  const label = track?.label?.trim();
  return label ? label : null;
}

/**
 * The device id actually behind a live stream, off `getSettings()` rather
 * than off whatever id was asked for.
 *
 * This is the one fact a label cannot stand in for: a label can repeat
 * across two different ports, go generic ("Default - Microphone") under a
 * permission state that hides real names, or simply not change even though
 * the underlying device did. Every fallback comparison in this file — is the
 * open device the one we actually prefer, is this the same substitute as
 * last time — has to be answered in ids, never in the words a track happens
 * to be labelled with.
 */
function micDeviceId(stream: MediaStream): string | null {
  const track = stream.getAudioTracks()[0];
  const deviceId = track?.getSettings?.().deviceId;
  return deviceId ? deviceId : null;
}

function stopStreamTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) {
    track.stop();
  }
}

/**
 * Thrown when `createMicPipeline` notices, via `isCancelled`, that its caller
 * has already moved on (left the call, started another join, or superseded
 * the swap). Every resource opened up to that point is released before this
 * is thrown, so a caller can just treat it as "nothing to clean up" and
 * discard it silently rather than surfacing it as a mic failure.
 */
export class MicSetupCancelledError extends Error {
  constructor() {
    super("Microphone setup was abandoned before it finished");
    this.name = "MicSetupCancelledError";
  }
}

/**
 * Open the microphone, and when the one asked for will not start, walk the
 * others before giving up.
 *
 * The ladder, in order:
 *  1. the chosen device (or the default when none is chosen);
 *  2. a chosen device that no longer exists: the default, and forget the id
 *     (`isMissingDeviceError`, the unplugged-headset case);
 *  3. a device that exists but will not start: the default, then every other
 *     microphone the browser lists, a few at most, and forget the id;
 *  4. nothing started: `MicUnreadableError`, which the stage turns into
 *     "pick another microphone" with a button into voice settings.
 *
 * Permission refusals are never retried: a second prompt right after a
 * refusal is the one thing that makes people block a site for good.
 *
 * `onFallback` fires with the label of whatever did start when it is not the
 * one asked for, so the call can say "using the built-in microphone".
 *
 * `isCancelled` is polled after every await from here on: the advanced path
 * alone can take a WASM fetch, a worklet module load and a microphone
 * permission prompt, and a caller (leave, a superseding join, a second
 * device/processing change) can go stale at any point in that chain. Once it
 * reports true, setup stops opening anything new, unwinds whatever it already
 * opened (raw stream, `AudioContext`, worklet), and throws
 * `MicSetupCancelledError` rather than handing back a pipeline nobody owns.
 */
async function createMicPipeline(
  deviceId: string | undefined,
  inputVolume: number,
  processing: MicProcessing,
  onDeviceGone?: () => void,
  onFallback?: (label: string | null) => void,
  isCancelled?: () => boolean,
  onNoiseSuppressionFallback?: () => void,
): Promise<MicPipeline> {
  // Resolve the advanced path BEFORE the microphone is opened, because the
  // answer changes what `getUserMedia` is asked for: advanced mode wants the
  // browser's own suppressor off, and falling back afterwards would mean
  // capturing twice on exactly the machines least able to afford it. Probe,
  // fetch, then one capture.
  let mode = processing.noiseSuppression;
  let rnnoiseBinary: ArrayBuffer | null = null;
  if (mode === "advanced") {
    if (!advancedNoiseSuppressionSupported()) {
      console.warn(
        "[mic] advanced noise suppression unavailable",
        new Error("AudioWorklet or WebAssembly missing"),
      );
      mode = "browser";
      onNoiseSuppressionFallback?.();
    } else {
      try {
        rnnoiseBinary = await loadRnnoiseBinary();
      } catch (err) {
        console.warn("[mic] advanced noise suppression unavailable", err);
        mode = "browser";
        onNoiseSuppressionFallback?.();
      }
    }
  }
  // The WASM fetch is the one await that happens before the microphone is
  // ever touched. Catching a cancellation here is the difference between
  // "nothing happened" and opening a mic — and, on the advanced path,
  // capturing WITHOUT the browser's own suppressor — for a caller that has
  // already walked away.
  if (isCancelled?.()) {
    throw new MicSetupCancelledError();
  }
  const effective: MicProcessing =
    mode === processing.noiseSuppression
      ? processing
      : { ...processing, noiseSuppression: mode };

  let rawStream: MediaStream;
  try {
    rawStream = await openMic(deviceId, effective);
  } catch (err) {
    if (err instanceof Error && err.name === "NotAllowedError") {
      throw err;
    }
    const missing = isMissingDeviceError(err);
    const unreadable = isUnreadableDeviceError(err);
    // With no device chosen, NotFoundError means the machine has no
    // microphone at all: a real error worth showing, nothing to fall back to.
    if (!(deviceId && missing) && !unreadable) {
      throw err;
    }

    const tried = new Set<string>(deviceId ? [deviceId] : []);
    const candidates: (string | undefined)[] = [];
    if (deviceId) {
      candidates.push(undefined);
    }
    if (unreadable) {
      try {
        const { inputs } = await listAudioDevices();
        for (const input of inputs) {
          if (input.deviceId && !tried.has(input.deviceId)) {
            candidates.push(input.deviceId);
            tried.add(input.deviceId);
          }
        }
      } catch {
        // No enumeration: the default alone is the whole ladder.
      }
    }

    let opened: MediaStream | null = null;
    for (const candidate of candidates.slice(0, MIC_FALLBACK_ATTEMPTS + 1)) {
      try {
        opened = await openMic(candidate, effective);
        break;
      } catch (next) {
        if (next instanceof Error && next.name === "NotAllowedError") {
          throw next;
        }
      }
    }
    if (!opened) {
      throw unreadable ? new MicUnreadableError(err) : err;
    }
    rawStream = opened;
    // Forget the dead id so the next join does not repeat the round trip, and
    // so Settings stops showing a selection that resolves to nothing.
    onDeviceGone?.();
    onFallback?.(micLabel(rawStream));
  }

  // The microphone the ladder above may have prompted for is now open. A
  // cancellation from here on must give it back rather than leave the
  // browser's recording indicator lit for a call nobody is in.
  if (isCancelled?.()) {
    stopStreamTracks(rawStream);
    throw new MicSetupCancelledError();
  }

  // The rate is only pinned in advanced mode: RNNoise is a 48 kHz model, and
  // asking for a rate is asking for a resampler nobody else here needs. Some
  // browsers and audio backends reject a rate they cannot honour (an
  // exhausted hardware sample rate, a device that only does 44.1 kHz), and
  // the constructor throws synchronously rather than resolving — so this is
  // the one construction step that runs AFTER the microphone is already
  // live and must not be allowed to abort the whole join over it. Falling
  // back also has to undo the constraint the capture above was asked for:
  // advanced mode opened the raw track with the browser suppressor OFF, so a
  // dropped-to-standard path best-effort turns it back on.
  let audioContext: AudioContext;
  if (mode === "advanced") {
    try {
      audioContext = new AudioContext({ sampleRate: ADVANCED_SAMPLE_RATE });
    } catch (err) {
      console.warn("[mic] advanced noise suppression unavailable", err);
      mode = "browser";
      for (const track of rawStream.getAudioTracks()) {
        void track.applyConstraints({ noiseSuppression: true }).catch(() => {});
      }
      try {
        audioContext = new AudioContext();
      } catch (fallbackErr) {
        stopStreamTracks(rawStream);
        throw fallbackErr;
      }
    }
  } else {
    try {
      audioContext = new AudioContext();
    } catch (err) {
      stopStreamTracks(rawStream);
      throw err;
    }
  }

  if (isCancelled?.()) {
    stopStreamTracks(rawStream);
    void audioContext.close().catch(() => {});
    throw new MicSetupCancelledError();
  }

  const source = audioContext.createMediaStreamSource(rawStream);
  const gainNode = audioContext.createGain();
  gainNode.gain.value = clampVolume(inputVolume);
  const analyser = audioContext.createAnalyser();
  analyser.fftSize = 256;
  analyser.smoothingTimeConstant = 0.7;
  const destination = audioContext.createMediaStreamDestination();

  let noiseSuppressor: (AudioNode & { destroy(): void }) | null = null;
  if (mode === "advanced" && rnnoiseBinary) {
    try {
      noiseSuppressor = await createRnnoiseNode(audioContext, rnnoiseBinary);
    } catch (err) {
      // The worklet module or the wasm refused this late. Never break the mic
      // over it: ask the browser to suppress instead (best effort, the track
      // is already live) and carry on with the plain chain.
      console.warn("[mic] advanced noise suppression unavailable", err);
      noiseSuppressor = null;
      for (const track of rawStream.getAudioTracks()) {
        void track.applyConstraints({ noiseSuppression: true }).catch(() => {});
      }
    }
    if (isCancelled?.()) {
      // A worklet that already lost its render context (the failure that
      // just sent it through the catch above, or a browser tearing the tab
      // down) can throw out of `destroy()` itself. Guarded the same way
      // `closeMicContext` guards it, so a throw here never skips stopping
      // the raw stream or closing the context underneath it.
      try {
        noiseSuppressor?.destroy();
      } catch {
        // Already gone with the context; nothing left to free.
      }
      stopStreamTracks(rawStream);
      void audioContext.close().catch(() => {});
      throw new MicSetupCancelledError();
    }
  }

  // Suppressor first, then gain, then the meter and the published stream —
  // which is also the stream the watch-party mix carries, so one insertion
  // here covers the room and the audience both.
  // The gate only ever follows a suppressor that loaded: its sidechain's head
  // start is that suppressor's own delay. It fails open to `null`, which is
  // the chain exactly as it was before the gate existed.
  const voiceGate = noiseSuppressor ? await createVoiceGate(audioContext) : null;
  if (noiseSuppressor && isCancelled?.()) {
    voiceGate?.destroy();
    try {
      noiseSuppressor?.destroy();
    } catch {
      // Already gone with the context; nothing left to free.
    }
    stopStreamTracks(rawStream);
    void audioContext.close().catch(() => {});
    throw new MicSetupCancelledError();
  }
  connectMicChain({
    source,
    suppressor: noiseSuppressor,
    gain: gainNode,
    gate: voiceGate?.node ?? null,
    // The RNNoise worklet died mid-call: it is cut out (see `connectMicChain`),
    // so the browser's own suppressor is asked for instead, as it is when the
    // worklet fails to load.
    onSuppressorFailed: () => {
      reportFaroEvent("voice.micSuppressorFailed", {});
      for (const track of rawStream.getAudioTracks()) {
        void track.applyConstraints({ noiseSuppression: true }).catch(() => {});
      }
    },
  });
  gainNode.connect(analyser);
  gainNode.connect(destination);

  return {
    rawStream,
    processedStream: destination.stream,
    audioContext,
    gainNode,
    analyser,
    noiseSuppressor,
    voiceGate,
  };
}

function stopMicTracks(pipeline: MicPipeline | null) {
  if (!pipeline) {
    return;
  }
  for (const track of pipeline.rawStream.getTracks()) {
    track.stop();
  }
  for (const track of pipeline.processedStream.getTracks()) {
    track.stop();
  }
}

function closeMicContext(pipeline: MicPipeline | null) {
  if (!pipeline) {
    return;
  }
  try {
    pipeline.voiceGate?.destroy();
  } catch {
    // Already gone with the context; nothing left to free.
  }
  try {
    pipeline.noiseSuppressor?.destroy();
  } catch {
    // Already gone with the context; nothing left to free.
  }
  void pipeline.audioContext.close();
}

function stopMicPipeline(pipeline: MicPipeline | null) {
  stopMicTracks(pipeline);
  closeMicContext(pipeline);
}

/**
 * Why the camera was refused, in the words that are true for this room.
 *
 * Three shapes, and only one of them names a number. A mesh room with a count
 * to state says the count. A mesh room that has a voice server to move to and
 * was refused anyway was refused on the box's budget, not on a count. A room
 * already on the voice server has no count at all (`CAMERA_LIMIT.livekit` is
 * `null`), so it gets the same sentence: "no room for more cameras right now",
 * which is a fact about the moment rather than a number that is about to
 * change.
 */
function cameraLimitMessage(
  limit: number | null,
  canPromote: boolean,
): string {
  if (limit === null || canPromote) {
    return translateMessage("voice.error.cameraLimitBusy");
  }
  return translateMessage("voice.error.cameraLimit", { limit });
}

/**
 * The same three shapes for a screen share, now that the voice server has no
 * share count either.
 *
 * On a mesh room that cannot move, the number is this room's own measured one
 * and stating it is honest: it is what this call can carry. On a room that CAN
 * move, or on the voice server, a refusal is the box being full rather than a
 * count being reached, and "this call already has 2" would be a lie that a
 * quieter box contradicts a minute later.
 */
function shareLimitMessage(limit: number | null, canPromote: boolean): string {
  if (limit === null || canPromote) {
    return translateMessage("voice.error.shareLimitBusy");
  }
  return translateMessage("voice.error.shareLimit", { limit });
}

function micErrorMessage(err: unknown): string {
  if (!(err instanceof Error)) {
    return translateMessage("voice.error.micFailed");
  }
  if (err.name === "NotAllowedError") {
    return translateMessage("voice.error.micBlocked", desktopContext());
  }
  // Reached only when NO device was requested, because a missing *chosen*
  // device is retried on the default before it can get here. So this really
  // does mean the machine has no working microphone at all.
  if (err.name === "NotFoundError") {
    return translateMessage("voice.error.micMissing");
  }
  // Every microphone was tried and none would start (see createMicPipeline).
  // Name the fix, not the error: another app may be holding the mic, or the
  // device needs re-plugging, and Settings is where a different one is picked.
  if (err.name === "MicUnreadableError" || isUnreadableDeviceError(err)) {
    return translateMessage("voice.error.micUnreadable", desktopContext());
  }
  // A browser's own message, in the browser's own language. Better than a
  // generic sentence that throws away what actually went wrong.
  return err.message;
}

/**
 * Which source Chromium says it could not start. `NotReadableError` words it
 * ("Could not start video source" / "Could not start audio source"); anything
 * else, including a message in another language, is `"unknown"`.
 */
function failedCaptureSource(err: unknown): "video" | "audio" | "unknown" {
  const message = err instanceof Error ? (err.message ?? "") : "";
  if (/video source/i.test(message)) {
    return "video";
  }
  if (/audio source/i.test(message)) {
    return "audio";
  }
  return "unknown";
}

/**
 * `audioRequested: false` is the caller PROVING sound cannot be what failed:
 * the request carried none, the shell said so, or the same surface failed
 * again without it. `armInconclusive` is the shell declining to arm a silent
 * retry without proving anything, which blames nothing and clears nothing.
 */
function screenShareErrorMessage(
  err: unknown,
  opts: { audioRequested?: boolean; armInconclusive?: boolean; elevated?: boolean } = {},
): string {
  if (!(err instanceof Error)) {
    return translateMessage("voice.error.shareFailed");
  }
  if (err.name === "NotSupportedError" || err instanceof TypeError) {
    // An out-of-date desktop shell lands here too, and it is NOT a platform
    // limit — Chromium hands the renderer a `getDisplayMedia`, then rejects
    // because the shell has no handler to answer with a source. Same error
    // name, opposite meaning: the browser cannot, the old app merely has not
    // been updated. Tell that user to update rather than that it is
    // impossible, which is both false and something they cannot act on.
    if (desktopPredatesScreenShare()) {
      return translateMessage("voice.error.shareNeedsAppUpdate");
    }
    // A browser without getDisplayMedia throws a TypeError from the call
    // itself. That is a platform limit, not a fault: say it plainly rather
    // than surfacing "…is not a function" as an alarm.
    return screenShareUnsupportedMessage();
  }
  if (err.name === "NotAllowedError") {
    // Also covers the user dismissing the OS/browser picker without choosing
    // a source — that rejects with the same error name, so this isn't really
    // a permissions problem in the usual sense, but the copy still fits.
    return translateMessage("voice.error.shareBlocked");
  }
  if (err.name === "NotReadableError") {
    // The desktop app runs as administrator and Windows refuses to capture a
    // screen for an elevated process, whatever was picked and with or without
    // sound. The caller asked the shell; this is only the wording. Nothing
    // here is retryable, so no sound is blamed and none is offered back.
    if (opts.elevated === true) {
      console.warn("[share] screen capture refused: the desktop app is elevated");
      return translateMessage("voice.error.shareElevated");
    }
    // Chromium says which source it could not open ("Could not start video
    // source" / "Could not start audio source"), and the caller knows whether
    // sound was in the request at all. Blaming the sound when neither points
    // at it is how a Windows user who unticked the sound box (QG, 12 Dec 2026)
    // was told "could not get the sound" for a picture that would not start,
    // and was then offered a "share without sound" that failed the same way.
    const failed = failedCaptureSource(err);
    if (opts.audioRequested === false || failed === "video") {
      console.warn("[share] screen capture could not start:", err.message);
      return translateMessage("voice.error.shareCaptureUnavailable");
    }
    // The shell would not say whether sound was involved and Chromium did not
    // name a source either: blame neither, keep the recovery button.
    if (opts.armInconclusive === true && failed === "unknown") {
      console.warn("[share] screen capture could not start:", err.message);
      return translateMessage("voice.error.shareCaptureUnavailableUnsure");
    }
    // "Could not start audio source", verbatim, in English, is what a user hit
    // in the QG on 24 Aug 2026. It is thrown when the picked surface's audio
    // cannot be opened, and it rejects the WHOLE capture: the video was fine
    // and they still got nothing, which is why the same person found that
    // sharing without ticking the audio box works.
    //
    // Almost always the surface, not the machine. Chromium can only hand over
    // audio for a *tab*; a window share has none to give, and a whole-screen
    // share only does on Windows, never on macOS. Ticking "share audio" on a
    // source that has no audio to share is the common way to land here, so the
    // copy names the fix rather than the error.
    // Context, because the browser advice is nonsense in the shell: its picker
    // lists screens and windows and has never had a tab to offer. Telling a
    // desktop user to pick a Chrome tab is telling them to find something that
    // is not there.
    return translateMessage(
      "voice.error.shareAudioUnavailable",
      desktopContext(),
    );
  }
  // Chromium words its AbortErrors in English ("Invalid capture constraints",
  // "Error starting screen capture") and none of them is a sentence a person
  // can act on. The desktop shell's refusals never get here
  // (`lib/share-shell-refusal.ts`); this is everything else, said plainly,
  // with Chromium's words kept in the log.
  if (err.name === "AbortError") {
    console.warn("[share] capture aborted:", err.message);
    return translateMessage("voice.error.shareFailed");
  }
  return err.message;
}

/**
 * The sentence for a room that just moved onto the voice server.
 *
 * Five triggers, two sentences. `cameras` and `screens` answer a click the
 * person just made, so they name it. Everything else is the room having grown
 * under them, and an unknown reason from a newer server reads as that too,
 * which is the safe side because it is true of every promotion.
 *
 * `room-size` deliberately does NOT get a sentence of its own. The capacity
 * card in `lib/voice-capacity.ts` already tells this exact person that
 * screens and cameras just went up, with numbers read out of the limits that
 * enforce them. A second, vaguer line saying the same thing at the same
 * moment is noise, and it is the trigger that fires most often.
 *
 * (Do not write a bare PR reference like a three or four digit number after a
 * hash anywhere under `client/src`: `bench/theme-tokens.mjs` reads it as a
 * hex colour literal and fails the build. Name the file instead.)
 */
function promotionNoticeKey(
  reason: "cameras" | "screens" | "room-full" | "room-size" | "stale-pin",
): MessageKey {
  if (reason === "cameras") {
    return "voice.notice.promotedForCameras";
  }
  if (reason === "screens") {
    return "voice.notice.promotedForScreens";
  }
  return "voice.notice.promotedForRoom";
}

/**
 * Supplies an SFU session for a voice channel.
 *
 * Registering one is a statement of **capability**, not a choice of transport:
 * whether media actually goes through the SFU is decided per room by the server
 * and delivered in `welcome.transport`. With a provider registered this client
 * can run either transport; without one it can only run mesh, and the server
 * will refuse to admit it to an SFU room rather than let it sit there inaudible.
 */
export type VoiceSessionProvider = (
  voiceChannelId: string,
  peerId: string,
) => Promise<VoiceSessionInfo | null>;

/**
 * How often the presenter's uplink is re-read while a watch party is
 * transcoding from their share. The same 2 s the mesh's upload budget uses
 * (`SCREEN_BUDGET_SAMPLE_MS`), for the same reason: often enough to notice a
 * link going bad, rarely enough to cost nothing.
 */
const HLS_SOURCE_SAMPLE_MS = 2_000;

/**
 * How often, while presenting a watch party on the SFU, the client checks that
 * its own screen publication is still on the wire, and how many consecutive
 * misses it waits for before believing it. Two ticks (~3 s) is long enough to
 * ride out the sub-second gap of a legitimate quality-change republish — during
 * which the publication is briefly absent — so a routine republish is never
 * mistaken for a drop, while a genuine drop still surfaces and self-heals in a
 * few seconds instead of never (the 2026-09-16 incident: 35 minutes of a fake
 * "AO VIVO" over a dead party).
 */
const SCREEN_PUBLISH_RECONCILE_MS = 1_500;
const SCREEN_PUBLISH_MISS_CONFIRM = 2;

export function createVoiceController(transport: RealtimeTransport) {
  let manager: ReturnType<typeof createPeerConnectionManager> | null = null;
  let sfu: LiveKitSession | null = null;
  /**
   * Bumped by every SFU connect attempt and every teardown. A connect that
   * resolves under an older number lost a race (a promotion and a rejoin both
   * building a session) and disconnects itself instead of replacing the live
   * one, which would leave an orphan session publishing this microphone.
   */
  let sfuAttempt = 0;
  /** The SFU's own view of the room, before any mesh is folded in. */
  let sfuRemotePeers: RemotePeer[] = [];
  /**
   * THE MESH A PROMOTION IS LEAVING BEHIND, still carrying audio until the SFU
   * carries each peer (`lib/mesh-handoff.ts`). Null outside a promotion.
   * Deliberately not `manager`: nothing else may connect it to a newcomer,
   * answer an offer on it or publish into it. It only plays out.
   */
  let retiringMesh: ReturnType<typeof createPeerConnectionManager> | null =
    null;
  let retiringMeshPeers: RemotePeer[] = [];
  let meshHandoffDeadlineId: ReturnType<typeof setTimeout> | null = null;
  /** Bumped whenever a promotion in flight must stop (leave, rejoin, retry). */
  let promotionGeneration = 0;
  let promotionGiveUpId: ReturnType<typeof setTimeout> | null = null;
  // The receive ceiling is a device preference set from the call's menu; the
  // menu writes the store and the live SFU session follows it here, so the
  // choice needs no thread through the stage's props.
  subscribeReceiveQuality((quality) => {
    void sfu?.setReceiveQuality(quality);
  });
  // The presenter's "frames or pixels first", the same way: the menu writes the
  // store and the share already on the wire follows it in place.
  subscribeSharePriority((priority) => {
    const track = screenCaptureStream?.getVideoTracks()[0];
    if (track && !screenCaptureIsWatchParty) {
      try {
        track.contentHint = sharePriorityContentHint(priority);
      } catch {
        // Read-only on some older engines; the sender preference still moves.
      }
    }
    manager?.setScreenPriority?.(priority);
    void sfu?.setScreenPriority?.(priority);
  });
  // The other half of the fallback-microphone notice: the OS telling us a
  // device came or went is the only signal that the saved mic might be
  // reachable again without the person doing anything.
  //
  // OWNED BY THIS CONTROLLER, NOT THE PAGE. A stray global listener with no
  // way to remove it is a leak for good the day `createVoiceController` is
  // ever called more than once for a page's lifetime (`transport` changing
  // under `App`'s `useMemo`, a future controller-replacing reconnect path):
  // every controller that ever existed would still fire `tryRecoverPreferredMic`
  // against its own long-dead `pipeline`. The handle is kept so `dispose()`
  // can remove exactly this listener, and nothing else's.
  let deviceChangeHandler: (() => void) | null = null;
  attachDeviceWatcher();
  /**
   * The presenter's own picture while a watch party is transcoding from it.
   * Sampled rather than computed once because the uplink is the thing that
   * decides, and it moves. The cadence matches the mesh's own upload-budget
   * sampler, which is the reading this reuses.
   */
  let hlsSourceTimer: ReturnType<typeof setInterval> | null = null;
  /**
   * `hlsSourceInputsKey` as `refreshHlsSource` last read it. `emit` compares
   * the live state against it and asks again when they differ, so the pin
   * follows the share and the SFU coming up, not only the stream frame.
   */
  let hlsSourceInputsSeen: string | null = null;
  /**
   * Bumped by every `refreshHlsSource`, so an older call still awaiting the
   * uplink sample cannot land its answer on top of a newer one (a share that
   * stopped a moment after it started, say).
   */
  let hlsSourceGeneration = 0;
  /** `refreshHlsSource` calls not yet settled. */
  let hlsSourceRefreshesInFlight = 0;
  /**
   * Bumped at the start of every `applyWatchPartyCameraCap` call, so an
   * awaited call can tell whether a LATER one has already superseded it.
   *
   * WHY THIS HAS TO EXIST. `refreshHlsSource` runs on both a signaling event
   * (the egress starting or ending) and a periodic sampler, so two calls can
   * overlap: one entering the capped state, one right behind it leaving it.
   * Farol caught the shape this produces without a guard — the SECOND call
   * (faster, or simply started later) can finish completely, correctly
   * uncapping the camera, and then the FIRST call resumes from its own await
   * and re-applies the 360p settings on top, leaving the stored
   * `watchPartyCameraCapped` flag and the actual hardware/encoder disagreeing
   * about which state the camera is in. A superseded call now checks this
   * counter after every await and backs off rather than resuming — the later
   * call already left the camera in the state it should be in, so there is
   * nothing left for the earlier one to correctly do.
   */
  let cameraCapGeneration = 0;
  /**
   * Hold the camera at 360p while this machine's share is the ladder's source,
   * and give the chosen quality back the moment it stops being.
   *
   * SAFE IN BOTH DIRECTIONS, MID-CALL, which is the same promise
   * `setVideoQuality` makes and for the same reasons: nothing here re-captures,
   * so the track on the wire is the same track throughout;
   * `applyCameraQuality` never rejects (it falls back to the size the camera
   * already had); `setCameraMaxBitrate` swallows an encoder that refuses its
   * parameters; and `reconcileCameraLadder` only republishes when the set of
   * simulcast rungs actually changed. The worst outcome available is a camera
   * that stayed the size it already was.
   *
   * A CLOSED CAMERA STILL MOVES THE FLAG. `toggleCamera` reads
   * `currentCameraQuality()` when it opens, so a camera switched on later in
   * the party is captured small rather than captured big and shrunk.
   */
  async function applyWatchPartyCameraCap(presenting: boolean): Promise<void> {
    if (presenting === watchPartyCameraCapped) {
      return;
    }
    const before = currentCameraQuality();
    watchPartyCameraCapped = presenting;
    // The presenter's ladder (one fallback layer under the capture) goes with
    // the cap, and the ladder reconcile below is what puts it on the wire.
    const ladderMoved = sfu?.setCameraPresenter?.(presenting) ?? false;
    await reapplyCameraCap(before, ladderMoved);
  }
  /**
   * Move a live camera from `before` to whatever `currentCameraQuality()`
   * says now: the encoder's ceiling, the capture size, and the simulcast
   * ladder, in that order and with the generation guard below. Shared by the
   * cap going on or off and by the cap's SIZE changing mid-party
   * (`refreshPresenterCameraCap`).
   */
  async function reapplyCameraCap(
    before: VideoQuality,
    ladderMoved = false,
  ): Promise<void> {
    const generation = ++cameraCapGeneration;
    const applied = currentCameraQuality();
    // A FLAG THAT MOVED IS NOT A PICTURE THAT MOVED. Somebody who already
    // picked 360p is exactly where the cap wants them, and re-applying it
    // would re-run `setParameters` and `applyConstraints` on a live camera and
    // possibly republish the simulcast ladder, which every viewer of that
    // camera sees as a stutter, for no change at all.
    if (applied === before) {
      // The capture is already the right size, but the ladder may not be:
      // the presenter's is one fallback layer, the call's is two. Only when
      // it actually differs, since a republish is a blink for every viewer.
      if (ladderMoved) {
        await sfu?.reconcileCameraLadder();
      }
      return;
    }
    const maxBitrate = cameraBitrateFor(applied);
    manager?.setCameraMaxBitrate(maxBitrate);
    await sfu?.setCameraMaxBitrate(maxBitrate);
    if (generation !== cameraCapGeneration) {
      // A later call already decided what the camera should be (and, by now,
      // has applied it). Resuming here would stomp that with a stale answer.
      return;
    }
    const track = cameraCaptureStream?.getVideoTracks()[0];
    if (!track) {
      return;
    }
    await applyCameraQuality(track, applied);
    if (generation !== cameraCapGeneration) {
      return;
    }
    // The capture is a different size now and, on the SFU, the simulcast
    // ladder was solved against the size it used to be.
    await sfu?.reconcileCameraLadder();
  }
  function currentHlsSourceInputs(): string {
    return hlsSourceInputsKey({
      stream: state.liveStream,
      isSharingScreen: state.isSharingScreen,
      usingSfu: state.usingSfu,
    });
  }
  /**
   * Whether `emit` owes a `refreshHlsSource`: its inputs moved since it last
   * ran, AND the answer can matter. An ordinary call (nothing to feed, no
   * sampler armed, no camera cap to lift) has nothing to be told, so it is
   * not handed a `setHlsSource(null)` every time the SFU comes up.
   */
  function hlsSourceRefreshOwed(): boolean {
    const inputs = currentHlsSourceInputs();
    if (inputs === hlsSourceInputsSeen) {
      return false;
    }
    hlsSourceInputsSeen = inputs;
    const wantedNow =
      hlsSourceFor({
        streamTopHeight: state.liveStream?.topHeight,
        streamMode: state.liveStream?.mode,
        isSharingScreen: state.isSharingScreen,
        usingSfu: state.usingSfu,
        uplinkBps: null,
      }) !== null;
    // A refresh still in flight read the OLD inputs and may be about to act
    // on them (arm the sampler, set a source for a share that has just
    // stopped). A newer call supersedes it through `hlsSourceGeneration`, so
    // an input change during one always asks again (Farol on PR 827).
    return (
      wantedNow ||
      hlsSourceTimer !== null ||
      watchPartyCameraCapped ||
      hlsSourceRefreshesInFlight > 0
    );
  }
  /**
   * Never rejects. A refresh that throws before the sampler is armed would
   * otherwise leave its inputs marked as seen, and nothing would ask again
   * until they changed: forgetting them makes the next `emit` retry.
   */
  async function refreshHlsSource(): Promise<void> {
    hlsSourceRefreshesInFlight += 1;
    try {
      await refreshHlsSourceOnce();
    } catch (err) {
      hlsSourceInputsSeen = null;
      console.warn("[pqp] watch-party source refresh failed", err);
    } finally {
      hlsSourceRefreshesInFlight -= 1;
    }
  }
  async function refreshHlsSourceOnce(): Promise<void> {
    hlsSourceInputsSeen = currentHlsSourceInputs();
    const generation = ++hlsSourceGeneration;
    const wanted = hlsSourceFor({
      streamTopHeight: state.liveStream?.topHeight,
      // An LL session never states a top: the remux forwards the top layer
      // rather than transcoding a ladder, so the mode is the only thing on
      // the frame that says an egress is running at all.
      streamMode: state.liveStream?.mode,
      isSharingScreen: state.isSharingScreen,
      usingSfu: state.usingSfu,
      uplinkBps: null,
    });
    // The same three facts decide the camera cap: a live egress on this
    // channel, this machine sharing into it, and the SFU. Read from one
    // function so the two halves can never disagree about who is presenting.
    //
    // PLUS ONE: a session the server is still holding for THIS peer. A
    // presenter who stops the screen and shares again a moment later is
    // still the party's presenter (the server waits for them,
    // `HLS_PRESENTER_RETURN_GRACE_MS`, and says nothing until it gives up),
    // and lifting the cap in between republished the camera twice, once up
    // and once back down. Each republish is a new track, and each new track
    // is a camera egress restart: production rehearsal C, 2026-09-25, cut
    // 3.1 s out of the presenter's camera recording for a two-second
    // re-share. The cap now comes off when the session does (`voice-stream`
    // null), not when the share blinks.
    const capWanted = watchPartyCameraCapWanted({
      hlsSourceWanted: wanted !== null,
      usingSfu: state.usingSfu,
      streamPresenterPeerId: state.liveStream?.presenterPeerId ?? null,
      ownPeerId: state.peerId,
    });
    if (capWanted) {
      // How big the cap is (480p where the deployment says so). Not awaited:
      // the cap applies at once with the size already known.
      refreshPresenterCameraCap();
    }
    await applyWatchPartyCameraCap(capWanted);
    if (generation !== hlsSourceGeneration) {
      // A later call read newer inputs and answers for them.
      return;
    }
    if (!wanted) {
      if (hlsSourceTimer !== null) {
        clearInterval(hlsSourceTimer);
        hlsSourceTimer = null;
      }
      await sfu?.setHlsSource(null);
      return;
    }
    if (hlsSourceTimer === null) {
      hlsSourceTimer = setInterval(() => {
        void refreshHlsSource();
      }, HLS_SOURCE_SAMPLE_MS);
    }
    const feed = await readPresenterHlsFeed();
    if (generation !== hlsSourceGeneration) {
      return;
    }
    // No await between the check above and the commit: `setHlsSource`
    // stores the source synchronously before it awaits anything, so calls
    // commit in the order they are made and a newer clear always lands last.
    await sfu?.setHlsSource({
      ...wanted,
      uplinkBps: feed.uplinkBps,
      limitedBy: feed.limitedBy,
    });
  }
  let sessionProvider: VoiceSessionProvider | null = null;
  /**
   * What to assume when `welcome` carries no `transport` — i.e. the server
   * predates the field. Set from `GET /api/voice/backend` at bootstrap, which
   * is the only thing an older server can tell us. Never used when the server
   * states the room's transport, which it always does from this version on.
   */
  let legacyRoomTransport: VoiceRoomTransport = "mesh";
  /** peerId → roster identity, used to label SFU participants. */
  const identities = new Map<string, LiveKitIdentity>();
  let pipeline: MicPipeline | null = null;
  /** Stops watching the current pipeline's health; see `watchCurrentMic`. */
  let disposeMicWatch: (() => void) | null = null;
  const micRecoveryBudget = createMicRecoveryBudget();
  /** The pending retry of a reopen that could not happen yet or failed. */
  let micRecoveryTimer: ReturnType<typeof setTimeout> | null = null;
  /** The capture `watchCurrentMic` last armed, to tell a takeover from a re-arm. */
  let micWatchedPipeline: MicPipeline | null = null;
  /** Settles a muted episode once its replacement has stayed un-muted. */
  let micMutedSettleTimer: ReturnType<typeof setTimeout> | null = null;
  let micMutedSettlePipeline: MicPipeline | null = null;
  /** A `devicechange` heard while the call was not connected, waiting for it. */
  let micDeviceRetryTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * The pipeline whose microphone could not be brought back and the person was
   * told so: a `devicechange` (the headset plugged back in) tries it once more.
   */
  let micLostPipeline: MicPipeline | null = null;
  /** The microphones listed when the person was told, to spot a REAL change. */
  let micLostInputsKey: string | null = null;
  /** One extra reopen per real change of that list, a few per call at most. */
  const micDeviceRetryBudget = createMicRecoveryBudget(3, 10 * 60_000);
  /** When a muted episode's one reopen happened. */
  let micMutedEpisodeAt: number | null = null;
  /** The capture that came back muted after its reopen: muted on purpose. */
  let micMutedOnPurposePipeline: MicPipeline | null = null;
  /** Stops listening for the raw capture's `unmute`; see `watchCurrentMic`. */
  let disposeMicUnmuteWatch: (() => void) | null = null;
  /**
   * This seat was taken as audience: deliberately no microphone, and none was
   * ever asked for. Distinct from `pipeline === null` after a failed open,
   * which is the listen-only fallback and does owe the person an explanation.
   */
  let audienceSeat = false;
  /** Owns the getDisplayMedia() capture; mirrored into state.localScreenStream. */
  let screenCaptureStream: MediaStream | null = null;
  /**
   * Watchdog over our own screen publication while presenting on the SFU, and
   * the flags that keep its auto-recovery honest: `screenPublishMisses` is the
   * consecutive-not-live streak (`SCREEN_PUBLISH_MISS_CONFIRM` before we act),
   * and `republishingScreen` is the single-flight guard so overlapping ticks
   * can never double-publish. See `reconcileScreenPublish`.
   */
  let screenPublishTimer: ReturnType<typeof setInterval> | null = null;
  let screenPublishMisses = 0;
  let republishingScreen = false;
  let joinTimeoutId: ReturnType<typeof setTimeout> | null = null;
  // The speaking ring's loop: a frame callback as it always was, or a timer
  // while `voice_calm_detector` is on (`lib/speaking-clock.ts`).
  const speakingScheduler = createSpeakingScheduler(calmDetectorEnabled);
  // The transmit gate's own fast clock, only live while that flag is on.
  const gateClock = createGateClock({
    calm: calmDetectorEnabled,
    eligible: () =>
      state.inputMode === "voice-activity" &&
      pipeline != null &&
      state.canSpeak &&
      !state.isMuted &&
      !state.isDeafened,
    run: () => syncVoiceActivityGate(),
  });
  let voiceActivityPollId = 0;
  let iceServers: RTCIceServer[] = getDefaultIceServers();
  const remoteAnalysers = new Map<
    string,
    { analyser: AnalyserNode; dispose: () => void; stream?: MediaStream }
  >();
  const speakingTracker = createSpeakingTracker();
  /**
   * Own tracker for the transmit gate. The speaking-ring tracker above is
   * shared with remote peers and must keep the fixed ring threshold; this one
   * follows the person's sensitivity slider and its own hangover tail.
   */
  const voiceActivityTracker = createSpeakingTracker({
    threshold: SPEAKING_THRESHOLD,
    hangoverMs: SPEAKING_HANGOVER_MS,
  });
  let vadThreshold = SPEAKING_THRESHOLD;
  let voiceActivityOpen = false;
  // Peers the server has told us are in *our* room. Signaling from anyone else
  // is dropped so a stray/cross-room offer can never open a mic connection.
  const knownPeerIds = new Set<string>();
  /**
   * Said once per call, the first time this room's traffic actually gets
   * quiet because of it — not on every join/leave afterward, and not just
   * because the toggle is on while the room is small. Reset alongside
   * `knownPeerIds` wherever this controller starts a fresh room.
   */
  let joinLeaveAutoMuteAnnounced = false;
  /**
   * channelId -> the roster sequence this client has applied up to.
   *
   * 0, or absent, means "no baseline", which is also what an empty room
   * restarts from — so the first delta of a fresh call (`seq` 1) is applied by
   * somebody who was not watching the last one, with no extra round trip. See
   * `voiceRosterDeltaMessageSchema` in `@pqp/shared` for the whole rule.
   */
  const rosterSeq = new Map<string, number>();
  /**
   * Rooms whose occupancy this client held when its socket came back, and has
   * not been told about since. A new socket's catch-up
   * (`sendAllVoiceRosters`) names every OCCUPIED room it may see and says
   * nothing at all about an empty one, so a room that emptied while the
   * socket was down (or whose `left` never arrived for any other reason)
   * would keep its last occupants in the sidebar for as long as the tab
   * lives: an empty room never changes again, so no later frame repairs it.
   * `notifyReconnected` fills this; any roster that names the room clears
   * its entry; whatever is left after `OCCUPANCY_RESYNC_GRACE_MS` was not in
   * the catch-up and is dropped. The grace is what keeps the badges from
   * blinking on every reconnect.
   */
  const occupancyAwaitingResync = new Set<string>();
  let occupancyResyncTimer: ReturnType<typeof setTimeout> | null = null;
  function dropOccupancyNotResynced() {
    occupancyResyncTimer = null;
    let changed = false;
    for (const channelId of occupancyAwaitingResync) {
      // The room this client is in is rebuilt by its own `welcome`, and a
      // roster for it may legitimately never come while the seat is held.
      if (channelId === state.voiceChannelId || !(channelId in state.occupancy)) {
        continue;
      }
      const next = { ...state.occupancy };
      delete next[channelId];
      state.occupancy = next;
      rosterSeq.delete(channelId);
      changed = true;
    }
    occupancyAwaitingResync.clear();
    if (changed) {
      emit();
    }
  }
  function markOccupancyForResync() {
    for (const channelId of Object.keys(state.occupancy)) {
      occupancyAwaitingResync.add(channelId);
    }
    if (occupancyAwaitingResync.size === 0) {
      return;
    }
    if (occupancyResyncTimer !== null) {
      clearTimeout(occupancyResyncTimer);
    }
    occupancyResyncTimer = setTimeout(
      dropOccupancyNotResynced,
      OCCUPANCY_RESYNC_GRACE_MS,
    );
  }
  let joinGeneration = 0;
  /**
   * `voice_join_early`: the seat was asked for and its microphone is still
   * opening. The attempt that owns it, or null. Its own number, because
   * `joinGeneration` moves on with the welcome while the microphone is still
   * wanted.
   */
  let micOpening: symbol | null = null;
  /** The SFU session of this seat came up, or may, without the microphone. */
  let micOwedToSfu = false;
  /**
   * A mesh welcome that arrived first, and every frame after it: the answers to
   * the others' offers have to carry the microphone, so they wait for it.
   */
  let framesForMic: VoiceSignalingMessage[] | null = null;
  // The room the user means to be in. Kept across a WS drop so we can auto-
  // rejoin on reconnect instead of ejecting them from the call.
  let intendedChannelId: string | null = null;
  /**
   * The channel this socket is watching WITHOUT a seat (`watch-live`), or
   * null. Kept outside `state` for the same reason `intendedChannelId` is: it
   * is what to re-announce after a reconnect, since the server counts sockets
   * and a fresh socket is not on its list until it says so again.
   */
  let watchingChannelId: string | null = null;
  /** Channel switch in flight: keep "Na call" up while WebRTC rebuilds. */
  let switchingRooms = false;
  /**
   * Mute/deafen the person already chose, captured at the start of a room
   * switch. A new `welcome` always arrives with `self.muted: false` (the
   * server resets a seat). That must not unmute them, and it must not win
   * over this snapshot when we publish the next track.
   */
  let preservedSelfVoice: {
    muted: boolean;
    deafened: boolean;
    muteBeforeDeafen: boolean | null;
  } | null = null;
  /**
   * Mic choice to put back when deafen ends. See `deafen-mute.ts`.
   * The buttons, the shortcut and the desktop hotkey all write this
   * through the same two toggles.
   */
  let muteBeforeDeafen: boolean | null = null;
  /** HMAC from the last `welcome`. Sent on the next join so the server can reattach. */
  let resumeToken: string | null = null;
  /**
   * True while `/ws` is down (or a resume join is in flight) and we are keeping
   * the mesh / LiveKit session alive. `welcome` must not hang up in this state.
   */
  let holdingMedia = false;
  let resumeGraceId: ReturnType<typeof setTimeout> | null = null;
  let audioOptions: Required<
    Pick<VoiceAudioOptions, "inputDeviceId" | "inputVolume" | "processing">
  > = {
    inputDeviceId: "",
    inputVolume: 1,
    processing: defaultMicProcessing,
  };
  /**
   * The fallback `state.micFallback` is currently describing, in device ids
   * rather than labels — a label can repeat, go generic, or simply not move
   * when the device behind it did, and every comparison here has to survive
   * that. `preferredDeviceId` is kept even after `forgetInputDevice()` blanks
   * `audioOptions.inputDeviceId`, so a `devicechange` can recognise the exact
   * device that failed coming back (`tryRecoverPreferredMic`), and so a plain
   * reconnect's recapture — which asks for nothing in particular once the id
   * is forgotten — can be told apart from that device actually answering.
   * `openedDeviceId` is the substitute actually in use, off `getSettings()`,
   * for the dismissal key; `label` is display text only and settles nothing.
   * Null whenever nothing fell back.
   */
  let activeMicFallback: {
    preferredDeviceId: string;
    openedDeviceId: string | null;
    label: string | null;
  } | null = null;
  /**
   * The fallback the person already closed this call, so a reconnect's mic
   * recapture — same preferred device, same substitute that answered — does
   * not reopen a notice they dismissed. A different pairing on either side
   * (the fallback landing on a different substitute, or a fresh attempt on a
   * different preferred device) is a new occurrence and is shown again.
   * Reset to null wherever a fresh call starts. Device ids, never labels —
   * see `activeMicFallback`.
   */
  let dismissedMicFallbackKey: string | null = null;
  /**
   * Bumped by `tryRecoverPreferredMic` for its own attempt, and by every
   * manual device pick (`setInputDevice`) to invalidate whichever recovery
   * attempt is already parked mid-flight when the pick starts — the more
   * likely of the two shapes this race takes, since recovery runs on its own
   * schedule (a `devicechange` can fire at any time) while a manual pick is
   * a deliberate, comparatively rare act.
   */
  let micRecoveryGeneration = 0;
  /**
   * How many manual device picks (`setInputDevice`) are currently between
   * their own `getUserMedia` call and its answer.
   *
   * `micRecoveryGeneration` alone catches a recovery attempt that was
   * ALREADY waiting on `listAudioDevices()` when a pick starts, because the
   * pick bumps the token before recovery wakes up. It does not catch the
   * mirror ordering — a pick already open when `devicechange` fires — because
   * recovery would capture a token that already reflects the pick's bump and
   * see no further change while the pick is still working. This counter
   * closes exactly that gap: recovery refuses to start, or to act once it
   * has enumerated, while any pick is in flight, so a person's own choice
   * wins whichever of the two orderings actually happens, not only the one
   * the generation check alone would have covered.
   */
  let manualMicPicksInFlight = 0;
  /**
   * True only while the push-to-talk key or button is physically down.
   *
   * Module-private on purpose: nothing outside `setPushToTalkActive` may set
   * it, and every path that could lose track of the key (mode change, leave,
   * reconnect) resets it to `false`. A stuck-open mic is the worst outcome this
   * feature can produce, so the invariant is that this only ever *fails closed*.
   */
  let pushToTalkHeld = false;
  // --- conversation calls: controller-privates ---
  /** Ring the room's absent participants as soon as this join is welcomed. */
  let ringOnWelcomeChannelId: string | null = null;
  /** Owns the camera capture; mirrored into state.localCameraStream. */
  let cameraCaptureStream: MediaStream | null = null;
  /**
   * The chosen video quality. A user preference, not call state: it survives
   * leaving exactly as the input device and volume do, and it is what the next
   * `toggleCamera` will ask the hardware for.
   */
  let videoQuality: VideoQuality = DEFAULT_VIDEO_QUALITY;
  /**
   * This machine's share is what a live watch party is transcoding from, so
   * the camera is held at `WATCH_PARTY_PRESENTER_CAMERA_QUALITY`.
   *
   * SEPARATE FROM `videoQuality` ON PURPOSE. The chosen quality is a user
   * preference and this is a ceiling the room imposes on it, exactly the way
   * `isLargeRoomCapped` is; keeping them apart is what lets the choice come
   * back untouched when the share ends, without the menu ever having appeared
   * to move on its own.
   */
  let watchPartyCameraCapped = false;
  /**
   * How big the cap is: 480p when this deployment says so
   * (`GET /api/live-hls/config` -> `cameraHeight`, `LIVE_HLS_CAMERA_480`),
   * 360p until it has, and whenever it cannot be asked. See
   * `presenterCameraQualityFor`.
   */
  let presenterCameraCap: VideoQuality = WATCH_PARTY_PRESENTER_CAMERA_QUALITY;
  /** The camera quality actually in force: the choice, under the cap. */
  function currentCameraQuality(): VideoQuality {
    return effectiveCameraQuality(
      videoQuality,
      watchPartyCameraCapped,
      presenterCameraCap,
    );
  }
  /**
   * Ask the deployment how big a presenter's camera may be, and move a
   * camera that is already capped if the answer changed.
   *
   * NEVER AWAITED BY THE CAP ITSELF. The cap going on is what protects the
   * share, and it must not wait on a fetch: it applies at once with the size
   * already known (360p until told), and this corrects it a moment later.
   * The config is cached per page (`loadLiveHlsConfig`), so after the first
   * answer this is a resolved promise. Asked when a share starts, which is
   * seconds before any egress goes live, so the first cap is usually already
   * the right size.
   */
  function refreshPresenterCameraCap(): void {
    void loadLiveHlsConfig()
      .then((config) => {
        const next = presenterCameraQualityFor(config.cameraHeight);
        if (next === presenterCameraCap) {
          return;
        }
        const before = currentCameraQuality();
        presenterCameraCap = next;
        if (watchPartyCameraCapped && currentCameraQuality() !== before) {
          return reapplyCameraCap(before);
        }
        return undefined;
      })
      .catch(() => {
        // Could not ask: keep the size already in force.
      });
  }
  /** Webcam id for the next capture. Empty means the browser default. */
  let cameraDeviceId = "";
  // What this browser remembered from an earlier session (issue 1592).
  const storedVolumes = loadPeerVolumes();
  let state: VoiceState & VoiceActivity = {
    status: "idle",
    peerId: null,
    remotePeers: [],
    isMuted: false,
    isDeafened: false,
    canSpeak: true,
    canStream: true,
    canManageMusic: true,
    canUseSoundboard: false,
    canManageSoundboard: false,
    isAudienceSeat: false,
    micUnavailableReason: null,
    inputMode: "voice-activity",
    // No mic yet, so nothing is going anywhere. `join` recomputes it.
    isTransmitting: false,
    error: null,
    errorKind: null,
    notice: null,
    micFallback: null,
    audioHealthPrompt: null,
    micNotice: null,
    voiceChannelId: null,
    self: null,
    speakingPeerIds: [],
    serverMutedPeerIds: [],
    handRaisedAt: null,
    speakReason: null,
    audience: null,
    audienceChange: null,
    speakLockedPeerIds: [],
    occupancy: {},
    peerVolumes: storedVolumes.peer,
    screenVolumes: storedVolumes.screen,
    usingSfu: false,
    transportFailure: null,
    roomTransport: null,
    canPromoteTransport: false,
    capacityRoseFrom: null,
    isSharingScreen: false,
    isSharingMic: false,
    micInStream: getMicInStream(),
    voiceTrackMode: getVoiceTrackMode(),
    screenSharePeerIds: [],
    liveStream: null,
    channelLive: {},
    channelMusic: {},
    cameraPeerIds: [],
    uplinkBps: null,
    focusedScreenPeerId: null,
    dismissedSharePeerIds: [],
    dismissedCameraPeerIds: [],
    audibleScreenPeerIds: [],
    localScreenStream: null,
    isSharingScreenAudio: false,
    isSharingSystemAudio: false,
    isShareCursorVisible: false,
    shareCaptureHint: null,
    screenShareAudioFailed: false,
    screenShareError: null,
    watchPartyShareSilent: false,
    sharePublishRecovering: false,
    incomingCalls: [],
    isCameraOn: false,
    localCameraStream: null,
    callDeclinedUserIds: [],
  };
  let listener: ((state: VoiceState) => void) | null = null;

  function clearJoinTimeout() {
    if (joinTimeoutId) {
      clearTimeout(joinTimeoutId);
      joinTimeoutId = null;
    }
  }

  /** Which transports this client can actually run — sent with every join. */
  function transportCapabilities(): [
    VoiceRoomTransport,
    ...VoiceRoomTransport[],
  ] {
    return sessionProvider ? ["mesh", "livekit"] : ["mesh"];
  }

  function sendJoin(voiceChannelId: string) {
    transport.sendVoice({
      type: "join-voice-room",
      voiceChannelId,
      transports: transportCapabilities(),
      resume: true,
      ...(state.peerId && resumeToken
        ? { resumePeerId: state.peerId, resumeToken }
        : {}),
    });
  }

  function sendLeave() {
    transport.sendVoice({
      type: "leave-voice-room",
      ...(state.peerId && resumeToken
        ? { resumePeerId: state.peerId, resumeToken }
        : {}),
    });
  }

  function clearResumeGrace() {
    if (resumeGraceId) {
      clearTimeout(resumeGraceId);
      resumeGraceId = null;
    }
  }

  function readMicDeafen(): MicDeafen {
    return {
      muted: state.isMuted,
      deafened: state.isDeafened,
      muteBeforeDeafen,
    };
  }

  function writeMicDeafen(next: MicDeafen) {
    state.isMuted = next.muted;
    state.isDeafened = next.deafened;
    muteBeforeDeafen = next.muteBeforeDeafen;
  }

  function micLocks(): MicLocks {
    return {
      canSpeak: state.canSpeak,
      serverMuted: state.self?.serverMuted === true,
    };
  }

  function applyPreservedSelfVoice() {
    if (!preservedSelfVoice) {
      return;
    }
    // A moderator mute or a lost SPEAK during the switch latches `true`
    // after this snapshot was taken. Replaying the snapshot would forget
    // that, and undeafen would open the mic once the lock lifts. A toggle
    // that clears the memory also drops the snapshot, so a `true` still
    // here is that lock.
    if (muteBeforeDeafen !== true) {
      muteBeforeDeafen = preservedSelfVoice.muteBeforeDeafen;
    }
    if (preservedSelfVoice.deafened) {
      state.isDeafened = true;
      state.isMuted = true;
    } else if (preservedSelfVoice.muted) {
      state.isMuted = true;
    }
    applyMuteToPipeline();
  }

  /**
   * Our own hand as it should be DRAWN, given what we believe and what the
   * roster says.
   *
   * Presence is ours: the click has to move the icon now, and the roster
   * describing us is always at least one round trip behind it. The NUMBER is
   * the server's, because the number is the queue's order and two clients
   * guessing at it is exactly the disagreement `handRaisedAt` exists to
   * prevent. So: down when we believe it is down, and once it is up, the
   * server's instant as soon as there is one.
   */
  function overlaySelfHand(person: VoiceParticipant): number | null {
    if (state.handRaisedAt === null) {
      return null;
    }
    return person.handRaisedAt ?? state.handRaisedAt;
  }

  function overlayLocalSelfVoice(person: VoiceParticipant): VoiceParticipant {
    const userId = state.self?.userId;
    if (!userId || person.userId !== userId) {
      return person;
    }
    const handRaisedAt = overlaySelfHand(person);
    if (
      person.muted === state.isMuted &&
      person.deafened === state.isDeafened &&
      (person.handRaisedAt ?? null) === handRaisedAt
    ) {
      return person;
    }
    return {
      ...person,
      muted: state.isMuted,
      deafened: state.isDeafened,
      handRaisedAt,
    };
  }

  function overlayOccupancy(
    occupancy: Record<string, VoiceParticipant[]>,
  ): Record<string, VoiceParticipant[]> {
    let changed = false;
    const next: Record<string, VoiceParticipant[]> = {};
    for (const [id, people] of Object.entries(occupancy)) {
      const mapped = people.map(overlayLocalSelfVoice);
      if (mapped.some((person, index) => person !== people[index])) {
        changed = true;
      }
      next[id] = mapped;
    }
    return changed ? next : occupancy;
  }

  function redeclareLocalMedia() {
    applyPreservedSelfVoice();
    transport.sendVoice({
      type: "set-voice-state",
      muted: state.isMuted,
      deafened: state.isDeafened,
    });
    if (screenCaptureStream) {
      announceSharing();
    } else {
      transport.sendVoice({ type: "set-sharing-screen", sharing: false });
    }
    transport.sendVoice({
      type: "set-camera",
      streamId: cameraCaptureStream?.id ?? null,
    });
  }

  /**
   * Returns the generation this attempt owns; older attempts are abandoned.
   *
   * The same timer covers the WebSocket handshake *and*, on an SFU room, the
   * media connection: `welcome` does not mean the call is up, and a black-holed
   * SFU host used to take LiveKit's own 15s to give up while the UI said "Voice
   * connected". Nothing here reports a live call until media is actually running.
   */
  function armJoinTimeout(failure?: VoiceTransportFailure): number {
    clearJoinTimeout();
    const generation = ++joinGeneration;
    joinTimeoutId = setTimeout(() => {
      if (
        generation === joinGeneration &&
        (state.status === "joining" || switchingRooms)
      ) {
        // A media transport that never came up is a transport failure, and has
        // to look like one: a black-holed SFU host hangs rather than refusing,
        // and that is the *likely* cloud failure, not the exotic one.
        if (failure) {
          refuseTransport(failure);
          return;
        }
        joinGeneration++;
        // Release the mic so the browser recording indicator clears, and tell
        // the server to drop us if the room ever registered the join.
        stopMicPipeline(pipeline);
        pipeline = null;
        resetMicRecovery();
        intendedChannelId = null;
        ringOnWelcomeChannelId = null;
        releaseCameraCapture();
        pushToTalkHeld = false;
        voiceActivityOpen = false;
        voiceActivityTracker.clear();
        state.isTransmitting = false;
        void teardownSfu();
        manager?.dispose();
        manager = null;
        abandonMeshHandoff();
        sendLeave();
        state.error = translateMessage("voice.error.joinTimeout");
        state.errorKind = "connection";
        state.status = "idle";
        state.peerId = null;
        state.self = null;
        state.remotePeers = [];
        state.voiceChannelId = null;
        setMusicSession(null);
        micOpeningEnded();
        emit();
      }
    }, failure ? SFU_JOIN_TIMEOUT_MS : JOIN_TIMEOUT_MS);
    return generation;
  }

  /**
   * The room runs a transport we cannot run. Leave — do not build the other one.
   *
   * Falling back to mesh here is what used to make two people sit in a call
   * unable to hear each other with no error anywhere. The user is told, and the
   * `leave-voice-room` keeps them out of everyone else's roster so nobody is
   * left talking to a participant who was never there.
   */
  function refuseTransport(failure: VoiceTransportFailure) {
    clearJoinTimeout();
    clearResumeGrace();
    sendLeave();
    holdingMedia = false;
    resumeToken = null;
    switchingRooms = false;
    preservedSelfVoice = null;
    joinGeneration++;
    intendedChannelId = null;
    ringOnWelcomeChannelId = null;
    knownPeerIds.clear();
    joinLeaveAutoMuteAnnounced = false;
    stopSpeakingLoop();
    disposeRemoteAnalysers();
    manager?.dispose();
    manager = null;
    abandonMeshHandoff();
    void teardownSfu();
    stopMicPipeline(pipeline);
    pipeline = null;
    resetMicRecovery();
    // The room runs a transport this client cannot: the call, and the share
    // in it, end for that reason.
    releaseScreenCapture("transport-changed");
    releaseCameraCapture();
    pushToTalkHeld = false;
    voiceActivityOpen = false;
    voiceActivityTracker.clear();
    state.isTransmitting = false;
    state.status = "idle";
    setMusicSession(null);
    state.peerId = null;
    state.self = null;
    state.remotePeers = [];
    state.voiceChannelId = null;
    state.speakingPeerIds = [];
    state.serverMutedPeerIds = [];
    state.speakLockedPeerIds = [];
    state.audience = null;
    state.audienceChange = null;
    state.speakReason = null;
    discardPendingHand();
    state.handRaisedAt = null;
    state.transportFailure = failure;
    state.error = translateMessage(TRANSPORT_FAILURE_KEY[failure.reason]);
    state.errorKind = null;
    micOpeningEnded();
    emit();
  }

  /**
   * A mesh room on a deployment with a voice server behind it: the caps are
   * the server's call, not this client's, because hitting one is what asks
   * the server to move the room. See `isCameraAtCap`.
   */
  function canPromoteTransport(): boolean {
    return state.roomTransport === "mesh" && sessionProvider !== null;
  }

  function snapshot(): VoiceState & VoiceActivity {
    const self = state.self ? overlayLocalSelfVoice(state.self) : null;
    const occupancy = overlayOccupancy(state.occupancy);
    return {
      ...state,
      // Derived, never stored: it is a fact about the room plus a fact about
      // this build, and both are already here.
      canPromoteTransport: canPromoteTransport(),
      remotePeers: [...state.remotePeers],
      speakingPeerIds: [...state.speakingPeerIds],
      serverMutedPeerIds: [...state.serverMutedPeerIds],
      speakLockedPeerIds: [...state.speakLockedPeerIds],
      occupancy: { ...occupancy },
      peerVolumes: { ...state.peerVolumes },
      screenVolumes: { ...state.screenVolumes },
      self: self ? { ...self } : null,
      incomingCalls: [...state.incomingCalls],
      callDeclinedUserIds: [...state.callDeclinedUserIds],
      channelLive: { ...state.channelLive },
      channelMusic: { ...state.channelMusic },
    };
  }

  /**
   * The last plan handed to the SFU, so an unchanged one is not pushed again.
   *
   * `emit` runs on every state change, which in a busy room is every speaking
   * ring; the plan changes only when somebody deafens, moves a volume slider
   * to or off zero, is server-muted, or a share's sound starts or stops.
   * Null while there is no SFU session, so the first plan after a connect (or
   * a reconnect, which builds a new session with nothing registered) is
   * always pushed.
   */
  let pushedAudioPlan: RemoteAudioPlan | null = null;

  /**
   * Tell the SFU which remote sounds this listener wants at all.
   *
   * Mesh rooms skip it: there is no server to stop, and a peer connection
   * that stopped sending would have to renegotiate to start again. On the SFU
   * it is one signalling message and the bytes stop leaving Sao Paulo. See
   * `remote-audio-delivery.ts`.
   */
  function pushAudioDelivery() {
    if (!sfu) {
      pushedAudioPlan = null;
      return;
    }
    const plan = remoteAudioPlan({
      peers: state.remotePeers,
      isDeafened: state.isDeafened,
      peerVolumes: state.peerVolumes,
      screenVolumes: state.screenVolumes,
      serverMutedPeerIds: state.serverMutedPeerIds,
      audibleScreenPeerIds: state.audibleScreenPeerIds,
    });
    if (pushedAudioPlan && sameAudioPlan(pushedAudioPlan, plan)) {
      return;
    }
    try {
      sfu.setAudioDelivery(plan);
      pushedAudioPlan = plan;
    } catch (err) {
      // A BANDWIDTH SAVING MUST NEVER BE ABLE TO END A CALL, and this runs
      // inside `emit`, which is on the path of every state change there is.
      // A throw here propagated out of `emit` and took the whole SFU session
      // down with it, which is a hundred times the cost of the bytes it was
      // trying to save. The plan is deliberately not recorded as pushed, so
      // the next emit tries again.
      console.warn("[pqp] could not push the remote audio plan", err);
    }
  }

  // The room the soundboard's clips belong to. Leaving it, or moving to
  // another, cuts whatever is still sounding from it.
  let soundboardRoom: string | null = null;
  let soundboardDeafened = false;

  /** What the listener was last given, so an unchanged list keeps its identity. */
  let handedOut: VoiceState | null = null;
  /** The mic meter's analyser as of then: `App` reads it while it draws. */
  let handedOutAnalyser: AnalyserNode | null = null;

  /** Everything a change of state does besides telling the app about it. */
  function runStateEffects() {
    pushAudioDelivery();
    // Deafening cuts the clips already sounding: the check at the start of a
    // play only stops the next one. Muting is not deafening, so a muted
    // listener still hears the board, as on Discord.
    if (state.isDeafened && !soundboardDeafened) {
      silenceSoundboardClips();
    }
    soundboardDeafened = state.isDeafened;
    noteCallMet();
    if (state.voiceChannelId !== soundboardRoom) {
      if (soundboardRoom !== null) {
        stopSoundboardClips();
      }
      soundboardRoom = state.voiceChannelId;
    }
    // THE PIN FOLLOWS THE SHARE, NOT ONLY THE FRAME. A share that goes up
    // after the stream frame (a reloaded presenter, a re-share on the same
    // page) or an SFU that comes up after it changes what `refreshHlsSource`
    // answers with no frame to ask it. See `hlsSourceInputsKey`.
    if (hlsSourceRefreshOwed()) {
      void refreshHlsSource();
    }
  }

  function emit() {
    deliver(true);
  }

  /**
   * `emit`, for a change that may be nobody's business but the rings'.
   *
   * Somebody started or stopped talking, or our own voice opened or closed:
   * only the readers of that hear about it (`lib/voice-activity-store.ts`),
   * because redrawing the whole app on every syllable is what this replaced.
   *
   * It compares what would be drawn now with what was drawn last, so a change
   * from outside `state` (`sessionProvider`, the microphone in use) or one that
   * forgot its own `emit` still reaches the screen with the next syllable, as
   * it always did. The one thing it cannot see is a seat or a peer edited in
   * place, because the last snapshot holds the same object: replace them.
   * `use-voice-handover.test.ts` checks both.
   */
  function emitIfChanged() {
    deliver(false);
  }

  function deliver(always: boolean) {
    runStateEffects();
    publishVoiceActivity(state);
    // `getState()` gives out plain copies; only the app's snapshot reuses.
    const { speakingPeerIds: _s, isTransmitting: _t, ...fresh } = snapshot();
    const was = handedOut;
    const next = was ? reuseSnapshot(was, fresh) : fresh;
    const analyser = pipeline?.analyser ?? null;
    if (
      !always &&
      was !== null &&
      analyser === handedOutAnalyser &&
      sameFields(was, next)
    ) {
      return;
    }
    handedOut = next;
    handedOutAnalyser = analyser;
    listener?.(next);
  }

  function sendCallRing(conversationId: string) {
    transport.sendVoice({ type: "call-ring", conversationId });
    state.callRungAt = Date.now();
    state.callRing = null;
  }

  /** Every conversation call is mesh, and a mesh is a handful of people. */
  function noteCallMet() {
    if (state.roomTransport !== "mesh") {
      return;
    }
    const met = state.callMetUserIds ?? [];
    const fresh = state.remotePeers.flatMap((peer) =>
      peer.userId && !met.includes(peer.userId) ? [peer.userId] : [],
    );
    if (fresh.length > 0) {
      state.callMetUserIds = [...new Set([...met, ...fresh])];
    }
  }

  function sendRelay(message: ClientRelayMessage) {
    if (!state.peerId) {
      return;
    }
    // Mesh signaling has no business leaving a room that runs on the SFU.
    // The one mesh that can still be alive there is a promotion's retiring
    // one, which plays out on the connections it already has: an ICE restart
    // or a renegotiation from it would only be dropped by the server
    // (`voice.meshRelayInSfuRoom`), so it is never sent.
    if (state.roomTransport === "livekit") {
      return;
    }
    transport.sendVoice({ ...message, from: state.peerId });
  }

  /**
   * The single answer to "should sound be leaving this machine".
   *
   * Everything that could close the mic is folded in here rather than at each
   * call site, so there is exactly one expression to get right — and so a mode
   * change, a mute, a deafen and a released key all funnel through the same
   * recomputation. Mute and deafen outrank every input mode: holding the key
   * or crossing the voice-activity line while muted must not transmit, or the
   * mute button would be a lie.
   */
  function micShouldBeOpen(): boolean {
    // The rule outranks every choice below it: a held push-to-talk key or a
    // toggled mute button must not open a mic the channel does not allow.
    if (!state.canSpeak) {
      return false;
    }
    if (state.isDeafened || state.isMuted) {
      return false;
    }
    if (state.inputMode === "push-to-talk") {
      return pushToTalkHeld;
    }
    return voiceActivityOpen;
  }

  function applyVadThreshold(value: number) {
    vadThreshold = parseVadThreshold(value);
    voiceActivityTracker.setThreshold(vadThreshold);
  }

  /**
   * Voice activity has to keep hearing the capture to decide when to open.
   * Mute, deafen and a missing SPEAK grant still cut the raw track.
   */
  function captureShouldStayLive(): boolean {
    if (!state.canSpeak || state.isDeafened || state.isMuted) {
      return false;
    }
    return state.inputMode === "voice-activity" || state.isTransmitting;
  }

  /**
   * Read the local analyser and open or close the outgoing track.
   *
   * Called from the speaking loop so the gate and the speaking ring share one
   * clock. Silence fails closed; a short hangover keeps the last syllable.
   */
  function syncVoiceActivityGate() {
    if (state.inputMode !== "voice-activity") {
      voiceActivityOpen = false;
      return;
    }
    if (!pipeline || !state.canSpeak || state.isMuted || state.isDeafened) {
      voiceActivityOpen = false;
      voiceActivityTracker.update("local", 0, false);
      return;
    }
    // Fail closed if the analyser cannot be read (closed context, test stub).
    if (typeof pipeline.analyser.getByteFrequencyData !== "function") {
      voiceActivityOpen = false;
      voiceActivityTracker.update("local", 0, false);
      return;
    }
    const level = readAnalyserLevel(pipeline.analyser);
    voiceActivityOpen = voiceActivityTracker.update("local", level, true);
    if (micShouldBeOpen() !== state.isTransmitting) {
      applyMute();
      emitIfChanged();
    }
  }

  /**
   * Publish the mic to the SFU once the room lets us.
   *
   * After a grant the server updates our LiveKit permission and tells us over
   * the app WS, and the two arrive in no fixed order. `publishTrack` checks
   * the local copy of the permission and throws when it is still the old
   * one, so a handful of short retries covers the gap without a reconnect.
   */
  async function publishMicWhenAllowed(attempt = 0): Promise<void> {
    if (!sfu || !pipeline || !state.canSpeak || !state.usingSfu) {
      return;
    }
    try {
      applyPreservedSelfVoice();
      applyMuteToPipeline();
      await sfu.publish(pipeline.processedStream);
      sfuPublicationMuted = null;
      await applyPublicationMute();
      preservedSelfVoice = null;
    } catch (err) {
      if (attempt >= 5) {
        state.error = err instanceof Error ? err.message : String(err);
        state.errorKind = null;
        emit();
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
      await publishMicWhenAllowed(attempt + 1);
    }
  }

  /**
   * Give a seat that has no microphone one, by leaving and rejoining.
   *
   * IT LEAVES AND REJOINS, AND THAT IS DELIBERATE. Adding a microphone to a
   * seat that has none is not a `replaceTrack`: mesh needs an `addTrack` and
   * a fresh offer to every peer, and the SFU needs a publish. The join path
   * already does both, correctly, on both transports, and has done since
   * before any of this existed. Rebuilding that here as a third negotiation
   * path is how the mesh and the SFU drift apart. The cost is about a second
   * of reconnect at the moment somebody pressed a button asking to speak,
   * which is a moment they already expect to take a beat.
   *
   * Three callers, one behaviour: "Falar" on the watch party bar, going on
   * air as an invited guest, and pressing unmute on a seat that never opened
   * a microphone.
   */
  async function retakeSeatWithMicrophone(
    channelId: string,
    options?: VoiceAudioOptions,
  ): Promise<void> {
    audienceSeat = false;
    state.isAudienceSeat = false;
    leaveCall();
    await controller.join(channelId, {
      ...audioOptions,
      ...(options ?? {}),
      inputMode: options?.inputMode ?? state.inputMode,
      // Arriving on the stage unmuted is the point: they pressed a button
      // that asks to speak. Mute-on-join is about a room you walked into,
      // not a stage you asked to be on.
      startMuted: options?.startMuted ?? false,
      audienceOnly: false,
    });
  }

  /**
   * An unmute pressed on a seat that has no microphone: the button, the
   * keyboard shortcut and the desktop menu all end here.
   *
   * Two kinds of seat have none, and they are not the same request.
   *
   * AN AUDIENCE SEAT (watch party viewer, "modo plateia") is listen-only on
   * purpose; the unmute is a request to take the stage and is honoured only
   * when the room lets this person speak. Unchanged.
   *
   * A LISTEN-ONLY JOIN (`micUnavailable`) is a seat whose microphone could not
   * be opened when the person came in: permission refused, no device, another
   * app holding it. Nothing in the room made that choice, so a press on
   * unmute is a person who has since fixed it and wants to be heard. It goes
   * through the same leave-and-rejoin as the card's "Arrumar" button
   * (`retakeSeatWithMicrophone`), so the permission prompt, the device
   * fallbacks, the SFU publish grant and the mesh offers are the join's own,
   * on both transports. If the microphone still will not open, the join says
   * why in the notice (`micErrorMessage`: blocked, missing, unreadable) and
   * the seat lands listen-only again.
   *
   * Only a seat that is already connected: during a join the pipeline is
   * missing because it is still being opened, and a press then must not tear
   * that join down. A seat the room does not let speak keeps its locked
   * button.
   *
   * A share or camera in progress ends with the rejoin, so a seat that is
   * presenting is told how to proceed instead of losing the picture on a
   * single press.
   */
  function askForMissingMicrophone(): void {
    const channelId = state.voiceChannelId;
    if (!channelId) {
      return;
    }
    if (audienceSeat) {
      if (state.canSpeak) {
        void retakeSeatWithMicrophone(channelId);
      }
      return;
    }
    if (!micUnavailable || state.status !== "connected" || !state.canSpeak) {
      return;
    }
    if (state.isSharingScreen || state.isCameraOn) {
      state.notice = translateMessage("voice.notice.micRetryEndsShare");
      emit();
      return;
    }
    void retakeSeatWithMicrophone(channelId);
  }

  /**
   * Apply the room's SPEAK rule to this client.
   *
   * `false` mutes, stops any share or camera, and says so once. On the SFU
   * the server has already revoked the publish grant, so this is the UI
   * catching up with a fact; in a mesh room this IS the enforcement, which
   * is documented and accepted (docs/voice-backends.md, "Speak permission").
   * `true` after `false` unlocks the controls and publishes the mic muted,
   * leaving the unmute to the person.
   */
  function applyPublishRules(
    canSpeak: boolean,
    canStream: boolean,
    source: "welcome" | "change",
    speakReason: SpeakReason | null = null,
  ) {
    const wasSpeak = state.canSpeak;
    const wasStream = state.canStream;
    const wasReason = state.speakReason;
    state.canSpeak = canSpeak;
    state.canStream = canStream;
    state.speakReason = canSpeak ? null : speakReason;
    if (!canSpeak) {
      writeMicDeafen(
        micLock(readMicDeafen(), {
          canSpeak: false,
          serverMuted: micLocks().serverMuted,
        }),
      );
      applyMute();
    }
    if (!canStream) {
      if (screenCaptureStream) {
        // The server took the right to present away.
        void stopScreenShareInternal("refused-by-server");
      }
      if (cameraCaptureStream) {
        void stopCameraInternal();
      }
    }
    // Audience mode says what happened on its own line in the call (the
    // `voice-audience` notice and the badge), so the generic SPEAK notices
    // below stay out of its way: one sentence per event, not two.
    const byAudience = speakReason === "audience" || wasReason === "audience";
    if (source === "welcome") {
      if (!canSpeak && speakReason !== "audience") {
        state.notice = translateMessage("voice.notice.speakDenied");
      } else if (!canStream && canSpeak) {
        state.notice = translateMessage("voice.notice.streamDenied");
      }
      return;
    }
    if (wasSpeak && !canSpeak) {
      if (!byAudience) {
        state.notice = translateMessage("voice.notice.speakDenied");
      }
      return;
    }
    if (!wasSpeak && canSpeak) {
      applyMute();
      if (!byAudience) {
        state.notice = translateMessage("voice.notice.speakGranted");
      }
      void publishMicWhenAllowed();
      return;
    }
    if (byAudience) {
      return;
    }
    if (wasStream && !canStream) {
      state.notice = translateMessage("voice.notice.streamDenied");
      return;
    }
    if (!wasStream && canStream) {
      state.notice = translateMessage("voice.notice.streamGranted");
    }
  }

  function publishFlagsFrom(message: {
    canSpeak?: boolean;
    canStream?: boolean;
    self?: { canSpeak?: boolean; canStream?: boolean };
  }): { canSpeak: boolean; canStream: boolean } {
    const canSpeak = message.canSpeak ?? message.self?.canSpeak ?? true;
    const canStream = message.canStream ?? message.self?.canStream ?? canSpeak;
    return { canSpeak, canStream };
  }

  function applyMuteToPipeline() {
    state.isTransmitting = micShouldBeOpen();
    if (!pipeline) {
      return;
    }
    for (const track of pipeline.processedStream.getAudioTracks()) {
      track.enabled = state.isTransmitting;
    }
    const captureLive = captureShouldStayLive();
    for (const track of pipeline.rawStream.getAudioTracks()) {
      track.enabled = captureLive;
    }
  }

  /**
   * LiveKit publication mute is the remote-visible mute: user mute, deafen,
   * or SPEAK revoked. Voice-activity word boundaries only flip
   * `track.enabled` — publishing mute on every syllable fans TrackMuted to
   * the whole room.
   */
  function publicationShouldBeMuted(): boolean {
    if (!state.canSpeak || state.isDeafened || state.isMuted) {
      return true;
    }
    // The mic is already in the share's audio track: publishing it a second
    // time would have every seated listener hear the host twice, out of two
    // jitter buffers, which is flanging. Moderation still reaches the mix
    // (`muteSfuUser` walks `type === AUDIO`). NOT while EFFECTIVELY
    // "separada" (`effectiveVoiceSeparated`, never the raw preference — see
    // its own doc): there the mic is deliberately kept OUT of the mix
    // (`screenMix.setMic(null)`, see `setMicInStream`/`startScreenShare`), so
    // this publication is the only place the ROOM hears the presenter at
    // all (the camera/voice egress has its own, separately-named
    // publication — `syncVoiceTrackPublication` — so the server is never
    // left inferring the mode from this one's mute state).
    if (screenMix && state.isSharingMic && !effectiveVoiceSeparated()) {
      return true;
    }
    if (state.inputMode === "voice-activity") {
      return false;
    }
    return !state.isTransmitting;
  }

  /**
   * Both transports, every time.
   *
   * Disabling the track is what stops mesh peers hearing anything — an
   * `enabled: false` track sends silence over the existing sender, which is why
   * push-to-talk never renegotiates. LiveKit still needs `published.mute()`
   * when the person meant to be muted (or is on push-to-talk between presses).
   */
  let sfuPublicationMuted: boolean | null = null;

  function applyPublicationMute() {
    const next = publicationShouldBeMuted();
    if (!sfu || sfuPublicationMuted === next) {
      return Promise.resolve();
    }
    sfuPublicationMuted = next;
    return sfu.setMuted(next).catch((err) => {
      sfuPublicationMuted = null;
      throw err;
    });
  }

  function applyMute() {
    applyMuteToPipeline();
    applyPublicationMute();
  }

  /**
   * Re-capture the mic on the current settings and swap it into the live call.
   *
   * Shared by the device picker and the processing toggles because they are the
   * same operation: both change what `getUserMedia` must be asked for, and
   * neither is allowed to interrupt the call to do it. The old pipeline is only
   * stopped once the new one exists, so a `getUserMedia` that fails (device
   * unplugged, constraint unsatisfiable) leaves the working mic in place and
   * reports the error rather than dropping the user into silence.
   */
  /**
   * Drop a saved input device that the machine no longer has.
   *
   * Without this the dead id survives in `audioOptions`, so every later join
   * and every processing toggle pays for a `getUserMedia` that is known to
   * fail before falling back. Clearing it in memory also makes the fallback
   * sticky for the rest of the session rather than a per-call accident.
   *
   * NOT persisted: the id also lives in the settings `localStorage` blob, and
   * clearing that needs a callback the hook does not currently receive. The
   * cost of leaving it is one failed probe on the next launch, after which
   * this clears it again. Worth doing properly, not worth blocking this on.
   */
  function forgetInputDevice() {
    audioOptions.inputDeviceId = "";
  }

  /**
   * Identifies one exact fallback: this device preferred, this one answered
   * — both by id, per `activeMicFallback`'s reasoning.
   */
  function micFallbackKey(
    preferredDeviceId: string,
    openedDeviceId: string | null,
  ): string {
    return JSON.stringify([preferredDeviceId, openedDeviceId]);
  }

  /**
   * The saved microphone did not start; a substitute is already open and
   * this says so. Called once a fallback attempt's substitute is live — the
   * call is already on it by the time anyone reads this notice.
   *
   * Silent when this is the exact fallback the person already closed this
   * call: a reconnect recaptures the mic on every resume, and without this
   * check the notice would reopen itself on the next `/ws` blip regardless
   * of the close button.
   */
  function setMicFallbackNotice(
    preferredDeviceId: string,
    openedDeviceId: string | null,
    label: string | null,
  ) {
    activeMicFallback = { preferredDeviceId, openedDeviceId, label };
    state.micFallback =
      dismissedMicFallbackKey === micFallbackKey(preferredDeviceId, openedDeviceId)
        ? null
        : { label };
  }

  /**
   * The call is on the device it actually asked for, whether the saved one
   * came back (`tryRecoverPreferredMic`) or the person picked one by hand
   * (Settings, the call bar): either way there is nothing left to explain.
   */
  function clearMicFallbackNotice() {
    activeMicFallback = null;
    state.micFallback = null;
  }

  /**
   * (Re-)registers the `devicechange` listener behind mic-fallback recovery.
   * Idempotent — a no-op while one is already attached, and a no-op where
   * there is nothing to listen on (a test double for `mediaDevices` with no
   * `addEventListener`, or a production browser without `mediaDevices` at
   * all on an insecure origin) — so it is safe to call from both the
   * constructor, below, and an effect's setup phase.
   *
   * THAT SECOND CALLER IS THE POINT (2026-09-14 fix round, finding #3).
   * React StrictMode replays an effect's cleanup and setup once more on
   * every mount specifically to catch an effect that is not idempotent. An
   * `App`-level cleanup effect that only ever called `dispose()`, with
   * nothing calling this again from the effect's own setup, would survive a
   * normal mount fine and then lose the listener FOR GOOD under
   * StrictMode's replay: mount (nothing registers, the constructor already
   * did) -> forced cleanup (`dispose()` removes it) -> forced re-mount
   * (still nothing registers). Invisible in production, which never replays
   * effects, and everywhere else in dev diagnosed only as "recovery quietly
   * stopped working" with no error to point at. Calling this again from the
   * effect's setup closes exactly that gap.
   */
  function attachDeviceWatcher() {
    if (
      deviceChangeHandler ||
      typeof navigator.mediaDevices?.addEventListener !== "function"
    ) {
      return;
    }
    deviceChangeHandler = () => {
      void tryRecoverPreferredMic();
      void retryLostMic();
    };
    navigator.mediaDevices.addEventListener("devicechange", deviceChangeHandler);
  }

  /**
   * After `createMicPipeline` resolves successfully, decide what
   * `state.micFallback` should say now. Shared by the join path and
   * `swapPipeline` so the two can never drift on what "recovered" means.
   *
   * Compares device ids only, never `onFallback`'s label, and always against
   * the id that was actually being asked for on THIS open — never against
   * `activeMicFallback.preferredDeviceId` on its own, which is a PAST
   * occurrence's preferred device and says nothing about what this attempt
   * wanted. Getting that backwards was a real bug (2026-09-14 fix round,
   * finding #1): a person explicitly picking some OTHER microphone that then
   * itself fell back, landing by coincidence on the OLD preferred device,
   * read as "the preferred device answered" and cleared the notice — as if
   * their new pick had worked, when what actually happened is their new pick
   * failed too.
   *
   * "The id requested for this open" is one of two things:
   *  - `requestedDeviceId` itself, when it is a real (non-empty) ask — a
   *    manual pick in Settings or the call bar, or `tryRecoverPreferredMic`'s
   *    own explicit retry. `fellBack` being false already means the opened
   *    id equals this one, by construction of the ladder, so there is
   *    nothing further to compare.
   *  - `activeMicFallback.preferredDeviceId`, ONLY when `requestedDeviceId`
   *    is EMPTY — nothing specific was asked, which is what a plain
   *    reconnect's recapture does once `forgetInputDevice` has blanked the
   *    saved id, and the standing preferred device is the only thing "the
   *    saved preference" can mean in that case. Landing on the same
   *    substitute again this way must not read as success just because
   *    nothing failed this attempt.
   *
   * An explicit ask that itself falls back is always a fresh occurrence —
   * SET, never cleared — whatever it happens to fall back to.
   */
  function resolveMicFallback(
    requestedDeviceId: string,
    fellBack: boolean,
    fellBackLabel: string | null,
    openedStream: MediaStream,
  ) {
    const openedDeviceId = micDeviceId(openedStream);
    const explicitRequestSucceeded = !fellBack && requestedDeviceId !== "";
    const savedPreferenceRecoveredOnItsOwn =
      requestedDeviceId === "" &&
      activeMicFallback !== null &&
      openedDeviceId !== null &&
      openedDeviceId === activeMicFallback.preferredDeviceId;
    if (explicitRequestSucceeded || savedPreferenceRecoveredOnItsOwn) {
      clearMicFallbackNotice();
    } else if (fellBack) {
      setMicFallbackNotice(requestedDeviceId, openedDeviceId, fellBackLabel);
    }
  }

  /**
   * A device was plugged in, unplugged, or otherwise changed. If that is the
   * exact microphone this call fell back FROM, and it is reachable again,
   * quietly swap back onto it — the fix for the fallback is the fallback no
   * longer being true, not a person having to open Settings for a device
   * that already came back on its own (NVIDIA Broadcast reopened, a USB
   * headset replugged).
   *
   * Scoped tightly on purpose: this never adopts a DIFFERENT microphone that
   * merely appeared, only the one the ladder already knows we wanted and
   * could not have. `swapPipeline` clears the notice itself once the device
   * opens clean (no second fallback), so recovering here is just asking it
   * to try again.
   *
   * A PERSON'S OWN CHOICE ALWAYS WINS, however the two orderings happen:
   *
   *  - A manual pick starts while this attempt is already parked on
   *    `listAudioDevices()`: `setInputDevice` bumps `micRecoveryGeneration`
   *    the instant it is called, before touching anything else, and this
   *    attempt notices the mismatch below and quietly gives up before it
   *    ever calls `swapPipeline` — so it never bumps `joinGeneration` and
   *    can never outrun a pick that started earlier but resolves later.
   *  - This attempt starts (a `devicechange` fires) while a manual pick is
   *    already open, still awaiting its own `getUserMedia`: the generation
   *    token alone would miss this, because it only detects a change made
   *    AFTER this attempt captured it, and the pick's own bump already
   *    happened before that. `manualMicPicksInFlight`, checked both here and
   *    below, is what actually closes it.
   *
   * A manual pick that starts AFTER this attempt has already called
   * `swapPipeline` is caught by that function's own `joinGeneration`, the
   * same way any second attempt supersedes a first — nothing special is
   * needed there.
   */
  async function tryRecoverPreferredMic() {
    const target = activeMicFallback;
    if (
      !target?.preferredDeviceId ||
      !pipeline ||
      state.status === "idle" ||
      manualMicPicksInFlight > 0
    ) {
      return;
    }
    const recoveryGeneration = ++micRecoveryGeneration;
    let inputs: Awaited<ReturnType<typeof listAudioDevices>>["inputs"];
    try {
      ({ inputs } = await listAudioDevices());
    } catch {
      return;
    }
    if (!inputs.some((input) => input.deviceId === target.preferredDeviceId)) {
      return;
    }
    // Nothing raced ahead while enumerating: still the same fallback, still
    // this attempt's turn (a manual pick already parked would have bumped
    // the token; one that started meanwhile is caught by the flight count),
    // still in a call with a pipeline to swap. `swapPipeline` re-checks
    // status and `joinGeneration` itself once called, so this is only about
    // whether there is still a point in calling it.
    const stillCurrent =
      activeMicFallback === target &&
      micRecoveryGeneration === recoveryGeneration &&
      manualMicPicksInFlight === 0 &&
      pipeline !== null;
    if (!stillCurrent) {
      return;
    }
    audioOptions.inputDeviceId = target.preferredDeviceId;
    await swapPipeline("Failed to switch microphone");
  }

  /**
   * Reopen the microphone when the one being published has gone quiet on its
   * own: the capture ended, it sat muted, or the context that clocks the
   * published track stopped running. See `lib/mic-health.ts` for why the
   * published track cannot tell us itself.
   *
   * Only on a connected call, and only for the pipeline still in use: a fault
   * on one that a leave, a device pick or a previous recovery already
   * replaced is history. `swapPipeline` does the rest exactly as it does for a
   * device change, falling back through the same ladder when the device that
   * died is gone, and carrying mute, deafen and push-to-talk onto the new
   * track. Bounded by `micRecoveryBudget` so a device that dies on every open
   * cannot loop.
   *
   * A MUTED capture is the one fault that can be somebody's choice: a headset
   * mute switch, an OS privacy switch or a phone call (iOS) all stop the source
   * delivering and the browser can only say `mute`. So a muted episode gets AT
   * MOST ONE reopen, and a fresh capture that comes back muted too is read as
   * "muted on purpose": no more reopens, no budget spent, a quiet accurate
   * card instead of "could not be reopened", and `mute` is no longer watched
   * until an `unmute` ends the episode.
   */
  function watchCurrentMic(watched: MicPipeline) {
    // A different capture than the one the card was about (a device picked by
    // hand, a rejoin): whatever it said is history.
    if (micMutedOnPurposePipeline !== null && micMutedOnPurposePipeline !== watched) {
      micMutedOnPurposePipeline = null;
      if (state.micNotice === "muted-by-system") {
        state.micNotice = null;
      }
    }
    if (micLostPipeline !== null && micLostPipeline !== watched) {
      micLostPipeline = null;
      if (state.micNotice === "lost") {
        state.micNotice = null;
      }
    }
    // An UNRELATED capture taking over (a device picked by hand, a rejoin)
    // starts clean: the episode belonged to the one it replaced. A recovery's
    // own replacement keeps it (`recoverMic` hands the timestamp back), so a
    // late mute on that replacement is still recognised.
    if (micWatchedPipeline !== null && micWatchedPipeline !== watched) {
      micMutedEpisodeAt = null;
    }
    micWatchedPipeline = watched;
    if (micMutedSettleTimer !== null && micMutedSettlePipeline !== watched) {
      clearTimeout(micMutedSettleTimer);
      micMutedSettleTimer = null;
      micMutedSettlePipeline = null;
    }
    disposeMicWatch?.();
    disposeMicWatch = watchMicHealth(
      {
        tracks: watched.rawStream.getAudioTracks(),
        context: watched.audioContext,
      },
      (fault) => {
        void recoverMic(watched, fault);
      },
      { watchMute: micMutedOnPurposePipeline !== watched },
    );
    disposeMicUnmuteWatch?.();
    const tracks = watched.rawStream.getAudioTracks();
    const onUnmute = () => endMutedEpisode(watched);
    for (const track of tracks) {
      track.addEventListener?.("unmute", onUnmute);
    }
    disposeMicUnmuteWatch = () => {
      for (const track of tracks) {
        track.removeEventListener?.("unmute", onUnmute);
      }
    };
  }

  /**
   * Ends a muted episode once `installed` has stayed un-muted for
   * `MIC_MUTED_SETTLE_MS`. A `mute` inside the window finds the marker still
   * set and goes straight to "muted on purpose", with no further reopen.
   * Cancelled by leaving and by any other pipeline taking over.
   */
  function settleMutedEpisode(installed: MicPipeline) {
    if (micMutedEpisodeAt === null) {
      return;
    }
    if (micMutedSettleTimer !== null) {
      clearTimeout(micMutedSettleTimer);
    }
    micMutedSettlePipeline = installed;
    micMutedSettleTimer = setTimeout(() => {
      micMutedSettleTimer = null;
      micMutedSettlePipeline = null;
      if (pipeline === installed && !micCaptureMuted(installed)) {
        micMutedEpisodeAt = null;
      }
    }, MIC_MUTED_SETTLE_MS);
  }

  function micCaptureMuted(p: MicPipeline): boolean {
    return p.rawStream.getAudioTracks().some((track) => track.muted === true);
  }

  /** An `unmute` ends the episode: the next mute is a new one, watched afresh. */
  function endMutedEpisode(watched: MicPipeline) {
    if (pipeline !== watched) {
      return;
    }
    const wasOnPurpose = micMutedOnPurposePipeline === watched;
    micMutedOnPurposePipeline = null;
    micMutedEpisodeAt = null;
    // Samples are flowing again, so whatever the card said (muted, or a
    // "lost" raised by a capture that has since come back) is no longer true.
    if (state.micNotice !== null && state.micNotice !== undefined) {
      state.micNotice = null;
      micLostPipeline = null;
      emit();
    }
    if (wasOnPurpose) {
      watchCurrentMic(watched);
    }
  }

  /** The reopened capture is muted too: somebody muted it on purpose. */
  function concludeMutedOnPurpose(watched: MicPipeline) {
    micMutedOnPurposePipeline = watched;
    reportFaroEvent("voice.micRecovery", {
      fault: "capture-muted",
      transport: state.usingSfu ? "livekit" : "mesh",
      outcome: "muted-on-purpose",
    });
    state.micNotice = "muted-by-system";
    // Re-armed without the mute rule: the context and `ended` still count.
    watchCurrentMic(watched);
    emit();
  }

  async function recoverMic(
    watched: MicPipeline,
    fault: MicFault,
    attempt = 0,
  ) {
    if (pipeline !== watched || state.status === "idle") {
      return;
    }
    if (state.status !== "connected") {
      // Joining or resuming (the socket dropped, the seat is being retaken).
      // The watcher fires ONCE, so a fault dropped here would leave a dead
      // microphone with nobody left to notice it. Ask again shortly; this
      // ends on its own the moment the pipeline is replaced or the call is.
      scheduleMicRecovery(watched, fault, attempt, MIC_RECOVERY_WAIT_MS);
      return;
    }
    if (fault === "capture-muted") {
      const now = Date.now();
      if (
        micMutedOnPurposePipeline === watched ||
        (micMutedEpisodeAt !== null && now - micMutedEpisodeAt < MIC_MUTED_EPISODE_MS)
      ) {
        // The one reopen of this episode already happened and the source is
        // muted again: that is a choice, not a fault.
        concludeMutedOnPurpose(watched);
        return;
      }
      micMutedEpisodeAt = now;
    }
    const allowed = micRecoveryBudget.take(Date.now());
    reportFaroEvent("voice.micRecovery", {
      fault,
      transport: state.usingSfu ? "livekit" : "mesh",
      outcome: allowed ? (attempt === 0 ? "reopen" : "retry") : "budget-exhausted",
    });
    if (!allowed) {
      // A muted capture with no reopens left is still not a lost one: it may
      // be a headset switch flipped more than three times in ten minutes.
      if (fault === "capture-muted") {
        concludeMutedOnPurpose(watched);
        return;
      }
      announceMicLost(watched);
      return;
    }
    // Installing the replacement re-arms the watcher, which forgets the
    // episode of whatever it replaces; the recovery's own replacement is the
    // same episode, so the timestamp is handed back below.
    const episodeAt = micMutedEpisodeAt;
    const swap = await swapPipeline("Failed to reopen microphone");
    if (swap.outcome === "superseded") {
      // Left, rejoined or replaced meanwhile: this recovery is history and
      // must not touch what belongs to the call that is there now.
      return;
    }
    if (swap.installed !== null && pipeline === swap.installed) {
      micMutedEpisodeAt = episodeAt;
    }
    if (swap.outcome === "installed") {
      if (pipeline !== swap.installed || (state.status as VoiceStatus) === "idle") {
        return;
      }
      micLostPipeline = null;
      // The episode is not over at install time: a source can report `mute`
      // a few hundred ms AFTER the capture opens, and reading "healthy" now
      // would spend the whole budget on a persistent hardware mute. It ends
      // on a real `unmute`, or once the replacement has stayed un-muted for
      // the settle window (a healthy track never emits `unmute`).
      settleMutedEpisode(swap.installed);
      // Whatever the card said about the old capture is no longer true. A
      // fresh capture that is muted raises its own once its grace is over.
      if (state.micNotice !== null) {
        state.micNotice = null;
      }
      if (attempt > 0 && state.error) {
        // The failed attempts before this one left their error up.
        state.error = null;
        state.errorKind = null;
      }
      emit();
      return;
    }
    // The reopen failed. Either the device would not open (another app holds
    // it, it is still gone) and `watched` is still the pipeline in use, or the
    // replacement opened and a later step (putting its track on the senders)
    // failed AFTER it was installed. The old pipeline is stopped for good in
    // that case, so the replacement is the recovery target from here on: it is
    // what `pipeline` is, what the card is about and what a retry must reopen.
    // (Rolling back is not possible: the old capture is already released.)
    const target =
      swap.installed !== null && pipeline === swap.installed ? swap.installed : watched;
    // A reopen that never produced a confirmed capture does not count as the
    // muted episode's one reopen: the next muted fault gets its own.
    if (target === watched) {
      micMutedEpisodeAt = null;
    } else {
      settleMutedEpisode(target);
    }
    // Without confirmation the watcher fired once and is spent; without a
    // retry nothing would ever try again. Not for a muted episode: that
    // gets its one reopen, and a failure of it is reported as it is.
    const delay = fault === "capture-muted" ? undefined : MIC_RECOVERY_RETRY_MS[attempt];
    if (delay !== undefined && pipeline === target) {
      scheduleMicRecovery(target, fault, attempt + 1, delay);
      return;
    }
    announceMicLost(target);
  }

  function scheduleMicRecovery(
    watched: MicPipeline,
    fault: MicFault,
    attempt: number,
    delayMs: number,
  ) {
    if (micRecoveryTimer !== null) {
      clearTimeout(micRecoveryTimer);
    }
    micRecoveryTimer = setTimeout(() => {
      micRecoveryTimer = null;
      void recoverMic(watched, fault, attempt);
    }, delayMs);
  }

  /**
   * The microphone is gone and could not be reopened: say so, once, where the
   * person will see it, because the mute button still reads "unmuted". A card
   * above the call bar (`MicNotice`), not the stage's notice strip: that one
   * is only drawn on an expanded stage, and an audio-only call is collapsed.
   */
  function announceMicLost(watched: MicPipeline) {
    if (pipeline !== watched || state.status === "idle") {
      return;
    }
    micLostPipeline = watched;
    void snapshotAudioInputs().then((key) => {
      // Not for a call that ended, or a pipeline that was replaced, meanwhile.
      if (micLostPipeline === watched) {
        micLostInputsKey = key;
      }
    });
    reportFaroEvent("voice.micRecovery", {
      fault: "none",
      transport: state.usingSfu ? "livekit" : "mesh",
      outcome: "gave-up",
    });
    state.micNotice = "lost";
    emit();
  }

  /** The set of microphones the browser lists, as one comparable string. */
  async function snapshotAudioInputs(): Promise<string | null> {
    try {
      const { inputs } = await listAudioDevices();
      return inputs
        .map((input) => input.deviceId)
        .sort()
        .join("|");
    } catch {
      return null;
    }
  }

  /**
   * A `devicechange` after giving up: one more reopen per REAL change of the
   * list of microphones (the headset plugged back in), never per event. A
   * reopen can itself raise `devicechange` (reported on Firefox) with the list
   * unchanged, which is why the ids are compared. It has a small budget of its
   * own and never touches `micRecoveryBudget`, so it cannot loop past it.
   */
  async function retryLostMic() {
    const lost = micLostPipeline;
    if (!lost || pipeline !== lost || state.status === "idle") {
      return;
    }
    if (state.status !== "connected") {
      // Joining or resuming when the device list moved: do not drop it. Ask
      // again once the call is up (the list is compared then, so an unchanged
      // one still does nothing). Ends with the call or the pipeline.
      if (micDeviceRetryTimer !== null) {
        clearTimeout(micDeviceRetryTimer);
      }
      micDeviceRetryTimer = setTimeout(() => {
        micDeviceRetryTimer = null;
        void retryLostMic();
      }, MIC_RECOVERY_WAIT_MS);
      return;
    }
    const key = await snapshotAudioInputs();
    if (
      key === null ||
      micLostPipeline !== lost ||
      pipeline !== lost ||
      key === micLostInputsKey
    ) {
      return;
    }
    micLostInputsKey = key;
    if (!micDeviceRetryBudget.take(Date.now())) {
      return;
    }
    reportFaroEvent("voice.micRecovery", {
      fault: "device-change",
      transport: state.usingSfu ? "livekit" : "mesh",
      outcome: "retry",
    });
    const swap = await swapPipeline("Failed to reopen microphone");
    if (
      swap.installed === null ||
      pipeline !== swap.installed ||
      (state.status as VoiceStatus) === "idle"
    ) {
      // Superseded, or the device would not open: `lost` is still the pipeline
      // in use and still the target of the next real change.
      return;
    }
    if (swap.outcome === "installed") {
      micLostPipeline = null;
      settleMutedEpisode(swap.installed);
      state.micNotice = null;
      state.error = null;
      state.errorKind = null;
      emit();
      return;
    }
    // Installed, then a later step failed: the replacement is what is running
    // and it is not reaching the call. `lost` is a dead pipeline now, so the
    // card (cleared when the replacement was installed) and the target move
    // to the replacement, or the next change would exit at the stale guard.
    announceMicLost(swap.installed);
  }

  /** Leave or teardown: nothing about this microphone is pending any more. */
  function resetMicRecovery() {
    if (micRecoveryTimer !== null) {
      clearTimeout(micRecoveryTimer);
      micRecoveryTimer = null;
    }
    if (micDeviceRetryTimer !== null) {
      clearTimeout(micDeviceRetryTimer);
      micDeviceRetryTimer = null;
    }
    if (micMutedSettleTimer !== null) {
      clearTimeout(micMutedSettleTimer);
      micMutedSettleTimer = null;
    }
    micMutedSettlePipeline = null;
    micWatchedPipeline = null;
    disposeMicUnmuteWatch?.();
    disposeMicUnmuteWatch = null;
    micLostPipeline = null;
    micLostInputsKey = null;
    micMutedOnPurposePipeline = null;
    micMutedEpisodeAt = null;
    micDeviceRetryBudget.reset();
    micRecoveryBudget.reset();
    state.micNotice = null;
  }

  /**
   * Replace the microphone in place. `installed` is the replacement now in
   * use (also when a later step failed), `failed` is a new one that could not
   * be opened or swapped in, and `superseded` is a swap that was moot or lost
   * its place to a leave, a rejoin or another swap. A caller about to touch
   * recovery state must check the outcome AND that `pipeline` is still the
   * one `installed` names: after a leave and rejoin both look like success.
   */
  async function swapPipeline(failureMessage: string): Promise<SwapResult> {
    if (!pipeline || state.status === "idle") {
      return { outcome: "superseded", installed: null };
    }
    let installed: MicPipeline | null = null;
    // Shares `joinGeneration` with the join path rather than a counter of its
    // own: leaving, a rejoin, or a second device/processing change while an
    // advanced pipeline is still loading its WASM and worklet all bump it
    // already, and re-checking it here is what lets `createMicPipeline` bail
    // out of a setup nobody is waiting on any more instead of opening (or
    // keeping open) a microphone that outlives the call.
    const generation = ++joinGeneration;
    // Whatever was asked for this attempt — a device the person just picked,
    // or the one already saved. Captured before the call, because a missing
    // device fallback forgets `audioOptions.inputDeviceId` (`forgetInputDevice`)
    // before this attempt is even done.
    const requestedDeviceId = audioOptions.inputDeviceId;
    let fellBack = false;
    let fellBackLabel: string | null = null;
    try {
      const next = await createMicPipeline(
        audioOptions.inputDeviceId || undefined,
        audioOptions.inputVolume,
        audioOptions.processing,
        forgetInputDevice,
        (label) => {
          // Guarded the same as the WASM-fallback notice just below: this
          // fires after an await (the device retry ladder), so a superseded
          // swap must not overwrite whatever notice the operation that
          // replaced it is showing.
          if (generation !== joinGeneration) {
            return;
          }
          fellBack = true;
          fellBackLabel = label;
        },
        () => generation !== joinGeneration,
        () => {
          // `createMicPipeline` can reach this after `loadRnnoiseBinary()`
          // rejects, which is on the far side of an await: a swap this
          // generation no longer owns must not stamp a fallback notice over
          // whatever the swap that superseded it is showing.
          if (generation !== joinGeneration) {
            return;
          }
          state.notice = translateMessage(
            "voice.notice.noiseSuppressionUnsupported",
          );
        },
      );
      if (generation !== joinGeneration) {
        // Superseded while the new mic was being set up (left, rejoined, or
        // another swap started): nothing left to swap it into.
        stopMicPipeline(next);
        return { outcome: "superseded", installed: null };
      }
      resolveMicFallback(requestedDeviceId, fellBack, fellBackLabel, next.rawStream);
      stopMicPipeline(pipeline);
      pipeline = next;
      installed = next;
      watchCurrentMic(next);
      // Carries mute, deafen and the push-to-talk gate onto the new track: a
      // swap must never be a way to end up transmitting when you were not.
      applyMuteToPipeline();

      if (manager) {
        await manager.replaceLocalTrack(pipeline.processedStream);
      }
      if (sfu) {
        await sfu.replaceTrack(pipeline.processedStream);
        sfuPublicationMuted = null;
        await applyPublicationMute();
      }
      // The stream mix follows the room, not the other way round: only once
      // the room is on the new microphone does the audience get it too, so
      // a failed replacement never leaves the two on different devices.
      // `micForScreenMix` returns null while effectively "separada": the
      // mix's mic branch stays disconnected there on purpose, and
      // `sfu.replaceTrack` above already carried the new device onto the
      // ordinary publication the room hears. The `voice-track` publication is
      // a SEPARATE one (`syncVoiceTrackPublication`) and does not follow
      // `replaceTrack` — it has to be told about the new device itself, or it
      // keeps sending the old one to the camera/voice egress.
      if (screenMix && state.isSharingMic) {
        screenMix.setMic(micForScreenMix());
        void syncVoiceTrackPublication();
      }
      emit();
      return { outcome: "installed", installed: next };
    } catch (err) {
      if (err instanceof MicSetupCancelledError || generation !== joinGeneration) {
        return { outcome: "superseded", installed };
      }
      state.error = err instanceof Error ? err.message : failureMessage;
      state.errorKind = null;
      if (screenMix && state.isSharingMic && pipeline) {
        screenMix.setMic(micForScreenMix());
      }
      emit();
      return { outcome: "failed", installed };
    }
  }

  /**
   * THE AUDIO SELF-REPAIR (`lib/audio-health.ts`, `lib/audio-health-monitor.ts`).
   *
   * `watchCurrentMic` above catches the faults a browser announces. This
   * catches the ones it does not: a voice the local meter hears and the room
   * never gets, a voice the SFU says is talking that never arrives here, an
   * element the browser will not play, an output device that went away. It
   * rides the one shared stats poll (`subscribeVoiceStats`), which the call
   * rating already keeps running for the length of every call, so it adds no
   * scan of its own; the only new clock is a quarter-second read of the local
   * meter. Everything is behind `voice_audio_self_heal`, read every tick, so
   * turning it off from the dashboard stops it mid-call.
   */
  /** The listen-only fallback took the call: opening a microphone failed. */
  let micUnavailable = false;
  /** Which call the monitor's tally belongs to (a new peer id is a new call). */
  let audioHealthPeerId: string | null = null;
  /**
   * The card's own rejoin (`rejoinWithMic`) is the same call to the person
   * and to the tally: the tap has to be counted against the episode it
   * repaired, not lost with a tally reset.
   */
  let audioHealthCarryOverUntil = 0;
  let audioHealthUnsubscribe: (() => void) | null = null;
  let audioHealthLevelTimer: ReturnType<typeof setInterval> | null = null;

  function audioHealthView(): AudioHealthView {
    const micTrack = pipeline?.processedStream.getAudioTracks()[0] ?? null;
    const channelId = state.voiceChannelId;
    const roster = new Map(
      (channelId ? (state.occupancy[channelId] ?? []) : []).map((p) => [p.peerId, p]),
    );
    // The microphone rides in the share's mix and its own publication is
    // muted on purpose (`publicationShouldBeMuted`): nothing to judge.
    const mixing = Boolean(screenMix && state.isSharingMic);
    const expectSending =
      pipeline !== null &&
      state.isTransmitting &&
      state.canSpeak &&
      !state.isMuted &&
      !state.isDeafened &&
      !mixing &&
      (!state.usingSfu || !publicationShouldBeMuted());
    return {
      connected: state.status === "connected",
      usingSfu: state.usingSfu,
      expectSending,
      micTrack: micTrack ? { id: micTrack.id, readyState: micTrack.readyState } : null,
      micUnavailable: micUnavailable && pipeline === null && !audienceSeat && state.canSpeak,
      sharingScreen: state.isSharingScreen,
      sfuMissingPublication: Boolean(
        sfu &&
          state.usingSfu &&
          pipeline &&
          state.canSpeak &&
          sfu.isConnected() &&
          sfu.hasMicPublication?.() === false,
      ),
      deafened: state.isDeafened,
      peers: state.remotePeers.map((peer) => {
        const participant = roster.get(peer.peerId);
        const key = peer.userId ?? peer.peerId;
        return {
          peerId: peer.peerId,
          connected: peer.connectionState === "connected",
          expectAudio:
            !state.isDeafened &&
            participant !== undefined &&
            !participant.muted &&
            participant.canSpeak !== false &&
            !state.serverMutedPeerIds.includes(peer.peerId) &&
            !state.speakLockedPeerIds.includes(peer.peerId) &&
            (state.peerVolumes[key] ?? 1) > 0,
          micTrackId: peer.stream?.getAudioTracks()[0]?.id ?? null,
        };
      }),
    };
  }

  const audioHealth = createAudioHealthMonitor({
    view: audioHealthView,
    actions: {
      async reattachMic() {
        if (!pipeline) {
          return;
        }
        if (manager) {
          await manager.replaceLocalTrack(pipeline.processedStream);
        }
        if (sfu) {
          await sfu.replaceTrack(pipeline.processedStream);
          sfuPublicationMuted = null;
          await applyPublicationMute();
        }
      },
      async reopenMic() {
        await swapPipeline("Failed to reopen microphone");
      },
      async publishMic() {
        await publishMicWhenAllowed();
      },
      async rejoinWithMic() {
        const channelId = state.voiceChannelId;
        if (!channelId || state.status !== "connected") {
          return;
        }
        // Bounded: a rejoin that never lands must not glue the next,
        // unrelated call onto this one's tally.
        audioHealthCarryOverUntil = Date.now() + 30_000;
        await retakeSeatWithMicrophone(channelId);
      },
      async restartInbound(peerId: string) {
        if (state.usingSfu) {
          await sfu?.resubscribeVoice?.(peerId);
        } else {
          await manager?.retryPeer(peerId);
        }
      },
      replayPlayback: replayAllPlayback,
      stuckPlayback: stuckPlaybackCount,
      takeOutputMissing: takeOutputMissingEvents,
    },
    onPrompt(prompt) {
      if (state.audioHealthPrompt !== prompt) {
        state.audioHealthPrompt = prompt;
        emit();
      }
    },
    report(event) {
      reportFaroEvent("voice.audioHealth", {
        kind: event.kind,
        outcome: event.outcome,
        transport: event.transport,
        ...(event.reason ? { reason: event.reason } : {}),
      });
    },
  });
  // The rating reads the tally of the call that just ended.
  registerAudioHealthSummary(() => audioHealth.summary());

  function startAudioHealth() {
    if (audioHealthUnsubscribe || state.status !== "connected") {
      return;
    }
    if (state.peerId !== audioHealthPeerId) {
      if (Date.now() > audioHealthCarryOverUntil) {
        audioHealth.reset();
      }
      audioHealthCarryOverUntil = 0;
      audioHealthPeerId = state.peerId;
    }
    audioHealthUnsubscribe = subscribeVoiceStats((snapshot) => {
      if (!audioSelfHealEnabled()) {
        audioHealth.hidePrompt();
        return;
      }
      void audioHealth.sample(snapshot.audio);
    });
    const timer = setInterval(() => {
      if (
        !pipeline ||
        !state.isTransmitting ||
        !audioSelfHealEnabled() ||
        typeof pipeline.analyser.getByteFrequencyData !== "function"
      ) {
        return;
      }
      if (readAnalyserLevel(pipeline.analyser) >= SPEAKING_THRESHOLD) {
        audioHealth.noteLocalSpeaking();
      }
    }, AUDIO_HEALTH_LEVEL_POLL_MS);
    if (typeof timer === "object" && timer !== null && "unref" in timer) {
      (timer as { unref: () => void }).unref();
    }
    audioHealthLevelTimer = timer;
  }

  function stopAudioHealth() {
    audioHealthUnsubscribe?.();
    audioHealthUnsubscribe = null;
    if (audioHealthLevelTimer) {
      clearInterval(audioHealthLevelTimer);
      audioHealthLevelTimer = null;
    }
    audioHealth.pause();
  }

  function disposeRemoteAnalysers() {
    for (const entry of remoteAnalysers.values()) {
      entry.dispose();
    }
    remoteAnalysers.clear();
  }

  function syncRemoteAnalysers(peers: RemotePeer[]) {
    const live = new Set(peers.map((p) => p.peerId));
    for (const [peerId, entry] of remoteAnalysers) {
      if (!live.has(peerId)) {
        entry.dispose();
        remoteAnalysers.delete(peerId);
      }
    }
    for (const peer of peers) {
      if (!peer.stream) {
        continue;
      }
      const existing = remoteAnalysers.get(peer.peerId);
      if (existing) {
        // Same peer, different stream: the voice moved (a promotion handing
        // this peer from the mesh to the SFU, or a resubscribe). A meter left
        // on the old stream reads a dead track and the speaking ring never
        // lights for them again.
        if (!existing.stream || existing.stream === peer.stream) {
          continue;
        }
        existing.dispose();
        remoteAnalysers.delete(peer.peerId);
      }
      const created = createStreamAnalyser(peer.stream);
      if (created) {
        remoteAnalysers.set(peer.peerId, {
          analyser: created.analyser,
          dispose: created.dispose,
          stream: peer.stream,
        });
      }
    }
  }

  function stopVoiceActivityPoll() {
    if (voiceActivityPollId) {
      clearInterval(voiceActivityPollId);
      voiceActivityPollId = 0;
    }
  }

  function startVoiceActivityPoll() {
    stopVoiceActivityPoll();
    const id = setInterval(syncVoiceActivityGate, VOICE_ACTIVITY_POLL_MS);
    // Node test runners treat a live interval as an open handle. The browser
    // returns a number, which has no unref; a Timeout does.
    if (typeof id === "object" && id !== null && "unref" in id) {
      (id as { unref: () => void }).unref();
    }
    voiceActivityPollId = id as unknown as number;
  }

  function stopSpeakingLoop() {
    speakingScheduler.cancel();
    gateClock.stop();
    stopAudioHealth();
    stopVoiceActivityPoll();
    speakingTracker.clear();
    voiceActivityTracker.clear();
    voiceActivityOpen = false;
    if (state.speakingPeerIds.length > 0) {
      state.speakingPeerIds = [];
      emitIfChanged();
    }
  }

  function startSpeakingLoop() {
    stopSpeakingLoop();
    startVoiceActivityPoll();
    startAudioHealth();
    gateClock.start();
    const tick = () => {
      gateClock.sync();
      const next: string[] = [];
      // How often the ring's analysers are read from here on: null is the
      // per-frame loop they were tuned for, a number is the calm timer, and
      // their smoothing follows it so the ring rises as fast as it did.
      const pollMs = speakingScheduler.intervalMs();
      // The interval keeps the gate alive on a hidden tab. This rAF path is
      // the low-latency one while the tab is visible; on the calm timer the
      // gate has its own clock (`gateClock`) and is not read from here.
      if (pollMs === null) {
        syncVoiceActivityGate();
      }
      // `isTransmitting`, not `!isMuted`: in push-to-talk between presses the
      // mic is live and the analyser still reads a level, but nobody can hear
      // it. Lighting the speaking ring then would be the panel claiming you are
      // being heard when you are not.
      if (pipeline && state.peerId && state.isTransmitting) {
        const level = readAnalyserLevel(pipeline.analyser);
        if (speakingTracker.update(state.peerId, level, true)) {
          next.push(state.peerId);
        }
      } else if (state.peerId) {
        speakingTracker.update(state.peerId, 0, false);
      }

      for (const [peerId, entry] of remoteAnalysers) {
        tuneAnalyserForPoll(entry.analyser, pollMs);
        const level = readAnalyserLevel(entry.analyser);
        // A server-muted peer's audio may still be arriving (on a mesh it
        // always is), and the analyser still reads a level. Nobody hears it,
        // so nothing may light up: a speaking ring on a person the room
        // muted would be the panel contradicting the moderator.
        if (
          state.serverMutedPeerIds.includes(peerId) ||
          state.speakLockedPeerIds.includes(peerId)
        ) {
          speakingTracker.update(peerId, 0, false);
          continue;
        }
        if (speakingTracker.update(peerId, level, true)) {
          next.push(peerId);
        }
      }

      next.sort();
      if (!sameSpeaking(state.speakingPeerIds, next)) {
        state.speakingPeerIds = next;
        emitIfChanged();
      }
      speakingScheduler.next(tick);
    };
    speakingScheduler.next(tick);
  }

  function toIdentity(participant: VoiceParticipant) {
    return {
      userId: participant.userId,
      displayName: participant.displayName,
      avatarUrl: participant.avatarUrl,
    };
  }

  /**
   * Take the room's server mutes from a full roster (`welcome`, `voice-roster`
   * for our channel). Everyone else lands in `serverMutedPeerIds`; our own
   * entry updates `self.serverMuted` and pins our mic.
   */
  function applyServerMutes(participants: VoiceParticipant[]) {
    const next = participants
      .filter((p) => p.serverMuted && p.peerId !== state.peerId)
      .map((p) => p.peerId)
      .sort();
    if (!sameSpeaking(state.serverMutedPeerIds, next)) {
      state.serverMutedPeerIds = next;
    }
    const locked = participants
      .filter((p) => p.canSpeak === false && p.peerId !== state.peerId)
      .map((p) => p.peerId)
      .sort();
    if (!sameSpeaking(state.speakLockedPeerIds, locked)) {
      state.speakLockedPeerIds = locked;
    }
    const me = participants.find((p) => p.peerId === state.peerId);
    if (me) {
      applySelfServerMute(me.serverMuted);
      applySelfHand(me.handRaisedAt ?? null);
    }
  }

  /**
   * How long a raise or a lower we sent stays believed while the rosters
   * disagree with it.
   *
   * A roster is built from what the server held when it was built, so the one
   * that crosses our own frame on the wire still describes the old hand.
   * Adopting it would snap the button back for a beat and then forward again,
   * which reads as a bug. Believing it forever would be worse: a frame the
   * limiter dropped would leave a hand up on our screen that is up nowhere
   * else. So we hold our belief for a couple of seconds and then let the room
   * win, which is the only side that can be right about a queue.
   */
  const HAND_ECHO_MS = 3_000;
  /**
   * Our last unacknowledged raise/lower. `seen` is the latest roster value
   * that arrived while we were waiting — including a moderator's null —
   * so a mismatch is retained rather than discarded. `previous` is what to
   * revert to if the echo never comes (the frame was dropped).
   */
  let pendingHand: {
    raised: boolean;
    at: number;
    previous: number | null;
    seen: number | null | undefined;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

  /**
   * Our own hand as the ROOM last said it (the raw roster value, never the
   * optimistic one). The stored occupancy carries our hand overlaid with what
   * we believe (`overlayLocalSelfVoice`), and a roster delta is merged onto
   * that stored copy, so without this a delta about somebody else would hand
   * our own stale belief back to `applySelfHand` as if the room had said it:
   * a moderator lowers your hand, then lowers another (or anything else moves)
   * and your hand comes back up on your screen, up nowhere else. Undefined
   * until a roster has described us in this call.
   */
  let serverSelfHand: number | null | undefined;

  function discardPendingHand() {
    if (!pendingHand) {
      return;
    }
    clearTimeout(pendingHand.timer);
    pendingHand = null;
  }

  function reconcilePendingHand(
    pending: NonNullable<typeof pendingHand>,
  ) {
    if (pendingHand !== pending) {
      return;
    }
    pendingHand = null;
    // A roster we held back (moderator lower, or a late echo of the old
    // state) wins once the window closes. No roster at all means the
    // frame never landed: revert so a quiet room cannot leave the button
    // pressed forever.
    state.handRaisedAt =
      pending.seen !== undefined ? pending.seen : pending.previous;
    emit();
  }

  /**
   * Take our own hand from a roster (`welcome`, `voice-roster`,
   * `peer-updated` about us).
   *
   * This is also the whole of how a MODERATOR lowering our hand reaches us:
   * there is no notice frame for it, because the roster is already the thing
   * everybody in the room is reading, and one of them is us.
   */
  function applySelfHand(serverValue: number | null) {
    serverSelfHand = serverValue;
    if (pendingHand) {
      pendingHand.seen = serverValue;
      const agrees = (serverValue !== null) === pendingHand.raised;
      if (!agrees && Date.now() - pendingHand.at < HAND_ECHO_MS) {
        return;
      }
      discardPendingHand();
    }
    state.handRaisedAt = serverValue;
  }

  /**
   * Hand the music store a way to write for this seat. Re-registered on
   * every welcome, since a resume or a transport change mints a new peer id
   * and the id is the tie-break in the queue's ordering.
   */
  function registerMusicSession(
    peerId: string,
    channelId: string,
    self: VoiceParticipant,
  ) {
    setMusicSession({
      channelId,
      peerId,
      userId: self.userId,
      displayName: self.displayName,
      send: (music) => transport.sendVoice({ type: "set-music", state: music }),
      sendListening: (listening) =>
        transport.sendVoice({ type: "set-music-listening", listening }),
      canManage: () => state.canManageMusic,
    });
  }

  let unregisterSoundboard: (() => void) | null = null;
  function bindSoundboardSender() {
    unregisterSoundboard?.();
    unregisterSoundboard = registerSoundboardSender((soundId) => {
      if (
        !state.voiceChannelId ||
        state.status === "idle" ||
        !state.canUseSoundboard ||
        !state.canSpeak ||
        state.isDeafened ||
        state.self?.serverMuted === true
      ) {
        return false;
      }
      transport.sendVoice({
        type: "soundboard-play",
        channelId: state.voiceChannelId,
        soundId,
      });
      return true;
    });
  }

  /** Declare our own hand, and believe it until the room says otherwise. */
  function sendRaisedHand(raised: boolean) {
    const previous = state.handRaisedAt;
    discardPendingHand();
    const pending: NonNullable<typeof pendingHand> = {
      raised,
      at: Date.now(),
      previous,
      seen: undefined,
      timer: undefined as unknown as ReturnType<typeof setTimeout>,
    };
    pending.timer = setTimeout(() => {
      reconcilePendingHand(pending);
    }, HAND_ECHO_MS);
    pendingHand = pending;
    state.handRaisedAt = raised ? Date.now() : null;
    transport.sendVoice({ type: "set-raised-hand", raised });
  }

  /** One peer's flag changed (`peer-joined`, `peer-updated`). */
  function applyPeerServerMute(peer: VoiceParticipant) {
    if (peer.peerId === state.peerId) {
      applySelfServerMute(peer.serverMuted);
      applySelfHand(peer.handRaisedAt ?? null);
      return;
    }
    const listed = state.serverMutedPeerIds.includes(peer.peerId);
    if (peer.serverMuted && !listed) {
      state.serverMutedPeerIds = [...state.serverMutedPeerIds, peer.peerId].sort();
    } else if (!peer.serverMuted && listed) {
      state.serverMutedPeerIds = state.serverMutedPeerIds.filter(
        (id) => id !== peer.peerId,
      );
    }
    const locked = state.speakLockedPeerIds.includes(peer.peerId);
    if (peer.canSpeak === false && !locked) {
      state.speakLockedPeerIds = [...state.speakLockedPeerIds, peer.peerId].sort();
    } else if (peer.canSpeak !== false && locked) {
      state.speakLockedPeerIds = state.speakLockedPeerIds.filter(
        (id) => id !== peer.peerId,
      );
    }
  }

  /**
   * A moderator muted (or unmuted) US.
   *
   * Muting pins `isMuted` and stops the track: the server keeps our roster
   * entry muted and refuses our unmute anyway, and every receiver plays us at
   * zero, so publishing would only spend upload on audio nobody hears. The
   * mute button becomes inert (see `setMuted` / `toggleMute`) until the flag
   * clears. Clearing does not unmute: the mic stays off until the person
   * turns it back on, exactly as after any self-mute.
   */
  function applySelfServerMute(serverMuted: boolean) {
    if (!state.self) {
      return;
    }
    if (state.self.serverMuted !== serverMuted) {
      state.self = { ...state.self, serverMuted };
    }
    // Not gated on the flag having changed: `welcome` and `peer-updated`
    // assign `self` wholesale before this runs, so the flag may already
    // read true while the mic is still open.
    if (serverMuted) {
      const wasMuted = state.isMuted;
      writeMicDeafen(
        micLock(readMicDeafen(), { canSpeak: state.canSpeak, serverMuted: true }),
      );
      if (!wasMuted) {
        applyMute();
      }
    }
  }

  async function teardownSfu() {
    const session = sfu;
    sfu = null;
    // Any connect still in flight belongs to the session being torn down.
    sfuAttempt += 1;
    sfuRemotePeers = [];
    sfuPublicationMuted = null;
    state.usingSfu = false;
    // The publish watchdog is meaningless without a session; stop it (and clear
    // any recovering flag) before `usingSfu` goes false so a stray tick cannot
    // read a half-torn-down session. A rebuild starts it again once media is up.
    ensureScreenPublishWatchdog();
    identities.clear();
    if (stageMix) {
      stageMix.close();
      stageMix = null;
      stageMixGuestIds.clear();
    }
    if (session) {
      try {
        await session.disconnect();
      } catch {
        // already gone
      }
    }
  }

  /**
   * CONVIDADOS (`docs/plans/WATCH_PARTY_GUESTS.md` §5.2): the presenter's
   * browser is the mixer. `stageMix` exists only while this browser is
   * presenting a watch party whose `guests` is not `off`; `stageMixGuestIds`
   * is which peer ids it currently holds an input for, so a peer that drops
   * out of `watchPartyOnAirUserIds` gets its branch removed rather than
   * silently orphaned. See `syncVoiceTrackPublication`, which this rides on:
   * a party with guests forces "separada" the same way the standing
   * preference does, and publishes this mix instead of the plain
   * `voice-track` copy of the mic.
   */
  let stageMix: StageMix | null = null;
  const stageMixGuestIds = new Set<string>();
  let watchPartyGuestsMode: WatchPartyGuestsMode = "off";
  let watchPartyOnAirUserIds: readonly string[] = [];
  /**
   * Which named publication is actually up on the SFU right now, so
   * `syncVoiceTrackPublication` republishes `stage-mix` only when the SHAPE
   * changes (nothing published, `voice-track`, or `stage-mix`) rather than
   * every time `setWatchPartyGuests` runs — a guest joining or leaving air
   * changes the mix's CONTENT, not which track object is publishing it, and
   * `StageMix.stream`'s underlying `MediaStreamTrack` never changes once
   * created. Re-publishing it anyway is a needless SFU round trip and a
   * moment of dead air on every guest's audio.
   */
  let publishedVoiceShape: "none" | "voice-track" | "stage-mix" = "none";

  /**
   * Feed the mix from the current roster. Cheap and safe to call whenever
   * either input might have changed — a guest joining or leaving air, or the
   * SFU reporting a new set of remote peers — because `StageMix.setGuestTrack`
   * is a no-op for a branch that already has the stream it is being handed.
   */
  function syncStageMixGuestBranches() {
    if (!stageMix) {
      return;
    }
    const ownUserId = state.self?.userId ?? "";
    const wanted = new Set(
      stageMixInputUserIds({
        guestsMode: watchPartyGuestsMode,
        onAirUserIds: watchPartyOnAirUserIds,
        ownUserId,
      }).filter((id) => id !== ownUserId),
    );
    for (const id of stageMixGuestIds) {
      if (!wanted.has(id)) {
        stageMix.setGuestTrack(id, null);
        stageMixGuestIds.delete(id);
      }
    }
    for (const id of wanted) {
      const peer = state.remotePeers.find((p) => p.userId === id);
      if (peer?.stream) {
        stageMix.setGuestTrack(id, peer.stream);
        stageMixGuestIds.add(id);
      }
    }
  }

  /**
   * Told by whoever owns the party frame (`App.tsx`) whenever `guests` or
   * `guests.onAir` changes. Not a subscription of its own — this hook has no
   * idea a watch party exists beyond `screenCaptureIsWatchParty` — so the
   * caller is the one source of truth for both inputs.
   */
  function setWatchPartyGuests(
    mode: WatchPartyGuestsMode,
    onAirUserIds: readonly string[],
  ) {
    const modeChanged = mode !== watchPartyGuestsMode;
    watchPartyGuestsMode = mode;
    watchPartyOnAirUserIds = onAirUserIds;
    syncStageMixGuestBranches();
    if (modeChanged && screenMix && state.isSharingMic) {
      // The same reconfiguration `setVoiceTrackMode` runs on a real
      // transition: guests turning on or off changes `effectiveVoiceSeparated()`
      // out from under whatever mix and mute state the film mix was already
      // in, and both have to move in the same tick this does or the mic is
      // briefly in the film mix AND on the stage-mix bus at once (or in
      // neither) — the doubling/silence §5.3 warns about.
      screenMix.setMic(micForScreenMix());
      sfuPublicationMuted = null;
      void applyPublicationMute();
    }
    void syncVoiceTrackPublication();
  }

  /** Stops the capture tracks only — no network call, no peer teardown. */
  /** The mic-into-share mix while a watch party share is up. */
  let screenMix: ScreenMix | null = null;
  /** The raw display capture behind `screenMix`, stopped with it. */
  let screenCaptureSource: MediaStream | null = null;
  /** The running share was started for a watch party (`intent.watchParty`). */
  let screenCaptureIsWatchParty = false;
  /** `share_high_motion_guard`'s running loop for this share, null when the flag is off. */
  let shareGuard: ShareGuardHandle | null = null;
  /** The capture rate check the guard ran when this share started, for `pqpShareHealth`. */
  let shareCaptureCheck: Awaited<ReturnType<typeof enforceCaptureFrameRate>> | null =
    null;
  /** The desktop shell was told a share is live (priority boost), and owes the matching false. */
  let shareShellNotified = false;
  /** The dead-picture watch for this share (`share_game_capture_hint`), null otherwise. */
  let sharePictureWatch: SharePictureWatch | null = null;
  /** `Date.now()` when the running share went out, for "ended by itself this soon". */
  let shareStartedAt = 0;
  /**
   * What `share.endedEarly` says about the running share, closed enums only
   * (`lib/share-ended-early.ts`). Set when the share goes out, read once when
   * it ends, null while nothing is shared.
   */
  let shareEarlyRecord: {
    surface: ShareSurface;
    audio: ShareAudio;
    transport: ReturnType<typeof shareTransport>;
  } | null = null;
  /** `share_game_capture_hint` was on for the running share. */
  let shareGameCaptureHintOn = false;
  /**
   * Bumped whenever the call this controller is in ends or changes, so a
   * late answer about a share in an earlier call cannot raise a card in this
   * one (`maybeHintEarlyCaptureEnd`).
   */
  let shareHintCallGeneration = 0;

  /**
   * Put a running share under `share_high_motion_guard` (when the flag is on
   * for it) and make it readable from `pqpShareHealth()` (always).
   *
   * Never for a watch party: the guard is off for `intent.watchParty`, for a
   * stream the caller opened for one (`intent.stream`), and it gives the
   * share back the moment a party starts transcoding from it
   * (`transport.blocked`). A watch party's ingest has its own pin and its own
   * measured failure modes (`screen-resolution-recovery.ts`), and this
   * guard must not move it.
   */
  function beginShareObservation(
    track: MediaStreamTrack,
    baseFps: 30 | 60,
    guardOn: boolean,
    pictureHintOn = false,
  ) {
    endShareObservation();
    const readReports = async (): Promise<Array<Iterable<unknown>>> => {
      if (sfu && sfu.getScreenSenderReports) {
        return sfu.getScreenSenderReports();
      }
      if (manager && manager.getScreenSenderReports) {
        return manager.getScreenSenderReports();
      }
      return [];
    };
    if (guardOn) {
      shareGuard = startShareGuard({
        track,
        baseFps,
        transport: {
          readReports,
          async applyCeiling(level) {
            if (sfu) {
              await sfu.setScreenGuardCeiling?.(level);
            } else {
              manager?.setScreenGuardCeiling?.(level);
            }
          },
          blocked: () =>
            hlsSourceFor({
              streamTopHeight: state.liveStream?.topHeight,
              streamMode: state.liveStream?.mode,
              isSharingScreen: state.isSharingScreen,
              usingSfu: state.usingSfu,
              uplinkBps: null,
            }) !== null,
        },
      });
      // The desktop shell raises its processes' priority while this is true.
      // Fire and forget: a shell that cannot (older build, not Windows) just
      // answers, and a share never waits on it.
      const desktop = getDesktop();
      if (desktop?.setShareLive) {
        shareShellNotified = true;
        void desktop.setShareLive(true).catch(() => {});
      }
    }
    // `share_game_capture_hint`. A game in exclusive fullscreen can leave the
    // capture black or without frames while every number on the sender looks
    // fine. Watched for the first minute on the Windows desktop app, and only
    // reported once the shell confirms a Direct3D app holds the display.
    // docs/DESKTOP.md §"Sharing a game: Fullscreen vs Fullscreen Windowed".
    if (
      pictureHintOn &&
      shouldWatchSharePicture({
        desktopPlatform: getDesktop()?.platform,
        silenced: isShareGameCaptureHintSilenced(),
      })
    ) {
      sharePictureWatch = startSharePictureWatch({
        track,
        confirm: confirmExclusiveFullscreen,
        onDead: (kind) => {
          console.warn("[pqp] share picture looks dead under exclusive fullscreen", {
            kind,
            surface: track.getSettings?.().displaySurface ?? null,
          });
          state.shareCaptureHint = { kind, at: Date.now() };
          emit();
        },
      });
    }
    const pictureWatch = sharePictureWatch;
    setShareHealthSource({
      transport: sfu ? "sfu" : "mesh",
      guardEnabled: guardOn,
      track: () => screenCaptureStream?.getVideoTracks()[0] ?? null,
      readReports,
      guard: () => shareGuard,
      captureCheck: () => shareCaptureCheck,
      picture: () => pictureWatch?.status() ?? null,
    });
  }

  function endShareObservation() {
    sharePictureWatch?.stop();
    sharePictureWatch = null;
    const guard = shareGuard;
    shareGuard = null;
    shareCaptureCheck = null;
    setShareHealthSource(null);
    if (guard) {
      void guard.stop();
    }
    if (shareShellNotified) {
      shareShellNotified = false;
      void getDesktop()?.setShareLive?.(false).catch(() => {});
    }
  }
  /**
   * Whether THIS deployment can actually carry a "separada" voice
   * (`GET /api/live-hls/config` → `voiceTrack`), cached from the last check.
   *
   * `voiceTrackMode` is a STANDING preference (`lib/voice-track-mode.ts`,
   * `localStorage`) that outlives any one server or share — exactly like
   * `micInStream` does. A Farol review on the first version of this feature
   * caught what that means if nothing re-checks it: a host who picked
   * "separada" once, then shares again on a deployment (or a moment) where
   * the flag is off, would still have the mic pulled OUT of the film's audio
   * with nothing left to carry it — the film loses the voice, the audience
   * hears nothing, and nobody asked for that. So every place that reads the
   * preference reads it through `effectiveVoiceSeparated()`, never
   * `state.voiceTrackMode` directly, and the default here is `false` — the
   * safe side, "junto" — until a check has actually run.
   */
  let voiceTrackAvailable = false;
  /**
   * `setMicInStream`'s own generation counter, the same idiom as
   * `cameraCapGeneration`/`voiceTrackGeneration` above: the function awaits a
   * network round trip (`refreshVoiceTrackAvailable`) BEFORE applying its
   * `on` argument to `state.isSharingMic` and the running mix, and that
   * argument is a closure value captured at call time, not a re-read of
   * `state.micInStream`. Two toggles in flight at once (on, then off, before
   * the first's await resolves) can therefore land out of order and apply
   * the OLDER call's `on` last, leaving the mix and the publication carrying
   * a value the person's own last click already reversed. Bumped at the top
   * of every call; a call whose generation has moved on by the time its
   * await resolves is superseded and applies nothing further, exactly the
   * `cameraCapGeneration` pattern.
   */
  let micInStreamGeneration = 0;
  /**
   * Refresh `voiceTrackAvailable` from the server. Deployment-wide, not
   * per-server, the same scope `publishMicArchiveIfRecording` already checks
   * `micArchive` at — `loadLiveHlsConfig()` with no server id.
   */
  async function refreshVoiceTrackAvailable(): Promise<boolean> {
    try {
      const config = await loadLiveHlsConfig();
      voiceTrackAvailable = config.voiceTrack === true;
    } catch {
      // Could not ask: leave the last known answer in place rather than
      // flipping a live "separada" share back to "junto" over a network
      // hiccup. A fresh join or share always re-checks anyway.
    }
    return voiceTrackAvailable;
  }
  /**
   * The mode actually in force, as opposed to the standing preference. Every
   * decision in this file — what the mix carries, whether the ordinary mic
   * publication is muted, whether the voice-track publication exists — reads
   * THIS, never `state.voiceTrackMode` on its own.
   */
  function effectiveVoiceSeparated(): boolean {
    // CONVIDADOS forces "separada" the moment guests are on, independent of
    // the standing preference: §5.3 requires the stage rung to exist from
    // the first second the party goes live with guests, before the host has
    // touched anything. The plain preference still applies once guests are
    // off again.
    return (
      (state.voiceTrackMode === "separada" && voiceTrackAvailable) ||
      watchPartyGuestsMode !== "off"
    );
  }
  /**
   * What `ScreenMix.setMic`/`createScreenMix` should be handed for the mic
   * branch. `null` in EFFECTIVE "separada": the film's own audio stays
   * mic-free on purpose, and the presenter's ordinary mic publication
   * (unmuted for exactly this reason — see `publicationShouldBeMuted`) plus
   * the `voice-track` publication (see `syncVoiceTrackPublication`) are what
   * the room and the camera/voice egress hear instead. One function so every
   * call site that feeds the mix — the initial share, a late "meu mic vai no
   * stream", a device swap — agrees.
   */
  function micForScreenMix(): MediaStream | null {
    if (effectiveVoiceSeparated() || !pipeline) {
      return null;
    }
    return pipeline.processedStream;
  }
  /**
   * Bumped on every `syncVoiceTrackPublication` call, and serialized on
   * `voiceTrackSyncChain` below it — a state machine, not a fire-and-forget
   * side effect, and a Farol review on the first version of this feature
   * asked for exactly that: an enable racing a disable (a mode flip right
   * after "meu mic vai no stream" turns off, say) must never let the SLOWER
   * of the two land last and leave a publication active — or a room hearing
   * silence — that the presenter's own most recent choice already undid.
   *
   * `voiceTrackSyncChain` makes every call wait for the previous one's own
   * network round trip to finish before starting its; `generation` is what a
   * call queued behind a since-superseded one uses to skip its turn instead
   * of publishing (or unpublishing) a decision nobody wants any more.
   */
  let voiceTrackGeneration = 0;
  let voiceTrackSyncChain: Promise<void> = Promise.resolve();
  /**
   * Publish or withdraw the `voice-track` copy of the mic — the unambiguous
   * signal `reconcileCameraEgress` needs (see `VOICE_TRACK_NAME`'s own doc):
   * the server must never infer "separada" from the deployment flag plus the
   * mere existence of a microphone, because that publication exists whether
   * or not this host chose it, and whether or not it is even muted for the
   * room right now. Safe to call whenever the surrounding state might have
   * changed — mode flips, "meu mic vai no stream" flips, a device swap, the
   * share starting or ending — it is a no-op when nothing needs to move.
   *
   * `set-voice-track-mode` goes to the server in the SAME turn as the
   * publish/unpublish it describes, after the SFU call actually lands: the
   * server's own `presenterWantsSeparatedVoice` is the second signal
   * `reconcileCameraEgress` requires alongside the track itself
   * (`docs/plans/WATCH_PARTY_SEPARATE_TRACKS.md`), so the two must never say
   * different things for longer than one round trip.
   */
  function syncVoiceTrackPublication(): Promise<void> {
    const generation = ++voiceTrackGeneration;
    const next = voiceTrackSyncChain.catch(() => undefined).then(async () => {
      if (generation !== voiceTrackGeneration) {
        // Superseded before its turn came up: a later call already knows
        // better than this one did, and has already queued (or finished)
        // the network calls that reflect it.
        return;
      }
      if (!sfu) {
        return;
      }
      const wantsSeparated =
        screenMix !== null &&
        state.isSharingMic &&
        effectiveVoiceSeparated() &&
        pipeline !== null;
      try {
        if (wantsSeparated && pipeline && watchPartyGuestsMode !== "off") {
          // Guests on: publish the mix (presenter's mic plus every accepted
          // guest's), never the plain `voice-track` copy — the two are
          // mutually exclusive shapes of the same slot (§5.2). The mix
          // persists across calls so a guest joining mid-show is an input
          // added to a bus already running, not a fresh one starting.
          const isNew = !stageMix;
          if (!stageMix) {
            stageMix = createStageMix(pipeline.processedStream);
          } else {
            stageMix.setOwnMic(pipeline.processedStream);
          }
          syncStageMixGuestBranches();
          // Only touch the SFU when the PUBLISHED SHAPE is actually
          // changing: `stageMix.stream`'s track is the same object for the
          // life of this mix, so a guest joining or leaving (which already
          // reached the room through `syncStageMixGuestBranches` above)
          // needs no republish at all.
          if (publishedVoiceShape !== "stage-mix") {
            if (publishedVoiceShape === "voice-track") {
              await sfu.unpublishVoiceTrack();
            }
            await sfu.publishStageMix(stageMix.stream);
            publishedVoiceShape = "stage-mix";
          } else if (isNew) {
            // Should not happen (a fresh mix implies the shape was not
            // already "stage-mix"), but never leave a freshly built mix
            // unpublished if the flag and reality ever disagree.
            await sfu.publishStageMix(stageMix.stream);
          }
        } else if (wantsSeparated && pipeline) {
          // Only ever touches `unpublishStageMix` when this browser had one
          // running: every ordinary "separada" call site (no guests, ever)
          // must reach exactly `publishVoiceTrack` and nothing else, unchanged
          // from before CONVIDADOS existed.
          if (stageMix) {
            stageMix.close();
            stageMix = null;
            stageMixGuestIds.clear();
          }
          if (publishedVoiceShape !== "voice-track") {
            if (publishedVoiceShape === "stage-mix") {
              await sfu.unpublishStageMix();
            }
            await sfu.publishVoiceTrack(pipeline.processedStream);
            publishedVoiceShape = "voice-track";
          }
        } else {
          if (stageMix) {
            stageMix.close();
            stageMix = null;
            stageMixGuestIds.clear();
          }
          if (publishedVoiceShape === "stage-mix") {
            await sfu.unpublishStageMix();
          } else if (publishedVoiceShape === "voice-track") {
            await sfu.unpublishVoiceTrack();
          }
          publishedVoiceShape = "none";
        }
        if (generation === voiceTrackGeneration) {
          transport.sendVoice({
            type: "set-voice-track-mode",
            separated: wantsSeparated,
          });
        }
      } catch (err) {
        console.warn("[watch-party] voice-track sync failed", err);
      }
    });
    voiceTrackSyncChain = next;
    return next;
  }

  /**
   * Hand the SFU session the host's watch-party publish ceiling before a share
   * goes up, or null for an ordinary share. Read from localStorage at share
   * start (`watch-party-stream-quality.ts`): 720 by default, 1080 on opt-in.
   * The session constrains the capture to it from the first frame so the HLS
   * egress, which binds the top published layer at session start, never sees a
   * taller one. Called right before every `sfu.publishScreen`.
   */
  function syncWatchPartyPublishCeiling() {
    sfu?.setScreenHlsPublishHeight(
      screenCaptureIsWatchParty
        ? watchPartyPublishCeilingHeight(
            readWatchPartyStreamQuality(state.self?.userId ?? null),
          )
        : null,
    );
  }

  /**
   * THE HOST'S VOICE AS ITS OWN FILE, when the server says it is recording.
   *
   * A second publication of the SAME processed microphone that is already in
   * the stream mix, tapped post-gain and post-mute-gate, so the recording says
   * exactly what the stream said and the mute button gates both. The HLS
   * audience is unaffected: the transcode is still bound to the share's audio
   * track, which already carries the mixed voice. What this buys is a clip cut
   * later with the film and the voice on separate tracks.
   *
   * GATED ON THE SERVER'S ANSWER, never on a build flag. The bucket, the
   * retention row and the Track Egress are all this deployment's, and a
   * browser that published the track at a deployment which is not recording it
   * would put a second microphone in the room for nothing. `micArchive` is
   * absent on an older server, which reads as off.
   *
   * Fire and forget: it runs after the share is already up and published, and
   * nothing about the party depends on it. A failure is logged and dropped
   * rather than shown, because there is no action the host could take.
   */
  async function publishMicArchiveIfRecording(): Promise<void> {
    const mix = screenMix;
    if (!mix || !sfu || !screenCaptureIsWatchParty) {
      return;
    }
    try {
      const config = await loadLiveHlsConfig();
      // Re-read, never close over: awaiting the config is long enough for the
      // host to have stopped sharing, and publishing a microphone into a share
      // that is over is a track nobody withdraws.
      if (!config.micArchive || screenMix !== mix || !sfu) {
        return;
      }
      const archive = mix.micArchiveStream();
      if (!archive) {
        return;
      }
      await sfu.publishMicArchive(archive);
    } catch (err) {
      console.warn("[watch-party] mic archive not published", err);
    }
  }

  /**
   * `share.endedEarly`: say why a share that lived under ten seconds ended.
   * Nothing for a longer one. Never changes what the share does.
   */
  function recordShareEnded(reason: ShareEndReason) {
    const record = shareEarlyRecord;
    shareEarlyRecord = null;
    if (!record) {
      return;
    }
    reportShareEndedEarly(
      buildShareEndedEarly({
        startedAt: shareStartedAt,
        endedAt: Date.now(),
        reason,
        surface: record.surface,
        audio: record.audio,
        platform: isDesktopApp() ? "desktop" : "web",
        transport: record.transport,
      }),
    );
  }

  /**
   * A capture that never produced a share (the picker failed, the OS refused,
   * no picture came back). It never lived, so it reads as the first bucket.
   * A person closing the picker is not this and reports nothing.
   */
  function recordCaptureFailed(err: unknown, askedForAudio: boolean) {
    const reason = reasonFromCaptureError(err);
    if (reason === null) {
      return;
    }
    const now = Date.now();
    reportShareEndedEarly(
      buildShareEndedEarly({
        startedAt: now,
        endedAt: now,
        reason,
        surface: "unknown",
        audio:
          askedForAudio && !(err instanceof Error && err.name === "NotAllowedError")
            ? "failed"
            : "without",
        platform: isDesktopApp() ? "desktop" : "web",
        transport: shareTransport(state.roomTransport),
      }),
    );
  }

  /** The running share's sound failed; its end, if early, says so. */
  function noteShareAudioFailed() {
    if (shareEarlyRecord) {
      shareEarlyRecord.audio = "failed";
    }
  }

  function releaseScreenCapture(reason: ShareEndReason) {
    if (!screenCaptureStream) {
      return;
    }
    recordShareEnded(reason);
    rememberShareAudioTrack(null);
    // Before the tracks stop: the native capture is found by its track, and
    // stopping it now spares the shell a second of capturing for nobody.
    releaseNativeShareAudioFor([
      ...screenCaptureStream.getTracks(),
      ...(screenCaptureSource?.getTracks() ?? []),
    ]);
    for (const track of screenCaptureStream.getTracks()) {
      track.stop();
    }
    if (screenCaptureSource) {
      for (const track of screenCaptureSource.getTracks()) {
        track.stop();
      }
      screenCaptureSource = null;
    }
    const hadMix = screenMix !== null;
    if (hadMix) {
      // Before the mix is closed: the archive is a track out of its graph, and
      // a publication left up after its source stops is a silent microphone on
      // the roster that nothing ever takes down. The voice-track publication
      // is not tied to the mix's graph at all (it taps `pipeline` directly),
      // but the share ending is exactly the end of its own reason to exist.
      void sfu?.unpublishMicArchive();
      // Through the generation-guarded sync, not a direct call: bumping the
      // generation here is what makes any publish/unpublish still queued
      // BEHIND this one (a mode flip that landed a tick before the share
      // ended, say) skip its own turn instead of resurrecting the
      // publication right after this call withdraws it. `screenMix` is
      // nulled two lines below, synchronously, before this call's queued
      // work ever runs — so by the time it checks, it already reads "no
      // mix" and unpublishes, the same outcome the old direct call gave.
      void syncVoiceTrackPublication();
    }
    screenMix?.close();
    screenMix = null;
    screenCaptureIsWatchParty = false;
    endShareObservation();
    screenCaptureStream = null;
    state.isSharingScreen = false;
    state.isSharingMic = false;
    if (hadMix) {
      // The mic left the share with it: the separate publication comes back
      // now, or the room hears nothing while the pill shows an open mic.
      sfuPublicationMuted = null;
      void applyPublicationMute();
    }
    state.localScreenStream = null;
    state.isSharingScreenAudio = false;
    state.isSharingSystemAudio = false;
    state.isShareCursorVisible = false;
    state.watchPartyShareSilent = false;
    // The capture is gone, so the publish watchdog has nothing to watch: stop
    // it and drop any recovering flag rather than leave a timer firing against
    // a share that ended.
    ensureScreenPublishWatchdog();
  }

  /**
   * The stream id to announce for a capture that carries sound, or null.
   *
   * Receivers on the mesh path need it to tell the presentation's audio from
   * the presenter's microphone (see `voiceParticipantSchema.screenAudioStreamId`),
   * and it is re-sent with every `set-sharing-screen` so a reconnect or a lost
   * audio track cannot leave a stale one on the roster.
   */
  function screenAudioStreamId(): string | null {
    if (!screenCaptureStream) {
      return null;
    }
    return screenCaptureStream.getAudioTracks().length > 0
      ? screenCaptureStream.id
      : null;
  }

  /**
   * Take a fresh reading of this machine's uplink, for the mesh limit.
   *
   * Only on mesh, and only when there is a manager: on the voice server the
   * server reads nothing a client sends about links, and a reading taken there
   * would be a number travelling for no reason. A failed or absent reading
   * keeps the last one rather than clearing it, because "I could not measure
   * just now" is not "my link got smaller".
   */
  async function refreshUplinkMeasurement(): Promise<void> {
    if (state.roomTransport === "livekit") {
      return;
    }
    const measured = await manager?.measureUplinkBps();
    if (measured !== null && measured !== undefined) {
      state.uplinkBps = measured;
      emitIfChanged();
    }
  }

  /** What `meshVideoLimit` needs to know about this room, from the state. */
  function meshRoomLink(): MeshRoomLink {
    return {
      // Ourselves plus everyone the roster holds. `remotePeers` is the mesh's
      // own view and is the number the server counts too.
      roomSize: state.remotePeers.length + 1,
      uplinkBps: state.uplinkBps,
    };
  }

  function meshShareLimit(): number | null {
    return state.roomTransport === "livekit"
      ? SCREEN_SHARE_LIMIT.livekit
      : meshVideoLimit({ kind: "screens", ...meshRoomLink() });
  }

  function meshCameraLimit(): number | null {
    return state.roomTransport === "livekit"
      ? CAMERA_LIMIT.livekit
      : meshVideoLimit({ kind: "cameras", ...meshRoomLink() });
  }

  /** Published capture height, for the HLS ladder to refuse an upscale. */
  function screenSourceHeight(): number | undefined {
    const track = screenCaptureStream?.getVideoTracks()[0];
    try {
      const height = track?.getSettings?.().height;
      return typeof height === "number" && height > 0
        ? Math.round(height)
        : undefined;
    } catch {
      return undefined;
    }
  }

  /** Announce the share (and whether it has sound) to the room. */
  function announceSharing() {
    transport.sendVoice({
      type: "set-sharing-screen",
      sharing: true,
      audioStreamId: screenAudioStreamId(),
      uplinkBps: state.uplinkBps ?? undefined,
      sourceHeight: screenSourceHeight(),
    });
  }

  /**
   * The four facts `screenPublishState` needs, read off the live session.
   * `captureTrackLive` reads the getDisplayMedia track directly: the capture is
   * a browser-level grant that survives a WS drop, so it is alive long after
   * the publication is not.
   */
  function currentScreenPublishState() {
    const captureTrackLive =
      screenCaptureStream?.getVideoTracks()[0]?.readyState === "live";
    return screenPublishState({
      usingSfu: state.usingSfu,
      sharing: screenCaptureStream !== null,
      captureTrackLive,
      publicationLive: sfu?.screenPublishLive() ?? false,
    });
  }

  /**
   * Re-establish our own screen publication after it dropped. Reuses the two
   * proven, serialized ops rather than a new publish path: `unpublishScreen`
   * clears LiveKit-session's stale `publishedScreenTrack`/pin (a bare
   * `publishScreen` would otherwise short-circuit, believing the dead share is
   * still up), and `publishScreen` then republishes cleanly under a fresh sid,
   * which `announceSharing` re-declares so the server restarts the HLS egress.
   * Guarded by `republishingScreen` so it runs one at a time.
   */
  async function recoverScreenPublish() {
    if (!sfu || !screenCaptureStream || republishingScreen) {
      return;
    }
    republishingScreen = true;
    try {
      syncWatchPartyPublishCeiling();
      await sfu.unpublishScreen();
      // A leave() or a genuine stop may have landed while we awaited.
      if (!sfu || !screenCaptureStream) {
        return;
      }
      await sfu.publishScreen(screenCaptureStream);
      announceSharing();
    } catch (err) {
      // Left for the next tick to retry; the watchdog keeps running.
      console.warn("[pqp] screen republish failed", err);
    } finally {
      republishingScreen = false;
    }
  }

  /**
   * One pass of the publish watchdog: recompute the truthful state, drive the
   * presenter's `sharePublishRecovering` flag, and, once a drop is confirmed
   * across `SCREEN_PUBLISH_MISS_CONFIRM` ticks, auto-republish. `immediate`
   * skips the confirmation delay for the WS-resume path, where there is no
   * in-flight quality republish to be fooled by and the fix wants to be prompt.
   */
  function reconcileScreenPublish(immediate = false): void {
    const next = currentScreenPublishState();
    if (next === "recovering") {
      screenPublishMisses += 1;
    } else {
      screenPublishMisses = 0;
    }
    const confirmed =
      next === "recovering" &&
      (immediate || screenPublishMisses >= SCREEN_PUBLISH_MISS_CONFIRM);
    if (state.sharePublishRecovering !== confirmed) {
      state.sharePublishRecovering = confirmed;
      emit();
    }
    if (
      confirmed &&
      shouldRepublishScreen({
        state: next,
        roomConnected: sfu?.isConnected() ?? false,
        republishInFlight: republishingScreen,
      })
    ) {
      void recoverScreenPublish();
    }
  }

  /**
   * Start or stop the watchdog to match whether we are presenting on the SFU.
   * Called wherever a share starts, stops, or a session is (re)built.
   */
  function ensureScreenPublishWatchdog(): void {
    const need = state.usingSfu && screenCaptureStream !== null;
    if (need && screenPublishTimer === null) {
      screenPublishMisses = 0;
      screenPublishTimer = setInterval(
        () => reconcileScreenPublish(),
        SCREEN_PUBLISH_RECONCILE_MS,
      );
    } else if (!need && screenPublishTimer !== null) {
      clearInterval(screenPublishTimer);
      screenPublishTimer = null;
      screenPublishMisses = 0;
      if (state.sharePublishRecovering) {
        state.sharePublishRecovering = false;
        emit();
      }
    }
  }

  /**
   * Rebuild who is sharing, who is focused, and whose audio plays from a
   * roster snapshot. Stop and disconnect both show up as a missing id, so
   * they share the same fallback.
   */
  function applyScreenShareRoster(participants: VoiceParticipant[]) {
    const nextIds = participants
      .filter((participant) => participant.sharingScreen)
      .map((participant) => participant.peerId);
    const focused = nextScreenShareFocus(
      state.screenSharePeerIds,
      nextIds,
      state.focusedScreenPeerId,
    );
    state.screenSharePeerIds = nextIds;
    state.focusedScreenPeerId = focused;
    // A dismissal only lasts as long as the share it was about.
    state.dismissedSharePeerIds = state.dismissedSharePeerIds.filter((id) =>
      nextIds.includes(id),
    );
    state.audibleScreenPeerIds = audibleScreenPeerIds(
      nextIds.filter((id) => !state.dismissedSharePeerIds.includes(id)),
      focused,
    );
  }

  /** Who has a camera on, from a roster snapshot. */
  function applyCameraRoster(participants: VoiceParticipant[]) {
    state.cameraPeerIds = participants
      .filter((participant) => participant.cameraStreamId)
      .map((participant) => participant.peerId);
    // A hidden camera only stays hidden while it is on.
    state.dismissedCameraPeerIds = state.dismissedCameraPeerIds.filter((id) =>
      state.cameraPeerIds.includes(id),
    );
  }

  /**
   * The capture lost its audio but kept its picture.
   *
   * Happens on its own when the shared tab stops producing sound the browser
   * will hand over, and it must not read as "the share ended": the video is
   * still live and still wanted. Only the audio half is withdrawn, from both
   * transports and from the roster.
   */
  async function dropScreenAudio(track: MediaStreamTrack) {
    if (!screenCaptureStream) {
      return;
    }
    screenCaptureStream.removeTrack(track);
    track.stop();
    noteShareAudioFailed();
    state.isSharingScreenAudio = false;
    state.isSharingSystemAudio = false;
    announceSharing();
    await manager?.setLocalScreenStream(screenCaptureStream);
    if (sfu) {
      await sfu.unpublishScreenAudio();
    }
    emit();
  }

  /**
   * Wire the capture's tracks to the two ways a share can end.
   *
   * The video track ending is the browser's own "Stop sharing" bar (and the
   * shared window closing); the audio track can end by itself. Both are events
   * nothing else observes, which is why neither can be left unhandled.
   */
  function watchScreenCapture(stream: MediaStream) {
    const video = stream.getVideoTracks()[0];
    if (video) {
      video.onended = () => {
        // `ended` fires when the SOURCE ends, never for our own `stop()`.
        // Chromium ends a capture on a permanent capturer error, which is what
        // Windows Graphics Capture reports when it never gets a frame of an
        // exclusive-fullscreen game: the third face of the same problem.
        maybeHintEarlyCaptureEnd(stream, video);
        void stopScreenShareInternal("track-ended");
        emit();
      };
    }
    const audio = stream.getAudioTracks()[0];
    if (audio) {
      audio.onended = () => {
        void dropScreenAudio(audio);
      };
    }
  }

  /**
   * The capture ended by itself in its first minute, under
   * `share_game_capture_hint` on the Windows desktop app. Shown only if the
   * shell says a Direct3D app holds the display in exclusive fullscreen: a
   * shared window that was simply closed is not this.
   */
  function maybeHintEarlyCaptureEnd(stream: MediaStream, video: MediaStreamTrack) {
    if (
      screenCaptureStream !== stream ||
      !shareGameCaptureHintOn ||
      !earlyEndIsHint(shareStartedAt, Date.now()) ||
      !shouldWatchSharePicture({
        desktopPlatform: getDesktop()?.platform,
        silenced: isShareGameCaptureHintSilenced(),
      })
    ) {
      return;
    }
    const afterMs = Date.now() - shareStartedAt;
    const surface = video.getSettings?.().displaySurface ?? null;
    // What this answer is about: THIS share, in THIS call. The shell's
    // answer is asynchronous, and by the time it lands the person may have
    // shared again, hung up, or moved to another call; then it is about
    // nothing anybody is looking at and must not raise a card.
    const startedAt = shareStartedAt;
    const callGeneration = shareHintCallGeneration;
    void confirmExclusiveFullscreen().then((exclusive) => {
      console.warn("[pqp] share capture ended by itself", { afterMs, surface, exclusive });
      if (
        exclusive !== true ||
        state.isSharingScreen ||
        shareStartedAt !== startedAt ||
        shareHintCallGeneration !== callGeneration ||
        state.status !== "connected"
      ) {
        return;
      }
      state.shareCaptureHint = { kind: "ended", at: Date.now() };
      emit();
    });
  }

  /** Full stop while still in-call: releases the capture and tells everyone. */
  async function stopScreenShareInternal(reason: ShareEndReason) {
    if (!screenCaptureStream) {
      return;
    }
    releaseScreenCapture(reason);
    transport.sendVoice({
      type: "set-sharing-screen",
      sharing: false,
      audioStreamId: null,
    });
    await manager?.setLocalScreenStream(null);
    if (sfu) {
      await sfu.unpublishScreen();
    }
  }

  // --- conversation calls: camera capture -----------------------------------

  /** Stops the camera tracks only — no network call, no peer teardown. */
  function releaseCameraCapture() {
    if (!cameraCaptureStream) {
      return;
    }
    for (const track of cameraCaptureStream.getTracks()) {
      track.stop();
    }
    cameraCaptureStream = null;
    state.isCameraOn = false;
    state.localCameraStream = null;
  }

  /** Full stop while still in-call: releases the capture and tells everyone. */
  async function stopCameraInternal() {
    if (!cameraCaptureStream) {
      return;
    }
    releaseCameraCapture();
    transport.sendVoice({ type: "set-camera", streamId: null });
    await manager?.setLocalCameraStream(null);
    if (sfu) {
      await sfu.unpublishCamera();
    }
  }

  /**
   * Camera stream ids from the roster → the mesh manager, which uses them to
   * tell an incoming camera track from an incoming screen track. A no-op per
   * peer when nothing changed, and a no-op entirely on the SFU path (null
   * manager), where LiveKit labels tracks itself.
   */
  function applyCameraStreamIds(participants: VoiceParticipant[]) {
    if (!manager) {
      return;
    }
    for (const participant of participants) {
      if (participant.peerId !== state.peerId) {
        manager.setPeerCameraStreamId(
          participant.peerId,
          participant.cameraStreamId ?? null,
        );
      }
    }
  }

  /**
   * Who is presenting, from the roster → the mesh manager.
   *
   * The one incoming media slot with no stream id to null out, so this flag is
   * the only thing that tells a receiver a share ended. Without it the dead
   * capture stays filed as that peer's screen and their *next* share renders
   * black behind it — see `setPeerSharingScreen`.
   *
   * Runs after `applyCameraStreamIds` on purpose: the manager keeps the
   * announced camera stream and drops the rest, so it has to know which one
   * the camera is before it drops anything.
   */
  function applySharingScreen(participants: VoiceParticipant[]) {
    if (!manager) {
      return;
    }
    for (const participant of participants) {
      if (participant.peerId !== state.peerId) {
        manager.setPeerSharingScreen(
          participant.peerId,
          participant.sharingScreen,
        );
      }
    }
  }

  /** The same trip for screen audio, and a no-op on the SFU path for the same reason. */
  function applyScreenAudioStreamIds(participants: VoiceParticipant[]) {
    if (!manager) {
      return;
    }
    for (const participant of participants) {
      if (participant.peerId !== state.peerId) {
        manager.setPeerScreenAudioStreamId(
          participant.peerId,
          participant.screenAudioStreamId ?? null,
        );
      }
    }
  }

  function removeIncomingCall(conversationId: string) {
    const before = state.incomingCalls.length;
    state.incomingCalls = state.incomingCalls.filter(
      (call) => call.conversationId !== conversationId,
    );
    return state.incomingCalls.length !== before;
  }

  // --- end conversation calls -----------------------------------------------

  /**
   * SFU media path. Returns false if the session could not be established —
   * the caller then *leaves the call and says so*. It must never build a mesh
   * instead: the rest of the room is on the SFU and would neither hear this
   * client nor see it drop out.
   */
  async function startSfuSession(
    voiceChannelId: string,
    peerId: string,
    peers: VoiceParticipant[],
  ): Promise<boolean> {
    if (!sessionProvider) {
      return false;
    }
    if (sfu?.isConnected() && state.usingSfu && state.peerId === peerId) {
      for (const peer of peers) {
        identities.set(peer.peerId, toIdentity(peer));
      }
      if (screenCaptureStream) {
        announceSharing();
      }
      if (cameraCaptureStream) {
        transport.sendVoice({
          type: "set-camera",
          streamId: cameraCaptureStream.id,
        });
      }
      return true;
    }
    const attempt = ++sfuAttempt;
    try {
      const session = await sessionProvider(voiceChannelId, peerId);
      if (!session) {
        return false;
      }
      // A leave() may have landed while the token request was in flight.
      if (state.peerId !== peerId || attempt !== sfuAttempt) {
        return true;
      }

      for (const peer of peers) {
        identities.set(peer.peerId, toIdentity(peer));
      }

      // A fresh session has nothing registered, so the plan it was last told
      // about applies to no publication. Forgetting it makes the next emit
      // push the current one, whatever it is.
      pushedAudioPlan = null;
      const connected = await connectLiveKit({
        session,
        // The list this tab already holds for the mesh, read now so a refresh
        // between calls reaches the next connection and this one is left be.
        iceServers,
        lookupIdentity: (id) => identities.get(id),
        onPeersChanged: (remote) => {
          if (attempt !== sfuAttempt) {
            return;
          }
          sfuRemotePeers = remote;
          // Folds in a promotion's retiring mesh, if there is one; otherwise
          // this is exactly the SFU's list.
          publishRemotePeers();
          // A guest's stream can arrive (or drop, on their own disconnect)
          // independent of anything on this browser changing, so the mix
          // has to be reconciled here too, not only from `setWatchPartyGuests`.
          syncStageMixGuestBranches();
          emit();
        },
        onError: (msg) => {
          if (attempt !== sfuAttempt) {
            return;
          }
          state.error = msg;
          state.errorKind = null;
          emit();
        },
        // A republished share is a new sid on the SFU. Re-declaring it lets
        // the server notice and restart the HLS egress, which is otherwise
        // left transcoding a track that no longer exists.
        onScreenRepublished: () => {
          if (attempt !== sfuAttempt) {
            return;
          }
          if (screenCaptureStream) {
            announceSharing();
          }
        },
      });

      if (attempt !== sfuAttempt) {
        // Lost a race to another session (or to a teardown) while connecting.
        // This one is nobody's: drop it without touching the live one.
        void connected.disconnect().catch(() => {});
        return true;
      }
      sfu = connected;
      if (state.peerId !== peerId) {
        await teardownSfu();
        return true;
      }
      // Every await below can outlive this attempt: a leave or a rebuild
      // tears the session down underneath it. Checked after each one, so a
      // publish that rejects BECAUSE the session went away is never mistaken
      // for an optional step that failed, and nothing past it (the media
      // frames, `usingSfu`) is committed for a call that is already over.
      const stale = () => attempt !== sfuAttempt || state.peerId !== peerId;
      // No publish for a listener: the token carries no grant for one and
      // LiveKit would refuse it. The mic is published if SPEAK arrives later.
      if (pipeline && state.canSpeak) {
        applyPreservedSelfVoice();
        applyMuteToPipeline();
        await sfu.publish(pipeline.processedStream);
        sfuPublicationMuted = null;
        // Mute the publication after publish, but the track was already
        // disabled above so the first packet is not live.
        await applyPublicationMute();
        if (stale()) {
          return true;
        }
        preservedSelfVoice = null;
      }
      // Before anything is published, so a camera or a share carried across a
      // reconnect is republished at the chosen quality. Without this a session
      // rebuilt after a WS drop silently reverted both to the defaults, and
      // nothing recomputed them until the user next touched the menu.
      //
      // Quality is a preference, not the call: a tuning call that throws costs
      // the defaults, never the session.
      try {
        await connected.setCameraMaxBitrate(
          cameraBitrateFor(currentCameraQuality()),
        );
        await connected.setScreenPriority?.(getSharePriority());
        await connected.setScreenQuality(videoQuality);
        // The viewer's half: the largest layer this device wants, remembered
        // per device. Applied before anything is subscribed so the first frame
        // of a share arriving at a phone is already the phone-sized layer.
        await connected.setReceiveQuality(getReceiveQuality());
      } catch (err) {
        if (!stale()) {
          console.warn("[pqp] SFU quality settings rejected; keeping defaults", err);
        }
      }
      if (stale()) {
        return true;
      }
      // A screen share started before a reconnect rebuilds the session — the
      // capture itself survives the WS drop (it's a browser-level grant, not
      // tied to the connection), only the publish needs redoing.
      //
      // THE SHARE, NOT THE CALL. This republish is the one step a promotion
      // and a rebuilt session take that a cold join never does, and it used
      // to sit inside the session's own try: a capture that refused its new
      // constraints, or a publish the SFU turned down, threw out of here and
      // the caller hung up the whole call. A promotion triggered by a share
      // is exactly when every presenter in the room republishes at once. Now
      // a share that cannot move stops, says so, and the call carries on.
      if (screenCaptureStream) {
        try {
          syncWatchPartyPublishCeiling();
          await connected.publishScreen(screenCaptureStream);
          if (stale()) {
            return true;
          }
          announceSharing();
        } catch (err) {
          if (stale()) {
            return true;
          }
          console.warn("[pqp] share could not be republished on the SFU; stopping it", err);
          state.error = screenShareErrorMessage(err);
          state.errorKind = "share";
          // Same reason as `screen-share-denied`: the docked bar shows only a
          // share error it can tell is the share's.
          state.screenShareError = state.error;
          await stopScreenShareInternal(
            // A promotion in flight is the transport changing under the
            // share; anything else is a plain failed republish.
            retiringMesh !== null || promotionGiveUpId !== null
              ? "transport-changed"
              : "republish-failed",
          ).catch(() => {});
        }
      }
      // Same story for the camera in a conversation call.
      if (cameraCaptureStream) {
        try {
          await connected.publishCamera(cameraCaptureStream);
          if (stale()) {
            return true;
          }
          transport.sendVoice({
            type: "set-camera",
            streamId: cameraCaptureStream.id,
          });
        } catch (err) {
          if (stale()) {
            return true;
          }
          console.warn("[pqp] camera could not be republished on the SFU; turning it off", err);
          state.error = translateMessage("voice.error.cameraFailed");
          state.errorKind = null;
          await stopCameraInternal().catch(() => {});
        }
      }
      if (stale()) {
        return true;
      }
      state.usingSfu = true;
      // Now that the (rebuilt) session is up and any carried-over share is
      // republished, arm the watchdog over our own publication.
      ensureScreenPublishWatchdog();
      emit();
      return true;
    } catch (err) {
      console.warn("[pqp] SFU session failed", err);
      // Only this attempt's session: a stale attempt failing late must not
      // tear down the one that replaced it.
      if (attempt === sfuAttempt) {
        await teardownSfu();
      }
      return false;
    }
  }

  // --- following a promotion ---------------------------------------------------
  //
  // `voice-transport-changed` moves a live mesh room onto the SFU. The seat,
  // the peer id, the mute, the camera and the share all stay; only the media
  // path changes, and it changes under the conversation without a gap:
  //
  // 1. the mesh becomes the RETIRING mesh: nothing new is connected, offered
  //    or answered on it, and `sendRelay` stops all mesh signaling, but its
  //    connections keep playing (`beginMeshHandoff`);
  // 2. the SFU session comes up, retried on a transient failure while the
  //    mesh keeps the audio going (`followPromotion`);
  // 3. each peer's mesh connection is closed the moment the SFU carries that
  //    peer, and never both copies are played (`publishRemotePeers`,
  //    `lib/mesh-handoff.ts`);
  // 4. whatever is left of the mesh goes `MESH_HANDOFF_GRACE_MS` after our own
  //    session is up (`finishMeshHandoff`).

  /**
   * What the call plays: the SFU's peers, with a retiring mesh folded in while
   * one exists. Retires every mesh connection the SFU has fully replaced, but
   * only once our own SFU session is publishing: before that, the mesh is
   * still how the others hear us.
   */
  function publishRemotePeers() {
    const plan = planMeshHandoff(
      sfuRemotePeers,
      retiringMesh ? retiringMeshPeers : [],
    );
    state.remotePeers = plan.peers;
    syncRemoteAnalysers(plan.peers);
    if (!retiringMesh || !state.usingSfu) {
      return;
    }
    for (const peerId of plan.retire) {
      // Re-enters through the retiring mesh's own state handler, which
      // publishes the list again without this peer.
      retiringMesh?.removePeer(peerId);
    }
    if (retiringMesh && retiringMeshPeers.length === 0) {
      finishMeshHandoff();
    }
  }

  /** Detach and close the retiring mesh, if any. Publishes nothing. */
  function closeRetiringMesh() {
    if (meshHandoffDeadlineId !== null) {
      clearTimeout(meshHandoffDeadlineId);
      meshHandoffDeadlineId = null;
    }
    const mesh = retiringMesh;
    retiringMesh = null;
    retiringMeshPeers = [];
    if (mesh) {
      mesh.onPeerStateChange(() => {});
      mesh.dispose();
    }
  }

  /** The handoff is over: the SFU carries the call on its own. */
  function finishMeshHandoff() {
    closeRetiringMesh();
    publishRemotePeers();
  }

  /**
   * Any promotion in flight stops here: the call is being left, rebuilt or
   * refused, and whoever called this owns what happens to the media next.
   */
  function abandonMeshHandoff() {
    promotionGeneration += 1;
    if (promotionGiveUpId !== null) {
      clearTimeout(promotionGiveUpId);
      promotionGiveUpId = null;
    }
    closeRetiringMesh();
  }

  function beginMeshHandoff() {
    abandonMeshHandoff();
    const mesh = manager;
    if (!mesh) {
      return;
    }
    manager = null;
    retiringMesh = mesh;
    retiringMeshPeers = state.remotePeers;
    mesh.onPeerStateChange((remote) => {
      if (retiringMesh !== mesh) {
        return;
      }
      retiringMeshPeers = remote;
      publishRemotePeers();
      emit();
    });
  }

  /**
   * Bring the SFU session up for a promoted room, keeping the seat.
   *
   * Retried on failure (`PROMOTION_RETRY_DELAYS_MS`), and bounded overall by
   * the same `SFU_JOIN_TIMEOUT_MS` a cold join gets. Only when every attempt
   * has failed does the person leave, with the same sentence as a join that
   * could not reach the voice server: building a mesh back would put them
   * alone in a room everybody else has left.
   */
  async function followPromotion(
    voiceChannelId: string,
    peerId: string,
    peers: VoiceParticipant[],
  ) {
    const generation = ++promotionGeneration;
    const current = () =>
      generation === promotionGeneration &&
      state.peerId === peerId &&
      state.voiceChannelId === voiceChannelId;
    const giveUp = () => {
      if (promotionGiveUpId !== null) {
        clearTimeout(promotionGiveUpId);
        promotionGiveUpId = null;
      }
      refuseTransport({ transport: "livekit", reason: "unreachable" });
      emit();
    };
    if (promotionGiveUpId !== null) {
      clearTimeout(promotionGiveUpId);
    }
    promotionGiveUpId = setTimeout(() => {
      promotionGiveUpId = null;
      if (current() && !state.usingSfu) {
        giveUp();
      }
    }, SFU_JOIN_TIMEOUT_MS);
    for (let attempt = 0; ; attempt += 1) {
      const ok = await startSfuSession(
        voiceChannelId,
        peerId,
        attempt === 0 ? peers : othersInRoom(voiceChannelId, peerId, peers),
      );
      if (!current()) {
        return;
      }
      if (ok) {
        if (!state.usingSfu) {
          // Somebody else owns the session now; nothing left for us to do.
          return;
        }
        if (promotionGiveUpId !== null) {
          clearTimeout(promotionGiveUpId);
          promotionGiveUpId = null;
        }
        redeclareLocalMedia();
        meshHandoffDeadlineId = setTimeout(() => {
          meshHandoffDeadlineId = null;
          finishMeshHandoff();
          emit();
        }, MESH_HANDOFF_GRACE_MS);
        // Anybody the SFU already carries can lose their mesh connection now.
        publishRemotePeers();
        emit();
        return;
      }
      // The failed session's peers are gone; the mesh is what plays until
      // the next attempt.
      publishRemotePeers();
      emit();
      const delay = PROMOTION_RETRY_DELAYS_MS[attempt];
      if (delay === undefined) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, delay));
      if (!current()) {
        return;
      }
    }
    giveUp();
  }

  /** The room as the roster has it now, without us, for a retried session. */
  function othersInRoom(
    voiceChannelId: string,
    peerId: string,
    fallback: VoiceParticipant[],
  ): VoiceParticipant[] {
    const roster = state.occupancy[voiceChannelId];
    if (!roster) {
      return fallback;
    }
    return roster.filter((peer) => peer.peerId !== peerId);
  }

  /**
   * After a reconstruct, peers who never resume (iOS, Android, an old tab)
   * leave an RTCPeerConnection that goes `failed` and stays on the stage.
   * The new process cannot send `peer-left` for ids it never knew. Drop a
   * PC only when it has already failed *and* the authoritative roster no
   * longer lists it. Healthy or connecting PCs stay: that peer may still
   * be reconstructing inside the 90s window.
   */
  /** Room size for the join/leave auto-mute gate, self included. */
  function roomSizeForSoundGate(): number {
    return knownPeerIds.size + 1;
  }

  /**
   * The join/leave cue for somebody ELSE arriving or leaving. Never called
   * for this person's own join/leave, which stays audible regardless of room
   * size — muting your own hangup sound reads as a bug, not a feature. See
   * `lib/large-room-sounds.ts` for the threshold and the persisted toggle.
   */
  function playRosterSoundCue(cue: "voiceJoin" | "voiceLeave"): void {
    if (
      shouldSuppressJoinLeaveSound(
        roomSizeForSoundGate(),
        joinLeaveAutoMuteEnabled(),
      )
    ) {
      if (!joinLeaveAutoMuteAnnounced) {
        joinLeaveAutoMuteAnnounced = true;
        state.notice = translateMessage("voice.notice.joinLeaveAutoMuted");
        emit();
      }
      return;
    }
    playCue(cue);
  }

  function pruneFailedGhostPeers(): void {
    if (holdingMedia || !manager) {
      return;
    }
    const ghosts = state.remotePeers.filter(
      (peer) =>
        peer.connectionState === "failed" && !knownPeerIds.has(peer.peerId),
    );
    for (const peer of ghosts) {
      knownPeerIds.delete(peer.peerId);
      identities.delete(peer.peerId);
      const entry = remoteAnalysers.get(peer.peerId);
      if (entry) {
        entry.dispose();
        remoteAnalysers.delete(peer.peerId);
      }
      manager.removePeer(peer.peerId);
      playRosterSoundCue("voiceLeave");
    }
  }

  function startMeshSession(peerId: string, peers: VoiceParticipant[]) {
    manager = createPeerConnectionManager(peerId, sendRelay, iceServers);
    // Before any track is published, so a camera carried across a reconnect
    // gets the chosen ceiling on its first tune rather than the default one.
    manager.setCameraMaxBitrate(cameraBitrateFor(currentCameraQuality()));
    // Same reason, for the screen: a share carried across a reconnect must be
    // rebuilt at the chosen quality, not at the default one.
    manager.setScreenQuality(videoQuality);
    manager.setScreenPriority?.(getSharePriority());
    if (pipeline) {
      applyPreservedSelfVoice();
      applyMuteToPipeline();
      manager.setLocalStream(pipeline.processedStream);
    }
    // See the matching comment in startSfuSession: carry an in-progress share
    // forward across a rebuilt mesh (e.g. after a WS reconnect).
    if (screenCaptureStream) {
      void manager.setLocalScreenStream(screenCaptureStream);
      announceSharing();
    }
    // And the camera of a conversation call.
    if (cameraCaptureStream) {
      void manager.setLocalCameraStream(cameraCaptureStream);
      transport.sendVoice({
        type: "set-camera",
        streamId: cameraCaptureStream.id,
      });
    }
    manager.onPeerStateChange((remote) => {
      state.remotePeers = remote;
      syncRemoteAnalysers(remote);
      pruneFailedGhostPeers();
      emit();
    });
    attachMeshPeers(peers);
  }

  function attachMeshPeers(peers: VoiceParticipant[]) {
    if (!manager) {
      return;
    }
    for (const peer of peers) {
      manager.connectToPeer(peer.peerId, toIdentity(peer));
      manager.setPeerCameraStreamId(peer.peerId, peer.cameraStreamId ?? null);
      manager.setPeerScreenAudioStreamId(
        peer.peerId,
        peer.screenAudioStreamId ?? null,
      );
      manager.setPeerSharingScreen(peer.peerId, peer.sharingScreen);
    }
  }

  function leaveCall() {
    const wasInLobby =
      state.status === "connected" || state.status === "joining";
    // Any answer still on its way about a share in this call is now stale.
    shareHintCallGeneration += 1;
    stopAllSoundLoops();
    if (wasInLobby) {
      playCue("voiceLeave");
    }
    clearJoinTimeout();
    clearResumeGrace();
    const hangupPeerId = state.peerId;
    const hangupToken = resumeToken;
    sendLeave();
    // A second flap clears `voiceQueue` before the leave is flushed.
    // The beacon does not depend on `/ws`.
    if (!transport.isConnected() && hangupPeerId && hangupToken) {
      beaconVoiceLeave({
        resumePeerId: hangupPeerId,
        resumeToken: hangupToken,
      });
    }
    holdingMedia = false;
    resumeToken = null;
    switchingRooms = false;
    preservedSelfVoice = null;
    muteBeforeDeafen = null;
    joinGeneration++;
    intendedChannelId = null;
    ringOnWelcomeChannelId = null;
    knownPeerIds.clear();
    joinLeaveAutoMuteAnnounced = false;
    stopSpeakingLoop();
    const closingAnalysers = [...remoteAnalysers.values()];
    remoteAnalysers.clear();
    manager?.dispose();
    manager = null;
    abandonMeshHandoff();
    void teardownSfu();
    const closingPipeline = pipeline;
    pipeline = null;
    stopMicTracks(closingPipeline);
    releaseScreenCapture("room-left");
    releaseCameraCapture();
    pushToTalkHeld = false;
    voiceActivityOpen = false;
    voiceActivityTracker.clear();
    discardPendingHand();
    // A new call starts able to show the fallback notice again, even if the
    // last one closed it: "the rest of the call" ends here.
    activeMicFallback = null;
    dismissedMicFallbackKey = null;
    resetMicRecovery();
    unregisterSoundboard?.();
    unregisterSoundboard = null;
    state = {
      status: "idle",
      peerId: null,
      remotePeers: [],
      isMuted: false,
      isDeafened: false,
      canSpeak: true,
      canStream: true,
      canManageMusic: true,
      canUseSoundboard: false,
      canManageSoundboard: false,
      isAudienceSeat: false,
      micUnavailableReason: null,
      inputMode: state.inputMode,
      isTransmitting: false,
      error: null,
      errorKind: null,
      notice: null,
      micFallback: null,
      audioHealthPrompt: null,
      micNotice: null,
      voiceChannelId: null,
      self: null,
      speakingPeerIds: [],
      serverMutedPeerIds: [],
      // Leaving lowers your hand, on the server and here. The queue is the
      // room's, and we are not in it any more.
      handRaisedAt: null,
      // Audience mode is the call's, and we are not in it any more either.
      speakReason: null,
      audience: null,
      audienceChange: null,
      speakLockedPeerIds: [],
      occupancy: state.occupancy,
      peerVolumes: state.peerVolumes,
      screenVolumes: state.screenVolumes,
      usingSfu: false,
      transportFailure: null,
      roomTransport: null,
      canPromoteTransport: false,
      capacityRoseFrom: null,
      isSharingScreen: false,
      isSharingMic: false,
      micInStream: state.micInStream,
      voiceTrackMode: state.voiceTrackMode,
      screenSharePeerIds: [],
      liveStream: null,
      // Channel-level, not room-level: hanging up does not make the sidebar
      // forget which rooms are live.
      channelLive: state.channelLive,
      channelMusic: state.channelMusic,
      cameraPeerIds: [],
    uplinkBps: null,
      focusedScreenPeerId: null,
      dismissedSharePeerIds: [],
      dismissedCameraPeerIds: [],
      audibleScreenPeerIds: [],
      localScreenStream: null,
      isSharingScreenAudio: false,
      isSharingSystemAudio: false,
      isShareCursorVisible: false,
      shareCaptureHint: null,
      screenShareAudioFailed: false,
      screenShareError: null,
      watchPartyShareSilent: false,
      sharePublishRecovering: false,
      incomingCalls: state.incomingCalls,
      isCameraOn: false,
      localCameraStream: null,
      callDeclinedUserIds: [],
    };
    micOpeningEnded();
    void whenCueSettled().then(() => {
      closeMicContext(closingPipeline);
      for (const entry of closingAnalysers) {
        entry.dispose();
      }
    });
    emit();
  }

  /**
   * The room, as the server has just described it, however it described it.
   *
   * Both roster frames end here with the same complete participant list: a
   * snapshot brings its own, a delta produces one by patching the list this
   * client already held. Everything downstream — occupancy badges, moderator
   * mutes, camera and screen state, and the signaling allowlist — therefore
   * reads one code path and cannot drift between the two frames.
   *
   * `authoritative` is the one real difference, and it is about
   * `knownPeerIds`, which is a trust boundary rather than a display:
   *
   *  - A SNAPSHOT rebuilds it from scratch, so a stale id from a missed or
   *    reordered `peer-left` cannot linger as an accepted signaling source.
   *    That is why the periodic keyframe matters even when nothing was wrong.
   *  - A DELTA adds and removes by name and never clears, because absence from
   *    a delta means "unchanged", not "gone". Clearing on one would drop every
   *    peer the delta did not happen to mention.
   *
   * While holding media across a signaling blip, a roster can arrive before
   * the resume welcome (a fresh server process: empty room). Absence is not
   * departure there either: union ids, do not clear, do not tear down peer
   * connections.
   */
  function applyRoster(
    voiceChannelId: string,
    participants: VoiceParticipant[],
    transport: VoiceRoomTransport | undefined,
    authoritative: boolean,
  ) {
    applyPreservedSelfVoice();
    occupancyAwaitingResync.delete(voiceChannelId);
    state.occupancy = {
      ...state.occupancy,
      [voiceChannelId]: participants.map(overlayLocalSelfVoice),
    };
    if (participants.length === 0) {
      const next = { ...state.occupancy };
      delete next[voiceChannelId];
      state.occupancy = next;
      // The server forgets an empty room's sequence so the next call in this
      // channel starts at 1; a client that kept the old number would read that
      // first delta as a gap and sit out the whole next call until a keyframe.
      rosterSeq.delete(voiceChannelId);
    }
    if (voiceChannelId !== state.voiceChannelId) {
      return;
    }
    // Moderator mutes are read on every path: a roster that arrives while
    // holding media is still the room's word on who is muted.
    applyServerMutes(participants);
    if (holdingMedia) {
      for (const participant of participants) {
        if (participant.peerId !== state.peerId) {
          knownPeerIds.add(participant.peerId);
        }
      }
      return;
    }
    if (authoritative) {
      knownPeerIds.clear();
    }
    for (const participant of participants) {
      if (participant.peerId !== state.peerId) {
        knownPeerIds.add(participant.peerId);
      }
    }
    if (!authoritative) {
      // A delta's list is this client's whole belief about the room, so an id
      // it no longer contains is one the room no longer has. Removing by
      // difference rather than by the frame's `left` keeps this identical to
      // what the snapshot path computes.
      const present = new Set(participants.map((p) => p.peerId));
      for (const peerId of knownPeerIds) {
        if (!present.has(peerId)) {
          knownPeerIds.delete(peerId);
        }
      }
    }
    if (transport) {
      state.roomTransport = transport;
    }
    applyScreenShareRoster(participants);
    applyCameraRoster(participants);
    applyCameraStreamIds(participants);
    applyScreenAudioStreamIds(participants);
    applySharingScreen(participants);
    pruneFailedGhostPeers();
  }

  /** The microphone is open, will not open, or is not wanted any more. */
  function micOpeningEnded() {
    micOpening = null;
    const frames = framesForMic;
    framesForMic = null;
    for (const frame of frames ?? []) {
      handleSignaling(frame);
    }
  }

  /** Publishes a microphone that opened after its SFU session, once. */
  function publishOwedMic() {
    if (!micOwedToSfu || !pipeline || !sfu || !state.usingSfu) {
      return;
    }
    micOwedToSfu = false;
    if (sfu.hasMicPublication?.() !== true) {
      void publishMicWhenAllowed();
    }
  }

  function handleSignaling(message: VoiceSignalingMessage) {
    if (framesForMic) {
      framesForMic.push(message);
      return;
    }
    if (
      micOpening &&
      message.type === "welcome" &&
      state.status !== "idle" &&
      (message.transport ?? legacyRoomTransport) !== "livekit"
    ) {
      framesForMic = [message];
      return;
    }
    switch (message.type) {
      case "voice-roster":
        // Authoritative by definition: whatever the sequence said, and
        // whatever this client believed, the room is this. That is what makes
        // the periodic snapshot a repair for any delta that went wrong,
        // including one this client had no way to notice was missing.
        rosterSeq.set(message.voiceChannelId, message.seq ?? 0);
        applyRoster(
          message.voiceChannelId,
          message.participants,
          message.transport,
          true,
        );
        emit();
        break;
      case "voice-roster-delta": {
        // The convergence rule, in full. Two independent checks: the sequence
        // must be the next one, and the room size after applying must be the
        // size the server says it is. Failing either, this client stops
        // patching and waits for the next full roster — a wrong badge for a
        // few seconds, never a peer that is invisible until rejoin.
        const held = rosterSeq.get(message.voiceChannelId) ?? 0;
        if (message.seq !== held + 1) {
          break;
        }
        const byId = new Map(
          (state.occupancy[message.voiceChannelId] ?? []).map((participant) => [
            participant.peerId,
            participant.peerId === state.peerId &&
            message.voiceChannelId === state.voiceChannelId &&
            serverSelfHand !== undefined &&
            (participant.handRaisedAt ?? null) !== serverSelfHand
              ? { ...participant, handRaisedAt: serverSelfHand }
              : participant,
          ]),
        );
        // A user id -> peer ids index, so `mergeParticipant` below stays
        // O(D) (D = joined.length + updated.length) rather than rescanning
        // the whole room per participant. Built lazily — a `left`-only delta
        // (the common case: somebody simply leaves) calls `mergeParticipant`
        // zero times and must not pay to build an index nothing will read.
        let peerIdsByUserId: Map<string, Set<string>> | null = null;
        function peerIdsByUserIdIndex(): Map<string, Set<string>> {
          if (peerIdsByUserId) {
            return peerIdsByUserId;
          }
          peerIdsByUserId = new Map();
          for (const [peerId, participant] of byId) {
            let ids = peerIdsByUserId.get(participant.userId);
            if (!ids) {
              ids = new Set();
              peerIdsByUserId.set(participant.userId, ids);
            }
            ids.add(peerId);
          }
          return peerIdsByUserId;
        }
        // In order, and every entry an absolute statement about one peer, so
        // replaying one that a snapshot already folded in changes nothing.
        //
        // `mergeParticipant` drops a STALE entry for the same user under a
        // DIFFERENT peer id before keying the fresh one in — but ONLY an
        // entry `isOptimisticVoiceEntry` marks as this client's own guess,
        // never one the server itself sent. Without the drop at all, a stale
        // guess lingers whenever this client's view of a user's peer id fell
        // behind the room's — most reliably the moderator who just dragged
        // them to another channel: `moveOccupantSeat` paints the move
        // optimistically by carrying the person's CURRENT peer id into the
        // new channel, because it cannot know the fresh id their reconnect
        // will mint. The real `joined` for that reconnect then lands beside
        // the old entry rather than over it, `byId.size` no longer matches
        // `message.size`, and the whole delta is refused below — leaving the
        // sidebar pinned to the abandoned peer id. `speakingPeerIds` only
        // ever names the live one, so the ring for that person can never
        // light again until an unrelated keyframe happens to repair it.
        //
        // Without the `isOptimisticVoiceEntry` guard, this would also
        // collapse a genuine SECOND session of the same person — two tabs,
        // or a phone and a desktop both in the same call — which is one user
        // id legitimately holding two different peer ids at once and must
        // never be treated as staleness.
        //
        // The tag has to survive an `updated` that replaces the object
        // sitting at the SAME peer id slot, not only a `joined` at a
        // different one: `updated` frames carry a fresh object every time
        // (mute, camera, whatever changed), and if the replacement silently
        // dropped the tag, the NEXT delta to actually move this person would
        // find an untagged entry at that slot and refuse to collapse it —
        // quietly undoing this whole fix for that one peer id.
        function mergeParticipant(participant: VoiceParticipant) {
          const index = peerIdsByUserIdIndex();
          const sameUserPeerIds = index.get(participant.userId);
          if (sameUserPeerIds) {
            for (const peerId of sameUserPeerIds) {
              if (peerId === participant.peerId) {
                continue;
              }
              const existing = byId.get(peerId);
              if (existing && isOptimisticVoiceEntry(existing)) {
                byId.delete(peerId);
                sameUserPeerIds.delete(peerId);
              }
            }
          }
          const sameSlot = byId.get(participant.peerId);
          if (sameSlot && isOptimisticVoiceEntry(sameSlot)) {
            markOptimisticVoiceEntry(participant);
          }
          byId.set(participant.peerId, participant);
          let ids = index.get(participant.userId);
          if (!ids) {
            ids = new Set();
            index.set(participant.userId, ids);
          }
          ids.add(participant.peerId);
        }
        for (const participant of message.joined ?? []) {
          mergeParticipant(participant);
        }
        for (const participant of message.updated ?? []) {
          mergeParticipant(participant);
        }
        for (const peerId of message.left ?? []) {
          byId.delete(peerId);
        }
        if (byId.size !== message.size) {
          break;
        }
        rosterSeq.set(message.voiceChannelId, message.seq);
        applyRoster(
          message.voiceChannelId,
          [...byId.values()],
          message.transport,
          false,
        );
        emit();
        break;
      }
      /**
       * Two different refusals arrive on one frame, and they need different
       * sentences.
       *
       * On a room whose transport cannot move, this is the plain cap: the
       * call already has its four shares and the number is worth stating. On
       * a mesh room that CAN move (`canPromoteTransport`), the client no
       * longer refuses at the cap at all, so a refusal here means the server
       * tried to move the room to the voice server and would not: the box is
       * carrying too much (`VOICE_PROMOTION_MAX_SFU_MBPS`) or it is not
       * answering. "This call already has 2" would be a lie there, because a
       * moment later, on a quieter box, the same click works.
       */
      case "screen-share-denied":
        if (message.voiceChannelId !== state.voiceChannelId) {
          return;
        }
        // The picker has already closed and the share is already on the wire
        // when this lands (the server prices it on `set-sharing-screen`, which
        // goes out after the publish), so to the presenter it reads as "it
        // opened and closed". `screenShareError` is what lets the docked call
        // bar say why; without it only the stage strip did, and a call shown
        // as the bar alone said nothing at all.
        console.warn("[pqp] screen share refused by the server", {
          transport: state.roomTransport,
        });
        void stopScreenShareInternal("refused-by-server");
        state.error = shareLimitMessage(
          meshShareLimit(),
          canPromoteTransport(),
        );
        state.errorKind = "share";
        state.screenShareError = state.error;
        emit();
        break;
      case "camera-denied":
        if (message.voiceChannelId !== state.voiceChannelId) {
          return;
        }
        void stopCameraInternal();
        state.error = cameraLimitMessage(
          meshCameraLimit(),
          canPromoteTransport(),
        );
        state.errorKind = null;
        emit();
        break;
      case "voice-room-full": {
        const limit = message.limit;
        leaveCall();
        state.error = translateMessage("voice.error.channelFull", {
          limit,
        });
        state.errorKind = null;
        emit();
        break;
      }
      case "welcome": {
        // Drop a welcome that arrives after we already gave up (join timeout)
        // or left — otherwise it would flip us back to "connected" with no mic.
        if (state.status === "idle") {
          sendLeave();
          return;
        }
        if (message.resumeToken) {
          resumeToken = message.resumeToken;
        }

        const welcomePeers = message.peers;
        const channelId = message.voiceChannelId;
        const peerId = message.peerId;
        const roomTransport = message.transport ?? legacyRoomTransport;
        const transportChanged =
          state.roomTransport !== null &&
          roomTransport !== state.roomTransport;
        const isResume =
          Boolean(message.resumed) &&
          peerId === state.peerId &&
          !transportChanged;
        const sfuStillUp = Boolean(state.usingSfu && sfu?.isConnected());
        const meshStillUp = Boolean(manager && !state.usingSfu);
        const keepSession =
          isResume &&
          (holdingMedia || state.status === "connected") &&
          (sfuStillUp || meshStillUp);

        if (keepSession) {
          holdingMedia = false;
          clearResumeGrace();
          state.peerId = peerId;
          state.voiceChannelId = channelId;
          state.canManageMusic = message.canManageMusic ?? true;
          state.canUseSoundboard = message.canUseSoundboard ?? false;
          state.canManageSoundboard = message.canManageSoundboard ?? false;
          state.roomTransport = roomTransport;
          registerMusicSession(peerId, channelId, message.self);
          bindSoundboardSender();
          state.status = "connected";
          state.audience = message.audience ?? null;
          applyPublishRules(
            publishFlagsFrom(message).canSpeak,
            publishFlagsFrom(message).canStream,
            "change",
            message.speakReason ?? null,
          );
          applyPreservedSelfVoice();
          state.self = overlayLocalSelfVoice(message.self);
          // `occupancy` is a second, independent picture of the room (the
          // sidebar's "in voice" rows, the member list, anywhere else that is
          // not this call's own stage), and nothing else in `keepSession`
          // touches it. Left alone, it stays exactly what it was the instant
          // this socket dropped: correct for `remotePeers` (rebuilt below by
          // `attachMeshPeers`, or already intact on the SFU), but stale for
          // occupancy the moment anyone joined or left while this client had
          // no socket to hear it on. A resume exists precisely because
          // something interrupted the connection, so that gap is the common
          // case, not the exception. A later `voice-roster-delta` cannot be
          // trusted to repair it either: this client's `rosterSeq` is still
          // whatever it held before the drop, `welcome` carries no sequence
          // number to realign it with, and the very next delta is therefore
          // as likely to fail the convergence check as not. With nobody else
          // changing the room afterward, no keyframe ever comes to replace
          // it, so occupancy freezes at the wrong roster for the rest of the
          // call. `welcome.peers` is the room exactly as the server sees it
          // right now, so treat it as the authoritative snapshot it is, the
          // same way a real `voice-roster` frame would be applied.
          state.occupancy = {
            ...state.occupancy,
            [channelId]: [message.self, ...welcomePeers].map(
              overlayLocalSelfVoice,
            ),
          };
          for (const peer of welcomePeers) {
            knownPeerIds.add(peer.peerId);
            identities.set(peer.peerId, toIdentity(peer));
          }
          if (meshStillUp) {
            attachMeshPeers(welcomePeers);
          }
          applyScreenShareRoster([message.self, ...welcomePeers]);
          applyCameraRoster([message.self, ...welcomePeers]);
          applyCameraStreamIds([message.self, ...welcomePeers]);
          applyScreenAudioStreamIds([message.self, ...welcomePeers]);
          applySharingScreen([message.self, ...welcomePeers]);
          applyServerMutes([message.self, ...welcomePeers]);
          switchingRooms = false;
          preservedSelfVoice = null;
          redeclareLocalMedia();
          // THE INCIDENT FIX. This resume kept the SFU session (LiveKit stayed
          // connected across the API restart), so nothing above rebuilt or
          // republished the screen. `redeclareLocalMedia` only re-announces the
          // roster flag; it does NOT put the picture back on the wire. If the
          // publication did not survive the drop, reconcile it now — promptly,
          // since there is no in-flight quality republish here to be fooled by —
          // and arm the watchdog to keep it honest for the rest of the call.
          ensureScreenPublishWatchdog();
          reconcileScreenPublish(true);
          emit();
          break;
        }

        holdingMedia = false;
        clearResumeGrace();
        if (state.status === "connected" && !switchingRooms) {
          state.status = "joining";
        }
        knownPeerIds.clear();
        joinLeaveAutoMuteAnnounced = false;
        state.peerId = message.peerId;
        state.voiceChannelId = message.voiceChannelId;
        state.canManageMusic = message.canManageMusic ?? true;
        state.canUseSoundboard = message.canUseSoundboard ?? false;
        state.canManageSoundboard = message.canManageSoundboard ?? false;
        state.transportFailure = null;
        registerMusicSession(
          message.peerId,
          message.voiceChannelId,
          message.self,
        );
        bindSoundboardSender();
        // A fresh seat, so there is no "before" to have grown from. This is
        // what keeps the capacity card off the screen of somebody who walks
        // into a room that was already promoted.
        state.capacityRoseFrom = null;
        // Before any media is built, so a listener's SFU session never tries
        // to publish and a mesh listener's track starts disabled.
        state.audience = message.audience ?? null;
        state.audienceChange = null;
        applyPublishRules(
          publishFlagsFrom(message).canSpeak,
          publishFlagsFrom(message).canStream,
          "welcome",
          message.speakReason ?? null,
        );
        applyPreservedSelfVoice();
        state.self = overlayLocalSelfVoice(message.self);

        for (const peer of welcomePeers) {
          knownPeerIds.add(peer.peerId);
        }
        applyScreenShareRoster([message.self, ...welcomePeers]);
        applyCameraRoster([message.self, ...welcomePeers]);
        // A standing moderator mute on us survives the seat (the server keeps
        // it for the room's lifetime), so it can already be true here. Read
        // it now so the very first mic state we publish is the pinned one.
        applyServerMutes([message.self, ...welcomePeers]);
        state.roomTransport = roomTransport;

        // Rejoin/channel-switch: tear the previous session down before building
        // a new one, or its connections and ICE-restart timers leak.
        manager?.dispose();
        manager = null;
        abandonMeshHandoff();
        void teardownSfu();

        if (roomTransport === "livekit") {
          if (!sessionProvider) {
            // Only reachable against a server old enough to omit `transport`;
            // a current one refuses this join before minting a peer.
            refuseTransport({
              transport: roomTransport,
              reason: "unsupported",
            });
            break;
          }
          // Still "joining": on the SFU path the call is not up until media is,
          // and the timer bounds how long that can be claimed. A black-holed
          // LiveKit host takes ~15s to reject on its own, which used to be 15s
          // of "Voice connected" with no audio in either direction.
          const generation = armJoinTimeout({
            transport: roomTransport,
            reason: "unreachable",
          });
          void startSfuSession(channelId, peerId, welcomePeers).then((ok) => {
            if (generation !== joinGeneration || state.peerId !== peerId) {
              return;
            }
            clearJoinTimeout();
            if (!ok) {
              refuseTransport({
                transport: roomTransport,
                reason: "unreachable",
              });
              return;
            }
            state.status = "connected";
            publishOwedMic();
            const wasSwitchingRooms = switchingRooms;
            switchingRooms = false;
            if (wasSwitchingRooms) {
              redeclareLocalMedia();
            }
            // A conversation call rings only once we are genuinely in it —
            // never for a join that is about to be refused.
            if (ringOnWelcomeChannelId === channelId) {
              ringOnWelcomeChannelId = null;
              sendCallRing(channelId);
            }
            startSpeakingLoop();
            emit();
          });
          emit();
          break;
        }

        clearJoinTimeout();
        state.status = "connected";
        const wasSwitchingRooms = switchingRooms;
        switchingRooms = false;
        if (ringOnWelcomeChannelId === channelId) {
          ringOnWelcomeChannelId = null;
          sendCallRing(channelId);
        }
        startMeshSession(peerId, welcomePeers);
        if (wasSwitchingRooms) {
          redeclareLocalMedia();
        }
        preservedSelfVoice = null;
        startSpeakingLoop();
        emit();
        break;
      }
      case "voice-transport-unsupported":
        // Usually the server refused before creating a peer: no roster entry
        // of ours ever existed, so there is nothing for anyone else to clean
        // up. `reason: "promoted"` is the other case: we WERE seated and the
        // room moved to a voice server without us, because this socket never
        // negotiated `voice-transport-changed`. The server has already
        // released the seat; the local teardown and the sentence are the same
        // either way, only the sentence differs.
        if (
          state.status === "idle" ||
          message.voiceChannelId !== state.voiceChannelId
        ) {
          return;
        }
        refuseTransport({
          transport: message.transport,
          reason: message.reason === "promoted" ? "promoted" : "unsupported",
        });
        break;
      /**
       * THE ROOM MOVED UNDER US, ON PURPOSE.
       *
       * Somebody turned on a camera the mesh could not carry, so the server
       * promoted the whole room to the SFU (see the promotion section in
       * `server/src/ws/voice.ts`). Our seat, our peer id, our mute, our
       * camera and our share all survive: only the media path changes.
       *
       * Deliberately NOT a rejoin. A rejoin would mint a new peer id, tell
       * everybody we left and arrived, and cost the room a join cue each; the
       * seat is still ours and the server still holds it. So this is the
       * media half of `welcome`'s SFU branch and nothing else, run against
       * the peer id we already have. `startSfuSession` republishes the mic
       * (muted if we are muted), the camera and the screen capture from the
       * state this hook is already holding, which is what "keeping the
       * intent" means here.
       *
       * And without a gap: the mesh keeps playing until the SFU carries each
       * peer. See "following a promotion" above `followPromotion`.
       */
      case "voice-transport-changed": {
        if (
          state.status !== "connected" ||
          message.voiceChannelId !== state.voiceChannelId
        ) {
          return;
        }
        // One-way, and only to a transport this build can actually run.
        // Anything else is ignored and we stay exactly where we are, which is
        // the only safe reading of a frame from a newer server: the room may
        // have moved somewhere we cannot go, and guessing is what produced
        // the split-brain this whole mechanism exists to prevent.
        if (message.transport !== "livekit") {
          return;
        }
        if (state.roomTransport === message.transport) {
          // Already there: a duplicate frame (two publishers, a bus replay)
          // must not tear a live SFU session down and build it again.
          return;
        }
        const peerId = state.peerId;
        if (!peerId) {
          return;
        }
        if (!sessionProvider) {
          // This build cannot run the room's new transport. The server only
          // sends this frame to sockets that declared they can follow it, so
          // reaching here means the two disagree; leaving is the honest
          // answer and matches what the server does to a socket that never
          // declared it at all.
          refuseTransport({ transport: message.transport, reason: "promoted" });
          break;
        }
        // Recorded before the new transport lands: this is the "before" the
        // capacity card compares against (`lib/voice-capacity.ts`). Only the
        // sockets that were seated across the move get this frame, which is
        // exactly who should be told the room grew.
        state.capacityRoseFrom = state.roomTransport ?? "mesh";
        state.roomTransport = message.transport;
        state.notice = translateMessage(promotionNoticeKey(message.reason));
        for (const peer of message.participants) {
          knownPeerIds.add(peer.peerId);
        }
        // The mesh is NOT torn down here. Every peer connection in it keeps
        // carrying audio without any signaling (the server stopped relaying
        // mesh frames when it rewrote the pin, and `sendRelay` stops sending
        // them from this side now that the room reads `livekit`), so it plays
        // on until the SFU carries each peer. Tearing it down first is what
        // made a promotion sound like the call breaking.
        beginMeshHandoff();
        const others = message.participants.filter(
          (peer) => peer.peerId !== peerId,
        );
        void followPromotion(message.voiceChannelId, peerId, others);
        emit();
        break;
      }
      case "voice-join-refused":
        if (
          message.voiceChannelId !== intendedChannelId &&
          message.voiceChannelId !== state.voiceChannelId
        ) {
          return;
        }
        holdingMedia = false;
        resumeToken = null;
        clearResumeGrace();
        if (state.status !== "idle") {
          leaveCall();
        }
        break;
      case "voice-speak-changed":
        if (
          state.status === "idle" ||
          message.voiceChannelId !== state.voiceChannelId
        ) {
          return;
        }
        applyPublishRules(
          message.canSpeak,
          message.canStream ?? message.canSpeak,
          "change",
          message.speakReason ?? null,
        );
        if (message.canManageMusic !== undefined) {
          state.canManageMusic = message.canManageMusic;
        }
        if (message.canUseSoundboard !== undefined) {
          state.canUseSoundboard = message.canUseSoundboard;
        }
        if (message.canManageSoundboard !== undefined) {
          state.canManageSoundboard = message.canManageSoundboard;
        }
        emit();
        break;
      case "voice-audience":
        // Audience mode changed in our room (`docs/plans/AUDIENCE_MODE.md`).
        // The state is what every screen draws; the grant that locks or
        // unlocks OUR mic is `voice-speak-changed`, which the server sends
        // beside this, so nothing here touches the microphone.
        if (
          state.status === "idle" ||
          message.voiceChannelId !== state.voiceChannelId
        ) {
          return;
        }
        state.audience = message.audience;
        if (message.change) {
          state.audienceChange = { ...message.change, at: Date.now() };
        }
        emit();
        break;
      case "peer-joined": {
        const alreadyKnown = knownPeerIds.has(message.peer.peerId);
        knownPeerIds.add(message.peer.peerId);
        identities.set(message.peer.peerId, toIdentity(message.peer));
        manager?.connectToPeer(message.peer.peerId, toIdentity(message.peer));
        manager?.setPeerCameraStreamId(
          message.peer.peerId,
          message.peer.cameraStreamId ?? null,
        );
        manager?.setPeerScreenAudioStreamId(
          message.peer.peerId,
          message.peer.screenAudioStreamId ?? null,
        );
        manager?.setPeerSharingScreen(
          message.peer.peerId,
          message.peer.sharingScreen,
        );
        applyPeerServerMute(message.peer);
        // The mesh emits as it connects; on the SFU nothing else would say
        // that somebody arrived already muted by a moderator.
        emitIfChanged();
        if (!alreadyKnown) {
          playRosterSoundCue("voiceJoin");
        }
        break;
      }
      case "voice-moderation":
        // The moderator's own word on this person's mute, sent to every one
        // of their sockets. The roster says the same, but a delta can be
        // refused while this client's view of the room is out of step (a
        // seat of ours still held for its resume window), and the mic and
        // the soundboard lock must not wait for the next full roster.
        if (
          message.voiceChannelId === state.voiceChannelId &&
          (message.action === "muted" || message.action === "unmuted")
        ) {
          applySelfServerMute(message.action === "muted");
          emit();
        }
        break;
      case "peer-updated": {
        // A rename or a new picture, not an arrival: no join cue, no new
        // connection, and the tile keeps whatever media it already has.
        const identity = toIdentity(message.peer);
        identities.set(message.peer.peerId, identity);
        manager?.setPeerIdentity(message.peer.peerId, identity);
        if (state.self?.peerId === message.peer.peerId) {
          state.self = message.peer;
        }
        applyPeerServerMute(message.peer);
        // The SFU path builds `remotePeers` from LiveKit events, which a
        // rename is not one of, so patch the roster we are already holding
        // rather than waiting for the next thing to happen in the room.
        state.remotePeers = state.remotePeers.map((peer) =>
          peer.peerId === message.peer.peerId
            ? {
                ...peer,
                displayName: message.peer.displayName,
                avatarUrl: message.peer.avatarUrl,
              }
            : peer,
        );
        emit();
        break;
      }
      case "peer-left":
        knownPeerIds.delete(message.peerId);
        identities.delete(message.peerId);
        if (state.serverMutedPeerIds.includes(message.peerId)) {
          state.serverMutedPeerIds = state.serverMutedPeerIds.filter(
            (id) => id !== message.peerId,
          );
        }
        if (state.speakLockedPeerIds.includes(message.peerId)) {
          state.speakLockedPeerIds = state.speakLockedPeerIds.filter(
            (id) => id !== message.peerId,
          );
        }
        manager?.removePeer(message.peerId);
        retiringMesh?.removePeer(message.peerId);
        {
          const entry = remoteAnalysers.get(message.peerId);
          if (entry) {
            entry.dispose();
            remoteAnalysers.delete(message.peerId);
          }
        }
        emitIfChanged();
        playRosterSoundCue("voiceLeave");
        break;
      case "offer":
        if (!knownPeerIds.has(message.from)) {
          return;
        }
        void manager?.handleOffer(message.from, message.sdp);
        break;
      case "answer":
        if (!knownPeerIds.has(message.from)) {
          return;
        }
        void manager?.handleAnswer(message.from, message.sdp);
        break;
      case "ice-candidate":
        if (!knownPeerIds.has(message.from)) {
          return;
        }
        void manager?.handleIceCandidate(message.from, message.candidate);
        break;
      // --- conversation calls ---
      case "call-incoming":
        // Already in (or joining) this call on this device — nothing to answer.
        if (
          state.voiceChannelId === message.conversationId &&
          state.status !== "idle"
        ) {
          return;
        }
        if (
          state.incomingCalls.some(
            (call) => call.conversationId === message.conversationId,
          )
        ) {
          return;
        }
        state.incomingCalls = [
          ...state.incomingCalls,
          {
            conversationId: message.conversationId,
            kind: message.kind,
            caller: message.caller,
          },
        ];
        emit();
        // The ringing card and ringtone cover a focused window; a backgrounded
        // or minimized one gets nothing on screen without this. See
        // `notifyIncomingCall`.
        notifyIncomingCall(
          {
            conversationId: message.conversationId,
            kind: message.kind,
            callerName: message.caller.displayName,
          },
          // No DOM in some test/SSR-ish contexts — default to "focused" so
          // this silently no-ops there rather than throwing, matching how
          // `ActivityContext.windowFocused` defaults elsewhere in this file.
          {
            windowFocused:
              typeof document === "undefined" ? true : document.hasFocus(),
          },
        );
        break;
      case "call-ring-cancelled":
        if (removeIncomingCall(message.conversationId)) {
          emit();
        }
        break;
      // --- live reactions ---
      // Straight out to whoever is drawing, without touching `state`. A
      // coalesced window is an event with a 1.5 second lifetime, not room
      // state, and putting it in the snapshot would re-render the whole call
      // stage four times a second during a burst. See `lib/live-reactions.ts`.
      // --- music queue ---
      // Same treatment as the reactions: a position sample every few seconds
      // must not re-render the stage, so it lives in its own store
      // (`lib/music-store.ts`) and only the dock subscribes.
      case "music":
        receiveMusic(message.channelId, message.state, message.forced === true);
        break;
      case "channel-music":
        state.channelMusic = {
          ...state.channelMusic,
          [message.channelId]: message.track,
        };
        emit();
        break;
      case "live-reactions":
        publishLiveReactions({
          channelId: message.channelId,
          items: message.items,
          seq: message.seq,
        });
        break;
      case "call-declined":
        if (message.conversationId !== state.voiceChannelId) {
          return;
        }
        if (!state.callDeclinedUserIds.includes(message.userId)) {
          state.callDeclinedUserIds = [
            ...state.callDeclinedUserIds,
            message.userId,
          ];
          emit();
        }
        break;
      case "call-ring-state":
        // Every device of ours gets it; only the one in the call has a use.
        if (message.conversationId !== state.voiceChannelId) {
          return;
        }
        state.callRing = {
          state: message.state,
          busyUserIds: message.busyUserIds,
          reason: message.reason,
        };
        // A ring of ours this page does not remember placing.
        if (message.state === "ringing") {
          state.callRungAt ??= Date.now();
        }
        emit();
        break;
      case "voice-stream":
        if (message.channelId !== state.voiceChannelId) {
          return;
        }
        // `hlsUrl` (and `cameraHlsUrl`) may be API-relative (the signed
        // playlist proxy) rather than a full URL, when `LIVE_HLS_SIGNED_URLS`
        // is on. See `resolveLiveHlsStream`.
        state.liveStream = message.stream
          ? resolveLiveHlsStream(message.stream)
          : null;
        // An egress that just started (or stopped) changes what the
        // presenter should be publishing: the ladder transcodes from their
        // track, so a 720p share caps every viewer at 720p.
        void refreshHlsSource();
        emit();
        break;
      case "soundboard-play":
        // A late echo from the room this seat left counts nowhere: the move
        // already dropped its pending sends, and the new room never saw it.
        if (
          message.userId === state.self?.userId &&
          state.status !== "idle" &&
          message.channelId === state.voiceChannelId
        ) {
          noteOwnSoundboardEcho(message.soundId);
        }
        if (
          state.status === "idle" ||
          message.channelId !== state.voiceChannelId ||
          // Muted by this listener: neither heard nor marked.
          isSoundboardUserMuted(message.userId)
        ) {
          break;
        }
        showSoundboardMark({
          userId: message.userId,
          displayName: message.displayName,
          emoji: message.emoji,
          soundId: message.soundId,
        });
        void playSoundboardClip(
          message.soundId,
          () => !state.isDeafened && state.voiceChannelId === message.channelId,
          message.userId,
        );
        break;
      case "channel-live":
        // Every channel this socket may view, in or out of the room. Same
        // URL treatment as `voice-stream`; the room's own `liveStream` is
        // left to that frame so the two never disagree about the room we
        // are actually in.
        {
          const previous = state.channelLive[message.channelId];
          // A NULL WITHOUT `ended` NEVER DROPS A STREAM WE HOLD. The server
          // sets `ended` on a null it can vouch for (its maps and the session
          // table both empty, or the session it just ended). A null without
          // it is a server that could not check, and on 2026-09-14 it was an
          // API machine reading its own empty map for a party live on the
          // other machine: every viewer there had the right stream from
          // `GET /live`, lost it to this frame, and was hung up by the seat
          // backstop. Keep the stream, take the count.
          if (
            !message.stream &&
            previous?.stream != null &&
            message.ended !== true
          ) {
            state.channelLive = {
              ...state.channelLive,
              [message.channelId]: {
                ...previous,
                watching: watchersWithoutSeat(message),
              },
            };
            emit();
            break;
          }
          state.channelLive = {
            ...state.channelLive,
            [message.channelId]: {
              stream: message.stream
                ? resolveLiveHlsStream(message.stream)
                : null,
              watching: watchersWithoutSeat(message),
              // "Ended" is the server's word, or one it already gave: a null
              // that was never vouched for is a channel we have not been
              // told about, and the seat backstop must not read it as over.
              streamEnded: message.stream
                ? false
                : message.ended === true || previous?.streamEnded === true,
            },
          };
        }
        emit();
        break;
    }
  }

  /**
   * Tell the server we are (or are no longer) on this channel's playlist
   * without a seat. Idempotent: the same answer twice sends nothing, so a
   * stage that re-renders is not a second viewer.
   */
  function sendWatchLive(channelId: string, watching: boolean) {
    if (watching) {
      if (watchingChannelId === channelId) {
        return;
      }
      if (watchingChannelId) {
        transport.sendVoice({
          type: "watch-live",
          channelId: watchingChannelId,
          watching: false,
        });
      }
      watchingChannelId = channelId;
      transport.sendVoice({ type: "watch-live", channelId, watching: true });
      return;
    }
    if (watchingChannelId !== channelId) {
      return;
    }
    watchingChannelId = null;
    transport.sendVoice({ type: "watch-live", channelId, watching: false });
  }

  if (typeof globalThis.window?.addEventListener === "function") {
    globalThis.window.addEventListener("pagehide", () => {
      if (intendedChannelId && state.status !== "idle") {
        sendLeave();
        // Chromium often closes `/ws` before the leave frame lands. The
        // keepalive POST can still retire the orphan after the document dies.
        if (state.peerId && resumeToken) {
          beaconVoiceLeave({
            resumePeerId: state.peerId,
            resumeToken,
          });
        }
      }
    });
  }

  // Named, so `takeTheMicrophone` can call the controller's own `join` rather
  // than a second copy of the join logic.
  const controller = {
    onStateChange(cb: (next: VoiceState) => void) {
      listener = cb;
    },

    getState() {
      return snapshot();
    },

    getAnalyser() {
      return pipeline?.analyser ?? null;
    },

    /**
     * The setup half of `dispose()`. `App` calls this from the SAME effect's
     * setup phase that calls `dispose()` from its cleanup — idempotent, so
     * the ordinary case (the listener the constructor already attached is
     * still there) is a no-op, and React StrictMode's replay (cleanup then
     * setup again) correctly re-attaches what its own extra cleanup removed.
     * See `attachDeviceWatcher`'s own comment for the failure this exists
     * to close.
     */
    attachDeviceWatcher,

    /**
     * Releases what this controller registered on shared, page-lifetime
     * objects rather than owning them itself — today that is exactly the
     * `devicechange` listener behind the fallback-microphone notice's
     * recovery. Idempotent: safe to call more than once, and safe to call
     * on a controller that never registered anything (no `mediaDevices`, an
     * old test double).
     *
     * `App` calls this from a cleanup effect keyed on the controller
     * instance, which has never actually fired in production (`transport`
     * has never changed under `App`'s `useMemo`) — it exists for the day
     * something does replace a controller (a future reconnect path, a
     * `transport` that changes), so that replacement is not left with every
     * controller that ever existed still firing `tryRecoverPreferredMic`
     * against its own long-dead `pipeline`.
     */
    dispose() {
      if (deviceChangeHandler) {
        navigator.mediaDevices?.removeEventListener?.(
          "devicechange",
          deviceChangeHandler,
        );
        deviceChangeHandler = null;
      }
    },

    handleSignaling,

    /**
     * One tap. Silent when there is no room: a reaction is a thing said inside
     * a call, and the server drops it on the same rule.
     */
    sendLiveReaction(emoji: LiveReactionEmoji) {
      if (!state.voiceChannelId || state.status !== "connected") {
        return;
      }
      transport.sendVoice({
        type: "live-reaction",
        channelId: state.voiceChannelId,
        emoji,
      });
    },

    /**
     * Declare that this client can obtain SFU sessions. Pass `null` for a build
     * that cannot (mesh-forced), which the server is then told about on join.
     *
     * `legacyTransport` is only consulted when the server's `welcome` carries no
     * `transport` field — i.e. a server older than this protocol, where
     * `GET /api/voice/backend` is the best information available.
     */
    setSessionProvider(
      provider: VoiceSessionProvider | null,
      legacyTransport: VoiceRoomTransport = "mesh",
    ) {
      sessionProvider = provider;
      legacyRoomTransport = provider ? legacyTransport : "mesh";
      // `canPromoteTransport` is read off the provider, and only a mesh room
      // can tell the difference.
      if (state.roomTransport === "mesh") {
        emitIfChanged();
      }
    },

    setIceServers(servers: IceServerConfig[]) {
      if (servers.length === 0) {
        return;
      }
      iceServers = servers as RTCIceServer[];
      manager?.setIceServers(iceServers);
    },

    async retryPeer(peerId: string) {
      await manager?.retryPeer(peerId);
    },

    async join(voiceChannelId: string, options?: VoiceAudioOptions) {
      if (
        intendedChannelId === voiceChannelId &&
        (switchingRooms || state.voiceChannelId === voiceChannelId) &&
        state.status !== "idle"
      ) {
        // THE IDEMPOTENCY GUARD IS NOT ALLOWED TO SWALLOW A MICROPHONE.
        //
        // This early return exists so a double click, a Strict Mode double
        // render or a second click on the channel you are already in does
        // not tear the call down and rebuild it. A seat with NO microphone
        // is the one case where "you are already here" is false: the caller
        // is asking for something this seat does not have.
        //
        // That is exactly the watch party guest flow. A viewer takes an
        // audience seat (`audienceOnly`: no prompt, no device, no pipeline),
        // the host calls them up, they press "Entrar no ar", and
        // `handleWatchPartyGuestGoOnAir` asks for the room WITH a
        // microphone. The server accepts them, the on-air strip appears --
        // and this return sent the whole join to the floor, so the seat
        // still had no microphone and the strip's mic button (which is
        // `toggleMute`, and no-ops without a pipeline) could never unmute
        // them. Seen live on 2026-09-18.
        //
        // `audienceOnly` is the opposite request and keeps the old
        // behaviour: somebody already seated who asks to watch is already
        // watching.
        if (pipeline || micOpening || options?.audienceOnly) {
          return;
        }
        await retakeSeatWithMicrophone(voiceChannelId, options);
        return;
      }
      const fromIdle = state.status === "idle";
      const switching =
        state.status !== "idle" &&
        state.voiceChannelId !== null &&
        state.voiceChannelId !== voiceChannelId;
      if (!fromIdle) {
        preservedSelfVoice = {
          muted: state.isMuted,
          deafened: state.isDeafened,
          muteBeforeDeafen,
        };
      }
      if (switching) {
        resumeToken = null;
        holdingMedia = false;
        clearResumeGrace();
        switchingRooms = true;
        framesForMic = null;
        if (state.self) {
          state.occupancy = overlayOccupancy(
            moveOccupantSeat(
              state.occupancy,
              state.self.userId,
              voiceChannelId,
            ).next,
          );
        }
      }
      // Rings outrank samples if they overlap; kill them before the click cue.
      stopAllSoundLoops();
      if (switching) {
        playCue("voiceLeave");
      }
      if (fromIdle || switching) {
        playCue("voiceJoin");
      }
      state.error = null;
      state.errorKind = null;
      state.notice = null;
      state.transportFailure = null;
      // A live call that is only changing rooms stays "connected" so the
      // status bar never flashes off "Na call" while WebRTC rebuilds.
      if (!switching) {
        state.status = "joining";
      }
      // A channel switch calls join() without leave(), so the previous room's
      // share ids would otherwise leak into the welcome diff and look like
      // newcomers. Empty previous is the locked "join into live shares" rule.
      state.screenSharePeerIds = [];
      state.liveStream = null;
      state.cameraPeerIds = [];
      state.dismissedCameraPeerIds = [];
      state.focusedScreenPeerId = null;
      state.audibleScreenPeerIds = [];
      // A queue belongs to a room. Walking into another one is not a place
      // in its queue, and the welcome will say so anyway.
      state.handRaisedAt = null;
      serverSelfHand = undefined;
      discardPendingHand();
      // Known from the moment we start, not only once the server says welcome —
      // otherwise the UI cannot tell which channel is connecting.
      state.voiceChannelId = voiceChannelId;
      intendedChannelId = voiceChannelId;
      // A seat is counted on the roster; staying on the watch list too would
      // count this person twice.
      sendWatchLive(voiceChannelId, false);
      // Joining a conversation that was ringing us IS the acceptance, so the
      // invitation surface for it comes down; declines belong to the last call.
      removeIncomingCall(voiceChannelId);
      state.callDeclinedUserIds = [];
      state.callRungAt = null;
      state.callMetUserIds = [];
      state.callRing = null;
      // A ring armed for a previous join must not fire for this one.
      if (ringOnWelcomeChannelId && ringOnWelcomeChannelId !== voiceChannelId) {
        ringOnWelcomeChannelId = null;
      }
      // Fresh join: mute-on-join / crowd mute. Already in a call: never
      // take startMuted. A second join() (Strict Mode, drop+click) is
      // not consent to unmute, and the server seat is born unmuted.
      if (fromIdle) {
        const chosenMuted = options?.startMuted ?? state.isMuted;
        // Deafened means muted, whatever the join asked for.
        state.isMuted = state.isDeafened || chosenMuted;
        // When already deafened (a join that timed out after the deafen),
        // `state.isMuted` is the deafen mute, not the choice from before it.
        // Keep the remembered choice; only an explicit startMuted replaces it.
        muteBeforeDeafen = state.isDeafened
          ? (options?.startMuted ?? muteBeforeDeafen ?? chosenMuted)
          : null;
      } else {
        applyPreservedSelfVoice();
      }
      // Never inherit a key held from before the join — there is no keyup owed
      // to us for a press that happened while we were not in a call.
      if (fromIdle) {
        pushToTalkHeld = false;
        voiceActivityOpen = false;
        voiceActivityTracker.clear();
      }
      state.inputMode = options?.inputMode ?? state.inputMode;
      if (options?.vadThreshold !== undefined) {
        applyVadThreshold(options.vadThreshold);
      }
      state.isTransmitting = micShouldBeOpen();
      applyMuteToPipeline();
      emit();

      if (options) {
        audioOptions = {
          inputDeviceId: options.inputDeviceId ?? audioOptions.inputDeviceId,
          inputVolume: options.inputVolume ?? audioOptions.inputVolume,
          processing: options.processing ?? audioOptions.processing,
        };
      }

      const generation = armJoinTimeout();
      let abandoned = () => generation !== joinGeneration;

      try {
        // `voice_join_early`: the seat first, the rest beside it.
        const opening =
          fromIdle && !options?.audienceOnly && joinsBeforeMic()
            ? Symbol("mic")
            : null;
        if (opening) {
          stopMicPipeline(pipeline);
          pipeline = null;
          audienceSeat = false;
          state.isAudienceSeat = false;
          micUnavailable = false;
          state.micUnavailableReason = null;
          micOpening = opening;
          micOwedToSfu = true;
          sendJoin(voiceChannelId);
        }
        abandoned = opening
          ? () => micOpening !== opening || state.status === "idle"
          : abandoned;
        // The join sound first, so that opening the microphone cannot cut it.
        // A seat that opens no microphone has nothing to wait for.
        if (!switching && !options?.audienceOnly && joinWaitsForCue()) {
          await whenCueSettled();
        }
        if (abandoned()) {
          return;
        }
        if (!fromIdle) {
          applyPreservedSelfVoice();
          applyMuteToPipeline();
          sendJoin(voiceChannelId);
          return;
        }
        // Per join, not per controller: the flag from a previous call must
        // not make this seat look like one whose microphone failed.
        micUnavailable = false;
        state.micUnavailableReason = null;
        if (options?.audienceOnly) {
          // The audience seat. No prompt, no device, no notice: see
          // `audienceOnly` above. Muted is the truthful state, not a
          // punishment, and `takeTheMicrophone` is how it changes.
          stopMicPipeline(pipeline);
          pipeline = null;
          audienceSeat = true;
          state.isAudienceSeat = true;
          state.isMuted = true;
          if (state.isDeafened) {
            muteBeforeDeafen = true;
          }
          applyMuteToPipeline();
          sendJoin(voiceChannelId);
          return;
        }
        audienceSeat = false;
        state.isAudienceSeat = false;
        stopMicPipeline(pipeline);
        // The missing-device fallback lives in `createMicPipeline` so that the
        // join path and `swapPipeline` cannot drift apart. This used to be an
        // ad-hoc catch here, which meant joining recovered from an unplugged
        // headset and changing device mid-call did not.
        //
        // Captured before the call for the same reason `swapPipeline` does:
        // a missing-device fallback forgets `audioOptions.inputDeviceId`
        // (`forgetInputDevice`) before this attempt finishes.
        const requestedDeviceId = audioOptions.inputDeviceId;
        let fellBack = false;
        let fellBackLabel: string | null = null;
        const next: MicPipeline = await createMicPipeline(
          audioOptions.inputDeviceId || undefined,
          audioOptions.inputVolume,
          audioOptions.processing,
          forgetInputDevice,
          (label) => {
            if (abandoned()) {
              return;
            }
            fellBack = true;
            fellBackLabel = label;
          },
          // Abandoned (left, timed out, or superseded) while the WASM load
          // or the permission prompt was pending: never open (or keep open)
          // a mic for a join nobody is waiting on.
          () => abandoned(),
          () => {
            // Same guard as the label callback above: this can fire after
            // `loadRnnoiseBinary()` rejects, on the far side of an await, and
            // a join this generation no longer owns must not stamp a notice
            // over whatever superseded it.
            if (abandoned()) {
              return;
            }
            state.notice = translateMessage(
              "voice.notice.noiseSuppressionUnsupported",
            );
          },
        );

        if (abandoned()) {
          stopMicPipeline(next);
          return;
        }

        resolveMicFallback(requestedDeviceId, fellBack, fellBackLabel, next.rawStream);
        pipeline = next;
        micUnavailable = false;
        state.micUnavailableReason = null;
        watchCurrentMic(next);
        applyMuteToPipeline();
        if (opening) {
          micOpeningEnded();
          publishOwedMic();
          emit();
        } else {
          sendJoin(voiceChannelId);
        }
      } catch (err) {
        if (err instanceof MicSetupCancelledError || abandoned()) {
          return;
        }
        if (!fromIdle) {
          applyPreservedSelfVoice();
          applyMuteToPipeline();
          sendJoin(voiceChannelId);
          return;
        }
        // LISTEN-ONLY JOIN. A microphone that cannot be opened: none plugged
        // in, permission refused, another app holding it — used to abort the
        // whole join with an error. On 2026-09-05 a streamer sent ~170 people
        // into a watch party and a visible share of them never got in, on
        // phones that had not granted the mic and laptops without one. None of
        // them needed to talk. So: join anyway, muted, with no pipeline, and
        // say why in the notice. Everything downstream already tolerates a
        // null pipeline (mesh skips addTrack, the SFU skips publish, the mute
        // controls no-op), so this is the join catching up with the rest.
        stopMicPipeline(pipeline);
        pipeline = null;
        micUnavailable = true;
        state.isMuted = true;
        if (state.isDeafened) {
          muteBeforeDeafen = true;
        }
        applyMuteToPipeline();
        const reason = micErrorMessage(err);
        state.micUnavailableReason = reason;
        state.notice = translateMessage("voice.notice.listenOnly", { reason });
        if (micOpening) {
          micOwedToSfu = false;
          micOpeningEnded();
          emit();
        } else {
          sendJoin(voiceChannelId);
        }
      }
    },

    replaceOccupancy(next: Record<string, VoiceParticipant[]>) {
      state.occupancy = next;
      emit();
    },

    leave() {
      audienceSeat = false;
      // The person hung up: whatever the card's rejoin was doing, the next
      // call is a new one with a tally of its own.
      audioHealthCarryOverUntil = 0;
      // And the next seat in this call gets the Rádio's invite again.
      endRadioSeat();
      leaveCall();
    },

    /**
     * GO FROM WATCHING TO TALKING, AND ASK FOR THE MICROPHONE ONLY HERE.
     *
     * The one place in a watch party where a permission prompt is honest:
     * somebody has decided to speak. A refusal here is worth a sentence,
     * because they asked for something and did not get it, which is exactly
     * what was NOT true of the join.
     *
     * IT LEAVES AND REJOINS, AND THAT IS DELIBERATE. Adding a microphone to a
     * seat that has none is not a `replaceTrack`: mesh needs an `addTrack` and
     * a fresh offer to every peer, and the SFU needs a publish. The join path
     * already does both, correctly, on both transports, and has done since
     * before this feature existed. Rebuilding that here as a third negotiation
     * path is how the mesh and the SFU drift apart. The cost is about a second
     * of reconnect at the moment somebody presses a button that says Falar,
     * which is a moment they already expect to take a beat.
     *
     * Refused by the server's rule as well as the browser's: `canSpeak` is
     * SPEAK on the channel, and a party whose stage is closed denies it to
     * @everyone for the length of the show. The button is hidden for an
     * audience the host has not let up; this is the backstop for a shortcut.
     */
    async takeTheMicrophone() {
      const channelId = state.voiceChannelId;
      if (state.status !== "connected" || !audienceSeat || !channelId) {
        return;
      }
      if (!state.canSpeak) {
        state.notice = translateMessage("voice.notice.speakDenied");
        emit();
        return;
      }
      await retakeSeatWithMicrophone(channelId);
    },

    /** WS connection lost mid-call: keep media, reattach on the next welcome. */
    notifyDisconnected() {
      if (state.status === "idle" || !intendedChannelId) {
        return;
      }
      holdingMedia = true;
      clearResumeGrace();
      resumeGraceId = setTimeout(() => {
        resumeGraceId = null;
        if (!holdingMedia) {
          return;
        }
        // Outage lasted longer than the orphan window. Drop the held session
        // but keep the channel so reconnect cold-joins instead of hanging up.
        holdingMedia = false;
        resumeToken = null;
        knownPeerIds.clear();
        joinLeaveAutoMuteAnnounced = false;
        stopSpeakingLoop();
        const closingAnalysers = [...remoteAnalysers.values()];
        remoteAnalysers.clear();
        manager?.dispose();
        manager = null;
        abandonMeshHandoff();
        void teardownSfu();
        for (const entry of closingAnalysers) {
          entry.dispose();
        }
        state.peerId = null;
        state.self = null;
        state.remotePeers = [];
        state.usingSfu = false;
        state.status = "joining";
        emit();
        // Socket already came back but the resume join was never answered.
        // Nobody else will send a join. Cold-join now, with a timeout.
        if (transport.isConnected() && intendedChannelId) {
          armJoinTimeout();
          sendJoin(intendedChannelId);
        }
      }, VOICE_RESUME_GRACE_MS);
      emit();
    },

    /** WS reconnected: resume the same peer id, or rejoin if we have no token. */
    async notifyReconnected() {
      // What this client believes about every room was learned on a socket
      // that is gone; the catch-up on this one says which of it still holds.
      markOccupancyForResync();
      // The server counts watchers per socket, and this is a new socket.
      if (watchingChannelId) {
        transport.sendVoice({
          type: "watch-live",
          channelId: watchingChannelId,
          watching: true,
        });
      }
      if (!intendedChannelId || state.status === "idle") {
        return;
      }
      // A SEAT WITH NO MICROPHONE IS STILL A SEAT. An audience seat
      // (`audienceOnly`) and the listen-only fallback of a mic that would not
      // open both have `pipeline === null` by design, and that is most of the
      // people watching a screen share. This used to read "no pipeline, so
      // the media was dropped, join again", which is `join()`, whose idempotency
      // guard sends a pipeline-less seat to `retakeSeatWithMicrophone`: a
      // `leave-voice-room` carrying the resume pair (which retires the very seat
      // the server was holding for us), then a cold join that also asks for the
      // microphone. Seen in production on 2026-10-24: 74 viewers of one share
      // orphaned, 6 resumed, the rest looped join, orphan, leave, join. Held
      // media and the token are what say a seat is resumable, mic or no mic.
      const seatWithoutMic =
        !pipeline &&
        (audienceSeat ||
          micUnavailable ||
          micOpening !== null ||
          state.peerId !== null);
      const reconnectPath =
        !pipeline && !seatWithoutMic
          ? "retake"
          : holdingMedia || resumeToken
            ? "resume"
            : "cold";
      // Held on the socket that is gone; the new welcome says it all again.
      framesForMic = null;
      reportFaroEvent("voice.reconnect", {
        hadMic: pipeline ? "true" : "false",
        seat: pipeline
          ? "mic"
          : audienceSeat
            ? "audience"
            : micUnavailable
              ? "listen-only"
              : "none",
        path: reconnectPath,
        transport: state.roomTransport ?? "unknown",
        status: state.status,
        hasPeerId: state.peerId ? "true" : "false",
        hasToken: resumeToken ? "true" : "false",
      });
      if (reconnectPath === "retake") {
        // Still opening the microphone for a join the dropped socket never
        // carried: start it over, as before.
        await this.join(intendedChannelId);
        return;
      }
      if (holdingMedia || resumeToken) {
        holdingMedia = true;
        sendJoin(intendedChannelId);
        return;
      }
      state.status = "joining";
      emit();
      armJoinTimeout();
      sendJoin(intendedChannelId);
    },

    /** Auth is gone for good (token provider returned null). Hang up held media. */
    notifyAuthLost() {
      if (state.status === "idle" && !holdingMedia) {
        return;
      }
      leaveCall();
    },

    /**
     * "Mic no stream" level, the mic branch's gain in the running mix.
     * Applied live via `ScreenMix.setMicGain` (a `GainNode.gain.value`
     * write) — no republish, no interruption to the share. A no-op when
     * nothing is mixed yet (mic not in the stream, or not sharing): the
     * next mix reads the stored value itself, see `stream-mix-levels.ts`.
     */
    setStreamMicGain(value: number) {
      writeStreamMixLevels({ micGain: value });
      screenMix?.setMicGain(value);
    },

    /**
     * "Áudio da aba" level, the display branch's gain in the running mix.
     * Same shape as `setStreamMicGain` above: live, no republish.
     */
    setStreamDisplayGain(value: number) {
      writeStreamMixLevels({ displayGain: value });
      screenMix?.setDisplayGain(value);
    },

    /**
     * The mic branch's live level in the running mix, in dBFS, for the
     * mixer's meter. Reads `ScreenMix`'s own ducking analyser
     * (`screen-mix.ts`) rather than standing up a second one. `null` when
     * nothing is mixed yet, or the mic is not in the mix.
     */
    micLevelDb(): number | null {
      return screenMix?.micLevelDb() ?? null;
    },

    /**
     * The MIXED BUS's live level, in dBFS, for the "your broadcast has no
     * sound" warning (`WatchPartyTransmission`, `watch-party-output-
     * silence.ts`). A different question from `micLevelDb`: that one reads
     * the mic branch alone, this one reads what the egress is actually about
     * to receive, post-limiter. `null` while there is no mix at all (no
     * share, or the mic is not in it) — the same "nothing to report" the mic
     * meter uses.
     */
    outputLevelDb(): number | null {
      return screenMix?.outputLevelDb() ?? null;
    },

    /**
     * "Meu mic vai no stream". Takes effect on the running share at once
     * (the mic branch is connected or dropped) and is remembered for the
     * next one.
     */
    async setMicInStream(on: boolean) {
      const generation = ++micInStreamGeneration;
      saveMicInStream(on);
      state.micInStream = on;
      // Freshest answer before `micForScreenMix()` is consulted below: a
      // stale "separada" from a previous, capable server must never pull the
      // mic out of the film on one that cannot carry it any other way.
      await refreshVoiceTrackAvailable();
      if (generation !== micInStreamGeneration) {
        // A later toggle already reset `state.micInStream`/`state.isSharingMic`
        // to what the person actually wants now; applying this call's OWN
        // captured `on` here would overwrite that with a stale answer. The
        // newer call either already applied it (it started after this one's
        // `state.micInStream = on` above) or is itself still in flight and
        // will apply it when its own turn comes.
        return;
      }
      if (state.status === "idle") {
        // Left mid-await: nothing left to apply this to but the switch.
        emitIfChanged();
        return;
      }
      if (screenMix && pipeline) {
        // A mix is up: connect or drop the mic branch in place. `on` alone
        // decides whether the mic reaches the audience AT ALL; `micForScreenMix`
        // is what decides whether it goes in THIS bus or stays out for the
        // voice rung — see `effectiveVoiceSeparated`.
        screenMix.setMic(on ? micForScreenMix() : null);
        state.isSharingMic = on;
        sfuPublicationMuted = null;
        void applyPublicationMute();
        void syncVoiceTrackPublication();
      } else if (
        on &&
        pipeline &&
        screenCaptureStream &&
        screenCaptureIsWatchParty &&
        state.roomTransport === "livekit"
      ) {
        // The share started with the switch off: build the mix now and put
        // the mixed stream on the wire. The SFU republishes the share when
        // audio appears, which a running HLS egress rebinds to; a few
        // seconds of picture, and then the host is heard. `micForScreenMix()`
        // is null in effective "separada", so the mix carries the film alone
        // and the ordinary mic publication (unmuted below, via
        // `applyPublicationMute`) plus `syncVoiceTrackPublication`'s own
        // publication are what reach the room and the voice rung.
        try {
          const source = screenCaptureStream;
          screenMix = createScreenMix(source, micForScreenMix());
          screenCaptureSource = source;
          screenCaptureStream = screenMix.stream;
          state.localScreenStream = screenMix.stream;
          state.isSharingMic = true;
          sfuPublicationMuted = null;
          void applyPublicationMute();
          void syncVoiceTrackPublication();
          void (async () => {
            await manager?.setLocalScreenStream(screenMix!.stream);
            if (sfu) {
              syncWatchPartyPublishCeiling();
              await sfu.publishScreen(screenMix!.stream);
            }
            // The mix only exists from now, so this is the first moment there
            // is a voice to record. Still inside the server's 60 s window if
            // the switch was flipped promptly; after it, the stream carries
            // the voice and the archive simply does not exist for this share.
            await publishMicArchiveIfRecording();
          })();
        } catch {
          screenMix = null;
          screenCaptureSource = null;
        }
      }
      emit();
    },

    /**
     * "Voz: junto com o filme / separada". Takes effect on the running mix
     * at once, the same shape as `setMicInStream`: the film's own audio
     * either gets the mic folded in or does not, and the presenter's
     * ordinary mic publication is muted or unmuted to match — never both
     * carrying the voice, which is the doubling `publicationShouldBeMuted`
     * exists to prevent.
     *
     * A no-op call (same mode) still persists, harmlessly: the caller is the
     * host panel's own toggle, which only ever calls this with a value that
     * changed.
     */
    async setVoiceTrackMode(mode: VoiceTrackMode) {
      if (mode === "separada" && !pipeline) {
        // No microphone this session can publish at all (an audience seat, a
        // mic that never opened): "separada" would mean nobody hears the
        // host, on the stream OR in the room, since there is nothing to
        // exclude from the mix and nothing to unmute either. Stay on
        // "junto" and say why — every time this is asked, not only on an
        // actual transition, or a click that visibly does nothing reads as
        // the control being broken rather than refused.
        saveVoiceTrackMode("junto");
        state.voiceTrackMode = "junto";
        state.notice = translateMessage("voice.notice.voiceTrackNeedsMic");
        emit();
        return;
      }
      saveVoiceTrackMode(mode);
      if (state.voiceTrackMode === mode) {
        return;
      }
      state.voiceTrackMode = mode;
      // Freshest answer before `effectiveVoiceSeparated()` is consulted
      // below — same reasoning as `setMicInStream`.
      await refreshVoiceTrackAvailable();
      if (state.status === "idle") {
        emitIfChanged();
        return;
      }
      if (screenMix && state.isSharingMic) {
        screenMix.setMic(micForScreenMix());
        sfuPublicationMuted = null;
        void applyPublicationMute();
        void syncVoiceTrackPublication();
      }
      emit();
    },
    /**
     * CONVIDADOS: told by whoever holds the party frame whenever `guests` or
     * `guests.onAir` changes. See `setWatchPartyGuests` above (the private
     * function this forwards to) for what it drives.
     */
    setWatchPartyGuests(mode: WatchPartyGuestsMode, onAirUserIds: readonly string[]) {
      setWatchPartyGuests(mode, onAirUserIds);
    },
    setMuted(muted: boolean) {
      if (!pipeline && !micOpening) {
        // Same rule as `toggleMute`: only an explicit unmute asks for a
        // device, and only for a seat the room already lets speak.
        if (!muted) {
          askForMissingMicrophone();
        }
        return;
      }
      preservedSelfVoice = null;
      // A listen-only seat and a moderator mute are not ours to lift. An
      // unmute while deafened also undeafens; an explicit mute while
      // deafened is what undeafen restores.
      writeMicDeafen(muteSet(readMicDeafen(), muted, micLocks()));
      applyMute();
      emit();
    },

    toggleMute() {
      if (!pipeline && !micOpening) {
        // THE BUTTON THAT SAYS UNMUTE HAS TO UNMUTE. A seat with no
        // microphone used to swallow this silently, which is what an invited
        // guest pressing the on-air strip's mic button experienced: a
        // control that did nothing, for ever. Two seats have none, an
        // audience seat and a join whose device could not be opened, and
        // `askForMissingMicrophone` asks for the device for both, when the
        // room already says this person may speak.
        askForMissingMicrophone();
        return;
      }
      preservedSelfVoice = null;
      // Same answer for the button, the shortcut and the desktop menu.
      // Unmute while deafened also undeafens. A speak lock does not move.
      if (!state.canSpeak) {
        return;
      }
      writeMicDeafen(muteToggle(readMicDeafen(), micLocks()));
      applyMute();
      emit();
    },

    /**
     * Put our own hand up or take it down.
     *
     * LOWERING IS ALWAYS AVAILABLE. Nothing gates it: not a moderator's mute,
     * not a listen-only room, not push-to-talk. Raising a hand is asking, and
     * a person who has changed their mind about asking must be able to say so
     * without finding a button that has locked itself.
     *
     * Deliberately NOT gated on `canSpeak` in the other direction either: a
     * stage audience with no microphone is the audience this whole feature is
     * for. It is gated on being in the call, since a queue you are not in the
     * room for is not a queue you can be called from.
     */
    toggleRaisedHand() {
      if (state.status !== "connected" || !state.voiceChannelId) {
        return;
      }
      sendRaisedHand(state.handRaisedAt === null);
      emit();
    },

    toggleDeafen() {
      if (!pipeline && !micOpening) {
        return;
      }
      preservedSelfVoice = null;
      // Deafening mutes for the duration. Undeafen restores the mic from
      // before that, including a mute chosen while deafened.
      writeMicDeafen(deafenToggle(readMicDeafen(), micLocks()));
      applyMute();
      emit();
    },

    /**
     * @param shareSystemAudio On a Windows desktop shell whose picker cannot
     *   ask yet, the user's opt-in to sending the machine's sound. Ignored in
     *   a browser: Chrome 141+ is offered the box in its own picker, and
     *   `restrictOwnAudio` keeps the call out of that tap. False does NOT mean
     *   a silent share: a Chrome tab share still carries that tab's own audio.
     * @param intent Watch party passes `{ preferBrowserTab: true }` so the
     *   picker steers at a tab. That path never takes `shareSystemAudio`.
     */
    async startScreenShare(
      shareSystemAudio = false,
      intent: ScreenCaptureIntent = {},
    ) {
      if (state.status !== "connected") {
        return;
      }
      // Presenting is speaking. The button is hidden for a listener; this is
      // for the keyboard shortcut and the desktop menu.
      if (!state.canStream) {
        state.notice = translateMessage("voice.notice.streamDenied");
        emit();
        return;
      }
      // How big this presenter's camera may be once a watch party goes live
      // on the share. Fired now, not awaited, so the answer is in hand before
      // the egress is.
      refreshPresenterCameraCap();
      // Measured before the check, not after: the whole point of the reading
      // is to decide this, and a stale one from the last room would answer for
      // a link that may have changed since.
      await refreshUplinkMeasurement();
      if (
        isScreenShareAtCap(
          state.screenSharePeerIds,
          state.peerId,
          state.roomTransport,
          canPromoteTransport(),
          meshRoomLink(),
        )
      ) {
        state.error = shareLimitMessage(
          meshShareLimit(),
          canPromoteTransport(),
        );
        state.errorKind = "share";
        state.screenShareError = state.error;
        emit();
        return;
      }

      // Defensive: the UI already hides the affordance where this is missing
      // (see components/voice/capabilities.ts), so reaching here means a
      // programmatic call, not a user tapping a button we should not have shown.
      if (!supportsScreenShare()) {
        state.error = screenShareUnsupportedMessage();
        state.errorKind = "share";
        state.screenShareError = state.error;
        emit();
        return;
      }

      // A share that succeeds supersedes the last one that failed, and the
      // offer to retry without sound has to go with it.
      state.screenShareAudioFailed = false;
      // Same for the macOS "no sound, allow System Audio Recording" card.
      clearMacShareAudioPermission();

      // The standing "leave my mouse out of it" preference, read from its own
      // store rather than passed down four components (it is remembered per
      // person: `lib/screen-capture-cursor.ts`). An explicit `hideCursor` on
      // the intent still wins, so a caller can override it for one share.
      await Promise.all([
        ensureOsCanExcludeCallAudio(),
        ensureLinuxShellShareAudio(),
        ensureMacShellShareAudio(),
      ]);
      const hideCursor = intent.hideCursor ?? getShareCursor() === "hide";
      const captureIntent = { ...intent, hideCursor };
      let captureEnv = liveScreenCaptureEnvironment(intent);
      // WINDOWS DESKTOP, NATIVE SOUND: Chromium is asked for no audio (see
      // `wantsNativeShareAudio`) and the shell is told to offer its own box
      // on the picker that is about to open. A stream the caller already
      // opened (the watch party preview) attached its sound when it was
      // picked, so it is not armed again here. An arm the shell refused
      // falls back to this share's old path before the options are built:
      // they would otherwise ask Chromium for no audio with nothing in its
      // place, which on Windows 11 is sound we used to have.
      let nativeAudio = false;
      // The app pane's own sound (`intent.appAudio`) is the share's sound, so the shell's is not armed at all.
      if (!intent.stream && !intent.appAudio) {
        const armed = await armOrFallBackToChromiumAudio(
          shareSystemAudio,
          captureEnv,
          captureIntent,
        );
        nativeAudio = armed.nativeAudio;
        captureEnv = armed.env;
      }
      const options = screenCaptureOptions(shareSystemAudio, captureEnv, captureIntent);
      // What was actually asked for, not what was ticked. In a browser this is
      // true even unticked, because a tab share carries the tab's own sound and
      // that is a request which can fail on its own; in the shell it is only
      // ever true where the platform can answer it.
      const askedForAudio = options.audio !== false;
      // LINUX DESKTOP: the shell builds its bus only for a request the page
      // armed it for (flag on, the person said yes), never because a request
      // happens to carry audio. Nothing is armed for a stream the caller
      // already opened.
      if (captureEnv.shellLinuxShareAudio && askedForAudio && !intent.stream) {
        await armLinuxShellShareAudio();
      }
      // MACOS DESKTOP: same rule. The shell answers the display request with
      // loopback only after this arm; without it the request is video-only,
      // which is also what an old page gets.
      if (captureEnv.shellMacShareAudio && askedForAudio && !intent.stream) {
        await armMacShellShareAudio();
      }

      let stream: MediaStream;
      // PQP-31: the sound failed and the shell gave the same surface back
      // without it. Said once the share is up.
      let sharedWithoutSoundAfterFailure = false;
      // The shell's own capture of the computer's sound did not attach.
      let nativeAudioFailed = false;
      // Whatever notice was up before this share began, so that a notice THIS
      // share raises about its sound (stripped, failed) is told apart from an
      // older one when deciding whether the no-sound hint has anything to add.
      const noticeBeforeShare = state.notice;
      // A stream the caller already opened (the watch party preview) is
      // published as it is. The picker has already run, the host has already
      // looked at the result, and asking again here would broadcast a
      // different capture from the one they approved.
      if (intent.stream) {
        stream = intent.stream;
      } else {
      // Set when the desktop shell's silent retry shows sound was not the
      // problem: the failure is the picture, and the sound-worded error and
      // the "share without sound" button would both be wrong.
      let audioRuledOut = false;
      // Set when the shell declined to arm a retry without proving anything.
      let armInconclusive = false;
      try {
        stream = await navigator.mediaDevices.getDisplayMedia(options);
      } catch (err) {
        // An elevated Windows shell fails EVERY capture, so neither a silent
        // retry nor "share without sound" can help; say what does.
        if (await shareFailedBecauseElevated(err, getDesktop())) {
          recordCaptureFailed(err, askedForAudio);
          state.error = screenShareErrorMessage(err, { elevated: true });
          state.screenShareError = state.error;
          state.errorKind = "share";
          state.screenShareAudioFailed = false;
          discardPrimedNativeShareAudio();
          emit();
          return;
        }
        const silent = await retryShareWithoutSound({
          err,
          options,
          env: captureEnv,
          desktop: getDesktop(),
          getDisplayMedia: (retry) => navigator.mediaDevices.getDisplayMedia(retry),
          onAudioRuledOut: () => {
            audioRuledOut = true;
          },
          onArmInconclusive: () => {
            armInconclusive = true;
          },
        });
        // The desktop shell answered with nothing. Every such answer is
        // `AbortError: Invalid capture constraints`, a Cancel included, so it
        // is told apart here and never printed as Chromium's sentence
        // (`lib/share-shell-refusal.ts`).
        const desktop = silent ? null : getDesktop();
        const refusal = silent
          ? null
          : await readShellRefusal(err, captureEnv.isDesktopShell, desktop);
        if (silent) {
          stream = silent;
          sharedWithoutSoundAfterFailure = true;
        } else if (refusal !== null) {
          reportShellRefusal(refusal, {
            options,
            shellVersion: desktop?.capabilities?.version,
            platform: desktop?.platform,
            surface: intent.watchParty === true ? "watch-party" : "call",
          });
          discardPrimedNativeShareAudio();
          // Not the sound's fault: the shell refused before any capture
          // opened, so "share without sound" would refuse the same way.
          state.screenShareAudioFailed = false;
          const key = shellRefusalMessageKey(refusal);
          if (key !== null) {
            recordCaptureFailed(err, askedForAudio);
            state.error = translateMessage(key);
            state.screenShareError = state.error;
            state.errorKind = "share";
          }
          // A closed picker is the person's answer: logged above, no error.
          emit();
          return;
        } else {
          // A browser that refuses the *shape* of the request rather than the
          // request itself would otherwise cost the user their screen share
          // entirely, so ask again the old way. Only for the two names that mean
          // "I do not understand this request", because only those are thrown
          // before the picker opens. Everything else (the person cancelling,
          // the OS refusing the capture, the chosen surface failing to start)
          // happens *after* they already chose something, and asking again there
          // would put a second picker on screen with nothing to explain it.
          const shapeRefused =
            err instanceof Error &&
            (err.name === "TypeError" || err.name === "NotSupportedError");
          if (!shapeRefused) {
            recordCaptureFailed(err, askedForAudio);
            state.error = screenShareErrorMessage(err, {
              audioRequested: askedForAudio && !audioRuledOut,
              armInconclusive,
            });
            state.screenShareError = state.error;
            state.errorKind = "share";
            // Everything audio can do to a capture, it does to the whole capture:
            // the video was fine and the person still got nothing. Offer the same
            // share without sound rather than leaving them to work out that the
            // toggle on the other bar is what took their screen away. Cancelling
            // the picker lands here too and is not a failure to recover from.
            // A shell with `silentRetry` already did this above; this is the
            // browser and every older shell.
            state.screenShareAudioFailed =
              askedForAudio &&
              !audioRuledOut &&
              // Chromium itself named the picture: sound is not on trial.
              failedCaptureSource(err) !== "video" &&
              err instanceof Error &&
              err.name !== "NotAllowedError";
            // The audio graph the arm built is for a share that did not happen.
            discardPrimedNativeShareAudio();
            emit();
            return;
          }
          try {
            stream = await navigator.mediaDevices.getDisplayMedia({ video: true });
          } catch (retryErr) {
            recordCaptureFailed(retryErr, false);
            state.error = screenShareErrorMessage(err);
            state.screenShareError = state.error;
            state.errorKind = "share";
            discardPrimedNativeShareAudio();
            emit();
            return;
          }
        }
      }
      }
      const track = stream.getVideoTracks()[0];
      if (!track) {
        for (const t of stream.getTracks()) t.stop();
        recordCaptureFailed(new Error("no video track"), false);
        state.error = translateMessage("voice.error.noVideoTrack");
        state.errorKind = "share";
        state.screenShareError = state.error;
        discardPrimedNativeShareAudio();
        emit();
        return;
      }
      // Fail closed before anyone else hears the mixer. Strip only when
      // exclude is known not to have applied; undefined settings stay.
      //
      // NOT on the macOS shell: there the exclusion is Chromium's tap leaving
      // its own audio process out, and what `getSettings().restrictOwnAudio`
      // says about that tap is not something this code can lean on (the
      // setting was written for the Windows device). The settings are logged
      // instead, so a leak report comes with the facts.
      if (captureEnv.shellMacShareAudio && stream.getAudioTracks().length > 0) {
        try {
          console.warn(
            "[share] mac system audio settings",
            stream.getAudioTracks()[0]?.getSettings?.(),
          );
        } catch {
          // Diagnostics only.
        }
      }
      if (!captureEnv.shellMacShareAudio && stripLeakedSystemAudioTracks(stream)) {
        // A second, separate UA-CH read from `ensureOsCanExcludeCallAudio`
        // above: that one answers "can I offer computer sound", this one
        // answers "do I actually KNOW this is old Windows" -- see
        // `systemAudioStrippedNoticeKey`'s doc comment for why conflating
        // them once asserted "Windows 10" on a platform nobody confirmed.
        const confirmedOldWindows = await ensureConfirmedOldWindowsFromUa();
        state.notice = translateMessage(
          systemAudioStrippedNoticeKey({
            isDesktopShell: captureEnv.isDesktopShell,
            platform: detectPlatform(readPlatformSignals()),
            osCanExcludeCallAudio: captureEnv.osCanExcludeCallAudio,
            confirmedOldWindows,
            // TODO(desktop_share_audio_native): once that runtime flag ships
            // and is exposed to the client (docs/FEATURE_FLAGS.md), read its
            // live value here instead of the constant `false` below.
            desktopAppAvailable: false,
          }),
        );
      }
      // THE APP PANE'S OWN SOUND (`lib/apps/share-audio.ts`). The capture is a
      // picture of the pqp tab, and anything audio it carried would be the
      // call's voices coming back to the people speaking, so whatever it has is
      // dropped and the app's output, handed over through the bridge, is the
      // share's sound. After the strip above on purpose: that one judges tracks
      // the browser made, and this one has no surface to be judged by.
      if (intent.appAudio) {
        for (const leftover of stream.getAudioTracks()) {
          stream.removeTrack(leftover);
          leftover.stop();
        }
        stream.addTrack(intent.appAudio);
      }
      // The watch party preview opened its capture itself, so a silent
      // fallback there is read off the stream it handed over.
      const lostSound =
        !intent.appAudio &&
        (sharedWithoutSoundAfterFailure || lostSoundToFailure(intent.stream));
      if (lostSound && intent.watchParty !== true) {
        if (captureEnv.shellMacShareAudio) {
          // On a Mac the usual reason the sound would not open is the System
          // Audio Recording permission, so the card that opens that pane
          // replaces the generic line.
          raiseMacShareAudioPermission();
        } else {
          state.notice = translateMessage("voice.notice.shareAudioFallback");
        }
      }
      // MACOS DESKTOP: the capture came back with a sound track that is dead
      // (`ended`, never a sample): Electron's documented silent failure when
      // System Audio Recording is not granted. Taken off the stream before it
      // is published, and the presenter is told why.
      if (captureEnv.shellMacShareAudio && askedForAudio && !intent.stream) {
        settleMacShareAudio(stream, () => {
          raiseMacShareAudioPermission();
        });
      }
      // The shell's capture joins the stream here, after the strip (it is
      // not the mixer, so there is nothing in it to strip) and before
      // anything reads the stream's audio: the probe, the watch party mix,
      // the publish. Box unticked or capture refused: a silent share, as
      // before, which the "(sem som)" line already says. A refusal also
      // sends the NEXT share back to the old path (`failedThisSession`), so
      // a Windows 11 machine that cannot do this gets Chromium's loopback
      // back after one silent share instead of every time.
      if (nativeAudio) {
        const attach = await attachNativeShareAudio(stream, {
          // The capture ended under a live share (the stream failed, the
          // device went away, the graph stopped running). The track has been
          // stopped and the next share takes the old path; the presenter and
          // whoever watches their tile are told it is now without sound.
          onEnded: () => {
            noteShareAudioFailed();
            state.isSharingScreenAudio = false;
            state.notice = translateMessage("voice.notice.nativeShareAudioEnded");
            emit();
          },
        });
        // The picture is fine and the sound is not: Chromium was asked for no
        // audio because the shell was going to supply it, so a failed attach
        // is a silent share. Say so rather than leave "why is there no sound"
        // to be discovered by the audience. The box left unticked
        // (`reason: "none"`) is the ordinary silent share and needs no line.
        if (!attach.attached && attach.reason !== "none") {
          nativeAudioFailed = true;
        }
        if (!attach.attached && attach.reason !== "none" && !state.notice) {
          state.notice = translateMessage("voice.notice.nativeShareAudioFailed");
        }
      }
      // LINUX DESKTOP: the sound was never on the display stream. The shell
      // built its "everything but pqp" bus while the picker resolved (only
      // because this request asked for audio, which the page only does once
      // the person said yes and the runtime flag is on); open it and put its
      // track where every other share keeps its sound. Silent on any failure,
      // exactly like a share without the box ticked.
      if (captureEnv.shellLinuxShareAudio && askedForAudio && !intent.stream) {
        const linuxAttach = await attachLinuxShellShareAudio(stream);
        // The person said yes to sound and the bus did not come up (a sound
        // server that went away, a bus that took too long): say so instead of
        // going out silent. The watch party preview has its own line.
        if (linuxAttach === "unavailable" && intent.watchParty !== true && !state.notice) {
          state.notice = translateMessage("voice.notice.shareAudioFallback");
        }
      }
      rememberShareAudioTrack(stream.getAudioTracks()[0] ?? null);
      // The single most effective line in this feature. A capture track carries
      // no content hint by default and the encoder then optimises a screen for
      // sharpness, holding resolution and dropping frames the moment bandwidth
      // tightens. That is right for a spreadsheet and wrong for everything
      // people actually share here: a film, a match, a game. "motion" flips the
      // trade to framerate, which is what makes a share look live rather than
      // like a series of stills. Text loses a little crispness; a film stops
      // stuttering. Guarded because the property is read-only on some older
      // implementations rather than merely ignored.
      // Watch-party measured host fps sawteeth are usually capture surface (tab/YouTube 24fps), not this hint.
      // "detail" only when the presenter chose sharpness (`share-priority.ts`);
      // a watch party's ingest keeps motion whatever was chosen.
      try {
        track.contentHint =
          intent.watchParty === true
            ? "motion"
            : sharePriorityContentHint(getSharePriority());
      } catch {
        // Encoder defaults, working share.
      }
      // `share_high_motion_guard`. Never for a watch party or for a stream the
      // caller opened for one; see `beginShareObservation`. The capture's
      // reported frame rate is read back and, when it is over what was asked
      // for, asked again in place, BEFORE the publish reads it.
      const shareGuardOn =
        intent.shareHighMotionGuard === true &&
        intent.watchParty !== true &&
        !intent.stream;
      const shareBaseFps: 30 | 60 = intent.maxFrameRate === 60 ? 60 : 30;
      const captureCheck = shareGuardOn
        ? await enforceCaptureFrameRate(track, shareBaseFps)
        : null;
      // Empty on Safari and Firefox, on a macOS screen or window share, and
      // whenever the "share audio" box was left unticked. It is the common
      // case, not a failure: the share goes ahead silent, exactly as every
      // share did before this existed.
      // THE HOST'S VOICE IN THE STREAM. A watch party share (the tab
      // picker, `preferBrowserTab`) on the SFU mixes the microphone into
      // the share's audio track before it is published, so the transcode
      // carries it to the people watching from outside. Scoped to LiveKit:
      // a mesh room hands the share's audio to each peer separately and
      // has no seatless audience to reach. The processed mic stream is
      // tapped, so mute stays mute. `lib/screen-mix.ts`.
      // WHAT THE CAPTURE ITSELF CARRIES, read before any mixing: this is the
      // number the silent-film warning and `capturesSystemAudio` are about,
      // and a mixed track always has audio in it whether or not the tab did.
      const hasAudio = stream.getAudioTracks().length > 0;
      screenCaptureIsWatchParty = intent.watchParty === true;
      if (screenCaptureIsWatchParty) {
        // Before `micForScreenMix()` is consulted below: the picker was
        // already open for as long as the host took to choose, so this is
        // very rarely a fresh fetch. See `effectiveVoiceSeparated`'s doc.
        await refreshVoiceTrackAvailable();
      }
      if (screenCaptureIsWatchParty && state.micInStream && !pipeline) {
        // Listen-only seat (no mic could be opened): the switch is on and
        // there is nothing to mix. The pill will say muted; this says why.
        console.warn("[watch-party] mic mix skipped: no microphone pipeline");
      }
      if (
        screenCaptureIsWatchParty &&
        state.roomTransport === "livekit" &&
        pipeline &&
        state.micInStream
      ) {
        try {
          screenMix = createScreenMix(stream, micForScreenMix());
          screenCaptureSource = stream;
          stream = screenMix.stream;
          state.isSharingMic = true;
          // "Junto": the mic is in the share now, so the separate publication
          // goes quiet at once, not on the next mute toggle. "Separada": the
          // film's own audio stays mic-free and this is the opposite move —
          // that same publication is what carries the voice, so it unmutes
          // instead. `applyPublicationMute` reads `effectiveVoiceSeparated()`
          // to tell the two apart; this call is what makes either happen
          // immediately rather than waiting for the next mute toggle.
          sfuPublicationMuted = null;
          void applyPublicationMute();
          void syncVoiceTrackPublication();
        } catch (err) {
          // No WebAudio here, or the graph refused: the share goes out as it
          // is, room-only mic. Said out loud, because a pill reading "só a
          // sala ouve" on a host who expected to be heard is a bug report
          // with no diagnosis attached.
          console.warn("[watch-party] mic mix failed, sharing without it", err);
          screenMix = null;
          screenCaptureSource = null;
          state.notice = translateMessage("voice.notice.micMixFailed");
        }
      }
      watchScreenCapture(stream);
      screenCaptureStream = stream;
      // The red strip is ours and it is now answering a question that has been
      // resolved. Only a share failure is cleared: an unrelated error is not
      // this attempt's to dismiss. Cancelling the picker and then sharing is
      // the common way here, and it used to leave "bloqueado ou cancelado"
      // over the share that was running.
      if (state.errorKind === "share") {
        state.error = null;
        state.errorKind = null;
      }
      state.isSharingScreen = true;
      state.localScreenStream = stream;
      state.isSharingScreenAudio = hasAudio;
      // The browser's silent share: nothing was ticked, or a window was
      // picked. Said once, to the presenter, as the strip every other voice
      // notice uses. `lib/share-no-sound-hint.ts` lists where it stays quiet.
      if (!hasAudio) {
        const noSoundHint = shareNoSoundHint({
          hasAudio,
          isDesktopShell: captureEnv.isDesktopShell,
          watchParty: intent.watchParty === true,
          askedForAudio,
          offeredSystemAudio: options.systemAudio === "include",
          soundLost: lostSound || nativeAudioFailed,
          shareRaisedNotice: state.notice !== noticeBeforeShare,
          platform: detectPlatform(readPlatformSignals()),
          chromium: isChromiumUserAgent(
            typeof navigator === "undefined" ? undefined : navigator.userAgent,
          ),
        });
        if (noSoundHint) {
          state.notice = translateMessage(shareNoSoundHintKey(noSoundHint));
        }
      }
      state.watchPartyShareSilent = lostSound && intent.watchParty === true;
      // A new share answers whatever the last one's dead-picture card said.
      state.shareCaptureHint = null;
      shareStartedAt = Date.now();
      shareGameCaptureHintOn = intent.shareGameCaptureHint === true;
      // Decided here, from the surface the picker returned, so the UI can say
      // "this is going out" at the one moment the presenter can still change
      // their mind. `getSettings` is guarded because a track handed over by a
      // shell or an older engine need not implement it.
      let displaySurface: string | undefined;
      try {
        displaySurface = track.getSettings().displaySurface;
      } catch {
        // Unknown surface reads as "not a monitor", which is the quiet answer.
      }
      state.isSharingSystemAudio = capturesSystemAudio({
        displaySurface,
        hasAudio,
      });
      // `share.endedEarly` needs the surface, the sound and the transport as
      // they were when the share went out.
      shareEarlyRecord = {
        surface: shareSurface(displaySurface),
        audio: lostSound || nativeAudioFailed ? "failed" : hasAudio ? "with" : "without",
        transport: shareTransport(state.roomTransport),
      };
      // Same moment, same rule, different consequence: the presenter asked for
      // their pointer to be left out and this surface carries it anyway. Said
      // now, while they can still pick a different surface.
      //
      // The desktop shell's own picker never offers a tab, only screens and
      // windows (`electron/lib/display-sources.js`), so a share started
      // there is always one of the two surfaces this warning is about,
      // whether or not the engine's `getSettings()` says so. Reported
      // Electron/Chromium versions have shipped this track without a usable
      // `displaySurface` (electron/electron#39226), and `cursorRidesAlong`
      // treats an absent one as "no problem" on purpose, for Safari and
      // Firefox, engines that genuinely never carry it. That reading is not
      // available on the shell, so it is not trusted there: an absent
      // surface falls back to the one the picker structurally guarantees,
      // instead of the warning silently never firing on the one platform
      // this feature was reported from.
      const cursorSurface =
        displaySurface ?? (isDesktopApp() ? "window" : displaySurface);
      state.isShareCursorVisible = cursorRidesAlong({
        displaySurface: cursorSurface,
        hideCursor,
        canControl: canControlShareCursor(),
      });
      emit();

      try {
        await manager?.setLocalScreenStream(stream);
        if (sfu) {
          syncWatchPartyPublishCeiling();
          await sfu.publishScreen(stream);
        }
        // After the SFU publish, not before. Live HLS looks up the
        // SCREEN_SHARE track the moment this frame lands; announcing first
        // made every staging start miss the track and fall back to WebRTC.
        announceSharing();
        // The share is on the wire; watch that it stays there.
        ensureScreenPublishWatchdog();
        // Readable from `pqpShareHealth()` for every share, and under
        // `share_high_motion_guard` for the ones the flag covers.
        beginShareObservation(
          track,
          shareBaseFps,
          shareGuardOn,
          intent.shareGameCaptureHint === true,
        );
        shareCaptureCheck = captureCheck;
        if (captureCheck?.enforced) {
          console.warn("[pqp] share capture rate re-applied", captureCheck);
        }
        // Not awaited, on purpose: the party must not wait on a side
        // recording, and the server polls for this track for a minute after
        // the session starts precisely because it lands a beat late.
        void publishMicArchiveIfRecording();
      } catch (err) {
        state.error = screenShareErrorMessage(err);
        state.errorKind = "share";
        state.screenShareError = state.error;
        // The first publish, not a republish; the enum has one word for both.
        await stopScreenShareInternal("republish-failed");
        emit();
      }
    },

    async stopScreenShare() {
      await stopScreenShareInternal("user-stopped");
      emit();
    },

    /**
     * Push the cursor preference onto a share that is already running.
     *
     * Making somebody stop a film and start it again to get rid of a pointer
     * is a poor answer, and `applyConstraints` is the right one: it changes a
     * live track in place, no renegotiation, nobody's picture drops. It is
     * only called where the engine says it can honour the constraint, because
     * WebKit demonstrated the failure mode this guards against: the promise
     * RESOLVES on an engine that ignores the member entirely, so a successful
     * call proves nothing and would light a green control over an unchanged
     * picture. No engine says yes today (see `lib/screen-capture-cursor.ts`),
     * so today this returns having done nothing and the toggle stays hidden
     * mid-share. It is here so the day one does, a live share follows.
     */
    async applyShareCursor(preference: ShareCursor) {
      const track = screenCaptureStream?.getVideoTracks()[0];
      if (!track || !canControlShareCursor()) {
        return;
      }
      try {
        await track.applyConstraints({
          cursor: cursorConstraintFor(preference),
        } as MediaTrackConstraints);
      } catch {
        // Overconstrained or refused. The share is untouched and still live,
        // which is the outcome that matters; the next share asks again.
        return;
      }
      state.isShareCursorVisible = false;
      emit();
    },

    /**
     * Push a capture fps onto a share that is already running.
     *
     * applyConstraints in place: no picker, no renegotiation, nobody's
     * picture drops. A browser that refuses leaves the share as it was;
     * the next share asks again. Mesh encodings re-read the track's
     * delivered fps so a 60 capture is not still published at 30.
     */
    async applyScreenFrameRate(fps: 30 | 60) {
      const track = screenCaptureStream?.getVideoTracks()[0];
      if (!track || typeof track.applyConstraints !== "function") {
        return;
      }
      // Under the guard the capture's constraints are the guard's to write
      // (a bare `{ frameRate }` here would replace the whole set and drop the
      // size ceiling it keeps), so the new rate becomes the top of its ladder.
      if (shareGuard) {
        await shareGuard.rebase(fps);
        return;
      }
      try {
        await track.applyConstraints({
          frameRate: { ideal: fps, max: fps },
        });
      } catch {
        return;
      }
      // The senders read the delivered rate for their `maxFramerate` and
      // ceiling. This used to call `setScreenQuality` with the same rung, which
      // returns early, so a share moved to 60 kept encoding under 30.
      manager?.retuneScreenSenders?.();
      await sfu?.refreshScreenFrameRate?.();
    },

    /** Promote a share to the large tile. No-op if they are not sharing. */
    focusScreenShare(peerId: string) {
      if (!state.screenSharePeerIds.includes(peerId)) {
        return;
      }
      state.focusedScreenPeerId = peerId;
      state.audibleScreenPeerIds = audibleScreenPeerIds(
        state.screenSharePeerIds,
        peerId,
      );
      emit();
    },

    /** Stop watching one share: no picture, no sound, tile kept as a way back. */
    dismissShare(peerId: string) {
      if (state.dismissedSharePeerIds.includes(peerId)) {
        return;
      }
      state.dismissedSharePeerIds = [...state.dismissedSharePeerIds, peerId];
      state.audibleScreenPeerIds = audibleScreenPeerIds(
        state.screenSharePeerIds.filter(
          (id) => !state.dismissedSharePeerIds.includes(id),
        ),
        state.focusedScreenPeerId,
      );
      emit();
    },

    /** Hide one person's camera on this screen only. */
    dismissCamera(peerId: string) {
      if (state.dismissedCameraPeerIds.includes(peerId)) {
        return;
      }
      state.dismissedCameraPeerIds = [...state.dismissedCameraPeerIds, peerId];
      emit();
    },

    /** Undo that. */
    watchCamera(peerId: string) {
      if (!state.dismissedCameraPeerIds.includes(peerId)) {
        return;
      }
      state.dismissedCameraPeerIds = state.dismissedCameraPeerIds.filter(
        (id) => id !== peerId,
      );
      emit();
    },

    /** Undo that. */
    watchShare(peerId: string) {
      if (!state.dismissedSharePeerIds.includes(peerId)) {
        return;
      }
      state.dismissedSharePeerIds = state.dismissedSharePeerIds.filter(
        (id) => id !== peerId,
      );
      state.audibleScreenPeerIds = audibleScreenPeerIds(
        state.screenSharePeerIds.filter(
          (id) => !state.dismissedSharePeerIds.includes(id),
        ),
        state.focusedScreenPeerId,
      );
      emit();
    },

    // --- conversation calls -----------------------------------------------

    /**
     * Start a conversation call: join its room and, once the server welcomes
     * us in, ring the absent participants. Ringing waits for `welcome` because
     * the join is where access, blocks and the room's transport are enforced —
     * a refused join must ring nobody.
     */
    async joinConversationCall(
      conversationId: string,
      options?: VoiceAudioOptions,
    ) {
      ringOnWelcomeChannelId = conversationId;
      await this.join(conversationId, options);
    },

    /**
     * Ring the conversation again from the seat we already have: nobody came,
     * or they left. Joining again would do nothing, we are in the room.
     */
    ringAgain(conversationId: string) {
      if (
        state.status !== "connected" ||
        state.voiceChannelId !== conversationId
      ) {
        return;
      }
      state.callDeclinedUserIds = [];
      state.callMetUserIds = [];
      sendCallRing(conversationId);
      emit();
    },

    /** Accepting an incoming call is joining its room — no extra frame. */
    async acceptIncomingCall(
      conversationId: string,
      options?: VoiceAudioOptions,
    ) {
      await this.join(conversationId, options);
    },

    /** Refuse the ring. The caller is told; our other devices stop ringing. */
    declineIncomingCall(conversationId: string) {
      transport.sendVoice({ type: "call-decline", conversationId });
      if (removeIncomingCall(conversationId)) {
        emit();
      }
    },

    /**
     * Dismiss the surface on this device only — no frame is sent, the other
     * participants keep ringing, and the call stays joinable from the panel.
     */
    dismissIncomingCall(conversationId: string) {
      if (removeIncomingCall(conversationId)) {
        emit();
      }
    },

    /**
     * Camera on/off. Off by default, always; nothing turns it on but this.
     *
     * Mesh publishes it as a second video track alongside any screen share
     * (the roster's `cameraStreamId` is what lets receivers tell them apart);
     * LiveKit publishes it as a `Camera`-source track. Both are told about
     * every transition, and the capture is released the moment it stops being
     * sent — a webcam light with nothing behind it is not acceptable.
     */
    async toggleCamera() {
      if (state.status !== "connected") {
        return;
      }
      if (cameraCaptureStream) {
        await stopCameraInternal();
        emit();
        return;
      }
      if (!state.canStream) {
        state.notice = translateMessage("voice.notice.streamDenied");
        emit();
        return;
      }
      await refreshUplinkMeasurement();
      if (
        isCameraAtCap(
          state.cameraPeerIds,
          state.peerId,
          state.roomTransport,
          canPromoteTransport(),
          meshRoomLink(),
        )
      ) {
        state.error = cameraLimitMessage(
          meshCameraLimit(),
          canPromoteTransport(),
        );
        state.errorKind = null;
        emit();
        return;
      }
      let stream: MediaStream;
      try {
        // Asks for the chosen quality with `ideal` constraints and falls back
        // to the bare request on refusal — see `lib/video-quality.ts`. It used
        // to be a plain `{ video: true }` here, which is why every call in this
        // product was capped at 640x480.
        stream = await captureCamera(
          (constraints) => navigator.mediaDevices.getUserMedia(constraints),
          // The EFFECTIVE quality, not the chosen one: a camera opened in the
          // middle of a watch party this machine is feeding must be captured
          // small, not captured at 720p and shrunk a tick later.
          currentCameraQuality(),
          cameraDeviceId || undefined,
        );
      } catch (err) {
        // A camera error, so a share that starts later does not clear it.
        state.errorKind = null;
        state.error =
          err instanceof Error && err.name === "NotAllowedError"
            ? translateMessage("voice.error.cameraBlocked", desktopContext())
            : err instanceof Error && err.message
              ? err.message
              : translateMessage("voice.error.cameraFailed");
        emit();
        return;
      }
      const track = stream.getVideoTracks()[0];
      if (!track) {
        for (const t of stream.getTracks()) {
          t.stop();
        }
        state.error = translateMessage("voice.error.cameraFailed");
        state.errorKind = null;
        emit();
        return;
      }
      // The same argument the screen share makes, for the same reason: a face
      // on a call is motion, not a document. Without the hint the encoder
      // optimises for sharpness and pays with frame rate, which is what makes a
      // talking head look like a slideshow the moment the link tightens.
      // Guarded because the property is read-only on some older engines.
      try {
        track.contentHint = "motion";
      } catch {
        // Encoder defaults, working camera.
      }
      // The camera being unplugged (or revoked by the OS) must read as "off",
      // not as a frozen tile.
      track.onended = () => {
        void stopCameraInternal();
        emit();
      };
      cameraCaptureStream = stream;
      state.isCameraOn = true;
      state.localCameraStream = stream;
      emit();
      // Announced before the track is added so receivers can classify the
      // incoming video on arrival; the manager re-checks on the roster anyway.
      transport.sendVoice({
        type: "set-camera",
        streamId: stream.id,
        uplinkBps: state.uplinkBps ?? undefined,
      });
      try {
        await manager?.setLocalCameraStream(stream);
        if (sfu) {
          await sfu.publishCamera(stream);
        }
      } catch (err) {
        state.errorKind = null;
        state.error =
          err instanceof Error && err.message
            ? err.message
            : translateMessage("voice.error.cameraFailed");
        await stopCameraInternal();
        emit();
      }
    },

    /**
     * Choose what the camera is asked for. `auto` is the default.
     *
     * SAFE BY CONSTRUCTION, because this is a setting a person can change in
     * the middle of a live call. Nothing here can end with a dead camera:
     * `applyCameraQuality` never rejects, `setCameraMaxBitrate` swallows an
     * encoder that refuses, and neither re-captures — the track on the wire is
     * the same track throughout, so the worst outcome is a picture that stayed
     * the size it already was.
     *
     * The capture half only applies to a camera that is already open. A closed
     * one needs nothing: `toggleCamera` reads `videoQuality` when it opens.
     */
    async setVideoQuality(next: VideoQuality) {
      if (next === videoQuality) {
        return;
      }
      videoQuality = next;
      // The CHOICE is stored above; what goes on the wire is the choice under
      // the watch-party cap, so picking 1080p mid-party stores 1080p and keeps
      // publishing 360p until the share ends.
      const applied = currentCameraQuality();
      const maxBitrate = cameraBitrateFor(applied);
      manager?.setCameraMaxBitrate(maxBitrate);
      await sfu?.setCameraMaxBitrate(maxBitrate);
      // The screen half, on both transports, and unconditionally: the mesh
      // manager and the SFU session each hold the choice for a share that has
      // not started yet, so this is not only about the sender on the wire.
      manager?.setScreenQuality(next);
      await sfu?.setScreenQuality(next);
      const track = cameraCaptureStream?.getVideoTracks()[0];
      if (track) {
        await applyCameraQuality(track, applied);
        // The capture is a different size now, and on the SFU the simulcast
        // ladder was solved against the size it used to be. This republishes
        // only when the set of rungs actually changed; see the session.
        await sfu?.reconcileCameraLadder();
      }
    },

    getVideoQuality(): VideoQuality {
      return videoQuality;
    },

    /**
     * Which webcam to ask for. Empty is the browser default.
     *
     * Stored even while the camera is off, so the next `toggleCamera` uses it.
     * A change while the camera is already open re-captures and replaces the
     * live track, the same way a mic switch does. The new track is swapped
     * into the original MediaStream so the announced id stays put: mesh
     * `replaceTrack` does not fire `ontrack`, and a late joiner must see the
     * same msid the roster already has. Re-announcing a fresh stream id is
     * what made a switched camera look like a screen share.
     */
    async setCameraDevice(deviceId: string) {
      if (cameraDeviceId === deviceId) {
        return;
      }
      cameraDeviceId = deviceId;
      if (!cameraCaptureStream || state.status !== "connected") {
        return;
      }
      let incoming: MediaStream;
      try {
        incoming = await captureCamera(
          (constraints) => navigator.mediaDevices.getUserMedia(constraints),
          videoQuality,
          cameraDeviceId || undefined,
        );
      } catch (err) {
        // A camera error, so a share that starts later does not clear it.
        state.errorKind = null;
        state.error =
          err instanceof Error && err.name === "NotAllowedError"
            ? translateMessage("voice.error.cameraBlocked", desktopContext())
            : err instanceof Error && err.message
              ? err.message
              : translateMessage("voice.error.cameraFailed");
        emit();
        return;
      }
      const track = incoming.getVideoTracks()[0];
      if (!track) {
        for (const t of incoming.getTracks()) {
          t.stop();
        }
        state.error = translateMessage("voice.error.cameraFailed");
        state.errorKind = null;
        emit();
        return;
      }
      try {
        track.contentHint = "motion";
      } catch {
        // Encoder defaults, working camera.
      }
      track.onended = () => {
        void stopCameraInternal();
        emit();
      };
      const current = cameraCaptureStream;
      for (const old of current.getVideoTracks()) {
        current.removeTrack(old);
        old.stop();
      }
      incoming.removeTrack(track);
      current.addTrack(track);
      for (const leftover of incoming.getTracks()) {
        leftover.stop();
      }
      emit();
      try {
        await manager?.setLocalCameraStream(current);
        if (sfu) {
          await sfu.publishCamera(current);
        }
      } catch (err) {
        state.errorKind = null;
        state.error =
          err instanceof Error && err.message
            ? err.message
            : translateMessage("voice.error.cameraFailed");
        await stopCameraInternal();
        emit();
      }
    },

    // --- end conversation calls ---------------------------------------------

    /**
     * Per-peer playback level. Keyed by user id, not peer id: the server mints a
     * fresh peer id on every join, so a peer-keyed setting would reset whenever
     * that person reconnected.
     */
    setPeerVolume(userId: string, volume: number) {
      state.peerVolumes = withPeerVolume(
        state.peerVolumes,
        userId,
        Math.min(1, Math.max(0, volume)),
      );
      savePeerVolumes({ peer: state.peerVolumes, screen: state.screenVolumes });
      emit();
    },

    /** The same knob for a person's screen audio. See `screenVolumes`. */
    setScreenVolume(userId: string, volume: number) {
      state.screenVolumes = withPeerVolume(
        state.screenVolumes,
        userId,
        Math.min(1, Math.max(0, volume)),
      );
      savePeerVolumes({ peer: state.peerVolumes, screen: state.screenVolumes });
      emit();
    },

    setInputVolume(volume: number) {
      audioOptions.inputVolume = clampVolume(volume);
      if (pipeline) {
        pipeline.gainNode.gain.value = audioOptions.inputVolume;
      }
    },

    /**
     * The input mode is a preference, not a renegotiation.
     *
     * Switching mid-call touches nothing but `track.enabled` and the SFU's
     * publication flag, so the call does not so much as flicker: no new
     * `getUserMedia`, no `replaceTrack`, no SDP. That is the whole reason the
     * gate lives in `micShouldBeOpen()` rather than in how the track is built.
     */
    setInputMode(mode: VoiceInputMode) {
      if (state.inputMode === mode) {
        return;
      }
      state.inputMode = mode;
      // A key held while the mode changes is owed a keyup that may never be
      // recognised as ours. Drop it and start closed. Voice activity starts
      // closed too: the speaking loop reopens it on the next frame that is
      // actually above the line.
      pushToTalkHeld = false;
      voiceActivityOpen = false;
      voiceActivityTracker.clear();
      applyMute();
      emit();
    },

    /**
     * Sensitivity for voice-activity mode. Mid-call it only changes the
     * tracker threshold — no recapture, no renegotiation.
     */
    setVadThreshold(threshold: number) {
      const next = parseVadThreshold(threshold);
      if (vadThreshold === next) {
        return;
      }
      applyVadThreshold(next);
      syncVoiceActivityGate();
    },

    /**
     * The push-to-talk key (or the hold button) going down or up.
     *
     * Idempotent, and a no-op outside push-to-talk mode — a stray release from
     * a listener that has not been torn down yet must never be able to close a
     * voice-activity mic, and a stray press must never open one.
     */
    setPushToTalkActive(active: boolean) {
      if (state.inputMode !== "push-to-talk") {
        pushToTalkHeld = false;
        return;
      }
      if (pushToTalkHeld === active) {
        return;
      }
      pushToTalkHeld = active;
      applyMute();
      emitIfChanged();
    },

    async setInputDevice(deviceId: string) {
      const previousDeviceId = audioOptions.inputDeviceId ?? "";
      if (previousDeviceId === deviceId) {
        return;
      }
      // A person picking a device outranks the automatic recovery a
      // `devicechange` may have started, however the two race — see
      // `tryRecoverPreferredMic`'s two cases. The token invalidates a
      // recovery attempt already parked; the flight count (held for the
      // whole pick, not just its start) is what stops one that begins while
      // THIS is still working.
      micRecoveryGeneration += 1;
      manualMicPicksInFlight += 1;
      audioOptions.inputDeviceId = deviceId;
      try {
        await swapPipeline("Failed to switch microphone");
      } finally {
        manualMicPicksInFlight -= 1;
      }
    },

    /**
     * "Arrumar" on the audio self-repair's card: reopen the microphone,
     * replay and resubscribe what we cannot hear, or rejoin with a
     * microphone, by what the card is about. See `lib/audio-health-monitor.ts`.
     */
    async repairAudio() {
      await audioHealth.repair();
    },

    /** The close (x) on that card. Quiet for that problem for the rest of the call. */
    dismissAudioHealthPrompt() {
      audioHealth.dismiss();
    },

    /**
     * The close (x) on the fallback-microphone notice.
     *
     * Remembers the exact fallback closed — the device that was wanted
     * paired with the one that answered — so a reconnect's mic recapture
     * does not reopen it later this call, while a different fallback (the
     * saved device changing, or a new substitute) still gets its own notice.
     * `leaveCall` forgets the closed key, so a new call can show it again.
     */
    /**
     * The close (x) on the stage's red strip. Every error there is a
     * statement about something that already happened, and the person has
     * read it; nothing else clears it before they leave the room.
     */
    dismissError() {
      if (!state.error) {
        return;
      }
      state.error = null;
      state.errorKind = null;
      state.screenShareAudioFailed = false;
      emit();
    },

    dismissMicFallbackNotice() {
      if (!state.micFallback) {
        return;
      }
      if (activeMicFallback) {
        dismissedMicFallbackKey = micFallbackKey(
          activeMicFallback.preferredDeviceId,
          activeMicFallback.openedDeviceId,
        );
      }
      state.micFallback = null;
      emit();
    },

    /**
     * Echo cancellation / noise suppression / auto gain.
     *
     * These are `getUserMedia` constraints, so the track has to be captured
     * again — but the *call* does not have to notice. `replaceTrack` on the
     * existing senders swaps the media under a live `RTCRtpSender` without
     * touching the SDP, so there is no renegotiation, no ICE, and no gap where
     * a peer sees us leave. The same is true of LiveKit's `replaceTrack`.
     * Applying these by rejoining would have been visible to the whole room.
     */
    async setMicProcessing(processing: MicProcessing) {
      if (sameMicProcessing(audioOptions.processing, processing)) {
        return;
      }
      audioOptions.processing = processing;
      await swapPipeline("Failed to apply microphone processing");
    },

    hasMeshWarning() {
      return state.remotePeers.length >= MESH_VOICE_WARNING;
    },

    /**
     * Watch mode without a seat: "I am on this channel's HLS playlist"
     * (`true`) or "I stopped" (`false`). The server answers with a
     * `channel-live` carrying the new count. Never sent for the room we are
     * in; a seat is already counted on the roster. Survives a reconnect
     * (`notifyReconnected` re-announces it) and ends on `join`.
     */
    /**
     * `GET /api/channels/:id/live`, for a socket that opened the channel
     * before it received a `channel-live`. Never overwrites what the socket
     * has already been told: the frame is newer than the request by
     * definition, and the seed is only there to cover the gap before it.
     */
    seedChannelLive(
      channelId: string,
      live: {
        stream: LiveHlsStream | null;
        watching: number;
        viewers?: number;
        ended?: boolean;
      },
    ) {
      const previous = state.channelLive[channelId];
      // An entry we hold only because of a null the server could not vouch
      // for is not an answer, and the route's is: let it through. Anything
      // else stands, because the socket is the live source and this seed is
      // the one-time catch-up behind it.
      if (previous && (previous.stream !== null || previous.streamEnded)) {
        return;
      }
      state.channelLive = {
        ...state.channelLive,
        [channelId]: {
          stream: live.stream ? resolveLiveHlsStream(live.stream) : null,
          watching: watchersWithoutSeat(live),
          // ONLY WHEN THE SERVER VOUCHED FOR IT. The route asks the session
          // table (PR 598) and says `ended` when it got an answer; a null
          // WITHOUT it is a query that failed, not a party that is over, and
          // reading it as an end is what hangs a viewer up. Same contract as
          // the `channel-live` frame.
          streamEnded: live.stream == null && live.ended === true,
        },
      };
      emit();
    },

    setWatchingLive(channelId: string, watching: boolean) {
      if (
        watching &&
        state.voiceChannelId === channelId &&
        state.status !== "idle"
      ) {
        return;
      }
      sendWatchLive(channelId, watching);
    },
  };

  return controller;
}

export type { PeerConnectionState, RemotePeer };
