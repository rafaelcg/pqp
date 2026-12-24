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
 * WHAT IT DOES NOT SEE: a dedicated `pg.Client`, and a checkout made after an
 * `await` inside a helper that hands the client back to its caller. WHAT IT
 * OVER-REPORTS: work started in parallel with a transaction by the same caller,
 * background work started while a client is held, and whatever a caller does
 * after a `void f()` whose `f` checked out before its first `await`. The last
 * two are what {@link outsidePoolHold} is for.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { logEvent } from "./log.js";

export interface PoolHold {
  granted: boolean;
  released: boolean;
  parent: PoolHold | undefined;
  /** Who took it. Only kept when a test asked (`recordPoolHoldSites`). */
  site: string | undefined;
}

export interface NestedCheckout {
  /** Where the second connection was asked for. */
  stack: string;
  /** Where each connection held at that moment was taken; empty in production. */
  holders: string[];
}

const holds = new AsyncLocalStorage<PoolHold>();

/** Stacks kept and lines logged; past this only the counter moves. */
const REPORT_LIMIT = 50;
let count = 0;
let seen: NestedCheckout[] = [];
let keepSites = false;
const logged = new Set<string>();

/** Is a client checked out by the code that is running right now? */
export function holdingPoolClient(): boolean {
  for (let hold = holds.getStore(); hold; hold = hold.parent) {
    if (hold.granted && !hold.released) {
      return true;
    }
  }
  return false;
}

/** Called synchronously by `connect()`, so the caller's own context gets it. */
export function beginPoolHold(): PoolHold {
  let parent = holds.getStore();
  // Finished checkouts are dropped here, or a loop would grow the chain forever.
  while (parent?.released) {
    parent = parent.parent;
  }
  const site = keepSites ? new Error("held since").stack : undefined;
  const hold: PoolHold = { granted: false, released: false, parent, site };
  holds.enterWith(hold);
  return hold;
}

/**
 * For work that nobody holding the client waits on (a background refresh), and
 * for the rare deliberate case of one holder that cannot deadlock.
 *
 * It works both ways: a checkout `fn` makes before its first `await` does not
 * stay behind in the caller. That is why this is `run` with a finished hold and
 * not `exit`, which does nothing when no hold is stored.
 */
export function outsidePoolHold<T>(fn: () => T): T {
  return holds.run({ granted: false, released: true, parent: undefined, site: undefined }, fn);
}

export function noteNestedCheckout(kind: "query" | "connect"): void {
  count += 1;
  if (seen.length >= REPORT_LIMIT) {
    return;
  }
  const stack = new Error(`nested pool ${kind}`).stack ?? kind;
  const holders: string[] = [];
  for (let hold = holds.getStore(); hold; hold = hold.parent) {
    if (hold.granted && !hold.released && hold.site) {
      holders.push(hold.site);
    }
  }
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

/**
 * Test seam: run `fn` in its own async context, as two requests have on a
 * server. Calls fired side by side from one test otherwise look like one caller
 * holding all of their connections.
 */
export function ownRequest<T>(fn: () => Promise<T>): Promise<T> {
  return new Promise<void>((resolve) => setImmediate(resolve)).then(fn);
}
