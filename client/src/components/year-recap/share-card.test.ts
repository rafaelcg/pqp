import { describe, expect, it } from "vitest";
import { fitSize, placeColumns } from "./share-card";

/** A made-up face: every letter is half as wide as it is tall. */
const wide = (text: string) => (px: number) => text.length * px * 0.5;

describe("a line on the card", () => {
  it("keeps its size when it fits, shrinks when it does not, and stops at the smallest", () => {
    expect(fitSize(wide("Curta"), 168, 90, 920)).toBe(168);
    const px = fitSize(wide("Subtitulado"), 168, 90, 800);
    expect(px).toBeLessThan(168);
    expect(wide("Subtitulado")(px)).toBeLessThanOrEqual(800);
    expect(fitSize(wide("x".repeat(100)), 168, 90, 920)).toBe(90);
  });

  it("looks again when a face does not shrink evenly", () => {
    // Drawn relatively wider the smaller it gets.
    const uneven = (px: number) => 20 * (px * 0.5 + 6);
    const px = fitSize(uneven, 52, 20, 400);
    expect(uneven(px)).toBeLessThanOrEqual(400);
  });
});

describe("the numbers in a row", () => {
  const ends = (widths: number[], at: number[]) => at.map((x, index) => x + widths[index]!);

  it("shares the row out in equal gaps, up to both edges", () => {
    const widths = [270, 235, 250];
    const { scale, at } = placeColumns(() => widths, 920);
    expect(scale).toBe(1);
    expect(at[1]! - ends(widths, at)[0]!).toBeCloseTo(at[2]! - ends(widths, at)[1]!);
    expect(ends(widths, at)[2]).toBeCloseTo(920);
  });

  it("does not throw two small ones to opposite edges", () => {
    expect(placeColumns(() => [100, 100], 920).at).toEqual([0, 240]);
  });

  it("shrinks the whole row before anything touches or is cut", () => {
    const widthsAt = (scale: number) => [420, 300, 360].map((width) => width * scale);
    const { scale, at } = placeColumns(widthsAt, 920);
    const widths = widthsAt(scale);
    expect(scale).toBeLessThan(1);
    expect(at[1]! - ends(widths, at)[0]!).toBeGreaterThanOrEqual(44);
    expect(ends(widths, at)[2]).toBeLessThanOrEqual(920);
  });

  it("has room for one and for none", () => {
    expect(placeColumns(() => [200], 920).at).toEqual([0]);
    expect(placeColumns(() => [], 920).at).toEqual([]);
  });
});
