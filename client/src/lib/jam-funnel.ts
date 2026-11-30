import {
  JAM_FUNNEL_BATCH_MAX,
  JAM_FUNNEL_ONCE_PER_DAY,
  type JamFunnelClientEvent,
  type JamFunnelClientEventInput,
  type JamFunnelProps,
} from "@pqp/shared";
import { apiFetch } from "@/lib/api";

/**
 * The client's half of the Jam funnel (`docs/JAM_BETA.md`, "Where people stop";
 * server `services/jam-funnel.ts`, runtime flag `jam_funnel_events`, default off).
 *
 * `trackJamFunnel("studio_opened", { serverId, props: { instrument: "bass" } })` is
 * the whole surface. It is fire-and-forget by contract:
 *
 *  - NEVER THROWS, NEVER AWAITS. It queues and returns. A failed request is dropped
 *    (no retry, no queue that grows), a 204 is the answer and is not read, and a
 *    429 is the server saying "enough", also dropped. Nothing a person does waits on
 *    this and nothing they see can break because of it.
 *  - OFF SENDS NOTHING. `App` hands it the flag (`funnel` on `GET /api/jam-public/config`)
 *    through `setJamFunnelEnabled`; until that says yes, and whenever it says no, a
 *    step is dropped where it is noted and no request is ever made. The server checks
 *    the flag again and drops too, so an open tab across a flip is harmless both ways.
 *  - BATCHED. Steps wait a moment and go together (`POST /api/jam/funnel`, at most
 *    `JAM_FUNNEL_BATCH_MAX`), and whatever is waiting when the page is hidden goes
 *    out then (`keepalive`, the `sendBeacon` shape, but with the auth header a beacon
 *    cannot carry).
 *  - ONCE A LOAD for the `*_shown` steps, by name, surface and server: a card that
 *    re-renders is one impression. The server keeps the stronger promise (one a day).
 *  - NOTHING FREE. `props` takes only the enumerated keys of the shared schema; the
 *    type will not take anything else, and the server refuses what it does not know.
 */

const FLUSH_AFTER_MS = 1500;

let enabled = false;
let queue: JamFunnelClientEventInput[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
const shownThisLoad = new Set<string>();
let hideListening = false;

/** `App` says whether the server wants the steps (`funnel` on the jam-public config). */
export function setJamFunnelEnabled(on: boolean): void {
  enabled = on === true;
  if (!enabled) {
    queue = [];
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }
}

export interface JamFunnelNote {
  serverId?: string | null;
  props?: JamFunnelProps;
  /** The song a once-a-day step is about (`song_opened_by_other`): once per song per load here, per day on the server. */
  songId?: string | null;
}

export function trackJamFunnel(name: JamFunnelClientEvent, note: JamFunnelNote = {}): void {
  try {
    if (!enabled) {
      return;
    }
    if (JAM_FUNNEL_ONCE_PER_DAY.includes(name)) {
      const key = `${name}|${note.props?.surface ?? ""}|${note.serverId ?? ""}|${note.songId ?? ""}`;
      if (shownThisLoad.has(key)) {
        return;
      }
      shownThisLoad.add(key);
    }
    queue.push({
      name,
      ...(note.serverId ? { serverId: note.serverId } : {}),
      ...(note.props ? { props: note.props } : {}),
      ...(note.songId ? { songId: note.songId } : {}),
    });
    listenForHide();
    if (queue.length >= JAM_FUNNEL_BATCH_MAX) {
      flushJamFunnel();
    } else if (timer === null) {
      timer = setTimeout(() => flushJamFunnel(), FLUSH_AFTER_MS);
    }
  } catch {
    // The funnel is the last thing allowed to break a screen.
  }
}

/** Send what is waiting, now. Safe to call with nothing waiting. */
export function flushJamFunnel(keepalive = false): void {
  try {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (!enabled || queue.length === 0) {
      queue = [];
      return;
    }
    const events = queue.splice(0, JAM_FUNNEL_BATCH_MAX);
    // More than one batch waiting (only after a long burst): the rest goes on the next tick.
    if (queue.length > 0) {
      timer = setTimeout(() => flushJamFunnel(), 0);
    }
    void apiFetch<unknown>("/api/jam/funnel", {
      method: "POST",
      body: JSON.stringify({ events }),
      ...(keepalive ? { keepalive: true } : {}),
    }).catch(() => {
      // 204 reads as "not JSON" in `apiFetch`, and every other failure is a lost point, not a problem.
    });
  } catch {
    // Same.
  }
}

function listenForHide(): void {
  if (hideListening || typeof document === "undefined") {
    return;
  }
  hideListening = true;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      flushJamFunnel(true);
    }
  });
  window.addEventListener("pagehide", () => flushJamFunnel(true));
}

/** Test seam. */
export function resetJamFunnelForTests(): void {
  enabled = false;
  queue = [];
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
  shownThisLoad.clear();
}

/** Test seam: what is waiting to go. */
export function jamFunnelQueueForTests(): readonly JamFunnelClientEventInput[] {
  return queue;
}
