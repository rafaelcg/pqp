import type { VoiceParticipant } from "@pqp/shared";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  EarSlash,
  HandPalm,
  LinkSimple,
  MicrophoneSlash,
  MusicNotes,
  ShieldSlash,
  SpinnerGap,
} from "@phosphor-icons/react";
import { Volume2, VolumeX } from "lucide-react";
import { Icon } from "@/components/ui/icon";
import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  type ContextMenuItemDef,
} from "@/components/ui/context-menu";
import { UserAvatar } from "@/components/user/user-avatar";
import { useBringFriendsServer } from "@/components/layout/bring-friends-hint";
import {
  PeerAudioMenu,
  usePeerAudioMenu,
  type PeerAudioTrack,
} from "@/components/voice/peer-audio-menu";
import { SoundboardFloat } from "@/components/voice/soundboard-float";
import {
  ROOM_CARD_LIMIT,
  ROOM_CARD_RATIO,
  fitPhoneCards,
  fitRoomCards,
  phoneCardCapacity,
  phonePictureHeight,
  phoneFace,
  phoneQueueHeight,
  planRoomCards,
  roomStripFit,
} from "@/components/voice/stage-layout";
import { copyInvitePaste } from "@/lib/invite-paste-copy";
import { useInviteSpot } from "@/lib/invite-spot";
import { setMusicOpen } from "@/lib/music-store";
import {
  useLiveSpeakers,
  useLiveSpeaking,
  type SpeakingRef,
} from "@/lib/voice-activity-store";
import { useTranslation } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/**
 * THE ROOM AS CARDS, under the redesign (`showsRoomView`).
 *
 * A server voice call where nobody publishes a picture used to be a slim bar
 * over the transcript, and people coming from Discord read that as "the call
 * has no screen". This is that screen: one card per person, the way the QG
 * asked for it ("cada pessoa teria seu próprio card, mostrando o avatar e o
 * nome, e o card poderia reagir quando a pessoa estiver falando"). A card is
 * the face, the name, whether they are talking, and why they cannot be heard
 * (muted, no sound, muted by a moderator), plus a raised hand. A camera turns
 * the person into a picture tile on the ordinary stage, so a card never needs
 * a camera or share badge.
 *
 * Clicking a card opens the same audio panel every face opens. How many cards
 * and how many columns is `planRoomCards`; this file only draws the answer.
 */

export interface RoomCardEntry extends SpeakingRef {
  key: string;
  userId?: string;
  name: string;
  avatarUrl: string | null;
  muted: boolean;
  deafened: boolean;
  serverMuted: boolean;
  handPosition: number | null;
  connecting: boolean;
  isSelf: boolean;
  failed?: boolean;
  onRetry?: () => void;
  /** The weakest reading there is for their connection. */
  badLink?: boolean;
  /** Their camera goes in this card (`renderCamera` draws it). */
  camera?: boolean;
  /** They are not here: why, under their face. */
  note?: string;
  /** What else is known about it: a second line, or the only one on a small card. */
  noteMore?: string;
  /** Their phone is ringing: a ring breathes around the face. */
  calling?: boolean;
  audio?: {
    voice?: PeerAudioTrack;
    share?: PeerAudioTrack;
    soundboardUserId?: string;
  };
}

/** Somebody in the room as the roster has them: no sound of ours to turn. */
export function rosterCardEntry(
  person: VoiceParticipant,
  connecting = false,
): RoomCardEntry {
  return {
    key: person.peerId,
    userId: person.userId,
    name: person.displayName,
    avatarUrl: person.avatarUrl,
    speaking: false,
    muted: person.muted === true,
    deafened: person.deafened === true,
    serverMuted: false,
    handPosition: null,
    connecting,
    isSelf: false,
  };
}

const COPY_MS = 1200;

/** Gap between cards and the padding around the grid, in px. */
const GAP = 12;
const PAD = 12;
/** "Ver todos" lays cards at least this wide and scrolls. */
const SHOW_ALL_MIN_WIDTH = 200;

/** Narrower than this, a sideways page is the queue without the faces. */
const PHONE_QUEUE_BESIDE_FACES_PX = 640;

