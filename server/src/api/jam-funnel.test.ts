import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { vi } from "vitest";
import { jamUploadTicketSchema, JAM_FUNNEL_EVENTS } from "@pqp/shared";

/**
 * The Jam funnel event log (`services/jam-funnel.ts`, docs/JAM_BETA.md "Where
 * people stop"), run the way production runs it: the flag is a row read after
 * `startFeatureFlags()` (never an environment variable, CLAUDE.md pitfall 12),
 * the cluster bus is the real Postgres one (`CLUSTER_BUS=postgres`) so the
 * owner notice goes through the same path as on the Vultr box, the writes go
 * through the real routes, and the operator's read goes through the machine
 * token.
 *
 * What is pinned:
 *  - OFF is nothing: the endpoint answers 204 and drops, and none of the four
 *    server-side writers (signup, notice, channel, part) writes a row;
 *  - ON: a client batch is stored; a server id is kept only for a member; the
 *    `*_shown` events are one per person, name and surface per day, kept by the
 *    database, while the others accumulate;
 *  - no free text: an unknown name, a name only the server may write, a props key
 *    or value outside the enumerated ones, and an oversized batch are refused and
 *    nothing of the batch is stored;
 *  - the per-account limit answers 429;
 *  - the four server-side writers fire once each at the right moment, and a retry
 *    of a part's claim is not a second part;
 *  - the config carries `funnel`, the operator's read shows counts, the funnel of
 *    each server and the headline without naming anybody, and the 90-day prune
 *    keeps the fresh rows.
 */

function localTestDatabase(): string | undefined {
  const url = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) {
    return undefined;
  }
  try {
    const host = new URL(url).hostname;
    return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(host) ? url : undefined;
  } catch {
    return undefined;
  }
}
const DATABASE_URL = localTestDatabase();
const describeDb = DATABASE_URL ? describe : describe.skip;

if (DATABASE_URL) {
  process.env.DATABASE_URL = DATABASE_URL;
}
delete process.env.JAM_TEASER;
delete process.env.JAM_CHANNELS;
delete process.env.JAM_BETA_NOTICE;
delete process.env.JAM_FUNNEL_EVENTS;
delete process.env.READ_CACHE;
process.env.CLUSTER_BUS = "postgres";

const stubs = vi.hoisted(() => ({
  actor: null as { id: string; clerk_id: string } | null,
}));

vi.mock("../auth/clerk.js", () => ({
  DEV_AUTH_TOKEN: "dev-local-token",
  isDevAuthBypassEnabled: () => false,
  assertAuthConfig: () => {},
  invalidateUserCache: () => {},
  clearAuthCaches: () => {},
  forgetAuthUser: () => {},
  deleteClerkUser: async () => {},
  resolveAuthUser: async () => (stubs.actor ? { user: stubs.actor } : null),
  resolveAuthSession: async () =>
    stubs.actor ? { user: stubs.actor, ageGate: "passed" as const } : null,
  verifyAuthHeader: async () => null,
}));

const { handleApi, resetApiRateLimits } = await import("./index.js");
const { getPool, initDb, closePool } = await import("../db.js");
const { upsertUser } = await import("../services/users.js");
const { createServer: createPqpServer } = await import("../services/servers.js");
const { resetSharedRateLimit } = await import("../lib/cluster-rate-limit.js");
const { resetFeatureFlagsForTests, setGlobalFlag, setServerFlagOverride, startFeatureFlags } =
  await import("../lib/flags.js");
const { pruneJamFunnelEvents, funnelDedupeKey } = await import("../services/jam-funnel.js");
const bus = await import("../lib/bus.js");
const { createPostgresBusTransport } = await import("../lib/bus-postgres.js");

const TOKEN = "0123456789abcdef0123456789abcdef";
type Actor = { id: string; clerk_id: string };

// ------------------------------------------------------------ fake storage
const objects = new Map<string, { type: string; body: Buffer }>();
let s3: Server;
const BUCKET = "jam-funnel-test";

