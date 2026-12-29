import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Randomised comparison of the channel access predicate and the server unread
 * counts against the statements they replaced, over many small generated
 * worlds. Seeds are fixed, so a failure reproduces.
 *
 * For a longer local run: `CHANNEL_SQL_SEEDS=500 CHANNEL_SQL_SEED_START=1000`.
 *
 * The second half of each test breaks the new statement on purpose and requires
 * the comparison to notice, so a generator that stopped producing some shape
 * fails here instead of passing quietly.
 */

// TEST_DATABASE_URL wins — see the note in api.test.ts.
const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

if (DATABASE_URL) {
  process.env.DATABASE_URL = DATABASE_URL;
}

const { getPool, initDb, closePool } = await import("../db.js");
const { channelVisibleSql, listUnread, upsertUser } = await import("./users.js");
const { createServer } = await import("./servers.js");
const { Permission } = await import("@pqp/shared");

const SEEDS = Number(process.env.CHANNEL_SQL_SEEDS ?? 12);
const SEED_START = Number(process.env.CHANNEL_SQL_SEED_START ?? 1);
const EFFECTIVE = `CASE WHEN c.type = 'thread' THEN c.parent_id ELSE c.id END`;
const IN_CONVERSATION = (viewer: string) =>
  `EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id = c.id AND cm.user_id = ${viewer})`;

/** The predicate as it was, kept here so it cannot change along with the code. */
function previousSql(viewer: string): string {
  return `(CASE WHEN c.kind = 'server' THEN
    sm.user_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM channels eff WHERE eff.id = ${EFFECTIVE}
        AND channel_viewable(eff.id, ${viewer}))
    ELSE ${IN_CONVERSATION(viewer)} END)`;
}

/** Wrong predicates, one plausible mistake each. Every one must be caught. */
const BROKEN: Record<string, (viewer: string) => string> = {
  "a thread is judged by its own row": (v) =>
    server(`sm.user_id IS NOT NULL AND channel_viewable(c.id, ${v})`, v),
  "every channel is judged by its parent": (v) =>
    server(`sm.user_id IS NOT NULL AND channel_viewable(COALESCE(c.parent_id, c.id), ${v})`, v),
  "an orphaned thread falls back to itself": (v) =>
    server(
      `sm.user_id IS NOT NULL AND channel_viewable(CASE WHEN c.type = 'thread' THEN COALESCE(c.parent_id, c.id) ELSE c.id END, ${v})`,
      v,
    ),
  "membership is not required": (v) => server(`channel_viewable(${EFFECTIVE}, ${v})`, v),
  "rank admin is let through": (v) =>
    server(
      `sm.user_id IS NOT NULL AND (sm.role IN ('owner','admin') OR channel_viewable(${EFFECTIVE}, ${v}))`,
      v,
    ),
  "public channels skip the check": (v) =>
    server(`sm.user_id IS NOT NULL AND (NOT c.is_private OR channel_viewable(${EFFECTIVE}, ${v}))`, v),
  "conversations are open to anyone": (v) =>
    `(CASE WHEN c.kind = 'server' THEN sm.user_id IS NOT NULL AND channel_viewable(${EFFECTIVE}, ${v}) ELSE TRUE END)`,
  "any participant counts as the viewer": (v) =>
    `(CASE WHEN c.kind = 'server' THEN sm.user_id IS NOT NULL AND channel_viewable(${EFFECTIVE}, ${v})
       ELSE EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id = c.id) END)`,
};

function server(check: string, viewer: string): string {
  return `(CASE WHEN c.kind = 'server' THEN ${check} ELSE ${IN_CONVERSATION(viewer)} END)`;
}

