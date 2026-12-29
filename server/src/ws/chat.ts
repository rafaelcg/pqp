import type { WebSocket } from "ws";
import { handleAppFrame, isAppClientFrame } from "./apps.js";
import { z } from "zod";
import {
  channelsUpdateSchema,
  buildMessagePreview,
  chatClientMessageSchema,
  extractMentions,
  extractMentionUsernames,
  friendActivitySchema,
  hasPermission,
  isChatServerMessage,
  Permission,
  permissionsUpdateSchema,
  profileUpdateSchema,
  serverRemovedSchema,
  serverOrderUpdateSchema,
  voiceNoteListenedSchema,
  type ChanceRequest,
  type ChannelFanoutFrame,
  type ChatServerMessage,
  type ForumPostSummary,
  type ForumSettings,
  type ForumTag,
  type FriendActivity,
  type JamFrame,
  type MessagePreview,
  type MessageRejectReason,
  type MessageForward,
  type MessageSystemKind,
  NUDGE_BODY,
  type NudgeFrame,
  type NudgeRefusalReason,
  type PollRequest,
  type ProfileUpdate,
  type ServerOrderUpdate,
  type ServerRemoved,
  type VoiceNoteListened,
  type BotActionCard,
  type BotNotice,
  botNoticeSchema,
} from "@pqp/shared";
import type { DbUser } from "../db.js";
import {
  DatabaseUnavailableError,
  isDatabaseUnreachableError,
  poolHasRoom,
} from "../db.js";
import {
  isBusConnected,
  isBusEnabled,
  publishToCluster,
  subscribeToCluster,
} from "../lib/bus.js";
import { createRateLimiter, limitFromEnv } from "../lib/rate-limit.js";
import {
  extractFirstUrl,
  fetchAndCacheEmbed,
  getEmbedCacheState,
} from "../services/embeds.js";
import {
  createMessage,
  findMessageByNonce,
  getReplyParent,
  mapMessage,
} from "../services/messages.js";
import { enqueueOutgoingMessageCreated } from "../services/outgoing-webhooks.js";
import { maybeQueueBotReply } from "../services/bots.js";
import { recordActivationStep } from "../services/activation.js";
import { closePoll, votePoll } from "../services/polls.js";
import {
  getMessageChannelId,
  resolveChannelMemberName,
  toggleReaction,
} from "../services/reactions.js";
import { listBlockersOf } from "../services/blocks.js";
import { isDmSendBlocked, restoreDmParticipants } from "../services/dms.js";
import {
  conversationTypingAudience,
  forgetConversationTypingAudience,
  peekConversationTypingAudience,
  typingAudienceLookupInFlight,
} from "../services/conversation-typing.js";
import { getPreferencesForUsers } from "../services/preferences.js";
import {
  findTimeoutForChannel,
  timeoutMessage,
  type ActiveTimeout,
} from "../services/sanctions.js";
import { isEnabled } from "../lib/flags.js";
import { pushChannelActivity } from "../services/push.js";
import {
  decideNudge,
  recordNudgeRefused,
  recordNudgeSent,
  refundNudgeBudget,
  takeNudgeAttempt,
} from "../services/nudge.js";
import {
  getChannel,
  getChannelAudience,
  invalidateServerChannelList,
  readChannelsUpdateAudience,
} from "../services/servers.js";
import {
  bumpPermissionsVersion,
  computeMemberPermissions,
  listServerMemberIds,
  resolveMemberChannelPermissions,
  resolveMemberChannelPermissionsTogether,
} from "../services/permissions.js";
import { chargeSlowMode, refundSlowMode } from "../services/slow-mode.js";
import {
  checkAutomod,
  recordAutomodHit,
  type AutomodHitEffects,
} from "../services/automod.js";
import { listServerChannelIds } from "../services/servers.js";
import { forumPostLockState } from "../services/forum-guards.js";
// --- threads ---
import { getThreadInfo } from "../services/threads.js";
// --- forums ---
import {
  bumpForumPostActivity,
  getForumPostSummary,
  invalidateForumList,
} from "../services/forums.js";
import {
  canAccessChannel,
  invalidateChannelAccessForChannel,
  invalidateChannelAccessForServer,
  listCurrentMemberships,
} from "../services/users.js";
import {
  revokeHlsAccess,
  revokeHlsAccessForUser,
} from "../voice/hls-revocation.js";
import { saveHlsRevocation } from "../voice/hls-revocation-store.js";
import {
  countAuthenticatedSockets,
  forEachAuthenticatedSocket,
  forEachSocketOfUser,
  SOCKET_CAPS,
  socketHasCap,
} from "./sockets.js";
import {
  coalesceWindowFor,
  createCoalescer,
  encodeFrame,
  broadcastEncoded,
  sendEncoded,
} from "./fanout.js";
import {
  announcePresence,
  attachPresenceHost,
  diffPresence,
  expirePresence,
  flushPresenceChanges,
  isPresenceAnnounced,
  leanPresence,
  mergedPresence,
  PRESENCE_REFRESH_MS,
  presenceClusterStats,
  publishPresenceChanges,
  publishWholePresence,
  type PresenceUser,
} from "./presence-cluster.js";
import {
  isInvisible,
  isPresentForHere,
  setSocketAttention,
  setSocketIdle,
} from "./status.js";

interface ChatConnection {
  socket: WebSocket;
  user: DbUser;
  channelId: string | null;
  // --- threads ---
  /**
   * The one thread this connection is viewing *beside* its primary channel —
   * the side panel. A second slot rather than a set: the UI can only show one
   * panel, and a bounded slot cannot be grown into a subscription list by a
   * misbehaving client. Indexed in `channelPresence` exactly like the primary
   * slot, so every fan-out treats the two identically.
   */
  threadChannelId: string | null;
  /**
   * channelId → when this socket was last sent that channel's whole viewer
   * list. No entry means it holds nothing a delta could be applied to.
   */
  presenceListAt: Map<string, number>;
}

const connections = new Map<WebSocket, ChatConnection>();
/**
 * Presence is tracked per *socket*, not per user: two tabs on the same channel
 * are two entries, so closing one no longer removes a user who is still there.
 * The broadcast payload dedupes by user id.
 */
const channelPresence = new Map<string, Set<ChatConnection>>();

/** Enough for fast typing and reaction spam, not enough to hammer the DB. */
const messageLimiter = createRateLimiter({
  capacity: limitFromEnv("RATE_LIMIT_WS_MESSAGE_CAPACITY", 10),
  refillPerSecond: limitFromEnv("RATE_LIMIT_WS_MESSAGE_REFILL", 2),
});
const reactionLimiter = createRateLimiter({ capacity: 20, refillPerSecond: 5 });
/**
 * One typing frame per user per two seconds, sustained, with a burst of two.
 * The web client already throttles itself to one every 2.5 s and shows the
 * indicator for 5 s (`TYPING_THROTTLE_MS` / `TYPING_TTL_MS` in use-chat.ts),
 * so a client inside that contract never loses a frame; one outside it is
 * spending the whole channel's bandwidth per keystroke and gets dropped to
 * the same cadence.
 */
const typingLimiter = createRateLimiter({ capacity: 2, refillPerSecond: 0.5 });

/**
 * One send budget per user, whichever door the message comes through. The
 * WebSocket `message-create` handler and `POST /api/channels/:id/messages`
 * both charge this bucket, so a character cannot get a second, larger burst
 * by switching from the socket to HTTP: the API's `writeLimiter` allows 30
 * where this allows 10.
 */
export function takeMessageBudget(
  userId: string,
): { ok: true } | { ok: false; retryAfterMs: number } {
  if (messageLimiter.take(userId)) {
    return { ok: true };
  }
  return { ok: false, retryAfterMs: messageLimiter.retryAfter(userId) * 1000 };
}

export function resetChatRateLimits(): void {
  messageLimiter.reset();
  reactionLimiter.reset();
  typingLimiter.reset();
}

/**
 * Cluster topics. Every one of these carries *ephemeral fan-out only* — the
 * messages themselves are already in Postgres before anything is published, so
 * a frame lost to a bus outage costs a live update, never data.
 *
 * Frames must stay backward-compatible: a rolling deploy has old and new
 * instances on the same bus, so fields may be added but never repurposed.
 */
const BROADCAST_TOPIC = "chat.broadcast";
const TYPING_TOPIC = "chat.typing";
const ACTIVITY_TOPIC = "chat.activity";
const EVICT_TOPIC = "chat.evict";
const PROFILE_TOPIC = "chat.profile";
const FRIEND_TOPIC = "chat.friend";
const PERMISSIONS_TOPIC = "chat.permissions";
const COMMUNITY_HOME_TOPIC = "chat.community-home";
const CHANNELS_TOPIC = "chat.channels";
const MEMBERSHIP_TOPIC = "chat.membership";
const VOICE_LISTENED_TOPIC = "chat.voice-listened";
const BOT_NOTICE_TOPIC = "chat.bot-notice";
const SERVER_ORDER_TOPIC = "chat.server-order";

/**
 * WHAT EACH CHANNEL'S VIEWERS WERE LAST TOLD, so the next frame can say only
 * what changed. channelId → userId → the entry as it went out.
 *
 * Deliberately a diff against the last frame rather than a queue of events,
 * which is where this departs from the voice roster's machinery while keeping
 * every one of its guarantees. Three reasons, and they are all about this
 * frame's shape rather than a preference:
 *
 *  - presence has no events. It is an INDEX (`channelPresence`) that callers
 *    mutate and then ask to be re-sent; there is nothing to enqueue without
 *    inventing a parallel bookkeeping that could disagree with the index. The
 *    voice roster had a queue already, for the cluster bus.
 *  - it makes `size` free and always right, because both sides of the diff are
 *    the same list the frame is built from — the failure the roster guards
 *    against by reading the room and the queue in one synchronous stretch
 *    cannot arise here at all.
 *  - it covers the CLUSTER path for nothing. `sendPresence` merges other
 *    instances' contributions before this runs, so a viewer who arrived on
 *    another machine is an ordinary diff entry. The roster had to switch
 *    deltas off under the registry precisely because there the rows are the
 *    truth and the local queue is only half the story.
 *
 * What a receiver sees is byte-identical in contract either way: same `seq`
 * rule, same `size` check, same periodic keyframe, so there is one convergence
 * argument in this codebase and not two.
 *
 * Dropped the moment a channel is announced empty, with its sequence.
 */
const lastPresenceSent = new Map<string, Map<string, PresenceUser>>();

/** Where each channel is in its presence sequence: the last number sent. */
const presenceSeq = new Map<string, number>();

/** When this process last sent a channel's whole viewer list. */
const lastPresenceKeyframeAt = new Map<string, number>();

/**
 * How long a channel may be described only by deltas before the whole viewer
 * list goes out again.
 *
 * THIS IS THE CONVERGENCE GUARANTEE, and it is the server's job for the same
 * reason it is on the voice roster: a client that detects a gap could ask for
 * a resync, but then a wrong or hostile client decides when the server does
 * expensive work, and the interesting failure — a socket whose keyframe was
 * dropped for backpressure and which therefore has no baseline at all — is one
 * the client cannot distinguish from a quiet channel. A periodic snapshot
 * answers every case with one mechanism, so the worst staleness any presence
 * bug can produce is bounded by this constant, by construction.
 *
 * Ten seconds, matching `ROSTER_KEYFRAME_MS`. Same arithmetic: the snapshot is
 * the only remaining cost and the deltas carrying the actual news are orders
 * of magnitude smaller, so halving it would double the cost to buy staleness
 * nobody can perceive in a "12 people here" subtitle.
 */
export const PRESENCE_KEYFRAME_MS = 10_000;

/**
 * Presence frames written since boot, split by kind, counted per SOCKET.
 *
 * Read by `GET /api/admin/metrics` and nothing else. The ratio is the only
 * thing that says the optimisation is running in production rather than merely
 * deployed: a deploy where every frame is a snapshot because no client
 * negotiated the capability is a silent no-op that looks exactly like a
 * healthy one from the server's side (CLAUDE.md pitfall 9), so the denominator
 * ships with the numerator.
 */
const presenceFramesSent = { deltas: 0, snapshots: 0 };

/** What the presence fan-out is doing since boot, for the operator dashboard. */
export function getPresenceFanoutStats(): {
  deltas: number;
  snapshots: number;
  sockets: number;
  socketsOnDeltas: number;
  cluster: ReturnType<typeof presenceClusterStats>;
} {
  const census = countAuthenticatedSockets(SOCKET_CAPS.presenceDelta);
  return {
    deltas: presenceFramesSent.deltas,
    snapshots: presenceFramesSent.snapshots,
    sockets: census.sockets,
    socketsOnDeltas: census.withCap,
    cluster: presenceClusterStats(),
  };
}

/** Test seam: forget every presence sequence, baseline and keyframe clock. */
export function resetPresenceSequences(): void {
  lastPresenceSent.clear();
  presenceSeq.clear();
  lastPresenceKeyframeAt.clear();
  presenceFramesSent.deltas = 0;
  presenceFramesSent.snapshots = 0;
}

function encode(message: ChatServerMessage): string {
  return JSON.stringify(message);
}

/**
 * Every open socket on this process whose account is in `userIds`, for a frame
 * addressed to a set of members rather than a channel's viewers. One walk of
 * the socket table, as each of those deliveries did before, collected so the
 * frame goes out through one `broadcastEncoded`.
 */
function socketsOfUsers(userIds: ReadonlySet<string>): WebSocket[] {
  const targets: WebSocket[] = [];
  forEachAuthenticatedSocket((socket, user) => {
    if (socket.readyState === 1 && userIds.has(user.id)) {
      targets.push(socket);
    }
  });
  return targets;
}

/**
 * INVISIBILITY IS ENFORCED HERE, AT THE SOURCE.
 *
 * Channel presence is the loudest *passive* giveaway in the app: it says where
 * you are, and it says it because you opened a channel, not because you did
 * anything. Somebody hidden who is still listed as "in #general" has not been
 * hidden at all.
 *
 * Filtering where the roster is *built*, rather than at each of the two places
 * it is sent, is what makes it hold across the cluster too: every instance
 * publishes an already-filtered contribution, so the merge in `sendPresence` can
 * never reintroduce somebody another instance chose to hide, and a hidden person
 * costs the remote instances no lookup at all.
 *
 * They still *receive* presence for the channel they are in. Invisibility takes
 * away what others see, never what you can.
 */
function localPresenceUsers(channelId: string): PresenceUser[] {
  const byUser = new Map<string, PresenceUser>();
  for (const conn of channelPresence.get(channelId) ?? []) {
    if (isInvisible(conn.user.id)) {
      continue;
    }
    byUser.set(conn.user.id, {
      id: conn.user.id,
      name: conn.user.display_name,
      avatarUrl: conn.user.avatar_url,
    });
  }
  return [...byUser.values()];
}

/**
 * Send the channel's roster to the people this instance is holding. Local-only
 * on purpose — this is what a frame arriving from the bus calls, and it must
 * never publish, or two instances would answer each other forever.
 */
