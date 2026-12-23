import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { AppPane, type AppPaneHandle } from "@/components/apps/app-pane";
import { AppSessionStrip, type StripShareState } from "@/components/apps/app-session-strip";
import { useAppsConfig } from "@/hooks/use-apps-config";
import { useMdUp } from "@/hooks/use-md-up";
import { useNow } from "@/hooks/use-now";
import { endAppSessionRequest } from "@/lib/apps/api";
import {
  liveAppSession,
  registerAppPaneFocuser,
  requestAppJoin,
  useAppSessions,
  type EndedAppSession,
  subscribeAppOpen,
  takeAppOpen,
} from "@/lib/apps/app-sessions-store";
import type { CardPerson } from "@/lib/apps/card-model";
import type { AppFrameStatus } from "@/lib/apps/frame-controller";
import { openPaneCapture, supportsRegionCapture } from "@/lib/apps/pane-share";
import { ShareAudioRelay } from "@/lib/apps/share-audio";
import { appSessionWire } from "@/lib/apps/session-wire-instance";
import { takeHostRequest } from "@/lib/apps/strip-api";
import { buildEndedStrip, buildLiveStrip } from "@/lib/apps/strip-model";
import type { AppUserDirectory } from "@/lib/apps/types";
import { isDesktopApp } from "@/lib/desktop";
import { useTranslation } from "@/lib/i18n";
import { useRedesign } from "@/lib/redesign";
import { resolveAvatarUrl } from "@/lib/avatar";
import { cn } from "@/lib/utils";
import {
  AppColumnContext,
  INACTIVE_APP_COLUMN,
  registerAppChatToggler,
  type AppColumnState,
} from "@/components/apps/app-column";
import { AppColumnDivider } from "@/components/apps/app-column-divider";
import {
  APP_COLUMN_MIN_PX,
  APP_COLUMN_SIDE_MIN_BODY_PX,
  appColumnTightWidth,
  appColumnLayout,
  appColumnWidth,
  advanceUnread,
  FRESH_TRACKER,
  NO_UNREAD,
  readAppChatHidden,
  readAppColumnWidth,
  writeAppChatHidden,
  writeAppColumnWidth,
  type AppCallShape,
  type UnreadTracker,
  type UnreadMessage,
} from "@/lib/apps/app-chat-visibility";

/**
 * Everything an open channel needs when an app is running in it: the strip
 * above, the app in the conversation's place and the chat in a 300 px column
 * (mock 03). With no session it draws NOTHING of its own and costs no request:
 * `children` (the call surface and the transcript) sit in the same place in the
 * same tree whether or not an app is up, so a layout change never unmounts what
 * is inside them (the call stage keeps its `<video>` bindings, pitfall about
 * `CallSplit`'s DOM order).
 *
 * The strip is for everybody who can see the session (D13), seated or not; the
 * pane is for the seated. A person who leaves, or who comes back to the channel
 * later, still has the strip, with Entrar.
 *
 * THE FRAME DOES NOT SURVIVE LEAVING THE CHANNEL. The pane is mounted here, so
 * going to another channel unmounts it and releases the seat (`leave`); coming
 * back finds the strip and Entrar. Keeping the frame alive across channels
 * would need the watch stage's dock; that is a later change, not this one.
 */

export interface AppSessionPeople {
  displayName?: string | null;
  username?: string | null;
  avatarUrl?: string | null;
}

/** What the layout needs from the call this channel may have. */
export interface AppSessionVoice {
  /** Connected to THIS channel's call. */
  inCall: boolean;
  /**
   * What this channel's call stage draws: a card (`compact`) or pictures.
   * Decides where the call goes when the chat is put away. Absent reads as
   * `compact` while in the call.
   */
  callShape?: AppCallShape;
  /** Join this channel's call (a voice channel); absent where there is none. */
  joinCall?: () => void;
  /** This account is sharing a screen in that call right now. */
  sharing: boolean;
  /** Other people in the call, to say who the share reaches. */
  others: number;
  /** Publish `stream` (or open the usual picker steered at a tab when absent). Resolves to whether it is out. */
  startShare(stream?: MediaStream, extras?: { appAudio?: MediaStreamTrack }): Promise<boolean>;
  stopShare(): void;
}

