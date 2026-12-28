import { createHash } from "node:crypto";
import {
  JAM_FUNNEL_EVENTS,
  JAM_FUNNEL_ONCE_PER_DAY,
  type JamFunnelClientEventInput,
  type JamFunnelEvent,
  type JamFunnelProps,
  type OperatorJamFunnel,
} from "@pqp/shared";
import { getPool } from "../db.js";
import { jamFunnelEnabled } from "../lib/jam-public-config.js";
import { logEvent } from "../lib/log.js";
import { ACTIVITY_TIMEZONE } from "./user-activity.js";

/**
 * The Jam funnel event log (`docs/JAM_BETA.md`, "Where people stop"), behind the
 * global runtime flag `jam_funnel_events` (default off, read on every write).
 *
 * WHAT IS STORED. A step name from a fixed list, who (a nullable account) and
 * where (a nullable server), the enumerated props of `jamFunnelPropsSchema`, and
 * the time. No free text, no message or song content, no IP, no user agent. The
 * route's schema is what keeps that true for the client (`.strict()` props, closed
 * enums); the server's own writers pass literals.
 *
 * NEVER IN THE WAY. Every writer here is fire-and-forget by contract: a failure is
 * logged and swallowed, because a funnel that can fail a channel create or a part
 * upload costs more than it measures. Off, a writer returns before it touches the
 * database.
 *
 * ONCE A DAY. The `*_shown` events carry a `dedupe` key (name, surface, day) that a
 * unique index keeps one per account, so the promise does not depend on a client
 * that may reload fifty times. The day is the instance's (São Paulo), like every
 * other daily number the dashboard shows.
 *
 * RETENTION. `pruneJamFunnelEvents`, daily from `jobs.ts`: 90 days.
 */

export const OPERATOR_JAM_FUNNEL_PATH = "/api/admin/jam-funnel";

export const JAM_FUNNEL_RETENTION_DAYS = 90;

const dayFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: ACTIVITY_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** `YYYY-MM-DD` in the instance's day. */
export function funnelDay(at: Date = new Date()): string {
  return dayFormatter.format(at);
}

/** The unique key of a once-a-day event, or null for one that may repeat. */
export function funnelDedupeKey(
  name: JamFunnelEvent,
  props: JamFunnelProps | undefined,
  at: Date = new Date(),
  songId?: string | null,
): string | null {
  if (!JAM_FUNNEL_ONCE_PER_DAY.includes(name)) {
    return null;
  }
  // A step about a song is once per song: the key carries a short hash of the id, never the id, so
  // the table cannot be read back to a song.
  const song = songId ? `|${createHash("sha256").update(songId.toLowerCase()).digest("hex").slice(0, 16)}` : "";
  return `${name}|${props?.surface ?? ""}${song}|${funnelDay(at)}`;
}

export interface JamFunnelRow {
  userId: string | null;
  serverId: string | null;
  name: JamFunnelEvent;
  props?: JamFunnelProps;
  /** Only to build the once-a-day key; never stored. */
  songId?: string | null;
}

/** Test seam: how many rows a flush tried to write, whatever the database kept. Never read in a running server. */
export const funnelWrites = { attempted: 0 };

async function insertRows(rows: readonly JamFunnelRow[]): Promise<void> {
  if (rows.length === 0) {
    return;
  }
  funnelWrites.attempted += rows.length;
  const at = new Date();
  await getPool().query(
    `INSERT INTO jam_funnel_events (user_id, server_id, name, props, dedupe)
     SELECT t.u, t.s, t.n, t.p::jsonb, t.d
       FROM unnest($1::uuid[], $2::uuid[], $3::text[], $4::text[], $5::text[]) AS t(u, s, n, p, d)
     ON CONFLICT (user_id, dedupe) WHERE dedupe IS NOT NULL DO NOTHING`,
    [
      rows.map((row) => row.userId),
      rows.map((row) => row.serverId),
      rows.map((row) => row.name),
      rows.map((row) => JSON.stringify(row.props ?? {})),
      rows.map((row) => funnelDedupeKey(row.name, row.props, at, row.songId)),
    ],
  );
}

