import { describe, expect, it, vi } from "vitest";
import { clampMs, fractionAt, fractionOfSong, holdForScrub, msAtFraction, SEEK_KEY_STEP_MS, seekKeyTarget, wholeSeconds } from "./jam-seek";

describe("where a pointer lands on a bar", () => {
  it("is the fraction of the box, kept inside 0..1", () => {
    expect(fractionAt(150, 100, 200)).toBe(0.25);
    expect(fractionAt(50, 100, 200)).toBe(0);
    expect(fractionAt(900, 100, 200)).toBe(1);
  });

  it("is 0 for a box with no width and for a pointer that is not a number", () => {
    expect(fractionAt(10, 0, 0)).toBe(0);
    expect(fractionAt(Number.NaN, 0, 100)).toBe(0);
  });

  it("maps a fraction to a song time and back", () => {
    expect(msAtFraction(0.5, 10_000)).toBe(5000);
    expect(msAtFraction(2, 10_000)).toBe(10_000);
    expect(msAtFraction(-1, 10_000)).toBe(0);
    expect(fractionOfSong(2500, 10_000)).toBe(0.25);
    expect(fractionOfSong(2500, 0)).toBe(0);
    expect(fractionOfSong(99_999, 10_000)).toBe(1);
  });

  it("keeps a time inside the song", () => {
    expect(clampMs(-5, 10_000)).toBe(0);
    expect(clampMs(12_000, 10_000)).toBe(10_000);
    expect(clampMs(Number.NaN, 10_000)).toBe(0);
  });
});

describe("what a key does on the position slider", () => {
  it("moves five seconds an arrow, forward on right and up, back on left and down", () => {
    expect(SEEK_KEY_STEP_MS).toBe(5000);
    expect(seekKeyTarget("ArrowRight", 10_000, 60_000)).toBe(15_000);
    expect(seekKeyTarget("ArrowUp", 10_000, 60_000)).toBe(15_000);
    expect(seekKeyTarget("ArrowLeft", 10_000, 60_000)).toBe(5000);
    expect(seekKeyTarget("ArrowDown", 10_000, 60_000)).toBe(5000);
  });

  it("stops at both ends instead of running past them", () => {
    expect(seekKeyTarget("ArrowLeft", 2000, 60_000)).toBe(0);
    expect(seekKeyTarget("ArrowRight", 58_000, 60_000)).toBe(60_000);
  });

  it("has Home, End and the page keys, a seventh of the song a page", () => {
    expect(seekKeyTarget("Home", 30_000, 70_000)).toBe(0);
    expect(seekKeyTarget("End", 30_000, 70_000)).toBe(70_000);
    expect(seekKeyTarget("PageUp", 30_000, 70_000)).toBe(40_000);
    expect(seekKeyTarget("PageDown", 30_000, 70_000)).toBe(20_000);
  });

  it("leaves every other key alone", () => {
    expect(seekKeyTarget("a", 0, 1000)).toBeNull();
    expect(seekKeyTarget("Tab", 0, 1000)).toBeNull();
    expect(seekKeyTarget(" ", 0, 1000)).toBeNull();
  });

  it("says whole seconds for a screen reader", () => {
    expect(wholeSeconds(2999)).toBe(2);
    expect(wholeSeconds(-5)).toBe(0);
  });
});

/** A player that behaves like the real one: `play()` with no position restarts from 0 when it is parked at the end. */
function realistic(position: number, duration = 10_000) {
  const player = {
    state: "playing",
    durationMs: duration,
    positionMs: () => position,
    pause: vi.fn(() => {
      player.state = "paused";
    }),
    play: vi.fn(() => Promise.resolve()),
  };
  return player;
}

describe("letting go of a drag at the end of the song", () => {
  it("stays at the end, paused, instead of playing the song again from 0:00", () => {
    const player = realistic(10_000);
    const release = holdForScrub(player);
    release();
    expect(player.play).not.toHaveBeenCalled();
    expect(player.state).toBe("paused");
  });

  it("is the same a millisecond short of the end, where the player would start over", () => {
    const player = realistic(9_999);
    holdForScrub(player)();
    expect(player.play).not.toHaveBeenCalled();
  });

  it("still plays on from anywhere before the end (a tap at 98 percent is fine)", () => {
    const player = realistic(9_800);
    holdForScrub(player)();
    expect(player.play).toHaveBeenCalledTimes(1);
  });

  it("does nothing different for a song that was paused", () => {
    const player = realistic(10_000);
    player.state = "paused";
    holdForScrub(player)();
    expect(player.play).not.toHaveBeenCalled();
    expect(player.pause).not.toHaveBeenCalled();
  });
});

describe("holding the sound while somebody drags", () => {
  it("pauses a song that is playing and plays it on when let go", () => {
    const player = { state: "playing", durationMs: 10_000, positionMs: () => 3000, pause: vi.fn(), play: vi.fn(() => Promise.resolve()) };
    const release = holdForScrub(player);
    expect(player.pause).toHaveBeenCalledTimes(1);
    expect(player.play).not.toHaveBeenCalled();
    release();
    expect(player.play).toHaveBeenCalledTimes(1);
  });

  it("leaves a song that was paused paused", () => {
    const player = { state: "paused", durationMs: 10_000, positionMs: () => 3000, pause: vi.fn(), play: vi.fn(() => Promise.resolve()) };
    const release = holdForScrub(player);
    release();
    expect(player.pause).not.toHaveBeenCalled();
    expect(player.play).not.toHaveBeenCalled();
  });

  it("lets go once, however many times it is asked", () => {
    const player = { state: "playing", durationMs: 10_000, positionMs: () => 3000, pause: vi.fn(), play: vi.fn(() => Promise.resolve()) };
    const release = holdForScrub(player);
    release();
    release();
    expect(player.play).toHaveBeenCalledTimes(1);
  });

  it("does not throw when playing again is refused", async () => {
    const player = { state: "playing", durationMs: 10_000, positionMs: () => 3000, pause: vi.fn(), play: vi.fn(() => Promise.reject(new Error("no"))) };
    expect(() => holdForScrub(player)()).not.toThrow();
    await Promise.resolve();
  });
});
