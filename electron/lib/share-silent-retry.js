"use strict";

/**
 * PQP-31: a share whose computer sound will not open goes out without sound
 * instead of not going out at all.
 *
 * Chromium decides whether the loopback device opens AFTER this shell has
 * answered the display-media request, and a loopback that fails rejects the
 * whole capture with `NotReadableError`, picture included. The handler never
 * hears about it, so it cannot retry by itself. The page can, but a second
 * `getDisplayMedia` would open the picker again for a surface the person
 * chose a second ago.
 *
 * So the shell remembers the surface of the request it just answered with
 * loopback, and the page, having seen that request fail, arms one video-only
 * retry. The next request then gets that same surface without a picker.
 *
 * Every request clears the memory before anything else, so `arm()` is true
 * only when the most recent request carried loopback: a cancelled picker, an
 * auto-pick or a share without sound leaves nothing to retry. The retry is
 * one-shot, never carries audio, and expires after `windowMs`, because the
 * rejection lands within a second of the answer and a stale surface is a
 * share nobody picked.
 *
 * The memory belongs to the frame that made the request (`requesterKey`).
 * Only that frame may arm it, and only its next request gets the surface, so
 * another window can never take a screen somebody picked for a different one.
 */

const SILENT_RETRY_WINDOW_MS = 15_000;

/**
 * A stable key for the frame behind a display-media request or an IPC call:
 * its renderer process and routing id. Null when the frame is gone or cannot
 * be read, and a null key never matches anything.
 */
function requesterKey(frame) {
  try {
    if (!frame) {
      return null;
    }
    const { processId, routingId } = frame;
    return Number.isInteger(processId) && Number.isInteger(routingId)
      ? `${processId}:${routingId}`
      : null;
  } catch {
    return null;
  }
}

function createShareSilentRetry({ now = Date.now, windowMs = SILENT_RETRY_WINDOW_MS } = {}) {
  let remembered = null;
  let armed = false;
  // What each frame's most recent request was answered with, kept apart from
  // `remembered` (which an arm can clear, and which any request clears) so a
  // refusal can say WHY: "none" the request carried no loopback (certain),
  // "loopback" it did. Per frame, never global: another window's request
  // landing between this frame's failure and its arm must not turn into "your
  // request carried no loopback". A frame that cannot be read has no record,
  // and so never gets a certain answer.
  const lastRequestByFrame = new Map();
  const MAX_FRAMES = 16;

  function noteRequest(requester, state) {
    if (requester === null) {
      return;
    }
    lastRequestByFrame.delete(requester);
    lastRequestByFrame.set(requester, state);
    if (lastRequestByFrame.size > MAX_FRAMES) {
      lastRequestByFrame.delete(lastRequestByFrame.keys().next().value);
    }
  }

  function fresh(requester) {
    return (
      remembered !== null &&
      requester !== null &&
      remembered.requester === requester &&
      now() - remembered.at <= windowMs
    );
  }

  return {
    /**
     * Called at the top of every display-media request. Returns the surface
     * to reuse when the same frame armed a retry and this request is the
     * video-only one it promised, otherwise null. Clears the memory either way.
     */
    take(audioRequested, requester = null) {
      const reuse =
        armed && audioRequested !== true && fresh(requester) ? remembered.source : null;
      remembered = null;
      armed = false;
      noteRequest(requester, "none");
      return reuse;
    },
    /** The request `requester` just made was answered with loopback for `source`. */
    rememberLoopback(source, requester = null) {
      remembered = source && requester !== null ? { source, requester, at: now() } : null;
      armed = false;
      noteRequest(requester, source ? "loopback" : "none");
    },
    /**
     * The page saw its request fail. True when a retry is now armed. Another
     * frame gets false and changes nothing: the surface is not its to retry.
     */
    arm(requester = null) {
      if (remembered !== null && remembered.requester !== requester) {
        return false;
      }
      armed = fresh(requester);
      if (!armed) {
        remembered = null;
      }
      return armed;
    },
    /**
     * `arm()` with the reason for a refusal, for a page that must not guess.
     * `"armed"` is a retry ready. Only `"no-loopback"` is proof that sound was
     * not what failed the capture: the latest request THIS frame made was not
     * answered with loopback (another frame's request never changes that). `"expired"`, `"other-frame"` and `"unknown"`
     * (an unreadable frame) say nothing about the sound either way.
     */
    armWithReason(requester = null) {
      let reason;
      const last = requester === null ? undefined : lastRequestByFrame.get(requester);
      if (last === undefined) {
        reason = "unknown";
      } else if (last === "none") {
        reason = "no-loopback";
      } else if (remembered === null) {
        reason = "expired";
      } else if (remembered.requester !== requester) {
        reason = "other-frame";
      } else {
        reason = fresh(requester) ? "armed" : "expired";
      }
      const ok = this.arm(requester);
      if (ok) {
        return "armed";
      }
      return reason === "armed" ? "unknown" : reason;
    },
  };
}

module.exports = { SILENT_RETRY_WINDOW_MS, createShareSilentRetry, requesterKey };
