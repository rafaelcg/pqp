import type { Channel, JamFunnelSurface, JamInstrument, JamSongSummary } from "@pqp/shared";
import { CirclePause, CircleHelp, ListMusic, Menu as MenuIcon, Mic, Music2, Plus, RefreshCw, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";
import { FeatureHint, useFeatureHintEnabled } from "@/components/layout/feature-hint";
import { Button } from "@/components/ui/button";
import { RadioGroup } from "@/components/ui/radio-group";
import { Tooltip } from "@/components/ui/tooltip";
import { useJamConfig, useJamConfigRecovery } from "@/hooks/use-jam-config";
import type { NewSongDraft } from "@/hooks/use-jam-studio";
import { useTranslation, type MessageKey } from "@/lib/i18n";
import { JAM_INSTRUMENT_LOOK, JAM_INSTRUMENT_ORDER } from "@/lib/jam-instruments";
import { isJamStudioOpen, setJamHintContext } from "@/lib/jam-hint-context";
import { parseAppRoute } from "@/lib/app-route";
import { jamHistoryState, jamStepOf, type JamRouteMode } from "@/lib/jam-history";
import { takeHandoffAutoplay, useJamChatSongPlaying } from "@/lib/jam-chat-player";
import { pickInstrument, preselectInstrument } from "@/lib/jam-record";
import { useJamBetaInstruments } from "@/lib/jam-beta";
import { jamStartWanted, takeJamStart } from "@/lib/jam-start-intent";
import { trackJamFunnel } from "@/lib/jam-funnel";
import { continuableSong, hasOwnSong, isOwnSinglePartSong, nextOwnInstrument } from "@/lib/jam-own-song";
import { rememberJamSeen } from "@/lib/jam-seen";
import { releaseJamEngine, unlockJamAudio } from "@/lib/jam-session";
import { fetchJamSong } from "@/lib/jam-api";
import {
  loadJamChannel,
  loadJamDetail,
  loadJamDetailLazy,
  loadMoreJamSongs,
  jamStoreEpoch,
  putJamSongOnWall,
  useJamChannel,
} from "@/lib/jam-store";
import {
  filterSongs,
  latestActivity,
  planTiles,
  songNeed,
  wallColumns,
  type JamWallFilter,
  type JamWallSection,
} from "@/lib/jam-wall";
import { escapeOwnedByOverlay } from "@/lib/escape-unless-overlay";
import { cn } from "@/lib/utils";
import { isolate } from "@/lib/bidi";
import "./jam.css";
import { coverGradient } from "./jam-art";
import { useElementWidth } from "./jam-bars";
import { JamEmptyWall } from "./jam-empty-wall";
import { JamHowToDialog, JamHowToHero } from "./jam-howto";
import { openMyJams } from "@/lib/jam-public-nav";
import { useJamPublicOffer } from "@/hooks/use-jam-public-offer";
import { useJamPublicMe } from "@/lib/jam-public-store";
import { JamPublicShelf, useJamPublicShelf } from "./jam-public-shelf";
import { JamPublicWaitingStrip } from "./jam-public-waiting";
import { JamSongPanel } from "./jam-song-panel";
import { OpenNavBadge, OpenNavGlyph, useOpenNavLabel } from "@/components/layout/phone-menu";
import { JamStartSheet, type JamStartResult } from "./jam-start-sheet";
import { JamStudio } from "./jam-studio";
import { JamInviteTile, JamTile } from "./jam-tile";

/**
 * The Jam: a channel presented as an app. Opening it shows the wall, the
 * server's songs as tiles of different sizes; tapping a tile opens the song
 * beside the wall (over it on a phone); "Gravar por cima" and "Gravar uma
 * música" open the studio over everything.
 *
 * App mounts this in the main pane for a `jam` channel, has already sent
 * `join-channel` for it (so the jam frames reach `lib/jam-store.ts` through
 * `lib/jam-frames.ts`) and passes down what only App knows.
 *
 * THE WALL TAKES SECTIONS. The songs are one `JamWallSection`; the public songs
 * from jam.pqp.gg become a second one later, a heading and a list, without the
 * wall changing shape.
 */

export interface JamPaneProps {
  channel: Channel;
  server: { id: string; name: string };
  viewerId: string | null;
  /** Whose name goes on the default title of a new song. */
  viewerName?: string | null;
  /** SEND_MESSAGES on the jam channel: may start a song or add a track. */
  canPost: boolean;
  /**
   * The song in the address bar (`/channel/<jamId>/song/<songId>`), the same
   * arrangement as the forum's post. Omitted, the pane keeps its own.
   */
  routeSongId?: string | null;
  onRouteSongChange?: (songId: string | null, mode?: JamRouteMode) => void;
  onOpenNav: () => void;
  /** The channel header's usual buttons (settings, members). */
  headerActions?: ReactNode;
}

const FILTERS: readonly JamWallFilter[] = ["all", "missing", "ready"];
/**
 * The "Tão te chamando" strip above the wall. Off: with a handful of songs it
 * repeats what the tiles already say ("Falta guitarra") and crowds the page.
 */
const SHOW_CALLS_STRIP: boolean = false;

/** The instruments a song is asking for, none when it asks for nothing. */
function missingOf(song: JamSongSummary): readonly JamInstrument[] {
  const need = songNeed(song);
  return need.kind === "missing" ? need.instruments : [];
}

type StudioState =
  /** `chosen`: the person picked the instrument (a "falta baixo" call, a missing lane), so it is not re-guessed. */
  | { mode: "over"; songId: string; instrument: JamInstrument; chosen?: boolean }
  | { mode: "new"; draft: NewSongDraft; instrument: JamInstrument };

export function JamPane({
  channel,
  server,
  viewerId,
  viewerName = null,
  canPost,
  routeSongId = null,
  onRouteSongChange,
  onOpenNav,
  headerActions,
}: JamPaneProps) {
  const { t } = useTranslation();
  const navLabel = useOpenNavLabel(t("chrome.openNav"));
  const channelId = channel.id;
  const state = useJamChannel(channelId);
  const config = useJamConfig(server.id);
  // A wall drawn as "paused" looks again by itself until the flag is on (`useJamConfigRecovery`).
  useJamConfigRecovery(server.id, config);
  const publicMe = useJamPublicMe();
  const [filter, setFilter] = useState<JamWallFilter>("all");
  const [openSongId, setOpenSongIdState] = useState<string | null>(routeSongId);
  const [songGone, setSongGone] = useState(false);
  /** The song could not be read for a reason that may pass (network, server). */
  const [songError, setSongError] = useState(false);
  const [songTry, setSongTry] = useState(0);
  const routeChange = useRef(onRouteSongChange);
  routeChange.current = onRouteSongChange;
  /** Open or close a song, and say so to the address bar. */
  function setOpenSongId(songId: string | null, mode?: JamRouteMode) {
    setOpenSongIdState(songId);
    setSongGone(false);
    setSongError(false);
    routeChange.current?.(songId, mode);
  }
  /** Opened by its tile's round button (or by posting a take): it starts playing. Opened by the card, or by a link, it waits. */
  const [openAutoplay, setOpenAutoplay] = useState(false);
  /** The tile's round button pressed on a song that is open already: the panel plays or pauses. */
  const [playNonce, setPlayNonce] = useState(0);
  const [studio, setStudio] = useState<StudioState | null>(null);
  const studioRef = useRef<StudioState | null>(null);
  const studioOpen = studio !== null;
  studioRef.current = studio;

  // ---- history: wall, song and studio are steps, so Back goes up one ----------
  // (`lib/jam-history.ts`). The router's location state says which Jam step the
  // current entry was pushed for; closing a step goes back when the Jam pushed it.
  const location = useLocation();
  const navigate = useNavigate();
  const step = jamStepOf(location.state);
  const stepRef = useRef(step);
  stepRef.current = step;
  const pathRef = useRef("");
  pathRef.current = `${location.pathname}${location.search}`;
  /** The step below the studio's entry: "song" when the Jam pushed the song under it. */
  const belowStudio = useRef<"song" | null>(null);
  /** The studio's own entry is on its way off (we called `navigate(-1)`). */
  const popping = useRef(false);
  /** Moves each time Back left the studio while it was open: the studio asks what to do with unsent work. */
  const [leaveTick, setLeaveTick] = useState(0);

  /** Close the open song: up one history step when the Jam pushed it, the address rewritten otherwise. */
  function closeSong() {
    setOpenPlaying(false);
    if (stepRef.current === "song" && studioRef.current === null) {
      setOpenSongId(null, "pop");
      navigate(-1);
      return;
    }
    setOpenSongId(null);
  }
  const closeSongRef = useRef(closeSong);
  closeSongRef.current = closeSong;

  /** Open the studio: a history step of its own, so Back asks before it throws a take away. */
  function openStudio(next: StudioState, via?: JamFunnelSurface | "retake") {
    trackJamFunnel("studio_opened", { serverId: server.id, props: { instrument: next.instrument } });
    // The doors back into a song one started (the funnel's answer to "did the fix work"): the studio opens
    // over the viewer's own song that has only their own part on it. A retake is not a second part.
    if (next.mode === "over" && via && via !== "retake") {
      const own = songs.find((song) => song.id === next.songId);
      if (own && isOwnSinglePartSong(own, viewerId)) {
        trackJamFunnel("second_part_started_own_song", { serverId: server.id, props: { surface: via } });
      }
    }
    belowStudio.current = stepRef.current === "song" ? "song" : null;
    setStudio(next);
    navigate(pathRef.current, { state: jamHistoryState("studio") });
  }

  /**
   * Close the studio. When the Jam pushed its entry the entry comes off (Back);
   * after a Back there is nothing to take off. `toWall` also takes off the song
   * the Jam pushed under it.
   */
  function closeStudio(options: { toWall?: boolean } = {}) {
    const pushed = stepRef.current === "studio";
    setStudio(null);
    if (options.toWall) {
      popping.current = pushed;
      if (pushed && belowStudio.current === "song") {
        setOpenSongId(null, "pop");
        navigate(-2);
      } else if (!pushed && stepRef.current === "song") {
        setOpenSongId(null, "pop");
        navigate(-1);
      } else {
        // A song opened by a link has nothing of ours under it to take off: the
        // address becomes the wall's, on this very entry.
        setOpenSongId(null);
      }
      return;
    }
    if (!pushed) {
      return;
    }
    popping.current = true;
    navigate(-1);
  }

  // Back or Forward moved between the wall and a song: the panel follows the
  // address the browser is at now. The router's own state is read too late for a
  // quick Back after a click (it batches both into one update, and the app's
  // route effect then sees no change), so this reads the address itself.
  const openSongRef = useRef(openSongId);
  openSongRef.current = openSongId;
  useEffect(() => {
    const onPop = () => {
      if (studioRef.current !== null) {
        return;
      }
      const target = parseAppRoute(window.location.pathname);
      const songId = target?.kind === "channel" && target.channelId === channelId ? target.songId : null;
      if (songId !== openSongRef.current) {
        setOpenSongIdState(songId);
        setSongGone(false);
        setSongError(false);
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [channelId]);
  // Back (or Forward) left the studio's entry while it is open: the studio
  // decides, because it knows whether a take or a recording is at stake.
  // Read from the browser's own event, not from the router's state: the router
  // batches a quick Keep-then-Back into one update and the second Back would go
  // unseen. `history.state.usr` is where the router keeps the entry's state.
  useEffect(() => {
    if (!studioOpen) {
      return;
    }
    const onPop = () => {
      if (popping.current) {
        return;
      }
      const entry = (window.history.state as { usr?: unknown } | null)?.usr;
      if (jamStepOf(entry) !== "studio") {
        setLeaveTick((before) => before + 1);
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [studioOpen]);
  // An entry of the studio with no studio open (a reload, a Forward onto it)
  // lands on the step below it, never on a screen with nothing in it.
  useEffect(() => {
    if (step !== "studio") {
      popping.current = false;
      return;
    }
    if (studio === null && !popping.current) {
      popping.current = true;
      navigate(-1);
    }
  }, [step, studio, navigate]);
  /** Back was pressed and the person chose to stay: the studio gets its entry back. */
  function stayInStudio() {
    navigate(pathRef.current, { state: jamHistoryState("studio") });
  }
  const [startOpen, setStartOpen] = useState(false);
  // The server's answer to "does this channel's start sheet offer Aparecer no jam.pqp.gg, and does it start on".
  const publicOffer = useJamPublicOffer(channelId, publicMe.enabled, startOpen);
  const [howToOpen, setHowToOpen] = useState(false);
  const [freshTrackId, setFreshTrackId] = useState<string | null>(null);
  const [entrance, setEntrance] = useState(true);
  /** The open song is playing: its tile dances. */
  const [openPlaying, setOpenPlaying] = useState(false);
  /** A song a card in a conversation started: still playing on the shared engine, so its tile dances too. */
  const chatSongPlaying = useJamChatSongPlaying();
  const [freshSongs, setFreshSongs] = useState<ReadonlySet<string>>(new Set());
  const [announcement, setAnnouncement] = useState("");
  const wallHint = useFeatureHintEnabled("jamWall");

  const songs = state.songs;
  // Starting a song needs somewhere to put its first track.
  const canCreate = canPost && config.enabled && config.uploads;

  // The wall is on screen: the first-run queue may point at it, and the sidebar
  // dot is spent for everything up to now.
  useEffect(() => {
    setJamHintContext({ wall: true });
    return () => {
      setJamHintContext({ wall: false });
      void releaseJamEngine();
    };
  }, []);
  useEffect(() => {
    rememberJamSeen(channelId, latestActivity(songs));
  }, [channelId, songs]);

  // A link (or back and forward) put a song in the address bar: open it. A song
  // that is not on the first page is read by id, and one that does not exist
  // (deleted, or never in this Jam) says so instead of showing an empty panel.
  useEffect(() => {
    if (routeSongId === openSongId) {
      return;
    }
    // Opening a song never starts it: a link, Back, a card, a door or a take just posted all open it and
    // wait. Only the round play button on the song's own tile plays, and a card in the chat that was
    // already playing this very song hands it over, so what was heard goes on.
    setOpenAutoplay(takeHandoffAutoplay(routeSongId));
    setOpenSongIdState(routeSongId);
    setSongGone(false);
    setSongError(false);
  }, [routeSongId]); // eslint-disable-line react-hooks/exhaustive-deps -- follows the address only

  // Escape closes the open song, like every other panel, unless a dialog or the
  // studio owns the key.
  useEffect(() => {
    if (!openSongId || studio !== null) {
      return;
    }
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape" || escapeOwnedByOverlay(event)) {
        return;
      }
      // Escape in a full screen stage leaves the full screen first (a browser usually keeps that key to itself)
      if (document.fullscreenElement) {
        return;
      }
      closeSongRef.current();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [openSongId, studio]);

  // Space plays and pauses the song, from anywhere on the wall that is not a field or a
  // control: the open song (playing or paused), else the card the keyboard is on, else the
  // first card. A card's own button is the one control that does not keep Space: it would
  // open and play THAT card, and the song already open comes first. Inside the open song's
  // panel the same rule means the same thing, which is what its own handler used to do.
  const spaceRef = useRef<() => void>(() => undefined);
  spaceRef.current = () => {
    unlockJamAudio();
    if (openSongId) {
      setPlayNonce((before) => before + 1);
      return;
    }
    const focused = document.activeElement?.closest("[data-jam-tile]")?.getAttribute("data-jam-tile");
    const target = focused ?? plan[0]?.song.id;
    if (target) {
      openFromTile(target, "play");
    }
  };
  const swallowSpaceUp = useRef(false);
  useEffect(() => {
    if (studio !== null) {
      return;
    }
    function onKey(event: KeyboardEvent) {
      if (event.key !== " " || event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
        return;
      }
      if (escapeOwnedByOverlay(event) || isJamStudioOpen()) {
        return;
      }
      const target = event.target;
      if (target instanceof Element) {
        const onCard = target.closest("[data-jam-open]") !== null;
        if (
          !onCard &&
          target.closest(
            'input, textarea, select, button, a[href], summary, [contenteditable=""], [contenteditable="true"], [role="slider"], [role="switch"], [role="checkbox"], [role="radio"], [role="menuitem"], [role="tab"], [role="combobox"], [role="button"]',
          )
        ) {
          return;
        }
      }
      event.preventDefault();
      swallowSpaceUp.current = true;
      spaceRef.current();
    }
    // A button acts on Space when the key comes UP (Firefox) or on the keydown's default (Chrome):
    // the keyup is cancelled too, so a card the key was handled on does not also click.
    function onKeyUp(event: KeyboardEvent) {
      if (event.key === " " && swallowSpaceUp.current) {
        swallowSpaceUp.current = false;
        event.preventDefault();
      }
    }
    document.addEventListener("keydown", onKey);
    document.addEventListener("keyup", onKeyUp);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("keyup", onKeyUp);
    };
  }, [studio]);

  // Closing a song hands focus back to the card that opened it: a keyboard user
  // lands where they were, not at the top of the page.
  const lastOpenId = useRef<string | null>(openSongId);
  useEffect(() => {
    const before = lastOpenId.current;
    lastOpenId.current = openSongId;
    if (!before || openSongId) {
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active && active !== document.body && active.isConnected) {
        return;
      }
      document.querySelector<HTMLElement>(`[data-jam-tile="${before}"] [data-jam-open]`)?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [openSongId]);

  // Another channel, another wall. The first render keeps the song it started
  // on: a loaded or reloaded song address names it before the pane exists.
  const wallChannelRef = useRef(channelId);
  useEffect(() => {
    if (wallChannelRef.current === channelId) {
      return;
    }
    wallChannelRef.current = channelId;
    setOpenSongIdState(null);
    setStudio(null);
    setFilter("all");
  }, [channelId]);

  // The first paint staggers in; later changes do not replay it.
  useEffect(() => {
    const timer = window.setTimeout(() => setEntrance(false), 1400);
    return () => window.clearTimeout(timer);
  }, [channelId]);

  // A song that arrives while the wall is open grows in and is announced.
  const knownIds = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (state.status !== "ready") {
      return;
    }
    const ids = new Set(songs.map((song) => song.id));
    const before = knownIds.current;
    knownIds.current = ids;
    if (before === null) {
      return;
    }
    const arrived = songs.filter((song) => !before.has(song.id));
    if (arrived.length === 0) {
      return;
    }
    setFreshSongs((current) => new Set([...current, ...arrived.map((song) => song.id)]));
    setAnnouncement(t("jam.wall.arrived", { title: isolate(arrived[0]!.title) }));
    const timer = window.setTimeout(() => {
      setFreshSongs((current) => {
        const next = new Set(current);
        for (const song of arrived) next.delete(song.id);
        return next;
      });
    }, 1800);
    return () => window.clearTimeout(timer);
  }, [songs, state.status, t]);
  useEffect(() => {
    knownIds.current = null;
  }, [channelId]);

  // The public jams, one quiet row under the channel's own songs. When it shows, the
  // channel's songs get a header of their own so the two read as two places.
  const ownIds = useMemo(() => new Set(songs.map((song) => song.id)), [songs]);
  const publicShelf = useJamPublicShelf(ownIds);
  const showShelf = publicShelf.length > 0;
  const titledSections = showShelf && songs.length > 0;

  const sections: JamWallSection[] = useMemo(
    () => [{ id: "server", songs: filterSongs(songs, filter) }],
    [songs, filter],
  );
  const shown = sections[0]!.songs;
  // The wall draws as many columns as its width holds, and plans its tiles for that
  // many, so the featured tile never leaves a hole beside it.
  const [wallRef, wallWidth] = useElementWidth();
  // With a song open the wall is the narrow side of the screen: one column, cards laid out as rows.
  const compact = openSongId !== null;
  const columns = compact ? 1 : wallColumns(wallWidth);
  const hasInvite = canCreate && filter === "all";
  const plan = useMemo(() => planTiles(shown, columns, hasInvite ? 1 : 0), [shown, columns, hasInvite]);

  // Peaks, videos and who is on each song come from the detail, which a tile
  // asks for when it comes near the screen (`onNear`, three at a time).

  const openSong = openSongId ? songs.find((song) => song.id === openSongId) ?? null : null;
  const openDetail = openSong ? state.details[openSong.id] : undefined;
  const wasThere = useRef<string | null>(null);
  const lastTitle = useRef("");
  /** The title of a song that was deleted while it was open. */
  const [deletedTitle, setDeletedTitle] = useState<string | null>(null);
  // The "deleted" notice says it once and leaves by itself.
  useEffect(() => {
    if (deletedTitle === null) {
      return;
    }
    const timer = window.setTimeout(() => setDeletedTitle(null), 6000);
    return () => window.clearTimeout(timer);
  }, [deletedTitle]);
  useEffect(() => {
    if (openSong) {
      wasThere.current = openSong.id;
      lastTitle.current = openSong.title;
    }
  }, [openSong]);
  useEffect(() => {
    if (!openSongId || state.status !== "ready" || openSong) {
      return;
    }
    // Deleted under an open panel: close it, and say so.
    if (wasThere.current === openSongId) {
      // The studio is over it: the song's panel goes when the studio does.
      if (studioOpen) {
        return;
      }
      wasThere.current = null;
      setDeletedTitle(lastTitle.current);
      closeSongRef.current();
      return;
    }
    // Opened by a link: not on the first page, so read it by id.
    let cancelled = false;
    const asked = jamStoreEpoch();
    void fetchJamSong(openSongId).then(
      (answer) => {
        if (!cancelled && answer.song.channelId === channelId) {
          putJamSongOnWall(channelId, answer.song, asked);
        } else if (!cancelled) {
          setSongGone(true);
        }
      },
      (failure: unknown) => {
        if (cancelled) {
          return;
        }
        // Only the server saying "no such song for you" is gone; a dropped
        // connection or a 500 is a failure to try again.
        const status = (failure as { status?: unknown } | null)?.status;
        if (status === 404 || status === 403) {
          setSongGone(true);
        } else {
          setSongError(true);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [openSongId, openSong, state.status, channelId, songTry, studioOpen]);

  const liveStudioSong = studio?.mode === "over" ? (songs.find((song) => song.id === studio.songId) ?? null) : null;
  const liveStudioDetail = studio?.mode === "over" ? state.details[studio.songId] : undefined;
  // What the studio last knew of its song: when somebody deletes the song under a
  // recording, the studio keeps its title and its backing and says what happened,
  // instead of turning into "Nova música" and losing the band in the person's ear.
  const studioMemory = useRef<{ id: string; song: typeof liveStudioSong; detail: typeof liveStudioDetail } | null>(null);
  if (studio?.mode === "over") {
    if (liveStudioSong && liveStudioDetail) {
      studioMemory.current = { id: studio.songId, song: liveStudioSong, detail: liveStudioDetail };
    }
  } else {
    studioMemory.current = null;
  }
  const remembered = studio?.mode === "over" && studioMemory.current?.id === studio.songId ? studioMemory.current : null;
  const studioSong = liveStudioSong ?? remembered?.song ?? null;
  const studioDetail = liveStudioDetail ?? remembered?.detail;
  const studioSongDeleted =
    studio?.mode === "over" && !liveStudioSong && remembered !== null && state.status === "ready";

  /**
   * A part was sent: land on the song it went into (never playing it: the studio's review was the listen).
   * "Ver a música" and "Gravar outra parte" on the done screen both start here.
   */
  function landOnPosted({ songId, trackId }: { songId: string; trackId: string }) {
    setFreshTrackId(trackId);
    setOpenAutoplay(false);
    if (studio?.mode === "new") {
      // A new song: the studio's entry becomes the song's, so Back from
      // the song is the wall and not a studio that no longer exists.
      popping.current = stepRef.current === "studio";
      setStudio(null);
      setOpenSongId(songId, stepRef.current === "studio" ? "swap" : "push");
    } else {
      closeStudio();
      setOpenSongId(songId);
    }
    void loadJamDetail(channelId, songId, { force: true });
  }

  function beginSong() {
    setStartOpen(true);
  }

  // "Criar a Jam e gravar" made this channel a moment ago and wanted to land on the start sheet
  // (`lib/jam-start-intent.ts`): open it as soon as the pane may start a song. One-shot, so a
  // later visit to the channel never reopens it.
  // The wish is spent when the person answers the sheet (closes it or starts), not when it opens:
  // the pane can be mounted twice while the channel opens, and a wish spent by the first mount
  // would leave the second with nothing.
  const autoStarted = useRef(false);
  useEffect(() => {
    if (canCreate && jamStartWanted(channelId)) {
      autoStarted.current = true;
      setStartOpen(true);
    }
  }, [canCreate, channelId]);

  // The funnel (`lib/jam-funnel.ts`): the empty channel was drawn for somebody who can start a
  // song. Not when the start sheet was opened for them on arrival: they were never asked to tap it.
  const empty0 = state.status === "ready" && songs.length === 0;
  useEffect(() => {
    if (empty0 && canCreate && !autoStarted.current) {
      trackJamFunnel("empty_state_shown", { serverId: server.id, props: { surface: "empty_wall" } });
    }
  }, [empty0, canCreate, server.id]);

  // A song somebody else started was opened (the second person's door into the Jam).
  // `openSong` is looked up in the wall's list, which a chat-link open reloads and refills several
  // times (the song is read by id, then the list arrives, then the frames), so it flips between
  // null and the song: the effect would fire for each. One note per song per pane, by id; the funnel
  // keeps one per person per song per day on top of that (`songId` is only the key, never stored).
  const openedByOther = openSong && viewerId && openSong.authorId !== viewerId ? openSong.id : null;
  const notedOpen = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (openedByOther && !notedOpen.current.has(openedByOther)) {
      notedOpen.current.add(openedByOther);
      trackJamFunnel("song_opened_by_other", { serverId: server.id, songId: openedByOther });
    }
  }, [openedByOther, server.id]);

  /**
   * A tile opens its song, and the tile's cover travels into the panel's (a
   * View Transition, where the browser has one and motion is welcome; the tile
   * and the panel's cover share a `view-transition-name`).
   */
  function openFromTile(songId: string, via: "card" | "play") {
    // The click or the keypress is the gesture a browser wants before it lets a page make
    // sound: unlock the audio right here, not later from an effect.
    unlockJamAudio();
    if (songId === openSongId) {
      // Already open. The round button plays or pauses it; the card has nothing left to do.
      if (via === "play") {
        setPlayNonce((before) => before + 1);
      }
      return;
    }
    const go = () => {
      setFreshTrackId(null);
      // The round play button is that song's own play tap: it opens the song and plays it. A tap on
      // the card is only opening it.
      setOpenAutoplay(via === "play");
      setOpenSongId(songId, stepRef.current === "song" ? "swap" : "push");
    };
    const doc = document as Document & { startViewTransition?: (update: () => void) => { finished: Promise<void> } };
    const still = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (typeof doc.startViewTransition !== "function" || still) {
      go();
      return;
    }
    const root = document.documentElement;
    root.dataset.jamTransition = "";
    try {
      const transition = doc.startViewTransition(() => flushSync(go));
      void transition.finished.finally(() => {
        delete root.dataset.jamTransition;
      });
    } catch {
      delete root.dataset.jamTransition;
      go();
    }
  }

  /** "Falta voz em In Bloom": the song opens behind, the studio over it, on that instrument. One click. */
  function answerCall(songId: string, instrument: JamInstrument, via?: JamFunnelSurface) {
    setFreshTrackId(null);
    setOpenSongId(songId);
    void loadJamDetail(channelId, songId);
    openStudio({ mode: "over", songId, instrument, chosen: true }, via);
  }

  const calls = useMemo(
    () =>
      songs
        .filter((song) => song.joinMode === "wanted" && songNeed(song).kind === "missing")
        .slice(0, 3)
        .map((song) => {
          const need = songNeed(song);
          return { song, instruments: need.kind === "missing" ? need.instruments : [] };
        }),
    [songs],
  );
  const people = useMemo(() => {
    const ids = new Set<string>();
    for (const song of songs) for (const one of song.contributors) ids.add(one.id);
    return ids.size;
  }, [songs]);

  // What the person said they play when they joined the beta list: the studio's first choice,
  // changeable there. "Só ouvir" and no answer leave the default (`preselectInstrument`).
  const played = useJamBetaInstruments();
  // The person's own songs on this wall, so the start sheet's pre-filled title is not a copy of one.
  const ownTitles = useMemo(
    () => (viewerId ? songs.filter((song) => song.authorId === viewerId).map((song) => song.title) : []),
    [songs, viewerId],
  );

  // Another part on a song the viewer started (a card on the wall, the start sheet's "continue" line, the
  // done screen after a part): the studio opens over THAT song, on an instrument it does not have yet.
  function addPartTo(song: JamSongSummary, via: JamFunnelSurface, instrumentsOnIt: readonly JamInstrument[] = song.instruments) {
    unlockJamAudio();
    answerCall(song.id, nextOwnInstrument(instrumentsOnIt, played), via);
  }
  const continueTarget = viewerId ? continuableSong(songs, viewerId) : null;
  function continueOwnSong(songId: string) {
    const song = songs.find((one) => one.id === songId);
    if (!song) {
      return;
    }
    trackJamFunnel("continue_prompt_clicked", { serverId: server.id, props: { surface: "start_sheet" } });
    takeJamStart(channelId);
    setStartOpen(false);
    addPartTo(song, "start_sheet");
  }
  // "Gravar outra parte" on the done screen. The part is on the song: land on it exactly as "Ver a música"
  // does, then open the studio over it as soon as the pane has the song and its parts (the reads that follow
  // a post). A wish that never finds them is dropped, and the person is left on the song, where the same
  // button is the dock.
  const [anotherPart, setAnotherPart] = useState<{ songId: string; trackId: string } | null>(null);
  const anotherSong = anotherPart ? (songs.find((song) => song.id === anotherPart.songId) ?? null) : null;
  const anotherDetail = anotherPart ? state.details[anotherPart.songId] : undefined;
  // Ready only once the song as it is AFTER the post is in the store: a song that was loaded before still
  // holds its old parts until the reads that follow the post land, and opening the studio on that would
  // leave the part just sent out of the band in the person's ear and could pick the instrument just recorded.
  const anotherPosted = anotherDetail?.tracks.find((one) => one.id === anotherPart?.trackId) ?? null;
  useEffect(() => {
    if (!anotherPart) {
      return;
    }
    const timer = setTimeout(() => setAnotherPart(null), 8000);
    return () => clearTimeout(timer);
  }, [anotherPart]);
  useEffect(() => {
    if (
      !anotherPart ||
      studio !== null ||
      step === "studio" ||
      openSongId !== anotherPart.songId ||
      !anotherSong ||
      !anotherDetail ||
      !anotherPosted
    ) {
      return;
    }
    setAnotherPart(null);
    // The instruments on the song are read from the parts themselves, which are what the check above waited for.
    addPartTo(anotherSong, "done_screen", [...new Set([...anotherSong.instruments, ...anotherDetail.tracks.map((one) => one.instrument)])]);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `addPartTo` is a fresh closure each render; this waits on the reads above
  }, [anotherPart, studio, step, openSongId, anotherSong, anotherDetail, anotherPosted]);

  function onStart(result: JamStartResult) {
    takeJamStart(channelId);
    setStartOpen(false);
    // A song asking for instruments (`wanted`) keeps the author off the ones they are asking
    // for, which is what `result.instrument` already guarantees; their own answer only
    // replaces it when it is not one of those.
    const asking = result.draft.joinMode === "wanted" ? result.draft.wantedInstruments : [];
    const instrument = preselectInstrument({
      played: played.filter((one) => !asking.includes(one as JamInstrument)),
      addable: JAM_INSTRUMENT_ORDER,
      fallback: result.instrument,
    });
    openStudio({ mode: "new", draft: result.draft, instrument });
  }

  const filterLabels: Record<JamWallFilter, string> = {
    all: t("jam.filter.all"),
    missing: t("jam.filter.missing"),
    ready: t("jam.filter.ready"),
  };

  const panelOpen = openSong !== null;
  // Somebody who already has a song on this wall is starting ANOTHER one: the button says it is a new song.
  const startsAnother = hasOwnSong(songs, viewerId);
  const recordButton = canCreate ? (
    <Button
      onClick={beginSong}
      className="h-11 gap-2 rounded-full px-5 text-sm font-bold max-sm:px-4"
      data-jam-new-song=""
    >
      <Mic className="h-4 w-4" aria-hidden />
      <span className={cn("max-sm:hidden", panelOpen && "lg:hidden")}>{t(startsAnother ? "jam.wall.recordNew" : "jam.wall.record")}</span>
      <span className={cn("sm:hidden", panelOpen && "lg:inline")}>{t(startsAnother ? "jam.wall.recordNewShort" : "jam.wall.recordShort")}</span>
    </Button>
  ) : null;

  const loading = state.status === "idle" || (state.status === "loading" && songs.length === 0);
  const failed = state.status === "error" && songs.length === 0;
  const empty = state.status === "ready" && songs.length === 0;

  return (
    <div
      className="relative flex min-h-0 min-w-0 flex-1 bg-surface-0"
      data-jam-pane={channelId}
      data-jam-uploads={config.uploads ? "on" : "off"}
    >
      <section className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label={t("jam.title")} inert={studio !== null}>
        {/* Two rows everywhere: the title with its tools and the one button, then
            the filters. An empty wall has nothing to filter and its own big
            button, so it shows neither. */}
        <header className="flex flex-col gap-2 border-b border-border px-3 pb-2.5 pt-2.5 sm:px-5">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              className="relative grid h-11 w-11 shrink-0 place-items-center rounded-[var(--radius-control)] hover:bg-surface-2 md:hidden"
              aria-label={navLabel}
              onClick={onOpenNav}
            >
              <OpenNavGlyph>
                <MenuIcon className="h-5 w-5" aria-hidden />
              </OpenNavGlyph>
              <OpenNavBadge />
            </button>
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <span
                aria-hidden
                className={cn(
                  "grid h-10 w-10 shrink-0 place-items-center rounded-[var(--radius-card)] text-on-inst shadow-[var(--shadow-2)]",
                  coverGradient(["guitar", "bass", "vocals"]),
                )}
              >
                <Music2 className="h-5 w-5" />
              </span>
              <div className="flex min-w-0 flex-col leading-tight">
                <h1 className="font-display text-2xl font-extrabold tracking-[-0.01em] text-text">{t("jam.title")}</h1>
                {songs.length > 0 && (
                  <p className="truncate text-[13px] font-semibold text-text-tertiary max-sm:hidden" data-jam-wall-count="">
                    {t("jam.wall.songCount", { count: songs.length, countLabel: songs.length })}
                    {people > 0 && ` · ${t("jam.wall.people", { count: people, countLabel: people })}`}
                  </p>
                )}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {publicMe.enabled && (
                <Tooltip label={t("jam.mine.door")}>
                  <button
                    type="button"
                    onClick={openMyJams}
                    aria-label={t("jam.mine.door")}
                    data-jam-mine-door=""
                    className="grid h-11 w-11 shrink-0 place-items-center rounded-[var(--radius-control)] text-text-secondary outline-none hover:bg-surface-2 hover:text-text focus-visible:ring-2 focus-visible:ring-focus-ring"
                  >
                    <ListMusic className="h-5 w-5" aria-hidden />
                  </button>
                </Tooltip>
              )}
              <Tooltip label={t("jam.wall.howItWorks")}>
                <button
                  type="button"
                  onClick={() => setHowToOpen(true)}
                  aria-label={t("jam.wall.howItWorks")}
                  data-jam-howto=""
                  className="grid h-11 w-11 shrink-0 place-items-center rounded-[var(--radius-control)] text-text-secondary outline-none hover:bg-surface-2 hover:text-text focus-visible:ring-2 focus-visible:ring-focus-ring"
                >
                  <CircleHelp className="h-5 w-5" aria-hidden />
                </button>
              </Tooltip>
              <div className={cn("flex items-center gap-1 max-sm:hidden", panelOpen && "lg:hidden")}>{headerActions}</div>
              {!empty && (
                <div className={cn("relative", panelOpen && "lg:hidden")}>
                  {recordButton}
                  <div className="absolute right-0 top-full z-30 mt-2">
                    <FeatureHint
                      id="jamWall"
                      enabled={wallHint && canCreate && songs.length > 0 && !panelOpen && studio === null}
                      title={t("jam.hint.wall.title")}
                      body={t("jam.hint.wall.body")}
                      hero={<JamHowToHero className="h-28 rounded-t-[inherit]" />}
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
          {!empty && !loading && (
            <RadioGroup<JamWallFilter>
              label={t("jam.filter.label")}
              variant="chips"
              size="md"
              value={filter}
              onValueChange={setFilter}
              options={FILTERS.map((value) => ({ value, label: filterLabels[value] }))}
              className="min-w-0"
            />
          )}
        </header>

        {songGone && (
          <p
            role="status"
            data-jam-song-gone=""
            className="mx-3 mt-3 flex items-center justify-between gap-3 rounded-[var(--radius-card)] bg-surface-1 px-3.5 py-3 text-sm text-text-secondary sm:mx-5"
          >
            {t("jam.wall.songGone")}
            <Button variant="ghost" size="sm" onClick={closeSong}>
              {t("jam.song.close")}
            </Button>
          </p>
        )}
        {songError && (
          <p
            role="alert"
            data-jam-song-error=""
            className="mx-3 mt-3 flex items-center justify-between gap-3 rounded-[var(--radius-card)] bg-danger-soft px-3.5 py-3 text-sm text-on-danger-soft sm:mx-5"
          >
            {t("jam.wall.songError")}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setSongError(false);
                setSongTry((before) => before + 1);
              }}
            >
              {t("jam.wall.retry")}
            </Button>
          </p>
        )}
        {config.loaded && !config.enabled && (
          <p
            role="status"
            data-jam-paused=""
            className="mx-3 mt-3 flex items-center gap-2.5 rounded-[var(--radius-card)] bg-surface-1 px-3.5 py-3 text-sm text-text-secondary sm:mx-5"
          >
            <CirclePause className="h-4 w-4 shrink-0" aria-hidden />
            {t("jam.wall.paused")}
          </p>
        )}
        <JamPublicWaitingStrip />
        {config.loaded && config.enabled && !config.uploads && (
          <p role="status" className="mx-3 mt-3 rounded-[var(--radius-card)] bg-warning-soft px-3.5 py-3 text-sm text-on-warning-soft sm:mx-5">
            {t("jam.wall.uploadsOff")}
          </p>
        )}

        <div className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-4 sm:px-5" data-jam-wall="">
          <p className="sr-only" role="status" aria-live="polite">
            {announcement}
          </p>
          {deletedTitle !== null && (
            <div className="pointer-events-none sticky top-0 z-30 -mb-px flex h-0 justify-center overflow-visible">
              <p
                role="status"
                data-jam-song-deleted-notice=""
                className="pointer-events-auto flex max-w-[min(32rem,100%)] animate-toast-in items-center gap-2.5 rounded-full bg-surface-3 py-1.5 pl-3.5 pr-1.5 text-sm font-semibold text-text shadow-[var(--shadow-2)]"
              >
                <Trash2 className="h-4 w-4 shrink-0 text-text-secondary" aria-hidden />
                <span className="min-w-0 truncate">{t("jam.wall.songDeleted", { title: isolate(deletedTitle) })}</span>
                <button
                  type="button"
                  onClick={() => setDeletedTitle(null)}
                  aria-label={t("jam.song.close")}
                  className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-text-secondary outline-none hover:bg-surface-2 hover:text-text focus-visible:ring-2 focus-visible:ring-focus-ring pointer-coarse:h-11 pointer-coarse:w-11"
                >
                  <X className="h-4 w-4" aria-hidden />
                </button>
              </p>
            </div>
          )}
          <div ref={wallRef} className="mx-auto w-full max-w-[1720px]">

          {loading && (
            <ul
              aria-busy="true"
              aria-label={t("jam.wall.loading")}
              style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
              className="grid gap-3 sm:gap-4"
            >
              {Array.from({ length: columns * 2 }, (_, one) => (
                <li
                  key={one}
                  className="aspect-[4/5] rounded-[var(--radius-panel)] bg-surface-2 motion-safe:animate-pulse"
                />
              ))}
            </ul>
          )}

          {failed && (
            <div role="alert" className="grid min-h-[40vh] place-items-center text-center">
              <div className="flex max-w-xs flex-col items-center gap-3">
                <p className="text-sm text-text-secondary">{t("jam.wall.loadError")}</p>
                <Button variant="secondary" className="gap-2" onClick={() => void loadJamChannel(channelId, { force: true })}>
                  <RefreshCw className="h-4 w-4" aria-hidden />
                  {t("jam.wall.retry")}
                </Button>
              </div>
            </div>
          )}

          {empty && (
            <JamEmptyWall
              canCreate={canCreate}
              onRecord={() => {
                trackJamFunnel("empty_state_start_clicked", { serverId: server.id });
                beginSong();
              }}
            />
          )}

          {SHOW_CALLS_STRIP && !loading && !failed && !empty && canCreate && calls.length > 0 && filter !== "ready" && (
            <section aria-labelledby="jam-calls-title" className="mb-5 rounded-[var(--radius-panel)] bg-surface-1/60 px-3 pb-3 pt-2.5 ring-1 ring-inset ring-border" data-jam-calls="">
              <h2 id="jam-calls-title" className="mb-2 flex items-center gap-2 font-display text-base font-extrabold text-text">
                <span aria-hidden className="relative flex h-2.5 w-2.5">
                  <span className="jam-call-ping absolute inset-0 rounded-full bg-accent" />
                  <span className="relative h-2.5 w-2.5 rounded-full bg-accent" />
                </span>
                {t("jam.calls.title")}
              </h2>
              <ul className="flex gap-2 overflow-x-auto pb-0.5 [scrollbar-width:none]">
                {calls.flatMap(({ song, instruments }) =>
                  instruments.slice(0, 1).map((instrument) => (
                    <li key={`${song.id}-${instrument}`} className="shrink-0">
                      <JamCallCard song={song} instrument={instrument} onAnswer={() => answerCall(song.id, instrument)} />
                    </li>
                  )),
                )}
              </ul>
            </section>
          )}

          {!loading && !failed && !empty &&
            sections.map((section) => (
              <section key={section.id} aria-label={t("jam.wall.songs")}>
                {titledSections && (
                  <h2 data-jam-section-title="" className="mb-2.5 font-display text-lg font-extrabold text-text">
                    {t("jam.public.shelf.ownTitle")}
                  </h2>
                )}
                {shown.length === 0 ? (
                  <p className="grid min-h-[30vh] place-items-center text-center text-sm text-text-secondary">
                    {t("jam.wall.emptyFilter")}
                  </p>
                ) : (
                  <ul
                    data-jam-grid=""
                    data-jam-columns={columns}
                    style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
                    className="grid gap-3 [grid-auto-flow:dense] sm:gap-4"
                  >
                    {plan.flatMap((tile, index) => [
                      <JamTile
                        key={tile.song.id}
                        song={tile.song}
                        size={tile.size}
                        detail={state.details[tile.song.id]}
                        index={index}
                        entrance={entrance}
                        fresh={freshSongs.has(tile.song.id)}
                        selected={tile.song.id === openSongId}
                        playing={(tile.song.id === openSongId && openPlaying) || tile.song.id === chatSongPlaying}
                        onNear={() => loadJamDetailLazy(channelId, tile.song.id)}
                        onOpen={() => openFromTile(tile.song.id, "card")}
                        onPlay={() => openFromTile(tile.song.id, "play")}
                        compact={compact}
                        onAddPart={canCreate && isOwnSinglePartSong(tile.song, viewerId) ? () => addPartTo(tile.song, "wall_card") : undefined}
                      />,
                      // The invitation sits right after the first card, where it is seen, not at the very end
                      ...(hasInvite && index === 0
                        ? [<JamInviteTile key="invite" index={1} entrance={entrance} onRecord={beginSong} compact={compact} another={startsAnother} />]
                        : []),
                    ])}
                  </ul>
                )}
                {state.nextCursor && (
                  <div className="mt-4 flex justify-center">
                    <Button variant="secondary" onClick={() => void loadMoreJamSongs(channelId)}>
                      {t("jam.wall.more")}
                    </Button>
                  </div>
                )}
              </section>
            ))}
          {!loading && !failed && <JamPublicShelf songs={publicShelf} titled={titledSections} />}
          </div>
        </div>
      </section>

      {openSong && (
        <div
          className="jam-panel-in absolute inset-0 z-20 bg-surface-1 max-sm:fixed max-sm:z-40 lg:static lg:z-auto lg:w-[min(50rem,62%)] lg:shrink-0 lg:border-l lg:border-border"
          data-jam-song-panel=""
          inert={studio !== null}
        >
          <JamSongPanel
            key={openSong.id}
            channelId={channelId}
            song={openSong}
            detail={openDetail}
            viewerId={viewerId}
            // The flag only: recording is gated by what the server says this viewer may
            // ADD (`viewer.addableInstruments`, which already needs SEND_MESSAGES), so a
            // song author or moderator without it still manages the mix and their takes.
            enabled={config.enabled}
            uploads={config.uploads}
            freshTrackId={freshTrackId}
            autoplay={openAutoplay}
            playNonce={playNonce}
            originName={server.name}
            onRecord={(instrument, chosen) => openStudio({ mode: "over", songId: openSong.id, instrument, chosen }, "song_view")}
            onRetake={(instrument) => openStudio({ mode: "over", songId: openSong.id, instrument, chosen: true }, "retake")}
            onPlayingChange={setOpenPlaying}
            onClose={() => {
              setOpenPlaying(false);
              closeSong();
            }}
          />
        </div>
      )}

      {studio && (
        <JamStudio
          channelId={channelId}
          song={studio.mode === "over" ? studioSong : null}
          tracks={studio.mode === "over" ? (studioDetail?.tracks ?? []) : []}
          draft={studio.mode === "new" ? studio.draft : null}
          viewerId={viewerId}
          canSwitchMix={studioDetail ? studioDetail.viewer.isAuthor || studioDetail.viewer.canModerate : false}
          songDeleted={studioSongDeleted}
          addable={
            studio.mode === "over"
              ? (studioDetail?.viewer.addableInstruments ?? [studio.instrument])
              : JAM_INSTRUMENT_ORDER
          }
          initialInstrument={
            studio.mode === "over" && !studio.chosen && studioSong && studioDetail
              ? preselectInstrument({
                  played,
                  addable: studioDetail.viewer.addableInstruments,
                  fallback:
                    pickInstrument(studioSong, studioDetail.viewer.addableInstruments, []) ?? studio.instrument,
                  needed: missingOf(studioSong),
                })
              : studio.instrument
          }
          serverId={server.id}
          onClose={() => closeStudio()}
          onLeaveToWall={() => closeStudio({ toWall: true })}
          leaveTick={leaveTick}
          onStay={stayInStudio}
          onPosted={landOnPosted}
          onRecordAnother={(posted) => {
            landOnPosted(posted);
            setAnotherPart({ songId: posted.songId, trackId: posted.trackId });
          }}
        />
      )}

      <JamStartSheet
        open={startOpen}
        onClose={() => {
          takeJamStart(channelId);
          setStartOpen(false);
        }}
        onStart={onStart}
        publicOffer={publicOffer}
        serverId={server.id}
        viewerId={viewerId}
        viewerName={viewerName}
        ownTitles={ownTitles}
        continueSong={continueTarget ? { id: continueTarget.id, title: continueTarget.title } : null}
        onContinue={continueOwnSong}
      />
      <JamHowToDialog open={howToOpen} onClose={() => setHowToOpen(false)} />
    </div>
  );
}

/**
 * "Falta voz em In Bloom": a song asking for an instrument, as a card in that
 * instrument's colour. One click opens the studio on it, the song already
 * loaded behind.
 */
function JamCallCard({
  song,
  instrument,
  onAnswer,
}: {
  song: JamSongSummary;
  instrument: JamInstrument;
  onAnswer: () => void;
}) {
  const { t } = useTranslation();
  const look = JAM_INSTRUMENT_LOOK[instrument];
  const Icon = look.icon;
  return (
    <button
      type="button"
      onClick={onAnswer}
      data-jam-call={`${song.id}:${instrument}`}
      className={cn(
        "group flex h-[3.75rem] w-[15rem] cursor-pointer items-center gap-3 rounded-[var(--radius-panel)] bg-surface-2 p-2 pr-3 text-left outline-none ring-1 ring-inset ring-border",
        "transition-[transform,box-shadow,background-color] duration-[var(--duration-base)] ease-[var(--ease-standard)] hover:bg-surface-2 motion-safe:hover:-translate-y-0.5 hover:shadow-[var(--shadow-2)] active:scale-[0.98]",
        "focus-visible:ring-2 focus-visible:ring-focus-ring",
      )}
    >
      <span className={cn("relative grid h-11 w-11 shrink-0 place-items-center rounded-[var(--radius-card)]", look.fill)}>
        <Icon className="h-5 w-5" aria-hidden />
        <span className="absolute -right-1 -top-1 grid h-5 w-5 place-items-center rounded-full bg-surface-1 ring-2 ring-surface-1">
          <Plus className={cn("h-3.5 w-3.5", look.ink)} strokeWidth={3} aria-hidden />
        </span>
      </span>
      <span className="flex min-w-0 flex-1 flex-col leading-tight">
        <span className={cn("truncate text-sm font-extrabold first-letter:uppercase", look.ink)}>{t(look.missingKey as MessageKey)}</span>
        <span className="truncate text-[13px] font-semibold text-text-secondary">{t("jam.calls.in", { title: isolate(song.title) })}</span>
      </span>
      <Mic
        className="h-4 w-4 shrink-0 text-text-tertiary transition-[color,transform] duration-[var(--duration-base)] group-hover:text-accent motion-safe:group-hover:scale-110"
        aria-hidden
      />
    </button>
  );
}
