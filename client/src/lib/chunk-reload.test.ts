import { afterEach, describe, expect, it, vi } from "vitest";
import {
  pendingReload,
  markAppLoaded,
  isChunkLoadError,
  recoverFromChunkLoadError,
  reloadedRecently,
} from "./chunk-reload";

/** A minimal in-memory stand-in for `sessionStorage`, so tests never touch jsdom's real one. */
function memoryStorage(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
  };
}

describe("isChunkLoadError", () => {
  it("matches Chromium/Vite's wording", () => {
    expect(
      isChunkLoadError(
        new Error("Failed to fetch dynamically imported module: https://pqp.gg/assets/App-abc123.js"),
      ),
    ).toBe(true);
  });

  it("matches Safari/WebKit's wording", () => {
    expect(
      isChunkLoadError(
        new Error("Error loading dynamically imported module: https://pqp.gg/assets/App-abc123.js"),
      ),
    ).toBe(true);
  });

  it("matches Firefox's wording", () => {
    expect(
      isChunkLoadError(new TypeError("Importing a module script failed")),
    ).toBe(true);
  });

  it("matches case-insensitively", () => {
    expect(
      isChunkLoadError(new Error("FAILED TO FETCH DYNAMICALLY IMPORTED MODULE")),
    ).toBe(true);
  });

  it("matches a plain string message", () => {
    expect(
      isChunkLoadError("Failed to fetch dynamically imported module"),
    ).toBe(true);
  });

  it("matches an object with a message property (Vite's preload payload)", () => {
    expect(
      isChunkLoadError({
        message: "Failed to fetch dynamically imported module",
      }),
    ).toBe(true);
  });

  it("rejects an unrelated error", () => {
    expect(isChunkLoadError(new Error("channel is not accessible"))).toBe(
      false,
    );
  });

  it("rejects nullish and shapeless values without throwing", () => {
    expect(isChunkLoadError(null)).toBe(false);
    expect(isChunkLoadError(undefined)).toBe(false);
    expect(isChunkLoadError(42)).toBe(false);
    expect(isChunkLoadError({})).toBe(false);
  });
});

describe("reloadedRecently", () => {
  it("is false with nothing recorded", () => {
    expect(reloadedRecently(1_000, memoryStorage())).toBe(false);
  });

  it("is true just inside the 30s window", () => {
    const storage = memoryStorage({ "pqp:stale-chunk-reload-at": "1000" });
    expect(reloadedRecently(1000 + 29_999, storage)).toBe(true);
  });

  it("is false once the 30s window has fully elapsed", () => {
    const storage = memoryStorage({ "pqp:stale-chunk-reload-at": "1000" });
    expect(reloadedRecently(1000 + 30_000, storage)).toBe(false);
  });

  it("is false with no storage available (private mode, disabled storage)", () => {
    expect(reloadedRecently(1_000, null)).toBe(false);
  });

  it("ignores a corrupted stored value instead of throwing", () => {
    const storage = memoryStorage({ "pqp:stale-chunk-reload-at": "not-a-number" });
    expect(reloadedRecently(1_000, storage)).toBe(false);
  });

  it("tolerates a storage that throws on read", () => {
    const storage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(reloadedRecently(1_000, storage)).toBe(false);
  });
});

