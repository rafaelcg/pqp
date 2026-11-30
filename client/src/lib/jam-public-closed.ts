import type { JamPublication } from "@pqp/shared";

/**
 * A public song is closed by the server when its channel stops being open to everybody (it went private, an
 * overwrite or a hidden category hid it: `unpublishJamSongsOfClosedChannels`, `docs/JAM_PUBLIC.md`). The
 * publication then stays `unpublished` with this as its reason, which the starter's read already carries as
 * `removedReason`, so a starter who was offline when it happened can be told when they come back, from a read the
 * song view makes anyway. The string is the server's `CHANNEL_CLOSED_REASON`; `jam-public-closed.test.ts` reads the
 * server's source and fails when the two drift apart.
 */
export const JAM_CHANNEL_CLOSED_REASON = "o canal deixou de ser aberto a todos";

/** Is this the publication of a song its channel took off the public site? */
export function wasClosedWithItsChannel(publication: Pick<JamPublication, "status" | "removedReason"> | null): boolean {
  return publication?.status === "unpublished" && publication.removedReason === JAM_CHANNEL_CLOSED_REASON;
}

const KEY = "pqp:jam-closed-seen:";
const keyOf = (accountId: string, songId: string) => `${KEY}${accountId}:${songId}`;

/** Has this account dismissed the note for this song? */
export function jamClosedNoteSeen(accountId: string, songId: string): boolean {
  try {
    return window.localStorage.getItem(keyOf(accountId, songId)) === "1";
  } catch {
    return false;
  }
}

export function markJamClosedNoteSeen(accountId: string, songId: string): void {
  try {
    window.localStorage.setItem(keyOf(accountId, songId), "1");
  } catch {
    // Storage blocked: the note comes back on the next visit, which is the safe side.
  }
}
