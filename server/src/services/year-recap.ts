import {
  stripMarkdownForPreview,
  YEAR_RECAP_FIRST_MESSAGE_MAX,
  YEAR_RECAP_FLOORS,
  YEAR_RECAP_MAX_PEOPLE,
  YEAR_RECAP_MAX_TAPES,
  YEAR_RECAP_TIMEZONE,
  yearRecapGenre,
  yearRecapSeason,
  type PublicUser,
  type YearRecap,
  type YearRecapConfig,
} from "@pqp/shared";
import { z } from "zod";
import { getPool, type DbUser } from "../db.js";
import { createAdmissionGate } from "../lib/admission.js";
import { flagServerOverrides, isEnabled } from "../lib/flags.js";
import { HttpError } from "../lib/http.js";
import { logEvent } from "../lib/log.js";
import { coalesce, invalidateExact } from "../lib/read-cache.js";
import { HLS_VIEWER_ROW_RETENTION_HOURS } from "../voice/hls-viewer-counts.js";
import { noBlockBetweenSql } from "./blocks.js";
import { activityDay } from "./user-activity.js";
import { accessibleChannelIds, channelVisibleSql, toPublicUserSummary } from "./users.js";

/**
 * The Retrospectiva: one person's year, counted and told back to them.
 * Contract and genre rules: `packages/shared/src/year-recap.ts`. Plan:
 * `docs/plans/RETROSPECTIVA.md`.
 *
 * TWO HALVES, AND THE LINE BETWEEN THEM IS THE DESIGN
 *
 * COUNTING (`countYear`) reads the year and yields numbers and ids. Once the
 * year is over it runs once per person, the first time they open it, and is
 * saved in `year_recaps`. Saved, because the numbers would otherwise keep
 * moving after somebody shared them: servers with message retention go on
 * deleting last year's messages in January. No yearly batch over every
 * account, because most accounts never open it and the herd that does is held
 * at `gate`. The genre is not saved, only what it is worked out from, so its
 * rules can be tuned without counting anybody again.
 *
 * TELLING (`tellYear`) turns that into what the person sees, on every open,
 * against the database as it is now. Names, pictures, party titles, channel
 * names and the first message are never saved, so a message somebody deleted,
 * a friend they blocked, a server they left and a channel they lost all stay
 * gone. The counted lists are longer than what is shown so that dropping one
 * leaves the next in its place instead of a hole.
 *
 * WHO APPEARS
 * Only people the viewer still has an open one-to-one conversation with, and
 * only when neither has blocked the other. Closing a conversation is the
 * quietest way to put somebody out of sight, and a year in review that brings
 * them back is the known way this kind of feature hurts people.
 */

/**
 * Bump when the COUNTING changes: every saved year is counted again, against a
 * database that has moved since, so numbers somebody shared can change. The
 * genre rules need no bump. The genre is worked out from the saved numbers on
 * every open.
 */
export const YEAR_RECAP_VERSION = 1;

/** Kept past what is shown, so a dropped entry is replaced by the next one. */
const KEPT_PEOPLE = 10;
const KEPT_SERVERS = 5;
const KEPT_CHANNELS_PER_SERVER = 5;
const KEPT_PARTIES = 100;
/** How far into the year the search for a first message reads, and how many it access-checks. */
const FIRST_MESSAGE_SCAN = 5_000;
const FIRST_MESSAGE_CANDIDATES = 200;
/** A party that lasted less than this was a test, not a party. */
const HOSTED_MIN_MINUTES = 10;
/** A stream often starts a little before its host presses "go live". */
const PARTY_EARLY_START_MINUTES = 10;

/** While the year still runs nothing is saved, and this is how fresh it is. */
const RUNNING_YEAR_TTL_MS = 5 * 60_000;

/**
 * Counting a year is a handful of index scans, one after the other on one
 * connection. On the day it opens everybody arrives at once, so they queue
 * here and not on the pool the rest of the product shares. Past the wait the
 * request is refused with a Retry-After rather than let through.
 */
const COUNT_CONCURRENCY = 3;
const COUNT_MAX_WAIT_MS = 10_000;
const gate = createAdmissionGate({
  concurrency: COUNT_CONCURRENCY,
  maxWaitMs: COUNT_MAX_WAIT_MS,
});

export class YearRecapBusyError extends HttpError {
  readonly retryAfterSeconds = 5;
  constructor() {
    super(503, "Year recap is busy");
    this.name = "YearRecapBusyError";
  }
}

// ----------------------------------------------------------------- metrics

export interface YearRecapMetrics {
  /** Recaps handed to somebody by this process since it started. */
  opened: number;
  /** Years counted from scratch. Far below `opened` once people come back. */
  counted: number;
  /** Refused because the queue was full. Belongs at zero. */
  refused: number;
  maxCountMs: number;
  counting: number;
  waiting: number;
}

let opened = 0;
let counted = 0;
let refused = 0;
let maxCountMs = 0;

export function yearRecapMetrics(): YearRecapMetrics {
  const { inFlight, queued } = gate.stats();
  return { opened, counted, refused, maxCountMs, counting: inFlight, waiting: queued };
}

