import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * THE JAM SITE'S TOKEN (runtime flag `jam_site_inbox`, `docs/JAM_SITE.md`).
 *
 * `jam.pqp.gg` loads no auth and the account lives on `pqp.gg`, two origins. For the site to
 * say "a friend sent you a part" the app, which is signed in, hands it a token that can do
 * ONE thing: read the account's Jam inbox (`GET /api/jam-site/inbox`, a list of song titles,
 * first names and states). Nothing else accepts it, and it accepts nothing else: that route is
 * answered before the Bearer resolution (like the public routes), so a Clerk token never
 * reaches it and this one never reaches a route that resolves a session.
 *
 * Stateless: an HMAC over the account and an expiry, with a key derived from the same root as
 * the other capability tokens (`CLERK_SECRET_KEY`, purpose-bound `pqp-jam-site-inbox`, so the
 * playlist tokens and this one can never verify as each other) and no table to keep. The price
 * of statelessness would be no revocation, so a token carries the account's generation
 * (`users.jam_site_token_epoch`) and the read answers only while it is still current: sign-out
 * (from the app or from the site), an operator's block of the publisher and the start of an
 * account deletion bump it, and the read also refuses a deleting or blocked account whatever the
 * generation says. It lives seven days, not one: the person it is for comes back DAYS later to a
 * friend's part, and a shorter life would take the badge from exactly them; the app renews it on
 * every boot. Writes, media and every other route are out of its reach, which is the point of not
 * putting the Clerk session on the site.
 */

export const JAM_SITE_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const PREFIX = "jst1";

interface Claims {
  u: string;
  e: number;
  /** The account's `jam_site_token_epoch` when this was minted: a bump (sign-out, block, deletion) ends it. */
  g: number;
}

function secret(): string | null {
  const raw = process.env.CLERK_SECRET_KEY
    ? process.env.CLERK_SECRET_KEY
    : process.env.DEV_AUTH_BYPASS === "true"
      ? "pqp-dev-jam-site"
      : null;
  return raw ? createHmac("sha256", raw).update("pqp-jam-site-inbox").digest("base64url") : null;
}

function sign(payload: string, key: string): string {
  return createHmac("sha256", key).update(`${PREFIX}.${payload}`).digest("base64url");
}

/** A token for this account, or null when the server has no key (so the feature cannot run). */
export function mintJamSiteToken(
  userId: string,
  epoch: number,
  now: number = Date.now(),
): { token: string; expiresAt: string } | null {
  const key = secret();
  if (!key) {
    return null;
  }
  const expires = now + JAM_SITE_TOKEN_TTL_MS;
  const payload = Buffer.from(JSON.stringify({ u: userId, e: expires, g: epoch } satisfies Claims)).toString("base64url");
  return { token: `${PREFIX}.${payload}.${sign(payload, key)}`, expiresAt: new Date(expires).toISOString() };
}

/** The account and generation a token names, or null for anything malformed, forged or expired. */
export function verifyJamSiteToken(
  token: string | undefined,
  now: number = Date.now(),
): { userId: string; epoch: number } | null {
  const key = secret();
  if (!key || !token) {
    return null;
  }
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== PREFIX) {
    return null;
  }
  const [, payload, signature] = parts as [string, string, string];
  const expected = Buffer.from(sign(payload, key));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    return null;
  }
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Partial<Claims>;
    if (
      typeof claims.u !== "string" ||
      typeof claims.e !== "number" ||
      claims.e <= now ||
      typeof claims.g !== "number" ||
      !Number.isInteger(claims.g)
    ) {
      return null;
    }
    return { userId: claims.u, epoch: claims.g };
  } catch {
    return null;
  }
}

/** `Authorization: Bearer <token>` to the token, or undefined. */
export function bearerOf(header: string | undefined): string | undefined {
  const match = /^Bearer\s+(\S+)$/i.exec(header ?? "");
  return match?.[1];
}
