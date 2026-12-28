import {
  DIRECTORY_ACTIVE_WINDOW_DAYS,
  DIRECTORY_MIN_HUMAN_MEMBERS,
  DIRECTORY_RECENT_WINDOW_DAYS,
  deriveCommunitySlug,
  mapCommunityFeatured,
  monthStamp,
  parseStoredCommunityLinks,
  communityLinksWithoutSupport,
  communitySupportOf,
  mergeCommunityLinks,
  type CommunityCategory,
  type CommunityFeaturedEmbed,
  type CommunityJoinVia,
  type CommunityLanguage,
  type CommunityLink,
  type CommunityListingNudge,
  type CommunitySettings,
  type CommunitySummary,
  type PublicCommunity,
} from "@pqp/shared";
import { getPool } from "../db.js";
import { isEnabled } from "../lib/flags.js";
import { invalidateServerAudience } from "./servers.js";
import { recordActivationStep } from "./activation.js";
// A cycle (default-community.ts imports this file), and a harmless one: only a
// function is read, and only at call time.
import { defaultCommunitySlug } from "./default-community.js";

/**
 * Communities — a public page per room, a directory of the rooms that asked to
 * be browsed, and the join path that needs no invite.
 *
 * TWO SWITCHES, AND KNOWING WHICH IS WHICH IS HOW THIS FILE READS.
 *
 *   `is_community`        THE ADDRESS. `pqp.gg/c/<slug>` answers, anybody
 *                         holding the link can read the poster and join with
 *                         one tap. Manage Server sets it.
 *   `is_community_listed` THE DIRECTORY. On top of the address, the room is
 *                         browsable and searchable by every signed-in account,
 *                         so strangers who were sent nothing can find it. The
 *                         owner's alone.
 *
 * Every read path in this file picks one of the two, deliberately:
 * `DIRECTORY_SQL` for anything a stranger BROWSES into, `ADDRESSED_SQL` (and
 * its viewer-less twins) for anything reached by holding the link. Getting that
 * choice wrong in either direction is the bug this split can produce — an
 * unlisted community leaking into the grid, or a link the owner handed out
 * answering 404.
 *
 * FOUR RULES HOLD THIS FILE TOGETHER, and every function exists to keep one of
 * them true:
 *
 * 1. THE FLAG IS CHECKED AT THE ROUTE, NOT HERE. `isCommunitiesEnabled` is
 *    exported from this module and called by `api/index.ts` before any handler
 *    body runs, so a deployment with the flag off answers 404 for every path in
 *    the feature and never reaches this file at all. Putting the check inside
 *    each function would mean the day somebody adds a fifth one, the fifth one
 *    is unflagged.
 *
 * 2. NOBODY BROWSES ANONYMOUSLY. Every read takes a `viewerId` and is called
 *    from a route behind the same auth every other `/api` route has. That is
 *    not decoration: pqp runs an 18+ gate with a real date-of-birth check
 *    (`services/age-gate.ts`), and a directory readable without signing in
 *    would route around it — an age gate you can browse past is not one. It is
 *    also what makes rule 3 expressible at all.
 *
 * 3. A BAN IS INVISIBILITY, NOT A REFUSAL AT THE DOOR. A server you are banned
 *    from does not appear in your directory, does not appear in your search
 *    results, and cannot be joined. Listing it and refusing the join would tell
 *    a banned person exactly where they are unwelcome and hand them a page to
 *    hammer; and the ban already outlives membership by design, which is the
 *    whole reason `server_bans` is a separate table.
 *
 * 4. A REPORT ABOUT A COMMUNITY DOES NOT GO TO ITS OWNER. That rule lives in
 *    `reports.ts` (see `resolveServerSubject`), and the operator's counterpart
 *    — `is_community_suspended`, settable only with the DATABASE_URL — is
 *    enforced here, in the one predicate every read path shares.
 */

/**
 * Whether this deployment has communities at all.
 *
 * DEFAULT OFF, AND THE DEFAULT IS THE POINT. Building a public directory of
 * joinable rooms is what moves a Brazilian instance out of the bucket the STF's
 * 26 June 2025 Art. 19 ruling still shelters (e-mail, private meetings, instant
 * messaging) and into "platform hosting public content", with a duty of care
 * attached — see docs/research/communities-orkut.html §08. That is a decision an
 * operator makes deliberately, with the moderation duty understood, and never
 * one they back into by upgrading.
 *
 * READ PER CALL rather than captured at module load, matching
 * `isInstanceModerator` and `isGifSearchConfigured`: a restart is all it should
 * take to change, and tests set it without import-order games.
 *
 * WHERE A PERCENTAGE ROLLOUT WOULD GO. This function is the single choke point
 * — every route calls it and nothing else asks the question — so a later
 * per-user or percentage rollout is a change of signature here (taking the
 * viewer) plus the call sites the type checker then points at, and nothing else.
 * Deliberately not built now: a bucketing scheme with no traffic to bucket is
 * machinery whose behaviour nobody can observe.
 */
export function isCommunitiesEnabled(): boolean {
  return process.env.COMMUNITIES_ENABLED === "true";
}

