import { ownRequest } from "./pool-hold.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Runtime feature flags (`lib/flags.ts`) in one process, against a real
 * Postgres. The cross-process half is `flags-cluster.test.ts` (two module
 * graphs over real LISTEN/NOTIFY) and `flags-two-process.test.ts` (two real
 * API processes).
 *
 * The property everything here protects: WITH NO ROW, A FLAG ANSWERS EXACTLY
 * WHAT ITS OLD ENVIRONMENT READER ANSWERED. That is the self-host promise and
 * the reason a deploy of this change moves nothing in production. The old
 * readers are copied below verbatim and compared value for value.
 */

const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

if (DATABASE_URL) {
  process.env.DATABASE_URL = DATABASE_URL;
}

const flags = await import("./flags.js");
const {
  FEATURE_FLAGS,
  FEATURE_FLAG_KEYS,
  bindFlagDefault,
  isEnabled,
  resolveFlag,
  resetFeatureFlagsForTests,
  setFeatureFlagOverrideSchema,
  setFeatureFlagSchema,
} = flags;

// ---------------------------------------------------------- the old readers

const offWords = (raw: string | undefined) => {
  const value = raw?.trim().toLowerCase();
  return value !== "false" && value !== "0" && value !== "off";
};

const OLD_READERS: Record<string, (raw: string | undefined) => boolean> = {
  // `watchPartyWaitlistCampaignEnabled` before, with `isLiveHlsEnabled` false.
  watch_party_waitlist: (raw) => {
    const value = (raw ?? "").trim().toLowerCase();
    if (value === "on" || value === "true" || value === "1") return true;
    if (value === "off" || value === "false" || value === "0") return false;
    return false;
  },
  live_hls_camera: offWords,
  live_hls_camera_480: offWords,
  live_hls_voice_track: (raw) => raw === "true",
  live_hls_mic_archive: (raw) => raw === "true",
  live_hls_reap_orphans: offWords,
  hls_sharer_resume_hold: (raw) => {
    const value = (raw ?? "").trim().toLowerCase();
    return !(value === "off" || value === "false" || value === "0");
  },
  livekit_region_require_cap: (raw) => {
    const value = (raw ?? "").trim().toLowerCase();
    return value === "true" || value === "1" || value === "on";
  },
  // New with the flag, so there was no old reader: this is its definition.
  // New with the flag, so there was no old reader: this is its definition.
  audience_set_query: offWords,
  sfu_region_scoped_calls: offWords,
  // New with the flag, so there was no old reader: this is its definition.
  sfu_video_budget_per_box: offWords,
  // New with the flag, so there was no old reader: this is its definition.
  sfu_video_price_calibrated: offWords,
  voice_mesh_resume_requires_cap: (raw) => raw === "true",
  turn_prefer_static: (raw) => raw === "true",
  member_status_previous_read: (raw) => raw === "true",
  read_cache: offWords,
  // New with the flags, so there was no old reader: this is their definition.
  channel_access_previous_sql: (raw) => raw === "true",
  unread_previous_sql: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  user_stats: offWords,
  // New with the flag, so there was no old reader: this is its definition.
  year_recap: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  default_text_filter: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  voice_audio_self_heal: offWords,
  // New with the flag, so there was no old reader: this is its definition.
  voice_calm_detector: offWords,
  // New with the flag, so there was no old reader: this is its definition.
  desktop_hidden_video_pause: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  voice_fast_join: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  instant_switch: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  clean_voice_default: offWords,
  // New with the flag, so there was no old reader: this is its definition.
  voice_gate: offWords,
  // New with the flag, so there was no old reader: this is its definition.
  raised_hand_sticky: offWords,
  // New with the flag, so there was no old reader: this is its definition.
  message_list_windowing: offWords,
  // New with the flag, so there was no old reader: this is its definition.
  ws_auth_admission: offWords,
  push_fanout_pacing: offWords,
  // New with the flag, so there was no old reader: this is its definition.
  ws_shared_deflate: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  presence_lean_fanout: (raw) => raw === "true",
  call_ring_state: (raw) => raw === "true",
  rust_server_settings: (raw) => raw === "true",
  rust_server_settings_shadow: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  rust_config_reads: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  rust_config_reads_shadow: (raw) => raw === "true",
  community_home: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  forward_messages: (raw) => raw === "true",
  community_home_vip: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  bau_payments: (raw) => raw === "true",
  community_home_translation: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  bau_mobile_rendition: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  bau_custom_cover: offWords,
  community_home_video_captions: (raw) => raw === "true",
  bau_post_push: (raw) => raw === "true",
  bau_follow: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  bau_public_posts: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  bau_latest_preview: offWords,
  // New with the flag, so there was no old reader: this is its definition.
  desktop_share_audio_native: (raw) => raw === "true",
  party_newcomer_experience: (raw) => raw === "true",
  party_fast_start: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  watch_camera_sync: (raw) => raw === "true",
  watch_party_server_audience: (raw) => raw === "true",
  watch_party_keep_recording: (raw) => raw === "true",
  client_force_update: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  client_start_spread: (raw) => raw === "true",
  client_force_update_in_call: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  push_attention_gate: (raw) => raw === "true",
  share_high_motion_guard: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  share_game_capture_hint: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  share_fast_start_quality: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  linux_desktop_system_audio: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  mac_desktop_system_audio: offWords,
  // New with the flag, so there was no old reader: this is its definition.
  share_sound_promotion: offWords,
  // New with the flag, so there was no old reader: this is its definition.
  audience_mode: (raw) => raw === "true",
  watch_now_banner: (raw) => raw === "true",
  stream_start_notifications: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  live_preview: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  desktop_notify_default_on: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  voice_notes: (raw) => raw === "true",
  soundboard: (raw) => raw === "true",
  attachment_pin_copy: (raw) => raw === "true",
  custom_bots: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  bot_test_chat: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  voice_note_transcription: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  notify_open_channel: (raw) => raw === "true",
  mention_ids_from_db: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  send_fewer_trips: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  newcomer_invite_moment: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  first_night_test: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  conversations_home: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  conversations_home_phone_tabs: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  forum_channels: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  forum_announcement: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  jam_channels: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  jam_beta_notice: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  report_attachment_preview: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  emulator_room: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  nudge: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  // New with the flag, so there was no old reader: this is its definition.
  community_listing_nudge: offWords,
  retro_look: offWords,
  // New with the flag, so there was no old reader: this is its definition.
  pqp_look: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  stories: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  stories_friends: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition. A kill switch: on unless off.
  stories_eager_uploads: offWords,
  // New with the flag, so there was no old reader: this is its definition. A kill switch: on unless off.
  age_gate_readback: offWords,
  // New with the flag, so there was no old reader: this is its definition.
  mixed_channel_list: (raw) => raw === "true",
  discord_bring_crew: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  discord_import_existing: (raw) => raw === "true",
  discord_import_notice: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  hint_diet: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  hint_budget: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  redesign: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  apps: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  app_pane_layout_v2: offWords,
  locadora_share: (raw) => raw === "true",
  locadora_save_sync: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  apps_landing: (raw) => raw === "true",
  // New with the flags, so there was no old reader: this is their definition.
  locadora_guest: (raw) => raw === "true",
  locadora_saves_announced: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  jam_public: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  jam_public_default_in_communities: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  jam_public_new_account_review: (raw) =>
    !["false", "0", "off"].includes((raw ?? "").trim().toLowerCase()),
  // New with the flag, so there was no old reader: this is its definition.
  jam_announcement: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  jam_teaser: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  jam_site_inbox: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  jam_take_notices: (raw) =>
    !["false", "0", "off"].includes((raw ?? "").trim().toLowerCase()),
  // New with the flag, so there was no old reader: this is its definition.
  jam_audio_copy: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  jam_funnel_events: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  jam_phone_video: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  client_wait_for_socket: (raw) => raw === "true",
  // New with the flag, so there was no old reader: this is its definition.
  stable_media_urls: offWords,
};

