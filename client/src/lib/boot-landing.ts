/**
 * Where a bare `/app` landed last time, so the next one can read ahead.
 *
 * A reload of a channel names its ids in the address and `prefetchBootReads`
 * starts both reads with `/api/me`. A bare `/app` (the desktop shell, the
 * installed app, a bookmark) names nothing, so `me`, `servers`, `channels` and
 * `messages` ran one after another. Remembering what the boot picked is enough
 * to start the last two at the same time as the first.
 *
 * It is only a guess about which requests to make. The boot still picks the
 * landing from this account's own server and channel lists, and a read ahead
 * is only used when the boot asks for that exact id. So a deleted, hidden or
 * somebody else's channel costs one refused request and shows nothing. The
 * server checks access on every one of these reads.
 */

export const BOOT_LANDING_KEY = "pqp:boot-landing";

export interface BootLanding {
  serverId: string;
  channelId: string;
}

/** `accountId` is the Clerk user when there is one, so another account skips the guess. */
export function rememberBootLanding(
  accountId: string | null,
  landing: BootLanding | null,
): void {
  try {
    if (landing) {
      localStorage.setItem(
        BOOT_LANDING_KEY,
        JSON.stringify({ accountId, ...landing }),
      );
    } else {
      localStorage.removeItem(BOOT_LANDING_KEY);
    }
  } catch {
    // Storage denied or full: the next boot just asks in order.
  }
}

/** The guess for this address, or null. Only the bare app address has one. */
export function readBootLanding(
  pathname: string,
  accountId: string | null,
): BootLanding | null {
  if (pathname !== "/app" && pathname !== "/app/") {
    return null;
  }
  try {
    const stored = JSON.parse(
      localStorage.getItem(BOOT_LANDING_KEY) ?? "null",
    ) as Partial<BootLanding & { accountId: string | null }> | null;
    if (
      !stored ||
      stored.accountId !== accountId ||
      typeof stored.serverId !== "string" ||
      typeof stored.channelId !== "string"
    ) {
      return null;
    }
    return { serverId: stored.serverId, channelId: stored.channelId };
  } catch {
    return null;
  }
}
