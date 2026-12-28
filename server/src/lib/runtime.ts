/**
 * Live process pressure: open WebSockets and the Postgres connection pool.
 *
 * WHY THIS EXISTS. The operator dashboard could say how many people signed up
 * and how many messages they sent, and nothing at all about whether the process
 * serving them was close to a wall. The two numbers that actually predict
 * failure here are the socket count (every signed-in client holds one open for
 * its whole session) and the pool queue — and `waitingCount` is the earliest
 * honest warning the system can give, because it goes above zero while
 * everything still looks fine from the outside: no error, no slow page, just
 * requests standing in line for a connection.
 *
 * EVERYTHING HERE IS FREE. No query, no timer, no allocation per request. The
 * pool counters are plain properties (`_pendingQueue.length` and friends) and
 * `wss.clients.size` is a Set's size. That is deliberate: a block whose whole
 * job is to warn about pool pressure must not be able to *add* any.
 *
 * WIRING. This module is deliberately at the bottom of the import graph — it
 * imports nothing from `db.ts` or `index.ts`, because both of those import it.
 * The owners of the two live values register a getter:
 *   - `db.ts` calls `registerPoolStats` when it creates the pool;
 *   - `index.ts` calls `registerSocketCount` when it creates the WebSocket
 *     server.
 * Nothing registered means zeros, which is the truth for a process that has
 * opened neither (a test, a CLI import).
 */

export interface PoolStats {
  /** `PG_POOL_MAX`. One process, so this is the app's whole DB footprint. */
  max: number;
  /** Connections the pool owns right now: idle plus checked out. */
  total: number;
  /** Owned and free. */
  idle: number;
  /**
   * Requests in the pool's pending queue **right now**.
   *
   * READ THIS BEFORE TREATING IT AS "THE POOL IS EXHAUSTED". Checked against
   * pg-pool's `connect()`: a request is queued when the pool is full **or when
   * an idle client exists**, because the handover to an idle client is deferred
   * to `process.nextTick`. So a burst of concurrent queries in a single tick
   * registers here even with connections to spare, and does again on every cold
   * start while the pool is still opening its first connections.
   *
   * It is therefore a measure of *instantaneous concurrency exceeding what
   * could be handed over synchronously* — which is still the earliest warning
   * available and still means the request did not get a connection at once. The
   * unambiguous wall is this **together with** `total >= max`, which is what
   * `poolPressure` reports as `saturated`.
   */
  waiting: number;
}

/**
 * Checkout ages, registered separately from {@link PoolStats} on purpose.
 *
 * `poolPressure` below is a pure function of how full the pool is, and how
 * *long* a connection has been held is a different question with a different
 * answer (see `lib/pool-checkouts.ts`'s header: `busy: 22` reads the same for
 * twenty-two queries 3 ms old and twenty-two that will never return). Keeping
 * them apart means the pressure rule keeps taking exactly the four numbers it
 * has always taken, and `services/ready.ts`, which samples `PoolStats` for
 * its own saturation check, is untouched by a diagnostic it does not use.
 */
export type { PoolCheckoutStats } from "./pool-checkouts.js";
import { nestedCheckoutCount } from "./pool-hold.js";
import type { PoolCheckoutStats } from "./pool-checkouts.js";
import type { AuthProfileStats } from "../auth/profile-refresh.js";
import type { AdmissionStats } from "./admission.js";
import type { SharedDeflateStats } from "./ws-shared-deflate.js";
import { eventLoopLagSnapshot, type EventLoopLag } from "./event-loop.js";
import {
  notePoolOccupancy,
  poolWaitSnapshot,
  resetPoolWaitForTests,
  type PoolWaitSnapshot,
} from "./pool-wait.js";

/**
 * Three states, not a percentage, because the interesting distinction is not
 * "how full" but "how close to the wall".
 */
export type PoolPressure = "ok" | "tight" | "saturated";

