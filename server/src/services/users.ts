import { isEnabled } from "../lib/flags.js";
import type pg from "pg";
import { createHash } from "node:crypto";
import {
  FORUM_UNREAD_CAP,
  formatUserTag,
  USER_SEARCH_PAGE_SIZE,
  type DmPrivacy,
  type PublicUser,
} from "@pqp/shared";
import type { DbUser } from "../db.js";
import { getPool } from "../db.js";
import { countedQuery } from "../lib/db-tx-metrics.js";
import { logEvent } from "../lib/log.js";
import { recordActivationStep } from "./activation.js";
import type { AuthUser } from "../auth/clerk.js";
import { HttpError } from "../lib/http.js";
// One direction only: avatars.ts knows about storage and keys, this file knows
// about the `users` row those two columns live on. Nothing in avatars.ts
// imports back, so there is no cycle to reason about here.
import { discardAvatarObject } from "./avatars.js";
import { notBlockedSql } from "./blocks.js";
import { getPreferences } from "./preferences.js";
// A cycle: servers.ts imports `channelVisibleSql` from here. Both directions
// are function calls made from inside function bodies, never at module
// evaluation time, so the cycle resolves. It exists because the audience cache
// has to live beside the query it caches, and membership is written here.
import { invalidateServerAudience } from "./servers.js";
import { bumpPermissionsVersion } from "./permissions.js";
import { stampTurma1000 } from "./badges.js";
import { isBusEnabled, publishToCluster, subscribeToCluster } from "../lib/bus.js";
import {
  coalesce,
  MAX_CACHEABLE_ROWS,
  invalidate as invalidateReadCache,
  invalidateExact as invalidateReadCacheExact,
  peekCached,
} from "../lib/read-cache.js";

/** Every column of `DbUser`, single-sourced so the reads cannot drift apart. */
const DB_USER_COLUMNS = `id, clerk_id, display_name, username, discriminator, avatar_url, avatar_key, email_domains, is_character, handle, handle_changed_at, banner_url, banner_key, custom_status`;

const DISCRIMINATOR_MAX = 9999;
/** Random probes tried before falling back to a sweep that cannot miss. */
const DISCRIMINATOR_PROBES = 24;

function formatDiscriminator(value: number): string {
  return String(value).padStart(4, "0");
}

/**
 * Does this string look like an email address, taken whole?
 *
 * DELIBERATELY NARROW. This decides whether a name gets thrown away and
 * replaced, so a false positive costs a real person their name — and the far
 * more common shape is a name that merely *contains* an `@`: "Dave @ Acme",
 * "@rafa", "M@rio", "meet me @ 5.30". None of those match, because the pattern
 * is anchored at both ends, forbids whitespace anywhere, requires a non-empty
 * local part, and requires a dot followed by at least two letters on the right.
 * What it does match is the thing that actually leaked: a bare
 * `rafaelcg@gmail.com` sitting alone in the field.
 *
 * The accepted cost is the other direction: `Rafael <rafaelcg@gmail.com>` is
 * not matched. That form can only get here if a human typed it into the profile
 * form, which is a disclosure they chose; the bug being fixed is the address
 * arriving in the field without anybody deciding it should.
 *
 * THE SAME RULE IS RESTATED IN SQL in `schema.sql` (the `pqp-email-scrub`
 * block), which cleans the rows written before this existed. Change one and the
 * other has to change with it.
 */
const EMAIL_SHAPED = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;

export function looksLikeEmailAddress(value: string): boolean {
  return EMAIL_SHAPED.test(value.trim());
}

/**
 * The name an account gets when nothing safe can be derived for it.
 *
 * Two requirements pull against each other here. It must disclose nothing — so
 * no part of an address, and no part of the Clerk id either, which is why the
 * suffix is a hash and not a slice. And it must not collapse everyone into one
 * string: a shared `"User"` would make every nameless account slug to `user`,
 * pile them all onto one 9,999-wide discriminator space, and render a channel
 * full of people who are indistinguishable on screen.
 *
 * Derived from the Clerk id rather than randomly so it is stable: the profile
 * cache expires every five minutes and two requests can create the same account
 * concurrently, and a random name would mean the handle depends on which call
 * happened to win.
 *
 * It reads as a placeholder on purpose. There is no onboarding step that asks
 * for a name, so this is what the person sees until they open settings — the
 * honest version of that is something that visibly wants replacing, not a
 * generated pseudonym they might mistake for a real identity.
 */
export function placeholderDisplayName(clerkId: string): string {
  const digest = createHash("sha256").update(clerkId).digest("hex").slice(0, 4);
  return `User ${digest}`;
}

/**
 * Derive the slug half of a handle from a display name.
 *
 * An email address is refused outright rather than slugified. Slugifying one is
 * not a partial disclosure but a complete one — `rafaelcg@gmail.com` became
 * `rafaelcg_gmail_com`, which is the address with two characters changed, and
 * it is the string other people type to mention them. There is nothing safe to
 * keep from it, so nothing is kept and the generated fallback below takes over.
 *
 * Accents are folded to their base letter *before* the character filter runs,
 * because after it every one of them is already an underscore. NFD splits `ã`
 * into `a` plus a combining tilde and every combining mark lives in
 * U+0300–U+036F, so dropping that range transliterates rather than mangles:
 * `João` becomes `joao`, not `jo_o`, and `Gonçalves` becomes `goncalves`, not
 * `gon_alves`. This is the handle a brand-new account is assigned without ever
 * being shown it, so getting it wrong is not cosmetic.
 *
 * The trim runs after the truncation — trimming first lets a cut at 32 leave a
 * trailing underscore behind.
 */
