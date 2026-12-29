import {
  AUTOMOD_CLERK_ID,
  buildReplyExcerpt,
  botActionCardSchema,
  chanceResultSchema,
  type BotActionCard,
  clampChatNewlines,
  extractMentions,
  formatChanceBody,
  formatUserTag,
  MAX_PINS_PER_CHANNEL,
  MESSAGE_SYSTEM_KINDS,
  forwardBodyComment,
  messageForwardSchema,
  resolveChanceRequest,
  type Attachment,
  type ChanceRequest,
  type ChanceResult,
  type Embed,
  type MessageForward,
  type MessagePinnedBy,
  type MessageAppSession,
  type MessageSystemKind,
  type MessageReaction,
  type MessageReplyRef,
  type Poll,
  type PollRequest,
  type ThreadSummary,
  type WebhookEmbed,
} from "@pqp/shared";
import { randomInt } from "node:crypto";
import type { PoolClient } from "pg";
import {
  DatabaseUnavailableError,
  getPool,
  isDatabaseUnreachableError,
  isPoisoningQueryError,
  type DbMessage,
  type DbUser,
} from "../db.js";
import { coalesce, invalidate as invalidateReadCache } from "../lib/read-cache.js";
import { deleteObject } from "../lib/s3.js";
import {
  claimAttachments,
  listAttachmentsForMessages,
  toPublicAttachment,
  verifyPendingAttachmentsWithNotes,
} from "./attachments.js";
import { listBlockedAmong, notBlockedSql } from "./blocks.js";
import { listEmbedsForMessages } from "./embeds.js";
import { listReactionsForMessages } from "./reactions.js";
// --- threads ---
import { listThreadsForMessages } from "./threads.js";
import { applyChannelDeck } from "./decks.js";
import { insertPoll, listPollsForMessages } from "./polls.js";
import { listAppSessionsForMessages } from "../apps/message-sessions.js";
import {
  ATTACHMENT_OBJECT_KEYS,
  ATTACHMENT_VOICE_JOIN,
  noteShapeRefusal,
  recordVoiceNoteRefusal,
  voiceNotesEnabledForChannel,
} from "./voice-notes.js";
import {
  enqueuePlannedSpeechJobs,
  planVoiceNoteJobs,
} from "./voice-transcription.js";

/** Inclusive on both ends. Node's `randomInt` is exclusive of `max`. */
export function nodeRandomInt(min: number, max: number): number {
  return randomInt(min, max + 1);
}

export interface MessageInteractive {
  chance?: ChanceRequest;
  poll?: PollRequest;
  /**
   * A message the server writes for a product action (`nudge`). Stored in
   * `messages.system_kind`; the body is still written as given, because it is
   * what every client that predates the kind renders.
   */
  systemKind?: MessageSystemKind;
  /** A server bot's action card. Set by the bot runner only. */
  botCard?: BotActionCard;
  /**
   * The snapshot a forward carries (`POST /api/forwards`), stored in
   * `messages.forward`. Only the forward route builds one.
   */
  forward?: MessageForward;
}

/**
 * The pool, or one connection checked out of it. Mention rows carry an FK to
 * the message they belong to, so they have to be written on the same connection
 * as an insert that has not committed yet — from any other, the message does
 * not exist.
 */
type Queryable = Pick<PoolClient, "query">;

/** What every read path hands back: a row plus its batched relations. */
export type HydratedMessage = Omit<DbMessage, "chance"> & {
  reactions: MessageReaction[];
  attachments: Attachment[];
  embeds: Embed[];
  /**
   * Whether the viewer of *this* read has blocked the author.
   *
   * Per-viewer, so it is only ever set on a history read, which has one. A live
   * broadcast is encoded once and sent to a whole channel, so there is no
   * single right answer for it and it goes out false — the client collapses
   * live messages from its own block list, which it holds anyway.
   */
  blocked?: boolean;
  // --- threads ---
  /** The thread anchored to this message, batched in by `hydrate` the same
   * way reactions are. Absent (not null) on paths that never carry a chip —
   * a freshly created message cannot have a thread yet. */
  thread?: ThreadSummary | null;
  chance?: ChanceResult | null;
  poll?: Poll | null;
  /** The session behind an `app_session` card, null once retained away. */
  appSession?: MessageAppSession | null;
};

/** Parent columns every read path needs to build a quote header. */
const REPLY_COLUMNS = `m.reply_to_id,
            parent.author_id as reply_author_id,
            COALESCE(NULLIF(reply_sm.nickname, ''), pu.display_name) as reply_author_name,
            parent.body as reply_body,
            parent.forward as reply_forward`;

const REPLY_JOINS = `LEFT JOIN messages parent ON parent.id = m.reply_to_id
     LEFT JOIN users pu ON pu.id = parent.author_id
     LEFT JOIN server_members reply_sm
       ON reply_sm.user_id = parent.author_id
      AND reply_sm.server_id = msg_ch.server_id`;

/** Every history read needs to know who pinned a message, not just when. */
const PIN_COLUMNS = `m.pinned_at, m.pinned_by, pinner.display_name as pinned_by_name`;
const PIN_JOIN = `LEFT JOIN users pinner ON pinner.id = m.pinned_by`;

/** Every history read selects the same shape; only the cursor clause differs. */
const MESSAGE_SELECT = `SELECT m.id, m.channel_id, m.author_id, m.body, m.created_at, m.edited_at,
            COALESCE(NULLIF(author_sm.nickname, ''), u.display_name) as author_name,
            u.username as author_username,
            u.discriminator as author_discriminator,
            u.avatar_url as author_avatar_url,
            u.is_webhook as author_is_webhook,
            (u.clerk_id = '${AUTOMOD_CLERK_ID}') as author_is_automod,
            m.webhook_embeds, m.webhook_username, m.webhook_avatar_url,
            m.mention_everyone, m.mention_here,
            m.chance, m.bot_card, m.system_kind, m.story_id, m.forward,
            ${REPLY_COLUMNS},
            ${PIN_COLUMNS}
     FROM messages m
     JOIN users u ON u.id = m.author_id
     JOIN channels msg_ch ON msg_ch.id = m.channel_id
     LEFT JOIN server_members author_sm
       ON author_sm.user_id = m.author_id AND author_sm.server_id = msg_ch.server_id
     ${REPLY_JOINS}
     ${PIN_JOIN}`;

export interface MessagePage {
  messages: HydratedMessage[];
  /** True when older messages exist beyond this page. */
  hasMore: boolean;
  /** True when newer messages exist beyond this page — the page is mid-history. */
  hasNewer: boolean;
}

export interface ListMessagesOptions {
  limit?: number;
  /** Page strictly older than this message. */
  before?: string;
  /** Page strictly newer than this message. */
  after?: string;
  /** Centre the page on this message, half of it either side. */
  around?: string;
  viewerId?: string;
}

export class UnknownCursorError extends Error {
  constructor() {
    super("Unknown cursor");
    this.name = "UnknownCursorError";
  }
}

type Direction = "older" | "newer";

interface Cursor {
  id: string;
  direction: Direction;
  /** Whether the cursor row itself belongs to the page. */
  inclusive: boolean;
}

