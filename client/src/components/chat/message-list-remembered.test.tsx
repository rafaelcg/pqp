// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { messageSchema } from "@pqp/shared";
import type { ChatMessage } from "@/hooks/use-chat";
import { TooltipProvider } from "@/components/ui/tooltip";
import { MessageList } from "./message-list";

/** The top of a remembered copy: older messages follow once the real page lands. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CHANNEL = "11111111-1111-4111-8111-111111111111";
const ME = "33333333-3333-4333-8333-333333333333";
const rows: ChatMessage[] = Array.from({ length: 50 }, (_, n) =>
  messageSchema.parse({
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    channelId: CHANNEL,
    authorId: ME,
    authorName: "Rafa",
    authorTag: null,
    authorAvatarUrl: null,
    body: `mensagem ${n}`,
    createdAt: new Date(Date.UTC(2026, 9, 12, 8, n)).toISOString(),
  }),
);

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

function draw(fromMemory: boolean, onLoadOlder: () => Promise<number>) {
  if (!root) {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  }
  act(() => {
    root!.render(
      <TooltipProvider>
        <MessageList
          messages={fromMemory ? rows : [...rows]}
          currentUserId={ME}
          channelId={CHANNEL}
          onToggleReaction={() => {}}
          hasMore
          fromMemory={fromMemory}
          onLoadOlder={onLoadOlder}
        />
      </TooltipProvider>,
    );
  });
}

/** jsdom has no layout: a tall list, and the reader put where the test says. */
function standAt(top: number) {
  const box = host!.querySelector<HTMLElement>('[role="log"]')!;
  Object.defineProperty(box, "scrollHeight", { configurable: true, value: 5000 });
  Object.defineProperty(box, "clientHeight", { configurable: true, value: 600 });
  box.scrollTop = top;
  act(() => {
    box.dispatchEvent(new Event("scroll"));
  });
}
const aFrame = () => act(() => new Promise<void>((done) => setTimeout(done, 50)));

describe("scrolling up a remembered copy", () => {
  it("asks for older messages again when the server's page takes its place", async () => {
    const loadOlder = vi.fn(async () => 0);
    draw(true, loadOlder);
    await aFrame();
    // The first scroll in a DOM without layout still settles the opening.
    standAt(2000);
    standAt(0);
    // Asked, and refused by the chat controller: the page is on its way.
    expect(loadOlder).toHaveBeenCalled();
    loadOlder.mockClear();
    draw(false, loadOlder);
    await aFrame();
    expect(loadOlder).toHaveBeenCalledTimes(1);
  });

  it("asks for nothing when the reader is further down", async () => {
    const loadOlder = vi.fn(async () => 0);
    draw(true, loadOlder);
    await aFrame();
    standAt(2000);
    standAt(2000);
    loadOlder.mockClear();
    draw(false, loadOlder);
    await aFrame();
    expect(loadOlder).not.toHaveBeenCalled();
  });
});
