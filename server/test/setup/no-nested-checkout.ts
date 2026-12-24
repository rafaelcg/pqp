/**
 * Fails the test during which code asked the pool for a connection while
 * already holding one (`src/lib/pool-hold.ts`). Checked after the fact rather
 * than thrown at the call, so a best-effort `catch` cannot swallow it.
 */
import { afterAll, afterEach, expect } from "vitest";
import { recordPoolHoldSites, takeNestedCheckouts } from "../../src/lib/pool-hold.js";

recordPoolHoldSites();

/** The first frame that is neither the pool wrapper nor a library. */
function takenByTest(site: string): boolean {
  const caller = site
    .split("\n")
    .slice(1)
    .find((line) => !/[/\\](db|pool-hold)\.ts|node_modules|node:/.test(line));
  return !!caller && /\.test\.ts|[/\\]test[/\\]/.test(caller);
}

function check(): void {
  // A test that takes a lock itself and then calls product code is not a
  // request holding two connections: only a client product code took counts.
  const found = takeNestedCheckouts()
    .filter((entry) => !entry.holders.every(takenByTest))
    .map((entry) => `${entry.stack}\n${entry.holders.join("\n")}`);
  expect(found, "a second pool connection was requested while one was held").toEqual([]);
}

afterEach(check);
afterAll(check);
