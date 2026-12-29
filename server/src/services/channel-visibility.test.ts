import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * `channelVisibleSql` calls `channel_viewable` on the effective channel
 * directly. It used to wrap the call in `EXISTS (SELECT 1 FROM channels ...)`,
 * which the planner could turn into a hashed subplan that ran the function on
 * every channel in the database. This is access control, so the old text is
 * kept here and both are asked every (channel, viewer) pair of a matrix.
 */

// TEST_DATABASE_URL wins — see the note in api.test.ts.
const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

if (DATABASE_URL) {
  process.env.DATABASE_URL = DATABASE_URL;
}

const { getPool, initDb, closePool } = await import("../db.js");
const { channelVisibleSql, upsertUser } = await import("./users.js");
const { createServer } = await import("./servers.js");
const { Permission } = await import("@pqp/shared");

/** The predicate as it was, word for word apart from whitespace. */
function previousSql(viewer: string): string {
  return `(
    CASE WHEN c.kind = 'server' THEN
      sm.user_id IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM channels eff
        WHERE eff.id = CASE WHEN c.type = 'thread' THEN c.parent_id ELSE c.id END
          AND channel_viewable(eff.id, ${viewer})
      )
    ELSE EXISTS (
      SELECT 1 FROM channel_members cm
      WHERE cm.channel_id = c.id AND cm.user_id = ${viewer}
    )
    END
  )`;
}

const PEOPLE = [
  "owner",
  "admin",
  "adminCargo",
  "member",
  "vip",
  "muted",
  "vipAndMuted",
  "allowed",
  "denied",
  "outsider",
  "banned",
  "left",
] as const;
type Person = (typeof PEOPLE)[number];

const MEMBERS: Person[] = [
  "owner",
  "admin",
  "adminCargo",
  "member",
  "vip",
  "muted",
  "vipAndMuted",
  "allowed",
  "denied",
];

