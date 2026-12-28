// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://pqp.gg/app" }
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { JamBetaNoticeAction } from "@/lib/jam-beta-notice";
import { JamBetaNoticeHint, resetJamBetaNoticeViewForTests } from "./jam-beta-notice-hint";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  resetJamBetaNoticeViewForTests();
});

const card = () => document.querySelector('[data-corner-card="jam-beta-notice"]');
const button = (name: string) =>
  document.querySelector<HTMLButtonElement>(`[data-jam-beta-notice-action="${name}"]`);

function hint(action: JamBetaNoticeAction | null, handlers: Partial<Record<"act" | "dismiss", () => void>> = {}) {
  return (
    <JamBetaNoticeHint
      enabled
      serverName="Banda do Rafa"
      action={action}
      onAct={handlers.act ?? (() => {})}
      onDismiss={handlers.dismiss ?? (() => {})}
    />
  );
}

describe("the Jam beta notice card", () => {
  it("draws nothing while it does not hold the corner", async () => {
    await mount(
      <JamBetaNoticeHint
        enabled={false}
        serverName="Banda do Rafa"
        action={{ kind: "create" }}
        onAct={() => {}}
        onDismiss={() => {}}
      />,
    );
    expect(card()).toBeNull();
  });

  it("names the server twice: the beta chip and the title", async () => {
    await mount(hint({ kind: "open", channelId: "jam-1" }));
    expect(card()!.querySelector("[data-jam-beta-chip]")!.textContent).toBe("Beta · Banda do Rafa");
    expect(card()!.textContent).toContain("Jam is on in Banda do Rafa");
  });

  it("with a jam channel: the open sentence, the primary opens it, three lanes and the dashed one", async () => {
    const act_ = vi.fn();
    await mount(hint({ kind: "open", channelId: "jam-1" }, { act: act_ }));
    const text = card()!.textContent ?? "";
    expect(text).toContain("See what's missing and record yours.");
    expect(text).toContain("One part missing. Yours.");
    expect(button("open")?.textContent).toBe("Open Jam");
    await act(async () => button("open")!.click());
    expect(act_).toHaveBeenCalledTimes(1);
  });

  it("with none, and the right to create one: the create sentence, the primary asks to create, four dashed lanes", async () => {
    const act_ = vi.fn();
    await mount(hint({ kind: "create" }, { act: act_ }));
    const text = card()!.textContent ?? "";
    expect(text).toContain("Songs in parts: you record the first one");
    expect(text).toContain("Start here");
    expect(text).not.toContain("One part missing. Yours.");
    expect(button("create")?.textContent).toBe("Create the Jam and record");
    expect(button("open")).toBeNull();
    await act(async () => button("create")!.click());
    expect(act_).toHaveBeenCalledTimes(1);
  });

  it("the secondary is Not now and dismisses; there is no how-it-works button", async () => {
    const dismiss = vi.fn();
    const act_ = vi.fn();
    await mount(hint({ kind: "open", channelId: "jam-1" }, { dismiss, act: act_ }));
    const buttons = [...card()!.querySelectorAll("button")].map((b) => b.textContent);
    expect(buttons).not.toContain("How it works");
    const later = [...card()!.querySelectorAll("button")].find((b) => b.textContent === "Not now")!;
    await act(async () => later.click());
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(act_).not.toHaveBeenCalled();
  });

  it("Escape and the X dismiss", async () => {
    const dismiss = vi.fn();
    await mount(hint({ kind: "open", channelId: "jam-1" }, { dismiss }));
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(dismiss).toHaveBeenCalledTimes(1);
    await act(async () => {
      card()!.querySelector<HTMLButtonElement>('button[aria-label="Close the Jam notice"]')!.click();
    });
    expect(dismiss).toHaveBeenCalledTimes(2);
  });

  it("is a labelled landmark, never a live region, and takes no focus", async () => {
    await mount(hint({ kind: "open", channelId: "jam-1" }));
    expect(card()!.getAttribute("role")).toBeNull();
    expect(card()!.getAttribute("aria-label")).toBe("Jam is on in Banda do Rafa");
    expect(card()!.contains(document.activeElement)).toBe(false);
  });
});