/**
 * A cursor row that no longer exists (the message was deleted) makes the row
 * comparison NULL, which silently returns an empty page. Detect it so the caller
 * can answer 400 instead of pretending history ran out.
 */
async function requireAnchor(
  channelId: string,
  messageId: string,
): Promise<void> {
  const anchor = await getPool().query(
    `SELECT 1 FROM messages WHERE id = $1 AND channel_id = $2`,
    [messageId, channelId],
  );
  if (anchor.rows.length === 0) {
    throw new UnknownCursorError();
  }
}

/**
 * One keyset page, in walk order — descending for `older`, ascending for
 * `newer`. Row comparison rather than created_at alone: two messages can share a
 * timestamp, and a plain `<` would skip or repeat them across pages.
 */
async function keysetPage(
  channelId: string,
  limit: number,
  cursor?: Cursor,
): Promise<{ rows: DbMessage[]; overflow: boolean }> {
  const params: unknown[] = [channelId, limit + 1];
  let cursorClause = "";
  let order = "DESC";

  if (cursor) {
    const operator =
      cursor.direction === "older"
        ? cursor.inclusive
          ? "<="
          : "<"
        : cursor.inclusive
          ? ">="
          : ">";
    cursorClause = `AND (m.created_at, m.id) ${operator}
      (SELECT created_at, id FROM messages WHERE id = $3)`;
    order = cursor.direction === "older" ? "DESC" : "ASC";
    params.push(cursor.id);
  }

  const result = await getPool().query<DbMessage>(
    `${MESSAGE_SELECT}
     WHERE m.channel_id = $1 ${cursorClause}
     ORDER BY m.created_at ${order}, m.id ${order}
     LIMIT $2`,
    params,
  );

  return {
    rows: result.rows.slice(0, limit),
    overflow: result.rows.length > limit,
  };
}

/**
 * Rows are handed over oldest-first, the order the client renders them in.
 *
 * Both relations are fetched for the whole page at once, in parallel. Either one
 * asked per row would turn a fifty-message page into a hundred round trips, and
 * attachments are the more tempting of the two to get wrong because presigning
 * a URL is local work that looks free.
 */
async function hydrate(
  rows: DbMessage[],
  hasMore: boolean,
  hasNewer: boolean,
  viewerId?: string,
): Promise<MessagePage> {
  const messageIds = rows.map((row) => row.id);
  const [
    reactionsByMessage,
    attachmentsByMessage,
    embedsByMessage,
    blockedAuthors,
    // --- threads --- one grouped query per page, same shape as reactions.
    threadsByMessage,
    pollsByMessage,
    appSessionsByMessage,
  ] =
    await Promise.all([
      listReactionsForMessages(messageIds, viewerId),
      listAttachmentsForMessages(messageIds, viewerId),
      // Cache-only — a history read must never trigger a network fetch on
      // someone else's behalf, so a link nobody has posted before yet simply
      // shows no embed until whoever's create/edit request resolves one.
      listEmbedsForMessages(rows),
      // One query for the page, not one per row, and only over the authors
      // actually on it — the viewer's whole block list is unbounded and most of
      // it is irrelevant to any given fifty messages.
      viewerId
        ? listBlockedAmong(viewerId, [
            ...new Set(rows.map((row) => row.author_id)),
          ])
        : Promise.resolve(new Set<string>()),
      listThreadsForMessages(messageIds),
      listPollsForMessages(messageIds, viewerId),
      // One statement, and none for a page with no app card on it. It never
      // rejects: a failed lookup is logged (`apps.cardSessionsUnread`) and
      // returns no sessions, so the cards read as their plain-text body and
      // this Promise.all cannot fail the page over a card.
      listAppSessionsForMessages(rows),
    ]);
  return {
    hasMore,
    hasNewer,
    messages: rows.map((row) => ({
      ...row,
      reactions: reactionsByMessage.get(row.id) ?? [],
      attachments: attachmentsByMessage.get(row.id) ?? [],
      embeds: embedsByMessage.get(row.id) ?? [],
      blocked: blockedAuthors.has(row.author_id),
      thread: threadsByMessage.get(row.id) ?? null,
      chance: parseStoredChance(row.chance),
      poll: pollsByMessage.get(row.id) ?? null,
      appSession: appSessionsByMessage.get(row.id) ?? null,
    })),
  };
}

/**
 * The read a client makes every time a channel is opened or reloaded, and
 * the one a reload storm repeats identically hundreds of times: no cursor,
 * viewer-independent (`viewerId` only affects `hydrate`'s per-viewer shaping,
 * called below on the shared result). `MESSAGES_LATEST_TTL_MS` matches
 * `read-cache.ts`'s default; named here rather than passed as a literal so
 * `invalidateLatestMessages` below documents where it comes from.
 */
const MESSAGES_LATEST_TTL_MS = 2_000;

function latestMessagesCacheKey(channelId: string, limit: number): string {
  return `messages:latest:${channelId}:${limit}`;
}

/**
 * Drop the cached latest-page rows for a channel, at every page size a
 * client might have asked for. Called on every write that changes what the
 * latest page contains: a new message, an edit (the cached rows carry the
 * body), a delete, or a bulk delete/purge. The prefix has no trailing limit,
 * so `invalidate` drops all of them in one call.
 */
export function invalidateLatestMessages(channelId: string): void {
  invalidateReadCache(`messages:latest:${channelId}:`);
}

export async function listMessages(
  channelId: string,
  options: ListMessagesOptions = {},
): Promise<MessagePage> {
  const { limit = 50, before, after, around, viewerId } = options;

  if (around) {
    await requireAnchor(channelId, around);
    // The anchor rides in the older half, so a jump always shows the message it
    // was asked for even when nothing newer exists.
    const olderLimit = Math.ceil(limit / 2);
    const [older, newer] = await Promise.all([
      keysetPage(channelId, olderLimit, {
        id: around,
        direction: "older",
        inclusive: true,
      }),
      keysetPage(channelId, limit - olderLimit, {
        id: around,
        direction: "newer",
        inclusive: false,
      }),
    ]);
    return hydrate(
      [...older.rows.reverse(), ...newer.rows],
      older.overflow,
      newer.overflow,
      viewerId,
    );
  }

  if (after) {
    await requireAnchor(channelId, after);
    const page = await keysetPage(channelId, limit, {
      id: after,
      direction: "newer",
      inclusive: false,
    });
    // The cursor and everything behind it are older than this page by
    // definition, so history is always still there to walk back into.
    return hydrate(page.rows, true, page.overflow, viewerId);
  }

  if (before) {
    await requireAnchor(channelId, before);
    const page = await keysetPage(channelId, limit, {
      id: before,
      direction: "older",
      inclusive: false,
    });
    return hydrate(page.rows.reverse(), page.overflow, true, viewerId);
  }

  // The only branch that is identical for every viewer with access — no
  // cursor means "the latest page", and nothing in `keysetPage`'s query
  // depends on who is asking. Cached before `hydrate`'s per-viewer shaping
  // (blocked authors, per-viewer reaction/poll state), which still runs on
  // every call, cached or not. `page.rows` is shared across callers when
  // this is a cache hit, so it is copied before `.reverse()` mutates it.
  const page = await coalesce(
    latestMessagesCacheKey(channelId, limit),
    MESSAGES_LATEST_TTL_MS,
    () => keysetPage(channelId, limit),
  );
  return hydrate([...page.rows].reverse(), page.overflow, false, viewerId);
}