/**
 * The share of `max` at which the pool is called `tight`.
 *
 * A knife-edge at `busy === max` would be true for microseconds at a time and
 * would essentially never be observed by a 30-second poll. 80% is the point at
 * which one more concurrent request starts queueing for real, which is the
 * thing worth seeing *before* it happens.
 */
const TIGHT_FRACTION = 0.8;

/**
 * Pure. The one piece of judgement in this file, so it is the piece that is
 * tested.
 *
 * `saturated` deliberately requires BOTH a queue and a full pool. Reporting a
 * non-empty queue on its own as saturation would paint the dashboard red on
 * every deploy and on every burst the pool absorbed without trouble — see the
 * note on `waiting` — and a red that appears when nothing is wrong is the same
 * failure as an alert that cries wolf.
 */
export function poolPressure(stats: PoolStats): PoolPressure {
  if (stats.max <= 0) {
    // No pool has been opened in this process; there is nothing to be tight.
    return "ok";
  }
  const busy = Math.max(0, stats.total - stats.idle);
  if (stats.waiting > 0 && stats.total >= stats.max) {
    // Queued, with nothing left to open. This is the wall.
    return "saturated";
  }
  // Either running hot, or a queue the pool still has room to absorb.
  return stats.waiting > 0 || busy >= stats.max * TIGHT_FRACTION ? "tight" : "ok";
}

