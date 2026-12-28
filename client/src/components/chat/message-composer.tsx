import {
  ATTACHMENT_MIME_ALLOWLIST,
  extractMentions,
  isImageContentType,
  MESSAGE_MAX_LENGTH,
  type AttachmentContentType,
  type ChanceRequest,
  type Gif,
  type PollRequest,
} from "@pqp/shared";
import {
  ALargeSmall,
  AlertCircle,
  Angry,
  ArrowUp,
  BarChart3,
  Bold,
  CheckCircle2,
  Code,
  Coins,
  CornerUpLeft,
  Dices,
  Eraser,
  HelpCircle,
  Hourglass,
  ImagePlay,
  Info,
  Italic,
  List,
  LogIn,
  Meh,
  Mic,
  MicOff,
  Paperclip,
  Pencil,
  Plus,
  Shuffle,
  Smile,
  Spade,
  SquareCode,
  Strikethrough,
  Terminal,
  TextQuote,
  User,
  UserPlus,
  LayoutGrid,
  X,
  type LucideIcon,
} from "lucide-react";
import type { AppLauncherMenuTrigger } from "@/components/apps/app-launcher";
import {
  ArrowBendUpLeft,
  ArrowUp as ArrowUpGlyph,
  Check as CheckGlyph,
  CheckCircle as CheckCircleGlyph,
  Code as CodeGlyph,
  ChartBar as ChartBarGlyph,
  CodeBlock,
  File as FileGlyph,
  Gif as GifGlyph,
  Hourglass as HourglassGlyph,
  Info as InfoGlyph,
  ListBullets,
  Paperclip as PaperclipGlyph,
  Plus as PlusGlyph,
  Quotes,
  Smiley,
  SquaresFour as SquaresFourGlyph,
  TextAa,
  TextB,
  TextItalic,
  TextStrikethrough,
  WarningCircle,
  X as XGlyph,
  type Icon as PhosphorGlyph,
} from "@phosphor-icons/react";
import { ComposerFormatPreview } from "@/components/chat/composer-format-preview";
import { Icon as Glyph, IconSwap } from "@/components/ui/icon";
import { MusicHintHostProvider } from "@/components/voice/call-dock";
import { FeatureHint, useFeatureHintEnabled } from "@/components/layout/feature-hint";
import { rememberFeatureHint } from "@/lib/feature-hints";
import { registerComposerActivity } from "@/lib/hint-quiet";
import { VoiceNoteTranscriptionNotice } from "@/components/chat/voice-note-transcription-notice";
import { PollComposer } from "@/components/chat/poll-composer";
import {
  VoiceNoteMicButton,
  VoiceNotePanel,
  VoiceNoteUndo,
  useVoiceNoteComposer,
} from "@/components/chat/voice-note-composer";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  AUTOCOMPLETE_GRID_COLUMNS,
  AutocompleteMenu,
  type AutocompleteOption,
} from "@/components/chat/autocomplete-menu";
import { EmojiPickerPanel } from "@/components/chat/emoji-picker";
import { CustomEmojiImage } from "@/components/chat/custom-emoji";
import {
  expandCustomEmoji,
  filterCustomEmoji,
  useServerEmoji,
} from "@/lib/server-emoji";
import { GifPickerPanel } from "@/components/chat/gif-picker";
import { UserAvatar } from "@/components/user/user-avatar";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Tooltip } from "@/components/ui/tooltip";
import { useRedesign } from "@/lib/redesign";
import { MENU_BUTTON_ICON, MENU_ICON_BOX, MENU_ROW_BUTTON, MENU_SURFACE } from "@/components/ui/menu-items";
import {
  AttachmentAbortError,
  createPreviewUrl,
  formatByteSize,
  loadAttachmentConfig,
  revokePreviewUrl,
  selectAttachments,
  uploadAttachment,
  type AcceptedFile,
  type OutgoingAttachment,
} from "@/lib/attachments";
import { readDroppedItems, type DroppedItems } from "@/lib/file-drop";
import { readDraft, writeDraft } from "@/lib/composer-drafts";

/** How long typing pauses before the draft is written to storage. */
const DRAFT_WRITE_DELAY_MS = 300;
import { createGifAttachment } from "@/lib/api";
import {
  applyEmojiShortcode,
  expandClosedShortcodeAtCaret,
  expandEmojiShortcodes,
  filterEmojiShortcodes,
  findEmojiQuery,
} from "@/lib/emoji-shortcodes";
import { loadGifSearchEnabled } from "@/lib/gifs";
import { wrapSelection } from "@/lib/menu-selection";
import {
  applyMention,
  filterMentionCandidates,
  findMentionQuery,
  type MentionCandidate,
} from "@/lib/mention-autocomplete";
import {
  executeSlashCommand,
  filterRollPresets,
  filterSlashCommands,
  getSlashQuery,
  isRollPresetMenu,
  isSlashMenuOpen,
  parseSlashInput,
  type SlashCommandMeta,
  type SlashFeedback,
} from "@/lib/slash-commands";
import { remainingWaitSeconds } from "@/hooks/use-chat";
import {
  applyFormattingEdit,
  caretInsideUnclosedFence,
  composerBodyIsEmpty,
  COMPOSER_FORM_CLASS,
  formattingMarkerForKey,
  isApplePlatform,
  toggleBlockFormatting,
  toggleFormatting,
  type BlockFormat,
  type FormattingMarker,
} from "@/lib/composer-formatting";
import { translateMessage, useTranslation } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useMediaQuery } from "@/components/ui/use-media-query";
import { BELOW_SM_QUERY } from "@/lib/breakpoints";
import { draftNeedsPreview } from "@/lib/composer-preview";
import { alignPanelEnd } from "@/lib/composer-picker-place";
import { fieldLineHeightPx, singleLineFits } from "@/lib/composer-field";
import { ComposerStatusBar, textAsFile } from "@/components/chat/composer-status-bar";

export interface ComposerSlashContext {
  updateDisplayName: (name: string) => Promise<void>;
  openInvite: (mode: "create" | "join") => void;
  joinByCode: (code: string) => Promise<void>;
  setMuted: (muted: boolean) => void;
  isInVoice: boolean;
  isMuted: boolean;
  sendChance: (request: ChanceRequest) => void;
  sendPoll: (request: PollRequest) => void;
  canPurgeMessages: boolean;
  openPurgeDialog: (count?: number) => void;
}

/**
 * What an embedded composer reports on every change: the text as it would be
 * sent, the files that finished uploading, and whether any is still going.
 */
export interface EmbeddedComposerState {
  body: string;
  attachments: OutgoingAttachment[];
  uploading: boolean;
}

/**
 * The composer as ONE FIELD of a larger form (the forum's Novo post dialog):
 * Enter is a newline and Mod+Enter asks the form to submit, there is no send
 * button and no voice note, and every change is reported so the form's own
 * submit reads the text and the files. The draft is still the composer's own
 * (keyed by `channelId`), which is what lets the form close without asking.
 */
export interface EmbeddedComposer {
  onChange: (state: EmbeddedComposerState) => void;
  onSubmit: () => void;
  /** Drawn where the send button sits ("Markdown funciona"). */
  trailing?: ReactNode;
  /** Resting height of the field, in px. */
  minHeight?: number;
}

export interface ComposerReplyTarget {
  id: string;
  authorName: string;
}

interface MessageComposerProps {
  onSend: (body: string, attachments?: OutgoingAttachment[]) => void;
  onTyping?: () => void;
  slashContext?: ComposerSlashContext;
  insertText?: string | null;
  onInsertConsumed?: () => void;
  /** Where uploads are minted. Null disables the paperclip along with the send. */
  channelId?: string | null;
  /**
   * The server the channel belongs to, null in a conversation. Read for the
   * `voice_notes` flag, which is answered per server, and for which custom
   * emoji the picker and `:` autocomplete offer.
   */
  voiceNotesServerId?: string | null;
  /**
   * Files (and folders) dropped on the pane this composer belongs to. The drop
   * target is the whole conversation rather than the textarea, so it lives in
   * the shell and arrives here the same way `insertText` does. Each drop goes
   * down the same path as the paperclip and a paste: one set of limits, one
   * progress chip per file, one error strip.
   */
  droppedItems?: DroppedItems | null;
  onDroppedItemsConsumed?: () => void;
  replyTarget?: ComposerReplyTarget | null;
  onCancelReply?: () => void;
  mentionCandidates?: MentionCandidate[];
  disabled?: boolean;
  /** Epoch ms until slow mode lets this sender post again. 0/null is off. */
  slowModeUntil?: number | null;
  placeholder?: string;
  /**
   * ArrowUp with an empty composer: edit the reader's last message.
   * Return true when a message was opened so the key is consumed.
   */
  onEditLastOwn?: () => boolean;
  /**
   * STREAM CHAT: one line of words, an emote picker and Send. The attach menu
   * and the formatting bar are what a transcript wants; beside a film they
   * are furniture. Twitch's composer is exactly this shape.
   */
  variant?: "default" | "stream";
  /**
   * A slot at the top of the field, inside the same rounded well as the
   * text. The voice-only call bar docks here (`CallDockOutlet`), so the
   * composer grows to hold the call rather than the call sitting on top of
   * the channel. The composer knows nothing about what is in it.
   */
  dock?: ReactNode;
  /**
   * The in-call music bar and its Fila sheet. Same well as the call dock,
   * above it, so the queue grows up from the composer instead of stealing
   * the members rail.
   */
  music?: ReactNode;
  /** See `EmbeddedComposer`. Null is the ordinary chat composer. */
  embedded?: EmbeddedComposer | null;
  /**
   * The apps button and its panel (`AppLauncher`), drawn beside the + so the
   * composer's furniture stays in one row. Built by the shell, which knows the
   * channel and the permissions; the composer only gives it a place and its
   * own icon-button size. Absent in a thread, a DM, a forum and stream chat.
   */
  appsLauncher?: (buttonClassName: string, menu?: AppLauncherMenuTrigger) => ReactNode;
  /**
   * Who is typing, drawn in the status line under the field under the
   * redesign (`TypingLine`). The list then leaves people out of its own
   * typing row.
   */
  typingLine?: ReactNode;
}

/**
 * Resting height of the field, the send pill, and the icon buttons.
 * They have to be the same number: a 36px icon next to a 42px field is
 * the "a bit shorter" the composer used to show. `h-10` is 40px.
 */
const COMPOSER_CONTROL_PX = 40;
const COMPOSER_ICON_BUTTON =
  "h-8 w-8 shrink-0 rounded-[var(--radius-control)] text-text-tertiary hover:bg-surface-3 hover:text-text redesign:h-9 redesign:w-9 redesign:rounded-full redesign:text-text-secondary redesign:hover:bg-[color:var(--button-ghost-hover)] redesign:hover:text-text";
/** A tool whose panel is open: the ghost hover's fill, held. */
// Held one step firmer than a hover, so an open tool and a hovered one never look alike.
const COMPOSER_ICON_ON = "bg-surface-3 text-text redesign:bg-[color:color-mix(in_oklab,var(--color-text)_12%,transparent)] redesign:text-text";

/*
 * The composer under the redesign (s-composer): one rounded well on a faint
 * text tint, round tools and a round accent send, Phosphor glyphs. What
 * stacks inside the well (reply, chips, format bar) sits on the same tint.
 */
/*
 * The one-row composer (the + left of the field, tools and send right of it).
 * The tools row dissolves into the row, so its buttons line up beside the
 * field and sit level with its bottom as it grows to several lines.
 */
const COMPOSER_ROW_REDESIGN =
  "redesign:flex redesign:items-end redesign:gap-1 redesign:p-[7px]";
/*
 * A phone's finger target (44px) around a 36px tool, drawn by a pseudo
 * element so the row keeps its look and its alignment with the 40px field.
 * The phone row's gap is 8px, so two targets meet and never overlap.
 */
