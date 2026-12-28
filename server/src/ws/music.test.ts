import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MUSIC_POSITION_TOLERANCE_MS,
  musicAdvance,
  type MusicState,
} from "@pqp/shared";
import {
  adoptMusicState,
  adoptMusicWithAnchor,
  applyMusicWrite,
  endMusic,
  getMusicState,
  musicExpectedPositionMs,
  resetMusicForTests,
} from "./music.js";

const ROOM = "11111111-1111-4111-8111-111111111111";
/*
 * `applyMusicWrite` takes the SERVER's rights, so `peerId` and
 * `seatedUserIds` are required: a caller that leaves one out would
 * otherwise get the client's lenient reading and still compile, which is
 * the mistake the type now refuses. A test is a caller like any other.
 */
const MANAGER = {
  userId: "u1",
  canManage: true,
  canAdd: true,
  roomSize: 4,
  peerId: "p1",
  seatedUserIds: ["u1", "u2"],
};
const MEMBER = {
  userId: "u2",
  canManage: false,
  canAdd: true,
  roomSize: 4,
  peerId: "p2",
  seatedUserIds: ["u1", "u2"],
};

const state = (overrides: Partial<MusicState> = {}): MusicState => ({
  current: {
    id: "t1",
    provider: "youtube",
    videoId: "dQw4w9WgXcQ",
    title: "Track",
    sourceUrl: null,
    thumbnailUrl: null,
    durationMs: null,
    addedByUserId: "u1",
    addedByName: "Ana",
  },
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
  ...overrides,
});

describe("applyMusicWrite", () => {
  beforeEach(() => resetMusicForTests());

  it("adopts a first write and hands a loser the held state", () => {
    expect(applyMusicWrite(ROOM, state({ rev: 3 }), MANAGER)).toEqual({
      kind: "accepted",
      state: state({ rev: 3 }),
    });
    // Signed as itself: an `actorId` that is not the sender's peer id is
    // refused before staleness is even asked, which is a different test.
    const lost = applyMusicWrite(ROOM, state({ rev: 2, actorId: "p2" }), {
      peerId: "p2",
      seatedUserIds: ["u1", "u2"],
      userId: "u2",
      canManage: true,
      canAdd: true,
      roomSize: 4,
    });
    expect(lost.kind).toBe("stale");
    expect(getMusicState(ROOM)?.rev).toBe(3);
  });

  it("never drops a pause, even past the budget", () => {
    applyMusicWrite(ROOM, state({ rev: 1 }), MANAGER);
    let coalesced = 0;
    for (let rev = 2; rev < 40; rev++) {
      const write = applyMusicWrite(ROOM, state({ rev, positionMs: rev }), MANAGER);
      if (write.kind === "coalesced") {
        coalesced += 1;
      }
    }
    expect(coalesced).toBeGreaterThan(0);
    // The coalesced position is still what a joiner is handed.
    expect(getMusicState(ROOM)?.positionMs).toBe(39);
    const pause = applyMusicWrite(ROOM, state({ rev: 40, status: "paused" }), MANAGER);
    expect(pause.kind).toBe("accepted");
  });

  it("null tears the queue down", () => {
    applyMusicWrite(ROOM, state(), MANAGER);
    expect(applyMusicWrite(ROOM, null, MANAGER)).toEqual({
      kind: "accepted",
      state: null,
    });
    expect(getMusicState(ROOM)).toBeNull();
    expect(endMusic(ROOM)).toBe(false);
  });

  it("refuses a skip from somebody without MANAGE_MUSIC and hands the held state back", () => {
    applyMusicWrite(ROOM, state({ rev: 1 }), MANAGER);
    const skip = applyMusicWrite(ROOM, state({ rev: 2, current: null, actorId: "p2" }), MEMBER);
    expect(skip).toEqual({ kind: "refused", held: state({ rev: 1 }) });
    expect(getMusicState(ROOM)?.rev).toBe(1);
  });

  it("lets anybody who can speak append their own song", () => {
    applyMusicWrite(ROOM, state({ rev: 1 }), MANAGER);
    const mine = { ...state().current!, id: "t2", addedByUserId: "u2" };
    const write = applyMusicWrite(ROOM, state({ rev: 2, actorId: "p2", queue: [mine] }), MEMBER);
    expect(write.kind).toBe("accepted");
  });

  it("treats openControls as a manager promotion for a speaker", () => {
    applyMusicWrite(ROOM, state({ rev: 1, openControls: true }), MANAGER);
    const skip = applyMusicWrite(
      ROOM,
      state({ rev: 2, current: null, actorId: "p2", openControls: true }),
      MEMBER,
    );
    expect(skip.kind).toBe("accepted");
  });

  it("never coalesces a skip vote", () => {
    applyMusicWrite(ROOM, state({ rev: 1 }), MANAGER);
    for (let rev = 2; rev < 40; rev++) {
      applyMusicWrite(ROOM, state({ rev, positionMs: rev }), MANAGER);
    }
    const vote = applyMusicWrite(
      ROOM,
      state({ rev: 40, actorId: "p2", skipVotes: ["u2"] }),
      MEMBER,
    );
    expect(vote.kind).toBe("accepted");
    expect(getMusicState(ROOM)?.skipVotes).toEqual(["u2"]);
  });

  it("fills omitted fields from the held state so an old writer cannot wipe them", () => {
    const held = state({
      rev: 1,
      openControls: true,
      repeat: "all",
      skipVotes: ["u3"],
      history: [state().current!],
    });
    applyMusicWrite(ROOM, held, MANAGER);
    const write = applyMusicWrite(
      ROOM,
      {
        current: held.current,
        queue: [],
        status: "playing",
        positionMs: 4_000,
        atMs: 0,
        rev: 2,
        actorId: "p1",
      },
      MANAGER,
    );
    expect(write.kind).toBe("accepted");
    expect(getMusicState(ROOM)).toMatchObject({
      positionMs: 4_000,
      openControls: true,
      repeat: "all",
      skipVotes: ["u3"],
      history: [state().current!],
    });
  });

  it("passes roomSize through so a vote can advance at the threshold", () => {
    const held = state({ rev: 1, skipVotes: ["u3"] });
    applyMusicWrite(ROOM, held, MANAGER);
    const next = { ...state({ ...musicAdvance(held), rev: 2 }), actorId: "p2" };
    // u3 holds the other vote and is still seated; the server counts only
    // the votes of people who are.
    const voters = { ...MEMBER, seatedUserIds: ["u1", "u2", "u3"] };
    const refused = applyMusicWrite(ROOM, next, { ...voters, roomSize: 5 });
    expect(refused.kind).toBe("refused");
    const allowed = applyMusicWrite(ROOM, next, { ...voters, roomSize: 4 });
    expect(allowed.kind).toBe("accepted");
  });
});