function sendPresence(channelId: string): void {
  if (leanPresence()) {
    sendPresenceLean(channelId);
    return;
  }
  const present = channelPresence.get(channelId);
  if (!present || present.size === 0) {
    // Nobody left to tell. Forget the sequence and the baseline with it: the
    // next call in this channel restarts at 1 and opens with a keyframe, which
    // is what a client holding nothing is able to apply. Leaving them behind
    // would work too (a stale diff against a room nobody is in resolves to a
    // no-op on the new viewers' baseline) but it would be correct by accident
    // rather than by construction, and it would leak a map per channel ever
    // opened.
    presenceSeq.delete(channelId);
    lastPresenceSent.delete(channelId);
    lastPresenceKeyframeAt.delete(channelId);
    return;
  }

  // The same list the other instances are handed, filtered the same way,
  // because it is the same function: the roster this instance renders and the
  // one it publishes cannot disagree about who is hidden.
  const byUser = mergedPresence(channelId);

  const users = [...byUser.values()];

  // --- sequence, baseline and the choice of frame -------------------------
  //
  // All synchronous, and deliberately so: nothing between reading the index
  // above and writing the baseline below may await, or a viewer arriving in
  // the gap would be counted in one and not the other, and every receiver
  // would compute a size that disagrees with the server's.
  const seq = (presenceSeq.get(channelId) ?? 0) + 1;
  const previous = lastPresenceSent.get(channelId);
  const now = Date.now();
  const keyframeDue =
    !previous ||
    now - (lastPresenceKeyframeAt.get(channelId) ?? 0) >= PRESENCE_KEYFRAME_MS;

  const delta =
    keyframeDue || !previous ? null : diffPresence(previous, byUser);
  if (!delta) {
    lastPresenceKeyframeAt.set(channelId, now);
  }
  if (users.length === 0) {
    // The channel is empty of *visible* viewers (everyone left, or everyone
    // still here is invisible). Forget the sequence so the next occupied run
    // restarts at 1, which is exactly what a client holding nothing expects,
    // and forget the baseline so the next frame is a keyframe.
    presenceSeq.delete(channelId);
    lastPresenceSent.delete(channelId);
    lastPresenceKeyframeAt.delete(channelId);
  } else {
    presenceSeq.set(channelId, seq);
    lastPresenceSent.set(channelId, byUser);
  }

  let snapshot: Buffer | null = null;
  const fullFrame = () => {
    snapshot ??= encodeFrame({
      type: "presence-update",
      channelId,
      users,
      seq,
    } satisfies ChatServerMessage);
    return snapshot;
  };
  const deltaFrame = delta
    ? encodeFrame({
        type: "presence-delta",
        channelId,
        seq,
        size: users.length,
        ...(delta.joined.length > 0 ? { joined: delta.joined } : {}),
        ...(delta.left.length > 0 ? { left: delta.left } : {}),
      } satisfies ChatServerMessage)
    : null;

  // The recipients of a channel's presence are exactly the people present in
  // it, so this walks the same index the payload was built from rather than
  // every socket on the process.
  //
  // A SNAPSHOT IS DROPPABLE and A DELTA IS NOT, which is the one asymmetry
  // here worth stating. A viewer list is superseded by the next one, so a
  // socket already holding a megabyte is better served by the next snapshot
  // than by a late copy of this one; deltas COMPOSE rather than supersede, so
  // dropping one would silently corrupt every later one. Insisting on sending
  // them is safe because they are small by construction (what changed in one
  // window), and a socket far enough behind to worry about is reaped by the
  // heartbeat inside a minute. A dropped snapshot is not a hole either: the
  // receiver's sequence stops advancing, so the next delta reads as a gap and
  // it waits for the following keyframe rather than patching a stale list.
  //
  // Sorted first and sent after, so each frame is one `broadcastEncoded` (which
  // can compress it once for every recipient). Each socket gets one of the two
  // frames from this pass, so its own order of frames does not change.
  const deltaTargets: WebSocket[] = [];
  const snapshotTargets: ChatConnection[] = [];
  for (const conn of present) {
    if (deltaFrame && socketHasCap(conn.socket, SOCKET_CAPS.presenceDelta)) {
      deltaTargets.push(conn.socket);
    } else {
      snapshotTargets.push(conn);
    }
  }
  if (deltaFrame && deltaTargets.length > 0) {
    presenceFramesSent.deltas += deltaTargets.length;
    broadcastEncoded(deltaTargets, deltaFrame);
  }
  if (snapshotTargets.length > 0) {
    sendWholeList(channelId, snapshotTargets, fullFrame());
  }
}

/** The whole list to `targets`, remembering who really got it. Droppable. */
function sendWholeList(
  channelId: string,
  targets: readonly ChatConnection[],
  frame: Buffer,
): void {
  for (const conn of targets) {
    conn.presenceListAt.delete(channelId);
  }
  const now = Date.now();
  presenceFramesSent.snapshots += broadcastEncoded(
    targets.map((conn) => conn.socket),
    frame,
    {
      droppable: true,
      onSent: (_socket, index) =>
        targets[index]!.presenceListAt.set(channelId, now),
    },
  );
}

/**
 * Bytes of whole viewer list one pass may spend on sockets that already hold
 * one. Those repeats are a safety net, not the mechanism: a socket whose list
 * was dropped has no `presenceListAt` and is served without a budget.
 */
const PRESENCE_REPEAT_BYTES_PER_PASS = 512 * 1024;
/** Rough JSON size of one viewer, for that budget only. */
const PRESENCE_USER_BYTES = 130;

/**
 * `sendPresence` with `presence_lean_fanout` on. Same frames, same receiver
 * rule, sent only when they say something:
 *
 *  - nothing changed: only a socket that holds no list, or an old one, gets one;
 *  - something changed: a delta to every socket that can apply it, the whole
 *    list to those that cannot (no capability, or no list held);
 *  - the periodic whole list is not sent to everybody at once. Sockets whose
 *    copy is older than {@link PRESENCE_KEYFRAME_MS} get a fresh one in place of
 *    a delta, oldest first, as many as the budget allows: all of them in a small
 *    channel, a few per pass in a big one.
 *
 * A socket gets exactly one frame per pass, and the list it may get carries the
 * same `seq` as the delta the others get, so both are at the same place after.
 */
function sendPresenceLean(channelId: string): void {
  const present = channelPresence.get(channelId);
  if (!present || present.size === 0) {
    presenceSeq.delete(channelId);
    lastPresenceSent.delete(channelId);
    lastPresenceKeyframeAt.delete(channelId);
    return;
  }
  const byUser = mergedPresence(channelId);
  const previous = lastPresenceSent.get(channelId);
  const delta = previous ? diffPresence(previous, byUser) : null;
  const changed = !delta || delta.joined.length > 0 || delta.left.length > 0;
  const seq = (presenceSeq.get(channelId) ?? 0) + (changed ? 1 : 0);
  presenceSeq.set(channelId, seq);
  lastPresenceSent.set(channelId, byUser);

  const now = Date.now();
  const lists: ChatConnection[] = [];
  const deltas: ChatConnection[] = [];
  const stale: Array<{ conn: ChatConnection; at: number }> = [];
  for (const conn of present) {
    const at = conn.presenceListAt.get(channelId);
    if (at === undefined || !delta) {
      lists.push(conn);
    } else if (!socketHasCap(conn.socket, SOCKET_CAPS.presenceDelta)) {
      if (changed) {
        lists.push(conn);
      }
    } else if (now - at >= PRESENCE_KEYFRAME_MS) {
      // Unchanged or not: a client that lost its place in a channel that then
      // went quiet has only the periodic pass to put it right.
      stale.push({ conn, at });
    } else {
      deltas.push(conn);
    }
  }
  const repeats = Math.max(
    1,
    Math.floor(
      PRESENCE_REPEAT_BYTES_PER_PASS / (PRESENCE_USER_BYTES * (byUser.size + 1)),
    ),
  );
  if (stale.length > repeats) {
    stale.sort((a, b) => a.at - b.at);
  }
  stale.forEach(({ conn }, index) =>
    (index < repeats ? lists : deltas).push(conn),
  );

  if (delta && changed && deltas.length > 0) {
    presenceFramesSent.deltas += broadcastEncoded(
      deltas.map((conn) => conn.socket),
      encodeFrame({
        type: "presence-delta",
        channelId,
        seq,
        size: byUser.size,
        ...(delta.joined.length > 0 ? { joined: delta.joined } : {}),
        ...(delta.left.length > 0 ? { left: delta.left } : {}),
      } satisfies ChatServerMessage),
    );
  }
  if (lists.length > 0) {
    sendWholeList(
      channelId,
      lists,
      encodeFrame({
        type: "presence-update",
        channelId,
        users: [...byUser.values()],
        seq,
      } satisfies ChatServerMessage),
    );
  }
}

/**
 * The whole viewer list, to one socket, because it has no baseline for this
 * channel and every frame after this one may be a delta.
 *
 * The joiner's own arrival is what triggers the coalesced fan-out, and that
 * fan-out is a delta for everybody who was already here — but this socket held
 * nothing, so the same frame would read as a gap and it would sit on a wrong
 * count until the next keyframe. Sending the baseline here costs one frame per
 * channel opened, against a snapshot every ten seconds to everyone, and it is
 * the same trick `sendAllVoiceRosters` plays for a freshly authenticated
 * socket.
 *
 * `seq` is deliberately the last sequence SENT rather than a new one: the
 * coalesced delta that reports this arrival will therefore be `seq + 1` and be
 * accepted, and re-applying an arrival this snapshot already contains is a
 * no-op because every delta entry is an absolute statement about one person.
 *
 * Only for sockets that negotiated deltas. Everything else receives the
 * coalesced whole list exactly as it always did, and needs no baseline.
 */
function sendPresenceBaseline(conn: ChatConnection, channelId: string): void {
  // Whatever it held for this channel is from an earlier visit.
  conn.presenceListAt.delete(channelId);
  if (leanPresence()) {
    // The next pass gives it the list, one frame shared by everybody who
    // arrived in the same window. Asked for here so the silent joins (a message
    // posted without `join-channel`) get theirs too.
    void broadcastPresence(channelId);
    return;
  }
  if (!socketHasCap(conn.socket, SOCKET_CAPS.presenceDelta)) {
    return;
  }
  sendEncoded(
    conn.socket,
    encodeFrame({
      type: "presence-update",
      channelId,
      users: [...mergedPresence(channelId).values()],
      seq: presenceSeq.get(channelId) ?? 0,
    } satisfies ChatServerMessage),
  );
  conn.presenceListAt.set(channelId, Date.now());
  presenceFramesSent.snapshots += 1;
}

/**
 * Presence is a snapshot of a channel's viewers sent to every viewer, so it is
 * quadratic in the channel's size and it fires on every join and leave: with
 * 200 people in #general, one person clicking between channels four times a
 * second was 141 KB/s to *each* socket. Folding a window of joins and leaves
 * into one frame keeps the roster authoritative (the send reads the index at
 * fire time) and costs nobody a visible delay. Same window policy as the
 * voice roster, sized by how many are viewing.
 */
const presenceCoalescer = createCoalescer<string>(
  (channelId) => coalesceWindowFor(channelPresence.get(channelId)?.size ?? 0),
  sendPresence,
);

/**
 * The same for what the other instances are told, with the flag on. Its windows
 * are half as long because the receiver adds one of its own: worst case 250 ms
 * here plus 500 ms there, under a second end to end.
 */
const presencePublishCoalescer = createCoalescer<string>(
  (channelId) =>
    Math.min(250, coalesceWindowFor(channelPresence.get(channelId)?.size ?? 0)),
  publishPresenceChanges,
);

/** Test seam: drop any presence frame still waiting for its window. */
export function resetPresenceCoalescer(): void {
  presenceCoalescer.reset();
  presencePublishCoalescer.reset();
}

/**
 * Resolves once the coalesced frame has gone out. Join paths await it so the
 * handler still finishes after the roster is on the wire, which is what the
 * tests (and anything else that reads the order) observe; leave paths fire
 * and forget, since nobody is waiting on a departure.
 */
function broadcastPresence(channelId: string): Promise<void> {
  const sent = presenceCoalescer.request(channelId);
  if (isBusEnabled()) {
    // Published even when the local roster is now empty: an empty contribution
    // is how the other instances learn to forget this one's viewers.
    if (!leanPresence()) {
      publishWholePresence(channelId, "update");
    } else if (isPresenceAnnounced(channelId)) {
      void presencePublishCoalescer.request(channelId);
    } else {
      // First viewer here: ask the others who they have at once.
      publishPresenceChanges(channelId);
    }
  }
  return sent;
}

/**
 * The only way a connection may start viewing a channel. `conn.channelId` and
 * the `channelPresence` index have to move together: fan-out reads the index,
 * so a connection whose `channelId` claims a channel it is not indexed under
 * would silently receive nothing said in it. Setting the field alone is the
 * bug this helper exists to make impossible.
 */
function joinChannel(conn: ChatConnection, channelId: string): void {
  const present = channelPresence.get(channelId) ?? new Set<ChatConnection>();
  present.add(conn);
  channelPresence.set(channelId, present);
  conn.channelId = channelId;
  // Entering the index is exactly the moment this socket starts receiving the
  // channel's presence, and therefore the moment it needs something to apply
  // deltas to. Here rather than at the two `join-channel` handlers because
  // this helper is the ONLY way in, silent joins included, and a recipient
  // with no baseline would sit on a wrong count until the next keyframe.
  sendPresenceBaseline(conn, channelId);
}

function leaveChannel(conn: ChatConnection) {
  if (!conn.channelId) {
    return;
  }
  const channelId = conn.channelId;
  const presence = channelPresence.get(channelId);
  presence?.delete(conn);
  conn.presenceListAt.delete(channelId);
  if (presence && presence.size === 0) {
    channelPresence.delete(channelId);
  }
  conn.channelId = null;
  void broadcastPresence(channelId);
}

// --- threads ---
//
// The secondary view slot. Same index, same invariant as `joinChannel` /
// `leaveChannel`: `conn.threadChannelId` and membership in `channelPresence`
// move together or fan-out silently skips a viewer. Kept as separate helpers
// rather than folded into the primary pair so that switching the primary
// channel can never tear down the thread panel's delivery, and vice versa.
//
// One subtlety: primary and thread slot may briefly name the same channel (a
// client that thread-joins what it is already viewing). `channelPresence` is a
// Set of connections, so the double registration is one entry, and
// `leaveThread` only removes the conn from the set when the primary slot does
// not also claim it.
function joinThread(conn: ChatConnection, channelId: string): void {
  const present = channelPresence.get(channelId) ?? new Set<ChatConnection>();
  present.add(conn);
  channelPresence.set(channelId, present);
  conn.threadChannelId = channelId;
  // Same reason as `joinChannel`. Harmless when the primary slot already names
  // this channel: a second baseline is one more absolute statement about the
  // same list, and the sequence it carries is the same one.
  sendPresenceBaseline(conn, channelId);
}

function leaveThread(conn: ChatConnection): void {
  if (!conn.threadChannelId) {
    return;
  }
  const channelId = conn.threadChannelId;
  conn.threadChannelId = null;
  if (conn.channelId === channelId) {
    // The primary slot still owns the presence entry.
    return;
  }
  const presence = channelPresence.get(channelId);
  presence?.delete(conn);
  conn.presenceListAt.delete(channelId);
  if (presence && presence.size === 0) {
    channelPresence.delete(channelId);
  }
  void broadcastPresence(channelId);
}

function ensureConnection(socket: WebSocket, user: DbUser): ChatConnection {
  let conn = connections.get(socket);
  if (!conn) {
    conn = {
      socket,
      user,
      channelId: null,
      threadChannelId: null,
      presenceListAt: new Map(),
    };
    connections.set(socket, conn);
    socket.on("close", () => {
      const active = connections.get(socket);
      if (active) {
        // --- threads --- before the primary, so the shared-entry guard in
        // leaveThread sees the primary slot still set and skips the double
        // presence broadcast.
        leaveThread(active);
        leaveChannel(active);
        connections.delete(socket);
      }
    });
  }
  // Keep the cached profile fresh for presence after a rename.
  conn.user = user;
  return conn;
}

/**
 * Fan a message out to everyone currently viewing a channel. Exported so HTTP
 * routes (message edit / delete) can publish without duplicating the socket
 * bookkeeping.
 *
 * Fan-out goes through the `channelPresence` index rather than a scan of every
 * connection on the process: a busy channel on a box holding thousands of
 * sockets was costing one iteration per socket per message, when the work owed
 * is one per viewer. `joinChannel` / `leaveChannel` are what keep that index
 * equal to "every connection whose `channelId` is this channel".
 */
export function broadcastToChannel(
  channelId: string,
  message: ChannelFanoutFrame,
  alsoSocket?: WebSocket,
): void {
  deliverToChannel(channelId, message, alsoSocket);
  if (isBusEnabled()) {
    // `alsoSocket` is deliberately not published: it is a socket on *this*
    // process, and the only reason it exists is to serve a sender who is not
    // viewing the channel. No other instance holds it, and every other
    // instance's viewers are covered by the loop above on their side.
    publishToCluster(BROADCAST_TOPIC, { channelId, message });
  }
}

/**
 * A message written by the SERVER, not typed by a person (a followed Baú's card
 * delivered into a channel, `services/bau-follow-delivery.ts`): the same
 * fan-out a send gets after it commits, minus everything that belongs to a
 * sender. The message reaches the channel's viewers; everybody else who can
 * see the channel gets the activity frame (unread dot, and a mention flag for
 * `mentionedUserIds`, the people a role ping was recorded for).
 *
 * Runs in the API or in the worker. In the worker there are no sockets, so
 * `broadcastToChannel` only reaches the siblings over the cluster bus, and
 * the activity frame is published for them to fan out (their copy is the one
 * that sends web push, as it is for every message that crosses the bus). With
 * the bus off the worker has nobody to tell, which is what a deployment with a
 * worker and no bus already means for every other frame.
 */
export async function announceServiceMessage(
  message: ReturnType<typeof mapMessage>,
  mentionedUserIds: readonly string[] = [],
): Promise<void> {
  broadcastToChannel(message.channelId, {
    type: "message-broadcast",
    message,
  });
  if (isBusEnabled()) {
    publishToCluster(ACTIVITY_TOPIC, {
      channelId: message.channelId,
      authorId: message.authorId,
      mentions: [],
      repliedToUserId: null,
      ...(mentionedUserIds.length > 0 ? { mentionedUserIds } : {}),
      preview: null,
    });
  }
  // The message is already out: a failure in the activity leg (unread dots,
  // push) is logged, never thrown, so the caller cannot mistake a completed
  // broadcast for a failed one and replay it.
  await notifyChannelActivity(message.channelId, message.authorId, [], null, {
    mentionedUserIds,
  }).catch((error: unknown) => {
    console.error("[chat] service message activity failed:", error);
  });
}

/**
 * The local half of `broadcastToChannel`, and the *only* thing a frame arriving
 * from the bus is allowed to call. Separating them is the loop guard's second
 * line of defence: even a frame that somehow escaped the origin check in
 * `bus.ts` could not be re-published from here.
 */