/** On a phone the cards sit closer, and the column beside a sideways picture. */
const PHONE_GAP = 8;
const PHONE_SIDE_WIDTH = 148;
/** On a phone, "Ver todos" is a scroll of cards about this wide. */
const PHONE_SHOW_ALL_WIDTH = 104;

/** What a phone's room needs said beside the people (`lib/phone-room.ts`). */
export interface RoomCardsPhone {
  /** The connection is coming up: nobody is "alone" yet. */
  joining?: boolean;
  /** One face has the page, whatever its shape (a private call). */
  solo?: boolean;
  /** The page's header says the name; the card keeps what the face cannot say. */
  nameless?: boolean;
  /** The chat is open under the picture, which is all there is room for. */
  stageOnly?: boolean;
  /**
   * What `stage` is: video takes its picture's shape, a panel the most a
   * picture may, the Rádio's player ("fit") the height of what is in it, and
   * its open queue all but one row of faces. The people get the rest.
   */
  picture?: "video" | "panel" | "fit" | "queue";
  /** Whose picture it is, for whoever lands on it. */
  pictureLabel?: string;
}

/** How a card's size change animates: a camera or a share arriving. */
const RESIZE =
  "transition-[width,height] duration-[var(--duration-slow)] ease-out motion-reduce:transition-none";

/**
 * How far the control dock reaches up into the cards' box, in px. The dock
 * floats over the stage's bottom edge when the composer is out of sight (chat
 * hidden), and cards laid out to the full box ran under it. Under 2px of
 * overlap is the rounding of two boxes that touch, not a dock to clear.
 */
export function dockOverlap(rootBottom: number, dockTop: number): number {
  const overlap = rootBottom - dockTop;
  return overlap >= 2 ? Math.ceil(overlap) : 0;
}

/** What a card's menu is given to anchor the profile card on its element. */
export type RoomCardMenuFor = (
  person: RoomCardEntry,
  anchor: () => HTMLElement | null,
) => ContextMenuItemDef[];

