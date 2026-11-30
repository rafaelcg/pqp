// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://pqp.gg/app" }
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { translateMessage, type MessageKey, type MessageVars } from "@/lib/i18n";
import { defaultJamTitle, JamStartSheet, uniqueJamTitle, type JamStartResult } from "./jam-start-sheet";

/**
 * Starting a song asks for nothing. The title arrives filled in and selected, the song is
 * open to anybody, and the artist and who-may-join sit behind "Change" (`jam-start-sheet.tsx`).
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement;
const onStart = vi.fn<(result: JamStartResult) => void>();

async function open(viewerName: string | null = "Bob") {
  await act(async () => {
    root = createRoot(host);
    root.render(<JamStartSheet open onClose={() => undefined} onStart={onStart} viewerName={viewerName} />);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const title = () => document.querySelector<HTMLInputElement>("[data-jam-start-title]")!;
const go = () => document.querySelector<HTMLButtonElement>("[data-jam-start-go]")!;
const more = () => document.querySelector<HTMLButtonElement>("[data-jam-start-more]");

beforeEach(() => {
  onStart.mockReset();
  host = document.createElement("div");
  document.body.appendChild(host);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host.remove();
  document.body.innerHTML = "";
});

describe("the start sheet", () => {
  it("opens with a title already in the field, and nothing else to fill in", async () => {
    await open();
    expect(title().value).toBe("Bob's jam");
    expect(document.querySelector("[data-jam-start-summary]")?.textContent).toContain("It stays open");
    // The artist and "who may join" are folded away.
    expect(document.body.textContent).not.toContain("Who can join");
    expect(document.querySelectorAll("input")).toHaveLength(1);
  });

  it("one press goes to the studio: an original, open to anybody, as a guitar", async () => {
    await open();
    await act(async () => {
      go().click();
    });
    expect(onStart).toHaveBeenCalledTimes(1);
    const result = onStart.mock.calls[0]![0];
    expect(result.draft.title).toBe("Bob's jam");
    expect(result.draft.artist).toBeNull();
    expect(result.draft.joinMode).toBe("open");
    expect(result.draft.wantedInstruments).toEqual([]);
    expect(result.instrument).toBe("guitar");
  });

  it("the name is selected, so typing replaces it", async () => {
    await open();
    expect(title().selectionStart).toBe(0);
    expect(title().selectionEnd).toBe(title().value.length);
  });

  it("Change unfolds the artist and who may join", async () => {
    await open();
    await act(async () => {
      more()!.click();
    });
    expect(document.body.textContent).toContain("Who can join");
    expect(document.querySelectorAll("input").length).toBeGreaterThan(1);
    expect(more()).toBeNull();
  });

  it("a cleared title is still refused, in words, before the studio", async () => {
    await open();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(title(), "");
      title().dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      go().click();
    });
    expect(onStart).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')).not.toBeNull();
  });
});

describe("the default title", () => {
  const t = (key: MessageKey, vars?: MessageVars) => translateMessage(key, vars);

  it("carries the person's name", () => {
    expect(defaultJamTitle("Camila", t)).toBe("Camila's jam");
  });

  it("falls back to a plain name with no name, or one that draws nothing", () => {
    expect(defaultJamTitle(null, t)).toBe("New song");
    expect(defaultJamTitle("   ", t)).toBe("New song");
    expect(defaultJamTitle("​​", t)).toBe("New song");
  });

  it("keeps a very long name inside the title limit", () => {
    expect(defaultJamTitle("x".repeat(200), t).length).toBeLessThanOrEqual(100);
  });
});

describe("a default title that is not a copy of the person's own songs", () => {
  it("is left alone when nothing of theirs has that title", () => {
    expect(uniqueJamTitle("Bob's jam", [])).toBe("Bob's jam");
    expect(uniqueJamTitle("Bob's jam", ["Wonderwall", "Bob's jam 2"])).toBe("Bob's jam");
  });

  it("gets ' 2', then ' 3', as the same title is taken (three songs in nine minutes were indistinguishable)", () => {
    expect(uniqueJamTitle("Bob's jam", ["Bob's jam"])).toBe("Bob's jam 2");
    expect(uniqueJamTitle("Bob's jam", ["Bob's jam", "Bob's jam 2"])).toBe("Bob's jam 3");
    expect(uniqueJamTitle("Bob's jam", ["Bob's jam 2", "Bob's jam", "Bob's jam 3"])).toBe("Bob's jam 4");
  });

  it("reads titles the way a person does: case and spacing aside", () => {
    expect(uniqueJamTitle("Bob's jam", ["  bob's   JAM "])).toBe("Bob's jam 2");
  });

  it("the sheet opens with the numbered title when the person already has that song here", async () => {
    await act(async () => {
      root = createRoot(host);
      root.render(
        <JamStartSheet
          open
          onClose={() => undefined}
          onStart={onStart}
          viewerName="Bob"
          ownTitles={["Bob's jam", "Bob's jam 2"]}
        />,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(title().value).toBe("Bob's jam 3");
    await act(async () => {
      go().click();
    });
    expect(onStart.mock.calls[0]![0].draft.title).toBe("Bob's jam 3");
  });
});