function deliverToChannel(
  channelId: string,
  message: ChannelFanoutFrame,
  alsoSocket?: WebSocket,
): void {
  // One Buffer for the whole audience; never droppable, a message is the one
  // frame a client cannot recover by waiting for the next one.
  const payload = encodeFrame(message);
  let sentToAlso = false;
  const targets: WebSocket[] = [];
  for (const conn of channelPresence.get(channelId) ?? []) {
    if (conn.socket.readyState !== 1) {
      continue;
    }
    if (conn.socket === alsoSocket) {
      sentToAlso = true;
    }
    targets.push(conn.socket);
  }
  // The sender hears their own message even when they are not viewing the
  // channel — but only once, hence the flag: a sender who *is* viewing it was
  // already served by the loop, and two copies would double-render the bubble.
  if (alsoSocket && !sentToAlso) {
    targets.push(alsoSocket);
  }
  broadcastEncoded(targets, payload);
}

/**
 * A link with nothing cached yet must never delay the message it arrived on —
 * the create/edit response and its first broadcast go out with no embed, and
 * this resolves the fetch in the background, then pushes a `message-update`
 * to everyone watching the channel once it lands. `fetchAndCacheEmbed` itself
 * never throws, but the `.catch` stays anyway: an unhandled rejection here
 * would crash the whole process for every connected client, the exact
 * failure mode pitfall #8 in CLAUDE.md documents.
 *
 * Exported so the HTTP edit route can trigger the same resolution the WS
 * create path does, without either owning a private copy of it.
 */
export function resolveEmbedInBackground(
  channelId: string,
  message: ReturnType<typeof mapMessage>,
  url: string,
): void {
  void fetchAndCacheEmbed(url)
    .then((embed) => {
      if (!embed) {
        return;
      }
      broadcastToChannel(channelId, {
        type: "message-update",
        message: { ...message, embeds: [embed] },
      });
    })
    .catch((error) => {
      console.error(
        `[chat] embed resolution failed for message ${message.id}:`,
        (error as Error).message,
      );
    });
}

/**
 * Tell every connected client that somebody's name or picture changed.
 *
 * NOT ADDRESSED TO A CHANNEL, unlike everything else in this file. An avatar is
 * drawn in the member list of a server nobody is viewing, in a conversation row
 * in the sidebar, in a call roster, and beside every message that person ever
 * sent — none of which is reachable from a channel id. Fanning out to every
 * socket is what makes a change land in all of them at once instead of on the
 * next reload.
 *
 * The cost is O(sockets) per profile edit, which is the right trade: a rename
 * is a once-in-a-while action, and the frame is five short strings. Nothing in
 * it is private — see the note on `profileUpdateSchema`.
 *
 * Called from the HTTP profile and avatar routes, so there is no sender socket
 * and no need for one: the editor's own client is a client like any other and
 * updating it from the same frame is what stops it drifting from everyone else.
 */
export function broadcastProfileUpdate(update: ProfileUpdate): void {
  deliverProfileUpdate(update);
  if (isBusEnabled()) {
    publishToCluster(PROFILE_TOPIC, update);
  }
}

/** The local half, and the only thing a bus frame may call. See above. */
function deliverProfileUpdate(update: ProfileUpdate): void {
  const targets: WebSocket[] = [];
  forEachAuthenticatedSocket((socket) => {
    if (socket.readyState === 1) {
      targets.push(socket);
    }
  });
  broadcastEncoded(targets, encodeFrame(update));
}

/**
 * Nudge ONE person: their friendships changed, so the badge and any open list
 * should re-read.
 *
 * The opposite addressing to `broadcastProfileUpdate` directly above, and the
 * same addressing as `sendSanctionNotice` below — every socket this account
 * holds and no others. Which is why the frame can afford to carry nothing: the
 * recipient is, by construction, somebody entitled to `GET /api/friends`, and
 * that read is the payload.
 *
 * Fanned across the bus because a person's sockets are not all on this replica —
 * an open laptop and a phone routinely land on different ones, and the whole
 * complaint this fixes is "the app I am looking at did not update".
 *
 * Fire-and-forget on purpose: a friend request must not fail because a socket
 * write did. The HTTP response is the acknowledgement; this is a nicety on top,
 * and `WHICH SOCKETS ARE OPEN` is not something the route should wait to learn.
 */
export function notifyFriendActivity(
  userId: string,
  kind: FriendActivity["kind"],
): void {
  deliverFriendActivity(userId, kind);
  if (isBusEnabled()) {
    publishToCluster(FRIEND_TOPIC, { userId, kind });
  }
}

/** The local half, and the only thing a bus frame may call. See above. */
function deliverFriendActivity(
  userId: string,
  kind: FriendActivity["kind"],
): void {
  const payload = encode({ type: "friend-activity", kind } as const);
  forEachAuthenticatedSocket((socket, user) => {
    if (socket.readyState === 1 && user.id === userId) {
      socket.send(payload);
    }
  });
}

/**
 * A voice note was played for the first time: tell the listener's own sockets
 * (their other devices clear the dot) and, when the caller decided receipts
 * are shown for this note, the author's.
 *
 * ADDRESSED BY ACCOUNT, NOT BY CHANNEL. The listener may have a phone on the
 * other machine and the author is on whichever machine they happened to
 * land on, so "deliver to the sockets I hold" is not an answer: the frame is
 * delivered here and published on `chat.voice-listened` with its addressees,
 * and every other instance delivers to whichever of those accounts it holds.
 * An instance that holds none of them does nothing, which is the usual case.
 *
 * Fire-and-forget like `notifyFriendActivity`: the play is already committed,
 * a dropped frame costs a dot that corrects itself on the next history read,
 * and the HTTP answer must not wait on who has a tab open.
 */
export function notifyVoiceNoteListened(
  frame: VoiceNoteListened,
  userIds: readonly string[],
): void {
  if (userIds.length === 0) {
    return;
  }
  deliverVoiceNoteListened(frame, userIds);
  if (isBusEnabled()) {
    publishToCluster(VOICE_LISTENED_TOPIC, { frame, userIds });
  }
}

/**
 * Tell one member, on every socket they hold, why a server bot did not answer
 * them. Fire-and-forget: a lost notice is the silence it exists to replace,
 * never worse.
 */
export function notifyBotNotice(frame: BotNotice, userId: string): void {
  deliverBotNotice(frame, userId);
  if (isBusEnabled()) {
    publishToCluster(BOT_NOTICE_TOPIC, { frame, userId });
  }
}

function deliverBotNotice(frame: BotNotice, userId: string): void {
  const payload = encode(frame);
  forEachSocketOfUser(userId, (socket) => {
    if (socket.readyState === 1) {
      socket.send(payload);
    }
  });
}

/** The local half, and the only thing a bus frame may call. */
function deliverVoiceNoteListened(
  frame: VoiceNoteListened,
  userIds: readonly string[],
): void {
  const payload = encode(frame);
  for (const userId of new Set(userIds)) {
    forEachSocketOfUser(userId, (socket) => {
      if (socket.readyState === 1) {
        socket.send(payload);
      }
    });
  }
}

/**
 * Tell these people, on every socket they hold, that a server just left their
 * list: they were kicked or banned, or it was deleted.
 *
 * The recipients are named by the caller rather than read here, because for a
 * delete there is nobody left to read: the membership rows cascade with the
 * server, so `deleteServer` reads them under the same lock as the delete and
 * hands them back. For the same reason the bus frame
 * carries the ids, and the other instances deliver without asking Postgres.
 *
 * Fire-and-forget, like `notifyFriendActivity`: the removal is already
 * committed, and the route's answer must not wait on who has a tab open.
 * Unlike a friend's status, though, it is ONE-SHOT: nothing sends it again,
 * so a publish made while the bus was down is queued and republished once the
 * bus is back (see `queueServerRemovedRetry`).
 */
export function notifyServerRemoved(
  serverId: string,
  reason: ServerRemoved["reason"],
  userIds: readonly string[],
): void {
  if (userIds.length === 0) {
    return;
  }
  // Canonical (lowercase) ids from here on. A route parameter is whatever the
  // caller typed, and Postgres matches an uppercase UUID happily, but every
  // comparison after this one is a string compare: the socket's user id, the
  // client's server list, the retry's rejoin check.
  const frame: ServerRemoved = {
    type: "server-removed",
    serverId: serverId.toLowerCase(),
    reason,
  };
  const addressees = userIds.map((id) => id.toLowerCase());
  deliverServerRemoved(frame, addressees);
  if (isBusEnabled()) {
    publishServerRemoved({ frame, userIds: addressees, firstAt: Date.now() });
  }
}

interface PendingServerRemoved {
  frame: ServerRemoved;
  userIds: string[];
  /** When the removal was first published: bounds how long it is retried. */
  firstAt: number;
}

/**
 * How often a queued notice is tried again while the bus is down. The same
 * figure the watch party reminders use, for the same reason: long enough for
 * the Postgres transport's own reconnect to have landed on an ordinary blip.
 */
export const SERVER_REMOVED_REPUBLISH_MS = 3_000;
/**
 * How long a notice keeps being retried. Past this the bus has been down long
 * enough that the tabs on the other instance have almost certainly
 * reconnected (or reloaded) and read their server list afresh, which is the
 * same truth arriving by the ordinary road, and an old notice is more likely
 * to be wrong than useful.
 */
export const SERVER_REMOVED_RETRY_WINDOW_MS = 2 * 60_000;
const MAX_QUEUED_SERVER_REMOVED = 1_000;
const pendingServerRemoved: PendingServerRemoved[] = [];
let serverRemovedRetryTimer: ReturnType<typeof setTimeout> | null = null;

function publishServerRemoved(entry: PendingServerRemoved): void {
  publishToCluster(MEMBERSHIP_TOPIC, { ...entry.frame, userIds: entry.userIds });
  if (isBusConnected()) {
    return;
  }
  queueServerRemovedRetry(entry);
}

/**
 * The bus DROPS while it reconnects (`BusTransport.connected`), which is fine
 * for presence and wrong for this: the removal was committed once and will
 * never be published again, so the sockets on the other instances would keep
 * the server until a reload. Held here instead and republished once the
 * transport says it is up. A duplicate is harmless (the client ignores a
 * notice for a server it no longer holds).
 */
function queueServerRemovedRetry(entry: PendingServerRemoved): void {
  pendingServerRemoved.push(entry);
  if (pendingServerRemoved.length > MAX_QUEUED_SERVER_REMOVED) {
    pendingServerRemoved.shift();
  }
  if (serverRemovedRetryTimer) {
    return;
  }
  serverRemovedRetryTimer = setTimeout(() => {
    void flushServerRemovedRetries();
  }, SERVER_REMOVED_REPUBLISH_MS);
  // A pending retry must never be why a process refuses to exit.
  serverRemovedRetryTimer.unref?.();
}

/**
 * Republish what the bus dropped. Exported for tests; the timer above is the
 * only production caller.
 *
 * A kick or a ban is checked against the table first: somebody kicked while
 * the bus was down may have come back through a fresh invite before it
 * recovered, and a late "you were removed" would take away a server they are
 * in again. One query covers the whole backlog, so a long outage does not turn
 * into a queue of round trips in front of the notices. A delete needs no
 * check, because nobody can rejoin a server that no longer exists. If the
 * check itself fails the notices go out as they were: the removals did
 * happen, and a tab that keeps a server it lost is the bug this frame exists
 * to fix.
 */
export async function flushServerRemovedRetries(
  now = Date.now(),
): Promise<void> {
  if (serverRemovedRetryTimer) {
    clearTimeout(serverRemovedRetryTimer);
    serverRemovedRetryTimer = null;
  }
  const batch = pendingServerRemoved
    .splice(0)
    .filter((entry) => now - entry.firstAt <= SERVER_REMOVED_RETRY_WINDOW_MS);
  if (!isBusEnabled()) {
    return;
  }
  if (!isBusConnected()) {
    // Still down: hold everything that is not yet too old for another round.
    for (const entry of batch) {
      queueServerRemovedRetry(entry);
    }
    return;
  }
  const pairs = batch
    .filter((entry) => entry.frame.reason !== "deleted")
    .flatMap((entry) =>
      entry.userIds.map((userId) => ({
        serverId: entry.frame.serverId,
        userId,
      })),
    );
  let back = new Set<string>();
  if (pairs.length > 0) {
    try {
      back = await listCurrentMemberships(pairs);
    } catch {
      // See above: send them as they were.
    }
  }
  for (const entry of batch) {
    const userIds =
      entry.frame.reason === "deleted"
        ? entry.userIds
        : entry.userIds.filter(
            (id) => !back.has(`${entry.frame.serverId}:${id}`),
          );
    if (userIds.length > 0) {
      publishServerRemoved({ ...entry, userIds });
    }
  }
}

/** Test seam: forget anything queued, and the timer with it. */
export function resetServerRemovedRetries(): void {
  pendingServerRemoved.length = 0;
  if (serverRemovedRetryTimer) {
    clearTimeout(serverRemovedRetryTimer);
    serverRemovedRetryTimer = null;
  }
}

/** The local half, and the only thing a bus frame may call. See above. */
export function deliverServerRemoved(
  frame: ServerRemoved,
  userIds: readonly string[],
): void {
  const addressed = new Set(userIds);
  broadcastEncoded(socketsOfUsers(addressed), encodeFrame(frame));
}

/**
 * The rail was reordered: tell every socket this account holds, so its other
 * tabs and its phone follow. `origin` is the saving tab's own id, echoed so it
 * can skip the frame (it already shows this order, and re-applying it could
 * undo a second drag made while the save was in the air).
 *
 * Fire-and-forget and NOT retried when the bus is down, unlike
 * `server-removed`: the order is the account's own state, each tab re-reads
 * the list when it reconnects, and the next save sends a newer frame.
 */
export function notifyServerOrder(
  userId: string,
  serverIds: readonly string[],
  origin?: string,
): void {
  const frame: ServerOrderUpdate = {
    type: "server-order-update",
    serverIds: [...serverIds],
    ...(origin ? { origin } : {}),
  };
  deliverServerOrder(frame, userId);
  if (isBusEnabled()) {
    publishToCluster(SERVER_ORDER_TOPIC, { frame, userId });
  }
}

/** The local half, and the only thing a bus frame may call. */
function deliverServerOrder(frame: ServerOrderUpdate, userId: string): void {
  const payload = encode(frame);
  forEachSocketOfUser(userId, (socket) => {
    if (socket.readyState === 1) {
      socket.send(payload);
    }
  });
}

/**
 * Tell every connected member of a server that their resolved bits may have
 * changed. Bumps `permissions_version` first so the frame is always newer
 * than the snapshot the client already holds; a same-version ping would be
 * dropped. Content-free otherwise: each client refetches
 * `GET /api/servers/:id/permissions`. Same addressing as `friend-activity`
 * (per member, never a channel fan-out), same fire-and-forget.
 */
export async function notifyPermissionsUpdate(
  serverId: string,
): Promise<void> {
  const version = await bumpPermissionsVersion(serverId);
  const memberIds = await listServerMemberIds(serverId);
  deliverPermissionsUpdate(serverId, version, memberIds);
  if (isBusEnabled()) {
    publishToCluster(PERMISSIONS_TOPIC, {
      type: "permissions-update",
      serverId,
      version,
    });
  }
}

/**
 * In-process subscribers to "this server's permissions changed". Voice uses
 * it to re-resolve SPEAK for the people already in that server's rooms. A
 * listener registry rather than a direct call so `voice.ts`, which already
 * imports this module, does not have to be imported back. Runs for the local
 * bump and for one relayed over the cluster bus alike, because both go
 * through `deliverPermissionsUpdate`.
 */
const permissionsListeners = new Set<(serverId: string) => void>();

export function onPermissionsUpdate(
  listener: (serverId: string) => void,
): () => void {
  permissionsListeners.add(listener);
  return () => {
    permissionsListeners.delete(listener);
  };
}

/**
 * Test seam and the half that runs on EVERY instance: the local bump calls
 * this directly, and `subscribeToCluster(PERMISSIONS_TOPIC, ...)` below
 * calls it again on every other instance once membership over there resolves
 * — the same shape `servers.ts`'s `invalidateServerAudienceLocally` uses for
 * the same reason. That is why the two cache invalidations below live here
 * and not in `notifyPermissionsUpdate`: a call placed there only ever runs
 * on the instance an overwrite change originated on, leaving every other
 * instance's `canAccessChannel` cache (services/users.ts) answering with a
 * revoked overwrite for up to 30s when `CLUSTER_BUS` is on. Membership is
 * passed in so unit tests need no DB.
 */
