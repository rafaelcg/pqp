import { PANE_HEADER_REDESIGN, PANE_HEADER_TITLE_REDESIGN } from "@/components/ui/pane-header";
import {
  bauPostPath,
  communityLinksWithoutSupport,
  communitySupportOf,
  parseCommunityLink,
  parseCommunitySupport,
  type Channel,
  type CommunityHomeMediaKind,
  type CommunityLink,
  type Gif,
  type PublicUser,
  type Server,
} from "@pqp/shared";
import {
  CalendarClock,
  Eye,
  Flag,
  Heart,
  Image as ImageIcon,
  Link2,
  Lock,
  LockOpen,
  Menu as MenuIcon,
  MessageCircle,
  MoreHorizontal,
  Paperclip,
  Pencil,
  Pin,
  PinOff,
  Play,
  Plus,
  RotateCcw,
  Send,
  Share2,
  Forward,
  Smile,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { ImagePlay } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  CommunityIdentityHeader,
  CommunityIdentityRail,
  type CommunityIdentityDraft,
} from "@/components/communities/community-identity-header";
import { supportDraftOf } from "@/components/communities/community-support-field";
import { EmojiPickerPanel } from "@/components/chat/emoji-picker";
import { GifPickerPanel } from "@/components/chat/gif-picker";
import { GifAttachment } from "@/components/chat/message-list";
import { ReportDialog, type ReportTarget } from "@/components/chat/report-dialog";
import { UserAvatar } from "@/components/user/user-avatar";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Menu } from "@/components/ui/menu";
import {
  ApiError,
  createCommunityHomeComment,
  createCommunityHomePost,
  deleteCommunityHomeComment,
  deleteCommunityHomePost,
  fetchCommunityHomeComments,
  fetchCommunityHomeDrafts,
  fetchCommunityHomePost,
  fetchCommunityHomePosts,
  deleteServerImage,
  pinCommunityHomePost,
  publishCommunityHomePost,
  scheduleCommunityHomePost,
  toggleCommunityHomeLike,
  unpublishCommunityHomePost,
  updateCommunityHomePost,
  updateCommunitySettings,
} from "@/lib/api";
import { uploadServerImage } from "@/lib/server-image-upload";
import {
  COMMUNITY_HOME_BODY_MAX,
  COMMUNITY_HOME_COMMENT_MAX,
  COMMUNITY_HOME_MAX_BYTES,
  COMMUNITY_HOME_TEASER_MAX,
  COMMUNITY_HOME_TITLE_MAX,
  communityHomeEmbedMedia,
  communityHomeEmbedUrl,
  composeSubmitEmbedUrl,
  createPickSequence,
  displayFields,
  formatHomeBytes,
  isCommunityHomeEmbedKind,
  isHomeVideoFile,
  isPostLockedForViewer,
  isRealHomeImage,
  loadCommunityHomeViewerMode,
  lockedPostSummary,
  parseCommunityHomeEmbed,
  readShowOriginal,
  resolveComposeEmbedUrl,
  saveCommunityHomeViewerMode,
  uploadHomeMedia,
  writeShowOriginal,
  youtubePosterUrl,
  type CommunityHomeComment,
  type CommunityHomeMedia,
  type CommunityHomeMobileRendition,
  type CommunityHomePost,
  type CommunityHomeViewerMode,
  type CommunityHomeVisibility,
  type UploadedHomeMedia,
} from "@/lib/community-home";
import { toDisplayBody, toStoredBody } from "@/lib/community-home/channel-refs";
import { gifMessageMedia } from "@/lib/gif-media";
import { Checkbox } from "@/components/ui/checkbox";
import { FileDropOverlay } from "@/components/ui/file-drop-overlay";
import { MENU_HEADING_REDESIGN, MENU_SEPARATOR } from "@/components/ui/menu-items";
import { useFileDropZone } from "@/hooks/use-file-drop-zone";
import { useTranslation, type MessageKey, type MessageVars } from "@/lib/i18n";
import { OpenNavBadge, OpenNavGlyph, useOpenNavLabel } from "@/components/layout/phone-menu";
import { intlLocale, type Locale } from "@/lib/locale";
import { cn } from "@/lib/utils";
import {
  ChannelPickerHint,
  ChannelRefsProvider,
  ChannelText,
  useChannelPicker,
} from "./community-home-channel-refs";
import { CommunityHomeComposeEmbed } from "./community-home-compose-embed";
import {
  coverForCreate,
  coverForPreview,
  coverForUpdate,
  type CoverDraft,
} from "@/lib/community-home/cover";
import { ComposeCover } from "./community-home-compose-cover";
import { ComposeMobileRendition } from "./community-home-compose-mobile";
import { UnlockedMedia } from "./community-home-media";
import { RetryFailedMedia } from "./retry-failed-media";
import { VipUnlockCard } from "./community-home-vip-unlock";
import { Badge } from "@/components/ui/badge";
import { BauPlusMembershipStrip } from "@/components/bau-plus/bau-plus-membership-strip";
import { BauPlusPayDialog } from "@/components/bau-plus/bau-plus-pay-dialog";
import { BauPlusPaywall } from "@/components/bau-plus/bau-plus-paywall";
import { onBauPayRequest, onBauPlusUpdate, takeBauPayRequest } from "@/lib/bau-plus/updates";
import { useBauOffer } from "@/lib/bau-plus/use-bau-offer";
import { requestSettingsSection } from "@/lib/settings-request";
import { BauShareButton } from "./community-home-share-public";
import {
  ComposeTranslationNote,
  TranslationNote,
} from "./community-home-translation";
import {
  CommunityHomeIntroCard,
  CommunityHomeStaffGuide,
} from "./community-home-onboarding";
import { OverviewStartHere } from "./overview-start-here";
import {
  BauFollowButton,
  BauFollowDialog,
  BauFollowersDialog,
  useBauFollowState,
} from "./bau-follow";
import { CommunityHomeShareDialog } from "./community-home-share-dialog";
import { pickAnnounceChannel, shareableChannels } from "@/lib/community-home/announce";
import { badgeRedesignClasses } from "@/components/ui/badge";

/**
 * Baú: the durable media feed of a server. Posts, likes, flat comments,
 * a staff composer with preview and schedule. Everything here is read from
 * and written to the API; the component owns no truth of its own beyond
 * what is in flight.
 *
 * Shape of the pane (chrome lock):
 *   community  cover is the top of the pane; staff Novo post / overflow /
 *              Edit page sit on it. No Discord channel header. Save/cancel
 *              is a mode bar only while editing the page.
 *   private    slim Baú header · staff Novo post · overflow
 *   never      Feed|Compose|Drafts tabs, a viewer row, or a FAB
 *   body       intro · posts · empty states; compose/drafts via pen/overflow
 *
 * Comments are deliberately not chat. A card shows 0–2 teasers (owner reply
 * else oldest, 2-line clamp); the rest opens on detail tap.
 */

type Props = {
  /**
   * A strip drawn under the pane header, above the feed: the arrival banner
   * for somebody who just joined (a server with Baú on lands a new member
   * here, not in a channel).
   */
  banner?: ReactNode;
  serverId: string;
  serverName: string;
  server: Server;
  feedAvailable: boolean;
  /** The signed-in person, for the composer preview and optimistic comments. */
  me: PublicUser;
  /** Real manage-server bit. VIP cargo alone cannot publish. */
  canManageServer: boolean;
  isOwner: boolean;
  isVip: boolean;
  /** `COMMUNITY_HOME_VIP_ENABLED` from the config endpoint. */
  vipEnabled: boolean;
  /** Object storage configured on the API, so file uploads are possible. */
  mediaEnabled: boolean;
  /** `preferences.communityHomeIntroDismissedAt` is set. */
  introDismissed: boolean;
  onDismissIntro: () => void;
  onOpenNav?: () => void;
  /** Instance `COMMUNITY_HOME_ENABLED`. Hides the dead "Turn Baú on" path. */
  homeFeatureOn: boolean;
  /** Visible channels of this server. Start here picks from them. */
  channels?: readonly Channel[];
  /** Opens a Start here destination. Same path as the channel list. */
  onOpenChannel?: (channelId: string) => void;
  /** Opens community settings so staff can turn Baú on from the poster. */
  onOpenServerSettings?: () => void;
  /** Cover, icon, tagline, about, links: keep the rail in sync after a save. */
  onServerUpdated?: (server: Server) => void;
  /** Bumped by App on `community-home-update` for this server. */
  refreshSignal?: number;
  /**
   * Whether the caller may speak in a channel. Keeps the share picker and the
   * announce default honest; the server still decides for real.
   */
  canSendInChannel?: (channelId: string) => boolean;
  /**
   * Encaminhar (`forward_messages`): opens the forward picker for a post.
   * Absent while the flag is off, which hides the action for everybody.
   */
  onForwardPost?: (post: CommunityHomePost) => void;
  /**
   * A post to scroll to and highlight (a Baú permalink or a card in chat).
   * `focusNonce` changes on every follow, so the same card clicked twice
   * scrolls twice.
   */
  focusPostId?: string | null;
  focusNonce?: number;
  /**
   * Bumped by the sidebar's "Postar no Baú" (empty Baú, staff): open the
   * composer. Zero, the initial value, opens nothing.
   */
  composeNonce?: number;
};

type StaffTab = "feed" | "compose" | "drafts";

// ------------------------------------------------------------------ helpers

function relativeDayLabel(
  iso: string,
  t: (key: MessageKey, vars?: MessageVars) => string,
  locale: Locale,
): string {
  const posted = new Date(iso);
  if (Number.isNaN(posted.getTime())) {
    return "";
  }
  const startPosted = new Date(
    posted.getFullYear(),
    posted.getMonth(),
    posted.getDate(),
  );
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const dayDiff = Math.round(
    (startToday.getTime() - startPosted.getTime()) / (24 * 60 * 60 * 1000),
  );
  if (dayDiff <= 0) {
    return t("time.today");
  }
  if (dayDiff === 1) {
    return t("time.yesterday");
  }
  if (dayDiff <= 7) {
    return t("communityHome.postedDays", { count: dayDiff });
  }
  return posted.toLocaleDateString(intlLocale(locale));
}

// In the app's language, not the browser's, and with the zone named: staff in
// London and in São Paulo read the same post, so a bare "00:00" is ambiguous.
export function scheduledLabel(iso: string, timezone: string | null, locale: Locale): string {
  const date = new Date(iso);
  try {
    return new Intl.DateTimeFormat(intlLocale(locale), {
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
      ...(timezone ? { timeZone: timezone } : {}),
    }).format(date);
  } catch {
    return date.toLocaleString(intlLocale(locale));
  }
}

/**
 * Put a picked emoji where the caret is, not at the end. Returns the new
 * value and where the caret should land, so the caller can restore it after
 * React re-renders the controlled field.
 */
function insertAtCaret(
  field: HTMLInputElement | HTMLTextAreaElement | null,
  value: string,
  insert: string,
): { next: string; caret: number } {
  const start = field?.selectionStart ?? value.length;
  const end = field?.selectionEnd ?? value.length;
  return {
    next: value.slice(0, start) + insert + value.slice(end),
    caret: start + insert.length,
  };
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    return error.message;
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return fallback;
}

function communityLinksOf(
  server: Pick<Server, "communityLinks">,
): Server["communityLinks"] {
  return server.communityLinks ?? [];
}

function identityDraftFrom(server: Server): CommunityIdentityDraft {
  return {
    tagline: server.communityTagline ?? "",
    about: server.communityAbout ?? "",
    linkUrls: communityLinksWithoutSupport(communityLinksOf(server)).map(
      (link) => link.url ?? "",
    ),
    supportText: supportDraftOf(communitySupportOf(communityLinksOf(server))),
  };
}

function identityDraftDirty(
  server: Server,
  draft: CommunityIdentityDraft,
): boolean {
  const links = draft.linkUrls.map((url) => url.trim()).filter(Boolean);
  return (
    (draft.tagline.trim() || null) !== (server.communityTagline ?? null) ||
    (draft.about.trim() || null) !== (server.communityAbout ?? null) ||
    JSON.stringify(links) !==
      JSON.stringify(
        communityLinksWithoutSupport(communityLinksOf(server)).map(
          (link) => link.url,
        ),
      ) ||
    draft.supportText.trim() !==
      supportDraftOf(communitySupportOf(communityLinksOf(server)))
  );
}

function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** `datetime-local` wants `YYYY-MM-DDTHH:mm` in local time. */
function toLocalInputValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function defaultScheduleValue(): string {
  const next = new Date(Date.now() + 60 * 60 * 1000);
  next.setMinutes(0, 0, 0);
  return toLocalInputValue(next);
}

// -------------------------------------------------------------------- media

function LockedMedia({
  posterUrl,
  mediaKind,
}: {
  posterUrl: string | null;
  /** From `post.lockedHint`: the plate takes the shape of the hidden media. */
  mediaKind: CommunityHomeMediaKind | null;
}) {
  const { t } = useTranslation();
  const KindIcon =
    mediaKind === "image" || mediaKind === "instagram"
      ? ImageIcon
      : mediaKind === "file"
        ? Paperclip
        : mediaKind
          ? Play
          : null;
  return (
    <div
      className="relative aspect-video overflow-hidden bg-surface-0"
      data-home-locked-media
      data-home-locked-kind={mediaKind ?? undefined}
    >
      <div
        className="absolute inset-0 bg-[repeating-linear-gradient(135deg,var(--color-surface-3)_0_10px,transparent_10px_20px)] opacity-80"
        aria-hidden
      />
      {posterUrl ? (
        <img
          src={posterUrl}
          alt=""
          className="absolute inset-0 h-full w-full object-cover"
          data-home-locked-poster
        />
      ) : null}
      <div className="absolute inset-0 bg-ink/45" aria-hidden />
      {KindIcon && (
        <span
          aria-hidden
          className="absolute left-1/2 top-1/2 grid h-14 w-14 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-ink/70 text-paper backdrop-blur-sm"
        >
          <KindIcon className="h-6 w-6" />
        </span>
      )}
      <span
        className="absolute bottom-3 left-3 inline-flex items-center gap-1.5 rounded-full bg-ink/85 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-paper redesign:normal-case redesign:tracking-normal redesign:text-[length:var(--badge-text)]"
        data-home-locked-badge
      >
        <Lock className="h-3 w-3" aria-hidden />
        {t("communityHome.lockedBadge")}
      </span>
    </div>
  );
}

function LockedBodyBlur() {
  return (
    <div className="mt-4 space-y-2" data-home-locked-blur aria-hidden>
      <div className="h-3 w-full rounded bg-surface-3/90 blur-[2px]" />
      <div className="h-3 w-5/6 rounded bg-surface-3/80 blur-[2px]" />
      <div className="h-3 w-2/3 rounded bg-surface-3/70 blur-[2px]" />
    </div>
  );
}

// ----------------------------------------------------------------- comments

/**
 * The comment's overflow menu. Today its only row is "Denunciar", offered to
 * everybody but the author (the server refuses your own words anyway). The
 * trigger is a quiet icon in the comment's header, the same weight as delete.
 */
