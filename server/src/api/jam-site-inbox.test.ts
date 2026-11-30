import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  jamPublicMeConfigSchema,
  jamPublicSongCreatedSchema,
  jamSiteInboxResponseSchema,
  jamSiteSessionResponseSchema,
  jamUploadTicketSchema,
  publicJamConfigSchema,
  type JamTrack,
} from "@pqp/shared";

/**
 * THE SITE'S INBOX (`jam_site_inbox`, `docs/JAM_SITE.md` "Your Jam on the site").
 *
 * On a real Postgres and over HTTP, with the flag set the way production sets it (a
 * `feature_flags` row read after `startFeatureFlags()`, pitfall 12): the app mints a scoped,
 * read-only token for the site, and the site's one read answers what is waiting on the
 * person's songs, the songs, the parts they sent and where each stands, and the open answers.
 *
 * What is pinned, and why each is a way this could go wrong in production:
 *  - flag off is nothing at all (the route is not matched, the mint is a 404, both configs say
 *    off), so merging it changes nothing until a row says otherwise;
 *  - the token opens THAT route and no other, and a Clerk-style Bearer never reaches it: the
 *    door is answered before the Bearer resolution, and the answer for missing, forged,
 *    expired and deleted-account is one 401;
 *  - the answer is per person (`no-store`), carries first names only, and never a part that
 *    is not the person's to see;
 *  - the account marker (`siteOrigin`) comes from the first-touch acquisition's `site: "jam"`
 *    and nothing else, once.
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
delete process.env.JAM_SITE_INBOX;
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
const { resetSharedRateLimit } = await import("../lib/cluster-rate-limit.js");
const { resetFeatureFlagsForTests, setGlobalFlag, startFeatureFlags } = await import("../lib/flags.js");
const { resetJamPublicCountersForTests } = await import("../services/jam-public.js");
const { takeJamPublicNoticesForTests, takeJamTakeDecisionsForTests } = await import("../services/jam-public-notify.js");
const { recordAcquisition } = await import("../services/acquisition.js");
const { adminBlockJamPublisher } = await import("../services/jam-public.js");
const { deleteAccount } = await import("../services/account.js");
const { mintJamSiteToken, verifyJamSiteToken, JAM_SITE_TOKEN_TTL_MS } = await import("../services/jam-site-token.js");
const { resetJamSiteRateLimits } = await import("./jam-public-routes.js");

// ------------------------------------------------------------ fake storage

const objects = new Map<string, { type: string; body: Buffer }>();
let s3: Server;
const BUCKET = "jam-site-inbox-test";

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
    s3.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(s3.address() as AddressInfo).port}`)),
  );
}

// ------------------------------------------------------------------- harness

type Actor = { id: string; clerk_id: string };

let http: Server;
let baseUrl: string;
let starter: Actor;
let taker: Actor;
let other: Actor;

async function call<T = Record<string, unknown>>(
  as: Actor | null,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: T; headers: Headers }> {
  stubs.actor = as;
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(as ? { Authorization: "Bearer test" } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : {}) as T, headers: response.headers };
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

async function addTrack(as: Actor, song: string, instrument: string) {
  const audioUploadId = await upload(as, song);
  return call<{ track: JamTrack; error?: string }>(as, "POST", `/api/jam-songs/${song}/tracks`, {
    instrument,
    audioUploadId,
    durationMs: 30_000,
    peaks: [0.1, 0.5, 0.9],
    publicConsent: "yes",
  });
}

async function startSong(title = "Fim de tarde"): Promise<string> {
  const created = await call(starter, "POST", "/api/jam-public/songs", {
    title,
    joinMode: "wanted",
    wantedInstruments: ["bass", "vocals"],
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const song = jamPublicSongCreatedSchema.parse(created.body).song.id;
  const first = await addTrack(starter, song, "guitar");
  expect(first.status, JSON.stringify(first.body)).toBe(201);
  return song;
}

const flag = (key: "jam_public" | "jam_site_inbox" | "jam_take_notices", on: boolean | null) =>
  setGlobalFlag(key, on, { kind: "dashboard" });

async function mint(as: Actor): Promise<string> {
  const reply = await call(as, "POST", "/api/jam-site/session");
  expect(reply.status, JSON.stringify(reply.body)).toBe(200);
  return jamSiteSessionResponseSchema.parse(reply.body).token;
}

/** The site's read: no session, only the scoped token as the Bearer. */
async function inboxWith(token: string | null) {
  return call(null, "GET", "/api/jam-site/inbox", undefined, token ? { Authorization: `Bearer ${token}` } : {});
}

