import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Permission,
  YEAR_RECAP_GENRE_RULES,
  yearRecapConfigSchema,
  yearRecapSchema,
  type YearRecap,
} from "@pqp/shared";

/**
 * The Retrospectiva against a real Postgres, flags set as rows after
 * `startFeatureFlags()`, the way production sets them (CLAUDE.md pitfall 12).
 *
 * What is pinned:
 *  - THE NUMBERS: the São Paulo year at both edges, threads folded into their
 *    channel, one evening of restarts as one party, nothing a server wrote;
 *  - WHO AND WHAT STAYS GONE: a block in either direction, a closed
 *    conversation, a deleted message, a server left, a channel lost;
 *  - A FINISHED YEAR DOES NOT MOVE: saved once, the same after messages are
 *    pruned, counted again only for a newer version, and carrying no words;
 *  - SAYING NO: hides it, deletes the saved year, stops every count, and does
 *    not cost the other person in the call their minute;
 *  - WHO MAY OPEN IT: the flag, the season, a server's override, characters.
 */

const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;
if (DATABASE_URL) {
  process.env.DATABASE_URL = DATABASE_URL;
}
delete process.env.YEAR_RECAP;

const stubs = vi.hoisted(() => ({
  actor: null as { id: string; clerk_id: string; is_character?: boolean } | null,
  /** The admission queue never gets to us. */
  busy: false,
}));
vi.mock("../lib/admission.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../lib/admission.js")>();
  return {
    ...real,
    createAdmissionGate: (options: Parameters<typeof real.createAdmissionGate>[0]) => {
      const gate = real.createAdmissionGate(options);
      const run = (...args: Parameters<typeof gate.run>) =>
        stubs.busy ? Promise.resolve(undefined) : gate.run(...args);
      return { ...gate, run };
    },
  };
});
vi.mock("../auth/clerk.js", () => ({
  DEV_AUTH_TOKEN: "dev-local-token",
  isDevAuthBypassEnabled: () => false,
  assertAuthConfig: () => {},
  invalidateUserCache: () => {},
  clearAuthCaches: () => {},
  forgetAuthUser: () => {},
  deleteClerkUser: async () => {},
  evictUserAcrossCluster: async () => {},
  resolveAuthUser: async () => (stubs.actor ? { user: stubs.actor } : null),
  resolveAuthSession: async () =>
    stubs.actor ? { user: stubs.actor, ageGate: "passed" as const } : null,
  verifyAuthHeader: async () => null,
}));

const { handleApi, resetApiRateLimits } = await import("../api/index.js");
const { getPool, initDb, closePool } = await import("../db.js");
const { upsertUser } = await import("./users.js");
const { blockUser } = await import("./blocks.js");
const { createServer: createHall } = await import("./servers.js");
const { buildPersonalExport } = await import("./account.js");
const { createUserStatsRecorder } = await import("./user-stats.js");
const { resetReadCacheForTests } = await import("../lib/read-cache.js");
const { resetFeatureFlagsForTests, setGlobalFlag, setServerFlagOverride, startFeatureFlags } =
  await import("../lib/flags.js");
const { getYearRecap, getYearRecapConfig, setYearRecapOptedOut, yearRecapMetrics } = await import(
  "./year-recap.js"
);

type Person = { id: string; clerk_id: string; is_character: boolean };

/** Mid-January: the year has ended and its numbers are saved. */
const JANUARY = new Date("2027-01-10T15:00:00Z");
/** Late December: still running. */
const DECEMBER = new Date("2026-12-20T15:00:00Z");

