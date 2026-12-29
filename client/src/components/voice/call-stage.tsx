import {
  Hand,
  Info,
  Megaphone,
  PartyPopper,
  SlidersHorizontal,
  LayoutGrid,
  Loader2,
  Maximize2,
  PanelLeftClose,
  PanelLeftOpen,
  Mic,
  MicOff,
  ShieldBan,
  Minimize2,
  MoreHorizontal,
  PhoneOff,
  PictureInPicture2,
  Pin,
  PinOff,
  ScreenShare,
  ScreenShareOff,
  Music,
  Video,
  VideoOff,
  X,
} from "lucide-react";
import {
  Confetti,
  Megaphone as MegaphoneFill,
  SlidersHorizontal as SlidersHorizontalFill,
  CornersIn,
  CornersOut,
  DotsThree,
  HandPalm,
  Microphone,
  MicrophoneSlash,
  MonitorArrowUp,
  MusicNotes,
  PhoneDisconnect,
  PhoneOutgoing,
  PictureInPicture,
  PushPin,
  PushPinSlash,
  ShieldSlash,
  SquaresFour,
  VideoCamera,
  VideoCameraSlash,
} from "@phosphor-icons/react";
import { Icon, IconSwap } from "@/components/ui/icon";
import {
  CALL_BAR_REDESIGN,
  CALL_CONTROL_REDESIGN,
  CALL_TILE_REDESIGN,
  PHONE_TILE,
  PHONE_TILE_GAP,
  PHONE_TILE_ICON,
  TILE_BUTTON_REDESIGN,
  TILE_GLASS_REDESIGN,
} from "@/components/voice/call-control-classes";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent as ReactFocusEvent,
  type ReactElement,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  type Ref,
  type RefObject,
  type SyntheticEvent,
} from "react";
import { flushSync } from "react-dom";
import { MESH_VOICE_WARNING, type VoiceParticipant } from "@pqp/shared";
import type { VoiceInputMode, VoiceState } from "@/hooks/use-voice";
import {
  hlsModeOf,
  hlsPartTargetMs,
  watchPlayerMode,
} from "@/lib/hls-live-edge";
import {
  availableVideoQualities,
  coerceVideoQuality,
  type VideoQuality,
} from "@/lib/video-quality";
import {
  DEFAULT_SCREEN_FRAME_RATE,
  type ScreenFrameRate,
} from "@/lib/hls-capture-rate";
import { desktopContext, isDesktopApp } from "@/lib/desktop";
import {
  readShareSurfaceHints,
  shareMayCaptureThisWindow,
} from "@/lib/share-self-capture";
import { useWindowFillsScreen } from "@/lib/use-window-fills-screen";
import { shareStreamHasAudio } from "@/lib/screen-capture-audio";
import {
  canControlShareCursor,
  setShareCursor,
  useShareCursor,
} from "@/lib/screen-capture-cursor";
import {
  setHideScreenPreview,
  useHideScreenPreview,
} from "@/lib/screen-preview-pref";
import {
  setJoinLeaveAutoMuteEnabled,
  shouldSuppressJoinLeaveSound,
  useJoinLeaveAutoMuteEnabled,
} from "@/lib/large-room-sounds";
import {
  canShareScreenAudio,
  detectFullscreenMode,
  screenShareUnavailableMessage,
  supportsScreenShare,
  type FullscreenMode,
} from "@/components/voice/capabilities";
import { attemptElementFullscreen } from "@/components/voice/element-fullscreen";
import {
  currentFullscreenElement,
  exitDocumentFullscreen,
  fullscreenDocument,
  requestElementFullscreen,
  type WebkitFullscreenElement,
} from "@/components/voice/document-fullscreen";
import { CinemaHint } from "@/components/voice/cinema-hint";
import { LinuxShareAudioHint } from "@/components/voice/linux-share-audio-hint";
import { ShareSoundIndicator } from "@/components/voice/share-sound-indicator";
import { CapacityNotice } from "@/components/voice/capacity-notice";
import { MicFallbackNotice } from "@/components/voice/mic-fallback-notice";
import { MicNotice } from "@/components/voice/mic-notice";
import { AudioHealthNotice } from "@/components/voice/audio-health-notice";
import { ShareGameCaptureNotice } from "@/components/voice/share-game-capture-notice";
import { MacShareAudioPermissionNotice } from "@/components/voice/mac-share-audio-permission-notice";
import { RaisedHandQueue } from "@/components/voice/raised-hand-queue";
import {
  HandBadgeActionsContext,
  HandPositionBadge,
  raisedHandPositions,
  useHandLowerFor,
  type HandBadgeActions,
} from "@/components/voice/hand-position-badge";
import {
  AudienceModeStrip,
  AudienceModeToggle,
  type AudienceModeHostControls,
} from "@/components/voice/audience-mode";
import {
  insertMusicStageTile,
  MUSIC_STAGE_TILE_ID,
  MusicStageTile,
} from "@/components/voice/music-stage-tile";
import {
  useMusicPlacement,
  useMusicStagePresence,
} from "@/lib/music-prefs";
import {
  useImmersiveStage,
  useSmallLandscape,
} from "@/hooks/use-immersive-stage";
import {
  useAutoPictureInPicture,
  usePictureInPicture,
  usePictureInPictureKey,
} from "@/hooks/use-picture-in-picture";
import { stagePipTarget } from "@/components/voice/stage-pip-target";
import {
  chooseFullscreenStrategy,
  enterNativeVideoFullscreen,
  exitNativeVideoFullscreen,
  lockLandscape,
  nativeVideoFullscreenAllowed,
  unlockOrientation,
  videoSupportsNativeFullscreen,
  type StageFullscreenStrategy,
} from "@/lib/fullscreen";
import { BringFriendsHint } from "@/components/layout/bring-friends-hint";
import {
  ChatMusicContext,
  HiddenStageNoticesContext,
} from "@/components/layout/call-split";
import { FeatureHint, useFeatureHintEnabled } from "@/components/layout/feature-hint";
import { Tooltip } from "@/components/ui/tooltip";
import { shareAppTarget } from "@/lib/share-app-hint";
import {
  NO_SCREEN_FULLSCREEN,
  escapeExitsExpandedFullscreen,
  reconcileScreenFullscreen,
  syncScreenFullscreen,
  toggleScreenFullscreen,
  toggleStageFullscreen,
  type ScreenFullscreenState,
  type ScreenFullscreenTransition,
} from "@/components/voice/screen-fullscreen";
import { HlsWatchPlayer } from "@/components/voice/hls-watch-player";
import { CinemaStage } from "@/components/voice/cinema-stage";
import { useWatchFullscreen } from "@/components/voice/watch-fullscreen";
import { useVideoInsets, type VideoInsets } from "@/hooks/use-video-insets";
import { Menu } from "@/components/ui/menu";
import type { ContextMenuItemDef } from "@/components/ui/context-menu";
import {
  cameraTileMoreItems,
  shareTileMoreItems,
  stageMoreItems,
} from "@/components/voice/call-menu-items";
import { seatedInWatchPartyRoom, shouldShowCinema } from "@/lib/cinema-layout";
import {
  collectScreenTiles,
  resolveScreenTileSources,
  type ScreenShareTile,
} from "@/components/voice/screen-stage";
import { OwnShareStrip } from "@/components/voice/own-share-strip";
import {
  HiddenPreviewCard,
  HiddenPreviewStrip,
  OwnShareNoSoundStrip,
  PeerShareNoSoundGlyph,
  PeerShareNoSoundStrip,
  ReconnectCard,
  ReconnectStrip,
  ShareQualityRow,
  StillSharingStrip,
} from "@/components/voice/stage-status";
import {
  useCallReconnect,
  useSettled,
} from "@/components/voice/use-stage-status";
import {
  SHARE_SOUND_NOTICES_CARRIED,
  SHARE_SOUND_NOTICES_REPLACED,
} from "@/lib/share-no-sound-fix";
import type { RealtimeStatus } from "@/lib/realtime";
import { socketIsDown } from "@/lib/call-reconnect";
import {
  listenersOf,
  listenerStripSlots,
  phoneCornerInset,
  phoneCornerOffStage,
  planRoomStage,
  planRoomFocus,
  MUSIC_SHRUNK_PIN,
  planStage,
  screensDrawnOnStage,
  narrowStageLead,
  stageGridColumns,
  tileClickFullscreens,
  STAGE_TILE_LIMIT_NARROW,
  STAGE_TILE_LIMIT_WIDE,
  STRIP_LIMIT_NARROW,
  STRIP_LIMIT_WIDE,
} from "@/components/voice/stage-layout";
import { ListenerStrip } from "@/components/voice/listener-strip";
import {
  RoomCardBadge,
  RoomCards,
  type RoomCardEntry,
  type RoomCardMenuFor,
} from "@/components/voice/room-cards";
import {
  roomCardMenuItems,
  type StageOccupantModeration,
} from "@/components/voice/room-card-menu";
import { useProfilePopover } from "@/components/user/user-profile-popover";
import { MusicRoomCard, MusicStagePanel } from "@/components/voice/music-stage-panel";
import {
  showsVideoQualityControl,
  videoQualityMenuOpen,
} from "@/components/voice/video-quality-control";
import { VideoQualityMenu } from "@/components/voice/video-quality-menu";
import { bindRemoteVideo } from "@/lib/remote-video-binding";
import { reportStageExpanded } from "@/lib/viewer-fullscreen";
import { LiveVoiceAvatar, VoiceAvatar } from "@/components/voice/voice-avatar";
import {
  useLiveSpeakers,
  useLiveSpeaking,
  useSpeakingPeers,
  useVoiceTransmitting,
  type SpeakingRef,
} from "@/lib/voice-activity-store";
import {
  CallControlDivider,
  CallControlGroup,
} from "@/components/voice/call-control-groups";
import {
  CallDockPortal,
  useCallDockHintHost,
  useCallDockPublisher,
} from "@/components/voice/call-dock";
import { useFocusKept } from "@/hooks/use-focus-kept";
import { onePerPerson, seatRank, usePhoneSideways } from "@/lib/phone-room";
import { useAppColumn } from "@/components/apps/app-column";
import { useCallApps } from "@/components/apps/call-apps";
import { useCallBarFold } from "@/components/voice/use-call-bar-fold";
import {
  collapsedPeopleLabel,
  collapsedPeopleLine,
} from "@/components/voice/collapsed-people-label";
import { PttFocusHint, PttHoldControl } from "@/components/voice/ptt-hold-control";
import {
  idleChromeClassName,
  tapIsOnStage,
  useIdleChrome,
} from "@/hooks/use-idle-chrome";
import { createPortal } from "react-dom";
import { usePrefersReducedMotion } from "@/hooks/use-reduced-motion";
import {
  chromeHoverAt,
  isKeyboardFocus,
  stageChromeAttentionKey,
  stageChromeHold,
  stageChromeMayHide,
} from "@/components/voice/stage-chrome";
import { useAutoHideStageControls } from "@/lib/stage-controls-pref";
import { UserAvatar } from "@/components/user/user-avatar";
import { useLgUp } from "@/hooks/use-lg-up";
import { usePhoneWidth } from "@/lib/phone-tabs";
import { useRedesign } from "@/lib/redesign";
import { useLiveHlsReady } from "@/hooks/use-live-hls-src";
import {
  isCameraAtCap,
  isScreenShareAtCap,
  meshRoomLinkOf,
  videoLimitOf,
} from "@/lib/screen-share-roster";
import {
  loadParticipantRailOpen,
  saveParticipantRailOpen,
} from "@/lib/participant-rail-preference";
import type { CallStageShape } from "@/lib/call-split";
import { useVideoFit, type VideoFitControls } from "@/hooks/use-video-fit";
import { videoFitClass } from "@/lib/video-fit";
import { useTranslation, type MessageKey, type MessageVars } from "@/lib/i18n";
import {
  AnchoredPanel,
  PeerAudioMenu,
  PictureVolume,
  usePeerAudioMenu,
  type PeerAudioTrack,
} from "@/components/voice/peer-audio-menu";
import { VoiceQualityMeter } from "@/components/voice/voice-quality-meter";
import { useVoiceLinkQuality } from "@/hooks/use-voice-link-quality";
import { useShareUplinkStrain } from "@/hooks/use-share-uplink-strain";
import { useStreamQualityTelemetry } from "@/hooks/use-stream-quality-telemetry";
import { cameraBitrateFor } from "@/lib/video-quality";
import type { VoiceLinkQuality } from "@/lib/voice-link-quality";
import {
  absentNote,
  usePrivateCall,
  type PrivateCallPhase,
} from "@/lib/private-call";
import { startSoundLoop, stopSoundLoop } from "@/lib/sounds";
import {
  requestConnectionCheck,
  requestSettingsSection,
} from "@/lib/settings-request";
import { cn } from "@/lib/utils";
import { setMusicOpen, toggleMusicOpen, useMusicDock } from "@/lib/music-store";
import { isAutomatedBrowser } from "@/lib/hints";
import { SoundboardControl } from "@/components/voice/soundboard-control";
import {
  SoundboardFloat,
  SoundboardGroupBadge,
  SoundboardMutedMark,
  SoundboardOccupantMark,
  soundboardGroupLabel,
  soundboardSoundLabel,
  useSoundboardGroup,
} from "@/components/voice/soundboard-float";
import { useSoundboardMark, useSoundboardUserMuted } from "@/lib/soundboard";
import { useVoiceConfig } from "@/hooks/use-voice-config";
import { shouldShowMusicPip, useMusicPipSpent } from "@/lib/music-pip";
import { STAGE_LAYER, callControlsLayer } from "@/lib/stage-layers";
import { Button } from "@/components/ui/button";
import {
  useVoiceNotice,
  VoiceNoticeBar,
} from "@/components/voice/voice-notice-bar";
import {
  DockedShareError,
  showsDockedShareError,
} from "@/components/voice/docked-share-error";
import {
  callStartKey,
  callStartedAt,
  cameraSoloId,
  formatCallDuration,
  hasWatchableVideo,
  sharePeerIdsIncludingLocal,
  isCameraSoloId,
  isMusicPictureOnlyStage,
  STAGE_HEIGHT_TALL,
  stageHeightClass,
  isStageCollapsed,
  markCallStarted,
  nearestCorner,
  personKeyFromCameraSoloId,
  rememberStageCollapsed,
  rememberStagePinnedKey,
  shouldShowExpandedStage,
  showsRoomView,
  stagePinnedKey,
  type PipCorner,
} from "@/components/dm/call-stage-state";

/**
 * The live-call stage shared by conversation calls and server voice channels.
 *
 * A picture owns the room; voice-only occupancy does not. The stage is a slim
 * bar until a camera or a screen share is on, then it expands unless the user
 * tucked it away for the session. Music on the stage is a clip in that
 * picture pane; it does not take the overlay bar or the listener strip.
 */

/** How one person appears on the stage, whatever transport carried them. */
export interface StagePerson extends SpeakingRef {
  key: string;
  userId?: string;
  name: string;
  avatarUrl: string | null;
  /** Camera video when they send it; null renders the avatar instead. */
  stream: MediaStream | null;
  muted: boolean;
  /**
   * A moderator muted them for everyone. Drawn with its own glyph, because a
   * self-mute is a choice and this is a sanction, and the people in the room
   * (the muted person most of all) need to tell the two apart at a glance.
   */
  serverMuted: boolean;
  /** They turned their sound off. Only the room cards draw it. */
  deafened?: boolean;
  /** Their place in the room's queue of raised hands (1-based), or null. */
  handPosition?: number | null;
  connecting: boolean;
  /** Mesh/SFU connection failed. Remote tiles offer Retry. */
  failed?: boolean;
  isSelf: boolean;
  /** userId (preferred) or peerId, for the playback volume map. */
  volumeKey?: string;
  volume?: number;
  onSetVolume?: (volume: number) => void;
  /**
   * The same knob for the screen this person is sharing, when that share
   * carries sound. Separate from `volume` because a film and a voice are two
   * different things to turn down, and the moderator who asked for this asked
   * for both in the same breath.
   */
  shareVolume?: number;
  onSetShareVolume?: (volume: number) => void;
  /**
   * Set when this person's soundboard clips can be muted from their audio
   * menu: somebody else, in a server call whose board is on. Their clips
   * arrive over the voice socket, so it does not depend on their voice track,
   * which may have failed or not started.
   */
  soundboardUserId?: string;
  onRetry?: () => void;
  quality?: VoiceLinkQuality | null;
}

/**
 * What a person's audio menu carries: their two sliders, and the soundboard
 * mute. Nothing when the caller wired none of them. A failed connection has no
 * sound to turn down, but their soundboard clips still arrive over the socket,
 * so that row survives. Kept as a function so every surface that draws a face
 * asks the same question.
 */
export function personAudioTracks(person: StagePerson): {
  voice?: PeerAudioTrack;
  share?: PeerAudioTrack;
  soundboardUserId?: string;
} | undefined {
  const voice =
    person.onSetVolume && !person.failed
      ? { volume: person.volume ?? 1, onSetVolume: person.onSetVolume }
      : undefined;
  const share =
    person.onSetShareVolume && !person.failed
      ? { volume: person.shareVolume ?? 1, onSetVolume: person.onSetShareVolume }
      : undefined;
  const soundboardUserId = person.isSelf ? undefined : person.soundboardUserId;
  return voice || share || soundboardUserId
    ? { voice, share, soundboardUserId }
    : undefined;
}

/**
 * The bottom corners clear the bar's band (`--call-bar-h`) and the picture's
 * own control row above it (about 3rem), or the preview would sit on the
 * sound, ⋯ and fullscreen of the share it floats over.
 */
/**
 * The small dark pill each piece of text on the stage's top overlay and bar
 * sits in. The overlay has no scrim across the width, so this is what keeps the
 * text readable over a white document as well as a dark film. The colour
 * roles inside it come from `.on-media-scope`.
 */
const STAGE_OVERLAY_PILL =
  `inline-flex min-w-0 max-w-full flex-wrap items-center gap-x-1 rounded-full bg-black/70 px-2 py-0.5 ${TILE_GLASS_REDESIGN}`;

const PIP_CORNER_CLASS: Record<PipCorner, string> = {
  tl: "left-3 top-3",
  tr: "right-3 top-3",
  bl: "bottom-[calc(var(--call-bar-h,4.5rem)+3rem)] left-3",
  br: "bottom-[calc(var(--call-bar-h,4.5rem)+3rem)] right-3",
};

/**
 * The same corners with the listener row underneath: the preview sits above
 * it rather than on top of the last few chips. The strip rises with every
 * line the control row folds onto (`--call-row-extra`), so the preview does.
 */
const PIP_CORNER_CLASS_WITH_STRIP: Record<PipCorner, string> = {
  tl: "left-3 top-3",
  tr: "right-3 top-3",
  bl: "bottom-[calc(var(--call-bar-h,4.5rem)+6rem)] left-3",
  br: "bottom-[calc(var(--call-bar-h,4.5rem)+6rem)] right-3",
};

/**
 * No strip, and the control row folded onto more than one line: the pill is
 * then as wide as the stage, so a bottom corner is on top of hang-up. The
 * preview sits on the bar's reserve instead, the same height the strip
 * would stop at.
 */
const PIP_CORNER_CLASS_ABOVE_FOLDED_BAR: Record<PipCorner, string> = {
  tl: "left-3 top-3",
  tr: "right-3 top-3",
  bl: "bottom-[calc(var(--call-bar-h,4.5rem)+3rem)] left-3",
  br: "bottom-[calc(var(--call-bar-h,4.5rem)+3rem)] right-3",
};

/**
 * What fades a tile's own corner controls (fit, volume, shrink to grid, ...)
 * with the rest of the stage's overlay. They already reveal on hover, which is
 * no help to somebody who parked the pointer on the picture: it IS hovering,
 * so they sat on the film for as long as the pointer did. The stage carries
 * `data-chrome-hidden`; while it is "true" these go too, unless keyboard focus
 * is inside them (a Tab reveals everything first, and has to keep what it
 * reached). Resting the pointer on one pins the stage through
 * `tileControlsHovered`.
 */
const TILE_CONTROLS_FADE =
  "transition-opacity duration-200 motion-reduce:transition-none [[data-chrome-hidden=true]_&:not(:has(:focus-visible))]:!opacity-0";

/**
 * A tile's own panel (audio, fit) is open. The stage cannot see it, because the
 * panel belongs to the tile, and a panel left open while the pointer wandered
 * off would otherwise be faded out from under the person using it.
 */
/**
 * Whether the press now in progress started on faded controls. Such a press
 * only wakes them; a slider moves its value on the press itself, so it asks
 * this before applying the change.
 */
const WakePressContext = createContext<() => boolean>(() => false);

const TileMenuHoldContext = createContext<((open: boolean) => void) | null>(
  null,
);

function useReportTileMenu(open: boolean): void {
  const report = useContext(TileMenuHoldContext);
  useEffect(() => {
    if (!open || !report) {
      return;
    }
    report(true);
    return () => report(false);
  }, [open, report]);
}

/** Whether a pointer event's element is inside a tile's own corner controls. */
function isInsideTileControls(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest('[data-call-chrome="tile"]') !== null
  );
}

/** The Fullscreen API under both spellings — see `screen-share-view.tsx`. */
interface WebkitFullscreenVideo extends HTMLVideoElement {
  webkitDisplayingFullscreen?: boolean;
  webkitEnterFullscreen?: () => void;
  webkitExitFullscreen?: () => void;
}


/**
 * Fullscreen for the stage container, with the iOS in-page fallback.
 *
 * Capability *detection* is `detectFullscreenMode` from
 * `components/voice/capabilities.ts` — not re-derived here. The event wiring
 * follows `screen-share-view.tsx`, including the reattach-on-exit fix: iOS's
 * native player detaches a MediaStream on the way out, so the same stream is
 * re-set and replayed, both no-ops anywhere the detach did not happen.
 *
 * THE ELEMENT THAT GOES FULLSCREEN IS ALWAYS THE STAGE, even when the user
 * asked for one particular shared screen. Which share is *alone* on that stage
 * is separate state (`screen-fullscreen.ts`), so:
 *   - a call with one sharer takes exactly the path it took before;
 *   - swapping which screen is blown up is a re-render, not a second
 *     `requestFullscreen` that would need a fresh gesture and would stack;
 *   - the iPhone `expand` fallback keeps working unchanged, because it never
 *     hands a <video> to the OS player (that is the PR #48 black-screen bug).
 */