export function RoomCards({
  people,
  youLabel,
  stage,
  stageOverlay,
  below,
  renderCamera,
  menuFor,
  phone,
}: {
  people: RoomCardEntry[];
  youLabel: string;
  /**
   * A share (or the music clip) on the stage. Given, it takes the space above
   * and every card shrinks into one row under it.
   */
  stage?: ReactNode;
  /** Drawn over the stage's own box, and nothing else. */
  stageOverlay?: ReactNode;
  /** Rows between the stage and the people: what the stage says about itself. */
  below?: ReactNode;
  /**
   * The picture tile for a card whose `camera` is set, drawn at the card's
   * size in the card's place. `first` is the first picture in the list, which
   * carries the stage's primary video (iPhone fullscreen hands that one over).
   */
  renderCamera?: (
    person: RoomCardEntry,
    style: CSSProperties | undefined,
    className: string,
    first: boolean,
  ) => ReactNode;
  /**
   * The right-click menu of a person's card: the one the sidebar row has.
   * Absent, a card has no menu beyond the audio panel its click opens.
   */
  menuFor?: RoomCardMenuFor;
  /** The room has a phone's screen. Absent, nothing here differs. */
  phone?: RoomCardsPhone;
}) {
  const { t } = useTranslation();
  const gap = phone ? PHONE_GAP : GAP;
  const [cardsEl, setCardsEl] = useState<HTMLDivElement | null>(null);
  const cardsBox = useElementSize(cardsEl);
  const [stageEl, setStageEl] = useState<HTMLDivElement | null>(null);
  const [wantsAll, setShowAll] = useState(false);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [banners, setBanners] = useState(0);
  const [dockReserve, setDockReserve] = useState(0);
  const rootRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const root = rootRef.current;
    if (!root || typeof ResizeObserver === "undefined") {
      return;
    }
    // The banner column is a sibling higher up the stage, drawn over its top
    // edge; a banner coming or going changes its height and not ours.
    let banner: Element | null = null;
    for (let at = root.parentElement; at && !banner; at = at.parentElement) {
      banner = at.querySelector(":scope > [data-stage-banners]");
    }
    // The control dock is the banner's sibling too, over the stage's bottom
    // edge. It is only mounted while the composer is out of sight, so it can
    // arrive after us (the chat gets hidden): it is looked up on every
    // measure, and the stage's own children are watched for it coming.
    const stageEl = banner?.parentElement ?? null;
    let dock: Element | null = null;
    const observer = new ResizeObserver(() => measure());
    const findDock = () => {
      const next =
        stageEl?.querySelector(":scope > [data-call-chrome='bar']") ?? null;
      if (next !== dock) {
        if (dock) {
          observer.unobserve(dock);
        }
        dock = next;
        if (dock) {
          observer.observe(dock);
        }
      }
    };
    function measure() {
      findDock();
      const rect = root!.getBoundingClientRect();
      // How far the banners reach down over us, measured rather than read
      // from `--stage-banners`, which the stage sets a render later.
      const top = banner
        ? Math.max(0, banner.getBoundingClientRect().bottom - rect.top)
        : 0;
      const bottom = dock
        ? dockOverlap(rect.bottom, dock.getBoundingClientRect().top)
        : 0;
      setBanners(top);
      setDockReserve(bottom);
      setBox({
        width: Math.max(0, rect.width - PAD * 2),
        height: Math.max(0, rect.height - PAD * 2 - top - bottom),
      });
    }
    measure();
    observer.observe(root);
    if (banner) {
      observer.observe(banner);
    }
    const mutations =
      stageEl && typeof MutationObserver !== "undefined"
        ? new MutationObserver(measure)
        : null;
    mutations?.observe(stageEl!, { childList: true });
    return () => {
      observer.disconnect();
      mutations?.disconnect();
    };
  }, []);

  const strip = stage !== undefined;
  // A phone with a picture: the picture first, and the people in what is left,
  // under it, or beside it when the phone is held sideways.
  const phoneBeside = Boolean(phone) && strip && box.width > box.height * 1.3;
  const phoneUnder = Boolean(phone?.picture) && !phoneBeside;
  // The Rádio's open queue takes the faces' column too on a short, narrow
  // phone, as it does upright: beside them a song's title was two letters.
  const stageOnly =
    phone?.stageOnly ||
    (phoneBeside && phone?.picture === "queue" && box.width < PHONE_QUEUE_BESIDE_FACES_PX);
  const phoneGrid = Boolean(phone) && (!strip || phoneBeside || phoneUnder);
  const pictureAspect = usePictureAspect(
    phone?.picture === "video" && phoneUnder ? stageEl : null,
  );
  const phoneBox = strip ? cardsBox : box;
  // One cell per person, plus the "+N" card only when they cannot all fit.
  const stripFit = roomStripFit(box, gap, people.length);
  const limit = phoneGrid
    ? Math.max(1, phoneCardCapacity(phoneBox, gap) - 1)
    : strip
      ? Math.max(1, stripFit.perRow - 1)
      : ROOM_CARD_LIMIT;
  // Who is talking only decides a place once somebody has to go behind "+N".
  const ranked = useLiveSpeakers(people, people.length > limit + 1);
  const plan = planRoomCards(ranked, {
    aloneCard: !strip && !phone?.joining,
    selfLast: Boolean(phone) && strip,
    limit,
  });
  // On a phone, once everybody fits there is no "all" to be showing.
  const showAll = wantsAll && (!phone || plan.overflow > 0);
  const shown = showAll ? people : plan.shown;
  const overflow = showAll ? 0 : plan.overflow;
  const cells = showAll ? people.length + 1 : plan.cells;
  let cardWidth = 0;
  let cardHeight = 0;
  if (phoneGrid && showAll && phoneBox.width > 0) {
    const columns = Math.max(
      1,
      Math.floor((phoneBox.width + gap) / (PHONE_SHOW_ALL_WIDTH + gap)),
    );
    cardWidth = Math.floor((phoneBox.width - gap * (columns - 1)) / columns);
    cardHeight = cardWidth;
  } else if (phoneGrid && phone?.solo && cells === 1) {
    cardWidth = Math.floor(phoneBox.width);
    cardHeight = Math.floor(phoneBox.height);
  } else if (phoneGrid) {
    const fit = fitPhoneCards(cells, phoneBox, gap);
    cardWidth = fit.width;
    cardHeight = fit.height;
  } else if (strip) {
    cardWidth = stripFit.width;
    cardHeight = stripFit.height;
  } else if (showAll && box.width > 0) {
    const columns = Math.max(
      1,
      Math.floor((box.width + GAP) / (SHOW_ALL_MIN_WIDTH + GAP)),
    );
    cardWidth = Math.floor((box.width - GAP * (columns - 1)) / columns);
    cardHeight = Math.floor(cardWidth / ROOM_CARD_RATIO);
  } else {
    const fit = fitRoomCards(cells, box, GAP);
    cardWidth = fit.width;
    cardHeight = fit.height;
  }
  // Unmeasured (the first paint, a test without layout): the plain grid.
  /** Too short for a face and a name on one axis: the face moves up. */
  const small = cardWidth > 0 && (cardWidth < 140 || cardHeight < 130);
  const sized = (strip && phoneGrid ? phoneBox : box).width > 0 && cardWidth > 0;
  const cell: CSSProperties | undefined = sized
    ? { width: cardWidth, height: cardHeight }
    : undefined;
  const alone =
    !strip &&
    !phone?.joining &&
    people.length === 1 &&
    people[0]?.isSelf === true;
  const firstCamera = shown.find(
    (person) => person.camera === true && renderCamera,
  )?.key;
  const cards = (
    <ul
      aria-label={t("voice.room.label")}
      // Where the focus goes on joining: who is here, before any control.
      tabIndex={phone ? -1 : undefined}
      className={cn(
        "flex w-full flex-wrap justify-center",
        phone && "outline-none",
        strip && phoneGrid
          ? showAll
            ? "max-h-full content-start overflow-y-auto"
            : "h-full content-center"
          : strip
          ? cn("shrink-0", showAll && "max-h-[50%] overflow-y-auto")
          : showAll
            ? "content-start"
            : "h-full content-center",
      )}
      style={{
        gap,
        ...(sized
          ? {}
          : {
              display: "grid",
              gridTemplateColumns: `repeat(${plan.columns}, minmax(0, 1fr))`,
            }),
      }}
    >
      {shown.map((person) =>
        person.camera && renderCamera ? (
          renderCamera(person, cell, RESIZE, person.key === firstCamera)
        ) : (
          <RoomCard
            key={person.key}
            person={person}
            youLabel={youLabel}
            style={cell}
            compact={strip || (Boolean(phone) && small)}
            onPhone={Boolean(phone)}
            faceUp={phoneGrid && small}
            nameless={phone?.nameless}
            menuFor={menuFor}
          />
        ),
      )}
      {overflow > 0 && (
        <li className={cn("min-h-0 min-w-0", RESIZE)} style={cell}>
          <button
            type="button"
            data-testid="room-cards-more"
            aria-label={t("voice.room.more", { count: overflow })}
            onClick={() => setShowAll(true)}
            className={cn(
              "flex h-full w-full items-center justify-center rounded-[var(--call-tile-radius)] bg-[color:var(--call-tile-bg)] font-semibold tabular-nums text-text-secondary transition-colors duration-[var(--duration-fast)] hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--color-focus-ring)] motion-reduce:transition-none",
              strip ? "text-lg" : "text-2xl",
            )}
          >
            +{overflow}
          </button>
        </li>
      )}
      {showAll && (
        <li className="min-h-0 min-w-0" style={cell}>
          <button
            type="button"
            data-testid="room-cards-less"
            onClick={() => setShowAll(false)}
            className="flex h-full w-full items-center justify-center rounded-[var(--call-tile-radius)] border border-dashed border-[color:var(--card-border)] text-sm text-text-secondary hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--color-focus-ring)]"
          >
            {t("voice.room.less")}
          </button>
        </li>
      )}
      {alone && (
        <AloneCard
          style={cell}
          short={sized && cardHeight < ALONE_FULL_MIN}
          touch={Boolean(phone)}
        />
      )}
    </ul>
  );
  return (
    <div
      ref={rootRef}
      data-testid="stage-room-cards"
      data-room-layout={strip ? "share" : "grid"}
      className={cn(
        "h-full w-full",
        strip
          ? cn("flex", phoneBeside ? "flex-row" : "flex-col")
          : showAll && "overflow-y-auto",
      )}
      // Each side on its own: a `padding` shorthand beside `paddingTop` is
      // re-applied on update and wipes the banner offset.
      style={{
        paddingTop: PAD + banners,
        paddingRight: PAD,
        paddingBottom: PAD + dockReserve,
        paddingLeft: PAD,
        gap,
      }}
    >
      {strip && (
        <div
          ref={setStageEl}
          data-testid="room-cards-stage"
          role={phone ? "group" : undefined}
          aria-label={phone?.pictureLabel}
          tabIndex={phone ? -1 : undefined}
          className={cn(
            "relative min-h-0",
            phone && "outline-none",
            phoneUnder && !stageOnly
              ? "shrink-0 transition-[height] duration-[var(--duration-slow)] ease-out motion-reduce:transition-none"
              : "min-w-0 flex-1",
          )}
          style={
            phoneUnder && !stageOnly && box.height > 0
              ? phone?.picture === "fit"
                ? // Whatever is in it is never clipped: past the page it scrolls.
                  { maxHeight: box.height, overflowY: "auto" }
                : {
                    height:
                      phone?.picture === "queue"
                        ? phoneQueueHeight(box, gap)
                        : phonePictureHeight(
                            box,
                            phone?.picture === "panel" ? null : pictureAspect,
                          ),
                  }
              : undefined
          }
        >
          {stage}
          {stageOverlay}
        </div>
      )}
      {strip && !phoneBeside && below}
      {stageOnly && strip ? null : strip && phoneGrid ? (
        <div
          ref={setCardsEl}
          data-testid="room-cards-people"
          className={cn("min-h-0", phoneBeside ? "h-full shrink-0" : "flex-1")}
          style={phoneBeside ? { width: PHONE_SIDE_WIDTH } : undefined}
        >
          {cards}
        </div>
      ) : (
        cards
      )}
    </div>
  );
}