function CommentMenu({ onReport }: { onReport: () => void }) {
  const { t } = useTranslation();
  return (
    <Menu
      align="end"
      items={[
        {
          id: "report",
          label: t("communityHome.report.comment"),
          icon: Flag,
          onSelect: onReport,
        },
      ]}
    >
      <button
        type="button"
        className="shrink-0 rounded p-0.5 text-paper-muted hover:text-paper"
        aria-label={t("communityHome.report.commentMenu")}
        title={t("communityHome.report.commentMenu")}
        data-home-comment-menu
      >
        <MoreHorizontal className="h-3.5 w-3.5" aria-hidden />
      </button>
    </Menu>
  );
}

function CommentRow({
  comment,
  canDelete,
  onDelete,
  onReport,
}: {
  comment: CommunityHomeComment;
  canDelete: boolean;
  onDelete: () => void;
  /** Absent for your own comment. */
  onReport?: () => void;
}) {
  const { t, locale } = useTranslation();
  return (
    <li className="flex gap-2.5" data-home-comment>
      <UserAvatar
        name={comment.author.displayName}
        avatarUrl={comment.author.avatarUrl}
        className="mt-0.5 h-6 w-6"
        fallbackClassName="bg-ink-4 text-[10px] text-paper"
        rounded="full"
      />
      <div className="min-w-0 flex-1 rounded-lg bg-ink/60 px-3 py-2 text-sm redesign:rounded-[var(--radius-card)] redesign:bg-[color:var(--card-row-hover)] redesign:text-[0.8125rem]">
        <div className="mb-0.5 flex items-center gap-2">
          <span className="truncate font-semibold">
            {comment.author.displayName}
          </span>
          <span className="shrink-0 text-[11px] text-paper-muted">
            {relativeDayLabel(comment.createdAt, t, locale)}
          </span>
          <span className="ml-auto flex shrink-0 items-center gap-1">
            {onReport && <CommentMenu onReport={onReport} />}
            {canDelete && (
              <button
                type="button"
                className="shrink-0 rounded p-0.5 text-paper-muted hover:text-danger redesign:rounded-full redesign:focus-visible:outline-none redesign:focus-visible:ring-2 redesign:focus-visible:ring-[color:var(--color-focus-ring)]"
                aria-label={t("communityHome.comments.delete")}
                title={t("communityHome.comments.delete")}
                onClick={onDelete}
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden />
              </button>
            )}
          </span>
        </div>
        {/* A comment that is nothing but a GIF link is media, not prose —
            the same rule chat uses, and the same renderer. */}
        {gifMessageMedia(comment.body) ? (
          <GifAttachment media={gifMessageMedia(comment.body)!} />
        ) : (
          <p className="whitespace-pre-wrap break-words text-paper-muted redesign:text-text-secondary">
            {comment.body}
          </p>
        )}
      </div>
    </li>
  );
}

/**
 * Comments under a published post.
 *
 * Card: 0–2 teasers (API-ordered: owner reply else oldest), 2-line clamp.
 * Detail tap expands the full list + composer. Not a newest accordion.
 */
