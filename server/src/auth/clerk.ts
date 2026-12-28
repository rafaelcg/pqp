import { createClerkClient, verifyToken } from "@clerk/backend";
import {
  DEV_AUTH_TOKEN,
  emailDomainOf,
  normalizeEmailDomain,
} from "@pqp/shared";
import {
  findSignInUser,
  looksLikeEmailAddress,
  placeholderDisplayName,
  storeEmailDomains,
  upsertUser,
} from "../services/users.js";
import { getAgeGateStatus, type AgeGateStatus } from "../services/age-gate.js";
import {
  assertLoadTestAuthConfig,
  isLoadTestAuthEnabled,
  loadTestIdentity,
} from "./load-test.js";
import {
  CHARACTER_TOKEN_PREFIX,
  isCharacterAccountsEnabled,
  resolveCharacterToken,
} from "../services/characters.js";
import { assertMayJoinLookup, type DbUser } from "../db.js";
import {
  isBusEnabled,
  publishToCluster,
  subscribeToCluster,
} from "../lib/bus.js";
import { isEnabled } from "../lib/flags.js";
import { HttpError } from "../lib/http.js";
import { logEvent } from "../lib/log.js";
import { forEachAuthenticatedSocket } from "../ws/sockets.js";
import {
  createProfileRefresher,
  type AuthProfileStats,
  type RefreshResult,
} from "./profile-refresh.js";

const clerk = createClerkClient({
  secretKey: process.env.CLERK_SECRET_KEY,
});

export interface AuthUser {
  clerkId: string;
  displayName: string;
  avatarUrl: string | null;
  /**
   * Domains of every *verified* email on the Clerk account, deduped and sorted.
   * Drives SSO domain joins, so an unverified address must never reach it —
   * see `verifiedEmailDomains`.
   *
   * Optional, and absent means the empty set: the default has to be the one
   * that grants nothing, so a caller that forgets this field fails closed.
   */
  emailDomains?: string[];
}

export { DEV_AUTH_TOKEN };

/** Clerk's own user ids. Bypass and character rows use other prefixes. */
export function isClerkUserId(clerkId: string): boolean {
  return clerkId.startsWith("user_");
}

/**
 * One-shot ticket that lets the desktop shell adopt a session the user
 * already finished in their system browser.
 *
 * Ninety seconds is long enough to hop back to Electron and short enough
 * that a leaked URL is stale. Clerk's default is 30 days; do not use that.
 */
export const DESKTOP_HANDOFF_TTL_SECONDS = 90;

export async function createDesktopSignInToken(
  clerkId: string,
): Promise<string> {
  const response = await clerk.signInTokens.createSignInToken({
    userId: clerkId,
    expiresInSeconds: DESKTOP_HANDOFF_TTL_SECONDS,
  });
  if (!response.token) {
    throw new Error("Clerk did not return a sign-in token");
  }
  return response.token;
}

let warnedAboutBypassInProd = false;

/**
 * The bypass mints a session for a fixed public token, so it must never be
 * reachable on a production deploy — a copied `.env` would otherwise hand every
 * visitor the same account. Refusing at boot is louder than refusing per
 * request, so `assertAuthConfig` runs from the entrypoint too.
 */
export function isDevAuthBypassEnabled(): boolean {
  if (process.env.DEV_AUTH_BYPASS !== "true") {
    return false;
  }
  if (process.env.NODE_ENV === "production") {
    if (!warnedAboutBypassInProd) {
      warnedAboutBypassInProd = true;
      console.error(
        "[auth] DEV_AUTH_BYPASS=true ignored because NODE_ENV=production",
      );
    }
    return false;
  }
  return true;
}

export function assertAuthConfig(): void {
  assertLoadTestAuthConfig();
  if (
    process.env.DEV_AUTH_BYPASS === "true" &&
    process.env.NODE_ENV === "production"
  ) {
    throw new Error(
      "DEV_AUTH_BYPASS=true is not allowed when NODE_ENV=production. " +
        "Remove it from the deploy environment.",
    );
  }
  if (!isDevAuthBypassEnabled() && !process.env.CLERK_SECRET_KEY) {
    throw new Error(
      "CLERK_SECRET_KEY is required (or set DEV_AUTH_BYPASS=true for local development).",
    );
  }
}

function getAuthorizedParties(): string[] | undefined {
  const raw = process.env.CLERK_AUTHORIZED_PARTIES;
  if (!raw) {
    return undefined;
  }
  const parties = raw
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  return parties.length > 0 ? parties : undefined;
}

/**
 * Clerk profile lookups are a network round trip, and one would otherwise run
 * on *every* authenticated request. The JWT already proves identity, so the
 * profile is only needed to fill in display name / avatar; cache it briefly.
 */
const PROFILE_TTL_MS = 5 * 60_000;
const profileCache = new Map<string, { user: AuthUser; expiresAt: number }>();
const profileInflight = new Map<string, Promise<AuthUser | null>>();

export function clearAuthCaches(): void {
  profileCache.clear();
  profileInflight.clear();
  userCache.clear();
  userInflight.clear();
  knownInflight.clear();
  confirmInflight.clear();
  profileRefresher.clear();
  answeredFromAccount = 0;
  goneAfterAnswer = 0;
  evictionGeneration.clear();
  evictionInFlightCount.clear();
  evictionExpiresAt.clear();
}

