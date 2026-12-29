import type pg from "pg";
import {
  hasPermission,
  parsePermissions,
  Permission,
  canPerformWatchPartyAction,
  canStaffOverrideWatchParty,
  canTransitionWatchParty,
  resolveWatchPartyHost,
  watchPartyRefusalMessage,
  WATCH_PARTY_HOST_GRACE_MS,
  watchPartyFloorIsClosed,
  watchPartyOptionsSchema,
  watchPartyRole,
  withLegacyWatchPartyVoice,
  withDerivedWatchPartyGuests,
  deriveWatchPartyGuestsMode,
  guestRequestQueue,
  WATCH_PARTY_DEFAULT_OPTIONS,
  WATCH_PARTY_EMPTY_GUESTS,
  WATCH_PARTY_MAX_GUESTS,
  GUEST_REQUEST_LIST_LIMIT,
  GUEST_REQUEST_COOLDOWN_MS,
  type WatchParty,
  type WatchPartyAction,
  type WatchPartyOptions,
  type WatchPartyRole,
  type WatchPartyPhase,
  type WatchPartyStage,
  type WatchPartyGuests,
} from "@pqp/shared";
import { getPool } from "../db.js";
import { logEvent } from "../lib/log.js";
import { coalesce, invalidate as invalidateReadCache } from "../lib/read-cache.js";
import { getEveryoneRoleId } from "./permissions.js";
import {
  deleteChannelOverwrite,
  upsertChannelOverwrite,
} from "./roles.js";
import {
  cachedWatchPartySeatSnapshot,
  watchPartySeatForUser,
  type WatchPartySeatInfo,
  type WatchPartySeatSnapshot,
} from "./watch-party-seat-cache.js";

/**
 * Imported lazily, at the two call sites, and deliberately.
 *
 * `ws/voice.ts` imports this module (a host's socket closing starts the grace
 * clock), so a static import here would close the cycle. ESM would probably
 * cope, since both sides only ever call each other at runtime, but "probably
 * copes" is not a property worth relying on in the file that decides whether a
 * room can talk.
 */
async function reevaluateVoiceSpeak(serverId: string): Promise<void> {
  const voice = await import("../ws/voice.js");
  await voice.reevaluateVoiceSpeak(serverId);
}

/**
 * The watch party as an event object: who owns it, what state it is in, and
 * every legal move between states.
 *
 * THE ROW IS A `channel_sessions` ROW. There is no second table; see the
 * schema block and `docs/WATCH_PARTY.md` for why. Everything this module does
 * is scoped to the columns that block added (`host_user_id`, `options`,
 * `went_live_at`, `ended_at`, `host_disconnected_at`) plus the `draft` status,
 * so the scheduling half that shipped in PR #352 keeps working unchanged: a
 * party created with a `startsAt` IS a scheduled session, reminders and all.
 *
 * THE RULES ARE NOT IN THIS FILE. `packages/shared/src/watch-party-session.ts`
 * owns the transition table and the role table, and it is imported here rather
 * than restated, so the server and the client cannot drift about who may press
 * what. This module owns the SQL and the side effects; that one owns the
 * answers.
 *
 * WHAT THIS DELIBERATELY DOES NOT OWN. The stream. `pushLiveHls` and
 * `reconcileLiveHls` decide whether a transcode exists, keyed on a peer with
 * the stage bit, and they knew nothing about a host before this and still do
 * not. A party is live because somebody pressed Ir ao vivo; a picture appears
 * because somebody is sharing. They are two facts and the UI shows both,
 * because conflating them is how you get a party that says LIVE with a black
 * rectangle under it, or a share nobody can find.
 */

export class WatchPartyError extends Error {
  constructor(
    public readonly code:
      | "not_found"
      | "conflict"
      | "forbidden"
      | "illegal_transition",
    message: string,
  ) {
    super(message);
  }
}

// ------------------------------------------------------------------ the rows

export interface WatchPartyRow {
  id: string;
  channel_id: string;
  server_id: string | null;
  title: string;
  description: string | null;
  starts_at: Date | null;
  status: WatchPartyPhase;
  options: unknown;
  host_user_id: string;
  host_display_name: string;
  host_avatar_url: string | null;
  host_disconnected_at: Date | null;
  went_live_at: Date | null;
  ended_at: Date | null;
  created_by: string;
  created_at: Date;
  updated_at: Date;
}

/**
 * The host's name and picture come back on the row, not from a second call.
 * The sidebar's live block draws a face beside the party's name for a viewer
 * who may not even be looking at a member list, and an N+1 there is an N+1 on
 * the hottest surface this feature has.
 */
const PARTY_SELECT = `
  s.id, s.channel_id, s.server_id, s.title, s.description, s.starts_at,
  s.status, s.options, s.host_user_id, s.host_disconnected_at,
  s.went_live_at, s.ended_at, s.created_by, s.created_at, s.updated_at,
  h.display_name AS host_display_name, h.avatar_url AS host_avatar_url
`;

const PARTY_FROM = `
  FROM channel_sessions s
  JOIN users h ON h.id = s.host_user_id
`;

/** States a party occupies while it still matters to anybody. */
const ACTIVE_STATES = "('draft', 'scheduled', 'live')";

/** Public wrapper so a route can read a row's own parsed options directly. */
export function watchPartyOptionsOf(row: WatchPartyRow): WatchPartyOptions {
  return parseOptions(row.options);
}

function parseOptions(raw: unknown): WatchPartyOptions {
  // `withLegacyWatchPartyVoice` runs BEFORE the schema, and the order is the
  // whole point: a row stored before `voiceEnabled` existed has no such key,
  // and letting the schema's `false` default decide would take voice away
  // from a party set up when every watch party was a voice room. Presence of
  // the key is the test, so an explicit `false` written since is untouched.
  const parsed = watchPartyOptionsSchema.safeParse(
    withDerivedWatchPartyGuests(withLegacyWatchPartyVoice(raw ?? {})),
  );
  // A row written by an older build, or by hand, must not take a channel's
  // sidebar down. Unknown or broken options read as the defaults.
  return parsed.success ? parsed.data : { ...WATCH_PARTY_DEFAULT_OPTIONS };
}

/**
 * Is this party holding the channel's floor closed right now?
 *
 * The one question every write to `channel_overwrites` in this file is gated
 * on, asked off the stored row so the go-live path, a mid-show promotion and
 * a stage invitation cannot each answer it differently. With voice off the
 * answer is no and nothing is written, which is what makes a leftover SPEAK
 * deny impossible on the default path rather than merely tidied up.
 */
function floorIsClosed(row: WatchPartyRow): boolean {
  return watchPartyFloorIsClosed(parseOptions(row.options));
}

/**
 * The WRITE-time half of the compatibility release (§2.2's table, run in the
 * other direction). A caller that has not shipped `guests` yet — a native app,
 * or an old tab whose form still posts `voiceEnabled`/`stageMode`/`raiseHand`
 * — sends a patch with no `guests` key at all. Spreading it over the current
 * options would leave `guests` exactly as it was, silently ignoring a host who
 * just flipped "Quem pode falar" from their old Voz select expecting it to
 * still mean something. So: when the patch touches any of the legacy triple
 * and says nothing about `guests`, `guests` is RE-DERIVED from the merged
 * result, the same table `withDerivedWatchPartyGuests` reads at load time.
 * A patch that already carries `guests` (every build that has shipped this
 * change) is untouched — the explicit field always wins.
 */
function withGuestsDerivedFromLegacyInput(
  base: WatchPartyOptions,
  patch: Partial<WatchPartyOptions>,
): Partial<WatchPartyOptions> {
  const merged: Partial<WatchPartyOptions> = { ...base, ...patch };
  if (
    !("guests" in patch) &&
    ("voiceEnabled" in patch || "stageMode" in patch || "raiseHand" in patch)
  ) {
    merged.guests = deriveWatchPartyGuestsMode({
      voiceEnabled: merged.voiceEnabled ?? base.voiceEnabled,
      stageMode: merged.stageMode ?? base.stageMode,
      raiseHand: merged.raiseHand ?? base.raiseHand,
    });
  }
  return merged;
}

export interface WatchPartyCohostRow {
  user_id: string;
  display_name: string;
  avatar_url: string | null;
}

/** One party's co-hosts, in the order they were added. */
export async function loadCohostRows(
  sessionId: string,
): Promise<WatchPartyCohostRow[]> {
  return (await loadCohosts([sessionId])).get(sessionId) ?? [];
}

async function loadCohosts(
  sessionIds: readonly string[],
): Promise<Map<string, WatchPartyCohostRow[]>> {
  const byParty = new Map<string, WatchPartyCohostRow[]>();
  if (sessionIds.length === 0) {
    return byParty;
  }
  const result = await getPool().query<
    WatchPartyCohostRow & { session_id: string }
  >(
    `SELECT c.session_id, c.user_id, u.display_name, u.avatar_url
       FROM channel_session_cohosts c
       JOIN users u ON u.id = c.user_id
      WHERE c.session_id = ANY($1::uuid[])
      ORDER BY c.added_at ASC`,
    [sessionIds],
  );
  for (const row of result.rows) {
    const list = byParty.get(row.session_id);
    const entry = {
      user_id: row.user_id,
      display_name: row.display_name,
      avatar_url: row.avatar_url,
    };
    if (list) {
      list.push(entry);
    } else {
      byParty.set(row.session_id, [entry]);
    }
  }
  return byParty;
}

export function mapWatchParty(
  row: WatchPartyRow,
  cohosts: readonly WatchPartyCohostRow[],
  viewerRole: WatchPartyRole,
  reminding: boolean,
  stage: WatchPartyStage = { invited: [], hands: [], handRaised: false },
  guests: WatchPartyGuests = WATCH_PARTY_EMPTY_GUESTS,
): WatchParty {
  return {
    id: row.id,
    channelId: row.channel_id,
    serverId: row.server_id,
    name: row.title,
    description: row.description,
    state: row.status,
    startsAt: row.starts_at ? row.starts_at.toISOString() : null,
    wentLiveAt: row.went_live_at ? row.went_live_at.toISOString() : null,
    endedAt: row.ended_at ? row.ended_at.toISOString() : null,
    hostUserId: row.host_user_id,
    hostDisplayName: row.host_display_name,
    hostAvatarUrl: row.host_avatar_url,
    hostDisconnectedAt: row.host_disconnected_at
      ? row.host_disconnected_at.toISOString()
      : null,
    cohosts: cohosts.map((c) => ({
      userId: c.user_id,
      displayName: c.display_name,
      avatarUrl: c.avatar_url,
    })),
    options: parseOptions(row.options),
    viewerRole,
    reminding,
    stage,
    guests,
  };
}

// ------------------------------------------------------------------- reading

export async function getWatchPartyRow(
  sessionId: string,
  /** Pass the client when the caller holds one: never a second checkout. */
  db: Pick<pg.Pool, "query"> = getPool(),
): Promise<WatchPartyRow | null> {
  const result = await db.query<WatchPartyRow>(
    `SELECT ${PARTY_SELECT} ${PARTY_FROM} WHERE s.id = $1`,
    [sessionId],
  );
  return result.rows[0] ?? null;
}

const WATCH_PARTY_ACTIVE_TTL_MS = 2_000;

function activeWatchPartyCacheKey(channelId: string): string {
  return `watch-party:active:${channelId}`;
}

/** Drop the cached active-party row for a channel. `broadcastWatchParty`
 *  (`ws/watch-party-events.ts`) is "THE ONE PLACE THAT SEES EVERY STATE
 *  CHANGE" per its own comment, so calling this from there covers every
 *  mutation — draft, go-live, stage changes, voice toggle, end — with one
 *  hook rather than one at each of the seven write call sites. */
export function invalidateActiveWatchParty(channelId: string): void {
  invalidateReadCache(activeWatchPartyCacheKey(channelId));
}

/**
 * The channel's active party row, before any per-viewer shaping
 * (`watchPartyActor`, `presentWatchParty`) — identical for every caller with
 * access to the channel, and exactly what `GET
 * /api/channels/:channelId/watch-party` and a reconnecting sidebar ask for
 * repeatedly during a reload storm. Cached; see `invalidateActiveWatchParty`.
 */
