/**
 * How much of the pane the call stage gets, and which way the two panes sit.
 *
 * WHY THIS EXISTS. The stage used to be `h-[68svh]` and the transcript got
 * whatever was left, which on a laptop is four or five lines. In a 510-member
 * community that is the whole chat during a share: the picture is the reason
 * everyone is there, and the room talking about it is squeezed into a slot.
 * Neither number is right for everybody, so the number stops being ours.
 *
 * TWO SHAPES, ONE STATE. Stacked is the stage above the transcript with a
 * horizontal divider; side by side is the stage beside it with a vertical one.
 * Each keeps its own fraction, because "60% tall" and "60% wide" are different
 * opinions and a shared number makes the second switch feel broken.
 *
 * FRACTIONS, NOT PIXELS. A stored pixel height is a promise about a window
 * size, and it is wrong the moment the window is resized, a share opens the
 * roster, or the same account signs in on a laptop. A fraction survives all
 * three; the pixel minimums below are re-applied against the live container on
 * every render, so a fraction can never produce an unusable pane.
 *
 * THE MINIMUMS ARE THE POINT. A divider you can drag until one side is a
 * sliver is a divider that can strand somebody, so `clampSplit` refuses.
 * Below `splitAvailable` there is not enough room for both minimums at all, and
 * then the split is not offered: the stage keeps its old height rule and the
 * transcript keeps what is left, which is exactly today's phone-landscape
 * layout.
 */

export type CallSplitOrientation = "stacked" | "side-by-side";

/**
 * WHICH PANE IS PUT AWAY, if either.
 *
 * Collapsing is the same preference as the ratio, taken to its end: "the
 * stage gets none of the pane" and "the stage gets all of it". It lives on
 * `CallSplitPreference` beside the orientation and the fractions rather than
 * in a component's state, because it is the same kind of opinion about the
 * same layout, it is remembered in the same place, and a second store would
 * be a second thing to keep in step with the first.
 *
 * IT IS NOT A FRACTION OF 0 OR 1, though, and that is worth saying because it
 * is the obvious cheaper design. `clampSplit` forces every fraction inside the
 * pixel minimums, deliberately, so that a drag can never strand somebody with
 * a sliver. A collapse is exactly the thing those minimums exist to forbid, so
 * it has to be said in a different word rather than smuggled through as a
 * number the clamp would immediately undo.
 */
export type CallSplitCollapsed = "none" | "stage" | "chat";

/**
 * What the call surface currently is, reported up by the stage itself.
 *
 * The pane cannot work this out on its own: "expanded" depends on whether
 * anybody is publishing AND on a collapse the person toggled inside the stage.
 * Only `expanded` is split, because only `expanded` is a picture with a size
 * worth arguing about. A slim bar has no height to give, and a fullscreen
 * stage has already taken the window.
 */
export type CallStageShape = "none" | "compact" | "expanded" | "fullscreen";

