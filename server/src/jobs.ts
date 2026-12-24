/**
 * The cold paths: every periodic job that needs nothing from this process
 * except a database pool (and, for two of them, object storage or Clerk).
 *
 * They used to live in `index.ts` next to the WebSocket heartbeat. They are
 * here so the same code can run either inside the API (`WORKER_MODE` unset,
 * today's behaviour) or alone in `worker.ts` on a second machine, so that a
 * bucket listing or a retention DELETE never competes with voice signalling
 * for the one CPU the API has. `lib/process-role.ts` decides which; nothing
 * in this file reads the env for that.
 *
 * What is deliberately NOT here, and why (docs/plans/COLD_PATHS.md has the
 * full inventory):
 *   * the WS heartbeat, rate-limit / auth-cache / audience sweeps: they walk
 *     in-process Maps that only exist where the sockets are;
 *   * the LiveKit eviction re-sweeps (voice/admin.ts): keyed timers created
 *     by a request, in-process until a claims table exists;
 *   * the Community Home schedule publish: it must nudge connected members
 *     over the WS after flipping rows, so it stays with the sockets. Its media
 *     orphan sweep has no such dependency and is here;
 *   * the status sampler: its `api` probe is "this process answered", which
 *     is only true when the process it samples from is the API.
 *
 * Every job here is idempotent and claims its rows in SQL (grace windows,
 * `SKIP LOCKED`, `expires_at` filters), so a window in which both the API and
 * the worker run them does duplicate work, not wrong work.
 */
import {
  isAttachmentsConfigured,
  sweepOrphanedAttachments,
  sweepPinnedUploads,
  sweepQuarantinedAttachments,
} from "./services/attachments.js";
import { sweepOrphanedCommunityHomeMedia } from "./services/community-home.js";
import { sweepQuarantinedCommunityHomeMedia } from "./services/community-home-scan.js";
import { sweepQuarantinedServerEmoji } from "./services/server-emoji-scan.js";
import { runBauFollowTick } from "./services/bau-follow-delivery.js";
import { sweepBauPayments } from "./services/bau-payments/sweep.js";
import { sweepCommunityHomeTranslations } from "./services/community-home-translation.js";
import { sweepCommunityHomeCaptions } from "./services/community-home-captions.js";
import { sweepPendingAccountDeletions } from "./services/account.js";
import { pruneAuditLog } from "./services/audit.js";
import { pruneResolvedReports } from "./services/reports.js";
import { pruneExpiredServerIdempotencyKeys } from "./services/idempotency-keys.js";
import { pruneExpiredTimeouts } from "./services/sanctions.js";
import { sweepAppSessionRetention, sweepMessageRetention } from "./services/retention.js";
import { sweepLocadoraSaves } from "./apps/locadora-saves.js";
import { APP_SWEEP_INTERVAL_MS, runAppSweepJob } from "./apps/sweeps.js";
import { sweepSlowModeClocks } from "./services/slow-mode.js";
import { sweepClientPlatforms } from "./services/client-platforms.js";
import { sweepForumPostShells } from "./services/forums.js";
import { sweepSoundboardUploads } from "./services/soundboard.js";
import { sweepEmptyJamSongs, sweepJamMedia } from "./services/jam.js";
import { enqueueMissingJamAudioCopies } from "./services/jam-audio-copy.js";
import { enqueueMissingJamVideoTranscodes } from "./services/jam-video-transcode.js";
import { sweepJamPublic } from "./services/jam-public.js";
import { pruneJamFunnelEvents } from "./services/jam-funnel.js";
import { processJamPublicScans, sweepJamPublicQuarantine } from "./services/jam-public-scan.js";
import { sweepRateLimitBuckets } from "./lib/cluster-rate-limit.js";
import { outsidePoolHold } from "./lib/pool-hold.js";
import { sweepExpiredConnectionStates } from "./services/connections.js";
import {
  deliverDueOutgoingWebhooks,
  pruneDeliveredOutgoingWebhooks,
} from "./services/outgoing-webhooks.js";
import { startOutgoingWebhookPoller } from "./services/outgoing-webhook-poller.js";
import { startSpeechJobPoller } from "./services/speech-worker.js";
import { startBotRunPoller } from "./services/bot-runner.js";
import { pruneBotPeopleDaily } from "./services/bot-stats.js";
import { BOT_REMINDERS_INTERVAL_MS, deliverDueReminders } from "./services/bot-reminders.js";
import {
  OCCUPANCY_SAMPLE_INTERVAL_MS,
  recordVoiceOccupancySample,
  rollUpAndPruneVoiceOccupancy,
} from "./services/voice-occupancy.js";
import {
  USER_STATS_SAMPLE_INTERVAL_MS,
  USER_STATS_WATCH_PARTY_COPY_INTERVAL_MS,
  userStats,
} from "./services/user-stats.js";
import { sendDueChannelSessionReminders } from "./services/channel-sessions.js";
import {
  sweepStaleWatchPartyDrafts,
  sweepWatchPartiesWithoutShare,
  sweepWatchPartyHosts,
  watchPartyNoShareMinutes,
} from "./services/watch-parties.js";
import { broadcastWatchParty } from "./ws/watch-party-events.js";
import { userHasAuthenticatedSocket } from "./ws/sockets.js";
import { hasClusterSocket } from "./ws/status.js";
import { sweepHlsSessions } from "./voice/hls-cleanup.js";
import { storyAudienceTargets } from "./services/stories.js";
import {
  STORY_SWEEP_INTERVAL_MS,
  STORY_VIDEO_INTERVAL_MS,
  processStoryVideos,
  sweepStories,
} from "./services/story-media.js";
import { notifyStoriesUpdate, notifyStoryAudiences } from "./ws/stories.js";
import {
  CHANNEL_LAYOUT_JOB_INTERVAL_MS,
  listSidebarChannelIds,
  runChannelLayoutMigrations,
} from "./services/channel-layout.js";
import { countChannelLayout } from "./services/channel-layout-metrics.js";
import { notifyChannelsUpdate } from "./ws/chat.js";

