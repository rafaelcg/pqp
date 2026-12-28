import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

/**
 * WHO IS SEATED, WITH `VOICE_REGISTRY=postgres`, WHICH IS HOW PRODUCTION RUNS.
 *
 * A skip vote is counted against the people still in the room, and a room
 * can span two machines. This instance's own peer map is not that room, so
 * with the registry on the seats come from `voice_peers` and only fall back
 * to the local map when the read fails. Nothing pinned that, which is the
 * shape of pitfall 12: the flag that changes the code path was not the flag
 * the tests exercised.
 *
 * Skips without a database.
 */
const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

if (DATABASE_URL) {
  process.env.DATABASE_URL = DATABASE_URL;
}

describeDb("the seats a skip vote is counted against", () => {
  let channelId: string;
  const previousMode = process.env.VOICE_REGISTRY;

  beforeAll(async () => {
    const { initDb } = await import("../db.js");
    await initDb();
  }, 60_000);

  beforeEach(async () => {
    const { getPool } = await import("../db.js");
    channelId = randomUUID();
    await getPool().query(
      `INSERT INTO voice_rooms (channel_id, transport) VALUES ($1, 'mesh')
         ON CONFLICT (channel_id) DO NOTHING`,
      [channelId],
    );
  });

  afterAll(async () => {
    const { closePool } = await import("../db.js");
    if (previousMode === undefined) {
      delete process.env.VOICE_REGISTRY;
    } else {
      process.env.VOICE_REGISTRY = previousMode;
    }
    await closePool();
  });

  async function seat(userId: string) {
    const { getPool } = await import("../db.js");
    await getPool().query(
      `INSERT INTO voice_peers
         (peer_id, channel_id, user_id, instance_id, display_name)
       VALUES ($1, $2, $3, $4, $5)`,
      [randomUUID(), channelId, userId, randomUUID(), `User ${userId.slice(0, 4)}`],
    );
  }

  it("reads the cluster's seats, not this instance's empty map", async () => {
    process.env.VOICE_REGISTRY = "postgres";
    const { musicRoomSeats } = await import("./voice.js");
    const ana = randomUUID();
    const bia = randomUUID();
    await seat(ana);
    await seat(bia);

    const seats = await musicRoomSeats(channelId);
    expect(seats.roomSize).toBe(2);
    expect([...seats.seatedUserIds].sort()).toEqual([ana, bia].sort());
  });

  /*
   * "Alone in the room" is the same read: a skip with no vote is allowed
   * when the cluster's roster holds one PERSON, so it must be the cluster's
   * roster that is asked, with the flag production sets.
   */
  async function skipAllowed(userId: string, seatedUserIds: string[], roomSize: number) {
    const { musicAdvance, musicServerWriteAllowed } = await import("@pqp/shared");
    const held = {
      current: {
        id: "a",
        provider: "youtube" as const,
        videoId: "dQw4w9WgXcQ",
        title: "a",
        sourceUrl: null,
        thumbnailUrl: null,
        durationMs: 200_000,
        addedByUserId: "somebody-who-left",
        addedByName: "Gone",
      },
      queue: [],
      status: "playing" as const,
      positionMs: 0,
      atMs: 0,
      rev: 1,
      actorId: "p1",
      openControls: false,
      repeat: "off" as const,
      skipVotes: [],
      history: [],
      autoplay: false,
    };
    return musicServerWriteAllowed(
      held,
      { ...musicAdvance(held), atMs: 0, rev: 2, actorId: "pw" },
      {
        userId,
        canManage: false,
        canAdd: true,
        roomSize,
        seatedUserIds,
        peerId: "pw",
        expectedPositionMs: 30_000,
      },
    );
  }

  it("lets the one person seated in the cluster skip with no vote", async () => {
    process.env.VOICE_REGISTRY = "postgres";
    const { musicRoomSeats } = await import("./voice.js");
    const ana = randomUUID();
    await seat(ana);
    const seats = await musicRoomSeats(channelId);
    expect(await skipAllowed(ana, seats.seatedUserIds, seats.roomSize)).toBe(true);
  });

  it("counts one account on two machines as one person", async () => {
    process.env.VOICE_REGISTRY = "postgres";
    const { musicRoomSeats } = await import("./voice.js");
    const ana = randomUUID();
    await seat(ana);
    await seat(ana);
    const seats = await musicRoomSeats(channelId);
    expect(seats.roomSize).toBe(2);
    expect(await skipAllowed(ana, seats.seatedUserIds, seats.roomSize)).toBe(true);
  });

  it("refuses it once a second person is seated, even on another machine's row", async () => {
    process.env.VOICE_REGISTRY = "postgres";
    const { musicRoomSeats } = await import("./voice.js");
    const ana = randomUUID();
    await seat(ana);
    await seat(randomUUID());
    const seats = await musicRoomSeats(channelId);
    expect(await skipAllowed(ana, seats.seatedUserIds, seats.roomSize)).toBe(false);
  });

  it("answers from this instance alone when the flag is off", async () => {
    process.env.VOICE_REGISTRY = "";
    const { musicRoomSeats } = await import("./voice.js");
    await seat(randomUUID());
    const seats = await musicRoomSeats(channelId);
    // Nobody is connected to THIS process, so the row above is not its room.
    expect(seats.roomSize).toBe(0);
    expect(seats.seatedUserIds).toEqual([]);
  });
});