/**
 * The two predicates, each written once. `$1` is always the viewer.
 *
 * `ADDRESSED_SQL` is "this room has a public page, and it is not suspended, and
 * you are not banned from it" — the test for anything reached by HOLDING THE
 * LINK. `DIRECTORY_SQL` adds the one column that separates a room that can be
 * found from a room that can be reached.
 *
 * Written once each because "what is browsable" and "what is reachable" are two
 * questions, and a second copy of either answer is how a suspended community
 * stays visible in search after being pulled from the grid.
 */
const ADDRESSED_SQL = `s.is_community
   AND NOT s.is_community_suspended
   AND NOT EXISTS (
     SELECT 1 FROM server_bans b WHERE b.server_id = s.id AND b.user_id = $1
   )`;

const DIRECTORY_SQL = `${ADDRESSED_SQL}
   AND s.is_community_listed`;

/**
 * A person, as opposed to the house cast, a webhook's pseudo-row or a
 * labelled bot. `u` is whatever alias the caller gave `users`.
 */
const HUMAN_SQL = (u: string) =>
  `NOT (${u}.is_character OR ${u}.is_webhook OR ${u}.is_bot)`;

/**
 * Two numbers per community for the quality bar and the browse order, as one
 * LATERAL so both the directory and the owner nudge read them the same way.
 *
 *   `humans`        people in the room, counted only up to the bar (the QG has
 *                   thousands and the question is "at least three").
 *   `last_human_at` the newest message a person wrote, inside the active
 *                   window, or NULL. Asked per channel newest first on
 *                   `idx_messages_channel_created`, and bounded by the window,
 *                   so a channel the cast talks in alone never walks its whole
 *                   history.
 *
 * `$min` and `$days` are parameter placeholders the caller fills.
 */
function activitySql(min: string, days: string): string {
  return `LEFT JOIN LATERAL (
     SELECT
       (SELECT COUNT(*)::int FROM (
          SELECT 1 FROM server_members hm
            JOIN users hu ON hu.id = hm.user_id
           WHERE hm.server_id = s.id AND ${HUMAN_SQL("hu")}
           LIMIT ${min}
        ) h) AS humans,
       (SELECT MAX(lm.created_at) FROM channels c
          CROSS JOIN LATERAL (
            SELECT msg.created_at FROM messages msg
              JOIN users au ON au.id = msg.author_id
             WHERE msg.channel_id = c.id
               AND msg.created_at > NOW() - make_interval(days => ${days})
               AND msg.system_kind IS NULL
               AND ${HUMAN_SQL("au")}
             ORDER BY msg.created_at DESC
             LIMIT 1
          ) lm
         WHERE c.server_id = s.id) AS last_human_at
   ) act ON TRUE`;
}

/**
 * The bar itself, over the columns `activitySql` produced. `$slug` is the
 * instance's default community, which always passes: it is where every new
 * account lands, and a quiet week there must never empty the directory's
 * first card.
 */
function qualitySql(min: string, slug: string): string {
  return `(
     (${slug}::text IS NOT NULL AND s.community_slug = ${slug}::text)
     OR (act.humans >= ${min} AND act.last_human_at IS NOT NULL)
   )`;
}

/**
 * The columns a stranger may read. Deliberately narrower than `SERVER_COLUMNS`
 * in servers.ts — no `owner_id`, no retention policy, no SSO domain. See
 * `communitySummarySchema`: this is the public projection of a server and
 * nothing that is not already visible to anyone who joined belongs in it.
 */
const DIRECTORY_COLUMNS = `s.id, s.name, s.community_slug, s.community_tagline,
  s.community_category, s.community_language, s.member_count, s.created_at,
  s.icon_url, s.banner_url,
  EXISTS (
    SELECT 1 FROM server_members m WHERE m.server_id = s.id AND m.user_id = $1
  ) AS joined`;

interface DirectoryRow {
  id: string;
  name: string;
  community_slug: string | null;
  community_tagline: string | null;
  community_category: CommunityCategory;
  community_language: CommunityLanguage;
  member_count: number;
  created_at: Date;
  icon_url: string | null;
  banner_url: string | null;
  joined: boolean;
}

function toSummary(row: DirectoryRow): CommunitySummary {
  return {
    id: row.id,
    name: row.name,
    // Null on a listing that predates slugs and whose name could not be folded
    // into one. The card hides its share button rather than offering a URL that
    // 404s — see `deriveCommunitySlug` and the backfill in schema.sql.
    slug: row.community_slug,
    tagline: row.community_tagline,
    category: row.community_category,
    language: row.community_language,
    memberCount: row.member_count,
    joined: row.joined,
    createdAt: row.created_at.toISOString(),
    // Root-relative, resolved against the API base by whichever client renders
    // the card — the same treatment `avatarUrl` gets everywhere else.
    iconUrl: row.icon_url,
    bannerUrl: row.banner_url,
  };
}

export interface ListCommunitiesOptions {
  category?: CommunityCategory | null;
  /**
   * `null` (or absent) is "every language", which is what the chip row's "todos"
   * segment sends. Orthogonal to `category` — the two narrow independently and
   * compose, so "futebol + en" is one room and "futebol + pt" is the rest.
   */
  language?: CommunityLanguage | null;
  /** Already trimmed and validated by `communitySearchQuerySchema`. */
  search?: string | null;
  limit: number;
  offset: number;
}

export interface CommunityListPage {
  communities: CommunitySummary[];
  hasMore: boolean;
}

