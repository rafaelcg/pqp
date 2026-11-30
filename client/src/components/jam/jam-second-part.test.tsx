// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://pqp.gg/app" }
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { JamClock, JamLaneMix } from "@/hooks/use-jam-playback";
import { song, track } from "@/lib/jam-test-fixtures";
import { JamStartSheet, type JamStartResult } from "./jam-start-sheet";
import { DoneOverlay } from "./jam-studio-parts";
import { JamTile, type JamTileProps } from "./jam-tile";
import { JamTrackRow, type JamTrackRowProps } from "./jam-track-row";

/**
 * 2026-11-29: a server's owner made four songs in 17 minutes, each with one part of his own. After sending
 * the first he wanted to add to it and every door he found started a NEW song. Each door that now leads
 * back into THAT song has its case here (the rules they share: `lib/jam-own-song.test.ts`).
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const realWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 120 });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

afterEach(async () => {
  if (realWidth) {
    Object.defineProperty(HTMLElement.prototype, "clientWidth", realWidth);
  }
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = "";
});

// ----------------------------------------------------------------- the start sheet

describe("the start sheet, for somebody who already has a single-part song here", () => {
  const onStart = vi.fn<(result: JamStartResult) => void>();
  const title = () => document.querySelector<HTMLInputElement>("[data-jam-start-title]")!;
  const line = () => document.querySelector<HTMLElement>("[data-jam-start-continue]");
  const goOn = () => document.querySelector<HTMLButtonElement>("[data-jam-start-continue-go]");

  async function openWith(props: Partial<React.ComponentProps<typeof JamStartSheet>>) {
    onStart.mockReset();
    await act(async () => {
      root.render(<JamStartSheet open onClose={() => undefined} onStart={onStart} viewerName="Bob" {...props} />);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  it("shows nothing extra when there is no such song", async () => {
    await openWith({});
    expect(line()).toBeNull();
    expect(document.body.textContent).toContain("Start a song");
    expect(document.body.textContent).not.toContain("Start a new song");
  });

  it("asks once, above the title, and goes straight to that song", async () => {
    const onContinue = vi.fn<(songId: string) => void>();
    await openWith({ continueSong: { id: "s1", title: "Bob's jam" }, onContinue });
    expect(line()!.textContent!.replace(/[\u2066-\u2069]/g, "")).toContain("Want to keep going on 'Bob's jam'?");
    expect(goOn()!.textContent).toBe("Record another part");
    // above the title field, so it is read before the sheet is filled in
    expect(line()!.compareDocumentPosition(title()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // and the sheet says it is for a NEW song
    expect(document.body.textContent).toContain("Start a new song");
    await act(async () => {
      goOn()!.click();
    });
    expect(onContinue).toHaveBeenCalledWith("s1");
    expect(onStart).not.toHaveBeenCalled();
  });

  it("never blocks starting a new song: the sheet under the line is whole", async () => {
    await openWith({ continueSong: { id: "s1", title: "Bob's jam" }, onContinue: vi.fn(), ownTitles: ["Bob's jam"] });
    expect(title().value).toBe("Bob's jam 2");
    await act(async () => {
      document.querySelector<HTMLButtonElement>("[data-jam-start-go]")!.click();
    });
    expect(onStart).toHaveBeenCalledTimes(1);
    expect(onStart.mock.calls[0]![0].draft.title).toBe("Bob's jam 2");
  });

  it("keeps a very long title to a short line", async () => {
    await openWith({ continueSong: { id: "s1", title: "x".repeat(200) }, onContinue: vi.fn() });
    expect(line()!.textContent!.length).toBeLessThan(140);
  });
});

// ----------------------------------------------------------------- the wall's card

describe("'record another part' on a wall card", () => {
  function renderTile(overrides: Partial<JamTileProps> = {}) {
    const props: JamTileProps = { song: song(), size: "card", index: 0, onOpen: vi.fn(), onPlay: vi.fn(), ...overrides };
    act(() =>
      root.render(
        <ul>
          <JamTile {...props} />
        </ul>,
      ),
    );
    return { props, tile: host.querySelector<HTMLElement>("[data-jam-tile]")! };
  }

  it("is not there unless the pane offers it", () => {
    expect(renderTile().tile.querySelector("[data-jam-tile-add-part]")).toBeNull();
  });

  it("is its own button: it adds a part and neither opens nor plays the song", () => {
    const onAddPart = vi.fn();
    const { props, tile } = renderTile({ onAddPart });
    const add = tile.querySelector<HTMLButtonElement>("[data-jam-tile-add-part]")!;
    expect(add.getAttribute("aria-label")).toBe("Record another part on In Bloom");
    expect(add.textContent).toContain("Record another part");
    // not nested in the card's open button or the play button
    expect(tile.querySelector("[data-jam-open]")!.contains(add)).toBe(false);
    expect(tile.querySelector("[data-jam-tile-play]")!.contains(add)).toBe(false);
    act(() => add.click());
    expect(onAddPart).toHaveBeenCalledTimes(1);
    expect(props.onOpen).not.toHaveBeenCalled();
    expect(props.onPlay).not.toHaveBeenCalled();
  });

  it("gives way in the row layout, where an open song beside the wall has its own dock", () => {
    expect(renderTile({ onAddPart: vi.fn(), compact: true }).tile.querySelector("[data-jam-tile-add-part]")).toBeNull();
  });
});

// ----------------------------------------------------------------- the done screen

describe("the screen after a part was sent", () => {
  const view = () => host.querySelector<HTMLButtonElement>("[data-jam-done-action]")!;
  const another = () => host.querySelector<HTMLButtonElement>("[data-jam-done-another]");

  function renderDone(withAnother: boolean, withCard: boolean) {
    const onAnother = vi.fn();
    const onAction = vi.fn();
    act(() =>
      root.render(
        <DoneOverlay
          title="Song created"
          body="Yours is the first recording here."
          action="See the song"
          onAction={onAction}
          another={withAnother ? { label: "Record another part", onClick: onAnother } : undefined}
        >
          {withCard ? <div data-jam-chat-invite-send="">invite card</div> : null}
        </DoneOverlay>,
      ),
    );
    return { onAnother, onAction };
  }

  it("makes 'another part' the one primary button, and 'see the song' a quiet one", () => {
    const { onAnother, onAction } = renderDone(true, false);
    expect(another()!.textContent).toBe("Record another part");
    // the green (default) button is the new one; the old one is a ghost
    expect(another()!.className).toContain("bg-accent");
    expect(view()!.className).not.toContain("bg-accent");
    act(() => another()!.click());
    expect(onAnother).toHaveBeenCalledTimes(1);
    expect(onAction).not.toHaveBeenCalled();
    act(() => view().click());
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it("puts it above the invite card, and gives it the focus", () => {
    renderDone(true, true);
    const card = host.querySelector("[data-jam-chat-invite-send]")!;
    expect(another()!.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.activeElement).toBe(another());
  });

  it("is the screen it always was when nothing offers another part", () => {
    renderDone(false, false);
    expect(another()).toBeNull();
    expect(view().className).toContain("bg-accent");
  });
});

// ----------------------------------------------------------------- 'Regravar'

const clock: JamClock = { subscribe: () => () => undefined };
const IDLE: JamLaneMix = { muted: false, solo: false, volume: 1 };
const ME = "44444444-4444-4444-8444-444444444444";

describe("'Re-record' in the menu of the viewer's own latest part", () => {
  function renderRow(overrides: Partial<JamTrackRowProps> = {}) {
    const props: JamTrackRowProps = {
      track: track({ authorId: ME }),
      timeline: { startMs: 0, endMs: 60000 },
      clock,
      lane: IDLE,
      viewerId: ME,
      index: 0,
      competing: false,
      voted: false,
      canSwitchMix: true,
      canDelete: true,
      canVote: false,
      auditioning: false,
      canAdjust: true,
      adjusting: false,
      onLane: () => undefined,
      onVote: () => undefined,
      onSwitchMix: () => undefined,
      onAdjust: () => undefined,
      onDelete: () => undefined,
      onAudition: () => undefined,
      onSeek: () => undefined,
      ...overrides,
    };
    act(() =>
      root.render(
        <TooltipProvider>
          <ul>
            <JamTrackRow {...props} />
          </ul>
        </TooltipProvider>,
      ),
    );
  }

  async function openMenu(): Promise<string[]> {
    const trigger = host.querySelector<HTMLButtonElement>("[data-jam-lane-menu]");
    expect(trigger).not.toBeNull();
    await act(async () => {
      trigger!.focus();
      trigger!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((row) => row.textContent ?? "");
  }

  it("is the first row of the menu when the pane gives the lane a retake", async () => {
    const onRetake = vi.fn();
    renderRow({ onRetake });
    const rows = await openMenu();
    expect(rows[0]).toBe("Re-record");
    expect(rows).toContain("Delete recording");
    await act(async () => {
      document.querySelector<HTMLElement>('[role="menuitem"]')!.click();
    });
    expect(onRetake).toHaveBeenCalledTimes(1);
  });

  it("is not in the menu of a lane that is not offered one", async () => {
    renderRow({});
    const rows = await openMenu();
    expect(rows).not.toContain("Re-record");
    expect(rows).toContain("Delete recording");
  });
});
