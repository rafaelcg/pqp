import { describe, expect, it } from "vitest";
import {
  musicAdvance,
  musicServerWriteAllowed,
  musicSkipAtOnce,
  musicSkipVotesNeeded,
  type MusicState,
  type MusicStateWrite,
  type MusicTrack,
} from "./music.js";

/*
 * "Votação pra pular música não faz sentido com 1 pessoa na call": a member
 * with no MANAGE_MUSIC, alone in a call with their own queue, needed two
 * votes and there was one person. The threshold stays `max(2, ceil(n / 2))`
 * (one voter must not carry a room of two), and two doors sit beside it:
 * nobody else is seated, or the writer asked for this very track. Nothing
 * else widened.
 */

const addedBy = (
  id: string,
  userId: string,
  extra: Partial<MusicTrack> = {},
): MusicTrack => ({
  id,
  provider: "youtube",
  videoId: "dQw4w9WgXcQ",
  title: `Track ${id}`,
  sourceUrl: null,
  thumbnailUrl: null,
  durationMs: 200_000,
  addedByUserId: userId,
  addedByName: userId,
  ...extra,
});

const state = (overrides: Partial<MusicState> = {}): MusicState => ({
  current: addedBy("a", "u1"),
  queue: [],
  status: "playing",
  positionMs: 0,
  atMs: 0,
  rev: 1,
  actorId: "p1",
  openControls: false,
  repeat: "off",
  skipVotes: [],
  history: [],
  autoplay: false,
  ...overrides,
});

const written = (next: Omit<MusicState, "rev" | "actorId" | "atMs">): MusicStateWrite => ({
  atMs: 0,
  rev: 2,
  actorId: "p2",
  ...next,
});

/** What the server asks: the cluster's roster and a clock mid-track. */
function serverAsks(
  held: MusicState,
  userId: string,
  seatedUserIds: string[],
  roomSize = seatedUserIds.length,
  incoming: MusicStateWrite = written(musicAdvance(held)),
): boolean {
  return musicServerWriteAllowed(held, incoming, {
    userId,
    canManage: false,
    canAdd: true,
    roomSize,
    seatedUserIds,
    peerId: incoming.actorId,
    expectedPositionMs: 30_000,
  });
}

/** The same question the client asks to decide which button to draw. */
function clientAsks(
  held: MusicState,
  userId: string,
  seatedUserIds: string[],
  roomSize = seatedUserIds.length,
): boolean {
  return musicSkipAtOnce(held.current, userId, roomSize, seatedUserIds) !== null;
}

const queue = [addedBy("b", "u2"), addedBy("c", "u1")];

describe("alone in the room", () => {
  it("skips another person's leftover song at once", () => {
    // u1 queued it and left; u2 is the only one seated.
    const held = state({ current: addedBy("a", "u1"), queue });
    expect(serverAsks(held, "u2", ["u2"])).toBe(true);
    expect(clientAsks(held, "u2", ["u2"])).toBe(true);
  });

  it("skips their own song at once", () => {
    const held = state({ current: addedBy("a", "u2"), queue });
    expect(serverAsks(held, "u2", ["u2"])).toBe(true);
  });

  it("skips into an empty queue, which ends the room as it always did", () => {
    const held = state({ current: addedBy("a", "u1"), queue: [] });
    expect(serverAsks(held, "u2", ["u2"])).toBe(true);
  });

  it("takes the related pick with the infinity on", () => {
    const held = state({ current: addedBy("a", "u1"), queue: [], autoplay: true });
    const incoming: MusicStateWrite = {
      ...written(musicAdvance(held)),
      current: addedBy("related", "u2", { autoplayed: true }),
      queue: [],
      status: "playing",
      positionMs: 0,
    };
    expect(serverAsks(held, "u2", ["u2"], 1, incoming)).toBe(true);
  });

  it("counts people, not seats: two tabs of one account are still alone", () => {
    const held = state({ current: addedBy("a", "u1"), queue });
    expect(serverAsks(held, "u2", ["u2", "u2"], 2)).toBe(true);
    expect(clientAsks(held, "u2", ["u2", "u2"], 2)).toBe(true);
  });

  it("is not alone when somebody else is seated, even one seat", () => {
    const held = state({ current: addedBy("a", "u1"), queue });
    expect(serverAsks(held, "u2", ["u2", "u3"])).toBe(false);
    expect(clientAsks(held, "u2", ["u2", "u3"])).toBe(false);
  });

  it("does not trust a roomSize of one when the roster names somebody else", () => {
    const held = state({ current: addedBy("a", "u1"), queue });
    expect(serverAsks(held, "u2", ["u2", "u3", "u4"], 1)).toBe(false);
  });

  it("is not alone on a roster that does not even hold the writer", () => {
    // A roster that has not caught up with this seat is not evidence.
    const held = state({ current: addedBy("a", "u1"), queue });
    expect(serverAsks(held, "u2", [])).toBe(false);
    expect(serverAsks(held, "u2", ["u7"])).toBe(false);
  });

  it("still refuses anything that is not an advance", () => {
    const held = state({ current: addedBy("a", "u1"), queue });
    // An advance that also drops the rest of the queue.
    expect(
      serverAsks(held, "u2", ["u2"], 1, written({ ...musicAdvance(held), queue: [] })),
    ).toBe(false);
    // "Parar para todos".
    expect(
      musicServerWriteAllowed(held, null, {
        userId: "u2",
        canManage: false,
        canAdd: true,
        roomSize: 1,
        seatedUserIds: ["u2"],
        peerId: "p2",
        expectedPositionMs: 30_000,
      }),
    ).toBe(false);
    // A pause.
    expect(
      serverAsks(held, "u2", ["u2"], 1, written({ ...held, status: "paused" })),
    ).toBe(false);
  });
});