export interface CallSplitPreference {
  orientation: CallSplitOrientation;
  /**
   * Somebody pressed the orientation toggle in an ordinary call, so
   * `orientation` is an answer and not the default it started as. Every save
   * writes `orientation`, chosen or not, which is why it needs saying apart.
   * Read only by a DM call under the redesign (`"dm"`), whose default is the
   * chat beside the picture; the old look keeps reading `orientation` alone.
   */
  orientationChosen: boolean;
  /**
   * The watch party's own orientation, or NULL for "side by side, unless the
   * pane cannot": a film wants the chat beside it, an ordinary call does not,
   * and one stored choice for both would have the film night undoing the
   * work call's layout every time. Null rather than a default written on
   * first load, so a person who never touched it follows the product's
   * answer as it changes.
   */
  watchOrientation: CallSplitOrientation | null;
  /**
   * A server voice call's own orientation under the redesign (`"room"`), or
   * NULL for "side by side, unless the pane cannot". The room is a grid of
   * cards with the channel's chat beside it, the way Discord draws a voice
   * channel; a DM call keeps `orientation`, which starts stacked. Null for the
   * same reason as `watchOrientation`: a person who never chose follows the
   * product's answer.
   */
  roomOrientation: CallSplitOrientation | null;
  /**
   * The stage's share of the pane's HEIGHT while stacked, 0..1, or NULL for
   * "nobody has moved it".
   *
   * Null is not a number in disguise. The stage's old rule was `68svh` — a
   * fraction of the *window*, not of the pane — and no fraction of the pane
   * reproduces it at every window height, because the chrome above the pane
   * (the channel header, and in a dev build the bypass banner) is a fixed
   * number of pixels rather than a share. So an unmoved divider does not size
   * the stage at all: the stage keeps the rule it has always had, and the
   * transcript keeps what is left. Nothing about the first render of a call
   * changes on the day this ships.
   *
   * It also puts the minimums where they belong. They exist to stop a DRAG
   * producing an unusable pane, and applying them to a layout nobody chose
   * would be this feature quietly re-deciding the default for everybody.
   */
  stacked: number | null;
  /**
   * The stage's share of the pane's WIDTH while side by side, 0..1.
   *
   * Never null, because side by side has no older behaviour to preserve: the
   * arrangement did not exist, so it has to start somewhere, and a stage a bit
   * wider than the transcript is what a shared screen wants.
   */
  side: number;
  /**
   * The AUDIENCE's own side-by-side fraction — a seatless viewer watching a
   * watch party's HLS picture, never a call.
   *
   * Kept apart from `side` on purpose. `side` is one number shared by every
   * ordinary call AND by the in-call watch party surface, and it is a
   * PROPORTION: a wider monitor gets a wider chat too. Twitch's chat is not a
   * proportion, it is a column — about 340px whatever the window does — so
   * reusing `side` here would have meant either a chat that grows past a
   * transcript's width on an ultrawide, or reopening the argument the header
   * toggle's shared field was never meant to reopen every time somebody
   * joined or left the room mid-show.
   *
   * Null until a drag says otherwise, same as `stacked`: nobody has an
   * opinion yet, so `watchAudienceDefaultSide` computes ~340px of chat against
   * the CURRENT pane width on every render, rather than freezing a fraction
   * on the first paint. Once dragged it behaves exactly like `side` from then
   * on: a stored proportion, because a person who has already touched the
   * divider is expressing a ratio, not asking for a fixed column back.
   */
  watchAudienceSide: number | null;
  /**
   * Neither pane, by default. Shared by both orientations on purpose: "put
   * the chat away" is a wish about what somebody wants to look at, not about
   * whether the panes are stacked, and having it flip back when they rotate
   * the layout would read as the app forgetting.
   */
  collapsed: CallSplitCollapsed;
}

export const CALL_SPLIT_DEFAULT: CallSplitPreference = {
  orientation: "stacked",
  orientationChosen: false,
  watchOrientation: null,
  roomOrientation: null,
  stacked: null,
  side: 0.62,
  watchAudienceSide: null,
  collapsed: "none",
};

/**
 * Which kind of room the split is arranging.
 *
 * A watch party is a film with a chat beside it, which is how Twitch, YouTube
 * and Kick all draw a stream: video wide on the left, a narrow chat column
 * on the right. An ordinary call is a transcript with a picture over it.
 * The two want different defaults and different minimums, and the kind is
 * how the same component tells them apart.
 */
export type CallSplitKind =
  | "call"
  /** A server voice call you are seated in, under the redesign. */
  | "room"
  /** A conversation's call under the redesign. */
  | "dm"
  | "watch"
  | "watch-audience";

/**
 * `"watch"` and `"watch-audience"` share the same width minimums and the
 * same stored orientation (`watchOrientation`): both are a watch party's own
 * room, and a person walking from "just watching" into the call, or back
 * out, should not have the layout choice reset under them. What they do NOT
 * share is the SIDE-BY-SIDE width default — see `watchAudienceDefaultSide`.
 */
function isWatchKind(kind: CallSplitKind): boolean {
  return kind === "watch" || kind === "watch-audience";
}