/** The GIF picker's width, `w-[21rem]` in gif-picker-panel.tsx. */
const GIF_PICKER_WIDTH_PX = 336;
const COMPOSER_PHONE_HIT = "relative after:absolute after:-inset-1 after:content-['']";
const COMPOSER_TOOLS_ROW_REDESIGN =
  "redesign:contents redesign:[&>*]:order-2 redesign:[&>*]:mb-0.5";

const COMPOSER_WELL_REDESIGN =
  "redesign:rounded-[var(--composer-radius)] redesign:border-[color:var(--composer-border)] redesign:bg-[color:var(--composer-bg)] redesign:focus-within:border-[color:var(--composer-border-focus)]";

/** Both glyphs of a composer tool: the old one, and the redesign's. */
function ComposerGlyph({
  old: Old,
  glyph,
  kind = "object",
  size = "md",
  className,
}: {
  old: LucideIcon;
  glyph: PhosphorGlyph;
  kind?: "object" | "symbol";
  size?: "sm" | "md";
  className?: string;
}) {
  return (
    <>
      <Old className={cn(size === "sm" ? "h-3.5 w-3.5" : "h-4.5 w-4.5", "redesign:hidden", className)} aria-hidden />
      <Glyph icon={glyph} kind={kind} size={size} className="hidden redesign:block" />
    </>
  );
}

/** Grow with the content, but never take over the whole pane. */
const MAX_COMPOSER_HEIGHT_PX = 200;
/** Line box used once the draft wraps. Resting uses the full 40px instead. */
const COMPOSER_LINE_PX = 20;
const COMPOSER_PAD_Y_PX = 8;

const MENU_ID = "composer-autocomplete";
const FORMAT_BAR_ID = "composer-format-bar";

type FormatAction = {
  id: string;
  kind: FormattingMarker | BlockFormat;
  labelKey:
    | "composer.formatBold"
    | "composer.formatItalic"
    | "composer.formatStrike"
    | "composer.formatCode"
    | "composer.formatFence"
    | "composer.formatQuote"
    | "composer.formatList";
  icon: LucideIcon;
  /** The redesign's glyph. */
  glyph: PhosphorGlyph;
};

const FORMAT_ACTIONS: FormatAction[] = [
  { id: "bold", kind: "**", labelKey: "composer.formatBold", icon: Bold, glyph: TextB },
  { id: "italic", kind: "*", labelKey: "composer.formatItalic", icon: Italic, glyph: TextItalic },
  { id: "strike", kind: "~~", labelKey: "composer.formatStrike", icon: Strikethrough, glyph: TextStrikethrough },
  { id: "code", kind: "`", labelKey: "composer.formatCode", icon: Code, glyph: CodeGlyph },
  { id: "fence", kind: "fence", labelKey: "composer.formatFence", icon: SquareCode, glyph: CodeBlock },
  { id: "quote", kind: "quote", labelKey: "composer.formatQuote", icon: TextQuote, glyph: Quotes },
  { id: "list", kind: "list", labelKey: "composer.formatList", icon: List, glyph: ListBullets },
];

function isBlockFormat(kind: FormattingMarker | BlockFormat): kind is BlockFormat {
  return kind === "quote" || kind === "list" || kind === "fence";
}

/**
 * One glance-able mark per slash command in the autocomplete menu. Purely
 * visual; the command list itself lives in `@/lib/slash-commands`.
 */
const SLASH_COMMAND_ICONS: Record<string, LucideIcon> = {
  help: HelpCircle,
  shrug: Meh,
  tableflip: Angry,
  me: User,
  nick: Pencil,
  invite: UserPlus,
  join: LogIn,
  mute: MicOff,
  unmute: Mic,
  gif: ImagePlay,
  roll: Dices,
  flip: Coins,
  choose: Shuffle,
  draw: Spade,
  poll: BarChart3,
  clear: Eraser,
};

const FEEDBACK_ICONS = {
  error: AlertCircle,
  success: CheckCircle2,
  info: Info,
} as const;
const FEEDBACK_GLYPHS = {
  error: WarningCircle,
  success: CheckCircleGlyph,
  info: InfoGlyph,
} as const;

/** Pip cells for a 6 on a 3×3 face. Same layout the roll card uses. */
const D6_PREVIEW_PIPS = [0, 2, 3, 5, 6, 8];

function parseRollPresetShape(notation: string): { count: number; sides: number } {
  const match = /^(\d+)d(\d+)$/i.exec(notation);
  return {
    count: match ? Number(match[1]) : 1,
    sides: match ? Number(match[2]) : 20,
  };
}

/**
 * What the preset will roll: a cube with pips for d6, the face count otherwise.
 *
 * 28px rather than 32: `2d6` draws two of these side by side, and four cells of
 * that have to fit the composer's width on the narrowest phone still in use.
 */
function RollDiePreview({ notation }: { notation: string }) {
  const { count, sides } = parseRollPresetShape(notation);
  return (
    <span className="flex shrink-0 items-center gap-0.5" aria-hidden>
      {Array.from({ length: Math.min(count, 2) }, (_, index) => (
        <span
          key={index}
          className="flex h-7 w-7 items-center justify-center rounded-[7px] bg-ink-2 ring-1 ring-ink-4 shadow-[0_2px_0_0_var(--color-ink-4)]"
        >
          {sides === 6 ? (
            <span className="grid h-4 w-4 grid-cols-3 grid-rows-3 place-items-center">
              {Array.from({ length: 9 }, (_, cell) => (
                <span
                  key={cell}
                  className={cn(
                    "h-1 w-1 rounded-full",
                    D6_PREVIEW_PIPS.includes(cell) ? "bg-paper" : "bg-transparent",
                  )}
                />
              ))}
            </span>
          ) : (
            <span className="font-display text-[11px] font-bold leading-none tabular-nums text-paper">
              {sides}
            </span>
          )}
        </span>
      ))}
    </span>
  );
}

/** One chip in the tray above the textarea, from pick to send. */
interface PendingAttachment {
  /** Client-side only: a chip exists before the server has minted an id. */
  localId: string;
  filename: string;
  contentType: AttachmentContentType;
  byteSize: number;
  /** Object URL of the local file; this component owns revoking it. */
  previewUrl: string;
  status: "uploading" | "ready" | "failed";
  /** 0..1, from the XHR upload progress event. */
  progress: number;
  attachmentId: string | null;
  width: number | null;
  height: number | null;
  error: string | null;
}

type UploadDone = Promise<{ attachmentId: string; width: number | null; height: number | null }>;

let localIdCounter = 0;
function nextLocalId(): string {
  localIdCounter += 1;
  return `attachment-${localIdCounter}`;
}

