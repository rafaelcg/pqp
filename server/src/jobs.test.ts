import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Every service is mocked: this file is about *scheduling*, not about what a
// sweep does. Each mock resolves immediately so the tick handlers settle.
vi.mock("./services/attachments.js", () => ({
  isAttachmentsConfigured: vi.fn(() => true),
  sweepOrphanedAttachments: vi.fn(async () => 0),
  sweepQuarantinedAttachments: vi.fn(async () => 0),
}));
vi.mock("./services/community-home.js", () => ({
  sweepOrphanedCommunityHomeMedia: vi.fn(async () => 0),
}));
vi.mock("./services/community-home-translation.js", () => ({
  sweepCommunityHomeTranslations: vi.fn(async () => ({ attempted: 0 })),
}));
vi.mock("./services/community-home-captions.js", () => ({
  sweepCommunityHomeCaptions: vi.fn(async () => ({ enqueued: 0, translated: 0 })),
}));
vi.mock("./services/account.js", () => ({
  sweepPendingAccountDeletions: vi.fn(async () => 0),
}));
vi.mock("./services/audit.js", () => ({ pruneAuditLog: vi.fn(async () => 0) }));
vi.mock("./services/reports.js", () => ({
  pruneResolvedReports: vi.fn(async () => 0),
}));
vi.mock("./services/sanctions.js", () => ({
  pruneExpiredTimeouts: vi.fn(async () => 0),
}));
vi.mock("./services/idempotency-keys.js", () => ({
  pruneExpiredServerIdempotencyKeys: vi.fn(async () => 0),
}));
vi.mock("./services/retention.js", () => ({
  sweepMessageRetention: vi.fn(async () => 0),
  sweepAppSessionRetention: vi.fn(async () => 0),
}));
vi.mock("./services/slow-mode.js", () => ({
  sweepSlowModeClocks: vi.fn(async () => 0),
}));
vi.mock("./services/client-platforms.js", () => ({
  sweepClientPlatforms: vi.fn(async () => 0),
}));
vi.mock("./services/forums.js", () => ({
  sweepForumPostShells: vi.fn(async () => 0),
}));
vi.mock("./services/jam.js", () => ({
  sweepJamMedia: vi.fn(async () => 0),
  sweepEmptyJamSongs: vi.fn(async () => 0),
}));

vi.mock("./services/jam-video-transcode.js", () => ({
  enqueueMissingJamVideoTranscodes: vi.fn(async () => 0),
}));

vi.mock("./services/jam-audio-copy.js", () => ({
  enqueueMissingJamAudioCopies: vi.fn(async () => 0),
}));

vi.mock("./services/jam-funnel.js", () => ({
  pruneJamFunnelEvents: vi.fn(async () => 0),
}));

vi.mock("./services/jam-public.js", () => ({
  sweepJamPublic: vi.fn(async () => ({ orphans: 0, playMarks: 0 })),
}));

vi.mock("./services/jam-public-scan.js", () => ({
  processJamPublicScans: vi.fn(async () => undefined),
  sweepJamPublicQuarantine: vi.fn(async () => 0),
}));