export function slugifyUsername(input: string): string {
  const source = looksLikeEmailAddress(input) ? "" : input;
  const slug = source
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .slice(0, 32)
    .replace(/^_+|_+$/g, "");
  return slug.length >= 2 ? slug : `user_${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * A free number for `username`, or null when all 9,999 are genuinely taken.
 *
 * The previous version probed at random 40 times and then threw. That is fine
 * while a name is rare and quietly fatal once it is popular: with ~9,900 of
 * 9,999 slots used, 40 random probes come up empty about two thirds of the
 * time — so account creation would fail for precisely the names the most people
 * have. Reading the taken set once costs a single query instead of up to forty
 * and lets the fallback be a sweep, which finds a slot whenever one exists.
 *
 * The random probe is kept for the common case: allocating sequentially would
 * make handles guessable and leak signup order.
 */
async function allocateDiscriminator(
  username: string,
  db: Pick<pg.Pool, "query"> = getPool(),
): Promise<string | null> {
  const result = await db.query<{ discriminator: string }>(
    `SELECT discriminator FROM users
     WHERE username = $1 AND discriminator IS NOT NULL`,
    [username],
  );
  const taken = new Set(result.rows.map((row) => row.discriminator));
  if (taken.size >= DISCRIMINATOR_MAX) {
    return null;
  }

  for (let probe = 0; probe < DISCRIMINATOR_PROBES; probe++) {
    const candidate = formatDiscriminator(
      Math.floor(Math.random() * DISCRIMINATOR_MAX) + 1,
    );
    if (!taken.has(candidate)) {
      return candidate;
    }
  }

  // The fallback has to be random too, not a sweep from 1.
  //
  // A sweep is correct for one caller and pathological for many: it returns the
  // *lowest* free number, so every concurrent signup that reaches it picks the
  // same one, one wins the unique index and the rest burn a retry and collide
  // again identically. Measured at 512 concurrent signups on a name with 532 of
  // 9,999 numbers left, that was 13% of accounts failing outright with a 503 —
  // and the odds of reaching this path at all rise exactly as a name fills, so
  // the failure lands on the most popular names and nowhere else.
  //
  // Collecting the free set costs one pass over 9,999 integers on a path that
  // is already rare, and it is what makes the retry in the caller worth having:
  // a fresh random pick genuinely avoids the collision it just lost.
  const free: string[] = [];
  for (let value = 1; value <= DISCRIMINATOR_MAX; value++) {
    const candidate = formatDiscriminator(value);
    if (!taken.has(candidate)) {
      free.push(candidate);
    }
  }
  if (free.length === 0) {
    return null;
  }
  return free[Math.floor(Math.random() * free.length)]!;
}

/**
 * Is this exact `name#number` pair already somebody else's? Used only to decide
 * whether a rename can keep the number it already has.
 */
async function isTagTaken(
  username: string,
  discriminator: string,
  excludeUserId: string,
): Promise<boolean> {
  const result = await getPool().query(
    `SELECT 1 FROM users
     WHERE username = $1 AND discriminator = $2 AND id <> $3`,
    [username, discriminator, excludeUserId],
  );
  return result.rows.length > 0;
}

/**
 * A unique violation on the handle index specifically, as opposed to any other
 * constraint on the table. Retrying is only ever the right answer for this one —
 * a clash on `clerk_id` means something entirely different and must not be
 * swallowed here.
 */
function isTagConflict(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const { code, constraint } = error as { code?: string; constraint?: string };
  return code === "23505" && (constraint ?? "").includes("username_discrim");
}

/**
 * A complete handle for a brand-new account.
 *
 * Auto-assignment has nowhere to fall back to — the user is never asked what
 * they want to be called — so this has to produce something. When a base slug is
 * genuinely exhausted, widen it with a suffix instead of failing the signup; a
 * `joao_k2f#0417` the user can change later beats an error page they cannot get
 * past.
 */
export async function deriveHandle(
  displayName: string,
  /** Pass the client when the caller holds one: never a second checkout. */
  db: Pick<pg.Pool, "query"> = getPool(),
): Promise<{ username: string; discriminator: string }> {
  const base = slugifyUsername(displayName);
  for (let attempt = 0; attempt < 5; attempt++) {
    const username =
      attempt === 0
        ? base
        : `${base.slice(0, 28)}_${Math.random().toString(36).slice(2, 5)}`;
    const discriminator = await allocateDiscriminator(username, db);
    if (discriminator) {
      return { username, discriminator };
    }
  }
  throw new Error("Could not allocate a username");
}

/**
 * The `/api/me` shape. Async only because it carries the user's preferences:
 * folding that read in here means the client learns its theme and voice
 * defaults from the bootstrap request it already makes, instead of a second
 * round-trip it would have to wait on before first paint.
 *
 * THIS SHAPE CARRIES `clerkId` AND IS ONLY EVER SAFE TO SEND TO THE ACCOUNT'S
 * OWN OWNER. Anything that hands a user to somebody else — search results, the
 * participants of a conversation, a block list — must use `toPublicUserSummary`
 * below instead, which is the shape `publicUserSchema` describes.
 */
export async function toPublicUser(user: DbUser) {
  return {
    id: user.id,
    clerkId: user.clerk_id,
    displayName: user.display_name,
    username: user.username,
    discriminator: user.discriminator,
    tag: formatUserTag(user.username, user.discriminator),
    avatarUrl: user.avatar_url,
    // The public handle rides down with the account's own view of itself and
    // nowhere else — see the note on `userSchema.handle`. Null for almost
    // everybody: claiming one is opt-in and nothing in the product needs it.
    handle: user.handle ?? null,
    handleChangedAt: user.handle_changed_at
      ? new Date(user.handle_changed_at).toISOString()
      : null,
    // Rides down with the account's own view of itself and nowhere else, the
    // same deal `handle` gets. Settings needs it to draw what is currently
    // installed; nothing else in the app renders somebody else's banner, and
    // the one surface that does — the public profile — reads it by handle from
    // its own endpoint rather than from any user payload.
    bannerUrl: user.banner_url ?? null,
    // Unlike `handle` and `bannerUrl` directly above, this is NOT owner-only:
    // it is the same string every other client is shown. It rides here so the
    // settings form can prefill from what other people see rather than from a
    // second copy that could drift.
    customStatus: user.custom_status ?? null,
    preferences: await getPreferences(user.id),
    dmPrivacy: await getDmPrivacy(user.id),
  };
}

/** Columns every public-shaped read selects. */
const PUBLIC_USER_COLUMNS = `id, display_name, username, discriminator, avatar_url, custom_status, handle`;

interface PublicUserRow {
  id: string;
  display_name: string;
  username: string | null;
  discriminator: string | null;
  avatar_url: string | null;
  /**
   * Optional because a handful of reads build this shape from a narrower
   * column list of their own. Absent must read as "none", not as a hole to
   * reserve layout for, which is what the `?? null` below is doing.
   */
  custom_status?: string | null;
  /** Optional for the same reason; absent reads as "none". */
  handle?: string | null;
}

/**
 * A user as somebody who is not that user may see them.
 *
 * Deliberately built from a row rather than from `DbUser`: the fields simply
 * are not there to leak. `clerk_id` is the account's identifier at the identity
 * provider and `toPublicUser` returns it, so the two shapes are kept apart by
 * construction rather than by remembering to delete a key.
 */
export function toPublicUserSummary(row: PublicUserRow): PublicUser {
  return {
    id: row.id,
    displayName: row.display_name,
    username: row.username,
    tag: formatUserTag(row.username, row.discriminator),
    avatarUrl: row.avatar_url,
    // Public by intent, unlike everything else that had to argue its way onto
    // this shape: a recado is written to be read by the people around you. See
    // the note on `publicUserSchema`.
    customStatus: row.custom_status ?? null,
    // Public by definition, and what lets the profile card offer the public
    // page from a friend row or a conversation. See `publicUserSchema`.
    handle: row.handle ?? null,
  };
}

/**
 * Read fresh rather than carried on the session user.
 *
 * `resolveAuthUser` caches the row it authenticated with, so a value read off
 * that object would keep answering with the setting the user had when they
 * connected — and this one setting decides whether strangers may contact them,
 * which is precisely the case where a stale read is the wrong answer.
 */
export async function getDmPrivacy(userId: string): Promise<DmPrivacy> {
  const result = await getPool().query<{ dm_privacy: DmPrivacy }>(
    `SELECT dm_privacy FROM users WHERE id = $1`,
    [userId],
  );
  return result.rows[0]?.dm_privacy ?? "server_members";
}

/**
 * "This row is discoverable by `viewer`", as a SQL fragment.
 *
 * An ordinary account always is — discovery by handle is how the product works.
 * A CHARACTER is discoverable only from inside a server it is already in, which
 * is the one rule that keeps the house cast from being enumerable: a character
 * is a full member of its community, mentionable and taggable by the people who
 * are in the room with it, and simply absent from the directory to everybody
 * else.
 *
 * Written as a fragment shared by both discovery routes, because search and
 * exact lookup are one surface — an enumerator does not care which of the two
 * answers, and a rule applied to only one of them is not a rule.
 *
 * `viewer` must be a UUID-typed expression. Ordinary rows short-circuit on the
 * first disjunct, so the EXISTS is only ever evaluated for a character.
 */
export function discoverableSql(viewer: string): string {
  return `(
    COALESCE(users.is_character, FALSE) = FALSE
    OR EXISTS (
      SELECT 1 FROM server_members theirs
      JOIN server_members mine
        ON mine.server_id = theirs.server_id AND mine.user_id = ${viewer}
      WHERE theirs.user_id = users.id
    )
  )`;
}

/**
 * Exact handle lookup — the half of discovery that is not enumerable, because
 * the caller has to already know both the name and the number.
 *
 * Takes the viewer even though the handle is exact: `discoverableSql` needs it,
 * and a character that answered here would be reachable by anyone who guessed
 * or was shown its tag — including from a screenshot, which is the realistic
 * way a handle travels.
 */
export async function findUserByTag(
  username: string,
  discriminator: string,
  viewerId: string,
): Promise<PublicUser | null> {
  const result = await getPool().query<PublicUserRow>(
    `SELECT ${PUBLIC_USER_COLUMNS} FROM users
     WHERE username = $1 AND discriminator = $2
       AND ${discoverableSql("$3::uuid")}`,
    [username, discriminator, viewerId],
  );
  const row = result.rows[0];
  return row ? toPublicUserSummary(row) : null;
}

/**
 * One user by id, in the shape a stranger may see, subject to the same
 * discoverability rule as the two lookups around it.
 *
 * Exists for the handle route: `/api/users/by-handle/:handle` resolves the
 * handle to an id and then needs the public shape for it. Going through
 * `getUserById` and `toPublicUserSummary` by hand would work and would ALSO
 * skip `discoverableSql`, which is exactly the kind of shortcut that makes a
 * character enumerable — so the query lives here, beside the rule, rather than
 * being reassembled at the call site.
 */
export async function findUserById(
  userId: string,
  viewerId: string,
): Promise<PublicUser | null> {
  const result = await getPool().query<PublicUserRow>(
    `SELECT ${PUBLIC_USER_COLUMNS} FROM users
     WHERE users.id = $1
       AND COALESCE(users.is_webhook, FALSE) = FALSE
       AND ${discoverableSql("$2::uuid")}`,
    [userId, viewerId],
  );
  const row = result.rows[0];
  return row ? toPublicUserSummary(row) : null;
}

/**
 * Prefix search over handles.
 *
 * `_` is a legal username character *and* a LIKE wildcard, so an unescaped
 * query for `a_b` would match `axb` — which turns a search for one person into
 * a pattern match over the directory. Escaping is done here rather than left to
 * the caller because forgetting it does not fail, it silently widens.
 *
 * The caller is excluded: every result is somebody you might open a
 * conversation with, and you are not one of them.
 */
export async function searchUsersByPrefix(
  prefix: string,
  viewerId: string,
  limit: number = USER_SEARCH_PAGE_SIZE,
): Promise<PublicUser[]> {
  const escaped = prefix.toLowerCase().replace(/[\\%_]/g, "\\$&");
  const result = await getPool().query<PublicUserRow>(
    `SELECT ${PUBLIC_USER_COLUMNS} FROM users
     WHERE username IS NOT NULL
       AND username LIKE $1 || '%' ESCAPE '\\'
       AND id <> $2
       AND ${discoverableSql("$2::uuid")}
     ORDER BY username ASC, discriminator ASC
     LIMIT $3`,
    [escaped, viewerId, limit],
  );
  return result.rows.map(toPublicUserSummary);
}

export async function upsertUser(auth: AuthUser): Promise<DbUser> {
  const existing = await getPool().query<DbUser>(
    `SELECT ${DB_USER_COLUMNS}
     FROM users WHERE clerk_id = $1`,
    [auth.clerkId],
  );

  if (existing.rows[0]) {
    // Do not clobber profile edits on every auth; only fill empty avatar from
    // Clerk. `email_domains` is the exception — it is not user-editable, and it
    // is overwritten rather than merged so that *un*verifying or removing an
    // address actually revokes the access it granted.
    const current = existing.rows[0];
    const nextEmailDomains = auth.emailDomains ?? [];
    const currentEmailDomains = current.email_domains ?? [];
    // Mirrors exactly what the UPDATE below would change, so a row this call
    // would leave untouched skips the write entirely. This is called on
    // every authenticated request or socket (`resolveDbUser` in
    // auth/clerk.ts caches the result, but a cache miss still lands here),
    // and for the overwhelming majority of those the Clerk profile has not
    // moved since the last time it ran: 53k UPDATEs in 16.5h of the
    // 2026-09-13 Vultr cutover, almost all of them writing back the same
    // values that were already there.
    const avatarWouldChange = current.avatar_url === null && auth.avatarUrl !== null;
    const emailDomainsWouldChange =
      currentEmailDomains.length !== nextEmailDomains.length ||
      currentEmailDomains.some((domain, i) => domain !== nextEmailDomains[i]);

    const user =
      avatarWouldChange || emailDomainsWouldChange
        ? (
            await getPool().query<DbUser>(
              `UPDATE users SET
                 avatar_url = COALESCE(avatar_url, $2),
                 email_domains = $3
               WHERE clerk_id = $1
               RETURNING ${DB_USER_COLUMNS}`,
              [auth.clerkId, auth.avatarUrl, nextEmailDomains],
            )
          ).rows[0]!
        : current;
    if (!user.username || !user.discriminator) {
      return ensureUsername(user);
    }
    return user;
  }

  return insertNewUser(auth);
}

/**
 * The first time an account is ever seen.
 *
 * `ON CONFLICT (clerk_id) DO NOTHING` rather than a bare INSERT because the
 * client authenticates over HTTP and opens its WebSocket at nearly the same
 * moment, so a brand-new account reaches this function twice concurrently.
 * Both callers found no row, both insert, and without this the loser's request —
 * the very first thing the account ever does — fails with a 500. A retry then
 * succeeds, which is exactly why this survives manual testing and only shows up
 * once real signups overlap. Losing the race is not an error here: the winner's
 * row is the row both callers wanted, so read it back.
 *
 * The surrounding retry is for the *other* unique index. Two display names that
 * slug alike can be handed the same number in the window between reading the
 * taken set and inserting; the answer to that is a fresh number, not an error.
 */
async function insertNewUser(auth: AuthUser): Promise<DbUser> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const { username, discriminator } = await deriveHandle(auth.displayName);
    try {
      const result = await getPool().query<DbUser>(
        `INSERT INTO users (clerk_id, display_name, username, discriminator, avatar_url, email_domains)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (clerk_id) DO NOTHING
         RETURNING ${DB_USER_COLUMNS}`,
        [
          auth.clerkId,
          auth.displayName,
          username,
          discriminator,
          auth.avatarUrl,
          auth.emailDomains ?? [],
        ],
      );
      const inserted = result.rows[0];
      if (inserted) {
        // The one place a genuinely new account is created (the winner branch
        // below is somebody else's insert we lost the race to, not ours). This
        // is the signup event docs/MONITORING.md asked for: it lets Loki graph
        // signups per hour and outlives `turma1000.stamped`, which stops after
        // the 1000th account. No email, tag or clerk id — just the row id.
        logEvent("user.created", { userId: inserted.id });
        // The head of the activation funnel. This is the ONE branch where a
        // genuinely new account was created (the conflict branch below is a
        // row somebody else inserted), so it is where `signup` is stamped.
        await recordActivationStep(inserted.id, "signup");
        tryStampTurma1000();
        return inserted;
      }

      // DO NOTHING returns no row, so the conflict was on `clerk_id`: somebody
      // else created this account between our SELECT and our INSERT.
      const winner = await getPool().query<DbUser>(
        `SELECT ${DB_USER_COLUMNS} FROM users WHERE clerk_id = $1`,
        [auth.clerkId],
      );
      const row = winner.rows[0];
      if (row) {
        tryStampTurma1000();
        return row.username && row.discriminator ? row : ensureUsername(row);
      }
      // The row was deleted again in between. Vanishingly unlikely; fall
      // through and try the whole thing once more rather than return nothing.
    } catch (error) {
      if (!isTagConflict(error)) {
        throw error;
      }
    }
  }
  throw new Error("Could not create the account after repeated handle collisions");
}

