// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://pqp.gg/app" }
import { readFileSync } from "node:fs";
import path from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JamPublicationState } from "@/hooks/use-jam-publication";
import { I18nProvider } from "@/lib/i18n";
import { JAM_CHANNEL_CLOSED_REASON, wasClosedWithItsChannel } from "@/lib/jam-public-closed";
import { JamClosedNote, JamPublishBlock } from "./jam-public-notes";
import { JamPublicSheet } from "./jam-public-sheet";

/**
 * The song view's two notes for its starter, and the publish sheet's rights line:
 *  - "Publicar no jam.pqp.gg" carries the Terms' own rule beside it, linking to the Terms;
 *  - a song its channel took off the public site says why until dismissed, for a starter who was offline;
 *  - the publish sheet says the same rule.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement;

beforeEach(() => {
  window.localStorage.clear();
  host = document.createElement("div");
  document.body.appendChild(host);
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host.remove();
  document.body.innerHTML = "";
});

async function show(node: React.ReactNode) {
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider>
        <MemoryRouter>{node}</MemoryRouter>
      </I18nProvider>,
    );
  });
}

describe("the publish button's block", () => {
  it("says what it does, carries the Terms' own rule with its link, and opens the sheet", async () => {
    const onPublish = vi.fn();
    await show(<JamPublishBlock onPublish={onPublish} />);
    expect(host.textContent).toContain("Anyone can listen and send a part. You choose what goes in.");
    const rights = host.querySelector("[data-jam-public-rights]");
    expect(rights?.textContent).toContain("Only post what you made or have the right to share.");
    expect(rights?.querySelector("a")?.getAttribute("href")).toBe("/terms");
    await act(async () => host.querySelector<HTMLButtonElement>("[data-jam-public-publish]")!.click());
    expect(onPublish).toHaveBeenCalledTimes(1);
  });
});

describe("the note for a song its channel took off the public site", () => {
  it("is told by the publication the starter's view already reads, and by nothing else", () => {
    const base = { status: "unpublished" as const };
    expect(wasClosedWithItsChannel({ ...base, removedReason: JAM_CHANNEL_CLOSED_REASON })).toBe(true);
    // The starter's own unpublish has no reason; a moderator's has theirs; a removal is an operator's.
    expect(wasClosedWithItsChannel({ ...base, removedReason: null })).toBe(false);
    expect(wasClosedWithItsChannel({ ...base, removedReason: "direitos autorais" })).toBe(false);
    expect(wasClosedWithItsChannel({ status: "live", removedReason: JAM_CHANNEL_CLOSED_REASON })).toBe(false);
    expect(wasClosedWithItsChannel(null)).toBe(false);
  });

  it("stays in the song view until it is dismissed, and then stays gone for that account and song", async () => {
    await show(<JamClosedNote viewerId="ana" songId="s1" />);
    expect(host.querySelector("[data-jam-public-line=closed]")?.textContent).toContain(
      "It left jam.pqp.gg because the channel stopped being open to everyone.",
    );
    await act(async () => root?.unmount());
    root = null;
    // Back later: still there.
    await show(<JamClosedNote viewerId="ana" songId="s1" />);
    expect(host.querySelector("[data-jam-public-line=closed]")).not.toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>("[data-jam-public-closed-dismiss]")!.click());
    expect(host.querySelector("[data-jam-public-line=closed]")).toBeNull();
    await act(async () => root?.unmount());
    root = null;
    await show(<JamClosedNote viewerId="ana" songId="s1" />);
    expect(host.querySelector("[data-jam-public-line=closed]")).toBeNull();
    // Another song, or another account in the same browser, is told.
    await act(async () => root?.unmount());
    root = null;
    await show(<JamClosedNote viewerId="ana" songId="s2" />);
    expect(host.querySelector("[data-jam-public-line=closed]")).not.toBeNull();
    await act(async () => root?.unmount());
    root = null;
    await show(<JamClosedNote viewerId="bia" songId="s1" />);
    expect(host.querySelector("[data-jam-public-line=closed]")).not.toBeNull();
  });

  it("a note left mounted while the person moves to another song or account is judged afresh", async () => {
    const draw = (viewerId: string, songId: string) => (
      <I18nProvider>
        <MemoryRouter>
          <JamClosedNote viewerId={viewerId} songId={songId} />
        </MemoryRouter>
      </I18nProvider>
    );
    await act(async () => {
      root = createRoot(host);
      root.render(draw("ana", "s1"));
    });
    await act(async () => host.querySelector<HTMLButtonElement>("[data-jam-public-closed-dismiss]")!.click());
    expect(host.querySelector("[data-jam-public-line=closed]")).toBeNull();
    // The same component instance, another closed song: the note is back.
    await act(async () => root!.render(draw("ana", "s2")));
    expect(host.querySelector("[data-jam-public-line=closed]")).not.toBeNull();
    // ... and another account on the song that was dismissed.
    await act(async () => root!.render(draw("bia", "s1")));
    expect(host.querySelector("[data-jam-public-line=closed]")).not.toBeNull();
    // Back to the first pair: still dismissed.
    await act(async () => root!.render(draw("ana", "s1")));
    expect(host.querySelector("[data-jam-public-line=closed]")).toBeNull();
  });

  it("is the very reason the server writes", () => {
    const server = readFileSync(
      path.resolve(__dirname, "../../../../server/src/services/jam-public.ts"),
      "utf8",
    );
    const written = /export const CHANNEL_CLOSED_REASON = "([^"]+)"/.exec(server)?.[1];
    expect(written, "CHANNEL_CLOSED_REASON not found in the server").toBeTruthy();
    expect(written).toBe(JAM_CHANNEL_CLOSED_REASON);
  });
});

describe("the publish sheet", () => {
  it("says the Terms' own rule with its link", async () => {
    const state: JamPublicationState = {
      loading: false,
      lookupFailed: false,
      publication: null,
      busy: false,
      error: null,
      refresh: async () => ({ ok: true as const, publication: null }),
      publish: async () => true,
      setShowOrigin: async () => true,
      setAutoAccept: async () => true,
      unpublish: async () => true,
    };
    await show(
      <JamPublicSheet
        open
        onClose={() => undefined}
        songId="s1"
        viewerId="ana"
        songTitle="Fim de tarde"
        originName={null}
        state={state}
        publicUrl="http://localhost/jam/m/x"
      />,
    );
    const rights = document.querySelector("[data-jam-public-rights]");
    expect(rights?.textContent).toContain("Only post what you made or have the right to share.");
    expect(rights?.querySelector("a")?.getAttribute("href")).toBe("/terms");
  });
});