/** The orientation a room of this kind starts in, unless the person chose. */
export function effectiveOrientation(
  preference: Pick<
    CallSplitPreference,
    "orientation" | "watchOrientation" | "roomOrientation"
  > &
    Partial<Pick<CallSplitPreference, "orientationChosen">>,
  kind: CallSplitKind,
): CallSplitOrientation {
  if (isWatchKind(kind)) {
    return preference.watchOrientation ?? "side-by-side";
  }
  if (kind === "room") {
    return preference.roomOrientation ?? "side-by-side";
  }
  if (kind === "dm") {
    return preference.orientationChosen
      ? preference.orientation
      : "side-by-side";
  }
  return preference.orientation;
}

/** A stage shorter than this is a letterbox, not a picture. */
export const MIN_STAGE_HEIGHT_PX = 160;

/**
 * The composer is about 90px and a conversation you can follow needs a few
 * lines above it. Under this the transcript is decoration.
 */
export const MIN_CHAT_HEIGHT_PX = 220;

/** A 16:9 tile narrower than this stops being watchable. */
export const MIN_STAGE_WIDTH_PX = 320;

/**
 * Wide enough for the composer, which is what actually sets this number.
 *
 * A phone's 390px is NOT the floor here, even though the transcript is
 * designed for it: the composer's row (Aa, attach, emoji, poll, GIF, the box,
 * Send) drops its buttons below `sm:`, and `sm:` is a media query about the
 * WINDOW. Beside a call on a laptop the window is wide and the column is not,
 * so the desktop composer renders into a phone-width box and the message input
 * is squeezed to a few pixels between the GIF button and Send. About 370 of
 * that row is fixed furniture; 560 leaves the box a readable ~180.
 *
 * The honest consequence, and the reason the number is not fudged down: on a
 * 1440 laptop with the roster open there is no room for a video beside a real
 * transcript, so side by side is not offered there. Close the roster, collapse
 * the channel list, or use a wider monitor and it comes back.
 */
export const MIN_CHAT_WIDTH_PX = 560;

/**
 * The chat column beside a watch party. Twitch's is about 340; a watch party
 * chat is short lines while a film plays, not a transcript, and the composer
 * wraps its toolbar in a narrow column. 560 was the number that kept side
 * by side from ever appearing on a laptop with the roster open.
 */
export const MIN_WATCH_CHAT_WIDTH_PX = 340;

/**
 * The chat beside a server voice room under the redesign (`kind: "room"`).
 * 560 exists for the composer's toolbar, and there the composer carries no
 * call controls (they float on the stage) and wraps its toolbar the way the
 * watch party's does. 360 is a phone's transcript plus room for the box, and
 * it is what lets side by side appear on a laptop with the roster open.
 */
export const MIN_ROOM_CHAT_WIDTH_PX = 360;

/**
 * The chat beside a conversation's call under the redesign (`kind: "dm"`).
 * Wider than the room's: there the composer carries the call's controls, and
 * the row of them folds onto a second line below about 400.
 */
export const MIN_DM_CHAT_WIDTH_PX = 400;

/**
 * The divider's own thickness, counted against the pane before splitting.
 *
 * 20, up from 8. The 8px bar was a fine line and a poor control: the grip was
 * a hair, the two collapse chevrons were 8px tall, and a host running a show
 * said the line to adjust the call and chat was too small to find. Every
 * clamp below is computed against this number, so the bar's CSS height and
 * this constant must agree; `call-split.tsx` uses `h-5` / `w-5` for it.
 */
export const CALL_SPLIT_DIVIDER_PX = 20;

/** One arrow-key press. Shift multiplies it; see `CALL_SPLIT_STEP_COARSE_PX`. */
export const CALL_SPLIT_STEP_PX = 16;
export const CALL_SPLIT_STEP_COARSE_PX = 64;

export interface SplitBounds {
  minStage: number;
  minChat: number;
}