/**
 * One page of the directory.
 *
 * ORDER IS RECENT ACTIVITY, THEN SIZE, and there is no ranking model behind
 * it. Rooms where a person wrote in the last `DIRECTORY_RECENT_WINDOW_DAYS`
 * come first, biggest first inside that group; then everything else, biggest
 * first. Two sorts a person can explain are worth more here than a score
 * nobody can: "the ones talking right now, the big ones first" is what a
 * stranger opening a directory wants. The newest human message, then
 * `created_at DESC` and `id` close the order so pagination is stable.
 *
 * THE QUALITY BAR APPLIES TO BROWSING AND NOT TO SEARCH. A listed room is
 * browsable while it has `DIRECTORY_MIN_HUMAN_MEMBERS` people in it and a
 * person wrote in it within `DIRECTORY_ACTIVE_WINDOW_DAYS` (the instance's
 * default community always passes). It is a read-time filter, never a write:
 * nobody's listing is switched off, and a room that comes back to life comes
 * back to the grid on its own. Somebody typing the exact name of the community
 * their friend made an hour ago is not browsing, and answering "nothing found"
 * for a server that plainly exists is the one behaviour that reads as broken
 * rather than as curation. The bar replaced `COMMUNITY_MEMBER_FLOOR` here, and
 * is strictly above it.
 *
 * A COMMUNITY YOU ARE ALREADY IN STAYS LISTED, carrying `joined: true` so the
 * card offers "open" instead of "join". Hiding it would make the directory
 * disagree with itself the moment you joined something from it — the card you
 * just clicked would vanish — and there is nothing to protect: you can already
 * see the server.
 *
 * Offset pagination rather than a keyset cursor, deliberately. The order key is
 * `member_count`, which changes under the reader as people join, so a keyset
 * cursor over it is not the stability guarantee it looks like; and the page
 * budget here is a few hundred rows behind a feature flag, where LIMIT/OFFSET
 * costs nothing measurable. `hasMore` is derived by asking for one row more
 * than the page and dropping it, so the client never has to guess.
 */
export async function listCommunities(
  viewerId: string,
  options: ListCommunitiesOptions,
): Promise<CommunityListPage> {
  const params: unknown[] = [viewerId];
  const filters: string[] = [DIRECTORY_SQL];
  const param = (value: unknown, cast = "") => {
    params.push(value);
    return `$${params.length}${cast}`;
  };

  const minHumans = param(DIRECTORY_MIN_HUMAN_MEMBERS, "::int");
  const activeDays = param(DIRECTORY_ACTIVE_WINDOW_DAYS, "::int");
  const recentDays = param(DIRECTORY_RECENT_WINDOW_DAYS, "::int");

  if (options.category) {
    filters.push(`s.community_category = ${param(options.category)}`);
  }

  // Applied to SEARCH AS WELL as to browsing, unlike the quality bar: the bar
  // is a curation heuristic the searcher is deliberately exempt from, and this
  // is a filter they set on purpose one control away from the search box.
  // Ignoring it there would answer a narrowed request with unnarrowed results.
  if (options.language) {
    filters.push(`s.community_language = ${param(options.language)}`);
  }

  if (options.search) {
    // `%` and `_` are LIKE metacharacters; a search for "100%" must not become
    // a wildcard. Escaped here rather than in the schema because it is a
    // property of this query and not of the string.
    const pattern = param(
      `%${options.search.replace(/[%_\\]/g, "\\$&")}%`,
    );
    filters.push(
      `(s.name ILIKE ${pattern} ESCAPE '\\'
        OR s.community_tagline ILIKE ${pattern} ESCAPE '\\')`,
    );
  } else {
    // Browsing only. See the note above on why search is exempt.
    filters.push(qualitySql(minHumans, param(defaultCommunitySlug())));
  }

  const limitParam = param(options.limit + 1);
  const offsetParam = param(options.offset);

  const result = await getPool().query<DirectoryRow>(
    `SELECT ${DIRECTORY_COLUMNS}
     FROM servers s
     ${activitySql(minHumans, activeDays)}
     WHERE ${filters.join(" AND ")}
     ORDER BY (act.last_human_at > NOW() - make_interval(days => ${recentDays})) IS TRUE DESC,
              s.member_count DESC,
              act.last_human_at DESC NULLS LAST,
              s.created_at DESC, s.id DESC
     LIMIT ${limitParam} OFFSET ${offsetParam}`,
    params,
  );

  const rows = result.rows.slice(0, options.limit);
  return {
    communities: rows.map(toSummary),
    hasMore: result.rows.length > options.limit,
  };
}

/**
 * The owner's one-time question: "this room has a public address, should it
 * be in the directory too?"
 *
 * Asked about at most one room, and only one that would actually show up if
 * the owner said yes: it passes the same bar `listCommunities` browses with,
 * so the card never invites an empty shell into the directory. Owner only
 * (listing is the owner's switch, see `updateCommunitySettings`), addressed,
 * not listed, not suspended. The biggest qualifying room wins when there are
 * several.
 *
 * `null` once the account has seen the card (`communityListingNudgeAt` in
 * preferences, stamped by the client when it paints). The runtime flag
 * `community_listing_nudge` and `COMMUNITIES_ENABLED` are checked at the route,
 * per rule 1 at the top of this file.
 */