export function deliverPermissionsUpdate(
  serverId: string,
  version: number,
  memberIds: readonly string[],
): void {
  // An overwrite change can move `listChannels`' per-viewer answer without
  // touching the `channels` table row itself, so nothing in `servers.ts`'s
  // own write paths would otherwise catch it. Read-cache.ts's cached columns
  // don't currently encode visibility, so this is a no-op query saved rather
  // than a correctness fix today — but it keeps the invalidation table
  // honest if that ever changes, and it costs one Map scan on an
  // already-rare event.
  //
  // An overwrite change ALSO moves `canAccessChannel`'s answer, without
  // touching `channel_members` or `is_private` — the one write this cache
  // needs a hook for that `servers.ts`'s own invalidation chokepoints do not
  // already cover (see `services/users.ts`).
  //
  // Guarded, not bare calls: this function is this file's own test seam
  // (see the doc comment above), and a couple of suites in this file's test
  // tree mock `../services/servers.js` down to the handful of exports they
  // need to exercise the fan-out itself, predating these two invalidations
  // — the identical problem, and the identical fix, as `onAudienceInvalidated`
  // in `ws/voice.ts`: vitest's mock proxy throws on the mere property read
  // of an export the factory never declared, even inside a `typeof` check.
  try {
    invalidateServerChannelList(serverId);
    invalidateChannelAccessForServer();
  } catch {
    // Mocked without one or both exports — see above.
  }
  for (const listener of permissionsListeners) {
    try {
      listener(serverId);
    } catch (error) {
      console.error("[ws] permissions-update listener failed:", error);
    }
  }
  const allowed = new Set(memberIds);
  const payload = encodeFrame({
    type: "permissions-update",
    serverId,
    version,
  } as const);
  broadcastEncoded(socketsOfUsers(allowed), payload);
}

/**
 * Tell every connected member of a server that Baú changed. Content-free:
 * each client refetches `GET /api/servers/:id/home/posts`. Same addressing as
 * permissions-update (per member, never a channel fan-out).
 */
export async function notifyCommunityHomeUpdate(
  serverId: string,
): Promise<void> {
  const memberIds = await listServerMemberIds(serverId);
  deliverCommunityHomeUpdate(serverId, memberIds);
  if (isBusEnabled()) {
    publishToCluster(COMMUNITY_HOME_TOPIC, {
      type: "community-home-update",
      serverId,
    });
  }
}

/**
 * The owner flipped the server's Baú switch: the new value and its
 * `servers.community_home_version`, bumped in the same UPDATE.
 */
export interface CommunityHomeSwitch {
  enabled: boolean;
  version: number;
}

/**
 * Waits between attempts to reach members after a failed member lookup or a
 * bus that was down. Bounded: past the last one the member's app still
 * catches up on its next reconnect (it re-reads the config then).
 */
export const COMMUNITY_HOME_SWITCH_RETRY_MS: readonly number[] = [
  2_000, 10_000, 30_000,
];

/**
 * The newest switch version this process was asked to deliver, per server. A
 * retry for an older version stands down once a newer one exists: the client
 * would ignore it anyway, so it is only saved work. One small integer per
 * server whose switch moved since boot, so it is never pruned.
 */
const newestCommunityHomeSwitch = new Map<string, number>();

function noteCommunityHomeSwitch(serverId: string, version: number): void {
  const newest = newestCommunityHomeSwitch.get(serverId);
  if (newest === undefined || version > newest) {
    newestCommunityHomeSwitch.set(serverId, version);
  }
}

function isSupersededSwitch(serverId: string, version: number): boolean {
  return (newestCommunityHomeSwitch.get(serverId) ?? version) > version;
}

function retryLater(delayMs: number, run: () => void): void {
  const timer = setTimeout(run, delayMs);
  // A pending retry must never be why a process refuses to exit.
  timer.unref?.();
}

/**
 * Tell every connected member the switch's new value, on this instance and
 * (with `CLUSTER_BUS`) on every other one.
 *
 * Never rejects, and retries what failed in the background: the owner's write
 * has already committed, and a member who misses this frame would otherwise
 * keep the old value until a reload. Retrying is safe because the client
 * applies a value only when its version is higher than the one it holds, so a
 * frame delivered twice, late or out of order changes nothing.
 *
 * Resolves after the first local attempt, so the owner's response waits for
 * one member lookup at most, never for the retries.
 */
export async function notifyCommunityHomeSwitch(
  serverId: string,
  change: CommunityHomeSwitch,
): Promise<void> {
  noteCommunityHomeSwitch(serverId, change.version);
  if (isBusEnabled()) {
    publishCommunityHomeSwitch(serverId, change, 0);
  }
  await deliverCommunityHomeSwitch(serverId, change, 0);
}

/**
 * `publishToCluster` swallows a failed publish, so the bus's own connection
 * state is what says whether the other instances heard this. Same one-shot
 * reasoning as the watch party reminders in `services/channel-sessions.ts`.
 */
function publishCommunityHomeSwitch(
  serverId: string,
  change: CommunityHomeSwitch,
  attempt: number,
): void {
  if (isSupersededSwitch(serverId, change.version)) {
    return;
  }
  publishToCluster(COMMUNITY_HOME_TOPIC, {
    type: "community-home-update",
    serverId,
    enabled: change.enabled,
    version: change.version,
  });
  if (isBusConnected()) {
    return;
  }
  const delayMs = COMMUNITY_HOME_SWITCH_RETRY_MS[attempt];
  if (delayMs === undefined) {
    console.error(
      `[ws] community-home switch publish gave up for server ${serverId}`,
    );
    return;
  }
  retryLater(delayMs, () => {
    publishCommunityHomeSwitch(serverId, change, attempt + 1);
  });
}

/**
 * This instance's members. Used for the local half and for a frame relayed
 * from another instance, so a failed lookup on either side is retried.
 */
async function deliverCommunityHomeSwitch(
  serverId: string,
  change: CommunityHomeSwitch,
  attempt: number,
): Promise<void> {
  if (isSupersededSwitch(serverId, change.version)) {
    return;
  }
  try {
    const memberIds = await listServerMemberIds(serverId);
    deliverCommunityHomeUpdate(serverId, memberIds, change);
  } catch (error) {
    const delayMs = COMMUNITY_HOME_SWITCH_RETRY_MS[attempt];
    if (delayMs === undefined) {
      console.error(
        `[ws] community-home switch delivery gave up for server ${serverId}:`,
        error,
      );
      return;
    }
    console.error(
      `[ws] community-home switch delivery failed for server ${serverId}, retrying in ${delayMs}ms:`,
      error,
    );
    retryLater(delayMs, () => {
      void deliverCommunityHomeSwitch(serverId, change, attempt + 1);
    });
  }
}

/**
 * `change` rides along only when the owner flipped the server's Baú switch,
 * so members with the app open learn the new value without reloading.
 */
export function deliverCommunityHomeUpdate(
  serverId: string,
  memberIds: readonly string[],
  change?: CommunityHomeSwitch,
): void {
  const allowed = new Set(memberIds);
  const payload = encodeFrame({
    type: "community-home-update",
    serverId,
    ...(change === undefined
      ? {}
      : { enabled: change.enabled, version: change.version }),
  } as const);
  broadcastEncoded(socketsOfUsers(allowed), payload);
}

/**
 * Who hears that a server's channel list changed. `server` is every member,
 * resolved on each instance from `server_members`; `users` is an explicit
 * list, for a change nobody else can see.
 */
export type ChannelsUpdateAudience =
  | { kind: "server"; memberIds: readonly string[] }
  | { kind: "users"; userIds: readonly string[] };

/**
 * The frame on the bus. Internal to the API instances, never sent to a
 * client, which always gets the content-free `channelsUpdateSchema` shape.
 * `userIds` present means "only these", absent means "every member". The bus
 * spills a payload past NOTIFY's cap into a table (`bus-postgres.ts`), so a
 * long list is fine. No build on `main` subscribes to this topic, so no
 * older instance can read the frame and drop the list, widening delivery.
 */
const channelsUpdateBusSchema = channelsUpdateSchema.extend({
  userIds: z.array(z.string()).optional(),
});

/**
 * How long a failing lookup is retried before the nudge is given up: about
 * four seconds in all. A mutation has already committed when this runs, and
 * the frame is ephemeral, so one transient database error must not cost every
 * member their refresh. Short on purpose: with the breaker open each attempt
 * fails fast, and a member who misses the nudge still gets the change on
 * their next refetch.
 */
const CHANNELS_UPDATE_RETRY_MS = [250, 1_000, 3_000] as const;

async function withChannelsUpdateRetry<T>(read: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await read();
    } catch (error) {
      const wait = CHANNELS_UPDATE_RETRY_MS[attempt];
      if (wait === undefined) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}

/**
 * Everyone who can see at least one of these channels, or `server` when that
 * is every member. Visibility is the same `channelVisibleSql` predicate the
 * list itself is filtered by (`readChannelsUpdateAudience`), so the people
 * nudged are exactly the people whose refetch can come back different: a member who
 * cannot see a private channel is not told that it was created, renamed,
 * moved or deleted.
 *
 * `carriesChildren` is for a move or a delete, which takes a category's
 * children with it (or files them back at the top level). Visibility does not
 * inherit from a category, so a member who can see a child and not the
 * category still sees that child move, and is in the audience.
 *
 * A channel that no longer exists contributes nobody, which is why a delete
 * resolves its audience before the row goes.
 */
export async function resolveChannelsUpdateAudience(
  serverId: string,
  channelIds: readonly string[],
  options: { carriesChildren?: boolean } = {},
): Promise<ChannelsUpdateAudience> {
  const { memberIds, viewerIds } = await readChannelsUpdateAudience(
    serverId,
    channelIds,
    options.carriesChildren === true,
  );
  if (viewerIds.length >= memberIds.length) {
    return { kind: "server", memberIds };
  }
  return { kind: "users", userIds: viewerIds };
}

/** Anyone in either. Every member in either one is every member. */
export function mergeChannelsUpdateAudiences(
  a: ChannelsUpdateAudience,
  b: ChannelsUpdateAudience,
): ChannelsUpdateAudience {
  if (a.kind === "server") {
    return a;
  }
  if (b.kind === "server") {
    return b;
  }
  return { kind: "users", userIds: [...new Set([...a.userIds, ...b.userIds])] };
}

/**
 * Tell the members who can see a change to a server's channel list that it
 * changed: a channel was created, renamed, edited, moved or deleted. The frame
 * itself is content-free, like `permissions-update`: it names no channel, and
 * each client refetches `GET /api/servers/:id/channels`, which applies privacy
 * and VIEW_CHANNEL overwrites per viewer.
 *
 * Addressed to the channel's audience, not the whole server: a nudge that
 * changes nothing on a member's sidebar would still tell them that something
 * they cannot see just changed. `channelIds` is read after the write; `before`
 * is an audience resolved before it, for a delete (the row is gone after) and
 * a privacy flip (the people who just lost the channel must see it go).
 *
 * Fails closed. If the audience cannot be read after the retries, nobody is
 * nudged and the error is thrown for the caller to log. Falling back to the
 * whole server would be the leak this addressing exists to prevent.
 * Fire-and-forget from the routes.
 */
export async function notifyChannelsUpdate(
  serverId: string,
  change: {
    channelIds: readonly string[];
    carriesChildren?: boolean;
    before?: ChannelsUpdateAudience | null;
  },
): Promise<void> {
  const after =
    change.channelIds.length > 0
      ? await withChannelsUpdateRetry(() =>
          resolveChannelsUpdateAudience(serverId, change.channelIds, {
            carriesChildren: change.carriesChildren,
          }),
        )
      : null;
  const audience =
    after && change.before
      ? mergeChannelsUpdateAudiences(after, change.before)
      : (after ?? change.before);
  if (!audience) {
    return;
  }
  if (audience.kind === "server") {
    deliverChannelsUpdate(serverId, audience.memberIds);
    if (isBusEnabled()) {
      // No member ids: the receiving instance resolves membership itself, as
      // `permissions-update` does, so a big server's list never rides the bus.
      publishToCluster(CHANNELS_TOPIC, { type: "channels-update", serverId });
    }
    return;
  }
  deliverChannelsUpdate(serverId, audience.userIds);
  if (isBusEnabled()) {
    // Always published, even with nobody on the list: every instance still
    // has to drop its cached copy of the list.
    publishToCluster(CHANNELS_TOPIC, {
      type: "channels-update",
      serverId,
      userIds: [...audience.userIds],
    });
  }
}

/**
 * The half that runs on EVERY instance: the origin calls it directly and
 * `subscribeToCluster(CHANNELS_TOPIC, ...)` calls it on the others. The
 * channel list read cache (`servers.ts`) is per process, so each instance
 * drops its own copy here, before the frame goes out, or a member whose
 * socket and refetch both land on a sibling would read the list from before
 * the write. Guarded for the same reason as in `deliverPermissionsUpdate`:
 * this file's tests mock `servers.js` without the export.
 */
export function deliverChannelsUpdate(
  serverId: string,
  recipientIds: readonly string[],
): void {
  try {
    invalidateServerChannelList(serverId);
  } catch {
    // Mocked without the export; see above.
  }
  const allowed = new Set(recipientIds);
  const payload = encodeFrame({ type: "channels-update", serverId } as const);
  broadcastEncoded(socketsOfUsers(allowed), payload);
}

/**
 * Broadcast a message deletion to everyone currently viewing the channel.
 * Called from the HTTP moderation endpoint, so there is no sender socket.
 */
export function broadcastMessageDeleted(channelId: string, messageId: string) {
  broadcastToChannel(channelId, {
    type: "message-deleted",
    channelId,
    messageId,
  });
}

/**
 * Who an eviction applies to. A plain data description rather than a predicate
 * *because it has to cross the bus*: an eviction that only ran on the instance
 * that handled the HTTP request would leave a kicked, banned or newly excluded
 * user still receiving the channel's messages from every other instance. A
 * closure cannot be published; this can.
 *
 * Exactly one field is set by every caller. Both empty means "everyone".
 */
export interface EvictionScope {
  /** Evict only these users. */
  onlyUserIds?: string[];
  /** Evict everyone except these users. */
  exceptUserIds?: string[];
}

/**
 * Compiled once per eviction rather than tested per connection: the "except"
 * list is every user with access to a channel, and the loop below runs over
 * every connection on the process.
 */
function scopePredicate(scope?: EvictionScope): (userId: string) => boolean {
  if (!scope) {
    return () => true;
  }
  const only = scope.onlyUserIds ? new Set(scope.onlyUserIds) : null;
  const except = scope.exceptUserIds ? new Set(scope.exceptUserIds) : null;
  return (userId) => (!only || only.has(userId)) && !except?.has(userId);
}

/**
 * Force everyone out of a channel's live view. Called when a channel is deleted
 * or a member loses access, so a revoked user stops receiving broadcasts without
 * having to reconnect.
 */
export function evictChannelViewers(
  channelId: string,
  scope?: EvictionScope,
): void {
  evictChannelViewersLocally(channelId, scope);
  saveHlsRevocation([channelId], scope);
  if (isBusEnabled()) {
    publishToCluster(EVICT_TOPIC, { kind: "channel", channelId, scope });
  }
}

function evictChannelViewersLocally(
  channelId: string,
  scope?: EvictionScope,
): void {
  // The live stream is a view of this channel like any other, so losing the
  // channel loses the stream. Recorded here rather than at each caller for
  // two reasons: this function is already reached from every seam that takes
  // access away (ban, kick, a channel going private, a role losing VIEW),
  // and the `chat.evict` bus handler calls it on every OTHER instance too, so
  // revocation crosses machines with no second topic to keep in step.
  // See `voice/hls-revocation.ts`.
  revokeHlsAccess(channelId, scope);
  // Somebody left or closed this conversation: whoever types next is told
  // the current participants, not the ones cached a few seconds ago.
  forgetConversationTypingAudience(channelId);
  const matches = scopePredicate(scope);
  for (const conn of connections.values()) {
    if (!matches(conn.user.id)) {
      continue;
    }
    // --- threads --- the secondary slot is a live view like any other, and a
    // revoked viewer must lose it the same instant they lose the primary one.
    if (conn.threadChannelId === channelId) {
      leaveThread(conn);
    }
    if (conn.channelId === channelId) {
      leaveChannel(conn);
    }
  }
}

/** Drop a user out of any channel view belonging to the given channel ids. */
export function evictUserFromChannels(
  userId: string,
  channelIds: Set<string>,
): void {
  evictUserFromChannelsLocally(userId, channelIds);
  saveHlsRevocation(channelIds, { onlyUserIds: [userId] });
  if (isBusEnabled()) {
    publishToCluster(EVICT_TOPIC, {
      kind: "user",
      userId,
      channelIds: [...channelIds],
    });
  }
}

function evictUserFromChannelsLocally(
  userId: string,
  channelIds: Set<string>,
): void {
  // Same reasoning as `evictChannelViewersLocally`: this person just lost
  // these channels, so their playlist tokens for them stop working now.
  revokeHlsAccessForUser(userId, channelIds);
  for (const conn of connections.values()) {
    if (conn.user.id !== userId) {
      continue;
    }
    // --- threads --- a kick or ban evicts by the server's whole channel-id
    // set, which includes thread rows, so the panel closes with the channel.
    if (conn.threadChannelId && channelIds.has(conn.threadChannelId)) {
      leaveThread(conn);
    }
    if (conn.channelId && channelIds.has(conn.channelId)) {
      leaveChannel(conn);
    }
  }
}