export function splitBounds(
  orientation: CallSplitOrientation,
  kind: CallSplitKind = "call",
): SplitBounds {
  return orientation === "side-by-side"
    ? {
        minStage: MIN_STAGE_WIDTH_PX,
        minChat: isWatchKind(kind)
          ? MIN_WATCH_CHAT_WIDTH_PX
          : kind === "room"
            ? MIN_ROOM_CHAT_WIDTH_PX
            : kind === "dm"
              ? MIN_DM_CHAT_WIDTH_PX
              : MIN_CHAT_WIDTH_PX,
      }
    : { minStage: MIN_STAGE_HEIGHT_PX, minChat: MIN_CHAT_HEIGHT_PX };
}

/**
 * Whether a pane of this size can hold both minimums plus the divider.
 *
 * False is not a failure: it is a phone in landscape, or a window dragged
 * short. The caller then draws the un-split layout it always drew, and no
 * divider is offered, because a divider with nowhere to go is a control that
 * lies.
 */
export function splitAvailable(
  container: number,
  orientation: CallSplitOrientation,
  kind: CallSplitKind = "call",
): boolean {
  const { minStage, minChat } = splitBounds(orientation, kind);
  return (
    Number.isFinite(container) &&
    container >= minStage + minChat + CALL_SPLIT_DIVIDER_PX
  );
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0.5;
  }
  return Math.min(1, Math.max(0, value));
}

/**
 * The audience's side-by-side default: the STAGE's share of the pane once
 * the chat has taken exactly `MIN_WATCH_CHAT_WIDTH_PX` (about 340) and
 * nothing more, so the film gets whatever is left rather than a fixed
 * proportion of it. Computed fresh against the live pane width on every
 * render — see `watchAudienceSide` on `CallSplitPreference` for why this is
 * a function and not a stored number.
 *
 * A pane too narrow to spare 340px for the chat (below `splitAvailable`)
 * never reaches this: `resolveOrientation` has already fallen back to
 * stacked by then, which is the phone case.
 */
export function watchAudienceDefaultSide(container: number): number {
  const usable = Math.max(1, container - CALL_SPLIT_DIVIDER_PX);
  return clamp01((usable - MIN_WATCH_CHAT_WIDTH_PX) / usable);
}

/**
 * The side-by-side share for a call under the redesign (`"room"`, `"dm"`).
 *
 * Nobody has dragged: the chat takes its minimum and the picture everything
 * else, so the default costs the picture as little as it can. `side` is
 * written on every save, so a value still equal to the default is "never
 * moved"; anything else is a drag, and a drag wins.
 */
export function redesignCallSide(
  side: number,
  container: number,
  kind: "room" | "dm",
): number {
  if (side !== CALL_SPLIT_DEFAULT.side) {
    return side;
  }
  const usable = Math.max(1, container - CALL_SPLIT_DIVIDER_PX);
  return clamp01(
    (usable - splitBounds("side-by-side", kind).minChat) / usable,
  );
}

/**
 * The stage's size in pixels: the stored fraction of the pane, then forced
 * inside the minimums.
 *
 * `container` is the whole pane INCLUDING the divider, so the arithmetic here
 * is the same number the browser will lay out. When the pane cannot hold both
 * minimums the two share what there is in the ratio the minimums ask for,
 * which keeps both panes visible instead of picking a winner.
 */
export function clampSplit(input: {
  fraction: number;
  container: number;
  minStage: number;
  minChat: number;
}): number {
  const { minStage, minChat } = input;
  const container = Number.isFinite(input.container) ? input.container : 0;
  if (container <= 0) {
    return 0;
  }
  const usable = Math.max(0, container - CALL_SPLIT_DIVIDER_PX);
  const maxStage = usable - minChat;
  if (maxStage <= minStage) {
    return Math.round((usable * minStage) / (minStage + minChat));
  }
  const desired = Math.round(usable * clamp01(input.fraction));
  return Math.min(Math.max(desired, minStage), maxStage);
}

/** A dragged or nudged pixel size, back to the fraction that gets stored. */
/**
 * The band an expanded stage keeps under its pictures for its own controls
 * (and the room's chips) when it is drawn in the column beside an app.
 */
export const APP_COLUMN_STAGE_CHROME_PX = 88;
/** The share of the column a stage beside an app may take before a drag. */
export const APP_COLUMN_STAGE_MAX_SHARE = 0.5;

