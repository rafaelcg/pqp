import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Randomised comparison of message search against the statement it replaced,
 * over small generated worlds. Seeds are fixed, so a failure reproduces. The
 * old statement is what the two rollback flags send, read through their
 * environment defaults.
 *
 * For a longer local run: `SEARCH_SQL_SEEDS=100 SEARCH_SQL_SEED_START=1000`.
 *
 * The second half breaks the statement on purpose and requires the comparison
 * to notice, so a generator that stopped producing some shape fails here
 * instead of passing quietly.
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
const { decodeSearchCursor, searchMessages } = await import("./search.js");
const { Permission } = await import("@pqp/shared");

type Filters = NonNullable<Parameters<typeof searchMessages>[5]>;

const SEEDS = Number(process.env.SEARCH_SQL_SEEDS ?? 3);
const SEED_START = Number(process.env.SEARCH_SQL_SEED_START ?? 1);
/** Small, so most searches have several pages. */
const PAGE = 3;
/** A broken cursor may never end. */
const MAX_PAGES = 40;

const BODIES = [
  "mapa novo",
  "os mapas da partida",
  "jogando hoje",
  "vamos jogar amanhã",
  "a ação começou",
  "as ações de hoje",
  "game tonight",
  "the game is running",
  "we run at night",
  "tonight we game",
  "pizza e cerveja",
  "so cerveja",
  "café com leite",
  "cafe sem leite",
  "mensagem importante https://pqp.gg/mapa",
  "mensagens antigas do mapa",
  "nada a ver",
  "de que o",
  "**mapa** _novo_",
  "game, game, game",
];

const QUERIES = [
  "mapa",
  "mapas",
  "jogar",
  "ação",
  "acao",
  "game",
  "runs",
  "cafe",
  "café",
  "mensagem",
  "game tonight",
  '"game tonight"',
  "game -tonight",
  "pizza or cerveja",
  "the",
  "de que o",
  "!!!",
  "'",
  "-",
  "game & | ( ) :*",
  "palavraausente",
];

/** Either side of midnight, at the two offsets the filters use. */
const TIMES = [
  "2026-10-10T12:00:00.000000Z",
  "2026-10-10T23:59:59.999999Z",
  "2026-10-11T00:00:00.000000Z",
  "2026-10-11T02:59:59.999999Z",
  "2026-10-11T03:00:00.000000Z",
  "2026-10-12T12:00:00.000123Z",
  "2026-10-12T12:00:00.000456Z",
];

interface World {
  seed: number;
  serverIds: string[];
  channelIds: string[];
  userIds: string[];
  outsider: string;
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
  const user = async (name: string) =>
    (await upsertUser({ clerkId: `clerk_search_${name}`, displayName: name, avatarUrl: null })).id;

  const userIds: string[] = [];
  for (let i = 0; i < 6; i++) userIds.push(await user(`s${seed}_${i}`));
  const outsider = await user(`s${seed}_outsider`);
  const world: World = { seed, serverIds: [], channelIds: [], userIds, outsider };