/**
 * Backfill a handle for a row that somehow has none. Same conflict retry as
 * `insertNewUser` and for the same reason: the number is chosen from a set read
 * a moment earlier, so a concurrent allocation of the same pair is possible and
 * is not worth failing a request over.
 */
async function ensureUsername(user: DbUser): Promise<DbUser> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const { username, discriminator } = await deriveHandle(user.display_name);
    try {
      const result = await getPool().query<DbUser>(
        `UPDATE users SET username = $2, discriminator = $3
         WHERE id = $1
         RETURNING ${DB_USER_COLUMNS}`,
        [user.id, username, discriminator],
      );
      return result.rows[0]!;
    } catch (error) {
      if (!isTagConflict(error)) {
        throw error;
      }
    }
  }
  throw new Error("Could not allocate a username after repeated collisions");
}

/**
 * Fire-and-forget: the 1000th human should not fail to sign up because the
 * stamp threw, and every later signup is a cheap no-op once rows exist.
 */
function tryStampTurma1000(): void {
  // Vitest creates users as fixtures. Auto-stamping would fire the real
  // 1,000-human path against a shared test database. Tests call
  // `stampTurma1000` themselves.
  if (process.env.VITEST) {
    return;
  }
  void stampTurma1000().catch((error: unknown) => {
    logEvent("turma1000.stampFailed", {
      message: error instanceof Error ? error.message : String(error),
    });
  });
}

export async function getUserById(userId: string): Promise<DbUser | null> {
  const result = await getPool().query<DbUser>(
    `SELECT ${DB_USER_COLUMNS}
     FROM users WHERE id = $1`,
    [userId],
  );
  return result.rows[0] ?? null;
}

