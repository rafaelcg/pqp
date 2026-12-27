import type { Message } from "@pqp/shared";
import type { ChatController } from "@/hooks/use-chat";
import type { QuietHistoryLoad } from "@/lib/history-load-tracker";

/**
 * The first page of a channel is read as soon as the channel is known, not when
 * the socket is ready (on a 400 ms round trip that is over a second earlier).
 * A message stored after that read and before the join is in neither the page
 * nor the live feed, so the page is read once more after the first `ready`.
 *
 * NOT AT ONCE. The server keeps the newest page in a read cache (2 s, plus one
 * stale serve) and only the machine that stored a message drops its entry. An
 * early second read could be answered with the first one's page. Waiting until
 * the entry has aged out means any cached answer was made after the join.
 */
export const EARLY_CATCH_UP_MIN_MS = 4_500;
export const EARLY_CATCH_UP_JITTER_MS = 2_000;
export const EARLY_CATCH_UP_ATTEMPTS = 3;

export interface EarlyCatchUpOptions {
  /** The controller holding the channel read before the socket was ready. */
  chat: Pick<ChatController, "getMessages" | "hasNewerHistory" | "catchUp">;
  /** The channel is still the one on screen and the app still mounted. */
  stillOpen(): boolean;
  fetchPage(): Promise<{ messages: Message[]; hasMore: boolean }>;
  /** A quiet load from the history tracker, so a newer page is never undone. */
  beginLoad(): QuietHistoryLoad;
  /** The read worked, whether or not its page was the one to show. */
  onRead(): void;
  /** The page is on screen; `arrived` is what the reader did not have. */
  onCaughtUp(arrived: Message[]): void;
  jitter(): number;
}

/**
 * Call on the first `ready`, synchronously, before the queued join is sent:
 * what is on screen right now came from before the join. Returns a cancel.
 */
export function startEarlyCatchUp(options: EarlyCatchUpOptions): () => void {
  const { chat } = options;
  const onScreen = new Set(
    chat
      .getMessages()
      .filter((message) => !message.pending && !message.failed)
      .map((message) => message.id),
  );
  let timer: ReturnType<typeof setTimeout> | null = null;
  let cancelled = false;
  // Not while reading around an older message: the newest page would pull the
  // reader out of it, and going back to the present reads it again.
  const wanted = () =>
    !cancelled && options.stillOpen() && !chat.hasNewerHistory();
  const attempt = (left: number) => {
    timer = setTimeout(
      () => {
        timer = null;
        if (!wanted()) {
          return;
        }
        const load = options.beginLoad();
        options.fetchPage().then(
          (page) => {
            if (!wanted()) {
              return;
            }
            const current = load.succeeded();
            options.onRead();
            if (!current) {
              return;
            }
            const held = new Set(chat.getMessages().map((one) => one.id));
            chat.catchUp(onScreen, page.messages, page.hasMore);
            options.onCaughtUp(page.messages.filter((one) => !held.has(one.id)));
          },
          () => {
            if (left > 1 && !cancelled) {
              attempt(left - 1);
            }
          },
        );
      },
      EARLY_CATCH_UP_MIN_MS + options.jitter(),
    );
  };
  attempt(EARLY_CATCH_UP_ATTEMPTS);
  return () => {
    cancelled = true;
    if (timer !== null) {
      clearTimeout(timer);
    }
  };
}
