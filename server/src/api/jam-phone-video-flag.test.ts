import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { jamConfigSchema } from "@pqp/shared";

/**
 * `jam_phone_video`: the phone apps' "Só áudio / Áudio e vídeo" choice, served as
 * `phoneVideo` on `GET /api/jam/config`. Global, default off, and independent of
 * `jam_channels` (the phone checks both).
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
delete process.env.JAM_PHONE_VIDEO;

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
const { resetFeatureFlagsForTests, setGlobalFlag, startFeatureFlags } = await import(
  "../lib/flags.js"
);

let http: Server;
let baseUrl: string;
let serverId: string;

async function rawConfig(server?: string): Promise<Record<string, unknown>> {
  const response = await fetch(`${baseUrl}/api/jam/config${server ? `?serverId=${server}` : ""}`, {
    headers: { Authorization: "Bearer test" },
  });
  expect(response.status).toBe(200);
  return (await response.json()) as Record<string, unknown>;
}

async function config(server?: string) {
  const body = jamConfigSchema.parse(await rawConfig(server));
  return { enabled: body.enabled, phoneVideo: body.phoneVideo };
}

describeDb("jam_phone_video: served on the jam config", () => {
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
      clerkId: "clerk_jam_phone_video",
      displayName: "Alice",
      avatarUrl: null,
    });
    serverId = (await createPqpServer("Video", stubs.actor.id)).server.id;
    await startFeatureFlags();
  });

  it("is off by default and the field is always present as a boolean", async () => {
    expect(await config(serverId)).toEqual({ enabled: false, phoneVideo: false });
    expect((await rawConfig(serverId)).phoneVideo).toBe(false);
    expect((await rawConfig()).phoneVideo).toBe(false);
  });

  it("a global row turns it on live, with or without a server, and off again", async () => {
    await setGlobalFlag("jam_phone_video", true, { kind: "dashboard" });
    expect((await config(serverId)).phoneVideo).toBe(true);
    expect((await config()).phoneVideo).toBe(true);
    await setGlobalFlag("jam_phone_video", false, { kind: "dashboard" });
    expect((await config(serverId)).phoneVideo).toBe(false);
  });

  it("does not turn jam channels on, and jam channels do not turn it on", async () => {
    await setGlobalFlag("jam_phone_video", true, { kind: "dashboard" });
    expect(await config(serverId)).toEqual({ enabled: false, phoneVideo: true });
    await setGlobalFlag("jam_phone_video", false, { kind: "dashboard" });
    await setGlobalFlag("jam_channels", true, { kind: "dashboard" });
    expect(await config(serverId)).toEqual({ enabled: true, phoneVideo: false });
  });
});
