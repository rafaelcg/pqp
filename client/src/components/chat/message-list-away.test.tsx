// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { messageSchema } from "@pqp/shared";
import type { ChatMessage } from "@/hooks/use-chat";
import { TooltipProvider } from "@/components/ui/tooltip";
import { MessageList } from "./message-list";

/**
 * A chat that is off screen while messages arrive (a phone's call): a list with
 * no height cannot scroll, so what it does when it is shown again is all that
 * counts. The layout here is one number per message and a pane that opens tall
 * and shrinks, which is what a shared screen over the chat does to it.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CHANNEL = "11111111-1111-4111-8111-111111111111";
const BOB = "22222222-2222-4222-8222-222222222222";
const ME = "33333333-3333-4333-8333-333333333333";
const ROW = 60;

const at = (n: number) => new Date(Date.UTC(2026, 11, 26, 8, n)).toISOString();
const messages = (count: number): ChatMessage[] =>
  Array.from({ length: count }, (_, n) =>
    messageSchema.parse({
      id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
      channelId: CHANNEL,
      authorId: BOB,
      authorName: "bob",
      authorTag: null,
      authorAvatarUrl: null,
      body: `mensagem ${n}`,
      createdAt: at(n),
    }),
  );

let root: Root | null = null;
let host: HTMLElement;
let pane = 0;
let rows = 0;
const observers = new Set<(entries: never[]) => void>();

const scroller = () => host.querySelector<HTMLElement>('[role="log"]')!;
const fromEnd = () => {
  const log = scroller();
  return log.scrollHeight - log.clientHeight - log.scrollTop;
};

beforeEach(() => {
  pane = 0;
  observers.clear();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly run: (entries: never[]) => void) {}
      observe() {
        observers.add(this.run);
      }
      unobserve() {}
      disconnect() {
        observers.delete(this.run);
      }
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(() => pane);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(() =>
    pane === 0 ? 0 : Math.max(pane, rows * ROW),
  );
  // A real scrollport clamps, and one without a height does not scroll at all.
  const tops = new WeakMap<HTMLElement, number>();
  vi.spyOn(HTMLElement.prototype, "scrollTop", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return Math.min(tops.get(this) ?? 0, Math.max(0, this.scrollHeight - pane));
  });
  vi.spyOn(HTMLElement.prototype, "scrollTop", "set").mockImplementation(function (
    this: HTMLElement,
    value: number,
  ) {
    tops.set(this, Math.max(0, Math.min(value, this.scrollHeight - pane)));
  });
  HTMLElement.prototype.scrollTo = function (this: HTMLElement, to?: unknown) {
    this.scrollTop = (to as ScrollToOptions).top ?? 0;
  } as typeof HTMLElement.prototype.scrollTo;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host.remove();
  vi.restoreAllMocks();
  delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo;
  vi.unstubAllGlobals();
});

function render(count: number, away: boolean, unreadSince: string | null) {
  rows = count;
  act(() => {
    root!.render(
      <TooltipProvider>
        <MessageList
          messages={messages(count)}
          currentUserId={ME}
          channelId={CHANNEL}
          onToggleReaction={() => {}}
          unreadSince={unreadSince}
          away={away}
        />
      </TooltipProvider>,
    );
  });
}

function resize(height: number) {
  pane = height;
  act(() => observers.forEach((run) => run([])));
}

describe("a chat that was away", () => {
  it("opens on the message that was announced, and stays on it as the pane shrinks", () => {
    // One read, one waiting when the call was joined, two more during it.
    render(2, true, at(0));
    render(3, true, at(0));
    render(4, true, at(0));
    render(4, false, at(0));
    resize(280);
    resize(150);
    expect(scroller().scrollHeight).toBe(4 * ROW);
    expect(fromEnd()).toBe(0);
    expect(host.textContent).not.toContain("novas mensagens");
  });

  it("opens on the end when nothing else came in before it was shown", () => {
    render(4, true, at(1));
    render(4, false, at(1));
    resize(280);
    resize(150);
    expect(fromEnd()).toBe(0);
  });

  it("opens on it after being left scrolled up", () => {
    pane = 150;
    render(20, false, null);
    // A visit's first re-render settles its landing.
    render(20, false, null);
    act(() => {
      scroller().scrollTop = 0;
      scroller().dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    pane = 0;
    render(20, true, null);
    render(21, true, null);
    render(21, false, null);
    resize(150);
    expect(fromEnd()).toBe(0);
  });

  it("still lands on the NEW rule when it is on screen", () => {
    pane = 150;
    render(20, false, at(4));
    // jsdom has no positions to land on; what matters is that it left the end alone.
    expect(fromEnd()).toBeGreaterThan(0);
  });
});
