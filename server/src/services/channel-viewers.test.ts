import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";

/**
 * `serverChannelViewersSql` is a second copy of `channel_viewable`, and it
 * decides who is told about messages. So this asks both, about every user and
 * every channel, over a generated set of servers with a fixed seed, and fails
 * on the first difference.
 */

// TEST_DATABASE_URL wins — see the note in api.test.ts.
const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

if (DATABASE_URL) {
  process.env.DATABASE_URL = DATABASE_URL;
}

const { getPool, initDb, closePool } = await import("../db.js");
const { channelVisibleSql, leaveServer, upsertUser } = await import("./users.js");
const { upsertChannelOverwrite } = await import("./roles.js");
const {
  clearChannelAudienceCache,
  createServer,
  getChannelAudience,
  readChannelsUpdateAudience,
} = await import("./servers.js");

/** `channel_viewable` as schema.sql defines it, header and body. */
const CHANNEL_VIEWABLE_SHA256 =
  "937e396643c7a00b309824b0706a5a344623d2a67e103ab64c6785f1ed0db2bf";

const ADMIN = 8;
const VIEW = 64;
const SEND = 128;
const SERVERS = 36;
const PEOPLE = 26;

// ------------------------------------------------------------ random worlds
//
// Small random servers. The same seed builds the same shapes on every run (ids
// differ). Raw inserts, so it can make states the services would not: a missing
// @everyone, leftovers of removed members, a thread with no parent. It never
// truncates, so it can be called more than once on one database.

type Queryable = Pick<Pool, "query">;

interface AccessWorld {
  seed: number;
  serverId: string;
  ownerId: string;
  channels: { id: string; label: string }[];
}

interface AccessWorlds {
  userIds: string[];
  worlds: AccessWorld[];
}

