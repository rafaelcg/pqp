import { randomUUID } from "node:crypto";
import { extname } from "node:path";
import {
  DEFAULT_MAX_ATTACHMENT_BYTES,
  isGifMediaUrl,
  isImageContentType,
  MAX_ATTACHMENTS_PER_MESSAGE,
  noteByteBudget,
  voiceTranscriptionPrefs,
  type Attachment,
  type AttachmentContentType,
  type CreateVoiceNote,
  type NoteTranscriptStatus,
  type VoiceNote,
} from "@pqp/shared";
import type { PoolClient } from "pg";
import { getPool } from "../db.js";
import { isEnabled } from "../lib/flags.js";
import { logEvent } from "../lib/log.js";
import { getPreferences } from "./preferences.js";
import {
  copyObject,
  deleteObject,
  headObject,
  isStorageConfigured,
  presignGet,
  presignPut,
} from "../lib/s3.js";
import { stablePrivateRead } from "../lib/stable-image-read.js";
import {
  isContentScanConfigured,
  SCAN_URL_TTL_SECONDS,
  scanAllowsAttachment,
  scanImage,
  scanReportReason,
  quarantineDays,
  type ScanResult,
} from "./content-scan.js";
import { createAutomatedReport } from "./reports.js";
import { isChannelMember } from "./users.js";
import { overlayListens } from "./voice-note-listens.js";
import {
  ATTACHMENT_VOICE_JOIN,
  assertVoiceNoteMintAllowed,
  isNoteAttachment,
} from "./voice-notes.js";

/**
 * Message attachments: mint an upload URL, claim the resulting row onto a
 * message, hand out read URLs, sweep whatever was never claimed.
 *
 * The database is the index and the bucket holds the bytes, which means the
 * two can disagree — a row whose object was never uploaded, an object whose
 * row was swept. Every path here is written so that disagreement resolves the
 * safe way: an attachment nobody can prove exists is simply not attached.
 */

/** A row of `message_attachments`, as node-postgres returns it. */
export interface DbAttachment {
  id: string;
  message_id: string | null;
  channel_id: string;
  uploader_id: string;
  /** Null exactly when `remote_url` is set — bytes we hold vs bytes we link. */
  storage_key: string | null;
  /** Null exactly when `storage_key` is set. Bytes on somebody else's host. */
  remote_url: string | null;
  filename: string;
  content_type: string;
  /** BIGINT: node-postgres hands int8 back as a string, never a number. */
  byte_size: string;
  width: number | null;
  height: number | null;
  /** SMALLINT: the sender's ordering, 0 for anything claimed before it existed. */
  position: number;
  created_at: Date;
  /**
   * From `message_attachment_voice`, present on reads that join it (every
   * SELECT here does) and null when the row is not a voice note. A RETURNING
   * cannot join, so a row fresh from an UPDATE leaves these undefined.
   */
  voice_duration_ms?: number | null;
  voice_waveform?: string | null;
  /** The sender's consent to transcription, copied at mint. */
  voice_transcribe_allowed?: boolean | null;
  voice_transcript_status?: NoteTranscriptStatus | null;
  voice_transcript_text?: string | null;
  voice_transcript_language?: string | null;
  /** The AAC copy. The key is reserved before the upload; the type is set after it. */
  voice_playback_key?: string | null;
  voice_playback_content_type?: string | null;
  /**
   * The note's channel's server, null for a conversation (and for a row that
   * is not a note). Read so the transcription flag can be answered per
   * server without a second query.
   */
  voice_server_id?: string | null;
}

/** Every `voice_*` field, for carrying them across a RETURNING. */
const VOICE_FIELDS = [
  "voice_duration_ms",
  "voice_waveform",
  "voice_transcribe_allowed",
  "voice_transcript_status",
  "voice_transcript_text",
  "voice_transcript_language",
  "voice_playback_key",
  "voice_playback_content_type",
  "voice_server_id",
] as const satisfies readonly (keyof DbAttachment)[];

/**
 * Alias-qualified, and every query below aliases the table `a`. The claim
 * joins against an `UNNEST(...) AS claim(id, ...)`, where a bare `id` in the
 * RETURNING list is ambiguous and fails at runtime.
 */
const ATTACHMENT_COLUMNS = `a.id, a.message_id, a.channel_id, a.uploader_id,
       a.storage_key, a.remote_url, a.filename, a.content_type, a.byte_size,
       a.width, a.height, a.position, a.created_at`;

/**
 * The voice note side row, for every SELECT that hands an attachment on. A
 * LEFT JOIN on its primary key: one index probe per row, and nothing at all
 * changes for an attachment that is not a note.
 */
const VOICE_COLUMNS = `v.duration_ms AS voice_duration_ms, v.waveform AS voice_waveform,
       v.transcribe_allowed AS voice_transcribe_allowed,
       v.transcript_status AS voice_transcript_status,
       v.transcript_text AS voice_transcript_text,
       v.transcript_language AS voice_transcript_language,
       v.playback_key AS voice_playback_key,
       v.playback_content_type AS voice_playback_content_type,
       CASE WHEN v.attachment_id IS NULL THEN NULL
            ELSE (SELECT vc.server_id FROM channels vc WHERE vc.id = a.channel_id)
       END AS voice_server_id`;
const VOICE_JOIN = ATTACHMENT_VOICE_JOIN;

/**
 * Upload URL lifetime. Long enough for a phone on bad signal to finish 10 MiB,
 * short enough that a URL leaked out of a browser's network log is not a
 * standing write grant on the bucket.
 */
const UPLOAD_URL_TTL_SECONDS = 15 * 60;

/** Read URL lifetime when `ATTACHMENT_URL_TTL_SECONDS` says nothing. */
const DEFAULT_URL_TTL_SECONDS = 12 * 60 * 60;