/**
 * A conversation's typing frame, for the participants' LISTS: every socket of
 * every recipient this process holds, except the ones already viewing the
 * channel (they got it from `channelPresence`). Addressed by account because a
 * list is not a channel view. At most nine recipients (`DM_MAX_RECIPIENTS`),
 * so this is a handful of map lookups per frame. Droppable like the viewers'
 * copy.
 */
function deliverTypingToLists(
  channelId: string,
  encoded: Buffer,
  recipients: readonly string[],
): void {
  const viewers = channelPresence.get(channelId);
  const targets: WebSocket[] = [];
  for (const userId of recipients) {
    forEachSocketOfUser(userId, (socket) => {
      const conn = connections.get(socket);
      if (conn && viewers?.has(conn)) {
        return;
      }
      targets.push(socket);
    });
  }
  broadcastEncoded(targets, encoded, { droppable: true });
}

/**
 * Tell everyone who can see this channel — but is not looking at it right now —
 * that something arrived, so their unread badge updates without a refresh. The
 * payload carries no message content.
 */
async function notifyChannelActivity(
  channelId: string,
  authorId: string,
  mentions: string[],
  repliedToUserId?: string | null,
  options?: {
    webPush?: boolean;
    mentionEveryone?: boolean;
    mentionHereUserIds?: readonly string[];
    /**
     * Accounts the message's `message_mentions` rows were written for
     * (`mention_ids_from_db`). Absent with the flag off, and from a sibling
     * running a build that predates it. A role mention is resolved to people
     * only in that table, so this is how a role member's live mention flag and
     * push learn they were addressed. Additive to the username match.
     */
    mentionedUserIds?: readonly string[];
    /**
     * The redacted preview of the message that caused this activity, for a
     * conversation only. Null/absent for a server channel, an
     * attachment-only message, or a message this instance has no preview
     * for (the cluster-bus relay, when it does not carry one). Whether an
     * individual recipient actually sees it is still gated per-recipient
     * below, on their own `notifications.previewInApp`.
     */
    preview?: { authorId: string; authorName: string } & MessagePreview;
    /**
     * The message is a system message (`nudge`). Rides the frame so a client
     * not looking at the conversation can say who called for its attention,
     * and the push so the lock screen says so too. Only a nudge is spoken
     * of here; the other system kinds (an app's timeline card) are ordinary
     * activity as far as this frame and the push are concerned.
     */
    systemKind?: "nudge" | null;
  },
): Promise<void> {
  const [audience, blockers] = await Promise.all([
    getChannelAudience(channelId),
    listBlockersOf(authorId),
  ]);
  if (!audience) {
    return;
  }

  // Mentions arrive already extracted rather than as the message body: the
  // cluster frame for this fan-out carries them, and shipping a 4000-character
  // body over the bus purely to re-run the same regex on the other side would
  // be both larger and slower.
  const mentioned = new Set(mentions);
  const hereIds = new Set(options?.mentionHereUserIds ?? []);
  const recordedIds = new Set(options?.mentionedUserIds ?? []);

  // A conversation is small (at most nine other people), so a preference read
  // per recipient here is a handful of queries on the rare frame that carries
  // a preview — never the server-channel path, which never reaches this.
  const canShowPreview =
    options?.preview != null &&
    !options.preview.isAttachment &&
    (audience.kind === "dm" || audience.kind === "group");
  // A failed preference read must not take the whole fan-out down with it —
  // this is only the narrowing for whether a card's text is shown, not
  // whether it is sent at all. Falling back to "nobody sees a preview this
  // round" is the safe direction: the badge and the count still land.
  const previewWantedBy = canShowPreview
    ? await (async () => {
        const recipientIds = audience.userIds.filter((id) => id !== authorId);
        try {
          const preferences = await getPreferencesForUsers(recipientIds);
          return new Set(
            recipientIds.filter(
              (id) => preferences.get(id)?.notifications?.previewInApp !== false,
            ),
          );
        } catch (error) {
          console.error("[chat] preview preference read failed:", error);
          return new Set<string>();
        }
      })()
    : null;

  forEachAuthenticatedSocket((socket, user) => {
    if (socket.readyState !== 1 || user.id === authorId) {
      return;
    }
    // `audience.has`, not a Set built from `audience.userIds`: the audience is
    // cached and shared between messages, so materialising it here would put
    // one allocation per *member of the server* back on the path this cache
    // exists to take it off.
    if (!audience.has(user.id)) {
      return;
    }
    // Somebody who blocked this author gets no badge from them. The message is
    // still delivered and still readable behind the client's curtain — what a
    // block takes away is the notification, which is the part that reaches you
    // whether you were looking or not.
    if (blockers.has(user.id)) {
      return;
    }
    if (connections.get(socket)?.channelId === channelId) {
      return;
    }
    socket.send(
      encode({
        type: "channel-activity",
        // Null for a conversation. Guessing a server here would file a private
        // conversation's badge into a public sidebar.
        serverId: audience.serverId,
        kind: audience.kind,
        channelId,
        // Being answered is a mention here for the same reason it is one in
        // `message_mentions`: otherwise the live badge and the badge you get
        // after a refresh disagree about the same message.
        mention:
          user.id === repliedToUserId ||
          Boolean(user.username && mentioned.has(user.username)) ||
          options?.mentionEveryone === true ||
          hereIds.has(user.id) ||
          recordedIds.has(user.id),
        ...(previewWantedBy?.has(user.id)
          ? {
              preview: options!.preview!.preview,
              authorName: options!.preview!.authorName,
              authorId: options!.preview!.authorId,
            }
          : {}),
        // Not content: "this was a nudge" is the whole of it, and a person who
        // hid previews still gets the shake. Left out for an ordinary message,
        // so that frame is byte for byte what it was.
        ...(options?.systemKind ? { systemKind: options.systemKind } : {}),
      }),
    );
  });

  // The Web Push leg of the same decision. It is handed this function's
  // conclusions — the audience, the blockers, the mentions — rather than
  // re-deriving any of them, and adds only the narrowing that is push's own:
  // no live socket anywhere in the cluster, not on DND, level allows it.
  // Inert unless VAPID keys are configured; fire-and-forget so the socket
  // fan-out never waits on a push vendor.
  if (options?.webPush !== false) {
    pushChannelActivity({
      channelId,
      audience,
      authorId,
      mentionedUsernames: mentions,
      repliedToUserId: repliedToUserId ?? null,
      blockerIds: blockers,
      mentionEveryone: options?.mentionEveryone === true,
      mentionHereUserIds: options?.mentionHereUserIds ?? [],
      mentionedUserIds: options?.mentionedUserIds ?? [],
      // A conversation's voice note says so on the lock screen. Read off the
      // preview, which only a conversation carries; never waits on anything.
      voiceDurationMs: options?.preview?.isVoice
        ? options.preview.voiceDurationMs
        : null,
      systemKind: options?.systemKind ?? null,
    });
  }
}

// --- forums ---
//
// The forum list's live rows. Every frame goes to the FORUM through
// `broadcastToChannel`, so it crosses to the sibling instance on the channel
// relay like any channel frame (both types are in `CHAT_SERVER_MESSAGE_TYPES`,
// which is what lets the receiving side accept them).

/**
 * Staff saved the forum's tags or settings: the new copy to everyone viewing
 * the forum, so an open composer follows "Exigir pelo menos uma tag" live.
 */
export function announceForumConfig(
  forumId: string,
  update: { tags?: ForumTag[]; settings?: ForumSettings },
): void {
  broadcastToChannel(forumId, {
    type: "forum-config-update",
    forumId,
    ...update,
  });
}

/** A post appeared or changed: retitled, retagged, pinned, bumped, resolved. */
export function announceForumPostUpdate(post: ForumPostSummary): void {
  broadcastToChannel(post.forumId, {
    type: "forum-post-upsert",
    forumId: post.forumId,
    post,
  });
}

/**
 * A post was just published: its row for the forum's viewers, and the
 * forum's unread dot for everyone else who can see it. The activity frame is
 * the same content-free `channel-activity` a message sends (a server
 * channel's frame never carries a preview), and it pings nobody: a new post
 * records no mentions on the forum, and the opening message's own mentions
 * already went out on the post's id.
 */
export async function announceForumPost(
  post: ForumPostSummary,
  authorId: string,
): Promise<void> {
  announceForumPostUpdate(post);
  if (isBusEnabled()) {
    publishToCluster(ACTIVITY_TOPIC, {
      channelId: post.forumId,
      authorId,
      mentions: [],
      repliedToUserId: null,
      preview: null,
    });
  }
  await notifyChannelActivity(post.forumId, authorId, [], null, {
    webPush: false,
  });
}

/** A post was deleted: the forum's list drops the row, an open panel closes. */
export function announceForumPostRemoved(forumId: string, postId: string): void {
  const frame = { type: "forum-post-removed" as const, forumId, postId };
  broadcastToChannel(forumId, frame);
  broadcastToChannel(postId, frame);
}

// --- jam ---
//
// A jam channel's live songs and tracks. One function for all seven frames
// (`jam.ts`): every one goes to the CHANNEL through `broadcastToChannel`, so it
// reaches viewers on the sibling instance on the channel relay like any
// channel frame (the seven types are in `CHAT_SERVER_MESSAGE_TYPES`, which is
// what lets the receiving side accept them). The audience is whoever joined the
// channel, and `join-channel` checks they may see it.
export function announceJam(frame: JamFrame): void {
  broadcastToChannel(frame.channelId, frame);
}

/**
 * Posts with a bump or a refresh in flight on this process, the newest message
 * time that arrived while it ran, and whether somebody asked for a plain
 * re-read of the summary. A burst of replies (or deletes) on one post costs
 * one round in flight plus one trailing round, not one summary read per event,
 * and rounds for one post never overlap, so a slow read can never announce an
 * older summary after a newer one.
 */
interface ForumBumpState {
  latest: Date | null;
  refresh: boolean;
  done?: Promise<void>;
}
const forumBumps = new Map<string, ForumBumpState>();

/** Test seam: wait for every bump in flight on this process to land. */
export async function settleForumBumps(): Promise<void> {
  while (forumBumps.size > 0) {
    await Promise.all([...forumBumps.values()].map((state) => state.done));
  }
}

/**
 * The bump, after a message landed in a thread channel. Fire and forget: the
 * send never waits on the post's summary (its reply count and thumbnail are
 * reads over the post), and never fails because of it. The message is already
 * stored and fanned out; a list one reply behind until the next bump is the
 * cost of a database hiccup here.
 */
function bumpForumPost(postId: string, at: Date): void {
  queueForumRound(postId, at, false);
}

/**
 * A message in a post was deleted: nothing bumped, but the card's reply count,
 * preview and accepted-answer quote all read from messages, so the summary is
 * re-read and announced. Same queue as the bump, so it is ordered with it.
 * Fire and forget; a chat thread (no summary) announces nothing.
 */
export function refreshForumPostSummary(postId: string): void {
  queueForumRound(postId, null, true);
}

function queueForumRound(postId: string, at: Date | null, refresh: boolean): void {
  const running = forumBumps.get(postId);
  if (running) {
    if (at && (!running.latest || at > running.latest)) {
      running.latest = at;
    }
    running.refresh = running.refresh || refresh;
    return;
  }
  const state: ForumBumpState = { latest: null, refresh: false };
  forumBumps.set(postId, state);
  state.done = (async () => {
    let next: { at: Date | null; refresh: boolean } | null = { at, refresh };
    try {
      while (next) {
        // Each round on its own: a failed summary read must not drop a reply
        // that arrived meanwhile, whose time is the next round's bump.
        try {
          if (next.at) {
            // A failed bump must not swallow a queued refresh, whose delete
            // already committed: the summary below is still read for it.
            try {
              const forumId = await bumpForumPostActivity(postId, next.at);
              if (!forumId && !next.refresh && !state.refresh) {
                // A chat thread, or a shell: nothing listed moved, nor will.
                return;
              }
            } catch (error) {
              // `state.refresh` is a delete that landed while the bump ran.
              if (!next.refresh && !state.refresh) {
                throw error;
              }
              console.error("[forums] bump failed:", error);
            }
          }
          const summary = await getForumPostSummary(postId);
          if (summary) {
            if (next.refresh) {
              invalidateForumList(summary.forumId);
            }
            announceForumPostUpdate(summary);
          }
        } catch (error) {
          console.error("[forums] bump failed:", error);
        }
        next =
          state.latest || state.refresh ? { at: state.latest, refresh: state.refresh } : null;
        state.latest = null;
        state.refresh = false;
      }
    } finally {
      forumBumps.delete(postId);
    }
  })();
}

/**
 * Make a hit's after-effects live: fan the alert post out to the channel the
 * moderators chose, and take a timed-out author out of this server's voice
 * rooms the way the moderator route does. Shared by the socket send and the
 * HTTP edit, and safe to call with nothing to do.
 */
export async function applyAutomodEffects(
  effects: AutomodHitEffects,
): Promise<void> {
  if (effects.alert) {
    broadcastToChannel(effects.alert.channel_id, {
      type: "message-broadcast",
      message: mapMessage(effects.alert),
    });
  }
  if (effects.timeout) {
    // voice.ts imports this module, so the eviction is resolved at call time
    // rather than at load: a static import here is a cycle that leaves
    // `permissionsListeners` uninitialised when voice.ts subscribes to it.
    const { evictVoiceUser } = await import("./voice.js");
    const channelIds = await listServerChannelIds(effects.timeout.serverId);
    evictVoiceUser(effects.timeout.userId, channelIds);
  }
}

/**
 * Tell a timed-out sender why their frame went nowhere.
 *
 * A WebSocket frame has no status code, so a refusal that is not answered
 * becomes a red bubble after the client's send timer expires. Timeouts use
 * `sanction-notice`. Ordinary `message-create` refusals use `message-rejected`
 * below. A malformed frame can still drop silently.
 *
 * `sanction-notice` is not a member of `CHAT_SERVER_MESSAGE_TYPES` — see the
 * note on `sanctionNoticeSchema` in shared. It is sent regardless, because a
 * frame a client drops costs nothing and a frame that was never sent can never
 * be rendered.
 */
function sendSanctionNotice(
  socket: WebSocket,
  channelId: string,
  timeout: ActiveTimeout,
): void {
  if (socket.readyState !== 1) {
    return;
  }
  socket.send(
    JSON.stringify({
      type: "sanction-notice",
      sanction: "timeout",
      serverId: timeout.serverId,
      channelId,
      expiresAt: timeout.expiresAt.toISOString(),
      reason: timeout.reason,
      message: timeoutMessage(timeout),
    }),
  );
}

/**
 * Tell the sender a `message-create` will not land.
 *
 * Same addressing as `sendSanctionNotice`: this socket only. The reasons
 * cover the early returns of `message-create`. A blocked DM uses
 * `undeliverable`, never a block-specific token.
 */
function sendMessageRejected(
  socket: WebSocket,
  channelId: string,
  nonce: string | undefined,
  reason: MessageRejectReason,
  retryAfterMs?: number,
  automodMessage?: string,
): void {
  if (socket.readyState !== 1) {
    return;
  }
  socket.send(
    encode({
      type: "message-rejected",
      channelId,
      reason,
      ...(nonce ? { nonce } : {}),
      ...(retryAfterMs && retryAfterMs > 0 ? { retryAfterMs } : {}),
      ...(automodMessage ? { automodMessage } : {}),
    }),
  );
}

/**
 * Tell the sender their nudge did not land, and count why. This socket only,
 * like `sendMessageRejected`: never the channel, never the bus.
 */
function sendNudgeRefused(
  socket: WebSocket,
  channelId: string,
  nonce: string | undefined,
  reason: NudgeRefusalReason,
  retryAfterMs?: number,
): void {
  recordNudgeRefused(reason);
  if (socket.readyState !== 1) {
    return;
  }
  socket.send(
    encode({
      type: "nudge-refused",
      channelId,
      reason,
      ...(nonce ? { nonce } : {}),
      ...(retryAfterMs && retryAfterMs > 0
        ? { retryAfterMs: Math.ceil(retryAfterMs) }
        : {}),
    }),
  );
}

/**
 * Chamar a atenção. The rules are `decideNudge`'s; once they pass, the nudge
 * is an ordinary send with a fixed body and `systemKind: "nudge"`, so it goes
 * through every check `postChannelMessage` makes (access, the block guard
 * again, the closed-1:1 restore) and out through the same broadcast, cluster
 * relay, `channel-activity` and push as a typed message. Success is therefore
 * not a frame of its own: the sender learns it landed from the echo of the
 * stored message, exactly like a text.
 */