describeDb("channel visibility predicate", () => {
  const ids = {} as Record<Person, string>;
  const channels: Record<string, string> = {};

  async function one(sql: string, params: unknown[]): Promise<string> {
    const result = await getPool().query<{ id: string }>(sql, params);
    return result.rows[0]!.id;
  }

  beforeAll(async () => {
    await initDb();
    const db = getPool();
    await db.query(`TRUNCATE users RESTART IDENTITY CASCADE`);
    for (const name of PEOPLE) {
      ids[name] = (
        await upsertUser({
          clerkId: `clerk_vis_${name}`,
          displayName: name,
          avatarUrl: null,
        })
      ).id;
    }

    const serverId = (await createServer("Visibility", ids.owner)).server.id;
    for (const name of MEMBERS.filter((p) => p !== "owner")) {
      await db.query(
        `INSERT INTO server_members (server_id, user_id, role) VALUES ($1, $2, $3)`,
        [serverId, ids[name], name === "admin" ? "admin" : "member"],
      );
    }
    // Banned and left: no member row, but their grants are still around.
    await db.query(
      `INSERT INTO server_bans (server_id, user_id) VALUES ($1, $2)`,
      [serverId, ids.banned],
    );

    const everyone = await one(
      `SELECT id FROM roles WHERE server_id = $1 AND is_everyone`,
      [serverId],
    );
    const role = (name: string, permissions: bigint) =>
      one(
        `INSERT INTO roles (server_id, name, permissions, position)
         VALUES ($1, $2, $3, 20) RETURNING id`,
        [serverId, name, permissions.toString()],
      );
    const vip = await role("vis vip", 0n);
    const muted = await role("vis muted", 0n);
    const boss = await role("vis boss", Permission.ADMINISTRATOR);
    for (const [person, roleId] of [
      ["vip", vip],
      ["muted", muted],
      ["vipAndMuted", vip],
      ["vipAndMuted", muted],
      ["adminCargo", boss],
    ] as const) {
      await db.query(
        `INSERT INTO member_roles (server_id, user_id, role_id) VALUES ($1, $2, $3)`,
        [serverId, ids[person], roleId],
      );
    }

    const channel = async (
      name: string,
      options: {
        type?: string;
        parent?: string | null;
        server?: string;
        kind?: string;
        private?: boolean;
      } = {},
    ) => {
      const kind = options.kind ?? "server";
      channels[name] = await one(
        `INSERT INTO channels (server_id, name, type, kind, parent_id, is_private)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [
          kind === "server" ? (options.server ?? serverId) : null,
          name,
          options.type ?? "text",
          kind,
          options.parent ? channels[options.parent] : null,
          options.private ?? false,
        ],
      );
    };
    const overwrite = (
      name: string,
      targetType: "role" | "member",
      targetId: string,
      allow: bigint,
      deny: bigint,
    ) =>
      db.query(
        `INSERT INTO channel_overwrites (channel_id, target_type, target_id, allow, deny)
         VALUES ($1, $2, $3, $4, $5)`,
        [channels[name], targetType, targetId, allow.toString(), deny.toString()],
      );
    const VIEW = Permission.VIEW_CHANNEL;

    await channel("category", { type: "category" });
    await channel("public", { parent: "category" });
    await channel("voice", { type: "voice" });
    await channel("private", { private: true });
    await overwrite("private", "role", everyone, 0n, VIEW);
    await overwrite("private", "role", vip, VIEW, 0n);
    await overwrite("private", "role", muted, 0n, VIEW);
    await overwrite("private", "member", ids.allowed, VIEW, 0n);
    await overwrite("private", "member", ids.banned, VIEW, 0n);
    await overwrite("private", "member", ids.left, VIEW, 0n);
    await channel("privateCategory", { type: "category", private: true });
    await overwrite("privateCategory", "role", everyone, 0n, VIEW);
    await channel("roleDeny");
    await overwrite("roleDeny", "role", muted, 0n, VIEW);
    await channel("memberDeny");
    await overwrite("memberDeny", "member", ids.denied, 0n, VIEW);
    await channel("publicThread", { type: "thread", parent: "public" });
    await channel("privateThread", { type: "thread", parent: "private" });
    await channel("orphanThread", { type: "thread" });
    await channel("threadOfPublicThread", { type: "thread", parent: "publicThread" });
    await channel("threadOfPrivateThread", { type: "thread", parent: "privateThread" });

    const otherServer = (await createServer("Elsewhere", ids.outsider)).server.id;
    await channel("elsewhere", { server: otherServer });
    await channel("threadElsewhere", {
      type: "thread",
      parent: "private",
      server: otherServer,
    });

    for (const [name, kind, people] of [
      ["dm", "dm", ["member", "outsider"]],
      ["group", "group", ["vip", "banned", "owner"]],
      ["hiddenDm", "dm", ["admin"]],
    ] as const) {
      await channel(name, { kind });
      for (const person of people) {
        await db.query(
          `INSERT INTO channel_members (channel_id, user_id) VALUES ($1, $2)`,
          [channels[name], ids[person]],
        );
      }
    }
  });

  afterAll(async () => {
    await closePool();
  });

  /** channel name -> who sees it. Everybody else must not. */
  function expected(): Record<string, Person[]> {
    // A member of rank `admin` holds the Admin role, so both see everything.
    const privileged: Person[] = ["owner", "admin", "adminCargo"];
    const privateSeers: Person[] = [...privileged, "vip", "vipAndMuted", "allowed"];
    const all = MEMBERS;
    return {
      category: all,
      public: all,
      voice: all,
      private: privateSeers,
      privateCategory: privileged,
      roleDeny: all.filter((p) => p !== "muted" && p !== "vipAndMuted"),
      memberDeny: all.filter((p) => p !== "denied"),
      publicThread: all,
      privateThread: privateSeers,
      orphanThread: [],
      // A thread's parent being a thread cannot happen through the service.
      // The question is then asked about that middle thread, which carries no
      // overwrites of its own.
      threadOfPublicThread: all,
      threadOfPrivateThread: all,
      elsewhere: [],
      threadElsewhere: [],
      dm: ["member", "outsider"],
      group: ["vip", "banned", "owner"],
      hiddenDm: ["admin"],
    };
  }

  it("answers every pair as the previous SQL did, with the viewer bound", async () => {
    const seen: Record<string, Person[]> = {};
    for (const person of PEOPLE) {
      const result = await getPool().query<{
        name: string;
        before: boolean | null;
        after: boolean | null;
      }>(
        `SELECT c.name, ${previousSql("$2")} AS before, ${channelVisibleSql("$2")} AS after
           FROM channels c
           LEFT JOIN server_members sm
             ON sm.server_id = c.server_id AND sm.user_id = $2
          WHERE c.id = ANY($1::uuid[])`,
        [Object.values(channels), ids[person]],
      );
      expect(result.rows).toHaveLength(Object.keys(channels).length);
      for (const row of result.rows) {
        expect([person, row.name, row.after]).toEqual([person, row.name, row.before]);
        seen[row.name] ??= [];
        // `outsider` owns the other server, so it is theirs.
        if (row.after) {
          seen[row.name]!.push(person);
        }
      }
    }
    const want = expected();
    // In their own server the outsider is the owner; a thread there whose
    // parent is here is still judged by the parent.
    want.elsewhere = ["outsider"];
    for (const name of Object.keys(channels)) {
      expect([name, [...seen[name]!].sort()]).toEqual([name, [...want[name]!].sort()]);
    }
  });

  it("answers every pair as the previous SQL did, with the viewer per member row", async () => {
    const result = await getPool().query<{
      name: string;
      user_id: string;
      before: boolean | null;
      after: boolean | null;
    }>(
      `SELECT c.name, sm.user_id,
              ${previousSql("sm.user_id")} AS before,
              ${channelVisibleSql("sm.user_id")} AS after
         FROM channels c
         JOIN server_members sm ON sm.server_id = c.server_id
        WHERE c.id = ANY($1::uuid[])`,
      [Object.values(channels)],
    );
    expect(result.rows.length).toBeGreaterThan(100);
    for (const row of result.rows) {
      expect([row.name, row.user_id, row.after]).toEqual([row.name, row.user_id, row.before]);
    }
  });

  it("agrees for a viewer that matches nobody", async () => {
    for (const viewer of [null, "00000000-0000-0000-0000-000000000000"]) {
      const result = await getPool().query(
        `SELECT c.id FROM channels c
           LEFT JOIN server_members sm
             ON sm.server_id = c.server_id AND sm.user_id = $1::uuid
          WHERE ${previousSql("$1::uuid")} IS DISTINCT FROM ${channelVisibleSql("$1::uuid")}
             OR ${channelVisibleSql("$1::uuid")}`,
        [viewer],
      );
      expect(result.rows).toEqual([]);
    }
  });

  it("does not plan a subquery over every channel", async () => {
    const plan = await getPool().query<{ "QUERY PLAN": string }>(
      `EXPLAIN SELECT c.id FROM channels c
         LEFT JOIN server_members sm
           ON sm.server_id = c.server_id AND sm.user_id = '${ids.member}'
        WHERE c.server_id IS NOT NULL AND ${channelVisibleSql(`'${ids.member}'`)}`,
    );
    const text = plan.rows.map((row) => row["QUERY PLAN"]).join("\n");
    expect(text).toContain("channel_viewable");
    expect(text).not.toMatch(/SubPlan \d+[\s\S]*channel_viewable|Seq Scan on channels eff/);
  });
});