export async function findListingNudge(
  ownerId: string,
): Promise<CommunityListingNudge> {
  const result = await getPool().query<{
    id: string;
    name: string;
    icon_url: string | null;
  }>(
    `SELECT s.id, s.name, s.icon_url
       FROM servers s
       ${activitySql("$2::int", "$3::int")}
      WHERE s.owner_id = $1
        AND s.is_community
        AND NOT s.is_community_listed
        AND NOT s.is_community_suspended
        AND ${qualitySql("$2::int", "$4")}
        AND NOT EXISTS (
          SELECT 1 FROM user_preferences p
           WHERE p.user_id = $1 AND p.settings ? 'communityListingNudgeAt'
        )
      ORDER BY s.member_count DESC, s.created_at DESC, s.id DESC
      LIMIT 1`,
    [
      ownerId,
      DIRECTORY_MIN_HUMAN_MEMBERS,
      DIRECTORY_ACTIVE_WINDOW_DAYS,
      defaultCommunitySlug(),
    ],
  );
  const row = result.rows[0];
  return row ? { serverId: row.id, name: row.name, iconUrl: row.icon_url } : null;
}

/**
 * How the caller arrived, and therefore which of the two predicates applies.
 *
 *  - `"directory"`: they browsed or deep-linked into the grid, so the community
 *    has to be LISTED. An unlisted room must be as absent here as a private one.
 *  - `"addressed"`: they hold the link (`?join=<slug>`, the public page's CTA),
 *    so an address is enough. Refusing here would break the one thing the split
 *    exists to allow — handing a link to an audience without opening the
 *    directory door.
 *
 * Not a boolean, because `getCommunity(id, true)` at a call site says nothing
 * about which way round `true` is.
 */
export type CommunityScope = "directory" | "addressed";

/**
 * One community, by id, as a card.
 *
 * Subject to the predicate its `scope` names — a suspended community, a private
 * server, or one the viewer is banned from is "not found" and not "forbidden"
 * under either. The distinction matters: a 403 confirms the id names something.
 */
export async function getCommunity(
  viewerId: string,
  serverId: string,
  scope: CommunityScope = "directory",
): Promise<CommunitySummary | null> {
  const result = await getPool().query<DirectoryRow>(
    `SELECT ${DIRECTORY_COLUMNS}
     FROM servers s
     WHERE s.id = $2 AND ${scope === "directory" ? DIRECTORY_SQL : ADDRESSED_SQL}`,
    [viewerId, serverId],
  );
  const row = result.rows[0];
  return row ? toSummary(row) : null;
}

export type JoinCommunityResult =
  | { ok: true; serverId: string; serverName: string; joinedNow: boolean }
  | { ok: false; reason: "not_found" | "banned" };

/**
 * The door this join came through, for `server_members.join_source`.
 *
 * `CommunityJoinVia` is the three values a client can actually claim (the
 * address page, the directory card, the QG corner-card hint);
 * `"default_placement"` is a fourth, server-only value for the one caller
 * that is not a person tapping anything: `placeInDefaultCommunity` in
 * default-community.ts, first-run placement into the instance's default
 * room.
 */
export type JoinCommunitySource = CommunityJoinVia | "default_placement";

/**
 * Join a community. No invite, no approval, one tap.
 *
 * ADDRESSED IS ENOUGH, AND THAT IS THE JOIN DECISION THE SPLIT MADE. A room
 * that is not in the directory but has handed out `pqp.gg/c/<slug>` admits the
 * people holding that link, exactly as before: the owner's purpose in taking an
 * address is to give their audience a way in, and a link that opens a page with
 * a door that does not work would be a worse product than no page. What being
 * unlisted removes is the ability to be FOUND by somebody who was sent nothing.
 *
 * MODELLED ON `redeemInvite` AND `joinServerBySso` RATHER THAN BESIDE THEM,
 * because the three differ only in what authorises the join and agree on
 * everything that matters: hold the server row `FOR UPDATE`, re-check the ban
 * inside the transaction, `INSERT ... ON CONFLICT DO NOTHING`, and invalidate
 * the audience cache only when a row was actually written. What is deliberately
 * NOT shared is the invite's use-counting — there is no invite to burn.
 *
 * IDEMPOTENT, and that is load-bearing rather than incidental. The client
 * navigates to the server immediately after this resolves, so a double tap, a
 * retry after a timeout, or a card clicked twice all have to be the same join —
 * and `joinedNow` is what lets the caller tell "welcome" from "you were already
 * here" without a second query.
 *
 * THE ADDRESS IS RE-CHECKED UNDER THE LOCK, not read from what the card showed.
 * An owner turning the public page off, or an operator suspending it, must beat
 * a join that already had the card on screen — otherwise the window between
 * "pull the page" and "the tab refreshes" is a window in which a room nobody can
 * reach any more still admits people.
 *
 * The member floor is NOT re-checked here. It is a browsing heuristic, not a
 * permission; refusing to admit the second member of a community would make the
 * floor unreachable and every new community permanently empty.
 *
 * `options.via` names the door onto the membership row (`join_source`), so a
 * count of joins can tell the public address apart from the directory apart
 * from a first-run placement. Absent (a caller that predates this, or a
 * request whose body did not carry one) writes NULL, meaning "some door
 * joined this person", same as `join_ref` has always done for the doors it
 * does not name.
 */
