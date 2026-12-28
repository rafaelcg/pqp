/**
 * The queue of Clerk profiles to refresh behind answers already given
 * (runtime flag `auth_profile_background_refresh`, see `knownAccount` in
 * `clerk.ts` and docs/FEATURE_FLAGS.md).
 *
 * It exists so that taking the Clerk call out of the request does not turn it
 * into a loose promise per person. One entry per person, a few calls at a time,
 * a steady pace, and one shared pause when Clerk says no: a failure is nearly
 * always about Clerk and not about the person asked for.
 */

export type RefreshResult =
  /** Done, or nothing to do any more. Never asked again by this queue. */
  | { ok: true }
  /** Try again later. `retryAfterMs` is what Clerk asked for, if it did. */
  | { ok: false; retryAfterMs?: number };

export interface ProfileRefresherStats {
  queued: number;
  running: number;
  peakQueued: number;
  succeeded: number;
  failed: number;
  /** Not queued because the queue was full, or given up after `maxAttempts`. */
  dropped: number;
  /** Until when nothing is started, epoch ms, or null. */
  pausedUntil: number | null;
}

/** For `GET /api/admin/metrics` (`runtime.authProfile`). */
export interface AuthProfileStats extends ProfileRefresherStats {
  enabled: boolean;
  /** Times a request was answered without waiting for Clerk. */
  answeredFromAccount: number;
  /** Of those, how many Clerk then said no longer exist. */
  goneAfterAnswer: number;
}

export interface ProfileRefresher {
  /** Ask for a refresh. A no-op while one is queued or running for this id. */
  request(clerkId: string): void;
  /** Take an id out of the queue. A running call is the caller's to disown. */
  forget(clerkId: string): void;
  clear(): void;
  stats(): ProfileRefresherStats;
}

export interface ProfileRefresherOptions {
  /** Must always settle: a call that never returns would hold its place. */
  refresh: (clerkId: string) => Promise<RefreshResult>;
  concurrency?: number;
  /** Least time between two starts, so a crowd is spread out. */
  spacingMs?: number;
  maxQueued?: number;
  maxAttempts?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
}

export function createProfileRefresher({
  refresh,
  concurrency = 4,
  spacingMs = 40,
  maxQueued = 10_000,
  maxAttempts = 5,
  baseBackoffMs = 1_000,
  maxBackoffMs = 60_000,
}: ProfileRefresherOptions): ProfileRefresher {
  /** Waiting ids, oldest first, with how many tries each has had. */
  const queue = new Map<string, number>();
  const running = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let nextStartAt = 0;
  let pausedUntil = 0;
  let failuresInARow = 0;
  let peakQueued = 0;
  let succeeded = 0;
  let failed = 0;
  let dropped = 0;
  /** Bumped by `clear`, so a call from before it reports to nobody. */
  let epoch = 0;

  function enqueue(clerkId: string, attempts: number): void {
    if (queue.size >= maxQueued) {
      dropped += 1;
      return;
    }
    queue.set(clerkId, attempts);
    peakQueued = Math.max(peakQueued, queue.size);
  }

  function pump(): void {
    if (timer) {
      return;
    }
    while (queue.size > 0) {
      // After a failure one call at a time finds out whether Clerk is back.
      if (running.size >= (failuresInARow > 0 ? 1 : concurrency)) {
        return; // The one that finishes pumps again.
      }
      const now = Date.now();
      const wait = Math.max(nextStartAt, pausedUntil) - now;
      if (wait > 0) {
        timer = setTimeout(() => {
          timer = null;
          pump();
        }, wait);
        timer.unref?.();
        return;
      }
      const [clerkId, attempts] = queue.entries().next().value!;
      queue.delete(clerkId);
      nextStartAt = now + spacingMs;
      void start(clerkId, attempts);
    }
  }

  async function start(clerkId: string, attempts: number): Promise<void> {
    const startedIn = epoch;
    running.add(clerkId);
    let result: RefreshResult;
    try {
      result = await refresh(clerkId);
    } catch {
      result = { ok: false };
    }
    if (startedIn !== epoch) {
      return;
    }
    running.delete(clerkId);
    if (result.ok) {
      succeeded += 1;
      failuresInARow = 0;
    } else {
      failed += 1;
      failuresInARow += 1;
      const backoff = Math.min(maxBackoffMs, baseBackoffMs * 2 ** (failuresInARow - 1));
      pausedUntil = Math.max(
        pausedUntil,
        Date.now() + Math.max(backoff, result.retryAfterMs ?? 0),
      );
      if (attempts + 1 < maxAttempts) {
        enqueue(clerkId, attempts + 1);
      } else {
        dropped += 1; // Their next request asks again.
      }
    }
    pump();
  }

  return {
    request(clerkId) {
      if (queue.has(clerkId) || running.has(clerkId)) {
        return;
      }
      enqueue(clerkId, 0);
      pump();
    },
    forget(clerkId) {
      queue.delete(clerkId);
    },
    clear() {
      epoch += 1;
      queue.clear();
      running.clear();
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      nextStartAt = 0;
      pausedUntil = 0;
      failuresInARow = 0;
      peakQueued = succeeded = failed = dropped = 0;
    },
    stats() {
      return {
        queued: queue.size,
        running: running.size,
        peakQueued,
        succeeded,
        failed,
        dropped,
        pausedUntil: pausedUntil > Date.now() ? pausedUntil : null,
      };
    },
  };
}