let channelLayoutRunning = false;

/**
 * The data follows the `mixed_channel_list` flag: every minute, up to 200
 * servers the flag is on for and that were never migrated get their loose
 * channels moved into "Canais" (services/channel-layout.ts). No deploy, no
 * restart: an override on the dashboard is picked up on the next tick. One run
 * at a time per process; across processes the advisory lock and the primary
 * key make a duplicate a no-op. Open sidebars refetch through
 * `channels-update`, over the bus where this runs without sockets.
 */
async function migrateChannelLayoutsJob(): Promise<void> {
  if (channelLayoutRunning) {
    return;
  }
  channelLayoutRunning = true;
  try {
    const changed = await runChannelLayoutMigrations();
    // One server's nudge never stops the next one's. A nudge that is lost
    // anyway is caught up by the clients themselves: they re-read the layout
    // version on focus and refetch the list when it moved.
    for (const serverId of changed) {
      try {
        const channelIds = await listSidebarChannelIds(serverId);
        await notifyChannelsUpdate(serverId, { channelIds, carriesChildren: true });
      } catch (error) {
        console.error(`[channel-layout] nudge failed for server ${serverId}:`, error);
      }
    }
  } catch (error) {
    countChannelLayout("jobFailures");
    console.error("[channel-layout] migration job failed:", error);
  } finally {
    channelLayoutRunning = false;
  }
}

/**
 * Hourly, because the grace period is an hour: running more often only finds
 * rows it is not yet allowed to touch.
 */
export const ATTACHMENT_SWEEP_INTERVAL_MS = 60 * 60_000;

/**
 * Every minute: sessions are scheduled in minutes, not hours, so this is the
 * coarsest tick that never misses the T-10 window it exists to catch.
 */
export const CHANNEL_SESSION_REMINDER_INTERVAL_MS = 60_000;

/** Daily is plenty for a 90-day retention window; a failure here costs
 * nothing but disk, and resolves on the next run. */
export const DAILY_MS = 24 * 60 * 60_000;
/**
 * Forum post shells: a create that crashed between the post row and its
 * opening message. Invisible to everyone (every read filters on
 * `published_at`), so this is hygiene, but a shell holds the composer's staged
 * files on the post, and those go back to the forum here. Ten minutes old
 * before it is touched (`FORUM_SHELL_TTL_MS`), so a tick every five minutes
 * removes one within fifteen.
 */
export const FORUM_SHELL_SWEEP_INTERVAL_MS = 5 * 60_000;

/**
 * Soundboard uploads signed and never claimed, and files a delete handed to
 * the ledger. A minute: an abandoned upload holds one of a server's six
 * slots until this runs.
 */
