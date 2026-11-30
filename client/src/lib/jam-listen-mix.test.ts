import { describe, expect, it } from "vitest";
import { anySolo, changedCount, isDimmed, isHeard, laneOf, NO_LANES, onlyThis, toggleMute, toggleSolo, withMute, withSolo } from "./jam-listen-mix";

const IDS = ["drums", "guitar", "vocals"];

describe("the listener's mix", () => {
  it("starts with every lane heard and nothing changed", () => {
    for (const id of IDS) {
      expect(isHeard(id, IDS, NO_LANES)).toBe(true);
      expect(isDimmed(id, IDS, NO_LANES)).toBe(false);
    }
    expect(changedCount(IDS, NO_LANES)).toBe(0);
  });

  it("mutes one lane and leaves the others heard", () => {
    const mix = toggleMute(NO_LANES, "guitar");
    expect(laneOf(mix, "guitar").muted).toBe(true);
    expect(isHeard("guitar", IDS, mix)).toBe(false);
    expect(isDimmed("guitar", IDS, mix)).toBe(true);
    expect(isHeard("drums", IDS, mix)).toBe(true);
  });

  it("unmutes with the same press, and a lane back to idle leaves no trace", () => {
    const mix = toggleMute(toggleMute(NO_LANES, "guitar"), "guitar");
    expect(mix).toEqual({});
    expect(changedCount(IDS, mix)).toBe(0);
  });

  it("a solo pushes every other lane back", () => {
    const mix = toggleSolo(NO_LANES, "vocals");
    expect(anySolo(IDS, mix)).toBe(true);
    expect(isHeard("vocals", IDS, mix)).toBe(true);
    expect(isHeard("drums", IDS, mix)).toBe(false);
    expect(isDimmed("guitar", IDS, mix)).toBe(true);
  });

  it("two solos are two lanes heard", () => {
    const mix = toggleSolo(toggleSolo(NO_LANES, "vocals"), "drums");
    expect(IDS.filter((id) => isHeard(id, IDS, mix))).toEqual(["drums", "vocals"]);
  });

  it("a lane that is muted and soloed is silent and is not a solo, so the others come back", () => {
    const mix = withMute(withSolo(NO_LANES, "vocals", true), "vocals", true);
    expect(anySolo(IDS, mix)).toBe(false);
    expect(isHeard("vocals", IDS, mix)).toBe(false);
    expect(isHeard("drums", IDS, mix)).toBe(true);
  });

  it("is the engine's rule: muted lanes are never heard, soloed or not", () => {
    const mix = withSolo(withMute(NO_LANES, "drums", true), "guitar", true);
    expect(IDS.map((id) => isHeard(id, IDS, mix))).toEqual([false, true, false]);
  });

  it("counts the lanes that are changed", () => {
    const mix = withSolo(withMute(NO_LANES, "drums", true), "guitar", true);
    expect(changedCount(IDS, mix)).toBe(2);
  });
});

describe("only this", () => {
  it("solos the lane alone and clears any other solo, keeping mutes", () => {
    const start = withMute(withSolo(NO_LANES, "drums", true), "vocals", true);
    const mix = onlyThis(start, IDS, "guitar");
    expect(laneOf(mix, "guitar").solo).toBe(true);
    expect(laneOf(mix, "drums").solo).toBe(false);
    expect(laneOf(mix, "vocals").muted).toBe(true);
  });

  it("pressed again on the only soloed lane, brings the whole band back", () => {
    const once = onlyThis(NO_LANES, IDS, "guitar");
    const twice = onlyThis(once, IDS, "guitar");
    expect(anySolo(IDS, twice)).toBe(false);
  });
});
