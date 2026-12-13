import { describe, expect, it, vi } from "vitest";
import {
  createMicRecoveryBudget,
  watchMicHealth,
  type WatchableMicContext,
  type WatchableMicTrack,
} from "./mic-health";

function target() {
  const listeners = new Map<string, Set<() => void>>();
  const on = (type: string, fn: () => void) => {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type)!.add(fn);
  };
  const off = (type: string, fn: () => void) => listeners.get(type)?.delete(fn);
  const fire = (type: string) => {
    for (const fn of [...(listeners.get(type) ?? [])]) fn();
  };
  const track: WatchableMicTrack & { readyState: string; muted: boolean } = {
    readyState: "live",
    muted: false,
    addEventListener: on,
    removeEventListener: off,
  };
  let resumeResult: "run" | "reject" | "hang" = "run";
  const context: WatchableMicContext = {
    state: "running",
    addEventListener: on,
    removeEventListener: off,
    resume: () => {
      if (resumeResult === "run") {
        context.state = "running";
        return Promise.resolve();
      }
      if (resumeResult === "reject") return Promise.reject(new Error("refused"));
      return new Promise<void>(() => {});
    },
  };
  return {
    track,
    context,
    fire,
    listenerCount: () => [...listeners.values()].reduce((n, s) => n + s.size, 0),
    setResume: (next: typeof resumeResult) => {
      resumeResult = next;
    },
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("watchMicHealth", () => {
  it("reports a capture that ended on its own, once", () => {
    const t = target();
    const onFault = vi.fn();
    watchMicHealth({ tracks: [t.track], context: t.context }, onFault);
    t.fire("ended");
    t.fire("ended");
    expect(onFault).toHaveBeenCalledTimes(1);
    expect(onFault).toHaveBeenCalledWith("capture-ended");
    // And it stopped listening.
    expect(t.listenerCount()).toBe(0);
  });

  it("reports a capture that was already dead when the watch began", async () => {
    const t = target();
    t.track.readyState = "ended";
    const onFault = vi.fn();
    watchMicHealth({ tracks: [t.track], context: t.context }, onFault);
    await flush();
    expect(onFault).toHaveBeenCalledWith("capture-ended");
  });

  describe("a capture that is muted but never ends", () => {
    function timers() {
      const pending: Array<{ id: number; fn: () => void; ms: number }> = [];
      let next = 1;
      return {
        pending,
        options: {
          setTimer: (fn: () => void, ms: number) => {
            const id = next++;
            pending.push({ id, fn, ms });
            return id;
          },
          clearTimer: (id: unknown) => {
            const at = pending.findIndex((entry) => entry.id === id);
            if (at >= 0) pending.splice(at, 1);
          },
          isPageHidden: () => false,
        },
      };
    }

    it("reports it once it stays muted past the grace", () => {
      const t = target();
      const clock = timers();
      const onFault = vi.fn();
      watchMicHealth({ tracks: [t.track], context: t.context }, onFault, {
        ...clock.options,
        muteGraceMs: 5000,
      });
      t.track.muted = true;
      t.fire("mute");
      expect(onFault).not.toHaveBeenCalled();
      expect(clock.pending).toHaveLength(1);
      expect(clock.pending[0]!.ms).toBe(5000);
      clock.pending[0]!.fn();
      expect(onFault).toHaveBeenCalledTimes(1);
      expect(onFault).toHaveBeenCalledWith("capture-muted");
      expect(t.listenerCount()).toBe(0);
    });

    it("says nothing for a blip that unmutes inside the grace", () => {
      const t = target();
      const clock = timers();
      const onFault = vi.fn();
      watchMicHealth({ tracks: [t.track], context: t.context }, onFault, clock.options);
      t.track.muted = true;
      t.fire("mute");
      t.track.muted = false;
      t.fire("unmute");
      expect(clock.pending).toHaveLength(0);
      expect(onFault).not.toHaveBeenCalled();
    });

    it("does not stack timers for repeated mute events", () => {
      const t = target();
      const clock = timers();
      watchMicHealth({ tracks: [t.track], context: t.context }, vi.fn(), clock.options);
      t.track.muted = true;
      t.fire("mute");
      t.fire("mute");
      expect(clock.pending).toHaveLength(1);
    });

    it("does not give up on a hidden page, and checks again", () => {
      const t = target();
      const clock = timers();
      let hidden = true;
      const onFault = vi.fn();
      watchMicHealth({ tracks: [t.track], context: t.context }, onFault, {
        ...clock.options,
        isPageHidden: () => hidden,
      });
      t.track.muted = true;
      t.fire("mute");
      clock.pending.shift()!.fn();
      expect(onFault).not.toHaveBeenCalled();
      expect(clock.pending).toHaveLength(1);
      hidden = false;
      clock.pending.shift()!.fn();
      clock.pending.shift()!.fn();
      expect(onFault).toHaveBeenCalledWith("capture-muted");
    });

    it("gives unmute a fresh grace in the first moment after the page becomes visible", () => {
      const t = target();
      const clock = timers();
      let hidden = true;
      const onFault = vi.fn();
      watchMicHealth({ tracks: [t.track], context: t.context }, onFault, {
        ...clock.options,
        isPageHidden: () => hidden,
      });
      t.track.muted = true;
      t.fire("mute");
      clock.pending.shift()!.fn();
      // The tab came back and the next check lands before WebKit's `unmute`.
      hidden = false;
      clock.pending.shift()!.fn();
      expect(onFault).not.toHaveBeenCalled();
      expect(clock.pending).toHaveLength(1);
      // Still muted a whole grace later: now it counts.
      clock.pending.shift()!.fn();
      expect(onFault).toHaveBeenCalledWith("capture-muted");
    });

    it("does not watch mute at all when told not to, but still watches ended", () => {
      const t = target();
      t.track.muted = true;
      const clock = timers();
      const onFault = vi.fn();
      watchMicHealth({ tracks: [t.track], context: t.context }, onFault, {
        ...clock.options,
        watchMute: false,
      });
      t.fire("mute");
      expect(clock.pending).toHaveLength(0);
      t.fire("ended");
      expect(onFault).toHaveBeenCalledWith("capture-ended");
    });

    it("reports a capture that was already muted when the watch began", () => {
      const t = target();
      t.track.muted = true;
      const clock = timers();
      const onFault = vi.fn();
      watchMicHealth({ tracks: [t.track], context: t.context }, onFault, clock.options);
      expect(clock.pending).toHaveLength(1);
      clock.pending[0]!.fn();
      expect(onFault).toHaveBeenCalledWith("capture-muted");
    });

    it("drops the timer and the listeners on dispose", () => {
      const t = target();
      const clock = timers();
      const onFault = vi.fn();
      const dispose = watchMicHealth(
        { tracks: [t.track], context: t.context },
        onFault,
        clock.options,
      );
      t.track.muted = true;
      t.fire("mute");
      dispose();
      expect(clock.pending).toHaveLength(0);
      expect(t.listenerCount()).toBe(0);
      expect(onFault).not.toHaveBeenCalled();
    });
  });

  it("resumes a suspended context and says nothing when it runs again", async () => {
    const t = target();
    const onFault = vi.fn();
    watchMicHealth({ tracks: [t.track], context: t.context }, onFault);
    t.context.state = "suspended";
    t.fire("statechange");
    await flush();
    expect(t.context.state).toBe("running");
    expect(onFault).not.toHaveBeenCalled();
  });

  it("reports a context whose resume is refused", async () => {
    const t = target();
    t.setResume("reject");
    const onFault = vi.fn();
    watchMicHealth({ tracks: [t.track], context: t.context }, onFault);
    t.context.state = "suspended";
    t.fire("statechange");
    await flush();
    expect(onFault).toHaveBeenCalledWith("context-stalled");
  });

  it("reports a context whose resume never settles, after the timeout", () => {
    const t = target();
    t.setResume("hang");
    const onFault = vi.fn();
    let timer: (() => void) | null = null;
    watchMicHealth({ tracks: [t.track], context: t.context }, onFault, {
      setTimer: (fn) => {
        timer = fn;
        return 1;
      },
      clearTimer: () => {},
    });
    t.context.state = "suspended";
    t.fire("statechange");
    expect(onFault).not.toHaveBeenCalled();
    timer!();
    expect(onFault).toHaveBeenCalledWith("context-stalled");
  });

  it("ignores our own teardown and an engine interruption", async () => {
    const t = target();
    const onFault = vi.fn();
    watchMicHealth({ tracks: [t.track], context: t.context }, onFault);
    t.context.state = "interrupted";
    t.fire("statechange");
    t.context.state = "closed";
    t.fire("statechange");
    await flush();
    expect(onFault).not.toHaveBeenCalled();
  });

  it("does nothing after dispose", () => {
    const t = target();
    const onFault = vi.fn();
    const dispose = watchMicHealth({ tracks: [t.track], context: t.context }, onFault);
    dispose();
    dispose();
    t.fire("ended");
    expect(onFault).not.toHaveBeenCalled();
    expect(t.listenerCount()).toBe(0);
  });

  it("tolerates tracks and contexts that cannot be listened to", () => {
    expect(() =>
      watchMicHealth({ tracks: [{}], context: { state: "running" } }, vi.fn())(),
    ).not.toThrow();
  });
});

describe("createMicRecoveryBudget", () => {
  it("allows a few reopens per window, then refuses until the window moves on", () => {
    const budget = createMicRecoveryBudget(3, 1_000);
    expect(budget.take(0)).toBe(true);
    expect(budget.take(10)).toBe(true);
    expect(budget.take(20)).toBe(true);
    expect(budget.take(30)).toBe(false);
    expect(budget.take(1_001)).toBe(true);
  });
});
