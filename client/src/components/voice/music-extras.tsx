import { useEffect, useMemo, useState } from "react";
import {
  ExternalLink,
  HeadphoneOff,
  Headphones,
  ArrowDown,
  ArrowUp,
  ListStart,
  Infinity as InfinityIcon,
  MoreHorizontal,
  Plus,
  Repeat,
  Repeat1,
  Shuffle,
  SkipForward,
  Square,
  Users,
  Volume2,
  X,
} from "lucide-react";
import {
  CaretRight as CaretRightGlyph,
  DotsThree,
  ArrowCounterClockwise as PlayAgainGlyph,
  Shuffle as ShuffleGlyph,
} from "@phosphor-icons/react";
import { IconSwap } from "@/components/ui/icon";
import {
  MUSIC_COVER_REDESIGN,
  MUSIC_ICON_REDESIGN,
  MUSIC_LABEL_REDESIGN,
  MUSIC_ROW_STILL_REDESIGN,
  MUSIC_TEXT_REDESIGN,
} from "@/components/voice/music-classes";
import type { MusicRepeat, MusicState, MusicTrack } from "@pqp/shared";
import { musicSkipVotesNeeded } from "@pqp/shared";
import { musicRelatedTracks } from "@/lib/music-related";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import type { ContextMenuItemDef } from "@/components/ui/context-menu";
import { Menu } from "@/components/ui/menu";
import { Tooltip } from "@/components/ui/tooltip";
import { useTranslation, type MessageKey } from "@/lib/i18n";
import { setMusicDucking } from "@/lib/music-prefs";
import {
  expectedPositionMs,
  getMusicSnapshot,
  useMusic,
  readdFromHistory,
  setAutoplay,
  setListening,
  setOpenControls,
  setRepeat,
  shuffle,
  stopMusic,
  voteSkip,
} from "@/lib/music-store";
import { cn } from "@/lib/utils";

const REPEAT_ORDER: MusicRepeat[] = ["off", "one", "all"];

export function effectiveCanManageMusic(
  voiceState: { canManageMusic: boolean; canSpeak: boolean },
  state: Pick<MusicState, "openControls"> | null | undefined,
): boolean {
  return voiceState.canManageMusic || (state?.openControls === true && voiceState.canSpeak);
}

/**
 * The three room switches are NOT part of what "Todo mundo controla" hands
 * over: a promoted speaker runs the music, they do not decide who else may.
 * The server refuses those writes, so drawing them would only earn a
 * `forced` correction. Everything else keeps the effective flag.
 */
export function canSetMusicSwitches(voiceState: { canManageMusic: boolean }): boolean {
  return voiceState.canManageMusic;
}

export function nextMusicRepeat(repeat: MusicRepeat): MusicRepeat {
  return REPEAT_ORDER[(REPEAT_ORDER.indexOf(repeat) + 1) % REPEAT_ORDER.length] ?? "off";
}

function repeatLabel(t: (key: MessageKey) => string, repeat: MusicRepeat): string {
  if (repeat === "one") {
    return t("music.repeat.one");
  }
  if (repeat === "all") {
    return t("music.repeat.all");
  }
  return t("music.repeat.off");
}

const ghostIcon = cn(
  "h-8 w-8 shrink-0 text-text-tertiary hover:bg-surface-2 hover:text-text",
  MUSIC_ICON_REDESIGN,
);

