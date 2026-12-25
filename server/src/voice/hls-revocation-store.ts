/**
 * The part of `hls-revocation.ts` that outlives the process.
 *
 * The playlist proxy believes a viewer's token until it expires, and what says
 * otherwise is a list in memory. A restart emptied that list, so somebody
 * banned from a live party could keep watching on the token they already had.
 * Each revocation is therefore also a row, read back before this process
 * starts listening.
 *
 * NO QUERY PER VIEWER. The rows are copied into memory at boot and topped up
 * every `REFRESH_MS`; a playlist request still reads only memory. The top-up
 * is also the second road between two API instances: `chat.evict` on the bus
 * is the fast one, and a frame lost, or published while the other instance was
 * still starting, is picked up here.
 *
 * WHEN IT WAS TAKEN AWAY IS STORED, NOT WHEN IT WAS LOADED. A token minted
 * after that instant is a new grant (`isHlsAccessRevoked`), so a ban lifted
 * early stays lifted through any number of restarts.
 *
 * IF THE ROWS CANNOT BE READ AT BOOT the process still starts, and until a
 * later read gets through, a token from before this process is checked against
 * the real permission once per viewer and channel. A token minted since then
 * was checked by a process that is running. The permission is the whole
 * question: every eviction that writes a row follows from losing the channel,
 * so somebody who can open it now has nothing standing against them.
 *
 * IF EVEN THAT CANNOT BE ASKED the viewer keeps the picture. A blip must not
 * cut off a whole audience over the few who may have been removed. It is
 * bounded: with no database the playlist proxy stops within minutes on its own
 * (`STALE_ON_BREAKER_MAX_MS`), and in a process that never confirmed the
 * broadcast it serves nothing at all.
 */
import { getPool } from "../db.js";
import { logEvent } from "../lib/log.js";
import { livePreviewChannelAvailable } from "../services/live-preview.js";
import { canAccessChannel } from "../services/users.js";
import { isLiveHlsEnabled } from "./hls-egress.js";
import {
  addSavedHlsRevocations,
  hlsRevocationWindowMs,
  isHlsAccessRevoked,
  savedHlsRevocationIds,
  type HlsRevocationScope,
} from "./hls-revocation.js";

const REFRESH_MS = 30_000;
const RETRY_MS = 5_000;
/** A player asks again every 2 s, so no request may sit behind a dead pool. */
const CHECK_WAIT_MS = 1_500;
const MAX_UNSAVED = 1_000;

interface Unsaved {
  channelIds: string[];
  at: number;
  expiresAt: number;
  only: string[] | null;
  except: string[] | null;
}

let unsaved: Unsaved[] = [];
let saving: Promise<void> | null = null;

/** Set while the boot read has not got through: tokens older than this are checked. */
let recheckBefore: number | null = null;
const rechecks = new Map<string, Promise<boolean>>();

async function drain(): Promise<void> {
  while (unsaved.length > 0) {
    const next = unsaved[0]!;
    // Only a channel with a broadcast can have a token out for it, and most
    // evictions are for ordinary channels, some with a long list of members.
    await getPool().query(
      `INSERT INTO hls_revocations
         (channel_id, revoked_at_ms, expires_at_ms, only_user_ids, except_user_ids)
       SELECT c, $2, $3, $4::text[], $5::text[]
         FROM unnest($1::uuid[]) AS c
        WHERE EXISTS (SELECT 1 FROM hls_sessions s
                       WHERE s.channel_id = c AND s.cleaned_at IS NULL)`,
      [next.channelIds, next.at, next.expiresAt, next.only, next.except],
    );
    unsaved = unsaved.filter((entry) => entry !== next);
  }
}

/** One writer at a time. What could not be written waits for the next tick. */
function flush(): Promise<void> {
  saving ??= drain()
    .catch((error: unknown) => {
      logEvent("voice.hlsRevocationSaveFailed", {
        waiting: unsaved.length,
        error: error instanceof Error ? error.message : String(error),
      });
    })
    .finally(() => {
      saving = null;
    });
  return saving;
}

/**
 * Write down a revocation this instance originated. The bus handler on the
 * other instance does not call this: one eviction is one row.
 */