/**
 * Drop expired entries from both caches.
 *
 * Neither map ever shrank on its own: an expired entry is read through and
 * overwritten on the owner's next request, and deleted only on a profile edit —
 * so an account that signs in once and never returns stays resident forever.
 * Measured at roughly 730 bytes per account, which is ~73MB per 100k distinct
 * users, held for the life of a process that `fly.toml` deliberately never
 * restarts (`auto_stop_machines = "off"`). That is a slow leak whose size is
 * the total number of people who ever signed in, not the number online.
 *
 * Called from the existing 60s sweep timer rather than on a timer of its own,
 * and iterating both maps is cheap next to the request that populated them.
 */
export function sweepAuthCaches(now = Date.now()): void {
  for (const [key, entry] of profileCache) {
    if (entry.expiresAt <= now) {
      profileCache.delete(key);
    }
  }
  for (const [key, entry] of userCache) {
    if (entry.expiresAt <= now) {
      userCache.delete(key);
    }
  }
  // Bounded the way `evictionGeneration`'s own doc comment describes: a
  // tombstone whose clock has started (nothing left in flight for that id)
  // and whose TTL has passed. One that is still mid-lookup is never touched
  // here regardless of `now`.
  sweepEvictionGenerations(now);
}

/** Test helper: how many entries each cache is holding. */
export function authCacheSizes(): { profiles: number; users: number } {
  return { profiles: profileCache.size, users: userCache.size };
}

/** Domains the dev-bypass account should present as verified. Dev only. */
function devEmailDomains(): string[] {
  const raw = process.env.DEV_AUTH_EMAIL_DOMAINS;
  if (!raw) {
    return [];
  }
  const domains = raw
    .split(",")
    .map((value) => normalizeEmailDomain(value))
    .filter((value): value is string => value !== null);
  return [...new Set(domains)].sort();
}

/**
 * The domains of the account's verified emails, deduped and sorted.
 *
 * The `status === "verified"` test is the whole security boundary for SSO
 * domain joins: Clerk will happily hold an address nobody proved control of,
 * and trusting one would let anyone type `someone@acme.com` into their profile
 * and walk into Acme's private server.
 */
function verifiedEmailDomains(
  emails: readonly {
    emailAddress: string;
    verification: { status: string } | null;
  }[],
): string[] {
  const domains = new Set<string>();
  for (const email of emails) {
    if (email.verification?.status !== "verified") {
      continue;
    }
    const domain = emailDomainOf(email.emailAddress);
    if (domain) {
      domains.add(domain);
    }
  }
  return [...domains].sort();
}

/**
 * The public name for a Clerk profile. AN EMAIL ADDRESS IS NEVER ONE.
 *
 * This chain used to end `?? user.primaryEmailAddress?.emailAddress ?? "User"`,
 * and a Clerk account with no name set — which is every account created by
 * "continue with email", so the common case — fell straight through to the
 * address. It was then rendered as the author of every message and as the label
 * in the voice roster, written into `users.display_name`, and slugified into the
 * handle other people type to mention them. One missing field published the
 * address to everyone who could see the channel.
 *
 * So the email is not the last resort, it is not a resort at all: it is off the
 * chain entirely, and `looksLikeEmailAddress` additionally screens the two
 * candidates that remain. Screening those matters more than it looks —
 * `fullName` is whatever the identity provider put in `firstName`/`lastName`,
 * and a SAML connection that maps the address into one of them would reintroduce
 * exactly this bug through a field nobody was watching.
 *
 * `emailDomains` still carries the *domain* of each verified address, which is
 * what SSO joining runs on and what the privacy policy describes. That is the
 * line: the domain is a group the account belongs to, the local part is who
 * they are.
 */
function publicDisplayName(
  clerkId: string,
  candidates: readonly (string | null | undefined)[],
): string {
  for (const candidate of candidates) {
    const trimmed = candidate?.trim();
    if (trimmed && !looksLikeEmailAddress(trimmed)) {
      return trimmed;
    }
  }
  return placeholderDisplayName(clerkId);
}

/** What we keep of a Clerk user. */
function toProfile(
  clerkId: string,
  user: Awaited<ReturnType<typeof clerk.users.getUser>>,
): AuthUser {
  return {
    clerkId,
    displayName: publicDisplayName(clerkId, [user.fullName, user.username]),
    avatarUrl: user.imageUrl ?? null,
    emailDomains: verifiedEmailDomains(user.emailAddresses),
  };
}

async function loadProfile(clerkId: string): Promise<AuthUser | null> {
  const cached = profileCache.get(clerkId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.user;
  }

  const existing = profileInflight.get(clerkId);
  if (existing) {
    return existing;
  }

  // Snapshot before the `await` below — see `evictionGeneration`'s doc
  // comment. An eviction that lands while this lookup is in flight must not
  // be undone by this lookup's own completion, and its tombstone must not
  // expire while this lookup is still the reason it needs to hold.
  const startGeneration = currentEvictionGeneration(clerkId);
  beginEvictionLookup(clerkId);
  const request = (async () => {
    try {
      const profile = toProfile(clerkId, await clerk.users.getUser(clerkId));
      if (currentEvictionGeneration(clerkId) === startGeneration) {
        profileCache.set(clerkId, {
          user: profile,
          expiresAt: Date.now() + PROFILE_TTL_MS,
        });
      }
      return profile;
    } catch (error) {
      console.error("[auth] Clerk profile lookup failed:", error);
      // The token verified, so the identity is real — keep an existing session
      // alive through a Clerk blip. But never invent a profile for someone we
      // have never seen: upsertUser would create their account permanently
      // carrying the placeholder name, with a username derived from it.
      return cached?.user ?? null;
    } finally {
      profileInflight.delete(clerkId);
      endEvictionLookup(clerkId);
    }
  })();

  profileInflight.set(clerkId, request);
  return request;
}

