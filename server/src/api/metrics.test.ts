import { createServer, type Server } from "node:http";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

/**
 * `GET /api/admin/metrics`, over HTTP, both ways in:
 *
 *  - the machine token (`ADMIN_METRICS_TOKEN`), resolved before Clerk runs,
 *    and absent entirely when the variable is unset or too short;
 *  - an instance moderator's session, same predicate as `/api/admin/acquisition`.
 *
 * Everybody else gets a 404, never a 401: the route does not confirm it exists.
 * And the payload is counts: no ids, no clerk ids, no display names.
 */

const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

if (DATABASE_URL) {
  process.env.DATABASE_URL = DATABASE_URL;
}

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
const { resetAdminMetricsCache, isAdminMetricsTokenValid } = await import(
  "../services/metrics.js"
);
const { pinVoiceRoom } = await import("../voice/registry.js");

let server: Server;
let baseUrl: string;

type Actor = { id: string; clerk_id: string };

const TOKEN = "0123456789abcdef0123456789abcdef";

async function call<T = Record<string, unknown>>(
  as: Actor | null,
  path: string,
  authorization = "Bearer test",
): Promise<{ status: number; body: T }> {
  stubs.actor = as;
  const response = await fetch(`${baseUrl}${path}`, {
    method: "GET",
    headers: { Authorization: authorization },
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : {}) as T };
}

/** `product.pushSkipped` for one kind before anything was refused. */
const ZERO_SKIPS = {
  live_socket: 0,
  attentive_socket: 0,
  blocked: 0,
  dnd: 0,
  muted: 0,
  level: 0,
  no_subscription: 0,
  transport_off: 0,
};

interface MetricsBody {
  generatedAt: string;
  cacheTtlSeconds: number;
  version: string | null;
  excludedAccounts: string[];
  users: { total: number; last24h: number; byHour: number[] };
  servers: { total: number; last24h: number };
  messages: {
    last24h: number;
    previous24h: number;
    lastHour: number;
    automated24h: number;
    byHour: number[];
    byScope24h: { dm: number; group: number; server: number };
  };
  calls: {
    joinAttempts: number;
    joinConnected: number;
    joinConnectedByTransport: { mesh: number; livekit: number };
    joinConnectedByScope: { dm: number; group: number; server: number };
    joinRefusedByReason: Record<string, number>;
    rings: number;
    ringsByKind: { dm: number; group: number };
    ringsAnswered: number;
    ringsAnsweredByKind: { dm: number; group: number };
    ringsDeclined: number;
    ringsEndedByReason: { timeout: number; cancelled: number };
  };
  liveHls: {
    startsTotal: number;
    stopsTotal: number;
    restartsScheduled: number;
    restartsExhausted: number;
    playlistRejectedByReason: Record<string, number>;
  };
  runtime: {
    sampledAt: string;
    sockets: number;
    peakSockets: number;
    pool: {
      max: number;
      total: number;
      idle: number;
      waiting: number;
      busy: number;
      pressure: string;
    };
    peakPoolWaiting: number;
    peakPoolBusy: number;
    peakTrackedSince: string;
  };
  distinctSenders24h: number;
  activeTextChannels24h: number;
  channels: { text: number; voice: number; category: number; thread: number };
  voice: {
    activeRooms: number;
    participants: number;
    largestRoomNow: number;
    peakRoomSizeToday: number;
    peakTrackedSince: string;
    backend: string;
    rooms: {
      channel: string | null;
      server: string | null;
      participants: number;
      sharingScreen: number;
      transport: string;
      openedAt: string | null;
      community: { slug: string | null; listed: boolean; suspended: boolean } | null;
      channelId: string;
    }[];
  };
  topServers24h: {
    name: string;
    tagline: string | null;
    channels: number;
    members: number;
    messages24h: number;
  }[];
  acquisition: { days: number; total: number; rows: unknown[] };
  retention: {
    days: number;
    activeWindowDays: number;
    since: string;
    rows: { channel: string | null; signups: number; retained: number }[];
  };
  connections: {
    ofUsers: number;
    anyProvider: number;
    anyProviderPublic: number;
    providers: {
      provider: string;
      enabled: boolean;
      linked: number;
      public: number;
      shared: number;
      hidden: number;
    }[];
  };
  product: {
    friendships: number;
    pendingFriendRequests: number;
    attachments: { total: number; last24h: number };
    invites: { created24h: number; uses: number; joinsByRef7d: Record<string, number> };
    serverJoins: { bySource7d: Record<string, number> };
    push: { web: number; apns: number; fcm: number };
    pushDelivery: Record<
      "web" | "apns" | "fcm",
      { sent: number; failed: number; pruned: number }
    >;
    pushSkipped: Record<string, Record<string, number>>;
    pushAttentionPassed: Record<string, number>;
  };
  imports: {
    discord: {
      total: number;
      last24h: number;
      last7d: number;
      membersJoined7d: number;
      joinedViaImportInvite7d: number;
    };
  };
}

