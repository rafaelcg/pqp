import { beforeEach, describe, expect, it, vi } from "vitest";
import { createOpeningRead } from "./opening-read";

let on: string | null = null;
const held = new Set<string>();
const move = vi.fn(async (channelId: string): Promise<string | null> => `before ${channelId}`);
const make = () =>
  createOpeningRead({ isOpen: (id) => on === id, isHeld: (id) => held.has(id), move });

describe("opening a channel counts as reading it", () => {
  beforeEach(() => {
    on = null;
    held.clear();
    move.mockClear();
  });

  it("only once its messages are on screen, and once", () => {
    const read = make();
    on = "a";
    read.opened("a");
    expect(read.owes("a")).toBe(true);
    expect(move).not.toHaveBeenCalled();
    read.shown("a");
    read.shown("a");
    expect(move).toHaveBeenCalledTimes(1);
    expect(read.owes("a")).toBe(false);
  });

  it("never for a reader who left before they came", async () => {
    const read = make();
    on = "a";
    read.opened("a");
    on = "b";
    // Gone, although the next channel has not been opened yet.
    read.shown("a");
    expect(await read.stoppedAt("a", {})).toBeNull();
    read.opened("b");
    read.shown("a");
    expect(move).not.toHaveBeenCalled();
    read.shown("b");
    expect(move.mock.calls).toEqual([["b"]]);
  });

  it("after a first load that failed, when a later one shows them", () => {
    const read = make();
    on = "a";
    read.opened("a");
    expect(read.owes("a")).toBe(true);
    read.shown("a");
    expect(move).toHaveBeenCalledTimes(1);
  });

  it("never while the channel is marked unread by hand", () => {
    const read = make();
    on = "a";
    held.add("a");
    read.opened("a");
    read.shown("a");
    held.clear();
    read.opened("a");
    held.add("a"); // marked while it loaded
    read.shown("a");
    expect(move).not.toHaveBeenCalled();
  });

  it("knows where the reader stopped from the page, or from the move for an older API", async () => {
    const read = make();
    on = "a";
    read.opened("a");
    expect(await read.stoppedAt("a", { lastReadAt: "t" })).toBe("t");
    expect(await read.stoppedAt("a", { lastReadAt: null })).toBeNull();
    expect(move).not.toHaveBeenCalled();
    expect(await read.stoppedAt("a", {})).toBe("before a");
    read.shown("a");
    expect(move).toHaveBeenCalledTimes(1);
  });
});