export interface RuntimeMetrics {
  /**
   * ISO, and its own field rather than the payload's `generatedAt` on purpose:
   * this block is sampled per request and is NOT part of the 30-second metrics
   * cache. See `getAdminMetrics`.
   */
  sampledAt: string;
  /** WebSocket connections open right now. */
  sockets: number;
  /**
   * How many of `sockets` negotiated `permessage-deflate`.
   *
   * Read it as a fraction of `sockets`, not on its own. A client that does not
   * offer the extension is served uncompressed and is indistinguishable from a
   * working compressed one from the outside, so this number is what stops
   * "compression is on" from being an assumption (CLAUDE.md pitfall 9). Every
   * stack that connects to this server was measured offering the extension, so
   * a fraction well below 1 means something in front of the API is stripping
   * the header, not that a client is old.
   */
  compressedSockets: number;
  /**
   * Highest concurrent sockets since `peakTrackedSince`.
   *
   * Exact, not sampled: a peak is always reached immediately after a socket
   * opens, and `index.ts` takes a sample on every connection, so no maximum can
   * happen between two observations.
   */
  peakSockets: number;
  pool: PoolStats &
    PoolCheckoutStats & {
      /** `total - idle`: connections checked out right now. */
      busy: number;
      pressure: PoolPressure;
    };
  /**
   * Highest `waiting` since `peakTrackedSince`: the deepest queue seen.
   *
   * Observed at checkout (the pool's `acquire` event), so it can understate the
   * true instantaneous peak by however many requests queued after the last
   * dequeue. It cannot overstate it. Without it a 30-second poll would miss a
   * deploy stampede entirely: the queue forms and drains between two reads.
   *
   * Read it **with** `peakPoolBusy`, not on its own — see the note on `waiting`
   * for why a queue alone is not proof of exhaustion.
   */
  peakPoolWaiting: number;
  /**
   * Highest `busy` since `peakTrackedSince`, observed the same way.
   *
   * This is the unambiguous one: `peakPoolBusy === pool.max` means every
   * connection the process is allowed to hold was checked out at the same
   * moment, so the ceiling — not the database, not the network — was the
   * constraint.
   */
  peakPoolBusy: number;
  /** ISO. Process start or the last São Paulo midnight, whichever is later. */
  peakTrackedSince: string;
  /**
   * How long callers waited for a connection, as a histogram per minute over
   * the last hour, with each minute's `busy` / `waiting` high-water marks.
   * This, not `peakPoolBusy`, is what says whether anybody felt a peak: a
   * deploy burst that touches the ceiling for a few milliseconds shows here
   * as a max wait in the tens of milliseconds and `waitedOver1s: 0`.
   * See `lib/pool-wait.ts`.
   */
  poolWait: PoolWaitSnapshot;
  /**
   * The admission gate in front of WebSocket arrivals (`ws/index.ts`,
   * `lib/admission.ts`), or null in a process with no WebSocket server.
   * `peakQueued` and the wait percentiles say how much of a reconnect herd
   * queued at the socket instead of on the pool; `overflowed` above zero
   * means somebody waited the gate's whole budget and was let through anyway.
   */
  wsAuth: (AdmissionStats & { enabled: boolean }) | null;
  /**
   * Sign-ins answered from the account row while Clerk is asked behind them
   * (`auth/clerk.ts`, runtime flag `auth_profile_background_refresh`), since
   * boot, or null in a process that signs nobody in. `queued` should drain
   * within seconds of a deploy; `pausedUntil` set means Clerk is failing.
   */
  authProfile: AuthProfileStats | null;
  /**
   * Compress-once fan-out (`lib/ws-shared-deflate.ts`, runtime flag
   * `ws_shared_deflate`), cumulative since boot, or null in a process with no
   * WebSocket server. `broadcasts` and `sockets` are the frames and sockets
   * that took the shared path; `compressionsAvoided` (zlib runs `ws` would
   * have made and did not) and `bytesNotCompressed` are the processor saving;
   * `fallbacks` says, by reason, which sockets got `ws`'s own compression
   * instead. All zero with the flag off, which is the point of the flag.
   */
  wsSharedDeflate: (SharedDeflateStats & { enabled: boolean }) | null;
  /**
   * How late this process fires its own timers, over the last minute
   * (`lib/event-loop.ts`): p50, p99 and max in milliseconds, with the idle
   * floor already subtracted. THIS REPLICA ONLY, like everything in
   * `runtime`; the exporter takes the worst across replicas. The reading the
   * pool and host CPU cannot give: a synchronous stall that holds the one
   * Node thread while three cores sit idle. Null until the monitor starts
   * (a test, a CLI import) and in the first seconds after boot.
   */
  eventLoop: EventLoopLag | null;
  /**
   * The A3.1 circuit breaker over the pool (`lib/db-breaker.ts`, wired up in
   * `db.ts`). `state` is what a DB-dependent route is answering with right
   * now: `closed` normal, `open` every query fast-rejects with 503, `half-open`
   * one trial probe is running. `opened` and `rejected` are cumulative since
   * boot — a rate is for the caller to derive by polling twice, same
   * convention as `dbTx` and `voice.roster` on this same payload.
   */
  db: {
    breaker: {
      state: "closed" | "open" | "half-open";
      opened: number;
      rejected: number;
    };
    /**
     * Times code asked the pool for a connection while holding one, since boot
     * (`lib/pool-hold.ts`). Belongs at zero: at `PG_POOL_MAX` at once it
     * deadlocks the pool.
     */
    nestedCheckouts: number;
  };
}

// -------------------------------------------------------------- registration

let readSocketCount: (() => number) | null = null;
let readCompressedSocketCount: (() => number) | null = null;
let readPoolStats: (() => PoolStats) | null = null;
let readPoolCheckoutStats: (() => PoolCheckoutStats) | null = null;
let readDbBreakerStats:
  | (() => { state: "closed" | "open" | "half-open"; opened: number; rejected: number })
  | null = null;

let readWsAuthStats: (() => AdmissionStats & { enabled: boolean }) | null = null;
let readWsSharedDeflateStats:
  | (() => SharedDeflateStats & { enabled: boolean })
  | null = null;

/** Called once by `index.ts` with the shared-deflate counters and the flag. */
export function registerWsSharedDeflateStats(
  read: () => SharedDeflateStats & { enabled: boolean },
): void {
  readWsSharedDeflateStats = read;
}

/** Called once by `index.ts` with `wsAuthAdmissionStats`. */
export function registerWsAuthStats(
  read: () => AdmissionStats & { enabled: boolean },
): void {
  readWsAuthStats = read;
}