  const view = Permission.VIEW_CHANNEL.toString();
  for (let s = 0; s < 2; s++) {
    const owner = userIds[s]!;
    const serverId = (await createServer(`s${seed}_${s}`, owner)).server.id;
    world.serverIds.push(serverId);
    for (const id of userIds) {
      if (id === owner || !r.chance(0.8)) continue;
      await db.query(`INSERT INTO server_members (server_id,user_id,role) VALUES ($1,$2,'member')`, [
        serverId,
        id,
      ]);
    }
    const everyone = await one(`SELECT id FROM roles WHERE server_id=$1 AND is_everyone`, [serverId]);
    const channels = (
      await db.query<{ id: string }>(`SELECT id FROM channels WHERE server_id=$1 AND type='text'`, [
        serverId,
      ])
    ).rows.map((row) => row.id);
    const add = async (type: string, parent: string | null, name: string) =>
      one(
        `INSERT INTO channels (server_id,name,type,kind,parent_id,position)
         VALUES ($1,$2,$3,'server',$4,9) RETURNING id`,
        [serverId, name, type, parent],
      );
    const hidden = await add("text", null, "hidden");
    const open = await add("text", null, "open");
    const forum = await add("forum", null, "forum");
    channels.push(hidden, open);
    await db.query(
      `INSERT INTO channel_overwrites (channel_id,target_type,target_id,allow,deny)
       VALUES ($1,'role',$2,0,$3)`,
      [hidden, everyone, view],
    );
    for (const id of r.some(userIds, 0.3)) {
      await db.query(
        `INSERT INTO channel_overwrites (channel_id,target_type,target_id,allow,deny)
         VALUES ($1,'member',$2,$3,0)`,
        [hidden, id, view],
      );
    }
    channels.push(await add("thread", open, "thread-open"));
    channels.push(await add("thread", hidden, "thread-hidden"));
    channels.push(await add("thread", null, "thread-orphan"));
    for (let i = 0; i < 2; i++) {
      const post = await add("thread", forum, `post-${i}`);
      await db.query(
        `INSERT INTO forum_posts (channel_id,forum_id,author_id,published_at) VALUES ($1,$2,$3,now())`,
        [post, forum, r.pick(userIds)],
      );
      channels.push(post);
    }
    world.channelIds.push(...channels);
  }

  const dm = await one(
    `INSERT INTO channels (server_id,name,type,kind) VALUES (NULL,'dm','text','dm') RETURNING id`,
    [],
  );
  for (const id of userIds.slice(0, 2)) {
    await db.query(`INSERT INTO channel_members (channel_id,user_id) VALUES ($1,$2)`, [dm, id]);
  }
  world.channelIds.push(dm);

