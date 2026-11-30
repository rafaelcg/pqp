import {
  JAM_INSTRUMENTS,
  type JamInstrument,
  type JamSiteAnswer,
  type JamSiteInboxResponse,
  type JamSiteSong,
  type JamSiteWaiting,
} from "@pqp/shared";
import { getPool } from "../db.js";
import { jamPublicMediaUrl } from "./jam-public-media.js";
import { PUBLIC_COVER_KEY_SQL } from "./jam-public-sql.js";
import { listJamTakeNotices } from "./jam-take-notices.js";
import { myPublicParts } from "./jam-public.js";

/**
 * WHAT THE SITE'S INBOX ANSWERS (`GET /api/jam-site/inbox`, `jam_site_inbox`).
 *
 * The starter's side and the sender's side of "a friend sent a part", as plain state the site
 * can draw with no account of its own: parts waiting on the songs the person started, the
 * songs themselves, the parts they sent and where each stands, and the open answers
 * (`accepted` / `refused` notices). Read from the rows, the same ones the app's own lists read
 * (`jamPublicInboxFor`, `myPublicParts`, `listJamTakeNotices`), so the site and the app can
 * never disagree about what is waiting. Names are the FIRST word of the account's display name,
 * which is all a header or a line needs; no id, handle, avatar address or media URL of a person
 * is in it, and nothing here can change a row.
 */

const LIMIT = 50;
const NAME_MAX = 20;

/** The first word of a display name, without control characters, cut short; null when there is none. */
export function firstNameOf(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const word = raw.replace(/[\p{Cc}\p{Cf}]+/gu, "").trim().split(/\s+/u)[0] ?? "";
  const cut = Array.from(word).slice(0, NAME_MAX).join("");
  return cut === "" ? null : cut;
}

function instrumentOf(value: string): JamInstrument {
  return (JAM_INSTRUMENTS as readonly string[]).includes(value) ? (value as JamInstrument) : "other";
}

function sorted(list: readonly string[]): JamInstrument[] {
  const rank = (one: JamInstrument) => JAM_INSTRUMENTS.indexOf(one);
  return [...new Set(list.map(instrumentOf))].sort((a, b) => rank(a) - rank(b));
}

async function waitingOn(userId: string): Promise<JamSiteWaiting[]> {
  // Counted and grouped IN the statement, per song, and only then limited: a person with many parts waiting
  // must never see a count that stops at some row limit, or songs that drop out of the list.
  const result = await getPool().query<{
    song_id: string;
    title: string;
    count: number;
    instruments: string[];
    at: Date;
    sender: string | null;
  }>(
    `WITH waiting AS (
       SELECT s.id AS song_id, s.title, COUNT(*)::int AS count,
              array_agg(DISTINCT t.instrument) AS instruments,
              MAX(t.created_at) AS at
         FROM jam_tracks t
         JOIN jam_public_tracks pt ON pt.track_id = t.id
         JOIN jam_songs s ON s.id = t.song_id
         JOIN jam_public_songs p ON p.song_id = s.id
        WHERE s.author_id = $1 AND pt.outside AND pt.removed_at IS NULL AND NOT t.in_mix
          AND t.deleted_at IS NULL AND s.deleted_at IS NULL AND p.removed_at IS NULL
        GROUP BY s.id, s.title
        ORDER BY MAX(t.created_at) DESC
        LIMIT ${LIMIT}
     )
     SELECT w.song_id, w.title, w.count, w.instruments, w.at, newest.sender
       FROM waiting w
       LEFT JOIN LATERAL (
         -- The newest sender only: one row, never a sort of every waiting part of the song.
         SELECT u.display_name AS sender
           FROM jam_tracks t
           JOIN jam_public_tracks pt ON pt.track_id = t.id
           LEFT JOIN users u ON u.id = t.author_id
          WHERE t.song_id = w.song_id AND pt.outside AND pt.removed_at IS NULL AND NOT t.in_mix
            AND t.deleted_at IS NULL
          ORDER BY t.created_at DESC
          LIMIT 1
       ) newest ON TRUE
      ORDER BY w.at DESC`,
    [userId],
  );
  return result.rows.map((row) => ({
    songId: row.song_id,
    title: row.title,
    count: row.count,
    instruments: sorted(row.instruments),
    from: firstNameOf(row.sender),
    at: row.at.toISOString(),
  }));
}

async function startedSongs(userId: string): Promise<JamSiteSong[]> {
  const result = await getPool().query<{
    id: string;
    title: string;
    cover_key: string | null;
    parts: number;
    plays: string;
    live: boolean;
    published_at: Date;
  }>(
    `SELECT s.id, s.title, ${PUBLIC_COVER_KEY_SQL} AS cover_key,
            (SELECT COUNT(*)::int FROM jam_tracks t
              WHERE t.song_id = s.id AND t.in_mix AND t.deleted_at IS NULL) AS parts,
            p.plays_count::text AS plays,
            (p.hidden_at IS NULL AND p.review_state IN ('none', 'approved')) AS live,
            p.published_at
       FROM jam_public_songs p
       JOIN jam_songs s ON s.id = p.song_id
      WHERE s.author_id = $1 AND s.deleted_at IS NULL
        AND p.unpublished_at IS NULL AND p.removed_at IS NULL
      ORDER BY p.published_at DESC
      LIMIT ${LIMIT}`,
    [userId],
  );
  return result.rows.map((row) => ({
    songId: row.id,
    title: row.title,
    coverUrl: row.cover_key ? jamPublicMediaUrl(row.cover_key) || null : null,
    parts: row.parts,
    plays: Number(row.plays),
    status: row.live ? "live" : "review",
    publishedAt: row.published_at.toISOString(),
  }));
}

async function openAnswers(userId: string): Promise<JamSiteAnswer[]> {
  const { notices } = await listJamTakeNotices(userId);
  const answered = notices.filter((one) => one.kind === "accepted" || one.kind === "refused").slice(0, 20);
  if (answered.length === 0) {
    return [];
  }
  const starters = await getPool().query<{ id: string; name: string | null }>(
    `SELECT s.id, su.display_name AS name
       FROM jam_songs s LEFT JOIN users su ON su.id = s.author_id
      WHERE s.id = ANY($1::uuid[])`,
    [answered.map((one) => one.songId)],
  );
  const names = new Map(starters.rows.map((row) => [row.id, firstNameOf(row.name)]));
  return answered.map((one) => ({
    id: one.id,
    kind: one.kind === "refused" ? "refused" : "accepted",
    songId: one.songId,
    title: one.title,
    instruments: one.instruments,
    by: names.get(one.songId) ?? null,
    at: one.updatedAt,
  }));
}

export async function jamSiteInboxFor(userId: string): Promise<JamSiteInboxResponse> {
  const [waiting, songs, sent, answers] = await Promise.all([
    waitingOn(userId),
    startedSongs(userId),
    myPublicParts(userId),
    openAnswers(userId),
  ]);
  return { waiting, songs, sent: sent.slice(0, LIMIT), answers };
}

/** Does this account still exist and is it not being deleted? What a token must also be true of. */
export async function jamSiteAccountActive(userId: string): Promise<boolean> {
  const result = await getPool().query(
    `SELECT 1 FROM users WHERE id = $1 AND deletion_started_at IS NULL`,
    [userId],
  );
  return (result.rowCount ?? 0) > 0;
}