export async function updateProfile(
  userId: string,
  updates: {
    displayName?: string;
    username?: string;
    avatarUrl?: string | null;
    /**
     * The object we hold behind `avatarUrl`, when there is one. Only the avatar
     * routes pass this; `PATCH /api/me` never does, and an absent value is
     * resolved below from what happened to `avatarUrl`.
     */
    avatarKey?: string | null;
    dmPrivacy?: DmPrivacy;
    /**
     * O recado. THREE STATES, and the difference between two of them is the
     * whole reason this cannot be a COALESCE like `displayName` is:
     *
     *   `undefined`  not changing it
     *   `null`       clear it
     *   a string     set it
     *
     * A form that re-sends every field on save would otherwise be unable to
     * clear one, and a form that sends only what changed would otherwise wipe
     * one on an unrelated save. The write below carries an explicit "is this
     * key present" flag so the SQL can tell the two nulls apart.
     */
    customStatus?: string | null;
  },
): Promise<DbUser> {
  const current = await getUserById(userId);
  if (!current) {
    throw new Error("User not found");
  }

  let username = current.username;
  let discriminator = current.discriminator;

  if (updates.username && updates.username !== current.username) {
    username = updates.username;
    // Keep the number. It is half the handle people have already shared, and
    // re-rolling it on every rename silently invalidates it — only allocate a
    // new one when this exact pair is taken.
    const keepsCurrent =
      discriminator !== null &&
      !(await isTagTaken(updates.username, discriminator, userId));
    if (!keepsCurrent) {
      discriminator = await allocateDiscriminator(updates.username);
      // Unlike a brand-new account, a rename *does* have somewhere to fall back
      // to: the person is looking at a form. Say the name is full and let them
      // choose another, rather than silently handing them a suffixed variant of
      // the name they explicitly asked for.
      if (!discriminator) {
        throw new HttpError(
          409,
          "That username has no numbers left. Please pick a different one.",
        );
      }
    }
  }

  const avatarUrl =
    updates.avatarUrl !== undefined
      ? updates.avatarUrl === ""
        ? null
        : updates.avatarUrl
      : current.avatar_url;

  // Which object, if any, the new `avatar_url` is backed by.
  //
  // The avatar routes state it outright. Everything else — the settings form,
  // onboarding, a preset, a pasted link — states only a URL, and the rule for
  // those is: a URL that *changed* means the uploaded object is no longer what
  // is being shown, so the account no longer holds one. A URL that did not
  // change means nothing happened, which matters more than it looks: the
  // settings form re-sends the avatar it was given on every save, so treating
  // "sent again" as "replaced" would clear the key of a user who edited their
  // display name and delete the object out from under their own picture.
  const avatarKey =
    updates.avatarKey !== undefined
      ? updates.avatarKey
      : updates.avatarUrl !== undefined && avatarUrl !== current.avatar_url
        ? null
        : (current.avatar_key ?? null);

  // The pair was free a moment ago, but "a moment ago" is the whole problem:
  // another rename can claim it before this write lands. That is a lost race,
  // not a bad request, so take the next free number and try again instead of
  // handing the user an error for something they did nothing wrong in.
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const written = await writeProfile(
        userId,
        updates,
        username,
        discriminator,
        avatarUrl,
        avatarKey,
      );
      // AFTER the write commits, and never before: an object deleted first and
      // then rolled back is a picture that renders as a broken frame forever.
      // Nothing points at the old key any more, and this is the only moment it
      // is still known — there is no row for a sweeper to find it by later.
      // Fire-and-forget, because a storage hiccup must not fail a profile
      // change that has already happened; `discardAvatarObject` swallows and
      // logs its own errors.
      if (current.avatar_key && current.avatar_key !== avatarKey) {
        void discardAvatarObject(current.avatar_key);
      }
      return written;
    } catch (error) {
      if (!isTagConflict(error) || !username) {
        throw error;
      }
      const next = await allocateDiscriminator(username);
      if (!next) {
        throw new HttpError(
          409,
          "That username has no numbers left. Please pick a different one.",
        );
      }
      discriminator = next;
    }
  }
  throw new HttpError(
    409,
    "That username is being claimed by too many people right now. Try again.",
  );
}

async function writeProfile(
  userId: string,
  updates: {
    displayName?: string;
    dmPrivacy?: DmPrivacy;
    customStatus?: string | null;
  },
  username: string | null,
  discriminator: string | null,
  avatarUrl: string | null,
  avatarKey: string | null,
): Promise<DbUser> {
  // Present-and-null has to mean "clear it" while absent means "leave it", and
  // one nullable parameter cannot say both. So the flag says whether the key
  // was there and the value says what it was. `$8` is the flag, `$9` the value.
  //
  // An empty string is stored as NULL rather than as `''`. The schema already
  // says NULL is the only way a row has no recado, and letting both through
  // would give every client two things to test for one state.
  const setting = updates.customStatus !== undefined;
  const customStatus = updates.customStatus ? updates.customStatus : null;
  const result = await getPool().query<DbUser>(
    `UPDATE users SET
       display_name = COALESCE($2, display_name),
       username = $3,
       discriminator = $4,
       avatar_url = $5,
       avatar_key = $6,
       dm_privacy = COALESCE($7, dm_privacy),
       custom_status = CASE WHEN $8 THEN $9 ELSE custom_status END
     WHERE id = $1
     RETURNING ${DB_USER_COLUMNS}`,
    [
      userId,
      updates.displayName ?? null,
      username,
      discriminator,
      avatarUrl,
      avatarKey,
      updates.dmPrivacy ?? null,
      setting,
      customStatus,
    ],
  );
  return result.rows[0]!;
}

const MEMBER_ROLE_TTL_MS = 30_000;

function memberRoleCacheKeyPrefix(serverId: string): string {
  return `member-role:${serverId}:`;
}

function memberRoleCacheKey(serverId: string, userId: string): string {
  return `${memberRoleCacheKeyPrefix(serverId)}${userId}`;
}

/**
 * Drop every cached role for one server — every member at once, not just
 * one. There is no per-entry userId to target precisely when the write is a
 * demotion/promotion, a kick or a ban (all single-member events) alongside a
 * bulk one (the server itself going away), so this is deliberately as blunt
 * as `invalidateServerMemberList` right above: a prefix clear on the whole
 * server, same as the roster access cache does for a server-scoped audience
 * invalidation (`ws/voice.ts`, #534).
 */
export function invalidateServerMemberRoles(serverId: string): void {
  invalidateReadCache(memberRoleCacheKeyPrefix(serverId));
}

export async function getMemberRole(
  serverId: string,
  userId: string,
): Promise<"owner" | "admin" | "member" | null> {
  return coalesce(
    memberRoleCacheKey(serverId, userId),
    MEMBER_ROLE_TTL_MS,
    async () => {
      const result = await getPool().query<{
        role: "owner" | "admin" | "member";
      }>(
        `SELECT role FROM server_members WHERE server_id = $1 AND user_id = $2`,
        [serverId, userId],
      );
      return result.rows[0]?.role ?? null;
    },
  );
}

export async function isServerMember(
  serverId: string,
  userId: string,
): Promise<boolean> {
  return (await getMemberRole(serverId, userId)) !== null;
}

/**
 * Which of these (server, person) pairs are memberships right now, read
 * straight from the table in one query, answered as `serverId:userId` keys.
 * Deliberately not through `getMemberRole`'s cache: the caller is deciding
 * whether removal notices are still true, and a role cached on this instance
 * before the removal is exactly the stale answer that question cannot take.
 */
export async function listCurrentMemberships(
  pairs: readonly { serverId: string; userId: string }[],
): Promise<Set<string>> {
  if (pairs.length === 0) {
    return new Set();
  }
  const result = await getPool().query<{ server_id: string; user_id: string }>(
    `SELECT m.server_id, m.user_id
     FROM server_members m
     JOIN unnest($1::uuid[], $2::uuid[]) AS p(server_id, user_id)
       ON m.server_id = p.server_id AND m.user_id = p.user_id`,
    [pairs.map((pair) => pair.serverId), pairs.map((pair) => pair.userId)],
  );
  return new Set(result.rows.map((row) => `${row.server_id}:${row.user_id}`));
}

export async function listServerMemberIds(serverId: string): Promise<string[]> {
  const result = await getPool().query<{ user_id: string }>(
    `SELECT user_id FROM server_members WHERE server_id = $1`,
    [serverId],
  );
  return result.rows.map((row) => row.user_id);
}

export async function canManageServer(
  serverId: string,
  userId: string,
): Promise<boolean> {
  const role = await getMemberRole(serverId, userId);
  return role === "owner" || role === "admin";
}

/**
 * Membership of one channel's own list, as a subquery.
 *
 * The same text answers two questions that must never drift apart: who is on a
 * private server channel's allowlist, and who is in a conversation. For a
 * conversation it is the *whole* rule — there is no second source of truth and
 * no role that overrides it.
 */
function channelMemberSql(viewer: string): string {
  return `EXISTS (
           SELECT 1 FROM channel_members cm
           WHERE cm.channel_id = c.id AND cm.user_id = ${viewer}
         )`;
}