const SAMPLES = [
  undefined,
  "",
  "true",
  "TRUE",
  " true ",
  "false",
  "FALSE",
  "0",
  "1",
  "on",
  "off",
  "OFF",
  "yes",
  "banana",
];

function envName(key: keyof typeof FEATURE_FLAGS): string {
  return FEATURE_FLAGS[key].env;
}

function clearFlagEnv(): void {
  for (const key of FEATURE_FLAG_KEYS) {
    delete process.env[envName(key)];
  }
  delete process.env.FEATURE_FLAGS_TTL_MS;
}

describe("the registry", () => {
  afterEach(() => {
    clearFlagEnv();
    resetFeatureFlagsForTests();
  });

  it("covers exactly the flags the old readers did", () => {
    expect(Object.keys(OLD_READERS).sort()).toEqual([...FEATURE_FLAG_KEYS].sort());
  });

  it("answers, with no row, exactly what every old env reader answered", () => {
    // The waitlist's code default is bound to `isLiveHlsEnabled`; here it is
    // false, which is what the copied reader assumes.
    bindFlagDefault("watch_party_waitlist", () => false);
    for (const key of FEATURE_FLAG_KEYS) {
      for (const raw of SAMPLES) {
        if (raw === undefined) {
          delete process.env[envName(key)];
        } else {
          process.env[envName(key)] = raw;
        }
        expect(
          { key, raw, value: isEnabled(key) },
        ).toEqual({ key, raw, value: OLD_READERS[key]!(raw) });
      }
      delete process.env[envName(key)];
    }
  });

  it("a bound default is followed only when the environment says nothing", () => {
    let live = true;
    bindFlagDefault("watch_party_waitlist", () => live);
    expect(resolveFlag("watch_party_waitlist")).toEqual({ value: true, source: "default" });
    live = false;
    expect(isEnabled("watch_party_waitlist")).toBe(false);
    process.env.WATCH_PARTY_WAITLIST = "on";
    expect(resolveFlag("watch_party_waitlist")).toEqual({ value: true, source: "env" });
  });

  it("the write schemas refuse a key nobody registered", () => {
    expect(setFeatureFlagSchema.safeParse({ key: "made_up", enabled: true }).success).toBe(false);
    expect(
      setFeatureFlagSchema.safeParse({ key: "live_hls_camera_480", enabled: null }).success,
    ).toBe(true);
    expect(
      setFeatureFlagOverrideSchema.safeParse({
        key: "watch_party_waitlist",
        serverId: "not-a-uuid",
        enabled: true,
      }).success,
    ).toBe(false);
  });
});