async function handleNudge(
  conn: ChatConnection,
  frame: NudgeFrame,
): Promise<void> {
  // Every frame spends an attempt before anything reads the database, and
  // nothing reads it while the feature is off.
  const attempt = takeNudgeAttempt(conn.user.id);
  if (!attempt.ok) {
    sendNudgeRefused(
      conn.socket,
      frame.channelId,
      frame.nonce,
      "cooldown",
      attempt.retryAfterMs,
    );
    return;
  }
  if (!isEnabled("nudge")) {
    sendNudgeRefused(conn.socket, frame.channelId, frame.nonce, "unavailable");
    return;
  }
  try {
    await nudgeOnce(conn, frame);
  } catch (error) {
    // A read that failed (the database) still gets an answer, so the button
    // lets go at once instead of after its own timeout. If the throw came
    // after the row committed, the sender already has the echo, and the web
    // client ignores a refusal for a nudge it is no longer waiting on.
    console.error("[chat] nudge failed:", error);
    sendNudgeRefused(conn.socket, frame.channelId, frame.nonce, "unavailable");
  }
}

async function nudgeOnce(conn: ChatConnection, frame: NudgeFrame): Promise<void> {
  // A replay of a nudge that already landed is answered with the stored
  // message, before the rules: the cooldown it would now hit was spent by the
  // original. Only to somebody who can still see the conversation.
  if (frame.nonce) {
    if (!(await canAccessChannel(frame.channelId, conn.user.id))) {
      sendNudgeRefused(conn.socket, frame.channelId, frame.nonce, "unavailable");
      return;
    }
    const existing = await findMessageByNonce(
      frame.channelId,
      conn.user.id,
      frame.nonce,
    );
    if (existing) {
      if (conn.socket.readyState === 1) {
        conn.socket.send(
          encode({
            type: "message-broadcast",
            message: mapMessage(existing),
            nonce: frame.nonce,
          }),
        );
      }
      return;
    }
  }

  const decision = await decideNudge(conn.user.id, frame.channelId);
  if (!decision.ok) {
    sendNudgeRefused(
      conn.socket,
      frame.channelId,
      frame.nonce,
      decision.reason,
      decision.retryAfterMs,
    );
    return;
  }

  const posted = await postChannelMessage({
    author: conn.user,
    channelId: frame.channelId,
    body: NUDGE_BODY,
    nonce: frame.nonce,
    senderSocket: conn.socket,
    systemKind: "nudge",
  });
  // A throw is NOT refunded: it may come after the row committed (a fan-out
  // step), and a refund then would allow a second nudge inside the cooldown.
  if (!posted.ok) {
    // No access, a block that landed between the two reads, the database:
    // all of them are the one neutral token, for the same reason as above.
    // A not-ok answer is always decided before the insert, so nothing was
    // stored and the cooldown is handed back; the attempt limiter above still
    // bounds how often this can be tried.
    await refundNudgeBudget(conn.user.id, frame.channelId);
    sendNudgeRefused(conn.socket, frame.channelId, frame.nonce, "unavailable");
    return;
  }
  recordNudgeSent();
}

/**
 * The shared create + fan-out path. The WebSocket `message-create` handler
 * and `POST /api/channels/:channelId/messages` both land here so a bot HTTP
 * send is the same message a person would have typed: history, mentions,
 * unread, outgoing-webhook skip (`is_character`), thread chips, embeds.
 *
 * Access, SEND_MESSAGES, blocks and slow mode are decided here. The per-user
 * send budget is not: each caller charges `takeMessageBudget` before it gets
 * here, so the socket can answer with its `rate-limited` frame and HTTP with a
 * 429 plus `Retry-After`. `beforeCreate` is the socket-only presence join;
 * HTTP has no connection to run. Closed 1:1 restore lives in this function
 * so every door does it.
 */
export type PostChannelMessageInput = {
  author: DbUser;
  channelId: string;
  body: string;
  replyToId?: string;
  attachmentIds?: string[];
  chance?: ChanceRequest;
  poll?: PollRequest;
  nonce?: string;
  senderSocket?: WebSocket;
  beforeCreate?: () => void | Promise<void>;
  /**
   * A message the server writes on the sender's behalf (`nudge`). Only the
   * nudge handler sets it, after its own rules; every check below still runs.
   */
  systemKind?: MessageSystemKind;
  /** A story reply: the story the message quotes. Conversations only. */
  storyId?: string;
  /** A server bot's action card. Only the bot runner sets it. */
  botCard?: BotActionCard;
  /**
   * A forward (`POST /api/forwards`): the snapshot stored on the message and
   * the forwarder's own comment. `body` is then the comment, or the fallback
   * line when there is none. Nothing the snapshot says can mention anybody:
   * names are read from the comment only, `@everyone` and `@here` never fire,
   * and AutoMod reads the snapshot too, because that text lands in the channel.
   */
  forward?: { snapshot: MessageForward; comment: string };
};

export type PostChannelMessageResult =
  | { ok: true; message: ReturnType<typeof mapMessage> }
  | {
      ok: false;
      reason: MessageRejectReason | "bad-reply" | "empty";
      retryAfterMs?: number;
      /** With `automod`: the rule's own copy, when the owner wrote one. */
      automodMessage?: string;
    };

/**
 * A3.1: the DB breaker is open, so hand the sender a specific, immediate
 * `database-unavailable` rejection (client copy: retry, not "gone forever")
 * instead of leaving the optimistic bubble to time out after 10s with no
 * information at all, or an unhandled rejection to reach the generic
 * catch-and-log in `ws/index.ts`'s `onMessage`.
 *
 * In the seconds before the breaker opens the same outage arrives as timeouts
 * and dropped connections, so those are translated too, up to `createMessage`.
 * From there on only its own `DatabaseUnavailableError` counts, which it throws
 * for exactly the failures that stored nothing.
 *
 * NEVER translates a failure after the message is stored. A first review of
 * this change correctly flagged that wrapping the whole function meant a failure in a post-creation step (recording
 * mentions, the thread-chip update) also came back as `database-unavailable`
 * — which the client treats as retriable — even though the message had
 * already landed, so a retry would double-post. `progress.message` is the
 * boundary: it is set the instant `createMessage` returns a row, and a failure
 * after it is logged and answered with that message. Letting it propagate was
 * the same lie over HTTP: the route answered `503` with a `Retry-After` for a
 * message everybody had already read.
 */
export async function postChannelMessage(
  input: PostChannelMessageInput,
): Promise<PostChannelMessageResult> {
  const progress: PostProgress = { creating: false };
  try {
    return await postChannelMessageAttempt(input, progress);
  } catch (error) {
    if (progress.message) {
      console.error("[chat] a step after the message was stored failed:", error);
      return { ok: true, message: progress.message };
    }
    if (
      progress.creating
        ? error instanceof DatabaseUnavailableError
        : isDatabaseUnreachableError(error)
    ) {
      return { ok: false, reason: "database-unavailable" };
    }
    throw error;
  }
}

interface PostProgress {
  /** `createMessage` has been called: only it knows whether a row landed. */
  creating: boolean;
  /** The stored message, once there is one. */
  message?: ReturnType<typeof mapMessage>;
}

async function postChannelMessageAttempt(
  input: PostChannelMessageInput,
  progress: PostProgress,
): Promise<PostChannelMessageResult> {
  // `send_fewer_trips`: the reads below that do not depend on each other are
  // asked together, and the ones a server channel can never need are skipped.
  // Every rule is still judged one by one, in the order written here; only the
  // waiting is shared. Read once per send, so a flip cannot split one. Together
  // only while the pool has room: in a crowd they go one by one, as before.
  const fewerTrips = isEnabled("send_fewer_trips");
  const together = fewerTrips && poolHasRoom();
  const nonceRead =
    together && input.nonce
      ? findMessageByNonce(input.channelId, input.author.id, input.nonce)
      : null;
  const channelRead = together ? getChannel(input.channelId) : null;
  // Awaited below, unless an earlier refusal returns first.
  nonceRead?.catch(() => {});
  channelRead?.catch(() => {});

  if (!(await canAccessChannel(input.channelId, input.author.id))) {
    return { ok: false, reason: "no-access" };
  }

  // An offline-outbox replay of a send whose original committed but whose
  // broadcast never reached the sender (a dropped socket between COMMIT and
  // the reply). Every check below this point — SEND_MESSAGES, the block
  // guard, AutoMod, and especially slow mode's charge — exists to decide
  // whether a NEW message may be created, and none of them apply to a nonce
  // that already IS a message: charging slow mode for it would spend the
  // sender's turn on a send that cost them nothing the first time, and on a
  // channel where their cooldown is currently active for unrelated reasons,
  // it would reject a replay of an already-delivered message outright — the
  // client then discards the outbox row and shows a failure for a message
  // that is sitting in the channel. `createMessage`'s own `ON CONFLICT DO
  // NOTHING` still exists below for the narrower race where two replays (or
  // a replay and the still-in-flight original) reach the insert concurrently;
  // this is the far more common case, a replay that lands after the original
  // already committed.
  if (input.nonce) {
    const existing = await (nonceRead ??
      findMessageByNonce(input.channelId, input.author.id, input.nonce));
    if (existing) {
      const message = mapMessage(existing);
      if (input.senderSocket && input.senderSocket.readyState === 1) {
        input.senderSocket.send(
          encode({
            type: "message-broadcast",
            message,
            nonce: input.nonce,
          }),
        );
      }
      return { ok: true, message };
    }
  }

  const channel = await (channelRead ?? getChannel(input.channelId));
  // --- forums --- a forum never holds a message of its own: what is said in
  // it is said in a post, and a message stored on the forum row is one no
  // surface ever shows. Refused as `no-access`, the answer an older client
  // already has copy for, before any permission is computed.
  if (channel?.kind === "server" && channel.type === "forum") {
    return { ok: false, reason: "no-access" };
  }
  // --- jam --- same for a jam channel: it holds songs, and a message stored
  // on the row is one no surface ever shows.
  if (channel?.kind === "server" && channel.type === "jam") {
    return { ok: false, reason: "no-access" };
  }
  let canMentionEveryone = false;
  let memberPerms = 0n;
  let authorNickname: string | null | undefined;
  if (channel?.kind === "server" && channel.server_id) {
    if (fewerTrips) {
      const member = await (poolHasRoom()
        ? resolveMemberChannelPermissionsTogether
        : resolveMemberChannelPermissions)(
        channel.server_id,
        input.author.id,
        channel,
      );
      memberPerms = member.permissions;
      authorNickname = member.nickname;
    } else {
      memberPerms = await computeMemberPermissions(
        channel.server_id,
        input.author.id,
        input.channelId,
      );
    }
    if (!hasPermission(memberPerms, Permission.SEND_MESSAGES)) {
      return { ok: false, reason: "cannot-send" };
    }
    canMentionEveryone = hasPermission(memberPerms, Permission.MENTION_EVERYONE);
  }
  // --- forums --- a post staff locked takes no more replies, except from
  // staff: MANAGE_MESSAGES or MANAGE_CHANNELS, resolved on the post (which
  // `applyChannelOverwrites` reads as the forum), the same pair that walks
  // through slow mode below. Staff skip the read entirely; for everyone else
  // it is one primary-key probe, and a chat thread answers "not a post".
  if (
    channel?.kind === "server" &&
    channel.type === "thread" &&
    !hasPermission(memberPerms, Permission.MANAGE_MESSAGES) &&
    !hasPermission(memberPerms, Permission.MANAGE_CHANNELS) &&
    (await forumPostLockState(input.channelId))?.locked
  ) {
    return { ok: false, reason: "locked" };
  }
  if (input.author.is_character && channel?.kind !== "server") {
    return { ok: false, reason: "cannot-send" };
  }
  // Both reads are about conversations only: the block between two people
  // alone, and a hidden 1:1 coming back. Neither finds a row for a server
  // channel, which is why one is not asked.
  const conversation = !fewerTrips || channel?.kind !== "server";
  if (conversation && (await isDmSendBlocked(input.channelId, input.author.id))) {
    return { ok: false, reason: "undeliverable" };
  }

  // A 1:1 the recipient had closed comes back when something is said in
  // it. Ordering is load-bearing: this must run *before* `createMessage`,
  // because `recordMentions` resolves a conversation's mentionable set
  // through `channel_members`. It runs after the block guard so a blocked
  // sender cannot use it to put the conversation back in the blocker's
  // list. Shared with HTTP so a future human send cannot swallow a hide.
  if (conversation) {
    await restoreDmParticipants(input.channelId);
  } else {
    // The other half of that call, kept as it was: a send drops the channel's
    // cached access answers.
    invalidateChannelAccessForChannel(input.channelId);
  }

  let parent = null;
  if (input.replyToId) {
    parent = await getReplyParent(input.replyToId);
    if (parent && parent.channel_id !== input.channelId) {
      return { ok: false, reason: "bad-reply" };
    }
  }

  // Slow mode covers every server channel a message can land in, and a voice
  // channel is one of them: it carries its own chat, shown beside the call,
  // and that chat is where a busy room floods. Excluding it meant a moderator
  // watching two hundred people in a Lobby had the one tool for a flood
  // greyed out on the only surface that was flooding. `category` is the sole
  // exclusion, because nothing is ever posted into one.
  //
  // MANAGE_MESSAGES *or* MANAGE_CHANNELS walks through, which is the
  // convention people arrive with: the person who can delete the flood and
  // the person who set the interval are both there to work the room, and
  // making the second one wait behind their own setting is a surprise every
  // time.
  const slowModeSeconds =
    channel &&
    channel.kind === "server" &&
    (channel.type === "text" ||
      channel.type === "thread" ||
      channel.type === "voice" ||
      channel.type === "watch_party") &&
    !hasPermission(memberPerms, Permission.MANAGE_MESSAGES) &&
    !hasPermission(memberPerms, Permission.MANAGE_CHANNELS)
      ? (channel.slowmode_seconds ?? 0)
      : 0;

  // AutoMod runs after every access refusal and before the slow-mode charge,
  // so a blocked message costs the author nothing but the message. It is a
  // server-channel thing only: a DM has no owner to write a rule.
  if (channel?.kind === "server" && channel.server_id) {
    const automodInput = {
      serverId: channel.server_id,
      channelId: input.channelId,
      // A rule that exempts a channel exempts its threads and forum posts.
      parentChannelId:
        channel.type === "thread" ? (channel.parent_id ?? null) : null,
      authorId: input.author.id,
      memberPerms,
      body: input.forward
        ? [
            input.forward.comment,
            input.forward.snapshot.title ?? "",
            input.forward.snapshot.excerpt,
          ]
            .filter((part) => part.length > 0)
            .join("\n")
        : input.body,
    };
    const verdict = await checkAutomod(automodInput);
    if (verdict) {
      void recordAutomodHit(automodInput, verdict)
        .then(applyAutomodEffects)
        .catch((error: unknown) => {
          console.error("[automod] hit effects failed:", error);
        });
      return {
        ok: false,
        reason: "automod",
        ...(verdict.customMessage
          ? { automodMessage: verdict.customMessage }
          : {}),
      };
    }
  }
  // A direct or group message is not read by pqp's default text filter: a
  // private conversation between people who chose each other is not ours to
  // filter, and there is no server owner to write a rule. Reports, blocking
  // and image scanning are what exist there.

  await input.beforeCreate?.();

  // What mentions are read from. A forward's body may be the server's
  // fallback line (a title the forwarder never wrote), and the snapshot is
  // never re-resolved, so only the forwarder's own comment can mention, and
  // `@everyone` / `@here` never fire from a forward at all.
  const mentionSource = input.forward ? input.forward.comment : input.body;
  const parsedMentions = extractMentions(mentionSource);
  let hereUserIds: string[] = [];
  const mentionEveryone =
    channel?.kind === "server" &&
    !input.forward &&
    parsedMentions.everyone &&
    canMentionEveryone;
  const mentionHere =
    channel?.kind === "server" &&
    !input.forward &&
    parsedMentions.here &&
    canMentionEveryone;
  if (mentionHere) {
    const hereAudience = await getChannelAudience(input.channelId);
    hereUserIds = (hereAudience?.userIds ?? []).filter(
      (id) => id !== input.author.id && isPresentForHere(id),
    );
  }

  // Charged here, as late as it can be: every other refusal above -- no
  // access, no SEND_MESSAGES, a blocked DM, a reply pointing at another
  // channel -- is already decided, so a message that fails for one of those
  // reasons does not also cost the sender their turn. The clock starts on an
  // accepted message, never on a rejected one.
  if (slowModeSeconds > 0) {
    const charge = await chargeSlowMode(
      input.channelId,
      input.author.id,
      slowModeSeconds,
    );
    if (!charge.ok) {
      return {
        ok: false,
        reason: "slow-mode",
        retryAfterMs: charge.retryAfterMs,
      };
    }
  }

  // Read once per send, on the instance that took it. The one answer decides
  // both whether the insert reports who its rows were written for and whether
  // that is used below, so a flip mid-send cannot split the two. Siblings do
  // not consult the flag; they get the ids in the frame.
  const mentionIdsFromDb = isEnabled("mention_ids_from_db");
  progress.creating = true;
  const dbMessage = await createMessage(
    input.channelId,
    input.author,
    input.body,
    parent?.id ?? null,
    input.attachmentIds,
    {
      collectRecipients: mentionIdsFromDb,
      mentionEveryone,
      mentionHere,
      extraUserIds: hereUserIds,
      canMentionEveryone: canMentionEveryone && !input.forward,
      ...(input.forward ? { mentionText: input.forward.comment } : {}),
    },
    input.chance || input.poll || input.systemKind || input.botCard || input.forward
      ? {
          chance: input.chance,
          poll: input.poll,
          systemKind: input.systemKind,
          botCard: input.botCard,
          ...(input.forward ? { forward: input.forward.snapshot } : {}),
        }
      : undefined,
    input.nonce,
    channel?.kind !== "server" ? (input.storyId ?? null) : null,
    authorNickname,
  );
  if (dbMessage?.duplicate) {
    // The first copy was stored, fanned out and charged. Answer only the
    // socket that asked again, so its optimistic bubble settles, and nobody
    // else sees the message twice.
    if (slowModeSeconds > 0) {
      await refundSlowMode(input.channelId, input.author.id);
    }
    const message = mapMessage(dbMessage);
    if (input.senderSocket && input.senderSocket.readyState === 1) {
      input.senderSocket.send(
        encode({
          type: "message-broadcast",
          message,
          ...(input.nonce ? { nonce: input.nonce } : {}),
        }),
      );
    }
    return { ok: true, message };
  }
  if (!dbMessage) {
    // Charged a turn for a message that never landed. Hand it back: the
    // sender posted nothing, so they owe nothing.
    if (slowModeSeconds > 0) {
      await refundSlowMode(input.channelId, input.author.id);
    }
    return { ok: false, reason: "empty" };
  }
  // The boundary `postChannelMessage`'s catch reads: from here on the message
  // is stored, and no failure may be answered as if it were not.
  const message = mapMessage(dbMessage);
  progress.message = message;

  // Funnel step `first_message`: a genuinely new, non-duplicate message just
  // committed. This is the human WS send path (the author is a connected
  // socket's user), so a character-driven send is not counted; webhooks and
  // the bot HTTP send never reach here at all. `recordActivationStep` swallows
  // its own errors, so it cannot turn into the post-creation
  // `DatabaseUnavailableError` the boundary above warns about. Cheap on repeat:
  // the in-process memo skips the DB after this user's first message.
  if (!input.author.is_character) {
    await recordActivationStep(input.author.id, "first_message");
  }

  const enqueueWebhooks = async () => {
    try {
      await enqueueOutgoingMessageCreated({
        channelId: input.channelId,
        messageId: dbMessage.id,
        authorId: input.author.id,
        body: dbMessage.body,
        createdAt: dbMessage.created_at,
        replyToId: dbMessage.reply_to_id ?? null,
      });
    } catch (error) {
      console.error("[outgoing-webhooks] enqueue failed:", error);
    }
  };
  if (!fewerTrips) {
    await enqueueWebhooks();
  }

  // A forward is its own preview: the fallback line's URL is the card's
  // `url`, and unfurling it would draw the same thing twice under the card.
  const url = input.forward ? null : extractFirstUrl(input.body);
  let cacheFresh = true;
  if (url) {
    // A link card is not worth the broadcast below: without it nobody, the
    // sender included, hears about a message that is already stored.
    try {
      const state = await getEmbedCacheState(url);
      cacheFresh = state.fresh;
      if (state.embed) {
        message.embeds = [state.embed];
      }
    } catch (error) {
      console.error("[chat] link card lookup failed:", error);
    }
  }

  broadcastToChannel(
    input.channelId,
    {
      type: "message-broadcast",
      message,
      ...(input.nonce ? { nonce: input.nonce } : {}),
    },
    input.senderSocket,
  );

  // The people in the channel do not wait for somebody else's webhook.
  if (fewerTrips) {
    await enqueueWebhooks();
  }

  // A server bot answers a mention or a reply to it (services/bots.ts). After
  // the broadcast, so the people in the channel never wait on the bot, and
  // just as unable to fail the send: the message already landed, so an error
  // here means no answer and nothing else. With the flag off for this server
  // it returns before touching the database.
  try {
    await maybeQueueBotReply({
      author: input.author,
      channel: channel ?? null,
      messageId: dbMessage.id,
      body: dbMessage.body,
      repliedToUserId: parent?.author_id ?? null,
      hasAttachments: (input.attachmentIds?.length ?? 0) > 0,
    });
  } catch (error) {
    console.error("[bots] enqueue failed:", error);
  }

  const mentions = extractMentionUsernames(mentionSource);
  const mentionedUserIds = mentionIdsFromDb
    ? (dbMessage.mentionedUserIds ?? [])
    : [];
  // Only a conversation's toast/preview reads message content — a server
  // channel's `channel-activity` frame stays exactly the notification it
  // always was (see the schema comment on `channelActivitySchema`).
  const preview =
    channel?.kind === "dm" || channel?.kind === "group"
      ? {
          authorId: input.author.id,
          authorName: message.authorName,
          ...buildMessagePreview({
            body: message.body,
            hasAttachments: (message.attachments?.length ?? 0) > 0,
            isGifAttachment: message.attachments?.[0]?.contentType === "image/gif",
            voiceDurationMs: message.attachments?.[0]?.voice?.durationMs ?? null,
          }),
        }
      : undefined;
  if (isBusEnabled()) {
    publishToCluster(ACTIVITY_TOPIC, {
      channelId: input.channelId,
      authorId: input.author.id,
      mentions,
      repliedToUserId: parent?.author_id ?? null,
      mentionEveryone,
      mentionHereUserIds: hereUserIds,
      // Left out entirely with the flag off, so the frame is byte for byte
      // the old one.
      ...(mentionedUserIds.length > 0 ? { mentionedUserIds } : {}),
      preview: preview ?? null,
      // Same rule: absent for an ordinary message. A sibling that predates
      // the field ignores it and fans out a plain activity, which is the
      // `📳` preview every old client already shows.
      ...(message.systemKind ? { systemKind: message.systemKind } : {}),
    });
  }
  await notifyChannelActivity(
    input.channelId,
    input.author.id,
    mentions,
    parent?.author_id ?? null,
    {
      mentionEveryone,
      mentionHereUserIds: hereUserIds,
      mentionedUserIds,
      preview,
      systemKind: message.systemKind === "nudge" ? "nudge" : null,
    },
  );

  const threadInfo = await getThreadInfo(input.channelId);
  if (threadInfo?.rootMessageId) {
    broadcastToChannel(threadInfo.parentChannelId, {
      type: "thread-update",
      channelId: threadInfo.parentChannelId,
      messageId: threadInfo.rootMessageId,
      thread: threadInfo,
    });
  } else if (threadInfo) {
    // --- forums --- a thread with no origin message is a forum post (or a
    // shell still waiting for this very message, which the bump skips).
    bumpForumPost(input.channelId, dbMessage.created_at);
  }

  if (url && !cacheFresh) {
    resolveEmbedInBackground(input.channelId, message, url);
  }
  return { ok: true, message };
}

