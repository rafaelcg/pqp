// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://pqp.gg/app" }
import type { JamPublicChannelOffer } from "@pqp/shared";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const funnel = vi.hoisted(() => ({ calls: [] as Array<{ name: string; note: unknown }> }));
vi.mock("@/lib/jam-funnel", () => ({
  trackJamFunnel: (name: string, note: unknown) => {
    funnel.calls.push({ name, note });
  },
}));

const { JamStartSheet } = await import("./jam-start-sheet");
type StartResult = Parameters<NonNullable<Parameters<typeof JamStartSheet>[0]["onStart"]>>[0];

/**
 * The start sheet's "Aparecer no jam.pqp.gg" switch for a channel song (`docs/JAM_PUBLIC.md`, "The start
 * sheet's switch"): drawn only where the server's offer says so, on or off as the server's default and the
 * person's last choice for this server say, the same for a song with an artist as for an original, and what the draft
 * carries is exactly that.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement;
const onStart = vi.fn<(result: StartResult) => void>();

const OFFERED_ON: JamPublicChannelOffer = { offered: true, defaultOn: true, showOriginDefault: false };
const OFFERED_OFF: JamPublicChannelOffer = { offered: true, defaultOn: false, showOriginDefault: false };
const NOT_OFFERED: JamPublicChannelOffer = { offered: false, defaultOn: false, showOriginDefault: false };

async function open(props: { offer?: JamPublicChannelOffer | null; serverId?: string; viewerId?: string; standalone?: boolean } = {}) {
  await act(async () => {
    root = createRoot(host);
    root.render(
      <JamStartSheet
        open
        onClose={() => undefined}
        onStart={onStart}
        viewerName="Bob"
        publicOffer={props.offer ?? null}
        serverId={props.serverId ?? "server-1"}
        viewerId={props.viewerId ?? "me"}
        standalone={props.standalone}
      />,
    );
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const sw = () => document.querySelector<HTMLElement>("[data-jam-public-switch]");
const toggle = () => document.querySelector<HTMLButtonElement>("[data-jam-public-switch] [role=switch]")!;
const go = () => document.querySelector<HTMLButtonElement>("[data-jam-start-go]")!;
const more = () => document.querySelector<HTMLButtonElement>("[data-jam-start-more]")!;

async function typeArtist(value: string) {
  if (document.querySelector("[data-jam-start-more]")) {
    await act(async () => more().click());
  }
  const input = [...document.querySelectorAll<HTMLInputElement>("input")].find((one) => one !== document.querySelector("[data-jam-start-title]"))!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  onStart.mockReset();
  funnel.calls.length = 0;
  window.localStorage.clear();
  host = document.createElement("div");
  document.body.appendChild(host);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host.remove();
  document.body.innerHTML = "";
});

describe("the switch in the start sheet of a channel song", () => {
  it("is not drawn without an offer, or when the server says no (a private channel), and nothing is published", async () => {
    await open({ offer: null });
    expect(sw()).toBeNull();
    await act(async () => go().click());
    expect(onStart.mock.calls[0]![0].draft.publishPublic).toBeUndefined();
    await act(async () => root?.unmount());
    onStart.mockReset();
    root = null;
    await open({ offer: NOT_OFFERED });
    expect(sw()).toBeNull();
    expect(funnel.calls.find((call) => call.name === "public_switch_shown")).toBeUndefined();
    await act(async () => go().click());
    expect(onStart.mock.calls[0]![0].draft.publishPublic).toBeUndefined();
  });

  it("in a public community it starts on, says what it does in one line, and Start carries it", async () => {
    await open({ offer: OFFERED_ON });
    expect(sw()?.getAttribute("data-jam-public-switch")).toBe("on");
    expect(sw()?.textContent).toContain("Show up on jam.pqp.gg");
    expect(sw()?.textContent).toContain("Anyone can listen and send a part. You choose what goes in.");
    // The Terms' own rights line rides with the switch while it is on.
    expect(document.querySelector("[data-jam-public-rights]")?.textContent).toContain("Only post what you made");
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    await act(async () => go().click());
    expect(onStart.mock.calls[0]![0].draft.publishPublic).toBe(true);
    expect(funnel.calls.map((call) => call.name)).toEqual(["public_switch_shown", "public_switch_on"]);
    expect(funnel.calls[0]!.note).toMatchObject({ serverId: "server-1", props: { surface: "start_sheet", initial: "on" } });
  });

  it("anywhere else it is drawn but starts off, and Start publishes nothing", async () => {
    await open({ offer: OFFERED_OFF });
    expect(sw()?.getAttribute("data-jam-public-switch")).toBe("off");
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(document.querySelector("[data-jam-public-rights]")).toBeNull();
    await act(async () => go().click());
    expect(onStart.mock.calls[0]![0].draft.publishPublic).toBeUndefined();
    expect(funnel.calls.map((call) => call.name)).toEqual(["public_switch_shown"]);
    expect(funnel.calls[0]!.note).toMatchObject({ props: { initial: "off" } });
  });

  it("turning it off keeps the song private, and the choice is remembered for that server only", async () => {
    await open({ offer: OFFERED_ON });
    await act(async () => toggle().click());
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    await act(async () => go().click());
    expect(onStart.mock.calls[0]![0].draft.publishPublic).toBeUndefined();
    expect(funnel.calls.map((call) => call.name)).not.toContain("public_switch_on");
    await act(async () => root?.unmount());
    root = null;
    // Same server, next song: the person's own choice wins over the server's default.
    await open({ offer: OFFERED_ON, serverId: "server-1" });
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    await act(async () => root?.unmount());
    root = null;
    // Another server has no memory of it.
    await open({ offer: OFFERED_ON, serverId: "server-2" });
    expect(toggle().getAttribute("aria-checked")).toBe("true");
  });

  it("a person who turned it on in a private server finds it on there next time", async () => {
    await open({ offer: OFFERED_OFF, serverId: "friends" });
    await act(async () => toggle().click());
    await act(async () => root?.unmount());
    root = null;
    await open({ offer: OFFERED_OFF, serverId: "friends" });
    expect(toggle().getAttribute("aria-checked")).toBe("true");
  });

  it("a song with an artist (a cover) gets the same switch, the same default and the same publish as an original", async () => {
    await open({ offer: OFFERED_ON });
    await typeArtist("The Strokes");
    expect(sw()?.getAttribute("data-jam-public-switch")).toBe("on");
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    await act(async () => go().click());
    expect(onStart).toHaveBeenCalledTimes(1);
    const draft = onStart.mock.calls[0]![0].draft;
    expect(draft.artist).toBe("The Strokes");
    expect(draft.publishPublic).toBe(true);
    expect(funnel.calls.map((call) => call.name)).toContain("public_switch_on");
  });

  it("the Terms' own rule shows only while the switch is on, with its link", async () => {
    await open({ offer: OFFERED_OFF });
    expect(document.querySelector("[data-jam-public-rights]")).toBeNull();
    await act(async () => toggle().click());
    const rights = document.querySelector("[data-jam-public-rights]");
    expect(rights?.textContent).toContain("Only post what you made or have the right to share.");
    expect(rights?.querySelector("a")?.getAttribute("href")).toBe("/terms");
    await act(async () => toggle().click());
    expect(document.querySelector("[data-jam-public-rights]")).toBeNull();
  });

  it("the remembered choice belongs to the account: another account on the same browser starts from the default", async () => {
    await open({ offer: OFFERED_ON, viewerId: "ana" });
    await act(async () => toggle().click());
    await act(async () => root?.unmount());
    root = null;
    await open({ offer: OFFERED_ON, viewerId: "ana" });
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    await act(async () => root?.unmount());
    root = null;
    await open({ offer: OFFERED_ON, viewerId: "bia" });
    expect(toggle().getAttribute("aria-checked")).toBe("true");
  });

  it("a public jam started from nowhere has no switch, and a song with an artist starts like any other", async () => {
    await open({ offer: OFFERED_ON, standalone: true });
    expect(sw()).toBeNull();
    await typeArtist("The Strokes");
    await act(async () => go().click());
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onStart.mock.calls[0]![0].draft.artist).toBe("The Strokes");
    expect(onStart.mock.calls[0]![0].draft.publishPublic).toBeUndefined();
  });
});