export const SOUNDBOARD_UPLOAD_SWEEP_INTERVAL_MS = 60_000;
/**
 * Jam uploads nobody claimed (an hour) and the objects of deleted tracks (a
 * day): `sweepJamMedia`. Runs whatever the flag says, so turning the feature
 * off never strands an object.
 */
export const JAM_MEDIA_SWEEP_INTERVAL_MS = 60_000;

/**
 * Public jams' scans (`jam-public-scan.ts`): a few covers and one video per
 * tick, never overlapping itself in a process. Videos are claimed only where
 * ffmpeg is (the worker); covers by any process. Runs whatever the flag says,
 * so a song published before a flip is judged before anybody can see it.
 */
export const JAM_PUBLIC_SCAN_INTERVAL_MS = 10_000;
let jamPublicScansRunning = false;

async function processJamPublicScansJob(): Promise<void> {
  if (jamPublicScansRunning) {
    return;
  }
  jamPublicScansRunning = true;
  try {
    await processJamPublicScans();
  } finally {
    jamPublicScansRunning = false;
  }
}

/**
 * Five minutes rather than daily, and unlike every other sweep in this file
 * it is not about disk: each pending row is an account whose owner has been
 * told their data is gone and whose sign-in already is. A day of that is a
 * day of being wrong about a statutory promise.
 */
export const PENDING_DELETION_SWEEP_INTERVAL_MS = 5 * 60_000;

/** Same cadence the Community Home schedule sweep has always had. */
export const COMMUNITY_HOME_MEDIA_SWEEP_INTERVAL_MS = 30_000;

/**
 * Seguir: delivers followed Baú posts as cards (and updates and retracts the
 * ones already delivered). Every ten seconds: a post that goes live is also
 * KICKED by the publish route, so this timer is the catch-up for a scheduled
 * post arriving, a retry coming due, and a process that restarted. Runs where
 * the cold jobs run (the worker when there is one), because a delivery needs a
 * database and, for the fan-out, the cluster bus rather than a socket of its
 * own. With nothing followed it is one indexed read.
 */
export const BAU_FOLLOW_INTERVAL_MS = 10_000;
export const BAU_PAYMENTS_SWEEP_INTERVAL_MS = 60_000;

/**
 * Outgoing webhook outbox. First attempt is also kicked from enqueue, in
 * whichever process enqueued; this loop owns retries, reclaim of a
 * `delivering` row whose process died, and pruning delivered receipts.
 *
 * The delivery loop itself is not a plain `every()` tick any more —
 * `startOutgoingWebhookPoller` (services/outgoing-webhook-poller.ts) runs it
 * on an adaptive interval (2s while there is work, backing off to 30s when
 * idle, woken immediately by a Postgres NOTIFY on enqueue) instead of a
 * fixed 2s poll that fires whether or not the outbox has anything in it. See
 * that module for why.
 */
export const OUTGOING_WEBHOOK_PRUNE_INTERVAL_MS = 60 * 60_000;

/** Who asked a server bot, per day, is kept 90 days (`bot-stats.ts`). */
export const BOT_PEOPLE_PRUNE_INTERVAL_MS = 6 * 60 * 60_000;

/**
 * Every minute: the default retention window is ten minutes, so this needs
 * to run often enough that a session's objects do not linger far past it.
 */
export const HLS_SESSION_SWEEP_INTERVAL_MS = 60_000;

/**
 * Collect attachments no message claimed: uploads that were never sent, and
 * rows orphaned when a message, channel or server was deleted.
 *
 * Skipped outright without storage so a deployment that never enabled the
 * feature does no work at all, and every failure is swallowed. A bucket
 * being unreachable is a cost problem that resolves on the next run, and must
 * never be able to bring the process down.
 */
export async function sweepAttachments(): Promise<void> {
  // Quarantine expiry runs whether or not storage is configured, and outside
  // the guard below on purpose: a quarantined row can be a remote GIF, which
  // has no bucket anywhere in its life cycle, and a deployment that turned S3
  // off after scanning had already refused something would otherwise hold
  // those rows forever. `sweepQuarantinedAttachments` never touches an
  // illegal-content row at any age; see its comment.
  try {
    await sweepQuarantinedAttachments();
  } catch (error) {
    console.error("[content-safety] quarantine sweep failed:", error);
  }

  if (!isAttachmentsConfigured()) {
    return;
  }
  try {
    await sweepOrphanedAttachments();
  } catch (error) {
    console.error("[attachments] sweep failed:", error);
  }
  try {
    await sweepPinnedUploads();
  } catch (error) {
    console.error("[attachments] upload cleanup failed:", error);
  }
}

