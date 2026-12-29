// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GifPickerPanel } from "./gif-picker";

/**
 * The pickers fetch their code on the first open. What is pinned: the
 * placeholder while it is on the way, the panel once it is here, and that a
 * chunk a deploy deleted costs the picker and not the app around it.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let fail = false;
vi.mock("./gif-picker-panel", () => ({
  get GifPickerPanel() {
    if (fail) {
      throw new Error("Failed to fetch dynamically imported module: /assets/gif.js");
    }
    return ({ initialQuery }: { initialQuery?: string }) => <p data-panel>{initialQuery}</p>;
  },
}));

let root: Root;
let host: HTMLElement;
beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});
const draw = () =>
  root.render(
    <>
      <span data-app>app</span>
      <GifPickerPanel onSelect={() => {}} onClose={() => {}} initialQuery="gato" />
    </>,
  );
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));

describe("a picker's first open", () => {
  it("a chunk that is gone costs the picker and nothing around it, and the next open works", async () => {
    fail = true;
    act(draw);
    await settle();
    expect(host.querySelector("[data-app]")).not.toBeNull();
    expect(host.querySelector("[data-contained-chunk-error]")).not.toBeNull();
    fail = false;
    act(() => root.render(null));
    act(draw);
    expect(host.querySelector(".animate-pulse")).not.toBeNull();
    await settle();
    expect(host.querySelector("[data-panel]")?.textContent).toBe("gato");
  });

  it("once its code is here, the next one is drawn in the same step as the click", () => {
    act(draw);
    expect(host.querySelector(".animate-pulse")).toBeNull();
    expect(host.querySelector("[data-panel]")).not.toBeNull();
  });
});
