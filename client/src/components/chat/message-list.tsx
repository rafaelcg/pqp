import { MENU_HEADING, MENU_SEPARATOR } from "@/components/ui/menu-items";
import { StoryQuoteCard } from "@/components/stories/story-quote-card";
import { Badge } from "@/components/ui/badge";
import {
  ArrowBendUpLeft,
  ChatCircleText,
  ChatsCircle,
  DotsThree,
  PencilSimple,
  Smiley,
  Play as PlayFill,
  PushPin as PushPinFill,
  UsersThree,
  WarningCircle as WarningCircleFill,
  WifiSlash,
  ArrowDown as ArrowDownGlyph,
  EyeSlash,
  ArrowBendUpRight as PhArrowBendUpRight,
  CheckCircle as PhCheckCircle,
  ClockCounterClockwise as PhClockCounterClockwise,
  Copy as PhCopy,
  Envelope as PhEnvelope,
  EnvelopeOpen as PhEnvelopeOpen,
  Flag as PhFlag,
  Gavel as PhGavel,
  Hash as PhHash,
  LinkSimple as PhLinkSimple,
  ListChecks as PhListChecks,
  PushPinSlash as PhPushPinSlash,
  Timer as PhTimer,
  Trash as PhTrash,
  UserMinus as PhUserMinus,
  type Icon as PhosphorGlyph,
} from "@phosphor-icons/react";
import { Icon, Icon as Glyph, type IconKind } from "@/components/ui/icon";
import { ChannelIntro, type ChannelIntroInfo } from "@/components/chat/channel-intro";
import { UnreadStrip } from "@/components/chat/unread-strip";
import { MessageFold } from "@/components/chat/message-fold";
import {
  MemberModerationDialog,
  type ModerationSubject,
} from "@/components/user/member-moderation-dialog";
import {
  moderationActions,
  moderationNeedsConfirmation,
  type ProfileModerationAction,
  type ProfileModerationContext,
} from "@/components/user/profile-relations";
import { applyMemberModeration, moderationActionLabel } from "@/lib/member-moderation";
import { describeMessageForMenu } from "@/lib/message-menu-excerpt";
import { orderMessageMenu } from "@/lib/message-menu-order";
import { isJumboEmoji } from "@/lib/emoji-only";
import { EmptyState as EmptyStateView } from "@/components/ui/empty-state";
import {
  CONTENT_CARD_FOCUS_REDESIGN,
  CONTENT_CARD_HOVER_REDESIGN,
  CONTENT_CARD_REDESIGN,
  CONTENT_KICKER_REDESIGN,
  CONTENT_MEDIA_REDESIGN,
} from "@/components/ui/content-card";
import type {
  Embed,
  MessageReaction,
  ThreadSummary,
  WebhookEmbed,
} from "@pqp/shared";
import { ServerBotTags } from "@/components/bots/server-bot-tags";
import { MESSAGE_BULK_DELETE_MAX, parseBotFaceAvatar } from "@pqp/shared";
import {
  AlertCircle,
  CircleCheck,
  WifiOff,
  ArrowDown,
  Check,
  Copy,
  CornerUpLeft,
  Flag,
  Forward,
  Hash,
  ImagePlay,
  Link,
  ListChecks,
  Mail,
  MailOpen,
  MessageSquarePlus,
  MessageSquareText,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Play,
  Reply,
  RotateCw,
  ShieldCheck,
  SmilePlus,
  Star,
  Crown,
  Trash2,
  Gavel,
  TimerOff,
  TimerReset,
  UserMinus,
  type LucideIcon,
} from "lucide-react";
import {
  cloneElement,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type TouchEvent as ReactTouchEvent,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { isRedesignOn, useRedesign } from "@/lib/redesign";
import { useMediaQuery } from "@/components/ui/use-media-query";
import { BELOW_SM_QUERY } from "@/lib/breakpoints";
import { useSwipeToReply } from "@/lib/swipe-to-reply";
import { ReactionWhoSheet } from "@/components/chat/reaction-who-sheet";
import { UserAvatar } from "@/components/user/user-avatar";
import { useChatDisplay } from "@/hooks/use-chat-display";
import { useRetroLook } from "@/hooks/use-appearance";
import { RankMarks } from "@/components/user/rank-marks";
import { StatusDot } from "@/components/user/status-dot";
import { AttachmentGrid } from "@/components/chat/attachment-grid";
import { VoiceNoteNamesContext } from "@/components/chat/voice-note-card";
import { MessageBody } from "@/components/chat/message-body";
import { BotActionCard, BotNoticeRow } from "@/components/chat/bot-action-card";
import { ChanceCard } from "@/components/chat/chance-card";
import { PollCard } from "@/components/chat/poll-card";
import { BauPostCard } from "@/components/chat/bau-post-card";
import { JamLinkCard } from "@/components/jam/jam-link-card";
import { selectJamCardLink, stripJamLink } from "@/lib/jam-share";
import { useJamCard } from "@/lib/jam-share-card";
import { ForwardCard } from "@/components/chat/forward-card";
import { forwardCommentOf } from "@/lib/forward";
import {
  selectBauCardLink,
  stripBauLink,
  useBauCard,
} from "@/lib/community-home/share-card";
import { EmojiPickerPanel } from "@/components/chat/emoji-picker";
import {
  CustomEmojiProvider,
  useCustomEmojiScope,
} from "@/components/chat/custom-emoji";
import {
  collapseCustomEmojiTokens,
  customEmojiTokensIn,
  expandCustomEmoji,
} from "@/lib/server-emoji";
import { ThreadChip } from "@/components/chat/thread-chip";
import { Reveal } from "@/components/ui/reveal";
import {
  ContextMenu,
  type ContextMenuItemDef,
} from "@/components/ui/context-menu";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Tooltip } from "@/components/ui/tooltip";
import { useProfilePopover } from "@/components/user/user-profile-popover";
import type { ProfileSubject } from "@/components/user/profile-relations";
import {
  failedSendCopy,
  messageCanRetry,
  messageRetryReady,
  remainingWaitSeconds,
  type ChatMessage,
  type TypingUser,
} from "@/hooks/use-chat";
import type { BotNotice, MemberRole, UserStatus } from "@pqp/shared";
import { usePrefersReducedMotion } from "@/hooks/use-reduced-motion";
import { messageRoutePath } from "@/lib/app-route";
import { QUICK_REACTIONS } from "@/lib/emoji-shortcodes";
import { messageMentionsYou } from "@/lib/message-mentions-you";
import { findFirstUnreadMessageId } from "@/lib/unread-divider";
import {
  highestRoleColor,
  identityMarks,
  rankBadges,
  streamNameHue,
  usernameFromTag,
} from "@/lib/author-display";
import { gifMessageMedia, type GifMedia } from "@/lib/gif-media";
import {
  ANCHORED_PANEL_PAD,
  placeAnchoredPanel,
} from "@/lib/anchored-panel";
import { formatReactionWho } from "@/lib/reaction-who";
import { translateMessage, useTranslation, type MessageKey } from "@/lib/i18n";
import { toggleMessageSelection } from "@/lib/message-selection";
import { splitArrivals } from "@/lib/message-arrivals";
import { scrollWithin } from "@/lib/scroll-within";
import { useMessageListWindowing } from "@/lib/message-list-windowing";
import {
  anchorShift,
  buildOffsets,
  meanRowHeight,
  planSegments,
  selectionKeepRange,
  topToCenterRow,
  totalHeightOf,
  windowPressure,
  windowRange,
  WINDOW_CONFIG,
  type RowRange,
} from "@/lib/message-window";
import { hintDietHides, useHintDiet } from "@/lib/hint-diet";
import { useInviteSpot } from "@/lib/invite-spot";
import { menuRoom, shouldOpenUp } from "@/lib/menu-flip";
import { extendUnreadTally, type UnreadTally } from "@/lib/unread-tally";
import {
  cn,
  formatDayLabel,
  formatFullTimestamp,
  formatTime,
  getApiBaseUrl,
  isSameDay,
} from "@/lib/utils";
import { MessageListSkeleton } from "@/components/ui/skeleton";
import { NudgeLine, NudgeNotice } from "@/components/chat/nudge-line";
import { nextRowIndex } from "@/lib/row-navigation";
import { AppSessionTimelineRow } from "@/components/apps/app-session-timeline-row";
import type {
  AuthorGoneCheck,
  MissingAuthor,
} from "@/hooks/use-confirmed-gone-authors";
import { Spinner } from "@/components/ui/spinner";

/** Consecutive messages from one author within this window render as one block. */
const GROUP_WINDOW_MS = 5 * 60 * 1000;
/** How close to the bottom still counts as "following the conversation". */
const STICKY_THRESHOLD_PX = 120;
/** Closer to the end than this, there is nothing below to jump to. */
const SCROLL_END_SLACK_PX = 4;
/** Distance from the top that triggers loading older history. */
const LOAD_MORE_THRESHOLD_PX = 240;
/**
 * How long the row the reader was on is held in place after older history is
 * prepended. The new rows start as `ROW_CONTENT_VISIBILITY` placeholders and
 * take their real height over the next frames (a one-line row is about 24px
 * against the 64px guess), and images settle later still.
 */
const ANCHOR_HOLD_MS = 1500;
/** How long a jumped-to message stays lit. */
const HIGHLIGHT_MS = 2_000;
/** Under the redesign, how long a load runs before its skeleton shows. */
const SKELETON_DELAY_MS = 300;

/** True once `on` has held for `ms`; false again the moment it drops. */
function useDelayedTrue(on: boolean, ms: number): boolean {
  const [due, setDue] = useState(false);
  useEffect(() => {
    if (!on) {
      setDue(false);
      return;
    }
    const timer = window.setTimeout(() => setDue(true), ms);
    return () => window.clearTimeout(timer);
  }, [on, ms]);
  return on && due;
}
/**
 * How long a jump's smooth scroll may take before it is treated as stopped,
 * for a browser without `scrollend` or a scroll that had nowhere to go (which
 * fires nothing at all).
 */
const JUMP_SETTLE_MS = 1_000;
/** At most this many re-centring frames once a jump's scroll has stopped. */
const JUMP_SETTLE_PASSES = 6;
/** Keys that scroll the transcript by hand and so end a jump in flight. */
const JUMP_YIELD_KEYS = new Set([
  "PageUp",
  "PageDown",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  " ",
]);
/** How long the "not loaded" answer to a jump stays on screen. */
const JUMP_NOTICE_MS = 3_000;

/** How far the transcript is scrolled up from its live end, in pixels. */
function distanceFromBottom(container: HTMLElement): number {
  return container.scrollHeight - container.scrollTop - container.clientHeight;
}

/** Where a row's top sits below the top of the scroll viewport, in px. */
function offsetInViewport(container: HTMLElement, node: HTMLElement): number {
  return node.getBoundingClientRect().top - container.getBoundingClientRect().top;
}

/** The first row whose bottom is inside the viewport, and where it sits. */
function firstVisibleRow(
  container: HTMLElement,
  ids: readonly string[],
  nodes: ReadonlyMap<string, HTMLElement>,
): { id: string; offset: number } | null {
  const top = container.getBoundingClientRect().top;
  for (const id of ids) {
    const node = nodes.get(id);
    if (node && node.getBoundingClientRect().bottom > top) {
      return { id, offset: node.getBoundingClientRect().top - top };
    }
  }
  return null;
}

/**
 * Skip layout and paint for a row while it is off screen, the cheap half of
 * virtualizing a transcript that can run to hundreds of messages in a busy
 * watch party. The row stays in the DOM (a permalink or Tab still finds it;
 * the browser renders it on demand when it scrolls near or gets focus) but
 * its subtree is excluded from style/layout work until then — a plain GIF
 * message and a poll card both cost nothing while scrolled away. `auto` in
 * the size lets the browser remember each row's real height after its first
 * render, so a row that scrolls back into view does not jump; the `64px`
 * fallback is only a guess for the very first paint.
 *
 * It implies paint containment, which clips everything at the box edge. A row
 * with the hover toolbar puts it on an inner wrapper, not the `<article>`,
 * because the toolbar hangs 12px above the article on purpose.
 */
const ROW_CONTENT_VISIBILITY: CSSProperties = {
  contentVisibility: "auto",
  containIntrinsicSize: "auto 64px",
};

/**
 * The windowed transcript (`lib/message-window.ts`, `docs/MESSAGE_LIST_WINDOWING.md`)
 * mounts a row only near the viewport, so `content-visibility` has nothing left
 * to do and does harm: an overscan row that the browser skips reports its 64px
 * placeholder as its height, and the guess that the spacers are built from
 * would be wrong for every row that has not been on screen. The windowed rows
 * are laid out in full.
 */
/** A selection longer than this many rows is not kept mounted. */
const SELECTION_KEEP_MAX_ROWS = 300;
/** The window moves once less than this share of its overscan is left. */
const WINDOW_RECENTER_SLACK = 0.4;
/** A change in the scroller's height that is worth re-planning the window for. */
const VIEWPORT_RESIZE_SLOP_PX = 40;
/** Used for the viewport height before the scroller has been measured. */
const FALLBACK_VIEWPORT_PX = 800;
/** The positions of rows are only ever needed as an array of ids and a number. */
const NO_OFFSETS = new Float64Array(1);

/**
 * Row positions from what has been measured: a measured row is its height, an
 * unmeasured one is the mean of the measured ones.
 */
function computeOffsets(
  ids: readonly string[],
  heights: ReadonlyMap<string, number>,
): Float64Array {
  const guess = meanRowHeight(heights.values());
  return buildOffsets(ids.length, (index) => heights.get(ids[index]!) ?? guess);
}

/** A planned scroll position, against the row that was first when it was planned. */
interface ViewTop {
  anchorId: string | null;
  top: number;
}

/** `top` in today's coordinates: the anchor row may have moved down. */
function resolveViewTop(
  viewTop: ViewTop,
  indexById: ReadonlyMap<string, number>,
  offsets: Float64Array,
): number {
  const index =
    viewTop.anchorId === null ? undefined : indexById.get(viewTop.anchorId);
  return (index === undefined ? 0 : (offsets[index] ?? 0)) + viewTop.top;
}

/** Where the rows area starts inside the scroller's scrolled content. */
function rowsAreaTop(container: HTMLElement, rowsArea: HTMLElement): number {
  return (
    rowsArea.getBoundingClientRect().top -
    container.getBoundingClientRect().top -
    container.clientTop +
    container.scrollTop
  );
}

/** First three of `QUICK_REACTIONS`, shown on the hover bar. */
const HOVER_QUICK_REACTIONS = QUICK_REACTIONS.slice(0, 3);

/** Hover toolbar sits on top of the row; a right-click still belongs to it. */
function forwardRowContextMenu(event: ReactMouseEvent) {
  event.preventDefault();
  event.stopPropagation();
  const article = event.currentTarget.closest("article");
  if (!(article instanceof HTMLElement)) {
    return;
  }
  article.dispatchEvent(
    new window.MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: event.clientX,
      clientY: event.clientY,
      button: 2,
    }),
  );
}

/** Roster facts the transcript uses to colour a name and draw a presence pip. */
export interface MessageAuthorInfo {
  rank?: MemberRole | null;
  roleIds?: string[];
  status?: UserStatus | null;
  username?: string | null;
  isCharacter?: boolean;
  handle?: string | null;
  /**
   * O recado. Not drawn in the transcript, which has no room for a second line
   * per message and would repeat it once per row anyway. It is carried so the
   * profile card opened FROM a message shows the same thing the card opened
   * from the member list shows, rather than being the one door into a person
   * that quietly drops a field.
   */
  customStatus?: string | null;
  /** For the people on an app's card in the log, which names and draws them. */
  displayName?: string | null;
  /** The roster's picture: a server bot's Breu, for its activity row. */
  avatarUrl?: string | null;
}

export interface MessageRoleColor {
  id: string;
  color: string | null;
  position: number;
  systemKey?: string | null;
  showBadge?: boolean;
}

/** Shared identity, so the default prop does not remount every row each render. */
const EMPTY_BLOCKED: ReadonlySet<string> = new Set<string>();

/** The staff rungs' glyphs, the same ones the member list draws. */
const MESSAGE_MODERATION_ICON: Record<ProfileModerationAction, LucideIcon> = {
  timeout: TimerOff,
  endTimeout: TimerReset,
  kick: UserMinus,
  ban: Gavel,
};

/**
 * Under the redesign, the Phosphor twin of each message menu row's Lucide
 * icon (`ContextMenuItemDef.glyph`). Keyed by the icon, so a row whose icon
 * follows its state (Fixar or Desafixar, lida or não lida) follows with it.
 */
const MESSAGE_MENU_GLYPHS = new Map<LucideIcon, { glyph: PhosphorGlyph; kind?: IconKind }>([
  [Reply, { glyph: ArrowBendUpLeft, kind: "symbol" }],
  [MessageSquareText, { glyph: ChatCircleText }],
  [MessageSquarePlus, { glyph: ChatsCircle }],
  [CircleCheck, { glyph: PhCheckCircle }],
  [Copy, { glyph: PhCopy, kind: "symbol" }],
  [Hash, { glyph: PhHash, kind: "symbol" }],
  [Link, { glyph: PhLinkSimple, kind: "symbol" }],
  [Forward, { glyph: PhArrowBendUpRight, kind: "symbol" }],
  [Mail, { glyph: PhEnvelope }],
  [MailOpen, { glyph: PhEnvelopeOpen }],
  [Pencil, { glyph: PencilSimple }],
  [Pin, { glyph: PushPinFill }],
  [PinOff, { glyph: PhPushPinSlash }],
  [Trash2, { glyph: PhTrash }],
  [ListChecks, { glyph: PhListChecks, kind: "symbol" }],
  [Flag, { glyph: PhFlag }],
  [TimerOff, { glyph: PhTimer }],
  [TimerReset, { glyph: PhClockCounterClockwise }],
  [UserMinus, { glyph: PhUserMinus }],
  [Gavel, { glyph: PhGavel }],
]);

function withMenuGlyph(item: ContextMenuItemDef): ContextMenuItemDef {
  const twin = item.icon ? MESSAGE_MENU_GLYPHS.get(item.icon) : undefined;
  return twin ? { ...item, glyph: twin.glyph, glyphKind: twin.kind } : item;
}

/** A staff rung's label in the message menu, which names the person. */
function staffRungLabel(
  rung: ProfileModerationAction,
  name: string,
  deleteAndBan: boolean,
  t: ReturnType<typeof useTranslation>["t"],
): string {
  switch (rung) {
    case "timeout":
      return t("chat.menu.timeout", { name });
    case "kick":
      return t("chat.menu.kick", { name });
    case "ban":
      return deleteAndBan ? t("chat.menu.deleteAndBan") : t("chat.menu.ban", { name });
    default:
      return moderationActionLabel(rung, t);
  }
}

/** A run of back-to-back curtained messages; `ids` is shared by the run. */
type BlockedRun = { lead: boolean; ids: string[] };
const NO_BLOCKED_RUNS: ReadonlyMap<string, BlockedRun> = new Map();
const EMPTY_AUTHORS: ReadonlyMap<string, MessageAuthorInfo> = new Map();
const EMPTY_ROLES: readonly MessageRoleColor[] = [];

interface MessageListProps {
  messages: ChatMessage[];
  /**
   * The people in a conversation, for the names on voice note receipts
   * ("Dede ouviu"). A listener who never wrote in the conversation is not
   * among the message authors, so the authors alone cannot name them.
   */
  participants?: readonly { id: string; displayName: string }[];
  /**
   * The reader owns this server and is alone in it. The empty channel then
   * says so and offers the invite, instead of telling nobody to say hi.
   * Copies the short paste; rejects when it could not.
   */
  onCopyOwnerInvite?: () => Promise<void>;
  currentUserId: string | null;
  currentUsername?: string | null;
  serverId?: string | null;
  channelId?: string | null;
  isLoading?: boolean;
  /**
   * The history request for this channel failed. What is on screen is then not
   * the channel, so the empty state ("say hi") would be a lie: a blip would make
   * every channel look wiped. Shown instead of it, with `onRetryHistory`.
   */
  historyFailed?: boolean;
  onRetryHistory?: () => void;
  hasMore?: boolean;
  /** People typing show under the composer (the redesign's status line). */
  typingInComposer?: boolean;
  /**
   * A server text channel's name (null everywhere else), its topic and what
   * the viewer may do there: under the redesign, the greeting above the first
   * message and the empty channel's cards (`channel-intro.tsx`). Separate
   * props, so the list's memo holds.
   */
  introName?: string | null;
  introTopic?: string | null;
  onIntroCopyInvite?: () => Promise<void>;
  onIntroEdit?: () => void;
  /** True while the loaded window stops short of the newest message. */
  hasNewer?: boolean;
  isLoadingOlder?: boolean;
  isLoadingNewer?: boolean;
  /**
   * The rows are a remembered copy and the server's page is still on its way
   * (`lib/recent-places.ts`). Older history cannot be asked for until it lands.
   */
  fromMemory?: boolean;
  typingUsers?: TypingUser[];
  /** Why a server bot did not answer this member here, for them alone. */
  botNotice?: BotNotice | null;
  onDismissBotNotice?: () => void;
  canModerate?: boolean;
  /**
   * Authors this reader has blocked. Their messages are collapsed here rather
   * than filtered out on the server: dropping rows from a keyset-paginated
   * channel would corrupt the page counts the history cursor depends on, and
   * a gap in a shared conversation is harder to read than a curtain over it.
   */
  blockedAuthorIds?: ReadonlySet<string>;
  /** Scrolled into view and flashed once it renders. */
  highlightMessageId?: string | null;
  onHighlightHandled?: () => void;
  onToggleReaction: (messageId: string, emoji: string) => void;
  onVotePoll?: (messageId: string, optionId: string) => void;
  onClosePoll?: (messageId: string) => void;
  onLoadOlder?: () => Promise<number>;
  onLoadNewer?: () => Promise<number>;
  /** Fetch history around a message that is not in the loaded window. */
  onJumpToMessage?: (messageId: string) => Promise<boolean>;
  /** Drop the history window and reload the newest page. */
  onJumpToPresent?: () => Promise<boolean>;
  onEditMessage?: (messageId: string, body: string) => Promise<void>;
  onDeleteMessage?: (messageId: string) => Promise<void>;
  /** A menu action that failed after its dialog closed (the app's error strip). */
  onActionError?: (message: string) => void;
  /**
   * Delete a hand-picked set in one call, MANAGE_MESSAGES only.
   *
   * Absent and the select mode below does not exist at all: no menu entry, no
   * checkboxes, no bar. Present and it is still only offered to a reader who
   * `canModerate`, since the server refuses everyone else.
   */
  onBulkDelete?: (messageIds: string[]) => Promise<void>;
  onRetryMessage?: (nonce: string) => void;
  onDiscardMessage?: (nonce: string) => void;
  onReplyTo?: (message: ChatMessage) => void;
  onPinMessage?: (messageId: string) => Promise<void>;
  onUnpinMessage?: (messageId: string) => Promise<void>;
  /**
   * Opens the report dialog for this message. Offered on anyone else's message
   * in any channel, conversations included — where a report goes is the
   * server's decision, not this component's, so nothing here tries to work out
   * whether the channel has moderators.
   */
  onReportMessage?: (message: ChatMessage) => void;
  /**
   * The staff rungs on somebody else's message (redesign only): the same
   * context the profile card reads, so the menu never offers what the API
   * would refuse.
   */
  moderation?: ProfileModerationContext | null;
  /** Client-render-only: the server unfurls and caches regardless, so turning
   * this off only stops this reader's own client from drawing the card. */
  showLinkEmbeds?: boolean;
  // --- threads ---
  /**
   * Start a thread from a message that has none. Absent inside the thread
   * panel itself (threads do not nest) and in conversations (a DM already is
   * the scoped side-conversation a thread would create).
   */
  onStartThread?: (message: ChatMessage) => void;
  /** Open the panel for a message's existing thread. */
  onOpenThread?: (thread: ThreadSummary, message: ChatMessage) => void;
  /** Thread channel ids with unread activity — drawn as a dot on the chip,
   * never on the parent channel's own badge. */
  unreadThreadIds?: ReadonlySet<string>;
  /** The thread the panel is currently showing, so its chip reads as open. */
  activeThreadId?: string | null;
  /** Roster lookup for name colour, rank glyph, and presence. */
  authors?: ReadonlyMap<string, MessageAuthorInfo>;
  /**
   * `authors` is this server's whole roster, loaded: an author missing from it
   * is no longer a member (left, kicked, banned) and gets a quiet "saiu" tag.
   * False while it loads, in a conversation, or anywhere the map is partial.
   */
  authorsComplete?: boolean;
  /**
   * What makes "saiu" safe to show. A roster up to 15s old lacks somebody who
   * just joined and posted first, so the tag waits for a fresh read that still
   * lacks the author (`useConfirmedGoneAuthors`). Without it no tag is drawn.
   */
  authorGoneCheck?: AuthorGoneCheck;
  /** Painted roles, for the highest-position colour on a name. */
  roles?: readonly MessageRoleColor[];
  /** True while Mark unread is holding this channel's read cursor. */
  unreadHeld?: boolean;
  onForward?: (message: ChatMessage) => void;
  onMarkUnread?: (message: ChatMessage) => void;
  onMarkRead?: () => void;
  /**
   * Whether the reader is at the live end: the channel's history has loaded,
   * and the list is pinned to the bottom of its newest page. Called on mount,
   * on every change, and with false on unmount or when the channel changes,
   * always with the channel it is about. The live read ack uses it so a
   * message below a reader scrolled up in history, or one that lands while
   * the channel's history is still loading, is not marked read.
   */
  onLiveEndChange?: (atLiveEnd: boolean, channelId: string | null) => void;
  /**
   * The list is off screen and the page is telling the reader what arrives in
   * it (a phone's call, `lib/phone-room.ts`). It has no height there, so a
   * scroll goes nowhere: landing on the NEW rule was recorded as done, stopped
   * following the end, and the chat opened at the top of its history. Away, the
   * list keeps to its end, and opens on the message that was announced.
   */
  away?: boolean;
  /**
   * Last-read cursor from *before* this visit marked the channel read. The NEW
   * rule sits on the first message after it and stays until the channel changes.
   */
  unreadSince?: string | null;
  /** Composer ArrowUp: start editing this id, then call `onEditMessageHandled`. */
  editMessageId?: string | null;
  onEditMessageHandled?: () => void;
  /**
   * STREAM CHAT, the shape Twitch, YouTube and Kick all use beside a film: no
   * avatars, every message carries its name, `name: message` on one line,
   * names always coloured, no timestamps, a badge before the people running
   * the show. The room decides it (a watch party channel), not a setting.
   * Anything that is not plain text (attachments, polls, embeds, replies)
   * keeps its ordinary block under the line, so nothing is lost.
   */
  variant?: "default" | "stream";
  /** Who is running the party, for the badges before their names. */
  streamBadges?: { hostUserId: string; cohostIds: ReadonlySet<string> } | null;
  /** A forum post's transcript. See `ForumPostDecor`. */
  forumPost?: ForumPostDecor | null;
  /**
   * Window the transcript: mount only the rows near the viewport. Left
   * undefined it follows the runtime flag `message_list_windowing`
   * (`lib/message-list-windowing.ts`); a test passes it to pin one mode.
   */
  windowing?: boolean;
}

/**
 * What a forum post adds to its transcript (`ThreadPanel variant="forum-post"`):
 * the OP badge on the author's name wherever they speak, the accepted
 * answer's green edge, "Marcar como solução" on replies for whoever may pick
 * one, and the Solução card right under the opening message.
 */
/**
 * A forum post's opening message reads as the post's body, not as one more
 * chat line: a larger size and a looser line, set through the same variables
 * every message body already reads. `contents`, so the row's layout, its
 * measuring and its hover are exactly what they were.
 *
 * The reader's own chat text size (Appearance) is a floor, never a ceiling:
 * `max()` keeps a bigger setting. A custom property cannot read itself on the
 * same element, so the outer wrapper copies the inherited value under another
 * name and the inner one derives the real variables from the copy.
 */
const FORUM_OPENING_BASE_STYLE = {
  "--forum-user-font-size": "var(--chat-font-size)",
  "--forum-user-line-height": "var(--chat-line-height)",
} as CSSProperties;
const FORUM_OPENING_STYLE = {
  "--chat-font-size": "max(16px, var(--forum-user-font-size))",
  "--chat-line-height": "max(26px, var(--forum-user-line-height))",
} as CSSProperties;

function ForumOpeningScope({ active, children }: { active: boolean; children: ReactNode }) {
  if (!active) {
    return <>{children}</>;
  }
  return (
    <div className="contents" style={FORUM_OPENING_BASE_STYLE}>
      <div className="contents" data-forum-opening="" style={FORUM_OPENING_STYLE}>
        {children}
      </div>
    </div>
  );
}

export interface ForumPostDecor {
  /** The post's author: an OP badge on every one of their rows. */
  authorId: string | null;
  /** The reply marked as the answer. */
  acceptedAnswerId: string | null;
  /** Drawn under the opening message, once it is loaded. */
  afterOpening?: ReactNode;
  /** Present when this reader may pick the answer (the author, or staff). */
  onToggleAnswer?: (messageId: string) => void;
  /**
   * A first visit lands at the top of the loaded window, on the question,
   * not on the newest reply. The post view pages history back to the opening
   * message before it hands the window over (`lib/forum-landing.ts`).
   */
  landAtTop?: boolean;
  /**
   * Drawn at the very top of the scrolling transcript, above the first
   * message: on a phone the post's title and status scroll with it, and the
   * header takes the title over once this has scrolled off.
   */
  listHeader?: ReactNode;
}

interface Row {
  message: ChatMessage;
  startsGroup: boolean;
  dayLabel: string | null;
}

/**
 * One row's cached build, keyed by message id: the `Row` object itself, and
 * the neighbor it was built against — `startsGroup`/`dayLabel` depend on the
 * PREVIOUS message too, so a cache hit has to confirm that one has not moved
 * as well, not just this message.
 */
interface RowCacheEntry {
  row: Row;
  message: ChatMessage;
  previous: ChatMessage | undefined;
}