/**
 * Who may see a channel, as one SQL fragment every read path interpolates.
 *
 * It cannot be a bare constant: `getChannelAudience` asks the question of every
 * member in a single query, so there the viewer is the row's own `sm.user_id`,
 * while everywhere else it is a bound parameter whose number differs per call
 * site. Taking the viewer expression keeps the text itself single-sourced,
 * which is the whole point — a copy per call site is a private channel leaking
 * the day one copy is updated and the rest are not.
 *
 * THE TWO BRANCHES ARE NOT SYMMETRIC AND MUST NOT BE MADE SO. A server channel
 * has an owner and admins who can read a private channel without being on its
 * list, because a server is a thing they are responsible for. A conversation is
 * not: it belongs to nobody, so the only way in is a `channel_members` row.
 * Adding a role escape hatch to the `ELSE` branch would put every server
 * administrator inside their members' direct messages, which is the single
 * worst thing this predicate could be made to do.
 *
 * Callers must expose `channels c` and `server_members sm`. The join to `sm`
 * may be a LEFT JOIN — a conversation has no server and so no member rows, and
 * `sm.user_id IS NOT NULL` is what carries the "must be a member" half of the
 * server branch when it is. Unless the viewer *is* `sm.user_id`, the join must
 * also constrain `sm.user_id` to the same viewer, or the role branch answers
 * for some other member and grants access on their rank.
 */
export function channelVisibleSql(viewer: string): string {
  // --- threads ---
  //
  // A thread's privacy FOLLOWS ITS PARENT. The privacy question below is
  // asked about the effective channel — the row itself for an ordinary
  // channel, the parent for a thread — because a thread row is never private and never
  // has members of its own, so asking the thread row directly would answer
  // "public" for every thread under a private channel: the exact leak this
  // predicate exists to make impossible. Threads cannot nest (enforced at
  // creation in services/threads.ts), so one level of parent is the whole
  // story, and a thread whose parent is gone (`parent_id` nulled) asks about
  // NULL, which `channel_viewable` answers FALSE: it FAILS CLOSED.
  //
  // Call the function on that id directly. Do not wrap it in
  // `EXISTS (SELECT 1 FROM channels ...)`: with a bound viewer the planner may
  // hash that subquery and run `channel_viewable` on every channel in the
  // database, once per statement.
  //
  // Server membership (`sm.user_id IS NOT NULL`) is unchanged. The inner
  // privacy question is `channel_viewable`: owner, Administrator, then the
  // Discord overwrite algorithm. Conversations still have no role escape
  // hatch at all.
  //
  // The flag `channel_access_previous_sql` puts the wrapped form back, for a
  // plan regression nobody predicted. Read per call: never keep the result of
  // this function in a module constant.
  const effective = `CASE WHEN c.type = 'thread' THEN c.parent_id ELSE c.id END`;
  const viewable = isEnabled("channel_access_previous_sql")
    ? `EXISTS (
             SELECT 1 FROM channels eff
             WHERE eff.id = ${effective}
               AND channel_viewable(eff.id, ${viewer})
           )`
    : `channel_viewable(
             ${effective},
             ${viewer}
           )`;
  return `(
         CASE WHEN c.kind = 'server' THEN
           sm.user_id IS NOT NULL
           AND ${viewable}
         ELSE ${channelMemberSql(viewer)}
         END
       )`;
}

/**
 * Canonical single-channel access check — the one predicate everything else
 * defers to. Private channels are visible to the server's owner and admins
 * without a `channel_members` row, and to plain members only with one; a
 * conversation is visible to its participants and to nobody else.
 *
 * The join to `server_members` is LEFT because a conversation has no server:
 * an inner join drops the row before the predicate is ever evaluated, which
 * would read as "no such channel" for every DM in the instance.
 */
const CHANNEL_ACCESS_TTL_MS = 30_000;

function channelAccessCacheKeyPrefix(channelId: string): string {
  return `channel-access:${channelId}:`;
}

function channelAccessCacheKey(channelId: string, userId: string): string {
  return `${channelAccessCacheKeyPrefix(channelId)}${userId}`;
}

/**
 * The bus topic for the two functions below. `channel-access` is the one
 * read-cache entry that is a straight authorization answer (`canAccessChannel`)
 * rather than presentation data, so unlike the member-list/age-gate caches
 * (deliberately left local-only — see the round-1 Farol fix commit: stale
 * *display* data for one TTL is a cosmetic bug, not a security one), it must
 * not depend on every caller routing through `servers.ts`'s audience
 * chokepoint to reach other processes. `services/dms.ts`'s hide/restore does
 * not: a conversation has no server, so `invalidateServerAudience`'s
 * chokepoint never runs for it, and its two call sites (`restoreDmParticipants`,
 * `removeChannelMember`-for-DMs) called this cache's invalidation directly and
 * only locally — a second API process kept a hidden-then-restored DM
 * answering "no access", or a left group still answering "yes", for up to
 * `CHANNEL_ACCESS_TTL_MS` after the write that was supposed to change it.
 * Publishing here closes that regardless of which write path reaches it,
 * rather than requiring every future caller to remember the chokepoint.
 *
 * `servers.ts`'s own audience chokepoint also calls these two functions, so
 * a join/leave/kick/ban/role/overwrite change now publishes twice in a
 * multi-process deployment (once as `AUDIENCE_TOPIC`/`PERMISSIONS_TOPIC`,
 * once here) — harmless, fire-and-forget, and rare next to the per-request
 * reads this cache exists to avoid.
 */
const CHANNEL_ACCESS_BUS_TOPIC = "cache.channel-access.invalidate";

type ChannelAccessInvalidation =
  | { scope: "channel"; channelId: string }
  | { scope: "server" };

function invalidateChannelAccessForChannelLocally(channelId: string): void {
  invalidateReadCache(channelAccessCacheKeyPrefix(channelId));
}

function invalidateChannelAccessForServerLocally(): void {
  invalidateReadCache("channel-access:");
}

/**
 * Drop one channel's cached access answers, for every viewer at once — same
 * blunt shape as `invalidateServerMemberRoles` above, and for the same
 * reason: a `channel_members` or privacy change on one channel can move the
 * answer for any of its would-be viewers, not just one. Call after any write
 * to that channel's own membership or privacy. Cross-process: see the bus
 * topic doc comment above.
 */
export function invalidateChannelAccessForChannel(channelId: string): void {
  invalidateChannelAccessForChannelLocally(channelId);
  if (isBusEnabled()) {
    publishToCluster(CHANNEL_ACCESS_BUS_TOPIC, { scope: "channel", channelId });
  }
}

/**
 * Drop every cached access answer for every channel of a server. There is no
 * per-entry serverId kept on this cache (mirroring the roster access cache's
 * own reasoning, `ws/voice.ts` #534: the cache is small and invalidations
 * are rare, so a full clear costs one extra query burst rather than a second
 * index nothing else here needs), so a server-scoped write — a role change,
 * a kick, a ban, a join, an overwrite change — clears the whole thing.
 * Cross-process: see the bus topic doc comment above.
 */
export function invalidateChannelAccessForServer(): void {
  invalidateChannelAccessForServerLocally();
  if (isBusEnabled()) {
    publishToCluster(CHANNEL_ACCESS_BUS_TOPIC, { scope: "server" });
  }
}

subscribeToCluster(CHANNEL_ACCESS_BUS_TOPIC, (data) => {
  const event = data as Partial<ChannelAccessInvalidation> | null;
  if (!event || typeof event.scope !== "string") {
    return;
  }
  if (event.scope === "channel") {
    if (typeof event.channelId === "string" && event.channelId.length > 0) {
      invalidateChannelAccessForChannelLocally(event.channelId);
    }
    return;
  }
  if (event.scope === "server") {
    invalidateChannelAccessForServerLocally();
  }
});

export async function canAccessChannel(
  channelId: string,
  userId: string,
): Promise<boolean> {
  return coalesce(
    channelAccessCacheKey(channelId, userId),
    CHANNEL_ACCESS_TTL_MS,
    async () => {
      const result = await countedQuery(
        getPool(),
        "users.canAccessChannel",
        `SELECT 1 FROM channels c
         LEFT JOIN server_members sm
           ON sm.server_id = c.server_id AND sm.user_id = $2
         WHERE c.id = $1 AND ${channelVisibleSql("$2")}`,
        [channelId, userId],
      );
      return result.rows.length > 0;
    },
  );
}

/**
 * `canAccessChannel` for many channels in ONE statement: the subset of
 * `channelIds` this user may see, by the same predicate.
 *
 * For the reconnect catch-up (`sendAllVoiceRosters`), which asks it once per
 * occupied room in the cluster on every arriving socket. One query per room
 * was R pooled checkouts per socket on a fresh process, and a reconnect herd
 * multiplied that by every socket; this is one. Not cached here: the caller
 * primes its own per-pair cache with the answers.
 */
