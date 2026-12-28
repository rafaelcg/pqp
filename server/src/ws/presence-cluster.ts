import {
  INSTANCE_ID,
  isBusConnected,
  isBusEnabled,
  publishToCluster,
  subscribeToCluster,
} from "../lib/bus.js";
import { isEnabled } from "../lib/flags.js";

/**
 * Who the OTHER instances are showing each channel to, and how this instance
 * tells them about its own viewers. The wire contract, for any other
 * implementation, is `docs/PRESENCE.md`.
 *
 * Two dialects share the bus. The whole-list one (`chat.presence`) is what every
 * build has spoken since the bus existed: each join or leave publishes this
 * instance's entire list, and each such frame is answered with the receiver's
 * entire list. In a channel of N that is two lists of N/2 for one arrival, and
 * it was what filled the event loop. With `presence_lean_fanout` on, an instance
 * publishes only what changed (`chat.presence-delta`) and says every 20 s which
 * lists it holds, by number and size, instead of sending them.
 *
 * RECEIVING NEVER DEPENDS ON THE FLAG: two instances do not see a flip at the
 * same moment, so both dialects are always understood.
 */

/** Whole contributions. `users: []` withdraws. */
export const PRESENCE_TOPIC = "chat.presence";
/** Changes, digests and resync requests. A build without them ignores it. */
export const PRESENCE_DELTA_TOPIC = "chat.presence-delta";

/**
 * An instance re-announces on this interval, and contributions older than the
 * TTL are dropped. Both are needed: an instance that exits cleanly withdraws
 * its viewers, but one that is SIGKILLed or partitioned says nothing at all,
 * and without expiry its users would sit in everyone's list forever.
 */
export const PRESENCE_REFRESH_MS = 20_000;
export const PRESENCE_TTL_MS = 60_000;

/** Stamped on whole lists so a build that cannot read changes is recognised. */
const DIALECT = 2;

export interface PresenceUser {
  id: string;
  name: string;
  avatarUrl: string | null;
}

interface Contribution {
  users: Map<string, PresenceUser>;
  at: number;
  /** The publisher's sequence, or null for a list sent without one. */
  seq: number | null;
}

export interface PresenceHost {
  /** This instance's visible viewers, invisible people already removed. */
  localUsers(channelId: string): PresenceUser[];
  /** Is any socket here viewing the channel (visible or not)? */
  hasViewers(channelId: string): boolean;
  /** A remote contribution to this channel moved. Must not publish. */
  changed(channelId: string): void;
}

let host: PresenceHost | null = null;

/** channelId → instance id → its contribution. */
const remote = new Map<string, Map<string, Contribution>>();
/** What the other instances hold for us, as far as we know. Flag on only. */
const published = new Map<
  string,
  { seq: number; users: Map<string, PresenceUser> }
>();
/** Instances heard speaking only the whole-list dialect, and when. */
const wholeListPeers = new Map<string, number>();

const stats = { wholeLists: 0, changes: 0, resyncs: 0 };

/** Cluster presence frames published since boot, for the operator dashboard. */
export function presenceClusterStats(): typeof stats {
  return { ...stats };
}

export function leanPresence(): boolean {
  return isEnabled("presence_lean_fanout");
}

export function samePresenceUser(a: PresenceUser, b: PresenceUser): boolean {
  return a.name === b.name && a.avatarUrl === b.avatarUrl;
}

/** What turns `previous` into `next`. `joined` also carries a changed entry. */
export function diffPresence(
  previous: ReadonlyMap<string, PresenceUser>,
  next: ReadonlyMap<string, PresenceUser>,
): { joined: PresenceUser[]; left: string[] } {
  const joined: PresenceUser[] = [];
  const left: string[] = [];
  for (const [id, user] of next) {
    const held = previous.get(id);
    if (!held || !samePresenceUser(held, user)) {
      joined.push(user);
    }
  }
  for (const id of previous.keys()) {
    if (!next.has(id)) {
      left.push(id);
    }
  }
  return { joined, left };
}

const byId = (users: readonly PresenceUser[]) =>
  new Map(users.map((user) => [user.id, user]));

/** Everybody visible in the channel, on every instance. */
export function mergedPresence(channelId: string): Map<string, PresenceUser> {
  const users = byId(host?.localUsers(channelId) ?? []);
  if (isBusEnabled()) {
    const cutoff = Date.now() - PRESENCE_TTL_MS;
    for (const contribution of remote.get(channelId)?.values() ?? []) {
      if (contribution.at < cutoff) {
        continue;
      }
      for (const [id, user] of contribution.users) {
        users.set(id, user);
      }
    }
  }
  return users;
}

// ------------------------------------------------------------- publishing

/**
 * The whole-list dialect, exactly as it was. `refresh` frames are the periodic
 * re-announcement and an answer to somebody else's `update`; only an `update`
 * is answered, or every pair of instances would trade frames forever.
 */