export function MessageComposer({
  onSend,
  onTyping,
  slashContext,
  insertText,
  onInsertConsumed,
  channelId = null,
  voiceNotesServerId = null,
  droppedItems = null,
  onDroppedItemsConsumed,
  replyTarget = null,
  onCancelReply,
  mentionCandidates = [],
  disabled,
  slowModeUntil = null,
  placeholder,
  onEditLastOwn,
  variant = "default",
  dock,
  music,
  appsLauncher,
  embedded = null,
  typingLine = null,
}: MessageComposerProps) {
  const { t, locale } = useTranslation();
  const redesign = useRedesign();
  const oneRow = !embedded && variant !== "stream";
  // Under the redesign the apps are a row of the + menu, not a button.
  const appsInMenu = redesign && variant !== "stream" && Boolean(appsLauncher);
  const [appsState, setAppsState] = useState({ available: false, running: false });
  const [appsRequest, setAppsRequest] = useState(0);
  const onAppsState = useCallback(
    (next: { available: boolean; running: boolean }) =>
      setAppsState((prev) =>
        prev.available === next.available && prev.running === next.running ? prev : next,
      ),
    [],
  );
  // A narrow phone: @ suggestions sit above the keyboard as pills.
  const phone = useMediaQuery(BELOW_SM_QUERY, false);
  // The one-row composer on a phone, under the redesign: the +, the field,
  // emoji and Send. Formatting and GIF move into the + menu.
  const phoneRow = redesign && phone && oneRow;
  // Where index.css forces fields to 16px (iOS zooms the page below that).
  // Under the redesign the field follows the chat size, never below 16 there.
  const zoomGuard = useMediaQuery(`${BELOW_SM_QUERY}, (pointer: coarse)`, false);
  const fieldFontSize = redesign
    ? zoomGuard
      ? "max(16px, var(--chat-font-size))"
      : "var(--chat-font-size)"
    : undefined;
  const formRef = useRef<HTMLFormElement>(null);
  // Under the redesign at sm and up the pickers open over their own button,
  // right edges aligned, inside the pane. A phone keeps the full width.
  const anchorPickers = redesign && !phone;
  const pickerAlignEndTo = useCallback(() => {
    const form = formRef.current;
    const button = form?.querySelector<HTMLElement>("[data-composer-emoji]");
    return anchorPickers && form && button ? { anchor: button, bounds: form } : null;
  }, [anchorPickers]);
  // The GIF picker is positioned in the form, so its right offset is a
  // variable on the form, measured when it opens.
  const [gifRight, setGifRight] = useState<number | null>(null);
  const inputPlaceholder = placeholder ?? t("composer.placeholderFallback");
  // The draft outlives the mount: App remounts this component per channel,
  // so what was typed here is read back when the channel is reopened and
  // written on every change. See `composer-drafts.ts`.
  const [body, setBody] = useState(() => (channelId ? readDraft(channelId) : ""));
  const [caret, setCaret] = useState(() => (channelId ? readDraft(channelId).length : 0));
  const [composerBox, setComposerBox] = useState({
    height: COMPOSER_CONTROL_PX,
    lineHeight: COMPOSER_CONTROL_PX,
    paddingY: 0,
    overflowY: "hidden" as "hidden" | "auto",
  });
  const [isPickerOpen, setIsPickerOpen] = useState(false);
  const [isGifPickerOpen, setIsGifPickerOpen] = useState(false);
  const [isPollComposerOpen, setIsPollComposerOpen] = useState(false);
  const [isInsertMenuOpen, setIsInsertMenuOpen] = useState(false);
  const [callHintHost, setCallHintHost] = useState<HTMLElement | null>(null);
  const [isFormatBarOpen, setIsFormatBarOpen] = useState(false);
  const formatHintEnabled = useFeatureHintEnabled("composerFormat");
  const [gifQuery, setGifQuery] = useState("");
  const [isGifSearchEnabled, setIsGifSearchEnabled] = useState(false);
  const [attachmentLimits, setAttachmentLimits] = useState<{
    enabled: boolean;
    maxBytes: number;
  } | null>(null);
  const [pending, setPending] = useState<PendingAttachment[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [feedback, setFeedback] = useState<SlashFeedback | null>(null);
  // Under the redesign: the count blinks when Enter is refused past the
  // limit, a paste that crossed the limit offers a .txt, and a selection
  // raises the format bar over the field.
  const [countFlash, setCountFlash] = useState(false);
  const countFlashTimer = useRef<number | null>(null);
  // `pasted` is the text right after the paste. Any later edit drops the
  // offer, so undoing it can never erase what was typed since.
  const [pasteOffer, setPasteOffer] = useState<{ previous: string; pasted: string | null } | null>(null);
  const [hasSelection, setHasSelection] = useState(false);
  const [isRunningSlash, setIsRunningSlash] = useState(false);
  const [menuDismissed, setMenuDismissed] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [holdAnnouncement, setHoldAnnouncement] = useState("");
  const [mentionConfirmKey, setMentionConfirmKey] = useState<
    | "composer.confirmEveryone"
    | "composer.confirmHere"
    | "composer.confirmEveryoneHere"
    | null
  >(null);
  const announcedHoldRef = useRef<number | null>(null);
  const holdHintId = useId();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const formatFromPointerRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const insertMenuRef = useRef<HTMLDivElement>(null);
  /** Lets the insert effect append without listing the draft as a dependency. */
  const bodyRef = useRef(body);
  bodyRef.current = body;
  /** Read by handlers and by the unmount cleanup, neither of which may re-run. */
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const uploadsRef = useRef(new Map<string, AbortController>());
  /** Each running upload's result, so a send under the redesign can carry it. */
  const uploadDoneRef = useRef(new Map<string, UploadDone>());

  useEffect(() => {
    if (!slowModeUntil || slowModeUntil <= Date.now()) {
      return;
    }
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [slowModeUntil]);

  const slowModeRemaining = remainingWaitSeconds(slowModeUntil, now);
  // Voice notes. Absent (flag off, no storage, no recorder) and nothing here
  // changes: the send button stays the send button.
  const voiceNote = useVoiceNoteComposer({
    channelId,
    serverId: voiceNotesServerId,
    allowed: variant !== "stream" && !disabled && embedded === null,
    onSend: (noteBody, noteAttachments) => onSend(noteBody, noteAttachments),
    onFeedback: (tone, message) => setFeedback({ tone, message }),
    onDone: () => inputRef.current?.focus(),
  });
  const voiceNoteActive = voiceNote.phase.kind !== "idle";
  const voiceNoteHolding =
    (voiceNote.phase.kind === "recording" || voiceNote.phase.kind === "starting") &&
    voiceNote.phase.mode === "hold";

  // Coalesced: a write per keystroke would serialise every draft on the
  // input hot path. The draft lands a moment after typing pauses, and the
  // unmount (a channel switch, since App keys this component by channel)
  // writes whatever is in the box right away.
  useEffect(() => {
    if (!channelId) {
      return;
    }
    const id = setTimeout(() => writeDraft(channelId, body), DRAFT_WRITE_DELAY_MS);
    return () => clearTimeout(id);
  }, [channelId, body]);
  useEffect(() => {
    if (!channelId) {
      return;
    }
    return () => {
      writeDraft(channelId, bodyRef.current);
    };
  }, [channelId]);

  useEffect(() => {
    if (isFormatBarOpen) {
      rememberFeatureHint("composerFormat");
    }
  }, [isFormatBarOpen]);

  // Tells the hint queue (`lib/hint-quiet.ts`) whether somebody is in the
  // middle of a message: focus in the box, or text waiting in it. App cannot
  // read either, the composer owns its value. A report is two booleans and
  // never the text.
  const activityRef = useRef<ReturnType<typeof registerComposerActivity> | null>(
    null,
  );
  useEffect(() => {
    const activity = registerComposerActivity();
    activityRef.current = activity;
    return () => {
      activity.release();
      activityRef.current = null;
    };
  }, []);
  useEffect(() => {
    activityRef.current?.report({ draft: body.trim() !== "" });
  }, [body]);

  useEffect(() => {
    if (!slowModeUntil || slowModeUntil <= Date.now()) {
      announcedHoldRef.current = null;
      setHoldAnnouncement("");
      return;
    }
    if (announcedHoldRef.current === slowModeUntil) {
      return;
    }
    announcedHoldRef.current = slowModeUntil;
    const seconds = remainingWaitSeconds(slowModeUntil);
    setHoldAnnouncement(translateMessage("composer.slowMode", { seconds }));
  }, [slowModeUntil]);

  const rollPresets = useMemo(() => {
    if (!isRollPresetMenu(body)) {
      return [];
    }
    return filterRollPresets((parseSlashInput(body)?.args ?? "").trim());
  }, [body]);
  const rollArg = isRollPresetMenu(body)
    ? (parseSlashInput(body)?.args ?? "").trim()
    : "";
  const rollPresetOpen =
    Boolean(slashContext) &&
    !menuDismissed &&
    isRollPresetMenu(body) &&
    (rollArg === "" || rollPresets.length > 0);
  const slashOpen =
    Boolean(slashContext) &&
    !menuDismissed &&
    (rollPresetOpen || (isSlashMenuOpen(body) && !isRollPresetMenu(body)));
  const slashMatches = useMemo(
    () =>
      slashOpen && !rollPresetOpen
        ? filterSlashCommands(getSlashQuery(body))
        : [],
    [body, rollPresetOpen, slashOpen],
  );

  // Slash wins when both could apply: a command can only start at position 0,
  // where an `@` can never be preceded by whitespace anyway.
  const mentionQuery = useMemo(
    () => (slashOpen || menuDismissed ? null : findMentionQuery(body, caret)),
    [body, caret, menuDismissed, slashOpen],
  );
  const mentionMatches = useMemo(
    () =>
      mentionQuery
        ? filterMentionCandidates(mentionCandidates, mentionQuery.query)
        : [],
    [mentionCandidates, mentionQuery],
  );

  const emojiQuery = useMemo(
    () =>
      slashOpen || menuDismissed || mentionQuery
        ? null
        : findEmojiQuery(body, caret),
    [body, caret, menuDismissed, mentionQuery, slashOpen],
  );
  const serverEmoji = useServerEmoji(voiceNotesServerId)?.emoji ?? null;
  const emojiMatches = useMemo(() => {
    if (!emojiQuery) {
      return [];
    }
    // The server's own emoji first: they are what someone typing `:po` in
    // this server is most likely after, and the built-in list is short.
    const custom = filterCustomEmoji(emojiQuery.query, serverEmoji).map((emoji) => ({
      name: emoji.name,
      emoji: `:${emoji.name}:`,
      custom: emoji,
    }));
    const builtIn = filterEmojiShortcodes(emojiQuery.query).map((entry) => ({
      ...entry,
      custom: null,
    }));
    return [...custom, ...builtIn].slice(0, 8);
  }, [emojiQuery, serverEmoji]);
  const expandBody = useCallback(
    (text: string) => expandEmojiShortcodes(expandCustomEmoji(text, serverEmoji)),
    [serverEmoji],
  );

  const isUploading = pending.some((item) => item.status === "uploading");
  const readyCount = pending.filter((item) => item.status === "ready").length;
  // Embedded in a form (the forum's Novo post), the toolbar sits under the
  // field with room to spare, so on a phone its buttons are a full 44px
  // finger target rather than 32 (forum QA P17). The chat composer keeps its
  // 32px row beside the field.
  const iconButtonClass = cn(
    COMPOSER_ICON_BUTTON,
    embedded && "max-sm:h-11 max-sm:w-11",
    phoneRow && COMPOSER_PHONE_HIT,
  );
  // Something Send would send. On a phone under the redesign Send is drawn
  // only then (or while slow mode counts down); elsewhere it is always drawn
  // and this is what enables it.
  const hasSendable =
    !composerBodyIsEmpty(body) || readyCount > 0 || (redesign && isUploading);
  const showSend = !phoneRow || hasSendable || slowModeRemaining > 0;
  // Embedded: the form reads the text and the files from here, through a ref
  // so a new callback identity per render does not report twice.
  const embeddedRef = useRef(embedded);
  embeddedRef.current = embedded;
  useEffect(() => {
    const host = embeddedRef.current;
    if (!host) {
      return;
    }
    const trimmed = body.trim();
    host.onChange({
      body: trimmed ? expandBody(trimmed) : "",
      attachments: pending
        .filter((item) => item.status === "ready" && item.attachmentId)
        .map((item) => ({
          attachmentId: item.attachmentId!,
          filename: item.filename,
          contentType: item.contentType,
          byteSize: item.byteSize,
          width: item.width,
          height: item.height,
          previewUrl: item.previewUrl,
        })),
      uploading: pending.some((item) => item.status === "uploading"),
    });
  }, [body, pending, expandBody]);
  const isAttachmentsEnabled = Boolean(attachmentLimits?.enabled && channelId);

  const menuKind: "slash" | "mention" | "emoji" | null = slashOpen
    ? "slash"
    : mentionMatches.length > 0
      ? "mention"
      : emojiMatches.length > 0
        ? "emoji"
        : null;
  const menuCount =
    menuKind === "slash"
      ? rollPresetOpen
        ? rollPresets.length
        : slashMatches.length
      : menuKind === "mention"
        ? mentionMatches.length
        : emojiMatches.length;

  const FeedbackIcon = feedback ? FEEDBACK_ICONS[feedback.tone] : null;

  const options: AutocompleteOption[] = useMemo(() => {
    if (menuKind === "slash" && rollPresetOpen) {
      return rollPresets.map((preset) => {
        const hint =
          "hintKey" in preset && preset.hintKey ? t(preset.hintKey) : null;
        const name = t(preset.labelKey);
        return {
          id: preset.notation,
          leading: <RollDiePreview notation={preset.notation} />,
          // The die and its notation are the cell; "20-sided die" is the
          // accessible name and the tooltip. Printing that sentence on eight
          // full-width rows is what made this menu taller than the pane it
          // opens in, and the drawing says the same thing faster.
          primary: preset.notation,
          label: hint ? `${name} · ${hint}` : name,
        };
      });
    }
    if (menuKind === "slash") {
      return slashMatches.map((command) => {
        const Icon = SLASH_COMMAND_ICONS[command.name] ?? Terminal;
        // "/roll [2d6+3]" → "[2d6+3]": the name is already the primary label,
        // so only the argument shape is worth repeating.
        const argsHint = command.usage.replace(`/${command.name}`, "").trim();
        return {
          id: command.name,
          leading: (
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-surface-3 text-text-muted">
              <Icon className="h-3.5 w-3.5" aria-hidden />
            </span>
          ),
          primary: (
            <span className="font-mono">
              /{command.name}
              {argsHint && (
                <span className="ml-1.5 font-normal text-text-muted">
                  {argsHint}
                </span>
              )}
            </span>
          ),
          secondary: command.description,
        };
      });
    }
    if (menuKind === "mention") {
      return mentionMatches.map((member) => ({
        id: member.id,
        primary: `@${member.username}`,
        // A phone's pill names the person; @everyone and a role keep the @.
        short:
          member.mentionKind === "mass" || member.mentionKind === "role"
            ? `@${member.username}`
            : member.displayName,
        // Under the redesign a mass or role mention says how many it reaches.
        secondary:
          redesign && member.reach !== undefined && member.mentionKind === "mass"
            ? t("composer.mentionReach", { count: member.reach })
            : redesign && member.reach !== undefined && member.mentionKind === "role"
              ? t("composer.roleMembers", { count: member.reach })
              : member.displayName,
        leading: (
          <UserAvatar
            name={member.displayName}
            avatarUrl={member.avatarUrl}
            className="h-5 w-5"
            fallbackClassName="bg-surface-3 text-[10px] text-text"
            rounded="full"
          />
        ),
      }));
    }
    if (menuKind === "emoji") {
      return emojiMatches.map((entry) => ({
        id: entry.custom ? `custom:${entry.custom.id}` : entry.name,
        primary: entry.custom ? <CustomEmojiImage emoji={entry.custom} /> : entry.emoji,
        secondary: `:${entry.name}:`,
      }));
    }
    return [];
  }, [emojiMatches, menuKind, mentionMatches, redesign, rollPresetOpen, rollPresets, slashMatches, t]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [body, caret]);

  // Offering a GIF button on a deployment with no provider key would only ever
  // open a panel that errors, so the answer is awaited before it appears.
  useEffect(() => {
    let active = true;
    void loadGifSearchEnabled().then((enabled) => {
      if (active) {
        setIsGifSearchEnabled(enabled);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  // Same shape, same reason: with no bucket configured there is nothing to
  // upload to, so the paperclip never appears rather than failing on use.
  useEffect(() => {
    let active = true;
    void loadAttachmentConfig().then((config) => {
      if (active) {
        setAttachmentLimits(config);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  // The composer is remounted per channel, so unmount is also "you switched
  // channels": every in-flight upload is abandoned and every object URL still
  // owned here is released. Anything already sent has left this list.
  useEffect(() => {
    const uploads = uploadsRef.current;
    return () => {
      for (const controller of uploads.values()) {
        controller.abort();
      }
      uploads.clear();
      for (const item of pendingRef.current) {
        revokePreviewUrl(item.previewUrl);
      }
    };
  }, []);

  // Gecko ignores `line-height` on a padded textarea the way Chromium does:
  // the placeholder sits on the top padding and the rest of the 40px box is
  // empty, which is the "misaligned" composer in Zen. Resting metrics use a
  // 40px line box and no vertical padding so one line is centered. Wrapped
  // drafts switch to 8px + 20px lines. Empty always stays 40px so a large
  // Gecko scrollHeight (or a user drag if resize leaks) cannot stick.
  useLayoutEffect(() => {
    const node = inputRef.current;
    if (!node) {
      return;
    }
    node.style.resize = "none";
    node.style.minHeight = `${COMPOSER_CONTROL_PX}px`;
    node.style.overflowY = "hidden";

    const applyResting = () => {
      node.style.lineHeight = `${COMPOSER_CONTROL_PX}px`;
      node.style.paddingTop = "0px";
      node.style.paddingBottom = "0px";
      node.style.height = `${COMPOSER_CONTROL_PX}px`;
    };

    if (!body) {
      applyResting();
      setComposerBox({
        height: COMPOSER_CONTROL_PX,
        lineHeight: COMPOSER_CONTROL_PX,
        paddingY: 0,
        overflowY: "hidden",
      });
      return;
    }

    // Under the redesign the field is at the chat size, so its wrapped line
    // box follows that size; the old look keeps 20px.
    const linePx = redesign
      ? fieldLineHeightPx(parseFloat(getComputedStyle(node).fontSize), COMPOSER_LINE_PX)
      : COMPOSER_LINE_PX;
    node.style.lineHeight = `${linePx}px`;
    node.style.paddingTop = `${COMPOSER_PAD_Y_PX}px`;
    node.style.paddingBottom = `${COMPOSER_PAD_Y_PX}px`;
    node.style.height = "0px";
    const hasBreak = body.includes("\n");
    const minHeight = hasBreak
      ? COMPOSER_PAD_Y_PX * 2 + linePx * 2
      : COMPOSER_CONTROL_PX;
    const next = Math.min(
      Math.max(node.scrollHeight, minHeight),
      MAX_COMPOSER_HEIGHT_PX,
    );
    // One line rests at the control height with the text centred. Under the
    // redesign "one line" is asked of the measured lines, since a large chat
    // size's padded line is taller than the control.
    const oneLine = redesign
      ? singleLineFits(node.scrollHeight, COMPOSER_PAD_Y_PX, linePx, COMPOSER_CONTROL_PX)
      : next <= COMPOSER_CONTROL_PX;
    if (oneLine && !hasBreak) {
      applyResting();
      setComposerBox({
        height: COMPOSER_CONTROL_PX,
        lineHeight: COMPOSER_CONTROL_PX,
        paddingY: 0,
        overflowY: "hidden",
      });
      return;
    }
    node.style.height = `${next}px`;
    const overflowY = next >= MAX_COMPOSER_HEIGHT_PX ? "auto" : "hidden";
    node.style.overflowY = overflowY;
    setComposerBox({
      height: next,
      lineHeight: linePx,
      paddingY: COMPOSER_PAD_Y_PX,
      overflowY,
    });
    // The width moves with Send on a phone and the size with the zoom guard.
  }, [body, redesign, fieldFontSize, showSend]);

  useEffect(() => {
    if (!insertText) {
      return;
    }
    const prev = bodyRef.current;
    const needsSpace = prev.length > 0 && !prev.endsWith(" ");
    const next = `${prev}${needsSpace ? " " : ""}${insertText} `;
    setBody(next);
    setCaret(next.length);
    onInsertConsumed?.();
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [insertText, onInsertConsumed]);

  // Picking a reply from the message list should leave the user typing, not
  // hunting for the box they are meant to type in.
  useEffect(() => {
    if (!replyTarget) {
      return;
    }
    inputRef.current?.focus();
    // "Responder" in the message's context menu runs while the menu's focus
    // trap is still up, which pulls this focus straight back; the menu is
    // gone by the next frame, so ask again then.
    const frame = requestAnimationFrame(() => {
      const input = inputRef.current;
      if (input && document.activeElement !== input) {
        input.focus();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [replyTarget]);

  useEffect(() => {
    if (!feedback) {
      return;
    }
    const timer = window.setTimeout(() => setFeedback(null), 5000);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  useEffect(() => {
    if (!isInsertMenuOpen) {
      return;
    }
    function closeIfOutside(event: PointerEvent) {
      if (insertMenuRef.current?.contains(event.target as Node)) {
        return;
      }
      setIsInsertMenuOpen(false);
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setIsInsertMenuOpen(false);
      }
    }
    document.addEventListener("pointerdown", closeIfOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeIfOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [isInsertMenuOpen]);

  function applyComposerFormat(kind: FormattingMarker | BlockFormat) {
    const input = inputRef.current;
    if (!input || disabled || isRunningSlash) {
      return;
    }
    // Read the range before focus(). Some browsers move the caret to the end
    // when a blurred textarea is focused, which would wrap the wrong span
    // and make a second tap nest instead of unwrap.
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? input.value.length;
    input.focus();
    input.setSelectionRange(start, end);
    const edit = isBlockFormat(kind)
      ? toggleBlockFormatting(input.value, start, end, kind)
      : toggleFormatting(input.value, start, end, kind);
    applyFormattingEdit(input, edit);
    setBody(input.value);
    setCaret(edit.selectionStart);
    requestAnimationFrame(() => {
      const live = inputRef.current;
      if (!live) {
        return;
      }
      live.focus();
      live.setSelectionRange(edit.selectionStart, edit.selectionEnd);
      setCaret(edit.selectionStart);
    });
  }

  function syncCaret(input: HTMLTextAreaElement) {
    setCaret(input.selectionStart ?? input.value.length);
    setHasSelection(
      input.selectionStart !== null &&
        input.selectionEnd !== null &&
        input.selectionEnd > input.selectionStart,
    );
  }

  /** Past the limit: the text goes out as a .txt instead. */
  // Only the main composer has the count, the paste offer and send as file.
  // The forum and watch party composers keep the hard cap.
  const liftsLimit = redesign && !embedded && variant !== "stream";
  const overLimit = liftsLimit && body.length > MESSAGE_MAX_LENGTH;
  function sendBodyAsFile() {
    if (!body) {
      return;
    }
    // Refused (the attachment cap, say): the text stays, and the strip says why.
    if (addFiles([textAsFile(body, t("composer.pastedFileName"))]) === 0) {
      return;
    }
    // The file is the only copy once the box is empty. If its upload fails the
    // text comes back, ahead of anything typed since. A removed chip does not.
    const text = body;
    void [...uploadDoneRef.current.values()].pop()?.catch((error: unknown) => {
      if (!(error instanceof AttachmentAbortError)) {
        setBody((now) => (now ? `${text}\n${now}` : text));
      }
    });
    setBody("");
    setCaret(0);
    setPasteOffer(null);
    inputRef.current?.focus();
  }
  function refuseOverLimit() {
    setCountFlash(true);
    if (countFlashTimer.current !== null) {
      window.clearTimeout(countFlashTimer.current);
    }
    countFlashTimer.current = window.setTimeout(() => setCountFlash(false), 600);
  }

  /** Put the caret back where the edit left it, after React repaints. */
  function restoreCaret(position: number) {
    requestAnimationFrame(() => {
      const input = inputRef.current;
      if (!input) {
        return;
      }
      input.focus();
      input.setSelectionRange(position, position);
      setCaret(position);
    });
  }

  function insertEmoji(emoji: string) {
    const input = inputRef.current;
    if (!input) {
      setBody((prev) => prev + emoji);
      return;
    }

    const start = input.selectionStart ?? body.length;
    const end = input.selectionEnd ?? body.length;
    setBody(body.slice(0, start) + emoji + body.slice(end));
    restoreCaret(start + emoji.length);
  }

  /**
   * A picked GIF is staged like any other attachment rather than sent on the
   * spot. Sending immediately meant the pick was final — no way to see what you
   * actually chose at full size, no way to say anything alongside it, and a
   * misclick was a message. Staging also puts the GIF on the attachment path,
   * which is what lets it carry a caption and be edited later without the URL
   * ever being the message.
   */
  async function stageGif(gif: Gif) {
    setIsGifPickerOpen(false);
    if (!channelId) {
      return;
    }
    const localId = nextLocalId();
    setPending((list) => [
      ...list,
      {
        localId,
        filename: gif.title || "GIF",
        contentType: "image/gif",
        // Not our bytes and never counted against the cap; the chip shows a
        // dimension rather than a size for these.
        byteSize: 0,
        previewUrl: gif.previewUrl,
        status: "uploading",
        progress: 0,
        attachmentId: null,
        width: gif.width,
        height: gif.height,
        error: null,
      },
    ]);

    const done = createGifAttachment(channelId, {
      url: gif.url,
      width: gif.width,
      height: gif.height,
      title: gif.title,
    }).then(({ attachment }) => ({
      attachmentId: attachment.id,
      width: gif.width,
      height: gif.height,
    }));
    uploadDoneRef.current.set(localId, done);
    try {
      const { attachmentId } = await done;
      updatePending(localId, {
        status: "ready",
        progress: 1,
        attachmentId,
      });
    } catch (error) {
      uploadDoneRef.current.delete(localId);
      updatePending(localId, {
        status: "failed",
        error: error instanceof Error ? error.message : t("composer.gifFailed"),
      });
    }
  }

  function updatePending(
    localId: string,
    patch: Partial<PendingAttachment>,
  ) {
    setPending((list) =>
      list.map((item) =>
        item.localId === localId ? { ...item, ...patch } : item,
      ),
    );
  }

  function startUpload(targetChannelId: string, selected: AcceptedFile) {
    const localId = nextLocalId();
    const controller = new AbortController();
    uploadsRef.current.set(localId, controller);
    // Created up front, not on completion: the thumbnail is the confirmation
    // that the right file was picked, and it has to be there before the upload
    // finishes rather than after.
    const previewUrl = createPreviewUrl(selected.file);

    setPending((list) => [
      ...list,
      {
        localId,
        filename: selected.filename,
        contentType: selected.contentType,
        byteSize: selected.file.size,
        previewUrl,
        status: "uploading",
        progress: 0,
        attachmentId: null,
        width: null,
        height: null,
        error: null,
      },
    ]);

    const done = uploadAttachment(targetChannelId, selected, {
      signal: controller.signal,
      onProgress: (fraction) => updatePending(localId, { progress: fraction }),
    });
    uploadDoneRef.current.set(localId, done);
    void done
      .then((uploaded) =>
        updatePending(localId, {
          status: "ready",
          progress: 1,
          attachmentId: uploaded.attachmentId,
          width: uploaded.width,
          height: uploaded.height,
        }),
      )
      .catch((error: unknown) => {
        // A cancel already removed the chip and revoked its URL; re-adding an
        // error to a row that is gone would resurrect it.
        uploadDoneRef.current.delete(localId);
        if (error instanceof AttachmentAbortError) {
          return;
        }
        updatePending(localId, {
          status: "failed",
          error: error instanceof Error ? error.message : t("composer.uploadFailed"),
        });
      })
      .finally(() => {
        uploadsRef.current.delete(localId);
        // A landed upload keeps its entry until it is sent or removed: "ready"
        // only arrives on the next commit, and an Enter in between still needs
        // the promise to send the file with the message.
      });
  }

  /** Starts the uploads it can and returns how many it took. */
  function addFiles(files: File[], folders: string[] = []): number {
    if (!channelId || !attachmentLimits?.enabled) {
      return 0;
    }
    if (files.length === 0 && folders.length === 0) {
      return 0;
    }
    const { accepted, rejected } = selectAttachments(files, {
      existingCount: pendingRef.current.length,
      maxBytes: attachmentLimits.maxBytes,
    });
    const problems = rejected.map((item) => `${item.filename}: ${item.reason}`);
    // A dropped folder cannot be uploaded and must not vanish: say so, and say
    // what to do instead.
    if (folders.length > 0) {
      problems.push(
        folders.length === 1
          ? t("composer.dropFolder_one", { name: folders[0] })
          : t("composer.dropFolder_other", { count: folders.length }),
      );
    }
    if (problems.length > 0) {
      // Reuses the slash-command feedback strip: it already self-clears, and a
      // second error surface in the same three inches of screen helps nobody.
      setFeedback({ tone: "error", message: problems.join("\n") });
    }
    for (const selected of accepted) {
      startUpload(channelId, selected);
    }
    return accepted.length;
  }

  /**
   * `addFiles` closes over state and so has a new identity every render. Listing
   * it in the drop effect's deps would re-run that effect constantly — the same
   * remount-storm shape the Clerk token getter caused.
   */
  const addFilesRef = useRef(addFiles);
  addFilesRef.current = addFiles;

  useEffect(() => {
    if (!droppedItems) {
      return;
    }
    addFilesRef.current(droppedItems.files, droppedItems.folders);
    onDroppedItemsConsumed?.();
  }, [droppedItems, onDroppedItemsConsumed]);

  function removeAttachment(localId: string) {
    const target = pendingRef.current.find((item) => item.localId === localId);
    uploadsRef.current.get(localId)?.abort();
    uploadsRef.current.delete(localId);
    uploadDoneRef.current.delete(localId);
    if (target) {
      revokePreviewUrl(target.previewUrl);
    }
    setPending((list) => list.filter((item) => item.localId !== localId));
  }

  /**
   * Screenshot paste — the single action this whole feature exists for.
   *
   * The default has to be prevented: the clipboard carries the image *and* an
   * HTML fragment wrapping it, so letting the paste through would drop markup
   * into the textarea alongside the upload.
   */
  function handlePaste(event: React.ClipboardEvent<HTMLTextAreaElement>) {
    if (liftsLimit) {
      const text = event.clipboardData.getData("text/plain");
      const input = event.currentTarget;
      const replaced = (input.selectionEnd ?? 0) - (input.selectionStart ?? 0);
      if (text && body.length - replaced + text.length > MESSAGE_MAX_LENGTH) {
        setPasteOffer({ previous: body, pasted: null });
      }
    }
    if (!channelId || !attachmentLimits?.enabled) {
      return;
    }
    const { files } = readDroppedItems(event.clipboardData);
    if (files.length === 0) {
      return;
    }
    event.preventDefault();
    addFiles(files);
  }

  function applySlashSelection(command: SlashCommandMeta) {
    const next = command.takesArgs ? `/${command.name} ` : `/${command.name}`;
    setBody(next);
    restoreCaret(next.length);
  }

  function applyMentionSelection(index: number) {
    const member = mentionMatches[index];
    if (!member?.username || !mentionQuery) {
      return;
    }
    const next = applyMention(body, mentionQuery, member.username);
    setBody(next.value);
    restoreCaret(next.caret);
  }

  function applyEmojiSelection(index: number) {
    const entry = emojiMatches[index];
    if (!entry || !emojiQuery) {
      return;
    }
    const next = applyEmojiShortcode(body, emojiQuery, entry.emoji);
    setBody(next.value);
    restoreCaret(next.caret);
  }

  /** Wraps in both directions, whatever the step. */
  function moveSelection(delta: number) {
    setSelectedIndex((index) => wrapSelection(index, delta, menuCount));
  }

  function applySelection(index: number) {
    if (menuKind === "mention") {
      applyMentionSelection(index);
      return;
    }
    if (menuKind === "emoji") {
      applyEmojiSelection(index);
      return;
    }
    if (rollPresetOpen) {
      const preset = rollPresets[index];
      if (!preset) {
        return;
      }
      void runSlash(`/roll ${preset.notation}`);
      return;
    }
    const command = slashMatches[index];
    if (!command) {
      return;
    }
    if (command.takesArgs) {
      applySlashSelection(command);
      return;
    }
    void runSlash(`/${command.name}`);
  }

  async function runSlash(value: string) {
    if (!slashContext || isRunningSlash) {
      return;
    }
    setIsRunningSlash(true);
    try {
      const result = await executeSlashCommand(value, {
        sendMessage: (messageBody) => {
          onSend(expandBody(messageBody).trim());
        },
        openGifPicker: (query) => {
          setGifQuery(query);
          setIsGifPickerOpen(true);
        },
        isGifSearchEnabled,
        openPollComposer: () => {
          setIsPickerOpen(false);
          setIsGifPickerOpen(false);
          setIsPollComposerOpen(true);
        },
        ...slashContext,
      });
      if (result.feedback) {
        setFeedback(result.feedback);
      }
      if (result.kind === "ok" && result.clearComposer !== false) {
        setBody("");
        setCaret(0);
      }
    } finally {
      setIsRunningSlash(false);
      setIsPickerOpen(false);
      setIsInsertMenuOpen(false);
    }
  }

  async function handleSubmit(event?: React.FormEvent) {
    event?.preventDefault();
    if (embedded) {
      embedded.onSubmit();
      return;
    }
    if (slowModeRemaining > 0) {
      return;
    }
    if (overLimit) {
      refuseOverLimit();
      return;
    }
    const trimmed = body.trim();
    const ready = pending.filter(
      (item) => item.status === "ready" && item.attachmentId,
    );
    // Sending mid-upload would silently drop whatever had not finished, so the
    // send waits rather than sending a message the user did not compose. Under
    // the redesign it goes at once instead and carries the unfinished files
    // with it (see `commitSend`).
    if (isRunningSlash || (isUploading && !redesign)) {
      return;
    }
    if ((composerBodyIsEmpty(body) || !trimmed) && ready.length === 0 && !(redesign && isUploading)) {
      return;
    }

    if (slashContext && trimmed.startsWith("/")) {
      await runSlash(trimmed);
      return;
    }

    if (trimmed) {
      const mentions = extractMentions(trimmed);
      if (mentions.everyone || mentions.here) {
        const key =
          mentions.everyone && mentions.here
            ? "composer.confirmEveryoneHere"
            : mentions.everyone
              ? "composer.confirmEveryone"
              : "composer.confirmHere";
        setMentionConfirmKey(key);
        return;
      }
    }

    commitSend();
  }

  function abortOf(controller: AbortController | undefined): (() => void) | undefined {
    return controller ? () => controller.abort() : undefined;
  }

  function commitSend() {
    const trimmed = body.trim();
    const ready = pending.filter(
      (item) => item.status === "ready" && item.attachmentId,
    );
    // Under the redesign an upload still going travels with the message: the
    // chat controller shows it at once and sends when it lands. Handed over,
    // it is no longer this composer's to abort when the channel changes.
    const waiting = redesign
      ? pending.filter((item) => item.status === "uploading" && uploadDoneRef.current.has(item.localId))
      : [];
    onSend(
      trimmed ? expandBody(trimmed) : "",
      [
        ...ready.map((item) => ({
          attachmentId: item.attachmentId!,
          filename: item.filename,
          contentType: item.contentType,
          byteSize: item.byteSize,
          width: item.width,
          height: item.height,
          previewUrl: item.previewUrl,
        })),
        ...waiting.map((item) => ({
          attachmentId: item.localId,
          filename: item.filename,
          contentType: item.contentType,
          byteSize: item.byteSize,
          width: item.width,
          height: item.height,
          previewUrl: item.previewUrl,
          pending: uploadDoneRef.current.get(item.localId),
          abort: abortOf(uploadsRef.current.get(item.localId)),
        })),
      ],
    );
    for (const item of waiting) {
      uploadsRef.current.delete(item.localId);
    }
    for (const item of [...ready, ...waiting]) {
      uploadDoneRef.current.delete(item.localId);
    }
    // The object URLs of everything just sent now belong to the chat
    // controller, which revokes them when the real message replaces the
    // optimistic one — revoking here would blank the image it is showing.
    // Failed chips keep theirs, and stay put so the upload can be retried.
    setPending((list) => list.filter((item) => item.status === "failed"));
    setBody("");
    setCaret(0);
    setIsPickerOpen(false);
    setIsGifPickerOpen(false);
    setIsInsertMenuOpen(false);
    setMentionConfirmKey(null);
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Escape") {
      if (menuKind || isPickerOpen || isGifPickerOpen || isInsertMenuOpen || feedback) {
        event.preventDefault();
        setIsPickerOpen(false);
        setIsGifPickerOpen(false);
        setIsInsertMenuOpen(false);
        setFeedback(null);
        if (menuKind) {
          setMenuDismissed(true);
        }
        return;
      }
      if (isFormatBarOpen) {
        event.preventDefault();
        setIsFormatBarOpen(false);
        return;
      }
      // Only once nothing is layered on top: Escape backing out of the reply
      // should not also close a menu the user opened over it.
      if (replyTarget && onCancelReply) {
        event.preventDefault();
        onCancelReply();
      }
      return;
    }

    // Ctrl/Cmd+B, I, E and Ctrl/Cmd+Shift+X wrap the selection in the markdown
    // the bubble renders (see composer-formatting.ts for the table and why
    // there is no underline). Checked before Enter and the menus, and only
    // here on the textarea, so nothing else in the app loses its Cmd+B and the
    // browser keeps its own shortcuts everywhere the composer is not focused.
    // The edit goes through the browser's own text insertion rather than
    // setBody so Ctrl/Cmd+Z takes back just the markers, the same as it would
    // for typed asterisks.
    const marker = formattingMarkerForKey(event, isApplePlatform());
    if (marker) {
      event.preventDefault();
      applyComposerFormat(marker);
      return;
    }

    if (
      embedded &&
      event.key === "Enter" &&
      !(menuKind && menuCount > 0)
    ) {
      if (event.metaKey || event.ctrlKey) {
        event.preventDefault();
        embedded.onSubmit();
      }
      // Plain Enter: the textarea's own newline.
      return;
    }

    // Enter sends; Shift+Enter (and the menus, handled below) inserts a
    // newline. Inside an unclosed fence, Enter is a new line, same as Discord:
    // the fence button leaves the caret between an empty pair, and sending
    // that by accident is the trap this branch exists for.
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      !(menuKind && menuCount > 0)
    ) {
      const input = event.currentTarget;
      const caret = input.selectionStart ?? body.length;
      if (caretInsideUnclosedFence(input.value, caret)) {
        return;
      }
      event.preventDefault();
      void handleSubmit();
      return;
    }

    if (
      event.key === "ArrowUp" &&
      !event.altKey &&
      !event.shiftKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      !menuKind &&
      !isPickerOpen &&
      !isGifPickerOpen &&
      body === "" &&
      pending.length === 0
    ) {
      if (onEditLastOwn?.()) {
        event.preventDefault();
      }
      return;
    }

    if (!menuKind || menuCount === 0) {
      return;
    }

    // A list has one option per row, so down is the next option. The dice grid
    // has four, so down is the option below rather than the one beside — unless
    // a filter has left fewer dice than that, when there is no second row and
    // stepping by four would move nothing.
    const verticalStep =
      rollPresetOpen && menuCount > AUTOCOMPLETE_GRID_COLUMNS
        ? AUTOCOMPLETE_GRID_COLUMNS
        : 1;

    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveSelection(verticalStep);
      return;
    }

    if (event.key === "ArrowUp") {
      event.preventDefault();
      moveSelection(-verticalStep);
      return;
    }

    // Left and right belong to the caret, and only the grid has any use for
    // them — then only once the caret has run out of text to walk through, so
    // fixing a typo in `/roll 2d` still works. Escape closes the menu and gives
    // the keys back unconditionally.
    if (rollPresetOpen && (event.key === "ArrowRight" || event.key === "ArrowLeft")) {
      const input = event.currentTarget;
      const atEnd =
        input.selectionStart === input.value.length &&
        input.selectionEnd === input.value.length;
      if (atEnd) {
        event.preventDefault();
        moveSelection(event.key === "ArrowRight" ? 1 : -1);
      }
      return;
    }

    if (event.key === "Tab") {
      event.preventDefault();
      applySelection(selectedIndex);
      return;
    }

    if (event.key === "Enter" && !event.metaKey) {
      if (menuKind === "mention" || menuKind === "emoji") {
        event.preventDefault();
        applySelection(selectedIndex);
        return;
      }
      if (rollPresetOpen) {
        event.preventDefault();
        applySelection(selectedIndex);
        return;
      }
      const selected = slashMatches[selectedIndex];
      if (!selected) {
        return;
      }
      // Every path here must consume the Enter. The earlier send branch is
      // skipped while this menu is open, so falling through lands in the
      // textarea's default and types a newline — which is what `/help` plus
      // Enter used to do: the menu was open, the name was already complete, no
      // branch matched, and the command silently became a blank line.
      event.preventDefault();
      const query = getSlashQuery(body).toLowerCase();
      if (query !== selected.name) {
        // Half-typed: complete it. applySelection runs no-argument commands
        // outright, matching what clicking the row does.
        applySelection(selectedIndex);
        return;
      }
      if (selected.takesArgs) {
        // Fully typed and takes arguments, but none were given. Run it anyway:
        // the ones with optional arguments are valid bare, and the ones that
        // require them answer with their own usage line, which is more useful
        // than swallowing the keystroke.
        void handleSubmit();
        return;
      }
      void runSlash(`/${selected.name}`);
    }
  }

  function keepComposerFocused(event: { preventDefault: () => void }) {
    if (menuKind) {
      event.preventDefault();
    }
  }

  /* What the + adds to a message. Emoji, GIF and formatting have their own
     buttons in the row, so the menu is the two things that need a form or a
     file picker. On a phone under the redesign the row keeps only emoji, so
     formatting and GIF are rows here instead. */
  const insertItemCandidates: Array<ComposerInsertItem | null> = [
    isAttachmentsEnabled
      ? {
          id: "attach",
          label: t("composer.attach"),
          icon: Paperclip,
          glyph: PaperclipGlyph,
          onSelect: () => {
            setIsInsertMenuOpen(false);
            fileInputRef.current?.click();
          },
        }
      : null,
    slashContext
      ? {
          id: "poll",
          label: t("composer.addPoll"),
          icon: BarChart3,
          glyph: ChartBarGlyph,
          onSelect: () => {
            setIsInsertMenuOpen(false);
            setIsPickerOpen(false);
            setIsGifPickerOpen(false);
            setIsPollComposerOpen(true);
          },
        }
      : null,
    appsInMenu && appsState.available
      ? {
          id: "apps",
          label: t("composer.serverApps"),
          icon: LayoutGrid,
          glyph: SquaresFourGlyph,
          onSelect: () => {
            setIsInsertMenuOpen(false);
            setIsPickerOpen(false);
            setIsGifPickerOpen(false);
            setAppsRequest((n) => n + 1);
          },
        }
      : null,
    phoneRow && isGifSearchEnabled
      ? {
          id: "gif",
          label: t("composer.addGif"),
          glyph: GifGlyph,
          onSelect: () => {
            setIsInsertMenuOpen(false);
            setIsPickerOpen(false);
            setGifQuery("");
            setIsGifPickerOpen(true);
          },
        }
      : null,
    phoneRow
      ? {
          id: "format",
          label: t("composer.format"),
          glyph: TextAa,
          // A toggle: the row says whether the format bar is open.
          checked: isFormatBarOpen,
          onSelect: () => {
            setIsInsertMenuOpen(false);
            setIsFormatBarOpen((open) => !open);
            // Back to the field, so the keyboard comes back with the bar.
            inputRef.current?.focus();
          },
        }
      : null,
  ];
  const insertItems = insertItemCandidates.filter(
    (item): item is ComposerInsertItem => item !== null,
  );

  // One set of format buttons, for the bar inside the field and for the one
  // a selection raises over it under the redesign.
  const formatButtons = FORMAT_ACTIONS.map((action) => {
              return (
                <Tooltip key={action.id} label={t(action.labelKey)}>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    disabled={disabled || isRunningSlash}
                  onPointerDown={(event) => {
                    // Pointer, not mouse: a tap never fires mousedown, and
                    // without preventDefault the textarea blurs and loses the
                    // selection before click. Apply here so touch and pen
                    // wrap once even when the compatibility click is dropped.
                    event.preventDefault();
                    formatFromPointerRef.current = true;
                    applyComposerFormat(action.kind);
                  }}
                  onClick={() => {
                    if (formatFromPointerRef.current) {
                      formatFromPointerRef.current = false;
                      return;
                    }
                    applyComposerFormat(action.kind);
                  }}
                    className="h-7 min-w-7 flex-1 text-text-tertiary hover:text-text sm:w-7 sm:flex-none redesign:h-8 redesign:min-w-8 redesign:rounded-full redesign:text-text-secondary sm:redesign:w-8"
                  >
                    <ComposerGlyph old={action.icon} glyph={action.glyph} kind="symbol" size="sm" className="h-4 w-4" />
                  </Button>
                </Tooltip>
              );
            });
  useLayoutEffect(() => {
    if (!isGifPickerOpen || !anchorPickers) {
      setGifRight(null);
      return;
    }
    function place() {
      const form = formRef.current;
      const button = form?.querySelector<HTMLElement>("[data-composer-gif]");
      if (!form || !button) {
        setGifRight(null);
        return;
      }
      setGifRight(
        alignPanelEnd(button.getBoundingClientRect().right, form.getBoundingClientRect(), GIF_PICKER_WIDTH_PX)
          .right,
      );
    }
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [isGifPickerOpen, anchorPickers]);

  // Under the redesign the format preview shows only when it says something
  // the field does not: markup the bubble draws differently.
  const showFieldPreview = redesign && isFormatBarOpen && draftNeedsPreview(body);
  const showSelectionFormatBar =
    redesign && hasSelection && menuKind === null && !isFormatBarOpen && !embedded && variant !== "stream" && !disabled;
  // Only where a file can go: without attachments the red count says enough.
  const showPasteOffer =
    redesign &&
    pasteOffer !== null &&
    (pasteOffer.pasted === null || pasteOffer.pasted === body) &&
    overLimit &&
    !embedded &&
    isAttachmentsEnabled;

  return (
    <form
      ref={formRef}
      data-chat-composer=""
      onSubmit={(event) => void handleSubmit(event)}
      // The one-row composer ends level with the user card beside it, which
      // sits 0.5rem above the home indicator plus its 1px border.
      className={cn(COMPOSER_FORM_CLASS, oneRow && "redesign:[--safe-pb-min:calc(0.5rem+1px)]")}
      style={
        gifRight === null
          ? undefined
          : ({ "--composer-gif-right": `${gifRight}px` } as CSSProperties)
      }
    >
      {/* The call's coachmarks, above the WHOLE composer. The dock cannot
          hang them itself: its row animates open by collapsing and has to
          be `overflow-hidden`, and the queue panel sits above it in the
          same well, so a card anchored there was either clipped away or
          laid over the field it names. */}
      <div
        ref={setCallHintHost}
        className="pointer-events-none absolute bottom-full left-3 right-3 z-30 mb-2 sm:left-4 sm:right-4 [&>*]:pointer-events-auto"
      />
      <VoiceNoteTranscriptionNotice
        recording={voiceNoteActive}
        serverId={voiceNotesServerId}
      />
      {formatHintEnabled && !isFormatBarOpen && !feedback && !voiceNoteActive && (
        <div className="absolute bottom-full left-3 z-20 mb-2 sm:left-4">
          <FeatureHint
            id="composerFormat"
            enabled
            body={t("featureHint.composerFormat.body", {
              control: t("featureHint.composerFormat.aa"),
            })}
          />
        </div>
      )}
      {menuKind && (
        <AutocompleteMenu
          id={MENU_ID}
          label={
            menuKind === "mention"
              ? t("composer.members")
              : menuKind === "emoji"
                ? t("composer.emoji")
                : rollPresetOpen
                  ? t("composer.dice")
                  : t("composer.slashCommands")
          }
          heading={
            menuKind === "mention"
              ? t("composer.members")
              : menuKind === "emoji"
                ? t("composer.emoji")
                : rollPresetOpen
                  ? t("composer.dice")
                  : t("composer.commands")
          }
          emptyLabel={
            menuKind === "emoji" ? t("composer.noEmoji") : t("composer.noCommands")
          }
          options={options}
          selectedIndex={selectedIndex}
          layout={
            rollPresetOpen
              ? "grid"
              : redesign && phone && menuKind === "mention"
                ? "pills"
                : "list"
          }
          onSelect={applySelection}
          onHover={setSelectedIndex}
        />
      )}
      {isPickerOpen && !menuKind && (
        <EmojiPickerPanel
          onSelect={insertEmoji}
          onClose={() => setIsPickerOpen(false)}
          customEmoji={serverEmoji}
          alignEndTo={pickerAlignEndTo}
        />
      )}
      {isGifPickerOpen && !menuKind && (
        <GifPickerPanel
          className={cn(
            "absolute bottom-[calc(100%-0.25rem)] left-3 sm:left-4",
            // Under the redesign at sm and up: right edge on the GIF button.
            gifRight !== null && "redesign:sm:left-auto redesign:sm:right-[var(--composer-gif-right)]",
            // On a phone under the redesign it opens from the + menu and takes
            // the composer's width rather than running off the screen.
            phoneRow && "right-3 w-auto",
          )}
          initialQuery={gifQuery}
          onSelect={stageGif}
          onClose={() => setIsGifPickerOpen(false)}
        />
      )}
      {/*
        Out of flow on purpose. An in-flow strip (the old "Coin flipped"
        banner) shoved the composer down for five seconds, then jumped it
        back. Errors and /help still need a place to land; they overlay the
        last messages instead of moving the input.
      */}
      {!feedback && <VoiceNoteUndo controller={voiceNote} />}
      {feedback && FeedbackIcon && (
        <div
          className={cn(
            "absolute bottom-full left-3 right-3 z-20 mb-2 flex items-start gap-2 rounded-md border px-2.5 py-1.5 text-xs shadow-[var(--shadow-popover)] sm:left-4 sm:right-4",
            feedback.tone === "error" &&
              "border-danger/40 bg-ink-2 text-danger",
            feedback.tone === "success" &&
              "border-signal/40 bg-ink-2 text-signal",
            feedback.tone === "info" &&
              "border-ink-4 bg-ink-2 text-paper-muted",
            // Under the redesign it floats on the popover surface; the tone
            // is the glyph's colour, the words stay readable text.
            "redesign:items-center redesign:gap-2.5 redesign:rounded-[var(--radius-card)] redesign:border-[color:var(--popover-border)] redesign:bg-[color:var(--popover-surface)] redesign:px-3.5 redesign:py-2.5 redesign:text-[0.8125rem] redesign:text-text redesign:shadow-[var(--popover-shadow)]",
          )}
          role="status"
        >
          <FeedbackIcon className="mt-px h-3.5 w-3.5 shrink-0 redesign:hidden" aria-hidden />
          <Glyph
            icon={FEEDBACK_GLYPHS[feedback.tone]}
            size="sm"
            className={cn(
              "hidden redesign:block",
              feedback.tone === "error" && "text-danger",
              feedback.tone === "success" && "text-success",
              feedback.tone === "info" && "text-text-secondary",
            )}
          />
          <span className="min-w-0 flex-1 whitespace-pre-wrap">
            {feedback.message}
          </span>
        </div>
      )}
        {isAttachmentsEnabled && (
          <input
            ref={fileInputRef}
            type="file"
            multiple
            // Greys out everything that would only be rejected on the way
            // back. It is a filter in the OS picker and nothing more — a drop
            // or a paste bypasses it entirely, so `selectAttachments` is
            // still the check that counts.
            accept={ATTACHMENT_MIME_ALLOWLIST.join(",")}
            className="hidden"
            onChange={(event) => {
              addFiles([...(event.target.files ?? [])]);
              // Cleared so that picking the same file twice in a row still
              // fires a change event the second time.
              event.target.value = "";
            }}
          />
        )}
      {/*
        ONE FIELD. Everything the message is made of lives inside a single
        rounded well: the reply chip, the poll, the attachment chips and the
        format bar stack above the text, and the tools sit in a row under
        it, the way Slack and Google Chat draw theirs. The old layout had a
        bare textarea between two clusters of loose icons and a wide "Send"
        pill, which read as three things rather than one.
      */}
      <div
        className={cn(
          "rounded-[var(--radius-card)] border border-border bg-surface-2 transition-colors focus-within:border-border-strong",
          COMPOSER_WELL_REDESIGN,
        )}
      >
        {/*
          THREE SURFACES IN ONE WELL, bottom to top: the field itself, the
          call dock above it, and the music bar above that. The order is the
          rule, not an accident — each layer is further from what you are
          typing and closer to what the room is doing, so a music bar that
          appears or goes does not push the dock's controls under the
          pointer that was aiming at them.
        */}
        {music}
        <MusicHintHostProvider value={callHintHost}>{dock}</MusicHintHostProvider>
        {(replyTarget ||
          showPasteOffer ||
          isPollComposerOpen ||
          pending.length > 0 ||
          isFormatBarOpen) && (
          <div className="max-h-[min(40dvh,100%)] overflow-y-auto px-2 pt-2 redesign:px-2.5 redesign:pt-2.5">
        {replyTarget && (
          <div className="chat-msg-in mb-2 flex items-center gap-2 rounded-[var(--radius-control)] bg-surface-3/60 px-2.5 py-1.5 text-xs text-text-secondary redesign:rounded-full redesign:bg-[color:var(--content-glyph-bg)] redesign:py-1 redesign:pl-3 redesign:pr-1 redesign:text-[0.8125rem]">
            <CornerUpLeft className="h-3.5 w-3.5 shrink-0 text-accent redesign:hidden" />
            <Glyph icon={ArrowBendUpLeft} kind="symbol" size="sm" className="hidden text-accent-text redesign:block" />
            <span className="min-w-0 flex-1 truncate">
              {t("composer.replying", { name: replyTarget.authorName })}
            </span>
            <button
              type="button"
              aria-label={t("composer.cancelReply")}
              onClick={() => onCancelReply?.()}
              className="shrink-0 rounded p-0.5 hover:text-text redesign:flex redesign:h-7 redesign:w-7 redesign:items-center redesign:justify-center redesign:rounded-full redesign:p-0 redesign:hover:bg-[color:var(--button-ghost-hover)] redesign:focus-visible:outline-none redesign:focus-visible:ring-2 redesign:focus-visible:ring-accent"
            >
              <ComposerGlyph old={X} glyph={XGlyph} kind="symbol" size="sm" />
            </button>
          </div>
        )}
        {showPasteOffer && (
          <div
            data-composer-paste-offer=""
            className="chat-msg-in mb-2 flex flex-wrap items-center gap-2 rounded-[var(--radius-control)] bg-[color:var(--content-glyph-bg)] px-3 py-1.5 text-sm text-text-secondary"
          >
            <span className="min-w-0 flex-1">
              {t("composer.pasteOffer", { max: new Intl.NumberFormat(locale).format(MESSAGE_MAX_LENGTH) })}
            </span>
            <Button type="button" variant="secondary" size="sm" onClick={sendBodyAsFile}>
              {t("composer.sendAsFile")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setBody(pasteOffer.previous);
                restoreCaret(pasteOffer.previous.length);
                setPasteOffer(null);
              }}
            >
              {t("composer.undoPaste")}
            </Button>
          </div>
        )}
        {isPollComposerOpen && slashContext && (
          <PollComposer
            onSubmit={(request) => {
              slashContext.sendPoll(request);
              setIsPollComposerOpen(false);
            }}
            onClose={() => setIsPollComposerOpen(false)}
          />
        )}
        {pending.length > 0 && (
          <ul
            aria-label={t("composer.attachments")}
            className="mb-2 flex flex-wrap gap-2"
          >
            {pending.map((item) => (
              <AttachmentChip
                key={item.localId}
                attachment={item}
                onRemove={() => removeAttachment(item.localId)}
              />
            ))}
          </ul>
        )}
        {isFormatBarOpen && (
          <div
            id={FORMAT_BAR_ID}
            role="toolbar"
            aria-label={t("composer.format")}
            className="mb-1 flex gap-0.5 border-b border-border/60 pb-1 redesign:border-[color:var(--pane-header-rule)] redesign:pb-1.5"
          >
            {formatButtons}
          </div>
        )}
        {isFormatBarOpen && !redesign && (
          <ComposerFormatPreview
            body={body}
            label={t("composer.formatPreview")}
            onActivate={() => inputRef.current?.focus()}
          />
        )}
          </div>
        )}
        {voiceNoteActive && <VoiceNotePanel controller={voiceNote} />}
        {/* Under the redesign the main composer is one row: the +, the
            field, then the tools and send, bottoms level, growing upward. */}
        <div className={cn(oneRow && COMPOSER_ROW_REDESIGN, phoneRow && "redesign:gap-2")}>
        <div
          className={cn(
            "relative min-h-10 min-w-0",
            oneRow && "redesign:order-1 redesign:flex-1",
            voiceNoteActive && "hidden",
          )}
        >
          {/* Under the redesign the preview sits in the field's own column,
              so its text starts where the field's does, and only when the
              draft has markup the bubble draws differently. */}
          {showFieldPreview && (
            <ComposerFormatPreview
              body={body}
              label={t("composer.formatPreview")}
              onActivate={() => inputRef.current?.focus()}
              inField
              fontSize={fieldFontSize}
            />
          )}
          {body.length === 0 && (
            <span
              aria-hidden
              className={cn(
                "pointer-events-none absolute inset-0 z-[1] flex overflow-hidden px-3 text-base leading-10 text-text-tertiary sm:text-sm redesign:px-2",
                embedded ? "items-start" : "items-center",
                (disabled || isRunningSlash) && "opacity-50",
              )}
            >
              <span className="min-w-0 truncate" style={fieldFontSize ? { fontSize: fieldFontSize } : undefined}>
                {inputPlaceholder}
              </span>
            </span>
          )}
          <textarea
            ref={inputRef}
            value={body}
            rows={1}
            onChange={(e) => {
              setMenuDismissed(false);
              const nextValue = e.target.value;
              const nextCaret = e.target.selectionStart ?? nextValue.length;
              const expanded = expandClosedShortcodeAtCaret(nextValue, nextCaret);
              if (expanded) {
                setBody(expanded.value);
                restoreCaret(expanded.caret);
              } else {
                setBody(nextValue);
                setCaret(nextCaret);
              }
              setHasSelection(false);
              const typingFrom = expanded?.value ?? nextValue;
              // The first change after a paste is the paste itself. Any
              // later one ends the undo offer.
              setPasteOffer((offer) =>
                offer === null ? null : offer.pasted === null ? { ...offer, pasted: typingFrom } : null,
              );
              if (typingFrom.trim() && !typingFrom.startsWith("/")) {
                onTyping?.();
              }
            }}
            // Arrow keys and clicks move the caret without changing the value, and
            // the active `@token` is defined by where the caret is.
            onSelect={(e) => syncCaret(e.currentTarget)}
            onFocus={() => activityRef.current?.report({ focused: true })}
            onBlur={() => activityRef.current?.report({ focused: false })}
            onPaste={handlePaste}
            disabled={disabled || isRunningSlash}
            // Under the redesign the limit is a count and a refusal, never a
            // paste cut short without a word.
            maxLength={liftsLimit ? undefined : MESSAGE_MAX_LENGTH}
            placeholder={inputPlaceholder}
            style={{
              resize: "none",
              height: composerBox.height,
              minHeight: embedded?.minHeight ?? COMPOSER_CONTROL_PX,
              lineHeight: `${composerBox.lineHeight}px`,
              paddingTop: composerBox.paddingY,
              paddingBottom: composerBox.paddingY,
              overflowY: composerBox.overflowY,
              // Inline, because index.css's 16px rule for phones is unlayered
              // and would beat a utility.
              ...(fieldFontSize ? { fontSize: fieldFontSize } : {}),
            }}
            className="block h-10 min-h-10 w-full resize-none overflow-hidden bg-transparent px-3 py-0 redesign:px-2 text-sm text-text placeholder:text-transparent focus-visible:outline-none disabled:opacity-50"
            role="combobox"
            aria-expanded={Boolean(menuKind)}
            aria-controls={menuKind ? MENU_ID : undefined}
            aria-autocomplete="list"
            aria-label={inputPlaceholder}
            aria-describedby={slowModeRemaining > 0 ? holdHintId : undefined}
            onKeyDown={handleKeyDown}
          />
        </div>
        <div
          className={cn(
            "flex items-center gap-0.5 px-1.5 pb-1.5 redesign:gap-1 redesign:px-2 redesign:pb-2",
            // Hidden under a voice note's review. The one-row look's
            // `redesign:contents` would beat a plain `hidden`, so it is only
            // added while the row is shown.
            voiceNoteActive && !voiceNoteHolding
              ? "hidden"
              : oneRow && COMPOSER_TOOLS_ROW_REDESIGN,
          )}
        >
          {!voiceNoteHolding && (
          <>
          {/* Hidden rather than empty: a self-host without attachments in a
              panel without slash commands has nothing for the + to add. */}
          {(insertItems.length > 0 || appsInMenu) && variant !== "stream" && (
          // With apps in the menu the wrapper mounts the launcher even before
          // the + has anything: the launcher is what reports `available`, and
          // the Apps row is itself an insert item. Hidden while it is empty.
          <div
            ref={insertMenuRef}
            className={cn("relative", insertItems.length === 0 ? "hidden" : oneRow && "redesign:flex", oneRow && "redesign:order-0!")}
          >
            {insertItems.length > 0 && (
            <Tooltip label={t("composer.insert")}>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                disabled={disabled}
                id="composer-insert"
                aria-haspopup="menu"
                aria-expanded={isInsertMenuOpen}
                onClick={() => {
                  setIsPickerOpen(false);
                  setIsGifPickerOpen(false);
                  setIsPollComposerOpen(false);
                  setIsInsertMenuOpen((open) => !open);
                }}
                onMouseDown={keepComposerFocused}
                className={cn(
                  iconButtonClass,
                  "relative",
                  isInsertMenuOpen && COMPOSER_ICON_ON,
                )}
              >
                <ComposerGlyph old={Plus} glyph={PlusGlyph} kind="symbol" />
                {appsInMenu && appsState.running && (
                  <span
                    aria-hidden
                    data-composer-apps-running=""
                    className="absolute right-1 top-1 h-2 w-2 rounded-full bg-accent ring-2 ring-[color:var(--composer-bg)] redesign:bg-[color:var(--app-run-fill)]"
                  />
                )}
              </Button>
            </Tooltip>
            )}
            {isInsertMenuOpen && (
              <ComposerInsertMenu
                labelledBy="composer-insert"
                items={insertItems}
                phone={phoneRow}
              />
            )}
            {appsInMenu &&
              appsLauncher?.(iconButtonClass, {
                anchor: insertMenuRef,
                openRequest: appsRequest,
                onState: onAppsState,
              })}
          </div>
          )}
          {variant !== "stream" && !appsInMenu && appsLauncher?.(iconButtonClass)}
          {variant !== "stream" && !phoneRow && (
          <Tooltip label={t("composer.format")}>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              disabled={disabled}
              aria-expanded={isFormatBarOpen}
              aria-controls={isFormatBarOpen ? FORMAT_BAR_ID : undefined}
              aria-pressed={isFormatBarOpen}
              onClick={() => {
                setIsInsertMenuOpen(false);
                setIsFormatBarOpen((open) => !open);
              }}
              onMouseDown={(event) => event.preventDefault()}
              className={cn(
                iconButtonClass,
                isFormatBarOpen && COMPOSER_ICON_ON,
              )}
            >
              <ComposerGlyph old={ALargeSmall} glyph={TextAa} kind="symbol" />
            </Button>
          </Tooltip>
          )}
          <Tooltip label={t("composer.addEmoji")}>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              disabled={disabled}
              aria-expanded={isPickerOpen}
              data-composer-emoji=""
              onClick={() => {
                setIsGifPickerOpen(false);
                setIsInsertMenuOpen(false);
                setIsPickerOpen((open) => !open);
              }}
              onMouseDown={keepComposerFocused}
              className={cn(
                iconButtonClass,
                isPickerOpen && COMPOSER_ICON_ON,
              )}
            >
              <ComposerGlyph old={Smile} glyph={Smiley} kind="symbol" />
            </Button>
          </Tooltip>
          {isGifSearchEnabled && !phoneRow && (
            <Tooltip label={t("composer.addGif")}>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                disabled={disabled}
                aria-expanded={isGifPickerOpen}
                data-composer-gif=""
                onClick={() => {
                  setIsPickerOpen(false);
                  setIsInsertMenuOpen(false);
                  // The button always opens on trending. Without this it would
                  // reopen on whatever a previous `/gif <query>` had seeded.
                  setGifQuery("");
                  setIsGifPickerOpen((open) => !open);
                }}
                onMouseDown={keepComposerFocused}
                className={cn(
                  iconButtonClass,
                  isGifPickerOpen && COMPOSER_ICON_ON,
                )}
              >
                <ComposerGlyph old={ImagePlay} glyph={GifGlyph} kind="symbol" />
              </Button>
            </Tooltip>
          )}
          </>
          )}
          <span className={cn("flex-1", oneRow && "redesign:hidden")} />
        {embedded ? (
          embedded.trailing ?? null
        ) : voiceNote.available &&
        (voiceNoteHolding ||
          (!voiceNoteActive &&
            composerBodyIsEmpty(body) &&
            pending.length === 0 &&
            slowModeRemaining <= 0 &&
            !isPollComposerOpen)) ? (
          <VoiceNoteMicButton controller={voiceNote} disabled={disabled || isRunningSlash} />
        ) : !showSend ? null : (
        <Button
          type="submit"
          size="icon"
          className={cn(
            "h-8 shrink-0 rounded-full tabular-nums",
            phoneRow && COMPOSER_PHONE_HIT,
            slowModeRemaining > 0 ? "w-auto gap-1 px-2.5 text-xs" : "w-8",
            "redesign:h-9",
            // Slow mode's countdown is a wait, not a dead button: the soft
            // accent keeps the seconds legible while it stays disabled.
            slowModeRemaining > 0
              ? "redesign:px-3.5 redesign:text-[0.8125rem] redesign:disabled:border-transparent redesign:disabled:bg-[color:var(--color-accent-soft)] redesign:disabled:font-semibold redesign:disabled:text-[color:var(--color-on-accent-soft)]"
              : "redesign:w-9 redesign:px-0",
          )}
          // An attachment is a message on its own, so an empty body is only a
          // reason to stay disabled when nothing is attached either.
          disabled={
            disabled ||
            slowModeRemaining > 0 ||
            isRunningSlash ||
            (isUploading && !redesign) ||
            (composerBodyIsEmpty(body) && readyCount === 0 && !(redesign && isUploading))
          }
          aria-label={
            slowModeRemaining > 0
              ? t("composer.slowMode", { seconds: slowModeRemaining })
              : t("composer.send")
          }
        >
          {slowModeRemaining > 0 ? (
            <>
              <ComposerGlyph old={Hourglass} glyph={HourglassGlyph} size="sm" />
              {t("composer.sendWait", { seconds: slowModeRemaining })}
            </>
          ) : (
            <>
              <ComposerGlyph old={ArrowUp} glyph={ArrowUpGlyph} kind="symbol" className="h-4 w-4" />
              <span className="sr-only">{t("composer.send")}</span>
            </>
          )}
        </Button>
        )}
        </div>
        </div>
      </div>
      {redesign && !embedded && variant !== "stream" && (
        <ComposerStatusBar
          floating
          typing={typingLine}
          length={body.length}
          max={MESSAGE_MAX_LENGTH}
          flash={countFlash}
          onSendAsFile={isAttachmentsEnabled ? sendBodyAsFile : undefined}
        />
      )}
      {showSelectionFormatBar && (
        <div
          role="toolbar"
          aria-label={t("composer.format")}
          data-composer-selection-format=""
          className="absolute bottom-full left-3 z-20 mb-2 flex gap-0.5 rounded-full border border-[color:var(--popover-border)] bg-[color:var(--popover-surface)] p-1 shadow-[var(--popover-shadow)] sm:left-4"
        >
          {formatButtons}
        </div>
      )}
      <p id={holdHintId} role="status" className="sr-only">
        {holdAnnouncement}
      </p>
      <ConfirmDialog
        open={mentionConfirmKey !== null}
        title={t("composer.send")}
        description={mentionConfirmKey ? t(mentionConfirmKey) : undefined}
        confirmLabel={t("composer.send")}
        destructive={false}
        onConfirm={commitSend}
        onClose={() => setMentionConfirmKey(null)}
      />
    </form>
  );
}

function AttachmentChip({
  attachment,
  onRemove,
}: {
  attachment: PendingAttachment;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const isImage = isImageContentType(attachment.contentType);
  const percent = Math.round(attachment.progress * 100);

  return (
    <li className="chat-msg-in relative flex w-44 items-center gap-2 rounded-md border border-ink-4 bg-ink-3/60 p-1.5 redesign:w-52 redesign:gap-2.5 redesign:rounded-[var(--radius-card)] redesign:border-[color:var(--card-border)] redesign:bg-[color:var(--card-bg)] redesign:p-2">
      <span className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded bg-ink-4/60 redesign:rounded-[var(--radius-control)] redesign:bg-[color:var(--content-glyph-bg)]">
        {isImage ? (
          <img
            src={attachment.previewUrl}
            alt={attachment.filename}
            className="h-full w-full object-cover"
          />
        ) : (
          <ComposerGlyph old={Paperclip} glyph={FileGlyph} className="h-4 w-4 text-paper-muted" />
        )}
      </span>

      <span className="min-w-0 flex-1">
        <span className="block truncate text-xs text-paper redesign:text-[0.8125rem] redesign:font-medium redesign:text-text" title={attachment.filename}>
          {attachment.filename}
        </span>
        {attachment.status === "failed" ? (
          <span className="flex items-center gap-1 text-[11px] text-danger">
            <AlertCircle className="h-3 w-3 shrink-0" />
            <span className="truncate">{attachment.error ?? t("common.failed")}</span>
          </span>
        ) : (
          <span className="block text-[11px] text-paper-muted redesign:text-xs redesign:text-text-tertiary">
            {/* A GIF's bytes are the provider's, never measured here, so the
                row would read "0 B" — the dimensions are the honest thing to
                show for one. */}
            {attachment.byteSize > 0
              ? formatByteSize(attachment.byteSize)
              : attachment.width && attachment.height
                ? `${attachment.width}×${attachment.height}`
                : "GIF"}
          </span>
        )}
        {attachment.status === "uploading" && (
          <span
            role="progressbar"
            aria-label={t("composer.uploading", { name: attachment.filename })}
            aria-valuenow={percent}
            aria-valuemin={0}
            aria-valuemax={100}
            className="mt-1 block h-1 w-full overflow-hidden rounded-full bg-ink-4 redesign:bg-[color:var(--content-glyph-bg)]"
          >
            <span
              className="block h-full rounded-full bg-signal transition-[width] duration-150"
              style={{ width: `${percent}%` }}
            />
          </span>
        )}
      </span>

      <button
        type="button"
        onClick={onRemove}
        aria-label={t("composer.remove", { name: attachment.filename })}
        className="shrink-0 self-start rounded p-0.5 text-paper-muted hover:text-paper focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal/60 redesign:flex redesign:h-6 redesign:w-6 redesign:items-center redesign:justify-center redesign:rounded-full redesign:p-0 redesign:text-text-secondary redesign:hover:bg-[color:var(--button-ghost-hover)] redesign:hover:text-text redesign:focus-visible:ring-accent"
      >
        <ComposerGlyph old={X} glyph={XGlyph} kind="symbol" size="sm" />
      </button>
    </li>
  );
}

interface ComposerInsertItem {
  id: string;
  label: string;
  /** The row's icon in the old look. */
  icon?: LucideIcon;
  /**
   * The redesign's Phosphor glyph. Beside `icon` it is that icon's twin
   * (`IconSwap`); alone, the row exists only under the redesign.
   */
  glyph?: PhosphorGlyph;
  /** The glyph's weight (`ui/icon.tsx`): `object` beside `icon`, `symbol` alone. */
  glyphKind?: "object" | "symbol";
  /** Set on a toggle row: drawn as a menu checkbox with a tick when on. */
  checked?: boolean;
  onSelect: () => void;
}

function ComposerInsertMenu({
  labelledBy,
  items,
  phone = false,
}: {
  labelledBy: string;
  items: ComposerInsertItem[];
  /** The phone row under the redesign: every row is a 44px finger target. */
  phone?: boolean;
}) {
  // Toggle off draws main's markup exactly: the shared menu recipe's icon
  // column and row shape move the icon and label by a pixel or two.
  const redesign = useRedesign();
  return (
    <div
      role="menu"
      aria-labelledby={labelledBy}
      className={
        redesign
          ? cn(MENU_SURFACE, "absolute bottom-full left-0 z-30 mb-2 min-w-48")
          : "elevation-3 absolute bottom-full left-0 z-30 mb-2 min-w-48 rounded-[var(--radius-card)] p-1 animate-fade-in"
      }
    >
      {items.map((item) => {
        const Icon = item.icon;
        const toggle = item.checked !== undefined;
        return (
          <button
            key={item.id}
            type="button"
            role={toggle ? "menuitemcheckbox" : "menuitem"}
            aria-checked={toggle ? item.checked : undefined}
            data-composer-insert-item={item.id}
            onClick={item.onSelect}
            // Under the redesign the pointer takes focus as it moves, so a
            // keyboard-focused row and a hovered one are never both filled.
            onPointerMove={(event) => {
              if (document.documentElement.hasAttribute("data-redesign")) {
                event.currentTarget.focus({ preventScroll: true });
              }
            }}
            className={
              redesign
                ? cn(MENU_ROW_BUTTON, phone && "min-h-11")
                : "flex w-full items-center gap-2 rounded-[var(--radius-control)] px-2.5 py-1.5 text-left text-sm text-text hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:outline-none"
            }
          >
            {redesign ? (
              <span aria-hidden className={MENU_ICON_BOX}>
                {Icon && item.glyph ? (
                  <IconSwap
                    off={Icon}
                    on={item.glyph}
                    kind={item.glyphKind ?? "object"}
                    offClassName={MENU_BUTTON_ICON}
                    className={MENU_BUTTON_ICON}
                  />
                ) : item.glyph ? (
                  <Glyph icon={item.glyph} kind={item.glyphKind ?? "symbol"} size="sm" className={MENU_BUTTON_ICON} />
                ) : Icon ? (
                  <Icon className={MENU_BUTTON_ICON} />
                ) : null}
              </span>
            ) : Icon ? (
              <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
            ) : null}
            {toggle ? <span className="min-w-0 flex-1 text-left">{item.label}</span> : item.label}
            {toggle && item.checked && (
              <Glyph icon={CheckGlyph} kind="symbol" size="sm" className="text-accent-text" />
            )}
          </button>
        );
      })}
    </div>
  );
}