export async function getActiveWatchPartyRow(
  channelId: string,
): Promise<WatchPartyRow | null> {
  return coalesce(
    activeWatchPartyCacheKey(channelId),
    WATCH_PARTY_ACTIVE_TTL_MS,
    () => fetchActiveWatchPartyRow(channelId),
  );
}

async function fetchActiveWatchPartyRow(
  channelId: string,
): Promise<WatchPartyRow | null> {
  const result = await getPool().query<WatchPartyRow>(
    `SELECT ${PARTY_SELECT} ${PARTY_FROM}
      WHERE s.channel_id = $1 AND s.status IN ${ACTIVE_STATES}`,
    [channelId],
  );
  return result.rows[0] ?? null;
}

/**
 * `status` for every channel in `channelIds` that currently has an active
 * party, in one query — the idle-alone sweep's own door, deliberately
 * bypassing `getActiveWatchPartyRow`'s per-channel cache. That cache
 * coalesces repeat reads of ONE key; it does nothing for a tick that needs
 * a DIFFERENT key per candidate room, which is exactly what made the sweep
 * N+1 in the first place (one `getActiveWatchPartyRow` await per lone
 * watch-party seat, every `IDLE_ALONE_SWEEP_MS`). A channel absent from the
 * result has no active party — treat a missing key as "not live", not as
 * unknown.
 */
export async function listActiveWatchPartyStatusesByChannel(
  channelIds: readonly string[],
): Promise<Map<string, WatchPartyPhase>> {
  const statuses = new Map<string, WatchPartyPhase>();
  if (channelIds.length === 0) {
    return statuses;
  }
  const result = await getPool().query<{
    channel_id: string;
    status: WatchPartyPhase;
  }>(
    `SELECT channel_id, status FROM channel_sessions
      WHERE channel_id = ANY($1) AND status IN ${ACTIVE_STATES}`,
    [channelIds],
  );
  for (const row of result.rows) {
    statuses.set(row.channel_id, row.status);
  }
  return statuses;
}

/**
 * What `join-voice-room` needs to know about this channel's party.
 *
 * THE CACHE SITS IN FRONT. The snapshot is per channel (voice on or off, the
 * host, the co-host ids, the stage-invite ids) and the per-user fields are
 * derived from those lists, so a 500-person audience is one query rather
 * than 500. `ws/voice.ts` still skips the call entirely for anybody holding
 * START_WATCH_PARTY. A miss, a restart, or a mutation that dropped the
 * snapshot is the only time this hits the database.
 *
 * ONE QUERY ON A MISS, not one EXISTS per person. The lists come back on
 * the same statement. `null` means there is no active party here, which is
 * not the same as a closed room: see `mayTakeWatchPartySeat`.
 */
export async function loadWatchPartySeat(
  channelId: string,
  userId: string,
): Promise<WatchPartySeatInfo | null> {
  const snapshot = await cachedWatchPartySeatSnapshot(
    channelId,
    fetchWatchPartySeatSnapshot,
  );
  return watchPartySeatForUser(snapshot, userId);
}

/**
 * The channel-level row the seat cache stores. Kept next to the loader so
 * the SQL and `parseOptions` (legacy `voiceEnabled` included) cannot drift
 * from what a cache miss would have returned per user.
 */
async function fetchWatchPartySeatSnapshot(
  channelId: string,
): Promise<WatchPartySeatSnapshot> {
  const result = await getPool().query<{
    options: unknown;
    host_user_id: string;
    cohost_ids: unknown;
    accepted_guest_ids: unknown;
  }>(
    `SELECT s.options, s.host_user_id,
            COALESCE((SELECT array_agg(c.user_id)
                        FROM channel_session_cohosts c
                       WHERE c.session_id = s.id), ARRAY[]::uuid[]) AS cohost_ids,
            COALESCE((SELECT array_agg(i.user_id)
                        FROM channel_session_stage_invites i
                       WHERE i.session_id = s.id AND i.accepted_at IS NOT NULL),
                     ARRAY[]::uuid[]) AS accepted_guest_ids
       FROM channel_sessions s
      WHERE s.channel_id = $1 AND s.status IN ${ACTIVE_STATES}`,
    [channelId],
  );
  const row = result.rows[0];
  if (!row) {
    return null;
  }
  return {
    guests: parseOptions(row.options).guests,
    hostUserId: row.host_user_id,
    cohostIds: asIdList(row.cohost_ids),
    acceptedGuestIds: asIdList(row.accepted_guest_ids),
  };
}

function asIdList(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : [];
}

export async function listCohostIds(sessionId: string): Promise<string[]> {
  const result = await getPool().query<{ user_id: string }>(
    `SELECT user_id FROM channel_session_cohosts WHERE session_id = $1`,
    [sessionId],
  );
  return result.rows.map((r) => r.user_id);
}

async function isReminding(
  sessionId: string,
  userId: string,
): Promise<boolean> {
  const result = await getPool().query(
    `SELECT 1 FROM channel_session_reminders WHERE session_id = $1 AND user_id = $2`,
    [sessionId, userId],
  );
  return (result.rowCount ?? 0) > 0;
}

/**
 * The row, dressed for one particular person: their role, their reminder, and
 * `null` if this is a draft they are not part of.
 *
 * RETURNING NULL RATHER THAN THROWING IS THE POINT. A draft is invisible, not
 * forbidden: a 403 tells the asker that something is there, which is exactly
 * what a draft must not do. Every read path funnels through here so there is
 * one place that decision is made.
 */
export async function presentWatchParty(
  row: WatchPartyRow,
  viewer: { userId: string; permissions: bigint },
  cohosts?: readonly WatchPartyCohostRow[],
): Promise<WatchParty | null> {
  const list = cohosts ?? (await loadCohosts([row.id])).get(row.id) ?? [];
  const role = watchPartyRole({
    userId: viewer.userId,
    hostUserId: row.host_user_id,
    cohostUserIds: list.map((c) => c.user_id),
    permissions: viewer.permissions,
  });
  if (
    !canPerformWatchPartyAction({ action: "view", role, state: row.status })
  ) {
    return null;
  }
  const guests = await presentGuests(row.id, role, viewer.userId);
  return mapWatchParty(
    row,
    list,
    role,
    await isReminding(row.id, viewer.userId),
    legacyWatchPartyStageOf(guests),
    guests,
  );
}

/**
 * DEPRECATED, but genuinely populated for one release: the schema comment on
 * `stage` promises "an accepted guest still shows up here too", and this is
 * that promise kept rather than stated. The old model had no accept step (an
 * invite WAS a seat), so the compat reading of "invited" is the new model's
 * `onAir` (accepted_at IS NOT NULL) -- exactly what `watch-party-panel.tsx`'s
 * `isInvited` needs to draw "Entrar no palco" for someone the host actually
 * brought up. `hands`/`handRaised` are the same borrow of the old raise-hand
 * vocabulary for the new request queue. Kept only so a stale tab or a native
 * app that has not shipped `guests` yet parses a party it understands;
 * delete alongside `watchPartyStageSchema` once #538 lands.
 */
export function legacyWatchPartyStageOf(guests: WatchPartyGuests): WatchPartyStage {
  return {
    invited: guests.onAir,
    hands: guests.requests,
    handRaised: guests.requested,
  };
}

/**
 * Convidados, as this person may see them -- the pure, no-query half of
 * `presentGuests`, split out so a fan-out to N recipients (`broadcastWatchParty`)
 * can run the two queries in `loadWatchPartyGuestRows` ONCE per mutation and
 * reshape the same rows per viewer, rather than once per socket. Every reader
 * of party.guests (the HTTP response to the actor, the WS broadcast to
 * everyone else, `listActiveWatchPartiesForServer`'s sidebar block) must go
 * through this one function, or a viewer's copy can silently disagree with
 * the actor's -- which is exactly the shape of bug this replaced (the guest
 * broadcast used to call `mapWatchParty` with no guests argument at all,
 * so every socket but the actor's own HTTP response saw an empty queue).
 *
 * `onAir` is public: they are about to be audible, and a viewer wondering why
 * a stranger is talking deserves the answer. `invited` and `requests` are
 * host/co-host only — a queue an audience can read is a queue where being
 * passed over happens in public — EXCEPT that an invited person always finds
 * themselves in their own copy of `invited`, which is what draws the "you got
 * called up" dialog on a plain viewer's screen without a second frame shape
 * (`docs/plans/WATCH_PARTY_GUESTS.md` §5.8, closing paragraph). Everyone is
 * told their own `requested`/`position`, same reasoning as the old hand.
 */
type GuestPerson = WatchPartyGuests["onAir"][number];

/**
 * The ONE-TIME work in `presentGuests`, split out from the per-recipient
 * shaping below it so a fan-out to N recipients (`broadcastWatchParty`) pays
 * for the sort, the position lookup and the person-mapping ONCE per
 * broadcast rather than once per socket. `onAir` in particular is the exact
 * same array for every recipient (it is public), so `shapeWatchPartyGuests`
 * hands back this SAME reference rather than remapping it N times.
 *
 * `positionByUserId` replaces calling `raisedHandPosition` (a fresh sort
 * plus a linear scan) per recipient: the sort happens once here, and every
 * recipient's `requested`/`position` becomes a map lookup.
 */
export interface PreparedWatchPartyGuests {
  // Not `readonly`: these arrays are handed straight through as
  // `WatchPartyGuests`'s own (mutable-typed, never actually mutated) fields.
  onAir: GuestPerson[];
  invitedAll: GuestPerson[];
  invitedOwn: ReadonlyMap<string, GuestPerson>;
  requestsPage: GuestPerson[];
  requestCount: number;
  positionByUserId: ReadonlyMap<string, number>;
}

function guestPerson(r: {
  user_id: string;
  display_name: string;
  avatar_url: string | null;
}): GuestPerson {
  return {
    userId: r.user_id,
    displayName: r.display_name,
    avatarUrl: r.avatar_url,
  };
}

export function prepareWatchPartyGuests(rows: {
  onAir: readonly WatchPartyGuestRow[];
  invited: readonly WatchPartyGuestRow[];
  requests: readonly WatchPartyGuestRow[];
}): PreparedWatchPartyGuests {
  const invitedAll = rows.invited.map(guestPerson);
  const orderedRequests = guestRequestQueue(
    rows.requests.map((r) => ({
      userId: r.user_id,
      handRaisedAt: r.raised_at.getTime(),
      row: r,
    })),
  );
  const positionByUserId = new Map(
    orderedRequests.map((r, index) => [r.userId, index + 1]),
  );
  return {
    onAir: rows.onAir.map(guestPerson),
    invitedAll,
    invitedOwn: new Map(invitedAll.map((p) => [p.userId, p])),
    requestsPage: orderedRequests
      .slice(0, GUEST_REQUEST_LIST_LIMIT)
      .map((r) => guestPerson(r.row)),
    requestCount: rows.requests.length,
    positionByUserId,
  };
}

/**
 * Convidados, as this person may see them -- reshapes ALREADY-PREPARED rows
 * (`prepareWatchPartyGuests`, one query pair and one sort per broadcast) for
 * one recipient, no query and no sort of its own. Every reader of
 * party.guests (the HTTP response to the actor, the WS broadcast to everyone
 * else, `listActiveWatchPartiesForServer`'s sidebar block) must go through
 * this one function, or a viewer's copy can silently disagree with the
 * actor's -- which is exactly the shape of bug this replaced (the guest
 * broadcast used to call `mapWatchParty` with no guests argument at all, so
 * every socket but the actor's own HTTP response saw an empty queue).
 *
 * `onAir` is public: they are about to be audible, and a viewer wondering why
 * a stranger is talking deserves the answer. `invited` and `requests` are
 * host/co-host only — a queue an audience can read is a queue where being
 * passed over happens in public — EXCEPT that an invited person always finds
 * themselves in their own copy of `invited`, which is what draws the "you got
 * called up" dialog on a plain viewer's screen without a second frame shape
 * (`docs/plans/WATCH_PARTY_GUESTS.md` §5.8, closing paragraph). Everyone is
 * told their own `requested`/`position`, same reasoning as the old hand.
 */