async function inboxOf(as: Actor) {
  const reply = await inboxWith(await mint(as));
  expect(reply.status, JSON.stringify(reply.body)).toBe(200);
  return jamSiteInboxResponseSchema.parse(reply.body);
}

describeDb("the Jam site's inbox", () => {
  beforeAll(async () => {
    const endpoint = await startFakeS3();
    process.env.S3_ENDPOINT = endpoint;
    process.env.S3_BUCKET = BUCKET;
    process.env.S3_ACCESS_KEY_ID = "jam-site-inbox-test";
    process.env.S3_SECRET_ACCESS_KEY = "jam-site-inbox-test-secret";
    process.env.S3_FORCE_PATH_STYLE = "true";
    process.env.CLERK_SECRET_KEY = "sk_test_jam_site_inbox_secret";
    await initDb();
    http = createServer((req, res) => {
      const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
      void handleApi(req, res, pathname);
    });
    await new Promise<void>((done) => http.listen(0, "127.0.0.1", done));
    baseUrl = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    if (http?.listening) {
      await new Promise<void>((done) => http.close(() => done()));
    }
    await new Promise<void>((done) => s3.close(() => done()));
    for (const name of [
      "S3_ENDPOINT",
      "S3_BUCKET",
      "S3_ACCESS_KEY_ID",
      "S3_SECRET_ACCESS_KEY",
      "S3_FORCE_PATH_STYLE",
      "CLERK_SECRET_KEY",
      "JAM_PUBLIC_MIN_ACCOUNT_AGE_HOURS",
    ]) {
      delete process.env[name];
    }
    resetFeatureFlagsForTests();
    await closePool();
  });

  beforeEach(async () => {
    resetApiRateLimits();
    resetJamSiteRateLimits();
    resetFeatureFlagsForTests();
    resetJamPublicCountersForTests();
    takeJamPublicNoticesForTests();
    takeJamTakeDecisionsForTests();
    process.env.JAM_PUBLIC_MIN_ACCOUNT_AGE_HOURS = "72";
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
      (await upsertUser({ clerkId: `clerk_jsi_${name}`, displayName: name, avatarUrl: null })) as Actor;
    starter = await make("Rafael Silva");
    taker = await make("Bruna Costa");
    other = await make("Other");
    await getPool().query(`UPDATE users SET created_at = NOW() - INTERVAL '30 days' WHERE id = ANY($1::uuid[])`, [
      [starter.id, taker.id, other.id],
    ]);
    await startFeatureFlags();
    await flag("jam_public", true);
    await setGlobalFlag("jam_public_new_account_review", false, { kind: "dashboard" });
    await flag("jam_site_inbox", true);
  });

  it("flag off is nothing: no route, no mint, both configs say off", async () => {
    const song = await startSong();
    const token = await mint(starter);
    await flag("jam_site_inbox", false);

    // The read is not matched at all: the 401 an unknown path gets, with a perfectly good token.
    expect((await inboxWith(token)).status).toBe(401);
    expect((await call(starter, "POST", "/api/jam-site/session")).status).toBe(404);

    const mine = jamPublicMeConfigSchema.parse((await call(starter, "GET", "/api/jam-public/config")).body);
    expect(mine).toMatchObject({ enabled: true, siteInbox: false, siteOrigin: false });
    const site = publicJamConfigSchema.parse((await call(null, "GET", "/api/public/jams/config")).body);
    expect(site).toMatchObject({ enabled: true, inbox: false });
    expect(song).toBeTruthy();

    // It rides on `jam_public`: with that off the inbox flag alone answers nothing either.
    await flag("jam_site_inbox", true);
    await flag("jam_public", false);
    expect((await inboxWith(token)).status).toBe(401);
    expect((await call(null, "GET", "/api/public/jams/config")).body).toMatchObject({ enabled: false, inbox: false });
  });

  it("both configs say on, and the account answers the first name of a part waiting on its song", async () => {
    const mineConfig = jamPublicMeConfigSchema.parse((await call(starter, "GET", "/api/jam-public/config")).body);
    expect(mineConfig).toMatchObject({ siteInbox: true, siteOrigin: false });
    expect(publicJamConfigSchema.parse((await call(null, "GET", "/api/public/jams/config")).body)).toMatchObject({
      inbox: true,
    });

    const song = await startSong();
    expect(await inboxOf(starter)).toMatchObject({ waiting: [], sent: [], answers: [] });

    // Bruna (a stranger to the song) sends a bass; the starter's site is told, by first name only.
    const take = await addTrack(taker, song, "bass");
    expect(take.status, JSON.stringify(take.body)).toBe(201);
    const mineNow = await inboxOf(starter);
    expect(mineNow.waiting).toHaveLength(1);
    expect(mineNow.waiting[0]).toMatchObject({ songId: song, title: "Fim de tarde", count: 1, instruments: ["bass"], from: "Bruna" });
    expect(mineNow.songs).toHaveLength(1);
    expect(mineNow.songs[0]).toMatchObject({ songId: song, title: "Fim de tarde", status: "live", parts: 1 });

    // The sender sees her part waiting, and nothing waiting on any song of hers.
    const hers = await inboxOf(taker);
    expect(hers.waiting).toEqual([]);
    expect(hers.sent).toHaveLength(1);
    expect(hers.sent[0]).toMatchObject({ songId: song, instrument: "bass", state: "waiting", startedBy: "Rafael Silva" });
    // A stranger sees none of it.
    expect(await inboxOf(other)).toMatchObject({ waiting: [], songs: [], sent: [], answers: [] });
  });

  it("a burst is one entry per song with a count, newest sender named, every instrument", async () => {
    const song = await startSong();
    await addTrack(taker, song, "bass");
    await addTrack(other, song, "vocals");
    const waiting = (await inboxOf(starter)).waiting;
    expect(waiting).toHaveLength(1);
    expect(waiting[0]).toMatchObject({ count: 2, from: "Other" });
    expect(waiting[0]!.instruments).toEqual(["bass", "vocals"]);
  });

  it("accepting tells the sender (an answer, the part is 'in'), refusing says so too, and the starter's waiting empties", async () => {
    const song = await startSong();
    const bass = await addTrack(taker, song, "bass");
    const vocals = await addTrack(taker, song, "vocals");
    expect((await call(starter, "PATCH", `/api/jam-tracks/${bass.body.track.id}`, { inMix: true })).status).toBe(200);
    expect((await call(starter, "DELETE", `/api/jam-tracks/${vocals.body.track.id}`)).status).toBe(204);

    await vi.waitFor(async () => {
      const hers = await inboxOf(taker);
      expect(hers.answers.map((one) => one.kind).sort()).toEqual(["accepted", "refused"]);
    });
    const hers = await inboxOf(taker);
    expect(hers.sent.map((one) => [one.instrument, one.state]).sort()).toEqual([
      ["bass", "in"],
      ["vocals", "refused"],
    ]);
    const accepted = hers.answers.find((one) => one.kind === "accepted")!;
    expect(accepted).toMatchObject({ songId: song, title: "Fim de tarde", by: "Rafael", instruments: ["bass"], live: true });

    const mineNow = await inboxOf(starter);
    expect(mineNow.waiting).toEqual([]);
    expect(mineNow.songs[0]).toMatchObject({ parts: 2 });
    // Reading is not answering: the app's own notices are still there for the sender.
    const notices = await call(taker, "GET", "/api/jam-public/notices");
    expect((notices.body as { notices: unknown[] }).notices).toHaveLength(2);
  });

  it("the token opens that one route and nothing else, and a forged, expired or foreign one is a plain 401", async () => {
    const token = await mint(starter);
    expect(verifyJamSiteToken(token)).toMatchObject({ userId: starter.id });

    // The same Bearer against a route that resolves a session is nobody: 401, not an answer.
    const asClerk = await call(null, "GET", "/api/jam-public/inbox", undefined, { Authorization: `Bearer ${token}` });
    expect(asClerk.status).toBe(401);
    const write = await call(null, "POST", "/api/jam-site/session", undefined, { Authorization: `Bearer ${token}` });
    expect(write.status).toBe(401);

    // Missing, malformed, tampered (a different account's id), signed with another key, expired.
    expect((await inboxWith(null)).status).toBe(401);
    expect((await inboxWith("garbage")).status).toBe(401);
    expect((await inboxWith(`${token}x`)).status).toBe(401);
    const [prefix, payload, signature] = token.split(".") as [string, string, string];
    const swapped = Buffer.from(JSON.stringify({ u: other.id, e: Date.now() + 60_000, g: 0 })).toString("base64url");
    expect((await inboxWith(`${prefix}.${swapped}.${signature}`)).status).toBe(401);
    expect(payload).not.toBe(swapped);
    const minted = mintJamSiteToken(starter.id, 0, Date.now() - JAM_SITE_TOKEN_TTL_MS - 1000)!;
    expect(verifyJamSiteToken(minted.token)).toBeNull();
    expect((await inboxWith(minted.token)).status).toBe(401);
    // A Clerk-shaped JWT and a playlist-style token are not this token.
    expect((await inboxWith("eyJhbGciOiJSUzI1NiJ9.e30.sig")).status).toBe(401);
    const previous = process.env.CLERK_SECRET_KEY;
    process.env.CLERK_SECRET_KEY = "sk_test_another_key";
    expect(verifyJamSiteToken(token)).toBeNull();
    process.env.CLERK_SECRET_KEY = previous;
    expect(verifyJamSiteToken(token)).toMatchObject({ userId: starter.id });
  });

  it("an account being deleted stops answering at once, and the answer is per person and never cached", async () => {
    const token = await mint(starter);
    const ok = await inboxWith(token);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect(ok.headers.get("x-content-type-options")).toBe("nosniff");
    await getPool().query(`UPDATE users SET deletion_started_at = NOW() WHERE id = $1`, [starter.id]);
    expect((await inboxWith(token)).status).toBe(401);
    // Somebody else's token is unaffected.
    expect((await inboxWith(await mint(other))).status).toBe(200);
  });

  it("the read is bounded: a person cannot loop it", async () => {
    const token = await mint(starter);
    let refused = 0;
    for (let i = 0; i < 40; i += 1) {
      const reply = await inboxWith(token);
      if (reply.status === 429) {
        refused += 1;
        expect(reply.headers.get("retry-after")).not.toBeNull();
      }
    }
    expect(refused).toBeGreaterThan(0);
  });

  it("the mint is for the signed-in account only, and rate limited", async () => {
    expect((await call(null, "POST", "/api/jam-site/session")).status).toBe(401);
    for (let i = 0; i < 10; i += 1) {
      expect((await call(starter, "POST", "/api/jam-site/session")).status).toBe(200);
    }
    expect((await call(starter, "POST", "/api/jam-site/session")).status).toBe(429);
  });

  it("a sign-out ends every token of the account: from the site with its own token, and from the app with the session", async () => {
    const first = await mint(starter);
    const second = await mint(starter);
    expect((await inboxWith(first)).status).toBe(200);
    // "Sair" on the site: the token that proves who is leaving ends them all, itself included.
    const out = await call(null, "POST", "/api/jam-site/signout", undefined, { Authorization: `Bearer ${first}` });
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect((await inboxWith(first)).status).toBe(401);
    expect((await inboxWith(second)).status).toBe(401);
    // Signing out again with a dead token is a plain 401, and another account is untouched.
    expect((await call(null, "POST", "/api/jam-site/signout", undefined, { Authorization: `Bearer ${first}` })).status).toBe(401);
    expect((await inboxWith(await mint(other))).status).toBe(200);
    // Coming back through the app mints a new one that works.
    const again = await mint(starter);
    expect((await inboxWith(again)).status).toBe(200);
    // The app's own sign-out (the session, not the token) does the same.
    expect((await call(starter, "POST", "/api/jam-site/revoke")).status).toBe(200);
    expect((await inboxWith(again)).status).toBe(401);
    // GET is not a sign-out, and a Clerk-shaped caller cannot reach the token's door.
    expect((await call(null, "GET", "/api/jam-site/signout", undefined, { Authorization: `Bearer ${await mint(starter)}` })).status).toBe(405);
  });

  it("a block of the publisher and the start of a deletion end the token too, by the generation and by the read", async () => {
    const token = await mint(taker);
    expect((await inboxWith(token)).status).toBe(200);
    await adminBlockJamPublisher({ userId: taker.id, blocked: true, reason: "test" }, { kind: "dashboard" });
    const epoch = async (id: string) =>
      (await getPool().query<{ e: number }>(`SELECT jam_site_token_epoch AS e FROM users WHERE id = $1`, [id])).rows[0]!.e;
    expect(await epoch(taker.id)).toBe(1);
    expect((await inboxWith(token)).status).toBe(401);
    // Even a token minted at the NEW generation is refused while the account is blocked: the read checks, not only the bump.
    await getPool().query(`DELETE FROM jam_public_blocks WHERE user_id = $1`, [taker.id]);
    const fresh = await mint(taker);
    await getPool().query(`INSERT INTO jam_public_blocks (user_id) VALUES ($1)`, [taker.id]);
    expect((await inboxWith(fresh)).status).toBe(401);
    await getPool().query(`DELETE FROM jam_public_blocks WHERE user_id = $1`, [taker.id]);
    expect((await inboxWith(fresh)).status).toBe(200);
    // Deleting an account ends its tokens as the deletion starts (the Clerk delete is stubbed, so the row may be
    // gone by the time this asks: either way the token answers nothing).
    const doomed = await mint(other);
    expect((await inboxWith(doomed)).status).toBe(200);
    await deleteAccount(other.id, other.clerk_id).catch(() => undefined);
    expect((await inboxWith(doomed)).status).toBe(401);
  });

  it("an unpublished song leaves every part of the inbox: no waiting part, no line to open it, no page to link to", async () => {
    const song = await startSong();
    const bass = await addTrack(taker, song, "bass");
    const vocals = await addTrack(taker, song, "vocals");
    expect((await call(starter, "PATCH", `/api/jam-tracks/${bass.body.track.id}`, { inMix: true })).status).toBe(200);
    await vi.waitFor(async () => expect((await inboxOf(taker)).answers).toHaveLength(1));
    expect((await inboxOf(starter)).waiting).toHaveLength(1);
    expect((await inboxOf(taker)).sent).toHaveLength(2);

    await getPool().query(`UPDATE jam_public_songs SET unpublished_at = NOW() WHERE song_id = $1`, [song]);
    const mineNow = await inboxOf(starter);
    // The badge no longer counts a part on a song nobody can open, and "Ouvir" has nothing to open.
    expect(mineNow.waiting).toEqual([]);
    expect(mineNow.songs).toEqual([]);
    const hers = await inboxOf(taker);
    expect(hers.sent).toEqual([]);
    // The sender's "accepted" line is still there, and says the song is gone instead of linking to it.
    expect(hers.answers).toHaveLength(1);
    expect(hers.answers[0]).toMatchObject({ songId: song, live: false });
    expect(vocals.status).toBe(201);

    // A deleted song has nothing to tell at all.
    await getPool().query(`UPDATE jam_songs SET deleted_at = NOW() WHERE id = $1`, [song]);
    expect((await inboxOf(taker)).answers).toEqual([]);
  });

  it("a block in either direction takes a person out of the inbox: no name, no count, no answer", async () => {
    const song = await startSong();
    const bass = await addTrack(taker, song, "bass");
    const drums = await addTrack(other, song, "vocals");
    expect((await inboxOf(starter)).waiting[0]).toMatchObject({ count: 2 });
    const block = (who: Actor, whom: Actor) =>
      getPool().query(`INSERT INTO user_blocks (user_id, blocked_user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [who.id, whom.id]);

    // The starter blocked the taker: her part is not counted and her name is not the one on the line.
    await block(starter, taker);
    let waiting = (await inboxOf(starter)).waiting;
    expect(waiting).toHaveLength(1);
    expect(waiting[0]).toMatchObject({ count: 1, from: "Other", instruments: ["vocals"] });
    await getPool().query(`DELETE FROM user_blocks`);

    // The taker blocked the starter: the same, from the other side.
    await block(taker, starter);
    waiting = (await inboxOf(starter)).waiting;
    expect(waiting[0]).toMatchObject({ count: 1, from: "Other" });
    // And the taker sees neither the starter's answer nor her own part on the starter's song.
    expect((await call(starter, "PATCH", `/api/jam-tracks/${bass.body.track.id}`, { inMix: true })).status).toBe(200);
    expect((await inboxOf(taker)).sent).toEqual([]);
    expect((await inboxOf(taker)).answers).toEqual([]);
    await getPool().query(`DELETE FROM user_blocks`);
    expect((await inboxOf(taker)).sent).toHaveLength(1);
    expect(drums.status).toBe(201);
  });

  it("with the flag off nothing is written about where an account came from", async () => {
    await flag("jam_site_inbox", false);
    await getPool().query(`UPDATE users SET created_at = NOW() WHERE id = $1`, [other.id]);
    expect(await recordAcquisition(other.id, { ref: "jam", site: "jam", landing: "/app" })).toBe(true);
    const row = await getPool().query<{ at: Date | null; ref: string }>(
      `SELECT jam_site_origin_at AS at, acquisition_ref AS ref FROM users WHERE id = $1`,
      [other.id],
    );
    expect(row.rows[0]).toMatchObject({ at: null, ref: "jam" });
  });

  it("siteOrigin is the first touch's `site: jam` and nothing else, once", async () => {
    const config = async (as: Actor) =>
      jamPublicMeConfigSchema.parse((await call(as, "GET", "/api/jam-public/config")).body);
    await getPool().query(`UPDATE users SET created_at = NOW() WHERE id = ANY($1::uuid[])`, [[taker.id, other.id]]);

    // A clip's `ref` is a jam door too, so the label alone is not the marker.
    expect(await recordAcquisition(taker.id, { ref: "clip-ana", landing: "/app" })).toBe(true);
    expect((await config(taker)).siteOrigin).toBe(false);
    // Came from the site: marked.
    expect(await recordAcquisition(other.id, { ref: "jam", site: "jam", landing: "/app" })).toBe(true);
    expect((await config(other)).siteOrigin).toBe(true);
    // First touch only: a second one changes nothing, either way.
    expect(await recordAcquisition(other.id, { ref: "x", landing: "/" })).toBe(false);
    expect(await recordAcquisition(taker.id, { ref: "jam", site: "jam" })).toBe(false);
    expect((await config(other)).siteOrigin).toBe(true);
    expect((await config(taker)).siteOrigin).toBe(false);
    // And it is read only with the flag on.
    await flag("jam_site_inbox", false);
    expect((await config(other)).siteOrigin).toBe(false);
  });
});
