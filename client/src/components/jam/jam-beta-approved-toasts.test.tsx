// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/lib/i18n";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const funnel = vi.hoisted(() => vi.fn());
vi.mock("@/lib/jam-funnel", () => ({ trackJamFunnel: funnel }));

const { JamBetaApprovedToasts } = await import("./jam-beta-approved-toasts");

const card = { serverId: "s1", serverName: "Garagem" };
let host: HTMLDivElement;
let root: Root;
const onOpen = vi.fn();
const onDismiss = vi.fn();

function mount(hasJam: boolean | null) {
  act(() => {
    root.render(
      <I18nProvider>
        <JamBetaApprovedToasts cards={[card]} hasJam={() => hasJam} onOpen={onOpen} onDismiss={onDismiss} />
      </I18nProvider>,
    );
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const primary = () => host.querySelector<HTMLButtonElement>("[data-jam-beta-approved-primary]")!;

describe("the owner's 'A Jam chegou' notice, one tap", () => {
  it("leads with 'Create the Jam and record' when the server has no Jam channel, or nobody knows", () => {
    for (const known of [false, null]) {
      mount(known);
      expect(primary().textContent).toBe("Create the Jam and record");
      expect(host.querySelector("[data-jam-beta-approved-toast]")!.getAttribute("data-jam-beta-approved-action")).toBe("create");
    }
  });

  it("says 'Open the Jam' when the channel already exists", () => {
    mount(true);
    expect(primary().textContent).toBe("Open the Jam");
    expect(host.textContent).toContain("already there");
  });

  it("the primary hands the server to the caller (it makes the channel and lands on the sheet) and the quiet one dismisses", () => {
    mount(false);
    act(() => primary().click());
    expect(onOpen).toHaveBeenCalledWith("s1");
    expect(onDismiss).not.toHaveBeenCalled();
    const later = [...host.querySelectorAll("button")].find((b) => b.textContent === "Not now")!;
    act(() => later.click());
    expect(onDismiss).toHaveBeenCalledWith("s1");
  });

  it("reports the funnel steps with the action", () => {
    mount(false);
    expect(funnel).toHaveBeenCalledWith("owner_notice_shown", {
      serverId: "s1",
      props: { surface: "approval_notice", action: "create" },
    });
    act(() => primary().click());
    expect(funnel).toHaveBeenCalledWith("owner_notice_clicked", {
      serverId: "s1",
      props: { surface: "approval_notice", action: "create" },
    });
  });
});