function useStageFullscreen(
  containerRef: RefObject<HTMLDivElement | null>,
  videoRef: RefObject<WebkitFullscreenVideo | null>,
  hasPrimaryVideo: boolean,
  screenPeerIds: string[],
) {
  const [state, setState] = useState<ScreenFullscreenState>(
    NO_SCREEN_FULLSCREEN,
  );
  // `expand` needs no platform support, so it is the safe starting point and
  // the detector only ever upgrades it.
  const [mode, setMode] = useState<StageFullscreenStrategy>("expand");
  // Set once a platform that *claims* element fullscreen turns out not to
  // honour it (an Electron shell whose embedder denies the permission). It
  // pins the mode to `expand`, which the detector below must then stop
  // undoing: it re-runs whenever the stage gains or loses a video, and an
  // upgrade back to `element` would re-break the button mid-call.
  const refusedElementRef = useRef(false);

  useEffect(() => {
    if (refusedElementRef.current) {
      return;
    }
    const doc = fullscreenDocument();
    const elementMode: FullscreenMode = detectFullscreenMode({
      documentFullscreenEnabled:
        typeof document === "undefined"
          ? undefined
          : (doc.fullscreenEnabled ?? doc.webkitFullscreenEnabled),
      requestFullscreen: containerRef.current?.requestFullscreen,
      webkitRequestFullscreen: (
        containerRef.current as WebkitFullscreenElement | null
      )?.webkitRequestFullscreen,
    });
    // iPhone Safari has no element fullscreen; the native player is the
    // only real one it has, and it is opt-in (see `lib/fullscreen.ts`).
    setMode(
      chooseFullscreenStrategy({
        elementFullscreen: elementMode === "element",
        videoNativeFullscreen: videoSupportsNativeFullscreen(videoRef.current),
        hasVideo: hasPrimaryVideo,
        allowNativeVideo: nativeVideoFullscreenAllowed(),
      }),
    );
  }, [containerRef, videoRef, hasPrimaryVideo]);

  // A share is landscape; a phone in a hand usually is not. Asked after the
  // fact because Chrome only honours a lock while the document is fullscreen.
  useEffect(() => {
    if (state.active) {
      lockLandscape();
    } else {
      unlockOrientation();
    }
  }, [state.active]);

  useEffect(() => {
    const video = videoRef.current;
    const onFullscreenChange = () => {
      // A stage that unmounted (the share ended under a fullscreen viewer)
      // leaves both sides null, and null === null read as "still
      // fullscreen": the shell stayed in its fullscreen layout until reload.
      const container = containerRef.current;
      const active =
        container !== null && currentFullscreenElement() === container;
      setState((was) => syncScreenFullscreen(was, active));
    };
    const onBegin = () => setState((was) => syncScreenFullscreen(was, true));
    const onEnd = () => {
      setState((was) => syncScreenFullscreen(was, false));
      const el = videoRef.current;
      if (el && el.srcObject) {
        const current = el.srcObject;
        el.srcObject = null;
        el.srcObject = current;
        void el.play().catch(() => {
          // The user can tap the frame; the stream itself is intact.
        });
      }
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    document.addEventListener("webkitfullscreenchange", onFullscreenChange);
    video?.addEventListener("webkitbeginfullscreen", onBegin);
    video?.addEventListener("webkitendfullscreen", onEnd);
    return () => {
      document.removeEventListener("fullscreenchange", onFullscreenChange);
      document.removeEventListener(
        "webkitfullscreenchange",
        onFullscreenChange,
      );
      video?.removeEventListener("webkitbeginfullscreen", onBegin);
      video?.removeEventListener("webkitendfullscreen", onEnd);
    };
  }, [containerRef, videoRef, hasPrimaryVideo]);

  // A presenter can stop sharing while their screen is the one blown up.
  const screenPeerKey = screenPeerIds.join(",");
  useEffect(() => {
    const peerIds = screenPeerKey === "" ? [] : screenPeerKey.split(",");
    setState((was) => reconcileScreenFullscreen(was, peerIds));
  }, [screenPeerKey]);

  const apply = useCallback(
    (transition: ScreenFullscreenTransition) => {
      if (mode === "video") {
        // iPhone: the focused <video> goes to the native player. `active` is
        // confirmed by `webkitbeginfullscreen` / `webkitendfullscreen` on the
        // element, wired above, so it is never pre-empted here.
        const video = videoRef.current;
        if (transition.request === "none" || !video) {
          setState(transition.next);
          return;
        }
        if (transition.request === "exit") {
          exitNativeVideoFullscreen(video);
          return;
        }
        setState((was) => ({ ...was, soloPeerId: transition.next.soloPeerId }));
        try {
          enterNativeVideoFullscreen(video);
        } catch (err) {
          // Older desktop Safari: the method exists, the element refuses.
          console.warn("[call] native video fullscreen refused; expanding in page", err);
          refusedElementRef.current = true;
          setMode("expand");
          setState(transition.next);
        }
        return;
      }
      if (mode !== "element") {
        // `expand`: grow the stage inside the page. Replaces handing the
        // <video> to the OS media player, which cannot render a MediaStream and
        // left an iPhone showing a black rectangle with the audio still
        // playing. Nothing can refuse it, so the state is the whole story.
        setState(transition.next);
        return;
      }
      const container = containerRef.current;
      if (!container) {
        return;
      }
      if (transition.request === "none") {
        // Already fullscreen; only *which* screen is alone on it changed.
        setState(transition.next);
        return;
      }
      if (transition.request === "exit") {
        // `active` is confirmed by `fullscreenchange`, so do not pre-empt it:
        // a refused exit would otherwise leave the control lying.
        void exitDocumentFullscreen().catch((err: unknown) => {
          console.warn("[call] fullscreen exit refused", err);
        });
        return;
      }
      // Record the target now so the `fullscreenchange` that follows renders
      // the right screen; `active` still comes from the browser.
      setState((was) => ({ ...was, soloPeerId: transition.next.soloPeerId }));
      void attemptElementFullscreen({
        request: () => requestElementFullscreen(container),
        isActive: () => currentFullscreenElement() === container,
        onRefusal: (err) => console.warn("[call] fullscreen refused", err),
      }).then((entered) => {
        if (entered) {
          return;
        }
        // The platform did not take it, and on an Electron shell it did not
        // even say so — see `element-fullscreen.ts`. Fill the viewport in the
        // page instead, and stop asking for the rest of the session: leaving
        // the mode on `element` would strand the user, because the exit press
        // would call `exitFullscreen` on a document that is not fullscreen and
        // the state would never clear.
        console.warn("[call] element fullscreen unavailable; expanding in page");
        refusedElementRef.current = true;
        setMode("expand");
        setState(transition.next);
      });
    },
    [mode, containerRef, videoRef],
  );

  // The click handlers need the *current* state without being re-created (and
  // re-bound) on every fullscreen change. A state updater cannot be used to
  // read it: `apply` calls into the platform, and React is free to run an
  // updater twice.
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  // ESCAPE HAS TO WORK IN `expand` TOO — see `escapeExitsExpandedFullscreen`.
  // `element` and `video` are covered above and by the platform itself; a
  // person stuck in an in-page solo picture with no keyboard escape and a
  // hard-to-find corner button is exactly the report this fixes.
  useEffect(() => {
    if (mode !== "expand") {
      return;
    }
    const onKey = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        !escapeExitsExpandedFullscreen(mode, stateRef.current.active)
      ) {
        return;
      }
      apply({ next: NO_SCREEN_FULLSCREEN, request: "exit" });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [apply, mode]);

  const toggle = useCallback(() => {
    apply(toggleStageFullscreen(stateRef.current));
  }, [apply]);

  const toggleScreen = useCallback(
    (peerId: string) => {
      apply(toggleScreenFullscreen(stateRef.current, peerId));
    },
    [apply],
  );

  // Tell the SFU subscription the stage fills the screen, so a share asks for
  // the layer the screen can show and not the one its CSS pixels can. Element
  // fullscreen is read off the document by the session itself; this is the
  // half only the stage knows (`expand`, the in-page fill). Cleared on unmount
  // so a stage that goes away fullscreen cannot leave the answer stuck.
  useEffect(() => {
    reportStageExpanded(state.active);
    return () => reportStageExpanded(false);
  }, [state.active]);

  // Nothing to gate on any more: expanding needs no platform support, and
  // there is always a stage to expand even when the call is audio-only.
  const available = true;
  return {
    isFullscreen: state.active,
    /** The one share alone on the stage, or null for the whole stage. */
    soloPeerId: state.active ? state.soloPeerId : null,
    mode,
    available,
    toggle,
    toggleScreen,
  };
}

export interface CallStagePerson {
  id: string;
  displayName: string;
  avatarUrl: string | null;
}

/**
 * How long somebody's share may be silent before the stage says so. The mesh
 * brings a share's sound on a renegotiation after its picture.
 */
const PEER_SILENT_SETTLE_MS = 3000;

export interface CallStageStatus {
  /** The app's own socket (`RealtimeStatus`), which the media outlives. */
  connection: RealtimeStatus;
  onRetryConnection: () => void;
  /** Stop our share and open the picker again. */
  onShareAgain: () => void;
}

export interface PrivateCallStage {
  onRingAgain?: () => void;
}

export interface CallStageProps {
  channelId: string;
  /** Set on a server voice channel. A DM has no soundboard. */
  serverId?: string | null;
  title: string;
  /** Server or community name, for the watch player's lock-screen metadata. */
  serverName?: string | null;
  /** Server icon, used as lock-screen artwork when a watch stream is live. */
  serverIconUrl?: string | null;
  currentUser: {
    id: string;
    displayName: string;
    avatarUrl: string | null;
  } | null;
  voiceState: VoiceState;
  videoQuality: VideoQuality;
  screenFrameRate?: ScreenFrameRate;
  /** Faces shown while ringing out. Server voice omits this. */
  ringFaces?: CallStagePerson[];
  declinedNames?: string[];
  playOutgoingRingtone?: boolean;
  onLeave: () => void;
  onToggleMute: () => void;
  /**
   * The close (x) on `voiceState.micFallback`'s corner card. See
   * `use-voice.ts`'s `dismissMicFallbackNotice` for the whole lifecycle.
   */
  onDismissMicFallbackNotice: () => void;
  /**
   * "Arrumar" and the close (x) on `voiceState.audioHealthPrompt`'s card. See
   * `lib/audio-health-monitor.ts`. Optional: without them the card is not
   * drawn.
   */
  onRepairAudio?: () => void;
  onDismissAudioHealthPrompt?: () => void;
  onToggleCamera: () => void;
  onVideoQualityChange: (quality: VideoQuality) => void;
  onScreenFrameRateChange?: (rate: ScreenFrameRate) => void;
  onStartScreenShare?: (
    intent?: { preferBrowserTab?: boolean },
  ) => void | Promise<void>;
  /**
   * Start the same share with no sound at all. Offered only after sound is
   * what killed the last attempt.
   */
  onShareWithoutSound?: () => void;
  /** What the redesign's stage says about a call coming back, and sharing again. */
  stageStatus?: CallStageStatus;
  /** The close (x) on the red error strip (`use-voice.ts` `dismissError`). */
  onDismissError?: () => void;
  /**
   * The channel list beside the stage is open and lists this room, with each
   * person, who is talking, who is muted and whose hand is up. The stage then
   * stops repeating it: no row of people under the picture, no room name and
   * head count over it. Only a server voice channel passes it, and only while
   * the list is expanded on a wide screen; a DM call has no such list.
   */
  roomListOnScreen?: boolean;
  /**
   * The chat pane, and the composer the call\'s controls dock into, is put
   * away. The controls then float over the stage instead.
   */
  composerHidden?: boolean;
  /** The video pane is put away: the controls stay in the composer. */
  stageHidden?: boolean;
  onStopScreenShare?: () => void;
  onFocusScreenShare?: (peerId: string) => void;
  inputMode?: VoiceInputMode;
  pushToTalkKeyLabel?: string | null;
  windowFocused?: boolean;
  onPushToTalk?: (held: boolean) => void;
  onSetPeerVolume?: (peerId: string, volume: number) => void;
  /** Screen-share audio volume, separate from the voice slider. */
  onSetScreenVolume?: (userId: string, volume: number) => void;
  /** Stop watching one peer's share, and undo that. */
  onDismissShare?: (peerId: string) => void;
  onWatchShare?: (peerId: string) => void;
  onDismissCamera?: (peerId: string) => void;
  onWatchCamera?: (peerId: string) => void;
  onRetryPeer?: (peerId: string) => void;
  /**
   * Our own hand in the room's queue. Absent leaves the control off the bar
   * entirely, which is what a mount with no voice controller wants.
   */
  onToggleRaisedHand?: () => void;
  /**
   * `Permission.MUTE_MEMBERS` in this channel, the bit the other voice
   * moderation actions already use. Never set in a conversation call, which
   * has no moderators.
   */
  canLowerHands?: boolean;
  onLowerHand?: (userId: string) => void;
  /**
   * Lower every hand in the room (sticky hands, `raised_hand_sticky`): the
   * moderator's "next round". Same bit as `canLowerHands`; the stage draws it
   * only while the flag is on.
   */
  onLowerAllHands?: () => void;
  /**
   * Audience mode controls for somebody who runs the stage here
   * (`docs/plans/AUDIENCE_MODE.md`). Absent for everybody else, and always in
   * a conversation call.
   */
  audienceHost?: AudienceModeHostControls | null;
  /**
   * What the right-click menu of a person's room card may do to them: server
   * mute, disconnect, kick, with the permission answers the sidebar row's menu
   * uses. Absent (a conversation call, a test), the card's menu still offers
   * profile, mute for you and copy name.
   */
  occupantModeration?: StageOccupantModeration;
  /** Shrinks the listener chips. Same setting the old lobby grid used. */
  compactPeers?: boolean;
  /**
   * DM ringing copy. Server voice does not ring: being the only person in a
   * Lobby is occupancy, not an outgoing call.
   */
  ringWhenAlone?: boolean;
  /**
   * The stage's height is the container's, not its own `svh` rule. Set by
   * `CallSplit` once the divider is in charge of the number; false everywhere
   * the stage still sizes itself (a pane too short to split, a phone in
   * landscape, an Electron window mid-resize).
   */
  fill?: boolean;
  /**
   * Tells the pane what the stage currently is, so the divider is offered on
   * an expanded stage and on nothing else. Must be stable across renders: the
   * cleanup reports `none`, and an unstable identity would fire it on every
   * commit.
   */
  onShapeChange?: (shape: CallStageShape) => void;
  /**
   * A WATCH PARTY IS NOT A LOBBY. In a watch party channel with voice off,
   * the party bar is the host's control bar and this stage's strip (faces,
   * a status line, the call controls) is a second set of the same verbs in
   * a call's words: a share icon beside "Compartilhar tela", a red Sair
   * beside Encerrar. With this set the collapsed strip is not drawn at all
   * and an expanded stage draws no controls; the seat stays, the furniture
   * goes. See docs/plans/WATCH_PARTY_SETUP_UX.md section 10.
   */
  watchPartyChrome?: boolean;
  /**
   * This channel IS a watch party channel, full stop — the channel's own
   * `type`, not whether its party is currently `live`. `watchPartyChrome`
   * answers a narrower question (party live AND seated) and is what hides
   * the ordinary call controls, so it is deliberately allowed to lag behind
   * a fresh seat by a render: `watchParties.byChannel[id]?.state` comes off
   * its own fetch/socket, independent of the voice join.
   *
   * The cinema landing view has no such excuse to wait. `CallStage` mounts
   * (`VoiceChannelStage`'s `inThisCall` gate) ONLY once this account already
   * holds the seat, so "audience view with a join button" can never be true
   * for a watch party room the instant this component exists — the join
   * already happened. Gating that specifically on the channel's own type
   * removes the party-store race entirely: see the second half of the
   * 2026-09-13 incident in `cinema-layout.ts`.
   */
  isWatchPartyChannel?: boolean;
  /**
   * A server voice call on a phone under the redesign (`lib/phone-room.ts`):
   * the room's cards have the screen and the chat is a screen of its own.
   */
  phoneRoom?: boolean;
  /**
   * That page for a private call: who was called is on it before they pick up,
   * so answering moves nothing. Two people are one face and our own camera in
   * the corner; a group is the room's cards.
   */
  privateCall?: PrivateCallStage;
  /**
   * THE PRESENTER'S OWN STAGE (2026-09-13). With `watchPartyChrome`, when the
   * lone share on this stage is our own, the pane draws this instead of a
   * full-size mirror of the host's tab: a small monitor, the audience's
   * view, and the room's activity. See `WatchPartyPresenterStage`.
   */
  presenterStage?: (stream: MediaStream | null) => ReactNode;
}

export function CallStage({
  channelId,
  serverId = null,
  title,
  watchPartyChrome = false,
  isWatchPartyChannel = false,
  phoneRoom = false,
  privateCall,
  presenterStage,
  serverName = null,
  serverIconUrl = null,
  currentUser,
  voiceState,
  videoQuality,
  screenFrameRate,
  ringFaces = [],
  declinedNames = [],
  playOutgoingRingtone = false,
  onLeave,
  onToggleMute,
  onDismissMicFallbackNotice,
  onRepairAudio,
  onDismissAudioHealthPrompt,
  onToggleCamera,
  onVideoQualityChange,
  onScreenFrameRateChange,
  onStartScreenShare,
  onShareWithoutSound,
  stageStatus,
  onDismissError,
  roomListOnScreen = false,
  composerHidden = false,
  stageHidden = false,
  onStopScreenShare,
  onFocusScreenShare,
  inputMode = "voice-activity",
  pushToTalkKeyLabel = null,
  windowFocused = true,
  onPushToTalk,
  onSetPeerVolume,
  onSetScreenVolume,
  onDismissShare,
  onWatchShare,
  onDismissCamera,
  onWatchCamera,
  onRetryPeer,
  onToggleRaisedHand,
  canLowerHands = false,
  onLowerHand,
  onLowerAllHands,
  audienceHost = null,
  occupantModeration,
  compactPeers = false,
  ringWhenAlone = true,
  fill = false,
  onShapeChange,
}: CallStageProps) {
  const [userCollapsed, setUserCollapsed] = useState(() =>
    isStageCollapsed(channelId),
  );
  useEffect(() => {
    setUserCollapsed(isStageCollapsed(channelId));
  }, [channelId]);

  const sharePeerIds = sharePeerIdsIncludingLocal(
    voiceState.screenSharePeerIds,
    voiceState.peerId,
    voiceState.localScreenStream !== null,
  );
  const hasVideo = hasWatchableVideo({
    localCameraOn:
      voiceState.isCameraOn || voiceState.localCameraStream !== null,
    remoteHasCamera: voiceState.remotePeers.some(
      (peer) => peer.cameraStream !== null,
    ),
    screenShareCount: sharePeerIds.length,
  });

  // STICKY HANDS (`raised_hand_sticky`, served on the voice config). A hand
  // stays up until the person, a moderator or leaving takes it down, so the
  // places a hand is drawn become the places it is lowered from: your own
  // badge and your row in the queue, and for a moderator anybody's, plus
  // "Baixar todas". With the flag off (or an older API, or a DM call, which
  // has no server to ask about) none of it is offered and a hand is only a
  // picture, as before.
  const sticky = useVoiceConfig(serverId).raisedHandSticky === true;
  const selfUserId = voiceState.self?.userId ?? currentUser?.id ?? null;
  const handActions: HandBadgeActions | null = sticky
    ? {
        selfUserId,
        // A lower, never a raise: the badge only exists while the hand is up,
        // but a double click can land after the first click has already put
        // it down, and a toggle would put it back.
        lowerSelf: onToggleRaisedHand
          ? () => {
              if (voiceState.handRaisedAt !== null) {
                onToggleRaisedHand();
              }
            }
          : undefined,
        lowerOther:
          canLowerHands && onLowerHand ? (userId) => onLowerHand(userId) : undefined,
        lowerAll: canLowerHands ? onLowerAllHands : undefined,
      }
    : null;

  return (
    <HandBadgeActionsContext.Provider value={handActions}>
    <ActiveCall
      channelId={channelId}
      serverId={serverId}
      title={title}
      presenterStage={presenterStage}
      watchPartyChrome={watchPartyChrome}
      isWatchPartyChannel={isWatchPartyChannel}
      phoneRoom={phoneRoom}
      privateCall={privateCall}
      serverName={serverName}
      serverIconUrl={serverIconUrl}
      currentUser={currentUser}
      voiceState={voiceState}
      videoQuality={videoQuality}
      screenFrameRate={screenFrameRate}
      ringFaces={ringFaces}
      declinedNames={declinedNames}
      playOutgoingRingtone={playOutgoingRingtone}
      hasVideo={hasVideo}
      userCollapsed={userCollapsed}
      onSetCollapsed={(next) => {
        setUserCollapsed(next);
        rememberStageCollapsed(channelId, next);
      }}
      onLeave={onLeave}
      onToggleMute={onToggleMute}
      onDismissMicFallbackNotice={onDismissMicFallbackNotice}
      onRepairAudio={onRepairAudio}
      onDismissAudioHealthPrompt={onDismissAudioHealthPrompt}
      onToggleCamera={onToggleCamera}
      onVideoQualityChange={onVideoQualityChange}
      onScreenFrameRateChange={onScreenFrameRateChange}
      onStartScreenShare={onStartScreenShare}
      onShareWithoutSound={onShareWithoutSound}
      stageStatus={stageStatus}
      onDismissError={onDismissError}
      roomListOnScreen={roomListOnScreen}
      composerHidden={composerHidden}
      stageHidden={stageHidden}
      onStopScreenShare={onStopScreenShare}
      onFocusScreenShare={onFocusScreenShare}
      inputMode={inputMode}
      pushToTalkKeyLabel={pushToTalkKeyLabel}
      windowFocused={windowFocused}
      onPushToTalk={onPushToTalk}
      onSetPeerVolume={onSetPeerVolume}
      onSetScreenVolume={onSetScreenVolume}
      onDismissShare={onDismissShare}
      onWatchShare={onWatchShare}
      onDismissCamera={onDismissCamera}
      onWatchCamera={onWatchCamera}
      onRetryPeer={onRetryPeer}
      onToggleRaisedHand={onToggleRaisedHand}
      canLowerHands={canLowerHands}
      onLowerHand={onLowerHand}
      audienceHost={audienceHost}
      occupantModeration={occupantModeration}
      compactPeers={compactPeers}
      ringWhenAlone={ringWhenAlone}
      fill={fill}
      onShapeChange={onShapeChange}
    />
    </HandBadgeActionsContext.Provider>
  );
}

function ActiveCall({
  channelId,
  serverId = null,
  title,
  watchPartyChrome = false,
  isWatchPartyChannel = false,
  phoneRoom = false,
  privateCall,
  presenterStage,
  serverName = null,
  serverIconUrl = null,
  currentUser,
  voiceState,
  videoQuality,
  screenFrameRate,
  ringFaces,
  declinedNames,
  playOutgoingRingtone,
  hasVideo,
  userCollapsed,
  onSetCollapsed,
  onLeave,
  onToggleMute,
  onDismissMicFallbackNotice,
  onRepairAudio,
  onDismissAudioHealthPrompt,
  onToggleCamera,
  onVideoQualityChange,
  onScreenFrameRateChange,
  onStartScreenShare,
  onShareWithoutSound,
  stageStatus,
  onDismissError,
  roomListOnScreen = false,
  composerHidden = false,
  stageHidden = false,
  onStopScreenShare,
  onFocusScreenShare,
  inputMode = "voice-activity",
  pushToTalkKeyLabel = null,
  windowFocused = true,
  onPushToTalk,
  onSetPeerVolume,
  onSetScreenVolume,
  onDismissShare,
  onWatchShare,
  onDismissCamera,
  onWatchCamera,
  onRetryPeer,
  onToggleRaisedHand,
  canLowerHands = false,
  onLowerHand,
  audienceHost = null,
  occupantModeration,
  compactPeers = false,
  ringWhenAlone = true,
  fill = false,
  onShapeChange,
}: {
  channelId: string;
  serverId?: string | null;
  title: string;
  watchPartyChrome?: boolean;
  isWatchPartyChannel?: boolean;
  phoneRoom?: boolean;
  /**
   * That page for a private call: who was called is on it before they pick up,
   * so answering moves nothing. Two people are one face and our own camera in
   * the corner; a group is the room's cards.
   */
  privateCall?: PrivateCallStage;
  presenterStage?: (stream: MediaStream | null) => ReactNode;
  serverName?: string | null;
  serverIconUrl?: string | null;
  currentUser: CallStageProps["currentUser"];
  voiceState: VoiceState;
  videoQuality: VideoQuality;
  screenFrameRate?: ScreenFrameRate;
  ringFaces: CallStagePerson[];
  declinedNames: string[];
  playOutgoingRingtone: boolean;
  hasVideo: boolean;
  userCollapsed: boolean;
  onSetCollapsed: (collapsed: boolean) => void;
  onLeave: () => void;
  onToggleMute: () => void;
  onDismissMicFallbackNotice: () => void;
  /**
   * "Arrumar" and the close (x) on `voiceState.audioHealthPrompt`'s card. See
   * `lib/audio-health-monitor.ts`. Optional: without them the card is not
   * drawn.
   */
  onRepairAudio?: () => void;
  onDismissAudioHealthPrompt?: () => void;
  onToggleCamera: () => void;
  onVideoQualityChange: (quality: VideoQuality) => void;
  onScreenFrameRateChange?: (rate: ScreenFrameRate) => void;
  onStartScreenShare?: (
    intent?: { preferBrowserTab?: boolean },
  ) => void | Promise<void>;
  /**
   * Start the same share with no sound at all. Offered only after sound is
   * what killed the last attempt.
   */
  onShareWithoutSound?: () => void;
  /** What the redesign's stage says about a call coming back, and sharing again. */
  stageStatus?: CallStageStatus;
  /** The close (x) on the red error strip (`use-voice.ts` `dismissError`). */
  onDismissError?: () => void;
  /**
   * The channel list beside the stage is open and lists this room, with each
   * person, who is talking, who is muted and whose hand is up. The stage then
   * stops repeating it: no row of people under the picture, no room name and
   * head count over it. Only a server voice channel passes it, and only while
   * the list is expanded on a wide screen; a DM call has no such list.
   */
  roomListOnScreen?: boolean;
  /**
   * The chat pane, and the composer the call\'s controls dock into, is put
   * away. The controls then float over the stage instead.
   */
  composerHidden?: boolean;
  /** The video pane is put away: the controls stay in the composer. */
  stageHidden?: boolean;
  onStopScreenShare?: () => void;
  onFocusScreenShare?: (peerId: string) => void;
  inputMode?: VoiceInputMode;
  pushToTalkKeyLabel?: string | null;
  windowFocused?: boolean;
  onPushToTalk?: (held: boolean) => void;
  onSetPeerVolume?: (peerId: string, volume: number) => void;
  /** Screen-share audio volume, separate from the voice slider. */
  onSetScreenVolume?: (userId: string, volume: number) => void;
  /** Stop watching one peer's share, and undo that. */
  onDismissShare?: (peerId: string) => void;
  onWatchShare?: (peerId: string) => void;
  onDismissCamera?: (peerId: string) => void;
  onWatchCamera?: (peerId: string) => void;
  onRetryPeer?: (peerId: string) => void;
  /**
   * Our own hand in the room's queue. Absent leaves the control off the bar
   * entirely, which is what a mount with no voice controller wants.
   */
  onToggleRaisedHand?: () => void;
  /**
   * `Permission.MUTE_MEMBERS` in this channel, the bit the other voice
   * moderation actions already use. Never set in a conversation call, which
   * has no moderators.
   */
  canLowerHands?: boolean;
  onLowerHand?: (userId: string) => void;
  audienceHost?: AudienceModeHostControls | null;
  occupantModeration?: StageOccupantModeration;
  compactPeers?: boolean;
  ringWhenAlone?: boolean;
  fill?: boolean;
  onShapeChange?: (shape: CallStageShape) => void;
}) {
  const { t } = useTranslation();
  const wide = useLgUp();
  const phoneWidth = usePhoneWidth();
  // Where the collapsed bar goes: the composer's dock when one is mounted
  // around us, our own place otherwise. See `call-dock.tsx`.
  const dockPublish = useCallDockPublisher();
  const handActionsHere = useContext(HandBadgeActionsContext);
  const appColumn = useAppColumn();
  // For the floating self-preview, which is a camera like any other and so
  // follows the camera answer. It carries no button of its own: at 112px
  // there is no room for one, and the tiles that do carry it set the same
  // value for every camera on the stage, this one included.
  const selfFit = useVideoFit("camera");
  const joining = voiceState.status === "joining";
  // A DM with nobody else in it. Alone in a server Lobby is occupancy, not an
  // outgoing ring. Why we are alone is `call.phase`, and only "calling" rings.
  const callingOut =
    ringWhenAlone &&
    voiceState.status === "connected" &&
    voiceState.remotePeers.length === 0;
  const ringing = callingOut || (joining && ringWhenAlone);
  const call = usePrivateCall(
    voiceState,
    ringFaces.map((person) => person.id),
  );
  const soundsRing = callingOut && call.phase === "calling";
  const musicPlacement = useMusicPlacement();
  const musicPresence = useMusicStagePresence();
  const musicOnStage = musicPlacement === "stage" && musicPresence.active;
  const redesign = useRedesign();
  const roomView = showsRoomView({
    redesign,
    // A private call has the room view on its phone page and nowhere else.
    serverCall: serverId !== null || privateCall !== undefined,
    watchParty: watchPartyChrome || isWatchPartyChannel,
    wide: wide || phoneRoom,
  });
  const phoneSideways = usePhoneSideways();
  // Cameras and shares take the overlay bar. Music on the stage is a clip.
  const chromeExpanded = shouldShowExpandedStage(
    hasVideo,
    // A phone's room is not folded into the composer: the chat is its own
    // screen there, and a fold remembered from a wider window does not count.
    userCollapsed && !phoneRoom,
    ringing,
    roomView,
  );
  // Not in the room view: there the clip sits above the cards like a share
  // and the dock stays on the stage, so the stage is not "the picture only".
  const musicPictureOnly =
    !roomView &&
    isMusicPictureOnlyStage({
      musicOnStage,
      hasLiveVideo: hasVideo,
      ringing,
      watchPartyChrome,
    });
  const collapsed = !chromeExpanded && !musicPictureOnly;
  useEffect(() => {
    if (playOutgoingRingtone && soundsRing) {
      startSoundLoop("outgoingCall");
    } else {
      stopSoundLoop("outgoingCall");
    }
    return () => stopSoundLoop("outgoingCall");
  }, [soundsRing, playOutgoingRingtone]);
  const roster = voiceState.occupancy[channelId] ?? [];
  const rosterByPeerId = new Map(roster.map((p) => [p.peerId, p]));
  const handPositions = raisedHandPositions(roster);
  const meshQuality = useVoiceLinkQuality(voiceState.status !== "idle");
  // Only while this machine is the one presenting: the reading it acts on
  // is a *sender* limitation, which no viewer has.
  const uplinkStrained = useShareUplinkStrain(
    voiceState.isSharingScreen,
    videoQuality,
    voiceState.remotePeers.length,
    voiceState.roomTransport,
    // A camera on the same uplink legitimately takes a slice of the share, so
    // the rule has to expect a smaller screen ceiling rather than read it as
    // a weak link.
    voiceState.isCameraOn ? cameraBitrateFor(videoQuality) : 0,
  );
  // Operator-facing telemetry only: fps/bitrate/resolution/limitation-reason
  // for whoever is presenting or watching a screen share, beaconed to
  // GET /api/admin/metrics's streamQuality block. See the hook's own doc
  // comment for the cost bound and the sampling rule.
  useStreamQualityTelemetry(
    voiceState.status !== "idle",
    voiceState.roomTransport,
    currentUser?.id ?? null,
  );

  // The soundboard mute is offered only where a board exists: a server call
  // with the flag on (the call bar's button reads the same answer).
  const soundboardOn = useVoiceConfig(serverId).soundboard === true;
  const serverMuted = new Set(voiceState.serverMutedPeerIds);
  const selfServerMuted = voiceState.self?.serverMuted === true;
  const self: StagePerson | null = currentUser
    ? {
        key: "self",
        userId: currentUser.id,
        name: currentUser.displayName,
        avatarUrl: currentUser.avatarUrl,
        stream: voiceState.localCameraStream,
        speakingPeerId: voiceState.isMuted ? null : voiceState.peerId,
        muted: voiceState.isMuted,
        serverMuted: selfServerMuted,
        deafened: voiceState.isDeafened,
        handPosition: handPositions.get(currentUser.id) ?? null,
        connecting: false,
        isSelf: true,
      }
    : null;
  const remotes: StagePerson[] = voiceState.remotePeers.map((peer) => {
    const volumeKey = peer.userId ?? peer.peerId;
    const failed = peer.connectionState === "failed";
    return {
      key: peer.peerId,
      userId: peer.userId,
      soundboardUserId:
        soundboardOn && serverId && peer.userId ? peer.userId : undefined,
      name: peer.displayName ?? t("voice.share.someone"),
      avatarUrl: peer.avatarUrl ?? null,
      stream: peer.cameraStream,
      // The hook already never says a server-muted peer is talking; the
      // second check is so the ring cannot outlive that by one frame.
      speakingPeerId: serverMuted.has(peer.peerId) ? null : peer.peerId,
      muted: rosterByPeerId.get(peer.peerId)?.muted ?? false,
      serverMuted: serverMuted.has(peer.peerId),
      deafened: rosterByPeerId.get(peer.peerId)?.deafened ?? false,
      handPosition: peer.userId
        ? (handPositions.get(peer.userId) ?? null)
        : null,
      connecting: peer.connectionState !== "connected",
      failed,
      isSelf: false,
      volumeKey,
      volume: voiceState.peerVolumes[volumeKey] ?? 1,
      onSetVolume: onSetPeerVolume
        ? (volume: number) => onSetPeerVolume(volumeKey, volume)
        : undefined,
      // Only while this person's share is actually carrying sound. A second
      // slider for a silent share is a knob that moves nothing.
      shareVolume: voiceState.screenVolumes[volumeKey] ?? 1,
      onSetShareVolume:
        onSetScreenVolume && peer.screenAudioStream != null
          ? (volume: number) => onSetScreenVolume(volumeKey, volume)
          : undefined,
      onRetry:
        failed && onRetryPeer ? () => onRetryPeer(peer.peerId) : undefined,
      quality: peer.quality ?? meshQuality[peer.peerId] ?? null,
    };
  });

  const sharePeerIds = sharePeerIdsIncludingLocal(
    voiceState.screenSharePeerIds,
    voiceState.peerId,
    voiceState.localScreenStream !== null,
  );
  const advertisedTiles = collectScreenTiles({
    peerIds: sharePeerIds,
    localPeerId: voiceState.peerId,
    localName: currentUser?.displayName ?? t("voice.share.someone"),
    localStream: voiceState.localScreenStream,
    remotePeers: voiceState.remotePeers,
    fallbackName: t("voice.share.someone"),
    liveStream: voiceState.liveStream,
  });
  const readyHlsUrls = useLiveHlsReady(
    advertisedTiles
      .map((tile) => tile.hlsUrl)
      .filter((url): url is string => Boolean(url)),
  );
  // `resolveScreenTileSources` (`screen-stage.tsx`) is the other half of
  // PR 551 ("the SFU screen share is the one and only picture once a seat is
  // held"): that fix stopped a seated participant's OWN room from landing in
  // cinema mode, but this is the same room's ordinary grid, and a peer's
  // tile here carried `hlsUrl` regardless of anyone's seat. Once seated in
  // this watch party, every tile plays over the real WebRTC connection, so
  // the HLS viewer chrome (the live badge, the quality menu, the holding
  // screen) never mounts without one: it only ever ships inside the same
  // `HlsWatchPlayer`, so refusing the HLS source here refuses the chrome too.
  const screenTiles = resolveScreenTileSources(
    advertisedTiles,
    readyHlsUrls,
    watchPartyChrome,
  );
  const watchingHls = screenTiles.some((tile) => Boolean(tile.hlsUrl));
  // The own share, when its preview is hidden on this device, is not a tile:
  // the grid lays out only the pictures somebody can look at, and
  // `OwnShareStrip` carries the "still sharing" signal. Not under the watch
  // party's presenter stage, which draws the host's own share its own way
  // and never honoured the preference.
  const hidePreviewPref = useHideScreenPreview();
  const presenterStageOwnsShare =
    watchPartyChrome &&
    presenterStage !== undefined &&
    screenTiles.length === 1 &&
    screenTiles[0]?.isSelf === true;
  const ownShareHidden =
    hidePreviewPref &&
    !presenterStageOwnsShare &&
    screenTiles.some((tile) => tile.isSelf);
  const drawnScreenTiles = screensDrawnOnStage(screenTiles, ownShareHidden);
  // Who is on the big slot is asked of what is drawn. With nothing else on
  // the stage the hidden own share is still the one "being presented", so the
  // header keeps its sound and uplink status for the person sharing.
  const focusableTiles =
    drawnScreenTiles.length > 0 ? drawnScreenTiles : screenTiles;
  const focusedTile =
    focusableTiles.find(
      (tile) => tile.peerId === voiceState.focusedScreenPeerId,
    ) ?? focusableTiles[0];
  const screenStream = focusedTile?.stream ?? null;
  const presenterName = focusedTile?.presenterName;
  // Whose tile is on the big slot, which is not the same question as "am I
  // sharing": a presenter watching somebody else's share was being told they
  // were the one presenting.
  const focusedIsLocal =
    focusedTile != null && focusedTile.peerId === voiceState.peerId;

  /**
   * The share-audio slider for a tile, or nothing when there is nothing to
   * move: our own share, a silent one, or a caller that did not wire the
   * setter. Keyed on userId so the setting survives a reconnect.
   */
  /** Hiding a camera, or nothing for our own camera or an unwired caller. */
  function cameraHideControl(person: StagePerson) {
    if (person.isSelf || !onDismissCamera || !onWatchCamera) {
      return undefined;
    }
    const active = voiceState.dismissedCameraPeerIds.includes(person.key);
    return {
      active,
      onToggle: () =>
        active ? onWatchCamera(person.key) : onDismissCamera(person.key),
    };
  }

  /** The decline control for a tile, or nothing when the caller did not wire it. */
  function shareDismissControl(tile: ScreenShareTile) {
    if (tile.isSelf || !onDismissShare || !onWatchShare) {
      return undefined;
    }
    const active = voiceState.dismissedSharePeerIds.includes(tile.peerId);
    return {
      active,
      onToggle: () =>
        active ? onWatchShare(tile.peerId) : onDismissShare(tile.peerId),
    };
  }

  function shareAudioControl(tile: ScreenShareTile) {
    if (tile.isSelf) {
      return undefined;
    }
    const key = tile.userId ?? tile.peerId;
    const presenter = remotes.find((person) => person.volumeKey === key);
    const voice =
      presenter?.onSetVolume && !presenter.failed
        ? {
            volume: presenter.volume ?? 1,
            onSetVolume: presenter.onSetVolume,
          }
        : undefined;
    const share =
      !tile.hlsUrl && tile.hasAudio && onSetScreenVolume
        ? {
            volume: voiceState.screenVolumes[key] ?? 1,
            onSetVolume: (volume: number) => onSetScreenVolume(key, volume),
          }
        : undefined;
    // Our own account sharing from another device is still us: no row that
    // would mute our own clips.
    const soundboardUserId =
      soundboardOn &&
      serverId &&
      tile.userId &&
      tile.userId !== voiceState.self?.userId
        ? tile.userId
        : undefined;
    return voice || share || soundboardUserId
      ? { voice, share, soundboardUserId }
      : undefined;
  }
  // THE STAGE SAYS WHAT IS HAPPENING TO THE CALL (`stage-status.tsx`), under
  // the redesign. A watch party has its own words for all of it.
  const statusOn = redesign && !watchPartyChrome && !isWatchPartyChannel;
  /** The presenter's labels stay off the picture on a narrow stage. */
  const quietPresenter = statusOn && !wide;
  const pictureCarriesAudio = useReceivedShareAudio(
    focusedIsLocal ? null : screenStream,
  );
  // On the media server the sound of a share is a stream of its own, so the
  // picture's stream alone called every such share silent. Both looks.
  const shareAudioApart = useReceivedShareAudio(
    focusedIsLocal
      ? null
      : (voiceState.remotePeers.find(
          (peer) => peer.peerId === focusedTile?.peerId,
        )?.screenAudioStream ?? null),
  );
  const receivedShareHasAudio = pictureCarriesAudio || shareAudioApart;
  const focusedShareHasAudio = focusedIsLocal
    ? voiceState.isSharingScreenAudio
    : receivedShareHasAudio;
  const allPeople: StagePerson[] = [...(self ? [self] : []), ...remotes];
  // The right-click menu of a room card: the sidebar row's, built from the
  // same actions (`room-card-menu.ts`).
  const openProfile = useProfilePopover();
  const roomCardMenuFor: RoomCardMenuFor = (entry, anchor) => {
    const person = allPeople.find((candidate) => candidate.key === entry.key);
    if (!person) {
      return [];
    }
    const audienceSpeakers =
      audienceHost && voiceState.audience
        ? voiceState.audience.speakerUserIds
        : null;
    return roomCardMenuItems({
      t,
      userId: person.userId,
      name: person.name,
      isSelf: person.isSelf,
      serverMuted: person.serverMuted,
      handRaised: person.handPosition != null,
      volume: person.volume,
      onSetVolume: person.onSetVolume,
      moderation: occupantModeration,
      onLowerHand: canLowerHands ? onLowerHand : undefined,
      audience:
        audienceHost && audienceSpeakers && person.userId
          ? {
              action: audienceSpeakers.includes(person.userId)
                ? "silence"
                : rosterByPeerId.get(person.key)?.canSpeak === false
                  ? "allow"
                  : null,
              onSet: (userId, allowed) =>
                allowed
                  ? audienceHost.onAllow(userId)
                  : audienceHost.onSilence(userId),
            }
          : undefined,
      openProfile: () => {
        const element = anchor();
        if (element && person.userId) {
          openProfile(
            {
              id: person.userId,
              displayName: person.name,
              tag: null,
              avatarUrl: person.avatarUrl,
            },
            element,
          );
        }
      },
    });
  };
  const [pinnedTileId, setPinnedTileId] = useState(() =>
    stagePinnedKey(channelId),
  );
  // `audienceMode` used to be a landing view for a watch party's own seated
  // call: full-bleed HLS, no roster or mic controls. `shouldShowCinema`
  // refuses it outright once this IS that party's own room (see
  // `isWatchParty` there for the 2026-09-13 incident it caused — two
  // pictures, two soundtracks, two delays). The state and its effect stay in
  // case a non-watch-party room ever wants this landing view; they are inert
  // wherever a watch party channel is involved.
  const [audienceMode, setAudienceMode] = useState(watchingHls);
  useEffect(() => {
    if (watchingHls) {
      setAudienceMode(true);
    }
  }, [watchingHls]);
  const cinemaTile = screenTiles.find((tile) => Boolean(tile.hlsUrl));
  const showCinema = shouldShowCinema({
    live: Boolean(cinemaTile),
    audience: audienceMode,
    // See `seatedInWatchPartyRoom` and `isWatchPartyChannel`'s doc on
    // `CallStageProps`: `watchPartyChrome` alone can lag a fresh seat by a
    // render and briefly reopen "Entrar na chamada" for someone the party
    // bar's "Entrar no palco" already seated.
    isWatchParty: seatedInWatchPartyRoom(watchPartyChrome, isWatchPartyChannel),
  });
  const presenterPeerId = voiceState.liveStream?.presenterPeerId ?? null;
  const cinemaStagePeople = allPeople.map((person) => ({
    key: person.key,
    name: person.name,
    avatarUrl: person.avatarUrl,
    speakingPeerId: person.speakingPeerId,
    isHost:
      presenterPeerId != null &&
      (person.isSelf
        ? voiceState.peerId === presenterPeerId
        : person.key === presenterPeerId),
  }));
  // Whether the listener row is showing. Per device, and never reset by a
  // presenter change or a new share: see the preference module. It keeps the
  // storage key the rail used, because it is the same choice ("give the
  // picture the whole stage on this monitor") about the row that replaced it.
  // Read once on mount; the toggle is the only writer.
  const [stripOpen, setStripOpen] = useState(loadParticipantRailOpen);
  const toggleStrip = useCallback(() => {
    setStripOpen((open) => {
      saveParticipantRailOpen(!open);
      return !open;
    });
  }, []);
  useEffect(() => {
    setPinnedTileId(stagePinnedKey(channelId));
  }, [channelId]);
  /**
   * The whole layout, in one call: who is large, who is a chip, and whether
   * our own camera floats. See `stage-layout.ts` for the rules and for the
   * watch party that produced them.
   */
  const tileLimit = wide ? STAGE_TILE_LIMIT_WIDE : STAGE_TILE_LIMIT_NARROW;
  // Only a room with more pictures than places needs to know who is talking
  // to lay itself out; every other ring listens for itself.
  const speaking = useSpeakingPeers(
    drawnScreenTiles.length +
      allPeople.filter((person) => person.stream !== null).length >
      tileLimit,
  );
  const stage = planStage({
    screens: drawnScreenTiles.map((tile) => ({
      peerId: tile.peerId,
      isSelf: tile.isSelf,
    })),
    people: allPeople,
    pinnedTileId,
    // The grid is bounded, and the bound is the device's, not the room's: a
    // laptop draws twelve pictures and a phone six. Everything past it becomes
    // a chip in the strip, and its stream stops arriving a second later
    // because nothing is bound to it (`remote-video-delivery.ts`).
    tileLimit,
    speakingKeys: speaking,
  });
  const staged = insertMusicStageTile(stage.tiles, stage.featured, musicOnStage);
  const overflowKeys = useMemo(
    () => new Set(stage.overflowKeys),
    // The array is rebuilt on every render; only its contents decide.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stage.overflowKeys.join("|")],
  );
  const listeners = listenersOf(
    allPeople,
    drawnScreenTiles,
    voiceState.peerId,
    overflowKeys,
  );
  const anyVideo = hasVideo || musicOnStage;
  /**
   * The row exists only when somebody is in it, and only beside a stage.
   *
   * It reserves its own height AND the control bar's band below it, so an
   * empty row is not a blank strip: it is a hundred pixels taken off the
   * picture in a 1:1 call where nobody was ever going to be listed.
   *
   * Music-only skips it: those faces already sit on the call bar.
   */
  const showStrip =
    listeners.length > 0 && staged.tiles.length > 0 && !musicPictureOnly;

  // --- elapsed timer ------------------------------------------------------
  // Starts when the call genuinely has two ends, not while it is still
  // ringing; survives collapse/expand and navigation via the module map.
  const timerKey = voiceState.peerId
    ? callStartKey(channelId, voiceState.peerId)
    : null;
  const timerRunning =
    voiceState.status === "connected" && remotes.length > 0 && timerKey !== null;
  useEffect(() => {
    if (!timerRunning || !timerKey) {
      return;
    }
    markCallStarted(timerKey, Date.now());
  }, [timerRunning, timerKey]);
  const startedAt = timerKey ? callStartedAt(timerKey) : null;

  // --- fullscreen ---------------------------------------------------------
  const stageRef = useRef<HTMLDivElement>(null);
  const cinemaStageRef = useRef<HTMLDivElement>(null);
  const watchFullscreen = useWatchFullscreen(cinemaStageRef);
  const primaryVideoRef = useRef<WebkitFullscreenVideo>(null);
  // Any large picture at all, which since the stage became a grid of
  // publishers is exactly "is anybody publishing". The iPhone native-player
  // path needs one <video> to hand over, and the first tile is it.
  const hasPrimaryVideo = staged.tiles.length > 0 || (self?.stream ?? null) !== null;
  const cameraSoloIds = allPeople
    .filter((person) => person.stream !== null)
    .map((person) => cameraSoloId(person.key));
  const fullscreen = useStageFullscreen(
    stageRef,
    primaryVideoRef,
    hasPrimaryVideo,
    [
      ...voiceState.screenSharePeerIds,
      ...cameraSoloIds,
      ...(musicOnStage ? [MUSIC_STAGE_TILE_ID] : []),
    ],
  );
  // The control bar's PiP button: one share, chosen by `stagePipTarget` from
  // the tiles that registered a `<video>` that can go into PiP.
  const [pipVideos, setPipVideos] = useState<
    ReadonlyMap<string, HTMLVideoElement>
  >(() => new Map());
  const registerPipVideo = useCallback(
    (peerId: string, video: HTMLVideoElement) => {
      setPipVideos((current) => new Map(current).set(peerId, video));
      return () =>
        setPipVideos((current) => {
          if (current.get(peerId) !== video) {
            return current;
          }
          const next = new Map(current);
          next.delete(peerId);
          return next;
        });
    },
    [],
  );
  const pipOpenPeerId = usePictureInPictureKey(pipVideos);
  const pipTargetPeerId = stagePipTarget({
    candidates: screenTiles
      .map((tile) => tile.peerId)
      .filter((peerId) => pipVideos.has(peerId)),
    inPipPeerId: pipOpenPeerId,
    soloPeerId: fullscreen.soloPeerId,
    pinnedTileId,
    focusedPeerId: voiceState.focusedScreenPeerId,
  });
  const pipTargetVideo = pipTargetPeerId
    ? (pipVideos.get(pipTargetPeerId) ?? null)
    : null;
  const barPipRef = useRef<HTMLVideoElement | null>(null);
  barPipRef.current = pipTargetVideo;
  const barPip = usePictureInPicture(barPipRef, pipTargetVideo);
  useAutoPictureInPicture(pipTargetVideo);
  // What the pane around us is looking at. Only an expanded stage has a size
  // worth dragging, and only the stage knows whether it is one: `collapsed`
  // folds in a collapse this person toggled in here. `CallSplit` reads it to
  // decide whether to draw a divider at all.
  const shape: CallStageShape =
    fullscreen.isFullscreen || watchFullscreen.active
      ? "fullscreen"
      : collapsed
        ? "compact"
        : "expanded";
  useEffect(() => {
    onShapeChange?.(shape);
  }, [shape, onShapeChange]);
  // Fullscreen covers the channel list, so the stage speaks for the room
  // again there.
  // Phone held sideways with a picture on: the shell's columns step aside.
  // Any picture, not only a share: with the call's controls in the composer,
  // a camera left the full desktop layout on a 390px tall screen and pushed
  // the composer below it. Everything but the flag lives in the hook
  // (`use-immersive-stage.ts`).
  const immersive = useImmersiveStage({
    // Not with the video pane put away: there is no picture on screen to
    // take the window for.
    shareFocused:
      (phoneRoom ? phoneSideways : screenStream !== null || anyVideo) &&
      chromeExpanded &&
      !stageHidden,
    fullscreen: fullscreen.isFullscreen,
  });
  // A phone held sideways hides the channel list with the other columns, so
  // the list is not showing the room there even when it would be expanded.
  const roomInSidebar =
    roomListOnScreen && shape !== "fullscreen" && !immersive.immersive;
  // Not counted while the red error strip covers the notice: its 12 seconds
  // start when it can actually be seen.
  const reconnect = useCallReconnect(
    voiceState,
    statusOn ? stageStatus?.connection : undefined,
  );
  // Closed for this one share, by its stream: the next share says it again.
  const [soundStripClosedFor, setSoundStripClosedFor] =
    useState<MediaStream | null>(null);
  const ownShareSilent =
    statusOn &&
    voiceState.isSharingScreen &&
    voiceState.localScreenStream !== null &&
    !voiceState.isSharingScreenAudio;
  const ownSilentStrip =
    ownShareSilent && soundStripClosedFor !== voiceState.localScreenStream;
  // Settled, because in the mesh the sound of a healthy share lands on a
  // later renegotiation than its picture.
  const peerShareSilent = useSettled(
    statusOn &&
      !focusedIsLocal &&
      focusedTile !== undefined &&
      !focusedTile.hlsUrl &&
      screenStream !== null &&
      !receivedShareHasAudio &&
      !voiceState.dismissedSharePeerIds.includes(focusedTile.peerId),
    PEER_SILENT_SETTLE_MS,
  );
  const peerSilentStrip =
    peerShareSilent &&
    !ownSilentStrip &&
    // One thing at a time: a call on its way back has nothing to fix yet.
    reconnect === null &&
    soundStripClosedFor !== screenStream;
  const shareSoundReason =
    ownShareSilent &&
    SHARE_SOUND_NOTICES_CARRIED.some((key) => t(key) === voiceState.notice)
      ? voiceState.notice
      : null;
  // The strip answers for these from here on, and it reads the live share: the
  // notice is written once, so it outlives a second share that has sound.
  const noticeSaidByStrip =
    statusOn &&
    (SHARE_SOUND_NOTICES_REPLACED.some(
      (key) => t(key) === voiceState.notice,
    ) ||
      (voiceState.isSharingScreen &&
        SHARE_SOUND_NOTICES_CARRIED.some(
          (key) => t(key) === voiceState.notice,
        )));
  const notice = useVoiceNotice(
    voiceState.error || noticeSaidByStrip ? null : voiceState.notice,
  );
  const [bannerColumn, setBannerColumn] = useState<HTMLDivElement | null>(null);
  const [barEl, setBarEl] = useState<HTMLDivElement | null>(null);
  const [barPx, setBarPx] = useState(0);
  useEffect(() => {
    if (!barEl) {
      setBarPx(0);
      return;
    }
    const read = () => setBarPx(Math.round(barEl.getBoundingClientRect().height));
    read();
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(read);
    observer.observe(barEl);
    return () => observer.disconnect();
  }, [barEl]);
  // The notices float just above the bar. Over a floating bar they would sit
  // on each picture's row and take its taps, so the row lifts past them too.
  const [barNoticesEl, setBarNoticesEl] = useState<HTMLDivElement | null>(null);
  const [barNoticesPx, setBarNoticesPx] = useState(0);
  useEffect(() => {
    if (!barNoticesEl) {
      setBarNoticesPx(0);
      return;
    }
    const read = () =>
      setBarNoticesPx(Math.round(barNoticesEl.getBoundingClientRect().height));
    read();
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(read);
    observer.observe(barNoticesEl);
    return () => observer.disconnect();
  }, [barNoticesEl]);
  const [bannersPx, setBannersPx] = useState(0);
  useEffect(() => {
    if (!bannerColumn) {
      setBannersPx(0);
      return;
    }
    const read = () =>
      setBannersPx(Math.round(bannerColumn.getBoundingClientRect().height));
    read();
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(read);
    observer.observe(bannerColumn);
    return () => observer.disconnect();
  }, [bannerColumn]);
  // The strip is also where a failed peer's retry lives, and the list has no
  // such button, so a failure brings the strip back until it is fixed.
  const peerFailed = listeners.some((person) => person.failed);
  const stripInSidebar = roomInSidebar && !peerFailed;
  // A strip holding nobody but ourselves (a 1:1 call where the other person
  // is the picture) names one person, us, who is already in the bar.
  const stripOnlySelf = listeners.every((person) => person.isSelf);
  useEffect(() => {
    // Leaving the call takes the stage with it, and a pane still holding a
    // height for a stage that is gone is a gap where the transcript should be.
    return () => onShapeChange?.("none");
  }, [onShapeChange]);
  useEffect(() => {
    if (!showCinema && watchFullscreen.active) {
      watchFullscreen.exit();
    }
  }, [showCinema, watchFullscreen]);
  // Whatever names this call (the channel, the person in a DM) is the page
  // header's first line. Only where the header is out of sight, fullscreen,
  // does the stage say it again. Not a phone's landscape takeover: that one
  // folds the side columns away and leaves the header where it was.
  // Sideways with the room's list expanded, the app has also stood its
  // header down for the stage (`voiceStageOwnsHeader`), so the stage names it.
  const titleOnStage =
    shape === "fullscreen" || (immersive.immersive && roomListOnScreen);
  // THE CALL'S CONTROLS LIVE IN THE COMPOSER, whatever the stage shows. A
  // share or a camera used to swap them for a bar drawn over the picture,
  // so the strip a person had been using vanished the moment somebody
  // shared, and the picture lost a band of its height to that bar. Now the
  // strip stays and only the pictures change above it. The floating bar is
  // for where the composer is out of sight: fullscreen, and a page with no
  // composer to dock into. A watch party's own bar keeps its controls.
  // A phone held sideways keeps the controls on the picture whenever there
  // is one, takeover or not: with the chat brought back ("Mostrar o chat")
  // the composer has no room to carry them without crushing the picture.
  const shortWindow = useSmallLandscape();
  const smallLandscape = phoneRoom ? phoneSideways : shortWindow;
  const composerOutOfSight =
    fullscreen.isFullscreen ||
    watchFullscreen.active ||
    // A phone held sideways folds the chat away for the picture.
    immersive.immersive ||
    // Not with the video pane put away: the floating bar lives on the stage,
    // so the controls would have nowhere visible to be.
    (smallLandscape && anyVideo && chromeExpanded && !stageHidden) ||
    composerHidden;
  // THE ONE EXCEPTION, under the redesign's room view: the stage is the room
  // there (cards, cameras in them, a share above them), so the controls float
  // on it the way every other voice app draws a call, and the composer is
  // only the chat's. With the call hidden ("Esconder a call") they go back to
  // the composer, which is then the only place left to put them.
  const dockControls =
    !composerOutOfSight &&
    !(chromeExpanded && watchPartyChrome) &&
    // On a phone with the chat open under a shared screen the composer is back
    // on screen, and the picture is too short to carry the controls.
    !(
      roomView &&
      chromeExpanded &&
      !stageHidden &&
      (!phoneRoom || composerHidden)
    );
  /** The room has a phone's screen: people, the bar, and nothing over them. */
  const phonePage = phoneRoom && !fullscreen.isFullscreen;
  /** A shared screen over the open chat: the picture and not the people. */
  const phoneChatUnder =
    phonePage && !composerHidden && !stageHidden;
  /**
   * On a phone the room before joining and the call are one page, so joining
   * moves nobody: the roster's order, somebody whose sound is still coming up
   * on their card already, and our own card last.
   */
  const phonePeople = (): RoomCardEntry[] => {
    const seated = new Map(
      allPeople.map((person) => [
        person.key,
        roomCardEntry(person, roomCameraKeys.has(person.key)),
      ]),
    );
    const listed: RoomCardEntry[] = [];
    for (const person of roster) {
      const entry = seated.get(person.peerId);
      if (entry?.isSelf || person.userId === currentUser?.id) {
        continue;
      }
      seated.delete(person.peerId);
      listed.push(entry ?? rosterCardEntry(person, true));
    }
    const rest = [...seated.values()];
    return [
      // The large picture is one of them: not a second time under it.
      ...onePerPerson(
        [
          ...listed,
          // Nor the seat our own last tab left behind.
          ...rest.filter(
            (entry) => !entry.isSelf && entry.userId !== currentUser?.id,
          ),
        ],
        seatRank,
      ).filter(
        (entry) =>
          entry.key !== focusedCamera?.key &&
          (!focusedCamera?.userId || entry.userId !== focusedCamera.userId),
      ),
      ...rest.filter(
        (entry) => entry.isSelf && entry.key !== focusedCamera?.key,
      ),
    ];
  };
  /** A private call between two, on its phone page. */
  const privatePair =
    phonePage && privateCall !== undefined && ringFaces.length === 1;
  /**
   * A private call's page: who is here and, while they may still pick up, who
   * was called, in the conversation's own order so an answer moves nobody.
   */
  const privatePeople = (): RoomCardEntry[] => {
    const here = phonePeople();
    const others = here.filter((entry) => !entry.isSelf);
    const seated = new Set(others.map((entry) => entry.userId));
    const alone = call.phase !== "talking";
    const absent = ringFaces.flatMap((person): RoomCardEntry[] => {
      const declined = voiceState.callDeclinedUserIds.includes(person.id);
      const met = voiceState.callMetUserIds?.includes(person.id) ?? false;
      if (seated.has(person.id) || person.id === focusedCamera?.userId) {
        return [];
      }
      if (!alone && (met || !call.ringOpen)) {
        return [];
      }
      // On the way back from a drop nobody has left, and the stage says so.
      const note =
        reconnect === null
          ? absentNote({ phase: call.phase, declined, met })
          : null;
      return [
        {
          key: `called:${person.id}`,
          userId: person.id,
          name: person.displayName,
          avatarUrl: person.avatarUrl,
          speaking: false,
          muted: false,
          deafened: false,
          serverMuted: false,
          handPosition: null,
          connecting: false,
          isSelf: false,
          note: note ? t(note) : undefined,
          noteMore:
            note === "call.panel.calling" && call.busy.includes(person.id)
              ? t("call.phone.busy")
              : undefined,
          calling: note === "call.panel.calling",
        },
      ];
    });
    const place = new Map(ringFaces.map((person, at) => [person.id, at]));
    const at = (entry: RoomCardEntry) =>
      place.get(entry.userId ?? "") ?? ringFaces.length;
    return [
      ...[...others, ...absent].sort((a, b) => at(a) - at(b)),
      // Two people: our own face is the corner card, when there is one.
      ...(privatePair ? [] : here.filter((entry) => entry.isSelf)),
    ];
  };
  /** Nobody is coming: the page offers to ring again. */
  const ringAgain =
    phonePage && privateCall && reconnect === null && callingOut && !soundsRing
      ? privateCall.onRingAgain
      : undefined;
  // The button goes with the tap that pressed it.
  useFocusKept(privateCall ? (ringAgain ? "over" : "on") : null, () => [
    '[data-testid="stage-room-cards"] ul',
  ]);
  const dockComposer = dockControls && dockPublish !== null;
  // The control bar is drawn over the stage. Outside fullscreen the stage
  // keeps a band for it (a page with no composer); in fullscreen the bar
  // fades over the picture and each picture's row lifts above it instead.
  // Not under the party's own chrome, where the bar has no buttons.
  const barOverlay = !dockComposer && !watchPartyChrome;
  const barFloats = composerOutOfSight;
  const soloMusic = fullscreen.soloPeerId === MUSIC_STAGE_TILE_ID;
  const soloTile =
    fullscreen.soloPeerId === null ||
    isCameraSoloId(fullscreen.soloPeerId) ||
    soloMusic
      ? null
      : (screenTiles.find((tile) => tile.peerId === fullscreen.soloPeerId) ??
        null);
  // The presenter's own share in a watch party, for `presenterStage`: the
  // ordinary (non-fullscreen) path renders the grid, and the grid is where
  // a lone local share lives, so the swap happens ahead of it.
  const localShare = screenTiles.find((tile) => tile.isSelf) ?? null;
  const soloPersonKey = fullscreen.soloPeerId
    ? personKeyFromCameraSoloId(fullscreen.soloPeerId)
    : null;
  const soloPerson = soloPersonKey
    ? (allPeople.find((person) => person.key === soloPersonKey) ?? null)
    : null;
  // The people strip is on the stage. With the bar floating over the stage
  // (fullscreen, a phone held sideways, the chat hidden) the strip has to
  // stop above the bar's band, or it covers mute and hang-up.
  // Sideways with the chat shown and a track playing, the picture gives the
  // chat's music bar its height (`stageHeightClass`). The strip and the band
  // it keeps for the bar would take the rest, so the strip steps aside and
  // the bar floats on the picture.
  const musicGivesWay = smallLandscape && barFloats && !immersive.immersive;
  const chatMusic = useContext(ChatMusicContext);
  // THE ROOM STAGE (redesign): the cards stay the stage when a picture
  // arrives. A camera is drawn in its owner's card and a share takes the
  // space above a row of cards (`planRoomStage`). Not while one picture is
  // blown up, which is the solo view's job, and not with the music clip on
  // the stage, which `roomView` already rules out.
  const roomStage =
    roomView &&
    (!ringing || privateCall !== undefined) &&
    !soloPerson &&
    !soloTile &&
    !soloMusic;
  const roomPlan = planRoomStage(staged.tiles);
  // THE MUSIC ON THE ROOM STAGE: with no share above the cards, a track (on,
  // or just ended) or the open queue takes that space as `MusicStagePanel`,
  // and its mount tells App to leave the composer's bar out. Not collapsed or
  // hidden, where the composer is the only place left to show it. A share
  // keeps the space, so with one on the stage the music stays in the
  // composer's bar (no strip beside the share yet). The video on the stage
  // (`placement: "stage"`) is the panel too, with the video where the cover
  // was: drawn as a picture of its own it sent the controls to the chat.
  const stageMusic = useMusicDock();
  const musicShown =
    roomStage &&
    !collapsed &&
    !stageHidden &&
    (stageMusic.on || stageMusic.open || musicOnStage);
  // The shares only: the music is its own candidate below, never a grid tile.
  const roomShares = roomPlan.screens.filter((tile) => tile.kind === "screen");
  // WHICH TILE IS THE MAIN ONE. Any camera, share or the music can be pinned
  // to the space above the cards, for this viewer; the rest become cards in
  // the row. Unpinned: a share, then the music, then the room of cards.
  const roomFocus = planRoomFocus({
    // One face already has the page: a pin from a share that ended would
    // shrink it.
    pinnedTileId:
      privatePair && roomShares.length === 0 && !musicShown
        ? null
        : pinnedTileId,
    shareIds: roomShares.map((tile) => tile.id),
    cameraIds: allPeople
      .filter((person) => person.stream != null)
      .map((person) => cameraSoloId(person.key)),
    music: musicShown,
    musicId: MUSIC_STAGE_TILE_ID,
  });
  const musicPanel = roomStage && roomFocus.kind === "music";
  const phoneVideoLeads =
    phonePage &&
    roomStage &&
    musicOnStage &&
    stageMusic.listening &&
    roomShares.length === 0 &&
    pinnedTileId !== MUSIC_SHRUNK_PIN;
  // The music in the row, as a card, while something else is the main one.
  const musicCard = musicShown && !musicPanel;
  const focusedCamera =
    roomFocus.kind === "camera"
      ? (allPeople.find(
          (person) => cameraSoloId(person.key) === roomFocus.id,
        ) ?? null)
      : null;
  // Shares that are not the main one go in the row too, as cards.
  const rowShares =
    roomFocus.kind === "share"
      ? roomShares.filter(
          (tile) => roomFocus.id !== null && tile.id !== roomFocus.id,
        )
      : roomShares;
  const stageShares =
    roomFocus.kind === "share"
      ? roomFocus.id === null
        ? roomShares
        : roomShares.filter((tile) => tile.id === roomFocus.id)
      : [];
  // Our own camera beside exactly one other picture is the floating preview
  // on the ordinary stage (`selfPreview`). The room stage has no floating
  // preview: our camera is our card, like everybody else's. The pinned
  // camera is on the stage, so its owner's card is a plain card.
  const roomCameraKeys = new Set(
    stage.selfPreview && self?.stream
      ? [...roomPlan.cameraKeys, self.key]
      : roomPlan.cameraKeys,
  );
  if (focusedCamera) {
    roomCameraKeys.delete(focusedCamera.key);
  }
  // The first real camera in the row carries the stage's primary video
  // (iPhone fullscreen hands that one over). Not RoomCards' `first`: the
  // music card and row shares come before the people.
  const firstRowCameraKey =
    stageShares.length === 0 && !focusedCamera
      ? (allPeople.find((person) => roomCameraKeys.has(person.key))?.key ?? null)
      : null;
  // A shrunk player stays shrunk across songs, like any pin, until the card
  // is pressed or the queue is opened. Opening the queue (the dock's music
  // button, or the sidebar player before this stage mounted) is asking to see
  // it, so the music takes the stage back from whatever was pinned. Pinning
  // something else over an open queue closes it, so the dock button never
  // spends a press closing a queue nobody can see. Closing the queue gives
  // the stage back to what it took it from (a share, a pinned camera), unless
  // the viewer pinned something else meanwhile.
  const queueOpen = stageMusic.open;
  const pinnedForQueue = useRef(false);
  // The pin the queue replaced, or undefined when it replaced nothing.
  const pinBeforeQueue = useRef<string | null | undefined>(undefined);
  const musicPanelWas = useRef(musicPanel);
  useEffect(() => {
    const panelLeft = musicPanelWas.current && !musicPanel;
    musicPanelWas.current = musicPanel;
    if (!queueOpen) {
      const before = pinBeforeQueue.current;
      pinnedForQueue.current = false;
      pinBeforeQueue.current = undefined;
      if (before !== undefined && pinnedTileId === MUSIC_STAGE_TILE_ID) {
        setPin(before);
      }
      return;
    }
    if (!roomStage) {
      return;
    }
    if (!pinnedForQueue.current) {
      pinnedForQueue.current = true;
      if (!musicPanel) {
        // A shrunk player is not given back: opening the queue ends the shrink.
        pinBeforeQueue.current =
          pinnedTileId === MUSIC_SHRUNK_PIN ? undefined : pinnedTileId;
        setPin(MUSIC_STAGE_TILE_ID);
      }
      return;
    }
    // Only a pin of something else: a share taking the space keeps the queue,
    // which then lives in the composer's bar.
    if (panelLeft && pinnedTileId !== null && pinnedTileId !== MUSIC_STAGE_TILE_ID) {
      setMusicOpen(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queueOpen, roomStage, musicPanel, pinnedTileId]);
  /**
   * Our own camera, over the other person's page. Not over an open chat or
   * the Rádio's open queue: both are lists with buttons down to the bar.
   */
  const selfCorner =
    privatePair &&
    roomStage &&
    !phoneChatUnder &&
    !(musicPanel && stageMusic.open) &&
    self?.stream != null;
  const stripDrawn =
    !roomStage &&
    showStrip &&
    !(musicGivesWay && chatMusic && !peerFailed) &&
    // Beside an app the column is too short for a row of chips as well as a
    // picture and its bar; "N na chamada" on the picture says the count, and a
    // failed peer still brings the strip back for its retry.
    !(appColumn.active && !peerFailed) &&
    !soloPerson &&
    !soloTile &&
    !soloMusic &&
    !stripInSidebar &&
    !stripOnlySelf;
  // The "you are still sharing" row, for an own share whose preview is
  // hidden. Not while the own share is the picture on the stage (fullscreen
  // on it): that placeholder carries its own menu. It is a row of the stage's
  // flow, so a floating bar keeps its band under it exactly as under the
  // listener strip.
  const ownShareStripDrawn = ownShareHidden && !soloTile?.isSelf && !statusOn;
  // The rows under the picture (`stage-status.tsx`). Not while one picture is
  // blown up, nor where there is no height to spare for them.
  const stageRowsFit =
    statusOn &&
    !stageHidden &&
    !soloPerson &&
    !soloTile &&
    !soloMusic &&
    !fullscreen.isFullscreen &&
    !smallLandscape &&
    !appColumn.active;
  // Our hidden preview takes the picture's place when nothing else would.
  const hiddenPreviewOnStage =
    stageRowsFit &&
    roomStage &&
    ownShareHidden &&
    !musicPanel &&
    !focusedCamera &&
    stageShares.length === 0;
  const callStillUp =
    reconnect === "held" || reconnect === "alone" || reconnect === "unsure";
  // With faces only the cards fill the room stage and there is no "under the
  // picture"; the cards already make way for the banners instead.
  const roomPicture =
    hiddenPreviewOnStage ||
    Boolean(musicPanel) ||
    Boolean(focusedCamera) ||
    stageShares.length > 0;
  /**
   * On a phone "no sound" is a glyph on the picture and its words are a tap
   * away: the row took a line from the people, or from the open chat.
   */
  const [soundWordsOpen, setSoundWordsOpen] = useState(false);
  const soundGlyph = phonePage && peerSilentStrip;
  const stageRows =
    stageRowsFit &&
    (!roomStage || roomPicture) &&
    (callStillUp ||
      ownSilentStrip ||
      (peerSilentStrip && (!soundGlyph || soundWordsOpen)) ||
      voiceState.isSharingScreen ||
      ownShareHidden);
  // A short, wide window with the chat beside the call (a phone held sideways,
  // a small window): the bar floats, but it is as wide as the stage there and
  // covered the row of faces. It gets its own band instead.
  const barBand = statusOn && smallLandscape && !fullscreen.isFullscreen;
  const barReserve =
    barOverlay &&
    (!barFloats ||
      barBand ||
      phonePage ||
      stripDrawn ||
      ownShareStripDrawn ||
      (stageRows && !roomStage));
  // EVERY share carries its own control, including the only one in the call.
  //
  // This used to be `screenTiles.length > 1`, on the reasoning that a single
  // sharer already has the stage control and a second button would be new
  // chrome. What that left behind is a call where the only way to enlarge
  // somebody's screen is a small icon down in the control bar, and that bar
  // fades to `opacity-0` after three seconds of the pointer resting, which is
  // precisely what a person does while watching a screen share. Reported
  // verbatim as "nem consigo ampliar os compartilhamentos de tela de outros
  // usuarios". The channel stage never had this gap: `screen-share-view.tsx`
  // puts a fullscreen button on every share and answers a double click on the
  // video, and this is the same call in a different room.

  // --- video quality menu -------------------------------------------------
  // "Requested" rather than "open": the open state is derived, so turning the
  // camera off (or collapsing) takes the menu down with the button it hangs
  // from instead of leaving a popover anchored to nothing.
  const [qualityMenuRequested, setQualityMenuRequested] = useState(false);
  const qualityMenuOpen = videoQualityMenuOpen({
    requested: qualityMenuRequested,
    isCameraOn: voiceState.isCameraOn,
    isSharingScreen: voiceState.isSharingScreen,
    hasIncomingVideo: receivingVideo(voiceState),
    // The composer's strip carries the quality button whenever a picture is
    // on the stage, so it is not "collapsed" for this menu then: treating it
    // as collapsed closed the menu the moment it was asked to open.
    collapsed: (collapsed || dockComposer) && !(dockComposer && chromeExpanded),
  });
  // Cleared rather than merely ignored: a menu that was open when the camera
  // went off must not spring back open by itself when the camera returns.
  useEffect(() => {
    if (qualityMenuRequested && !qualityMenuOpen) {
      setQualityMenuRequested(false);
    }
  }, [qualityMenuRequested, qualityMenuOpen]);
  // --- video-player chrome -------------------------------------------------
  // With a stream on the stage (one picture alone, or a share in the grid) the
  // bar, the title overlay, the way back to the grid and each tile's corner
  // controls fade after a few idle seconds and come back on any pointer move,
  // key or touch; a tap on the picture toggles them on a phone. A grid of
  // cameras, an audio-only call, a collapsed stage and a presenter's own
  // picture keep the controls put, and so does anything in
  // `stageChromeHold` (a menu, the pointer on a control, keyboard focus on
  // one, a call that is not connected). Timing: `hooks/use-idle-chrome.ts`;
  // the rules: `stage-chrome.ts`.
  const reducedMotion = usePrefersReducedMotion();
  const autoHideSetting = useAutoHideStageControls();
  const [barHovered, setBarHovered] = useState(false);
  const [tileControlsHovered, setTileControlsHovered] = useState(false);
  const [tileFocused, setTileFocused] = useState(false);
  const [tileMenusOpen, setTileMenusOpen] = useState(0);
  const reportTileMenu = useCallback((open: boolean) => {
    setTileMenusOpen((count) => Math.max(0, count + (open ? 1 : -1)));
  }, []);
  const [barFocused, setBarFocused] = useState(false);
  // The same two holds for the call's controls in the composer's strip: a
  // pointer resting on them, or keyboard focus inside, keeps the stage's
  // notices and picture rows from fading under the person using them.
  const [dockHovered, setDockHovered] = useState(false);
  const [dockFocused, setDockFocused] = useState(false);
  // A control box that goes away cannot fire its own pointerleave or blur
  // (leaving fullscreen swaps the floating bar for the strip, and back), so
  // whichever one is not drawn lets go of its hold here.
  useEffect(() => {
    if (dockComposer) {
      setBarHovered(false);
      setBarFocused(false);
    } else {
      setDockHovered(false);
      setDockFocused(false);
    }
  }, [dockComposer]);
  const [sharePickerOpen, setSharePickerOpen] = useState(false);
  const isTransmitting = useVoiceTransmitting(inputMode === "push-to-talk");
  const pushToTalkHeld = isTransmitting && !voiceState.isMuted;
  // A stream owns the stage: one picture alone (focused, or the only one), or
  // a screen share anywhere on it. A grid of cameras with no share is people,
  // and people keep their controls.
  const streamOnStage =
    soloPerson !== null ||
    soloTile !== null ||
    soloMusic ||
    staged.tiles.length === 1 ||
    staged.tiles.some((tile) => tile.kind === "screen");
  const ownPictureOnly = soloPerson
    ? soloPerson.isSelf
    : soloTile
      ? soloTile.isSelf
      : focusedIsLocal ||
        (!soloMusic &&
          !musicOnStage &&
          staged.tiles.length === 1 &&
          stage.tiles[0]?.isSelf === true);
  // Beside an app the bar is the call's only set of controls and sits in its
  // own band under the picture, so fading it leaves an empty band and a
  // person who cannot find mute (`app_pane_layout_v2`).
  // Set while the video is put away: the errors and notices go there.
  const hiddenStageNotices = useContext(HiddenStageNoticesContext);
  // With the stage off screen no pointer can wake faded chrome, and the
  // notices fade with it.
  const chromeMayHide = !appColumn.active && !stageHidden && !phonePage && stageChromeMayHide({
    autoHideSetting,
    expanded: chromeExpanded && anyVideo,
    streamOnStage,
    ownPictureOnly,
  });
  const chromeHold = stageChromeHold({
    menuOpen: qualityMenuOpen || tileMenusOpen > 0,
    sharePickerOpen,
    pointerOverControls: barHovered || tileControlsHovered || dockHovered,
    keyboardFocusInControls: barFocused || tileFocused || dockFocused,
    pushToTalkHeld,
    connected: voiceState.status === "connected",
    error: Boolean(voiceState.error),
    // The strip as shown, not the notice as set: closed or timed out, it no
    // longer holds the stage up.
    notice: notice.shown !== null,
    peerFailed: remotes.some((person) => person.failed),
  });
  const chrome = useIdleChrome(chromeMayHide, chromeHold !== null);
  const wakeChrome = chrome.wake;
  const chromeClass = idleChromeClassName({
    hidden: chrome.hidden,
    reducedMotion,
  });
  // Something a person has to notice happened (muted by a moderator, somebody
  // arrived, a hand went up, a hotkey mute): show the controls for one idle
  // period rather than letting it change nothing anywhere on screen.
  const attentionKey = stageChromeAttentionKey({
    isMuted: voiceState.isMuted,
    isDeafened: voiceState.isDeafened,
    serverMuted: voiceState.self?.serverMuted === true,
    canSpeak: voiceState.canSpeak,
    peerCount: voiceState.remotePeers.length,
    handsUp: (voiceState.voiceChannelId
      ? (voiceState.occupancy[voiceState.voiceChannelId] ?? [])
      : []
    ).filter((person) => person.handRaisedAt != null).length,
  });
  const attentionSeen = useRef(attentionKey);
  useEffect(() => {
    if (attentionSeen.current !== attentionKey) {
      attentionSeen.current = attentionKey;
      wakeChrome();
    }
  }, [attentionKey, wakeChrome]);
  // In real fullscreen focus can sit on the body, outside the stage's own key
  // handler, so a key press there would reveal nothing.
  useEffect(() => {
    if (!fullscreen.isFullscreen || !chromeMayHide) {
      return;
    }
    window.addEventListener("keydown", wakeChrome);
    return () => window.removeEventListener("keydown", wakeChrome);
  }, [fullscreen.isFullscreen, chromeMayHide, wakeChrome]);
  // The screen picker is the browser's, and it takes the pointer with it: a
  // bar that hid while it was up would still be gone on the way back.
  const startScreenShareWithPicker = useMemo(
    () =>
      onStartScreenShare
        ? async (intent?: { preferBrowserTab?: boolean }) => {
            setSharePickerOpen(true);
            try {
              await onStartScreenShare(intent);
            } finally {
              setSharePickerOpen(false);
            }
          }
        : undefined,
    [onStartScreenShare],
  );
  // A touch tap is a down and an up that did not travel. Anything that moved
  // (a scroll on the listener row, a drag on the self preview) is activity.
  const touchDownRef = useRef<{ x: number; y: number } | null>(null);
  // The hover holds, settled from the element under the pointer on every move
  // and every `pointerover` across the stage. The enter and leave handlers on
  // the bar, the overlay and the way back still set them as the pointer
  // crosses, but they cannot clear a hover whose node was removed under the
  // pointer (the mute button swaps its icon on the click that pressed it),
  // which pinned the bar for the rest of the stream (`chromeHoverAt`). A
  // target outside the stage's own DOM is a portal (a menu, a tooltip) that
  // React bubbles here; it says nothing about the stage, so it is left alone.
  const syncChromeHover = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (
      event.pointerType === "touch" ||
      !(event.target instanceof Node) ||
      !event.currentTarget.contains(event.target)
    ) {
      return;
    }
    const hover = chromeHoverAt(event.target);
    if (hover.controls !== barHovered) {
      setBarHovered(hover.controls);
    }
    if (hover.tileControls !== tileControlsHovered) {
      setTileControlsHovered(hover.tileControls);
    }
    // The composer's strip is never inside the stage, so a pointer here is
    // not on it. Its own leave is lost the same way when mute swaps its icon.
    if (dockHovered) {
      setDockHovered(false);
    }
  };
  const onStagePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch") {
      touchDownRef.current = { x: event.clientX, y: event.clientY };
      return;
    }
    chrome.wake();
  };
  const onStagePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== "touch") {
      return;
    }
    const down = touchDownRef.current;
    touchDownRef.current = null;
    const travelled =
      down === null ||
      Math.hypot(event.clientX - down.x, event.clientY - down.y) > 10;
    if (!travelled && tapIsOnStage(event.target)) {
      chrome.toggle();
      return;
    }
    chrome.wake();
  };
  // A press that lands on the faded bar only wakes it. The pointerdown wakes
  // the chrome, so by the click the bar is no longer hidden: the click has to
  // remember that its press started hidden, or a tap on a phone (no hover to
  // wake it first) hit the invisible hang-up button.
  const pressStartedHiddenRef = useRef(false);
  const isWakePress = useCallback(() => pressStartedHiddenRef.current, []);
  const swallowPressWhileHidden = (event: SyntheticEvent) => {
    const isClick = event.type === "click";
    if (isClick ? !pressStartedHiddenRef.current : !chrome.isHidden()) {
      if (!isClick) {
        pressStartedHiddenRef.current = false;
      }
      return;
    }
    if (isClick) {
      pressStartedHiddenRef.current = false;
    } else {
      pressStartedHiddenRef.current = true;
    }
    event.preventDefault();
    event.stopPropagation();
    chrome.wake();
  };
  const onBarBlur = (event: ReactFocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setBarFocused(false);
    }
  };

  // --- draggable self-preview --------------------------------------------
  const [pipCorner, setPipCorner] = useState<PipCorner>("br");
  const [pipDrag, setPipDrag] = useState<{ x: number; y: number } | null>(null);
  const onPipPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) {
      return;
    }
    setPipDrag({ x: event.clientX - rect.left, y: event.clientY - rect.top });
  };
  const onPipPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!pipDrag) {
      return;
    }
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) {
      return;
    }
    setPipDrag({ x: event.clientX - rect.left, y: event.clientY - rect.top });
  };
  const onPipPointerUp = () => {
    if (!pipDrag) {
      return;
    }
    const rect = stageRef.current?.getBoundingClientRect();
    if (rect) {
      setPipCorner(nearestCorner(pipDrag.x, pipDrag.y, rect.width, rect.height));
    }
    setPipDrag(null);
  };
  // Dropped over a share or the Rádio, it lands beside it instead.
  const selfPipCorner =
    roomFocus.kind === "share" || roomFocus.kind === "music"
      ? phoneCornerOffStage(pipCorner, phoneSideways)
      : pipCorner;
  const cornerInset = phoneCornerInset(remotes.some((person) => person.stream != null));
  const pipStyle: CSSProperties | undefined = pipDrag
    ? {
        left: pipDrag.x,
        top: pipDrag.y,
        transform: "translate(-50%, -50%)",
      }
    : selfCorner
      ? {
          ...(selfPipCorner.endsWith("l")
            ? { left: cornerInset.side }
            : { right: cornerInset.side }),
          ...(selfPipCorner === "tl"
            ? { top: cornerInset.top.left }
            : selfPipCorner === "tr"
              ? { top: cornerInset.top.right }
              : { bottom: `calc(var(--call-bar-h, 4.5rem) + ${cornerInset.bottom + (ownShareStripDrawn ? 48 : 0)}px)` }),
        }
      : undefined;

  // Still ringing, and in another call: one line, whoever it is about.
  const busyLine = soundsRing ? busyWords(t, call.busy, ringFaces) : null;
  const aloneLine = callingOut ? aloneWords(t, call.phase, ringFaces) : null;
  // One line has room for one thing. Between two people the news is where
  // they are; in a group it is about some of them, and the ring is the state.
  const statusLine = joining
    ? t("call.panel.connecting")
    : busyLine && ringFaces.length === 1
      ? busyLine
      : aloneLine;
  // Between two people the line itself says who declined.
  const declinedChips =
    callingOut && call.phase === "declined" && ringFaces.length === 1
      ? []
      : declinedNames;

  const pushToTalk = inputMode === "push-to-talk";
  const pushToTalkBlocked = voiceState.isMuted || voiceState.isDeafened;
  // The room as the roster describes it, which is where the hands are.
  const roomParticipants = voiceState.voiceChannelId
    ? (voiceState.occupancy[voiceState.voiceChannelId] ?? [])
    : [];
  const showMeshWarning =
    !voiceState.usingSfu && voiceState.remotePeers.length >= MESH_VOICE_WARNING;

  // A pin is now "make that tile the wide one", not a second layout: the
  // stage is a grid either way, and the pinned tile takes the whole first row.
  const setPin = (tileId: string | null) => {
    setPinnedTileId(tileId);
    rememberStagePinnedKey(channelId, tileId);
  };
  const togglePin = (tileId: string) => {
    setPin(pinnedTileId === tileId ? null : tileId);
  };
  // On a phone a tap makes a picture the large one, and the tapped card is gone.
  useFocusKept(
    phonePage ? (pinnedTileId ?? "people") : null,
    (view, previous) =>
      view === "people"
        ? [
            `[data-pin-id="${CSS.escape(previous)}"] button`,
            '[data-testid="stage-room-cards"] [data-testid="tile-click-target"]',
            '[data-testid="stage-room-cards"] ul',
          ]
        : ['[data-testid="room-cards-stage"]'],
  );
  const toggleCameraFullscreen = (key: string) => {
    fullscreen.toggleScreen(cameraSoloId(key));
  };

  // The people on the slim bar: faces, names, hands and the music dock. Built
  // here rather than in the collapsed branch because the control bar lays it
  // out as the leading cell of its own row (see `CallControls`, collapsed).
  const collapsedLeading = collapsed || dockComposer ? (
    (() => {
      const people =
        roster.length > 0
          ? roster.map((person) => {
              const remote = remotes.find((r) => r.key === person.peerId);
              const isSelf = person.peerId === voiceState.peerId;
              return {
                key: person.peerId,
                isSelf,
                userId: person.userId,
                // Never for ourselves, and not in a DM or with the board off.
                soundboardUserId:
                  !isSelf && soundboardOn && serverId
                    ? person.userId
                    : undefined,
                displayName: person.displayName,
                avatarUrl: person.avatarUrl,
                speakingPeerId: isSelf
                  ? (self?.speakingPeerId ?? null)
                  : person.peerId,
                volume: remote?.volume,
                onSetVolume: remote?.onSetVolume,
                shareVolume: remote?.shareVolume,
                onSetShareVolume: remote?.onSetShareVolume,
                failed: remote?.failed,
                onRetry: remote?.onRetry,
              };
            })
          : allPeople.map((person) => ({
              key: person.key,
              isSelf: person.isSelf,
              userId: person.userId,
              soundboardUserId: person.isSelf
                ? undefined
                : person.soundboardUserId,
              displayName: person.name,
              avatarUrl: person.avatarUrl,
              speakingPeerId: person.speakingPeerId,
              volume: person.volume,
              onSetVolume: person.onSetVolume,
              shareVolume: person.shareVolume,
              onSetShareVolume: person.onSetShareVolume,
              failed: person.failed,
              onRetry: person.onRetry,
            }));
      const peopleLine = collapsedPeopleLine({
        connected: voiceState.status === "connected",
        callingOut,
        // While the ring view fills the stage it says Calling in large type;
        // the strip under it names the people instead of saying it again.
        statusLine:
          dockComposer && !collapsed && ringing && stage.tiles.length === 0
            ? null
            : statusLine,
        peopleLabel: collapsedPeopleLabel(
          people.map((person) => person.displayName),
          (count) => t("call.panel.inCall", { count }),
        ),
      });
      return (
        <div className="flex h-9 min-w-0 items-center gap-2 pointer-coarse:h-10">
          <OccupantFaces faces={people} />
          {/* The names give way, the clock does not: on a phone the clock
              was the part cut to "0:...". Two columns, so the line is never
              narrower than the clock however long the call has run, and a
              hand queue beside it on a narrow strip takes its room from the
              names, not from under the clock. */}
          {/* A phone's page header carries the count and the clock. */}
          {phoneRoom && statusLine === null && declinedNames.length === 0 ? (
            <span className="flex-1" />
          ) : (
          <p
            className="grid min-w-min flex-1 grid-cols-[minmax(0,max-content)_max-content] items-center text-sm leading-none text-text"
            role="status"
          >
            <span className="min-w-0 truncate">
              {peopleLine}
              {declinedChips.map((name) => (
                <span key={name} className="ml-2 text-warning">
                  {t("call.panel.declined", { name })}
                </span>
              ))}
            </span>
            <CallDuration
              running={timerRunning}
              startedAt={startedAt}
              className="ml-2 shrink-0 tabular-nums text-text-tertiary"
            />
          </p>
          )}
          {/* With a picture on the stage the strip carries the full queue
              above its row (lower and allow included), so not this one too. */}
          {!(dockComposer && chromeExpanded) && (
          <RaisedHandQueue
            compact
            participants={roomParticipants}
            selfUserId={voiceState.self?.userId ?? null}
            audience={
              audienceHost && voiceState.audience
                ? {
                    busy: audienceHost.busy,
                    onAllow: audienceHost.onAllow,
                    speakerUserIds: voiceState.audience.speakerUserIds,
                  }
                : null
            }
          />
          )}
        </div>
      );
    })()
  ) : null;

  // How far the stage's control row stands above its one-line height: zero
  // until a narrow stage folds the pill onto a second line (see the pill in
  // `CallControls`). The strip's reserve for the bar grows by this much,
  // because the strip is stacked above the bar and would otherwise cover the
  // pill's top line, which is where mute and raise hand go; so does the
  // self-preview's bottom corner, for the same reason.
  const [controlRowExtraPx, setControlRowExtraPx] = useState(0);
  const controlRowRef = useCallback((node: HTMLDivElement | null) => {
    if (!node || typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(() => {
      const rem =
        Number.parseFloat(getComputedStyle(document.documentElement).fontSize) ||
        16;
      setControlRowExtraPx(
        Math.max(0, Math.round(node.offsetHeight - STAGE_CONTROL_ROW_REM * rem)),
      );
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
      setControlRowExtraPx(0);
    };
  }, []);

  // The bar's notices: drawn above the floating bar, or, when the controls
  // are docked in the composer, at the bottom of the stage they talk about.
  // The red strip, or the one-line notice when there is no error. Drawn on
  // the stage, or beside the chat while the video is put away.
  const errorStrip = (
    <>
      {voiceState.error && (
        <div
          role="alert"
          data-voice-error
          // Solid, not a wash: it sits over video, and red text on 15% red
          // over a bright picture could not be read.
          className="pointer-events-auto flex flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-danger-soft px-3 py-1 text-center text-xs text-on-danger-soft"
        >
          <span>{voiceState.error}</span>
          {/* Every microphone error is fixed by picking another microphone,
              so the banner carries the door to where that happens. */}
          {voiceState.errorKind === "connection" && (
            <button
              type="button"
              data-voice-error-check
              className="rounded-md bg-danger/20 px-2 py-0.5 font-semibold text-on-danger-soft hover:bg-danger/30"
              onClick={() => requestConnectionCheck()}
            >
              {t("connection.check")}
            </button>
          )}
          {/* Sound is the only part of a capture that can fail on its own and
              take the picture with it. One click puts the share back, minus
              the thing that broke it, and it has to be a click: the picker
              already spent this attempt's user activation. */}
          {voiceState.screenShareAudioFailed && onShareWithoutSound && (
            <button
              type="button"
              data-voice-error-share-silent
              className="rounded-md bg-danger/20 px-2 py-0.5 font-semibold text-on-danger-soft hover:bg-danger/30"
              onClick={onShareWithoutSound}
            >
              {t("voice.control.shareWithoutSound")}
            </button>
          )}
          {voiceState.errorKind === "mic" && (
            <button
              type="button"
              data-voice-error-settings
              className="rounded-md bg-danger/20 px-2 py-0.5 font-semibold text-on-danger-soft hover:bg-danger/30"
              onClick={() => requestSettingsSection("voice")}
            >
              {t("voice.error.openVoiceSettings")}
            </button>
          )}
          {onDismissError && (
            <button
              type="button"
              data-voice-error-dismiss
              aria-label={t("common.close")}
              title={t("common.close")}
              // 32px: a target a thumb can hit.
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-on-danger-soft hover:bg-danger/20"
              onClick={onDismissError}
            >
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          )}
        </div>
      )}
      {!voiceState.error && (
        <VoiceNoticeBar notice={notice.shown} onClose={notice.hide} stacked />
      )}
    </>
  );

  const barNotices = (
    <>
      <MicFallbackNotice
        micFallback={voiceState.micFallback}
        visible={!chrome.hidden}
        onDismiss={onDismissMicFallbackNotice}
      />
      <MicNotice kind={voiceState.micNotice ?? null} visible={!chrome.hidden} />
      {onRepairAudio && onDismissAudioHealthPrompt ? (
        <AudioHealthNotice
          prompt={voiceState.audioHealthPrompt ?? null}
          visible={!chrome.hidden}
          onRepair={onRepairAudio}
          onDismiss={onDismissAudioHealthPrompt}
        />
      ) : null}
      <ShareGameCaptureNotice
        hint={voiceState.shareCaptureHint}
        visible={!chrome.hidden}
      />
      {/* The strip under the picture carries the same words and button. */}
      <MacShareAudioPermissionNotice
        visible={
          !chrome.hidden && !(ownSilentStrip && (stageRows || stageHidden))
        }
      />
      <CapacityNotice
        voiceChannelId={voiceState.voiceChannelId}
        transport={voiceState.roomTransport}
        roseFrom={voiceState.capacityRoseFrom}
        visible={!chrome.hidden}
      />
      {/* The old look's tip: the redesign shows no unsolicited hint. */}
      <CinemaHint visible={screenStream !== null && !redesign} />
      {/* Linux only (see `lib/linux-share-audio-hint.ts`): next to the
          share button, before the picker opens, since that is where the
          question actually gets asked. Gone once the share is already
          running, since by then the picker has already been answered. */}
      <LinuxShareAudioHint
        visible={
          !chrome.hidden &&
          Boolean(onStartScreenShare) &&
          !voiceState.isSharingScreen
        }
        isDesktopShell={isDesktopApp()}
      />
    </>
  );

  const ownSilentRow = ownSilentStrip ? (
    <OwnShareNoSoundStrip
      serverId={serverId}
      reason={shareSoundReason}
      onShareAgain={stageStatus?.onShareAgain}
      onDismiss={() => setSoundStripClosedFor(voiceState.localScreenStream)}
    />
  ) : null;
  const shareQualities = availableVideoQualities({
    participantCount: voiceState.remotePeers.length + 1,
    hlsLive: voiceState.liveStream !== null,
  });
  // Among the rows where there are any, so it never covers the picture. In
  // fullscreen and the other stages without rows it goes with the banners.
  const reconnectRow = callStillUp ? (
    <ReconnectStrip
      state={reconnect}
      onRetry={stageStatus?.onRetryConnection}
      onCheck={requestConnectionCheck}
    />
  ) : null;
  const reconnectOnPicture = reconnect === "lost" && roomStage && roomPicture;
  const reconnectCard =
    reconnect === "lost" || reconnect === "away" ? (
      <ReconnectCard
        state={reconnect}
        over={
          reconnectOnPicture
            ? "picture"
            : reconnect === "lost" && !roomStage && drawnScreenTiles.length > 0
              ? "inset"
              : "stage"
        }
        onRetry={
          stageStatus && socketIsDown(stageStatus.connection)
            ? stageStatus.onRetryConnection
            : undefined
        }
        onCheck={requestConnectionCheck}
      />
    ) : null;
  // On a phone one row at a time goes under the picture: while the no-sound
  // row is up, the quality is in "Mais" and stopping is the bar's Tela tile.
  const qualityRow =
    voiceState.isSharingScreen && !(phoneWidth && ownSilentRow !== null);
  const stageRowsNode = stageRows ? (
    <div
      data-stage-rows=""
      className={cn(
        "flex shrink-0 flex-col gap-2",
        !roomStage && "px-3 pb-2",
        STAGE_LAYER.menus,
      )}
    >
      {reconnectRow}
      {ownSilentRow}
      {peerSilentStrip && presenterName && (!soundGlyph || soundWordsOpen) && (
        <PeerShareNoSoundStrip
          name={presenterName}
          whole={soundGlyph}
          onDismiss={() =>
            soundGlyph
              ? setSoundWordsOpen(false)
              : setSoundStripClosedFor(screenStream)
          }
        />
      )}
      {ownShareHidden && !hiddenPreviewOnStage && (
        <HiddenPreviewStrip onShow={() => setHideScreenPreview(false)} />
      )}
      {qualityRow && (
        <ShareQualityRow
          quality={coerceVideoQuality(videoQuality, shareQualities)}
          qualities={shareQualities}
          onQualityChange={onVideoQualityChange}
          frameRate={screenFrameRate ?? DEFAULT_SCREEN_FRAME_RATE}
          onFrameRateChange={onScreenFrameRateChange}
          onOpenMenu={() => setQualityMenuRequested(true)}
          onStop={onStopScreenShare}
        />
      )}
    </div>
  ) : null;

  /** The chat has a phone's page: mute and leave sit in its header. */
  const talkOnly = phonePage && dockComposer && !pushToTalk;
  const controls = (
    <CallControls
      talkOnly={talkOnly}
      voiceState={voiceState}
      serverId={serverId}
      rowRef={controlRowRef}
      collapsed={collapsed || dockComposer}
      videoOnStage={dockComposer && chromeExpanded}
      leading={collapsedLeading}
      // The room view is a stage with or without a picture, so the way back
      // from "Recolher" stays on the menu after the last camera goes off.
      canExpand={(hasVideo || roomView) && !phoneRoom}
      userCollapsed={userCollapsed}
      fullscreenAvailable={fullscreen.available && chromeExpanded}
      isFullscreen={fullscreen.isFullscreen}
      onToggleFullscreen={fullscreen.toggle}
      pip={chromeExpanded && barPip.available ? barPip : null}
      onToggleMute={onToggleMute}
      onToggleCamera={onToggleCamera}
      videoQuality={videoQuality}
      screenFrameRate={screenFrameRate}
      onVideoQualityChange={onVideoQualityChange}
      onScreenFrameRateChange={onScreenFrameRateChange}
      qualityMenuOpen={qualityMenuOpen}
      onQualityMenuOpenChange={(open) => {
        setQualityMenuRequested(open);
        // The panel is drawn at page level, so leaving the bar for it fired
        // no pointerleave; a pick unmounts it under the pointer. Let go of
        // the hover holds rather than keep the stage awake for good.
        if (!open) {
          setBarHovered(false);
          setDockHovered(false);
        }
      }}
      watchingHls={watchingHls}
      hlsDelaySeconds={voiceState.liveStream?.delaySeconds ?? 20}
      onStartScreenShare={startScreenShareWithPicker}
      onStopScreenShare={onStopScreenShare}
      onToggleCollapsed={() => onSetCollapsed(!userCollapsed)}
      onLeave={onLeave}
      pushToTalk={pushToTalk}
      pushToTalkBlocked={pushToTalkBlocked}
      isTransmitting={isTransmitting}
      pushToTalkKeyLabel={pushToTalkKeyLabel}
      windowFocused={windowFocused}
      onPushToTalk={onPushToTalk}
      onToggleRaisedHand={onToggleRaisedHand}
      canLowerHands={canLowerHands}
      onLowerHand={onLowerHand}
      audienceHost={audienceHost}
    />
  );

  if (showCinema && cinemaTile?.hlsUrl) {
    return (
      <div
        ref={cinemaStageRef}
        data-testid="call-stage-cinema"
        className={cn(
          "relative shrink-0 overflow-hidden bg-black",
          fill || watchFullscreen.active
            ? "h-full min-h-0"
            : STAGE_HEIGHT_TALL,
        )}
      >
        <CinemaStage
          hlsUrl={cinemaTile.hlsUrl}
          cameraHlsUrl={cinemaTile.cameraHlsUrl ?? null}
          cameraHasVideo={cinemaTile.cameraHasVideo}
          cameraHasVoiceAudio={cinemaTile.cameraHasVoiceAudio}
          delaySeconds={cinemaTile.delaySeconds ?? voiceState.liveStream?.delaySeconds}
          mode={
            cinemaTile.mode ??
            hlsModeOf(
              voiceState.liveStream,
            )
          }
          partTargetMs={
            cinemaTile.partTargetMs ??
            hlsPartTargetMs(
              voiceState.liveStream,
            )
          }
          mediaTitle={title}
          communityName={serverName}
          coverUrl={serverIconUrl}
          viewerCount={allPeople.length}
          audience={allPeople.map((person) => ({
            key: person.key,
            name: person.name,
            avatarUrl: person.avatarUrl,
          }))}
          stagePeople={cinemaStagePeople}
          canJoin
          onJoin={() => setAudienceMode(false)}
          fullscreen={{
            active: watchFullscreen.active,
            toggle: watchFullscreen.toggle,
            chatOverlay: watchFullscreen.chatOverlay,
            toggleChatOverlay: watchFullscreen.toggleChatOverlay,
          }}
        />
      </div>
    );
  }

  // `@container`: the bar breaks on its OWN width, not the window's. Inside
  // the composer it is as wide as the chat column, which at 1024px with the
  // member list open is about 450px, far too narrow for one row even though
  // the viewport is `lg`. The tiers are in `CallControls`.
  const dockedBar = (
    <div
      data-testid="call-stage-collapsed"
      className="@container flex flex-col gap-1.5"
      onPointerEnter={(event) => {
        if (event.pointerType !== "touch") {
          setDockHovered(true);
        }
      }}
      onPointerLeave={() => setDockHovered(false)}
      onFocusCapture={(event) => setDockFocused(isKeyboardFocus(event.target))}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setDockFocused(false);
        }
      }}
    >
      {/* The collapsed stage (an audio-only call) draws none of the bar's
          notices and no notice strip, so the one about the microphone itself
          rides in the bar. On a docked expanded stage `barNotices` has it. */}
      {collapsed && (
        <MicNotice kind={voiceState.micNotice ?? null} visible={!chrome.hidden} />
      )}
      {showsDockedShareError(collapsed, voiceState) && voiceState.error && (
        <DockedShareError
          message={voiceState.error}
          audioFailed={voiceState.screenShareAudioFailed}
          onShareWithoutSound={onShareWithoutSound}
        />
      )}
      {controls}
    </div>
  );
  const composerDock = dockPublish ? (
    <CallDockPortal channelId={channelId} publish={dockPublish}>
      {/* The bar is drawn from a store, in the composer, outside this tree,
          so the hand actions (sticky hands) have to travel with it. */}
      <HandBadgeActionsContext.Provider value={handActionsHere}>
        {talkOnly ? controls : dockedBar}
      </HandBadgeActionsContext.Provider>
    </CallDockPortal>
  ) : (
    <div className="border-b border-border bg-surface-0 px-3 py-2">
      <div className="rounded-[var(--radius-card)] border border-border-strong bg-surface-2 px-3 py-2.5">
        {dockedBar}
      </div>
    </div>
  );

  if (collapsed && watchPartyChrome) {
    return null;
  }
  if (collapsed) {
    return composerDock;
  }

  // RingView already says Connecting/Calling at centre stage. A video-call
  // ring puts our own camera on the stage instead, so the overlay still has to
  // carry that line. The composer's strip under the stage already says who is
  // in the call, Calling or Connecting, and who declined.
  const overlayStatus =
    // On a phone's room the page header says it, over nobody's face.
    (ringing && stage.tiles.length === 0) || dockComposer || phonePage
      ? null
      : (statusLine ??
        (roomInSidebar
          ? null
          : t("call.panel.inCall", { count: remotes.length + 1 })));

  /**
   * The grid of pictures. The ordinary stage draws every tile in it; the
   * redesign's room stage draws only the shares here and keeps cameras in
   * their owners' cards (`planRoomStage`).
   */
  const stageGrid = (
    gridTiles: typeof staged.tiles,
    gridFeatured: boolean,
    // The room stage: a share can be pinned over the music and the cameras
    // even when it is the only picture, and a pinned one can be unpinned.
    roomPins = false,
  ) => {
    const columns = stageGridColumns(gridTiles.length, wide);
    const clickFull = tileClickFullscreens(gridTiles.length);
    const lead =
      redesign && !wide && !roomPins && !watchPartyChrome
        ? narrowStageLead(gridTiles, pinnedTileId)
        : null;
    const grid = (
      <ul
        data-testid="stage-grid"
        data-columns={lead ? lead.columns : columns}
        data-stage-lead={lead ? (lead.beside ? "beside" : "under") : undefined}
        className={cn(
          "grid h-full w-full",
          lead && "stage-lead",
          // One publisher owns the stage edge to edge, the way a single
          // share always has. Padding is what separates tiles from each
          // other, so with nothing to separate it is only a border of
          // wasted picture.
          gridTiles.length > 1 && "gap-2 p-2",
          // The redesign's picture is a rounded well with the page round it.
          // The room stage already keeps that margin (`RoomCards`).
          gridTiles.length === 1 && statusOn && !roomPins && "p-3",
          gridTiles.length > 1 && roomPins && "redesign:p-0",
        )}
        style={lead ? ({ "--lead-columns": lead.columns, "--lead-rest": lead.rest } as CSSProperties) : {
          gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
          // The featured row (a pin, or the one screen a crowded room
          // is watching) gets twice the height of the rows under it.
          // Without it a share at the top of a three-row grid is a third
          // of the stage, which is not "featured" in any useful sense.
          gridTemplateRows: gridFeatured ? "minmax(0, 2fr)" : undefined,
          // Equal rows for the rest. Without this they size to content,
          // and a tile whose picture is absolutely positioned has none.
          gridAutoRows: "minmax(0, 1fr)",
        }}
      >
        {gridTiles.map((tile, index) => {
          const wideRow = !lead && gridFeatured && index === 0 && columns > 1;
          const videoRef = index === 0 ? primaryVideoRef : undefined;
          const pinned = pinnedTileId === tile.id;
          if (tile.kind === "music") {
            return (
              <li
                key={tile.id}
                className={cn(
                  "relative min-h-0 overflow-hidden bg-surface-0",
                  gridTiles.length > 1 && "rounded-xl",
                  wideRow && "col-span-full",
                )}
              >
                <MusicStageTile
                  title={musicPresence.title}
                  addedByUserId={musicPresence.addedByUserId}
                  addedByName={musicPresence.addedByName}
                  voiceState={voiceState}
                  clickToFullscreen={clickFull}
                  onToggleFullscreen={() =>
                    fullscreen.toggleScreen(MUSIC_STAGE_TILE_ID)
                  }
                  className="h-full w-full"
                />
              </li>
            );
          }
          if (tile.kind === "screen") {
            const screenTile = screenTiles.find(
              (candidate) => candidate.peerId === tile.key,
            );
            if (!screenTile) {
              return null;
            }
            return (
              <li
                key={tile.id}
                className={cn(
                  "relative min-h-0 overflow-hidden bg-black",
                  gridTiles.length > 1 && cn("rounded-xl", CALL_TILE_REDESIGN.rounded),
                  statusOn &&
                    cn(
                      "bg-[color:var(--call-picture-bg)]",
                      CALL_TILE_REDESIGN.rounded,
                    ),
                  wideRow && "col-span-full",
                )}
              >
                <ScreenTileFrame
                  tile={screenTile}
                  videoRef={videoRef}
                  isFullscreen={false}
                  stageFullscreen={fullscreen.isFullscreen}
                  showName
                  clickToFullscreen={clickFull}
                  onToggleFullscreen={() => {
                    // Keep the header's "X is presenting" line pointing
                    // at the share the person just acted on.
                    onFocusScreenShare?.(screenTile.peerId);
                    fullscreen.toggleScreen(screenTile.peerId);
                  }}
                  onPin={
                    gridTiles.length > 1 || roomPins
                      ? () => togglePin(tile.id)
                      : undefined
                  }
                  pinned={pinned}
                  registerPipVideo={registerPipVideo}
                  audio={shareAudioControl(screenTile)}
                  dismissed={shareDismissControl(screenTile)}
                  className="h-full w-full"
                  mediaTitle={title}
                  communityName={serverName}
                  coverUrl={serverIconUrl}
                />
              </li>
            );
          }
          const person = allPeople.find(
            (candidate) => candidate.key === tile.key,
          );
          if (!person) {
            return null;
          }
          return (
            <CameraTile
              key={tile.id}
              person={person}
              videoRef={videoRef}
              youLabel={t("voice.tile.you")}
              wideRow={wideRow}
              rounded={gridTiles.length > 1}
              clickToFullscreen={clickFull}
              onToggleFullscreen={() => toggleCameraFullscreen(person.key)}
              onPin={
                gridTiles.length > 1
                  ? () => togglePin(tile.id)
                  : undefined
              }
              pinned={pinned}
              hidden={cameraHideControl(person)}
            />
          );
        })}
      </ul>
    );
    // Always there under the redesign, so a tile joining or leaving never
    // remounts the pictures.
    return redesign ? (
      <div className={lead ? "stage-lead-box" : "contents"}>{grid}</div>
    ) : (
      grid
    );
  };

  return (
    <WakePressContext.Provider value={isWakePress}>
    <TileMenuHoldContext.Provider value={reportTileMenu}>
    <div
      ref={stageRef}
      data-testid="call-stage"
      // Read by the split: the composer gives up no room for the controls
      // while they float on the stage.
      data-bar-floats={barFloats ? "" : undefined}
      data-music-picture={musicPictureOnly ? "" : undefined}
      // Read by the split: a share gets the height to be read on a phone.
      data-video-stays={phoneVideoLeads ? "" : undefined}
      // So does the music's video on a phone's page: it stays in sight with the
      // chat open. Asked without `stageHidden`, which this mark decides.
      data-share-leads={
        statusOn && ((!wide && stageShares.length > 0) || phoneVideoLeads) ? "" : undefined
      }
      data-chrome-hidden={chrome.hidden ? "true" : "false"}
      className={cn(
        "relative shrink-0 overflow-hidden border-b border-ink-4/60 bg-ink redesign:border-[color:var(--card-border)] redesign:bg-[color:var(--call-stage-bg)]",
        // The chat is a page away, so there is nothing below to be ruled off.
        phonePage && !phoneChatUnder && "border-b-0",
        // The pointer goes with the controls, as in every player. `!` and the
        // descendant selector because the tiles set their own cursors, and the
        // pointer has to be gone over the picture whoever owns that element.
        chrome.hidden && "cursor-none [&_*]:!cursor-none",
        fullscreen.isFullscreen
          ? fullscreen.mode === "element"
            ? "h-full max-h-none"
            : // In-page fullscreen. `fixed inset-0` rather than a viewport
              // height unit because on an iPhone those overshoot the visible
              // area and hide the exit control under Safari's toolbar, which
              // is how somebody gets stuck in a fullscreen they cannot leave.
              `fixed inset-0 ${STAGE_LAYER.fullscreen} h-auto max-h-none`
          : fill
            ? // The divider owns the number now. `min-h-0` rather than a
              // floor, because the floor is enforced in `clampSplit` against
              // the live pane: a second one here would fight it.
              "h-full min-h-0"
            : stageHeightClass({
                // A room of more than four cards needs the picture's height:
                // four cards to a row in the short stage are thumbnails. So
                // does the music panel, a cover and a row of cards under it.
                anyVideo:
                  anyVideo ||
                  musicPanel ||
                  (roomView && redesign && !ringing && listeners.length > 4),
                musicPictureOnly,
                // Sideways with the chat beside the floating bar, not under
                // the takeover, where the chat is not on screen at all.
                musicGivesWay,
                screenShare: drawnScreenTiles.length > 0,
              }),
      )}
      onPointerMove={(event) => {
        // Touch "moves" are scrolls and drags, answered on pointer up.
        if (event.pointerType !== "touch") {
          chrome.wake();
        }
        syncChromeHover(event);
      }}
      onPointerOver={syncChromeHover}
      onPointerOut={(event) => {
        if (
          isInsideTileControls(event.target) &&
          !isInsideTileControls(event.relatedTarget)
        ) {
          setTileControlsHovered(false);
        }
      }}
      // A picture's row fades with the bar, and a tap on it while faded only
      // wakes it, as the bar's does: on a phone (no hover) the first tap on
      // an invisible mute or fullscreen used to act.
      onPointerDownCapture={(event) => {
        if (isInsideTileControls(event.target)) {
          swallowPressWhileHidden(event);
        }
      }}
      onClickCapture={(event) => {
        if (isInsideTileControls(event.target)) {
          swallowPressWhileHidden(event);
        }
      }}
      // A press that only woke the controls may end without a click (a drag
      // on the volume slider). Let go once it is over, after any click it
      // makes, so later keyboard or assistive changes are not ignored.
      onPointerUpCapture={() => {
        if (pressStartedHiddenRef.current) {
          window.setTimeout(() => {
            pressStartedHiddenRef.current = false;
          }, 0);
        }
      }}
      onPointerCancelCapture={() => {
        pressStartedHiddenRef.current = false;
      }}
      onPointerDown={onStagePointerDown}
      onPointerUp={onStagePointerUp}
      onPointerCancel={() => {
        touchDownRef.current = null;
      }}
      onKeyDownCapture={chrome.wake}
      onFocusCapture={(event) => {
        chrome.wake();
        // Keyboard focus on a tile's own control holds the stage like focus on
        // the bar does; a mouse press on one does not.
        if (isInsideTileControls(event.target)) {
          setTileFocused(isKeyboardFocus(event.target));
        }
      }}
      onBlurCapture={(event) => {
        if (
          isInsideTileControls(event.target) &&
          !isInsideTileControls(event.relatedTarget)
        ) {
          setTileFocused(false);
        }
      }}
      // Read by the strip's reserve and the self-preview's bottom corners.
      style={
        {
          "--call-row-extra": `${controlRowExtraPx}px`,
          "--stage-banners": `${bannersPx}px`,
          "--call-bar-h": barOverlay ? `${barPx || 72}px` : "0px",
          // Lifted over a floating bar, unless the reserve below the strip
          // already keeps the pictures above it.
          "--tile-row-lift":
            barOverlay && barFloats && !barReserve
              ? `${(barPx || 72) + barNoticesPx}px`
              : "0px",
        } as CSSProperties
      }
    >
      {/* --- the stage's content -------------------------------------------
          One rule, whatever the transport carried it: a picture is a tile and
          a listener is a chip. `stage-layout.ts` decides which is which; this
          only draws it. Nothing is mounted twice, so the number of live
          `<video>` elements is exactly the number of pictures on screen, which
          is what the SFU's delivery rule reads (`remote-video-delivery.ts`).
      */}
      {/* THE BANNERS ARE ONE COLUMN. The room-nearly-full warning, the red
          error strip and the notice each used to pin itself to the top on its
          own, so two at once drew on top of each other and the warning, on
          the higher layer, took the strip's close button. Stacked here they
          cannot overlap, and the column's measured height (`--stage-banners`
          on the stage) is what the title overlay and every tile's control row
          step down by, however many lines the strip wraps to. */}
      <div
        ref={setBannerColumn}
        data-stage-banners=""
        className={cn(
          "pointer-events-none absolute inset-x-0 top-0 flex flex-col",
          STAGE_LAYER.badges,
        )}
      >
        {showMeshWarning && (
          <p className="bg-warning-soft px-3 py-1 text-center text-xs text-on-warning-soft">
            {t("voice.meshWarning")}
          </p>
        )}
      {!hiddenStageNotices && errorStrip}
        {reconnectRow && !stageRows && (
          <div className="pointer-events-auto px-3 pt-3">{reconnectRow}</div>
        )}
      </div>
      <div className="flex h-full w-full flex-col">
        {/* With the bar floating (fullscreen, a phone held sideways) the
            pictures start below the banner column while it shows: a
            picture's row is capped at its own top, and under the red strip
            the top picture's controls could not be tapped. Docked, the rows
            sit at each picture's bottom, so a passing notice does not push
            every picture down and back. */}
        <div
          className={cn(
            "relative min-h-0 flex-1",
            barFloats && "pt-[var(--stage-banners,0px)]",
          )}
        >
          {soloPerson ? (
            /* One camera alone on the stage, from a click on its tile or from
               its own button. The stage is already fullscreen; this only
               decides what is on it. */
            <PrimaryTile
              person={soloPerson}
              videoRef={primaryVideoRef}
              isFullscreen
              onToggleFullscreen={() => toggleCameraFullscreen(soloPerson.key)}
              onPin={() => togglePin(cameraSoloId(soloPerson.key))}
              pinned={pinnedTileId === cameraSoloId(soloPerson.key)}
            />
          ) : soloMusic ? (
            <MusicStageTile
              title={musicPresence.title}
              addedByUserId={musicPresence.addedByUserId}
              addedByName={musicPresence.addedByName}
              voiceState={voiceState}
              isFullscreen
              onToggleFullscreen={() => fullscreen.toggleScreen(MUSIC_STAGE_TILE_ID)}
              className="h-full w-full bg-surface-0"
            />
          ) : soloTile && soloTile.isSelf && watchPartyChrome && presenterStage ? (
            presenterStage(soloTile.stream)
          ) : soloTile ? (
            /* The same for a share. Switching between the two costs no
               platform call, which is why they share one solo id. */
            <ScreenTileFrame
              tile={soloTile}
              videoRef={primaryVideoRef}
              isFullscreen
              stageFullscreen={fullscreen.isFullscreen}
              showName
              onToggleFullscreen={() => fullscreen.toggleScreen(soloTile.peerId)}
              registerPipVideo={registerPipVideo}
              audio={shareAudioControl(soloTile)}
              dismissed={shareDismissControl(soloTile)}
              className="h-full w-full bg-black"
              mediaTitle={title}
              communityName={serverName}
              coverUrl={serverIconUrl}
            />
          ) : roomStage ? (
            <RoomCards
              youLabel={t("voice.tile.you")}
              menuFor={roomCardMenuFor}
              phone={
                phonePage
                  ? {
                      // Nor in a private call, which has nobody to invite.
                      joining: joining || privateCall !== undefined,
                      solo: privatePair,
                      // The page's header has the name, except sideways.
                      nameless: privatePair && !phoneSideways,
                      stageOnly: phoneChatUnder && roomPicture,
                      pictureLabel: focusedCamera
                        ? cameraLabel(t, focusedCamera)
                        : undefined,
                      picture:
                        hiddenPreviewOnStage
                          ? "panel"
                          : musicPanel
                          ? queueOpen && (stageMusic.listening || !stageMusic.on)
                            ? "queue"
                            : "fit"
                          : roomPicture
                            ? "video"
                            : undefined,
                    }
                  : undefined
              }
              below={stageRowsNode}
              stageOverlay={
                reconnectOnPicture ? (
                  reconnectCard
                ) : soundGlyph && stageRowsFit && presenterName ? (
                  <PeerShareNoSoundGlyph
                    name={presenterName}
                    open={soundWordsOpen}
                    onToggle={() => setSoundWordsOpen((open) => !open)}
                  />
                ) : undefined
              }
              stage={
                hiddenPreviewOnStage ? (
                  <HiddenPreviewCard onShow={() => setHideScreenPreview(false)} />
                ) : musicPanel ? (
                  <MusicStagePanel
                    channelId={channelId}
                    voiceState={voiceState}
                    onToggleFullscreen={() => fullscreen.toggleScreen(MUSIC_STAGE_TILE_ID)}
                    onShrink={() => setPin(MUSIC_SHRUNK_PIN)}
                    videoOnly={phoneChatUnder}
                    phone={
                      phonePage ? (phoneSideways ? "sideways" : "upright") : undefined
                    }
                  />
                ) : focusedCamera ? (
                  <ul className="h-full w-full">
                    <CameraTile
                      person={focusedCamera}
                      videoRef={primaryVideoRef}
                      youLabel={t("voice.tile.you")}
                      rounded
                      onToggleFullscreen={() => toggleCameraFullscreen(focusedCamera.key)}
                      onPin={() => togglePin(cameraSoloId(focusedCamera.key))}
                      pinned
                      hidden={cameraHideControl(focusedCamera)}
                      className="h-full w-full"
                    />
                  </ul>
                ) : stageShares.length > 0 ? (
                  stageGrid(stageShares, false, true)
                ) : undefined
              }
              people={[
                ...(musicCard ? [roomTileEntry(MUSIC_STAGE_TILE_ID)] : []),
                ...rowShares.map((tile) => roomTileEntry(roomShareKey(tile.id))),
                ...(phonePage
                  ? privateCall
                    ? privatePeople()
                    : phonePeople()
                  : allPeople.map((person) =>
                      roomCardEntry(person, roomCameraKeys.has(person.key)),
                    )),
              ]}
              renderCamera={(entry, style, className) => {
                if (entry.key === MUSIC_STAGE_TILE_ID) {
                  return (
                    <MusicRoomCard
                      key={entry.key}
                      channelId={channelId}
                      voiceState={voiceState}
                      style={style}
                      className={className}
                      onExpand={() => setPin(MUSIC_STAGE_TILE_ID)}
                    />
                  );
                }
                const shareId = roomShareId(entry.key);
                if (shareId !== null) {
                  const screenTile = screenTiles.find(
                    (candidate) => candidate.peerId === shareId,
                  );
                  if (!screenTile) {
                    return null;
                  }
                  return (
                    <li
                      key={entry.key}
                      style={style}
                      className={cn(
                        className,
                        "relative min-h-0 overflow-hidden rounded-xl bg-black",
                        CALL_TILE_REDESIGN.rounded,
                      )}
                    >
                      <ScreenTileFrame
                        tile={screenTile}
                        isFullscreen={false}
                        showName
                        onToggleFullscreen={() => {
                          onFocusScreenShare?.(screenTile.peerId);
                          fullscreen.toggleScreen(screenTile.peerId);
                        }}
                        onPin={() => togglePin(shareId)}
                        pinned={false}
                        registerPipVideo={registerPipVideo}
                        audio={shareAudioControl(screenTile)}
                        dismissed={shareDismissControl(screenTile)}
                        className="h-full w-full"
                        mediaTitle={title}
                        communityName={serverName}
                        coverUrl={serverIconUrl}
                      />
                    </li>
                  );
                }
                const person = allPeople.find(
                  (candidate) => candidate.key === entry.key,
                );
                if (!person) {
                  return null;
                }
                return (
                  <CameraTile
                    key={entry.key}
                    person={person}
                    // The first picture is the stage's primary video when
                    // no share took that slot.
                    videoRef={
                      person.key === firstRowCameraKey ? primaryVideoRef : undefined
                    }
                    youLabel={t("voice.tile.you")}
                    rounded
                    onToggleFullscreen={() => toggleCameraFullscreen(person.key)}
                    onPin={
                      privatePair && !roomPicture
                        ? undefined
                        : () => togglePin(cameraSoloId(person.key))
                    }
                    tapToPin={phonePage && !(privatePair && !roomPicture)}
                    hidden={cameraHideControl(person)}
                    style={style}
                    className={className}
                  />
                );
              }}
            />
          ) : watchPartyChrome &&
            presenterStage &&
            localShare &&
            // ONLY WHEN OURS IS THE ONLY SHARE (Farol, 2026-09-14). This used
            // to fire on `localShare` alone, so a co-host or an invited guest
            // sharing at the same time as the host lost their picture off the
            // stage entirely the moment the host's own share substituted the
            // presenter's monitor-and-activity layout for the grid. A watch
            // party with more than one screen up is rare but not refused
            // anywhere upstream (guests, `docs/plans/WATCH_PARTY_GUESTS.md`),
            // so the grid — which already draws every tile, ours included —
            // is what a second share falls back to correctly.
            screenTiles.length === 1 ? (
            presenterStage(localShare.stream)
          ) : staged.tiles.length > 0 ? (
            stageGrid(staged.tiles, staged.featured)
          ) : ringing ? (
            <RingView
              faces={ringFaces}
              joining={joining}
              pulsing={joining || soundsRing}
              label={
                joining
                  ? t("call.panel.connecting")
                  : (aloneLine ?? t("call.panel.calling"))
              }
              note={busyLine}
            />
          ) : (
            /* Nobody is publishing. Not an empty box: the people who ARE here,
               large, in the middle. It is the same room the strip describes,
               and the state a voice call spends most of its life in. */
            <RoomView
              people={listeners}
              youLabel={t("voice.tile.you")}
              othersOnly={ownShareHidden}
              cards={redesign}
              menuFor={roomCardMenuFor}
            />
          )}
          {/* Picking one stream and clicking away from it used to leave no
              obvious way back — reported verbatim, 2026-09-27, as counter-
              intuitive and even obscure. The corner minimize button and
              Escape (above) both still work; this is the same exit spelled
              out in words, drawn every time one picture is alone on the
              stage rather than only on hover, so it survives an idle mouse,
              a touch device and a person who never noticed the small icon. */}
          {(soloPerson || soloTile) && (
            <button
              type="button"
              data-testid="stage-show-all-streams"
              data-call-chrome="back"
              data-chrome-hidden={chrome.hidden ? "true" : "false"}
              className={cn(
                // Below the banner column, not over the strip's own buttons.
                "absolute left-1/2 top-[calc(0.75rem+var(--stage-banners,0px))] flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-ink/80 px-3 py-1.5 text-xs font-medium text-paper shadow-lg ring-1 ring-ink-4/60 hover:bg-ink-2",
                STAGE_LAYER.badges,
                // Fades with the rest of the overlay (it is the same group:
                // a stream alone on the stage with a pill across its top is
                // the bar problem again). Still pressable while faded, and a
                // press then only brings it back, like the bar.
                chromeClass,
              )}
              onPointerEnter={(event) => {
                if (event.pointerType !== "touch") {
                  setBarHovered(true);
                }
              }}
              onPointerLeave={() => setBarHovered(false)}
              onFocus={(event) => setBarFocused(isKeyboardFocus(event.target))}
              onBlur={() => setBarFocused(false)}
              onPointerDownCapture={swallowPressWhileHidden}
              onClickCapture={swallowPressWhileHidden}
              onClick={() => {
                if (fullscreen.soloPeerId !== null) {
                  fullscreen.toggleScreen(fullscreen.soloPeerId);
                }
              }}
            >
              <LayoutGrid aria-hidden="true" className="h-3.5 w-3.5" />
              {t("voice.stage.showAllStreams")}
            </button>
          )}
          {!reconnectOnPicture && reconnectCard}
        </div>
        {ringAgain && (
          <div className="flex shrink-0 justify-center px-3 pb-3">
            <Button size="lg" data-testid="call-ring-again" onClick={ringAgain}>
              <Icon icon={PhoneOutgoing} kind="object" size="md" />
              {t("call.phone.ringAgain")}
            </Button>
          </div>
        )}
        {!roomStage && stageRowsNode}
        {ownShareStripDrawn && (
          <OwnShareStrip
            onShowPreview={() => setHideScreenPreview(false)}
            className={STAGE_LAYER.menus}
          />
        )}
        {/* The strip: everybody the stage did not take. Skipped while one
            picture is alone on the stage (that is what "alone" means) and
            while nobody is publishing at all, because then the room view above
            is already showing these same faces, larger. */}
        {stripDrawn && (
          <ListenerStrip
            people={listeners.map((person) => ({
              key: person.key,
              userId: person.userId,
              soundboardUserId: personAudioTracks(person)?.soundboardUserId,
              name: person.name,
              avatarUrl: person.avatarUrl,
              speakingPeerId: person.speakingPeerId,
              muted: person.muted,
              serverMuted: person.serverMuted,
              isSelf: person.isSelf,
              volume: person.volume,
              onSetVolume: person.onSetVolume,
              failed: person.failed,
              onRetry: person.onRetry,
            }))}
            limit={wide ? STRIP_LIMIT_WIDE : STRIP_LIMIT_NARROW}
            open={stripOpen}
            onToggle={toggleStrip}
            youLabel={t("voice.tile.you")}
            compact={compactPeers}
            /* Above the control bar in the stacking order, because the bar is
               a full-width box that deliberately keeps its pointer events even
               while faded (`use-idle-chrome.ts`), and its gradient reaches up
               over this row. Without this a chip is drawn and cannot be
               pressed, which is the worst of both. */
            className={STAGE_LAYER.menus}
          />
        )}
        {/* THE BAR'S OWN TERRITORY, whatever the stage is showing. The
            pictures, the strip and the room view all stop above it, so every
            picture's control row (at its bottom edge, like a player's) is
            never under the bar's box, which keeps the pointer across its
            whole width. Measured, not guessed (`--call-bar-h`): it grows with
            the home indicator and with every line the control row folds
            onto. The same in fullscreen, so nothing moves on the way in. */}
        {barReserve && (
          <div
            aria-hidden="true"
            data-testid="call-stage-bar-reserve"
            className="h-[var(--call-bar-h,4.5rem)] shrink-0"
          />
        )}
      </div>

      {/* Self-preview: our own camera, floating, in the one shape that earns
          it — somebody else is publishing exactly one picture, so the stage
          belongs to them (`stage-layout.ts`). Hidden while our own camera is
          the thing blown up: a preview of the picture filling the screen. */}
      {self && !soloPerson?.isSelf && (selfCorner || (stage.selfPreview && !roomStage)) && (
        <div
          data-call-tile={self.name}
          data-call-pip=""
          role="group"
          aria-label={t("call.stage.selfPreview")}
          className={cn(
            "absolute touch-none overflow-hidden rounded-lg bg-ink-3 shadow-lg ring-1 ring-ink-4/80",
            // One rung under every picture's control row: on a short phone
            // the preview can sit on a letterboxed share's bottom row, and
            // the row's buttons have to stay pressable on top of it.
            STAGE_LAYER.reactions,
            // `sm:` reads the window, and in that short one the stage is half of it.
            selfCorner
              ? "w-24 rounded-[var(--call-tile-radius)] shadow-[var(--shadow-2)]"
              : barBand ? "w-24" : compactPeers ? "w-24 sm:w-32" : "w-28 sm:w-40",
            // Under the Rádio's video a short upright phone has a strip of the
            // person left, less than the preview: it would lie on the controls.
            selfCorner &&
              phoneVideoLeads &&
              "[@media(orientation:portrait)_and_(max-height:779px)]:hidden",
            pipDrag ? "cursor-grabbing" : "cursor-grab",
            !pipDrag &&
              !selfCorner &&
              (showStrip || ownShareStripDrawn
                ? PIP_CORNER_CLASS_WITH_STRIP
                : controlRowExtraPx > 0
                  ? PIP_CORNER_CLASS_ABOVE_FOLDED_BAR
                  : PIP_CORNER_CLASS)[pipCorner],
          )}
          style={pipStyle}
          onPointerDown={onPipPointerDown}
          onPointerMove={onPipPointerMove}
          onPointerUp={onPipPointerUp}
          onPointerCancel={onPipPointerUp}
        >
          <div
            className={cn(
              "relative w-full",
              // A phone's camera is as tall as the phone.
              selfCorner && !phoneSideways ? "aspect-[3/4]" : "aspect-video",
            )}
          >
            {self.stream ? (
              <StageVideo
                stream={self.stream}
                mirrored
                onDoubleClick={() => toggleCameraFullscreen(self.key)}
                label={t("voice.tile.yourCamera")}
                className={cn("h-full w-full", videoFitClass(selfFit.fit))}
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center">
                <LiveVoiceAvatar
                  peerId={self.speakingPeerId ?? null}
                  name={self.name}
                  avatarUrl={self.avatarUrl}
                  muted={self.muted}
                  size="md"
                />
              </div>
            )}
            <TileBadge
              name={self.name}
              youLabel={t("voice.tile.you")}
              userId={self.userId}
              muted={self.muted}
              serverMuted={self.serverMuted}
              handPosition={self.handPosition}
            />
          </div>
        </div>
      )}

      {/* --- overlays -------------------------------------------------------- */}

      {dockComposer && composerDock}
      {hiddenStageNotices &&
        createPortal(
          <>
            {errorStrip}
            {statusOn && voiceState.isSharingScreen && (
              <StillSharingStrip onStop={onStopScreenShare} />
            )}
            {ownSilentRow && <div className="px-3 pt-2">{ownSilentRow}</div>}
            <div className="flex flex-col items-center gap-2 px-3 py-2 empty:hidden">
              {barNotices}
            </div>
          </>,
          hiddenStageNotices,
        )}
      {dockComposer && (
        <div
          data-stage-notices=""
          className={cn(
            "absolute inset-x-0 bottom-12 flex flex-col items-center gap-2 px-3 [&>*]:pointer-events-auto",
            STAGE_LAYER.menus,
          )}
          style={{ pointerEvents: "none" }}
        >
          {!hiddenStageNotices && barNotices}
        </div>
      )}
      {(
        <>
      <div
        data-call-chrome="overlay"
        data-chrome-hidden={chrome.hidden ? "true" : "false"}
        className={cn(
          STAGE_LAYER.chrome,
          "pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between gap-2 on-media-scope pb-2 pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] pt-[max(0.5rem,env(safe-area-inset-top))]",
          chromeClass,
          // The redesign's picture sits inside a margin: its pills go on the
          // picture, not across its edge.
          statusOn
            ? "mt-[calc(var(--stage-banners,0px)+0.75rem)] pl-6 pr-6"
            : "mt-[var(--stage-banners,0px)]",
          // THE PRESENTER'S OWN SHARE IN A WATCH PARTY carries no overlay
          // (2026-09-13): the party header one row up already says the name,
          // the count and the uptime, and "watch-party · 1 na chamada" over
          // the host's own tab was the fifth strip between them and their
          // picture. A phone cannot share, so the landscape toggle this
          // overlay also holds is never wanted here.
          watchPartyChrome && focusedIsLocal && "hidden",
        )}
        // The overlay itself passes the pointer through; its few buttons take
        // it back, and resting on one holds the whole group like the bar.
        onPointerEnter={(event) => {
          if (event.pointerType !== "touch") {
            setBarHovered(true);
          }
        }}
        onPointerLeave={() => setBarHovered(false)}
        onFocusCapture={(event) =>
          setBarFocused(isKeyboardFocus(event.target))
        }
        onBlurCapture={onBarBlur}
      >
        {/* NO FULL-WIDTH SCRIM. A gradient across the whole top made a dark
            band over every share and washed out on a bright one anyway. Each
            piece of text carries its own small dark pill instead, so it reads
            over any picture and the rest of the picture is left alone. */}
        <div className="flex min-w-0 flex-col items-start gap-1">
          {titleOnStage && !phonePage && (
            <p
              className={cn(
                STAGE_OVERLAY_PILL,
                "max-w-full overflow-hidden text-sm font-semibold text-paper",
              )}
            >
              <span className="min-w-0 truncate">{title}</span>
            </p>
          )}
          <p
            className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5 text-xs text-paper-muted"
            role="status"
          >
            {overlayStatus && (
              <span className={STAGE_OVERLAY_PILL}>{overlayStatus}</span>
            )}
            {!voiceState.canSpeak && !phonePage && (
              <span className={cn(STAGE_OVERLAY_PILL, "text-warning")}>
                {voiceState.speakReason === "audience"
                  ? t("voice.audience.badge")
                  : t("voice.bar.listenOnly")}
              </span>
            )}
            {!dockComposer && !(phonePage && privateCall) && declinedChips.map((name) => (
              <span key={name} className={cn(STAGE_OVERLAY_PILL, "text-warning")}>
                {t("call.panel.declined", { name })}
              </span>
            ))}
            {/* NOT FOR A WATCH PARTY (2026-09-13): the presenter dock one row
                up already says Trocar / Parar de compartilhar, which is this
                sentence as buttons. Duplicate status on a fading overlay is
                what the presenter-UI plan set out to remove. */}
            {presenterName && screenStream && !watchPartyChrome && (
              <>
                <span
                  className={cn(
                    STAGE_OVERLAY_PILL,
                    "text-signal",
                    // A narrow stage has no room for these over a picture: the
                    // tile says whose it is and the row under it stops ours.
                    // Kept for a screen reader; a silent share is still shown.
                    quietPresenter &&
                      (focusedIsLocal || focusedShareHasAudio || peerSilentStrip) &&
                      "sr-only",
                  )}
                >
                  {focusedIsLocal
                    ? t("voice.share.youPresenting")
                    : t("voice.share.peerPresenting", { name: presenterName })}
                  {/* Said to whoever is looking at the tile, about the tile they
                      are looking at. For our own share we know what we captured;
                      for somebody else's we know what arrived on this machine,
                      which is the same question the person asking "why can't I
                      hear it" is trying to answer. */}
                  {!focusedIsLocal && !focusedShareHasAudio && !peerSilentStrip && (
                    <span className="inline-flex items-center gap-1 text-paper-muted">
                      <span>({t("voice.share.noAudioShort")})</span>
                      {/* A one-line "not a bug" for whoever is watching, so
                          "sem som" reads as a platform fact rather than
                          something broken on their end. Kept to an icon
                          because the overlay is already crowded, and the
                          Tooltip's own contract is hover/keyboard focus, not a
                          tap: see `components/ui/tooltip.tsx`. */}
                      <Tooltip label={t("voice.share.noAudioTooltip")}>
                        <button
                          type="button"
                          aria-label={t("voice.share.noAudioTooltip")}
                          className="pointer-events-auto inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full text-paper-muted/70 hover:text-paper-muted focus-visible:outline focus-visible:outline-1"
                        >
                          <Info className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </Tooltip>
                    </span>
                  )}
                </span>
                {/* OUR OWN share: a small indicator with the state in words
                    ("Sound shared: on" / "No sound"), so a silent share is
                    known by the person sharing it before anybody tells them.
                    It also says, for the screen reader, that the machine's
                    output is what is going out (the call itself is kept out
                    of that tap, `restrictOwnAudio`). It brings its own pill,
                    dark here whatever the theme. */}
                {focusedIsLocal && !(ownSilentStrip && stageRows) && (
                  <ShareSoundIndicator
                    on={focusedShareHasAudio}
                    className={cn("ml-0 bg-black/70", quietPresenter && focusedShareHasAudio && "sr-only")}
                  />
                )}
                {focusedIsLocal &&
                  focusedShareHasAudio &&
                  voiceState.isSharingSystemAudio && (
                    <span className="sr-only">
                      {t("voice.share.systemAudioLive")}
                    </span>
                  )}
                {/* The honest half of the cursor preference. They asked for
                    the pointer to be left out, they picked a screen or a
                    window, and no browser can leave it out of one of those.
                    Said here rather than swallowed, with the surface that
                    genuinely has no pointer named: a tab, which the shell's
                    picker does not have, hence the desktop wording. */}
                {focusedIsLocal && voiceState.isShareCursorVisible && (
                  <span className={cn(STAGE_OVERLAY_PILL, "text-warning")}>
                    {t("voice.share.cursorLive", desktopContext())}
                  </span>
                )}
                {/* The answer to "a qualidade tá péssima", said to the one
                    person who can act on it and only when it is true. Not
                    `limitedBy` directly: the encoder calls our own maxBitrate
                    a bandwidth limit, so this would otherwise accuse the
                    connection of everybody who simply picked 480p. See
                    `useShareUplinkStrain` for the streak that keeps it off a
                    share that is merely ramping up. */}
                {focusedIsLocal && uplinkStrained && (
                  <span className={cn(STAGE_OVERLAY_PILL, "text-warning")}>
                    {t("voice.share.uplinkStrained")}
                  </span>
                )}
              </>
            )}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {/* The composer's strip already shows the clock when it carries
              the call's controls. */}
          {/* Not with the chat hidden either: the pane's "show chat" pill
              sits in this corner, and the clock moves to the bar. */}
          {!roomInSidebar && !dockComposer && !composerHidden && !phonePage && (
            <CallDuration
              running={timerRunning}
              startedAt={startedAt}
              className={cn("rounded bg-black/60 px-1.5 py-0.5 text-xs tabular-nums text-paper-muted redesign:rounded-full redesign:px-2", TILE_GLASS_REDESIGN)}
            />
          )}
          {/* The way back from the landscape takeover, and the way into it
              again. Only on a phone held sideways with a share on. */}
          {(immersive.canDismiss || immersive.dismissed) && !phoneRoom && (
            <button
              type="button"
              data-testid="stage-immersive-toggle"
              aria-pressed={immersive.dismissed}
              aria-label={
                immersive.dismissed
                  ? t("voice.share.hideChat")
                  : t("voice.share.showChat")
              }
              className="pointer-events-auto flex h-7 w-7 items-center justify-center rounded-full bg-black/60 text-paper-muted hover:bg-black/80 hover:text-paper"
              onClick={immersive.dismissed ? immersive.restore : immersive.dismiss}
            >
              {immersive.dismissed ? (
                <PanelLeftClose className="h-4 w-4" />
              ) : (
                <PanelLeftOpen className="h-4 w-4" />
              )}
            </button>
          )}
        </div>
      </div>

      {!dockComposer && (
      <div
        ref={setBarEl}
        data-call-chrome="bar"
        data-testid="call-controls-bar"
        data-chrome-hidden={chrome.hidden ? "true" : "false"}
        className={cn(
          // ON A WATCH PARTY CHANNEL THIS BAR STANDS DOWN A RUNG, so the
          // party's controls win any overlap whatever `watchPartyChrome`
          // believes. Keyed on the channel's own TYPE, which never lags the
          // party store. The whole account is on `callControlsLayer`.
          callControlsLayer(isWatchPartyChannel),
          // THE BAR KEEPS THE POINTER ON ITS WHOLE BOX, gradient included:
          // resting the pointer anywhere on it pins it open, which
          // `dm-call-screen-share.spec.ts` pins on purpose (a hand parked
          // at the bottom of the screen is how people watch). The player's
          // bars went inert on their gradients in pass 5; this one did not.
          // UNDER THE PARTY CHROME THIS BAR HAS NO BUTTONS (`controls` is
          // null below), so it must not paint or take the pointer either:
          // on staging it faded in on hover as a dark band over the party
          // bar and made Trocar / Parar / Áudio unclickable. It keeps only
          // the notices, which take their own clicks.
          watchPartyChrome
            ? "pointer-events-none [&>*]:pointer-events-auto"
            : "",
          // `@container`: the controls fold on the STAGE's width, which on a
          // phone is the screen minus the server rail and on a tablet or a
          // narrow desktop pane is less than the window says. See the pill
          // in `CallControls`.
          "@container absolute inset-x-0 bottom-0 flex flex-col items-center gap-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] pt-2",
          chromeClass,
        )}
        onPointerEnter={(event) => {
          if (event.pointerType !== "touch") {
            setBarHovered(true);
          }
        }}
        onPointerLeave={() => setBarHovered(false)}
        // A press on the bar while it is invisible only brings it back. The
        // mouse move before a click has already done that, so this is the
        // touch case: a thumb on the picture, right where the hang-up button
        // happens to be.
        onPointerDownCapture={swallowPressWhileHidden}
        onClickCapture={swallowPressWhileHidden}
        // KEYBOARD focus holds the bar, a mouse click does not. A button
        // keeps focus after a click for as long as nothing else takes it, so
        // holding the bar for plain focus meant one press of mute left it up
        // for the rest of the stream (`isKeyboardFocus`).
        onFocusCapture={(event) => setBarFocused(isKeyboardFocus(event.target))}
        onBlurCapture={onBarBlur}
      >
        {/* The bar's notices float just above its box, over the picture,
            rather than in it: the box is the band the stage reserves, and a
            notice coming and going must not move every picture. */}
        <div
          ref={setBarNoticesEl}
          data-call-bar-notices=""
          className="absolute inset-x-0 bottom-full flex flex-col items-center gap-2 pb-2 [&>*]:pointer-events-auto"
          style={{ pointerEvents: "none" }}
        >
          {!hiddenStageNotices && barNotices}
        </div>
        {watchPartyChrome ? null : controls}
        {/* With the room's name in the list, the clock is the one thing left
            of the overlay's corner, and it reads as the call's state: at the
            bar's left end, level with the pill. */}
        {(roomInSidebar || composerHidden) && !phonePage && !watchPartyChrome && timerRunning && (
          <p
            data-testid="call-bar-duration"
            // The time alone from 32rem of bar, where it still clears the
            // pill; the words beside it from 48rem.
            //
            // The redesign's pill is wider: below 52rem the clock ran under
            // its microphone, so it stands above the bar's right end instead.
            className="pointer-events-none absolute bottom-[calc(max(0.75rem,env(safe-area-inset-bottom))+1.125rem)] left-[max(1rem,env(safe-area-inset-left))] hidden items-center gap-1.5 rounded-full bg-black/70 px-2 py-0.5 text-xs text-on-media-muted @min-[32rem]:flex redesign:@max-[52rem]:bottom-full redesign:@max-[52rem]:left-auto redesign:@max-[52rem]:right-12 redesign:@max-[52rem]:mb-4"
          >
            <span aria-hidden="true" className="h-2 w-2 rounded-full bg-success" />
            <span className="hidden @min-[48rem]:inline redesign:@max-[60rem]:hidden">
              {t("voice.bar.connected")}
            </span>
            <span aria-hidden="true" className="hidden @min-[48rem]:inline redesign:@max-[60rem]:hidden">
              ·
            </span>
            <CallDuration
              running={timerRunning}
              startedAt={startedAt}
              className="tabular-nums"
            />
          </p>
        )}
      </div>
      )}
        </>
      )}
    </div>
    </TileMenuHoldContext.Provider>
    </WakePressContext.Provider>
  );
}