// ------------------------------------------------------------ who may see it

/**
 * The flag, for a person. `year_recap` on globally is everybody. Otherwise an
 * override turned ON for a server means its members, which is how a small
 * group sees it first. An override turned OFF means nothing here: a recap is
 * not a server's to withhold.
 */
async function isYearRecapOnFor(userId: string): Promise<boolean> {
  if (isEnabled("year_recap")) {
    return true;
  }
  const servers = [...flagServerOverrides("year_recap")]
    .filter(([, on]) => on)
    .map(([serverId]) => serverId);
  if (servers.length === 0) {
    return false;
  }
  const result = await getPool().query(
    `SELECT 1 FROM server_members WHERE user_id = $1 AND server_id = ANY($2::uuid[]) LIMIT 1`,
    [userId, servers],
  );
  return result.rows.length > 0;
}

/**
 * Whether the account existed before that year ended. Somebody who joined on
 * January 5 has no last year here to be shown.
 */
async function wasHereIn(userId: string, year: number): Promise<boolean> {
  const result = await getPool().query(
    `SELECT 1 FROM users WHERE id = $1 AND created_at < ${yearStart("($2::int + 1)")}`,
    [userId, year],
  );
  return result.rows.length > 0;
}

async function hasOptedOut(userId: string): Promise<boolean> {
  const result = await getPool().query(
    `SELECT 1 FROM year_recap_opt_outs WHERE user_id = $1 AND opted_in_at IS NULL`,
    [userId],
  );
  return result.rows.length > 0;
}

export async function getYearRecapConfig(
  user: Pick<DbUser, "id" | "is_character">,
  now: Date = new Date(),
): Promise<YearRecapConfig> {
  const season = yearRecapSeason(now);
  const optedOut = await hasOptedOut(user.id);
  return {
    available:
      season.open &&
      !optedOut &&
      !user.is_character &&
      (await isYearRecapOnFor(user.id)) &&
      (await wasHereIn(user.id, season.year)),
    year: season.year,
    lastDay: season.lastDay,
    optedOut,
  };
}

/**
 * Turn the Retrospectiva off or back on for one person. Off hides it, deletes
 * any saved year and stops the daily counts. The counts already kept stay, so
 * turning it back on loses only the days in between.
 *
 * The row stays when it goes back on, dated, for the counters that write late
 * (`NOT_OPTED_OUT` in `services/user-stats.ts`). It holds one stretch of time.
 * Off again within two days, while a watch party may still wait to be copied,
 * it keeps its first start and covers both: too much left out, never too
 * little.
 *
 * The opt-out is committed before the delete, and `saveYear` looks for it both
 * before and after it writes, so a year being saved at that very moment is
 * deleted by one side or the other.
 */
export async function setYearRecapOptedOut(userId: string, optedOut: boolean): Promise<void> {
  if (optedOut) {
    await getPool().query(
      `INSERT INTO year_recap_opt_outs AS o (user_id) VALUES ($1)
       ON CONFLICT (user_id) DO UPDATE
         SET opted_out_at = CASE
               WHEN o.opted_in_at > now() - make_interval(hours => $2) THEN o.opted_out_at
               ELSE now() END,
             opted_in_at = NULL
       WHERE o.opted_in_at IS NOT NULL`,
      [userId, 2 * HLS_VIEWER_ROW_RETENTION_HOURS],
    );
    await getPool().query(`DELETE FROM year_recaps WHERE user_id = $1`, [userId]);
  } else {
    await getPool().query(
      `UPDATE year_recap_opt_outs SET opted_in_at = now()
        WHERE user_id = $1 AND opted_in_at IS NULL`,
      [userId],
    );
  }
  const { year } = yearRecapSeason();
  invalidateExact(cacheKey(userId, year, true));
  invalidateExact(cacheKey(userId, year, false));
}

// ---------------------------------------------------------------- counting

const count = z.number().int().nonnegative();
const id = z.string().guid();

/**
 * `year_recaps.data`. Numbers and ids; see the note on `tellYear` for why no
 * name, title or message text may ever be added.
 */
const countedYearSchema = z.object({
  messages: count,
  callSeconds: count,
  /** `YYYY-MM` to seconds, only the months with any. */
  callMonths: z.record(z.string(), count),
  shareSeconds: count,
  tracksQueued: count,
  activeDays: count,
  /** Messages per São Paulo hour, 0 to 23. */
  messagesByHour: z.array(count).length(24),
  reaction: z.object({ emoji: z.string(), count }).nullable(),
  /** Most messages first. */
  servers: z.array(
    z.object({
      id,
      messages: count,
      channels: z.array(z.object({ id, messages: count })),
    }),
  ),
  people: z.array(z.object({ id, messages: count })),
  partiesWatched: count,
  /** Newest first. */
  parties: z.array(
    z.object({
      channelId: id,
      sessionId: id.nullable(),
      startedAtMs: z.number(),
      viewers: count,
    }),
  ),
  partiesHosted: count,
});
type CountedYear = z.infer<typeof countedYearSchema>;

interface Baseline {
  callSecondsP90: number | null;
  tracksQueuedP90: number | null;
  statsSince: string | null;
  partiesSince: string | null;
  activitySince: string | null;
}

