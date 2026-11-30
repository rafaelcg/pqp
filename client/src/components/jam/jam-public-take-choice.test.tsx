// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://pqp.gg/app" }
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asksPublicChoice, takePublicConsent } from "@/lib/jam-take-consent";
import { JamPublicTakeChoice } from "./jam-studio-parts";

/**
 * A channel member who adds a part to a song that is already public is ASKED, in the review step, before
 * "Mandar": three answers, "everything" selected, one line saying it can change later.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement;
const onChoose = vi.fn();

beforeEach(() => {
  onChoose.mockReset();
  host = document.createElement("div");
  document.body.appendChild(host);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host.remove();
});

async function show(choice: "yes" | "audio_only" | "no") {
  await act(async () => {
    root = createRoot(host);
    root.render(<JamPublicTakeChoice choice={choice} onChoose={onChoose} />);
  });
}

describe("the review step's question for a part on a public song", () => {
  it("is drawn with its title, the three answers and the line about changing later, everything selected", async () => {
    await show("yes");
    expect(host.textContent).toContain("Show my part on jam.pqp.gg");
    expect(host.textContent).toContain("You can change this later, in the song.");
    const answers = [...host.querySelectorAll<HTMLButtonElement>("[data-jam-consent]")];
    expect(answers.map((one) => one.dataset.jamConsent)).toEqual(["yes", "audio_only", "no"]);
    expect(answers.map((one) => one.getAttribute("aria-pressed"))).toEqual(["true", "false", "false"]);
  });

  it("says each answer the person taps, and shows the one it was given", async () => {
    await show("no");
    expect(host.querySelector<HTMLElement>("[data-jam-public-choice]")?.dataset.jamPublicChoice).toBe("no");
    await act(async () => host.querySelector<HTMLButtonElement>('[data-jam-consent="audio_only"]')!.click());
    expect(onChoose).toHaveBeenCalledWith("audio_only");
  });
});

describe("what the part is sent as", () => {
  it("is exactly the answer: yes sends everything, only the sound sends audio_only, no keeps it on the server", () => {
    expect(takePublicConsent({ choice: "yes", hasVideo: true, shareVideo: true })).toBe("yes");
    expect(takePublicConsent({ choice: "audio_only", hasVideo: true, shareVideo: true })).toBe("audio_only");
    expect(takePublicConsent({ choice: "no", hasVideo: true, shareVideo: true })).toBe("no");
  });

  it("a visitor's and a first part's video switch still turns yes into audio only", () => {
    expect(takePublicConsent({ choice: "yes", hasVideo: true, shareVideo: false })).toBe("audio_only");
    expect(takePublicConsent({ choice: "yes", hasVideo: false, shareVideo: false })).toBe("yes");
  });

  it("is asked of a channel member on a public song and of nobody else", () => {
    expect(asksPublicChoice({ songIsPublic: true, publicAccess: false })).toBe(true);
    expect(asksPublicChoice({ songIsPublic: true, publicAccess: true })).toBe(false);
    expect(asksPublicChoice({ songIsPublic: false, publicAccess: false })).toBe(false);
  });
});
