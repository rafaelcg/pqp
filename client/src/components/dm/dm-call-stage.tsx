import { Phone } from "lucide-react";
import { Phone as PhoneFill } from "@phosphor-icons/react";
import { IconSwap } from "@/components/ui/icon";
import type { DmSummary } from "@pqp/shared";
import type { VoiceState } from "@/hooks/use-voice";
import type { CallStageShape } from "@/lib/call-split";
import type { VideoQuality } from "@/lib/video-quality";
import type { ScreenFrameRate } from "@/lib/hls-capture-rate";
import { useTranslation } from "@/lib/i18n";
import { conversationTitle } from "@/lib/conversations";
import {
  CallStage,
  OccupantFaces,
  type CallStageStatus,
} from "@/components/voice/call-stage";

/**
 * The call surface of a conversation — a stage on top of a thread you are
 * already reading.
 *
 * Renders nothing while there is no call. Somebody else in a call here is a
 * slim "N in call · Join" banner. Once we are in it, the shared `CallStage`
 * owns the picture: a slim bar for voice-only, the full stage when a camera
 * or a screen is on.
 */
export function DmCallStage({
  conversation,
  currentUser,
  voiceState,
  videoQuality,
  screenFrameRate,
  onJoinCall,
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
  onSetPeerVolume,
  onSetScreenVolume,
  composerHidden,
  stageHidden,
  picturesInPopout = false,
  onMinimizeToPopout,
  onDismissShare,
  onWatchShare,
  onStopScreenShare,
  onFocusScreenShare,
  onToggleRaisedHand,
  compactPeers = false,
  fill = false,
  onShapeChange,
}: {
  conversation: DmSummary;
  currentUser: {
    id: string;
    displayName: string;
    avatarUrl: string | null;
  } | null;
  voiceState: VoiceState;
  videoQuality: VideoQuality;
  screenFrameRate?: ScreenFrameRate;
  onJoinCall: () => void;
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
  /** Turn one person's voice, or their share's sound, up or down here. */
  onSetPeerVolume?: (userId: string, volume: number) => void;
  onSetScreenVolume?: (userId: string, volume: number) => void;
  /** See `CallStage`\'s prop of the same name. */
  composerHidden?: boolean;
  /** The video pane is put away; the controls stay in the composer. */
  stageHidden?: boolean;
  /** See `CallStage.picturesInPopout`. */
  picturesInPopout?: boolean;
  /** See `CallStage.onMinimizeToPopout`. */
  onMinimizeToPopout?: () => void;
  /** Stop watching one share, or press "Assistir" on it. */
  onDismissShare?: (peerId: string) => void;
  onWatchShare?: (peerId: string) => void;
  onStopScreenShare?: () => void;
  onFocusScreenShare?: (peerId: string) => void;
  /**
   * Our own hand in this call's queue. No `onLowerHand` here on purpose: a
   * conversation has no moderators, so nobody can lower anybody else's.
   */
  onToggleRaisedHand?: () => void;
  compactPeers?: boolean;
  /** The pane's divider owns the stage's height. See `CallSplit`. */
  fill?: boolean;
  onShapeChange?: (shape: CallStageShape) => void;
}) {
  const { t } = useTranslation();
  const channelId = conversation.channelId;
  const occupants = voiceState.occupancy[channelId] ?? [];
  const inThisCall =
    voiceState.voiceChannelId === channelId && voiceState.status !== "idle";

  if (!inThisCall && occupants.length === 0) {
    return null;
  }

  if (!inThisCall) {
    return (
      <div className="flex items-center gap-3 border-b border-border/60 bg-surface-1/70 px-4 py-2 redesign:mx-3 redesign:mt-2 redesign:rounded-full redesign:border redesign:border-[color:var(--card-border)] redesign:bg-[color:var(--card-bg)] redesign:py-1.5 redesign:pl-2 redesign:pr-1.5">
        <OccupantFaces
          faces={occupants.map((person) => ({
            key: person.peerId,
            displayName: person.displayName,
            avatarUrl: person.avatarUrl,
          }))}
        />
        <p className="min-w-0 flex-1 truncate text-sm text-text-tertiary redesign:text-text-secondary">
          {t("call.panel.inCall", { count: occupants.length })}
        </p>
        <button
          type="button"
          className="flex items-center gap-1.5 rounded-md bg-success/90 px-3 py-1.5 text-xs font-semibold text-surface-0 hover:bg-success redesign:h-[var(--control-sm)] redesign:rounded-full redesign:bg-success redesign:px-4 redesign:text-sm redesign:hover:bg-[color:var(--call-answer-hover)] redesign:focus-visible:outline-none redesign:focus-visible:ring-2 redesign:focus-visible:ring-offset-2 redesign:focus-visible:ring-offset-[color:var(--card-bg)] redesign:focus-visible:ring-[color:var(--color-focus-ring)]"
          onClick={onJoinCall}
        >
          <IconSwap off={Phone} on={PhoneFill} offClassName="h-3.5 w-3.5" />
          {t("call.panel.join")}
        </button>
      </div>
    );
  }

  const declinedNames = voiceState.callDeclinedUserIds
    .map(
      (userId) =>
        conversation.participants.find((person) => person.id === userId)
          ?.displayName ?? null,
    )
    .filter((name): name is string => name !== null);

  return (
    <CallStage
      channelId={channelId}
      title={conversationTitle(conversation.participants)}
      currentUser={currentUser}
      voiceState={voiceState}
      videoQuality={videoQuality}
      screenFrameRate={screenFrameRate}
      ringFaces={conversation.participants.map((person) => ({
        id: person.id,
        displayName: person.displayName,
        avatarUrl: person.avatarUrl,
      }))}
      declinedNames={declinedNames}
      playOutgoingRingtone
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
      onSetPeerVolume={onSetPeerVolume}
      onSetScreenVolume={onSetScreenVolume}
      composerHidden={composerHidden}
      stageHidden={stageHidden}
      picturesInPopout={picturesInPopout}
      onMinimizeToPopout={onMinimizeToPopout}
      onDismissShare={onDismissShare}
      onWatchShare={onWatchShare}
      onStopScreenShare={onStopScreenShare}
      onFocusScreenShare={onFocusScreenShare}
      onToggleRaisedHand={onToggleRaisedHand}
      compactPeers={compactPeers}
      fill={fill}
      onShapeChange={onShapeChange}
    />
  );
}
