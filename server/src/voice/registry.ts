import { createHash } from "node:crypto";
import {
  isWatchPartyChannelType,
  musicStateSchema,
  type MusicState,
  type VoiceRoomTransport,
  type WatchPartyState,
} from "@pqp/shared";
import { getPool } from "../db.js";
import { INSTANCE_ID } from "../lib/bus.js";
import { noteLiveInstanceCount } from "../lib/cluster-rate-limit.js";
import { countedQuery } from "../lib/db-tx-metrics.js";
import {
  currentInstanceSnapshot,
  type InstanceSnapshot,
} from "../lib/instance-snapshot.js";
import { logEvent } from "../lib/log.js";
import { regionCountryMap, sfuRegions } from "./regions.js";
import {
  VOICE_RESUME_TOKEN_TTL_MS,
  VOICE_RESUME_TTL_MS,
} from "../ws/voice-resume-token.js";
import {
  enqueueVoicePeerDelete,
  enqueueVoicePeerOrphan,
  enqueueVoicePeerRetire,
  enqueueVoicePeerUpsert,
  enqueueVoiceRoomTidy,
  enqueueVoiceWatchPartyTidy,
  flushVoiceRegistryBatch,
  isVoiceRegistryBatchEnabled,
} from "./registry-batch.js";
import { isRetirementUnsaved, keepUnsavedRetirement } from "./retired-peers.js";

/**
 * The voice registry: `ws/voice.ts`'s peer map and transport pin, written to
 * Postgres so more than one API instance can agree on a room.
 *
 * WHY POSTGRES AND NOT THE BUS. The cluster bus (`lib/bus.ts`) is fan-out, not
 * state. Two things voice needs cannot be gossiped: an *atomic* decision (which
 * transport a room runs on, decided by whoever pins first) and a *lookup from
 * an HTTP request on any instance* (the SFU token mint, a moderator's target).
 * Both are ordinary SQL against tables the deployment already pays for. See
 * `docs/plans/MULTI_INSTANCE_VOICE.md`, sections 3 and 4.
 *
 * DEFAULT IS OFF, AND OFF MEANS OFF. `VOICE_REGISTRY` unset (or `off`) makes
 * `isVoiceRegistryEnabled()` false, and every caller in `ws/voice.ts` checks
 * it before doing anything, so the single-instance path stays byte-for-byte
 * what it was before this file existed. The tables sit empty.
 *
 * M1 MADE IT WRITE-THROUGH, M2 MADE THE ROWS THE ROSTER. Every change to the
 * in-process map (join, state change, socket loss, leave) is copied here, and
 * the transport pin is the one decision that goes *through* the table rather
 * than beside it. With the flag on, `broadcastRoster` and `sendAllVoiceRosters`
 * in `ws/voice.ts` read `listVoiceRoster` / `listVoiceRosters` instead of the
 * map, the watch party lives in `voice_rooms.watch_party`, and the bus frames
 * (`voice.room`, `voice.identity`, `voice.watch`) are *hints* that tell the
 * other instance to re-read: a dropped frame costs latency, never a ghost.
 *
 * M3 MADE THE ROWS SURVIVE THEIR INSTANCE. A resume that lands on the other
 * machine adopts the row (`adoptVoicePeer`, one conditional UPDATE), the
 * instance lease gets its consequences (`reconcileVoiceRegistry`: rows of a
 * dead instance are orphaned, then deleted after the resume window, and
 * room rows nobody is in are swept), and `voice_retired_peers` is the only
 * retired store while the flag is on.
 *
 * WRITES NEVER THROW INTO THE HANDLER. A failed registry write is logged and
 * otherwise ignored: the local map has already been updated and the sockets
 * already served, and a database blip must degrade this instance to
 * single-instance behaviour, not eject people from calls. The pin is the one
 * exception, and even it falls back to the local decision on failure.
 */

export type VoiceRegistryMode = "postgres" | "off";

/** Anything but `postgres` is off; the boot wiring in index.ts warns once about an unknown value. */
export function voiceRegistryMode(): VoiceRegistryMode {
  return process.env.VOICE_REGISTRY === "postgres" ? "postgres" : "off";
}

/** Read per call, never cached: tests flip it, and a restart is the only other way it changes. */
export function isVoiceRegistryEnabled(): boolean {
  return voiceRegistryMode() === "postgres";
}

/**
 * WHETHER `voice_instances` IS A TOPOLOGY SOURCE AT ALL.
 *
 * The lease row is written by the registry heartbeat, but the thing that
 * makes it worth writing — "this deployment expects siblings" — is true for
 * either flag. `docs/plans/MULTI_INSTANCE_VOICE.md` allows turning on the bus
 * before the registry, and in that staged configuration there would otherwise
 * be no way at all to know how many machines are live: the divided rate
 * limiters would divide by one forever and the dashboard would report a
 * cluster of one while two machines served traffic. So the bus-only case gets
 * the lease and the snapshot, without the reconcile it has no rows for.
 *
 * `CLUSTER_BUS` is read from the environment rather than through
 * `isBusEnabled()` on purpose: that one reports whether a transport is
 * installed, which is true of the in-memory transport a test sets up, and a
 * limiter's behaviour must not change because a test wired a hub.
 */
export function clusterTopologyTracked(): boolean {
  return (
    isVoiceRegistryEnabled() || (process.env.CLUSTER_BUS ?? "off") === "postgres"
  );
}

/** How often this instance proves it is alive, and how long silence means dead. */
export const INSTANCE_HEARTBEAT_MS = 15_000;
export const INSTANCE_TTL_MS = 45_000;

/**
 * Digest of the SFU configuration, for drift detection. Two instances that
 * read different `LIVEKIT_*` secrets would pin the same channel differently;
 * the atomic pin makes that harmless (the room follows the first joiner) and
 * this hash makes it *visible*, in `voice_instances.config_hash` and on the
 * `voice.hello` bus frame. The secret itself never leaves the process: only
 * the URL and the key id are hashed, and the digest is truncated.
 */
export function voiceConfigHash(): string {
  const url = process.env.LIVEKIT_URL ?? "";
  const key = process.env.LIVEKIT_API_KEY ?? "";
  if (!url || !key) {
    return "mesh";
  }
  // Regions join the digest only when configured, so a single-region
  // deployment keeps the hash it always had and an instance that has the
  // region list and one that does not are visibly different.
  const regions = sfuRegions();
  const regionPart = regions
    ? `\n${regions
        .slice(1)
        .map((region) => `${region.id}=${region.url}=${region.apiKey}`)
        .join(",")}\n${[...regionCountryMap(regions)].join(",")}`
    : "";
  return createHash("sha256")
    .update(`${url}\n${key}${regionPart}`)
    .digest("hex")
    .slice(0, 16);
}

// --- in-flight tracking -----------------------------------------------------
//
// Every write from the voice handler is fire-and-forget. Tests (and only
// tests) need to know when the rows have landed, the same way `voice/admin.ts`
// exposes `settleSfuEvictions`.

const inFlight = new Set<Promise<unknown>>();

/**
 * `voice.registry.writesPerMinute`: a sliding count of registry writes
 * actually issued, in one-second buckets over the last minute.
 *
 * Counted here rather than at each call site, because `track()` is the one
 * place every real write passes through — `trackPendingRegistryWork`'s
 * `"chain"` event is the exception: it wraps a peer's *whole chain* of
 * writes (`ws/voice.ts`'s `trackRowWrite`) so tests can await it, and the
 * writes inside that chain each pass through `track()` again on their own.
 * Counting `"chain"` too would double-count every chained write.
 *
 * WITH `VOICE_REGISTRY_BATCH` ON THIS COUNTS ROW WRITES ASKED FOR, NOT
 * STATEMENTS ISSUED, and that is deliberate: it stays comparable across the
 * flip, so turning batching on cannot make this graph fall off a cliff and
 * look like a voice outage. What the batching bought is the pair beside it
 * on the same endpoint, `voice.registry.batch.rowsCoalesced` over
 * `batchFlushes`.
 */
const REGISTRY_WRITE_BUCKET_MS = 1_000;
const REGISTRY_WRITE_BUCKETS = 60;
const registryWriteBuckets = new Array<number>(REGISTRY_WRITE_BUCKETS).fill(0);
let registryWriteBucketIndex = 0;
let registryWriteBucketAt = Date.now();

function rollRegistryWriteBuckets(now: number): void {
  const elapsed = Math.floor((now - registryWriteBucketAt) / REGISTRY_WRITE_BUCKET_MS);
  if (elapsed <= 0) {
    return;
  }
  if (elapsed >= REGISTRY_WRITE_BUCKETS) {
    registryWriteBuckets.fill(0);
  } else {
    for (let i = 0; i < elapsed; i++) {
      registryWriteBucketIndex = (registryWriteBucketIndex + 1) % REGISTRY_WRITE_BUCKETS;
      registryWriteBuckets[registryWriteBucketIndex] = 0;
    }
  }
  registryWriteBucketAt = now;
}

function noteRegistryWrite(now = Date.now()): void {
  rollRegistryWriteBuckets(now);
  registryWriteBuckets[registryWriteBucketIndex] += 1;
}

/** Registry writes issued in the trailing 60 seconds. Test seam takes a fake clock. */
export function voiceRegistryWritesPerMinute(now = Date.now()): number {
  rollRegistryWriteBuckets(now);
  return registryWriteBuckets.reduce((sum, n) => sum + n, 0);
}

/** Test seam: a suite that fast-forwards time needs a clean slate too. */
export function resetVoiceRegistryWriteRate(): void {
  registryWriteBuckets.fill(0);
  registryWriteBucketIndex = 0;
  registryWriteBucketAt = Date.now();
}

