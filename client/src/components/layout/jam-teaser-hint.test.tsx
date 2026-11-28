// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://pqp.gg/app" }
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The Jam teaser's corner card (`components/layout/jam-teaser-hint.tsx`): it
 * draws only when the queue hands it the corner, the stamp is written exactly
 * once and only for a card that painted, the picture is the how-to band with
 * its dashed fourth lane, and every way out frees the corner.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const track = vi.hoisted(() => vi.fn());
vi.mock("@/lib/track", () => ({ track }));

const { JamTeaserHint, resetJamTeaserViewForTests } = await import("./jam-teaser-hint");

let root: Root | null = null;
let host: HTMLElement | null = null;

async function mount(node: React.ReactNode) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(node);
  });
}

async function rerender(node: React.ReactNode) {
  await act(async () => {
    root!.render(node);
  });
}

const card = () => document.querySelector<HTMLElement>('[data-corner-card="jam-teaser"]');
const action = (name: "join" | "later") =>
  document.querySelector<HTMLButtonElement>(`[data-jam-teaser-action="${name}"]`)!;

function props(overrides: Partial<Parameters<typeof JamTeaserHint>[0]> = {}) {
  return { enabled: true, onSeen: vi.fn(), onJoin: vi.fn(), onDismiss: vi.fn(), ...overrides };
}

beforeEach(() => {
  track.mockClear();
  resetJamTeaserViewForTests();
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

describe("JamTeaserHint", () => {
  it("draws nothing, and stamps nothing, while another card holds the corner", async () => {
    const p = props({ enabled: false });
    await mount(<JamTeaserHint {...p} />);
    expect(card()).toBeNull();
    expect(p.onSeen).not.toHaveBeenCalled();
    expect(track).not.toHaveBeenCalled();
  });

  it("says the line, with the chip above the title and the strip's dashed lane", async () => {
    await mount(<JamTeaserHint {...props()} />);
    expect(card()).not.toBeNull();
    expect(card()!.textContent).toContain("Coming soon");
    expect(card()!.textContent).toContain("Jam: everyone records their part");
    expect(card()!.textContent).toContain("One part missing. Yours.");
    expect(card()!.textContent).toContain("Someone starts a song and leaves it open for one instrument.");
    expect(action("join").textContent).toBe("Join the beta");
    expect(action("later").textContent).toBe("Not now");
    // The hero is the strip with exactly one dashed lane and no other picture.
    const strip = card()!.querySelector('[data-jam-beta-strip="card"]')!;
    expect(strip.querySelectorAll("[data-jam-beta-fourth]")).toHaveLength(1);
    expect(strip.querySelector("[data-jam-beta-fourth]")!.getAttribute("data-jam-beta-fourth")).toBe("gap");
    expect(card()!.querySelector("img")).toBeNull();
    // The chip sits above the title.
    const chip = [...card()!.querySelectorAll('[data-badge="accent"]')][0]!;
    const title = card()!.querySelector("h2")!;
    expect(chip.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("writes the account's stamp once, on the first paint, and counts one view", async () => {
    const p = props();
    await mount(<JamTeaserHint {...p} />);
    expect(p.onSeen).toHaveBeenCalledTimes(1);
    await rerender(<JamTeaserHint {...p} />);
    await rerender(<JamTeaserHint {...p} enabled={false} />);
    await rerender(<JamTeaserHint {...p} enabled />);
    expect(p.onSeen).toHaveBeenCalledTimes(1);
    expect(track.mock.calls.filter(([name]) => name === "jam_teaser_view")).toHaveLength(1);
  });

  it("'Entrar no beta' opens the popup, counts a click and does not count a dismiss", async () => {
    const p = props();
    await mount(<JamTeaserHint {...p} />);
    await act(async () => action("join").click());
    expect(p.onJoin).toHaveBeenCalledTimes(1);
    expect(p.onDismiss).not.toHaveBeenCalled();
    expect(track).toHaveBeenCalledWith("jam_teaser_click");
    expect(track).not.toHaveBeenCalledWith("jam_teaser_dismiss");
  });

  it("'Agora não', the X and Escape each free the corner and count a dismiss", async () => {
    const later = props();
    await mount(<JamTeaserHint {...later} />);
    await act(async () => action("later").click());
    expect(later.onDismiss).toHaveBeenCalledTimes(1);
    expect(later.onJoin).not.toHaveBeenCalled();

    const x = props();
    await rerender(<JamTeaserHint {...x} />);
    await act(async () => card()!.querySelector<HTMLButtonElement>('button[aria-label="Dismiss the Jam beta notice"]')!.click());
    expect(x.onDismiss).toHaveBeenCalledTimes(1);

    const esc = props();
    await rerender(<JamTeaserHint {...esc} />);
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(esc.onDismiss).toHaveBeenCalledTimes(1);
    expect(track.mock.calls.filter(([name]) => name === "jam_teaser_dismiss").length).toBeGreaterThanOrEqual(3);
  });

  it("is a labelled landmark, never a live region, and never takes focus", async () => {
    await mount(<JamTeaserHint {...props()} />);
    const aside = card()!;
    expect(aside.tagName).toBe("ASIDE");
    expect(aside.getAttribute("aria-label")).toBe("Jam: everyone records their part");
    expect(aside.getAttribute("role")).toBeNull();
    expect(aside.contains(document.activeElement)).toBe(false);
  });
});