export function saveHlsRevocation(
  channelIds: Iterable<string>,
  scope?: HlsRevocationScope,
  at = Date.now(),
): void {
  const ids = [...channelIds];
  // Not gated on live HLS being configured here: the worker evicts people too
  // and has none of its settings. The insert asks for a broadcast instead.
  if (ids.length === 0) {
    return;
  }
  unsaved.push({
    channelIds: ids,
    at,
    expiresAt: at + hlsRevocationWindowMs(),
    only: scope?.onlyUserIds?.length ? scope.onlyUserIds : null,
    except: scope?.exceptUserIds ?? null,
  });
  if (unsaved.length > MAX_UNSAVED) {
    unsaved.shift();
  }
  void flush();
}

export async function refreshHlsRevocations(now = Date.now()): Promise<boolean> {
  try {
    const rows = await getPool().query<{
      id: string;
      channel_id: string;
      revoked_at_ms: string;
      expires_at_ms: string;
      only_user_ids: string[] | null;
      except_user_ids: string[] | null;
    }>(
      `SELECT id, channel_id, revoked_at_ms, expires_at_ms, only_user_ids, except_user_ids
         FROM hls_revocations
        WHERE expires_at_ms > $1 AND NOT (id = ANY($2::bigint[]))`,
      [now, savedHlsRevocationIds(now)],
    );
    addSavedHlsRevocations(
      rows.rows.map((row) => ({
        id: row.id,
        channelId: row.channel_id,
        at: Number(row.revoked_at_ms),
        expiresAt: Number(row.expires_at_ms),
        only: row.only_user_ids ? new Set(row.only_user_ids) : undefined,
        except: row.except_user_ids ? new Set(row.except_user_ids) : undefined,
      })),
    );
    recheckBefore = null;
    rechecks.clear();
    await getPool().query(`DELETE FROM hls_revocations WHERE expires_at_ms <= $1`, [now]);
    return true;
  } catch (error) {
    logEvent("voice.hlsRevocationLoadFailed", {
      rechecking: recheckBefore !== null,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

/** Awaited before listen(). Never throws: see the file comment. */
export async function startHlsRevocations(): Promise<() => Promise<void>> {
  if (!isLiveHlsEnabled()) {
    return async () => {};
  }
  recheckBefore = Date.now();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    if (stopped) {
      return;
    }
    timer = setTimeout(
      () => void flush().then(() => refreshHlsRevocations()).then(schedule),
      recheckBefore === null ? REFRESH_MS : RETRY_MS,
    );
    timer.unref();
  };
  await refreshHlsRevocations();
  schedule();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await flush();
  };
}

/**
 * Has this token's access been taken away? Memory only, except in the window
 * after a boot whose read failed, where each viewer costs one check. A check
 * with no answer refuses nobody, and is asked again on the next request.
 */
export async function isHlsTokenRefused(viewer: {
  userId: string;
  channelId: string;
  tokenIssuedAt: number;
  /** A signed-out live preview: nobody's account, so the channel is asked. */
  preview?: boolean;
}): Promise<boolean> {
  const { userId, channelId, tokenIssuedAt, preview } = viewer;
  if (isHlsAccessRevoked(userId, channelId, tokenIssuedAt)) {
    return true;
  }
  if (recheckBefore === null || tokenIssuedAt >= recheckBefore) {
    return false;
  }
  const key = preview ? `preview:${channelId}` : `${userId}:${channelId}`;
  let check = rechecks.get(key);
  if (!check) {
    check = preview
      ? livePreviewChannelAvailable(channelId)
      : canAccessChannel(channelId, userId);
    rechecks.set(key, check);
    check.catch(() => rechecks.delete(key));
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const noAnswer = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(true), CHECK_WAIT_MS);
  });
  try {
    return !(await Promise.race([check, noAnswer]));
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export function resetHlsRevocationStoreForTests(): void {
  unsaved = [];
  recheckBefore = null;
  rechecks.clear();
}

/** Resolves once everything handed to `saveHlsRevocation` was tried. */
export function flushHlsRevocationsForTests(): Promise<void> {
  return flush();
}