/*
 * The scenario the protocol agent reproduced over real sockets: six seats,
 * threshold three. One person votes and leaves, a second votes, a third
 * sends the advance. Two live voters must not clear a threshold sized for
 * the room they are in.
 */
describe("the actor a write claims to be", () => {
  beforeEach(() => resetMusicForTests());

  /*
   * `actorId` is the writer's own peer id, chosen by the writer, and it is
   * the tie-break when two writes share a `rev`: `musicWriteIsStale`
   * prefers the higher string, and so does the row's own WHERE clause. A
   * client that sets it to a run of \uFFFF therefore wins every race it
   * enters, including against a manager acting in the same instant. It
   * cannot do anything it was not already allowed to do, but it can
   * always be the one who does it.
   *
   * The socket's peer id is not a guess on this side, so the claim is
   * simply checked against it.
   */
  it("refuses a write that signs itself as somebody else", () => {
    applyMusicWrite(ROOM, state(), { ...MANAGER, peerId: "p1" });
    const held = getMusicState(ROOM) as MusicState;
    const write = applyMusicWrite(
      ROOM,
      { ...held, positionMs: 1_000, rev: held.rev + 1, actorId: "\uFFFF\uFFFF" },
      { ...MEMBER, peerId: "p2" },
    );
    expect(write.kind).toBe("refused");
    expect((getMusicState(ROOM) as MusicState).rev).toBe(held.rev);
  });

  it("takes the write when the claim matches the socket", () => {
    applyMusicWrite(ROOM, state(), { ...MANAGER, peerId: "p1" });
    const held = getMusicState(ROOM) as MusicState;
    const write = applyMusicWrite(
      ROOM,
      { ...held, positionMs: 1_000, rev: held.rev + 1, actorId: "p2" },
      { ...MEMBER, peerId: "p2" },
    );
    expect(write.kind).toBe("accepted");
  });

});