describe("the person who added the current song", () => {
  it("skips it at once in a room of two", () => {
    const held = state({ current: addedBy("a", "u2"), queue });
    expect(serverAsks(held, "u2", ["u1", "u2"])).toBe(true);
    expect(clientAsks(held, "u2", ["u1", "u2"])).toBe(true);
  });

  it("skips it at once in a room of five", () => {
    const held = state({ current: addedBy("a", "u2"), queue });
    const room = ["u1", "u2", "u3", "u4", "u5"];
    expect(serverAsks(held, "u2", room)).toBe(true);
    expect(clientAsks(held, "u2", room)).toBe(true);
  });

  it("does not skip a song somebody else added, in a room of five", () => {
    const held = state({ current: addedBy("a", "u1"), queue });
    const room = ["u1", "u2", "u3", "u4", "u5"];
    expect(serverAsks(held, "u2", room)).toBe(false);
    expect(clientAsks(held, "u2", room)).toBe(false);
  });

  it("does not skip a song somebody else added, in a room of three", () => {
    const held = state({ current: addedBy("a", "u1"), queue });
    expect(serverAsks(held, "u2", ["u1", "u2", "u3"])).toBe(false);
  });

  it("gains nothing from having added a PREVIOUS track", () => {
    // u2 asked for "a", which is now in Tocadas; "b" is u1's.
    const held = state({
      current: addedBy("b", "u1"),
      queue: [addedBy("c", "u1")],
      history: [addedBy("a", "u2")],
    });
    const room = ["u1", "u2", "u3"];
    expect(serverAsks(held, "u2", room)).toBe(false);
    expect(clientAsks(held, "u2", room)).toBe(false);
  });

  it("gains nothing from a song queued for LATER than the current one", () => {
    const held = state({ current: addedBy("a", "u1"), queue: [addedBy("b", "u2")] });
    expect(serverAsks(held, "u2", ["u1", "u2", "u3"])).toBe(false);
  });

  it("does not own a track the room picked for itself", () => {
    // "Continuar com parecidas" files the pick under whoever fetched it,
    // with `autoplayed: true`. Nobody asked for it: the vote stays.
    const held = state({ current: addedBy("a", "u2", { autoplayed: true }), queue });
    const room = ["u1", "u2", "u3", "u4"];
    expect(serverAsks(held, "u2", room)).toBe(false);
    expect(clientAsks(held, "u2", room)).toBe(false);
  });

  it("is not helped by a forged adder on the WRITE: the rule reads the held state", () => {
    const held = state({ current: addedBy("a", "u1"), queue });
    const room = ["u1", "u2", "u3", "u4", "u5"];
    // An advance whose new current names u2 as the adder of "b".
    const forgedNext: MusicStateWrite = {
      ...written(musicAdvance(held)),
      current: addedBy("b", "u1"),
    };
    expect(serverAsks(held, "u2", room, 5, forgedNext)).toBe(false);
    // A rewrite of the song being played to claim it is no advance either.
    const claimed: MusicStateWrite = {
      ...written(musicAdvance(held)),
      current: addedBy("b", "u2"),
    };
    expect(serverAsks(held, "u2", room, 5, claimed)).toBe(false);
    const rewrittenCurrent: MusicStateWrite = {
      ...written({ ...held }),
      current: addedBy("a", "u2"),
    };
    expect(serverAsks(held, "u2", room, 5, rewrittenCurrent)).toBe(false);
  });

  it("cannot queue a track under somebody else's name", () => {
    const held = state({ current: addedBy("a", "u2"), queue: [] });
    const stuffed: MusicStateWrite = {
      ...written(held),
      queue: [addedBy("x", "u3")],
    };
    expect(serverAsks(held, "u2", ["u1", "u2", "u3"], 3, stuffed)).toBe(false);
  });
});