export function publishWholePresence(
  channelId: string,
  kind: "update" | "refresh",
): void {
  // Whatever numbering the others held is over: this list carries none.
  published.delete(channelId);
  stats.wholeLists += 1;
  publishToCluster(PRESENCE_TOPIC, {
    channelId,
    kind,
    users: host?.localUsers(channelId) ?? [],
    v: DIALECT,
  });
}

/** The list the others should be holding, with its number. */
function publishNumbered(channelId: string, kind: "update" | "refresh"): void {
  const held = published.get(channelId);
  stats.wholeLists += 1;
  publishToCluster(PRESENCE_TOPIC, {
    channelId,
    kind,
    users: held ? [...held.users.values()] : [],
    ...(held ? { seq: held.seq } : {}),
    v: DIALECT,
  });
}

function hearsOnlyWholeLists(): boolean {
  const cutoff = Date.now() - PRESENCE_TTL_MS;
  return [...wholeListPeers.values()].some((at) => at >= cutoff);
}

/** Has this instance announced the channel in the numbered dialect? */
export function isPresenceAnnounced(channelId: string): boolean {
  return published.has(channelId);
}

/**
 * Tell the other instances what changed here since they were last told. Says
 * nothing when nothing did. The first announcement of a channel is a whole
 * `update`, which the others answer with theirs: that is how the first viewer
 * here learns who is watching elsewhere.
 */
export function publishPresenceChanges(channelId: string): void {
  if (!leanPresence()) {
    // The flag went off while this was waiting for its window.
    publishWholePresence(channelId, "update");
    return;
  }
  if (!host || !isBusConnected()) {
    // Would be dropped. Keep the old baseline so the next tick says it.
    return;
  }
  const held = published.get(channelId);
  if (!host.hasViewers(channelId)) {
    if (held) {
      published.delete(channelId);
      publishNumbered(channelId, "refresh");
    }
    return;
  }
  const users = byId(host.localUsers(channelId));
  if (!held) {
    published.set(channelId, { seq: 1, users });
    publishNumbered(channelId, "update");
    return;
  }
  const { joined, left } = diffPresence(held.users, users);
  if (joined.length === 0 && left.length === 0) {
    return;
  }
  const seq = held.seq + 1;
  published.set(channelId, { seq, users });
  if (hearsOnlyWholeLists()) {
    publishNumbered(channelId, "refresh");
    return;
  }
  stats.changes += 1;
  publishToCluster(PRESENCE_DELTA_TOPIC, {
    kind: "delta",
    channelId,
    seq,
    size: users.size,
    ...(joined.length > 0 ? { joined } : {}),
    ...(left.length > 0 ? { left } : {}),
  });
}

/** Say everything still waiting for its window. For shutdown. */
export function flushPresenceChanges(): void {
  for (const channelId of [...published.keys()]) {
    publishPresenceChanges(channelId);
  }
}

/**
 * The periodic half of the changes dialect: catch anything no event reported
 * (somebody going invisible), then name every list held, by number and size.
 */
function announceDigest(occupied: Iterable<string>): void {
  for (const channelId of new Set([...occupied, ...published.keys()])) {
    publishPresenceChanges(channelId);
  }
  if (hearsOnlyWholeLists()) {
    for (const channelId of published.keys()) {
      publishNumbered(channelId, "refresh");
    }
  }
  publishToCluster(PRESENCE_DELTA_TOPIC, {
    kind: "digest",
    channels: [...published].map(([id, { seq, users }]) => [id, seq, users.size]),
  });
}

export function announcePresence(occupied: Iterable<string>): void {
  if (leanPresence()) {
    announceDigest(occupied);
    return;
  }
  published.clear();
  for (const channelId of occupied) {
    publishWholePresence(channelId, "refresh");
  }
}

// -------------------------------------------------------------- receiving

function forget(channelId: string, origin: string): boolean {
  const byInstance = remote.get(channelId);
  const had = byInstance?.delete(origin) ?? false;
  if (byInstance?.size === 0) {
    remote.delete(channelId);
  }
  return had;
}

/** Drop contributions nobody has renewed within the TTL. */
export function expirePresence(): void {
  const cutoff = Date.now() - PRESENCE_TTL_MS;
  for (const [origin, at] of wholeListPeers) {
    if (at < cutoff) {
      wholeListPeers.delete(origin);
    }
  }
  for (const [channelId, byInstance] of remote) {
    let expired = false;
    for (const [origin, contribution] of byInstance) {
      if (contribution.at < cutoff) {
        forget(channelId, origin);
        expired = true;
      }
    }
    if (expired) {
      host?.changed(channelId);
    }
  }
}

/**
 * What we hold for `origin` is not what it says it published. Keep showing it
 * (stale beats empty) and ask for the list again; with nobody here to show it
 * to, forget it, and the first viewer will ask.
 */