/**
 * `server_id` is null when the message is in a conversation, and callers must
 * branch on it rather than pass it on: a conversation has no moderators, so a
 * check that would have asked "can this user manage the server" has no server
 * to ask about and must not fall through to an answer.
 */
export async function getMessage(
  messageId: string,
): Promise<
  (DbMessage & { server_id: string | null; attachments: Attachment[] }) | null
> {
  const result = await getPool().query<DbMessage & { server_id: string | null }>(
    `SELECT m.id, m.channel_id, m.author_id, m.body, m.created_at, m.edited_at,
            c.server_id, m.system_kind,
            u.display_name as author_name,
            u.username as author_username,
            u.discriminator as author_discriminator,
            u.avatar_url as author_avatar_url,
            ${PIN_COLUMNS}
     FROM messages m
     JOIN channels c ON c.id = m.channel_id
     JOIN users u ON u.id = m.author_id
     ${PIN_JOIN}
     WHERE m.id = $1`,
    [messageId],
  );
  const message = result.rows[0];
  if (!message) {
    return null;
  }
  // Carried because the edit route has to know whether this message says
  // anything other than its attachments before it decides an empty body is
  // legal.
  const attachments = await listAttachmentsForMessages([messageId]);
  return { ...message, attachments: attachments.get(messageId) ?? [] };
}

/**
 * One message in the same shape history returns, for a broadcast of a row
 * that was written outside `createMessage` (an AutoMod alert, say).
 */
export async function getHydratedMessage(
  messageId: string,
): Promise<HydratedMessage | null> {
  const result = await getPool().query<DbMessage>(
    `${MESSAGE_SELECT} WHERE m.id = $1`,
    [messageId],
  );
  const message = result.rows[0];
  return message ? hydrateOne(message) : null;
}

/** Just enough of a parent message to validate a reply and quote it. */
export interface ReplyParent {
  id: string;
  channel_id: string;
  author_id: string;
  author_name: string;
  body: string;
}

export async function getReplyParent(
  messageId: string,
): Promise<ReplyParent | null> {
  const result = await getPool().query<ReplyParent>(
    `SELECT m.id, m.channel_id, m.author_id, m.body, u.display_name as author_name
     FROM messages m
     JOIN users u ON u.id = m.author_id
     WHERE m.id = $1`,
    [messageId],
  );
  return result.rows[0] ?? null;
}

/**
 * Resolve `@username` tokens to people who can be mentioned here and record
 * them, so unread badges can distinguish a mention from ordinary traffic.
 *
 * Who that is depends on the kind of channel, and the old query could not ask:
 * it reached the mentionable set through `JOIN channels c ON c.server_id =
 * sm.server_id`, which for a conversation joins on a NULL server and matches
 * nobody — every mention in a DM would silently record no rows at all. The
 * `CASE` below is the same split as `channelVisibleSql`: a server channel
 * mentions the server's members, a conversation mentions its participants.
 *
 * Somebody who has blocked the author is never mentioned, in either kind. A
 * mention is the loudest notification the product has, so leaving this out
 * would make an @ the way around a block.
 *
 * A reply counts as a mention of the person being answered — that is the whole
 * difference between a reply that notifies and a reply that decorates — and it
 * lands in the same table, so the unread and badge paths need no change.
 */
export interface MentionWrite {
  extraUserIds?: readonly string[];
  mentionEveryone?: boolean;
  mentionHere?: boolean;
  canMentionEveryone?: boolean;
  /**
   * Ask `recordMentions` to hand back the ids it wrote (`mention_ids_from_db`).
   * Off, the INSERTs carry no RETURNING and nothing is materialised, so a
   * message that mentions a big role costs exactly what it did before.
   */
  collectRecipients?: boolean;
  /**
   * The text mentions are read from, when it is not the stored body. A
   * forward's body can be the server's fallback line (a title and a URL the
   * forwarder never wrote), and a name inside a forwarded snapshot must not
   * ping anybody, so the route passes the forwarder's own comment here and
   * mentions are read from that alone.
   */
  mentionText?: string;
}

async function recordMentions(
  db: Queryable,
  messageId: string,
  channelId: string,
  authorId: string,
  body: string,
  reply?: { parentId: string; authorId: string },
  extra?: MentionWrite,
): Promise<string[]> {
  const parsed = extractMentions(body);
  const usernames = parsed.usernames;
  // Everyone a row was written for, from every source below. Each INSERT is
  // `ON CONFLICT DO NOTHING ... RETURNING`, so a person already recorded by an
  // earlier source is not returned twice and the union is the set of rows.
  const collect = extra?.collectRecipients === true;
  const returning = collect ? "RETURNING user_id" : "";
  const recorded = new Set<string>();
  if (usernames.length > 0) {
    const inserted = await db.query<{ user_id: string }>(
      `INSERT INTO message_mentions (message_id, user_id)
       SELECT $1::uuid, u.id
       FROM users u
       CROSS JOIN channels c
       WHERE c.id = $2
         AND u.username = ANY($3::text[])
         AND CASE WHEN c.kind = 'server' THEN
               EXISTS (
                 SELECT 1 FROM server_members sm
                 WHERE sm.server_id = c.server_id AND sm.user_id = u.id
               )
             ELSE
               EXISTS (
                 SELECT 1 FROM channel_members cm
                 WHERE cm.channel_id = c.id AND cm.user_id = u.id
               )
             END
         AND ${notBlockedSql("u.id", "$4")}
       ON CONFLICT DO NOTHING
       ${returning}`,
      [messageId, channelId, usernames, authorId],
    );
    for (const row of inserted.rows) {
      recorded.add(row.user_id);
    }
  }

  if (parsed.roleNames.length > 0) {
    const inserted = await db.query<{ user_id: string }>(
      `INSERT INTO message_mentions (message_id, user_id)
       SELECT DISTINCT $1::uuid, mr.user_id
       FROM channels c
       JOIN roles r ON r.server_id = c.server_id
       JOIN member_roles mr ON mr.role_id = r.id AND mr.server_id = c.server_id
       WHERE c.id = $2
         AND c.kind = 'server'
         AND LOWER(r.name) = ANY($3::text[])
         AND (r.mentionable OR $5::boolean)
         AND mr.user_id <> $4
         AND NOT EXISTS (
           SELECT 1 FROM users named
            WHERE named.username = LOWER(r.name)
              AND CASE WHEN c.kind = 'server' THEN
                    EXISTS (
                      SELECT 1 FROM server_members sm
                       WHERE sm.server_id = c.server_id AND sm.user_id = named.id
                    )
                  ELSE
                    EXISTS (
                      SELECT 1 FROM channel_members cm
                       WHERE cm.channel_id = c.id AND cm.user_id = named.id
                    )
                  END
         )
         AND ${notBlockedSql("mr.user_id", "$4")}
       ON CONFLICT DO NOTHING
       ${returning}`,
      [
        messageId,
        channelId,
        parsed.roleNames,
        authorId,
        extra?.mentionEveryone === true || extra?.canMentionEveryone === true,
      ],
    );
    for (const row of inserted.rows) {
      recorded.add(row.user_id);
    }
  }

  const extraIds = extra?.extraUserIds ?? [];
  if (extraIds.length > 0) {
    const inserted = await db.query<{ user_id: string }>(
      `INSERT INTO message_mentions (message_id, user_id)
       SELECT $1::uuid, x.user_id
       FROM UNNEST($2::uuid[]) AS x(user_id)
       WHERE x.user_id <> $3
         AND ${notBlockedSql("x.user_id", "$3")}
       ON CONFLICT DO NOTHING
       ${returning}`,
      [messageId, extraIds, authorId],
    );
    for (const row of inserted.rows) {
      recorded.add(row.user_id);
    }
  }

  if (!reply) {
    return [...recorded];
  }
  const answered = await db.query<{ user_id: string }>(
    `INSERT INTO message_mentions (message_id, user_id)
     SELECT $1::uuid, parent.author_id
     FROM messages parent
     WHERE parent.id = $2 AND parent.author_id <> $3
       AND ${notBlockedSql("parent.author_id", "$3")}
     ON CONFLICT DO NOTHING
     ${returning}`,
    [messageId, reply.parentId, reply.authorId],
  );
  for (const row of answered.rows) {
    recorded.add(row.user_id);
  }
  return [...recorded];
}

