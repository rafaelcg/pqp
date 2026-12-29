import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import {
  Columns2,
  EyeOff,
  LayoutGrid,
  MessageSquare,
  PanelRightClose,
  Rows2,
  Video,
  VideoOff,
} from "lucide-react";
import { CaretUp, ChatCircle, UsersThree, X as XIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { CountBadge } from "@/components/ui/count-badge";
import { Icon, IconSwap } from "@/components/ui/icon";
import { Tooltip } from "@/components/ui/tooltip";
import { Tabs } from "@/components/ui/tabs";
import { TOUCH_REACH_CHIP_REDESIGN } from "@/components/voice/call-control-classes";
import { useAppColumn } from "@/components/apps/app-column";
import {
  MIN_ROOM_CHAT_WIDTH_PX,
  appColumnStageTarget,
  CALL_SPLIT_DIVIDER_PX,
  CALL_SPLIT_STEP_COARSE_PX,
  CALL_SPLIT_STEP_PX,
  clampSplit,
  fitToPictureDelta,
  nudgeSplit,
  CALL_CHAT_ROOM_MIN_PANE_PX,
  CALL_CHAT_ROOM_PX,
  phoneCallStageTarget,
  phoneShareNeed,
  redesignCallSide,
  effectiveOrientation,
  resolveCollapsed,
  resolveOrientation,
  type CallSplitKind,
  splitAvailable,
  splitBounds,
  splitFraction,
  watchAudienceDefaultSide,
  type CallSplitCollapsed,
  type CallSplitPreference,
  type CallStageShape,
} from "@/lib/call-split";
import { phoneRoomCollapsed } from "@/lib/phone-room";
import { useTranslation } from "@/lib/i18n";
import { useRedesign } from "@/lib/redesign";
import {
  PHONE_PANE_MAX_WIDTH_PX,
  phoneShortStageHeight,
  phoneStageTarget,
} from "@/lib/party-newcomer";
import { cn } from "@/lib/utils";

/**
 * The call stage and the transcript, and the thing between them you drag.
 *
 * WHY A COMPONENT AND NOT TWO CLASS NAMES. The stage and the messages are
 * siblings in one column of `App.tsx`, and the only thing that decides how
 * they share the pane is a number. Putting that number here keeps `App.tsx`
 * out of pointer maths and gives the rule one place to be tested.
 *
 * THE DOM ORDER NEVER CHANGES, and that is a correctness requirement rather
 * than tidiness. `lib/remote-video-delivery.ts` pauses an SFU publication a
 * second after the last `<video>` bound to it goes away, so a layout switch
 * that moved the stage into a different branch of the tree would unmount every
 * tile, drop every binding, and hand the viewer a black rectangle a moment
 * later. Stage, divider, transcript are always the same three slots in the
 * same order; stacked and side by side differ only by `flex-direction` and by
 * which axis the inline size is written on, so React reconciles in place and
 * no `<video>` is ever destroyed. `call-split.test.tsx` pins that.
 *
 * SHRINKING THE STAGE IS A SAVING. Tile size is what livekit's `adaptiveStream`
 * measures, so dragging the divider up asks the SFU for smaller layers. The
 * tiles stay mounted and bound the whole time, which is the difference between
 * "ask for less" and "stop delivering".
 */

export interface CallSplitProps {
  /** What the stage is right now. Only `expanded` is split. */
  shape: CallStageShape;
  /**
   * A watch party starts side by side with a narrower chat; a call does not.
   * `"watch"` is the in-call surface (host, co-hosts, anyone seated); `
   * "watch-audience"` is a seatless viewer watching the HLS picture. The two
   * share an orientation but not a width default — see `watchAudienceSide`
   * on `CallSplitPreference`.
   */
  kind?: CallSplitKind;
  /**
   * The whole stored preference, not a single number: the orientation this
   * pane actually draws is resolved HERE, against a width only this component
   * measures, and the two orientations keep separate fractions. Handing down
   * one pre-picked number would mean the caller had to guess the width first.
   */
  preference: CallSplitPreference;
  /** `persist` is false during a drag and true when it lets go. */
  onPreferenceChange: (next: CallSplitPreference, persist: boolean) => void;
  /**
   * What the pane worked out from its own measurements, reported up.
   *
   * `active` is what tells the stage to fill its box instead of sizing itself.
   * `canSideBySide` is what decides whether the orientation toggle is offered
   * at all: it lives in the channel header, several hundred lines away, and a
   * toggle on a pane that cannot hold two columns is a toggle that lies.
   */
  onSplitStateChange?: (state: CallSplitState) => void;
  /**
   * Override for tests. The pane measures itself with a `ResizeObserver`,
   * which reports nothing at all through `react-dom/server`, so every layout
   * this component can draw would be unreachable from a Node test without it.
   * Same escape hatch `VoiceStatusBar` keeps for its `getDisplayMedia` probe.
   */
  paneSize?: PaneSize;
  stage: ReactNode;
  children: ReactNode;
  /**
   * THE CHAT'S OWN HEADER (2026-09-13). YouTube's live chat and Twitch's
   * stream chat both put a title, a count and the one "hide chat" control
   * at the top of the chat column; this pane used to have none, so it
   * started mid-scroll and the only way to put it away was a pair of
   * unlabeled chevrons at opposite edges of the divider. With this given
   * the header draws the title and meta, the orientation switch, "Esconder
   * vídeo" and "Esconder chat"; the divider keeps only the drag. When the
   * chat is hidden a "Mostrar chat" pill sits on the stage's corner; when
   * the video is hidden the header offers "Mostrar vídeo".
   */
  chatHeader?: CallSplitChatHeader;
  /**
   * PHONE CHAT FLOOR (`party_newcomer_experience`, `lib/party-newcomer.ts`).
   * A seatless viewer of a live watch party on a narrow pane whose divider
   * nobody has moved: the stage takes the 16:9 the picture can use instead of
   * `68svh`, and the chat gets the rest, never less than a share of the pane.
   * Off (the default) changes nothing. A drag stores a fraction, which wins.
   */
  phoneChatFloor?: boolean;
  /**
   * A server voice room on a phone (`lib/phone-room.ts`): the people have the
   * page and the chat is a page of its own, so the stored collapse is not read
   * and nothing here is written.
   */
  phoneRoom?: CallSplitPhoneRoom;
}

export interface CallSplitPhoneRoom {
  chatOpen: boolean;
  /** The phone is held sideways. */
  sideways: boolean;
  /** Messages that arrived while the people had the page. */
  unseen: number;
  /** The newest of them, on one line. */
  preview: string | null;
  onOpenChat: () => void;
  onCloseChat: () => void;
  /** Mute and leave, for the chat's header. Absent before joining. */
  controls?: ReactNode;
}

export interface CallSplitChatHeader {
  title: string;
  /** "12 assistindo", "3 na call": whatever the room is. */
  meta?: string;
  /** A short badge beside the meta, e.g. slow mode. */
  badge?: string;
  orientation?: {
    sideBySide: boolean;
    canToggle: boolean;
    onToggle: () => void;
  };
  /**
   * ONE PANEL WITH TABS (pass 4 of `docs/plans/WATCH_PARTY_UI.md`). When
   * present the title gives way to a row of tabs (Chat, Pessoas); the
   * caller renders whichever body the active tab asks for below this
   * header. The hide-video and hide-chat controls stay where they are.
   */
  tabs?: {
    items: readonly { id: string; label: string; count?: number }[];
    active: string;
    onSelect: (id: string) => void;
  };
  /**
   * The channel's own tools (pins, settings, the member list), when the page
   * header that normally carries them has stood down for the call stage.
   */
  actions?: ReactNode;
}

export interface CallSplitState {
  active: boolean;
  canSideBySide: boolean;
  /** The chat pane is put away, and its header with it. */
  chatHidden: boolean;
  /** The video pane is put away ("Esconder o vídeo"). */
  stageHidden: boolean;
}

export interface PaneSize {
  width: number;
  height: number;
}

function usePaneSize(ref: RefObject<HTMLDivElement | null>): PaneSize {
  const [size, setSize] = useState<PaneSize>({ width: 0, height: 0 });
  useEffect(() => {
    const element = ref.current;
    if (!element) {
      return;
    }
    const read = () =>
      setSize((previous) => {
        const width = Math.round(element.clientWidth);
        const height = Math.round(element.clientHeight);
        return previous.width === width && previous.height === height
          ? previous
          : { width, height };
      });
    read();
    if (typeof ResizeObserver === "undefined") {
      // No observer (an old WebView, a server render): the split still works,
      // it just will not follow a resize until something else re-renders.
      window.addEventListener("resize", read);
      return () => window.removeEventListener("resize", read);
    }
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

/** YouTube's 200 px and the stage's own gutters. */
const PHONE_VIDEO_STAGE_MIN_PX = 224;

/**
 * Whether the call's controls float on the stage (the stage marks itself
 * `data-bar-floats`): fullscreen, a phone held sideways with a picture on,
 * the chat hidden. The composer then carries no controls and gives up no
 * room for them.
 */
function useStageMark(
  paneRef: RefObject<HTMLDivElement | null>,
  attribute: "data-bar-floats" | "data-share-leads" | "data-video-stays",
): boolean {
  const [marked, setMarked] = useState(false);
  useEffect(() => {
    const pane = paneRef.current;
    if (!pane) {
      return;
    }
    const read = () => setMarked(pane.querySelector(`[${attribute}]`) !== null);
    read();
    if (typeof MutationObserver === "undefined") {
      return;
    }
    const observer = new MutationObserver(read);
    observer.observe(pane, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [attribute],
    });
    return () => observer.disconnect();
  }, [attribute, paneRef]);
  return marked;
}

/**
 * Whether the chat under the stage carries the music bar right now. A phone
 * held sideways gives the bar room from the picture, and the stage then
 * drops its people strip so the picture is not the only thing that shrinks.
 */
export const ChatMusicContext = createContext(false);

/**
 * Where the stage draws its errors and notices while the video is put away,
 * null while the stage is on screen and draws them itself.
 */
export const HiddenStageNoticesContext = createContext<HTMLElement | null>(null);

const NO_CHAT_NEED = { need: 0, music: 0, fila: 0 };

/**
 * The least an open music queue is cut to: its header, with the close
 * button. Below that the panel scrolls inside itself.
 */
const FILA_MIN_ROOM_PX = 40;

/**
 * The least height the chat pane can be given without cutting its composer
 * off: its header and the composer at its current size. No transcript is
 * reserved on top: a panel the person just opened may cover the messages for
 * as long as it is open, but it may not push the composer off the window.
 *
 * Not a constant, because the composer is not one size. With a picture on
 * the stage it carries the call's whole row of controls, and opening the
 * music queue puts a panel above it. A fixed floor sized for an empty
 * composer let a tall stage push both under the bottom of the window.
 *
 * `music` is the part of that which is the music bar in the composer, which
 * a picture with the controls floating on it still makes room for, and
 * `fila` the open queue inside it, the one part that can scroll.
 */
function useChatPaneNeed(
  ref: RefObject<HTMLDivElement | null>,
  enabled: boolean,
): { need: number; music: number; fila: number } {
  const [need, setNeed] = useState(NO_CHAT_NEED);
  useEffect(() => {
    const pane = ref.current;
    if (!enabled || !pane) {
      setNeed(NO_CHAT_NEED);
      return;
    }
    const watched = new Set<Element>();
    let resize: ResizeObserver | null = null;
    // What the last read found, so a mutation that changed none of it (a
    // message arriving in the transcript) costs no search of the pane.
    let seen: {
      header: HTMLElement | null;
      composer: HTMLElement | null;
      music: HTMLElement | null;
      fila: HTMLElement | null;
    } = { header: null, composer: null, music: null, fila: null };
    const findHeader = () => {
      // A direct child of the pane, so the transcript is never walked.
      for (const child of pane.children) {
        if (child.getAttribute("data-testid") === "call-split-chat-header") {
          return child as HTMLElement;
        }
      }
      return null;
    };
    const findMusic = (composer: HTMLElement | null) =>
      composer?.querySelector<HTMLElement>("[data-music-composer]") ?? null;
    const findFila = (music: HTMLElement | null) =>
      music?.querySelector<HTMLElement>('[data-music-fila="sheet"]') ?? null;
    const changed = () => {
      if (!seen.composer?.isConnected || !pane.contains(seen.composer)) {
        return true;
      }
      if (findHeader() !== seen.header) {
        return true;
      }
      const music = findMusic(seen.composer);
      return music !== seen.music || findFila(music) !== seen.fila;
    };
    const read = () => {
      const header = findHeader();
      const composer =
        seen.composer?.isConnected && pane.contains(seen.composer)
          ? seen.composer
          : pane.querySelector<HTMLElement>("[data-chat-composer]");
      const music = findMusic(composer);
      const fila = findFila(music);
      seen = { header, composer, music, fila };
      // The queue and the music bar come and go: let go of what left, so a
      // long call that opens the queue again and again holds no old panels.
      const present = new Set<Element>(
        [header, composer, music, fila].filter(
          (element): element is HTMLElement => element !== null,
        ),
      );
      for (const element of watched) {
        if (!present.has(element)) {
          resize?.unobserve(element);
          watched.delete(element);
        }
      }
      for (const element of present) {
        if (resize && !watched.has(element)) {
          resize.observe(element);
          watched.add(element);
        }
      }
      const next = composer
        ? Math.ceil((header?.offsetHeight ?? 0) + composer.offsetHeight)
        : 0;
      const nextMusic = composer ? Math.ceil(music?.offsetHeight ?? 0) : 0;
      const nextFila = composer ? Math.ceil(fila?.offsetHeight ?? 0) : 0;
      setNeed((previous) =>
        previous.need === next &&
        previous.music === nextMusic &&
        previous.fila === nextFila
          ? previous
          : { need: next, music: nextMusic, fila: nextFila },
      );
    };
    if (typeof ResizeObserver !== "undefined") {
      resize = new ResizeObserver(read);
    }
    // The composer mounts after the pane, and a channel switch replaces it.
    // The pane also holds the transcript, so a busy channel mutates it all
    // the time: at most one check per frame, not one per message, and with
    // ResizeObserver watching the sizes only a change of element reads again.
    let frame: number | null = null;
    const readSoon = () => {
      if (frame === null) {
        frame = requestAnimationFrame(() => {
          frame = null;
          if (!resize || changed()) {
            read();
          }
        });
      }
    };
    const mutation =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver(readSoon);
    // `hidden` too: a pane shown again measured zero while it was hidden.
    mutation?.observe(pane, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden"],
    });
    // Without ResizeObserver nothing reports a composer that grows when the
    // window narrows or turns, so a window resize asks again.
    const onWindowResize = resize ? null : readSoon;
    if (onWindowResize) {
      window.addEventListener("resize", onWindowResize);
    }
    read();
    return () => {
      resize?.disconnect();
      mutation?.disconnect();
      if (onWindowResize) {
        window.removeEventListener("resize", onWindowResize);
      }
      if (frame !== null) {
        cancelAnimationFrame(frame);
      }
    };
  }, [ref, enabled]);
  return need;
}

export function CallSplit({
  shape,
  kind = "call",
  preference,
  onPreferenceChange,
  onSplitStateChange,
  paneSize,
  stage,
  children,
  chatHeader,
  phoneChatFloor = false,
  phoneRoom,
}: CallSplitProps) {
  const paneRef = useRef<HTMLDivElement>(null);
  const stagePaneRef = useRef<HTMLDivElement>(null);
  const chatPaneRef = useRef<HTMLDivElement>(null);
  const measured = usePaneSize(paneRef);
  // The stage's own size, measured, for the case where nobody has dragged yet
  // and it is still sizing itself. That number is what the divider reports and
  // what a first drag starts from, so the handle never jumps under the pointer.
  const naturalStage = usePaneSize(stagePaneRef);
  const { width, height } = paneSize ?? measured;
  // Side by side is a claim about width AND about there being a picture. A
  // pane that cannot hold two columns, or a stage with nothing on it, draws
  // the stacked layout without touching what is stored: widening the window,
  // or somebody turning a camera on, brings the choice back on its own.
  // A video that may not be hidden while it plays (the Rádio's, see
  // `MusicStagePanel`): held sideways, the chat opens beside it on any width.
  const videoStays = useStageMark(stagePaneRef, "data-video-stays");
  const videoBesideChat =
    videoStays && phoneRoom?.sideways === true && shape === "expanded";
  const orientation = videoBesideChat ? "side-by-side" : resolveOrientation(
    phoneRoom
      ? phoneRoom.sideways
        ? "side-by-side"
        : "stacked"
      : effectiveOrientation(preference, kind),
    width,
    shape,
    kind,
  );
  const { t } = useTranslation();
  // Beside a running app (`app_pane_layout_v2`): see `appColumnStageTarget`,
  // and the chat the strip's toggle put away, which takes its header and the
  // divider with it while the call stays.
  const appColumn = useAppColumn();
  const chatAway = appColumn.active && appColumn.chatAway;
  // The chat is away and the call has pictures: the pictures are still a tile
  // (16:9 plus the bar), at the top of their column, not a black column with a
  // picture floating in its middle. On a phone the column is only as tall as
  // the tile, so its height cannot be what caps it.
  const awayPictures = chatAway && shape === "expanded";
  const sideBySide = orientation === "side-by-side";
  const isWatchAudience = kind === "watch-audience";
  // Same rule as the orientation, one line below it on purpose: stored is what
  // they asked for, this is what the pane can honour now.
  const {
    need: measuredChatNeed,
    music: musicNeed,
    fila: filaHeight,
  } = useChatPaneNeed(chatPaneRef, !sideBySide);
  const shareLeads = useStageMark(stagePaneRef, "data-share-leads");
  const collapsed = phoneRoom
    ? phoneRoomCollapsed({
        chatOpen: phoneRoom.chatOpen,
        shareLeads: shareLeads && shape === "expanded",
        sideways: phoneRoom.sideways,
        besideFits: sideBySide,
        shareRoom: height - measuredChatNeed,
      })
    : resolveCollapsed(preference.collapsed, shape);
  // The audience's own column is the one exception to "unset means the stage
  // keeps its old sizing": nobody dragging it yet should still look like
  // Twitch, not like whatever a video's intrinsic width happens to be. So a
  // null `watchAudienceSide` is not "nothing chosen", it is "compute ~340px
  // of chat against the pane RIGHT NOW" — recomputed every render until a
  // drag freezes it into an ordinary stored fraction, same as `side`.
  const fraction = sideBySide
    ? isWatchAudience
      ? (preference.watchAudienceSide ?? watchAudienceDefaultSide(width))
      : kind === "room" || kind === "dm"
        ? redesignCallSide(preference.side, width, kind)
        : preference.side
    : preference.stacked;
  const container = sideBySide ? width : height;
  const redesignOn = useRedesign();
  // In a wide window under the redesign the chat under a call also keeps room
  // for a couple of messages, until somebody drags. The composer's own need
  // left it a header and a message box with nothing between them.
  const roomForMessages =
    redesignOn &&
    (kind === "room" || kind === "dm") &&
    !sideBySide &&
    preference.stacked === null &&
    width >= PHONE_PANE_MAX_WIDTH_PX &&
    container >= CALL_CHAT_ROOM_MIN_PANE_PX;
  const chatNeed =
    roomForMessages && measuredChatNeed > 0
      ? Math.max(measuredChatNeed, CALL_CHAT_ROOM_PX)
      : measuredChatNeed;
  // Stacked, the chat's floor is whatever its composer needs right now, so a
  // panel opening above the composer takes its room from the stage.
  const bounds = useMemo(() => {
    const fixed = splitBounds(orientation, kind);
    return sideBySide
      ? fixed
      : { ...fixed, minChat: Math.max(fixed.minChat, chatNeed) };
  }, [orientation, kind, sideBySide, chatNeed]);

  // Two different questions, and conflating them is how a default gets
  // rewritten by accident.
  //
  // `resizable` is "is there a divider": an expanded stage in a pane with room
  // for both minimums. A phone held sideways fails it, and then this component
  // draws exactly what the app drew before it existed.
  //
  // `sized` is "does the pane own the stage's size": only once somebody has
  // actually moved the divider. Until then the stage keeps its own height rule
  // and the transcript keeps the rest, so the minimums bound a drag rather
  // than silently re-deciding every first render. The one exception is the
  // watch-audience column, which is sized from the very first render — see
  // `fraction` above.
  // A COLLAPSED PANE HAS NO DIVIDER, because there is nothing between two
  // things to drag. The minimums stop applying to the hidden pane for the
  // same reason: they exist so a DRAG cannot strand somebody with a sliver,
  // and a collapse is a deliberate, named, reversible act rather than a slip
  // of the pointer. The visible pane simply takes the whole container, which
  // is by definition at least its own minimum.
  const resizable =
    shape === "expanded" &&
    collapsed === "none" &&
    !chatAway &&
    // Fingers move between two pages there, not a divider.
    !phoneRoom &&
    splitAvailable(container, orientation, kind);
  // Nobody has dragged and an app is beside us: the picture is a tile. Also in
  // a column too short to offer a divider (a phone): there the tile leaves the
  // composer what it needs, rather than the stage's own `68svh` taking it all.
  const appDefault =
    appColumn.active &&
    shape === "expanded" &&
    collapsed === "none" &&
    !chatAway &&
    !sideBySide &&
    fraction === null &&
    width > 0 &&
    container > 0;
  // The phone floor only speaks where nobody has an opinion yet: stacked, a
  // narrow pane, `stacked` still null. The person's own drag stores a fraction
  // and from then on it is theirs.
  const phoneNarrow =
    phoneChatFloor &&
    isWatchAudience &&
    shape === "expanded" &&
    collapsed === "none" &&
    !sideBySide &&
    fraction === null &&
    width > 0 &&
    width < PHONE_PANE_MAX_WIDTH_PX;
  const phoneFloor = phoneNarrow && resizable;
  // A pane too short for both minimums (a small phone, the keyboard up, the
  // browser's own bars) would fall back to the `68svh` stage and push the chat
  // off the screen, which is the whole thing this is for. There the stage
  // simply takes under half and there is no divider to offer.
  const phoneShort = phoneNarrow && !resizable && container > 0;
  // A phone in an ordinary call under the redesign: see `phoneCallStageTarget`.
  // Not while the controls float on the picture (held sideways): there the
  // picture has the screen.
  const barFloats = useStageMark(stagePaneRef, "data-bar-floats");
  const phoneCall =
    redesignOn &&
    (kind === "room" || kind === "dm") &&
    !appColumn.active &&
    shape === "expanded" &&
    collapsed === "none" &&
    !sideBySide &&
    !barFloats &&
    // A height dragged on another screen says nothing about a phone's.
    (fraction === null || phoneRoom !== undefined) &&
    chatNeed > 0 &&
    container > 0 &&
    width > 0 &&
    width < PHONE_PANE_MAX_WIDTH_PX;
  // A phone held sideways with the chat open: the chat takes the least it can
  // be read at, and the call the rest.
  const phoneSide = phoneRoom?.sideways === true && collapsed === "none";
  const sizedByChoice =
    phoneSide ||
    (resizable && (fraction !== null || phoneFloor)) ||
    phoneShort ||
    appDefault ||
    phoneCall;
  // A stage still on its own height rule that leaves the composer too little
  // room. Held at the height it had when that happened, and released only once
  // that height fits again, rather than re-measured: once the pane sizes it,
  // the stage's measured height is the pane's answer, not its own.
  const [squeezedFrom, setSqueezedFrom] = useState<number | null>(null);
  // Also when the pane is too short to offer a divider at all (a phone held
  // sideways while a call rings, before any picture brings the full-screen
  // takeover): the stage's own height rule then filled the pane and pushed
  // the composer, with hang-up in it, below the screen.
  // Not while the call's controls float on the stage (a phone held
  // sideways with a picture, takeover or not): the picture keeps its height
  // and the chat takes what is left. Squeezing it for the composer shrank
  // it to nothing. The music bar is the exception, and the stage's own
  // height rule takes care of it (`--chat-music-h` below).
  const canSqueeze =
    !sizedByChoice &&
    !sideBySide &&
    chatNeed > 0 &&
    shape === "expanded" &&
    collapsed === "none" &&
    container > 0 &&
    (resizable || !barFloats);
  // The divider is only drawn when the pane is resizable.
  const squeezeGap = resizable ? CALL_SPLIT_DIVIDER_PX : 0;
  // The open music queue is the one part of the composer that scrolls. A
  // long one pushed the message box and the call's controls below the
  // window, so it gets what the pane has left once the stage keeps its
  // minimum (or its current size, when it is not the expanded stage), and
  // scrolls inside that.
  const stageFloor =
    collapsed === "stage"
      ? 0
      : shape === "expanded"
        ? bounds.minStage
        : naturalStage.height;
  const filaRoom =
    !sideBySide && filaHeight > 0 && container > 0
      ? Math.max(
          FILA_MIN_ROOM_PX,
          container - squeezeGap - stageFloor - (chatNeed - filaHeight),
        )
      : null;
  // A new width means a new natural height for the picture (a 16:9 share in
  // a narrower pane is shorter), so the held height is measured again.
  const squeezeWidthRef = useRef(width);
  useEffect(() => {
    if (squeezeWidthRef.current !== width) {
      squeezeWidthRef.current = width;
      setSqueezedFrom(null);
    }
  }, [width]);
  useEffect(() => {
    if (!canSqueeze) {
      setSqueezedFrom(null);
      return;
    }
    if (squeezedFrom === null) {
      if (
        naturalStage.height > 0 &&
        naturalStage.height + squeezeGap + chatNeed > container
      ) {
        setSqueezedFrom(naturalStage.height);
      }
    } else if (squeezedFrom + squeezeGap + chatNeed <= container) {
      setSqueezedFrom(null);
    }
  }, [canSqueeze, chatNeed, container, naturalStage.height, squeezedFrom, squeezeGap]);
  const squeezed = canSqueeze && squeezedFrom !== null;
  const sized = sizedByChoice || squeezed;
  const stagePx = !sized
    ? null
    : squeezed
      ? resizable
        ? clampSplit({
            fraction: splitFraction(squeezedFrom ?? 0, container),
            container,
            ...bounds,
          })
        : // No divider and no minimums to share: the composer keeps what it
          // needs, the stage takes the rest.
          Math.max(0, Math.min(squeezedFrom ?? 0, container - chatNeed))
      : phoneSide
      ? Math.max(
          videoBesideChat ? PHONE_VIDEO_STAGE_MIN_PX : 0,
          container - MIN_ROOM_CHAT_WIDTH_PX,
        )
      : phoneCall
      ? phoneCallStageTarget(container, chatNeed, shareLeads ? phoneShareNeed(width) : 0)
      : phoneShort
      ? phoneShortStageHeight(container)
      : appDefault
        ? resizable
          ? clampSplit({
              fraction: splitFraction(appColumnStageTarget(width, container), container),
              container,
              ...bounds,
            })
          : Math.max(0, Math.min(appColumnStageTarget(width, container), container - chatNeed))
      : phoneFloor
        ? clampSplit({
            fraction: splitFraction(
              phoneStageTarget(
                container,
                width,
                bounds.minChat,
                CALL_SPLIT_DIVIDER_PX,
              ),
              container,
            ),
            container,
            ...bounds,
          })
        : clampSplit({ fraction: fraction ?? 0, container, ...bounds });
  /** Where the divider is right now, dragged or not. */
  const dividerAt =
    stagePx ?? (sideBySide ? naturalStage.width : naturalStage.height);

  // Asked of the same function that draws the layout, rather than restated:
  // the toggle offering an arrangement the pane would refuse to draw is the
  // bug this used to have on an empty stage, in the other direction.
  const canSideBySide =
    resolveOrientation("side-by-side", width, shape, kind) === "side-by-side";
  // `active` is "the pane owns the stage's size", and a stage with the chat
  // put away owns all of it. Without this the stage keeps its own `68svh`
  // rule inside a pane it has entirely to itself, and the person who asked
  // for the call to fill the pane gets a band of empty pane under it.
  const fills = sized || collapsed === "chat" || awayPictures;
  const awayPx = awayPictures
    ? appColumn.column === "stage" && container > 0
      ? appColumnStageTarget(width, container, 1)
      : Math.min(
          appColumnStageTarget(width, Number.MAX_SAFE_INTEGER, 1),
          appColumn.belowCap ?? Number.MAX_SAFE_INTEGER,
        )
    : null;
  const chatHidden = collapsed === "chat";
  const stageHidden = collapsed === "stage";
  const [noticesEl, setNoticesEl] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    onSplitStateChange?.({ active: fills, canSideBySide, chatHidden, stageHidden });
  }, [fills, canSideBySide, chatHidden, stageHidden, onSplitStateChange]);

  const setCollapsed = useCallback(
    (next: CallSplitCollapsed) => {
      onPreferenceChange({ ...preference, collapsed: next }, true);
    },
    [onPreferenceChange, preference],
  );

  const dragRef = useRef<{ origin: number; startPx: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  const commitFraction = useCallback(
    (next: number, persist: boolean) => {
      onPreferenceChange(
        sideBySide
          ? isWatchAudience
            ? { ...preference, watchAudienceSide: next }
            : { ...preference, side: next }
          : { ...preference, stacked: next },
        persist,
      );
    },
    [onPreferenceChange, preference, sideBySide, isWatchAudience],
  );

  const applyPx = useCallback(
    (px: number, persist: boolean) => {
      const clamped = clampSplit({
        fraction: splitFraction(px, container),
        container,
        ...bounds,
      });
      commitFraction(splitFraction(clamped, container), persist);
    },
    [bounds, commitFraction, container],
  );

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!resizable || event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    // From wherever the divider is standing, which on the first drag of a
    // call is the height the stage gave itself.
    dragRef.current = {
      origin: sideBySide ? event.clientX : event.clientY,
      startPx: dividerAt,
    };
    setDragging(true);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) {
      return;
    }
    const moved = (sideBySide ? event.clientX : event.clientY) - drag.origin;
    applyPx(drag.startPx + moved, false);
  };

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) {
      return;
    }
    dragRef.current = null;
    setDragging(false);
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    const moved = (sideBySide ? event.clientX : event.clientY) - drag.origin;
    applyPx(drag.startPx + moved, true);
  };

  // Double-click (or Enter) snaps the stage to the picture: no black bands
  // above and below, or at the sides. Measured on the largest picture with a
  // size, then measured again after the layout settles, because with more
  // than one tile the picture does not grow one for one with the stage.
  const fitToPicture = () => {
    if (!resizable) {
      return;
    }
    let passes = 0;
    const step = () => {
      const pane = stagePaneRef.current;
      const video = pane
        ? Array.from(pane.querySelectorAll("video"))
            .filter((element) => element.videoWidth > 0)
            .map((element) => ({ element, box: element.getBoundingClientRect() }))
            .sort((a, b) => b.box.width * b.box.height - a.box.width * a.box.height)[0]
        : undefined;
      if (!video) {
        return;
      }
      const delta = fitToPictureDelta({
        boxWidth: video.box.width,
        boxHeight: video.box.height,
        videoWidth: video.element.videoWidth,
        videoHeight: video.element.videoHeight,
        sideBySide,
      });
      if (Math.abs(delta) < 2) {
        return;
      }
      // From the stage's size as laid out now, not a running total: a pass
      // the minimums clamped must not carry its overshoot into the next.
      const box = pane!.getBoundingClientRect();
      applyPx((sideBySide ? box.width : box.height) + delta, true);
      passes += 1;
      if (passes < 3) {
        requestAnimationFrame(() => requestAnimationFrame(step));
      }
    };
    step();
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!resizable) {
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      fitToPicture();
      return;
    }
    const step = event.shiftKey
      ? CALL_SPLIT_STEP_COARSE_PX
      : CALL_SPLIT_STEP_PX;
    const grow = sideBySide ? "ArrowRight" : "ArrowDown";
    const shrink = sideBySide ? "ArrowLeft" : "ArrowUp";
    let deltaPx: number | null = null;
    if (event.key === grow) {
      deltaPx = step;
    } else if (event.key === shrink) {
      deltaPx = -step;
    } else if (event.key === "Home") {
      deltaPx = -container;
    } else if (event.key === "End") {
      deltaPx = container;
    }
    if (deltaPx === null) {
      return;
    }
    event.preventDefault();
    // From where the divider is drawn, and clamped by the live floors (the
    // composer's measured height included), the same as a drag: a stored
    // fraction past what can be drawn made presses look dead.
    const nudged = nudgeSplit({
      fraction: splitFraction(dividerAt, container),
      container,
      orientation,
      deltaPx,
      bounds,
    });
    commitFraction(
      splitFraction(clampSplit({ fraction: nudged, container, ...bounds }), container),
      true,
    );
  };

  const usable = Math.max(1, container - CALL_SPLIT_DIVIDER_PX);
  const percent = Math.min(100, Math.round((dividerAt / usable) * 100));
  const minPercent = Math.round((bounds.minStage / usable) * 100);
  const maxPercent = Math.round(((usable - bounds.minChat) / usable) * 100);

  return (
    <div
      ref={paneRef}
      data-call-split={resizable ? orientation : "off"}
      data-call-split-sized={sized ? "" : undefined}
      data-call-split-phone-floor={phoneFloor || phoneShort ? "" : undefined}
      data-call-split-collapsed={collapsed === "none" ? undefined : collapsed}
      className={cn(
        "flex min-h-0 min-w-0 flex-1",
        // Also where a sideways phone is too narrow for both columns: the way to
        // the chat is a column beside the people either way.
        sideBySide || phoneRoom?.sideways ? "flex-row" : "flex-col",
      )}
    >
      {/* HIDDEN, NOT UNMOUNTED, and the first version of this made exactly
          that mistake. Unmounting the stage takes its `onShapeChange`
          reporter with it, so the pane's shape falls to "none",
          `resolveCollapsed` stops honouring the collapse, and the stage comes
          straight back: a click that undid itself. Hiding it also keeps the
          media alive, which is what anybody hiding the video to read the chat
          wants: `lib/remote-video-delivery.ts` tears a subscription down when
          the last `<video>` bound to it LEAVES THE TREE, and coming back from
          a collapse should not cost a renegotiation. */}
      <div
        ref={stagePaneRef}
        data-call-split-stage=""
        hidden={collapsed === "stage"}
        className={cn(
          "relative flex min-h-0 min-w-0 flex-col",
          // A fullscreen stage takes the pane: the element-fullscreen mode
          // sizes itself `h-full`, and `h-full` of a shrink-to-fit box is
          // zero. Everything else is either the dragged size below or the
          // stage's own height rule, and both want to shrink to fit.
          //
          // A HIDDEN CHAT MAKES THE STAGE THE WHOLE PANE, and it has to be
          // said here rather than left to `shrink-0`: with the transcript
          // gone there is nothing to shrink against, so the stage sizes to
          // its own content and a video runs straight off the pane and under
          // the member list, taking the restore strip off-screen with it.
          collapsed === "chat" || shape === "fullscreen"
            ? "flex-1"
            : "shrink-0",
          // CLIP WHENEVER THE PANE OWNS THE SIZE, which is `fills` and not
          // `sized`. It used to be `sized` alone, and `sized` is false the
          // moment either pane is collapsed (`resizable` requires
          // `collapsed === "none"`). So the one state where the stage is
          // given the WHOLE pane was also the one state with no guard on it:
          // a child that sized itself larger than the pane ran straight out
          // of the bottom, painted over the restore strip and over whatever
          // the app draws below, and the person could not find their way
          // back. The watch party's setup surface was exactly such a child.
          //
          // That child is fixed (`WatchPartyPanel`'s `fill`), and this stays
          // anyway: the pane is the thing that measured itself, so it is the
          // thing that should hold the line. A stage that gets its own height
          // wrong should be cut off inside its pane, not allowed to redraw
          // the window.
          fills && "overflow-hidden",
        )}
        style={
          awayPx !== null && awayPx > 0
            ? { height: awayPx }
            : stagePx === null
            ? musicNeed > 0
              ? ({ "--chat-music-h": `${musicNeed}px` } as CSSProperties)
              : undefined
            : sideBySide
              ? { width: stagePx }
              : { height: stagePx }
        }
      >
        {/* Not for a stage the person sized by dragging: there the music
            bar takes nothing from the picture. A squeeze counts, because
            the bar is part of what the squeeze makes room for. */}
        <ChatMusicContext.Provider
          value={musicNeed > 0 && (stagePx === null || squeezed)}
        >
          <HiddenStageNoticesContext.Provider
            value={stageHidden ? noticesEl : null}
          >
            {stage}
          </HiddenStageNoticesContext.Provider>
        </ChatMusicContext.Provider>
        {/* THE WAY BACK TO THE CHAT, on the stage's corner where YouTube and
            Twitch put theirs, instead of a full-height strip at the edge.
            Under the redesign it is a tab on the stage's right edge, where
            the chat went, always showing while the chat is away: the top
            right is the content's own controls (the music panel's "Ver no
            palco"), and the bottom is the control bar's band, whose box
            takes every click across the stage's whole width (it once sat
            there, drawn but dead). Above the bar's layer (`STAGE_LAYER`
            chrome, z-50), under its menus (z-60). */}
        {collapsed === "chat" && !phoneRoom && (
          <button
            type="button"
            data-testid="call-split-restore"
            data-call-split-restore="chat"
            aria-label={t("call.split.restoreChat")}
            className={cn(
              "absolute right-2 top-10 z-20 flex items-center gap-1 rounded-full bg-ink/80 px-2.5 py-1 text-xs text-paper shadow backdrop-blur-sm hover:bg-ink-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
              "redesign:right-0 redesign:top-1/2 redesign:z-[55] redesign:-translate-y-1/2 redesign:flex-col redesign:gap-2 redesign:rounded-l-xl redesign:rounded-r-none redesign:bg-accent redesign:px-2 redesign:py-3.5 redesign:text-sm redesign:font-semibold redesign:text-on-accent redesign:shadow-[var(--popover-shadow)] redesign:backdrop-blur-none redesign:hover:bg-accent-hover redesign:hover:text-on-accent redesign:focus-visible:ring-inset redesign:focus-visible:ring-focus-ring",
            )}
            onClick={() => setCollapsed("none")}
          >
            <IconSwap off={MessageSquare} on={ChatCircle} size="sm" offClassName="h-3.5 w-3.5" />
            <span className="redesign:[writing-mode:vertical-rl]">{t("call.split.restoreChat")}</span>
          </button>
        )}
      </div>
      {phoneRoom && !phoneRoom.chatOpen && (
        <PhoneChatDoor room={phoneRoom} />
      )}
      {collapsed !== "none" ? null : resizable ? (
        <SplitDivider
          sideBySide={sideBySide}
          dragging={dragging}
          percent={percent}
          minPercent={minPercent}
          maxPercent={maxPercent}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onKeyDown={onKeyDown}
          onDoubleClick={fitToPicture}
        />
      ) : null}
      {/* Same reasoning for the transcript: unmounting it would lose the
          scroll position and re-fetch the page on every restore. */}
      <div
        ref={chatPaneRef}
        data-call-split-chat=""
        hidden={collapsed === "chat" || chatAway}
        className="flex min-h-0 min-w-0 flex-1 flex-col"
        style={
          filaRoom === null
            ? undefined
            : ({ "--fila-room": `${filaRoom}px` } as CSSProperties)
        }
      >
        {chatHeader && (shape !== "none" || phoneRoom) && (
          <ChatPaneHeader
            header={chatHeader}
            videoHidden={collapsed === "stage"}
            room={kind === "room"}
            // Beside an app the strip's Chat toggle is the one way to put the
            // chat away, and hiding the video would take the call's controls
            // with it (they live on the stage there, not in the composer).
            canHideChat={resizable && !appColumn.active}
            onBackToRoom={phoneRoom?.onCloseChat}
            roomControls={phoneRoom?.controls}
            onHideChat={() => setCollapsed("chat")}
            onHideVideo={() => setCollapsed("stage")}
            onShowVideo={() => setCollapsed("none")}
          />
        )}
        {/* The call's errors and notices, while the pane that draws them is
            put away. The stage portals them here. */}
        {stageHidden && <div ref={setNoticesEl} data-call-split-notices="" />}
        {children}
      </div>
      {/* The rest of a side column holding only the call's pictures: where the
          chat was, and the way back to it, rather than a void. */}
      {awayPictures && appColumn.column === "stage" && (
        <div
          data-app-chat-away=""
          className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 border-t border-border bg-surface-0 p-4 text-center"
        >
          <p className="text-xs text-text-tertiary">{t("apps.chat.away")}</p>
          <Button type="button" size="sm" variant="secondary" onClick={appColumn.showChat}>
            <MessageSquare className="h-4 w-4" aria-hidden="true" />
            {t("apps.chat.show")}
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * THE WAY TO THE CHAT ON A PHONE: one line where the message box was, under
 * the call's bar, with the newest message nobody has read and how many there
 * are. The whole line is the button.
 */
function PhoneChatDoor({ room }: { room: CallSplitPhoneRoom }) {
  const { t } = useTranslation();
  const label =
    room.unseen > 0
      ? t("call.phone.openChatUnread", { count: room.unseen })
      : t("call.phone.openChat");
  if (room.sideways) {
    // Height is what a sideways phone has least of: a column beside the
    // people instead of a line under them.
    return (
      <div className="flex shrink-0 items-center bg-[color:var(--call-stage-bg)] py-3 pr-[max(0.75rem,env(safe-area-inset-right))]">
        <button
          type="button"
          data-testid="phone-chat-door"
          aria-label={label}
          className="relative flex h-full w-12 items-center justify-center rounded-[var(--call-tile-radius)] bg-[color:var(--call-tile-bg)] text-text-secondary transition-colors duration-[var(--duration-fast)] active:bg-[color:var(--call-control-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--color-focus-ring)] motion-reduce:transition-none"
          onClick={room.onOpenChat}
        >
          <Icon icon={ChatCircle} kind="object" size="md" />
          <CountBadge
            count={room.unseen}
            pop
            className="absolute left-1/2 top-3 -translate-x-1/2"
          />
        </button>
      </div>
    );
  }
  return (
    <div className="shrink-0 bg-[color:var(--call-stage-bg)] px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      <button
        type="button"
        data-testid="phone-chat-door"
        aria-label={label}
        className="flex h-12 w-full items-center gap-3 rounded-[var(--call-tile-radius)] bg-[color:var(--call-tile-bg)] px-4 text-left text-sm text-text-secondary transition-colors duration-[var(--duration-fast)] active:bg-[color:var(--call-control-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--color-focus-ring)] motion-reduce:transition-none"
        onClick={room.onOpenChat}
      >
        <Icon icon={ChatCircle} kind="object" size="md" className="shrink-0" />
        <span
          key={room.preview ?? ""}
          className={cn(
            "min-w-0 flex-1 truncate",
            room.preview ? "animate-fade-in text-text" : "font-medium",
          )}
        >
          {room.preview ?? t("call.split.chatTitle")}
        </span>
        <CountBadge count={room.unseen} pop />
        <Icon icon={CaretUp} kind="symbol" size="sm" className="shrink-0" />
      </button>
    </div>
  );
}

/**
 * The handle.
 *
 * Nobody is going to be told this is draggable, so it says so three times over
 * without a word of copy: it is a raised bar rather than a border, it carries
 * a grip pill in the middle the way every resizable pane in every editor does,
 * and the cursor changes to the resize arrows before the pointer is on it (the
 * hit area is taller than the line it draws). The tooltip is for the fourth
 * kind of person, and for the keyboard: the separator takes focus, and the
 * arrows move it.
 */
function SplitDivider({
  sideBySide,
  dragging,
  percent,
  minPercent,
  maxPercent,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onKeyDown,
  onDoubleClick,
}: {
  sideBySide: boolean;
  dragging: boolean;
  percent: number;
  minPercent: number;
  maxPercent: number;
  onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  onDoubleClick: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      data-call-split-boundary=""
      className={cn(
        "flex shrink-0",
        sideBySide ? "h-full flex-col" : "w-full flex-row",
      )}
    >
      {/* ONLY THE DRAG (2026-09-13). The two chevrons that used to sit at
          either end of this bar, one hiding the video and one hiding the
          chat, were the same shape doing two different things at opposite
          edges of the screen with no word on either. Hiding a pane is now a
          labeled control in the chat's header (`ChatPaneHeader`), and the
          way back is a pill on the stage or a button in that same header. */}
      <Tooltip
        label={t("call.split.resize")}
        detail={t("call.split.hint")}
        side={sideBySide ? "right" : "bottom"}
      >
        <div
          role="separator"
          tabIndex={0}
          data-testid="call-split-divider"
          aria-orientation={sideBySide ? "vertical" : "horizontal"}
          aria-valuenow={percent}
          aria-valuemin={minPercent}
          aria-valuemax={maxPercent}
          aria-valuetext={t("call.split.value", { percent })}
          className={cn(
            // 20px tall (`CALL_SPLIT_DIVIDER_PX`), so the bar reads as a control
            // rather than a hairline: a host on production could not find the
            // 8px version. The `::before` still reaches 6px into each neighbour
            // without taking any layout, which is also why the resize cursor
            // appears just before the pointer arrives.
            "group relative flex touch-none select-none items-center justify-center border-y border-ink-4/60 bg-ink-2/70 transition-colors before:absolute before:content-[''] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent",
            // `flex-1` rather than `w-full` / `h-full`: the handle shares the
            // boundary with the two collapse buttons now, and a child claiming
            // the whole length of its own parent would push them off the end.
            sideBySide
              ? "w-5 flex-1 cursor-col-resize border-x border-y-0 before:inset-y-0 before:-inset-x-1.5 redesign:w-[20px]"
              : "h-5 flex-1 cursor-row-resize before:inset-x-0 before:-inset-y-1.5 redesign:h-[20px]",
            dragging ? "bg-accent/25" : "hover:bg-ink-3",
            // Under the redesign the bar is a hairline, the way an editor's
            // pane edge is: 1px of border inside the same 20px hit area (so
            // every clamp keeps its number), which turns accent and doubles
            // on hover, focus and drag. The grip pill goes; the cursor and
            // the tooltip are what say it moves.
            //
            // THE LINE SITS ON THE STAGE'S EDGE, not in the middle of the
            // hit area. The area itself is transparent, so it shows the
            // conversation pane's colour (`--color-pane-main`), while the
            // stage paints `--call-stage-bg` (surface-0 on dark, the canvas
            // grey on light). A centred line left 10px of that other tone
            // between the stage and the line, which read as padding on the
            // stage. Pinned to the leading edge, the whole strip behind the
            // line is pane colour and merges with the chat. Stacked, the
            // line starts 1px up so it covers the stage's own `border-b`
            // instead of drawing a second hairline beside it.
            "after:hidden after:content-[''] redesign:border-0 redesign:bg-transparent redesign:hover:bg-transparent redesign:focus-visible:ring-0 redesign:after:absolute redesign:after:block redesign:after:bg-[color:var(--color-border)] redesign:after:transition-[background-color,width,height] redesign:after:duration-[var(--duration-fast)] redesign:hover:after:bg-accent redesign:focus-visible:after:bg-accent motion-reduce:after:transition-none",
            sideBySide
              ? "redesign:after:inset-y-0 redesign:after:left-0 redesign:after:w-px redesign:hover:after:w-0.5 redesign:focus-visible:after:w-0.5"
              : "redesign:after:inset-x-0 redesign:after:-top-px redesign:after:h-px redesign:hover:after:h-0.5 redesign:focus-visible:after:h-0.5",
            dragging &&
              (sideBySide
                ? "redesign:after:w-0.5 redesign:after:bg-accent"
                : "redesign:after:h-0.5 redesign:after:bg-accent"),
          )}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          onKeyDown={onKeyDown}
          onDoubleClick={onDoubleClick}
        >
          <span
            aria-hidden="true"
            className={cn(
              // A finger has no cursor or tooltip to say it moves, so the
              // grip stays there under the redesign too.
              "rounded-full transition-colors redesign:hidden redesign:pointer-coarse:block redesign:pointer-coarse:bg-[color:var(--color-border-strong)]",
              sideBySide ? "h-14 w-1.5" : "h-1.5 w-14",
              dragging ? "bg-accent" : "bg-paper-muted/60 group-hover:bg-paper",
            )}
          />
        </div>
      </Tooltip>
    </div>
  );
}

/**
 * The chat column's header: what this is, how many are here, and the three
 * layout controls that used to live on the divider and in the page header.
 */
function ChatPaneHeader({
  header,
  videoHidden,
  room = false,
  canHideChat,
  onBackToRoom,
  roomControls,
  onHideChat,
  onHideVideo,
  onShowVideo,
}: {
  header: CallSplitChatHeader;
  videoHidden: boolean;
  /**
   * A server voice call under the redesign: the stage is the room's cards
   * whether or not anybody has a camera on, so it is "the call", not "the
   * video", that goes away and comes back.
   */
  room?: boolean;
  canHideChat: boolean;
  /** On a phone the chat is a page over the room's, and this is the way back. */
  onBackToRoom?: () => void;
  /** The call's mute and leave, beside the way back to it. */
  roomControls?: ReactNode;
  onHideChat: () => void;
  onHideVideo: () => void;
  onShowVideo: () => void;
}) {
  const { t } = useTranslation();
  const redesign = useRedesign();
  const restoreLabel = t(
    room ? "call.split.restoreCall" : "call.split.restoreStage",
  );
  const collapseLabel = t(
    room ? "call.split.collapseCall" : "call.split.collapseStage",
  );
  const headerReach = cn(
    TOUCH_REACH_CHIP_REDESIGN,
    "redesign:pointer-coarse:after:-inset-x-2",
  );
  const iconButton =
    "flex h-7 w-7 items-center justify-center rounded-[var(--radius-control)] text-paper-muted hover:bg-surface-2 hover:text-paper focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent";
  return (
    <div
      data-testid="call-split-chat-header"
      className="flex shrink-0 items-center gap-2 border-b border-ink-4/60 bg-ink-2 px-3 py-1.5"
    >
      {/* The way back leads, as on any page. With text at 200% on a small
          phone (`data-narrow-text`) its words are all there is room for. */}
      {onBackToRoom && (
        <Button
          size="sm"
          variant="secondary"
          data-testid="phone-chat-back"
          className={cn("min-w-0 shrink", TOUCH_REACH_CHIP_REDESIGN)}
          onClick={onBackToRoom}
        >
          <Icon icon={UsersThree} kind="object" size="sm" className="shrink-0 [:root[data-narrow-text]_&]:hidden" />
          <span className="truncate leading-normal">{t("call.phone.backToRoom")}</span>
        </Button>
      )}
      <span
        className={cn(
          "flex min-w-0 flex-1 items-center gap-1 truncate text-xs",
          onBackToRoom && "justify-end [:root[data-narrow-text]_&]:sr-only",
          // Mute and leave need the room, and the button beside them already
          // says this is not the call.
          roomControls && "sr-only",
        )}
      >
        {header.tabs ? (
          <Tabs
            variant="pill"
            size="xs"
            label={redesign ? header.title : undefined}
            legacy="plain"
            value={header.tabs.active}
            onValueChange={(id) => header.tabs?.onSelect(id)}
            items={header.tabs.items.map((tab) => ({
              id: tab.id,
              label: tab.label,
              count: tab.count,
              data: { "data-watch-party-panel-tab": tab.id },
            }))}
          />
        ) : (
          <span
            className={cn("font-semibold text-paper", onBackToRoom && "truncate")}
          >
            {header.title}
          </span>
        )}
        {header.meta && (
          <span className="text-paper-muted"> · {header.meta}</span>
        )}
        {header.badge && (
          <span className="ml-2 rounded-full border border-warning/40 bg-warning/10 px-1.5 py-px text-[10px] text-warning">
            {header.badge}
          </span>
        )}
      </span>
      {header.actions && (
        <span
          data-call-split-chat-actions=""
          className="flex shrink-0 items-center gap-0.5"
        >
          {header.actions}
        </span>
      )}
      {roomControls && (
        <span className="ml-auto flex shrink-0 items-center">{roomControls}</span>
      )}
      {header.orientation?.canToggle && !videoHidden && !onBackToRoom && (
        <Tooltip
          label={
            header.orientation.sideBySide
              ? t("call.split.stack")
              : t("call.split.sideBySide")
          }
          detail={t("call.split.orientationHint")}
          side="bottom"
        >
          <button
            type="button"
            data-call-split-toggle=""
            aria-pressed={header.orientation.sideBySide}
            className={cn(iconButton, headerReach)}
            onClick={header.orientation.onToggle}
          >
            {header.orientation.sideBySide ? (
              <Rows2 className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Columns2 className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
        </Tooltip>
      )}
      {onBackToRoom ? null : videoHidden ? (
        // Labelled, not an icon: with the video away this is the only sign
        // that there is a picture to get back, a share included.
        <button
          type="button"
          data-testid="call-split-restore"
          data-call-split-restore="stage"
          className="flex h-7 shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] bg-surface-2 px-2 text-xs font-semibold text-paper hover:bg-ink-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          onClick={onShowVideo}
        >
          {redesign && room ? (
              <LayoutGrid className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Video className="h-4 w-4" aria-hidden="true" />
            )}
          {restoreLabel}
        </button>
      ) : (
        canHideChat && (
          <Tooltip
            label={collapseLabel}
            detail={t("call.split.collapseHint")}
            side="bottom"
          >
            <button
              type="button"
              data-testid="call-split-collapse-stage"
              aria-label={collapseLabel}
              className={cn(iconButton, headerReach)}
              onClick={onHideVideo}
            >
              {room ? (
                <EyeOff className="h-4 w-4" aria-hidden="true" />
              ) : (
                <VideoOff className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
          </Tooltip>
        )
      )}
      {canHideChat && (
        <Tooltip
          label={t("call.split.collapseChat")}
          detail={t("call.split.collapseHint")}
          side="bottom"
        >
          <button
            type="button"
            data-testid="call-split-collapse-chat"
            aria-label={t("call.split.collapseChat")}
            className={cn(
              iconButton,
              headerReach,
              // An X in a filled circle, set off from the row of tools: the
              // panel glyph read as one more of them.
              "redesign:ml-1.5 redesign:h-8 redesign:w-8 redesign:rounded-full redesign:bg-[color:var(--call-control-bg)] redesign:text-text redesign:hover:bg-[color:var(--call-control-hover)]",
            )}
            onClick={onHideChat}
          >
            <IconSwap
              off={PanelRightClose}
              on={XIcon}
              kind="symbol"
              offClassName="h-4 w-4"
              className="h-4 w-4"
            />
          </button>
        </Tooltip>
      )}
    </div>
  );
}

/**
 * One end of the divider: put the pane on this side away.
 *
 * The chevron points the way the pane goes, which is the convention every
 * splitter in every editor uses and needs no copy to read. The tooltip and the
 * accessible name say which pane in words.
 *
 * IT USED TO BE INVISIBLE UNTIL HOVERED, and that was wrong twice over.
 * Rafael, hosting on production: "btw the hide chat button is so small". It
 * was `opacity-0` until the pointer reached the boundary and 32x8 CSS pixels
 * once it got there, which is a control you have to already know about to
 * find. A host running an event in front of an audience does not go hunting
 * along an 8px line, and there is no hover at all on a touch screen, so on a
 * phone it did not exist.
 *
 * So it is furniture now: always painted, 56px along the boundary, filled
 * rather than transparent, and with a hit area that reaches 8px into each
 * neighbouring pane. The cross axis is 20px, which is `CALL_SPLIT_DIVIDER_PX`:
 * the arithmetic every clamp in `lib/call-split.ts` is done against, so the
 * CSS and the constant move together or the divider is thicker than the
 * number the maths uses. Hover still brightens it; what changed is that
 * hover is no longer how you learn it is there.
 */
