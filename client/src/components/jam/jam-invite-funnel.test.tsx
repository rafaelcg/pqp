// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/lib/i18n";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const funnel = vi.hoisted(() => vi.fn());
vi.mock("@/lib/jam-funnel", () => ({ trackJamFunnel: funnel }));

const { JamInviteCard } = await import("./jam-invite");

const subject = {
  id: "0b8f2c1e-4d5a-4e6f-8a7b-1c2d3e4f5a6b",
  title: "Maré baixa",
  coverUrl: null,
  artist: null,
  joinMode: "open" as const,
  wantedInstruments: [],
  instruments: ["guitar" as const],
};

let host: HTMLDivElement;
let root: Root;

function mount() {
  act(() => {
    root.render(
      <I18nProvider>
        <JamInviteCard subject={subject} surface="created" />
      </I18nProvider>,
    );
  });
}
const sent = () => funnel.mock.calls.filter(([name]) => name === "invite_sent");

beforeEach(() => {
  funnel.mockClear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("the public invite's funnel steps count a link that left, not a press", () => {
  it("shown once drawn; a copy that failed is not sent, one that worked is", async () => {
    Object.defineProperty(navigator, "share", { value: undefined, configurable: true, writable: true });
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: () => Promise.reject(new Error("denied")) },
      configurable: true,
      writable: true,
    });
    mount();
    expect(funnel).toHaveBeenCalledWith("invite_shown", { props: { surface: "public_invite" } });
    await act(async () => host.querySelector<HTMLElement>("[data-jam-invite-copy]")!.click());
    expect(sent()).toEqual([]);

    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: () => Promise.resolve() },
      configurable: true,
      writable: true,
    });
    await act(async () => host.querySelector<HTMLElement>("[data-jam-invite-copy]")!.click());
    expect(sent()).toEqual([["invite_sent", { props: { surface: "public_invite" } }]]);
  });

  it("a dismissed system sheet is not sent, a completed one is", async () => {
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true, writable: true });
    Object.defineProperty(navigator, "share", {
      value: () => Promise.reject(new DOMException("dismissed", "AbortError")),
      configurable: true,
      writable: true,
    });
    mount();
    await act(async () => host.querySelector<HTMLElement>("[data-jam-invite-share]")!.click());
    expect(sent()).toEqual([]);

    Object.defineProperty(navigator, "share", { value: () => Promise.resolve(), configurable: true, writable: true });
    await act(async () => host.querySelector<HTMLElement>("[data-jam-invite-share]")!.click());
    expect(sent()).toHaveLength(1);
  });
});