/** Wrong unread statements, as edits of the real one. */
const BROKEN_UNREAD: Record<string, [RegExp, string]> = {
  "a message at the read time counts": [/m\.created_at > COALESCE/g, "m.created_at >= COALESCE"],
  "own messages count": [/m\.author_id <> \$2\s+AND m\.created_at/g, "m.created_at"],
  "blocked authors count": [/b\.user_id = \$2 AND/g, "FALSE AND"],
  "no read marker means nothing unread": [/'-infinity'/g, "'infinity'"],
  "@everyone is not a mention": [/OR m\.mention_everyone/g, ""],
  "anybody's mention is mine": [/AND mm\.user_id = \$2/g, ""],
  "the read marker is ignored": [
    /COALESCE\(cr\.last_read_at, TIMESTAMPTZ '-infinity'\)/g,
    "TIMESTAMPTZ '-infinity'",
  ],
};

interface World {
  seed: number;
  serverIds: string[];
  channelIds: string[];
  userIds: string[];
}

function random(seed: number) {
  let a = seed * 2654435761;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    chance: (p: number) => next() < p,
    int: (n: number) => Math.floor(next() * n),
    pick: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!,
    some: <T>(list: readonly T[], p: number): T[] => list.filter(() => next() < p),
  };
}

async function build(seed: number): Promise<World> {
  const db = getPool();
  const r = random(seed);
  const one = async (sql: string, params: unknown[]) =>
    (await db.query<{ id: string }>(sql, params)).rows[0]!.id;

  const userIds: string[] = [];
  for (let i = 0; i < 9; i++) {
    const clerkId = `clerk_rand_${seed}_${i}`;
    userIds.push(
      (await upsertUser({ clerkId, displayName: `r${seed}_${i}`, avatarUrl: null })).id,
    );
  }
  const world: World = { seed, serverIds: [], channelIds: [], userIds };
  const bits = () => {
    let value = 0n;
    for (const bit of [
      Permission.VIEW_CHANNEL,
      Permission.SEND_MESSAGES,
      Permission.MANAGE_CHANNELS,
    ]) {
      if (r.chance(0.4)) value |= bit;
    }
    if (r.chance(0.08)) value |= Permission.ADMINISTRATOR;
    return value.toString();
  };

  for (let s = 0; s < 2; s++) {
    const owner = r.pick(userIds);
    const serverId = (await createServer(`w${seed}_${s}`, owner)).server.id;
    world.serverIds.push(serverId);
    for (const user of userIds) {
      if (user === owner || !r.chance(0.75)) continue;
      await db.query(
        `INSERT INTO server_members (server_id, user_id, role) VALUES ($1,$2,$3)`,
        [serverId, user, r.chance(0.12) ? "admin" : "member"],
      );
    }
    await db.query(`UPDATE servers SET is_community_suspended = $2 WHERE id = $1`, [
      serverId,
      r.chance(0.2),
    ]);
    const everyone = await one(`SELECT id FROM roles WHERE server_id=$1 AND is_everyone`, [serverId]);
    await db.query(`UPDATE roles SET permissions = $2 WHERE id = $1`, [everyone, bits()]);
    const roles: string[] = [];
    for (let i = 0; i < 3; i++) {
      roles.push(
        await one(
          `INSERT INTO roles (server_id, name, permissions, position) VALUES ($1,$2,$3,20) RETURNING id`,
          [serverId, `c${i}`, bits()],
        ),
      );
    }
    for (const user of userIds) {
      for (const role of r.some(roles, 0.3)) {
        await db.query(
          `INSERT INTO member_roles (server_id, user_id, role_id)
           SELECT $1,$2,$3 WHERE EXISTS (SELECT 1 FROM server_members WHERE server_id=$1 AND user_id=$2)`,
          [serverId, user, role],
        );
      }
    }

    const channels: { id: string; type: string }[] = (
      await db.query<{ id: string; type: string }>(
        `SELECT id, type FROM channels WHERE server_id=$1`,
        [serverId],
      )
    ).rows;
    const add = async (type: string, parent: string | null) => {
      const id = await one(
        `INSERT INTO channels (server_id,name,type,kind,parent_id,is_private)
         VALUES ($1,$2,$3,'server',$4,$5) RETURNING id`,
        [serverId, `${type}${channels.length}`, type, parent, type !== "thread" && r.chance(0.3)],
      );
      channels.push({ id, type });
      return id;
    };
    const categories = [await add("category", null), await add("category", null)];
    const parents: string[] = [];
    for (let i = 0; i < 6; i++) {
      parents.push(
        await add(
          r.pick(["text", "text", "voice", "watch_party"]),
          r.chance(0.5) ? r.pick(categories) : null,
        ),
      );
    }
    const forum = await add("forum", r.chance(0.5) ? r.pick(categories) : null);
    for (let i = 0; i < 5; i++) {
      const roll = r.int(10);
      // Mostly a thread under a channel; sometimes orphaned, under another
      // thread, under a category or under the other server's channel.
      const threads = channels.filter((c) => c.type === "thread").map((c) => c.id);
      const parent =
        roll === 0 ? null
        : roll === 1 && threads.length ? r.pick(threads)
        : roll === 2 ? r.pick(categories)
        : roll === 3 && world.channelIds.length ? r.pick(world.channelIds)
        : r.pick(parents);
      await add("thread", parent);
    }
    for (let i = 0; i < 3; i++) {
      const post = await add("thread", forum);
      await db.query(
        `INSERT INTO forum_posts (channel_id, forum_id, author_id, published_at, created_at)
         VALUES ($1,$2,$3,$4, now() - ($5 || ' minutes')::interval)`,
        [post, forum, r.pick(userIds), r.chance(0.85) ? new Date() : null, r.int(100)],
      );
    }
    for (const channel of channels) {
      if (!r.chance(0.6)) continue;
      const targets: ["role" | "member", string][] = [
        ...r.some([everyone, ...roles], 0.3).map((id) => ["role", id] as ["role", string]),
        ...r.some(userIds, 0.15).map((id) => ["member", id] as ["member", string]),
      ];
      for (const [type, target] of targets) {
        await db.query(
          `INSERT INTO channel_overwrites (channel_id,target_type,target_id,allow,deny)
           VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
          [channel.id, type, target, bits(), bits()],
        );
      }
    }
    // Deleted parents (the foreign key nulls `parent_id`).
    for (const id of r.some([...parents, ...categories], 0.12)) {
      await db.query(`DELETE FROM channels WHERE id=$1`, [id]);
    }
    // Removed and banned members keep their overwrites; the owner may be gone too.
    for (const user of r.some(userIds, 0.12)) {
      await db.query(`DELETE FROM server_members WHERE server_id=$1 AND user_id=$2`, [serverId, user]);
      if (r.chance(0.5)) {
        await db.query(
          `INSERT INTO server_bans (server_id,user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
          [serverId, user],
        );
      }
    }
    world.channelIds.push(
      ...(await db.query<{ id: string }>(`SELECT id FROM channels WHERE server_id=$1`, [serverId]))
        .rows.map((row) => row.id),
    );
  }

  for (const kind of ["dm", "group", "group"]) {
    const id = await one(
      `INSERT INTO channels (server_id,name,type,kind) VALUES (NULL,$1,'text',$1) RETURNING id`,
      [kind],
    );
    for (const user of r.some(userIds, 0.3)) {
      await db.query(`INSERT INTO channel_members (channel_id,user_id) VALUES ($1,$2)`, [id, user]);
    }
    world.channelIds.push(id);
  }

  for (const user of userIds) {
    for (const other of r.some(userIds, 0.1)) {
      if (other === user) continue;
      await db.query(
        `INSERT INTO user_blocks (user_id,blocked_user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
        [user, other],
      );
    }
  }
  // Messages a second apart, some sharing a timestamp. Deleting is a hard
  // delete here, so a deleted message is one that was inserted and removed.
  for (const channel of world.channelIds) {
    const count = r.chance(0.2) ? 0 : 1 + r.int(8);
    for (let i = 0; i < count; i++) {
      const id = await one(
        `INSERT INTO messages (channel_id,author_id,body,created_at,mention_everyone)
         VALUES ($1,$2,'x', TIMESTAMPTZ '2026-01-01' + ($3 || ' seconds')::interval + INTERVAL '0.000123', $4)
         RETURNING id`,
        [channel, r.pick(userIds), r.int(10), r.chance(0.12)],
      );
      for (const user of r.some(userIds, 0.15)) {
        await db.query(`INSERT INTO message_mentions (message_id,user_id) VALUES ($1,$2)`, [id, user]);
      }
      if (r.chance(0.08)) await db.query(`DELETE FROM messages WHERE id=$1`, [id]);
    }
    // Read markers: none, exactly on a message, a microsecond either side, or old.
    for (const user of r.some(userIds, 0.6)) {
      await db.query(
        `INSERT INTO channel_reads (channel_id,user_id,last_read_at)
         SELECT $1, $2, created_at + ($3 || ' microseconds')::interval
           FROM messages WHERE channel_id=$1 ORDER BY md5(id::text) LIMIT 1
         ON CONFLICT DO NOTHING`,
        [channel, user, r.pick([0, 0, 0, 1, -1, -100_000_000])],
      );
    }
  }
  return world;
}

/** Runs `fn` with a rollback flag on, through its environment default. */
async function withPrevious<T>(env: string, fn: () => Promise<T>): Promise<T> {
  process.env[env] = "true";
  try {
    return await fn();
  } finally {
    delete process.env[env];
  }
}

describeDb("channel access and unread, random worlds", () => {
  const worlds: World[] = [];

  beforeAll(async () => {
    await initDb();
    await getPool().query(`TRUNCATE users RESTART IDENTITY CASCADE`);
    for (let seed = SEED_START; seed < SEED_START + SEEDS; seed++) {
      worlds.push(await build(seed));
    }
  }, 60_000 + SEEDS * 5_000);

  afterAll(async () => {
    await closePool();
  });

  /** How many (channel, viewer) answers differ from the previous predicate. */
  async function differences(candidate: (viewer: string) => string): Promise<number[]> {
    const found: number[] = [];
    for (const world of worlds) {
      // Bound viewer, as every single-account read asks it.
      for (const viewer of world.userIds) {
        const result = await getPool().query<{ n: number }>(
          `SELECT count(*)::int AS n FROM channels c
             LEFT JOIN server_members sm ON sm.server_id = c.server_id AND sm.user_id = $2
            WHERE c.id = ANY($1::uuid[])
              AND ${previousSql("$2")} IS DISTINCT FROM ${candidate("$2")}`,
          [world.channelIds, viewer],
        );
        if (result.rows[0]!.n > 0) found.push(world.seed);
      }
      // Viewer per member row, as the audience reads ask it.
      const audience = await getPool().query<{ n: number }>(
        `SELECT count(*)::int AS n FROM channels c
           JOIN server_members sm ON sm.server_id = c.server_id
          WHERE c.id = ANY($1::uuid[])
            AND ${previousSql("sm.user_id")} IS DISTINCT FROM ${candidate("sm.user_id")}`,
        [world.channelIds],
      );
      if (audience.rows[0]!.n > 0) found.push(world.seed);
    }
    return [...new Set(found)];
  }

  it("generates worlds where access is really contested", async () => {
    const result = await getPool().query<{ yes: number; no: number }>(
      `SELECT count(*) FILTER (WHERE channel_viewable(c.id, sm.user_id))::int AS yes,
              count(*) FILTER (WHERE NOT channel_viewable(c.id, sm.user_id))::int AS no
         FROM channels c JOIN server_members sm ON sm.server_id = c.server_id`,
    );
    expect(result.rows[0]!.yes).toBeGreaterThan(SEEDS * 20);
    expect(result.rows[0]!.no).toBeGreaterThan(SEEDS * 5);
  });

  it("channel_viewable never answers NULL, and refuses what is not there", async () => {
    // The direct call is only equal to the EXISTS form because of these.
    const result = await getPool().query<{ n: number }>(
      `SELECT count(*)::int AS n
         FROM (SELECT id FROM channels UNION ALL VALUES (NULL::uuid), (gen_random_uuid())) c
         CROSS JOIN (SELECT id FROM users UNION ALL VALUES (NULL::uuid), (gen_random_uuid())) u
        WHERE channel_viewable(c.id, u.id) IS NULL
           OR (channel_viewable(c.id, u.id)
               AND NOT EXISTS (SELECT 1 FROM channels x WHERE x.id = c.id AND x.kind = 'server'))`,
    );
    expect(result.rows[0]!.n).toBe(0);
  }, 60_000 + SEEDS * 2_000);

  it("answers as the previous predicate did, flag off and flag on", async () => {
    expect(await differences(channelVisibleSql)).toEqual([]);
    expect(channelVisibleSql("$2")).not.toContain("channels eff");
    await withPrevious("CHANNEL_ACCESS_PREVIOUS_SQL", async () => {
      expect(channelVisibleSql("$2")).toContain("channels eff");
      expect(await differences(channelVisibleSql)).toEqual([]);
    });
  }, 60_000 + SEEDS * 2_000);

  it.each(Object.entries(BROKEN))("catches a predicate where %s", async (_name, broken) => {
    expect(await differences(broken)).not.toEqual([]);
  }, 60_000 + SEEDS * 2_000);

  async function unreadRows(serverId: string, userId: string): Promise<string> {
    const rows = await listUnread(serverId, userId);
    return JSON.stringify(rows.sort((a, b) => a.channelId.localeCompare(b.channelId)));
  }

  it("counts unread and mentions as the previous statement did", async () => {
    let nonZero = 0;
    let mentions = 0;
    for (const world of worlds) {
      for (const serverId of world.serverIds) {
        for (const viewer of world.userIds) {
          const now = await unreadRows(serverId, viewer);
          const before = await withPrevious("UNREAD_PREVIOUS_SQL", () =>
            unreadRows(serverId, viewer),
          );
          expect([world.seed, now]).toEqual([world.seed, before]);
          for (const row of JSON.parse(now) as { count: number; mentions: number }[]) {
            nonZero += row.count > 0 ? 1 : 0;
            mentions += row.mentions > 0 ? 1 : 0;
          }
        }
      }
    }
    expect(nonZero).toBeGreaterThan(SEEDS * 5);
    expect(mentions).toBeGreaterThan(SEEDS);
  }, 60_000 + SEEDS * 5_000);

  it("catches each way of getting the unread count wrong", async () => {
    // The statement the code really sends, then edited.
    const spy = vi.spyOn(getPool(), "query");
    await listUnread(worlds[0]!.serverIds[0]!, worlds[0]!.userIds[0]!);
    const [text, params] = spy.mock.calls.at(-1) as unknown as [string, unknown[]];
    spy.mockRestore();
    const run = async (sql: string, serverId: string, viewer: string) =>
      (await getPool().query(sql, [serverId, viewer, params[2]])).rows
        .map((row) => JSON.stringify(row))
        .sort()
        .join();

    const uncaught: string[] = [];
    for (const [name, [pattern, replacement]] of Object.entries(BROKEN_UNREAD)) {
      const broken = text.replace(pattern, replacement);
      expect([name, broken === text]).toEqual([name, false]);
      let caught = false;
      search: for (const world of worlds) {
        for (const serverId of world.serverIds) {
          for (const viewer of world.userIds) {
            if ((await run(text, serverId, viewer)) !== (await run(broken, serverId, viewer))) {
              caught = true;
              break search;
            }
          }
        }
      }
      if (!caught) uncaught.push(name);
    }
    expect(uncaught).toEqual([]);
  }, 60_000 + SEEDS * 5_000);
});
