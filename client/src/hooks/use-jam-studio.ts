import type { CreateJamSongRequest, JamInstrument, JamTrack } from "@pqp/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  listInputs,
  tapTempo,
  type JamEngine,
  type JamInput,
  type JamTake,
  type LatencyResult,
  type LatencyStatus,
  type RecordingHandle,
} from "@/lib/jam";
import { phaseHoldsUnsentWork, useLeaveGuard } from "@/hooks/use-leave-guard";
import { createJamSong, deleteJamSong, jamErrorKind, updateJamTrack, type JamErrorKind } from "@/lib/jam-api";
import {
  createPublicJam,
  jamPublicErrorKind,
  publishJamSong,
  type JamPublicErrorKind,
} from "@/lib/jam-public-api";
import { loadJamPublicWaiting } from "@/lib/jam-public-store";
import { takePublicConsent, type PublicTakeChoice } from "@/lib/jam-take-consent";
import { blockPeaks, isSilentTake, silentIn } from "@/lib/jam-take-silence";
import { forgetCheckSkipped, isCheckSkipped, rememberCheckSkipped } from "@/lib/jam-latency-skip";
import { postedOutcome, replaceInMix, takeToReplace, type PostedOutcome } from "@/lib/jam-mix";
import { createLevelMeter, type JamLevelMeter } from "@/lib/jam-level";
import { getJamEngine, syncJamStems, TAKE_STEM_ID } from "@/lib/jam-session";
import { applyJamWrite, jamStoreEpoch, putJamSongOnWall, putJamTrackInSong, rereadJamTracks } from "@/lib/jam-store";
import {
  asRecorded,
  isEdited,
  placed,
  withGain,
  withNudge,
  withTrimEnd,
  withTrimStart,
  type TakeEdits,
} from "@/lib/jam-take-edit";
import {
  postTake,
  prepareStemWithinLimit,
  startJamPost,
  withoutVideo,
  type JamPostProgress,
  type JamPostState,
  type JamPostTake,
} from "@/lib/jam-upload";
import { JAM_TRACK_MAX_DURATION_MS } from "@pqp/shared";

/**
 * The studio's logic, with no layout in it: opening the microphone, the
 * latency check, the count-in, the recording and its live waveform, the take
 * dropped into the mix, the optional edits, and the three-step post.
 *
 * The engine does the placing: `rec.stop()` hands back a take that is already
 * on the song, so posting needs nothing from the person. Everything between
 * "stop" and "post" here is optional.
 */

export type StudioPhase =
  | "boot"
  | "unsupported"
  | "setup"
  | "countdown"
  | "recording"
  | "review"
  | "posting"
  | "done";

/**
 * `waiting`: the browser has not been asked for the microphone yet and will not
 * be until the person presses record. A first visitor who just pressed "start a
 * song" gets a studio first and the permission prompt at the moment the take
 * begins, with a line above the button saying why. Where the permission is
 * already decided (granted, or refused) the input opens at once as before, so
 * the meter works and a refusal is said up front.
 *
 * `lost`: the input was working and went away (unplugged, permission taken back).
 */
export type MicState = "waiting" | "opening" | "ready" | "denied" | "none" | "error" | "lost";

/** The first-use latency screen: not asked yet, measuring, measured, or skipped. */
export type CheckState =
  | "needed"
  | "measuring"
  | "measured"
  | "failed"
  | "skipped"
  /** Somebody with a measurement asked to measure again. */
  | "again";

export interface NewSongDraft {
  title: string;
  artist: string | null;
  joinMode: "open" | "wanted" | "closed";
  wantedInstruments: JamInstrument[];
  /** One per draft, so a retried create lands on the same song. */
  nonce: string;
  /**
   * The start sheet's "Aparecer no jam.pqp.gg" switch was on (and the song an original, in a channel the server
   * offered it for): the song is published right after its first part is sent, through the ordinary publish.
   */
  publishPublic?: boolean;
}

export interface StudioCountIn {
  bars: 0 | 1 | 2;
  bpm: number;
}

export interface UseJamStudioArgs {
  channelId: string;
  /** The song being recorded over; null while starting a new one. */
  songId: string | null;
  /** In-mix tracks that play in the person's ear while they record. */
  backing: readonly JamTrack[];
  draft: NewSongDraft | null;
  initialInstrument: JamInstrument;
  /** The viewer, and whether they may put takes in and out of the mix (for "replace my old take"). */
  viewerId: string | null;
  canSwitchMix: boolean;
  /** The song was deleted while the studio was open (the pane saw it go). */
  songDeleted: boolean;
  /**
   * The take lands on a public jam: it carries the person's consent
   * (`publicConsent`, `docs/JAM_PUBLIC.md`), and a new song is a standalone
   * public jam (`POST /api/jam-public/songs`) rather than a channel's.
   */
  publicTake?: boolean;
  /** The song's public state could not be read yet: a take waits (a retry is offered) instead of posting without its consent. */
  publicUnknown?: boolean;
  standalone?: boolean;
  /**
   * Asked right before a take is posted on a channel song that did not look public: did it become public
   * since this studio read it? `public` after it has made the studio read it again, so the person is asked the
   * question (their own answer for their part) before the part goes; `unknown` when the read failed, which
   * holds the part (a retry is offered) rather than sending it without the question.
   */
  recheckPublic?: () => Promise<"public" | "private" | "unknown">;
}