export async function joinCommunity(
  serverId: string,
  userId: string,
  options: { via?: JoinCommunitySource | null } = {},
): Promise<JoinCommunityResult> {
  const client = await getPool().connect();
  let joined: { serverName: string; joinedNow: boolean };
  try {
    await client.query("BEGIN");

    const serverResult = await client.query<{
      id: string;
      name: string;
      is_community: boolean;
      is_community_suspended: boolean;
    }>(
      `SELECT id, name, is_community, is_community_suspended
       FROM servers WHERE id = $1 FOR UPDATE`,
      [serverId],
    );
    const server = serverResult.rows[0];
    // "Does not exist", "is not a community" and "has been suspended" are one
    // answer on purpose: a different reply for each would let a stranger
    // enumerate server ids and read the operator's moderation decisions off the
    // API.
    if (!server || !server.is_community || server.is_community_suspended) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "not_found" };
    }

    const banned = await client.query(
      `SELECT 1 FROM server_bans WHERE server_id = $1 AND user_id = $2`,
      [serverId, userId],
    );
    if (banned.rows.length > 0) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "banned" };
    }

    const inserted = await client.query(
      `INSERT INTO server_members (server_id, user_id, role, join_source)
       VALUES ($1, $2, 'member', $3)
       ON CONFLICT DO NOTHING`,
      [serverId, userId, options.via ?? null],
    );

    await client.query("COMMIT");
    joined = { serverName: server.name, joinedNow: (inserted.rowCount ?? 0) > 0 };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  // After the release: these take their own pooled connections.
  if (joined.joinedNow) {
    // Same reasoning as `joinServerBySso`: the cache is widening, so missing
    // it costs a few silent seconds rather than a leak — and "you joined and
    // the room went quiet" is a bad first minute.
    invalidateServerAudience(serverId, { joinedUserId: userId });
    // The server bot's welcome, when it has one on. Not awaited: a post in a
    // channel is no reason for the join to wait, and it never throws.
    void import("./bots.js").then((bots) => bots.welcomeNewMember(serverId, userId)).catch(() => {});
    // Funnel step `first_join`, after the commit. This is also the
    // default-community landing path (services/default-community.ts calls
    // joinCommunity), so a first-run placement counts as the first join too.
    await recordActivationStep(userId, "first_join");
  }
  return { ok: true, serverId, serverName: joined.serverName, joinedNow: joined.joinedNow };
}

/**
 * One community, by its public slug, for anybody on the internet.
 *
 * THE THIRD UNAUTHENTICATED READ IN THE PRODUCT, and the first that answers
 * with a room. Rule 2 at the top of this file — "nobody browses anonymously" —
 * is deliberately NOT weakened by it, and the distinction is the whole design:
 * this is not a browse. There is no list route, no prefix route and no search
 * here; the caller must already hold the exact slug, which means somebody sent
 * them the link. The 18+ gate that rule 2 protects still stands in front of
 * every door — reading a poster is not walking in, and the CTA on this page
 * leads to sign-up and the age gate like every other door does.
 *
 * NOT BEING IN THE DIRECTORY CHANGES NOTHING HERE. This page is the address,
 * and the address is the switch this query reads; a community that took a link
 * without opening the directory door renders exactly as a listed one does,
 * which is the entire point of the split.
 *
 * SUSPENDED AND ADDRESS-LESS ARE THE SAME 404 AS UNKNOWN. `LISTED_SQL` cannot be
 * reused because it takes a viewer for the ban check and there is none here, so
 * the two predicates it does carry are restated: a suspended community and a
 * private server both answer exactly as a slug nobody holds does. Answering
 * them apart would publish the operator's moderation decisions to anybody with
 * a URL, and would turn this into a probe for which rooms exist.
 *
 * NO BAN CHECK, and none is possible or wanted. There is no viewer to be banned;
 * the page carries nothing a banned person could not read off the directory
 * before they were banned, and the join behind the CTA re-checks the ban under
 * a lock the way it always has.
 */
export interface PublicCommunityRow {
  id: string;
  name: string;
  community_slug: string;
  community_tagline: string | null;
  community_about: string | null;
  community_links: unknown;
  community_featured_kind: string | null;
  community_featured_embed_url: string | null;
  community_featured_url: string | null;
  community_category: CommunityCategory;
  member_count: number;
  icon_url: string | null;
  banner_url: string | null;
  created_at: Date;
}

/**
 * The poster, from a row. Shared by the community page's own read and by the
 * Baú post page, which joins these columns onto its post query to answer in one
 * round trip, so the two can never draw a community differently.
 */
export function toPublicCommunity(row: PublicCommunityRow): PublicCommunity {
  return {
    slug: row.community_slug,
    name: row.name,
    tagline: row.community_tagline,
    about: row.community_about,
    // The stranger's poster carries no support link. A Pix key is a person's
    // CPF, phone or e-mail and the payment page is for the card a member sees
    // on a locked post; neither belongs on a page anybody can read. Showing a
    // support button on `/c/` is its own decision.
    links: communityLinksWithoutSupport(
      parseStoredCommunityLinks(row.community_links),
    ),
    featured: mapCommunityFeatured({
      kind: row.community_featured_kind,
      embedUrl: row.community_featured_embed_url,
      imageUrl: row.community_featured_url,
    }),
    category: row.community_category,
    memberCount: row.member_count,
    iconUrl: row.icon_url,
    bannerUrl: row.banner_url,
    // Month granularity, the rule the public profile already follows: a room's
    // exact creation second is nobody's business and "desde julho de 2026" is
    // the whole of what a stranger gets from it anyway.
    createdMonth: monthStamp(row.created_at),
    // The signed-out live preview's door, only while its flag is on for this
    // community. Absent otherwise, so the body is what it always was. The id
    // is read to ask the flag and goes no further.
    ...(isEnabled("live_preview", { serverId: row.id })
      ? { livePreview: true as const }
      : {}),
  };
}

