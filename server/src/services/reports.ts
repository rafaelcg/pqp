import {
  formatUserTag,
  type AllReport,
  type Report,
  type ReportContextKind,
  type ReportReason,
  type ReportResolution,
  type ReportScanInfo,
  type ReportStatus,
  type ReportSubjectType,
  type ReportSummary,
} from "@pqp/shared";
import type { DbUser } from "../db.js";
import { getPool } from "../db.js";
import { withAttachments } from "./report-attachments.js";
import { resolveBauReportTarget } from "./community-home.js";
import { resolveStoryForReport } from "./stories.js";
import { canAccessChannel } from "./users.js";

/**
 * Reporting — the escalation path for a member who cannot fix the problem
 * themselves.
 *
 * Three rules hold this file together, and every function here exists to keep
 * one of them true:
 *
 * 1. YOU CANNOT REPORT WHAT YOU CANNOT SEE. Every message report goes through
 *    `canAccessChannel`, the one channel-visibility predicate — never a
 *    hand-rolled copy. Without that, POST /api/reports answers "not found" for
 *    a message id that does not exist and "thanks" for one that does, which is
 *    a working oracle for enumerating private channels and DMs by id.
 *
 * 2. WHERE A REPORT GOES IS DECIDED HERE, ONCE, FROM THE REPORTED THING. The
 *    client never names the destination. A report about a server channel gets
 *    that channel's `server_id`; a report about a conversation gets NULL, and
 *    the table's CHECK constraint makes those two states mutually exclusive at
 *    the storage layer rather than in whichever query runs next.
 *
 * 3. A CONVERSATION HAS NO MODERATOR. `channelVisibleSql` deliberately gives
 *    the conversation branch no role escape hatch — a server's owner is not
 *    responsible for, and must never be able to read, their members' direct
 *    messages. A report is a *copy* of that content, so routing DM reports into
 *    a server queue would hand server admins exactly the thing the predicate
 *    spends its whole comment refusing to. They go to the instance queue
 *    instead (see `isInstanceModerator`), which is gated on operator
 *    configuration and not on any server role.
 */

/**
 * How many reports one account may file per hour.
 *
 * This is the durable half of a two-layer limit. The route also spends a
 * token-bucket budget (`reportLimiter` in api/index.ts) the way every other
 * write does, but that bucket is per-process — N replicas grant N buckets, as
 * `lib/rate-limit.ts` says up front. A report queue is one of the few places
 * where that is not good enough: flooding it is not a load problem, it is a
 * denial-of-moderation attack whose whole point is to bury the real report.
 * So the ceiling that matters is counted in the database, where it is exact
 * however many instances are running.
 */
export const REPORTS_PER_HOUR = 10;

/** Reason strings are validated by `reportReasonSchema` before they get here. */
interface CreateReportInput {
  reporterId: string;
  reason: ReportReason;
  details?: string | null;
}

export interface CreateMessageReportInput extends CreateReportInput {
  subjectType: "message";
  messageId: string;
}

export interface CreateUserReportInput extends CreateReportInput {
  subjectType: "user";
  userId: string;
  /** Optional context. Validated against the reporter's own membership. */
  serverId?: string | null;
}

/**
 * A whole community, reported from the directory. Membership is deliberately
 * NOT required — the point of the report is that you saw the listing and did
 * not want to go in.
 */
export interface CreateServerReportInput extends CreateReportInput {
  subjectType: "server";
  serverId: string;
}

/**
 * One story, from the viewer, with the audience it was seen through: a server
 * (its queue) or null for the friends audience (the instance queue, since no
 * server owns it).
 */
export interface CreateStoryReportInput extends CreateReportInput {
  subjectType: "story";
  storyId: string;
  serverId?: string | null;
}

/**
 * One Baú post, or one Baú comment, reported from the card. Only the id: the
 * server, the author and the destination are read from the post itself.
 */
export interface CreateBauPostReportInput extends CreateReportInput {
  subjectType: "bau_post";
  postId: string;
}

export interface CreateBauCommentReportInput extends CreateReportInput {
  subjectType: "bau_comment";
  commentId: string;
}

export type CreateReportInputs =
  | CreateMessageReportInput
  | CreateUserReportInput
  | CreateServerReportInput
  | CreateStoryReportInput
  | CreateBauPostReportInput
  | CreateBauCommentReportInput;

/**
 * The reporter cannot see the thing they are reporting, or there is nothing
 * there at all. Deliberately one error for both: the route answers 404, so a
 * message in a channel you were never in is indistinguishable from a message id
 * nobody has ever held.
 */
export class ReportTargetNotVisibleError extends Error {
  constructor() {
    super("Not found");
    this.name = "ReportTargetNotVisibleError";
  }
}

export class ReportFloodError extends Error {
  constructor(readonly limit: number) {
    super("Too many reports filed recently");
    this.name = "ReportFloodError";
  }
}

interface ReportRow {
  id: string;
  subject_type: ReportSubjectType;
  context_kind: ReportContextKind;
  reason: ReportReason;
  details: string | null;
  status: ReportStatus;
  created_at: Date;
  reporter_id: string | null;
  reporter_name: string | null;
  reported_user_id: string | null;
  subject_label: string | null;
  reported_message_id: string | null;
  content_snapshot: string | null;
  channel_id: string | null;
  channel_label: string | null;
  reported_story_id: string | null;
  reported_bau_post_id: string | null;
  reported_bau_comment_id: string | null;
  resolved_at: Date | null;
  resolver_name: string | null;
  resolution_note: string | null;
}

/** Every read of this table selects the same columns, so they cannot drift. */
const REPORT_COLUMNS = `
  r.id::text AS id, r.subject_type, r.context_kind, r.reason, r.details,
  r.status, r.created_at, r.reporter_id, reporter.display_name AS reporter_name,
  r.reported_user_id, r.subject_label, r.reported_message_id::text AS reported_message_id,
  COALESCE(r.content_snapshot, r.story_snapshot, r.bau_snapshot) AS content_snapshot,
  r.channel_id::text AS channel_id, r.channel_label,
  r.reported_story_id::text AS reported_story_id,
  r.reported_bau_post_id::text AS reported_bau_post_id,
  r.reported_bau_comment_id::text AS reported_bau_comment_id,
  r.resolved_at, resolver.display_name AS resolver_name, r.resolution_note`;

const REPORT_JOINS = `
  LEFT JOIN users reporter ON reporter.id = r.reporter_id
  LEFT JOIN users resolver ON resolver.id = r.resolved_by`;