/**
 * The DB row for a Clerk id. Cached because `resolveAuthUser` runs on every
 * request and would otherwise issue an UPDATE each time.
 *
 * 60s rather than the 30s this held before 2026-09-13: `upsertUser` (in
 * services/users.ts) now skips the UPDATE outright when nothing it would
 * write actually differs, so what a longer TTL buys here is fewer of
 * *those* no-op round trips too, not fresher data — a new avatar or a newly
 * verified email domain still lands within one TTL window either way, same
 * bound this cache always had.
 */
const USER_TTL_MS = 60_000;
const userCache = new Map<string, { user: DbUser; expiresAt: number }>();
const userInflight = new Map<string, { request: Promise<DbUser>; startedAt: number }>();

/**
 * Called after a profile write so the next request sees fresh data.
 *
 * SINGLE-INSTANCE this was always enough: `userCache` lives on the process
 * that just wrote the row. On two instances it is not — the write happens on
 * whichever one served the request, and a sibling instance goes on serving the
 * stale `DbUser` row (old display name, old avatar) for up to `USER_TTL_MS`
 * with nothing on its side ever telling it to look again. So this both clears
 * the local entry (unchanged behaviour) and, with a transport installed,
 * relays the same invalidation to every other instance.
 */
export function invalidateUserCache(clerkId: string): void {
  userCache.delete(clerkId);
  if (isBusEnabled()) {
    publishToCluster(AUTH_INVALIDATE_TOPIC, { clerkId });
  }
}

/**
 * Bumped every time `forgetAuthUser` runs for an identity — a local call, or
 * an `auth.evictUser` frame from another instance applying here.
 *
 * Deleting a map entry does not cancel a promise already in flight: a
 * `loadProfile`/`resolveDbUser` call that started before the eviction can
 * still be sitting on an `await` to Clerk or Postgres when it lands, and
 * without this guard its `.then()` would write straight back into the cache
 * entry the eviction just cleared — or, for `resolveDbUser`, its `upsertUser`
 * would have already recreated the row `DELETE FROM users` just removed by
 * the time anyone checks. `loadProfile`/`resolveDbUser` snapshot the
 * generation before starting their async work (via `beginEvictionLookup`)
 * and refuse to cache a result whose generation has since moved — they still
 * return the answer to the one caller waiting on that particular promise,
 * since the lookup itself was genuinely valid when it started; what they
 * refuse is repopulating a cache entry for everyone after. (Farol review of
 * #603.)
 *
 * WHY THIS CANNOT USE A PLAIN TTL. A first pass expired entries after
 * `PROFILE_TTL_MS` (5 minutes) like `profileCache`/`userCache` do, and a
 * second review caught what that TTL actually meant: a Clerk or Postgres
 * completion slow enough to outlive it would find its tombstone already
 * gone, read the generation back as the pre-eviction value, and repopulate
 * the cache anyway — the exact write this map exists to refuse. A second pass
 * removed the sweep entirely — correct for the race, but then a THIRD review
 * caught the cost: an entry every account this process has ever terminated
 * holds forever is still a live, if slower, version of the same unbounded
 * growth `sweepAuthCaches`'s own doc comment already flags for the two
 * caches above.
 *
 * So the tombstone's clock does not start at eviction — it starts once
 * nothing is still in flight for that identity. `evictionInFlightCount`
 * tracks how many `loadProfile`/`resolveDbUser` calls are currently running
 * per clerk id (`beginEvictionLookup`/`endEvictionLookup`, called around the
 * same async work the generation snapshot brackets); `evictionExpiresAt`
 * holds a sweep-eligible timestamp ONLY while that count is zero, cleared the
 * instant a new lookup starts. `sweepAuthCaches` (the same 60s timer that
 * sweeps the two caches above) drops a generation entry once its expiry has
 * both been set and passed — never while anything for that id is still
 * running, however long that turns out to take. `EVICTION_TOMBSTONE_MAX_ENTRIES`
 * is a backstop under that, not the primary bound: a volume of terminations
 * that could realistically hit it is not a shape this product has, but an
 * unconditional cap costs nothing to have anyway.
 */
/** Exported for `clerk-eviction-race.test.ts`, so the test that pins the
 *  sweep boundary does not hardcode a duplicate of this number. */
export const EVICTION_TOMBSTONE_TTL_MS = 15 * 60_000;
const EVICTION_TOMBSTONE_MAX_ENTRIES = 10_000;

const evictionGeneration = new Map<string, number>();
/** How many lookups are currently in flight for this identity — see the doc
 *  comment on `evictionGeneration` above. */
const evictionInFlightCount = new Map<string, number>();
/** When a tombstone with nothing left in flight becomes sweep-eligible.
 *  Absent while a lookup is running for that id (the clock has not started)
 *  or while the identity has no tombstone at all. */
const evictionExpiresAt = new Map<string, number>();

function bumpEvictionGeneration(clerkId: string): void {
  evictionGeneration.set(clerkId, (evictionGeneration.get(clerkId) ?? 0) + 1);
  if ((evictionInFlightCount.get(clerkId) ?? 0) === 0) {
    scheduleTombstoneExpiry(clerkId);
  }
  // Else: something is still in flight for this id. `endEvictionLookup`
  // starts the clock once it (and everything else running right now for
  // this id) finishes.
}

function scheduleTombstoneExpiry(clerkId: string): void {
  // Re-inserts the key, which is what keeps `enforceTombstoneCap`'s
  // insertion-order eviction tracking recency well enough for a backstop
  // that is not expected to ever actually trigger.
  evictionExpiresAt.delete(clerkId);
  evictionExpiresAt.set(clerkId, Date.now() + EVICTION_TOMBSTONE_TTL_MS);
  enforceTombstoneCap();
}