/** `[start, end)` of a São Paulo calendar year, as SQL over the year parameter. */
const yearStart = (year: string) =>
  `make_timestamptz(${year}::int, 1, 1, 0, 0, 0, '${YEAR_RECAP_TIMEZONE}')`;
const inYear = (column: string, year: string) =>
  `${column} >= ${yearStart(year)} AND ${column} < ${yearStart(`(${year}::int + 1)`)}`;
const dayInYear = (column: string, year: string) =>
  `${column} >= make_date(${year}::int, 1, 1) AND ${column} < make_date(${year}::int + 1, 1, 1)`;

/**
 * The first day each record exists is this INSTANCE's, read from the data
 * rather than written down here: a self-host that updates in March started
 * counting in March, not on the day pqp.gg did.
 */
async function measureBaseline(year: number): Promise<Baseline> {
  const result = await inTurn(() =>
    getPool().query<{
      call_p90: number | null;
      music_p90: number | null;
      stats_since: string | null;
      parties_since: string | null;
      activity_since: string | null;
    }>(
      `WITH totals AS (
         SELECT sum(voice_seconds)::int AS calls, sum(music_queued)::int AS music
           FROM user_daily_stats
          WHERE ${dayInYear("day", "$1")}
          GROUP BY user_id
       )
       SELECT (SELECT percentile_disc(0.9) WITHIN GROUP (ORDER BY calls)
                 FROM totals WHERE calls > 0) AS call_p90,
              (SELECT percentile_disc(0.9) WITHIN GROUP (ORDER BY music)
                 FROM totals WHERE music > 0) AS music_p90,
              (SELECT to_char(min(day), 'YYYY-MM-DD') FROM user_daily_stats) AS stats_since,
              (SELECT to_char(min(first_seen_at) AT TIME ZONE '${YEAR_RECAP_TIMEZONE}', 'YYYY-MM-DD')
                 FROM user_watch_parties) AS parties_since,
              (SELECT to_char(min(day), 'YYYY-MM-DD') FROM user_activity_days) AS activity_since`,
      [year],
    ),
  );
  const row = result.rows[0]!;
  return {
    callSecondsP90: row.call_p90,
    tracksQueuedP90: row.music_p90,
    statsSince: row.stats_since,
    partiesSince: row.parties_since,
    activitySince: row.activity_since,
  };
}

async function readBaseline(year: number): Promise<Baseline | null> {
  const result = await getPool().query<{
    call_seconds_p90: number | null;
    tracks_queued_p90: number | null;
    stats_since: string | null;
    parties_since: string | null;
    activity_since: string | null;
  }>(
    `SELECT call_seconds_p90, tracks_queued_p90,
            to_char(stats_since, 'YYYY-MM-DD') AS stats_since,
            to_char(parties_since, 'YYYY-MM-DD') AS parties_since,
            to_char(activity_since, 'YYYY-MM-DD') AS activity_since
       FROM year_recap_baselines WHERE year = $1`,
    [year],
  );
  const row = result.rows[0];
  return row
    ? {
        callSecondsP90: row.call_seconds_p90,
        tracksQueuedP90: row.tracks_queued_p90,
        statsSince: row.stats_since,
        partiesSince: row.parties_since,
        activitySince: row.activity_since,
      }
    : null;
}

/**
 * Two machines may measure at once; the first insert wins and both read that
 * row back, so nobody is ever judged by the loser's numbers.
 */
async function loadBaseline(year: number, final: boolean): Promise<Baseline> {
  return coalesce(`year-recap-baseline:${year}:${final}`, RUNNING_YEAR_TTL_MS, async () => {
    if (!final) {
      return measureBaseline(year);
    }
    const saved = await readBaseline(year);
    if (saved) {
      return saved;
    }
    const measured = await measureBaseline(year);
    await getPool().query(
      `INSERT INTO year_recap_baselines
         (year, call_seconds_p90, tracks_queued_p90, stats_since, parties_since, activity_since)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (year) DO NOTHING`,
      [
        year,
        measured.callSecondsP90,
        measured.tracksQueuedP90,
        measured.statsSince,
        measured.partiesSince,
        measured.activitySince,
      ],
    );
    return (await readBaseline(year)) ?? measured;
  });
}