/**
 * How long an unclaimed row is given to become part of a message. Anything
 * older was abandoned: the composer was closed, the tab crashed, the send
 * failed. An hour is far past any upload and far short of a bill.
 */
const ORPHAN_GRACE = "1 hour";

/** Rows per sweep. Bounded so one run cannot hold a connection for minutes. */
const SWEEP_BATCH = 200;

/** One entry per sent file, so this has to outrun an hour of sending. */
const PINNED_SWEEP_BATCH = 5_000;

/** Mirrors `isGifSearchConfigured`: no storage, no feature, no attach button. */
export function isAttachmentsConfigured(): boolean {
  return isStorageConfigured();
}

function positiveIntFromEnv(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

/**
 * The deployment's cap, which can only ever lower the shared ceiling — raising
 * `MAX_ATTACHMENT_BYTES` past it does nothing, because `createAttachmentSchema`
 * rejects the mint request before this is consulted. Clamping here keeps the
 * number the server enforces and the number it would advertise identical.
 */
export function maxAttachmentBytes(): number {
  return Math.min(
    positiveIntFromEnv("MAX_ATTACHMENT_BYTES", DEFAULT_MAX_ATTACHMENT_BYTES),
    DEFAULT_MAX_ATTACHMENT_BYTES,
  );
}

export function attachmentUrlTtlSeconds(): number {
  return positiveIntFromEnv(
    "ATTACHMENT_URL_TTL_SECONDS",
    DEFAULT_URL_TTL_SECONDS,
  );
}

/** The caller answers 413; the service refuses to mint regardless. */
export class AttachmentTooLargeError extends Error {
  constructor(public readonly limit: number) {
    super(`Attachment exceeds the ${limit} byte limit`);
    this.name = "AttachmentTooLargeError";
  }
}

/**
 * Extension per content type, never per filename.
 *
 * A `Record` keyed on the allowlist so widening `ATTACHMENT_MIME_ALLOWLIST`
 * fails to compile until a suffix is chosen for it. The user's filename is
 * display text and only ever that — deriving the key's extension from it would
 * let `evil.html` be stored, and then served, as a document from the bucket's
 * own origin.
 */
const EXTENSION_BY_CONTENT_TYPE: Record<AttachmentContentType, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/avif": ".avif",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "audio/mpeg": ".mp3",
  "audio/ogg": ".ogg",
  "audio/wav": ".wav",
  "audio/mp4": ".m4a",
  "audio/webm": ".webm",
  "application/pdf": ".pdf",
  "text/plain": ".txt",
};

/**
 * Generated here and never accepted from the client. A client-chosen key is a
 * client-chosen overwrite: whoever picks `channel/avatar.png` twice replaces
 * somebody else's object, and the presigned PUT would sign it happily.
 */
function storageKey(
  channelId: string,
  contentType: AttachmentContentType,
): string {
  return `${channelId}/${randomUUID()}${EXTENSION_BY_CONTENT_TYPE[contentType]}`;
}

export interface CreatePendingAttachmentInput {
  channelId: string;
  uploaderId: string;
  filename: string;
  contentType: AttachmentContentType;
  byteSize: number;
  /**
   * Display-only hints, already bounded by `createAttachmentSchema`. Nothing
   * server-side reads them: they exist so a message can reserve the right box
   * before the image arrives, and a client that lies mis-sizes its own
   * placeholder.
   */
  width?: number | null;
  height?: number | null;
  /**
   * Present for a voice note, already bounded by `createAttachmentSchema`.
   * The flag and the byte budget are checked here, before anything is signed.
   */
  voice?: CreateVoiceNote | null;
}

export interface PendingAttachment {
  attachment: DbAttachment;
  uploadUrl: string;
  /** ISO 8601, matching `createAttachmentResponseSchema`. */
  expiresAt: string;
}

/**
 * Reserve a row and hand back somewhere to put the bytes.
 *
 * The row lands with `message_id NULL` and stays invisible until a message
 * claims it, so an upload that is never sent costs one row the sweeper will
 * collect. `byteSize` is recorded as the client stated it and overwritten with
 * the truth at claim time — but it is also signed into the upload URL, so the
 * bucket refuses a body of any other length and the claimed size can no longer
 * be a fiction the bucket pays for.
 */
export async function createPendingAttachment(
  input: CreatePendingAttachmentInput,
): Promise<PendingAttachment> {
  const limit = maxAttachmentBytes();
  if (input.byteSize > limit) {
    throw new AttachmentTooLargeError(limit);
  }
  const voice = input.voice ?? null;
  if (voice) {
    await assertVoiceNoteMintAllowed(input.channelId, {
      contentType: input.contentType,
      byteSize: input.byteSize,
      durationMs: voice.durationMs,
    });
  }

  const key = storageKey(input.channelId, input.contentType);
  const values = [
    input.channelId,
    input.uploaderId,
    key,
    input.filename,
    input.contentType,
    input.byteSize,
    input.width ?? null,
    input.height ?? null,
  ];
  // A note's side row is written in the same statement as the attachment, so
  // there is never an attachment that was minted as a note and reads as a
  // plain file. `transcribe_allowed` is the sender's `voiceTranscription.mine`
  // AS IT IS NOW (on unless they turned it off): consent is fixed per note at
  // mint, so changing the setting later never reaches back into notes sent.
  const transcribeAllowed = voice
    ? voiceTranscriptionPrefs(await getPreferences(input.uploaderId)).mine
    : true;
  const result = voice
    ? await getPool().query<DbAttachment>(
        `WITH a AS (
           INSERT INTO message_attachments
             (channel_id, uploader_id, storage_key, filename, content_type,
              byte_size, width, height)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           RETURNING *
         ), v AS (
           INSERT INTO message_attachment_voice
             (attachment_id, duration_ms, waveform, transcribe_allowed)
           SELECT id, $9, $10, $11 FROM a
           RETURNING *
         )
         SELECT ${ATTACHMENT_COLUMNS}, ${VOICE_COLUMNS} FROM a, v`,
        [...values, voice.durationMs, voice.waveform, transcribeAllowed],
      )
    : await getPool().query<DbAttachment>(
        `INSERT INTO message_attachments AS a
           (channel_id, uploader_id, storage_key, filename, content_type, byte_size,
            width, height)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING ${ATTACHMENT_COLUMNS}`,
        values,
      );

  return {
    attachment: result.rows[0]!,
    uploadUrl: presignPut(
      key,
      input.contentType,
      input.byteSize,
      UPLOAD_URL_TTL_SECONDS,
    ),
    expiresAt: new Date(
      Date.now() + UPLOAD_URL_TTL_SECONDS * 1000,
    ).toISOString(),
  };
}

