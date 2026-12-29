/**
 * Shared helpers for spreading reconnect-triggered work across a short window
 * instead of firing it the instant every open tab notices the same signal.
 *
 * A deploy drains `/ws` sockets in batches (server/src/lib/drain.ts) or the
 * process restarts outright, so every open tab sees the same close at nearly
 * the same instant. The SFU bounces the same way. Reconnecting (or refetching)
 * right away turns that into a second, self-inflicted spike against the same
 * Postgres pool the drain exists to protect — 141 tabs pinned the pool at 70
 * connections with 79 queued on 2026-09-12. See CLAUDE.md pitfall 10/11 and
 * docs/plans/WATCH_PARTY_POSTMORTEM_2026-09-12.md item C7.
 *
 * Pure and framework-free on purpose: `lib/realtime.ts` is a transport and
 * must not pull React in, and this is shared with it.
 */

/** The window a first reconnect attempt is spread across after a deploy-shaped close. */
export const DRAIN_JITTER_MIN_MS = 500;
export const DRAIN_JITTER_MAX_MS = 4_000;

/** Uniform delay in [minMs, maxMs]. */
export function uniformJitterMs(minMs: number, maxMs: number): number {
  return minMs + Math.random() * (maxMs - minMs);
}

/** Uniform delay in [DRAIN_JITTER_MIN_MS, DRAIN_JITTER_MAX_MS]. */
export function drainJitterMs(): number {
  return uniformJitterMs(DRAIN_JITTER_MIN_MS, DRAIN_JITTER_MAX_MS);
}

/**
 * Whether `fetchedAt` (an epoch ms, or null/undefined for "never fetched") is
 * recent enough that a reconnect need not repeat the fetch. Used to skip a
 * bootstrap refetch when two reconnects land close together — the data is
 * already as fresh as a refetch would make it.
 */
export function isFreshEnough(
  fetchedAt: number | null | undefined,
  maxAgeMs: number,
  now = Date.now(),
): boolean {
  return fetchedAt != null && now - fetchedAt < maxAgeMs;
}

/**
 * `true` when this outage was this machine's own: the browser said the network
 * came back (`online`) during it, just now. That event is about one computer
 * (wifi dropped, a laptop woke up, a cable went back in), never about the
 * server, so nobody else is reconnecting with it.
 *
 * `online` can come shortly BEFORE the old socket is known to be dead: it still
 * looks open and a probe has to settle it. Hence the grace. And an old `online`
 * says nothing about a socket that comes back a while later, which is what a
 * server coming back looks like. Hence the maximum age.
 */
export const OWN_NETWORK_GRACE_MS = 15_000;
export const OWN_NETWORK_MAX_AGE_MS = 30_000;

export function wasOwnNetworkLoss(
  networkBackAt: number | null,
  lostAt: number | null,
  now = Date.now(),
): boolean {
  return (
    networkBackAt !== null &&
    lostAt !== null &&
    networkBackAt >= lostAt - OWN_NETWORK_GRACE_MS &&
    now - networkBackAt < OWN_NETWORK_MAX_AGE_MS
  );
}

/**
 * How long a reconnect waits before it reads what it missed. Everybody
 * reconnects together after a deploy or a crash, so that is spread. Somebody
 * whose own network came back is alone and reads at once. The operator's
 * `client_start_spread` brings the wait back for them too.
 */
export function catchUpDelayMs(
  ownNetwork: boolean,
  minMs: number,
  maxMs: number,
): number {
  return ownNetwork && !startSpreadOn() ? 0 : uniformJitterMs(minMs, maxMs);
}

function startSpreadOn(): boolean {
  try {
    return localStorage.getItem(START_SPREAD_KEY) !== null;
  } catch {
    return false;
  }
}

/**
 * The first bootstrap of a page load starts at once, unless this browser just
 * saw something that sends a whole crowd to F5 together (2026-09-12: a stalled
 * watch party, then a few hundred reloads in the same second against one
 * Postgres pool). Then the load is spread over a few seconds. A deliberate
 * "try again" click is never delayed.
 *
 * The note is one timestamp in `localStorage`, so it also covers somebody who
 * closes the tab and opens the app again. Written by `noteCrowdEvent` at:
 * an established socket dropping (a deploy drain, a server gone), the server
 * saying it is overloaded or not answering (`lib/api.ts`), a live stream or a
 * live watch party on screen, and an update reload.
 *
 * The operator can also bring the wait back for everybody without a deploy (the
 * `client_start_spread` runtime flag, answered on `/api/me`). The client keeps
 * the last answer for its next load, so it takes effect one load later, and a
 * browser that has never loaded the app has nothing remembered.
 */
export const BOOTSTRAP_JITTER_MAX_MS = 3_000;
export const START_SPREAD_KEY = "pqp:start-spread";
export const CROWD_NOTE_KEY = "pqp:crowd-seen-at";
export const CROWD_NOTE_TTL_MS = 2 * 60_000;
/** How often a surface that stays in a crowd (a live stream) renews the note. */
export const CROWD_NOTE_RENEW_MS = 30_000;

// Some browsers abort requests and close the socket on the way out of a page.
// That is the reload itself, not a sign of a crowd. Only for a few seconds: a
// `beforeunload` is not always followed by leaving.
const LEAVING_MS = 5_000;
let leavingAt = 0;
if (typeof window !== "undefined") {
  const leaving = () => {
    leavingAt = Date.now();
  };
  window.addEventListener?.("beforeunload", leaving);
  window.addEventListener?.("pagehide", leaving);
  window.addEventListener?.("pageshow", () => {
    leavingAt = 0;
  });
}