function enforceTombstoneCap(): void {
  while (evictionGeneration.size > EVICTION_TOMBSTONE_MAX_ENTRIES) {
    // Oldest sweep-eligible entry first. An id with nothing in
    // `evictionExpiresAt` yet (still in flight) is never a candidate here.
    const oldest = evictionExpiresAt.keys().next();
    if (oldest.done) {
      break; // Every remaining tombstone still has a lookup in flight.
    }
    evictionGeneration.delete(oldest.value);
    evictionExpiresAt.delete(oldest.value);
  }
}

function currentEvictionGeneration(clerkId: string): number {
  return evictionGeneration.get(clerkId) ?? 0;
}

/**
 * Call immediately before starting a Clerk/Postgres lookup whose completion
 * will (if the generation has not moved by then) write into
 * `profileCache`/`userCache`. Pairs with `endEvictionLookup` in that
 * lookup's `finally`.
 */
function beginEvictionLookup(clerkId: string): void {
  evictionInFlightCount.set(
    clerkId,
    (evictionInFlightCount.get(clerkId) ?? 0) + 1,
  );
  // A lookup just started: any tombstone for this id must not expire under
  // it, whether or not it existed already.
  evictionExpiresAt.delete(clerkId);
}

function endEvictionLookup(clerkId: string): void {
  const remaining = (evictionInFlightCount.get(clerkId) ?? 1) - 1;
  if (remaining > 0) {
    evictionInFlightCount.set(clerkId, remaining);
    return;
  }
  evictionInFlightCount.delete(clerkId);
  if (evictionGeneration.has(clerkId)) {
    // Nothing left in flight for this id — the tombstone's clock starts now.
    scheduleTombstoneExpiry(clerkId);
  }
}

function sweepEvictionGenerations(now: number): void {
  for (const [clerkId, expiresAt] of evictionExpiresAt) {
    if (expiresAt <= now) {
      evictionExpiresAt.delete(clerkId);
      evictionGeneration.delete(clerkId);
    }
  }
}

/** Test-only: how many identities currently hold an eviction tombstone. */
export function evictionTombstoneCount(): number {
  return evictionGeneration.size;
}

/**
 * Drop *every* cached trace of an identity — the DB row and the Clerk profile
 * — ON THIS INSTANCE ONLY. See `evictUserAcrossCluster` for the version that
 * also closes sockets and reaches every other instance; this local half is
 * what that function (and this file's own Clerk-deletion cleanup below) build
 * on.
 *
 * `invalidateUserCache` is not enough for a deleted account: `profileCache`
 * holds a display name and avatar for up to five minutes, and `loadProfile`
 * deliberately falls back to that cached copy when a Clerk lookup fails. A
 * deleted Clerk user *is* a failing lookup, so without this the account keeps
 * authenticating from cache for the rest of the TTL — and `resolveDbUser` would
 * then call `upsertUser` and recreate the row we just deleted.
 */
export function forgetAuthUser(clerkId: string): void {
  profileCache.delete(clerkId);
  profileInflight.delete(clerkId);
  userCache.delete(clerkId);
  userInflight.delete(clerkId);
  knownInflight.delete(clerkId);
  confirmInflight.delete(clerkId);
  profileRefresher.forget(clerkId);
  bumpEvictionGeneration(clerkId);
}

// ------------------------------------------------------------ cluster bus
//
// Account termination has to reach every instance, not just the one that
// handled the HTTP request: a WebSocket authenticates once at connect and
// never re-checks, so a socket held open on a SIBLING instance would keep
// delivering message bodies to a deleted account until it happened to drop,
// and that instance's own `userCache`/`profileCache` would keep authenticating
// the identity from cache — `upsertUser` can even recreate the row `DELETE FROM
// users` just removed. See pitfalls (1)/(2) in the audit this closes.
//
// Same rules as every other cluster-bus handler in this codebase (`ws/chat.ts`):
// inert with no transport installed, subscriptions registered at import time
// regardless, and a handler calls the *local* half only — `bus.ts`'s origin
// guard is what stops the instance that published a frame from ever running
// its own subscriber.
//
// NOT DURABLE, ON PURPOSE, LIKE EVERY OTHER TOPIC ON THIS BUS. `bus.ts`
// documents `publishToCluster` as fire-and-forget with no delivery guarantee —
// a sibling that is mid-reconnect to Postgres when this frame is published
// never sees it, same as a `chat.broadcast` or an `EVICT_TOPIC` channel
// eviction published during that same window. A Farol review of this file
// flagged that gap as HIGH and asked for a durable outbox with retry or
// reconciliation; that would be a real feature (a persisted eviction log, a
// sweep to replay missed ones) and a bigger, more invasive change than the
// audit this file closes asked for, applied to every bus topic rather than
// this one alone — tracked as a follow-up rather than built here. What IS in
// scope, and done: `evictionGeneration` below closes the narrower, concrete
// race Farol's other two findings pointed at, where a lookup already in
// flight when a (successfully delivered) eviction frame arrives could
// otherwise complete afterward and undo it.

const AUTH_EVICT_TOPIC = "auth.evictUser";
const AUTH_INVALIDATE_TOPIC = "auth.invalidateUser";

/**
 * The close code + reason used everywhere an account's own sockets are torn
 * down because the account itself is gone — one constant so the local path
 * and the cluster relay can never drift onto different wire values.
 */
const ACCOUNT_TERMINATED_CLOSE_CODE = 4003;
const ACCOUNT_TERMINATED_CLOSE_REASON = "account deleted";

/** How many `auth.evictUser` / `auth.invalidateUser` frames from OTHER
 *  instances this process has applied. Proof the relay actually runs — see
 *  pitfall 12 in CLAUDE.md, where a cluster-gated code path shipped and was
 *  never once exercised because nothing counted it. */