/** Everything they wrote, by place and hour. A thread or forum post counts for its channel. */
async function countMessages(userId: string, year: number) {
  const result = await getPool().query<{
    server_id: string | null;
    channel_id: string | null;
    hour: number;
    messages: number;
  }>(
    `SELECT c.server_id,
            CASE WHEN c.type = 'thread' THEN c.parent_id ELSE c.id END AS channel_id,
            extract(hour FROM m.created_at AT TIME ZONE '${YEAR_RECAP_TIMEZONE}')::int AS hour,
            count(*)::int AS messages
       FROM messages m
       JOIN channels c ON c.id = m.channel_id
      WHERE m.author_id = $1 AND ${inYear("m.created_at", "$2")}
        AND m.system_kind IS NULL
      GROUP BY 1, 2, 3`,
    [userId, year],
  );
  const byHour = new Array<number>(24).fill(0);
  const servers = new Map<string, { messages: number; channels: Map<string, number> }>();
  let total = 0;
  for (const row of result.rows) {
    total += row.messages;
    byHour[row.hour]! += row.messages;
    if (!row.server_id) {
      continue;
    }
    const server = servers.get(row.server_id) ?? { messages: 0, channels: new Map() };
    server.messages += row.messages;
    if (row.channel_id) {
      server.channels.set(
        row.channel_id,
        (server.channels.get(row.channel_id) ?? 0) + row.messages,
      );
    }
    servers.set(row.server_id, server);
  }
  return {
    total,
    byHour,
    servers: [...servers]
      .map(([serverId, server]) => ({
        id: serverId,
        messages: server.messages,
        channels: [...server.channels]
          .map(([channelId, messages]) => ({ id: channelId, messages }))
          .sort(byMessages)
          .slice(0, KEPT_CHANNELS_PER_SERVER),
      }))
      .sort(byMessages)
      .slice(0, KEPT_SERVERS),
  };
}

/** Most first; the id settles a tie so two countings of one year agree. */
function byMessages(
  a: { id: string; messages: number },
  b: { id: string; messages: number },
): number {
  return b.messages - a.messages || (a.id < b.id ? -1 : 1);
}

/**
 * One-to-one conversations by how much the two of them wrote. Starts from the
 * viewer's own memberships, so a conversation they closed is not here.
 */
async function countPeople(userId: string, year: number) {
  const result = await getPool().query<{ id: string; messages: number }>(
    `SELECT u.id, count(*)::int AS messages
       FROM channel_members cm
       JOIN dm_pairs p ON p.channel_id = cm.channel_id
       JOIN users u
         ON u.id = CASE WHEN p.low_user_id = $1 THEN p.high_user_id ELSE p.low_user_id END
       JOIN messages m ON m.channel_id = p.channel_id
      WHERE cm.user_id = $1
        AND NOT u.is_webhook AND NOT u.is_character AND NOT u.is_bot
        AND ${inYear("m.created_at", "$2")}
        AND m.system_kind IS NULL
      GROUP BY u.id
     HAVING count(*) >= ${YEAR_RECAP_FLOORS.personMessages}
        AND count(*) FILTER (WHERE m.author_id = $1) >= ${YEAR_RECAP_FLOORS.personOwnMessages}
      ORDER BY messages DESC, u.id
      LIMIT ${KEPT_PEOPLE}`,
    [userId, year],
  );
  return result.rows;
}

async function countDaily(userId: string, year: number) {
  const result = await getPool().query<{
    month: string;
    calls: number;
    share: number;
    music: number;
  }>(
    `SELECT to_char(day, 'YYYY-MM') AS month, sum(voice_seconds)::int AS calls,
            sum(share_seconds)::int AS share, sum(music_queued)::int AS music
       FROM user_daily_stats
      WHERE user_id = $1 AND ${dayInYear("day", "$2")}
      GROUP BY 1`,
    [userId, year],
  );
  const total = { callSeconds: 0, shareSeconds: 0, tracksQueued: 0 };
  const callMonths: Record<string, number> = {};
  for (const row of result.rows) {
    total.callSeconds += row.calls;
    total.shareSeconds += row.share;
    total.tracksQueued += row.music;
    if (row.calls > 0) {
      callMonths[row.month] = row.calls;
    }
  }
  return { ...total, callMonths };
}

/**
 * Parties, not broadcasts. A presenter who stops and shares again starts a new
 * broadcast inside the same evening, and counting those would turn one film
 * into three. A broadcast belongs to the session that was live when it
 * started; one with no session left (its channel was deleted, or it predates
 * sessions) is one party per channel per evening, an evening ending at 6h.
 */
async function countPartiesWatched(userId: string, year: number) {
  const result = await getPool().query<{
    channel_id: string;
    started_at_ms: string;
    session_id: string | null;
    evening: string;
    viewers: number;
  }>(
    `SELECT w.channel_id, w.started_at_ms::text, s.id AS session_id,
            to_char((b.started_at - interval '6 hours') AT TIME ZONE '${YEAR_RECAP_TIMEZONE}',
                    'YYYY-MM-DD') AS evening,
            COALESCE(st.peak_viewers, 0) AS viewers
       FROM user_watch_parties w
      CROSS JOIN LATERAL (SELECT to_timestamp(w.started_at_ms / 1000.0) AS started_at) b
       LEFT JOIN LATERAL (
         SELECT cs.id FROM channel_sessions cs
          WHERE cs.channel_id = w.channel_id
            AND cs.status IN ('live', 'ended')
            AND cs.went_live_at <= b.started_at + interval '${PARTY_EARLY_START_MINUTES} minutes'
            AND (cs.ended_at IS NULL OR cs.ended_at >= b.started_at)
          ORDER BY (cs.went_live_at <= b.started_at) DESC, cs.went_live_at DESC
          LIMIT 1
       ) s ON TRUE
       LEFT JOIN hls_session_viewer_stats st
         ON st.channel_id = w.channel_id AND st.started_at_ms = w.started_at_ms
      WHERE w.user_id = $1 AND ${inYear("b.started_at", "$2")}
      ORDER BY w.started_at_ms DESC`,
    [userId, year],
  );
  const parties = new Map<string, CountedYear["parties"][number]>();
  for (const row of result.rows) {
    const key = row.session_id ?? `${row.channel_id}|${row.evening}`;
    const startedAtMs = Number(row.started_at_ms);
    const party = parties.get(key);
    if (party) {
      party.startedAtMs = Math.min(party.startedAtMs, startedAtMs);
      party.viewers = Math.max(party.viewers, row.viewers);
    } else {
      parties.set(key, {
        channelId: row.channel_id,
        sessionId: row.session_id,
        startedAtMs,
        viewers: row.viewers,
      });
    }
  }
  return [...parties.values()];
}

