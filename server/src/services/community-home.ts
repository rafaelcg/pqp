import { randomUUID } from "node:crypto";
import {
  BASELINE_REJECTION_MESSAGE,
  bauPublicPostPath,
  COMMUNITY_HOME_COMMENTS_LIMIT,
  COMMUNITY_HOME_COVER_CONTENT_TYPES,
  COMMUNITY_HOME_COVER_MAX_BYTES,
  COMMUNITY_HOME_FEED_LIMIT,
  COMMUNITY_HOME_IMAGE_SNIFF_BYTES,
  COMMUNITY_HOME_MAX_BYTES,
  COMMUNITY_HOME_MIME_ALLOWLIST,
  communityHomeMediaKindFromContentType,
  communityHomeReadMinutes,
  hasPermission,
  isCommunityHomeEmbedKind,
  normalizeCommunityHomeLang,
  parseCommunityHomeEmbed,
  Permission,
  sniffCommunityHomeImageType,
  youtubePosterUrl,
  type CommunityHomeAuthorBadge,
  type CommunityHomeCaptionTrack,
  type CommunityHomeComment,
  type CommunityHomeContentType,
  type CommunityHomeMedia,
  type CommunityHomeMobileRendition,
  type CommunityHomePost,
  type CommunityHomePostCaptions,
  type CommunityHomePostStatus,
  type CommunityHomeTranslationLang,
  type CommunityHomeVisibility,
  type PublicUser,
} from "@pqp/shared";
import type { PoolClient } from "pg";
import { isEnabled } from "../lib/flags.js";
import { getPool } from "../db.js";
import { checkBaselineText } from "./automod.js";
import {
  copyObject,
  deleteObject,
  getObjectPrefix,
  headObject,
  isStorageConfigured,
  presignGet,
  presignPut,
} from "../lib/s3.js";
import { stablePrivateRead } from "../lib/stable-image-read.js";
import {
  computeMemberPermissions,
  listServerMemberIds,
  memberHasPermission,
} from "./permissions.js";
import {
  isCommunityHomeTranslationOn,
  loadTranslationRows,
  scheduleCommunityHomeTranslation,
  translationSourceHash,
  type TranslationReadRow,
} from "./community-home-translation.js";
import {
  forgetCommunityHomeCaptions,
  loadCaptionAvailability,
  loadCaptionTracks,
  scheduleCommunityHomeCaptions,
} from "./community-home-captions.js";
import { isCommunitiesEnabled } from "./communities.js";
import { getMemberRole, toPublicUserSummary } from "./users.js";
import { checkCommunityHomeUpload } from "./community-home-scan.js";
import { isContentScanConfigured, type ScanStatus } from "./content-scan.js";

/** The allowlisted content types a Baú image may be stored under. */
const IMAGE_CONTENT_TYPES: ReadonlySet<string> = new Set(
  COMMUNITY_HOME_MIME_ALLOWLIST.filter((type) => type.startsWith("image/")),
);

/**
 * Community Home (Baú): durable posts, flat comments, likes, schedule.
 *
 * Visibility is enforced here — members-only body/media never leave the
 * service for a viewer who is neither MANAGE_SERVER nor VIP. Drafts and
 * scheduled posts are omitted from member list reads entirely.
 */

const UPLOAD_URL_TTL_SECONDS = 15 * 60;
const READ_URL_TTL_SECONDS = 12 * 60 * 60;
/**
 * How a member's Baú pictures and videos are signed: the same address for three
 * hours, so a feed that refreshes because somebody posted does not swap the
 * address under a video being watched (the web player is keyed by it), and the
 * browser reuses what it has. Three hours and not the chat's six: a Baú card
 * does not ask again when its address expires, and this leaves at least nine.
 * The `stable_media_urls` flag off signs per request, for the same twelve hours.
 */
const MEMBER_MEDIA_READ = stablePrivateRead(READ_URL_TTL_SECONDS, 3 * 60 * 60);
type MediaRead = ReturnType<typeof stablePrivateRead>;
const ORPHAN_GRACE = "1 hour";
const SWEEP_BATCH = 200;

const EXTENSION_BY_CONTENT_TYPE: Record<CommunityHomeContentType, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "application/pdf": ".pdf",
};

/**
 * The instance flag for Baú, read per call like `isCommunitiesEnabled`.
 *
 * Deliberately NOT `COMMUNITIES_ENABLED`: that one changes the instance's
 * legal category (STF Art. 19). This one only says whether the Baú surface
 * exists here. Off means every `/home/*` route answers 404, the schedule
 * sweep stays idle, and the client hides the row. Default off.
 */
export function isCommunityHomeEnabled(): boolean {
  // Runtime flag `community_home`; `COMMUNITY_HOME_ENABLED` is its default.
  return isEnabled("community_home");
}

/**
 * The VIP half, separately switchable so the free feed can ship first and
 * measure appetite. Off means: no `members` posts can be created or edited
 * into existence, existing ones are hidden from the member feed (staff still
 * see them in drafts), and the client shows no lock, no tier chip and no
 * "preview as" inspector. Requires the main flag; on its own it does nothing.
 *
 * Runtime flag `community_home_vip`, PER SERVER (the creator-hub pilot turns
 * it on for one server at a time); `COMMUNITY_HOME_VIP_ENABLED` is its default
 * and a global row beats it, so with no per-server override the answer is
 * what it always was. Every reader says which server it is answering for;
 * `null` (no server named, e.g. the config probe before a server is chosen)
 * is the global answer.
 */
export function isCommunityHomeVipEnabled(serverId: string | null): boolean {
  return (
    isCommunityHomeEnabled() && isEnabled("community_home_vip", { serverId })
  );
}

/**
 * The phone cut of a Baú video (runtime flag `bau_mobile_rendition`, per
 * server, default off). Off means a write that names one is refused and a
 * read leaves `media.mobile` out, so every reader plays the main video; the
 * columns are kept, so turning it back on brings the cuts back.
 */
export function isBauMobileRenditionOn(serverId: string): boolean {
  return isEnabled("bau_mobile_rendition", { serverId });
}

/**
 * The cover of a Baú video (runtime flag `bau_custom_cover`, per server,
 * default ON). Off means a write that names one is refused and a read leaves
 * `media.posterUrl` out, so every player paints the first frame; the columns
 * are kept, so turning it back on brings the covers back.
 */
export function isBauCustomCoverOn(serverId: string): boolean {
  return isEnabled("bau_custom_cover", { serverId });
}

/**
 * A Baú post's public page (runtime flag `bau_public_posts`, per server,
 * default off). Off means no post of the server has a page, no card and no
 * `publicUrl`; the public read answers the same 404 an unknown post gets.
 */
export function isBauPublicPostsOn(serverId: string): boolean {
  return isEnabled("bau_public_posts", { serverId });
}

/** Where this deployment's public pages live: `PUBLIC_APP_URL`'s first origin, else pqp.gg. */
function publicSiteOrigin(): string {
  const first = process.env.PUBLIC_APP_URL?.split(",")[0]?.trim();
  if (first) {
    try {
      const url = new URL(first);
      if (url.protocol === "https:" || url.protocol === "http:") {
        return url.origin;
      }
    } catch {
      // fall through
    }
  }
  return "https://pqp.gg";
}

/**
 * THE ONE DEFINITION of "this post has a public page", and every reader of
 * the question calls it: the unauthenticated read, its cover redirect, and the
 * `publicUrl` a feed post carries. Two copies of this list is how a post ends
 * up with a Compartilhar button over a page that answers 404, or the reverse.
 *
 * All of it, or nothing: published and free (a members-only post is the one
 * thing a public page must never carry, and with the VIP flag off the row is
 * still `members`); the server is a community with a public ADDRESS and is not
 * suspended (listing in the directory is not required, the address is what
 * makes a link something an owner may hand out); the instance has communities
 * on and the Baú on; the server's own Baú switch is on, which is what the chat
 * card already requires; and the `bau_public_posts` flag is on for the server.
 */
export function bauPublicUrlFor(
  row: Pick<
    PostRow,
    | "id"
    | "server_id"
    | "status"
    | "visibility"
    | "is_community"
    | "is_community_suspended"
    | "community_slug"
    | "community_home_enabled"
  >,
): string | null {
  if (row.status !== "published" || row.visibility !== "free") {
    return null;
  }
  if (!row.is_community || row.is_community_suspended || !row.community_slug) {
    return null;
  }
  if (row.community_home_enabled !== true) {
    return null;
  }
  if (!isCommunitiesEnabled() || !isCommunityHomeEnabled()) {
    return null;
  }
  if (!isBauPublicPostsOn(row.server_id)) {
    return null;
  }
  return `${publicSiteOrigin()}${bauPublicPostPath(row.community_slug, row.id)}`;
}

const COVER_CONTENT_TYPES: ReadonlySet<string> = new Set(
  COMMUNITY_HOME_COVER_CONTENT_TYPES,
);

export function isCommunityHomeMediaConfigured(): boolean {
  return isStorageConfigured();
}

export class CommunityHomeError extends Error {
  constructor(
    readonly code:
      | "not_found"
      | "forbidden"
      | "invalid"
      | "over_limit"
      | "storage_off"
      | "bad_youtube"
      | "bad_embed"
      | "needs_content"
      | "needs_title"
      | "not_verified",
    message: string,
  ) {
    super(message);
    this.name = "CommunityHomeError";
  }
}

export interface PostRow {
  id: string;
  server_id: string;
  author_id: string;
  title: string | null;
  body: string;
  teaser: string | null;
  visibility: CommunityHomeVisibility;
  status: CommunityHomePostStatus;
  comments_enabled: boolean;
  media_kind: "image" | "video" | "youtube" | "twitch" | "tiktok" | "instagram" | "file" | null;
  media_name: string | null;
  media_content_type: string | null;
  media_byte_size: string | null;
  media_storage_key: string | null;
  media_youtube_url: string | null;
  mobile_media_name: string | null;
  mobile_media_content_type: string | null;
  mobile_media_byte_size: string | null;
  mobile_media_storage_key: string | null;
  poster_storage_key: string | null;
  scheduled_at: Date | null;
  schedule_timezone: string | null;
  pinned_at: Date | null;
  published_at: Date | null;
  created_at: Date;
  updated_at: Date;
  display_name: string;
  username: string | null;
  discriminator: string | null;
  avatar_url: string | null;
  like_count: string;
  liked_by_me: boolean;
  comment_count: string;
  server_owner_id: string;
  is_community: boolean;
  is_community_suspended: boolean;
  community_slug: string | null;
  community_home_enabled: boolean | null;
}

interface CommentRow {
  id: string;
  body: string;
  created_at: Date;
  author_id: string;
  display_name: string;
  username: string | null;
  discriminator: string | null;
  avatar_url: string | null;
}

/**
 * A comment written by somebody the viewer has blocked is not theirs to
 * read, and must not be counted either: a card that says "3 comments" and
 * shows two is how a blocked person keeps a presence on your screen.
 *
 * One direction only, like the rest of the product: blocking hides them from
 * you, not you from them. Applied in SQL rather than after the fact so the
 * count, the teaser and the full list can never disagree.
 */
function notBlockedSql(viewerParam: string): string {
  return `AND NOT EXISTS (
    SELECT 1 FROM user_blocks b
     WHERE b.user_id = ${viewerParam} AND b.blocked_user_id = c.author_id
  )`;
}

/** `$1` = viewer id in the liked_by_me subquery. Caller supplies the rest. */
export function postSelectSql(viewerParam: string, extraColumns = ""): string {
  return `
  p.id, p.server_id, p.author_id, p.title, p.body, p.teaser, p.visibility,
  p.status, p.comments_enabled, p.media_kind, p.media_name, p.media_content_type,
  p.media_byte_size, p.media_storage_key, p.media_youtube_url,
  p.mobile_media_name, p.mobile_media_content_type, p.mobile_media_byte_size,
  p.mobile_media_storage_key, p.poster_storage_key,
  p.scheduled_at, p.schedule_timezone, p.pinned_at, p.published_at,
  p.created_at, p.updated_at,
  u.display_name, u.username, u.discriminator, u.avatar_url,
  s.owner_id AS server_owner_id,
  s.is_community, s.is_community_suspended, s.community_slug,
  s.community_home_enabled,
  (SELECT COUNT(*)::text FROM community_home_likes l WHERE l.post_id = p.id) AS like_count,
  EXISTS(
    SELECT 1 FROM community_home_likes l
     WHERE l.post_id = p.id AND l.user_id = ${viewerParam}
  ) AS liked_by_me,
  (SELECT COUNT(*)::text FROM community_home_comments c
    WHERE c.post_id = p.id ${notBlockedSql(viewerParam)}) AS comment_count
  ${extraColumns ? `, ${extraColumns}` : ""}
  FROM community_home_posts p
  JOIN users u ON u.id = p.author_id
  JOIN servers s ON s.id = p.server_id
`;
}

