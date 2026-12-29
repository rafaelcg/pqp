/**
 * When opening a channel counts as reading it.
 *
 * THE MARKER MOVES ONCE THE MESSAGES ARE ON SCREEN FOR A READER WHO IS STILL
 * THERE. It used to move at the click, beside the request for the messages. On
 * a slow connection somebody who clicked a channel and left before anything
 * came lost its unread badge for messages they never saw. An open the app
 * guesses at (`instant_switch`) makes that common.
 *
 * Where the reader had stopped, for the NEW line, therefore comes with the
 * messages (`lastReadAt`, asked for with `cursor`). An API that does not know
 * the question says it in answer to the move, one trip later.
 *
 * A first load that fails still owes the move: whichever read does put the
 * messages on screen (Try again, a reconnect) reports `shown` too.
 */
export type OpeningRead = {
  /** The reader opened this channel. Whatever the last one owed is dropped. */
  opened: (channelId: string) => void;
  /** Opened, and its messages not on screen yet: still unread. */
  owes: (channelId: string) => boolean;
  /** Where the reader had stopped, from a page that is in but not drawn yet. */
  stoppedAt: (
    channelId: string,
    page: { lastReadAt?: string | null },
  ) => Promise<string | null>;
  /** This channel's messages are on screen. */
  shown: (channelId: string) => void;
};

export function createOpeningRead(deps: {
  /** The channel is still the one the reader is on. */
  isOpen: (channelId: string) => boolean;
  /** Marked unread by hand: opening it must not undo that. */
  isHeld: (channelId: string) => boolean;
  /** Moves the marker to now, and answers where it was. */
  move: (channelId: string) => Promise<string | null>;
}): OpeningRead {
  let owed: string | null = null;
  const settle = (channelId: string): Promise<string | null> => {
    if (owed !== channelId || !deps.isOpen(channelId)) {
      return Promise.resolve(null);
    }
    owed = null;
    return deps.isHeld(channelId) ? Promise.resolve(null) : deps.move(channelId);
  };
  return {
    opened(channelId) {
      owed = deps.isHeld(channelId) ? null : channelId;
    },
    owes: (channelId) => owed === channelId,
    stoppedAt: (channelId, page) =>
      page.lastReadAt === undefined
        ? settle(channelId)
        : Promise.resolve(page.lastReadAt),
    shown(channelId) {
      void settle(channelId);
    },
  };
}
