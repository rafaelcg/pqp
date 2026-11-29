import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The funnel's row is best-effort telemetry: a caller that already did its real work (a signup,
 * a notice, a part) must not be held open by a pool that stalls instead of failing.
 */
const db = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("../db.js", () => ({ getPool: () => ({ query: db.query }) }));
vi.mock("../lib/jam-public-config.js", () => ({ jamFunnelEnabled: () => true }));
vi.mock("../lib/log.js", () => ({ logEvent: vi.fn() }));

const { noteJamFunnel, JAM_FUNNEL_WRITE_WAIT_MS } = await import("./jam-funnel.js");

afterEach(() => {
  vi.useRealTimers();
  db.query.mockReset();
});

describe("noteJamFunnel against a database that stalls", () => {
  it("lets the caller go after a short wait, and never throws", async () => {
    vi.useFakeTimers();
    db.query.mockReturnValue(new Promise(() => {}));
    let done = false;
    const call = noteJamFunnel({ userId: null, serverId: null, name: "channel_created" }).then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(JAM_FUNNEL_WRITE_WAIT_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    await call;
    expect(done).toBe(true);
  });

  it("a write that fails is swallowed", async () => {
    db.query.mockRejectedValue(new Error("pool down"));
    await expect(noteJamFunnel({ userId: null, serverId: null, name: "part_sent" })).resolves.toBeUndefined();
  });

  it("a write that is quick does not wait for the timer", async () => {
    db.query.mockResolvedValue({ rows: [] });
    const started = Date.now();
    await noteJamFunnel({ userId: null, serverId: null, name: "part_sent" });
    expect(Date.now() - started).toBeLessThan(JAM_FUNNEL_WRITE_WAIT_MS);
  });
});