export async function accessibleChannelIds(
  channelIds: readonly string[],
  userId: string,
): Promise<Set<string>> {
  if (channelIds.length === 0) {
    return new Set();
  }
  const result = await countedQuery<{ id: string }>(
    getPool(),
    "users.accessibleChannelIds",
    `SELECT c.id FROM channels c
     LEFT JOIN server_members sm
       ON sm.server_id = c.server_id AND sm.user_id = $2
     WHERE c.id = ANY($1::uuid[]) AND ${channelVisibleSql("$2")}`,
    [[...channelIds], userId],
  );
  return new Set(result.rows.map((row) => row.id));
}

/**
 * The older name, kept because callers outside this file still use it (and one,
 * `attachments.ts`, was not part of the consolidation). `canAccessChannel` is
 * canonical; nothing should acquire a new dependency on this name.
 */
export const isChannelMember = canAccessChannel;

interface ServerMemberRow {
  id: string;
  display_name: string;
  username: string | null;
  discriminator: string | null;
  avatar_url: string | null;
  role: "owner" | "admin" | "member";
  nickname: string | null;
  role_ids: string[];
  is_character: boolean;
  handle: string | null;
  custom_status: string | null;
}

const MEMBER_LIST_TTL_MS = 30_000;

function memberListCacheKey(serverId: string): string {
  return `members:server:${serverId}`;
}

function memberPresenceCacheKey(serverId: string): string {
  return `member-presence:server:${serverId}`;
}

/** How long one `GET /members/status` answer is shared. See the route. */
export const MEMBER_STATUS_TTL_MS = 2_000;

export function memberStatusCacheKey(serverId: string): string {
  return `member-status:server:${serverId}`;
}

/**
 * Drop a server's cached member list. Call after any write that changes who
 * is in it or how they are labelled there: join, leave, kick, ban, a role
 * grant/revoke, or a nickname change — every one of those already runs
 * through `invalidateServerAudience`'s two call sites (`servers.ts`'s
 * `invalidateServerAudienceLocally`, and the direct nickname write below),
 * so this rides that existing chokepoint rather than adding a second list
 * of write paths to keep in sync.
 */
export function invalidateServerMemberList(serverId: string): void {
  // The only place any of these entries is dropped, and it always drops all
  // three (`member-cache-keys.test.ts` fails on a second one). Full keys, not a
  // prefix: `invalidateExact` drops one in O(1) rather than scanning the
  // whole cache for a string match.
  invalidateReadCacheExact(memberListCacheKey(serverId));
  invalidateReadCacheExact(memberPresenceCacheKey(serverId));
  // The shared status answer carries the roster token. Left behind, a window
  // that had just read the new list would get the old token and read it again.
  invalidateReadCacheExact(memberStatusCacheKey(serverId));
}

/**
 * Drop the cached member list of every server this user belongs to.
 *
 * Called from `announceProfile` (api/index.ts) — the one chokepoint every
 * display-name, avatar, handle and custom_status write already passes
 * through to broadcast `profile-update` — rather than a per-user index kept
 * in sync on every join/leave: a profile edit is rare enough that one extra
 * `server_members` query on the write path costs nothing next to the reload
 * storms this whole cache exists to collapse, and it can never drift out of
 * date the way a hand-maintained index could. `server/src/api/api.test.ts`
 * ("carries a claimed public handle...") pins that a handle claimed this
 * request shows up in a member list read the very next request, not up to
 * 30s later.
 */
export async function invalidateMemberListsForUser(userId: string): Promise<void> {
  const result = await getPool().query<{ server_id: string }>(
    `SELECT server_id FROM server_members WHERE user_id = $1`,
    [userId],
  );
  for (const row of result.rows) {
    invalidateServerMemberList(row.server_id);
  }
}

/**
 * Member list order, for every read that has to agree on it. The id last, so
 * two people with the same role and name never swap places between reads.
 */
const MEMBER_LIST_ORDER = `ORDER BY
  CASE sm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,
  COALESCE(sm.nickname, u.display_name) ASC,
  u.id ASC`;

async function fetchServerMembers(serverId: string): Promise<ServerMemberRow[]> {
  const result = await getPool().query<ServerMemberRow>(
    `SELECT u.id, u.display_name, u.username, u.discriminator, u.avatar_url, sm.role,
            sm.nickname, u.handle, u.custom_status,
            COALESCE(u.is_character, FALSE) AS is_character,
            COALESCE(
              (
                SELECT array_agg(rid)
                  FROM (
                    SELECT mr.role_id AS rid
                      FROM member_roles mr
                     WHERE mr.server_id = sm.server_id AND mr.user_id = sm.user_id
                    UNION ALL
                    SELECT r.id
                      FROM roles r
                      JOIN servers s ON s.id = r.server_id AND s.owner_id = sm.user_id
                     WHERE r.server_id = sm.server_id AND r.system_key = 'owner'
                  ) held
              ),
              ARRAY[]::uuid[]
            ) AS role_ids
     FROM server_members sm
     JOIN users u ON u.id = sm.user_id
     WHERE sm.server_id = $1
     ${MEMBER_LIST_ORDER}`,
    [serverId],
  );
  return result.rows;
}

/**
 * Every member of a server: the answer every viewer of that server's member
 * list sees identically, which is exactly the shape a reload storm repeats —
 * 143k calls in 16.5h of the 2026-09-13 Vultr cutover, averaging 229 rows
 * each. Cached; see `invalidateServerMemberList` for what drops it.
 */
export async function listServerMembers(serverId: string) {
  const rows = await coalesce(
    memberListCacheKey(serverId),
    MEMBER_LIST_TTL_MS,
    () => fetchServerMembers(serverId),
  );
  return rows.map((row) => ({
    id: row.id,
    displayName: row.display_name,
    username: row.username,
    discriminator: row.discriminator,
    tag: formatUserTag(row.username, row.discriminator),
    avatarUrl: row.avatar_url,
    role: row.role,
    nickname: row.nickname,
    roleIds: row.role_ids ?? [],
    isCharacter: row.is_character,
    // Claimed `pqp.gg/@` name, or null. The profile card offers Ver perfil
    // only from this field. Username and tag must never be turned into a URL.
    handle: row.handle ?? null,
    // The line under the name. Selected here rather than resolved live like
    // `status` is, because it is a stored column on a row this query already
    // joins: it costs nothing extra, and unlike presence it is still true when
    // the person is offline.
    customStatus: row.custom_status ?? null,
  }));
}

export interface MemberPresence {
  members: ReadonlyArray<{ id: string; isCharacter: boolean }>;
  /** Whether `members` is in member list order. False for a list too big to
   *  cache, where sorting every name cost more than reading it. */
  ordered: boolean;
}

async function readPresenceRows(serverId: string, order: string) {
  const result = await getPool().query<{ id: string; isCharacter: boolean }>(
    `SELECT u.id, COALESCE(u.is_character, FALSE) AS "isCharacter"
       FROM server_members sm
       JOIN users u ON u.id = sm.user_id
      WHERE sm.server_id = $1 ${order}`,
    [serverId],
  );
  return result.rows;
}

/**
 * Who is in a server and which of them are characters: all
 * `GET /members/status` needs. Every open member panel asks every 15 s, and a
 * list over `MAX_CACHEABLE_ROWS` is never cached, so reading the whole list
 * here cost a large server every name, avatar and role on every poll. Pollers
 * that arrive together share one read.
 *
 * A full list already in the cache is used instead, so this and `/members` on
 * the same instance do not answer from two different memberships.
 *
 * The flag `member_status_previous_read` reads the whole list, as before.
 */
export async function listServerMemberPresence(
  serverId: string,
): Promise<MemberPresence> {
  if (isEnabled("member_status_previous_read")) {
    const members = await listServerMembers(serverId);
    return { members, ordered: true };
  }
  const full = peekCached<ServerMemberRow[]>(
    memberListCacheKey(serverId),
    MEMBER_LIST_TTL_MS,
  );
  if (full) {
    return {
      members: full.map((row) => ({ id: row.id, isCharacter: row.is_character })),
      ordered: true,
    };
  }
  return coalesce<MemberPresence>(
    memberPresenceCacheKey(serverId),
    MEMBER_LIST_TTL_MS,
    async () => {
      const members = await readPresenceRows(serverId, "");
      return members.length > MAX_CACHEABLE_ROWS
        ? { members, ordered: false }
        : { members: await readPresenceRows(serverId, MEMBER_LIST_ORDER), ordered: true };
    },
    (presence) => presence.members.length <= MAX_CACHEABLE_ROWS,
  );
}

