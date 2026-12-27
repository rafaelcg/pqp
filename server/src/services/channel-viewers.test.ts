import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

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
const { channelVisibleSql, upsertUser } = await import("./users.js");
const {
  clearChannelAudienceCache,
  getChannelAudience,
  readChannelsUpdateAudience,
} = await import("./servers.js");

/** `channel_viewable`'s body. See the test that reads it. */
const CHANNEL_VIEWABLE_SHA256 =
  "cb3c1b83f9ba9b2529c32535755d366d34990d412a1f341e077fbe6fc7aa7b49";

const ADMIN = 8;
const VIEW = 64;
const SEND = 128;
const SERVERS = 36;
const PEOPLE = 26;

/** mulberry32: the same matrix on every run. */
function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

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

  it("channel_viewable has not changed under the set query", async () => {
    const result = await getPool().query<{ prosrc: string }>(
      `SELECT prosrc FROM pg_proc WHERE oid = 'channel_viewable(uuid, uuid)'::regprocedure`,
    );
    const hash = createHash("sha256").update(result.rows[0]!.prosrc).digest("hex");
    expect(
      hash,
      "channel_viewable (schema.sql) changed. Make the same change in serverChannelViewersSql " +
        "(services/channel-viewers.ts), add a case for it to the matrix above, then update the hash.",
    ).toBe(CHANNEL_VIEWABLE_SHA256);
  });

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
});