async function countRest(userId: string, year: number) {
  const reaction = await getPool().query<{ emoji: string; count: number }>(
    `SELECT emoji, count(*)::int AS count
       FROM message_reactions
      WHERE user_id = $1 AND ${inYear("created_at", "$2")}
      GROUP BY emoji ORDER BY count DESC, emoji LIMIT 1`,
    [userId, year],
  );
  const rest = await getPool().query<{ days: number; hosted: number }>(
    `SELECT (SELECT count(*)::int FROM user_activity_days
              WHERE user_id = $1 AND ${dayInYear("day", "$2")}) AS days,
            (SELECT count(*)::int FROM channel_sessions
              WHERE host_user_id = $1 AND status IN ('live', 'ended')
                AND ${inYear("went_live_at", "$2")}
                AND COALESCE(ended_at, now()) - went_live_at
                      >= interval '${HOSTED_MIN_MINUTES} minutes') AS hosted`,
    [userId, year],
  );
  return {
    reaction: reaction.rows[0] ?? null,
    activeDays: rest.rows[0]!.days,
    partiesHosted: rest.rows[0]!.hosted,
  };
}

/** One query at a time on purpose: one person never holds two connections. */
async function countYear(userId: string, year: number): Promise<CountedYear> {
  const startedAt = Date.now();
  const messages = await countMessages(userId, year);
  const people = await countPeople(userId, year);
  const daily = await countDaily(userId, year);
  const parties = await countPartiesWatched(userId, year);
  const rest = await countRest(userId, year);
  counted += 1;
  maxCountMs = Math.max(maxCountMs, Date.now() - startedAt);
  return {
    messages: messages.total,
    callSeconds: daily.callSeconds,
    callMonths: daily.callMonths,
    shareSeconds: daily.shareSeconds,
    tracksQueued: daily.tracksQueued,
    activeDays: rest.activeDays,
    messagesByHour: messages.byHour,
    reaction: rest.reaction,
    servers: messages.servers,
    people,
    partiesWatched: parties.length,
    parties: parties.slice(0, KEPT_PARTIES),
    partiesHosted: rest.partiesHosted,
  };
}

/** The heavy reads, a few at a time in this process. See `gate`. */
async function inTurn<T extends object>(work: () => Promise<T>): Promise<T> {
  const result = await gate.run<T | undefined>(work, { onTimeout: "drop" });
  if (!result) {
    refused += 1;
    throw new YearRecapBusyError();
  }
  return result;
}

interface SavedYear {
  /** Null when this code cannot read the row. */
  counts: CountedYear | null;
  raw: unknown;
}

async function readSavedYear(userId: string, year: number): Promise<SavedYear | null> {
  const result = await getPool().query<{ data: unknown }>(
    `SELECT data FROM year_recaps WHERE user_id = $1 AND year = $2 AND version >= $3`,
    [userId, year, YEAR_RECAP_VERSION],
  );
  const row = result.rows[0];
  return row
    ? { counts: countedYearSchema.safeParse(row.data).data ?? null, raw: row.data }
    : null;
}

/**
 * The first save wins. It replaces only an older version, or the exact row
 * `readSavedYear` just failed to read.
 */
async function saveYear(
  userId: string,
  year: number,
  counts: CountedYear,
  baseline: Baseline,
  unreadable: unknown,
): Promise<void> {
  const saved = await getPool().query(
    `INSERT INTO year_recaps (user_id, year, version, data)
     SELECT $1, $2, $3, $4::jsonb
      WHERE NOT EXISTS (SELECT 1 FROM year_recap_opt_outs
                         WHERE user_id = $1 AND opted_in_at IS NULL)
     ON CONFLICT (user_id, year) DO UPDATE
       SET version = EXCLUDED.version, data = EXCLUDED.data, computed_at = now()
     WHERE year_recaps.version < EXCLUDED.version
        OR (year_recaps.version = EXCLUDED.version AND year_recaps.data = $5::jsonb)`,
    [
      userId,
      year,
      YEAR_RECAP_VERSION,
      JSON.stringify(counts),
      unreadable === undefined ? null : JSON.stringify(unreadable),
    ],
  );
  if (!saved.rowCount) {
    return;
  }
  // An opt-out that landed while the insert ran deleted nothing: the row was
  // not visible to it yet. It is now, to this statement or to theirs.
  await getPool().query(
    `DELETE FROM year_recaps r WHERE r.user_id = $1
        AND EXISTS (SELECT 1 FROM year_recap_opt_outs o
                     WHERE o.user_id = r.user_id AND o.opted_in_at IS NULL)`,
    [userId],
  );
  logEvent("yearRecap.saved", { year, genre: yearRecapGenre({ ...counts, ...baseline }).genre });
}

