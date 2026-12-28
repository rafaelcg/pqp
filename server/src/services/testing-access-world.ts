/**
 * Small random servers for tests that compare two ways of answering "who may
 * see this channel". The same seed builds the same shapes on every run (ids
 * differ). Raw inserts, so it can make states the services would not: a
 * missing @everyone, leftovers of removed members, a thread with no parent.
 * It never truncates, so it can be called more than once on one database.
 */

interface Queryable {
  query(sql: string, values?: unknown[]): Promise<{ rows: any[] }>;
}

export interface AccessWorld {
  seed: number;
  serverId: string;
  ownerId: string;
  channels: { id: string; label: string }[];
}

export interface AccessWorlds {
  userIds: string[];
  worlds: AccessWorld[];
}

/** mulberry32. */
export function seeded(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ADMINISTRATOR = 8n;
const VIEW_CHANNEL = 64n;
const PEOPLE = 14;

export async function buildAccessWorlds(
  db: Queryable,
  firstSeed: number,
  count: number,
): Promise<AccessWorlds> {
  const id = async (sql: string, values: unknown[]): Promise<string> =>
    (await db.query(`${sql} RETURNING id`, values)).rows[0].id;

  const userIds: string[] = [];
  for (let i = 0; i < PEOPLE; i++) {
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