export interface CreateRemoteAttachmentInput {
  channelId: string;
  uploaderId: string;
  url: string;
  filename: string;
  contentType: string;
  width?: number | null;
  height?: number | null;
}

export class UnsupportedRemoteHostError extends Error {
  constructor() {
    super("That link is not a supported GIF host");
    this.name = "UnsupportedRemoteHostError";
  }
}

/**
 * Stage an attachment whose bytes stay on somebody else's host.
 *
 * The host allowlist is the whole security boundary here and it is applied
 * server-side, not merely mirrored from the client: without it this is an
 * endpoint that renders an arbitrary attacker-chosen URL as an image inside a
 * private channel, which leaks a viewer's IP to that host and makes every
 * message a request the sender controls.
 *
 * `byte_size` is 0 rather than a probe. We do not hold these bytes, the size
 * cap is about our own storage bill, and a HEAD against a third party on the
 * send path would put their latency inside our message write.
 */
export async function createRemoteAttachment(
  input: CreateRemoteAttachmentInput,
): Promise<DbAttachment> {
  if (!isGifMediaUrl(input.url)) {
    throw new UnsupportedRemoteHostError();
  }

  const result = await getPool().query<DbAttachment>(
    `INSERT INTO message_attachments AS a
       (channel_id, uploader_id, remote_url, filename, content_type, byte_size,
        width, height)
     VALUES ($1, $2, $3, $4, $5, 0, $6, $7)
     RETURNING ${ATTACHMENT_COLUMNS}`,
    [
      input.channelId,
      input.uploaderId,
      input.url,
      input.filename,
      input.contentType,
      input.width ?? null,
      input.height ?? null,
    ],
  );
  return result.rows[0]!;
}

/**
 * What the object store says is there, or null when it cannot be trusted.
 *
 * A HEAD that fails for any reason — gone, unreachable, the wrong type, bigger
 * than the cap — drops the attachment. The upload URL signs `Content-Length`
 * as well as `Content-Type`, so this is not the only thing standing between a
 * client's claim and the bucket; it is still the only thing that tells "never
 * uploaded" apart from "uploaded", still catches an object stored as something
 * other than what was signed, and still covers an S3-compatible store that
 * ignores a signed length.
 */
async function verifyUpload(row: DbAttachment): Promise<number | null> {
  // Nothing was uploaded, so there is nothing to verify: the row points at a
  // host we do not control. What stands in for this check is the host
  // allowlist applied when the row was created — the only URLs that reach here
  // are ones `isGifMediaUrl` already accepted. HEADing a third party on the
  // send path would also put their latency inside our message write.
  if (row.remote_url) {
    return Number(row.byte_size);
  }

  // Bytes we were meant to hold, on a deployment that cannot reach the store.
  // Unverifiable is indistinguishable from absent here, and attaching a row
  // whose object may not exist would render a permanently broken tile.
  if (!isStorageConfigured()) {
    return null;
  }

  let head;
  try {
    head = await headObject(row.storage_key!);
  } catch (error) {
    console.error(
      `[attachments] HEAD failed for ${row.storage_key}:`,
      error instanceof Error ? error.message : error,
    );
    return null;
  }

  if (!head) {
    return null;
  }
  if (head.contentLength <= 0 || head.contentLength > maxAttachmentBytes()) {
    return null;
  }
  // The stored type is what the presigned PUT signed, so a mismatch means the
  // object under this key is not the object this row describes.
  if (head.contentType !== row.content_type) {
    return null;
  }
  // A note's budget again, against the measured length, for a store that
  // ignores the signed `Content-Length`.
  if (
    isNoteAttachment(row) &&
    head.contentLength > noteByteBudget(row.voice_duration_ms!)
  ) {
    return null;
  }
  return head.contentLength;
}

/**
 * Hand the scanner somewhere to fetch the object, and never the object.
 *
 * A stored row gets a presigned GET good for two minutes; a remote row — a
 * GIF on somebody else's host — is already a public URL and is passed through.
 * Remote rows are scanned too: the host allowlist proves the bytes came from
 * an allowlisted GIF host, which says nothing at all about what is in them.
 *
 * Returns `unscanned` with no provider when scanning is off, which is the
 * honest default and the one every existing deployment is in.
 */
async function scanAttachment(row: DbAttachment): Promise<ScanResult> {
  if (!isContentScanConfigured()) {
    return {
      status: "unscanned",
      provider: null,
      score: null,
      labels: [],
      illegal: false,
    };
  }

  const imageUrl = row.remote_url
    ? row.remote_url
    : presignGet(row.storage_key!, { ttlSeconds: SCAN_URL_TTL_SECONDS });

  return scanImage({ imageUrl, contentType: row.content_type });
}