let clusterEvictionsApplied = 0;
let clusterInvalidationsApplied = 0;

/** Test-only visibility into the counters above. */
export function authClusterRelayCounts(): {
  evictions: number;
  invalidations: number;
} {
  return {
    evictions: clusterEvictionsApplied,
    invalidations: clusterInvalidationsApplied,
  };
}

/**
 * The half that runs on EVERY instance holding this account's sockets: drop
 * every cache trace (same as `forgetAuthUser`) and close every socket
 * authenticated as this user, with the same close code the local termination
 * path has always used.
 */
function evictUserLocally(userId: string, clerkId: string): void {
  forgetAuthUser(clerkId);
  forEachAuthenticatedSocket((socket, user) => {
    if (user.id === userId) {
      socket.close(ACCOUNT_TERMINATED_CLOSE_CODE, ACCOUNT_TERMINATED_CLOSE_REASON);
    }
  });
}

/**
 * Terminate an account everywhere it might be holding a live connection.
 * Call this from a termination path instead of `forgetAuthUser` plus a bare
 * `forEachAuthenticatedSocket` loop — that pair only ever reached the instance
 * that took the HTTP request. `reason` is for the log line below, not the
 * wire: what the client sees over the socket is always
 * `ACCOUNT_TERMINATED_CLOSE_REASON`, on this instance and on every other one.
 */
export function evictUserAcrossCluster(
  userId: string,
  clerkId: string,
  reason: string,
): void {
  evictUserLocally(userId, clerkId);
  if (isBusEnabled()) {
    publishToCluster(AUTH_EVICT_TOPIC, { userId, clerkId, reason });
  }
}

function asRecord(data: unknown): Record<string, unknown> | null {
  return typeof data === "object" && data !== null
    ? (data as Record<string, unknown>)
    : null;
}

subscribeToCluster(AUTH_EVICT_TOPIC, (data) => {
  const frame = asRecord(data);
  const userId = frame && typeof frame.userId === "string" ? frame.userId : null;
  const clerkId =
    frame && typeof frame.clerkId === "string" ? frame.clerkId : null;
  if (!userId || !clerkId) {
    return;
  }
  evictUserLocally(userId, clerkId);
  clusterEvictionsApplied += 1;
  const reason =
    frame && typeof frame.reason === "string" ? frame.reason : "unknown";
  console.warn(
    `[auth] cluster evict applied for user ${userId} (reason: ${reason})`,
  );
});

subscribeToCluster(AUTH_INVALIDATE_TOPIC, (data) => {
  const frame = asRecord(data);
  const clerkId =
    frame && typeof frame.clerkId === "string" ? frame.clerkId : null;
  if (!clerkId) {
    return;
  }
  userCache.delete(clerkId);
  clusterInvalidationsApplied += 1;
});

/** A Clerk user id that no longer exists there — see `deleteClerkUser`. */
export class ClerkUserGoneError extends Error {}

/**
 * Delete the identity at Clerk. This is the half of account deletion that
 * cannot be rolled back and cannot be done from SQL.
 *
 * Treated as *success* when Clerk answers 404: the only way to reach that state
 * is that the user is already gone (a retry, the sweeper, or the person
 * deleting themselves from Clerk's own account portal first), and the caller's
 * job is to make the account absent, not to have been the one who removed it.
 * Making a retry fail here is what would strand a half-deleted account forever.
 *
 * A dev-bypass identity has no Clerk user at all and is skipped, so local
 * development can exercise the whole flow without a Clerk secret key.
 */
export async function deleteClerkUser(clerkId: string): Promise<void> {
  if (isDevAuthBypassEnabled() && clerkId.startsWith("dev_local_user")) {
    forgetAuthUser(clerkId);
    return;
  }
  try {
    await clerk.users.deleteUser(clerkId);
  } catch (error) {
    if (isClerkNotFound(error)) {
      forgetAuthUser(clerkId);
      return;
    }
    throw error;
  }
  forgetAuthUser(clerkId);
}

/**
 * Clerk's SDK throws its own error shape rather than an HTTP status, and the
 * shape has changed across major versions — so this reads defensively and
 * treats anything it cannot recognise as "not a 404", which fails closed: an
 * unrecognised error aborts the deletion instead of silently pretending the
 * Clerk user was already gone.
 */
function isClerkNotFound(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const status = (error as { status?: unknown }).status;
  return status === 404;
}

async function resolveDbUser(auth: AuthUser): Promise<DbUser> {
  const cached = userCache.get(auth.clerkId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.user;
  }

  const existing = userInflight.get(auth.clerkId);
  if (existing) {
    assertMayJoinLookup(existing.startedAt);
    return existing.request;
  }

  // Same guard as `loadProfile`, and the sharper half of it: without this an
  // `upsertUser` that was already running when an eviction landed would
  // repopulate `userCache` with the row it just fetched/wrote, for every
  // caller after this one — not just answer the one request that started it.
  const startGeneration = currentEvictionGeneration(auth.clerkId);
  beginEvictionLookup(auth.clerkId);
  const request = upsertUser(auth)
    .then((user) => {
      if (currentEvictionGeneration(auth.clerkId) === startGeneration) {
        userCache.set(auth.clerkId, {
          user,
          expiresAt: Date.now() + USER_TTL_MS,
        });
      }
      return user;
    })
    .finally(() => {
      userInflight.delete(auth.clerkId);
      endEvictionLookup(auth.clerkId);
    });

  userInflight.set(auth.clerkId, { request, startedAt: Date.now() });
  return request;
}