vi.mock("./services/soundboard.js", () => ({
  sweepSoundboardUploads: vi.fn(async () => undefined),
}));
vi.mock("./services/connections.js", () => ({
  sweepExpiredConnectionStates: vi.fn(async () => 0),
}));
vi.mock("./lib/cluster-rate-limit.js", () => ({
  sweepRateLimitBuckets: vi.fn(async () => 0),
}));
vi.mock("./services/outgoing-webhooks.js", () => ({
  deliverDueOutgoingWebhooks: vi.fn(async () => 0),
  pruneDeliveredOutgoingWebhooks: vi.fn(async () => 0),
}));
// The adaptive poller has its own scheduling tests
// (outgoing-webhook-poller.test.ts); this file only needs to know that
// `startColdJobs` starts one and `stop()` stops it.
vi.mock("./services/outgoing-webhook-poller.js", () => ({
  startOutgoingWebhookPoller: vi.fn(() => ({ stop: vi.fn() })),
}));
// Same reasoning: `speech-worker.test.ts` pins what a tick does.
vi.mock("./services/speech-worker.js", () => ({
  startSpeechJobPoller: vi.fn(() => ({ stop: vi.fn(), wake: vi.fn() })),
}));
vi.mock("./services/channel-sessions.js", () => ({
  sendDueChannelSessionReminders: vi.fn(async () => undefined),
}));
vi.mock("./services/voice-occupancy.js", () => ({
  OCCUPANCY_SAMPLE_INTERVAL_MS: 60_000,
  recordVoiceOccupancySample: vi.fn(async () => ({
    source: "local" as const,
    written: true,
  })),
  rollUpAndPruneVoiceOccupancy: vi.fn(async () => ({
    daysRolledUp: 0,
    minutesPruned: 0,
  })),
}));
vi.mock("./services/user-stats.js", () => ({
  USER_STATS_SAMPLE_INTERVAL_MS: 60_000,
  USER_STATS_WATCH_PARTY_COPY_INTERVAL_MS: 15 * 60_000,
  userStats: {
    sample: vi.fn(async () => ({ source: "local" as const, written: 0 })),
    copyWatchParties: vi.fn(async () => 0),
  },
}));
vi.mock("./services/watch-parties.js", () => ({
  sweepWatchPartyHosts: vi.fn(async () => ({ ended: [] })),
}));
vi.mock("./ws/watch-party-events.js", () => ({
  broadcastWatchParty: vi.fn(async () => undefined),
}));
// Stories: `story-media.test.ts` pins what the sweep and the video job do.
vi.mock("./services/story-media.js", () => ({
  STORY_SWEEP_INTERVAL_MS: 60_000,
  STORY_VIDEO_INTERVAL_MS: 5_000,
  sweepStories: vi.fn(async () => ({
    expired: 0,
    orphaned: 0,
    mediaDeleted: 0,
    mediaFailed: 0,
    rowsDeleted: 0,
  })),
  processStoryVideos: vi.fn(async () => ({ storyId: null, outcome: "idle" as const })),
}));
// Seguir: `bau-follow.test.ts` pins what the delivery tick does.
vi.mock("./services/bau-follow-delivery.js", () => ({
  runBauFollowTick: vi.fn(async () => ({
    retracted: 0,
    updated: 0,
    enqueued: 0,
    delivered: 0,
    failed: 0,
    paused: 0,
  })),
}));
vi.mock("./services/stories.js", () => ({
  storyAudienceTargets: vi.fn(async () => ({ serverIds: [], friends: false })),
}));
vi.mock("./ws/stories.js", () => ({
  notifyStoriesUpdate: vi.fn(),
  notifyStoryAudiences: vi.fn(),
}));
// The mixed channel list's migration job: `channel-layout.test.ts` pins what
// it does on a real Postgres; here only that it runs once a minute.
vi.mock("./services/channel-layout.js", () => ({
  CHANNEL_LAYOUT_JOB_INTERVAL_MS: 60_000,
  runChannelLayoutMigrations: vi.fn(async () => []),
  listSidebarChannelIds: vi.fn(async () => []),
}));
vi.mock("./ws/chat.js", () => ({ notifyChannelsUpdate: vi.fn(async () => {}) }));
// `server-emoji.test.ts` pins what the emoji quarantine sweep does.
vi.mock("./services/server-emoji-scan.js", () => ({
  sweepQuarantinedServerEmoji: vi.fn(async () => 0),
}));
// `bot-foundations.test.ts` pins what the bot tables hold; here only the
// cadence of the per-person prune.
vi.mock("./services/bot-reminders.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./services/bot-reminders.js")>()),
  deliverDueReminders: vi.fn(async () => 0),
}));
vi.mock("./apps/locadora-saves.js", () => ({
  sweepLocadoraSaves: vi.fn(async () => ({ saves: 0, uploads: 0 })),
}));
// This file advances a simulated day on fake timers, so any job it forgot to
// mock reaches the real pool once per tick (thousands of times: see below), and
// a failing tick is swallowed by `every()` so nothing here would notice. The
// pool is the tripwire: the "fires each job" test asserts it was never asked.
vi.mock("./db.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./db.js")>()),
  getPool: vi.fn(() => {
    throw new Error("jobs.test.ts must not touch Postgres: mock the job");
  }),
}));

