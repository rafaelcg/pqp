import { describe, expect, it, vi } from "vitest";
import { openingCursor } from "./opening-cursor";

const settled = () => new Promise((done) => setTimeout(done, 0));

describe("where the reader had stopped", () => {
  it("is the answer to moving the marker when both leave together", async () => {
    expect(await openingCursor(async () => "from the move", null)).toBe("from the move");
  });

  it("comes with a page that brought it, without waiting for the move", async () => {
    const move = vi.fn(() => new Promise<string | null>(() => {}));
    expect(await openingCursor(move, Promise.resolve({ lastReadAt: "with the page" }))).toBe(
      "with the page",
    );
    expect(move).toHaveBeenCalledTimes(1);
    // Never read before: a real answer, not a missing one.
    expect(await openingCursor(move, Promise.resolve({ lastReadAt: null }))).toBeNull();
  });

  it("never moves the marker while the page may still read it", async () => {
    const move = vi.fn(async () => null);
    let land!: (page: { lastReadAt: string }) => void;
    const cursor = openingCursor(move, new Promise((resolve) => (land = resolve)));
    await settled();
    expect(move).not.toHaveBeenCalled();
    land({ lastReadAt: "before" });
    expect(await cursor).toBe("before");
    expect(move).toHaveBeenCalledTimes(1);
  });

  it("falls back to the move for an older API and for a failed page", async () => {
    const move = async () => "from the move";
    expect(await openingCursor(move, Promise.resolve({}))).toBe("from the move");
    expect(await openingCursor(move, Promise.reject(new Error("down")))).toBe("from the move");
  });
});