describe("recoverFromChunkLoadError", () => {
  it("does nothing for an error that is not a chunk-load failure", () => {
    const reload = vi.fn();
    const onDeferred = vi.fn();
    const action = recoverFromChunkLoadError(new Error("boom"), {
      now: () => 0,
      storage: memoryStorage(),
      isInCall: () => false,
      reload,
      onDeferred,
    });
    expect(action).toBe("ignored");
    expect(reload).not.toHaveBeenCalled();
    expect(onDeferred).not.toHaveBeenCalled();
  });

  it("reloads once, guarded, when not in a call", () => {
    const reload = vi.fn();
    const storage = memoryStorage();
    const action = recoverFromChunkLoadError(
      new Error("Failed to fetch dynamically imported module"),
      { now: () => 5_000, storage, isInCall: () => false, reload },
    );
    expect(action).toBe("reloaded");
    expect(reload).toHaveBeenCalledTimes(1);
    expect(storage.getItem("pqp:stale-chunk-reload-at")).toBe("5000");
  });

  it("never reloads a second time inside the 30s window (no loop)", () => {
    const reload = vi.fn();
    const storage = memoryStorage();
    const error = new Error("Failed to fetch dynamically imported module");

    const first = recoverFromChunkLoadError(error, {
      now: () => 1_000,
      storage,
      isInCall: () => false,
      reload,
    });
    const second = recoverFromChunkLoadError(error, {
      now: () => 1_000 + 10_000,
      storage,
      isInCall: () => false,
      reload,
    });

    expect(first).toBe("reloaded");
    expect(second).toBe("ignored");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("tries again once the window has elapsed", () => {
    const reload = vi.fn();
    const storage = memoryStorage();
    const error = new Error("Failed to fetch dynamically imported module");

    recoverFromChunkLoadError(error, {
      now: () => 0,
      storage,
      isInCall: () => false,
      reload,
    });
    const third = recoverFromChunkLoadError(error, {
      now: () => 30_000,
      storage,
      isInCall: () => false,
      reload,
    });

    expect(third).toBe("reloaded");
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("defers to a toast instead of reloading while in a call", () => {
    const reload = vi.fn();
    const onDeferred = vi.fn();
    const storage = memoryStorage();
    const action = recoverFromChunkLoadError(
      new Error("Failed to fetch dynamically imported module"),
      {
        now: () => 1_000,
        storage,
        isInCall: () => true,
        reload,
        onDeferred,
      },
    );
    expect(action).toBe("deferred");
    expect(reload).not.toHaveBeenCalled();
    expect(onDeferred).toHaveBeenCalledTimes(1);
    // A deferred outcome never marks the guard: hanging up and hitting the
    // same failure again should still be free to reload right away.
    expect(storage.getItem("pqp:stale-chunk-reload-at")).toBeNull();
  });

  it("never auto-reloads when storage is unavailable (fails safe against an unguardable loop)", () => {
    // With no sessionStorage to persist the guard across the reload it
    // exists to guard, a reload here would be indistinguishable from a
    // fresh, never-reloaded failure the next time this fires - the classic
    // shape of a loop. Refusing to reload at all, rather than reloading
    // unguarded, is the safe choice.
    const reload = vi.fn();
    const action = recoverFromChunkLoadError(
      new Error("Failed to fetch dynamically imported module"),
      { now: () => 1_000, storage: null, isInCall: () => false, reload },
    );
    expect(action).toBe("ignored");
    expect(reload).not.toHaveBeenCalled();
  });

  it("never auto-reloads when the guard cannot be persisted (storage.setItem throws)", () => {
    const reload = vi.fn();
    const storage = {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    const action = recoverFromChunkLoadError(
      new Error("Failed to fetch dynamically imported module"),
      { now: () => 1_000, storage, isInCall: () => false, reload },
    );
    expect(action).toBe("ignored");
    expect(reload).not.toHaveBeenCalled();
  });

  it("still defers for an active call even when storage cannot persist the guard", () => {
    // The in-call rule is not a function of whether the guard can be
    // written - never reload out from under a call is unconditional.
    const reload = vi.fn();
    const onDeferred = vi.fn();
    const storage = {
      getItem: () => null,
      setItem: () => {
        throw new Error("blocked");
      },
    };
    const action = recoverFromChunkLoadError(
      new Error("Failed to fetch dynamically imported module"),
      { now: () => 1_000, storage, isInCall: () => true, reload, onDeferred },
    );
    expect(action).toBe("deferred");
    expect(reload).not.toHaveBeenCalled();
    expect(onDeferred).toHaveBeenCalledTimes(1);
  });
});

describe("the default reload", () => {
  const error = new TypeError("Failed to fetch dynamically imported module: /assets/App-1.js");
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  let reload: ReturnType<typeof vi.fn>;
  let wait: ReturnType<typeof vi.fn>;
  function page(pathname: string, answers: boolean) {
    reload = vi.fn();
    wait = vi.fn();
    vi.stubGlobal("window", { location: { pathname, reload }, __pqpWait: wait });
    vi.stubGlobal("fetch", vi.fn(() => (answers ? Promise.resolve(new Response()) : Promise.reject(new TypeError()))));
  }
  afterEach(() => {
    markAppLoaded(false);
    vi.unstubAllGlobals();
  });

  it("waits for the site while the app is still loading, and again when it fails again", async () => {
    page("/app/dm", false);
    const storage = memoryStorage();
    expect(recoverFromChunkLoadError(error, { storage })).toBe("reloaded");
    expect(recoverFromChunkLoadError(error, { storage })).toBe("reloaded");
    expect(wait).toHaveBeenCalledTimes(2);
    expect(pendingReload()).not.toBeNull();
    expect(recoverFromChunkLoadError(error, { storage, isInCall: () => true })).toBe("ignored");
    // The app came up while the page was asking, and a call started in it.
    const onDeferred = vi.fn();
    const ended = pendingReload();
    let inCall = false;
    recoverFromChunkLoadError(error, { storage, isInCall: () => inCall, onDeferred });
    const stop = wait.mock.lastCall![0] as () => boolean;
    expect(stop()).toBe(false);
    inCall = true;
    expect(stop()).toBe(true);
    expect(onDeferred).toHaveBeenCalledTimes(1);
    expect(await ended).toBe("deferred");
  });

  it.each([
    ["the app is up", "/app", true],
    ["another page is open", "/privacy", false],
  ])("never covers the page or leaves it for an error page when %s", async (_name, path, loaded) => {
    page(path, false);
    markAppLoaded(loaded);
    recoverFromChunkLoadError(error, { storage: memoryStorage() });
    const ended = pendingReload();
    await settle();
    expect(await ended).toBe("ignored");
    expect(wait).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    expect(pendingReload()).toBeNull();
  });

  it("counts a chunk's stylesheet only while the app is loading, and then goes on without it", async () => {
    const css = new Error("Unable to preload CSS for /assets/App-1.css");
    page("/app", false);
    expect(recoverFromChunkLoadError(css, { storage: memoryStorage() })).toBe("reloaded");
    expect(wait).toHaveBeenLastCalledWith(expect.any(Function), true);
    // Two reloads did not bring it, or nobody can say how many there were.
    const offer = (window.__pqpOffer = vi.fn());
    for (const reloads of [2, -1]) {
      window.__pqpReloads = () => reloads;
      expect(recoverFromChunkLoadError(css, { storage: memoryStorage() })).toBe("unstyled");
    }
    expect(offer).toHaveBeenCalledTimes(2);
    delete window.__pqpOffer;
    expect(wait).toHaveBeenCalledTimes(1);
    markAppLoaded();
    expect(recoverFromChunkLoadError(css, { storage: memoryStorage() })).toBe("ignored");
    // The chunk itself is another matter.
    markAppLoaded(false);
    expect(recoverFromChunkLoadError(error, { storage: memoryStorage() })).toBe("reloaded");
    expect(wait).toHaveBeenLastCalledWith(expect.any(Function), false);
  });

  it("reloads as soon as the site answers", async () => {
    page("/app", true);
    markAppLoaded();
    recoverFromChunkLoadError(error, { storage: memoryStorage() });
    await settle();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("waits for somebody who is typing, then reloads by itself", async () => {
    vi.useFakeTimers();
    try {
      page("/app", true);
      markAppLoaded();
      let typing = true;
      const options = { storage: memoryStorage(), isTyping: () => typing };
      expect(recoverFromChunkLoadError(error, options)).toBe("waiting");
      expect(recoverFromChunkLoadError(error, options)).toBe("waiting");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(reload).not.toHaveBeenCalled();
      typing = false;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits too when they started while it was asking", async () => {
    page("/app", true);
    markAppLoaded();
    let typing = false;
    const storage = memoryStorage();
    expect(recoverFromChunkLoadError(error, { storage, isTyping: () => typing })).toBe("reloaded");
    const ended = pendingReload();
    typing = true;
    expect(await ended).toBe("waiting");
    expect(reload).not.toHaveBeenCalled();
    // The app itself broke: what was typed into is gone, so there is no more waiting.
    expect(recoverFromChunkLoadError(error, { storage })).toBe("reloaded");
    await settle();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("leaves a call alone that started while it was asking", async () => {
    page("/app", true);
    markAppLoaded();
    let inCall = false;
    const onDeferred = vi.fn();
    const storage = memoryStorage();
    expect(recoverFromChunkLoadError(error, { storage, isInCall: () => inCall, onDeferred })).toBe("reloaded");
    const ended = pendingReload();
    inCall = true;
    expect(await ended).toBe("deferred");
    expect(reload).not.toHaveBeenCalled();
    expect(onDeferred).toHaveBeenCalledTimes(1);
    // Not taken, so the same failure may reload once the call is over.
    inCall = false;
    expect(recoverFromChunkLoadError(error, { storage, isInCall: () => inCall, onDeferred })).toBe("reloaded");
    await settle();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
