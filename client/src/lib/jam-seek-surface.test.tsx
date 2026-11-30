// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JamSeekBar, JamSeekSurface } from "./jam-seek-surface";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

/** jsdom has no layout: the surface is 200 px wide, starting at x = 100. */
function lay(element: Element) {
  (element as HTMLElement).getBoundingClientRect = () => ({ left: 100, top: 0, width: 200, height: 44, right: 300, bottom: 44, x: 100, y: 0, toJSON: () => ({}) });
}

function pointer(target: Element, type: string, init: { x: number; y?: number; kind?: "mouse" | "touch"; button?: number }) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: init.x, clientY: init.y ?? 10, button: init.button ?? 0 });
  Object.defineProperty(event, "pointerId", { value: 1 });
  Object.defineProperty(event, "pointerType", { value: init.kind ?? "mouse" });
  act(() => {
    target.dispatchEvent(event);
  });
}

function mountSurface(props: Partial<React.ComponentProps<typeof JamSeekSurface>> = {}) {
  const onSeek = vi.fn();
  const release = vi.fn();
  const hold = vi.fn(() => release);
  const onScrubbed = vi.fn();
  act(() => root.render(<JamSeekSurface onSeek={onSeek} hold={hold} onScrubbed={onScrubbed} data-test="" {...props} />));
  const surface = host.querySelector("[data-jam-seek-surface]")!;
  lay(surface);
  return { surface, onSeek, hold, release, onScrubbed };
}