describe("isAdminMetricsTokenValid", () => {
  beforeEach(() => {
    delete process.env.ADMIN_METRICS_TOKEN;
  });

  it("is disabled when the variable is unset or too short", () => {
    expect(isAdminMetricsTokenValid(`Bearer ${TOKEN}`)).toBe(false);
    process.env.ADMIN_METRICS_TOKEN = "short";
    expect(isAdminMetricsTokenValid("Bearer short")).toBe(false);
  });

  it("accepts only the exact token under the Bearer scheme", () => {
    process.env.ADMIN_METRICS_TOKEN = TOKEN;
    expect(isAdminMetricsTokenValid(`Bearer ${TOKEN}`)).toBe(true);
    expect(isAdminMetricsTokenValid(`bearer ${TOKEN}`)).toBe(true);
    expect(isAdminMetricsTokenValid(`Basic ${TOKEN}`)).toBe(false);
    expect(isAdminMetricsTokenValid(`Bearer ${TOKEN}x`)).toBe(false);
    expect(isAdminMetricsTokenValid(`Bearer ${TOKEN.slice(0, -1)}`)).toBe(false);
    expect(isAdminMetricsTokenValid(TOKEN)).toBe(false);
    expect(isAdminMetricsTokenValid(undefined)).toBe(false);
  });
});

