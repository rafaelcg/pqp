import { conversationsWithUnread } from "@/lib/conversation-list";
import { railServerIndicator, type RailChannelTotals } from "@/lib/community-home/rail-unread";
import type { DmSummary } from "@pqp/shared";

/**
 * THE PHONE MENU under the redesign (`docs/DESIGN.md`, "The phone"): the
 * servers and the open server's channels, side by side, behind one button.
 * What is waiting in there has to be said on the button, because nothing of
 * the rail is on screen any more.
 *
 * The rail's own words: a NUMBER is something addressed to you (a mention, a
 * conversation, a friend request), a DOT is only news.
 */
export interface MenuWaiting {
  count: number;
  dot: boolean;
}

export const NOTHING_WAITING: MenuWaiting = { count: 0, dot: false };

export function menuWaiting(input: {
  serverIds: readonly string[];
  /** The server on screen: what waits in it is not "elsewhere". */
  openServerId: string | null;
  serverUnread: Readonly<Record<string, RailChannelTotals>>;
  serverBauUnread: Readonly<Record<string, number>>;
  isServerMuted: (serverId: string) => boolean;
  conversations: readonly DmSummary[];
  conversationUnread: Readonly<Record<string, RailChannelTotals>>;
  openConversationId: string | null;
  isConversationMuted: (channelId: string) => boolean;
  /** Friend requests and depoimentos to answer. */
  requests: number;
}): MenuWaiting {
  let count = Math.max(0, input.requests);
  let dot = false;
  for (const id of input.serverIds) {
    if (id === input.openServerId) {
      continue;
    }
    const said = railServerIndicator({
      totals: input.serverUnread[id] ?? null,
      bauUnread: input.serverBauUnread[id] ?? 0,
      muted: input.isServerMuted(id),
    });
    count += said.mentions;
    dot ||= said.hasUnread;
  }
  count += conversationsWithUnread([...input.conversations], { ...input.conversationUnread }, {
    openChannelId: input.openConversationId,
    isMuted: input.isConversationMuted,
  }).length;
  return { count, dot };
}

/** How far from the left edge a finger may land and still mean the menu. */
export const EDGE_PX = 28;
/** Travel that decides a swipe. */
const TRAVEL_PX = 56;

/**
 * Where a finger that went from `start` by `dx`, `dy` leaves the menu.
 * Sideways has to win clearly, so a scroll that drifts opens nothing.
 */
export function swipeMenu(input: {
  open: boolean;
  startX: number;
  dx: number;
  dy: number;
}): "open" | "close" | null {
  const { open, startX, dx, dy } = input;
  if (Math.abs(dx) < TRAVEL_PX || Math.abs(dx) < Math.abs(dy) * 1.5) {
    return null;
  }
  if (!open) {
    return dx > 0 && startX <= EDGE_PX ? "open" : null;
  }
  return dx < 0 ? "close" : null;
}