/**
 * Insert a message and pull its attachments onto it, atomically.
 *
 * Verification runs first, on the pool, before any transaction is open, because
 * confirming an upload costs one HTTP HEAD per attachment with a ten second
 * timeout. Inside the transaction those HEADs park a pooled connection
 * idle-in-transaction for the whole timeout whenever the bucket blackholes
 * packets instead of refusing fast, and a handful of concurrent image sends
 * then drain the pool — every unrelated query in the process, down to the
 * membership check on each inbound WS frame, queues behind a storage outage.
 * Nothing between BEGIN and COMMIT below may touch the network.
 *
 * The insert, the claim and the mentions still share one transaction, because
 * claiming is where an attachment's ownership is actually enforced: split
 * across two, a message could be broadcast carrying rows a concurrent send had
 * already taken, or survive a claim that failed. That the verifying SELECT ran
 * on another connection costs nothing — `claimAttachments` re-states ownership
 * in its own UPDATE, under the row lock.
 *
 * Returns null when the frame turns out to say nothing at all: `body` was empty
 * and every attachment failed verification. The shared schema already refuses
 * `{body: "", attachmentIds: []}`, but it cannot know which uploads exist, so
 * this is the same rule re-checked once the answer is in — and the insert is
 * rolled back rather than leaving a blank message in the channel.
 */
/**
 * `duplicate` is true when the nonce had already been stored and the row is
 * the earlier message: the caller must not fan it out, only answer the
 * sender who asked twice.
 */
export type CreateMessageResult = HydratedMessage & {
  duplicate: boolean;
  /**
   * Every account a `message_mentions` row was written for in this send:
   * names, roles, @here, and the person replied to, already filtered by
   * blocks and membership. Only on a freshly created message (a duplicate
   * carries none, and is never fanned out). What the live `channel-activity`
   * mention flag and the push recipient list read when `mention_ids_from_db`
   * is on, because a role mention is only resolved to people here.
   */
  mentionedUserIds?: string[];
};

/**
 * The database went away when this message was, or may already be, stored: its
 * COMMIT got no answer, or its nonce is taken and the row could not be read
 * back. Never a `DatabaseUnavailableError`, because that one is reported as
 * "nothing was sent, try again", and a phone tries again with a new nonce.
 */
export class MessageOutcomeUnknownError extends Error {
  constructor(cause: unknown) {
    super("message may already be stored", { cause });
    this.name = "MessageOutcomeUnknownError";
  }
}

/** How far `insertMessage` got, for the caller that has to explain a failure. */
interface InsertProgress {
  nonceAlreadyStored: boolean;
  commitIssued: boolean;
}

/**
 * When the database cannot be reached this throws one of two errors, and the
 * difference is a promise: `DatabaseUnavailableError` means nothing was
 * stored, `MessageOutcomeUnknownError` means it was or may have been.
 */
export async function createMessage(
  channelId: string,
  author: DbUser,
  body: string,
  replyToId?: string | null,
  attachmentIds?: string[],
  mentions?: MentionWrite,
  interactive?: MessageInteractive,
  nonce?: string | null,
  /** A reply to a story (`POST /api/stories/:id/reply`): the story it quotes. */
  storyId?: string | null,
  /** The author's name in this server when the caller has read it (null: none). */
  authorNickname?: string | null,
): Promise<CreateMessageResult | null> {
  if (interactive?.chance && interactive.poll) {
    return null;
  }
  const progress: InsertProgress = { nonceAlreadyStored: false, commitIssued: false };
  try {
    const created = await insertMessage(
      channelId,
      author,
      body,
      replyToId,
      attachmentIds,
      mentions,
      interactive,
      nonce ?? null,
      progress,
      storyId ?? null,
      authorNickname,
    );
    if (created || !progress.nonceAlreadyStored || !nonce) {
      return created;
    }
    return await findMessageByNonce(channelId, author.id, nonce);
  } catch (error) {
    if (!isDatabaseUnreachableError(error)) {
      throw error;
    }
    if (progress.commitIssued || progress.nonceAlreadyStored) {
      throw new MessageOutcomeUnknownError(error);
    }
    throw error instanceof DatabaseUnavailableError ? error : new DatabaseUnavailableError();
  }
}