/** mulberry32. */
function seeded(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ADMINISTRATOR = 8n;
const VIEW_CHANNEL = 64n;
const WORLD_PEOPLE = 14;

async function buildAccessWorlds(
  db: Queryable,
  firstSeed: number,
  count: number,
): Promise<AccessWorlds> {
  const id = async (sql: string, values: unknown[]): Promise<string> =>
    (await db.query<{ id: string }>(`${sql} RETURNING id`, values)).rows[0]!.id;

  const userIds: string[] = [];
  for (let i = 0; i < WORLD_PEOPLE; i++) {
    userIds.push(
      await id(
        `INSERT INTO users (clerk_id, username, discriminator, display_name)
         VALUES ('world_' || gen_random_uuid(), 'w' || substr(md5(random()::text), 1, 10), '0001', 'w')`,
        [],
      ),
    );
  }

  const worlds: AccessWorld[] = [];
  for (let seed = firstSeed; seed < firstSeed + count; seed++) {
    worlds.push(await buildWorld(db, id, userIds, seed));
  }
  return { userIds, worlds };
}

async function buildWorld(
  db: Queryable,
  id: (sql: string, values: unknown[]) => Promise<string>,
  userIds: string[],
  seed: number,
): Promise<AccessWorld> {
  const random = seeded(seed);
  const chance = (p: number) => random() < p;
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
  /** Any bits at all, with the two that decide visibility chosen on purpose. */
  const bits = (admin: number, view: number): string => {
    let value = BigInt(Math.floor(random() * 2 ** 40));
    value &= ~(ADMINISTRATOR | VIEW_CHANNEL);
    if (chance(admin)) value |= ADMINISTRATOR;
    if (chance(view)) value |= VIEW_CHANNEL;
    return value.toString();
  };

  const ownerId = pick(userIds);
  const serverId = await id(
    `INSERT INTO servers (name, owner_id, is_community_suspended) VALUES ($1, $2, $3)`,
    [`world ${seed}`, ownerId, chance(0.15)],
  );

  const everyone = chance(0.9)
    ? await id(
        `INSERT INTO roles (server_id, name, permissions, is_everyone, system_key)
         VALUES ($1, '@everyone', $2, TRUE, 'everyone')`,
        [serverId, bits(0.03, 0.6)],
      )
    : null;
  const roles: string[] = [];
  const roleCount = Math.floor(random() * 5);
  for (let r = 0; r < roleCount; r++) {
    roles.push(
      await id(
        `INSERT INTO roles (server_id, name, permissions, position) VALUES ($1, $2, $3, $4)`,
        [serverId, `r${r}`, bits(0.12, 0.35), r + 1],
      ),
    );
  }

  const members: string[] = [];
  for (const user of userIds) {
    if (!chance(user === ownerId ? 0.85 : 0.6)) continue;
    members.push(user);
    await db.query(
      `INSERT INTO server_members (server_id, user_id, role) VALUES ($1, $2, $3)`,
      [serverId, user, user === ownerId ? "owner" : "member"],
    );
    for (const role of roles) {
      if (chance(0.3)) {
        await db.query(
          `INSERT INTO member_roles (server_id, user_id, role_id) VALUES ($1, $2, $3)
           ON CONFLICT DO NOTHING`,
          [serverId, user, role],
        );
      }
    }
    // Timeouts must not change who can see.
    if (chance(0.08)) {
      await db.query(
        `INSERT INTO member_timeouts (server_id, user_id, expires_at)
         VALUES ($1, $2, NOW() + INTERVAL '1 hour')`,
        [serverId, user],
      );
    }
  }

  const channels: AccessWorld["channels"] = [];
  const overwrite = async (channelId: string, type: string, target: string) => {
    const side = () => (chance(0.5) ? VIEW_CHANNEL : 0n) | (chance(0.3) ? 128n : 0n);
    await db.query(
      `INSERT INTO channel_overwrites (channel_id, target_type, target_id, allow, deny)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
      [channelId, type, target, side().toString(), side().toString()],
    );
  };
  const addChannel = async (label: string, type: string, parentId: string | null) => {
    const channelId = await id(
      `INSERT INTO channels (server_id, name, type, parent_id, is_private)
       VALUES ($1, $2, $3, $4, $5)`,
      [serverId, label, type, parentId, chance(0.3)],
    );
    channels.push({ id: channelId, label: `${seed} ${label}` });
    if (everyone && chance(0.45)) await overwrite(channelId, "role", everyone);
    for (const role of roles) {
      if (chance(0.35)) await overwrite(channelId, "role", role);
    }
    // Members and non-members alike.
    for (const user of userIds) {
      if (chance(0.1)) await overwrite(channelId, "member", user);
    }
    return channelId;
  };

  const categories = [await addChannel("category", "category", null)];
  const parents: string[] = [];
  for (const [label, type] of [
    ["text", "text"],
    ["voice", "voice"],
    ["watch party", "watch_party"],
    ["forum", "forum"],
    ["twin a", "text"],
    ["twin b", "text"],
  ] as const) {
    parents.push(await addChannel(label, type, chance(0.5) ? pick(categories) : null));
  }
  for (let t = 0; t < 4; t++) {
    await addChannel(`thread ${t}`, "thread", chance(0.15) ? null : pick(parents));
  }
  // Deleting a parent leaves its threads and posts with none.
  if (chance(0.25)) {
    const gone = pick(parents);
    await db.query(`DELETE FROM channels WHERE id = $1`, [gone]);
    channels.splice(channels.findIndex((c) => c.id === gone), 1);
  }

  // Bans and removals, after their grants exist: what stays behind must not count.
  for (const user of members) {
    if (!chance(0.12)) continue;
    if (chance(0.5)) {
      await db.query(
        `INSERT INTO server_bans (server_id, user_id) VALUES ($1, $2)`,
        [serverId, user],
      );
      // A banned account that still has a member row: the function ignores bans.
      if (chance(0.3)) continue;
    }
    await db.query(`DELETE FROM server_members WHERE server_id = $1 AND user_id = $2`, [
      serverId,
      user,
    ]);
  }

  return { seed, serverId, ownerId, channels };
}

// Needs no database, so it cannot be skipped where one is missing.
describe("channel_viewable in schema.sql", () => {
  it("has not changed without serverChannelViewersSql being looked at", () => {
    const schema = readFileSync(new URL("../schema.sql", import.meta.url), "utf8");
    // Defined once, and nothing else redefines, alters or drops it.
    const statements = schema.match(/^\s*(CREATE|ALTER|DROP)\b[^;\n]*FUNCTION[^;\n]*\bchannel_viewable\b/gim);
    expect(statements).toHaveLength(1);
    const start = schema.indexOf("CREATE OR REPLACE FUNCTION channel_viewable(");
    const definition = schema.slice(start, schema.indexOf("\n$$;\n", start) + 5);
    expect(
      createHash("sha256").update(definition).digest("hex"),
      "channel_viewable (schema.sql) changed. Make the same change in serverChannelViewersSql " +
        "(services/channel-viewers.ts), add a case for it to the tests here, then update the hash.",
    ).toBe(CHANNEL_VIEWABLE_SHA256);
  });
});

describeDb("channel audience parity with channel_viewable", () => {
  const people: string[] = [];
  const serverIds: string[] = [];
  /** Every channel made, of any kind. */
  const channels: { id: string; serverId: string | null; label: string }[] = [];
  let strayThread: string;

  const insert = async (sql: string, values: unknown[]): Promise<string> =>
    (await getPool().query<{ id: string }>(sql, values)).rows[0]!.id;

  beforeAll(async () => {
    await initDb();
    await getPool().query(`TRUNCATE users RESTART IDENTITY CASCADE`);
    clearChannelAudienceCache();

    const random = seeded(20261227);
    const chance = (p: number) => random() < p;
    const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
    const bits = () =>
      (chance(0.06) ? ADMIN : 0) | (chance(0.45) ? VIEW : 0) | (chance(0.5) ? SEND : 0);
    const overwrite = () => {
      const allow = chance(0.45) ? VIEW : 0;
      const deny = chance(0.55) ? VIEW : 0;
      return { allow: allow | (chance(0.3) ? SEND : 0), deny };
    };

    for (let i = 0; i < PEOPLE; i++) {
      const user = await upsertUser({
        clerkId: `clerk_viewers_${i}`,
        displayName: `p${i}`,
        avatarUrl: null,
      });
      people.push(user.id);
    }

    const addChannel = async (
      serverId: string | null,
      label: string,
      type: string,
      options: { parentId?: string | null; kind?: string; isPrivate?: boolean } = {},
    ): Promise<string> => {
      const id = await insert(
        `INSERT INTO channels (server_id, name, type, parent_id, kind, is_private)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [serverId, label, type, options.parentId ?? null, options.kind ?? "server", options.isPrivate ?? false],
      );
      channels.push({ id, serverId, label });
      return id;
    };
    const addOverwrite = (channelId: string, type: string, target: string, o = overwrite()) =>
      getPool().query(
        `INSERT INTO channel_overwrites (channel_id, target_type, target_id, allow, deny)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
        [channelId, type, target, o.allow, o.deny],
      );

    let foreignRole: string | null = null;
    for (let s = 0; s < SERVERS; s++) {
      // The owner is a member of most servers and not of a few.
      const owner = pick(people);
      const serverId = await insert(
        `INSERT INTO servers (name, owner_id) VALUES ($1, $2) RETURNING id`,
        [`matrix ${s}`, owner],
      );
      serverIds.push(serverId);

      // Every ninth server has no @everyone role at all.
      const everyone =
        s % 9 === 8
          ? null
          : await insert(
              `INSERT INTO roles (server_id, name, permissions, is_everyone, system_key)
               VALUES ($1, '@everyone', $2, TRUE, 'everyone') RETURNING id`,
              [serverId, (chance(0.7) ? VIEW : 0) | SEND | (s === 4 ? ADMIN : 0)],
            );
      const roles: string[] = [];
      for (let r = 0; r < 5; r++) {
        roles.push(
          await insert(
            `INSERT INTO roles (server_id, name, permissions, position)
             VALUES ($1, $2, $3, $4) RETURNING id`,
            // Role 0 is always an administrator.
            [serverId, `r${r}`, r === 0 ? ADMIN : bits(), r + 1],
          ),
        );
      }

      const members = new Set<string>();
      for (const person of people) {
        if (person === owner ? s % 7 !== 6 : chance(0.65)) {
          members.add(person);
          await getPool().query(
            `INSERT INTO server_members (server_id, user_id, role) VALUES ($1, $2, $3)`,
            [serverId, person, person === owner ? "owner" : "member"],
          );
        }
      }
      for (const person of members) {
        if (chance(0.25)) continue; // member of no role
        for (let r = 0; r < roles.length; r++) {
          if (chance(r === 0 ? 0.05 : 0.3)) {
            await getPool().query(
              `INSERT INTO member_roles (server_id, user_id, role_id) VALUES ($1, $2, $3)`,
              [serverId, person, roles[r]],
            );
          }
        }
      }

      const category = await addChannel(serverId, `${s} category`, "category");
      const open = await addChannel(serverId, `${s} public`, "text", { parentId: category });
      const twin = await addChannel(serverId, `${s} public twin`, "voice");
      const locked = await addChannel(serverId, `${s} private`, "text", { isPrivate: true });
      const watch = await addChannel(serverId, `${s} watch party`, "watch_party", { parentId: category });
      const busy = await addChannel(serverId, `${s} busy`, "text");
      if (everyone) {
        await addOverwrite(locked, "role", everyone, { allow: 0, deny: VIEW });
        await addOverwrite(busy, "role", everyone);
        await addOverwrite(watch, "role", everyone);
        await addOverwrite(category, "role", everyone, { allow: 0, deny: VIEW });
      }
      for (const channel of [locked, busy, watch]) {
        for (const role of roles) {
          if (chance(0.6)) await addOverwrite(channel, "role", role);
        }
        for (const person of people) {
          // Members, and leftovers for people who are no longer members.
          if (chance(0.15)) await addOverwrite(channel, "member", person);
        }
      }
      // A former member who is still listed on the private channel.
      for (const person of people) {
        if (!members.has(person)) {
          await addOverwrite(locked, "member", person, { allow: VIEW, deny: 0 });
          await getPool().query(
            `INSERT INTO channel_members (channel_id, user_id) VALUES ($1, $2)`,
            [locked, person],
          );
          break;
        }
      }
      // An overwrite for a role of another server, and for one that is gone.
      if (foreignRole) await addOverwrite(busy, "role", foreignRole);
      await addOverwrite(open, "role", "00000000-0000-4000-8000-000000000000");
      foreignRole = roles[1]!;

      for (const [label, parentId] of [
        ["thread under public", open],
        ["thread under twin", twin],
        ["thread under private", locked],
        ["thread under busy", busy],
        ["orphaned thread", null],
      ] as const) {
        const thread = await addChannel(serverId, `${s} ${label}`, "thread", { parentId });
        // A thread's own rows must not count: the parent's do.
        if (everyone) await addOverwrite(thread, "role", everyone, { allow: VIEW, deny: 0 });
      }
    }

    // A trigger forbids holding @everyone as a role. The function skips it
    // there anyway, so the query has to as well.
    await getPool().query(`ALTER TABLE member_roles DISABLE TRIGGER member_roles_reject_everyone`);
    try {
      await getPool().query(
        `INSERT INTO member_roles (server_id, user_id, role_id)
         SELECT sm.server_id, sm.user_id, r.id
         FROM server_members sm
         JOIN roles r ON r.server_id = sm.server_id AND r.is_everyone
         ON CONFLICT DO NOTHING`,
      );
    } finally {
      await getPool().query(`ALTER TABLE member_roles ENABLE TRIGGER member_roles_reject_everyone`);
    }

    // Not reachable through the app: a thread whose parent is in another server.
    strayThread = await addChannel(serverIds[0]!, "stray thread", "thread", {
      parentId: channels.find((c) => c.label === "1 public")!.id,
    });

    for (const [kind, size] of [["dm", 2], ["group", 5]] as const) {
      const id = await addChannel(null, kind, "text", { kind });
      for (const person of people.slice(0, size)) {
        await getPool().query(
          `INSERT INTO channel_members (channel_id, user_id) VALUES ($1, $2)`,
          [id, person],
        );
      }
    }
    await getPool().query("ANALYZE");
  }, 120_000);

  afterAll(async () => {
    delete process.env.AUDIENCE_SET_QUERY;
    await closePool();
  });

  /** The rule, one call per person: what the set query has to equal. */
  async function expected(rule: "function" | "visibleSql"): Promise<Map<string, string[]>> {
    const serverRule =
      rule === "function"
        ? `sm.user_id IS NOT NULL AND channel_viewable(
             CASE WHEN c.type = 'thread' THEN c.parent_id ELSE c.id END, u.id)`
        : channelVisibleSql("u.id");
    const result = await getPool().query<{ channel_id: string; user_id: string }>(
      `SELECT c.id AS channel_id, u.id AS user_id
       FROM channels c
       CROSS JOIN users u
       LEFT JOIN server_members sm ON sm.server_id = c.server_id AND sm.user_id = u.id
       WHERE CASE WHEN c.kind = 'server' THEN ${serverRule}
             ELSE EXISTS (SELECT 1 FROM channel_members cm
                          WHERE cm.channel_id = c.id AND cm.user_id = u.id) END`,
    );
    const out = new Map<string, string[]>(channels.map((c) => [c.id, []]));
    for (const row of result.rows) out.get(row.channel_id)!.push(row.user_id);
    for (const ids of out.values()) ids.sort();
    // The one deliberate difference, and it is the narrower way round.
    out.set(strayThread, []);
    return out;
  }

  async function audiences(): Promise<Map<string, string[]>> {
    clearChannelAudienceCache();
    const out = new Map<string, string[]>();
    for (const channel of channels) {
      const audience = await getChannelAudience(channel.id);
      out.set(channel.id, [...(audience?.userIds ?? [])].sort());
    }
    return out;
  }

  function differences(got: Map<string, string[]>, want: Map<string, string[]>) {
    return channels
      .filter((c) => got.get(c.id)!.join() !== want.get(c.id)!.join())
      .map((c) => ({ channel: c.label, got: got.get(c.id), want: want.get(c.id) }));
  }

  it("gives every channel the audience channel_viewable gives", async () => {
    const want = await expected("function");
    // The matrix has to be able to tell answers apart.
    const sizes = [...want.values()].map((ids) => ids.length);
    expect(sizes.filter((n) => n === 0).length).toBeGreaterThan(20);
    expect(new Set(sizes).size).toBeGreaterThan(12);
    expect(differences(await audiences(), want)).toEqual([]);
  }, 60_000);

  it("agrees with channelVisibleSql, with the flag on and off", async () => {
    const want = await expected("visibleSql");
    expect(differences(await audiences(), want)).toEqual([]);
    process.env.AUDIENCE_SET_QUERY = "false";
    try {
      // Off is the old query, which follows a parent into another server.
      const old = await audiences();
      old.set(strayThread, []);
      expect(differences(old, want)).toEqual([]);
    } finally {
      delete process.env.AUDIENCE_SET_QUERY;
    }
  }, 60_000);

  it("gives a channel list change the viewers of any channel named", async () => {
    const want = await expected("function");
    const random = seeded(7);
    const rows = await getPool().query<{ id: string; parent_id: string | null; type: string }>(
      `SELECT id, parent_id, type FROM channels WHERE kind = 'server'`,
    );
    for (const serverId of serverIds) {
      const own = channels.filter((c) => c.serverId === serverId).map((c) => c.id);
      const members = (
        await getPool().query<{ user_id: string }>(
          `SELECT user_id FROM server_members WHERE server_id = $1`,
          [serverId],
        )
      ).rows.map((row) => row.user_id).sort();
      const other = channels.find((c) => c.serverId && c.serverId !== serverId)!.id;
      const subsets = [
        own,
        [own[0]!], // the category
        ...Array.from({ length: 4 }, () => [
          ...own.filter(() => random() < 0.2),
          other, // another server's channel counts for nobody
        ]),
      ];
      for (const [index, named] of subsets.entries()) {
        const carries = index < 2 || random() < 0.5;
        const asked = new Set(
          rows.rows
            .filter(
              (c) =>
                own.includes(c.id) &&
                (named.includes(c.id) ||
                  (carries && c.type !== "thread" && named.includes(c.parent_id ?? ""))),
            )
            .map((c) => c.id),
        );
        const viewers = [...new Set([...asked].flatMap((id) => want.get(id)!))].sort();
        const got = await readChannelsUpdateAudience(serverId, named, carries);
        expect([...got.memberIds].sort()).toEqual(members);
        expect([...got.viewerIds].sort()).toEqual(viewers);
      }
    }
  }, 60_000);

  /**
   * Many small servers with random everything, each channel against every
   * member. CI runs 40; `PARITY_WORLDS=2000` is the long run, and
   * `PARITY_SEED` moves it to other servers.
   */
  it("agrees with channel_viewable on random worlds", async () => {
    const count = Number(process.env.PARITY_WORLDS ?? 40);
    const first = Number(process.env.PARITY_SEED ?? 1);
    const { worlds } = await buildAccessWorlds(getPool(), first, count);
    let allowed = 0;
    let refused = 0;
    for (const world of worlds) {
      clearChannelAudienceCache();
      const rows = (
        await getPool().query<{ channel_id: string; user_id: string; sees: boolean }>(
          `SELECT c.id AS channel_id, sm.user_id,
                  COALESCE(channel_viewable(
                    CASE WHEN c.type = 'thread' THEN c.parent_id ELSE c.id END, sm.user_id), FALSE) AS sees
           FROM channels c
           JOIN server_members sm ON sm.server_id = c.server_id
           WHERE c.server_id = $1`,
          [world.serverId],
        )
      ).rows;
      const viewers = new Set<string>();
      for (const channel of world.channels) {
        const own = rows.filter((row) => row.channel_id === channel.id);
        const want = own.filter((row) => row.sees).map((row) => row.user_id).sort();
        allowed += want.length;
        refused += own.length - want.length;
        for (const id of want) viewers.add(id);
        const audience = await getChannelAudience(channel.id);
        expect([channel.label, [...(audience?.userIds ?? [])].sort()]).toEqual([channel.label, want]);
      }
      const change = await readChannelsUpdateAudience(
        world.serverId,
        world.channels.map((c) => c.id),
        false,
      );
      expect([world.seed, [...change.viewerIds].sort()]).toEqual([world.seed, [...viewers].sort()]);
    }
    process.stdout.write(
      `parity: ${count} worlds from seed ${first}, ${allowed + refused} channel/member comparisons ` +
        `(${allowed} allowed, ${refused} refused)\n`,
    );
    // Both answers have to be common, or the run proves little.
    expect(allowed).toBeGreaterThan(count * 10);
    expect(refused).toBeGreaterThan(count * 10);
  }, Math.max(60_000, Number(process.env.PARITY_WORLDS ?? 0) * 500));

  // -------------------------------------------------------------- failure

  /** Stands in for the audience statement only; everything else runs. */
  function interceptAudienceQueries(
    handle: (run: () => Promise<unknown>) => Promise<unknown>,
  ) {
    const pool = getPool();
    const real = pool.query.bind(pool) as (...args: unknown[]) => Promise<unknown>;
    return vi.spyOn(pool, "query").mockImplementation(((...args: unknown[]) => {
      const text = String(args[0]);
      return /AS (user_ids|viewer_ids)\b/.test(text) ? handle(() => real(...args)) : real(...args);
    }) as never);
  }

  /** A public channel with a member in it, made through the services. */
  async function room() {
    const make = (name: string) =>
      upsertUser({ clerkId: `clerk_${name}_${Math.random()}`, displayName: name, avatarUrl: null });
    const owner = await make("owner");
    const member = await make("member");
    const created = await createServer("Room", owner.id);
    const serverId = created.server.id;
    await getPool().query(
      `INSERT INTO server_members (server_id, user_id, role) VALUES ($1, $2, 'member')`,
      [serverId, member.id],
    );
    const channelId = created.channels.find((c) => c.type === "text")!.id;
    clearChannelAudienceCache();
    return { serverId, channelId, owner: owner.id, member: member.id };
  }

  const timeout = () => Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" });

  it("answers nobody at all when the query fails, and keeps nothing", async () => {
    const { serverId, channelId, member } = await room();
    expect((await getChannelAudience(channelId))!.has(member)).toBe(true);
    // Take the member out, expire what was cached, and fail the next read.
    await getPool().query(`DELETE FROM server_members WHERE server_id = $1 AND user_id = $2`, [serverId, member]);
    const later = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 10_000);
    const spy = interceptAudienceQueries(() => Promise.reject(timeout()));
    try {
      // It rejects. There is no older list and no wider one to fall back on.
      await expect(getChannelAudience(channelId)).rejects.toThrow("statement timeout");
      await expect(getChannelAudience(channelId)).rejects.toThrow("statement timeout");
      await expect(readChannelsUpdateAudience(serverId, [channelId], false)).rejects.toThrow("statement timeout");
      expect(spy.mock.calls.filter((c) => /AS user_ids/.test(String(c[0])))).toHaveLength(2);
      spy.mockRestore();
      // Still later than the old entry's life: it has to be read again.
      expect((await getChannelAudience(channelId))!.has(member)).toBe(false);
    } finally {
      spy.mockRestore();
      later.mockRestore();
    }
  });

  // ---------------------------------------------------------- concurrency

  const revocations = ["leaving the server", "a member deny on the channel"] as const;
  // "false" is the query main runs, so both sides are held to the same order.
  it.each(["false", "true"].flatMap((flag) => revocations.map((how) => [flag, how] as const)))(
    "with the flag %s, never caches a list read before %s",
    async (flag, how) => {
      process.env.AUDIENCE_SET_QUERY = flag;
      const { serverId, channelId, member } = await room();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let ran!: () => void;
      const read = new Promise<void>((resolve) => (ran = resolve));
      let held = false;
      const spy = interceptAudienceQueries(async (run) => {
        const rows = await run();
        if (!held) {
          held = true;
          ran();
          await gate;
        }
        return rows;
      });
      try {
        const before = getChannelAudience(channelId);
        await read; // it has the old rows now
        if (how === "leaving the server") {
          await leaveServer(serverId, member);
        } else {
          await upsertChannelOverwrite(channelId, serverId, "member", member, 0n, 64n);
        }
        release();
        // What the waiting caller itself gets is the cache's business (today the
        // list of the moment it asked). What must hold: nobody after it does.
        await before;
        expect((await getChannelAudience(channelId))!.has(member)).toBe(false);
      } finally {
        release();
        spy.mockRestore();
        delete process.env.AUDIENCE_SET_QUERY;
      }
    },
  );
});
