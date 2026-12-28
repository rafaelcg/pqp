// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://pqp.gg/app" }
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JamEmptyWall } from "./jam-empty-wall";

/**
 * What a first visitor meets in an empty Jam channel: what it is, the one thing to
 * press, and that a single part is enough. Somebody who cannot start a song gets
 * the sentence and no button that would refuse.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement;

async function render(canCreate: boolean, onRecord = vi.fn()) {
  await act(async () => {
    root = createRoot(host);
    root.render(<JamEmptyWall canCreate={canCreate} onRecord={onRecord} />);
  });
  return onRecord;
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host.remove();
});

describe("the empty Jam", () => {
  it("says what a Jam is, shows the dashed lane, and has exactly one button", async () => {
    await render(true);
    expect(host.querySelector("[data-jam-empty-title]")?.textContent).toBe("One song, one part from each person");
    // The campaign's own strip: three people on a song and a dashed, empty fourth lane with the line on it.
    expect(host.querySelector("[data-jam-beta-strip]")).not.toBeNull();
    expect(host.querySelector("[data-jam-beta-fourth]")?.getAttribute("data-jam-beta-fourth")).toBe("gap");
    expect(host.querySelector("[data-jam-beta-fourth]")?.textContent).toBe("One part missing. Yours.");
    const buttons = host.querySelectorAll("button");
    expect(buttons).toHaveLength(1);
    expect(buttons[0]!.getAttribute("data-jam-empty-record")).toBe("");
    expect(buttons[0]!.textContent).toBe("Start a song");
  });

  it("says one rough part is enough and the song stays open", async () => {
    await render(true);
    const hint = host.querySelector("[data-jam-empty-hint]")?.textContent ?? "";
    expect(hint).toMatch(/one part is enough/i);
    expect(hint).toMatch(/stays open/i);
  });

  it("the button starts a song", async () => {
    const onRecord = await render(true);
    await act(async () => {
      host.querySelector<HTMLButtonElement>("[data-jam-empty-record]")!.click();
    });
    expect(onRecord).toHaveBeenCalledTimes(1);
  });

  it("without the right to start one: the same picture, a plain sentence, no button", async () => {
    await render(false);
    expect(host.querySelector("[data-jam-beta-strip]")).not.toBeNull();
    expect(host.querySelector("button")).toBeNull();
    expect(host.querySelector("[data-jam-empty-hint]")).toBeNull();
    expect(host.textContent).toContain("There is no song here yet.");
  });

  it("puts the button ahead of the picture on a phone, so a corner card over the bottom cannot hide it", async () => {
    await render(true);
    const strip = host.querySelector("[data-jam-beta-strip]")!;
    expect(strip.className).toContain("max-sm:order-last");
  });
});
