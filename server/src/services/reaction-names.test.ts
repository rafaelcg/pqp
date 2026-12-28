import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The name shown on a reaction: the reactor's nickname in that server, or the
 * account name. The nickname is read with a subquery (see `reactions.ts`), so
 * every way of having no nickname has to fall back the same way.
 */
const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

if (DATABASE_URL) {
  process.env.DATABASE_URL = DATABASE_URL;
}

const { getPool, initDb, closePool } = await import("../db.js");
const { upsertUser } = await import("./users.js");
const { createServer } = await import("./servers.js");
const { listReactionsForMessages } = await import("./reactions.js");

describeDb("reactor names", () => {
  beforeAll(async () => {
    await initDb();
    await getPool().query(`TRUNCATE users RESTART IDENTITY CASCADE`);
  });

  afterAll(async () => {
    await closePool();
  });

  it("names every kind of reactor in a channel, a thread and a conversation", async () => {
    const make = (name: string) =>
      upsertUser({ clerkId: `clerk_${name}`, displayName: name, avatarUrl: null });
    const owner = await make("Owner");
    const nick = await make("Nick");
    const plain = await make("Plain");
    const empty = await make("Empty");
    const left = await make("Left");

    const created = await createServer("Servidor", owner.id);
    const serverId = created.server.id;
    const channelId = created.channels.find((c) => c.type === "text")!.id;
    // A second server where `plain` has a nickname: it must not leak here.
    const other = await createServer("Outro", plain.id);
    await getPool().query(
      `UPDATE server_members SET nickname = 'Elsewhere' WHERE server_id = $1`,
      [other.server.id],
    );
    await getPool().query(
      `INSERT INTO server_members (server_id, user_id, role, nickname)
       VALUES ($1, $2, 'member', 'Apelido'), ($1, $3, 'member', NULL),
              ($1, $4, 'member', ''), ($1, $5, 'member', 'Gone')`,
      [serverId, nick.id, plain.id, empty.id, left.id],
    );

    const one = async (sql: string, values: unknown[]) =>
      (await getPool().query<{ id: string }>(sql, values)).rows[0]!.id;
    const message = (channel: string) =>
      one(
        `INSERT INTO messages (channel_id, author_id, body) VALUES ($1, $2, 'oi') RETURNING id`,
        [channel, owner.id],
      );
    const threadId = await one(
      `INSERT INTO channels (server_id, name, type, position, parent_id)
       VALUES ($1, 'fio', 'thread', 0, $2) RETURNING id`,
      [serverId, channelId],
    );
    const dmId = await one(
      `INSERT INTO channels (server_id, name, type, position, kind)
       VALUES (NULL, 'dm', 'text', 0, 'dm') RETURNING id`,
      [],
    );
    const inChannel = await message(channelId);
    const inThread = await message(threadId);
    const inDm = await message(dmId);

    const reactors = [owner, nick, plain, empty, left];
    let at = 0;
    for (const messageId of [inChannel, inThread, inDm]) {
      for (const user of reactors) {
        await getPool().query(
          `INSERT INTO message_reactions (message_id, user_id, emoji, created_at)
           VALUES ($1, $2, ':festa:', NOW() + $3 * interval '1 second')`,
          [messageId, user.id, at++],
        );
      }
    }
    await getPool().query(
      `DELETE FROM server_members WHERE server_id = $1 AND user_id = $2`,
      [serverId, left.id],
    );

    const result = await listReactionsForMessages(
      [inChannel, inThread, inDm],
      nick.id,
    );
    const names = (id: string) => result.get(id)![0]!.users.map((u) => u.displayName);
    const inServer = ["Owner", "Apelido", "Plain", "Empty", "Left"];
    expect(names(inChannel)).toEqual(inServer);
    expect(names(inThread)).toEqual(inServer);
    // A conversation has no server, so nobody has a nickname there.
    expect(names(inDm)).toEqual(["Owner", "Nick", "Plain", "Empty", "Left"]);
    expect(result.get(inChannel)![0]).toMatchObject({ emoji: ":festa:", count: 5, me: true });

    // A deleted account takes its reactions with it.
    await getPool().query(`DELETE FROM users WHERE id = $1`, [nick.id]);
    const after = await listReactionsForMessages([inChannel], owner.id);
    expect(after.get(inChannel)![0]!.users.map((u) => u.displayName)).toEqual([
      "Owner",
      "Plain",
      "Empty",
      "Left",
    ]);
  });
});