/**
 * Whether somebody else's video has actually arrived.
 *
 * Off the peers rather than off `screenSharePeerIds`, which is the roster's
 * *claim* and also counts this machine's own share. What decides whether the
 * quality control has anything to report to a watcher is whether a stream is
 * really there.
 */
/**
 * Whether a share we are receiving is carrying sound, kept current.
 *
 * A remote screen's audio track does not have to arrive with its video. In the
 * mesh it lands on a later renegotiation, so a value read once at render is a
 * value that says "sem som" over a share that gained sound a second later.
 * `addtrack` / `removetrack` on the MediaStream are what make the label
 * correct instead of merely first.
 *
 * Null for our own share: what we captured is already known from state, and
 * reading our own tracks back would answer a slightly different question.
 */
function useReceivedShareAudio(stream: MediaStream | null): boolean {
  const [hasAudio, setHasAudio] = useState(() =>
    shareStreamHasAudio(stream?.getAudioTracks() ?? []),
  );

  useEffect(() => {
    const sync = () =>
      setHasAudio(shareStreamHasAudio(stream?.getAudioTracks() ?? []));
    sync();
    if (!stream) {
      return;
    }
    // A track the presenter stops mid-share fires `ended` on the track itself
    // and nothing on the stream, so the stream listeners alone would miss it.
    // Tracks that arrive later (a late audio track, or one replaced) are
    // listened to as they land, or a label that turned "with sound" would
    // never turn back.
    const watched = new Set<MediaStreamTrack>();
    const watch = () => {
      for (const track of stream.getAudioTracks()) {
        if (!watched.has(track)) {
          watched.add(track);
          track.addEventListener("ended", sync);
        }
      }
    };
    const onTrackChange = () => {
      watch();
      sync();
    };
    stream.addEventListener("addtrack", onTrackChange);
    stream.addEventListener("removetrack", onTrackChange);
    watch();
    return () => {
      stream.removeEventListener("addtrack", onTrackChange);
      stream.removeEventListener("removetrack", onTrackChange);
      for (const track of watched) {
        track.removeEventListener("ended", sync);
      }
    };
  }, [stream]);

  return hasAudio;
}

