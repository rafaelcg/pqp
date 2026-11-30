import { MESSAGE_MAX_LENGTH } from "@pqp/shared";

/**
 * "Chama a galera" for a song started in a server's Jam channel: after the person
 * sends the FIRST part, one card offers a line for the server's chat, the song's
 * link beside it, and nothing is posted until the person taps "Avisar a galera".
 * The pieces that are not React: which channel it goes to by default, and the
 * body that is sent (`components/jam/jam-chat-invite.tsx` draws it).
 */

export interface ChatInvitePlace {
  id: string;
  name: string;
}

/** Names a server's main chat tends to have, in the languages the app is written in. */
const GENERAL_NAMES = /^(geral|general|chat|bate-?papo|papo|conversa|principal|lobby|main|recepcao|recepção)(\b|-|_|$)/i;

/**
 * Where the line goes unless the person changes it: the server's general text
 * channel. The list is the text channels the person may write in, in the server's
 * own order (`GET /api/servers/:id/forward-destinations`, the same list "Mandar no
 * chat" offers), so the first one is also where the server opens for everybody; a
 * channel whose name says it is the main chat wins over that. Null when there is
 * nowhere the person may write.
 */
export function pickChatInviteChannel(places: readonly ChatInvitePlace[]): ChatInvitePlace | null {
  return places.find((place) => GENERAL_NAMES.test(place.name)) ?? places[0] ?? null;
}

/** How much of the message the person's own words may take, so the link always fits behind them. */
export function chatInviteTextMax(url: string): number {
  return Math.max(0, MESSAGE_MAX_LENGTH - url.length - 1);
}

/**
 * What goes into the chat: the person's line, then the song's link on its own line.
 * A chat that knows the link draws the song as a card under the line; one that does
 * not (somebody outside the Jam, an app that predates the card) shows a plain link.
 * An emptied line sends the link alone, which the chat draws as the card only.
 */
export function chatInviteBody(text: string, url: string): string {
  const line = text.replace(/\s+$/g, "").replace(/^\s+/g, "").slice(0, chatInviteTextMax(url));
  return line === "" ? url : `${line}\n${url}`;
}
