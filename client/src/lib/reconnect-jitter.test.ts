import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BOOTSTRAP_JITTER_MAX_MS,
  BOOTSTRAP_RETRY_BASE_MS,
  BOOTSTRAP_RETRY_MAX_MS,
  DRAIN_JITTER_MAX_MS,
  DRAIN_JITTER_MIN_MS,
  CROWD_NOTE_KEY,
  CROWD_NOTE_RENEW_MS,
  CROWD_NOTE_TTL_MS,
  rememberStartSpread,
  bootstrapDelayMs,
  bootstrapRetryDelayMs,
  catchUpDelayMs,
  drainJitterMs,
  isFreshEnough,
  noteCrowdEvent,
  noteCrowdWhile,
  parseRetryAfterMs,
  uniformJitterMs,
  wasOwnNetworkLoss,
} from "./reconnect-jitter";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("uniformJitterMs", () => {
  it("stays within [min, max] across many draws", () => {
    for (let i = 0; i < 500; i++) {
      const delay = uniformJitterMs(100, 300);
      expect(delay).toBeGreaterThanOrEqual(100);
      expect(delay).toBeLessThanOrEqual(300);
    }
  });

  it("hits the floor and ceiling at the extremes of Math.random", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    expect(uniformJitterMs(100, 300)).toBe(100);
    vi.spyOn(Math, "random").mockReturnValue(1);
    expect(uniformJitterMs(100, 300)).toBe(300);
  });
});

describe("catchUpDelayMs", () => {
  beforeEach(() => {
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => kept.set(key, value),
      removeItem: (key: string) => kept.delete(key),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("nothing for this machine's own outage, the spread for everybody else's", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    expect(catchUpDelayMs(true, 300, 2_000)).toBe(0);
    expect(catchUpDelayMs(false, 300, 2_000)).toBe(1_150);
  });

  it("the operator's brake brings the spread back for all", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    rememberStartSpread(true);
    expect(catchUpDelayMs(true, 0, 2_000)).toBe(1_000);
  });
});

describe("wasOwnNetworkLoss", () => {
  it("needs a recent network event from around this outage", () => {
    expect(wasOwnNetworkLoss(null, 1_000, 2_000)).toBe(false);
    expect(wasOwnNetworkLoss(1_000, null, 2_000)).toBe(false);
    expect(wasOwnNetworkLoss(5_000, 1_000, 6_000)).toBe(true);
    expect(wasOwnNetworkLoss(5_000, 9_000, 10_000)).toBe(true);
    expect(wasOwnNetworkLoss(5_000, 21_000, 22_000)).toBe(false);
    // The network came back, but the socket only much later: the server.
    expect(wasOwnNetworkLoss(5_000, 1_000, 36_000)).toBe(false);
  });
});

describe("drainJitterMs", () => {
  it("stays within the documented drain window", () => {
    for (let i = 0; i < 500; i++) {
      const delay = drainJitterMs();
      expect(delay).toBeGreaterThanOrEqual(DRAIN_JITTER_MIN_MS);
      expect(delay).toBeLessThanOrEqual(DRAIN_JITTER_MAX_MS);
    }
  });
});

describe("isFreshEnough", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("is false for never-fetched data", () => {
    expect(isFreshEnough(null, 5_000)).toBe(false);
    expect(isFreshEnough(undefined, 5_000)).toBe(false);
  });

  it("is true just under the age limit and false at or past it", () => {
    const now = Date.now();
    expect(isFreshEnough(now - 4_999, 5_000, now)).toBe(true);
    expect(isFreshEnough(now - 5_000, 5_000, now)).toBe(false);
    expect(isFreshEnough(now - 5_001, 5_000, now)).toBe(false);
  });

  it("defaults `now` to the current clock", () => {
    const fetchedAt = Date.now();
    vi.advanceTimersByTime(1_000);
    expect(isFreshEnough(fetchedAt, 5_000)).toBe(true);
    vi.advanceTimersByTime(4_000);
    expect(isFreshEnough(fetchedAt, 5_000)).toBe(false);
  });
});

