import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * `client_wait_for_socket` reaches the client on `/api/me`. The flag is set the
 * way production sets it, as a row (CLAUDE.md pitfall 12).
 */

const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

if (DATABASE_URL) {
  process.env.DATABASE_URL = DATABASE_URL;
}
delete process.env.CLIENT_WAIT_FOR_SOCKET;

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

const { handleApi } = await import("./index.js");
const { initDb, closePool } = await import("../db.js");
const { upsertUser } = await import("../services/users.js");
const { resetFeatureFlagsForTests, setGlobalFlag, startFeatureFlags } = await import(
  "../lib/flags.js"
);

let http: Server;
let baseUrl: string;

async function me(): Promise<Record<string, unknown>> {
  const response = await fetch(`${baseUrl}/api/me`, {
    headers: { Authorization: "Bearer test" },
  });
  expect(response.status).toBe(200);
  return (await response.json()) as Record<string, unknown>;
}

describeDb("wait for socket on /api/me", () => {
  beforeAll(async () => {
    await initDb();
    http = createServer((req, res) => {
      const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
      void handleApi(req, res, pathname);
    });
    await new Promise<void>((done) => http.listen(0, done));
    baseUrl = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
    stubs.actor = await upsertUser({
      clerkId: "wait_for_socket_user",
      displayName: "Waiter",
      avatarUrl: null,
    });
  });

  afterAll(async () => {
    await new Promise<void>((done) => http.close(() => done()));
    resetFeatureFlagsForTests();
    await closePool();
  });

  it("says nothing while the flag is off, and true while it is on", async () => {
    await startFeatureFlags();
    await setGlobalFlag("client_wait_for_socket", false, { kind: "dashboard" });
    expect(await me()).not.toHaveProperty("waitForSocket");
    await setGlobalFlag("client_wait_for_socket", true, { kind: "dashboard" });
    expect((await me()).waitForSocket).toBe(true);
    await setGlobalFlag("client_wait_for_socket", null, { kind: "dashboard" });
    expect(await me()).not.toHaveProperty("waitForSocket");
  });
});
