import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Permission } from "@pqp/shared";
import type { LiveSeat } from "./user-stats.js";

/**
 * The first-night test against a real database: who is in it, that the split
 * is even and stable, that off means off, and that the room is made once.
 * docs/FIRST_NIGHT_TEST.md.
 */

const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

if (DATABASE_URL) {
  process.env.DATABASE_URL = DATABASE_URL;
}
process.env.COMMUNITIES_ENABLED = "true";

const seats = vi.hoisted(() => ({ now: [] as LiveSeat[] }));
vi.mock("./user-stats.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./user-stats.js")>()),
  readLiveSeats: async () => ({ source: "registry" as const, seats: seats.now }),
}));

const { getPool, initDb, closePool } = await import("../db.js");
const { upsertUser } = await import("./users.js");
const { createServer } = await import("./servers.js");
const { createInvite, redeemInvite } = await import("./invites.js");
const { placeInDefaultCommunity } = await import("./default-community.js");
const { firstNightArm, firstNightState, liveCallFor, startFirstNight } = await import(
  "./first-night.js"
);

const ROOM = { roomName: "Sala de Bia", locale: "pt-BR" as const };

describe("firstNightArm", () => {
  it("gives an account the same half every time, and splits a crowd in two", () => {
    const ids = Array.from({ length: 4000 }, () => crypto.randomUUID());
    const test = ids.filter((id) => firstNightArm(id) === "test");
    // Four standard deviations of a fair coin over 4,000 throws.
    expect(Math.abs(test.length - 2000)).toBeLessThan(127);
    expect(ids.filter((id) => firstNightArm(id) === "test")).toEqual(test);
  });
});