describeDb("the Retrospectiva", () => {
  let http: Server;
  let baseUrl: string;
  let duda: Person;
  let bia: Person;
  let zeca: Person;
  let mesa: string;
  let geral: string;

  const sql = <T extends object>(text: string, params: unknown[] = []) =>
    getPool().query<T>(text, params).then((result) => result.rows);
  const insertId = async (text: string, params: unknown[]) =>
    (await sql<{ id: string }>(`${text} RETURNING id`, params))[0]!.id;

  async function person(name: string): Promise<Person> {
    const user = (await upsertUser({ clerkId: `yr-${name}`, displayName: name, avatarUrl: null })) as Person;
    await sql(`UPDATE users SET created_at = '2026-08-14T20:00:00Z' WHERE id = $1`, [user.id]);
    return user;
  }
  async function server(name: string, members: Person[]): Promise<string> {
    // Through the product, so @everyone exists and channels are visible the real way.
    const { server: created } = await createHall(name, bia.id);
    for (const member of members.filter((candidate) => candidate.id !== bia.id)) {
      await sql(
        `INSERT INTO server_members (server_id, user_id, role) VALUES ($1, $2, 'member')`,
        [created.id, member.id],
      );
    }
    return created.id;
  }
  const channel = (serverId: string, name: string, type = "text", parent: string | null = null) =>
    insertId(
      `INSERT INTO channels (server_id, name, type, parent_id) VALUES ($1, $2, $3, $4)`,
      [serverId, name, type, parent],
    );
  /** `count` messages a second apart, starting at `at`. */
  async function say(
    channelId: string,
    author: Person,
    at: string,
    count = 1,
    body = "oi",
    systemKind: string | null = null,
  ): Promise<void> {
    await sql(
      `INSERT INTO messages (channel_id, author_id, body, created_at, system_kind)
       SELECT $1, $2, $3, $4::timestamptz + n * interval '1 second', $6
         FROM generate_series(0, $5::int - 1) AS n`,
      [channelId, author.id, body, at, count, systemKind],
    );
  }
  async function conversation(a: Person, b: Person): Promise<string> {
    const id = await insertId(`INSERT INTO channels (server_id, name, type, kind) VALUES (NULL, 'dm', 'text', 'dm') `, []);
    await sql(`INSERT INTO channel_members (channel_id, user_id) VALUES ($1, $2), ($1, $3)`, [id, a.id, b.id]);
    await sql(
      `INSERT INTO dm_pairs (low_user_id, high_user_id, channel_id)
       VALUES (LEAST($1::uuid, $2::uuid), GREATEST($1::uuid, $2::uuid), $3)`,
      [a.id, b.id, id],
    );
    return id;
  }
  const day = (who: Person, date: string, voice: number, share = 0, music = 0) =>
    sql(
      `INSERT INTO user_daily_stats (user_id, day, voice_seconds, share_seconds, music_queued)
       VALUES ($1, $2, $3, $4, $5)`,
      [who.id, date, voice, share, music],
    );
  const party = (channelId: string, title: string, live: string, ended: string | null, host = bia) =>
    insertId(
      `INSERT INTO channel_sessions
         (channel_id, server_id, title, starts_at, status, created_by, host_user_id, went_live_at, ended_at)
       SELECT $1, server_id, $2, $3, $5, $6, $6, $3, $4 FROM channels WHERE id = $1`,
      [channelId, title, live, ended, ended ? "ended" : "live", host.id],
    );
  async function watched(who: Person, channelId: string, at: string, peak = 0): Promise<void> {
    const ms = new Date(at).getTime();
    await sql(
      `INSERT INTO user_watch_parties (user_id, channel_id, started_at_ms, first_seen_at)
       VALUES ($1, $2, $3, $4)`,
      [who.id, channelId, ms, at],
    );
    if (peak > 0) {
      await sql(
        `INSERT INTO hls_session_viewer_stats (channel_id, started_at_ms, peak_viewers, unique_viewers)
         VALUES ($1, $2, $3, $3) ON CONFLICT DO NOTHING`,
        [channelId, ms, peak],
      );
    }
  }
  /** What a person sees, already checked against the contract every client reads. */
  async function open(who: Person, now = JANUARY): Promise<YearRecap> {
    resetReadCacheForTests();
    return yearRecapSchema.parse(await getYearRecap(who, now));
  }

  async function call(as: Person, method: string, path: string, body?: unknown) {
    stubs.actor = as;
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        Authorization: "Bearer session",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  }

  beforeAll(async () => {
    await initDb();
    http = createServer((req, res) => {
      void handleApi(req, res, new URL(req.url ?? "/", "http://localhost").pathname);
    });
    await new Promise<void>((done) => http.listen(0, done));
    baseUrl = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise<void>((done) => http.close(() => done()));
    resetFeatureFlagsForTests();
    await closePool();
  });
  beforeEach(async () => {
    resetApiRateLimits();
    resetFeatureFlagsForTests();
    await sql(
      `TRUNCATE users, year_recap_baselines, user_watch_parties, feature_flags,
                feature_flag_overrides, feature_flag_audit RESTART IDENTITY CASCADE`,
    );
    duda = await person("Duda");
    bia = await person("Bia");
    zeca = await person("Zeca");
    mesa = await server("Mesa", [bia, duda, zeca]);
    geral = await channel(mesa, "geral");
    await startFeatureFlags();
    await setGlobalFlag("year_recap", true, { kind: "dashboard" });
  });
  afterEach(() => {
    stubs.actor = null;
    stubs.busy = false;
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  describe("the numbers", () => {
    it("tells a whole year", async () => {
      await say(geral, duda, "2026-08-15T00:40:00Z", 1, "**cheguei**, alguém na call?");
      // 23h in São Paulo.
      await say(geral, duda, "2026-11-02T02:00:00Z", 60);
      await day(duda, "2026-10-13", 3600);
      await day(duda, "2026-12-01", 2 * 3600, 1800, 7);
      await day(bia, "2026-10-13", 3600);
      for (const date of ["2026-09-27", "2026-09-28", "2026-12-01"]) {
        await sql(`INSERT INTO user_activity_days (user_id, day) VALUES ($1, $2)`, [duda.id, date]);
      }
      const messages = await sql<{ id: string }>(`SELECT id FROM messages LIMIT 6`);
      for (const [index, message] of messages.entries()) {
        await sql(
          `INSERT INTO message_reactions (message_id, user_id, emoji, created_at)
           VALUES ($1, $2, $3, '2026-11-03T00:00:00Z')`,
          [message.id, duda.id, index === 5 ? "🔥" : "😂"],
        );
      }

      expect(await open(duda)).toEqual({
        year: 2026,
        final: true,
        length: "full",
        opening: {
          joinedOn: "2026-08-14",
          messages: 61,
          firstMessage: {
            text: "cheguei, alguém na call?",
            sentAt: "2026-08-15T00:40:00.000Z",
            channelName: "geral",
            serverName: "Mesa",
          },
        },
        calls: {
          seconds: 3 * 3600,
          since: "2026-10-13",
          months: [
            { month: "2026-10", seconds: 3600 },
            { month: "2026-11", seconds: 0 },
            { month: "2026-12", seconds: 2 * 3600 },
          ],
        },
        people: [],
        watchParties: null,
        music: { tracks: 7, since: "2026-10-13" },
        share: { seconds: 1800, since: "2026-10-13" },
        habits: {
          server: { id: mesa, name: "Mesa", messages: 61, channelName: "geral" },
          hour: 23,
          days: { count: 3, since: "2026-09-27" },
          reaction: { emoji: "😂", count: 5 },
        },
        genre: { genre: "night-owl", because: { reason: "night-messages-percent", value: 98 } },
      });
    });

    it("cuts the year at midnight in São Paulo, not in London", async () => {
      // Ten messages, a second apart, on each side of each midnight.
      await say(geral, duda, "2026-01-01T02:59:50Z", 10); // still 2025
      await say(geral, duda, "2026-01-01T03:00:00Z", 10);
      await say(geral, duda, "2027-01-01T02:59:50Z", 10);
      await say(geral, duda, "2027-01-01T03:00:00Z", 10); // already 2027
      expect((await open(duda)).opening.messages).toBe(20);
    });

    it("folds a thread into its channel and leaves out what the server wrote", async () => {
      const thread = await channel(mesa, "um fio", "thread", geral);
      const avisos = await channel(mesa, "avisos");
      await say(geral, duda, "2026-09-01T12:00:00Z", 20);
      await say(thread, duda, "2026-09-02T12:00:00Z", 20);
      await say(avisos, duda, "2026-09-03T12:00:00Z", 30);
      await say(geral, duda, "2026-09-04T12:00:00Z", 9, "nudge", "nudge");
      const recap = await open(duda);
      expect(recap.opening.messages).toBe(70);
      expect(recap.habits.server).toMatchObject({ messages: 70, channelName: "geral" });
    });

    it("skips a first message that says nothing", async () => {
      await say(geral, duda, "2026-08-20T12:00:00Z", 1, "https://example.com/gif.gif");
      await say(geral, duda, "2026-08-20T12:01:00Z", 1, "   ");
      await say(geral, duda, "2026-08-20T12:01:30Z", 1, "ela ||morre no fim||");
      await say(geral, duda, "2026-08-20T12:02:00Z", 1, "agora vai <:pog:0b9c1b3e-0000-4000-8000-000000000000>");
      expect((await open(duda)).opening.firstMessage?.text).toBe("agora vai :pog:");
    });

    it("never opens with a direct message", async () => {
      await say(await conversation(duda, bia), duda, "2026-08-15T00:00:00Z", 250, "segredo");
      await say(geral, duda, "2026-08-16T00:00:00Z", 1, "oi gente");
      expect((await open(duda)).opening.firstMessage?.text).toBe("oi gente");
    });

    it("counts parties, not broadcasts", async () => {
      const cinema = await channel(mesa, "cinema", "watch_party");
      await party(cinema, "Noite de terror", "2026-11-07T23:00:00Z", "2026-11-08T02:00:00Z");
      // Shared a little early, then dropped and shared again: one party.
      await watched(duda, cinema, "2026-11-07T22:55:00Z", 40);
      await watched(duda, cinema, "2026-11-08T00:10:00Z", 86);
      await party(cinema, "Filme B", "2026-11-14T23:00:00Z", "2026-11-15T01:00:00Z");
      await watched(duda, cinema, "2026-11-14T23:01:00Z", 12);
      // Its channel is gone, and the evening crosses midnight: still one.
      const gone = randomUUID();
      await watched(duda, gone, "2026-11-21T02:30:00Z");
      await watched(duda, gone, "2026-11-21T03:30:00Z");

      expect((await open(duda)).watchParties).toEqual({
        total: 3,
        since: "2026-11-07",
        tapes: [
          { title: null, watchedOn: "2026-11-20" },
          { title: "Filme B", watchedOn: "2026-11-14" },
          { title: "Noite de terror", watchedOn: "2026-11-07" },
        ],
        fullest: { title: "Noite de terror", viewers: 86 },
      });
    });

    it("gives a late broadcast to the party that was live, not the next one", async () => {
      const cinema = await channel(mesa, "cinema", "watch_party");
      await party(cinema, "Primeira", "2026-11-07T20:00:00Z", "2026-11-07T22:01:00Z");
      await party(cinema, "Segunda", "2026-11-07T22:05:00Z", "2026-11-07T23:00:00Z");
      await watched(duda, cinema, "2026-11-07T22:00:00Z");
      expect((await open(duda)).watchParties?.tapes).toEqual([
        { title: "Primeira", watchedOn: "2026-11-07" },
      ]);
    });

    it("calls three real parties hosted a director, and not three tests", async () => {
      const cinema = await channel(mesa, "cinema", "watch_party");
      for (const date of ["07", "14", "21"]) {
        await party(cinema, "Teste", `2026-11-${date}T18:00:00Z`, `2026-11-${date}T18:02:00Z`, zeca);
        await party(cinema, "Sessão", `2026-11-${date}T20:00:00Z`, `2026-11-${date}T22:00:00Z`, duda);
      }
      expect((await open(duda)).genre).toEqual({
        genre: "director",
        because: { reason: "parties-hosted", value: 3 },
      });
      expect((await open(zeca)).genre.genre).toBe("short-film");
    });

    it("says a tape that hardly started is short, with nothing to scold about", async () => {
      await say(geral, duda, "2026-12-12T12:00:00Z", 4);
      await day(duda, "2026-12-12", 120, 60, 1);
      expect(await open(duda)).toMatchObject({
        length: "short",
        opening: { messages: null },
        calls: null,
        music: null,
        share: null,
        watchParties: null,
        people: [],
        habits: { server: null, hour: null, days: null, reaction: null },
        genre: { genre: "short-film", because: null },
      });
    });

    it("does not say when a year is counted whole", async () => {
      await day(duda, "2025-10-01", 60);
      await day(duda, "2026-03-01", 7200);
      const { calls } = await open(duda);
      expect(calls?.since).toBeNull();
      expect(calls?.months).toHaveLength(12);
    });
  });

  describe("who and what stays gone", () => {
    it("names who they wrote with most, both sides counted", async () => {
      const withBia = await conversation(duda, bia);
      const withZeca = await conversation(duda, zeca);
      await say(withBia, duda, "2026-09-01T12:00:00Z", 5);
      await say(withBia, bia, "2026-09-01T13:00:00Z", 15);
      await say(withZeca, duda, "2026-09-01T12:00:00Z", 12);
      const { people } = await open(duda);
      expect(people.map((entry) => [entry.user.displayName, entry.messages])).toEqual([
        ["Bia", 20],
        ["Zeca", 12],
      ]);
      expect(JSON.stringify(people)).not.toContain("clerk");
    });

    it("leaves out somebody who only wrote at them", async () => {
      const withBia = await conversation(duda, bia);
      await say(withBia, bia, "2026-09-01T12:00:00Z", 500);
      await say(withBia, duda, "2026-09-02T12:00:00Z", 1, "para");
      expect((await open(duda)).people).toEqual([]);
    });

    it.each([
      ["they blocked", () => blockUser(duda.id, bia.id)],
      ["who blocked them", () => blockUser(bia.id, duda.id)],
      [
        "whose conversation they closed",
        () =>
          sql(
            `DELETE FROM channel_members WHERE user_id = $1
               AND channel_id IN (SELECT channel_id FROM dm_pairs WHERE $2 IN (low_user_id, high_user_id))`,
            [duda.id, bia.id],
          ),
      ],
      ["who deleted their account", () => sql(`DELETE FROM users WHERE id = $1`, [bia.id])],
    ])("drops somebody %s, after the year was saved, and the next one moves up", async (_who, act) => {
      await sql(`UPDATE servers SET owner_id = $1`, [zeca.id]);
      await say(await conversation(duda, bia), duda, "2026-09-01T12:00:00Z", 30);
      await say(await conversation(duda, zeca), duda, "2026-09-01T12:00:00Z", 12);
      expect((await open(duda)).people).toHaveLength(2);
      await act();
      const { people } = await open(duda);
      expect(people.map((entry) => entry.user.displayName)).toEqual(["Zeca"]);
    });

    it("forgets a deleted first message, a server left and a channel lost", async () => {
      const cinema = await channel(mesa, "cinema", "watch_party");
      await party(cinema, "Noite de terror", "2026-11-07T23:00:00Z", "2026-11-08T02:00:00Z");
      await watched(duda, cinema, "2026-11-07T23:01:00Z", 30);
      const outra = await server("Outra", [bia, duda]);
      const papo = await channel(outra, "papo");
      await say(geral, duda, "2026-08-20T12:00:00Z", 30, "primeira");
      await say(papo, duda, "2026-08-21T12:00:00Z", 25, "segunda");
      const before = await open(duda);
      expect(before.opening.firstMessage?.text).toBe("primeira");
      expect(before.habits.server?.name).toBe("Mesa");

      await sql(`DELETE FROM server_members WHERE server_id = $1 AND user_id = $2`, [mesa, duda.id]);
      const after = await open(duda);
      expect(after.opening.firstMessage?.text).toBe("segunda");
      expect(after.habits.server?.name).toBe("Outra");
      expect(after.watchParties).toMatchObject({ total: 1, tapes: [{ title: null }], fullest: null });
      expect(JSON.stringify(after)).not.toMatch(/Mesa|cinema|Noite de terror/);

      await sql(`DELETE FROM messages WHERE channel_id = $1`, [papo]);
      expect((await open(duda)).opening.firstMessage).toBeNull();
    });
  });

  describe("a channel made private", () => {
    it("hides its name, its party titles and what they wrote there", async () => {
      const cinema = await channel(mesa, "cinema", "watch_party");
      await party(cinema, "Noite de terror", "2026-11-07T23:00:00Z", "2026-11-08T02:00:00Z");
      await watched(duda, cinema, "2026-11-07T23:01:00Z", 30);
      await say(cinema, duda, "2026-11-07T23:30:00Z", 30, "que susto");
      expect((await open(duda)).habits.server?.channelName).toBe("cinema");
      await sql(
        `INSERT INTO channel_overwrites (channel_id, target_type, target_id, allow, deny)
         SELECT $1, 'role', id, 0, $2 FROM roles WHERE server_id = $3 AND is_everyone`,
        [cinema, String(Permission.VIEW_CHANNEL), mesa],
      );
      const recap = await open(duda);
      expect(recap.habits.server).toMatchObject({ name: "Mesa", messages: 30, channelName: null });
      expect(JSON.stringify(recap)).not.toMatch(/cinema|Noite de terror|que susto/);
    });
  });

  describe("a finished year does not move", () => {
    it("is the same tape after its messages are pruned", async () => {
      await say(geral, duda, "2026-11-02T02:00:00Z", 80);
      const first = await open(duda);
      await sql(`DELETE FROM messages`);
      await day(bia, "2026-12-30", 999 * 3600);
      const again = await open(duda);
      expect(again).toEqual({ ...first, opening: { ...first.opening, firstMessage: null } });
    });

    it("takes a new genre rule without counting anything again", async () => {
      await say(geral, duda, "2026-11-02T02:00:00Z", 80);
      expect((await open(duda)).genre.genre).toBe("night-owl");
      await sql(`DELETE FROM messages`);
      const rules: { hourMinMessages: number } = YEAR_RECAP_GENRE_RULES as never;
      const was = rules.hourMinMessages;
      try {
        rules.hourMinMessages = 1000;
        const again = await open(duda);
        expect(again.genre.genre).toBe("short-film");
        expect(again.opening.messages).toBe(80);
        expect(again.habits.hour).toBe(23);
      } finally {
        rules.hourMinMessages = was;
      }
    });

    it("saves numbers and ids, and not one word or name", async () => {
      await say(geral, duda, "2026-11-02T02:00:00Z", 80, "palavra secreta");
      await say(await conversation(duda, bia), duda, "2026-09-01T12:00:00Z", 30, "outra coisa");
      const cinema = await channel(mesa, "cinema", "watch_party");
      await party(cinema, "Noite de terror", "2026-11-07T23:00:00Z", "2026-11-08T02:00:00Z");
      await watched(duda, cinema, "2026-11-07T23:01:00Z", 30);
      await open(duda);
      const [row] = await sql<{ data: unknown }>(`SELECT data FROM year_recaps`);
      expect(JSON.stringify(row!.data)).not.toMatch(/palavra|outra|Bia|Mesa|geral|cinema|terror/i);
    });

    it("answers one tape to two machines opening it at once", async () => {
      // No shared cache, as between two processes: every call counts and saves.
      vi.stubEnv("READ_CACHE", "off");
      await say(geral, duda, "2026-11-02T02:00:00Z", 80);
      const before = yearRecapMetrics().counted;
      const recaps = await Promise.all([1, 2, 3].map(() => open(duda)));
      expect(yearRecapMetrics().counted - before).toBeGreaterThan(1);
      expect(new Set(recaps.map((recap) => JSON.stringify(recap))).size).toBe(1);
      expect(await sql(`SELECT 1 FROM year_recaps`)).toHaveLength(1);
    });

    it("counts again for a newer version, and for a row it cannot read", async () => {
      await say(geral, duda, "2026-11-02T02:00:00Z", 80);
      await open(duda);
      await sql(`UPDATE year_recaps SET version = 0, data = jsonb_set(data, '{messages}', '1')`);
      expect((await open(duda)).opening.messages).toBe(80);
      await sql(`UPDATE year_recaps SET data = '{}'`);
      expect((await open(duda)).opening.messages).toBe(80);
      // And the broken row was repaired, not stepped around.
      expect(await sql(`SELECT data->>'messages' AS messages FROM year_recaps`)).toEqual([
        { messages: "80" },
      ]);
    });

    it("judges everybody by the same top tenth, whenever they open it", async () => {
      await day(duda, "2026-11-01", 30 * 3600);
      await day(bia, "2026-11-01", 25 * 3600);
      expect((await open(duda)).genre.genre).toBe("marathon");
      // The bar would move with this. It must not: Bia was under it, and stays there.
      await sql(`UPDATE user_daily_stats SET voice_seconds = 60 WHERE user_id = $1`, [duda.id]);
      expect((await open(bia)).genre.genre).toBe("feature-film");
    });

    it("saves nothing while the year is still running", async () => {
      await say(geral, duda, "2026-11-02T02:00:00Z", 80);
      const recap = await open(duda, DECEMBER);
      expect(recap).toMatchObject({ year: 2026, final: false });
      expect(await sql(`SELECT 1 FROM year_recaps`)).toHaveLength(0);
      expect(await sql(`SELECT 1 FROM year_recap_baselines`)).toHaveLength(0);
    });
  });

  describe("saying no", () => {
    it("hides it, deletes the saved year, and gives it back when they change their mind", async () => {
      await say(geral, duda, "2026-11-02T02:00:00Z", 80);
      await open(duda);
      await setYearRecapOptedOut(duda.id, true);
      expect(await getYearRecap(duda, JANUARY)).toBeNull();
      expect(await sql(`SELECT 1 FROM year_recaps`)).toHaveLength(0);
      expect(await getYearRecapConfig(duda, JANUARY)).toMatchObject({ available: false, optedOut: true });
      await setYearRecapOptedOut(duda.id, true);
      await setYearRecapOptedOut(duda.id, false);
      expect((await open(duda)).opening.messages).toBe(80);
    });

    it("leaves nothing saved when the no lands while the year is being saved", async () => {
      await say(geral, duda, "2026-11-02T02:00:00Z", 80);
      // A save that has passed its check and not committed yet.
      const other = await getPool().connect();
      try {
        await other.query("BEGIN");
        await other.query(`SELECT 1 FROM users WHERE id = $1 FOR UPDATE`, [duda.id]);
        const opening = open(duda); // its insert waits on the row lock above
        await vi.waitFor(async () => {
          expect(
            await sql(
              `SELECT 1 FROM pg_stat_activity
                WHERE datname = current_database() AND wait_event_type = 'Lock'
                  AND query LIKE 'INSERT INTO year_recaps%'`,
            ),
          ).toHaveLength(1);
        });
        await other.query(`INSERT INTO year_recap_opt_outs (user_id) VALUES ($1)`, [duda.id]);
        await other.query(`DELETE FROM year_recaps WHERE user_id = $1`, [duda.id]);
        await other.query("COMMIT");
        await opening;
      } finally {
        other.release();
      }
      expect(await sql(`SELECT 1 FROM year_recaps`)).toHaveLength(0);
    });

    it("stops every count, and leaves the other person in the call their minute", async () => {
      await setYearRecapOptedOut(duda.id, true);
      const recorder = createUserStatsRecorder({
        enabled: () => true,
        readSeats: async () => ({
          source: "local",
          seats: [duda, bia].map((who) => ({
            userId: who.id,
            voiceChannelId: geral,
            sharingScreen: false,
            micOpen: true,
          })),
        }),
      });
      await recorder.sample(new Date("2026-12-20T20:00:00Z"));
      recorder.noteMusicQueued(duda.id, 4);
      await recorder.flushMusic();
      await sql(
        `INSERT INTO hls_session_viewers (channel_id, started_at_ms, user_id, first_seen_at, last_seen_at)
         VALUES ($1, 1, $2, now(), now()), ($1, 1, $3, now(), now())`,
        [geral, duda.id, bia.id],
      );
      await recorder.copyWatchParties();
      expect(await sql(`SELECT user_id, voice_seconds FROM user_daily_stats`)).toEqual([
        { user_id: bia.id, voice_seconds: 60 },
      ]);
      expect(await sql(`SELECT user_id FROM user_watch_parties`)).toEqual([{ user_id: bia.id }]);
    });

    it("never adds what they did while it was off, once it is on again", async () => {
      const recorder = createUserStatsRecorder({ enabled: () => true });
      const seen = (startedAt: number, firstSeen: string) =>
        sql(
          `INSERT INTO hls_session_viewers (channel_id, started_at_ms, user_id, first_seen_at, last_seen_at)
           VALUES ($1, $2, $3, ${firstSeen}, clock_timestamp())`,
          [geral, startedAt, duda.id],
        );
      await seen(1, "now() - interval '5 minutes'");
      await setYearRecapOptedOut(duda.id, true);
      await new Promise((resolve) => setTimeout(resolve, 5)); // this clock has only milliseconds
      await seen(2, "clock_timestamp()");
      recorder.noteMusicQueued(duda.id, 4);
      await setYearRecapOptedOut(duda.id, false);
      // Off and on again: the first time off still counts as off.
      await setYearRecapOptedOut(duda.id, true);
      await setYearRecapOptedOut(duda.id, false);
      await recorder.flushMusic();
      await new Promise((resolve) => setTimeout(resolve, 5));
      await seen(3, "clock_timestamp()");
      recorder.noteMusicQueued(duda.id, 2);
      await recorder.flushMusic();
      await recorder.copyWatchParties();
      expect(
        await sql(`SELECT started_at_ms::int AS party FROM user_watch_parties ORDER BY 1`),
      ).toEqual([{ party: 1 }, { party: 3 }]);
      expect(await sql(`SELECT music_queued FROM user_daily_stats`)).toEqual([{ music_queued: 2 }]);
    });

    it("puts all of it in the data export", async () => {
      await day(duda, "2026-12-01", 3600, 60, 2);
      await day(bia, "2026-12-01", 7200);
      await sql(`INSERT INTO user_activity_days (user_id, day) VALUES ($1, '2026-12-01')`, [duda.id]);
      await watched(duda, geral, "2026-12-01T23:00:00Z");
      await open(duda);
      expect((await buildPersonalExport(duda.id))?.yearRecap).toMatchObject({
        optedOut: false,
        optedOutAt: null,
        optedInAt: null,
        days: [{ day: "2026-12-01", callSeconds: 3600, shareSeconds: 60, tracksQueued: 2 }],
        watchParties: [{ channelId: geral, startedAt: "2026-12-01T23:00:00.000Z" }],
        daysActive: ["2026-12-01"],
        saved: [{ year: 2026 }],
      });
    });

    it("says in the data export when it was turned off and back on", async () => {
      await setYearRecapOptedOut(duda.id, true);
      const off = (await buildPersonalExport(duda.id))?.yearRecap;
      expect(off).toMatchObject({ optedOut: true, optedOutAt: expect.any(String), optedInAt: null });
      await setYearRecapOptedOut(duda.id, false);
      expect((await buildPersonalExport(duda.id))?.yearRecap).toMatchObject({
        optedOut: false,
        optedOutAt: off?.optedOutAt,
        optedInAt: expect.any(String),
      });
    });
  });

  describe("who may open it", () => {
    it("is nobody out of season, with the flag off, or as a character", async () => {
      expect(await getYearRecap(duda, new Date("2026-11-15T12:00:00Z"))).toBeNull();
      expect(await getYearRecap(duda, new Date("2027-02-01T12:00:00Z"))).toBeNull();
      expect(await getYearRecap({ ...duda, is_character: true }, JANUARY)).toBeNull();
      await setGlobalFlag("year_recap", null, { kind: "dashboard" });
      expect(await getYearRecap(duda, JANUARY)).toBeNull();
    });

    it("is not somebody who arrived after that year ended", async () => {
      await sql(`UPDATE users SET created_at = '2027-01-01T03:00:00Z' WHERE id = $1`, [duda.id]);
      expect((await getYearRecapConfig(duda, JANUARY)).available).toBe(false);
      await sql(`UPDATE users SET created_at = '2027-01-01T02:59:59Z' WHERE id = $1`, [duda.id]);
      expect((await getYearRecapConfig(duda, JANUARY)).available).toBe(true);
    });

    it("is a server's members when only that server is on", async () => {
      await setGlobalFlag("year_recap", null, { kind: "dashboard" });
      const outra = await server("Outra", [bia]);
      await setServerFlagOverride("year_recap", outra, true, { kind: "dashboard" });
      expect((await getYearRecapConfig(bia, JANUARY)).available).toBe(true);
      expect((await getYearRecapConfig(duda, JANUARY)).available).toBe(false);
    });
  });

  describe("over HTTP", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"], now: JANUARY });
    });

    it("answers the config, the tape and the switch", async () => {
      await say(geral, duda, "2026-11-02T02:00:00Z", 80);
      const config = await call(duda, "GET", "/api/me/year-recap/config");
      expect(yearRecapConfigSchema.parse(config.body)).toEqual({
        available: true,
        year: 2026,
        lastDay: "2027-01-31",
        optedOut: false,
      });
      const recap = await call(duda, "GET", "/api/me/year-recap");
      expect(recap.status).toBe(200);
      expect(yearRecapSchema.parse(recap.body).opening.messages).toBe(80);

      const off = await call(duda, "PUT", "/api/me/year-recap/settings", { optedOut: true });
      expect(off).toMatchObject({ status: 200, body: { available: false, optedOut: true } });
      expect((await call(duda, "GET", "/api/me/year-recap")).status).toBe(404);
      expect((await call(duda, "PUT", "/api/me/year-recap/settings", { optedOut: "sim" })).status).toBe(400);
    });

    it("lets somebody say no before there is anything to see", async () => {
      await setGlobalFlag("year_recap", null, { kind: "dashboard" });
      vi.setSystemTime(new Date("2027-06-01T12:00:00Z"));
      const off = await call(duda, "PUT", "/api/me/year-recap/settings", { optedOut: true });
      expect(off).toMatchObject({ status: 200, body: { available: false, optedOut: true } });
    });

    it("says when to come back if too many people are opening theirs", async () => {
      stubs.busy = true;
      stubs.actor = duda;
      const response = await fetch(`${baseUrl}/api/me/year-recap`, {
        headers: { Authorization: "Bearer session" },
      });
      expect(response.status).toBe(503);
      expect(response.headers.get("retry-after")).toBe("5");
      expect(await sql(`SELECT 1 FROM year_recaps`)).toHaveLength(0);
    });

    it("slows down somebody hammering it", async () => {
      const statuses = [];
      for (let i = 0; i < 11; i += 1) {
        statuses.push((await call(duda, "GET", "/api/me/year-recap")).status);
      }
      expect(statuses).toEqual([...Array<number>(10).fill(200), 429]);
    });
  });
});