export function shapeWatchPartyGuests(
  prepared: PreparedWatchPartyGuests,
  role: WatchPartyRole,
  userId: string,
): WatchPartyGuests {
  const runsTheParty = role === "host" || role === "cohost";
  const own = prepared.invitedOwn.get(userId);
  return {
    onAir: prepared.onAir,
    invited: runsTheParty ? prepared.invitedAll : own ? [own] : [],
    requests: runsTheParty ? prepared.requestsPage : [],
    requestCount: prepared.requestCount,
    requested: prepared.positionByUserId.has(userId),
    position: prepared.positionByUserId.get(userId) ?? null,
  };
}

async function presentGuests(
  sessionId: string,
  role: WatchPartyRole,
  userId: string,
): Promise<WatchPartyGuests> {
  const rows = await loadWatchPartyGuestRows(sessionId);
  return shapeWatchPartyGuests(prepareWatchPartyGuests(rows), role, userId);
}

/**
 * Which of this account's servers have a party right now. Most have none, so
 * asking this first spares a socket that just connected one query per server.
 * A hint about where to look, never an access decision: membership of the
 * server is not VIEW on the party's channel.
 */
export async function listServerIdsWithActiveWatchParty(userId: string): Promise<string[]> {
  const result = await getPool().query<{ server_id: string }>(
    `SELECT sm.server_id
       FROM server_members sm
      WHERE sm.user_id = $1
        AND EXISTS (SELECT 1 FROM channel_sessions s
                     WHERE s.server_id = sm.server_id AND s.status IN ${ACTIVE_STATES})`,
    [userId],
  );
  return result.rows.map((row) => row.server_id);
}

/**
 * Every active party in a server, for the sidebar block. One query for the
 * rows and one for every co-host list, never one per party.
 *
 * The caller supplies `permissionsFor` because per-channel overwrites mean
 * "may this person see this party" is a per-channel question, and this module
 * has no business resolving permissions itself.
 */
export async function listActiveWatchPartiesForServer(
  serverId: string,
  viewer: {
    userId: string;
    permissionsFor: (channelId: string) => Promise<bigint>;
  },
): Promise<WatchParty[]> {
  const result = await getPool().query<WatchPartyRow>(
    `SELECT ${PARTY_SELECT} ${PARTY_FROM}
      WHERE s.server_id = $1 AND s.status IN ${ACTIVE_STATES}
      ORDER BY s.went_live_at DESC NULLS LAST, s.starts_at ASC NULLS LAST`,
    [serverId],
  );
  if (result.rows.length === 0) {
    return [];
  }
  const cohosts = await loadCohosts(result.rows.map((r) => r.id));
  const parties: WatchParty[] = [];
  for (const row of result.rows) {
    const permissions = await viewer.permissionsFor(row.channel_id);
    const party = await presentWatchParty(
      row,
      { userId: viewer.userId, permissions },
      cohosts.get(row.id) ?? [],
    );
    if (party) {
      parties.push(party);
    }
  }
  return parties;
}

// --------------------------------------------------------------- authorising

export interface WatchPartyActor {
  userId: string;
  /** Effective permissions on the party's channel. */
  permissions: bigint;
}

/**
 * Resolve the actor's role and refuse the action if it is not theirs.
 *
 * `not_found` rather than `forbidden` when the actor cannot even see the
 * party, for the same reason `presentWatchParty` returns null: a draft that
 * answers 403 has announced itself.
 */
export async function authoriseWatchParty(
  row: WatchPartyRow,
  actor: WatchPartyActor,
  action: WatchPartyAction,
): Promise<{ role: WatchPartyRole; cohostIds: string[] }> {
  const cohostIds = await listCohostIds(row.id);
  const role = watchPartyRole({
    userId: actor.userId,
    hostUserId: row.host_user_id,
    cohostUserIds: cohostIds,
    permissions: actor.permissions,
  });
  // THE STAFF OVERRIDE IS CHECKED BEFORE THE VISIBILITY GATE, and that order
  // is the whole fix for 2026-09-18. A stranded DRAFT is invisible to a
  // manager by design, so the visibility gate answered `not_found` and the
  // server's owner could not even name the party that was blocking their own
  // channel. `canStaffOverrideWatchParty` is `end`/`cancel` only, so the
  // draft stays invisible in every LIST, every BROADCAST and every other
  // route: the only thing staff can do with an id they were refused is stop
  // the thing that refused them. See the predicate's own note in
  // `packages/shared/src/watch-party-session.ts` for why it is not a role.
  const staffOverride = canStaffOverrideWatchParty({
    action,
    state: row.status,
    permissions: actor.permissions,
  });
  const canSee = canPerformWatchPartyAction({
    action: "view",
    role,
    state: row.status,
  });
  if (!canSee && !staffOverride) {
    throw new WatchPartyError("not_found", "Watch party not found");
  }
  const allowed = canPerformWatchPartyAction({
    action,
    role,
    state: row.status,
    hostDisconnectedAt: row.host_disconnected_at
      ? row.host_disconnected_at.getTime()
      : null,
    now: Date.now(),
  });
  if (!allowed && !staffOverride) {
    throw new WatchPartyError(
      "forbidden",
      watchPartyRefusalMessage({ action, role, state: row.status }),
    );
  }
  if (!allowed && staffOverride) {
    logEvent("watchParty.staffOverride", {
      sessionId: row.id,
      channelId: row.channel_id,
      action,
      state: row.status,
      role,
    });
  }
  return { role, cohostIds };
}

/**
 * THE PARTY THAT IS BLOCKING THIS CHANNEL, named.
 *
 * `channel_sessions` carries a partial unique index over the three active
 * states, so a second create in the same channel fails with 23505 and the
 * caller was told, in prose, that "a watch party" existed, never WHICH one,
 * never what state it was in, and never its id. On 2026-09-18 the blocking
 * row was a co-host's abandoned draft, which is the one case where the person
 * being refused cannot see it in any list either. They had nothing to act on.
 *
 * So the 409 now carries the id and the state. It is not a leak: the caller
 * already holds START_WATCH_PARTY on this channel (the create route checked
 * before this point), which is exactly the permission the staff override
 * keys on, so anything they learn here is something they may already act on.
 */
/**
 * HOW LONG A DRAFT MAY BLOCK SOMEBODY ELSE'S CREATE.
 *
 * Ten minutes, and deliberately much shorter than the thirty-minute TTL
 * above, because the two answer different questions. The TTL asks "is this
 * draft ever going to happen"; this asks "is it reasonable for this draft to
 * be the reason somebody else cannot start a party right now". The second
 * bar is lower: nobody is waiting on the first, and somebody is, by
 * construction, waiting on the second.
 */
export const WATCH_PARTY_DRAFT_STALE_MINUTES_DEFAULT = 10;

export function watchPartyDraftStaleMinutes(): number {
  return minutesFromEnv(
    "WATCH_PARTY_DRAFT_STALE_MINUTES",
    WATCH_PARTY_DRAFT_STALE_MINUTES_DEFAULT,
  );
}

/**
 * A STALE DRAFT MUST NOT BE THE REASON A CHANNEL CANNOT HAVE A PARTY.
 *
 * What production did on 2026-09-18, in one channel, in eighty minutes: seven
 * parties, two of which ended as drafts nobody could move, each of which then
 * 409'd every create in that channel until somebody ran an UPDATE against
 * production Postgres. The index that refuses the second party is right; what
 * was wrong is that the thing it was protecting had been abandoned.
 *
 * SUPERSEDING IS NOT THE SAME AS IGNORING. The old draft is `cancelled`, for
 * real, through the same transition table as every other move, and the person
 * who abandoned it is told by the same `watch-party-update` everyone else
 * gets. What is new is only that somebody else's create is the thing that
 * triggers it, rather than a sweep a quarter of an hour later.
 *
 * THREE WAYS TO BE SUPERSEDABLE, and each is a different kind of "nobody is
 * setting this up":
 *
 *  1. THE REQUESTER IS ITS OWN HOST. Their own abandoned draft is never
 *     allowed to lock them out of starting again. This is the F5 case and
 *     the "closed the tab and came back" case, and it needs no clock at all.
 *  2. ITS HOST HAS NO SOCKET ANYWHERE. Nobody is looking at the setup sheet,
 *     so nothing is being set up.
 *  3. IT HAS NOT CHANGED FOR `WATCH_PARTY_DRAFT_STALE_MINUTES`. The backstop
 *     for a host who is connected but has long since moved on, and the only
 *     one of the three that a present, active host can trip.
 *
 * ONLY A DRAFT. A `scheduled` party was announced to the room and people set
 * reminders on it; a `live` one has an audience. Neither is ever superseded
 * by somebody pressing a button, however senior they are. Those still answer
 * 409, now with the id in the body.
 */
export async function supersedeStaleWatchPartyDraft(input: {
  channelId: string;
  requesterId: string;
  staleMinutes?: number;
  /** Whether this user has a socket anywhere. Defaults to "cannot tell". */
  isConnected?: (userId: string) => boolean;
}): Promise<{ sessionId: string; channelId: string } | null> {
  const blocking = await getPool().query<{
    id: string;
    host_user_id: string;
    stale: boolean;
  }>(
    `SELECT id, host_user_id,
            updated_at < NOW() - ($2 || ' minutes')::interval AS stale
       FROM channel_sessions
      WHERE channel_id = $1 AND status = 'draft'
      ORDER BY created_at ASC LIMIT 1`,
    [input.channelId, String(input.staleMinutes ?? watchPartyDraftStaleMinutes())],
  );
  const row = blocking.rows[0];
  if (!row) {
    return null;
  }
  const connected = input.isConnected?.(row.host_user_id) ?? false;
  const supersedable =
    row.host_user_id === input.requesterId || !connected || row.stale;
  if (!supersedable) {
    return null;
  }
  try {
    const moved = await transitionWatchParty(row.id, "cancelled", "draft");
    await applyWatchPartyOptions(moved, "cancelled").catch((error) => {
      logEvent("voice.watchPartyRestoreFailed", {
        sessionId: row.id,
        error: String(error),
      });
    });
  } catch (error) {
    // Somebody published or cancelled it in the meantime. Nothing was
    // superseded, so the caller falls back to its 409.
    if (!(error instanceof WatchPartyError)) {
      throw error;
    }
    return null;
  }
  sweepCounters.supersededDrafts += 1;
  logEvent("watchParty.supersededDraft", {
    sessionId: row.id,
    channelId: input.channelId,
    ownDraft: row.host_user_id === input.requesterId,
    hostConnected: connected,
    stale: row.stale,
  });
  return { sessionId: row.id, channelId: input.channelId };
}

export async function getBlockingWatchParty(
  channelId: string,
): Promise<{ sessionId: string; state: WatchPartyPhase; name: string } | null> {
  const result = await getPool().query<{
    id: string;
    status: WatchPartyPhase;
    title: string;
  }>(
    `SELECT id, status, title FROM channel_sessions
      WHERE channel_id = $1 AND status IN ${ACTIVE_STATES}
      ORDER BY created_at ASC LIMIT 1`,
    [channelId],
  );
  const row = result.rows[0];
  return row
    ? { sessionId: row.id, state: row.status, name: row.title }
    : null;
}

// -------------------------------------------------------------------- moving

export async function createWatchParty(input: {
  channelId: string;
  serverId: string | null;
  name: string;
  description: string | null;
  /** Present schedules it and announces it; absent leaves it a private draft. */
  startsAt: string | null;
  options: Partial<WatchPartyOptions>;
  hostUserId: string;
}): Promise<WatchPartyRow> {
  const options = watchPartyOptionsSchema.parse(
    withGuestsDerivedFromLegacyInput(WATCH_PARTY_DEFAULT_OPTIONS, input.options),
  );
  const status: WatchPartyPhase = input.startsAt ? "scheduled" : "draft";
  try {
    const inserted = await getPool().query<{ id: string }>(
      `INSERT INTO channel_sessions
         (channel_id, server_id, title, description, starts_at, status,
          created_by, host_user_id, options)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8::jsonb)
       RETURNING id`,
      [
        input.channelId,
        input.serverId,
        input.name,
        input.description,
        input.startsAt,
        status,
        input.hostUserId,
        JSON.stringify(options),
      ],
    );
    const row = await getWatchPartyRow(inserted.rows[0].id);
    if (!row) {
      throw new WatchPartyError("not_found", "Watch party not found");
    }
    return row;
  } catch (error) {
    // The partial unique index. Two people setting one up in the same room
    // at once is the case, and it is a conflict, not a crash.
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code?: string }).code === "23505"
    ) {
      throw new WatchPartyError(
        "conflict",
        "This channel already has a watch party being set up, scheduled, or live",
      );
    }
    throw error;
  }
}

