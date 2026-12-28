/**
 * THE ONE PLACE A TEST WAITS FOR WORK NOBODY AWAITED.
 *
 * A hangup, a kick or a ban answers first and goes on working: the roster and
 * the live stream read the channel's audience, the given-up seat and the lost
 * stream access are written down. The next test's `TRUNCATE ... CASCADE` takes
 * its tables one by one, a five-table read still running takes them in another
 * order, and Postgres kills one of the two (`deadlock detected`).
 *
 * So after every test this waits until every pool the process opened is idle
 * and no coalesced send is waiting for its timer. It watches the pools rather
 * than a list of writers, so a new detached write is covered the day it is
 * added. A quiet test pays two turns of the event loop.
 */
import { afterEach } from "vitest";
import pg from "pg";
import { pendingDelayedWork } from "../../src/lib/delayed-work.js";

// Taken now: a suite may fake these later.
const { setImmediate, setTimeout, clearTimeout } = globalThis;
const now = performance.now.bind(performance);

/** A connection a test holds on purpose, or a timer it froze, is not waited out. */
const GIVE_UP_MS = 2_000;

const pools = new Set<pg.Pool>();
const connect = pg.Pool.prototype.connect as (...args: unknown[]) => unknown;
(pg.Pool.prototype as unknown as { connect: unknown }).connect = function (
  this: pg.Pool,
  ...args: unknown[]
) {
  pools.add(this);
  return connect.apply(this, args);
};

function databaseBusy(): boolean {
  for (const pool of pools) {
    if (pool.ended) {
      pools.delete(pool);
    } else if (pool.waitingCount > 0 || pool.totalCount > pool.idleCount) {
      return true;
    }
  }
  return false;
}

export async function settleDetachedWork(): Promise<void> {
  const giveUpAt = now() + GIVE_UP_MS;
  const delayed = pendingDelayedWork();
  // Twice in a row: what one query's answer sets off starts a turn later.
  for (let quiet = 0; quiet < 2; ) {
    const left = giveUpAt - now();
    if (left <= 0) {
      delayed.clear();
      return;
    }
    if (delayed.size > 0) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.all(delayed),
        new Promise((resolve) => {
          timer = setTimeout(resolve, left);
        }),
      ]);
      clearTimeout(timer);
      quiet = 0;
      continue;
    }
    if (databaseBusy()) {
      await new Promise((resolve) => setTimeout(resolve, 1));
      quiet = 0;
      continue;
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
    quiet += 1;
  }
}

// Registered before any file's own hooks, so it runs after them.
afterEach(settleDetachedWork);