describe("a mouse on a lane or the ruler", () => {
  it("seeks on the press and follows the pointer while it is down", () => {
    const { surface, onSeek } = mountSurface();
    pointer(surface, "pointerdown", { x: 150 });
    expect(onSeek).toHaveBeenLastCalledWith(0.25);
    pointer(surface, "pointermove", { x: 250 });
    expect(onSeek).toHaveBeenLastCalledWith(0.75);
    pointer(surface, "pointerup", { x: 280 });
    expect(onSeek).toHaveBeenLastCalledWith(0.9);
  });

  it("does not seek on a move with no button down", () => {
    const { surface, onSeek } = mountSurface();
    pointer(surface, "pointermove", { x: 250 });
    expect(onSeek).not.toHaveBeenCalled();
  });

  it("holds the sound for the drag and lets it go once on release", () => {
    const { surface, hold, release } = mountSurface();
    pointer(surface, "pointerdown", { x: 150 });
    expect(hold).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();
    pointer(surface, "pointermove", { x: 200 });
    pointer(surface, "pointerup", { x: 200 });
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("keeps a seek inside the bar when the pointer leaves it", () => {
    const { surface, onSeek } = mountSurface();
    pointer(surface, "pointerdown", { x: 150 });
    pointer(surface, "pointermove", { x: 900 });
    expect(onSeek).toHaveBeenLastCalledWith(1);
    pointer(surface, "pointermove", { x: -50 });
    expect(onSeek).toHaveBeenLastCalledWith(0);
  });

  it("counts a gesture once, however far it travels", () => {
    const { surface, onScrubbed } = mountSurface();
    pointer(surface, "pointerdown", { x: 150 });
    pointer(surface, "pointermove", { x: 200 });
    pointer(surface, "pointermove", { x: 250 });
    pointer(surface, "pointerup", { x: 250 });
    expect(onScrubbed).toHaveBeenCalledTimes(1);
  });

  it("ignores the right button and a surface that is disabled", () => {
    const first = mountSurface();
    pointer(first.surface, "pointerdown", { x: 150, button: 2 });
    expect(first.onSeek).not.toHaveBeenCalled();
    const off = mountSurface({ disabled: true });
    pointer(off.surface, "pointerdown", { x: 150 });
    expect(off.onSeek).not.toHaveBeenCalled();
    // a press on a surface that cannot seek (the studio while a take is made) must not pause the band either
    expect(off.hold).not.toHaveBeenCalled();
    pointer(off.surface, "pointerup", { x: 150 });
    expect(off.release).not.toHaveBeenCalled();
  });

  it("lets vertical scrolling through to the browser", () => {
    const { surface } = mountSurface();
    expect((surface as HTMLElement).style.touchAction).toBe("pan-y");
  });
});

describe("a finger", () => {
  it("seeks nothing when it lands, so a scroll that starts on a lane moves nothing", () => {
    const { surface, onSeek, hold } = mountSurface();
    pointer(surface, "pointerdown", { x: 150, kind: "touch" });
    expect(onSeek).not.toHaveBeenCalled();
    expect(hold).not.toHaveBeenCalled();
    pointer(surface, "pointercancel", { x: 150, kind: "touch" });
    expect(onSeek).not.toHaveBeenCalled();
  });

  it("is a tap when it lifts without having moved: one seek where it landed", () => {
    const { surface, onSeek, release } = mountSurface();
    pointer(surface, "pointerdown", { x: 200, kind: "touch" });
    pointer(surface, "pointerup", { x: 200, kind: "touch" });
    expect(onSeek).toHaveBeenCalledTimes(1);
    expect(onSeek).toHaveBeenLastCalledWith(0.5);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("is not a drag until it has gone sideways past the slop", () => {
    const { surface, onSeek } = mountSurface();
    pointer(surface, "pointerdown", { x: 200, kind: "touch" });
    pointer(surface, "pointermove", { x: 203, kind: "touch" });
    expect(onSeek).not.toHaveBeenCalled();
    pointer(surface, "pointermove", { x: 230, kind: "touch" });
    expect(onSeek).toHaveBeenLastCalledWith(0.65);
    pointer(surface, "pointermove", { x: 280, kind: "touch" });
    expect(onSeek).toHaveBeenLastCalledWith(0.9);
  });

  it("is a scroll, not a drag, when it goes up or down more than sideways", () => {
    const { surface, onSeek } = mountSurface();
    pointer(surface, "pointerdown", { x: 200, y: 10, kind: "touch" });
    pointer(surface, "pointermove", { x: 212, y: 60, kind: "touch" });
    expect(onSeek).not.toHaveBeenCalled();
  });

  it("lets the sound go when the browser takes the gesture over", () => {
    const { surface, release } = mountSurface();
    pointer(surface, "pointerdown", { x: 200, kind: "touch" });
    pointer(surface, "pointermove", { x: 240, kind: "touch" });
    pointer(surface, "pointercancel", { x: 240, kind: "touch" });
    expect(release).toHaveBeenCalledTimes(1);
  });
});

describe("the slim bar", () => {
  function mountBar(durationMs = 10_000) {
    let push: (ms: number) => void = () => undefined;
    const onSeek = vi.fn();
    const subscribe = (listener: (ms: number) => void) => {
      push = listener;
      listener(0);
      return () => undefined;
    };
    act(() =>
      root.render(
        <JamSeekBar
          durationMs={durationMs}
          subscribe={subscribe}
          onSeek={onSeek}
          label="Posição da música"
          valueText={(p, l) => `${p} de ${l}`}
        />,
      ),
    );
    const slider = host.querySelector<HTMLElement>("[role=slider]")!;
    lay(host.querySelector("[data-jam-seek-surface]")!);
    return { slider, onSeek, push: (ms: number) => act(() => push(ms)) };
  }

  it("is a slider with a name, a range and a spoken value", () => {
    const { slider, push } = mountBar();
    expect(slider.getAttribute("aria-label")).toBe("Posição da música");
    expect(slider.getAttribute("aria-valuemin")).toBe("0");
    expect(slider.getAttribute("aria-valuemax")).toBe("10000");
    expect(slider.tabIndex).toBe(0);
    expect(slider.getAttribute("aria-valuetext")).toBe("0 de 10");
    push(3400);
    expect(slider.getAttribute("aria-valuetext")).toBe("3 de 10");
    expect(slider.getAttribute("aria-valuenow")).toBe("3000");
    expect(slider.style.getPropertyValue("--p")).toBe("34%");
  });

  it("seeks five seconds with an arrow, from where the song is", () => {
    const { slider, onSeek, push } = mountBar();
    push(2000);
    act(() => {
      slider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    });
    expect(onSeek).toHaveBeenLastCalledWith(7000);
    act(() => {
      slider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
    });
    expect(onSeek).toHaveBeenLastCalledWith(2000);
  });

  it("goes to the ends with Home and End and ignores other keys", () => {
    const { slider, onSeek } = mountBar();
    act(() => {
      slider.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }));
    });
    expect(onSeek).toHaveBeenLastCalledWith(10_000);
    act(() => {
      slider.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }));
    });
    expect(onSeek).toHaveBeenLastCalledWith(0);
    onSeek.mockClear();
    act(() => {
      slider.dispatchEvent(new KeyboardEvent("keydown", { key: "x", bubbles: true, cancelable: true }));
    });
    expect(onSeek).not.toHaveBeenCalled();
  });

  it("seeks to the time under a tap and moves its thumb at once", () => {
    const { slider, onSeek } = mountBar();
    pointer(host.querySelector("[data-jam-seek-surface]")!, "pointerdown", { x: 250 });
    expect(onSeek).toHaveBeenLastCalledWith(7500);
    expect(slider.style.getPropertyValue("--p")).toBe("75%");
  });
});