function startFakeS3(): Promise<string> {
  s3 = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const key = decodeURIComponent(url.pathname.replace(`/${BUCKET}/`, ""));
    if (req.method === "PUT") {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        objects.set(key, {
          type: String(req.headers["content-type"] ?? ""),
          body: Buffer.concat(chunks),
        });
        res.writeHead(200).end();
      });
      return;
    }
    const found = objects.get(key);
    if (req.method === "DELETE") {
      objects.delete(key);
      res.writeHead(204).end();
      return;
    }
    if (!found) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-length": found.body.length, "content-type": found.type });
    res.end(req.method === "HEAD" ? undefined : found.body);
  });
  return new Promise((resolve) =>
    s3.listen(0, "127.0.0.1", () =>
      resolve(`http://127.0.0.1:${(s3.address() as AddressInfo).port}`),
    ),
  );
}

let http: Server;
let baseUrl: string;

async function call<T = Record<string, unknown>>(
  as: Actor | "machine",
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: T }> {
  stubs.actor = as === "machine" ? null : as;
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Authorization: as === "machine" ? `Bearer ${TOKEN}` : "Bearer session",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : {}) as T };
}

describeDb("Jam funnel events", () => {
  let owner: Actor;
  let bob: Actor;
  let stranger: Actor;
  let serverId: string;
  let otherServerId: string;
  let busTransport: ReturnType<typeof createPostgresBusTransport> | null = null;

  beforeAll(async () => {
    const endpoint = await startFakeS3();
    process.env.S3_ENDPOINT = endpoint;
    process.env.S3_BUCKET = BUCKET;
    process.env.S3_ACCESS_KEY_ID = "jam-test";
    process.env.S3_SECRET_ACCESS_KEY = "jam-test-secret";
    process.env.S3_FORCE_PATH_STYLE = "true";
    await initDb();
    http = createServer((req, res) => {
      const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
      void handleApi(req, res, pathname);
    });
    await new Promise<void>((done) => http.listen(0, done));
    baseUrl = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
    busTransport = createPostgresBusTransport(DATABASE_URL);
    bus.setBusTransport(busTransport);
  });

  afterAll(async () => {
    bus.setBusTransport(null);
    await busTransport?.close?.();
    delete process.env.ADMIN_METRICS_TOKEN;
    delete process.env.CLUSTER_BUS;
    for (const name of ["S3_ENDPOINT", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY", "S3_FORCE_PATH_STYLE"]) {
      delete process.env[name];
    }
    await new Promise<void>((done) => http.close(() => done()));
    await new Promise<void>((done) => s3.close(() => done()));
    resetFeatureFlagsForTests();
    await closePool();
  });

  beforeEach(async () => {
    resetApiRateLimits();
    resetFeatureFlagsForTests();
    await resetSharedRateLimit("jam-song");
    await resetSharedRateLimit("jam-upload");
    objects.clear();
    process.env.ADMIN_METRICS_TOKEN = TOKEN;
    await getPool().query(
      `TRUNCATE users, servers, channels, messages, server_members, jam_funnel_events,
                feature_flags, feature_flag_overrides, feature_flag_audit
       RESTART IDENTITY CASCADE`,
    );
    owner = (await upsertUser({ clerkId: "clerk-jf-owner", displayName: "Dona", avatarUrl: null })) as Actor;
    bob = (await upsertUser({ clerkId: "clerk-jf-bob", displayName: "Bob", avatarUrl: null })) as Actor;
    stranger = (await upsertUser({ clerkId: "clerk-jf-stranger", displayName: "Estranha", avatarUrl: null })) as Actor;
    serverId = (await createPqpServer("Sessão do sodtz", owner.id)).server.id;
    otherServerId = (await createPqpServer("Garagem", stranger.id)).server.id;
    await getPool().query(`INSERT INTO server_members (server_id, user_id, role) VALUES ($1, $2, 'member')`, [
      serverId,
      bob.id,
    ]);
    await startFeatureFlags();
  });

  afterEach(() => {
    stubs.actor = null;
  });

  const funnelOn = (on: boolean | null = true) =>
    setGlobalFlag("jam_funnel_events", on, { kind: "dashboard" });
  const jamOn = () => setServerFlagOverride("jam_channels", serverId, true, { kind: "dashboard" });
  const rows = async (name?: string) =>
    (
      await getPool().query<{
        user_id: string | null;
        server_id: string | null;
        name: string;
        props: Record<string, unknown>;
        dedupe: string | null;
      }>(
        `SELECT user_id, server_id, name, props, dedupe FROM jam_funnel_events
          ${name ? "WHERE name = $1" : ""} ORDER BY id`,
        name ? [name] : [],
      )
    ).rows;
  const post = (as: Actor, events: unknown[]) => call(as, "POST", "/api/jam/funnel", { events });

  // ------------------------------------------------------------------- off

  it("OFF is nothing: the endpoint answers 204 and drops, and the four server writers skip", async () => {
    // The flag has no row: the code default, off.
    expect((await post(bob, [{ name: "studio_opened", serverId }])).status).toBe(204);
    expect(await rows()).toEqual([]);

    await jamOn();
    const channel = await call<{ channel: { id: string } }>(owner, "POST", `/api/servers/${serverId}/channels`, {
      name: "jam",
      type: "jam",
    });
    expect(channel.status).toBe(201);
    await setGlobalFlag("jam_teaser", true, { kind: "dashboard" });
    expect((await call(bob, "POST", "/api/jam-beta", { instruments: ["bass"] })).status).toBe(200);
    expect(await rows()).toEqual([]);

    // The config tells the client to stay quiet.
    expect((await call(bob, "GET", "/api/jam-public/config")).body.funnel).toBe(false);
  });

  // -------------------------------------------------------------------- on

  it("ON: a batch is stored; the server id is kept only for a member", async () => {
    await funnelOn();
    expect((await call(bob, "GET", "/api/jam-public/config")).body.funnel).toBe(true);
    const reply = await post(bob, [
      { name: "studio_opened", serverId, props: { instrument: "bass" } },
      { name: "mic_granted", serverId: otherServerId },
      { name: "record_started" },
    ]);
    expect(reply.status).toBe(204);
    const stored = await rows();
    expect(stored.map((row) => row.name)).toEqual(["studio_opened", "mic_granted", "record_started"]);
    expect(stored[0]).toMatchObject({ user_id: bob.id, server_id: serverId, props: { instrument: "bass" } });
    // Bob is not in the other server: the step is kept, the server is not.
    expect(stored[1]).toMatchObject({ user_id: bob.id, server_id: null });
    expect(stored[2]).toMatchObject({ server_id: null, props: {} });
  });

  it("the two steps that say whether 'another part on my own song' works are accepted, with the door that led there, and stay one row per press", async () => {
    await funnelOn();
    const reply = await post(bob, [
      { name: "second_part_started_own_song", serverId, props: { surface: "done_screen" } },
      { name: "second_part_started_own_song", serverId, props: { surface: "song_view" } },
      { name: "second_part_started_own_song", serverId, props: { surface: "wall_card" } },
      { name: "continue_prompt_clicked", serverId, props: { surface: "start_sheet" } },
      { name: "second_part_started_own_song", serverId, props: { surface: "start_sheet" } },
      { name: "continue_prompt_clicked", serverId, props: { surface: "start_sheet" } },
    ]);
    expect(reply.status).toBe(204);
    const second = await rows("second_part_started_own_song");
    expect(second.map((row) => row.props)).toEqual([
      { surface: "done_screen" },
      { surface: "song_view" },
      { surface: "wall_card" },
      { surface: "start_sheet" },
    ]);
    // Not `*_shown` steps: no daily key, so every press of the prompt is a row.
    expect(second.every((row) => row.dedupe === null)).toBe(true);
    expect(await rows("continue_prompt_clicked")).toHaveLength(2);
    // A door that does not exist is refused with the rest of its batch.
    const refused = await post(bob, [{ name: "continue_prompt_clicked", props: { surface: "nowhere" } }]);
    expect(refused.status).toBe(400);
    expect((await rows("continue_prompt_clicked")).length).toBe(2);
  });

  it("a *_shown step is one per person, name and surface per day; the others accumulate", async () => {
    await funnelOn();
    for (let i = 0; i < 3; i += 1) {
      await post(bob, [
        { name: "owner_notice_shown", serverId, props: { surface: "approval_notice" } },
        { name: "record_started", serverId },
      ]);
    }
    await post(bob, [{ name: "owner_notice_shown", serverId, props: { surface: "beta_card" } }]);
    // Another person's own first is their own row.
    await post(owner, [{ name: "owner_notice_shown", serverId, props: { surface: "approval_notice" } }]);
    // One request carrying the same shown step twice is still one.
    await post(owner, [
      { name: "empty_state_shown", serverId, props: { surface: "empty_wall" } },
      { name: "empty_state_shown", serverId, props: { surface: "empty_wall" } },
    ]).then(() => undefined);

    expect(await rows("owner_notice_shown")).toHaveLength(3);
    expect(await rows("record_started")).toHaveLength(3);
    expect(await rows("empty_state_shown")).toHaveLength(1);
    const keys = (await rows("owner_notice_shown")).map((row) => row.dedupe).sort();
    expect(keys).toEqual(
      [
        funnelDedupeKey("owner_notice_shown", { surface: "approval_notice" }),
        funnelDedupeKey("owner_notice_shown", { surface: "approval_notice" }),
        funnelDedupeKey("owner_notice_shown", { surface: "beta_card" }),
      ].sort(),
    );
    // Tomorrow is a new day: the same key a day later is another key.
    expect(funnelDedupeKey("owner_notice_shown", { surface: "beta_card" }, new Date(Date.now() + 36 * 3600_000))).not.toBe(
      funnelDedupeKey("owner_notice_shown", { surface: "beta_card" }),
    );
  });

  it("scrubbed, track_muted and video_chosen are each one row per person per day, whatever the number of presses", async () => {
    await funnelOn();
    for (let i = 0; i < 4; i += 1) {
      await post(bob, [
        { name: "scrubbed", serverId },
        { name: "track_muted", serverId },
        { name: "video_chosen", serverId },
      ]);
    }
    expect(await rows("scrubbed")).toHaveLength(1);
    expect(await rows("track_muted")).toHaveLength(1);
    expect(await rows("video_chosen")).toHaveLength(1);
    // another person's own first is their own row
    await post(owner, [{ name: "track_muted", serverId }]);
    expect(await rows("track_muted")).toHaveLength(2);
    // no surface in the key: these count people, not places
    expect(funnelDedupeKey("video_chosen", undefined)).toMatch(/^video_chosen\|\|\d{4}-\d{2}-\d{2}$/);
  });

  it("song_opened_by_other is one per person per song per day (one open from a chat link wrote seven), and the song id is never stored", async () => {
    await funnelOn();
    const songA = "0b8f2c1e-4d5a-4e6f-8a7b-1c2d3e4f5a6b";
    const songB = "1c9a3d2f-5e6b-4f70-9b8c-2d3e4f5a6b7c";
    // Seven emissions in one request and more in later ones, as the chat-link path produced.
    await post(
      bob,
      Array.from({ length: 7 }, () => ({ name: "song_opened_by_other", serverId, songId: songA })),
    );
    await post(bob, [{ name: "song_opened_by_other", serverId, songId: songA }]);
    expect(await rows("song_opened_by_other")).toHaveLength(1);
    // Another song is another row, and so is another person on the same song.
    await post(bob, [{ name: "song_opened_by_other", serverId, songId: songB }]);
    await post(owner, [{ name: "song_opened_by_other", serverId, songId: songA }]);
    expect(await rows("song_opened_by_other")).toHaveLength(3);
    // A malformed id is refused (400), and nothing that names a song is stored anywhere.
    expect((await post(bob, [{ name: "song_opened_by_other", songId: "not-a-uuid" }])).status).toBe(400);
    for (const row of await rows("song_opened_by_other")) {
      expect(row.props).toEqual({});
      expect(row.dedupe).not.toContain(songA);
      expect(row.dedupe).not.toContain(songB);
      expect(row.dedupe).toMatch(/^song_opened_by_other\|\|[0-9a-f]{16}\|\d{4}-\d{2}-\d{2}$/);
    }
  });

  it("refuses free text, a step only the server may write, and an oversized batch, storing nothing", async () => {
    await funnelOn();
    const refused = [
      [{ name: "not_a_step" }],
      // The four the server alone witnesses.
      [{ name: "part_sent" }],
      [{ name: "channel_created" }],
      [{ name: "owner_notice_sent" }],
      [{ name: "beta_signup" }],
      // A key outside the enumerated ones, and a value outside its set.
      [{ name: "studio_opened", props: { title: "Minha música secreta" } }],
      [{ name: "studio_opened", props: { instrument: "kazoo" } }],
      [{ name: "studio_opened", props: { surface: "a message the person wrote" } }],
      [{ name: "studio_opened", serverId: "not-a-uuid" }],
      [],
      Array.from({ length: 21 }, () => ({ name: "record_started" })),
      // One good step beside a bad one: the batch is refused whole.
      [{ name: "record_started" }, { name: "studio_opened", props: { note: "x" } }],
    ];
    for (const events of refused) {
      expect((await post(bob, events)).status, JSON.stringify(events).slice(0, 80)).toBe(400);
    }
    expect((await call(bob, "POST", "/api/jam/funnel", { nope: true })).status).toBe(400);
    expect(await rows()).toEqual([]);
  });

  it("limits one account's batches and answers 429", async () => {
    await funnelOn();
    let limited = 0;
    for (let i = 0; i < 30; i += 1) {
      const reply = await post(bob, [{ name: "record_started" }]);
      if (reply.status === 429) {
        limited += 1;
      } else {
        expect(reply.status).toBe(204);
      }
    }
    expect(limited).toBeGreaterThan(0);
    // Another account has its own budget.
    expect((await post(owner, [{ name: "record_started" }])).status).toBe(204);
  });

  it("needs an account", async () => {
    await funnelOn();
    stubs.actor = null;
    const response = await fetch(`${baseUrl}/api/jam/funnel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ events: [{ name: "record_started" }] }),
    });
    expect(response.status).toBe(401);
  });

  // ------------------------------------------------------- server writers

  async function mintAndClaim(as: Actor, songId: string, instrument: string, nonceUpload?: { id: string }) {
    const bytes = Buffer.from(`audio-${Math.random()}`);
    let uploadId = nonceUpload?.id;
    if (!uploadId) {
      const ticket = await call(as, "POST", `/api/jam-songs/${songId}/uploads`, {
        kind: "audio",
        contentType: "audio/webm",
        byteSize: bytes.length,
      });
      expect(ticket.status, JSON.stringify(ticket.body)).toBe(201);
      const parsed = jamUploadTicketSchema.parse(ticket.body);
      const put = await fetch(parsed.uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": "audio/webm" },
        body: new Uint8Array(bytes),
      });
      expect(put.status).toBe(200);
      uploadId = parsed.uploadId;
    }
    const claim = await call(as, "POST", `/api/jam-songs/${songId}/tracks`, {
      instrument,
      audioUploadId: uploadId,
      durationMs: 30_000,
    });
    return { claim, uploadId };
  }

  it("the four server writers fire once each, at the right moment", async () => {
    await funnelOn();
    await setGlobalFlag("jam_teaser", true, { kind: "dashboard" });
    await setServerFlagOverride("jam_beta_notice", serverId, true, { kind: "dashboard" });

    // beta_signup: the owner asks for the Jam in their server; a re-join is not a second signup.
    expect((await call(owner, "POST", "/api/jam-beta", { instruments: ["guitar"], serverId })).status).toBe(200);
    expect((await call(owner, "POST", "/api/jam-beta", { instruments: ["guitar", "bass"], serverId })).status).toBe(200);
    expect(await rows("beta_signup")).toMatchObject([{ user_id: owner.id, server_id: serverId }]);

    // owner_notice_sent: the operator turns the Jam on (the real flag write, real bus).
    expect(await rows("owner_notice_sent")).toEqual([]);
    await jamOn();
    // The operator's write approves and notifies the requester; the claim yields one row.
    await call("machine", "PUT", "/api/admin/flag-overrides", {
      key: "jam_channels",
      serverId,
      enabled: true,
    });
    expect(await rows("owner_notice_sent")).toMatchObject([{ user_id: owner.id, server_id: serverId }]);
    // A second re-save tells nobody twice, so it writes nothing twice.
    await call("machine", "PUT", "/api/admin/flag-overrides", { key: "jam_channels", serverId, enabled: true });
    expect(await rows("owner_notice_sent")).toHaveLength(1);

    // channel_created: only a jam channel.
    expect(
      (await call(owner, "POST", `/api/servers/${serverId}/channels`, { name: "geral", type: "text" })).status,
    ).toBe(201);
    expect(await rows("channel_created")).toEqual([]);
    const channel = await call<{ channel: { id: string } }>(owner, "POST", `/api/servers/${serverId}/channels`, {
      name: "jam",
      type: "jam",
    });
    expect(channel.status).toBe(201);
    expect(await rows("channel_created")).toMatchObject([{ user_id: owner.id, server_id: serverId }]);

    // part_sent: first part by the starter, a later part by somebody else, a retry is not a part.
    const song = await call<{ song: { id: string } }>(owner, "POST", `/api/channels/${channel.body.channel.id}/jam-songs`, {
      title: "Wonderwall",
    });
    expect(song.status).toBe(201);
    const songId = song.body.song.id;
    // A song with no part yet is nothing.
    expect(await rows("part_sent")).toEqual([]);
    const first = await mintAndClaim(owner, songId, "guitar");
    expect(first.claim.status, JSON.stringify(first.claim.body)).toBe(201);
    const retry = await mintAndClaim(owner, songId, "guitar", { id: first.uploadId });
    expect(retry.claim.status).toBe(200);
    const second = await mintAndClaim(bob, songId, "bass");
    expect(second.claim.status, JSON.stringify(second.claim.body)).toBe(201);

    expect(await rows("part_sent")).toMatchObject([
      { user_id: owner.id, server_id: serverId, props: { part: "first", by: "starter", instrument: "guitar" } },
      { user_id: bob.id, server_id: serverId, props: { part: "later", by: "other", instrument: "bass" } },
    ]);
    // Everything stored is an enumerated prop: no title, no text, no id of the song.
    for (const row of await rows()) {
      expect(Object.keys(row.props).every((key) => ["surface", "action", "instrument", "part", "by"].includes(key))).toBe(true);
    }
  });

  // ------------------------------------------------------------- operator

  it("the operator's read: counts, per-server funnel and the headline, naming nobody", async () => {
    await funnelOn();
    await setGlobalFlag("jam_teaser", true, { kind: "dashboard" });
    await setServerFlagOverride("jam_beta_notice", serverId, true, { kind: "dashboard" });
    await call(owner, "POST", "/api/jam-beta", { instruments: ["guitar"], serverId });
    await jamOn();
    await call("machine", "PUT", "/api/admin/flag-overrides", { key: "jam_channels", serverId, enabled: true });
    const channel = await call<{ channel: { id: string } }>(owner, "POST", `/api/servers/${serverId}/channels`, {
      name: "jam",
      type: "jam",
    });
    const song = await call<{ song: { id: string } }>(owner, "POST", `/api/channels/${channel.body.channel.id}/jam-songs`, {
      title: "Wonderwall",
    });
    const songId = song.body.song.id;
    await mintAndClaim(owner, songId, "guitar");
    await post(bob, [
      { name: "song_opened_by_other", serverId },
      { name: "owner_notice_shown", serverId, props: { surface: "approval_notice" } },
    ]);

    // Before a second person: a song with one person is not the headline.
    const before = await call<Record<string, unknown>>("machine", "GET", "/api/admin/jam-funnel?days=14");
    expect(before.status).toBe(200);
    expect(before.body).toMatchObject({ enabled: true, days: 14, songsWithTwoPeople: 0, songsWithParts: 1 });

    await mintAndClaim(bob, songId, "bass");
    const report = await call<{
      events: { name: string; total: number; people: number }[];
      daily: { day: string; name: string; total: number; people: number }[];
      servers: Record<string, string | null>[];
      songsWithTwoPeople: number;
    }>("machine", "GET", "/api/admin/jam-funnel?days=14");
    expect(report.status).toBe(200);
    expect(report.body.events.map((event) => event.name)).toEqual([...JAM_FUNNEL_EVENTS]);
    const byName = Object.fromEntries(report.body.events.map((event) => [event.name, event]));
    expect(byName.beta_signup).toMatchObject({ total: 1, people: 1 });
    expect(byName.owner_notice_sent).toMatchObject({ total: 1, people: 1 });
    expect(byName.channel_created).toMatchObject({ total: 1, people: 1 });
    expect(byName.part_sent).toMatchObject({ total: 2, people: 2 });
    expect(byName.song_opened_by_other).toMatchObject({ total: 1, people: 1 });
    expect(byName.studio_opened).toMatchObject({ total: 0, people: 0 });
    expect(report.body.daily.find((row) => row.name === "part_sent")).toMatchObject({ total: 2, people: 2 });
    expect(report.body.daily.find((row) => row.name === "part_sent")!.day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(report.body.songsWithTwoPeople).toBe(1);
    expect(report.body.servers).toHaveLength(1);
    expect(report.body.servers[0]).toMatchObject({ serverId, serverName: "Sessão do sodtz" });
    for (const key of ["notifiedAt", "channelCreatedAt", "firstPartAt", "secondPersonPartAt"]) {
      expect(typeof report.body.servers[0]![key], key).toBe("string");
    }
    // Counts and server names only: no account id appears anywhere in the answer.
    const text = JSON.stringify(report.body);
    for (const user of [owner, bob, stranger]) {
      expect(text).not.toContain(user.id);
    }

    // The window is clamped, and the read needs the machine token.
    expect((await call<{ days: number }>("machine", "GET", "/api/admin/jam-funnel?days=99999")).body.days).toBe(90);
    expect((await call<{ days: number }>("machine", "GET", "/api/admin/jam-funnel?days=abc")).body.days).toBe(14);
    expect((await call(bob, "GET", "/api/admin/jam-funnel")).status).toBeGreaterThanOrEqual(401);
  });

  it("the read answers with the flag off too, and says so", async () => {
    const report = await call<{ enabled: boolean }>("machine", "GET", "/api/admin/jam-funnel");
    expect(report.status).toBe(200);
    expect(report.body.enabled).toBe(false);
  });

  // ------------------------------------------------------------ retention

  it("the daily prune deletes what is past 90 days and keeps the rest; an account delete keeps the count", async () => {
    await funnelOn();
    await getPool().query(
      `INSERT INTO jam_funnel_events (user_id, server_id, name, created_at) VALUES
         ($1, $2, 'studio_opened', NOW() - INTERVAL '91 days'),
         ($1, $2, 'studio_opened', NOW() - INTERVAL '89 days'),
         ($1, $2, 'record_started', NOW())`,
      [bob.id, serverId],
    );
    expect(await pruneJamFunnelEvents()).toBe(1);
    expect(await rows()).toHaveLength(2);
    // Runs whatever the flag says.
    await funnelOn(false);
    await getPool().query(
      `INSERT INTO jam_funnel_events (user_id, name, created_at) VALUES ($1, 'studio_opened', NOW() - INTERVAL '100 days')`,
      [bob.id],
    );
    expect(await pruneJamFunnelEvents()).toBe(1);

    await getPool().query(`DELETE FROM users WHERE id = $1`, [bob.id]);
    const left = await rows();
    expect(left).toHaveLength(2);
    expect(left.every((row) => row.user_id === null)).toBe(true);
  });
});