let readAuthProfileStats: (() => AuthProfileStats) | null = null;

/** Called once by `index.ts` with `authProfileStats`. */
export function registerAuthProfileStats(read: () => AuthProfileStats): void {
  readAuthProfileStats = read;
}

function safeAuthProfileStats(): AuthProfileStats | null {
  try {
    return readAuthProfileStats?.() ?? null;
  } catch {
    return null;
  }
}

/** Called once by `index.ts` with `() => wss.clients.size`. */
export function registerSocketCount(read: () => number): void {
  readSocketCount = read;
}

/**
 * Called once by `index.ts` with a count of the sockets that negotiated
 * `permessage-deflate`. Unregistered in tests and in any process that never
 * builds a WebSocket server, where it reads as 0.
 */
export function registerCompressedSocketCount(read: () => number): void {
  readCompressedSocketCount = read;
}

/** Called by `db.ts` when it creates the pool. */
export function registerPoolStats(read: () => PoolStats): void {
  readPoolStats = read;
}

/** Called by `db.ts` when it creates the pool, with `poolCheckoutStats`. */
export function registerPoolCheckoutStats(read: () => PoolCheckoutStats): void {
  readPoolCheckoutStats = read;
}

/** Called by `closePool`, so a torn-down pool is never read from. */
export function clearPoolStats(): void {
  readPoolStats = null;
  readPoolCheckoutStats = null;
}

/** Called once by `db.ts` when it creates the breaker. */
export function registerDbBreakerStats(
  read: () => { state: "closed" | "open" | "half-open"; opened: number; rejected: number },
): void {
  readDbBreakerStats = read;
}

/**
 * The raw counters, or null while there is no pool. For `services/ready.ts`,
 * which needs to tell "no pool yet" from "an empty pool"; everything else
 * wants `runtimeSnapshot`.
 */
export function currentPoolStats(): PoolStats | null {
  try {
    return readPoolStats?.() ?? null;
  } catch {
    return null;
  }
}

// --------------------------------------------------------------------- peaks
//
// Same treatment as the voice peak in ws/voice.ts, for the same reason and with
// the same honesty problem in mind: a high-water mark with no start date reads
// as "now" forever. It resets on deploy (the process restarts) and at São Paulo
// midnight, and the payload says which by carrying `peakTrackedSince`.

let peakSockets = 0;
let peakPoolWaiting = 0;
let peakPoolBusy = 0;
let peakDay = "";
let peakTrackedSince = new Date().toISOString();

const SAO_PAULO_DAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Sao_Paulo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function rollPeakDay(): void {
  const today = SAO_PAULO_DAY.format(new Date());
  if (today !== peakDay) {
    peakDay = today;
    peakSockets = 0;
    peakPoolWaiting = 0;
    peakPoolBusy = 0;
    peakTrackedSince = new Date().toISOString();
  }
}

function emptyStats(): PoolStats {
  return { max: 0, total: 0, idle: 0, waiting: 0 };
}

/**
 * Both getters, defended. Nothing in the registered implementations can throw
 * today; the guard is here because this block is decoration on an endpoint that
 * has a job, and a metrics read must never 500 over a counter.
 */
function safeStats(): PoolStats {
  try {
    return readPoolStats?.() ?? emptyStats();
  } catch {
    return emptyStats();
  }
}

function safeCheckoutStats(): PoolCheckoutStats {
  try {
    return (
      readPoolCheckoutStats?.() ?? { longestCheckoutMs: 0, checkedOutOver10s: 0 }
    );
  } catch {
    return { longestCheckoutMs: 0, checkedOutOver10s: 0 };
  }
}

function safeSocketCount(): number {
  try {
    return readSocketCount?.() ?? 0;
  } catch {
    return 0;
  }
}

function safeCompressedSocketCount(): number {
  try {
    return readCompressedSocketCount?.() ?? 0;
  } catch {
    return 0;
  }
}