function authorFromRow(row: PostRow | CommentRow): PublicUser {
  return toPublicUserSummary({
    id: row.author_id,
    display_name: row.display_name,
    username: row.username,
    discriminator: row.discriminator,
    avatar_url: row.avatar_url,
  });
}

export type HomeViewerCaps = {
  canManage: boolean;
  isVip: boolean;
  isOwner: boolean;
  /** Carried so the hydrators can filter by this viewer's block list. */
  viewerId: string;
};

export async function resolveHomeViewerCaps(
  serverId: string,
  userId: string,
): Promise<HomeViewerCaps> {
  const perms = await computeMemberPermissions(serverId, userId);
  const canManage = hasPermission(perms, Permission.MANAGE_SERVER);
  const pool = getPool();
  const owner = await pool.query<{ owner_id: string }>(
    `SELECT owner_id FROM servers WHERE id = $1`,
    [serverId],
  );
  const isOwner = owner.rows[0]?.owner_id === userId;
  const vip = await pool.query<{ ok: boolean }>(
    `SELECT TRUE AS ok
       FROM member_roles mr
       JOIN roles r ON r.id = mr.role_id
      WHERE mr.server_id = $1 AND mr.user_id = $2 AND r.system_key = 'vip'
      LIMIT 1`,
    [serverId, userId],
  );
  return {
    canManage,
    isVip: Boolean(vip.rows[0]),
    isOwner,
    viewerId: userId,
  };
}

function canUnlockMembers(
  caps: HomeViewerCaps,
): boolean {
  return caps.canManage || caps.isVip;
}

function authorBadgeFor(
  row: PostRow,
  authorCaps: { canManage: boolean; isOwner: boolean } | null,
): CommunityHomeAuthorBadge | null {
  if (row.author_id === row.server_owner_id || authorCaps?.isOwner) {
    return "owner";
  }
  if (authorCaps?.canManage) {
    return "staff";
  }
  // Authors of Home posts are staff by product rule; if somehow not, no chip.
  return null;
}

export function buildMedia(
  row: PostRow,
  unlocked: boolean,
  /**
   * Only the public page passes one (`BAU_PUBLIC_MEDIA_TTL_SECONDS`): short, and
   * signed per request, so a post that stops being public stops being served
   * soon after. Without it this is a member's read, `MEMBER_MEDIA_READ`.
   */
  publicTtlSeconds?: number,
): CommunityHomeMedia | null {
  if (!unlocked || !row.media_kind) {
    return null;
  }
  if (row.media_kind === "twitch") {
    return {
      kind: "twitch",
      name: row.media_name ?? "Twitch",
      contentType: null,
      byteSize: null,
      url: null,
      youtubeUrl: null,
      twitchUrl: row.media_youtube_url,
      mobile: null,
      posterUrl: null,
    };
  }
  if (isCommunityHomeEmbedKind(row.media_kind)) {
    const label =
      row.media_kind === "tiktok"
        ? "TikTok"
        : row.media_kind === "instagram"
          ? "Instagram"
          : "YouTube";
    return {
      kind: row.media_kind,
      name: row.media_name ?? label,
      contentType: null,
      byteSize: null,
      url: null,
      youtubeUrl: row.media_youtube_url,
      twitchUrl: null,
      mobile: null,
      posterUrl: null,
    };
  }
  const read: MediaRead =
    publicTtlSeconds === undefined && isEnabled("stable_media_urls")
      ? MEMBER_MEDIA_READ
      : { ttlSeconds: publicTtlSeconds ?? READ_URL_TTL_SECONDS };
  let url: string | null = null;
  if (row.media_storage_key && isStorageConfigured()) {
    try {
      url = presignGet(
        row.media_storage_key,
        // Same rule as attachments: anything that is not an inline image or
        // video is signed as a download, so a PDF never renders as a
        // top-level document on the bucket's origin. And per request: a file
        // loads on a tap, so there is nothing to reuse.
        row.media_kind === "file"
          ? {
              ttlSeconds: read.ttlSeconds,
              ...(row.media_name ? { downloadFilename: row.media_name } : {}),
            }
          : read,
      );
    } catch {
      url = null;
    }
  }
  return {
    kind: row.media_kind,
    name: row.media_name ?? "file",
    contentType: row.media_content_type,
    byteSize: row.media_byte_size ? Number(row.media_byte_size) : null,
    url,
    youtubeUrl: null,
    twitchUrl: null,
    mobile: buildMobileRendition(row, read),
    posterUrl: buildPosterUrl(row, read),
  };
}

/**
 * The cover, signed like the video. Only on a `video`, and only while the
 * flag is on for the server: off (or no cover), null, and the player paints
 * the first frame as it always did.
 */
function buildPosterUrl(row: PostRow, read: MediaRead): string | null {
  if (
    row.media_kind !== "video" ||
    !row.poster_storage_key ||
    !isBauCustomCoverOn(row.server_id) ||
    !isStorageConfigured()
  ) {
    return null;
  }
  try {
    return presignGet(row.poster_storage_key, read);
  } catch {
    return null;
  }
}

/**
 * The phone cut, signed like the main video. Only on a `video`, and only
 * while the flag is on for the server: off, the field is null and every
 * client plays the main one.
 */
function buildMobileRendition(
  row: PostRow,
  read: MediaRead,
): CommunityHomeMobileRendition | null {
  if (
    row.media_kind !== "video" ||
    !row.mobile_media_storage_key ||
    !isBauMobileRenditionOn(row.server_id)
  ) {
    return null;
  }
  let url: string | null = null;
  if (isStorageConfigured()) {
    try {
      url = presignGet(row.mobile_media_storage_key, read);
    } catch {
      url = null;
    }
  }
  return {
    name: row.mobile_media_name ?? "video",
    contentType: row.mobile_media_content_type,
    byteSize: row.mobile_media_byte_size
      ? Number(row.mobile_media_byte_size)
      : null,
    url,
  };
}

function toComment(row: CommentRow): CommunityHomeComment {
  return {
    id: row.id,
    author: authorFromRow(row),
    body: row.body,
    createdAt: row.created_at.toISOString(),
  };
}

async function loadCommentTeasers(
  postIds: string[],
  viewerId: string,
): Promise<Map<string, CommunityHomeComment[]>> {
  const map = new Map<string, CommunityHomeComment[]>();
  if (postIds.length === 0) {
    return map;
  }
  // Card teaser: up to 2. Prefer post-author replies (oldest first); else
  // oldest overall. Newest accordion is out of the chrome lock. Blocked
  // authors stay out of the card the same way they stay out of the full list.
  const result = await getPool().query<CommentRow & { post_id: string }>(
    `WITH comments AS (
       SELECT c.id, c.post_id, c.body, c.created_at, c.author_id,
              u.display_name, u.username, u.discriminator, u.avatar_url,
              (c.author_id = p.author_id) AS is_owner_reply
         FROM community_home_comments c
         JOIN community_home_posts p ON p.id = c.post_id
         JOIN users u ON u.id = c.author_id
        WHERE c.post_id = ANY($1::uuid[]) ${notBlockedSql("$2")}
     ),
     has_owner AS (
       SELECT post_id, BOOL_OR(is_owner_reply) AS any_owner
         FROM comments
        GROUP BY post_id
     ),
     ranked AS (
       SELECT c.id, c.post_id, c.body, c.created_at, c.author_id,
              c.display_name, c.username, c.discriminator, c.avatar_url,
              ROW_NUMBER() OVER (
                PARTITION BY c.post_id
                ORDER BY c.created_at ASC
              ) AS rn
         FROM comments c
         JOIN has_owner h ON h.post_id = c.post_id
        WHERE (h.any_owner AND c.is_owner_reply)
           OR (NOT h.any_owner)
     )
     SELECT id, post_id, body, created_at, author_id,
            display_name, username, discriminator, avatar_url
       FROM ranked
      WHERE rn <= 2
      ORDER BY created_at ASC`,
    [postIds, viewerId],
  );
  for (const row of result.rows) {
    const list = map.get(row.post_id) ?? [];
    list.push(toComment(row));
    map.set(row.post_id, list);
  }
  return map;
}

async function authorBadgeMap(
  serverId: string,
  authorIds: string[],
): Promise<Map<string, { canManage: boolean; isOwner: boolean }>> {
  const map = new Map<string, { canManage: boolean; isOwner: boolean }>();
  await Promise.all(
    [...new Set(authorIds)].map(async (id) => {
      const caps = await resolveHomeViewerCaps(serverId, id);
      map.set(id, { canManage: caps.canManage, isOwner: caps.isOwner });
    }),
  );
  return map;
}

function toPost(
  row: PostRow,
  caps: HomeViewerCaps,
  teaser: CommunityHomeComment[],
  authorCaps: { canManage: boolean; isOwner: boolean } | null,
  translationRow: TranslationReadRow | null = null,
  translationLang: CommunityHomeTranslationLang | null = null,
  captions: CommunityHomePostCaptions | null = null,
): CommunityHomePost {
  // `locked` is decided from the post and the viewer ALONE, before any
  // translation is looked at, and every field below that a lock strips is
  // stripped from the translated text by the same expression as from the
  // original. A translation row can add words to a card; it can never change
  // who is allowed to read them.
  const locked =
    row.visibility === "members" && !canUnlockMembers(caps);
  // Fresh means made from the text as it is NOW: an edit changes the hash and
  // the original is served until the sweep makes a new one. A same-language
  // row is the answer "nothing to translate", not a translation.
  const fresh =
    translationRow &&
    translationLang &&
    row.status === "published" &&
    !translationRow.same_language &&
    translationRow.source_hash === translationSourceHash(row)
      ? translationRow
      : null;
  return {
    id: row.id,
    serverId: row.server_id,
    author: authorFromRow(row),
    authorBadge: authorBadgeFor(row, authorCaps),
    title: fresh ? fresh.title : row.title,
    body: locked ? null : fresh ? fresh.body : row.body,
    teaser: fresh ? fresh.teaser : row.teaser,
    visibility: row.visibility,
    status: row.status,
    commentsEnabled: row.comments_enabled,
    media: buildMedia(row, !locked),
    hasMedia: row.media_kind != null,
    posterUrl:
      row.media_kind === "youtube"
        ? youtubePosterUrl(row.media_youtube_url)
        : null,
    locked,
    // What the lock may say about what it hides: the kind of media and how
    // long the text runs, from the ORIGINAL body (a translation is the same
    // length to within a word). Only for a locked viewer; never a word of it.
    lockedHint: locked
      ? {
          mediaKind: row.media_kind ?? null,
          readMinutes: communityHomeReadMinutes(row.body),
        }
      : null,
    likeCount: Number(row.like_count),
    likedByMe: row.liked_by_me,
    commentCount: Number(row.comment_count),
    // A locked viewer gets the count but not the words: a comment on a VIP
    // post can quote the clip, and that is the exact thing the lock hides.
    commentTeaser: locked ? [] : teaser,
    pinned: row.pinned_at != null,
    scheduledAt: row.scheduled_at?.toISOString() ?? null,
    scheduleTimezone: row.schedule_timezone,
    publishedAt: row.published_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    translation: fresh
      ? {
          lang: translationLang!,
          auto: true,
          sourceLang: fresh.source_lang,
          original: {
            title: row.title,
            // Same lock as `body` above.
            body: locked ? null : row.body,
            teaser: row.teaser,
          },
        }
      : null,
    // The same lock as `media`: subtitles are words from the video, and a
    // viewer who may not play the video may not read them either.
    captions:
      !locked && row.media_kind === "video" && row.status === "published"
        ? captions
        : null,
    publicUrl: bauPublicUrlFor(row),
  };
}