/**
 * One step the server itself witnessed (`beta_signup`, `owner_notice_sent`,
 * `channel_created`, `part_sent`). Never throws, never waits on a flag that is off.
 */
export async function noteJamFunnel(row: JamFunnelRow): Promise<void> {
  await noteJamFunnelMany([row]);
}

/**
 * How long a caller that already did its real work waits for the funnel's row. The write is
 * best-effort telemetry: past this the caller moves on (the insert keeps going in the
 * background, and its failure is still logged), so a stalled pool never holds a finished
 * signup, notice or part upload open.
 */
export const JAM_FUNNEL_WRITE_WAIT_MS = 500;

export async function noteJamFunnelMany(rows: readonly JamFunnelRow[]): Promise<void> {
  if (!jamFunnelEnabled() || rows.length === 0) {
    return;
  }
  const write = insertRows(rows).catch((error: unknown) => {
    logEvent("jamFunnel.writeFailed", { reason: error instanceof Error ? error.message.slice(0, 120) : "unknown" });
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    write,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, JAM_FUNNEL_WRITE_WAIT_MS);
    }),
  ]);
  clearTimeout(timer);
}

/**
 * The client's batch (`POST /api/jam/funnel`). The server id a step names is kept
 * only when the sender is a member of it: a step with somebody else's server is
 * stored without one, never with it, so one account cannot write into another
 * server's funnel. Returns whether anything was handed to the database.
 */
export async function recordClientJamFunnel(userId: string, events: readonly JamFunnelClientEventInput[]): Promise<boolean> {
  if (!jamFunnelEnabled() || events.length === 0) {
    return false;
  }
  try {
    const named = [...new Set(events.map((event) => event.serverId).filter((id): id is string => typeof id === "string"))];
    let mine = new Set<string>();
    if (named.length > 0) {
      const member = await getPool().query<{ server_id: string }>(
        `SELECT server_id FROM server_members WHERE user_id = $1 AND server_id = ANY($2::uuid[])`,
        [userId, named],
      );
      mine = new Set(member.rows.map((row) => row.server_id));
    }
    await insertRows(
      events.map((event) => ({
        userId,
        serverId: event.serverId && mine.has(event.serverId) ? event.serverId : null,
        name: event.name,
        props: event.props,
        songId: event.songId,
      })),
    );
    return true;
  } catch (error) {
    logEvent("jamFunnel.writeFailed", { reason: error instanceof Error ? error.message.slice(0, 120) : "unknown" });
    return false;
  }
}

/** Daily: rows past the retention window go. Runs whatever the flag says, so turning it off never keeps old rows. */
export async function pruneJamFunnelEvents(): Promise<number> {
  const result = await getPool().query(
    `DELETE FROM jam_funnel_events WHERE created_at < NOW() - make_interval(days => $1)`,
    [JAM_FUNNEL_RETENTION_DAYS],
  );
  return result.rowCount ?? 0;
}

// ---------------------------------------------------------------- operator

export function jamFunnelQuery(query: URLSearchParams): { days: number } {
  const raw = Number(query.get("days") ?? "14");
  const days = Number.isFinite(raw) ? Math.floor(raw) : 14;
  return { days: Math.min(JAM_FUNNEL_RETENTION_DAYS, Math.max(1, days)) };
}

/**
 * `GET /api/admin/jam-funnel?days=14`: counts per step per day, distinct people per
 * step, and where each server that asked for the Jam stands. The server rows and the
 * headline are read from the Jam's own tables (channels, songs, parts), not from the
 * event log, so they are true for everything that happened before the flag went on
 * and whatever it says now. Counts and server names only: no account is named.
 */