/** `final` is in the key: numbers read while the year still ran are never served as its last word. */
function cacheKey(userId: string, year: number, final: boolean): string {
  return `year-recap:${userId}:${year}:${final}`;
}

/**
 * The person's numbers. Once the year is final, every caller answers from the
 * stored row, so two tabs on two machines opening it for the first time
 * together show the same tape.
 *
 * Keyed by person, which `read-cache.ts` warns against for shared reads. This
 * is a memo of one person's own count, for a double tap and a second device,
 * and holds nothing that decides access: opt-out, flag, blocks and channels
 * are all asked outside it, on every open.
 */
async function loadCountedYear(
  userId: string,
  year: number,
  final: boolean,
  baseline: Baseline,
): Promise<CountedYear> {
  return coalesce(cacheKey(userId, year, final), RUNNING_YEAR_TTL_MS, async () => {
    const saved = final ? await readSavedYear(userId, year) : null;
    if (saved?.counts) {
      return saved.counts;
    }
    const fresh = await inTurn(() => countYear(userId, year));
    if (!final) {
      return fresh;
    }
    await saveYear(userId, year, fresh, baseline, saved?.raw);
    return (await readSavedYear(userId, year))?.counts ?? fresh;
  });
}

// ----------------------------------------------------------------- telling

/** A first record later than January 1 is worth saying; otherwise the year is whole. */
function sinceIn(year: number, day: string | null): string | null {
  return day && day > `${year}-01-01` ? day : null;
}

/** Every month from the first counted one to the last of the year so far, zeros included. */
function monthsFrom(
  year: number,
  since: string | null,
  now: Date,
  byMonth: Record<string, number>,
): Array<{ month: string; seconds: number }> {
  const first = since ? Number(since.slice(5, 7)) : 1;
  const today = activityDay(now.getTime());
  const last = today.startsWith(`${year}-`) ? Number(today.slice(5, 7)) : 12;
  const months = [];
  for (let month = first; month <= last; month += 1) {
    const key = `${year}-${String(month).padStart(2, "0")}`;
    months.push({ month: key, seconds: byMonth[key] ?? 0 });
  }
  return months;
}

/**
 * The first thing they wrote on a server that says something: not a picture on
 * its own, a bare link, a spoiler, a roll of the dice or somebody else's words
 * forwarded. Both limits are for the account this runs worst on: one that
 * wrote only direct messages, and one that lost every server it wrote in.
 */
async function firstMessage(
  userId: string,
  year: number,
): Promise<YearRecap["opening"]["firstMessage"]> {
  const result = await getPool().query<{
    body: string;
    created_at: Date;
    channel_name: string;
    server_name: string;
  }>(
    `WITH scanned AS (
       SELECT m.body, m.created_at, m.id, m.channel_id
         FROM messages m
        WHERE m.author_id = $1 AND ${inYear("m.created_at", "$2")}
          AND m.system_kind IS NULL AND m.forward IS NULL AND m.chance IS NULL
          AND btrim(m.body) <> '' AND position('||' IN m.body) = 0
        ORDER BY m.created_at, m.id
        LIMIT ${FIRST_MESSAGE_SCAN}
     ), early AS (
       SELECT scanned.*
         FROM scanned
         JOIN channels sc ON sc.id = scanned.channel_id AND sc.kind = 'server'
        ORDER BY scanned.created_at, scanned.id
        LIMIT ${FIRST_MESSAGE_CANDIDATES}
     )
     SELECT early.body, early.created_at, root.name AS channel_name, s.name AS server_name
       FROM early
       JOIN channels c ON c.id = early.channel_id
       JOIN channels root
         ON root.id = CASE WHEN c.type = 'thread' THEN c.parent_id ELSE c.id END
       JOIN servers s ON s.id = c.server_id
       LEFT JOIN server_members sm ON sm.server_id = c.server_id AND sm.user_id = $1
      WHERE ${channelVisibleSql("$1")}
      ORDER BY early.created_at, early.id
      LIMIT 20`,
    [userId, year],
  );
  for (const row of result.rows) {
    const text = stripMarkdownForPreview(row.body);
    if (text === "" || /^https?:\/\/\S+$/i.test(text)) {
      continue;
    }
    // By code point, so a cut never lands inside an emoji's surrogate pair.
    const letters = [...text];
    return {
      text:
        letters.length > YEAR_RECAP_FIRST_MESSAGE_MAX
          ? `${letters.slice(0, YEAR_RECAP_FIRST_MESSAGE_MAX - 1).join("").trimEnd()}…`
          : text,
      sentAt: row.created_at.toISOString(),
      channelName: row.channel_name,
      serverName: row.server_name,
    };
  }
  return null;
}