async function sweepCommunityHomeMedia(): Promise<void> {
  // Quarantine expiry first and on its own: a failure in one sweep must not
  // starve the other. Never touches an illegal-content row at any age.
  try {
    await sweepQuarantinedCommunityHomeMedia();
  } catch (error) {
    console.error("[content-safety] Baú quarantine sweep failed:", error);
  }
  try {
    await sweepOrphanedCommunityHomeMedia();
  } catch (error) {
    console.error("[community-home] media sweep failed:", error);
  }
}

/**
 * Every minute, like the schedule catch-up: it translates the Baú posts that
 * have no current translation (a crash, an edit, a key or a flag that came
 * later). With the flag off everywhere or no key it is an in-memory check.
 */
export const COMMUNITY_HOME_TRANSLATION_SWEEP_INTERVAL_MS = 60_000;

async function sweepCommunityHomeTranslation(): Promise<void> {
  try {
    await sweepCommunityHomeTranslations();
  } catch (error) {
    console.error("[community-home] translation sweep failed:", error);
  }
}

/**
 * Every minute too: queues subtitles for Baú videos on servers with
 * `community_home_video_captions` on that have none (which is also how videos
 * published before the flag get them), and translates source tracks that
 * miss a current translation. With the flag off everywhere it is an
 * in-memory check.
 */
async function sweepCommunityHomeVideoCaptions(): Promise<void> {
  try {
    await sweepCommunityHomeCaptions();
  } catch (error) {
    console.error("[community-home] captions sweep failed:", error);
  }
}

/**
 * Stories: the expiry sweep, every minute, whatever the flags say (a flag
 * turned off must never make bytes outlive the 24 h promise).
 */
async function sweepStoriesJob(): Promise<void> {
  try {
    const result = await sweepStories();
    if (result.mediaFailed > 0) {
      console.warn(`[stories] ${result.mediaFailed} media delete(s) failed, retrying next tick`);
    }
  } catch (error) {
    console.error("[stories] sweep failed:", error);
  }
}

let storyVideosRunning = false;

/**
 * Stories: finish published videos (probe, poster, frames, scan). One at a
 * time per process and never overlapping itself; a few per tick while there
 * is a queue. Where this runs without sockets (the worker), the nudge goes
 * out over the cluster bus.
 */
async function processStoryVideosJob(): Promise<void> {
  if (storyVideosRunning) {
    return;
  }
  storyVideosRunning = true;
  try {
    for (let i = 0; i < 3; i += 1) {
      const tick = await processStoryVideos();
      if (tick.outcome === "idle") {
        break;
      }
      if (tick.storyId && tick.authorId) {
        const authorId = tick.authorId;
        if (tick.wentLive) {
          // Best effort: the story is live either way, and a missed nudge is
          // a strip that refreshes on the next focus.
          await storyAudienceTargets(tick.storyId)
            .then((targets) => notifyStoryAudiences(authorId, targets))
            .catch((error: unknown) => {
              console.error("[stories] live nudge failed:", error);
            });
        } else {
          notifyStoriesUpdate({ scope: "own", userId: authorId });
        }
      }
    }
  } catch (error) {
    console.error("[stories] video job failed:", error);
  } finally {
    storyVideosRunning = false;
  }
}

/** A registered job's own cleanup. Most are `clearInterval` on a plain
 *  timer; the outgoing webhook poller's is its own `stop()` (see below) —
 *  same list, same accounting, one shape. */
type Stopper = () => void;

function every(ms: number, label: string, run: () => Promise<unknown>): Stopper {
  const timer = setInterval(() => {
    void run().catch((error) => {
      console.error(`[${label}] failed:`, error);
    });
  }, ms);
  // A timer this long must not be the reason the process refuses to exit.
  timer.unref?.();
  return () => clearInterval(timer);
}

export interface ColdJobs {
  /** Clear every timer. Idempotent. */
  stop(): void;
  /** For tests and logs: how many jobs are registered. */
  readonly count: number;
}

/**
 * Schedule every cold job and run the boot-time sweeps once.
 *
 * The boot sweeps exist because a process that redeploys or crash-restarts
 * more often than hourly never reaches the first tick. Call after `initDb`
 * (or, in the worker, after the API has migrated) so nothing races schema
 * creation; the boot sweeps are deliberately not awaited so an unreachable
 * bucket cannot hold up whatever the caller does next.
 */
