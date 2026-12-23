// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { adoptAppearancePreference, getLook } from "@/lib/appearance";
import { isRedesignOn, resetRedesignForTests } from "@/lib/redesign";
import { ServerRail } from "./server-rail";

/**
 * The foot of the rail. The new look: no sparkle, the Novo visual switch, and
 * an update button that is there with nothing to take. The old look: the
 * What's New sparkle, and the update indicator only while a build waits.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let root: Root | null = null;
let host: HTMLElement | null = null;

async function mount() {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <TooltipProvider>
        <ServerRail
          servers={[]}
          selectedServerId={null}
          serverUnread={{}}
          homeSelected={false}
          homeUnread={{ count: 0, mentions: 0 }}
          onSelectHome={() => {}}
          onSelectServer={() => {}}
          onCreateServer={() => {}}
          onJoinServer={() => {}}
          onInvite={() => {}}
          onOpenMembers={() => {}}
          onOpenSettings={() => {}}
          onLeaveServer={() => {}}
          onOpenWhatsNew={() => {}}
        />
      </TooltipProvider>,
    );
  });
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  localStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("the foot of the rail, old look", () => {
  it("keeps the What's New sparkle and no look switch", async () => {
    await mount();
    expect(document.querySelector("[data-whats-new-rail]")).not.toBeNull();
    expect(document.querySelector("[data-new-look-rail]")).toBeNull();
  });

  it("draws no update button while nothing waits", async () => {
    await mount();
    expect(document.querySelector("[data-update-indicator]")).toBeNull();
  });
});

describe("the foot of the rail, new look", () => {
  beforeEach(() => {
    adoptAppearancePreference("pqp");
  });
  afterEach(() => {
    adoptAppearancePreference("signal");
    resetRedesignForTests();
  });

  it("has no What's New sparkle, even with the notes wired", async () => {
    await mount();
    expect(document.querySelector("[data-whats-new-rail]")).toBeNull();
  });

  it("always draws the update button", async () => {
    await mount();
    expect(document.querySelector("[data-update-indicator]")?.getAttribute("data-update-phase")).toBe(
      "current",
    );
  });

  it("scrolls the server list alone and keeps the footer tiles outside it (QA-048)", async () => {
    await mount();
    const scroll = document.querySelector("[data-rail-scroll]")!;
    expect(scroll.className).toContain("overflow-y-auto");
    expect(scroll.className).toContain("min-h-0");
    expect(scroll.querySelector("[data-rail-list]")).not.toBeNull();
    // Add, join, the look switch and the update button stay out of the
    // scrolling part, so a short window cannot push them off or squash them.
    expect(scroll.querySelector("[data-new-look-rail]")).toBeNull();
    expect(scroll.querySelector("[data-update-indicator]")).toBeNull();
    const nav = scroll.parentElement!;
    const fixed = [...nav.children].filter((child) => child !== scroll);
    const tiles = fixed.flatMap((child) =>
      child.tagName === "BUTTON" ? [child as HTMLElement] : [],
    );
    expect(tiles.length).toBeGreaterThanOrEqual(3);
    for (const tile of tiles) {
      expect(tile.className).toContain("shrink-0");
    }
  });

  it("goes back to the old look, and from there to the new one again", async () => {
    await mount();
    const toggle = document.querySelector<HTMLButtonElement>("[data-new-look-rail]")!;
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    await act(async () => toggle.click());
    expect([getLook(), isRedesignOn()]).toEqual(["signal", false]);
    expect(document.querySelector("[data-whats-new-rail]")).not.toBeNull();
    // Whoever used the switch keeps it in the old look.
    const back = document.querySelector<HTMLButtonElement>("[data-new-look-rail]")!;
    expect(back.getAttribute("aria-pressed")).toBe("false");
    await act(async () => back.click());
    expect([getLook(), isRedesignOn()]).toEqual(["pqp", true]);
  });

  it("wins over a ?redesign= in the address", async () => {
    window.history.replaceState(null, "", "/app?redesign=1&x=2");
    await mount();
    const toggle = document.querySelector<HTMLButtonElement>("[data-new-look-rail]")!;
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    await act(async () => toggle.click());
    expect(window.location.search).toBe("?x=2");
    expect(isRedesignOn()).toBe(false);
  });
});