describeDb("the first-night test", () => {
  let n = 0;

  beforeAll(async () => {
    await initDb();
  });

  beforeEach(async () => {
    await getPool().query(`TRUNCATE users RESTART IDENTITY CASCADE`);
    await getPool().query(`TRUNCATE servers RESTART IDENTITY CASCADE`);
    process.env.FIRST_NIGHT_TEST = "true";
    delete process.env.DEFAULT_COMMUNITY_SLUG;
    seats.now = [];
  });

  afterAll(async () => {
    delete process.env.FIRST_NIGHT_TEST;
    delete process.env.DEFAULT_COMMUNITY_SLUG;
    await closePool();
  });

  async function person(arm?: "test" | "control"): Promise<string> {
    // Ids are the database's, so draw until the wanted half comes up.
    for (;;) {
      n += 1;
      const user = await upsertUser({
        clerkId: `clerk-fn-${n}`,
        displayName: "Bia",
        avatarUrl: null,
      });
      if (!arm || firstNightArm(user.id) === arm) {
        return user.id;
      }
    }
  }

  async function qg(): Promise<{ serverId: string; lobby: string }> {
    const owner = await person();
    const { server, channels } = await createServer("QG", owner);
    await getPool().query(
      `UPDATE servers SET is_community = TRUE, community_slug = 'qg-do-pqp' WHERE id = $1`,
      [server.id],
    );
    process.env.DEFAULT_COMMUNITY_SLUG = "qg-do-pqp";
    return {
      serverId: server.id,
      lobby: channels.find((channel) => channel.type === "voice")!.id,
    };
  }

  function sit(channelId: string, ...userIds: string[]) {
    seats.now = [
      ...seats.now,
      ...userIds.map((userId) => ({
        userId,
        voiceChannelId: channelId,
        sharingScreen: false,
        micOpen: true,
      })),
    ];
  }

  const rows = async () =>
    (
      await getPool().query<{ user_id: string; arm: string; room_id: string | null }>(
        `SELECT user_id, arm, room_id FROM first_night_test`,
      )
    ).rows;
  const owned = async (userId: string) =>
    (await getPool().query(`SELECT 1 FROM servers WHERE owner_id = $1`, [userId])).rowCount;

  it("off, enrols nobody, makes nothing and says so to everybody", async () => {
    delete process.env.FIRST_NIGHT_TEST;
    const user = await person("test");
    expect(await startFirstNight(user, ROOM)).toEqual({ active: false });
    expect(await firstNightState(user)).toEqual({ active: false });
    expect(await rows()).toEqual([]);
    expect(await owned(user)).toBe(0);
  });

  it("turned off in the middle, the test half is back on today's flow", async () => {
    const user = await person("test");
    expect((await startFirstNight(user, ROOM)).active).toBe(true);
    delete process.env.FIRST_NIGHT_TEST;
    expect(await firstNightState(user)).toEqual({ active: false });
    expect(await rows()).toHaveLength(1);
  });

  it("makes the test half's room, with its call and one link that never expires", async () => {
    const user = await person("test");
    const state = await startFirstNight(user, ROOM);
    if (!state.active) {
      throw new Error("not active");
    }
    expect(state.room.name).toBe("Sala de Bia");
    expect(state.liveCall).toBeNull();
    const invite = await getPool().query(
      `SELECT server_id, expires_at, max_uses FROM server_invites WHERE code = $1`,
      [state.room.inviteCode],
    );
    expect(invite.rows).toEqual([
      { server_id: state.room.serverId, expires_at: null, max_uses: null },
    ]);
    const call = await getPool().query(`SELECT type FROM channels WHERE id = $1`, [
      state.room.voiceChannelId,
    ]);
    expect(call.rows[0].type).toBe("voice");
    expect(await rows()).toEqual([
      { user_id: user, arm: "test", room_id: state.room.serverId },
    ]);
  });

  it("records the control half and changes nothing for it", async () => {
    const user = await person("control");
    expect(await startFirstNight(user, ROOM)).toEqual({ active: false });
    expect(await firstNightState(user)).toEqual({ active: false });
    expect(await rows()).toEqual([{ user_id: user, arm: "control", room_id: null }]);
    expect(await owned(user)).toBe(0);
  });

  it("the read enrols nobody, and after a reload finds the same room and link", async () => {
    const user = await person("test");
    expect(await firstNightState(user)).toEqual({ active: false });
    expect(await rows()).toEqual([]);
    const first = await startFirstNight(user, ROOM);
    expect(await firstNightState(user)).toEqual(first);
  });

  it("makes one room however often and however fast it is asked", async () => {
    const user = await person("test");
    const answers = await Promise.all(
      Array.from({ length: 6 }, (_, i) => startFirstNight(user, { roomName: `Sala ${i}` })),
    );
    expect(new Set(answers.map((a) => (a.active ? a.room.serverId : null))).size).toBe(1);
    expect(await owned(user)).toBe(1);
  });

  it("never makes a second room once the first was deleted", async () => {
    const user = await person("test");
    const state = await startFirstNight(user, ROOM);
    await getPool().query(`DELETE FROM servers WHERE id = $1`, [
      state.active && state.room.serverId,
    ]);
    await getPool().query(`DELETE FROM server_create_idempotency_keys`);
    expect(await startFirstNight(user, ROOM)).toEqual({ active: false });
    expect(await owned(user)).toBe(0);
  });

  describe("who is not in it", () => {
    async function refused(user: string) {
      expect(await startFirstNight(user, ROOM)).toEqual({ active: false });
      expect((await rows()).filter((row) => row.user_id === user)).toEqual([]);
    }

    it("somebody invited", async () => {
      const host = await person();
      const { server } = await createServer("Turma", host);
      const invite = await createInvite(server.id, host);
      const user = await person("test");
      await redeemInvite(invite.code, user);
      await refused(user);
    });

    it("somebody invited after the default placement put them in the QG", async () => {
      await qg();
      const host = await person();
      const { server } = await createServer("Turma", host);
      const invite = await createInvite(server.id, host);
      const user = await person("test");
      await placeInDefaultCommunity(user);
      await redeemInvite(invite.code, user);
      await refused(user);
    });

    it("somebody with a server of their own", async () => {
      const user = await person("test");
      await createServer("Minha", user);
      await refused(user);
    });

    it("somebody who finished the first run", async () => {
      const user = await person("test");
      await getPool().query(
        `INSERT INTO user_preferences (user_id, settings) VALUES ($1, '{"onboardedAt":"2026-12-01T00:00:00Z"}')
         ON CONFLICT (user_id) DO UPDATE SET settings = EXCLUDED.settings`,
        [user],
      );
      await refused(user);
    });

    it("an account older than a day, and a character", async () => {
      const old = await person("test");
      await getPool().query(
        `UPDATE users SET created_at = now() - interval '25 hours' WHERE id = $1`,
        [old],
      );
      await refused(old);
      const cast = await person("test");
      await getPool().query(`UPDATE users SET is_character = TRUE WHERE id = $1`, [cast]);
      await refused(cast);
    });
  });

  it("somebody alone, placed in the QG, is in it", async () => {
    await qg();
    const user = await person("test");
    await placeInDefaultCommunity(user);
    expect((await startFirstNight(user, ROOM)).active).toBe(true);
  });

  describe("the live call", () => {
    async function placed() {
      const home = await qg();
      const user = await person("test");
      await placeInDefaultCommunity(user);
      return { ...home, user };
    }

    it("needs two real people who are not the reader", async () => {
      const { lobby, user } = await placed();
      expect(await liveCallFor(user)).toBeNull();
      const [ana, bot] = [await person(), await person()];
      await getPool().query(`UPDATE users SET is_bot = TRUE WHERE id = $1`, [bot]);
      // One person in two tabs, a bot, and the reader's own seat: still one.
      sit(lobby, ana, ana, bot, user);
      expect(await liveCallFor(user)).toBeNull();
      sit(lobby, await person());
      expect(await liveCallFor(user)).toMatchObject({
        channelId: lobby,
        channelName: "Lobby",
        serverName: "QG",
        people: 2,
      });
    });

    it("is not offered to somebody who is not in the community", async () => {
      const { lobby } = await placed();
      sit(lobby, await person(), await person());
      expect(await liveCallFor(await person())).toBeNull();
    });

    it("ignores a full call in another server", async () => {
      const { user } = await placed();
      const { channels } = await createServer("Outra", await person());
      sit(channels.find((c) => c.type === "voice")!.id, await person(), await person());
      expect(await liveCallFor(user)).toBeNull();
    });

    it("skips a room @everyone cannot enter, even one the reader could", async () => {
      const { serverId, lobby, user } = await placed();
      sit(lobby, await person(), await person(), await person());
      const everyone = await getPool().query<{ id: string }>(
        `SELECT id FROM roles WHERE server_id = $1 AND is_everyone`,
        [serverId],
      );
      await getPool().query(
        `INSERT INTO channel_overwrites (channel_id, target_type, target_id, allow, deny)
         VALUES ($1, 'role', $2, 0, $3), ($1, 'member', $4, $3, 0)`,
        [lobby, everyone.rows[0]!.id, Permission.CONNECT.toString(), user],
      );
      expect(await liveCallFor(user)).toBeNull();
      const second = await getPool().query<{ id: string }>(
        `INSERT INTO channels (server_id, name, type, position) VALUES ($1, 'Sofá', 'voice', 9) RETURNING id`,
        [serverId],
      );
      sit(second.rows[0]!.id, await person(), await person());
      expect(await liveCallFor(user)).toMatchObject({ channelName: "Sofá", people: 2 });
    });
  });
});
