import type { JamSiteSessionResponse } from "@pqp/shared";
import { apiFetch } from "@/lib/api";
import { isDevAuthBypassEnabled } from "@/lib/dev-auth";
import { jamSiteSignedOutUrl } from "@/lib/jam-public-links";
import { forgetSignedIn, jamSiteTokenEpoch, readJamSiteToken, rememberJamSiteToken } from "@/lib/jam-signed-in";

/**
 * The app hands the Jam site its read-only inbox token (`jam_site_inbox`, `docs/JAM_SITE.md`).
 *
 * Asked once per page load for an account that is ready, with the flag on (the caller reads
 * `siteInbox` from `GET /api/jam-public/config`): the answer is written where `jam.pqp.gg` can
 * read it (`lib/jam-signed-in.ts`, "the site's token"). Best effort and silent. A failure costs
 * the site a badge until the next boot, never the app anything, and is not retried in a loop.
 * Signing out takes the token away (`forgetSignedIn`), so a later sign-in in the same page asks again.
 */

let askedFor: string | null = null;
let inFlight: Promise<void> | null = null;

export function ensureJamSiteToken(accountId: string): void {
  if (askedFor === accountId && (inFlight !== null || readJamSiteToken() !== null)) {
    return;
  }
  askedFor = accountId;
  // A sign-out or a different account while this is on its way must not get its answer written: the
  // epoch moves when the token is taken away, `askedFor` when another account asks.
  const epoch = jamSiteTokenEpoch();
  const run = apiFetch<JamSiteSessionResponse>("/api/jam-site/session", { method: "POST" })
    .then((answer) => {
      if (jamSiteTokenEpoch() !== epoch || askedFor !== accountId) {
        return;
      }
      const expires = Date.parse(answer.expiresAt);
      rememberJamSiteToken(answer.token, Number.isFinite(expires) ? expires : Date.now() + 24 * 60 * 60 * 1000);
    })
    .catch(() => {
      // Silent: see above.
    })
    .finally(() => {
      if (inFlight === run) {
        inFlight = null;
      }
    });
  inFlight = run;
}

/**
 * Resolves once the token is where the site reads it, or when asking has ended, or after `maxMs`.
 * Leaving the app for the site is a navigation, and a navigation aborts a request still on its way:
 * a person who goes straight to the site from a fresh sign-in would arrive without the token the
 * badge needs. So a way out waits for this, briefly.
 */
export function jamSiteTokenSettled(maxMs = 1500): Promise<void> {
  if (inFlight === null || readJamSiteToken() !== null) {
    return Promise.resolve();
  }
  return Promise.race([inFlight, new Promise<void>((resolve) => window.setTimeout(resolve, maxMs))]);
}

/**
 * Go to the site, once the token has had its chance to land (see `jamSiteTokenSettled`). It yields a tick
 * first: the effect that asks for the token belongs to a parent and runs after a child's, so a way out
 * decided in the same commit would otherwise read "nothing in flight" and leave before the ask began.
 */
export async function leaveForSite(url: string, options: { replace?: boolean } = {}): Promise<void> {
  await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
  await jamSiteTokenSettled();
  if (options.replace) {
    window.location.replace(url);
  } else {
    window.location.assign(url);
  }
}

/**
 * End every Jam site token of the signed-in account on the server (`POST /api/jam-site/revoke`). Bounded: a server
 * that does not answer in three seconds never keeps somebody from leaving, and the token also ends by itself and at
 * the next sign-out. Called by "Sair" and by the chat app's ordinary sign-out, while the session can still say who.
 */
export async function revokeJamSiteTokens(): Promise<void> {
  try {
    await Promise.race([
      apiFetch("/api/jam-site/revoke", { method: "POST" }),
      new Promise((resolve) => window.setTimeout(resolve, 3000)),
    ]);
  } catch {
    // Signed out anyway.
  }
}

/**
 * "Sair", on the app's origin (the site sends the person here with `?jamout=1`, and jam mode's menu calls it
 * directly): end the site's tokens on the server while the session can still say who is leaving, take every local
 * copy away, sign out of Clerk, and land on the site signed out. Best effort at each step: a server that does not
 * answer in three seconds never keeps somebody from leaving.
 */
export async function signOutOfJam(locale: string | null): Promise<void> {
  await revokeJamSiteTokens();
  forgetSignedIn();
  const home = jamSiteSignedOutUrl(window.location, locale);
  const clerk = (window as unknown as { Clerk?: { signOut?: (options?: { redirectUrl?: string }) => Promise<void> } }).Clerk;
  if (!isDevAuthBypassEnabled() && clerk?.signOut) {
    // Bounded too: a Clerk sign-out that stalls must not keep somebody on a blank screen. The local copies are
    // already gone, so landing on the site is still a sign-out of everything this browser holds for the Jam.
    await Promise.race([
      clerk.signOut({ redirectUrl: home }).catch(() => window.location.replace(home)),
      new Promise((resolve) => window.setTimeout(resolve, 5000)).then(() => window.location.replace(home)),
    ]);
    return;
  }
  window.location.replace(home);
}

/** Test seam: forget that this page load already asked. */
export function resetJamSiteTokenAskForTests(): void {
  askedFor = null;
  inFlight = null;
}