/** The box an element has, followed as it changes. */
function useElementSize(element: HTMLElement | null) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    if (!element || typeof ResizeObserver === "undefined") {
      setSize({ width: 0, height: 0 });
      return;
    }
    const read = () =>
      setSize({ width: element.clientWidth, height: element.clientHeight });
    read();
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return size;
}

/**
 * The shape of the one picture in `element`, 16:9 until it says. Null with
 * several pictures, which share a box of their own. A phone's own screen is
 * tall and a computer's is wide, and both arrive in the same place.
 */
function usePictureAspect(element: HTMLElement | null): number | null {
  const [aspect, setAspect] = useState<number | null>(16 / 9);
  useEffect(() => {
    if (!element) {
      return;
    }
    const read = () => {
      const videos = element.querySelectorAll("video");
      const video = videos[0];
      setAspect(
        videos.length > 1
          ? null
          : video && video.videoWidth > 0 && video.videoHeight > 0
            ? video.videoWidth / video.videoHeight
            : 16 / 9,
      );
    };
    read();
    // Neither bubbles, so they are heard on the way down.
    element.addEventListener("loadedmetadata", read, true);
    element.addEventListener("resize", read, true);
    const mutations =
      typeof MutationObserver === "undefined" ? null : new MutationObserver(read);
    mutations?.observe(element, { childList: true, subtree: true });
    return () => {
      element.removeEventListener("loadedmetadata", read, true);
      element.removeEventListener("resize", read, true);
      mutations?.disconnect();
    };
  }, [element]);
  return aspect;
}

