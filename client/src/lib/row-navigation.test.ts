import { describe, expect, it } from "vitest";
import { nextRowIndex } from "./row-navigation";

describe("nextRowIndex", () => {
  it("moves one row and stops at both ends", () => {
    expect(nextRowIndex("ArrowUp", 2, 4)).toBe(1);
    expect(nextRowIndex("ArrowDown", 2, 4)).toBe(3);
    expect(nextRowIndex("ArrowUp", 0, 4)).toBe(0);
    expect(nextRowIndex("ArrowDown", 3, 4)).toBe(3);
    expect(nextRowIndex("Home", 2, 4)).toBe(0);
    expect(nextRowIndex("End", 1, 4)).toBe(3);
  });

  it("passes over rows that draw nothing, in both directions", () => {
    const skip = (at: number) => at === 1 || at === 2;
    expect(nextRowIndex("ArrowUp", 3, 5, skip)).toBe(0);
    expect(nextRowIndex("ArrowDown", 0, 5, skip)).toBe(3);
  });

  it("stays put when only skipped rows are ahead", () => {
    expect(nextRowIndex("ArrowDown", 0, 3, (at) => at > 0)).toBe(0);
  });

  it("leaves other keys alone", () => {
    expect(nextRowIndex("Enter", 1, 3)).toBeNull();
  });
});
