import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Permission } from "@pqp/shared";
import type { PoolClient } from "pg";

/**
 * What a manager who is not the owner may do in one channel, driven through
 * the real router against a real Postgres: closing it, pinning in it, editing
 * its overwrites, and all of that while timed out.
 */

const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;
if (DATABASE_URL) {
  process.env.DATABASE_URL = DATABASE_URL;
}

let actor: { id: string; clerk_id: string } | null = null;

vi.mock("../auth/clerk.js", () => ({
  DEV_AUTH_TOKEN: "dev-local-token",
  isDevAuthBypassEnabled: () => false,
  assertAuthConfig: () => {},
  invalidateUserCache: () => {},
  clearAuthCaches: () => {},
  resolveAuthUser: async () => (actor ? { user: actor } : null),
  resolveAuthSession: async () =>
    actor ? { user: actor, ageGate: "passed" as const } : null,
  verifyAuthHeader: async () => null,
}));

const { handleApi, resetApiRateLimits } = await import("./index.js");
const { getPool, initDb, closePool } = await import("../db.js");
const { upsertUser } = await import("../services/users.js");
const { createServer: createChatServer } = await import("../services/servers.js");
const { assignRole, createRole, listRoles, reorderRoles } = await import("../services/roles.js");

type User = Awaited<ReturnType<typeof upsertUser>>;

let http: Server;
let baseUrl: string;
let owner: User;
let manager: User;
let serverId: string;
let channelId: string;
let everyoneId: string;

async function call<T = Record<string, unknown>>(
  as: User,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: T }> {
  actor = as;
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: "Bearer test" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : {}) as T };
}

function overwrite(targetType: "role" | "member", targetId: string, allow: bigint, deny: bigint) {
  return getPool().query(
    `INSERT INTO channel_overwrites (channel_id, target_type, target_id, allow, deny)
     VALUES ($1, $2, $3, $4, $5)`,
    [channelId, targetType, targetId, allow.toString(), deny.toString()],
  );
}

