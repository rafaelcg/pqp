import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fetchShareConfig = vi.fn();
vi.mock("./api", () => ({ fetchShareConfig: () => fetchShareConfig() }));

const { watchShellWindowHidden } = await import("./shell-window-hidden");
const { requestConfigRefresh } = await import("./config-refresh");

/** Listeners by type and phase, so the capture choice is part of the test. */
function target() {
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const key = (type: string, capture?: boolean) => `${type}:${capture === true}`;
  return {
    listeners,
    addEventListener(type: string, fn: (event: unknown) => void, capture?: boolean) {
      const set = listeners.get(key(type, capture)) ?? new Set();
      listeners.set(key(type, capture), set.add(fn));
    },
    removeEventListener(type: string, fn: (event: unknown) => void, capture?: boolean) {
      listeners.get(key(type, capture))?.delete(fn);
    },
    fire(type: string, event: unknown = { isTrusted: true }, capture = false) {
      for (const fn of listeners.get(key(type, capture)) ?? []) {
        fn(event);
      }
    },
    count: () => [...listeners.values()].reduce((n, set) => n + set.size, 0),
  };
}

let win: ReturnType<typeof target> & { pqpDesktop?: unknown };
let doc: ReturnType<typeof target> & { visibilityState: string };
let push: (hidden: boolean) => void;
let unsubscribed: number;
let changes: boolean[];
let initial: Promise<boolean>;
let stop: () => void;

function shell() {
  return {
    getWindowHidden: () => initial,
    onWindowHiddenChange: (cb: (hidden: boolean) => void) => {
      push = cb;
      return () => {
        unsubscribed += 1;
      };
    },
  };
}

async function watch() {
  stop = watchShellWindowHidden((hidden) => changes.push(hidden));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  win = target();
  doc = Object.assign(target(), { visibilityState: "visible" });
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  win.pqpDesktop = shell();
  unsubscribed = 0;
  changes = [];
  initial = Promise.resolve(false);
  fetchShareConfig.mockReset();
  fetchShareConfig.mockResolvedValue({ desktopHiddenVideoPause: true });
});

afterEach(() => {
  stop?.();
  vi.unstubAllGlobals();
});

describe("watchShellWindowHidden", () => {
  it("does nothing in a browser or an older shell", async () => {
    win.pqpDesktop = { isElectron: true };
    await watch();
    expect(fetchShareConfig).not.toHaveBeenCalled();
    expect(win.count() + doc.count()).toBe(0);
  });

  it("follows the shell", async () => {
    await watch();
    push(true);
    push(false);
    expect(changes).toEqual([true, false]);
  });

  it.each([
    ["the flag is off", () => Promise.resolve({ desktopHiddenVideoPause: false })],
    ["the API predates the flag", () => Promise.resolve({})],
    ["the config cannot be read", () => Promise.reject(new Error("down"))],
  ])("never says hidden while %s", async (_name, answer) => {
    fetchShareConfig.mockImplementation(answer);
    await watch();
    push(true);
    expect(changes).toEqual([]);
  });

  it("resumes when the flag is switched off mid-call", async () => {
    await watch();
    push(true);
    fetchShareConfig.mockResolvedValue({ desktopHiddenVideoPause: false });
    requestConfigRefresh({ force: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(changes).toEqual([true, false]);
  });

  it("asks on load, so a reload while hidden knows", async () => {
    initial = Promise.resolve(true);
    await watch();
    expect(changes).toEqual([true]);
  });

  it("drops an on-load answer that a newer push overtook", async () => {
    let answer: (hidden: boolean) => void = () => {};
    initial = new Promise((resolve) => (answer = resolve));
    await watch();
    push(false);
    answer(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(changes).toEqual([]);
  });

  it.each([
    ["window focus", () => win.fire("focus")],
    ["a click", () => win.fire("pointerdown", { isTrusted: true }, true)],
    ["the pointer moving", () => win.fire("pointermove", { isTrusted: true }, true)],
    ["a key", () => win.fire("keydown", { isTrusted: true }, true)],
    ["full screen", () => doc.fire("fullscreenchange")],
    ["the document becoming visible", () => doc.fire("visibilitychange")],
  ])("resumes on %s, and pauses again on the next report", async (_name, sign) => {
    await watch();
    push(true);
    sign();
    expect(changes).toEqual([true, false]);
    push(true);
    expect(changes).toEqual([true, false, true]);
  });

  it("ignores a script's own events", async () => {
    await watch();
    push(true);
    win.fire("keydown", { isTrusted: false }, true);
    expect(changes).toEqual([true]);
  });

  it("lets go of everything", async () => {
    await watch();
    stop();
    expect(unsubscribed).toBe(1);
    expect(win.count() + doc.count()).toBe(0);
  });
});