describe("bootstrapDelayMs", () => {
  const stored = new Map<string, string>();
  const session = new Map<string, string>();
  beforeEach(() => {
    stored.clear();
    session.clear();
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => session.get(key) ?? null,
      setItem: (key: string, value: string) => void session.set(key, value),
    });
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    });
    vi.spyOn(Math, "random").mockReturnValue(1);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("starts an ordinary visit at once", () => {
    expect(bootstrapDelayMs(1_000_000)).toBe(0);
  });

  it("spreads a load that follows a crowd event, for a couple of minutes", () => {
    noteCrowdEvent(1_000_000);
    expect(bootstrapDelayMs(1_000_000)).toBe(BOOTSTRAP_JITTER_MAX_MS);
    expect(bootstrapDelayMs(1_000_000 + CROWD_NOTE_TTL_MS - 1)).toBe(
      BOOTSTRAP_JITTER_MAX_MS,
    );
    expect(bootstrapDelayMs(1_000_000 + CROWD_NOTE_TTL_MS)).toBe(0);
  });

  it("still spreads after the clock steps back a little", () => {
    noteCrowdEvent(1_000_000);
    expect(bootstrapDelayMs(990_000)).toBe(BOOTSTRAP_JITTER_MAX_MS);
  });

  it("lets one quick reload through and holds the next one", () => {
    const load = (at: number) => bootstrapDelayMs(at, at);
    expect(load(1_000_000)).toBe(0);
    expect(load(1_001_000)).toBe(0);
    expect(load(1_002_000)).toBe(BOOTSTRAP_JITTER_MAX_MS);
    expect(load(1_003_000)).toBe(BOOTSTRAP_JITTER_MAX_MS);
    // Unhurried again.
    expect(load(1_020_000)).toBe(0);
    expect(load(1_021_000)).toBe(0);
  });

  it("counts a page once however often it asks", () => {
    for (let i = 0; i < 5; i++) {
      expect(bootstrapDelayMs(1_000_000 + i, 1_000_000)).toBe(0);
    }
  });

  it("spreads while the last account answer asked for it, and not after", () => {
    rememberStartSpread(true);
    expect(bootstrapDelayMs(1_000_000)).toBe(BOOTSTRAP_JITTER_MAX_MS);
    // Still there a day later: it is the operator's answer, not a crowd note.
    expect(bootstrapDelayMs(90_000_000)).toBe(BOOTSTRAP_JITTER_MAX_MS);
    rememberStartSpread(false);
    expect(bootstrapDelayMs(90_100_000)).toBe(0);
  });

  it("ignores a note it cannot read", () => {
    stored.set(CROWD_NOTE_KEY, "nonsense");
    expect(bootstrapDelayMs(1_000_000)).toBe(0);
  });

  it("starts at once when storage is unavailable", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    });
    expect(() => noteCrowdEvent()).not.toThrow();
    expect(bootstrapDelayMs()).toBe(0);
  });

  it("keeps the note fresh while a surface stays up, then stops", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const stop = noteCrowdWhile();
    vi.advanceTimersByTime(10 * CROWD_NOTE_RENEW_MS);
    expect(stored.get(CROWD_NOTE_KEY)).toBe(String(Date.now()));
    vi.advanceTimersByTime(1);
    stop();
    const last = String(Date.now());
    vi.advanceTimersByTime(10 * CROWD_NOTE_RENEW_MS);
    expect(stored.get(CROWD_NOTE_KEY)).toBe(last);
  });
});

describe("bootstrapRetryDelayMs", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("without a Retry-After is full jitter in [0, cap]", () => {
    for (let attempt = 0; attempt < 10; attempt++) {
      const cap = Math.min(
        BOOTSTRAP_RETRY_MAX_MS,
        BOOTSTRAP_RETRY_BASE_MS * 2 ** attempt,
      );
      for (let i = 0; i < 50; i++) {
        const delay = bootstrapRetryDelayMs(attempt);
        expect(delay).toBeGreaterThanOrEqual(0);
        expect(delay).toBeLessThanOrEqual(cap);
      }
    }
  });

  it("grows the cap exponentially and stops at BOOTSTRAP_RETRY_MAX_MS", () => {
    vi.spyOn(Math, "random").mockReturnValue(1); // draw the ceiling
    expect(bootstrapRetryDelayMs(0)).toBe(1_000);
    expect(bootstrapRetryDelayMs(1)).toBe(2_000);
    expect(bootstrapRetryDelayMs(2)).toBe(4_000);
    expect(bootstrapRetryDelayMs(10)).toBe(BOOTSTRAP_RETRY_MAX_MS);
    expect(bootstrapRetryDelayMs(100)).toBe(BOOTSTRAP_RETRY_MAX_MS);
  });

  it("honors a Retry-After as a floor and spreads jitter above it", () => {
    // Floor 5s (our breaker's Retry-After: 5). Every draw is >= the floor, so
    // it always backs off harder than a bare network drop (which starts at 0).
    for (let i = 0; i < 200; i++) {
      const delay = bootstrapRetryDelayMs(0, 5_000);
      expect(delay).toBeGreaterThanOrEqual(5_000);
      expect(delay).toBeLessThanOrEqual(5_000 + BOOTSTRAP_RETRY_BASE_MS);
    }
  });

  it("caps an absurd Retry-After floor at BOOTSTRAP_RETRY_MAX_MS", () => {
    vi.spyOn(Math, "random").mockReturnValue(0); // no jitter on top
    expect(bootstrapRetryDelayMs(0, 999_999_999)).toBe(BOOTSTRAP_RETRY_MAX_MS);
  });

  it("ignores a non-positive Retry-After and falls back to plain jitter", () => {
    vi.spyOn(Math, "random").mockReturnValue(1);
    expect(bootstrapRetryDelayMs(0, 0)).toBe(1_000);
    expect(bootstrapRetryDelayMs(0, -5_000)).toBe(1_000);
  });
});

describe("parseRetryAfterMs", () => {
  it("parses a bare integer number of seconds", () => {
    expect(parseRetryAfterMs("5")).toBe(5_000);
    expect(parseRetryAfterMs("0")).toBe(0);
    expect(parseRetryAfterMs("  12  ")).toBe(12_000);
  });

  it("returns null for absent, empty, or unparseable values", () => {
    expect(parseRetryAfterMs(null)).toBeNull();
    expect(parseRetryAfterMs(undefined)).toBeNull();
    expect(parseRetryAfterMs("")).toBeNull();
    expect(parseRetryAfterMs("   ")).toBeNull();
    expect(parseRetryAfterMs("soon")).toBeNull();
    // Not silently read as 5ms — a unit suffix is not a valid delta-seconds.
    expect(parseRetryAfterMs("5s")).toBeNull();
  });

  it("parses an HTTP-date into ms from now, clamping the past to 0", () => {
    const now = Date.parse("Wed, 21 Oct 2026 07:28:00 GMT");
    expect(
      parseRetryAfterMs("Wed, 21 Oct 2026 07:28:30 GMT", now),
    ).toBe(30_000);
    expect(
      parseRetryAfterMs("Wed, 21 Oct 2026 07:27:00 GMT", now),
    ).toBe(0);
  });
});
