import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchPinnedMessages } from "@/lib/api";
import {
  pinSignatureOf,
  pinnedCountDropped,
  pinnedCountOf,
  readPinnedMessages,
  resetPinnedCountsForTests,
  setPinnedCount,
} from "./use-pinned-count";

vi.mock("@/lib/api", () => ({ fetchPinnedMessages: vi.fn() }));

type Pins = Awaited<ReturnType<typeof fetchPinnedMessages>>;

/** Each read's answer, in the test's own order. */
function deferredReads(): ((count: number) => void)[] {
  const answers: ((count: number) => void)[] = [];
  vi.mocked(fetchPinnedMessages).mockImplementation(
    () =>
      new Promise<Pins>((resolve) => {
        answers.push((count) =>
          resolve({ messages: Array.from({ length: count }, () => ({})) } as unknown as Pins),
        );
      }),
  );
  return answers;
}

describe("pinSignatureOf", () => {
  it("changes when a pin lands, again when the server confirms it, and on an unpin", () => {
    const none = pinSignatureOf([{ id: "a" }, { id: "b", pinnedAt: null }]);
    const optimistic = pinSignatureOf([{ id: "a", pinnedAt: "t", pinnedBy: null }, { id: "b" }]);
    const confirmed = pinSignatureOf([{ id: "a", pinnedAt: "t", pinnedBy: { id: "u" } }, { id: "b" }]);
    expect(none).toBe("");
    expect(optimistic).not.toBe(none);
    expect(confirmed).not.toBe(optimistic);
    expect(pinSignatureOf([{ id: "a", pinnedAt: null }, { id: "b" }])).toBe(none);
  });
});

describe("the shared pinned count", () => {
  afterEach(resetPinnedCountsForTests);

  it("is unknown until somebody reads the list, per channel", () => {
    expect(pinnedCountOf("c1")).toBeNull();
    expect(pinnedCountOf(null)).toBeNull();
    setPinnedCount("c1", 3);
    expect(pinnedCountOf("c1")).toBe(3);
    expect(pinnedCountOf("c2")).toBeNull();
  });

  // The panel unpins a message older than the loaded window: the header's
  // own fetch never runs again for it, so the panel says so here.
  it("drops by one for an unpin made from the panel", () => {
    setPinnedCount("c1", 3);
    pinnedCountDropped("c1");
    expect(pinnedCountOf("c1")).toBe(2);
  });

  it("does not invent a count, or go below zero", () => {
    pinnedCountDropped("c1");
    expect(pinnedCountOf("c1")).toBeNull();
    setPinnedCount("c1", 0);
    pinnedCountDropped("c1");
    expect(pinnedCountOf("c1")).toBe(0);
  });

  it("a read asked before an unpin cannot bring the pin back", async () => {
    setPinnedCount("c1", 3);
    const answers = deferredReads();
    const read = readPinnedMessages("c1");
    pinnedCountDropped("c1");
    answers[0]!(3);
    await read;
    expect(pinnedCountOf("c1")).toBe(2);
  });

  it("only the latest of two reads is published, whichever lands last", async () => {
    const answers = deferredReads();
    const older = readPinnedMessages("c1");
    const newer = readPinnedMessages("c1");
    answers[1]!(2);
    await newer;
    answers[0]!(3);
    await older;
    expect(pinnedCountOf("c1")).toBe(2);
  });

  it("a read in one channel does not retire another's", async () => {
    const answers = deferredReads();
    const first = readPinnedMessages("c1");
    const second = readPinnedMessages("c2");
    answers[1]!(1);
    answers[0]!(4);
    await Promise.all([first, second]);
    expect(pinnedCountOf("c1")).toBe(4);
    expect(pinnedCountOf("c2")).toBe(1);
  });
});
