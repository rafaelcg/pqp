import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { WebSocket } from "ws";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { jamBetaApprovalSchema } from "@pqp/shared";

/**
 * "A Jam chegou no {servidor}": an operator write that leaves Jam on for a
 * server approves its `request` rows and tells the people behind them
 * (`services/jam-beta-approval.ts`, docs/JAM_BETA.md "Telling the owner").
 *
 * Run the way production runs: flags are rows read after `startFeatureFlags()`
 * (never an environment variable, CLAUDE.md pitfall 12), the writes go through
 * the operator's machine-token route, and the cluster bus is the real Postgres
 * one (`CLUSTER_BUS=postgres`), observed for what the sibling machine would hear.
 *
 * What is pinned:
 *  - an `interest` row, a server still off, and a flag written for another server
 *    tell nobody;
 *  - a write that leaves `jam_channels` on approves the requests, records
 *    `approved_at`, and with `jam_beta_notice` on tells each requester: the socket
 *    frame here, a bus frame for the other machine, the durable card;
 *  - `jam_beta_notice` off records the approval and tells nobody; turning it on
 *    later is what tells them;
 *  - NOTHING happens at boot or on its own: rows for a server that was on before
 *    this shipped stay untouched until the operator re-saves the override, and
 *    that re-save tells each of them once;
 *  - a second re-save, and N machines running the claim at once, yield ONE notice
 *    per row;
 *  - a person who left the server is not told, and a request moved to another
 *    server starts over;
 *  - the operator's read carries `approvedAt` and `notifiedAt`.
 */

const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

if (DATABASE_URL) {
  process.env.DATABASE_URL = DATABASE_URL;
}
delete process.env.JAM_TEASER;
delete process.env.JAM_CHANNELS;
delete process.env.JAM_BETA_NOTICE;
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
const { resetFeatureFlagsForTests, setGlobalFlag, startFeatureFlags, reloadFeatureFlags } =
  await import("../lib/flags.js");
const { approveJamBetaRequests, takeJamBetaClaimsForTests } = await import(
  "../services/jam-beta-approval.js"
);
const { buildJamBetaApprovedPayload } = await import("../services/push.js");
const { setAuthenticatedSocket, deleteAuthenticatedSocket } = await import("../ws/sockets.js");
const bus = await import("../lib/bus.js");
const { createPostgresBusTransport } = await import("../lib/bus-postgres.js");

const TOKEN = "0123456789abcdef0123456789abcdef";
const TOPIC = "jam.beta-approved";

type Actor = { id: string; clerk_id: string };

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

function fakeSocket(): WebSocket & { frames: unknown[] } {
  const frames: unknown[] = [];
  return {
    readyState: 1,
    frames,
    send: (data: string) => {
      frames.push(JSON.parse(data));
    },
  } as unknown as WebSocket & { frames: unknown[] };
}

