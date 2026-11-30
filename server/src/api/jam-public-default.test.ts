import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  jamPublicChannelOfferSchema,
  jamPublicMeConfigSchema,
  jamUploadTicketSchema,
  Permission,
  type JamSongSummary,
} from "@pqp/shared";

/**
 * THE START SHEET'S "Aparecer no jam.pqp.gg" RULE, on a real Postgres over HTTP.
 *
 * What is pinned, with the flag set the way production sets it (a `feature_flags` row read after
 * `startFeatureFlags()`, pitfall 12) and never through the environment:
 *   - `defaultInCommunities` on the signed-in config follows `jam_public_default_in_communities`
 *     and never rides without `jam_public`;
 *   - `GET /api/jam-public/channel-offer`: offered everywhere @everyone can view the channel and
 *     the flag `jam_public` is on, ON BY DEFAULT only in a public community (address, not
 *     suspended, communities on) with the new flag on, and NEVER offered in a private channel (the
 *     channel's own flag or an @everyone VIEW denial), in a community or anywhere else;
 *   - a publish that says it comes from the start sheet is refused for a channel @everyone cannot
 *     view, on the server and not only in the sheet;
 *   - a song with an artist (a cover) is treated exactly like an original: covers are allowed on the
 *     public site, so it publishes (channel song and standalone jam alike), through the same rules.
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
delete process.env.JAM_CHANNELS;
delete process.env.JAM_PUBLIC;
delete process.env.JAM_PUBLIC_DEFAULT_IN_COMMUNITIES;
delete process.env.READ_CACHE;
delete process.env.CONTENT_SCAN_PROVIDER;
delete process.env.JAM_PUBLIC_MEDIA_BASE_URL;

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
const { resetJamPublicCountersForTests, sweepJamPublic } = await import("../services/jam-public.js");
const { takeJamPublicNoticesForTests } = await import("../services/jam-public-notify.js");

// ------------------------------------------------------------ fake storage

const objects = new Map<string, { type: string; body: Buffer }>();
let s3: Server;
const BUCKET = "jam-public-default-test";

function startFakeS3(): Promise<string> {
  s3 = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const key = decodeURIComponent(url.pathname.replace(`/${BUCKET}/`, ""));
    if (req.method === "PUT") {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        objects.set(key, { type: String(req.headers["content-type"] ?? ""), body: Buffer.concat(chunks) });
        res.writeHead(200).end();
      });
      return;
    }
    const found = objects.get(key);
    if (!found) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-length": found.body.length, "content-type": found.type });
    res.end(req.method === "HEAD" ? undefined : found.body);
  });
  return new Promise((resolve) =>
    s3.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(s3.address() as AddressInfo).port}`)),
  );
}

// ------------------------------------------------------------------- harness

type Actor = { id: string; clerk_id: string };

let http: Server;
let baseUrl: string;
let alice: Actor; // owns the server, starts the songs
let bob: Actor; // member
let eve: Actor; // not a member
let serverId: string;
let jamId: string;

interface Reply<T = Record<string, unknown>> {
  status: number;
  body: T;
}

async function call<T = Record<string, unknown>>(
  as: Actor | null,
  method: string,
  path: string,
  body?: unknown,
): Promise<Reply<T>> {
  stubs.actor = as;
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(as ? { Authorization: "Bearer test" } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : {}) as T };
}

async function upload(as: Actor, song: string): Promise<string> {
  const bytes = Buffer.from(`audio-${Math.random()}`);
  const ticket = await call(as, "POST", `/api/jam-songs/${song}/uploads`, {
    kind: "audio",
    contentType: "audio/flac",
    byteSize: bytes.length,
  });
  expect(ticket.status, JSON.stringify(ticket.body)).toBe(201);
  const parsed = jamUploadTicketSchema.parse(ticket.body);
  const put = await fetch(parsed.uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": "audio/flac" },
    body: new Uint8Array(bytes),
  });
  expect(put.status).toBe(200);
  return parsed.uploadId;
}

async function addTrack(as: Actor, song: string, instrument = "guitar", extra: Record<string, unknown> = {}) {
  const audioUploadId = await upload(as, song);
  return call(as, "POST", `/api/jam-songs/${song}/tracks`, {
    instrument,
    audioUploadId,
    durationMs: 30_000,
    peaks: [0.1, 0.5, 0.9],
    ...extra,
  });
}

/** A channel song by `as`, in `channel`, with their first part. */
async function channelSong(as: Actor, channel: string, extra: Record<string, unknown> = {}) {
  const created = await call<{ song: JamSongSummary }>(as, "POST", `/api/channels/${channel}/jam-songs`, {
    title: "Fim de tarde",
    ...extra,
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const id = created.body.song.id;
  expect((await addTrack(as, id)).status).toBe(201);
  return id;
}

const publish = (as: Actor, song: string, body: Record<string, unknown> = {}) =>
  call<{ publication: { status: string } | null; error?: string }>(
    as,
    "PUT",
    `/api/jam-songs/${song}/public`,
    body,
  );

const offer = (as: Actor | null, channel: string) =>
  call<{ offered: boolean; defaultOn: boolean }>(as, "GET", `/api/jam-public/channel-offer?channelId=${channel}`);

const config = async (as: Actor) => jamPublicMeConfigSchema.parse((await call(as, "GET", "/api/jam-public/config")).body);

const publicOn = (on: boolean | null) => setGlobalFlag("jam_public", on, { kind: "dashboard" });
const defaultOn = (on: boolean | null) =>
  setGlobalFlag("jam_public_default_in_communities", on, { kind: "dashboard" });

/** Make the server a public community: an address, listed or not does not matter for the rule. */
async function makeCommunity(options: { slug?: string | null; suspended?: boolean } = {}) {
  await getPool().query(
    `UPDATE servers SET is_community = TRUE, community_slug = $2, is_community_suspended = $3 WHERE id = $1`,
    [serverId, options.slug === undefined ? "banda" : options.slug, options.suspended === true],
  );
}

async function makeChannel(name: string, extra: Record<string, unknown> = {}): Promise<string> {
  const reply = await call<{ channel: { id: string } }>(alice, "POST", `/api/servers/${serverId}/channels`, {
    name,
    type: "jam",
    ...extra,
  });
  expect(reply.status, JSON.stringify(reply.body)).toBe(201);
  return reply.body.channel.id;
}

describeDb("the start sheet's switch for a channel song", () => {
  beforeAll(async () => {
    const endpoint = await startFakeS3();
    process.env.S3_ENDPOINT = endpoint;
    process.env.S3_BUCKET = BUCKET;
    process.env.S3_ACCESS_KEY_ID = "jam-public-default-test";
    process.env.S3_SECRET_ACCESS_KEY = "jam-public-default-test-secret";
    process.env.S3_FORCE_PATH_STYLE = "true";
    await initDb();
    http = createServer((req, res) => {
      const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
      void handleApi(req, res, pathname);
    });
    await new Promise<void>((done) => http.listen(0, done));
    baseUrl = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((done) => http.close(() => done()));
    await new Promise<void>((done) => s3.close(() => done()));
    for (const name of ["S3_ENDPOINT", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY", "S3_FORCE_PATH_STYLE"]) {
      delete process.env[name];
    }
    delete process.env.COMMUNITIES_ENABLED;
    resetFeatureFlagsForTests();
    await closePool();
  });

  beforeEach(async () => {
    resetApiRateLimits();
    resetFeatureFlagsForTests();
    resetJamPublicCountersForTests();
    takeJamPublicNoticesForTests();
    process.env.JAM_PUBLIC_MIN_ACCOUNT_AGE_HOURS = "0";
    process.env.COMMUNITIES_ENABLED = "true";
    await resetSharedRateLimit("jam-song");
    await resetSharedRateLimit("jam-upload");
    objects.clear();
    await getPool().query(
      `TRUNCATE users, servers, channels, messages, server_members, server_bans,
                channel_members, channel_reads, channel_overwrites, roles,
                member_roles, audit_log, member_timeouts, feature_flags,
                feature_flag_overrides, feature_flag_audit, reports,
                jam_public_audit, jam_public_quarantine
       RESTART IDENTITY CASCADE`,
    );
    const make = async (name: string) =>
      (await upsertUser({ clerkId: `clerk_jd_${name}`, displayName: name, avatarUrl: null })) as Actor;
    alice = await make("Alice");
    bob = await make("Bob");
    eve = await make("Eve");
    serverId = (await createPqpServer("Banda", alice.id)).server.id;
    await getPool().query(`INSERT INTO server_members (server_id, user_id, role) VALUES ($1, $2, 'member')`, [
      serverId,
      bob.id,
    ]);
    await startFeatureFlags();
    await setServerFlagOverride("jam_channels", serverId, true, { kind: "dashboard" });
    jamId = await makeChannel("jam");
  });

  describe("the config", () => {
    it("says defaultInCommunities only while both flags are on", async () => {
      expect((await config(alice)).defaultInCommunities).toBe(false);
      await defaultOn(true);
      // The new flag rides on `jam_public`: on its own it says nothing.
      expect((await config(alice)).defaultInCommunities).toBe(false);
      await publicOn(true);
      expect((await config(alice)).defaultInCommunities).toBe(true);
      await defaultOn(false);
      expect((await config(alice)).defaultInCommunities).toBe(false);
    });
  });

  describe("GET /api/jam-public/channel-offer", () => {
    it("offers nothing while jam_public is off", async () => {
      await defaultOn(true);
      await makeCommunity();
      const answer = await offer(alice, jamId);
      expect(answer.status).toBe(200);
      expect(jamPublicChannelOfferSchema.parse(answer.body)).toEqual({ offered: false, defaultOn: false, showOriginDefault: false });
    });

    it("a private friend server is offered the switch and it starts off, with the new flag on or off", async () => {
      await publicOn(true);
      expect((await offer(bob, jamId)).body).toEqual({ offered: true, defaultOn: false, showOriginDefault: false });
      await defaultOn(true);
      expect((await offer(bob, jamId)).body).toEqual({ offered: true, defaultOn: false, showOriginDefault: false });
    });

    it("a public community starts it on only with jam_public_default_in_communities on", async () => {
      await publicOn(true);
      await makeCommunity();
      expect((await offer(bob, jamId)).body).toEqual({ offered: true, defaultOn: false, showOriginDefault: true });
      await defaultOn(true);
      expect((await offer(bob, jamId)).body).toEqual({ offered: true, defaultOn: true, showOriginDefault: true });
      expect((await offer(alice, jamId)).body).toEqual({ offered: true, defaultOn: true, showOriginDefault: true });
    });

    it("a community with no address, a suspended one, or communities turned off is not a public community", async () => {
      await publicOn(true);
      await defaultOn(true);
      await makeCommunity({ slug: null });
      expect((await offer(bob, jamId)).body).toEqual({ offered: true, defaultOn: false, showOriginDefault: false });
      await makeCommunity({ suspended: true });
      expect((await offer(bob, jamId)).body).toEqual({ offered: true, defaultOn: false, showOriginDefault: false });
      await makeCommunity();
      process.env.COMMUNITIES_ENABLED = "false";
      expect((await offer(bob, jamId)).body).toEqual({ offered: true, defaultOn: false, showOriginDefault: false });
    });

    it("a private channel never offers it, even inside a public community", async () => {
      await publicOn(true);
      await defaultOn(true);
      await makeCommunity();
      const privateId = await makeChannel("so-staff", { isPrivate: true });
      expect((await offer(alice, privateId)).body).toEqual({ offered: false, defaultOn: false, showOriginDefault: false });
    });

    it("a channel @everyone cannot VIEW through an overwrite never offers it", async () => {
      await publicOn(true);
      await defaultOn(true);
      await makeCommunity();
      const hidden = await makeChannel("fechado");
      const everyone = await getPool().query<{ id: string }>(
        `SELECT id FROM roles WHERE server_id = $1 AND is_everyone`,
        [serverId],
      );
      await getPool().query(
        `INSERT INTO channel_overwrites (channel_id, target_type, target_id, allow, deny)
         VALUES ($1, 'role', $2, 0, $3)`,
        [hidden, everyone.rows[0]!.id, Permission.VIEW_CHANNEL.toString()],
      );
      // The owner can still open it, and is told there is nothing to offer.
      expect((await offer(alice, hidden)).body).toEqual({ offered: false, defaultOn: false, showOriginDefault: false });
    });

    it("answers 404 for a channel the caller cannot open, and for a malformed id", async () => {
      await publicOn(true);
      expect((await offer(eve, jamId)).status).toBe(404);
      expect((await offer(alice, "not-a-channel")).status).toBe(404);
    });
  });

  describe("publishing from the start sheet", () => {
    it("is refused for a channel @everyone cannot view", async () => {
      await publicOn(true);
      const privateId = await makeChannel("so-staff", { isPrivate: true });
      const song = await channelSong(alice, privateId);
      const refused = await publish(alice, song, { fromStart: true });
      expect(refused.status).toBe(403);
      expect(refused.body.error).toBe("jam_public_channel_private");
      const none = await call<{ publication: unknown }>(alice, "GET", `/api/jam-songs/${song}/public`);
      expect(none.body.publication).toBeNull();
    });

    it("goes through for an original in a channel everybody can view", async () => {
      await publicOn(true);
      await makeCommunity();
      const song = await channelSong(alice, jamId);
      const published = await publish(alice, song, { fromStart: true });
      expect(published.status, JSON.stringify(published.body)).toBe(200);
      expect(published.body.publication?.status).toBe("live");
    });

    it("carries the starter's picture choice in the same transaction, so there is no instant with it public", async () => {
      await publicOn(true);
      const song = await channelSong(alice, jamId);
      const published = await publish(alice, song, { fromStart: true, consent: "audio_only" });
      expect(published.status, JSON.stringify(published.body)).toBe(200);
      const read = await call<{ publication: { parts: Array<{ consent: string }> } }>(
        alice,
        "GET",
        `/api/jam-songs/${song}/public`,
      );
      expect(read.body.publication.parts.map((part) => part.consent)).toEqual(["audio_only"]);
      const stored = await getPool().query<{ choice: string }>(
        `SELECT choice FROM jam_public_consents WHERE song_id = $1 AND user_id = $2`,
        [song, alice.id],
      );
      expect(stored.rows.map((row) => row.choice)).toEqual(["audio_only"]);
      // A retry that says something else replaces the answer (the first call committed as yes, then failed).
      const retried = await channelSong(alice, jamId);
      expect((await publish(alice, retried, { fromStart: true, consent: "yes" })).status).toBe(200);
      expect((await publish(alice, retried, { fromStart: true, consent: "audio_only" })).status).toBe(200);
      const swapped = await getPool().query<{ choice: string }>(
        `SELECT choice FROM jam_public_consents WHERE song_id = $1 AND user_id = $2`,
        [retried, alice.id],
      );
      expect(swapped.rows.map((row) => row.choice)).toEqual(["audio_only"]);
      // ... and a republish that says nothing leaves what the starter answered.
      expect((await publish(alice, retried, { fromStart: true })).status).toBe(200);
      const kept = await getPool().query<{ choice: string }>(
        `SELECT choice FROM jam_public_consents WHERE song_id = $1 AND user_id = $2`,
        [retried, alice.id],
      );
      expect(kept.rows.map((row) => row.choice)).toEqual(["audio_only"]);
      // Left out, the answer is the yes it always was.
      const other = await channelSong(alice, jamId);
      expect((await publish(alice, other, { fromStart: true })).status).toBe(200);
      const yes = await getPool().query<{ choice: string }>(
        `SELECT choice FROM jam_public_consents WHERE song_id = $1 AND user_id = $2`,
        [other, alice.id],
      );
      expect(yes.rows.map((row) => row.choice)).toEqual(["yes"]);
    });

    it("keeps every rule of the existing path: not the starter, the flag, a blocked account", async () => {
      const song = await channelSong(alice, jamId);
      expect((await publish(alice, song, { fromStart: true })).body.error).toBe("jam_public_off");
      await publicOn(true);
      expect((await publish(bob, song, { fromStart: true })).body.error).toBe("jam_public_not_starter");
      await getPool().query(`INSERT INTO jam_public_blocks (user_id) VALUES ($1)`, [alice.id]);
      expect((await publish(alice, song, { fromStart: true })).body.error).toBe("jam_public_blocked");
    });

    it("a new account's song still waits for review", async () => {
      await publicOn(true);
      process.env.JAM_PUBLIC_MIN_ACCOUNT_AGE_HOURS = "72";
      const song = await channelSong(alice, jamId);
      const published = await publish(alice, song, { fromStart: true });
      expect(published.status).toBe(200);
      expect(published.body.publication?.status).toBe("review");
    });
  });

  describe("a channel @everyone cannot view is never published, by any path", () => {
    async function denyEveryoneView(channelId: string) {
      const everyone = await getPool().query<{ id: string }>(
        `SELECT id FROM roles WHERE server_id = $1 AND is_everyone`,
        [serverId],
      );
      await getPool().query(
        `INSERT INTO channel_overwrites (channel_id, target_type, target_id, allow, deny)
         VALUES ($1, 'role', $2, 0, $3)`,
        [channelId, everyone.rows[0]!.id, Permission.VIEW_CHANNEL.toString()],
      );
    }

    it("the song's own publish (no fromStart) is refused in a private channel, and nothing is written", async () => {
      await publicOn(true);
      const privateId = await makeChannel("so-staff", { isPrivate: true });
      const song = await channelSong(alice, privateId);
      for (const body of [{}, { showOrigin: true }, { fromStart: true }]) {
        const refused = await publish(alice, song, body);
        expect(refused.status, JSON.stringify(body)).toBe(403);
        expect(refused.body.error).toBe("jam_public_channel_private");
      }
      const none = await call<{ publication: unknown }>(alice, "GET", `/api/jam-songs/${song}/public`);
      expect(none.body.publication).toBeNull();
      const rows = await getPool().query(`SELECT 1 FROM jam_public_songs WHERE song_id = $1`, [song]);
      expect(rows.rowCount).toBe(0);
    });

    it("a channel @everyone cannot VIEW through its own overwrite is refused", async () => {
      await publicOn(true);
      const hidden = await makeChannel("fechado");
      await denyEveryoneView(hidden);
      const song = await channelSong(alice, hidden);
      expect((await publish(alice, song)).body.error).toBe("jam_public_channel_private");
    });

    it("a channel under a category @everyone cannot VIEW is refused", async () => {
      await publicOn(true);
      const category = await call<{ channel: { id: string } }>(alice, "POST", `/api/servers/${serverId}/channels`, {
        name: "Staff",
        type: "category",
      });
      expect(category.status).toBe(201);
      await denyEveryoneView(category.body.channel.id);
      const inside = await makeChannel("dentro", { parentId: category.body.channel.id });
      const song = await channelSong(alice, inside);
      expect((await publish(alice, song)).body.error).toBe("jam_public_channel_private");
    });

    it("a server where @everyone lacks VIEW_CHANNEL is not reachable: refused", async () => {
      await publicOn(true);
      await getPool().query(`UPDATE roles SET permissions = permissions & ~$2::bigint WHERE server_id = $1 AND is_everyone`, [
        serverId,
        Permission.VIEW_CHANNEL.toString(),
      ]);
      const song = await channelSong(alice, jamId);
      expect((await publish(alice, song)).body.error).toBe("jam_public_channel_private");
    });

    it("a song already public stops being served the moment its channel becomes private, and is unpublished with the starter told why", async () => {
      await publicOn(true);
      await makeCommunity();
      const song = await channelSong(alice, jamId);
      expect((await publish(alice, song)).status).toBe(200);
      const listed = async () => {
        const reply = await call<{ songs: Array<{ id: string }> }>(null, "GET", "/api/public/jams");
        return reply.body.songs.map((one) => one.id);
      };
      expect(await listed()).toContain(song);
      takeJamPublicNoticesForTests();
      const flipped = await call(alice, "PATCH", `/api/channels/${jamId}`, { isPrivate: true });
      expect(flipped.status, JSON.stringify(flipped.body)).toBe(200);
      // Out of the very next read, and the detail answers 404 like any song that is not public.
      expect(await listed()).not.toContain(song);
      expect((await call(null, "GET", `/api/public/jams/${song}`)).status).toBe(404);
      // The publication is closed and the starter was told, with the reason.
      const publication = await call<{ publication: { status: string } | null }>(alice, "GET", `/api/jam-songs/${song}/public`);
      expect(publication.body.publication?.status).toBe("unpublished");
      const told = takeJamPublicNoticesForTests().filter((one) => one.userId === alice.id && one.notice.kind === "unpublished");
      expect(told).toHaveLength(1);
      expect(told[0]!.notice.reason).toMatch(/canal/i);
      // And it cannot come back while the channel stays private.
      expect((await publish(alice, song)).body.error).toBe("jam_public_channel_private");
    });

    it("closes every song of the channel in one batch, each told and audited by the system", async () => {
      await publicOn(true);
      const songs = [await channelSong(alice, jamId), await channelSong(alice, jamId), await channelSong(alice, jamId)];
      for (const song of songs) {
        expect((await publish(alice, song)).status).toBe(200);
      }
      takeJamPublicNoticesForTests();
      expect((await call(alice, "PATCH", `/api/channels/${jamId}`, { isPrivate: true })).status).toBe(200);
      const told = takeJamPublicNoticesForTests().filter((one) => one.notice.kind === "unpublished");
      expect(told.map((one) => one.notice.songId).sort()).toEqual([...songs].sort());
      const audit = await getPool().query<{ actor_kind: string; reason: string }>(
        `SELECT actor_kind, reason FROM jam_public_audit WHERE action = 'unpublish' AND song_id = ANY($1::uuid[])`,
        [songs],
      );
      expect(audit.rows).toHaveLength(3);
      expect(audit.rows.every((row) => row.actor_kind === "system" && row.reason === "channel_closed")).toBe(true);
      // Nothing left to close: a second pass changes nothing and tells nobody again.
      takeJamPublicNoticesForTests();
      expect(await sweepJamPublic()).toMatchObject({ orphans: 0 });
      expect(takeJamPublicNoticesForTests().filter((one) => one.notice.kind === "unpublished")).toHaveLength(0);
    });

    it("a channel closed by a plain flag write (no hook) still writes no publication", async () => {
      await publicOn(true);
      const song = await channelSong(alice, jamId);
      // (The in-transaction recheck, `FOR SHARE` on the channel row, closes the gap between the gate and the write;
      // a race that narrow is covered by reading, and by the sweep, not by a test that could not hit it.)
      await getPool().query(`UPDATE channels SET is_private = TRUE WHERE id = $1`, [jamId]);
      const refused = await publish(alice, song);
      expect(refused.status).toBe(403);
      const rows = await getPool().query(`SELECT 1 FROM jam_public_songs WHERE song_id = $1`, [song]);
      expect(rows.rowCount).toBe(0);
    });

    it("an overwrite that hides the channel later has the same effect, and the minute sweep is the backstop for everything else", async () => {
      await publicOn(true);
      const song = await channelSong(alice, jamId);
      expect((await publish(alice, song)).status).toBe(200);
      // A change no hook sees (a raw role edit): the read stops serving it at once, the sweep closes it.
      await getPool().query(`UPDATE roles SET permissions = permissions & ~$2::bigint WHERE server_id = $1 AND is_everyone`, [
        serverId,
        Permission.VIEW_CHANNEL.toString(),
      ]);
      expect((await call(null, "GET", `/api/public/jams/${song}`)).status).toBe(404);
      await sweepJamPublic();
      const publication = await call<{ publication: { status: string } | null }>(alice, "GET", `/api/jam-songs/${song}/public`);
      expect(publication.body.publication?.status).toBe("unpublished");
    });
  });

  describe("what a publish shows of the server it came from", () => {
    const originOf = async (song: string) => {
      const reply = await call<{ songs: Array<{ id: string; origin: { name: string; slug: string | null } | null }> }>(
        null,
        "GET",
        "/api/public/jams",
      );
      return reply.body.songs.find((one) => one.id === song)?.origin ?? null;
    };

    it("a private friend server's name is not printed on the open web unless the starter turns it on", async () => {
      await publicOn(true);
      const song = await channelSong(alice, jamId);
      const published = await publish(alice, song);
      expect(published.status).toBe(200);
      expect(await originOf(song)).toBeNull();
      const stored = await call<{ publication: { showOrigin: boolean } }>(alice, "GET", `/api/jam-songs/${song}/public`);
      expect(stored.body.publication.showOrigin).toBe(false);
      // The starter's own switch still works, both ways.
      const on = await call(alice, "PATCH", `/api/jam-songs/${song}/public`, { showOrigin: true });
      expect(on.status).toBe(200);
      expect((await originOf(song))?.name).toBe("Banda");
      const explicit = await channelSong(alice, jamId);
      expect((await publish(alice, explicit, { showOrigin: true })).status).toBe(200);
      expect((await originOf(explicit))?.name).toBe("Banda");
    });

    it("a public community stays on by default", async () => {
      await publicOn(true);
      await makeCommunity();
      const song = await channelSong(alice, jamId);
      expect((await publish(alice, song)).status).toBe(200);
      expect((await originOf(song))?.name).toBe("Banda");
      expect((await offer(alice, jamId)).body).toEqual({ offered: true, defaultOn: false, showOriginDefault: true });
    });

    it("the offer says what a hand-made publish will show", async () => {
      await publicOn(true);
      expect((await offer(alice, jamId)).body).toEqual({ offered: true, defaultOn: false, showOriginDefault: false });
    });
  });

  describe("covers are allowed", () => {
    it("publishes a channel song with an artist exactly like an original, from the start sheet or the song's own sheet", async () => {
      await publicOn(true);
      await makeCommunity();
      const song = await channelSong(alice, jamId, { artist: "The Strokes" });
      const fromStart = await publish(alice, song, { fromStart: true });
      expect(fromStart.status, JSON.stringify(fromStart.body)).toBe(200);
      expect(fromStart.body.publication?.status).toBe("live");
      const other = await channelSong(alice, jamId, { artist: "Oasis" });
      expect((await publish(alice, other)).status).toBe(200);
      // The private-channel refusal does not care about the artist either.
      const privateId = await makeChannel("so-staff", { isPrivate: true });
      const hidden = await channelSong(alice, privateId, { artist: "Oasis" });
      expect((await publish(alice, hidden, { fromStart: true })).body.error).toBe("jam_public_channel_private");
    });

    it("creates a standalone public jam with an artist", async () => {
      await publicOn(true);
      const created = await call(alice, "POST", "/api/jam-public/songs", {
        title: "Last Nite",
        artist: "The Strokes",
        nonce: "a-cover-nonce-000001",
      });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
    });

    it("a taken-down song with an artist can come back, like any other", async () => {
      await publicOn(true);
      const song = await channelSong(alice, jamId, { artist: "The Strokes" });
      expect((await publish(alice, song)).status).toBe(200);
      expect((await call(alice, "DELETE", `/api/jam-songs/${song}/public`)).status).toBe(200);
      expect((await publish(alice, song)).status).toBe(200);
    });
  });

  describe("a later contributor to a public song", () => {
    it("carries their answer, and a part sent with none stays out until they answer", async () => {
      await publicOn(true);
      const song = await channelSong(alice, jamId);
      expect((await publish(alice, song, { fromStart: true })).status).toBe(200);
      const withAnswer = await addTrack(bob, song, "bass", { publicConsent: "yes" });
      expect(withAnswer.status, JSON.stringify(withAnswer.body)).toBe(201);
      const asked = await call<{ publication: { parts: Array<{ authorName: string | null; consent: string }> } }>(
        alice,
        "GET",
        `/api/jam-songs/${song}/public`,
      );
      expect(asked.body.publication.parts.find((part) => part.authorName === "Bob")?.consent).toBe("yes");
      const silent = await addTrack(bob, song, "drums");
      expect(silent.status).toBe(201);
      const still = await call<{ publication: { parts: Array<{ authorName: string | null; consent: string }> } }>(
        alice,
        "GET",
        `/api/jam-songs/${song}/public`,
      );
      // His answer covers all his parts in the song: asked once, applies to the drums too.
      expect(still.body.publication.parts.filter((part) => part.authorName === "Bob")).toHaveLength(2);
    });

    it("\"no, only on the server\" keeps a member's part off the public read, and a visitor cannot say it", async () => {
      await publicOn(true);
      const song = await channelSong(alice, jamId);
      expect((await publish(alice, song)).status).toBe(200);
      const kept = await addTrack(bob, song, "bass", { publicConsent: "no" });
      expect(kept.status, JSON.stringify(kept.body)).toBe(201);
      const stored = await getPool().query<{ choice: string }>(
        `SELECT choice FROM jam_public_consents WHERE song_id = $1 AND user_id = $2`,
        [song, bob.id],
      );
      expect(stored.rows.map((row) => row.choice)).toEqual(["no"]);
      const detail = await call<{ tracks: Array<{ instrument: string }> }>(null, "GET", `/api/public/jams/${song}`);
      expect(detail.body.tracks.map((track) => track.instrument)).toEqual(["guitar"]);
      // Bob still has the part in his server, in the song.
      const inServer = await call<{ tracks: Array<{ instrument: string }> }>(bob, "GET", `/api/jam-songs/${song}`);
      expect(inServer.body.tracks.map((track) => track.instrument).sort()).toEqual(["bass", "guitar"]);
      // A visitor's part exists to be public: "no" is not an answer it can take.
      const audioUploadId = await upload(eve, song);
      const refused = await call<{ error?: string }>(eve, "POST", `/api/jam-songs/${song}/tracks`, {
        instrument: "drums",
        audioUploadId,
        durationMs: 30_000,
        peaks: [0.1, 0.5, 0.9],
        publicConsent: "no",
      });
      expect(refused.status).toBe(400);
      expect(refused.body.error).toBe("jam_public_consent_required");
    });
  });
});