export async function updateWatchParty(
  sessionId: string,
  patch: {
    name?: string;
    description?: string | null;
    startsAt?: string | null;
    options?: Partial<WatchPartyOptions>;
  },
): Promise<WatchPartyRow> {
  const existing = await getWatchPartyRow(sessionId);
  if (!existing) {
    throw new WatchPartyError("not_found", "Watch party not found");
  }
  const sets: string[] = ["updated_at = NOW()"];
  const values: unknown[] = [];
  let i = 1;
  if (patch.name !== undefined) {
    sets.push(`title = $${i++}`);
    values.push(patch.name);
  }
  if (patch.description !== undefined) {
    sets.push(`description = $${i++}`);
    values.push(patch.description);
  }
  if (patch.startsAt !== undefined) {
    sets.push(`starts_at = $${i++}`);
    values.push(patch.startsAt);
    // Giving a draft a time publishes it: that is the only way a party
    // becomes something the room can see and set a reminder on. Taking the
    // time off a scheduled party pulls it back to a draft, which is a legal
    // move in the table and the reason `scheduled -> draft` is there.
    if (patch.startsAt !== null && existing.status === "draft") {
      sets.push(`status = 'scheduled'`);
    } else if (patch.startsAt === null && existing.status === "scheduled") {
      sets.push(`status = 'draft'`);
    }
  }
  if (patch.options !== undefined) {
    const merged = watchPartyOptionsSchema.parse(
      withGuestsDerivedFromLegacyInput(
        parseOptions(existing.options),
        patch.options,
      ),
    );
    sets.push(`options = $${i++}::jsonb`);
    values.push(JSON.stringify(merged));
  }
  values.push(sessionId);
  const result = await getPool().query(
    `UPDATE channel_sessions SET ${sets.join(", ")} WHERE id = $${i}`,
    values,
  );
  if (result.rowCount === 0) {
    throw new WatchPartyError("not_found", "Watch party not found");
  }
  if (patch.startsAt !== undefined && patch.startsAt !== null) {
    // Rescheduling un-fires the T-10 reminder against the new time. Same
    // rule the scheduling PR shipped; restated because the write moved.
    await getPool().query(
      `UPDATE channel_session_reminders SET notified_before_at = NULL
        WHERE session_id = $1`,
      [sessionId],
    );
  }
  const updated = await getWatchPartyRow(sessionId);
  if (!updated) {
    throw new WatchPartyError("not_found", "Watch party not found");
  }
  return updated;
}

/**
 * The one function that changes a party's state, and the only place the
 * transition table is enforced against the database.
 *
 * THE `WHERE status = $from` IS NOT DECORATION. Two hosts pressing Ir ao vivo
 * on the same party, or a sweep ending a party at the same moment a host
 * does, both land here concurrently. Naming the expected current state in the
 * UPDATE makes the loser affect zero rows and hear "conflict", instead of
 * both winning and the second one stamping `went_live_at` over a party that
 * has already ended.
 */
export async function transitionWatchParty(
  sessionId: string,
  to: WatchPartyPhase,
  from: WatchPartyPhase,
): Promise<WatchPartyRow> {
  if (!canTransitionWatchParty(from, to)) {
    throw new WatchPartyError(
      "illegal_transition",
      `A watch party cannot go from ${from} to ${to}`,
    );
  }
  const stamps: string[] = ["status = $1", "updated_at = NOW()"];
  if (to === "live") {
    // Going live clears any stale disconnect stamp from a previous run and
    // records when the show actually started, which is what the "live for
    // 42 min" readout and the recording window both read.
    stamps.push("went_live_at = NOW()", "host_disconnected_at = NULL");
  }
  if (to === "ended" || to === "cancelled") {
    stamps.push("ended_at = NOW()", "host_disconnected_at = NULL");
  }
  const result = await getPool().query(
    `UPDATE channel_sessions SET ${stamps.join(", ")}
      WHERE id = $2 AND status = $3`,
    [to, sessionId, from],
  );
  if (result.rowCount === 0) {
    throw new WatchPartyError(
      "conflict",
      "The watch party moved on before that could be applied",
    );
  }
  const row = await getWatchPartyRow(sessionId);
  if (!row) {
    throw new WatchPartyError("not_found", "Watch party not found");
  }
  return row;
}

// ------------------------------------------------------------- the co-hosts

/**
 * Promote somebody to co-host, and give them the microphone the role implies.
 *
 * THE SPEAK GRANT IS THE HALF THAT WAS MISSING. A closed floor
 * (`stageMode` other than `everyone`, which is the DEFAULT) denies SPEAK to
 * @everyone and grants it back per member, and `applyGoLiveOptions` does that
 * for `stageMemberIds` at the moment the party goes live. A co-host promoted
 * AFTER that moment was never in that list when it ran, so they arrived with
 * the party's controls and no microphone: they could press Assumir and then
 * not be able to say a word to the room they had just taken over. It is the
 * same grant `inviteToWatchPartyStage` has always done for an invited guest,
 * for the same reason, and it lives here rather than in the route so that no
 * second caller can promote without it.
 *
 * Only while the party is LIVE. A draft's options are a plan, not a rule, and
 * writing channel overwrites for a party nobody has been told about would
 * leave SPEAK bits on a room over a show that never happened.
 *
 * AND ONLY WHILE THE FLOOR IS CLOSED. The grant exists to give back what
 * closing the floor took away, so on a party that never closed it there is
 * nothing to give back and an overwrite here would be a rule with no reason
 * to exist. A party with voice off never closes the floor, so promoting a
 * co-host on the default path writes nothing.
 */
export async function addWatchPartyCohost(
  row: WatchPartyRow,
  userId: string,
  addedBy: string,
): Promise<void> {
  await getPool().query(
    `INSERT INTO channel_session_cohosts (session_id, user_id, added_by)
     VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
    [row.id, userId, addedBy],
  );
  if (row.server_id && row.status === "live" && floorIsClosed(row)) {
    await grantMemberSpeak(row.channel_id, row.server_id, userId);
  }
}

/**
 * Demote a co-host, and take back the microphone the role was holding open.
 *
 * NOT IF THEY ARE STILL ON THE STAGE BY SOME OTHER ROUTE. A co-host the host
 * had also invited up by hand keeps their SPEAK: the demotion is about who
 * runs the party, and revoking here would silence somebody the host put on
 * the stage on purpose. `removeFromWatchPartyStage` guards the mirror image of
 * this and for the mirror image of the reason.
 */
export async function removeWatchPartyCohost(
  row: WatchPartyRow,
  userId: string,
): Promise<void> {
  await getPool().query(
    `DELETE FROM channel_session_cohosts WHERE session_id = $1 AND user_id = $2`,
    [row.id, userId],
  );
  if (!row.server_id) {
    return;
  }
  // Recomputed AFTER the delete, so this reads the roster the demotion left
  // behind rather than the one it started from.
  const stillOnStage = await stageMemberIds(row);
  if (stillOnStage.includes(userId)) {
    return;
  }
  await revokeMemberSpeak(row.channel_id, row.server_id, userId);
}

/**
 * Hand the party over. The outgoing host becomes a co-host, and the incoming
 * one stops being one.
 *
 * THE OLD HOST IS NOT DROPPED. Handing over is a delegation, not an exit: the
 * person who set the party up usually stays in the room, and demoting them to
 * audience in the same click would take away the controls they are still
 * using. If they want out, they leave.
 *
 * ONE STATEMENT, ONE TRANSACTION. A transfer that inserted the old host and
 * then failed to update the row would leave a party with two co-hosts and the
 * wrong owner, so the three writes go together or not at all.
 */
export async function transferWatchPartyHost(
  sessionId: string,
  newHostId: string,
): Promise<WatchPartyRow> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const current = await client.query<{ host_user_id: string }>(
      `SELECT host_user_id FROM channel_sessions WHERE id = $1 FOR UPDATE`,
      [sessionId],
    );
    const oldHost = current.rows[0]?.host_user_id;
    if (!oldHost) {
      throw new WatchPartyError("not_found", "Watch party not found");
    }
    if (oldHost === newHostId) {
      await client.query("ROLLBACK");
      const row = await getWatchPartyRow(sessionId, client);
      if (!row) {
        throw new WatchPartyError("not_found", "Watch party not found");
      }
      return row;
    }
    await client.query(
      `DELETE FROM channel_session_cohosts WHERE session_id = $1 AND user_id = $2`,
      [sessionId, newHostId],
    );
    await client.query(
      `INSERT INTO channel_session_cohosts (session_id, user_id, added_by)
       VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [sessionId, oldHost, newHostId],
    );
    await client.query(
      `UPDATE channel_sessions
          SET host_user_id = $2, host_disconnected_at = NULL, updated_at = NOW()
        WHERE id = $1`,
      [sessionId, newHostId],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  const row = await getWatchPartyRow(sessionId);
  if (!row) {
    throw new WatchPartyError("not_found", "Watch party not found");
  }
  return row;
}

// -------------------------------------------------- the host's connection

/**
 * The host's last socket went away.
 *
 * Stamped rather than acted on, because "gone" and "gone for good" are
 * different things and the difference is five minutes. `sweepWatchPartyHosts`
 * is what eventually ends the party; this only starts the clock, and only for
 * a party that is actually live. A host who drops while their party is still
 * a draft has simply closed a tab.
 *
 * IDEMPOTENT, AND THE `IS NULL` MATTERS. A person with three tabs closes them
 * one at a time; only the transition from "some socket" to "no socket" starts
 * the clock, and re-stamping on each close would push the deadline forward
 * forever. The caller checks the socket count; this refuses to move a stamp
 * that already exists.
 */
export async function markWatchPartyHostGone(userId: string): Promise<string[]> {
  const result = await getPool().query<{ channel_id: string }>(
    `UPDATE channel_sessions SET host_disconnected_at = NOW()
      WHERE host_user_id = $1 AND status = 'live' AND host_disconnected_at IS NULL
      RETURNING channel_id`,
    [userId],
  );
  return result.rows.map((r) => r.channel_id);
}

/** The host came back. Clears the clock wherever it was running for them. */
export async function markWatchPartyHostBack(
  userId: string,
): Promise<string[]> {
  const result = await getPool().query<{ channel_id: string }>(
    `UPDATE channel_sessions SET host_disconnected_at = NULL
      WHERE host_user_id = $1 AND status = 'live' AND host_disconnected_at IS NOT NULL
      RETURNING channel_id`,
    [userId],
  );
  return result.rows.map((r) => r.channel_id);
}

export interface WatchPartySweepResult {
  /** Parties ended because the host never came back. */
  ended: { sessionId: string; channelId: string }[];
  /**
   * Parties whose host is long gone and which were LEFT ALONE because
   * something is still playing on the channel. Counted rather than silent:
   * a number that climbs while `ended` stays flat is the guard doing its job,
   * and a number that climbs forever is a leaked `hls_sessions` row.
   */
  heldByLiveStream: { sessionId: string; channelId: string }[];
}

export interface WatchPartyDraftSweepResult {
  /** Drafts cancelled because nobody was ever going to publish them. */
  cancelled: { sessionId: string; channelId: string }[];
}

// ------------------------------------------------------------ the two knobs

/**
 * HOW LONG A DRAFT MAY SIT ON A CHANNEL IT IS BLOCKING.
 *
 * Thirty minutes, and the number is chosen against what a draft costs rather
 * than what it is. A draft is free to its own author, who can come back to it
 * whenever they like; it is NOT free to the channel, because the partial
 * unique index means it is the only party that channel may have. Half an hour
 * is long enough to pick a film, argue about it and make coffee, and short
 * enough that nobody waits on a colleague's closed tab for an evening.
 *
 * `0` disables the sweep entirely, for an instance that would rather clean up
 * by hand than have a draft vanish under somebody.
 */
export const WATCH_PARTY_DRAFT_TTL_MINUTES_DEFAULT = 30;

/**
 * HOW LONG A LIVE PARTY MAY OUTLIVE ITS HOST'S SOCKET, in minutes, as an
 * operator knob over `WATCH_PARTY_HOST_GRACE_MS`.
 *
 * THE DEFAULT IS THE FIVE MINUTES THAT ALREADY SHIPPED, and deliberately not
 * a longer one. It is the same number `claimHost` uses: a co-host may take
 * over only while the grace window is open, so a sweep window LONGER than the
 * grace would create a stretch in which nobody may claim the party and
 * nothing will end it, which is the ghost party this whole change exists to
 * kill. Raise both or neither.
 *
 * `0` disables the host-gone sweep.
 */
export const WATCH_PARTY_HOST_GONE_MINUTES_DEFAULT =
  WATCH_PARTY_HOST_GRACE_MS / 60_000;

function minutesFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const parsed = Number(raw);
  // A nonsense value is the operator's mistake and must not silently become
  // "sweep everything immediately": fall back, loudly enough to grep.
  if (!Number.isFinite(parsed) || parsed < 0) {
    console.warn(`[watch-party] ignoring ${name}=${raw}`);
    return fallback;
  }
  return parsed;
}