// The live-session sweep runs every 15 s, so the "fires each job" test below,
// which advances a simulated day, drives it 5,760 times. Unmocked it went to
// the real pool every time (4,900 connections opened against Postgres in four
// seconds, measured), which starved whichever DB-backed file shared the
// Postgres at that moment. Keep the real interval, mock the work.
vi.mock("./apps/sweeps.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./apps/sweeps.js")>()),
  runAppSweepJob: vi.fn(async () => null),
}));
// Same shape, once a minute: 1,440 real connections over the simulated day.
vi.mock("./voice/hls-cleanup.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./voice/hls-cleanup.js")>()),
  sweepHlsSessions: vi.fn(async () => 0),
}));
vi.mock("./services/bau-payments/sweep.js", () => ({
  sweepBauPayments: vi.fn(async () => ({})),
}));
vi.mock("./services/bot-stats.js", () => ({
  pruneBotPeopleDaily: vi.fn(async () => 0),
}));

import {
  sweepOrphanedAttachments,
  sweepQuarantinedAttachments,
} from "./services/attachments.js";
import { sweepOrphanedCommunityHomeMedia } from "./services/community-home.js";
import { sweepCommunityHomeTranslations } from "./services/community-home-translation.js";
import { sweepCommunityHomeCaptions } from "./services/community-home-captions.js";
import { sweepPendingAccountDeletions } from "./services/account.js";
import { pruneAuditLog } from "./services/audit.js";
import { pruneExpiredServerIdempotencyKeys } from "./services/idempotency-keys.js";
import { sweepMessageRetention } from "./services/retention.js";
import { sweepSlowModeClocks } from "./services/slow-mode.js";
import { sweepClientPlatforms } from "./services/client-platforms.js";
import { sweepForumPostShells } from "./services/forums.js";
import { sweepSoundboardUploads } from "./services/soundboard.js";
import { sweepEmptyJamSongs, sweepJamMedia } from "./services/jam.js";
import { enqueueMissingJamAudioCopies } from "./services/jam-audio-copy.js";
import { enqueueMissingJamVideoTranscodes } from "./services/jam-video-transcode.js";
import { deliverDueOutgoingWebhooks } from "./services/outgoing-webhooks.js";
import { startOutgoingWebhookPoller } from "./services/outgoing-webhook-poller.js";
import { startSpeechJobPoller } from "./services/speech-worker.js";
import { sendDueChannelSessionReminders } from "./services/channel-sessions.js";
import { sweepWatchPartyHosts } from "./services/watch-parties.js";
import { sweepRateLimitBuckets } from "./lib/cluster-rate-limit.js";
import { processStoryVideos, sweepStories } from "./services/story-media.js";
import { runBauFollowTick } from "./services/bau-follow-delivery.js";
import { sweepBauPayments } from "./services/bau-payments/sweep.js";
import { runChannelLayoutMigrations } from "./services/channel-layout.js";
import { pruneBotPeopleDaily } from "./services/bot-stats.js";
import { sweepLocadoraSaves } from "./apps/locadora-saves.js";
import { APP_SWEEP_INTERVAL_MS, runAppSweepJob } from "./apps/sweeps.js";
import { sweepHlsSessions } from "./voice/hls-cleanup.js";
import { getPool } from "./db.js";
import { deliverDueReminders } from "./services/bot-reminders.js";
import { sweepQuarantinedServerEmoji } from "./services/server-emoji-scan.js";
import { sweepJamPublic } from "./services/jam-public.js";
import { pruneJamFunnelEvents } from "./services/jam-funnel.js";
import { processJamPublicScans, sweepJamPublicQuarantine } from "./services/jam-public-scan.js";
import {
  OCCUPANCY_SAMPLE_INTERVAL_MS,
  recordVoiceOccupancySample,
} from "./services/voice-occupancy.js";
import {
  USER_STATS_WATCH_PARTY_COPY_INTERVAL_MS,
  userStats,
} from "./services/user-stats.js";
import {
  ATTACHMENT_SWEEP_INTERVAL_MS,
  CHANNEL_SESSION_REMINDER_INTERVAL_MS,
  DAILY_MS,
  FORUM_SHELL_SWEEP_INTERVAL_MS,
  HLS_SESSION_SWEEP_INTERVAL_MS,
  BAU_PAYMENTS_SWEEP_INTERVAL_MS,
  JAM_PUBLIC_SCAN_INTERVAL_MS,
  PENDING_DELETION_SWEEP_INTERVAL_MS,
  startColdJobs,
  type ColdJobs,
} from "./jobs.js";
import { processRole, runsColdJobs } from "./lib/process-role.js";