/** The counted people who may still be shown, as they are called today. */
async function peopleStillAround(
  userId: string,
  people: CountedYear["people"],
): Promise<YearRecap["people"]> {
  if (people.length === 0) {
    return [];
  }
  const result = await getPool().query<{
    id: string;
    display_name: string;
    username: string | null;
    discriminator: string | null;
    avatar_url: string | null;
    custom_status: string | null;
    handle: string | null;
  }>(
    `SELECT u.id, u.display_name, u.username, u.discriminator, u.avatar_url,
            u.custom_status, u.handle
       FROM users u
      WHERE u.id = ANY($2::uuid[])
        AND ${noBlockBetweenSql("$1", "u.id")}
        AND EXISTS (
          SELECT 1 FROM dm_pairs p
            JOIN channel_members cm ON cm.channel_id = p.channel_id AND cm.user_id = $1
           WHERE p.low_user_id = LEAST($1::uuid, u.id)
             AND p.high_user_id = GREATEST($1::uuid, u.id)
        )`,
    [userId, people.map((person) => person.id)],
  );
  const users = new Map<string, PublicUser>(
    result.rows.map((row) => [row.id, toPublicUserSummary(row)]),
  );
  return people
    .flatMap((person) => {
      const user = users.get(person.id);
      return user ? [{ user, messages: person.messages }] : [];
    })
    .slice(0, YEAR_RECAP_MAX_PEOPLE);
}

/** The names a recap needs, for the places this person can still open. */
async function readableNames(userId: string, year: CountedYear) {
  const channelIds = new Set([
    ...year.parties.map((party) => party.channelId),
    ...year.servers.flatMap((server) => server.channels.map((channel) => channel.id)),
  ]);
  const readable = await accessibleChannelIds([...channelIds], userId);
  const servers = await getPool().query<{ id: string; name: string }>(
    `SELECT s.id, s.name FROM servers s
       JOIN server_members sm ON sm.server_id = s.id AND sm.user_id = $1
      WHERE s.id = ANY($2::uuid[])`,
    [userId, year.servers.map((server) => server.id)],
  );
  const channels = await getPool().query<{ id: string; name: string }>(
    `SELECT id, name FROM channels WHERE id = ANY($1::uuid[])`,
    [[...readable]],
  );
  const titles = await getPool().query<{ id: string; title: string }>(
    `SELECT id, title FROM channel_sessions
      WHERE id = ANY($1::uuid[]) AND channel_id = ANY($2::uuid[]) AND btrim(title) <> ''`,
    [year.parties.flatMap((party) => party.sessionId ?? []), [...readable]],
  );
  const names = (rows: Array<{ id: string; name: string }>) =>
    new Map(rows.map((row) => [row.id, row.name]));
  return {
    servers: names(servers.rows),
    channels: names(channels.rows),
    titles: names(titles.rows.map((row) => ({ id: row.id, name: row.title }))),
  };
}

async function tellYear(
  user: Pick<DbUser, "id">,
  year: number,
  final: boolean,
  counts: CountedYear,
  baseline: Baseline,
  now: Date,
): Promise<YearRecap> {
  const floors = YEAR_RECAP_FLOORS;
  const joined = await getPool().query<{ created_at: Date }>(
    `SELECT created_at FROM users WHERE id = $1`,
    [user.id],
  );
  const joinedOn = joined.rows[0] ? activityDay(joined.rows[0].created_at.getTime()) : null;
  const first = await firstMessage(user.id, year);
  const people = await peopleStillAround(user.id, counts.people);
  const names = await readableNames(user.id, counts);

  const statsSince = sinceIn(year, baseline.statsSince);
  const server = counts.servers.find(
    (candidate) =>
      candidate.messages >= floors.serverMessages && names.servers.has(candidate.id),
  );
  const channel = server?.channels.find((candidate) => names.channels.has(candidate.id));
  const titleOf = (party: CountedYear["parties"][number]) =>
    (party.sessionId && names.titles.get(party.sessionId)) || null;
  const fullest = counts.parties
    .filter((party) => party.viewers >= 2 && titleOf(party))
    .reduce<CountedYear["parties"][number] | null>(
      (best, party) => (!best || party.viewers > best.viewers ? party : best),
      null,
    );

  return {
    year,
    final,
    length:
      counts.messages >= floors.full.messages ||
      counts.callSeconds >= floors.full.callSeconds ||
      counts.partiesWatched >= floors.full.watchParties
        ? "full"
        : "short",
    opening: {
      joinedOn: joinedOn?.startsWith(`${year}-`) ? joinedOn : null,
      messages: counts.messages >= floors.messages ? counts.messages : null,
      firstMessage: first,
    },
    calls:
      counts.callSeconds >= floors.callSeconds
        ? {
            seconds: counts.callSeconds,
            since: statsSince,
            months: monthsFrom(year, statsSince, now, counts.callMonths),
          }
        : null,
    people,
    watchParties:
      counts.partiesWatched > 0
        ? {
            total: counts.partiesWatched,
            since: sinceIn(year, baseline.partiesSince),
            tapes: counts.parties.slice(0, YEAR_RECAP_MAX_TAPES).map((party) => ({
              title: titleOf(party),
              watchedOn: activityDay(party.startedAtMs),
            })),
            fullest: fullest ? { title: titleOf(fullest)!, viewers: fullest.viewers } : null,
          }
        : null,
    music:
      counts.tracksQueued >= floors.tracksQueued
        ? { tracks: counts.tracksQueued, since: statsSince }
        : null,
    share:
      counts.shareSeconds >= floors.shareSeconds
        ? { seconds: counts.shareSeconds, since: statsSince }
        : null,
    habits: {
      server: server
        ? {
            id: server.id,
            name: names.servers.get(server.id)!,
            messages: server.messages,
            channelName: channel ? names.channels.get(channel.id)! : null,
          }
        : null,
      hour:
        counts.messages >= floors.messagesForHour
          ? counts.messagesByHour.indexOf(Math.max(...counts.messagesByHour))
          : null,
      days:
        counts.activeDays >= floors.activeDays
          ? { count: counts.activeDays, since: sinceIn(year, baseline.activitySince) }
          : null,
      reaction:
        counts.reaction && counts.reaction.count >= floors.reactions ? counts.reaction : null,
    },
    genre: yearRecapGenre({ ...counts, ...baseline }),
  };
}