export function watchPartyDraftTtlMinutes(): number {
  return minutesFromEnv(
    "WATCH_PARTY_DRAFT_TTL_MINUTES",
    WATCH_PARTY_DRAFT_TTL_MINUTES_DEFAULT,
  );
}

export function watchPartyHostGoneMinutes(): number {
  return minutesFromEnv(
    "WATCH_PARTY_HOST_GONE_MINUTES",
    WATCH_PARTY_HOST_GONE_MINUTES_DEFAULT,
  );
}

/**
 * HOW LONG A LIVE PARTY MAY RUN WITH NO PICTURE ON IT, in minutes.
 *
 * FIFTEEN, AND DELIBERATELY GENEROUS. This is the bound that replaced
 * "stopping the share ends the party", which is what shipped by accident and
 * cost a live show on 2026-09-18. Every reason a host stops sharing is a
 * reason they are about to start again: switching to another window, swapping
 * the film, restarting a capture that glitched, handing the screen to a
 * co-host who has to find their own window first. None of those is an
 * ending, and the cost of guessing wrong in the strict direction is the whole
 * room losing the show, while the cost of guessing wrong in this direction is
 * a stale card in a sidebar for a quarter of an hour.
 *
 * It is not the only bound. A host who closes the laptop is caught in five
 * minutes by `sweepWatchPartyHosts`, which is the usual way an abandoned
 * party ends; this one only covers the host who stays at the keyboard with
 * nothing on screen.
 *
 * `0` disables it, which leaves Encerrar and the host-gone sweep.
 */
export const WATCH_PARTY_NO_SHARE_MINUTES_DEFAULT = 15;

export function watchPartyNoShareMinutes(): number {
  return minutesFromEnv(
    "WATCH_PARTY_NO_SHARE_MINUTES",
    WATCH_PARTY_NO_SHARE_MINUTES_DEFAULT,
  );
}

// ------------------------------------------------- what the sweeps have done

/**
 * Cumulative since boot, for `GET /api/admin/metrics` under `watchParty.*`.
 * Pitfall 12's lesson, applied before the fact: a sweep that has never once
 * run in production looks exactly like a sweep with nothing to do, and the
 * only thing that tells them apart is a counter somebody can read.
 */
const sweepCounters = {
  sweptDrafts: 0,
  supersededDrafts: 0,
  sweptHostGone: 0,
  sweptNoShare: 0,
  heldByLiveStream: 0,
  streamCheckFailures: 0,
};

export function watchPartySweepCounters(): {
  sweptDrafts: number;
  supersededDrafts: number;
  sweptHostGone: number;
  sweptNoShare: number;
  heldByLiveStream: number;
  streamCheckFailures: number;
} {
  return { ...sweepCounters };
}

export function resetWatchPartySweepCountersForTests(): void {
  sweepCounters.sweptDrafts = 0;
  sweepCounters.supersededDrafts = 0;
  sweepCounters.sweptHostGone = 0;
  sweepCounters.sweptNoShare = 0;
  sweepCounters.heldByLiveStream = 0;
  sweepCounters.streamCheckFailures = 0;
}

/**
 * IS ANYTHING ACTUALLY PLAYING ON THIS CHANNEL, asked of the database and not
 * of this process's memory.
 *
 * THE SAFETY ARGUMENT FOR THE HOST-GONE SWEEP RESTS ENTIRELY ON THIS. The
 * sweep's job is to end a party nobody is running; a party with a picture on
 * it is being run by somebody, whether or not that somebody is the host. A
 * co-host presenting while the host's laptop sleeps is an ordinary evening,
 * and the version of this sweep that shipped before today would have cut them
 * off mid-film after five minutes.
 *
 * WHY THE ROW AND NOT `pickHlsSharer`. The in-memory authority answers only
 * for the process that holds the room, and this sweep runs from `jobs.ts`,
 * which in the `WORKER_MODE=worker` deployment is a process with no voice
 * state at all: it would see no stream anywhere and end every party it looked
 * at. `hls_sessions` is written by BOTH drivers, the conventional ladder
 * (`hls-egress.ts`) and the LL remux (`hls-remux.ts`), and it is the same row
 * the boot-time adoption reads to inherit a session across a deploy, so it is
 * the one answer that is true on every machine. (Pitfall 12: test the path
 * production actually takes.)
 *
 * IT FAILS SAFE, IN THE DIRECTION OF NOT ENDING THINGS. An unreadable answer
 * is `true`: the sweep holds. The cost of being wrong that way is a party
 * that ends a minute later, on the next tick; the cost of being wrong the
 * other way is a room of people losing the film.
 *
 * THE TWELVE-HOUR BOUND is the one thing keeping a leaked row from making a
 * party immortal. It is the mirror of pitfall 13, where a seat nothing would
 * release outlived everyone in it. Nothing this product does runs a single
 * unbroken transcode for half a day.
 */
const LIVE_STREAM_ROW_MAX_AGE_HOURS = 12;

export async function channelHasLiveStream(channelId: string): Promise<boolean> {
  try {
    const result = await getPool().query(
      `SELECT 1 FROM hls_sessions
        WHERE channel_id = $1
          AND ended_at IS NULL
          AND started_at > NOW() - ($2 || ' hours')::interval
        LIMIT 1`,
      [channelId, String(LIVE_STREAM_ROW_MAX_AGE_HOURS)],
    );
    return (result.rowCount ?? 0) > 0;
  } catch (error) {
    sweepCounters.streamCheckFailures += 1;
    logEvent("watchParty.streamCheckFailed", {
      channelId,
      error: String(error),
    });
    return true;
  }
}

/**
 * CANCEL A DRAFT NOBODY IS COMING BACK FOR.
 *
 * Two conditions, both required, and the second is the one that makes this
 * safe rather than merely tidy:
 *
 *  1. The draft is older than `WATCH_PARTY_DRAFT_TTL_MINUTES`.
 *  2. Its host has no socket anywhere this process can see.
 *
 * A host who is sitting in the tab with the sheet open, picking a source,
 * is never touched however long they take. A host whose tab is closed is not
 * setting anything up; they are an index entry blocking a channel.
 *
 * `cancelled`, NEVER `ended`. The transition table refuses `draft -> ended`
 * on purpose: `ended` is what the sidebar and the reminders treat as "it
 * happened", and a draft nobody ever saw did not happen.
 *
 * ON A SOCKET-LESS PROCESS (`WORKER_MODE=worker`) the presence half answers
 * "nobody is connected" for everybody, so the TTL alone decides. That is the
 * conservative direction for a thirty-minute-old draft and is stated here
 * rather than discovered later.
 */
export async function sweepStaleWatchPartyDrafts(input: {
  ttlMinutes?: number;
  /** Whether this user has a socket anywhere. Injected so the sweep is testable. */
  isConnected: (userId: string) => boolean;
} ): Promise<WatchPartyDraftSweepResult> {
  const ttl = input.ttlMinutes ?? watchPartyDraftTtlMinutes();
  if (ttl <= 0) {
    return { cancelled: [] };
  }
  const candidates = await getPool().query<{
    id: string;
    channel_id: string;
    host_user_id: string;
  }>(
    `SELECT id, channel_id, host_user_id
       FROM channel_sessions
      WHERE status = 'draft'
        AND created_at < NOW() - ($1 || ' minutes')::interval`,
    [String(ttl)],
  );
  const cancelled: { sessionId: string; channelId: string }[] = [];
  for (const row of candidates.rows) {
    if (input.isConnected(row.host_user_id)) {
      continue;
    }
    try {
      const moved = await transitionWatchParty(row.id, "cancelled", "draft");
      // A draft never closed a floor or set a slow mode (`applyGoLiveOptions`
      // runs at go-live and nowhere else), so there is nothing to restore.
      // Calling it anyway is the cheap way to never have to remember that:
      // it is idempotent and a call that changes nothing writes nothing.
      try {
        await applyWatchPartyOptions(moved, "cancelled");
      } catch (restoreError) {
        logEvent("voice.watchPartyRestoreFailed", {
          sessionId: row.id,
          error: String(restoreError),
        });
      }
      sweepCounters.sweptDrafts += 1;
      logEvent("watchParty.sweptDraft", {
        sessionId: row.id,
        channelId: row.channel_id,
        ttlMinutes: ttl,
      });
      cancelled.push({ sessionId: row.id, channelId: row.channel_id });
    } catch (error) {
      // The host came back and published it between the SELECT and the
      // UPDATE. The transition refuses, and that is the right answer.
      if (!(error instanceof WatchPartyError)) {
        throw error;
      }
    }
  }
  return { cancelled };
}

/**
 * Called from the minute tick beside the reminder job. Ends every live party
 * whose host has been gone longer than the grace window.
 *
 * THE DECISION IS `resolveWatchPartyHost`, NOT AN INTERVAL IN THE SQL. The
 * unit tests drive that function directly with a fake clock, and a `NOW() -
 * interval '5 minutes'` in here would be a second, untested copy of the same
 * rule that could disagree with the button the co-host is looking at.
 */
export async function sweepWatchPartyHosts(
  now: number = Date.now(),
  graceMs?: number,
  options: {
    /** Injected for the tests; production asks `hls_sessions`. */
    hasLiveStream?: (channelId: string) => Promise<boolean>;
  } = {},
): Promise<WatchPartySweepResult> {
  const window = graceMs ?? watchPartyHostGoneMinutes() * 60_000;
  const ended: { sessionId: string; channelId: string }[] = [];
  const heldByLiveStream: { sessionId: string; channelId: string }[] = [];
  // `0` DISABLES THE SWEEP ONLY WHEN IT CAME FROM THE ENVIRONMENT. An
  // explicit `graceMs` of 0 is a caller (the tests, and only the tests)
  // saying "no grace, decide now", which is the opposite instruction.
  if (graceMs === undefined && window <= 0) {
    return { ended, heldByLiveStream };
  }
  const hasLiveStream = options.hasLiveStream ?? channelHasLiveStream;
  const candidates = await getPool().query<{
    id: string;
    channel_id: string;
    status: WatchPartyPhase;
    host_disconnected_at: Date;
  }>(
    `SELECT id, channel_id, status, host_disconnected_at
       FROM channel_sessions
      WHERE status = 'live' AND host_disconnected_at IS NOT NULL`,
  );
  for (const row of candidates.rows) {
    const outcome = resolveWatchPartyHost({
      state: row.status,
      hostDisconnectedAt: row.host_disconnected_at.getTime(),
      now,
      graceMs: window,
    });
    if (outcome !== "end") {
      continue;
    }
    // THE ONE THING THIS SWEEP MAY NEVER DO IS CUT OFF A FILM THAT IS
    // PLAYING. The host's socket and the channel's picture are different
    // facts (the lifecycle doc's whole first paragraph), and this sweep only
    // knows about the first. A co-host presenting while the host's laptop
    // sleeps is an ordinary evening, and until today five minutes of that
    // ended the show for everybody watching. Asked per candidate rather than
    // once, because the answer is per channel and the candidate list is
    // almost always empty.
    // The injected check may throw where the default one catches; failing
    // safe is the same answer either way.
    const streaming = await hasLiveStream(row.channel_id).catch((error) => {
      sweepCounters.streamCheckFailures += 1;
      logEvent("watchParty.streamCheckFailed", {
        channelId: row.channel_id,
        error: String(error),
      });
      return true;
    });
    if (streaming) {
      sweepCounters.heldByLiveStream += 1;
      heldByLiveStream.push({ sessionId: row.id, channelId: row.channel_id });
      logEvent("watchParty.hostGoneHeld", {
        sessionId: row.id,
        channelId: row.channel_id,
        reason: "stream-live",
      });
      continue;
    }
    try {
      const moved = await transitionWatchParty(row.id, "ended", "live");
      // PUT THE ROOM BACK, exactly as Encerrar does.
      //
      // This sweep is the ONLY end path that used not to. A party ended by a
      // host pressing Encerrar goes through the state route, which calls
      // `applyWatchPartyOptions`; a party ended by the host's five minutes
      // running out went through this loop, which only flipped the row. So the
      // channel kept the slow mode the party set and kept @everyone denied
      // SPEAK, for good, over a show that ended because somebody's wifi died.
      // It is the same restore, it is idempotent, and it is best effort by
      // construction, so a failure here must not stop the sweep ending the
      // next party.
      try {
        await applyWatchPartyOptions(moved, "ended");
      } catch (restoreError) {
        logEvent("voice.watchPartyRestoreFailed", {
          sessionId: row.id,
          error: String(restoreError),
        });
      }
      sweepCounters.sweptHostGone += 1;
      logEvent("watchParty.sweptHostGone", {
        sessionId: row.id,
        channelId: row.channel_id,
        goneMinutes: Math.round((now - row.host_disconnected_at.getTime()) / 60_000),
      });
      ended.push({ sessionId: row.id, channelId: row.channel_id });
    } catch (error) {
      // A host who reconnected between the SELECT and the UPDATE, or a
      // co-host who claimed it, both land here as a conflict. Neither is an
      // error: the party is in better hands than the sweep's.
      if (!(error instanceof WatchPartyError)) {
        throw error;
      }
    }
  }
  return { ended, heldByLiveStream };
}

