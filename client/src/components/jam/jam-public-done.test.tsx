// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://pqp.gg/app" }
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PublicPublishState } from "@/hooks/use-jam-studio";
import { JamPublicDone } from "./jam-public-done";

/**
 * What the done screen says about the public site after a song's first part (`jam-public-done.tsx`):
 * the link and a copy button when it is up, the review line, and the reason when it was refused.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SONG = "11111111-2222-4333-8444-555555555555";
let root: Root | null = null;
let host: HTMLElement;
const onRetry = vi.fn();

async function show(publish: PublicPublishState) {
  await act(async () => {
    root = createRoot(host);
    root.render(<JamPublicDone songId={SONG} publish={publish} onRetry={onRetry} />);
  });
}

beforeEach(() => {
  onRetry.mockReset();
  host = document.createElement("div");
  document.body.appendChild(host);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host.remove();
});

describe("the public line on the done screen", () => {
  it("says nothing before the switch was ever on", async () => {
    await show({ state: "idle" });
    expect(host.textContent).toBe("");
  });

  it("a song that is up says so with its public link, and the link is copied by the button", async () => {
    const written: string[] = [];
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text: string) => void written.push(text) }, configurable: true });
    await show({ state: "live" });
    expect(host.textContent).toContain("It's on jam.pqp.gg:");
    const link = host.querySelector<HTMLAnchorElement>("[data-jam-public-done-link]")!;
    expect(link.href).toContain(`https://jam.pqp.gg/m/${SONG}`);
    await act(async () => host.querySelector<HTMLButtonElement>("[data-jam-public-copy]")!.click());
    expect(written).toHaveLength(1);
    expect(written[0]).toContain(`https://jam.pqp.gg/m/${SONG}`);
    expect(host.textContent).toContain("Link copied");
  });

  it("a new account's first jam says it waits, and gives no link a stranger could not open", async () => {
    await show({ state: "review" });
    expect(host.querySelector("[data-jam-public-done-link]")).toBeNull();
    expect(host.textContent).toContain("once the team has looked at it");
  });

  it("a refusal no retry will change is told why and offered no retry", async () => {
    await show({ state: "failed", kind: "privateChannel" });
    expect(host.textContent).toContain("not open to everybody");
    expect(host.querySelector("[data-jam-public-retry]")).toBeNull();
  });

  it("a failure that may pass keeps the song on the server and offers to try again", async () => {
    await show({ state: "failed", kind: "network" });
    expect(host.textContent).toContain("The song stayed on the server");
    await act(async () => host.querySelector<HTMLButtonElement>("[data-jam-public-retry]")!.click());
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