/** A card this wide has room for the name's corner and a centred line. */
const PHONE_NOTE_UNDER_FACE_PX = 260;

function RoomCard({
  person: entry,
  youLabel,
  style,
  compact = false,
  onPhone = false,
  faceUp = false,
  nameless = false,
  menuFor,
}: {
  person: RoomCardEntry;
  youLabel: string;
  style?: CSSProperties;
  /** In the row under a share: a smaller badge. */
  compact?: boolean;
  /**
   * On a phone the face is the card: larger, never dimmed (the red mic says
   * muted, and a faded friend read as one who had left), and speaking is the
   * card's ring alone.
   */
  onPhone?: boolean;
  /** A small card on a phone: the face sits above the name, not behind it. */
  faceUp?: boolean;
  nameless?: boolean;
  menuFor?: RoomCardMenuFor;
}) {
  const { t } = useTranslation();
  const person = useLiveSpeaking(entry);
  const menu = usePeerAudioMenu<HTMLLIElement>();
  const actionable = Boolean(person.audio || (person.failed && person.onRetry));
  // The sidebar row's menu, on the card. "Their sound" leads it, as it does
  // there, and only when the click would open a panel that governs something.
  const hasSound = Boolean(person.audio?.voice || person.audio?.share);
  const soundSilenced =
    (person.audio?.voice === undefined || person.audio.voice.volume === 0) &&
    (person.audio?.share === undefined || person.audio.share.volume === 0);
  const personItems = menuFor
    ? menuFor(person, () => menu.rootRef.current)
    : [];
  const menuItems: ContextMenuItemDef[] =
    hasSound && personItems.length > 0
      ? [
          {
            id: "peer-audio",
            label: t("voice.audio.title", { name: person.name }),
            icon: soundSilenced ? VolumeX : Volume2,
            onSelect: () => menu.setOpen(true),
          },
          { id: "sep-peer-audio", label: "", separator: true },
          ...personItems,
        ]
      : personItems;
  const silent = person.muted || person.deafened || person.serverMuted;
  const face = phoneFace({
    width: Number(style?.width) || 0,
    height: Number(style?.height) || 0,
  });
  const smallNote = person.noteMore ?? person.note;
  // Beside the name when the card is too narrow for a line of its own under
  // the face: there it was drawn over the name in the corner.
  const noteInBadge =
    faceUp ||
    (onPhone && !nameless && (Number(style?.width) || 0) < PHONE_NOTE_UNDER_FACE_PX);
  const inside = (
    <>
      <span
        className={cn(
          "relative aspect-square min-h-10 rounded-full transition-shadow duration-[var(--duration-fast)] motion-reduce:transition-none",
          !onPhone && "h-[42%] max-h-28",
          person.speaking && !onPhone && "shadow-[var(--shadow-speaking)]",
        )}
        style={onPhone ? { width: face, height: face, fontSize: Math.max(14, face * 0.36) } : undefined}
      >
        <UserAvatar
          name={person.name}
          avatarUrl={person.avatarUrl}
          className={cn(
            "h-full w-full",
            onPhone
              ? "text-[length:inherit]"
              : "text-[clamp(0.875rem,8cqw,2.5rem)]",
          )}
          rounded="full"
          tint={person.userId ?? person.key}
          dimmed={silent && !onPhone}
        />
        {person.calling && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute -inset-1 rounded-full opacity-70 ring-2 ring-[color:var(--call-speaking)] motion-safe:animate-[call-ring_1.6s_ease-in-out_infinite]"
          />
        )}
        {/* Out of the flow: coming and going, it leaves the face where it is. */}
        {person.note && !noteInBadge && (
          <span
            role="status"
            className={cn(
              "absolute left-1/2 top-full -translate-x-1/2 whitespace-nowrap text-center text-text-secondary",
              compact ? "mt-1 text-xs" : "mt-4 text-base",
            )}
          >
            {compact ? smallNote : person.note}
            {!compact && person.noteMore && (
              <span className="block text-sm text-text">{person.noteMore}</span>
            )}
          </span>
        )}
      </span>
      <RoomCardBadge
        person={person}
        youLabel={youLabel}
        compact={compact}
        nameless={nameless}
        note={noteInBadge ? smallNote : undefined}
      />
    </>
  );
  const cardClass = cn(
    // select-none: a right-click on the initials selected them.
    "@container relative flex select-none h-full w-full flex-col items-center justify-center overflow-hidden rounded-[var(--call-tile-radius)] bg-[color:var(--call-tile-bg)] ring-2 ring-inset ring-[color:var(--call-tile-edge)] transition-shadow duration-[var(--duration-fast)] motion-reduce:transition-none",
    person.speaking && "ring-[color:var(--call-speaking)]",
    faceUp && "pb-[18px]",
  );
  return (
    <li
      ref={menu.rootRef}
      data-call-listener={person.name}
      data-speaking={person.speaking ? "" : undefined}
      className={cn("relative min-h-0 min-w-0", RESIZE)}
      style={style}
    >
      <SoundboardFloat userId={person.userId} />
      <ContextMenu items={menuItems}>
        {actionable ? (
          <button
            type="button"
            aria-haspopup="dialog"
            aria-expanded={menu.open}
            aria-label={t("voice.audio.title", { name: person.name })}
            onClick={menu.toggle}
            className={cn(
              cardClass,
              "hover:bg-[color:var(--call-control-hover)] focus-visible:outline-none focus-visible:ring-[color:var(--color-focus-ring)]",
            )}
          >
            {inside}
          </button>
        ) : (
          <div className={cardClass}>{inside}</div>
        )}
      </ContextMenu>
      {person.failed && person.onRetry && (
        <Button
          variant="secondary"
          size="sm"
          className="absolute right-2 top-2"
          onClick={person.onRetry}
        >
          {t("voice.tile.retry")}
        </Button>
      )}
      <PeerAudioMenu
        name={person.name}
        open={menu.open}
        voice={person.audio?.voice}
        share={person.audio?.share}
        soundboardUserId={person.audio?.soundboardUserId}
        failed={person.failed}
        onRetry={person.onRetry}
        // Portalled: the stage and the card row hide their overflow, so a
        // panel nested in the card was cut off (the row under a share sits at
        // the stage's bottom edge). From that row it opens upward.
        side={compact ? "top" : "bottom"}
        anchorRef={menu.rootRef}
        panelRef={menu.panelRef}
        onClose={menu.close}
      />
    </li>
  );
}