describeDb("GET /api/admin/metrics", () => {
  let ana: Actor;
  let operator: Actor;
  let webhook: Actor;
  let textChannelId: string;
  let voiceChannelId: string;

  beforeAll(async () => {
    await initDb();
    server = createServer((req, res) => {
      const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
      void handleApi(req, res, pathname);
    });
    await new Promise<void>((done) => server.listen(0, done));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    delete process.env.INSTANCE_MODERATOR_CLERK_IDS;
    delete process.env.ADMIN_METRICS_TOKEN;
    await new Promise<void>((done) => server.close(() => done()));
    await closePool();
  });

  beforeEach(async () => {
    resetApiRateLimits();
    resetAdminMetricsCache();
    delete process.env.ADMIN_METRICS_TOKEN;
    const pool = getPool();
    await pool.query(`TRUNCATE users RESTART IDENTITY CASCADE`);
    ana = await upsertUser({ clerkId: "clerk-ana", displayName: "Ana", avatarUrl: null });
    operator = await upsertUser({
      clerkId: "clerk-operator",
      displayName: "Operator",
      avatarUrl: null,
    });
    webhook = await upsertUser({
      clerkId: "clerk-webhook",
      displayName: "Deploy bot",
      avatarUrl: null,
    });
    await pool.query(`UPDATE users SET is_webhook = TRUE WHERE id = $1`, [webhook.id]);
    process.env.INSTANCE_MODERATOR_CLERK_IDS = operator.clerk_id;

    // One server, one text channel, one voice channel, one category. Ana
    // writes two messages today and one 30 hours ago; the webhook writes one.
    const created = await pool.query<{ id: string }>(
      `INSERT INTO servers (name, owner_id) VALUES ('Clube', $1) RETURNING id`,
      [ana.id],
    );
    const serverId = created.rows[0]!.id;
    await pool.query(
      `INSERT INTO server_members (server_id, user_id, role)
       VALUES ($1, $2, 'owner'), ($1, $3, 'member')`,
      [serverId, ana.id, operator.id],
    );
    const channels = await pool.query<{ id: string; type: string }>(
      `INSERT INTO channels (server_id, name, type)
       VALUES ($1, 'geral', 'text'), ($1, 'voz', 'voice'), ($1, 'pasta', 'category')
       RETURNING id, type`,
      [serverId],
    );
    textChannelId = channels.rows.find((c) => c.type === "text")!.id;
    voiceChannelId = channels.rows.find((c) => c.type === "voice")!.id;
    await pool.query(
      `INSERT INTO messages (channel_id, author_id, body, created_at) VALUES
         ($1, $2, 'oi', now()),
         ($1, $2, 'tudo bem?', now() - interval '5 minutes'),
         ($1, $2, 'ontem', now() - interval '30 hours'),
         ($1, $3, 'deploy ok', now())`,
      [textChannelId, ana.id, webhook.id],
    );

    // Game connections: Ana shows Steam publicly, the operator has Steam at
    // the default visibility plus a hidden Twitch, and the webhook has a Steam
    // row that must not be counted. No provider credentials are configured, so
    // every provider reports as disabled.
    for (const name of [
      "STEAM_WEB_API_KEY",
      "TWITCH_CLIENT_ID",
      "TWITCH_CLIENT_SECRET",
      "BATTLENET_CLIENT_ID",
      "BATTLENET_CLIENT_SECRET",
    ]) {
      delete process.env[name];
    }
    await pool.query(
      `INSERT INTO user_connections (user_id, provider, provider_user_id, display_name, visibility)
       VALUES ($1, 'steam', '7656119800000001', 'a', 'public'),
              ($2, 'steam', '7656119800000002', 'b', 'shared'),
              ($2, 'twitch', 'tw-operator', 'c', 'hidden'),
              ($3, 'steam', '7656119800000003', 'd', 'public')`,
      [ana.id, operator.id, webhook.id],
    );
  });

  it("answers 404 without any credential and to a signed-in non-moderator", async () => {
    // No token configured, no session: 404, not 401.
    expect((await call(null, "/api/admin/metrics")).status).toBe(404);
    // A signed-in member who is not an instance moderator.
    expect((await call(ana, "/api/admin/metrics")).status).toBe(404);
    // The rest of the API still says 401 to the unauthenticated. (The path-
    // parameter form of the client read is the moderator's alone, so it is not
    // on the machine table and keeps the ordinary answer.)
    expect((await call(null, "/api/admin/users/00000000-0000-4000-8000-000000000001/client")).status).toBe(401);
  });

  /**
   * On 2026-12-24 one cold read put 21 queries on the pool in the same instant,
   * while the constant beside it said four: reads next to the limited list, and
   * fan-outs inside its items, were never counted. So this watches the pool
   * itself, through both ways in, and does not care how the payload is built.
   */
  it("never holds more than four connections for its own reads", async () => {
    process.env.ADMIN_METRICS_TOKEN = TOKEN;
    const pool = getPool();
    let held = 0;
    let peak = 0;
    const onAcquire = () => {
      held += 1;
      peak = Math.max(peak, held);
    };
    const onRelease = () => {
      held -= 1;
    };
    pool.on("acquire", onAcquire);
    pool.on("release", onRelease);
    try {
      for (const [as, authorization] of [
        [null, `Bearer ${TOKEN}`],
        [operator, "Bearer test"],
      ] as const) {
        resetAdminMetricsCache();
        peak = 0;
        const read = () => call(as, "/api/admin/metrics", authorization);
        const answers = await Promise.all([read(), read()]);
        expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
        expect(peak).toBeGreaterThan(1);
        // Four, plus the `/ready` probe each read runs outside the limit.
        expect(peak).toBeLessThanOrEqual(6);
      }
    } finally {
      pool.off("acquire", onAcquire);
      pool.off("release", onRelease);
    }
  });

  it("ignores the token path entirely while ADMIN_METRICS_TOKEN is unset", async () => {
    expect((await call(null, "/api/admin/metrics", `Bearer ${TOKEN}`)).status).toBe(404);
    process.env.ADMIN_METRICS_TOKEN = "tooshort";
    expect((await call(null, "/api/admin/metrics", "Bearer tooshort")).status).toBe(404);
  });

  it("answers the machine token with the payload, and a wrong token with 404", async () => {
    process.env.ADMIN_METRICS_TOKEN = TOKEN;
    expect((await call(null, "/api/admin/metrics", `Bearer ${TOKEN}x`)).status).toBe(404);
    expect((await call(null, "/api/admin/metrics", "Bearer test")).status).toBe(404);

    const result = await call<MetricsBody>(null, "/api/admin/metrics", `Bearer ${TOKEN}`);
    expect(result.status).toBe(200);
    expect(result.body.users.total).toBe(2);
    // The token only opens the routes on the machine table, and not a
    // moderator-only path beside them.
    expect((await call(null, "/api/admin/users/00000000-0000-4000-8000-000000000001/client", `Bearer ${TOKEN}`)).status).toBe(401);
    expect((await call(null, "/api/me", `Bearer ${TOKEN}`)).status).toBe(401);
  });

  it("carries the start-of-stream counters, every one of them, live", async () => {
    const { resetStreamAlertsForTests } = await import("../services/stream-alerts.js");
    resetStreamAlertsForTests();
    const result = await call<{ streamAlerts: Record<string, unknown> }>(
      operator,
      "/api/admin/metrics",
    );
    expect(result.status).toBe(200);
    expect(result.body.streamAlerts).toEqual({
      starts: 0,
      flagOff: 0,
      debounced: 0,
      cooldown: 0,
      claimed: 0,
      recipients: 0,
      emptyAudience: 0,
      skipped: {
        sharer: 0,
        inRoom: 0,
        dnd: 0,
        muted: 0,
        blocked: 0,
        noAccess: 0,
        optedOut: 0,
        overCap: 0,
      },
      delivered: 0,
      relayed: 0,
      pushed: 0,
      failures: 0,
      decisionMsMax: 0,
    });
  });

  it("carries the age gate's answers as counts only, live", async () => {
    const { resetAgeGateMetricsForTests, noteAgeDeclared } = await import(
      "../services/age-gate.js"
    );
    resetAgeGateMetricsForTests();
    const logs = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      noteAgeDeclared({ passed: true, implausible: false });
      noteAgeDeclared({ passed: true, implausible: false });
      noteAgeDeclared({ passed: false, implausible: false });
      noteAgeDeclared({ passed: false, implausible: true });
    } finally {
      logs.mockRestore();
    }
    const result = await call<{ age: Record<string, unknown> }>(
      operator,
      "/api/admin/metrics",
    );
    expect(result.status).toBe(200);
    expect(result.body.age).toEqual({ passed: 2, blocked: 1, implausible: 1 });
    resetAgeGateMetricsForTests();
  });

  it("carries the creator hub block: table counts and the two placeholder counters", async () => {
    const { recordCreatorHubEvent, resetCreatorHubStatsForTests } = await import(
      "../services/creator-hub-metrics.js"
    );
    resetCreatorHubStatsForTests();
    recordCreatorHubEvent("ctaView");
    const result = await call<{
      creatorHub: {
        process: { ctaViews: number; supportClicks: number };
        db: { servers: { bauOn: number }; vip: { holders: number } } | null;
        payments: { process: { paid: number }; db: { plansActive: number } | null };
      };
    }>(operator, "/api/admin/metrics");
    expect(result.status).toBe(200);
    expect(result.body.creatorHub.process).toEqual({ ctaViews: 1, supportClicks: 0 });
    expect(result.body.creatorHub.db?.servers.bauOn).toBe(0);
    expect(result.body.creatorHub.db?.vip.holders).toBeGreaterThanOrEqual(0);
    expect(result.body.creatorHub.payments.process.paid).toBe(0);
    expect(result.body.creatorHub.payments.db?.plansActive).toBe(0);
    resetCreatorHubStatsForTests();
  });

  it("answers an instance moderator with counts and no identities", async () => {
    const result = await call<MetricsBody>(operator, "/api/admin/metrics");
    expect(result.status).toBe(200);
    const body = result.body;

    expect(Date.parse(body.generatedAt)).not.toBeNaN();
    expect(body.cacheTtlSeconds).toBe(30);
    expect(body.excludedAccounts).toEqual(["webhook", "character"]);

    // People only: the webhook pseudo-account is not a user.
    expect(body.users).toMatchObject({ total: 2, last24h: 2 });
    expect(body.users.byHour).toHaveLength(24);
    expect(body.users.byHour.reduce((a, b) => a + b, 0)).toBe(2);
    expect(body.users.byHour[23]).toBe(2);

    expect(body.servers).toEqual({ total: 1, last24h: 1 });
    expect(body.channels).toEqual({ text: 1, voice: 1, category: 1, thread: 0 });

    // Two human messages in the window, one 30 hours ago, one automated.
    expect(body.messages.last24h).toBe(2);
    expect(body.messages.previous24h).toBe(1);
    expect(body.messages.lastHour).toBe(2);
    expect(body.messages.automated24h).toBe(1);
    expect(body.messages.byHour).toHaveLength(24);
    expect(body.messages.byHour.reduce((a, b) => a + b, 0)).toBe(2);
    expect(body.distinctSenders24h).toBe(1);
    expect(body.activeTextChannels24h).toBe(1);

    expect(body.topServers24h).toEqual([
      { name: "Clube", tagline: null, channels: 2, members: 2, messages24h: 2 },
    ]);

    expect(body.voice).toMatchObject({
      activeRooms: 0,
      participants: 0,
      largestRoomNow: 0,
      peakRoomSizeToday: 0,
      backend: "mesh",
    });
    expect(Date.parse(body.voice.peakTrackedSince)).not.toBeNaN();

    expect(body.acquisition.days).toBe(7);
    expect(body.acquisition.total).toBe(2);

    // The other half of the acquisition question travels in the same payload,
    // over a longer cohort: signups are counted over 7 days, whether they
    // stayed over 30. Both accounts here were made moments ago, so the cohort
    // correctly excludes them rather than filing them as churned.
    expect(body.retention.days).toBe(30);
    expect(body.retention.activeWindowDays).toBe(7);
    expect(Date.parse(body.retention.since)).not.toBeNaN();
    expect(body.retention.rows).toEqual([]);

    // Two people have linked something, three links between them; the webhook
    // row is not a person. The share is of `users.total`, so it is 2 of 2.
    expect(body.connections.ofUsers).toBe(body.users.total);
    expect(body.connections).toEqual({
      ofUsers: 2,
      completeFailures: {},
      anyProvider: 2,
      anyProviderPublic: 1,
      providers: [
        { provider: "steam", enabled: false, linked: 2, public: 1, shared: 1, hidden: 0 },
        { provider: "battlenet", enabled: false, linked: 0, public: 0, shared: 0, hidden: 0 },
        { provider: "twitch", enabled: false, linked: 1, public: 0, shared: 0, hidden: 1 },
      ],
    });

    expect(body.product).toEqual({
      friendships: 0,
      pendingFriendRequests: 0,
      attachments: { total: 0, last24h: 0 },
      invites: { created24h: 0, uses: 0, joinsByRef7d: {} },
      serverJoins: { bySource7d: {} },
      push: { web: 0, apns: 0, fcm: 0 },
      pushDelivery: {
        web: { sent: 0, failed: 0, pruned: 0 },
        apns: { sent: 0, failed: 0, pruned: 0 },
        fcm: { sent: 0, failed: 0, pruned: 0 },
      },
      pushSkipped: {
        message: ZERO_SKIPS,
        call: ZERO_SKIPS,
        stream: ZERO_SKIPS,
        reminder: ZERO_SKIPS,
        waitlist: ZERO_SKIPS,
        bau: ZERO_SKIPS,
        jam: ZERO_SKIPS,
      },
      pushAttentionPassed: { message: 0, call: 0, stream: 0, reminder: 0, waitlist: 0, bau: 0, jam: 0 },
    });

    // The two human messages are both in a server channel, so the DM/group
    // split is zero and the total matches `last24h`.
    expect(body.messages.byScope24h).toEqual({ dm: 0, group: 0, server: 2 });

    // The call-outcome block: no calls in this fixture, so every count is zero,
    // but the fixed-label shape is present so a Prometheus series exists before
    // the first event.
    expect(body.calls.joinConnectedByTransport).toEqual({ mesh: 0, livekit: 0 });
    expect(body.calls.joinConnectedByScope).toEqual({ dm: 0, group: 0, server: 0 });
    expect(body.calls.ringsByKind).toEqual({ dm: 0, group: 0 });
    expect(body.calls.joinRefusedByReason).toMatchObject({
      "no-access": 0,
      "room-full": 0,
      "transport-unsupported": 0,
    });

    // Watch-party transcode lifecycle counters and the playlist-rejection
    // breakdown are present (all zero here — no party ran).
    expect(body.liveHls).toMatchObject({
      startsTotal: 0,
      stopsTotal: 0,
      restartsScheduled: 0,
      restartsExhausted: 0,
    });
    expect(body.liveHls.playlistRejectedByReason).toEqual({});

    // Counts, never people.
    const text = JSON.stringify(body);
    for (const secret of [ana.id, operator.id, webhook.id, "clerk-", "Ana", "Operator", "Deploy bot"]) {
      expect(text).not.toContain(secret);
    }
  });

  it("counts Discord imports and who joined the servers they made", async () => {
    const pool = getPool();
    // Two imports: one today, one ten days ago. Only the first server fills up.
    const imported = await pool.query<{ id: string }>(
      `INSERT INTO servers (name, owner_id) VALUES ('Copia', $1), ('Velha', $1)
       RETURNING id`,
      [ana.id],
    );
    const [copia, velha] = imported.rows.map((row) => row.id) as [string, string];
    await pool.query(
      `INSERT INTO audit_log (server_id, actor_id, action, target_type, target_id, created_at)
       VALUES ($1, $3, 'server.discord_import', 'server', $1, now()),
              ($2, $3, 'server.discord_import', 'server', $2, now() - interval '10 days')`,
      [copia, velha, ana.id],
    );
    const people = await Promise.all(
      ["bia", "caio", "duda", "edu"].map((name) =>
        upsertUser({ clerkId: `clerk-${name}`, displayName: name, avatarUrl: null }),
      ),
    );
    const [bia, caio, duda, edu] = people.map((one) => one as Actor) as [
      Actor,
      Actor,
      Actor,
      Actor,
    ];
    // The owner row is not a join. Bia and Caio came through the import's
    // invite (`?ref=discord`), Duda through a shared invite, Edu 8 days ago.
    // The webhook is not a person. In the ordinary server, Bia's `convite`
    // join counts toward the tag table and not toward the import.
    await pool.query(
      `INSERT INTO server_members (server_id, user_id, role, join_ref, joined_at) VALUES
         ($1, $2, 'owner', NULL, now()),
         ($1, $3, 'member', 'discord', now()),
         ($1, $4, 'member', 'discord', now() - interval '2 days'),
         ($1, $5, 'member', 'convite', now()),
         ($1, $6, 'member', 'discord', now() - interval '8 days'),
         ($1, $7, 'member', 'discord', now())`,
      [copia, ana.id, bia.id, caio.id, duda.id, edu.id, webhook.id],
    );
    const clube = await pool.query<{ id: string }>(
      `SELECT id FROM servers WHERE name = 'Clube'`,
    );
    await pool.query(
      `INSERT INTO server_members (server_id, user_id, role, join_ref)
       VALUES ($1, $2, 'member', 'convite')`,
      [clube.rows[0]!.id, bia.id],
    );

    const { status, body } = await call<MetricsBody>(operator, "/api/admin/metrics");
    expect(status).toBe(200);
    expect(body.imports).toEqual({
      discord: {
        total: 2,
        last24h: 1,
        last7d: 1,
        membersJoined7d: 3,
        joinedViaImportInvite7d: 2,
      },
    });
    // Every tagged join in 7 days, largest first; the webhook's row counts
    // here because the tag table is about links, not people.
    expect(body.product.invites.joinsByRef7d).toEqual({ discord: 3, convite: 2 });
  });

  it("counts server joins by door in the last 7 days", async () => {
    const pool = getPool();
    const created = await pool.query<{ id: string }>(
      `INSERT INTO servers (name, owner_id) VALUES ('Portas', $1) RETURNING id`,
      [ana.id],
    );
    const serverId = created.rows[0]!.id;
    const people = await Promise.all(
      ["fil", "gil", "hel", "ivo", "joy"].map((name) =>
        upsertUser({ clerkId: `clerk-${name}`, displayName: name, avatarUrl: null }),
      ),
    );
    const [fil, gil, hel, ivo, joy] = people.map((one) => one as Actor) as [
      Actor,
      Actor,
      Actor,
      Actor,
      Actor,
    ];
    // The owner's row (NULL) is not a join. One join is 9 days old, outside
    // the 7-day window, and must not be counted.
    await pool.query(
      `INSERT INTO server_members (server_id, user_id, role, join_source, joined_at) VALUES
         ($1, $2, 'owner', NULL, now()),
         ($1, $3, 'member', 'invite', now()),
         ($1, $4, 'member', 'community_address', now()),
         ($1, $5, 'member', 'community_directory', now()),
         ($1, $6, 'member', 'community_directory', now()),
         ($1, $7, 'member', 'invite', now() - interval '9 days')`,
      [serverId, ana.id, fil.id, gil.id, hel.id, ivo.id, joy.id],
    );

    const { status, body } = await call<MetricsBody>(operator, "/api/admin/metrics");
    expect(status).toBe(200);
    expect(body.product.serverJoins.bySource7d).toEqual({
      community_directory: 2,
      invite: 1,
      community_address: 1,
    });
  });

  it("names the room's transport and open time in the rooms table, from the registry pin", async () => {
    // Registry on: the source of truth is `voice_rooms`, cluster-wide. Two
    // peers so `participants` also exercises the join, not just a single row.
    process.env.VOICE_REGISTRY = "postgres";
    const pool = getPool();
    try {
      await pinVoiceRoom(voiceChannelId, "livekit");
      await pool.query(
        `INSERT INTO voice_peers (peer_id, channel_id, user_id, instance_id, display_name, sharing_screen)
         VALUES ($1, $2, $3, $4, 'Ana', TRUE), ($5, $2, $6, $4, 'Operator', FALSE)`,
        [randomUUID(), voiceChannelId, ana.id, randomUUID(), randomUUID(), operator.id],
      );
      resetAdminMetricsCache();

      const result = await call<MetricsBody>(operator, "/api/admin/metrics");
      expect(result.status).toBe(200);
      const room = result.body.voice.rooms.find((r) => r.channel === "voz");
      expect(room).toMatchObject({
        server: "Clube",
        participants: 2,
        sharingScreen: 1,
        transport: "livekit",
        community: null,
        channelId: voiceChannelId,
      });
      expect(Date.parse(room!.openedAt!)).not.toBeNaN();

      // A community's room carries its public address, so the operator can
      // tell a public lobby from a private server's call.
      await pool.query(
        `UPDATE servers SET is_community = TRUE, community_slug = 'clube-teste' WHERE name = 'Clube'`,
      );
      resetAdminMetricsCache();
      const tagged = await call<MetricsBody>(operator, "/api/admin/metrics");
      expect(tagged.body.voice.rooms.find((r) => r.channel === "voz")!.community).toEqual({
        slug: "clube-teste",
        listed: false,
        suspended: false,
      });
    } finally {
      delete process.env.VOICE_REGISTRY;
      await pool.query(
        `UPDATE servers SET is_community = FALSE, community_slug = NULL WHERE name = 'Clube'`,
      );
      await pool.query(`DELETE FROM voice_rooms WHERE channel_id = $1`, [voiceChannelId]);
    }
  });

  it("falls back to the process's own map with the registry off, and cannot say when the room opened", async () => {
    // Registry off (the flag's default): no rows to read, so the rooms
    // array reflects only what this process's local peer map holds — empty
    // in this suite, which has no live WebSocket. The field must still be
    // present and typed, never throw for its absence.
    delete process.env.VOICE_REGISTRY;
    resetAdminMetricsCache();
    const result = await call<MetricsBody>(operator, "/api/admin/metrics");
    expect(result.status).toBe(200);
    expect(result.body.voice.rooms).toEqual([]);
  });

  it("serves the cached counts for 30 seconds", async () => {
    const first = await call<MetricsBody>(operator, "/api/admin/metrics");
    expect(first.body.messages.last24h).toBe(2);

    await getPool().query(
      `INSERT INTO messages (channel_id, author_id, body) VALUES ($1, $2, 'mais uma')`,
      [textChannelId, ana.id],
    );
    const second = await call<MetricsBody>(operator, "/api/admin/metrics");
    expect(second.body.messages.last24h).toBe(2);
    expect(second.body.generatedAt).toBe(first.body.generatedAt);

    resetAdminMetricsCache();
    const third = await call<MetricsBody>(operator, "/api/admin/metrics");
    expect(third.body.messages.last24h).toBe(3);
  });

  it("carries an sfu block that says not configured, and no credential, without LiveKit", async () => {
    const saved = process.env.LIVEKIT_URL;
    delete process.env.LIVEKIT_URL;
    try {
      const result = await call<MetricsBody & { sfu: Record<string, unknown> }>(
        operator,
        "/api/admin/metrics",
      );
      expect(result.status).toBe(200);
      expect(result.body.sfu).toMatchObject({
        configured: false,
        host: null,
        reachable: null,
        rooms: null,
        participants: null,
        cacheTtlSeconds: 10,
      });
      expect(JSON.stringify(result.body.sfu)).not.toMatch(/secret|apiKey/i);
    } finally {
      if (saved !== undefined) process.env.LIVEKIT_URL = saved;
    }
  });

  it("carries no SFU control-plane counters without regions, and a stable shape per region with", async () => {
    const saved = {
      url: process.env.LIVEKIT_URL,
      regions: process.env.LIVEKIT_REGIONS,
    };
    delete process.env.LIVEKIT_REGIONS;
    try {
      const alone = await call<MetricsBody & { sfuRegions: { controlPlane: unknown } }>(
        operator,
        "/api/admin/metrics",
      );
      expect(alone.body.sfuRegions.controlPlane).toBeNull();
    } finally {
      if (saved.url !== undefined) process.env.LIVEKIT_URL = saved.url;
      if (saved.regions !== undefined) process.env.LIVEKIT_REGIONS = saved.regions;
    }

    // The wire shape of one region with nothing called yet. The calls
    // themselves are pinned in `voice/sfu-control-plane.test.ts`.
    const { sfuControlPlaneReport } = await import("../voice/sfu-control-plane.js");
    const report = sfuControlPlaneReport(["sao", "mia"]);
    expect(Object.keys(report)).toEqual(["sao", "mia"]);
    expect(report.mia).toEqual({
      calls: 0,
      failures: 0,
      skippedByCircuit: 0,
      failuresByClass: {},
      circuitOpen: false,
      consecutiveFailures: 0,
      p50Ms: null,
      p95Ms: null,
      p99Ms: null,
      budgetMs: 3000,
      lastFailureClass: null,
      sinceLastOkMs: null,
    });
  });

  it("carries the event-loop lag slot and the SFU admission gauge", async () => {
    const result = await call<
      MetricsBody & {
        sfuAdmission: {
          source: string;
          boxes: { box: string; loadMbps: number; budgetMbps: number }[];
        } | null;
      }
    >(operator, "/api/admin/metrics");
    expect(result.status).toBe(200);
    // The monitor is started by the entry point, not by this suite, so the
    // slot is present and null here; the lag figures have their own test.
    expect(result.body.runtime).toHaveProperty("eventLoop", null);
    expect(result.body.sfuAdmission?.source).toMatch(/^(cluster|local)$/);
    expect(result.body.sfuAdmission?.boxes.length).toBeGreaterThan(0);
    const box = result.body.sfuAdmission?.boxes[0];
    expect(typeof box?.loadMbps).toBe("number");
    expect(box?.budgetMbps).toBeGreaterThan(0);
  });

  it("carries a runtime block, and never a cached one", async () => {
    const first = await call<MetricsBody>(operator, "/api/admin/metrics");
    const runtime = first.body.runtime;

    // The pool this very request ran on. No socket server in this suite, so the
    // socket count is legitimately zero.
    expect(runtime.pool.max).toBeGreaterThan(0);
    expect(runtime.pool.busy).toBe(runtime.pool.total - runtime.pool.idle);
    expect(["ok", "tight", "saturated"]).toContain(runtime.pool.pressure);
    expect(runtime.sockets).toBe(0);
    expect(Date.parse(runtime.sampledAt)).not.toBeNaN();
    expect(Date.parse(runtime.peakTrackedSince)).not.toBeNaN();

    // The counts come from the cache; the runtime block does not. A stale
    // `waiting` would be worse than none, because it reads as calm during the
    // one event it exists to report.
    await new Promise((done) => setTimeout(done, 5));
    const second = await call<MetricsBody>(operator, "/api/admin/metrics");
    expect(second.body.generatedAt).toBe(first.body.generatedAt);
    expect(second.body.runtime.sampledAt).not.toBe(runtime.sampledAt);
  });
});
