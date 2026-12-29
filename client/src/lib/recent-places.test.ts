import type { Channel, Message } from "@pqp/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyInstantSwitch, recentPlaces, rememberedTarget, resetInstantSwitch } from "./recent-places";

const rows = (count: number, extra: object = {}) =>
  Array.from({ length: count }, (_, i) => ({ id: `m${i}`, ...extra }) as unknown as Message);
const channel = (id: string) => ({ id, serverId: "s1" }) as unknown as Channel;
const config = (instantSwitch?: boolean) =>
  ({ instantSwitch }) as Parameters<typeof applyInstantSwitch>[0];

describe("recentPlaces", () => {
  beforeEach(() => {
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
    });
    vi.useFakeTimers();
    applyInstantSwitch(config(true));
  });
  afterEach(() => {
    resetInstantSwitch();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("remembers nothing unless the server said the flag is on", () => {
    applyInstantSwitch(config());
    recentPlaces.keepMessages("a", rows(3), false);
    recentPlaces.keepChannels("s1", [channel("a")]);
    expect(recentPlaces.messages("a")).toBeNull();
    expect(recentPlaces.channels("s1")).toBeNull();
  });

  it("the list the app opened on, drawn before the flag was known, counts once it is on", () => {
    resetInstantSwitch();
    recentPlaces.keepChannels("s1", [channel("a")]);
    expect(recentPlaces.channels("s1")).toBeNull();
    applyInstantSwitch(config(true));
    expect(recentPlaces.channels("s1")).toHaveLength(1);
  });

  it("turning the flag off empties it", () => {
    recentPlaces.keepMessages("a", rows(3), false);
    applyInstantSwitch(config(false));
    applyInstantSwitch(config(true));
    expect(recentPlaces.messages("a")).toBeNull();
  });

  it("keeps the newest page, and says there is more above it", () => {
    recentPlaces.keepMessages("a", rows(80), false);
    const held = recentPlaces.messages("a")!;
    expect(held.messages).toHaveLength(50);
    expect(held.messages.at(-1)!.id).toBe("m79");
    expect(held.hasMore).toBe(true);
  });

  it("leaves out what is still being sent, and forgets that a row was", () => {
    recentPlaces.keepMessages(
      "a",
      [
        ...rows(1, { nonce: "n1" }),
        { ...rows(1)[0]!, id: "p", pending: true },
        { ...rows(1)[0]!, id: "f", failed: true },
      ],
      false,
    );
    expect(recentPlaces.messages("a")!.messages).toEqual([{ id: "m0" }]);
  });

  it("forgets after ten minutes, and the oldest past thirty channels", () => {
    recentPlaces.keepMessages("a", rows(1), false);
    vi.advanceTimersByTime(10 * 60_000 + 1);
    expect(recentPlaces.messages("a")).toBeNull();
    for (let i = 0; i < 31; i += 1) {
      recentPlaces.keepMessages(`c${i}`, rows(1), false);
    }
    expect(recentPlaces.messages("c0")).toBeNull();
    expect(recentPlaces.messages("c1")).not.toBeNull();
  });

  it("knows where a server opened last time, also after a reload, and only while on", () => {
    const text = (id: string) => ({ id, serverId: "s1", type: "text" }) as unknown as Channel;
    recentPlaces.keepChannels("s1", [text("a"), text("b")]);
    resetInstantSwitch();
    expect(recentPlaces.landing("s1")).toBeNull();
    applyInstantSwitch(config(true));
    expect(recentPlaces.channels("s1")).toBeNull();
    expect(recentPlaces.landing("s1")).toBe("a");
    recentPlaces.keepChannels("s1", [text("b")]);
    expect(recentPlaces.landing("s1")).toBe("b");
    localStorage.setItem("pqp:server-landings", "[broken");
    expect(recentPlaces.landing("s1")).toBeNull();
  });

  it("a channel that left the list, or a server that is gone, takes its messages along", () => {
    recentPlaces.keepChannels("s1", [channel("a"), channel("b")]);
    recentPlaces.keepMessages("a", rows(1), false);
    recentPlaces.keepMessages("b", rows(1), false);
    recentPlaces.keepChannels("s1", [channel("b")]);
    expect(recentPlaces.messages("a")).toBeNull();
    expect(recentPlaces.messages("b")).not.toBeNull();
    recentPlaces.forgetServer("s1");
    expect(recentPlaces.messages("b")).toBeNull();
    expect(recentPlaces.channels("s1")).toBeNull();
  });
});

describe("rememberedTarget", () => {
  const list = [channel("a"), channel("b")];
  const landing = (rows: readonly Channel[]) => rows[0] ?? null;

  it("opens the channel a link names, or the landing when it names none", () => {
    expect(rememberedTarget(list, "b", landing)?.id).toBe("b");
    expect(rememberedTarget(list, null, landing)?.id).toBe("a");
  });

  it("waits for the list when nothing is remembered or the channel is not in it", () => {
    expect(rememberedTarget(null, "b", landing)).toBeNull();
    expect(rememberedTarget(list, "thread", landing)).toBeNull();
  });
});
