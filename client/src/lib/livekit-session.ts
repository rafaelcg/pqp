import type { VoiceSessionInfo } from "@pqp/shared";
// Type-only: erased at compile time, so this does not pull the (heavy,
// dynamically-imported-below) livekit-client runtime into this module's
// eager bundle.
import type { ReconnectPolicy } from "livekit-client";
import type { PeerConnectionState, RemotePeer } from "./peer-connection-manager";
import type { ReceiveQuality } from "./receive-quality";
import { drainJitterMs } from "./reconnect-jitter";
import { emitNetworkHint } from "./network-hints";
import { registerRemoteVideoBinding } from "./remote-video-binding";
import {
  createAdaptiveStreamSettings,
  nudgeElementMeasure,
  subscribeViewerFullscreen,
} from "./viewer-fullscreen";
import { screenCaptureCeiling } from "./screen-capture-ceiling";
import {
  earlyShareQuality,
  shareFastStartQualityActive,
} from "./share-fast-start";
import { sfuIceServers } from "./sfu-ice-servers";
import { audioSelfHealEnabled } from "./audio-self-heal-flag";
import {
  createRemoteAudioDelivery,
  type RemoteAudioPlan,
} from "./remote-audio-delivery";
import {
  createRemoteVideoDelivery,
  type DeliveryPublication,
} from "./remote-video-delivery";
import { watchShellWindowHidden } from "./shell-window-hidden";
import {
  isInPictureInPicture,
  watchPictureInPicture,
} from "./picture-in-picture";
import {
  cameraBitrateFor,
  cameraProfileFor,
  cameraSimulcastRungs,
  presenterCameraSimulcastRungs,
  DEFAULT_VIDEO_QUALITY,
  hlsSourceTopHeight,
  HLS_HELD_720_BITRATE,
  LARGE_ROOM_SCREEN_BITRATE,
  LARGE_ROOM_SCREEN_HEIGHT,
  screenBitrateFor,
  SCREEN_60FPS_BITRATE_FACTOR,
  screenSimulcastPlan,
  screenShareSimulcastEnabled,
  screenShareDegradationPreference,
  screenShareScaleResolutionDownBy,
  clampScreenPlanToCapture,
  type CameraLayer,
  type HlsSourceInput,
  type ScreenSimulcastPlan,
  type VideoQuality,
} from "./video-quality";
import { publishMaxFrameRateFromTrack } from "./hls-capture-rate";
import {
  DEFAULT_SHARE_PRIORITY,
  type SharePriority,
} from "./share-priority";
import type { ShareGuardCeiling } from "./share-high-motion-guard";
import { guardedLayerFramerates } from "./share-guard-layers";
import {
  decideScreenResolutionRecovery,
  initialScreenResolutionRecovery,
  readScreenEncodeSample,
  refundScreenResolutionKick,
  SCREEN_RESOLUTION_REFUND_LIMIT,
} from "./screen-resolution-recovery";
import {
  qualityFromLiveKit,
  type LiveKitConnectionQuality,
  type VoiceLinkQuality,
} from "./voice-link-quality";
import {
  measureKbps,
  measurePacketDelta,
  pickActiveVideoSenderLayer,
  registerVoiceStatsSource,
  statRows,
  summariseAudioStats,
  summariseStats,
  type AudioReceiverSample,
  type AudioStatsSample,
  type CandidatePairSample,
  type VideoReceiverSample,
  type VideoSenderRole,
  type VideoSenderSample,
  type VoiceStatsSnapshot,
} from "./voice-stats-probe";

export const HLS_SOURCE_DROP_SAMPLES = 3;
/**
 * How often the stuck-resolution watchdog reads the share's sender. The
 * `setHlsSource` tick is 2 s but other callers reconcile in between, and a
 * send rate over a few hundred milliseconds is noise.
 */
export const SCREEN_RESOLUTION_SAMPLE_MS = 1_500;
export const HLS_SOURCE_RAISE_SAMPLES = 3;
/** After a capture-height change, ignore further height moves for this long. */
export const HLS_SOURCE_HEIGHT_DWELL_MS = 30_000;

function asLiveKitQuality(value: unknown): LiveKitConnectionQuality {
  if (
    value === "excellent" ||
    value === "good" ||
    value === "poor" ||
    value === "lost" ||
    value === "unknown"
  ) {
    return value;
  }
  return "unknown";
}

/**
 * The shape of the two stats calls `livekit-client` puts on its video tracks,
 * spelled locally so the sampler can duck-type a publication's track rather
 * than `instanceof` a class that only exists after the dynamic import.
 */
interface ReceiverStatsLike {
  timestamp: number;
  bytesReceived?: number;
  framesDecoded?: number;
  frameWidth?: number;
  frameHeight?: number;
  decoderImplementation?: string;
  packetsLost?: number;
  freezeCount?: number;
  totalFreezesDuration?: number;
  framesDropped?: number;
}
interface SenderStatsLike {
  timestamp: number;
  bytesSent?: number;
  frameWidth?: number;
  frameHeight?: number;
  framesPerSecond?: number;
  framesSent?: number;
  targetBitrate?: number;
  qualityLimitationReason?: string;
  qualityLimitationDurations?: Record<string, number>;
  pliCount?: number;
  nackCount?: number;
  rid?: string;
}

/** Where a session starts before anybody has chosen a quality. */
const DEFAULT_CAMERA_MAX_BITRATE_BPS = cameraBitrateFor(DEFAULT_VIDEO_QUALITY);
const DEFAULT_SCREEN_MAX_BITRATE_BPS = screenBitrateFor(DEFAULT_VIDEO_QUALITY);

/** Both video senders hold 30 fps and pay in resolution. See `video-quality.ts`. */
const VIDEO_MAX_FRAMERATE = 30;

/**
 * LiveKit SFU media path (Phase 5).
 *
 * Presence still rides the app WebSocket — the SFU only replaces the *media*
 * transport. Participant identity is the WS-assigned peer id, so the roster,
 * speaking rings, and occupancy UI work unchanged against `RemotePeer[]`.
 *
 * `livekit-client` is imported dynamically so mesh deployments never download it.
 */

/**
 * THE ONE TRACK NOBODY PLAYS.
 *
 * A watch-party host on a deployment with `LIVE_HLS_MIC_ARCHIVE` on publishes
 * a SECOND copy of their processed microphone under this name, so the server
 * can write the voice to its own file beside the HLS segments and a clip can
 * later be cut with the film and the voice on separate tracks. Nothing in the
 * room is meant to hear it: the seated room already hears the host once, and
 * this track is that same voice again.
 *
 * IT IS A `Track.Source.Microphone` PUBLICATION, deliberately, and the name is
 * the only thing that tells it apart. Pitfall 14: `liveKitPublishGrant` sends
 * `canPublishSources: ["microphone"]` to anybody holding SPEAK without STREAM,
 * and LiveKit treats a non-empty list as an allowlist that `Unknown` is not
 * in — a track published under an invented source is refused by the media
 * server while the host's own app shows it live and unmuted.
 *
 * Which makes the receive side load-bearing rather than an optimisation: to
 * every other client this looks exactly like the presenter's microphone, and
 * filing it would overwrite their real voice stream with a duplicate. So
 * `TrackSubscribed` drops it AND unsubscribes, which is what stops the SFU
 * sending the bytes at all. The same rule is in the Android and iOS clients.
 */
export const MIC_ARCHIVE_TRACK_NAME = "mic-archive";

/** Remote voices whose receiver stats the audio self-repair reads per tick. */
const MAX_AUDIO_RECEIVER_READS = 8;
/**
 * A stats read that never settles must not hold the shared sample hostage:
 * the video readouts and the call rating wait on the same tick.
 */
const AUDIO_STATS_READ_TIMEOUT_MS = 1_000;

/** The promise's value, or undefined when it rejects or takes longer than `ms`. */
function settleWithin<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(undefined);
      },
    );
  });
}

/**
 * The unambiguous, opt-in signal for `LIVE_HLS_VOICE_TRACK`'s "separada"
 * mode: a SECOND publication of the processed mic, under this name, exactly
 * the shape `MIC_ARCHIVE_TRACK_NAME` already is and for the same reason.
 *
 * WHY A SECOND PUBLICATION RATHER THAN READING THE ORDINARY MIC. The server
 * could in principle attach the presenter's standing microphone publication
 * to the camera/voice egress whenever it finds one — but that publication
 * exists (muted or not) for every presenter with a mic, "separada" chosen or
 * not, `LIVE_HLS_VOICE_TRACK` on or off. Its LiveKit mute state is not a safe
 * proxy for "the host wants this on the stream" either: mute flips for
 * push-to-talk, deafen and SPEAK being revoked, none of which are this
 * decision. A Farol review on the first version of this feature caught
 * exactly that: with the flag on, every host with a microphone got a
 * camera+voice or voice-only egress regardless of which mode they had
 * actually chosen, so a "junto" host was in `CAMERA_RUNG_WITH_VOICE` anyway.
 * A distinctly-named publication, started and stopped exactly when the
 * client's own `voiceTrackMode` and `isSharingMic` say so, is a fact the
 * server can trust the same way it already trusts `MIC_ARCHIVE_TRACK_NAME`.
 *
 * Published ALONGSIDE the ordinary (unmuted, in "separada") mic publication,
 * not instead of it: the room needs the ordinary one (this one is dropped
 * and unsubscribed by every other client, exactly like the archive), and the
 * server's camera/voice egress needs this one specifically, so it never has
 * to guess which of a presenter's several microphone-sourced publications is
 * the one meant for it.
 */
export const VOICE_TRACK_NAME = "voice-track";

/**
 * CONVIDADOS (`docs/plans/WATCH_PARTY_GUESTS.md` §5.2): the presenter's mixed
 * bus — their own microphone plus every accepted guest's, built by
 * `lib/stage-mix.ts` — published under this name in exactly the shape
 * `VOICE_TRACK_NAME` is: a second `Microphone` source, told apart by name
 * because a publish grant is an allowlist of *sources* (pitfall 14).
 *
 * MUTUALLY EXCLUSIVE WITH `VOICE_TRACK_NAME`, never both at once: `guests`
 * being anything but `off` is what forces "separada" for the length of the
 * party (§5.3), so `stage-mix` replaces `voice-track` as the presenter's
 * carrier rather than sitting beside it. The server's picker prefers
 * `stage-mix` over `voice-track` for exactly this reason (see
 * `STAGE_MIX_TRACK_NAME` in `server/src/voice/hls-egress.ts`).
 */
export const STAGE_MIX_TRACK_NAME = "stage-mix";

export interface LiveKitSession {
  /** Publish (or re-publish) the processed mic track. */
  publish(stream: MediaStream): Promise<void>;
  /** Swap the published track after a mic device change. */
  replaceTrack(stream: MediaStream): Promise<void>;
  setMuted(muted: boolean): Promise<void>;
  /**
   * Publish a screen share: its video track, plus the system-audio track when
   * the capture came with one (Chrome tab shares, mostly). Both go up under
   * their own LiveKit source, so receivers never have to guess.
   */
  publishScreen(stream: MediaStream): Promise<void>;
  /**
   * Publish the host's voice a second time, for the watch-party archive, under
   * the name `mic-archive`. Only ever called while a watch-party share is up
   * and the server has said it is recording (`micArchive` on
   * `GET /api/live-hls/config`); a no-op otherwise. See
   * `MIC_ARCHIVE_TRACK_NAME`.
   */
  publishMicArchive(stream: MediaStream): Promise<void>;
  /** Stop publishing it. Safe to call when nothing is published. */
  unpublishMicArchive(): Promise<void>;
  /**
   * Publish the host's voice a second time, under the name `voice-track`, so
   * `reconcileCameraEgress` can attach it to the camera/voice rung. Only ever
   * called while `voiceTrackMode` is "separada" and the mic is meant to reach
   * the audience (`isSharingMic`); a no-op call is harmless. See
   * `VOICE_TRACK_NAME`.
   */
  publishVoiceTrack(stream: MediaStream): Promise<void>;
  /** Stop publishing it. Safe to call when nothing is published. */
  unpublishVoiceTrack(): Promise<void>;
  /**
   * Publish (or replace) the CONVIDADOS stage mix under `stage-mix`. Called
   * every time the mixed bus's output track changes identity — a guest
   * joining or leaving rebuilds the underlying `MediaStreamTrack` — so this
   * always republishes with `replaceTrack` semantics, never leaving two
   * `stage-mix` publications up at once. See `STAGE_MIX_TRACK_NAME`.
   */
  publishStageMix(stream: MediaStream): Promise<void>;
  /** Stop publishing it. Safe to call when nothing is published. */
  unpublishStageMix(): Promise<void>;
  /** Stop publishing the screen share, audio half included. */
  unpublishScreen(): Promise<void>;
  /** Withdraw only the screen's audio, leaving the picture published. */
  unpublishScreenAudio(): Promise<void>;
  /** Publish a camera video track (conversation calls). */
  publishCamera(stream: MediaStream): Promise<void>;
  /**
   * Republish a live camera when its capture size moved across a rung of the
   * simulcast ladder. A no-op when the ladder is unchanged, which is the
   * common case; see the implementation for why a blink is only spent on a
   * genuine change.
   */
  reconcileCameraLadder(): Promise<void>;
  /**
   * This machine's share is what a watch party is broadcasting, so the camera
   * publishes the presenter's ladder (`presenterCameraSimulcastRungs`: one
   * fallback layer directly under the capture) instead of the call's. Takes
   * effect on the next publish or `reconcileCameraLadder`. Returns whether
   * the camera on the wire now needs that reconcile (its ladder differs from
   * the one this mode wants), so a caller with nothing else to change can
   * skip a call that would be a no-op.
   */
  setCameraPresenter(on: boolean): boolean;
  /**
   * Change the camera's bitrate ceiling on an already-published track.
   *
   * The SFU twin of the mesh manager's method of the same name, so the quality
   * selector means the same thing on both transports. Publishing is what
   * carries the ceiling for a camera turned on *after* the choice; this is for
   * one turned on before it.
   */
  setCameraMaxBitrate(maxBitrate: number): Promise<void>;
  /**
   * Change the screen share's bitrate ceiling on an already-published track.
   *
   * NO BUDGET SPLIT HERE, DELIBERATELY, and it is the difference that matters
   * between the transports. A mesh presenter uploads one copy of the screen per
   * peer, so its ceiling has to be divided by the room; an SFU presenter
   * uploads exactly one copy however many people are watching, and dividing it
   * would throw away the single biggest thing the SFU buys. The chosen ceiling
   * therefore applies whole. What the *user* asked for means the same thing on
   * both transports; what the room costs does not, because it genuinely is not
   * the same.
   */
  setScreenMaxBitrate(maxBitrate: number): Promise<void>;
  /**
   * `share_high_motion_guard`: hold the published screen under the guard's
   * current step (a frame-rate ceiling on every encoding and a scale on the
   * top layer's bitrate), and remember it so a later plan change does not undo
   * it. Null lifts it. In place: no republish, no new sid, and a no-op for a
   * watch party's ingest, which the guard never touches. Optional so a test
   * double need not know about it.
   */
  setScreenGuardCeiling?(ceiling: ShareGuardCeiling | null): Promise<void>;
  /**
   * Frames or pixels first under pressure (`share-priority.ts`), in place on
   * the published share. A watch party's HLS source ignores it and stays on
   * `maintain-framerate`. Optional so a test double need not know about it.
   */
  setScreenPriority?(priority: SharePriority): Promise<void>;
  /**
   * Re-read the published capture's frame rate and re-apply the screen's
   * `maxFramerate` and ceiling, after the frame rate was changed in place with
   * `applyConstraints`. Without it a share moved from 30 to 60 kept encoding
   * at 30 under the 30 fps ceiling. Optional for test doubles.
   */
  refreshScreenFrameRate?(): Promise<void>;
  /**
   * The published screen's sender stats, for the guard and `pqpShareHealth`.
   * Empty when nothing is published.
   */
  getScreenSenderReports?(): Promise<RTCStatsReport[]>;
  /**
   * The presenter's chosen quality, as a ladder rather than a number.
   *
   * `setScreenMaxBitrate` moves the top layer's ceiling and nothing else. This
   * also decides the top layer's *size* and which smaller layers go up under
   * it (`screenSimulcastPlan`), and it is where the large-room cap lives: a
   * room past `LARGE_ROOM_PARTICIPANTS` holds the top at 720p unless 1080p
   * was chosen by name. A share already on the wire is republished only when
   * its top height changes; a ceiling-only change moves the sender in place.
   */
  setScreenQuality(quality: VideoQuality): Promise<void>;
  /**
   * The live HLS ladder transcoding from this share, or null. Raises the
   * published top layer past the large-room cap when the ladder's top rung
   * needs a bigger source than 720p and the measured uplink can feed it.
   */
  setHlsSource(next: HlsSourceInput | null): Promise<void>;
  /**
   * The host's "Qualidade da transmissão" ceiling for THIS watch-party share,
   * in picture lines (720 by default, 1080 on opt-in), or null when the share
   * is not a watch party. Set before `publishScreen` so the capture is held at
   * the chosen height from the first frame and the HLS egress, which binds to
   * the top published layer at session start, never sees a taller one. A
   * change mid-share applies to the next share, not the running one.
   */
  setScreenHlsPublishHeight(height: number | null): void;
  /**
   * The largest layer this viewer accepts from every remote video publication,
   * applied to what is subscribed now and to whatever arrives later.
   */
  setReceiveQuality(quality: ReceiveQuality): Promise<void>;
  /**
   * Which remote sounds this listener wants at all.
   *
   * Deafen, a person turned to zero, a moderator's mute and a share whose
   * sound is off are all states in which the `<audio>` element already plays
   * nothing; this is what stops the server sending the bytes as well. See
   * `remote-audio-delivery.ts`, which owns the rule and the reasoning.
   */
  setAudioDelivery(plan: RemoteAudioPlan): void;
  /** Stop publishing the camera video track. */
  unpublishCamera(): Promise<void>;
  disconnect(): Promise<void>;
  /** True while the LiveKit room is actually connected (not merely constructed). */
  isConnected(): boolean;
  /**
   * True while a microphone publication exists, muted or not. The audio
   * self-repair reads it to tell "nothing published" from "published and
   * silent". Optional so a test double need not know about it.
   */
  hasMicPublication?(): boolean;
  /**
   * Unsubscribe and resubscribe one participant's microphone, for a voice
   * the server says is speaking and that never arrives here. Resolves false
   * when there was nothing to resubscribe. Optional for test doubles.
   */
  resubscribeVoice?(peerId: string): Promise<boolean>;
  /**
   * True while THIS participant's own screen share is actually on the wire: the
   * room is connected and a ScreenShare publication exists whose track is live
   * and unmuted. False the moment the publication is gone, muted or its track
   * ended — which is what a WS-resume/reconnect can leave behind without any
   * event the app was listening for (the 2026-09-16 watch-party incident). The
   * presenter's truthful "AO VIVO" and the auto-republish both read this; it is
   * a pure read and never touches the publication.
   */
  screenPublishLive(): boolean;
}