/**
 * END A LIVE PARTY THAT HAS HAD NO PICTURE ON IT FOR A LONG TIME.
 *
 * THE POINT OF THIS FUNCTION IS HOW LATE IT IS. Stopping a screen share used
 * to end the party in the same millisecond, which is the bug this replaces:
 * a host switching windows ended the show. `no_share_since` is stamped when
 * the last share in the room stops and cleared the moment anybody shares
 * again, so the only parties that reach the window are the ones nobody ever
 * put a picture back on.
 *
 * SAME SAFETY RULE AS THE HOST-GONE SWEEP, and for the same reason: the
 * stamp is written by the process that held the room, and a stamp can be
 * stale (a share that started on the OTHER machine never cleared it, an
 * adopted session inherited across a deploy). `hls_sessions` is the one
 * answer that is true on every machine, it is written by both drivers, and
 * an unreadable answer holds the party rather than ending it. A party with
 * something playing on it is never swept, whatever the column says.
 *
 * `applyWatchPartyOptions` runs on the way out exactly as Encerrar does, so
 * the channel gets its slow mode and its floor back; `jobs.ts` broadcasts.
 */
export async function sweepWatchPartiesWithoutShare(
  now: number = Date.now(),
  graceMs?: number,
  options: {
    /** Injected for the tests; production asks `hls_sessions`. */
    hasLiveStream?: (channelId: string) => Promise<boolean>;
  } = {},
): Promise<WatchPartySweepResult> {
  const window = graceMs ?? watchPartyNoShareMinutes() * 60_000;
  const ended: { sessionId: string; channelId: string }[] = [];
  const heldByLiveStream: { sessionId: string; channelId: string }[] = [];
  // Same rule as the host sweep: `0` from the environment disables this, an
  // explicit `0` from a caller means "no grace, decide now".
  if (graceMs === undefined && window <= 0) {
    return { ended, heldByLiveStream };
  }
  const hasLiveStream = options.hasLiveStream ?? channelHasLiveStream;
  const candidates = await getPool().query<{
    id: string;
    channel_id: string;
    no_share_since: Date;
  }>(
    `SELECT id, channel_id, no_share_since
       FROM channel_sessions
      WHERE status = 'live' AND no_share_since IS NOT NULL`,
  );
  for (const row of candidates.rows) {
    if (now - row.no_share_since.getTime() < window) {
      continue;
    }
    const streaming = await hasLiveStream(row.channel_id).catch((error) => {
      sweepCounters.streamCheckFailures += 1;
      logEvent("watchParty.streamCheckFailed", {
        channelId: row.channel_id,
        error: String(error),
      });
      return true;
    });
    if (streaming) {
      sweepCounters.heldByLiveStream += 1;
      heldByLiveStream.push({ sessionId: row.id, channelId: row.channel_id });
      logEvent("watchParty.noShareHeld", {
        sessionId: row.id,
        channelId: row.channel_id,
        reason: "stream-live",
      });
      continue;
    }
    try {
      const moved = await transitionWatchParty(row.id, "ended", "live");
      try {
        await applyWatchPartyOptions(moved, "ended");
      } catch (restoreError) {
        logEvent("voice.watchPartyRestoreFailed", {
          sessionId: row.id,
          error: String(restoreError),
        });
      }
      sweepCounters.sweptNoShare += 1;
      logEvent("watchParty.sweptNoShare", {
        sessionId: row.id,
        channelId: row.channel_id,
        quietMinutes: Math.round(
          (now - row.no_share_since.getTime()) / 60_000,
        ),
      });
      ended.push({ sessionId: row.id, channelId: row.channel_id });
    } catch (error) {
      // Somebody ended it, or a share landed and the row moved, between the
      // SELECT and the UPDATE. Both are the right answer.
      if (!(error instanceof WatchPartyError)) {
        throw error;
      }
    }
  }
  return { ended, heldByLiveStream };
}

// -------------------------------------------------- the options, applied

/**
 * MAKE THE CHANNEL MATCH THE PARTY, whatever the party currently says.
 *
 * One reconciler rather than an apply-on-go-live and an undo-on-end, because
 * the options are editable WHILE the party runs and a host changing "quem pode
 * falar" from `everyone` to `hosts_only` mid-show has to take effect for the
 * two hundred people already in the room. Two half-functions would have needed
 * a third for that case, and the third is where they drift.
 *
 * It is idempotent. Call it after go-live, after any options edit, and after
 * the end; it computes what the channel should look like now and moves it
 * there. A call that changes nothing writes nothing, which matters because
 * every overwrite write bumps `permissions_version` and re-resolves every
 * seat in the room.
 *
 * WHAT IT OWNS, precisely, so it never clobbers anything else:
 *  - `channels.slowmode_seconds`, remembering the previous value in
 *    `restore_slowmode_seconds`;
 *  - the SPEAK bit of the @everyone overwrite, and only when it was the one
 *    that set it (`stage_speak_applied`);
 *  - the SPEAK allow bit of a member overwrite for the host, the co-hosts and
 *    anyone invited to the stage.
 *
 * It never touches any other bit of any of those overwrites, and it deletes an
 * overwrite row only when the party is the sole reason it existed.
 *
 * BEST EFFORT, AND IT SAYS SO. A failure here must not stop a host going live
 * or, worse, leave a party stuck live because the end path threw. The party's
 * own state is the truth about the show; this is the room around it.
 */
export async function applyWatchPartyOptions(
  row: WatchPartyRow,
  to: WatchPartyPhase,
): Promise<void> {
  if (to === "live") {
    await applyGoLiveOptions(row);
    return;
  }
  if (to === "ended" || to === "cancelled") {
    await restoreChannelAfterParty(row.id);
  }
}

/**
 * The seam an options edit on a LIVE party calls. Re-reads the row, so a
 * caller does not have to hand it a fresh one, and does nothing at all for a
 * party that is not on air: a draft's options are a plan, not a rule.
 */
export async function reconcileLiveWatchPartyOptions(
  sessionId: string,
): Promise<void> {
  const row = await getWatchPartyRow(sessionId);
  if (!row || row.status !== "live") {
    return;
  }
  await applyGoLiveOptions(row);
}

/**
 * Everyone whose microphone this party is holding open.
 *
 * ACCEPTED GUESTS ONLY (`accepted_at IS NOT NULL`), not everyone invited: an
 * unanswered invitation has not confirmed, is not in the room, and granting
 * it SPEAK would be a permission with nobody on the other end of it.
 */
async function stageMemberIds(row: WatchPartyRow): Promise<string[]> {
  const cohosts = await listCohostIds(row.id);
  const onAir = await getPool().query<{ user_id: string }>(
    `SELECT user_id FROM channel_session_stage_invites
      WHERE session_id = $1 AND accepted_at IS NOT NULL`,
    [row.id],
  );
  return [
    ...new Set([
      row.host_user_id,
      ...cohosts,
      ...onAir.rows.map((r) => r.user_id),
    ]),
  ];
}

async function applyGoLiveOptions(row: WatchPartyRow): Promise<void> {
  const options = parseOptions(row.options);
  const channel = await getPool().query<{
    slowmode_seconds: number | null;
    server_id: string | null;
  }>(`SELECT slowmode_seconds, server_id FROM channels WHERE id = $1`, [
    row.channel_id,
  ]);
  const current = channel.rows[0];
  if (!current) {
    return;
  }

  if (
    options.slowModeSeconds > 0 &&
    options.slowModeSeconds !== (current.slowmode_seconds ?? 0)
  ) {
    const remembered = await getPool().query<{
      restore_slowmode_seconds: number | null;
    }>(
      `SELECT restore_slowmode_seconds FROM channel_sessions WHERE id = $1`,
      [row.id],
    );
    await getPool().query(
      `UPDATE channels SET slowmode_seconds = $2 WHERE id = $1`,
      [row.channel_id, options.slowModeSeconds],
    );
    // Only the FIRST change records what to restore. A host who moves slow
    // mode from 30s to 60s mid-show must still get the channel's original
    // value back at the end, not the 30 they picked an hour ago.
    if (remembered.rows[0]?.restore_slowmode_seconds === null) {
      await getPool().query(
        `UPDATE channel_sessions SET restore_slowmode_seconds = $2 WHERE id = $1`,
        [row.id, current.slowmode_seconds ?? 0],
      );
    }
  }

  if (!current.server_id) {
    return;
  }

  // THE ONE BRANCH THAT DECIDES WHETHER THIS PARTY TOUCHES PERMISSIONS AT
  // ALL. `watchPartyFloorIsClosed` is false for every party with voice off,
  // which is the default, so the ordinary watch party reaches `openTheFloor`
  // below and that writes nothing on a channel it never wrote to: two reads
  // per stage member, zero `upsertChannelOverwrite`. A leftover @everyone
  // SPEAK deny is then not a bug that was fixed, it is a row that was never
  // created. See `server/src/services/watch-party-options.test.ts`, "a party
  // with no voice writes no permission rule at all".
  if (watchPartyFloorIsClosed(options)) {
    const applied = await denyEveryoneSpeak(row.channel_id, current.server_id);
    if (applied) {
      await getPool().query(
        `UPDATE channel_sessions SET stage_speak_applied = TRUE WHERE id = $1`,
        [row.id],
      );
    }
    // Closing the floor must never silence the people running the party. A
    // host who is not the server owner has no short circuit through
    // `computePermissions`, so without this the very act of protecting the
    // room takes the host's own microphone away.
    for (const userId of await stageMemberIds(row)) {
      await grantMemberSpeak(row.channel_id, current.server_id, userId);
    }
  } else {
    // The floor is open again, or was never closed. Undo ours and nothing
    // else. Both helpers this calls read before they write and return early
    // on a channel with no overwrite row, so a voice-off party runs it every
    // time and never writes.
    await openTheFloor(row, current.server_id);
  }
}