export async function jamFunnelReport(input: { days: number }): Promise<OperatorJamFunnel> {
  const pool = getPool();
  const [totals, daily, servers, headline] = await Promise.all([
    pool.query<{ name: JamFunnelEvent; total: number; people: number }>(
      `SELECT name, COUNT(*)::int AS total, COUNT(DISTINCT user_id)::int AS people
         FROM jam_funnel_events
        WHERE created_at >= NOW() - make_interval(days => $1)
        GROUP BY name`,
      [input.days],
    ),
    pool.query<{ day: string; name: JamFunnelEvent; total: number; people: number }>(
      `SELECT to_char(created_at AT TIME ZONE $2, 'YYYY-MM-DD') AS day, name,
              COUNT(*)::int AS total, COUNT(DISTINCT user_id)::int AS people
         FROM jam_funnel_events
        WHERE created_at >= NOW() - make_interval(days => $1)
        GROUP BY 1, 2
        ORDER BY 1, 2`,
      [input.days, ACTIVITY_TIMEZONE],
    ),
    pool.query<{
      server_id: string;
      name: string;
      notified_at: Date | null;
      channel_at: Date | null;
      first_part_at: Date | null;
      second_at: Date | null;
    }>(
      `WITH asked AS (
         SELECT server_id, MIN(notified_at) AS notified_at
           FROM jam_beta_signups
          WHERE server_id IS NOT NULL AND kind = 'request'
          GROUP BY server_id
       ),
       jams AS (
         SELECT server_id, MIN(created_at) AS channel_at
           FROM channels WHERE type = 'jam' GROUP BY server_id
       ),
       first_part AS (
         SELECT DISTINCT ON (s.server_id) s.server_id, t.author_id, t.created_at
           FROM jam_tracks t JOIN jam_songs s ON s.id = t.song_id
          WHERE t.deleted_at IS NULL AND s.deleted_at IS NULL
          ORDER BY s.server_id, t.created_at, t.id
       ),
       second AS (
         SELECT f.server_id, MIN(t.created_at) AS at
           FROM first_part f
           JOIN jam_songs s ON s.server_id = f.server_id AND s.deleted_at IS NULL
           JOIN jam_tracks t ON t.song_id = s.id AND t.deleted_at IS NULL
                            AND t.author_id <> f.author_id
          GROUP BY f.server_id
       )
       SELECT sv.id AS server_id, sv.name, a.notified_at, j.channel_at,
              f.created_at AS first_part_at, sc.at AS second_at
         FROM servers sv
         LEFT JOIN asked a ON a.server_id = sv.id
         LEFT JOIN jams j ON j.server_id = sv.id
         LEFT JOIN first_part f ON f.server_id = sv.id
         LEFT JOIN second sc ON sc.server_id = sv.id
        WHERE a.server_id IS NOT NULL OR j.server_id IS NOT NULL
        ORDER BY a.notified_at NULLS LAST, j.channel_at NULLS LAST, sv.name
        LIMIT 200`,
    ),
    pool.query<{ with_parts: number; with_two: number }>(
      `SELECT COUNT(*)::int AS with_parts,
              COUNT(*) FILTER (WHERE people >= 2)::int AS with_two
         FROM (SELECT t.song_id, COUNT(DISTINCT t.author_id) AS people
                 FROM jam_tracks t JOIN jam_songs s ON s.id = t.song_id
                WHERE t.deleted_at IS NULL AND s.deleted_at IS NULL
                GROUP BY t.song_id) per_song`,
    ),
  ]);

  const byName = new Map(totals.rows.map((row) => [row.name, row]));
  const iso = (value: Date | null) => (value ? value.toISOString() : null);
  return {
    enabled: jamFunnelEnabled(),
    days: input.days,
    events: JAM_FUNNEL_EVENTS.map((name) => ({
      name,
      total: byName.get(name)?.total ?? 0,
      people: byName.get(name)?.people ?? 0,
    })),
    daily: daily.rows.map((row) => ({ day: row.day, name: row.name, total: row.total, people: row.people })),
    servers: servers.rows.map((row) => ({
      serverId: row.server_id,
      serverName: row.name,
      notifiedAt: iso(row.notified_at),
      channelCreatedAt: iso(row.channel_at),
      firstPartAt: iso(row.first_part_at),
      secondPersonPartAt: iso(row.second_at),
    })),
    songsWithTwoPeople: headline.rows[0]?.with_two ?? 0,
    songsWithParts: headline.rows[0]?.with_parts ?? 0,
  };
}