export interface LiveKitIdentity {
  userId: string;
  displayName: string;
  avatarUrl: string | null;
}

interface ConnectOptions {
  session: VoiceSessionInfo;
  /** Identity metadata from the WS roster, keyed by peer id. */
  lookupIdentity: (peerId: string) => LiveKitIdentity | undefined;
  onPeersChanged: (peers: RemotePeer[]) => void;
  onError: (message: string) => void;
  /**
   * The list `/api/ice-servers` gave this tab, as stored for the mesh path.
   * Forwarded to both of the SDK's peer connections when it carries a relay;
   * see `sfuIceServers` for why a list without one is not forwarded at all.
   */
  iceServers?: readonly RTCIceServer[];
  /**
   * The share on the wire is a new publication (new track sid) while the
   * capture is the same. Fires after a quality pick or a room-size change
   * republished under a different layer set, and after `publishScreen`
   * replaced a live share. The HLS egress is bound to a sid, so the server
   * needs to hear about this to restart it on the new one.
   */
  onScreenRepublished?: () => void;
}

function connectionStateFor(subscribed: boolean): PeerConnectionState {
  return subscribed ? "connected" : "connecting";
}

export async function connectLiveKit({
  session,
  lookupIdentity,
  onPeersChanged,
  onError,
  iceServers,
  onScreenRepublished,
}: ConnectOptions): Promise<LiveKitSession> {
  const {
    Room,
    RoomEvent,
    Track,
    LocalAudioTrack,
    ConnectionState,
    VideoPreset,
    VideoQuality: LayerQuality,
    DefaultReconnectPolicy,
  } = await import("livekit-client");

  /**
   * LiveKit's own engine reconnect (an already-connected room's link to the
   * SFU drops — a media-box restart, a network blip) retries its FIRST
   * attempt at 0ms (`DefaultReconnectPolicy`'s own delay table starts at 0;
   * jitter is only added from the second retry on). A deploy that bounces
   * the SFU alongside the API drops every open room's engine connection at
   * once, so that immediate first retry is the same thundering herd as
   * CLAUDE.md pitfall 10/11 and item C7 of
   * docs/plans/WATCH_PARTY_POSTMORTEM_2026-09-12.md, just against the SFU
   * instead of `/ws`. Spread only that first attempt, across the same
   * window `realtime.ts` uses for a drain-shaped WS close; every later
   * retry keeps LiveKit's own steady-state backoff untouched.
   */
  const defaultReconnectPolicy = new DefaultReconnectPolicy();
  const reconnectPolicy: ReconnectPolicy = {
    nextRetryDelayInMs(context) {
      if (context.retryCount === 0) {
        return drainJitterMs();
      }
      return defaultReconnectPolicy.nextRetryDelayInMs(context);
    },
  };

  /**
   * ADAPTIVE STREAM IS ON, AND HOW IT MEETS AN EXPLICIT CHOICE. Verified
   * against livekit-client 2.21.0 (`RemoteTrackPublication.emitTrackUpdate`):
   * with `adaptiveStream` the library measures each attached element and asks
   * the SFU for the smallest layer that covers it; a manual
   * `setVideoQuality(q)` names the highest layer this side accepts; and when
   * both are set the library sends the SMALLER of the two (the adaptive
   * dimensions, or the dimensions of layer `q`, whichever is less). So the
   * two do not fight: the explicit pick is a ceiling, adaptive still saves
   * below it, and "Auto" is simply no ceiling (`VideoQuality.HIGH`). This is
   * a little tighter than the docs' "manual overrides adaptive", and it is
   * the behaviour this product wants, because the point is bandwidth.
   *
   * The library only measures elements it has been given through
   * `RemoteVideoTrack.attach`, and the tiles set `srcObject` themselves, so
   * every video stream handed out below carries a binding that introduces the
   * element. See `remote-video-binding.ts`; without it adaptive streaming
   * would stop the picture after the first tab switch.
   *
   * THE ELEMENT IS MEASURED IN REAL PIXELS WHILE THE STAGE IS FULLSCREEN. The
   * library's default density is 1 up to a device pixel ratio of 2, so a
   * fullscreen share on a 1080p laptop at 150% scaling (a 1280x720 CSS
   * viewport) asked for 720 lines and drew an upscaled 720p copy on a 1080
   * line screen. `createAdaptiveStreamSettings` answers "screen" only while
   * fullscreen; see `viewer-fullscreen.ts`. The object is a getter and not
   * `{ pixelDensity: "screen" }` for that reason.
   */
  const room = new Room({
    adaptiveStream: createAdaptiveStreamSettings(),
    dynacast: true,
    reconnectPolicy,
  });

  /** The largest layer this viewer asks for. Applied to every subscription. */
  let receiveQuality: ReceiveQuality = "auto";

  /**
   * One screen lifecycle op at a time (publish, unpublish, reconcile). A second
   * request waits its turn. Declared here, ahead of the `room.on(...)`
   * registrations below, rather than beside `reconcileScreenPlan` further down:
   * Firefox can fire `ParticipantConnected` synchronously inside
   * `room.connect()`, before this function has finished running past its own
   * later statements, and that handler calls `reconcileScreenPlan`, which reads
   * this variable. A `let` declared after that point would still be in its
   * temporal dead zone when the handler fires, throwing `ReferenceError: can't
   * access lexical declaration 'reconciling' before initialization` and
   * dropping the connection. Chromium happens not to fire the event that early,
   * so this only showed up in Firefox. See the regression test in
   * `livekit-session-firefox-join.test.ts`.
   */
  let reconciling: Promise<void> | null = null;

  function enqueueScreenOp<T>(fn: () => Promise<T>): Promise<T> {
    const result = (reconciling ?? Promise.resolve())
      .catch(() => undefined)
      .then(fn);
    reconciling = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
  /** Track we published, kept so we can replace/mute it later. */
  let published: InstanceType<typeof LocalAudioTrack> | null = null;
  /**
   * One microphone publish at a time, in the order they were asked for.
   *
   * A publish is an unpublish of the current clone and a publish of a new
   * one, with two awaits in between, and Settings can ask for several in a
   * second (pick a noise mode, flip echo cancellation, pick another mode:
   * each one is a `swapPipeline`, and each new pipeline stops the one
   * before it). Interleaved, the later call's `unpublishTrack` of the same
   * old clone returns at once while the earlier one's is still negotiating,
   * so the earlier call reached `published = ...` LAST: it unpublished the
   * live microphone the later call had just put up and published its own
   * clone of a track the later swap had already stopped. The room then got
   * no packets at all from that person until their next mic change
   * (measured 2026-10-20, five changes in a row, LiveKit 1.13.10). Run in
   * order, the last request is always the one left on the wire.
   *
   * A request that has not started yet when a newer one arrives is dropped
   * in its favour: its pipeline is already stopped by then, and publishing
   * it anyway would make the setting the person actually ended on wait
   * behind a full unpublish and publish cycle per click. Both callers then
   * settle with the newer publish.
   */
  let micPublishing: Promise<void> | null = null;
  /** Microphone publishes asked for and not settled yet. */
  let micPublishesOpen = 0;
  /** Counts `setMuted` calls: one that waited yields to a newer one. */
  let micMuteAsks = 0;
  /** The publish waiting its turn, if any. A newer request takes it over. */
  let pendingMicPublish: { stream: MediaStream; done: Promise<void> } | null =
    null;
  /** Where the audio self-repair's receiver reads resume next tick. */
  let audioReadCursor = 0;
  /** The watch-party voice archive publication, kept so it can be withdrawn. */
  let publishedMicArchive: InstanceType<typeof LocalAudioTrack> | null = null;
  /** The "separada" voice-track publication, kept so it can be withdrawn. */
  let publishedVoiceTrack: InstanceType<typeof LocalAudioTrack> | null = null;
  /** The CONVIDADOS stage-mix publication, kept so it can be withdrawn. */
  let publishedStageMix: InstanceType<typeof LocalAudioTrack> | null = null;
  /** Raw screen-share track we published, kept so we can unpublish it later. */
  let publishedScreenTrack: MediaStreamTrack | null = null;
  /** Raw camera track we published, kept so we can unpublish it later. */
  let publishedCameraTrack: MediaStreamTrack | null = null;
  /** The ladder the camera on the wire went up under. Null while off. */
  let publishedCameraRungs: readonly CameraLayer[] | null = null;
  /** See `setCameraPresenter`. */
  let cameraPresenter = false;
  /**
   * How many times a write that did nothing but raise the share's priority
   * was refused. Every engine we ship to accepts `priority` (Chrome and
   * Safari use it, Firefox ignores it), so a refusal is most likely
   * transient and is asked again on the next pin; after
   * `SENDER_PRIORITY_MAX_FAILURES` the browser is taken at its word. It is
   * its own write, AFTER the layer pin, so it can never cost the pin.
   */
  let senderPriorityFailures = 0;
  const SENDER_PRIORITY_MAX_FAILURES = 3;
  /**
   * The watch-party share's stuck-resolution watchdog. See
   * `screen-resolution-recovery.ts`; reset with every new share.
   */
  let screenResolutionRecovery = initialScreenResolutionRecovery();
  let screenResolutionSampledAt = 0;
  /** Refused kicks in a row; see `refundScreenResolutionKick`. */
  let screenResolutionRefunds = 0;
  /** The ceiling the next camera publish will carry. See `setCameraMaxBitrate`. */
  let cameraMaxBitrate = DEFAULT_CAMERA_MAX_BITRATE_BPS;
  /** The ceiling the next screen publish will carry. See `setScreenMaxBitrate`. */
  let screenMaxBitrate = DEFAULT_SCREEN_MAX_BITRATE_BPS;
  /**
   * The tallest layer a watch-party share may publish, in picture lines, as
   * the host chose it ("Qualidade da transmissão"). Null for any share that
   * is not a watch party — the cap does not touch an ordinary call. Set by
   * `setScreenHlsPublishHeight` before the share is published so the capture
   * is constrained from the first frame, and folded into the plan's own HLS
   * ceiling (`maxPublishHeight`) so the declared layers agree. See
   * `WATCH_PARTY_MAX_PUBLISH_HEIGHT`.
   */
  let screenHlsPublishHeight: number | null = null;
  /** The presenter's chosen quality; with the room size it makes the plan. */
  let screenQuality: VideoQuality = DEFAULT_VIDEO_QUALITY;
  /**
   * The live HLS ladder transcoding from this presenter's share, and the
   * uplink measurement that says whether it can be fed at the ladder's top.
   * Null unless an egress is actually running on this channel.
   */
  let hlsSource: HlsSourceInput | null = null;
  /** The plan the share on the wire was published under. Null while not sharing. */
  let publishedScreenPlan: ScreenSimulcastPlan | null = null;
  /**
   * THE DECLARED LAYERS ARE DECIDED ONCE PER BROADCAST AND THEN HELD.
   *
   * Set the moment `setHlsSource` first sees a live ladder (and kept through
   * the restart gap when that source goes null), and cleared when the share
   * stops. While it is set, `reconcileScreenPlan` refuses to republish: it
   * moves the ceiling in place instead, which no viewer sees, and leaves the
   * layer set alone.
   *
   * WHY, and it is a production incident rather than a precaution. A republish
   * is a new track sid, a new Track Composite egress, a new `startedAt` and a
   * new playlist URL, so it rebuffers EVERY seatless viewer. The plan depends
   * on `participantCount()` and on `hlsSource`, and `use-voice.ts` resamples
   * the presenter's uplink into `setHlsSource` every two seconds, so once
   * `hlsSourceTopHeight` started requiring a MEASURED uplink (the right fix
   * for a starved 1080p layer) any measurement wobbling across the threshold
   * could republish the track. Production on 2026-09-09 logged six teardowns
   * in sixteen minutes on one continuous party, two of them
   * `screen-track-replaced` with nobody touching the share, and Rafael saw the
   * stream stop every few seconds to minutes on web and iOS.
   *
   * THE RESTART GAP IS THE SAME INCIDENT, STILL OPEN ON 2026-09-10. Every
   * `screen-track-replaced` stop clears `liveStream` for a few seconds while
   * egress rebuilds. The client then calls `setHlsSource(null)`, which used
   * to make `broadcastIsLive()` false and **skip the pin guard entirely**,
   * so a large-room (or weak-uplink) plan immediately republished 1080→720
   * (new sid) the moment the previous egress had died — and the next
   * `hlsStarted` saw that new sid and tore down again. PQPTV looped that
   * for minutes; viewers 404'd on the previous `startedAt` while the LIVE
   * pill stayed up. The pin therefore does NOT ask whether the ladder is
   * still reported live: it holds until the share itself stops.
   *
   * A better decision arriving later is not worth a rebuffer for the whole
   * audience, and certainly not repeatedly.
   *
   * RAISES AND DROPS DO NOT REPUBLISH WHILE PINNED. 2026-09-10 production
   * proved the "sustained streak then republish" escape was the stall loop
   * itself: three 2 s uplink ticks (~4–6 s after `hlsStarted`) unpublished
   * the share, LiveKit minted a new sid, the API tore the ladder down with
   * `screen-track-replaced`, viewers 404'd the old `startedAt`, and the
   * next raise/drop did it again. Ceiling moves in place; layers stay put
   * until the host stops sharing. Quality by name (`force`) used to be the
   * one allowed blink; that minting a new sid is the stall, so it also
   * moves capture and bitrate in place.
   */
  let screenPlanPinned = false;
  /**
   * Height last applied to the capture via `constrainScreenCapture` while the
   * LiveKit layers stay pinned. Separate from `publishedScreenPlan.topHeight`,
   * which is the declared layer set and must not move without a new sid.
   * Farol: without this we either never restore 1080 after a weak-uplink dip,
   * or we re-`applyConstraints` every two-second `setHlsSource` tick.
   */
  let appliedScreenCaptureHeight: number | null = null;
  /**
   * Pixels the capture actually has, read from getSettings BEFORE the first
   * `height.max` constrain. After a constrain, getSettings reports the
   * limited size, so using that as the ceiling would make a 1080 display
   * that dipped to 720 unable to climb back, and would make a 480 window
   * look like 1080 if we asked for 1080 first. Reset when the share stops
   * or a new track is published.
   */
  let nativeScreenCaptureHeight: number | null = null;
  /**
   * Pending capture height while pinned, and how many consecutive
   * `setHlsSource` ticks have asked for it. Three ticks (≈6 s) before we
   * `applyConstraints` — uplink wobble must not thrash the capture pipeline
   * every two seconds (Farol on PR 460).
   */
  let pendingCaptureHeight: number | null = null;
  let captureHeightStreak = 0;
  let lastCaptureHeightChangeAt = 0;
  let hlsLayersTrimmed = false;
  let hlsLayerRetries = 0;
  let hlsLayerRetryAt: ReturnType<typeof setTimeout> | null = null;
  let senderApplyGen = 0;
  /**
   * Bumped when the share stops or a new one is published. A reconcile that
   * awaited `applyConstraints` must not write height/bitrate onto the next
   * share (Farol: stale state after stop/replace).
   */
  let screenShareEpoch = 0;
  /**
   * The capture's constraints as the browser handed them over, so the plan's
   * height can be laid over them and lifted again without losing the frame
   * rate or width the capture was asked for.
   */
  let screenCaptureConstraints: MediaTrackConstraints | null = null;
  /**
   * `share_high_motion_guard`'s step for the published share, or null when it
   * is off or at the top. Laid over the capture constraints (so a plan change
   * does not put the frame rate back) and over the top layer's bitrate.
   */
  let screenGuardCeiling: ShareGuardCeiling | null = null;
  /** Frames or pixels first; see `share-priority.ts`. */
  let screenPriority: SharePriority = DEFAULT_SHARE_PRIORITY;
  /**
   * The frame-rate tier of the capture the plan is for, read off the track by
   * `planForTrack` and `refreshScreenFrameRate`. A 60 fps ordinary share gets
   * `SCREEN_60FPS_BITRATE_FACTOR` on its top layer's ceiling.
   */
  let screenPublishFps: 30 | 60 = 30;
  /** The screen share's audio track, when the capture had one. Usually null. */
  let publishedScreenAudioTrack: MediaStreamTrack | null = null;

  /**
   * Pauses delivery of video nobody is drawing (no bound element, or the tab
   * hidden for a while) with `setEnabled(false)`. See `remote-video-delivery.ts`.
   *
   * LIFTING A PAUSE CLEARS THE MANUAL REQUEST RATHER THAN SETTING ONE.
   * Verified against livekit-client 2.21.0 (`RemoteTrackPublication.isEnabled`):
   * `setEnabled(true)` records `requestedDisabled = false`, and from then on
   * the publication is enabled whatever the adaptive-stream visibility says,
   * so the library's own pause for an attached element that scrolls out of
   * view, and its five-second background pause, would be switched off for
   * that track for the rest of the call. Resetting the field to `undefined`
   * hands the decision back to the library. The field is private in the
   * typings and plain on the object, reached by name like
   * `stopObservingElement` below; a build without it gets `setEnabled(true)`.
   */
  const delivery = createRemoteVideoDelivery({
    release(publication) {
      const internal = publication as unknown as {
        requestedDisabled?: boolean;
        emitTrackUpdate?: () => void;
      };
      if (
        "requestedDisabled" in internal &&
        typeof internal.emitTrackUpdate === "function"
      ) {
        internal.requestedDisabled = undefined;
        internal.emitTrackUpdate();
        return;
      }
      publication.setEnabled(true);
    },
  });

  /**
   * The same idea for the sounds nobody is listening to.
   *
   * NO `release` OVERRIDE HERE, and the asymmetry is the point. The video
   * module has to hand its pause back to `adaptiveStream`, which has its own
   * opinion about the same publication; nothing else in the library has an
   * opinion about whether an audio track is enabled, so a plain
   * `setEnabled(true)` is the whole of resuming. `isEnabled` reads
   * `requestedDisabled` for a non-video publication and nothing overwrites it.
   */
  const audioDelivery = createRemoteAudioDelivery();

  // The desktop app's page stays "visible" when minimised or hidden, so the
  // shell's word counts too. Video delivery only; nothing else reads it.
  let shellHidden = false;
  function onVisibilityChange() {
    delivery.setTabHidden(document.visibilityState === "hidden" || shellHidden);
  }
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
    onVisibilityChange();
  }
  const stopWatchingShellWindow = watchShellWindowHidden((hidden) => {
    shellHidden = hidden;
    onVisibilityChange();
  });

  /**
   * Every element the library measures for adaptive streaming, so a change in
   * what "full" means (`viewer-fullscreen.ts`) can make it measure again NOW
   * rather than whenever the stage next resizes.
   */
  const measuredVideos = new Set<HTMLVideoElement>();
  const stopWatchingFullscreen = subscribeViewerFullscreen(() => {
    for (const element of measuredVideos) {
      nudgeElementMeasure(element);
    }
  });

  /**
   * `remoteVideoTrack.stopObservingElement` is the half of `detach` that stops
   * measuring without touching `srcObject`. It is marked private in the
   * typings and public on the object; reached by name so a build where it has
   * gone simply stops measuring on unmount, which costs nothing.
   *
   * The same two calls are how the delivery rule learns whether anything is
   * drawing the track: each bound element counts, and a track with none
   * pauses after a short grace.
   */
  function bindingFor(
    track: { attach(el: HTMLMediaElement): HTMLMediaElement },
    publication: DeliveryPublication,
  ) {
    // Per element: whether it is counted as in PiP, and how to stop watching.
    const pipWatches = new Map<
      HTMLVideoElement,
      { inPip: boolean; stop: () => void }
    >();
    const setPip = (element: HTMLVideoElement, inPip: boolean) => {
      const watch = pipWatches.get(element);
      if (!watch || watch.inPip === inPip) {
        return;
      }
      watch.inPip = inPip;
      if (inPip) {
        delivery.enteredPictureInPicture(publication);
      } else {
        delivery.leftPictureInPicture(publication);
      }
    };
    return {
      attach(element: HTMLVideoElement) {
        track.attach(element);
        measuredVideos.add(element);
        delivery.attached(publication);
        releaseEarlyShareRequest(publication);
        if (
          !pipWatches.has(element) &&
          typeof element.addEventListener === "function"
        ) {
          const doc = typeof document === "undefined" ? undefined : document;
          const watch = {
            inPip: false,
            stop: watchPictureInPicture(element, doc, (inPip) =>
              setPip(element, inPip),
            ),
          };
          pipWatches.set(element, watch);
          setPip(element, isInPictureInPicture(element, doc));
        }
      },
      detach(element: HTMLVideoElement) {
        measuredVideos.delete(element);
        const watch = pipWatches.get(element);
        if (watch) {
          setPip(element, false);
          watch.stop();
          pipWatches.delete(element);
        }
        const stop = (
          track as unknown as {
            stopObservingElement?: (el: HTMLMediaElement) => void;
          }
        ).stopObservingElement;
        if (typeof stop === "function") {
          stop.call(track, element);
        }
        delivery.detached(publication);
      },
    };
  }

  function layerQualityFor(quality: ReceiveQuality) {
    switch (quality) {
      case "360p":
        return LayerQuality.LOW;
      case "720p":
        return LayerQuality.MEDIUM;
      case "1080p":
      case "auto":
        // HIGH is the library's resting value, so under adaptive stream it
        // means "the element decides", which is what auto promises.
        return LayerQuality.HIGH;
    }
  }

  /** Ask the SFU for at most the chosen layer of one publication. */
  function applyReceiveQuality(publication: {
    setVideoQuality?: (quality: number) => void;
  }) {
    if (typeof publication.setVideoQuality !== "function") {
      return;
    }
    try {
      publication.setVideoQuality(layerQualityFor(receiveQuality));
    } catch (err) {
      console.warn("[pqp] SFU receive quality rejected; keeping the current layer", err);
    }
  }

  /** peerId → MediaStream assembled from that participant's audio tracks. */
  const streams = new Map<string, MediaStream>();
  /** peerId → MediaStream for whoever is currently screen-sharing. */
  const screenStreams = new Map<string, MediaStream>();
  /** peerId → MediaStream for that participant's camera, when it is on. */
  const cameraStreams = new Map<string, MediaStream>();
  /** peerId → MediaStream for the audio of that participant's screen share. */
  const screenAudioStreams = new Map<string, MediaStream>();
  /**
   * LiveKit's own reading of each participant, keyed by peer id.
   *
   * The mesh quality meter reads `getStats()`. An SFU room has one connection
   * to the server, so that reading would say the same thing about everybody.
   * The library already classifies Excellent / Good / Poor per participant
   * (`ConnectionQualityChanged`); we just keep the last event so a tile can
   * draw the same three bars the mesh uses.
   */
  const qualities = new Map<string, VoiceLinkQuality>();

  /**
   * Which publication filed each stream above, so an unsubscribe only ever
   * removes the stream it filed itself.
   *
   * The four maps are keyed by PERSON, one slot per source, and a person
   * republishing a source (a microphone change in Settings, a noise mode, a
   * device recovery, the camera ladder, the screen plan) is an unpublish
   * followed by a publish of a NEW publication. On the listener's side the
   * two events do not arrive in that order: measured against LiveKit
   * 1.13.10 on 2026-10-20, the new publication's `TrackSubscribed` lands
   * first and the old one's `TrackUnsubscribed` after it, every time. A
   * handler that cleared the slot by person then deleted the NEW stream, so
   * every listener's `<audio>` lost its `srcObject` while the packets kept
   * arriving, and nothing filed it again until somebody rejoined. That was
   * "a gente mexe nas configs e para de ouvir" in the QG.
   */
  type FiledPublication = { readonly trackSid?: string };
  const filedBy = new WeakMap<MediaStream, FiledPublication>();

  function fileStream(
    map: Map<string, MediaStream>,
    peerId: string,
    stream: MediaStream,
    pub: FiledPublication,
  ) {
    filedBy.set(stream, pub);
    map.set(peerId, stream);
  }

  /** Drop `peerId`'s stream from `map` only when `pub` is what filed it. */
  function releaseStream(
    map: Map<string, MediaStream>,
    peerId: string,
    pub: FiledPublication,
  ) {
    const filed = map.get(peerId);
    if (!filed) {
      return;
    }
    const owner = filedBy.get(filed);
    const sameOwner =
      owner === undefined ||
      owner === pub ||
      (Boolean(owner.trackSid) && owner.trackSid === pub.trackSid);
    if (sameOwner) {
      map.delete(peerId);
    }
  }

  function snapshot() {
    const peers: RemotePeer[] = [];
    for (const participant of room.remoteParticipants.values()) {
      const peerId = participant.identity;
      const identity = lookupIdentity(peerId);
      peers.push({
        peerId,
        connectionState: connectionStateFor(streams.has(peerId)),
        stream: streams.get(peerId) ?? null,
        screenStream: screenStreams.get(peerId) ?? null,
        cameraStream: cameraStreams.get(peerId) ?? null,
        screenAudioStream: screenAudioStreams.get(peerId) ?? null,
        userId: identity?.userId,
        displayName: identity?.displayName ?? participant.name ?? undefined,
        avatarUrl: identity?.avatarUrl ?? null,
        quality: qualities.get(peerId),
      });
    }
    onPeersChanged(peers);
  }

  room
    .on(RoomEvent.TrackSubscribed, (track, pub, participant) => {
      if (track.kind === Track.Kind.Video) {
        // The SFU labels every video publication with its source, so camera
        // and screen never need the stream-id dance the mesh path does.
        const stream = new MediaStream([track.mediaStreamTrack]);
        registerRemoteVideoBinding(stream, bindingFor(track, pub));
        // Delivered until the rule says otherwise: a tile binds within a
        // frame, and one that never does is what the rule is for.
        delivery.register(pub);
        // The viewer's ceiling rides on every subscription, including the
        // ones that arrive after the choice: a share that starts mid-call
        // must not come in at 1080p on a phone that asked for 720p. A share
        // that was asked for early (`share_fast_start_quality`) already
        // carries a ceiling at or under this one; it gets the real one once
        // the stage has measured its element (`releaseEarlyShareRequest`).
        // Unless the viewer has since chosen a smaller ceiling by hand: that
        // one goes on now, since it can only be at or under the early ask.
        if (!earlyShareRequests.has(pub) || receiveQuality !== "auto") {
          earlyShareRequests.delete(pub);
          applyReceiveQuality(pub);
        }
        if (pub.source === Track.Source.ScreenShare) {
          fileStream(screenStreams, participant.identity, stream, pub);
          snapshot();
        } else if (pub.source === Track.Source.Camera) {
          fileStream(cameraStreams, participant.identity, stream, pub);
          snapshot();
        }
        return;
      }
      if (track.kind !== Track.Kind.Audio) {
        return;
      }
      // THE ARCHIVE IS NOT A VOICE. It is the presenter's microphone a second
      // time, published only so the server can record it, and it arrives here
      // tagged `Microphone` like their real one (see
      // `MIC_ARCHIVE_TRACK_NAME`). Filing it would overwrite their voice
      // stream with a duplicate and play them twice; leaving it subscribed
      // would cost every viewer in the room an extra audio stream for nothing.
      // So: not filed, not metered, and unsubscribed.
      if (
        pub.trackName === MIC_ARCHIVE_TRACK_NAME ||
        pub.trackName === VOICE_TRACK_NAME ||
        pub.trackName === STAGE_MIX_TRACK_NAME
      ) {
        // THE VOICE-TRACK AND STAGE-MIX PUBLICATIONS ARE THE SAME SHAPE OF
        // DUPLICATE. Both arrive tagged `Microphone` like the presenter's
        // real one, and the room already hears them (and every guest they
        // mix in) through the room's own per-participant publications;
        // filing this one too would play everyone on the mix twice.
        try {
          pub.setSubscribed(false);
        } catch {
          // Nothing to do about it here; it is still not played.
        }
        return;
      }
      const stream = new MediaStream([track.mediaStreamTrack]);
      // Audio is labelled by source too, so the presentation's sound never
      // lands in the slot the participant's voice is played and metered from.
      const screenAudio = pub.source === Track.Source.ScreenShareAudio;
      if (screenAudio) {
        fileStream(screenAudioStreams, participant.identity, stream, pub);
      } else {
        fileStream(streams, participant.identity, stream, pub);
      }
      // Delivered until the listener's plan says otherwise. Registered after
      // the stream is filed so a plan that arrives in the same tick finds a
      // consistent room.
      audioDelivery.register(
        pub,
        participant.identity,
        screenAudio ? "screen" : "voice",
      );
      snapshot();
    })
    .on(RoomEvent.TrackUnsubscribed, (track, pub, participant) => {
      if (track.kind === Track.Kind.Video) {
        delivery.unregister(pub);
        // Only the stream THIS publication filed: a republish's new
        // subscription has usually landed already (see `filedBy`).
        if (pub.source === Track.Source.ScreenShare) {
          releaseStream(screenStreams, participant.identity, pub);
          snapshot();
        } else if (pub.source === Track.Source.Camera) {
          releaseStream(cameraStreams, participant.identity, pub);
          snapshot();
        }
        return;
      }
      if (track.kind !== Track.Kind.Audio) {
        return;
      }
      audioDelivery.unregister(pub);
      // Only the stream THIS publication filed. A microphone changed in
      // Settings arrives here AFTER its replacement was subscribed and
      // filed, and clearing the slot by person is what left the whole room
      // unable to hear whoever touched their settings (see `filedBy`).
      if (pub.source === Track.Source.ScreenShareAudio) {
        releaseStream(screenAudioStreams, participant.identity, pub);
      } else {
        releaseStream(streams, participant.identity, pub);
      }
      snapshot();
    })
    .on(RoomEvent.ParticipantConnected, () => {
      snapshot();
      // The room just grew. If it crossed the large-room line the top layer
      // comes down to 720p; see `reconcileScreenPlan`.
      void reconcileScreenPlan("room");
    })
    .on(RoomEvent.ParticipantDisconnected, (participant) => {
      streams.delete(participant.identity);
      screenStreams.delete(participant.identity);
      cameraStreams.delete(participant.identity);
      screenAudioStreams.delete(participant.identity);
      qualities.delete(participant.identity);
      snapshot();
      void reconcileScreenPlan("room");
    })
    .on(RoomEvent.Disconnected, () => {
      streams.clear();
      screenStreams.clear();
      cameraStreams.clear();
      screenAudioStreams.clear();
      qualities.clear();
      snapshot();
    })
    // The media connection runs its own heartbeat and usually notices a
    // network change before `/ws` does. Tell the signalling transport, so it
    // probes (media lost its path) or stops waiting out a backoff (media is
    // back). Advice only: neither side tears anything down because of it.
    .on(RoomEvent.Reconnecting, () => emitNetworkHint("suspect"))
    .on(RoomEvent.SignalReconnecting, () => emitNetworkHint("suspect"))
    .on(RoomEvent.Reconnected, () => emitNetworkHint("up"))
    .on(RoomEvent.ConnectionStateChanged, (state) => {
      if (state === ConnectionState.Disconnected) {
        streams.clear();
        screenStreams.clear();
        cameraStreams.clear();
        screenAudioStreams.clear();
        qualities.clear();
        snapshot();
      }
    })
    .on(RoomEvent.ConnectionQualityChanged, (quality, participant) => {
      const peerId =
        participant && typeof participant === "object"
          ? String(
              (participant as { identity?: unknown }).identity ?? "",
            )
          : "";
      if (!peerId || peerId === session.identity) {
        return;
      }
      qualities.set(
        peerId,
        qualityFromLiveKit(asLiveKitQuality(quality)),
      );
      snapshot();
    })
    .on(RoomEvent.MediaDevicesError, (err: Error) => {
      onError(err.message);
    })
    // `share_fast_start_quality`: see `requestShareQualityBeforeSubscribe`.
    .on(RoomEvent.SignalConnected, () => {
      for (const participant of room.remoteParticipants.values()) {
        for (const publication of participant.trackPublications.values()) {
          requestShareQualityBeforeSubscribe(publication);
        }
      }
    })
    .on(RoomEvent.TrackPublished, (publication) => {
      requestShareQualityBeforeSubscribe(publication);
    });

  /**
   * ASK FOR THE SHARE'S LAYER BEFORE THE SFU BINDS IT (`share_fast_start_quality`).
   *
   * Measured with `client/e2e/share-fast-start/`: LiveKit 1.13.6 binds an
   * adaptive-stream subscriber at the LOW layer until the subscriber's first
   * `UpdateTrackSettings` arrives (`SubscribedTrack.Bound`), and the forwarder
   * latches onto the first keyframe at or under that target. This session
   * used to send its first settings from `TrackSubscribed`, which is after the
   * bind, so about half of all joins drew the 360p copy first and only moved
   * to the 720p one a second or so later, once a keyframe of the higher layer
   * and its sender report had arrived (PLI throttle 1 s). The same happens on
   * every republish and every reconnect.
   *
   * The publication exists as soon as the join response (or the participant
   * update for a share that starts later) is in, well before the subscriber
   * connection is negotiated, and LiveKit stores settings sent for a track
   * that is not bound yet and applies them on bind. So the viewer's ceiling
   * is sent then, at the layer a 720-line stage would ask for
   * (`earlyShareQuality`): asking for the top made the first picture wait
   * about a second for a 1080p copy dynacast had paused. Only for screen
   * shares: a camera is usually a thumbnail. Once an element is attached the
   * session's usual ceiling and adaptive stream take over, so this changes
   * how the subscription starts, never where it settles.
   */
  /** Shares asked for early whose real ceiling waits for the stage. */
  const earlyShareRequests = new WeakSet<object>();

  /**
   * How long after an element is attached the ceiling is handed back. The
   * library measures a newly attached element on a 100 ms debounce
   * (`REACTION_DELAY` in `RemoteVideoTrack`), and a ceiling sent before that
   * measurement goes out as a bare "HIGH" with no size, which binds the
   * subscription to the top layer for a second: the overshoot the early
   * request exists to avoid (rig: 1080 first, 720 a second later). After it,
   * the library sends the smaller of the element and the ceiling.
   */
  const EARLY_SHARE_RELEASE_MS = 250;

  function releaseEarlyShareRequest(publication: object) {
    if (!earlyShareRequests.has(publication)) {
      return;
    }
    setTimeout(() => {
      if (!earlyShareRequests.delete(publication)) {
        return;
      }
      applyReceiveQuality(
        publication as { setVideoQuality?: (quality: number) => void },
      );
    }, EARLY_SHARE_RELEASE_MS);
  }

  function requestShareQualityBeforeSubscribe(publication: {
    kind?: unknown;
    source?: unknown;
    track?: unknown;
    trackInfo?: { layers?: readonly { quality: number; height: number }[] };
    setVideoQuality?: (quality: number) => void;
  }) {
    if (!shareFastStartQualityActive()) {
      return;
    }
    if (
      publication.kind !== Track.Kind.Video ||
      publication.source !== Track.Source.ScreenShare ||
      publication.track ||
      typeof publication.setVideoQuality !== "function"
    ) {
      return;
    }
    try {
      publication.setVideoQuality(
        earlyShareQuality(
          publication.trackInfo?.layers,
          layerQualityFor(receiveQuality),
        ),
      );
      earlyShareRequests.add(publication);
    } catch (err) {
      console.warn("[pqp] early share quality rejected; the subscription asks later", err);
    }
  }

  /**
   * OUR RELAYS, NOT THE MEDIA BOX'S. `rtcConfig` is a connect option in
   * livekit-client 2.21.0 (`RoomConnectOptions.rtcConfig`, copied onto the
   * engine in `Room.connect` and handed to the `PCTransportManager`, so the
   * publisher and the subscriber peer connection both get it). When
   * `rtcConfig.iceServers` is set the SDK skips the join response's list
   * (`RTCEngine.makeRTCConfiguration`), which is the point: the hosted
   * LiveKit advertises its own box as the relay, and its TLS relay is dead.
   * The list is read here, at connect time, so a rotated credential reaches
   * the next call and never disturbs this one. `iceTransportPolicy` is left
   * at its default; the SDK still flips it to `relay` if the server asks.
   */
  const relays = sfuIceServers(iceServers);
  await room.connect(
    session.url,
    session.token,
    relays ? { rtcConfig: { iceServers: relays } } : undefined,
  );

  /**
   * The peer id this participant joined under. Sender rows need one, and on
   * this transport the only connection is ours.
   */
  const localPeerId = session.identity;

  function roleOfSource(source: unknown): VideoSenderRole {
    if (source === Track.Source.ScreenShare) {
      return "screen";
    }
    if (source === Track.Source.Camera) {
      return "camera";
    }
    return "unknown";
  }

  /** Decoded-frame marks, so a receiver's fps is measured rather than guessed. */
  const frameMarks = new Map<string, { frames: number; timestamp: number }>();

  function measureFps(
    key: string,
    frames: number | null,
    timestamp: number | null,
  ): number | null {
    const mark = frameMarks.get(key);
    let fps: number | null = null;
    if (mark && frames !== null && timestamp !== null && timestamp > mark.timestamp) {
      fps = ((frames - mark.frames) * 1000) / (timestamp - mark.timestamp);
    }
    if (frames !== null && timestamp !== null) {
      frameMarks.set(key, { frames, timestamp });
    }
    return fps;
  }

  /**
   * What is arriving, straight off the room.
   *
   * WHY THE ROOM AND NOT `getStats()`. The readout under the quality menu
   * reads one sampler for both transports, and that sampler used to know only
   * about mesh peer connections. In a LiveKit room it therefore found nothing
   * and said "nobody is sending you video right now" under a screen share
   * that a hundred people were watching. The SFU already labels every
   * publication with its source and its owner, so it is the authority on the
   * two things the readout is for: what this is, and whose it is. The size,
   * rate and decoder come off the track's own receiver stats when the
   * library has them, and the row is present either way, because a subscribed
   * video publication is the server's word that the picture is flowing.
   */
  async function sampleReceivers(): Promise<VideoReceiverSample[]> {
    const rows: VideoReceiverSample[] = [];
    for (const participant of room.remoteParticipants.values()) {
      for (const publication of participant.videoTrackPublications.values()) {
        const role = roleOfSource(publication.source);
        const track = publication.videoTrack;
        if (role === "unknown" || !track || !publication.isSubscribed || publication.isMuted) {
          continue;
        }
        let stats: ReceiverStatsLike | undefined;
        const reader = (
          track as unknown as {
            getReceiverStats?: () => Promise<ReceiverStatsLike | undefined>;
          }
        ).getReceiverStats;
        if (typeof reader === "function") {
          try {
            stats = await reader.call(track);
          } catch {
            stats = undefined;
          }
        }
        const key = `sfu:in:${participant.identity}:${publication.trackSid}`;
        const timestamp = stats?.timestamp ?? null;
        const framesDecoded = stats?.framesDecoded ?? null;
        const identity = lookupIdentity(participant.identity);
        rows.push({
          peerId: participant.identity,
          displayName: identity?.displayName ?? participant.name ?? null,
          role,
          width: stats?.frameWidth ?? null,
          height: stats?.frameHeight ?? null,
          fps: measureFps(key, framesDecoded, timestamp),
          kbps: measureKbps(key, stats?.bytesReceived ?? null, timestamp),
          framesDecoded,
          decoder: stats?.decoderImplementation ?? null,
          // `livekit-client`'s `getReceiverStats()` wraps the same
          // `RTCInboundRtpStreamStats` the mesh path reads off raw
          // `getStats()`, so these are read straight through rather than
          // hardcoded null the way `freezeCount` used to be here.
          freezeCount: stats?.freezeCount ?? null,
          totalFreezesDuration: stats?.totalFreezesDuration ?? null,
          framesDropped: stats?.framesDropped ?? null,
          packetsLost: stats?.packetsLost ?? null,
          attached: true,
        });
      }
    }
    return rows;
  }

  /**
   * What is leaving, for the presenter's half of the same menu.
   *
   * One row per published video source. The library reports one entry per
   * simulcast layer; the camera publishes one and the screen publishes up to
   * three. "Busiest" is the layer currently producing frames, not the one
   * with the most lifetime bytes: a paused 1080p encoding keeps its
   * cumulative counter and reads as 0 fps / 0 kbps / `bandwidth` forever
   * while 720 is still leaving the machine. The ceiling is the published
   * top's, which is what lets `describeLimitation` tell "sitting on your
   * setting" from "starved by your link" exactly as it does on the mesh.
   */
  async function sampleSenders(): Promise<VideoSenderSample[]> {
    const rows: VideoSenderSample[] = [];
    const sources: [unknown, VideoSenderRole, number][] = [
      [Track.Source.Camera, "camera", cameraMaxBitrate],
      [
        Track.Source.ScreenShare,
        "screen",
        publishedScreenPlan?.topBitrate ?? screenMaxBitrate,
      ],
    ];
    for (const [source, role, ceiling] of sources) {
      const publication = room.localParticipant.getTrackPublication(
        source as Parameters<typeof room.localParticipant.getTrackPublication>[0],
      );
      const track = publication?.videoTrack;
      const reader = (
        track as unknown as
          | { getSenderStats?: () => Promise<SenderStatsLike[]> }
          | undefined
      )?.getSenderStats;
      if (!track || typeof reader !== "function") {
        continue;
      }
      let layers: SenderStatsLike[] = [];
      try {
        layers = (await reader.call(track)) ?? [];
      } catch {
        layers = [];
      }
      // Touch every rid every poll, not only the one we display. A layer
      // that sat paused would otherwise keep a stale byte mark, and on
      // return its new bytes would be divided by the whole gap — a fake
      // trickle, or a first sample of zero. Measuring the quiet ones
      // here only advances the mark; the row below still uses the live
      // layer.
      const rates = new Map<string, number | null>();
      for (const layer of layers) {
        const layerKey = `sfu:out:${localPeerId}:${role}:${layer.rid || "0"}`;
        rates.set(
          layerKey,
          measureKbps(layerKey, layer.bytesSent ?? null, layer.timestamp),
        );
      }
      const stats = pickActiveVideoSenderLayer(layers);
      if (!stats) {
        continue;
      }
      const key = `sfu:out:${localPeerId}:${role}:${stats.rid || "0"}`;
      rows.push({
        peerId: localPeerId,
        role,
        width: stats.frameWidth ?? null,
        height: stats.frameHeight ?? null,
        fps: stats.framesPerSecond ?? null,
        kbps: rates.get(key) ?? null,
        targetKbps:
          typeof stats.targetBitrate === "number"
            ? Math.round(stats.targetBitrate / 1000)
            : null,
        limitedBy: stats.qualityLimitationReason ?? null,
        ceilingKbps: Math.round(ceiling / 1000),
        limitDurations: stats.qualityLimitationDurations ?? null,
        encoder: null,
        framesEncoded: null,
        framesSent: stats.framesSent ?? null,
        keyFramesEncoded: null,
        pliCount: stats.pliCount ?? null,
        nackCount: stats.nackCount ?? null,
      });
    }
    return rows;
  }

  async function samplePublisherPaths(): Promise<CandidatePairSample[]> {
    const kinds = [
      Track.Source.ScreenShare,
      Track.Source.Camera,
      Track.Source.Microphone,
    ];
    for (const source of kinds) {
      const publication = room.localParticipant.getTrackPublication(
        source as Parameters<
          typeof room.localParticipant.getTrackPublication
        >[0],
      );
      const media = (
        publication as
          | { track?: { sender?: RTCRtpSender }; videoTrack?: { sender?: RTCRtpSender } }
          | undefined
      );
      const sender = media?.track?.sender ?? media?.videoTrack?.sender;
      if (!sender || typeof sender.getStats !== "function") {
        continue;
      }
      try {
        const report = await sender.getStats();
        const snapshot = summariseStats(
          localPeerId,
          statRows(report),
          () => "unknown",
          new Map(),
        );
        if (snapshot.paths.length > 0) {
          return snapshot.paths;
        }
      } catch {
        // Sender went away mid-sample.
      }
    }
    return [];
  }

  /**
   * The audio half, for the self-repair (`audio-health.ts`): our microphone's
   * sender, and every remote MICROPHONE with the server's own speaking
   * detector beside what actually arrived. The duplicates (archive, voice
   * track, stage mix) are never subscribed, so they are skipped here too.
   */
  async function sampleAudio(): Promise<AudioStatsSample> {
    const audio: AudioStatsSample = { senders: [], receivers: [] };
    const sender = published?.sender;
    if (sender && typeof sender.getStats === "function") {
      const report = await settleWithin(sender.getStats(), AUDIO_STATS_READ_TIMEOUT_MS);
      if (report) {
        audio.senders.push(...summariseAudioStats(localPeerId, statRows(report)).senders);
      }
    }
    // THREE ANSWERS, NEVER CONFUSED, because the inbound detector acts on
    // them (`createInboundDetector`):
    //  - `packetsDelta: 0` is evidence of nothing arriving: the counter did
    //    not move, or the server hears them and we hold no subscription;
    //  - `packetsDelta: null` is no evidence: the first read of a counter, or
    //    a read that failed or timed out;
    //  - `remoteSpeaking: false` is "not judged": nobody is talking, or this
    //    speaker was not read this tick.
    // Receiver stats are one `getStats()` each and a watch party seats two
    // hundred microphones. Only a speaker is ever judged, so only speakers are
    // read, at most a handful a tick, starting where the last tick stopped so
    // a crowd laughing at once is read in turns rather than the same eight.
    const speakers: { row: AudioReceiverSample; read: () => Promise<void> }[] = [];
    for (const participant of room.remoteParticipants.values()) {
      const publications = participant.audioTrackPublications?.values() ?? [];
      for (const pub of publications) {
        if (
          pub.source !== Track.Source.Microphone ||
          pub.trackName === MIC_ARCHIVE_TRACK_NAME ||
          pub.trackName === VOICE_TRACK_NAME ||
          pub.trackName === STAGE_MIX_TRACK_NAME
        ) {
          continue;
        }
        const row: AudioReceiverSample = {
          peerId: participant.identity,
          trackId: null,
          packetsDelta: null,
          audioLevel: null,
          remoteSpeaking: participant.isSpeaking,
        };
        audio.receivers.push(row);
        if (!participant.isSpeaking) {
          continue;
        }
        speakers.push({
          row,
          read: async () => {
            const track = pub.isSubscribed ? pub.audioTrack : undefined;
            const reader = (
              track as unknown as
                | { getReceiverStats?: () => Promise<{ packetsReceived?: number } | undefined> }
                | undefined
            )?.getReceiverStats;
            if (!track || typeof reader !== "function") {
              row.packetsDelta = 0;
              return;
            }
            const stats = await settleWithin(reader.call(track), AUDIO_STATS_READ_TIMEOUT_MS);
            row.packetsDelta = measurePacketDelta(
              `sfu:ain:${participant.identity}:${pub.trackSid}`,
              stats?.packetsReceived ?? null,
            );
          },
        });
      }
    }
    const reads = Math.min(speakers.length, MAX_AUDIO_RECEIVER_READS);
    const offset = speakers.length > 0 ? audioReadCursor % speakers.length : 0;
    audioReadCursor = offset + reads;
    const chosen = new Set<number>();
    for (let i = 0; i < reads; i += 1) {
      chosen.add((offset + i) % speakers.length);
    }
    speakers.forEach((speaker, index) => {
      if (!chosen.has(index)) {
        speaker.row.remoteSpeaking = false;
      }
    });
    await Promise.all([...chosen].map((index) => speakers[index]!.read().catch(() => {})));
    return audio;
  }

  async function sampleRoom(): Promise<VoiceStatsSnapshot> {
    if (room.state !== ConnectionState.Connected) {
      return { senders: [], receivers: [], paths: [] };
    }
    const [senders, receivers, paths, audio] = await Promise.all([
      sampleSenders(),
      sampleReceivers(),
      samplePublisherPaths(),
      // The audio half is the newest reader of this sample and must never be
      // the reason the video half has nothing to say. Nothing reads it with
      // `voice_audio_self_heal` off, so nothing is spent on it then.
      audioSelfHealEnabled() ? sampleAudio().catch(() => undefined) : undefined,
    ]);
    if (hlsSource !== null && hlsSource.ladderTopHeight !== null) {
      const screen = senders.find((row) => row.role === "screen");
      const path = paths[0];
      console.debug("[pqp] hls-uplink", {
        height: screen?.height ?? null,
        fps: screen?.fps ?? null,
        targetKbps: screen?.targetKbps ?? null,
        ceilingKbps: screen?.ceilingKbps ?? null,
        limitedBy: screen?.limitedBy ?? null,
        availableOutgoingKbps: path?.availableOutgoingKbps ?? null,
      });
    }
    return { senders, receivers, paths, audio };
  }

  const unregisterStats = registerVoiceStatsSource(sampleRoom);

  /**
   * True when the live HLS encoding has drifted off the ingest pin
   * (`maintain-resolution` + `scaleResolutionDownBy: 1`, and every sub-layer
   * deactivated). Chrome's GCC walks 1080 → 180 under `maintain-framerate`;
   * the 2 s `setHlsSource` tick writes the pin back without a new sid.
   *
   * THE SUB-LAYERS ARE PART OF THE PIN, because this session is not the only
   * writer on those encodings. The room runs with `dynacast: true`, and
   * livekit-client's `setPublishingLayersForSender` sets
   * `encoding.active = subscribedQuality.enabled` off the SFU's
   * `SubscribedQualityUpdate`, so the first seated participant to want the
   * small copy of the share turns the 360p rung this session deactivated for
   * the egress straight back on. `hlsLayersTrimmed` still says "trimmed", so
   * without reading `active` here nothing ever noticed, and the rung stayed
   * up for the rest of the party: pure waste, since the egress and the remux
   * both subscribe to the top layer only.
   */
  function screenHlsEncoderUnpinned(): boolean {
    const publication = room.localParticipant.getTrackPublication(
      Track.Source.ScreenShare,
    );
    const sender = publication?.track?.sender;
    if (!sender) {
      return false;
    }
    try {
      const params = sender.getParameters();
      const encodings = params.encodings ?? [];
      const top = encodings[encodings.length - 1];
      const feedingHls =
        hlsSource !== null && hlsSource.ladderTopHeight !== null;
      const subLayerAwake =
        feedingHls &&
        encodings
          .slice(0, -1)
          .some((encoding) => encoding.active !== false);
      // The share's "high" bid (`raiseScreenPriority`) is part of the pin,
      // retried on this tick until the browser has refused it enough times.
      // Only the FIRST encoding carries it: see `raiseScreenPriority`.
      const priorityMissing =
        feedingHls &&
        senderPriorityFailures < SENDER_PRIORITY_MAX_FAILURES &&
        encodings.length > 0 &&
        encodings[0]!.priority !== "high";
      return (
        subLayerAwake ||
        priorityMissing ||
        params.degradationPreference !==
          screenShareDegradationPreference(hlsSource, screenPriority) ||
        top?.scaleResolutionDownBy !==
          screenShareScaleResolutionDownBy(hlsSource)
      );
    } catch {
      // Sender teardown: do not treat a dead getParameters as a pin miss
      // or the 2 s tick will keep retrying a track that is already gone.
      return false;
    }
  }

  function resetScreenResolutionRecovery(): void {
    screenResolutionRecovery = initialScreenResolutionRecovery();
    screenResolutionSampledAt = 0;
    screenResolutionRefunds = 0;
  }

  /**
   * The height the share's top layer is meant to encode at: the capture's
   * own height under the plan's ceiling. Read from what this session asked
   * for, never from the track's `getSettings()`, which reports the wedged
   * size once Chrome has pushed the encoder's restriction into the capturer.
   */
  function intendedScreenHeight(): number | null {
    const planned =
      appliedScreenCaptureHeight ?? publishedScreenPlan?.topHeight ?? null;
    if (planned === null) {
      return null;
    }
    return nativeScreenCaptureHeight === null
      ? planned
      : Math.min(planned, nativeScreenCaptureHeight);
  }

  /**
   * Get a watch-party share that Chrome's adaptation has wedged at the floor
   * back to full size, without giving up `maintain-framerate`. The whole
   * mechanism, the evidence and the guards are in
   * `screen-resolution-recovery.ts`. Rides the 2 s `setHlsSource` tick, runs
   * inside the screen-op queue, and never throws.
   */
  async function recoverScreenResolution(
    track: MediaStreamTrack,
    epoch: number,
  ): Promise<void> {
    const sender = room.localParticipant.getTrackPublication(
      Track.Source.ScreenShare,
    )?.track?.sender;
    if (!sender || typeof sender.getStats !== "function") {
      return;
    }
    const now = Date.now();
    if (now - screenResolutionSampledAt < SCREEN_RESOLUTION_SAMPLE_MS) {
      return;
    }
    screenResolutionSampledAt = now;
    let sample: ReturnType<typeof readScreenEncodeSample> = null;
    try {
      const encodings = sender.getParameters().encodings ?? [];
      const topRid = encodings[encodings.length - 1]?.rid;
      const report = await sender.getStats();
      sample = readScreenEncodeSample(report.values(), topRid, now);
    } catch {
      return;
    }
    if (!sample || !screenShareStill(track, epoch)) {
      return;
    }
    const intendedHeight = intendedScreenHeight();
    const decision = decideScreenResolutionRecovery(
      screenResolutionRecovery,
      sample,
      intendedHeight,
    );
    const beforeKick = screenResolutionRecovery;
    screenResolutionRecovery = decision.state;
    if (!decision.kick) {
      return;
    }
    try {
      const params = sender.getParameters();
      const keep =
        params.degradationPreference ??
        screenShareDegradationPreference(hlsSource, screenPriority);
      // Into balanced and straight back: libwebrtc clears the adapter's
      // restrictions on either switch, which is the whole point.
      params.degradationPreference = "balanced";
      await sender.setParameters(params);
      const back = sender.getParameters();
      back.degradationPreference = keep;
      await sender.setParameters(back);
      screenResolutionRefunds = 0;
      // A warning, not info: the share was wedged, which is worth seeing in
      // a presenter's console on the night, and the kick backoff bounds it
      // (0 s, 15 s, 30 s, then one a minute).
      console.warn("[pqp] screen share unstuck from its adapted size", {
        height: sample.frameHeight,
        intendedHeight,
        targetKbps:
          sample.targetBitrate === null
            ? null
            : Math.round(sample.targetBitrate / 1000),
        kick: screenResolutionRecovery.kicks,
      });
    } catch (err) {
      // A half-done toggle leaves `balanced` on the sender, which the pin
      // check (`screenHlsEncoderUnpinned`) reads as drift and writes back.
      // The kick did not happen, so it does not cost a backoff either.
      screenResolutionRefunds += 1;
      screenResolutionRecovery = refundScreenResolutionKick(
        beforeKick,
        screenResolutionRecovery,
        screenResolutionRefunds,
      );
      if (screenResolutionRefunds > SCREEN_RESOLUTION_REFUND_LIMIT) {
        screenResolutionRefunds = 0;
      }
      console.warn("[pqp] screen share resolution recovery refused", err);
    }
  }

  /**
   * Move one published source's ceiling without republishing it.
   *
   * Shared by the camera and the screen because they are the same six lines and
   * the same promise: a browser that refuses the new ceiling leaves the track
   * publishing at the ceiling it already had, never a dead one. Republishing
   * would be the obvious alternative and is much worse: it drops the track from
   * every subscriber's view for as long as renegotiation takes, and for a screen
   * share it can put the OS picker back on screen.
   *
   * ONLY THE TOP LAYER MOVES when the source is simulcast. The lower layers
   * are the small copies a phone asks for and their cost is what makes them
   * useful; a 360p layer given a 4 Mbps ceiling stops being a small copy.
   * `livekit-client` orders encodings smallest first, so the top is the last.
   *
   * `applied` — the browser took the encodings (trim flag may flip).
   * `skipped` — no sender yet, or this write was superseded; retry later.
   * `rejected` — `setParameters` threw; leave the published plan alone.
   */
  async function setSourceMaxBitrate(
    source: Parameters<typeof room.localParticipant.getTrackPublication>[0],
    maxBitrate: number,
    label: string,
  ): Promise<"applied" | "skipped" | "rejected"> {
    const publication = room.localParticipant.getTrackPublication(source);
    const sender = publication?.track?.sender;
    if (!sender) {
      return "skipped";
    }
    const gen = ++senderApplyGen;
    const feedingNow = (): boolean =>
      source === Track.Source.ScreenShare &&
      hlsSource !== null &&
      hlsSource.ladderTopHeight !== null;
    try {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (gen !== senderApplyGen) {
          return "skipped";
        }
        const feedingHls = feedingNow();
        const params = sender.getParameters();
        if (!params.encodings || params.encodings.length === 0) {
          params.encodings = [{}];
        }
        const encodings = params.encodings;
        const top = encodings[encodings.length - 1]!;
        // `share_high_motion_guard`: the screen's ceiling is scaled by the
        // guard's current step. 1 (and no guard) is the ceiling exactly as
        // given, which is every share with the flag off.
        top.maxBitrate =
          source === Track.Source.ScreenShare && screenGuardCeiling
            ? Math.round(maxBitrate * screenGuardCeiling.bitrateScale)
            : maxBitrate;
        // HLS always takes the top layer. Every sub-layer eats BWE
        // bottom-up; "keep only 360" still left 360+1080+Chrome-scaled-240
        // on the wire. Deactivate ALL but the last encoding. When the
        // ladder stops, turn them back on without a new sid (Farol on
        // PR 463 / PR 464).
        if (source === Track.Source.ScreenShare) {
          const ingest = feedingHls ? hlsSource : null;
          params.degradationPreference =
            screenShareDegradationPreference(ingest, screenPriority);
          const scale = screenShareScaleResolutionDownBy(ingest);
          if (scale === 1) {
            // GCC's maintain-framerate walk invents 180p on the remaining
            // encoding. Pin the divisor so pixels cannot drop; fps/bitrate
            // still can, and the strain banner still says so.
            top.scaleResolutionDownBy = scale;
          } else {
            // Ordinary SFU top layer is the capture size. LiveKit solves
            // the lower-rung divisors; an explicit 1 left over from HLS
            // ingest is the pin, not the large-room cap. Delete it so
            // maintain-framerate can spend resolution again.
            delete top.scaleResolutionDownBy;
          }
          if (encodings.length > 1) {
            for (let i = 0; i < encodings.length - 1; i += 1) {
              encodings[i]!.active = !feedingHls;
            }
          }
          // Not feeding: whatever priority an earlier pin raised comes off,
          // always, so an ordinary share never outbids the camera. (Raising
          // it is its own write below.)
          if (!feedingHls) {
            for (const encoding of encodings) {
              delete encoding.priority;
              delete encoding.networkPriority;
            }
          }
        }
        await sender.setParameters(params);
        if (
          source === Track.Source.ScreenShare &&
          feedingHls &&
          gen === senderApplyGen
        ) {
          await raiseScreenPriority(sender);
        }
        if (gen !== senderApplyGen) {
          return "skipped";
        }
        if (feedingNow() === feedingHls) {
          return "applied";
        }
      }
      return "applied";
    } catch (err) {
      console.warn(
        `[pqp] SFU ${label} ceiling rejected; keeping the published one`,
        err,
      );
      return gen !== senderApplyGen ? "skipped" : "rejected";
    }
  }

  /**
   * THE FILM FIRST, when the uplink cannot carry everything. While the share
   * feeds a watch party it bids at "high" (4x the weight of the default "low"
   * every other sender keeps, the presenter's camera included), so under
   * congestion the camera is what gives way: its 480p layer pauses and its
   * 360p one carries on (`presenterCameraSimulcastRungs`).
   *
   * ONLY THE FIRST ENCODING SAYS IT. Priority is per sender, and Chrome reads
   * it off `encodings[0]`; on every later encoding libwebrtc requires the
   * default, and refuses the whole write otherwise ("Attempted to set an
   * unimplemented parameter of RtpParameters",
   * `UnimplementedRtpParameterHasValue`). This used to write "high" on every
   * encoding, which a single-encoding share accepted and every SIMULCAST
   * share refused: measured in a real Chromium on 2026-09-25, and the reason
   * production rehearsal F read `priority: low` on the share at go-live (the
   * share goes up before the party does, so it is simulcast then) and only
   * saw "high" after a reload.
   *
   * A SEPARATE WRITE, after the layer pin has landed, and it never throws:
   * the pin is what keeps the egress fed, and a browser that refuses the
   * priority must not take the pin down with it.
   */
  async function raiseScreenPriority(sender: RTCRtpSender): Promise<void> {
    if (senderPriorityFailures >= SENDER_PRIORITY_MAX_FAILURES) {
      return;
    }
    const params = sender.getParameters();
    const first = params.encodings?.[0];
    if (
      !first ||
      (first.priority === "high" && first.networkPriority === "high")
    ) {
      return;
    }
    first.priority = "high";
    first.networkPriority = "high";
    try {
      await sender.setParameters(params);
      // An engine that takes the write without keeping the field would
      // otherwise read as "missing" on every 2 s repair tick for the whole
      // party: a silent drop counts as a refusal too.
      const kept = sender.getParameters().encodings?.[0]?.priority === "high";
      senderPriorityFailures = kept ? 0 : senderPriorityFailures + 1;
    } catch (err) {
      senderPriorityFailures += 1;
      console.warn("[pqp] SFU screen priority refused; the pin stands", err);
    }
  }

  const HLS_LAYER_RETRY_MS = 250;
  const HLS_LAYER_RETRY_MAX = 3;

  function clearHlsLayerRetry(): void {
    if (hlsLayerRetryAt !== null) {
      clearTimeout(hlsLayerRetryAt);
      hlsLayerRetryAt = null;
    }
  }

  function scheduleHlsLayerRetry(): void {
    if (hlsLayerRetryAt !== null || hlsLayerRetries >= HLS_LAYER_RETRY_MAX) {
      return;
    }
    hlsLayerRetries += 1;
    hlsLayerRetryAt = setTimeout(() => {
      hlsLayerRetryAt = null;
      void reconcileScreenPlan();
    }, HLS_LAYER_RETRY_MS);
  }

  /** Everybody in the room, this participant included. */
  function participantCount(): number {
    return room.remoteParticipants.size + 1;
  }

  /**
   * The plan for this room right now. The ceiling comes from
   * `screenMaxBitrate` rather than from the quality's ladder, so a ceiling set
   * directly (`setScreenMaxBitrate`) is what a later publish carries, exactly
   * as that method promises; the two agree whenever the quality was the last
   * thing set. The cap still binds it.
   */
  function currentScreenPlan(): ScreenSimulcastPlan {
    return applyScreenPublishCeiling(computeScreenPlan());
  }

  /**
   * Hold the plan's top to the host's watch-party ceiling
   * (`screenHlsPublishHeight`), which matters in the window BEFORE the egress
   * is up: `hlsSource` is still null then, so `computeScreenPlan` has no HLS
   * branch to cap it and a small-room Auto share would publish 1080. Capping
   * here makes `publishScreen` constrain the capture to the chosen height from
   * the first frame. Once the egress is live the HLS branches already hold the
   * plan at `maxPublishHeight`, so this is a no-op. Null means "not a watch
   * party" and leaves every ordinary call untouched.
   */
  function applyScreenPublishCeiling(
    plan: ScreenSimulcastPlan,
  ): ScreenSimulcastPlan {
    const cap = screenHlsPublishHeight;
    if (cap === null || plan.topHeight <= cap) {
      return plan;
    }
    const ceilingBitrate = screenBitrateFor(
      cap >= 1080 ? "1080p" : cap >= 720 ? "720p" : cap >= 480 ? "480p" : "360p",
    );
    return {
      ...plan,
      topHeight: cap,
      topBitrate: Math.min(plan.topBitrate, ceilingBitrate),
      lowerLayers: plan.lowerLayers.filter((layer) => layer.height < cap),
    };
  }

  function computeScreenPlan(): ScreenSimulcastPlan {
    const hls =
      hlsSource === null
        ? null
        : {
            ...hlsSource,
            currentHeight:
              appliedScreenCaptureHeight ??
              publishedScreenPlan?.topHeight ??
              null,
            currentCeilingBps: publishedScreenPlan?.topBitrate ?? null,
            // The host's chosen ceiling rides on the HLS input so
            // `hlsSourceTopHeight` holds the raise at it (720 by default,
            // 1080 on opt-in). `undefined` falls back to the 720 default.
            maxPublishHeight: screenHlsPublishHeight ?? undefined,
          };
    const plan = screenSimulcastPlan(
      screenQuality,
      participantCount(),
      hls,
    );
    const hlsTop = hlsSourceTopHeight(screenQuality, hls);
    if (hlsTop !== null && hlsTop > LARGE_ROOM_SCREEN_HEIGHT) {
      // The share is the ladder's source: the egress transcodes from this
      // track, so holding it at the large-room ceiling would cap every
      // playlist viewer too. `screenSimulcastPlan` already decided the
      // height; the ceiling has to follow, or a `screenMaxBitrate` set
      // directly while the cap DID apply would silently keep it at
      // 1.5 Mbit/s. Only this branch: everywhere else `screenMaxBitrate`
      // stays exactly what a caller set, which is what it promises.
      //
      // Do not spend the 1080 ceiling while capture is still 720. Applying
      // 8 Mbps the moment the raise is *allowed* made `canRaiseHlsTop`
      // demand 10 Mbps on the next tick (1.25× that ceiling), so a 9 Mbps
      // uplink that had cleared the 5 Mbps hold bar never finished restoring.
      const captureHeight =
        appliedScreenCaptureHeight ?? publishedScreenPlan?.topHeight ?? null;
      const captureIsTop =
        typeof captureHeight === "number" &&
        captureHeight > LARGE_ROOM_SCREEN_HEIGHT;
      return {
        ...plan,
        topBitrate: captureIsTop
          ? Math.max(plan.topBitrate, screenMaxBitrate)
          : HLS_HELD_720_BITRATE,
      };
    }
    if (plan.heldForHls) {
      return {
        ...plan,
        topBitrate: HLS_HELD_720_BITRATE,
      };
    }
    return {
      ...plan,
      // A 60 fps capture is twice the frames under one allowance; see
      // `SCREEN_60FPS_BITRATE_FACTOR`. Not under the large-room cap, whose
      // number is about the SFU's downstream bill rather than the picture.
      topBitrate: plan.capped
        ? Math.min(screenMaxBitrate, LARGE_ROOM_SCREEN_BITRATE)
        : screenPublishFps === 60
          ? Math.round(screenMaxBitrate * SCREEN_60FPS_BITRATE_FACTOR)
          : screenMaxBitrate,
    };
  }

  function trackCaptureHeight(track: MediaStreamTrack): number | null {
    try {
      const height =
        typeof track.getSettings === "function"
          ? track.getSettings().height
          : undefined;
      return typeof height === "number" && height > 0
        ? Math.round(height)
        : null;
    } catch {
      return null;
    }
  }

  function rememberNativeCapture(track: MediaStreamTrack): number | null {
    const height = trackCaptureHeight(track);
    if (height) {
      nativeScreenCaptureHeight = height;
    }
    return nativeScreenCaptureHeight;
  }

  /**
   * Put the published share's `maxFramerate` and ceiling where the guard and
   * the capture's current frame rate say. Shared by the guard and by
   * `refreshScreenFrameRate`. A watch party's ingest is left alone.
   */
  async function applyScreenGuardCeiling(
    ceiling: ShareGuardCeiling | null,
  ): Promise<void> {
    await enqueueScreenOp(async () => {
      const feedingHls =
        screenPlanPinned ||
        (hlsSource !== null && hlsSource.ladderTopHeight !== null);
      if (feedingHls) {
        // A watch party's ingest is pinned to its own rules; the guard is
        // never allowed to move it.
        screenGuardCeiling = null;
        return;
      }
      screenGuardCeiling = ceiling;
      const epoch = screenShareEpoch;
      const track = publishedScreenTrack;
      const sender = room.localParticipant.getTrackPublication(
        Track.Source.ScreenShare,
      )?.track?.sender;
      if (!track || !sender) {
        return;
      }
      try {
        const params = sender.getParameters();
        // Lifting the guard hands back whatever the capture delivers, which
        // is what publish used to set.
        const fps = ceiling
          ? Math.min(ceiling.maxFps, publishMaxFrameRateFromTrack(track))
          : publishMaxFrameRateFromTrack(track);
        // Under a ceiling the smaller copies go to 30 before anything the
        // full-picture viewer sees does (`share-guard-layers.ts`).
        const encodings = params.encodings ?? [];
        const rates = guardedLayerFramerates(encodings, fps, ceiling !== null);
        encodings.forEach((encoding, index) => {
          encoding.maxFramerate = rates[index] ?? fps;
        });
        await sender.setParameters(params);
      } catch (err) {
        console.warn(
          "[pqp] SFU screen frame-rate ceiling rejected; keeping the published one",
          err,
        );
      }
      if (screenShareEpoch !== epoch) {
        return;
      }
      await setSourceMaxBitrate(
        Track.Source.ScreenShare,
        currentScreenPlan().topBitrate,
        "screen",
      );
    });
  }

  function planForTrack(track: MediaStreamTrack): ScreenSimulcastPlan {
    screenPublishFps = publishMaxFrameRateFromTrack(track);
    return clampScreenPlanToCapture(
      currentScreenPlan(),
      nativeScreenCaptureHeight ?? trackCaptureHeight(track),
    );
  }

  /**
   * Ask the capture for the plan's height. Resolves whether it took.
   *
   * A display capture accepts `height.max` in every browser this product
   * supports and scales its output down to it, and it climbs back up when the
   * limit is raised again, because the source is the whole screen. A browser
   * that refuses leaves the capture where it was, and the layers the library
   * declares are still true, because it reads them off the track; the only
   * cost is that the top stays at the capture size.
   */
  async function constrainScreenCapture(
    track: MediaStreamTrack,
    height: number,
  ): Promise<boolean> {
    if (typeof track.applyConstraints !== "function") {
      return false;
    }
    if (!screenCaptureConstraints) {
      screenCaptureConstraints =
        typeof track.getConstraints === "function"
          ? { ...track.getConstraints() }
          : {};
    }
    const previousHeight = screenCaptureConstraints.height;
    const guard = screenGuardCeiling;
    // `share_fast_start_quality`, ordinary shares only: the width ceiling the
    // share was opened with silently cancels this height (measured, see
    // `screen-capture-ceiling.ts`), so it is scaled to the height instead. A
    // watch party's source is left exactly as it was: its ladder and its
    // remux were tuned against what it publishes today.
    const scaleWidth =
      shareFastStartQualityActive() &&
      (hlsSource === null || hlsSource.ladderTopHeight === null) &&
      screenHlsPublishHeight === null;
    // The large-room cap is a bitrate ceiling, not a smaller capture. With
    // the flag a room change never republishes, so a capture brought down for
    // a big room would stay down after it empties (measured: 720 lines for the
    // rest of the share), and it would cost a fullscreen viewer the 1080 lines
    // they get today, because Chrome has always ignored the cap's height.
    // Only a height somebody chose reaches the capture.
    const planned =
      scaleWidth && currentScreenPlan().capped
        ? screenSimulcastPlan(screenQuality, 1).topHeight
        : height;
    const heightMax =
      guard?.maxHeight != null ? Math.min(planned, guard.maxHeight) : planned;
    try {
      await track.applyConstraints({
        ...(scaleWidth
          ? screenCaptureCeiling(
              screenCaptureConstraints,
              heightMax,
              typeof track.getSettings === "function" ? track.getSettings() : null,
            )
          : {
              ...screenCaptureConstraints,
              height: {
                ...(typeof previousHeight === "object" ? previousHeight : {}),
                max: heightMax,
              },
            }),
        // The guard's step wins over the snapshot taken before it: without
        // this the next plan change would hand the frame rate back.
        ...(guard
          ? { frameRate: { ideal: guard.maxFps, max: guard.maxFps } }
          : {}),
      });
      return true;
    } catch (err) {
      console.warn(
        "[pqp] screen capture refused the planned height; keeping its size",
        err,
      );
      return false;
    }
  }

  /**
   * Put the screen's picture on the wire under the current plan.
   *
   * `screenShareEncoding`, NOT `videoEncoding`. The library reads the screen's
   * ceiling from a field of its own (`computeVideoEncodings` in
   * livekit-client 2.21.0 swaps `videoEncoding` for `screenShareEncoding`
   * whenever the source is a screen share), and this session used to set the
   * other one. With no ceiling and no simulcast the library returns an empty
   * encoding, so every SFU share went up with no bitrate cap at all, whatever
   * the menu said. That is the single-layer, full-rate stream a hundred phones
   * were each receiving on 5 Sep 2026.
   *
   * The lower layers go up as `VideoPreset`s under `screenShareSimulcastLayers`
   * for ordinary SFU shares. A watch-party HLS source publishes one encoding
   * (`simulcast: false`): egress has no layer picker, and sublayers starve
   * the only copy it transcodes.
   */
  async function publishScreenVideo(
    track: MediaStreamTrack,
    plan: ScreenSimulcastPlan,
  ): Promise<boolean> {
    const epoch = screenShareEpoch;
    const simulcast = screenShareSimulcastEnabled(hlsSource);
    const options = {
      source: Track.Source.ScreenShare,
      simulcast,
      screenShareSimulcastLayers: simulcast
        ? plan.lowerLayers.map(
            (layer) =>
              new VideoPreset(
                layer.width,
                layer.height,
                layer.maxBitrate,
                publishMaxFrameRateFromTrack(track),
              ),
          )
        : [],
      // Ordinary SFU / mesh: hold fps, spend resolution (a film must not
      // become stills). HLS ingest: hold pixels. Egress transcodes whatever
      // size arrives, and Chrome's maintain-framerate walk 1080 → 180 is
      // what every playlist viewer then gets. fps/bitrate can still drop.
      degradationPreference: screenShareDegradationPreference(
        hlsSource,
        screenPriority,
      ),
      screenShareEncoding: {
        maxBitrate: plan.topBitrate,
        maxFramerate: publishMaxFrameRateFromTrack(track),
        ...(screenShareScaleResolutionDownBy(hlsSource) === 1
          ? { scaleResolutionDownBy: 1 as const }
          : {}),
      },
    };
    // VP8 software encode is what we measured sawtoothing on Chromium. H.264
    // can use hardware on many Macs and is what egress already re-encodes
    // toward for HLS. AV1 is skipped: too heavy on host CPU for screen publish.
    try {
      await room.localParticipant.publishTrack(track, {
        ...options,
        videoCodec: "h264",
      });
    } catch (err) {
      console.warn(
        "[pqp] H.264 screen publish refused; retrying without a codec pin",
        err,
      );
      await room.localParticipant.publishTrack(track, options);
    }
    // Stop/disconnect bump the epoch before they await. A publish that
    // finished after that must not stay on the wire or write the plan.
    if (screenShareEpoch !== epoch) {
      // A newer publish of the same track already owns it — do not tear that
      // one down. Only drop a ghost this call created after stop cleared us.
      if (publishedScreenTrack !== track) {
        await room.localParticipant.unpublishTrack(track, false);
      }
      return false;
    }
    publishedScreenPlan = plan;
    appliedScreenCaptureHeight = plan.topHeight;
    screenShareEpoch += 1;
    resetScreenResolutionRecovery();
    // If the ladder is already live (share restarted mid-party), pin now —
    // do not wait for the next setHlsSource tick. Farol caught the window
    // where a room-size change could still republish before that tick.
    if (hlsSource !== null && hlsSource.ladderTopHeight !== null) {
      screenPlanPinned = true;
    }
    return true;
  }

  /**
   * Bring the share on the wire in line with the plan the room now calls for.
   *
   * Runs on every quality change, every time the room grows or shrinks, and
   * every two seconds while a watch party is transcoding from this share
   * (`use-voice.ts` resamples the uplink into `setHlsSource` on that cadence).
   * That last caller is why the pin below exists.
   *
   * A different top HEIGHT means a different set of declared layers, and the
   * only honest way to change those is to publish again, so the track is
   * unpublished without being stopped and published under the new plan; the
   * viewers see the picture blink once. A different top CEILING at the same
   * height is moved in place, with no blink.
   *
   * **While pinned, height never republishes.** Bitrate ceiling only. The pin
   * outlives a brief `setHlsSource(null)` during an egress restart on purpose.
   * `force` (host quality menu) used to be the exception; that minting a new
   * sid is the stall, so quality by name also moves in place.
   */
  function screenShareStill(
    track: MediaStreamTrack,
    epoch: number,
  ): ScreenSimulcastPlan | null {
    if (
      publishedScreenTrack !== track ||
      screenShareEpoch !== epoch ||
      publishedScreenPlan === null
    ) {
      return null;
    }
    return publishedScreenPlan;
  }

  /**
   * `trigger` is why the plan is being looked at again. "room" is somebody
   * joining or leaving, which is what moves the large-room cap
   * (`LARGE_ROOM_PARTICIPANTS`) and therefore the top layer's height.
   *
   * WITH `share_fast_start_quality` A ROOM CHANGE NEVER REPUBLISHES. Measured
   * with `client/e2e/share-fast-start/` (six viewers joining a room of 17):
   * the moment the room passed 20 the share was unpublished and published
   * again under a new track sid, and every viewer's picture went out (a 2x2
   * blank frame) and came back on a brand new subscription, which starts like
   * a join does, and the encoder starts over. A film night crosses that line
   * as people arrive, and again every time somebody drops and rejoins around
   * twenty. With the flag the layer set stays and only the top layer's
   * ceiling moves, in place, to what the plan for the new size says: the same
   * per-viewer ceiling the republish would have given (1.5 Mbit/s above
   * twenty), with nothing torn down. A quality chosen by name still
   * republishes, as before.
   */
  function reconcileScreenPlan(trigger: "room" | "other" = "other"): Promise<void> {
    const run = async () => {
      const track = publishedScreenTrack;
      const published = publishedScreenPlan;
      if (!track || !published) {
        return;
      }
      const epoch = screenShareEpoch;
      const plan = planForTrack(track);
      const heightChanged = plan.topHeight !== published.topHeight;
      // FREEZE. Any unpublish+publish is a new LiveKit sid and a torn-down
      // watch party. Uplink / ladder / room-size opinion changes reach the
      // encoder as a ceiling only. `force` used to republish; that is the
      // stall. Quality by name moves capture and bitrate in place.
      if (screenPlanPinned) {
        const feedingHlsNow =
          hlsSource !== null && hlsSource.ladderTopHeight !== null;
        // Same sid: never retune capture height from BWE while this share
        // is the HLS source. applyConstraints reconfigures the encoder
        // (keyframes, rate-control reset) and is the 1080↔720↔240 hunt.
        // Quality-by-name still moves bitrate in place below. After every
        // await, the epoch must still match: a stop mid-constrain must not
        // write onto the next share.
        if (!feedingHlsNow) {
          const captureTarget = Math.min(
            plan.topHeight,
            published.topHeight,
            nativeScreenCaptureHeight ?? Number.POSITIVE_INFINITY,
          );
          if (captureTarget === appliedScreenCaptureHeight) {
            pendingCaptureHeight = null;
            captureHeightStreak = 0;
          } else if (captureTarget === pendingCaptureHeight) {
            captureHeightStreak += 1;
          } else {
            pendingCaptureHeight = captureTarget;
            captureHeightStreak = 1;
          }
          const needed =
            (pendingCaptureHeight ?? 0) > (appliedScreenCaptureHeight ?? 0)
              ? HLS_SOURCE_RAISE_SAMPLES
              : HLS_SOURCE_DROP_SAMPLES;
          const dwellOk =
            lastCaptureHeightChangeAt === 0 ||
            Date.now() - lastCaptureHeightChangeAt >= HLS_SOURCE_HEIGHT_DWELL_MS;
          if (
            pendingCaptureHeight !== null &&
            pendingCaptureHeight !== appliedScreenCaptureHeight &&
            captureHeightStreak >= needed &&
            dwellOk
          ) {
            const want = pendingCaptureHeight;
            await constrainScreenCapture(track, want);
            const liveAfterConstrain = screenShareStill(track, epoch);
            if (!liveAfterConstrain) {
              return;
            }
            const liveTarget = Math.min(
              planForTrack(track).topHeight,
              liveAfterConstrain.topHeight,
            );
            if (liveTarget !== want) {
              pendingCaptureHeight = liveTarget;
              captureHeightStreak = 1;
            } else {
              appliedScreenCaptureHeight = want;
              pendingCaptureHeight = null;
              captureHeightStreak = 0;
              lastCaptureHeightChangeAt = Date.now();
            }
          }
        } else {
          pendingCaptureHeight = null;
          captureHeightStreak = 0;
        }
        const livePublished = screenShareStill(track, epoch);
        if (!livePublished) {
          return;
        }
        const livePlan = currentScreenPlan();
        const feedingHls = feedingHlsNow;
        const needsHlsLayerSync =
          (feedingHls && !hlsLayersTrimmed) ||
          (!feedingHls && hlsLayersTrimmed);
        const needsHlsEncoderPin =
          feedingHls && screenHlsEncoderUnpinned();
        if (
          livePlan.topBitrate !== livePublished.topBitrate ||
          needsHlsLayerSync ||
          needsHlsEncoderPin
        ) {
          const applied = await setSourceMaxBitrate(
            Track.Source.ScreenShare,
            livePlan.topBitrate,
            "screen",
          );
          if (applied !== "applied") {
            if (needsHlsLayerSync || needsHlsEncoderPin) {
              scheduleHlsLayerRetry();
            }
            return;
          }
          clearHlsLayerRetry();
          hlsLayerRetries = 0;
          hlsLayersTrimmed = feedingHls;
          const liveAfterBitrate = screenShareStill(track, epoch);
          if (!liveAfterBitrate) {
            return;
          }
          publishedScreenPlan = {
            ...liveAfterBitrate,
            topBitrate: livePlan.topBitrate,
          };
        }
        if (feedingHls) {
          await recoverScreenResolution(track, epoch);
        }
        return;
      }
      const inPlace =
        trigger === "room" && shareFastStartQualityActive();
      if (heightChanged && !inPlace) {
        await constrainScreenCapture(track, plan.topHeight);
        if (!screenShareStill(track, epoch)) {
          return;
        }
        appliedScreenCaptureHeight = plan.topHeight;
        // `false`: the capture stays alive; it is the same track going back up.
        await room.localParticipant.unpublishTrack(track, false);
        if (!screenShareStill(track, epoch)) {
          return;
        }
        const kept = await publishScreenVideo(track, plan);
        if (kept) {
          onScreenRepublished?.();
        }
        return;
      }
      if (plan.topBitrate !== published.topBitrate) {
        const applied = await setSourceMaxBitrate(
          Track.Source.ScreenShare,
          plan.topBitrate,
          "screen",
        );
        if (applied !== "applied") {
          return;
        }
        const liveAfterBitrate = screenShareStill(track, epoch);
        if (!liveAfterBitrate) {
          return;
        }
        publishedScreenPlan = {
          ...liveAfterBitrate,
          topBitrate: plan.topBitrate,
        };
      }
    };
    const next = enqueueScreenOp(run).catch((err) => {
      console.warn("[pqp] SFU screen plan could not be applied", err);
    });
    return next;
  }

  /**
   * What the camera's capture is producing right now, in picture lines.
   *
   * A track that has not settled reports nothing, and the honest guess is the
   * size the capture was asked for, exactly as `screenScaleFactor` guesses the
   * screen's. Guessing "no ladder" instead would publish one layer to a camera
   * that turns out to be 720p, and nothing would ever revisit it.
   */
  function cameraCaptureHeight(track: MediaStreamTrack): number {
    // Duck-typed rather than called outright. `getSettings` is on every real
    // `MediaStreamTrack`, but this path also sees the tracks a virtual camera
    // or a test hands over, and a camera that will not turn on because a shim
    // is missing a method is a much worse failure than a ladder built on the
    // size we asked for.
    const settings =
      typeof track.getSettings === "function" ? track.getSettings() : null;
    const height = settings?.height;
    return height && height > 0
      ? height
      : cameraProfileFor(DEFAULT_VIDEO_QUALITY).height;
  }

  function sameRungs(
    a: readonly CameraLayer[],
    b: readonly CameraLayer[] | null,
  ): boolean {
    return (
      b !== null &&
      a.length === b.length &&
      a.every((rung, at) => rung.height === b[at]!.height)
    );
  }

  /**
   * Put a camera on the wire under the ladder its capture size calls for.
   *
   * THE CAMERA PUBLISHES A LADDER. It published `simulcast: false` until
   * 2026-09-08, so there was exactly one copy of a face on the server and
   * every viewer received it whatever size their tile was. `adaptiveStream`
   * has been on the whole time and had nothing to choose from: it can only ask
   * the SFU for a layer the publisher actually encodes. The rungs, and why
   * they are these rungs, are in `video-quality.ts`.
   *
   * `videoEncoding`, NOT `screenShareEncoding`: `computeVideoEncodings` swaps
   * the two by source, and this is the source the *other* one belongs to.
   * Getting it backwards is what shipped an uncapped screen share to a hundred
   * phones on 5 Sep 2026; the same mistake in this direction would put the
   * camera's ceiling in a field nothing reads.
   */
  function cameraRungsFor(track: MediaStreamTrack): readonly CameraLayer[] {
    const height = cameraCaptureHeight(track);
    return cameraPresenter
      ? presenterCameraSimulcastRungs(height)
      : cameraSimulcastRungs(height);
  }

  async function publishCameraVideo(track: MediaStreamTrack): Promise<void> {
    const rungs = cameraRungsFor(track);
    await room.localParticipant.publishTrack(track, {
      source: Track.Source.Camera,
      simulcast: true,
      videoSimulcastLayers: rungs.map(
        (layer) =>
          new VideoPreset(
            layer.width,
            layer.height,
            layer.maxBitrate,
            layer.maxFramerate,
          ),
      ),
      // The camera half of the argument the screen share has been making since
      // it was written: without these the encoder holds resolution and spends
      // framerate, and a face is motion. The encoding is a ceiling, not a
      // target, so a still person still costs almost nothing.
      degradationPreference: "maintain-framerate",
      videoEncoding: {
        maxBitrate: cameraMaxBitrate,
        maxFramerate: VIDEO_MAX_FRAMERATE,
      },
    });
    publishedCameraRungs = rungs;
  }

  /**
   * Bring a live camera's ladder in line with the size its capture is now.
   *
   * WHY IT IS NEEDED AT ALL. `livekit-client` solves each rung's
   * `scaleResolutionDownBy` against the capture's dimensions **at publish
   * time** and declares the resulting sizes to the SFU, which routes a
   * viewer's request against that declaration. Changing the quality mid-call
   * resizes the same track in place (`applyCameraQuality`), so a camera
   * published at 360p and moved to 1080p would keep a divisor solved for 360
   * and hand viewers layers whose declared size is a fiction. Same argument,
   * and the same fix, as `reconcileScreenPlan`.
   *
   * WHY ONLY ON A RUNG CHANGE. Republishing blinks the picture for every
   * viewer, so it is spent only when the SET of layers actually changes: 720p
   * to 1080p keeps all three rungs and moves nothing, 360p to 720p gains one
   * and is worth a blink. A ceiling change alone never comes through here; it
   * moves the top layer in place through `setCameraMaxBitrate`.
   */
  async function reconcileCameraLadder(): Promise<void> {
    const track = publishedCameraTrack;
    if (!track) {
      return;
    }
    const wanted = cameraRungsFor(track);
    if (sameRungs(wanted, publishedCameraRungs)) {
      return;
    }
    try {
      // `false`: the capture stays alive; it is the same track going back up.
      await room.localParticipant.unpublishTrack(track, false);
      if (publishedCameraTrack !== track) {
        // The camera was turned off while this was in flight.
        return;
      }
      await publishCameraVideo(track);
    } catch (err) {
      console.warn("[pqp] SFU camera ladder could not be applied", err);
    }
  }

  function publish(stream: MediaStream): Promise<void> {
    if (pendingMicPublish) {
      pendingMicPublish.stream = stream;
      return pendingMicPublish.done;
    }
    const entry: { stream: MediaStream; done: Promise<void> } = {
      stream,
      done: Promise.resolve(),
    };
    const result = (micPublishing ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => {
        if (pendingMicPublish === entry) {
          pendingMicPublish = null;
        }
        return publishMicNow(entry.stream);
      });
    entry.done = result;
    pendingMicPublish = entry;
    micPublishesOpen += 1;
    const settled = () => {
      micPublishesOpen -= 1;
    };
    micPublishing = result.then(settled, settled);
    return result;
  }

  async function publishMicNow(stream: MediaStream) {
    const [audioTrack] = stream.getAudioTracks();
    if (!audioTrack) {
      throw new Error("No audio track to publish");
    }
    if (published) {
      await room.localParticipant.unpublishTrack(published);
      published = null;
    }
    // A CLONE, not the caller's own track object. LiveKit's mute()/unmute()
    // (and ours, below) work by flipping this object's `.enabled` bit — and
    // the caller keeps its own hand on the SAME underlying MediaStreamTrack
    // for reasons of its own: a mesh call sends it straight to peers, and a
    // watch-party stream mix (`screen-mix.ts`) taps it to gate how loud the
    // mic is in the mix. If this publication wrapped that original track,
    // both owners would be writing one shared `.enabled` bit, and whichever
    // wrote last would win. That is exactly how the mic doubled in production
    // (2026-09-12): unmuting while "Meu mic vai no stream" was on re-enabled
    // the track this standalone publication had been muted onto, which
    // silently reopened the microphone the mix exists to replace, so seated
    // listeners heard the host once live and once through the SFU. A clone
    // gives this publication a bit nobody else can touch, and enabling it
    // stays no-op unless the source itself is stopped.
    const publishedTrack = audioTrack.clone ? audioTrack.clone() : audioTrack;
    // A STABLE local handle to THIS call's track, never read through the
    // outer `published` variable below: another `publish()`/`disconnect()`
    // can repoint or null `published` while this one is still in flight
    // (the source-ended race two paragraphs down is exactly that), and
    // reading `published.mute()` at that point would either touch the
    // WRONG publication or throw on `null`.
    const localTrack = new LocalAudioTrack(publishedTrack);
    published = localTrack;
    // publishTrack starts the sender live. If the capture is already
    // closed (user mute, deafen, SPEAK denied), mute the publication
    // before the first packet, then again if the library re-opened it.
    if (!audioTrack.enabled) {
      await localTrack.mute();
    }
    try {
      await room.localParticipant.publishTrack(localTrack, {
        // NOT OPTIONAL, and leaving it off was a live production bug.
        // `new LocalAudioTrack(raw)` starts at `Track.Source.Unknown` and
        // `publishTrack` only overwrites that when `source` is passed, so every
        // microphone this client ever published reached the SFU tagged
        // `SOURCE_UNKNOWN`. The camera and the screen share were always tagged,
        // which is why nothing looked wrong.
        //
        // What that broke: `liveKitPublishGrant` (server/src/voice/backends.ts)
        // sends `canPublishSources: ["microphone"]` for a member who holds SPEAK
        // and not STREAM, and LiveKit refuses any publish whose source is not in
        // that list (`VideoGrant.GetCanPublishSource`: a non-empty list is an
        // allowlist and UNKNOWN is not in it). In a `watch_party` channel the
        // stream bit is START_WATCH_PARTY, which no ordinary member holds, so
        // exactly that grant is what an invited speaker gets: the microphone was
        // refused by the media server and the app showed a live, unmuted person
        // nobody could hear.
        source: Track.Source.Microphone,
        dtx: true,
        red: true,
      });
    } catch (err) {
      // publishTrack never took ownership of this clone: LiveKit only
      // registers a publication once the call succeeds, so a later
      // `unpublishTrack(published)` above finds no publication for it, logs
      // a warning, and returns without stopping anything — the clone (and
      // the capture it holds a reference to) leaks. `publishMicWhenAllowed`
      // (client/src/hooks/use-voice.ts) retries this exact call up to five
      // times while a grant is still propagating, so every failed attempt
      // would otherwise abandon one more live clone. Stop it ourselves.
      localTrack.stop();
      if (published === localTrack) {
        published = null;
      }
      throw err;
    }

    // Another publish() (or disconnect()) can run to completion while THIS
    // call was awaiting publishTrack above and repoint the shared `published`
    // at its own handle before this one got here. Unlike the catch block
    // above, `unpublishTrack` below is NOT a no-op in that case: LiveKit just
    // finished registering a real sender for `localTrack`, so leaving it be
    // means two live microphone publications on the wire at once, and this
    // is the only code path left holding a reference to the losing one — the
    // shared pointer already moved on, and nothing else will ever fire an
    // "ended" for a source that has not actually ended. Tear it down here,
    // unconditionally: only the shared-pointer check is conditional, so a
    // publish that DID win the race is left alone.
    if (published !== localTrack) {
      try {
        await room.localParticipant.unpublishTrack(localTrack);
      } catch (err) {
        console.warn("[pqp] could not unpublish a superseded mic clone", err);
      } finally {
        // Guarantee the clone stops even if the unpublish above rejected or
        // found nothing to do — `stop()` on an already-stopped track is a
        // no-op, so this is safe whether or not it just succeeded.
        localTrack.stop();
      }
      return;
    }

    // A clone does not stop when the source does — only the `.enabled` bit is
    // shared, per the comment further up; `stop()` on one sibling leaves the
    // other running (`MediaStreamTrack.clone()`, MDN). `stopMicPipeline`
    // (use-voice.ts) stops the capture directly on a device swap, ahead of
    // the `replaceTrack` call that would otherwise unpublish this clone, and
    // a real device can also fail mid-call. Tie the clone to the source's
    // lifecycle from here on, now that `publishTrack` has actually
    // registered a publication for it (checked above) — attaching this any
    // earlier would race an in-flight `publishTrack`: an "ended" firing
    // before it resolves would find no publication yet (`unpublishTrack` a
    // no-op) and still null out `published`, so the moment publishTrack DID
    // resolve above, this function would go on to leave a live, now-untracked
    // publication in the room with nothing left holding a reference to clean
    // it up.
    const onSourceEnded = () => {
      void (async () => {
        try {
          await room.localParticipant.unpublishTrack(localTrack);
        } catch (err) {
          console.warn("[pqp] could not unpublish an ended mic clone", err);
        } finally {
          // `unpublishTrack`'s own stop-on-success might not have run (it
          // rejected, or the room disconnected mid-call); make certain the
          // clone stops regardless rather than lose the only handle to it.
          localTrack.stop();
        }
        if (published === localTrack) {
          published = null;
        }
      })();
    };
    if (audioTrack.readyState === "ended") {
      // Ended while publishTrack was in flight, before this listener could
      // be armed. Clean up now rather than wait for an event that already
      // fired.
      onSourceEnded();
    } else {
      audioTrack.addEventListener("ended", onSourceEnded, { once: true });
    }
    if (!audioTrack.enabled && !localTrack.isMuted) {
      await localTrack.mute();
    }
  }

  snapshot();

  return {
    publish,

    async replaceTrack(stream: MediaStream) {
      await publish(stream);
    },

    async setMuted(muted: boolean) {
      const ask = ++micMuteAsks;
      if (micPublishesOpen > 0) {
        // LiveKit writes the mute state into the publish request and DROPS a
        // change made before the server answers it with the track's id
        // ("could not update mute status for unpublished track"). The local
        // track then says unmuted, the server says muted, and unmuting again
        // changes nothing: a microphone nobody hears. So the change waits for
        // the publish. A mute is silent from this moment all the same.
        if (muted && published) {
          published.mediaStreamTrack.enabled = false;
        }
        while (micPublishesOpen > 0) {
          await micPublishing;
        }
        if (ask !== micMuteAsks) {
          return;
        }
      }
      if (published) {
        await (muted ? published.mute() : published.unmute());
      }
    },

    async publishScreen(stream: MediaStream) {
      return enqueueScreenOp(async () => {
      const [videoTrack] = stream.getVideoTracks();
      if (!videoTrack) {
        throw new Error("No video track to publish");
      }
      const replacing = publishedScreenTrack !== null;
      const [audioTrack] = stream.getAudioTracks();
      const hadAudio = publishedScreenAudioTrack !== null;
      const hasAudio = Boolean(audioTrack);
      const audioChanged = replacing && hadAudio !== hasAudio;
      const plan = currentScreenPlan();
      const epoch = screenShareEpoch;
      // Read native size before height.max, which makes getSettings lie.
      rememberNativeCapture(videoTrack);
      await constrainScreenCapture(videoTrack, plan.topHeight);
      if (!nativeScreenCaptureHeight) {
        rememberNativeCapture(videoTrack);
      }
      if (screenShareEpoch !== epoch) {
        return;
      }
      const publishPlan = planForTrack(videoTrack);
      if (publishPlan.topHeight !== plan.topHeight) {
        await constrainScreenCapture(videoTrack, publishPlan.topHeight);
        if (screenShareEpoch !== epoch) {
          return;
        }
      }

      // Same sid, same egress, same playlist. A host who picks a different
      // window should not rebuffer every viewer. Gaining or losing the
      // share's audio is a different pair of tracks and HAS to republish:
      // a running Track Composite egress is bound to the sids it started
      // with, and an audio track published afterwards never reaches it.
      const publication = room.localParticipant.getTrackPublication(
        Track.Source.ScreenShare,
      );
      const local = publication?.track as
        | { replaceTrack?: (track: MediaStreamTrack) => Promise<void> }
        | undefined;
      if (
        replacing &&
        !audioChanged &&
        local &&
        typeof local.replaceTrack === "function"
      ) {
        await local.replaceTrack(videoTrack);
        if (screenShareEpoch !== epoch) {
          if (publishedScreenTrack !== videoTrack) {
            await room.localParticipant.unpublishTrack(videoTrack, false);
          }
          return;
        }
        publishedScreenTrack = videoTrack;
        if (audioTrack && publishedScreenAudioTrack) {
          const audioPub = room.localParticipant.getTrackPublication(
            Track.Source.ScreenShareAudio,
          );
          const audioLocal = audioPub?.track as
            | { replaceTrack?: (track: MediaStreamTrack) => Promise<void> }
            | undefined;
          if (audioLocal && typeof audioLocal.replaceTrack === "function") {
            await audioLocal.replaceTrack(audioTrack);
            publishedScreenAudioTrack = audioTrack;
          }
        }
        return;
      }

      if (replacing && screenPlanPinned && !audioChanged) {
        // No replaceTrack on this publication. Keep the live sid rather
        // than unpublish; a new sid tears the party down.
        return;
      }

      if (publishedScreenTrack) {
        await room.localParticipant.unpublishTrack(publishedScreenTrack);
        if (screenShareEpoch !== epoch) {
          return;
        }
      }
      publishedScreenTrack = videoTrack;
      screenCaptureConstraints = null;
      // The plan for THIS room at THIS size, applied to the capture before
      // the library reads its dimensions, so the layers it declares are the
      // layers that exist. See `screenSimulcastPlan` for why height and not
      // a divisor.
      const kept = await publishScreenVideo(videoTrack, publishPlan);
      if (!kept) {
        return;
      }
      if (
        hlsSource !== null &&
        hlsSource.ladderTopHeight !== null
      ) {
        const applied = await setSourceMaxBitrate(
          Track.Source.ScreenShare,
          publishPlan.topBitrate,
          "screen",
        );
        if (applied === "applied") {
          hlsLayersTrimmed = true;
        } else {
          scheduleHlsLayerRetry();
        }
      }
      if (replacing) {
        onScreenRepublished?.();
      }

      // The audio half. Absent from most captures, so its absence is not an
      // error, but a re-publish (after a reconnect) must not leave the previous
      // one up either, hence the unpublish before the guard.
      if (publishedScreenAudioTrack) {
        await room.localParticipant.unpublishTrack(publishedScreenAudioTrack);
        publishedScreenAudioTrack = null;
      }
      if (!audioTrack) {
        return;
      }
      publishedScreenAudioTrack = audioTrack;
      await room.localParticipant.publishTrack(audioTrack, {
        source: Track.Source.ScreenShareAudio,
        // A film is not a phone call: DTX would gate the quiet passages and
        // the SFU's own noise handling has no business on a music track.
        dtx: false,
        red: false,
      });
      });
    },

    async publishMicArchive(stream: MediaStream) {
      const [audioTrack] = stream.getAudioTracks();
      if (!audioTrack) {
        return;
      }
      if (publishedMicArchive) {
        await room.localParticipant.unpublishTrack(publishedMicArchive);
        publishedMicArchive = null;
      }
      publishedMicArchive = new LocalAudioTrack(audioTrack);
      await room.localParticipant.publishTrack(publishedMicArchive, {
        // MICROPHONE, NOT AN INVENTED SOURCE. See `MIC_ARCHIVE_TRACK_NAME`:
        // a grant is an allowlist of sources, and the name is what carries
        // the meaning instead.
        source: Track.Source.Microphone,
        name: MIC_ARCHIVE_TRACK_NAME,
        // This publication exists to become a file, so the two things that
        // make speech cheaper on a live call make the file worse. DTX cuts
        // the stream during silence, which an editor lining the voice up
        // against the film reads as drift; RED sends redundant copies, which
        // costs uplink the host is already spending on the share and buys a
        // recording nothing to a listener who does not exist. Opus at 48 kHz
        // mono is what `getUserMedia` and LiveKit already give us, so there
        // is nothing to ask for there.
        dtx: false,
        red: false,
      });
    },

    async unpublishMicArchive() {
      if (!publishedMicArchive) {
        return;
      }
      const track = publishedMicArchive;
      publishedMicArchive = null;
      await room.localParticipant.unpublishTrack(track);
    },

    async publishVoiceTrack(stream: MediaStream) {
      const [audioTrack] = stream.getAudioTracks();
      if (!audioTrack) {
        return;
      }
      if (publishedVoiceTrack) {
        await room.localParticipant.unpublishTrack(publishedVoiceTrack);
        publishedVoiceTrack = null;
      }
      publishedVoiceTrack = new LocalAudioTrack(audioTrack);
      await room.localParticipant.publishTrack(publishedVoiceTrack, {
        // MICROPHONE, NOT AN INVENTED SOURCE — same reasoning as
        // `publishMicArchive`: a grant is an allowlist of sources, and the
        // name (`VOICE_TRACK_NAME`) is what carries the meaning instead.
        source: Track.Source.Microphone,
        name: VOICE_TRACK_NAME,
        // A live watch-party voice, not a phone call: DTX gating the quiet
        // passages would read as the host's mic cutting in and out to the
        // camera/voice egress, and RED's redundancy is spent uplink for
        // nothing the egress needs.
        dtx: false,
        red: false,
      });
    },

    async unpublishVoiceTrack() {
      if (!publishedVoiceTrack) {
        return;
      }
      const track = publishedVoiceTrack;
      publishedVoiceTrack = null;
      await room.localParticipant.unpublishTrack(track);
    },

    async publishStageMix(stream: MediaStream) {
      const [audioTrack] = stream.getAudioTracks();
      if (!audioTrack) {
        return;
      }
      if (publishedStageMix) {
        await room.localParticipant.unpublishTrack(publishedStageMix);
        publishedStageMix = null;
      }
      publishedStageMix = new LocalAudioTrack(audioTrack);
      await room.localParticipant.publishTrack(publishedStageMix, {
        // MICROPHONE, NOT AN INVENTED SOURCE — same reasoning as
        // `publishVoiceTrack`: a grant is an allowlist of sources, and the
        // name (`STAGE_MIX_TRACK_NAME`) is what carries the meaning instead.
        source: Track.Source.Microphone,
        name: STAGE_MIX_TRACK_NAME,
        // Same reasoning as `publishVoiceTrack`: a live mix, not a phone
        // call — DTX gating quiet passages reads as the bus cutting in and
        // out to the egress, and RED's redundancy buys nothing here either.
        dtx: false,
        red: false,
      });
    },

    async unpublishStageMix() {
      if (!publishedStageMix) {
        return;
      }
      const track = publishedStageMix;
      publishedStageMix = null;
      await room.localParticipant.unpublishTrack(track);
    },

    async unpublishScreenAudio() {
      return enqueueScreenOp(async () => {
        if (!publishedScreenAudioTrack) {
          return;
        }
        await room.localParticipant.unpublishTrack(publishedScreenAudioTrack);
        publishedScreenAudioTrack = null;
      });
    },

    async unpublishScreen() {
      return enqueueScreenOp(async () => {
        // Invalidate in-flight reconcile before any await so it cannot write
        // height/bitrate onto a share that no longer exists.
        screenShareEpoch += 1;
        if (publishedScreenAudioTrack) {
          await room.localParticipant.unpublishTrack(publishedScreenAudioTrack);
          publishedScreenAudioTrack = null;
        }
        if (!publishedScreenTrack) {
          return;
        }
        await room.localParticipant.unpublishTrack(publishedScreenTrack);
        publishedScreenTrack = null;
        publishedScreenPlan = null;
        screenCaptureConstraints = null;
        screenGuardCeiling = null;
        // A new share is a new decision. The pin is per broadcast, not per
        // session: somebody who stops and shares a different window gets the
        // plan that window and that room call for.
        screenPlanPinned = false;
        // A new share re-reads the host's choice; do not let this share's
        // ceiling cap the next one (which may not be a watch party).
        screenHlsPublishHeight = null;
        appliedScreenCaptureHeight = null;
        nativeScreenCaptureHeight = null;
        pendingCaptureHeight = null;
        captureHeightStreak = 0;
        lastCaptureHeightChangeAt = 0;
        hlsLayersTrimmed = false;
        hlsLayerRetries = 0;
        clearHlsLayerRetry();
        resetScreenResolutionRecovery();
      });
    },

    async publishCamera(stream: MediaStream) {
      const [videoTrack] = stream.getVideoTracks();
      if (!videoTrack) {
        throw new Error("No video track to publish");
      }
      if (publishedCameraTrack) {
        await room.localParticipant.unpublishTrack(publishedCameraTrack);
      }
      publishedCameraTrack = videoTrack;
      await publishCameraVideo(videoTrack);
    },

    reconcileCameraLadder,

    setCameraPresenter(on: boolean) {
      cameraPresenter = on;
      const track = publishedCameraTrack;
      return track !== null && !sameRungs(cameraRungsFor(track), publishedCameraRungs);
    },

    async setCameraMaxBitrate(maxBitrate: number) {
      cameraMaxBitrate = maxBitrate;
      await setSourceMaxBitrate(Track.Source.Camera, maxBitrate, "camera");
    },

    async setScreenMaxBitrate(maxBitrate: number) {
      // Stored first and applied second, in that order, because the two halves
      // answer different questions: the field is what a *later* publish will
      // carry (a share started after the choice, or republished after a
      // reconnect), and the call is what the share already on the wire gets.
      screenMaxBitrate = maxBitrate;
      await enqueueScreenOp(async () => {
        const applied = await setSourceMaxBitrate(
          Track.Source.ScreenShare,
          maxBitrate,
          "screen",
        );
        if (applied === "applied" && publishedScreenPlan) {
          publishedScreenPlan = {
            ...publishedScreenPlan,
            topBitrate: maxBitrate,
          };
        }
      });
    },

    async setScreenGuardCeiling(ceiling: ShareGuardCeiling | null) {
      await applyScreenGuardCeiling(ceiling);
    },

    async setScreenPriority(priority: SharePriority) {
      if (priority === screenPriority) {
        return;
      }
      screenPriority = priority;
      // `setSourceMaxBitrate` writes the degradation preference with the
      // ceiling, and leaves a watch party's ingest on `maintain-framerate`.
      await enqueueScreenOp(async () => {
        await setSourceMaxBitrate(
          Track.Source.ScreenShare,
          currentScreenPlan().topBitrate,
          "screen",
        );
      });
    },

    async refreshScreenFrameRate() {
      const track = publishedScreenTrack;
      if (track) {
        screenPublishFps = publishMaxFrameRateFromTrack(track);
      }
      await applyScreenGuardCeiling(screenGuardCeiling);
    },

    async getScreenSenderReports() {
      const sender = room.localParticipant.getTrackPublication(
        Track.Source.ScreenShare,
      )?.track?.sender;
      if (!sender || typeof sender.getStats !== "function") {
        return [];
      }
      try {
        return [await sender.getStats()];
      } catch {
        return [];
      }
    },

    async setScreenQuality(quality: VideoQuality) {
      screenQuality = quality;
      screenMaxBitrate = screenBitrateFor(quality);
      // Capture and bitrate move in place. Republishing here used to be
      // how a quality pick took effect; that minting a new sid is the stall.
      await reconcileScreenPlan();
    },

    /**
     * "A live HLS ladder is transcoding from my screen share, and this is
     * what my uplink can carry." Null when no egress is running on this
     * channel, which is every ordinary call and the case whose large-room
     * cap must not move.
     *
     * Idempotent on purpose: `use-voice.ts` calls it whenever the stream
     * frame or the uplink sample changes, and only a plan that actually
     * differs reaches `reconcileScreenPlan`'s republish.
     */
    async setHlsSource(next: HlsSourceInput | null) {
      hlsSource = next;
      if (publishedScreenPlan && next && next.ladderTopHeight !== null) {
        // Pin the layers already on the wire the moment a broadcast appears.
        // Height never republishes after this — see reconcileScreenPlan.
        screenPlanPinned = true;
      }
      await reconcileScreenPlan();
    },

    setScreenHlsPublishHeight(height: number | null) {
      // Synchronous and set BEFORE publishScreen: the publish reads
      // `currentScreenPlan`, whose ceiling this is, and constrains the capture
      // to it from the first frame. No reconcile here — a live change applies
      // to the next share, not the running one (the egress binds the source at
      // session start; see `watch-party-stream-quality.ts`).
      screenHlsPublishHeight = height;
    },

    async setReceiveQuality(quality: ReceiveQuality) {
      receiveQuality = quality;
      for (const participant of room.remoteParticipants.values()) {
        for (const publication of participant.videoTrackPublications.values()) {
          if (!publication.isSubscribed && earlyShareRequests.has(publication)) {
            // Asked for early under the old ceiling and not bound yet: ask
            // again under this one, so the first picture already obeys it.
            requestShareQualityBeforeSubscribe(publication);
            continue;
          }
          if (publication.isSubscribed) {
            // A choice made by hand is the ceiling from now on, early
            // request or not.
            earlyShareRequests.delete(publication);
            applyReceiveQuality(publication);
          }
        }
      }
    },

    setAudioDelivery(plan: RemoteAudioPlan) {
      audioDelivery.setPlan(plan);
    },

    async unpublishCamera() {
      if (!publishedCameraTrack) {
        return;
      }
      await room.localParticipant.unpublishTrack(publishedCameraTrack);
      publishedCameraTrack = null;
      publishedCameraRungs = null;
    },

    async disconnect() {
      unregisterStats();
      stopWatchingShellWindow();
      delivery.dispose();
      audioDelivery.dispose();
      stopWatchingFullscreen();
      measuredVideos.clear();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      frameMarks.clear();
      streams.clear();
      screenStreams.clear();
      cameraStreams.clear();
      screenAudioStreams.clear();
      qualities.clear();
      // Do not wait on the screen queue: a stalled publishTrack would leave
      // the room unable to close. Epoch bump is enough for in-flight ops to
      // drop their result; the LiveKit room going away drops the rest.
      screenShareEpoch += 1;
      published = null;
      publishedScreenTrack = null;
      publishedScreenPlan = null;
      screenCaptureConstraints = null;
      screenGuardCeiling = null;
      screenHlsPublishHeight = null;
      appliedScreenCaptureHeight = null;
      nativeScreenCaptureHeight = null;
      pendingCaptureHeight = null;
      captureHeightStreak = 0;
      lastCaptureHeightChangeAt = 0;
      hlsLayersTrimmed = false;
      hlsLayerRetries = 0;
      clearHlsLayerRetry();
      publishedCameraTrack = null;
      publishedScreenAudioTrack = null;
      publishedMicArchive = null;
      publishedVoiceTrack = null;
      publishedStageMix = null;
      await room.disconnect();
    },

    isConnected() {
      return room.state === ConnectionState.Connected;
    },

    hasMicPublication() {
      return published !== null;
    },

    async resubscribeVoice(peerId: string) {
      const participant = room.remoteParticipants.get(peerId);
      if (!participant) {
        return false;
      }
      let touched = false;
      for (const pub of participant.audioTrackPublications?.values() ?? []) {
        if (
          pub.source !== Track.Source.Microphone ||
          pub.trackName === MIC_ARCHIVE_TRACK_NAME ||
          pub.trackName === VOICE_TRACK_NAME ||
          pub.trackName === STAGE_MIX_TRACK_NAME
        ) {
          continue;
        }
        try {
          // Off and on again: the server tears the forwarding down and sets
          // it up fresh, and `TrackSubscribed` files a new stream, which the
          // sinks pick up as a new `srcObject`. The audio delivery plan
          // re-applies on that same event.
          pub.setSubscribed(false);
          await new Promise((resolve) => setTimeout(resolve, 300));
          pub.setSubscribed(true);
          touched = true;
        } catch {
          // Gone between the lookup and the call.
        }
      }
      return touched;
    },

    screenPublishLive() {
      if (room.state !== ConnectionState.Connected) {
        return false;
      }
      const publication = room.localParticipant.getTrackPublication(
        Track.Source.ScreenShare,
      );
      const mediaStreamTrack = publication?.track?.mediaStreamTrack;
      return Boolean(
        publication &&
          !publication.isMuted &&
          mediaStreamTrack &&
          mediaStreamTrack.readyState === "live",
      );
    },
  };
}