/**
 * BESIDE AN APP, A PICTURE IS A TILE, NOT THE COLUMN (`app_pane_layout_v2`).
 * The stage's own height rule (`68svh`) is for a stage that is the page; in a
 * 320 px column beside an app it took the whole height, so the transcript got
 * none and the session card in it was cut in half (Locadora feedback,
 * 2026-10-21, a phone sharing its own screen into the call). Until the person
 * drags the divider the stage is a 16:9 picture as wide as the column plus the
 * band for its controls, and never more than half the column.
 */
export function appColumnStageTarget(
  width: number,
  container: number,
  maxShare: number = APP_COLUMN_STAGE_MAX_SHARE,
): number {
  if (width <= 0 || container <= 0) {
    return 0;
  }
  const picture = Math.round((width * 9) / 16) + APP_COLUMN_STAGE_CHROME_PX;
  // A short column (a laptop window, a phone held sideways) gives the chat a
  // little more: under 600 px the transcript would otherwise be one message.
  const share = container < APP_COLUMN_SHORT_PX ? Math.min(maxShare, 0.42) : maxShare;
  return Math.min(picture, Math.round(container * share));
}

/** The chat under a call in a wide window: its header, two messages, its box. */
export const CALL_CHAT_ROOM_PX = 290;
/** A pane shorter than this gives the pictures what it has instead. */
export const CALL_CHAT_ROOM_MIN_PANE_PX = 620;

/** The last two or three messages, above the message box, on a phone. */
export const PHONE_CALL_CHAT_LINES_PX = 140;

/** What a shared screen leaves of them on a small phone: the newest message. */
export const PHONE_SHARE_CHAT_LINE_PX = 48;

/**
 * A share across the whole width of a phone at 16:9, the row of faces under it
 * and one line about it. At 320 px it was 110 px wide otherwise.
 */
export function phoneShareNeed(width: number): number {
  return Math.round((width * 9) / 16) + 56 + 16 + 56;
}

/**
 * An upright phone in a call with pictures, under the redesign, before anybody
 * drags. The stage's own rule left the chat exactly its header and its message
 * box, which there also holds the call's controls, so a message sent in the
 * call could not be read. Here the last messages get a place first and the
 * picture takes the rest, up to half the pane.
 *
 * With little room (a small phone, 200% text) the messages give way before the
 * picture does, and neither ever pushes the controls off the screen.
 *
 * `shareNeed` is the height a shared screen needs to be read
 * (`phoneShareNeed`). For that the messages give way down to one line.
 */
export function phoneCallStageTarget(
  container: number,
  chatNeed: number,
  shareNeed = 0,
): number {
  const room = Math.max(0, container - CALL_SPLIT_DIVIDER_PX - chatNeed);
  return Math.round(
    Math.max(
      Math.min(room, MIN_STAGE_HEIGHT_PX),
      Math.min(room - PHONE_CALL_CHAT_LINES_PX, container / 2),
      Math.min(room - PHONE_SHARE_CHAT_LINE_PX, shareNeed),
    ),
  );
}

/** Below this column height the tile's share of it shrinks (`appColumnStageTarget`). */
export const APP_COLUMN_SHORT_PX = 600;

export function splitFraction(sizePx: number, container: number): number {
  const usable = Math.max(0, container - CALL_SPLIT_DIVIDER_PX);
  if (usable <= 0) {
    return 0.5;
  }
  return clamp01(sizePx / usable);
}

/**
 * Keyboard resize. `delta` is in pixels, positive meaning "give the stage
 * more", and the result is clamped by the same rule the pointer obeys, so the
 * two paths cannot disagree about where the ends are.
 *
 * `bounds` MUST be the live ones the divider is drawn with (the room and
 * watch kinds have their own chat minimum, and stacked the composer's measured
 * height). It used to be rebuilt here from the orientation alone, which is the
 * call's 560px chat floor: in a pane that cannot hold that floor the clamp
 * fell back to the proportional split, and the first arrow press threw the
 * divider to the minimum while every press after it landed on the same spot.
 */
