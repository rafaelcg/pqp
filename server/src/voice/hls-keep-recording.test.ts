import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

/**
 * Recording is the host's choice: what `keep_replay` a new row gets. Driven
 * through the two statements that insert `hls_sessions` rows, against a real
 * Postgres, because the decision is made inside the INSERT.
 */

const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

if (DATABASE_URL) {
  process.env.DATABASE_URL = DATABASE_URL;
}

const { getPool, initDb, closePool } = await import("../db.js");
const { upsertUser } = await import("../services/users.js");
const flags = await import("../lib/flags.js");
const { recordSessionStarted } = await import("./hls-egress.js");
const { recordLlSessionStarted } = await import("./hls-remux.js");
const { setWatchPartyKeepReplay } = await import("./hls-history.js");
const { countDueSessions } = await import("./hls-cleanup.js");

const KEY = "watch_party_keep_recording" as const;
const START = 1_700_000_100_000;
const ACTOR = { kind: "dashboard" } as const;

describeDb("watch_party_keep_recording", () => {
  let servers: { id: string; channelId: string }[];

  beforeAll(async () => {
    await initDb();
  });

  afterAll(async () => {
    flags.resetFeatureFlagsForTests();
    await closePool();
  });

  beforeEach(async () => {
    delete process.env.WATCH_PARTY_KEEP_RECORDING;
    delete process.env.LIVE_HLS_RETENTION_MINUTES;
    delete process.env.LIVE_HLS_REPLAY_HOURS;
    flags.resetFeatureFlagsForTests();
    await getPool().query(
      `TRUNCATE users, servers, channels, hls_sessions, feature_flags,
         feature_flag_overrides, feature_flag_audit RESTART IDENTITY CASCADE`,
    );
    const user = await upsertUser({
      clerkId: "clerk_keep_recording",
      displayName: "Keeper",
      avatarUrl: null,
    });
    servers = [];
    for (const name of ["one", "two"]) {
      const server = await getPool().query<{ id: string }>(
        `INSERT INTO servers (name, owner_id) VALUES ($1, $2) RETURNING id`,
        [name, user.id],
      );
      const channel = await getPool().query<{ id: string }>(
        `INSERT INTO channels (server_id, name, type, position)
         VALUES ($1, 'watch', 'voice', 0) RETURNING id`,
        [server.rows[0]!.id],
      );
      servers.push({ id: server.rows[0]!.id, channelId: channel.rows[0]!.id });
    }
    await flags.startFeatureFlags();
  });

  const rung = (channelId: string, name: string, startedAt = START, reopen = false) =>
    recordSessionStarted(channelId, startedAt, `EG_${name}`, name, "peer", "TR", reopen);

  const ll = (channelId: string, startedAt = START) =>
    recordLlSessionStarted(channelId, startedAt, "remux-1", "peer", 500, "http://box", null);

  /** Every insert path: a ladder rung, the camera, the mic archive, LL. */
  async function startAll(channelId: string): Promise<void> {
    await rung(channelId, "720p30");
    await rung(channelId, "cam360p30", START, true);
    await rung(channelId, "mic");
    await ll(channelId);
  }

  async function kept(channelId: string): Promise<boolean[]> {
    const rows = await getPool().query<{ keep_replay: boolean }>(
      `SELECT keep_replay FROM hls_sessions WHERE channel_id = $1`,
      [channelId],
    );
    return rows.rows.map((row) => row.keep_replay);
  }

  const end = (minutesAgo: number) =>
    getPool().query(
      `UPDATE hls_sessions SET ended_at = NOW() - ($1 || ' minutes')::interval`,
      [minutesAgo],
    );

  it("keeps nothing with the flag off", async () => {
    await startAll(servers[0]!.channelId);
    expect(await kept(servers[0]!.channelId)).toEqual([false, false, false, false]);
  });

  it("keeps every row for the overridden server only", async () => {
    await flags.setServerFlagOverride(KEY, servers[0]!.id, true, ACTOR);
    await startAll(servers[0]!.channelId);
    await startAll(servers[1]!.channelId);
    expect(await kept(servers[0]!.channelId)).toEqual([true, true, true, true]);
    expect(await kept(servers[1]!.channelId)).toEqual([false, false, false, false]);
  });

  it("follows the variable, and an override of off beats it", async () => {
    process.env.WATCH_PARTY_KEEP_RECORDING = "true";
    await flags.setServerFlagOverride(KEY, servers[1]!.id, false, ACTOR);
    await startAll(servers[0]!.channelId);
    await startAll(servers[1]!.channelId);
    expect(await kept(servers[0]!.channelId)).toEqual([true, true, true, true]);
    expect(await kept(servers[1]!.channelId)).toEqual([false, false, false, false]);
  });

  it("a later row keeps the broadcast's value across a flag flip and a reopen", async () => {
    const { id, channelId } = servers[0]!;
    await rung(channelId, "720p30");
    await flags.setServerFlagOverride(KEY, id, true, ACTOR);
    await rung(channelId, "cam360p30", START, true);
    await rung(channelId, "720p30", START, true);
    expect(await kept(channelId)).toEqual([false, false]);
    // The next broadcast is the one the flip applies to.
    await rung(channelId, "720p30", START + 1);
    expect((await kept(channelId)).filter(Boolean)).toHaveLength(1);
  });

  it("keeps what the host switched on by hand, for later rows too", async () => {
    const { channelId } = servers[0]!;
    await rung(channelId, "720p30");
    await end(1);
    expect(await setWatchPartyKeepReplay(channelId, START, true)).toBe("ok");
    await rung(channelId, "mic", START, true);
    await rung(channelId, "720p30", START, true);
    expect(await kept(channelId)).toEqual([true, true]);
  });

  it("refuses the switch while the broadcast is live", async () => {
    const { channelId } = servers[0]!;
    await rung(channelId, "720p30");
    expect(await setWatchPartyKeepReplay(channelId, START, true)).toBe("unavailable");
  });

  it("the sweep takes only what is not kept, after the retention window", async () => {
    process.env.LIVE_HLS_RETENTION_MINUTES = "180";
    await flags.setServerFlagOverride(KEY, servers[0]!.id, true, ACTOR);
    await startAll(servers[0]!.channelId);
    await startAll(servers[1]!.channelId);
    await end(170);
    expect(await countDueSessions()).toBe(0);
    expect(await setWatchPartyKeepReplay(servers[1]!.channelId, START, false)).toBe("ok");
    await end(190);
    expect(await countDueSessions()).toBe(4);
    expect(await setWatchPartyKeepReplay(servers[1]!.channelId, START, true)).toBe(
      "unavailable",
    );
  });
});
