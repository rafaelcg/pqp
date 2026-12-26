// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { useFocusKept } from "./use-focus-kept";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
const host = document.createElement("div");
document.body.append(host);

function Page({ view }: { view: string }) {
  useFocusKept(view, (next) => [`#${next}`]);
  return (
    <>
      <input id="always" />
      <button key={view} id={view} />
      <div hidden={view === "away"}>
        <button id="inside" />
      </div>
    </>
  );
}
const show = (view: string) => act(() => root!.render(<Page view={view} />));

afterEach(() => {
  act(() => root?.unmount());
});

describe("useFocusKept", () => {
  it("moves on when the button that had the focus goes away, and not on arrival", () => {
    root = createRoot(host);
    show("door");
    expect(document.activeElement).toBe(document.body);
    host.querySelector<HTMLElement>("#door")!.focus();
    show("back");
    expect(document.activeElement?.id).toBe("back");
  });

  it("counts a button that was hidden, not removed, as gone", () => {
    root = createRoot(host);
    show("door");
    host.querySelector<HTMLElement>("#inside")!.focus();
    show("away");
    expect(document.activeElement?.id).toBe("away");
  });

  it("leaves the focus with whatever still has it", () => {
    root = createRoot(host);
    show("door");
    host.querySelector<HTMLElement>("#always")!.focus();
    show("back");
    expect(document.activeElement?.id).toBe("always");
  });
});
