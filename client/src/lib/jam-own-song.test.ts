import { describe, expect, it } from "vitest";
import { song } from "@/lib/jam-test-fixtures";
import {
  continuableSong,
  hasOwnSong,
  isOwnSinglePartSong,
  nextOwnInstrument,
  ownSinglePartSongs,
} from "./jam-own-song";

/**
 * 2026-11-29: a server's owner made four songs in 17 minutes, each with one part of his own, because
 * every door he found after sending the first part started a NEW song. These are the rules the doors
 * back into his own song share (the wall's card, the start sheet's line, the done screen, the funnel).
 */

const ME = "44444444-4444-4444-8444-444444444444";
const OTHER = "55555555-5555-4555-8555-555555555555";

describe("a song of mine with only my own part", () => {
  it("is a song I started, with one part, by one person", () => {
    expect(isOwnSinglePartSong(song({ authorId: ME, trackCount: 1, contributorCount: 1 }), ME)).toBe(true);
  });

  it("is still that song after a retake: the replaced recording stays in as a second track, out of the mix", () => {
    // "Regravar" swaps the old take out of the mix; it is not deleted, so trackCount reads 2 and the instrument is the same
    const retaken = song({ authorId: ME, trackCount: 2, instruments: ["guitar"], contributorCount: 1 });
    expect(isOwnSinglePartSong(retaken, ME)).toBe(true);
    expect(continuableSong([retaken], ME)?.id).toBe(retaken.id);
  });

  it("is not somebody else's song", () => {
    expect(isOwnSinglePartSong(song({ authorId: OTHER, trackCount: 1, contributorCount: 1 }), ME)).toBe(false);
  });

  it("stops being one the moment a second instrument or a second person arrives", () => {
    expect(isOwnSinglePartSong(song({ authorId: ME, trackCount: 2, instruments: ["guitar", "vocals"], contributorCount: 1 }), ME)).toBe(false);
    expect(isOwnSinglePartSong(song({ authorId: ME, trackCount: 2, instruments: ["guitar"], contributorCount: 2 }), ME)).toBe(false);
  });

  it("is not a song with nothing on it yet, and nobody signed out has one", () => {
    expect(isOwnSinglePartSong(song({ authorId: ME, trackCount: 0, instruments: [], contributorCount: 0 }), ME)).toBe(false);
    expect(isOwnSinglePartSong(song({ authorId: ME }), null)).toBe(false);
    expect(isOwnSinglePartSong(song({ authorId: null }), undefined)).toBe(false);
  });
});

describe("which song the start sheet offers to continue", () => {
  const older = song({ id: "a", title: "First", authorId: ME, updatedAt: "2026-11-29T23:12:00.000Z" });
  const newer = song({ id: "b", title: "Second", authorId: ME, updatedAt: "2026-11-29T23:18:00.000Z" });

  it("is the newest of my single-part songs", () => {
    expect(continuableSong([older, newer], ME)?.id).toBe("b");
    expect(ownSinglePartSongs([older, newer], ME).map((one) => one.id)).toEqual(["b", "a"]);
  });

  it("skips what is not mine or is no longer alone, and is null when nothing is left", () => {
    const band = song({
      id: "c",
      authorId: ME,
      trackCount: 3,
      instruments: ["guitar", "bass"],
      contributorCount: 2,
      updatedAt: "2026-11-30T01:00:00.000Z",
    });
    const theirs = song({ id: "d", authorId: OTHER, updatedAt: "2026-11-30T02:00:00.000Z" });
    expect(continuableSong([band, theirs, older], ME)?.id).toBe("a");
    expect(continuableSong([band, theirs], ME)).toBeNull();
    expect(continuableSong([older], null)).toBeNull();
  });

  it("does not reorder the wall's own list", () => {
    const list = [older, newer];
    ownSinglePartSongs(list, ME);
    expect(list.map((one) => one.id)).toEqual(["a", "b"]);
  });
});

describe("when 'new song' has to say it is new", () => {
  it("is once the person has any song on this wall, whatever is on it", () => {
    expect(hasOwnSong([song({ authorId: ME, trackCount: 4, contributorCount: 3 })], ME)).toBe(true);
    expect(hasOwnSong([song({ authorId: OTHER })], ME)).toBe(false);
    expect(hasOwnSong([], ME)).toBe(false);
    expect(hasOwnSong([song({ authorId: ME })], null)).toBe(false);
  });
});

describe("what the second part is recorded on", () => {
  it("is an instrument the song does not have yet, not a retake of the first", () => {
    expect(nextOwnInstrument(["guitar"], null)).toBe("vocals");
    expect(nextOwnInstrument(["vocals"], null)).toBe("guitar");
  });

  it("honours what the person plays, among the free ones", () => {
    expect(nextOwnInstrument(["guitar"], ["guitar", "bass"])).toBe("bass");
    expect(nextOwnInstrument(["guitar"], ["listen"])).toBe("vocals");
  });

  it("falls back to the usual first when the song has every instrument", () => {
    const all = ["vocals", "guitar", "bass", "drums", "keys", "other"] as const;
    expect(nextOwnInstrument(all, null)).toBe(nextOwnInstrument([], null));
  });
});
