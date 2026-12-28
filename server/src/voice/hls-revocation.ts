/**
 * Who may no longer watch a channel's live stream, held in memory.
 * `hls-revocation-store.ts` is the copy that survives a restart.
 *
 * WHY THIS EXISTS. The playlist proxy used to re-ask the database on every
 * single request whether the caller may see the channel. Every viewer
 * refetches the playlist every 2 s, so at 300 viewers that was 150 access
 * checks a second, each of them two queries, drawn from the same connection
 * pool the rest of the app shares. On a properly sized database that is not
 * an outage (200 viewers leaves the pool at zero to one busy connection with
 * 2 to 3 ms queries); it is simply per-viewer cost on a shared resource,
 * growing with the audience, for a question whose answer we already had.
 *
 * The `?t=` token already answers the question. It is signed by us and names
 * the user, the channel and the session, and it is minted only after a real
 * access check (`stampViewerStream`, on the `voice-stream` / `channel-live`
 * frame and on `GET /api/channels/:id/live`), which happens once per viewer
 * per session rather than every two seconds. So the proxy trusts the token,
 * and the only thing left to answer is "has this person's access been taken
 * away SINCE it was minted".
 *
 * That is what this file is: a memory lookup instead of a query. It is
 * written by the same eviction calls that already drop a revoked viewer out
 * of the channel view (`evictChannelViewers`, `evictUserFromChannels` in
 * `ws/chat.ts`), which is deliberate on two counts. Those calls are already
 * made at every seam that matters, a ban, a kick, a channel going private, a
 * role losing VIEW, so there is no separate list of places to keep in step.
 * And they are already replicated to every instance over the existing
 * `chat.evict` bus topic, whose remote handler calls the same local function,
 * so revocation crosses machines without a second topic that could disagree
 * with the first.
 *
 * WORST-CASE WINDOW. A revoked viewer keeps the picture until their player
 * asks for the next playlist, which is one segment, about 2 s, and they were
 * already thrown out of the channel view and the voice room in the same
 * instant. It is seconds, not minutes, and it does not depend on the token's
 * lifetime.
 *
 * A revocation only invalidates tokens minted BEFORE it. Someone banned and
 * then unbanned gets a fresh token, and that one is not caught by the old
 * entry, so a rejoin works without waiting anything out.
 */

import {
  writeHlsEdgeChannelRevocation,
  writeHlsEdgeRevocationForScope,
} from "./hls-edge-revocation.js";
import { hlsViewerTokenTtlMs } from "./hls-viewer-token.js";

interface Revocation {
  /** When access was taken away. Tokens minted at or after this survive. */
  at: number;
  /** Only these users lost access. */
  only?: Set<string>;
  /** Everyone EXCEPT these users lost access (the "who may still see it" list). */
  except?: Set<string>;
}

/**
 * Nothing older than a token's own lifetime can matter: any token it could
 * still catch has expired on its own by then. So the map is bounded by the
 * number of channels that had an eviction in the last token lifetime.
 *
 * "A token's own lifetime" is `hlsViewerTokenTtlMs()`, the LIVE value
 * (`LIVE_HLS_VIEWER_TOKEN_TTL_MS` or its default) -- but the HIGH-WATER MARK
 * of it, `pruneWindowMs()` below, not whatever the env says at THIS instant.
 * A token minted a moment ago carries an expiry baked in from the TTL that
 * was live when it was minted, not from whatever the env says now: an
 * operator who LOWERS `LIVE_HLS_VIEWER_TOKEN_TTL_MS` while older,
 * longer-lived tokens are still outstanding must not have this map start
 * forgetting revocations sooner than those tokens actually expire, or a
 * viewer banned under the old TTL becomes un-bannable again once the
 * shorter window has passed -- Farol caught this as a MEDIUM. Raising the
 * TTL is symmetric and already safe without tracking anything (a bigger
 * pruning window only ever keeps MORE entries), so the mark only ever needs
 * to grow, never shrink, and growing it costs nothing but a few extra
 * `Revocation` entries kept a little longer than the CURRENT setting alone
 * would justify. It resets to the process's own compiled-in default on
 * restart, same as the revocation map itself, which is fine: a restart
 * already drops every revocation this map is tracking, there is nothing left
 * for the mark to protect from before that instant.
 *
 * This deliberately says nothing about the party pass
 * (`hls-viewer-token.ts`'s `mintHlsPartyPass`) -- that credential is checked
 * only by the edge Worker, which has no path to this map at all, and
 * extending this pruning window would not reach it. See the party pass's own
 * doc comment for that trade-off.
 */
let highWaterTtlMs = hlsViewerTokenTtlMs();

function pruneWindowMs(): number {
  highWaterTtlMs = Math.max(highWaterTtlMs, hlsViewerTokenTtlMs());
  return highWaterTtlMs;
}

/** How long a revocation made now has to be remembered. */
export function hlsRevocationWindowMs(): number {
  return pruneWindowMs();
}