/**
 * Write the verdict onto the row, and quarantine it if it was refused.
 *
 * Deliberately a separate statement on the pool rather than something folded
 * into the claim: the claim runs inside the message's transaction, this runs
 * before it, and a rejected attachment is never claimed at all — so there is no
 * transaction it could ride along in.
 *
 * `quarantined_at` is what takes a rejected row out of the orphan sweeper's
 * reach. Without it the row and its object are deleted within the hour, which
 * destroys the only record that the upload happened at the exact moment the
 * operator is being told to look at it.
 */
async function recordScanResult(
  row: DbAttachment,
  result: ScanResult,
): Promise<void> {
  if (result.status === "unscanned") {
    return;
  }

  await getPool().query(
    `UPDATE message_attachments
     SET scan_status = $2, scan_provider = $3, scan_score = $4,
         scan_labels = $5::jsonb, scanned_at = NOW(),
         quarantined_at = CASE WHEN $6 THEN NOW() ELSE quarantined_at END
     WHERE id = $1`,
    [
      row.id,
      result.status,
      result.provider,
      result.score,
      JSON.stringify(result.labels),
      result.status === "rejected",
    ],
  );
}

/**
 * Everything that happens because of a verdict, other than dropping the file.
 *
 * Fire-and-forget from the caller's point of view — a moderation queue write
 * must not be able to fail a message send, and must not add its latency to one.
 * Errors are logged and swallowed for the same reason.
 */
async function escalateScanResult(
  row: DbAttachment,
  result: ScanResult,
): Promise<void> {
  if (result.status !== "rejected" && result.status !== "flagged") {
    return;
  }

  // Deliberately shouty, deliberately distinct, and deliberately not a metric.
  // A hit here is the one event on this platform that has a legal clock running
  // on it: under OSA 2023 s.66 a UK provider must report detected CSEA content
  // to the NCA, and the operator cannot do that from a dashboard they never
  // look at. `docs/CONTENT_SAFETY.md` carries the runbook this line points at.
  if (result.illegal) {
    console.error(
      `[content-safety] ILLEGAL-CONTENT MATCH — attachment ${row.id}, uploader ` +
        `${row.uploader_id}, provider ${result.provider}, labels ` +
        `${result.labels.join(",")}. Object retained under quarantine and NOT ` +
        `deleted. See docs/CONTENT_SAFETY.md before touching it.`,
    );
  }

  const reason = scanReportReason(result.labels);

  try {
    await createAutomatedReport({
      reportedUserId: row.uploader_id,
      channelId: row.channel_id,
      reason,
      details:
        `Automated image scan (${result.provider}) returned ` +
        `${result.status} for attachment ${row.id}: ` +
        `${result.labels.join(", ") || "no labels"} ` +
        `(score ${result.score ?? "n/a"}). ` +
        (result.status === "rejected"
          ? "The file was refused and never posted; it is held in quarantine."
          : "The file was posted and is visible."),
    });
  } catch (error) {
    console.error(
      `[content-safety] could not file a report for ${row.id}:`,
      error,
    );
  }
}

/** A copy made at send lives here; see `pinUpload`. */
function pinnedPrefix(channelId: string): string {
  return `${channelId}/sent/`;
}

const pinCounters = { copied: 0, refused: 0, totalMs: 0, maxMs: 0 };

/** `attachmentPin` on `GET /api/admin/metrics`, for this process since it started. */
export function attachmentPinMetrics() {
  return { ...pinCounters };
}

/**
 * Point the row at a copy of the upload before anything judges it.
 *
 * The upload URL stays good for its whole TTL, so what was checked at send
 * could be replaced afterwards. No upload URL was ever signed for the copy.
 *
 * The row moves only once the copy is there, so stopping at any point leaves
 * it naming an object that exists and the send can be tried again. The copy's
 * key is written to `attachment_upload_cleanup` first and taken off it by the
 * move, so a copy nobody ended up using is deleted like any other leftover.
 * Null means refused: the copy failed, or another send of this file won.
 */