/** Null when there is nothing to open: flag off, out of season, or opted out. */
export async function getYearRecap(
  user: Pick<DbUser, "id" | "is_character">,
  now: Date = new Date(),
): Promise<YearRecap | null> {
  const config = await getYearRecapConfig(user, now);
  if (!config.available) {
    return null;
  }
  const { year, final } = yearRecapSeason(now);
  const baseline = await loadBaseline(year, final);
  const counts = await loadCountedYear(user.id, year, final, baseline);
  const recap = await tellYear(user, year, final, counts, baseline, now);
  opened += 1;
  return recap;
}

// ------------------------------------------------------------------ export

export interface PersonalExportYearRecap {
  optedOut: boolean;
  /** When counting was last turned off, and back on. Null if that never happened. */
  optedOutAt: string | null;
  optedInAt: string | null;
  /** One entry per São Paulo day with any. */
  days: Array<{
    day: string;
    callSeconds: number;
    shareSeconds: number;
    openMicrophoneSeconds: number;
    shareWithoutMicrophoneSeconds: number;
    tracksQueued: number;
  }>;
  watchParties: Array<{ channelId: string; startedAt: string }>;
  daysActive: string[];
  /** Years already counted and saved, exactly as they are stored. */
  saved: Array<{ year: number; savedAt: string; data: unknown }>;
}

/** Everything the Retrospectiva keeps about one person, for `GET /api/me/export`. */
export async function exportYearRecap(userId: string): Promise<PersonalExportYearRecap> {
  const days = await getPool().query<{
    day: string;
    voice_seconds: number;
    share_seconds: number;
    open_mic_seconds: number;
    share_muted_seconds: number;
    music_queued: number;
  }>(
    `SELECT to_char(day, 'YYYY-MM-DD') AS day, voice_seconds, share_seconds,
            open_mic_seconds, share_muted_seconds, music_queued
       FROM user_daily_stats WHERE user_id = $1 ORDER BY user_daily_stats.day`,
    [userId],
  );
  const parties = await getPool().query<{ channel_id: string; started_at_ms: string }>(
    `SELECT channel_id, started_at_ms::text FROM user_watch_parties
      WHERE user_id = $1 ORDER BY user_watch_parties.started_at_ms`,
    [userId],
  );
  const active = await getPool().query<{ day: string }>(
    `SELECT to_char(day, 'YYYY-MM-DD') AS day FROM user_activity_days
      WHERE user_id = $1 ORDER BY user_activity_days.day`,
    [userId],
  );
  const saved = await getPool().query<{ year: number; computed_at: Date; data: unknown }>(
    `SELECT year, computed_at, data FROM year_recaps WHERE user_id = $1 ORDER BY year`,
    [userId],
  );
  const optOuts = await getPool().query<{ opted_out_at: Date; opted_in_at: Date | null }>(
    `SELECT opted_out_at, opted_in_at FROM year_recap_opt_outs WHERE user_id = $1`,
    [userId],
  );
  const optOut = optOuts.rows[0];
  return {
    optedOut: optOut !== undefined && optOut.opted_in_at === null,
    optedOutAt: optOut?.opted_out_at.toISOString() ?? null,
    optedInAt: optOut?.opted_in_at?.toISOString() ?? null,
    days: days.rows.map((row) => ({
      day: row.day,
      callSeconds: row.voice_seconds,
      shareSeconds: row.share_seconds,
      openMicrophoneSeconds: row.open_mic_seconds,
      shareWithoutMicrophoneSeconds: row.share_muted_seconds,
      tracksQueued: row.music_queued,
    })),
    watchParties: parties.rows.map((row) => ({
      channelId: row.channel_id,
      startedAt: new Date(Number(row.started_at_ms)).toISOString(),
    })),
    daysActive: active.rows.map((row) => row.day),
    saved: saved.rows.map((row) => ({
      year: row.year,
      savedAt: row.computed_at.toISOString(),
      data: row.data,
    })),
  };
}
