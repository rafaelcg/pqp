import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  jamBetaStateSchema,
  jamPublicMeConfigSchema,
  Permission,
  publicJamConfigSchema,
} from "@pqp/shared";

/**
 * The Jam beta list, over HTTP, against a real Postgres, with the flags set
 * the way production sets them: rows read after `startFeatureFlags()`, never an
 * environment variable (CLAUDE.md pitfall 12).
 *
 * What is pinned:
 *  - the flag off is nothing at all: the state read answers `enabled: false`
 *    without touching a row, the write is a 404, the configs say `teaser:
 *    false`, and the closed site config is the one it was;
 *  - joining: one row per account, a second submit REPLACES the answers (and a
 *    row never doubles), `listen` stands alone, instruments are deduplicated,
 *    the first `ref` is kept;
 *  - who may ASK for a server (the owner, an admin, a member holding
 *    MANAGE_CHANNELS or MANAGE_SERVER through a cargo) and who may not (403), a
 *    stranger to the server (404), a server where Jam is already on (409);
 *  - nobody reads anybody else's row, and the second question only names
 *    servers the caller may ask for;
 *  - the operator's read on the machine-token table.
 */

const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

if (DATABASE_URL) {
  process.env.DATABASE_URL = DATABASE_URL;
}
delete process.env.JAM_TEASER;
delete process.env.JAM_PUBLIC;
delete process.env.JAM_CHANNELS;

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

const { handleApi, resetApiRateLimits, matchAdminMachineRoute } = await import("./index.js");
const { getPool, initDb, closePool } = await import("../db.js");
const { upsertUser } = await import("../services/users.js");
const { resetFeatureFlagsForTests, setGlobalFlag, setServerFlagOverride, startFeatureFlags } = await import(
  "../lib/flags.js"
);

const TOKEN = "0123456789abcdef0123456789abcdef";

type Actor = { id: string; clerk_id: string };

let http: Server;
let baseUrl: string;

async function call<T = Record<string, unknown>>(
  as: Actor | "machine" | "public",
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: T; headers: Headers }> {
  stubs.actor = as === "machine" || as === "public" ? null : as;
  const headers: Record<string, string> = {};
  if (as === "machine") headers.Authorization = `Bearer ${TOKEN}`;
  else if (as !== "public") headers.Authorization = "Bearer session";
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return {
    status: response.status,
    body: (text ? JSON.parse(text) : {}) as T,
    headers: response.headers,
  };
}

const flag = (key: "jam_teaser" | "jam_public" | "jam_announcement", on: boolean | null) =>
  setGlobalFlag(key, on, { kind: "dashboard" });