/**
 * Where the song the start sheet asked to publish stands once its first part is sent.
 * `live` and `review` are the two answers of a publish that worked (`review`: a new account's first
 * public jam waits for an operator), `failed` leaves the song on the server with `kind` saying why and
 * the done screen's button to try again.
 */
export type PublicPublishState =
  | { state: "idle" }
  | { state: "busy" }
  | { state: "live" | "review" }
  | { state: "failed"; kind: JamPublicErrorKind };

const DEFAULT_BPM = 100;
const BEATS_PER_BAR = 4;
/** A take cut short by the input going away is kept when at least this much of it can be heard. */
const MIN_KEPT_MS = 1000;
/** A take stops itself a few seconds before the server's ten-minute ceiling. */
const AUTO_STOP_MS = JAM_TRACK_MAX_DURATION_MS - 5000;

/**
 * Whether opening the microphone now would put the browser's permission prompt
 * on screen. Asked of the Permissions API; a browser that cannot answer for
 * "microphone" (Safari, Firefox) is treated as one that would ask, which is the
 * safe side: the prompt then comes with the press of the record button.
 */
export async function micWouldAsk(): Promise<boolean> {
  try {
    const status = await navigator.permissions?.query({ name: "microphone" as PermissionName });
    return !status || status.state === "prompt";
  } catch {
    return true;
  }
}

