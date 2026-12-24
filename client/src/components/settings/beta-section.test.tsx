// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/preferences", () => ({
  queuePreferenceSync: vi.fn(),
  isPreferencePending: vi.fn(() => false),
  preferenceWrittenSince: vi.fn(() => false),
}));

import { BetaSection } from "./beta-section";
import { getLook } from "@/lib/appearance";
import { chooseLook } from "@/lib/choose-look";
import { resetRedesignForTests, setRedesignFlag } from "@/lib/redesign";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  localStorage.clear();
  resetRedesignForTests();
  chooseLook("signal");
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() => root.render(<BetaSection />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  chooseLook("signal");
  resetRedesignForTests();
});

const click = () =>
  act(() => host.querySelector<HTMLButtonElement>('[role="switch"]')!.click());

describe("the Beta switch says what it does", () => {
  it("turns on pqp (new) while the flag is off", () => {
    expect(host.textContent).toContain("Turns on pqp (new)");
    click();
    expect(getLook()).toBe("pqp");
  });

  it("is a layout switch while the flag is on, and keeps the colors", () => {
    act(() => setRedesignFlag(true));
    expect(host.textContent).toContain("New layout");
    expect(host.textContent).not.toContain("pqp (new)");
    click();
    click();
    expect(getLook()).toBe("signal");
  });

  it("warns on pqp (new) that off brings the earlier colors back", () => {
    act(() => setRedesignFlag(true));
    act(() => chooseLook("pqp"));
    expect(host.textContent).toContain("the colors you had before");
    click();
    expect(getLook()).toBe("signal");
  });
});