function CommentsBlock({
  post,
  me,
  canManageServer,
  onPatch,
}: {
  post: CommunityHomePost;
  me: PublicUser;
  canManageServer: boolean;
  onPatch: (patch: Partial<CommunityHomePost>) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [all, setAll] = useState<CommunityHomeComment[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [gifOpen, setGifOpen] = useState(false);
  const [reportTarget, setReportTarget] = useState<ReportTarget | null>(null);
  /**
   * Which way the GIF panel opens. A comment box can sit anywhere in a
   * scrolling feed, unlike the chat composer which is always at the bottom,
   * so "always upward" put the panel off the top of the pane on the first
   * post. Measured when it opens: below if there is room, above otherwise.
   */
  const [gifBelow, setGifBelow] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const pickerAnchorRef = useRef<HTMLDivElement>(null);

  const teasers = post.commentsEnabled
    ? post.commentTeaser.slice(0, 2)
    : [];
  const shown = expanded && all ? all : teasers;
  const hiddenCount = Math.max(0, post.commentCount - teasers.length);

  async function expand() {
    if (expanded) {
      setExpanded(false);
      return;
    }
    setExpanded(true);
    if (all) {
      return;
    }
    setLoading(true);
    try {
      const { comments } = await fetchCommunityHomeComments(
        post.serverId,
        post.id,
      );
      setAll(comments);
    } catch (error) {
      setError(errorMessage(error, t("communityHome.error.generic")));
      setExpanded(false);
    } finally {
      setLoading(false);
    }
  }

  async function send(body: string) {
    if (!body || sending) {
      return;
    }
    setSending(true);
    setError(null);
    try {
      const { comment } = await createCommunityHomeComment(
        post.serverId,
        post.id,
        { body },
      );
      setDraft("");
      // Keep card teasers stable (oldest/owner set from the API). New words
      // land in the detail list; refill the teaser only when still under 2.
      const teaser =
        post.commentTeaser.length < 2
          ? [...post.commentTeaser, comment].slice(0, 2)
          : post.commentTeaser;
      onPatch({ commentTeaser: teaser, commentCount: post.commentCount + 1 });
      setAll((previous) => (previous ? [...previous, comment] : previous));
    } catch (error) {
      setError(errorMessage(error, t("communityHome.error.generic")));
    } finally {
      setSending(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void send(draft.trim());
  }

  function addEmoji(emoji: string) {
    const { next, caret } = insertAtCaret(inputRef.current, draft, emoji);
    setDraft(next);
    setEmojiOpen(false);
    // After React writes the controlled value, put the caret back where the
    // emoji went rather than at the end of the line.
    window.setTimeout(() => {
      const field = inputRef.current;
      field?.focus();
      field?.setSelectionRange(caret, caret);
    }, 0);
  }

  async function remove(comment: CommunityHomeComment) {
    try {
      await deleteCommunityHomeComment(post.serverId, post.id, comment.id);
      onPatch({
        commentTeaser: post.commentTeaser.filter((c) => c.id !== comment.id),
        commentCount: Math.max(0, post.commentCount - 1),
      });
      setAll((previous) =>
        previous ? previous.filter((c) => c.id !== comment.id) : previous,
      );
    } catch (error) {
      setError(errorMessage(error, t("communityHome.error.generic")));
    }
  }

  function reportComment(comment: CommunityHomeComment) {
    setReportTarget({
      kind: "bau_comment",
      commentId: comment.id,
      subjectName: comment.author.displayName,
    });
  }

  return (
    <div className="mt-3 border-t border-ink-4/60 pt-3 redesign:border-[color:var(--card-border)] redesign:pt-4" data-home-comments>
      <ReportDialog target={reportTarget} onClose={() => setReportTarget(null)} />
      {!expanded && teasers.length > 0 && (
        <ul className="space-y-1.5" data-home-comment-teaser>
          {teasers.map((comment) => (
            <li
              key={comment.id}
              className="rounded-lg bg-ink/60 px-3 py-2 text-sm redesign:rounded-[var(--radius-card)] redesign:bg-[color:var(--card-row-hover)] redesign:text-[0.8125rem]"
            >
              <div className="flex items-center gap-2">
                <p className="min-w-0 flex-1 truncate font-semibold text-paper redesign:text-text">
                  {comment.author.displayName}
                </p>
                {comment.author.id !== me.id && (
                  <CommentMenu onReport={() => reportComment(comment)} />
                )}
              </div>
              {gifMessageMedia(comment.body) ? (
                <GifAttachment media={gifMessageMedia(comment.body)!} />
              ) : (
                <p className="line-clamp-2 text-paper-muted redesign:text-text-secondary">{comment.body}</p>
              )}
            </li>
          ))}
        </ul>
      )}

      {expanded && shown.length > 0 && (
        <ul className="space-y-2">
          {shown.map((comment) => (
            <CommentRow
              key={comment.id}
              comment={comment}
              canDelete={canManageServer || comment.author.id === me.id}
              onDelete={() => void remove(comment)}
              onReport={
                comment.author.id === me.id
                  ? undefined
                  : () => reportComment(comment)
              }
            />
          ))}
        </ul>
      )}

      {(hiddenCount > 0 || expanded) && (
        <button
          type="button"
          className="mt-2 text-xs text-paper-muted hover:text-paper redesign:text-[13px] redesign:text-text-secondary redesign:hover:text-text"
          onClick={() => void expand()}
          disabled={loading}
          data-home-comments-toggle
          data-home-comments-open
        >
          {expanded
            ? t("communityHome.comments.showLess")
            : t("communityHome.comments.viewAll", { count: post.commentCount })}
        </button>
      )}

      {!post.commentsEnabled ? (
        <p className="mt-2 text-xs text-paper-muted redesign:text-[13px] redesign:text-text-secondary" data-home-comments-off>
          {t("communityHome.comments.off")}
        </p>
      ) : (
        <form className="mt-2 flex items-center gap-2 redesign:max-sm:flex-wrap" onSubmit={submit}>
          {/* On a phone the field takes its own row under the redesign, so
              it stays wide enough to read; the tools and send sit under it. */}
          <input
            ref={inputRef}
            className="min-w-0 flex-1 redesign:max-sm:basis-full rounded-lg border border-ink-4 bg-ink px-3 py-1.5 text-sm placeholder:text-paper-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal/60 redesign:h-[var(--control-md)] redesign:rounded-full redesign:border-[color:var(--input-border)] redesign:bg-[color:var(--input-bg)] redesign:px-[var(--input-px)] redesign:placeholder:text-text-tertiary redesign:focus-visible:ring-offset-2 redesign:focus-visible:ring-offset-ring-offset redesign:focus-visible:ring-[color:var(--input-ring,var(--color-focus-ring))]"
            value={draft}
            maxLength={COMMUNITY_HOME_COMMENT_MAX}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={t("communityHome.comments.placeholder")}
            data-home-comment-input
          />
          {/* Anchored to this box: both panels place themselves against their
              parent, so they open above the comment row rather than at the
              bottom of the feed. */}
          <div
            ref={pickerAnchorRef}
            className="relative flex shrink-0 items-center gap-0.5 redesign:max-sm:ml-auto"
          >
            <button
              type="button"
              aria-label={t("composer.addEmoji")}
              title={t("composer.addEmoji")}
              className="rounded-md p-1.5 text-paper-muted hover:bg-ink-4 hover:text-paper redesign:rounded-full redesign:p-2 redesign:text-text-secondary redesign:h-9 redesign:w-9 redesign:inline-flex redesign:items-center redesign:justify-center redesign:p-0 redesign:hover:bg-[color:var(--call-control-hover)] redesign:hover:text-text"
              onClick={() => {
                setGifOpen(false);
                setEmojiOpen((open) => !open);
              }}
              data-home-comment-emoji
            >
              <Smile className="h-4 w-4" aria-hidden />
            </button>
            <button
              type="button"
              aria-label={t("composer.addGif")}
              title={t("composer.addGif")}
              className="rounded-md p-1.5 text-paper-muted hover:bg-ink-4 hover:text-paper redesign:rounded-full redesign:p-2 redesign:text-text-secondary redesign:h-9 redesign:w-9 redesign:inline-flex redesign:items-center redesign:justify-center redesign:p-0 redesign:hover:bg-[color:var(--call-control-hover)] redesign:hover:text-text"
              onClick={() => {
                setEmojiOpen(false);
                const rect = pickerAnchorRef.current?.getBoundingClientRect();
                // 22rem panel plus a margin; below only when it fits there.
                setGifBelow(
                  rect ? window.innerHeight - rect.bottom > 380 : false,
                );
                setGifOpen((open) => !open);
              }}
              data-home-comment-gif
            >
              <ImagePlay className="h-4 w-4" aria-hidden />
            </button>
            {emojiOpen && (
              <EmojiPickerPanel
                onSelect={addEmoji}
                onClose={() => setEmojiOpen(false)}
              />
            )}
            {gifOpen && (
              <GifPickerPanel
                className={cn(
                  "absolute right-0",
                  gifBelow
                    ? "top-[calc(100%+0.5rem)]"
                    : "bottom-[calc(100%+0.5rem)]",
                )}
                onSelect={(gif: Gif) => {
                  setGifOpen(false);
                  // The URL is the whole comment, which is what makes it
                  // render as the GIF rather than as a link.
                  void send(gif.url);
                }}
                onClose={() => setGifOpen(false)}
              />
            )}
          </div>
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            disabled={!draft.trim() || sending}
            className="redesign:h-[var(--control-md)]"
          >
            {t("communityHome.comments.submit")}
          </Button>
        </form>
      )}
      {error && <p className="mt-1 text-xs text-danger">{error}</p>}
    </div>
  );
}

// -------------------------------------------------------------------- card

type PostCardProps = {
  post: CommunityHomePost;
  me: PublicUser;
  locked: boolean;
  canManageServer: boolean;
  vipEnabled: boolean;
  /** Staff list of drafts and scheduled posts, with its own actions. */
  mode?: "feed" | "drafts" | "preview";
  onPatch?: (patch: Partial<CommunityHomePost>) => void;
  onEdit?: (post: CommunityHomePost) => void;
  onDelete?: (post: CommunityHomePost) => void;
  onPublishNow?: (post: CommunityHomePost) => void;
  onUnpublish?: (post: CommunityHomePost) => void;
  onTogglePin?: (post: CommunityHomePost) => void;
  onToggleLock?: (post: CommunityHomePost) => void;
  /** Staff: post this into a channel as a card. */
  onShare?: (post: CommunityHomePost) => void;
  onCopyLink?: (post: CommunityHomePost) => void;
  /** Encaminhar: any reader, any published post. Absent while the flag is off. */
  onForward?: (post: CommunityHomePost) => void;
  /** Followed from a permalink or a chat card: ring it for a moment. */
  highlighted?: boolean;
  /**
   * The server's support link (`communitySupportOf`): what the locked card's
   * "Apoiar" opens. Absent or null and the card has no button.
   */
  support?: CommunityLink | null;
  /** Funnel events for the locked card; see `VipUnlockCard`. */
  onSupportView?: () => void;
  onSupportClick?: () => void;
  /**
   * Baú+: what a locked card shows instead of the support-link card when the
   * server sells VIP in pqp (`BauPlusPaywall`). Absent, the card is as before.
   */
  unlock?: ReactNode;
};

/**
 * One post. Exported for the unit test, which renders it without the feed's
 * network around it.
 *
 * Media (or a 16:9 lock plate) sits flush at the top, then a display title,
 * a quiet date, the body or a public teaser, then likes and the comment
 * count. The page is the creator, so there is no member-facing author row.
 * NO "FREE" CHIP. Free is the default and needs no label. Locked is a badge
 * on the plate (or by the date on a text-only VIP post), never a paywall
 * rail.
 */
export function PostCard({
  post,
  me,
  locked,
  canManageServer,
  vipEnabled,
  mode = "feed",
  onPatch,
  onEdit,
  onDelete,
  onPublishNow,
  onUnpublish,
  onTogglePin,
  onToggleLock,
  onShare,
  onCopyLink,
  onForward,
  highlighted = false,
  support = null,
  onSupportView,
  onSupportClick,
  unlock,
}: PostCardProps) {
  const { t, locale } = useTranslation();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [liking, setLiking] = useState(false);
  // An automatic translation can be flipped back to the author's words, per
  // post, and the choice lasts the session. The lock is not involved: the API
  // already stripped what this viewer may not read from BOTH versions.
  const [showOriginal, setShowOriginal] = useState(() =>
    post.translation ? readShowOriginal(post.id) : false,
  );
  const view = displayFields(post, showOriginal);
  const summary = lockedPostSummary(view);
  const isPreview = mode === "preview";
  const interactive = mode === "feed" && post.status === "published";
  const showLockPlate = locked && post.hasMedia;
  const showMedia = !locked && post.media;
  // A file post opens with a one-line row, not a picture: the menu sits in
  // that row beside the download link instead of floating over it.
  const fileRow = Boolean(showMedia && post.media?.kind === "file");
  const posterUrl =
    post.posterUrl ??
    (post.media?.kind === "youtube"
      ? youtubePosterUrl(post.media.youtubeUrl)
      : null);
  const showStaffMenu =
    canManageServer &&
    !isPreview &&
    Boolean(
      onEdit ||
        onDelete ||
        onTogglePin ||
        onPublishNow ||
        onUnpublish ||
        onToggleLock ||
        onShare ||
        onCopyLink ||
        onForward,
    );
  // Denunciar, for anybody who READS the post and did not write it. The server
  // enforces the same rules (a locked post, a draft and your own post are all
  // a 404), so this only keeps the button from offering what would fail.
  const canReport =
    mode === "feed" &&
    post.status === "published" &&
    !locked &&
    post.author.id !== me.id;
  const showCardMenu = showStaffMenu || canReport;
  // A member's menu is one row, so it only nudges the first line clear of the
  // corner button instead of narrowing the whole card the way staff's does.
  const memberMenuOnly = canReport && !showStaffMenu;

  useEffect(() => {
    if (!confirmDelete) {
      return;
    }
    const timer = setTimeout(() => setConfirmDelete(false), 4000);
    return () => clearTimeout(timer);
  }, [confirmDelete]);

  async function like() {
    if (liking || isPreview || !onPatch) {
      return;
    }
    setLiking(true);
    const wasLiked = post.likedByMe;
    onPatch({
      likedByMe: !wasLiked,
      likeCount: Math.max(0, post.likeCount + (wasLiked ? -1 : 1)),
    });
    try {
      const result = await toggleCommunityHomeLike(post.serverId, post.id);
      onPatch({ likedByMe: result.liked, likeCount: result.likeCount });
    } catch {
      onPatch({ likedByMe: wasLiked, likeCount: post.likeCount });
    } finally {
      setLiking(false);
    }
  }

  return (
    <article
      className={cn(
        "relative scroll-mt-4 overflow-hidden rounded-2xl border border-border bg-surface-1 transition-shadow duration-[var(--duration-slow)]",
        // A card on the card tokens at the pane's radius under the redesign.
        "redesign:rounded-[var(--radius-pane)] redesign:border-[color:var(--card-border)] redesign:bg-[color:var(--card-bg)]",
        isPreview && "border-dashed border-accent/40",
        highlighted &&
          "border-accent/60 shadow-[0_0_0_2px_var(--color-accent),0_0_32px_var(--glow-accent)]",
      )}
      data-home-post
      data-home-post-id={post.id}
      data-home-post-visibility={post.visibility}
      data-home-post-status={post.status}
      data-home-post-locked={locked ? "1" : "0"}
    >
      {showLockPlate && (
        <LockedMedia
          posterUrl={posterUrl}
          mediaKind={post.lockedHint?.mediaKind ?? null}
        />
      )}
      {showMedia && post.media ? (
        <RetryFailedMedia media={post.media}>
          <UnlockedMedia
            media={post.media}
            flush
            reserveCorner={showCardMenu}
            captions={
              post.captions && !isPreview
                ? {
                    serverId: post.serverId,
                    postId: post.id,
                    sourceLang: post.captions.sourceLang,
                    durationMs: post.captions.durationMs,
                  }
                : null
            }
          />
        </RetryFailedMedia>
      ) : null}
      {showCardMenu && (
        <div
          className={cn(
            "absolute z-10",
            fileRow ? "right-2 top-1" : "right-3 top-3",
          )}
        >
          <button
            type="button"
            className={cn(
              "inline-flex h-8 w-8 items-center justify-center rounded-md",
              showLockPlate || (showMedia && !fileRow)
                ? "bg-ink/65 text-paper hover:bg-ink/85"
                : "text-paper-muted hover:bg-ink-4 hover:text-paper",
              // A round ghost under the redesign; glass on a picture.
              "redesign:rounded-full redesign:focus-visible:outline-none redesign:focus-visible:ring-2 redesign:focus-visible:ring-[color:var(--color-focus-ring)]",
              showLockPlate || (showMedia && !fileRow)
                ? "redesign:bg-[color:var(--call-badge-bg)] redesign:text-[color:var(--call-badge-text)]"
                : "redesign:text-text-secondary redesign:hover:bg-[color:var(--call-control-hover)] redesign:hover:text-text",
            )}
            aria-label={t("communityHome.cardMenu")}
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((open) => !open)}
            data-home-card-menu
          >
            <MoreHorizontal className="h-4 w-4" aria-hidden />
          </button>
          <div
            className={cn(
              "absolute right-0 z-20 mt-1 w-48 rounded-lg border border-ink-4 bg-ink-2 p-1 shadow-xl",
              // The popover's panel under the redesign.
              "redesign:w-52 redesign:rounded-[var(--popover-radius)] redesign:border-[color:var(--popover-border)] redesign:bg-[color:var(--popover-surface)] redesign:p-[var(--menu-pad,0.25rem)] redesign:shadow-[var(--popover-shadow)]",
              !menuOpen && "hidden",
            )}
            data-home-card-menu-panel
          >
            {mode === "drafts" && post.status === "draft" && onPublishNow && (
              <button
                type="button"
                className="w-full rounded-md px-2 py-1.5 text-left text-xs redesign:rounded-[var(--menu-row-radius,0.5rem)] redesign:px-2.5 redesign:py-[var(--menu-row-py,0.375rem)] redesign:text-[0.8125rem] redesign:text-text redesign:hover:bg-[color:var(--menu-row-hover)] redesign:hover:text-text text-paper hover:bg-ink-3"
                onClick={() => onPublishNow(post)}
                data-home-publish-now
              >
                {t("communityHome.drafts.publishNow")}
              </button>
            )}
            {mode === "drafts" && post.status === "scheduled" && onUnpublish && (
              <button
                type="button"
                className="w-full rounded-md px-2 py-1.5 text-left text-xs redesign:rounded-[var(--menu-row-radius,0.5rem)] redesign:px-2.5 redesign:py-[var(--menu-row-py,0.375rem)] redesign:text-[0.8125rem] redesign:text-text redesign:hover:bg-[color:var(--menu-row-hover)] redesign:hover:text-text text-paper-muted hover:bg-ink-3 hover:text-paper"
                onClick={() => onUnpublish(post)}
                title={t("communityHome.drafts.unscheduleHint")}
              >
                {t("communityHome.drafts.unschedule")}
              </button>
            )}
            {showStaffMenu && onForward && post.status === "published" && (
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs redesign:rounded-[var(--menu-row-radius,0.5rem)] redesign:px-2.5 redesign:py-[var(--menu-row-py,0.375rem)] redesign:text-[0.8125rem] redesign:text-text redesign:hover:bg-[color:var(--menu-row-hover)] redesign:hover:text-text text-paper-muted hover:bg-ink-3 hover:text-paper"
                onClick={() => {
                  setMenuOpen(false);
                  onForward(post);
                }}
                data-home-forward-menu
              >
                <Forward className="h-3.5 w-3.5" aria-hidden />
                {t("forward.action")}
              </button>
            )}
            {onShare && post.status === "published" && (
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs redesign:rounded-[var(--menu-row-radius,0.5rem)] redesign:px-2.5 redesign:py-[var(--menu-row-py,0.375rem)] redesign:text-[0.8125rem] redesign:text-text redesign:hover:bg-[color:var(--menu-row-hover)] redesign:hover:text-text text-paper-muted hover:bg-ink-3 hover:text-paper"
                onClick={() => {
                  setMenuOpen(false);
                  onShare(post);
                }}
                data-home-share
              >
                <Share2 className="h-3.5 w-3.5" aria-hidden />
                {t("communityHome.share.menu")}
              </button>
            )}
            {onCopyLink && post.status === "published" && (
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs redesign:rounded-[var(--menu-row-radius,0.5rem)] redesign:px-2.5 redesign:py-[var(--menu-row-py,0.375rem)] redesign:text-[0.8125rem] redesign:text-text redesign:hover:bg-[color:var(--menu-row-hover)] redesign:hover:text-text text-paper-muted hover:bg-ink-3 hover:text-paper"
                onClick={() => {
                  setMenuOpen(false);
                  onCopyLink(post);
                }}
                data-home-copy-link
              >
                <Link2 className="h-3.5 w-3.5" aria-hidden />
                {t("communityHome.share.copyLink")}
              </button>
            )}
            {onTogglePin && post.status === "published" && (
              <button
                type="button"
                className={cn(
                  "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs redesign:rounded-[var(--menu-row-radius,0.5rem)] redesign:px-2.5 redesign:py-[var(--menu-row-py,0.375rem)] redesign:text-[0.8125rem] redesign:text-text redesign:hover:bg-[color:var(--menu-row-hover)] redesign:hover:text-text hover:bg-ink-3",
                  post.pinned ? "text-signal" : "text-paper-muted hover:text-paper",
                )}
                aria-label={t(
                  post.pinned ? "communityHome.unpin" : "communityHome.pin",
                )}
                onClick={() => onTogglePin(post)}
                data-home-pin
              >
                {post.pinned ? (
                  <PinOff className="h-3.5 w-3.5" aria-hidden />
                ) : (
                  <Pin className="h-3.5 w-3.5" aria-hidden />
                )}
                {t(post.pinned ? "communityHome.unpin" : "communityHome.pin")}
              </button>
            )}
            {vipEnabled && onToggleLock && (
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs redesign:rounded-[var(--menu-row-radius,0.5rem)] redesign:px-2.5 redesign:py-[var(--menu-row-py,0.375rem)] redesign:text-[0.8125rem] redesign:text-text redesign:hover:bg-[color:var(--menu-row-hover)] redesign:hover:text-text text-paper-muted hover:bg-ink-3 hover:text-paper"
                aria-label={t(
                  post.visibility === "members"
                    ? "communityHome.unlockPost"
                    : "communityHome.lockPost",
                )}
                onClick={() => {
                  setMenuOpen(false);
                  onToggleLock(post);
                }}
                data-home-lock={
                  post.visibility === "members" ? "unlock" : "lock"
                }
              >
                {post.visibility === "members" ? (
                  <LockOpen className="h-3.5 w-3.5" aria-hidden />
                ) : (
                  <Lock className="h-3.5 w-3.5" aria-hidden />
                )}
                {t(
                  post.visibility === "members"
                    ? "communityHome.unlockPost"
                    : "communityHome.lockPost",
                )}
              </button>
            )}
            {onEdit && (
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs redesign:rounded-[var(--menu-row-radius,0.5rem)] redesign:px-2.5 redesign:py-[var(--menu-row-py,0.375rem)] redesign:text-[0.8125rem] redesign:text-text redesign:hover:bg-[color:var(--menu-row-hover)] redesign:hover:text-text text-paper-muted hover:bg-ink-3 hover:text-paper"
                aria-label={t("communityHome.compose.edit")}
                onClick={() => onEdit(post)}
                data-home-edit
              >
                <Pencil className="h-3.5 w-3.5" aria-hidden />
                {t("communityHome.compose.edit")}
              </button>
            )}
            {canReport && (
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-paper-muted hover:bg-ink-3 hover:text-paper"
                onClick={() => {
                  setMenuOpen(false);
                  setReportOpen(true);
                }}
                data-home-report
              >
                <Flag className="h-3.5 w-3.5" aria-hidden />
                {t("communityHome.report.post")}
              </button>
            )}
            {onDelete &&
              (confirmDelete ? (
                <button
                  type="button"
                  className="w-full rounded-md bg-danger/20 px-2 py-1.5 text-left text-xs font-semibold text-danger redesign:rounded-[var(--menu-row-radius,0.5rem)] redesign:px-2.5 redesign:py-[var(--menu-row-py,0.375rem)] redesign:text-[0.8125rem] redesign:bg-[color:var(--menu-danger-hover)]"
                  onClick={() => onDelete(post)}
                  data-home-delete-confirm
                >
                  {t("communityHome.compose.deleteConfirm")}
                </button>
              ) : (
                <button
                  type="button"
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs redesign:rounded-[var(--menu-row-radius,0.5rem)] redesign:px-2.5 redesign:py-[var(--menu-row-py,0.375rem)] redesign:text-[0.8125rem] redesign:text-danger redesign:hover:bg-[color:var(--menu-danger-hover)] redesign:hover:text-danger text-paper-muted hover:bg-ink-3 hover:text-danger"
                  aria-label={t("communityHome.compose.delete")}
                  onClick={() => setConfirmDelete(true)}
                  data-home-delete
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden />
                  {t("communityHome.compose.delete")}
                </button>
              ))}
          </div>
        </div>
      )}

      {reportOpen && (
        <ReportDialog
          target={{ kind: "bau_post", postId: post.id, subjectName: null }}
          onClose={() => setReportOpen(false)}
        />
      )}

      {/* Under the redesign only the title makes room for the menu, so the
          footer and the comment row run to the card's own edge. */}
      <div className={cn("p-5", showStaffMenu && "pr-12 redesign:pr-5")}>
        {view.title && (
          <h2
            className={cn(
              "break-words font-display text-2xl font-bold leading-snug tracking-tight text-text",
              memberMenuOnly && "pr-6",
              showStaffMenu && "redesign:pr-8",
            )}
          >
            {view.title}
          </h2>
        )}
        <p
          className={cn(
            "mt-1.5 flex flex-wrap items-center gap-2 text-sm text-text-tertiary",
            memberMenuOnly && !view.title && "pr-6",
          )}
        >
          <span>
            {isPreview
              ? t("communityHome.compose.previewNow")
              : relativeDayLabel(post.publishedAt ?? post.createdAt, t, locale)}
          </span>
          {locked && !showLockPlate && (
            <span
              className={cn("inline-flex items-center gap-1 rounded-full bg-ink/70 px-2 py-px text-[10px] font-semibold uppercase tracking-wider text-paper", badgeRedesignClasses("neutral", "tag"))}
              data-home-locked-badge
            >
              <Lock className="h-2.5 w-2.5 redesign:h-3 redesign:w-3" aria-hidden />
              {t("communityHome.lockedBadge")}
            </span>
          )}
          {/* The owner's sign that a post is members-only; the old look
              shows it only in the menu. With VIP on, the VIP chip below says it. */}
          {post.visibility === "members" && !locked && !vipEnabled && (
            <span
              className={cn("hidden", badgeRedesignClasses("neutral", "tag"), "redesign:gap-1")}
              data-home-members-chip
            >
              <Lock className="h-3 w-3" aria-hidden />
              {t("communityHome.visibility.members")}
            </span>
          )}
          {!locked && post.visibility === "members" && vipEnabled && (
            // The reader holds VIP (or staff): say so, so a paid post never
            // looks like any other.
            <Badge variant="accent" data-home-vip-chip>
              {t("communityHome.vipChip")}
            </Badge>
          )}
          {post.pinned && (
            <span
              className={cn("inline-flex items-center gap-1 rounded bg-signal/15 px-1.5 py-px text-[10px] font-semibold uppercase tracking-wider text-signal", badgeRedesignClasses("accent", "tag"))}
              data-home-pinned-chip
            >
              <Pin className="h-2.5 w-2.5 redesign:h-3 redesign:w-3" aria-hidden />
              {t("communityHome.pinned")}
            </span>
          )}
          {post.status === "draft" && (
            <span className={cn("rounded border border-ink-4 px-1.5 py-px text-[10px] font-semibold uppercase tracking-wider text-paper-muted", badgeRedesignClasses("neutral", "tag"), "redesign:border-0")}>
              {t("communityHome.status.draft")}
            </span>
          )}
          {post.status === "scheduled" && post.scheduledAt && (
            <span className={cn("inline-flex items-center gap-1 rounded border border-ink-4 px-1.5 py-px text-[10px] font-semibold uppercase tracking-wider text-paper-muted", badgeRedesignClasses("neutral", "tag"), "redesign:border-0")}>
              <CalendarClock className="h-2.5 w-2.5 redesign:h-3 redesign:w-3" aria-hidden />
              {t("communityHome.status.scheduledFor", {
                when: scheduledLabel(post.scheduledAt, post.scheduleTimezone, locale),
              })}
            </span>
          )}
        </p>

        {locked ? (
          <>
            {summary && summary !== view.title?.trim() && (
              <p className="mt-3 break-words text-sm leading-relaxed text-text">
                <ChannelText text={summary} />
              </p>
            )}
            {unlock ?? (
              <>
                <LockedBodyBlur />
                <VipUnlockCard
                  support={support}
                  onView={onSupportView}
                  onSupportClick={onSupportClick}
                />
              </>
            )}
          </>
        ) : (
          <>
            {view.body &&
              (gifMessageMedia(view.body) ? (
                <div className="mt-3">
                  <GifAttachment media={gifMessageMedia(view.body)!} />
                </div>
              ) : (
                <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-7 text-text">
                  <ChannelText text={view.body} />
                </p>
              ))}
          </>
        )}

        {post.translation && !isPreview && (
          <TranslationNote
            showingOriginal={showOriginal}
            onToggle={() => {
              const next = !showOriginal;
              writeShowOriginal(post.id, next);
              setShowOriginal(next);
            }}
          />
        )}

        {(interactive || isPreview) && (
          <footer className="mt-4 flex flex-wrap items-center gap-3 text-xs text-paper-muted redesign:gap-2 redesign:text-[13px] redesign:font-medium">
            <button
              type="button"
              className={cn(
                "inline-flex items-center gap-1.5 rounded-md px-2 py-1 transition-colors hover:bg-ink-4 hover:text-paper",
                post.likedByMe && "text-signal",
                "redesign:focus-visible:outline-none redesign:focus-visible:ring-2 redesign:focus-visible:ring-[color:var(--color-focus-ring)] redesign:focus-visible:ring-offset-2 redesign:focus-visible:ring-offset-[color:var(--card-bg)] redesign:h-8 redesign:rounded-full redesign:bg-[color:var(--call-control-bg)] redesign:px-3 redesign:text-text-secondary redesign:hover:bg-[color:var(--call-control-hover)] redesign:hover:text-text",
                post.likedByMe &&
                  "redesign:bg-[color:color-mix(in_oklab,var(--color-danger)_16%,transparent)] redesign:text-danger redesign:hover:bg-[color:color-mix(in_oklab,var(--color-danger)_22%,transparent)] redesign:hover:text-danger",
              )}
              onClick={() => void like()}
              disabled={isPreview || liking}
              aria-pressed={post.likedByMe}
              aria-label={
                post.likedByMe
                  ? t("communityHome.likes.unlike")
                  : t("communityHome.likes.like")
              }
              data-home-like
            >
              <Heart
                className={cn("h-4 w-4", post.likedByMe && "fill-current")}
                aria-hidden
              />
              <span className="tabular-nums">{post.likeCount}</span>
            </button>
            <span
              className="inline-flex items-center gap-1.5 px-2 py-1 redesign:h-8 redesign:px-1"
              data-home-comment-count
            >
              <MessageCircle className="h-4 w-4" aria-hidden />
              <span className="tabular-nums">{post.commentCount}</span>
            </span>
            {((interactive && !locked && post.publicUrl) ||
              (onForward && post.status === "published")) && (
              <span className="ml-auto flex items-center gap-1">
                {onForward && post.status === "published" && (
                  <button
                    type="button"
                    className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 transition-colors hover:bg-ink-4 hover:text-paper redesign:h-8 redesign:focus-visible:outline-none redesign:focus-visible:ring-2 redesign:focus-visible:ring-[color:var(--color-focus-ring)] redesign:focus-visible:ring-offset-2 redesign:focus-visible:ring-offset-[color:var(--card-bg)] redesign:rounded-full redesign:bg-[color:var(--call-control-bg)] redesign:px-3 redesign:text-text-secondary redesign:hover:bg-[color:var(--call-control-hover)] redesign:hover:text-text"
                    onClick={() => onForward(post)}
                    data-home-forward
                  >
                    <Forward className="h-4 w-4" aria-hidden />
                    {t("forward.action")}
                  </button>
                )}
                {interactive && !locked && post.publicUrl && (
                  <BauShareButton
                    publicUrl={post.publicUrl}
                    title={view.title?.trim() || summary || ""}
                    surface="card"
                  />
                )}
              </span>
            )}
          </footer>
        )}

        {interactive && !locked && onPatch && (
          <CommentsBlock
            post={post}
            me={me}
            canManageServer={canManageServer}
            onPatch={onPatch}
          />
        )}
      </div>
    </article>
  );
}

// ----------------------------------------------------------------- compose

type ComposeState = {
  editingId: string | null;
  editingStatus: CommunityHomePost["status"] | null;
  title: string;
  body: string;
  teaser: string;
  visibility: CommunityHomeVisibility;
  commentsEnabled: boolean;
  youtubeUrl: string;
  /** A file uploaded and claimed in this session, not yet on a post. */
  upload: UploadedHomeMedia | null;
  /** Local preview of `upload`, an object URL. */
  uploadPreviewUrl: string | null;
  /** Media already on the post being edited, until replaced or removed. */
  existingMedia: CommunityHomeMedia | null;
  clearMedia: boolean;
  /** The vertical cut picked in this session, not yet on a post. */
  mobileUpload: UploadedHomeMedia | null;
  /** Local preview of `mobileUpload`, an object URL. */
  mobilePreviewUrl: string | null;
  /** The vertical cut already on the post being edited. */
  existingMobile: CommunityHomeMobileRendition | null;
  /** The author removed the cut on the post. */
  clearMobile: boolean;
  /** The cover picked in this session (a frame or an image), not yet on a post. */
  coverUpload: UploadedHomeMedia | null;
  /** Local preview of `coverUpload`, an object URL. */
  coverPreviewUrl: string | null;
  /** The cover already on the post being edited (`media.posterUrl`). */
  existingCover: string | null;
  /** The author went back to the automatic cover (the first frame). */
  clearCover: boolean;
};

/**
 * What every change of the MAIN media does to the phone cut: forget it. The
 * cut is a second edit of one particular video, and the server drops it too
 * when the main file changes.
 */
const NO_MOBILE = {
  mobileUpload: null,
  mobilePreviewUrl: null,
  existingMobile: null,
  clearMobile: false,
} as const;

/**
 * Same for the cover: it is a picture of one particular video (or chosen for
 * it), so a new main file starts from the automatic cover again. The server
 * drops it too when the main file changes.
 */
const NO_COVER = {
  coverUpload: null,
  coverPreviewUrl: null,
  existingCover: null,
  clearCover: false,
} as const;

export const emptyCompose = (): ComposeState => ({
  editingId: null,
  editingStatus: null,
  title: "",
  body: "",
  teaser: "",
  visibility: "free",
  commentsEnabled: true,
  youtubeUrl: "",
  upload: null,
  uploadPreviewUrl: null,
  existingMedia: null,
  clearMedia: false,
  ...NO_MOBILE,
  ...NO_COVER,
});

function composeFromPost(
  post: CommunityHomePost,
  channels: readonly Channel[],
): ComposeState {
  // A reader in another language is served a translation in `title` / `body`
  // / `teaser`; staff edit the author's own words, which ride along.
  const own = displayFields(post, true);
  return {
    ...emptyCompose(),
    editingId: post.id,
    editingStatus: post.status,
    title: own.title ?? "",
    // `<#id>` becomes a readable `#name` in the textarea; `run` converts back.
    body: toDisplayBody(own.body ?? "", channels),
    teaser: own.teaser ?? "",
    visibility: post.visibility,
    commentsEnabled: post.commentsEnabled,
    youtubeUrl: (post.media && communityHomeEmbedUrl(post.media)) || "",
    existingMedia:
      post.media && !isCommunityHomeEmbedKind(post.media.kind) ? post.media : null,
    existingMobile: post.media?.mobile ?? null,
    existingCover: post.media?.posterUrl ?? null,
  };
}

/** The main media is an uploaded video, which is what a phone cut goes beside. */
function composeMainIsVideo(state: ComposeState): boolean {
  if (state.upload) {
    return state.upload.kind === "video";
  }
  return !state.clearMedia && state.existingMedia?.kind === "video";
}

/** Which main video the composer holds: the session upload, else the post's own. */
function composeMainKey(state: ComposeState): string {
  return state.upload?.uploadId ?? `existing:${state.editingId ?? ""}`;
}

/**
 * The React key of a picker that hangs off the main video: the main video's
 * key under the picker's own name. The phone cut and the cover are siblings in
 * the form, so keying both by the bare main key gave two children the same key
 * and React duplicated or dropped one of them on every update (the phone
 * button repeated down the card).
 */
function composeSlotKey(slot: "mobile" | "cover", state: ComposeState): string {
  return `${slot}:${composeMainKey(state)}`;
}

/** The cut as the composer shows it: picked now, else the one on the post. */
function composeMobile(state: ComposeState): CommunityHomeMobileRendition | null {
  if (!composeMainIsVideo(state)) {
    return null;
  }
  if (state.mobileUpload) {
    return {
      name: state.mobileUpload.name,
      contentType: state.mobileUpload.contentType,
      byteSize: state.mobileUpload.byteSize,
      url: state.mobilePreviewUrl,
    };
  }
  return state.clearMobile ? null : state.existingMobile;
}

function composeCoverDraft(state: ComposeState): CoverDraft {
  return {
    mainIsVideo: composeMainIsVideo(state),
    upload: state.coverUpload,
    previewUrl: state.coverPreviewUrl,
    existing: state.existingCover,
    cleared: state.clearCover,
  };
}

/** The cover as the composer shows it: picked now, else the one on the post. Null is the first frame. */
function composeCover(state: ComposeState): string | null {
  return coverForPreview(composeCoverDraft(state));
}

function composeHasFileMedia(state: ComposeState): boolean {
  return Boolean(state.upload) || (Boolean(state.existingMedia) && !state.clearMedia);
}

function composeEmbedUrl(state: ComposeState): string {
  if (composeHasFileMedia(state)) {
    return state.youtubeUrl.trim();
  }
  return resolveComposeEmbedUrl(state.youtubeUrl, state.body);
}

function composeYoutubeUrlForSubmit(state: ComposeState): string | null {
  return composeSubmitEmbedUrl({
    linkField: state.youtubeUrl,
    body: state.body,
    hasFileMedia: composeHasFileMedia(state),
  });
}

/** The post the preview renders, built from what is typed so far. */
function previewPost(
  state: ComposeState,
  me: PublicUser,
  serverId: string,
  isOwner: boolean,
  channels: readonly Channel[],
): CommunityHomePost {
  let media: CommunityHomeMedia | null = null;
  const embed = communityHomeEmbedMedia(composeEmbedUrl(state));
  if (embed) {
    media = embed;
  } else if (state.upload) {
    media = {
      kind: state.upload.kind,
      name: state.upload.name,
      contentType: state.upload.contentType,
      byteSize: state.upload.byteSize,
      url: state.uploadPreviewUrl,
      youtubeUrl: null,
      twitchUrl: null,
      mobile: composeMobile(state),
      posterUrl: composeCover(state),
    };
  } else if (state.existingMedia && !state.clearMedia) {
    media = {
      ...state.existingMedia,
      mobile: composeMobile(state),
      posterUrl: composeCover(state),
    };
  }
  const now = new Date().toISOString();
  return {
    id: "preview",
    serverId,
    author: me,
    authorBadge: isOwner ? "owner" : "staff",
    title: state.title.trim() || null,
    body: toStoredBody(state.body, channels),
    teaser: state.visibility === "members" ? state.teaser.trim() || null : null,
    visibility: state.visibility,
    status: "published",
    commentsEnabled: state.commentsEnabled,
    media,
    hasMedia: media != null,
    posterUrl:
      media?.kind === "youtube" ? youtubePosterUrl(media.youtubeUrl) : null,
    locked: false,
    likeCount: 0,
    likedByMe: false,
    commentCount: 0,
    commentTeaser: [],
    // The preview is a draft on screen: pinning happens on a real post.
    pinned: false,
    scheduledAt: null,
    scheduleTimezone: null,
    publishedAt: now,
    createdAt: now,
    updatedAt: now,
    translation: null,
    captions: null,
  };
}

type ComposeAction = "publish" | "draft" | "schedule" | "save";

export function ComposeCard({
  state,
  setState,
  serverId,
  me,
  isOwner,
  vipEnabled,
  mediaEnabled,
  translationEnabled,
  mobileRenditionEnabled,
  customCoverEnabled,
  channels,
  announceChannel,
  support = null,
  onDone,
  onCancelEdit,
}: {
  state: ComposeState;
  setState: (next: ComposeState | ((prev: ComposeState) => ComposeState)) => void;
  serverId: string;
  me: PublicUser;
  isOwner: boolean;
  vipEnabled: boolean;
  mediaEnabled: boolean;
  /** Readers in other languages are served an automatic translation here. */
  translationEnabled: boolean;
  /** `bau_mobile_rendition` is on here: offer a vertical cut beside a video. */
  mobileRenditionEnabled: boolean;
  /** `bau_custom_cover` is on here: offer a cover (a frame or an image) for a video. */
  customCoverEnabled: boolean;
  /** The server's support link, so the locked preview draws the real card. */
  support?: CommunityLink | null;
  /** Channels the author can see: the `#` picker lists these. */
  channels: readonly Channel[];
  /**
   * The channel a published post can also be announced in, or null when there
   * is nowhere this person may speak. The box is ticked by default: a post
   * nobody is told about is the problem the card exists to fix.
   */
  announceChannel: Channel | null;
  onDone: (
    post: CommunityHomePost,
    action: ComposeAction,
    announce: { channelName: string; ok: boolean } | null,
  ) => void;
  onCancelEdit: () => void;
}) {
  const { t } = useTranslation();
  const [announce, setAnnounce] = useState(true);
  const [showPreview, setShowPreview] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [scheduleAt, setScheduleAt] = useState(defaultScheduleValue);
  const [uploading, setUploading] = useState<number | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const [busy, setBusy] = useState<ComposeAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const uploadAbort = useRef<AbortController | null>(null);
  const nextPick = useMemo(createPickSequence, []);
  const timezone = useMemo(browserTimezone, []);
  const channelPicker = useChannelPicker({
    value: state.body,
    channels,
    onInsert: (next, caret) => {
      setState((prev) => ({ ...prev, body: next }));
      window.setTimeout(() => {
        const field = bodyRef.current;
        field?.focus();
        field?.setSelectionRange(caret, caret);
      }, 0);
    },
  });

  const hasMedia =
    composeHasFileMedia(state) || Boolean(composeEmbedUrl(state));
  const canPublish = Boolean(state.title.trim()) && (Boolean(state.body.trim()) || hasMedia);
  const canSaveDraft = Boolean(state.title.trim() || state.body.trim() || hasMedia);

  // Object URLs are revoked when the file leaves the composer.
  useEffect(() => {
    const url = state.uploadPreviewUrl;
    return () => {
      if (url) {
        URL.revokeObjectURL(url);
      }
    };
  }, [state.uploadPreviewUrl]);

  useEffect(() => {
    const url = state.mobilePreviewUrl;
    return () => {
      if (url) {
        URL.revokeObjectURL(url);
      }
    };
  }, [state.mobilePreviewUrl]);

  useEffect(() => {
    const url = state.coverPreviewUrl;
    return () => {
      if (url) {
        URL.revokeObjectURL(url);
      }
    };
  }, [state.coverPreviewUrl]);

  async function pickFile(file: File | null) {
    if (!file) {
      return;
    }
    // The byte check below is async: a newer pick may land while it runs, and
    // only the newest pick may go on to abort the current upload and start its
    // own.
    const isCurrentPick = nextPick();
    setError(null);
    if (file.size > COMMUNITY_HOME_MAX_BYTES) {
      setError(
        isHomeVideoFile(file)
          ? t("communityHome.compose.videoOverLimit")
          : t("communityHome.compose.fileOverLimit", {
              limit: formatHomeBytes(COMMUNITY_HOME_MAX_BYTES),
            }),
      );
      return;
    }
    let realImage: boolean;
    try {
      realImage = await isRealHomeImage(file);
    } catch {
      // The browser could not read the file (moved, deleted, permission gone),
      // so the upload could not have read it either.
      if (isCurrentPick()) {
        setError(t("communityHome.compose.uploadFailed"));
      }
      return;
    }
    if (!isCurrentPick()) {
      return;
    }
    if (!realImage) {
      setError(t("communityHome.compose.notAnImage"));
      return;
    }
    uploadAbort.current?.abort();
    const controller = new AbortController();
    uploadAbort.current = controller;
    setUploading(0);
    try {
      const uploaded = await uploadHomeMedia(serverId, file, {
        signal: controller.signal,
        onProgress: (fraction) => setUploading(fraction),
      });
      if (controller.signal.aborted) {
        return;
      }
      const previewUrl =
        uploaded.kind === "file" ? null : URL.createObjectURL(file);
      setState((prev) => ({
        ...prev,
        upload: uploaded,
        uploadPreviewUrl: previewUrl,
        youtubeUrl: "",
        clearMedia: true,
        ...NO_MOBILE,
        ...NO_COVER,
      }));
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        setError(errorMessage(error, t("communityHome.compose.uploadFailed")));
      }
    } finally {
      // A superseded upload must not clear the progress and the abort handle
      // of the upload that replaced it.
      if (uploadAbort.current === controller) {
        setUploading(null);
        uploadAbort.current = null;
      }
    }
  }

  function removeMedia() {
    setState((prev) => ({
      ...prev,
      upload: null,
      uploadPreviewUrl: null,
      youtubeUrl: "",
      clearMedia: true,
      ...NO_MOBILE,
      ...NO_COVER,
    }));
  }

  async function run(action: ComposeAction) {
    if (busy) {
      return;
    }
    setError(null);
    if (action !== "draft" && action !== "save" && !canPublish) {
      setError(t("communityHome.compose.needsTitleAndContent"));
      return;
    }
    if (state.youtubeUrl.trim() && !parseCommunityHomeEmbed(state.youtubeUrl)) {
      setError(t("communityHome.compose.badYoutube"));
      return;
    }
    const youtubeUrl = composeYoutubeUrlForSubmit(state);
    // The textarea holds `#name`; the API stores `<#id>` so a rename never
    // breaks the link and the body never carries a name a reader may not see.
    const storedBody = toStoredBody(state.body, channels);
    if (storedBody.length > COMMUNITY_HOME_BODY_MAX) {
      setError(
        t("communityHome.compose.tooLongWithChannels", {
          max: COMMUNITY_HOME_BODY_MAX,
        }),
      );
      return;
    }
    let scheduledIso: string | null = null;
    if (action === "schedule") {
      const when = new Date(scheduleAt);
      if (Number.isNaN(when.getTime()) || when.getTime() <= Date.now()) {
        setError(t("communityHome.compose.scheduleInPast"));
        return;
      }
      scheduledIso = when.toISOString();
    }
    setBusy(action);
    try {
      const teaser =
        vipEnabled && state.visibility === "members" ? state.teaser.trim() || null : null;
      const visibility: CommunityHomeVisibility = vipEnabled ? state.visibility : "free";
      // Only beside an uploaded video; a stale pick never rides along.
      const mobileUploadId =
        composeMainIsVideo(state) && state.mobileUpload
          ? state.mobileUpload.uploadId
          : null;
      let post: CommunityHomePost;
      const announceChannelId =
        action === "publish" && announce && announceChannel
          ? announceChannel.id
          : null;
      let announced: boolean | undefined;
      if (state.editingId) {
        const { post: updated } = await updateCommunityHomePost(
          serverId,
          state.editingId,
          {
            title: state.title.trim() || null,
            body: storedBody,
            teaser,
            visibility,
            commentsEnabled: state.commentsEnabled,
            ...(state.upload
              ? { mediaUploadId: state.upload.uploadId }
              : youtubeUrl
                ? { youtubeUrl }
                : state.clearMedia
                  ? { clearMedia: true }
                  : {}),
            // Omitted keeps the cut on the post (the server drops it with a
            // replaced main video by itself); null removes it.
            ...(mobileUploadId
              ? { mobileMediaUploadId: mobileUploadId }
              : state.clearMobile
                ? { mobileMediaUploadId: null }
                : {}),
            ...coverForUpdate(composeCoverDraft(state)),
          },
        );
        post = updated;
        if (action === "publish" && post.status !== "published") {
          const published = await publishCommunityHomePost(serverId, post.id, {
            announceChannelId,
          });
          post = published.post;
          announced = published.announced;
        } else if (action === "schedule" && scheduledIso) {
          post = (
            await scheduleCommunityHomePost(serverId, post.id, {
              scheduledAt: scheduledIso,
              scheduleTimezone: timezone,
            })
          ).post;
        }
      } else {
        const created = await createCommunityHomePost(serverId, {
          title: state.title.trim() || null,
          body: storedBody,
          teaser,
          visibility,
          commentsEnabled: state.commentsEnabled,
          mediaUploadId: state.upload?.uploadId ?? null,
          mobileMediaUploadId: mobileUploadId,
          ...coverForCreate(composeCoverDraft(state)),
          youtubeUrl,
          status:
            action === "publish"
              ? "published"
              : action === "schedule"
                ? "scheduled"
                : "draft",
          scheduledAt: scheduledIso,
          scheduleTimezone: scheduledIso ? timezone : null,
          ...(announceChannelId ? { announceChannelId } : {}),
        });
        post = created.post;
        announced = created.announced;
      }
      setShowPreview(false);
      setScheduling(false);
      onDone(
        post,
        action,
        announceChannelId && announceChannel
          ? { channelName: announceChannel.name, ok: announced === true }
          : null,
      );
    } catch (error) {
      setError(errorMessage(error, t("communityHome.error.generic")));
    } finally {
      setBusy(null);
    }
  }

  const editing = Boolean(state.editingId);
  const editingPublished = state.editingStatus === "published";
  const preview = previewPost(state, me, serverId, isOwner, channels);

  async function handleClose() {
    if (busy) {
      return;
    }
    // Dirty close → draft in overflow. Never auto-unpublish a live post.
    if (canSaveDraft && !editingPublished) {
      await run("draft");
      return;
    }
    onCancelEdit();
  }

  // One file per post, so a drop takes the first. `pickFile` is the picker's own
  // path and does the size, type and "is it really an image" checks; a drop
  // gets no shortcut around them.
  const drop = useFileDropZone({
    mode: mediaEnabled && uploading === null ? "accept" : "off",
    onDrop: ({ files, folders }) => {
      if (files[0]) {
        void pickFile(files[0]);
      } else if (folders[0]) {
        setError(t("composer.dropFolder_one", { name: folders[0] }));
      }
    },
  });

  return (
    <div className="space-y-3" data-home-compose-panel>
      <form
        className="relative rounded-xl border border-dashed border-signal/40 bg-ink-3/40 p-4"
        data-home-compose
        {...drop.zoneProps}
        onSubmit={(event) => {
          event.preventDefault();
          void run(editingPublished ? "save" : "publish");
        }}
      >
        {drop.active && (
          <FileDropOverlay label={t("chrome.dropToAttach")} />
        )}
        <div className="mb-3 flex items-center justify-between gap-2">
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-signal">
            {editing
              ? t("communityHome.compose.editTitle")
              : t("communityHome.compose.title")}
          </p>
          <button
            type="button"
            className="inline-flex items-center gap-1 text-xs text-paper-muted hover:text-paper"
            aria-label={t("common.close")}
            onClick={() => void handleClose()}
            data-home-compose-close
          >
            <X className="h-3.5 w-3.5" aria-hidden />
            {t("communityHome.compose.cancel")}
          </button>
        </div>

        <input
          className="mb-2 w-full rounded-lg border border-ink-4 bg-ink px-3 py-2 text-sm font-semibold placeholder:font-normal placeholder:text-paper-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal/60"
          value={state.title}
          maxLength={COMMUNITY_HOME_TITLE_MAX}
          onChange={(event) =>
            setState((prev) => ({ ...prev, title: event.target.value }))
          }
          placeholder={t("communityHome.compose.titlePlaceholder")}
          data-home-compose-title
        />
        <div className="relative">
          <textarea
            ref={bodyRef}
            className="w-full resize-y rounded-lg border border-ink-4 bg-ink px-3 py-2 text-sm placeholder:text-paper-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal/60"
            rows={4}
            value={state.body}
            maxLength={COMMUNITY_HOME_BODY_MAX}
            onChange={(event) => {
              const field = event.target;
              setState((prev) => ({ ...prev, body: field.value }));
              channelPicker.syncCaret(field);
            }}
            onKeyDown={(event) => {
              channelPicker.handleKeyDown(event);
            }}
            onKeyUp={(event) => {
              if (
                ["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)
              ) {
                channelPicker.syncCaret(event.currentTarget);
              }
            }}
            onClick={(event) => channelPicker.syncCaret(event.currentTarget)}
            placeholder={t("communityHome.compose.placeholder")}
            aria-autocomplete="list"
            data-home-compose-body
          />
          {channelPicker.menu}
        </div>
        <div className="relative mb-2 mt-1 flex items-center">
          <button
            type="button"
            aria-label={t("composer.addEmoji")}
            title={t("composer.addEmoji")}
            className="rounded-md p-1.5 text-paper-muted hover:bg-ink-4 hover:text-paper redesign:rounded-full redesign:p-2 redesign:text-text-secondary redesign:h-9 redesign:w-9 redesign:inline-flex redesign:items-center redesign:justify-center redesign:p-0 redesign:hover:bg-[color:var(--call-control-hover)] redesign:hover:text-text"
            onClick={() => setEmojiOpen((open) => !open)}
            data-home-compose-emoji
          >
            <Smile className="h-4 w-4" aria-hidden />
          </button>
          <ChannelPickerHint className="ml-2" />
          {emojiOpen && (
            <EmojiPickerPanel
              onSelect={(emoji) => {
                const { next, caret } = insertAtCaret(
                  bodyRef.current,
                  state.body,
                  emoji,
                );
                setState((prev) => ({ ...prev, body: next }));
                setEmojiOpen(false);
                window.setTimeout(() => {
                  const field = bodyRef.current;
                  field?.focus();
                  field?.setSelectionRange(caret, caret);
                }, 0);
              }}
              onClose={() => setEmojiOpen(false)}
            />
          )}
        </div>

        {/* Media: one file (when storage is on) or a provider URL. */}
        <div className="mb-2 grid gap-2 sm:grid-cols-2">
          {mediaEnabled ? (
            <label className="block text-xs text-paper-muted">
              <span className="mb-1 block">
                {t("communityHome.compose.fileHint", {
                  limit: formatHomeBytes(COMMUNITY_HOME_MAX_BYTES),
                })}
              </span>
              <span className="flex items-center gap-2">
                <span className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-ink-4 bg-ink px-3 py-1.5 text-xs text-paper hover:bg-ink-4">
                  <Upload className="h-3.5 w-3.5" aria-hidden />
                  {t("communityHome.compose.pickFile")}
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm,application/pdf,.pdf,.mp4,.webm"
                    className="sr-only"
                    disabled={uploading !== null}
                    data-home-compose-file
                    onChange={(event) => {
                      void pickFile(event.target.files?.[0] ?? null);
                      event.target.value = "";
                    }}
                  />
                </span>
                {uploading !== null && (
                  <span className="tabular-nums" data-home-compose-uploading>
                    {Math.round(uploading * 100)}%
                  </span>
                )}
              </span>
            </label>
          ) : (
            <p className="self-end text-xs text-paper-muted">
              {t("communityHome.compose.noStorage")}
            </p>
          )}
          <label className="block text-xs text-paper-muted">
            <span className="mb-1 block">
              {t("communityHome.compose.youtubeHint")}
            </span>
            <input
              className="w-full rounded-lg border border-ink-4 bg-ink px-3 py-1.5 text-sm placeholder:text-paper-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal/60"
              value={state.youtubeUrl}
              onChange={(event) => {
                const youtubeUrl = event.target.value;
                setError(null);
                setState((prev) => ({
                  ...prev,
                  youtubeUrl,
                  upload: youtubeUrl ? null : prev.upload,
                  uploadPreviewUrl: youtubeUrl ? null : prev.uploadPreviewUrl,
                  clearMedia: youtubeUrl ? true : prev.clearMedia,
                  ...(youtubeUrl ? { ...NO_MOBILE, ...NO_COVER } : {}),
                }));
              }}
              placeholder="https://youtu.be/…"
              data-home-compose-youtube
            />
          </label>
        </div>

        {!showPreview && !composeHasFileMedia(state) && (
          <div className="mb-2" aria-live="polite">
            <CommunityHomeComposeEmbed url={composeEmbedUrl(state)} />
          </div>
        )}

        {(state.upload || (state.existingMedia && !state.clearMedia)) && (
          <p
            className="mb-2 flex items-center gap-2 text-xs text-paper-muted"
            data-home-compose-media-label
          >
            <span className="truncate">
              {state.upload?.name ?? state.existingMedia?.name}
              {(state.upload?.byteSize ?? state.existingMedia?.byteSize) != null
                ? ` · ${formatHomeBytes((state.upload?.byteSize ?? state.existingMedia?.byteSize)!)}`
                : null}
            </span>
            <button
              type="button"
              className="text-signal hover:underline"
              onClick={removeMedia}
            >
              {t("communityHome.compose.clearMedia")}
            </button>
          </p>
        )}

        {mobileRenditionEnabled && mediaEnabled && composeMainIsVideo(state) && (
          <ComposeMobileRendition
            // Keyed by the main video: a new main file remounts the picker,
            // which aborts a cut still uploading for the old one, so it can
            // never land beside a video it was not cut from.
            key={composeSlotKey("mobile", state)}
            serverId={serverId}
            current={composeMobile(state)}
            onUploaded={(uploaded, previewUrl) => {
              // And if one lands anyway, it is checked against the main video
              // it was picked for, not whatever is there now.
              const pickedFor = composeMainKey(state);
              setState((prev) => {
                if (composeMainKey(prev) !== pickedFor || !composeMainIsVideo(prev)) {
                  URL.revokeObjectURL(previewUrl);
                  return prev;
                }
                return {
                  ...prev,
                  mobileUpload: uploaded,
                  mobilePreviewUrl: previewUrl,
                  clearMobile: false,
                };
              });
            }}
            onRemove={() =>
              setState((prev) => ({
                ...prev,
                mobileUpload: null,
                mobilePreviewUrl: null,
                clearMobile: true,
              }))
            }
          />
        )}

        {customCoverEnabled && mediaEnabled && composeMainIsVideo(state) && (
          <ComposeCover
            // Keyed by the main video, like the phone cut: a new main file
            // remounts the picker, which aborts a cover still uploading for
            // the old one.
            key={composeSlotKey("cover", state)}
            serverId={serverId}
            videoUrl={
              state.upload ? state.uploadPreviewUrl : (state.existingMedia?.url ?? null)
            }
            videoIsLocal={Boolean(state.upload)}
            current={composeCover(state)}
            onUploaded={(uploaded, previewUrl) => {
              // And if one lands anyway, it is checked against the main video
              // it was picked for, not whatever is there now.
              const pickedFor = composeMainKey(state);
              setState((prev) => {
                if (composeMainKey(prev) !== pickedFor || !composeMainIsVideo(prev)) {
                  URL.revokeObjectURL(previewUrl);
                  return prev;
                }
                return {
                  ...prev,
                  coverUpload: uploaded,
                  coverPreviewUrl: previewUrl,
                  clearCover: false,
                };
              });
            }}
            onRemove={() =>
              setState((prev) => ({
                ...prev,
                coverUpload: null,
                coverPreviewUrl: null,
                clearCover: true,
              }))
            }
          />
        )}

        <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-paper-muted">
          {vipEnabled && (
            <div
              className="inline-flex items-center gap-1 rounded-lg border border-ink-4 bg-ink p-0.5"
              role="radiogroup"
              aria-label={t("communityHome.compose.visibilityLabel")}
              data-home-compose-visibility
            >
              {(["free", "members"] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={state.visibility === value}
                  className={cn(
                    "rounded-md px-2 py-1",
                    state.visibility === value
                      ? "bg-ink-4 font-semibold text-paper"
                      : "hover:text-paper",
                  )}
                  onClick={() =>
                    setState((prev) => ({ ...prev, visibility: value }))
                  }
                >
                  {value === "free"
                    ? t("communityHome.visibility.free")
                    : t("communityHome.visibility.members")}
                </button>
              ))}
            </div>
          )}
          <label className="group/checkbox redesign:has-[:disabled]:text-text-tertiary inline-flex items-center gap-1.5">
            <Checkbox
              className="h-auto w-auto accent-auto"
              checked={state.commentsEnabled}
              onChange={(event) =>
                setState((prev) => ({
                  ...prev,
                  commentsEnabled: event.target.checked,
                }))
              }
            />
            {t("communityHome.compose.allowComments")}
          </label>
        </div>

        {vipEnabled && state.visibility === "members" && (
          <input
            className="mb-2 w-full rounded-lg border border-ink-4 bg-ink px-3 py-2 text-sm placeholder:text-paper-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal/60"
            value={state.teaser}
            maxLength={COMMUNITY_HOME_TEASER_MAX}
            onChange={(event) =>
              setState((prev) => ({ ...prev, teaser: event.target.value }))
            }
            placeholder={t("communityHome.compose.teaserPlaceholder")}
            data-home-compose-teaser
          />
        )}

        {announceChannel && !editingPublished && (
          <label
            className="group/checkbox redesign:has-[:disabled]:text-text-tertiary mb-2 flex cursor-pointer items-start gap-2 rounded-lg border border-ink-4 bg-ink px-3 py-2 text-xs text-paper-muted"
            data-home-compose-announce
          >
            <Checkbox
              wrapperClassName="mt-0.5 redesign:-mt-px"
              className="h-auto w-auto accent-auto"
              checked={announce}
              onChange={(event) => setAnnounce(event.target.checked)}
            />
            <span>
              <span className="block font-semibold text-paper">
                {t("communityHome.compose.announce", {
                  channel: announceChannel.name,
                })}
              </span>
              {t("communityHome.compose.announceHint")}
            </span>
          </label>
        )}

        <ComposeTranslationNote
          enabled={translationEnabled}
          serverId={serverId}
          postId={editingPublished ? state.editingId : null}
        />

        {error && (
          <p className="mb-2 text-xs text-danger" data-home-compose-error>
            {error}
          </p>
        )}

        {scheduling && (
          <div
            className="mb-2 flex flex-wrap items-end gap-2 rounded-lg border border-ink-4 bg-ink p-3"
            data-home-compose-schedule
          >
            <label className="block text-xs text-paper-muted">
              <span className="mb-1 block">
                {t("communityHome.compose.scheduleWhen", { timezone })}
              </span>
              <input
                type="datetime-local"
                className="rounded-md border border-ink-4 bg-ink-3 px-2 py-1 text-sm"
                value={scheduleAt}
                min={toLocalInputValue(new Date())}
                onChange={(event) => setScheduleAt(event.target.value)}
              />
            </label>
            <Button
              type="button"
              size="sm"
              disabled={!canPublish || busy !== null}
              onClick={() => void run("schedule")}
              data-home-compose-schedule-submit
            >
              <CalendarClock className="mr-1.5 h-3.5 w-3.5" aria-hidden />
              {t("communityHome.compose.scheduleConfirm")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setScheduling(false)}
            >
              {t("communityHome.compose.cancel")}
            </Button>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="mr-auto"
            aria-pressed={showPreview}
            onClick={() => setShowPreview((value) => !value)}
            disabled={!canSaveDraft}
            data-home-compose-preview-toggle
          >
            <Eye className="mr-1.5 h-3.5 w-3.5" aria-hidden />
            {showPreview
              ? t("communityHome.compose.hidePreview")
              : t("communityHome.compose.preview")}
          </Button>
          {!editingPublished && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={!canSaveDraft || busy !== null}
              onClick={() => void run("draft")}
              data-home-compose-save-draft
            >
              {t("communityHome.compose.saveDraft")}
            </Button>
          )}
          {!editingPublished && !scheduling && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={!canPublish || busy !== null}
              onClick={() => setScheduling(true)}
              data-home-compose-schedule-open
            >
              <CalendarClock className="mr-1.5 h-3.5 w-3.5" aria-hidden />
              {t("communityHome.compose.schedule")}
            </Button>
          )}
          <Button
            type="submit"
            size="sm"
            disabled={
              (editingPublished ? !canSaveDraft : !canPublish) || busy !== null
            }
            data-home-compose-submit
          >
            <Send className="mr-1.5 h-3.5 w-3.5" aria-hidden />
            {editingPublished
              ? t("communityHome.compose.save")
              : t("communityHome.compose.submit")}
          </Button>
        </div>
      </form>

      {showPreview && canSaveDraft && (
        <div data-home-compose-preview>
          <p className="mb-2 text-xs font-semibold uppercase tracking-[0.14em] text-paper-muted">
            {t("communityHome.compose.previewLabel")}
          </p>
          <PostCard
            post={preview}
            me={me}
            locked={false}
            canManageServer={false}
            vipEnabled={vipEnabled}
            mode="preview"
          />
          {vipEnabled && preview.visibility === "members" && (
            <div className="mt-3">
              <p className="mb-2 text-xs font-semibold uppercase tracking-[0.14em] text-paper-muted">
                {t("communityHome.compose.previewLockedLabel")}
              </p>
              <PostCard
                post={{ ...preview, body: null, media: null, locked: true }}
                me={me}
                locked
                canManageServer={false}
                vipEnabled={vipEnabled}
                support={support}
                mode="preview"
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function HomeDrawerButton({
  onOpenNav,
}: {
  onOpenNav: () => void;
}) {
  const { t } = useTranslation();
  const label = useOpenNavLabel(t("empty.openNav"));
  return (
    <Button
      type="button"
      variant="secondary"
      size="icon"
      className="relative h-9 w-9 rounded-full md:hidden redesign:h-11 redesign:w-11"
      aria-label={label}
      onClick={onOpenNav}
      data-home-drawer-mark
    >
      <OpenNavGlyph>
        <MenuIcon className="h-4 w-4 redesign:h-5 redesign:w-5" aria-hidden />
      </OpenNavGlyph>
      <OpenNavBadge />
    </Button>
  );
}

function StaffHomeTools({
  inspector,
  draftsCount,
  onCompose,
  onDrafts,
  onInspector,
  onEditPage,
  onFollowers,
  showCompose,
}: {
  inspector: CommunityHomeViewerMode;
  draftsCount: number;
  onCompose: () => void;
  onDrafts: () => void;
  onInspector: (mode: CommunityHomeViewerMode) => void;
  onEditPage?: () => void;
  /** Seguir: the follower list. Absent while the Baú is not followable. */
  onFollowers?: () => void;
  showCompose: boolean;
}) {
  const { t } = useTranslation();
  return (
    <>
      {showCompose && (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="rounded-full"
          onClick={onCompose}
          data-home-staff-pen
        >
          <Plus className="h-3.5 w-3.5" aria-hidden />
          {t("communityHome.compose.title")}
        </Button>
      )}
      {onEditPage && (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="rounded-full"
          onClick={onEditPage}
          data-identity-edit-start
        >
          <Pencil className="h-3.5 w-3.5" aria-hidden />
          {t("communityHome.identity.edit")}
        </Button>
      )}
      {showCompose && (
        <Menu
          align="end"
          topContent={
            <>
              <p className={cn("px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-text-tertiary", MENU_HEADING_REDESIGN)}>
                {t("communityHome.inspector.title")}
              </p>
              <div className={MENU_SEPARATOR} />
            </>
          }
          items={[
            {
              id: "inspector-auto",
              label: t("communityHome.viewer.auto"),
              checked: inspector === "auto",
              onSelect: () => onInspector("auto"),
            },
            {
              id: "inspector-owner",
              label: t("communityHome.viewer.owner"),
              checked: inspector === "owner",
              onSelect: () => onInspector("owner"),
            },
            {
              id: "inspector-members",
              label: t("communityHome.viewer.members"),
              checked: inspector === "members",
              onSelect: () => onInspector("members"),
            },
            { id: "sep-drafts", label: "", separator: true },
            {
              id: "drafts",
              label:
                draftsCount > 0
                  ? `${t("communityHome.tabs.drafts")} ${draftsCount}`
                  : t("communityHome.tabs.drafts"),
              onSelect: onDrafts,
            },
            ...(onFollowers
              ? [
                  {
                    id: "followers",
                    label: t("bauFollow.followers.menu"),
                    onSelect: onFollowers,
                  },
                ]
              : []),
          ]}
        >
          <Button
            type="button"
            variant="secondary"
            size="icon"
            className="h-9 w-9 rounded-full"
            aria-label={t("chat.more")}
            data-home-staff-overflow
          >
            <MoreHorizontal className="h-4 w-4" aria-hidden />
          </Button>
        </Menu>
      )}
    </>
  );
}

// -------------------------------------------------------------------- feed

export function CommunityHomeFeed({
  banner,
  serverId,
  serverName,
  server,
  feedAvailable,
  homeFeatureOn,
  me,
  canManageServer,
  isOwner,
  isVip,
  vipEnabled,
  mediaEnabled,
  introDismissed,
  onDismissIntro,
  onOpenNav,
  onOpenServerSettings,
  onServerUpdated,
  refreshSignal = 0,
  channels = [],
  onOpenChannel,
  canSendInChannel,
  onForwardPost,
  focusPostId = null,
  focusNonce = 0,
  composeNonce = 0,
}: Props) {
  const { t, locale } = useTranslation();
  const [posts, setPosts] = useState<CommunityHomePost[] | null>(null);
  const [drafts, setDrafts] = useState<CommunityHomePost[]>([]);
  const [translationEnabled, setTranslationEnabled] = useState(false);
  const [mobileRenditionEnabled, setMobileRenditionEnabled] = useState(false);
  const [customCoverEnabled, setCustomCoverEnabled] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [staffTab, setStaffTab] = useState<StaffTab>("feed");
  const [compose, setCompose] = useState<ComposeState>(emptyCompose);
  const [inspector, setInspector] = useState<CommunityHomeViewerMode>(() =>
    loadCommunityHomeViewerMode(),
  );
  const [notice, setNotice] = useState<MessageKey | null>(null);
  const [announceWarning, setAnnounceWarning] = useState<string | null>(null);
  const [shareTarget, setShareTarget] = useState<CommunityHomePost | null>(null);
  const [sharedNotice, setSharedNotice] = useState<string | null>(null);
  const [linkCopied, setLinkCopied] = useState(false);
  /** A permalink to a post older than the page the feed loads. */
  const [focusedExtra, setFocusedExtra] = useState<CommunityHomePost | null>(null);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  // What the locked VIP card's "Apoiar" opens: the creator's own link, held on
  // the server row (`communityLinks`, kind `support`). Null and the card has no
  // button, only the line that says who to ask.
  const supportLink = communitySupportOf(communityLinksOf(server));
  // TODO(creator-hub): report these through `recordCreatorHubEvent` (the
  // first-party funnel counters, another PR) once it is on main: a `view` when a
  // locked card with a support link is drawn, a `click` when "Apoiar" is
  // pressed. That helper did not exist when this was written and a second one
  // here would collide with it, so the card exposes the two callbacks and
  // nothing is recorded yet.
  const onSupportView = undefined;
  const onSupportClick = undefined;
  // Baú+: the server sells VIP inside pqp. Web and desktop only (this is the
  // web client; the phone apps have their own Baú with no price on it).
  const bau = useBauOffer(serverId, vipEnabled && feedAvailable);
  const bauOffer = bau.offer;
  const [payOpen, setPayOpen] = useState(false);
  const [payPostId, setPayPostId] = useState<string | null>(null);
  const [bauWelcome, setBauWelcome] = useState(false);
  const bauSelling = Boolean(bauOffer?.enabled && bauOffer.plan);
  const [identityEditing, setIdentityEditing] = useState(false);
  const [identityDraft, setIdentityDraft] = useState<CommunityIdentityDraft>(
    () => identityDraftFrom(server),
  );
  const [identitySaving, setIdentitySaving] = useState(false);
  const [identityError, setIdentityError] = useState<string | null>(null);
  const [identityDiscardOpen, setIdentityDiscardOpen] = useState(false);
  const [identityImageBusy, setIdentityImageBusy] = useState<
    "icon" | "banner" | "remove-icon" | "remove-banner" | null
  >(null);

  const load = useCallback(
    async (silent: boolean) => {
      if (!feedAvailable) {
        setPosts([]);
        setDrafts([]);
        setLoadError(null);
        return;
      }
      if (!silent) {
        setLoadError(null);
      }
      try {
        const [feed, staff] = await Promise.all([
          fetchCommunityHomePosts(serverId, locale),
          canManageServer
            ? fetchCommunityHomeDrafts(serverId)
            : Promise.resolve({ posts: [] }),
        ]);
        setPosts(feed.posts);
        setDrafts(staff.posts);
        setTranslationEnabled(feed.translationEnabled === true);
        setMobileRenditionEnabled(feed.mobileRenditionEnabled === true);
        setCustomCoverEnabled(feed.customCoverEnabled === true);
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) {
          setPosts([]);
          setDrafts([]);
          setLoadError(null);
          return;
        }
        if (!silent) {
          setLoadError(errorMessage(error, t("communityHome.error.load")));
        }
      }
    },
    [serverId, canManageServer, feedAvailable, locale, t],
  );

  useEffect(() => {
    setPosts(null);
    setDrafts([]);
    setCompose(emptyCompose());
    setStaffTab("feed");
    setActionError(null);
    void load(false);
  }, [load]);

  useEffect(() => {
    if (refreshSignal > 0) {
      void load(true);
    }
  }, [refreshSignal, load]);

  // A change to the fan's own membership on this server (paid elsewhere,
  // expired, refunded) can unlock or lock posts: read the feed again.
  useEffect(
    () =>
      onBauPlusUpdate((message) => {
        if (message.serverId === serverId) {
          void load(true);
        }
      }),
    [serverId, load],
  );

  const openBauPay = useCallback((postId: string | null) => {
    setPayPostId(postId);
    setPayOpen(true);
  }, []);

  // "Renovar" from Configurações, Assinaturas lands here with a request.
  useEffect(() => {
    if (bauSelling && takeBauPayRequest(serverId)) {
      openBauPay(null);
    }
    return onBauPayRequest((requested) => {
      if (requested === serverId && bauSelling && takeBauPayRequest(serverId)) {
        openBauPay(null);
      }
    });
  }, [serverId, bauSelling, openBauPay]);

  const reloadBau = bau.reload;
  const onBauPaid = useCallback(() => {
    setBauWelcome(true);
    void load(true);
    void reloadBau();
  }, [load, reloadBau]);

  const closeBauPay = useCallback(() => {
    setPayOpen(false);
    const postId = payPostId;
    if (postId && bauWelcome) {
      // Back to the post they wanted, now open.
      window.setTimeout(() => {
        document
          .querySelector(`[data-home-post-id="${CSS.escape(postId)}"]`)
          ?.scrollIntoView({ behavior: "smooth", block: "start" });
        setHighlightId(postId);
        window.setTimeout(
          () => setHighlightId((current) => (current === postId ? null : current)),
          2400,
        );
      }, 60);
    }
  }, [payPostId, bauWelcome]);

  function renderUnlock(post: CommunityHomePost): ReactNode {
    if (!bauSelling || !bauOffer) {
      return undefined;
    }
    return (
      <BauPlusPaywall
        offer={bauOffer}
        serverName={serverName}
        hint={post.lockedHint}
        onStart={() => openBauPay(post.id)}
      />
    );
  }

  useEffect(() => {
    if (!notice) {
      return;
    }
    const timer = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    setIdentityEditing(false);
    setIdentityDraft(identityDraftFrom(server));
    setIdentityError(null);
    setIdentityImageBusy(null);
    // Identity belongs to this server. A switch must not carry a draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- serverId is the switch
  }, [serverId]);

  useEffect(() => {
    if (!identityEditing) {
      return;
    }
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape" || identitySaving || identityImageBusy) {
        return;
      }
      if (identityDiscardOpen) {
        return;
      }
      if (identityDraftDirty(server, identityDraft)) {
        event.preventDefault();
        setIdentityDiscardOpen(true);
        return;
      }
      setIdentityEditing(false);
      setIdentityDraft(identityDraftFrom(server));
      setIdentityError(null);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    identityDiscardOpen,
    identityDraft,
    identityEditing,
    identityImageBusy,
    identitySaving,
    server,
  ]);

  function startIdentityEdit() {
    setIdentityDraft(identityDraftFrom(server));
    setIdentityError(null);
    setIdentityEditing(true);
    setStaffTab("feed");
  }

  function cancelIdentityEdit() {
    if (identitySaving || identityImageBusy) {
      return;
    }
    setIdentityDiscardOpen(false);
    setIdentityEditing(false);
    setIdentityDraft(identityDraftFrom(server));
    setIdentityError(null);
  }

  function requestCancelIdentityEdit() {
    if (identitySaving || identityImageBusy) {
      return;
    }
    if (identityDraftDirty(server, identityDraft)) {
      setIdentityDiscardOpen(true);
      return;
    }
    cancelIdentityEdit();
  }

  async function saveIdentity() {
    const preparedLinks = identityDraft.linkUrls
      .map((url) => url.trim())
      .filter(Boolean);
    for (const url of preparedLinks) {
      if (!parseCommunityLink(url)) {
        setIdentityError(t("communities.settings.linksInvalid"));
        return;
      }
    }
    const supportText = identityDraft.supportText.trim();
    if (supportText && !parseCommunitySupport(supportText)) {
      setIdentityError(t("communities.support.invalid"));
      return;
    }
    setIdentitySaving(true);
    setIdentityError(null);
    try {
      const res = await updateCommunitySettings(serverId, {
        tagline:
          identityDraft.tagline.trim() === ""
            ? null
            : identityDraft.tagline.trim(),
        about:
          identityDraft.about.trim() === "" ? null : identityDraft.about.trim(),
        links: preparedLinks.map((url) => ({ url })),
        support: supportText === "" ? null : supportText,
      });
      onServerUpdated?.({
        ...server,
        isCommunity: res.community.isCommunity,
        communityTagline: res.community.tagline,
        communityAbout: res.community.about,
        communityLinks: res.community.links,
        communitySlug: res.community.slug,
      });
      setIdentityEditing(false);
      setNotice("communityHome.identity.saved");
    } catch (error) {
      setIdentityError(
        errorMessage(error, t("communities.settings.failed")),
      );
    } finally {
      setIdentitySaving(false);
    }
  }

  async function pickIdentityImage(kind: "icon" | "banner", file: File) {
    setIdentityImageBusy(kind);
    setIdentityError(null);
    try {
      onServerUpdated?.(await uploadServerImage(serverId, kind, file));
    } catch (error) {
      setIdentityError(
        errorMessage(error, t("serverSettings.identity.failed")),
      );
    } finally {
      setIdentityImageBusy(null);
    }
  }

  async function removeIdentityImage(kind: "icon" | "banner") {
    setIdentityImageBusy(kind === "icon" ? "remove-icon" : "remove-banner");
    setIdentityError(null);
    try {
      const res = await deleteServerImage(serverId, kind);
      onServerUpdated?.(res.server);
    } catch (error) {
      setIdentityError(
        errorMessage(error, t("serverSettings.identity.removeFailed")),
      );
    } finally {
      setIdentityImageBusy(null);
    }
  }

  // The inspector exists only for staff on a VIP-enabled instance; anybody
  // else always sees `post.locked` as the API computed it for them.
  const inspectorMode = canManageServer ? inspector : "auto";

  function patchPost(id: string, patch: Partial<CommunityHomePost>) {
    setPosts((previous) =>
      previous
        ? previous.map((post) => (post.id === id ? { ...post, ...patch } : post))
        : previous,
    );
  }

  async function withAction<T>(run: () => Promise<T>): Promise<T | null> {
    setActionError(null);
    try {
      return await run();
    } catch (error) {
      setActionError(errorMessage(error, t("communityHome.error.generic")));
      return null;
    }
  }

  function beginEdit(post: CommunityHomePost) {
    setCompose(composeFromPost(post, channels));
    setStaffTab("compose");
  }

  async function removePost(post: CommunityHomePost) {
    const ok = await withAction(() =>
      deleteCommunityHomePost(serverId, post.id),
    );
    if (ok) {
      setPosts((previous) =>
        previous ? previous.filter((p) => p.id !== post.id) : previous,
      );
      setDrafts((previous) => previous.filter((p) => p.id !== post.id));
      setNotice("communityHome.notice.deleted");
    }
  }

  async function publishNow(post: CommunityHomePost) {
    const result = await withAction(() =>
      publishCommunityHomePost(serverId, post.id),
    );
    if (result) {
      setDrafts((previous) => previous.filter((p) => p.id !== post.id));
      setPosts((previous) => [result.post, ...(previous ?? [])]);
      setNotice("communityHome.notice.published");
      setStaffTab("feed");
    }
  }

  async function togglePin(post: CommunityHomePost) {
    const result = await withAction(() =>
      pinCommunityHomePost(serverId, post.id, { pinned: !post.pinned }),
    );
    if (!result) {
      return;
    }
    // One pinned post per server: whatever was pinned before is not any more,
    // so clear the flag locally rather than waiting for the refetch.
    setPosts((previous) =>
      previous
        ? previous
            .map((p) =>
              p.id === result.post.id
                ? result.post
                : result.post.pinned
                  ? { ...p, pinned: false }
                  : p,
            )
            .sort((a, b) => {
              if (a.pinned !== b.pinned) {
                return a.pinned ? -1 : 1;
              }
              return (
                new Date(b.publishedAt ?? b.createdAt).getTime() -
                new Date(a.publishedAt ?? a.createdAt).getTime()
              );
            })
        : previous,
    );
    setNotice(
      result.post.pinned
        ? "communityHome.notice.pinned"
        : "communityHome.notice.unpinned",
    );
  }

  async function toggleLock(post: CommunityHomePost) {
    const visibility = post.visibility === "members" ? "free" : "members";
    const result = await withAction(() =>
      updateCommunityHomePost(serverId, post.id, { visibility }),
    );
    if (!result) {
      return;
    }
    patchPost(result.post.id, result.post);
    setDrafts((previous) =>
      previous.map((item) =>
        item.id === result.post.id ? result.post : item,
      ),
    );
    setNotice(
      result.post.visibility === "members"
        ? "communityHome.notice.locked"
        : "communityHome.notice.unlocked",
    );
  }

  async function unschedule(post: CommunityHomePost) {
    const result = await withAction(() =>
      unpublishCommunityHomePost(serverId, post.id),
    );
    if (result) {
      setDrafts((previous) =>
        previous.map((p) => (p.id === post.id ? result.post : p)),
      );
      setNotice("communityHome.notice.unscheduled");
    }
  }

  function onComposed(
    post: CommunityHomePost,
    action: ComposeAction,
    announce: { channelName: string; ok: boolean } | null,
  ) {
    setCompose(emptyCompose());
    setAnnounceWarning(
      announce && !announce.ok
        ? t("communityHome.compose.announceFailed", {
            channel: announce.channelName,
          })
        : null,
    );
    // Reconcile both lists from the returned post rather than guessing.
    setPosts((previous) => {
      const rest = (previous ?? []).filter((p) => p.id !== post.id);
      return post.status === "published"
        ? [post, ...rest].sort(
            (a, b) =>
              new Date(b.publishedAt ?? b.createdAt).getTime() -
              new Date(a.publishedAt ?? a.createdAt).getTime(),
          )
        : rest;
    });
    setDrafts((previous) => {
      const rest = previous.filter((p) => p.id !== post.id);
      return post.status === "published" ? rest : [post, ...rest];
    });
    if (action === "publish" || post.status === "published") {
      setNotice("communityHome.notice.published");
      setStaffTab("feed");
    } else if (action === "schedule") {
      setNotice("communityHome.notice.scheduled");
      setStaffTab("drafts");
    } else {
      setNotice("communityHome.notice.draftSaved");
      setStaffTab("drafts");
    }
  }

  const sendable = useCallback(
    (channelId: string) => canSendInChannel?.(channelId) ?? true,
    [canSendInChannel],
  );
  const shareChannels = useMemo(
    () => shareableChannels(channels, sendable),
    [channels, sendable],
  );
  const announceChannel = useMemo(
    () => pickAnnounceChannel(channels, sendable),
    [channels, sendable],
  );

  async function copyPostLink(post: CommunityHomePost) {
    try {
      await navigator.clipboard.writeText(
        `${window.location.origin}${bauPostPath(post.serverId, post.id)}`,
      );
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 2500);
    } catch {
      setActionError(t("communityHome.error.generic"));
    }
  }

  // Reset the transient strips with the server they belong to.
  useEffect(() => {
    setShareTarget(null);
    setSharedNotice(null);
    setAnnounceWarning(null);
    setFocusedExtra(null);
    setHighlightId(null);
  }, [serverId]);

  useEffect(() => {
    if (!sharedNotice) {
      return;
    }
    const timer = setTimeout(() => setSharedNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [sharedNotice]);

  // A permalink (or a card in chat) names one post: show the feed, find the
  // post, scroll to it and mark it for a moment. A post older than the page
  // the feed loads is fetched on its own and shown at the top.
  useEffect(() => {
    if (!focusPostId || posts === null) {
      return;
    }
    setStaffTab("feed");
    let cancelled = false;
    const inFeed = posts.some((one) => one.id === focusPostId);
    const reveal = () => {
      if (cancelled) {
        return;
      }
      setHighlightId(focusPostId);
      const scroll = (behavior: ScrollBehavior) =>
        document
          .querySelector(`[data-home-post-id="${CSS.escape(focusPostId)}"]`)
          ?.scrollIntoView({ block: "start", behavior });
      requestAnimationFrame(() => scroll("smooth"));
      // Pictures and players above it settle after the first paint and move
      // the post; one more nudge once they have.
      settle = setTimeout(() => scroll("auto"), 700);
    };
    let settle: ReturnType<typeof setTimeout> | undefined;
    if (inFeed) {
      reveal();
    } else {
      void fetchCommunityHomePost(serverId, focusPostId)
        .then(({ post }) => {
          if (!cancelled && post.status === "published") {
            setFocusedExtra(post);
            reveal();
          }
        })
        .catch(() => undefined);
    }
    const timer = setTimeout(() => {
      setHighlightId((current) => (current === focusPostId ? null : current));
    }, 3200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      clearTimeout(settle);
    };
    // `posts` is read once per follow; a later refetch must not re-scroll.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusPostId, focusNonce, serverId, posts === null]);

  const shownPosts =
    posts && focusedExtra && !posts.some((one) => one.id === focusedExtra.id)
      ? [focusedExtra, ...posts]
      : posts;

  const feedEmpty = posts !== null && posts.length === 0;
  // A scheduled post lives in the drafts list, not the feed, so after a reload
  // it looked deleted. Staff get a strip on the feed that says it is still coming.
  const scheduled = drafts
    .filter((p) => p.status === "scheduled" && p.scheduledAt)
    .sort((a, b) => new Date(a.scheduledAt!).getTime() - new Date(b.scheduledAt!).getTime());
  const showIntro = !introDismissed && !canManageServer;

  function openCompose() {
    setStaffTab("compose");
  }

  useEffect(() => {
    if (composeNonce > 0 && canManageServer) {
      setStaffTab("compose");
    }
  }, [composeNonce, canManageServer]);

  function openDrafts() {
    setStaffTab("drafts");
  }

  function setViewer(mode: CommunityHomeViewerMode) {
    setInspector(mode);
    saveCommunityHomeViewerMode(mode);
  }

  // Seguir: the button is drawn only while the flag is on for THIS Baú.
  const { state: followState, refresh: refreshFollow } = useBauFollowState(
    serverId,
    Boolean(feedAvailable),
  );
  const [followOpen, setFollowOpen] = useState(false);
  const [followersOpen, setFollowersOpen] = useState(false);
  const followButton = (
    <BauFollowButton state={followState} onOpen={() => setFollowOpen(true)} />
  );
  const openFollowers =
    canManageServer && followState?.enabled
      ? () => setFollowersOpen(true)
      : undefined;

  const overlayOnCover = server.isCommunity && !identityEditing;
  const showPaneHeader = identityEditing || !server.isCommunity;
  const showStaffTools = canManageServer && feedAvailable;

  const staffTools =
    overlayOnCover && canManageServer ? (
      <StaffHomeTools
        inspector={inspector}
        draftsCount={drafts.length}
        onCompose={openCompose}
        onDrafts={openDrafts}
        onInspector={setViewer}
        onEditPage={startIdentityEdit}
        onFollowers={openFollowers}
        showCompose={Boolean(feedAvailable)}
      />
    ) : showStaffTools ? (
      <StaffHomeTools
        inspector={inspector}
        draftsCount={drafts.length}
        onCompose={openCompose}
        onDrafts={openDrafts}
        onInspector={setViewer}
        onFollowers={openFollowers}
        showCompose
      />
    ) : null;

  return (
    <ChannelRefsProvider
      serverId={serverId}
      channels={channels}
      onOpenChannel={onOpenChannel}
    >
    <div className="flex min-h-0 flex-1 flex-col" data-community-home-feed>
      {showPaneHeader && (
        <header className={cn("flex h-14 shrink-0 items-center gap-3 border-b border-border px-4", PANE_HEADER_REDESIGN, "redesign:gap-3")}>
          {onOpenNav && (
            <HomeDrawerButton onOpenNav={onOpenNav} />
          )}
          <h1 className={cn("min-w-0 flex-1 font-display text-base font-bold text-text", PANE_HEADER_TITLE_REDESIGN)}>
            {identityEditing
              ? t("communityHome.identity.editing")
              : t("communityHome.title")}
          </h1>
          {identityEditing ? (
            <div className="flex shrink-0 items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                disabled={identitySaving || Boolean(identityImageBusy)}
                onClick={requestCancelIdentityEdit}
                data-identity-edit-cancel
              >
                {t("communityHome.identity.cancel")}
              </Button>
              <Button
                type="button"
                disabled={identitySaving || Boolean(identityImageBusy)}
                onClick={() => {
                  if (identityDraftDirty(server, identityDraft)) {
                    void saveIdentity();
                    return;
                  }
                  cancelIdentityEdit();
                }}
                data-identity-edit-save
              >
                {identitySaving
                  ? t("communityHome.identity.saving")
                  : identityDraftDirty(server, identityDraft)
                    ? t("communityHome.identity.save")
                    : t("communityHome.identity.done")}
              </Button>
            </div>
          ) : (
            <div className="flex shrink-0 items-center gap-2">
              {followButton}
              {staffTools}
            </div>
          )}
        </header>
      )}
      {banner}
      {identityEditing && identityError && (
        <p
          role="alert"
          className="shrink-0 border-b border-danger/40 bg-danger/10 px-4 py-2 text-xs text-danger"
          data-identity-edit-error
        >
          {identityError}
        </p>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto">
        {server.isCommunity && (
          <CommunityIdentityHeader
            server={server}
            layout={
              identityEditing || !(feedAvailable && !feedEmpty)
                ? "poster"
                : "compact"
            }
            feedAvailable={feedAvailable}
            homeFeatureOn={homeFeatureOn}
            canManageServer={canManageServer}
            onOpenServerSettings={onOpenServerSettings}
            onStartEdit={
              overlayOnCover ? undefined : canManageServer ? startIdentityEdit : undefined
            }
            bannerStart={
              overlayOnCover && onOpenNav ? (
                <HomeDrawerButton onOpenNav={onOpenNav} />
              ) : undefined
            }
            bannerEnd={
              overlayOnCover ? (
                <>
                  {followButton}
                  {staffTools}
                </>
              ) : undefined
            }
            edit={
              identityEditing
                ? {
                    draft: identityDraft,
                    saving: identitySaving,
                    uploadsEnabled: mediaEnabled,
                    imageBusy: identityImageBusy,
                    onChange: (patch) =>
                      setIdentityDraft((current) => ({ ...current, ...patch })),
                    onPickImage: (kind, file) =>
                      void pickIdentityImage(kind, file),
                    onRemoveImage: (kind) => void removeIdentityImage(kind),
                    onError: setIdentityError,
                  }
                : undefined
            }
          />
        )}
        <div
          className={cn(
            server.isCommunity ? "px-5 pb-10 pt-6 sm:px-8" : "px-3 py-4 sm:px-4",
          )}
        >
        <div
          className={cn(
            "mx-auto flex flex-col gap-4",
            server.isCommunity ? "max-w-5xl" : "max-w-2xl",
          )}
        >
          {notice && (
            <p
              className="animate-rise rounded-lg border border-success/40 bg-success/10 px-3 py-2 text-xs text-success"
              role="status"
              data-home-notice
            >
              {t(notice)}
            </p>
          )}
          {(sharedNotice || linkCopied) && (
            <p
              className="animate-rise rounded-lg border border-success/40 bg-success/10 px-3 py-2 text-xs text-success"
              role="status"
              data-home-notice
            >
              {linkCopied ? t("communityHome.share.linkCopied") : sharedNotice}
            </p>
          )}
          {announceWarning && (
            <p
              className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning"
              role="status"
              data-home-announce-warning
            >
              {announceWarning}
            </p>
          )}
          {actionError && (
            <p className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger" role="alert">
              {actionError}
            </p>
          )}

          {canManageServer && staffTab === "compose" && (
            <>
              {feedEmpty && drafts.length === 0 && !compose.editingId && (
                <CommunityHomeStaffGuide variant="compose" vipEnabled={vipEnabled} />
              )}
              <ComposeCard
                state={compose}
                setState={setCompose}
                serverId={serverId}
                me={me}
                isOwner={isOwner}
                vipEnabled={vipEnabled}
                mediaEnabled={mediaEnabled}
                translationEnabled={translationEnabled}
                mobileRenditionEnabled={mobileRenditionEnabled}
                customCoverEnabled={customCoverEnabled}
                channels={channels}
                announceChannel={announceChannel}
                support={supportLink}
                onDone={onComposed}
                onCancelEdit={() => {
                  setCompose(emptyCompose());
                  setStaffTab("feed");
                }}
              />
            </>
          )}

          {canManageServer && staffTab === "drafts" && (
            <>
              {drafts.length === 0 ? (
                <p className="rounded-xl border border-dashed border-ink-4 px-4 py-6 text-center text-sm text-paper-muted">
                  {t("communityHome.drafts.empty")}
                </p>
              ) : (
                drafts.map((post) => (
                  <PostCard
                    key={post.id}
                    post={post}
                    me={me}
                    locked={false}
                    canManageServer
                    vipEnabled={vipEnabled}
                    mode="drafts"
                    onEdit={beginEdit}
                    onDelete={(target) => void removePost(target)}
                    onPublishNow={(target) => void publishNow(target)}
                    onUnpublish={(target) => void unschedule(target)}
                    onToggleLock={
                      vipEnabled ? (target) => void toggleLock(target) : undefined
                    }
                  />
                ))
              )}
            </>
          )}

          {(!canManageServer || staffTab === "feed") && (
            <>
              {server.isCommunity && onOpenChannel && (
                <OverviewStartHere
                  serverId={serverId}
                  channels={channels}
                  editing={identityEditing}
                  canManageServer={canManageServer}
                  onOpenChannel={onOpenChannel}
                />
              )}
              {showIntro && (
                <CommunityHomeIntroCard
                  serverName={serverName}
                  vipEnabled={vipEnabled}
                  onDismiss={onDismissIntro}
                />
              )}

              {bauOffer?.membership && (
                <BauPlusMembershipStrip
                  offer={bauOffer}
                  serverName={serverName}
                  serverIconUrl={server.iconUrl ?? null}
                  welcome={bauWelcome && !payOpen}
                  onDismissWelcome={() => setBauWelcome(false)}
                  onPay={() => openBauPay(null)}
                  onManage={() => requestSettingsSection("subscriptions")}
                  onChanged={() => void bau.reload()}
                />
              )}
              {bauOffer && bauSelling && (
                <BauPlusPayDialog
                  open={payOpen}
                  offer={bauOffer}
                  serverName={serverName}
                  serverIconUrl={server.iconUrl ?? null}
                  onClose={closeBauPay}
                  onPaid={onBauPaid}
                  onOfferStale={() => void bau.reload()}
                  primaryAfterPaid={payPostId ? "post" : "feed"}
                  onOpenMembership={() => {
                    setPayOpen(false);
                    requestSettingsSection("subscriptions");
                  }}
                />
              )}

              {loadError && (
                <div className="flex flex-wrap items-center gap-3 rounded-xl border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger">
                  <span className="min-w-0 flex-1">{loadError}</span>
                  <Button size="sm" variant="secondary" onClick={() => void load(false)}>
                    <RotateCcw className="mr-1.5 h-3.5 w-3.5" aria-hidden />
                    {t("communityHome.error.retry")}
                  </Button>
                </div>
              )}

              {canManageServer && scheduled.length > 0 && (
                <div
                  className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-surface-1 px-4 py-3 text-sm text-text"
                  data-home-scheduled-strip
                >
                  <CalendarClock className="h-4 w-4 shrink-0 text-accent" aria-hidden />
                  <span className="min-w-0 flex-1">
                    {t("communityHome.scheduledStrip", {
                      count: scheduled.length,
                      when: scheduledLabel(scheduled[0]!.scheduledAt!, scheduled[0]!.scheduleTimezone, locale),
                    })}
                  </span>
                  <Button size="sm" variant="secondary" onClick={openDrafts}>
                    {t("communityHome.scheduledStrip.open")}
                  </Button>
                </div>
              )}

              {posts === null && !loadError && (
                <div className="space-y-4" aria-busy="true">
                  {[0, 1].map((n) => (
                    <div
                      key={n}
                      className="h-40 animate-pulse rounded-xl border border-ink-4/60 bg-ink-3/30"
                    />
                  ))}
                </div>
              )}

              {feedEmpty &&
                (!feedAvailable ? (
                  canManageServer ? null : (
                    <p
                      className="text-sm text-text-tertiary"
                      data-home-empty
                    >
                      {t(
                        homeFeatureOn
                          ? "communityHome.identity.feedOff"
                          : "communityHome.identity.feedOffInstance",
                      )}
                    </p>
                  )
                ) : canManageServer ? (
                  <CommunityHomeStaffGuide
                    variant="empty"
                    vipEnabled={vipEnabled}
                    onCompose={() => setStaffTab("compose")}
                  />
                ) : (
                  <p
                    className="text-sm text-text-tertiary"
                    data-home-empty
                  >
                    {t("communityHome.empty.member", { name: serverName })}
                  </p>
                ))}

              {server.isCommunity &&
                !identityEditing &&
                (server.communityAbout ||
                  communityLinksOf(server).length > 0) &&
                posts &&
                posts.length > 0 && (
                  <div className="lg:hidden" data-identity-about-mobile>
                    <CommunityIdentityRail
                      about={server.communityAbout}
                      links={communityLinksOf(server)}
                      aboutLines={3}
                      showAboutLabel={false}
                    />
                  </div>
                )}

              {posts && posts.length > 0 && (
                <div
                  className={cn(
                    server.isCommunity &&
                    !identityEditing &&
                    Boolean(
                      server.communityAbout ||
                        communityLinksOf(server).length > 0,
                    ) &&
                      "grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_17rem]",
                  )}
                  data-home-posts
                >
                  <div className="flex flex-col gap-6">
                    {server.isCommunity && (
                      <h3 className="font-display text-lg font-bold text-text">
                        {t("communityHome.feed.heading")}
                      </h3>
                    )}
                    {(shownPosts ?? posts).map((post) => (
                <PostCard
                  key={post.id}
                  post={post}
                  highlighted={highlightId === post.id}
                  me={me}
                  locked={isPostLockedForViewer(
                    post,
                    canManageServer,
                    inspectorMode,
                  )}
                  canManageServer={canManageServer}
                  vipEnabled={vipEnabled}
                  support={supportLink}
                  onSupportView={onSupportView}
                  onSupportClick={onSupportClick}
                  unlock={renderUnlock(post)}
                  onPatch={(patch) => patchPost(post.id, patch)}
                  onEdit={canManageServer ? beginEdit : undefined}
                  onDelete={
                    canManageServer ? (target) => void removePost(target) : undefined
                  }
                  onTogglePin={
                    canManageServer ? (target) => void togglePin(target) : undefined
                  }
                  onToggleLock={
                    canManageServer && vipEnabled
                      ? (target) => void toggleLock(target)
                      : undefined
                  }
                  onShare={canManageServer ? setShareTarget : undefined}
                  onForward={onForwardPost}
                  onCopyLink={
                    canManageServer ? (target) => void copyPostLink(target) : undefined
                  }
                />
                    ))}
                    {vipEnabled && isVip && !canManageServer && (
                      <p className="text-center text-[11px] text-paper-muted">
                        {t("communityHome.vipMemberNote")}
                      </p>
                    )}
                  </div>
                  {server.isCommunity &&
                    !identityEditing &&
                    (server.communityAbout ||
                      communityLinksOf(server).length > 0) && (
                    <aside
                      className="hidden lg:sticky lg:top-4 lg:block"
                      data-identity-about-rail
                    >
                      <CommunityIdentityRail
                        about={server.communityAbout}
                        links={communityLinksOf(server)}
                        aboutLines={8}
                      />
                    </aside>
                  )}
                </div>
              )}
            </>
          )}
        </div>
        </div>
      </div>
      <ConfirmDialog
        open={identityDiscardOpen}
        title={t("communityHome.identity.discardTitle")}
        description={t("communityHome.identity.discardBody")}
        confirmLabel={t("communityHome.identity.discardConfirm")}
        onConfirm={cancelIdentityEdit}
        onClose={() => setIdentityDiscardOpen(false)}
      />
      {shareTarget && (
        <CommunityHomeShareDialog
          open
          serverId={serverId}
          postId={shareTarget.id}
          channels={shareChannels}
          defaultChannelId={announceChannel?.id ?? null}
          onClose={() => setShareTarget(null)}
          onShared={(channel) => {
            setShareTarget(null);
            setSharedNotice(
              t("communityHome.share.sent", { channel: channel.name }),
            );
          }}
        />
      )}
    </div>
      <BauFollowDialog
        open={followOpen}
        serverId={serverId}
        serverName={serverName}
        state={followState}
        onClose={() => setFollowOpen(false)}
        onChanged={() => void refreshFollow()}
      />
      {openFollowers && (
        <BauFollowersDialog
          open={followersOpen}
          serverId={serverId}
          onClose={() => setFollowersOpen(false)}
          onChanged={() => void refreshFollow()}
        />
      )}
    </ChannelRefsProvider>
  );
}