describe("a skip vote from somebody who left", () => {
  beforeEach(() => resetMusicForTests());

  const playing = state({
    current: {
      id: "t1",
      provider: "youtube",
      videoId: "dQw4w9WgXcQ",
      title: "Track",
      sourceUrl: null,
      thumbnailUrl: null,
      durationMs: 200_000,
      addedByUserId: "u1",
      addedByName: "Ana",
    },
    queue: [
      {
        id: "t2",
        provider: "youtube",
        videoId: "aaaaaaaaaaa",
        title: "Next",
        sourceUrl: null,
        thumbnailUrl: null,
        durationMs: 200_000,
        addedByUserId: "u1",
        addedByName: "Ana",
      },
    ],
    positionMs: 1_000,
  });

  it("does not count towards the threshold", () => {
    applyMusicWrite(ROOM, { ...playing, skipVotes: ["gone", "u3"] }, MANAGER);
    const held = getMusicState(ROOM) as MusicState;
    const advance = { ...musicAdvance(held), rev: held.rev + 1, actorId: "p4", atMs: 0 };
    const refused = applyMusicWrite(ROOM, advance, {
      peerId: "p4",
      userId: "u4",
      canManage: false,
      canAdd: true,
      roomSize: 5,
      seatedUserIds: ["u1", "u2", "u3", "u4", "u5"],
    });
    expect(refused.kind).toBe("refused");
    expect(getMusicState(ROOM)?.current?.id).toBe("t1");
  });

  it("still advances once enough seated people have voted", () => {
    applyMusicWrite(ROOM, { ...playing, skipVotes: ["u2", "u3"] }, MANAGER);
    const held = getMusicState(ROOM) as MusicState;
    const advance = { ...musicAdvance(held), rev: held.rev + 1, actorId: "p4", atMs: 0 };
    const accepted = applyMusicWrite(ROOM, advance, {
      peerId: "p4",
      userId: "u4",
      canManage: false,
      canAdd: true,
      roomSize: 5,
      seatedUserIds: ["u1", "u2", "u3", "u4", "u5"],
    });
    expect(accepted.kind).toBe("accepted");
    expect(getMusicState(ROOM)?.current?.id).toBe("t2");
  });
});

/*
 * The room's clock belongs to the server. A sample from somebody who is not
 * running the music may not move it forward past the tolerance, because the
 * end-of-track gate reads it and every client seeks to it.
 */