function outOfStep(channelId: string, origin: string): void {
  if (!host?.hasViewers(channelId)) {
    forget(channelId, origin);
    return;
  }
  stats.resyncs += 1;
  publishToCluster(PRESENCE_DELTA_TOPIC, {
    kind: "resync",
    channelId,
    to: origin,
  });
}

function asRecord(data: unknown): Record<string, unknown> | null {
  return typeof data === "object" && data !== null
    ? (data as Record<string, unknown>)
    : null;
}

function asPresenceUsers(value: unknown): PresenceUser[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const users: PresenceUser[] = [];
  for (const entry of value) {
    const record = asRecord(entry);
    if (
      !record ||
      typeof record.id !== "string" ||
      !record.id ||
      typeof record.name !== "string"
    ) {
      continue;
    }
    users.push({
      id: record.id,
      name: record.name,
      avatarUrl: typeof record.avatarUrl === "string" ? record.avatarUrl : null,
    });
  }
  return users;
}

function onWholeList(data: unknown, origin: string): void {
  const frame = asRecord(data);
  const channelId = frame?.channelId;
  const users = asPresenceUsers(frame?.users);
  if (!frame || typeof channelId !== "string" || !channelId || !users) {
    return;
  }
  if (frame.v === undefined) {
    wholeListPeers.set(origin, Date.now());
  }
  if (users.length === 0 && typeof frame.seq !== "number") {
    // An instance with nobody left in the channel. Forgetting it here is what
    // makes a clean shutdown or a last viewer leaving take effect immediately
    // instead of waiting out the TTL.
    forget(channelId, origin);
  } else {
    const byInstance = remote.get(channelId) ?? new Map<string, Contribution>();
    byInstance.set(origin, {
      users: byId(users),
      at: Date.now(),
      seq: typeof frame.seq === "number" ? frame.seq : null,
    });
    remote.set(channelId, byInstance);
  }

  host?.changed(channelId);

  // Answer a real change with our own contribution so a channel converges the
  // moment somebody joins anywhere, rather than at the next refresh tick.
  // Answers are `refresh`, and a `refresh` is never answered, so this
  // terminates after one round trip.
  if (frame.kind === "update" && host?.hasViewers(channelId)) {
    answer(channelId);
  }
}

function answer(channelId: string): void {
  if (!leanPresence()) {
    publishWholePresence(channelId, "refresh");
  } else if (published.has(channelId)) {
    // The list as last published, not as it is now: it has to match its number.
    // Anything newer is waiting for its own window.
    publishNumbered(channelId, "refresh");
  } else {
    publishPresenceChanges(channelId);
  }
}

function onChanges(data: unknown, origin: string): void {
  const frame = asRecord(data);
  if (!frame) {
    return;
  }
  if (frame.kind === "digest") {
    onDigest(frame.channels, origin);
    return;
  }
  const channelId = frame.channelId;
  if (typeof channelId !== "string") {
    return;
  }
  if (frame.kind === "resync") {
    if (frame.to !== INSTANCE_ID) {
      return;
    }
    if (host?.hasViewers(channelId)) {
      answer(channelId);
    } else {
      // Nobody here: an empty list withdraws whatever the asker holds.
      publishWholePresence(channelId, "refresh");
    }
    return;
  }
  if (frame.kind !== "delta") {
    return;
  }
  const held = remote.get(channelId)?.get(origin);
  if (!held || held.seq === null || frame.seq !== held.seq + 1) {
    outOfStep(channelId, origin);
    return;
  }
  for (const user of asPresenceUsers(frame.joined) ?? []) {
    held.users.set(user.id, user);
  }
  for (const id of Array.isArray(frame.left) ? frame.left : []) {
    held.users.delete(id as string);
  }
  held.seq = frame.seq as number;
  held.at = Date.now();
  if (held.users.size !== frame.size) {
    outOfStep(channelId, origin);
  }
  host?.changed(channelId);
}

function onDigest(channels: unknown, origin: string): void {
  if (!Array.isArray(channels)) {
    return;
  }
  const named = new Set<string>();
  for (const entry of channels) {
    if (!Array.isArray(entry) || typeof entry[0] !== "string") {
      continue;
    }
    const [channelId, seq, size] = entry as [string, unknown, unknown];
    named.add(channelId);
    const held = remote.get(channelId)?.get(origin);
    if (held && held.seq === seq && held.users.size === size) {
      held.at = Date.now();
    } else {
      outOfStep(channelId, origin);
    }
  }
  // A list we hold that its owner no longer names: the withdrawal was lost.
  for (const [channelId, byInstance] of remote) {
    if (byInstance.has(origin) && !named.has(channelId)) {
      forget(channelId, origin);
      host?.changed(channelId);
    }
  }
}

/** Install the owner of the viewer index and start listening. Once, at import. */
export function attachPresenceHost(next: PresenceHost): void {
  host = next;
  subscribeToCluster(PRESENCE_TOPIC, onWholeList);
  subscribeToCluster(PRESENCE_DELTA_TOPIC, onChanges);
}