/**
 * Name and state along the card's bottom edge, in the picture tiles' glass
 * pill so a card and a camera read as the same thing. One state glyph at most:
 * no sound wins over muted (a person who cannot hear is muted too, and the
 * sidebar draws it the same way), and a moderator's mute has its own glyph.
 */
export function RoomCardBadge({
  person,
  youLabel,
  compact = false,
  nameless = false,
  note,
}: {
  person: RoomCardEntry;
  youLabel: string;
  compact?: boolean;
  nameless?: boolean;
  /** A small card has no room under the face for it. */
  note?: string;
}) {
  const { t } = useTranslation();
  if (
    nameless &&
    !note &&
    !person.serverMuted &&
    !person.deafened &&
    !person.muted &&
    !person.connecting &&
    person.handPosition === null
  ) {
    return null;
  }
  return (
    <span
      className={cn(
        "absolute flex items-center gap-1 truncate rounded-full bg-[color:var(--call-badge-bg)] font-medium text-[color:var(--call-badge-text)] backdrop-blur-sm",
        compact
          ? "bottom-1 left-1 max-w-[calc(100%-0.5rem)] px-1.5 py-0.5 text-[11px]"
          : "bottom-2 left-2 max-w-[calc(100%-1rem)] px-2.5 py-1 text-xs",
      )}
    >
      {person.serverMuted ? (
        <Icon
          icon={ShieldSlash}
          kind="symbol"
          size="sm"
          className="text-warning"
          label={t("voice.tile.serverMuted", { name: person.name })}
        />
      ) : person.deafened ? (
        <Icon
          icon={EarSlash}
          kind="symbol"
          size="sm"
          className="text-danger"
          label={t("chrome.deafened")}
        />
      ) : person.muted ? (
        <Icon
          icon={MicrophoneSlash}
          kind="symbol"
          size="sm"
          className="text-danger"
          label={t("chrome.muted")}
        />
      ) : null}
      {person.handPosition !== null && (
        <span
          className="flex items-center gap-0.5 text-warning"
          aria-label={t("voice.room.hand", { position: person.handPosition })}
        >
          <Icon icon={HandPalm} kind="object" size="sm" />
          <span className="tabular-nums">{person.handPosition}</span>
        </span>
      )}
      <span className={nameless ? "sr-only" : "truncate"}>
        {person.isSelf ? `${person.name} ${youLabel}` : person.name}
        {note && !nameless && ` · ${note}`}
      </span>
      {note && nameless && <span role="status">{note}</span>}
      {person.connecting && !person.isSelf && (
        <Icon
          icon={SpinnerGap}
          kind="symbol"
          size="sm"
          className="animate-spin motion-reduce:animate-none"
          label={t("voice.tile.connecting")}
        />
      )}
    </span>
  );
}

