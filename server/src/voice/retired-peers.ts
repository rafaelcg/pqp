/**
 * Given-up voice seats whose row could not be written.
 *
 * `voice_retired_peers` is what stops an old resume token from taking a seat
 * back after a restart, so a write lost to a database blip is a seat that can
 * come back. Every path that writes one hands a failure here, and it is tried
 * again until it lands or the token it guards against has expired.
 */
import { VOICE_RESUME_TOKEN_TTL_MS } from "../ws/voice-resume-token.js";
import { getPool } from "../db.js";
import { logEvent } from "../lib/log.js";

const RETRY_MS = 5_000;

/** Peer id to when the seat was given up. */
const unsaved = new Map<string, number>();
let timer: ReturnType<typeof setTimeout> | null = null;

export function keepUnsavedRetirement(peerId: string, at = Date.now()): void {
  // The latest one counts: a seat can be taken back and given up again.
  unsaved.set(peerId, Math.max(at, unsaved.get(peerId) ?? 0));
  schedule();
}

/** Until the row lands, this process still knows. */
export function isRetirementUnsaved(peerId: string): boolean {
  return unsaved.has(peerId);
}

function schedule(): void {
  if (timer || unsaved.size === 0) {
    return;
  }
  timer = setTimeout(() => {
    void saveRetirements().finally(() => {
      timer = null;
      schedule();
    });
  }, RETRY_MS);
  timer.unref?.();
}

/** One statement for all of them, however long the outage was. */
export async function saveRetirements(): Promise<void> {
  const expired = Date.now() - VOICE_RESUME_TOKEN_TTL_MS;
  for (const [peerId, at] of unsaved) {
    if (at < expired) {
      unsaved.delete(peerId);
    }
  }
  const batch = [...unsaved];
  if (batch.length === 0) {
    return;
  }
  try {
    await getPool().query(
      `INSERT INTO voice_retired_peers (peer_id, retired_at)
       SELECT id, to_timestamp(at / 1000.0)
         FROM UNNEST($1::uuid[], $2::bigint[]) AS late(id, at)
       ON CONFLICT (peer_id) DO UPDATE
         SET retired_at = GREATEST(voice_retired_peers.retired_at, EXCLUDED.retired_at)`,
      [batch.map(([peerId]) => peerId), batch.map(([, at]) => at)],
    );
    for (const [peerId, at] of batch) {
      if (unsaved.get(peerId) === at) {
        unsaved.delete(peerId);
      }
    }
    logEvent("voice.retirementsSavedLate", { count: batch.length });
  } catch (error) {
    logEvent("voice.registryWriteFailed", {
      op: "retirePeerRetry",
      waiting: batch.length,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export function resetUnsavedRetirementsForTests(): void {
  unsaved.clear();
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
}