export function nudgeSplit(input: {
  fraction: number;
  container: number;
  orientation: CallSplitOrientation;
  deltaPx: number;
  bounds?: SplitBounds;
}): number {
  const bounds = input.bounds ?? splitBounds(input.orientation);
  const current = clampSplit({
    fraction: input.fraction,
    container: input.container,
    ...bounds,
  });
  const next = clampSplit({
    fraction: splitFraction(current + input.deltaPx, input.container),
    container: input.container,
    ...bounds,
  });
  return splitFraction(next, input.container);
}

/**
 * The orientation actually drawn.
 *
 * TWO CLAIMS HAVE TO HOLD, and neither of them is ever written down: what is
 * stored is what the person asked for, and this is what the pane can honour
 * right now. Both fall back to stacked and both come back on their own.
 *
 * WIDTH. Side by side needs room for two columns. A window dragged narrow
 * draws the stacked layout and widening it brings the choice back.
 *
 * A PICTURE. Side by side is a column for the stage, and a stage with nothing
 * on it has no column's worth of anything: reported from live use on 7 Sep
 * 2026 as a quarter of the window holding the call's control strip and
 * nothing else, with the transcript squeezed into the rest. `shape` is the
 * same field the divider is gated on, so the rule is one sentence: the two
 * panes sit side by side exactly where the divider between them exists. The
 * toggle in the channel header, which was already `expanded`-only, stops
 * disagreeing with the layout it toggles.
 *
 * The way back is automatic and needs no click: a camera or a share makes the
 * stage `expanded` again, and the stored side-by-side is honoured from that
 * render on. Nothing here writes.
 */
export function resolveOrientation(
  preferred: CallSplitOrientation,
  paneWidth: number,
  shape: CallStageShape,
  kind: CallSplitKind = "call",
): CallSplitOrientation {
  if (preferred !== "side-by-side" || shape !== "expanded") {
    return "stacked";
  }
  return splitAvailable(paneWidth, "side-by-side", kind)
    ? "side-by-side"
    : "stacked";
}

/**
 * The collapse actually drawn.
 *
 * Same shape as `resolveOrientation`, and for the same reason: what is stored
 * is what the person asked for, this is what the pane can honour now. A
 * collapse is only meaningful where there are two panes worth arranging, so
 * it is honoured exactly where the divider is (`shape === "expanded"`) and
 * ignored everywhere else. Putting the chat away to make room for a slim call
 * bar is not a thing anybody means, and hiding a stage that has nothing on it
 * would take the transcript's full width away from it for no gain.
 *
 * Nothing here writes: the stored value survives, so the collapse comes back
 * on its own when a picture does.
 */
export function resolveCollapsed(
  preferred: CallSplitCollapsed,
  shape: CallStageShape,
): CallSplitCollapsed {
  return shape === "expanded" ? preferred : "none";
}

const STORAGE_KEY = "pqp:call-split";

/**
 * PURELY LOCAL, the call `member-sidebar-preference` already makes: "the
 * picture should be two thirds of THIS monitor" describes a window, not a
 * person, and syncing it would be wrong on the other machine every time.
 */
export function loadCallSplit(): CallSplitPreference {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return CALL_SPLIT_DEFAULT;
    }
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) {
      return CALL_SPLIT_DEFAULT;
    }
    const value = parsed as Partial<Record<keyof CallSplitPreference, unknown>>;
    return {
      orientation:
        value.orientation === "side-by-side" ? "side-by-side" : "stacked",
      // Written by a build that never said: it may be a choice, so it counts
      // as one. A layout somebody picked is never changed under them.
      orientationChosen:
        typeof value.orientationChosen === "boolean"
          ? value.orientationChosen
          : value.orientation === "side-by-side" ||
            value.orientation === "stacked",
      watchOrientation:
        value.watchOrientation === "side-by-side" ||
        value.watchOrientation === "stacked"
          ? value.watchOrientation
          : null,
      roomOrientation:
        value.roomOrientation === "side-by-side" ||
        value.roomOrientation === "stacked"
          ? value.roomOrientation
          : null,
      stacked:
        typeof value.stacked === "number" && Number.isFinite(value.stacked)
          ? clamp01(value.stacked)
          : null,
      side:
        typeof value.side === "number" && Number.isFinite(value.side)
          ? clamp01(value.side)
          : CALL_SPLIT_DEFAULT.side,
      watchAudienceSide:
        typeof value.watchAudienceSide === "number" &&
        Number.isFinite(value.watchAudienceSide)
          ? clamp01(value.watchAudienceSide)
          : null,
      // Anything this reader does not recognise, including a preference
      // written before the field existed, is "neither pane put away". Failing
      // towards two visible panes is the only safe direction: the opposite is
      // somebody staring at a layout they never asked for. A stored "stage"
      // is one of those: older builds saved it, see `storedCollapsed`.
      collapsed: storedCollapsed(value.collapsed),
    };
  } catch {
    // Denied storage, or somebody's half-written JSON. The default split is a
    // working call; a thrown reader is a white screen.
    return CALL_SPLIT_DEFAULT;
  }
}