/** Below this the whole card does not fit, and its text ran under the dock. */
const ALONE_FULL_MIN = 176;

/**
 * Alone in the room: what to do next, instead of an empty half of the grid.
 * The invite copies the same seven-day link the "Chama mais 2" hint does, and
 * only for somebody who may create one (`CREATE_INVITE`, checked again by the
 * API). The music button opens the queue, the thing a room does while it waits.
 * `short`: beside an app the card is about 90 px tall, so it keeps the title
 * and the invite and nothing else.
 */
function AloneCard({
  style,
  short,
  touch = false,
}: {
  style?: CSSProperties;
  short: boolean;
  /** On a phone the buttons are a thumb's size. */
  touch?: boolean;
}) {
  const { t, locale } = useTranslation();
  const { serverId, channelId, canCreateInvite } = useBringFriendsServer();
  const [state, setState] = useState<"idle" | "busy" | "copied" | "failed">(
    "idle",
  );
  const timer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) {
        window.clearTimeout(timer.current);
      }
    },
    [],
  );
  const canInvite = Boolean(serverId) && canCreateInvite;
  const showInvite = useInviteSpot("stage", canInvite);

  async function copyInvite() {
    if (!serverId || state === "busy") {
      return;
    }
    setState("busy");
    try {
      await copyInvitePaste({ serverId, channelId, locale });
      setState("copied");
      if (timer.current !== null) {
        window.clearTimeout(timer.current);
      }
      timer.current = window.setTimeout(() => setState("idle"), COPY_MS);
    } catch {
      setState("failed");
    }
  }

  return (
    <li
      data-testid="room-cards-alone"
      style={style}
      className={cn(
        "flex min-h-0 min-w-0 flex-col items-center justify-center rounded-[var(--call-tile-radius)] border border-dashed border-[color:var(--card-border)] text-center",
        short ? "gap-2 p-2" : "gap-3 p-4",
      )}
    >
      <p className="text-sm font-semibold text-text">
        {t("voice.room.alone.title")}
      </p>
      <p
        className={cn(
          "max-w-xs text-xs text-text-secondary",
          short && state !== "failed" && "sr-only",
        )}
        role="status"
      >
        {state === "failed"
          ? t("invite.hint.bringFriends.failed")
          : t(
              canInvite
                ? "voice.room.alone.body"
                : "voice.room.alone.bodyNoInvite",
            )}
      </p>
      <div className="flex flex-wrap items-center justify-center gap-2">
        {showInvite && (
          <Button
            size={touch ? "lg" : "sm"}
            data-testid="room-cards-invite"
            disabled={state === "busy"}
            onClick={() => void copyInvite()}
          >
            <Icon icon={LinkSimple} kind="symbol" size="sm" />
            {state === "copied"
              ? t("invite.paste.copied")
              : t("invite.hint.bringFriends.cta")}
          </Button>
        )}
        {short && showInvite ? null : (
          <Button
            size={touch ? "lg" : "sm"}
            variant="secondary"
            data-testid="room-cards-music"
            onClick={() => setMusicOpen(true)}
          >
            <Icon icon={MusicNotes} kind="object" size="sm" />
            {t("music.open")}
          </Button>
        )}
      </div>
    </li>
  );
}
