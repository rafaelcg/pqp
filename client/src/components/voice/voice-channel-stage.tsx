import type { AudienceModeHostControls } from "@/components/voice/audience-mode";
import type { ReactNode } from "react";
import type { VoiceInputMode, VoiceState } from "@/hooks/use-voice";
import type { CallStageShape } from "@/lib/call-split";
import type { VideoQuality } from "@/lib/video-quality";
import type { ScreenFrameRate } from "@/lib/hls-capture-rate";
import { CallStage, type CallStageStatus } from "@/components/voice/call-stage";
import type { StageOccupantModeration } from "@/components/voice/room-card-menu";

/**
 * Server voice channel mount of the shared call stage.
 *
 * Idle join lives in the chat header and the channel list, not here. This
 * renders only while we are joining or connected to *this* channel.
 */
export function VoiceChannelStage({
  channelId,
  serverId = null,
  channelName,
  serverName = null,
  serverIconUrl = null,
  currentUser,
  voiceState,
  videoQuality,
  screenFrameRate,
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
  composerHidden,
  stageHidden,
  picturesInPopout = false,
  onMinimizeToPopout,
  roomListOnScreen,
  onStopScreenShare,
  onFocusScreenShare,
  inputMode,
  pushToTalkKeyLabel,
  windowFocused,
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
  fill = false,
  onShapeChange,
  watchPartyChrome,
  isWatchPartyChannel,
  presenterStage,
}: {
  channelId: string;
  serverId?: string | null;
  channelName: string;
  serverName?: string | null;
  serverIconUrl?: string | null;
  currentUser: {
    id: string;
    displayName: string;
    avatarUrl: string | null;
  } | null;
  voiceState: VoiceState;
  videoQuality: VideoQuality;
  screenFrameRate?: ScreenFrameRate;
  onLeave: () => void;
  onToggleMute: () => void;
  onDismissMicFallbackNotice: () => void;
  /** The audio self-repair's card (`lib/audio-health-monitor.ts`). */
  onRepairAudio?: () => void;
  onDismissAudioHealthPrompt?: () => void;
  onToggleCamera: () => void;
  onVideoQualityChange: (quality: VideoQuality) => void;
  onScreenFrameRateChange?: (rate: ScreenFrameRate) => void;
  onStartScreenShare?: (
    intent?: { preferBrowserTab?: boolean },
  ) => void | Promise<void>;
  onShareWithoutSound?: () => void;
  /** See `CallStage`'s prop of the same name. */
  stageStatus?: CallStageStatus;
  onDismissError?: () => void;
  /** See `CallStage`\'s prop of the same name. */
  composerHidden?: boolean;
  /** The video pane is put away; the controls stay in the composer. */
  stageHidden?: boolean;
  /** See `CallStage.picturesInPopout`. */
  picturesInPopout?: boolean;
  /** See `CallStage.onMinimizeToPopout`. */
  onMinimizeToPopout?: () => void;
  /** See `CallStage`'s prop of the same name. */
  roomListOnScreen?: boolean;
  onStopScreenShare?: () => void;
  onFocusScreenShare?: (peerId: string) => void;
  inputMode?: VoiceInputMode;
  pushToTalkKeyLabel?: string | null;
  windowFocused?: boolean;
  onPushToTalk?: (held: boolean) => void;
  onSetPeerVolume?: (peerId: string, volume: number) => void;
  onSetScreenVolume?: (userId: string, volume: number) => void;
  onDismissShare?: (peerId: string) => void;
  onWatchShare?: (peerId: string) => void;
  onDismissCamera?: (peerId: string) => void;
  onWatchCamera?: (peerId: string) => void;
  onRetryPeer?: (peerId: string) => void;
  /** Our own hand in this room's queue. */
  onToggleRaisedHand?: () => void;
  /** `Permission.MUTE_MEMBERS` here: may lower somebody else's hand. */
  canLowerHands?: boolean;
  onLowerHand?: (userId: string) => void;
  onLowerAllHands?: () => void;
  /** Audience mode, for somebody who runs the stage (`audience-mode.tsx`). */
  audienceHost?: AudienceModeHostControls | null;
  /** What a room card's right-click menu may do to somebody. See `CallStage`. */
  occupantModeration?: StageOccupantModeration;
  compactPeers?: boolean;
  /** See `CallStage.watchPartyChrome`. */
  watchPartyChrome?: boolean;
  /** See `CallStage.isWatchPartyChannel`. */
  isWatchPartyChannel?: boolean;
  /** See `CallStage.presenterStage`. */
  presenterStage?: (stream: MediaStream | null) => ReactNode;
  /** The pane's divider owns the stage's height. See `CallSplit`. */
  fill?: boolean;
  onShapeChange?: (shape: CallStageShape) => void;
}) {
  const inThisCall =
    voiceState.voiceChannelId === channelId && voiceState.status !== "idle";
  if (!inThisCall) {
    return null;
  }

  return (
    <CallStage
      channelId={channelId}
      serverId={serverId}
      title={channelName}
      serverName={serverName}
      serverIconUrl={serverIconUrl}
      currentUser={currentUser}
      voiceState={voiceState}
      videoQuality={videoQuality}
      screenFrameRate={screenFrameRate}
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
      composerHidden={composerHidden}
      stageHidden={stageHidden}
      picturesInPopout={picturesInPopout}
      onMinimizeToPopout={onMinimizeToPopout}
      roomListOnScreen={roomListOnScreen}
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
      onLowerAllHands={onLowerAllHands}
      audienceHost={audienceHost}
      occupantModeration={occupantModeration}
      compactPeers={compactPeers}
      watchPartyChrome={watchPartyChrome}
      isWatchPartyChannel={isWatchPartyChannel}
      presenterStage={presenterStage}
      ringWhenAlone={false}
      fill={fill}
      onShapeChange={onShapeChange}
    />
  );
}
