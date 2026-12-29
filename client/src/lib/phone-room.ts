import { useSyncExternalStore } from "react";
import { IMMERSIVE_MAX_HEIGHT_PX } from "@/hooks/use-immersive-stage";
import type { CallSplitCollapsed } from "@/lib/call-split";

/**
 * A VOICE ROOM ON A PHONE, under the redesign: two screens and not one.
 *
 * The people have the first one, before joining ("lobby") and in the call, and
 * the chat has the other, one tap away with a count of what nobody has read.
 * A phone is too short for both at once: stacked, the call was two small
 * circles over an empty transcript.
 *
 * Nothing here is stored. The chat is open for the channel it was opened in
 * and the next visit starts on the people again.
 */
export type PhoneRoom = "lobby" | "call" | null;

export function phoneRoomOf(input: {
  redesign: boolean;
  phone: boolean;
  /** A server channel that is a voice room and not a watch party's. */
  voiceRoom: boolean;
  /** A private conversation: it has a call's page only while we are in one. */
  conversation?: boolean;
  /** An app has the page; the call is a column beside it with its own rules. */
  appOnScreen: boolean;
  /** Joining or connected to this very channel. */
  seated: boolean;
  /** A picture somebody without a seat can watch: that surface keeps the page. */
  watchable: boolean;
}): PhoneRoom {
  if (
    !input.redesign ||
    !input.phone ||
    !(input.voiceRoom || input.conversation) ||
    input.appOnScreen
  ) {
    return null;
  }
  if (input.seated) {
    return "call";
  }
  if (input.conversation) {
    return null;
  }
  return input.watchable ? null : "lobby";
}

/**
 * Which pane is away. The chat, until it is asked for. Then the people, unless
 * there is room for both: a shared screen keeps its picture over the chat, and
 * a phone held sideways puts the two side by side.
 */
export function phoneRoomCollapsed(input: {
  chatOpen: boolean;
  shareLeads: boolean;
  sideways: boolean;
  /** Both columns fit side by side. */
  besideFits: boolean;
  /** What a picture over the chat would get, in px. */
  shareRoom: number;
}): CallSplitCollapsed {
  if (!input.chatOpen) {
    return "chat";
  }
  if (input.sideways) {
    return input.besideFits ? "none" : "stage";
  }
  return input.shareLeads && input.shareRoom >= PHONE_ROOM_MIN_SHARE_PX
    ? "none"
    : "stage";
}

/** Under this (the keyboard is up) the picture or the messages are a stripe, and
 * the messages are what was asked for: 16:9 on a small phone and four lines. */
export const PHONE_ROOM_MIN_SHARE_PX = 300;

/**
 * Held sideways. The width is asked too: an upright phone whose keyboard
 * shrinks the window is wider than it is tall, and it is not sideways. And the
 * pointer, so a short desktop window keeps the desktop's layout.
 */
export const PHONE_SIDEWAYS_QUERY = `(orientation: landscape) and (max-height: ${IMMERSIVE_MAX_HEIGHT_PX}px) and (min-width: 560px) and (max-width: 1023px) and (pointer: coarse)`;

function sidewaysQuery(): MediaQueryList | null {
  try {
    return window.matchMedia(PHONE_SIDEWAYS_QUERY);
  } catch {
    return null;
  }
}

export function usePhoneSideways(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = sidewaysQuery();
      list?.addEventListener("change", onChange);
      return () => list?.removeEventListener("change", onChange);
    },
    () => sidewaysQuery()?.matches ?? false,
    () => false,
  );
}

interface UnseenMessage {
  authorId: string;
  createdAt: string;
}

/**
 * What arrived in the chat while the people had the screen, oldest first:
 * other people's messages after `since`, never a blocked person's.
 */
export function unseenMessages<T extends UnseenMessage>(
  messages: readonly T[],
  input: {
    since: string | null;
    selfId: string | null;
    blocked: ReadonlySet<string>;
  },
): T[] {
  const since = input.since ? Date.parse(input.since) : Number.NEGATIVE_INFINITY;
  return messages.filter(
    (message) =>
      Date.parse(message.createdAt) > since &&
      message.authorId !== input.selfId &&
      !input.blocked.has(message.authorId),
  );
}

/**
 * Who is in the room, one entry a person: a seat held for a tab that just died
 * sits beside the new one for up to 90 s, and it is nobody else. The person
 * keeps the place of their first seat and is drawn from their best one:
 * `rank`'s highest, and the newest when it cannot tell.
 */
export function onePerPerson<T extends { userId?: string }>(
  people: readonly T[],
  rank: (person: T) => number = () => 0,
): T[] {
  const at = new Map<string, number>();
  const listed: T[] = [];
  for (const person of people) {
    const index = person.userId ? at.get(person.userId) : undefined;
    if (index === undefined) {
      if (person.userId) {
        at.set(person.userId, listed.length);
      }
      listed.push(person);
    } else if (rank(person) >= rank(listed[index]!)) {
      listed[index] = person;
    }
  }
  return listed;
}

/**
 * How alive a seat is, for `onePerPerson`: a picture, then sound, then less. A
 * dead tab's last frame stays up for a quarter of a minute with its link gone
 * bad, so a picture counts only while its link is good.
 */
export function seatRank(seat: {
  camera?: boolean;
  connecting: boolean;
  failed?: boolean;
  badLink?: boolean;
}): number {
  return seat.failed
    ? 0
    : seat.connecting
      ? 1
      : seat.camera && !seat.badLink
        ? 3
        : 2;
}
