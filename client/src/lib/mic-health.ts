/**
 * Notice when the microphone a call is publishing has quietly stopped, so the
 * call can reopen it instead of sending silence until somebody rejoins.
 *
 * WHY THIS EXISTS. The published microphone is not the capture track. It is
 * the output of a WebAudio graph (`createMicPipeline` in `use-voice.ts`): the
 * raw `getUserMedia` track feeds a source node, through the suppressor and the
 * gain, into a `MediaStreamAudioDestinationNode`, and THAT node's track is the
 * one on every mesh sender and the SFU publication. Three things can kill the
 * sound without touching the published track at all:
 *
 *  - the raw capture ENDS: a Bluetooth headset sleeps or drops to another
 *    profile, a USB headset hiccups, the OS default device changes, the OS
 *    revokes the device. The source node then reads silence for ever;
 *  - the raw capture is MUTED and stays live: the browser flags a source that
 *    stopped delivering samples (another app took the device in exclusive
 *    mode, a privacy switch, a driver stall) with a `mute` event and never
 *    ends the track. Waited out for `MIC_CAPTURE_MUTE_GRACE_MS` in case an
 *    `unmute` follows, since a blip undoes itself;
 *  - the AudioContext stops RUNNING (`suspended`). The destination node is
 *    clocked by the context's render thread, so a context that is not
 *    rendering produces nothing.
 *
 * In both cases the published track stays `live` and `enabled`, the mute
 * button says unmuted, the other people in the call are still heard, and the
 * person's own voice reaches nobody. Nothing in the client listened for
 * either, so the only cure was the one a user reported on 2026-10-10: "toda
 * hora minha voz nao sai e tenho que sair e reconectar" (my voice keeps not
 * coming out and I have to leave and reconnect). Rejoining builds a new
 * pipeline, which is exactly what `swapPipeline` already does mid-call for a
 * device change, without leaving.
 *
 * `track.stop()` (our own teardown) does not fire `ended`, per the spec, and a
 * context WE close goes to `closed`, which is ignored here. So the only events
 * that reach `onFault` are ones nobody in this app asked for.
 *
 * Pure apart from the listeners it adds, and it tolerates objects without
 * `addEventListener` (older engines, test doubles), in which case it watches
 * nothing rather than throwing.
 */

export type MicFault = "capture-ended" | "capture-muted" | "context-stalled";