// ------------------------------------------- answering before Clerk does
//
// Runtime flag `auth_profile_background_refresh`. Every five minutes, and for
// everybody at once after a restart, `loadProfile` holds a request for as long
// as Clerk takes to answer. For somebody who already has an account the answer
// is hardly used: `upsertUser` takes from it a missing avatar and the verified
// email domains, never the name. So with the flag on that person is answered
// from their own row at once, and Clerk is asked behind them.
//
// WHAT KEEPS THAT SAFE. Change one of these and read the others again.
//  1. The token is verified first, every time. Nothing here runs without it.
//  2. Nobody is created or restored. No usable row (none, or one stamped for
//     deletion) means today's path: wait for Clerk. The refresh only ever
//     UPDATEs, so it cannot bring a deleted row back.
//  3. An evicted identity (deleted here, on a sibling, or gone at Clerk) has a
//     tombstone, and while it has one it only gets today's path.
//  4. Clerk answering 404 to a refresh undoes the early answer: caches
//     dropped, sockets closed, tombstone set. So an account removed at Clerk
//     directly is noticed by the refresh, not before the first answer.
//  5. Email domains let people into private servers, so nothing is decided on
//     domains nobody has checked: `requireConfirmedProfile` makes those routes
//     wait for Clerk, and refuse if Clerk does not answer.

/** A Clerk call that has not answered by then counts as failed. */
const CONFIRM_TIMEOUT_MS = 10_000;
const MAX_RETRY_AFTER_MS = 5 * 60_000;

type Confirmation =
  | { state: "confirmed" }
  /** No such identity at Clerk, no account here, or evicted meanwhile. */
  | { state: "gone" }
  | { state: "failed"; retryAfterMs?: number };

const confirmInflight = new Map<string, Promise<Confirmation>>();
const knownInflight = new Map<
  string,
  { request: Promise<DbUser | null>; startedAt: number }
>();
const profileRefresher = createProfileRefresher({
  refresh: async (clerkId): Promise<RefreshResult> => {
    const outcome = await confirmProfile(clerkId);
    return outcome.state === "failed"
      ? { ok: false, retryAfterMs: outcome.retryAfterMs }
      : { ok: true };
  },
});
let answeredFromAccount = 0;
let goneAfterAnswer = 0;

/** For `GET /api/admin/metrics` (`runtime.authProfile`). */
export function authProfileStats(): AuthProfileStats {
  return {
    enabled: isEnabled("auth_profile_background_refresh"),
    answeredFromAccount,
    goneAfterAnswer,
    ...profileRefresher.stats(),
  };
}

function hasFreshProfile(clerkId: string): boolean {
  const cached = profileCache.get(clerkId);
  return cached !== undefined && cached.expiresAt > Date.now();
}

/**
 * Ask Clerk about somebody who already has an account, and write what it says
 * down. One call per person at a time, shared by whoever wants the answer.
 * Never rejects. The row is written BEFORE the profile counts as fresh, so
 * "fresh" always means the stored domains are the checked ones.
 */
function confirmProfile(clerkId: string): Promise<Confirmation> {
  if (hasFreshProfile(clerkId)) {
    return Promise.resolve({ state: "confirmed" });
  }
  const existing = confirmInflight.get(clerkId);
  if (existing) {
    return existing;
  }
  const startGeneration = currentEvictionGeneration(clerkId);
  const evicted = () => currentEvictionGeneration(clerkId) !== startGeneration;
  beginEvictionLookup(clerkId);
  const ask = async (): Promise<Confirmation> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const user = await Promise.race([
        clerk.users.getUser(clerkId),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("Clerk did not answer in time")),
            CONFIRM_TIMEOUT_MS,
          );
          timer.unref?.();
        }),
      ]);
      if (evicted()) {
        return { state: "gone" };
      }
      const profile = toProfile(clerkId, user);
      const exists = await storeEmailDomains(clerkId, profile.emailDomains ?? []);
      // No account left to answer for. Remembering the profile would let the
      // next request create one from it without asking Clerk again.
      if (!exists || evicted()) {
        return { state: "gone" };
      }
      profileCache.set(clerkId, {
        user: profile,
        expiresAt: Date.now() + PROFILE_TTL_MS,
      });
      return { state: "confirmed" };
    } catch (error) {
      if (evicted()) {
        return { state: "gone" };
      }
      if (isClerkNotFound(error)) {
        dropGoneIdentity(clerkId);
        return { state: "gone" };
      }
      const { status, retryAfter } = (error ?? {}) as {
        status?: unknown;
        retryAfter?: unknown;
      };
      logEvent("auth.profileRefreshFailed", {
        status: typeof status === "number" ? status : undefined,
        message: error instanceof Error ? error.message : String(error),
      });
      return {
        state: "failed",
        retryAfterMs:
          typeof retryAfter === "number" && retryAfter > 0
            ? Math.min(retryAfter * 1000, MAX_RETRY_AFTER_MS)
            : undefined,
      };
    } finally {
      clearTimeout(timer);
    }
  };
  const request = ask().finally(() => {
    if (confirmInflight.get(clerkId) === request) {
      confirmInflight.delete(clerkId);
    }
    endEvictionLookup(clerkId);
  });
  confirmInflight.set(clerkId, request);
  return request;
}

/** Clerk has no such user, and we may have let them in a moment ago. */
function dropGoneIdentity(clerkId: string): void {
  goneAfterAnswer += 1;
  logEvent("auth.identityGone");
  forgetAuthUser(clerkId);
  // A tick later, so a socket whose sign-in is finishing right now is either
  // refused by the tombstone (`resolveAuthSession`) or already in the map.
  setImmediate(() => {
    forEachAuthenticatedSocket((socket, user) => {
      if (user.clerk_id === clerkId) {
        socket.close(ACCOUNT_TERMINATED_CLOSE_CODE, ACCOUNT_TERMINATED_CLOSE_REASON);
      }
    });
  });
}