async function insertMessage(
  channelId: string,
  author: DbUser,
  body: string,
  replyToId: string | null | undefined,
  attachmentIds: string[] | undefined,
  mentions: MentionWrite | undefined,
  interactive: MessageInteractive | undefined,
  nonce: string | null,
  progress: InsertProgress,
  storyId: string | null,
  authorNickname: string | null | undefined,
): Promise<CreateMessageResult | null> {
  let storedBody = clampChatNewlines(body);
  let chance: ChanceResult | null = null;
  const deckAction =
    interactive?.chance?.type === "draw" || interactive?.chance?.type === "shuffle"
      ? interactive.chance
      : null;
  if (interactive?.chance && !deckAction) {
    const resolved = resolveChanceRequest(interactive.chance, nodeRandomInt);
    if (!resolved.ok) {
      return null;
    }
    chance = resolved.value;
    storedBody = formatChanceBody(chance);
  }
  if (interactive?.poll) {
    storedBody = interactive.poll.question;
  }

  const { verified, requestedNotes } = attachmentIds?.length
    ? await verifyPendingAttachmentsWithNotes(channelId, author.id, attachmentIds)
    : { verified: [], requestedNotes: 0 };

  // A voice note travels alone, with no text: refused whole, before any
  // transaction opens, the same way an empty frame is. Nothing is claimed, so
  // the note stays unclaimed for the sweeper. Counted on what was asked for,
  // not on what verified, so a note whose upload failed cannot drop out and
  // let the rest of the send through.
  const shapeRefusal = noteShapeRefusal({
    requestedNotes,
    requestedCount: new Set(attachmentIds ?? []).size,
    // A deck draw only writes its body inside the transaction below, but it
    // is text beside the note all the same.
    body: deckAction ? "deck" : storedBody,
  });
  if (shapeRefusal) {
    recordVoiceNoteRefusal(shapeRefusal);
    return null;
  }

  // The flag again, at the claim. The mint checked it, but a note minted
  // while it was on can sit unclaimed for up to an hour, and turning
  // `voice_notes` off has to stop those too: it is the off switch, and a
  // switch that leaves already-minted notes deliverable is not one. Refused
  // the same way the shape rule is, with nothing claimed, so the note falls
  // to the sweeper. Only asked when a note is in the send, so no other message
  // pays for it.
  if (requestedNotes > 0 && !(await voiceNotesEnabledForChannel(channelId))) {
    recordVoiceNoteRefusal("claim-flag-off");
    return null;
  }
  // What a voice note needs from the worker (an AAC copy, an eager
  // transcript), decided now, on the pool, so the transaction below only
  // writes rows. See `voice-transcription.ts`.
  const speechJobs =
    requestedNotes > 0
      ? await planVoiceNoteJobs(
          channelId,
          author.id,
          verified.map((entry) => entry.row),
        )
      : [];

  const nickname =
    authorNickname === undefined
      ? (
          await getPool().query<{ nickname: string | null }>(
            `SELECT sm.nickname
               FROM channels c
               LEFT JOIN server_members sm
                 ON sm.server_id = c.server_id AND sm.user_id = $2
              WHERE c.id = $1`,
            [channelId, author.id],
          )
        ).rows[0]?.nickname
      : authorNickname;
  const authorName = nickname || author.display_name;

  const client = await getPool().connect();
  let destroyClient = false;
  try {
    await client.query("BEGIN");

    if (deckAction) {
      chance = await applyChannelDeck(client, channelId, deckAction, nodeRandomInt);
      storedBody = formatChanceBody(chance);
    }

    // One round trip: RETURNING cannot join, so the insert feeds a CTE that the
    // parent lookup hangs off.
    const result = await client.query<DbMessage>(
      `WITH inserted AS (
         INSERT INTO messages (channel_id, author_id, body, reply_to_id, mention_everyone, mention_here, chance, nonce, system_kind, story_id, bot_card, forward)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         ON CONFLICT (channel_id, author_id, nonce) WHERE nonce IS NOT NULL DO NOTHING
         RETURNING id, channel_id, author_id, body, created_at, edited_at, reply_to_id,
                   mention_everyone, mention_here, chance, bot_card, system_kind, story_id, forward
       )
       SELECT m.id, m.channel_id, m.author_id, m.body, m.created_at, m.edited_at,
              m.mention_everyone, m.mention_here, m.chance, m.bot_card, m.system_kind, m.story_id, m.forward,
              ${REPLY_COLUMNS}
       FROM inserted m
       JOIN channels msg_ch ON msg_ch.id = m.channel_id
       ${REPLY_JOINS}`,
      [
        channelId,
        author.id,
        storedBody,
        replyToId ?? null,
        mentions?.mentionEveryone === true,
        mentions?.mentionHere === true,
        chance ? JSON.stringify(chance) : null,
        nonce ?? null,
        interactive?.systemKind ?? null,
        storyId,
        interactive?.botCard ? JSON.stringify(interactive.botCard) : null,
        interactive?.forward ? JSON.stringify(interactive.forward) : null,
      ],
    );
    // A message is never born pinned, so the columns above are left out rather
    // than joined for nothing — mapMessage already treats them as optional.
    const message = result.rows[0];
    if (!message) {
      // The nonce is already stored: this is the same send arriving again
      // (an offline queue replayed after a reload). Nothing else in this
      // transaction happened, so roll back; the first row is looked up once
      // the connection is back in the pool.
      progress.nonceAlreadyStored = true;
      await client.query("ROLLBACK");
      return null;
    }

    const claimed = await claimAttachments(client, message.id, verified);

    if (storedBody.length === 0 && claimed.length === 0) {
      await client.query("ROLLBACK");
      return null;
    }

    if (interactive?.poll) {
      await insertPoll(client, message.id, interactive.poll);
    }

    // Rows and a transactional NOTIFY only: the worker is woken at COMMIT,
    // and a rollback leaves no job behind.
    if (speechJobs.length > 0) {
      const claimedIds = new Set(claimed.map((row) => row.id));
      const pending = await enqueuePlannedSpeechJobs(
        client,
        speechJobs.filter((job) => claimedIds.has(job.attachmentId)),
      );
      for (const row of claimed) {
        if (pending.has(row.id)) {
          row.voice_transcript_status = "pending";
        }
      }
    }

    const mentionedUserIds = await recordMentions(
      client,
      message.id,
      channelId,
      author.id,
      mentions?.mentionText ?? storedBody,
      replyToId ? { parentId: replyToId, authorId: author.id } : undefined,
      mentions,
    );

    // Before the COMMIT, on this connection: a read after it that failed would
    // report a stored message as one that never was.
    const polls = interactive?.poll
      ? await listPollsForMessages([message.id], author.id, client)
      : new Map<string, Poll>();

    progress.commitIssued = true;
    await client.query("COMMIT");
    invalidateLatestMessages(channelId);

    return {
      ...message,
      author_name: authorName,
      author_username: author.username,
      author_discriminator: author.discriminator,
      author_avatar_url: author.avatar_url,
      reactions: [],
      attachments: claimed.map(toPublicAttachment),
      // A message is never born with an embed — whether the body contains an
      // unfurlable link is resolved after the fact by the caller, same as the
      // background fetch that follows a fresh create over the WS.
      embeds: [],
      chance,
      poll: polls.get(message.id) ?? null,
      duplicate: false,
      mentionedUserIds,
    };
  } catch (error) {
    // On a connection that stopped answering, a ROLLBACK only waits out a
    // second timeout before the sender hears anything. Destroy it instead:
    // Postgres rolls back when it closes.
    destroyClient =
      error instanceof DatabaseUnavailableError || isPoisoningQueryError(error) !== null;
    if (!destroyClient) {
      await client.query("ROLLBACK");
    }
    throw error;
  } finally {
    client.release(destroyClient);
  }
}

/**
 * Exported so a caller can check a nonce BEFORE running anything that should
 * not apply twice to the same send — slow mode's charge, chiefly (see the
 * call in `postChannelMessageAttempt`). `createMessage` also calls this
 * internally, on the `ON CONFLICT DO NOTHING` path, for the replay that
 * arrives concurrently with the original still in flight; this export
 * covers the far more common case, a replay that lands after the original
 * already committed.
 */
export async function findMessageByNonce(
  channelId: string,
  authorId: string,
  nonce: string,
): Promise<CreateMessageResult | null> {
  const existing = await getPool().query<{ id: string }>(
    `SELECT id FROM messages
      WHERE channel_id = $1 AND author_id = $2 AND nonce = $3`,
    [channelId, authorId, nonce],
  );
  const id = existing.rows[0]?.id;
  if (!id) {
    return null;
  }
  let hydrated: HydratedMessage | null;
  try {
    hydrated = await getHydratedMessage(id);
  } catch (error) {
    throw isDatabaseUnreachableError(error) ? new MessageOutcomeUnknownError(error) : error;
  }
  return hydrated ? { ...hydrated, duplicate: true } : null;
}

