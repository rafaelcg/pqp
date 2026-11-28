import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { jamConfigSchema } from "@pqp/shared";

/**
 * `jam_beta_notice`: the "A Jam chegou" corner card of the closed beta, served
 * as `betaNotice` on `GET /api/jam/config?serverId=`. Per server, default off,
 * and only ever true where `jam_channels` is on too.
 *
 * Flags are set the way production sets them: rows read after
 * `startFeatureFlags()`, never an environment variable (CLAUDE.md pitfall 12).
 */

const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

if (DATABASE_URL) {
  process.env.DATABASE_URL = DATABASE_URL;
}
delete process.env.JAM_CHANNELS;
delete process.env.JAM_BETA_NOTICE;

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
const { resetFeatureFlagsForTests, setGlobalFlag, setServerFlagOverride, startFeatureFlags } =
  await import("../lib/flags.js");

let http: Server;
let baseUrl: string;
let serverId: string;
let otherServerId: string;

async function config(server?: string) {
  const response = await fetch(`${baseUrl}/api/jam/config${server ? `?serverId=${server}` : ""}`, {
    headers: { Authorization: "Bearer test" },
  });
  expect(response.status).toBe(200);
  const body = jamConfigSchema.parse(await response.json());
  return { enabled: body.enabled, betaNotice: body.betaNotice };
}

const set = (key: "jam_channels" | "jam_beta_notice", server: string, value: boolean | null) =>
  setServerFlagOverride(key, server, value, { kind: "dashboard" });

describeDb("jam_beta_notice: served on the jam config", () => {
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
    await new Promise<void>((done) => http.close(() => done()));
    resetFeatureFlagsForTests();
    await closePool();
  });

  beforeEach(async () => {
    resetApiRateLimits();
    resetFeatureFlagsForTests();
    await getPool().query(
      `TRUNCATE users, servers, feature_flags, feature_flag_overrides, feature_flag_audit
       RESTART IDENTITY CASCADE`,
    );
    stubs.actor = await upsertUser({
      clerkId: "clerk_jam_beta_notice",
      displayName: "Alice",
      avatarUrl: null,
    });
    serverId = (await createPqpServer("Beta", stubs.actor.id)).server.id;
    otherServerId = (await createPqpServer("Outro", stubs.actor.id)).server.id;
    await startFeatureFlags();
  });

  it("is off by default, even where jam channels are on", async () => {
    expect(await config(serverId)).toEqual({ enabled: false, betaNotice: false });
    await set("jam_channels", serverId, true);
    expect(await config(serverId)).toEqual({ enabled: true, betaNotice: false });
  });

  it("an override turns it on for that server only, and off again live", async () => {
    await set("jam_channels", serverId, true);
    await set("jam_channels", otherServerId, true);
    await set("jam_beta_notice", serverId, true);
    expect(await config(serverId)).toEqual({ enabled: true, betaNotice: true });
    expect(await config(otherServerId)).toEqual({ enabled: true, betaNotice: false });

    await set("jam_beta_notice", serverId, null);
    expect(await config(serverId)).toEqual({ enabled: true, betaNotice: false });
  });

  it("never announces a Jam nobody may create", async () => {
    await set("jam_beta_notice", serverId, true);
    expect(await config(serverId)).toEqual({ enabled: false, betaNotice: false });
  });

  it("a global row still needs a named server", async () => {
    await setGlobalFlag("jam_channels", true, { kind: "dashboard" });
    await setGlobalFlag("jam_beta_notice", true, { kind: "dashboard" });
    expect(await config(serverId)).toEqual({ enabled: true, betaNotice: true });
    expect(await config()).toEqual({ enabled: true, betaNotice: false });
    expect(await config("nope")).toEqual({ enabled: true, betaNotice: false });
  });

  it("a server override off wins over a global on", async () => {
    await setGlobalFlag("jam_channels", true, { kind: "dashboard" });
    await setGlobalFlag("jam_beta_notice", true, { kind: "dashboard" });
    await set("jam_beta_notice", otherServerId, false);
    expect(await config(serverId)).toEqual({ enabled: true, betaNotice: true });
    expect(await config(otherServerId)).toEqual({ enabled: true, betaNotice: false });
  });
});