export interface WatchableMicTrack {
  readyState?: string;
  /** The browser's own "this source is delivering nothing" flag. */
  muted?: boolean;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

export interface WatchableMicContext {
  state: string;
  resume?: () => Promise<void>;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

/**
 * How long a `resume()` may take before a context that is still not running
 * counts as stalled. Chrome can leave `resume()` pending for ever on a page it
 * will not let make sound (see `native-share-audio.ts`), so this is bounded.
 */
export const MIC_CONTEXT_RESUME_TIMEOUT_MS = 2_000;

/**
 * How long a raw capture may sit `muted` before it counts as lost. A `mute`
 * event is the browser saying the source stopped delivering samples, and it is
 * sometimes a blip that undoes itself within a second or two (a device
 * renegotiating, the OS busy), so a fault is only declared when no `unmute`
 * has come back inside this window.
 */
export const MIC_CAPTURE_MUTE_GRACE_MS = 5_000;

/**
 * Watch one pipeline. Calls `onFault` at most once, then stops watching: the
 * caller replaces the pipeline, and the replacement gets a watcher of its own.
 * Returns a dispose function; safe to call more than once.
 */
export function watchMicHealth(
  target: { tracks: WatchableMicTrack[]; context: WatchableMicContext },
  onFault: (fault: MicFault) => void,
  options: {
    resumeTimeoutMs?: number;
    muteGraceMs?: number;
    /**
     * False stops listening for `mute` altogether (`ended` and the context are
     * still watched). The controller turns it off after a reopened capture
     * came back muted too: a source that stays muted across a fresh open is
     * muted on purpose (a headset switch, an OS privacy switch, a phone call),
     * and reopening it again can only spend the budget.
     */
    watchMute?: boolean;
    /**
     * A page the user cannot see: WebKit mutes capture for a backgrounded tab
     * and gives it back on return, and reopening then would fail. A muted
     * capture is not declared lost while this says true.
     */
    isPageHidden?: () => boolean;
    setTimer?: (fn: () => void, ms: number) => unknown;
    clearTimer?: (id: unknown) => void;
  } = {},
): () => void {
  const resumeTimeoutMs = options.resumeTimeoutMs ?? MIC_CONTEXT_RESUME_TIMEOUT_MS;
  const setTimer =
    options.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer =
    options.clearTimer ??
    ((id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>));
  const muteGraceMs = options.muteGraceMs ?? MIC_CAPTURE_MUTE_GRACE_MS;
  const isPageHidden =
    options.isPageHidden ??
    (() => typeof document !== "undefined" && document.visibilityState === "hidden");
  const { tracks, context } = target;
  let done = false;
  let resumeTimer: unknown = null;
  let muteTimer: unknown = null;
  const watchMute = options.watchMute !== false;
  // The page was hidden at an earlier check. WebKit hands capture back on
  // return and its `unmute` lands a moment AFTER `visibilitychange`, so the
  // first check that finds the page visible gives it one more grace period
  // instead of judging in that very moment.
  let sawHidden = false;

  const fault = (kind: MicFault) => {
    if (done) {
      return;
    }
    dispose();
    onFault(kind);
  };

  const onTrackEnded = () => fault("capture-ended");

  const clearMuteTimer = () => {
    if (muteTimer !== null) {
      clearTimer(muteTimer);
      muteTimer = null;
    }
  };

  // The capture is `live` but muted: the source node reads silence, the
  // published track stays live and enabled, and the person's own meter (which
  // sits downstream of the source) reads silence too, so the audio-health
  // witness that compares the meter with the wire has nothing to compare.
  const anyMuted = () => tracks.some((track) => track.muted === true);
  const checkMuted = () => {
    muteTimer = null;
    if (done || !anyMuted()) {
      return;
    }
    if (isPageHidden()) {
      sawHidden = true;
      muteTimer = setTimer(checkMuted, muteGraceMs);
      return;
    }
    if (sawHidden) {
      sawHidden = false;
      muteTimer = setTimer(checkMuted, muteGraceMs);
      return;
    }
    fault("capture-muted");
  };
  const onTrackMute = () => {
    if (done || !watchMute || muteTimer !== null) {
      return;
    }
    muteTimer = setTimer(checkMuted, muteGraceMs);
  };
  const onTrackUnmute = () => {
    if (!anyMuted()) {
      sawHidden = false;
      clearMuteTimer();
    }
  };

  const onContextState = () => {
    if (done || context.state !== "suspended") {
      // `running` is healthy; `closed` is our own teardown; `interrupted`
      // (WebKit: a phone call, Siri) is undone by the engine itself when the
      // interruption ends, and reopening the mic during one would fail anyway.
      return;
    }
    if (typeof context.resume !== "function") {
      fault("context-stalled");
      return;
    }
    if (resumeTimer !== null) {
      return;
    }
    let settled = false;
    const check = () => {
      if (settled) {
        return;
      }
      settled = true;
      if (resumeTimer !== null) {
        clearTimer(resumeTimer);
        resumeTimer = null;
      }
      if (!done && context.state !== "running" && context.state !== "closed") {
        fault("context-stalled");
      }
    };
    resumeTimer = setTimer(check, resumeTimeoutMs);
    context.resume().then(check, check);
  };

  function dispose() {
    if (done) {
      return;
    }
    done = true;
    clearMuteTimer();
    if (resumeTimer !== null) {
      clearTimer(resumeTimer);
      resumeTimer = null;
    }
    for (const track of tracks) {
      track.removeEventListener?.("ended", onTrackEnded);
      track.removeEventListener?.("mute", onTrackMute);
      track.removeEventListener?.("unmute", onTrackUnmute);
    }
    context.removeEventListener?.("statechange", onContextState);
  }

  for (const track of tracks) {
    if (typeof track.addEventListener === "function") {
      track.addEventListener("ended", onTrackEnded);
      track.addEventListener("mute", onTrackMute);
      track.addEventListener("unmute", onTrackUnmute);
    }
  }
  if (typeof context.addEventListener === "function") {
    context.addEventListener("statechange", onContextState);
  }

  // Already dead by the time anyone looked: the capture can end between
  // `getUserMedia` resolving and this watcher being attached.
  if (tracks.some((track) => track.readyState === "ended")) {
    queueMicrotask(() => fault("capture-ended"));
  } else {
    if (watchMute && anyMuted()) {
      onTrackMute();
    }
    if (context.state === "suspended") {
      onContextState();
    }
  }

  return dispose;
}

/**
 * A ceiling on automatic reopens, so a device that dies again the moment it
 * is opened, or a context the browser will not let run, cannot turn into a
 * `getUserMedia` loop with the recording indicator flickering. Three in ten
 * minutes is more than any real recovery needs; past it the call is left as
 * it was before this existed, and the event says so.
 */
export function createMicRecoveryBudget(max = 3, windowMs = 10 * 60_000) {
  let stamps: number[] = [];
  return {
    take(now: number): boolean {
      stamps = stamps.filter((at) => now - at < windowMs);
      if (stamps.length >= max) {
        return false;
      }
      stamps.push(now);
      return true;
    },
    reset() {
      stamps = [];
    },
  };
}