/**
 * `messages.map()` used to build a brand-new `{ message, startsGroup,
 * dayLabel }` object for every row on every call — which runs on every new
 * message, reaction, edit, anything that gives `messages` a new array
 * reference. `MessageRow` is `memo()`'d, but `row` is one of its props, so a
 * fresh `Row` object for an UNCHANGED message still reads as "this row's
 * props changed" and defeats the memo for the other 200+ rows a live
 * message did not touch, every single time one arrives. Profiling a busy
 * watch party (see message-list.tsx's PR history) found this was the
 * largest remaining cost: hundreds of rows re-running their full render,
 * including two `Intl` timestamp formats each, on every new message.
 *
 * `cache` persists across calls (a `useRef` in `MessageList`) and hands back
 * the SAME `Row` object for a message whose own data and immediate
 * predecessor have not changed — which, for ordinary appends (the normal
 * shape of live chat: new messages land at the end, older ones do not move),
 * is every row except the new one. An edit or a reaction still gets a fresh
 * `Row`, correctly, because the message object itself is a new reference.
 */
/** Per `buildRows` result: the lowest index whose `Row` was rebuilt, or its length. */
const firstRebuiltRow = new WeakMap<readonly Row[], number>();

function buildRows(
  messages: readonly ChatMessage[],
  cache: Map<string, RowCacheEntry>,
): Row[] {
  const rows: Row[] = new Array(messages.length);
  const seen = new Set<string>();
  let firstRebuilt = messages.length;
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    const previous = index > 0 ? messages[index - 1] : undefined;
    seen.add(message.id);

    const cached = cache.get(message.id);
    if (
      cached &&
      cached.message === message &&
      cached.previous === previous
    ) {
      rows[index] = cached.row;
      continue;
    }

    if (index < firstRebuilt) {
      firstRebuilt = index;
    }
    const newDay =
      !previous || !isSameDay(previous.createdAt, message.createdAt);
    const withinWindow =
      previous !== undefined &&
      previous.authorId === message.authorId &&
      new Date(message.createdAt).getTime() -
        new Date(previous.createdAt).getTime() <
        GROUP_WINDOW_MS;

    const row: Row = {
      message,
      // A reply always opens a block: its quote header needs the author line
      // above it to read as an answer rather than a stray fragment.
      startsGroup: newDay || !withinWindow || Boolean(message.replyTo),
      dayLabel: newDay ? formatDayLabel(message.createdAt) : null,
    };
    cache.set(message.id, { row, message, previous });
    rows[index] = row;
  }

  // A message that scrolled out of the loaded window (pagination, a bulk
  // delete) should not keep its entry forever — same reasoning as the row
  // callback cache below.
  for (const id of cache.keys()) {
    if (!seen.has(id)) {
      cache.delete(id);
    }
  }

  firstRebuiltRow.set(rows, firstRebuilt);
  return rows;
}

/** Consecutive pings in a group share one wash, not a stack of rounded cards. */
function mentionJoins(
  rows: Row[],
  mentions: readonly boolean[],
  index: number,
  firstUnreadId: string | null,
): { joinTop: boolean; joinBottom: boolean } {
  if (!mentions[index]) {
    return { joinTop: false, joinBottom: false };
  }
  const row = rows[index]!;
  const next = rows[index + 1];
  const joinTop = Boolean(
    mentions[index - 1] &&
      !row.startsGroup &&
      !row.dayLabel &&
      row.message.id !== firstUnreadId,
  );
  const joinBottom = Boolean(
    next &&
      mentions[index + 1] &&
      !next.startsGroup &&
      !next.dayLabel &&
      next.message.id !== firstUnreadId,
  );
  return { joinTop, joinBottom };
}

function mentionRowRadius(joinTop: boolean, joinBottom: boolean): string {
  // Under the redesign the same joins, on the row's own corner.
  if (joinTop && joinBottom) {
    return "rounded-none redesign:rounded-none";
  }
  if (joinTop) {
    return "rounded-b-md redesign:rounded-t-none redesign:rounded-b-[var(--message-row-radius)]";
  }
  if (joinBottom) {
    return "rounded-t-md redesign:rounded-b-none redesign:rounded-t-[var(--message-row-radius)]";
  }
  return "rounded-md";
}

/*
 * A message row under the redesign: inset from the pane's edges with the
 * row's corner, so the hover and a mention are rounded fills as in the
 * mockup. The padding gives back what the inset takes, so the text does not
 * move. Every string is redesign-only.
 */
const MESSAGE_ROW_REDESIGN =
  "redesign:mx-2 redesign:rounded-[var(--message-row-radius)] redesign:px-3";
/*
 * The avatar's size under the redesign: 40 on desktop, 36 on a phone, 32 in a
 * thread (`--message-avatar` in index.css). The gutter keeps its 56px, so the
 * text column does not move between sizes.
 */
const MESSAGE_AVATAR_REDESIGN =
  "redesign:h-[var(--message-avatar)] redesign:w-[var(--message-avatar)]";
/** The time beside a name and in the gutter. */
const MESSAGE_TIME_REDESIGN = "redesign:text-xs redesign:text-text-tertiary";
/*
 * The chrome on a message (s-message-chrome), under the redesign. The hover
 * toolbar floats as a pill on the popover surface; its buttons are 32px
 * circles. The "more" panel is the menu's panel, and its rows the menu's rows,
 * so it matches the right-click menu that repeats it.
 */
const TOOLBAR_REDESIGN =
  "redesign:-top-4 redesign:right-3 redesign:gap-0.5 redesign:rounded-full redesign:border-[color:var(--popover-border)] redesign:bg-[color:var(--popover-surface)] redesign:p-1 redesign:shadow-[var(--popover-shadow)]";
const TOOLBAR_BUTTON_REDESIGN =
  "redesign:h-8 redesign:w-8 redesign:rounded-full redesign:text-text-secondary redesign:hover:bg-[color:var(--menu-row-hover)] redesign:hover:text-text redesign:focus-visible:ring-[color:var(--color-focus-ring)] redesign:focus-visible:ring-offset-[color:var(--popover-surface)]";
/** A quick reaction you already gave: the accent's soft fill. */
const TOOLBAR_BUTTON_ON_REDESIGN =
  "redesign:bg-accent-soft redesign:hover:bg-accent-soft redesign:shadow-[inset_0_0_0_1.5px_var(--color-accent)]";
/** Never so short that it is a slit, however little room there is. */
const MORE_MENU_MIN_PX = 160;
const MORE_PANEL_REDESIGN =
  "redesign:w-56 redesign:rounded-[var(--menu-radius)] redesign:border-[color:var(--popover-border)] redesign:bg-[color:var(--popover-surface)] redesign:p-[var(--menu-pad)] redesign:shadow-[var(--popover-shadow)]";
/** A reaction: a pill on a text tint; yours is the accent's soft fill, ringed. */
const REACTION_REDESIGN =
  "redesign:h-7 redesign:gap-1.5 redesign:border-transparent redesign:px-2.5 redesign:text-[0.8125rem] redesign:focus-visible:ring-accent";
const REACTION_OFF_REDESIGN =
  "redesign:bg-[color:var(--content-glyph-bg)] redesign:text-text-secondary redesign:hover:border-transparent redesign:hover:bg-[color:var(--content-card-hover)] redesign:hover:text-text";
const REACTION_ON_REDESIGN =
  "redesign:bg-accent-soft redesign:text-on-accent-soft redesign:shadow-[inset_0_0_0_1.5px_var(--color-accent)]";

/*
 * The list's own chrome (s-log-chrome), under the redesign: the load buttons
 * are the secondary pill; what floats over the log (the jump pill, the "that
 * message is gone" note, the bulk bar) sits on the popover surface.
 */
const LOG_LOAD_REDESIGN =
  "redesign:border-0 redesign:bg-[color:var(--button-secondary-bg)] redesign:px-3.5 redesign:py-1.5 redesign:font-semibold redesign:text-text redesign:hover:bg-[color:var(--button-secondary-hover)] redesign:hover:text-text redesign:focus-visible:outline-none redesign:focus-visible:ring-2 redesign:focus-visible:ring-accent";
const LOG_FLOAT_REDESIGN =
  "redesign:border-[color:var(--popover-border)] redesign:bg-[color:var(--popover-surface)] redesign:shadow-[var(--popover-shadow)] redesign:backdrop-blur-none";

/** Both glyphs of a toolbar button: the old one, and the redesign's. */
function ToolbarGlyph({
  old: Old,
  glyph,
  kind = "object",
  className,
}: {
  old: LucideIcon;
  glyph: PhosphorGlyph;
  kind?: "object" | "symbol";
  className?: string;
}) {
  return (
    <>
      <Old className={cn("h-3.5 w-3.5 redesign:hidden", className)} />
      <Glyph icon={glyph} kind={kind} size="sm" className="hidden redesign:block" />
    </>
  );
}

/** A GIF or a pasted picture link: the media radius on the card's edge. */
const MEDIA_REDESIGN = cn(CONTENT_MEDIA_REDESIGN, "redesign:bg-transparent");

/**
 * A continuation row's gutter. A pinned line has no header to carry its pin,
 * so under the redesign the pin sits in the gutter at rest and gives way to
 * the time on hover. Off the redesign the wrapper is `contents` and the pin
 * is not drawn, so the row is what it was.
 */
function ContinuationGutter({
  pinned,
  pinTitle,
  pinLabel,
  children,
}: {
  pinned: boolean;
  pinTitle: string;
  pinLabel: string;
  children: ReactElement<{ title?: string }>;
}) {
  const redesign = useRedesign();
  if (!pinned) return children;
  // The pin hides on hover, so its credit rides on the time's tooltip.
  const time = redesign ? cloneElement(children, { title: `${children.props.title} · ${pinTitle}` }) : children;
  return (
    <span className="contents redesign:relative redesign:flex redesign:w-14 redesign:shrink-0">
      {time}
      <span
        className="hidden redesign:absolute redesign:inset-y-0 redesign:right-2 redesign:flex redesign:items-center redesign:text-text-secondary redesign:transition-opacity redesign:group-hover:pointer-events-none redesign:group-hover:opacity-0"
      >
        <Glyph icon={PushPinFill} size="sm" className="h-3.5 w-3.5" />
        <span className="sr-only">{pinLabel}</span>
      </span>
    </span>
  );
}

/**
 * Wrapped in `memo()` on top of `MessageRow`'s own: without it, ANY render
 * of the parent (`App` — a presence tick, a typing broadcast, an unrelated
 * bit of app state) re-runs this entire function regardless of whether
 * anything it reads actually changed, which rebuilds JSX for every row even
 * when `MessageRow`'s own memo would go on to skip every one of them. Only
 * pays off because the callback props above are now genuinely stable
 * (`chat.method` references and `useCallback`s in `App.tsx`, not fresh
 * arrows per render) — memoizing a component whose props are rebuilt every
 * render buys nothing.
 */