async function pinUpload(row: DbAttachment): Promise<DbAttachment | null> {
  const from = row.storage_key;
  if (!from || !isStorageConfigured() || from.startsWith(pinnedPrefix(row.channel_id))) {
    return row;
  }
  // New each time, so no key is ever written twice.
  const key = pinnedPrefix(row.channel_id) + randomUUID() + extname(from);
  const startedAt = Date.now();
  try {
    await getPool().query(
      `INSERT INTO attachment_upload_cleanup (object_key, delete_after)
       VALUES ($1, NOW() + INTERVAL '${ORPHAN_GRACE}')`,
      [key],
    );
    await copyObject(from, key);
  } catch (error) {
    pinCounters.refused += 1;
    logEvent("attachments.pinFailed", {
      attachmentId: row.id,
      ms: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
  const ms = Date.now() - startedAt;
  pinCounters.copied += 1;
  pinCounters.totalMs += ms;
  pinCounters.maxMs = Math.max(pinCounters.maxMs, ms);
  const moved = await getPool().query(
    `WITH moved AS (
       UPDATE message_attachments SET storage_key = $3
        WHERE id = $1 AND storage_key = $2 AND message_id IS NULL
        RETURNING id
     ), used AS (
       DELETE FROM attachment_upload_cleanup
        WHERE object_key = $3 AND EXISTS (SELECT 1 FROM moved)
     )
     INSERT INTO attachment_upload_cleanup (object_key, delete_after)
     SELECT $2, NOW() + INTERVAL '${ORPHAN_GRACE}' FROM moved
     ON CONFLICT (object_key) DO UPDATE SET delete_after = EXCLUDED.delete_after`,
    [row.id, from, key],
  );
  return moved.rowCount ? { ...row, storage_key: key } : null;
}

/**
 * Delete the uploads that were copied at send, and the copies no row took. Not done at the send itself: an
 * upload URL still good then could put the object back with nothing naming it.
 * A key some row still names is left to that row.
 */
export async function sweepPinnedUploads(): Promise<number> {
  if (!isStorageConfigured()) {
    return 0;
  }
  const due = await getPool().query<{ object_key: string; in_use: boolean }>(
    `SELECT u.object_key,
            EXISTS (SELECT 1 FROM message_attachments a
                     WHERE a.storage_key = u.object_key) AS in_use
       FROM attachment_upload_cleanup u
      WHERE u.delete_after < NOW()
      ORDER BY u.delete_after ASC
      LIMIT ${PINNED_SWEEP_BATCH}`,
  );
  const done: string[] = [];
  for (let at = 0; at < due.rows.length; at += 20) {
    await Promise.all(
      due.rows.slice(at, at + 20).map(async (row) => {
        try {
          if (!row.in_use) {
            await deleteObject(row.object_key);
          }
          done.push(row.object_key);
        } catch (error) {
          // The entry stays, at the back of the queue, for the next sweep.
          console.error(
            `[attachments] could not delete ${row.object_key}:`,
            error instanceof Error ? error.message : error,
          );
        }
      }),
    );
  }
  await getPool().query(
    `WITH retry AS (
       UPDATE attachment_upload_cleanup SET delete_after = NOW()
        WHERE object_key = ANY($2::text[])
     )
     DELETE FROM attachment_upload_cleanup WHERE object_key = ANY($1::text[])`,
    [done, due.rows.map((row) => row.object_key).filter((key) => !done.includes(key))],
  );
  return done.length;
}

/** A row that exists, belongs to the sender, and has bytes behind it. */
export interface VerifiedAttachment {
  row: DbAttachment;
  /** Measured by HEAD, not claimed by the client. */
  byteSize: number;
  /** Index in the sender's list; becomes `position` on the claim. */
  position: number;
}

/**
 * Find the sender's unclaimed rows and confirm the bytes are really there.
 *
 * Deliberately outside any transaction, because every entry here costs an HTTP
 * HEAD with a ten second timeout. Held inside one, a bucket that blackholes
 * packets — as opposed to refusing fast — parks a pooled connection
 * idle-in-transaction for that whole timeout; ten concurrent image sends drain
 * `PG_POOL_MAX` and every unrelated query in the process, down to the
 * `isChannelMember` check on each inbound WS frame, queues behind them. A
 * storage outage would become a total API outage.
 *
 * What that gives up is that the object cannot change between the HEAD and the
 * COMMIT — which was never true anyway, since the presigned PUT stays valid for
 * its own TTL, and which signing `Content-Length` bounds to swapping in a body
 * of identical size. The `attachment_pin_copy` flag closes that: see
 * `pinUpload`.
 *
 * This is also where image scanning happens, and for the same three reasons
 * spelled out in `content-scan.ts`: no transaction is open, the attachment has
 * never been visible to anybody, and "the check said no" is already a defined
 * outcome here. An attachment refused by the scanner is dropped exactly like
 * one whose object was never uploaded — the sender loses the file, not the
 * message.
 */
export async function verifyPendingAttachments(
  channelId: string,
  uploaderId: string,
  attachmentIds: string[],
): Promise<VerifiedAttachment[]> {
  return (await verifyPendingAttachmentsWithNotes(channelId, uploaderId, attachmentIds))
    .verified;
}

/**
 * `verifyPendingAttachments`, plus how many of the sender's pending rows were
 * notes BEFORE verification dropped any, which is what the claim rule in
 * `noteShapeAllowed` has to count (a note whose upload failed is still a note
 * the sender asked to send).
 */
export async function verifyPendingAttachmentsWithNotes(
  channelId: string,
  uploaderId: string,
  attachmentIds: string[],
): Promise<{ verified: VerifiedAttachment[]; requestedNotes: number }> {
  const requested = attachmentIds.slice(0, MAX_ATTACHMENTS_PER_MESSAGE);
  // Not gated on storage: a remote row never touched the bucket, and gating
  // here dropped every staged GIF on a deployment with S3 off — which is the
  // deployment shape GIFs actually run on. Rows that DO need the bucket are
  // dropped one at a time by `verifyUpload` below.
  if (requested.length === 0) {
    return { verified: [], requestedNotes: 0 };
  }

  const candidates = await getPool().query<DbAttachment & { server_id: string | null }>(
    `SELECT ${ATTACHMENT_COLUMNS}, ${VOICE_COLUMNS},
            (SELECT c.server_id FROM channels c WHERE c.id = a.channel_id) AS server_id
     FROM message_attachments a
     ${VOICE_JOIN}
     WHERE a.id = ANY($1::uuid[])
       AND a.uploader_id = $2
       AND a.channel_id = $3
       AND a.message_id IS NULL`,
    [requested, uploaderId, channelId],
  );
  if (candidates.rows.length === 0) {
    return { verified: [], requestedNotes: 0 };
  }
  const requestedNotes = candidates.rows.filter(isNoteAttachment).length;

  const position = new Map(requested.map((id, index) => [id, index]));
  const verified = await Promise.all(
    candidates.rows.map(async (candidate) => {
      const row = isEnabled("attachment_pin_copy", { serverId: candidate.server_id })
        ? await pinUpload(candidate)
        : candidate;
      if (!row) {
        return { row: candidate, byteSize: null, position: 0 };
      }
      // Concurrently, because they are two independent round trips to two
      // different places and running them in series would put the scanner's
      // whole timeout budget behind the bucket's. Neither can settle the
      // question alone: an object that HEADs perfectly can still be refused,
      // and a scan says nothing about whether the bytes are the ones we signed.
      const [byteSize, scan] = await Promise.all([
        verifyUpload(row),
        scanAttachment(row),
      ]);

      // Recorded even when the HEAD already failed, and recorded before
      // anything decides what to do with it. This is the evidence trail: a
      // dispute months later asks what was known and when, and a row that only
      // stores verdicts it acted on cannot answer.
      await recordScanResult(row, scan).catch((error: unknown) => {
        console.error(`[content-safety] could not record ${row.id}:`, error);
      });
      // Awaited rather than fired and forgotten. It returns immediately for
      // every clean verdict, so the send path pays nothing in the normal case;
      // when it does run it is two local queries and no network, and a report
      // that raced the response would be a report a test cannot observe and an
      // operator cannot rely on. It never throws — see the function.
      await escalateScanResult(row, scan);

      return {
        row,
        // The scan is the second veto and is independent of the first. An
        // attachment attaches only if BOTH the bytes are what we signed for and
        // the scanner did not refuse them — and under the default fail-closed
        // mode "the scanner could not answer" counts as a refusal.
        byteSize: scanAllowsAttachment(scan) ? byteSize : null,
        position: position.get(row.id) ?? 0,
      };
    }),
  );

  return {
    verified: verified
      .filter((entry): entry is VerifiedAttachment => entry.byteSize !== null)
      .sort((left, right) => left.position - right.position),
    requestedNotes,
  };
}

/**
 * Attach verified rows to a message, inside the caller's transaction.
 *
 * This is where enforcement lands. Minting an upload URL proves nothing about
 * who ends up posting it, so ownership, channel and unclaimed-ness are all
 * re-stated in this UPDATE's own WHERE rather than inherited from the SELECT in
 * `verifyPendingAttachments` — that SELECT ran on another connection, outside
 * this transaction, and by itself guarantees nothing.
 *
 * Double-claiming stays impossible without holding a lock across the network:
 * the UPDATE takes the row lock and re-evaluates `message_id IS NULL` under it,
 * so of two messages racing for one attachment the loser simply claims fewer
 * rows. The key is re-stated too: a row that names another object by now is
 * not the one that was checked.
 *
 * Returns only what it claimed. Anything that fails is left with a NULL
 * `message_id` for the sweeper, which means a rejected attachment costs the
 * sender the file and not the message.
 */
export async function claimAttachments(
  client: PoolClient,
  messageId: string,
  verified: VerifiedAttachment[],
): Promise<DbAttachment[]> {
  if (verified.length === 0) {
    return [];
  }

  // `byte_size` is rewritten with the measured length: the column has held a
  // client's assertion up to this point, and every read after this reports it.
  // The uploader and channel travel per row so the predicate is a fact about
  // the row being written, not about whatever the caller passed along.
  const claimed = await client.query<DbAttachment>(
    `UPDATE message_attachments a
     SET message_id = $1, byte_size = claim.byte_size, position = claim.position
     FROM UNNEST($2::uuid[], $3::bigint[], $4::smallint[], $5::uuid[], $6::uuid[], $7::text[])
       AS claim(id, byte_size, position, uploader_id, channel_id, storage_key)
     WHERE a.id = claim.id
       AND a.uploader_id = claim.uploader_id
       AND a.channel_id = claim.channel_id
       AND a.storage_key IS NOT DISTINCT FROM claim.storage_key
       AND a.message_id IS NULL
     RETURNING ${ATTACHMENT_COLUMNS}`,
    [
      messageId,
      verified.map((entry) => entry.row.id),
      verified.map((entry) => entry.byteSize),
      verified.map((entry) => entry.position),
      verified.map((entry) => entry.row.uploader_id),
      verified.map((entry) => entry.row.channel_id),
      verified.map((entry) => entry.row.storage_key),
    ],
  );

  // A RETURNING cannot join the voice side row, so carry it over from the
  // verified rows, which read it. The side row is written at mint and never
  // changes, so the earlier read is still the truth.
  const byId = new Map(verified.map((entry) => [entry.row.id, entry.row]));
  for (const row of claimed.rows) {
    const source = byId.get(row.id);
    for (const field of VOICE_FIELDS) {
      (row as unknown as Record<string, unknown>)[field] = source?.[field] ?? null;
    }
  }

  // Restore the order the sender chose; an UPDATE returns rows in whatever
  // order it touched them, and the composer's ordering is user-visible.
  return claimed.rows.sort((left, right) => left.position - right.position);
}

/**
 * The wire shape, with a read URL signed for this read.
 *
 * Presigning is pure HMAC with no network call, so one is made per row per
 * read, after the access check, and none is kept on the server. A PICTURE's is
 * dated at the start of the current window (`stablePrivateRead`), so every read
 * in that window hands out the same address and the browser reuses the picture
 * it already has. That address ends sooner than a per-request one, never later.
 *
 * Only pictures: a file, a video or a sound loads on a tap, so there is little
 * to reuse, and a file's link has no way to ask for a new address.
 *
 * The `stable_media_urls` flag off signs every one per request.
 */
export function toPublicAttachment(row: DbAttachment): Attachment {
  return isEnabled("stable_media_urls")
    ? publicAttachment(row, stablePrivateRead(attachmentUrlTtlSeconds()))
    : toFreshAttachment(row);
}

/**
 * The same shape, every address signed at this instant. For the route a client
 * calls BECAUSE an address failed: it must answer with a different one, or the
 * picture has nothing new to try.
 */
function toFreshAttachment(row: DbAttachment): Attachment {
  return publicAttachment(row, { ttlSeconds: attachmentUrlTtlSeconds() });
}

function publicAttachment(
  row: DbAttachment,
  imageRead: ReturnType<typeof stablePrivateRead>,
): Attachment {
  return {
    id: row.id,
    filename: row.filename,
    contentType: row.content_type,
    byteSize: Number(row.byte_size),
    width: row.width,
    height: row.height,
    // Somebody else's bytes: hand back the URL as-is. There is nothing to sign,
    // and signing a host we do not hold the keys for would produce a dead link.
    url: row.remote_url
      ? row.remote_url
      : presignGet(
          row.storage_key!,
          // Anything that is not an inline image is signed as a download. A
          // `text/plain` or `application/pdf` opened as a top-level document runs
          // in the bucket's origin, and `Content-Disposition: attachment` is what
          // stops a user-uploaded file from ever being a page.
          isImageContentType(row.content_type)
            ? imageRead
            : {
                ttlSeconds: attachmentUrlTtlSeconds(),
                downloadFilename: row.filename,
              },
        ),
    ...(isNoteAttachment(row) ? { voice: publicVoiceBlock(row) } : {}),
  };
}

/**
 * Whether a stored transcript may be shown, which is also whether one may be
 * made: the `voice_note_transcription` flag where the note lives (a
 * conversation reads the global value). Off HIDES what is stored, so turning
 * the flag off is a real kill switch and not just "stop making new ones".
 */
export function isTranscriptionOnFor(serverId: string | null | undefined): boolean {
  return isEnabled("voice_note_transcription", { serverId: serverId ?? null });
}

/**
 * The note block of the wire shape.
 *
 *   * `transcript` is absent when the flag is off where the note lives, and
 *     when its sender did not allow transcription: in both cases there is no
 *     transcript and nothing to ask for, and a client offers nothing.
 *     Otherwise it is always present, `none` meaning "nobody asked yet".
 *   * `playbackUrl` is the AAC copy, once its upload is confirmed (the type is
 *     written after the PUT; a reserved key alone is not a copy).
 */
function publicVoiceBlock(row: DbAttachment): VoiceNote {
  const status = row.voice_transcript_status ?? "none";
  const showTranscript =
    row.voice_transcribe_allowed !== false && isTranscriptionOnFor(row.voice_server_id);
  return {
    durationMs: row.voice_duration_ms!,
    waveform: row.voice_waveform ?? "",
    ...(showTranscript
      ? {
          transcript: {
            status,
            text: status === "done" ? (row.voice_transcript_text ?? "") : null,
            language: row.voice_transcript_language ?? null,
          },
        }
      : {}),
    ...(row.voice_playback_key && row.voice_playback_content_type
      ? {
          playbackUrl: presignGet(row.voice_playback_key, {
            ttlSeconds: attachmentUrlTtlSeconds(),
            downloadFilename: row.filename.replace(/\.[^.]*$/, "") + ".m4a",
          }),
        }
      : {}),
  };
}

/**
 * Attachments for a page of messages, in one query — the same batching as
 * `listReactionsForMessages`, and for the same reason: a per-message query
 * turns a 50-message page into 50 round trips.
 *
 * Ordered by `position`, so a reload shows what the sender arranged. Ordering
 * by `created_at` instead reads back mint order, and mints race: an image waits
 * on a decode before it mints, so a message sent as photo then clip comes back
 * as clip then photo.
 *
 * `viewerId` is for the per-viewer part of a voice note (`listenedByMe`, and
 * on the author's copy `listenedBy`; see `overlayListens`). Without it those
 * fields are simply absent, which is what a broadcast to a whole channel
 * carries: one copy cannot know who is reading it.
 */
export async function listAttachmentsForMessages(
  messageIds: string[],
  viewerId?: string,
): Promise<Map<string, Attachment[]>> {
  const byMessage = new Map<string, Attachment[]>();
  if (messageIds.length === 0) {
    return byMessage;
  }
  // Deliberately NOT gated on storage being configured. Remote attachments —
  // GIFs — need no signing key, and a deployment with GIF search on and S3 off
  // is the normal case rather than an edge one, so gating the whole read on
  // storage would make every GIF invisible in exactly that setup. Rows that do
  // need a signature are dropped individually below.
  const canSign = isStorageConfigured();

  const result = await getPool().query<DbAttachment>(
    `SELECT ${ATTACHMENT_COLUMNS}, ${VOICE_COLUMNS}
     FROM message_attachments a
     ${VOICE_JOIN}
     WHERE a.message_id = ANY($1::uuid[])
     ORDER BY a.position ASC, a.created_at ASC, a.id ASC`,
    [messageIds],
  );

  for (const row of result.rows) {
    // An unsignable row is skipped rather than served with a dead URL: history
    // still reads, the stored file just does not appear. The same trade as
    // before, now made per row instead of for the whole query.
    if (!row.remote_url && !canSign) {
      continue;
    }
    const list = byMessage.get(row.message_id!) ?? [];
    list.push(toPublicAttachment(row));
    byMessage.set(row.message_id!, list);
  }

  if (viewerId) {
    await overlayListens([...byMessage.values()].flat(), viewerId);
  }
  return byMessage;
}

/**
 * One attachment for the URL-refresh route, or null.
 *
 * Same channel predicate as every other read, because this route hands out a
 * working URL to a private object and is the one place an attachment id can be
 * guessed at directly. Unclaimed rows are invisible even to their uploader:
 * until a message carries it, an attachment is not content anyone can see.
 */
export async function getAttachmentForViewer(
  attachmentId: string,
  viewerId: string,
): Promise<Attachment | null> {
  if (!isStorageConfigured()) {
    return null;
  }

  const result = await getPool().query<DbAttachment>(
    `SELECT ${ATTACHMENT_COLUMNS}, ${VOICE_COLUMNS}
     FROM message_attachments a
     ${VOICE_JOIN}
     WHERE a.id = $1 AND a.message_id IS NOT NULL`,
    [attachmentId],
  );
  const row = result.rows[0];
  if (!row || !(await isChannelMember(row.channel_id, viewerId))) {
    return null;
  }
  return toFreshAttachment(row);
}

/**
 * Delete rows and objects for attachments no message claimed.
 *
 * One predicate covers both ways an attachment is orphaned, which is the whole
 * point of `message_id ON DELETE SET NULL`: an upload nobody posted and an
 * attachment whose message, channel or server was deleted end up looking
 * identical, so there is one sweeper rather than two.
 *
 * `quarantined_at IS NULL` is the third state and the reason it is a separate
 * predicate rather than a third case: a rejected attachment is unclaimed
 * forever by construction, so without this line the sweeper would delete every
 * piece of evidence scanning produced, one hour after it produced it.
 * `sweepQuarantinedAttachments` owns those rows instead, on a much longer
 * clock.
 *
 * The object delete is best effort and the row is dropped either way. Keeping
 * the row on a failed delete would only guarantee the same failing delete is
 * retried every run, forever, while the row is never freed — a wedged sweeper
 * is a correctness problem, whereas leaked bytes are a cost problem with a
 * bucket lifecycle rule as its backstop. The key is logged so it stays
 * recoverable.
 */
export async function sweepOrphanedAttachments(): Promise<number> {
  // Not gated on storage being configured: a remote row has an object store
  // nowhere in its life cycle, and an abandoned GIF pick still leaves a row
  // behind. Gating here would leak those rows forever on the deployment shape
  // that has GIFs on and S3 off.
  const orphans = await getPool().query<{
    id: string;
    storage_key: string | null;
    playback_key: string | null;
  }>(
    `SELECT a.id, a.storage_key, v.playback_key
     FROM message_attachments a
     ${VOICE_JOIN}
     WHERE a.message_id IS NULL
       AND a.quarantined_at IS NULL
       AND a.created_at < NOW() - INTERVAL '${ORPHAN_GRACE}'
     ORDER BY a.created_at ASC
     LIMIT ${SWEEP_BATCH}`,
  );
  if (orphans.rows.length === 0) {
    return 0;
  }

  // Only rows that own bytes have anything to delete. A voice note's AAC
  // copy is a second object under the same prefix and goes with it.
  const stored = isStorageConfigured()
    ? orphans.rows.flatMap((row) =>
        [row.storage_key, row.playback_key].filter(
          (key): key is string => key !== null,
        ),
      )
    : [];
  await Promise.all(
    stored.map((key) =>
      deleteObject(key).catch((error: unknown) => {
        console.error(
          `[attachments] leaked object ${key}:`,
          error instanceof Error ? error.message : error,
        );
      }),
    ),
  );

  const deleted = await getPool().query(
    `DELETE FROM message_attachments WHERE id = ANY($1::uuid[])`,
    [orphans.rows.map((row) => row.id)],
  );
  return deleted.rowCount ?? 0;
}

/**
 * Expire quarantined attachments the scanner refused.
 *
 * A rejected upload is never claimed, so the orphan sweeper would take it
 * within the hour — which is why `quarantined_at` exists to hold it back. This
 * is the other half: held is not held forever.
 *
 * TWO CLASSES, AND THE DIFFERENCE IS THE WHOLE FUNCTION.
 *
 * An ordinary rejection — gore over threshold, a provider's policy call — is
 * evidence for a moderation decision. `CONTENT_SCAN_QUARANTINE_DAYS` (default
 * 30) is long enough to answer an appeal and short enough that the bucket does
 * not become a private archive of everything the scanner ever disliked.
 *
 * A rejection the provider marked `illegal` is NEVER swept, at any age, and
 * that is a deliberate refusal to automate. Under the CPS/NPCC memorandum on
 * s.46 of the Sexual Offences Act 2003, the expectation of an operator who
 * comes across this material is to preserve it and the surrounding logs and
 * report it — to the IWF, and, since OSA 2023 s.66 commenced, to the NCA. A
 * timer that quietly deleted it thirty days later would destroy evidence in a
 * live matter and leave nothing to show the report was ever justified. The
 * operator deletes it, by hand, when they are told to. `docs/CONTENT_SAFETY.md`
 * is the runbook, and the log line in `escalateScanResult` points at it.
 *
 * The consequence is that an unattended deployment accumulates these rows
 * forever. That is intended: it is the one place in this codebase where a
 * growing number is the correct alarm.
 */
export async function sweepQuarantinedAttachments(): Promise<number> {
  const expired = await getPool().query<{
    id: string;
    storage_key: string | null;
    playback_key: string | null;
  }>(
    `SELECT a.id, a.storage_key, v.playback_key
     FROM message_attachments a
     ${VOICE_JOIN}
     WHERE a.quarantined_at IS NOT NULL
       AND a.quarantined_at < NOW() - ($1 || ' days')::interval
       AND NOT COALESCE(a.scan_labels @> '["illegal"]'::jsonb, FALSE)
       AND NOT COALESCE(a.scan_labels @> '["csam_suspected"]'::jsonb, FALSE)
     ORDER BY a.quarantined_at ASC
     LIMIT ${SWEEP_BATCH}`,
    [quarantineDays()],
  );
  if (expired.rows.length === 0) {
    return 0;
  }

  const stored = isStorageConfigured()
    ? expired.rows.flatMap((row) =>
        [row.storage_key, row.playback_key].filter(
          (key): key is string => key !== null,
        ),
      )
    : [];
  await Promise.all(
    stored.map((key) =>
      deleteObject(key).catch((error: unknown) => {
        console.error(
          `[content-safety] leaked quarantined object ${key}:`,
          error instanceof Error ? error.message : error,
        );
      }),
    ),
  );

  const deleted = await getPool().query(
    `DELETE FROM message_attachments WHERE id = ANY($1::uuid[])`,
    [expired.rows.map((row) => row.id)],
  );
  return deleted.rowCount ?? 0;
}