describeDb("Jam beta: telling the owner when their server gets the Jam", () => {
  let owner: Actor;
  let admin: Actor;
  let member: Actor;
  let serverId: string;
  let otherServerId: string;
  let busTransport: ReturnType<typeof createPostgresBusTransport> | null = null;
  const busFrames: { topic: string; data: unknown }[] = [];
  let stopObserving: (() => void) | null = null;
  const sockets = new Map<string, WebSocket & { frames: unknown[] }>();

  beforeAll(async () => {
    await initDb();
    http = createServer((req, res) => {
      const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
      void handleApi(req, res, pathname);
    });
    await new Promise<void>((done) => http.listen(0, done));
    baseUrl = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
    busTransport = createPostgresBusTransport(DATABASE_URL);
    bus.setBusTransport(busTransport);
    stopObserving = bus.observeBusFrames((frame) => {
      busFrames.push({ topic: frame.topic, data: frame.data });
    });
  });

  afterAll(async () => {
    stopObserving?.();
    bus.setBusTransport(null);
    await busTransport?.close?.();
    delete process.env.ADMIN_METRICS_TOKEN;
    delete process.env.CLUSTER_BUS;
    await new Promise<void>((done) => http.close(() => done()));
    resetFeatureFlagsForTests();
    await closePool();
  });

  beforeEach(async () => {
    resetApiRateLimits();
    resetFeatureFlagsForTests();
    busFrames.length = 0;
    takeJamBetaClaimsForTests();
    process.env.ADMIN_METRICS_TOKEN = TOKEN;
    const pool = getPool();
    await pool.query(
      `TRUNCATE users, feature_flags, feature_flag_overrides, feature_flag_audit
       RESTART IDENTITY CASCADE`,
    );
    owner = await upsertUser({ clerkId: "clerk-ja-owner", displayName: "Dona", avatarUrl: null });
    admin = await upsertUser({ clerkId: "clerk-ja-admin", displayName: "Adm", avatarUrl: null });
    member = await upsertUser({ clerkId: "clerk-ja-member", displayName: "Bia", avatarUrl: null });
    const created = await pool.query<{ id: string }>(
      `INSERT INTO servers (name, owner_id) VALUES ('Sessão do sodtz', $1), ('Garagem', $1)
       RETURNING id`,
      [owner.id],
    );
    serverId = created.rows[0]!.id;
    otherServerId = created.rows[1]!.id;
    for (const id of [serverId, otherServerId]) {
      await pool.query(
        `INSERT INTO server_members (server_id, user_id, role)
         VALUES ($1, $2, 'owner'), ($1, $3, 'admin'), ($1, $4, 'member')`,
        [id, owner.id, admin.id, member.id],
      );
    }
    await startFeatureFlags();
    for (const user of [owner, admin, member]) {
      const socket = fakeSocket();
      sockets.set(user.id, socket);
      setAuthenticatedSocket(socket, user as never);
    }
  });

  afterEach(() => {
    stubs.actor = null;
    for (const socket of sockets.values()) {
      deleteAuthenticatedSocket(socket);
    }
    sockets.clear();
  });

  const signup = async (
    user: Actor,
    kind: "request" | "interest",
    forServer: string | null = serverId,
  ) => {
    await getPool().query(
      `INSERT INTO jam_beta_signups (user_id, kind, instruments, server_id)
       VALUES ($1, $2, ARRAY['guitar']::text[], $3)`,
      [user.id, kind, kind === "request" ? forServer : null],
    );
  };
  const write = (
    key: "jam_channels" | "jam_beta_notice",
    server: string,
    enabled: boolean | null,
  ) => call("machine", "PUT", "/api/admin/flag-overrides", { key, serverId: server, enabled });
  const row = async (user: Actor) =>
    (
      await getPool().query<{
        approved_at: Date | null;
        notified_at: Date | null;
        seen_at: Date | null;
      }>(`SELECT approved_at, notified_at, seen_at FROM jam_beta_signups WHERE user_id = $1`, [
        user.id,
      ])
    ).rows[0]!;
  const framesOf = (user: Actor) => sockets.get(user.id)!.frames;
  const busApprovals = () => busFrames.filter((f) => f.topic === TOPIC);
  const approvals = async (user: Actor) =>
    jamBetaApprovalSchema
      .array()
      .parse((await call<{ approvals: unknown[] }>(user, "GET", "/api/jam-beta/approvals")).body.approvals);

  it("tells a requester when the operator turns Jam on: row, socket, bus, durable card", async () => {
    await signup(owner, "request");
    await signup(admin, "request");
    await signup(member, "interest");
    expect((await write("jam_beta_notice", serverId, true)).status).toBe(200);
    // Notice alone approves nobody: Jam is still off there.
    expect((await row(owner)).approved_at).toBeNull();
    expect(framesOf(owner)).toEqual([]);

    const flip = await write("jam_channels", serverId, true);
    expect(flip.status).toBe(200);

    for (const user of [owner, admin]) {
      const state = await row(user);
      expect(state.approved_at).not.toBeNull();
      expect(state.notified_at).not.toBeNull();
      expect(framesOf(user)).toEqual([
        { type: "jam-beta-approved", serverId, serverName: "Sessão do sodtz" },
      ]);
    }
    // An interest row is a count, never acted on.
    expect(await row(member)).toEqual({ approved_at: null, notified_at: null, seen_at: null });
    expect(framesOf(member)).toEqual([]);

    // The other machine hears it over the bus, addressed to the two requesters only.
    await vi.waitFor(() => {
      expect(busApprovals()).toHaveLength(1);
    });
    const data = busApprovals()[0]!.data as { serverId: string; userIds: string[] };
    expect(data.serverId).toBe(serverId);
    expect([...data.userIds].sort()).toEqual([owner.id, admin.id].sort());

    // The durable half: somebody offline sees it on their next load, once.
    expect(await approvals(owner)).toEqual([
      expect.objectContaining({ serverId, serverName: "Sessão do sodtz" }),
    ]);
    expect(await approvals(member)).toEqual([]);
    expect((await call(owner, "POST", "/api/jam-beta/approvals/ack", { serverId })).status).toBe(200);
    expect(await approvals(owner)).toEqual([]);
    expect((await row(owner)).seen_at).not.toBeNull();
    // Answering one person's card leaves the other's.
    expect(await approvals(admin)).toHaveLength(1);
  });

  it("a second re-save tells nobody twice", async () => {
    await signup(owner, "request");
    await write("jam_beta_notice", serverId, true);
    await write("jam_channels", serverId, true);
    await vi.waitFor(() => expect(busApprovals()).toHaveLength(1));
    framesOf(owner).length = 0;
    busFrames.length = 0;
    takeJamBetaClaimsForTests();

    // The same value again, and the notice's own re-save.
    expect((await write("jam_channels", serverId, true)).status).toBe(200);
    expect((await write("jam_beta_notice", serverId, true)).status).toBe(200);

    expect(framesOf(owner)).toEqual([]);
    expect(takeJamBetaClaimsForTests()).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(busApprovals()).toEqual([]);
  });

  it("with the notice off the approval is recorded and nobody is told; turning it on tells them", async () => {
    await signup(owner, "request");
    await write("jam_channels", serverId, true);

    expect((await row(owner)).approved_at).not.toBeNull();
    expect((await row(owner)).notified_at).toBeNull();
    expect(framesOf(owner)).toEqual([]);
    expect(await approvals(owner)).toEqual([]);
    expect(takeJamBetaClaimsForTests()).toEqual([]);

    await write("jam_beta_notice", serverId, true);
    expect((await row(owner)).notified_at).not.toBeNull();
    expect(framesOf(owner)).toEqual([
      { type: "jam-beta-approved", serverId, serverName: "Sessão do sodtz" },
    ]);
    expect(await approvals(owner)).toHaveLength(1);
  });

  it("a flag written for another server tells this server's requesters nothing", async () => {
    await signup(owner, "request");
    await write("jam_beta_notice", serverId, true);
    await write("jam_channels", otherServerId, true);
    await write("jam_beta_notice", otherServerId, true);
    expect(await row(owner)).toEqual({ approved_at: null, notified_at: null, seen_at: null });
    expect(framesOf(owner)).toEqual([]);
  });

  it("nothing happens on its own: a server already on is told only when the operator re-saves", async () => {
    await signup(owner, "request");
    // "On before this shipped": the overrides exist, the approval never ran. No write
    // path touched them, which is also what a boot looks like.
    await getPool().query(
      `INSERT INTO feature_flag_overrides (key, server_id, enabled)
       VALUES ('jam_channels', $1, TRUE), ('jam_beta_notice', $1, TRUE)`,
      [serverId],
    );
    await reloadFeatureFlags();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await row(owner)).toEqual({ approved_at: null, notified_at: null, seen_at: null });
    expect(framesOf(owner)).toEqual([]);
    expect(busApprovals()).toEqual([]);

    // The operator saves the same value again.
    const resave = await write("jam_channels", serverId, true);
    expect(resave.status).toBe(200);
    expect((await row(owner)).notified_at).not.toBeNull();
    expect(framesOf(owner)).toEqual([
      { type: "jam-beta-approved", serverId, serverName: "Sessão do sodtz" },
    ]);
    await vi.waitFor(() => expect(busApprovals()).toHaveLength(1));
  });

  it("two machines claiming at once yield ONE notice per row", async () => {
    const extra: Actor[] = [];
    for (let i = 0; i < 12; i += 1) {
      const user = await upsertUser({
        clerkId: `clerk-ja-extra-${i}`,
        displayName: `Extra ${i}`,
        avatarUrl: null,
      });
      await getPool().query(
        `INSERT INTO server_members (server_id, user_id, role) VALUES ($1, $2, 'member')`,
        [serverId, user.id],
      );
      extra.push(user);
    }
    for (const user of [owner, admin, ...extra]) {
      await signup(user, "request");
    }
    // Both flags on through the write path, then wipe what that told, and re-arm the rows:
    // the race below is the claim itself, run by many callers (each its own pooled connection).
    await getPool().query(
      `INSERT INTO feature_flag_overrides (key, server_id, enabled)
       VALUES ('jam_channels', $1, TRUE), ('jam_beta_notice', $1, TRUE)`,
      [serverId],
    );
    await reloadFeatureFlags();
    busFrames.length = 0;
    takeJamBetaClaimsForTests();

    const results = await Promise.all(
      Array.from({ length: 8 }, () => approveJamBetaRequests(serverId)),
    );
    expect(results.reduce((sum, one) => sum + one.notified, 0)).toBe(14);

    const claims = takeJamBetaClaimsForTests();
    const told = claims.flatMap((claim) => claim.userIds);
    expect(told).toHaveLength(14);
    expect(new Set(told).size).toBe(14);
    await vi.waitFor(() => {
      const published = busApprovals().flatMap(
        (frame) => (frame.data as { userIds: string[] }).userIds,
      );
      expect(published).toHaveLength(14);
      expect(new Set(published).size).toBe(14);
    });
    // Each socket got exactly one frame.
    expect(framesOf(owner)).toHaveLength(1);
    expect(framesOf(admin)).toHaveLength(1);
  });

  it("does not tell a person who left the server, and keeps their row for later", async () => {
    await signup(owner, "request");
    await signup(admin, "request");
    await getPool().query(`DELETE FROM server_members WHERE server_id = $1 AND user_id = $2`, [
      serverId,
      admin.id,
    ]);
    await write("jam_beta_notice", serverId, true);
    await write("jam_channels", serverId, true);
    expect((await row(owner)).notified_at).not.toBeNull();
    expect((await row(admin)).approved_at).not.toBeNull();
    expect((await row(admin)).notified_at).toBeNull();
    expect(framesOf(admin)).toEqual([]);
    expect(await approvals(admin)).toEqual([]);
  });

  it("clearing the override tells nobody while Jam is off, and the global flag keeps it on", async () => {
    await signup(owner, "request");
    await write("jam_beta_notice", serverId, true);
    await write("jam_channels", serverId, null);
    expect(await row(owner)).toEqual({ approved_at: null, notified_at: null, seen_at: null });
    // Jam on everywhere: clearing a server's override still leaves it effectively on.
    await setGlobalFlag("jam_channels", true, { kind: "dashboard" });
    await write("jam_channels", serverId, null);
    expect((await row(owner)).notified_at).not.toBeNull();
  });

  it("the operator's read carries approvedAt and notifiedAt per row", async () => {
    await signup(owner, "request");
    await signup(member, "interest");
    await write("jam_channels", serverId, true);
    const list = await call<{
      rows: { kind: string; approvedAt: string | null; notifiedAt: string | null }[];
    }>("machine", "GET", "/api/admin/jam-beta");
    expect(list.status).toBe(200);
    const request = list.body.rows.find((r) => r.kind === "request")!;
    const interest = list.body.rows.find((r) => r.kind === "interest")!;
    expect(request.approvedAt).toEqual(expect.any(String));
    expect(request.notifiedAt).toBeNull();
    expect(interest.approvedAt).toBeNull();
    await write("jam_beta_notice", serverId, true);
    const after = await call<{ rows: { kind: string; notifiedAt: string | null }[] }>(
      "machine",
      "GET",
      "/api/admin/jam-beta",
    );
    expect(after.body.rows.find((r) => r.kind === "request")!.notifiedAt).toEqual(
      expect.any(String),
    );
  });

  it("asking for a different server starts the approval over", async () => {
    await setGlobalFlag("jam_teaser", true, { kind: "dashboard" });
    await signup(owner, "request");
    await write("jam_beta_notice", serverId, true);
    await write("jam_channels", serverId, true);
    expect((await row(owner)).notified_at).not.toBeNull();
    // Jam is on in `serverId`, so a new ask names the other server, and is its own row state.
    const moved = await call(owner, "POST", "/api/jam-beta", {
      instruments: ["guitar"],
      serverId: otherServerId,
    });
    expect(moved.status).toBe(200);
    expect(await row(owner)).toEqual({ approved_at: null, notified_at: null, seen_at: null });
  });

  it("a signup that races the operator's switch is still told, not left until a re-save", async () => {
    await setGlobalFlag("jam_teaser", true, { kind: "dashboard" });
    await write("jam_beta_notice", serverId, true);
    const pool = getPool();
    const original = pool.query.bind(pool) as (...args: unknown[]) => Promise<unknown>;
    // The operator's switch lands between the "is Jam on" check and the signup's write:
    // its approval sweep (not run here, the write goes straight to the table) saw no row.
    const spy = vi.spyOn(pool, "query").mockImplementation(((...args: unknown[]) => {
      const text = typeof args[0] === "string" ? args[0] : "";
      if (text.startsWith("WITH w AS")) {
        return (async () => {
          await original(
            `INSERT INTO feature_flag_overrides (key, server_id, enabled)
             VALUES ('jam_channels', $1, TRUE)`,
            [serverId],
          );
          await reloadFeatureFlags();
          return original(...args);
        })();
      }
      return original(...args);
    }) as never);
    try {
      const joined = await call(owner, "POST", "/api/jam-beta", {
        instruments: ["guitar"],
        serverId,
      });
      expect(joined.status).toBe(200);
    } finally {
      spy.mockRestore();
    }
    expect((await row(owner)).notified_at).not.toBeNull();
    expect(framesOf(owner)).toEqual([
      { type: "jam-beta-approved", serverId, serverName: "Sessão do sodtz" },
    ]);
  });

  it("the push says it in the person's language and opens the server", () => {
    const event = { userIds: [owner.id], serverId, serverName: "Sessão do sodtz" };
    expect(buildJamBetaApprovedPayload(event, "pt-BR")).toEqual({
      title: "A Jam chegou no Sessão do sodtz",
      body: "Tu pediu, a gente ligou. Cria o canal da Jam e grava a primeira parte.",
      path: `/app/server/${serverId}`,
      tag: `jam-beta-approved:${serverId}`,
    });
    expect(buildJamBetaApprovedPayload(event, "en").title).toBe("Jam is on in Sessão do sodtz");
  });
});
