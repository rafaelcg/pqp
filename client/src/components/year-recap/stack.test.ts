import { describe, expect, it } from "vitest";
import { activeLayer, moveTo, type Layer } from "./stack";

const start: Layer[] = [{ index: 0, x: 0, from: null }];
const go = (...to: number[]) => to.reduce<Layer[]>((layers, index) => moveTo(layers, index), start);
const places = (layers: Layer[]) => layers.map(({ index, x }) => [index, x]);

describe("the slides on screen during a change", () => {
  it("brings the next one in over the last", () => {
    expect(places(go(1))).toEqual([[0, -0.24], [1, 0]]);
    expect(go(1)[1]!.from).toBe(1);
  });

  it("keeps every slide drawn when people tap faster than a change", () => {
    expect(places(go(1, 2, 3))).toEqual([[0, -0.24], [1, -0.24], [2, -0.24], [3, 0]]);
  });

  it("turns a change around: what was coming in leaves the way it came, in the same layer", () => {
    expect(places(go(1, 0))).toEqual([[0, 0], [1, 1]]);
    expect(places(go(1, 0, 1))).toEqual([[0, -0.24], [1, 0]]);
  });

  it("goes back past a slide that is still on screen", () => {
    const layers = moveTo(moveTo([{ index: 5, x: 0, from: null }], 4), 3);
    expect(places(layers)).toEqual([[5, 0.24], [4, 0.24], [3, 0]]);
    expect(layers[2]!.from).toBe(-1);
  });

  it("always has exactly one slide on screen, and does nothing for the one that is", () => {
    for (const layers of [go(1), go(1, 0), go(1, 2, 1, 0), go(7, 0, 1)]) {
      expect(layers.filter((layer) => layer.x === 0)).toHaveLength(1);
    }
    const layers = go(1);
    expect(moveTo(layers, 1)).toBe(layers);
    expect(activeLayer(layers).index).toBe(1);
  });
});
