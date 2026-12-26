import type { VoiceParticipant } from "@pqp/shared";

/**
 * AN INVITE COPIED FROM A CALL TAKES THE FRIEND TO THAT CALL.
 *
 * The link itself says nothing new: the server keeps the voice channel beside
 * the invite's code, and `POST /api/invites/:code/join` answers with it when
 * the person who joined may enter it. So everything that already carries a code
 * (sign-up, the age gate, a paste into a dialog, the phone apps) carries this
 * too, and an old link or an old client is unaffected.
 *
 * Two small memories live here.
 *
 * `noteInviteCall` / `takeInviteCall`: every way to redeem a code goes through
 * `joinInvite` and every one ends in App's `refreshAfterJoin`. The channel is
 * handed from the first to the second here, once, instead of through the
 * dialogs in between, none of which has any use for it.
 *
 * `InviteArrival`: what this TAB walked in on, for a reload. The address stops
 * being the invite's the moment the join succeeds, so without it a reload in
 * the middle of the first run forgot that this person was invited (and offered
 * them "create your own room"), and lost the strip that says who is in the call.
 */

const landing = new Map<string, string>();

export function noteInviteCall(serverId: string, channelId: string | null | undefined): void {
  if (channelId) {
    landing.set(serverId, channelId);
  } else {
    landing.delete(serverId);
  }
}

export function takeInviteCall(serverId: string): string | null {
  const channelId = landing.get(serverId) ?? null;
  landing.delete(serverId);
  return channelId;
}

export interface InviteArrival {
  /** Whose tab this is: another account signing in here was not invited. */
  userId: string;
  serverId: string;
  /** The call to offer. Null once they entered it, or put the strip away. */
  channelId: string | null;
}

const KEY = "pqp:invite-arrival";

type SessionLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function session(): SessionLike | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function readInviteArrival(
  userId: string,
  storage: SessionLike | null = session(),
): InviteArrival | null {
  try {
    const value = JSON.parse(storage?.getItem(KEY) ?? "null") as Partial<InviteArrival> | null;
    if (!value || value.userId !== userId || typeof value.serverId !== "string") {
      return null;
    }
    return {
      userId,
      serverId: value.serverId,
      channelId: typeof value.channelId === "string" ? value.channelId : null,
    };
  } catch {
    return null;
  }
}

export function writeInviteArrival(
  arrival: InviteArrival,
  storage: SessionLike | null = session(),
): void {
  try {
    storage?.setItem(KEY, JSON.stringify(arrival));
  } catch {
    // Storage is off: a reload lands on the channel, without the strip.
  }
}

/** The people already inside, once each, without the reader's other devices. */
export function peopleInCall(
  roster: readonly VoiceParticipant[] | undefined,
  selfUserId: string | null,
): VoiceParticipant[] {
  const seen = new Set<string>(selfUserId ? [selfUserId] : []);
  return (roster ?? []).filter((one) => {
    if (seen.has(one.userId)) {
      return false;
    }
    seen.add(one.userId);
    return true;
  });
}
