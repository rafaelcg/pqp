// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { JamEngine } from "@/lib/jam";
import { type JamClock, useEngineClock } from "./use-jam-clock";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let clock: JamClock;
let enginePosition = 0;

const engine = {
  player: {
    state: "stopped",
    positionMs: () => enginePosition,
    subscribe: (listener: (tick: { state: string; positionMs: number; durationMs: number }) => void) => {
      listener({ state: "stopped", positionMs: enginePosition, durationMs: 0 });
      return () => undefined;
    },
  },
} as unknown as JamEngine;

function Probe() {
  clock = useEngineClock(engine).clock;
  return null;
}

beforeEach(() => {
  enginePosition = 0;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(<Probe />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("the clock showing a place the engine cannot be at yet", () => {
  it("shows a previewed place to everybody listening, at once", () => {
    const seen: number[] = [];
    clock.subscribe((positionMs) => seen.push(positionMs));
    clock.preview!(4000);
    expect(seen.at(-1)).toBe(4000);
  });

  it("tells the listeners where the engine really is when it settles, so a stale preview does not stay on the bar", () => {
    const seen: number[] = [];
    clock.subscribe((positionMs) => seen.push(positionMs));
    clock.preview!(4000);
    enginePosition = 0; // another song opened: the engine is stopped at the top
    clock.settle!();
    expect(seen.at(-1)).toBe(0);
  });

  it("settling after the engine moved to the previewed place shows that place", () => {
    const seen: number[] = [];
    clock.subscribe((positionMs) => seen.push(positionMs));
    clock.preview!(4000);
    enginePosition = 4000;
    clock.settle!();
    expect(seen.at(-1)).toBe(4000);
  });
});
