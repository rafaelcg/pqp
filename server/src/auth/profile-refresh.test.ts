import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createProfileRefresher, type RefreshResult } from "./profile-refresh.js";

/** The queue behind `auth_profile_background_refresh`, on a fake clock. */

const starts: { id: string; at: number }[] = [];
let answers = new Map<string, RefreshResult | "throw" | "hang">();
let running = 0;
let peakRunning = 0;
const TAKES_MS = 150;

async function refresh(id: string): Promise<RefreshResult> {
  starts.push({ id, at: Date.now() });
  running += 1;
  peakRunning = Math.max(peakRunning, running);
  await new Promise((done) => setTimeout(done, TAKES_MS));
  running -= 1;
  const answer = answers.get(id) ?? { ok: true };
  if (answer === "throw") {
    throw new Error("boom");
  }
  return answer as RefreshResult;
}

beforeEach(() => {
  vi.useFakeTimers();
  starts.length = 0;
  answers = new Map();
  running = 0;
  peakRunning = 0;
});
afterEach(() => vi.useRealTimers());

const ids = (n: number) => Array.from({ length: n }, (_, i) => `u${i}`);

describe("the profile refresh queue", () => {
  it("asks once per person, a few at a time, spread out", async () => {
    const refresher = createProfileRefresher({ refresh });
    for (let round = 0; round < 5; round++) {
      ids(400).forEach((id) => refresher.request(id));
    }
    await vi.advanceTimersByTimeAsync(1_000);
    expect(starts.length).toBeLessThanOrEqual(26);
    expect(peakRunning).toBeLessThanOrEqual(4);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(starts.length).toBe(400);
    expect(new Set(starts.map((s) => s.id)).size).toBe(400);
    expect(peakRunning).toBeLessThanOrEqual(4);
    expect(refresher.stats()).toMatchObject({ queued: 0, running: 0, succeeded: 400 });
  });

  it("does not wait to ask about one person", () => {
    createProfileRefresher({ refresh }).request("one");
    expect(starts.length).toBe(1);
  });

  it("slows to a trickle while Clerk fails, and picks everybody up after", async () => {
    const refresher = createProfileRefresher({ refresh, maxAttempts: 50 });
    ids(400).forEach((id) => answers.set(id, { ok: false }));
    ids(400).forEach((id) => refresher.request(id));
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(starts.length).toBeLessThan(20);
    answers = new Map();
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(refresher.stats()).toMatchObject({ queued: 0, succeeded: 400 });
  });

  it("waits as long as Clerk asks", async () => {
    const refresher = createProfileRefresher({ refresh, concurrency: 1 });
    answers.set("u0", { ok: false, retryAfterMs: 30_000 });
    ids(2).forEach((id) => refresher.request(id));
    await vi.advanceTimersByTimeAsync(29_000);
    expect(starts.length).toBe(1);
    await vi.advanceTimersByTimeAsync(2_000);
    // The next person first, then the one Clerk turned away.
    expect(starts.map((s) => s.id)).toEqual(["u0", "u1", "u0"]);
  });

  it("gives up on one person after a few tries, and survives a throw", async () => {
    const refresher = createProfileRefresher({ refresh, maxAttempts: 3 });
    answers.set("u0", "throw");
    refresher.request("u0");
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(starts.length).toBe(3);
    expect(refresher.stats()).toMatchObject({ queued: 0, running: 0, failed: 3, dropped: 1 });
  });

  it("is bounded, and forgets on request", async () => {
    const refresher = createProfileRefresher({ refresh, maxQueued: 10 });
    ids(100).forEach((id) => refresher.request(id));
    expect(refresher.stats().queued).toBe(10);
    expect(refresher.stats().dropped).toBeGreaterThan(0);
    ids(100).forEach((id) => refresher.forget(id));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(starts.length).toBe(1);
  });
});