describe("the server's own clock for the room", () => {
  beforeEach(() => resetMusicForTests());

  const playing = (durationMs: number | null = 200_000) =>
    state({
      current: {
        id: "t1",
        provider: "youtube",
        videoId: "dQw4w9WgXcQ",
        title: "Track",
        sourceUrl: null,
        thumbnailUrl: null,
        durationMs,
        addedByUserId: "u1",
        addedByName: "Ana",
      },
      queue: [],
      positionMs: 0,
    });

  const LISTENER = {
    userId: "u9",
    canManage: false,
    canAdd: false,
    roomSize: 3,
    peerId: "p9",
    seatedUserIds: ["u1", "u9"],
  };

  it("starts at zero when a track starts, and runs while it plays", () => {
    // A frozen clock: the write stamps the start with Date.now() and the
    // assertion reads it again, so on a busy runner a real millisecond could
    // tick in between and the position read 1 instead of 0.
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_000_000);
      applyMusicWrite(ROOM, playing(), MANAGER);
      const now = Date.now();
      expect(musicExpectedPositionMs(ROOM, now)).toBe(0);
      expect(musicExpectedPositionMs(ROOM, now + 5_000)).toBe(5_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clamps a sample from somebody who is not running the music", () => {
    applyMusicWrite(ROOM, playing(), MANAGER);
    const held = getMusicState(ROOM) as MusicState;
    const write = applyMusicWrite(
      ROOM,
      { ...held, positionMs: 3_000_000, rev: held.rev + 1, actorId: "p9" },
      LISTENER,
    );
    expect(write.kind).toBe("accepted");
    const after = getMusicState(ROOM) as MusicState;
    expect(after.positionMs).toBeLessThanOrEqual(MUSIC_POSITION_TOLERANCE_MS);
  });

  it("keeps the append that rode on the clamped write", () => {
    applyMusicWrite(ROOM, playing(), MANAGER);
    const held = getMusicState(ROOM) as MusicState;
    const mine = {
      id: "t2",
      provider: "youtube" as const,
      videoId: "aaaaaaaaaaa",
      title: "Mine",
      sourceUrl: null,
      thumbnailUrl: null,
      durationMs: 120_000,
      addedByUserId: "u2",
      addedByName: "Bia",
    };
    const write = applyMusicWrite(
      ROOM,
      {
        ...held,
        queue: [mine],
        positionMs: 3_000_000,
        rev: held.rev + 1,
        actorId: "p2",
      },
      {
        userId: "u2",
        canManage: false,
        canAdd: true,
        roomSize: 3,
        peerId: "p2",
        seatedUserIds: ["u1", "u2"],
      },
    );
    expect(write.kind).toBe("accepted");
    const after = getMusicState(ROOM) as MusicState;
    expect(after.queue.map((track) => track.id)).toEqual(["t2"]);
    expect(after.positionMs).toBeLessThanOrEqual(MUSIC_POSITION_TOLERANCE_MS);
  });

  it("takes a manager's seek as the truth", () => {
    applyMusicWrite(ROOM, playing(), MANAGER);
    const held = getMusicState(ROOM) as MusicState;
    applyMusicWrite(
      ROOM,
      { ...held, positionMs: 150_000, rev: held.rev + 1, actorId: "p1" },
      MANAGER,
    );
    const now = Date.now();
    expect(musicExpectedPositionMs(ROOM, now)).toBeGreaterThanOrEqual(150_000);
    expect(musicExpectedPositionMs(ROOM, now)).toBeLessThan(151_000);
  });

  /*
   * THE CLAMP BOUNDS ONE WRITE. THE ANCHOR IS WHAT IT IS BOUNDED AGAINST.
   *
   * 0.2(a) says the anchor moves for a manager's write and for a structural
   * change of CURRENT or STATUS, and for nothing else. An append is
   * structural in the sense the write limiter means (it must not be
   * coalesced), and moving the clock for it hands a member the creep the
   * clamp exists to stop: each append lands a tolerance ahead, the anchor
   * follows it there, and the next one starts from the new reading. Twenty
   * of them in a millisecond walk a 200 s track to its end, and the
   * end-of-track gate then opens for somebody holding no votes.
   */
  it("does not let a member's own appends walk the room's clock", () => {
    applyMusicWrite(ROOM, playing(), MANAGER);
    const now = Date.now();
    for (let i = 0; i < 20; i += 1) {
      const held = getMusicState(ROOM) as MusicState;
      const expected = musicExpectedPositionMs(ROOM, now) ?? 0;
      const write = applyMusicWrite(
        ROOM,
        {
          ...held,
          // One track on, one off: structural every time, and always the
          // member's own, so the rights check never refuses it.
          queue: i % 2 === 0
            ? [
                {
                  id: `q${i}`,
                  provider: "youtube" as const,
                  videoId: "aaaaaaaaaaa",
                  title: "Mine",
                  sourceUrl: null,
                  thumbnailUrl: null,
                  durationMs: 120_000,
                  addedByUserId: "u2",
                  addedByName: "Bia",
                },
              ]
            : [],
          positionMs: expected + MUSIC_POSITION_TOLERANCE_MS - 1,
          rev: held.rev + 1,
          actorId: "p2",
        },
        MEMBER,
      );
      expect(write.kind).toBe("accepted");
    }
    // The track has been on for a millisecond, whatever the samples said.
    expect(musicExpectedPositionMs(ROOM, now)).toBeLessThan(
      MUSIC_POSITION_TOLERANCE_MS,
    );
  });

  it("keeps the end-of-track gate shut while the track is still playing", () => {
    applyMusicWrite(ROOM, playing(), MANAGER);
    const now = Date.now();
    for (let i = 0; i < 40; i += 1) {
      const held = getMusicState(ROOM) as MusicState;
      const expected = musicExpectedPositionMs(ROOM, now) ?? 0;
      applyMusicWrite(
        ROOM,
        {
          ...held,
          queue: i % 2 === 0
            ? [
                {
                  id: `q${i}`,
                  provider: "youtube" as const,
                  videoId: "aaaaaaaaaaa",
                  title: "Mine",
                  sourceUrl: null,
                  thumbnailUrl: null,
                  durationMs: 120_000,
                  addedByUserId: "u2",
                  addedByName: "Bia",
                },
              ]
            : [],
          positionMs: expected + MUSIC_POSITION_TOLERANCE_MS - 1,
          rev: held.rev + 1,
          actorId: "p2",
        },
        MEMBER,
      );
    }
    const held = getMusicState(ROOM) as MusicState;
    const advanced = musicAdvance(held);
    const write = applyMusicWrite(
      ROOM,
      { ...advanced, atMs: 0, rev: held.rev + 1, actorId: "p2" },
      MEMBER,
    );
    expect(write.kind).toBe("refused");
  });

  /*
   * The same rule on the receiving side. A member's append accepted on the
   * other instance arrives here as an absolute state; if this machine
   * moved its clock to the sample that rode on it, the creep would simply
   * cross the bus.
   */
  it("does not move the clock for an append adopted from another instance", () => {
    applyMusicWrite(ROOM, playing(), MANAGER);
    const now = Date.now();
    const held = getMusicState(ROOM) as MusicState;
    adoptMusicState(ROOM, {
      ...held,
      queue: [
        {
          id: "t2",
          provider: "youtube",
          videoId: "aaaaaaaaaaa",
          title: "Mine",
          sourceUrl: null,
          thumbnailUrl: null,
          durationMs: 120_000,
          addedByUserId: "u2",
          addedByName: "Bia",
        },
      ],
      positionMs: 190_000,
      rev: held.rev + 1,
      actorId: "p2",
    });
    expect(musicExpectedPositionMs(ROOM, now)).toBeLessThan(
      MUSIC_POSITION_TOLERANCE_MS,
    );
  });

  it("still starts the clock over for a new track from another instance", () => {
    applyMusicWrite(ROOM, playing(), MANAGER);
    const held = getMusicState(ROOM) as MusicState;
    applyMusicWrite(
      ROOM,
      { ...held, positionMs: 150_000, rev: held.rev + 1, actorId: "p1" },
      MANAGER,
    );
    const seeked = getMusicState(ROOM) as MusicState;
    adoptMusicState(ROOM, {
      ...seeked,
      current: {
        id: "t9",
        provider: "youtube",
        videoId: "bbbbbbbbbbb",
        title: "Next",
        sourceUrl: null,
        thumbnailUrl: null,
        durationMs: 200_000,
        addedByUserId: "u2",
        addedByName: "Bia",
      },
      positionMs: 0,
      rev: seeked.rev + 1,
      actorId: "p2",
    });
    expect(musicExpectedPositionMs(ROOM, Date.now())).toBeLessThan(1_000);
  });

  /*
   * THE CLOCK COMES WITH THE QUEUE, AND ONLY WITH IT.
   *
   * A row or a frame this instance refuses carries the clock that belongs
   * to the queue it refused. Adopting that clock beside a queue we kept
   * rolls the room back by whatever the refused write was worth, and every
   * honest sample afterwards is clamped to the older reading and broadcast.
   */
  it("keeps its own clock when it refuses the row's queue", () => {
    applyMusicWrite(ROOM, playing(), MANAGER);
    const held = getMusicState(ROOM) as MusicState;
    applyMusicWrite(
      ROOM,
      { ...held, positionMs: 150_000, rev: held.rev + 1, actorId: "p1" },
      MANAGER,
    );
    const now = Date.now();
    const adopted = adoptMusicWithAnchor(
      ROOM,
      // Two revs behind: the row this instance has already moved past.
      { ...held, positionMs: 0, rev: 1, actorId: "p0" },
      { positionMs: 0, at: now },
    );
    expect(adopted).toBe(false);
    expect(musicExpectedPositionMs(ROOM, now)).toBeGreaterThanOrEqual(150_000);
  });

  it("takes the clock when it takes the queue", () => {
    applyMusicWrite(ROOM, playing(), MANAGER);
    const held = getMusicState(ROOM) as MusicState;
    const now = Date.now();
    const adopted = adoptMusicWithAnchor(
      ROOM,
      { ...held, positionMs: 150_000, rev: held.rev + 1, actorId: "p9" },
      { positionMs: 150_000, at: now },
    );
    expect(adopted).toBe(true);
    expect(musicExpectedPositionMs(ROOM, now)).toBe(150_000);
  });

  /*
   * A FRAME FROM AN OLDER INSTANCE CARRIES NO ANCHOR AT ALL.
   *
   * `undefined` is not `null` here. Null is a row that has no clock, and
   * standing down is right. Undefined is a machine that predates the field
   * and says nothing about the clock, so clearing this instance's would
   * hand the room to the first sample that arrived after it.
   */
  it("leaves the clock alone for a frame that carries none", () => {
    applyMusicWrite(ROOM, playing(), MANAGER);
    const held = getMusicState(ROOM) as MusicState;
    applyMusicWrite(
      ROOM,
      { ...held, positionMs: 150_000, rev: held.rev + 1, actorId: "p1" },
      MANAGER,
    );
    const seeked = getMusicState(ROOM) as MusicState;
    const now = Date.now();
    adoptMusicWithAnchor(
      ROOM,
      {
        ...seeked,
        queue: [],
        positionMs: 151_000,
        rev: seeked.rev + 1,
        actorId: "p2",
      },
      undefined,
    );
    expect(musicExpectedPositionMs(ROOM, now)).toBeGreaterThanOrEqual(150_000);
  });

  it("stands the clock down for a row that has none", () => {
    applyMusicWrite(ROOM, playing(), MANAGER);
    const held = getMusicState(ROOM) as MusicState;
    adoptMusicWithAnchor(
      ROOM,
      { ...held, positionMs: 151_000, rev: held.rev + 1, actorId: "p2" },
      null,
    );
    expect(musicExpectedPositionMs(ROOM, Date.now())).toBeNull();
  });

  /*
   * A ROOM CAN BE REWOUND AS EASILY AS IT CAN BE PUSHED FORWARD.
   *
   * The clamp bounded a sample that ran AHEAD, because the bypass it was
   * written for needed the position near the end. Backward was left alone
   * on the reasoning that a buffering player lags and cannot reach the
   * gate. True of the gate, and beside the point for everyone else: every
   * client seeks to within 2.5 s of the room's clock, so a listen-only
   * seat writing zero at the ninety-minute mark drags the whole room back
   * to the start. The sample is still the actor's, so nobody can tell it
   * from a seek.
   */
  it("does not let a seat drag the room backwards", () => {
    applyMusicWrite(ROOM, playing(), MANAGER);
    const held = getMusicState(ROOM) as MusicState;
    applyMusicWrite(
      ROOM,
      { ...held, positionMs: 150_000, rev: held.rev + 1, actorId: "p1" },
      MANAGER,
    );
    const seeked = getMusicState(ROOM) as MusicState;
    const write = applyMusicWrite(
      ROOM,
      { ...seeked, positionMs: 0, rev: seeked.rev + 1, actorId: "p9" },
      LISTENER,
    );
    expect(write.kind).toBe("accepted");
    // Clamped to the room's own clock, not to the zero they asked for.
    expect(
      (getMusicState(ROOM) as MusicState).positionMs,
    ).toBeGreaterThanOrEqual(150_000);
  });

  it("accepts a sample that is behind, because a slow player never runs ahead", () => {
    applyMusicWrite(ROOM, playing(), MANAGER);
    const held = getMusicState(ROOM) as MusicState;
    applyMusicWrite(
      ROOM,
      { ...held, positionMs: 100_000, rev: held.rev + 1, actorId: "p1" },
      MANAGER,
    );
    const seeked = getMusicState(ROOM) as MusicState;
    // Inside the tolerance: a buffering player really is a little behind,
    // and that is kept as it is.
    applyMusicWrite(
      ROOM,
      { ...seeked, positionMs: 94_000, rev: seeked.rev + 1, actorId: "p9" },
      LISTENER,
    );
    expect((getMusicState(ROOM) as MusicState).positionMs).toBe(94_000);
  });

  /*
   * THE CLAMP IS FOR SAMPLES, AND AN ADVANCE IS NOT ONE.
   *
   * `musicAdvance` writes `positionMs: 0` because the next song starts at
   * zero. The clamp used to rewrite that to the finished track's reading
   * whenever the anchor was more than a tolerance in, and `matchesAdvance`
   * requires the zero, so a member could never move a room past its first
   * song: the end-of-track advance, the add that lands after ENDED and the
   * skip vote that carried were all refused, silently, with a `forced`
   * frame. Every test above wrote within milliseconds of setting the
   * anchor, which is why none of them saw it. These run the clock forward
   * first. The gate itself is unchanged: the first case still refuses.
   */
  describe("a member's advance once the room's own clock says the track is over", () => {
    const MEMBER_ALONE = {
      userId: "u2",
      canManage: false,
      canAdd: true,
      roomSize: 1,
      peerId: "p2",
      seatedUserIds: ["u2"],
    };
    const own = (durationMs: number | null) =>
      state({
        current: {
          id: "t1",
          provider: "youtube",
          videoId: "dQw4w9WgXcQ",
          title: "Track",
          sourceUrl: null,
          thumbnailUrl: null,
          durationMs,
          addedByUserId: "u2",
          addedByName: "Bia",
        },
        queue: [],
        positionMs: 0,
        actorId: "p2",
      });

    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(1_000_000);
    });
    afterEach(() => vi.useRealTimers());

    it("is still refused while the track is playing", () => {
      // Somebody who neither added the song nor is alone: a second person
      // in the room, one vote of the two a room of two needs. (The adder,
      // or a lone seat, skips with no vote: see the block at the end.)
      const OTHER = { ...MEMBER_ALONE, userId: "u3", peerId: "p3", roomSize: 2, seatedUserIds: ["u2", "u3"] };
      applyMusicWrite(ROOM, own(200_000), MEMBER_ALONE);
      vi.setSystemTime(1_000_000 + 60_000);
      const held = getMusicState(ROOM) as MusicState;
      const write = applyMusicWrite(
        ROOM,
        { ...musicAdvance(held), atMs: 0, rev: held.rev + 1, actorId: "p3" },
        OTHER,
      );
      expect(write.kind).toBe("refused");
    });

    it("takes the end-of-track advance, positionMs zero and all", () => {
      applyMusicWrite(ROOM, own(200_000), MEMBER_ALONE);
      vi.setSystemTime(1_000_000 + 199_000);
      const held = getMusicState(ROOM) as MusicState;
      const write = applyMusicWrite(
        ROOM,
        { ...musicAdvance(held), atMs: 0, rev: held.rev + 1, actorId: "p2" },
        MEMBER_ALONE,
      );
      expect(write.kind).toBe("accepted");
      expect((getMusicState(ROOM) as MusicState).current).toBeNull();
      // The clock started over with the new state, not at the old reading.
      expect(musicExpectedPositionMs(ROOM)).toBe(0);
    });

    it("still refuses an add that replaces a track the room has not advanced past", () => {
      applyMusicWrite(ROOM, own(200_000), MEMBER_ALONE);
      vi.setSystemTime(1_000_000 + 199_000);
      const held = getMusicState(ROOM) as MusicState;
      const advanced = musicAdvance(held);
      const write = applyMusicWrite(
        ROOM,
        {
          ...advanced,
          current: {
            id: "t2",
            provider: "youtube",
            videoId: "aaaaaaaaaaa",
            title: "Next",
            sourceUrl: null,
            thumbnailUrl: null,
            durationMs: 180_000,
            addedByUserId: "u2",
            addedByName: "Bia",
          },
          queue: [],
          status: "playing",
          positionMs: 0,
          atMs: 0,
          rev: held.rev + 1,
          actorId: "p2",
        },
        MEMBER_ALONE,
      );
      // Not an advance shape the gate knows: the new song is not what
      // `musicAdvance` would put on. The client only writes this after a
      // refused advance left the finished track in place, and the fix
      // above is what stops that refusal for a track that ran out.
      expect(write.kind).toBe("refused");
    });

    it("takes the skip vote that carried, a minute in", () => {
      const M2 = { ...MEMBER_ALONE, roomSize: 2, seatedUserIds: ["u2", "u3"] };
      const M3 = { ...M2, userId: "u3", peerId: "p3" };
      applyMusicWrite(ROOM, own(200_000), M2);
      vi.setSystemTime(1_000_000 + 60_000);
      let held = getMusicState(ROOM) as MusicState;
      expect(
        applyMusicWrite(
          ROOM,
          { ...held, positionMs: 60_000, skipVotes: ["u2"], rev: held.rev + 1, actorId: "p2" },
          M2,
        ).kind,
      ).toBe("accepted");
      held = getMusicState(ROOM) as MusicState;
      const write = applyMusicWrite(
        ROOM,
        { ...musicAdvance(held), atMs: 0, rev: held.rev + 1, actorId: "p3" },
        M3,
      );
      expect(write.kind).toBe("accepted");
    });
  });
});