  for (const id of userIds) {
    for (const other of r.some(userIds, 0.15)) {
      if (other === id) continue;
      await db.query(
        `INSERT INTO user_blocks (user_id,blocked_user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
        [id, other],
      );
    }
  }

  let n = 0;
  for (const channel of world.channelIds) {
    const count = 6 + r.int(14);
    for (let i = 0; i < count; i++) {
      // Few bodies and few instants, so ranks and timestamps tie.
      const id = await one(
        `INSERT INTO messages (id,channel_id,author_id,body,created_at)
         VALUES (md5($1)::uuid,$2,$3,$4,$5) RETURNING id`,
        [`${seed}:${n++}`, channel, r.pick(userIds), r.pick(BODIES), r.pick(TIMES)],
      );
      for (const mentioned of r.some(userIds, 0.12)) {
        await db.query(`INSERT INTO message_mentions (message_id,user_id) VALUES ($1,$2)`, [
          id,
          mentioned,
        ]);
      }
      if (r.chance(0.2)) {
        await db.query(
          `INSERT INTO message_attachments
             (message_id,channel_id,uploader_id,storage_key,filename,content_type,byte_size)
           VALUES ($1,$2,$3,$5,'f',$4,1)`,
          [id, channel, userIds[0], r.pick(["image/png", "image/webp", "application/pdf"]), id],
        );
      }
      if (r.chance(0.08)) await db.query(`DELETE FROM messages WHERE id=$1`, [id]);
    }
  }
  // A deleted account takes its messages with it.
  await db.query(`DELETE FROM users WHERE id=$1`, [userIds[5]]);
  world.userIds = userIds.slice(0, 5);
  return world;
}

interface Case {
  label: string;
  serverId: string;
  viewer: string;
  query: string;
  filters: Filters;
}

function casesFor(world: World): Case[] {
  const r = random(world.seed + 7919);
  const out: Case[] = [];
  for (const serverId of world.serverIds) {
    const push = (viewer: string, query: string, filters: Filters) =>
      out.push({
        label: `seed ${world.seed} ${query} ${JSON.stringify(filters)}`,
        serverId,
        viewer,
        query,
        filters,
      });
    const viewers = world.userIds.slice(0, 3);
    for (const query of QUERIES) push(r.pick(viewers), query, {});
    for (const query of ["mapa", "game", "game -tonight"]) {
      for (const viewer of viewers) {
        push(viewer, query, {});
        push(viewer, query, { channelId: r.pick(world.channelIds) });
        push(viewer, query, { authorId: r.pick(world.userIds) });
        push(viewer, query, { mentionsId: r.pick(world.userIds) });
        push(viewer, query, { has: r.pick(["link", "image", "file"] as const) });
        push(viewer, query, { since: "2026-10-11" });
        push(viewer, query, { until: "2026-10-11" });
        push(viewer, query, { since: "2026-10-11", until: "2026-10-12", tz: -180 });
      }
    }
    // Every channel by name once, so a thread's parent is always among them.
    for (const channelId of world.channelIds) push(viewers[0]!, "mapa or game", { channelId });
    for (const has of ["link", "image", "file"] as const) push(viewers[0]!, "mapa or game", { has });
    for (const mentionsId of world.userIds) push(viewers[0]!, "mapa or game", { mentionsId });
    push(world.outsider, "mapa", {});
  }
  return out;
}

/** Every page of one search, following the cursor to the end. */
async function allPages(c: Case): Promise<string> {
  const pages: unknown[] = [];
  let cursor: ReturnType<typeof decodeSearchCursor> = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = await searchMessages(
      c.serverId,
      c.viewer,
      c.query,
      PAGE,
      cursor ?? undefined,
      c.filters,
    );
    pages.push(result);
    if (!result.nextCursor) break;
    cursor = decodeSearchCursor(result.nextCursor);
  }
  return JSON.stringify(pages);
}

/** Runs `fn` with main's statement, through the flags' environment defaults. */
async function withPrevious<T>(fn: () => Promise<T>): Promise<T> {
  process.env.SEARCH_PREVIOUS_SQL = "true";
  process.env.CHANNEL_ACCESS_PREVIOUS_SQL = "true";
  try {
    return await fn();
  } finally {
    delete process.env.SEARCH_PREVIOUS_SQL;
    delete process.env.CHANNEL_ACCESS_PREVIOUS_SQL;
  }
}

/** Runs `fn` with every statement rewritten on its way to Postgres. */
async function withStatement<T>(
  edit: (sql: string) => string,
  fn: () => Promise<T>,
): Promise<{ value: T; edited: boolean }> {
  const pool = getPool();
  const send = pool.query.bind(pool) as (sql: string, params?: unknown[]) => Promise<unknown>;
  let edited = false;
  const spy = vi.spyOn(pool, "query").mockImplementation(((sql: string, params?: unknown[]) => {
    const next = edit(sql);
    edited ||= next !== sql;
    return send(next, params);
  }) as never);
  try {
    return { value: await fn(), edited };
  } finally {
    spy.mockRestore();
  }
}

const replace = (pattern: string | RegExp, replacement: string) => (sql: string) =>
  sql.replace(pattern, () => replacement);

/** Wrong statements, one plausible mistake each. Every one must be caught. */
const BROKEN: Record<string, (sql: string) => string> = {
  "the words are not matched": replace("m.search_tsv @@ pqp_search_query($3)", "TRUE"),
  "only the Portuguese half matches": replace(
    "m.search_tsv @@ pqp_search_query($3)",
    "m.search_tsv @@ websearch_to_tsquery('pqp_pt', pqp_pt_plurals($3))",
  ),
  "quotes and minus are ignored": replace(
    "m.search_tsv @@ pqp_search_query($3)",
    "m.search_tsv @@ (plainto_tsquery('pqp_pt', $3) || plainto_tsquery('pqp_en', $3))",
  ),
  "hidden channels are searched": (sql) => sql.replace(channelVisibleSql("$2"), "TRUE"),
  "other servers are searched": replace("c.server_id = $1", "$1::uuid IS NOT NULL"),
  "the page boundary row repeats": replace("< ($7::real", "<= ($7::real"),
  "ties are broken the other way": replace("m.id DESC\n       LIMIT", "m.id ASC\n       LIMIT"),
  "a channel filter drops its threads": replace(/OR \(c\.type = 'thread' AND c\.parent_id = \$\d+::uuid\)/, ""),
  // A dropped filter still has to name its parameter, or Postgres refuses the
  // statement instead of answering it wrongly.
  "the author filter is dropped": (sql) =>
    sql.replace(/m\.author_id = (\$\d+)::uuid/, "$1::uuid IS NOT NULL"),
  "any mention counts": (sql) =>
    sql.replace(/mm\.user_id = (\$\d+)::uuid/, "$1::uuid IS NOT NULL"),
  "the channel filter is dropped": (sql) =>
    sql.replace(/\(m\.channel_id = (\$\d+)::uuid/, "($1::uuid IS NOT NULL"),
  "the since filter is dropped": replace("m.created_at >= ", "'infinity'::timestamptz >= "),
  "the until filter is dropped": replace("m.created_at < (", "'-infinity'::timestamptz < ("),
  "the link filter is dropped": replace("m.body ~* 'https?://'", "TRUE"),
  "files include images": replace("a.content_type NOT LIKE 'image/%'", "TRUE"),
  "until includes its own midnight": replace("m.created_at < (", "m.created_at <= ("),
  "images include every file": replace("LIKE 'image/%'", "LIKE '%'"),
};

describeDb("message search, random worlds", () => {
  const worlds: World[] = [];
  let cases: Case[] = [];
  const before: string[] = [];

  beforeAll(async () => {
    await initDb();
    await getPool().query(`TRUNCATE users RESTART IDENTITY CASCADE`);
    for (let seed = SEED_START; seed < SEED_START + SEEDS; seed++) {
      worlds.push(await build(seed));
    }
    cases = worlds.flatMap(casesFor);
    await withPrevious(async () => {
      for (const c of cases) before.push(await allPages(c));
    });
  }, 60_000 + SEEDS * 20_000);

  afterAll(async () => {
    await closePool();
  });

  it("generates searches that find things, across several pages", () => {
    const parsed = before.map((raw) => JSON.parse(raw) as { results: unknown[] }[]);
    expect(parsed.filter((pages) => pages[0]!.results.length > 0).length).toBeGreaterThan(
      cases.length / 3,
    );
    expect(parsed.filter((pages) => pages.length > 2).length).toBeGreaterThan(SEEDS * 20);
    expect(parsed.some((pages) => pages.length === MAX_PAGES)).toBe(false);
  });

  it("sends a different statement with the rollback on", async () => {
    const statements: string[] = [];
    const record = (sql: string) => (statements.push(sql), sql);
    await withStatement(record, () => allPages(cases[0]!));
    await withPrevious(() => withStatement(record, () => allPages(cases[0]!)));
    expect(statements[0]).toContain("m.search_tsv @@ pqp_search_query($3)");
    expect(statements.at(-1)).toContain("m.search_tsv @@ q.query");
    expect(statements.at(-1)).toContain("channels eff");
    process.env.CHANNEL_ACCESS_PREVIOUS_SQL = "true";
    try {
      statements.length = 0;
      await withStatement(record, () => allPages(cases[0]!));
      expect(statements[0]).toContain("m.search_tsv @@ q.query");
    } finally {
      delete process.env.CHANNEL_ACCESS_PREVIOUS_SQL;
    }
  });

  it("answers every search, on every page, as the previous statement did", async () => {
    for (const [i, c] of cases.entries()) {
      expect([c.label, await allPages(c)]).toEqual([c.label, before[i]]);
    }
  }, 60_000 + SEEDS * 20_000);

  it.each(Object.entries(BROKEN))(
    "catches a statement where %s",
    async (_name, broken) => {
      let touched = false;
      let caught = false;
      for (const [i, c] of cases.entries()) {
        const { value, edited } = await withStatement(broken, () => allPages(c));
        touched ||= edited;
        if (value !== before[i]) {
          caught = true;
          break;
        }
      }
      expect({ touched, caught }).toEqual({ touched: true, caught: true });
    },
    60_000 + SEEDS * 20_000,
  );
});
