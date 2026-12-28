import { isHintSeen, rememberHint } from "@/lib/hints";

/**
 * "A Jam tá no {servidor}": one corner card per person per server, telling
 * the members of a server that is in the Jam closed beta that it is, one tap
 * from the Jam (or from making it).
 *
 * Behind the runtime flag `jam_beta_notice` (per server, default off), served
 * as `betaNotice` on `GET /api/jam/config?serverId=`, which the server only
 * ever answers yes to where `jam_channels` is on too. Off, nothing is drawn
 * and nothing is stored.
 *
 * It is the per-server moment BEFORE the public launch. The public launch has
 * its own card, "A Jam abriu" (`lib/jam-announcement.ts`, global
 * `jam_announcement`), and that kit is untouched.
 *
 * WHO. A member of the open server (it is in the account's own server list),
 * looking at it, who is not already in the Jam. What the one button does depends
 * on the person (`jamBetaNoticeAction`): a jam channel they can see is "Abrir a
 * Jam", no channel but the right to create one is "Criar a Jam" (the existing
 * confirmation, no new dialog), and no channel and no right is nothing yet: the
 * card appears for them once a jam channel exists.
 *
 * THE PUBLIC CARD OWNS THE MOMENT. While `jam_announcement` is on (served as
 * `announce`, only ever true beside `jam_public`) this card never shows, for
 * anybody: the beta line ("this server is among the first") is a lie once the
 * Jam is open to everyone, and a person must not be told about the same thing
 * twice in a row. It also waits until that answer has landed, so a card cannot
 * paint for a frame and then be taken back. The reverse needs no rule: a person
 * who saw this card and meets "A Jam abriu" later, with the flags flipped days
 * apart, is being told something else (public songs, no server involved).
 *
 * WHEN. A campaign card in the corner queue (`jamBeta` in `CORNER_HINT_ORDER`),
 * and on top of the queue's own rules (`hint_budget`) it never shows in a call,
 * while sharing or watching a share, in a running app, or over a live party or
 * the watch-now strip. Nor while the arrival strip is up for somebody who just
 * joined (one instruction per screen). Typing only holds its ENTRANCE.
 *
 * ONCE. "Abrir a Jam" / "Criar a Jam", "Agora não", the X and Escape each stamp
 * it for that server, and so does opening the server's jam channel by any
 * route. Painting is not an impression. Per browser,
 * through `lib/hints.ts`, like every campaign card.
 */
export const JAM_BETA_NOTICE_KEY_PREFIX = "pqp:jam-beta-notice-2026-11:";

export function jamBetaNoticeKey(serverId: string): string {
  return `${JAM_BETA_NOTICE_KEY_PREFIX}${serverId}`;
}

/**
 * Closed in this page load. `lib/hints.ts` remembers nothing on localhost, and
 * a card the person just closed must not come straight back on the next render.
 */
const closedThisLoad = new Set<string>();

export function isJamBetaNoticeSeen(
  serverId: string,
  storage?: Pick<Storage, "getItem"> | null,
  persist?: boolean,
): boolean {
  return closedThisLoad.has(serverId) || isHintSeen(jamBetaNoticeKey(serverId), storage, persist);
}

export function rememberJamBetaNotice(
  serverId: string,
  storage?: Pick<Storage, "setItem"> | null,
  persist?: boolean,
): void {
  closedThisLoad.add(serverId);
  rememberHint(jamBetaNoticeKey(serverId), storage, persist);
}

export interface JamBetaNoticeFacts {
  /** `betaNotice` on the open server's jam config (already beside `jam_channels`). */
  betaNotice: boolean;
  /** `jam_channels` is on for the open server (the create row and the wall exist). */
  jamEnabled: boolean;
  /** The jam-public answer has landed (a failed ask is not an answer). */
  publicReady: boolean;
  /** `jam_announcement` is on: the public card owns the moment. */
  publicAnnounce: boolean;
  /** The open server is one of the account's own servers. */
  member: boolean;
  /** The first jam channel the person can see in the open server, if any. */
  jamChannelId: string | null;
  /** The person may create one: the same right "Criar Jam" in the "+" menu needs (MANAGE_CHANNELS). */
  canCreate: boolean;
  /** The open channel is a jam (this one or another). */
  viewingJam: boolean;
  /** Stamped for this server, on this device or in this load. */
  seen: boolean;
  /** Playwright or another driver: never a card. */
  automated: boolean;
  /** Voice is not idle: connecting, connected, reconnecting. */
  inCall: boolean;
  /** Presenting a screen, or somebody else's share is on the stage. */
  sharing: boolean;
  /** Seated in a live app or game session. */
  appRunning: boolean;
  /** A live party or the watch-now strip owns the moment (`campaignsYield`). */
  campaignsYield: boolean;
  /** The arrival strip is up for this server (joined this session). */
  arriving: boolean;
  /**
   * An unanswered "A Jam chegou no {servidor}" notice is up for this server
   * (`lib/jam-beta-approval.ts`). It says the same thing to the person who asked
   * for the Jam, with the same button, so the corner card waits until it is
   * answered: two cards side by side for one message is the bug this fact is for.
   */
  approvalPending: boolean;
  /** The composer has focus or holds a draft. */
  typing: boolean;
  /** The card is on screen already; typing does not take it away. */
  showing: boolean;
}

export type JamBetaNoticeAction =
  | { kind: "open"; channelId: string }
  | { kind: "create" };

/** What the card's one button does, or null when the card must not want the corner. */
export function jamBetaNoticeAction(facts: JamBetaNoticeFacts): JamBetaNoticeAction | null {
  if (
    !facts.betaNotice ||
    !facts.jamEnabled ||
    !facts.publicReady ||
    facts.publicAnnounce ||
    !facts.member ||
    facts.viewingJam ||
    facts.seen ||
    facts.automated ||
    facts.inCall ||
    facts.sharing ||
    facts.appRunning ||
    facts.campaignsYield ||
    facts.arriving ||
    facts.approvalPending
  ) {
    return null;
  }
  if (facts.typing && !facts.showing) {
    return null;
  }
  if (facts.jamChannelId !== null) {
    return { kind: "open", channelId: facts.jamChannelId };
  }
  return facts.canCreate ? { kind: "create" } : null;
}

/**
 * "Abrir a Jam": open the channel and stamp the server only once it opened. The
 * open can reject (a request behind it failed), and a card that had already
 * stamped the server would be gone with nothing opened and nothing to retry
 * from; so a failure stamps nothing, swallows the rejection (nobody awaits
 * this) and leaves the card where it was. Resolves whether it opened.
 */
export async function openJamBetaChannel(
  open: () => Promise<void>,
  stamp: () => void,
): Promise<boolean> {
  try {
    await open();
  } catch {
    return false;
  }
  stamp();
  return true;
}

/** Test seam. */
export function resetJamBetaNoticeForTests(): void {
  closedThisLoad.clear();
}