/*
 * A skip with no vote: alone in the room, or the song is yours. The rule is
 * in `@pqp/shared` and unit-tested there; this is the door the sockets use,
 * with the writer's rights as the server builds them, mid-track so the
 * end-of-track gate is not what lets it through.
 */
describe("a member's skip with no vote", () => {
  const BIA = {
    userId: "u2",
    canManage: false,
    canAdd: true,
    peerId: "p2",
  };
  const song = (id: string, addedByUserId: string, extra = {}) => ({
    id,
    provider: "youtube" as const,
    videoId: "dQw4w9WgXcQ",
    title: id,
    sourceUrl: null,
    thumbnailUrl: null,
    durationMs: 200_000,
    addedByUserId,
    addedByName: addedByUserId,
    ...extra,
  });
  const playing = (current: ReturnType<typeof song>) =>
    state({ current, queue: [song("next", "u1")], rev: 1, actorId: "p1" });

  beforeEach(() => {
    resetMusicForTests();
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
  });
  afterEach(() => vi.useRealTimers());

  const skip = (rights: typeof BIA & { roomSize: number; seatedUserIds: string[] }) => {
    const held = getMusicState(ROOM) as MusicState;
    vi.setSystemTime(1_000_000 + 30_000);
    return applyMusicWrite(
      ROOM,
      { ...musicAdvance(held), atMs: 0, rev: held.rev + 1, actorId: "p2" },
      rights,
    );
  };

  it("takes a lone member's skip of a song somebody who left had queued", () => {
    applyMusicWrite(ROOM, playing(song("a", "u1")), MANAGER);
    const write = skip({ ...BIA, roomSize: 1, seatedUserIds: ["u2"] });
    expect(write.kind).toBe("accepted");
    expect(getMusicState(ROOM)?.current?.id).toBe("next");
  });

  it("takes the adder's skip in a room of five", () => {
    applyMusicWrite(ROOM, playing(song("a", "u2")), MANAGER);
    const write = skip({ ...BIA, roomSize: 5, seatedUserIds: ["u1", "u2", "u3", "u4", "u5"] });
    expect(write.kind).toBe("accepted");
  });

  it("refuses somebody else's skip of that same song", () => {
    applyMusicWrite(ROOM, playing(song("a", "u1")), MANAGER);
    const write = skip({ ...BIA, roomSize: 5, seatedUserIds: ["u1", "u2", "u3", "u4", "u5"] });
    expect(write.kind).toBe("refused");
    expect(getMusicState(ROOM)?.current?.id).toBe("a");
  });

  it("refuses the adder of an autoplayed pick", () => {
    applyMusicWrite(ROOM, playing(song("a", "u2", { autoplayed: true })), MANAGER);
    const write = skip({ ...BIA, roomSize: 3, seatedUserIds: ["u1", "u2", "u3"] });
    expect(write.kind).toBe("refused");
  });

  it("does not take a lone seat's word for it: the roster decides, not a roomSize of one", () => {
    applyMusicWrite(ROOM, playing(song("a", "u1")), MANAGER);
    const write = skip({ ...BIA, roomSize: 1, seatedUserIds: ["u1", "u2", "u3"] });
    expect(write.kind).toBe("refused");
  });
});
