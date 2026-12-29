import type {
  Attachment,
  BotNotice,
  ChanceRequest,
  ChatClientMessage,
  ChatServerMessage,
  Message,
  MessageBroadcast,
  MessageReaction,
  MessageRejectReason,
  Poll,
  PollRequest,
  PresenceUpdate,
  ReactionBroadcast,
  ThreadSummary,
} from "@pqp/shared";
import {
  BASELINE_REJECTION_MESSAGE,
  buildReplyExcerpt,
  clampChatNewlines,
  MESSAGE_PAGE_SIZE,
} from "@pqp/shared";
import {
  notifyOpenChannelMessage,
  notifyOpenChannelWhileAway,
} from "@/lib/notifications";
import { messagePingsYou } from "@/lib/message-mentions-you";
import {
  apiFetch,
  bulkDeleteMessages as bulkDeleteMessagesRequest,
  deleteMessage as deleteMessageRequest,
  editMessage as editMessageRequest,
  pinMessage as pinMessageRequest,
  unpinMessage as unpinMessageRequest,
} from "@/lib/api";
import { revokePreviewUrl, type OutgoingAttachment } from "@/lib/attachments";
import type { RealtimeTransport } from "@/lib/realtime";
import {
  createSendNonce,
  loadOutbox,
  MAX_OUTBOX_ENTRIES,
  saveOutbox,
  type OutboxEntry,
} from "@/lib/outbox";

/** A message plus the client-only state an optimistic bubble needs. */
export interface ChatMessage extends Message {
  pending?: boolean;
  failed?: boolean;
  /** Correlates the optimistic bubble with the server's broadcast. */
  nonce?: string;
  /**
   * Pending, and not yet on the wire: the socket was down when it was sent,
   * so it sits in the outbox until the connection is back. The bubble says
   * so instead of looking like a slow send.
   */
  queued?: boolean;
  /** Set when the server answered `message-create` with `message-rejected`. */
  rejectReason?: MessageRejectReason;
  /** With `automod`: the rule's own copy, when the owner wrote one. */
  automodMessage?: string;
  /** Epoch ms after which Retry is allowed again. */
  retryAvailableAt?: number;
  /** On screen while its files are still uploading; not on the wire yet. */
  uploading?: boolean;
  /**
   * A file never finished uploading. Retry would send ids the server never
   * minted, so the only way out is to discard it and send again.
   */
  uploadFailed?: boolean;
}

export function failedSendKey(
  reason?: MessageRejectReason,
):
  | "chat.reject.rateLimited"
  | "chat.reject.noAccess"
  | "chat.reject.cannotSend"
  | "chat.reject.undeliverable"
  | "chat.reject.slowMode"
  | "chat.reject.automod"
  | "chat.reject.baseline"
  | "chat.reject.databaseUnavailable"
  | "chat.reject.locked"
  | "chat.uploadFailedSend"
  | "chat.failedSend" {
  switch (reason) {
    case "rate-limited":
      return "chat.reject.rateLimited";
    case "no-access":
      return "chat.reject.noAccess";
    case "cannot-send":
      return "chat.reject.cannotSend";
    case "undeliverable":
      return "chat.reject.undeliverable";
    case "slow-mode":
      return "chat.reject.slowMode";
    case "automod":
      return "chat.reject.automod";
    case "database-unavailable":
      return "chat.reject.databaseUnavailable";
    case "locked":
      return "chat.reject.locked";
    default:
      return "chat.failedSend";
  }
}

const PERMANENT_REJECT_REASONS = new Set<MessageRejectReason>([
  "no-access",
  "cannot-send",
  "undeliverable",
  // Retrying the same body hits the same rule. The author edits instead.
  "automod",
  // A forum post staff closed. Stays closed until staff reopen it.
  "locked",
]);

export function isPermanentRejectReason(
  reason?: MessageRejectReason,
): boolean {
  return reason != null && PERMANENT_REJECT_REASONS.has(reason);
}

/** Whole seconds left on a hold. 0 means the control is ready. */
export function remainingWaitSeconds(
  until: number | null | undefined,
  now = Date.now(),
): number {
  if (!until || until <= now) {
    return 0;
  }
  return Math.max(1, Math.ceil((until - now) / 1000));
}

/** Another click can succeed: timeout, rate-limit, or slow mode. */
export function messageCanRetry(
  message: Pick<ChatMessage, "failed" | "rejectReason" | "uploadFailed">,
): boolean {
  return Boolean(
    message.failed && !message.uploadFailed && !isPermanentRejectReason(message.rejectReason),
  );
}

export function messageRetryReady(
  message: Pick<ChatMessage, "failed" | "rejectReason" | "retryAvailableAt" | "uploadFailed">,
  now = Date.now(),
): boolean {
  return (
    messageCanRetry(message) &&
    remainingWaitSeconds(message.retryAvailableAt, now) === 0
  );
}

/**
 * Status on a failed bubble. A slow-mode wait uses the composer string so the
 * row and Send tell the same remaining seconds.
 */
export function failedSendCopy(
  message: Pick<ChatMessage, "rejectReason" | "retryAvailableAt" | "automodMessage" | "uploadFailed">,
  now = Date.now(),
): {
  key: ReturnType<typeof failedSendKey> | "composer.slowMode";
  vars?: { seconds: number };
  /** The owner's own words for an AutoMod refusal; shown as-is, untranslated. */
  text?: string;
} {
  if (message.uploadFailed) {
    return { key: "chat.uploadFailedSend" };
  }
  if (message.rejectReason === "automod" && message.automodMessage) {
    // pqp's own filter sends a fixed English sentence; the web draws it in the
    // reader's language instead. An owner's own words are shown as they wrote them.
    if (message.automodMessage === BASELINE_REJECTION_MESSAGE) {
      return { key: "chat.reject.baseline" };
    }
    return { key: "chat.reject.automod", text: message.automodMessage };
  }
  if (message.rejectReason === "slow-mode") {
    const seconds = remainingWaitSeconds(message.retryAvailableAt, now);
    if (seconds > 0) {
      return { key: "composer.slowMode", vars: { seconds } };
    }
  }
  return { key: failedSendKey(message.rejectReason) };
}

export interface TypingUser {
  userId: string;
  displayName: string;
  /** A server bot at work: the tool it runs, or null while it thinks. */
  activity?: { tool: string | null };
}

/** What the composer needs to hand back when sending a reply. */
export interface ReplyTargetMessage {
  id: string;
  authorId: string;
  authorName: string;
  body: string;
}

/** One page of history plus the overflow flag for each end of it. */
interface HistoryPage {
  messages: Message[];
  hasMore: boolean;
  hasNewer: boolean;
}

/**
 * Reads history in either direction. The endpoint is called directly because
 * this is the only caller that needs the forward cursors, and a page fetched
 * here is the only thing that may move the window off the newest message.
 */
function fetchHistory(
  channelId: string,
  params: { limit: number; before?: string; after?: string; around?: string },
): Promise<HistoryPage> {
  const query = new URLSearchParams({ limit: String(params.limit) });
  if (params.before) {
    query.set("before", params.before);
  }
  if (params.after) {
    query.set("after", params.after);
  }
  if (params.around) {
    query.set("around", params.around);
  }
  return apiFetch<HistoryPage>(
    `/api/channels/${channelId}/messages?${query.toString()}`,
  );
}

/**
 * A cursor the server no longer recognises (the message was deleted) can never
 * succeed, so the direction it points in has to stop offering itself.
 */
function isUnknownCursor(error: unknown): boolean {
  return (
    error instanceof Error &&
    "status" in error &&
    (error as { status?: number }).status === 400
  );
}

/** Server payloads leave reactions and replyTo optional; the UI type does not. */
function toStoredMessage(message: Message): ChatMessage {
  return {
    ...message,
    reactions: message.reactions ?? [],
    replyTo: message.replyTo ?? null,
    attachments: message.attachments ?? [],
    chance: message.chance ?? null,
    poll: message.poll ?? null,
  };
}

function isOptimistic(message: ChatMessage): boolean {
  return Boolean(message.pending || message.failed);
}

/**
 * Release the `blob:` URLs an optimistic bubble was rendering.
 *
 * Each one pins the whole uploaded file in memory for as long as the document
 * lives — a session that posts a dozen screenshots would otherwise still be
 * holding every one of them — so the moment the bubble is replaced by the real
 * message, which carries real storage URLs, they have to go. Only ever called
 * on a message that is leaving: a retry keeps rendering these.
 */
function revokeLocalPreviews(message: ChatMessage): void {
  if (!isOptimistic(message)) {
    return;
  }
  for (const attachment of message.attachments ?? []) {
    revokePreviewUrl(attachment.url);
  }
}

/** The order the server pages on, so a merged page reads the same either way. */
function byPosition(a: ChatMessage, b: ChatMessage): number {
  if (a.createdAt !== b.createdAt) {
    return a.createdAt < b.createdAt ? -1 : 1;
  }
  return a.id < b.id ? -1 : 1;
}

/** How long a typing indicator survives without a refresh. */
const TYPING_TTL_MS = 5_000;
/** A bot's model turn can run past a person's typing ping; its message ends it. */
const BOT_ACTIVITY_TTL_MS = 30_000;
/** Do not tell the server about every keystroke. */
const TYPING_THROTTLE_MS = 2_500;
/** A send with no broadcast back within this window is treated as failed. */
const SEND_TIMEOUT_MS = 10_000;
/**
 * The shortest a send waits for its own uploads. The upload itself has no
 * timer, and a later send in the channel queues behind this one, so a stalled
 * file must fail the send rather than hold the channel until a reload.
 */
const UPLOAD_SEND_MIN_WAIT_MS = 5 * 60_000;
/**
 * The slowest link a send still waits for, in bytes per second (256 kbit/s).
 * No progress event reaches this hook, so a large file gets a longer wait in
 * proportion to its size instead of failing while it is still moving.
 */
const UPLOAD_FLOOR_BYTES_PER_SECOND = 256_000 / 8;