async function hydratePosts(
  rows: PostRow[],
  caps: HomeViewerCaps,
  lang: CommunityHomeTranslationLang | null = null,
): Promise<CommunityHomePost[]> {
  if (rows.length === 0) {
    return [];
  }
  const serverId = rows[0]!.server_id;
  // The reader's language, only where the feature is on for this server. A
  // failed read costs the translation, never the feed.
  const wantLang =
    lang !== null && isCommunityHomeTranslationOn(serverId) ? lang : null;
  const [teasers, badges, translations, captions] = await Promise.all([
    loadCommentTeasers(
      rows.map((r) => r.id),
      caps.viewerId,
    ),
    authorBadgeMap(
      serverId,
      rows.map((r) => r.author_id),
    ),
    wantLang
      ? loadTranslationRows(
          rows.map((r) => r.id),
          wantLang,
        ).catch((error: unknown) => {
          console.error(
            "[community-home] translation read failed:",
            error instanceof Error ? error.message : error,
          );
          return new Map<string, TranslationReadRow>();
        })
      : Promise.resolve(new Map<string, TranslationReadRow>()),
    // Only published uploaded videos can have subtitles; a failed read costs
    // the subtitles, never the feed.
    loadCaptionAvailability(
      rows.filter((r) => r.media_kind === "video" && r.status === "published"),
      lang,
    ).catch((error: unknown) => {
      console.error(
        "[community-home] captions read failed:",
        error instanceof Error ? error.message : error,
      );
      return new Map<string, CommunityHomePostCaptions>();
    }),
  ]);
  return rows.map((row) =>
    toPost(
      row,
      caps,
      teasers.get(row.id) ?? [],
      badges.get(row.author_id) ?? null,
      translations.get(row.id) ?? null,
      wantLang,
      captions.get(row.id) ?? null,
    ),
  );
}

export async function listCommunityHomePosts(
  serverId: string,
  viewerId: string,
  /** The reader's language (`?lang=`): a UI locale or a bare tag. Omitted, the original. */
  lang?: string | null,
): Promise<CommunityHomePost[]> {
  const caps = await resolveHomeViewerCaps(serverId, viewerId);
  // A scheduled post whose time has passed is published as far as the clock is
  // concerned, even if the 30s sweep has not fired yet. Flip those first so the
  // feed cannot hide a post the schedule says is live (the reported "it never
  // went up" bug), then read published-only as before.
  await flushDueScheduledPosts(serverId);
  // Feed is published-only for everyone. Drafts/scheduled live in the staff
  // overflow via listCommunityHomeDrafts — never mixed into the member feed.
  // With VIP off, members-only rows stay out of the feed for everybody,
  // staff included. They are still reachable through the drafts list so an
  // owner can flip them to free rather than lose them.
  const visibilityFilter = isCommunityHomeVipEnabled(serverId)
    ? ""
    : " AND p.visibility = 'free'";
  const result = await getPool().query<PostRow>(
    `SELECT ${postSelectSql("$1")}
      WHERE p.server_id = $2 AND p.status = 'published'${visibilityFilter}
      -- The pinned post first, whatever its date: it is there to be the first
      -- thing a new member reads. Everything else newest first, as before.
      ORDER BY p.pinned_at IS NULL, p.published_at DESC NULLS LAST,
               p.created_at DESC
      LIMIT $3`,
    [viewerId, serverId, COMMUNITY_HOME_FEED_LIMIT],
  );
  return hydratePosts(result.rows, caps, normalizeCommunityHomeLang(lang));
}

/**
 * Keep one post at the top of this server's feed, or let it go.
 *
 * Pinning unpins whatever was pinned before, in the same transaction, so the
 * unique index in `schema.sql` never has to reject anything. Only a published
 * post can be pinned: a pinned draft would be a top slot nobody can see.
 */