async function restoreChannelAfterParty(sessionId: string): Promise<void> {
  const row = await getWatchPartyRow(sessionId);
  // A CTE, and it has to be one. `UPDATE ... RETURNING` hands back the NEW
  // values, so the obvious version of this returned the nulls it had just
  // written and restored nothing: slow mode stayed on after the party ended,
  // silently, which is exactly the class of bug this repo keeps hitting.
  // Caught by driving the real routes on the local stack, not by a type.
  //
  // The `SELECT` reads the snapshot the `UPDATE` is replacing, so this claims
  // the restore and reads what to restore in one statement: an end that runs
  // twice (a host pressing Encerrar as the host sweep fires) puts the channel
  // back once.
  const result = await getPool().query<{
    channel_id: string;
    restore_slowmode_seconds: number | null;
    stage_speak_applied: boolean;
  }>(
    `WITH previous AS (
       SELECT id, channel_id, restore_slowmode_seconds, stage_speak_applied
         FROM channel_sessions
        WHERE id = $1
          FOR UPDATE
     ), cleared AS (
       UPDATE channel_sessions
          SET restore_slowmode_seconds = NULL, stage_speak_applied = FALSE
        WHERE id = (SELECT id FROM previous)
       RETURNING id
     )
     SELECT channel_id, restore_slowmode_seconds, stage_speak_applied
       FROM previous`,
    [sessionId],
  );
  const claimed = result.rows[0];
  if (!claimed) {
    return;
  }
  if (claimed.restore_slowmode_seconds !== null) {
    await getPool().query(
      `UPDATE channels SET slowmode_seconds = $2 WHERE id = $1`,
      [claimed.channel_id, claimed.restore_slowmode_seconds],
    );
  }
  const channel = await getPool().query<{ server_id: string | null }>(
    `SELECT server_id FROM channels WHERE id = $1`,
    [claimed.channel_id],
  );
  const serverId = channel.rows[0]?.server_id;
  if (!serverId || !row) {
    return;
  }
  if (claimed.stage_speak_applied) {
    await allowEveryoneSpeak(claimed.channel_id, serverId);
  }
  // The member grants go whether or not the floor was closed: an invitation
  // to speak is for the length of one show.
  for (const userId of await stageMemberIds(row)) {
    await revokeMemberSpeak(claimed.channel_id, serverId, userId);
  }
  await getPool().query(
    `DELETE FROM channel_session_stage_invites WHERE session_id = $1`,
    [sessionId],
  );
  await getPool().query(
    `DELETE FROM channel_session_raised_hands WHERE session_id = $1`,
    [sessionId],
  );
}

/** The floor was closed and now is not. Lift ours, leave everything else. */
async function openTheFloor(
  row: WatchPartyRow,
  serverId: string,
): Promise<void> {
  const held = await getPool().query<{ stage_speak_applied: boolean }>(
    `SELECT stage_speak_applied FROM channel_sessions WHERE id = $1`,
    [row.id],
  );
  if (held.rows[0]?.stage_speak_applied) {
    await allowEveryoneSpeak(row.channel_id, serverId);
    await getPool().query(
      `UPDATE channel_sessions SET stage_speak_applied = FALSE WHERE id = $1`,
      [row.id],
    );
  }
  for (const userId of await stageMemberIds(row)) {
    await revokeMemberSpeak(row.channel_id, serverId, userId);
  }
}

// ------------------------------------------------------------- convidados
//
// docs/plans/WATCH_PARTY_GUESTS.md §5.8. `channel_session_stage_invites` IS
// the guests table (comment renamed, shape unchanged plus `accepted_at`);
// `channel_session_raised_hands` IS the request queue (plus `declined_at`).
// A row's life: `request` inserts a raised_hands row → `accept` (or `invite`,
// with no prior request) moves/creates a stage_invites row with
// `accepted_at NULL` ("invited": called up, not yet confirmed) → `join`, run
// by the invited person on themselves, sets `accepted_at`, INSIDE the
// transaction that checks `WATCH_PARTY_MAX_GUESTS` — this is the one
// operation two people can race, and the one place the cap is enforced,
// because an unanswered invitation was never counted against it (§5.6).

export class WatchPartyGuestsError extends Error {
  constructor(
    message: string,
    readonly code: "not_found" | "full",
  ) {
    super(message);
  }
}

/**
 * The host calls somebody up, or approves a pending request. Either way the
 * row lands the same: `accepted_at NULL`, waiting for the person themselves
 * to confirm with `join`. Idempotent — inviting somebody already invited (or
 * already on air) changes nothing.
 */
export async function inviteWatchPartyGuest(
  row: WatchPartyRow,
  userId: string,
  invitedBy: string,
): Promise<void> {
  await getPool().query(
    `INSERT INTO channel_session_stage_invites (session_id, user_id, invited_by)
     VALUES ($1, $2, $3)
     ON CONFLICT (session_id, user_id) DO NOTHING`,
    [row.id, userId, invitedBy],
  );
  await getPool().query(
    `DELETE FROM channel_session_raised_hands WHERE session_id = $1 AND user_id = $2`,
    [row.id, userId],
  );
}

/**
 * The host approves a pending request specifically — same effect as
 * `inviteWatchPartyGuest`, but refuses when there is no live request to
 * approve, which is the distinction the route's `accept` action promises.
 */
export async function acceptWatchPartyGuestRequest(
  row: WatchPartyRow,
  userId: string,
  actorId: string,
): Promise<void> {
  const pending = await getPool().query(
    `SELECT 1 FROM channel_session_raised_hands
      WHERE session_id = $1 AND user_id = $2 AND declined_at IS NULL`,
    [row.id, userId],
  );
  if ((pending.rowCount ?? 0) === 0) {
    throw new WatchPartyGuestsError("No pending request from that person", "not_found");
  }
  await inviteWatchPartyGuest(row, userId, actorId);
}

/**
 * The host passes on a request. The row SURVIVES (`declined_at` set, not
 * deleted) so `GUEST_REQUEST_COOLDOWN_MS` has something to read; a fresh
 * `request` after the cooldown clears it.
 */
export async function declineWatchPartyGuestRequest(
  sessionId: string,
  userId: string,
): Promise<void> {
  const result = await getPool().query(
    `UPDATE channel_session_raised_hands
        SET declined_at = NOW()
      WHERE session_id = $1 AND user_id = $2 AND declined_at IS NULL`,
    [sessionId, userId],
  );
  if ((result.rowCount ?? 0) === 0) {
    throw new WatchPartyGuestsError("No pending request from that person", "not_found");
  }
}

/**
 * Whether `userId` currently has any row (invited, not yet confirmed, or
 * accepted) in this party's guest table.
 *
 * THE CHECK THE `remove` ROUTE MUST RUN FIRST. Muting, revoking a publish
 * grant and evicting from the room are SFU/channel actions with a blast
 * radius well past this feature — a host calling `remove` on somebody who
 * was never a guest at all (a typo'd id, an ordinary member, a co-host who
 * was never invited) must not silence or eject them on the strength of a
 * feature they were never part of. `removeWatchPartyGuest` itself is safe to
 * call idempotently either way (its `DELETE` is a no-op with no matching
 * row), but the SFU calls the route makes BEFORE it are not — see
 * `handleWatchPartyGuestsAction`'s `remove` branch.
 */
export async function isWatchPartyGuest(
  sessionId: string,
  userId: string,
): Promise<boolean> {
  const result = await getPool().query(
    `SELECT 1 FROM channel_session_stage_invites WHERE session_id = $1 AND user_id = $2`,
    [sessionId, userId],
  );
  return (result.rowCount ?? 0) > 0;
}

/**
 * Take a guest down, invited or on air, host-initiated.
 *
 * The caller (the route) is what handles the live SFU side — muting the
 * publish grant and ejecting them from the room, in that order, BEFORE this
 * runs — because this only ever touches rows, never a live connection. The
 * route also verifies `isWatchPartyGuest` before any of that, which is what
 * makes reaching this function at all mean the target was a real guest a
 * moment ago (a benign TOCTOU: a guest who leaves between the check and this
 * call just makes the `DELETE` a no-op, which is already this function's
 * documented idempotent behaviour).
 */
export async function removeWatchPartyGuest(
  row: WatchPartyRow,
  userId: string,
): Promise<void> {
  await getPool().query(
    `DELETE FROM channel_session_stage_invites WHERE session_id = $1 AND user_id = $2`,
    [row.id, userId],
  );
  // The host and the co-hosts are on air by role, not by invitation, and
  // taking one of them "off air" through this route would be a demotion
  // wearing the wrong button.
  const byRole = await stageMemberIds(row);
  if (byRole.includes(userId)) {
    return;
  }
  if (row.server_id) {
    await revokeMemberSpeak(row.channel_id, row.server_id, userId);
  }
}

/** A viewer asks to speak. Refused (by the caller) unless `guests === "request"`. */
export async function requestWatchPartyGuestSlot(
  sessionId: string,
  userId: string,
): Promise<void> {
  await getPool().query(
    `INSERT INTO channel_session_raised_hands (session_id, user_id, raised_at, declined_at)
     VALUES ($1, $2, NOW(), NULL)
     ON CONFLICT (session_id, user_id)
     DO UPDATE SET raised_at = NOW(), declined_at = NULL`,
    [sessionId, userId],
  );
}

/** A viewer gives up asking. No cooldown — same reasoning as lowering a hand. */
export async function withdrawWatchPartyGuestRequest(
  sessionId: string,
  userId: string,
): Promise<void> {
  await getPool().query(
    `DELETE FROM channel_session_raised_hands WHERE session_id = $1 AND user_id = $2`,
    [sessionId, userId],
  );
}

/**
 * How long ago a decline happened, for the cooldown, or null when the
 * viewer has never been declined (or the cooldown has already cleared: a
 * fresh `request` clears `declined_at`, so a row that still carries one is
 * always live).
 */
export async function watchPartyGuestDeclinedAt(
  sessionId: string,
  userId: string,
): Promise<Date | null> {
  const result = await getPool().query<{ declined_at: Date | null }>(
    `SELECT declined_at FROM channel_session_raised_hands
      WHERE session_id = $1 AND user_id = $2`,
    [sessionId, userId],
  );
  return result.rows[0]?.declined_at ?? null;
}

export function guestRequestCooldownActive(
  declinedAt: Date | null,
  now: number = Date.now(),
): boolean {
  return declinedAt !== null && now - declinedAt.getTime() < GUEST_REQUEST_COOLDOWN_MS;
}

/**
 * The invited person confirms and goes on air — THE ONE OPERATION THAT CAN
 * RACE, so it is the one place `WATCH_PARTY_MAX_GUESTS` is enforced,
 * transactionally: a row-level lock on the party itself (not on the
 * individual invite rows, which is what actually serialises two people
 * confirming the last slot at once) guards the count-then-write.
 *
 * Grants SPEAK the same way `inviteToWatchPartyStage` used to, once the
 * write has actually landed: only while the floor is closed (`guests !==
 * "off"`) and the party is live, so a party that flipped `guests` back to
 * `off` between the invitation and the click writes nothing.
 */