export function startColdJobs(): ColdJobs {
  // A job belongs to nobody, but a timer remembers who created it. The worker
  // starts these while its catalog load is mid-transaction, and the boot sweeps
  // were counted as asking for a second connection inside it (2026-12-24).
  return outsidePoolHold(scheduleColdJobs);
}

function scheduleColdJobs(): ColdJobs {
  const stoppers: Stopper[] = [
    every(ATTACHMENT_SWEEP_INTERVAL_MS, "attachments", sweepAttachments),
    every(DAILY_MS, "audit", pruneAuditLog),
    every(CHANNEL_LAYOUT_JOB_INTERVAL_MS, "channel-layout", migrateChannelLayoutsJob),
    // A resolved report holds a copy of reported content, so this is a privacy
    // sweep rather than a disk one. Open reports are never touched.
    every(DAILY_MS, "reports", pruneResolvedReports),
    // Expired timeouts: the one sweep NOTHING DEPENDS ON. Every read in
    // services/sanctions.ts filters on `expires_at > NOW()`, so a timeout ends
    // when it says it ends whether or not this timer ever fires. Disk only.
    every(DAILY_MS, "sanctions", pruneExpiredTimeouts),
    // Idempotency keys for room creation: nothing depends on this running
    // either. A key past 24h is simply available again, the same as an
    // absent one; see services/idempotency-keys.ts.
    every(
      DAILY_MS,
      "server-create-idempotency-keys",
      pruneExpiredServerIdempotencyKeys,
    ),
    every(DAILY_MS, "retention", sweepMessageRetention),
    // Ended app sessions past 30 days, in batches. Rows only: nothing reads one
    // that old but a report, and the timeline card outlives it.
    every(DAILY_MS, "app-sessions", sweepAppSessionRetention),
    // Locadora's account saves: 365 days unwritten, and uploads never
    // committed. Runs whatever the flag says (apps/locadora-saves.ts).
    every(DAILY_MS, "locadora-saves", sweepLocadoraSaves),
    // Live app sessions: flag off, app disabled, 12 hours, seats lost, seats of
    // dead instances, host gone and the handoff, empty. One process per tick
    // (a lease inside), every 15 s. See apps/sweeps.ts.
    every(APP_SWEEP_INTERVAL_MS, "apps", () => runAppSweepJob()),
    // Spent slow-mode clocks. Nothing depends on this running: a stale row is
    // inert, because enforcement compares it against the channel's current
    // interval. Rows, not disk pages, is the point.
    every(DAILY_MS, "slow-mode", sweepSlowModeClocks),
    // Which app a person connected from, for support: a row not seen for 90
    // days goes. Nothing depends on this running (the read filters on the
    // same window); it is the retention promise made in the privacy policy.
    every(DAILY_MS, "client-platforms", sweepClientPlatforms),
    every(FORUM_SHELL_SWEEP_INTERVAL_MS, "forum-shells", sweepForumPostShells),
    every(SOUNDBOARD_UPLOAD_SWEEP_INTERVAL_MS, "soundboard-uploads", sweepSoundboardUploads),
    every(JAM_MEDIA_SWEEP_INTERVAL_MS, "jam-media", async () => {
      await sweepEmptyJamSongs();
      await sweepJamPublic();
      await sweepJamMedia();
    }),
    // The MP4 copy of camera videos recorded before it existed, ten at a time
    // at most (`BACKFILL_QUEUE_CAP`): rows only, claimed by a worker with ffmpeg.
    every(JAM_MEDIA_SWEEP_INTERVAL_MS, "jam-video-backfill", async () => {
      await enqueueMissingJamVideoTranscodes();
    }),
    // The Opus listening copy of stems recorded before it existed, behind the
    // runtime flag `jam_audio_copy` (off: the pass does nothing), a few a minute
    // and never more than ten waiting (`backfillPerPass`, `BACKFILL_QUEUE_CAP`):
    // rows only, claimed by a worker whose ffmpeg has libopus.
    every(JAM_MEDIA_SWEEP_INTERVAL_MS, "jam-audio-copy-backfill", async () => {
      await enqueueMissingJamAudioCopies();
    }),
    // The Jam funnel's event log (`services/jam-funnel.ts`): rows past 90 days go.
    // Runs whatever the flag says, so turning it off never keeps old rows. Nothing
    // depends on this running: every read filters on its own window.
    every(DAILY_MS, "jam-funnel", pruneJamFunnelEvents),
    every(JAM_PUBLIC_SCAN_INTERVAL_MS, "jam-public-scan", processJamPublicScansJob),
    every(ATTACHMENT_SWEEP_INTERVAL_MS, "jam-public-quarantine", sweepJamPublicQuarantine),
    every(DAILY_MS, "connections", sweepExpiredConnectionStates),
    // Refilled cluster rate-limit buckets carry no information. Rows, not
    // disk pages: the table is bounded by "subjects who rang somebody in the
    // last hour" rather than by "subjects ever". Nothing depends on this
    // running — a refilled row is spent exactly like an absent one.
    every(DAILY_MS, "rate-limits", sweepRateLimitBuckets),
    every(PENDING_DELETION_SWEEP_INTERVAL_MS, "account", async () => {
      const finished = await sweepPendingAccountDeletions();
      if (finished > 0) {
        console.warn(`[account] finished ${finished} interrupted deletion(s)`);
      }
    }),
    every(
      COMMUNITY_HOME_MEDIA_SWEEP_INTERVAL_MS,
      "community-home",
      sweepCommunityHomeMedia,
    ),
    every(BAU_FOLLOW_INTERVAL_MS, "bau-follow", () => runBauFollowTick()),
    // Baú+ payments: codes that ran out, the renewal reminder, grace, expiry,
    // and the VIP cargo taken back or given back. Runs whatever the flags say
    // (off stops new checkouts, never the months already paid). One indexed
    // read per step when nobody pays. See services/bau-payments/sweep.ts.
    every(BAU_PAYMENTS_SWEEP_INTERVAL_MS, "bau-payments", sweepBauPayments),
    // Never touches an illegal-content row at any age.
    every(ATTACHMENT_SWEEP_INTERVAL_MS, "server-emoji-quarantine", sweepQuarantinedServerEmoji),
    every(
      COMMUNITY_HOME_TRANSLATION_SWEEP_INTERVAL_MS,
      "community-home-translation",
      sweepCommunityHomeTranslation,
    ),
    every(
      COMMUNITY_HOME_TRANSLATION_SWEEP_INTERVAL_MS,
      "community-home-captions",
      sweepCommunityHomeVideoCaptions,
    ),
    (() => {
      const poller = startOutgoingWebhookPoller(deliverDueOutgoingWebhooks);
      return () => poller.stop();
    })(),
    // Voice note transcription and AAC transcodes (`speech_jobs`). Same
    // adaptive shape as the webhook outbox: fast while there is work, 30 s
    // when idle, woken by the NOTIFY the message transaction sends on enqueue.
    // A process without storage claims nothing, and one without ffmpeg claims
    // no transcode, so the API and a worker built from the API image never
    // take a job they cannot finish.
    (() => {
      const poller = startSpeechJobPoller();
      return () => poller.stop();
    })(),
    // Server bot replies (`server_bot_runs`, services/bot-runner.ts). Same
    // adaptive shape, woken by the NOTIFY the trigger sends on enqueue. A
    // process with no model provider (production without a key) claims nothing.
    (() => {
      const poller = startBotRunPoller();
      return () => poller.stop();
    })(),
    every(
      OUTGOING_WEBHOOK_PRUNE_INTERVAL_MS,
      "outgoing-webhooks",
      pruneDeliveredOutgoingWebhooks,
    ),
    every(BOT_PEOPLE_PRUNE_INTERVAL_MS, "bot-people", pruneBotPeopleDaily),
    every(BOT_REMINDERS_INTERVAL_MS, "bot-reminders", deliverDueReminders),
    every(
      CHANNEL_SESSION_REMINDER_INTERVAL_MS,
      "channel-sessions",
      async () => {
        // THE NO-SHOW SWEEP ENDS WATCH PARTIES TOO, and until 2026-09-18 it
        // did it without telling anyone: the row went `ended`, the card
        // stayed on every sidebar in the server until a reload. Same fan-out
        // as every other ending now.
        const noShows = await sendDueChannelSessionReminders();
        for (const sessionId of noShows) {
          await broadcastWatchParty(sessionId);
        }
      },
    ),
    every(HLS_SESSION_SWEEP_INTERVAL_MS, "hls-sessions", sweepHlsSessions),
    every(STORY_SWEEP_INTERVAL_MS, "stories", sweepStoriesJob),
    every(STORY_VIDEO_INTERVAL_MS, "stories-video", processStoryVideosJob),
    // Voice occupancy: the one job here that reads live state rather than
    // rows. It is here rather than next to the WS heartbeat because with
    // `VOICE_REGISTRY=postgres` the truth is in `voice_peers`, which the
    // worker can read as well as the API can, better in fact, since it sees
    // the whole cluster instead of one machine's map. With the registry off it
    // falls back to the local map, which is exact in the single process that
    // both serves traffic and runs these jobs, and refuses to invent zeros in
    // a dedicated worker. See services/voice-occupancy.ts.
    every(
      OCCUPANCY_SAMPLE_INTERVAL_MS,
      "voice-occupancy",
      recordVoiceOccupancySample,
    ),
    every(DAILY_MS, "voice-occupancy", rollUpAndPruneVoiceOccupancy),
    // Per-person counts for the Retrospectiva: call and share time from live
    // seats (same sources as occupancy, same refusal to invent zeros in a
    // blind worker), and the parties each person watched, copied before the
    // viewer table's 24h prune. See services/user-stats.ts.
    every(USER_STATS_SAMPLE_INTERVAL_MS, "user-stats", () => userStats.sample()),
    every(
      USER_STATS_WATCH_PARTY_COPY_INTERVAL_MS,
      "user-stats-parties",
      () => userStats.copyWatchParties(),
    ),
    // A live watch party whose host has been gone longer than the grace
    // window ends here. Same minute tick as the reminders on purpose: a party
    // that has lost its host is a scheduling fact, not a media one, and the
    // stream (which has its own, much faster, egress monitor) is unaffected
    // either way.
    every(CHANNEL_SESSION_REMINDER_INTERVAL_MS, "watch-parties", async () => {
      const { ended } = await sweepWatchPartyHosts();
      for (const party of ended) {
        console.log(
          `[watch-party] ended ${party.sessionId}: the host never came back`,
        );
        await broadcastWatchParty(party.sessionId);
      }
      // A DRAFT NOBODY CAME BACK FOR BLOCKS ITS CHANNEL, which is what
      // 2026-09-18 cost: a co-host's abandoned setup sheet made every
      // subsequent "Criar watch party" in that channel answer 409, and the
      // server's owner could not see the party doing it. Same minute tick as
      // the host sweep because it is the same kind of fact.
      //
      // PRESENCE IS READ FROM WHEREVER THIS RUNS. In the single-process
      // deployment that is exact. Split across `pqp-api` and `pqp-worker`
      // the worker holds no sockets, so this answers "gone" for everybody
      // and the thirty-minute TTL alone decides, which for a draft is the
      // conservative direction. `hasClusterSocket` closes the gap wherever
      // `CLUSTER_BUS` is on.
      const { cancelled } = await sweepStaleWatchPartyDrafts({
        isConnected: (userId) =>
          userHasAuthenticatedSocket(userId) || hasClusterSocket(userId),
      });
      for (const party of cancelled) {
        console.log(
          `[watch-party] cancelled draft ${party.sessionId}: nobody came back for it`,
        );
        await broadcastWatchParty(party.sessionId);
      }
      // A LIVE PARTY WITH NO PICTURE ON IT FOR A QUARTER OF AN HOUR. This is
      // the generous bound that replaced "stopping the share ends the
      // party", which is what ended a live show on 2026-09-18 the moment the
      // host clicked away to pick another window. Fifteen minutes of nothing
      // is an abandoned room; fifteen seconds of nothing is a host switching
      // windows, and the difference between those two is the whole fix.
      const quiet = await sweepWatchPartiesWithoutShare();
      for (const party of quiet.ended) {
        console.log(
          `[watch-party] ended ${party.sessionId}: nothing was shared for ${
            watchPartyNoShareMinutes()
          } minutes`,
        );
        await broadcastWatchParty(party.sessionId);
      }
    }),
  ];

  void outsidePoolHold(sweepAttachments);
  void outsidePoolHold(sweepCommunityHomeMedia);

  let stopped = false;
  return {
    stop() {
      if (stopped) {
        return;
      }
      stopped = true;
      for (const stop of stoppers) {
        stop();
      }
    },
    get count() {
      return stopped ? 0 : stoppers.length;
    },
  };
}
