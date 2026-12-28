// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { JamListenHint, useListenHint } from "./jam-listen-controls";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let note: () => void = () => undefined;

function Probe() {
  const hint = useListenHint();
  note = hint.note;
  return (
    <div>
      <JamListenHint visible={hint.visible} reserve={hint.reserve} text="Só pra ti ouvir." />
    </div>
  );
}

beforeEach(() => {
  localStorage.clear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const line = () => host.querySelector<HTMLElement>("[data-jam-listen-hint]")!;

describe("the line that says mute and solo are only for you", () => {
  it("holds its place before it is shown, so the first press does not move the buttons under the finger", () => {
    act(() => root.render(<Probe />));
    const before = line().className;
    expect(before).toContain("min-h-[1.125rem]");
    expect(before).not.toContain("h-0");
    act(() => note());
    expect(line().textContent).toBe("Só pra ti ouvir.");
    // the same box, only the words arrive
    expect(line().className).toContain("min-h-[1.125rem]");
    expect(line().className).not.toContain("h-0");
  });

  it("takes no room on a device that has seen it", () => {
    localStorage.setItem("pqp:jam-listen-hint", "1");
    act(() => root.render(<Probe />));
    expect(line().className).toContain("h-0");
    expect(line().className).not.toContain("min-h-");
    act(() => note());
    expect(line().textContent).toBe("");
  });

  it("shows only once per device", () => {
    act(() => root.render(<Probe />));
    act(() => note());
    expect(line().textContent).toBe("Só pra ti ouvir.");
    expect(localStorage.getItem("pqp:jam-listen-hint")).toBe("1");
  });
});