/**
 * Can this account be answered with before Clerk is asked? Not one with no
 * avatar or no tag: those are what `upsertUser` fills in for this very request.
 */
function isComplete(user: DbUser): boolean {
  return user.avatar_url !== null && !!user.username && !!user.discriminator;
}

/**
 * The row for a sign-in, remembered and shared like `resolveDbUser` does. An
 * incomplete one is not remembered, or `resolveDbUser` would find it and skip
 * the `upsertUser` that completes it.
 */
function readKnownUser(clerkId: string): Promise<DbUser | null> {
  const existing = knownInflight.get(clerkId);
  if (existing) {
    assertMayJoinLookup(existing.startedAt);
    return existing.request;
  }
  const startGeneration = currentEvictionGeneration(clerkId);
  beginEvictionLookup(clerkId);
  const request = findSignInUser(clerkId)
    .then((user) => {
      if (
        user &&
        isComplete(user) &&
        currentEvictionGeneration(clerkId) === startGeneration
      ) {
        userCache.set(clerkId, { user, expiresAt: Date.now() + USER_TTL_MS });
      }
      return user;
    })
    .finally(() => {
      if (knownInflight.get(clerkId)?.request === request) {
        knownInflight.delete(clerkId);
      }
      endEvictionLookup(clerkId);
    });
  knownInflight.set(clerkId, { request, startedAt: Date.now() });
  return request;
}

/**
 * The account to answer with now, before Clerk, or null for today's path:
 * flag off, profile still fresh, no usable account, or evicted.
 */
async function knownAccount(clerkId: string): Promise<DbUser | null> {
  if (
    hasFreshProfile(clerkId) ||
    !isEnabled("auth_profile_background_refresh") ||
    !isClerkUserId(clerkId) ||
    evictionGeneration.has(clerkId)
  ) {
    return null;
  }
  const cached = userCache.get(clerkId);
  const user =
    cached && cached.expiresAt > Date.now()
      ? cached.user
      : await readKnownUser(clerkId);
  if (!user || !isComplete(user) || evictionGeneration.has(clerkId)) {
    return null;
  }
  answeredFromAccount += 1;
  profileRefresher.request(clerkId);
  return user;
}

/**
 * Call before deciding anything on `users.email_domains`. Returns once Clerk
 * has confirmed them within the last `PROFILE_TTL_MS`, which without the flag
 * is true of every signed-in request already. Skips the queue: somebody is
 * waiting, and it is still one call per person.
 */
export async function requireConfirmedProfile(clerkId: string): Promise<void> {
  if (
    !isEnabled("auth_profile_background_refresh") ||
    !isClerkUserId(clerkId)
  ) {
    return;
  }
  const { state } = await confirmProfile(clerkId);
  if (state === "gone") {
    throw new HttpError(401, "Unauthorized");
  }
  if (state === "failed") {
    throw new HttpError(503, "Could not check your email right now. Try again.");
  }
}

/** An authenticated identity, plus where it stands with the 18+ age gate. */
export interface AuthSession {
  user: DbUser;
  ageGate: AgeGateStatus;
}

/**
 * Identity WITHOUT the age gate applied.
 *
 * Only `handleApi` may use this, and only because it is the one caller that can
 * see the request path and therefore make the exemption decision — a pending
 * account still has to be able to read `/api/me`, submit its date of birth, and
 * exercise its LGPD rights (see `isAgeGateExempt`). Every other caller wants
 * `resolveAuthUser` below, which refuses.
 */
export async function resolveAuthSession(
  authorization: string | undefined,
): Promise<AuthSession | null> {
  const verified = await verifyCredential(authorization);
  if (!verified) {
    return null;
  }
  if (typeof verified === "string") {
    const known = await knownAccount(verified);
    if (known) {
      const ageGate = await getAgeGateStatus(known.id);
      // Evicted while we were reading: the early answer no longer stands.
      return evictionGeneration.has(verified) ? null : { user: known, ageGate };
    }
  }
  const auth =
    typeof verified === "string" ? await loadProfile(verified) : verified;
  if (!auth) {
    return null;
  }
  const user = await resolveDbUser(auth);
  return { user, ageGate: await getAgeGateStatus(user.id) };
}

/**
 * An identity that has cleared every gate — the only thing most of the server
 * should ever ask for.
 *
 * This is the age gate's chokepoint for everything that is not the HTTP router,
 * which today means the WebSocket handshake in `ws/index.ts`. It refuses by
 * returning null, so the socket takes the path it already had for a bad token
 * and closes 4401: no new branch to add there, and nothing for a future
 * connection type to forget. Failing closed is the point — an account that has
 * not answered the age question is not a session, and the WebSocket carries
 * chat, presence and voice, every one of which puts the account in front of
 * other people.
 */
export async function resolveAuthUser(
  authorization: string | undefined,
): Promise<{ user: DbUser } | null> {
  const session = await resolveAuthSession(authorization);
  if (!session || session.ageGate !== "passed") {
    return null;
  }
  return { user: session.user };
}

/**
 * The dev bypass token, optionally carrying `:suffix` to name a distinct local
 * identity.
 *
 * One fixed account is enough to click around in, but not to load test with:
 * the message, typing and reaction limits are all keyed on the user id, so N
 * simulated clients sharing one account measure the rate limiter rather than
 * the server. The suffix is held to a short, safe alphabet because it is
 * concatenated into an identifier — and returns null on anything else, so a
 * near-miss is a rejected token rather than a surprise account.
 *
 * Only ever consulted behind `isDevAuthBypassEnabled()`, which refuses to
 * return true under NODE_ENV=production and makes the process fail at boot if
 * the bypass is switched on there.
 */