describeDb("the Jam beta list", () => {
  let owner: Actor;
  let admin: Actor;
  let member: Actor;
  let manager: Actor;
  let stranger: Actor;
  let serverId: string;
  let otherServerId: string;
  let betaServerId: string;

  beforeAll(async () => {
    await initDb();
    http = createServer((req, res) => {
      const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
      void handleApi(req, res, pathname);
    });
    await new Promise<void>((done) => http.listen(0, done));
    baseUrl = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    delete process.env.ADMIN_METRICS_TOKEN;
    await new Promise<void>((done) => http.close(() => done()));
    resetFeatureFlagsForTests();
    await closePool();
  });

  beforeEach(async () => {
    resetApiRateLimits();
    resetFeatureFlagsForTests();
    process.env.ADMIN_METRICS_TOKEN = TOKEN;
    const pool = getPool();
    await pool.query(
      `TRUNCATE users, feature_flags, feature_flag_overrides, feature_flag_audit
       RESTART IDENTITY CASCADE`,
    );
    owner = await upsertUser({ clerkId: "clerk-jb-owner", displayName: "Dona", avatarUrl: null });
    admin = await upsertUser({ clerkId: "clerk-jb-admin", displayName: "Adm", avatarUrl: null });
    member = await upsertUser({ clerkId: "clerk-jb-member", displayName: "Bia", avatarUrl: null });
    manager = await upsertUser({ clerkId: "clerk-jb-manager", displayName: "Gerente", avatarUrl: null });
    stranger = await upsertUser({ clerkId: "clerk-jb-stranger", displayName: "Zé", avatarUrl: null });

    const created = await pool.query<{ id: string }>(
      `INSERT INTO servers (name, owner_id)
       VALUES ('Sessão do sodtz', $1), ('Garagem', $1), ('Jam ligada', $1) RETURNING id`,
      [owner.id],
    );
    [serverId, otherServerId, betaServerId] = created.rows.map((row) => row.id) as [
      string,
      string,
      string,
    ];
    for (const id of [serverId, otherServerId, betaServerId]) {
      await pool.query(
        `INSERT INTO server_members (server_id, user_id, role)
         VALUES ($1, $2, 'owner'), ($1, $3, 'admin'), ($1, $4, 'member'), ($1, $5, 'member')`,
        [id, owner.id, admin.id, member.id, manager.id],
      );
    }
    // The manager is an ordinary member with a cargo that holds MANAGE_CHANNELS.
    const role = await pool.query<{ id: string }>(
      `INSERT INTO roles (server_id, name, permissions, position)
       VALUES ($1, 'Gerente', $2, 5) RETURNING id`,
      [serverId, String(Permission.MANAGE_CHANNELS | Permission.VIEW_CHANNEL)],
    );
    await pool.query(
      `INSERT INTO member_roles (server_id, user_id, role_id) VALUES ($1, $2, $3)`,
      [serverId, manager.id, role.rows[0]!.id],
    );
    await startFeatureFlags();
    await setServerFlagOverride("jam_channels", betaServerId, true, { kind: "dashboard" });
  });

  afterEach(() => {
    stubs.actor = null;
  });

  const state = async (as: Actor) =>
    jamBetaStateSchema.parse((await call(as, "GET", "/api/jam-beta")).body);
  const join = (as: Actor, body: Record<string, unknown>) =>
    call<{ entry: Record<string, unknown>; error?: string }>(as, "POST", "/api/jam-beta", body);
  const rows = async () =>
    (await getPool().query(`SELECT * FROM jam_beta_signups ORDER BY created_at`)).rows;

  describe("with the flag off", () => {
    it("is nothing at all: the state is off, the write is a 404, no row is written", async () => {
      expect(await state(owner)).toEqual({
        enabled: false,
        entry: null,
        servers: [],
        inBetaServer: false,
      });
      const refused = await join(owner, { instruments: ["guitar"] });
      expect(refused.status).toBe(404);
      expect(await rows()).toEqual([]);
    });

    it("the configs say teaser false, and the closed site config is the one it was", async () => {
      expect(
        jamPublicMeConfigSchema.parse((await call(owner, "GET", "/api/jam-public/config")).body),
      ).toMatchObject({ enabled: false, teaser: false });
      const site = await call(stranger, "GET", "/api/public/jams/config");
      expect(publicJamConfigSchema.parse(site.body)).toEqual({ enabled: false, teaser: false, inbox: false });
    });
  });

  describe("the flag as a row", () => {
    beforeEach(async () => {
      await flag("jam_teaser", true);
    });

    it("turns on live, and is served beside jam_public without depending on it", async () => {
      expect(
        jamPublicMeConfigSchema.parse((await call(owner, "GET", "/api/jam-public/config")).body),
      ).toMatchObject({ enabled: false, teaser: true });
      const site = await call("public", "GET", "/api/public/jams/config");
      expect(site.body).toEqual({ enabled: false, teaser: true, inbox: false });
      // Public jams opening later does not take the list away; the site draws it only while closed.
      await flag("jam_public", true);
      const open = await call("public", "GET", "/api/public/jams/config");
      expect(open.body).toEqual({ enabled: true, teaser: true, inbox: false });
    });

    it("turning it off again is the same nothing", async () => {
      await flag("jam_teaser", null);
      expect((await join(owner, { instruments: ["bass"] })).status).toBe(404);
      expect((await state(owner)).enabled).toBe(false);
    });
  });

  describe("joining", () => {
    beforeEach(async () => {
      await flag("jam_teaser", true);
    });

    it("an ordinary member is an interest, and the state remembers the answers", async () => {
      const before = await state(member);
      expect(before).toMatchObject({ enabled: true, entry: null, servers: [], inBetaServer: true });

      const joined = await join(member, { instruments: ["keys", "guitar"], ref: "jam-teaser" });
      expect(joined.status).toBe(200);
      expect(joined.body.entry).toMatchObject({
        kind: "interest",
        instruments: ["guitar", "keys"],
        serverId: null,
        serverName: null,
        ref: "jam-teaser",
      });
      expect((await state(member)).entry).toMatchObject({ kind: "interest", ref: "jam-teaser" });
    });

    it("joining twice updates the one row: answers replaced, ref and created_at kept", async () => {
      await join(member, { instruments: ["guitar"], ref: "jam-teaser" });
      const first = (await rows())[0]!;
      const second = await join(member, { instruments: ["drums", "drums", "bass"], ref: "clip-teaser" });
      expect(second.status).toBe(200);
      expect(second.body.entry).toMatchObject({
        instruments: ["bass", "drums"],
        ref: "jam-teaser",
      });
      const all = await rows();
      expect(all).toHaveLength(1);
      expect(all[0].created_at.getTime()).toBe(first.created_at.getTime());
      expect(all[0].updated_at.getTime()).toBeGreaterThanOrEqual(first.updated_at.getTime());
    });

    it("`listen` stands alone, and a bad ref is dropped rather than refused", async () => {
      const joined = await join(member, { instruments: ["guitar", "listen", "bass"], ref: "not a tag!" });
      expect(joined.status).toBe(200);
      expect(joined.body.entry).toMatchObject({ instruments: ["listen"], ref: null });
    });

    it("needs at least one answer, and only the known ones", async () => {
      expect((await join(member, { instruments: [] })).status).toBe(400);
      expect((await join(member, { instruments: ["kazoo"] })).status).toBe(400);
      expect((await join(member, {})).status).toBe(400);
      expect(await rows()).toEqual([]);
    });

    it("answers 429 past the burst, with a Retry-After", async () => {
      for (let i = 0; i < 5; i += 1) {
        expect((await join(member, { instruments: ["guitar"] })).status).toBe(200);
      }
      const slowed = await call(member, "POST", "/api/jam-beta", { instruments: ["guitar"] });
      expect(slowed.status).toBe(429);
      expect(slowed.headers.get("retry-after")).toBeTruthy();
    });
  });

  describe("asking for a server", () => {
    beforeEach(async () => {
      await flag("jam_teaser", true);
    });

    it("the owner and an admin may, and the row is a request naming the server", async () => {
      for (const who of [owner, admin]) {
        const joined = await join(who, { instruments: ["vocals"], serverId });
        expect(joined.status).toBe(200);
        expect(joined.body.entry).toMatchObject({
          kind: "request",
          serverId,
          serverName: "Sessão do sodtz",
        });
      }
    });

    it("a member who manages channels through a cargo may too", async () => {
      const joined = await join(manager, { instruments: ["bass"], serverId });
      expect(joined.status).toBe(200);
      expect(joined.body.entry).toMatchObject({ kind: "request", serverId });
      // A cargo in one server does not carry to another.
      const elsewhere = await join(manager, { instruments: ["bass"], serverId: otherServerId });
      expect(elsewhere.status).toBe(403);
    });

    it("an ordinary member may not ask: 403, and nothing is written", async () => {
      const refused = await join(member, { instruments: ["drums"], serverId });
      expect(refused.status).toBe(403);
      expect(refused.body.error).toBe("jam_beta_server_not_allowed");
      expect(await rows()).toEqual([]);
    });

    it("a stranger to the server is told it does not exist", async () => {
      const refused = await join(stranger, { instruments: ["drums"], serverId });
      expect(refused.status).toBe(404);
      expect(await rows()).toEqual([]);
    });

    it("a server where Jam is already on is a 409", async () => {
      const refused = await join(owner, { instruments: ["keys"], serverId: betaServerId });
      expect(refused.status).toBe(409);
      expect(refused.body.error).toBe("jam_beta_server_already_on");
    });

    it("changing the answer to 'the QG' turns the request into an interest", async () => {
      await join(owner, { instruments: ["guitar"], serverId });
      const switched = await join(owner, { instruments: ["guitar"], serverId: null });
      expect(switched.body.entry).toMatchObject({ kind: "interest", serverId: null });
      expect(await rows()).toHaveLength(1);
    });

    it("a deleted server leaves the person on the list, without the server", async () => {
      await join(owner, { instruments: ["guitar"], serverId });
      await getPool().query(`DELETE FROM servers WHERE id = $1`, [serverId]);
      expect((await state(owner)).entry).toMatchObject({ serverId: null, serverName: null });
    });
  });

  describe("the state", () => {
    beforeEach(async () => {
      await flag("jam_teaser", true);
    });

    it("names only the servers the caller may ask for, and not the ones with Jam on", async () => {
      const owned = await state(owner);
      expect(owned.servers.map((one) => one.name)).toEqual(["Garagem", "Sessão do sodtz"]);
      expect(owned.inBetaServer).toBe(true);
      expect((await state(admin)).servers).toHaveLength(2);
      expect((await state(manager)).servers.map((one) => one.name)).toEqual(["Sessão do sodtz"]);
      expect((await state(member)).servers).toEqual([]);
      expect(await state(stranger)).toMatchObject({ servers: [], inBetaServer: false });
    });

    it("turning Jam on for a server takes it off the question and says the beta is on", async () => {
      await setServerFlagOverride("jam_channels", serverId, true, { kind: "dashboard" });
      await setServerFlagOverride("jam_channels", otherServerId, true, { kind: "dashboard" });
      expect((await state(owner)).servers).toEqual([]);
    });

    it("nobody reads anybody else's row", async () => {
      await join(member, { instruments: ["drums"] });
      expect((await state(owner)).entry).toBeNull();
      expect((await state(member)).entry).toMatchObject({ instruments: ["drums"] });
      expect((await call(owner, "GET", "/api/jam-beta?userId=" + member.id)).body).toMatchObject({
        entry: null,
      });
    });
  });

  describe("the operator's read", () => {
    beforeEach(async () => {
      await flag("jam_teaser", true);
      await join(owner, { instruments: ["guitar", "bass"], serverId, ref: "jam-teaser" });
      await join(member, { instruments: ["listen"], ref: "clip-teaser" });
      await join(admin, { instruments: ["guitar"] });
    });

    it("is on the machine-token table, GET only, and never an account's", async () => {
      expect(matchAdminMachineRoute("GET", "/api/admin/jam-beta")).not.toBeNull();
      expect(matchAdminMachineRoute("PUT", "/api/admin/jam-beta")).toBeNull();
      expect(matchAdminMachineRoute("POST", "/api/admin/jam-beta")).toBeNull();
      // An ordinary session is no operator.
      expect((await call(member, "GET", "/api/admin/jam-beta")).status).not.toBe(200);
    });

    it("counts by kind, instrument and door, and names the account and the server", async () => {
      const result = await call<{
        enabled: boolean;
        totals: Record<string, number>;
        byInstrument: Record<string, number>;
        byRef: Record<string, number>;
        rows: Array<Record<string, unknown>>;
      }>("machine", "GET", "/api/admin/jam-beta");
      expect(result.status).toBe(200);
      expect(result.body.enabled).toBe(true);
      expect(result.body.totals).toEqual({ all: 3, request: 1, interest: 2 });
      expect(result.body.byInstrument).toEqual({
        guitar: 2,
        bass: 1,
        drums: 0,
        vocals: 0,
        keys: 0,
        other: 0,
        listen: 1,
      });
      expect(result.body.byRef).toEqual({ "jam-teaser": 1, "clip-teaser": 1, none: 1 });
      expect(result.body.rows).toHaveLength(3);
      const request = result.body.rows.find((row) => row.kind === "request")!;
      expect(request).toMatchObject({
        tag: expect.stringMatching(/^dona#\d{4}$/),
        handle: null,
        instruments: ["guitar", "bass"],
        ref: "jam-teaser",
        server: { id: serverId, name: "Sessão do sodtz", memberCount: 4, jamOn: false },
      });
      expect(result.body.rows.filter((row) => row.server === null)).toHaveLength(2);
    });

    it("reads whatever the flag says: the list outlives the campaign", async () => {
      await flag("jam_teaser", null);
      const result = await call<{ enabled: boolean; totals: { all: number } }>(
        "machine",
        "GET",
        "/api/admin/jam-beta",
      );
      expect(result.body).toMatchObject({ enabled: false, totals: { all: 3 } });
    });
  });
});