/**
 * Rewrites a message body. A message that carries a `system_kind` (a nudge) is
 * the server's sentence, not the author's, so it is never rewritten here: the
 * UPDATE matches no row and this returns null, the same answer as for a
 * message that does not exist. The edit route refuses it earlier with a 400;
 * this is the floor under it, so a second caller of this function cannot
 * reopen the hole.
 */
export async function updateMessageBody(
  messageId: string,
  body: string,
): Promise<HydratedMessage | null> {
  const storedBody = clampChatNewlines(body);
  const result = await getPool().query<DbMessage>(
    `WITH updated AS (
       UPDATE messages SET body = $2, edited_at = NOW()
       WHERE id = $1 AND system_kind IS NULL
       RETURNING id, channel_id, author_id, body, created_at, edited_at, reply_to_id,
                 pinned_at, pinned_by, chance, bot_card, system_kind, forward
     )
     SELECT m.id, m.channel_id, m.author_id, m.body, m.created_at, m.edited_at,
            COALESCE(NULLIF(author_sm.nickname, ''), u.display_name) as author_name,
            u.username as author_username,
            u.discriminator as author_discriminator,
            u.avatar_url as author_avatar_url,
            m.chance, m.bot_card, m.system_kind, m.forward,
            ${REPLY_COLUMNS},
            ${PIN_COLUMNS}
     FROM updated m
     JOIN users u ON u.id = m.author_id
     JOIN channels msg_ch ON msg_ch.id = m.channel_id
     LEFT JOIN server_members author_sm
       ON author_sm.user_id = m.author_id AND author_sm.server_id = msg_ch.server_id
     ${REPLY_JOINS}
     ${PIN_JOIN}`,
    [messageId, storedBody],
  );
  const message = result.rows[0];
  if (!message) {
    return null;
  }

  try {
    await getPool().query(
      `DELETE FROM message_mentions WHERE message_id = $1`,
      [messageId],
    );
    // The reply mention is re-recorded too: an edit wipes the row set, and
    // losing it would quietly downgrade the reply to decoration.
    await recordMentions(
      getPool(),
      messageId,
      message.channel_id,
      message.author_id,
      storedBody,
      message.reply_to_id
        ? { parentId: message.reply_to_id, authorId: message.author_id }
        : undefined,
    );
  } finally {
    // In `finally`, not after: the body update already committed in the CTE
    // above, so a failure rewriting mentions must not leave that committed
    // body sitting stale behind the cache for the rest of its TTL — this
    // function still throws (the caller needs to know the mentions half
    // failed), but the one thing this cache must never do, serve pre-edit
    // text after the edit is durably on disk, is closed either way.
    //
    // Placed after both writes rather than right after the body UPDATE for
    // the other half of the same reasoning: a concurrent reload landing
    // between an earlier invalidation and the mentions rewrite could have
    // repopulated the cache with the new body against a mention set that
    // was mid-rewrite (briefly empty, or still the pre-edit rows) — a
    // narrower mismatch than a stale body, but still one this cache should
    // never produce. One invalidation, positioned to close both windows.
    invalidateLatestMessages(message.channel_id);
  }

  // An edit never touches attachments, but the broadcast it produces is a whole
  // message — dropping them here would blank the images out of every open tab
  // until the next history load. Embeds are cache-only here, same as every
  // other read: whether an edited-in link needs a fresh fetch is the caller's
  // decision, not this function's. The thread chip rides along for the same
  // reason the attachments do: the broadcast is a whole message, and a chip
  // that vanished on every edit would read as the thread being deleted.
  const [reactions, attachments, embeds, threads, polls] = await Promise.all([
    listReactionsForMessages([messageId]),
    listAttachmentsForMessages([messageId]),
    listEmbedsForMessages([message]),
    listThreadsForMessages([messageId]),
    listPollsForMessages([messageId]),
  ]);
  // Invalidated again now that every write this edit makes has landed
  // (mentions included), on top of the call right after the UPDATE above.
  // `read-cache.ts`'s `coalesce` already refuses to let a load that started
  // before an `invalidate()` write its answer back over a fresher one (the
  // "still ours" identity guard), so this second call is not closing a gap
  // that fix leaves open — it is a second, independent line of defense
  // against a mistake in that guard, cheap enough (one key-prefix scan over
  // a capped map) to keep even though it should never do anything the first
  // call didn't already.
  invalidateLatestMessages(message.channel_id);
  return {
    ...message,
    reactions: reactions.get(messageId) ?? [],
    attachments: attachments.get(messageId) ?? [],
    embeds: embeds.get(messageId) ?? [],
    thread: threads.get(messageId) ?? null,
    chance: parseStoredChance(message.chance),
    poll: polls.get(messageId) ?? null,
  };
}

export async function deleteMessage(messageId: string): Promise<boolean> {
  // Read before the delete, because `message_attachments.message_id` is
  // ON DELETE SET NULL: once the message is gone the rows are still there but
  // nothing links them back to it.
  const attached = await getPool().query<{ storage_key: string }>(
    `SELECT ${ATTACHMENT_OBJECT_KEYS}
       FROM message_attachments a
       ${ATTACHMENT_VOICE_JOIN}
      WHERE a.message_id = $1`,
    [messageId],
  );

  const result = await getPool().query<{ channel_id: string }>(
    `DELETE FROM messages WHERE id = $1 RETURNING channel_id`,
    [messageId],
  );
  const deletedRow = result.rows[0];
  const deleted = deletedRow !== undefined;

  if (deleted) {
    invalidateLatestMessages(deletedRow.channel_id);
    sweepAttachmentObjects(attached.rows.map((row) => row.storage_key));
  }

  return deleted;
}

/**
 * Best-effort bucket cleanup for attachments whose message has just gone.
 *
 * Deliberately not awaited and deliberately allowed to fail. The hourly sweeper
 * collects every orphan anyway, so this changes nothing about whether the bytes
 * eventually go, only that they go sooner, for the common case of someone
 * deleting a 10 MiB video they just posted. Awaiting it would put a bucket
 * round trip per attachment in front of a response that is otherwise two
 * queries, and would let a storage outage fail a delete that has already
 * happened.
 */
function sweepAttachmentObjects(storageKeys: readonly string[]): void {
  if (storageKeys.length === 0) {
    return;
  }
  void Promise.all(
    storageKeys.map((key) =>
      deleteObject(key).catch((error: unknown) => {
        console.error(
          `[attachments] deferred delete of ${key} to the sweeper:`,
          error instanceof Error ? error.message : error,
        );
      }),
    ),
  );
}

/**
 * The newest `limit` message ids in a channel, newest first.
 *
 * Ids only: the bulk delete that calls this does not need bodies, and reading
 * them would mean paying for reactions, attachments and embeds on rows that
 * are about to stop existing. `limit` is already capped by
 * `MESSAGE_BULK_DELETE_MAX` at the route.
 */
export async function listRecentMessageIds(
  channelId: string,
  limit: number,
): Promise<string[]> {
  const result = await getPool().query<{ id: string }>(
    `SELECT id FROM messages
      WHERE channel_id = $1
      ORDER BY created_at DESC, id DESC
      LIMIT $2`,
    [channelId, limit],
  );
  return result.rows.map((row) => row.id);
}