export function useJamStudio(args: UseJamStudioArgs) {
  const { channelId, songId, backing, draft, viewerId, canSwitchMix, standalone = false } = args;
  const publicTake = args.publicTake === true || standalone;
  /** On a public jam: the recorded picture goes public too (`yes`), or only the sound (`audio_only`). */
  const [shareVideo, setShareVideo] = useState(true);
  /** A channel member's answer for their part on a public song (`takePublicConsent`): "yes" until they say otherwise, or their earlier answer. */
  const [publicChoice, setPublicChoiceState] = useState<PublicTakeChoice>("yes");
  const publicChoiceTouched = useRef(false);
  const setPublicChoice = useCallback((choice: PublicTakeChoice) => {
    publicChoiceTouched.current = true;
    setPublicChoiceState(choice);
  }, []);
  /** The answer the person already gave on this song, offered as the starting point; never over a choice they made now. */
  const seedPublicChoice = useCallback((choice: PublicTakeChoice) => {
    if (!publicChoiceTouched.current) {
      setPublicChoiceState(choice);
    }
  }, []);
  const shareVideoRef = useRef(true);
  shareVideoRef.current = shareVideo;
  const publicChoiceRef = useRef<PublicTakeChoice>("yes");
  publicChoiceRef.current = publicChoice;
  const [phase, setPhase] = useState<StudioPhase>("boot");
  const [engine, setEngine] = useState<JamEngine | null>(null);
  const [mic, setMic] = useState<MicState>("opening");
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const [latency, setLatency] = useState<LatencyStatus | null>(null);
  const [check, setCheck] = useState<CheckState>("needed");
  const [checkMethod, setCheckMethod] = useState<"loopback" | "tap-along" | null>(null);
  const [checkResult, setCheckResult] = useState<LatencyResult | null>(null);
  const [instrument, setInstrument] = useState<JamInstrument>(args.initialInstrument);
  const [countIn, setCountIn] = useState<StudioCountIn>({ bars: 1, bpm: DEFAULT_BPM });
  const [wantsVideo, setWantsVideo] = useState(false);
  const [camera, setCamera] = useState<MediaStream | null>(null);
  const [cameraError, setCameraError] = useState(false);
  const [beat, setBeat] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(0);
  // The live waveform appends a peak every 80 ms for up to ten minutes: a list
  // copied on every append is quadratic, so it is one array pushed to, with a
  // version the lane reads to know it grew.
  const livePeaksRef = useRef<number[]>([]);
  const [livePeaksVersion, setLivePeaksVersion] = useState(0);
  const resetPeaks = useCallback(() => {
    livePeaksRef.current = [];
    setLivePeaksVersion((before) => before + 1);
  }, []);
  const [playError, setPlayError] = useState(false);
  const [take, setTake] = useState<JamTake | null>(null);
  const [edits, setEdits] = useState<TakeEdits | null>(null);
  const [takeVideoUrl, setTakeVideoUrl] = useState<string | null>(null);
  const [progress, setProgress] = useState<JamPostProgress>({ stage: "uploading", fraction: 0 });
  const [postError, setPostError] = useState<JamErrorKind | null>(null);
  const [posted, setPosted] = useState<{ songId: string; trackId: string } | null>(null);
  /** A standalone jam this studio just created: where it stands publicly (only `live` can be shared with a stranger). */
  const [createdStatus, setCreatedStatus] = useState<string | null>(null);
  /** The start sheet's switch was on: the new channel song is published after its first part (`publishAfterFirstPart`). */
  const [publicPublish, setPublicPublish] = useState<PublicPublishState>({ state: "idle" });
  /** The song turned public while this take waited to be sent: the question is asked again before it goes. */
  const [publicJustOn, setPublicJustOn] = useState(false);
  const publishAttempted = useRef(false);
  const publicPublishRef = useRef<PublicPublishState>({ state: "idle" });
  const recheckRef = useRef(args.recheckPublic);
  recheckRef.current = args.recheckPublic;
  const [startError, setStartError] = useState<string | null>(null);
  /** The song went away under a take: post it as a song of its own instead. */
  const [detached, setDetached] = useState<NewSongDraft | null>(null);
  const [goneOnPost, setGoneOnPost] = useState(false);
  const [wantsReplace, setWantsReplace] = useState(true);
  const [swapFailed, setSwapFailed] = useState(false);
  /** What the take became, for the "done" screen to say it (`postedOutcome`). */
  const [outcome, setOutcome] = useState<PostedOutcome | null>(null);
  /** The input went away mid-recording: what happened to the take, for the screen to say. */
  const [micLost, setMicLost] = useState<"kept" | "empty" | null>(null);
  /** The song was closed to new takes while this one waited: it can never be sent there. */
  const [closedOnPost, setClosedOnPost] = useState(false);

  const handle = useRef<RecordingHandle | null>(null);
  const meter = useRef<JamLevelMeter | null>(null);
  const level = useRef(0);
  const levelListeners = useRef(new Set<(peak: number) => void>());
  const phaseRef = useRef<StudioPhase>("boot");
  phaseRef.current = phase;
  const grid = useRef<{ t0: number; f0: number; beatSec: number; total: number } | null>(null);
  const taps = useRef<number[]>([]);
  const job = useRef<{ state: JamPostState; take: JamPostTake } | null>(null);
  /** "Send the sound only" was chosen for this take: the picture is not part of any later try. */
  const videoSkipped = useRef(false);
  const createdSongId = useRef<string | null>(null);
  const cameraRef = useRef<MediaStream | null>(null);
  const takeUrl = useRef<string | null>(null);
  const backingRef = useRef(backing);
  backingRef.current = backing;

  /** True from teardown until the next boot: a late answer is not wanted. */
  const torn = useRef(false);
  /** The pending "hear it with the band" start after a stop: dropped when the take or the studio goes. */
  const reviewTimer = useRef<number | null>(null);
  const clearReviewTimer = useCallback(() => {
    if (reviewTimer.current !== null) {
      window.clearTimeout(reviewTimer.current);
      reviewTimer.current = null;
    }
  }, []);

  const refreshLatency = useCallback(async (live: JamEngine) => {
    try {
      const status = await live.latency();
      setLatency(status);
      return status;
    } catch {
      return null;
    }
  }, []);

  /** Opens the input; true when it is open and ready to record from. */
  const openMic = useCallback(
    async (live: JamEngine, wanted?: string | null): Promise<boolean> => {
      setMic("opening");
      let opened: JamInput;
      try {
        opened = await live.openInput(wanted ? { deviceId: wanted } : {});
      } catch (failure) {
        const name = (failure as { name?: string } | null)?.name;
        setMic(
          name === "NotAllowedError" || name === "SecurityError"
            ? "denied"
            : name === "NotFoundError" || name === "OverconstrainedError"
              ? "none"
              : "error",
        );
        return false;
      }
      // The studio went away while the browser was asking: nobody is left to close
      // what has just opened, so it is closed here (only if it is still the one
      // the engine holds, so a newer open is never closed under its owner).
      if (torn.current) {
        if (live.input === opened) {
          opened.close();
          live.input = null;
        }
        return false;
      }
      const input = live.input;
      if (!input) {
        setMic("error");
        return false;
      }
      meter.current?.close();
      meter.current = createLevelMeter(live.context, input.stream);
      setDeviceId(input.deviceId);
      setMic("ready");
      try {
        setDevices(await listInputs());
      } catch {
        setDevices([]);
      }
      const status = await refreshLatency(live);
      // A stored measurement for this pair of devices is the end of the check.
      if (status && status.current.method !== "estimate") {
        setCheck("measured");
      } else if (status && isCheckSkipped(status.key)) {
        // Skipped before on this very pair: only the chip and the quiet "Calibrar".
        setCheck("skipped");
      }
      return true;
    },
    [refreshLatency],
  );

  // ---- boot: engine, backing, microphone ---------------------------------
  // Runs again if React remounts the studio (StrictMode in development), so it
  // is written to be repeated: the engine is shared, an input open closes the
  // one before it, and a boot that was cancelled stops touching state.
  const engineRef = useRef<JamEngine | null>(null);
  useEffect(() => {
    let cancelled = false;
    torn.current = false;
    const supported =
      typeof AudioWorkletNode !== "undefined" &&
      typeof navigator !== "undefined" &&
      Boolean(navigator.mediaDevices?.getUserMedia);
    if (!supported) {
      setPhase("unsupported");
      return;
    }
    let detach: (() => void) | null = null;
    void (async () => {
      try {
        const live = await getJamEngine();
        if (cancelled) {
          return;
        }
        engineRef.current = live;
        // The engine is shared with the song panel, which may be playing the song
        // right now ("Gravar por cima" pressed mid-song). The panel sits inert
        // behind the studio, so its pause button cannot be reached: the studio
        // starts silent, and its own play button is the one that plays the band.
        live.player.stop();
        setEngine(live);
        setPhase((before) => (before === "boot" ? "setup" : before));
        // Never `listen`: the studio records against the originals (FLAC), so a song that was being
        // heard from the Opus listening copies is put back on them here (`syncJamStems`), and
        // `startRecording` below waits for that before the take starts.
        void syncJamStems(live, backingRef.current);
        detach = live.onDevicesChanged((status) => {
          setLatency(status);
          setDeviceId(live.input?.deviceId ?? null);
          void listInputs().then(setDevices, () => undefined);
        });
        if (await micWouldAsk()) {
          // Nothing is asked until the person presses record (`startRecording`).
          if (!cancelled) {
            setMic("waiting");
          }
          return;
        }
        await openMic(live);
      } catch {
        if (!cancelled) {
          setMic("error");
          setPhase((before) => (before === "boot" ? "setup" : before));
        }
      }
    })();
    return () => {
      cancelled = true;
      torn.current = true;
      clearReviewTimer();
      detach?.();
    };
  }, [openMic, clearReviewTimer]);

  // The backing follows the song while the studio is open (a track arrives).
  const backingSignature = backing
    .map((track) =>
      [track.id, track.inMix, track.audioUrl.split("?")[0], track.offsetMs, track.trimStartMs, track.trimEndMs].join(":"),
    )
    .join(",");
  useEffect(() => {
    if (engine) {
      void syncJamStems(engine, backingRef.current);
    }
  }, [engine, backingSignature]);

  // ---- the level meter and the live waveform ------------------------------
  useEffect(() => {
    if (mic !== "ready") {
      return;
    }
    let bucket = 0;
    let bucketSince = performance.now();
    const timer = window.setInterval(() => {
      const peak = meter.current?.read() ?? 0;
      level.current = peak;
      for (const listener of levelListeners.current) {
        listener(peak);
      }
      if (phaseRef.current !== "recording") {
        bucket = 0;
        bucketSince = performance.now();
        return;
      }
      bucket = Math.max(bucket, peak);
      const now = performance.now();
      if (now - bucketSince >= 80) {
        const value = bucket;
        bucket = 0;
        bucketSince = now;
        livePeaksRef.current.push(Math.min(1, value));
        setLivePeaksVersion((before) => before + 1);
      }
    }, 30);
    return () => window.clearInterval(timer);
  }, [mic]);

  // ---- the camera ----------------------------------------------------------
  useEffect(() => {
    if (!wantsVideo) {
      cameraRef.current?.getTracks().forEach((one) => one.stop());
      cameraRef.current = null;
      setCamera(null);
      return;
    }
    let cancelled = false;
    setCameraError(false);
    navigator.mediaDevices
      .getUserMedia({ video: { width: 640, height: 360 }, audio: false })
      .then((stream) => {
        if (cancelled) {
          stream.getTracks().forEach((one) => one.stop());
          return;
        }
        cameraRef.current = stream;
        setCamera(stream);
      })
      .catch(() => {
        if (!cancelled) {
          setCameraError(true);
          setWantsVideo(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [wantsVideo]);

  // ---- the count-in and the clock while recording --------------------------
  useEffect(() => {
    if (phase !== "countdown" && phase !== "recording") {
      return;
    }
    const live = engine;
    if (!live) {
      return;
    }
    const timer = window.setInterval(() => {
      const g = grid.current;
      if (!g) {
        return;
      }
      const now = live.context.currentTime;
      if (now < g.f0) {
        const index = Math.max(0, Math.floor((now - g.t0) / g.beatSec));
        setBeat(Math.min(g.total, index + 1));
        return;
      }
      if (phaseRef.current === "countdown") {
        setPhase("recording");
      }
      const elapsed = Math.max(0, (now - g.f0) * 1000);
      setElapsedMs(elapsed);
      if (elapsed >= AUTO_STOP_MS) {
        void stopRef.current();
      }
    }, 40);
    return () => window.clearInterval(timer);
  }, [phase, engine]);

  // ---- actions ---------------------------------------------------------------
  const stopRef = useRef<() => Promise<void>>(async () => undefined);

  const startRecording = useCallback(async () => {
    const live = engine;
    if (!live || (mic !== "ready" && mic !== "waiting")) {
      return;
    }
    setStartError(null);
    setMicLost(null);
    clearReviewTimer();
    if (mic === "waiting" && !(await openMic(live))) {
      // Refused, or no microphone: `mic` now says which, and the studio says it in words.
      return;
    }
    try {
      // The click that got us here is the gesture the audio needs.
      await live.context.resume();
      await syncJamStems(live, backingRef.current);
      const status = await live.latency();
      const bars = countIn.bars;
      const handleNow = await live.record({
        fromMs: 0,
        countIn: bars > 0 ? { bars, beatsPerBar: BEATS_PER_BAR, bpm: countIn.bpm } : null,
        camera: wantsVideo ? cameraRef.current : null,
        latency: status.current,
      });
      handle.current = handleNow;
      const sr = live.context.sampleRate;
      grid.current = {
        t0: handleNow.captureStartFrame / sr,
        f0: handleNow.backingStartFrame / sr,
        beatSec: 60 / countIn.bpm,
        total: bars * BEATS_PER_BAR,
      };
      resetPeaks();
      setElapsedMs(0);
      setBeat(0);
      setPhase("countdown");
    } catch {
      setStartError("start");
    }
  }, [engine, mic, openMic, countIn, wantsVideo, resetPeaks, clearReviewTimer]);

  /** A finished take goes on the song, on screen, and plays with the band. */
  const acceptTake = useCallback(
    (live: JamEngine, done: JamTake) => {
      live.addTake(TAKE_STEM_ID, done);
      if (takeUrl.current) {
        URL.revokeObjectURL(takeUrl.current);
      }
      takeUrl.current = done.video ? URL.createObjectURL(done.video.blob) : null;
      setTakeVideoUrl(takeUrl.current);
      setTake(done);
      setEdits(asRecorded(done));
      setPhase("review");
      // Hear it with the band straight away: stopping was the gesture.
      clearReviewTimer();
      reviewTimer.current = window.setTimeout(() => {
        reviewTimer.current = null;
        live.player.play(0).catch(() => setPlayError(true));
      }, 380);
    },
    [clearReviewTimer],
  );

  const stopRecording = useCallback(async () => {
    const live = engine;
    const running = handle.current;
    if (!live || !running) {
      return;
    }
    handle.current = null;
    try {
      acceptTake(live, await running.stop());
    } catch {
      setStartError("stop");
      setPhase("setup");
    }
  }, [engine, acceptTake]);
  stopRef.current = stopRecording;

  /**
   * The input went away (unplugged, permission taken back) while it was
   * `ready`. Mid-recording that is the end of the take: stop it now, keep what was
   * recorded up to there when it is worth hearing (a second of sound that is not
   * a flat line), and otherwise go back to the start and say what happened.
   * Never a screen that keeps saying "Gravando" over a dead input.
   */
  const inputLost = useCallback(async () => {
    setMic("lost");
    const live = engineRef.current;
    const running = handle.current;
    const was = phaseRef.current;
    if (!live || !running || (was !== "countdown" && was !== "recording")) {
      return;
    }
    handle.current = null;
    let done: JamTake | null = null;
    try {
      done = await running.stop();
    } catch {
      done = null;
    }
    if (torn.current) {
      return;
    }
    const played = done ? done.durationMs - done.trimStartMs - done.trimEndMs : 0;
    if (done && played >= MIN_KEPT_MS && !isSilentTake(done, done)) {
      acceptTake(live, done);
      setMicLost("kept");
      return;
    }
    live.player.stop();
    resetPeaks();
    setElapsedMs(0);
    setMicLost("empty");
    setPhase("setup");
  }, [acceptTake, resetPeaks]);
  const inputLostRef = useRef(inputLost);
  inputLostRef.current = inputLost;
  // The track of the open input ends: whoever is recording hears about it now.
  useEffect(() => {
    const track = engine?.input?.track;
    if (mic !== "ready" || !track) {
      return;
    }
    if (track.readyState === "ended") {
      void inputLostRef.current();
      return;
    }
    const onEnded = () => void inputLostRef.current();
    track.addEventListener("ended", onEnded);
    return () => track.removeEventListener("ended", onEnded);
  }, [engine, mic, deviceId]);

  const discardTake = useCallback(() => {
    const live = engine;
    clearReviewTimer();
    live?.player.stop();
    live?.player.removeStem(TAKE_STEM_ID);
    if (takeUrl.current) {
      URL.revokeObjectURL(takeUrl.current);
      takeUrl.current = null;
    }
    setTakeVideoUrl(null);
    setTake(null);
    setEdits(null);
    resetPeaks();
    setElapsedMs(0);
    job.current = null;
    videoSkipped.current = false;
    setPostError(null);
    setMicLost(null);
    setPhase("setup");
  }, [engine, resetPeaks, clearReviewTimer]);

  /**
   * A send that failed leaves the take where it was: back to the review, where
   * it can be adjusted, sent again or recorded over. Nothing is thrown away.
   */
  const backToReview = useCallback(() => {
    setPostError(null);
    setPhase("review");
  }, []);

  const cancelRecording = useCallback(async () => {
    const running = handle.current;
    handle.current = null;
    if (running) {
      await running.cancel().catch(() => undefined);
    }
    resetPeaks();
    setElapsedMs(0);
    setPhase("setup");
  }, [resetPeaks]);

  /** Edit the take on screen: the engine hears it at once, nothing is re-rendered. */
  const edit = useCallback(
    (change: (current: TakeEdits, take: JamTake) => TakeEdits) => {
      if (!take || !edits || !engine) {
        return;
      }
      const next = change(edits, take);
      setEdits(next);
      const at = placed(take, next);
      engine.player.updateStem(TAKE_STEM_ID, {
        offsetMs: at.offsetMs,
        trimStartMs: at.trimStartMs,
        trimEndMs: at.trimEndMs,
        gain: at.gain,
      });
      job.current = null;
    },
    [take, edits, engine],
  );

  const setTrimStart = useCallback((ms: number) => edit((e, t) => withTrimStart(t, e, ms)), [edit]);
  const setTrimEnd = useCallback((ms: number) => edit((e, t) => withTrimEnd(t, e, ms)), [edit]);
  const setNudge = useCallback((ms: number) => edit((e) => withNudge(e, ms)), [edit]);
  const setGain = useCallback((gain: number) => edit((e) => withGain(e, gain)), [edit]);
  const resetEdits = useCallback(() => edit((_, t) => asRecorded(t)), [edit]);

  const replaceTake = useMemo(
    () => takeToReplace(backing, { instrument, viewerId, canSwitchMix }),
    [backing, instrument, viewerId, canSwitchMix],
  );

  /**
   * Publish the song this studio just made (`draft.publishPublic`). Never throws: a refusal leaves the song on
   * the server and says why on the done screen, which offers the button again. With the picture kept private
   * ("Mostrar meu vídeo" off) the starter's answer is "só o áudio" before anything else can read the song.
   */
  const publishAfterFirstPart = useCallback(
    async (newSongId: string, audioOnly: boolean): Promise<void> => {
      if (publishAttempted.current && publicPublishRef.current.state !== "failed") {
        return;
      }
      publishAttempted.current = true;
      const next = (value: PublicPublishState) => {
        publicPublishRef.current = value;
        if (!torn.current) setPublicPublish(value);
      };
      next({ state: "busy" });
      try {
        // The picture choice rides on the publish itself: one transaction makes the song public with the
        // starter's answer already in it, so there is no instant when a private picture could be read.
        const answer = await publishJamSong(newSongId, undefined, {
          fromStart: true,
          consent: audioOnly ? "audio_only" : "yes",
        });
        const status = answer.publication?.status;
        void loadJamPublicWaiting();
        next({ state: status === "review" ? "review" : "live" });
      } catch (failure) {
        next({ state: "failed", kind: jamPublicErrorKind(failure) });
      }
    },
    [],
  );
  /** The done screen's "Tentar de novo" after a publish that failed. */
  const retryPublish = useCallback(() => {
    const target = createdSongId.current;
    if (target) {
      void publishAfterFirstPart(target, job.current?.take.video != null && !shareVideoRef.current);
    }
  }, [publishAfterFirstPart]);

  const posting = useRef(false);
  /** The upload in flight, so leaving the studio stops it instead of letting it finish into a song nobody asked for. */
  const postAbort = useRef<AbortController | null>(null);
  const postedRef = useRef(false);
  const channelRef = useRef(channelId);
  channelRef.current = channelId;
  const post = useCallback(async () => {
    if (!take || !edits || phaseRef.current === "done" || posting.current) {
      return;
    }
    if (args.publicUnknown) {
      setPhase("posting");
      setPostError("network");
      return;
    }
    // A channel song that did not look public when this studio opened may have been published since (its
    // starter pressed "Publicar" while this person recorded): a part sent now would leave without their
    // answer. Ask the server again and, if so, stay on the review with the question drawn.
    if (songId && !standalone && !publicTake && !detached && recheckRef.current) {
      posting.current = true;
      let verdict: "public" | "private" | "unknown" = "unknown";
      try {
        verdict = await recheckRef.current();
      } catch {
        verdict = "unknown";
      }
      posting.current = false;
      if (verdict === "public") {
        setPublicJustOn(true);
        return;
      }
      if (verdict === "unknown") {
        // Fail closed: a part sent while this cannot be verified could leave without the contributor's answer.
        setPhase("posting");
        setPostError("network");
        return;
      }
    }
    setPublicJustOn(false);
    posting.current = true;
    postAbort.current = new AbortController();
    // The identity this post is made under: its answers are not written into the
    // store if another account has taken over by the time they land.
    const asked = jamStoreEpoch();
    setPostError(null);
    setPhase("posting");
    setProgress({ stage: "uploading", fraction: 0 });
    try {
      // Encoded BEFORE the song is created: a take that cannot fit (`prepareStemWithinLimit` throws the
      // server's own 413 without a request) must not leave an empty song behind it.
      if (!job.current) {
        const at = placed(take, edits);
        const upload = await prepareStemWithinLimit(
          {
            samples: take.samples,
            sampleRate: take.sampleRate,
            offsetMs: at.offsetMs,
            trimStartMs: at.trimStartMs,
            trimEndMs: at.trimEndMs,
            video: videoSkipped.current ? null : take.video,
          },
          { gain: at.gain },
        );
        const input: JamPostTake = {
          audio: upload.audio,
          video: upload.video,
          offsetMs: upload.offsetMs,
          trimStartMs: upload.trimStartMs,
          trimEndMs: upload.trimEndMs,
          durationMs: upload.durationMs,
          gain: upload.gain,
          peaks: upload.peaks,
        };
        job.current = { state: startJamPost(input), take: input };
      }
      let targetSong = detached ? createdSongId.current : (songId ?? createdSongId.current);
      if (!targetSong) {
        const source = detached ?? draft;
        if (!source) {
          throw new Error("jam: no song to post into");
        }
        const body: CreateJamSongRequest = {
          title: source.title,
          artist: source.artist,
          joinMode: source.joinMode,
          wantedInstruments: source.joinMode === "wanted" ? source.wantedInstruments : [],
          nonce: source.nonce,
        };
        const { song } = standalone
          ? await createPublicJam(body).then((created) => {
              setCreatedStatus(created.publication.status);
              return { song: created.song };
            })
          : await createJamSong(channelId, body);
        createdSongId.current = song.id;
        targetSong = song.id;
        putJamSongOnWall(channelId, song, asked);
      }
      const answer = await postTake({
        songId: targetSong,
        instrument,
        take: job.current.take,
        state: job.current.state,
        onProgress: setProgress,
        signal: postAbort.current.signal,
        ...(publicTake
          ? {
              publicConsent: takePublicConsent({
                choice: publicChoiceRef.current,
                hasVideo: job.current.take.video != null,
                shareVideo,
              }),
            }
          : {}),
      });
      // The take is on the song from here on, whatever the optional steps below do or
      // however soon the studio closes: its song is never cleaned up as empty.
      postedRef.current = true;
      putJamTrackInSong(channelId, answer.song, answer.track, asked);
      // The start sheet's switch: the new song goes to the public site right after its first part, through the
      // ordinary publish (the server keeps every rule of it: the starter, the flag, a blocked account, a
      // cover, a channel @everyone cannot view, the daily limit, a new account's review).
      if (draft?.publishPublic === true && !detached && !standalone && createdSongId.current === targetSong) {
        await publishAfterFirstPart(targetSong, job.current.take.video != null && !shareVideo);
      }
      // A new take of an instrument the poster already has in the mix replaces it
      // when they said so (the default): the new one in, then the old one out. The
      // take is posted either way, so a failure here is told, never a failed post.
      let swapped = false;
      if (replaceTake && wantsReplace && !answer.track.inMix) {
        const swap = await replaceInMix(
          answer.track.id,
          replaceTake.id,
          async (id, inMix) => {
            const written = await updateJamTrack(id, { inMix });
            applyJamWrite(
              channelId,
              { type: "jam-track-updated", channelId, song: written.song, track: written.track },
              asked,
            );
          },
          () => rereadJamTracks(channelId, targetSong),
        );
        swapped = swap === "replaced";
        if (!swapped) {
          setSwapFailed(true);
        }
      }
      postedRef.current = true;
      // Whether this take plays with others is read from the mix as the server has it NOW: the snapshot
      // this studio held was taken before the upload, and somebody may have posted or left meanwhile.
      // A read that fails says nothing about the band (`postedOutcome`).
      const fresh = answer.track.inMix ? await rereadJamTracks(channelId, targetSong).catch(() => null) : null;
      setOutcome(
        postedOutcome({
          inMix: answer.track.inMix,
          swapped,
          othersInMix: fresh ? fresh.filter((one) => one.inMix && one.id !== answer.track.id).length : null,
        }),
      );
      setPosted({ songId: targetSong, trackId: answer.track.id });
      setPhase("done");
    } catch (failure) {
      // The song is not there any more: the take is kept, and the person chooses.
      if ((failure as { status?: unknown } | null)?.status === 404 && songId && !detached) {
        setGoneOnPost(true);
      }
      // Closed to new takes while this one was waiting: no retry can succeed.
      if (jamErrorKind(failure) === "closed" && songId && !detached) {
        setClosedOnPost(true);
      }
      setPostError(jamErrorKind(failure));
    } finally {
      posting.current = false;
    }
  }, [take, edits, songId, draft, detached, channelId, instrument, replaceTake, wantsReplace, standalone, publicTake, shareVideo, args.publicUnknown, publishAfterFirstPart]);

  /**
   * Post the take as a song of its own (the one it was recorded over is gone).
   * The recording is kept; only the destination changes, so the upload tickets,
   * which belong to the old song, are asked for again.
   */
  const postAsNewSong = useCallback(
    (next: NewSongDraft) => {
      job.current = null;
      createdSongId.current = null;
      setDetached(next);
      setGoneOnPost(false);
      setClosedOnPost(false);
      setPostError(null);
      setPhase("review");
    },
    [],
  );
  useEffect(() => {
    // `post` closes over `detached`: once it is set, post (the click's second half).
    if (detached && phaseRef.current === "review" && !posting.current) {
      void post();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fires once when the draft is set
  }, [detached]);

  /** The picture would not go: post the sound alone, which is already stored. */
  const postWithoutVideo = useCallback(() => {
    videoSkipped.current = true;
    if (job.current) {
      job.current = { ...job.current, state: withoutVideo(job.current.state) };
    }
    void post();
  }, [post]);

  const measure = useCallback(
    async (method: "loopback" | "tap-along") => {
      const live = engine;
      if (!live || mic !== "ready") {
        return;
      }
      setCheck("measuring");
      setCheckMethod(method);
      setCheckResult(null);
      try {
        const result =
          method === "loopback" ? await live.calibrate("loopback") : await live.calibrate("tap-along");
        setCheckResult(result);
        await refreshLatency(live);
        setCheck(result.confidence === "high" || result.confidence === "medium" ? "measured" : "failed");
      } catch {
        setCheck("failed");
      }
    },
    [engine, mic, refreshLatency],
  );

  /** Play or pause what is being reviewed; a refusal is said, not swallowed. */
  const togglePlay = useCallback(async () => {
    if (!engine) {
      return;
    }
    setPlayError(false);
    try {
      await engine.context.resume();
      if (engine.player.state === "playing") {
        engine.player.pause();
      } else {
        await engine.player.play();
      }
    } catch {
      setPlayError(true);
    }
  }, [engine]);

  const skipCheck = useCallback(() => {
    if (latency) {
      rememberCheckSkipped(latency.key);
    }
    setCheck("skipped");
  }, [latency]);
  const recheck = useCallback(() => {
    if (latency) {
      forgetCheckSkipped(latency.key);
    }
    setCheck("again");
    setCheckResult(null);
  }, [latency]);

  /**
   * A typed round trip for this pair of devices (`null` clears it). It beats
   * every measurement (`JamEngine.setManualLatency`), so it is the way to say
   * "my takes always land early or late by this much".
   */
  const [manualLatencyFailed, setManualLatencyFailed] = useState(false);
  const setManualLatency = useCallback(
    async (roundTripMs: number | null): Promise<boolean> => {
      const live = engine;
      if (!live) {
        return false;
      }
      try {
        await live.setManualLatency(roundTripMs);
        await refreshLatency(live);
        setManualLatencyFailed(false);
        return true;
      } catch {
        // Said, not swallowed: the number that applies may not be the one typed.
        setManualLatencyFailed(true);
        return false;
      }
    },
    [engine, refreshLatency],
  );

  const chooseDevice = useCallback(
    async (next: string) => {
      if (engine) {
        setCheck("needed");
        await openMic(engine, next);
      }
    },
    [engine, openMic],
  );

  const retryMic = useCallback(() => {
    if (engine) {
      void openMic(engine, deviceId);
    }
  }, [engine, openMic, deviceId]);

  const tapTempoNow = useCallback(() => {
    const now = performance.now();
    taps.current = [...taps.current.filter((at) => now - at < 2500), now];
    const bpm = tapTempo(taps.current);
    if (bpm) {
      setCountIn((before) => ({ ...before, bpm: Math.min(200, Math.max(50, Math.round(bpm))) }));
    }
  }, []);

  // ---- teardown ------------------------------------------------------------
  // ---- unsent work survives neither a reload nor a closed tab -----------------
  // A take being recorded (the ten minutes of somebody's playing included), one recorded
  // and not sent, and one going up exist only in this page: see `phaseHoldsUnsentWork`.
  useLeaveGuard(phaseHoldsUnsentWork(phase));

  useEffect(() => {
    return () => {
      // The studio is closing with a song it made and nothing in it (the upload
      // failed and the person left, or the page asked and they said so): the
      // song would otherwise sit on the wall of its author with no take.
      postAbort.current?.abort();
      const abandoned = createdSongId.current;
      if (abandoned && !postedRef.current) {
        createdSongId.current = null;
        // Only while the song is still empty, decided by the server in one step: a claim
        // that committed without its answer reaching this page keeps its song (409), and
        // the wall is told only when the song really went.
        const channel = channelRef.current;
        void deleteJamSong(abandoned, { ifEmpty: true }).then(
          () => applyJamWrite(channel, { type: "jam-song-deleted", channelId: channel, songId: abandoned }),
          () => undefined,
        );
      }
      const running = handle.current;
      handle.current = null;
      void running?.cancel().catch(() => undefined);
      meter.current?.close();
      meter.current = null;
      cameraRef.current?.getTracks().forEach((one) => one.stop());
      cameraRef.current = null;
      if (takeUrl.current) {
        URL.revokeObjectURL(takeUrl.current);
        takeUrl.current = null;
      }
      // Closed on the spot, not on a later tick: a remount that opens the input
      // again must not have the new one closed under it.
      const live = engineRef.current;
      if (live) {
        live.player.stop();
        live.player.removeStem(TAKE_STEM_ID);
        live.input?.close();
        live.input = null;
      }
    };
  }, []);

  const levelClock = useMemo(
    () => ({
      subscribe(listener: (peak: number) => void) {
        levelListeners.current.add(listener);
        return () => {
          levelListeners.current.delete(listener);
        };
      },
    }),
    [],
  );

  /** The part of the take that would be heard is a flat line: worth a word before it is sent. */
  // The samples are reduced once per take; an edit (a trim, the volume) only reads the reduction.
  const takeBlocks = useMemo(() => (take ? blockPeaks(take.samples, take.sampleRate) : null), [take]);
  const silent = useMemo(
    () =>
      take && edits && takeBlocks
        ? silentIn(takeBlocks, { fromMs: edits.trimStartMs, toMs: take.durationMs - edits.trimEndMs }, edits.gain)
        : false,
    [take, edits, takeBlocks],
  );

  const needsCheck =
    mic === "ready" &&
    latency !== null &&
    (check === "again" ||
      check === "measuring" ||
      check === "failed" ||
      (check === "needed" && latency.current.method === "estimate"));

  return {
    phase,
    engine,
    mic,
    devices,
    deviceId,
    latency,
    check,
    checkMethod,
    checkResult,
    needsCheck,
    instrument,
    setInstrument,
    countIn,
    setCountIn,
    wantsVideo,
    setWantsVideo,
    camera,
    cameraError,
    beat,
    beats: grid.current?.total ?? 0,
    elapsedMs,
    livePeaks: livePeaksRef.current,
    livePeaksVersion,
    playError,
    togglePlay,
    take,
    edits,
    edited: take && edits ? isEdited(take, edits) : false,
    takeVideoUrl,
    progress,
    postError,
    songGone: (args.songDeleted || goneOnPost) && !detached && songId !== null,
    songClosed: closedOnPost && !detached && songId !== null,
    micLost,
    silent,
    backToReview,
    postAsNewSong,
    replaceTake,
    wantsReplace,
    publicTake,
    shareVideo,
    setShareVideo,
    publicChoice,
    setPublicChoice,
    seedPublicChoice,
    setWantsReplace,
    swapFailed,
    outcome,
    posted,
    createdStatus,
    publicPublish,
    publicJustOn,
    retryPublish,
    startError,
    levelClock,
    startRecording,
    stopRecording,
    cancelRecording,
    discardTake,
    setTrimStart,
    setTrimEnd,
    setNudge,
    setGain,
    resetEdits,
    post,
    postWithoutVideo,
    measure,
    skipCheck,
    recheck,
    setManualLatency,
    manualLatencyFailed,
    chooseDevice,
    retryMic,
    tapTempo: tapTempoNow,
  };
}

export type JamStudio = ReturnType<typeof useJamStudio>;