/**
 * These members, in member list order. Sorting the few who are not offline
 * costs far less than sorting a large server's whole list.
 */
export async function sortAsMemberList(
  serverId: string,
  userIds: readonly string[],
): Promise<string[]> {
  const result = await getPool().query<{ id: string }>(
    `SELECT u.id
       FROM server_members sm
       JOIN users u ON u.id = sm.user_id
      WHERE sm.server_id = $1 AND sm.user_id = ANY($2::uuid[])
      ${MEMBER_LIST_ORDER}`,
    [serverId, userIds],
  );
  return result.rows.map((row) => row.id);
}

export async function updateMemberRole(
  serverId: string,
  targetUserId: string,
  role: "admin" | "member",
): Promise<void> {
  if (role === "admin") {
    await getPool().query(
      `INSERT INTO member_roles (server_id, user_id, role_id)
       SELECT $1, $2, r.id FROM roles r
        WHERE r.server_id = $1 AND r.system_key = 'admin'
       ON CONFLICT DO NOTHING`,
      [serverId, targetUserId],
    );
  } else {
    await getPool().query(
      `DELETE FROM member_roles mr
        USING roles r
        WHERE mr.role_id = r.id
          AND mr.server_id = $1 AND mr.user_id = $2
          AND r.system_key IN ('admin', 'manager', 'moderator')`,
      [serverId, targetUserId],
    );
  }
  await getPool().query(
    `UPDATE server_members SET role = $3
     WHERE server_id = $1 AND user_id = $2 AND role <> 'owner'`,
    [serverId, targetUserId, role],
  );
  // A demotion narrows access without touching a single membership row:
  // `channelVisibleSql` admits owners and admins to a private channel with no
  // `channel_members` row of their own, so `admin` → `member` takes away every
  // private channel they were not explicitly added to.
  invalidateServerAudience(serverId);
  await bumpPermissionsVersion(serverId);
}

/**
 * What one person is called inside one server: their nickname there, or the
 * name on their account.
 *
 * The same `COALESCE(NULLIF(nickname, ''), display_name)` that messages,
 * polls and reactions already do in their own queries, as a function, because
 * voice needed it too and was the one surface that did not have it — so a
 * member with a nickname had their account name read out to the whole call.
 *
 * `serverId` is null for a conversation call, which belongs to no server and
 * therefore has no nickname to apply.
 */
export async function resolveMemberName(
  serverId: string | null,
  user: { id: string; display_name: string },
): Promise<string> {
  if (!serverId) {
    return user.display_name;
  }
  const result = await getPool().query<{ nickname: string | null }>(
    `SELECT nickname FROM server_members
      WHERE server_id = $1 AND user_id = $2`,
    [serverId, user.id],
  );
  const nickname = result.rows[0]?.nickname?.trim();
  return nickname ? nickname : user.display_name;
}

export async function setMemberNickname(
  serverId: string,
  userId: string,
  nickname: string | null,
): Promise<void> {
  await getPool().query(
    `UPDATE server_members SET nickname = $3
      WHERE server_id = $1 AND user_id = $2`,
    [serverId, userId, nickname],
  );
  // The one member-list-affecting write that does not run through
  // `invalidateServerAudience` — a nickname does not change who can see
  // anything, only how they are labelled.
  invalidateServerMemberList(serverId);
}

/** Remove all membership rows for a user in one server. */
async function deleteMembership(
  serverId: string,
  userId: string,
): Promise<void> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `DELETE FROM server_members WHERE server_id = $1 AND user_id = $2`,
      [serverId, userId],
    );
    await client.query(
      `DELETE FROM channel_members
       WHERE user_id = $1 AND channel_id IN (
         SELECT id FROM channels WHERE server_id = $2
       )`,
      [userId, serverId],
    );
    await client.query("COMMIT");
    invalidateServerAudience(serverId);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function leaveServer(
  serverId: string,
  userId: string,
): Promise<void> {
  const role = await getMemberRole(serverId, userId);
  if (!role) {
    throw new Error("Not a member of this server");
  }
  if (role === "owner") {
    throw new Error(
      "Transfer ownership or delete the server before leaving it",
    );
  }
  await deleteMembership(serverId, userId);
}

/**
 * Kick (and optionally ban) a member. Owners can act on anyone; admins can only
 * act on plain members, so an admin cannot depose a peer or the owner.
 */
export async function removeMember(
  serverId: string,
  actorId: string,
  targetUserId: string,
  ban: boolean,
): Promise<void> {
  if (actorId === targetUserId) {
    throw new Error("Use leave to remove yourself");
  }

  const actorRole = await getMemberRole(serverId, actorId);
  const targetRole = await getMemberRole(serverId, targetUserId);

  if (!targetRole) {
    throw new Error("Not a member of this server");
  }
  if (targetRole === "owner") {
    throw new Error("The owner cannot be removed");
  }
  if (actorRole !== "owner" && !(actorRole === "admin" && targetRole === "member")) {
    throw new Error("You do not have permission to remove this member");
  }

  await deleteMembership(serverId, targetUserId);

  if (ban) {
    await getPool().query(
      `INSERT INTO server_bans (server_id, user_id, banned_by)
       VALUES ($1, $2, $3)
       ON CONFLICT (server_id, user_id) DO NOTHING`,
      [serverId, targetUserId, actorId],
    );
  }
}

export async function isBanned(
  serverId: string,
  userId: string,
): Promise<boolean> {
  const result = await getPool().query(
    `SELECT 1 FROM server_bans WHERE server_id = $1 AND user_id = $2`,
    [serverId, userId],
  );
  return result.rows.length > 0;
}

export async function listBans(serverId: string) {
  const result = await getPool().query<{
    id: string;
    display_name: string;
    username: string | null;
    discriminator: string | null;
    avatar_url: string | null;
    created_at: Date;
  }>(
    `SELECT u.id, u.display_name, u.username, u.discriminator, u.avatar_url,
            b.created_at
     FROM server_bans b
     JOIN users u ON u.id = b.user_id
     WHERE b.server_id = $1
     ORDER BY b.created_at DESC`,
    [serverId],
  );
  return result.rows.map((row) => ({
    id: row.id,
    displayName: row.display_name,
    tag: formatUserTag(row.username, row.discriminator),
    avatarUrl: row.avatar_url,
    bannedAt: row.created_at.toISOString(),
  }));
}

export async function liftBan(
  serverId: string,
  userId: string,
): Promise<void> {
  await getPool().query(
    `DELETE FROM server_bans WHERE server_id = $1 AND user_id = $2`,
    [serverId, userId],
  );
}

/**
 * Unread counts for every channel of a server the viewer can see. A channel with
 * no `channel_reads` row counts everything, which is what a freshly joined
 * member should see.
 *
 * Server-scoped by construction: `c.server_id = $1` can only ever match
 * `kind = 'server'` rows, because the `channels_server_kind_check` constraint
 * makes a non-null server the definition of a server channel. Conversations are
 * counted by `listConversations` instead, which cannot reuse this query at all
 * — it joins through `server_members`, and a conversation has no rows there.
 *
 * A message from somebody the viewer has blocked does not count. The live
 * `channel-activity` frame already skips people who blocked the author, so
 * counting them here would make the badge that appears after a refresh
 * disagree with the badge that appeared at the time, about the same message.
 * The message is still delivered and still readable behind the client's
 * curtain — a block takes away the notification, not the content.
 *
 * --- forums --- (packages/shared/src/forums.ts, "UNREAD"). A forum post gets
 * NO row here, and a forum's row is computed differently from a channel's:
 *
 * - `count` is the number of published posts by others created after the
 *   viewer's cursor on the FORUM (capped at `FORUM_UNREAD_CAP`). A reply in a
 *   post the viewer never opened does not light the forum. That is the rule
 *   that keeps a busy forum readable, and it is also what keeps this query
 *   cheap: counted per post, a viewer who never opened 2,000 posts would make
 *   every server open count every message in all of them, from `-infinity`.
 * - `mentions` is the viewer's `message_mentions` rows inside the forum's
 *   posts, after that post's own cursor, or after the forum's when the post
 *   was never opened. Driven by the viewer's mentions
 *   (`idx_message_mentions_user`), not by the posts, so it costs the same at
 *   ten posts and at ten thousand. `@everyone` inside a post is not counted
 *   there (it is a flag on the message, not a row per member, and finding it
 *   means scanning the posts); the post itself still lights the forum.
 *
 * Chat threads keep their own rows: the web client derives which threads are
 * unread from these keys.
 */
