import { describe, expect, it, vi } from "vitest";
import { createPhoneBack } from "./phone-back";

/** A browser's history, with `back()` landing later as the real one does. */
function browser(start = "/app/server/a/1") {
  const entries = [{ state: { idx: 0, key: "k" } as unknown, url: start }];
  let at = 0;
  let pending = 0;
  let routed = start;
  const onBack = vi.fn();
  const back = createPhoneBack({
    history: {
      get state() {
        return entries[at]!.state;
      },
      pushState(state: unknown) {
        entries.splice(at + 1);
        entries.push({ state, url: entries[at]!.url });
        at += 1;
      },
      replaceState(state: unknown, _title: string, url?: string | URL | null) {
        entries[at] = { state, url: url ? String(url) : entries[at]!.url };
      },
      back() {
        pending += 1;
      },
    },
    address: () => entries[at]!.url,
    routed: () => routed,
    onBack,
  });
  return {
    back,
    onBack,
    /** The app opens a channel: it writes over the current entry. */
    route(url: string) {
      routed = url;
      entries[at] = { state: { idx: at, key: "r" }, url };
    },
    /** The traversal the browser owed, or the person pressing Back. */
    land() {
      pending = Math.max(0, pending - 1);
      at -= 1;
      back.onPop();
    },
    pending: () => pending,
    push(url: string) {
      entries.splice(at + 1);
      entries.push({ state: { idx: at + 1 }, url });
      at += 1;
    },
    url: () => entries[at]!.url,
    depth: () => at,
    length: () => entries.length,
  };
}

describe("the phone's back", () => {
  it("tells the surface, and leaves nothing behind", () => {
    const b = browser();
    b.back.set(true);
    expect(b.depth()).toBe(1);
    b.land();
    expect(b.onBack).toHaveBeenCalledTimes(1);
    b.back.set(false);
    expect(b.pending()).toBe(0);
    expect(b.depth()).toBe(0);
  });

  it("takes its own entry off when the surface closes by itself", () => {
    const b = browser();
    b.back.set(true);
    b.back.set(false);
    expect(b.pending()).toBe(1);
    b.land();
    expect(b.depth()).toBe(0);
    expect(b.onBack).not.toHaveBeenCalled();
  });

  it("never lands on the channel from before the menu", () => {
    const b = browser();
    b.back.set(true);
    b.route("/app/server/b/2");
    b.back.set(false);
    b.land();
    expect(b.url()).toBe("/app/server/b/2");

    b.back.set(true);
    b.route("/app/server/c/3");
    b.land();
    expect(b.url()).toBe("/app/server/c/3");
    expect(b.onBack).toHaveBeenCalledTimes(1);
  });

  it("keeps a route written while its own back is on the way", () => {
    const b = browser();
    b.back.set(true);
    b.back.set(false);
    b.route("/app/server/b/2");
    b.land();
    expect(b.url()).toBe("/app/server/b/2");
  });

  it("opened again before that back lands, it holds one entry", () => {
    const b = browser();
    b.back.set(true);
    b.back.set(false);
    b.back.set(true);
    expect(b.depth()).toBe(1);
    b.land();
    expect(b.depth()).toBe(1);
    expect(b.length()).toBe(2);
    b.land();
    expect(b.onBack).toHaveBeenCalledTimes(1);
  });

  it("does not take off an entry somebody else pushed on top", () => {
    const b = browser();
    b.back.set(true);
    b.push("/app/server/a/1/song/9");
    b.land();
    expect(b.onBack).not.toHaveBeenCalled();
    b.push("/app/server/a/1/song/9");
    b.back.set(false);
    expect(b.pending()).toBe(0);
    expect(b.url()).toBe("/app/server/a/1/song/9");
  });

  it("adopts the entry it held before a reload instead of adding another", () => {
    const entries = [
      { state: { idx: 0 }, url: "/a" },
      { state: { idx: 1 }, url: "/b" },
    ];
    let kept: number | null = 1;
    const pushState = vi.fn();
    const onBack = vi.fn();
    let at = 1;
    const back = createPhoneBack({
      history: {
        get state() {
          return entries[at]!.state;
        },
        pushState,
        replaceState: (_s: unknown, _t: string, url?: string | URL | null) => {
          entries[at]!.url = String(url);
        },
        back: vi.fn(),
      },
      address: () => entries[at]!.url,
      routed: () => "/b",
      onBack,
      memory: { read: () => kept, write: (next) => (kept = next) },
    });
    back.set(true);
    expect(pushState).not.toHaveBeenCalled();
    at = 0;
    back.onPop();
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(entries[0]!.url).toBe("/b");
    expect(kept).toBeNull();
  });
});