export interface AppSessionLayoutProps {
  serverId: string | null;
  channelId: string | null;
  channelType: string;
  viewerId: string | null;
  /** MANAGE_CHANNELS here, or an instance moderator. */
  canModerate: boolean;
  /** The roster, for names and pictures. */
  people: ReadonlyMap<string, AppSessionPeople>;
  voice: AppSessionVoice;
  /**
   * This channel's messages and who is reading, for the unread mark on the
   * chat toggle while the chat is put away.
   */
  chat?: { messages: readonly UnreadMessage[]; username: string | null };
  /** The chat toggle's keyboard shortcut as printed ("Ctrl + Shift + ."). */
  chatShortcut?: string | null;
  /** The app is on screen (or stops being): the page header stays up then. */
  onPaneChange?: (visible: boolean) => void;
  children: ReactNode;
}


/**
 * The share of the body a call's pictures may take when they sit under the app
 * with the chat away: the app is what the person made room for.
 */
export const APP_BELOW_STAGE_MAX_SHARE = 0.4;

/** An element's size, kept in step by a ResizeObserver; 0 until measured. */
function useElementSize(ref: RefObject<HTMLElement | null>): { width: number; height: number } {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return undefined;
    const read = () =>
      setSize((previous) => {
        const width = Math.round(element.clientWidth);
        const height = Math.round(element.clientHeight);
        return previous.width === width && previous.height === height ? previous : { width, height };
      });
    read();
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

/** How long an ended strip stays before it collapses by itself (mock 03). */
export const ENDED_STRIP_MS = 8_000;
/**
 * How recent an end must be to be drawn at all. Longer than the strip's own
 * life, so the collapse (which starts at `ENDED_STRIP_MS`) is what takes it
 * away and not this rule cutting it off a frame early.
 */
const ENDED_FRESH_MS = ENDED_STRIP_MS + 1_000;

function endedHere(
  ended: ReadonlyMap<string, EndedAppSession>,
  channelId: string | null,
  now: number = Date.now(),
): EndedAppSession | undefined {
  if (!channelId) return undefined;
  let found: EndedAppSession | undefined;
  for (const one of ended.values()) {
    // Only a session whose end THIS tab was told about (a participant gets the
    // reason): somebody who was never in it has no strip to close.
    if (one.channelId !== channelId || one.reason === null) continue;
    if (now - one.endedAt > ENDED_FRESH_MS) continue;
    if (!found || one.endedAt > found.endedAt) found = one;
  }
  return found;
}

export function AppSessionLayout(props: AppSessionLayoutProps) {
  const {
    serverId,
    channelId,
    channelType,
    viewerId,
    canModerate,
    people,
    voice,
    chat,
    chatShortcut,
    onPaneChange,
    children,
  } = props;
  const { locale, t } = useTranslation();
  const config = useAppsConfig(serverId);
  const md = useMdUp();
  const live = useAppSessions((state) => liveAppSession(state, channelId));
  const endedMap = useAppSessions((state) => state.ended);
  const online = useAppSessions((state) => state.online);
  const offlineSince = useAppSessions((state) => state.offlineSince);

  const enabled = config.enabled && channelId !== null;
  const now = useNow(enabled && (live?.handoff || !online) ? 1000 : enabled && live ? 15_000 : null);

  const [leftAt, setLeftAt] = useState<{ sessionId: string; at: number } | null>(null);
  const [dismissedEnded, setDismissedEnded] = useState<string | null>(null);
  const [collapseEnded, setCollapseEnded] = useState<string | null>(null);
  const [busy, setBusy] = useState<{ join: boolean; takeHost: boolean }>({
    join: false,
    takeHost: false,
  });
  const [error, setError] = useState<string | null>(null);
  const [sharePending, setSharePending] = useState(false);
  /** The session whose frame failed: its pane stays up with the error (see `keepFailedPane`). */
  const [failedPane, setFailedPane] = useState<string | null>(null);
  const paneRef = useRef<AppPaneHandle>(null);
  const joinedAs = useRef<{ sessionId: string; spectator: boolean } | null>(null);
  const ownedShare = useRef(false);
  const shareWholeTab = useRef(false);
  /**
   * The app's own sound for a share of its pane: the frame hands it over (`share.audio`) and it rides with the share
   * as its sound. The tab's sound is not used: it holds the call's voices.
   */
  const shareAudio = useRef<ShareAudioRelay | null>(null);
  if (!shareAudio.current) shareAudio.current = new ShareAudioRelay();
  useEffect(() => () => shareAudio.current?.end(), []);
  /** The strip is saying the share goes out without the game's sound: it is taken down with that share. */
  const soundNotice = useRef(false);
  // the audio that carries the game's sound stopped mid-share and the browser would not start it again: it is silent
  useEffect(
    () =>
      shareAudio.current!.onLost(() => {
        soundNotice.current = true;
        setError(t("apps.strip.shareNoGameSound"));
      }),
    [t],
  );

  const person = useCallback(
    (userId: string): CardPerson | undefined => {
      const known = people.get(userId);
      if (!known) return undefined;
      return {
        userId,
        displayName: known.displayName || known.username || "?",
        avatarUrl: known.avatarUrl ?? null,
      };
    },
    [people],
  );

  const app = useMemo(
    () => config.apps.find((one) => one.id === live?.appId),
    [config.apps, live?.appId],
  );

  const leftLocally = leftAt !== null && live?.id === leftAt.sessionId;
  // Once the server's summary no longer lists this person, "left" has landed.
  useEffect(() => {
    if (leftAt && live && live.id === leftAt.sessionId) {
      const seated = viewerId !== null && live.participants.some((one) => one.userId === viewerId);
      if (!seated) setLeftAt(null);
    } else if (leftAt && (!live || live.id !== leftAt.sessionId)) {
      setLeftAt(null);
    }
  }, [leftAt, live, viewerId]);

  const endedRecord = enabled ? endedHere(endedMap, channelId) : undefined;

  const input = {
    live,
    app,
    viewerId,
    person,
    online,
    offlineSince,
    now,
    locale,
    canModerate,
    channelType,
    phone: !md,
    leftLocally,
  };
  const liveModel = enabled ? buildLiveStrip(input) : null;
  const endedModel =
    enabled && !liveModel && endedRecord && endedRecord.sessionId !== dismissedEnded
      ? buildEndedStrip({ ...input, ended: endedRecord, app: config.apps.find((one) => one.id === endedRecord.appId) })
      : null;
  const model = liveModel ?? endedModel;

  // The ended strip collapses on its own after 8 s, never moving focus.
  const endedId = endedModel?.sessionId ?? null;
  const endedAt = endedRecord?.endedAt ?? null;
  useEffect(() => {
    if (endedId === null) {
      setCollapseEnded(null);
      return undefined;
    }
    const age = endedAt === null ? 0 : Date.now() - endedAt;
    const wait = Math.max(0, ENDED_STRIP_MS - age);
    const collapse = window.setTimeout(() => setCollapseEnded(endedId), wait);
    const drop = window.setTimeout(() => setDismissedEnded(endedId), wait + 200);
    return () => {
      window.clearTimeout(collapse);
      window.clearTimeout(drop);
    };
  }, [endedId, endedAt]);

  // A session that ends while focus is inside the pane moves focus to Fechar,
  // because the frame (and the focus with it) is about to disappear.
  const focusInPane = useRef(false);
  const wasPaneShown = useRef(false);
  const paneShown = liveModel?.showPane === true;
  useEffect(() => {
    if (wasPaneShown.current && !paneShown && endedModel && focusInPane.current) {
      focusInPane.current = false;
      requestAnimationFrame(() => {
        document
          .querySelector<HTMLElement>(
            '[data-testid="app-session-strip"][data-state="ended"] button',
          )
          ?.focus();
      });
    }
    wasPaneShown.current = paneShown;
  }, [paneShown, endedModel]);

  useEffect(() => {
    const track = () => {
      const element = paneRef.current?.element();
      focusInPane.current = Boolean(
        element && document.activeElement && element.contains(document.activeElement),
      );
    };
    document.addEventListener("focusin", track);
    document.addEventListener("focusout", track);
    return () => {
      document.removeEventListener("focusin", track);
      document.removeEventListener("focusout", track);
    };
  }, []);

  // "Voltar pro app" on the card, and the strip's skip link.
  useEffect(() => {
    if (!live) return undefined;
    return registerAppPaneFocuser((sessionId) => {
      if (sessionId === live.id) paneRef.current?.focus();
    });
  }, [live]);

  // The row under this channel in the sidebar was pressed: the channel is up now,
  // so do what the strip's own button would. The join sheet is registered by
  // `AppJoinHost`, mounted before this, so the first join still asks.
  const enterRef = useRef(liveModel?.actions.enter ?? null);
  enterRef.current = liveModel?.actions.enter ?? null;
  const liveId = enabled ? (live?.id ?? null) : null;
  useEffect(() => {
    if (!channelId || !liveId) return undefined;
    const take = () => {
      if (!takeAppOpen(channelId, liveId)) return;
      const enter = enterRef.current;
      if (enter) requestAppJoin(liveId, { asSpectator: enter === "watch" });
      else requestAnimationFrame(() => paneRef.current?.focus());
    };
    take();
    return subscribeAppOpen(take);
  }, [channelId, liveId]);

  const sessionId = live?.id ?? null;
  const transport = useMemo(
    () =>
      sessionId
        ? appSessionWire.transportFor(sessionId, async () => {
            await endAppSessionRequest(sessionId);
          })
        : null,
    [sessionId],
  );

  const users: AppUserDirectory = useMemo(
    () => ({
      resolve: (userId: string) => {
        const known = people.get(userId);
        if (!known) return null;
        return {
          displayName: known.displayName || known.username || "?",
          avatarUrl: resolveAvatarUrl(known.avatarUrl ?? null),
        };
      },
    }),
    [people],
  );

  // ---- share -------------------------------------------------------------

  const shareOn = ownedShare.current && voice.sharing;
  useEffect(() => {
    if (!voice.sharing) {
      ownedShare.current = false;
      shareAudio.current?.end();
      // the "no sound of the game" line belongs to the share it was said about
      if (soundNotice.current) {
        soundNotice.current = false;
        setError(null);
      }
    }
  }, [voice.sharing]);

  // The share belongs to the session: leaving or losing the pane ends it.
  useEffect(() => {
    if (!paneShown && ownedShare.current) {
      ownedShare.current = false;
      voice.stopShare();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paneShown]);

  const setShare = useCallback(
    async (on: boolean): Promise<boolean> => {
      if (!on) {
        // Only this pane's own share is ours to stop: the app asks "stop" once at start as a probe (src/share.ts of
        // Locadora), and that must never end a screen the person is sharing for some other reason.
        if (ownedShare.current) {
          ownedShare.current = false;
          voice.stopShare();
          shareAudio.current?.end();
        }
        return false;
      }
      // already sharing this pane: asking again changes nothing (the app's pill and the strip's switch can disagree
      // for a moment, and the answer is the truth)
      if (ownedShare.current && voice.sharing) return true;
      // not in this channel's call, or already sharing a different screen: no share starts, and the strip says why
      if (!voice.inCall || voice.sharing || sharePending) return false;
      setSharePending(true);
      setError(null);
      try {
        let started: boolean;
        const element = paneRef.current?.element() ?? null;
        // The app is asked for its sound now (a null track: this browser cannot play it into a share, and the share
        // goes out as a picture only, as it always could).
        const relay = shareAudio.current!;
        const appAudio = await relay.begin();
        let withSound = appAudio !== null;
        if (!isDesktopApp() && element && supportsRegionCapture()) {
          const capture = await openPaneCapture(element);
          shareWholeTab.current = !capture.cropped;
          // The sound is the pane's, so it goes only with a picture that IS the pane: the person who picked some
          // other surface in the picker is sharing something this app's sound does not belong to.
          if (!capture.cropped) {
            relay.end();
            withSound = false;
          }
          started = await voice.startShare(capture.stream, withSound && appAudio ? { appAudio } : undefined);
          if (!started) {
            for (const track of capture.stream.getTracks()) track.stop();
          }
        } else {
          shareWholeTab.current = true;
          started = await voice.startShare(undefined, appAudio ? { appAudio } : undefined);
        }
        ownedShare.current = started;
        if (!started) {
          relay.end();
        } else if (!withSound) {
          // said, not silent: the people watching will hear nothing of the game, and the sharer should know before
          // they ask why
          soundNotice.current = true;
          setError(t("apps.strip.shareNoGameSound"));
        }
        return started;
      } catch {
        // the person cancelled the picker, or the browser refused
        shareAudio.current?.end();
        return false;
      } finally {
        setSharePending(false);
      }
    },
    [voice, sharePending, t],
  );

  // "Entrar na call" from the strip: busy until the seat lands (or 8 s pass).
  const [joiningCall, setJoiningCall] = useState(false);
  useEffect(() => {
    if (!joiningCall) return undefined;
    if (voice.inCall) {
      setJoiningCall(false);
      return undefined;
    }
    const timer = window.setTimeout(() => setJoiningCall(false), 8_000);
    return () => window.clearTimeout(timer);
  }, [joiningCall, voice.inCall]);
  const joinCall = voice.joinCall;
  const onJoinCall = useMemo(
    () =>
      joinCall
        ? () => {
            setJoiningCall(true);
            joinCall();
          }
        : undefined,
    [joinCall],
  );

  const share: StripShareState | undefined = liveModel?.actions.share
    ? {
        visible: true,
        on: shareOn,
        pending: sharePending,
        needsCall: !voice.inCall,
        otherShare: voice.inCall && voice.sharing && !shareOn,
        viewers: voice.others,
        wholeTab: !supportsRegionCapture() || isDesktopApp(),
      }
    : undefined;
  const stripJoinCall =
    onJoinCall && !voice.inCall ? { onJoin: onJoinCall, joining: joiningCall } : undefined;

  // ---- actions -----------------------------------------------------------

  const onLeave = useCallback(() => {
    if (!sessionId) return;
    setFailedPane(null);
    setLeftAt({ sessionId, at: Date.now() });
    // With the pane up, taking it down releases the seat (the frame's unmount
    // sends `app-leave`); without it (a seat the server still lists after the
    // 90 s) nothing else would.
    if (!liveModel?.showPane) appSessionWire.sendLeave(sessionId);
  }, [sessionId, liveModel?.showPane]);

  const onEnd = useCallback(() => {
    if (!sessionId) return;
    setError(null);
    void endAppSessionRequest(sessionId).catch(() => setError(t("apps.strip.endFailed")));
  }, [sessionId, t]);

  const onJoin = useCallback(
    (options: { asSpectator: boolean }) => {
      if (!sessionId) return;
      setBusy((current) => ({ ...current, join: true }));
      requestAppJoin(sessionId, options);
      window.setTimeout(() => setBusy((current) => ({ ...current, join: false })), 1200);
    },
    [sessionId],
  );

  const onTakeHost = useCallback(() => {
    if (!sessionId) return;
    setBusy((current) => ({ ...current, takeHost: true }));
    setError(null);
    takeHostRequest(sessionId)
      .catch(() => setError(t("apps.strip.takeFailed")))
      .finally(() => setBusy((current) => ({ ...current, takeHost: false })));
  }, [sessionId, t]);

  // A frame that failed (its entry is a 404, it never said hello, it navigated itself) is removed and gives its
  // seat back, and the pane is drawn only for a seated person: without this the pane's error and its Tentar de novo
  // would flash and vanish, leaving the person at Entrar with no word of why. So the failed pane stays, for this
  // session, until a frame comes up (ready), the person leaves, or the session is gone. Tentar de novo mounts a new
  // frame, which takes the seat again.
  const keepFailedPane = failedPane !== null && failedPane === sessionId && liveModel !== null;
  const onPaneStatus = useCallback(
    (status: AppFrameStatus) => {
      if (status.kind === "error" && sessionId) setFailedPane(sessionId);
      else if (status.kind === "ready" || status.kind === "ended") setFailedPane(null);
    },
    [sessionId],
  );
  const paneVisible = Boolean((liveModel?.showPane || keepFailedPane) && app && transport);
  // How this seat was taken, fixed when the pane first shows for a session: a
  // handoff changes what the strip says, never what the person is.
  if (paneVisible && sessionId && joinedAs.current?.sessionId !== sessionId) {
    joinedAs.current = { sessionId, spectator: liveModel?.spectating === true };
  } else if (!paneVisible && joinedAs.current) {
    joinedAs.current = null;
  }
  const chatBeside = paneVisible && md;
  const chatBelow = paneVisible && !md;

  // ---- the chat beside the app (app_pane_layout_v2) -----------------------

  // `false` is the only answer that turns it off: an API from before the flag
  // sends nothing, and the new layout is the default.
  const v2 = config.paneLayoutV2 !== false;
  const redesign = useRedesign();
  const [chatHiddenChoice, setChatHiddenState] = useState(() => readAppChatHidden(!md));
  /** The chat was brought into a narrow window: only for this visit. */
  const [narrowChatOpen, setNarrowChatOpen] = useState(false);
  const columnRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const { width: bodyWidth, height: bodyHeight } = useElementSize(bodyRef);
  const columnId = `app-chat-column-${channelId ?? "none"}`;
  const narrowBody = md && bodyWidth > 0 && bodyWidth < APP_COLUMN_SIDE_MIN_BODY_PX;
  const tightWidth = redesign && md ? appColumnTightWidth(bodyWidth) : null;
  // See `appColumnTightWidth`: the choice made in a wide window (the chat
  // shown) is not a choice to cover the app in a narrow one.
  const narrowRule = redesign && narrowBody;
  const chatHidden = narrowRule ? !narrowChatOpen : chatHiddenChoice;
  const narrowRuleRef = useRef(narrowRule);
  narrowRuleRef.current = narrowRule;
  const layout = appColumnLayout({
    paneVisible: v2 && paneVisible,
    // A desktop body too narrow for the app's minimum beside the column's
    // (480 + 360) shows the chat as a drawer over the app's right edge, rather
    // than squeezing both into a stack. Zero is "not measured yet", which keeps
    // the side column.
    md,
    narrow: narrowBody && tightWidth === null,
    chatHidden,
    inCall: voice.inCall,
    callShape: voice.inCall ? (voice.callShape ?? "compact") : "none",
  });
  const appColumnOn = v2 && paneVisible;

  // The column's width beside the app: a share of the body until dragged, the
  // drag kept per device (`appColumnWidth`).
  const [storedWidth, setStoredWidth] = useState<number | null>(() => readAppColumnWidth());
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const besideApp = layout.column === "side" || layout.column === "stage";
  const columnWidth = tightWidth ?? appColumnWidth(bodyWidth, dragWidth ?? storedWidth);
  const commitWidth = useCallback((width: number | null) => {
    setDragWidth(null);
    setStoredWidth(width);
    writeAppColumnWidth(width);
  }, []);

  const setChatHidden = useCallback(
    (hidden: boolean, via: "toggle" | "shortcut" | "header") => {
      const column = columnRef.current;
      const chatPart = column?.querySelector<HTMLElement>("[data-call-split-chat]") ?? column;
      const focusInChat = Boolean(
        chatPart && document.activeElement && chatPart.contains(document.activeElement),
      );
      if (narrowRuleRef.current) {
        setNarrowChatOpen(!hidden);
      } else {
        setChatHiddenState(hidden);
        writeAppChatHidden(hidden);
      }
      requestAnimationFrame(() => {
        if (hidden && (focusInChat || via === "header")) {
          // What was focused is about to be display:none; the toggle that brings
          // it back is the sensible place to land.
          document.querySelector<HTMLElement>("[data-app-chat-toggle]")?.focus();
        } else if (!hidden && via === "shortcut") {
          columnRef.current
            ?.querySelector<HTMLElement>("[data-call-split-chat] textarea, [data-call-split-chat] [contenteditable='true']")
            ?.focus();
        }
      });
    },
    [],
  );

  const chatHiddenRef = useRef(chatHidden);
  chatHiddenRef.current = chatHidden;
  useEffect(() => {
    if (!appColumnOn) return undefined;
    return registerAppChatToggler(() => setChatHidden(!chatHiddenRef.current, "shortcut"));
  }, [appColumnOn, setChatHidden]);

  // The newest message when the chat went away; what came after is unread.
  const messages = chat?.messages;
  // Keyed by channel: moving to another channel's app with the chat still away
  // takes that channel's newest message as the mark, not the last one's.
  // Counted by arrival (`advanceUnread`): started fresh when the chat goes
  // away and again on another channel, advanced with each list it is shown.
  // Pure and idempotent for the same list, so advancing it during render is
  // safe under a double render.
  const tracker = useRef<{ channelId: string | null; state: UnreadTracker } | null>(null);
  if (!layout.chatAway) {
    tracker.current = null;
  } else {
    if (tracker.current === null || tracker.current.channelId !== channelId) {
      tracker.current = { channelId, state: FRESH_TRACKER };
    }
    tracker.current.state = advanceUnread(tracker.current.state, messages ?? [], {
      id: viewerId,
      username: chat?.username ?? null,
    });
  }
  const unread = tracker.current?.state.unread ?? NO_UNREAD;

  useEffect(() => {
    onPaneChange?.(appColumnOn);
  }, [appColumnOn, onPaneChange]);
  useEffect(() => () => onPaneChange?.(false), [onPaneChange]);

  const columnState: AppColumnState = useMemo(
    () =>
      appColumnOn
        ? {
            active: true,
            chatAway: layout.chatAway,
            column: layout.column,
            belowCap:
              bodyHeight > 0 ? Math.round(bodyHeight * APP_BELOW_STAGE_MAX_SHARE) : undefined,
            hideChat: () => setChatHidden(true, "header"),
            showChat: () => setChatHidden(false, "toggle"),
          }
        : INACTIVE_APP_COLUMN,
    [appColumnOn, layout.chatAway, layout.column, bodyHeight, setChatHidden],
  );

  const columnHidden = layout.column === "hidden";
  const legacyColumn = chatBeside
    ? "w-[300px] flex-none border-l border-border"
    : chatBelow
      ? "flex-1 border-t border-border"
      : "flex-1";
  const v2Column: Record<typeof layout.column, string> = {
    full: "flex-1",
    // The width is the style below, one number: no class can merge it away.
    side: "flex-none",
    stage: "flex-none",
    below: layout.chatAway
      ? "flex-none border-t border-border"
      : "flex-1 border-t border-border",
    bar: "flex-none border-t border-border",
    hidden: "hidden",
    // Over the app's right edge, the full height of the body; the app under it
    // keeps its size (it is not reflowed by a chat opening and closing).
    drawer:
      "app-drawer-in absolute inset-y-0 right-0 z-20 border-l border-border bg-surface-0 shadow-[var(--shadow-2)]",
  };
  // One utility, not `basis-[46%] flex-none`: tailwind-merge drops a basis
  // that comes before a `flex-*`, so that pair was only ever `flex-none` and
  // the pane kept whatever height it first measured (the chat under it got
  // none on a phone).
  const paneClass = v2
    ? layout.column === "below" && !layout.chatAway
      ? "flex-[0_0_46%]"
      : undefined
    : chatBelow
      ? "basis-[46%] flex-none"
      : undefined;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {model ? (
        <AppSessionStrip
          model={model}
          compact={!md}
          share={share}
          busy={busy}
          error={error}
          entering
          collapsing={model.kind === "ended" && collapseEnded === model.sessionId}
          onShareChange={(on) => void setShare(on)}
          onLeave={onLeave}
          onEnd={onEnd}
          onJoin={onJoin}
          onTakeHost={onTakeHost}
          onClose={() => {
            if (model.kind === "ended") setDismissedEnded(model.sessionId);
          }}
          onSkipToApp={() => paneRef.current?.focus()}
          joinCall={v2 && paneVisible ? stripJoinCall : undefined}
          chat={
            appColumnOn
              ? {
                  hidden: chatHidden,
                  unread,
                  shortcut: chatShortcut ?? null,
                  controls: columnId,
                  onToggle: () => setChatHidden(!chatHidden, "toggle"),
                }
              : undefined
          }
        />
      ) : null}
      <div
        ref={bodyRef}
        className={cn(
          "relative flex min-h-0 min-w-0 flex-1",
          v2 ? (layout.direction === "column" ? "flex-col" : "flex-row") : chatBelow ? "flex-col" : "flex-row",
        )}
      >
        {paneVisible && app && transport ? (
          <AppPane
            ref={paneRef}
            key={sessionId ?? undefined}
            // a phone cannot share a pane (the strip never offers it), so the frame is told sharing is not allowed
            // here: an app that asks learns it is off and draws no control, rather than one that fails when pressed
            app={md || !app.shareAllowed ? app : { ...app, shareAllowed: false }}
            origin={config.origin}
            title={model && model.kind === "live" ? model.app.name : app.id}
            transport={transport}
            users={users}
            locale={locale}
            asSpectator={joinedAs.current?.spectator === true}
            frozen={liveModel?.phase === "reconnecting"}
            canWatch={app.players.spectators && app.shareAllowed}
            onShare={setShare}
            shared={shareOn}
            shareAudio={shareAudio.current ?? undefined}
            onStatus={onPaneStatus}
            className={cn(paneClass, dragWidth !== null && "pointer-events-none select-none")}
          />
        ) : null}
        {v2 && besideApp && bodyWidth > 0 && tightWidth === null ? (
          <AppColumnDivider
            width={columnWidth}
            body={bodyWidth}
            controls={columnId}
            onDrag={setDragWidth}
            onCommit={commitWidth}
          />
        ) : null}
        <div
          ref={columnRef}
          id={columnId}
          data-testid="app-chat-column"
          data-app-column={v2 ? layout.column : undefined}
          // Display none, so nothing in it can take focus or be read out; the
          // children stay mounted (scroll, drafts, the call's bindings).
          hidden={v2 && columnHidden ? true : undefined}
          className={cn(
            "flex min-h-0 min-w-0 flex-col",
            v2 ? v2Column[layout.column] : legacyColumn,
            // No divider to draw the edge in a tight window.
            v2 && besideApp && tightWidth !== null && "border-l border-border",
            // a drag that runs over the column must not select its text
            dragWidth !== null && "select-none",
          )}
          style={
            v2 && besideApp
              ? { width: columnWidth }
              : v2 && layout.column === "drawer"
                ? { width: Math.min(APP_COLUMN_MIN_PX + 20, Math.max(0, bodyWidth - 48)) }
                : undefined
          }
          // The drawer is not modal (no trap, the app stays usable to its
          // left), and Escape puts it away like any panel over content.
          onKeyDown={
            v2 && layout.column === "drawer"
              ? (event) => {
                  if (event.key === "Escape" && !event.defaultPrevented) {
                    event.preventDefault();
                    setChatHidden(true, "header");
                  }
                }
              : undefined
          }
        >
          <AppColumnContext.Provider value={columnState}>{children}</AppColumnContext.Provider>
        </div>
      </div>
    </div>
  );
}