const { getPool, initDb, closePool } = await import("../db.js");
const { upsertUser } = await import("../services/users.js");

describeDb("runtime flags against Postgres", () => {
  let serverId: string;
  let otherServerId: string;
  let moderatorId: string;

  beforeAll(async () => {
    await initDb();
  });

  afterAll(async () => {
    await closePool();
  });

  beforeEach(async () => {
    clearFlagEnv();
    resetFeatureFlagsForTests();
    bindFlagDefault("watch_party_waitlist", () => false);
    const pool = getPool();
    await pool.query(`TRUNCATE users RESTART IDENTITY CASCADE`);
    await pool.query(`TRUNCATE feature_flags, feature_flag_overrides, feature_flag_audit`);
    const owner = await upsertUser({
      clerkId: "clerk-flags-owner",
      displayName: "Dona",
      avatarUrl: null,
    });
    moderatorId = owner.id;
    const created = await pool.query<{ id: string }>(
      `INSERT INTO servers (name, owner_id) VALUES ('Cinemoon', $1), ('Outro', $1) RETURNING id`,
      [owner.id],
    );
    serverId = created.rows[0]!.id;
    otherServerId = created.rows[1]!.id;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearFlagEnv();
    resetFeatureFlagsForTests();
  });

  it("override beats global beats env beats default", async () => {
    await flags.startFeatureFlags();
    process.env.WATCH_PARTY_WAITLIST = "off";
    expect(resolveFlag("watch_party_waitlist", { serverId })).toEqual({
      value: false,
      source: "env",
    });

    await flags.setGlobalFlag("watch_party_waitlist", true, { kind: "dashboard" });
    expect(resolveFlag("watch_party_waitlist", { serverId })).toEqual({
      value: true,
      source: "global",
    });

    await flags.setServerFlagOverride("watch_party_waitlist", serverId, false, {
      kind: "moderator",
      userId: moderatorId,
    });
    expect(resolveFlag("watch_party_waitlist", { serverId })).toEqual({
      value: false,
      source: "server",
    });
    // Another server, and no server at all, still get the global answer.
    expect(isEnabled("watch_party_waitlist", { serverId: otherServerId })).toBe(true);
    expect(isEnabled("watch_party_waitlist")).toBe(true);

    // Clearing the override hands that server back to the global row...
    await flags.setServerFlagOverride("watch_party_waitlist", serverId, null, {
      kind: "dashboard",
    });
    expect(resolveFlag("watch_party_waitlist", { serverId }).source).toBe("global");
    // ...and clearing the global row hands everybody back to the variable.
    await flags.setGlobalFlag("watch_party_waitlist", null, { kind: "dashboard" });
    expect(resolveFlag("watch_party_waitlist", { serverId })).toEqual({
      value: false,
      source: "env",
    });
    delete process.env.WATCH_PARTY_WAITLIST;
    expect(resolveFlag("watch_party_waitlist", { serverId }).source).toBe("default");
  });

  it("a global row beats a variable that says the opposite, both ways", async () => {
    await flags.startFeatureFlags();
    process.env.LIVE_HLS_CAMERA_480 = "false";
    await flags.setGlobalFlag("live_hls_camera_480", true, { kind: "dashboard" });
    expect(isEnabled("live_hls_camera_480")).toBe(true);
    process.env.TURN_PREFER_STATIC = "true";
    await flags.setGlobalFlag("turn_prefer_static", false, { kind: "dashboard" });
    expect(isEnabled("turn_prefer_static")).toBe(false);
  });

  it("refuses a per-server override for a flag that has none, and an unknown server", async () => {
    await expect(
      flags.setServerFlagOverride("live_hls_camera_480", serverId, true, { kind: "dashboard" }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      flags.setServerFlagOverride(
        "watch_party_waitlist",
        "00000000-0000-4000-8000-000000000009",
        true,
        { kind: "dashboard" },
      ),
    ).rejects.toMatchObject({ status: 404 });
    const audit = await getPool().query(`SELECT 1 FROM feature_flag_audit`);
    expect(audit.rowCount).toBe(0);
  });

  it("audits every change with its actor, and a write that changes nothing is not a flip", async () => {
    await flags.startFeatureFlags();
    await flags.setGlobalFlag("community_home", true, { kind: "moderator", userId: moderatorId });
    await flags.setGlobalFlag("community_home", true, { kind: "dashboard" });
    await flags.setGlobalFlag("community_home", false, { kind: "dashboard" });
    await flags.setServerFlagOverride("watch_party_waitlist", serverId, true, {
      kind: "dashboard",
    });

    const list = await flags.listFeatureFlags();
    expect(list.audit.map((entry) => [entry.key, entry.previous, entry.next, entry.actorKind])).toEqual([
      ["watch_party_waitlist", null, true, "dashboard"],
      ["community_home", true, false, "dashboard"],
      ["community_home", null, true, "moderator"],
    ]);
    expect(list.audit[2]!.actorName).toBe("Dona");
    expect(list.audit[0]!.serverName).toBe("Cinemoon");

    const home = list.flags.find((flag) => flag.key === "community_home")!;
    expect(home).toMatchObject({
      env: "COMMUNITY_HOME_ENABLED",
      envSet: false,
      envDefault: false,
      stored: { enabled: false },
      effective: false,
      source: "global",
    });
    const waitlist = list.flags.find((flag) => flag.key === "watch_party_waitlist")!;
    expect(waitlist.overrides).toEqual([
      expect.objectContaining({ serverId, serverName: "Cinemoon", enabled: true }),
    ]);

    const metrics = await flags.featureFlagMetrics();
    expect(metrics.flipsSinceBoot).toBe(3);
    expect(metrics.flips24h).toBe(3);
    expect(metrics.flips24hByKey).toEqual({ community_home: 2, watch_party_waitlist: 1 });
    expect(metrics.values.watch_party_waitlist).toEqual({
      effective: false,
      source: "default",
      serverOverrides: 1,
    });
    expect(metrics.values.community_home!.source).toBe("global");
  });

  it("never consults the database before startFeatureFlags", async () => {
    await getPool().query(
      `INSERT INTO feature_flags (key, enabled) VALUES ('live_hls_voice_track', TRUE)`,
    );
    const spy = vi.spyOn(getPool(), "query");
    expect(isEnabled("live_hls_voice_track")).toBe(false);
    expect(spy).not.toHaveBeenCalled();
    await flags.startFeatureFlags();
    expect(isEnabled("live_hls_voice_track")).toBe(true);
  });

  it("with no bus, a row another process wrote is seen once the TTL has passed", async () => {
    process.env.FEATURE_FLAGS_TTL_MS = "100";
    await flags.startFeatureFlags();
    expect(isEnabled("live_hls_mic_archive")).toBe(false);

    // A raw row with no audit entry is NOT noticed by a TTL check: the check
    // is one `MAX(id)` over the audit trail, and only moves the full reload
    // when that number moved (or on the five-minute backstop).
    await getPool().query(
      `INSERT INTO feature_flags (key, enabled) VALUES ('live_hls_mic_archive', TRUE)`,
    );
    await new Promise((resolve) => setTimeout(resolve, 150));
    isEnabled("live_hls_mic_archive");
    await vi.waitFor(() =>
      expect(flags.featureFlagCacheStats().unchangedChecks).toBeGreaterThan(0),
    );
    expect(isEnabled("live_hls_mic_archive")).toBe(false);
    const loadsBefore = flags.featureFlagCacheStats().loads;

    // Written behind this process's back the way a sibling with no bus
    // writes: the row and its audit entry.
    await getPool().query(
      `INSERT INTO feature_flag_audit (key, previous, next, actor_kind)
       VALUES ('live_hls_mic_archive', NULL, TRUE, 'dashboard')`,
    );
    expect(isEnabled("live_hls_mic_archive")).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 150));
    // The first stale read answers from the snapshot and starts the reload.
    isEnabled("live_hls_mic_archive");
    await vi.waitFor(() => expect(isEnabled("live_hls_mic_archive")).toBe(true), {
      timeout: 2_000,
    });
    expect(flags.featureFlagCacheStats().loads).toBe(loadsBefore + 1);
  });

  it("serialises two first writes to one flag, so the audit's `previous` is true to what happened", async () => {
    await flags.startFeatureFlags();
    await Promise.all([
      ownRequest(() => flags.setGlobalFlag("live_hls_voice_track", true, { kind: "dashboard" })),
      ownRequest(() => flags.setGlobalFlag("live_hls_voice_track", false, { kind: "dashboard" })),
    ]);
    const { rows } = await getPool().query<{ previous: boolean | null; next: boolean | null }>(
      `SELECT previous, next FROM feature_flag_audit ORDER BY id`,
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]!.previous).toBeNull();
    expect(rows[1]!.previous).toBe(rows[0]!.next);
  });

  it("writes to different flags commit in audit-id order, so MAX(id) is a safe version", async () => {
    await flags.startFeatureFlags();
    const keys = [
      "live_hls_camera",
      "live_hls_voice_track",
      "community_home",
      "turn_prefer_static",
      "read_cache",
    ] as const;
    await Promise.all(
      keys.map((key) =>
        ownRequest(() => flags.setGlobalFlag(key, key !== "read_cache", { kind: "dashboard" })),
      ),
    );
    // Commit order is observable through the row's xmin; with the table-wide
    // lock it must match id order exactly.
    const { rows } = await getPool().query<{ id: string; xmin: string }>(
      `SELECT id::text, xmin::text FROM feature_flag_audit ORDER BY id`,
    );
    const byId = rows.map((row) => Number(row.xmin));
    expect(byId).toEqual([...byId].sort((a, b) => a - b));
  });

  it("a committed write still answers when this process cannot reload, and says so", async () => {
    await flags.startFeatureFlags();
    const pool = getPool();
    const realQuery = pool.query.bind(pool);
    // Everything the write's own transaction does goes through `connect()`,
    // so failing `pool.query` fails exactly the reload and the view after it.
    vi.spyOn(pool, "query").mockImplementation(((...args: Parameters<typeof realQuery>) => {
      void args;
      return Promise.reject(new Error("connection refused"));
    }) as never);
    const result = await flags.setGlobalFlag("community_home", true, { kind: "dashboard" });
    expect(result).toMatchObject({ key: "community_home", changed: true, applied: false });
    vi.restoreAllMocks();
    const stored = await realQuery(`SELECT enabled FROM feature_flags WHERE key = 'community_home'`);
    expect(stored.rows[0]).toEqual({ enabled: true });
  });

  it("database down: keeps the last known answer, and backs off instead of querying on every read", async () => {
    process.env.FEATURE_FLAGS_TTL_MS = "50";
    process.env.LIVE_HLS_CAMERA = "false";
    await flags.startFeatureFlags();
    await flags.setGlobalFlag("live_hls_camera", true, { kind: "dashboard" });
    expect(isEnabled("live_hls_camera")).toBe(true);

    const pool = getPool();
    const spy = vi.spyOn(pool, "query").mockImplementation((() =>
      Promise.reject(new Error("connection refused"))) as never);
    await new Promise((resolve) => setTimeout(resolve, 80));
    // Stale now: the read answers the last snapshot and the reload fails.
    expect(isEnabled("live_hls_camera")).toBe(true);
    await vi.waitFor(() => expect(flags.featureFlagCacheStats().loadFailures).toBe(1));
    expect(isEnabled("live_hls_camera")).toBe(true);
    // Inside the back-off, a burst of reads is not a burst of queries.
    const callsBefore = spy.mock.calls.length;
    for (let i = 0; i < 100; i += 1) {
      isEnabled("live_hls_camera");
    }
    expect(spy.mock.calls.length).toBe(callsBefore);
    expect(await flags.reloadFeatureFlags()).toBe(false);
    expect(isEnabled("live_hls_camera")).toBe(true);
  });

  it("database down before the first load: the environment answers", async () => {
    await getPool().query(
      `INSERT INTO feature_flags (key, enabled) VALUES ('live_hls_camera', FALSE)`,
    );
    vi.spyOn(getPool(), "query").mockImplementation((() =>
      Promise.reject(new Error("connection refused"))) as never);
    await flags.startFeatureFlags();
    expect(resolveFlag("live_hls_camera")).toEqual({ value: true, source: "default" });
    process.env.LIVE_HLS_CAMERA = "off";
    expect(resolveFlag("live_hls_camera")).toEqual({ value: false, source: "env" });
  });

  it("the converted readers follow the row", async () => {
    const { liveHlsCamera480Enabled, liveHlsConfig } = await import(
      "../voice/hls-egress.js"
    );
    const { regionCapRequired } = await import("../voice/regions.js");
    const { isCommunityHomeEnabled, isCommunityHomeVipEnabled } = await import(
      "../services/community-home.js"
    );
    await flags.startFeatureFlags();
    expect(liveHlsCamera480Enabled()).toBe(true);
    expect(liveHlsConfig().cameraHeight).toBe(480);
    await flags.setGlobalFlag("live_hls_camera_480", false, { kind: "dashboard" });
    expect(liveHlsCamera480Enabled()).toBe(false);
    expect(liveHlsConfig().cameraHeight).toBe(360);

    expect(regionCapRequired()).toBe(false);
    await flags.setGlobalFlag("livekit_region_require_cap", true, { kind: "dashboard" });
    expect(regionCapRequired()).toBe(true);

    // VIP still needs the main switch, exactly as with the variables.
    await flags.setGlobalFlag("community_home_vip", true, { kind: "dashboard" });
    expect(isCommunityHomeVipEnabled(null)).toBe(false);
    await flags.setGlobalFlag("community_home", true, { kind: "dashboard" });
    expect(isCommunityHomeEnabled()).toBe(true);
    expect(isCommunityHomeVipEnabled(null)).toBe(true);

    // And per server (the creator-hub pilot): an override beats the global row
    // both ways, and the other server keeps the global answer.
    await flags.setGlobalFlag("community_home_vip", false, { kind: "dashboard" });
    await flags.setServerFlagOverride("community_home_vip", serverId, true, {
      kind: "dashboard",
    });
    expect(isCommunityHomeVipEnabled(serverId)).toBe(true);
    expect(isCommunityHomeVipEnabled(otherServerId)).toBe(false);
    expect(isCommunityHomeVipEnabled(null)).toBe(false);
    await flags.setGlobalFlag("community_home_vip", true, { kind: "dashboard" });
    await flags.setServerFlagOverride("community_home_vip", otherServerId, false, {
      kind: "dashboard",
    });
    expect(isCommunityHomeVipEnabled(otherServerId)).toBe(false);
    expect(isCommunityHomeVipEnabled(serverId)).toBe(true);
  });

  it("Mac desktop system audio is ON by default, and is switched off from the dashboard", async () => {
    const { shareConfigForServer } = await import("./share-config.js");
    await flags.startFeatureFlags();
    expect(shareConfigForServer(null).macDesktopSystemAudio).toBe(true);
    // Independent of the Linux switch, which ships dark.
    expect(shareConfigForServer(null).linuxDesktopSystemAudio).toBe(false);

    // The operator's row is the kill switch, with no deploy and no variable.
    await flags.setGlobalFlag("mac_desktop_system_audio", false, { kind: "dashboard" });
    expect(shareConfigForServer(null).macDesktopSystemAudio).toBe(false);
    expect(shareConfigForServer(serverId).macDesktopSystemAudio).toBe(false);

    // A row beats a variable that says the opposite.
    process.env.MAC_DESKTOP_SYSTEM_AUDIO = "true";
    expect(shareConfigForServer(null).macDesktopSystemAudio).toBe(false);
    await flags.setGlobalFlag("mac_desktop_system_audio", true, { kind: "dashboard" });
    process.env.MAC_DESKTOP_SYSTEM_AUDIO = "false";
    expect(shareConfigForServer(null).macDesktopSystemAudio).toBe(true);

    const entry = (await flags.listFeatureFlags()).flags.find(
      (flag) => flag.key === "mac_desktop_system_audio",
    )!;
    expect(entry).toMatchObject({
      env: "MAC_DESKTOP_SYSTEM_AUDIO",
      perServer: false,
      codeDefault: true,
      clientVia: "GET /api/share/config (macDesktopSystemAudio)",
    });

    await expect(
      flags.setServerFlagOverride("mac_desktop_system_audio", serverId, true, {
        kind: "dashboard",
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("Linux desktop system audio is switched from the dashboard and served by the share config", async () => {
    const { shareConfigForServer } = await import("./share-config.js");
    await flags.startFeatureFlags();
    expect(shareConfigForServer(null).linuxDesktopSystemAudio).toBe(false);

    // The operator's row, with no deploy and no variable.
    await flags.setGlobalFlag("linux_desktop_system_audio", true, { kind: "dashboard" });
    expect(shareConfigForServer(null).linuxDesktopSystemAudio).toBe(true);
    expect(shareConfigForServer(serverId).linuxDesktopSystemAudio).toBe(true);

    // A row beats a variable that says the opposite.
    process.env.LINUX_DESKTOP_SYSTEM_AUDIO = "false";
    expect(shareConfigForServer(null).linuxDesktopSystemAudio).toBe(true);
    await flags.setGlobalFlag("linux_desktop_system_audio", false, { kind: "dashboard" });
    process.env.LINUX_DESKTOP_SYSTEM_AUDIO = "true";
    expect(shareConfigForServer(null).linuxDesktopSystemAudio).toBe(false);

    // It is on the dashboard's list, with its variable and the field it is served as.
    const entry = (await flags.listFeatureFlags()).flags.find(
      (flag) => flag.key === "linux_desktop_system_audio",
    )!;
    expect(entry).toMatchObject({
      env: "LINUX_DESKTOP_SYSTEM_AUDIO",
      perServer: false,
      clientVia: "GET /api/share/config (linuxDesktopSystemAudio)",
    });

    // Global only: the client never asks with a server, so an override would
    // be accepted and never read. It is refused instead.
    await expect(
      flags.setServerFlagOverride("linux_desktop_system_audio", serverId, true, {
        kind: "dashboard",
      }),
    ).rejects.toMatchObject({ status: 400 });
  });
});