function toReport(row: ReportRow): Report {
  return {
    id: row.id,
    subjectType: row.subject_type,
    contextKind: row.context_kind,
    reason: row.reason,
    details: row.details,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    reporterId: row.reporter_id,
    reporterName: row.reporter_name,
    reportedUserId: row.reported_user_id,
    reportedUserName: row.subject_label,
    messageId: row.reported_message_id,
    // The evidence outlived the message: this is the state the schema's
    // ON DELETE SET NULL exists to produce, and the queue renders it as
    // "the reported message has since been deleted".
    messageDeleted:
      row.subject_type === "message" && row.reported_message_id === null,
    contentSnapshot: row.content_snapshot,
    // Filled by `withAttachments` on the reads a moderator makes; a report
    // handed back to its own filer, or built from a bare row, carries none.
    attachments: [],
    channelId: row.channel_id,
    channelName: row.channel_label,
    storyId: row.reported_story_id,
    bauPostId: row.reported_bau_post_id,
    bauCommentId: row.reported_bau_comment_id,
    resolvedAt: row.resolved_at?.toISOString() ?? null,
    resolvedByName: row.resolver_name,
    resolutionNote: row.resolution_note,
  };
}

/**
 * The reporter's own view. Narrower on purpose — see `reportSummarySchema`:
 * knowing a report was closed is the point, knowing who closed it is not.
 */
function toReportSummary(row: ReportRow): ReportSummary {
  return {
    id: row.id,
    subjectType: row.subject_type,
    reason: row.reason,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    resolvedAt: row.resolved_at?.toISOString() ?? null,
    reportedUserName: row.subject_label,
  };
}

/** Display name plus tag, so a queue entry still identifies a renamed account. */
function labelFor(row: {
  display_name: string;
  username: string | null;
  discriminator: string | null;
}): string {
  const tag = formatUserTag(row.username, row.discriminator);
  return tag ? `${row.display_name} ${tag}` : row.display_name;
}

/**
 * Refuse the write when this reporter has already filed `REPORTS_PER_HOUR` in
 * the last hour. Counts every report, resolved or not: the cap is on the act of
 * filing, and letting resolved rows drop out of the count would mean a
 * moderator working through a flood reopens the tap by clearing it.
 */