const byChannel = new Map<string, Revocation[]>();

/**
 * Read back from the table. Apart from `byChannel` because these carry their
 * own end: it was fixed by the process that made them, whose token lifetime
 * may have been longer than this one's.
 */
export interface SavedHlsRevocation extends Revocation {
  id: string;
  channelId: string;
  expiresAt: number;
}

const savedByChannel = new Map<string, SavedHlsRevocation[]>();

export function addSavedHlsRevocations(entries: SavedHlsRevocation[]): void {
  for (const entry of entries) {
    const held = savedByChannel.get(entry.channelId) ?? [];
    held.push(entry);
    savedByChannel.set(entry.channelId, held);
  }
}

/** The rows already held, dropping the ones that are over. */
export function savedHlsRevocationIds(now: number): string[] {
  const ids: string[] = [];
  for (const [channelId, entries] of savedByChannel) {
    const kept = entries.filter((entry) => entry.expiresAt > now);
    if (kept.length === 0) {
      savedByChannel.delete(channelId);
      continue;
    }
    savedByChannel.set(channelId, kept);
    ids.push(...kept.map((entry) => entry.id));
  }
  return ids;
}

function prune(channelId: string, now: number): Revocation[] {
  const entries = byChannel.get(channelId);
  if (!entries) {
    return [];
  }
  const kept = entries.filter((entry) => now - entry.at < pruneWindowMs());
  if (kept.length === 0) {
    byChannel.delete(channelId);
  } else if (kept.length !== entries.length) {
    byChannel.set(channelId, kept);
  }
  return kept;
}

export interface HlsRevocationScope {
  onlyUserIds?: string[];
  exceptUserIds?: string[];
}

/**
 * Record that access to this channel was taken away. No scope means everyone
 * (a deleted channel, or one that just went private to all).
 */
export function revokeHlsAccess(
  channelId: string,
  scope?: HlsRevocationScope,
  now = Date.now(),
): void {
  const entry: Revocation = { at: now };
  if (scope?.onlyUserIds && scope.onlyUserIds.length > 0) {
    entry.only = new Set(scope.onlyUserIds);
  }
  if (scope?.exceptUserIds) {
    entry.except = new Set(scope.exceptUserIds);
  }
  const entries = prune(channelId, now);
  entries.push(entry);
  byChannel.set(channelId, entries);
  // Tell the edge Worker's KV denylist too, fire-and-forget -- see
  // `hls-edge-revocation.ts`'s module doc comment for the two shapes this
  // takes and why neither is awaited here. A named list (`only`, a kick or
  // a ban) writes one per-viewer key each; an UNSCOPED revocation (no
  // `only` at all -- a channel deleted, or gone private for everyone) has
  // no fixed userId list to key per-viewer entries by, so it writes a
  // single CHANNEL-wide key instead, which the Worker's gate checks
  // alongside the per-viewer one. `exceptUserIds`-only (a role change that
  // leaves most viewers revoked but names a few who keep access) is
  // deliberately treated as unscoped here too -- the channel-wide write is
  // the conservative direction to err in: it can cost the few named
  // exceptions a stale-cache window at worst, never let a truly revoked
  // viewer through.
  if (entry.only) {
    writeHlsEdgeRevocationForScope(channelId, [...entry.only], now);
  } else {
    writeHlsEdgeChannelRevocation(channelId, now);
  }
}

/** Convenience for the "this user lost these channels" eviction shape. */
export function revokeHlsAccessForUser(
  userId: string,
  channelIds: Iterable<string>,
  now = Date.now(),
): void {
  for (const channelId of channelIds) {
    revokeHlsAccess(channelId, { onlyUserIds: [userId] }, now);
  }
}

/**
 * Was this viewer's access taken away after their token was minted? A memory
 * lookup, which is the whole point: it runs on every playlist request.
 */
export function isHlsAccessRevoked(
  userId: string,
  channelId: string,
  tokenIssuedAt: number,
  now = Date.now(),
): boolean {
  return (
    prune(channelId, now).some((entry) => catches(entry, userId, tokenIssuedAt)) ||
    (savedByChannel.get(channelId) ?? []).some(
      (entry) => entry.expiresAt > now && catches(entry, userId, tokenIssuedAt),
    )
  );
}

function catches(entry: Revocation, userId: string, tokenIssuedAt: number): boolean {
  if (entry.at <= tokenIssuedAt) {
    // Minted after the revocation: this is a fresh grant, not a stale one.
    return false;
  }
  if (entry.only && !entry.only.has(userId)) {
    return false;
  }
  // `except` names who KEEPS access.
  return !entry.except?.has(userId);
}

export function resetHlsRevocationsForTests(): void {
  byChannel.clear();
  savedByChannel.clear();
  // Same as a real restart: the high-water mark forgets every TTL it has
  // ever observed and starts again from whatever the env says right now.
  highWaterTtlMs = hlsViewerTokenTtlMs();
}