function receivingVideo(voiceState: VoiceState): boolean {
  return voiceState.remotePeers.some(
    (peer) => peer.cameraStream !== null || peer.screenStream !== null,
  );
}

/**
 * The call clock. It ticks in this component so a speaking or roster update
 * does not have to republish the whole dock just to advance "0:07".
 */
export function CallDuration({
  running,
  startedAt,
  className,
}: {
  running: boolean;
  startedAt: number | null;
  className?: string;
}) {
  const { t } = useTranslation();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running || startedAt === null) {
      return;
    }
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [running, startedAt]);
  if (!running || startedAt === null) {
    return null;
  }
  return (
    <span className={className} aria-label={t("call.stage.duration")}>
      {formatCallDuration(now - startedAt)}
    </span>
  );
}

/**
 * Draw the call's coachmarks where they cannot move anything.
 *
 * Docked, that is a host the outlet hangs above its own clipped row (see
 * `useCallDockHintHost`); on the expanded stage there is no host and the
 * node positions itself. Kept as a function so both branches render the
 * SAME element, which is what stops a card remounting (and asking for its
 * slot again) when a call is docked or undocked mid-session.
 */
function renderCallHints(
  host: HTMLElement | null,
  node: ReactElement,
): ReactNode {
  return host === null ? node : createPortal(node, host);
}

