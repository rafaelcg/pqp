// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { messageSchema } from "@pqp/shared";
import type { ChatMessage } from "@/hooks/use-chat";
import { TooltipProvider } from "@/components/ui/tooltip";
import { MessageList } from "./message-list";

/**
 * Up and down through the transcript have to get past the rows that are not
 * bubbles. An app card and a nudge used to swallow the keys, so every older
 * message was out of reach from the keyboard.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no scrolling.
Element.prototype.scrollTo ??= () => {};

const CHANNEL = "11111111-1111-4111-8111-111111111111";
const ME = "33333333-3333-4333-8333-333333333333";
const KINDS = [null, "app_session", "nudge", null] as const;

const messages: ChatMessage[] = KINDS.map((systemKind, n) =>
  messageSchema.parse({
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    channelId: CHANNEL,
    authorId: ME,
    authorName: "Ana",
    authorTag: null,
    authorAvatarUrl: null,
    body: `mensagem ${n}`,
    createdAt: new Date(Date.UTC(2026, 9, 12, 8, n)).toISOString(),
    ...(systemKind ? { systemKind } : {}),
  }),
);

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

const focusedIndex = () =>
  messages.findIndex((one) => {
    const node = document.activeElement as HTMLElement | null;
    return (
      node?.dataset.messageId === one.id ||
      node?.getAttribute("aria-label")?.includes(one.body) === true
    );
  });
const press = (key: string) =>
  act(() => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  });

describe("arrow keys in the transcript", () => {
  it("walks over an app card and a nudge, both ways", () => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => {
      root!.render(
        <TooltipProvider>
          <MessageList
            messages={messages}
            currentUserId={ME}
            channelId={CHANNEL}
            onToggleReaction={() => {}}
          />
        </TooltipProvider>,
      );
    });
    act(() => host!.querySelector<HTMLElement>('article[tabindex="0"]')!.focus());
    expect(focusedIndex()).toBe(3);
    const seen: number[] = [];
    for (const key of ["ArrowUp", "ArrowUp", "ArrowUp", "ArrowDown", "ArrowDown"]) {
      press(key);
      seen.push(focusedIndex());
      expect(document.activeElement!.getAttribute("tabindex")).toBe("0");
    }
    expect(seen).toEqual([2, 1, 0, 1, 2]);
  });
});