function safeDbBreakerStats(): {
  state: "closed" | "open" | "half-open";
  opened: number;
  rejected: number;
} {
  try {
    return readDbBreakerStats?.() ?? { state: "closed", opened: 0, rejected: 0 };
  } catch {
    return { state: "closed", opened: 0, rejected: 0 };
  }
}

/**
 * Fold the current values into the high-water marks.
 *
 * Called from three places, all of them already-existing loops or events:
 * every WebSocket connection, every heartbeat tick, and every pool checkout.
 * The last one is the hot one — roughly 110 per person opening the app — and it
 * is four number comparisons, which is the price of seeing a queue that forms
 * and drains inside a single poll interval.
 *
 * It cannot throw (see `safeStats` / `safeSocketCount`), which matters most for
 * the checkout hook: a throw inside a pg EventEmitter listener surfaces as an
 * error on the pool rather than here, so an unguarded counter could break the
 * very thing it is counting.
 */
export function noteRuntimeSample(): void {
  rollPeakDay();
  const sockets = safeSocketCount();
  if (sockets > peakSockets) {
    peakSockets = sockets;
  }
  const stats = safeStats();
  if (stats.waiting > peakPoolWaiting) {
    peakPoolWaiting = stats.waiting;
  }
  const busy = stats.total - stats.idle;
  if (busy > peakPoolBusy) {
    peakPoolBusy = busy;
  }
  // The same two numbers again, per minute, so a peak carries the time it
  // happened and ages out of the hour (`lib/pool-wait.ts`).
  notePoolOccupancy(busy, stats.waiting);
}

/** The live block. Reads properties; never queries anything. */
export function runtimeSnapshot(): RuntimeMetrics {
  noteRuntimeSample();
  const stats = safeStats();
  return {
    sampledAt: new Date().toISOString(),
    sockets: safeSocketCount(),
    compressedSockets: safeCompressedSocketCount(),
    peakSockets,
    pool: {
      ...stats,
      ...safeCheckoutStats(),
      busy: Math.max(0, stats.total - stats.idle),
      pressure: poolPressure(stats),
    },
    peakPoolWaiting,
    peakPoolBusy,
    peakTrackedSince,
    poolWait: safePoolWait(),
    wsAuth: safeWsAuthStats(),
    authProfile: safeAuthProfileStats(),
    wsSharedDeflate: safeWsSharedDeflateStats(),
    eventLoop: eventLoopLagSnapshot(),
    db: { breaker: safeDbBreakerStats(), nestedCheckouts: nestedCheckoutCount() },
  };
}

function safeWsSharedDeflateStats():
  | (SharedDeflateStats & { enabled: boolean })
  | null {
  try {
    return readWsSharedDeflateStats?.() ?? null;
  } catch {
    return null;
  }
}

function safeWsAuthStats(): (AdmissionStats & { enabled: boolean }) | null {
  try {
    return readWsAuthStats?.() ?? null;
  } catch {
    return null;
  }
}

function safePoolWait(): PoolWaitSnapshot {
  try {
    return poolWaitSnapshot();
  } catch {
    const empty = {
      minutes: 0,
      checkouts: 0,
      p50Ms: 0,
      p95Ms: 0,
      p99Ms: 0,
      maxMs: 0,
      meanMs: 0,
      waitedOver1s: 0,
      maxBusy: 0,
      maxWaiting: 0,
    };
    return {
      feltWaitMs: 1_000,
      lastMinute: empty,
      last5Minutes: empty,
      lastHour: empty,
      perMinute: [],
    };
  }
}

/** Test hook: forget every registration and every peak. */
export function resetRuntimeMetrics(): void {
  readSocketCount = null;
  readCompressedSocketCount = null;
  readPoolStats = null;
  readPoolCheckoutStats = null;
  readDbBreakerStats = null;
  readWsAuthStats = null;
  readWsSharedDeflateStats = null;
  peakSockets = 0;
  peakPoolWaiting = 0;
  peakPoolBusy = 0;
  peakDay = "";
  peakTrackedSince = new Date().toISOString();
  resetPoolWaitForTests();
}