/**
 * Delete many messages from one channel in a single statement.
 *
 * `channelId` is part of the WHERE clause rather than trusted from the caller's
 * id list: a moderator holds MANAGE_MESSAGES *for a channel*, and without this
 * an id from a private channel they cannot see, or from another server
 * entirely, would ride along in the array and be deleted on their permission
 * here. The route checks the permission; this query is what makes that check
 * mean the channel it was asked about.
 *
 * Returns the ids that actually went, which is what the WebSocket frame and the
 * audit count are built from, never the requested list. Ids that were already
 * gone, or never in this channel, simply do not come back.
 */
export async function deleteMessagesBulk(
  channelId: string,
  messageIds: readonly string[],
): Promise<string[]> {
  if (messageIds.length === 0) {
    return [];
  }

  // Read before the delete, for the same reason `deleteMessage` does:
  // `message_attachments.message_id` is ON DELETE SET NULL, so once the
  // messages are gone nothing links those rows back to them.
  const attached = await getPool().query<{ storage_key: string }>(
    `SELECT ${ATTACHMENT_OBJECT_KEYS}
       FROM message_attachments a
       JOIN messages m ON m.id = a.message_id
       ${ATTACHMENT_VOICE_JOIN}
      WHERE m.channel_id = $1 AND a.message_id = ANY($2::uuid[])`,
    [channelId, messageIds],
  );

  const result = await getPool().query<{ id: string }>(
    `DELETE FROM messages
      WHERE channel_id = $1 AND id = ANY($2::uuid[])
      RETURNING id`,
    [channelId, messageIds],
  );
  const deleted = result.rows.map((row) => row.id);

  if (deleted.length > 0) {
    invalidateLatestMessages(channelId);
    sweepAttachmentObjects(attached.rows.map((row) => row.storage_key));
  }

  return deleted;
}

/**
 * What a reply quotes of its parent. A forwarded message's body is the fallback
 * line (`Encaminhado: <title> <url>`) or just a role mention, neither of which
 * says what the card is about, so the preview quotes the card's title (or its
 * excerpt) and, when a person added words, those first. Any other parent quotes
 * its body as it always did.
 */
function replyBodyOf(m: DbMessage): string {
  const body = m.reply_body ?? "";
  const parsed = messageForwardSchema.safeParse(m.reply_forward);
  if (!parsed.success) {
    return body;
  }
  const forward = parsed.data;
  const shown = forwardBodyComment(body, forward).trim();
  const about = (forward.title?.trim() || forward.excerpt.trim()).replace(/\s+/g, " ");
  return [shown, about].filter((part) => part.length > 0).join(" ");
}

function mapReplyTo(m: DbMessage): MessageReplyRef | null {
  if (!m.reply_to_id) {
    return null;
  }
  // `reply_to_id` is nulled when the parent goes, so a set id with no joined row
  // means the delete landed between this query's planning and its joins.
  if (!m.reply_author_id) {
    return {
      id: m.reply_to_id,
      authorId: null,
      authorName: null,
      excerpt: "",
      deleted: true,
    };
  }
  return {
    id: m.reply_to_id,
    authorId: m.reply_author_id,
    authorName: m.reply_author_name ?? "User",
    excerpt: buildReplyExcerpt(replyBodyOf(m)),
    deleted: false,
  };
}

/**
 * Stays synchronous even though every attachment carries a freshly presigned
 * URL: signing is an HMAC over strings with no network call, so the cost is the
 * same whether it happens here or a layer up. The batched *fetch* is the async
 * part, and it has already happened by the time a row reaches this.
 */
/**
 * Absent unless `pinned_at` is set — a set `pinned_by` with no display name
 * means the pinner's account is gone (`ON DELETE SET NULL` clears the column
 * itself, so this only fires in the gap between that and a row already read).
 */
function mapPinnedBy(m: DbMessage): MessagePinnedBy | null {
  if (!m.pinned_at || !m.pinned_by) {
    return null;
  }
  return { id: m.pinned_by, displayName: m.pinned_by_name ?? "User" };
}

export function mapMessage(
  m: DbMessage & {
    reactions?: MessageReaction[];
    attachments?: Attachment[];
    embeds?: Embed[];
    blocked?: boolean;
    thread?: ThreadSummary | null;
    poll?: Poll | null;
    appSession?: MessageAppSession | null;
  },
) {
  return {
    id: m.id,
    channelId: m.channel_id,
    authorId: m.author_id,
    // A per-execution override (Discord's own webhooks allow one) wins over
    // the webhook's own configured name/avatar, which in turn is already
    // what `author_name`/`author_avatar_url` hold for a webhook's pseudo-user.
    authorName: m.webhook_username ?? m.author_name ?? "User",
    authorTag: formatUserTag(m.author_username, m.author_discriminator),
    authorAvatarUrl: m.webhook_avatar_url ?? m.author_avatar_url ?? null,
    body: m.body,
    createdAt: m.created_at.toISOString(),
    editedAt: m.edited_at?.toISOString() ?? null,
    reactions: m.reactions ?? [],
    replyTo: mapReplyTo(m),
    attachments: m.attachments ?? [],
    embeds: m.embeds ?? [],
    // Sent rather than filtered. Dropping the row instead would corrupt
    // `listMessages`: it pages by keyset and reports `hasMore` from how many
    // rows the query read, so a page silently short of its limit reads as
    // "history ran out" in the middle of a conversation. The body travels and
    // the client draws the curtain.
    blocked: m.blocked ?? false,
    pinnedAt: m.pinned_at?.toISOString() ?? null,
    pinnedBy: mapPinnedBy(m),
    isWebhook: m.author_is_webhook ?? false,
    isAutomod: m.author_is_automod ?? false,
    mentionEveryone: m.mention_everyone ?? false,
    mentionHere: m.mention_here ?? false,
    webhookEmbeds: (m.webhook_embeds as WebhookEmbed[] | null) ?? [],
    // --- threads ---
    thread: m.thread ?? null,
    chance: parseStoredChance(m.chance),
    poll: m.poll ?? null,
    systemKind: parseStoredSystemKind(m.system_kind),
    botCard: parseStoredBotCard(m.bot_card),
    // Only on an app's timeline card (null once its session was retained away).
    ...(m.system_kind === "app_session" ? { appSession: m.appSession ?? null } : {}),
    // Only on a story reply; absent everywhere else, so no other payload grows.
    ...(m.story_id ? { storyId: m.story_id } : {}),
    // Only on a forward; absent everywhere else, so no other payload grows.
    ...forwardField(m.forward),
  };
}

/**
 * The stored snapshot, validated on the way out. A value this build cannot
 * parse (a newer version, a hand-edited row) leaves as an ordinary message,
 * which its plaintext body already is.
 */
function forwardField(value: unknown): { forward?: MessageForward } {
  if (value == null) {
    return {};
  }
  const parsed = messageForwardSchema.safeParse(value);
  return parsed.success ? { forward: parsed.data } : {};
}

/**
 * Only kinds this build knows leave the server. A row written by a newer
 * sibling with a kind this one has never heard of goes out as an ordinary
 * message, which its plaintext body already is.
 */