export async function setCommunityHomePostPinned(
  serverId: string,
  postId: string,
  actorId: string,
  pinned: boolean,
): Promise<CommunityHomePost> {
  const canManage = await memberHasPermission(
    serverId,
    actorId,
    Permission.MANAGE_SERVER,
  );
  if (!canManage) {
    throw new CommunityHomeError("forbidden", "Staff only");
  }
  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const existing = await client.query<{ status: CommunityHomePostStatus }>(
      `SELECT status FROM community_home_posts
        WHERE id = $1 AND server_id = $2
        FOR UPDATE`,
      [postId, serverId],
    );
    const row = existing.rows[0];
    if (!row) {
      throw new CommunityHomeError("not_found", "Post not found");
    }
    if (pinned && row.status !== "published") {
      throw new CommunityHomeError(
        "invalid",
        "Only a published post can be pinned",
      );
    }
    if (pinned) {
      await client.query(
        `UPDATE community_home_posts SET pinned_at = NULL, updated_at = NOW()
          WHERE server_id = $1 AND pinned_at IS NOT NULL AND id <> $2`,
        [serverId, postId],
      );
    }
    await client.query(
      `UPDATE community_home_posts
          SET pinned_at = $3, updated_at = NOW()
        WHERE id = $1 AND server_id = $2`,
      [postId, serverId, pinned ? new Date().toISOString() : null],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  return getCommunityHomePost(serverId, postId, actorId);
}

/**
 * How many published posts landed since this person last opened the feed.
 *
 * Their own posts never count — an owner does not need a badge telling them
 * they posted — and the VIP filter matches the feed, so the number can never
 * promise a post the feed will not show. No read row means everything is
 * unread, which is the honest answer for somebody who has never opened it.
 */
export async function countUnreadCommunityHomePosts(
  serverId: string,
  viewerId: string,
): Promise<{ count: number; newestAt: string | null }> {
  // Same catch-up as the feed read: a due scheduled post counts toward unread
  // the moment its time passes, so the badge and the feed never disagree.
  await flushDueScheduledPosts(serverId);
  const visibilityFilter = isCommunityHomeVipEnabled(serverId)
    ? ""
    : " AND p.visibility = 'free'";
  const result = await getPool().query<{ n: string; newest: Date | null }>(
    `SELECT COUNT(*)::text AS n, MAX(p.published_at) AS newest
       FROM community_home_posts p
       LEFT JOIN community_home_reads r
         ON r.server_id = p.server_id AND r.user_id = $1
      WHERE p.server_id = $2
        AND p.status = 'published'
        AND p.author_id <> $1
        AND (r.last_seen_at IS NULL OR p.published_at > r.last_seen_at)
        ${visibilityFilter}`,
    [viewerId, serverId],
  );
  const row = result.rows[0];
  return {
    count: Number(row?.n ?? 0),
    newestAt: row?.newest ? new Date(row.newest).toISOString() : null,
  };
}

/**
 * `countUnreadCommunityHomePosts` for every server the viewer is in, in one
 * query: `{ [serverId]: count }`, servers with nothing unread left out. Same
 * rules (own posts never count, no read row means everything is unread, the
 * VIP filter matches the feed) with one addition the single-server read does
 * not need: only servers whose owner turned the Baú on.
 *
 * A members-only post counts for a viewer who cannot open it, ON PURPOSE and
 * exactly like the single-server count: the feed shows that viewer the title,
 * the teaser and the lock, so the pip never promises a card the feed will not
 * draw. (The push is stricter, because a notification for a lock is an advert.)
 */
export async function countUnreadCommunityHomePostsAllServers(
  viewerId: string,
): Promise<{
  servers: Record<string, number>;
  newest: Record<string, string>;
}> {
  // The VIP switch is per server, so the SQL cannot filter on it: count free
  // and members-only separately and drop the members-only half in code for
  // every server where VIP is off (what the single-server count does in SQL).
  const result = await getPool().query<{
    server_id: string;
    visibility: CommunityHomeVisibility;
    n: string;
    newest: Date | null;
  }>(
    `SELECT p.server_id, p.visibility, COUNT(*)::text AS n,
            MAX(p.published_at) AS newest
       FROM server_members sm
       JOIN servers s ON s.id = sm.server_id AND s.community_home_enabled
       JOIN community_home_posts p
         ON p.server_id = sm.server_id
        AND p.status = 'published'
        AND p.author_id <> $1
       LEFT JOIN community_home_reads r
         ON r.server_id = sm.server_id AND r.user_id = $1
      WHERE sm.user_id = $1
        AND (r.last_seen_at IS NULL OR p.published_at > r.last_seen_at)
      GROUP BY p.server_id, p.visibility`,
    [viewerId],
  );
  const servers: Record<string, number> = {};
  const newest: Record<string, string> = {};
  for (const row of result.rows) {
    if (
      row.visibility === "members" &&
      !isCommunityHomeVipEnabled(row.server_id)
    ) {
      continue;
    }
    servers[row.server_id] = (servers[row.server_id] ?? 0) + Number(row.n);
    if (row.newest) {
      const at = new Date(row.newest).toISOString();
      if (!newest[row.server_id] || at > newest[row.server_id]!) {
        newest[row.server_id] = at;
      }
    }
  }
  return { servers, newest };
}

/** Stamp the feed as read up to now. Never fans out: it is one person's mark. */
export async function markCommunityHomeRead(
  serverId: string,
  viewerId: string,
): Promise<void> {
  await getPool().query(
    `INSERT INTO community_home_reads (server_id, user_id, last_seen_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (server_id, user_id)
     DO UPDATE SET last_seen_at = NOW()`,
    [serverId, viewerId],
  );
}

/**
 * The sidebar preview (runtime flag `bau_latest_preview`): the newest published
 * posts, which of them are new to this viewer, the unread count and the read
 * stamp, in ONE statement.
 *
 * One statement, not the unread read plus a feed read, so the count and each
 * post's `isNew` come from the same snapshot of `community_home_reads` and
 * cannot disagree: a stamp landing between two reads would otherwise draw a
 * card saying "new" beside a badge saying zero. `isNew` is the unread rule
 * verbatim (published after the stamp, not the viewer's own post, no stamp
 * means everything), and the VIP filter is the feed's.
 *
 * Deliberately lighter than `hydratePosts`: a card shows no comment teaser,
 * no author chip and no subtitles, so those reads (one permissions resolve per
 * author among them) are skipped. Media is signed the feed's way, which is a
 * local HMAC per post. The pinned post is not moved to the front: what matters
 * here is what is new. Walks `idx_community_home_posts_feed` with the LIMIT.
 */
export async function listLatestCommunityHomePosts(
  serverId: string,
  viewerId: string,
  limit: number,
  /** The reader's language (`?lang=`), as for the feed. */
  lang?: string | null,
): Promise<{
  unread: number;
  lastSeenAt: string | null;
  posts: Array<{ post: CommunityHomePost; isNew: boolean }>;
}> {
  const caps = await resolveHomeViewerCaps(serverId, viewerId);
  // Same catch-up as the feed and the unread read.
  await flushDueScheduledPosts(serverId);
  const visibilityFilter = isCommunityHomeVipEnabled(serverId)
    ? ""
    : " AND p.visibility = 'free'";
  type LatestRow = PostRow & {
    seen_at: Date | null;
    unread_count: string;
    is_new: boolean | null;
  };
  // With no post at all the LEFT JOIN still returns the one `head` row, whose
  // post columns are NULL: that is how the stamp comes back for an empty Baú.
  const result = await getPool().query<LatestRow>(
    `WITH head AS (
       SELECT r.last_seen_at AS seen_at
         FROM (SELECT 1) one
         LEFT JOIN community_home_reads r
           ON r.server_id = $2 AND r.user_id = $1
     ),
     counted AS (
       SELECT head.seen_at,
              (SELECT COUNT(*)::text
                 FROM community_home_posts p
                WHERE p.server_id = $2
                  AND p.status = 'published'
                  AND p.author_id <> $1
                  AND (head.seen_at IS NULL OR p.published_at > head.seen_at)
                  ${visibilityFilter}) AS unread_count
         FROM head
     )
     SELECT counted.seen_at, counted.unread_count, latest.*
       FROM counted
       LEFT JOIN LATERAL (
         SELECT COALESCE(
                  p.author_id <> $1
                  AND (counted.seen_at IS NULL OR p.published_at > counted.seen_at),
                  FALSE
                ) AS is_new,
                ${postSelectSql("$1")}
          WHERE p.server_id = $2 AND p.status = 'published'${visibilityFilter}
          ORDER BY p.published_at DESC, p.id DESC
          LIMIT $3
       ) latest ON TRUE
      ORDER BY latest.published_at DESC, latest.id DESC`,
    [viewerId, serverId, limit],
  );
  const first = result.rows[0];
  const rows = result.rows.filter((row) => row.id != null);
  const wantLang =
    rows.length > 0 && isCommunityHomeTranslationOn(serverId)
      ? normalizeCommunityHomeLang(lang)
      : null;
  const translations = wantLang
    ? await loadTranslationRows(
        rows.map((row) => row.id),
        wantLang,
      ).catch((error: unknown) => {
        // A failed read costs the translation, never the preview.
        console.error(
          "[community-home] translation read failed:",
          error instanceof Error ? error.message : error,
        );
        return new Map<string, TranslationReadRow>();
      })
    : new Map<string, TranslationReadRow>();
  return {
    unread: Number(first?.unread_count ?? 0),
    lastSeenAt: first?.seen_at ? new Date(first.seen_at).toISOString() : null,
    posts: rows.map((row) => ({
      post: toPost(
        row,
        caps,
        [],
        null,
        translations.get(row.id) ?? null,
        wantLang,
        null,
      ),
      isNew: row.is_new === true,
    })),
  };
}

export async function listCommunityHomeDrafts(
  serverId: string,
  viewerId: string,
): Promise<CommunityHomePost[]> {
  const caps = await resolveHomeViewerCaps(serverId, viewerId);
  if (!caps.canManage) {
    throw new CommunityHomeError("forbidden", "Staff only");
  }
  const result = await getPool().query<PostRow>(
    `SELECT ${postSelectSql("$1")}
      WHERE p.server_id = $2 AND p.status IN ('draft', 'scheduled')
      ORDER BY p.updated_at DESC
      LIMIT $3`,
    [viewerId, serverId, COMMUNITY_HOME_FEED_LIMIT],
  );
  return hydratePosts(result.rows, caps);
}

export async function getCommunityHomePost(
  serverId: string,
  postId: string,
  viewerId: string,
  lang?: string | null,
): Promise<CommunityHomePost> {
  const caps = await resolveHomeViewerCaps(serverId, viewerId);
  const result = await getPool().query<PostRow>(
    `SELECT ${postSelectSql("$1")}
      WHERE p.server_id = $2 AND p.id = $3`,
    [viewerId, serverId, postId],
  );
  const row = result.rows[0];
  if (!row) {
    throw new CommunityHomeError("not_found", "Post not found");
  }
  if (
    (row.status === "draft" || row.status === "scheduled") &&
    !caps.canManage
  ) {
    throw new CommunityHomeError("not_found", "Post not found");
  }
  const [post] = await hydratePosts(
    [row],
    caps,
    normalizeCommunityHomeLang(lang),
  );
  return post!;
}

/**
 * The subtitle tracks of one post's video, as WebVTT, for the reader's
 * language. Authorised exactly like the video: the post is read through the
 * same path as the feed (drafts and scheduled posts are staff only, a
 * members-only post a viewer cannot open has no media and so no subtitles),
 * and only what that read says is playable is served.
 */
export async function getCommunityHomePostCaptions(
  serverId: string,
  postId: string,
  viewerId: string,
  lang?: string | null,
): Promise<CommunityHomeCaptionTrack[]> {
  const reader = normalizeCommunityHomeLang(lang);
  const post = await getCommunityHomePost(serverId, postId, viewerId, reader);
  if (!post.captions || post.media?.kind !== "video") {
    return [];
  }
  const { rows } = await getPool().query<{ media_storage_key: string | null }>(
    `SELECT media_storage_key FROM community_home_posts WHERE id = $1 AND server_id = $2`,
    [postId, serverId],
  );
  return loadCaptionTracks(
    { id: postId, server_id: serverId, media_storage_key: rows[0]?.media_storage_key ?? null },
    reader,
  );
}

type MediaFields = {
  media_kind: "image" | "video" | "youtube" | "twitch" | "tiktok" | "instagram" | "file" | null;
  media_name: string | null;
  media_content_type: string | null;
  media_byte_size: number | null;
  media_storage_key: string | null;
  media_youtube_url: string | null;
};

async function claimUploadOntoPost(
  client: PoolClient,
  serverId: string,
  uploaderId: string,
  uploadId: string,
  postId: string,
): Promise<MediaFields> {
  const result = await client.query<{
    id: string;
    storage_key: string;
    filename: string;
    content_type: string;
    byte_size: string;
    kind: "image" | "video" | "file";
    verified_at: Date | null;
    uploader_id: string;
    server_id: string;
  }>(
    `SELECT id, storage_key, filename, content_type, byte_size, kind,
            verified_at, uploader_id, server_id
       FROM community_home_media_uploads
      WHERE id = $1
      FOR UPDATE`,
    [uploadId],
  );
  const upload = result.rows[0];
  if (!upload || upload.server_id !== serverId || upload.uploader_id !== uploaderId) {
    throw new CommunityHomeError("not_found", "Media upload not found");
  }
  if (!upload.verified_at) {
    throw new CommunityHomeError(
      "not_verified",
      "Claim the media upload before attaching it",
    );
  }
  await client.query(
    `UPDATE community_home_media_uploads
        SET claimed_post_id = $2
      WHERE id = $1`,
    [uploadId, postId],
  );
  return {
    media_kind: upload.kind,
    media_name: upload.filename,
    media_content_type: upload.content_type,
    media_byte_size: Number(upload.byte_size),
    media_storage_key: upload.storage_key,
    media_youtube_url: null,
  };
}

function embedMedia(url: string): MediaFields {
  const trimmed = url.trim();
  const provider = parseCommunityHomeEmbed(trimmed);
  if (provider === "youtube") {
    return {
      media_kind: "youtube",
      media_name: "YouTube",
      media_content_type: null,
      media_byte_size: null,
      media_storage_key: null,
      media_youtube_url: trimmed,
    };
  }
  if (provider === "tiktok") {
    return {
      media_kind: "tiktok",
      media_name: "TikTok",
      media_content_type: null,
      media_byte_size: null,
      media_storage_key: null,
      media_youtube_url: trimmed,
    };
  }
  if (provider === "instagram") {
    return {
      media_kind: "instagram",
      media_name: "Instagram",
      media_content_type: null,
      media_byte_size: null,
      media_storage_key: null,
      media_youtube_url: trimmed,
    };
  }
  if (provider === "twitch") {
    return {
      media_kind: "twitch",
      media_name: "Twitch",
      media_content_type: null,
      media_byte_size: null,
      media_storage_key: null,
      media_youtube_url: trimmed,
    };
  }
  throw new CommunityHomeError(
    "bad_embed",
    "Invalid YouTube, Twitch, TikTok or Instagram URL",
  );
}

/** The phone cut's columns. All null, or all set together. */
type MobileFields = {
  mobile_media_name: string | null;
  mobile_media_content_type: string | null;
  mobile_media_byte_size: number | null;
  mobile_media_storage_key: string | null;
};

function emptyMobile(): MobileFields {
  return {
    mobile_media_name: null,
    mobile_media_content_type: null,
    mobile_media_byte_size: null,
    mobile_media_storage_key: null,
  };
}

/**
 * Put a claimed upload on the post as its phone cut. The upload went through
 * the same mint / PUT / claim as any Baú media, so the size cap, the type
 * allowlist and the HEAD are already behind it; what is checked here is the
 * shape of the pair: the flag is on, the main media is an uploaded video, the
 * cut is a video too, and it is not the main file a second time.
 */
async function claimMobileRendition(
  client: PoolClient,
  serverId: string,
  uploaderId: string,
  uploadId: string,
  postId: string,
  main: MediaFields,
): Promise<MobileFields> {
  if (!isBauMobileRenditionOn(serverId)) {
    throw new CommunityHomeError(
      "invalid",
      "Mobile versions are off on this server",
    );
  }
  if (main.media_kind !== "video" || !main.media_storage_key) {
    throw new CommunityHomeError(
      "invalid",
      "A mobile version needs an uploaded video as the main media",
    );
  }
  const claimed = await claimUploadOntoPost(
    client,
    serverId,
    uploaderId,
    uploadId,
    postId,
  );
  if (claimed.media_kind !== "video") {
    throw new CommunityHomeError(
      "invalid",
      "The mobile version must be a video",
    );
  }
  if (claimed.media_storage_key === main.media_storage_key) {
    throw new CommunityHomeError(
      "invalid",
      "The mobile version must be a different file",
    );
  }
  return {
    mobile_media_name: claimed.media_name,
    mobile_media_content_type: claimed.media_content_type,
    mobile_media_byte_size: claimed.media_byte_size,
    mobile_media_storage_key: claimed.media_storage_key,
  };
}

/**
 * Hand stored files the post no longer points at to the orphan sweep, INSIDE
 * the write that stops pointing at them. Unclaimed and unverified is exactly
 * what `sweepOrphanedCommunityHomeMedia` deletes (object, then row), so from
 * the COMMIT on, every such file has a durable retry whatever happens next: a
 * failed storage delete, storage switched off, the process stopping before
 * the quick cleanup below runs.
 */
async function handOffStoredMedia(
  client: PoolClient,
  keys: (string | null | undefined)[],
): Promise<string[]> {
  const live = keys.filter((key): key is string => Boolean(key));
  if (live.length > 0) {
    await client.query(
      `UPDATE community_home_media_uploads
          SET claimed_post_id = NULL, verified_at = NULL
        WHERE storage_key = ANY($1::text[])`,
      [live],
    );
  }
  return live;
}

/**
 * The quick path after COMMIT: delete the object, then its (already handed
 * off) upload row, so the bucket is clean now instead of at the next sweep.
 * Best effort and never throws: anything it does not finish, the sweep does.
 */
async function forgetStoredMedia(keys: string[]): Promise<void> {
  if (!isStorageConfigured()) {
    return;
  }
  await Promise.all(
    keys.map(async (key) => {
      try {
        await deleteObject(key);
        await getPool().query(
          `DELETE FROM community_home_media_uploads WHERE storage_key = $1`,
          [key],
        );
      } catch (error) {
        console.error(
          "[community-home] media cleanup left to the orphan sweep:",
          error instanceof Error ? error.message : error,
        );
      }
    }),
  );
}

/** The cover's columns. Both null, or both set together. */
type PosterFields = {
  poster_storage_key: string | null;
  poster_content_type: string | null;
};

function emptyPoster(): PosterFields {
  return { poster_storage_key: null, poster_content_type: null };
}

/**
 * Put a claimed upload on the post as its video's cover. The upload went
 * through the same mint / PUT / claim as any Baú image, so the type allowlist,
 * the byte sniff and the HEAD are already behind it, and `claimUploadOntoPost`
 * checks it is this author's, on this server, and verified. What is checked
 * here is the shape: the flag is on, the main media is an uploaded video, the
 * cover is a JPEG, PNG or WebP no bigger than a cover should be, and it is not
 * one of the post's other files.
 */
async function claimPoster(
  client: PoolClient,
  serverId: string,
  uploaderId: string,
  uploadId: string,
  postId: string,
  main: MediaFields,
  mobileKey: string | null,
): Promise<PosterFields> {
  if (!isBauCustomCoverOn(serverId)) {
    throw new CommunityHomeError("invalid", "Video covers are off on this server");
  }
  if (main.media_kind !== "video" || !main.media_storage_key) {
    throw new CommunityHomeError(
      "invalid",
      "A cover needs an uploaded video as the main media",
    );
  }
  const claimed = await claimUploadOntoPost(
    client,
    serverId,
    uploaderId,
    uploadId,
    postId,
  );
  if (
    claimed.media_kind !== "image" ||
    !COVER_CONTENT_TYPES.has(claimed.media_content_type ?? "")
  ) {
    throw new CommunityHomeError(
      "invalid",
      "The cover must be a JPEG, PNG or WebP image",
    );
  }
  if ((claimed.media_byte_size ?? 0) > COMMUNITY_HOME_COVER_MAX_BYTES) {
    throw new CommunityHomeError("over_limit", "Cover image too large");
  }
  if (
    claimed.media_storage_key === main.media_storage_key ||
    (mobileKey !== null && claimed.media_storage_key === mobileKey)
  ) {
    throw new CommunityHomeError(
      "invalid",
      "The cover must be a different file",
    );
  }
  return {
    poster_storage_key: claimed.media_storage_key,
    poster_content_type: claimed.media_content_type,
  };
}

function emptyMedia(): MediaFields {
  return {
    media_kind: null,
    media_name: null,
    media_content_type: null,
    media_byte_size: null,
    media_storage_key: null,
    media_youtube_url: null,
  };
}

function assertPublishable(input: {
  title: string | null;
  body: string;
  media: MediaFields;
  status: CommunityHomePostStatus;
}): void {
  if (input.status === "draft") {
    return;
  }
  if (!input.title?.trim()) {
    throw new CommunityHomeError("needs_title", "Title is required to publish");
  }
  const hasBody = Boolean(input.body.trim());
  const hasMedia = input.media.media_kind != null;
  if (!hasBody && !hasMedia) {
    throw new CommunityHomeError(
      "needs_content",
      "Add a body or media to publish",
    );
  }
}

function assertVisibilityAllowed(
  serverId: string,
  visibility: CommunityHomeVisibility,
): void {
  if (visibility === "members" && !isCommunityHomeVipEnabled(serverId)) {
    throw new CommunityHomeError(
      "invalid",
      "VIP posts are off on this server",
    );
  }
}

export type CreateHomePostInput = {
  title: string | null;
  body: string;
  teaser: string | null;
  visibility: CommunityHomeVisibility;
  commentsEnabled: boolean;
  mediaUploadId: string | null;
  /** The phone cut: a second claimed video upload. Needs `mediaUploadId` to be a video. */
  mobileMediaUploadId?: string | null;
  /** The video's cover: a claimed JPEG, PNG or WebP upload. Needs `mediaUploadId` to be a video. */
  posterUploadId?: string | null;
  youtubeUrl: string | null;
  status: CommunityHomePostStatus;
  scheduledAt: string | null;
  scheduleTimezone: string | null;
};

/**
 * pqp's built-in text filter over the words of a Baú post or comment. The
 * owner's switch for the server is honoured; staff are not exempt, because
 * the baseline is the instance's rule and not the owner's list. Refused with
 * `invalid`, which the routes answer as a 400 carrying this sentence.
 */
async function assertBaselineClean(
  serverId: string,
  ...texts: Array<string | null | undefined>
): Promise<void> {
  const text = texts.filter((part): part is string => Boolean(part)).join("\n");
  if (!text) {
    return;
  }
  if (await checkBaselineText(serverId, text)) {
    throw new CommunityHomeError("invalid", BASELINE_REJECTION_MESSAGE);
  }
}

export async function createCommunityHomePost(
  serverId: string,
  authorId: string,
  input: CreateHomePostInput,
): Promise<CommunityHomePost> {
  const canManage = await memberHasPermission(
    serverId,
    authorId,
    Permission.MANAGE_SERVER,
  );
  if (!canManage) {
    throw new CommunityHomeError("forbidden", "Staff only");
  }

  if (input.mediaUploadId && input.youtubeUrl) {
    throw new CommunityHomeError("invalid", "Pick one media source");
  }
  assertVisibilityAllowed(serverId, input.visibility);
  await assertBaselineClean(serverId, input.title, input.body, input.teaser);

  const status = input.status;
  if (status === "scheduled") {
    if (!input.scheduledAt || !input.scheduleTimezone) {
      throw new CommunityHomeError(
        "invalid",
        "Schedule needs a time and timezone",
      );
    }
    if (new Date(input.scheduledAt).getTime() <= Date.now()) {
      throw new CommunityHomeError(
        "invalid",
        "Schedule time must be in the future",
      );
    }
  }

  const pool = getPool();
  const client = await pool.connect();
  let createdId: string;
  try {
    await client.query("BEGIN");
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO community_home_posts (
         server_id, author_id, title, body, teaser, visibility, status,
         comments_enabled, scheduled_at, schedule_timezone, published_at
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11
       ) RETURNING id`,
      [
        serverId,
        authorId,
        input.title,
        input.body,
        input.visibility === "members" ? input.teaser : null,
        input.visibility,
        status === "scheduled" ? "scheduled" : status === "published" ? "published" : "draft",
        input.commentsEnabled,
        status === "scheduled" ? input.scheduledAt : null,
        status === "scheduled" ? input.scheduleTimezone : null,
        status === "published" ? new Date().toISOString() : null,
      ],
    );
    const postId = inserted.rows[0]!.id;

    let media = emptyMedia();
    if (input.mediaUploadId) {
      media = await claimUploadOntoPost(
        client,
        serverId,
        authorId,
        input.mediaUploadId,
        postId,
      );
    } else if (input.youtubeUrl) {
      media = embedMedia(input.youtubeUrl);
    }

    let mobile = emptyMobile();
    if (input.mobileMediaUploadId) {
      mobile = await claimMobileRendition(
        client,
        serverId,
        authorId,
        input.mobileMediaUploadId,
        postId,
        media,
      );
    }

    let poster = emptyPoster();
    if (input.posterUploadId) {
      poster = await claimPoster(
        client,
        serverId,
        authorId,
        input.posterUploadId,
        postId,
        media,
        mobile.mobile_media_storage_key,
      );
    }

    assertPublishable({
      title: input.title,
      body: input.body,
      media,
      status:
        status === "scheduled"
          ? "scheduled"
          : status === "published"
            ? "published"
            : "draft",
    });

    await client.query(
      `UPDATE community_home_posts SET
         media_kind = $2,
         media_name = $3,
         media_content_type = $4,
         media_byte_size = $5,
         media_storage_key = $6,
         media_youtube_url = $7,
         mobile_media_name = $8,
         mobile_media_content_type = $9,
         mobile_media_byte_size = $10,
         mobile_media_storage_key = $11,
         poster_storage_key = $12,
         poster_content_type = $13,
         updated_at = NOW()
       WHERE id = $1`,
      [
        postId,
        media.media_kind,
        media.media_name,
        media.media_content_type,
        media.media_byte_size,
        media.media_storage_key,
        media.media_youtube_url,
        mobile.mobile_media_name,
        mobile.mobile_media_content_type,
        mobile.mobile_media_byte_size,
        mobile.mobile_media_storage_key,
        poster.poster_storage_key,
        poster.poster_content_type,
      ],
    );
    await client.query("COMMIT");
    createdId = postId;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  // After the release: all three read through the pool.
  if (status === "published") {
    // After COMMIT, and not awaited: the translation is a network call and
    // a publish never waits for it or fails because of it.
    void scheduleCommunityHomeTranslation(createdId, serverId);
    void scheduleCommunityHomeCaptions(createdId, serverId);
  }
  return getCommunityHomePost(serverId, createdId, authorId);
}

export type UpdateHomePostInput = {
  title?: string | null;
  body?: string | null;
  teaser?: string | null;
  visibility?: CommunityHomeVisibility;
  commentsEnabled?: boolean;
  mediaUploadId?: string | null;
  youtubeUrl?: string | null;
  clearMedia?: boolean;
  /**
   * The phone cut. Undefined keeps it while the main video stays the same
   * file (any other main media change drops it); an id replaces it; null
   * removes it.
   */
  mobileMediaUploadId?: string | null;
  /**
   * The video's cover. Undefined keeps it while the main video stays the same
   * file (any other main media change drops it); an id replaces it; null goes
   * back to the automatic one.
   */
  posterUploadId?: string | null;
};

export async function updateCommunityHomePost(
  serverId: string,
  postId: string,
  actorId: string,
  input: UpdateHomePostInput,
): Promise<CommunityHomePost> {
  const canManage = await memberHasPermission(
    serverId,
    actorId,
    Permission.MANAGE_SERVER,
  );
  if (!canManage) {
    throw new CommunityHomeError("forbidden", "Staff only");
  }
  await assertBaselineClean(serverId, input.title, input.body, input.teaser);

  const pool = getPool();
  const client = await pool.connect();
  let committed: {
    dropped: Awaited<ReturnType<typeof handOffStoredMedia>>;
    published: boolean;
    videoChanged: boolean;
  };
  try {
    await client.query("BEGIN");
    const existing = await client.query<{
      id: string;
      visibility: CommunityHomeVisibility;
      status: CommunityHomePostStatus;
      title: string | null;
      body: string;
      teaser: string | null;
      media_kind: string | null;
      media_name: string | null;
      media_content_type: string | null;
      media_byte_size: string | null;
      media_storage_key: string | null;
      media_youtube_url: string | null;
      mobile_media_name: string | null;
      mobile_media_content_type: string | null;
      mobile_media_byte_size: string | null;
      mobile_media_storage_key: string | null;
      poster_storage_key: string | null;
      poster_content_type: string | null;
    }>(
      `SELECT id, visibility, status, title, body, teaser,
              media_kind, media_name, media_content_type, media_byte_size,
              media_storage_key, media_youtube_url,
              mobile_media_name, mobile_media_content_type,
              mobile_media_byte_size, mobile_media_storage_key,
              poster_storage_key, poster_content_type
         FROM community_home_posts
        WHERE id = $1 AND server_id = $2
        FOR UPDATE`,
      [postId, serverId],
    );
    const row = existing.rows[0];
    if (!row) {
      throw new CommunityHomeError("not_found", "Post not found");
    }

    let media: MediaFields = {
      media_kind: row.media_kind as MediaFields["media_kind"],
      media_name: row.media_name,
      media_content_type: row.media_content_type,
      media_byte_size: row.media_byte_size ? Number(row.media_byte_size) : null,
      media_storage_key: row.media_storage_key,
      media_youtube_url: row.media_youtube_url,
    };

    const previousKey = row.media_storage_key;
    if (input.clearMedia) {
      media = emptyMedia();
    } else if (input.mediaUploadId) {
      media = await claimUploadOntoPost(
        client,
        serverId,
        actorId,
        input.mediaUploadId,
        postId,
      );
    } else if (input.youtubeUrl) {
      media = embedMedia(input.youtubeUrl);
    } else if (input.youtubeUrl === null && input.mediaUploadId === null) {
      // explicit clear via nullable fields when clearMedia not set — leave
    }

    // The phone cut is a second edit of THIS video, so it only survives an
    // edit that keeps the same main file. A new main video without a new cut
    // would otherwise play last week's vertical edit on every phone.
    const previousMobileKey = row.mobile_media_storage_key;
    let mobile: MobileFields = {
      mobile_media_name: row.mobile_media_name,
      mobile_media_content_type: row.mobile_media_content_type,
      mobile_media_byte_size: row.mobile_media_byte_size
        ? Number(row.mobile_media_byte_size)
        : null,
      mobile_media_storage_key: row.mobile_media_storage_key,
    };
    if (input.mobileMediaUploadId) {
      mobile = await claimMobileRendition(
        client,
        serverId,
        actorId,
        input.mobileMediaUploadId,
        postId,
        media,
      );
    } else if (
      input.mobileMediaUploadId === null ||
      media.media_kind !== "video" ||
      media.media_storage_key !== previousKey
    ) {
      mobile = emptyMobile();
    }

    // The cover goes with its video the same way: a frame of last week's
    // video on top of a new one would be a lie about what plays.
    const previousPosterKey = row.poster_storage_key;
    let poster: PosterFields = {
      poster_storage_key: row.poster_storage_key,
      poster_content_type: row.poster_content_type,
    };
    if (input.posterUploadId) {
      poster = await claimPoster(
        client,
        serverId,
        actorId,
        input.posterUploadId,
        postId,
        media,
        mobile.mobile_media_storage_key,
      );
    } else if (
      input.posterUploadId === null ||
      media.media_kind !== "video" ||
      media.media_storage_key !== previousKey
    ) {
      poster = emptyPoster();
    }

    const visibility = input.visibility ?? row.visibility;
    if (input.visibility !== undefined) {
      assertVisibilityAllowed(serverId, visibility);
    }
    const title = input.title !== undefined ? input.title : row.title;
    const body = input.body !== undefined ? (input.body ?? "") : row.body;
    // An edit that does not mention the teaser keeps the one already saved;
    // only flipping the post to free clears it.
    const teaser =
      visibility === "members"
        ? input.teaser !== undefined
          ? input.teaser
          : row.teaser
        : null;

    if (row.status === "published" || row.status === "scheduled") {
      assertPublishable({
        title,
        body,
        media,
        status: row.status,
      });
    }

    await client.query(
      `UPDATE community_home_posts SET
         title = $3,
         body = $4,
         teaser = $5,
         visibility = $6,
         comments_enabled = COALESCE($7, comments_enabled),
         media_kind = $8,
         media_name = $9,
         media_content_type = $10,
         media_byte_size = $11,
         media_storage_key = $12,
         media_youtube_url = $13,
         mobile_media_name = $14,
         mobile_media_content_type = $15,
         mobile_media_byte_size = $16,
         mobile_media_storage_key = $17,
         poster_storage_key = $18,
         poster_content_type = $19,
         updated_at = NOW()
       WHERE id = $1 AND server_id = $2`,
      [
        postId,
        serverId,
        title,
        body,
        teaser,
        visibility,
        input.commentsEnabled ?? null,
        media.media_kind,
        media.media_name,
        media.media_content_type,
        media.media_byte_size,
        media.media_storage_key,
        media.media_youtube_url,
        mobile.mobile_media_name,
        mobile.mobile_media_content_type,
        mobile.mobile_media_byte_size,
        mobile.mobile_media_storage_key,
        poster.poster_storage_key,
        poster.poster_content_type,
      ],
    );
    // Files this edit stops pointing at go to the orphan sweep in the same
    // transaction, so a rolled-back edit never loses the object the row still
    // names, and a committed one never loses track of the file it dropped.
    const dropped = await handOffStoredMedia(client, [
      previousKey !== media.media_storage_key ? previousKey : null,
      previousMobileKey !== mobile.mobile_media_storage_key
        ? previousMobileKey
        : null,
      previousPosterKey !== poster.poster_storage_key
        ? previousPosterKey
        : null,
    ]);
    const videoChanged = previousKey !== media.media_storage_key;
    if (videoChanged) {
      // Subtitles belong to a file. In the same transaction as the swap, so
      // no read can pair the new video with the old words.
      await forgetCommunityHomeCaptions(client, postId);
    }
    await client.query("COMMIT");
    committed = { dropped, published: row.status === "published", videoChanged };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  // After the release: these take their own pooled connections.
  // Not awaited: the author's answer does not wait on the bucket.
  void forgetStoredMedia(committed.dropped);
  if (committed.published) {
    // An edit of a live post: the old translations are now stale by hash
    // (readers get the original in the meantime); make new ones.
    void scheduleCommunityHomeTranslation(postId, serverId);
    if (committed.videoChanged) {
      void scheduleCommunityHomeCaptions(postId, serverId);
    }
  }
  return getCommunityHomePost(serverId, postId, actorId);
}

export async function publishCommunityHomePost(
  serverId: string,
  postId: string,
  actorId: string,
): Promise<CommunityHomePost> {
  const canManage = await memberHasPermission(
    serverId,
    actorId,
    Permission.MANAGE_SERVER,
  );
  if (!canManage) {
    throw new CommunityHomeError("forbidden", "Staff only");
  }
  const pool = getPool();
  const existing = await pool.query<PostRow>(
    `SELECT ${postSelectSql("$1")} WHERE p.server_id = $2 AND p.id = $3`,
    [actorId, serverId, postId],
  );
  const row = existing.rows[0];
  if (!row) {
    throw new CommunityHomeError("not_found", "Post not found");
  }
  assertPublishable({
    title: row.title,
    body: row.body,
    media: {
      media_kind: row.media_kind,
      media_name: row.media_name,
      media_content_type: row.media_content_type,
      media_byte_size: row.media_byte_size ? Number(row.media_byte_size) : null,
      media_storage_key: row.media_storage_key,
      media_youtube_url: row.media_youtube_url,
    },
    status: "published",
  });
  await pool.query(
    `UPDATE community_home_posts SET
       status = 'published',
       published_at = COALESCE(published_at, NOW()),
       scheduled_at = NULL,
       schedule_timezone = NULL,
       updated_at = NOW()
     WHERE id = $1 AND server_id = $2`,
    [postId, serverId],
  );
  void scheduleCommunityHomeTranslation(postId, serverId);
  void scheduleCommunityHomeCaptions(postId, serverId);
  return getCommunityHomePost(serverId, postId, actorId);
}

export async function unpublishCommunityHomePost(
  serverId: string,
  postId: string,
  actorId: string,
): Promise<CommunityHomePost> {
  const canManage = await memberHasPermission(
    serverId,
    actorId,
    Permission.MANAGE_SERVER,
  );
  if (!canManage) {
    throw new CommunityHomeError("forbidden", "Staff only");
  }
  const result = await getPool().query(
    `UPDATE community_home_posts SET
       status = 'draft',
       published_at = NULL,
       scheduled_at = NULL,
       schedule_timezone = NULL,
       updated_at = NOW()
     WHERE id = $1 AND server_id = $2
     RETURNING id`,
    [postId, serverId],
  );
  if (!result.rows[0]) {
    throw new CommunityHomeError("not_found", "Post not found");
  }
  return getCommunityHomePost(serverId, postId, actorId);
}

export async function scheduleCommunityHomePost(
  serverId: string,
  postId: string,
  actorId: string,
  scheduledAt: string,
  scheduleTimezone: string,
): Promise<CommunityHomePost> {
  const canManage = await memberHasPermission(
    serverId,
    actorId,
    Permission.MANAGE_SERVER,
  );
  if (!canManage) {
    throw new CommunityHomeError("forbidden", "Staff only");
  }
  if (new Date(scheduledAt).getTime() <= Date.now()) {
    throw new CommunityHomeError(
      "invalid",
      "Schedule time must be in the future",
    );
  }
  const pool = getPool();
  const existing = await pool.query<PostRow>(
    `SELECT ${postSelectSql("$1")} WHERE p.server_id = $2 AND p.id = $3`,
    [actorId, serverId, postId],
  );
  const row = existing.rows[0];
  if (!row) {
    throw new CommunityHomeError("not_found", "Post not found");
  }
  assertPublishable({
    title: row.title,
    body: row.body,
    media: {
      media_kind: row.media_kind,
      media_name: row.media_name,
      media_content_type: row.media_content_type,
      media_byte_size: row.media_byte_size ? Number(row.media_byte_size) : null,
      media_storage_key: row.media_storage_key,
      media_youtube_url: row.media_youtube_url,
    },
    status: "scheduled",
  });
  await pool.query(
    `UPDATE community_home_posts SET
       status = 'scheduled',
       scheduled_at = $3,
       schedule_timezone = $4,
       published_at = NULL,
       updated_at = NOW()
     WHERE id = $1 AND server_id = $2`,
    [postId, serverId, scheduledAt, scheduleTimezone],
  );
  return getCommunityHomePost(serverId, postId, actorId);
}

export async function deleteCommunityHomePost(
  serverId: string,
  postId: string,
  actorId: string,
): Promise<void> {
  const canManage = await memberHasPermission(
    serverId,
    actorId,
    Permission.MANAGE_SERVER,
  );
  if (!canManage) {
    throw new CommunityHomeError("forbidden", "Staff only");
  }
  // Every stored file goes with the post: the main media, its phone cut and
  // its cover.
  // Handed to the orphan sweep in the same transaction as the delete (see
  // `handOffStoredMedia`), then cleaned up right away without waiting.
  const client = await getPool().connect();
  let dropped: string[];
  try {
    await client.query("BEGIN");
    const result = await client.query<{
      media_storage_key: string | null;
      mobile_media_storage_key: string | null;
      poster_storage_key: string | null;
    }>(
      `DELETE FROM community_home_posts
        WHERE id = $1 AND server_id = $2
        RETURNING media_storage_key, mobile_media_storage_key, poster_storage_key`,
      [postId, serverId],
    );
    const deleted = result.rows[0];
    if (!deleted) {
      throw new CommunityHomeError("not_found", "Post not found");
    }
    dropped = await handOffStoredMedia(client, [
      deleted.media_storage_key,
      deleted.mobile_media_storage_key,
      deleted.poster_storage_key,
    ]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  void forgetStoredMedia(dropped);
}

export async function listCommunityHomeComments(
  serverId: string,
  postId: string,
  viewerId: string,
): Promise<CommunityHomeComment[]> {
  // Ensures the viewer may see the post (and that it exists).
  const post = await getCommunityHomePost(serverId, postId, viewerId);
  // Locked members already get a stripped card. The comment list would
  // still hand them every word (and a quote of the clip) if we fetched it.
  if (post.locked) {
    return [];
  }
  if (!post.commentsEnabled && !(await resolveHomeViewerCaps(serverId, viewerId)).canManage) {
    return [];
  }
  // The newest page, read oldest-first: a thread that outgrows the page is
  // one whose beginning nobody is scrolling to anyway.
  const result = await getPool().query<CommentRow>(
    `SELECT * FROM (
       SELECT c.id, c.body, c.created_at, c.author_id,
              u.display_name, u.username, u.discriminator, u.avatar_url
         FROM community_home_comments c
         JOIN users u ON u.id = c.author_id
        WHERE c.post_id = $1 ${notBlockedSql("$2")}
        ORDER BY c.created_at DESC
        LIMIT $3
     ) recent
     ORDER BY created_at ASC`,
    [postId, viewerId, COMMUNITY_HOME_COMMENTS_LIMIT],
  );
  return result.rows.map(toComment);
}

export async function addCommunityHomeComment(
  serverId: string,
  postId: string,
  authorId: string,
  body: string,
): Promise<CommunityHomeComment> {
  const post = await getCommunityHomePost(serverId, postId, authorId);
  if (post.status !== "published") {
    throw new CommunityHomeError("forbidden", "Comments only on published posts");
  }
  if (post.locked) {
    throw new CommunityHomeError("forbidden", "Comments are locked on this post");
  }
  if (!post.commentsEnabled) {
    throw new CommunityHomeError("forbidden", "Comments are off on this post");
  }
  await assertBaselineClean(serverId, body);
  const result = await getPool().query<CommentRow>(
    `WITH inserted AS (
       INSERT INTO community_home_comments (post_id, author_id, body)
       VALUES ($1, $2, $3)
       RETURNING id, body, created_at, author_id
     )
     SELECT i.id, i.body, i.created_at, i.author_id,
            u.display_name, u.username, u.discriminator, u.avatar_url
       FROM inserted i
       JOIN users u ON u.id = i.author_id`,
    [postId, authorId, body],
  );
  return toComment(result.rows[0]!);
}

export async function deleteCommunityHomeComment(
  serverId: string,
  postId: string,
  commentId: string,
  actorId: string,
): Promise<void> {
  const caps = await resolveHomeViewerCaps(serverId, actorId);
  const result = await getPool().query<{ author_id: string }>(
    `SELECT c.author_id
       FROM community_home_comments c
       JOIN community_home_posts p ON p.id = c.post_id
      WHERE c.id = $1 AND c.post_id = $2 AND p.server_id = $3`,
    [commentId, postId, serverId],
  );
  const row = result.rows[0];
  if (!row) {
    throw new CommunityHomeError("not_found", "Comment not found");
  }
  if (row.author_id !== actorId && !caps.canManage) {
    throw new CommunityHomeError("forbidden", "Cannot delete that comment");
  }
  await getPool().query(
    `DELETE FROM community_home_comments WHERE id = $1`,
    [commentId],
  );
}

export async function toggleCommunityHomeLike(
  serverId: string,
  postId: string,
  userId: string,
): Promise<{ liked: boolean; likeCount: number }> {
  const post = await getCommunityHomePost(serverId, postId, userId);
  if (post.status !== "published") {
    throw new CommunityHomeError("forbidden", "Likes only on published posts");
  }
  const pool = getPool();
  const existing = await pool.query(
    `SELECT 1 FROM community_home_likes WHERE post_id = $1 AND user_id = $2`,
    [postId, userId],
  );
  if (existing.rows[0]) {
    await pool.query(
      `DELETE FROM community_home_likes WHERE post_id = $1 AND user_id = $2`,
      [postId, userId],
    );
  } else {
    await pool.query(
      `INSERT INTO community_home_likes (post_id, user_id) VALUES ($1, $2)
       ON CONFLICT DO NOTHING`,
      [postId, userId],
    );
  }
  const count = await pool.query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM community_home_likes WHERE post_id = $1`,
    [postId],
  );
  const liked = !existing.rows[0];
  return { liked, likeCount: Number(count.rows[0]?.n ?? 0) };
}

// ----------------------------------------------------------------- reports

/** What a report needs to know about the Baú thing it is about. */
export interface BauReportTarget {
  serverId: string;
  postId: string;
  /** Set for a comment report, null for a post report. */
  commentId: string | null;
  /** The person who wrote the reported post or comment. */
  authorId: string;
  /** The words as they stand now, to be copied into the report. */
  snapshot: string;
}

/**
 * The Baú post or comment a reporter may report, or null.
 *
 * "You cannot report what you cannot see" (rule 1 of services/reports.ts),
 * answered with the SAME reads the feed uses and never a copy of their rules:
 * the instance flag and the server's membership (what every `/home/*` route
 * runs first), then `getCommunityHomePost`, whose `locked` is the VIP gate, so
 * a members-only post is reportable by exactly the people the lock lets in
 * (staff and the VIP cargo) and by nobody else. A comment is looked for in
 * `listCommunityHomeComments`, which already hides a locked post's comments,
 * comments switched off, and the ones by somebody the reporter blocked.
 *
 * Then, on top: a draft or scheduled post is not published and cannot be
 * reported; a members-only post with the VIP half switched off is out of the
 * feed for everybody, so it is out of reach here too; and your own words are
 * not reportable. Every one of those, like "no such id", is the same null, so
 * the route's 404 stays an answer that confirms nothing.
 */
export async function resolveBauReportTarget(input: {
  reporterId: string;
  postId?: string;
  commentId?: string;
}): Promise<BauReportTarget | null> {
  if (!isCommunityHomeEnabled()) {
    return null;
  }
  const pool = getPool();
  let postId = input.postId ?? null;
  const commentId = input.commentId ?? null;
  if (commentId) {
    const found = await pool.query<{ post_id: string }>(
      `SELECT post_id FROM community_home_comments WHERE id = $1`,
      [commentId],
    );
    postId = found.rows[0]?.post_id ?? null;
  }
  if (!postId) {
    return null;
  }
  const home = await pool.query<{ server_id: string }>(
    `SELECT server_id FROM community_home_posts WHERE id = $1`,
    [postId],
  );
  const serverId = home.rows[0]?.server_id;
  if (!serverId || !(await getMemberRole(serverId, input.reporterId))) {
    return null;
  }

  let post: CommunityHomePost;
  try {
    post = await getCommunityHomePost(serverId, postId, input.reporterId);
  } catch (error) {
    if (error instanceof CommunityHomeError) {
      return null;
    }
    throw error;
  }
  if (
    post.status !== "published" ||
    post.locked ||
    (post.visibility === "members" && !isCommunityHomeVipEnabled(serverId))
  ) {
    return null;
  }

  if (commentId) {
    const comments = await listCommunityHomeComments(
      serverId,
      postId,
      input.reporterId,
    );
    const comment = comments.find((c) => c.id === commentId);
    if (!comment || comment.author.id === input.reporterId) {
      return null;
    }
    return {
      serverId,
      postId,
      commentId,
      authorId: comment.author.id,
      snapshot: comment.body,
    };
  }
  if (post.author.id === input.reporterId) {
    return null;
  }
  return {
    serverId,
    postId,
    commentId: null,
    authorId: post.author.id,
    snapshot: bauPostSnapshot(post),
  };
}

/**
 * The reported post's words, copied at report time: the title, the body, and
 * one line naming the media (the bytes are not copied: an uploaded file is
 * metadata, an embed is its link). Evidence that outlives the post.
 */
function bauPostSnapshot(post: CommunityHomePost): string {
  const parts: string[] = [];
  if (post.title?.trim()) {
    parts.push(post.title.trim());
  }
  if (post.teaser?.trim()) {
    // The teaser is what a locked reader sees, so it can be the reported text.
    parts.push(post.teaser.trim());
  }
  if (post.body?.trim()) {
    parts.push(post.body.trim());
  }
  const media = post.media;
  if (media) {
    const link = media.youtubeUrl ?? media.twitchUrl;
    parts.push(
      `[${media.kind}${media.name ? `: ${media.name}` : ""}${link ? ` ${link}` : ""}]`,
    );
  }
  return parts.join("\n\n");
}

/**
 * THE ONE READ IN THE PRODUCT THAT SKIPS THE VIP LOCK, for a moderator.
 *
 * A members-only post is exactly what somebody reports, and the person who has
 * to judge it is an instance moderator who is not a VIP (or a server's
 * moderation staff who lack MANAGE_SERVER). So the report's card opens the
 * post as it stands. It is narrow on purpose: it takes the ids a REPORT names
 * and nothing else (there is no route that passes it a post id from a
 * client), the caller (`getReportContext`, behind the same gate as the rest of
 * the card) writes the audit trail before handing the words out, it returns
 * words and media metadata only (never a URL to a stored upload), and it does
 * not touch the feed, the comment list or any viewer's lock.
 *
 * Null when the post is gone; the report's own snapshot is what is left.
 */
export async function readBauSubjectForModeration(input: {
  postId: string | null;
  commentId: string | null;
}): Promise<{
  serverId: string;
  serverName: string;
  post: {
    id: string;
    authorName: string;
    title: string | null;
    body: string;
    teaser: string | null;
    visibility: CommunityHomeVisibility;
    status: CommunityHomePostStatus;
    publishedAt: string | null;
    media: {
      kind: string;
      name: string | null;
      contentType: string | null;
      byteSize: number | null;
      link: string | null;
    } | null;
  } | null;
  comment: ModerationBauComment | null;
  commentsBefore: ModerationBauComment[];
  commentsAfter: ModerationBauComment[];
} | null> {
  const pool = getPool();
  let postId = input.postId;
  let comment: ModerationBauComment | null = null;
  if (input.commentId) {
    const found = await pool.query<ModerationCommentRow>(
      `SELECT c.id, c.post_id, c.author_id, c.body, c.created_at,
              u.display_name AS author_name
         FROM community_home_comments c
         JOIN users u ON u.id = c.author_id
        WHERE c.id = $1`,
      [input.commentId],
    );
    const row = found.rows[0];
    if (row) {
      comment = toModerationComment(row);
      postId = row.post_id;
    }
  }
  if (!postId) {
    return null;
  }
  const result = await pool.query<{
    id: string;
    server_id: string;
    server_name: string;
    author_name: string;
    title: string | null;
    body: string;
    teaser: string | null;
    visibility: CommunityHomeVisibility;
    status: CommunityHomePostStatus;
    published_at: Date | null;
    media_kind: string | null;
    media_name: string | null;
    media_content_type: string | null;
    media_byte_size: string | null;
    media_youtube_url: string | null;
  }>(
    `SELECT p.id, p.server_id, s.name AS server_name,
            u.display_name AS author_name, p.title, p.body, p.teaser,
            p.visibility, p.status, p.published_at, p.media_kind, p.media_name,
            p.media_content_type, p.media_byte_size, p.media_youtube_url
       FROM community_home_posts p
       JOIN servers s ON s.id = p.server_id
       JOIN users u ON u.id = p.author_id
      WHERE p.id = $1`,
    [postId],
  );
  const row = result.rows[0];
  if (!row) {
    return null;
  }

  // Five comments either side of the reported one, compared INSIDE SQL: a JS
  // Date carries milliseconds and a timestamptz microseconds, so a round trip
  // through `Date` would let the anchor itself match.
  let commentsBefore: ModerationBauComment[] = [];
  let commentsAfter: ModerationBauComment[] = [];
  if (comment) {
    const select = `SELECT c.id, c.post_id, c.author_id, c.body, c.created_at,
                           u.display_name AS author_name
                      FROM community_home_comments c
                      JOIN users u ON u.id = c.author_id`;
    const [before, after] = await Promise.all([
      pool.query<ModerationCommentRow>(
        `${select}
          WHERE c.post_id = $1
            AND (c.created_at, c.id) < (SELECT created_at, id FROM community_home_comments WHERE id = $2)
          ORDER BY c.created_at DESC, c.id DESC LIMIT 5`,
        [postId, comment.id],
      ),
      pool.query<ModerationCommentRow>(
        `${select}
          WHERE c.post_id = $1
            AND (c.created_at, c.id) > (SELECT created_at, id FROM community_home_comments WHERE id = $2)
          ORDER BY c.created_at ASC, c.id ASC LIMIT 5`,
        [postId, comment.id],
      ),
    ]);
    commentsBefore = before.rows.reverse().map(toModerationComment);
    commentsAfter = after.rows.map(toModerationComment);
  }

  const kind = row.media_kind;
  const isLink =
    kind != null && (kind === "twitch" || isCommunityHomeEmbedKind(kind));
  return {
    serverId: row.server_id,
    serverName: row.server_name,
    post: {
      id: row.id,
      authorName: row.author_name,
      title: row.title,
      body: row.body,
      teaser: row.teaser,
      visibility: row.visibility,
      status: row.status,
      publishedAt: row.published_at?.toISOString() ?? null,
      media: kind
        ? {
            kind,
            name: row.media_name,
            contentType: row.media_content_type,
            byteSize: row.media_byte_size ? Number(row.media_byte_size) : null,
            link: isLink ? row.media_youtube_url : null,
          }
        : null,
    },
    comment,
    commentsBefore,
    commentsAfter,
  };
}

interface ModerationCommentRow {
  id: string;
  post_id: string;
  author_id: string;
  author_name: string;
  body: string;
  created_at: Date;
}

interface ModerationBauComment {
  id: string;
  authorId: string;
  authorName: string;
  body: string;
  createdAt: string;
}

function toModerationComment(row: ModerationCommentRow): ModerationBauComment {
  return {
    id: row.id,
    authorId: row.author_id,
    authorName: row.author_name,
    body: row.body,
    createdAt: row.created_at.toISOString(),
  };
}

// ------------------------------------------------------------------ media

function homeMediaPrefix(serverId: string): string {
  return `community-home/${serverId}/`;
}

export function communityHomeObjectKey(
  serverId: string,
  contentType: CommunityHomeContentType,
): string {
  return `${homeMediaPrefix(serverId)}${randomUUID()}${EXTENSION_BY_CONTENT_TYPE[contentType]}`;
}

export function isCommunityHomeKey(serverId: string, key: string): boolean {
  const prefix = homeMediaPrefix(serverId);
  return (
    key.startsWith(prefix) && !key.includes("..") && key.length > prefix.length
  );
}

export async function mintCommunityHomeMediaUpload(input: {
  serverId: string;
  uploaderId: string;
  contentType: CommunityHomeContentType;
  byteSize: number;
  filename: string;
}): Promise<{
  uploadId: string;
  key: string;
  uploadUrl: string;
  expiresAt: string;
  kind: "image" | "video" | "file";
}> {
  if (!isStorageConfigured()) {
    throw new CommunityHomeError(
      "storage_off",
      "Media uploads are not configured",
    );
  }
  if (input.byteSize > COMMUNITY_HOME_MAX_BYTES) {
    throw new CommunityHomeError("over_limit", "File too large");
  }
  const canManage = await memberHasPermission(
    input.serverId,
    input.uploaderId,
    Permission.MANAGE_SERVER,
  );
  if (!canManage) {
    throw new CommunityHomeError("forbidden", "Staff only");
  }
  const kind = communityHomeMediaKindFromContentType(input.contentType);
  const key = communityHomeObjectKey(input.serverId, input.contentType);
  const result = await getPool().query<{ id: string }>(
    `INSERT INTO community_home_media_uploads (
       server_id, uploader_id, storage_key, filename, content_type, byte_size, kind
     ) VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id`,
    [
      input.serverId,
      input.uploaderId,
      key,
      input.filename,
      input.contentType,
      input.byteSize,
      kind,
    ],
  );
  return {
    uploadId: result.rows[0]!.id,
    key,
    uploadUrl: presignPut(
      key,
      input.contentType,
      input.byteSize,
      UPLOAD_URL_TTL_SECONDS,
    ),
    expiresAt: new Date(
      Date.now() + UPLOAD_URL_TTL_SECONDS * 1000,
    ).toISOString(),
    kind,
  };
}

/**
 * A key under `pinned/` is one this process copied to and never signed a PUT
 * for. Mint never produces one.
 */
function isPinnedCommunityHomeKey(serverId: string, key: string): boolean {
  return key.startsWith(`${homeMediaPrefix(serverId)}pinned/`);
}

/**
 * Move an upload's bytes to a key nobody can write to, and point the row at it.
 *
 * The presigned PUT the uploader got at mint stays valid for 15 minutes and an
 * S3 PUT is an unconditional overwrite, so without this an image could pass
 * the scan and then be replaced, under the same key, by something else of the
 * same length, which every post would then serve. A server-side copy (no bytes
 * through this process) to a fresh key closes that: the scan, the HEAD and the
 * sniff all run on the copy, and the copy is what the row, and so every post,
 * points at. The `presignPut` comment in `lib/s3.ts` names this fix.
 *
 * Only for images and only while a scanner is configured, because that is the
 * one case where the bytes are judged; with nothing judging them a swap
 * changes nothing a check said.
 *
 * The original is deleted best-effort. A PUT through the still-valid old URL
 * can recreate it, as a stray object no row names (bounded by the signed
 * Content-Length and the URL's TTL); nothing serves it.
 */
async function pinCommunityHomeUpload(
  uploadId: string,
  serverId: string,
  sourceKey: string,
): Promise<string> {
  const extension = /\.[a-z0-9]+$/i.exec(sourceKey)?.[0] ?? "";
  const pinnedKey = `${homeMediaPrefix(serverId)}pinned/${randomUUID()}${extension}`;
  try {
    await copyObject(sourceKey, pinnedKey);
  } catch (error) {
    console.error(
      `[community-home] could not pin ${sourceKey}:`,
      error instanceof Error ? error.message : error,
    );
    // A copy can land and still answer with an error (a timeout on the
    // response). Nothing names that key, so drop it rather than leak it.
    void deleteObject(pinnedKey).catch(() => {});
    throw new CommunityHomeError("not_verified", "Upload could not be verified");
  }
  let moved = false;
  try {
    // Any verdict the row carried was about the old key's bytes. Start over.
    const result = await getPool().query(
      `UPDATE community_home_media_uploads
          SET storage_key = $3, scan_status = 'unscanned', scan_provider = NULL,
              scan_score = NULL, scan_labels = NULL, scanned_at = NULL
        WHERE id = $1 AND storage_key = $2`,
      [uploadId, sourceKey, pinnedKey],
    );
    moved = (result.rowCount ?? 0) > 0;
  } finally {
    if (!moved) {
      // The copy is named by nothing; drop it rather than leak it.
      void deleteObject(pinnedKey).catch(() => {});
    }
  }
  if (!moved) {
    throw new CommunityHomeError("not_verified", "Upload could not be verified");
  }
  void deleteObject(sourceKey).catch((error: unknown) => {
    console.error(
      `[community-home] could not delete pinned-from ${sourceKey}:`,
      error instanceof Error ? error.message : error,
    );
  });
  return pinnedKey;
}

/**
 * Media that reached the bucket by a server-side copy rather than a browser
 * PUT ("Salvar no Baú" copies a story's object here). The copy is ours, so
 * the row is born verified; it is claimed onto a draft like any upload. The
 * scanner's verdict travels with the bytes (`scan`), so the Baú row says what
 * was checked rather than starting over as unscanned.
 */
export async function registerCopiedCommunityHomeMedia(input: {
  serverId: string;
  uploaderId: string;
  key: string;
  filename: string;
  contentType: CommunityHomeContentType;
  byteSize: number;
  scan?: {
    status: string;
    provider: string | null;
    score: number | null;
    labels: unknown;
    scannedAt: Date | null;
  };
}): Promise<string> {
  if (!isCommunityHomeKey(input.serverId, input.key)) {
    throw new CommunityHomeError("invalid", "Invalid storage key");
  }
  const result = await getPool().query<{ id: string }>(
    `INSERT INTO community_home_media_uploads (
       server_id, uploader_id, storage_key, filename, content_type, byte_size,
       kind, verified_at, scan_status, scan_provider, scan_score, scan_labels, scanned_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), $8, $9, $10, $11::jsonb, $12)
     RETURNING id`,
    [
      input.serverId,
      input.uploaderId,
      input.key,
      input.filename,
      input.contentType,
      input.byteSize,
      communityHomeMediaKindFromContentType(input.contentType),
      input.scan?.status ?? "unscanned",
      input.scan?.provider ?? null,
      input.scan?.score ?? null,
      input.scan?.labels == null ? null : JSON.stringify(input.scan.labels),
      input.scan?.scannedAt ?? null,
    ],
  );
  return result.rows[0]!.id;
}

export async function claimCommunityHomeMediaUpload(input: {
  serverId: string;
  uploaderId: string;
  uploadId: string;
}): Promise<{
  uploadId: string;
  kind: "image" | "video" | "file";
  name: string;
  contentType: CommunityHomeContentType;
  byteSize: number;
}> {
  if (!isStorageConfigured()) {
    throw new CommunityHomeError(
      "storage_off",
      "Media uploads are not configured",
    );
  }
  const pool = getPool();
  const result = await pool.query<{
    id: string;
    storage_key: string;
    filename: string;
    content_type: string;
    byte_size: string;
    kind: "image" | "video" | "file";
    uploader_id: string;
    server_id: string;
    scan_status: ScanStatus;
    quarantined_at: Date | null;
  }>(
    `SELECT id, storage_key, filename, content_type, byte_size, kind,
            uploader_id, server_id, scan_status, quarantined_at
       FROM community_home_media_uploads
      WHERE id = $1`,
    [input.uploadId],
  );
  const upload = result.rows[0];
  if (
    !upload ||
    upload.server_id !== input.serverId ||
    upload.uploader_id !== input.uploaderId
  ) {
    throw new CommunityHomeError("not_found", "Media upload not found");
  }
  // The scanner refused it. Same answer as any other failed verification, and
  // no second look: a quarantined row is evidence, not a retry.
  if (upload.quarantined_at) {
    throw new CommunityHomeError("not_verified", "Upload could not be verified");
  }
  if (!isCommunityHomeKey(input.serverId, upload.storage_key)) {
    throw new CommunityHomeError("invalid", "Invalid storage key");
  }
  // An image the scanner is about to judge is first moved to a key nobody
  // holds a PUT URL for, so the bytes it judges are the bytes every post will
  // serve. See `pinCommunityHomeUpload`.
  let storageKey = upload.storage_key;
  let scanStatus = upload.scan_status;
  if (
    upload.kind === "image" &&
    isContentScanConfigured() &&
    !isPinnedCommunityHomeKey(input.serverId, storageKey)
  ) {
    storageKey = await pinCommunityHomeUpload(
      upload.id,
      input.serverId,
      storageKey,
    );
    scanStatus = "unscanned";
  }
  // An image's first bytes are read alongside the HEAD rather than after it,
  // so the byte check costs no extra round trip on the claim. The read settles
  // into a value here, so a HEAD that throws first never leaves it as an
  // unhandled rejection.
  const prefixRead =
    upload.kind === "image"
      ? getObjectPrefix(
          storageKey,
          COMMUNITY_HOME_IMAGE_SNIFF_BYTES,
        ).then(
          (bytes) => ({ ok: true as const, bytes }),
          (error: unknown) => ({ ok: false as const, error }),
        )
      : null;
  let head;
  try {
    head = await headObject(storageKey);
  } catch (error) {
    console.error(
      `[community-home] HEAD failed for ${storageKey}:`,
      error instanceof Error ? error.message : error,
    );
    throw new CommunityHomeError("not_verified", "Upload could not be verified");
  }
  if (!head || head.contentLength <= 0) {
    throw new CommunityHomeError("not_verified", "Upload missing");
  }
  if (head.contentLength > COMMUNITY_HOME_MAX_BYTES) {
    throw new CommunityHomeError("over_limit", "File too large");
  }
  // An image's stored type may legitimately differ from the row's: a claim
  // relabels the row to what the bytes are, and a re-claim then sees the type
  // the object was signed with. The byte check below is the real test for an
  // image, so here it only has to be an allowlisted image type.
  const storedTypeOk =
    upload.kind === "image"
      ? IMAGE_CONTENT_TYPES.has(head.contentType ?? "")
      : head.contentType === upload.content_type;
  if (!storedTypeOk) {
    throw new CommunityHomeError("not_verified", "Content type mismatch");
  }
  let contentType = upload.content_type;
  if (prefixRead) {
    // The stored Content-Type is only what the uploader signed for, and the
    // browser derives that from the file name. Look at the bytes too, so a
    // text file called `x.png` never becomes a broken image on the feed.
    const read = await prefixRead;
    if (!read.ok) {
      console.error(
        `[community-home] GET prefix failed for ${storageKey}:`,
        read.error instanceof Error ? read.error.message : read.error,
      );
      throw new CommunityHomeError(
        "not_verified",
        "Upload could not be verified",
      );
    }
    // Any allowlisted image passes, whatever the file name said: a real JPEG
    // saved as `meme.png` is a fine image. Only bytes that are not an
    // allowlisted image at all (a text file called `x.png`) are refused. The
    // row keeps what the bytes are, so the post shows the right type.
    const sniffed = read.bytes ? sniffCommunityHomeImageType(read.bytes) : null;
    if (!sniffed) {
      throw new CommunityHomeError(
        "not_verified",
        "The file is not a valid image",
      );
    }
    contentType = sniffed;
  }
  // The image scan, last and on its own: only bytes that passed the HEAD and
  // the sniff are worth a provider call, and the sniffed type is the one to
  // scan as. Refused (or unjudgeable, under the default fail-closed mode) and
  // the row is never verified, so no post can carry it. The reasons this is
  // the place are on `checkCommunityHomeUpload`.
  const allowed = await checkCommunityHomeUpload({
    id: upload.id,
    serverId: upload.server_id,
    uploaderId: upload.uploader_id,
    storageKey,
    contentType,
    scanStatus,
    bytesPinned:
      upload.kind !== "image" ||
      isPinnedCommunityHomeKey(input.serverId, storageKey),
  });
  if (!allowed) {
    throw new CommunityHomeError("not_verified", "Upload could not be verified");
  }
  await pool.query(
    `UPDATE community_home_media_uploads
        SET verified_at = NOW(), byte_size = $2, content_type = $3
      WHERE id = $1`,
    [upload.id, head.contentLength, contentType],
  );
  return {
    uploadId: upload.id,
    kind: upload.kind,
    name: upload.filename,
    contentType: contentType as CommunityHomeContentType,
    byteSize: head.contentLength,
  };
}

/**
 * Publish every scheduled post whose time has arrived. Returns the server ids
 * that got at least one newly published post (for WS fanout).
 *
 * Pass `serverId` to scope the flip to one server. That scoped form is what the
 * feed and unread reads call before they query (see `flushDueScheduledPosts`),
 * so a post whose scheduled time has passed is visible the instant anyone loads
 * the Baú, not only after the 30s background tick happens to run. The tick
 * still exists, and is still the only thing that fans a publish out to members
 * already sitting on another channel; this just stops the feed read itself from
 * hiding a post the clock says is live.
 */
export async function publishDueCommunityHomePosts(
  serverId?: string,
): Promise<string[]> {
  const result = await getPool().query<{ id: string; server_id: string }>(
    `UPDATE community_home_posts
        SET status = 'published',
            published_at = NOW(),
            updated_at = NOW()
      WHERE status = 'scheduled'
        AND scheduled_at IS NOT NULL
        AND scheduled_at <= NOW()
        ${serverId ? "AND server_id = $1" : ""}
      RETURNING id, server_id`,
    serverId ? [serverId] : [],
  );
  for (const row of result.rows) {
    // A scheduled post going live is a publish like any other. Not awaited.
    void scheduleCommunityHomeTranslation(row.id, row.server_id);
    void scheduleCommunityHomeCaptions(row.id, row.server_id);
  }
  return [...new Set(result.rows.map((r) => r.server_id))];
}

/**
 * Read-time catch-up for one server: flip its due scheduled posts to published
 * before a feed/unread read runs, so the read never depends on the background
 * sweep having fired. A 0-row UPDATE in the common case (nothing is due, or the
 * sweep already caught it), and idempotent with the sweep. Failures are
 * swallowed: making a post visible a little late is better than 500ing the feed
 * because one catch-up write lost a race.
 */
async function flushDueScheduledPosts(serverId: string): Promise<void> {
  try {
    await publishDueCommunityHomePosts(serverId);
  } catch (error) {
    console.error(
      "[community-home] read-time schedule flush failed:",
      error instanceof Error ? error.message : error,
    );
  }
}

/**
 * Delete uploads nothing claimed. A row the scanner quarantined is unclaimed
 * and unverified too, and is the one this must not take: it is the evidence a
 * moderator is being sent to look at. `sweepQuarantinedCommunityHomeMedia`
 * owns those rows instead.
 */
export async function sweepOrphanedCommunityHomeMedia(): Promise<number> {
  if (!isStorageConfigured()) {
    return 0;
  }
  const result = await getPool().query<{ id: string; storage_key: string }>(
    `SELECT id, storage_key FROM community_home_media_uploads
      WHERE claimed_post_id IS NULL
        AND verified_at IS NULL
        AND quarantined_at IS NULL
        AND created_at < NOW() - $1::interval
      ORDER BY created_at ASC
      LIMIT $2`,
    [ORPHAN_GRACE, SWEEP_BATCH],
  );
  let deleted = 0;
  for (const row of result.rows) {
    try {
      await deleteObject(row.storage_key);
    } catch {
      // Still drop the row — an unreachable object is not worth keeping.
    }
    await getPool().query(
      `DELETE FROM community_home_media_uploads WHERE id = $1`,
      [row.id],
    );
    deleted += 1;
  }
  return deleted;
}

/** Re-export for WS notify helpers. */
export { listServerMemberIds };