export function MusicRepeatButton({
  repeat,
  className,
  disabled = false,
}: {
  repeat: MusicRepeat;
  className?: string;
  /** A member sees the control dimmed in place, never missing. */
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const label = repeatLabel(t, repeat);
  const on = repeat !== "off";

  return (
    <Tooltip label={label} detail={disabled ? t("music.noManage") : undefined}>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        data-music-repeat={repeat}
        className={cn(ghostIcon, className)}
        aria-label={label}
        aria-pressed={on}
        disabled={disabled}
        onClick={() => setRepeat(nextMusicRepeat(repeat))}
      >
        {repeat === "one" ? (
          <Repeat1 className={cn("h-4 w-4", on && "text-signal")} aria-hidden="true" />
        ) : (
          <Repeat className={cn("h-4 w-4", on && "text-signal")} aria-hidden="true" />
        )}
      </Button>
    </Tooltip>
  );
}

/**
 * CONTINUAR COM PARECIDAS, AS THE INFINITY.
 *
 * It took shuffle's place beside repeat, and the swap is the point: both
 * of the controls in that slot are now MODES with a state you can see,
 * where shuffle was a one-shot re-order of a queue the bar does not show,
 * so pressing it looked like nothing happening. Apple Music draws Autoplay
 * as this glyph beside shuffle and repeat and means the same thing by it.
 *
 * It is a room switch, so a member sees it dimmed in place rather than
 * missing, the same rule repeat follows.
 */
export function MusicAutoplayButton({
  autoplay,
  className,
  disabled = false,
}: {
  autoplay: boolean;
  className?: string;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const label = autoplay ? t("music.autoplay.on") : t("music.autoplay.off");
  return (
    <Tooltip
      label={label}
      detail={disabled ? t("music.noManage") : t("music.autoplay.hint")}
    >
      <Button
        type="button"
        variant="ghost"
        size="icon"
        data-music-autoplay={autoplay ? "on" : "off"}
        className={cn(ghostIcon, className)}
        aria-label={label}
        aria-pressed={autoplay}
        disabled={disabled}
        onClick={() => setAutoplay(!autoplay)}
      >
        <InfinityIcon
          className={cn("h-4 w-4", autoplay && "text-signal")}
          aria-hidden="true"
        />
      </Button>
    </Tooltip>
  );
}

export function MusicShuffleButton({
  className,
  disabled = false,
}: {
  className?: string;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <Tooltip
      label={t("music.shuffle")}
      detail={disabled ? t("music.noManage") : undefined}
    >
      <Button
        type="button"
        variant="ghost"
        size="icon"
        data-music-shuffle=""
        className={cn(ghostIcon, className)}
        aria-label={t("music.shuffle")}
        disabled={disabled}
        onClick={() => shuffle()}
      >
        <IconSwap off={Shuffle} on={ShuffleGlyph} kind="symbol" size="sm" offClassName="h-4 w-4" />
      </Button>
    </Tooltip>
  );
}

function musicModeOverflowItems(input: {
  t: (key: MessageKey) => string;
  repeat: MusicRepeat;
  autoplay: boolean;
  queueLength: number;
  order: "menu" | "all";
  canSetSwitches: boolean;
}): ContextMenuItemDef[] {
  const shuffleItem: ContextMenuItemDef = {
    id: "shuffle",
    label: input.t("music.shuffle"),
    icon: Shuffle,
    // Matches the button in the Fila header: nothing to shuffle under two.
    disabled: input.queueLength < 2,
    onSelect: () => shuffle(),
  };
  /*
   * DIMMED IN PLACE, NEVER MISSING — and this menu is the only place the
   * rule could be kept below 28rem. The bar hides both mode icons at that
   * width and the overflow used to drop them for anybody who may not set
   * them, so a promoted speaker on a narrow bar had no way to see repeat
   * or the infinity at all, rather than seeing them locked.
   */
  const locked = !input.canSetSwitches;
  const repeatItem: ContextMenuItemDef = {
    id: "repeat",
    label: repeatLabel(input.t, input.repeat),
    icon: input.repeat === "one" ? Repeat1 : Repeat,
    checked: input.repeat !== "off",
    disabled: locked,
    onSelect: locked ? () => {} : () => setRepeat(nextMusicRepeat(input.repeat)),
  };
  const autoplayItem: ContextMenuItemDef = {
    id: "autoplay-mode",
    label: input.autoplay
      ? input.t("music.autoplay.on")
      : input.t("music.autoplay.off"),
    icon: InfinityIcon,
    checked: input.autoplay,
    disabled: locked,
    onSelect: locked ? () => {} : () => setAutoplay(!input.autoplay),
  };
  const modes = [repeatItem, autoplayItem];
  return input.order === "menu"
    ? [shuffleItem, ...modes]
    : [...modes, shuffleItem];
}

/**
 * The one row that belongs to the person rather than the room, which is why
 * it leads the menu under its own heading: everything below it changes what
 * the whole call hears.
 */
function musicPersonalItems(input: {
  t: (key: MessageKey) => string;
  listening: boolean;
  ducking: boolean;
  onOpenCurrent?: () => void;
}): ContextMenuItemDef[] {
  const open: ContextMenuItemDef[] = input.onOpenCurrent
    ? [
        {
          id: "open-current",
          label: input.t("music.openYoutube"),
          icon: ExternalLink,
          onSelect: input.onOpenCurrent,
        },
      ]
    : [];
  return [
    {
      id: "scope-you",
      label: input.t("music.scope.you"),
      heading: true,
    },
    {
      id: "duck",
      label: input.t("music.duck"),
      icon: Volume2,
      checked: input.ducking,
      onSelect: () => setMusicDucking(!input.ducking),
    },
    input.listening
      ? {
          id: "stop-listening",
          label: input.t("music.dismiss"),
          icon: HeadphoneOff,
          onSelect: () => setListening(false),
        }
      : {
          id: "listen",
          label: input.t("music.listen"),
          icon: Headphones,
          onSelect: () => setListening(true),
        },
    ...open,
  ];
}

/**
 * The track on screen, on YouTube, where the room is. The embed's title and
 * logo link did this before `controls: 0` hid them; a Spotify-sourced track
 * is still a YouTube video on screen, so the link is the video's.
 */
export function currentTrackYouTubeHref(
  videoId: string,
  positionMs: number,
): string {
  const seconds = Math.max(0, Math.floor(positionMs / 1000));
  const at = seconds > 0 ? `&t=${seconds}s` : "";
  return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}${at}`;
}

function openCurrentOnYouTube(): void {
  const snap = getMusicSnapshot();
  const videoId = snap.state?.current?.videoId;
  if (!videoId) {
    return;
  }
  window.open(
    currentTrackYouTubeHref(videoId, expectedPositionMs(snap)),
    "_blank",
    "noopener,noreferrer",
  );
}

/**
 * Room policy: Todo mundo controla and Parar pra todos.
 *
 * "Continuar com parecidas" left this group when it got a button on the
 * bar beside repeat: it is a mode now, and listing it here as well meant
 * the same switch twice in one menu.
 */
export function musicRoomOverflowItems(input: {
  t: (key: MessageKey) => string;
  openControls: boolean;
  autoplay: boolean;
  canSetSwitches: boolean;
  onStopAll?: () => void;
}): ContextMenuItemDef[] {
  const items: ContextMenuItemDef[] = !input.canSetSwitches ? [] : [
    {
      id: "open-controls",
      label: input.t("music.openControls"),
      icon: Users,
      checked: input.openControls,
      onSelect: () => setOpenControls(!input.openControls),
    },
  ];
  if (input.onStopAll) {
    items.push(
      { id: "sep-stop", label: "", separator: true },
      {
        id: "stop-all",
        label: input.t("music.stopAll"),
        icon: Square,
        danger: true,
        onSelect: input.onStopAll,
      },
    );
  }
  return items;
}

/**
 * Overflow rows for the bar `…` and the drawer `…`.
 * `all` is the drawer: room policy, then the modes and shuffle.
 * `menu` is the bar: shuffle and the modes first, then room policy.
 *
 * There used to be a third, `none`, for "the bar already shows the modes,
 * so leave them out here". Nothing ever passed it: the bar hides those
 * icons with a container query, which is CSS, and this runs in JavaScript
 * with no idea how wide the bar is. A control appearing both on a bar and
 * in that bar's overflow is ordinary; a branch that only its own test
 * reaches is not, so it is gone.
 */
export function musicOverflowItems(input: {
  t: (key: MessageKey) => string;
  canManage: boolean;
  /** A real `MANAGE_MUSIC`, not a promotion. Draws the three switches. */
  canSetSwitches: boolean;
  listening: boolean;
  ducking: boolean;
  openControls: boolean;
  autoplay: boolean;
  repeat: MusicRepeat;
  /** Shuffle is dimmed under two tracks, as its button is. */
  queueLength?: number;
  onStopAll?: () => void;
  modes?: "all" | "menu";
  /** Set when there is a track on screen to open on YouTube. */
  onOpenCurrent?: () => void;
}): ContextMenuItemDef[] {
  const personal = musicPersonalItems({
    t: input.t,
    listening: input.listening,
    ducking: input.ducking,
    onOpenCurrent: input.onOpenCurrent,
  });
  if (!input.canManage) {
    /* A member's menu is the personal rows alone, and a heading over the
       only group there is is noise. */
    return personal.filter((item) => !item.heading);
  }
  const modes = input.modes ?? "all";
  const room = musicRoomOverflowItems({
    t: input.t,
    openControls: input.openControls,
    autoplay: input.autoplay,
    canSetSwitches: input.canSetSwitches,
    onStopAll: input.onStopAll,
  });
  const scopedRoom: ContextMenuItemDef[] = [
    { id: "sep-scope", label: "", separator: true },
    { id: "scope-room", label: input.t("music.scope.room"), heading: true },
  ];
  const modeItems = musicModeOverflowItems({
    t: input.t,
    repeat: input.repeat,
    autoplay: input.autoplay,
    queueLength: input.queueLength ?? 0,
    order: modes,
    canSetSwitches: input.canSetSwitches,
  });
  if (modes === "menu") {
    return [...personal, ...scopedRoom, ...modeItems, ...room];
  }
  const stopAt = room.findIndex((item) => item.id === "sep-stop");
  const ordered =
    stopAt === -1
      ? [...room, ...modeItems]
      : [...room.slice(0, stopAt), ...modeItems, ...room.slice(stopAt)];
  return [...personal, ...scopedRoom, ...ordered];
}

/** Confirm-stop lives with the menu that still offers Parar pra todos. */
export function MusicOverflowMenu({
  canManage,
  canSetSwitches,
  listening,
  ducking,
  openControls,
  autoplay,
  repeat,
  queueLength = 0,
  modes = "all",
  side,
  triggerClassName,
  extraItems,
}: {
  canManage: boolean;
  canSetSwitches: boolean;
  /** This machine's own state, which is the menu's first group either way. */
  listening: boolean;
  ducking: boolean;
  openControls: boolean;
  autoplay: boolean;
  repeat: MusicRepeat;
  queueLength?: number;
  modes?: "all" | "menu";
  side: "top" | "bottom";
  triggerClassName: string;
  /** What the caller had no room to draw as buttons, first in the menu. */
  extraItems?: ContextMenuItemDef[];
}) {
  const { t } = useTranslation();
  const [confirmStop, setConfirmStop] = useState(false);
  const hasCurrent = Boolean(useMusic().state?.current?.videoId);
  const items = useMemo(
    () =>
      musicOverflowItems({
        t,
        canManage,
        canSetSwitches,
        listening,
        ducking,
        openControls,
        autoplay,
        repeat,
        queueLength,
        modes,
        onStopAll: canManage ? () => setConfirmStop(true) : undefined,
        onOpenCurrent: hasCurrent ? openCurrentOnYouTube : undefined,
      }),
    [
      t,
      canManage,
      canSetSwitches,
      listening,
      ducking,
      openControls,
      autoplay,
      repeat,
      queueLength,
      modes,
      hasCurrent,
    ],
  );

  const extra = extraItems ?? [];
  if (items.length === 0 && extra.length === 0) {
    return null;
  }

  return (
    <>
      <Menu
        items={
          extra.length > 0 && items.length > 0
            ? [...extra, { id: "sep-extra", label: "", separator: true }, ...items]
            : [...extra, ...items]
        }
        align="end"
        side={side}
      >
        <button
          type="button"
          data-music-overflow=""
          className={triggerClassName}
          aria-label={t("music.overflow")}
        >
          <IconSwap off={MoreHorizontal} on={DotsThree} kind="symbol" size="sm" offClassName="h-4 w-4" />
        </button>
      </Menu>
      <ConfirmDialog
        open={confirmStop}
        title={t("music.stopAllConfirm.title")}
        description={t("music.stopAllConfirm.body")}
        confirmLabel={t("music.stopAll")}
        onConfirm={() => stopMusic()}
        onClose={() => setConfirmStop(false)}
      />
    </>
  );
}

export function MusicVoteSkipButton({
  skipVotes,
  userId,
  roomSize,
  seatedUserIds,
  className,
}: {
  skipVotes: string[];
  userId: string | null;
  roomSize: number;
  /** The people the server will count the votes of. */
  seatedUserIds: string[];
  className?: string;
}) {
  const { t } = useTranslation();
  const needed = musicSkipVotesNeeded(roomSize);
  // Only the votes of people still here, which is what the server counts:
  // a badge reading 3/3 that does not skip is worse than no badge.
  const seated = new Set(seatedUserIds);
  const count = skipVotes.filter((id) => seated.has(id)).length;
  const voted = userId !== null && skipVotes.includes(userId);
  const label = `${t("music.voteSkip")} ${t("music.voteSkip.count", { count, needed })}`;

  return (
    <Tooltip label={t("music.voteSkip")} detail={t("music.voteSkip.hint", { needed })}>
      <span className="relative inline-flex">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          data-music-vote-skip=""
          className={cn("h-8 w-8 shrink-0", voted && "text-accent", className)}
          disabled={voted || !userId}
          aria-label={label}
          aria-pressed={voted}
          onClick={() => voteSkip(roomSize, seatedUserIds, musicRelatedTracks)}
        >
          <SkipForward className="h-4 w-4" aria-hidden="true" />
        </Button>
        {/* The count belongs on the button. In a tooltip it is a fact nobody
            reads until they have already pressed the thing. */}
        <span
          data-music-vote-count=""
          className="pointer-events-none absolute -right-1 -top-0.5 rounded-full bg-accent-soft px-1 text-[9px] font-semibold tabular-nums text-on-accent-soft"
        >
          {t("music.voteSkip.badge", { count, needed })}
        </span>
      </span>
    </Tooltip>
  );
}

export function MusicHistoryList({
  history,
  defaultOpen = false,
  tone = "rail",
}: {
  history: MusicTrack[];
  defaultOpen?: boolean;
  tone?: "rail" | "composer";
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(defaultOpen);
  const composer = tone === "composer";

  useEffect(() => {
    setOpen(defaultOpen);
  }, [defaultOpen]);

  if (history.length === 0) {
    return null;
  }

  return (
    <div data-music-history="" data-open={open ? "true" : "false"} className="mt-2">
      <button
        type="button"
        className={cn(
          "flex w-full items-center justify-between gap-1 rounded px-1 py-1 text-left text-[11px] font-semibold uppercase tracking-wider",
          composer
            ? "text-text-secondary hover:text-text"
            : "text-paper-muted hover:text-paper",
          MUSIC_LABEL_REDESIGN,
          "redesign:rounded-[var(--radius-control)] redesign:px-1.5 redesign:hover:bg-[color:var(--menu-row-hover)] redesign:hover:text-text",
        )}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {/* Under the redesign the count sits inline like "A seguir · 3", and a
            trailing caret says the heading opens. */}
        <span>
          <span className="redesign:hidden">{t("music.history")}</span>
          <span className="hidden redesign:inline">
            {t("memberList.sectionHeading", { label: t("music.history"), count: history.length })}
          </span>
        </span>
        <span className="tabular-nums redesign:hidden">{history.length}</span>
        {/* In a 32px slot, so the caret sits on the row menus' column. */}
        <span className="hidden w-8 shrink-0 justify-center redesign:flex">
          <CaretRightGlyph
            weight="bold"
            aria-hidden
            className={cn("h-3 w-3 transition-transform", open && "rotate-90")}
          />
        </span>
      </button>
      {open ? (
        <ol className="max-h-40 space-y-0.5 overflow-y-auto">
          {history.map((track) => (
            <li
              key={track.id}
              className={cn(
                "group/row flex items-center gap-2 rounded-md px-1 py-1",
                composer ? "hover:bg-surface-3" : "hover:bg-ink-3",
                MUSIC_ROW_STILL_REDESIGN,
              )}
            >
              {/* The cover under the redesign, so a played song shares the queue's title column. */}
              <span className={cn("relative hidden h-8 w-8 shrink-0 overflow-hidden redesign:block", MUSIC_COVER_REDESIGN)}>
                {track.thumbnailUrl ? (
                  <img src={track.thumbnailUrl} alt="" className="h-full w-full object-cover" />
                ) : null}
              </span>
              <span
                className={cn(
                  "min-w-0 flex-1 truncate text-sm",
                  composer ? "text-text" : "text-paper",
                  MUSIC_TEXT_REDESIGN,
                )}
                title={track.title}
              >
                {track.title}
              </span>
              <Tooltip label={t("music.playAgain")}>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  data-music-play-again=""
                  className={cn("h-8 w-8 shrink-0", MUSIC_ICON_REDESIGN)}
                  aria-label={t("music.playAgain")}
                  onClick={() => readdFromHistory(track.id)}
                >
                  <IconSwap off={Plus} on={PlayAgainGlyph} kind="symbol" size="sm" offClassName="h-4 w-4" />
                </Button>
              </Tooltip>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

export function queueRowMenuItems(input: {
  t: (key: MessageKey) => string;
  canManage: boolean;
  canRemove: boolean;
  href: string;
  openLabel: string;
  /** Left out under the redesign for the song that already plays next. */
  onPlayNext?: () => void;
  onRemove: () => void;
  /**
   * One step up or down, for a phone where dragging does nothing. Passed
   * only under the redesign; each is left out at its end of the queue.
   */
  onMoveUp?: () => void;
  onMoveDown?: () => void;
}): ContextMenuItemDef[] {
  const items: ContextMenuItemDef[] = [];
  if (input.canManage) {
    if (input.onPlayNext) {
      items.push({
        id: "play-next",
        label: input.t("music.playNext"),
        icon: ListStart,
        onSelect: input.onPlayNext,
      });
    }
    if (input.onMoveUp) {
      items.push({ id: "move-up", label: input.t("music.moveUp"), icon: ArrowUp, onSelect: input.onMoveUp });
    }
    if (input.onMoveDown) {
      items.push({ id: "move-down", label: input.t("music.moveDown"), icon: ArrowDown, onSelect: input.onMoveDown });
    }
  }
  if (input.canRemove) {
    items.push({
      id: "remove",
      label: input.t("music.remove"),
      icon: X,
      danger: true,
      onSelect: input.onRemove,
    });
  }
  items.push({
    id: "open-source",
    label: input.openLabel,
    icon: ExternalLink,
    onSelect: () => {
      window.open(input.href, "_blank", "noopener,noreferrer");
    },
  });
  return items;
}