function parseStoredSystemKind(value: unknown): MessageSystemKind | null {
  return (MESSAGE_SYSTEM_KINDS as readonly unknown[]).includes(value)
    ? (value as MessageSystemKind)
    : null;
}

function parseStoredBotCard(value: unknown): BotActionCard | null {
  if (value == null) {
    return null;
  }
  const parsed = botActionCardSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function parseStoredChance(value: unknown): ChanceResult | null {
  if (value == null) {
    return null;
  }
  const parsed = chanceResultSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export class ChannelPinLimitError extends Error {
  constructor(public readonly limit: number) {
    super(`This channel already has ${limit} pinned messages`);
    this.name = "ChannelPinLimitError";
  }
}

async function hydrateOne(
  message: DbMessage,
  viewerId?: string,
): Promise<HydratedMessage> {
  const [reactions, attachments, embeds, threads, polls, appSessions] = await Promise.all([
    listReactionsForMessages([message.id], viewerId),
    listAttachmentsForMessages([message.id], viewerId),
    listEmbedsForMessages([message]),
    // --- threads --- pin/unpin broadcasts are whole messages too.
    listThreadsForMessages([message.id]),
    listPollsForMessages([message.id], viewerId),
    // never rejects (see the page read above): a card is not worth the message
    listAppSessionsForMessages([message]),
  ]);
  return {
    ...message,
    appSession: appSessions.get(message.id) ?? null,
    reactions: reactions.get(message.id) ?? [],
    attachments: attachments.get(message.id) ?? [],
    embeds: embeds.get(message.id) ?? [],
    thread: threads.get(message.id) ?? null,
    chance: parseStoredChance(message.chance),
    poll: polls.get(message.id) ?? null,
  };
}

/**
 * Pin a message, or hand back its current state if it already is one.
 *
 * Idempotent by design rather than by accident: `COALESCE` on both columns
 * means a second pin from a second admin does not reset who gets credit for
 * it or bump the sort order in the panel. The cap is checked only on the path
 * that would actually add a new pin — re-pinning an already-pinned message
 * must never be blocked by a channel that happens to be at the ceiling.
 *
 * The count-then-update is two statements, not one transaction with a row
 * lock: `MAX_PINS_PER_CHANNEL` is a soft UX ceiling, not a security boundary,
 * so a race that lets two concurrent pins land at 51 instead of 50 is an
 * accepted, harmless overshoot rather than something worth serializing every
 * pin in a channel to prevent.
 */
export async function pinMessage(
  messageId: string,
  pinnedBy: string,
): Promise<HydratedMessage | null> {
  const existing = await getPool().query<{
    channel_id: string;
    pinned_at: Date | null;
  }>(`SELECT channel_id, pinned_at FROM messages WHERE id = $1`, [messageId]);
  const row = existing.rows[0];
  if (!row) {
    return null;
  }

  if (!row.pinned_at) {
    const count = await getPool().query<{ count: string }>(
      `SELECT count(*)::text AS count FROM messages
       WHERE channel_id = $1 AND pinned_at IS NOT NULL`,
      [row.channel_id],
    );
    if (Number(count.rows[0]!.count) >= MAX_PINS_PER_CHANNEL) {
      throw new ChannelPinLimitError(MAX_PINS_PER_CHANNEL);
    }
  }

  const result = await getPool().query<DbMessage>(
    `WITH updated AS (
       UPDATE messages
       SET pinned_at = COALESCE(pinned_at, NOW()),
           pinned_by = COALESCE(pinned_by, $2)
       WHERE id = $1
       RETURNING id, channel_id, author_id, body, created_at, edited_at, reply_to_id,
                 pinned_at, pinned_by, chance, bot_card, system_kind, forward
     )
     SELECT m.id, m.channel_id, m.author_id, m.body, m.created_at, m.edited_at,
            COALESCE(NULLIF(author_sm.nickname, ''), u.display_name) as author_name,
            u.username as author_username,
            u.discriminator as author_discriminator,
            u.avatar_url as author_avatar_url,
            m.chance, m.bot_card, m.system_kind, m.forward,
            ${REPLY_COLUMNS},
            ${PIN_COLUMNS}
     FROM updated m
     JOIN users u ON u.id = m.author_id
     JOIN channels msg_ch ON msg_ch.id = m.channel_id
     LEFT JOIN server_members author_sm
       ON author_sm.user_id = m.author_id AND author_sm.server_id = msg_ch.server_id
     ${REPLY_JOINS}
     ${PIN_JOIN}`,
    [messageId, pinnedBy],
  );
  return hydrateOne(result.rows[0]!);
}

/** Unpinning an already-unpinned message is a no-op success, not an error —
 * the client never has to check "was this actually pinned" before offering
 * the button. */
export async function unpinMessage(
  messageId: string,
): Promise<HydratedMessage | null> {
  const result = await getPool().query<DbMessage>(
    `WITH updated AS (
       UPDATE messages SET pinned_at = NULL, pinned_by = NULL
       WHERE id = $1
       RETURNING id, channel_id, author_id, body, created_at, edited_at, reply_to_id,
                 pinned_at, pinned_by, chance, bot_card, system_kind, forward
     )
     SELECT m.id, m.channel_id, m.author_id, m.body, m.created_at, m.edited_at,
            COALESCE(NULLIF(author_sm.nickname, ''), u.display_name) as author_name,
            u.username as author_username,
            u.discriminator as author_discriminator,
            u.avatar_url as author_avatar_url,
            m.chance, m.bot_card, m.system_kind, m.forward,
            ${REPLY_COLUMNS},
            ${PIN_COLUMNS}
     FROM updated m
     JOIN users u ON u.id = m.author_id
     JOIN channels msg_ch ON msg_ch.id = m.channel_id
     LEFT JOIN server_members author_sm
       ON author_sm.user_id = m.author_id AND author_sm.server_id = msg_ch.server_id
     ${REPLY_JOINS}
     ${PIN_JOIN}`,
    [messageId],
  );
  const message = result.rows[0];
  return message ? hydrateOne(message) : null;
}

/**
 * Every pin in a channel, newest first. No pagination: the cap keeps this to
 * at most `MAX_PINS_PER_CHANNEL` rows, which is one page by construction.
 */
export async function listPinnedMessages(
  channelId: string,
  viewerId?: string,
): Promise<HydratedMessage[]> {
  const result = await getPool().query<DbMessage>(
    `${MESSAGE_SELECT}
     WHERE m.channel_id = $1 AND m.pinned_at IS NOT NULL
     ORDER BY m.pinned_at DESC`,
    [channelId],
  );
  const messageIds = result.rows.map((row) => row.id);
  const [reactionsByMessage, attachmentsByMessage, embedsByMessage, pollsByMessage] =
    await Promise.all([
      listReactionsForMessages(messageIds),
      listAttachmentsForMessages(messageIds, viewerId),
      listEmbedsForMessages(result.rows),
      listPollsForMessages(messageIds),
    ]);
  return result.rows.map((row) => ({
    ...row,
    reactions: reactionsByMessage.get(row.id) ?? [],
    attachments: attachmentsByMessage.get(row.id) ?? [],
    embeds: embedsByMessage.get(row.id) ?? [],
    chance: parseStoredChance(row.chance),
    poll: pollsByMessage.get(row.id) ?? null,
  }));
}