/**
 * HIDING THE VIDEO IS FOR THE CALL IN FRONT OF YOU, never for the next one.
 * Stored, it hid every friend's share and your own preview in every later
 * call. It lives in memory only (`useShowVideoEachCall` ends it with the
 * call); putting the chat away is still a layout preference.
 */
function storedCollapsed(value: unknown): CallSplitCollapsed {
  return value === "chat" ? "chat" : "none";
}

export function saveCallSplit(preference: CallSplitPreference): void {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        ...preference,
        collapsed: storedCollapsed(preference.collapsed),
      }),
    );
  } catch {
    // The drag still works for this session; only the memory of it is lost.
  }
}

/**
 * WHICH SHAPE THE PANE IS IN WHEN SEVERAL THINGS CLAIM IT AT ONCE.
 *
 * `stageShape` drives the divider and the side-by-side toggle, and it used to
 * be plain last-write-wins from a single `onShapeChange`. That was fine while
 * one component could ever be mounted. It is not fine now: a watch party
 * channel mounts the party panel, the watch stage and the call stage together,
 * each reporting its own shape as it appears and disappears, and any of them
 * reporting "none" on the way out would flatten the pane while another was
 * still showing a picture. The split would collapse for no visible reason, and
 * come back on the next unrelated render.
 *
 * So the pane takes the STRONGEST claim rather than the latest one. A stage
 * that has gone is reporting "none" about itself, not about the pane, and
 * "none" can never win against a picture that is still there.
 *
 * The order is the amount of room the shape is asking for, which is also the
 * order `resolveOrientation` cares about: only `expanded` is split at all.
 */
const STAGE_SHAPE_RANK: Record<CallStageShape, number> = {
  none: 0,
  compact: 1,
  expanded: 2,
  fullscreen: 3,
};

export function strongestStageShape(
  shapes: Iterable<CallStageShape | undefined>,
): CallStageShape {
  let best: CallStageShape = "none";
  for (const shape of shapes) {
    if (shape && STAGE_SHAPE_RANK[shape] > STAGE_SHAPE_RANK[best]) {
      best = shape;
    }
  }
  return best;
}

/**
 * How far to move the divider so the picture fills its box with no black
 * bands: the box's size along the split, minus the size the picture wants
 * at the box's other dimension. Positive grows the stage.
 *
 * Measured on the picture's own box rather than the stage, because the stage
 * also holds banners and a row of people that do not scale with it. With one
 * picture the box moves one for one with the divider; with a grid it does
 * not, which is why the caller measures again and repeats.
 */
export function fitToPictureDelta(input: {
  boxWidth: number;
  boxHeight: number;
  videoWidth: number;
  videoHeight: number;
  sideBySide: boolean;
}): number {
  const { boxWidth, boxHeight, videoWidth, videoHeight, sideBySide } = input;
  if (!boxWidth || !boxHeight || !videoWidth || !videoHeight) {
    return 0;
  }
  return Math.round(
    sideBySide
      ? (boxHeight * videoWidth) / videoHeight - boxWidth
      : (boxWidth * videoHeight) / videoWidth - boxHeight,
  );
}