export async function getPublicCommunity(
  slug: string,
): Promise<PublicCommunity | null> {
  const result = await getPool().query<PublicCommunityRow>(
    `SELECT s.id, s.name, s.community_slug, s.community_tagline, s.community_about,
            s.community_links, s.community_featured_kind,
            s.community_featured_embed_url, s.community_featured_url,
            s.community_category, s.member_count, s.icon_url, s.banner_url,
            s.created_at
       FROM servers s
      WHERE s.community_slug = $1
        AND s.is_community
        AND NOT s.is_community_suspended`,
    [slug],
  );
  const row = result.rows[0];
  return row ? toPublicCommunity(row) : null;
}

/**
 * Resolve a public slug to the server id behind it — for SIGNED-IN callers.
 *
 * The other half of `?join=<slug>`, and the exact counterpart of
 * `findUserIdByHandle`: the public page deliberately carries no id, because a
 * stranger needs a poster and has no business with an identifier they could
 * feed to another endpoint. Somebody who has signed in does, and the join this
 * feeds re-checks the listing, the suspension and the ban under a lock anyway.
 */
export async function findCommunityIdBySlug(
  slug: string,
): Promise<string | null> {
  const result = await getPool().query<{ id: string }>(
    `SELECT id FROM servers
      WHERE community_slug = $1 AND is_community AND NOT is_community_suspended`,
    [slug],
  );
  return result.rows[0]?.id ?? null;
}

type CommunitySettingsRow = {
  is_community: boolean;
  is_community_listed: boolean;
  community_slug: string | null;
  community_tagline: string | null;
  community_about: string | null;
  community_links: unknown;
  community_featured_kind: string | null;
  community_featured_embed_url: string | null;
  community_featured_url: string | null;
  community_category: CommunityCategory;
  community_language: CommunityLanguage;
  is_community_suspended: boolean;
};

function settingsFromRow(row: CommunitySettingsRow): CommunitySettings {
  return {
    isCommunity: row.is_community,
    isListed: row.is_community_listed,
    slug: row.community_slug,
    tagline: row.community_tagline,
    about: row.community_about,
    links: parseStoredCommunityLinks(row.community_links),
    featured: mapCommunityFeatured({
      kind: row.community_featured_kind,
      embedUrl: row.community_featured_embed_url,
      imageUrl: row.community_featured_url,
    }),
    category: row.community_category,
    language: row.community_language,
    suspended: row.is_community_suspended,
  };
}

const SETTINGS_COLUMNS = `is_community, is_community_listed, community_slug,
  community_tagline, community_about, community_links, community_featured_kind,
  community_featured_embed_url, community_featured_url, community_category,
  community_language, is_community_suspended`;

/** The panel's own view of its server's two switches. */
export async function getCommunitySettings(
  serverId: string,
): Promise<CommunitySettings | null> {
  const result = await getPool().query<CommunitySettingsRow>(
    `SELECT ${SETTINGS_COLUMNS} FROM servers WHERE id = $1`,
    [serverId],
  );
  const row = result.rows[0];
  if (!row) {
    return null;
  }
  return settingsFromRow(row);
}

export interface CommunityUpdate {
  /** The public address at `pqp.gg/c/<slug>`. Manage Server may move it. */
  isCommunity?: boolean;
  /** The directory. The owner may move it, and nobody else. */
  isListed?: boolean;
  /** Explicit null clears; absent leaves it. */
  tagline?: string | null;
  about?: string | null;
  links?: CommunityLink[];
  /**
   * The one support link (a payment page or Pix text). Null clears it, absent
   * leaves it, and so does a patch that only sends `links`: the two boxes are
   * edited separately and neither may wipe the other.
   */
  support?: CommunityLink | null;
  /** Null clears youtube, twitch, and an uploaded image. */
  featured?: CommunityFeaturedEmbed | null;
  category?: CommunityCategory;
  /**
   * The address the owner typed. Absent means "derive one if this listing has
   * none yet, otherwise leave it alone" — see `updateCommunitySettings`.
   */
  slug?: string;
  /** Absent leaves it — the column's default is what makes a new listing `pt`. */
  language?: CommunityLanguage;
}

/**
 * What the caller is allowed to move, as opposed to what they asked to move.
 *
 * ONE FIELD, AND IT IS THE ONLY SPLIT THAT EXISTS. Editing a community's pitch,
 * its category, its language and its public address is Manage Server, the same
 * bit that already renames the server and replaces its icon and its banner.
 * Putting the server in the public directory is the owner's, and only the
 * owner's: that is the change that makes the room findable and joinable by
 * strangers who were never sent anything, and it is the one carrying the
 * moderation duty (docs/CONTENT_SAFETY.md §Communities).
 */
export interface CommunityUpdateActor {
  /** True only for the server's owner. */
  mayChangeListing: boolean;
}

/** Postgres' unique-violation SQLSTATE. Same arbiter `claimHandle` leans on. */
const UNIQUE_VIOLATION = "23505";