/**
 * One line of the stage's control row: a 2.5rem tile inside the pill's 0.375rem
 * padding, top and bottom. What the row measures past this is extra lines.
 */
const STAGE_CONTROL_ROW_REM = 3.25;

/**
 * A phone tile's name, under its picture. The button already has a fuller
 * accessible name; this is for eyes, and goes when large text leaves it no
 * room beside its neighbours.
 */
function PhoneTileName({ children }: { children: ReactNode }) {
  return (
    <span
      aria-hidden="true"
      className="max-w-full truncate px-0.5 text-[0.6875rem] font-medium leading-none @max-[16rem]:hidden"
    >
      {children}
    </span>
  );
}

/**
 * The control bar under the stage. Exported for the unit test that pins the
 * audience rule below; `CallStage` is the only runtime caller.
 */
export function CallControls({
  voiceState,
  serverId = null,
  collapsed,
  canExpand,
  userCollapsed,
  fullscreenAvailable,
  isFullscreen,
  onToggleFullscreen,
  pip = null,
  onToggleMute,
  onToggleCamera,
  videoQuality,
  screenFrameRate,
  onVideoQualityChange,
  onScreenFrameRateChange,
  qualityMenuOpen,
  onQualityMenuOpenChange,
  watchingHls = false,
  hlsDelaySeconds = 10,
  onStartScreenShare,
  onStopScreenShare,
  onToggleCollapsed,
  onLeave,
  pushToTalk = false,
  pushToTalkBlocked = false,
  isTransmitting = true,
  pushToTalkKeyLabel = null,
  windowFocused = true,
  onPushToTalk,
  onToggleRaisedHand,
  canLowerHands = false,
  onLowerHand,
  audienceHost = null,
  leading = null,
  rowRef,
  videoOnStage = false,
  talkOnly = false,
}: {
  voiceState: VoiceState;
  serverId?: string | null;
  collapsed: boolean;
  /**
   * Expanded only: the row of tiles, so the stage can see it fold onto a
   * second line on a narrow screen and keep the strip clear of it.
   */
  rowRef?: Ref<HTMLDivElement>;
  /**
   * Collapsed only: the people cell (faces, names, hands, music) that the
   * bar lays out ahead of its controls. Owned by the row so the hold-to-talk
   * pill can take the space between the people and the tiles.
   */
  leading?: ReactNode;
  canExpand: boolean;
  userCollapsed: boolean;
  fullscreenAvailable: boolean;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  /**
   * Picture-in-picture for the main remote share (`stagePipTarget`). Null
   * when there is none, or the platform has no PiP.
   */
  pip?: { active: boolean; toggle: () => void } | null;
  onToggleMute: () => void;
  onToggleCamera: () => void;
  videoQuality: VideoQuality;
  screenFrameRate?: ScreenFrameRate;
  onVideoQualityChange: (quality: VideoQuality) => void;
  onScreenFrameRateChange?: (rate: ScreenFrameRate) => void;
  qualityMenuOpen: boolean;
  onQualityMenuOpenChange: (open: boolean) => void;
  watchingHls?: boolean;
  hlsDelaySeconds?: number;
  onStartScreenShare?: (
    intent?: { preferBrowserTab?: boolean },
  ) => void | Promise<void>;
  onStopScreenShare?: () => void;
  onToggleCollapsed: () => void;
  onLeave: () => void;
  pushToTalk?: boolean;
  pushToTalkBlocked?: boolean;
  isTransmitting?: boolean;
  pushToTalkKeyLabel?: string | null;
  windowFocused?: boolean;
  onPushToTalk?: (held: boolean) => void;
  /** Our own hand, up or down. Absent leaves the control off the bar. */
  onToggleRaisedHand?: () => void;
  /** `Permission.MUTE_MEMBERS` here: may lower somebody else's hand. */
  canLowerHands?: boolean;
  onLowerHand?: (userId: string) => void;
  /**
   * The stage above is showing pictures while this bar sits in the composer:
   * the quality control has something to govern, so it stays.
   */
  videoOnStage?: boolean;
  /**
   * A phone's chat is open: the mic and the way out, in the chat's header, and
   * the rest of the bar is one tap back, with the people.
   */
  talkOnly?: boolean;
  /** Audience mode, for somebody who runs the stage. See `audience-mode.tsx`. */
  audienceHost?: AudienceModeHostControls | null;
}) {
  const { t } = useTranslation();
  const appColumn = useAppColumn();
  // Probed once per mount — whether the browser has getDisplayMedia never
  // changes mid-session. Same probe the channel voice panel uses.
  const canShare = useMemo(() => supportsScreenShare(), []);
  // A phone browser that cannot capture still has a native app that can. Only
  // used to point at it once the person taps the greyed-out button.
  const shareAppLink = useMemo(
    () => shareAppTarget({ canShareInBrowser: canShare }),
    [canShare],
  );
  // Watch party is a Chrome tab plus that tab's sound. The shell picker
  // lists screens and windows only, so the same door there would start a
  // silent share and the prompt would be a lie.
  const canWatchParty = canShare && !isDesktopApp();
  // Remembered per person, so it is read from its own store rather than passed
  // down with the rest. Unlike the sound opt-in beside it, this one is only
  // still useful mid-share where the engine can change a live track, which is
  // nowhere today: see `lib/screen-capture-cursor.ts`.
  const shareCursor = useShareCursor();
  const joinLeaveAutoMute = useJoinLeaveAutoMuteEnabled();
  const cursorLiveControl = useMemo(() => canControlShareCursor(), []);
  const watchPartyHintEnabled = useFeatureHintEnabled("watchParty");
  // "The controls moved down here." Once, the first time the dock opens.
  // Pressing any control in the dock is proof enough that they were found,
  // so one capture handler on the row closes the card; the impression is
  // already recorded by then (`FeatureHint` remembers on first paint), so it
  // does not come back either way.
  const callDockHintEnabled = useFeatureHintEnabled("callDock");
  const hintHost = useCallDockHintHost();
  const [dockControlUsed, setDockControlUsed] = useState(false);
  const bringFriendsHintEnabled = useFeatureHintEnabled("bringFriends");
  const musicHintEnabled = useFeatureHintEnabled("music");
  const musicDock = useMusicDock();
  // The pip outlives the card: it is spent by opening the panel, which the
  // card's own impression never waits for. `lib/music-pip.ts` says why the
  // two do not share a key, and why "spent" is a store rather than a read.
  const musicPip = shouldShowMusicPip({
    seen: useMusicPipSpent(),
    automated: isAutomatedBrowser(),
    canSpeak: voiceState.canSpeak,
    playing: musicDock.on,
  });
  const [shareHint, setShareHint] = useState<string | null>(null);
  useEffect(() => {
    if (voiceState.isSharingScreen || voiceState.error) {
      setShareHint(null);
    }
  }, [voiceState.isSharingScreen, voiceState.error]);
  const meshLink = meshRoomLinkOf(voiceState);
  const shareAtCap = isScreenShareAtCap(
    voiceState.screenSharePeerIds,
    voiceState.peerId,
    voiceState.roomTransport,
    voiceState.canPromoteTransport,
    meshLink,
  );
  const shareLimit = videoLimitOf(voiceState, "screens");
  // The cap only bites somebody who is not already one of the shares.
  const shareCappedOut = shareAtCap && !voiceState.isSharingScreen;
  const cameraAtCap = isCameraAtCap(
    voiceState.cameraPeerIds,
    voiceState.peerId,
    voiceState.roomTransport,
    voiceState.canPromoteTransport,
    meshLink,
  );
  const cameraLimit = videoLimitOf(voiceState, "cameras");
  const cameraCappedOut = cameraAtCap && !voiceState.isCameraOn;
  // The strip's tiles shrink a step on a narrow strip (a phone), so the
  // whole set holds one row there instead of leaving hang-up on a line of
  // its own.
  // Beside an app the stage's own bar is the column's width (320 px), so it
  // takes the slim bar's tile size and holds one row with hang-up on it.
  // There the folding into "Mais" is what makes room, so a finger gets the
  // full 44 px instead of the phone strip's 32.
  const redesignOn = useRedesign();
  // The phone's bar (`PHONE_TILE`): one row of named tiles, hang-up last, and
  // whatever is not pressed every minute in "Mais". Beside an app the column
  // has its own rules.
  const phoneWidth = usePhoneWidth();
  // Held sideways too: the stage is half the window there, and the full bar
  // broke into two lines over the pictures.
  const smallLandscape = useSmallLandscape();
  const phoneBar = redesignOn && (phoneWidth || smallLandscape) && !appColumn.active;
  const tileName = (key: MessageKey) =>
    phoneBar && !talkOnly ? <PhoneTileName>{t(key)}</PhoneTileName> : null;
  const size = talkOnly
    ? "h-9 w-11 redesign:relative redesign:pointer-coarse:after:absolute redesign:pointer-coarse:after:-inset-y-1 redesign:pointer-coarse:after:inset-x-0 redesign:pointer-coarse:after:content-['']"
    : phoneBar
    ? PHONE_TILE
    : appColumn.active
    ? "h-9 w-9 pointer-coarse:h-11 pointer-coarse:w-11"
    : collapsed
      ? "h-9 w-9 @max-[24rem]:h-8 @max-[24rem]:w-8"
      : "h-10 w-10 redesign:h-11 redesign:w-11";
  // The redesign's filled glyphs read small at 16 px in a 44 px well.
  const iconSize = talkOnly ? "h-5 w-5" : phoneBar ? PHONE_TILE_ICON : collapsed ? "h-4 w-4 redesign:h-[1.125rem] redesign:w-[1.125rem]" : "h-4 w-4 redesign:h-5 redesign:w-5";
  // Docked in the composer the controls sit in a row of the composer's own
  // icons, so at rest they are ghosts; on the open stage they are wells.
  const idle = collapsed ? CALL_CONTROL_REDESIGN.dock : CALL_CONTROL_REDESIGN.idle;
  // On a narrow stage a cluster is not a unit: its tiles fold into the pill's
  // wrapping row one by one. The bell's group keeps its own rule (hidden
  // below `sm`), which a `contents` here would override. The docked strip
  // does the same under 35rem, where it is a column: with a picture on the
  // stage it carries the whole set, and a cluster that moved as one left
  // mute alone on a line and pushed hang-up off a phone's screen.
  const stageGroup = phoneBar
    ? "contents"
    : collapsed
    ? "@max-[35rem]:contents"
    : cn(
        "@max-[40rem]:contents",
        // The open stage's wells sit on the bar's own 8px rhythm.
        !appColumn.active && "redesign:gap-2",
      );
  // SPEAK denied locks mute. STREAM denied hides camera and share. The two
  // bits are independent: a stage can let someone present without talking.
  // In a watch_party channel the server answers `canStream` from
  // START_WATCH_PARTY instead of STREAM (`canStartWatchPartyStream` in
  // @pqp/shared), so the audience gets neither the share button nor the
  // Watch party button below, and `set-sharing-screen` would be refused for
  // them anyway. One grant, read once, hides both.
  const listenOnly = !voiceState.canSpeak;
  // Locked by audience mode rather than by the channel: the mic says so in
  // those words, and the hand becomes the way to ask.
  const audienceLocked = listenOnly && voiceState.speakReason === "audience";
  const noVideo = !voiceState.canStream;
  // The room as the roster describes it, which is where the hands are. Self
  // included: your own hand is in the same queue as everybody else's.
  const roomParticipants = voiceState.voiceChannelId
    ? (voiceState.occupancy[voiceState.voiceChannelId] ?? [])
    : [];
  const handRaised = voiceState.handRaisedAt !== null;
  const handLabel = handRaised
    ? t("voice.hand.lower")
    : audienceLocked
      ? t("voice.hand.ask")
      : t("voice.hand.raise");
  // The toggle is offered to a host where the operator turned the feature on,
  // and ALWAYS while it is on, so the off switch can never be hidden by a
  // flag that changed mid-call.
  const showAudienceToggle =
    audienceHost !== null && (audienceHost.available || voiceState.audience !== null);

  // With a picture on the stage the strip carries the stage's full set, so a
  // push-to-talk user keeps the mute button there, as the stage bar had it.
  const showMute = !collapsed || videoOnStage || !pushToTalk;
  // Same rule as the user panel: deafen shows the mic slash too.
  const micShownOff = voiceState.isMuted || voiceState.isDeafened;

  const startWatchParty = () => {
    if (shareCappedOut || !onStartScreenShare) {
      return;
    }
    // Paint the hint in this click, before getDisplayMedia opens the picker
    // and the rest of the page stops updating. Clear once the picker settles:
    // cancel, error, or a live share.
    flushSync(() => {
      setShareHint(t("voice.control.watchPartyHint"));
    });
    void Promise.resolve(
      onStartScreenShare({ preferBrowserTab: true }),
    ).finally(() => {
      setShareHint(null);
    });
  };

  // THE STAGE BAR KEEPS WHAT A CALL USES EVERY MINUTE AND FOLDS THE REST.
  // Mic, camera, share, hand, music and leave stay on the bar; the things a
  // person sets once (the cursor, the join and leave sounds), starts once (a
  // watch party) or reaches for rarely (fullscreen of the whole stage,
  // folding the call away) live behind "Mais". The rows are built in
  // `call-menu-items.ts`. The docked bar keeps its own tiles: its width rules
  // already decide what fits there.
  const offersWatchParty =
    canWatchParty && !listenOnly && !noVideo && Boolean(onStartScreenShare);
  const offersCursor = canShare && !noVideo && Boolean(onStartScreenShare);
  // An open Mais keeps the stage awake, like a tile's own menu.
  const [stageMenuOpen, setStageMenuOpen] = useState(false);
  // The apps launcher, opened from this bar. The page builds it; what it says
  // back (apps here, one running, the panel open) draws the button.
  const callAppsRenderer = useCallApps();
  const renderCallApps = redesignOn ? callAppsRenderer : null;
  const [callApps, setCallApps] = useState({ available: false, running: false, open: false });
  const [appsRequest, setAppsRequest] = useState(0);
  const toggleCallApps = useCallback(() => setAppsRequest((n) => n + 1), []);
  const onCallAppsState = useCallback(
    (next: { available: boolean; running: boolean; open: boolean }) =>
      setCallApps((now) =>
        now.available === next.available && now.running === next.running && now.open === next.open
          ? now
          : next,
      ),
    [],
  );
  const callAppsAnchor = useRef<HTMLSpanElement>(null);
  const callMoreAnchor = useRef<HTMLSpanElement>(null);
  useReportTileMenu(stageMenuOpen || callApps.open);
  // ONE ROW BESIDE AN APP (`app_pane_layout_v2`). The column is 320 px, and
  // the full set wrapped to a second ragged row with hang-up alone on it. What
  // a call uses every minute stays a tile (mic, camera, the picture's quality,
  // share, hang up); the hand, the music and picture-in-picture go to the top
  // of "Mais", above a line. A raised hand, an audience seat's ask and an open
  // music panel stay tiles: they are a state somebody has to see.
  //
  // APPS ON THE BAR (the new look, where the server has apps). One tile more
  // than the bar had room for, so on a narrow one the same tiles go into "Mais",
  // a step at a time and only as many as it takes to stay on one line
  // (`useCallBarFold`). Mic, camera, share and hang up never do.
  const narrowBar = appColumn.active;
  const pipShown = (!collapsed || videoOnStage) && pip !== null;
  const appsOnBar = renderCallApps !== null && callApps.available;
  const { fold, ref: foldRef } = useCallBarFold(
    appsOnBar && !narrowBar && !phoneBar,
    [collapsed, voiceState.isCameraOn, voiceState.isSharingScreen, receivingVideo(voiceState), Boolean(onToggleRaisedHand), handRaised, audienceLocked, musicDock.open, pipShown, noVideo, listenOnly, showMute, showAudienceToggle, voiceState.canUseSoundboard, voiceState.canManageSoundboard].join(),
  );
  const handFolded =
    (narrowBar || phoneBar || fold >= 2) && Boolean(onToggleRaisedHand) && !handRaised && !audienceLocked;
  const musicFolded = (narrowBar || phoneBar || fold >= 1) && !musicDock.open;
  const pipFolded = (narrowBar || phoneBar || fold >= 1) && pipShown;
  const appsFolded = appsOnBar && (narrowBar || fold >= 3);
  const qualityShown = showsVideoQualityControl({
    isCameraOn: voiceState.isCameraOn,
    isSharingScreen: voiceState.isSharingScreen,
    hasIncomingVideo: receivingVideo(voiceState),
    collapsed: collapsed && !videoOnStage,
  });
  const voiceConfig = useVoiceConfig(serverId);
  const [soundboardRequest, setSoundboardRequest] = useState(0);
  const folded: ContextMenuItemDef[] = [];
  if (handFolded && onToggleRaisedHand) {
    folded.push({
      id: "raise-hand",
      label: handLabel,
      icon: Hand,
      onSelect: onToggleRaisedHand,
    });
  }
  if (phoneBar && showAudienceToggle && audienceHost) {
    folded.push({
      id: "audience",
      label: t("voice.audience.toggle"),
      icon: Megaphone,
      glyph: MegaphoneFill,
      checked: voiceState.audience !== null,
      disabled: audienceHost.busy,
      onSelect: audienceHost.onToggle,
    });
  }
  if (phoneBar && qualityShown) {
    folded.push({
      id: "quality",
      label: t(
        voiceState.isCameraOn || voiceState.isSharingScreen
          ? "settings.voice.videoQuality"
          : "call.quality.openReceiving",
      ),
      icon: SlidersHorizontal,
      glyph: SlidersHorizontalFill,
      onSelect: () => window.setTimeout(() => onQualityMenuOpenChange(true), 0),
    });
  }
  if (phoneBar && serverId && voiceState.canUseSoundboard && voiceConfig.soundboard === true) {
    folded.push({
      id: "soundboard-panel",
      label: t("soundboard.title"),
      icon: PartyPopper,
      glyph: Confetti,
      onSelect: () => window.setTimeout(() => setSoundboardRequest((n) => n + 1), 0),
    });
  }
  if (musicFolded) {
    folded.push({
      id: "music",
      label: t("music.open"),
      icon: Music,
      onSelect: toggleMusicOpen,
    });
  }
  if (pipFolded && pip) {
    folded.push({
      id: "pip",
      label: t("voice.hls.pip"),
      icon: PictureInPicture2,
      checked: pip.active,
      onSelect: pip.toggle,
    });
  }
  if (appsFolded) {
    folded.push({
      id: "apps",
      label: t("apps.name"),
      icon: LayoutGrid,
      glyph: SquaresFour,
      // After the menu has closed and handed its focus back, so the panel's
      // first tile keeps it.
      onSelect: () => window.setTimeout(toggleCallApps, 0),
    });
  }
  // The music tile's two dots (new, and "the room has music you are not
  // hearing") move to "Mais" with it.
  const musicAttention = musicFolded && (musicPip || (musicDock.on && !musicDock.listening));
  const stageMenuItems = stageMoreItems(t, {
        folded,
        watchParty: offersWatchParty
          ? {
              disabledReason: voiceState.isSharingScreen
                ? "sharing"
                : shareCappedOut
                  ? "cap"
                  : null,
              limit: shareLimit,
              onStart: startWatchParty,
            }
          : undefined,
        cursor: offersCursor
          ? {
              hidden: shareCursor === "hide",
              liveChangeable: cursorLiveControl,
              sharing: voiceState.isSharingScreen,
              onToggle: () =>
                setShareCursor(shareCursor === "hide" ? "show" : "hide"),
            }
          : undefined,
        joinLeaveAutoMute: {
          on: joinLeaveAutoMute,
          onToggle: () => setJoinLeaveAutoMuteEnabled(!joinLeaveAutoMute),
        },
        fullscreen: fullscreenAvailable
          ? { active: isFullscreen, onToggle: onToggleFullscreen }
          : undefined,
        collapse: canExpand
          ? { collapsed: userCollapsed, onToggle: onToggleCollapsed }
          : undefined,
      });
  // The bell used to say on the bar itself that the room's cues were muted.
  // In the menu it only says so when opened, so the menu's button carries a
  // dot while the rule is actually silencing this room.
  const joinLeaveMuted = shouldSuppressJoinLeaveSound(
    roomParticipants.length,
    joinLeaveAutoMute,
  );

  // Raising a hand is the one control here that a listen-only seat needs MORE
  // than anyone else, so it is never hidden by `listenOnly` and never
  // disabled: lowering your own hand has to work whatever else the room has
  // decided about you. It also survives the collapsed bar, because unlike
  // mute it has no second home on the user panel.
  const handControl = onToggleRaisedHand ? (
    <Tooltip label={handLabel}>
      <button
        type="button"
        aria-pressed={handRaised}
        aria-label={handLabel}
        data-raise-hand={handRaised ? "up" : "down"}
        data-primary={audienceLocked && !handRaised ? "" : undefined}
        className={cn(
          "flex items-center justify-center rounded-full",
          size,
          handRaised
            ? "bg-signal/20 text-signal"
            : audienceLocked
              ? // THE AUDIENCE'S ONE ACTION. The mic beside it is locked
                // and says why; this is how to ask, so it is the button
                // that looks like a button.
                "bg-accent text-on-accent ring-2 ring-accent/40 hover:bg-accent-hover"
              : "bg-ink-3 text-paper hover:bg-ink-4",
          CALL_CONTROL_REDESIGN.base,
          handRaised
            ? CALL_CONTROL_REDESIGN.on
            : !audienceLocked && idle,
        )}
        onClick={onToggleRaisedHand}
      >
        <IconSwap off={Hand} on={HandPalm} offClassName={iconSize} className={iconSize} />
        {tileName("call.barTile.hand")}
      </button>
    </Tooltip>
  ) : null;
  // Audience mode's switch, for somebody who runs the stage. It sits with
  // the hand, the other control about who may talk.
  const audienceToggle =
    showAudienceToggle && audienceHost && !phoneBar ? (
      <AudienceModeToggle
        on={voiceState.audience !== null}
        busy={audienceHost.busy}
        onToggle={audienceHost.onToggle}
        size={size}
        iconSize={iconSize}
        idleClassName={idle}
      />
    ) : null;

  const micControl = showMute && (
        <Tooltip
          label={
            audienceLocked
              ? t("voice.audience.locked")
              : listenOnly
                ? t("voice.control.listenOnlyLocked")
                : voiceState.self?.serverMuted
                  ? t("voice.control.serverMuted")
                  : micShownOff
                    ? t("voice.control.unmute")
                    : t("voice.control.mute")
          }
          detail={
            audienceLocked
              ? t("voice.audience.lockedDetail")
              : !listenOnly && voiceState.self?.serverMuted
                ? t("voice.serverMuted.self")
                : voiceState.isDeafened && !listenOnly
                  ? t("voice.control.unmuteAlsoHears")
                  : undefined
          }
        >
          {/* Neither a listen-only lock nor a moderator's mute is this
              person's to lift, so the button says so and does nothing,
              rather than flicking to "unmuted" for a frame and snapping back
              on the next roster. The wrapper span is what the tooltip
              hovers, since a disabled button drops pointer events. */}
          <span className={cn("inline-flex", phoneBar && !talkOnly && "min-w-0 flex-1 basis-0")}>
            <button
              type="button"
              aria-pressed={micShownOff}
              disabled={listenOnly || voiceState.self?.serverMuted === true}
              data-mic-toggle=""
              data-speak-locked={
                listenOnly ? (voiceState.speakReason ?? "permission") : undefined
              }
              aria-label={
                audienceLocked
                  ? t("voice.audience.locked")
                  : listenOnly
                    ? t("voice.control.listenOnlyLocked")
                    : voiceState.self?.serverMuted
                    ? t("voice.control.serverMuted")
                    : micShownOff
                      ? t("voice.control.unmute")
                      : t("voice.control.mute")
              }
              className={cn(
                "flex items-center justify-center rounded-full disabled:cursor-not-allowed",
                size,
                !listenOnly && voiceState.self?.serverMuted
                  ? "bg-warning/20 text-warning"
                  : micShownOff
                    ? "bg-danger/20 text-danger"
                    : "bg-ink-3 text-paper hover:bg-ink-4",
                listenOnly && "opacity-60",
                CALL_CONTROL_REDESIGN.base,
                !listenOnly && voiceState.self?.serverMuted
                  ? CALL_CONTROL_REDESIGN.warn
                  : micShownOff
                    ? CALL_CONTROL_REDESIGN.off
                    : idle,
              )}
              onClick={onToggleMute}
            >
              {!listenOnly && voiceState.self?.serverMuted ? (
                <IconSwap off={ShieldBan} on={ShieldSlash} offClassName={iconSize} className={iconSize} />
              ) : micShownOff ? (
                <IconSwap off={MicOff} on={MicrophoneSlash} offClassName={iconSize} className={iconSize} />
              ) : (
                <IconSwap off={Mic} on={Microphone} offClassName={iconSize} className={iconSize} />
              )}
              {tileName("call.barTile.mic")}
            </button>
          </span>
        </Tooltip>
      );
  const leaveControl = (
      <Tooltip label={appColumn.active ? t("call.panel.leaveCall") : t("call.panel.leave")}>
        <button
          type="button"
          aria-label={appColumn.active ? t("call.panel.leaveCall") : t("call.panel.leave")}
          className={cn(
            "flex shrink-0 items-center justify-center rounded-full bg-danger/90 text-paper hover:bg-danger",
            appColumn.active
              ? "h-9 w-12 pointer-coarse:h-11 pointer-coarse:w-11"
              : collapsed || phoneBar
                ? size
                : "h-10 w-14 redesign:h-11 redesign:w-16",
            CALL_CONTROL_REDESIGN.base,
            CALL_CONTROL_REDESIGN.leave,
          )}
          onClick={onLeave}
        >
          <IconSwap off={PhoneOff} on={PhoneDisconnect} offClassName={iconSize} className={iconSize} />
          {tileName("call.panel.leave")}
        </button>
      </Tooltip>
  );
  if (talkOnly) {
    return (
      <div data-call-talk-only="" className="flex shrink-0 items-center gap-1">
        {micControl}
        {leaveControl}
      </div>
    );
  }

  return (
    <div
      className={cn(
        "relative flex flex-col",
        collapsed ? "w-full gap-0" : "items-center gap-1.5",
      )}
    >
      {/* ABOVE THE BAR, OUT OF THE FLOW.
          These sat in the column and pushed the bar (and with it the whole
          composer) down by the height of whichever card was up, so the
          controls moved the moment a card explaining them appeared. Docked,
          they go through `useCallDockHintHost` into a host the outlet hangs
          above its own clipped row; on the expanded stage there is no dock
          and nothing clips, so the same markup is anchored here. Either way
          the wrapper passes pointer events through, so the row underneath
          still takes the click that spends the call dock card. */}
      {renderCallHints(
        hintHost,
        <div
          data-call-hints
          className={cn(
            "flex flex-col",
            hintHost === null &&
              "pointer-events-none absolute bottom-full left-0 z-30 mb-2 w-full [&>*]:pointer-events-auto",
          )}
        >
        {collapsed && callDockHintEnabled && (
          <div className="mb-1">
            <FeatureHint
              id="callDock"
              enabled={!dockControlUsed}
              title={t("featureHint.callDock.title")}
              body={t("featureHint.callDock.body")}
            />
          </div>
        )}
        {watchPartyHintEnabled && canWatchParty && !listenOnly && !noVideo && (
          <div className="mb-1">
            <FeatureHint
              id="watchParty"
              enabled
              body={t("featureHint.watchParty.body")}
            />
          </div>
        )}
        {bringFriendsHintEnabled && voiceState.isSharingScreen && (!collapsed || videoOnStage) && (
          <div className="mb-1">
            <BringFriendsHint enabled />
          </div>
        )}
        {/* Mounted whether or not it wins, so the card can tell "the gate
            turned off" (a track started, the panel opened) from "the strip
            swapped under me". The first spends it; the second must not. */}
        <div className={cn(musicHintEnabled && "mb-1")}>
          <FeatureHint
            id="music"
            enabled={musicHintEnabled}
            title={t("featureHint.music.title")}
            body={t("featureHint.music.body")}
          />
        </div>
        <PttFocusHint
          show={pushToTalk && Boolean(pushToTalkKeyLabel) && !windowFocused}
          className="text-center"
        />
        </div>,
      )}

      {/* The queue sits above the bar, where the room is, rather than in a
          panel somebody has to go and open. Hidden on the slim bar, which has
          no room for a list: the hands are still on every person's row in the
          sidebar, and the raise button below survives the squeeze because
          unlike mute it has nowhere else to live. */}
      {/* Audience mode's line: why the mic is locked, who may talk, what
          the media server has not confirmed yet, and what just changed. On
          the slim bar too, since most calls never expand. */}
      <AudienceModeStrip
        audience={voiceState.audience}
        change={voiceState.audienceChange}
        speakReason={voiceState.speakReason}
        participants={roomParticipants}
        selfUserId={voiceState.self?.userId ?? null}
        host={audienceHost}
        compact={collapsed}
        className={collapsed ? "mb-1.5 px-1" : "mb-1.5"}
      />
      {(!collapsed || videoOnStage) && (
        <RaisedHandQueue
          participants={roomParticipants}
          selfUserId={voiceState.self?.userId ?? null}
          canLowerHands={canLowerHands}
          onLowerHand={onLowerHand}
          audience={
            audienceHost && voiceState.audience
              ? {
                    busy: audienceHost.busy,
                    onAllow: audienceHost.onAllow,
                    speakerUserIds: voiceState.audience.speakerUserIds,
                  }
              : null
          }
          className="mb-1.5"
        />
      )}
      {/* THE SLIM BAR IS ONE ROW WHEN IT FITS, AND FOLDS FROM THE LEFT.
          Its cells are the people, the hold-to-talk pill (push-to-talk only)
          and the tiles. Breakpoints are container queries against the bar's
          OWN width (`@container` on the collapsed root in `ActiveCall`),
          because inside the composer the bar is as wide as the chat column,
          not the window.

          - under 35rem: people / pill / tiles, one per line, tiles right.
          - 35rem and up: the pill sits beside the tiles. The people keep a
            line of their own. Without a pill the people and the tiles share
            one line already.
          - 48rem and up (`@3xl`): people, pill, tiles on one line.

          The pill is only as wide as "PTT" and its key. It does not grow
          into the spare space: that turned it into a slab, and the spare
          stays empty beside the tiles. */}
      <div
        ref={collapsed ? undefined : rowRef}
        className={cn(
          "flex items-center gap-2",
          collapsed
            ? "w-full flex-col @min-[35rem]:flex-row @min-[35rem]:flex-wrap @min-[35rem]:gap-x-3 @min-[35rem]:gap-y-2"
            : "flex-wrap justify-center",
        )}
        // Capture, so the pill's pointerdown and every tile's click count,
        // including the ones that open a menu and stop propagation.
        onPointerDownCapture={
          collapsed && callDockHintEnabled && !dockControlUsed
            ? (event) => {
                if (
                  event.target instanceof Element &&
                  event.target.closest("button")
                ) {
                  setDockControlUsed(true);
                }
              }
            : undefined
        }
      >
        {collapsed && leading && (
          <div
            data-call-dock-people=""
            className={cn(
              "flex h-9 min-w-0 items-center",
              // Under 35rem the bar is a COLUMN, and a column centres what it
              // holds: the name drifted to the middle of its own line while
              // the tiles under it stayed right. Full width here puts it back
              // against the same left edge as the message below it.
              "w-full @min-[35rem]:w-auto",
              // Text at 200% on a phone: the names are in the chat's header
              // and on the pictures, and the line is worth more to the picture.
              phoneBar && "@max-[16rem]:hidden",
              // Sized to its content: what the row has spare goes to the
              // pill, and past the pill's cap to the gap before the tiles.
              pushToTalk
                ? "@min-[35rem]:basis-full @3xl:basis-auto"
                : "@min-[35rem]:basis-auto",
            )}
          >
            {leading}
          </div>
        )}
        {pushToTalk && (
          <PttHoldControl
            blocked={pushToTalkBlocked}
            listenOnly={listenOnly}
            isTransmitting={isTransmitting}
            keyLabel={pushToTalkKeyLabel}
            windowFocused={windowFocused}
            inBar={collapsed}
            onPushToTalk={onPushToTalk}
          />
        )}
    {/* The tile row wraps rather than clips. On a 360 phone the bar is
        ~238px wide and six 36px tiles fill it to the pixel (mute, hand,
        camera, share, music, leave; cursor, watch party and bell hide
        under 22rem). Anything the width budget did not foresee goes to a
        second line, where it can still be pressed, instead of off the edge.

        The stage's pill wraps too. It used to be one unbreakable row of
        ~33rem centred in a stage that is ~20rem on a 390 phone, and the
        stage clips, so mute and raise hand sat under the server rail and
        hang-up past the right edge of the screen. Under 40rem of bar (the
        whole desktop set with the bell and the hairlines, and some to
        spare) the clusters dissolve into the pill (`contents` on each
        `CallControlGroup`), so the tiles fold one at a time rather than a
        cluster at a time, at the clusters' own 4px gap. The radius is half
        the one-row height, not `rounded-full`: identical on one row, and a
        rounded box rather than a stadium that the corner tiles poke out of
        on two. */}
    <div
      ref={foldRef}
      data-phone-bar-tiles={phoneBar ? "" : undefined}
      className={cn(
        "flex items-center gap-1",
        collapsed
          ? "w-full flex-wrap justify-end @max-[24rem]:gap-px @min-[35rem]:ml-auto @min-[35rem]:w-auto @min-[35rem]:shrink-0"
          : appColumn.active
            ? // The column beside an app is ~300 px: six 44 px touch tiles fit
              // one row only with the tighter gap and padding.
              cn("max-w-full flex-wrap justify-center gap-0.5 rounded-[1.625rem] bg-ink-2/90 px-1.5 py-1.5 shadow-lg ring-1 ring-ink-4/60 backdrop-blur", CALL_BAR_REDESIGN, "redesign:gap-1")
            : cn("max-w-full flex-wrap justify-center gap-2 rounded-[1.625rem] bg-ink-2/90 px-2.5 py-1.5 shadow-lg ring-1 ring-ink-4/60 backdrop-blur @max-[40rem]:gap-1", CALL_BAR_REDESIGN, "redesign:px-2 redesign:py-2"),
        // The last word on the phone: the whole width, one row, never two.
        phoneBar && cn("@container w-full flex-nowrap justify-between redesign:px-1.5 redesign:py-1.5", PHONE_TILE_GAP),
        phoneBar && collapsed && "redesign:px-0 redesign:py-0",
        // Beside the people (a window from 35rem of bar up to the desktop
        // frame, or 200% zoom) the row has a width of its own. It is a size
        // container, so an automatic width came out as nothing and pushed
        // every control, hang-up included, off the right edge.
        phoneBar && collapsed && "@min-[35rem]:w-[min(416px,100%)]",
        // Floating over the picture, everything around it shrinks to fit, and
        // tiles that share a row have no width of their own to fit to.
        phoneBar && !collapsed && "w-[min(416px,100cqw)]",
      )}
    >
      {/* Every control in this bar used to carry a `title` beside its
          `aria-label`: two copies of one string, a one-second wait, and
          nothing at all for a keyboard. The `Tooltip` is one copy, quicker,
          and it opens on focus. */}
      {/* Mute stays on the expanded stage, and on the slim bar when the
          input mode is voice activity. Push-to-talk owns the mic there. */}
      {micControl}
      {listenOnly && !collapsed && !audienceLocked && (
        <span
          data-listen-only
          className="shrink-0 rounded bg-warning/20 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-warning redesign:rounded-full redesign:px-2 redesign:text-[11px] redesign:font-medium redesign:normal-case redesign:tracking-normal"
        >
          {t("voice.bar.listenOnly")}
        </span>
      )}
      <CallControlGroup className={stageGroup}>
      {!noVideo && (
      <Tooltip
        label={
          voiceState.isCameraOn
            ? t("call.panel.cameraOn")
            : t("call.panel.cameraOff")
        }
        detail={
          cameraCappedOut
            ? t("voice.control.cameraLimit", { limit: cameraLimit ?? 0 })
            : undefined
        }
      >
        <button
          type="button"
          aria-pressed={voiceState.isCameraOn}
          aria-disabled={cameraCappedOut || undefined}
          aria-label={
            voiceState.isCameraOn
              ? t("call.panel.cameraOn")
              : t("call.panel.cameraOff")
          }
          className={cn(
            "flex items-center justify-center rounded-full",
            size,
            cameraCappedOut && "opacity-40",
            voiceState.isCameraOn
              ? "bg-signal/20 text-signal"
              : "bg-ink-3 text-paper hover:bg-ink-4",
            CALL_CONTROL_REDESIGN.base,
            voiceState.isCameraOn
              ? CALL_CONTROL_REDESIGN.on
              : idle,
          )}
          onClick={() => {
            if (cameraCappedOut) {
              return;
            }
            onToggleCamera();
          }}
        >
          {voiceState.isCameraOn ? (
            <IconSwap off={Video} on={VideoCamera} offClassName={iconSize} className={iconSize} />
          ) : (
            <IconSwap off={VideoOff} on={VideoCameraSlash} offClassName={iconSize} className={iconSize} />
          )}
          {tileName("call.barTile.camera")}
        </button>
      </Tooltip>
      )}
      {/* Video, in whichever direction this call has any, immediately to the
          right of the camera. Absent on an audio-only call, so that bar is the
          bar it has always been. Sending shows the sizes; watching shows what
          is arriving and whose choice it was, which is the whole of what a
          viewer can truthfully be told. */}
      {qualityShown && (
        <VideoQualityMenu
          value={videoQuality}
          open={qualityMenuOpen}
          onOpenChange={onQualityMenuOpenChange}
          onChange={onVideoQualityChange}
          screenFrameRate={screenFrameRate}
          onScreenFrameRateChange={onScreenFrameRateChange}
          isSendingVideo={voiceState.isCameraOn || voiceState.isSharingScreen}
          isSharingScreen={voiceState.isSharingScreen}
          usingSfu={voiceState.usingSfu}
          watchingHls={watchingHls}
          hlsLive={voiceState.liveStream !== null}
          hlsDelaySeconds={hlsDelaySeconds}
          participantCount={voiceState.remotePeers.length + 1}
          buttonClassName={size}
          iconClassName={iconSize}
          idleClassName={idle}
          foldedInto={phoneBar ? callMoreAnchor : undefined}
        />
      )}
      {/* Whether your mouse pointer goes out with the share.
          THE REPORT (QG, 5 Sep 2026): a film shared from one window while the
          person plays a game in another, and the pointer drawn over the film
          every time it moves. Presenting wants the opposite: pointing at
          things IS the share. So it is a preference, and it is remembered,
          which a one-off audio opt-in deliberately is not.
          Armed before the share, like that one, and it stays put mid-share
          only where the engine can change a live track. Today no engine
          implements the constraint at all, so what a `hide` actually buys is
          the line under the share saying this surface carries the pointer and
          a tab does not. `lib/screen-capture-cursor.ts` has the measurements. */}
      {/* A phone's bar has room for what works there: no dead tile. */}
      {!canShare && !phoneBar && !noVideo && onStartScreenShare && (
        <Tooltip
          label={t("voice.control.shareUnavailable")}
          detail={screenShareUnavailableMessage("no-api")}
        >
          <button
            type="button"
            aria-label={t("voice.control.shareUnavailable")}
            aria-disabled
            className={cn(
              "flex items-center justify-center rounded-full bg-ink-3 text-paper opacity-50",
              size,
              CALL_CONTROL_REDESIGN.base,
              idle,
            )}
            onClick={() =>
              setShareHint(screenShareUnavailableMessage("no-api"))
            }
          >
            <IconSwap off={ScreenShare} on={MonitorArrowUp} offClassName={iconSize} className={iconSize} />
            {tileName("call.barTile.screen")}
          </button>
        </Tooltip>
      )}
      {canShare && !noVideo && (onStartScreenShare || onStopScreenShare) && (
        <Tooltip
          label={
            voiceState.isSharingScreen
              ? t("voice.control.stopShare")
              : t("voice.control.share")
          }
          detail={
            shareCappedOut
              ? t("voice.control.shareLimit", { limit: shareLimit ?? 0 })
              : !voiceState.isSharingScreen && canShareScreenAudio()
                ? t("voice.control.shareDetail", desktopContext())
                : undefined
          }
        >
          {/* `aria-disabled` rather than `disabled`, matching the channel
              bar: the cap is the only thing worth saying about this button
              while it is dim, and a disabled button gets no hover and no
              focus, so it could never say it. The `title` that used to carry
              the sentence was dead for the same reason. */}
          <button
            type="button"
            aria-pressed={voiceState.isSharingScreen}
            aria-disabled={shareCappedOut || undefined}
            className={cn(
              "flex items-center justify-center rounded-full",
              size,
              shareCappedOut && "opacity-40",
              voiceState.isSharingScreen
                ? "bg-signal/20 text-signal"
                : "bg-ink-3 text-paper hover:bg-ink-4",
              CALL_CONTROL_REDESIGN.base,
              voiceState.isSharingScreen
                ? CALL_CONTROL_REDESIGN.on
                : idle,
            )}
            onClick={() => {
              if (shareCappedOut) {
                return;
              }
              if (voiceState.isSharingScreen) {
                onStopScreenShare?.();
                return;
              }
              onStartScreenShare?.();
            }}
          >
            {voiceState.isSharingScreen ? (
              <IconSwap off={ScreenShareOff} on={MonitorArrowUp} offClassName={iconSize} className={iconSize} />
            ) : (
              <IconSwap off={ScreenShare} on={MonitorArrowUp} offClassName={iconSize} className={iconSize} />
            )}
            {tileName("call.barTile.screen")}
          </button>
        </Tooltip>
      )}
      {/* The hand after share on both bars, then a hairline before what is
          about the room rather than about you. */}
      {handFolded ? null : handControl}
      {audienceToggle}
      {!phoneBar && (
        <CallControlDivider
          container={collapsed}
          className={collapsed ? "my-1" : "my-1.5"}
        />
      )}
      <SoundboardControl
        serverId={serverId}
        canUse={voiceState.canUseSoundboard}
        // A clip is speech by other means: whatever silences the person
        // locks the board too, and the button says which. The server
        // refuses the play either way. Self-mute does not, as on Discord.
        lock={
          voiceState.isDeafened
            ? "deafened"
            : voiceState.self?.serverMuted === true
              ? "serverMuted"
              : !voiceState.canSpeak
                ? voiceState.speakReason === "audience"
                  ? "audience"
                  : "micLocked"
                : null
        }
        canManage={voiceState.canManageSoundboard}
        size={size}
        iconSize={iconSize}
        idleClassName={idle}
        folded={phoneBar ? { into: callMoreAnchor, request: soundboardRequest } : undefined}
      />
      {!musicFolded && (
      <Tooltip
        label={musicDock.open ? t("music.close") : t("music.open")}
      >
        <button
          type="button"
          aria-pressed={musicDock.open}
          aria-label={musicDock.open ? t("music.close") : t("music.open")}
          data-music-dock={musicDock.on ? "playing" : "idle"}
          className={cn(
            "relative flex items-center justify-center rounded-full",
            size,
            musicDock.open
              ? "bg-signal/20 text-signal"
              : "bg-ink-3 text-paper hover:bg-ink-4",
            CALL_CONTROL_REDESIGN.base,
            musicDock.open
              ? CALL_CONTROL_REDESIGN.on
              : idle,
          )}
          onClick={toggleMusicOpen}
        >
          <IconSwap off={Music} on={MusicNotes} offClassName={iconSize} className={iconSize} />
          {tileName("call.barTile.music")}
          {/* NOVO, until the panel has been opened once. Never beside the
              dot below: that one needs a track on and this one needs none. */}
          {musicPip ? (
            <span
              data-music-pip=""
              aria-hidden="true"
              className={cn("absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-signal ring-2 ring-ink", collapsed ? CALL_CONTROL_REDESIGN.pipDock : CALL_CONTROL_REDESIGN.pip)}
            />
          ) : null}
          {/* The room has music and this machine is not hearing it. Nothing
              else on this tile can say that with the panel shut. */}
          {musicDock.on && !musicDock.listening ? (
            <span
              data-music-dock-dot=""
              aria-hidden="true"
              className={cn("absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-signal ring-2 ring-ink", collapsed ? CALL_CONTROL_REDESIGN.pipDock : CALL_CONTROL_REDESIGN.pip)}
            />
          ) : null}
        </button>
      </Tooltip>
      )}
      {pipShown && pip && !pipFolded && (
        <Tooltip label={t("voice.hls.pip")}>
          <button
            type="button"
            data-testid="stage-pip"
            aria-label={t("voice.hls.pip")}
            aria-pressed={pip.active}
            className={cn(
              "flex items-center justify-center rounded-full bg-ink-3 text-paper hover:bg-ink-4",
              size,
              pip.active && "text-signal",
              CALL_CONTROL_REDESIGN.base,
              pip.active ? CALL_CONTROL_REDESIGN.on : idle,
            )}
            onClick={pip.toggle}
          >
            <IconSwap off={PictureInPicture2} on={PictureInPicture} offClassName={iconSize} className={iconSize} />
          </button>
        </Tooltip>
      )}
      {appsOnBar && !appsFolded && (
        <span ref={callAppsAnchor} className={cn("inline-flex", phoneBar && "min-w-0 flex-1 basis-0")}>
          <Tooltip
            label={t("apps.name")}
            detail={callApps.running ? t("apps.launcher.running") : undefined}
          >
            <button
              type="button"
              data-testid="call-apps"
              data-app-running={callApps.running ? "true" : undefined}
              aria-label={t("apps.name")}
              aria-haspopup="dialog"
              aria-expanded={callApps.open}
              data-state={callApps.open ? "open" : "closed"}
              className={cn(
                "flex items-center justify-center rounded-full",
                size,
                CALL_CONTROL_REDESIGN.base,
                callApps.running ? CALL_CONTROL_REDESIGN.app : idle,
              )}
              onClick={toggleCallApps}
            >
              <Icon icon={SquaresFour} className={iconSize} />
              {tileName("apps.name")}
            </button>
          </Tooltip>
        </span>
      )}
      {/* The grid / focus toggle used to sit here, and then a fullscreen
          tile. Every share carries its own fullscreen and a click on the
          picture reaches it; fullscreen of the whole stage (a camera grid
          with no share) is in "Mais". */}
      {(
        <span ref={callMoreAnchor} className="contents">
        <Menu
          items={stageMenuItems}
          side="top"
          align="end"
          onOpenChange={setStageMenuOpen}
        >
          <button
            type="button"
            data-testid="call-more"
            data-join-leave-muted={joinLeaveMuted ? "true" : undefined}
            aria-label={t("call.controls.more")}
            className={cn(
              "relative flex items-center justify-center rounded-full bg-ink-3 text-paper hover:bg-ink-4 data-[state=open]:bg-ink-4",
              size,
              CALL_CONTROL_REDESIGN.base,
              idle,
            )}
          >
            <IconSwap off={MoreHorizontal} on={DotsThree} kind="symbol" offClassName={iconSize} className={iconSize} />
            {tileName("call.barTile.more")}
            {musicAttention ? (
              <span
                data-music-dock-dot=""
                aria-hidden="true"
                className={cn("absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-signal ring-2 ring-ink", collapsed ? CALL_CONTROL_REDESIGN.pipDock : CALL_CONTROL_REDESIGN.pip)}
              />
            ) : joinLeaveMuted ? (
              <span
                aria-hidden="true"
                className={cn("absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-warning ring-2 ring-ink", collapsed ? CALL_CONTROL_REDESIGN.pipDock : CALL_CONTROL_REDESIGN.pip)}
              />
            ) : null}
          </button>
        </Menu>
        </span>
      )}
      </CallControlGroup>
      {!phoneBar && (
        <CallControlDivider
          container={collapsed}
          className={cn("mx-0.5", collapsed ? "my-1" : "my-1.5")}
        />
      )}
      {/* Beside an app "Sair" could mean the app: there the call's hang-up says
          whose it is ("Sair da call"), next to the strip's "Sair do app". */}
      {leaveControl}
      </div>
      </div>
    {/* Mounted whether or not it is open: it is what says there are apps here. */}
    {renderCallApps?.({
      anchor: appsFolded ? callMoreAnchor : callAppsAnchor,
      openRequest: appsRequest,
      onState: onCallAppsState,
      floating: true,
    })}
    {shareHint && (
      <p
        role="status"
        data-testid="share-unavailable-hint"
        className="text-center text-[11px] text-paper-muted"
      >
        {shareHint}
        {shareAppLink && (
          <>
            {" "}
            {t("voice.share.useApp")}{" "}
            <a
              href={shareAppLink.url}
              target="_blank"
              rel="noreferrer"
              data-testid="share-get-app-link"
              className="font-medium text-signal underline underline-offset-2"
            >
              {t(
                shareAppLink.platform === "android"
                  ? "voice.share.useApp.android"
                  : "voice.share.useApp.ios",
              )}
            </a>
          </>
        )}
      </p>
    )}
    </div>
  );
}