export async function joinWatchPartyGuestSlot(
  row: WatchPartyRow,
  userId: string,
): Promise<void> {
  const client = await getPool().connect();
  // Read UNDER THE LOCK below, not the caller's `row` (fetched before this
  // transaction even opened, by the route's own `requireWatchParty`). The
  // SPEAK grant after COMMIT has to answer "is the floor closed on a LIVE
  // party right now", and `row.status`/`row.options` can have gone stale in
  // the gap: the party ending, or a host flipping `guests` back to `off`,
  // between the route's read and this write, would otherwise grant SPEAK on
  // a party that no longer wants it granted at all. `FOR UPDATE` holds any
  // concurrent writer to this row behind our own transaction, so whatever we
  // read here is the value that was true at the moment `accepted_at` landed.
  let freshStatus: WatchPartyPhase | null = null;
  let freshOptions: unknown = null;
  try {
    await client.query("BEGIN");
    const held = await client.query<{ status: WatchPartyPhase; options: unknown }>(
      `SELECT status, options FROM channel_sessions WHERE id = $1 FOR UPDATE`,
      [row.id],
    );
    if (held.rowCount === 0) {
      throw new WatchPartyGuestsError("Watch party not found", "not_found");
    }
    freshStatus = held.rows[0].status;
    freshOptions = held.rows[0].options;
    const invited = await client.query(
      `SELECT accepted_at FROM channel_session_stage_invites
        WHERE session_id = $1 AND user_id = $2`,
      [row.id, userId],
    );
    if (invited.rowCount === 0) {
      throw new WatchPartyGuestsError("No invitation to accept", "not_found");
    }
    if (invited.rows[0].accepted_at !== null) {
      // Already on air — the dialog fired twice, or a reload replayed the
      // click. Nothing to do, and definitely not a second cap check.
      await client.query("COMMIT");
      return;
    }
    const count = await client.query<{ n: string }>(
      `SELECT COUNT(*)::int AS n FROM channel_session_stage_invites
        WHERE session_id = $1 AND accepted_at IS NOT NULL`,
      [row.id],
    );
    if (Number(count.rows[0]?.n ?? 0) >= WATCH_PARTY_MAX_GUESTS) {
      throw new WatchPartyGuestsError(
        `There are already ${WATCH_PARTY_MAX_GUESTS} guests on air`,
        "full",
      );
    }
    await client.query(
      `UPDATE channel_session_stage_invites SET accepted_at = NOW()
        WHERE session_id = $1 AND user_id = $2`,
      [row.id, userId],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  if (
    row.server_id &&
    freshStatus === "live" &&
    watchPartyFloorIsClosed(parseOptions(freshOptions))
  ) {
    await grantMemberSpeak(row.channel_id, row.server_id, userId);
  }
}

/** The guest goes off air by their own choice. Same row, self-initiated. */
export async function leaveWatchPartyGuestSlot(
  row: WatchPartyRow,
  userId: string,
): Promise<void> {
  await getPool().query(
    `DELETE FROM channel_session_stage_invites WHERE session_id = $1 AND user_id = $2`,
    [row.id, userId],
  );
  if (row.server_id) {
    await revokeMemberSpeak(row.channel_id, row.server_id, userId);
  }
}

export interface WatchPartyGuestRow {
  user_id: string;
  display_name: string;
  avatar_url: string | null;
  raised_at: Date;
}

/** Everyone on air, everyone invited-not-yet-confirmed, and the live queue. */
export async function loadWatchPartyGuestRows(sessionId: string): Promise<{
  onAir: WatchPartyGuestRow[];
  invited: WatchPartyGuestRow[];
  requests: WatchPartyGuestRow[];
}> {
  const stage = await getPool().query<
    WatchPartyGuestRow & { accepted_at: Date | null }
  >(
    `SELECT i.user_id, u.display_name, u.avatar_url, i.invited_at AS raised_at,
            i.accepted_at
       FROM channel_session_stage_invites i
       JOIN users u ON u.id = i.user_id
      WHERE i.session_id = $1
      ORDER BY i.invited_at ASC`,
    [sessionId],
  );
  const requests = await getPool().query<WatchPartyGuestRow>(
    `SELECT h.user_id, u.display_name, u.avatar_url, h.raised_at
       FROM channel_session_raised_hands h
       JOIN users u ON u.id = h.user_id
      WHERE h.session_id = $1 AND h.declined_at IS NULL
      ORDER BY h.raised_at ASC`,
    [sessionId],
  );
  return {
    onAir: stage.rows.filter((r) => r.accepted_at !== null),
    invited: stage.rows.filter((r) => r.accepted_at === null),
    requests: requests.rows,
  };
}

/**
 * Deny SPEAK to @everyone on this channel, preserving every other bit of an
 * overwrite that may already be there.
 *
 * Returns false when SPEAK was already denied, which is the case that must
 * NOT be undone later: a channel that was already a stage stays one when the
 * party ends.
 */
async function denyEveryoneSpeak(
  channelId: string,
  serverId: string,
): Promise<boolean> {
  const everyoneId = await getEveryoneRoleId(serverId);
  if (!everyoneId) {
    return false;
  }
  const existing = await getPool().query<{ allow: string; deny: string }>(
    `SELECT allow, deny FROM channel_overwrites
      WHERE channel_id = $1 AND target_type = 'role' AND target_id = $2`,
    [channelId, everyoneId],
  );
  const allow = parsePermissions(existing.rows[0]?.allow ?? "0");
  const deny = parsePermissions(existing.rows[0]?.deny ?? "0");
  if (hasPermission(deny, Permission.SPEAK)) {
    return false;
  }
  await upsertChannelOverwrite(
    channelId,
    serverId,
    "role",
    everyoneId,
    allow & ~Permission.SPEAK,
    deny | Permission.SPEAK,
  );
  await reevaluateVoiceSpeak(serverId);
  return true;
}

async function allowEveryoneSpeak(
  channelId: string,
  serverId: string,
): Promise<void> {
  const everyoneId = await getEveryoneRoleId(serverId);
  if (!everyoneId) {
    return;
  }
  const existing = await getPool().query<{ allow: string; deny: string }>(
    `SELECT allow, deny FROM channel_overwrites
      WHERE channel_id = $1 AND target_type = 'role' AND target_id = $2`,
    [channelId, everyoneId],
  );
  if (existing.rows.length === 0) {
    return;
  }
  const allow = parsePermissions(existing.rows[0].allow);
  const deny = parsePermissions(existing.rows[0].deny) & ~Permission.SPEAK;
  if (allow === 0n && deny === 0n) {
    // The party is the only reason this overwrite existed. Leaving an empty
    // row behind would show a channel as "has overwrites" in the settings
    // for ever after one film night.
    await deleteChannelOverwrite(channelId, serverId, "role", everyoneId);
  } else {
    await upsertChannelOverwrite(
      channelId,
      serverId,
      "role",
      everyoneId,
      allow,
      deny,
    );
  }
  await reevaluateVoiceSpeak(serverId);
}


/**
 * Give one member the SPEAK bit back on this channel, on top of whatever else
 * their overwrite already says.
 *
 * Only the one bit is touched, and an overwrite that already allowed SPEAK is
 * left exactly as it was, so the revoke below cannot take away something the
 * server granted for its own reasons.
 */
async function grantMemberSpeak(
  channelId: string,
  serverId: string,
  userId: string,
): Promise<void> {
  const existing = await getPool().query<{ allow: string; deny: string }>(
    `SELECT allow, deny FROM channel_overwrites
      WHERE channel_id = $1 AND target_type = 'member' AND target_id = $2`,
    [channelId, userId],
  );
  const allow = parsePermissions(existing.rows[0]?.allow ?? "0");
  const deny = parsePermissions(existing.rows[0]?.deny ?? "0");
  if (hasPermission(allow, Permission.SPEAK) && !hasPermission(deny, Permission.SPEAK)) {
    return;
  }
  await upsertChannelOverwrite(
    channelId,
    serverId,
    "member",
    userId,
    allow | Permission.SPEAK,
    deny & ~Permission.SPEAK,
  );
  await reevaluateVoiceSpeak(serverId);
}

async function revokeMemberSpeak(
  channelId: string,
  serverId: string,
  userId: string,
): Promise<void> {
  const existing = await getPool().query<{ allow: string; deny: string }>(
    `SELECT allow, deny FROM channel_overwrites
      WHERE channel_id = $1 AND target_type = 'member' AND target_id = $2`,
    [channelId, userId],
  );
  if (existing.rows.length === 0) {
    return;
  }
  const allow = parsePermissions(existing.rows[0].allow) & ~Permission.SPEAK;
  const deny = parsePermissions(existing.rows[0].deny);
  if (allow === 0n && deny === 0n) {
    // The party is the only reason this overwrite existed. Leaving an empty
    // row behind would show a member as "has overwrites" in the channel
    // settings for ever after one film night.
    await deleteChannelOverwrite(channelId, serverId, "member", userId);
  } else {
    await upsertChannelOverwrite(
      channelId,
      serverId,
      "member",
      userId,
      allow,
      deny,
    );
  }
  await reevaluateVoiceSpeak(serverId);
}

// ------------------------------------------------- the server's party room

/**
 * THE HIDDEN CHANNEL EVERY PARTY RUNS IN, found or made.
 *
 * A watch party is no longer something you create a channel for. The channel
 * still exists, because it is the party's voice room, the key the HLS egress
 * and `channel_sessions` are hung on, and the home of the chat during the
 * show. It is just never listed in the sidebar (`channel-list.tsx` filters the
 * type out), so nobody makes one, names one, or drags one about.
 *
 * ONE PER SERVER, REUSED. Making a fresh channel per party would leak a
 * channel row, a set of overwrites and a chat history every time somebody
 * pressed the button, and after a month of film nights the server's channel
 * table would be mostly ghosts. Reusing one also gives the cardinality Rafael
 * described ("the top container", singular): the partial unique index already
 * allows one active party per channel, so one channel per server means one
 * live party per server, which is what the sidebar block assumes.
 *
 * AN EXISTING `watch_party` CHANNEL IS ADOPTED, not replaced. The type is
 * merged and on main, so a server may already have one (or several) from
 * before this change. The oldest by position then id wins, deterministically,
 * so two people pressing the button at the same moment land in the same room
 * rather than racing to make two. The others keep existing, unlisted and
 * unused, with their history intact; nothing is deleted.
 *
 * THE NAME IS NEVER SHOWN, so it is a constant rather than something derived
 * from the party. It still appears in the audit log and the API, which is why
 * it is a sensible word and not a uuid.
 */
export const WATCH_PARTY_ROOM_NAME = "watch-party";

export async function findOrCreateWatchPartyRoom(
  serverId: string,
): Promise<string> {
  const existing = await getPool().query<{ id: string }>(
    `SELECT id FROM channels
      WHERE server_id = $1 AND type = 'watch_party'
      ORDER BY position ASC, id ASC
      LIMIT 1`,
    [serverId],
  );
  if (existing.rows[0]) {
    return existing.rows[0].id;
  }
  const { createChannel } = await import("./servers.js");
  const created = await createChannel(
    serverId,
    WATCH_PARTY_ROOM_NAME,
    "watch_party",
  );
  await openWatchPartyRoomToEveryone(serverId, created.id);
  return created.id;
}

/**
 * The new room is visible to the server's members, said explicitly rather
 * than inherited.
 *
 * WHAT THIS FIXES, AND IT IS NOT A THEORY. A channel is created here with no
 * overwrites, so its visibility falls through to whatever @everyone carries
 * at the server level. A community that does NOT put VIEW_CHANNEL on
 * @everyone and hands it back per channel instead -- an ordinary and popular
 * Discord-shaped setup, and one a 2000-member server is likely to have -- ends
 * up with a watch party room that nobody but the staff can see. Reproduced on
 * 12 Sep 2026 against a server configured exactly that way:
 *
 *   guest sees channels BEFORE: general, Lobby
 *   guest sees channels AFTER:  general, Lobby   (room visible: false)
 *   GET /api/servers/:id/watch-parties -> 200 []
 *   the sidebar block: absent
 *   a deep link to the room: bounced to #general
 *
 * That is the entire audience locked out of the event, silently, with the
 * host seeing a perfectly normal live party from the inside. It is the
 * "working and silently not working look identical" shape, and the failure
 * lands on the day of the show.
 *
 * THE INTENT WAS ALWAYS THAT THE ROOM IS ORDINARY. `watchParty.options`
 * says so to the host in as many words: who can watch is "everyone who can
 * already see the channel. To make it private, make the channel private."
 * A room nobody can see is not that sentence being honoured, it is the
 * sentence being false. So the allow is written once, at creation, and
 * privacy stays a deliberate act on the channel afterwards.
 *
 * ONLY ON CREATE. `findOrCreateWatchPartyRoom` ADOPTS an existing
 * `watch_party` channel, and a server that deliberately made theirs private
 * must keep it that way; re-opening somebody's private room because a party
 * started in it would be this function deciding a policy question that is not
 * its own. Adoption therefore does not come through here.
 *
 * A ROLE CAN STILL SHUT SOMEBODY OUT. `channel_viewable` applies the
 * @everyone overwrite first and per-role and per-member overwrites after it,
 * so a role that denies VIEW on this channel still wins. What this removes is
 * only the accidental case: a room nobody was ever denied and nobody can see.
 */
async function openWatchPartyRoomToEveryone(
  serverId: string,
  channelId: string,
): Promise<void> {
  const everyoneId = await getEveryoneRoleId(serverId);
  if (!everyoneId) {
    // No @everyone role is a server shaped in a way this cannot reason
    // about. The room is created either way; it is not worth failing the
    // party over.
    return;
  }
  // `upsertChannelOverwrite` rather than raw SQL because it also bumps
  // `permissions_version` and invalidates the server's audience cache. Every
  // connected seat re-resolves off that number, so a room that appeared
  // without it would stay invisible to everybody already online until
  // something else happened to bump it, which on the night of a show is
  // indistinguishable from this fix not existing.
  await upsertChannelOverwrite(
    channelId,
    serverId,
    "role",
    everyoneId,
    BigInt(Permission.VIEW_CHANNEL),
    0n,
  );
}
