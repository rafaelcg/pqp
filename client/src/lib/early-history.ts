import type { Message } from "@pqp/shared";
import type { ChatController } from "@/hooks/use-chat";
import type { QuietHistoryLoad } from "@/lib/history-load-tracker";

/**
 * The first page of a channel is read as soon as the channel is known, not when
 * the socket is ready (on a 400 ms round trip that is over a second earlier).
 * A message stored after that read and before the join is in neither the page
 * nor the live feed. So at the first `ready`, right behind the queued join, the
 * client asks for what came after the newest message of that page. A cursor
 * read is never answered from the server's page cache, and it is usually empty.
 *
 * An edit, delete or reaction in the same gap is not in that answer. When the
 * gap was long (a socket that took more than `LONG_GAP_MS`), the whole page is
 * also read again, late enough that no cached page from before the join can
 * answer it (2 s of cache plus one stale serve).
 */
export const LONG_GAP_MS = 10_000;
export const LATE_READ_MIN_MS = 4_500;
export const LATE_READ_JITTER_MS = 2_000;
export const GAP_READ_ATTEMPTS = 3;
export const GAP_RETRY_MS = 1_500;
/**
 * Also the size asked for when there is no cursor. It is not the size a channel
 * open asks for, so it cannot be answered by our own first read's cache entry.
 */
export const GAP_READ_LIMIT = 100;

interface Page {
  messages: Message[];
  hasMore: boolean;
  hasNewer?: boolean;
}

export interface GapReadOptions {
  chat: Pick<
    ChatController,
    "getMessages" | "hasNewerHistory" | "appendNewer" | "catchUp"
  >;
  /** The page read before the socket was ready, landed or still on its way. */
  firstRead: Promise<Page> | null;
  /** How long before this `ready` that read was asked for. */
  firstReadAgeMs: number;
  /** The channel is still the one on screen and the app still mounted. */
  stillOpen(): boolean;
  fetchAfter(messageId: string): Promise<Page>;
  fetchPage(): Promise<Page>;
  /** A quiet load from the history tracker, so a newer page is never undone. */
  beginLoad(): QuietHistoryLoad;
  /** A full page was read, so a first read that failed is healed. */
  onRead(): void;
  /** What the reader did not have is now on screen. */
  onArrived(arrived: Message[]): void;
  jitter(): number;
}

/**
 * Call on the first `ready`, synchronously: what is on screen right now came
 * from before the join. The reads themselves start after this turn, behind the
 * queued join. Returns a cancel.
 */
export function startGapRead(options: GapReadOptions): () => void {
  const { chat } = options;
  const onScreen = new Set(
    chat
      .getMessages()
      .filter((message) => !message.pending && !message.failed)
      .map((message) => message.id),
  );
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
  const retry = (left: number, run: (left: number) => void) => () => {
    if (left > 1 && !cancelled) {
      later(GAP_RETRY_MS * (GAP_READ_ATTEMPTS - left + 1), () => run(left - 1));
    }
  };

  const readPage = (left: number) => {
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
        options.onArrived(page.messages.filter((one) => !held.has(one.id)));
      },
      retry(left, readPage),
    );
  };

  const readAfter = (cursor: string, left: number) => {
    options.fetchAfter(cursor).then(
      (page) => {
        if (!wanted()) {
          return;
        }
        if (page.hasNewer) {
          // More than one read holds: take the newest page instead.
          readPage(GAP_READ_ATTEMPTS);
          return;
        }
        options.onArrived(chat.appendNewer(page.messages));
      },
      (error: unknown) => {
        // The cursor was deleted in the gap: it cannot be asked after again.
        if ((error as { status?: number } | null)?.status === 400) {
          if (wanted()) {
            readPage(GAP_READ_ATTEMPTS);
          }
          return;
        }
        retry(left, (next) => readAfter(cursor, next))();
      },
    );
  };

  later(0, () => {
    const noCursor = () => {
      if (wanted()) {
        readPage(GAP_READ_ATTEMPTS);
      }
    };
    if (!options.firstRead) {
      noCursor();
      return;
    }
    options.firstRead.then((page) => {
      const newest = page.messages[page.messages.length - 1];
      if (!newest) {
        noCursor();
      } else if (wanted()) {
        readAfter(newest.id, GAP_READ_ATTEMPTS);
      }
    }, noCursor);
  });
  if (options.firstReadAgeMs > LONG_GAP_MS) {
    later(LATE_READ_MIN_MS + options.jitter(), () =>
      readPage(GAP_READ_ATTEMPTS),
    );
  }

  return () => {
    cancelled = true;
    timers.forEach(clearTimeout);
    timers.clear();
  };
}