/**
 * The guard under test is "each job runs in exactly one place". That is two
 * halves: `runsColdJobs(role)` decides whether this process schedules them at
 * all, and `startColdJobs` is what it schedules. The wiring in index.ts and
 * worker.ts is one `if` each.
 */
describe("cold jobs", () => {
  let jobs: ColdJobs | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });

  afterEach(() => {
    jobs?.stop();
    jobs = null;
    vi.useRealTimers();
  });

  it("runs the boot sweeps once, immediately", async () => {
    jobs = startColdJobs();
    await vi.advanceTimersByTimeAsync(0);
    expect(sweepQuarantinedAttachments).toHaveBeenCalledTimes(1);
    expect(sweepOrphanedAttachments).toHaveBeenCalledTimes(1);
    expect(sweepOrphanedCommunityHomeMedia).toHaveBeenCalledTimes(1);
    // Nothing else fires at t=0.
    expect(deliverDueOutgoingWebhooks).not.toHaveBeenCalled();
    expect(pruneAuditLog).not.toHaveBeenCalled();
  });

  /**
   * The webhook delivery loop's own adaptive scheduling (backoff, NOTIFY
   * wake) is pinned in `outgoing-webhook-poller.test.ts`; this only needs to
   * know `startColdJobs` starts exactly one, wired to the real delivery
   * function, and that `stop()` tears it down.
   */
  it("starts the outgoing webhook poller wired to the real delivery function", () => {
    jobs = startColdJobs();
    expect(startOutgoingWebhookPoller).toHaveBeenCalledTimes(1);
    expect(startOutgoingWebhookPoller).toHaveBeenCalledWith(
      deliverDueOutgoingWebhooks,
    );

    const { stop } = vi.mocked(startOutgoingWebhookPoller).mock.results[0]!
      .value as { stop: () => void };
    jobs.stop();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("starts exactly one speech job poller, and stop() stops it", () => {
    jobs = startColdJobs();
    expect(startSpeechJobPoller).toHaveBeenCalledTimes(1);
    const { stop } = vi.mocked(startSpeechJobPoller).mock.results[0]!
      .value as { stop: () => void };
    jobs.stop();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("fires each job on its own cadence", async () => {
    jobs = startColdJobs();
    // 15 before the watch party host sweep, which runs on the same minute
    // tick as the session reminders; 16 before the cluster rate-limit bucket
    // sweep; 17 before the server-create idempotency key prune; 19 with the
    // Baú translation sweep (a minute, asserted below); 20 with the speech
    // job poller (its own test above: adaptive, not a fixed cadence); 21 with
    // the Baú video subtitles sweep (a minute, asserted below); 22 with the
    // forum shell sweep (five minutes, asserted below); 24 with the stories
    // sweep (a minute) and the stories video job (5 s), both asserted below;
    // 25 with the channel layout migration job (a minute, asserted below);
    // 26 with the soundboard upload sweep (a minute, asserted below);
    // 27 with the custom emoji quarantine sweep (hourly, asserted below); 29
    // with the Retrospectiva's seat sampler (a minute) and watched-party copy
    // (15 minutes), both asserted below; 30 with the Seguir delivery tick (10 s,
    // asserted below); 31 with the server bot run poller (adaptive, like the
    // speech poller); 32 with the bot people prune (six hours, asserted
    // below); 33 with the bot reminders (30 s, below); 34 with the client-platform
    // retention sweep (daily, asserted below); 36 with the apps platform's
    // ended-session retention (daily) and live-session sweep (15 s); 37 with
    // Locadora's account saves sweep (daily, below); 38 with the Baú+
    // payments sweep (a minute, asserted below); 39 with the jam media sweep
    // (a minute, asserted below); 40 with the jam video backfill (a minute,
    // asserted below); 41 with the jam audio copy backfill (a minute, asserted
    // below); 43 with the public jams' scans (10 s) and their quarantine sweep
    // (hourly), both asserted below; 44 with the Jam funnel's 90-day prune
    // (daily, asserted below).
    // Bump this when a job is added, and assert the new job's cadence below
    // rather than only moving the number: a count on its own passes for a
    // job that is registered and never fires.
    expect(jobs.count).toBe(44);

    // The Baú translation sweep: one a minute, none at boot (nothing to
    // catch up on a process that has only just started reading the flag).
    expect(sweepCommunityHomeTranslations).not.toHaveBeenCalled();
    expect(sweepCommunityHomeCaptions).not.toHaveBeenCalled();

    // One occupancy row a minute, and not one at boot: an extra sample at t=0
    // would land in the same minute bucket as the first tick anyway, so the
    // boot sweeps deliberately do not include it.
    expect(recordVoiceOccupancySample).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(OCCUPANCY_SAMPLE_INTERVAL_MS);
    expect(recordVoiceOccupancySample).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(OCCUPANCY_SAMPLE_INTERVAL_MS * 3);
    expect(recordVoiceOccupancySample).toHaveBeenCalledTimes(4);
    // The forum shell sweep has no boot pass, and four minutes is not one
    // of its ticks yet.
    expect(sweepForumPostShells).not.toHaveBeenCalled();
    // Four minutes have passed: four ticks of the translation sweep.
    expect(sweepCommunityHomeTranslations).toHaveBeenCalledTimes(4);
    // And four of the video subtitles sweep, on the same minute.
    expect(sweepCommunityHomeCaptions).toHaveBeenCalledTimes(4);
    // The Retrospectiva's seat sampler: a minute, none at boot, like occupancy.
    expect(userStats.sample).toHaveBeenCalledTimes(4);
    // The watched-party copy runs every 15 minutes, so not yet at four.
    expect(userStats.copyWatchParties).not.toHaveBeenCalled();
    // The stories expiry sweep: a minute, so four. It has no boot run: a
    // minute is the whole grace the 24 h promise allows anyway.
    expect(sweepStories).toHaveBeenCalledTimes(4);
    // The channel layout migration job: a minute, no boot run (the flag is a
    // dashboard flip, and a minute is what the dashboard note promises).
    expect(runChannelLayoutMigrations).toHaveBeenCalledTimes(4);
    // The stories video job: every 5 s, idle here, so once per tick.
    expect(processStoryVideos).toHaveBeenCalledTimes(48);
    // The Seguir delivery tick: every 10 s, none at boot (the publish routes
    // kick it, and the first tick is ten seconds away).
    expect(runBauFollowTick).toHaveBeenCalledTimes(24);
    // The soundboard upload sweep: a minute, so four, and none at boot.
    expect(sweepSoundboardUploads).toHaveBeenCalledTimes(4);
    // The jam media sweep: a minute, so four, and none at boot.
    expect(sweepJamMedia).toHaveBeenCalledTimes(4);
    // Songs left with no track for a day ride the same job.
    expect(sweepEmptyJamSongs).toHaveBeenCalledTimes(4);
    // The MP4 copy backfill for camera videos recorded before it existed:
    // its own job, so a failing media sweep cannot stop it.
    expect(enqueueMissingJamVideoTranscodes).toHaveBeenCalledTimes(4);
    // The Opus listening copy's backfill: a minute, like the video's (it does
    // nothing while the flag jam_audio_copy is off, which is not this test's business).
    expect(enqueueMissingJamAudioCopies).toHaveBeenCalledTimes(4);
    // Public jams: the orphan and play-mark sweep rides the jam media job.
    expect(sweepJamPublic).toHaveBeenCalledTimes(4);
    // Their scans: every 10 s, no boot run, so twenty-four in four minutes.
    expect(JAM_PUBLIC_SCAN_INTERVAL_MS).toBe(10_000);
    expect(processJamPublicScans).toHaveBeenCalledTimes(24);
    // The bot reminders: every 30 s, no boot run, so eight in four minutes.
    expect(deliverDueReminders).toHaveBeenCalledTimes(8);
    // The apps live-session sweep: every 15 s, no boot run, so sixteen.
    expect(APP_SWEEP_INTERVAL_MS).toBe(15_000);
    expect(runAppSweepJob).toHaveBeenCalledTimes(16);
    // The HLS session sweep: a minute, so four, and none at boot.
    expect(HLS_SESSION_SWEEP_INTERVAL_MS).toBe(60_000);
    expect(sweepHlsSessions).toHaveBeenCalledTimes(4);
    // The Baú+ payments sweep: a minute, so four, and none at boot.
    expect(BAU_PAYMENTS_SWEEP_INTERVAL_MS).toBe(60_000);
    expect(sweepBauPayments).toHaveBeenCalledTimes(4);

    await vi.advanceTimersByTimeAsync(PENDING_DELETION_SWEEP_INTERVAL_MS);
    expect(sweepPendingAccountDeletions).toHaveBeenCalledTimes(1);
    // Nine minutes in: one five-minute tick of the forum shell sweep.
    expect(FORUM_SHELL_SWEEP_INTERVAL_MS).toBe(5 * 60_000);
    expect(sweepForumPostShells).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(ATTACHMENT_SWEEP_INTERVAL_MS);
    // Boot sweep plus the first hourly tick.
    expect(sweepOrphanedAttachments).toHaveBeenCalledTimes(2);
    // The emoji quarantine sweep: hourly, no boot run.
    expect(sweepQuarantinedServerEmoji).toHaveBeenCalledTimes(1);
    // The public jams' quarantine sweep: hourly too, no boot run.
    expect(sweepJamPublicQuarantine).toHaveBeenCalledTimes(1);
    expect(pruneAuditLog).not.toHaveBeenCalled();
    expect(sweepLocadoraSaves).not.toHaveBeenCalled();
    // The bot people prune: every six hours, no boot run.
    expect(pruneBotPeopleDaily).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(DAILY_MS);
    expect(pruneBotPeopleDaily).toHaveBeenCalledTimes(4);
    expect(pruneAuditLog).toHaveBeenCalledTimes(1);
    expect(sweepLocadoraSaves).toHaveBeenCalledTimes(1);
    expect(sweepMessageRetention).toHaveBeenCalledTimes(1);
    expect(sweepSlowModeClocks).toHaveBeenCalledTimes(1);
    expect(sweepClientPlatforms).toHaveBeenCalledTimes(1);
    // The Jam funnel's 90-day prune: daily, no boot run.
    expect(pruneJamFunnelEvents).toHaveBeenCalledTimes(1);
    expect(pruneExpiredServerIdempotencyKeys).toHaveBeenCalledTimes(1);
    // Refilled cluster rate-limit buckets: rows, not disk pages, and nothing
    // depends on the tick landing — a refilled row is spent exactly like an
    // absent one.
    expect(sweepRateLimitBuckets).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(CHANNEL_SESSION_REMINDER_INTERVAL_MS);
    expect(sendDueChannelSessionReminders).toHaveBeenCalled();
    // A live watch party whose host never came back is ended by this tick,
    // not by anything on the media path. Same cadence as the reminders on
    // purpose: losing a host is a scheduling fact, not a stream one.
    expect(sweepWatchPartyHosts).toHaveBeenCalled();
    // A day and more has passed: the copy has ticked every 15 minutes, which
    // is well inside the viewer table's 24h prune.
    expect(
      vi.mocked(userStats.copyWatchParties).mock.calls.length,
    ).toBeGreaterThanOrEqual(DAILY_MS / USER_STATS_WATCH_PARTY_COPY_INTERVAL_MS);
    // Every job above was a mock. A job that is not goes to the real pool on
    // every tick of the day this test just simulated, and that storm of
    // connections is what once broke whichever DB-backed file shared the
    // Postgres with this one (community-settings.test.ts, shard 3).
    expect(getPool).not.toHaveBeenCalled();
  });

  it("a failing sweep is logged and the timer survives", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(sweepPendingAccountDeletions)
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValue(0);
    jobs = startColdJobs();
    await vi.advanceTimersByTimeAsync(PENDING_DELETION_SWEEP_INTERVAL_MS * 2);
    expect(sweepPendingAccountDeletions).toHaveBeenCalledTimes(2);
    expect(error).toHaveBeenCalledWith("[account] failed:", expect.any(Error));
    error.mockRestore();
  });

  it("stop() clears every timer and is idempotent", async () => {
    jobs = startColdJobs();
    jobs.stop();
    jobs.stop();
    expect(jobs.count).toBe(0);
    vi.clearAllMocks();
    await vi.advanceTimersByTimeAsync(DAILY_MS * 2);
    expect(deliverDueOutgoingWebhooks).not.toHaveBeenCalled();
    expect(pruneAuditLog).not.toHaveBeenCalled();
  });

  it("the role decides who schedules: unset means the API, split means the worker", () => {
    // Self-host / local dev: the API keeps running them, as today.
    expect(runsColdJobs(processRole({}))).toBe(true);
    // Split deploy: exactly one of the two says yes.
    const api = runsColdJobs(processRole({ WORKER_MODE: "api" }));
    const worker = runsColdJobs(processRole({ WORKER_MODE: "1" }));
    expect(api).toBe(false);
    expect(worker).toBe(true);
    expect(Number(api) + Number(worker)).toBe(1);
  });
});