/**
 * Why a listing could not take an address. Never a sentence — the route turns
 * it into one, in the language it answers in.
 *
 *  - `taken`: another LISTED community already holds it. The unique index said
 *    so, which is the only thing that can.
 *  - `underivable`: no slug was sent and the name folds to nothing usable
 *    (pure emoji, two characters). Not the owner's fault and not a bad name —
 *    the answer is a field, not a rejection of the name.
 */
export type CommunitySlugRefusal = "taken" | "underivable";

export class CommunitySlugError extends Error {
  constructor(readonly reason: CommunitySlugRefusal) {
    super("That community address cannot be used");
    this.name = "CommunitySlugError";
  }
}

/**
 * The listing switch was moved by somebody who may edit the server but does not
 * own it.
 *
 * A SEPARATE ERROR RATHER THAN A CHECK AT THE ROUTE, because it runs INSIDE the
 * transaction, against the row this write is about to replace, under the same
 * `FOR UPDATE` lock everything else here uses. A route-level "read the current
 * value, compare, then patch" would answer correctly almost always and leave
 * one window open: an owner listing the community in the moment between an
 * admin's read and their write, whose listing the admin's `isCommunity: false`
 * would then silently undo. The lock closes it.
 *
 * Only a CHANGE is refused. An admin's save carries the whole form, so a patch
 * that repeats the listing value it just read is not an attempt to flip
 * anything and must not fail.
 */
export type CommunityListingRefusal =
  /** The directory switch itself was moved by somebody who does not own the room. */
  | "listing"
  /**
   * The ADDRESS was turned off on a room that is in the directory, which would
   * have taken the listing down with it. A non-owner may set and edit the
   * address; they may not empty the directory card by the back door.
   */
  | "cascade";

export class CommunityListingForbiddenError extends Error {
  constructor(readonly reason: CommunityListingRefusal) {
    super("Only the owner can change this community's directory listing");
    this.name = "CommunityListingForbiddenError";
  }
}

/**
 * Listing was asked for on a room with no public address.
 *
 * REFUSED RATHER THAN TURNING BOTH ON. "Put us in the directory" and "publish a
 * page about us" are different sentences, and a switch that silently flips a
 * second switch is how somebody ends up published without having said so. The
 * panel keeps the directory control disabled until the address is on, so a
 * request that reaches this has skipped a step rather than answered a question.
 */
export class CommunityListingNeedsAddressError extends Error {
  constructor() {
    super("A community needs a public address before it can be listed");
    this.name = "CommunityListingNeedsAddressError";
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: string }).code === UNIQUE_VIOLATION
  );
}

/**
 * Apply the owner's opt-in, and hand back both sides of the change.
 *
 * SAME SHAPE AS `updateMessageRetention` AND `updateSsoEmailDomain`, and for
 * the same reason: a `UPDATE ... RETURNING` only knows what the row became, and
 * an audit entry that cannot say what it was is not an audit entry. The `FOR
 * UPDATE` read is what makes the before-value the one this write actually
 * replaced rather than whatever a concurrent PATCH left behind.
 *
 * THE TWO SWITCHES MOVE UNDER FOUR RULES, and all four are enforced here rather
 * than at the route, because all four need the row this write is replacing:
 *
 *  1. Only the owner moves `is_community_listed` (`mayChangeListing`).
 *  2. Turning the ADDRESS off takes the listing with it — a directory card
 *     whose share button leads nowhere is worse than a card that went away —
 *     and because that is a listing change, a non-owner is refused it
 *     (`"cascade"`) instead of being allowed to empty the directory sideways.
 *  3. Listing without an address is refused, never auto-corrected.
 *  4. The slug is derived on the transition into ADDRESSED, not into listed:
 *     the address is what needs one.
 *
 * SUSPENSION IS NOT WRITEABLE HERE and there is no code path that writes it.
 * An owner relisting a suspended community sets the switches back and changes
 * nothing — `is_community_suspended` still keeps it out of every read path.
 * That is the intended behaviour, not an oversight: the operator's decision has
 * to outrank the owner's or it is not a moderation tool.
 *
 * THE SLUG IS THE ONE FIELD THAT CAN REFUSE THE WHOLE PATCH. Three rules:
 *
 *  1. An explicit `slug` always wins, and always for an address that is on or
 *     going on. Nothing derives over the top of a choice somebody typed.
 *  2. With no explicit slug, one is DERIVED FROM THE NAME on the transition
 *     into ADDRESSED — and only when the row has none. A community that already
 *     has an address keeps it through a rename, because the address is in
 *     screenshots and the name is not.
 *  3. A collision is `taken` and an underivable name is `underivable`, and both
 *     roll the transaction back. A public switch with no page behind it, or a
 *     machine-suffixed `valorant-2` nobody chose, are both worse than asking
 *     one question.
 *
 * THE UNIQUE INDEX DECIDES, not a pre-check — the same argument `claimHandle`
 * makes at length. Two owners opting in with the same name in the same second
 * both see "free"; there is no arrangement of SELECT-then-UPDATE that closes
 * that window, so this attempts the write and converts the 23505.
 */
