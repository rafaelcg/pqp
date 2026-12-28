import type { JamInstrument, JamSongSummary } from "@pqp/shared";
import { JAM_INSTRUMENT_ORDER } from "@/lib/jam-instruments";
import { preselectInstrument } from "@/lib/jam-record";

/**
 * "Another part on MY song". On 2026-11-29 a server's owner made four songs in 17 minutes, each with one
 * part of his own and all with the same title: after sending the first he wanted to add to it and every
 * door he found started a NEW song. These are the rules the Jam's doors back into that song share, so
 * the wall's card, the start sheet's "continue" line, the done screen and the funnel agree on what
 * "a song I started and nobody else is on yet" is.
 */

type OwnSongFields = Pick<JamSongSummary, "authorId" | "instruments" | "contributorCount" | "updatedAt">;

/**
 * A song the viewer started whose only part is the viewer's own: one person on it and one instrument.
 *
 * Not `trackCount === 1`: "Regravar" (and any retake) leaves the replaced recording in the song, out of the
 * mix, so a song with one live part can have two tracks. `instruments` (distinct instruments among the
 * live tracks, in the mix or not) and `contributorCount` (distinct people) do not move on a retake, and
 * they do move on the things that make it a band: a second instrument or a second person.
 */
export function isOwnSinglePartSong(song: OwnSongFields, viewerId: string | null | undefined): boolean {
  return Boolean(viewerId) && song.authorId === viewerId && song.instruments.length === 1 && song.contributorCount === 1;
}

/** The viewer's songs on this wall that still have only their own part, newest activity first. */
export function ownSinglePartSongs<T extends OwnSongFields>(songs: readonly T[], viewerId: string | null | undefined): T[] {
  if (!viewerId) {
    return [];
  }
  return songs
    .filter((song) => isOwnSinglePartSong(song, viewerId))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** The one song the start sheet offers to continue: the viewer's most recently touched single-part song. */
export function continuableSong<T extends OwnSongFields>(songs: readonly T[], viewerId: string | null | undefined): T | null {
  return ownSinglePartSongs(songs, viewerId)[0] ?? null;
}

/** Whether the viewer started a song on this wall at all, which is when "new song" has to say it is NEW. */
export function hasOwnSong(songs: readonly Pick<JamSongSummary, "authorId">[], viewerId: string | null | undefined): boolean {
  return Boolean(viewerId) && songs.some((song) => song.authorId === viewerId);
}

/**
 * What the second part is recorded on: an instrument the song does not have yet (a second instrument is
 * what somebody adding to their own song means), the one they said they play first among those, else the
 * first free one in the usual order. A song that already has every instrument keeps the usual first.
 */
export function nextOwnInstrument(
  existing: readonly JamInstrument[],
  played: readonly string[] | null | undefined,
): JamInstrument {
  const free = JAM_INSTRUMENT_ORDER.filter((one) => !existing.includes(one));
  const pool = free.length > 0 ? free : JAM_INSTRUMENT_ORDER;
  return preselectInstrument({ played, addable: pool, fallback: pool[0] ?? "guitar" });
}
