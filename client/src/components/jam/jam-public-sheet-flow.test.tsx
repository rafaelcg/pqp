// @vitest-environment jsdom
import type { JamPublication } from "@pqp/shared";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JamPublicationState } from "@/hooks/use-jam-publication";
import { I18nProvider } from "@/lib/i18n";
import { JamPublicSheet } from "./jam-public-sheet";

/**
 * The publish sheet's two flows: "Stop being public" ends the sheet (it must not turn into the publish sheet under
 * the person's hands), and what a publish shows of the server starts as the server says (a friend group's name is
 * not printed on the open web unless the starter turns it on).
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const SONG = "11111111-1111-4111-8111-111111111111";

const live: JamPublication = {
  songId: SONG,
  status: "live",
  listed: true,
  publishedAt: new Date().toISOString(),
  hasOrigin: false,
  showOrigin: true,
  plays: 0,
  likes: 0,
  removedReason: null,
  cover: "none",
  parts: [],
  pendingTakes: 0,
  autoAcceptOutside: false,
};

function stateOf(publication: JamPublication | null, over: Partial<JamPublicationState> = {}): JamPublicationState {
  return {
    loading: false,
    lookupFailed: false,
    publication,
    busy: false,
    error: null,
    refresh: async () => ({ ok: true as const, publication }),
    publish: async () => true,
    setShowOrigin: async () => true,
    setAutoAccept: async () => true,
    unpublish: async () => true,
    ...over,
  };
}

function show(state: JamPublicationState, props: { onClose?: () => void; originName?: string | null; showOriginDefault?: boolean } = {}) {
  act(() => {
    root.render(
      <I18nProvider>
        <MemoryRouter>
        <JamPublicSheet
          open
          onClose={props.onClose ?? (() => undefined)}
          songId={SONG}
          viewerId={null}
          songTitle="In Bloom"
          originName={props.originName ?? null}
          state={state}
          publicUrl="http://localhost/jam/m/x"
          showOriginDefault={props.showOriginDefault}
        />
        </MemoryRouter>
      </I18nProvider>,
    );
  });
}

/** The LAST button with this text: the confirm dialog sits on top of the sheet and shares its label. */
const buttonWith = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].filter((one) => one.textContent?.trim() === text).at(-1);

describe("stopping being public", () => {
  it("closes the sheet when it worked, instead of reopening the publish sheet", async () => {
    const onClose = vi.fn();
    const unpublish = vi.fn(async () => true);
    show(stateOf(live, { unpublish }), { onClose });
    act(() => document.querySelector<HTMLButtonElement>("[data-jam-public-off]")!.click());
    await act(async () => buttonWith("Stop being public")!.click());
    expect(unpublish).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("stays open, with its error, when it failed", async () => {
    const onClose = vi.fn();
    show(stateOf(live, { unpublish: async () => false, error: "network" }), { onClose });
    act(() => document.querySelector<HTMLButtonElement>("[data-jam-public-off]")!.click());
    await act(async () => buttonWith("Stop being public")!.click());
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("what a publish shows of the server", () => {
  const originSwitch = () => document.querySelector<HTMLElement>("[role=switch]");

  it("starts off for a friend group and on for a public community, as the server says", () => {
    show(stateOf(null), { originName: "Banda", showOriginDefault: false });
    expect(originSwitch()?.getAttribute("aria-checked")).toBe("false");
    act(() => root.unmount());
    root = createRoot(host);
    show(stateOf(null), { originName: "QG", showOriginDefault: true });
    expect(originSwitch()?.getAttribute("aria-checked")).toBe("true");
  });

  it("follows what a song taken down already stores, over the default", () => {
    show(stateOf({ ...live, status: "unpublished", hasOrigin: true, showOrigin: false }), { originName: "QG", showOriginDefault: true });
    expect(originSwitch()?.getAttribute("aria-checked")).toBe("false");
  });
});
