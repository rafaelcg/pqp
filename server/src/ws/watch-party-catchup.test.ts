import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { WebSocket } from "ws";

/**
 * What a socket that just connected is told about parties, and what it costs:
 * a fixed number of queries, not one per server the account is in.
 */

const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

if (DATABASE_URL) {
  process.env.DATABASE_URL = DATABASE_URL;
}

const { closePool, getPool, initDb } = await import("../db.js");
const { createChannel, createServer } = await import("../services/servers.js");
const { catchUpWatchParties } = await import("./watch-party-events.js");

async function makeUser(): Promise<string> {
  const result = await getPool().query<{ id: string }>(
    `INSERT INTO users (clerk_id, username, discriminator, display_name)
     VALUES ($1, $2, '0001', 'Someone') RETURNING id`,
    [`clerk_${randomUUID()}`, `u_${randomUUID().slice(0, 8)}`],
  );
  return result.rows[0]!.id;
}

async function newServer(name: string, ownerId: string): Promise<string> {
  return (await createServer(name, ownerId)).server.id;
}

async function join(serverId: string, userId: string) {
  await getPool().query(
    `INSERT INTO server_members (server_id, user_id, role) VALUES ($1, $2, 'member')`,
    [serverId, userId],
  );
}

async function party(
  serverId: string,
  hostId: string,
  status: string,
  isPrivate = false,
): Promise<string> {
  const { id: channelId } = await createChannel(serverId, "cinema", "watch_party", isPrivate);
  await getPool().query(
    `INSERT INTO channel_sessions
       (channel_id, server_id, title, starts_at, status, created_by, host_user_id)
     VALUES ($1, $2, 'Sessao', NOW(), $3, $4, $4)`,
    [channelId, serverId, status, hostId],
  );
  return channelId;
}

async function connect(userId: string) {
  const told: string[] = [];
  const socket = {
    readyState: 1,
    send: (raw: string) => {
      const frame = JSON.parse(raw) as { type: string; channelId: string };
      expect(frame.type).toBe("watch-party-update");
      told.push(frame.channelId);
    },
  } as unknown as WebSocket;
  const query = vi.spyOn(getPool(), "query");
  await catchUpWatchParties(socket, userId);
  const queries = query.mock.calls.length;
  query.mockRestore();
  return { told: told.sort(), queries };
}

describeDb("the parties a new socket is told about", () => {
  beforeAll(async () => {
    await initDb();
  });
  afterAll(async () => {
    await closePool();
  });
  beforeEach(async () => {
    await getPool().query(`TRUNCATE users RESTART IDENTITY CASCADE`);
  });

  it("names every active party the person may see, and no other", async () => {
    const host = await makeUser();
    const viewer = await makeUser();
    const [one, two, quiet, elsewhere] = await Promise.all(
      ["One", "Two", "Quiet", "Elsewhere"].map((name) => newServer(name, host)),
    );
    for (const server of [one, two, quiet]) {
      await join(server!, viewer);
    }
    const live = await party(one!, host, "live");
    const scheduled = await party(two!, host, "scheduled");
    await party(one!, host, "live", true); // a channel the viewer cannot see
    await party(two!, host, "draft"); // the host's own, until it is announced
    await party(quiet!, host, "ended");
    await party(elsewhere!, host, "live"); // not a member

    expect((await connect(viewer)).told).toEqual([live, scheduled].sort());
  });

  it("costs one query however many servers have no party", async () => {
    const host = await makeUser();
    const viewer = await makeUser();
    for (let i = 0; i < 12; i += 1) {
      await join(await newServer(`S${i}`, host), viewer);
    }
    expect(await connect(viewer)).toEqual({ told: [], queries: 1 });
  });
});