function track<T>(work: Promise<T>, event: string): Promise<T | null> {
  if (event !== "chain") {
    noteRegistryWrite();
  }
  const guarded = work
    .catch((error: unknown) => {
      logEvent("voice.registryWriteFailed", {
        op: event,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    })
    .finally(() => {
      inFlight.delete(guarded);
    });
  inFlight.add(guarded);
  return guarded;
}

/**
 * Put work that is not itself a query into the same in-flight set, so the
 * settle seam below can see it.
 *
 * `ws/voice.ts` chains a channel's row writes one after another, which means
 * the second write has not been ISSUED yet while the first is running and so
 * is in no set at all. Registering the chain rather than each query is what
 * keeps "every write asked for so far has landed" true; without it a test
 * drains the first write, returns through the gap, and reads the rows a
 * statement early.
 */
export function trackPendingRegistryWork(work: Promise<unknown>): void {
  track(work, "chain");
}

/**
 * Test seam: resolves once every registry write asked for so far has settled.
 *
 * The batch is drained rather than waited out. With `VOICE_REGISTRY_BATCH` on
 * an enqueued write does not land until its window fires, so without this a
 * suite would be sleeping on a 50 ms timer between every assertion, and a
 * chain of three writes (`ws/voice.ts`'s `trackRowWrite`, which does not
 * issue the next write until the last one landed) would cost three of them.
 * A no-op with the flag off: the queue is always empty.
 */
export async function settleVoiceRegistryWrites(): Promise<void> {
  while (inFlight.size > 0) {
    await flushVoiceRegistryBatch();
    await Promise.allSettled([...inFlight]);
  }
}

// --- rooms ------------------------------------------------------------------

/**
 * Pin a room's transport, atomically across instances. Whoever inserts first
 * decides; everyone else adopts what is stored. Returns the transport the
 * room is running on, which may differ from `wanted`.
 */
export async function pinVoiceRoom(
  channelId: string,
  wanted: VoiceRoomTransport,
): Promise<VoiceRoomTransport> {
  return (await claimVoiceRoomTransport(channelId, wanted)).transport;
}

/**
 * `pinVoiceRoom` with the outcome attached: `won` is true when this call
 * inserted the row, false when the room was already pinned (by another
 * instance, or by a row the sweep has not reached yet) and the stored
 * transport is what came back. The join path logs an adopted mesh pin from
 * it, so the number that used to be a refusal has a line in the log without
 * a second read.
 */
export async function claimVoiceRoomTransport(
  channelId: string,
  wanted: VoiceRoomTransport,
  /**
   * The SFU region this join would pin (`voice/regions.ts`), or null in
   * single-region mode, where the column is never written. Pinned in the
   * same statement as the transport so the two can never disagree about
   * which join opened the room.
   */
  wantedRegion: string | null = null,
): Promise<{ transport: VoiceRoomTransport; won: boolean; region: string | null }> {
  const pool = getPool();
  const insert = async () =>
    wantedRegion === null
      ? pool.query<{ transport: VoiceRoomTransport; sfu_region: string | null }>(
          `INSERT INTO voice_rooms (channel_id, transport)
           VALUES ($1, $2)
           ON CONFLICT (channel_id) DO NOTHING
           RETURNING transport`,
          [channelId, wanted],
        )
      : pool.query<{ transport: VoiceRoomTransport; sfu_region: string | null }>(
          `INSERT INTO voice_rooms (channel_id, transport, sfu_region)
           VALUES ($1, $2, $3)
           ON CONFLICT (channel_id) DO NOTHING
           RETURNING transport, sfu_region`,
          [channelId, wanted, wantedRegion],
        );
  const inserted = await insert();
  const won = inserted.rows[0];
  if (won) {
    return { transport: won.transport, won: true, region: won.sfu_region ?? null };
  }
  const existing = await readVoiceRoomPin(channelId);
  if (existing) {
    return { ...existing, won: false };
  }
  // The row was deleted between the two statements (the room's last peer
  // left at the same moment). Rare; one more attempt is enough, because a
  // second conflict means somebody else pinned it and the read will succeed.
  const retry = await insert();
  if (retry.rows[0]) {
    return {
      transport: retry.rows[0].transport,
      won: true,
      region: retry.rows[0].sfu_region ?? null,
    };
  }
  const stored = await readVoiceRoomPin(channelId);
  return stored
    ? { ...stored, won: false }
    : { transport: wanted, won: true, region: wantedRegion };
}

/**
 * `channels.sfu_region`, the operator's region override. Read once per room
 * pin and only in multi-region mode, so a deployment without regions never
 * issues it.
 */
export async function readChannelSfuRegion(channelId: string): Promise<string | null> {
  const result = await getPool().query<{ sfu_region: string | null }>(
    `SELECT sfu_region FROM channels WHERE id = $1`,
    [channelId],
  );
  return result.rows[0]?.sfu_region ?? null;
}

/**
 * The room's transport AND its SFU region, one read. `region` is null for a
 * room pinned in single-region mode (or before the column existed), which
 * every reader takes to mean the home region.
 */
export async function readVoiceRoomPin(
  channelId: string,
): Promise<{ transport: VoiceRoomTransport; region: string | null } | null> {
  const result = await getPool().query<{
    transport: VoiceRoomTransport;
    sfu_region: string | null;
  }>(`SELECT transport, sfu_region FROM voice_rooms WHERE channel_id = $1`, [
    channelId,
  ]);
  const row = result.rows[0];
  return row ? { transport: row.transport, region: row.sfu_region ?? null } : null;
}

/** How long Postgres may spend on `readVoiceRoomRegions` before it cancels it. */
export const REGION_READ_TIMEOUT_MS = 500;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Where each of these rooms is pinned, one read. A room with no row is absent
 * from the map (nobody is in it, as far as the registry knows); a row with a
 * NULL region is present with `null`, which every reader takes to mean the
 * home region. Used by SFU moderation to ask only the box a room lives on
 * (`voice/admin.ts`); a failure rejects and the caller falls back to asking
 * every box. Ids that are not UUIDs cannot be rows and are skipped, so a
 * malformed room name never turns the whole lookup into a cast error.
 */
export async function readVoiceRoomRegions(
  channelIds: readonly string[],
): Promise<Map<string, string | null>> {
  const ids = channelIds.filter((id) => UUID_PATTERN.test(id));
  const pins = new Map<string, string | null>();
  if (ids.length === 0) {
    return pins;
  }
  // The bound is enforced BY POSTGRES, in the same implicit transaction as the
  // read (one simple-protocol message, so `SET LOCAL` covers the SELECT): a
  // read stuck behind a lock is cancelled and releases its pooled connection,
  // instead of a client-side timer that gives up while the statement keeps the
  // connection for the pool's 15 s. The ids are UUID-checked above, so they go
  // in as literals (a multi-statement message cannot take parameters).
  const list = ids.map((id) => `'${id}'`).join(",");
  const results = (await getPool().query(
    `SET LOCAL statement_timeout = ${REGION_READ_TIMEOUT_MS};
     SELECT channel_id, sfu_region FROM voice_rooms WHERE channel_id = ANY(ARRAY[${list}]::uuid[])`,
  )) as unknown as { rows: { channel_id: string; sfu_region: string | null }[] }[];
  for (const row of results[results.length - 1]!.rows) {
    pins.set(row.channel_id, row.sfu_region ?? null);
  }
  return pins;
}

/**
 * Move a pinned room from one transport to another, atomically and exactly
 * once.
 *
 * The pin is authoritative and a room normally keeps it for its whole life
 * (`ws/voice.ts`, "A VOICE ROOM HAS ONE TRANSPORT"). Promotion is the one
 * exception, and it is a conditional UPDATE rather than a read-then-write for
 * the reason the insert above is an `ON CONFLICT`: two people clicking their
 * camera in the same second, on one machine or two, must produce one
 * promotion. The `WHERE transport = $2` is what makes the loser's statement
 * touch nothing, so it reports `promoted: false` and the room's audience is
 * told once.
 *
 * A room row that has gone (everybody left while the click was in flight) is
 * also `promoted: false` with a null transport: there is no room to move.
 */
export async function promoteVoiceRoomTransport(
  channelId: string,
  from: VoiceRoomTransport,
  to: VoiceRoomTransport,
): Promise<{ transport: VoiceRoomTransport | null; promoted: boolean }> {
  const pool = getPool();
  const updated = await pool.query<{ transport: VoiceRoomTransport }>(
    `UPDATE voice_rooms
        SET transport = $3
      WHERE channel_id = $1 AND transport = $2
      RETURNING transport`,
    [channelId, from, to],
  );
  if (updated.rows[0]) {
    return { transport: updated.rows[0].transport, promoted: true };
  }
  return { transport: await readVoiceRoomTransport(channelId), promoted: false };
}

export async function readVoiceRoomTransport(
  channelId: string,
): Promise<VoiceRoomTransport | null> {
  const result = await getPool().query<{ transport: VoiceRoomTransport }>(
    `SELECT transport FROM voice_rooms WHERE channel_id = $1`,
    [channelId],
  );
  return result.rows[0]?.transport ?? null;
}

/**
 * Drop a room row that has no peers. Used when a join pinned the room and
 * then refused the client (capability mismatch, mesh full), so a row is not
 * left describing a room nobody is in. A no-op for an occupied room.
 */
export function unpinVoiceRoomIfEmpty(channelId: string): Promise<unknown> {
  if (isVoiceRegistryBatchEnabled()) {
    return track(enqueueVoiceRoomTidy(channelId), "unpinIfEmpty");
  }
  return track(
    countedQuery(
      getPool(),
      "registry.unpinIfEmpty",
      `DELETE FROM voice_rooms r
        WHERE r.channel_id = $1
          AND NOT EXISTS (SELECT 1 FROM voice_peers p WHERE p.channel_id = r.channel_id)`,
      [channelId],
    ),
    "unpinIfEmpty",
  );
}

// --- peers ------------------------------------------------------------------

export interface VoicePeerRow {
  peerId: string;
  channelId: string;
  userId: string;
  instanceId: string;
  displayName: string;
  avatarUrl: string | null;
  muted: boolean;
  deafened: boolean;
  sharingScreen: boolean;
  listeningMusic: boolean;
  cameraStreamId: string | null;
  screenAudioStreamId: string | null;
  canSpeak: boolean;
  canStream: boolean;
  canResume: boolean;
  orphanedAt: Date | null;
}

export type VoicePeerWrite = Omit<VoicePeerRow, "instanceId"> & {
  /** What the room runs on, so a missing room row can be recreated. */
  transport: VoiceRoomTransport;
  /**
   * The room's SFU region, for the same reason: a room row recreated by a
   * peer write must not lose the region the room is live on, or a token
   * minted on another instance would send the next joiner to the home box.
   * Absent in single-region mode.
   */
  sfuRegion?: string | null;
  /**
   * Whether the caller still holds this seat, asked again at WRITE time.
   *
   * Unbatched this is redundant: `ws/voice.ts`'s `writePeerRow` checks peer
   * identity against its map and the statement goes out in the same tick. With
   * `VOICE_REGISTRY_BATCH` on there is a window between asking for the write
   * and the flush that issues it, and an upsert whose seat left during that
   * window is exactly the shape of CLAUDE.md pitfall 13: a row written back
   * over its own delete, `orphaned_at` NULL, a live `instance_id`, and nothing
   * in the cluster allowed to sweep it. So the guard is re-asked in
   * `registry-batch.ts` immediately before the row goes into the statement,
   * and an upsert that fails it is dropped and counted.
   *
   * Optional: a caller with no map behind it (a test, a one-off repair) omits
   * it and is taken at its word.
   */
  stillSeated?: () => boolean;
};

interface VoicePeerDbRow {
  peer_id: string;
  channel_id: string;
  user_id: string;
  instance_id: string;
  display_name: string;
  avatar_url: string | null;
  muted: boolean;
  deafened: boolean;
  sharing_screen: boolean;
  listening_music: boolean;
  camera_stream_id: string | null;
  screen_audio_stream_id: string | null;
  can_speak: boolean;
  can_stream: boolean;
  can_resume: boolean;
  orphaned_at: Date | null;
}

function mapRow(row: VoicePeerDbRow): VoicePeerRow {
  return {
    peerId: row.peer_id,
    channelId: row.channel_id,
    userId: row.user_id,
    instanceId: row.instance_id,
    displayName: row.display_name,
    avatarUrl: row.avatar_url,
    muted: row.muted,
    deafened: row.deafened,
    sharingScreen: row.sharing_screen,
    listeningMusic: row.listening_music ?? true,
    cameraStreamId: row.camera_stream_id,
    screenAudioStreamId: row.screen_audio_stream_id,
    canSpeak: row.can_speak,
    canStream: row.can_stream,
    canResume: row.can_resume,
    orphanedAt: row.orphaned_at,
  };
}

const PEER_COLUMNS = `peer_id, channel_id, user_id, instance_id, display_name, avatar_url,
       muted, deafened, sharing_screen, listening_music, camera_stream_id, screen_audio_stream_id,
       can_speak, can_stream, can_resume, orphaned_at`;
/** The same list qualified as `p.<column>`, for statements that join `voice_peers p`. */
const PEER_COLUMNS_OF_P = PEER_COLUMNS.split(",")
  .map((column) => `p.${column.trim()}`)
  .join(", ");

/**
 * Write a peer's whole row, creating it on join and replacing it on every
 * state change. Idempotent, so a reattach after a socket blip is the same
 * call as a mute toggle.
 *
 * The room row is (re)asserted first because the peer's foreign key needs it,
 * and the last peer of a room can leave while this join is in flight (its
 * delete takes the room row with it). `ON CONFLICT DO NOTHING` keeps whatever
 * transport is already pinned; the insert only lands on a genuinely empty
 * room, where `transport` is the decision this join already adopted.
 */
export function upsertVoicePeer(peer: VoicePeerWrite): Promise<unknown> {
  if (isVoiceRegistryBatchEnabled()) {
    return track(enqueueVoicePeerUpsert(peer), "upsertPeer");
  }
  return track(writePeer(peer), "upsertPeer");
}

async function writePeer(peer: VoicePeerWrite): Promise<void> {
  const pool = getPool();
  for (let attempt = 0; attempt < 2; attempt++) {
    await countedQuery(
      pool,
      "registry.upsertPeerRoom",
      peer.sfuRegion
        ? `INSERT INTO voice_rooms (channel_id, transport, sfu_region) VALUES ($1, $2, $3)
       ON CONFLICT (channel_id) DO NOTHING`
        : `INSERT INTO voice_rooms (channel_id, transport) VALUES ($1, $2)
       ON CONFLICT (channel_id) DO NOTHING`,
      peer.sfuRegion
        ? [peer.channelId, peer.transport, peer.sfuRegion]
        : [peer.channelId, peer.transport],
    );
    try {
      await countedQuery(
        pool,
        "registry.upsertPeer",
        `INSERT INTO voice_peers (
           peer_id, channel_id, user_id, instance_id, display_name, avatar_url,
           muted, deafened, sharing_screen, listening_music, camera_stream_id,
           screen_audio_stream_id, can_speak, can_stream, can_resume, orphaned_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
         ON CONFLICT (peer_id) DO UPDATE SET
           channel_id = EXCLUDED.channel_id,
           user_id = EXCLUDED.user_id,
           instance_id = EXCLUDED.instance_id,
           display_name = EXCLUDED.display_name,
           avatar_url = EXCLUDED.avatar_url,
           muted = EXCLUDED.muted,
           deafened = EXCLUDED.deafened,
           sharing_screen = EXCLUDED.sharing_screen,
           listening_music = EXCLUDED.listening_music,
           camera_stream_id = EXCLUDED.camera_stream_id,
           screen_audio_stream_id = EXCLUDED.screen_audio_stream_id,
           can_speak = EXCLUDED.can_speak,
           can_stream = EXCLUDED.can_stream,
           can_resume = EXCLUDED.can_resume,
           orphaned_at = EXCLUDED.orphaned_at,
           updated_at = NOW()`,
        [
          peer.peerId,
          peer.channelId,
          peer.userId,
          INSTANCE_ID,
          peer.displayName,
          peer.avatarUrl,
          peer.muted,
          peer.deafened,
          peer.sharingScreen,
          peer.listeningMusic,
          peer.cameraStreamId,
          peer.screenAudioStreamId,
          peer.canSpeak,
          peer.canStream,
          peer.canResume,
          peer.orphanedAt,
        ],
      );
      return;
    } catch (error) {
      // 23503 = foreign_key_violation: the room row vanished between the two
      // statements. Re-assert it and try once more.
      if ((error as { code?: string }).code === "23503" && attempt === 0) {
        continue;
      }
      throw error;
    }
  }
}

/**
 * Remove a peer and, if it was the room's last, the room row with it.
 *
 * TWO STATEMENTS, NOT ONE, AND THAT IS THE FIX FOR AN OLD RACE. This was a
 * single CTE, and every part of a data-modifying statement runs on the same
 * snapshot: the CTE's delete was invisible to its own `NOT EXISTS`, and a
 * concurrent last-leave's delete was invisible too. Two people leaving a
 * two-person room at the same moment therefore each saw the other still
 * seated and neither dropped the room row. That was written down as tolerable
 * because it was rare and the reconcile's room sweep tidied it up 30s later.
 * It stopped being rare when `ws/voice.ts` narrowed its write chain from the
 * channel to the peer, which is what a channel eviction needs (one slow seat
 * must not hold up anybody else's) and which lets a room's deletes genuinely
 * overlap.
 *
 * Splitting it removes the race rather than shrinking it. The room check runs
 * after this connection's own peer delete has committed, so of two concurrent
 * leaves the later check always sees an empty room and clears it; the delete
 * is idempotent, so both clearing it is fine too. The window in between is a
 * room row with no peers, which `pinVoiceRoom` already treats as a pin the
 * next joiner adopts, at the same transport the room just had.
 */
export function deleteVoicePeer(peerId: string): Promise<unknown> {
  if (isVoiceRegistryBatchEnabled()) {
    // The batch keeps the two halves apart in the same way and gains one
    // guarantee the loose pair cannot have: a flush's own deletes are visible
    // to its own room tidy, so two of a room's seats leaving in one window
    // always clear the room row. See `registry-batch.ts`'s `runPlan`.
    return track(enqueueVoicePeerDelete(peerId), "deletePeer");
  }
  return track(
    (async () => {
      const pool = getPool();
      const gone = await countedQuery<{ channel_id: string }>(
        pool,
        "registry.deletePeer",
        `DELETE FROM voice_peers WHERE peer_id = $1 RETURNING channel_id`,
        [peerId],
      );
      const channelId = gone.rows[0]?.channel_id;
      if (!channelId) {
        return;
      }
      await countedQuery(
        pool,
        "registry.deletePeerRoom",
        `DELETE FROM voice_rooms r
          WHERE r.channel_id = $1
            AND NOT EXISTS (
              SELECT 1 FROM voice_peers p WHERE p.channel_id = $1
            )`,
        [channelId],
      );
    })(),
    "deletePeer",
  );
}

/**
 * How long a row this instance owns may exist without a peer in this
 * instance's map before the sweep below reclaims it.
 *
 * The legitimate window is the join handler's: `adoptVoicePeer` stamps this
 * instance on a row before `peers.set` runs a few awaited reads later, and a
 * join that bails between the two (a socket that closed mid-handshake) leaves
 * the row behind. Sixty seconds is far longer than any of that and far
 * shorter than the fifteen hours a leaked seat used to last.
 */
export const VOICE_OWN_ROW_GRACE_MS = 60_000;

/**
 * THE BACKSTOP THIS TABLE DID NOT HAVE: rows THIS instance owns that this
 * instance's peer map does not hold.
 *
 * `reconcileVoiceRegistry` deliberately never touches its own rows, on the
 * reasoning that an instance is the authority on its own seats and its own
 * orphan timers will release them. That is true right up until a row exists
 * without a peer behind it, and then it is exactly backwards: nothing else in
 * the cluster is allowed to clean it, and the owner has nothing left to clean
 * it with. The result is a seat with `orphaned_at` NULL, a live `instance_id`
 * and no socket, on the roster until the process restarts. It happened, for
 * fifteen hours, in production.
 *
 * Two ways in, both real:
 *  * a peer row write that lands after the DELETE of the same peer, because
 *    the two statements were issued on different pooled connections (fixed at
 *    the source in `ws/voice.ts`, but a guard is not a proof);
 *  * a join that stamped the row (`adoptVoicePeer`) and then returned before
 *    it seated the peer.
 *
 * `orphaned_at IS NULL` IS NOT AN OPTIMISATION, IT IS THE DEFINITION. A ghost
 * is a row the close path never stamped: nobody marked it orphaned because
 * nobody had a peer to lose. An orphan is the opposite, and it is the one
 * thing this codebase has worked hardest to protect: a seat deliberately held
 * for `VOICE_RESUME_TTL_MS` so a refresh mid-call keeps its place, expired by
 * its own timer (or, for a dead instance, by `reconcileVoiceRegistry`). Those
 * two windows overlap, so without this clause the sweep would delete and
 * retire a resumable seat somewhere between sixty and ninety seconds in, and
 * the person coming back would find their place gone. Own orphans are held in
 * `peers` and would be spared by `heldPeerIds` anyway; that is an invariant
 * of another file, and this row is not the place to depend on it.
 *
 * `heldPeerIds` is what the caller actually holds. An empty list is not a
 * refusal to act: an instance holding no peers legitimately owns no rows.
 * The delete retires the ids, because a resume naming one must cold-join
 * rather than reconstruct itself back into a ghost, and takes the room row
 * with the last peer exactly as `deleteVoicePeer` does.
 */
export async function sweepOwnStaleVoicePeers(
  heldPeerIds: string[],
  options: { instanceId?: string; graceMs?: number } = {},
): Promise<{ peerId: string; channelId: string }[]> {
  const me = options.instanceId ?? INSTANCE_ID;
  const graceMs = options.graceMs ?? VOICE_OWN_ROW_GRACE_MS;
  // ONE STATEMENT FOR EVERY PEER THIS INSTANCE HOLDS, not one per peer:
  // `heldPeerIds` — however many seats this instance's whole in-process map
  // has right now — rides in as a single `uuid[]` parameter, so a tick with
  // sixty seated users still costs this call exactly one round trip.
  const result = await countedQuery<{ peer_id: string; channel_id: string }>(
    getPool(),
    "registry.sweepOwnStale",
    `WITH gone AS (
       DELETE FROM voice_peers p
        WHERE p.instance_id = $1
          AND p.orphaned_at IS NULL
          AND p.updated_at < NOW() - ($2::bigint * INTERVAL '1 millisecond')
          AND NOT (p.peer_id = ANY ($3::uuid[]))
        RETURNING p.peer_id, p.channel_id
     ),
     retired AS (
       INSERT INTO voice_retired_peers (peer_id)
       SELECT peer_id FROM gone
       ON CONFLICT (peer_id) DO UPDATE SET retired_at = NOW()
     ),
     unpinned AS (
       DELETE FROM voice_rooms r
        USING gone
        WHERE r.channel_id = gone.channel_id
          AND NOT EXISTS (
            SELECT 1 FROM voice_peers p
             WHERE p.channel_id = gone.channel_id
               AND p.peer_id <> ALL (SELECT peer_id FROM gone)
          )
     )
     SELECT peer_id, channel_id FROM gone`,
    [me, graceMs, heldPeerIds],
  );
  return result.rows.map((row) => ({
    peerId: row.peer_id,
    channelId: row.channel_id,
  }));
}

/**
 * Seats nobody has written to in `idleMs`, cluster-wide, and the age of the
 * oldest.
 *
 * The number that would have made this obvious months ago. A seat is written
 * on join, on every state change and on resume, so a row untouched for an
 * hour is either somebody who has genuinely sat silent in a call for an hour
 * or a seat with nobody behind it. Either way it is the number an operator
 * wants on the dashboard, and "it climbs and never comes down" is the shape
 * of the leak.
 */
export async function countIdleVoiceSeats(
  idleMs: number,
): Promise<{ seats: number; oldestIdleMinutes: number | null }> {
  const result = await getPool().query<{ n: string; oldest: string | null }>(
    `SELECT COUNT(*)::text AS n,
            MAX(EXTRACT(EPOCH FROM (NOW() - updated_at)) / 60)::text AS oldest
       FROM voice_peers
      WHERE updated_at < NOW() - ($1::bigint * INTERVAL '1 millisecond')`,
    [idleMs],
  );
  const row = result.rows[0];
  return {
    seats: Number(row?.n ?? 0),
    oldestIdleMinutes:
      row?.oldest == null ? null : Math.round(Number(row.oldest)),
  };
}

/** Socket gone, seat held (or the reverse on resume). */
export function markVoicePeerOrphaned(
  peerId: string,
  orphanedAt: Date | null,
): Promise<unknown> {
  if (isVoiceRegistryBatchEnabled()) {
    return track(enqueueVoicePeerOrphan(peerId, orphanedAt), "markOrphaned");
  }
  return track(
    countedQuery(
      getPool(),
      "registry.markOrphaned",
      `UPDATE voice_peers
          SET orphaned_at = $2, instance_id = $3, updated_at = NOW()
        WHERE peer_id = $1`,
      [peerId, orphanedAt, INSTANCE_ID],
    ),
    "markOrphaned",
  );
}

export async function getVoicePeerRow(
  peerId: string,
): Promise<VoicePeerRow | null> {
  const result = await getPool().query<VoicePeerDbRow>(
    `SELECT ${PEER_COLUMNS} FROM voice_peers WHERE peer_id = $1`,
    [peerId],
  );
  const row = result.rows[0];
  return row ? mapRow(row) : null;
}

export async function listVoicePeersForUser(
  userId: string,
): Promise<VoicePeerRow[]> {
  const result = await getPool().query<VoicePeerDbRow>(
    `SELECT ${PEER_COLUMNS} FROM voice_peers WHERE user_id = $1 ORDER BY joined_at`,
    [userId],
  );
  return result.rows.map(mapRow);
}

/**
 * Every seat these people hold, cluster-wide, one query. A ring asks it for
 * the few people it is ringing (`reviewRingBusy` in `ws/voice.ts`).
 */
export async function listVoiceSeatsOfUsers(
  userIds: readonly string[],
): Promise<{ peerId: string; userId: string; channelId: string }[]> {
  if (userIds.length === 0) {
    return [];
  }
  const result = await getPool().query<{
    peer_id: string;
    user_id: string;
    channel_id: string;
  }>(
    `SELECT peer_id, user_id, channel_id FROM voice_peers
      WHERE user_id = ANY($1::uuid[])`,
    [[...userIds]],
  );
  return result.rows.map((row) => ({
    peerId: row.peer_id,
    userId: row.user_id,
    channelId: row.channel_id,
  }));
}

export async function listVoicePeersInRoom(
  channelId: string,
): Promise<VoicePeerRow[]> {
  const result = await getPool().query<VoicePeerDbRow>(
    `SELECT ${PEER_COLUMNS} FROM voice_peers WHERE channel_id = $1 ORDER BY joined_at`,
    [channelId],
  );
  return result.rows.map(mapRow);
}

/**
 * Distinct occupants of several rooms at once, cluster-wide, one query.
 *
 * The idle-alone sweep (`sweepIdleAloneSeats`) used to call
 * `listVoicePeersInRoom` once per single-occupant room, every
 * `IDLE_ALONE_SWEEP_MS`: a busy instance with a thousand one-person rooms
 * meant a thousand round trips a tick. Every candidate channel goes in one
 * `WHERE channel_id = ANY($1)`, so the sweep costs one query regardless of
 * how many lone seats it is checking. A channel with nobody in
 * `voice_peers` at all (already emptied elsewhere) is simply absent from the
 * result — callers should read a missing key as zero, not as unknown.
 */
export async function countVoicePeerUsersByChannel(
  channelIds: readonly string[],
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (channelIds.length === 0) {
    return counts;
  }
  const result = await getPool().query<{
    channel_id: string;
    users: string;
  }>(
    `SELECT channel_id, COUNT(DISTINCT user_id)::text AS users
       FROM voice_peers
      WHERE channel_id = ANY($1)
      GROUP BY channel_id`,
    [channelIds],
  );
  for (const row of result.rows) {
    counts.set(row.channel_id, Number(row.users));
  }
  return counts;
}

/**
 * Every occupied room in the cluster, largest first. For the operator
 * snapshot.
 *
 * Joined against `voice_rooms` for `transport` and `openedAt` (its
 * `created_at`) so the dashboard's rooms table can say which media path a
 * room is on and how long it has been open without a second query per row —
 * one row per occupied room either way, since a room with peers always has
 * exactly one `voice_rooms` row.
 */
export async function listVoiceRoomOccupancy(): Promise<
  {
    voiceChannelId: string;
    participants: number;
    sharingScreen: number;
    transport: VoiceRoomTransport;
    openedAt: string;
  }[]
> {
  const result = await getPool().query<{
    channel_id: string;
    participants: string;
    sharing_screen: string;
    transport: VoiceRoomTransport;
    created_at: Date;
  }>(
    `SELECT p.channel_id,
            r.transport,
            r.created_at,
            COUNT(*)::text AS participants,
            COUNT(*) FILTER (WHERE p.sharing_screen)::text AS sharing_screen
       FROM voice_peers p
       JOIN voice_rooms r ON r.channel_id = p.channel_id
      GROUP BY p.channel_id, r.transport, r.created_at
      ORDER BY COUNT(*) DESC, p.channel_id`,
  );
  return result.rows.map((row) => ({
    voiceChannelId: row.channel_id,
    participants: Number(row.participants),
    sharingScreen: Number(row.sharing_screen),
    transport: row.transport,
    openedAt: row.created_at.toISOString(),
  }));
}

/**
 * Every occupied room in the cluster with the transport it is pinned to.
 *
 * The occupancy sampler's cluster-wide read (`services/voice-occupancy.ts`).
 * `listVoiceRoomOccupancy` above cannot answer this: it groups `voice_peers`
 * alone, and the media path lives on the room row. One row per occupied room,
 * so the caller does the arithmetic and the same aggregation is shared with
 * the single-process fallback.
 */
export async function listVoiceRoomsByTransport(): Promise<
  { voiceChannelId: string; transport: VoiceRoomTransport; participants: number }[]
> {
  const result = await getPool().query<{
    channel_id: string;
    transport: VoiceRoomTransport;
    participants: string;
  }>(
    `SELECT r.channel_id, r.transport, COUNT(p.peer_id)::text AS participants
       FROM voice_rooms r
       JOIN voice_peers p ON p.channel_id = r.channel_id
      GROUP BY r.channel_id, r.transport
      ORDER BY COUNT(p.peer_id) DESC, r.channel_id`,
  );
  return result.rows.map((row) => ({
    voiceChannelId: row.channel_id,
    transport: row.transport,
    participants: Number(row.participants),
  }));
}

// --- rosters ----------------------------------------------------------------
//
// What `broadcastRoster` and `sendAllVoiceRosters` read with the flag on.
// One query each, on the channel index; the room row rides along so the
// roster states the transport the room is pinned to even when this instance
// never pinned it.

/** A peer row as a roster reads it: with the moderator's mute on the person. */
export type VoiceRosterPeerRow = VoicePeerRow & {
  /** `voice_server_mutes` has a row for this (room, user): see `setVoiceServerMute`. */
  serverMuted: boolean;
  /**
   * `voice_raised_hands.raised_at` for this (room, user) as epoch
   * milliseconds, or null when the hand is down. The queue's ORDER, read off
   * the same row on every instance: see `setVoiceRaisedHand`.
   */
  handRaisedAt: number | null;
};

export interface VoiceRoomRoster {
  channelId: string;
  transport: VoiceRoomTransport;
  /** `voice_rooms.sfu_region`: the media box the room is pinned to, null for home. */
  region: string | null;
  /** The channel is a `watch_party` channel: priced flat, and kept on the home box. */
  watchParty: boolean;
  peers: VoiceRosterPeerRow[];
}

interface RosterDbRow extends VoicePeerDbRow {
  room_channel_id: string;
  transport: VoiceRoomTransport;
  sfu_region: string | null;
  room_channel_type: string | null;
  server_muted: boolean;
  hand_raised_at: Date | null;
}

const ROSTER_SELECT = `SELECT r.channel_id AS room_channel_id, r.transport, r.sfu_region, ch.type AS room_channel_type,
       p.peer_id, p.channel_id, p.user_id, p.instance_id, p.display_name,
       p.avatar_url, p.muted, p.deafened, p.sharing_screen, p.listening_music, p.camera_stream_id,
       p.screen_audio_stream_id, p.can_speak, p.can_stream, p.can_resume, p.orphaned_at,
       EXISTS (
         SELECT 1 FROM voice_server_mutes m
          WHERE m.channel_id = p.channel_id AND m.user_id = p.user_id
       ) AS server_muted,
       (
         SELECT h.raised_at FROM voice_raised_hands h
          WHERE h.channel_id = p.channel_id AND h.user_id = p.user_id
       ) AS hand_raised_at
  FROM voice_rooms r
  LEFT JOIN channels ch ON ch.id = r.channel_id
  LEFT JOIN voice_peers p ON p.channel_id = r.channel_id`;

function groupRosters(rows: RosterDbRow[]): VoiceRoomRoster[] {
  const byRoom = new Map<string, VoiceRoomRoster>();
  for (const row of rows) {
    let room = byRoom.get(row.room_channel_id);
    if (!room) {
      room = {
        channelId: row.room_channel_id,
        transport: row.transport,
        region: row.sfu_region ?? null,
        watchParty: isWatchPartyChannelType(row.room_channel_type ?? ""),
        peers: [],
      };
      byRoom.set(row.room_channel_id, room);
    }
    // A room row with no peers (the LEFT JOIN's null side) is still a room.
    if (row.peer_id) {
      room.peers.push({
        ...mapRow(row),
        serverMuted: row.server_muted,
        handRaisedAt: row.hand_raised_at
          ? row.hand_raised_at.getTime()
          : null,
      });
    }
  }
  return [...byRoom.values()];
}

/** One room's roster, or null when no room row exists (nobody is in it anywhere). */
export async function listVoiceRoster(
  channelId: string,
): Promise<VoiceRoomRoster | null> {
  const result = await countedQuery<RosterDbRow>(
    getPool(),
    "registry.listRoster",
    `${ROSTER_SELECT} WHERE r.channel_id = $1 ORDER BY p.joined_at`,
    [channelId],
  );
  return groupRosters(result.rows)[0] ?? null;
}

/** Every occupied room in the cluster, for the rosters a fresh socket is sent. */
export async function listVoiceRosters(
  options: { channelIds?: readonly string[] } = {},
): Promise<VoiceRoomRoster[]> {
  // `channelIds` narrows it to one server's rooms, for a socket whose account
  // just joined that server: the rest of the cluster is not read at all.
  const result = options.channelIds
    ? await countedQuery<RosterDbRow>(
        getPool(),
        "registry.listRostersIn",
        `${ROSTER_SELECT} WHERE r.channel_id = ANY($1::uuid[])
          ORDER BY r.channel_id, p.joined_at`,
        [options.channelIds],
      )
    : await countedQuery<RosterDbRow>(
        getPool(),
        "registry.listRosters",
        `${ROSTER_SELECT} ORDER BY r.channel_id, p.joined_at`,
      );
  return groupRosters(result.rows).filter((room) => room.peers.length > 0);
}

// --- moderator mutes --------------------------------------------------------
//
// The cluster's copy of `roomServerMutes` (ws/voice.ts): one row per (room,
// user) a moderator has muted for everyone. Written by the instance the
// moderation request landed on before it publishes `voice.serverMute`, read
// by a join (so a seat minted on any instance, or after a restart, comes back
// muted) and by every roster (`server_muted` above). The row cascades away
// with the room row, which is the in-process map's lifetime too.

/**
 * Set or clear the moderator's mute on one person in one room. Idempotent.
 * A room that has no row any more (everybody left while the request was in
 * flight) has nothing to mute: the insert fails its foreign key and is
 * treated as done, since the sanction's lifetime was the room's anyway.
 */
export function setVoiceServerMute(
  channelId: string,
  userId: string,
  muted: boolean,
): Promise<unknown> {
  const pool = getPool();
  const work = muted
    ? pool
        .query(
          `INSERT INTO voice_server_mutes (channel_id, user_id) VALUES ($1, $2)
           ON CONFLICT (channel_id, user_id) DO NOTHING`,
          [channelId, userId],
        )
        .catch((error: unknown) => {
          if ((error as { code?: string }).code === "23503") {
            return;
          }
          throw error;
        })
    : pool.query(
        `DELETE FROM voice_server_mutes WHERE channel_id = $1 AND user_id = $2`,
        [channelId, userId],
      );
  return track(work, "serverMute");
}

/** Whether a moderator's mute stands on this person in this room, per the rows. */
export async function isVoiceServerMuted(
  channelId: string,
  userId: string,
): Promise<boolean> {
  const result = await getPool().query(
    `SELECT 1 FROM voice_server_mutes WHERE channel_id = $1 AND user_id = $2`,
    [channelId, userId],
  );
  return (result.rowCount ?? 0) > 0;
}

// --- raised hands -----------------------------------------------------------
//
// The cluster's copy of `roomRaisedHands` (ws/voice.ts): one row per (room,
// person) whose hand is up, carrying the instant it went up. Written by the
// instance the raise landed on before it publishes `voice.raisedHand`, read
// by a join (so a seat minted anywhere comes back holding its place) and by
// every roster (`hand_raised_at` above). The row cascades away with the room.

/**
 * Put one person's hand up, or take it down. Returns the instant the hand is
 * standing at, in epoch milliseconds, or null when it is down.
 *
 * IDEMPOTENT, AND THE FIRST RAISE IS THE ONE THAT COUNTS. `DO NOTHING` on
 * conflict, then the row is read back, so a client that sends `raised: true`
 * twice (a resend, a redeclaration after a reconnect) keeps the place it
 * already had instead of going to the back of its own queue.
 *
 * A room that has no row any more (everybody left while the request was in
 * flight) has nothing to raise a hand in: the insert fails its foreign key
 * and is treated as a hand that is down, since the queue's lifetime was the
 * room's anyway.
 */
export async function setVoiceRaisedHand(
  channelId: string,
  userId: string,
  raised: boolean,
): Promise<number | null> {
  const pool = getPool();
  if (!raised) {
    await track(
      pool.query(
        `DELETE FROM voice_raised_hands WHERE channel_id = $1 AND user_id = $2`,
        [channelId, userId],
      ),
      "raisedHand",
    );
    return null;
  }
  const work = pool
    .query<{ raised_at: Date }>(
      `INSERT INTO voice_raised_hands (channel_id, user_id) VALUES ($1, $2)
       ON CONFLICT (channel_id, user_id) DO NOTHING`,
      [channelId, userId],
    )
    .then(() =>
      pool.query<{ raised_at: Date }>(
        `SELECT raised_at FROM voice_raised_hands
          WHERE channel_id = $1 AND user_id = $2`,
        [channelId, userId],
      ),
    )
    .catch((error: unknown) => {
      if ((error as { code?: string }).code === "23503") {
        return null;
      }
      throw error;
    });
  const result = await track(work, "raisedHand");
  const row = result && "rows" in result ? result.rows[0] : undefined;
  return row ? row.raised_at.getTime() : null;
}

/**
 * When this person's hand went up in this room per the rows, or null.
 *
 * Read on the way into a room, so a seat minted on any instance (or after a
 * restart emptied the map) comes back holding the place the queue already
 * gave it.
 */
export async function getVoiceRaisedHand(
  channelId: string,
  userId: string,
): Promise<number | null> {
  const result = await getPool().query<{ raised_at: Date }>(
    `SELECT raised_at FROM voice_raised_hands
      WHERE channel_id = $1 AND user_id = $2`,
    [channelId, userId],
  );
  const row = result.rows[0];
  return row ? row.raised_at.getTime() : null;
}

/** Everybody whose hand is up in this room per the rows (a moderator's "lower all"). */
export async function listVoiceRaisedHandUserIds(
  channelId: string,
): Promise<string[]> {
  const result = await getPool().query<{ user_id: string }>(
    `SELECT user_id FROM voice_raised_hands
      WHERE channel_id = $1 ORDER BY raised_at, user_id`,
    [channelId],
  );
  return result.rows.map((row) => row.user_id);
}

// --- watch party ------------------------------------------------------------
//
// `voice_rooms.watch_party` is the room's party with the flag on; the map in
// `ws/watch-party.ts` becomes a per-instance cache of it. The contract's own
// ordering (higher `rev` wins, ties break on `actorId`) is the WHERE clause,
// so the write is the coalescing point across instances: a row not updated
// is a write that lost, and the caller hands the loser what the row holds.

export type WatchPartyPersist =
  | { kind: "updated" }
  | { kind: "stale"; held: WatchPartyState | null }
  /** No room row: the room emptied under the writer. Nothing to hold. */
  | { kind: "missing" };

export async function persistWatchParty(
  channelId: string,
  state: WatchPartyState | null,
): Promise<WatchPartyPersist> {
  const pool = getPool();
  if (state === null) {
    // A teardown is structural and last-wins, exactly as in memory: the held
    // state is forgotten and the clock restarts, so the next party's first
    // write (rev 1 from a client that has heard nothing) is not refused.
    const result = await pool.query(
      `UPDATE voice_rooms SET watch_party = NULL, watch_party_rev = 0
        WHERE channel_id = $1`,
      [channelId],
    );
    return (result.rowCount ?? 0) > 0
      ? { kind: "updated" }
      : { kind: "missing" };
  }
  const result = await pool.query(
    `UPDATE voice_rooms
        SET watch_party = $2::jsonb, watch_party_rev = $3
      WHERE channel_id = $1
        AND (watch_party_rev < $3
             OR (watch_party_rev = $3 AND (watch_party->>'actorId') <= $4))`,
    [channelId, JSON.stringify(state), state.rev, state.actorId],
  );
  if ((result.rowCount ?? 0) > 0) {
    return { kind: "updated" };
  }
  const held = await readWatchParty(channelId);
  if (held === undefined) {
    return { kind: "missing" };
  }
  return { kind: "stale", held };
}

/** The row's party: null when the room has none, undefined when there is no room. */
export async function readWatchParty(
  channelId: string,
): Promise<WatchPartyState | null | undefined> {
  const result = await getPool().query<{
    watch_party: WatchPartyState | null;
  }>(`SELECT watch_party FROM voice_rooms WHERE channel_id = $1`, [channelId]);
  if (result.rows.length === 0) {
    return undefined;
  }
  return result.rows[0]?.watch_party ?? null;
}

/**
 * Forget a room's party once nobody is in it anywhere. Normally moot, since
 * the last peer's delete takes the room row with it; this covers the row the
 * concurrent-last-leave race in `deleteVoicePeer` can leave behind, so the
 * next call in the channel does not inherit a film nobody is watching.
 */
export function clearWatchPartyIfEmpty(channelId: string): Promise<unknown> {
  if (isVoiceRegistryBatchEnabled()) {
    return track(enqueueVoiceWatchPartyTidy(channelId), "clearWatchParty");
  }
  return track(
    countedQuery(
      getPool(),
      "registry.clearWatchParty",
      `UPDATE voice_rooms r
          SET watch_party = NULL, watch_party_rev = 0
        WHERE r.channel_id = $1
          AND r.watch_party IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM voice_peers p WHERE p.channel_id = r.channel_id)`,
      [channelId],
    ),
    "clearWatchParty",
  );
}

// --- music queue ------------------------------------------------------------
//
// The watch party's twin, column for column and rule for rule: `music` /
// `music_rev` on the room row are the queue with the flag on, the map in
// `ws/music.ts` becomes a per-instance cache of it, and the contract's own
// ordering (higher `rev` wins, ties break on `actorId`) is the WHERE clause,
// so the write is the coalescing point across instances. Kept a separate pair
// of columns rather than folded into the party's: a room can be watching a
// film and playing nothing, or the other way round, and one `rev` shared
// between two independent logical clocks would have each write refusing the
// other's.

export type MusicPersist =
  | { kind: "updated" }
  /**
   * The row won. `held` is its queue and `anchor` is the clock stored
   * beside that queue, because the caller adopts both or neither: a
   * winner's queue under this instance's older clock clamps every honest
   * sample back and then wins the row with the rolled-back reading.
   */
  | {
      kind: "stale";
      held: MusicState | null;
      anchor: { positionMs: number; at: number } | null;
    }
  /** No room row: the room emptied under the writer. Nothing to hold. */
  | { kind: "missing" };

export async function persistMusic(
  channelId: string,
  state: MusicState | null,
  /**
   * The room's own clock, when this write set it. Carried beside the state
   * so the other instance clamps against the same anchor instead of
   * inventing one from a sample it did not see accepted.
   */
  anchor?: { positionMs: number; at: number } | null,
): Promise<MusicPersist> {
  const pool = getPool();
  if (state === null) {
    // A teardown is structural and last-wins, exactly as in memory: the held
    // queue is forgotten and the clock restarts, so the next queue's first
    // write (rev 1 from a client that has heard nothing) is not refused.
    const result = await pool.query(
      `UPDATE voice_rooms
          SET music = NULL, music_rev = 0,
              music_anchor_ms = NULL, music_anchor_at = NULL
        WHERE channel_id = $1`,
      [channelId],
    );
    return (result.rowCount ?? 0) > 0
      ? { kind: "updated" }
      : { kind: "missing" };
  }
  const result = await pool.query(
    `UPDATE voice_rooms
        SET music = $2::jsonb, music_rev = $3,
            music_anchor_ms = COALESCE($5::bigint, music_anchor_ms),
            music_anchor_at = CASE
              WHEN $5::bigint IS NULL THEN music_anchor_at
              ELSE to_timestamp($6::double precision / 1000.0)
            END
      WHERE channel_id = $1
        AND (music_rev < $3
             OR (music_rev = $3 AND (music->>'actorId') <= $4))`,
    [
      channelId,
      JSON.stringify(state),
      state.rev,
      state.actorId,
      anchor ? anchor.positionMs : null,
      anchor ? anchor.at : null,
    ],
  );
  if ((result.rowCount ?? 0) > 0) {
    return { kind: "updated" };
  }
  const row = await readMusicWithAnchor(channelId);
  if (row === undefined) {
    return { kind: "missing" };
  }
  return { kind: "stale", held: row.state, anchor: row.anchor };
}

/** The row's queue: null when the room has none, undefined when there is no room. */
export async function readMusic(
  channelId: string,
): Promise<MusicState | null | undefined> {
  return (await readMusicWithAnchor(channelId))?.state;
}

export interface MusicRow {
  state: MusicState | null;
  /** Null while no trusted write has set the room's clock yet. */
  anchor: { positionMs: number; at: number } | null;
}

/** The queue and the room's clock in one read, or undefined with no room. */
export async function readMusicWithAnchor(
  channelId: string,
): Promise<MusicRow | undefined> {
  const result = await getPool().query<{
    music: unknown;
    music_anchor_ms: string | null;
    music_anchor_at: Date | null;
  }>(
    `SELECT music, music_anchor_ms, music_anchor_at
       FROM voice_rooms WHERE channel_id = $1`,
    [channelId],
  );
  if (result.rows.length === 0) {
    return undefined;
  }
  const row = result.rows[0];
  const raw = row?.music ?? null;
  const parsed = raw === null ? null : musicStateSchema.safeParse(raw);
  const anchor =
    row?.music_anchor_ms != null && row.music_anchor_at != null
      ? {
          positionMs: Number(row.music_anchor_ms),
          at: row.music_anchor_at.getTime(),
        }
      : null;
  return {
    state: parsed === null ? null : parsed.success ? parsed.data : null,
    anchor,
  };
}

/**
 * Forget a room's queue once nobody is in it anywhere. The same safety net as
 * `clearWatchPartyIfEmpty`, for the same race: the last peer's delete normally
 * takes the room row (and the queue with it), and this covers the row the
 * concurrent-last-leave race in `deleteVoicePeer` can leave behind, so the
 * next call in the channel does not inherit a playlist nobody put on.
 */
export function clearMusicIfEmpty(channelId: string): Promise<boolean> {
  return track(
    getPool().query(
      // The clock goes with the queue, as it does in `persistMusic`'s own
      // teardown: a row left holding an anchor for a room that no longer
      // has music plants an entry in the next instance that reads it.
      `UPDATE voice_rooms r
          SET music = NULL, music_rev = 0,
              music_anchor_ms = NULL, music_anchor_at = NULL
        WHERE r.channel_id = $1
          AND r.music IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM voice_peers p WHERE p.channel_id = r.channel_id)`,
      [channelId],
    ),
    "clearMusic",
  ).then((result) => (result?.rowCount ?? 0) > 0);
}

// --- adopt ------------------------------------------------------------------

export interface VoicePeerAdoption {
  /** The row as it now stands: this instance's, no longer orphaned. */
  row: VoicePeerRow;
  /** Who held it before, and whether their lease was still good. */
  previousInstanceId: string;
  previousOrphanedAt: Date | null;
  previousOwnerAlive: boolean;
}

/**
 * Take over a peer row held by another instance: the third resume plan
 * (`docs/plans/MULTI_INSTANCE_VOICE.md` 5.2). One conditional UPDATE, so a
 * row that was deleted or re-owned in the meantime is a null, never a seat
 * stolen back. The proof of ownership is the caller's (the resume HMAC);
 * the `user_id` / `channel_id` clauses only make a forged claim a no-op.
 *
 * The previous owner's liveness rides along so the caller can log which
 * case it was; the treatment is the same either way (adopt, publish
 * `voice.room adopted` so the old owner drops its local entry without a
 * `peer-left`). A dead owner is simply one that is not listening.
 */
export async function adoptVoicePeer(
  peerId: string,
  userId: string,
  channelId: string,
  ttlMs = INSTANCE_TTL_MS,
): Promise<VoicePeerAdoption | null> {
  const result = await getPool().query<
    VoicePeerDbRow & {
      previous_instance_id: string;
      previous_orphaned_at: Date | null;
      previous_owner_alive: boolean;
    }
  >(
    `WITH before AS (
       SELECT p.peer_id, p.instance_id, p.orphaned_at,
              EXISTS (
                SELECT 1 FROM voice_instances i
                 WHERE i.instance_id = p.instance_id
                   AND i.heartbeat_at > NOW() - ($5::bigint * INTERVAL '1 millisecond')
              ) AS owner_alive
         FROM voice_peers p
        WHERE p.peer_id = $1 AND p.user_id = $2 AND p.channel_id = $3
          FOR UPDATE
     )
     UPDATE voice_peers p
        SET instance_id = $4, orphaned_at = NULL, updated_at = NOW()
       FROM before
      WHERE p.peer_id = before.peer_id
      RETURNING ${PEER_COLUMNS_OF_P},
                before.instance_id AS previous_instance_id,
                before.orphaned_at AS previous_orphaned_at,
                before.owner_alive AS previous_owner_alive`,
    [peerId, userId, channelId, INSTANCE_ID, ttlMs],
  );
  const row = result.rows[0];
  if (!row) {
    return null;
  }
  return {
    row: mapRow(row),
    previousInstanceId: row.previous_instance_id,
    previousOrphanedAt: row.previous_orphaned_at,
    previousOwnerAlive: row.previous_owner_alive,
  };
}

// --- reconcile --------------------------------------------------------------

export interface VoiceReconcileResult {
  /** Rows whose instance's lease expired this pass: seat held, socket gone. */
  orphaned: { peerId: string; channelId: string }[];
  /** Orphans of a dead instance past the resume window: gone, and retired. */
  removed: { peerId: string; channelId: string }[];
  /** Room rows with no peer row left. */
  roomsSwept: number;
  /** Lease rows of dead instances, dropped once their peers were orphaned. */
  instancesSwept: number;
}

/**
 * The instance lease's consequences. Every instance runs this after its own
 * heartbeat, and every statement is written so two instances running it in
 * the same second do no harm: each row is orphaned once (the `IS NULL`
 * guard), deleted once (`RETURNING` names the deleter), and the room sweep
 * and the retired sweep are plain idempotent deletes.
 *
 * A dead instance is one whose heartbeat is older than `ttlMs`, or one with
 * no lease row at all (a clean shutdown withdraws its row, and any peer row
 * it left behind is an orphan its own close handlers already stamped). This
 * instance's own rows are never touched: it is alive by definition, and its
 * own orphan timers are the authority on its own seats.
 *
 * `orphaned_at` is set to the dead lease's last heartbeat, not to now, so the
 * resume window is measured from the moment the instance stopped answering:
 * a client that comes back within `VOICE_RESUME_TTL_MS` of its machine dying
 * keeps its seat, one that does not is cleaned up by whoever is alive.
 *
 * Room rows are swept only once they are older than `roomGraceMs`, so a
 * room another instance pinned a moment ago and is about to write its first
 * peer into is left alone (`writePeer` re-asserts the row anyway).
 */
export async function reconcileVoiceRegistry(options: {
  instanceId?: string;
  ttlMs?: number;
  resumeTtlMs?: number;
  roomGraceMs?: number;
} = {}): Promise<VoiceReconcileResult> {
  const me = options.instanceId ?? INSTANCE_ID;
  const ttlMs = options.ttlMs ?? INSTANCE_TTL_MS;
  const resumeTtlMs = options.resumeTtlMs ?? VOICE_RESUME_TTL_MS;
  const roomGraceMs = options.roomGraceMs ?? 30_000;
  const pool = getPool();

  const orphaned = await countedQuery<{ peer_id: string; channel_id: string }>(
    pool,
    "registry.reconcileOrphan",
    `UPDATE voice_peers p
        SET orphaned_at = COALESCE(i.heartbeat_at, NOW()), updated_at = NOW()
       FROM voice_peers q
       LEFT JOIN voice_instances i ON i.instance_id = q.instance_id
      WHERE q.peer_id = p.peer_id
        AND p.orphaned_at IS NULL
        AND p.instance_id <> $1
        AND (i.instance_id IS NULL
             OR i.heartbeat_at < NOW() - ($2::bigint * INTERVAL '1 millisecond'))
      RETURNING p.peer_id, p.channel_id`,
    [me, ttlMs],
  );

  // Delete, retire and unpin in one statement, so a resume racing this
  // pass either adopts the row (and the delete sees nothing) or finds it
  // gone *and* retired (and cold-joins). The room row goes with the last
  // peer exactly as in `deleteVoicePeer`.
  const removed = await countedQuery<{ peer_id: string; channel_id: string }>(
    pool,
    "registry.reconcileRemove",
    `WITH gone AS (
       DELETE FROM voice_peers p
        USING voice_peers q
        LEFT JOIN voice_instances i ON i.instance_id = q.instance_id
        WHERE q.peer_id = p.peer_id
          AND p.instance_id <> $1
          AND p.orphaned_at IS NOT NULL
          AND p.orphaned_at < NOW() - ($3::bigint * INTERVAL '1 millisecond')
          AND (i.instance_id IS NULL
               OR i.heartbeat_at < NOW() - ($2::bigint * INTERVAL '1 millisecond'))
        RETURNING p.peer_id, p.channel_id
     ),
     retired AS (
       INSERT INTO voice_retired_peers (peer_id)
       SELECT peer_id FROM gone
       ON CONFLICT (peer_id) DO UPDATE SET retired_at = NOW()
     ),
     unpinned AS (
       DELETE FROM voice_rooms r
        USING gone
        WHERE r.channel_id = gone.channel_id
          AND NOT EXISTS (
            SELECT 1 FROM voice_peers p
             WHERE p.channel_id = gone.channel_id
               AND p.peer_id <> ALL (SELECT peer_id FROM gone)
          )
     )
     SELECT peer_id, channel_id FROM gone`,
    [me, ttlMs, resumeTtlMs],
  );

  const rooms = await countedQuery(
    pool,
    "registry.reconcileRooms",
    `DELETE FROM voice_rooms r
      WHERE r.created_at < NOW() - ($1::bigint * INTERVAL '1 millisecond')
        AND NOT EXISTS (SELECT 1 FROM voice_peers p WHERE p.channel_id = r.channel_id)`,
    [roomGraceMs],
  );

  // After the orphaning above, which is what needed the dead lease's
  // timestamp. Its peers are stamped; the lease itself is noise now.
  const instances = await countedQuery(
    pool,
    "registry.reconcileInstances",
    `DELETE FROM voice_instances
      WHERE instance_id <> $1
        AND heartbeat_at < NOW() - ($2::bigint * INTERVAL '1 millisecond')`,
    [me, ttlMs],
  );

  await sweepRetiredVoicePeerIds();

  const asPeer = (row: { peer_id: string; channel_id: string }) => ({
    peerId: row.peer_id,
    channelId: row.channel_id,
  });
  return {
    orphaned: orphaned.rows.map(asPeer),
    removed: removed.rows.map(asPeer),
    roomsSwept: rooms.rowCount ?? 0,
    instancesSwept: instances.rowCount ?? 0,
  };
}

// --- retired ids ------------------------------------------------------------

/** Block reconstruct of a hung-up id cluster-wide for the token's life. */
export function retireVoicePeerId(peerId: string): Promise<unknown> {
  if (isVoiceRegistryBatchEnabled()) {
    return track(enqueueVoicePeerRetire(peerId), "retirePeer");
  }
  return track(
    countedQuery(
      getPool(),
      "registry.retirePeer",
      `INSERT INTO voice_retired_peers (peer_id) VALUES ($1)
       ON CONFLICT (peer_id) DO UPDATE SET retired_at = NOW()`,
      [peerId],
    ).catch((error: unknown) => {
      keepUnsavedRetirement(peerId);
      throw error;
    }),
    "retirePeer",
  );
}

export async function isVoicePeerRetired(peerId: string): Promise<boolean> {
  if (isRetirementUnsaved(peerId)) {
    return true;
  }
  const result = await getPool().query(
    `SELECT 1 FROM voice_retired_peers
      WHERE peer_id = $1
        AND retired_at > NOW() - ($2::bigint * INTERVAL '1 millisecond')`,
    [peerId, VOICE_RESUME_TOKEN_TTL_MS],
  );
  return (result.rowCount ?? 0) > 0;
}

/** Retired ids older than the token TTL can never be replayed; drop them. */
export async function sweepRetiredVoicePeerIds(): Promise<void> {
  await getPool().query(
    `DELETE FROM voice_retired_peers
      WHERE retired_at < NOW() - ($1::bigint * INTERVAL '1 millisecond')`,
    [VOICE_RESUME_TOKEN_TTL_MS],
  );
}

// --- instances --------------------------------------------------------------

export async function heartbeatVoiceInstance(
  instanceId = INSTANCE_ID,
  configHash = voiceConfigHash(),
): Promise<void> {
  // ONE ROW PER INSTANCE PER TICK, ALREADY — not one per seated peer. This is
  // the whole of what "the instance is alive" costs, however many peers it
  // holds; `reconcileVoiceRegistry` below is what spends that lease, and it
  // too batches across every peer a dead instance owned in one statement
  // rather than looping.
  //
  // The snapshot rides along in the SAME statement. It is what the dashboard
  // sums to answer "how big is the service", and putting it here rather than
  // in a timer of its own is the point: no extra round trip, and a row can
  // never claim to be alive while carrying numbers from a different minute.
  const snapshot = currentInstanceSnapshot();
  const live = await countedQuery<{ live: string }>(
    getPool(),
    "registry.instanceHeartbeat",
    `WITH beat AS (
       INSERT INTO voice_instances (instance_id, config_hash, heartbeat_at, snapshot)
       VALUES ($1, $2, NOW(), $3::jsonb)
       ON CONFLICT (instance_id) DO UPDATE
         SET config_hash = EXCLUDED.config_hash,
             heartbeat_at = NOW(),
             snapshot = EXCLUDED.snapshot
       RETURNING 1
     )
     SELECT COUNT(*)::text AS live FROM voice_instances
      WHERE heartbeat_at > NOW() - ($4::bigint * INTERVAL '1 millisecond')`,
    [instanceId, configHash, snapshot ? JSON.stringify(snapshot) : null, INSTANCE_TTL_MS],
  );
  // The count is one statement older than the beat it rode with (the CTE and
  // the SELECT share a snapshot, so this instance's own first beat is not in
  // it) — which is why the floor is 1 rather than the raw number. It feeds
  // the divided-capacity limiters, where being one low for 15 seconds after a
  // deploy costs a little extra fan-out and nothing else.
  noteLiveInstanceCount(Number(live.rows[0]?.live ?? 0) || 1);
}

export interface ClusterSnapshot {
  /** Instances whose lease is still live, this one included. */
  instances: number;
  /** Of those, how many wrote a snapshot the last time they beat. */
  reporting: number;
  /**
   * Age of the OLDEST contributing heartbeat, in seconds. Measured from the
   * rows, never assumed from the TTL: immediately after a beat every row is
   * seconds old, and reporting the worst case there would make a fresh sum
   * look stale enough to distrust.
   */
  maxStalenessSeconds: number;
  sockets: number;
  compressedSockets: number;
  voiceParticipants: number;
  hlsSessions: number;
  poolBusy: number;
  poolMax: number;
  /** Distinct `APP_VERSION` values across live instances: >1 is a half-deploy. */
  versions: string[];
}

/**
 * The cluster's live counters, summed over the instances whose lease has not
 * expired. A row with no snapshot (an instance that has not beaten since the
 * column was added, or the worker, which holds no sockets) contributes
 * nothing but is still counted in `instances`, so `reporting` is what says
 * whether the sums can be trusted.
 */
export async function readClusterSnapshot(
  ttlMs = INSTANCE_TTL_MS,
): Promise<ClusterSnapshot> {
  const result = await getPool().query<{
    instance_id: string;
    snapshot: InstanceSnapshot | null;
    age_seconds: string;
  }>(
    `SELECT instance_id, snapshot,
            EXTRACT(EPOCH FROM (NOW() - heartbeat_at))::text AS age_seconds
       FROM voice_instances
      WHERE heartbeat_at > NOW() - ($1::bigint * INTERVAL '1 millisecond')`,
    [ttlMs],
  );
  const totals: ClusterSnapshot = {
    instances: result.rows.length,
    maxStalenessSeconds: 0,
    reporting: 0,
    sockets: 0,
    compressedSockets: 0,
    voiceParticipants: 0,
    hlsSessions: 0,
    poolBusy: 0,
    poolMax: 0,
    versions: [],
  };
  const versions = new Set<string>();
  for (const row of result.rows) {
    const snap = row.snapshot;
    if (!snap) {
      continue;
    }
    totals.reporting += 1;
    const age = Math.max(0, Math.round(Number(row.age_seconds) || 0));
    if (age > totals.maxStalenessSeconds) {
      totals.maxStalenessSeconds = age;
    }
    totals.sockets += Number(snap.sockets) || 0;
    totals.compressedSockets += Number(snap.compressedSockets) || 0;
    totals.voiceParticipants += Number(snap.voiceParticipants) || 0;
    totals.hlsSessions += Number(snap.hlsSessions) || 0;
    totals.poolBusy += Number(snap.poolBusy) || 0;
    totals.poolMax += Number(snap.poolMax) || 0;
    if (snap.version) {
      versions.add(snap.version);
    }
  }
  totals.versions = [...versions].sort();
  return totals;
}

/**
 * Drop leases nobody is renewing.
 *
 * `reconcileVoiceRegistry` already does this as part of spending a dead
 * instance's peers, and that is the only caller that matters when the
 * registry is on. This one exists for the staged configuration where
 * `CLUSTER_BUS` is on and `VOICE_REGISTRY` is off: there are instance rows
 * (the topology the divided limiters and the dashboard read) and no reconcile
 * to age them out, so the heartbeat sweeps its own table.
 */
export async function sweepDeadVoiceInstances(
  ttlMs = INSTANCE_TTL_MS,
): Promise<number> {
  const result = await getPool().query(
    `DELETE FROM voice_instances
      WHERE instance_id <> $1
        AND heartbeat_at < NOW() - ($2::bigint * INTERVAL '1 millisecond')`,
    [INSTANCE_ID, ttlMs],
  );
  return result.rowCount ?? 0;
}

export async function withdrawVoiceInstance(
  instanceId = INSTANCE_ID,
): Promise<void> {
  await getPool().query(`DELETE FROM voice_instances WHERE instance_id = $1`, [
    instanceId,
  ]);
}

/** Instances whose heartbeat is within the TTL. */
export async function listLiveVoiceInstances(
  ttlMs = INSTANCE_TTL_MS,
): Promise<{ instanceId: string; configHash: string; heartbeatAt: Date }[]> {
  const result = await getPool().query<{
    instance_id: string;
    config_hash: string;
    heartbeat_at: Date;
  }>(
    `SELECT instance_id, config_hash, heartbeat_at
       FROM voice_instances
      WHERE heartbeat_at > NOW() - ($1::bigint * INTERVAL '1 millisecond')
      ORDER BY heartbeat_at DESC`,
    [ttlMs],
  );
  return result.rows.map((row) => ({
    instanceId: row.instance_id,
    configHash: row.config_hash,
    heartbeatAt: row.heartbeat_at,
  }));
}

/**
 * A LEASE THAT WENT STALE WHILE *WE* COULD NOT SEE THE DATABASE PROVES NOTHING.
 *
 * `reconcileVoiceRegistry` reads "this instance's heartbeat is older than
 * `INSTANCE_TTL_MS`" as "it is dead", and orphans, then deletes and retires,
 * every seat it holds. That is right when one machine crashed. It is wrong
 * after a database outage both machines sat through, which is what
 * 2026-09-23 21:42:46Z to 21:43:47Z was: nobody could beat for 61 s, so on
 * recovery every OTHER instance's lease is 60 to 100 s old, and whichever
 * machine beats first would treat its live twin as a corpse. It would send
 * `peer-left` for every seat over there to its own clients, which tears down
 * the mesh legs that cross machines while the far side never hears of it,
 * and delete the rows, so rosters built from them drop those people.
 *
 * So after this instance's own heartbeat has failed, the other leases are
 * not evidence of anything until this instance has been beating again for a
 * full `INSTANCE_TTL_MS`: every live instance beats every
 * `INSTANCE_HEARTBEAT_MS`, so a twin that shared the outage has refreshed its
 * lease well inside that window, and one that is genuinely gone is still
 * reconciled, one TTL later than it would have been. The seats it held are
 * no worse off: they were already waiting out the same outage.
 */
let ownBeatFailedAt: number | null = null;
let ownBeatRecoveredAt: number | null = null;
let ownBeatRecoveryPending = false;

function noteOwnHeartbeat(ok: boolean, now = Date.now()): void {
  if (!ok) {
    ownBeatFailedAt = now;
    ownBeatRecoveredAt = null;
    return;
  }
  if (ownBeatFailedAt !== null && ownBeatRecoveredAt === null) {
    ownBeatRecoveredAt = now;
    ownBeatRecoveryPending = true;
  }
}

/** Whether another instance's stale lease can be believed right now. */
export function otherLeasesTrustworthy(
  now = Date.now(),
  ttlMs = INSTANCE_TTL_MS,
): boolean {
  if (ownBeatFailedAt === null) {
    return true;
  }
  if (ownBeatRecoveredAt === null) {
    // Still failing: whatever the rows say, we are the ones who cannot see.
    return false;
  }
  return now - ownBeatRecoveredAt >= ttlMs;
}

/**
 * True exactly once after this instance's heartbeat comes back from a
 * failure: the moment to re-assert every seat it holds, because writes made
 * during the outage were dropped (`track` logs and moves on, nothing
 * replays them) and a stray `orphaned_at` from another instance's pass would
 * otherwise sit on a live row until that seat next changes state.
 */
export function consumeOwnHeartbeatRecovery(): boolean {
  if (!ownBeatRecoveryPending) {
    return false;
  }
  ownBeatRecoveryPending = false;
  return true;
}

/** Test hook. */
export function resetOwnHeartbeatStateForTests(): void {
  ownBeatFailedAt = null;
  ownBeatRecoveredAt = null;
  ownBeatRecoveryPending = false;
}

/** Test hook: drive the recovery state without a heartbeat loop. */
export function noteOwnHeartbeatForTests(ok: boolean, now: number): void {
  noteOwnHeartbeat(ok, now);
}

/**
 * Announce this instance every `INSTANCE_HEARTBEAT_MS`, then run `afterBeat`
 * (the reconcile in `ws/voice.ts`, which also sweeps expired retired ids).
 * The beat comes first so this instance is never dead by its own clock when
 * the reconcile reads the leases. Returns a stop function that withdraws
 * the row, so a clean shutdown is not mistaken for a crash for the next 45
 * seconds. One beat at a time: a slow database must not stack them.
 */
export function startVoiceInstanceHeartbeat(
  intervalMs = INSTANCE_HEARTBEAT_MS,
  afterBeat: () => Promise<unknown> = sweepRetiredVoicePeerIds,
): () => Promise<void> {
  let running: Promise<void> | null = null;
  const beat = () => {
    if (running) {
      return running;
    }
    running = heartbeatVoiceInstance()
      .then(
        () => {
          noteOwnHeartbeat(true);
        },
        (error: unknown) => {
          noteOwnHeartbeat(false);
          throw error;
        },
      )
      .then(() => afterBeat())
      .then(
        () => undefined,
        (error: unknown) => {
          logEvent("voice.heartbeatFailed", {
            error: error instanceof Error ? error.message : String(error),
          });
        },
      )
      .finally(() => {
        running = null;
      });
    return running;
  };
  void beat();
  const timer = setInterval(() => {
    void beat();
  }, intervalMs);
  timer.unref?.();
  return async () => {
    clearInterval(timer);
    await running?.catch(() => {});
    // Anything the coalescer is still holding goes out BEFORE the lease is
    // withdrawn. A deploy drains sockets in batches, so the last hundred
    // milliseconds of a shutdown are mostly leaves, and a window's worth of
    // them queued at the moment the process exits would be rows nobody
    // deletes until the reconcile spends the whole resume window on them.
    // A no-op with `VOICE_REGISTRY_BATCH` off: the queue is always empty.
    await flushVoiceRegistryBatch().catch(() => {});
    await withdrawVoiceInstance().catch(() => {});
  };
}

// --- SFU re-sweep claims (M4) ------------------------------------------------
//
// `voice/admin.ts` re-runs an SFU eviction every few seconds for the token
// TTL, because a self-hosted LiveKit admits a removed participant again on
// the token they already hold. With one process that was a `setInterval`
// per key. With two, both would sweep the same room, and a deploy inside
// the window used to drop the remaining sweeps. So the sweep is a row, and
// a tick on any instance claims what is unclaimed: `UPDATE ... WHERE
// claimed_until < NOW() ... RETURNING *` is the whole election. At most one
// sweeper per key per claim window, no leader, and a row outlives the
// process that wrote it.

/** Cleared and re-set on every claim; slightly shorter than the tick so a stalled sweeper hands over within one interval. */
export const RESWEEP_CLAIM_MS = 4_000;

export interface VoiceResweepRow {
  key: string;
  scope: unknown;
  evictedAt: Date;
  until: Date;
}

/**
 * Register (or restart) a re-sweep. A second eviction under the same key
 * replaces the scope and pushes `until` out, exactly as the in-process timer
 * restarted its window. The writer has just run the first pass itself, so
 * the row starts claimed for one window: nobody else re-sweeps a room that
 * was swept a moment ago.
 */
export async function upsertVoiceResweep(
  key: string,
  scope: unknown,
  evictedAt: Date,
  until: Date,
): Promise<void> {
  await getPool().query(
    `INSERT INTO voice_resweeps (key, scope, evicted_at, until, claimed_until)
     VALUES ($1, $2::jsonb, $3, $4, NOW() + ($5::bigint * INTERVAL '1 millisecond'))
     ON CONFLICT (key) DO UPDATE
       SET scope = EXCLUDED.scope,
           evicted_at = EXCLUDED.evicted_at,
           until = EXCLUDED.until,
           claimed_until = EXCLUDED.claimed_until`,
    [key, JSON.stringify(scope), evictedAt, until, RESWEEP_CLAIM_MS],
  );
}

/**
 * One tick: delete what has expired, then claim every live row nobody holds.
 * The rows returned are this instance's to sweep, once, now. Two instances
 * ticking in the same instant cannot both get a row: the `UPDATE` takes the
 * row lock, and the second one re-evaluates `claimed_until < NOW()` against
 * the first one's write and skips it.
 */
export async function claimVoiceResweeps(): Promise<VoiceResweepRow[]> {
  const pool = getPool();
  await pool.query(`DELETE FROM voice_resweeps WHERE until <= NOW()`);
  const result = await pool.query<{
    key: string;
    scope: unknown;
    evicted_at: Date;
    until: Date;
  }>(
    `UPDATE voice_resweeps
        SET claimed_until = NOW() + ($1::bigint * INTERVAL '1 millisecond')
      WHERE claimed_until < NOW() AND until > NOW()
      RETURNING key, scope, evicted_at, until`,
    [RESWEEP_CLAIM_MS],
  );
  return result.rows.map((row) => ({
    key: row.key,
    scope: row.scope,
    evictedAt: row.evicted_at,
    until: row.until,
  }));
}

/**
 * Cancel one re-sweep outright — the restriction it exists for is gone (a
 * private channel just went public, or its `@everyone` overwrite regained
 * VIEW). Idempotent: deleting a key with no row is a no-op, not an error.
 */
export async function deleteVoiceResweep(key: string): Promise<void> {
  await getPool().query(`DELETE FROM voice_resweeps WHERE key = $1`, [key]);
}

/** Whether any re-sweep is still inside its window (the process ticker stops when none is). */
export async function hasLiveVoiceResweeps(): Promise<boolean> {
  const result = await getPool().query(
    `SELECT 1 FROM voice_resweeps WHERE until > NOW() LIMIT 1`,
  );
  return result.rows.length > 0;
}