export async function assertUnderFloodCap(reporterId: string): Promise<void> {
  const result = await getPool().query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM reports
     WHERE reporter_id = $1 AND escalated_from IS NULL
       AND created_at > NOW() - INTERVAL '1 hour'`,
    [reporterId],
  );
  if (Number(result.rows[0]?.count ?? 0) >= REPORTS_PER_HOUR) {
    throw new ReportFloodError(REPORTS_PER_HOUR);
  }
}

interface ResolvedSubject {
  contextKind: ReportContextKind;
  serverId: string | null;
  channelId: string | null;
  channelLabel: string | null;
  messageId: string | null;
  contentSnapshot: string | null;
  reportedUserId: string;
  subjectLabel: string;
  /**
   * The reported community, for a `server` subject only. Distinct from
   * `serverId`, which decides ROUTING — see the column comment in schema.sql.
   * These two are never both set: a community report is filed to the instance
   * queue precisely so its own owner cannot read or close it.
   */
  reportedServerId?: string | null;
  /** The reported story, for a `story` subject only. */
  reportedStoryId?: string | null;
  /** Its caption or text as reported. Never `contentSnapshot` (see schema.sql). */
  storySnapshot?: string | null;
  /** The reported Baú post, or the post a reported Baú comment sits on. */
  reportedBauPostId?: string | null;
  /** The reported Baú comment, for a `bau_comment` subject only. */
  reportedBauCommentId?: string | null;
  /** The Baú words as reported. Never `contentSnapshot` (see schema.sql). */
  bauSnapshot?: string | null;
}

/**
 * Read the reported message and prove the reporter can see it.
 *
 * The access check is `canAccessChannel` and nothing else. The reported
 * *channel* determines routing: a server channel names its server, and a
 * conversation deliberately names none.
 */
async function resolveMessageSubject(
  messageId: string,
  reporterId: string,
): Promise<ResolvedSubject> {
  const result = await getPool().query<{
    body: string;
    author_id: string;
    display_name: string;
    username: string | null;
    discriminator: string | null;
    channel_id: string;
    channel_name: string;
    channel_kind: ReportContextKind;
    server_id: string | null;
  }>(
    `SELECT m.body, m.author_id, u.display_name, u.username, u.discriminator,
            c.id AS channel_id, c.name AS channel_name, c.kind AS channel_kind,
            c.server_id
     FROM messages m
     JOIN channels c ON c.id = m.channel_id
     JOIN users u ON u.id = m.author_id
     WHERE m.id = $1`,
    [messageId],
  );
  const row = result.rows[0];
  // No row and no access answer identically — see ReportTargetNotVisibleError.
  if (!row || !(await canAccessChannel(row.channel_id, reporterId))) {
    throw new ReportTargetNotVisibleError();
  }

  return {
    contextKind: row.channel_kind,
    // The CHECK constraint pairs these two; deriving both from the same row is
    // what keeps them agreeing.
    serverId: row.channel_kind === "server" ? row.server_id : null,
    channelId: row.channel_id,
    channelLabel: row.channel_name,
    messageId,
    // The evidence. Copied verbatim, and only ever this one message — never the
    // conversation around it.
    contentSnapshot: row.body,
    reportedUserId: row.author_id,
    subjectLabel: labelFor(row),
  };
}

/**
 * Prove the reporter has some relationship with the person they are reporting.
 *
 * Without this the endpoint answers differently for a uuid that belongs to an
 * account and one that does not, which is a membership oracle over every user
 * on the instance. A shared server or a shared conversation is the only
 * relationship this product models, so it is also the whole rule here.
 */
async function sharesContextWith(
  viewerId: string,
  targetId: string,
): Promise<boolean> {
  const result = await getPool().query(
    `SELECT 1 WHERE EXISTS (
       SELECT 1 FROM server_members a
       JOIN server_members b ON b.server_id = a.server_id
       WHERE a.user_id = $1 AND b.user_id = $2
     ) OR EXISTS (
       SELECT 1 FROM channel_members a
       JOIN channel_members b ON b.channel_id = a.channel_id
       WHERE a.user_id = $1 AND b.user_id = $2
     )`,
    [viewerId, targetId],
  );
  return result.rows.length > 0;
}

/**
 * A report about a person rather than a post.
 *
 * With a `serverId` it is filed to that server's moderators — which requires
 * both parties to actually be there, or the form becomes a way to drop a note
 * about a stranger into a server they have never been near. With no serverId it
 * carries no server and goes to the instance queue.
 */
async function resolveUserSubject(
  input: CreateUserReportInput,
): Promise<ResolvedSubject> {
  const target = await getPool().query<{
    id: string;
    display_name: string;
    username: string | null;
    discriminator: string | null;
  }>(
    `SELECT id, display_name, username, discriminator FROM users
     WHERE id = $1 AND is_webhook = FALSE`,
    [input.userId],
  );
  const user = target.rows[0];
  if (!user || user.id === input.reporterId) {
    throw new ReportTargetNotVisibleError();
  }

  if (input.serverId) {
    const members = await getPool().query<{ user_id: string }>(
      `SELECT user_id FROM server_members
       WHERE server_id = $1 AND user_id = ANY($2::uuid[])`,
      [input.serverId, [input.reporterId, input.userId]],
    );
    if (members.rows.length !== 2) {
      throw new ReportTargetNotVisibleError();
    }
    return {
      contextKind: "server",
      serverId: input.serverId,
      channelId: null,
      channelLabel: null,
      messageId: null,
      // A user report carries no message body — not even when it was filed from
      // a conversation. Nothing anyone said is copied anywhere by this path.
      contentSnapshot: null,
      reportedUserId: user.id,
      subjectLabel: labelFor(user),
    };
  }

  if (!(await sharesContextWith(input.reporterId, input.userId))) {
    throw new ReportTargetNotVisibleError();
  }
  return {
    contextKind: "none",
    serverId: null,
    channelId: null,
    channelLabel: null,
    messageId: null,
    contentSnapshot: null,
    reportedUserId: user.id,
    subjectLabel: labelFor(user),
  };
}

/**
 * A report about a whole community.
 *
 * ROUTED TO THE INSTANCE QUEUE, ALWAYS, AND THAT IS THE ENTIRE DESIGN. The
 * obvious implementation — set `server_id` to the reported server, so it lands
 * in that server's queue — hands the accusation to the person being accused:
 * `listServerReports` is readable by owners and admins, and `resolveReport`
 * lets them close it. A community owner who can dismiss reports about their own
 * community is not moderated at all. So this writes `context_kind = 'none'` and
 * a NULL `server_id`, which is exactly the set `idx_reports_instance_status`
 * selects, and names the subject in `reported_server_id` instead.
 *
 * This is the concrete form of the research doc's §08 requirement: "server-side
 * takedown that beats the owner. A community owner must not be able to shelter
 * content from you." The other half of it is `is_community_suspended`, which no
 * in-app path can write.
 *
 * THE SUBJECT IS THE LISTING, and `subject_label` therefore holds the
 * COMMUNITY'S NAME rather than a person's. `reported_user_id` still names the
 * owner, so the queue's existing "close this and time that account out" action
 * works unchanged — which is the whole reason this rides the reports table
 * instead of getting a second queue nobody would read.
 *
 * ONLY LISTED COMMUNITIES MAY BE REPORTED, checked here and not by the route.
 * A private server is not public content and there is no directory listing to
 * judge; accepting a report about one would turn this endpoint into a probe for
 * which server ids exist. Not-a-community, does-not-exist and already-suspended
 * are one indistinguishable answer for the same reason.
 *
 * NO MEMBERSHIP AND NO BAN CHECK, deliberately, and it is the one visibility
 * rule this file relaxes. Rule 1 at the top ("you cannot report what you cannot
 * see") is satisfied by the listing itself: a public directory entry is by
 * definition something the reporter could see, which is why the check is
 * `is_community` rather than `server_members`. Requiring membership would mean
 * the only people who can report a community are the people who joined it, and
 * requiring a ban check would mean the person a hate-speech community banned
 * for objecting is the one person forbidden to report it.
 */
async function resolveServerSubject(
  input: CreateServerReportInput,
): Promise<ResolvedSubject> {
  const result = await getPool().query<{
    id: string;
    name: string;
    owner_id: string;
  }>(
    `SELECT id, name, owner_id FROM servers
     WHERE id = $1 AND is_community AND NOT is_community_suspended`,
    [input.serverId],
  );
  const server = result.rows[0];
  if (!server) {
    throw new ReportTargetNotVisibleError();
  }
  return {
    contextKind: "none",
    serverId: null,
    channelId: null,
    channelLabel: null,
    messageId: null,
    // No message body, no channel, no member list. A community report copies
    // the name of a room and nothing anybody said inside it.
    contentSnapshot: null,
    reportedUserId: server.owner_id,
    subjectLabel: server.name,
    reportedServerId: server.id,
  };
}

/**
 * A MINOR IN SEXUAL CONTENT NEVER GOES TO A SERVER'S OWN QUEUE.
 *
 * Whatever was reported and wherever, `minor_sexual` is filed to the instance
 * queue: `context_kind = 'none'` and no `server_id`, which is exactly the set
 * `listInstanceReports` reads and `listServerReports` cannot. A server's owner
 * and admins must not be the ones holding, or closing, that accusation; it is
 * the one category with a legal clock on it (docs/CONTENT_SAFETY.md). The
 * channel and the snapshot still travel, so the instance moderator sees what
 * was reported and where.
 */
function routeByReason(
  reason: ReportReason,
  subject: ResolvedSubject,
): ResolvedSubject {
  if (reason !== "minor_sexual" || subject.serverId === null) {
    return subject;
  }
  return { ...subject, contextKind: "none", serverId: null };
}

/**
 * A story, reported from the viewer.
 *
 * VISIBLE THROUGH THE AUDIENCE NAMED, or it is the same 404 every other
 * unreachable subject gets: a story id must not be a probe for which stories
 * exist. A server's story goes to that server's queue; a friends story to the
 * instance queue. `minor_sexual` then moves either to the instance queue
 * (`routeByReason`). The caption or text is copied into `story_snapshot`; the
 * picture is not copied anywhere, because it is HELD instead (the sweep will
 * not delete a story with an open report, or one resolved in the last 30 days).
 */
async function resolveStorySubject(input: CreateStoryReportInput): Promise<ResolvedSubject> {
  const story = await resolveStoryForReport(
    input.reporterId,
    input.storyId,
    input.serverId ?? null,
  );
  if (!story) {
    throw new ReportTargetNotVisibleError();
  }
  const author = await getPool().query<{
    display_name: string;
    username: string | null;
    discriminator: string | null;
  }>(`SELECT display_name, username, discriminator FROM users WHERE id = $1`, [story.authorId]);
  const row = author.rows[0];
  if (!row) {
    throw new ReportTargetNotVisibleError();
  }
  return {
    contextKind: story.serverId ? "server" : "none",
    serverId: story.serverId,
    channelId: null,
    channelLabel: null,
    messageId: null,
    contentSnapshot: null,
    reportedUserId: story.authorId,
    subjectLabel: labelFor(row),
    reportedStoryId: input.storyId,
    storySnapshot: story.snapshot,
  };
}

/**
 * A Baú post or comment, reported from its card.
 *
 * VISIBLE THROUGH THE FEED'S OWN RULES, or the same 404 every other
 * unreachable subject gets (`resolveBauReportTarget` reuses the feed's reads,
 * the VIP lock included: a members-only post is reportable only by someone who
 * can read it). The destination is decided here, from the post: a Baú in a
 * COMMUNITY goes to the INSTANCE queue (`context_kind = 'none'`, no
 * `server_id`), for the reason `resolveServerSubject` gives: the owner who runs
 * the Baú must not hold, or be able to close, the accusation about it, and
 * posts are written by the staff who would otherwise read the report. Any
 * other server's Baú goes to that server's own queue like a message report.
 * `minor_sexual` then moves either to the instance queue (`routeByReason`).
 *
 * The words are copied into `bau_snapshot` so the report survives the post's
 * deletion, which is the first thing an offender does.
 */
async function resolveBauSubject(
  input: CreateBauPostReportInput | CreateBauCommentReportInput,
): Promise<ResolvedSubject> {
  const target = await resolveBauReportTarget({
    reporterId: input.reporterId,
    ...(input.subjectType === "bau_post"
      ? { postId: input.postId }
      : { commentId: input.commentId }),
  });
  if (!target) {
    throw new ReportTargetNotVisibleError();
  }
  const [author, server] = await Promise.all([
    getPool().query<{
      display_name: string;
      username: string | null;
      discriminator: string | null;
    }>(`SELECT display_name, username, discriminator FROM users WHERE id = $1`, [
      target.authorId,
    ]),
    getPool().query<{ is_community: boolean }>(
      `SELECT is_community FROM servers WHERE id = $1`,
      [target.serverId],
    ),
  ]);
  const row = author.rows[0];
  if (!row || !server.rows[0]) {
    throw new ReportTargetNotVisibleError();
  }
  const community = server.rows[0].is_community;
  return {
    contextKind: community ? "none" : "server",
    serverId: community ? null : target.serverId,
    channelId: null,
    channelLabel: null,
    messageId: null,
    contentSnapshot: null,
    reportedUserId: target.authorId,
    subjectLabel: labelFor(row),
    reportedBauPostId: target.postId,
    reportedBauCommentId: target.commentId,
    bauSnapshot: target.snapshot,
  };
}

export interface CreateReportResult {
  report: Report;
  /**
   * True when an identical open report already existed and this call changed
   * nothing. The route answers 200 rather than 201, the same way blocking
   * somebody you already blocked does.
   */
  duplicate: boolean;
}

/**
 * File a report.
 *
 * Duplicate suppression is the database's job, not a check-then-insert: two
 * taps on a slow button, or two tabs, would both pass a prior SELECT and both
 * insert. The partial unique indexes turn the second one into a 23505, which is
 * caught here and answered with the row that already exists.
 */
export async function createReport(
  input: CreateReportInputs,
): Promise<CreateReportResult> {
  await assertUnderFloodCap(input.reporterId);

  const subject = routeByReason(
    input.reason,
    input.subjectType === "message"
      ? await resolveMessageSubject(input.messageId, input.reporterId)
      : input.subjectType === "server"
        ? await resolveServerSubject(input)
        : input.subjectType === "story"
          ? await resolveStorySubject(input)
          : input.subjectType === "bau_post" ||
              input.subjectType === "bau_comment"
            ? await resolveBauSubject(input)
            : await resolveUserSubject(input),
  );

  const params = [
    input.reporterId,
    input.subjectType,
    subject.contextKind,
    subject.messageId,
    subject.reportedUserId,
    subject.serverId,
    subject.channelId,
    subject.contentSnapshot,
    subject.subjectLabel,
    subject.channelLabel,
    input.reason,
    input.details?.trim() || null,
    subject.reportedServerId ?? null,
    subject.reportedStoryId ?? null,
    subject.storySnapshot ?? null,
    subject.reportedBauPostId ?? null,
    subject.reportedBauCommentId ?? null,
    subject.bauSnapshot ?? null,
  ];

  // A story report must HOLD the story's bytes, or it is accepted as though it
  // did while the sweep deletes them. Lock the row the sweep's claim locks
  // (it skips locked rows), refuse a story whose bytes are already being
  // deleted, and commit the report with the lock still held: once it lands,
  // the open report is what the sweep's hold rule sees.
  const storyLock = subject.reportedStoryId ? await getPool().connect() : null;
  let reportId: string;
  let failure: { error: unknown } | null = null;
  try {
    if (storyLock) {
      await storyLock.query("BEGIN");
      const holdable = await storyLock.query(
        `SELECT 1 FROM stories
          WHERE id = $1 AND media_delete_claimed_at IS NULL AND media_deleted_at IS NULL
          FOR UPDATE`,
        [subject.reportedStoryId],
      );
      if ((holdable.rowCount ?? 0) === 0) {
        throw new ReportTargetNotVisibleError();
      }
    }
    const inserted = await (storyLock ?? getPool()).query<{ id: string }>(
      `INSERT INTO reports (
         reporter_id, subject_type, context_kind, reported_message_id,
         reported_user_id, server_id, channel_id, content_snapshot,
         subject_label, channel_label, reason, details, reported_server_id,
         reported_story_id, story_snapshot, reported_bau_post_id,
         reported_bau_comment_id, bau_snapshot
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
                 $16, $17, $18)
       RETURNING id::text AS id`,
      params,
    );
    if (storyLock) {
      await storyLock.query("COMMIT");
    }
    reportId = inserted.rows[0]!.id;
  } catch (error) {
    if (storyLock) {
      await storyLock.query("ROLLBACK").catch(() => undefined);
    }
    failure = { error };
    reportId = "";
  } finally {
    storyLock?.release();
  }

  // After the release: both reads take their own pooled connections.
  try {
    if (failure) {
      throw failure.error;
    }
    const report = await getReport(reportId);
    if (!report) {
      throw new Error("Report vanished after being filed");
    }
    return { report, duplicate: false };
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "23505"
    ) {
      const existing = await findOpenDuplicate(input, subject);
      if (existing) {
        return { report: existing, duplicate: true };
      }
    }
    throw error;
  }
}

/**
 * The row the unique index refused to duplicate. Mirrors the index predicates
 * exactly — if these two ever disagree the caller sees a 500 instead of a
 * duplicate, which is why they sit next to each other.
 */
async function findOpenDuplicate(
  input: CreateReportInputs,
  subject: ResolvedSubject,
): Promise<Report | null> {
  const [sql, params]: [string, unknown[]] =
    input.subjectType === "message"
      ? [
          `SELECT ${REPORT_COLUMNS} FROM reports r ${REPORT_JOINS}
           WHERE r.status = 'open' AND r.reporter_id = $1
             AND r.reported_message_id = $2`,
          [input.reporterId, subject.messageId],
        ]
      : input.subjectType === "server"
        ? [
            // Mirrors `idx_reports_open_server_dedupe`. No COALESCE: both
            // columns are non-null for every row the index covers.
            `SELECT ${REPORT_COLUMNS} FROM reports r ${REPORT_JOINS}
             WHERE r.status = 'open' AND r.subject_type = 'server'
               AND r.reporter_id = $1 AND r.reported_server_id = $2`,
            [input.reporterId, subject.reportedServerId],
          ]
        : input.subjectType === "bau_post"
          ? [
              // Mirrors `idx_reports_open_bau_post_dedupe`.
              `SELECT ${REPORT_COLUMNS} FROM reports r ${REPORT_JOINS}
               WHERE r.status = 'open' AND r.subject_type = 'bau_post'
                 AND r.reporter_id = $1 AND r.reported_bau_post_id = $2`,
              [input.reporterId, subject.reportedBauPostId],
            ]
        : input.subjectType === "bau_comment"
          ? [
              // Mirrors `idx_reports_open_bau_comment_dedupe`.
              `SELECT ${REPORT_COLUMNS} FROM reports r ${REPORT_JOINS}
               WHERE r.status = 'open' AND r.subject_type = 'bau_comment'
                 AND r.reporter_id = $1 AND r.reported_bau_comment_id = $2`,
              [input.reporterId, subject.reportedBauCommentId],
            ]
        : input.subjectType === "story"
          ? [
              // Mirrors `idx_reports_open_story_dedupe`.
              `SELECT ${REPORT_COLUMNS} FROM reports r ${REPORT_JOINS}
               WHERE r.status = 'open' AND r.subject_type = 'story'
                 AND r.reporter_id = $1 AND r.reported_story_id = $2`,
              [input.reporterId, subject.reportedStoryId],
            ]
        : [
            `SELECT ${REPORT_COLUMNS} FROM reports r ${REPORT_JOINS}
             WHERE r.status = 'open' AND r.subject_type = 'user'
               AND r.reporter_id = $1 AND r.reported_user_id = $2
               AND COALESCE(r.server_id, '00000000-0000-0000-0000-000000000000'::uuid)
                 = COALESCE($3::uuid, '00000000-0000-0000-0000-000000000000'::uuid)`,
            [input.reporterId, subject.reportedUserId, subject.serverId],
          ];

  const result = await getPool().query<ReportRow>(sql, params);
  const row = result.rows[0];
  return row ? toReport(row) : null;
}

/**
 * A report nobody filed.
 *
 * The image scanner needs to reach a human, and the queue a human already reads
 * is this one. Building a second queue for machine findings would guarantee the
 * machine findings are the ones nobody looks at.
 *
 * Four things are deliberately different from `createReport`, and each is a
 * consequence of there being no reporter:
 *
 * 1. `reporter_id` IS NULL. `toReport` already renders that as a null
 *    `reporterName`, and the details string names the scanner instead. There is
 *    no account to attribute this to and inventing a system user would put a
 *    row in `users` that can be mentioned, DM'd and reported back.
 * 2. NO FLOOD CAP AND NO VISIBILITY CHECK. Both exist to constrain what one
 *    member may do to another; neither has any meaning for a scan of an object
 *    the uploader themselves put in the bucket.
 * 3. SUBJECT IS THE USER, NEVER THE MESSAGE. A rejected attachment is never
 *    attached to anything, so at the moment this fires there is no message id
 *    to point at — and a `subject_type = 'message'` row without one violates the
 *    table's own CHECK.
 * 4. DEDUPED ON (person, place), IN SQL, WITHOUT A UNIQUE INDEX. The existing
 *    `idx_reports_open_user_dedupe` cannot help: it keys on `reporter_id`, and
 *    NULLs are distinct to a unique index, so every automated report would be
 *    unique and a hundred bad uploads would be a hundred queue entries burying
 *    everything a person filed. One open ticket per uploader per place is the
 *    right granularity — the per-object evidence lives on
 *    `message_attachments.scan_*`, which is where a moderator is told to look.
 *
 * Returns whether a row was actually written, so the caller can log the
 * difference between "escalated" and "already escalated" rather than guessing.
 */
export async function createAutomatedReport(input: {
  reportedUserId: string;
  channelId: string;
  reason: ReportReason;
  details: string;
}): Promise<boolean> {
  const context = await getPool().query<{
    channel_kind: ReportContextKind;
    /** DM and group channels carry no name; `channel_label` is nullable too. */
    channel_name: string | null;
    server_id: string | null;
    display_name: string;
    username: string | null;
    discriminator: string | null;
  }>(
    `SELECT c.kind AS channel_kind, c.name AS channel_name, c.server_id,
            u.display_name, u.username, u.discriminator
     FROM channels c
     JOIN users u ON u.id = $2
     WHERE c.id = $1`,
    [input.channelId, input.reportedUserId],
  );
  const row = context.rows[0];
  if (!row) {
    return false;
  }

  // Same derivation as `resolveMessageSubject`, and it must be: the table's
  // CHECK ties `context_kind = 'server'` and a non-null `server_id` together,
  // so reading both off one row is what keeps them agreeing.
  const serverId = row.channel_kind === "server" ? row.server_id : null;

  const inserted = await getPool().query(
    `INSERT INTO reports (
       reporter_id, subject_type, context_kind, reported_user_id,
       server_id, channel_id, subject_label, channel_label, reason, details
     )
     SELECT NULL, 'user', $1, $2, $3, $4, $5, $6, $7, $8
     WHERE NOT EXISTS (
       SELECT 1 FROM reports
       WHERE status = 'open'
         AND reporter_id IS NULL
         AND subject_type = 'user'
         AND reported_user_id = $2
         AND COALESCE(server_id, '00000000-0000-0000-0000-000000000000'::uuid)
           = COALESCE($3::uuid, '00000000-0000-0000-0000-000000000000'::uuid)
     )`,
    [
      row.channel_kind,
      input.reportedUserId,
      serverId,
      input.channelId,
      labelFor(row),
      row.channel_name,
      input.reason,
      input.details,
    ],
  );
  return (inserted.rowCount ?? 0) > 0;
}

/**
 * A report nobody filed, about an upload that belongs to no channel: Baú media.
 *
 * Same four rules as `createAutomatedReport` (no reporter, no flood cap, the
 * subject is the person, one open ticket per uploader per place), with one
 * routing difference that is the reason this is a separate function: it always
 * lands in the INSTANCE queue (`context_kind = 'none'`, NULL `server_id`).
 *
 * Only staff with Manage Server can upload to a Baú, so the uploader is, by
 * construction, somebody who reads that server's own queue. Filing the scanner's
 * finding there would hand the accusation to the accused, which is the rule
 * community reports already follow (`resolveServerSubject`). `placeLabel`
 * names where it happened ("Baú · <server name>") so the instance moderator
 * is not left guessing, and is also the dedupe key: one open ticket per
 * uploader per Baú, so a finding in a second server's Baú, or a DM attachment
 * finding (context `dm`/`group`, no label), is never folded into this one.
 */
export async function createAutomatedInstanceReport(input: {
  reportedUserId: string;
  placeLabel: string;
  reason: ReportReason;
  details: string;
}): Promise<boolean> {
  const user = await getPool().query<{
    display_name: string;
    username: string | null;
    discriminator: string | null;
  }>(
    `SELECT display_name, username, discriminator FROM users WHERE id = $1`,
    [input.reportedUserId],
  );
  const row = user.rows[0];
  if (!row) {
    return false;
  }

  const inserted = await getPool().query(
    `INSERT INTO reports (
       reporter_id, subject_type, context_kind, reported_user_id,
       server_id, channel_id, subject_label, channel_label, reason, details
     )
     SELECT NULL, 'user', 'none', $1, NULL, NULL, $2, $3, $4, $5
     WHERE NOT EXISTS (
       SELECT 1 FROM reports
       WHERE status = 'open'
         AND reporter_id IS NULL
         AND subject_type = 'user'
         AND reported_user_id = $1
         AND server_id IS NULL
         AND context_kind = 'none'
         AND channel_label = $3
     )`,
    [
      input.reportedUserId,
      labelFor(row),
      input.placeLabel,
      input.reason,
      input.details,
    ],
  );
  return (inserted.rowCount ?? 0) > 0;
}

/**
 * A story report nobody filed: the scanner flagged or refused a story's image
 * or one of its video frames. The same four differences from `createReport`
 * as `createAutomatedReport` (no reporter, no flood cap, deduplicated per
 * uploader per place in SQL), with the story as the subject so the sweep
 * holds its bytes while the report is open. Deduplicated PER STORY rather
 * than per uploader: the open report is what holds a story's bytes, so a
 * second flagged story must get its own (the per-uploader flood is bounded
 * by the 20 stories a day an author can post). `minor_sexual` goes to the
 * instance queue, as it does for a person's report.
 */
export async function createAutomatedStoryReport(input: {
  storyId: string;
  reportedUserId: string;
  serverId: string | null;
  reason: ReportReason;
  details: string;
}): Promise<boolean> {
  const user = await getPool().query<{
    display_name: string;
    username: string | null;
    discriminator: string | null;
  }>(`SELECT display_name, username, discriminator FROM users WHERE id = $1`, [
    input.reportedUserId,
  ]);
  const row = user.rows[0];
  if (!row) {
    return false;
  }
  const serverId = input.reason === "minor_sexual" ? null : input.serverId;
  // Two processes judging the same story at once (a retried publish, two
  // video workers) can both pass the NOT EXISTS; the unique
  // `idx_reports_open_story_automated` keeps it to one, and the loser is a
  // duplicate, not an error.
  const inserted = await getPool()
    .query(
      `INSERT INTO reports (
         reporter_id, subject_type, context_kind, reported_user_id, server_id,
         subject_label, reason, details, reported_story_id
       )
       SELECT NULL, 'story', $1, $2, $3, $4, $5, $6, $7
       WHERE NOT EXISTS (
         SELECT 1 FROM reports
         WHERE status = 'open'
           AND reporter_id IS NULL
           AND subject_type = 'story'
           AND reported_story_id = $7
       )`,
      [
        serverId ? "server" : "none",
        input.reportedUserId,
        serverId,
        labelFor(row),
        input.reason,
        input.details,
        input.storyId,
      ],
    )
    .catch((error: unknown) => {
      if ((error as { code?: string } | null)?.code === "23505") {
        return { rowCount: 0 };
      }
      throw error;
    });
  return (inserted.rowCount ?? 0) > 0;
}

export async function getReport(id: string): Promise<Report | null> {
  const result = await getPool().query<ReportRow>(
    `SELECT ${REPORT_COLUMNS} FROM reports r ${REPORT_JOINS} WHERE r.id = $1::bigint`,
    [id],
  );
  const row = result.rows[0];
  if (!row) {
    return null;
  }
  const [report] = await withAttachments([toReport(row)]);
  return report ?? null;
}

export interface ListReportsOptions {
  /** Opaque cursor: the `id` of the oldest report already loaded. */
  before?: string;
  limit: number;
  status?: ReportStatus;
}

/** Shared tail of every list query: cursor, status filter, keyset order. */
function listConditions(
  options: ListReportsOptions,
  conditions: string[],
  params: unknown[],
): string {
  if (options.before) {
    params.push(options.before);
    conditions.push(`r.id < $${params.length}::bigint`);
  }
  if (options.status) {
    params.push(options.status);
    conditions.push(`r.status = $${params.length}`);
  }
  params.push(options.limit + 1);
  return `WHERE ${conditions.join(" AND ")}
          ORDER BY r.id DESC
          LIMIT $${params.length}`;
}

function page<Row extends ReportRow, T>(
  rows: Row[],
  limit: number,
  map: (row: Row) => T,
): { reports: T[]; hasMore: boolean } {
  return {
    reports: rows.slice(0, limit).map(map),
    hasMore: rows.length > limit,
  };
}

/** `page`, then the reported messages' attachments (metadata) in one query. */
async function pageWithAttachments<Row extends ReportRow, T extends Report>(
  rows: Row[],
  limit: number,
  map: (row: Row) => T,
): Promise<{ reports: T[]; hasMore: boolean }> {
  const { reports, hasMore } = page(rows, limit, map);
  return { reports: await withAttachments(reports), hasMore };
}

/**
 * One server's queue.
 *
 * `server_id = $1` is the entire scope, and it is safe as the entire scope only
 * because the table's CHECK constraint guarantees a conversation report can
 * never carry a server id at all. There is no second predicate to forget.
 */
export async function listServerReports(
  serverId: string,
  options: ListReportsOptions,
): Promise<{ reports: Report[]; hasMore: boolean }> {
  const params: unknown[] = [serverId];
  const tail = listConditions(options, ["r.server_id = $1"], params);
  const result = await getPool().query<ReportRow>(
    `SELECT ${REPORT_COLUMNS} FROM reports r ${REPORT_JOINS} ${tail}`,
    params,
  );
  return pageWithAttachments(result.rows, options.limit, toReport);
}

/**
 * The instance queue: every report with no server behind it — conversations,
 * and user reports filed from no particular place.
 *
 * This is the other half of the DM rule. These rows are unreachable from
 * `listServerReports` by construction, and reachable here only by an account
 * the operator named in the environment.
 */
export async function listInstanceReports(
  options: ListReportsOptions,
): Promise<{ reports: Report[]; hasMore: boolean }> {
  const params: unknown[] = [];
  const tail = listConditions(options, ["r.server_id IS NULL"], params);
  const result = await getPool().query<ReportRow>(
    `SELECT ${REPORT_COLUMNS} FROM reports r ${REPORT_JOINS} ${tail}`,
    params,
  );
  return pageWithAttachments(result.rows, options.limit, toReport);
}

interface AllReportRow extends ReportRow {
  all_server_id: string | null;
  server_name: string | null;
  scan_status: string | null;
  scan_score: number | null;
  scan_labels: string[] | null;
  scan_provider: string | null;
  scan_content_type: string | null;
  scan_still_attached: boolean | null;
}

function toAllReport(row: AllReportRow): AllReport {
  const scan: ReportScanInfo | null = row.scan_status
    ? {
        status: row.scan_status,
        score: row.scan_score,
        labels: row.scan_labels ?? [],
        provider: row.scan_provider,
        contentType: row.scan_content_type,
        stillAttached: row.scan_still_attached ?? false,
      }
    : null;
  return {
    ...toReport(row),
    serverId: row.all_server_id,
    serverName: row.server_name,
    scan,
  };
}

/**
 * Every report on the instance, server-scoped or not — the read an instance
 * moderator needs to see the thing pitfall-shaped bug reports are made of: an
 * automated hit filed into a two-member server's queue, invisible to anyone
 * outside it, while the operator dashboard's "abertas" count only ever summed
 * across every server without a screen that could open one.
 *
 * Two joins beyond `listServerReports`/`listInstanceReports`:
 *
 * 1. `servers` for the name, so a row names its server without a second
 *    round trip per report.
 * 2. A LATERAL match back to `message_attachments`, for an automated report
 *    only (`reporter_id IS NULL`). The report itself does not carry an
 *    attachment id — `createAutomatedReport` had none to give it, because a
 *    rejected upload is never attached to a message — so this recovers it
 *    from the one place it was recorded: the "attachment <uuid>" phrase
 *    `escalateScanResult` writes into `details`. `NULLIF(..., '')::uuid`
 *    resolves to NULL rather than raising when the pattern does not match
 *    (a human-filed report, or a legacy row from before that phrasing),
 *    which is what keeps the cast from failing the whole query. A Baú upload
 *    has no attachment row; `escalateCommunityHomeScan` writes "Baú upload
 *    <uuid>" instead, and the second arm of the same LATERAL reads it back
 *    from `community_home_media_uploads` ("still attached" there means a post
 *    holds it).
 */
export async function listAllReports(
  options: ListReportsOptions,
): Promise<{ reports: AllReport[]; hasMore: boolean }> {
  const params: unknown[] = [];
  const tail = listConditions(options, ["TRUE"], params);
  const result = await getPool().query<AllReportRow>(
    `SELECT ${REPORT_COLUMNS}, r.server_id::text AS all_server_id,
            srv.name AS server_name,
            COALESCE(ma.scan_status, st.scan_status) AS scan_status,
            COALESCE(ma.scan_score, st.scan_score) AS scan_score,
            COALESCE(ma.scan_labels, st.scan_labels) AS scan_labels,
            COALESCE(ma.scan_provider, st.scan_provider) AS scan_provider,
            COALESCE(ma.content_type, st.media_content_type) AS scan_content_type,
            CASE WHEN st.id IS NOT NULL
                 THEN st.status = 'live' AND st.expires_at > now()
                 ELSE ma.attached END AS scan_still_attached
     FROM reports r
     ${REPORT_JOINS}
     LEFT JOIN servers srv ON srv.id = r.server_id
     LEFT JOIN LATERAL (
       SELECT scan_status, scan_score, scan_labels, scan_provider,
              content_type, (message_id IS NOT NULL) AS attached
       FROM message_attachments
       WHERE r.reporter_id IS NULL
         AND id = NULLIF(
               substring(r.details FROM 'attachment ([0-9a-f-]{36})'),
               ''
             )::uuid
       UNION ALL
       SELECT scan_status, scan_score, scan_labels, scan_provider,
              content_type, (claimed_post_id IS NOT NULL) AS attached
       FROM community_home_media_uploads
       WHERE r.reporter_id IS NULL
         AND id = NULLIF(
               substring(r.details FROM 'Baú upload ([0-9a-f-]{36})'),
               ''
             )::uuid
       LIMIT 1
     ) ma ON TRUE
     LEFT JOIN stories st
       ON r.reporter_id IS NULL AND r.subject_type = 'story'
      AND st.id = r.reported_story_id AND st.scan_status <> 'unscanned'
     ${tail}`,
    params,
  );
  return pageWithAttachments(result.rows, options.limit, toAllReport);
}

/** What the reporter filed, in the narrow shape they are allowed to see. */
export async function listReportsByReporter(
  reporterId: string,
  options: ListReportsOptions,
): Promise<{ reports: ReportSummary[]; hasMore: boolean }> {
  const params: unknown[] = [reporterId];
  const tail = listConditions(
    options,
    ["r.reporter_id = $1", "r.escalated_from IS NULL"],
    params,
  );
  const result = await getPool().query<ReportRow>(
    `SELECT ${REPORT_COLUMNS} FROM reports r ${REPORT_JOINS} ${tail}`,
    params,
  );
  return page(result.rows, options.limit, toReportSummary);
}

/**
 * Just enough of a report for the route to decide who may act on it, without
 * handing the caller anything before they have been authorized.
 *
 * Returned as `serverId | null` because that *is* the authorization question:
 * a server id means "a manager of that server", and null means "an instance
 * moderator". There is no third answer, and no role can turn one into the
 * other.
 */
export async function getReportScope(
  id: string,
): Promise<{ serverId: string | null; status: ReportStatus } | null> {
  const result = await getPool().query<{
    server_id: string | null;
    status: ReportStatus;
  }>(`SELECT server_id, status FROM reports WHERE id = $1::bigint`, [id]);
  const row = result.rows[0];
  return row ? { serverId: row.server_id, status: row.status } : null;
}

/**
 * What the attachment reveal route needs to know about a report, and no more:
 * the message it is about and whether it is still inside the window in which a
 * moderator may look at that message's files (open, or resolved within
 * `windowDays`). One narrow read, so the route does not pay for the whole card.
 */
export async function getReportRevealTarget(
  id: string,
  windowDays: number,
): Promise<{ messageId: string; inWindow: boolean } | null> {
  const result = await getPool().query<{
    message_id: string | null;
    in_window: boolean;
  }>(
    `SELECT reported_message_id::text AS message_id,
            (status = 'open'
             OR resolved_at > NOW() - ($2::int * INTERVAL '1 day')) AS in_window
     FROM reports
     WHERE id = $1::bigint AND subject_type = 'message'`,
    [id, windowDays],
  );
  const row = result.rows[0];
  if (!row?.message_id) {
    return null;
  }
  return { messageId: row.message_id, inWindow: row.in_window };
}

/**
 * Close a report.
 *
 * `AND status = 'open'` is what makes this idempotent under two moderators
 * clicking at once: the second update matches nothing and the route answers
 * 409 rather than silently overwriting the first one's note and name. Nothing
 * reopens a report — a recurrence is a new report, which is also what makes
 * "this is the third time" visible in the queue.
 *
 * SECOND LOOK. `secondLook` is true when the closer is NOT an instance
 * moderator (the route knows: a server's owner or staff). A user-filed report
 * from a server's queue then leaves a copy in the instance queue, in the same
 * statement as the close, so that "the pqp team reviews every report within 24
 * hours" does not depend on a server owner leaving the report open. One
 * statement, so there is no state where the original is closed and the copy
 * is missing; `status = 'open'` above means only the closer that wins writes
 * it, and the unique index on `escalated_from` makes a repeat a no-op anyway.
 * The copy keeps `created_at`, so the 24 hour clock does not restart, and
 * says in `details` what the server staff decided. It carries no `server_id`,
 * so the server's own queue is exactly what it was.
 */
export async function resolveReport(
  id: string,
  resolverId: string,
  status: ReportResolution,
  note?: string | null,
  options: { secondLook?: boolean } = {},
): Promise<Report | null> {
  const result = await getPool().query<{ id: string }>(
    `WITH closed AS (
       UPDATE reports
          SET status = $2, resolved_by = $3, resolved_at = NOW(),
              resolution_note = $4
        WHERE id = $1::bigint AND status = 'open'
        RETURNING *
     ),
     second_look AS (
       INSERT INTO reports (
         reporter_id, subject_type, context_kind, reported_message_id,
         reported_user_id, server_id, channel_id, content_snapshot,
         subject_label, channel_label, reason, details, reported_server_id,
         reported_story_id, story_snapshot, reported_bau_post_id,
         reported_bau_comment_id, bau_snapshot, created_at, escalated_from
       )
       SELECT c.reporter_id, c.subject_type, 'none', c.reported_message_id,
              c.reported_user_id, NULL, c.channel_id, c.content_snapshot,
              c.subject_label, c.channel_label, c.reason,
              concat_ws(E'\n\n', c.details,
                format('[Second look: server staff closed report #%s as %s.]',
                       c.id, c.status)),
              c.reported_server_id, c.reported_story_id, c.story_snapshot,
              c.reported_bau_post_id, c.reported_bau_comment_id,
              c.bau_snapshot, c.created_at, c.id
         FROM closed c
        WHERE $5::boolean
          AND c.server_id IS NOT NULL
          AND c.reporter_id IS NOT NULL
          AND c.escalated_from IS NULL
       ON CONFLICT DO NOTHING
     )
     SELECT id::text AS id FROM closed`,
    [id, status, resolverId, note?.trim() || null, options.secondLook === true],
  );
  const row = result.rows[0];
  return row ? getReport(row.id) : null;
}

/**
 * Whether this account may read and resolve the instance queue.
 *
 * DELIBERATELY NOT A SERVER ROLE, AND DELIBERATELY NOT A DATABASE FLAG ANY
 * IN-APP ACTION CAN GRANT. The instance queue holds reported direct-message
 * content, so the only acceptable way to enter it is a decision the operator of
 * the deployment makes outside the app — the same trust level as holding the
 * `DATABASE_URL`. Clerk ids rather than pqp user ids because a Clerk id is
 * knowable from the dashboard before the account has ever signed in here, while
 * a pqp uuid only exists after it has.
 *
 * With the variable unset there are no instance moderators at all, which is the
 * safe default and the one a self-hosted family instance wants: reports about
 * conversations are still *recorded* (they are evidence, and the reporter is
 * told they were received), they are simply not readable through the API by
 * anybody. `.env.example` is where an operator is told to set this.
 *
 * Read per call rather than at module load so a deployment can change it with a
 * restart and so tests can set it without import-order games.
 */
export function isInstanceModerator(user: Pick<DbUser, "clerk_id">): boolean {
  const configured = (process.env.INSTANCE_MODERATOR_CLERK_IDS ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  return configured.includes(user.clerk_id);
}

/**
 * Drop resolved reports past their retention window.
 *
 * Reports hold copied user content — a reported message body that may since
 * have been deleted everywhere else — so unlike the audit log this is not only
 * about disk. A closed report has done its job; keeping the copy indefinitely
 * turns the moderation queue into a permanent archive of the worst things
 * anybody ever said, which is not a thing this product should own. Open reports
 * are never touched however old they are: an unread queue is a moderation
 * failure, not a retention event.
 */
export async function pruneResolvedReports(retentionDays = 90): Promise<number> {
  const result = await getPool().query(
    `DELETE FROM reports
     WHERE status <> 'open'
       AND resolved_at < NOW() - ($1 || ' days')::interval`,
    [retentionDays],
  );
  return result.rowCount ?? 0;
}