export const MessageList = memo(function MessageList({
  messages,
  participants,
  onCopyOwnerInvite,
  currentUserId,
  currentUsername = null,
  serverId = null,
  channelId = null,
  isLoading = false,
  historyFailed = false,
  onRetryHistory,
  hasMore = false,
  typingInComposer = false,
  introName = null,
  introTopic = null,
  onIntroCopyInvite,
  onIntroEdit,
  hasNewer = false,
  isLoadingOlder = false,
  fromMemory = false,
  isLoadingNewer = false,
  typingUsers = [],
  botNotice = null,
  onDismissBotNotice,
  canModerate = false,
  blockedAuthorIds = EMPTY_BLOCKED,
  highlightMessageId = null,
  onHighlightHandled,
  onToggleReaction,
  onVotePoll,
  onClosePoll,
  onLoadOlder,
  onLoadNewer,
  onJumpToMessage,
  onJumpToPresent,
  onEditMessage,
  onDeleteMessage,
  onActionError,
  onBulkDelete,
  onRetryMessage,
  onDiscardMessage,
  onReplyTo,
  onPinMessage,
  onUnpinMessage,
  onReportMessage,
  moderation = null,
  showLinkEmbeds = true,
  onStartThread,
  onOpenThread,
  unreadThreadIds = EMPTY_BLOCKED,
  activeThreadId = null,
  authors = EMPTY_AUTHORS,
  authorsComplete = false,
  authorGoneCheck,
  roles = EMPTY_ROLES,
  unreadHeld = false,
  onForward,
  onMarkUnread,
  onMarkRead,
  onLiveEndChange,
  away = false,
  unreadSince = null,
  editMessageId = null,
  onEditMessageHandled,
  variant = "default",
  streamBadges = null,
  forumPost = null,
  windowing,
}: MessageListProps) {
  const { t } = useTranslation();
  const windowingFlag = useMessageListWindowing();
  const windowed = windowing ?? windowingFlag;
  const windowedRef = useRef(windowed);
  windowedRef.current = windowed;
  const reportMissingAuthors = authorGoneCheck?.report;
  // Authors the loaded roster does not hold, for a re-read before any of them
  // reads "saiu" (a person who just joined is missing until the roster
  // catches up). Each comes with their newest message here, so one who posts
  // again is read again. Webhooks and AutoMod were never members.
  // TODO(PR 1188): a custom bot author is not a server member either; exclude
  // it here and in the row's `authorGone` when that lands.
  const missingAuthorKey = useMemo(() => {
    if (!authorsComplete || !reportMissingAuthors) {
      return "";
    }
    const newest = new Map<string, string>();
    for (const m of messages) {
      if (!authors.has(m.authorId) && !m.isWebhook && !m.isAutomod) {
        newest.set(m.authorId, m.id);
      }
    }
    if (newest.size === 0) {
      return "";
    }
    const missing: MissingAuthor[] = [...newest]
      .map(([authorId, messageId]) => ({ authorId, messageId }))
      .sort((a, b) => (a.authorId < b.authorId ? -1 : 1));
    return JSON.stringify(missing);
  }, [authorsComplete, reportMissingAuthors, messages, authors]);
  useEffect(() => {
    if (missingAuthorKey && reportMissingAuthors) {
      reportMissingAuthors(JSON.parse(missingAuthorKey) as MissingAuthor[]);
    }
  }, [missingAuthorKey, reportMissingAuthors]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const redesign = useRedesign();
  const channelIntro = useMemo<ChannelIntroInfo | null>(
    () =>
      introName
        ? { name: introName, topic: introTopic, onCopyInvite: onIntroCopyInvite, onEdit: onIntroEdit }
        : null,
    [introName, introTopic, onIntroCopyInvite, onIntroEdit],
  );
  // Under the redesign the jump pill clears the bot's note: it rises over
  // the footer (the note and the typing line) while it is taller than the
  // typing line alone, and follows the note down as it collapses.
  // A callback ref, not `useRef`: the footer only mounts once history has
  // loaded, after this effect's first run, and has to be measured then.
  const [logFooterEl, logFooterRef] = useState<HTMLDivElement | null>(null);
  const [logFooterHeight, setLogFooterHeight] = useState(0);
  useLayoutEffect(() => {
    const el = logFooterEl;
    if (!redesign || !el) {
      setLogFooterHeight(0);
      return;
    }
    const measure = () => setLogFooterHeight(el.offsetHeight > 32 ? el.offsetHeight : 0);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [redesign, logFooterEl]);
  const [pickerMessageId, setPickerMessageId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [isPinned, setIsPinned] = useState(true);
  /**
   * Whether anything is below the fold. A transcript that fits on screen
   * can be unpinned (landing on "Novas" unpins), and "Ir ao presente" over
   * replies that are all already visible offered a jump to nowhere (forum QA
   * P8). Read from the geometry on every scroll and every resize.
   */
  const [canScrollDown, setCanScrollDown] = useState(false);
  const [missedCount, setMissedCount] = useState(0);
  const [flashId, setFlashId] = useState<string | null>(null);
  const [jumpNotice, setJumpNotice] = useState(false);
  /** A jump whose page has been fetched but not yet rendered. */
  const [pendingJumpId, setPendingJumpId] = useState<string | null>(null);
  /**
   * Blocked messages the reader has chosen to look at. Per message and not
   * per author: revealing one is answering "what did they say there", not
   * taking the block off.
   */
  const [revealedIds, setRevealedIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  /**
   * Multi-select for the moderator bulk delete.
   *
   * A mode rather than an always-live checkbox column: a checkbox on every row
   * of an ordinary conversation is clutter for the 99% of the time nobody is
   * clearing a raid, and it competes for the click that opens a profile or
   * reacts. Turned on from the message menu, off by Escape or Cancel.
   */
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [bulkConfirmOpen, setBulkConfirmOpen] = useState(false);
  /** Where a Shift-click range starts: the last row clicked on its own. */
  const selectAnchorRef = useRef<string | null>(null);

  const isPinnedRef = useRef(true);
  isPinnedRef.current = isPinned;
  const hasNewerRef = useRef(hasNewer);
  hasNewerRef.current = hasNewer;
  // At the live end: the newest page, and following it or sitting at its
  // bottom anyway. The geometry half is for a list that cannot scroll: landing
  // on the NEW rule unpins it and no scroll event ever pins it again, while
  // everything in it is on screen. Measured again as rows arrive, so a list
  // that grows past the reader who stopped following reads as not at the end.
  // Never while the history is loading or failed to load: the rows on screen
  // are then not the channel's newest page, whatever the scroll says.
  useEffect(() => {
    const container = scrollRef.current;
    const atBottom = container
      ? distanceFromBottom(container) <= STICKY_THRESHOLD_PX
      : false;
    onLiveEndChange?.(
      !isLoading && !historyFailed && !hasNewer && (isPinned || atBottom),
      channelId,
    );
  }, [
    isPinned,
    hasNewer,
    messages.length,
    isLoading,
    historyFailed,
    channelId,
    onLiveEndChange,
  ]);
  useEffect(
    () => () => onLiveEndChange?.(false, channelId),
    [onLiveEndChange, channelId],
  );
  /** For the arrival announcement below — read without adding `messages`
   * itself to that effect's deps, which would rerun it on every in-place
   * edit/reaction update and not just on an actual new arrival. */
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const currentUserIdRef = useRef(currentUserId);
  currentUserIdRef.current = currentUserId;
  /** Set below, once `jumpToPresent` exists; read by the arrival effect. */
  const followOwnSendRef = useRef<() => void>(() => {});
  /** Row elements by message id, so a jump can find its target. */
  const rowNodes = useRef(new Map<string, HTMLElement>());
  /**
   * Per-row event handler cache, keyed by message id and then by handler
   * name. `MessageRow` is wrapped in `memo()`, but every one of these
   * handlers used to be built fresh inside the `rows.map()` below — a new
   * closure for all ~N rows on every render of this component, which is
   * exactly what a busy channel does on every incoming message, reaction,
   * typing tick or roster change. A fresh closure is a new prop value, so
   * the memo comparison failed for every row every time, and the "only the
   * new message's row should re-render" guarantee `memo()` exists to give
   * never actually held. `stableRowCallback` below hands back the SAME
   * function for the same row and the same dependencies, so an unrelated
   * re-render of this component leaves untouched rows' props
   * reference-equal and `memo()` skips them. See the busy watch-party
   * profiling in PR #… (message-list.tsx main-thread cost).
   */
  const rowCallbackCache = useRef(
    new Map<string, Map<string, { deps: readonly unknown[]; fn: unknown }>>(),
  );
  const flashTimer = useRef<number | null>(null);
  const noticeTimer = useRef<number | null>(null);
  const highlightRef = useRef<string | null>(highlightMessageId);
  highlightRef.current = highlightMessageId;
  const lastCountRef = useRef(messages.length);
  /**
   * A forum post's first visit landed on the question and the reader has not
   * moved yet: content that sizes late (an image, an embed) must not pull the
   * view to the bottom, and a reply arriving is counted, not followed. Ends
   * at the reader's first wheel, touch or key in the transcript.
   */
  const forumHoldTopRef = useRef(false);
  /** The newest row last time: unchanged means only history above moved. */
  const lastTailIdRef = useRef<string | null>(messages[messages.length - 1]?.id ?? null);
  /**
   * Captured before prepending history, to keep the view still: the row on
   * screen and its offset, with the scroll height as the fallback when that
   * row is gone by the time the page lands.
   */
  const restoreRef = useRef<{
    height: number;
    top: number;
    anchor: { id: string; offset: number } | null;
  } | null>(null);
  /**
   * The row held in place for `ANCHOR_HOLD_MS` after a prepend. A restore from
   * the change in scroll height alone used to land the reader on the newest
   * rows: the height it measured was mostly 64px placeholders that then
   * shrank. The ResizeObserver puts this row back where it was every time the
   * content resizes; the reader's own scrolling moves the offset with them.
   */
  const scrollAnchorRef = useRef<{ id: string; offset: number; until: number } | null>(null);
  /**
   * How many of the newly added messages came from loading history rather than
   * arriving live. React flushes layout effects before passive ones, so the
   * "new messages" effect cannot infer this from restoreRef — it has already
   * been cleared by then.
   */
  const prependedRef = useRef(0);
  /** The same, for a page appended below the viewport. */
  const appendedRef = useRef(0);
  /** Set while a jump back to the live end is in flight. */
  const pendingTailRef = useRef(false);
  /**
   * Set while a jump to a message is still travelling there.
   *
   * `focusRow` starts a smooth scroll away from the tail, and the first scroll
   * events of that animation are still within `STICKY_THRESHOLD_PX` of the
   * bottom, so `handleScroll` used to re-pin the list on its way out. Rows off
   * screen are `content-visibility: auto` and get laid out as the animation
   * passes them, the ResizeObserver saw a pinned list growing, and snapped it
   * back to the bottom: a permalink or a search result to anything already in
   * the loaded page flashed a row nobody could see. While this is set the
   * scroll handler neither pins nor pages; it reads the geometry once when
   * the jump lands.
   */
  const jumpingRef = useRef(false);
  /**
   * Bumped whenever a jump that is still fetching should be abandoned: a send,
   * a channel switch, another jump. The late `.then` compares it.
   */
  const jumpRequestRef = useRef(0);
  /** A send happened while a jump's page was still out. */
  const sentWhileJumpingRef = useRef(false);
  const returnToPresentRef = useRef<() => void>(() => {});
  const handleScrollRef = useRef<() => void>(() => {});
  /** The message the jump in flight is going to. */
  const jumpTargetRef = useRef<string | null>(null);
  /** Cancels what the jump in flight waits on: `scrollend`, a timer, a frame. */
  const jumpSettleCleanupRef = useRef<(() => void) | null>(null);
  const prefersReducedMotion = usePrefersReducedMotion();

  /**
   * The one row in the roving-tabindex group that is actually reachable by
   * Tab. Everything else on the row (reaction pills, the reply-jump button,
   * retry/discard) drops out of tab order the same way, so tabbing past a
   * long history costs one stop instead of one per message — the same reason
   * a toolbar or a listbox gets exactly one tab stop.
   *
   * Null means "no explicit choice yet"; the render below falls back to the
   * newest message so Tab has somewhere to land on first entry.
   */
  const [activeMessageId, setActiveMessageId] = useState<string | null>(null);
  /**
   * The row whose context menu is currently open via keyboard, so Escape can
   * put focus back on it. `ContextMenu`'s own `onCloseAutoFocus` is
   * suppressed (see context-menu.tsx) to fix its positioning, which also
   * disabled its default "return focus to the trigger" behaviour — this
   * ref plus the two effects below rebuild just that part from outside the
   * file this component does not own.
   */
  const openMenuRowIdRef = useRef<string | null>(null);
  /** A short, one-line heads-up for new arrivals — never the message itself. */
  const [liveAnnouncement, setLiveAnnouncement] = useState("");

  const rowCache = useRef(new Map<string, RowCacheEntry>());
  const rows = useMemo(
    () => buildRows(messages, rowCache.current),
    [messages],
  );
  const mentionMask = useMemo(
    () =>
      rows.map((row) =>
        messageMentionsYou(row.message, currentUsername, currentUserId),
      ),
    [rows, currentUsername, currentUserId],
  );
  const rowIds = useMemo(() => rows.map((row) => row.message.id), [rows]);
  // Under the redesign, back-to-back curtained messages are one line: the
  // first carries the count and reveals the whole run, the rest stay
  // registered (a permalink still lands) and draw nothing. A day line ends a
  // run, and so does the first unread message, so its "Novas" line still
  // draws. With the toggle off every curtained message keeps its own line.
  const firstUnreadId = useMemo(
    () => findFirstUnreadMessageId(messages, unreadSince, currentUserId),
    [messages, unreadSince, currentUserId],
  );
  const blockedRuns = useMemo(() => {
    // Nobody blocked is the common case: no pass and no new map per arrival.
    if (!redesign || blockedAuthorIds.size === 0) {
      return NO_BLOCKED_RUNS;
    }
    const runs = new Map<string, BlockedRun>();
    let lead: BlockedRun | null = null;
    for (const row of rows) {
      const id = row.message.id;
      const curtained =
        !row.message.systemKind &&
        row.message.authorId !== currentUserId &&
        blockedAuthorIds.has(row.message.authorId) &&
        !revealedIds.has(id);
      if (!curtained) {
        lead = null;
      } else if (lead && !row.dayLabel && id !== firstUnreadId) {
        lead.ids.push(id);
        runs.set(id, { lead: false, ids: lead.ids });
      } else {
        lead = { lead: true, ids: [id] };
        runs.set(id, lead);
      }
    }
    return runs;
  }, [redesign, rows, currentUserId, blockedAuthorIds, revealedIds, firstUnreadId]);
  // The message menu's staff rungs and Bloquear (redesign only) open these.
  const [pendingModeration, setPendingModeration] = useState<{
    action: Exclude<ProfileModerationAction, "endTimeout">;
    subject: ModerationSubject;
    /** Apagar e banir: the message the ban came from, deleted once it lands. */
    deleteMessageId?: string;
  } | null>(null);
  const handleModerate = useCallback(
    (action: ProfileModerationAction, subject: ModerationSubject, deleteMessageId?: string) => {
      if (!moderation) {
        return;
      }
      if (action === "endTimeout") {
        // Lifting a sentence takes nothing away: no dialog, as on the card.
        void applyMemberModeration({
          action,
          serverId: moderation.serverId,
          userId: subject.id,
        }).then(
          () => moderation.onModerated(),
          (error: unknown) =>
            onActionError?.(error instanceof Error ? error.message : t("member.moderationFailed")),
        );
        return;
      }
      setPendingModeration({ action, subject, deleteMessageId });
    },
    [moderation, onActionError, t],
  );
  // `rows` (the array, not its contents) gets a new reference on every
  // message arrival even when almost every `Row` inside it is the cached,
  // reused one, so `rowIds` does too. `handleRowNavigate` below only reads
  // this to answer "where is this row / what's next", never during render,
  // so it takes it from a ref instead of closing over it directly — keeping
  // the callback's own identity stable is what lets `MessageRow`'s memo()
  // actually skip re-rendering the ~250 other rows a single new message
  // does not touch.
  const rowIdsRef = useRef(rowIds);
  // Same reasoning as `useStableCallback` (see that hook's own comment): a
  // ref written straight in the render body can end up holding a value from
  // a render that never committed, and `handleRowNavigate` below is exactly
  // the kind of callback — a permanently stable identity, invoked later from
  // a real keyboard event — that bug would hit. A layout effect only runs
  // once React has actually committed this render.
  useLayoutEffect(() => {
    rowIdsRef.current = rowIds;
  });

  // A message scrolled out of history (bulk delete, forget-on-report, a page
  // that fell off the loaded window) should not keep its handler entry
  // forever — the cache would otherwise grow for as long as the channel
  // stays open, the same unbounded-growth shape as the transcript itself.
  useEffect(() => {
    const live = new Set(rowIds);
    for (const id of rowCallbackCache.current.keys()) {
      if (!live.has(id)) {
        rowCallbackCache.current.delete(id);
      }
    }
  }, [rowIds]);

  /**
   * Returns a function for this row that is reference-stable across
   * `MessageList` renders as long as `deps` compares equal (shallow,
   * `Object.is` per entry) to the last call for this row + `key`. Building
   * the function is the caller's job (`factory`), same as `useMemo` — this
   * just skips calling it again when nothing it closed over changed.
   *
   * Not a hook: it is called from inside `rows.map()` below, a variable
   * number of times per render, which a real hook may never do. The state
   * it reads and writes lives in one `useRef` created unconditionally above,
   * so this is a plain function riding on that ref, the same shape as
   * `registerRow` or `markMenuRow` a little further down.
   */
  function stableRowCallback<F>(
    rowId: string,
    key: string,
    deps: readonly unknown[],
    factory: () => F,
  ): F {
    let forRow = rowCallbackCache.current.get(rowId);
    if (!forRow) {
      forRow = new Map();
      rowCallbackCache.current.set(rowId, forRow);
    }
    const cached = forRow.get(key);
    if (
      cached &&
      cached.deps.length === deps.length &&
      cached.deps.every((value, index) => Object.is(value, deps[index]))
    ) {
      return cached.fn as F;
    }
    const fn = factory();
    forRow.set(key, { deps, fn });
    return fn;
  }

  // Under the redesign, the strip at the top of the log (`unread-strip.tsx`):
  // the count and mentions from the first new message down, others' only.
  const unreadKey = `${channelId ?? ""}::${unreadSince ?? "none"}`;
  const [unreadDismissedKey, setUnreadDismissedKey] = useState<string | null>(null);
  const unreadDismissed = unreadDismissedKey === unreadKey;
  const unreadTallyRef = useRef<UnreadTally | null>(null);
  const unreadStrip = useMemo(() => {
    if (!redesign || !firstUnreadId || unreadDismissed) {
      unreadTallyRef.current = null;
      return null;
    }
    // Extended on an append, recounted otherwise (`unread-tally.ts`).
    const tally = extendUnreadTally(unreadTallyRef.current, {
      rows,
      mentionMask,
      firstId: firstUnreadId,
      selfId: currentUserId,
      changedFrom: firstRebuiltRow.get(rows) ?? 0,
      maskKey: `${currentUsername ?? ""}\u0000${currentUserId ?? ""}`,
    });
    unreadTallyRef.current = tally;
    return tally && tally.count > 0
      ? {
          count: tally.count,
          mentions: tally.mentions,
          since: formatTime(rows[tally.start].message.createdAt),
        }
      : null;
  }, [redesign, firstUnreadId, unreadDismissed, rows, mentionMask, currentUserId, currentUsername]);
  // A forum post's opening message is its first: known only once nothing
  // older is left to page in.
  const forumOpeningId =
    forumPost && !hasMore && messages.length > 0 ? messages[0].id : null;
  const forumLandAtTop = forumPost?.landAtTop === true;
  /**
   * The ids a selection may contain, in the order they are on screen.
   *
   * Optimistic and failed sends are excluded: they have no server id yet, so
   * there is nothing for a bulk delete to name. That also makes this the array
   * a Shift-click range walks, so a range never silently swallows a bubble that
   * cannot go.
   */
  const selectableIds = useMemo(
    () =>
      messages
        .filter((message) => !message.pending && !message.failed)
        .map((message) => message.id),
    [messages],
  );
  const bulkDeleteEnabled = Boolean(onBulkDelete) && canModerate;
  const unreadDividerRef = useRef<HTMLDivElement>(null);
  /** `${channelId}::${unreadSince}` once this visit has been scrolled into place. */
  const unreadLandedRef = useRef<string | null>(null);
  /** The visit whose landing happened while the list was `away`. */
  const awayLandedRef = useRef<string | null>(null);
  const activeIndex = activeMessageId ? rowIds.indexOf(activeMessageId) : -1;
  const effectiveActiveId =
    activeIndex >= 0 ? activeMessageId : (rowIds[rowIds.length - 1] ?? null);

  // ---------------------------------------------------------------- windowing
  // Only the rows near the viewport are mounted, and one spacer stands for each
  // run of rows that are not (`lib/message-window.ts`, and
  // `docs/MESSAGE_LIST_WINDOWING.md` for why it is built this way). Everything
  // below is inert when `windowed` is false: the list renders every row exactly
  // as it always did.
  const rowsAreaRef = useRef<HTMLDivElement>(null);
  /** Each mounted row's measured height (its day line and divider included). */
  const heightsRef = useRef(new Map<string, number>());
  /** Bumped when a measured height changes, so the next render re-sums. */
  const heightsEpochRef = useRef(0);
  const viewportHeightRef = useRef(0);
  /**
   * The scroll position, inside the rows area, that the window was last planned
   * around. Null before the first scroll: the window then follows the tail.
   * Held against the first row of the list as it was then, so older history
   * prepended above it moves the window with the rows instead of leaving it on
   * the same pixels, which would now be rows nobody is looking at.
   */
  const [viewTop, setViewTop] = useState<ViewTop | null>(null);
  /**
   * Bumped when the pane's height changes while the list follows the tail: the
   * window then comes from the end of the list and nothing else would render
   * it again, so a pane made much taller would show blank above the mounted
   * rows until the next scroll.
   */
  const [, setViewportTick] = useState(0);
  const [, setKeepEpoch] = useState(0);
  /** The rows holding the two ends of a text selection, kept mounted. */
  const selectionKeepRef = useRef<{ a: string; f: string } | null>(null);
  /**
   * The row at the top of the viewport and where it sat, so that rows above it
   * changing height (a guess corrected when a row is first measured, an image
   * loading) does not move what the reader is looking at.
   */
  const viewAnchorRef = useRef<{
    id: string;
    offset: number;
    scrollTop: number;
  } | null>(null);
  /** A row to focus once it is mounted (arrow keys from a far-away row). */
  const pendingFocusRef = useRef<string | null>(null);
  const rowObserverRef = useRef<ResizeObserver | null>(null);
  const measuredNodesRef = useRef(new Map<string, Element>());
  const offsetsRef = useRef<Float64Array>(NO_OFFSETS);
  const offsetsEpochRef = useRef(-1);
  const renderedRangeRef = useRef<RowRange>({ start: 0, end: 0 });
  const renderedIdsRef = useRef<string[]>([]);
  const indexByIdRef = useRef<ReadonlyMap<string, number>>(new Map());

  const indexById = useMemo(() => {
    const map = new Map<string, number>();
    rowIds.forEach((id, index) => map.set(id, index));
    return map;
  }, [rowIds]);
  const heightsEpoch = heightsEpochRef.current;
  const offsets = useMemo(
    () => (windowed ? computeOffsets(rowIds, heightsRef.current) : NO_OFFSETS),
    // `heightsEpoch` is the dependency that makes a re-sum happen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [windowed, rowIds, heightsEpoch],
  );
  const viewportHeight = viewportHeightRef.current || FALLBACK_VIEWPORT_PX;
  const followingTail = isPinned && !hasNewer;
  const totalHeight = totalHeightOf(offsets);
  const planTop = followingTail
    ? Math.max(0, totalHeight - viewportHeight)
    : viewTop
      ? resolveViewTop(viewTop, indexById, offsets)
      : forumLandAtTop
        ? 0
        : Math.max(0, totalHeight - viewportHeight);
  const windowRows: RowRange = windowed
    ? windowRange(offsets, planTop, viewportHeight)
    : { start: 0, end: rows.length };
  let segments: ReturnType<typeof planSegments> | null = null;
  if (windowed) {
    const keep: number[] = [];
    for (const id of [
      effectiveActiveId,
      editingId,
      pickerMessageId,
      pendingFocusRef.current,
    ]) {
      const index = id ? indexById.get(id) : undefined;
      if (index !== undefined) {
        keep.push(index);
      }
    }
    const selection = selectionKeepRef.current;
    if (selection) {
      const span = selectionKeepRange(
        indexById.get(selection.a) ?? -1,
        indexById.get(selection.f) ?? -1,
        SELECTION_KEEP_MAX_ROWS,
      );
      for (let index = span?.start ?? 0; index < (span?.end ?? 0); index += 1) {
        keep.push(index);
      }
    }
    segments = planSegments(offsets, windowRows, keep);
  }
  // What the scroll handlers read between renders. After the commit, so it is
  // never a render React threw away.
  useLayoutEffect(() => {
    indexByIdRef.current = indexById;
    offsetsRef.current = offsets;
    offsetsEpochRef.current = heightsEpoch;
    renderedRangeRef.current = windowRows;
    renderedIdsRef.current = segments
      ? segments.flatMap((segment) =>
          segment.kind === "row" ? [rowIds[segment.index]!] : [],
        )
      : [];
  });

  const markMenuRow = useCallback((id: string | null) => {
    openMenuRowIdRef.current = id;
  }, []);

  const leaveSelectMode = useCallback(() => {
    setSelecting(false);
    setSelectedIds(new Set());
    selectAnchorRef.current = null;
  }, []);

  // Changing channel drops the selection. Carrying it across would leave a
  // moderator one confirm away from deleting a set they chose in another room.
  useEffect(() => {
    leaveSelectMode();
    setBulkConfirmOpen(false);
  }, [channelId, leaveSelectMode]);

  // Escape is the way out, the same as it is out of the menu and the picker.
  // Not while the confirm is open: there Escape means "not that", and throwing
  // the selection away as well would make backing out of the dialog cost the
  // work of picking a hundred rows again.
  useEffect(() => {
    if (!selecting || bulkConfirmOpen) {
      return;
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        // Taken: the unread strip must not read the same Escape as "mark read".
        // The strip is the redesign's; the old look's layers still hear it.
        if (isRedesignOn()) {
          event.preventDefault();
        }
        leaveSelectMode();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selecting, bulkConfirmOpen, leaveSelectMode]);

  const toggleSelected = useCallback(
    (messageId: string, extend: boolean) => {
      // Read the anchor here, not inside the updater. A functional `setState`
      // runs during the next render, by which point the line below has already
      // moved the anchor to this very row, so the range branch would see
      // `anchor === messageId`, skip itself, and quietly degrade every
      // Shift-click into a plain toggle. That is invisible for two adjacent
      // rows and wrong for every other pair.
      const anchorId = selectAnchorRef.current;
      selectAnchorRef.current = messageId;
      setSelectedIds((current) =>
        toggleMessageSelection(current, selectableIds, messageId, {
          anchorId,
          extend,
          max: MESSAGE_BULK_DELETE_MAX,
        }),
      );
    },
    [selectableIds],
  );

  const startSelecting = useCallback((messageId: string) => {
    setSelecting(true);
    setSelectedIds(new Set([messageId]));
    selectAnchorRef.current = messageId;
  }, []);

  async function runBulkDelete() {
    const ids = [...selectedIds];
    leaveSelectMode();
    if (ids.length > 0) {
      await onBulkDelete?.(ids);
    }
  }

  // Escape closes the menu (Radix handles that already); this only decides
  // where focus goes next. Capture phase on `window` runs before Radix's own
  // document-level dismiss handling, so it always gets the last word over the
  // `onCloseAutoFocus` that was intentionally disabled.
  useEffect(() => {
    function handleEscapeCapture(event: KeyboardEvent) {
      if (event.key !== "Escape") {
        return;
      }
      const rowId = openMenuRowIdRef.current;
      if (!rowId) {
        return;
      }
      openMenuRowIdRef.current = null;
      requestAnimationFrame(() => {
        rowNodes.current.get(rowId)?.focus();
      });
    }
    window.addEventListener("keydown", handleEscapeCapture, true);
    return () =>
      window.removeEventListener("keydown", handleEscapeCapture, true);
  }, []);

  // If a keyboard-opened menu is dismissed some other way — clicking outside
  // it, clicking a different row — focus moves on its own and the tracked row
  // above goes stale. Left alone, a later, unrelated Escape (cancelling a
  // reply in the composer, say) would yank focus back to a menu that is long
  // closed. Clearing on any focus that lands outside both the row and the
  // menu keeps that Escape-refocus scoped to "the menu really is still open".
  useEffect(() => {
    function handleFocusIn(event: FocusEvent) {
      const rowId = openMenuRowIdRef.current;
      if (!rowId) {
        return;
      }
      const target = event.target;
      if (!(target instanceof Node)) {
        return;
      }
      const rowNode = rowNodes.current.get(rowId);
      if (rowNode?.contains(target)) {
        return;
      }
      if (target instanceof Element && target.closest('[role="menu"]')) {
        return;
      }
      openMenuRowIdRef.current = null;
    }
    window.addEventListener("focusin", handleFocusIn, true);
    return () => window.removeEventListener("focusin", handleFocusIn, true);
  }, []);

  /** Arrow/Home/End move the roving tab stop; every other key passes through. */
  const handleRowNavigate = useCallback(
    (event: React.KeyboardEvent<HTMLElement>, messageId: string) => {
      // Only when the row itself is focused — a nested control (the edit
      // textarea, a reaction pill) owns its own arrow-key behaviour.
      if (event.target !== event.currentTarget) {
        return;
      }
      const rowIds = rowIdsRef.current;
      const index = rowIds.indexOf(messageId);
      if (index === -1) {
        return;
      }
      const nextIndex = nextRowIndex(
        event.key,
        index,
        rowIds.length,
        (at) => rowNodes.current.get(rowIds[at]!)?.getAttribute("aria-hidden") === "true",
      );
      if (nextIndex === null) {
        return;
      }
      event.preventDefault();
      const nextId = rowIds[nextIndex];
      if (nextId === messageId) {
        return;
      }
      setActiveMessageId(nextId);
      const node = rowNodes.current.get(nextId);
      if (!node && windowedRef.current) {
        // Outside the window (Home and End from the other end of a long
        // transcript): the render this state change causes keeps it mounted,
        // and the layout effect on `pendingFocusRef` focuses it then.
        pendingFocusRef.current = nextId;
        return;
      }
      node?.focus({ preventScroll: true });
      if (node && scrollRef.current) {
        scrollWithin(scrollRef.current, node, {
          behavior: prefersReducedMotion ? "auto" : "smooth",
          block: "nearest",
        });
      }
    },
    [prefersReducedMotion],
  );

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "smooth") => {
    const container = scrollRef.current;
    if (!container) {
      return;
    }
    // The scrollport, not a sentinel. `scrollIntoView({ block: "end" })` on a
    // bottom marker lined that marker up with the padding edge and left the
    // container's `py-4` still below it, so a send sat almost-at-bottom and a
    // refresh sometimes landed a row short. `scrollHeight` is the real end.
    const top = container.scrollHeight;
    // Going to the end is not layout shift to undo: the next scroll event takes
    // the anchor again from wherever this lands.
    viewAnchorRef.current = null;
    if (behavior === "smooth" && !prefersReducedMotion) {
      container.scrollTo({ top, behavior: "smooth" });
    } else {
      container.scrollTop = top;
    }
    setMissedCount(0);
  }, [prefersReducedMotion]);

  const registerRow = useCallback((messageId: string, node: HTMLElement | null) => {
    if (node) {
      rowNodes.current.set(messageId, node);
    } else {
      rowNodes.current.delete(messageId);
    }
  }, []);

  /** Remember the row at the top of the viewport and where it is. */
  const captureViewAnchor = useCallback(() => {
    const container = scrollRef.current;
    if (!container || !windowedRef.current) {
      return;
    }
    const top = container.getBoundingClientRect().top;
    for (const id of renderedIdsRef.current) {
      const rect = rowNodes.current.get(id)?.getBoundingClientRect();
      if (rect && rect.bottom > top) {
        viewAnchorRef.current = {
          id,
          offset: rect.top - top,
          scrollTop: container.scrollTop,
        };
        return;
      }
    }
    viewAnchorRef.current = null;
  }, []);

  /**
   * Undo layout shift above the reader: if the row they were looking at is not
   * where their own scrolling left it, put it back. This is what keeps a wrong
   * height guess, an image that has just loaded, or a prepended page above the
   * viewport from moving the text under their eyes.
   *
   * Never while following the tail (the list follows the bottom there), while a
   * jump is travelling (it re-centres its own target), or in a forum post's
   * hold at the top.
   */
  const applyViewAnchor = useCallback(() => {
    const container = scrollRef.current;
    const anchor = viewAnchorRef.current;
    if (!container || !anchor || !windowedRef.current) {
      return;
    }
    if (
      jumpingRef.current ||
      forumHoldTopRef.current ||
      (isPinnedRef.current && !hasNewerRef.current)
    ) {
      return;
    }
    const node = rowNodes.current.get(anchor.id);
    if (!node) {
      return;
    }
    const shift = anchorShift({
      offsetNow: offsetInViewport(container, node),
      offsetThen: anchor.offset,
      scrollTopNow: container.scrollTop,
      scrollTopThen: anchor.scrollTop,
    });
    if (Math.abs(shift) >= 1) {
      container.scrollTop += shift;
    }
  }, []);
  const applyViewAnchorRef = useRef(applyViewAnchor);
  applyViewAnchorRef.current = applyViewAnchor;

  /**
   * Row heights come from one observer over the rows' wrappers, created the
   * first time a wrapper mounts (a ref callback runs before this component's
   * effects). A changed height is recorded for the next render's sums and the
   * view anchor is re-applied now, in the same frame, so a row growing above
   * the viewport never shows as a jump.
   */
  const rowObserver = useCallback((): ResizeObserver | null => {
    if (rowObserverRef.current) {
      return rowObserverRef.current;
    }
    if (typeof ResizeObserver === "undefined") {
      return null;
    }
    rowObserverRef.current = new ResizeObserver((entries) => {
      let changed = false;
      for (const entry of entries) {
        const target = entry.target as HTMLElement;
        const id = target.dataset.rowId;
        if (!id) {
          continue;
        }
        const height =
          entry.borderBoxSize?.[0]?.blockSize ??
          target.getBoundingClientRect().height;
        if (
          height > 0 &&
          Math.abs((heightsRef.current.get(id) ?? -1) - height) > 0.5
        ) {
          heightsRef.current.set(id, height);
          changed = true;
        }
      }
      if (changed) {
        heightsEpochRef.current += 1;
        applyViewAnchorRef.current();
      }
    });
    return rowObserverRef.current;
  }, []);
  const attachRowMeasure = useCallback(
    (messageId: string, node: HTMLElement | null) => {
      const nodes = measuredNodesRef.current;
      const previous = nodes.get(messageId);
      if (previous && previous !== node) {
        rowObserverRef.current?.unobserve(previous);
        nodes.delete(messageId);
      }
      if (node) {
        nodes.set(messageId, node);
        rowObserver()?.observe(node);
      }
    },
    [rowObserver],
  );
  useEffect(
    () => () => {
      rowObserverRef.current?.disconnect();
      rowObserverRef.current = null;
      measuredNodesRef.current.clear();
    },
    [],
  );

  /**
   * Plan the window around where the viewport is now, and render it if it has
   * to move: at once when part of the viewport is past the mounted rows (that
   * would be blank space on this frame), lazily when the overscan is merely
   * running low. `following` is whether the list is, or is about to be, on the
   * tail: the window then comes from the end of the list instead.
   */
  const planWindow = useCallback((following: boolean, pinnedNext?: boolean) => {
    const container = scrollRef.current;
    const rowsArea = rowsAreaRef.current;
    if (!windowedRef.current || !container || !rowsArea) {
      return;
    }
    const viewport = container.clientHeight || FALLBACK_VIEWPORT_PX;
    const viewportChanged = viewportHeightRef.current !== viewport;
    viewportHeightRef.current = viewport;
    if (offsetsEpochRef.current !== heightsEpochRef.current) {
      offsetsRef.current = computeOffsets(rowIdsRef.current, heightsRef.current);
      offsetsEpochRef.current = heightsEpochRef.current;
    }
    const y = container.scrollTop - rowsAreaTop(container, rowsArea);
    const pressure = windowPressure(
      offsetsRef.current,
      renderedRangeRef.current,
      y,
      viewport,
      WINDOW_CONFIG.overscanPx * WINDOW_RECENTER_SLACK,
    );
    if (following) {
      if (viewportChanged) {
        // Rendered at once, before paint: the rows the taller pane now shows
        // must be mounted, not a spacer, in the frame it is drawn.
        flushSync(() => setViewportTick((tick) => tick + 1));
      }
      return;
    }
    const wasFollowing = isPinnedRef.current && !hasNewerRef.current;
    if (pressure === "none" && !wasFollowing) {
      return;
    }
    const commit = () => {
      setViewTop({ anchorId: rowIdsRef.current[0] ?? null, top: y });
      if (pinnedNext !== undefined) {
        setIsPinned(pinnedNext);
      }
    };
    if (pressure === "now") {
      flushSync(commit);
    } else {
      commit();
    }
  }, []);

  /**
   * Mount a row that is not in the window and put the viewport on it, for a
   * jump (permalink, search result, reply quote) to a message that is loaded
   * but far from the viewport. The window is re-rendered around it at once, so
   * the row exists when this returns; the caller then runs its usual scroll to
   * the row, which only has the estimate's error left to correct.
   */
  const revealRow = useCallback((messageId: string): HTMLElement | undefined => {
    const container = scrollRef.current;
    const rowsArea = rowsAreaRef.current;
    const index = indexByIdRef.current.get(messageId);
    if (!windowedRef.current || !container || !rowsArea || index === undefined) {
      return undefined;
    }
    if (offsetsEpochRef.current !== heightsEpochRef.current) {
      offsetsRef.current = computeOffsets(rowIdsRef.current, heightsRef.current);
      offsetsEpochRef.current = heightsEpochRef.current;
    }
    const viewport = container.clientHeight || FALLBACK_VIEWPORT_PX;
    const top = topToCenterRow(offsetsRef.current, index, viewport);
    isPinnedRef.current = false;
    viewAnchorRef.current = null;
    flushSync(() => {
      setIsPinned(false);
      setViewTop({ anchorId: rowIdsRef.current[0] ?? null, top });
    });
    container.scrollTop = rowsAreaTop(container, rowsArea) + top;
    return rowNodes.current.get(messageId);
  }, []);

  const showJumpNotice = useCallback(() => {
    setJumpNotice(true);
    if (noticeTimer.current) {
      window.clearTimeout(noticeTimer.current);
    }
    noticeTimer.current = window.setTimeout(
      () => setJumpNotice(false),
      JUMP_NOTICE_MS,
    );
  }, []);

  /**
   * The jump's smooth scroll has stopped: put the row where it was meant to
   * be, then hand the scroll back to `handleScroll`.
   *
   * The smooth scroll aimed at a place measured before the rows between here
   * and there had ever been laid out, and a `content-visibility` row that has
   * never rendered is its 64px guess until it does. Those rows take their
   * real height as the animation passes them, so the target drifts, by
   * several rows on a long jump, sometimes off screen. Each pass re-centres
   * the row instantly and waits a frame for whatever that brought on screen
   * to lay out, until a pass has nothing left to move.
   */
  const settleJump = useCallback(() => {
    jumpSettleCleanupRef.current?.();
    jumpSettleCleanupRef.current = null;
    if (!jumpingRef.current) {
      return;
    }
    let passes = 0;
    const pass = () => {
      const container = scrollRef.current;
      const node = jumpTargetRef.current
        ? rowNodes.current.get(jumpTargetRef.current)
        : undefined;
      if (container && node && passes < JUMP_SETTLE_PASSES) {
        passes += 1;
        const from = container.scrollTop;
        scrollWithin(container, node, { block: "center" });
        if (container.scrollTop !== from) {
          const frame = requestAnimationFrame(pass);
          jumpSettleCleanupRef.current = () => cancelAnimationFrame(frame);
          return;
        }
      }
      jumpSettleCleanupRef.current = null;
      jumpingRef.current = false;
      jumpTargetRef.current = null;
      // Once, from where the jump stopped, so a target near the tail follows
      // it again. Pinning only: paging waits for the reader's own scroll,
      // because prepending a page right under the message they were sent to
      // would move it.
      if (container) {
        const pinned = distanceFromBottom(container) <= STICKY_THRESHOLD_PX;
        // The ref too, not only the state, for the same reason `focusRow`
        // clears both: the ResizeObserver reads the ref and can fire before
        // React re-renders, and a live message landing in that gap would
        // otherwise grow a list the observer still thinks is unpinned.
        isPinnedRef.current = pinned;
        setIsPinned(pinned);
        if (pinned) {
          setMissedCount(0);
        }
        // Where the reader is now, for the next layout shift above them.
        captureViewAnchor();
      }
    };
    pass();
  }, [captureViewAnchor]);

  /**
   * Scroll a rendered message into view and light it up. False when the message
   * is not in the loaded window.
   */
  const focusRow = useCallback((messageId: string): boolean => {
    // A loaded row that is outside the window is mounted first, with the
    // viewport already on it: smooth-scrolling across thousands of pixels of
    // spacer to reach it would mount and measure every row on the way.
    const node =
      rowNodes.current.get(messageId) ??
      (windowedRef.current ? revealRow(messageId) : undefined);
    const container = scrollRef.current;
    if (!node || !container) {
      return false;
    }
    viewAnchorRef.current = null;
    // A jump parks the reader in history, so the list stops following the
    // tail now, in the ref as well as the state: the ResizeObserver reads the
    // ref and can fire before React has re-rendered. See `jumpingRef`.
    jumpSettleCleanupRef.current?.();
    jumpingRef.current = true;
    jumpTargetRef.current = messageId;
    isPinnedRef.current = false;
    setIsPinned(false);
    scrollWithin(container, node, { behavior: "smooth", block: "center" });
    // `scrollend` says the animation has stopped, wherever it stopped: a
    // scroll it cut short ends too, and `settleJump` corrects the position
    // either way.
    const timer = window.setTimeout(settleJump, JUMP_SETTLE_MS);
    container.addEventListener("scrollend", settleJump);
    // The reader taking over ends the jump: settling would snap them back to
    // the old target when their own scroll stops. Only real input counts, a
    // scroll event alone cannot tell the animation from the reader.
    const yieldToReader = (event: Event) => {
      if (event.type === "keydown" && !JUMP_YIELD_KEYS.has((event as KeyboardEvent).key)) {
        return;
      }
      jumpSettleCleanupRef.current?.();
      jumpSettleCleanupRef.current = null;
      jumpingRef.current = false;
      jumpTargetRef.current = null;
      handleScrollRef.current();
    };
    container.addEventListener("wheel", yieldToReader, { passive: true });
    container.addEventListener("touchstart", yieldToReader, { passive: true });
    container.addEventListener("keydown", yieldToReader);
    jumpSettleCleanupRef.current = () => {
      window.clearTimeout(timer);
      container.removeEventListener("scrollend", settleJump);
      container.removeEventListener("wheel", yieldToReader);
      container.removeEventListener("touchstart", yieldToReader);
      container.removeEventListener("keydown", yieldToReader);
    };
    setFlashId(messageId);
    if (flashTimer.current) {
      window.clearTimeout(flashTimer.current);
    }
    flashTimer.current = window.setTimeout(() => setFlashId(null), HIGHLIGHT_MS);
    return true;
  }, [revealRow, settleJump]);

  /**
   * Go to a message wherever it lives: a rendered row is scrolled to directly,
   * anything older than the window is fetched around first.
   */
  const jumpToMessage = useCallback(
    (messageId: string) => {
      // A jump is the reader moving: a forum post's first-visit hold ends,
      // and so does a prepend's held row.
      forumHoldTopRef.current = false;
      scrollAnchorRef.current = null;
      // Every jump supersedes the one before it, a loaded one included: a page
      // still being fetched for an earlier target must not land afterwards
      // and take the reader back there.
      jumpRequestRef.current += 1;
      sentWhileJumpingRef.current = false;
      setPendingJumpId(null);
      if (focusRow(messageId)) {
        // The window keeps the row it just scrolled to: `jumpTo` drops a page
        // that a newer jump overtook, and this is that newer jump.
        void onJumpToMessage?.(messageId).catch(() => {});
        return;
      }
      if (!onJumpToMessage) {
        showJumpNotice();
        return;
      }
      const request = jumpRequestRef.current;
      void onJumpToMessage(messageId)
        .then((reachable) => {
          if (jumpRequestRef.current !== request) {
            // A send, a channel switch or a newer jump took over while the
            // page was out. The fetched window has replaced the one the
            // reader is in, so a send made meanwhile is not in it: go back to
            // the live end instead of scrolling into history.
            if (reachable && sentWhileJumpingRef.current) {
              sentWhileJumpingRef.current = false;
              returnToPresentRef.current();
            }
            return;
          }
          if (reachable) {
            setPendingJumpId(messageId);
          } else {
            showJumpNotice();
          }
        })
        .catch(() => {
          if (jumpRequestRef.current === request) {
            showJumpNotice();
          }
        });
    },
    [focusRow, onJumpToMessage, showJumpNotice],
  );

  // The fetched window is only in the DOM once the parent has re-rendered with
  // it, so the scroll waits a frame rather than reading the row map inline.
  useEffect(() => {
    if (!pendingJumpId) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      setPendingJumpId(null);
      if (!focusRow(pendingJumpId)) {
        showJumpNotice();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [pendingJumpId, focusRow, showJumpNotice]);

  useEffect(
    () => () => {
      if (flashTimer.current) {
        window.clearTimeout(flashTimer.current);
      }
      if (noticeTimer.current) {
        window.clearTimeout(noticeTimer.current);
      }
      jumpSettleCleanupRef.current?.();
    },
    [],
  );

  // A permalink target only exists once its page has rendered, so this waits a
  // frame rather than reading the ref map during the commit that requested it.
  useEffect(() => {
    if (!highlightMessageId) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      jumpToMessage(highlightMessageId);
      onHighlightHandled?.();
    });
    return () => cancelAnimationFrame(frame);
  }, [highlightMessageId, jumpToMessage, onHighlightHandled]);

  // New content: follow it only when the reader is already at the bottom.
  // Yanking someone away from history they are reading is the classic chat bug.
  useEffect(() => {
    const previousCount = lastCountRef.current;
    const added = messages.length - previousCount;
    lastCountRef.current = messages.length;

    const prepended = prependedRef.current;
    prependedRef.current = 0;
    const appended = appendedRef.current;
    appendedRef.current = 0;
    const current = messagesRef.current;
    const tailId = current[current.length - 1]?.id ?? null;
    const tailUnchanged = tailId !== null && tailId === lastTailIdRef.current;
    lastTailIdRef.current = tailId;
    // Older pages read by the owner of the controller rather than by this
    // list's own "load older" (the forum post paging back to its question)
    // leave the newest row where it was: nothing arrived.
    if (tailUnchanged) {
      return;
    }
    // The first page of a visit is not an "arrival". The landing effect below
    // puts the viewport on the NEW rule (or the tail), or the permalink jump
    // puts it on its message, without treating the whole history as missed
    // messages. Following the tail here for a permalink started a smooth
    // scroll to the bottom that the jump then had to interrupt.
    if (previousCount === 0 && added > 0) {
      return;
    }
    const arrived = added - prepended - appended;
    if (arrived <= 0) {
      return;
    }
    const { sentHere, fromOthers } = splitArrivals(
      messagesRef.current.slice(-arrived),
      currentUserIdRef.current,
    );
    // Sending is asking to see the bottom, wherever the reader was: Discord
    // puts you on your own message every time. Scrolled up, the send used to
    // sit below the fold and the pill counted it as somebody else's news.
    if (sentHere) {
      forumHoldTopRef.current = false;
      followOwnSendRef.current();
      return;
    }
    // A jump parks the reader mid-history: the last row on screen is not the
    // newest in the channel, so following the bottom would scroll to a place
    // nobody asked for and undo the jump itself.
    if (hasNewerRef.current) {
      return;
    }
    if (away && fromOthers.length > 0) {
      // Left scrolled up, and something was announced since: it opens there.
      isPinnedRef.current = true;
      setIsPinned(true);
    }
    if (isPinnedRef.current && !forumHoldTopRef.current) {
      scrollToBottom(messages.length > 60 ? "auto" : "smooth");
    } else if (fromOthers.length > 0) {
      // The reader's own rows are never "new": one from their other device
      // leaves the scroll alone and the count too.
      setMissedCount((count) => count + fromOthers.length);
    }
    if (fromOthers.length === 0) {
      return;
    }

    // A screen reader gets a one-line heads-up either way — not the message
    // itself, which on a busy channel would mean a wall of speech nobody
    // could interrupt. Reading the actual row is one arrow-key press away
    // once this points them at it.
    const newest = fromOthers[fromOthers.length - 1];
    setLiveAnnouncement(
      fromOthers.length === 1
        ? translateMessage("chat.live.from", { name: newest.authorName })
        : translateMessage("chat.live.many", { count: fromOthers.length }),
    );
    // `away` is read as rows arrive, never a reason to run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages.length, scrollToBottom]);

  // Media loads after the row is already on screen, and growing it pushes the
  // bottom away from a reader who was sitting on it. The pin effect above only
  // runs on a change in message count, which has long since fired by then — so
  // sending a GIF scrolled to the bottom of a row that was still zero pixels
  // tall and left you above the message you just sent.
  //
  // Watching the container's height covers every late-sizing thing at once
  // (GIFs, images without intrinsic dimensions, embeds) instead of threading an
  // onLoad through each one. Guarded on the same two conditions as the pin
  // effect: never fight a reader who has scrolled up, and never undo a jump.
  useLayoutEffect(() => {
    const container = scrollRef.current;
    if (!container || typeof ResizeObserver === "undefined") {
      return;
    }
    if (windowedRef.current) {
      viewportHeightRef.current = container.clientHeight;
    }
    const observer = new ResizeObserver(() => {
      setCanScrollDown(distanceFromBottom(container) > SCROLL_END_SLACK_PX);
      // The pane got taller or shorter (a window resize, the composer growing):
      // plan the window for the new height.
      if (
        windowedRef.current &&
        Math.abs(container.clientHeight - viewportHeightRef.current) >
          VIEWPORT_RESIZE_SLOP_PX
      ) {
        planWindow(isPinnedRef.current && !hasNewerRef.current);
      }
      const anchor = scrollAnchorRef.current;
      if (anchor) {
        const node = rowNodes.current.get(anchor.id);
        if (node && performance.now() < anchor.until && !isPinnedRef.current) {
          container.scrollTop += offsetInViewport(container, node) - anchor.offset;
          return;
        }
        scrollAnchorRef.current = null;
      }
      if (forumHoldTopRef.current) {
        container.scrollTop = 0;
        return;
      }
      if (isPinnedRef.current && !hasNewerRef.current) {
        // "auto": the growth already happened, so animating to it reads as a
        // second, unexplained scroll.
        scrollToBottom("auto");
      }
    });
    observer.observe(container, { box: "border-box" });
    for (const child of Array.from(container.children)) {
      observer.observe(child);
    }
    return () => observer.disconnect();
  }, [scrollToBottom, planWindow, messages.length, isLoading]);

  // A channel's measurements are that channel's: heights are per message id,
  // and the mean of another transcript's rows is a bad guess for this one.
  // A layout effect, so it runs before the observer reports the new rows.
  //
  // The landing is forgotten here too, not in the passive effect below: that
  // one runs AFTER the landing effect of the same commit, so with the messages
  // already there it wiped the landing just recorded, and the reader's first
  // scroll up (which moves the window) landed them at the tail again.
  useLayoutEffect(() => {
    unreadLandedRef.current = null;
    heightsRef.current.clear();
    heightsEpochRef.current += 1;
    viewAnchorRef.current = null;
    selectionKeepRef.current = null;
    pendingFocusRef.current = null;
    setViewTop(null);
  }, [channelId]);

  // After every commit of a windowed list: rows that mounted or changed above
  // the reader have moved what they are looking at, so put it back. Before the
  // effects below that scroll on purpose (landing, restoring after a prepend),
  // which take the anchor again once they have.
  useLayoutEffect(() => {
    if (windowed) {
      applyViewAnchor();
    }
  });

  // The row an arrow key asked for from outside the window is mounted now.
  useLayoutEffect(() => {
    const id = pendingFocusRef.current;
    const node = id ? rowNodes.current.get(id) : undefined;
    if (!id || !node) {
      return;
    }
    pendingFocusRef.current = null;
    node.focus({ preventScroll: true });
    if (scrollRef.current) {
      viewAnchorRef.current = null;
      scrollWithin(scrollRef.current, node, { block: "nearest" });
    }
  });

  // A text selection keeps its rows mounted. Dragging across more rows than
  // the window holds would otherwise unmount the rows the selection starts in,
  // and a selection whose ends are gone from the DOM collapses. The rows from
  // one end to the other stay (up to `SELECTION_KEEP_MAX_ROWS`), which is also
  // what makes Copy include the ones between. Held by id, so a page prepended
  // above it moves nothing.
  useEffect(() => {
    if (!windowed) {
      return;
    }
    let frame = 0;
    const rowIdOf = (node: Node | null): string | null => {
      const element = node instanceof Element ? node : (node?.parentElement ?? null);
      const container = scrollRef.current;
      const row = element?.closest("[data-row-id]");
      return row && container?.contains(row)
        ? (row as HTMLElement).dataset.rowId ?? null
        : null;
    };
    const read = () => {
      frame = 0;
      const selection = document.getSelection();
      let next: { a: string; f: string } | null = null;
      if (selection && !selection.isCollapsed) {
        const a = rowIdOf(selection.anchorNode);
        const f = rowIdOf(selection.focusNode);
        if (a && f) {
          next = { a, f };
        }
      }
      const previous = selectionKeepRef.current;
      if (previous?.a !== next?.a || previous?.f !== next?.f) {
        selectionKeepRef.current = next;
        setKeepEpoch((epoch) => epoch + 1);
      }
    };
    const onChange = () => {
      if (!frame) {
        frame = requestAnimationFrame(read);
      }
    };
    document.addEventListener("selectionchange", onChange);
    return () => {
      document.removeEventListener("selectionchange", onChange);
      if (frame) {
        cancelAnimationFrame(frame);
      }
      selectionKeepRef.current = null;
    };
  }, [windowed]);

  // Land at the bottom after a jump back to the present.
  //
  // A tail reset swaps the entire window rather than adding to it, so a scroll
  // scheduled when the fetch resolves runs against the outgoing layout — and
  // replacing a scroll container's contents drops it back to the top, which is
  // exactly the place the reader just asked to leave. Waiting for the commit is
  // what makes the button land where it says it will.
  //
  // Only the commit that reached the present, not the next change to
  // `messages`: a send from history gets its ack back before the tail page,
  // and swapping that bubble in used to spend the flag on the outgoing window.
  // The tail then landed wherever the old scroll offset put it.
  useLayoutEffect(() => {
    if (!pendingTailRef.current || hasNewer) {
      return;
    }
    pendingTailRef.current = false;
    lastCountRef.current = messages.length;
    // The ref too: the ResizeObserver reads it before the next render does.
    isPinnedRef.current = true;
    setIsPinned(true);
    setMissedCount(0);
    scrollToBottom("auto");
  }, [messages, hasNewer, scrollToBottom]);

  // Restore the scroll offset after older messages are prepended.
  useLayoutEffect(() => {
    const container = scrollRef.current;
    const saved = restoreRef.current;
    if (!container || !saved) {
      return;
    }
    restoreRef.current = null;
    const node = saved.anchor ? rowNodes.current.get(saved.anchor.id) : undefined;
    if (!saved.anchor || !node) {
      container.scrollTop = container.scrollHeight - saved.height + saved.top;
      return;
    }
    container.scrollTop += offsetInViewport(container, node) - saved.anchor.offset;
    scrollAnchorRef.current = {
      ...saved.anchor,
      until: performance.now() + ANCHOR_HOLD_MS,
    };
  }, [messages.length]);

  // Channel switch: reset visit-scoped UI. Where the viewport lands is the
  // layout effect below (NEW rule, permalink, or tail).
  useEffect(() => {
    setIsPinned(true);
    setMissedCount(0);
    setFlashId(null);
    setJumpNotice(false);
    setPendingJumpId(null);
    jumpRequestRef.current += 1;
    sentWhileJumpingRef.current = false;
    jumpSettleCleanupRef.current?.();
    jumpSettleCleanupRef.current = null;
    jumpingRef.current = false;
    // A reveal belongs to the conversation it was made in. Carrying it across
    // would re-open a blocked message in the next channel by message id alone.
    setRevealedIds(new Set());
    // The roving tab stop and any open-menu tracking are scoped to a
    // specific message id, which means nothing once the channel underneath
    // it has changed.
    setActiveMessageId(null);
    openMenuRowIdRef.current = null;
    setLiveAnnouncement("");
    rowNodes.current.clear();
    lastCountRef.current = messages.length;
    setEditingId(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channelId]);

  // Open a channel: sit on the NEW rule when this visit has unread, otherwise
  // the tail. Skipped for a permalink, which already owns the scroll.
  //
  // Do not mark the visit as landed while `isLoading` is still showing the
  // skeleton: that tree has no scrollport, so `scrollToBottom` is a no-op, and
  // a later commit with the same message count would skip the real list and
  // leave it at scrollTop 0. That is the refresh-not-at-the-bottom bug.
  useLayoutEffect(() => {
    if (pendingTailRef.current) {
      return;
    }
    if (isLoading || messages.length === 0) {
      return;
    }
    if (!scrollRef.current) {
      return;
    }
    const key = `${channelId ?? ""}::${unreadSince ?? "none"}`;
    if (unreadLandedRef.current === key) {
      return;
    }
    if (away) {
      awayLandedRef.current = key;
    } else if (awayLandedRef.current === key) {
      // Shown again. It has been following its end, and it opens there.
      unreadLandedRef.current = key;
      return;
    }
    if (highlightRef.current) {
      // The permalink is this visit's landing. Recorded, not just skipped:
      // this effect runs again on every change in message count, and by the
      // time older history pages in or a new message arrives the highlight
      // has been handled and cleared, so an unrecorded visit would land again
      // at the tail, away from the message the reader was sent to.
      unreadLandedRef.current = key;
      return;
    }
    const unreadId = firstUnreadId;
    if (unreadSince && unreadId && !away) {
      const node =
        unreadDividerRef.current ?? rowNodes.current.get(unreadId) ?? null;
      if (!node && windowedRef.current && indexById.has(unreadId)) {
        // Loaded but outside the window (the NEW rule is higher than the tail
        // page's window reaches): plan the window around it and land when that
        // commits. State set in a layout effect renders before paint, and this
        // effect depends on `viewTop`, so it runs again with the row mounted.
        const container = scrollRef.current;
        if (container) {
          if (offsetsEpochRef.current !== heightsEpochRef.current) {
            offsetsRef.current = computeOffsets(rowIds, heightsRef.current);
            offsetsEpochRef.current = heightsEpochRef.current;
          }
          isPinnedRef.current = false;
          setIsPinned(false);
          setViewTop({
            anchorId: rowIds[0] ?? null,
            top: topToCenterRow(
              offsetsRef.current,
              indexById.get(unreadId)!,
              container.clientHeight || FALLBACK_VIEWPORT_PX,
            ),
          });
        }
        return;
      }
      if (!node) {
        const frame = requestAnimationFrame(() => {
          if (unreadLandedRef.current === key) {
            return;
          }
          const later =
            unreadDividerRef.current ?? rowNodes.current.get(unreadId) ?? null;
          if (!later) {
            return;
          }
          unreadLandedRef.current = key;
          setIsPinned(false);
          if (scrollRef.current) {
            scrollWithin(scrollRef.current, later, { block: "center" });
          }
        });
        return () => cancelAnimationFrame(frame);
      }
      unreadLandedRef.current = key;
      setIsPinned(false);
      // The transcript, never `scrollIntoView`: a divider a few rows from the
      // end cannot be centred, and `scrollIntoView` hands the shortfall to
      // every scrollable ancestor, the app shell included (lib/scroll-within).
      if (scrollRef.current) {
        scrollWithin(scrollRef.current, node, { block: "center" });
      }
      return;
    }
    unreadLandedRef.current = key;
    // Only when the post is taller than the pane: a short one shows its
    // question at the top anyway, and unpinning it would offer "Ir ao
    // presente" over a transcript that has nowhere to go.
    const overflows =
      scrollRef.current.scrollHeight > scrollRef.current.clientHeight + 4;
    if (forumLandAtTop) {
      // Held at the question until the reader moves, whether or not the post
      // overflows yet: it can start short and grow as its images load.
      forumHoldTopRef.current = true;
    }
    if (forumLandAtTop && overflows) {
      // Unpinned NOW, through the ref too: the follow-the-tail effects read
      // the ref in this same commit, and a late image would pull the reader
      // to the bottom past the question they came to read.
      isPinnedRef.current = false;
      setIsPinned(false);
      scrollRef.current.scrollTop = 0;
      const frame = requestAnimationFrame(() => {
        if (scrollRef.current && !isPinnedRef.current) {
          scrollRef.current.scrollTop = 0;
        }
      });
      return () => cancelAnimationFrame(frame);
    }
    setIsPinned(true);
    scrollToBottom("auto");
    // One more frame: the first layout can still be short if the composer or
    // a cached image settles after this commit.
    const frame = requestAnimationFrame(() => {
      if (isPinnedRef.current && !hasNewerRef.current && !forumHoldTopRef.current) {
        scrollToBottom("auto");
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [
    channelId,
    unreadSince,
    firstUnreadId,
    away,
    messages.length,
    scrollToBottom,
    isLoading,
    forumLandAtTop,
    hasMore,
    // Windowed: re-run once the window planned around the NEW rule commits.
    viewTop,
    indexById,
    rowIds,
  ]);

  useEffect(() => {
    if (!editMessageId) {
      return;
    }
    if (!messages.some((message) => message.id === editMessageId)) {
      onEditMessageHandled?.();
      return;
    }
    setEditingId(editMessageId);
    setActiveMessageId(editMessageId);
    requestAnimationFrame(() => {
      const node = rowNodes.current.get(editMessageId);
      if (node && scrollRef.current) {
        scrollWithin(scrollRef.current, node, {
          block: "center",
          behavior: "smooth",
        });
      }
    });
    onEditMessageHandled?.();
  }, [editMessageId, messages, onEditMessageHandled]);

  const loadOlder = useCallback(() => {
    const container = scrollRef.current;
    if (!container || !onLoadOlder || !hasMore || isLoadingOlder) {
      return;
    }
    // Captured before the request so the layout effect can pin the viewport to
    // the message the reader was looking at.
    restoreRef.current = {
      height: container.scrollHeight,
      top: container.scrollTop,
      anchor: firstVisibleRow(
        container,
        messages.map((message) => message.id),
        rowNodes.current,
      ),
    };
    void onLoadOlder()
      .then((added) => {
        prependedRef.current += added;
        if (added === 0) {
          restoreRef.current = null;
        }
      })
      .catch(() => {
        // Leaving restoreRef set would make the layout effect fight every later
        // scroll, which reads as auto-scroll being permanently broken.
        restoreRef.current = null;
      });
  }, [hasMore, isLoadingOlder, messages, onLoadOlder]);

  const loadNewer = useCallback(() => {
    if (!onLoadNewer || !hasNewer || isLoadingNewer) {
      return;
    }
    // Content added below the viewport does not move the scroll offset, so this
    // needs no anchor — only a count, so the arrival effect does not mistake
    // fetched history for live traffic.
    void onLoadNewer()
      .then((added) => {
        appendedRef.current += added;
      })
      .catch(() => {
        // The controller already stops offering the direction it failed in.
      });
  }, [hasNewer, isLoadingNewer, onLoadNewer]);

  /** The button under the reader: back to the live end of the channel. */
  const jumpToPresent = useCallback(() => {
    forumHoldTopRef.current = false;
    if (!hasNewer || !onJumpToPresent) {
      scrollToBottom();
      return;
    }
    returnToPresentRef.current();
  }, [hasNewer, onJumpToPresent, scrollToBottom]);

  /** Fetch the newest page, whatever `hasNewer` last rendered as. */
  const returnToPresent = useCallback(() => {
    if (!onJumpToPresent) {
      return;
    }
    // Flagged before the fetch, not after: the effect below owns the scroll
    // because it is the only thing that runs after React has committed the new
    // window. See the comment there.
    pendingTailRef.current = true;
    void onJumpToPresent()
      .then((loaded) => {
        if (!loaded) {
          pendingTailRef.current = false;
        }
      })
      .catch(() => {
        // Left armed, the flag would fire on whatever reaches the tail next.
        pendingTailRef.current = false;
      });
  }, [onJumpToPresent]);
  returnToPresentRef.current = returnToPresent;

  /**
   * Drop a jump to a message that has not finished: its settle, the row it is
   * still re-centring, and a fetched target still waiting for its frame.
   * Whatever runs next owns the scroll, and a late settle would otherwise
   * put the reader back on the old target.
   */
  const cancelJump = useCallback(() => {
    jumpRequestRef.current += 1;
    jumpSettleCleanupRef.current?.();
    jumpSettleCleanupRef.current = null;
    setPendingJumpId(null);
    if (!jumpingRef.current) {
      return;
    }
    jumpingRef.current = false;
    jumpTargetRef.current = null;
    // Stop the smooth scroll where it is. An instant scroll cancels it, and
    // its remaining frames would otherwise keep heading for the old target.
    const container = scrollRef.current;
    if (container) {
      container.scrollTo({ top: container.scrollTop, behavior: "instant" });
    }
  }, []);

  /**
   * The reader just sent something: put them on it. From a jump into history
   * that means the live end of the channel, which is where the send went.
   * Close to the bottom it glides; from further up it cuts straight there,
   * because a long animation reads as lag, and a row that grows mid-flight (a
   * GIF, an image still loading) would outrun it.
   *
   * A send always wins over a jump to a message that is still settling.
   */
  const followOwnSend = useCallback(() => {
    cancelJump();
    // A permalink whose jump has not started yet (it waits a frame) is older
    // than this send, and the send wins.
    if (highlightRef.current) {
      onHighlightHandled?.();
    }
    sentWhileJumpingRef.current = true;
    if (hasNewerRef.current) {
      jumpToPresent();
      return;
    }
    const container = scrollRef.current;
    if (!container) {
      return;
    }
    const distanceFromBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight;
    // The ref as well as the state: the resize observer that follows a late
    // image reads the ref, and it can fire before the next render copies it.
    isPinnedRef.current = true;
    setIsPinned(true);
    scrollToBottom(
      distanceFromBottom <= container.clientHeight ? "smooth" : "auto",
    );
  }, [cancelJump, jumpToPresent, onHighlightHandled, scrollToBottom]);
  followOwnSendRef.current = followOwnSend;

  /**
   * The pill: back to the live end, by the same path a send takes. It wins
   * over a jump still in flight (its settle, its fetched page), and it pins
   * the list before it scrolls. A plain smooth scroll to the bottom aimed at
   * the `scrollHeight` measured on the click, and the `content-visibility`
   * rows it passed grew as they were laid out, so it stopped short of the
   * end, unpinned, with the pill still showing. That happened after any jump
   * that crossed rows never laid out, a search result or a permalink.
   */
  const jumpToPresentFromPill = followOwnSend;

  const releaseForumHold = useCallback(() => {
    forumHoldTopRef.current = false;
  }, []);
  // A hold belongs to the post it landed on, never to the next conversation.
  useEffect(() => {
    forumHoldTopRef.current = false;
    scrollAnchorRef.current = null;
  }, [channelId]);

  const handleScroll = useCallback(() => {
    const container = scrollRef.current;
    if (!container) {
      return;
    }
    // Plain geometry, true mid-jump as much as any other time.
    setCanScrollDown(distanceFromBottom(container) > SCROLL_END_SLACK_PX);
    // The reader scrolling while a prepend settles: the held row moves with
    // them, so the next resize keeps it where they put it. Back at the live
    // end, the hold is over: the bottom is what the list follows there.
    const anchor = scrollAnchorRef.current;
    if (anchor) {
      const node = rowNodes.current.get(anchor.id);
      if (distanceFromBottom(container) <= STICKY_THRESHOLD_PX) {
        scrollAnchorRef.current = null;
      } else if (node) {
        anchor.offset = offsetInViewport(container, node);
      }
    }
    // Where the reader is, for the next layout shift above them (windowed).
    captureViewAnchor();
    // A jump's own animation: `settleJump` reads the geometry when it lands.
    // Its first frames are still near the bottom and would re-pin the list.
    if (jumpingRef.current) {
      planWindow(false);
      return;
    }
    const distance = distanceFromBottom(container);
    const pinned = distance <= STICKY_THRESHOLD_PX;
    // The window moves with the reader (before `setIsPinned`: it carries the
    // new pin state along when it renders, so the two land in one commit).
    planWindow(pinned && !hasNewerRef.current, pinned);
    // The ref too, now: a row growing in this same frame reaches the
    // ResizeObserver before React renders the state, and a list it still
    // believes is pinned puts the reader back at the bottom.
    isPinnedRef.current = pinned;
    setIsPinned(pinned);
    if (pinned) {
      setMissedCount(0);
    }

    // The window on screen is about to be replaced by the tail: a page added
    // to it now would only be thrown away, or restored over the new one.
    if (pendingTailRef.current) {
      return;
    }
    if (container.scrollTop <= LOAD_MORE_THRESHOLD_PX) {
      loadOlder();
    }
    if (distance <= LOAD_MORE_THRESHOLD_PX) {
      loadNewer();
    }
  }, [captureViewAnchor, loadNewer, loadOlder, planWindow]);
  handleScrollRef.current = handleScroll;

  /**
   * A reader who reached the top of a remembered copy asked for older messages
   * and was refused, and they cannot ask again: at the top there is nowhere left
   * to scroll. So where they stand is read once more when the server's page has
   * taken the copy's place, a frame later so that its rows are laid out.
   */
  const wasFromMemoryRef = useRef(fromMemory);
  useEffect(() => {
    const landed = wasFromMemoryRef.current && !fromMemory;
    wasFromMemoryRef.current = fromMemory;
    if (!landed) {
      return;
    }
    const frame = requestAnimationFrame(() => handleScrollRef.current());
    return () => cancelAnimationFrame(frame);
  }, [fromMemory]);

  // Who a voice note's "ouviu" names: the conversation's participants, then
  // the authors on screen. A stable function over a ref, so a new message
  // does not re-render every voice note card through the context; a card
  // reads the names when its own receipts change, which is when it needs them.
  // The map is built lazily, once per new list, on the first receipt asked.
  const voiceNoteNamesRef = useRef<{
    participants: typeof participants;
    messages: ChatMessage[];
    names: Map<string, string> | null;
  }>({ participants, messages, names: null });
  if (
    voiceNoteNamesRef.current.participants !== participants ||
    voiceNoteNamesRef.current.messages !== messages
  ) {
    voiceNoteNamesRef.current = { participants, messages, names: null };
  }
  const voiceNoteNames = useCallback((userId: string) => {
    const source = voiceNoteNamesRef.current;
    if (!source.names) {
      const names = new Map<string, string>();
      for (const one of source.messages) {
        if (one.authorName) {
          names.set(one.authorId, one.authorName);
        }
      }
      for (const one of source.participants ?? []) {
        names.set(one.id, one.displayName);
      }
      source.names = names;
    }
    return source.names.get(userId) ?? null;
  }, []);

  const jumpToFirstUnread = useCallback(() => {
    const node =
      unreadDividerRef.current ??
      (firstUnreadId
        ? // Loaded but outside the window: mount it first, as a jump does.
          (rowNodes.current.get(firstUnreadId) ?? revealRow(firstUnreadId))
        : null) ??
      null;
    if (node && scrollRef.current) {
      setIsPinned(false);
      scrollWithin(scrollRef.current, node, { block: "center" });
    }
  }, [firstUnreadId, revealRow]);
  const dismissUnread = useCallback(() => {
    setUnreadDismissedKey(unreadKey);
    onMarkRead?.();
  }, [unreadKey, onMarkRead]);
  // Under the redesign a quick load shows nothing rather than a skeleton
  // that blinks for a frame: it appears only after 300 ms.
  const skeletonDue = useDelayedTrue(isLoading && redesign, SKELETON_DELAY_MS);

  if (isLoading) {
    return redesign && !skeletonDue ? (
      <div className="flex-1" data-message-list-waiting="" />
    ) : (
      <MessageListSkeleton />
    );
  }

  const renderRow = (row: Row, index: number): ReactNode => {
    const { joinTop, joinBottom } = mentionJoins(
      rows,
      mentionMask,
      index,
      firstUnreadId,
    );
    const rowId = row.message.id;
    // React's `key`, not `rowId` (every callback and lookup below
    // stays on the real id): a just-sent message's id changes from
    // `pending:<nonce>` to the server's real one the moment it is
    // confirmed (see the `message-broadcast` handler in
    // `use-chat.ts`), and keying on `id` there would unmount this row
    // and mount a fresh one mid-interaction — losing an open context
    // menu, a hover state, an in-flight touch. `use-chat.ts` carries
    // the nonce onto the confirmed message for exactly this: keying
    // on it instead keeps the same DOM node across that swap. Every
    // other message either never had a nonce (loaded from history)
    // or has since lost it (a later update that does not carry it
    // forward), so this only changes identity for the message you
    // just sent, in the seconds after you sent it.
    const elementKey = row.message.nonce ?? rowId;
  // The windowed list measures each row's wrapper (its height feeds the
  // spacers); the ref is stable per row so it is not re-attached every render.
  const measureRef = windowed
    ? stableRowCallback(
        rowId,
        "measure",
        [attachRowMeasure],
        () => (node: HTMLElement | null) => attachRowMeasure(rowId, node),
      )
    : undefined;
    const isOpening = forumOpeningId !== null && rowId === forumOpeningId;
    if (row.message.systemKind === "app_session") {
      return (
        <RowShell key={elementKey} windowed={windowed} rowId={rowId} measureRef={measureRef}>
          {row.dayLabel ? <DaySeparator label={row.dayLabel} /> : null}
          <AppSessionTimelineRow
            messageId={rowId}
            channelId={row.message.channelId}
            serverId={serverId ?? null}
            createdAt={row.message.createdAt}
            authorName={row.message.authorName}
            mine={row.message.authorId === currentUserId}
            appSession={row.message.appSession}
            viewerId={currentUserId}
            authors={authors}
            registerRow={registerRow}
            isActive={rowId === effectiveActiveId}
            onFocusRow={stableRowCallback(
              rowId,
              "focusRow",
              [],
              () => () => setActiveMessageId(rowId),
            )}
            onNavigate={handleRowNavigate}
          />
        </RowShell>
      );
    }
    if (row.message.systemKind === "nudge") {
      const mine = row.message.authorId === currentUserId;
      const name = mine
        ? (participants?.find((one) => one.id !== currentUserId)?.displayName ??
          row.message.authorName)
        : row.message.authorName;
      return (
        <RowShell key={elementKey} windowed={windowed} rowId={rowId} measureRef={measureRef}>
          {row.dayLabel ? <DaySeparator label={row.dayLabel} /> : null}
          <NudgeLine
            messageId={rowId}
            createdAt={row.message.createdAt}
            mine={mine}
            name={name}
            registerRow={registerRow}
            isActive={rowId === effectiveActiveId}
            onFocusRow={stableRowCallback(
              rowId,
              "focusRow",
              [],
              () => () => setActiveMessageId(rowId),
            )}
            onNavigate={handleRowNavigate}
            onDelete={
              onDeleteMessage
                ? stableRowCallback(
                    rowId,
                    "delete",
                    [onDeleteMessage],
                    () => () => void onDeleteMessage(rowId),
                  )
                : undefined
            }
            onReport={
              onReportMessage
                ? stableRowCallback(
                    rowId,
                    "report",
                    [onReportMessage, row.message],
                    () => () => onReportMessage(row.message),
                  )
                : undefined
            }
          />
        </RowShell>
      );
    }
    return (
    <RowShell key={elementKey} windowed={windowed} rowId={rowId} measureRef={measureRef}>
    <ForumOpeningScope active={isOpening}>
    <MessageRow
      row={row}
      windowed={windowed}
      posInSet={windowed ? index + 1 : undefined}
      forumOp={
        forumPost !== null &&
        forumPost.authorId !== null &&
        row.message.authorId === forumPost.authorId
      }
      forumAnswer={
        forumPost !== null && forumPost.acceptedAnswerId === rowId
      }
      onToggleAnswer={
        forumPost?.onToggleAnswer && !isOpening && !row.message.pending
          ? stableRowCallback(
              rowId,
              "toggleAnswer",
              [forumPost.onToggleAnswer],
              () => () => forumPost.onToggleAnswer?.(rowId),
            )
          : undefined
      }
      mentionJoinTop={joinTop}
      mentionJoinBottom={joinBottom}
      stream={variant === "stream"}
      streamBadges={streamBadges}
      zebra={variant === "stream" && index % 2 === 1}
      currentUserId={currentUserId}
      currentUsername={currentUsername}
      serverId={serverId}
      channelId={channelId}
      canModerate={canModerate}
      // Your own message is never curtained: blocking someone who once
      // shared your account's id is not a thing, and a reader hiding
      // their own words reads as data loss.
      isBlocked={
        row.message.authorId !== currentUserId &&
        blockedAuthorIds.has(row.message.authorId) &&
        !revealedIds.has(rowId)
      }
      blockedRun={blockedRuns.get(rowId)}
      moderation={moderation}
      onModerate={moderation ? handleModerate : undefined}
      onReveal={stableRowCallback(rowId, "reveal", [blockedRuns.get(rowId)?.ids.length], () => () => {
        const run = blockedRuns.get(rowId);
        const ids = run?.lead ? run.ids : [rowId];
        setRevealedIds((current) => {
          const next = new Set(current);
          for (const id of ids) {
            next.add(id);
          }
          return next;
        });
      })}
      isFlashing={flashId === rowId}
      registerRow={registerRow}
      onJumpToMessage={jumpToMessage}
      onReply={
        onReplyTo
          ? stableRowCallback(
              rowId,
              "reply",
              [onReplyTo, row.message],
              () => () => onReplyTo(row.message),
            )
          : undefined
      }
      isPickerOpen={pickerMessageId === rowId}
      isEditing={editingId === rowId}
      onOpenPicker={stableRowCallback(
        rowId,
        "openPicker",
        [],
        () => () => setPickerMessageId(rowId),
      )}
      onClosePicker={stableRowCallback(
        rowId,
        "closePicker",
        [],
        () => () => {
          setPickerMessageId(null);
          // The picker unmounts on close; without this, the focus it
          // held goes to <body> and the keyboard user is adrift.
          requestAnimationFrame(() => {
            rowNodes.current.get(rowId)?.focus();
          });
        },
      )}
      onStartEdit={stableRowCallback(
        rowId,
        "startEdit",
        [],
        () => () => {
          setEditingId(rowId);
          setActiveMessageId(rowId);
        },
      )}
      onCancelEdit={stableRowCallback(
        rowId,
        "cancelEdit",
        [],
        () => () => setEditingId(null),
      )}
      onSubmitEdit={stableRowCallback(
        rowId,
        "submitEdit",
        [onEditMessage],
        () => async (body: string) => {
          await onEditMessage?.(rowId, body);
          setEditingId(null);
        },
      )}
      onDelete={
        onDeleteMessage
          ? stableRowCallback(
              rowId,
              "delete",
              [onDeleteMessage],
              () => () => void onDeleteMessage(rowId),
            )
          : undefined
      }
      selecting={selecting}
      selected={selectedIds.has(rowId)}
      onToggleSelect={
        selecting
          ? stableRowCallback(
              rowId,
              "toggleSelect",
              [toggleSelected],
              () => (extend: boolean) => toggleSelected(rowId, extend),
            )
          : undefined
      }
      onStartSelect={
        bulkDeleteEnabled && !selecting
          ? stableRowCallback(
              rowId,
              "startSelect",
              [startSelecting],
              () => () => startSelecting(rowId),
            )
          : undefined
      }
      onPin={
        onPinMessage
          ? stableRowCallback(
              rowId,
              "pin",
              [onPinMessage],
              () => () => void onPinMessage(rowId),
            )
          : undefined
      }
      onUnpin={
        onUnpinMessage
          ? stableRowCallback(
              rowId,
              "unpin",
              [onUnpinMessage],
              () => () => void onUnpinMessage(rowId),
            )
          : undefined
      }
      onReport={
        onReportMessage
          ? stableRowCallback(
              rowId,
              "report",
              [onReportMessage, row.message],
              () => () => onReportMessage(row.message),
            )
          : undefined
      }
      onToggleReaction={onToggleReaction}
      onVotePoll={onVotePoll}
      onClosePoll={onClosePoll}
      onRetry={stableRowCallback(
        rowId,
        "retry",
        [onRetryMessage, row.message.nonce],
        () => () =>
          row.message.nonce && onRetryMessage?.(row.message.nonce),
      )}
      onDiscard={stableRowCallback(
        rowId,
        "discard",
        [onDiscardMessage, row.message.nonce],
        () => () =>
          row.message.nonce && onDiscardMessage?.(row.message.nonce),
      )}
      onStartThread={
        onStartThread
          ? stableRowCallback(
              rowId,
              "startThread",
              [onStartThread, row.message],
              () => () => onStartThread(row.message),
            )
          : undefined
      }
      onOpenThread={
        onOpenThread && row.message.thread
          ? stableRowCallback(
              rowId,
              "openThread",
              [onOpenThread, row.message],
              () => () =>
                onOpenThread(row.message.thread!, row.message),
            )
          : undefined
      }
      isThreadOpen={
        row.message.thread?.channelId != null &&
        row.message.thread.channelId === activeThreadId
      }
      threadUnread={
        row.message.thread
          ? unreadThreadIds.has(row.message.thread.channelId)
          : false
      }
      showLinkEmbeds={showLinkEmbeds}
      isActive={rowId === effectiveActiveId}
      onFocusRow={stableRowCallback(
        rowId,
        "focusRow",
        [],
        () => () => setActiveMessageId(rowId),
      )}
      onNavigate={handleRowNavigate}
      onMenuOpenRow={stableRowCallback(
        rowId,
        "menuOpenRow",
        [],
        () => () => markMenuRow(rowId),
      )}
      onMenuClose={stableRowCallback(
        rowId,
        "menuClose",
        [],
        () => (refocus: boolean) => {
          markMenuRow(null);
          if (refocus) {
            requestAnimationFrame(() => {
              rowNodes.current.get(rowId)?.focus();
            });
          }
        },
      )}
      authors={authors}
      authorsComplete={
        authorsComplete &&
        !!authorGoneCheck?.confirmed.has(row.message.authorId)
      }
      roles={roles}
      unreadHeld={unreadHeld}
      onForward={
        onForward
          ? stableRowCallback(
              rowId,
              "forward",
              [onForward, row.message],
              () => () => onForward(row.message),
            )
          : undefined
      }
      onMarkUnread={
        onMarkUnread
          ? stableRowCallback(
              rowId,
              "markUnread",
              [onMarkUnread, row.message],
              () => () => onMarkUnread(row.message),
            )
          : undefined
      }
      onMarkRead={onMarkRead}
      showUnreadDivider={
        rowId === firstUnreadId && !(redesign && unreadDismissed)
      }
      afterForumOpening={
        forumOpeningId !== null &&
        index > 0 &&
        rows[index - 1]?.message.id === forumOpeningId &&
        forumPost?.afterOpening != null
      }
      unreadDividerRef={
        rowId === firstUnreadId ? unreadDividerRef : undefined
      }
    />
    </ForumOpeningScope>
    {isOpening && forumPost?.afterOpening}
    </RowShell>
    );
  };


  return (
    <CustomEmojiProvider serverId={serverId}>
    <VoiceNoteNamesContext.Provider value={voiceNoteNames}>
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        // The reader moving is what ends a forum first visit's hold.
        onWheel={releaseForumHold}
        onTouchStart={releaseForumHold}
        onKeyDown={releaseForumHold}
        onPointerDown={releaseForumHold}
        role="log"
        aria-label={t("chat.messagesAria")}
        // The container itself never auto-announces: a busy channel mutates
        // constantly (reactions, edits, pagination), and role="log" implies
        // aria-live="polite" by default — enough to bury a screen-reader user
        // in half-finished sentences. The single sr-only status region below
        // is the only thing that speaks, and only for genuine new arrivals.
        aria-live="off"
        className="flex-1 overflow-y-auto [overflow-anchor:none] py-4 redesign:pb-7"
      >
        {unreadStrip && !unreadDismissed && (
          <UnreadStrip
            count={unreadStrip.count}
            mentions={unreadStrip.mentions}
            since={unreadStrip.since}
            onJump={jumpToFirstUnread}
            onDismiss={dismissUnread}
            escapeDisabled={selecting}
          />
        )}
        {forumPost?.listHeader}
        {hasMore && (
          <div className="flex justify-center pb-3">
            {isLoadingOlder ? (
              <span className="flex items-center gap-2 text-xs text-paper-muted redesign:text-text-secondary">
                <Spinner className="h-3 w-3 animate-spin" />
                {t("chat.loadingOlder")}
              </span>
            ) : (
              <button
                type="button"
                onClick={loadOlder}
                className={cn("rounded-full border border-ink-4 px-3 py-1 text-xs text-paper-muted hover:text-paper", LOG_LOAD_REDESIGN)}
              >
                {t("chat.loadOlder")}
              </button>
            )}
          </div>
        )}

        {historyFailed && messages.length > 0 && (
          // Live arrivals since the failed load: keep them, and say the
          // history above them is missing rather than absent.
          <HistoryFailed compact onRetry={onRetryHistory} />
        )}

        {redesign &&
          channelIntro &&
          !forumPost &&
          !hasMore &&
          !historyFailed &&
          messages.length > 0 && <ChannelIntro info={channelIntro} empty={false} />}

        {messages.length === 0 ? (
          historyFailed ? (
            <HistoryFailed onRetry={onRetryHistory} />
          ) : redesign && channelIntro && !forumPost ? (
            <div className="flex min-h-full flex-col justify-end">
              <ChannelIntro info={channelIntro} empty />
            </div>
          ) : (
            <EmptyState onCopyOwnerInvite={onCopyOwnerInvite} />
          )
        ) : windowed && segments ? (
          <div
            ref={rowsAreaRef}
            data-message-window=""
            data-mounted-rows={segments.reduce((n, s) => n + (s.kind === "row" ? 1 : 0), 0)}
          >
            {segments.map((segment) =>
              segment.kind === "gap" ? (
                <div
                  key={`gap-${segment.from}`}
                  aria-hidden="true"
                  data-message-window-gap=""
                  style={{ height: segment.height }}
                />
              ) : (
                renderRow(rows[segment.index]!, segment.index)
              ),
            )}
          </div>
        ) : (
          rows.map(renderRow)
        )}

        {channelId ? (
          <NudgeNotice
            channelId={channelId}
            name={participants?.find((one) => one.id !== currentUserId)?.displayName ?? ""}
          />
        ) : null}

        {hasNewer && (
          <div className="flex justify-center pt-3 redesign:pb-12">
            {isLoadingNewer ? (
              <span className="flex items-center gap-2 text-xs text-paper-muted redesign:text-text-secondary">
                <Spinner className="h-3 w-3 animate-spin" />
                {t("chat.loadingNewer")}
              </span>
            ) : (
              <button
                type="button"
                onClick={loadNewer}
                className={cn("rounded-full border border-ink-4 px-3 py-1 text-xs text-paper-muted hover:text-paper", LOG_LOAD_REDESIGN)}
              >
                {t("chat.loadNewer")}
              </button>
            )}
          </div>
        )}
      </div>

      {/* Always mounted, text-only, and separate from the log itself — an
          aria-live region only announces changes to content already present,
          and a screen-reader user gets one short sentence per arrival instead
          of the message log announcing its own churn. */}
      <p role="status" aria-live="polite" className="sr-only">
        {liveAnnouncement}
      </p>

      {selecting && (
        <div
          role="group"
          aria-label={t("chat.bulk.barAria")}
          // Above the corner card's z-30. Those cards are hints and they park
          // in the same bottom-right corner as this bar's buttons; a hint must
          // not sit on top of the button that ends a destructive flow.
          className={cn(
            "relative z-40 flex flex-wrap items-center justify-between gap-2 border-t border-ink-4 bg-ink-2 px-4 py-2",
            // A floating bar on the popover surface, inset from the pane.
            "redesign:mx-3 redesign:mb-3 redesign:rounded-[var(--radius-card)] redesign:border redesign:py-2.5 redesign:pl-4 redesign:pr-2.5",
            LOG_FLOAT_REDESIGN,
          )}
        >
          <p className="min-w-0 text-xs text-paper-muted redesign:text-[0.8125rem] redesign:font-medium redesign:text-text">
            {selectedIds.size === 0
              ? t("chat.bulk.pick")
              : t("chat.bulk.selected", { count: selectedIds.size })}
            {selectedIds.size >= MESSAGE_BULK_DELETE_MAX && (
              <span className="ml-2 text-paper-muted redesign:font-normal redesign:text-text-tertiary">
                {t("chat.bulk.cap", { count: MESSAGE_BULK_DELETE_MAX })}
              </span>
            )}
          </p>
          <div className="flex shrink-0 items-center gap-2">
            <Button type="button" variant="ghost" onClick={leaveSelectMode}>
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              variant="danger"
              disabled={selectedIds.size === 0}
              onClick={() => setBulkConfirmOpen(true)}
            >
              {t("chat.bulk.deleteAction", { count: selectedIds.size })}
            </Button>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={bulkConfirmOpen}
        title={t("chat.bulk.confirmTitle", { count: selectedIds.size })}
        description={t("chat.bulk.confirmBody", { count: selectedIds.size })}
        confirmLabel={t("chat.bulk.deleteAction", { count: selectedIds.size })}
        onConfirm={() => void runBulkDelete()}
        onClose={() => setBulkConfirmOpen(false)}
      />

      <div ref={logFooterRef} className="contents redesign:block">
        <Reveal show={!!botNotice}>
          {botNotice && <BotNoticeRow notice={botNotice} onDismiss={() => onDismissBotNotice?.()} />}
        </Reveal>
        <TypingIndicator users={typingUsers} authors={authors} peopleElsewhere={typingInComposer} />
      </div>

      {jumpNotice && (
        <p
          role="status"
          style={logFooterHeight > 0 ? { bottom: logFooterHeight + 56 } : undefined}
          className={cn(
            "animate-rise absolute bottom-16 right-4 z-10 max-w-[16rem] rounded-md border border-border bg-surface-2 px-3 py-2 text-xs text-text-muted shadow-lg",
            "redesign:rounded-[var(--radius-card)] redesign:px-3.5 redesign:py-2.5 redesign:text-[0.8125rem] redesign:text-text-secondary",
            LOG_FLOAT_REDESIGN,
          )}
        >
          {t("chat.jump.gone")}
        </p>
      )}

      {((!isPinned && canScrollDown) || hasNewer) && (
        <button
          type="button"
          onClick={jumpToPresentFromPill}
          style={logFooterHeight > 0 ? { bottom: logFooterHeight + 8 } : undefined}
          className={cn(
            "absolute bottom-4 right-4 z-10 flex items-center gap-1.5 rounded-full border border-ink-4 bg-ink-2/95 px-3 py-1.5 text-xs font-medium text-paper shadow-lg backdrop-blur transition-colors hover:border-signal/60 hover:text-signal",
            "redesign:h-9 redesign:gap-2 redesign:pl-3 redesign:pr-4 redesign:text-[0.8125rem] redesign:font-semibold redesign:text-text redesign:hover:border-[color:var(--popover-border)] redesign:hover:bg-[color:var(--popover-surface)] redesign:hover:text-accent-text redesign:focus-visible:outline-none redesign:focus-visible:ring-2 redesign:focus-visible:ring-accent",
            LOG_FLOAT_REDESIGN,
          )}
        >
          <ArrowDown className="h-3.5 w-3.5 redesign:hidden" />
          <Glyph icon={ArrowDownGlyph} kind="symbol" size="sm" className="hidden redesign:block" />
          {/* In stream chat the pill says what Twitch's says: the chat is
              paused because you scrolled, and how much has come in since. */}
          {missedCount > 0 && !hasNewer
            ? t(
                variant === "stream"
                  ? "chat.jump.pausedMissed"
                  : "chat.jump.missed",
                { count: missedCount },
              )
            : variant === "stream" && !hasNewer
              ? t("chat.jump.paused")
              : t(redesign ? "chat.jump.end" : "chat.jump.present")}
        </button>
      )}
    </div>
    {moderation && (
      <MemberModerationDialog
        action={pendingModeration?.action ?? null}
        subject={pendingModeration?.subject ?? null}
        serverId={moderation.serverId}
        onDone={() => {
          moderation.onModerated();
          moderation.onRolesChanged?.();
          const deleteId = pendingModeration?.deleteMessageId;
          if (deleteId && pendingModeration?.action === "ban" && onDeleteMessage) {
            void onDeleteMessage(deleteId).catch(() =>
              onActionError?.(t("chat.menu.banDoneDeleteFailed")),
            );
          }
        }}
        onClose={() => setPendingModeration(null)}
      />
    )}
    </VoiceNoteNamesContext.Provider>
    </CustomEmojiProvider>
  );
});

/**
 * One transcript row with whatever hangs on it (its day line, the NEW rule,
 * the opening message's decoration), as ONE element the windowed list can
 * measure and replace with a spacer of the same height. Unwindowed it is
 * nothing at all, so the old list's DOM is exactly what it was.
 *
 * `flow-root`, so the wrapper's height includes its first child's top margin
 * (the gap above a new author's block) and consecutive wrappers add up to the
 * height of the whole list: nothing collapses through the wrapper. A row's own
 * margins never meet a sibling's, since rows carry only top margins, so that
 * changes no spacing.
 */
function RowShell({
  windowed,
  rowId,
  measureRef,
  children,
}: {
  windowed: boolean;
  rowId: string;
  measureRef?: (node: HTMLElement | null) => void;
  children: ReactNode;
}) {
  if (!windowed) {
    return <>{children}</>;
  }
  return (
    <div ref={measureRef} data-row-id={rowId} className="flow-root">
      {children}
    </div>
  );
}

const FAILED_ACTION_TILE = cn(
  "inline-flex h-8 w-full min-w-0 items-center justify-center whitespace-nowrap rounded-md border border-ink-4 bg-ink-3 px-2.5 text-xs font-medium text-paper outline-none hover:border-signal/50 hover:text-signal focus-visible:ring-2 focus-visible:ring-signal/60 disabled:pointer-events-none disabled:opacity-40",
  // The secondary button's pill under the redesign.
  "redesign:rounded-full redesign:border-0 redesign:bg-[color:var(--button-secondary-bg)] redesign:font-semibold redesign:text-text redesign:hover:bg-[color:var(--button-secondary-hover)] redesign:hover:text-text redesign:focus-visible:ring-accent",
);

/**
 * Failed bubble: one status line, then equal-width actions. Retry stays
 * mounted through a rate-limit / slow-mode wait (disabled, with the remaining
 * seconds). Permanent refusals get Discard only.
 */
/**
 * Under a bubble that is waiting for the connection rather than for the
 * server. Honest copy, next to the reconnecting banner: it will go out on its
 * own, and Discard is the way to take it back before it does.
 */
function QueuedSendFooter({
  tabIndex,
  onDiscard,
}: {
  tabIndex: number;
  onDiscard: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="mt-1.5">
      <p className="flex items-start gap-2 text-xs text-text-muted redesign:text-[13px] redesign:text-text-secondary">
        <WifiOff className="mt-0.5 h-3.5 w-3.5 shrink-0 redesign:hidden" aria-hidden />
        <Glyph icon={WifiSlash} kind="symbol" size="sm" className="mt-0.5 hidden shrink-0 redesign:block" />
        <span>{t("chat.queuedOffline")}</span>
      </p>
      <div className="mt-1.5 grid max-w-[8rem] grid-cols-1 gap-2">
        <button
          type="button"
          tabIndex={tabIndex}
          onClick={onDiscard}
          className={FAILED_ACTION_TILE}
        >
          {t("chat.discard")}
        </button>
      </div>
    </div>
  );
}

/**
 * A reaction's count. A change after the first render rolls the new number
 * in from below (the text channels canvas, "Movimento", 1); a count that was
 * already there when the message loaded does not move.
 */
function RollingCount({ value }: { value: number }) {
  const first = useRef(value);
  const changed = useRef(false);
  if (value !== first.current) {
    changed.current = true;
  }
  const rolled = changed.current;
  return (
    <span
      key={value}
      data-count-roll={rolled ? "" : undefined}
      className="font-medium tabular-nums"
    >
      {value}
    </span>
  );
}

function FailedSendFooter({
  message,
  tabIndex,
  onRetry,
  onDiscard,
}: {
  message: ChatMessage;
  tabIndex: number;
  onRetry: () => void;
  onDiscard: () => void;
}) {
  const { t } = useTranslation();
  const [now, setNow] = useState(() => Date.now());
  const waitSeconds = remainingWaitSeconds(message.retryAvailableAt, now);
  const canRetry = messageCanRetry(message);
  const ready = messageRetryReady(message, now);
  const copy = failedSendCopy(message, now);

  useEffect(() => {
    if (!message.retryAvailableAt || message.retryAvailableAt <= Date.now()) {
      return;
    }
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [message.retryAvailableAt]);

  return (
    <div className="mt-1.5" data-send-failed="">
      <p className="flex items-start gap-2 text-xs text-danger redesign:text-[13px]">
        <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 redesign:hidden" aria-hidden />
        <Glyph icon={WarningCircleFill} size="sm" className="mt-0.5 hidden shrink-0 redesign:block" />
        <span>{copy.text ?? t(copy.key, copy.vars)}</span>
      </p>
      <div
        className={cn(
          "mt-1.5 grid gap-2",
          canRetry ? "max-w-[16rem] grid-cols-2" : "max-w-[8rem] grid-cols-1",
        )}
      >
        {canRetry && (
          <button
            type="button"
            tabIndex={tabIndex}
            disabled={!ready}
            onClick={onRetry}
            className={cn(
              FAILED_ACTION_TILE,
              "tabular-nums",
              // Retry is the way forward; Discard stays neutral.
              "redesign:bg-accent-soft redesign:text-on-accent-soft redesign:hover:bg-[color:color-mix(in_oklab,var(--color-accent-soft),var(--color-on-accent-soft)_10%)] redesign:hover:text-on-accent-soft",
            )}
          >
            {waitSeconds > 0
              ? t("chat.retryWait", { seconds: waitSeconds })
              : t("chat.retry")}
          </button>
        )}
        <button
          type="button"
          tabIndex={tabIndex}
          onClick={onDiscard}
          className={FAILED_ACTION_TILE}
        >
          {t("chat.discard")}
        </button>
      </div>
    </div>
  );
}

/**
 * An empty channel, said two ways.
 *
 * The owner alone in a room they just made needs "bring the crew", with the
 * invite one tap away. Everybody else needs "say oi". Neither needs markdown
 * syntax: the composer's format hint teaches that at the composer, once
 * (`feature-hint.tsx`, "composer format").
 */
function HistoryFailed({
  compact = false,
  onRetry,
}: {
  compact?: boolean;
  onRetry?: () => void;
}) {
  const { t } = useTranslation();
  const retry = onRetry ? (
    <Button
      type="button"
      variant="secondary"
      size={compact ? "sm" : undefined}
      className={compact ? undefined : "mt-3"}
      data-history-retry=""
      onClick={onRetry}
    >
      <RotateCw
        aria-hidden="true"
        className={compact ? "h-3.5 w-3.5" : "h-4 w-4"}
      />
      {t("chat.historyFailed.retry")}
    </Button>
  ) : null;

  if (compact) {
    return (
      <div
        data-history-failed=""
        className="flex flex-wrap items-center justify-center gap-3 px-4 pb-3"
      >
        <p role="alert" className="text-sm text-danger">
          {t("chat.historyFailed.inline")}
        </p>
        {retry}
      </div>
    );
  }

  return (
    <div
      data-history-failed=""
      className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-16 text-center"
    >
      <AlertCircle aria-hidden="true" className="h-6 w-6 text-danger" />
      <p
        role="alert"
        className="text-balance font-display text-xl font-bold text-paper"
      >
        {t("chat.historyFailed.title")}
      </p>
      <p className="max-w-xs text-pretty text-sm text-paper-muted">
        {t("chat.historyFailed.body")}
      </p>
      {retry}
    </div>
  );
}

function EmptyState({
  onCopyOwnerInvite,
}: {
  onCopyOwnerInvite?: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [state, setState] = useState<"idle" | "busy" | "copied" | "failed">("idle");
  const timer = useRef<number | null>(null);
  // The hint diet drops the button: the arrival banner above carries the
  // same "Copiar convite" and two of them a screen apart is the audit's
  // first-second finding. The line of text stays.
  useHintDiet();
  const inviteSpot = useInviteSpot("chat", Boolean(onCopyOwnerInvite));
  const showCopyButton = inviteSpot && !hintDietHides("ownerInviteButton");

  useEffect(
    () => () => {
      if (timer.current !== null) {
        window.clearTimeout(timer.current);
      }
    },
    [],
  );

  if (onCopyOwnerInvite) {
    const copy = async () => {
      if (state === "busy") {
        return;
      }
      setState("busy");
      try {
        await onCopyOwnerInvite();
        setState("copied");
      } catch {
        setState("failed");
      }
      if (timer.current !== null) {
        window.clearTimeout(timer.current);
      }
      timer.current = window.setTimeout(() => setState("idle"), 1600);
    };
    return (
      <EmptyStateView
        data-empty-owner=""
        icon={<Icon icon={UsersThree} size="lg" />}
        mascot="curious"
        title={t("chat.empty.owner.title")}
        body={
          state === "failed"
            ? t("chat.empty.owner.failed")
            : t("chat.empty.owner.body")
        }
        className="flex-1 justify-center gap-2 px-6 py-16"
        iconClassName="hidden redesign:flex"
        titleClassName="text-balance font-display text-xl font-bold text-text"
        bodyClassName="max-w-xs text-pretty text-sm text-text-tertiary"
        actions={showCopyButton ? (
          <Button
            // Secondary: the owner banner above carries the loud copy of this
            // same action, and two accent buttons a screen apart compete.
            variant="secondary"
            className="mt-3 redesign:mt-0"
            data-empty-copy-invite=""
            disabled={state === "busy"}
            onClick={() => void copy()}
          >
            {state === "copied" ? (
              <Check aria-hidden="true" className="animate-icon-swap h-4 w-4" />
            ) : (
              <Copy aria-hidden="true" className="h-4 w-4" />
            )}
            {state === "copied"
              ? t("chat.empty.owner.copied")
              : t("chat.empty.owner.copy")}
          </Button>
        ) : undefined}
      />
    );
  }

  return (
    <EmptyStateView
      icon={<Icon icon={ChatsCircle} size="lg" />}
      mascot="hello"
      title={t("chat.empty.title")}
      body={t("chat.empty.body")}
      className="flex-1 justify-center gap-2 px-6 py-16"
      iconClassName="hidden redesign:flex"
      titleClassName="text-balance font-display text-xl font-bold text-text"
      bodyClassName="max-w-xs text-pretty text-sm text-text-tertiary"
    />
  );
}

function TypingIndicator({
  users,
  authors,
  peopleElsewhere = false,
}: {
  users: TypingUser[];
  authors: ReadonlyMap<string, MessageAuthorInfo>;
  /** Under the redesign people typing show under the composer instead. */
  peopleElsewhere?: boolean;
}) {
  const { t } = useTranslation();
  const retro = useRetroLook();
  if (retro) {
    // Modo 2005: a status strip under the log that is always there, so the
    // log does not jump when somebody starts typing.
    return (
      <p className="retro-typing" aria-live="polite" data-retro-typing="">
        {users.length === 0
          ? null
          : users.length === 1
            ? t("retro.typing_one", { name: users[0]!.displayName })
            : t("retro.typing_other", { count: users.length })}
      </p>
    );
  }
  const bots = users.filter((user) => user.activity);
  const people = users.filter((user) => !user.activity);
  const names = people.map((user) => user.displayName);
  const label =
    names.length === 0
      ? ""
      : names.length === 1
        ? t("chat.typing_one", { name: names[0]! })
        : names.length === 2
          ? t("chat.typing_two", { name: names[0]!, other: names[1]! })
          : t("chat.typing_other", { count: names.length });

  // Both open and close their own height, so the log above slides rather
  // than jumps when somebody starts or stops typing.
  return (
    <>
    <Reveal show={people.length > 0 && !peopleElsewhere}>
    <p
      className="px-4 pb-1 text-xs text-paper-muted redesign:px-7 redesign:pb-1.5 redesign:text-text-secondary"
      aria-live="polite"
    >
      <span className="inline-flex items-center gap-1.5">
        <span className="flex gap-0.5">
          {[0, 1, 2].map((index) => (
            <span
              key={index}
              className="h-1 w-1 animate-bounce rounded-full bg-paper-muted redesign:h-1.5 redesign:w-1.5 redesign:bg-text-tertiary"
              style={{ animationDelay: `${index * 120}ms` }}
            />
          ))}
        </span>
        {label}…
      </span>
    </p>
    </Reveal>
    <Reveal show={bots.length > 0}>
      <BotActivityRows users={bots} authors={authors} />
    </Reveal>
    </>
  );
}

/** Translation keys for a bot's tools; anything else reads as "working". */
const BOT_ACTIVITY_KEYS: Record<string, MessageKey> = {
  list_channels: "chat.botActivity.list_channels",
  list_members: "chat.botActivity.list_members",
  create_channel: "chat.botActivity.create_channel",
  edit_channel: "chat.botActivity.edit_channel",
  move_channel: "chat.botActivity.move_channel",
  delete_channel: "chat.botActivity.delete_channel",
  post_message: "chat.botActivity.post_message",
  pin_message: "chat.botActivity.pin_message",
  create_thread: "chat.botActivity.create_thread",
  create_forum_post: "chat.botActivity.create_forum_post",
  create_bau_post: "chat.botActivity.create_bau_post",
  delete_message: "chat.botActivity.delete_message",
  timeout_member: "chat.botActivity.timeout_member",
  kick_member: "chat.botActivity.kick_member",
  ban_member: "chat.botActivity.ban_member",
  read_channel: "chat.botActivity.read_channel",
  list_bans: "chat.botActivity.list_bans",
  create_invite: "chat.botActivity.create_invite",
  remove_timeout: "chat.botActivity.remove_timeout",
  unban_member: "chat.botActivity.unban_member",
  ask_member: "chat.botActivity.ask_member",
  list_forum_posts: "chat.botActivity.list_forum_posts",
  reply_forum_post: "chat.botActivity.reply_forum_post",
  create_poll: "chat.botActivity.create_poll",
  read_poll: "chat.botActivity.read_poll",
  search_messages: "chat.botActivity.search_messages",
  catch_up: "chat.botActivity.catch_up",
  create_reminder: "chat.botActivity.create_reminder",
  list_reminders: "chat.botActivity.list_reminders",
  cancel_reminder: "chat.botActivity.cancel_reminder",
  vote_poll: "chat.botActivity.vote_poll",
};

/**
 * A server bot at work, in place of "typing": what it is doing right now, with
 * a shimmer while it runs. Driven by the `activity` on its typing frames.
 */
/** Past this a bot's thinking says so, so a slow answer does not read as a hang. */
const BOT_SLOW_MS = 15_000;

/**
 * A server bot at work, drawn as the start of its reply: its face (focused on
 * a tool, curious while it thinks), its name with BOT and BETA, and what it is
 * doing now. Replaced by the message itself when it posts.
 */
function BotActivityRows({
  users,
  authors,
}: {
  users: TypingUser[];
  authors: ReadonlyMap<string, MessageAuthorInfo>;
}) {
  const { t } = useTranslation();
  const started = useRef(new Map<string, number>());
  const [, tick] = useState(0);
  const now = Date.now();
  for (const user of users) {
    if (!started.current.has(user.userId)) started.current.set(user.userId, now);
  }
  for (const id of [...started.current.keys()]) {
    if (!users.some((user) => user.userId === id)) started.current.delete(id);
  }
  useEffect(() => {
    if (users.length === 0) return;
    const timer = setTimeout(() => tick((n) => n + 1), 1000);
    return () => clearTimeout(timer);
  });
  return (
    <div className="flex flex-col gap-2 px-4 pb-2 pt-1" aria-live="polite">
      {users.map((user) => {
        const tool = user.activity?.tool ?? null;
        const slow = tool === null && now - (started.current.get(user.userId) ?? now) > BOT_SLOW_MS;
        const key =
          tool === null
            ? slow
              ? "chat.botActivity.stillThinking"
              : "chat.botActivity.thinkingPill"
            : (BOT_ACTIVITY_KEYS[tool] ?? "chat.botActivity.working");
        const avatarUrl = authors.get(user.userId)?.avatarUrl ?? null;
        return (
          <div key={user.userId} className="flex items-center gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full ring-2 ring-[var(--color-accent-soft)]">
              <UserAvatar
                name={user.displayName}
                avatarUrl={avatarUrl}
                className="h-8 w-8"
                rounded="full"
                fallbackClassName="bg-ink-3 text-xs"
                botFace={tool === null ? "oi" : "focado"}
              />
            </span>
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 text-sm font-bold text-text">
                {user.displayName}
                <ServerBotTags />
              </p>
              {/* Keyed by what it says: a new step fades in over the last. */}
              {tool === null ? (
                <p key={key} className="chat-swap-in text-sm text-text-secondary">
                  <span className="bot-shimmer">{t(key, { name: user.displayName })}</span>
                  {slow && <span className="block text-xs text-text-tertiary">{t("chat.botActivity.slowHint")}</span>}
                </p>
              ) : (
                <span
                  key={key}
                  className="chat-swap-in mt-0.5 inline-flex items-center gap-1.5 rounded-full bg-surface-2 px-2.5 py-1 text-sm text-text-secondary"
                >
                  <Spinner className="h-3.5 w-3.5 shrink-0 motion-safe:animate-spin" />
                  <span className="bot-shimmer">{t(key, { name: user.displayName })}</span>
                </span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/**
 * What a screen reader gets for one message, as a single accessible name on
 * its row: who, when, whether it answers something else, the content itself,
 * and anything else a sighted reader would pick up from the layout around it
 * — attachments, edited, pinned, reactions and whether the reader already
 * left one. One label read as one sentence, rather than the wall of
 * undifferentiated text a screen reader gets from walking five sibling
 * elements with no relationship declared between them.
 *
 * The body text is included even though it is also present as ordinary DOM
 * text: `aria-label` on the row is what gets read the moment the roving tab
 * stop lands here, and forcing a switch to browse-mode just to hear what the
 * message says would defeat the point of making it a single tab stop.
 */
function buildMessageAriaLabel(
  message: ChatMessage,
  isMine: boolean,
  gifMedia: GifMedia | null,
  currentUserId: string | null,
  mentionsYou: boolean,
): string {
  const parts: string[] = [];
  const who = isMine ? translateMessage("chat.you") : message.authorName;
  parts.push(
    `${who}${message.isWebhook ? translateMessage("chat.viaWebhook") : ""}, ${formatFullTimestamp(message.createdAt)}`,
  );

  if (message.replyTo) {
    parts.push(
      message.replyTo.deleted
        ? translateMessage("chat.replyDeleted")
        : translateMessage("chat.replyTo", {
            name: message.replyTo.authorName ?? "",
            excerpt: message.replyTo.excerpt ?? "",
          }),
    );
  }

  if (message.pending) {
    parts.push(
      translateMessage(message.queued ? "chat.queuedOffline" : "chat.sending"),
    );
  } else if (message.failed) {
    const copy = failedSendCopy(message);
    parts.push(translateMessage(copy.key, copy.vars));
  }

  const attachmentCount = message.attachments?.length ?? 0;
  if (gifMedia) {
    parts.push(translateMessage("chat.gifAlt", { alt: gifMedia.alt }));
  } else if (message.body) {
    parts.push(message.body);
  } else if (
    attachmentCount === 0 &&
    message.webhookEmbeds.length === 0
  ) {
    parts.push(translateMessage("chat.attachmentUnavailable"));
  }

  if (attachmentCount > 0) {
    parts.push(
      translateMessage("chat.attachments", { count: attachmentCount }),
    );
  }

  if (mentionsYou) {
    parts.push(translateMessage("chat.mentionsYou"));
  }

  if (message.editedAt) {
    parts.push(translateMessage("chat.edited"));
  }
  if (message.pinnedAt) {
    parts.push(translateMessage("chat.pinned"));
  }
  if (message.thread) {
    parts.push(
      translateMessage("chat.hasThread", {
        name: message.thread.name,
        count: message.thread.replyCount,
      }),
    );
  }

  const reactions = message.reactions ?? [];
  if (reactions.length > 0) {
    const summary = reactions
      .map((r) => {
        const who =
          formatReactionWho(
            r.users,
            r.count,
            currentUserId,
            translateMessage,
          ) ||
          `${r.count}${r.me ? translateMessage("chat.youReacted") : ""}`;
        return `${r.emoji} ${who}`;
      })
      .join("; ");
    parts.push(translateMessage("chat.reactionsSummary", { summary }));
  }

  return parts.join(". ");
}

interface MessageRowProps {
  row: Row;
  currentUserId: string | null;
  currentUsername: string | null;
  serverId: string | null;
  channelId: string | null;
  canModerate: boolean;
  /** True while this message is behind the blocked curtain. */
  isBlocked: boolean;
  /** Its place in a run of curtained messages (redesign only). */
  blockedRun?: BlockedRun;
  /** See `MessageListProps.moderation`. */
  moderation?: ProfileModerationContext | null;
  onModerate?: (
    action: ProfileModerationAction,
    subject: ModerationSubject,
    deleteMessageId?: string,
  ) => void;
  onReveal: () => void;
  isFlashing: boolean;
  registerRow: (messageId: string, node: HTMLElement | null) => void;
  onJumpToMessage: (messageId: string) => void;
  onReply?: () => void;
  isPickerOpen: boolean;
  isEditing: boolean;
  onOpenPicker: () => void;
  onClosePicker: () => void;
  onStartEdit: () => void;
  onCancelEdit: () => void;
  onSubmitEdit: (body: string) => Promise<void>;
  onDelete?: () => void;
  /** Select mode is on for the whole log. */
  selecting: boolean;
  /** This row is in the pending bulk-delete set. */
  selected: boolean;
  /** Toggle this row. `extend` is a Shift-click: take the range from the anchor. */
  onToggleSelect?: (extend: boolean) => void;
  /** Turn select mode on with this row already picked. Absent when the reader
   * cannot bulk delete, or when the mode is already on. */
  onStartSelect?: () => void;
  onPin?: () => void;
  onUnpin?: () => void;
  onReport?: () => void;
  onToggleReaction: (messageId: string, emoji: string) => void;
  onVotePoll?: (messageId: string, optionId: string) => void;
  onClosePoll?: (messageId: string) => void;
  onRetry: () => void;
  onDiscard: () => void;
  // --- threads ---
  /** Undefined when threads make no sense here (thread panel, conversations). */
  onStartThread?: () => void;
  /** Undefined until the message actually has a thread. */
  onOpenThread?: () => void;
  isThreadOpen: boolean;
  threadUnread: boolean;
  showLinkEmbeds: boolean;
  /** Whether this row is the one roving tab stop for the whole log. */
  isActive: boolean;
  /** Claims the roving tab stop — on click, or on receiving focus any other way. */
  onFocusRow: () => void;
  /** Arrow/Home/End at the log level; a no-op for keys it does not own. */
  onNavigate: (event: React.KeyboardEvent<HTMLElement>, messageId: string) => void;
  /** The native `contextmenu` event fired — by right-click, long-press, or the
   * keyboard Menu key / Shift+F10 once the row is focusable. */
  onMenuOpenRow: () => void;
  /** The menu closed. `refocus` is false for actions that already send focus
   * somewhere more useful (reply, edit, add-reaction all move it themselves). */
  onMenuClose: (refocus: boolean) => void;
  authors: ReadonlyMap<string, MessageAuthorInfo>;
  authorsComplete: boolean;
  roles: readonly MessageRoleColor[];
  unreadHeld: boolean;
  onForward?: () => void;
  onMarkUnread?: () => void;
  onMarkRead?: () => void;
  showUnreadDivider?: boolean;
  unreadDividerRef?: Ref<HTMLDivElement>;
  /**
   * The first reply under a forum post's opening message: something is drawn
   * between them (the Solução card, "N RESPOSTAS"), so this row opens its own
   * block even when the author wrote the opening message too.
   */
  afterForumOpening?: boolean;
  /** This ping sits against the previous row's wash. */
  mentionJoinTop?: boolean;
  /** This ping sits against the next row's wash. */
  mentionJoinBottom?: boolean;
  /** See `MessageListProps.variant`. */
  stream?: boolean;
  /** Every other stream row gets a faint wash, Twitch's alternating background. */
  zebra?: boolean;
  streamBadges?: { hostUserId: string; cohostIds: ReadonlySet<string> } | null;
  /** A forum post: this row's author opened it. */
  forumOp?: boolean;
  /** A forum post: this row is the accepted answer. */
  forumAnswer?: boolean;
  /** A forum post: mark (or unmark) this reply as the answer. */
  onToggleAnswer?: () => void;
  /**
   * The list is windowed (`message_list_windowing`): the row builds what only
   * a pointer or the keyboard needs, the hover toolbar and its tooltips and
   * the delete confirmation, when it is first needed rather than up front, and
   * is laid out in full instead of `content-visibility` (the window already
   * keeps off-screen rows out of the DOM).
   */
  windowed?: boolean;
  /** This row's place in the loaded transcript, for `aria-posinset`. */
  posInSet?: number;
}

const MessageRow = memo(function MessageRow({
  row,
  currentUserId,
  currentUsername,
  serverId,
  channelId,
  canModerate,
  isBlocked,
  blockedRun,
  moderation = null,
  onModerate,
  onReveal,
  isFlashing,
  registerRow,
  onJumpToMessage,
  onReply,
  isPickerOpen,
  isEditing,
  onOpenPicker,
  onClosePicker,
  onStartEdit,
  onCancelEdit,
  onSubmitEdit,
  onDelete,
  selecting,
  selected,
  onToggleSelect,
  onStartSelect,
  onPin,
  onUnpin,
  onReport,
  onToggleReaction,
  onVotePoll,
  onClosePoll,
  onRetry,
  onDiscard,
  onStartThread,
  onOpenThread,
  isThreadOpen,
  threadUnread,
  showLinkEmbeds,
  isActive,
  onFocusRow,
  onNavigate,
  onMenuOpenRow,
  onMenuClose,
  authors,
  authorsComplete,
  roles,
  unreadHeld,
  onForward,
  onMarkUnread,
  onMarkRead,
  showUnreadDivider = false,
  unreadDividerRef,
  afterForumOpening = false,
  mentionJoinTop = false,
  mentionJoinBottom = false,
  stream = false,
  streamBadges = null,
  zebra = false,
  forumOp = false,
  forumAnswer = false,
  onToggleAnswer,
  windowed = false,
  posInSet,
}: MessageRowProps) {
  const { t, locale } = useTranslation();
  const openProfile = useProfilePopover();
  const compact = useChatDisplay().display.density === "compact";
  const redesign = useRedesign();
  const { message, dayLabel } = row;
  // The first unread message opens a block even when the same person also
  // wrote the message above the "Novas" line: the divider is where the reader
  // starts, and a headerless row right under it reads as nobody's.
  const startsGroup = row.startsGroup || showUnreadDivider || afterForumOpening;
  // A Baú post pasted here is drawn as a card. The server decides whether this
  // reader may see it; until it answers (and if it refuses) the link stays.
  const bauSelection = useMemo(
    () =>
      // A forward's fallback body carries the source's own URL: the forward
      // card is the one card, never a second Baú card beside it.
      message.forward
        ? null
        : selectBauCardLink(
            message.body,
            typeof window === "undefined" ? null : window.location.origin,
          ),
    [message.body, message.forward],
  );
  const bauState = useBauCard(bauSelection?.link ?? null, locale, currentUserId);
  // While the card is (about to be) there, the pasted URL is not repeated
  // above it: what is left is the sender's own words, or nothing.
  const bauCardShown =
    bauSelection !== null &&
    (bauState.status === "ok" || bauState.status === "loading");
  const shownBody = message.forward
    ? forwardCommentOf(message)
    : bauSelection && bauCardShown
      ? stripBauLink(message.body, bauSelection.link)
      : message.body;
  // A Jam song pasted here is drawn as a card the same way, for a viewer the server lets
  // read the song; anybody else keeps the link. One card per message: the Baú's comes first.
  const jamSelection = useMemo(
    () =>
      message.forward || bauSelection
        ? null
        : selectJamCardLink(
            message.body,
            typeof window === "undefined" ? null : window.location.origin,
          ),
    [message.body, message.forward, bauSelection],
  );
  const { state: jamState, observe: observeJamCard } = useJamCard(jamSelection?.link ?? null, currentUserId);
  const jamCardShown =
    jamSelection !== null &&
    (jamState.status === "ok" || jamState.status === "loading");
  const bodyWithoutCard =
    jamSelection && jamCardShown
      ? stripJamLink(shownBody, jamSelection.link)
      : shownBody;
  const hideBodyForBauCard = bodyWithoutCard === "";
  const authorInfo = authors.get(message.authorId);
  // A server bot's avatar is its Breu face URL, which nobody else's can be.
  const serverBot = parseBotFaceAvatar(message.authorAvatarUrl) !== null;
  // A bot's reply that just arrived lands with a hop; one already there is still.
  const [freshBotReply] = useState(
    () => serverBot && Date.now() - new Date(message.createdAt).getTime() < 10_000,
  );
  // Any message that just arrived rises in; history, a channel opened on old
  // messages, and a row that remounts later are drawn still. Read once per
  // mount, so the optimistic copy turning into the real one does not replay it.
  const [arrived] = useState(() => Date.now() - new Date(message.createdAt).getTime() < 8_000);
  // A server bot's action card replaces its plain-text copy in the body. Only
  // for a bot author: the field is server-written, and this keeps it that way
  // on screen too.
  const botCard = message.botCard && authorInfo?.isCharacter ? message.botCard : null;
  // Not in a loaded roster and still not in a fresh read of it (the caller
  // folds that into `authorsComplete`): the author left, was removed or was
  // banned. Webhooks and AutoMod were never members, so they are never "gone".
  // A server bot is drawn as "removido" by its own tags instead.
  const authorGone =
    authorsComplete && !authorInfo && !message.isWebhook && !message.isAutomod;
  const mentionsYou = messageMentionsYou(
    message,
    currentUsername,
    currentUserId,
  );
  const moreRef = useRef<HTMLDivElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  // Above the button when the transcript would clip it below (the last
  // reply, right over the composer). Measured before paint, so it never
  // flashes in the wrong place.
  const [moreUp, setMoreUp] = useState(false);
  /** Under the redesign the menu is as tall as the room it has. */
  const [moreMax, setMoreMax] = useState<number | null>(null);
  useLayoutEffect(() => {
    const anchor = moreRef.current;
    const menu = moreMenuRef.current;
    if (!moreOpen || !anchor || !menu) {
      setMoreUp(false);
      setMoreMax(null);
      return;
    }
    // Its whole height, not the height a cap left it.
    const up = shouldOpenUp(anchor, redesign ? menu.scrollHeight : menu.offsetHeight);
    setMoreUp(up);
    setMoreMax(redesign ? Math.max(MORE_MENU_MIN_PX, menuRoom(anchor, up)) : null);
  }, [moreOpen, redesign]);
  useEffect(() => {
    if (!moreOpen) {
      return;
    }
    function onPointerDown(event: PointerEvent) {
      if (moreRef.current?.contains(event.target as Node)) {
        return;
      }
      setMoreOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setMoreOpen(false);
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [moreOpen]);
  // A body that is nothing but a GIF link is media, not prose — the URL is the
  // message, so it renders instead of the text rather than beside it.
  const gifMedia = useMemo(() => gifMessageMedia(message.body), [message.body]);
  const attachments = message.attachments ?? [];
  const isMine = message.authorId === currentUserId;
  const isReal = !message.pending && !message.failed;
  const canDelete = isReal && !!onDelete && (isMine || canModerate);
  const canReply = isReal && !!onReply;
  // The lightbox's Ver no canal: back to this row, with the jump's flash.
  const viewInChannel = useCallback(() => onJumpToMessage(message.id), [onJumpToMessage, message.id]);
  const isMessagePinned = Boolean(message.pinnedAt);
  // -1 outside the active row so Tab costs one stop per log, not one per
  // control on every message — see `isActive` on MessageRowProps.
  const controlTabIndex = isActive ? 0 : -1;
  const ariaLabel = useMemo(
    () =>
      buildMessageAriaLabel(
        message,
        isMine,
        gifMedia,
        currentUserId,
        mentionsYou,
      ),
    [message, isMine, gifMedia, currentUserId, mentionsYou],
  );
  // Mirrors the server's own gate: a conversation has no moderators, so
  // `serverId` being null means anyone already in it — proven just by being
  // able to see this row — may pin or unpin. A server channel needs the same
  // permission as every other moderation action, matching Discord's "Manage
  // Messages" rather than letting an author pin their own post unilaterally.
  const canPin =
    isReal && (serverId ? canModerate : true) && (onPin || onUnpin);
  const canReport = isReal && !isMine && !!onReport;
  const roleColor = message.isWebhook
    ? null
    : highestRoleColor(authorInfo?.roleIds, roles);
  // Stream chat: everybody has a colour, role colour first. The hashed one
  // is a hue on a CSS variable; the colour itself is the `--stream-name`
  // token, so no literal lives here.
  const hashedName = stream && !roleColor && !message.isWebhook;
  const streamHueStyle: CSSProperties | undefined = hashedName
    ? ({ "--stream-name-hue": String(streamNameHue(message.authorId)) } as CSSProperties)
    : undefined;
  const nameStyle: CSSProperties | undefined = roleColor
    ? ({ color: roleColor, "--role-color": roleColor } as CSSProperties)
    : hashedName
      ? { color: "var(--stream-name)" }
      : undefined;
  const partyBadge = streamBadges
    ? streamBadges.hostUserId === message.authorId
      ? "host"
      : streamBadges.cohostIds.has(message.authorId)
        ? "cohost"
        : null
    : null;
  // THE STREAM ROW'S AUTHOR, once, for every kind of message. Inline before
  // the words when there are words; its own line above an attachment, a
  // GIF, a poll or a chance card, which used to render with no name at all
  // in stream mode (the avatar and the header are both gone there).
  //
  // The hashed colour is declared ON THIS SPAN: a custom property resolves
  // its var() on the element that declares it, so `--stream-name` on :root
  // computed once with the fallback hue and every name came out the same
  // blue. `[data-stream-name]` in index.css declares it here, where the hue
  // is set, and the button reads it.
  const streamAuthor = stream ? (
    <span
      className="mr-1 inline-flex items-baseline gap-1 align-baseline"
      data-stream-name=""
      style={streamHueStyle}
    >
      {/* One badge, not two: the party's badge says the thing that matters
          in this room, and the host is usually the owner as well, so the
          rank crown would sit right beside it. */}
      {partyBadge === "host" ? (
        <Crown
          className="h-3 w-3 shrink-0 self-center text-accent"
          aria-label={t("chat.stream.host")}
        />
      ) : partyBadge === "cohost" ? (
        <Star
          className="h-3 w-3 shrink-0 self-center text-accent"
          aria-label={t("chat.stream.cohost")}
        />
      ) : (
        <RankMarks
          marks={identityMarks({
            rank: authorInfo?.rank,
            isWebhook: message.isWebhook,
            isCharacter: authorInfo?.isCharacter,
            ...rankBadges(authorInfo?.roleIds, roles),
          })}
        />
      )}
      <span className="inline-flex items-baseline">
        <AuthorButton
          message={message}
          author={authorInfo}
          tabIndex={controlTabIndex}
          onOpenProfile={openProfile}
          className="rounded font-bold"
          style={nameStyle}
        >
          {message.authorName}
        </AuthorButton>
        <span className="text-paper-muted">:</span>
      </span>
    </span>
  ) : null;

  const [deleteOpen, setDeleteOpen] = useState(false);
  // The confirmation is a Radix dialog and most rows never open one: windowed,
  // it is mounted the first time it is asked for and kept so it can animate out.
  const [deleteMounted, setDeleteMounted] = useState(false);
  // The hover toolbar is six tooltips, a popper anchor each, and a presence:
  // windowed, it is built on the first pointer or focus on the row, not for
  // every row of a long transcript up front. CSS still shows and hides it.
  const [toolbarArmed, setToolbarArmed] = useState(false);
  const toolbarBuilt = !windowed || toolbarArmed || moreOpen;
  const armToolbar =
    windowed && !toolbarArmed ? () => setToolbarArmed(true) : undefined;
  const rowContentVisibility = windowed ? undefined : ROW_CONTENT_VISIBILITY;

  function confirmDelete() {
    setDeleteMounted(true);
    setDeleteOpen(true);
  }

  /**
   * Wraps a menu item's action so the row also learns the menu just closed.
   * `refocus` is only for actions with nowhere else for focus to go —
   * reply, edit, and add-reaction each already move it themselves (into the
   * composer, the edit textarea, and the emoji panel respectively), so
   * sending focus back to the row right after would just fight them.
   */
  function selectAndClose(action: (() => void) | undefined, refocus: boolean) {
    return () => {
      action?.();
      onMenuClose(refocus);
    };
  }

  // Drag right to reply, on a phone under the redesign.
  // A narrow phone, the width the menu and the sheets turn into sheets at.
  const phone = useMediaQuery(BELOW_SM_QUERY, false);
  const swipe = useSwipeToReply(
    redesign && phone && canReply && !selecting && !stream,
    onReply,
  );

  if (isBlocked && blockedRun && !blockedRun.lead) {
    // The rest of a run: registered so a permalink or reply lands, drawn as
    // nothing because the run's first line already counts it.
    return (
      <article
        ref={(node) => {
          registerRow(message.id, node);
        }}
        tabIndex={-1}
        aria-hidden
        className="h-0 overflow-hidden"
      />
    );
  }

  if (isBlocked) {
    return (
      <>
        {dayLabel && <DaySeparator label={dayLabel} />}
        {/* Still a registered row, so a permalink or a reply pointing at it
            lands somewhere instead of reporting the message as gone. Nothing of
            its content is rendered until asked for — not the body, not the
            attachments, not the author's avatar. */}
        <article
          ref={(node) => {
            registerRow(message.id, node);
          }}
          tabIndex={isActive ? 0 : -1}
          aria-label={t("chat.blocked")}
          onFocus={() => {
            armToolbar?.();
            onFocusRow();
          }}
          onPointerEnter={armToolbar}
          aria-posinset={posInSet}
          aria-setsize={posInSet === undefined ? undefined : -1}
          onKeyDown={(event) => onNavigate(event, message.id)}
          className={cn(
            "group mt-1 flex items-center gap-2 rounded-md px-5 py-1 text-xs text-paper-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-signal/60",
            MESSAGE_ROW_REDESIGN,
            "redesign:text-text-tertiary redesign:focus-visible:ring-accent",
          )}
          style={rowContentVisibility}
        >
          <Glyph icon={EyeSlash} kind="symbol" size="sm" className="hidden shrink-0 redesign:block" />
          {blockedRun ? (
            <span>{t("chat.blockedRun", { count: blockedRun.ids.length })}</span>
          ) : (
            <span className="italic">{t("chat.blocked")}</span>
          )}
          <button
            type="button"
            tabIndex={controlTabIndex}
            onClick={onReveal}
            className="underline underline-offset-2 hover:text-paper redesign:font-medium redesign:text-text-secondary redesign:hover:text-text"
          >
            {t("chat.showBlocked")}
          </button>
        </article>
      </>
    );
  }

  const reactions = message.reactions ?? [];

  // --- threads --- one item, whichever half applies: a message with a thread
  // opens it, a message without one starts it. Neither is offered where the
  // handlers were not passed (the thread panel itself, conversations).
  const threadAction =
    isReal && message.thread && onOpenThread
      ? {
          id: "open-thread",
          label: t("thread.open"),
          icon: MessageSquareText,
          onSelect: onOpenThread,
        }
      : isReal && !message.thread && onStartThread
        ? {
            id: "start-thread",
            label: t("thread.start"),
            icon: MessageSquarePlus,
            onSelect: onStartThread,
          }
        : null;

  const items: ContextMenuItemDef[] = [
    ...(canReply
      ? [
          {
            id: "reply",
            label: t("chat.reply"),
            icon: Reply,
            onSelect: selectAndClose(onReply, false),
          },
        ]
      : []),
    ...(threadAction
      ? [
          {
            id: threadAction.id,
            label: threadAction.label,
            icon: threadAction.icon,
            // Focus moves into the panel the action opens, so no refocus.
            onSelect: selectAndClose(threadAction.onSelect, false),
          },
        ]
      : []),
    ...(onToggleAnswer && isReal
      ? [
          {
            id: "forum-answer",
            label: forumAnswer
              ? t("forum.solution.unmark")
              : t("forum.solution.mark"),
            icon: CircleCheck,
            onSelect: selectAndClose(onToggleAnswer, true),
          },
        ]
      : []),
    ...(canReply || threadAction || (onToggleAnswer && isReal)
      ? [{ id: "sep-reply", label: "", separator: true }]
      : []),
    {
      id: "copy-text",
      label: t("chat.copyText"),
      icon: Copy,
      onSelect: selectAndClose(
        () => void navigator.clipboard.writeText(message.body),
        true,
      ),
    },
    {
      id: "copy-id",
      label: t("chat.copyId"),
      icon: Hash,
      onSelect: selectAndClose(
        () => void navigator.clipboard.writeText(message.id),
        true,
      ),
    },
    ...(serverId && isReal
      ? [
          {
            id: "copy-link",
            label: t("chat.copyLink"),
            icon: Link,
            onSelect: selectAndClose(() => {
              const link = `${window.location.origin}${messageRoutePath(
                serverId,
                channelId ?? message.channelId,
                message.id,
              )}`;
              void navigator.clipboard.writeText(link);
            }, true),
          },
        ]
      : []),
    ...(isReal && onForward
      ? [
          {
            id: "forward",
            label: t("chat.forward"),
            icon: Forward,
            onSelect: selectAndClose(onForward, false),
          },
        ]
      : []),
    ...(isReal && (unreadHeld ? onMarkRead : onMarkUnread)
      ? [
          {
            id: unreadHeld ? "mark-read" : "mark-unread",
            label: unreadHeld ? t("chat.markRead") : t("chat.markUnread"),
            icon: unreadHeld ? MailOpen : Mail,
            onSelect: selectAndClose(
              unreadHeld ? onMarkRead : onMarkUnread,
              true,
            ),
          },
        ]
      : []),
    ...(isMine && isReal
      ? [
          { id: "sep-edit", label: "", separator: true },
          {
            id: "edit",
            label: t("chat.edit"),
            icon: Pencil,
            onSelect: selectAndClose(onStartEdit, false),
          },
        ]
      : []),
    ...(canPin
      ? [
          {
            id: "pin",
            label: isMessagePinned ? t("chat.unpin") : t("chat.pin"),
            icon: isMessagePinned ? PinOff : Pin,
            onSelect: selectAndClose(
              isMessagePinned ? onUnpin : onPin,
              true,
            ),
          },
        ]
      : []),
    ...(canDelete
      ? [
          {
            id: "delete",
            label: t("chat.delete"),
            icon: Trash2,
            danger: true,
            onSelect: selectAndClose(confirmDelete, true),
          },
        ]
      : []),
    // Not marked `danger`: turning select mode on deletes nothing. The
    // destructive step is the bar's button and the confirm behind it.
    ...(isReal && onStartSelect
      ? [
          {
            id: "select",
            label: t("chat.bulk.select"),
            icon: ListChecks,
            onSelect: selectAndClose(onStartSelect, false),
          },
        ]
      : []),
    // Reporting your own message is meaningless, and a message that has not
    // been accepted by the server yet has no id to report.
    ...(canReport
      ? [
          {
            id: "report",
            label: t("chat.report"),
            icon: Flag,
            danger: true,
            onSelect: selectAndClose(onReport, false),
          },
        ]
      : []),
  ];

  // Under the redesign the menu also carries the staff block and is
  // regrouped (lib/message-menu-order.ts): on desktop the copy rows fold into
  // one "Copiar" row with a submenu, on the phone sheet they stay flat.
  // Bloquear lives on the author's profile card. The toggle off keeps `items`.
  const subject: ModerationSubject = { id: message.authorId, displayName: message.authorName };
  const canActOnAuthor = isReal && !isMine && !stream && !message.isWebhook && !message.isAutomod;
  const staffRungs = redesign && canActOnAuthor && onModerate
    ? moderationActions(message.authorId, currentUserId, moderation)
    : [];
  const menuItems: ContextMenuItemDef[] = redesign
    ? orderMessageMenu(
        [
          ...items,
          ...staffRungs.map((rung) => {
            // On a message the ban also takes the message with it, when the
            // reader may delete it (the canvas's "Apagar e banir").
            const deleteAndBan = rung === "ban" && canDelete;
            return {
              id: `mod-${rung}`,
              label: staffRungLabel(rung, subject.displayName, deleteAndBan, t),
              icon: MESSAGE_MODERATION_ICON[rung],
              danger: moderationNeedsConfirmation(rung),
              onSelect: selectAndClose(
                () => onModerate?.(rung, subject, deleteAndBan ? message.id : undefined),
                false,
              ),
            };
          }),
        ].map(withMenuGlyph),
        isMine,
        t("chat.menu.staff"),
        phone
          ? {}
          : { nestCopy: { label: t("common.copy"), icon: Copy, glyph: PhCopy, glyphKind: "symbol" } },
      )
    : items;

  /**
   * The quick reactions, as a STRIP rather than as menu items.
   *
   * They used to be appended to `items` above, one `ContextMenuItemDef` per
   * emoji — and a menu item is a full-width row, so eight of them rendered as a
   * tall column of single emoji under an "Add reaction" heading. They are not
   * commands in a list; they are one control with eight cells, which is why
   * they now go through the menu's own `reactions` prop and get laid out in a
   * row at the top (see `ui/context-menu.tsx`).
   *
   * `label` still carries reaction state: a screen reader has no other way to
   * learn "you already reacted with this one" short of leaving the menu and
   * cross-referencing the reaction bar.
   */
  const quickReactions = isReal && !stream
    ? QUICK_REACTIONS.map((emoji) => {
        const mine = reactions.some((r) => r.emoji === emoji && r.me);
        return {
          emoji,
          label: mine ? t("chat.removeReaction", { emoji }) : undefined,
          active: mine,
          onSelect: selectAndClose(
            () => onToggleReaction(message.id, emoji),
            true,
          ),
        };
      })
    : undefined;

  return (
    <>
      {dayLabel && <DaySeparator label={dayLabel} />}
      {showUnreadDivider && (
        <UnreadSeparator
          dividerRef={unreadDividerRef}
          label={t("chat.unread.new")}
        />
      )}

      <ContextMenu
        items={menuItems}
        reactions={quickReactions}
        reactionsLabel={t("reactions.quick")}
        onMoreReactions={
          isReal && !stream ? selectAndClose(onOpenPicker, false) : undefined
        }
        moreReactionsLabel={t("reactions.more")}
        sheetOnPhone
        // The message the sheet acts on, at its top: the sheet covers the
        // row itself. Name and up to two lines, the pins panel's excerpt so
        // a message with only an image still says which file.
        sheetHeader={
          redesign && phone ? (
            <div data-held-message="" className="min-w-0">
              <p className="truncate text-sm font-semibold text-text">{message.authorName}</p>
              <p className="line-clamp-2 break-words text-sm text-text-secondary">
                {describeMessageForMenu(message, t)}
              </p>
            </div>
          ) : undefined
        }
        // While picking a set, the row's one job is to be picked. A menu
        // offering Reply and Edit over a checkbox is two interactions
        // competing for the same click.
        disabled={selecting}
      >
        <article
          ref={(node) => {
            registerRow(message.id, node);
          }}
          tabIndex={isActive ? 0 : -1}
          aria-label={ariaLabel}
          onFocus={() => {
            armToolbar?.();
            onFocusRow();
          }}
          onPointerEnter={armToolbar}
          aria-posinset={posInSet}
          aria-setsize={posInSet === undefined ? undefined : -1}
          onKeyDown={(event) => onNavigate(event, message.id)}
          // Merges with the handler Radix's Trigger already attaches (see
          // context-menu.tsx): this only records which row a keyboard-opened
          // menu belongs to, for the Escape-refocus effects above. It does
          // not open or block anything Radix already does on right-click,
          // long-press, or the native contextmenu event a focused element
          // gets from the keyboard Menu key / Shift+F10.
          onContextMenu={onMenuOpenRow}
          data-message-stream={stream ? "" : undefined}
          // Hooks for Modo 2005's "Fulano diz:" rows (`components/retro/retro.css`).
          data-own={isMine ? "" : undefined}
          data-group-start={startsGroup ? "" : undefined}
          className={cn(
            "group relative flex items-start gap-0 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-signal/60",
            arrived && "chat-msg-in",
            stream ? "px-3" : "px-5",
            zebra && "bg-surface-1/60",
            stream ? "py-0.5" : startsGroup ? "mt-[var(--chat-group-gap)] pt-1" : "pt-px",
            mentionJoinTop ? "pt-0" : null,
            stream ? null : mentionJoinBottom ? "pb-0" : startsGroup ? "pb-1" : "pb-px",
            mentionsYou && !isFlashing
              ? mentionRowRadius(mentionJoinTop, mentionJoinBottom)
              : null,
            message.pending && "opacity-60 redesign:opacity-70",
            "redesign:transition-opacity redesign:duration-100",
            isFlashing && "bg-accent/15 ring-1 ring-accent/50",
            mentionsYou && !isFlashing && "pqp-message-mention",
            !mentionsYou && !isFlashing && !selecting && "hover:bg-ink-3/40",
            selecting && "rounded-md",
            selecting && !selected && "hover:bg-ink-3/40",
            selected && "bg-danger/15 ring-1 ring-danger/50",
            forumAnswer && "shadow-[inset_3px_0_0_var(--color-success)]",
            !stream && MESSAGE_ROW_REDESIGN,
            // After the row's corner, so a mention's joins keep theirs.
            mentionsYou && !isFlashing && !stream
              ? mentionRowRadius(mentionJoinTop, mentionJoinBottom)
              : null,
            "redesign:focus-visible:ring-accent",
            !mentionsYou && !isFlashing && !selecting &&
              "redesign:hover:bg-[color:var(--message-hover)] redesign:hover:[--avatar-dot-ring:var(--message-hover-solid)]",
            selecting && !selected && "redesign:hover:bg-[color:var(--message-hover)]",
          )}
          data-forum-answer={forumAnswer ? "" : undefined}
          data-message-flash={isFlashing ? "" : undefined}
          {...swipe}
        >
          {"data-swipe-reply" in swipe && (
            <span data-swipe-reply-mark="" aria-hidden>
              <Glyph icon={ArrowBendUpLeft} size="sm" />
            </span>
          )}
          {selecting && onToggleSelect && isReal && (
            /* One overlay rather than a checkbox column: the row layout stays
               exactly where it was, so nothing shifts sideways the moment the
               mode turns on and the reader loses their place. */
            <button
              type="button"
              aria-pressed={selected}
              aria-label={t("chat.bulk.toggleAria", {
                name: message.authorName,
              })}
              tabIndex={controlTabIndex}
              onClick={(event) => onToggleSelect(event.shiftKey)}
              className="absolute inset-0 z-10 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-signal/60"
            >
              <span
                aria-hidden
                className={cn(
                  "pointer-events-none absolute left-1 top-1/2 flex h-4 w-4 -translate-y-1/2 items-center justify-center rounded border",
                  selected
                    ? "border-danger bg-danger text-ink-1"
                    : "border-ink-4 bg-ink-2",
                )}
              >
                {selected && <Check className="h-3 w-3" />}
              </span>
            </button>
          )}
          {/* Containment lives on this wrapper and not on the <article>: paint
              containment clips at the box edge, and the hover toolbar below
              overhangs the row's top edge on purpose. The toolbar and the
              select overlay stay outside it, everything expensive is inside. */}
          <div
            className="flex min-w-0 flex-1 items-start"
            style={rowContentVisibility}
          >
            {stream ? null : startsGroup && !compact ? (
              <div
                className="flex w-14 shrink-0 items-start justify-end pr-2 redesign:pr-3"
                data-row-gutter=""
              >
                <div className={cn("relative h-9 w-9 shrink-0", MESSAGE_AVATAR_REDESIGN)}>
                  <AuthorButton
                    message={message}
                    author={authorInfo}
                    tabIndex={controlTabIndex}
                    onOpenProfile={openProfile}
                    className={cn(
                      "block h-9 w-9 shrink-0 overflow-hidden rounded-lg leading-none hover:no-underline",
                      // A person is a circle under the redesign. A bot's Breu
                      // face is drawn in its own shape, edge to edge, so the
                      // circle would cut its lower corners off.
                      serverBot ? "redesign:overflow-visible" : "redesign:rounded-full",
                      MESSAGE_AVATAR_REDESIGN,
                    )}
                  >
                    {message.isAutomod ? (
                      <span
                        className={cn("grid h-9 w-9 place-items-center rounded-lg bg-accent-soft text-on-accent-soft redesign:rounded-full", MESSAGE_AVATAR_REDESIGN)}
                        title={t("chat.automodPosted")}
                      >
                        <ShieldCheck className="h-5 w-5" aria-hidden />
                      </span>
                    ) : (
                      <UserAvatar
                        name={message.authorName}
                        avatarUrl={message.authorAvatarUrl}
                        rounded="lg"
                        className={cn("h-9 w-9", MESSAGE_AVATAR_REDESIGN, freshBotReply && "bot-face-pop")}
                        fallbackClassName="bg-ink-3 text-sm"
                        botFace={serverBot && (authorGone || authorInfo?.status === "offline") ? "dormindo" : undefined}
                      />
                    )}
                  </AuthorButton>
                  {!message.isWebhook && authorInfo?.status && (
                    <StatusDot
                      status={authorInfo.status}
                      className="absolute -bottom-0.5 -right-0.5 redesign:bottom-0 redesign:right-0"
                      ringClassName="rounded-full bg-channel ring-2 ring-channel redesign:bg-[color:var(--avatar-dot-ring)] redesign:ring-[color:var(--avatar-dot-ring)]"
                    />
                  )}
                </div>
              </div>
            ) : (
              <ContinuationGutter
                pinned={isMessagePinned && !compact}
                pinTitle={
                  message.pinnedBy ? t("chat.pinnedBy", { name: message.pinnedBy.displayName }) : t("chat.pinned")
                }
                pinLabel={t("chat.pinned")}
              >
                <time
                  className={cn(
                    "w-14 shrink-0 pr-2 text-right text-[12px] leading-[var(--chat-line-height)] whitespace-nowrap tabular-nums text-paper-muted",
                    MESSAGE_TIME_REDESIGN,
                    compact ? "opacity-70" : "opacity-0 group-hover:opacity-100",
                  )}
                  dateTime={message.createdAt}
                  title={formatFullTimestamp(message.createdAt)}
                  data-row-gutter=""
                >
                  {formatTime(message.createdAt)}
                </time>
              </ContinuationGutter>
            )}

            <div className="min-w-0 flex-1">
              {stream && !message.body && !isEditing && (
                <div className="text-[length:var(--chat-font-size)] leading-[var(--chat-line-height)]">
                  {streamAuthor}
                </div>
              )}
              {message.replyTo && (
                <ReplyQuote
                  replyTo={message.replyTo}
                  onJump={onJumpToMessage}
                  tabIndex={controlTabIndex}
                />
              )}
              {startsGroup && !stream && (
                <div
                  className="flex flex-wrap items-baseline gap-x-2"
                  data-row-header=""
                >
                  <span
                    className="inline-flex items-baseline gap-1 redesign:min-w-0 redesign:max-w-full"
                    data-row-author=""
                  >
                    <AuthorButton
                      message={message}
                      author={authorInfo}
                      tabIndex={controlTabIndex}
                      onOpenProfile={openProfile}
                      className={cn(
                        "rounded text-[length:var(--chat-font-size)] font-bold leading-[var(--chat-line-height)]",
                        // A long name stops at 320px with an ellipsis; the
                        // title carries it whole.
                        "redesign:min-w-0 redesign:max-w-80 redesign:truncate",
                        !roleColor && (isMine ? "text-signal" : "text-paper"),
                        !roleColor && (isMine ? "redesign:text-[color:var(--message-own-name)]" : "redesign:text-text"),
                        // A role colour has no contrast floor, so its lightness is
                        // clamped: no darker than 0.72 in dark, no lighter than 0.52
                        // (the light accent's) in light. A browser without relative
                        // colours drops the rule and keeps the inline colour.
                        roleColor &&
                          "redesign:text-[color:oklch(from_var(--role-color)_max(l,0.72)_c_h)]! redesign:[:root[data-theme=light]_&]:text-[color:oklch(from_var(--role-color)_min(l,0.52)_c_h)]!",
                      )}
                      style={roleColor ? ({ color: roleColor, "--role-color": roleColor } as CSSProperties) : undefined}
                    >
                      {message.authorName}
                    </AuthorButton>
                    {/* The name#1234 tag is a lookup key, not reading material:
                        it lives on the profile card. Rank is a quiet glyph;
                        the role-coloured name is the primary signal. */}
                    <RankMarks
                      marks={identityMarks({
                        rank: authorInfo?.rank,
                        isWebhook: message.isWebhook,
                        // A server bot says so in words (BOT, BETA) instead.
                        isCharacter: serverBot ? false : authorInfo?.isCharacter,
                        ...rankBadges(authorInfo?.roleIds, roles),
                      })}
                    />
                    {serverBot && <ServerBotTags gone={authorGone} />}
                  </span>
                  {forumOp && (
                    <Badge
                      size="tag"
                      className="self-center font-bold"
                      title={t("forum.badge.opHint")}
                    >
                      {t("forum.badge.op")}
                    </Badge>
                  )}
                  {authorGone && !serverBot && (
                    <Badge
                      variant="muted"
                      size="tag"
                      className="self-center"
                      title={t("chat.authorGoneHint", { name: message.authorName })}
                    >
                      {/* `title` reaches neither keyboard nor touch nor a
                          screen reader: the full sentence is read instead of
                          the one-word tag. */}
                      <span aria-hidden="true">{t("chat.authorGone")}</span>
                      <span className="sr-only">
                        {t("chat.authorGoneHint", { name: message.authorName })}
                      </span>
                    </Badge>
                  )}
                  {message.isAutomod ? (
                    <Badge
                      variant="accent"
                      size="tag"
                      className="rounded"
                      title={t("chat.automodPosted")}
                    >
                      AutoMod
                    </Badge>
                  ) : (
                    message.isWebhook && (
                      <Badge
                        size="tag"
                        className="rounded bg-ink-4 text-paper-muted redesign:rounded-full redesign:bg-surface-3 redesign:text-text-secondary"
                        title={t("chat.webhookPosted")}
                      >
                        Webhook
                      </Badge>
                    )
                  )}
                  {!compact && (
                    <time
                      className={cn("whitespace-nowrap text-[12px] leading-[var(--chat-line-height)] text-paper-muted", MESSAGE_TIME_REDESIGN)}
                      dateTime={message.createdAt}
                      title={formatFullTimestamp(message.createdAt)}
                    >
                      {formatTime(message.createdAt)}
                    </time>
                  )}
                  {isMessagePinned && (
                    <span
                      className="inline-flex items-center gap-0.5 text-[12px] leading-[var(--chat-line-height)] text-signal redesign:self-center redesign:text-text-secondary"
                      title={
                        message.pinnedBy
                          ? t("chat.pinnedBy", {
                              name: message.pinnedBy.displayName,
                            })
                          : t("chat.pinned")
                      }
                    >
                      <Pin className="h-3 w-3 redesign:hidden" aria-hidden />
                      <Glyph icon={PushPinFill} size="sm" className="hidden h-3.5 w-3.5 redesign:block" />
                      <span className="sr-only">{t("chat.pinned")}</span>
                    </span>
                  )}
                </div>
              )}

              {isEditing ? (
                <EditComposer
                  initialValue={message.forward ? forwardCommentOf(message) : message.body}
                  allowEmpty={attachments.length > 0}
                  onCancel={onCancelEdit}
                  onSubmit={onSubmitEdit}
                />
              ) : gifMedia ? (
                <div>
                  <GifAttachment media={gifMedia} />
                  <EditedMarker editedAt={message.editedAt} />
                </div>
              ) : (
                <>
                  {/* A message carrying attachments is allowed to say nothing, so
                      an empty body renders as nothing rather than an empty line. */}
                  {message.storyId ? (
                    <StoryQuoteCard
                      storyId={message.storyId}
                      currentUserId={currentUserId}
                    />
                  ) : null}
                  {botCard ? (
                    <>
                      {botCard.lead && (
                        <div className="markdown-body text-[length:var(--chat-font-size)] leading-[var(--chat-line-height)] text-paper/90">
                          <MessageBody body={botCard.lead} currentUsername={currentUsername} />
                        </div>
                      )}
                      <BotActionCard card={botCard} messageId={message.id} createdAt={message.createdAt} currentUserId={currentUserId} botName={message.authorName} />
                    </>
                  ) : message.chance ? (
                    <ChanceCard result={message.chance} />
                  ) : message.poll ? (
                    <PollCard
                      poll={message.poll}
                      canManage={canModerate}
                      onVote={(optionId) => onVotePoll?.(message.id, optionId)}
                      onClose={() => onClosePoll?.(message.id)}
                    />
                  ) : message.body && !hideBodyForBauCard ? (
                    <MessageFold enabled={!isMine && !stream}>
                    <div
                      className={cn(
                        "markdown-body text-[length:var(--chat-font-size)] leading-[var(--chat-line-height)] text-paper/90 redesign:text-text",
                        stream && "[&>p]:inline",
                        !stream && attachments.length === 0 && !message.forward && isJumboEmoji(shownBody) && "pqp-jumbo",
                        // "(editada)" ends the last line it belongs to, never a line of its own:
                        // the marker is the last child, so only a paragraph right before it goes
                        // inline. A body ending in a list, quote or code keeps its block.
                        message.editedAt && attachments.length === 0 && !message.forward && "redesign:[&>p:nth-last-child(2)]:inline",
                      )}
                    >
                      {streamAuthor}
                      <MessageBody
                        body={bodyWithoutCard}
                        currentUsername={currentUsername}
                      />
                      {attachments.length === 0 && !message.forward && (
                        <EditedMarker editedAt={message.editedAt} />
                      )}
                    </div>
                    </MessageFold>
                  ) : null}
                  {attachments.length > 0 && (
                    <div>
                      <AttachmentGrid
                        attachments={attachments}
                        voiceMessage={{
                          channelId: message.channelId,
                          messageId: message.id,
                          createdAt: message.createdAt,
                          authorId: message.authorId,
                          authorName: message.authorName,
                          isMine,
                        }}
                        onReply={canReply ? onReply : undefined}
                        onReact={isReal && !stream ? onOpenPicker : undefined}
                        onViewInChannel={isReal ? viewInChannel : undefined}
                        uploading={message.uploading}
                      />
                      <EditedMarker editedAt={message.editedAt} />
                    </div>
                  )}
                  {/* Says nothing and carries nothing. The server refuses to
                      create that for an ordinary send, so reaching it means the
                      attachments were withheld on read — which is what a
                      deployment whose storage config went missing serves for an
                      attachment-only message. A webhook message is the one other
                      way to get here honestly: Discord's own webhooks allow an
                      embed with no `content` at all, which is why this also
                      checks for one before naming it a problem. */}
                  {!message.body &&
                    attachments.length === 0 &&
                    message.webhookEmbeds.length === 0 && (
                      <p className="text-[length:var(--chat-font-size)] italic leading-relaxed text-paper-muted redesign:text-text-tertiary">
                        {t("chat.attachmentUnavailable")}
                      </p>
                    )}
                  {message.forward && <ForwardCard forward={message.forward} />}
                  {bauSelection && (
                    <BauPostCard link={bauSelection.link} state={bauState} />
                  )}
                  {jamSelection && (
                    <JamLinkCard link={jamSelection.link} state={jamState} observe={observeJamCard} />
                  )}
                  {showLinkEmbeds &&
                    message.embeds?.[0] &&
                    bauState.status !== "ok" &&
                    jamState.status !== "ok" && (
                    <EmbedCard embed={message.embeds[0]} />
                  )}
                  {message.webhookEmbeds.map((embed, index) => (
                    <WebhookEmbedCard key={index} embed={embed} />
                  ))}
                </>
              )}

              {message.failed && (
                <FailedSendFooter
                  message={message}
                  tabIndex={controlTabIndex}
                  onRetry={onRetry}
                  onDiscard={onDiscard}
                />
              )}
              {message.pending && message.queued && (
                <QueuedSendFooter tabIndex={controlTabIndex} onDiscard={onDiscard} />
              )}
              {message.uploading && !message.failed && (
                <div className="mt-1.5 grid max-w-[8rem] grid-cols-1 gap-2" data-send-uploading="">
                  <button
                    type="button"
                    tabIndex={controlTabIndex}
                    onClick={onDiscard}
                    className={FAILED_ACTION_TILE}
                  >
                    {t("common.cancel")}
                  </button>
                </div>
              )}

              {isReal && !stream && (
                <ReactionBar
                  reactions={reactions}
                  currentUserId={currentUserId}
                  isPickerOpen={isPickerOpen}
                  onToggle={(emoji) => onToggleReaction(message.id, emoji)}
                  onOpenPicker={onOpenPicker}
                  onClosePicker={onClosePicker}
                  tabIndex={controlTabIndex}
                  authors={authors}
                />
              )}

              {/* --- threads --- the chip under the origin message. */}
              {isReal && message.thread && onOpenThread && (
                <ThreadChip
                  thread={message.thread}
                  originBody={message.body}
                  unread={threadUnread}
                  isOpen={isThreadOpen}
                  onOpen={onOpenThread}
                  tabIndex={controlTabIndex}
                />
              )}
            </div>
          </div>

          {/* Right-click and long-press aren't available on every input, so
              this repeats the same actions as a visible toolbar on hover.
              Deliberately out of tab order (tabIndex={-1} throughout): every
              one of these is also in the context menu the row itself opens,
              so keyboard reach goes through that single, already-tested
              path rather than duplicating it four buttons at a time on
              every row's tab stop. */}
          {/* Hidden while picking a set: the toolbar sits above the row's
              select overlay, so leaving it up offers React and Reply on a row
              whose only job right now is to be ticked. */}
          {isReal && !isEditing && !selecting && toolbarBuilt && (
            <div
              className={cn(
                "absolute -top-3 right-2 z-10 items-center gap-0.5 rounded-md border border-ink-4 bg-ink-2 p-0.5 shadow-sm",
                TOOLBAR_REDESIGN,
                moreOpen
                  ? "flex"
                  : "hidden group-hover:flex group-focus-within:flex",
              )}
              data-row-toolbar=""
              onContextMenu={forwardRowContextMenu}
            >
              {/* Hover-only by construction: this whole bar is out of tab
                  order (see above), so its tooltips are too. Nothing is lost —
                  the keyboard and screen-reader path to every one of these
                  actions is the row's context menu, which names them in a
                  list. */}
              {/* NO REACTIONS IN STREAM CHAT. Twitch, YouTube and Kick chat
                  have none: the hover row is reply and the mod actions, and
                  a message is never decorated after the fact. Emotes go in
                  the words, through the composer. */}
              {!stream && HOVER_QUICK_REACTIONS.map((emoji) => {
                const mine = reactions.some((r) => r.emoji === emoji && r.me);
                return (
                  <Tooltip
                    key={emoji}
                    label={
                      mine
                        ? t("chat.removeReaction", { emoji })
                        : t("chat.reactWith", { emoji })
                    }
                  >
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      tabIndex={-1}
                      className={cn(
                        "h-6 w-6 text-sm",
                        mine && "bg-ink-3",
                        TOOLBAR_BUTTON_REDESIGN,
                        "redesign:text-base",
                        mine && TOOLBAR_BUTTON_ON_REDESIGN,
                      )}
                      onClick={() => onToggleReaction(message.id, emoji)}
                    >
                      {emoji}
                    </Button>
                  </Tooltip>
                );
              })}
              {!stream && (
                <Tooltip label={t("chat.addReaction")}>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    tabIndex={-1}
                    className={cn("group/addtb h-6 w-6", TOOLBAR_BUTTON_REDESIGN)}
                    onClick={onOpenPicker}
                  >
                    {/* "Add", not a fourth emoji: the bold outline at rest, filled on hover, as on the bar. */}
                    <SmilePlus className="h-3.5 w-3.5 redesign:hidden" />
                    <Glyph icon={Smiley} kind="symbol" size="sm" className="hidden redesign:block redesign:group-hover/addtb:hidden redesign:group-focus-visible/addtb:hidden" />
                    <Glyph icon={Smiley} size="sm" className="hidden redesign:group-hover/addtb:block redesign:group-focus-visible/addtb:block" />
                  </Button>
                </Tooltip>
              )}
              {canReply && (
                <Tooltip label={t("chat.reply")}>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    tabIndex={-1}
                    className={cn("h-6 w-6", TOOLBAR_BUTTON_REDESIGN)}
                    onClick={onReply}
                  >
                    <ToolbarGlyph old={Reply} glyph={ArrowBendUpLeft} kind="symbol" />
                  </Button>
                </Tooltip>
              )}
              {/* --- threads --- beside Reply, because that is the action it
                  is a sibling of. An icon rather than an emoji: the three
                  quick reactions to the left are content, a control is not. */}
              {isReal && message.thread && onOpenThread && (
                <Tooltip label={t("thread.open")}>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    tabIndex={-1}
                    className={cn("h-6 w-6 text-accent", TOOLBAR_BUTTON_REDESIGN, "redesign:text-accent-text redesign:hover:text-accent-text")}
                    onClick={onOpenThread}
                  >
                    <ToolbarGlyph old={MessageSquareText} glyph={ChatCircleText} />
                  </Button>
                </Tooltip>
              )}
              {isReal && !message.thread && onStartThread && (
                <Tooltip label={t("thread.start")}>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    tabIndex={-1}
                    className={cn("h-6 w-6", TOOLBAR_BUTTON_REDESIGN)}
                    onClick={onStartThread}
                  >
                    <ToolbarGlyph old={MessageSquarePlus} glyph={ChatsCircle} />
                  </Button>
                </Tooltip>
              )}
              {isMine && (
                <Tooltip label={t("chat.edit")}>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    tabIndex={-1}
                    className={cn("h-6 w-6", TOOLBAR_BUTTON_REDESIGN)}
                    onClick={onStartEdit}
                  >
                    <ToolbarGlyph old={Pencil} glyph={PencilSimple} />
                  </Button>
                </Tooltip>
              )}
              <div ref={moreRef} className="relative">
                <Tooltip label={t("chat.more")}>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    tabIndex={-1}
                    aria-haspopup="menu"
                    aria-expanded={moreOpen}
                    className={cn("h-6 w-6", TOOLBAR_BUTTON_REDESIGN, moreOpen && "redesign:bg-[color:var(--menu-row-hover)] redesign:text-text")}
                    onClick={() => setMoreOpen((open) => !open)}
                  >
                    <ToolbarGlyph old={MoreHorizontal} glyph={DotsThree} kind="symbol" />
                  </Button>
                </Tooltip>
                {moreOpen && (
                  <div
                    ref={moreMenuRef}
                    role="menu"
                    aria-label={t("chat.more")}
                    data-opens={moreUp ? "up" : "down"}
                    style={moreMax === null ? undefined : { maxHeight: moreMax }}
                    className={cn(
                      "absolute right-0 z-20 max-h-[18rem] w-48 overflow-y-auto rounded-md border border-ink-4 bg-ink-2 p-1 shadow-[var(--shadow-popover)]",
                      moreUp ? "bottom-full mb-0.5" : "top-full mt-0.5",
                      MORE_PANEL_REDESIGN,
                      moreUp ? "redesign:mb-2" : "redesign:mt-2",
                    )}
                  >
                    {redesign ? (
                      menuItems.map((item) =>
                        item.separator ? (
                          <div key={item.id} role="separator" className={MENU_SEPARATOR} />
                        ) : item.heading ? (
                          <div key={item.id} role="presentation" className={MENU_HEADING}>
                            {item.label}
                          </div>
                        ) : (
                          <MoreMenuItem
                            key={item.id}
                            icon={item.icon}
                            danger={item.danger}
                            onSelect={() => {
                              setMoreOpen(false);
                              item.onSelect?.();
                            }}
                          >
                            {item.label}
                          </MoreMenuItem>
                        ),
                      )
                    ) : (<>
                    {onToggleAnswer && isReal && (
                      <MoreMenuItem
                        icon={CircleCheck}
                        onSelect={() => {
                          onToggleAnswer();
                          setMoreOpen(false);
                        }}
                      >
                        {forumAnswer
                          ? t("forum.solution.unmark")
                          : t("forum.solution.mark")}
                      </MoreMenuItem>
                    )}
                    {canPin && (
                      <MoreMenuItem
                        icon={isMessagePinned ? PinOff : Pin}
                        onSelect={() => {
                          (isMessagePinned ? onUnpin : onPin)?.();
                          setMoreOpen(false);
                        }}
                      >
                        {isMessagePinned ? t("chat.unpin") : t("chat.pin")}
                      </MoreMenuItem>
                    )}
                    <MoreMenuItem
                        icon={Link}
                      onSelect={() => {
                        const link = `${window.location.origin}${messageRoutePath(
                          serverId,
                          channelId ?? message.channelId,
                          message.id,
                        )}`;
                        void navigator.clipboard.writeText(link);
                        setMoreOpen(false);
                      }}
                    >
                      {t("chat.copyLink")}
                    </MoreMenuItem>
                    {onForward && (
                      <MoreMenuItem
                        icon={Forward}
                        onSelect={() => {
                          onForward();
                          setMoreOpen(false);
                        }}
                      >
                        {t("chat.forward")}
                      </MoreMenuItem>
                    )}
                    {(unreadHeld ? onMarkRead : onMarkUnread) && (
                      <MoreMenuItem
                        icon={unreadHeld ? MailOpen : Mail}
                        onSelect={() => {
                          (unreadHeld ? onMarkRead : onMarkUnread)?.();
                          setMoreOpen(false);
                        }}
                      >
                        {unreadHeld ? t("chat.markRead") : t("chat.markUnread")}
                      </MoreMenuItem>
                    )}
                    {(canReport || canDelete) && (
                      // The right-click menu's rule before its red rows; drawn under the redesign only.
                      <div role="separator" className={cn("hidden redesign:block", MENU_SEPARATOR)} />
                    )}
                    {canReport && (
                      <MoreMenuItem
                        icon={Flag}
                        danger
                        onSelect={() => {
                          onReport?.();
                          setMoreOpen(false);
                        }}
                      >
                        {t("chat.report")}
                      </MoreMenuItem>
                    )}
                    {/* --- threads --- deliberately absent. Starting a thread
                        is a constructive action and used to sit below the red
                        Report and Delete items; it lives in the hover toolbar
                        beside Reply now, and in the row's context menu for
                        keyboard and touch. */}
                    {canDelete && (
                      <MoreMenuItem
                        icon={Trash2}
                        danger
                        onSelect={() => {
                          setMoreOpen(false);
                          confirmDelete();
                        }}
                      >
                        {t("chat.delete")}
                      </MoreMenuItem>
                    )}
                    {/* Also here, not only in the right-click menu. A
                        right-click is not an affordance at all on a trackpad
                        somebody has never right-clicked, and this is the one
                        action a moderator has to find under pressure. */}
                    {isReal && onStartSelect && (
                      <MoreMenuItem
                        icon={ListChecks}
                        onSelect={() => {
                          setMoreOpen(false);
                          onStartSelect();
                        }}
                      >
                        {t("chat.bulk.select")}
                      </MoreMenuItem>
                    )}
                    </>)}
                  </div>
                )}
              </div>
            </div>
          )}
        </article>
      </ContextMenu>
      {(!windowed || deleteMounted) && (
        <ConfirmDialog
          open={deleteOpen}
          title={t(redesign ? "chat.deleteConfirmTitle" : "chat.delete")}
          description={t("chat.deleteConfirm")}
          confirmLabel={t("chat.delete")}
          onConfirm={() => onDelete?.()}
          onClose={() => setDeleteOpen(false)}
        />
      )}
    </>
  );
});

/**
 * The author's avatar, or their name — whichever was clicked, it opens their
 * profile card.
 *
 * LEFT-click. Until this existed the only affordance on an author was the
 * row's right-click menu, which is not an affordance at all on a trackpad you
 * have never right-clicked, and there was no route to "add friend" from a
 * conversation. It stays a `<span>` for the two authors a profile makes no
 * sense for — a webhook is not an account, and a message the server has not
 * accepted yet has nothing to look up.
 */
function AuthorButton({
  message,
  author,
  className,
  style,
  tabIndex,
  onOpenProfile,
  children,
}: {
  message: ChatMessage;
  author?: MessageAuthorInfo;
  className?: string;
  style?: CSSProperties;
  tabIndex: number;
  onOpenProfile: (subject: ProfileSubject, anchor: HTMLElement) => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const isReal = !message.pending && !message.failed;
  if (message.isWebhook || !isReal) {
    return (
      <span className={className} style={style}>
        {children}
      </span>
    );
  }
  return (
    <button
      type="button"
      tabIndex={tabIndex}
      title={t("profile.open", { name: message.authorName })}
      data-author-trigger={message.authorId}
      style={style}
      className={cn(
        "text-left hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-signal/60",
        className,
      )}
      onClick={(event) => {
        // The row itself has a click handler for focus; the profile is the
        // more specific intent, so it does not also select the row.
        event.stopPropagation();
        onOpenProfile(
          {
            id: message.authorId,
            displayName: message.authorName,
            tag: message.authorTag ?? null,
            avatarUrl: message.authorAvatarUrl ?? null,
            status: author?.status ?? null,
            username:
              author?.username ?? usernameFromTag(message.authorTag),
            roleIds: author?.roleIds,
            rank: author?.rank,
            isCharacter: author?.isCharacter,
            handle: author?.handle ?? null,
            customStatus: author?.customStatus ?? null,
          },
          event.currentTarget,
        );
      }}
    >
      {children}
    </button>
  );
}

/** The date rule between two days of messages. */
function DaySeparator({ label }: { label: string }) {
  return (
    <div className="my-4 flex items-center gap-3 px-5 redesign:gap-2" role="separator">
      <span className="h-px flex-1 bg-ink-4/60 redesign:bg-[color:var(--pane-header-rule)]" />
      {/* Under the redesign a pill in sentence case, as the mockup's. */}
      <span className="text-[11px] font-medium uppercase tracking-wider text-paper-muted redesign:inline-block redesign:first-letter:uppercase redesign:rounded-full redesign:bg-transparent redesign:shadow-[inset_0_0_0_1px_var(--pane-header-rule)] redesign:px-2.5 redesign:py-0.5 redesign:text-xs redesign:font-semibold redesign:normal-case redesign:tracking-normal redesign:text-text-secondary">
        {label}
      </span>
      <span className="h-px flex-1 bg-ink-4/60 redesign:bg-[color:var(--pane-header-rule)]" />
    </div>
  );
}

/** The NEW rule: first unread message of this visit. */
function UnreadSeparator({
  label,
  dividerRef,
}: {
  label: string;
  dividerRef?: Ref<HTMLDivElement>;
}) {
  return (
    <div
      ref={dividerRef}
      className="my-2 flex items-center gap-3 px-5"
      role="separator"
      aria-label={label}
    >
      <span className="h-px flex-1 bg-danger" />
      {/* Under the redesign the danger fill's pill, in sentence case. */}
      <span className="text-[11px] font-semibold uppercase tracking-wider text-danger redesign:rounded-full redesign:bg-danger redesign:px-2.5 redesign:py-0.5 redesign:text-xs redesign:normal-case redesign:tracking-normal redesign:text-on-danger">
        {label}
      </span>
    </div>
  );
}

function MoreMenuItem({
  children,
  onSelect,
  danger = false,
  icon: Icon,
}: {
  children: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  /** Left of the label, the same glyph the right-click menu draws for it. */
  icon?: LucideIcon;
}) {
  const redesign = useRedesign();
  return (
    <button
      type="button"
      role="menuitem"
      // Under the redesign the pointer moves focus, so only one row is ever filled.
      onPointerMove={redesign ? (event) => event.currentTarget.focus({ preventScroll: true }) : undefined}
      className={cn(
        "flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm outline-none hover:bg-ink-3 focus-visible:bg-ink-3",
        danger ? "text-danger" : "text-paper",
        // The menu's row under the redesign (ui/menu-items.tsx).
        "group/more redesign:gap-[var(--menu-row-gap)] redesign:rounded-[var(--menu-row-radius)] redesign:py-[var(--menu-row-py)] redesign:hover:bg-transparent redesign:focus:bg-[color:var(--menu-row-hover)]",
        danger
          ? "redesign:focus:bg-[color:var(--menu-danger-hover)]"
          : "redesign:text-text",
      )}
      onClick={onSelect}
    >
      {Icon ? (
        <Icon
          className={cn(
            "h-3.5 w-3.5 shrink-0 opacity-80",
            "redesign:size-[var(--menu-icon-size)] redesign:opacity-100 redesign:[stroke-width:var(--icon-stroke)]",
            !danger && "redesign:text-[color:var(--menu-icon)] redesign:group-focus/more:text-current",
          )}
          aria-hidden
        />
      ) : null}
      <span className="min-w-0 flex-1">{children}</span>
    </button>
  );
}

function EditedMarker({ editedAt }: { editedAt: string | null | undefined }) {
  if (!editedAt) {
    return null;
  }
  return (
    <span
      className="ml-1 align-baseline text-[10px] text-paper-muted redesign:text-[11px] redesign:text-text-tertiary"
      title={formatFullTimestamp(editedAt)}
    >
      ({translateMessage("chat.edited")})
    </span>
  );
}

/** Tall enough to read, short enough that one GIF is not the whole viewport. */
const GIF_MAX_HEIGHT_PX = 280;

/**
 * Inline media for a message whose body is a single allowlisted GIF URL.
 *
 * `referrerPolicy` matters more here than on an avatar: the CDN is a third
 * party that would otherwise be told which pqp deployment — and on a
 * self-hosted install, which private hostname — its users are reading.
 */
export function GifAttachment({ media }: { media: GifMedia }) {
  const prefersReducedMotion = usePrefersReducedMotion();
  const [isPlaying, setIsPlaying] = useState(false);
  const style = { maxHeight: `${GIF_MAX_HEIGHT_PX}px` };
  const imgRef = useRef<HTMLImageElement>(null);
  /**
   * True once this GIF has scrolled well clear of the viewport. A busy
   * channel can have dozens of these mounted at once, all above or below
   * what is actually on screen, and an animated `<img>` keeps decoding and
   * repainting every frame regardless — the browser has no idea it is not
   * visible unless told. `loading="lazy"` only defers the *first* fetch;
   * it does nothing once the GIF has already loaded and is animating off
   * screen, which is the steady-state case in a channel that has been open
   * a while. Meaningful only when there is a still frame to fall back to:
   * an animated `<img>` cannot be paused in place (see the reduced-motion
   * branch below, which exists for exactly that reason), so with no still
   * frame this just leaves the GIF alone rather than swapping one
   * always-decoding image for another.
   */
  const [offscreen, setOffscreen] = useState(false);
  useEffect(() => {
    if (!media.stillUrl || prefersReducedMotion) {
      return;
    }
    const node = imgRef.current;
    if (!node || typeof IntersectionObserver === "undefined") {
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => setOffscreen(!entry.isIntersecting),
      // A wide buffer: a GIF a couple of screens away resumes before it is
      // actually visible, so scrolling toward one never shows a freeze-frame
      // flash mid-scroll.
      { rootMargin: "800px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [media.stillUrl, prefersReducedMotion]);

  if (!prefersReducedMotion || isPlaying) {
    return (
      <img
        ref={imgRef}
        src={offscreen && media.stillUrl ? media.stillUrl : media.url}
        alt={media.alt}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        style={style}
        className={cn("mt-1 w-auto max-w-full rounded-md border border-border", MEDIA_REDESIGN)}
      />
    );
  }

  // Reduced motion: an <img> of an animated GIF cannot be paused, so the
  // animation must not be fetched at all until it is asked for.
  return (
    <button
      type="button"
      onClick={() => setIsPlaying(true)}
      aria-label={translateMessage("chat.playMedia", { name: media.alt })}
      className={cn(
        "group/gif relative mt-1 block w-fit max-w-full overflow-hidden rounded-md border border-border text-left hover:border-border-strong",
        MEDIA_REDESIGN,
        CONTENT_CARD_FOCUS_REDESIGN,
      )}
    >
      {media.stillUrl ? (
        <img
          src={media.stillUrl}
          alt={media.alt}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          style={style}
          className="w-auto max-w-full"
        />
      ) : (
        <span className="flex items-center gap-2 bg-surface-2 px-3 py-6 text-sm text-text-muted">
          <ImagePlay className="h-4 w-4 shrink-0" />
          {media.alt}
        </span>
      )}
      <span className="absolute inset-0 flex items-center justify-center">
        <span className="flex h-9 w-9 items-center justify-center rounded-full border border-border bg-surface-1/90 text-text opacity-85 transition-opacity group-hover/gif:opacity-100 redesign:h-11 redesign:w-11 redesign:border-0 redesign:bg-accent redesign:text-on-accent redesign:opacity-100">
          <Play className="h-4 w-4 redesign:hidden" />
          <Glyph icon={PlayFill} size="md" className="ml-0.5 hidden redesign:block" />
        </span>
      </span>
    </button>
  );
}

/**
 * A link preview: title, description, site name, and an optional thumbnail
 * pulled from the page's Open Graph tags. `embed.imageUrl` is always this
 * server's own proxy path (see `GET /api/embeds/:urlHash/image`), never the
 * origin site's own URL, and is prefixed with the API's own origin here
 * because the SPA and the API are routinely deployed on two different
 * origins (Cloudflare Pages + Railway) — a bare relative path would resolve
 * against the wrong one in production.
 *
 * An `image` embed (the link itself pointed straight at an image, not a
 * page) has no title or description to show — it renders as the picture
 * itself, the same way a GIF attachment does.
 */
function EmbedCard({ embed }: { embed: Embed }) {
  const imageUrl = embed.imageUrl ? `${getApiBaseUrl()}${embed.imageUrl}` : null;

  if (embed.kind === "image") {
    if (!imageUrl) {
      return null;
    }
    return (
      <a
        href={embed.url}
        target="_blank"
        rel="noopener noreferrer"
        className={cn(
          "mt-1.5 block w-fit max-w-full overflow-hidden rounded-md border border-border",
          MEDIA_REDESIGN,
          CONTENT_CARD_FOCUS_REDESIGN,
        )}
      >
        <img
          src={imageUrl}
          alt=""
          loading="lazy"
          decoding="async"
          style={{ maxHeight: `${GIF_MAX_HEIGHT_PX}px` }}
          className="w-auto max-w-full"
        />
      </a>
    );
  }

  // A page with no OG tags at all is cached as a non-failed row with every
  // field null (see embeds.ts) so it is not endlessly re-fetched — nothing
  // here means nothing to show, not an error.
  if (!embed.title && !embed.description && !imageUrl) {
    return null;
  }

  return (
    <a
      href={embed.url}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(
        "mt-1.5 flex max-w-md gap-3 overflow-hidden rounded-md border border-border border-l-[3px] border-l-signal bg-surface-2/60 p-2.5 transition-colors hover:bg-surface-2",
        CONTENT_CARD_REDESIGN,
        CONTENT_CARD_HOVER_REDESIGN,
        CONTENT_CARD_FOCUS_REDESIGN,
        "redesign:p-[var(--content-card-pad)]",
      )}
    >
      <div className="min-w-0 flex-1">
        {embed.siteName && (
          <p className={cn("truncate text-[11px] uppercase tracking-wide text-paper-muted", CONTENT_KICKER_REDESIGN)}>
            {embed.siteName}
          </p>
        )}
        {embed.title && (
          <p className="mt-0.5 line-clamp-2 text-sm font-medium text-signal redesign:mt-1 redesign:font-display redesign:text-[0.9375rem] redesign:font-semibold redesign:leading-snug redesign:text-accent-text">
            {embed.title}
          </p>
        )}
        {embed.description && (
          <p className="mt-1 line-clamp-3 text-xs text-paper-muted redesign:text-[0.8125rem] redesign:leading-snug redesign:text-text-secondary">
            {embed.description}
          </p>
        )}
      </div>
      {imageUrl && (
        <img
          src={imageUrl}
          alt=""
          loading="lazy"
          decoding="async"
          className="h-16 w-16 shrink-0 rounded object-cover redesign:h-[4.5rem] redesign:w-[4.5rem] redesign:rounded-[var(--radius-control)]"
        />
      )}
    </a>
  );
}

/** A packed 24-bit integer to a CSS color — the same encoding Discord's own
 * embeds use, so a payload built for a real Discord webhook renders here
 * with no conversion on the sender's side. */
function colorFromInt(value: number | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  return `#${value.toString(16).padStart(6, "0")}`;
}

/**
 * A webhook's own rich embed — a deliberate subset of Discord's embed object
 * (title/description/url/color/fields/footer). Structurally similar to
 * `EmbedCard` but a distinct component rather than a shared one: this data
 * came from whoever holds the webhook token, not from this server's own
 * automatic link unfurl, and the two are never interchangeable even where
 * the rendering happens to rhyme.
 */
function WebhookEmbedCard({ embed }: { embed: WebhookEmbed }) {
  const accent = colorFromInt(embed.color);
  const Wrapper = embed.url ? "a" : "div";

  return (
    <Wrapper
      {...(embed.url
        ? { href: embed.url, target: "_blank", rel: "noopener noreferrer" }
        : {})}
      className={cn(
        "mt-1.5 block max-w-md space-y-1.5 rounded-md border border-border bg-surface-2/60 p-2.5",
        // The sender's colour stays on the left edge (the inline style beats
        // the card's edge); the rest is the card every message carries.
        CONTENT_CARD_REDESIGN,
        embed.url && CONTENT_CARD_HOVER_REDESIGN,
        embed.url && CONTENT_CARD_FOCUS_REDESIGN,
        "redesign:p-[var(--content-card-pad)]",
        // Under the redesign every webhook card keeps the plain card edge; the
        // sender's colour, when it chose one, is an inner bar below, so it never
        // thins into a crescent along the rounded corners.
        "redesign:relative redesign:![border-left-width:1px] redesign:![border-left-color:var(--card-border)]",
        // With a colour, the content clears the bar by 10px.
        accent && "redesign:pl-[calc(var(--content-card-pad)+3px+0.625rem)]",
      )}
      style={{ borderLeftWidth: "3px", borderLeftColor: accent ?? "var(--color-signal)" }}
    >
      {accent && (
        <span
          aria-hidden
          className="absolute bottom-[var(--content-card-pad)] left-[var(--content-card-pad)] top-[var(--content-card-pad)] hidden w-[3px] rounded-full redesign:block"
          style={{ background: accent }}
        />
      )}
      {embed.title && (
        <p
          className={cn(
            "text-sm font-medium redesign:font-display redesign:text-[0.9375rem] redesign:font-semibold",
            embed.url ? "text-signal redesign:text-accent-text" : "text-paper",
          )}
        >
          {embed.title}
        </p>
      )}
      {embed.description && (
        <p className="whitespace-pre-wrap text-xs text-paper-muted redesign:text-[0.8125rem] redesign:leading-snug redesign:text-text-secondary">
          {embed.description}
        </p>
      )}
      {embed.fields && embed.fields.length > 0 && (
        <div className="grid grid-cols-2 gap-2 pt-1">
          {embed.fields.map((field, index) => (
            <div
              key={index}
              className={field.inline ? "" : "col-span-2"}
            >
              <p className={cn("text-[11px] font-semibold uppercase tracking-wide text-paper-muted", CONTENT_KICKER_REDESIGN, "redesign:font-medium redesign:text-text-tertiary")}>
                {field.name}
              </p>
              <p className="text-xs text-paper redesign:text-[0.8125rem] redesign:text-text">{field.value}</p>
            </div>
          ))}
        </div>
      )}
      {embed.footer?.text && (
        <p className="pt-1 text-[11px] text-paper-muted redesign:text-xs redesign:text-text-tertiary">{embed.footer.text}</p>
      )}
    </Wrapper>
  );
}

/**
 * One-line header naming the message this one answers. Clicking it jumps to the
 * parent, loading history around it when needed; a parent that is gone renders
 * inert rather than offering a jump that cannot land anywhere.
 */
function ReplyQuote({
  replyTo,
  onJump,
  tabIndex,
}: {
  replyTo: NonNullable<ChatMessage["replyTo"]>;
  onJump: (messageId: string) => void;
  /** -1 outside the active row — see `controlTabIndex` in MessageRow. */
  tabIndex: number;
}) {
  const { t } = useTranslation();
  if (replyTo.deleted) {
    return (
      <p className="mb-0.5 flex items-center gap-1.5 text-xs text-text-muted redesign:mb-1 redesign:text-text-tertiary">
        <CornerUpLeft className="h-3 w-3 shrink-0 redesign:hidden" />
        <Glyph icon={ArrowBendUpLeft} kind="symbol" size="sm" className="hidden redesign:block" />
        <span className="italic">{t("chat.originalDeleted")}</span>
      </p>
    );
  }

  return (
    <button
      type="button"
      tabIndex={tabIndex}
      onClick={() => onJump(replyTo.id)}
      aria-label={t("chat.jumpToReply", {
        name: replyTo.authorName ?? "",
        excerpt: replyTo.excerpt ?? "",
      })}
      className="mb-0.5 flex w-full min-w-0 items-center gap-1.5 text-left text-xs text-text-muted hover:text-text focus:outline-none focus-visible:ring-2 focus-visible:ring-signal/60 redesign:mb-1 redesign:w-fit redesign:max-w-full redesign:rounded-full redesign:text-[0.8125rem] redesign:text-text-secondary redesign:focus-visible:ring-accent"
    >
      <CornerUpLeft className="h-3 w-3 shrink-0 redesign:hidden" aria-hidden />
      <Glyph icon={ArrowBendUpLeft} kind="symbol" size="sm" className="hidden text-text-tertiary redesign:block" />
      <span className="shrink-0 font-medium text-accent redesign:max-w-40 redesign:truncate redesign:font-semibold redesign:text-text">
        {replyTo.authorName}
      </span>
      <span className="min-w-0 flex-1 truncate">{replyTo.excerpt}</span>
    </button>
  );
}

function EditComposer({
  initialValue,
  allowEmpty = false,
  onCancel,
  onSubmit,
}: {
  initialValue: string;
  /**
   * Set for a message that carries attachments, which is the only shape the
   * server will store an empty body for. Clearing a caption is an edit and not
   * a delete — the image stays — so refusing to submit here would leave the
   * caption on screen with no way to remove it short of deleting the message.
   */
  allowEmpty?: boolean;
  onCancel: () => void;
  onSubmit: (body: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const { list: customEmoji } = useCustomEmojiScope();
  const [editableInitial] = useState(() => collapseCustomEmojiTokens(initialValue));
  // The tokens the message already holds win over the server's current
  // names, so `:old:` saves back to the emoji it named after a rename.
  const [heldTokens] = useState(() => customEmojiTokensIn(initialValue));
  const [value, setValue] = useState(editableInitial);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const node = ref.current;
    if (!node) {
      return;
    }
    const focusAtEnd = () => {
      node.focus();
      node.setSelectionRange(node.value.length, node.value.length);
    };
    focusAtEnd();
    // Opened from the context menu, the menu is still mounted at this point
    // and its focus trap pulls focus straight back; it unmounts before the
    // next frame and would leave focus on <body>. Asking again then lands it.
    const frame = requestAnimationFrame(() => {
      if (node.isConnected && document.activeElement !== node) {
        focusAtEnd();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  async function submit() {
    const trimmed = value.trim();
    if (busy || (!trimmed && !allowEmpty)) {
      return;
    }
    // An already-empty body cleared again is not a change, so this still keeps
    // the empty case from sending a PATCH that would do nothing.
    if (trimmed === editableInitial) {
      onCancel();
      return;
    }
    setBusy(true);
    try {
      await onSubmit(expandCustomEmoji(trimmed, [...customEmoji, ...heldTokens]));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-1">
      <textarea
        ref={ref}
        value={value}
        aria-label={t("chat.edit")}
        rows={Math.min(8, value.split("\n").length + 1)}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onCancel();
          }
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            void submit();
          }
        }}
        className="w-full resize-none rounded-md border border-ink-4 bg-ink-3 px-2.5 py-1.5 text-[length:var(--chat-font-size)] text-paper outline-none focus:border-signal/60 redesign:rounded-[var(--radius-card)] redesign:border-[color:var(--composer-border)] redesign:bg-[color:var(--composer-bg)] redesign:px-3 redesign:py-2 redesign:text-text redesign:focus:border-[color:var(--composer-border-focus)]"
      />
      <p className="mt-1 text-[11px] text-paper-muted redesign:mt-1.5 redesign:text-xs redesign:text-text-tertiary">
        {t("chat.editHint")}
      </p>
    </div>
  );
}

interface ReactionBarProps {
  reactions: MessageReaction[];
  currentUserId: string | null;
  isPickerOpen: boolean;
  onToggle: (emoji: string) => void;
  onOpenPicker: () => void;
  onClosePicker: () => void;
  /** -1 outside the active row — see `controlTabIndex` in MessageRow. */
  tabIndex: number;
  /** Avatars for the who-reacted sheet. */
  authors: ReadonlyMap<string, MessageAuthorInfo>;
}

function ReactionWhoTip({
  anchor,
  children,
}: {
  anchor: DOMRect;
  children: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(
    null,
  );

  useLayoutEffect(() => {
    if (!ref.current) {
      return;
    }
    const box = ref.current.getBoundingClientRect();
    setSize({ width: box.width, height: box.height });
  }, [children]);

  const viewport = { width: window.innerWidth, height: window.innerHeight };
  const placed = size
    ? placeAnchoredPanel(anchor, size, viewport, "above")
    : null;
  const left = size
    ? Math.min(
        Math.max(
          ANCHORED_PANEL_PAD,
          anchor.left + (anchor.right - anchor.left) / 2 - size.width / 2,
        ),
        Math.max(ANCHORED_PANEL_PAD, viewport.width - size.width - ANCHORED_PANEL_PAD),
      )
    : 0;

  return createPortal(
    <div
      ref={ref}
      role="tooltip"
      style={{
        position: "fixed",
        top: placed?.top ?? 0,
        left,
        visibility: placed ? "visible" : "hidden",
      }}
      // The tooltip's tokens with this tip's own fallbacks: one bubble under
      // the redesign, unchanged with the toggle off (`ui/tooltip.tsx`).
      className="z-[130] max-w-[var(--tooltip-max-w,16rem)] leading-[var(--tooltip-leading,1rem)] rounded-[var(--tooltip-radius,0.375rem)] border border-[color:var(--tooltip-border,var(--color-ink-4))] bg-[color:var(--tooltip-bg,var(--color-ink-2))] px-[var(--tooltip-px,0.5rem)] py-[var(--tooltip-py,0.25rem)] text-xs text-[color:var(--tooltip-text,var(--color-paper))] shadow-[var(--tooltip-shadow,var(--shadow-popover))] [font-weight:var(--tooltip-weight,400)]"
    >
      {children}
    </div>,
    document.body,
  );
}

/** How long a finger rests on a reaction before the who-reacted sheet opens. */
const REACTION_HOLD_MS = 450;

function ReactionChip({
  reaction,
  currentUserId,
  onToggle,
  onHold,
  fresh = false,
  onSettled,
  tabIndex,
}: {
  reaction: MessageReaction;
  currentUserId: string | null;
  onToggle: (emoji: string) => void;
  /** Holding the chip opens who reacted (phone, under the redesign). */
  onHold?: (emoji: string) => void;
  /** Added after the row mounted: pops in under the redesign (index.css). */
  fresh?: boolean;
  onSettled?: (emoji: string) => void;
  tabIndex: number;
}) {
  const { t } = useTranslation();
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const holdTimer = useRef<number | null>(null);
  // A mouse keeps the desktop's hover tip and right-click menu at any width.
  const pointer = useRef<string>("mouse");
  // The click that follows a hold is the end of the hold, not a toggle.
  const held = useRef(false);
  const clearHold = () => {
    if (holdTimer.current !== null) {
      window.clearTimeout(holdTimer.current);
      holdTimer.current = null;
    }
  };
  useEffect(() => clearHold, []);
  const hold = () => {
    clearHold();
    held.current = true;
    navigator.vibrate?.(10);
    onHold?.(reaction.emoji);
  };
  const named = formatReactionWho(
    reaction.users,
    reaction.count,
    currentUserId,
    t,
  );
  const who = named || t("chat.reaction.people", { count: reaction.count });
  const tooltip = t("chat.reaction.tooltip", {
    names: who,
    emoji: reaction.emoji,
    count: reaction.count,
  });
  const ariaLabel = named
    ? t(reaction.me ? "chat.reaction.ariaWhoMine" : "chat.reaction.ariaWho", {
        emoji: reaction.emoji,
        names: named,
      })
    : t(reaction.me ? "chat.reaction.ariaMine" : "chat.reaction.aria", {
        emoji: reaction.emoji,
        people: who,
      });

  return (
    <>
      <button
        type="button"
        tabIndex={tabIndex}
        onClick={() => {
          if (held.current) {
            held.current = false;
            return;
          }
          onToggle(reaction.emoji);
        }}
        {...(onHold && {
          // The row's own menu opens on a long press too: a hold on a
          // reaction is about the reaction, so the row never hears it.
          onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>) => {
            pointer.current = event.pointerType;
            held.current = false;
            if (event.pointerType !== "mouse") {
              event.stopPropagation();
              clearHold();
              holdTimer.current = window.setTimeout(hold, REACTION_HOLD_MS);
            }
          },
          onPointerUp: clearHold,
          onPointerCancel: clearHold,
          // The lift after a hold would arrive as a mousedown on the sheet's
          // backdrop, which closes it the moment it opened.
          onTouchEnd: (event: ReactTouchEvent<HTMLButtonElement>) => {
            if (held.current) {
              event.preventDefault();
              held.current = false;
            }
          },
          onPointerMove: (event: ReactPointerEvent<HTMLButtonElement>) => {
            if (Math.abs(event.movementX) + Math.abs(event.movementY) > 6) {
              clearHold();
            }
          },
          // Android sends a contextmenu for the same hold; iOS never does.
          onContextMenu: (event: ReactMouseEvent<HTMLButtonElement>) => {
            if (pointer.current === "mouse") {
              return;
            }
            event.preventDefault();
            event.stopPropagation();
            if (!held.current) {
              hold();
            }
          },
        })}
        onPointerEnter={(event) => {
          pointer.current = event.pointerType;
          setAnchor(event.currentTarget.getBoundingClientRect());
        }}
        onPointerLeave={() => setAnchor(null)}
        onFocus={(event) =>
          setAnchor(event.currentTarget.getBoundingClientRect())
        }
        onBlur={() => setAnchor(null)}
        aria-pressed={reaction.me}
        aria-label={ariaLabel}
        data-reaction-fresh={fresh ? "" : undefined}
        onAnimationEnd={fresh ? () => onSettled?.(reaction.emoji) : undefined}
        className={cn(
          "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-signal/60",
          reaction.me
            ? "border-signal/50 bg-signal/15 text-signal"
            : "border-ink-4 bg-ink-3/80 text-paper-muted hover:border-ink-4 hover:text-paper",
          REACTION_REDESIGN,
          reaction.me ? REACTION_ON_REDESIGN : REACTION_OFF_REDESIGN,
        )}
      >
        <span className="text-sm leading-none redesign:text-base" aria-hidden>
          {reaction.emoji}
        </span>
        <RollingCount value={reaction.count} />
      </button>
      {anchor && (!onHold || pointer.current === "mouse") && <ReactionWhoTip anchor={anchor}>{tooltip}</ReactionWhoTip>}
    </>
  );
}

function ReactionBar({
  reactions,
  currentUserId,
  isPickerOpen,
  onToggle,
  onOpenPicker,
  onClosePicker,
  tabIndex,
  authors,
}: ReactionBarProps) {
  const { t } = useTranslation();
  const redesign = useRedesign();
  // A narrow phone, the width the menu and the sheets turn into sheets at.
  const phone = useMediaQuery(BELOW_SM_QUERY, false);
  const [whoEmoji, setWhoEmoji] = useState<string | null>(null);
  // A reaction the row already had when it mounted never pops in: loading
  // history and switching channels do not animate.
  // A chip that has popped joins the set, so moving between the two groups
  // below (which remounts it) never pops it twice.
  const loaded = useRef(new Set(reactions.map((r) => r.emoji)));
  const settle = (emoji: string) => loaded.current.add(emoji);
  const onHold = redesign && phone ? setWhoEmoji : undefined;
  const hasReactions = reactions.length > 0;
  // The last reaction went (yours, taken off inside the sheet): the bar draws
  // nothing below, so the sheet closes here. Left set, it would open again by
  // itself the next time somebody reacted.
  useEffect(() => {
    if (!hasReactions) {
      setWhoEmoji(null);
    }
  }, [hasReactions]);

  if (!hasReactions && !isPickerOpen) {
    return null;
  }

  return (
    <div className="relative mt-1.5 flex w-fit max-w-full flex-wrap items-center gap-1 redesign:gap-1.5">
      {reactions.slice(0, -1).map((reaction) => (
        <ReactionChip
          key={reaction.emoji}
          reaction={reaction}
          currentUserId={currentUserId}
          onToggle={onToggle}
          onHold={onHold}
          fresh={!loaded.current.has(reaction.emoji)}
          onSettled={settle}
          tabIndex={tabIndex}
        />
      ))}
      {/* The last reaction and the add button wrap together under the
          redesign, so a wrapped row never ends in a lone smiley. Off the
          redesign the wrapper is `contents`, so the row is what it was. */}
      <span className="contents redesign:inline-flex redesign:items-center redesign:gap-1.5">
        {reactions.slice(-1).map((reaction) => (
          <ReactionChip
            key={reaction.emoji}
            reaction={reaction}
            currentUserId={currentUserId}
            onToggle={onToggle}
            onHold={onHold}
            fresh={!loaded.current.has(reaction.emoji)}
            onSettled={settle}
            tabIndex={tabIndex}
          />
        ))}
        <button
          type="button"
          tabIndex={tabIndex}
          aria-label={t("chat.addReaction")}
          onClick={onOpenPicker}
          className="group/add inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-dashed border-ink-4 text-paper-muted hover:border-signal/50 hover:text-signal focus:outline-none focus-visible:ring-2 focus-visible:ring-signal/60 redesign:h-7 redesign:w-7 redesign:border-transparent redesign:text-text-tertiary redesign:hover:border-transparent redesign:hover:bg-[color:var(--content-glyph-bg)] redesign:hover:text-text redesign:focus-visible:ring-accent"
        >
          <SmilePlus className="h-3 w-3 redesign:hidden" />
          {/* Under the redesign a quiet outline at rest that fills on hover and focus. */}
          <Glyph icon={Smiley} kind="symbol" size="sm" className="hidden redesign:block redesign:group-hover/add:hidden redesign:group-focus-visible/add:hidden" />
          <Glyph icon={Smiley} size="sm" className="hidden redesign:group-hover/add:block redesign:group-focus-visible/add:block" />
        </button>
      </span>
      {isPickerOpen && (
        <EmojiPickerPanel
          onSelect={(emoji) => {
            onToggle(emoji);
            onClosePicker();
          }}
          onClose={onClosePicker}
        />
      )}
      {whoEmoji !== null && onHold && (
        <ReactionWhoSheet
          reactions={reactions}
          initialEmoji={whoEmoji}
          currentUserId={currentUserId}
          avatarFor={(userId) => authors.get(userId)?.avatarUrl ?? null}
          onToggle={onToggle}
          onClose={() => setWhoEmoji(null)}
        />
      )}
    </div>
  );
}