describe("everybody else keeps the vote", () => {
  it.each([2, 3, 4, 5, 9])("a lone voter, not the adder, does not carry a room of %i", (n) => {
    const room = ["u1", "u2", ...Array.from({ length: n - 2 }, (_, i) => `x${i}`)];
    const held = state({ current: addedBy("a", "u1"), queue });
    expect(musicSkipVotesNeeded(n)).toBeGreaterThanOrEqual(2);
    expect(serverAsks(held, "u2", room)).toBe(false);
  });

  it("a room of two still needs both", () => {
    const held = state({ current: addedBy("a", "u1"), queue });
    expect(serverAsks(held, "u2", ["u1", "u2"])).toBe(false);
    const voted = state({ current: addedBy("a", "u1"), queue, skipVotes: ["u1"] });
    expect(serverAsks(voted, "u2", ["u1", "u2"])).toBe(true);
  });

  it("a vote from somebody who left does not stand in for the second", () => {
    const held = state({ current: addedBy("a", "u1"), queue, skipVotes: ["gone"] });
    expect(serverAsks(held, "u2", ["u1", "u2"])).toBe(false);
  });

  it("a vote still goes through as a plain vote", () => {
    const held = state({ current: addedBy("a", "u1"), queue });
    expect(
      serverAsks(held, "u2", ["u1", "u2", "u3"], 3, written({ ...held, skipVotes: ["u2"] })),
    ).toBe(true);
  });

  it("a manager is untouched", () => {
    const held = state({ current: addedBy("a", "u1"), queue });
    expect(
      musicServerWriteAllowed(held, written(musicAdvance(held)), {
        userId: "u2",
        canManage: true,
        canAdd: true,
        roomSize: 5,
        seatedUserIds: ["u1", "u2", "u3", "u4", "u5"],
        peerId: "p2",
        expectedPositionMs: 30_000,
      }),
    ).toBe(true);
  });
});

describe("musicSkipAtOnce", () => {
  const cur = addedBy("a", "u2");

  it("names the reason", () => {
    expect(musicSkipAtOnce(cur, "u2", 1, ["u2"])).toBe("alone");
    expect(musicSkipAtOnce(cur, "u2", 3, ["u1", "u2", "u3"])).toBe("adder");
    expect(musicSkipAtOnce(cur, "u1", 3, ["u1", "u2", "u3"])).toBeNull();
    expect(musicSkipAtOnce(null, "u2", 1, ["u2"])).toBeNull();
  });

  it("falls back to the room size when the roster is not known (the client drawing)", () => {
    expect(musicSkipAtOnce(addedBy("a", "u1"), "u2", 1)).toBe("alone");
    expect(musicSkipAtOnce(addedBy("a", "u1"), "u2", 2)).toBeNull();
  });
});

describe("what an old client sends", () => {
  it("is accepted exactly as before: a vote, and nothing it could not already do", () => {
    // An old build in a room of three, not the adder: its vote is a plain
    // vote, and an advance with one vote of the two it needs is refused.
    const held = state({ current: addedBy("a", "u1"), queue });
    const room = ["u1", "u2", "u3"];
    expect(serverAsks(held, "u2", room, 3, written({ ...held, skipVotes: ["u2"] }))).toBe(true);
    expect(serverAsks(held, "u2", room)).toBe(false);
  });
});