function cameraLabel(
  t: (key: MessageKey, vars?: MessageVars) => string,
  person: StagePerson,
): string {
  return person.isSelf
    ? t("voice.tile.yourCamera")
    : t("voice.tile.cameraOf", { name: person.name });
}

/**
 * Fill the tile and lose the edges, or fit inside it and keep them.
 *
 * ON THE PICTURE, not in the control bar and not in Settings, because that is
 * where the wish happens: somebody is looking at a cropped screen, cannot see
 * the tab bar, and wants it back. A row of call controls is about the call
 * itself, the mic and the camera and the way out; a Settings page is a second
 * place to go looking mid-share for something that is one press away from
 * where the eyes already are.
 *
 * IT CHANGES EVERY TILE OF THIS KIND, which is what the tooltip says, because
 * the alternative is a grid where seven faces are cropped and one is not. The
 * two kinds keep separate answers; see `lib/video-fit.ts` for why.
 */
function TileOverlay({
  isFullscreen = false,
  onToggleFullscreen,
  onPin,
  pinned = false,
  onHideCamera,
  name,
  audio,
  fit,
  badge,
  insets,
}: {
  isFullscreen?: boolean;
  onToggleFullscreen?: () => void;
  onPin?: () => void;
  pinned?: boolean;
  /** Hide this person's camera on this screen; their tile stays and says so. */
  onHideCamera?: () => void;
  name: string;
  /**
   * Only passed once this tile is actually showing a picture. A tile drawing
   * an avatar has nothing to crop, and a control that does nothing visible is
   * how people stop trusting the row.
   */
  fit?: VideoFitControls;
  /**
   * This person's sound. A round button in the row, opening the one panel
   * that carries their voice and their share. A button rather than a slider
   * parked on the picture, because that slider was revealed by hover, and on
   * a phone hover is no control at all.
   */
  audio?: {
    voice?: PeerAudioTrack;
    share?: PeerAudioTrack;
    /** Whose soundboard clips this tile's "⋯" can mute, for this listener. */
    soundboardUserId?: string;
  };
  /** The name label, always visible, at the start of the row. */
  badge?: ReactNode;
  /** Where the picture is drawn inside the tile (`useVideoInsets`). */
  insets?: VideoInsets;
}) {
  const { t } = useTranslation();
  const redesign = useRedesign();
  const [moreOpen, setMoreOpen] = useState(false);
  useReportTileMenu(moreOpen);
  const isWakePress = useContext(WakePressContext);
  // A camera is somebody talking: the slider is their voice.
  const pictureSound = audio?.voice ?? audio?.share;
  const [soundboardMuted, setSoundboardMuted] = useSoundboardUserMuted(
    audio?.soundboardUserId,
  );
  const moreItems = cameraTileMoreItems(t, {
    name,
    fit,
    pin: onPin && !redesign ? { pinned, onToggle: onPin } : undefined,
    soundboard: audio?.soundboardUserId
      ? {
          muted: soundboardMuted,
          onToggle: () => setSoundboardMuted(!soundboardMuted),
        }
      : undefined,
    hide: onHideCamera ? { onHide: onHideCamera } : undefined,
  });
  // An open menu keeps its own controls visible; otherwise they follow the
  // tile's hover, stay put on a touch screen, and fade with the stage's
  // overlay when it goes idle.
  const revealed = moreOpen
    ? "opacity-100"
    : "opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100";
  // The same row as a share's (`ScreenTileFrame`) and the watch party's
  // player: the name and the sound on the left, "⋯" and fullscreen on the
  // right, fullscreen last, along the bottom of the picture.
  return (
    <div
      data-tile-controls=""
      data-call-chrome="tile"
      // The fit control lives in "⋯"; the state it reports stays readable.
      data-tile-fit={fit?.fit}
      className={cn(
        // `@container/picture`: the volume slider steps aside on a narrow
        // picture so the name keeps its room (`PictureVolume`).
        "@container/picture pointer-events-none absolute flex items-end justify-between gap-2",
        STAGE_LAYER.tileControls,
        // The whole row, name included, fades with the idle stage.
        TILE_CONTROLS_FADE,
      )}
      style={{
        left: (insets?.left ?? 0) + 8,
        right: (insets?.right ?? 0) + 8,
        // Lifted over a floating bar, but never past the picture's own top:
        // with pictures stacked on a sideways phone the lift is taller than
        // the top picture, and its row went up under the page header.
        bottom: `min(calc(${(insets?.bottom ?? 0) + 8}px + var(--tile-row-lift, 0px)), calc(100% - 2.25rem))`,
      }}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        {badge}
        {pictureSound && (
          <PictureVolume
            name={name}
            track={pictureSound}
            kind={audio?.voice ? "voice" : "share"}
            className={cn("pointer-events-auto", revealed)}
            ignoreChange={isWakePress}
          />
        )}
      </div>
      <div
        className={cn(
          "pointer-events-auto flex shrink-0 items-center gap-1 redesign:pointer-coarse:gap-3",
          revealed,
        )}
      >
        {onPin && redesign && <span className={TINY_PICTURE_HIDES}><TilePinButton name={name} pinned={pinned} onToggle={onPin} /></span>}
        {moreItems.length > 0 && (
          <Menu
            items={moreItems}
            side="top"
            align="end"
            onOpenChange={setMoreOpen}
          >
            <button
              type="button"
              data-testid="tile-more"
              aria-label={t("call.tile.more", { name })}
              className={cn("flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-ink/70 text-paper hover:bg-ink-4 data-[state=open]:bg-ink-4", TILE_BUTTON_REDESIGN)}
            >
              <IconSwap off={MoreHorizontal} on={DotsThree} kind="symbol" offClassName="h-3.5 w-3.5" className="h-4 w-4" />
            </button>
          </Menu>
        )}
        {onToggleFullscreen && (
          <span className={TINY_PICTURE_HIDES}>
          <Tooltip
            label={
              isFullscreen
                ? t("voice.share.exitFullscreen")
                : t("call.stage.fullscreenTile", { name })
            }
            side="top"
            align="end"
          >
            <button
              type="button"
              data-testid="camera-fullscreen"
              aria-pressed={isFullscreen}
              className={cn("flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-ink/70 text-paper hover:bg-ink-4", TILE_BUTTON_REDESIGN)}
              onClick={onToggleFullscreen}
            >
              {isFullscreen ? (
                <IconSwap off={Minimize2} on={CornersIn} kind="symbol" offClassName="h-3.5 w-3.5" className="h-4 w-4" />
              ) : (
                <IconSwap off={Maximize2} on={CornersOut} kind="symbol" offClassName="h-3.5 w-3.5" className="h-4 w-4" />
              )}
            </button>
          </Tooltip>
          </span>
        )}
      </div>
    </div>
  );
}