function devBypassIdentity(
  token: string,
): { clerkId: string; displayName: string } | null {
  if (token === DEV_AUTH_TOKEN) {
    return { clerkId: "dev_local_user", displayName: "Dev User" };
  }
  const prefix = `${DEV_AUTH_TOKEN}:`;
  if (!token.startsWith(prefix)) {
    return null;
  }
  const suffix = token.slice(prefix.length);
  if (!/^[a-z0-9_-]{1,32}$/.test(suffix)) {
    return null;
  }
  return {
    clerkId: `dev_local_user_${suffix}`,
    displayName: `Dev User ${suffix}`,
  };
}

export async function verifyAuthHeader(
  authorization: string | undefined,
): Promise<AuthUser | null> {
  const verified = await verifyCredential(authorization);
  return typeof verified === "string" ? loadProfile(verified) : verified;
}

/**
 * Who a credential belongs to. A verified Clerk token gives the bare Clerk id:
 * it proves who, and the profile is a separate question with its own answer.
 * Every other credential carries its profile with it.
 */
async function verifyCredential(
  authorization: string | undefined,
): Promise<AuthUser | string | null> {
  if (!authorization?.startsWith("Bearer ")) {
    return null;
  }

  const token = authorization.slice(7);

  const devIdentity = isDevAuthBypassEnabled() ? devBypassIdentity(token) : null;
  if (devIdentity) {
    return {
      clerkId: devIdentity.clerkId,
      displayName: devIdentity.displayName,
      avatarUrl: null,
      // The bypass proves no email, so it grants no domain by default — a
      // local dev account must not walk into an SSO-gated server for free.
      // `DEV_AUTH_EMAIL_DOMAINS` exists because there is otherwise no way to
      // exercise domain joining locally at all: every request re-runs this and
      // overwrites `users.email_domains`, so setting the column by hand does
      // not survive the next call. Reachable only under the bypass, which
      // already refuses to run when NODE_ENV=production.
      emailDomains: devEmailDomains(),
    };
  }

  /**
   * The load-test branch: hundreds of throwaway identities on staging.
   *
   * Placed directly after the bypass because it is the same idea with the
   * public constant swapped for a secret, and ahead of Clerk for the same
   * reason the character branch is: a load-test token is not a JWT and would
   * otherwise cost a guaranteed-failing `verifyToken` (plus a logged rejection)
   * on every one of the thousands of requests a run makes.
   *
   * `isLoadTestAuthEnabled()` is false unless a long secret is set AND this is
   * a `-staging` Fly app (or a non-production host off Fly), so on `pqp-api`
   * this branch does not exist. See auth/load-test.ts.
   *
   * `emailDomains: []` is a statement, not a placeholder: a load-test identity
   * proves no address, so it can never be granted an SSO domain join.
   * `upsertUser` rewrites the column with this on every request.
   */
  const loadIdentity = isLoadTestAuthEnabled() ? loadTestIdentity(token) : null;
  if (loadIdentity) {
    return {
      clerkId: loadIdentity.clerkId,
      displayName: loadIdentity.displayName,
      avatarUrl: null,
      emailDomains: [],
    };
  }

  /**
   * The character branch — the house cast's production identity.
   *
   * Placed here, between the dev bypass and Clerk, for two reasons. It is
   * ahead of Clerk because a `character:` token is not a JWT and would cost a
   * guaranteed-failing `verifyToken` (plus a logged rejection) on every request
   * a character makes. It is behind the bypass because the bypass already
   * refuses to exist in production, so nothing about this can widen it.
   *
   * `resolveCharacterToken` is null for every failure — gate off, unknown
   * token, revoked account, tampered hash — and this returns null in turn
   * rather than falling through to Clerk. Falling through would be a bug with
   * teeth: a `character:` string is not a Clerk token, so the fallthrough could
   * only ever end in the same null, but it would do so via a code path that
   * logs the token's shape and consults an external service on an
   * attacker-controlled schedule.
   *
   * `emailDomains: []` is not a placeholder. It is the statement that a
   * character proves no email address, and therefore can never be granted an
   * SSO domain join — `upsertUser` overwrites the column with this on every
   * request, so a domain cannot be pinned onto a character by hand either.
   */
  if (token.startsWith(CHARACTER_TOKEN_PREFIX)) {
    if (!isCharacterAccountsEnabled()) {
      return null;
    }
    const character = await resolveCharacterToken(
      token.slice(CHARACTER_TOKEN_PREFIX.length),
    );
    if (!character) {
      // No token material, and no distinction between the failure modes.
      console.error("[auth] character token rejected");
      return null;
    }
    return {
      clerkId: character.clerkId,
      displayName: character.displayName,
      avatarUrl: character.avatarUrl,
      emailDomains: [],
    };
  }

  try {
    const payload = await verifyToken(token, {
      secretKey: process.env.CLERK_SECRET_KEY,
      // Reject tokens minted for a different origin/app when configured.
      authorizedParties: getAuthorizedParties(),
    });

    return payload.sub || null;
  } catch (error) {
    // One line in production too. A rejected token that logs nothing turns a
    // config problem — an azp missing from CLERK_AUTHORIZED_PARTIES, a clock
    // skew, a key mismatch — into "session expired" on somebody's phone with
    // no trail on either end. The reason string carries no token material.
    console.error(
      "[auth] token rejected:",
      error instanceof Error ? error.message : String(error),
    );
    return null;
  }
}
