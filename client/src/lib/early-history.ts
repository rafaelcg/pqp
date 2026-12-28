import type { Message } from "@pqp/shared";
import type { ChatController } from "@/hooks/use-chat";
import type { QuietHistoryLoad } from "@/lib/history-load-tracker";

/**
 * The first page of a channel is read as soon as the channel is known, not when
 * the socket is ready (on a 400 ms round trip that is over a second earlier).
 * Whatever happens after that read and before the join, a new message, an edit,
 * a delete or a reaction, is in neither the page nor the live feed. So at the
 * first `ready`, right behind the queued join, the client reads the same rows
 * again with `around=<newest on the page>`: the older half of that answer is the
 * page, the newer half is what came after it. A cursor read is never answered
 * from the server's page cache, so it is at least as fresh as a page asked for
 * at `ready`.
 */
export const GAP_READ_ATTEMPTS = 3;
export const GAP_RETRY_MS = 1_500;
/**
 * Half of it has to hold the whole first page (50). Also the size asked for when
 * there is no cursor left, which is not the size a channel open asks for, so it
 * cannot be answered by our own first read's cache entry.
 */
export const GAP_READ_LIMIT = 100;

interface Page {
  messages: Message[];
  hasMore: boolean;
  hasNewer?: boolean;
}

export interface GapReadOptions {
  chat: Pick<ChatController, "getMessages" | "hasNewerHistory" | "catchUp">;
  /**
   * The page read before the socket was ready, resolved once it is on screen
   * and rejected if it failed. Null when no such read was made.
   */
  firstPage: Promise<Page> | null;
  /** The channel is still the one on screen and the app still mounted. */
  stillOpen(): boolean;
  fetchAround(messageId: string): Promise<Page>;
  fetchPage(): Promise<Page>;
  /** A quiet load from the history tracker, so a newer page is never undone. */
  beginLoad(): QuietHistoryLoad;
  /** A page was read, so a first read that failed is healed. */
  onRead(): void;
  /** What the reader did not have is now on screen. */
  onArrived(arrived: Message[]): void;
}

/**
 * Call on the first `ready`. The read starts after this turn, behind the queued
 * join, and after the first page is on screen. Returns a cancel.
 */
export function startGapRead(options: GapReadOptions): () => void {
  const { chat } = options;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let cancelled = false;
  // Not while reading around an older message: the newest page would pull the
  // reader out of it, and going back to the present reads it again.
  const wanted = () =>
    !cancelled && options.stillOpen() && !chat.hasNewerHistory();
  const later = (ms: number, run: () => void) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (wanted()) {
        run();
      }
    }, ms);
    timers.add(timer);
  };

  /**
   * `cursors` are the page's ids, newest first. A deleted one is refused, so the
   * next is tried; with none left the newest page is read.
   */
  const read = (cursors: string[], left: number) => {
    const cursor = cursors[0];
    // Taken as the read goes out: every row here was stored before it, so one
    // that the answer covers and does not hold has been deleted.
    const onScreen = new Set(
      chat
        .getMessages()
        .filter((message) => !message.pending && !message.failed)
        .map((message) => message.id),
    );
    const load = options.beginLoad();
    (cursor ? options.fetchAround(cursor) : options.fetchPage()).then(
      (page) => {
        if (!wanted()) {
          return;
        }
        if (cursor && page.hasNewer) {
          // More came in than one read holds: take the newest page instead.
          read([], GAP_READ_ATTEMPTS);
          return;
        }
        const current = load.succeeded();
        options.onRead();
        if (!current) {
          return;
        }
        const held = new Set(chat.getMessages().map((one) => one.id));
        chat.catchUp(onScreen, page.messages, page.hasMore);
        options.onArrived(page.messages.filter((one) => !held.has(one.id)));
      },
      (error: unknown) => {
        if (cursor && (error as { status?: number } | null)?.status === 400) {
          if (wanted()) {
            read(cursors.slice(1), left);
          }
        } else if (left > 1 && !cancelled) {
          later(GAP_RETRY_MS * (GAP_READ_ATTEMPTS - left + 1), () =>
            read(cursors, left - 1),
          );
        }
      },
    );
  };

  later(0, () => {
    const start = (ids: string[]) => {
      if (wanted()) {
        read(ids.slice(0, GAP_READ_ATTEMPTS), GAP_READ_ATTEMPTS);
      }
    };
    if (!options.firstPage) {
      start([]);
      return;
    }
    options.firstPage.then(
      (page) => start(page.messages.map((message) => message.id).reverse()),
      () => start([]),
    );
  });

  return () => {
    cancelled = true;
    timers.forEach(clearTimeout);
    timers.clear();
  };
}