export async function listUnread(serverId: string, userId: string) {
  // The first half of the statement, per channel. `unread_previous_sql` puts
  // the joined count back: same rows, one scan instead of one per channel.
  const previous = isEnabled("unread_previous_sql");
  const unreadMessages = `m.author_id <> $2
          AND m.created_at > COALESCE(cr.last_read_at, TIMESTAMPTZ '-infinity')
          AND ${notBlockedSql("$2", "m.author_id")}`;
  const countColumns = `COUNT(m.id)::text AS count,
              COUNT(DISTINCT CASE
                WHEN mm.user_id IS NOT NULL OR m.mention_everyone THEN m.id
              END)::text AS mentions`;
  const mentionJoin = `LEFT JOIN message_mentions mm
           ON mm.message_id = m.id AND mm.user_id = $2`;
  const channelRows = `FROM channels c
     JOIN server_members sm ON sm.server_id = c.server_id AND sm.user_id = $2
     LEFT JOIN channel_reads cr
       ON cr.channel_id = c.id AND cr.user_id = $2`;
  const counted = previous
    ? `SELECT c.id AS channel_id,
            ${countColumns}
     ${channelRows}
     LEFT JOIN messages m
       ON m.channel_id = c.id
      AND ${unreadMessages}
     ${mentionJoin}`
    : `SELECT c.id AS channel_id, unread.count, unread.mentions
     ${channelRows}
     -- Counted one channel at a time, from that channel's own cursor, so the
     -- index on (channel_id, created_at) does the skipping. Written as a plain
     -- join, the planner read every message in the database for a large
     -- account. The aggregate always returns one row, zeros included.
     CROSS JOIN LATERAL (
       SELECT ${countColumns}
         FROM messages m
         ${mentionJoin}
        WHERE m.channel_id = c.id
          AND ${unreadMessages}
     ) unread`;
  const result = await getPool().query<{
    channel_id: string;
    count: string;
    mentions: string;
  }>(
    `-- The forum roll-up below must be driven by the viewer's mention rows
     -- (idx_message_mentions_user), never by the posts. Written as a plain
     -- join, the planner was free to start from this server's forums and walk
     -- every message in every post (11k to 32k buffers at 500 posts). So the
     -- viewer's mention ids come first, alone (keyed by user, which is the
     -- index there is), and each one is then resolved by primary key through
     -- a LATERAL, which leaves the planner no other order: a message, its
     -- post, and whether that post's forum is in this server.
     WITH my_post_mentions AS MATERIALIZED (
       SELECT hit.forum_id, hit.post_id, hit.created_at
         FROM message_mentions mm
         CROSS JOIN LATERAL (
           SELECT fp.forum_id, fp.channel_id AS post_id, m.created_at
             FROM messages m
             JOIN forum_posts fp ON fp.channel_id = m.channel_id
            WHERE m.id = mm.message_id
              AND m.author_id <> $2
              AND fp.published_at IS NOT NULL
              AND ${notBlockedSql("$2", "m.author_id")}
              AND EXISTS (
                SELECT 1 FROM channels f WHERE f.id = fp.forum_id AND f.server_id = $1
              )
         ) hit
        WHERE mm.user_id = $2
     )
     ${counted}
     WHERE c.server_id = $1
       AND c.type <> 'forum'
       -- Not a forum post. Written against the parent rather than as a probe
       -- of forum_posts so it filters the channel scan itself (one hashed
       -- list of this server's forums) before the per-row visibility check:
       -- as an anti-join the planner ran it after, and paid channel_viewable
       -- once per post. A post never moves between forums and a chat thread
       -- never has a forum parent, so the two agree.
       AND NOT (
         c.type = 'thread'
         AND c.parent_id IS NOT NULL
         AND c.parent_id IN (
           SELECT f.id FROM channels f WHERE f.server_id = $1 AND f.type = 'forum'
         )
       )
       AND ${channelVisibleSql("$2")}
     ${previous ? "GROUP BY c.id" : ""}

     UNION ALL

     SELECT c.id AS channel_id,
            (SELECT COUNT(*) FROM (
               SELECT 1
                 FROM forum_posts fp
                WHERE fp.forum_id = c.id
                  AND fp.published_at IS NOT NULL
                  AND fp.created_at > COALESCE(cr.last_read_at, TIMESTAMPTZ '-infinity')
                  AND fp.author_id IS DISTINCT FROM $2
                  AND ${notBlockedSql("$2", "fp.author_id")}
                LIMIT $3
             ) fresh)::text AS count,
            COALESCE(fm.mentions, 0)::text AS mentions
     FROM channels c
     JOIN server_members sm ON sm.server_id = c.server_id AND sm.user_id = $2
     LEFT JOIN channel_reads cr
       ON cr.channel_id = c.id AND cr.user_id = $2
     -- Every forum's mentions in one pass over the viewer's mention rows,
     -- grouped by forum, rather than once per forum row.
     LEFT JOIN (
       SELECT mine.forum_id, COUNT(*) AS mentions
         FROM my_post_mentions mine
         LEFT JOIN channel_reads pr
           ON pr.channel_id = mine.post_id AND pr.user_id = $2
         LEFT JOIN channel_reads fr
           ON fr.channel_id = mine.forum_id AND fr.user_id = $2
        WHERE mine.created_at > COALESCE(
                pr.last_read_at, fr.last_read_at, TIMESTAMPTZ '-infinity')
        GROUP BY mine.forum_id
     ) fm ON fm.forum_id = c.id
     WHERE c.server_id = $1
       AND c.type = 'forum'
       AND ${channelVisibleSql("$2")}`,
    [serverId, userId, FORUM_UNREAD_CAP],
  );

  return result.rows.map((row) => ({
    channelId: row.channel_id,
    count: Number(row.count),
    mentions: Number(row.mentions),
  }));
}

/** Where this person's reading of the channel had stopped, moving nothing. */
export async function getChannelReadCursor(
  channelId: string,
  userId: string,
): Promise<Date | null> {
  const result = await getPool().query<{ last_read_at: Date }>(
    `SELECT last_read_at
       FROM channel_reads
      WHERE channel_id = $1 AND user_id = $2`,
    [channelId, userId],
  );
  return result.rows[0]?.last_read_at ?? null;
}

export async function markChannelRead(
  channelId: string,
  userId: string,
  lastReadAt?: Date,
  options: { forwardOnly?: boolean } = {},
): Promise<{ previousLastReadAt: Date | null; lastReadAt: Date }> {
  const previousLastReadAt = await getChannelReadCursor(channelId, userId);

  // "Read up to now" must use Postgres's clock: messages.created_at is NOW()
  // too, and a JS Date that is a few dozen milliseconds behind leaves the
  // message still unread. An explicit rewind (Mark unread) keeps the caller's
  // timestamp, clamped so it cannot sit in the future. `forwardOnly` (the live
  // read ack) never moves the cursor back: an ack of an older message landing
  // after the open's read would otherwise mark read messages unread again.
  if (lastReadAt && Number.isFinite(lastReadAt.getTime())) {
    const at =
      lastReadAt.getTime() > Date.now() ? new Date() : lastReadAt;
    const written = await getPool().query<{ last_read_at: Date }>(
      options.forwardOnly
        ? `INSERT INTO channel_reads (channel_id, user_id, last_read_at)
           VALUES ($1, $2, $3)
           ON CONFLICT (channel_id, user_id)
           DO UPDATE SET last_read_at =
             GREATEST(channel_reads.last_read_at, EXCLUDED.last_read_at)
           RETURNING last_read_at`
        : `INSERT INTO channel_reads (channel_id, user_id, last_read_at)
           VALUES ($1, $2, $3)
           ON CONFLICT (channel_id, user_id)
           DO UPDATE SET last_read_at = EXCLUDED.last_read_at
           RETURNING last_read_at`,
      [channelId, userId, at],
    );
    return {
      previousLastReadAt,
      lastReadAt: written.rows[0]?.last_read_at ?? at,
    };
  }

  const inserted = await getPool().query<{ last_read_at: Date }>(
    `INSERT INTO channel_reads (channel_id, user_id, last_read_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (channel_id, user_id)
     DO UPDATE SET last_read_at = NOW()
     RETURNING last_read_at`,
    [channelId, userId],
  );
  return {
    previousLastReadAt,
    lastReadAt: inserted.rows[0]?.last_read_at ?? new Date(),
  };
}