export async function updateCommunitySettings(
  serverId: string,
  update: CommunityUpdate,
  actor: CommunityUpdateActor,
): Promise<{
  settings: CommunitySettings;
  previous: CommunitySettings;
  previousFeaturedKey: string | null;
} | null> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const before = await client.query<
      CommunitySettingsRow & { name: string; community_featured_key: string | null }
    >(
      `SELECT name, ${SETTINGS_COLUMNS}, community_featured_key
       FROM servers WHERE id = $1 FOR UPDATE`,
      [serverId],
    );
    const previousRow = before.rows[0];
    if (!previousRow) {
      await client.query("ROLLBACK");
      return null;
    }

    // Rule 3: listing needs an address, and asking for one without the other is
    // a refusal rather than a correction.
    const willBeAddressed = update.isCommunity ?? previousRow.is_community;
    const askedToList = update.isListed ?? previousRow.is_community_listed;
    if (askedToList && !willBeAddressed && update.isListed === true) {
      await client.query("ROLLBACK");
      throw new CommunityListingNeedsAddressError();
    }
    // Rule 2: the address going off takes the listing with it.
    const willBeListed = askedToList && willBeAddressed;

    // THE DIRECTORY IS THE OWNER'S AND THE ADDRESS IS NOT. Checked here, under
    // the lock, against the value this write would replace — see
    // `CommunityListingForbiddenError`. Everything else on this row is editable
    // by anyone holding Manage Server.
    if (willBeListed !== previousRow.is_community_listed && !actor.mayChangeListing) {
      await client.query("ROLLBACK");
      throw new CommunityListingForbiddenError(
        update.isListed !== undefined ? "listing" : "cascade",
      );
    }

    // Links and support share one column. Merged here, under the row lock, so
    // a save that only touches one of them keeps the other as it was read.
    let nextLinks: CommunityLink[] | undefined;
    if (update.links !== undefined || update.support !== undefined) {
      const previousLinks = parseStoredCommunityLinks(previousRow.community_links);
      nextLinks = mergeCommunityLinks(
        update.links !== undefined
          ? communityLinksWithoutSupport(update.links)
          : communityLinksWithoutSupport(previousLinks),
        update.support !== undefined
          ? update.support
          : communitySupportOf(previousLinks),
      );
    }

    let nextSlug = previousRow.community_slug;
    if (update.slug !== undefined) {
      nextSlug = update.slug;
    } else if (willBeAddressed && !previousRow.community_slug) {
      nextSlug = deriveCommunitySlug(previousRow.name);
      if (!nextSlug) {
        // The name cannot become an address — pure emoji, or two characters.
        // Refused rather than switched on at no address, because a public
        // switch with no public page is a share button that is silently missing
        // and an owner who cannot tell why.
        await client.query("ROLLBACK");
        throw new CommunitySlugError("underivable");
      }
    }

    // Absent means "not changing this", which is why each field is coalesced
    // against the row rather than defaulted to anything — except the two
    // switches, which are computed above precisely because they constrain each
    // other. Turning either OFF deliberately leaves the tagline, category and
    // SLUG behind: somebody who unlists and relists a week later should not have
    // to retype the pitch or lose the URL. The unique index is partial on
    // `is_community` so a room with no public page stops holding an address
    // against a live claimant while still keeping it on the row.
    const result = await client.query<CommunitySettingsRow>(
      `UPDATE servers SET
         is_community = $2,
         is_community_listed = $8,
         community_tagline = CASE WHEN $3::boolean THEN $4 ELSE community_tagline END,
         community_category = COALESCE($5, community_category),
         community_slug = $6,
         community_language = COALESCE($7, community_language),
         community_about = CASE WHEN $9::boolean THEN $10 ELSE community_about END,
         community_links = CASE WHEN $11::boolean THEN $12::jsonb ELSE community_links END,
         community_featured_kind = CASE WHEN $13::boolean THEN $14 ELSE community_featured_kind END,
         community_featured_embed_url = CASE WHEN $13::boolean THEN $15 ELSE community_featured_embed_url END,
         community_featured_url = CASE WHEN $13::boolean THEN NULL ELSE community_featured_url END,
         community_featured_key = CASE WHEN $13::boolean THEN NULL ELSE community_featured_key END
       WHERE id = $1
       RETURNING ${SETTINGS_COLUMNS}`,
      [
        serverId,
        willBeAddressed,
        update.tagline !== undefined,
        update.tagline ?? null,
        update.category ?? null,
        nextSlug,
        update.language ?? null,
        willBeListed,
        update.about !== undefined,
        update.about ?? null,
        nextLinks !== undefined,
        JSON.stringify(nextLinks ?? []),
        update.featured !== undefined,
        update.featured?.kind ?? null,
        update.featured?.url ?? null,
      ],
    );
    await client.query("COMMIT");

    const row = result.rows[0]!;
    return {
      settings: settingsFromRow(row),
      previous: settingsFromRow(previousRow),
      previousFeaturedKey:
        update.featured !== undefined
          ? previousRow.community_featured_key
          : null,
    };
  } catch (error) {
    // A `CommunitySlugError` and a `CommunityListingForbiddenError` have both
    // already rolled back and must travel unchanged; rolling back twice is
    // harmless, but converting either here would lose the reason the route
    // needs to name the field, or the status it needs to answer with.
    if (
      !(error instanceof CommunitySlugError) &&
      !(error instanceof CommunityListingForbiddenError) &&
      !(error instanceof CommunityListingNeedsAddressError)
    ) {
      await client.query("ROLLBACK");
    }
    if (isUniqueViolation(error)) {
      throw new CommunitySlugError("taken");
    }
    throw error;
  } finally {
    client.release();
  }
}