describeDb("a manager in one channel", () => {
  beforeAll(async () => {
    await initDb();
    http = createServer((req, res) => void handleApi(req, res, new URL(req.url ?? "/", "http://localhost").pathname));
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => http.close(resolve));
    await closePool();
  });

  beforeEach(async () => {
    await getPool().query(`TRUNCATE users RESTART IDENTITY CASCADE`);
    resetApiRateLimits();
    owner = await upsertUser({ clerkId: "owner", displayName: "Owner", avatarUrl: null });
    manager = await upsertUser({ clerkId: "manager", displayName: "Manager", avatarUrl: null });
    const made = await createChatServer("Hall", owner.id);
    serverId = made.server.id;
    channelId = made.channels.find((channel) => channel.type === "text")!.id;
    await getPool().query(
      `INSERT INTO server_members (server_id, user_id, role) VALUES ($1, $2, 'member')`,
      [serverId, manager.id],
    );
    const roles = await getPool().query<{ id: string; system_key: string }>(
      `SELECT id, system_key FROM roles WHERE server_id = $1`,
      [serverId],
    );
    const roleId = (key: string) => roles.rows.find((row) => row.system_key === key)!.id;
    everyoneId = roleId("everyone");
    await assignRole(serverId, manager.id, roleId("manager"));
  });

  it("closing a channel and keeping the closer in it happen together or not at all", async () => {
    await getPool().query(`
      DROP FUNCTION IF EXISTS refuse_member_for_test() CASCADE;
      CREATE FUNCTION refuse_member_for_test() RETURNS trigger AS
        $$ BEGIN RAISE EXCEPTION 'refused by the test'; END $$ LANGUAGE plpgsql;
      CREATE TRIGGER refuse_member_for_test BEFORE INSERT ON channel_members
        FOR EACH ROW EXECUTE FUNCTION refuse_member_for_test();`);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const failed = await call(manager, "PATCH", `/api/channels/${channelId}`, { isPrivate: true });
      expect(failed.status).toBe(500);
    } finally {
      quiet.mockRestore();
      await getPool().query(`DROP FUNCTION refuse_member_for_test() CASCADE`);
    }
    const after = await getPool().query(
      `SELECT c.is_private,
              (SELECT COUNT(*)::int FROM channel_overwrites o WHERE o.channel_id = c.id) AS rules
         FROM channels c WHERE c.id = $1`,
      [channelId],
    );
    expect(after.rows[0]).toEqual({ is_private: false, rules: 0 });

    // So the same request again does the whole of it.
    const path = `/api/channels/${channelId}`;
    expect((await call(manager, "PATCH", path, { isPrivate: true })).status).toBe(200);
    expect((await call(manager, "GET", `${path}/messages`)).status).toBe(200);
    expect((await call(manager, "PATCH", path, { isPrivate: false })).status).toBe(200);
  });

  it("a per-channel deny of Manage Messages covers pinning", async () => {
    const message = await getPool().query<{ id: string }>(
      `INSERT INTO messages (channel_id, author_id, body) VALUES ($1, $2, 'hi') RETURNING id`,
      [channelId, owner.id],
    );
    const pin = `/api/messages/${message.rows[0]!.id}/pin`;
    expect((await call(manager, "POST", pin)).status).toBeLessThan(300);
    await overwrite("member", manager.id, 0n, Permission.MANAGE_MESSAGES);
    expect((await call(manager, "DELETE", pin)).status).toBe(403);
    expect((await call(manager, "POST", pin)).status).toBe(403);
    expect((await call(owner, "DELETE", pin)).status).toBeLessThan(300);
  });

  it("a rule on a permission the actor does not hold is not theirs to take away", async () => {
    // Manage Emoji is the bit a manager does not have.
    const kept = Permission.MANAGE_EMOJI;
    await overwrite("role", everyoneId, 0n, kept);
    const path = `/api/channels/${channelId}/overwrites`;
    const put = (as: User, deny: bigint) =>
      call(as, "PUT", path, {
        targetType: "role",
        targetId: everyoneId,
        allow: "0",
        deny: deny.toString(),
      });
    const stored = async () =>
      (
        await getPool().query<{ deny: string }>(
          `SELECT deny::text FROM channel_overwrites WHERE channel_id = $1`,
          [channelId],
        )
      ).rows[0]?.deny;

    expect((await call(manager, "DELETE", `${path}/role/${everyoneId}`)).status).toBe(403);
    expect((await put(manager, 0n)).status).toBe(403);
    expect((await put(manager, Permission.ADD_REACTIONS)).status).toBe(403);
    expect(await stored()).toBe(kept.toString());

    // Saving the row with that rule still in it is an ordinary edit.
    expect((await put(manager, kept | Permission.ADD_REACTIONS)).status).toBeLessThan(300);
    expect(await stored()).toBe((kept | Permission.ADD_REACTIONS).toString());
    expect((await call(owner, "DELETE", `${path}/role/${everyoneId}`)).status).toBeLessThan(300);
    // A rule on what they do hold is.
    expect((await put(manager, Permission.ADD_REACTIONS)).status).toBeLessThan(300);
    expect((await call(manager, "DELETE", `${path}/role/${everyoneId}`)).status).toBeLessThan(300);
  });

  it("a time-out covers roles and webhooks, which are addressed by their own ids", async () => {
    const role = await getPool().query<{ id: string }>(
      `SELECT id FROM roles WHERE server_id = $1 AND system_key = 'vip'`,
      [serverId],
    );
    const incoming = await call<{ webhook: { id: string } }>(
      owner,
      "POST",
      `/api/channels/${channelId}/webhooks`,
      { name: "CI" },
    );
    const outgoing = await getPool().query<{ id: string }>(
      `INSERT INTO outgoing_webhooks (server_id, name, url, channel_ids, signing_secret, created_by)
       VALUES ($1, 'Out', 'https://example.com/hook', ARRAY[$2]::uuid[], 'secret', $3) RETURNING id`,
      [serverId, channelId, owner.id],
    );
    const rename = () => call(manager, "PATCH", `/api/roles/${role.rows[0]!.id}`, { name: "Vips" });
    expect((await rename()).status).toBe(200);

    const issued = await call(owner, "POST", `/api/servers/${serverId}/timeouts`, {
      userId: manager.id,
      minutes: 60,
    });
    expect(issued.status).toBeLessThan(300);
    expect((await rename()).status).toBe(403);
    for (const [method, path] of [
      ["DELETE", `/api/webhooks/${incoming.body.webhook.id}`],
      ["PATCH", `/api/outgoing-webhooks/${outgoing.rows[0]!.id}`],
      ["POST", `/api/outgoing-webhooks/${outgoing.rows[0]!.id}/rotate-secret`],
      ["DELETE", `/api/outgoing-webhooks/${outgoing.rows[0]!.id}`],
    ] as const) {
      expect((await call(manager, method, path, method === "PATCH" ? { name: "x" } : undefined)).status, path).toBe(403);
    }
    expect((await call(owner, "DELETE", `/api/webhooks/${incoming.body.webhook.id}`)).status).toBeLessThan(300);
  });

  it("a time-out covers sessions, watch parties and forum posts, but not walking away", async () => {
    const insert = async (sql: string, values: unknown[]) =>
      (await getPool().query<{ id: string }>(sql, values)).rows[0]!.id;
    const session = await insert(
      `INSERT INTO channel_sessions (channel_id, server_id, title, starts_at, created_by)
       VALUES ($1, $2, 'Night', NOW() + INTERVAL '1 day', $3) RETURNING id`,
      [channelId, serverId, manager.id],
    );
    const forum = await insert(
      `INSERT INTO channels (server_id, name, type, position) VALUES ($1, 'forum', 'forum', 9) RETURNING id`,
      [serverId],
    );
    const post = await insert(
      `INSERT INTO channels (server_id, name, type, position, parent_id)
       VALUES ($1, 'post', 'thread', 0, $2) RETURNING id`,
      [serverId, forum],
    );
    const rename = () => call(manager, "PATCH", `/api/sessions/${session}`, { title: "Later" });
    expect((await rename()).status).toBe(200);

    const issued = await call(owner, "POST", `/api/servers/${serverId}/timeouts`, {
      userId: manager.id,
      minutes: 60,
    });
    expect(issued.status).toBeLessThan(300);

    const party = `/api/watch-parties/${session}`;
    for (const [method, path, body] of [
      ["PATCH", `/api/sessions/${session}`, { title: "x" }],
      ["POST", `/api/sessions/${session}/cancel`, {}],
      ["PATCH", party, { title: "x" }],
      ["POST", `${party}/cohosts`, { userId: owner.id }],
      ["POST", `${party}/host`, { userId: owner.id }],
      ["DELETE", `/api/forum-posts/${post}`, undefined],
      ["PATCH", `/api/forum-posts/${post}`, { title: "x" }],
    ] as const) {
      const answer = await call<{ error: string }>(manager, method, path, body);
      expect([answer.status, answer.body.error], path).toEqual([
        403,
        expect.stringMatching(/timed out/i),
      ]);
    }
    expect((await call(manager, "POST", `/api/sessions/${session}/remind`)).status).toBeLessThan(300);

    // The two routes that read the body first.
    const hosted = await insert(
      `INSERT INTO channel_sessions
         (channel_id, server_id, title, starts_at, created_by, host_user_id, status)
       VALUES ($1, $2, 'Party', NOW(), $3, $3, 'live') RETURNING id`,
      [
        await insert(
          `INSERT INTO channels (server_id, name, type, position) VALUES ($1, 'party', 'watch_party', 8) RETURNING id`,
          [serverId],
        ),
        serverId,
        manager.id,
      ],
    );
    const on = (path: string, body: unknown) =>
      call<{ error: string }>(manager, "POST", `/api/watch-parties/${hosted}${path}`, body);
    for (const [path, body] of [
      ["/state", { state: "live" }],
      ["/guests", { action: "request" }],
      ["/guests", { action: "invite", userId: owner.id }],
      ["/stage", { action: "join" }],
    ] as const) {
      const answer = await on(path, body);
      expect([answer.status, answer.body.error], path).toEqual([
        403,
        expect.stringMatching(/timed out/i),
      ]);
    }
    expect((await on("/guests", { action: "leave" })).status).toBe(200);
    expect((await on("/state", { state: "ended" })).status).toBe(200);
  });

  it("closing a channel grants everybody on its list in one statement", async () => {
    await getPool().query(
      `WITH people AS (
         INSERT INTO users (clerk_id, display_name)
         SELECT 'm' || n, 'M' || n FROM generate_series(1, 40) n RETURNING id
       ), joined AS (
         INSERT INTO server_members (server_id, user_id, role) SELECT $1, id, 'member' FROM people
       )
       INSERT INTO channel_members (channel_id, user_id) SELECT $2, id FROM people`,
      [serverId, channelId],
    );
    const one = await getPool().query<{ user_id: string }>(
      `SELECT user_id FROM channel_members WHERE channel_id = $1 LIMIT 1`,
      [channelId],
    );
    // What else a rule says about somebody stays.
    await overwrite("member", one.rows[0]!.user_id, 0n, Permission.VIEW_CHANNEL | Permission.SEND_MESSAGES);

    const seen: string[] = [];
    const connect = getPool().connect.bind(getPool()) as (...args: unknown[]) => Promise<PoolClient>;
    const spy = vi.spyOn(getPool(), "connect").mockImplementation((async (...args: unknown[]) => {
      // `pool.query` borrows with a callback; only a transaction awaits.
      if (args.length > 0) {
        return connect(...args);
      }
      const client = await connect();
      const query = vi.spyOn(client, "query");
      const release = client.release.bind(client);
      client.release = (...reason) => {
        seen.push(...query.mock.calls.map(([sql]) => String(sql)));
        query.mockRestore();
        client.release = release;
        release(...reason);
      };
      return client;
    }) as never);
    try {
      expect((await call(manager, "PATCH", `/api/channels/${channelId}`, { isPrivate: true })).status).toBe(200);
    } finally {
      spy.mockRestore();
    }
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.length).toBeLessThan(15);

    const rules = await getPool().query<{ target_id: string; allow: string; deny: string }>(
      `SELECT target_id, allow, deny FROM channel_overwrites
        WHERE channel_id = $1 AND target_type = 'member'`,
      [channelId],
    );
    expect(rules.rows.length).toBeGreaterThanOrEqual(40);
    expect(rules.rows.every((rule) => BigInt(rule.allow) & Permission.VIEW_CHANNEL)).toBe(true);
    expect(rules.rows.find((rule) => rule.target_id === one.rows[0]!.user_id)!.deny).toBe(
      Permission.SEND_MESSAGES.toString(),
    );
  });

  it("roles made and moved at the same time do not block each other", async () => {
    const made = (n: number) => createRole(serverId, { name: `R${n}`, permissions: 0n });
    for (let n = 0; n < 20; n += 1) {
      await made(n);
    }
    const order = (await listRoles(serverId)).filter(
      (role) => !role.is_everyone && role.system_key !== "owner",
    );
    const owned = { isOwner: true, hasAdministrator: true, position: 1_000 };
    // Each starts in a turn of its own, as requests do; the suite's check for
    // nested connections would otherwise read them all as one.
    const apart = <T>(work: () => Promise<T>) =>
      new Promise<T>((resolve, reject) => setImmediate(() => work().then(resolve, reject)));
    for (let round = 1; round <= 4; round += 1) {
      const results = await Promise.allSettled([
        ...Array.from({ length: 24 }, (_, n) => apart(() => made(round * 100 + n))),
        // Read before the others commit, so it may be told its list is old.
        apart(() => reorderRoles(serverId, order.map((role) => role.id).reverse(), owned)).catch((error: Error) => {
          if (!/Role order/.test(error.message)) {
            throw error;
          }
        }),
      ]);
      expect(results.filter((result) => result.status === "rejected")).toEqual([]);
    }
  }, 60_000);
});