export function noteCrowdEvent(now = Date.now()): void {
  if (now - leavingAt < LEAVING_MS && leavingAt > 0) {
    return;
  }
  try {
    localStorage.setItem(CROWD_NOTE_KEY, String(now));
  } catch {
    // No storage (private mode, full): this load just starts at once.
  }
}

/** Note now and keep noting until the returned cleanup runs, which notes once more. */
export function noteCrowdWhile(): () => void {
  noteCrowdEvent();
  const timer = setInterval(() => noteCrowdEvent(), CROWD_NOTE_RENEW_MS);
  return () => {
    clearInterval(timer);
    noteCrowdEvent();
  };
}

/** The last `/api/me` answer. An API without the flag clears it. */
export function rememberStartSpread(on: boolean): void {
  try {
    if (on) {
      localStorage.setItem(START_SPREAD_KEY, "1");
    } else {
      localStorage.removeItem(START_SPREAD_KEY);
    }
  } catch {
    // No storage: nothing to remember it in.
  }
}

/**
 * One load sends about fifty requests and the server allows an account 120 at
 * once, refilled at 10 a second (`apiLimiter`). So the third load of a tab
 * within a few seconds, somebody pressing F5 again and again, waits the whole
 * spread: a further press then cancels a load that has asked for almost
 * nothing.
 */
export const RAPID_RELOAD_WINDOW_MS = 10_000;
const RECENT_LOADS_KEY = "pqp:recent-loads";

/** Remember this page's load, and say whether two others came just before it. */
function isRapidReload(now: number, pageStartedAt: number): boolean {
  try {
    const stored: unknown = JSON.parse(
      sessionStorage.getItem(RECENT_LOADS_KEY) ?? "[]",
    );
    const earlier = (Array.isArray(stored) ? stored : []).filter(
      (at): at is number =>
        typeof at === "number" &&
        at !== pageStartedAt &&
        Math.abs(now - at) < RAPID_RELOAD_WINDOW_MS,
    );
    sessionStorage.setItem(
      RECENT_LOADS_KEY,
      JSON.stringify([...earlier.slice(-1), pageStartedAt]),
    );
    return earlier.length >= 2;
  } catch {
    return false;
  }
}

/** How long the automatic first load waits: 0 on an ordinary visit. */
export function bootstrapDelayMs(
  now = Date.now(),
  pageStartedAt = Math.round(performance.timeOrigin),
): number {
  if (isRapidReload(now, pageStartedAt)) {
    return BOOTSTRAP_JITTER_MAX_MS;
  }
  let at: number;
  try {
    if (localStorage.getItem(START_SPREAD_KEY) !== null) {
      return Math.random() * BOOTSTRAP_JITTER_MAX_MS;
    }
    at = Number(localStorage.getItem(CROWD_NOTE_KEY) ?? Number.NaN);
  } catch {
    return 0;
  }
  // `abs`: a clock stepped back a little must not hide a fresh note.
  return Math.abs(now - at) < CROWD_NOTE_TTL_MS
    ? uniformJitterMs(0, BOOTSTRAP_JITTER_MAX_MS)
    : 0;
}

export const BOOTSTRAP_RETRY_BASE_MS = 1_000;
export const BOOTSTRAP_RETRY_MAX_MS = 30_000;

/**
 * Delay before an automatic bootstrap retry, full-jitter exponential backoff
 * (the AWS formula), with a floor the server can raise.
 *
 * `attempt` is 0-based and counts failed auto-retries. `retryAfterMs`, when
 * present, is the server's own `Retry-After` — the DB circuit breaker answers a
 * saturated pool with `503 database_unavailable` and `Retry-After: 5` (CLAUDE.md
 * pitfall 17). That value is a FLOOR the client must not undercut, and the herd
 * is spread ON TOP of it, so a 503 that says "come back in 5s" backs off harder
 * than a plain network drop (which starts near zero). Without a `Retry-After`
 * it is ordinary full jitter: a delay drawn uniformly from [0, cap].
 *
 * The floor itself is capped at BOOTSTRAP_RETRY_MAX_MS so a hostile or absurd
 * `Retry-After` cannot wedge the client for minutes.
 */
export function bootstrapRetryDelayMs(
  attempt: number,
  retryAfterMs?: number | null,
): number {
  const cap = Math.min(
    BOOTSTRAP_RETRY_MAX_MS,
    BOOTSTRAP_RETRY_BASE_MS * 2 ** attempt,
  );
  const jitter = Math.random() * cap;
  if (retryAfterMs != null && retryAfterMs > 0) {
    return Math.min(retryAfterMs, BOOTSTRAP_RETRY_MAX_MS) + jitter;
  }
  return jitter;
}

/**
 * Parse an HTTP `Retry-After` header into milliseconds, or null when it is
 * absent or unparseable. Accepts both forms the spec allows: a delta in whole
 * seconds (`"5"`) and an HTTP-date (`"Wed, 21 Oct 2026 07:28:00 GMT"`). A date
 * in the past clamps to 0. `now` is injectable for tests.
 */
export function parseRetryAfterMs(
  header: string | null | undefined,
  now = Date.now(),
): number | null {
  if (header == null) {
    return null;
  }
  const trimmed = header.trim();
  if (trimmed === "") {
    return null;
  }
  // A bare integer number of seconds is the common case (and what our own API
  // sends). `/^\d+$/` on purpose — `Number("5s")` is NaN but `Number(" 5 ")`
  // is 5, and we do not want "5 minutes" silently read as 5ms.
  if (/^\d+$/.test(trimmed)) {
    return Number(trimmed) * 1_000;
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isNaN(dateMs)) {
    return null;
  }
  return Math.max(0, dateMs - now);
}
