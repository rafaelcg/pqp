import { useSyncExternalStore } from "react";
import { readJamBetaListed } from "@/lib/jam-beta-listed";
import { adoptSignedParam, forgetSignedIn, readJamSiteToken, readSignedIn, type JamSignedIn } from "@/lib/jam-signed-in";
import { endJamSiteToken } from "./api";
import { withLanguage } from "./language";
import { mainOrigin } from "./router";

/**
 * Does the app say this browser is signed in? The public site loads no auth
 * (`docs/JAM_SITE.md`), so this is a HINT the app wrote (`lib/jam-signed-in.ts`:
 * a `.pqp.gg` cookie on the hosted instance, the app's stored copy on a
 * same-origin mount, `?signed=1` on a link from the app). It changes what the
 * site DRAWS (the header, and whether record goes straight on instead of
 * through the account sheet). It grants nothing: the app authorises every
 * request the site hands over, and a stale hint ends on the app's sign-in.
 */

/** Once, at the site's boot, before anything navigates: take a `?signed=1` off the address. */
export function rememberSignedArrival(): void {
  adoptSignedParam();
}

let last: JamSignedIn | null = null;

/** The current hint; the same object while nothing changed, as a store snapshot needs. */
export function currentSignedIn(): JamSignedIn | null {
  const next = readSignedIn();
  if (next === null || last === null ? next === last : next.name === last.name) {
    return last;
  }
  last = next;
  return last;
}

function subscribe(listener: () => void): () => void {
  // Signing in or out in another tab: the cookie and the storage change under this page.
  window.addEventListener("storage", listener);
  window.addEventListener("focus", listener);
  document.addEventListener("visibilitychange", listener);
  return () => {
    window.removeEventListener("storage", listener);
    window.removeEventListener("focus", listener);
    document.removeEventListener("visibilitychange", listener);
  };
}

export function useSignedIn(): JamSignedIn | null {
  return useSyncExternalStore(subscribe, currentSignedIn, () => null);
}

/**
 * Is this browser's account on the Jam beta list? The app writes the fact down when it knows
 * (`lib/jam-beta-listed.ts`), and the site reads it only beside the signed-in hint above: a
 * hint, never a proof, and it only changes which of two things the closed page draws.
 */
export function useJamBetaListed(): boolean {
  return useSyncExternalStore(subscribe, () => currentSignedIn() !== null && readJamBetaListed(), () => false);
}

/** A link to a path of the app, in the language the visitor chose. No attribution: this person has an account. */
export function appHref(path: string): string {
  return withLanguage(`${mainOrigin()}${path}`);
}

/**
 * "Sair" on the site. The token that proves who is leaving ends every token of the account first (a request that
 * outlives this page: `keepalive`), then every local copy goes (the hint cookie, the token cookie, the stored
 * copies), and the person is taken to the app's origin, which signs the account out there and brings them back
 * to the site signed out (`?jamout=1`, `lib/jam-site-session.ts`). If anything in the middle fails the person
 * is still signed out of what the site holds, and the token ends by itself.
 */
export function signOutFromSite(): void {
  const token = readJamSiteToken();
  if (token) {
    endJamSiteToken(token);
  }
  forgetSignedIn();
  window.location.assign(appHref("/app?jamout=1"));
}