/**
 * A picture too narrow for three buttons keeps "⋯". Fullscreen is a tap on
 * the picture there, and pinning is what fullscreen does better.
 */
const TINY_PICTURE_HIDES = "contents redesign:@max-[128px]/picture:hidden";

/**
 * Pin, as its own button beside "⋯" on a camera or a share: making a picture
 * the main one is the thing people come to a tile for, so it is one press,
 * the way Google Meet puts it on the tile. Pressed while pinned, it unpins.
 */
function TilePinButton({
  name,
  pinned,
  onToggle,
}: {
  name: string;
  pinned: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  const label = pinned ? t("call.stage.unpin") : t("call.stage.pin", { name });
  return (
    <Tooltip label={label} side="top" align="end">
      <button
        type="button"
        data-testid="tile-pin"
        aria-label={label}
        aria-pressed={pinned}
        className={cn(
          "flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-ink/70 text-paper hover:bg-ink-4",
          pinned && "text-signal",
          TILE_BUTTON_REDESIGN,
          pinned && "redesign:text-accent",
        )}
        onClick={onToggle}
      >
        {pinned ? (
          <IconSwap off={PinOff} on={PushPinSlash} offClassName="h-3.5 w-3.5" className="h-4 w-4" />
        ) : (
          <IconSwap off={Pin} on={PushPin} offClassName="h-3.5 w-3.5" className="h-4 w-4" />
        )}
      </button>
    </Tooltip>
  );
}

/**
 * The always-visible way back from a dead peer connection. Never inside the
 * audio panel: a tile that has failed is showing nothing, and the one control
 * that fixes it must not be one click further away than it used to be.
 */
function TileRetry({
  onRetry,
  className,
}: {
  onRetry: () => void;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <div className={cn("absolute", STAGE_LAYER.tileControls, className)}>
      <Button
        variant="secondary"
        size="sm"
        className="h-6 px-2 text-[10px]"
        onClick={onRetry}
      >
        {t("voice.tile.retry")}
      </Button>
    </div>
  );
}

/** The 1:1 stage: one remote person, as large as the stage itself. */
function PrimaryTile({
  person: staged,
  videoRef,
  isFullscreen = false,
  onToggleFullscreen,
  onPin,
  pinned = false,
}: {
  person: StagePerson;
  videoRef: RefObject<WebkitFullscreenVideo | null>;
  isFullscreen?: boolean;
  onToggleFullscreen?: () => void;
  onPin?: () => void;
  pinned?: boolean;
}) {
  const { t } = useTranslation();
  const person = useLiveSpeaking(staged);
  const fit = useVideoFit("camera");
  const boxRef = useRef<HTMLDivElement>(null);
  const insets = useVideoInsets(boxRef, [person.stream, fit.fit]);
  return (
    <div
      ref={boxRef}
      data-call-tile={person.name}
      className={cn(
        "group relative h-full w-full bg-ink-2",
        person.speaking && "ring-2 ring-inset ring-success",
        CALL_TILE_REDESIGN.surface,
        person.speaking && "redesign:ring-[color:var(--call-speaking)]",
      )}
    >
      {person.stream ? (
        <StageVideo
          stream={person.stream}
          mirrored={person.isSelf}
          videoRef={videoRef}
          onDoubleClick={onToggleFullscreen}
          label={cameraLabel(t, person)}
          // The element is `h-full w-full` either way: only the painting
          // inside it changes, so `adaptiveStream` measures the same box and
          // asks the SFU for the same layer. See `lib/video-fit.ts`.
          className={cn("h-full w-full", videoFitClass(fit.fit))}
        />
      ) : (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3">
          <StageAvatar person={person} large />
          <p className="max-w-full truncate px-4 text-base font-semibold text-paper">
            {person.name}
          </p>
        </div>
      )}
      <TileOverlay
        isFullscreen={isFullscreen}
        onToggleFullscreen={onToggleFullscreen}
        onPin={onPin}
        pinned={pinned}
        name={person.name}
        audio={personAudioTracks(person)}
        fit={person.stream ? fit : undefined}
        insets={insets}
        badge={
          <TileBadge
            name={person.name}
            userId={person.userId}
            muted={person.muted}
            serverMuted={person.serverMuted}
            handPosition={person.handPosition}
            connecting={person.connecting}
            connectingLabel={t("voice.tile.connecting")}
            prominent
            inline
          />
        }
      />
      <SoundboardFloat userId={person.userId} />
      {!person.isSelf && (
        <VoiceQualityMeter
          quality={person.quality ?? null}
          className={cn("absolute right-2 top-2", STAGE_LAYER.tileControls)}
        />
      )}
      {person.failed && person.onRetry && (
        <TileRetry onRetry={person.onRetry} className="bottom-12 left-2" />
      )}
    </div>
  );
}

/**
 * One publisher's camera, large, as a cell of the stage grid.
 *
 * `object-cover` rather than `contain` by DEFAULT: a webcam is a face, and a
 * face is better cropped than letterboxed. A share is the opposite and
 * defaults to `object-contain` in `ScreenTileFrame`; that difference is the
 * only one between the two kinds of tile. Both are now a preference the
 * viewer can flip from the tile itself, remembered per kind and per device
 * (`lib/video-fit.ts`).
 */
export function CameraTile({
  person: staged,
  videoRef,
  youLabel,
  wideRow = false,
  rounded = true,
  clickToFullscreen = false,
  onToggleFullscreen,
  onPin,
  pinned = false,
  tapToPin = false,
  hidden,
  style,
  className,
}: {
  person: StagePerson;
  videoRef?: RefObject<WebkitFullscreenVideo | null>;
  youLabel: string;
  /** A size handed down by a layout that is not a CSS grid (the room's cards). */
  style?: CSSProperties;
  className?: string;
  /**
   * This viewer hid the camera (`voiceState.dismissedCameraPeerIds`). The
   * tile stays where it was and says so, with the way back on it, the same
   * as a share somebody stopped watching.
   */
  hidden?: { active: boolean; onToggle: () => void };
  /** The pinned tile: the whole first row of the grid. */
  wideRow?: boolean;
  /** False for the lone tile, which is flush with the stage's own edges. */
  rounded?: boolean;
  clickToFullscreen?: boolean;
  onToggleFullscreen?: () => void;
  onPin?: () => void;
  pinned?: boolean;
  /**
   * A card on a phone: too small for the picture's buttons, which stood where
   * the name goes. It says who it is, and a tap makes it the large picture,
   * where every button is.
   */
  tapToPin?: boolean;
}) {
  const { t } = useTranslation();
  const person = useLiveSpeaking(staged);
  const fit = useVideoFit("camera");
  const boxRef = useRef<HTMLLIElement>(null);
  const insets = useVideoInsets(boxRef, [person.stream, fit.fit, hidden?.active]);
  return (
    <li
      ref={boxRef}
      data-call-tile={person.name}
      data-pin-id={tapToPin ? cameraSoloId(person.key) : undefined}
      style={style}
      className={cn(
        className,
        "group relative min-h-0 overflow-hidden bg-ink-2",
        rounded && "rounded-xl",
        wideRow && "col-span-full",
        person.speaking && "ring-2 ring-success",
        CALL_TILE_REDESIGN.surface,
        rounded && CALL_TILE_REDESIGN.rounded,
        person.speaking && CALL_TILE_REDESIGN.speaking,
        person.connecting && "opacity-70",
      )}
    >
      {hidden?.active ? (
        <div
          data-camera-hidden=""
          className="flex h-full w-full flex-col items-center justify-center gap-2 bg-ink-2 p-4 text-center"
        >
          <p className="text-sm text-text-tertiary">
            {t("call.camera.hidden", { name: person.name })}
          </p>
          <Button variant="secondary" size="sm" onClick={hidden.onToggle}>
            {t("call.camera.show")}
          </Button>
        </div>
      ) : person.stream ? (
        <StageVideo
          stream={person.stream}
          mirrored={person.isSelf}
          videoRef={videoRef}
          // The picture answers a double click only where a single click is
          // not already the gesture; otherwise the click would fire twice and
          // fullscreen would toggle straight back out.
          onDoubleClick={clickToFullscreen ? undefined : onToggleFullscreen}
          label={cameraLabel(t, person)}
          className={cn(
            "absolute inset-0 h-full w-full",
            videoFitClass(fit.fit),
          )}
        />
      ) : (
        <div className="flex h-full w-full items-center justify-center">
          <StageAvatar person={person} />
        </div>
      )}
      <TileClickTarget
        enabled={clickToFullscreen && !hidden?.active}
        label={t("call.stage.fullscreenTile", { name: person.name })}
        onClick={onToggleFullscreen}
      />
      <TileClickTarget
        enabled={tapToPin && !hidden?.active}
        label={t("call.stage.pin", { name: person.name })}
        onClick={onPin}
      />
      {tapToPin && !hidden?.active ? (
        <span className={cn("pointer-events-none absolute inset-0", STAGE_LAYER.labels)}>
          <RoomCardBadge
            person={roomCardEntry(person, true)}
            youLabel={youLabel}
            compact
          />
        </span>
      ) : (
      <TileOverlay
        isFullscreen={false}
        onToggleFullscreen={hidden?.active ? undefined : onToggleFullscreen}
        onPin={onPin}
        pinned={pinned}
        onHideCamera={
          hidden && !hidden.active && person.stream ? hidden.onToggle : undefined
        }
        name={person.name}
        audio={person.failed ? undefined : personAudioTracks(person)}
        fit={person.stream && !hidden?.active ? fit : undefined}
        insets={insets}
        badge={
          <TileBadge
            name={person.name}
            youLabel={person.isSelf ? youLabel : undefined}
            userId={person.userId}
            muted={person.muted}
            serverMuted={person.serverMuted}
            handPosition={person.handPosition}
            connecting={person.connecting}
            connectingLabel={t("voice.tile.connecting")}
            prominent
            inline
          />
        }
      />
      )}
      <SoundboardFloat userId={person.userId} />
      {!person.isSelf && (
        <VoiceQualityMeter
          quality={person.quality ?? null}
          compact
          className={cn("absolute right-1.5 top-1.5", STAGE_LAYER.tileControls)}
        />
      )}
      {person.failed && person.onRetry && (
        <TileRetry onRetry={person.onRetry} className="bottom-12 left-2" />
      )}
    </li>
  );
}

/**
 * The transparent layer that makes a click anywhere on a tile mean "that one,
 * fullscreen".
 *
 * A real `<button>`, not an `onClick` on the tile: it has to be reachable from
 * a keyboard, it has to say what it does, and `tapIsOnStage` has to be able to
 * tell it apart from the picture so a thumb landing here is not also counted
 * as the tap that toggles the control chrome. It sits at the very bottom of
 * the tile's stack (`STAGE_LAYER.tileTarget`, `z-0`, and rendered before the
 * overlays) so every control drawn after it gets its clicks whether or not
 * it sets a z of its own; a control at the default z used to sit under this
 * and take none.
 */
function TileClickTarget({
  enabled,
  label,
  onClick,
}: {
  enabled: boolean;
  label: string;
  onClick?: () => void;
}) {
  if (!enabled || !onClick) {
    return null;
  }
  return (
    <button
      type="button"
      data-testid="tile-click-target"
      aria-label={label}
      className={cn("absolute inset-0 cursor-zoom-in focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-signal", STAGE_LAYER.tileTarget)}
      onClick={onClick}
    />
  );
}

/**
 * Nobody is publishing: the room, drawn as the room.
 *
 * The stage is only expanded here because somebody just stopped a camera or
 * the call is settling, and an empty black box reads as a bug. So it shows the
 * same people the strip would, larger and centred, with the same overflow rule
 * so a lobby of 200 is still one screen.
 */
/** A stage person as a room card (`room-cards.tsx`). */
/** A share in the card row: its own key, never a person's (`peerId`). */
const ROOM_SHARE_PREFIX = "room-share:";
function roomShareKey(tileId: string): string {
  return `${ROOM_SHARE_PREFIX}${tileId}`;
}
function roomShareId(key: string): string | null {
  return key.startsWith(ROOM_SHARE_PREFIX) ? key.slice(ROOM_SHARE_PREFIX.length) : null;
}

/**
 * A tile that is not a person (the music, a share) as a cell in the card row.
 * `camera` sends it through `renderCamera`, so it takes a card's size and
 * place like a camera does.
 */
function roomTileEntry(key: string): RoomCardEntry {
  return {
    key,
    name: "",
    avatarUrl: null,
    muted: false,
    deafened: false,
    serverMuted: false,
    handPosition: null,
    connecting: false,
    isSelf: false,
    camera: true,
  };
}

function roomCardEntry(person: StagePerson, camera: boolean): RoomCardEntry {
  return {
    key: person.key,
    userId: person.userId,
    name: person.name,
    avatarUrl: person.avatarUrl,
    speakingPeerId: person.speakingPeerId,
    muted: person.muted,
    deafened: person.deafened === true,
    serverMuted: person.serverMuted,
    handPosition: person.handPosition ?? null,
    connecting: person.connecting,
    isSelf: person.isSelf,
    failed: person.failed,
    onRetry: person.onRetry,
    badLink: person.quality?.bars === 1,
    camera,
    audio: personAudioTracks(person),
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

export function RoomView({
  people,
  youLabel,
  othersOnly = false,
  cards = false,
  menuFor,
}: {
  people: StagePerson[];
  youLabel: string;
  /**
   * Our own share is up with its preview hidden, so "nobody is sharing" would
   * be false: the line says nobody ELSE is.
   */
  othersOnly?: boolean;
  /** The redesign's room: a card per person (`room-cards.tsx`). */
  cards?: boolean;
  /** The right-click menu of a card. See `RoomCards`. */
  menuFor?: RoomCardMenuFor;
}) {
  const { t } = useTranslation();
  const ranked = useLiveSpeakers(
    people,
    !cards && people.length > ROOM_VIEW_LIMIT + 1,
  );
  if (cards) {
    return (
      <RoomCards
        youLabel={youLabel}
        people={people.map((person) => roomCardEntry(person, false))}
        menuFor={menuFor}
      />
    );
  }
  const slots = listenerStripSlots(ranked, ROOM_VIEW_LIMIT);
  return (
    <div
      data-testid="stage-room"
      className="flex h-full w-full flex-col items-center justify-center gap-4 p-4"
    >
      <ul className="flex max-w-3xl flex-wrap items-center justify-center gap-x-5 gap-y-3">
        {slots.shown.map((person) => (
          <RoomFace key={person.key} person={person} youLabel={youLabel} />
        ))}
        {slots.overflow > 0 && (
          <li className="text-sm tabular-nums text-paper-muted">
            +{slots.overflow}
          </li>
        )}
      </ul>
      <p className="text-xs text-paper-muted" role="status">
        {t(othersOnly ? "voice.stage.noVideoElse" : "voice.stage.noVideo")}
      </p>
    </div>
  );
}

/**
 * One face in the room view, and the way to that person's sound.
 *
 * THIS IS THE STATE A VOICE CALL SPENDS MOST OF ITS LIFE IN. Nobody has a
 * camera on, nobody is sharing, so there are no tiles and no listener strip,
 * and until now no volume control of any kind was reachable from here: the
 * room drew faces and nothing else. Clicking one now opens the same panel every
 * other surface opens.
 */
function RoomFace({
  person: staged,
  youLabel,
}: {
  person: StagePerson;
  youLabel: string;
}) {
  const { t } = useTranslation();
  const person = useLiveSpeaking(staged);
  const menu = usePeerAudioMenu<HTMLLIElement>();
  const audio = personAudioTracks(person);
  const actionable = Boolean(audio || (person.failed && person.onRetry));
  return (
    <li
      ref={menu.rootRef}
      data-call-listener={person.name}
      className="relative flex w-20 flex-col items-center gap-1"
    >
      <SoundboardFloat userId={person.userId} />
      {actionable ? (
        <button
          type="button"
          aria-haspopup="dialog"
          aria-expanded={menu.open}
          aria-label={t("voice.audio.title", { name: person.name })}
          onClick={menu.toggle}
          className="flex flex-col items-center gap-1 rounded-lg p-0.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-signal"
        >
          <VoiceAvatar
            name={person.name}
            avatarUrl={person.avatarUrl}
            isSpeaking={person.speaking}
            muted={person.muted}
            size="lg"
          />
          <span className="max-w-[5rem] truncate text-[11px] text-paper-muted redesign:text-xs redesign:text-text-secondary">
            {person.name}
          </span>
        </button>
      ) : (
        <>
          <VoiceAvatar
            name={person.name}
            avatarUrl={person.avatarUrl}
            isSpeaking={person.speaking}
            muted={person.muted}
            size="lg"
          />
          <span className="max-w-full truncate text-[11px] text-paper-muted redesign:text-xs redesign:text-text-secondary">
            {person.isSelf ? `${person.name} ${youLabel}` : person.name}
          </span>
        </>
      )}
      <PeerAudioMenu
        name={person.name}
        open={menu.open}
        voice={audio?.voice}
        share={audio?.share}
        soundboardUserId={audio?.soundboardUserId}
        failed={person.failed}
        onRetry={person.onRetry}
        side="bottom"
        align="start"
        className="left-1/2 -translate-x-1/2"
      />
    </li>
  );
}

/** How many faces the empty-stage room view draws before it counts the rest. */
const ROOM_VIEW_LIMIT = 12;

/** Why nobody else is in a private call. */
function aloneWords(
  t: (key: MessageKey, vars?: MessageVars) => string,
  phase: PrivateCallPhase,
  called: readonly CallStagePerson[],
): string {
  if (phase === "calling") {
    return t("call.panel.calling");
  }
  const name = called.length === 1 ? called[0]!.displayName : null;
  switch (phase) {
    case "declined":
      return name
        ? t("call.panel.declined", { name })
        : t("call.panel.nobodyAnswered");
    case "unanswered":
      return name
        ? t("call.panel.noAnswer", { name })
        : t("call.panel.nobodyAnswered");
    case "left":
      return name ? t("call.panel.left", { name }) : t("call.panel.onlyYou");
    default:
      return t("call.panel.onlyYou");
  }
}

/** Who, of the people being rung, is in another call. */
function busyWords(
  t: (key: MessageKey, vars?: MessageVars) => string,
  busy: readonly string[],
  called: readonly CallStagePerson[],
): string | null {
  const names = called.filter((person) => busy.includes(person.id));
  if (names.length === 0) {
    return null;
  }
  return names.length === 1
    ? t("call.panel.busy", { name: names[0]!.displayName })
    : t("call.panel.busyMany", { count: names.length });
}

/**
 * "Calling…": the people being rung, large, with a pulse that respects
 * `prefers-reduced-motion` (the ring simply holds still).
 */
function RingView({
  faces,
  joining,
  pulsing,
  label,
  note,
}: {
  faces: CallStagePerson[];
  joining: boolean;
  /** Their phone is ringing, or about to. */
  pulsing: boolean;
  label: string;
  /** Under the label, and hung from it so its arrival moves nothing. */
  note: string | null;
}) {
  const shown = faces.slice(0, 3);
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-4">
      <div className="flex -space-x-4">
        {shown.map((person) => (
          <span key={person.id} className="relative inline-flex">
            {pulsing && (
              <span
                aria-hidden="true"
                className="absolute inset-0 animate-ping rounded-full bg-success/30 motion-reduce:animate-none"
              />
            )}
            <UserAvatar
              name={person.displayName}
              avatarUrl={person.avatarUrl}
              rounded="full"
              className="relative h-20 w-20 ring-2 ring-ink-2 sm:h-24 sm:w-24 redesign:ring-4 redesign:ring-[color:var(--call-stage-bg)]"
              fallbackClassName="bg-ink-4 text-2xl text-paper"
            />
          </span>
        ))}
      </div>
      <div className="relative flex items-center gap-2 text-sm text-paper-muted">
        {joining && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
        <span>{label}</span>
        <p
          role="status"
          className="absolute left-1/2 top-full mt-1 w-max max-w-[min(20rem,80vw)] -translate-x-1/2 truncate text-center text-paper"
        >
          {note}
        </p>
      </div>
    </div>
  );
}

function StageAvatar({
  person,
  large = false,
}: {
  person: StagePerson;
  large?: boolean;
}) {
  return (
    <div className={cn(large ? "scale-150" : undefined)}>
      <VoiceAvatar
        name={person.name}
        avatarUrl={person.avatarUrl}
        isSpeaking={person.speaking}
        muted={person.muted}
        size="xl"
      />
    </div>
  );
}

/** Name + mute strip along a tile's bottom edge — the voice panel's language. */
function TileBadge({
  name,
  youLabel,
  userId,
  muted,
  serverMuted = false,
  handPosition = null,
  connecting = false,
  connectingLabel,
  prominent = false,
  inline = false,
}: {
  name: string;
  /** Our own tile: "(you)" after the name, kept whole when the name is cut. */
  youLabel?: string;
  /** Whose tile: with sticky hands, the badge lowers this person's hand. */
  userId?: string;
  muted: boolean;
  /** Their place in the queue of raised hands, drawn as the hand and its number. */
  handPosition?: number | null;
  /** Drawn as the first item of a tile's control row, not pinned to a corner. */
  inline?: boolean;
  /** Muted by a moderator: a different glyph from a self-mute, on purpose. */
  serverMuted?: boolean;
  connecting?: boolean;
  connectingLabel?: string;
  prominent?: boolean;
}) {
  const { t } = useTranslation();
  const lowerHand = useHandLowerFor(userId);
  return (
    <span
      className={cn(
        "flex max-w-full items-center gap-1 truncate bg-ink/70 text-paper",
        TILE_GLASS_REDESIGN,
        "redesign:font-medium",
        inline
          ? // On a very narrow picture the name steps aside, so the mute
            // button is not pushed under "⋯". What the badge says about
            // the person (muted, moderator-muted, connecting) stays; a
            // badge with nothing but the name goes with it.
            cn(
              "min-w-[4.5rem] rounded-md @max-[12rem]/picture:min-w-0 redesign:rounded-full",
              !muted &&
                !serverMuted &&
                !connecting &&
                handPosition === null &&
                // A badge with only the name hugs it under the redesign, no empty tail.
                "@max-[12rem]/picture:hidden redesign:min-w-0",
            )
          : cn("absolute bottom-0 left-0 rounded-tr-md redesign:bottom-2 redesign:left-2 redesign:max-w-[calc(100%-1rem)] redesign:rounded-full", STAGE_LAYER.labels),
        prominent ? "px-2 py-1 text-xs redesign:px-2.5" : "px-1.5 py-0.5 text-[10px] redesign:px-2 redesign:text-[11px]",
      )}
    >
      {serverMuted ? (
        <ShieldBan
          className="h-3 w-3 shrink-0 text-warning"
          role="img"
          aria-label={t("voice.tile.serverMuted", { name })}
        />
      ) : (
        muted && <MicOff className="h-3 w-3 shrink-0 text-danger" />
      )}
      {handPosition !== null && (
        <HandPositionBadge position={handPosition} onLower={lowerHand} />
      )}
      <span className={cn("truncate", inline && "@max-[12rem]/picture:hidden")}>
        {name}
      </span>
      {youLabel && (
        <span className={cn("shrink-0", inline && "@max-[12rem]/picture:hidden")}>
          {` ${youLabel}`}
        </span>
      )}
      {connecting && connectingLabel && (
        <span className="flex items-center gap-1 text-paper-muted">
          <Loader2 className="h-3 w-3 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          {connectingLabel}
        </span>
      )}
    </span>
  );
}

export interface OccupantFace extends SpeakingRef {
  key: string;
  /** This is us. Our own menu has no switch, so we are not listed under "+N". */
  isSelf?: boolean;
  userId?: string;
  /**
   * Set where this person's soundboard clips can be muted: somebody else, in a
   * server call with the board on. Independent of their voice, which may have
   * failed or not started: the clips travel on the socket.
   */
  soundboardUserId?: string;
  displayName: string;
  avatarUrl: string | null;
  volume?: number;
  onSetVolume?: (volume: number) => void;
  shareVolume?: number;
  onSetShareVolume?: (volume: number) => void;
  failed?: boolean;
  onRetry?: () => void;
}

/** How many faces the collapsed bar draws before the rest go behind "+N". */
const BANNER_FACES = 3;

function faceActionable(person: OccupantFace): boolean {
  return Boolean(
    person.onSetVolume ||
      person.onSetShareVolume ||
      person.soundboardUserId ||
      (person.failed && person.onRetry),
  );
}

/**
 * Small overlapped avatar row for the banner states. Three faces fit; past
 * that the count opens a list of the rest, so a fourth person in the call is
 * as reachable as the first.
 */
export function OccupantFaces({ faces }: { faces: OccupantFace[] }) {
  const interactive = faces.some(faceActionable);
  // Ourselves are never listed behind the count: our own menu has no switch.
  const rest = faces.slice(BANNER_FACES).filter((person) => !person.isSelf);
  return (
    <span
      // On a touch screen the faces stop overlapping: each one is a 40px
      // target, and two targets must not share a pixel.
      className="flex shrink-0 -space-x-2 pointer-coarse:space-x-0"
      aria-hidden={interactive ? undefined : true}
    >
      {faces.slice(0, BANNER_FACES).map((person) => (
        <BannerFace key={person.key} person={person} />
      ))}
      {rest.length > 0 && <BannerOverflow faces={rest} />}
    </span>
  );
}

const BANNER_CHIP_CLASS =
  "relative inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full bg-ink-3 px-1.5 text-[10px] font-semibold tabular-nums text-paper-muted ring-1 ring-ink-4";

/**
 * The touch target of a face or the count on the collapsed bar: the drawn
 * circle stays 24px, the button around it is 40px on a coarse pointer.
 */
const BANNER_TARGET_CLASS =
  "inline-flex shrink-0 items-center justify-center pointer-coarse:h-10 pointer-coarse:min-w-10 redesign:pointer-coarse:h-11 redesign:pointer-coarse:min-w-11";

/**
 * The "+N" after the three faces. Pressed, it lists everybody the bar had no
 * room for; picking a name opens that person's audio menu in the same place.
 * Both panels are portalled out of the bar: its dock hides its overflow.
 */
function BannerOverflow({ faces }: { faces: OccupantFace[] }) {
  const { t } = useTranslation();
  const menu = usePeerAudioMenu<HTMLSpanElement>();
  // A clip from anyone behind the count has no face to land on, so the count
  // carries a corner badge while one sounds, and its name says who.
  const group = useSoundboardGroup(
    faces.map((face) => ({ userId: face.userId, name: face.displayName })),
  );
  const playingLabel = soundboardGroupLabel(group.playing, t);
  const countLabel = playingLabel
    ? `${t("voice.audio.moreFaces", { count: faces.length })}. ${playingLabel}`
    : t("voice.audio.moreFaces", { count: faces.length });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const picked = faces.find((face) => face.key === pickedKey) ?? null;
  useEffect(() => {
    if (!menu.open) {
      setPickedKey(null);
    }
  }, [menu.open]);

  if (!faces.some(faceActionable)) {
    return (
      <span aria-hidden="true" className={BANNER_CHIP_CLASS}>
        {group.probes}
        +{faces.length}
        <SoundboardGroupBadge playing={group.playing} />
      </span>
    );
  }
  return (
    <span ref={menu.rootRef} className="relative inline-flex">
      {group.probes}
      <button
        ref={triggerRef}
        type="button"
        data-testid="call-bar-more"
        data-banner-target=""
        aria-haspopup="dialog"
        aria-expanded={menu.open}
        aria-label={countLabel}
        className={cn(
          BANNER_TARGET_CLASS,
          "group rounded-full focus:outline-none",
        )}
        onClick={menu.toggle}
      >
        <span
          className={cn(
            BANNER_CHIP_CLASS,
            "group-hover:bg-ink-4 group-hover:text-paper group-focus-visible:ring-2 group-focus-visible:ring-signal",
          )}
        >
          +{faces.length}
          <SoundboardGroupBadge playing={group.playing} />
        </span>
      </button>
      {/* A button's children are presentational, so the live announcement
          sits beside it. */}
      {playingLabel && (
        <span role="status" className="sr-only">
          {playingLabel}
        </span>
      )}
      {menu.open && !picked && (
        <AnchoredPanel
          label={t("voice.audio.peopleInCall")}
          testId="call-bar-people"
          anchorRef={triggerRef}
          panelRef={menu.panelRef}
          onClose={menu.close}
          side="top"
        >
          <ul className="flex flex-col gap-0.5">
            {faces.map((face) => (
              <li key={face.key}>
                <OverflowPersonRow
                  face={face}
                  onPick={() => setPickedKey(face.key)}
                />
              </li>
            ))}
          </ul>
        </AnchoredPanel>
      )}
      {picked && (
        <PeerAudioMenu
          name={picked.displayName}
          open={menu.open}
          {...faceMenuProps(picked)}
          side="top"
          anchorRef={triggerRef}
          panelRef={menu.panelRef}
          onClose={menu.close}
        />
      )}
    </span>
  );
}

/**
 * One person in the "+N" list. While their clip sounds the row carries the
 * same mark the sidebar row does, and its name says so.
 */
function OverflowPersonRow({
  face: listed,
  onPick,
}: {
  face: OccupantFace;
  onPick: () => void;
}) {
  const { t } = useTranslation();
  const face = useLiveSpeaking(listed);
  const mark = useSoundboardMark(face.userId);
  const title = t("voice.audio.title", { name: face.displayName });
  const label = mark
    ? `${title}. ${t("soundboard.float.played", {
        name: face.displayName,
        sound: soundboardSoundLabel(mark.soundId, t),
      })}`
    : title;
  return (
    <button
      type="button"
      disabled={!faceActionable(face)}
      aria-haspopup="dialog"
      aria-label={label}
      data-testid="call-bar-person"
      className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs text-paper hover:bg-ink-3 focus:outline-none focus-visible:ring-2 focus-visible:ring-signal disabled:cursor-default disabled:text-paper-muted disabled:hover:bg-transparent"
      onClick={onPick}
    >
      <VoiceAvatar
        name={face.displayName}
        avatarUrl={face.avatarUrl}
        size="sm"
        isSpeaking={face.speaking}
      />
      <span className="min-w-0 flex-1 truncate">{face.displayName}</span>
      {face.userId && <SoundboardOccupantMark userId={face.userId} />}
      {face.soundboardUserId && (
        <SoundboardMutedMark
          userId={face.soundboardUserId}
          name={face.displayName}
        />
      )}
    </button>
  );
}

/** The rows of a face's audio menu: the same answer for the bar and its "+N". */
function faceMenuProps(person: OccupantFace) {
  return {
    voice: person.onSetVolume
      ? { volume: person.volume ?? 1, onSetVolume: person.onSetVolume }
      : undefined,
    share: person.onSetShareVolume
      ? { volume: person.shareVolume ?? 1, onSetVolume: person.onSetShareVolume }
      : undefined,
    soundboardUserId: person.soundboardUserId,
    failed: person.failed,
    onRetry: person.onRetry,
  };
}

/**
 * One of the faces on the collapsed bar, and the way to that person's sound
 * while the stage is folded away. Pressed, not hovered: the collapsed bar is
 * what a phone sees for most of a call.
 *
 * The menu is portalled and anchored to the face. Left inside the bar it was
 * clipped to a sliver by the dock's hidden overflow on a desktop, and on a
 * phone it opened downward, under the message box. It opens upward and flips
 * when there is no room.
 */
function BannerFace({ person: listed }: { person: OccupantFace }) {
  const { t } = useTranslation();
  const person = useLiveSpeaking(listed);
  const menu = usePeerAudioMenu<HTMLSpanElement>();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuProps = faceMenuProps(person);
  const actionable = faceActionable(person);
  // The badge belongs to the drawn face, not to the larger touch target.
  const avatar = (
    <span className="relative inline-flex rounded-full">
      <SoundboardFloat userId={person.userId} size="sm" />
      <VoiceAvatar
        name={person.displayName}
        avatarUrl={person.avatarUrl}
        size="sm"
        isSpeaking={person.speaking}
      />
    </span>
  );
  return (
    <span ref={menu.rootRef} className="relative inline-flex">
      {actionable ? (
        <button
          ref={triggerRef}
          type="button"
          data-banner-target=""
          aria-haspopup="dialog"
          aria-expanded={menu.open}
          aria-label={t("voice.audio.title", { name: person.displayName })}
          className={cn(
            BANNER_TARGET_CLASS,
            "rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-signal",
          )}
          onClick={menu.toggle}
        >
          {avatar}
        </button>
      ) : (
        <span className={BANNER_TARGET_CLASS}>{avatar}</span>
      )}
      <PeerAudioMenu
        name={person.displayName}
        open={menu.open}
        {...menuProps}
        side="top"
        anchorRef={triggerRef}
        panelRef={menu.panelRef}
        onClose={menu.close}
      />
    </span>
  );
}

/**
 * A `<video>` bound to a MediaStream. Always muted: call audio already plays
 * through `VoiceAudioSinks` at the app root, and playing it here too would
 * double every voice.
 */
/**
 * One shared screen with its own fullscreen control.
 *
 * The control is per *screen*, not per stage: pressing it puts this share
 * alone on the stage instead of blowing up the two-up grid, which is the bug
 * this component exists to fix.
 *
 * A double click on the video does the same thing, which is the gesture people
 * reach for first and the one the channel stage has always answered
 * (`screen-share-view.tsx`). It sits on the <video> rather than on the frame so
 * that double clicking the button itself is not counted twice.
 */
export function ScreenTileFrame({
  tile,
  videoRef,
  isFullscreen,
  stageFullscreen,
  showName = false,
  clickToFullscreen = false,
  onToggleFullscreen,
  onPin,
  pinned = false,
  audio,
  dismissed,
  className,
  mediaTitle,
  communityName,
  coverUrl,
  registerPipVideo,
}: {
  tile: ScreenShareTile;
  videoRef?: RefObject<WebkitFullscreenVideo | null>;
  isFullscreen: boolean;
  /**
   * The whole stage fills the window or the screen (the control bar's button,
   * or this tile alone). Differs from `isFullscreen`, which is only "this
   * tile is the one alone on it". Defaults to `isFullscreen`.
   */
  stageFullscreen?: boolean;
  /**
   * Hands the stage this share's `<video>` while it can go into PiP, so the
   * control bar's button can pop it out. Returns the matching removal. Must
   * be stable across renders.
   */
  registerPipVideo?: (
    peerId: string,
    video: HTMLVideoElement,
  ) => () => void;
  showName?: boolean;
  /** A click anywhere on the picture blows it up. See `TileClickTarget`. */
  clickToFullscreen?: boolean;
  onToggleFullscreen?: () => void;
  onPin?: () => void;
  pinned?: boolean;
  /**
   * The presenter's sound: their voice, and this share's audio when it carries
   * any. Both rows of one panel rather than a lone slider on the corner of the
   * picture, because "turn the film down but not him" and "turn him down but
   * not the film" are the same question about the same person, and the person
   * asking has to be able to find them together.
   */
  audio?: {
    voice?: PeerAudioTrack;
    share?: PeerAudioTrack;
    soundboardUserId?: string;
  };
  /**
   * The "not watching this one" state, and the way out of it.
   *
   * The tile is KEPT rather than removed, which is the whole trick: the layout
   * maths never change, and the person is told why the screen everybody is
   * talking about is not on their stage. Silently falling back to faces would
   * leave them to rediscover their own decision.
   */
  dismissed?: { active: boolean; onToggle: () => void };
  className?: string;
  /** Party/presenter title for the watch player's lock-screen metadata. */
  mediaTitle?: string;
  /** Server or community name, shown as the lock screen's subtitle. */
  communityName?: string | null;
  /** Server icon, used as lock-screen artwork. */
  coverUrl?: string | null;
}) {
  const { t } = useTranslation();
  const redesign = useRedesign();
  const [moreOpen, setMoreOpen] = useState(false);
  useReportTileMenu(moreOpen);
  const isWakePress = useContext(WakePressContext);
  const fit = useVideoFit("screen");
  const boxRef = useRef<HTMLDivElement>(null);
  const hidePreviewPref = useHideScreenPreview();
  const hideSelfPreview = tile.isSelf && hidePreviewPref;
  // Our own whole-screen share, blown up: the capture contains this window,
  // and this window is the capture, so a live picture here is a tunnel of
  // copies of itself (feedback 130). A still card stands in until the person
  // asks for the picture anyway. Windowed, the preview is small enough to
  // read as what it is, and stays live.
  // Also when the pqp window itself fills the screen: the grid is then the
  // whole capture, so even a small "Your screen" tile is the recursion
  // (feedback 130, follow-up with video).
  const pqpFillsScreen = useWindowFillsScreen();
  const windowFilled = (stageFullscreen ?? isFullscreen) || pqpFillsScreen;
  const mirrorRisk =
    tile.isSelf &&
    windowFilled &&
    !hideSelfPreview &&
    shareMayCaptureThisWindow(
      readShareSurfaceHints(tile.stream, isDesktopApp()),
    );
  const [mirrorShown, setMirrorShown] = useState(false);
  useEffect(() => {
    if (!windowFilled) {
      setMirrorShown(false);
    }
  }, [windowFilled]);
  const mirrorGuard = mirrorRisk && !mirrorShown;
  // `dismissed?.active` too: declining the share swaps the box for a
  // placeholder, and watching again mounts a new one to measure.
  const insets = useVideoInsets(boxRef, [
    tile.stream,
    tile.hlsUrl,
    fit.fit,
    hideSelfPreview,
    mirrorGuard,
    dismissed?.active,
  ]);
  // A share is what the viewer is watching: the slider is its sound, or the
  // presenter's voice when the share carries none.
  const pictureSound = audio?.share ?? audio?.voice;
  const useHls = Boolean(tile.hlsUrl) && !tile.isSelf;
  const ownVideoRef = useRef<WebkitFullscreenVideo | null>(null);
  const shareVideoRef = videoRef ?? ownVideoRef;
  // A peer's live share only. The HLS player carries its own PiP control, and
  // popping out our own screen is a mirror of what we are already looking at.
  const pipSource =
    tile.isSelf || useHls || dismissed?.active ? null : tile.stream;
  const pip = usePictureInPicture(shareVideoRef, pipSource);
  useEffect(() => {
    const video = shareVideoRef.current;
    if (!registerPipVideo || pipSource == null || !video) {
      return;
    }
    return registerPipVideo(tile.peerId, video);
  }, [registerPipVideo, pipSource, shareVideoRef, tile.peerId]);
  const [soundboardMuted, setSoundboardMuted] = useSoundboardUserMuted(
    audio?.soundboardUserId,
  );
  const label = isFullscreen
    ? t("voice.share.exitFullscreen")
    : tile.isSelf
      ? // Naming yourself in your own button reads like somebody else's screen.
        t("voice.share.fullscreen")
      : t("voice.share.fullscreenPeer", { name: tile.presenterName });
  if (dismissed?.active) {
    return (
      <div
        className={cn(
          "relative flex items-center justify-center bg-ink-2 p-4",
          className,
        )}
        data-share-dismissed
      >
        <div className="text-center">
          <p className="text-sm text-paper-muted">
            {t("voice.share.dismissed", { name: tile.presenterName })}
          </p>
          <Button
            variant="secondary"
            size="sm"
            className="mt-2"
            onClick={dismissed.onToggle}
          >
            {t("voice.share.watchAgain")}
          </Button>
        </div>
      </div>
    );
  }

  const moreItems = shareTileMoreItems(t, {
    name: tile.presenterName,
    isSelf: tile.isSelf,
    selfPreview: tile.isSelf
      ? {
          hidden: hideSelfPreview,
          onToggle: () => setHideScreenPreview(!hidePreviewPref),
        }
      : undefined,
    // An HLS player carries its own fill switch beside its quality and
    // volume, so the tile's "⋯" does not offer a second one.
    fit: hideSelfPreview || useHls ? undefined : fit,
    pin: onPin && !redesign ? { pinned, onToggle: onPin } : undefined,
    soundboard:
      audio?.soundboardUserId && !tile.isSelf
        ? {
            muted: soundboardMuted,
            onToggle: () => setSoundboardMuted(!soundboardMuted),
          }
        : undefined,
    dismiss: dismissed ? { onDismiss: dismissed.onToggle } : undefined,
  });

  const revealed =
    moreOpen || hideSelfPreview || mirrorGuard
      ? "opacity-100"
      : "opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-focus-within:opacity-100";
  const moreButton = (
    <Menu items={moreItems} side="top" align="end" onOpenChange={setMoreOpen}>
      <button
        type="button"
        data-testid="share-more"
        aria-label={
          tile.isSelf
            ? t("call.share.moreSelf")
            : t("call.share.more", { name: tile.presenterName })
        }
        className={cn("flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-ink/70 text-paper hover:bg-ink-4 data-[state=open]:bg-ink-4", TILE_BUTTON_REDESIGN)}
      >
        <IconSwap off={MoreHorizontal} on={DotsThree} kind="symbol" offClassName="h-3.5 w-3.5" className="h-4 w-4" />
      </button>
    </Menu>
  );
  const pinButton = onPin && redesign ? (
    <TilePinButton
      name={tile.isSelf ? t("voice.share.yourScreen") : tile.presenterName}
      pinned={pinned}
      onToggle={onPin}
    />
  ) : null;
  const pipButton = pip.available ? (
    <Tooltip label={t("voice.hls.pip")} side="top" align="end">
      <button
        type="button"
        data-testid="share-pip"
        aria-label={t("voice.hls.pip")}
        aria-pressed={pip.active}
        className={cn(
          "flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-ink/70 text-paper hover:bg-ink-4",
          pip.active && "text-signal",
          TILE_BUTTON_REDESIGN,
          pip.active && "redesign:text-accent",
        )}
        onClick={pip.toggle}
      >
        <IconSwap off={PictureInPicture2} on={PictureInPicture} offClassName="h-3.5 w-3.5" className="h-4 w-4" />
      </button>
    </Tooltip>
  ) : null;
  const fullscreenButton =
    !hideSelfPreview && onToggleFullscreen ? (
      <Tooltip label={label} side="top" align="end">
        <button
          type="button"
          // The camera tiles carry a fullscreen button too, so the label
          // alone cannot tell a test which one it pressed.
          data-testid="share-fullscreen"
          aria-pressed={isFullscreen}
          className={cn("flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-ink/70 text-paper hover:bg-ink-4", TILE_BUTTON_REDESIGN)}
          onClick={onToggleFullscreen}
        >
          {isFullscreen ? (
            <IconSwap off={Minimize2} on={CornersIn} kind="symbol" offClassName="h-3.5 w-3.5" className="h-4 w-4" />
          ) : (
            <IconSwap off={Maximize2} on={CornersOut} kind="symbol" offClassName="h-3.5 w-3.5" className="h-4 w-4" />
          )}
        </button>
      </Tooltip>
    ) : null;
  const nameChip = showName ? (
    // Steps aside on a very narrow picture (a third tile on a phone), where
    // its floor pushed the mute button under "⋯".
    <span className="min-w-[4.5rem] truncate rounded-md bg-ink/70 px-1.5 py-0.5 text-[10px] text-paper @max-[12rem]/picture:hidden redesign:@max-[14rem]/picture:hidden redesign:min-w-0 redesign:rounded-full redesign:bg-[color:var(--call-badge-bg)] redesign:px-2 redesign:text-xs redesign:text-[color:var(--call-badge-text)]">
      {tile.isSelf ? t("voice.share.yourScreen") : tile.presenterName}
    </span>
  ) : null;

  return (
    <div ref={boxRef} className={cn("group relative", className)}>
      {hideSelfPreview ? (
        <div
          data-self-preview-hidden=""
          className="flex h-full w-full items-center justify-center bg-ink-2 px-3"
        >
          <p className="text-sm text-paper-muted">
            {t("voice.share.youAreSharing")}
          </p>
        </div>
      ) : mirrorGuard ? (
        <div
          data-self-mirror-guard=""
          className="@container/guard h-full w-full bg-ink-2"
        >
        <div
          // On a small picture the button stands above the tile's own row.
          className="flex h-full w-full flex-col items-center justify-center gap-2 overflow-hidden px-4 text-center redesign:@max-[400px]/guard:justify-end redesign:@max-[400px]/guard:gap-1.5 redesign:@max-[400px]/guard:px-3 redesign:@max-[400px]/guard:pb-[calc(3rem+var(--tile-row-lift,0px))]"
        >
          <p className="line-clamp-4 text-xs text-paper-muted redesign:@max-[400px]/guard:line-clamp-2 redesign:@max-[230px]/guard:sr-only">
            {t("voice.share.mirrorGuard")}
          </p>
          <Button
            variant="secondary"
            size="sm"
            data-testid="share-mirror-show"
            onClick={() => setMirrorShown(true)}
          >
            {t("voice.share.mirrorShowAnyway")}
          </Button>
        </div>
        </div>
      ) : useHls && tile.hlsUrl ? (
        <HlsWatchPlayer
          src={tile.hlsUrl}
          delaySeconds={tile.delaySeconds}
          mode={tile.mode ? watchPlayerMode(tile.mode) : undefined}
          partTargetMs={tile.partTargetMs}
          videoRef={videoRef}
          onDoubleClick={clickToFullscreen ? undefined : onToggleFullscreen}
          className={cn("h-full w-full", videoFitClass(fit.fit))}
          mediaTitle={mediaTitle ?? tile.presenterName}
          communityName={communityName}
          coverUrl={coverUrl}
          bottomActions={
            // Fades with the idle stage like every other picture's row.
            <span
              data-call-chrome="tile"
              className={cn("flex items-center gap-1 redesign:pointer-coarse:gap-3", revealed, TILE_CONTROLS_FADE)}
            >
              {pinButton}
              {moreButton}
              {fullscreenButton}
            </span>
          }
        />
      ) : (
        <StageVideo
          stream={tile.stream}
          videoRef={shareVideoRef}
          onDoubleClick={clickToFullscreen ? undefined : onToggleFullscreen}
          // Contain by default: a crop on a shared screen eats a toolbar or a
          // margin, which is very often the thing being presented. Fill is one
          // press away for the ultrawide monitor letterboxed into a 16:9 tile.
          className={cn("h-full w-full", videoFitClass(fit.fit))}
        />
      )}
      <TileClickTarget
        enabled={Boolean(clickToFullscreen) && !hideSelfPreview}
        label={label}
        onClick={onToggleFullscreen}
      />
      {/* ONE ROW ALONG THE BOTTOM OF THE PICTURE, like a video player's:
          the name and this person's sound on the left, "⋯" and fullscreen
          on the right, fullscreen last, the same row as a camera tile and
          the watch party's player. On the picture itself, not the tile: a
          letterboxed share puts it at the bottom of what is drawn
          (`useVideoInsets`), not in a black band. The stage keeps the call
          bar's band below every picture (`--call-bar-h`), so this row is
          never under the bar's box. The buttons follow the tile's hover; a
          touch device, which has no hover, keeps them. A share that arrives
          as HLS hands "⋯" and fullscreen to its player's own row instead. */}
      {useHls ? (
        nameChip && (
          <span
            className={cn(
              "pointer-events-none absolute bottom-[min(calc(0.5rem+var(--tile-row-lift,0px)),calc(100%-2.25rem))] left-2 flex max-w-[50%]",
              STAGE_LAYER.labels,
            )}
          >
            {nameChip}
          </span>
        )
      ) : (
        <div
          data-share-row=""
          data-call-chrome="tile"
          className={cn(
            "@container/picture pointer-events-none absolute flex items-end justify-between gap-2",
            STAGE_LAYER.tileControls,
            TILE_CONTROLS_FADE,
          )}
          style={{
            left: insets.left + 8,
            right: insets.right + 8,
            bottom: `min(calc(${insets.bottom + 8}px + var(--tile-row-lift, 0px)), calc(100% - 2.25rem))`,
          }}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            {nameChip}
            {pictureSound && (
              <PictureVolume
                name={tile.presenterName}
                track={pictureSound}
                kind={audio?.share ? "share" : "voice"}
                className={cn("pointer-events-auto", revealed)}
                ignoreChange={isWakePress}
              />
            )}
          </div>
          <div
            data-share-controls=""
            // The fit control is in "⋯"; the state it reports stays here.
            data-tile-fit={fit.fit}
            className={cn("pointer-events-auto flex shrink-0 items-center gap-1.5 redesign:pointer-coarse:gap-3", revealed)}
          >
            {pinButton}
            {moreButton}
            {pipButton}
            {fullscreenButton}
          </div>
        </div>
      )}
      {/* The presenter's clip, where a camera tile puts it. While a share is
          on stage the sidebar is a rail and the presenter is not a strip chip,
          so this is the one place their clip shows. It takes no pointer. */}
      <SoundboardFloat userId={tile.userId ?? undefined} />
    </div>
  );
}

function StageVideo({
  stream,
  mirrored = false,
  className,
  videoRef,
  onDoubleClick,
  label,
}: {
  stream: MediaStream | null;
  mirrored?: boolean;
  className?: string;
  videoRef?: RefObject<WebkitFullscreenVideo | null>;
  /** Only shares and camera tiles pass this. */
  onDoubleClick?: () => void;
  label?: string;
}) {
  const ownRef = useRef<HTMLVideoElement>(null);
  const ref = (videoRef ?? ownRef) as RefObject<HTMLVideoElement | null>;
  useEffect(() => {
    const video = ref.current;
    if (!video) {
      return;
    }
    // Through the binding rather than `srcObject` directly, so an SFU stream
    // gets its element measured for adaptive streaming. See
    // `lib/remote-video-binding.ts`; on the mesh it is the same two lines.
    return bindRemoteVideo(video, stream);
  }, [ref, stream]);
  return (
    <video
      ref={ref}
      autoPlay
      playsInline
      muted
      aria-label={label}
      onDoubleClick={onDoubleClick}
      className={cn(className, mirrored && "-scale-x-100")}
    />
  );
}
