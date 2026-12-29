import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Permission } from "@pqp/shared";
import type { WebSocket } from "ws";
import type { DbUser } from "../db.js";

/**
 * `send_fewer_trips`: a send asks its independent reads together and skips the
 * two that can only match a conversation. What this file pins, on a real
 * Postgres and with every case run both ways, is that nobody can tell from the
 * outside: the same refusals for the same reasons, the same stored row, the same
 * frame. The one thing that may differ is how long it waits, which is counted.
 */

const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;
if (DATABASE_URL) {
  process.env.DATABASE_URL = DATABASE_URL;
}

function recordingSocket() {
  const received: Array<Record<string, unknown>> = [];
  const socket = {
    readyState: 1,
    send: (payload: string) => received.push(JSON.parse(payload)),
    on: () => {},
  } as unknown as WebSocket;
  return { socket, received };
}

describeDb.each([
  ["off", "false"],
  ["on", "true"],
])("a send with send_fewer_trips %s", (_name, value) => {
  let chat: typeof import("./chat.js");
  let db: typeof import("../db.js");
  let servers: typeof import("../services/servers.js");
  let users: typeof import("../services/users.js");
  let dms: typeof import("../services/dms.js");
  let blocks: typeof import("../services/blocks.js");
  let owner: DbUser;
  let member: DbUser;
  let outsider: DbUser;
  let serverId: string;
  let channelId: string;
  let everyoneId: string;

  const makeUser = (name: string) =>
    users.upsertUser({
      clerkId: `clerk_trips_${value}_${name}_${Date.now()}_${Math.random()}`,
      displayName: name,
      avatarUrl: null,
    });

  const query = (text: string, values: unknown[] = []) => db.getPool().query(text, values);

  async function send(author: DbUser, channel: string, nonce?: string, body = "oi") {
    const viewer = recordingSocket();
    const result = await chat.postChannelMessage({
      author,
      channelId: channel,
      body,
      nonce,
      senderSocket: viewer.socket,
    });
    return { result, frames: viewer.received.filter((f) => f.type === "message-broadcast") };
  }

  const stored = async (channel: string) =>
    (await query("SELECT count(*)::int AS n FROM messages WHERE channel_id = $1", [channel])).rows[0].n;

  const deny = (channel: string, bits: bigint) =>
    query(
      `INSERT INTO channel_overwrites (channel_id, target_type, target_id, allow, deny)
       VALUES ($1, 'role', $2, 0, $3)
       ON CONFLICT (channel_id, target_type, target_id) DO UPDATE SET deny = EXCLUDED.deny`,
      [channel, everyoneId, bits.toString()],
    );

  beforeAll(async () => {
    process.env.SEND_FEWER_TRIPS = value;
    vi.resetModules();
    db = await import("../db.js");
    chat = await import("./chat.js");
    servers = await import("../services/servers.js");
    users = await import("../services/users.js");
    dms = await import("../services/dms.js");
    blocks = await import("../services/blocks.js");
    await db.initDb();
    [owner, member, outsider] = [await makeUser("Dona"), await makeUser("Bia"), await makeUser("Fora")];
    serverId = (await servers.createServer("Trips", owner.id)).server.id;
    await query(
      "INSERT INTO server_members (server_id, user_id, role, nickname) VALUES ($1, $2, 'member', 'Bibi')",
      [serverId, member.id],
    );
    everyoneId = (
      await query("SELECT id FROM roles WHERE server_id = $1 AND is_everyone", [serverId])
    ).rows[0].id;
  });

  beforeEach(async () => {
    channelId = (
      await query(
        `INSERT INTO channels (server_id, name, type, position, kind)
         VALUES ($1, $2, 'text', 1, 'server') RETURNING id`,
        [serverId, `c-${Math.random().toString(36).slice(2, 10)}`],
      )
    ).rows[0].id;
  });

  afterAll(async () => {
    delete process.env.SEND_FEWER_TRIPS;
    await db.getPool().end();
  });

  it("stores it once and shows the name this server gave the author", async () => {
    const { result, frames } = await send(member, channelId, "n1");
    expect(result.ok).toBe(true);
    expect(frames).toHaveLength(1);
    expect((frames[0].message as { authorName: string }).authorName).toBe("Bibi");
    expect((await send(owner, channelId)).result).toMatchObject({
      ok: true,
      message: { authorName: "Dona" },
    });
    expect(await stored(channelId)).toBe(2);
  });

  it("answers a repeated nonce with the first message, even once sending is denied", async () => {
    const first = await send(member, channelId, "again");
    await deny(channelId, Permission.SEND_MESSAGES);
    const second = await send(member, channelId, "again");
    expect(second.result).toMatchObject({
      ok: true,
      message: { id: first.result.ok && first.result.message.id },
    });
    expect(await stored(channelId)).toBe(1);
  });

  it("refuses somebody who may not see the channel, and says nothing about a nonce", async () => {
    await send(member, channelId, "secret");
    expect((await send(outsider, channelId, "secret")).result).toEqual({
      ok: false,
      reason: "no-access",
    });
    expect((await send(outsider, crypto.randomUUID())).result).toEqual({
      ok: false,
      reason: "no-access",
    });
    expect(await stored(channelId)).toBe(1);
  });

  it("obeys a denied SEND_MESSAGES, on the channel and on its thread", async () => {
    await deny(channelId, Permission.SEND_MESSAGES);
    const thread = (
      await query(
        `INSERT INTO channels (server_id, name, type, position, kind, parent_id)
         VALUES ($1, 't', 'thread', 0, 'server', $2) RETURNING id`,
        [serverId, channelId],
      )
    ).rows[0].id;
    for (const id of [channelId, thread]) {
      expect((await send(member, id)).result).toEqual({ ok: false, reason: "cannot-send" });
      expect((await send(owner, id)).result.ok).toBe(true);
    }
  });

  it("keeps the conversation rules: a hidden 1:1 comes back, a block closes it", async () => {
    const dmId = (await dms.openConversation(owner.id, [member.id])).channelId;
    await query("DELETE FROM channel_members WHERE channel_id = $1 AND user_id = $2", [dmId, member.id]);
    expect((await send(owner, dmId)).result.ok).toBe(true);
    expect(
      (await query("SELECT 1 FROM channel_members WHERE channel_id = $1 AND user_id = $2", [dmId, member.id]))
        .rows,
    ).toHaveLength(1);
    await blocks.blockUser(member.id, owner.id);
    expect((await send(owner, dmId)).result).toEqual({ ok: false, reason: "undeliverable" });
    expect(await stored(dmId)).toBe(1);
  });

  it("a read that fails refuses the send and stores nothing", async () => {
    const pool = db.getPool();
    const real = pool.query.bind(pool);
    const spy = vi.spyOn(pool, "query").mockImplementation(((...args: unknown[]) =>
      String((args[0] as { text?: string })?.text ?? args[0]).includes("FROM roles r")
        ? Promise.reject(new db.DatabaseUnavailableError())
        : (real as (...a: unknown[]) => unknown)(...args)) as typeof pool.query);
    try {
      expect((await send(member, channelId)).result).toEqual({
        ok: false,
        reason: "database-unavailable",
      });
    } finally {
      spy.mockRestore();
    }
    expect(await stored(channelId)).toBe(0);
  });

  it("asks one by one while others are waiting for a connection, and answers the same", async () => {
    const pool = db.getPool();
    const held = await Promise.all(
      Array.from({ length: (pool.options.max ?? 10) - 1 }, () => pool.connect()),
    );
    try {
      expect(db.poolHasRoom()).toBe(false);
      const real = pool.query.bind(pool);
      let out = 0;
      let most = 0;
      const spy = vi.spyOn(pool, "query").mockImplementation(((...args: unknown[]) => {
        most = Math.max(most, ++out);
        return (real as (...a: unknown[]) => Promise<unknown>)(...args).finally(() => out--);
      }) as typeof pool.query);
      // Up to the moment the message goes out; what follows is not the send.
      let mostBefore = 0;
      const frames: string[] = [];
      const socket = {
        readyState: 1,
        on: () => {},
        send: (payload: string) => {
          if (payload.includes('"message-broadcast"')) {
            mostBefore = most;
            frames.push(payload);
          }
        },
      } as unknown as WebSocket;
      const result = await chat.postChannelMessage({
        author: member,
        channelId,
        body: "oi",
        nonce: "crowd",
        senderSocket: socket,
      });
      spy.mockRestore();
      expect(result).toMatchObject({ ok: true, message: { authorName: "Bibi" } });
      expect(frames).toHaveLength(1);
      expect(mostBefore).toBe(1);
    } finally {
      held.forEach((client) => client.release());
    }
    expect(db.poolHasRoom()).toBe(true);
  });

  it("waits for as many trips as it should before anybody sees the message", async () => {
    await send(member, channelId);
    const spans: Array<[number, number]> = [];
    const pool = db.getPool();
    const real = pool.query.bind(pool);
    let step = 0;
    const spy = vi.spyOn(pool, "query").mockImplementation(((...args: unknown[]) => {
      const span: [number, number] = [step++, Infinity];
      spans.push(span);
      return (async () => {
        // Every statement takes one same-length trip, so overlap is what shows.
        const [answer] = await Promise.all([
          (real as (...a: unknown[]) => Promise<unknown>)(...args),
          new Promise((resolve) => setTimeout(resolve, 25)),
        ]);
        span[1] = step++;
        return answer;
      })();
    }) as typeof pool.query);
    let before = 0;
    const viewer = recordingSocket();
    const socket = {
      readyState: 1,
      on: () => {},
      send: (payload: string) => {
        if (payload.includes('"message-broadcast"')) {
          before = spans.length;
        }
        viewer.socket.send(payload);
      },
    } as unknown as WebSocket;
    try {
      await chat.postChannelMessage({
        author: member,
        channelId,
        body: "conta",
        nonce: "count",
        senderSocket: socket,
      });
    } finally {
      spy.mockRestore();
    }
    // Statements outside the insert's own transaction. Rounds: a statement that
    // starts after an earlier one ended begins a new round.
    let rounds = 0;
    let roundEnd = -1;
    for (const [start, end] of spans.slice(0, before)) {
      if (start > roundEnd) {
        rounds += 1;
        roundEnd = end;
      }
    }
    if (value === "true") {
      expect(rounds).toBeLessThanOrEqual(2);
      expect(before).toBeLessThanOrEqual(6);
    } else {
      expect(rounds).toBeGreaterThanOrEqual(11);
    }
  });
});