/** How long a send waits for files totalling `bytes`, all on one link. */
export function uploadDeadlineMs(bytes: number): number {
  const scaled = Math.ceil((Math.max(0, bytes) / UPLOAD_FLOOR_BYTES_PER_SECOND) * 1000);
  return Math.max(UPLOAD_SEND_MIN_WAIT_MS, scaled);
}

type UploadDone = Awaited<NonNullable<OutgoingAttachment["pending"]>>;

function withUploadDeadline(pending: Promise<UploadDone>, deadlineMs: number): Promise<UploadDone> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("upload-timeout")), deadlineMs);
    pending.then(
      (done) => {
        clearTimeout(timer);
        resolve(done);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
/**
 * Added to the slow-mode gap between two queued sends. The server measures the
 * window between arrivals, so a client timer that fires a few milliseconds
 * early, or a frame that lands a little sooner, would be refused.
 */
const SLOW_MODE_GAP_MARGIN_MS = 500;
/**
 * A reconnect replays the outbox in paced chunks, the way the transport
 * drains its own queue: one burst, then a few frames every half second, so
 * two hundred queued messages do not land on the server's per-connection
 * budget and the database pool in one go.
 */
const OUTBOX_FLUSH_FIRST_BURST = 30;
const OUTBOX_FLUSH_CHUNK = 8;
const OUTBOX_FLUSH_INTERVAL_MS = 500;

function applyReactionBroadcast(
  reactions: MessageReaction[],
  broadcast: ReactionBroadcast,
  currentUserId: string | null,
): MessageReaction[] {
  const existing = reactions.find((r) => r.emoji === broadcast.emoji);
  const isMe = broadcast.userId === currentUserId;
  const users = existing?.users ?? [];
  const already = users.some((user) => user.id === broadcast.userId);
  const reactor = {
    id: broadcast.userId,
    displayName: broadcast.displayName ?? "",
  };

  if (broadcast.added) {
    if (!existing) {
      return [
        ...reactions,
        {
          emoji: broadcast.emoji,
          count: 1,
          me: isMe,
          users: [reactor],
        },
      ];
    }
    return reactions.map((r) =>
      r.emoji === broadcast.emoji
        ? {
            ...r,
            count: already ? r.count : r.count + 1,
            me: r.me || isMe,
            users: already ? users : [...users, reactor],
          }
        : r,
    );
  }

  if (!existing) {
    return reactions;
  }

  const nextUsers = users.filter((user) => user.id !== broadcast.userId);
  if (existing.count <= 1) {
    return reactions.filter((r) => r.emoji !== broadcast.emoji);
  }

  return reactions.map((r) =>
    r.emoji === broadcast.emoji
      ? {
          ...r,
          count: r.count - 1,
          me: isMe ? false : r.me,
          users: nextUsers,
        }
      : r,
  );
}

/** The broadcast schema leaves authorTag optional; the UI type does not. */
function toChatMessage(message: MessageBroadcast["message"]): ChatMessage {
  return {
    ...message,
    authorTag: message.authorTag ?? null,
    reactions: message.reactions ?? [],
    replyTo: message.replyTo ?? null,
    attachments: message.attachments ?? [],
    mentionEveryone: message.mentionEveryone ?? false,
    mentionHere: message.mentionHere ?? false,
    isAutomod: message.isAutomod ?? false,
    chance: message.chance ?? null,
    poll: message.poll ?? null,
  };
}

function createNonce(): string {
  return createSendNonce();
}

// --- threads ---
/**
 * Which WS frames subscribe and unsubscribe this controller's channel. The
 * default is the primary view (`join-channel`, which the server treats as
 * exclusive); the thread panel passes the `thread-join` pair instead, which
 * targets the server's secondary view slot — so a thread controller can run
 * beside the main one without stealing its live delivery.
 */
export interface ChannelFrames {
  join: (channelId: string) => ChatClientMessage;
  leave: () => ChatClientMessage;
}

const PRIMARY_CHANNEL_FRAMES: ChannelFrames = {
  join: (channelId) => ({ type: "join-channel", channelId }),
  leave: () => ({ type: "leave-channel" }),
};

export const THREAD_CHANNEL_FRAMES: ChannelFrames = {
  join: (channelId) => ({ type: "thread-join", channelId }),
  leave: () => ({ type: "thread-leave" }),
};

/** Whether the window is in front of the reader. Browser only; true elsewhere. */
function windowState(): { documentVisible: boolean; windowFocused: boolean } {
  if (typeof document === "undefined") {
    return { documentVisible: true, windowFocused: true };
  }
  return {
    documentVisible: document.visibilityState === "visible",
    windowFocused: document.hasFocus(),
  };
}

export function createChatController(
  transport: RealtimeTransport,
  frames: ChannelFrames = PRIMARY_CHANNEL_FRAMES,
) {
  let messages: ChatMessage[] = [];
  let presence: PresenceUpdate["users"] = [];
  /**
   * The durable copy of every text send until the server answers it. Only
   * the primary controller keeps one: the thread panel shares the account's
   * storage key, and two writers would overwrite each other. Thread sends
   * still ride the transport's in-memory queue while offline, as before.
   */
  const ownsOutbox = frames === PRIMARY_CHANNEL_FRAMES;
  let outbox: OutboxEntry[] = [];
  /**
   * The nonces this controller currently holds, so a storage write can merge
   * around other tabs' rows. A nonce leaves the set on the write that removes
   * its row, so the set is never larger than the outbox itself.
   */
  const ownedNonces = new Set<string>();
  /**
   * Which socket a send went out on. Bumped by `resubscribe`, so a send
   * that was in flight when the socket dropped is told apart from one the
   * current socket already carries, and replayed rather than skipped.
   */
  let socketGeneration = 0;
  const sentOnGeneration = new Map<string, number>();
  let outboxFlushTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * The presence sequence this controller has applied up to for its channel.
   *
   * 0 means "no baseline", which is also what an empty channel restarts from,
   * so the first delta after an empty channel is self-sufficient. See
   * `presenceDeltaSchema` in `@pqp/shared` for the whole rule.
   */
  let presenceSeq = 0;
  /** One in-flight vote per poll so a double-tap cannot stack optimistic counts. */
  const pollVotesInFlight = new Set<string>();
  let channelId: string | null = null;
  let currentUserId: string | null = null;
  let currentUsername: string | null = null;
  let currentUser: { displayName: string; avatarUrl: string | null; tag: string | null } | null =
    null;
  let listener: (() => void) | null = null;
  let hasMore = false;
  /**
   * Rows shown from memory (`showRemembered`) and not confirmed by the server
   * yet. The first page read takes them all away and puts back what it holds.
   */
  let remembered: ReadonlySet<string> | null = null;
  let hasNewer = false;
  let loadingOlder = false;
  let loadingNewer = false;
  /**
   * Newest message the window was actually paged up to. Distinct from the last
   * row on screen: one sent while parked in history sits at the end without
   * closing the gap the forward cursor still has to walk.
   */
  let newestLoadedId: string | null = null;
  /**
   * Bumped whenever a page replaces the window. A page that was fetched to
   * extend the old window is about a different stretch of history once this
   * moves, so it is dropped rather than stitched onto the new one. Sending
   * from a jump made that race routine: the send goes back to the present
   * while a page forward is often still in flight.
   */
  let windowGeneration = 0;
  /**
   * Bumped by every jump, every return to the tail and every send. A page
   * fetched around a message is dropped when this moved while it was out:
   * the reader has since asked for something newer (another message, the
   * present, their own send), and the late page would replace the window
   * they are now in with the one they left.
   */
  let jumpSeq = 0;

  const typing = new Map<
    string,
    { displayName: string; expiresAt: number; activity?: { tool: string | null } }
  >();
  /**
   * Why a server bot did not answer this member here, sent to them alone
   * (`bot-notice`). Shown until dismissed, until the bot speaks in the
   * channel, or until the time it named has passed.
   */
  let botNotice: BotNotice | null = null;
  /**
   * `getTypingUsers()` used to build a brand-new array on every call, even
   * when nobody's typing state had actually changed — and it is called on
   * every render of whatever reads it, which in a busy channel is every
   * render of the whole app (a message, a reaction, a roster tick). A fresh
   * array is a new prop reference downstream, which is exactly what defeats
   * `memo()`. This caches the last built list and its keys, and only builds
   * again when the active typers actually differ.
   */
  let typingUsersCache: TypingUser[] = [];
  let typingUsersCacheKey = "";
  const sendTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const retryUnlockTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let lastTypingSentAt = 0;
  let typingSweep: ReturnType<typeof setInterval> | null = null;
  let slowModeSeconds = 0;
  let bypassSlowMode = false;
  /**
   * One hold per channel. A single timestamp used to follow you into the next
   * channel, and `joinChannel` used to wipe it, so a hop looked like the wait
   * had ended.
   */
  const slowModeHolds = new Map<
    string,
    {
      until: number;
      nonce: string | null;
      timer: ReturnType<typeof setTimeout> | null;
    }
  >();

  function emit() {
    listener?.();
  }

  /**
   * Drop messages the server no longer has, whether one delete or a hundred.
   *
   * Does not emit: the caller decides, because a bulk frame and a single frame
   * arrive on different paths and only one of them should also be re-rendered
   * per id.
   */
  function forgetMessages(removedIds: readonly string[]): void {
    const removed = new Set(removedIds);
    messages = messages
      .filter((entry) => !removed.has(entry.id))
      // The parent column is nulled server-side, so nothing will ever re-tell
      // us this. Marking it here is what keeps a reply from pointing at a row
      // that is no longer on screen.
      .map((entry) =>
        entry.replyTo && removed.has(entry.replyTo.id)
          ? {
              ...entry,
              replyTo: {
                ...entry.replyTo,
                authorId: null,
                authorName: null,
                excerpt: "",
                deleted: true,
              },
            }
          : entry,
      );
    // The forward cursor cannot point at a row the server has forgotten:
    // paging from it would 400 and strand the reader in history.
    if (newestLoadedId !== null && removed.has(newestLoadedId)) {
      newestLoadedId =
        [...messages].reverse().find((entry) => !isOptimistic(entry))?.id ??
        null;
    }
  }

  function persistOutbox() {
    if (ownsOutbox && currentUserId) {
      saveOutbox(currentUserId, outbox, ownedNonces);
    }
  }

  function rememberInOutbox(entry: OutboxEntry) {
    if (!ownsOutbox) {
      return;
    }
    ownedNonces.add(entry.nonce);
    outbox = [...outbox.filter((item) => item.nonce !== entry.nonce), entry];
    // The same cap storage applies, enforced here too so a long offline
    // stretch does not hold every body in memory and replay them all. The
    // oldest give way, and their bubbles say so rather than waiting forever.
    let evictedNonces: Set<string> | null = null;
    if (outbox.length > MAX_OUTBOX_ENTRIES) {
      const evicted = outbox.slice(0, outbox.length - MAX_OUTBOX_ENTRIES);
      outbox = outbox.slice(-MAX_OUTBOX_ENTRIES);
      evictedNonces = new Set(evicted.map((item) => item.nonce));
      for (const nonce of evictedNonces) {
        clearSendTimer(nonce);
        sentOnGeneration.delete(nonce);
      }
      messages = messages.map((message) =>
        message.nonce && evictedNonces!.has(message.nonce) && message.pending
          ? { ...message, pending: false, queued: false, failed: true }
          : message,
      );
    }
    persistOutbox();
    if (evictedNonces) {
      // Owned through the write above, so their rows left storage too.
      for (const nonce of evictedNonces) {
        ownedNonces.delete(nonce);
      }
    }
  }

  function stopOutboxFlush() {
    if (outboxFlushTimer) {
      clearTimeout(outboxFlushTimer);
      outboxFlushTimer = null;
    }
  }

  function forgetInOutbox(nonce: string) {
    // `transmit` marks every connected send's generation here, durable or
    // not — an attachment, a chance/poll roll, or a thread panel's send
    // (which never owns the outbox at all). Only a durable send ever enters
    // `outbox` below, so clearing this unconditionally, before the early
    // return, is what keeps a long-lived tab from leaking one entry per
    // non-durable send for the life of the controller.
    sentOnGeneration.delete(nonce);
    if (!ownsOutbox || !outbox.some((item) => item.nonce === nonce)) {
      return;
    }
    outbox = outbox.filter((item) => item.nonce !== nonce);
    persistOutbox();
    ownedNonces.delete(nonce);
  }

  function setQueued(nonce: string, queued: boolean) {
    let changed = false;
    messages = messages.map((message) => {
      if (
        message.nonce !== nonce ||
        !message.pending ||
        Boolean(message.queued) === queued
      ) {
        return message;
      }
      changed = true;
      return { ...message, queued };
    });
    if (changed) {
      emit();
    }
  }

  function buildOptimistic(input: {
    nonce: string;
    channelId: string;
    body: string;
    createdAt: string;
    replyTo: ChatMessage["replyTo"];
    attachments: Attachment[];
    queued: boolean;
  }): ChatMessage {
    return {
      id: `pending:${input.nonce}`,
      channelId: input.channelId,
      authorId: currentUserId ?? "",
      authorName: currentUser?.displayName ?? "You",
      authorTag: currentUser?.tag ?? null,
      authorAvatarUrl: currentUser?.avatarUrl ?? null,
      body: input.body,
      createdAt: input.createdAt,
      editedAt: null,
      reactions: [],
      attachments: input.attachments,
      // A message is never born pinned — only ever pinned after the fact by
      // someone reacting to it once it exists.
      pinnedAt: null,
      pinnedBy: null,
      // Same reasoning as pins: unfurling happens after the message exists,
      // via the message-update broadcast the server sends once it resolves.
      embeds: [],
      // The composer only ever sends as the signed-in user, never as a
      // webhook — an optimistic bubble is never one.
      isWebhook: false,
      isAutomod: false,
      webhookEmbeds: [],
      mentionEveryone: false,
      mentionHere: false,
      // A message is never born with a thread either.
      thread: null,
      chance: null,
      poll: null,
      replyTo: input.replyTo,
      pending: true,
      queued: input.queued,
      nonce: input.nonce,
    };
  }

  /**
   * Put the outbox's bubbles for this channel back on screen after a page
   * replaced the window. A reload, or a channel reopened, must show what is
   * still waiting to go out; they sit after the page since they are newer
   * than anything stored.
   */
  function restoreOutboxBubbles() {
    if (!ownsOutbox || !channelId || hasNewer) {
      return;
    }
    const present = new Set(messages.map((message) => message.nonce));
    const restored = outbox
      .filter((entry) => entry.channelId === channelId && !present.has(entry.nonce))
      .map((entry) =>
        buildOptimistic({
          nonce: entry.nonce,
          channelId: entry.channelId,
          body: entry.body,
          createdAt: entry.createdAt,
          // Only the parent's id survives storage; the broadcast that
          // replaces this bubble carries the full quote.
          replyTo: null,
          attachments: [],
          queued: !transport.isConnected() || !sendTimers.has(entry.nonce),
        }),
      );
    if (restored.length > 0) {
      messages = [...messages, ...restored];
    }
  }

  function clearSendTimer(nonce: string) {
    const timer = sendTimers.get(nonce);
    if (timer) {
      clearTimeout(timer);
      sendTimers.delete(nonce);
    }
  }

  function clearRetryUnlock(nonce: string) {
    const timer = retryUnlockTimers.get(nonce);
    if (timer) {
      clearTimeout(timer);
      retryUnlockTimers.delete(nonce);
    }
  }

  function heldUntilFor(id: string | null): number {
    if (!id) {
      return 0;
    }
    const hold = slowModeHolds.get(id);
    if (!hold || hold.until <= Date.now()) {
      return 0;
    }
    return hold.until;
  }

  function clearSlowModeHold(id: string | null = channelId) {
    if (!id) {
      return;
    }
    const hold = slowModeHolds.get(id);
    if (hold?.timer) {
      clearTimeout(hold.timer);
    }
    slowModeHolds.delete(id);
  }

  function clearAllSlowModeHolds() {
    for (const hold of slowModeHolds.values()) {
      if (hold.timer) {
        clearTimeout(hold.timer);
      }
    }
    slowModeHolds.clear();
  }

  function applySlowModeHold(id: string, until: number, nonce: string | null) {
    clearSlowModeHold(id);
    const now = Date.now();
    if (until <= now) {
      return;
    }
    const timer = setTimeout(() => {
      const hold = slowModeHolds.get(id);
      if (hold?.timer === timer) {
        slowModeHolds.delete(id);
        emit();
      }
    }, until - now);
    slowModeHolds.set(id, { until, nonce, timer });
  }

  /**
   * Sends still waiting on their uploads (`sendMessage` with pending files)
   * that the reader walked away from. Switching channel empties `messages`,
   * so without this the upload's answer had nothing to update: a failure was
   * lost silently, and the bubble was missing on the way back. Keyed by nonce;
   * each row carries its own `channelId`, and `applyPage` puts it back.
   */
  const heldUploadSends = new Map<string, ChatMessage>();
  /**
   * Upload sends on the wire with no answer yet. A switch holds their bubble
   * like an upload in progress, so a refusal that lands while the reader is
   * elsewhere still has a row to fail.
   */
  const awaitingAnswer = new Set<string>();

  /** A held send the server answered for good: it is stored, or gone. */
  function dropHeldSend(nonce: string) {
    awaitingAnswer.delete(nonce);
    const held = heldUploadSends.get(nonce);
    if (!held) {
      return;
    }
    heldUploadSends.delete(nonce);
    clearSendTimer(nonce);
    revokeLocalPreviews(held);
  }

  /** Account change or dispose: nothing held may answer or fire later. */
  function clearHeldSends() {
    for (const [nonce, held] of heldUploadSends) {
      clearSendTimer(nonce);
      revokeLocalPreviews(held);
    }
    heldUploadSends.clear();
    awaitingAnswer.clear();
  }

  /**
   * Per channel, the sends still waiting to go on the wire, chained in the
   * order Enter was pressed. A message typed after one whose files are still
   * uploading waits behind it, so the server stores them in the order the
   * bubbles show.
   */
  const sendTails = new Map<string, Promise<void>>();
  /** Sends waiting in a tail. Held over a channel switch, and not replayed by `flushOutbox`. */
  const queuedBehind = new Set<string>();
  /** Per send, the aborts of the uploads it took over from the composer. */
  const uploadAborts = new Map<string, (() => void)[]>();
  let disposed = false;
  /** Bumped when the account changes: a queued send never goes out as somebody else. */
  let accountEpoch = 0;

  /** The gap the server keeps between two sends in a slow-mode channel. */
  function slowModeGapMs(target: string): number {
    return channelId === target && !bypassSlowMode && slowModeSeconds > 0
      ? slowModeSeconds * 1000 + SLOW_MODE_GAP_MARGIN_MS
      : 0;
  }

  /**
   * `go` returns false when it sent nothing. After a send in a slow-mode
   * channel the next queued one waits out the gap, so two sends that were
   * held behind the same upload are not refused for going back to back.
   */
  function inSendOrder(target: string, wait: Promise<unknown>, go: () => boolean | void) {
    const prior = sendTails.get(target) ?? Promise.resolve();
    const epoch = accountEpoch;
    // Read now, while `target` is the open channel: after a switch only this
    // copy knows its slow mode.
    const queuedGap = slowModeGapMs(target);
    const mine = prior
      .then(() => wait)
      .catch(() => undefined)
      .then(() => {
        if (disposed || epoch !== accountEpoch) {
          return undefined;
        }
        const sent = go() !== false;
        const gap = sent ? (channelId === target ? slowModeGapMs(target) : queuedGap) : 0;
        return gap > 0 ? new Promise<void>((resolve) => setTimeout(resolve, gap)) : undefined;
      })
      .catch(() => undefined);
    sendTails.set(target, mine);
    void mine.then(() => {
      if (sendTails.get(target) === mine) {
        sendTails.delete(target);
      }
    });
  }

  /** Sends now, or after the channel's queued sends when there are any. */
  function transmitInOrder(target: string, go: () => boolean | void) {
    if (sendTails.has(target)) {
      inSendOrder(target, Promise.resolve(), go);
    } else {
      go();
    }
  }

  function updateUploadSend(nonce: string, patch: (message: ChatMessage) => ChatMessage): ChatMessage | null {
    let found: ChatMessage | null = null;
    messages = messages.map((message) => {
      if (message.nonce !== nonce) {
        return message;
      }
      found = patch(message);
      return found;
    });
    if (found) {
      return found;
    }
    const held = heldUploadSends.get(nonce);
    if (!held) {
      return null;
    }
    const next = patch(held);
    heldUploadSends.set(nonce, next);
    return next;
  }

  function startSlowModeHold(nonce: string, durationMs: number) {
    if (!channelId || bypassSlowMode || durationMs <= 0) {
      return;
    }
    applySlowModeHold(channelId, Date.now() + durationMs, nonce);
  }

  function armRetryUnlock(nonce: string, waitMs: number) {
    clearRetryUnlock(nonce);
    retryUnlockTimers.set(
      nonce,
      setTimeout(() => {
        retryUnlockTimers.delete(nonce);
        messages = messages.map((message) =>
          message.nonce === nonce && message.retryAvailableAt
            ? { ...message, retryAvailableAt: undefined }
            : message,
        );
        emit();
      }, waitMs),
    );
  }

  /**
   * `target` is the channel the server named. A send to a channel the reader
   * has left is only in `heldUploadSends`, and is failed there so the way back
   * shows it with Retry.
   */
  function markRejected(
    nonce: string,
    reason: MessageRejectReason,
    retryAfterMs?: number,
    automodMessage?: string,
    target: string | null = channelId,
  ) {
    const here = target === channelId;
    const held = heldUploadSends.get(nonce);
    const heldMatches = Boolean(held && held.channelId === target && (held.pending || held.failed));
    // A refusal for another channel that matches nothing held is not ours.
    if (!here && !heldMatches) {
      return;
    }
    clearSendTimer(nonce);
    clearRetryUnlock(nonce);
    forgetInOutbox(nonce);
    awaitingAnswer.delete(nonce);
    let waitMs: number | undefined;
    if (!isPermanentRejectReason(reason)) {
      if (retryAfterMs && retryAfterMs > 0) {
        waitMs = retryAfterMs;
      } else if (reason === "slow-mode" && here && slowModeSeconds > 0) {
        waitMs = slowModeSeconds * 1000;
      }
    }
    const retryAvailableAt = waitMs ? Date.now() + waitMs : undefined;
    const refuse = (message: ChatMessage): ChatMessage => ({
      ...message,
      pending: false,
      failed: true,
      rejectReason: reason,
      retryAvailableAt,
      ...(automodMessage ? { automodMessage } : {}),
    });
    let changed = false;
    if (here) {
      messages = messages.map((message) => {
        if (message.nonce !== nonce || (!message.pending && !message.failed)) {
          return message;
        }
        changed = true;
        return refuse(message);
      });
    }
    if (!changed && held && heldMatches) {
      heldUploadSends.set(nonce, refuse(held));
    } else if (!changed) {
      return;
    }
    if (target) {
      if (reason === "slow-mode") {
        if (waitMs && !(here && bypassSlowMode)) {
          applySlowModeHold(target, Date.now() + waitMs, nonce);
        }
      } else if (slowModeHolds.get(target)?.nonce === nonce) {
        clearSlowModeHold(target);
      }
    }
    if (changed) {
      if (retryAvailableAt && waitMs) {
        armRetryUnlock(nonce, waitMs);
      }
      emit();
    }
  }

  function markFailed(nonce: string) {
    // The server was reachable and never answered: this is a real failure,
    // with Retry on the bubble, not something to replay on the next connect.
    forgetInOutbox(nonce);
    sendTimers.delete(nonce);
    awaitingAnswer.delete(nonce);
    let changed = false;
    messages = messages.map((message) => {
      if (message.nonce !== nonce || !message.pending) {
        return message;
      }
      changed = true;
      return { ...message, pending: false, failed: true };
    });
    const held = heldUploadSends.get(nonce);
    if (!changed && held?.pending) {
      heldUploadSends.set(nonce, { ...held, pending: false, failed: true });
    }
    if (changed) {
      emit();
    }
  }

  function transmit(
    nonce: string,
    body: string,
    targetChannelId: string,
    replyToId?: string,
    attachmentIds: string[] = [],
    interactive?: { chance?: ChanceRequest; poll?: PollRequest },
  ) {
    clearSendTimer(nonce);
    const durable =
      ownsOutbox &&
      attachmentIds.length === 0 &&
      !interactive?.chance &&
      !interactive?.poll;
    if (durable) {
      const existing = messages.find((message) => message.nonce === nonce);
      rememberInOutbox({
        nonce,
        channelId: targetChannelId,
        body,
        replyToId: replyToId ?? null,
        createdAt: existing?.createdAt ?? new Date().toISOString(),
      });
    }
    // Only start the failure clock once the message is actually on the wire.
    // While offline the transport queues it and delivers it on reconnect, so
    // failing it here would invite a retry that sends the same message twice.
    if (transport.isConnected()) {
      sentOnGeneration.set(nonce, socketGeneration);
      sendTimers.set(
        nonce,
        setTimeout(() => markFailed(nonce), SEND_TIMEOUT_MS),
      );
    } else if (durable) {
      // Held in the outbox, not the transport's queue: `flushOutbox` sends
      // it once the socket is ready, and storage keeps it across a reload.
      setQueued(nonce, true);
      return;
    }
    transport.sendChat({
      type: "message-create",
      channelId: targetChannelId,
      body,
      nonce,
      ...(replyToId ? { replyToId } : {}),
      ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
      ...(interactive?.chance ? { chance: interactive.chance } : {}),
      ...(interactive?.poll ? { poll: interactive.poll } : {}),
    });
  }

  function startTypingSweep() {
    if (typingSweep) {
      return;
    }
    typingSweep = setInterval(() => {
      const now = Date.now();
      let changed = false;
      for (const [userId, entry] of typing) {
        if (entry.expiresAt <= now) {
          typing.delete(userId);
          changed = true;
        }
      }
      if (typing.size === 0 && typingSweep) {
        clearInterval(typingSweep);
        typingSweep = null;
      }
      if (changed) {
        emit();
      }
    }, 1_000);
  }

  function resetChannelState() {
    for (const message of messages) {
      if (
        message.nonce &&
        (message.uploading ||
          queuedBehind.has(message.nonce) ||
          (message.pending && awaitingAnswer.has(message.nonce)))
      ) {
        // Still uploading, queued behind an upload, or sent with no answer
        // yet: keep it, previews and all, for its channel.
        heldUploadSends.set(message.nonce, message);
        continue;
      }
      revokeLocalPreviews(message);
    }
    // A held send keeps its failure clock: no answer still fails it.
    for (const [nonce, timer] of sendTimers) {
      if (!heldUploadSends.has(nonce)) {
        clearTimeout(timer);
        sendTimers.delete(nonce);
      }
    }
    for (const timer of retryUnlockTimers.values()) {
      clearTimeout(timer);
    }
    retryUnlockTimers.clear();
    typing.clear();
    botNotice = null;
    messages = [];
    windowGeneration += 1;
    presence = [];
    // The sequence belongs to the channel, not to the socket, so switching
    // channels must forget it. Keeping it would make the new channel's
    // baseline-then-delta pair read as a gap and leave the subtitle stale
    // until the next keyframe.
    presenceSeq = 0;
    pollVotesInFlight.clear();
    hasMore = false;
    remembered = null;
    hasNewer = false;
    newestLoadedId = null;
  }

  function dropRemembered(): void {
    if (remembered) {
      const ids = remembered;
      remembered = null;
      messages = messages.filter((message) => !ids.has(message.id));
    }
  }

  /**
   * Replace the window with a fetched page. A history re-sync (channel open, a
   * resync after reconnect, a jump) must not throw away a message the user is
   * still sending — the reconnect path would otherwise silently swallow
   * anything typed as the socket dropped.
   */
  function applyPage(
    next: Message[],
    moreAvailable: boolean,
    newerAvailable: boolean,
  ) {
    dropRemembered();
    const stored = new Set(next.map((message) => message.id));
    // Keeping only the *optimistic* rows was one beat short. A page requested
    // when a channel opened and answered a moment later has a window in it, and
    // a message sent into that window is usually confirmed by its broadcast
    // before the page lands — at which point it is an ordinary stored message,
    // and it was dropped, having never been in a page that predates it. That is
    // the iOS "started a thread and sent a message but that failed" report: a
    // thread is opened in order to type into it, so the send is always inside
    // that window.
    //
    // Live traffic is only carried across when BOTH windows are the tail. The
    // old window being the tail is what makes a surviving row newer than the
    // page rather than left over from somewhere else in history, and the new
    // page being the tail is what gives it a place to sit — `resetToTail` and
    // a jump both replace the window outright, and hanging live messages off
    // the end of an older one would show them an hour early.
    const carryLive = !hasNewer && !newerAvailable;
    // One exception to "only when both are the tail": the reader's own send
    // from a jump into history. Sending takes them back to the present
    // (`message-list.tsx`), and when the broadcast confirms the row before the
    // tail page lands, it is no longer optimistic and would be dropped. A row
    // carrying a nonce was sent from this client (a fetched page never has
    // one). The nonce stays on the row after it is confirmed, so it alone
    // does not say "racing this page". A send older than the page's first row
    // sits outside the page, and carrying it would hang it above the page with
    // a gap between, so it goes. A send inside the page's span or after it and
    // missing from the page was not committed when the page was read: the
    // server stamps `createdAt` when its transaction starts, so a message that
    // committed sooner can be in the page with a later time than the send.
    const pageStart = next.length > 0 ? toStoredMessage(next[0]) : null;
    const racedThePage = (message: ChatMessage) =>
      !newerAvailable &&
      message.nonce !== undefined &&
      (pageStart === null || byPosition(message, pageStart) > 0);
    const inFlight = messages.filter(
      (message) =>
        !stored.has(message.id) &&
        (carryLive || isOptimistic(message) || racedThePage(message)),
    );

    // A reconnect resync (`transport.onReady` in App.tsx) refetches only the
    // tail and hands it to `setMessages` with the window otherwise untouched,
    // so when that window also holds an older page the user scrolled up into
    // (`loadOlder`), every row of it is "not in `stored`" too, and rode along
    // in `inFlight` as if it were live traffic newer than the fetched page.
    // Concatenating put it after the fresh tail instead of before it — an old
    // message rendered below new ones. Carried-over rows still belong wherever
    // their timestamp puts them, so — as `loadNewer` already does below —
    // everything that is not still in flight gets one stable sort, and only
    // the genuinely-pending rows (still sending, no server timestamp to sort
    // by) stay pinned at the end.
    const settled = [
      ...next.map(toStoredMessage),
      ...inFlight.filter((message) => !isOptimistic(message)),
    ].sort(byPosition);
    messages = [...settled, ...inFlight.filter(isOptimistic)];
    // Uploads sent here before the reader left come back as they are now:
    // still uploading, or failed with the reason on the bubble.
    // A sent one the page already holds was stored with no broadcast seen:
    // the page row wins. A claimed attachment id belongs to one message only.
    const storedIds = new Set<string>();
    const storedAttachmentIds = new Set<string>();
    for (const message of messages) {
      if (!isOptimistic(message)) {
        storedIds.add(message.id);
        for (const attachment of message.attachments ?? []) {
          storedAttachmentIds.add(attachment.id);
        }
      }
    }
    for (const [nonce, held] of heldUploadSends) {
      if (held.channelId !== channelId) {
        continue;
      }
      const stored =
        storedIds.has(held.id) ||
        (!held.uploading &&
          (held.attachments ?? []).some((attachment) => storedAttachmentIds.has(attachment.id)));
      if (stored) {
        dropHeldSend(nonce);
        continue;
      }
      heldUploadSends.delete(nonce);
      if (!messages.some((message) => message.nonce === nonce)) {
        messages = [...messages, held];
        const waitMs = held.retryAvailableAt ? held.retryAvailableAt - Date.now() : 0;
        if (held.failed && waitMs > 0) {
          armRetryUnlock(nonce, waitMs);
        }
      }
    }
    windowGeneration += 1;
    hasMore = moreAvailable;
    hasNewer = newerAvailable;
    newestLoadedId = next[next.length - 1]?.id ?? null;
    restoreOutboxBubbles();
    emit();
  }

  /**
   * Send everything the outbox still holds. Runs on every ready socket, so a
   * message typed offline goes out on reconnect and a message saved before a
   * reload goes out on the first connect after it. The server answers a nonce
   * it has already stored with the existing row, so a replay is harmless.
   */
  function flushOutbox() {
    stopOutboxFlush();
    // No account, no replay: a socket that comes up after a logout must not
    // carry the previous person's rows under whoever signs in next.
    if (!ownsOutbox || !currentUserId || !transport.isConnected()) {
      return;
    }
    const due = outbox.filter(
      (entry) =>
        sentOnGeneration.get(entry.nonce) !== socketGeneration &&
        // Its tail sends it, after the upload ahead of it.
        !queuedBehind.has(entry.nonce),
    );
    if (due.length === 0) {
      return;
    }
    const sendChunk = (limit: number) => {
      const chunk = due.splice(0, limit);
      for (const entry of chunk) {
        // A send still waiting on the old socket is replayed on this one;
        // the nonce keeps it from posting twice. `transmit` starts the
        // failure clock afresh, since the socket is connected here.
        clearSendTimer(entry.nonce);
        transmit(entry.nonce, entry.body, entry.channelId, entry.replyToId ?? undefined);
      }
      const nonces = new Set(chunk.map((entry) => entry.nonce));
      let changed = false;
      messages = messages.map((message) => {
        if (!message.nonce || !nonces.has(message.nonce) || !message.queued) {
          return message;
        }
        changed = true;
        return { ...message, queued: false };
      });
      if (changed) {
        emit();
      }
    };
    sendChunk(OUTBOX_FLUSH_FIRST_BURST);
    const tick = () => {
      outboxFlushTimer = null;
      if (!currentUserId || !transport.isConnected() || due.length === 0) {
        return;
      }
      sendChunk(OUTBOX_FLUSH_CHUNK);
      if (due.length > 0) {
        outboxFlushTimer = setTimeout(tick, OUTBOX_FLUSH_INTERVAL_MS);
      }
    };
    if (due.length > 0) {
      outboxFlushTimer = setTimeout(tick, OUTBOX_FLUSH_INTERVAL_MS);
    }
  }

  return {
    onChange(cb: () => void) {
      listener = cb;
    },

    setCurrentUser(user: {
      id: string;
      displayName: string;
      avatarUrl: string | null;
      tag: string | null;
      username?: string | null;
    } | null) {
      const previousUserId = currentUserId;
      currentUserId = user?.id ?? null;
      currentUsername = user?.username ?? null;
      if (currentUserId !== previousUserId) {
        accountEpoch += 1;
        for (const aborts of uploadAborts.values()) {
          aborts.forEach((abort) => abort());
        }
        uploadAborts.clear();
        queuedBehind.clear();
        clearHeldSends();
      }
      if (ownsOutbox && currentUserId !== previousUserId) {
        // The rows belong to an account, not to the tab. A sign-out drops
        // them from memory (storage keeps them for that person's next
        // sign-in) so nothing is replayed under whoever comes next.
        stopOutboxFlush();
        sentOnGeneration.clear();
        ownedNonces.clear();
        outbox = currentUserId ? loadOutbox(currentUserId) : [];
        for (const entry of outbox) {
          ownedNonces.add(entry.nonce);
        }
      }
      currentUser = user
        ? {
            displayName: user.displayName,
            avatarUrl: user.avatarUrl,
            tag: user.tag,
          }
        : null;
    },

    getMessages() {
      return messages;
    },

    getPresence() {
      return presence;
    },

    getBotNotice(): BotNotice | null {
      if (botNotice?.retryAt && new Date(botNotice.retryAt).getTime() <= Date.now()) {
        return null;
      }
      return botNotice;
    },

    dismissBotNotice() {
      if (botNotice) {
        botNotice = null;
        emit();
      }
    },

    getTypingUsers(): TypingUser[] {
      const now = Date.now();
      const active = [...typing.entries()].filter(
        ([, entry]) => entry.expiresAt > now,
      );
      // Sorted by userId so the key does not depend on Map iteration order;
      // displayName rides along so a rename mid-typing invalidates the cache
      // too, not just a change in who is active. JSON.stringify rather than
      // a joined string: a display name may itself contain the separator
      // (a comma, say), and two different active sets could then stringify
      // to the same joined text. `JSON.stringify` on the tuple array escapes
      // each field, so no display name can forge a collision.
      const key = JSON.stringify(
        active
          .map(([userId, entry]) => [userId, entry.displayName, entry.activity?.tool ?? ""] as const)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      );
      if (key === typingUsersCacheKey) {
        return typingUsersCache;
      }
      typingUsersCacheKey = key;
      typingUsersCache = active.map(([userId, entry]) => ({
        userId,
        displayName: entry.displayName,
        ...(entry.activity ? { activity: entry.activity } : {}),
      }));
      return typingUsersCache;
    },

    getChannelId() {
      return channelId;
    },

    getSlowModeHeldUntil() {
      return heldUntilFor(channelId);
    },

    setSlowMode(options: { seconds: number; bypass: boolean }) {
      const nextSeconds = Math.max(0, options.seconds);
      const nextBypass = options.bypass;
      if (nextSeconds === slowModeSeconds && nextBypass === bypassSlowMode) {
        return;
      }
      slowModeSeconds = nextSeconds;
      bypassSlowMode = nextBypass;
      if (bypassSlowMode || slowModeSeconds <= 0) {
        const hadHold = heldUntilFor(channelId) > 0;
        clearSlowModeHold(channelId);
        if (hadHold) {
          emit();
        }
      }
    },

    hasMoreHistory() {
      return hasMore;
    },

    /** True while the window stops short of the newest message in the channel. */
    hasNewerHistory() {
      return hasNewer;
    },

    isLoadingOlder() {
      return loadingOlder;
    },

    isLoadingNewer() {
      return loadingNewer;
    },

    setMessages(next: Message[], moreAvailable = false, newerAvailable = false) {
      applyPage(next, moreAvailable, newerAvailable);
    },

    /**
     * The same rows read again after the join (`lib/early-history.ts`).
     * `onScreen` is what the first read had put there: any of those rows the
     * page covers and no longer holds was deleted while nobody was listening.
     * A page sharing none of them is further on than the window, which would
     * leave a hole, so the old rows go and scrolling up fetches them again.
     */
    catchUp(
      onScreen: ReadonlySet<string>,
      page: Message[],
      moreAvailable: boolean,
    ) {
      const fresh = new Set(page.map((message) => message.id));
      const first = page[0] ? toStoredMessage(page[0]) : null;
      if (moreAvailable && !page.some((message) => onScreen.has(message.id))) {
        messages = messages.filter((entry) => !onScreen.has(entry.id));
      } else {
        forgetMessages(
          messages
            .filter(
              (entry) =>
                onScreen.has(entry.id) &&
                !fresh.has(entry.id) &&
                (!moreAvailable || first === null || byPosition(entry, first) > 0),
            )
            .map((entry) => entry.id),
        );
      }
      applyPage(page, moreAvailable, false);
    },

    /**
     * Prepend one page of older history. Returns how many messages were added so
     * the caller can restore scroll position.
     */
    async loadOlder(): Promise<number> {
      const target = channelId;
      const oldest = messages.find((message) => !message.pending);
      // Not from a remembered window: its page is on the way and replaces it.
      if (!target || !oldest || !hasMore || loadingOlder || remembered) {
        return 0;
      }
      loadingOlder = true;
      const generation = windowGeneration;
      emit();
      try {
        const page = await fetchHistory(target, {
          before: oldest.id,
          limit: MESSAGE_PAGE_SIZE,
        });
        if (channelId !== target || windowGeneration !== generation) {
          return 0;
        }
        const known = new Set(messages.map((message) => message.id));
        const older = page.messages
          .filter((message) => !known.has(message.id))
          .map(toStoredMessage);
        messages = [...older, ...messages];
        hasMore = page.hasMore;
        return older.length;
      } catch (error) {
        if (isUnknownCursor(error)) {
          hasMore = false;
        }
        return 0;
      } finally {
        loadingOlder = false;
        emit();
      }
    },

    /**
     * Append one page of newer history. Returns how many messages were added so
     * the caller can tell fetched history apart from live traffic.
     */
    async loadNewer(): Promise<number> {
      const target = channelId;
      if (!target || !newestLoadedId || !hasNewer || loadingNewer) {
        return 0;
      }
      loadingNewer = true;
      const generation = windowGeneration;
      emit();
      try {
        const page = await fetchHistory(target, {
          after: newestLoadedId,
          limit: MESSAGE_PAGE_SIZE,
        });
        if (channelId !== target || windowGeneration !== generation) {
          return 0;
        }
        const known = new Set(messages.map((message) => message.id));
        const newer = page.messages
          .filter((message) => !known.has(message.id))
          .map(toStoredMessage);
        // Sorted rather than appended: anything sent from inside the window is
        // newer than every message this page just closed the gap with.
        messages = [
          ...[...messages.filter((message) => !isOptimistic(message)), ...newer].sort(
            byPosition,
          ),
          ...messages.filter(isOptimistic),
        ];
        hasNewer = page.hasNewer;
        newestLoadedId = newer[newer.length - 1]?.id ?? newestLoadedId;
        return newer.length;
      } catch (error) {
        if (isUnknownCursor(error)) {
          hasNewer = false;
        }
        return 0;
      } finally {
        loadingNewer = false;
        emit();
      }
    },

    /**
     * Bring a message into the window, fetching history around it when it is not
     * already loaded. False means it cannot be reached at all: deleted, or in a
     * channel this window is not showing.
     */
    async jumpTo(messageId: string): Promise<boolean> {
      jumpSeq += 1;
      const seq = jumpSeq;
      const target = channelId;
      if (!target) {
        return false;
      }
      if (messages.some((message) => message.id === messageId)) {
        return true;
      }
      try {
        const page = await fetchHistory(target, {
          around: messageId,
          limit: MESSAGE_PAGE_SIZE,
        });
        if (channelId !== target || jumpSeq !== seq) {
          return false;
        }
        applyPage(page.messages, page.hasMore, page.hasNewer);
        return true;
      } catch {
        return false;
      }
    },

    /** Leave a history window behind and reload the newest page. */
    async resetToTail(): Promise<boolean> {
      jumpSeq += 1;
      const target = channelId;
      if (!target) {
        return false;
      }
      try {
        const page = await fetchHistory(target, { limit: MESSAGE_PAGE_SIZE });
        if (channelId !== target) {
          return false;
        }
        applyPage(page.messages, page.hasMore, page.hasNewer);
        return true;
      } catch {
        return false;
      }
    },

    joinChannel(nextChannelId: string) {
      if (channelId === nextChannelId) {
        return;
      }
      if (channelId) {
        transport.sendChat(frames.leave());
      }
      channelId = nextChannelId;
      resetChannelState();
      transport.sendChat(frames.join(nextChannelId));
      emit();
    },

    /**
     * Right after `joinChannel`, what this tab last saw there
     * (`lib/recent-places.ts`), on screen until the first page read replaces it.
     */
    showRemembered(rows: readonly Message[], moreAvailable: boolean) {
      applyPage([...rows], moreAvailable, false);
      remembered = new Set(rows.map((message) => message.id));
    },

    /** That read failed or was refused: nothing remembered stays on screen. */
    forgetRemembered() {
      if (remembered) {
        dropRemembered();
        hasMore = false;
        emit();
      }
    },

    /** Whether rows from memory are still waiting for the server's answer. */
    showsRemembered() {
      return remembered !== null;
    },

    /** Re-subscribe after a reconnect without clearing what is on screen. */
    resubscribe() {
      if (channelId) {
        transport.sendChat(frames.join(channelId));
      }
      // A new socket: anything sent on the old one is due again.
      socketGeneration += 1;
      flushOutbox();
    },

    /** Replay the outbox on a ready socket; see `flushOutbox` above. */
    flushOutbox() {
      flushOutbox();
    },

    /** What is still waiting to go out, for tests and the connection check. */
    getOutbox(): readonly OutboxEntry[] {
      return outbox;
    },

    /** Test seams: the bookkeeping must stay bounded by the outbox. */
    getOwnedNonceCount(): number {
      return ownedNonces.size;
    },
    getTrackedSendCount(): number {
      return sentOnGeneration.size;
    },

    leaveChannel() {
      if (channelId) {
        transport.sendChat(frames.leave());
      }
      channelId = null;
      resetChannelState();
      emit();
    },

    sendMessage(
      body: string,
      replyTo?: ReplyTargetMessage | null,
      attachments: OutgoingAttachment[] = [],
    ) {
      if (!channelId || !currentUserId) {
        return;
      }
      if (!bypassSlowMode && heldUntilFor(channelId) > 0) {
        return;
      }
      const clamped = clampChatNewlines(body);
      if (!clamped && attachments.length === 0) {
        return;
      }
      // The send is where the reader is going now, not a page still out.
      jumpSeq += 1;
      const nonce = createNonce();
      /**
       * The local files, so an image is on screen the instant Enter is pressed
       * rather than after a round trip plus a fetch from storage. `url` is a
       * `blob:` URL here and a presigned one on the message that replaces this;
       * nothing downstream has to know which, and `revokeLocalPreviews` is what
       * keeps the difference from leaking.
       */
      const optimisticAttachments: Attachment[] = attachments.map((item) => ({
        id: item.attachmentId,
        filename: item.filename,
        contentType: item.contentType,
        byteSize: item.byteSize,
        width: item.width,
        height: item.height,
        url: item.previewUrl,
        // The sender has heard their own note; the dot is for everyone else.
        ...(item.voice ? { voice: { ...item.voice, listenedByMe: true } } : {}),
      }));
      const optimistic = buildOptimistic({
        nonce,
        channelId,
        body: clamped,
        createdAt: new Date().toISOString(),
        // Built with the same helper the server uses, so the bubble does not
        // visibly rewrite itself when the broadcast comes back.
        replyTo: replyTo
          ? {
              id: replyTo.id,
              authorId: replyTo.authorId,
              authorName: replyTo.authorName,
              excerpt: buildReplyExcerpt(replyTo.body),
              deleted: false,
            }
          : null,
        attachments: optimisticAttachments,
        queued: false,
      });
      if (attachments.some((item) => item.pending)) {
        optimistic.uploading = true;
      }
      messages = [...messages, optimistic];
      if (!bypassSlowMode && slowModeSeconds > 0) {
        startSlowModeHold(nonce, slowModeSeconds * 1000);
      }
      emit();
      const waiting = attachments.filter((item) => item.pending);
      const targetChannelId = channelId;
      if (waiting.length === 0 && !sendTails.has(targetChannelId)) {
        transmit(
          nonce,
          clamped,
          targetChannelId,
          replyTo?.id,
          optimisticAttachments.map((attachment) => attachment.id),
        );
        return;
      }
      // The bubble is already up with the local files; the server only hears
      // about it once each file has a real id, and after any send before it in
      // this channel. Held here, in memory: a reload in the middle loses it,
      // like the upload itself. A plain text send queued behind one is also
      // written to the outbox now, so a reload still sends it.
      queuedBehind.add(nonce);
      const aborts = waiting.flatMap((item) => (item.abort ? [item.abort] : []));
      if (aborts.length > 0) {
        uploadAborts.set(nonce, aborts);
      }
      if (ownsOutbox && optimisticAttachments.length === 0) {
        rememberInOutbox({
          nonce,
          channelId: targetChannelId,
          body: clamped,
          replyToId: replyTo?.id ?? null,
          createdAt: optimistic.createdAt,
        });
      }
      let settled: PromiseSettledResult<UploadDone>[] = [];
      // One clock for every file of the send, sized by their total: files
      // that upload one after another share the link.
      const deadlineMs = uploadDeadlineMs(
        waiting.reduce((total, item) => total + item.byteSize, 0),
      );
      const uploads = Promise.allSettled(
        waiting.map((item) => withUploadDeadline(item.pending!, deadlineMs)),
      ).then((results) => {
        settled = results;
      });
      inSendOrder(targetChannelId, uploads, () => {
        queuedBehind.delete(nonce);
        const abortUploads = uploadAborts.get(nonce);
        uploadAborts.delete(nonce);
        const real = new Map<string, UploadDone>();
        settled.forEach((result, index) => {
          if (result.status === "fulfilled") {
            real.set(waiting[index]!.attachmentId, result.value);
          }
        });
        const resolved = optimisticAttachments.map((attachment) => {
          const uploaded = real.get(attachment.id);
          return uploaded
            ? {
                ...attachment,
                id: uploaded.attachmentId,
                width: uploaded.width ?? attachment.width,
                height: uploaded.height ?? attachment.height,
              }
            : attachment;
        });
        if (settled.some((result) => result.status === "rejected")) {
          // A deadline leaves the request running: stop it.
          abortUploads?.forEach((abort) => abort());
          // The files that did land keep their real ids on the bubble (an
          // unclaimed upload is swept by the server after an hour), and the
          // local slow-mode hold goes: nothing reached the server.
          updateUploadSend(nonce, (message) => ({
            ...message,
            pending: false,
            uploading: false,
            failed: true,
            uploadFailed: true,
            attachments: resolved,
          }));
          if (slowModeHolds.get(targetChannelId)?.nonce === nonce) {
            clearSlowModeHold(targetChannelId);
          }
          emit();
          return false;
        }
        const sent = updateUploadSend(nonce, (message) => ({
          ...message,
          uploading: false,
          attachments: resolved,
        }));
        // A row held for a channel the reader left stays held until the
        // server answers: its broadcast drops it, a refusal fails it there.
        emit();
        // A bubble the reader discarded while it waited is not sent. Queued
        // sends are held over a channel switch, so missing means discarded.
        if (!sent) {
          forgetInOutbox(nonce);
          return false;
        }
        // The server's slow-mode clock starts now, not when Enter was
        // pressed, so the local hold starts over with it.
        if (channelId === targetChannelId && !bypassSlowMode && slowModeSeconds > 0) {
          startSlowModeHold(nonce, slowModeSeconds * 1000);
        }
        awaitingAnswer.add(nonce);
        transmit(
          nonce,
          clamped,
          targetChannelId,
          replyTo?.id,
          resolved.map((attachment) => attachment.id),
        );
      });
    },

    retryMessage(nonce: string) {
      const failed = messages.find((message) => message.nonce === nonce);
      if (!failed || !channelId) {
        return;
      }
      if (!messageRetryReady(failed)) {
        return;
      }
      if (!bypassSlowMode && heldUntilFor(channelId) > 0) {
        return;
      }
      clearRetryUnlock(nonce);
      messages = messages.map((message) =>
        message.nonce === nonce
          ? {
              ...message,
              pending: true,
              failed: false,
              rejectReason: undefined,
              retryAvailableAt: undefined,
            }
          : message,
      );
      if (!bypassSlowMode && slowModeSeconds > 0) {
        startSlowModeHold(nonce, slowModeSeconds * 1000);
      }
      emit();
      // The rows are still unclaimed — a claim only happens on a message that
      // was actually stored — so the same ids are still the right ones to send.
      const retryChannelId = channelId;
      transmitInOrder(retryChannelId, () =>
        transmit(
          nonce,
          failed.body,
          retryChannelId,
          failed.replyTo?.id,
          (failed.attachments ?? []).map((attachment) => attachment.id),
        ),
      );
    },

    discardMessage(nonce: string) {
      clearSendTimer(nonce);
      clearRetryUnlock(nonce);
      forgetInOutbox(nonce);
      // A send still waiting on its uploads: stop them. Its queue entry
      // finds no bubble and sends nothing.
      uploadAborts.get(nonce)?.forEach((abort) => abort());
      uploadAborts.delete(nonce);
      dropHeldSend(nonce);
      for (const message of messages) {
        if (message.nonce === nonce) {
          revokeLocalPreviews(message);
        }
      }
      messages = messages.filter((message) => message.nonce !== nonce);
      emit();
    },

    async editMessage(messageId: string, body: string) {
      const clamped = clampChatNewlines(body);
      const previous = messages;
      messages = messages.map((message) =>
        message.id === messageId
          ? { ...message, body: clamped, editedAt: new Date().toISOString() }
          : message,
      );
      emit();
      try {
        await editMessageRequest(messageId, clamped);
      } catch (error) {
        messages = previous;
        emit();
        throw error;
      }
    },

    async deleteMessage(messageId: string) {
      const previous = messages;
      messages = messages.filter((message) => message.id !== messageId);
      emit();
      try {
        await deleteMessageRequest(messageId);
      } catch (error) {
        messages = previous;
        emit();
        throw error;
      }
    },

    /**
     * Moderator bulk delete of a hand-picked set in the open channel.
     *
     * Nothing optimistic here, unlike `deleteMessage`. A hundred rows removed
     * and then put back because the request 403'd or 429'd is a far worse
     * moment than a beat of latency, and the server's answer is the only thing
     * that knows which ids actually went, since some may already have been
     * deleted by somebody else. Returns that count so the caller can say so.
     */
    async bulkDeleteMessages(messageIds: readonly string[]) {
      if (!channelId || messageIds.length === 0) {
        return 0;
      }
      const result = await bulkDeleteMessagesRequest(channelId, {
        messageIds: [...messageIds],
      });
      // The `message-bulk-delete` frame does this too, for this socket along
      // with every other one in the channel. Doing it here as well is what
      // covers the case where it does not arrive: a dropped socket mid-purge
      // would otherwise leave the moderator looking at rows they just deleted.
      forgetMessages(result.messageIds);
      emit();
      return result.deleted;
    },

    // Optimistic pinnedAt only — pinnedBy is left for the response/broadcast to
    // fill in, since the local session does not have its own display name to
    // hand without a round trip, and the server is about to send the real row
    // either way.
    async pinMessage(messageId: string) {
      const previous = messages;
      const optimisticPinnedAt = new Date().toISOString();
      messages = messages.map((message) =>
        message.id === messageId && !message.pinnedAt
          ? { ...message, pinnedAt: optimisticPinnedAt }
          : message,
      );
      emit();
      try {
        const { message } = await pinMessageRequest(messageId);
        messages = messages.map((entry) =>
          entry.id === messageId ? { ...entry, ...toChatMessage(message) } : entry,
        );
        emit();
      } catch (error) {
        messages = previous;
        emit();
        throw error;
      }
    },

    async unpinMessage(messageId: string) {
      const previous = messages;
      messages = messages.map((message) =>
        message.id === messageId
          ? { ...message, pinnedAt: null, pinnedBy: null }
          : message,
      );
      emit();
      try {
        await unpinMessageRequest(messageId);
      } catch (error) {
        messages = previous;
        emit();
        throw error;
      }
    },

    // --- threads ---
    /**
     * A `thread-update` frame, or the response to starting a thread: attach
     * the fresh chip summary to the origin message if it is on screen. The
     * shell owns routing the frame here because the frame names the parent
     * channel, and this controller may be showing some other channel — in
     * which case there is nothing to update and nothing to remember.
     */
    applyThreadUpdate(messageId: string, thread: ThreadSummary) {
      let changed = false;
      messages = messages.map((message) => {
        if (message.id !== messageId) {
          return message;
        }
        changed = true;
        return { ...message, thread };
      });
      if (changed) {
        emit();
      }
    },

    /**
     * Somebody changed their name or picture; repaint every message of theirs
     * that is already on screen.
     *
     * The author's name and avatar are denormalised onto each message row when
     * it is read, which is what makes a transcript one query instead of one per
     * distinct author. The cost is exactly this: a profile change is invisible
     * to already-loaded history until something rewrites it. A webhook message
     * is skipped — its author *is* the row, and its name and picture are the
     * webhook's, not the account's, so overwriting them would rename a bot to
     * whoever last edited their profile.
     */
    applyProfileUpdate(update: {
      userId: string;
      displayName: string;
      avatarUrl: string | null;
    }) {
      let changed = false;
      messages = messages.map((message) => {
        if (message.authorId !== update.userId || message.isWebhook) {
          return message;
        }
        changed = true;
        return {
          ...message,
          authorName: update.displayName,
          authorAvatarUrl: update.avatarUrl,
        };
      });
      if (changed) {
        emit();
      }
    },

    notifyTyping() {
      const now = Date.now();
      if (!channelId || now - lastTypingSentAt < TYPING_THROTTLE_MS) {
        return;
      }
      lastTypingSentAt = now;
      transport.sendChat({ type: "typing", channelId });
    },

    sendChance(request: ChanceRequest) {
      if (!channelId || !currentUserId) {
        return;
      }
      const nonce = createNonce();
      const target = channelId;
      transmitInOrder(target, () => transmit(nonce, "", target, undefined, [], { chance: request }));
    },

    sendPoll(request: PollRequest) {
      if (!channelId || !currentUserId) {
        return;
      }
      const nonce = createNonce();
      const target = channelId;
      transmitInOrder(target, () => transmit(nonce, "", target, undefined, [], { poll: request }));
    },

    votePoll(messageId: string, optionId: string) {
      if (!channelId || messageId.startsWith("pending:")) {
        return;
      }
      if (pollVotesInFlight.has(messageId)) {
        return;
      }
      pollVotesInFlight.add(messageId);
      setTimeout(() => pollVotesInFlight.delete(messageId), 3_000);
      const target = messages.find((entry) => entry.id === messageId);
      if (target?.poll) {
        messages = messages.map((entry) =>
          entry.id === messageId && entry.poll
            ? {
                ...entry,
                poll: optimisticVote(
                  entry.poll,
                  optionId,
                  currentUserId && currentUser
                    ? {
                        userId: currentUserId,
                        displayName: currentUser.displayName,
                        avatarUrl: currentUser.avatarUrl,
                      }
                    : null,
                ),
              }
            : entry,
        );
        emit();
      }
      transport.sendChat({
        type: "poll-vote",
        channelId,
        messageId,
        optionId,
      });
    },

    closePoll(messageId: string) {
      if (!channelId || messageId.startsWith("pending:")) {
        return;
      }
      transport.sendChat({
        type: "poll-close",
        channelId,
        messageId,
      });
    },

    toggleReaction(messageId: string, emoji: string) {
      if (!channelId || messageId.startsWith("pending:")) {
        return;
      }
      transport.sendChat({
        type: "reaction-toggle",
        channelId,
        messageId,
        emoji,
      });
    },

    handleServerMessage(message: ChatServerMessage) {
      switch (message.type) {
        case "message-broadcast": {
          // Answered, whichever channel is on screen: the outbox is per
          // account, not per view, and a bubble in another channel must
          // not be replayed on the next connect.
          if (message.nonce) {
            forgetInOutbox(message.nonce);
            // Stored. A row held for this send would come back beside the
            // stored one, so it goes, whichever channel is open.
            dropHeldSend(message.nonce);
          }
          if (message.message.channelId !== channelId) {
            return;
          }

          // A message is the end of "is typing": the sender's line goes the
          // moment it lands, not up to TYPING_TTL_MS later.
          if (message.message.authorId && typing.delete(message.message.authorId)) {
            emit();
          }

          const incoming = toChatMessage(message.message);
          // A bot's "working" row ends with its message, not with a timer.
          if (typing.get(incoming.authorId)?.activity) {
            typing.delete(incoming.authorId);
          }
          if (botNotice?.botUserId === incoming.authorId) {
            botNotice = null;
          }

          // Our own message coming back: swap the optimistic bubble in place so
          // it does not appear twice and does not jump position.
          if (message.nonce) {
            clearSendTimer(message.nonce);
            clearRetryUnlock(message.nonce);
            const index = messages.findIndex(
              (entry) => entry.nonce === message.nonce,
            );
            if (index >= 0) {
              revokeLocalPreviews(messages[index]!);
              // Carry the nonce onto the confirmed row: `message-list.tsx`
              // keys `MessageRow` by it when present, precisely so this swap
              // (the optimistic `pending:<nonce>` id becoming the server's
              // real one) updates the existing DOM node instead of unmounting
              // it and mounting a new one. Losing this here would only cost a
              // later, unrelated update its stable key back to the id — the
              // swap itself is the one every send goes through.
              incoming.nonce = message.nonce;
              // A page fetched while the send was in flight (the jump back to
              // the present that sending from history triggers) can already
              // hold the stored row. Swapping the bubble in as well would show
              // it twice, so the bubble just goes.
              const alreadyStored = messages.some(
                (entry, at) => at !== index && entry.id === incoming.id,
              );
              messages = alreadyStored
                ? [...messages.slice(0, index), ...messages.slice(index + 1)]
                : [
                    ...messages.slice(0, index),
                    incoming,
                    ...messages.slice(index + 1),
                  ];
              emit();
              return;
            }
          }

          if (messages.some((entry) => entry.id === incoming.id)) {
            return;
          }
          // The server sends no `channel-activity` for the channel a socket has
          // open, so this broadcast is the only signal a window that is away
          // (minimised, hidden, blurred) ever gets. Decided before the
          // `hasNewer` return: a reader scrolled back in history is no less
          // away. The thread panel's controller never banners; it is not the
          // channel the person chose.
          const fromSomebodyElse = incoming.authorId !== currentUserId;
          const pingsYou =
            fromSomebodyElse &&
            messagePingsYou(incoming, currentUsername, currentUserId);
          const bannered =
            fromSomebodyElse &&
            frames === PRIMARY_CHANNEL_FRAMES &&
            notifyOpenChannelWhileAway(channelId, pingsYou, {
              authorId: incoming.authorId,
              ...windowState(),
            });
          // The window stops short of the present, so appending here would fake
          // a continuity that paging forward then has to unpick. Returning to
          // the tail fetches this message along with everything it skipped.
          if (hasNewer) {
            return;
          }
          messages = [...messages, incoming];
          newestLoadedId = incoming.id;
          emit();
          if (fromSomebodyElse && !bannered) {
            notifyOpenChannelMessage(channelId, pingsYou);
          }
          return;
        }

        case "message-update": {
          if (message.message.channelId !== channelId) {
            return;
          }
          const updated = toChatMessage(message.message);
          // A plan finishes on its own card, with no new message to end the
          // bot's "working" row: the card's last update ends it.
          if (updated.botCard?.kind === "plan" && typing.get(updated.authorId)?.activity) {
            typing.delete(updated.authorId);
          }
          messages = messages.map((entry) =>
            entry.id === updated.id ? { ...entry, ...updated } : entry,
          );
          emit();
          return;
        }

        case "message-delete":
        case "message-deleted": {
          if (message.channelId !== channelId) {
            return;
          }
          forgetMessages([message.messageId]);
          emit();
          return;
        }

        // A moderator's bulk delete. Deliberately the same handling as a single
        // delete, one pass instead of one pass per id: the frame carries only
        // ids, and up to a hundred of them.
        case "message-bulk-delete": {
          if (message.channelId !== channelId) {
            return;
          }
          forgetMessages(message.messageIds);
          emit();
          return;
        }

        case "reaction-broadcast": {
          if (message.channelId !== channelId) {
            return;
          }
          messages = messages.map((entry) =>
            entry.id === message.messageId
              ? {
                  ...entry,
                  reactions: applyReactionBroadcast(
                    entry.reactions ?? [],
                    message,
                    currentUserId,
                  ),
                }
              : entry,
          );
          emit();
          return;
        }

        case "bot-notice": {
          if (message.channelId !== channelId) {
            return;
          }
          botNotice = message;
          emit();
          return;
        }

        case "typing-broadcast": {
          if (
            message.channelId !== channelId ||
            message.userId === currentUserId
          ) {
            return;
          }
          typing.set(message.userId, {
            displayName: message.displayName,
            expiresAt: Date.now() + (message.activity ? BOT_ACTIVITY_TTL_MS : TYPING_TTL_MS),
            ...(message.activity ? { activity: message.activity } : {}),
          });
          startTypingSweep();
          emit();
          return;
        }

        case "presence-update": {
          if (message.channelId === channelId) {
            // Authoritative by definition: whatever the sequence said and
            // whatever this controller believed, the channel is this. That is
            // what makes the server's periodic snapshot a repair for any delta
            // that went wrong, including one this client had no way to notice
            // was missing.
            presenceSeq = message.seq ?? 0;
            presence = message.users;
            emit();
          }
          return;
        }

        case "presence-delta": {
          if (message.channelId !== channelId) {
            return;
          }
          // The convergence rule, in full, and deliberately the same one the
          // voice roster applies. Two independent checks: the sequence must be
          // the next one, and the viewer count after applying must be the
          // count the server says it is. Failing either, this controller stops
          // patching and waits for the next whole list — a wrong subtitle for
          // a few seconds, never a viewer list that is quietly wrong forever.
          if (message.seq !== presenceSeq + 1) {
            return;
          }
          const byId = new Map(presence.map((user) => [user.id, user]));
          // In order, and every entry an absolute statement about one person,
          // so replaying one a snapshot already folded in changes nothing.
          for (const user of message.joined ?? []) {
            byId.set(user.id, user);
          }
          for (const userId of message.left ?? []) {
            byId.delete(userId);
          }
          if (byId.size !== message.size) {
            return;
          }
          presenceSeq = message.seq;
          presence = [...byId.values()];
          emit();
          return;
        }

        case "message-rejected": {
          if (message.nonce) {
            forgetInOutbox(message.nonce);
          }
          if (!message.nonce) {
            return;
          }
          // Another channel only fails a send held for it.
          markRejected(
            message.nonce,
            message.reason,
            message.retryAfterMs,
            message.automodMessage,
            message.channelId,
          );
          return;
        }

        case "poll-update": {
          if (message.channelId !== channelId) {
            return;
          }
          pollVotesInFlight.delete(message.messageId);
          messages = messages.map((entry) => {
            if (entry.id !== message.messageId || !entry.poll) {
              return entry;
            }
            return {
              ...entry,
              poll: mergePollUpdate(
                entry.poll,
                message.poll,
                message.voterId === currentUserId ? message.optionId : undefined,
                message.added,
              ),
            };
          });
          emit();
          return;
        }

        // Unread badges are owned by the app shell, not the channel view.
        case "channel-activity":
          return;
      }
    },

    dispose() {
      resetChannelState();
      clearHeldSends();
      sendTails.clear();
      queuedBehind.clear();
      // Nothing will send what these uploads were for: stop them.
      for (const aborts of uploadAborts.values()) {
        aborts.forEach((abort) => abort());
      }
      uploadAborts.clear();
      disposed = true;
      if (typingSweep) {
        clearInterval(typingSweep);
        typingSweep = null;
      }
      clearAllSlowModeHolds();
      listener = null;
    },
  };
}

export type ChatController = ReturnType<typeof createChatController>;

function optimisticVote(
  poll: Poll,
  optionId: string,
  viewer: { userId: string; displayName: string; avatarUrl: string | null } | null,
): Poll {
  const already = poll.options.find((option) => option.id === optionId)?.voted;
  const options = poll.options.map((option) => {
    const voters = option.voters ?? [];
    const withoutMe = viewer
      ? voters.filter((row) => row.userId !== viewer.userId)
      : voters;
    if (option.id === optionId) {
      return {
        ...option,
        voted: !already,
        votes: option.votes + (already ? -1 : 1),
        voters: already || !viewer ? withoutMe : [...withoutMe, viewer],
      };
    }
    if (!poll.allowMultiselect && option.voted) {
      return {
        ...option,
        voted: false,
        votes: Math.max(0, option.votes - 1),
        voters: withoutMe,
      };
    }
    return option;
  });
  return {
    ...poll,
    options,
    totalVotes: options.reduce((sum, option) => sum + option.votes, 0),
  };
}

function mergePollUpdate(
  current: Poll,
  incoming: Poll,
  votedOptionId?: string,
  added?: boolean,
): Poll {
  const options = incoming.options.map((option) => {
    const prior = current.options.find((row) => row.id === option.id);
    let voted = prior?.voted ?? option.voted;
    if (votedOptionId) {
      if (option.id === votedOptionId) {
        voted = added ?? !voted;
      } else if (!incoming.allowMultiselect) {
        voted = false;
      }
    }
    return { ...option, voted };
  });
  return {
    ...incoming,
    options,
    canClose: current.canClose && !incoming.closedAt && !isClosed(incoming),
  };
}

function isClosed(poll: Poll): boolean {
  return Boolean(poll.closedAt) || Date.parse(poll.closesAt) <= Date.now();
}
