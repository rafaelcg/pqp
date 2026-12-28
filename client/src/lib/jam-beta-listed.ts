/**
 * "This browser's account is on the Jam beta list", as a hint the public jam
 * site can read (`docs/JAM_BETA.md`).
 *
 * The closed site (`jam.pqp.gg`) loads no auth, so it cannot ask the API
 * whether somebody is on the list. The app KNOWS, so it writes the fact down
 * where the site can read it, the same two carriers as the signed-in hint
 * (`lib/jam-signed-in.ts`, whose rules and limits this shares): a `.pqp.gg`
 * cookie on the hosted instance, and the app's own `localStorage` on a
 * same-origin mount.
 *
 * It grants nothing and carries nothing: a boolean. A hint that is wrong (a
 * copied cookie, another account in the same browser) costs a chip that says
 * "Tu tá na lista" where a button was, and the button is one tap away on the
 * app. The site reads it only beside the signed-in hint, so it is never
 * shown to somebody the browser does not think is signed in, and it goes
 * with the session (`forgetSignedIn`).
 */

export const JAM_BETA_LISTED_COOKIE = "pqp_jam_beta";
export const JAM_BETA_LISTED_KEY = "pqp:jam-beta-listed";
const TTL_MS = 30 * 24 * 60 * 60 * 1000;

function local(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** `.pqp.gg` for the hosted instance (the site and the app are two origins there), else a host-only cookie. */
function cookieDomain(hostname: string): string | null {
  const host = hostname.toLowerCase();
  return host === "pqp.gg" || host.endsWith(".pqp.gg") ? ".pqp.gg" : null;
}

function attributes(hostname: string, secure: boolean, maxAgeSeconds: number): string {
  const domain = cookieDomain(hostname);
  return `Path=/; Max-Age=${maxAgeSeconds}; SameSite=Lax${domain ? `; Domain=${domain}` : ""}${secure ? "; Secure" : ""}`;
}

/** The `document.cookie` assignment that records the hint. */
export function listedCookie(hostname: string, secure: boolean): string {
  return `${JAM_BETA_LISTED_COOKIE}=1; ${attributes(hostname, secure, Math.floor(TTL_MS / 1000))}`;
}

/** The one that removes it. */
export function clearedListedCookie(hostname: string, secure: boolean): string {
  return `${JAM_BETA_LISTED_COOKIE}=; ${attributes(hostname, secure, 0)}`;
}

/** Is the hint in a `document.cookie` string? */
export function listedInCookieHeader(header: string | null | undefined): boolean {
  if (!header) {
    return false;
  }
  return header.split(";").some((part) => part.trim() === `${JAM_BETA_LISTED_COOKIE}=1`);
}

/** The app, with the answer in hand: this account is on the list. */
export function markJamBetaListed(): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    local()?.setItem(JAM_BETA_LISTED_KEY, String(Date.now()));
  } catch {
    // Storage denied: the cookie still carries it.
  }
  try {
    document.cookie = listedCookie(window.location.hostname, window.location.protocol === "https:");
  } catch {
    // Cookies denied: the stored copy remains.
  }
}

/** The account is not on the list (or the session ended): take the hint away everywhere. */
export function forgetJamBetaListed(): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    local()?.removeItem(JAM_BETA_LISTED_KEY);
  } catch {
    // Nothing to do.
  }
  try {
    document.cookie = clearedListedCookie(window.location.hostname, window.location.protocol === "https:");
  } catch {
    // Nothing to do.
  }
}

/** What the site knows: the cookie, else the stored copy (same origin), if it is not past its thirty days. */
export function readJamBetaListed(now: number = Date.now()): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  try {
    if (listedInCookieHeader(document.cookie)) {
      return true;
    }
  } catch {
    // Fall through to the stored copy.
  }
  try {
    const stored = Number(local()?.getItem(JAM_BETA_LISTED_KEY));
    return Number.isFinite(stored) && stored > 0 && now - stored <= TTL_MS && stored <= now + 60_000;
  } catch {
    return false;
  }
}