export async function handleChatMessage(
  session: { socket: WebSocket; user: DbUser },
  raw: unknown,
): Promise<void> {
  const message = chatClientMessageSchema.safeParse(raw);
  if (!message.success) {
    return;
  }

  const conn = ensureConnection(session.socket, session.user);
  const payload = message.data;

  // Apps in channels: join, leave, state, events. Their own module, their own
  // rules (the platform's flag, the session's seat); nothing below applies.
  if (isAppClientFrame(payload)) {
    await handleAppFrame(session.socket, session.user, payload);
    return;
  }

  // ------------------------------------------------------ the timeout gate
  //
  // THE WEBSOCKET CHOKEPOINT. One guard, before any frame is handled, for the
  // same reason `handleApi` gates the age check before `router.match`: a
  // per-branch check is a check somebody forgets on the branch where it
  // matters, and this function grows a branch every time the protocol does.
  //
  // Deliberately NOT in `resolveAuthUser`, where the socket half of the age
  // gate lives. A socket authenticates once and then lives for hours, so a
  // connection-time check would leave a timeout issued at 14:00 binding nobody
  // who was already online at 13:59 — which is every person a moderator is
  // actually reacting to. Here it is re-evaluated per frame, so a sanction
  // takes hold on the sender's very next keystroke and, equally, *releases*
  // them the moment it expires with nothing scheduled to make that true.
  //
  // `findTimeoutForChannel` reaches a server only through `channels.server_id`,
  // which is NULL for a conversation — so this guard can be unconditional and
  // still be structurally incapable of silencing somebody's direct messages.
  // That is rule 2 in shared/sanctions.ts, enforced by a join rather than by
  // this comment.
  //
  // `typing` is on the list. It costs one indexed lookup per frame on a path
  // that is already rate-limited, and leaving it off would let a timed-out
  // member park "X is typing…" in the channel they were just told to stop
  // posting in — which is the disruption, minus the words.
  if (
    payload.type === "message-create" ||
    payload.type === "reaction-toggle" ||
    payload.type === "poll-vote" ||
    payload.type === "poll-close" ||
    payload.type === "typing"
  ) {
    let timeout: ActiveTimeout | null;
    try {
      timeout = await findTimeoutForChannel(conn.user.id, payload.channelId);
    } catch (error) {
      // Nobody can say whether this person is timed out, so nothing passes.
      // A send is still owed its answer: this read runs before the ones
      // `postChannelMessage` answers for. The other frames have no refusal on
      // the wire and are dropped, as they were.
      if (payload.type === "message-create" && isDatabaseUnreachableError(error)) {
        sendMessageRejected(
          conn.socket,
          payload.channelId,
          payload.nonce,
          "database-unavailable",
        );
        return;
      }
      throw error;
    }
    if (timeout) {
      // Not for `typing`: that frame fires per keystroke behind its own
      // limiter, and answering each one would turn a notice into a flood. The
      // notice the sender needs comes from the send they are typing towards.
      if (payload.type !== "typing") {
        sendSanctionNotice(conn.socket, payload.channelId, timeout);
      }
      return;
    }
  }

  if (payload.type === "join-channel") {
    if (!(await canAccessChannel(payload.channelId, conn.user.id))) {
      return;
    }
    leaveChannel(conn);
    joinChannel(conn, payload.channelId);
    await broadcastPresence(payload.channelId);
    return;
  }

  if (payload.type === "leave-channel") {
    leaveChannel(conn);
    return;
  }

  // --- threads ---
  //
  // The side-panel slot. Access is the same predicate as join-channel — which,
  // for a thread, is the *parent's* answer by construction — and the target
  // must actually be a thread: without that check this frame would be a way to
  // hold live delivery for two arbitrary channels at once, which no UI asks
  // for and no rate limit prices.
  if (payload.type === "thread-join") {
    // No faces: this asks whether the id is a thread at all, and draws nothing.
    if (!(await getThreadInfo(payload.channelId, { faces: false }))) {
      return;
    }
    if (!(await canAccessChannel(payload.channelId, conn.user.id))) {
      return;
    }
    leaveThread(conn);
    joinThread(conn, payload.channelId);
    await broadcastPresence(payload.channelId);
    return;
  }

  if (payload.type === "thread-leave") {
    leaveThread(conn);
    return;
  }

  // Idle is the one derived status the server cannot work out for itself: an
  // abandoned tab answers heartbeats and holds its socket exactly like an
  // attended one, so "no traffic on this socket" is not evidence of "nobody
  // there". The client watches for real input and reports the transition; this
  // is where that lands.
  //
  // No rate limiter of its own. The frame is only sent on a change of state
  // behind a ten-minute threshold, `setSocketIdle` drops a value that is already
  // set, and the per-socket limiter in ws/index.ts bounds a client that lies
  // about all three. Nothing on this path touches the database.
  if (payload.type === "set-idle") {
    setSocketIdle(conn.socket, payload.idle);
    return;
  }

  // The other half of "is anybody in front of this connection": the client
  // says whether it is foreground (web: visible and focused, after a grace).
  // Read by the push attention gate, cluster-wide, through the status
  // registry. Same cost profile as `set-idle`: sent on a transition and once
  // per (re)connect, dropped when unchanged, no database.
  if (payload.type === "set-attention") {
    setSocketAttention(conn.socket, payload.foreground);
    return;
  }

  if (payload.type === "typing") {
    // --- threads --- typing in the side panel is as legitimate as typing in
    // the primary channel; either slot proves the join-time access check ran.
    if (
      conn.channelId !== payload.channelId &&
      conn.threadChannelId !== payload.channelId
    ) {
      return;
    }
    // The second passive giveaway, and the subtler one. "X is typing…" fires on
    // a keystroke in a box, so it announces somebody who may never send
    // anything — you can be given away by a message you thought better of. A
    // person who asked to be hidden and then surfaces in a live indicator has
    // been un-hidden by the app rather than by a choice they made.
    //
    // What they give up is the courtesy of the indicator, not the ability to
    // talk: sending still works, and the message that arrives carries their
    // name, because saying something is a deliberate act. Checked before the
    // limiter so a hidden client costs a map lookup rather than a token.
    if (isInvisible(conn.user.id)) {
      return;
    }
    if (!typingLimiter.take(conn.user.id)) {
      return;
    }
    // A block closes a 1:1 in both directions, and "X is typing…" is a
    // notification like any other — without this, a blocked person can park an
    // indicator in the blocker's open conversation indefinitely, and the client
    // does not filter it either. Deliberately placed *after* the limiter, which
    // already bounds this to roughly one query per second per user, so the
    // hottest ephemeral path does not become a per-keystroke database read.
    if (await isDmSendBlocked(payload.channelId, conn.user.id)) {
      return;
    }
    // Membership was proven at join-channel time and revocation evicts the
    // viewer, so no extra query on this very hot, purely ephemeral path.
    const encoded = encodeFrame({
      type: "typing-broadcast",
      channelId: payload.channelId,
      userId: conn.user.id,
      displayName: conn.user.display_name,
    } satisfies ChatServerMessage);
    // Same index, same reason as `broadcastToChannel`: this is the app's
    // hottest fan-out and it must not walk every socket once per keystroke.
    // Droppable: an indicator a slow socket reads five seconds late is worse
    // than one it never sees.
    const viewers: WebSocket[] = [];
    for (const other of channelPresence.get(payload.channelId) ?? []) {
      if (other !== conn) {
        viewers.push(other.socket);
      }
    }
    broadcastEncoded(viewers, encoded, { droppable: true });
    // Conversas: a conversation's participants see "digitando…" in their
    // LIST too, not only with the conversation open. Same frame, so every
    // client that already filters by its open channel (web, iOS, Android) is
    // unchanged; the list reads the frames for the channels it is not showing.
    //
    // The viewers' copy above and the bus publish below never wait on the
    // database: on a cache hit the recipients ride along at once; on a miss
    // the frame goes out without them and the list copy follows the lookup,
    // as its own `listOnly` frame on the bus. Server channels are memoised as
    // "no list", so they never query. A failed lookup costs the list its
    // indicator, never the open channel's.
    const typing = {
      channelId: payload.channelId,
      userId: conn.user.id,
      displayName: conn.user.display_name,
    };
    const known = peekConversationTypingAudience(payload.channelId, conn.user.id);
    if (known && known.length > 0) {
      deliverTypingToLists(payload.channelId, encoded, known);
    }
    if (isBusEnabled()) {
      // The hottest thing on the bus by a wide margin — one frame per user per
      // second at the limiter's sustained rate. Bounded by `typingLimiter`
      // above, which is why the limiter runs before this and not after.
      publishToCluster(TYPING_TOPIC, {
        ...typing,
        // Additive: an older instance ignores it and delivers to viewers only.
        ...(known && known.length > 0 ? { recipients: known } : {}),
      });
    }
    if (
      known === undefined &&
      !typingAudienceLookupInFlight(payload.channelId, conn.user.id)
    ) {
      void conversationTypingAudience(payload.channelId, conn.user.id)
        .then((recipients) => {
          if (!recipients || recipients.length === 0) {
            return;
          }
          deliverTypingToLists(payload.channelId, encoded, recipients);
          if (isBusEnabled()) {
            // Lists only: the viewers everywhere already had the frame
            // above. An older instance delivers it to its viewers again,
            // which for an indicator that lives five seconds is harmless.
            publishToCluster(TYPING_TOPIC, { ...typing, recipients, listOnly: true });
          }
        })
        .catch(() => {});
    }
    return;
  }

  if (payload.type === "message-create") {
    // Throttle sends per user so a single socket can't flood the channel/DB.
    const budget = takeMessageBudget(conn.user.id);
    if (!budget.ok) {
      sendMessageRejected(
        conn.socket,
        payload.channelId,
        payload.nonce,
        "rate-limited",
        budget.retryAfterMs,
      );
      return;
    }
    const posted = await postChannelMessage({
      author: conn.user,
      channelId: payload.channelId,
      body: payload.body,
      replyToId: payload.replyToId,
      attachmentIds: payload.attachmentIds,
      chance: payload.chance,
      poll: payload.poll,
      nonce: payload.nonce,
      senderSocket: conn.socket,
      beforeCreate: () => {
        // A client that posts without ever sending `join-channel` is still
        // viewing the channel as far as every fan-out here is concerned, so it
        // must land in the presence index too. No `broadcastPresence` on this
        // path: it stays as quiet as it was.
        if (!conn.channelId) {
          joinChannel(conn, payload.channelId);
        }
      },
    });
    if (!posted.ok) {
      // A parent in another channel, or an attachment-only create whose every
      // upload failed verification, used to drop silently. Keep that: the
      // first is a made-up id, the second is no longer a message.
      if (posted.reason === "bad-reply" || posted.reason === "empty") {
        return;
      }
      sendMessageRejected(
        conn.socket,
        payload.channelId,
        payload.nonce,
        posted.reason,
        posted.retryAfterMs,
        posted.automodMessage,
      );
    }
    return;
  }

  if (payload.type === "nudge") {
    await handleNudge(conn, payload);
    return;
  }

  if (payload.type === "reaction-toggle") {
    if (!reactionLimiter.take(conn.user.id)) {
      return;
    }
    if (!(await canAccessChannel(payload.channelId, conn.user.id))) {
      return;
    }
    const reactionChannel = await getChannel(payload.channelId);
    if (reactionChannel?.kind === "server" && reactionChannel.server_id) {
      const perms = await computeMemberPermissions(
        reactionChannel.server_id,
        conn.user.id,
        payload.channelId,
      );
      if (!hasPermission(perms, Permission.ADD_REACTIONS)) {
        return;
      }
    }
    // A reaction is a persistent, visible poke at somebody else's message, so
    // it is closed by the same block that closes sending — and by the same
    // guard that closes typing. Every path that puts something of the sender's
    // in front of the blocker goes through here.
    if (await isDmSendBlocked(payload.channelId, conn.user.id)) {
      return;
    }

    const messageChannelId = await getMessageChannelId(payload.messageId);
    if (!messageChannelId || messageChannelId !== payload.channelId) {
      return;
    }

    // Same implicit join as the message path, and index it for the same reason.
    if (!conn.channelId) {
      joinChannel(conn, payload.channelId);
    }

    const { added } = await toggleReaction(
      payload.messageId,
      conn.user.id,
      payload.emoji,
    );
    // The toggle is stored. If a failed name read left it unannounced it would
    // look like it had not worked, and a second click would take it back.
    const displayName = await resolveChannelMemberName(
      payload.channelId,
      conn.user.id,
      conn.user.display_name,
    ).catch(() => conn.user.display_name);

    broadcastToChannel(
      payload.channelId,
      {
        type: "reaction-broadcast",
        channelId: payload.channelId,
        messageId: payload.messageId,
        emoji: payload.emoji,
        userId: conn.user.id,
        added,
        displayName,
      },
      conn.socket,
    );
  }

  if (payload.type === "poll-vote" || payload.type === "poll-close") {
    if (!reactionLimiter.take(conn.user.id)) {
      return;
    }
    if (!(await canAccessChannel(payload.channelId, conn.user.id))) {
      return;
    }
    if (await isDmSendBlocked(payload.channelId, conn.user.id)) {
      return;
    }
    const messageChannelId = await getMessageChannelId(payload.messageId);
    if (!messageChannelId || messageChannelId !== payload.channelId) {
      return;
    }
    if (!conn.channelId) {
      joinChannel(conn, payload.channelId);
    }

    if (payload.type === "poll-vote") {
      const voted = await votePoll(
        payload.messageId,
        conn.user.id,
        payload.optionId,
      );
      if (!voted) {
        return;
      }
      broadcastToChannel(payload.channelId, {
        type: "poll-update",
        channelId: payload.channelId,
        messageId: payload.messageId,
        poll: { ...voted.poll, canClose: false },
        voterId: conn.user.id,
        optionId: payload.optionId,
        added: voted.added,
      });
      return;
    }

    const pollChannel = await getChannel(payload.channelId);
    let canManage = false;
    if (pollChannel?.kind === "server" && pollChannel.server_id) {
      const perms = await computeMemberPermissions(
        pollChannel.server_id,
        conn.user.id,
        payload.channelId,
      );
      canManage = hasPermission(perms, Permission.MANAGE_MESSAGES);
    }
    const closed = await closePoll(payload.messageId, conn.user.id, canManage);
    if (!closed) {
      return;
    }
    broadcastToChannel(payload.channelId, {
      type: "poll-update",
      channelId: payload.channelId,
      messageId: payload.messageId,
      poll: { ...closed, canClose: false },
    });
  }
}

