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
 * of that is no revocation: a copied token reads a person's inbox titles until it expires, so
 * it is thirty days at most, the app renews it on every boot, and a deleted account stops
 * answering at once (the route asks the database). Writes, media and every other route are
 * out of its reach, which is the point of not putting the Clerk session on the site.
 */

export const JAM_SITE_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const PREFIX = "jst1";

interface Claims {
  u: string;
  e: number;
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
  now: number = Date.now(),
): { token: string; expiresAt: string } | null {
  const key = secret();
  if (!key) {
    return null;
  }
  const expires = now + JAM_SITE_TOKEN_TTL_MS;
  const payload = Buffer.from(JSON.stringify({ u: userId, e: expires } satisfies Claims)).toString("base64url");
  return { token: `${PREFIX}.${payload}.${sign(payload, key)}`, expiresAt: new Date(expires).toISOString() };
}

/** The account a token names, or null for anything malformed, forged or expired. */
export function verifyJamSiteToken(token: string | undefined, now: number = Date.now()): string | null {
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
    if (typeof claims.u !== "string" || typeof claims.e !== "number" || claims.e <= now) {
      return null;
    }
    return claims.u;
  } catch {
    return null;
  }
}

/** `Authorization: Bearer <token>` to the token, or undefined. */
export function bearerOf(header: string | undefined): string | undefined {
  const match = /^Bearer\s+(\S+)$/i.exec(header ?? "");
  return match?.[1];
}
