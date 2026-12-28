/**
 * THE RULE: code that holds a pooled client never asks the pool for a second
 * one. When `PG_POOL_MAX` requests do it at once, every connection is held by
 * somebody waiting for another, nothing moves until
 * `connectionTimeoutMillis`, and the breaker opens. 22 simultaneous first
 * invite joins did exactly that in the December 2026 load test.
 *
 * This remembers, per async context, which checkouts are still open, so
 * `db.ts` can tell when a second one is asked for. Nothing here throws: in
 * production it counts and logs, and the test setup
 * (`test/setup/no-nested-checkout.ts`) fails on what was counted.
 *
 * WHO HOLDS IT: whoever uses it. A context is marked by its first query on the
 * client, not by `connect()`. `connect()` runs in its caller's own frame, so a
 * mark left there was inherited by everything that caller started next, and two
 * transactions side by side looked like one inside the other. A query on the
 * client can only come after the `await`, in the holder's own continuation.
 *
 * WHAT IT DOES NOT SEE: a dedicated `pg.Client`, and a second checkout asked
 * for before the first query on the client already held (every transaction here
 * opens with BEGIN at once). WHAT IT OVER-REPORTS: background work started
 * while a client is held, which is what {@link outsidePoolHold} is for.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { logEvent } from "./log.js";

export interface PoolHold {
  released: boolean;
  /** Who took it. Only kept when a test asked (`recordPoolHoldSites`). */
  site: string | undefined;
}

export interface NestedCheckout {
  /** Where the second connection was asked for. */
  stack: string;
  /** Where each connection held at that moment was taken; empty in production. */
  holders: string[];
}

/** The checkouts one async context is inside, newest first. */
interface Held {
  hold: PoolHold;
  outer: Held | undefined;
}

const context = new AsyncLocalStorage<Held | undefined>();

function openHolds(): PoolHold[] {
  const open: PoolHold[] = [];
  for (let held = context.getStore(); held; held = held.outer) {
    if (!held.hold.released) {
      open.push(held.hold);
    }
  }
  return open;
}

/** Stacks kept and lines logged; past this only the counter moves. */
const REPORT_LIMIT = 50;
let count = 0;
let seen: NestedCheckout[] = [];
let keepSites = false;
const logged = new Set<string>();

/** Is a client checked out by the code that is running right now? */
export function holdingPoolClient(): boolean {
  return openHolds().length > 0;
}

/** One per checkout. It marks nobody until {@link usePoolHold}. */
export function newPoolHold(): PoolHold {
  return { released: false, site: keepSites ? new Error("held since").stack : undefined };
}

/** Called synchronously by every query on the client: the caller holds it. */
export function usePoolHold(hold: PoolHold): void {
  if (hold.released || openHolds().includes(hold)) {
    return;
  }
  let outer = context.getStore();
  // Finished checkouts are dropped here, or a loop would grow the chain forever.
  while (outer?.hold.released) {
    outer = outer.outer;
  }
  context.enterWith({ hold, outer });
}

/**
 * For work that nobody holding the client waits on (a background refresh), and
 * for the rare deliberate case of one holder that cannot deadlock.
 */
export function outsidePoolHold<T>(fn: () => T): T {
  return context.exit(fn);
}

export function noteNestedCheckout(kind: "query" | "connect"): void {
  count += 1;
  if (seen.length >= REPORT_LIMIT) {
    return;
  }
  const stack = new Error(`nested pool ${kind}`).stack ?? kind;
  const holders = openHolds().flatMap((hold) => hold.site ?? []);
  seen.push({ stack, holders });
  // One line per call site, not one per request.
  const at = stack
    .split("\n")
    .slice(1)
    .map((line) => line.trim())
    .filter((line) => !/[/\\](db|pool-hold)\.[jt]s|node_modules|node:/.test(line))
    .slice(0, 3)
    .join(" < ");
  if (!logged.has(at)) {
    logged.add(at);
    logEvent("db.pool.nestedCheckout", { kind, at });
  }
}

/** For `GET /api/admin/metrics`. Belongs at zero. */
export function nestedCheckoutCount(): number {
  return count;
}

/** What has been seen since the last call. Test seam. */
export function takeNestedCheckouts(): NestedCheckout[] {
  const taken = seen;
  seen = [];
  return taken;
}

/** Test seam: a stack per checkout is too dear for production. */
export function recordPoolHoldSites(): void {
  keepSites = true;
}

/** Test seam: run `fn` in its own async context, as a request has on a server. */
export function ownRequest<T>(fn: () => Promise<T>): Promise<T> {
  return new Promise<void>((resolve) => setImmediate(resolve)).then(fn);
}