// ------------------------------------------------------------ cluster bus
//
// Everything below is inert unless a transport has been installed
// (`CLUSTER_BUS=postgres`). Subscriptions are registered at import time
// regardless, because the transport is chosen after this module loads and a
// handler that is never called costs nothing.
//
// The one rule these handlers all obey: they call the *local* half of a
// fan-out, never the exported one. `deliverToChannel`, not
// `broadcastToChannel`; `sendPresence`, not `broadcastPresence`;
// `evictChannelViewersLocally`, not `evictChannelViewers`. That, plus the
// origin check in `bus.ts`, is what stops a message from being re-published by
// the instance that received it.

function asRecord(data: unknown): Record<string, unknown> | null {
  return typeof data === "object" && data !== null
    ? (data as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  return value.filter((entry): entry is string => typeof entry === "string");
}

/**
 * The redacted preview as it crossed `CLUSTER_BUS`. Absent or malformed reads
 * as "no preview" rather than a partial one — a frame from an instance that
 * predates this field carries none at all.
 */
function asMessagePreview(
  value: unknown,
): ({ authorId: string; authorName: string } & MessagePreview) | undefined {
  const record = asRecord(value);
  if (!record) {
    return undefined;
  }
  const authorId = asString(record.authorId);
  const authorName = asString(record.authorName);
  const preview = asString(record.preview);
  if (authorId === null || authorName === null || preview === null) {
    return undefined;
  }
  const voiceDurationMs =
    record.isVoice === true &&
    typeof record.voiceDurationMs === "number" &&
    Number.isFinite(record.voiceDurationMs)
      ? record.voiceDurationMs
      : null;
  return {
    authorId,
    authorName,
    preview,
    isAttachment: record.isAttachment === true,
    isGif: record.isGif === true,
    isVoice: voiceDurationMs !== null,
    voiceDurationMs,
  };
}

/**
 * Frames are validated even though they come from our own cluster rather than
 * from a client. The threat is not a hostile publisher, it is version skew: a
 * rolling deploy has two builds on one bus, and a frame shaped slightly
 * differently must be ignored rather than fanned out as a malformed WS message
 * to every viewer.
 */
subscribeToCluster(BROADCAST_TOPIC, (data) => {
  const frame = asRecord(data);
  const channelId = asString(frame?.channelId);
  const message = asRecord(frame?.message);
  if (
    !channelId ||
    !message ||
    typeof message.type !== "string" ||
    !isChatServerMessage(message as { type: string })
  ) {
    return;
  }
  deliverToChannel(channelId, message as unknown as ChannelFanoutFrame);
});

attachPresenceHost({
  localUsers: localPresenceUsers,
  hasViewers: (channelId) => (channelPresence.get(channelId)?.size ?? 0) > 0,
  changed(channelId) {
    if (leanPresence()) {
      // In its own window, never inside the bus dispatch: every frame behind
      // this one, chat included, waits for the handler to return.
      void presenceCoalescer.request(channelId);
    } else {
      sendPresence(channelId);
    }
  },
});

subscribeToCluster(TYPING_TOPIC, (data) => {
  const frame = asRecord(data);
  const channelId = asString(frame?.channelId);
  const userId = asString(frame?.userId);
  const displayName = asString(frame?.displayName);
  if (!channelId || !userId || displayName === null) {
    return;
  }
  const encoded = encodeFrame({
    type: "typing-broadcast",
    channelId,
    userId,
    displayName,
  } satisfies ChatServerMessage);
  // No self-exclusion: the typist's own socket is on the publishing instance.
  // A second tab of the same user held here does receive it — which is already
  // what happens with two tabs on one process today, so the behaviour is the
  // same whichever instance the tabs landed on.
  // A `listOnly` frame is the late list copy of a frame whose viewers'
  // copy already went out (see the typing handler).
  if (frame?.listOnly !== true) {
    broadcastEncoded(
      [...(channelPresence.get(channelId) ?? [])].map((conn) => conn.socket),
      encoded,
      { droppable: true },
    );
  }
  const recipients = asStringArray(frame?.recipients);
  if (recipients && recipients.length > 0) {
    deliverTypingToLists(channelId, encoded, recipients);
  }
});

subscribeToCluster(ACTIVITY_TOPIC, (data) => {
  const frame = asRecord(data);
  const channelId = asString(frame?.channelId);
  const authorId = asString(frame?.authorId);
  const mentions = asStringArray(frame?.mentions);
  if (!channelId || !authorId || !mentions) {
    return;
  }
  const mentionHereUserIds = asStringArray(frame?.mentionHereUserIds) ?? [];
  void notifyChannelActivity(
    channelId,
    authorId,
    mentions,
    asString(frame?.repliedToUserId),
    {
      webPush: false,
      mentionEveryone: frame?.mentionEveryone === true,
      mentionHereUserIds,
      mentionedUserIds: asStringArray(frame?.mentionedUserIds) ?? [],
      preview: asMessagePreview(frame?.preview),
      systemKind: frame?.systemKind === "nudge" ? "nudge" : null,
    },
  ).catch((error) => {
    console.error("[chat] cluster activity fan-out failed:", error);
  });
});

subscribeToCluster(EVICT_TOPIC, (data) => {
  const frame = asRecord(data);
  if (frame?.kind === "channel") {
    const channelId = asString(frame.channelId);
    if (!channelId) {
      return;
    }
    const scope = asRecord(frame.scope);
    if (scope) {
      const onlyUserIds = asStringArray(scope.onlyUserIds);
      const exceptUserIds = asStringArray(scope.exceptUserIds);
      // A scope that arrived but parsed to nothing is dropped rather than
      // treated as "no scope": an unrecognised narrowing would otherwise widen
      // into evicting every viewer of the channel.
      if (!onlyUserIds && !exceptUserIds) {
        return;
      }
      evictChannelViewersLocally(channelId, { onlyUserIds, exceptUserIds });
      return;
    }
    evictChannelViewersLocally(channelId);
    return;
  }
  if (frame?.kind === "user") {
    const userId = asString(frame.userId);
    const channelIds = asStringArray(frame.channelIds);
    if (!userId || !channelIds) {
      return;
    }
    evictUserFromChannelsLocally(userId, new Set(channelIds));
  }
});

/**
 * A profile edit on another instance.
 *
 * Parsed with the schema rather than field-picked like the topics above,
 * because this frame goes straight out to every socket on this box: anything
 * that gets through here is something every client is asked to render. The
 * schema is the same one those clients parse with, so a frame this instance
 * would refuse is a frame they would have refused too.
 */
subscribeToCluster(PROFILE_TOPIC, (data) => {
  const parsed = profileUpdateSchema.safeParse(data);
  if (parsed.success) {
    deliverProfileUpdate(parsed.data);
  }
});

/**
 * A friend nudge raised on another instance, for somebody whose socket may be
 * on this one.
 *
 * The bus frame is the wire frame plus the ADDRESSEE, which is the whole
 * routing decision and cannot be recovered from a content-free payload. Both
 * fields must survive validation: without a usable `userId` the only
 * alternatives are guessing and broadcasting, and the second is how a badge
 * shows up on a stranger's screen. `kind` is re-checked against the schema's own
 * enum rather than trusted, so a future instance running a newer build cannot
 * make this one emit a frame its clients would refuse.
 */
subscribeToCluster(FRIEND_TOPIC, (data) => {
  const frame = asRecord(data);
  const userId = asString(frame?.userId);
  const kind = asString(frame?.kind);
  if (!userId || !kind || !isFriendActivityKind(kind)) {
    return;
  }
  deliverFriendActivity(userId, kind);
});

/**
 * A voice note played on another instance. The frame is parsed with the schema
 * the clients parse it with, and the addressees must survive as a list of
 * strings: without them the only alternative is to guess who to tell, and a
 * receipt delivered to the wrong person is worse than one not delivered.
 */
subscribeToCluster(BOT_NOTICE_TOPIC, (data) => {
  const record = asRecord(data);
  const parsed = botNoticeSchema.safeParse(record?.frame);
  if (!parsed.success || typeof record?.userId !== "string") {
    return;
  }
  deliverBotNotice(parsed.data, record.userId);
});

subscribeToCluster(VOICE_LISTENED_TOPIC, (data) => {
  const record = asRecord(data);
  const parsed = voiceNoteListenedSchema.safeParse(record?.frame);
  const userIds = asStringArray(record?.userIds);
  if (!parsed.success || !userIds) {
    return;
  }
  deliverVoiceNoteListened(parsed.data, userIds);
});

/**
 * A kick, ban or delete raised on another instance. The frame is parsed with
 * the schema the clients parse it with, and the addressees must survive as a
 * list of strings: without them the only alternative is a broadcast, which
 * would tell a whole instance who was just removed from where.
 */
subscribeToCluster(MEMBERSHIP_TOPIC, (data) => {
  const parsed = serverRemovedSchema.safeParse(data);
  const userIds = asStringArray(asRecord(data)?.userIds);
  if (!parsed.success || !userIds) {
    return;
  }
  deliverServerRemoved(parsed.data, userIds);
});

/**
 * A rail reorder saved on another instance. The frame is parsed with the schema
 * the clients parse it with and the account must survive as a string: without
 * it there is nobody to tell.
 */
subscribeToCluster(SERVER_ORDER_TOPIC, (data) => {
  const record = asRecord(data);
  const parsed = serverOrderUpdateSchema.safeParse(record?.frame);
  const userId = typeof record?.userId === "string" ? record.userId : undefined;
  if (!parsed.success || !userId) {
    return;
  }
  deliverServerOrder(parsed.data, userId);
});

subscribeToCluster(PERMISSIONS_TOPIC, (data) => {
  const parsed = permissionsUpdateSchema.safeParse(data);
  if (!parsed.success) {
    return;
  }
  void listServerMemberIds(parsed.data.serverId)
    .then((memberIds) => {
      deliverPermissionsUpdate(
        parsed.data.serverId,
        parsed.data.version,
        memberIds,
      );
    })
    .catch((error) => {
      console.error("[ws] permissions-update relay failed:", error);
    });
});

subscribeToCluster(COMMUNITY_HOME_TOPIC, (data) => {
  if (
    !data ||
    typeof data !== "object" ||
    (data as { type?: string }).type !== "community-home-update" ||
    typeof (data as { serverId?: string }).serverId !== "string"
  ) {
    return;
  }
  const serverId = (data as { serverId: string }).serverId;
  const { enabled, version } = data as { enabled?: unknown; version?: unknown };
  if (
    typeof enabled === "boolean" &&
    typeof version === "number" &&
    Number.isInteger(version) &&
    version >= 0
  ) {
    noteCommunityHomeSwitch(serverId, version);
    void deliverCommunityHomeSwitch(serverId, { enabled, version }, 0);
    return;
  }
  void listServerMemberIds(serverId)
    .then((memberIds) => {
      deliverCommunityHomeUpdate(serverId, memberIds);
    })
    .catch((error) => {
      console.error("[ws] community-home-update relay failed:", error);
    });
});

subscribeToCluster(CHANNELS_TOPIC, (data) => {
  const parsed = channelsUpdateBusSchema.safeParse(data);
  if (!parsed.success) {
    return;
  }
  const { serverId, userIds } = parsed.data;
  if (userIds) {
    deliverChannelsUpdate(serverId, userIds);
    return;
  }
  void withChannelsUpdateRetry(() => listServerMemberIds(serverId))
    .then((memberIds) => {
      deliverChannelsUpdate(serverId, memberIds);
    })
    .catch((error) => {
      console.error("[ws] channels-update relay failed:", error);
    });
});

/** The enum, asked rather than restated — one list, in shared. */
function isFriendActivityKind(
  value: string,
): value is FriendActivity["kind"] {
  return friendActivitySchema.shape.kind.safeParse(value).success;
}

/**
 * Re-announce this instance's presence contributions, and forget contributions
 * from instances that have stopped announcing theirs.
 *
 * Started only when the bus is on. Without it, presence would still be correct
 * for every *clean* transition — join, leave, shutdown all publish — and
 * permanently wrong after a crash, because the dead instance's viewers would
 * never be withdrawn by anybody.
 */
export function startClusterPresenceRefresh(
  intervalMs = PRESENCE_REFRESH_MS,
): () => void {
  // Announce at once: a starting instance is invisible to its peers until it
  // says something, and its first user should not have to wait a full tick to
  // appear to everyone else.
  announcePresence(channelPresence.keys());

  const timer = setInterval(() => {
    expirePresence();
    announcePresence(channelPresence.keys());
    if (leanPresence()) {
      // Costs a comparison when nothing moved. Catches what no event reports
      // (somebody going invisible) and sockets still owed a list.
      for (const channelId of channelPresence.keys()) {
        void presenceCoalescer.request(channelId);
      }
    }
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

/**
 * Publish the departures still waiting for their window. Called once the
 * sockets are drained: a withdrawal that misses the bus leaves these people in
 * every other instance's lists until the TTL.
 */
export function flushClusterPresence(): void {
  if (isBusEnabled() && leanPresence()) {
    flushPresenceChanges();
  }
}
