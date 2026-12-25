import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Lost access to a live stream, kept across a restart and between two API
 * instances, on a real Postgres. "Restart" here is the memory being emptied.
 */
const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;
if (DATABASE_URL) {
  process.env.DATABASE_URL = DATABASE_URL;
}

const { getPool, initDb, closePool } = await import("../db.js");
const { upsertUser } = await import("../services/users.js");
const { createServer } = await import("../services/servers.js");
const { resetHlsRevocationsForTests } = await import("./hls-revocation.js");
const {
  flushHlsRevocationsForTests,
  isHlsTokenRefused,
  refreshHlsRevocations,
  resetHlsRevocationStoreForTests,
  saveHlsRevocation,
  startHlsRevocations,
} = await import("./hls-revocation-store.js");

const HOUR = 60 * 60_000;

describeDb("hls revocations that outlive the process", () => {
  let member: string;
  let outsider: string;
  let channelId: string;
  let stops: (() => Promise<void>)[] = [];

  beforeAll(async () => {
    await initDb();
  });

  afterAll(async () => {
    await closePool();
  });

  beforeEach(async () => {
    vi.stubEnv("LIVE_HLS_ENABLED", "true");
    vi.stubEnv("LIVEKIT_URL", "wss://sfu.example.test");
    vi.stubEnv("LIVEKIT_API_KEY", "key");
    vi.stubEnv("LIVEKIT_API_SECRET", "secret");
    for (const name of ["BUCKET", "ACCESS_KEY_ID", "SECRET_ACCESS_KEY"]) {
      vi.stubEnv(`LIVE_HLS_S3_${name}`, "x");
    }
    vi.stubEnv("LIVE_HLS_S3_ENDPOINT", "https://s3.example.test");
    await getPool().query(`TRUNCATE users, hls_revocations RESTART IDENTITY CASCADE`);
    member = (await upsertUser({ clerkId: "m", displayName: "M", avatarUrl: null })).id;
    outsider = (await upsertUser({ clerkId: "o", displayName: "O", avatarUrl: null })).id;
    channelId = (await createServer("Hall", member)).channels.find((c) => c.type === "voice")!.id;
    await getPool().query(
      `INSERT INTO hls_sessions (channel_id, object_prefix, started_at) VALUES ($1, $2, NOW())`,
      [channelId, `live/${channelId}/1`],
    );
    restart();
    return async () => {
      await Promise.all(stops.map((stop) => stop()));
      stops = [];
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
    };
  });

  function restart() {
    resetHlsRevocationsForTests();
    resetHlsRevocationStoreForTests();
  }

  async function boot() {
    stops.push(await startHlsRevocations());
  }

  const refused = (userId: string, tokenIssuedAt: number) =>
    isHlsTokenRefused({ userId, channelId, tokenIssuedAt });

  const rows = async () =>
    (await getPool().query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM hls_revocations`)).rows[0]!.n;

  it("keeps its scope, and never catches a token from after it", async () => {
    const at = Date.now();
    saveHlsRevocation([channelId], { exceptUserIds: [member] }, at);
    await flushHlsRevocationsForTests();
    for (let restarts = 0; restarts < 2; restarts += 1) {
      restart();
      await boot();
      expect(await refused(outsider, at - 1)).toBe(true);
      expect(await refused(member, at - 1)).toBe(false);
      // Let back in before the restart: the token they got then still works.
      expect(await refused(outsider, at + 1)).toBe(false);
    }
  });

  it("reaches an instance that never heard the eviction", async () => {
    await boot();
    const at = Date.now();
    // Writes the row and leaves this process's memory alone, like a sibling's.
    saveHlsRevocation([channelId], { onlyUserIds: [outsider] }, at);
    await flushHlsRevocationsForTests();
    expect(await refused(outsider, at - 1)).toBe(false);
    await refreshHlsRevocations();
    expect(await refused(outsider, at - 1)).toBe(true);
  });

  it("asks Postgres nothing per viewer", async () => {
    await boot();
    const query = vi.spyOn(getPool(), "query");
    for (let viewer = 0; viewer < 50; viewer += 1) {
      await refused(`viewer-${viewer}`, Date.now() - 1_000);
    }
    expect(query).not.toHaveBeenCalled();
  });

  it("goes when the tokens it could catch are gone", async () => {
    const at = Date.now() - 2 * HOUR;
    saveHlsRevocation([channelId], undefined, at);
    await flushHlsRevocationsForTests();
    expect(await rows()).toBe(1);
    await boot();
    expect(await rows()).toBe(0);
  });

  it("writes nothing for a channel with no broadcast", async () => {
    await getPool().query(`DELETE FROM hls_sessions`);
    saveHlsRevocation([channelId]);
    await flushHlsRevocationsForTests();
    expect(await rows()).toBe(0);
  });

  it("keeps a revocation it could not write, and writes it later", async () => {
    vi.spyOn(getPool(), "query").mockRejectedValueOnce(new Error("down") as never);
    saveHlsRevocation([channelId]);
    await flushHlsRevocationsForTests();
    await flushHlsRevocationsForTests();
    expect(await rows()).toBe(1);
  });

  it.each([
    ["fails", () => Promise.reject(new Error("down"))],
    ["hangs", () => new Promise(() => {})],
  ] as const)("a check that %s cuts nobody off", async (_how, answer) => {
    const before = Date.now() - 1_000;
    const real = getPool().query.bind(getPool()) as (...args: unknown[]) => unknown;
    let down = false;
    vi.spyOn(getPool(), "query").mockImplementation(((...args: unknown[]) =>
      String(args[0]).includes("hls_revocations")
        ? Promise.reject(new Error("down"))
        : down
          ? answer()
          : real(...args)) as never);
    await boot();
    down = true;
    const viewer = "00000000-0000-4000-8000-000000000001";
    expect(await refused(viewer, before)).toBe(false);
  });

  it("checks each viewer once when the boot read failed, until a read gets through", async () => {
    const before = Date.now() - 1_000;
    const real = getPool().query.bind(getPool());
    let down = true;
    const query = vi.spyOn(getPool(), "query").mockImplementation(((...args: unknown[]) =>
      down && String(args[0]).includes("hls_revocations")
        ? Promise.reject(new Error("down"))
        : (real as (...a: unknown[]) => unknown)(...args)) as never);
    await boot();

    expect(await refused(member, before)).toBe(false);
    expect(await refused(outsider, before)).toBe(true);
    query.mockClear();
    for (let i = 0; i < 20; i += 1) {
      await refused(member, before);
      await refused(outsider, before);
      // Handed out by a running process, so already checked.
      await refused("new-viewer", Date.now() + 1);
    }
    expect(query).not.toHaveBeenCalled();

    down = false;
    expect(await refreshHlsRevocations()).toBe(true);
    query.mockClear();
    expect(await refused(outsider, before)).toBe(false);
    expect(query).not.toHaveBeenCalled();
  });
});
