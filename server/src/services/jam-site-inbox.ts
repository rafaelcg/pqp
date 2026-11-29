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
  const result = await getPool().query<{
    song_id: string;
    title: string;
    instrument: string;
    created_at: Date;
    sender: string | null;
  }>(
    `SELECT s.id AS song_id, s.title, t.instrument, t.created_at, u.display_name AS sender
       FROM jam_tracks t
       JOIN jam_public_tracks pt ON pt.track_id = t.id
       JOIN jam_songs s ON s.id = t.song_id
       JOIN jam_public_songs p ON p.song_id = s.id
       LEFT JOIN users u ON u.id = t.author_id
      WHERE s.author_id = $1 AND pt.outside AND pt.removed_at IS NULL AND NOT t.in_mix
        AND t.deleted_at IS NULL AND s.deleted_at IS NULL AND p.removed_at IS NULL
      ORDER BY t.created_at DESC
      LIMIT 200`,
    [userId],
  );
  const bySong = new Map<string, JamSiteWaiting>();
  const kinds = new Map<string, string[]>();
  for (const row of result.rows) {
    // Newest first, so the first row of a song is the one that names the sender.
    kinds.set(row.song_id, [...(kinds.get(row.song_id) ?? []), row.instrument]);
    const held = bySong.get(row.song_id);
    if (held) {
      held.count += 1;
      continue;
    }
    bySong.set(row.song_id, {
      songId: row.song_id,
      title: row.title,
      count: 1,
      instruments: [],
      from: firstNameOf(row.sender),
      at: row.created_at.toISOString(),
    });
  }
  const groups = [...bySong.values()].slice(0, LIMIT);
  for (const group of groups) {
    group.instruments = sorted(kinds.get(group.songId) ?? []);
  }
  return groups;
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
