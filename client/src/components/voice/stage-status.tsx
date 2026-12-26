import {
  useEffect,
  useId,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  ArrowsClockwise,
  CaretDown,
  EyeSlash,
  MonitorArrowUp,
  SpeakerSlash,
  WifiSlash,
  X,
} from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { RadioGroup } from "@/components/ui/radio-group";
import { useMediaQuery } from "@/components/ui/use-media-query";
import { TILE_BUTTON_REDESIGN } from "@/components/voice/call-control-classes";
import { usePhoneWidth } from "@/lib/phone-tabs";
import type { CallReconnect } from "@/lib/call-reconnect";
import { desktopShareCapabilities } from "@/lib/desktop";
import { detectPlatform, readPlatformSignals } from "@/lib/downloads";
import {
  SCREEN_FRAME_RATES,
  type ScreenFrameRate,
} from "@/lib/hls-capture-rate";
import { useTranslation, type MessageKey } from "@/lib/i18n";
import { linuxShellShareAudioUnavailableReason } from "@/lib/linux-shell-share-audio";
import {
  getMacShareAudioPermission,
  subscribeMacShareAudioPermission,
} from "@/lib/mac-share-audio-permission";
import { openMacShareAudioSettings } from "@/lib/mac-shell-share-audio";
import { ensureNativeShareAudio } from "@/lib/native-share-audio";
import { liveScreenCaptureEnvironment } from "@/lib/screen-capture-audio";
import {
  SHARE_NO_SOUND_FIX_COPY,
  shareNoSoundFix,
  shareNoSoundFixCanRetry,
  type ShareNoSoundFix,
} from "@/lib/share-no-sound-fix";
import { isChromiumUserAgent } from "@/lib/share-no-sound-hint";
import { STAGE_LAYER } from "@/lib/stage-layers";
import { cn } from "@/lib/utils";
import type { VideoQuality } from "@/lib/video-quality";

/**
 * WHAT THE CALL STAGE SAYS ABOUT ITSELF, under the redesign (`docs/DESIGN.md`,
 * "The call"): a share with no sound, a hidden preview, a call coming back,
 * the quality of what is going out. Each is a sentence about what is
 * happening, one about what the others get, and the one thing to press.
 *
 * Drawn only by `call-stage.tsx`, only under the redesign and never in a
 * watch party, which has its own words for all of it.
 */

/** A row under the picture: an icon, two lines, and what to do about it. */
function StageStrip({
  tone,
  icon,
  title,
  body,
  brief,
  compact = false,
  children,
  onDismiss,
  dismissLabel,
  ...rest
}: {
  /** `alert` is the one solid fill on the stage beside the hang-up. */
  tone: "alert" | "quiet";
  icon: ReactNode;
  title: string;
  body?: string;
  /** Compact only: the few words that stay under the title. */
  brief?: string;
  /**
   * One line and its action, with the rest a tap away: on a phone and beside
   * a picture that is already small, these rows were taking the picture's
   * and the chat's height (`docs/DESIGN.md`, "The phone").
   */
  compact?: boolean;
  children?: ReactNode;
  onDismiss?: () => void;
  dismissLabel?: string;
  "data-testid": string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  if (compact) {
    const onAlert =
      tone === "alert" &&
      "text-[color:var(--call-alert-ink)] hover:bg-[color:var(--call-alert-hover)] hover:text-[color:var(--call-alert-ink)] focus-visible:ring-[color:var(--call-alert-ink)]";
    return (
      <div
        role="status"
        data-tone={tone}
        data-compact=""
        className={cn(
          "w-full rounded-[var(--call-tile-radius)] py-1 pl-3 pr-1 motion-safe:animate-rise",
          tone === "alert"
            ? "bg-[color:var(--call-alert-bg)] text-[color:var(--call-alert-ink)]"
            : "bg-[color:var(--call-tile-bg)] text-text shadow-[inset_0_0_0_1px_var(--call-tile-edge)]",
        )}
        {...rest}
      >
        <div className="flex flex-wrap items-center justify-end gap-x-1">
          <span className={cn("mr-1.5 shrink-0", tone === "quiet" && "text-text-secondary")}>
            {icon}
          </span>
          <p className="min-w-[7rem] flex-1 text-sm leading-tight text-pretty">
            <span className="block font-semibold">{title}</span>
            {brief && !open && (
              <span className={cn("block text-xs", tone === "quiet" && "text-text-secondary")}>
                {brief}
              </span>
            )}
          </p>
          <span className="flex shrink-0 items-center gap-0.5">
            {children}
            {body && (
              <IconButton
                label={t("voice.stage.details")}
                size="md"
                aria-expanded={open}
                aria-controls={bodyId}
                onClick={() => setOpen((now) => !now)}
                className={cn("pointer-coarse:h-11 pointer-coarse:w-11", onAlert)}
              >
                <CaretDown
                  weight="bold"
                  aria-hidden="true"
                  className={cn("motion-safe:transition-transform", open && "rotate-180")}
                />
              </IconButton>
            )}
            {onDismiss && dismissLabel && (
              <IconButton
                label={dismissLabel}
                size="md"
                onClick={onDismiss}
                className={cn("pointer-coarse:h-11 pointer-coarse:w-11", onAlert)}
              >
                <X weight="bold" aria-hidden="true" />
              </IconButton>
            )}
          </span>
        </div>
        {body && open && (
          <p
            id={bodyId}
            className={cn("pb-2 pr-2 pt-1 text-sm text-pretty", tone === "quiet" && "text-text-secondary")}
          >
            {body}
          </p>
        )}
      </div>
    );
  }
  return (
    <div
      role="status"
      data-tone={tone}
      className={cn(
        "flex w-full items-center gap-3 rounded-[var(--call-tile-radius)] py-2.5 pl-3.5 pr-2.5 motion-safe:animate-rise",
        tone === "alert"
          ? "bg-[color:var(--call-alert-bg)] text-[color:var(--call-alert-ink)]"
          : "bg-[color:var(--call-tile-bg)] text-text shadow-[inset_0_0_0_1px_var(--call-tile-edge)]",
      )}
      {...rest}
    >
      <span
        className={cn("shrink-0", tone === "quiet" && "text-text-secondary")}
      >
        {icon}
      </span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2">
        <p className="min-w-[min(100%,14rem)] flex-1 text-sm text-pretty">
          <span className="block font-semibold">{title}</span>
          {body && (
            <span
              className={cn("block", tone === "quiet" && "text-text-secondary")}
            >
              {body}
            </span>
          )}
        </p>
        {children && (
          <span className="flex max-w-full flex-wrap items-center gap-2">
            {children}
          </span>
        )}
      </div>
      {onDismiss && dismissLabel && (
        <IconButton
          label={dismissLabel}
          size="md"
          onClick={onDismiss}
          className={cn(
            tone === "alert" &&
              "text-[color:var(--call-alert-ink)] hover:bg-[color:var(--call-alert-hover)] hover:text-[color:var(--call-alert-ink)] focus-visible:ring-[color:var(--call-alert-ink)]",
          )}
        >
          <X weight="bold" aria-hidden="true" />
        </IconButton>
      )}
    </div>
  );
}

/**
 * Below 80rem the stage shares the window with two columns and the chat, and
 * a strip that wraps to three lines took a third of the picture.
 */
const TIGHT_STAGE_QUERY = "(max-width: 79.999rem)";

/** The button on the solid strip: the strip's own ink, turned inside out. */
const ALERT_ACTION =
  "bg-[color:var(--call-alert-ink)] text-[color:var(--call-alert-bg)] shadow-none hover:bg-[color:var(--call-alert-ink)] hover:opacity-90 focus-visible:ring-[color:var(--call-alert-ink)] focus-visible:ring-offset-[color:var(--call-alert-bg)]";

/** The fix for this machine, kept current as the shell answers. */
function useShareNoSoundFix(serverId: string | null): ShareNoSoundFix {
  const macPermission = useSyncExternalStore(
    subscribeMacShareAudioPermission,
    getMacShareAudioPermission,
    getMacShareAudioPermission,
  );
  // The Windows app's own capture is a per-server switch, answered once and
  // cached; until it is, the older path decides, which can only under-promise.
  const [nativeShareAudio, setNativeShareAudio] = useState(false);
  useEffect(() => {
    let live = true;
    void ensureNativeShareAudio(serverId).then((on) => {
      if (live) {
        setNativeShareAudio(on);
      }
    });
    return () => {
      live = false;
    };
  }, [serverId]);
  return shareNoSoundFix({
    env: liveScreenCaptureEnvironment({ nativeShareAudio }),
    platform: detectPlatform(readPlatformSignals()),
    chromium: isChromiumUserAgent(navigator.userAgent),
    flatpak: desktopShareCapabilities()?.flatpak === true,
    linuxUnavailable: linuxShellShareAudioUnavailableReason(),
    macPermissionMissing: macPermission !== null,
  });
}

/** Our own share is going out with no sound. */
export function OwnShareNoSoundStrip({
  serverId,
  reason,
  onShareAgain,
  onDismiss,
}: {
  serverId: string | null;
  /** The notice that knows why this share lost its sound, when there is one. */
  reason?: string | null;
  /** Stop this share and open the picker again. */
  onShareAgain?: () => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const fix = useShareNoSoundFix(serverId);
  const compact = useMediaQuery(TIGHT_STAGE_QUERY, false);
  const copy = SHARE_NO_SOUND_FIX_COPY[fix];
  const advice =
    reason ?? t(copy.key, copy.context ? { context: copy.context } : undefined);
  return (
    <StageStrip
      data-testid="stage-own-share-no-sound"
      tone="alert"
      icon={<Icon icon={SpeakerSlash} size="lg" />}
      title={t("voice.stage.noSound.title")}
      body={`${t("voice.stage.noSound.body")} ${advice}`}
      compact={compact}
      onDismiss={onDismiss}
      dismissLabel={t("common.close")}
    >
      {fix === "macPermission" ? (
        <Button
          size="sm"
          className={ALERT_ACTION}
          onClick={() => void openMacShareAudioSettings()}
        >
          {t("voice.macShareAudio.openSettings")}
        </Button>
      ) : shareNoSoundFixCanRetry(fix) && onShareAgain ? (
        <Button
          size="sm"
          data-testid="stage-share-again"
          className={ALERT_ACTION}
          onClick={onShareAgain}
        >
          {t(compact ? "voice.stage.noSound.againShort" : "voice.stage.noSound.again")}
        </Button>
      ) : null}
    </StageStrip>
  );
}

/** Somebody else's share arrived with no sound. */
export function PeerShareNoSoundStrip({
  name,
  onDismiss,
  whole = false,
}: {
  name: string;
  /** Asked for, so it comes with its explanation open. */
  whole?: boolean;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const tight = useMediaQuery(TIGHT_STAGE_QUERY, false);
  return (
    <StageStrip
      data-testid="stage-peer-share-no-sound"
      tone="quiet"
      icon={<Icon icon={SpeakerSlash} size="lg" />}
      title={t("voice.stage.noSoundPeer.title", { name })}
      body={t("voice.stage.noSoundPeer.body", { name })}
      compact={tight && !whole}
      onDismiss={onDismiss}
      dismissLabel={t("common.close")}
    />
  );
}

/** The same on a phone: a glyph on the picture, and the row when it is tapped. */
export function PeerShareNoSoundGlyph({
  name,
  open,
  onToggle,
}: {
  name: string;
  open: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  return (
    <span className={cn("absolute left-2 top-2", STAGE_LAYER.tileControls)}>
      <button
        type="button"
        data-testid="stage-peer-share-no-sound-glyph"
        aria-label={t("voice.stage.noSoundPeer.title", { name })}
        aria-expanded={open}
        className={cn(
          "flex items-center justify-center rounded-full",
          TILE_BUTTON_REDESIGN,
        )}
        onClick={onToggle}
      >
        <Icon icon={SpeakerSlash} size="sm" />
      </button>
    </span>
  );
}

/** Our preview is hidden and it was the only picture: this takes its place. */
export function HiddenPreviewCard({ onShow }: { onShow: () => void }) {
  const { t } = useTranslation();
  return (
    <div
      role="status"
      data-testid="stage-hidden-preview"
      className="flex h-full w-full flex-col items-center justify-center gap-2 overflow-hidden rounded-[var(--call-tile-radius)] bg-[color:var(--call-tile-bg)] p-4 text-center shadow-[inset_0_0_0_1px_var(--call-tile-edge)]"
    >
      <Icon icon={EyeSlash} size="lg" className="h-7 w-7 text-text-secondary" />
      <p className="mt-1 font-display text-lg font-semibold text-text">
        {t("voice.stage.hiddenPreview.title")}
      </p>
      <p className="max-w-sm text-sm text-pretty text-text-secondary">
        {t("voice.stage.hiddenPreview.body")}
      </p>
      <Button
        size="sm"
        data-testid="own-share-strip-show"
        className="mt-2"
        onClick={onShow}
      >
        {t("voice.share.showPreview")}
      </Button>
    </div>
  );
}

/** The same, as a row, while somebody else's picture has the stage. */
export function HiddenPreviewStrip({ onShow }: { onShow: () => void }) {
  const { t } = useTranslation();
  return (
    <StageStrip
      data-testid="own-share-strip"
      tone="quiet"
      icon={<Icon icon={EyeSlash} size="lg" />}
      title={t("voice.stage.hiddenPreview.title")}
      body={t("voice.stage.hiddenPreview.body")}
    >
      <Button
        size="sm"
        variant="secondary"
        data-testid="own-share-strip-show"
        onClick={onShow}
      >
        {t("voice.share.showPreview")}
      </Button>
    </StageStrip>
  );
}

/**
 * The video is put away and our screen is still going out (issue 1590). Drawn at
 * the top of the chat, where the video was.
 */
export function StillSharingStrip({ onStop }: { onStop?: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="px-3 pt-3">
      <StageStrip
        data-testid="still-sharing-strip"
        tone="quiet"
        icon={
          <Icon icon={MonitorArrowUp} size="lg" className="text-accent-text" />
        }
        title={t("voice.stage.stillSharing.title")}
        body={t("voice.stage.stillSharing.body")}
      >
        {onStop && (
          <Button
            size="sm"
            variant="danger"
            data-testid="still-sharing-stop"
            onClick={onStop}
          >
            {t("voice.bar.stopShare")}
          </Button>
        )}
      </StageStrip>
    </div>
  );
}

const RECONNECT_BODY: Record<CallReconnect, MessageKey> = {
  held: "voice.stage.reconnect.held",
  alone: "voice.stage.reconnect.alone",
  unsure: "voice.stage.reconnect.unsure",
  lost: "voice.stage.reconnect.lost",
  away: "voice.stage.reconnect.away",
};

function ReconnectActions({
  onRetry,
  onCheck,
}: {
  onRetry?: () => void;
  onCheck: () => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      {onRetry && (
        <Button size="sm" data-testid="stage-reconnect-retry" onClick={onRetry}>
          <Icon icon={ArrowsClockwise} kind="symbol" size="sm" />
          {t("connection.retryNow")}
        </Button>
      )}
      <Button size="sm" variant="secondary" onClick={onCheck}>
        {t("connection.check")}
      </Button>
    </>
  );
}

/**
 * The connection dropped and the call is still up: a strip, because the
 * picture under it is live and worth looking at.
 */
export function ReconnectStrip({
  state,
  onRetry,
  onCheck,
}: {
  state: "held" | "alone" | "unsure";
  onRetry?: () => void;
  onCheck: () => void;
}) {
  const { t } = useTranslation();
  const compact = usePhoneWidth();
  return (
    <StageStrip
      data-testid="stage-reconnect"
      tone="quiet"
      icon={<Icon icon={WifiSlash} kind="symbol" size="lg" />}
      title={t("voice.stage.reconnect.title")}
      body={t(RECONNECT_BODY[state])}
      brief={t("voice.stage.reconnect.stay")}
      compact={compact}
    >
      {compact ? (
        <Button
          size="sm"
          data-testid={onRetry ? "stage-reconnect-retry" : undefined}
          className="min-h-11"
          onClick={onRetry ?? onCheck}
        >
          {t(onRetry ? "connection.retryNow" : "connection.check")}
        </Button>
      ) : (
        <ReconnectActions onRetry={onRetry} onCheck={onCheck} />
      )}
    </StageStrip>
  );
}

/**
 * The media is gone too. Over a dimmed picture while there is one frozen
 * under it, or as the whole stage once the call has been taken down.
 */
export function ReconnectCard({
  state,
  over,
  onRetry,
  onCheck,
}: {
  state: "lost" | "away";
  /**
   * What it covers: the picture's own box, a stage whose picture has a margin
   * round it, or the whole stage when there is no picture to dim. A scrim past
   * the picture's edge is a grey slab on a light stage.
   */
  over: "picture" | "inset" | "stage";
  onRetry?: () => void;
  onCheck: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      data-testid="stage-reconnect"
      data-state={state}
      className={cn(
        // Over the tiles and their controls, under the call bar.
        STAGE_LAYER.badges,
        "absolute flex items-center justify-center p-4 motion-safe:animate-fade-in",
        over === "inset" ? "inset-3" : "inset-0",
        over === "stage"
          ? "bg-[color:var(--call-stage-bg)]"
          : "rounded-[var(--call-tile-radius)] bg-[color:var(--dialog-scrim)]",
      )}
    >
      <div
        role="status"
        className="flex w-full max-w-sm flex-col items-center gap-2 rounded-[var(--radius-card)] bg-[color:var(--call-bar-bg)] p-6 text-center shadow-[var(--call-bar-shadow)] ring-1 ring-[color:var(--call-bar-border)]"
      >
        <span aria-hidden="true" className="flex h-6 items-end gap-1.5">
          {[0, 150, 300].map((delay) => (
            <span
              key={delay}
              className="h-2.5 w-2.5 rounded-full bg-[color:var(--call-speaking)] motion-safe:animate-bounce"
              style={{ animationDelay: `${delay}ms` }}
            />
          ))}
        </span>
        <p className="mt-1 font-display text-lg font-semibold text-text">
          {t("voice.stage.reconnect.title")}
        </p>
        <p className="text-sm text-pretty text-text-secondary">
          {t(RECONNECT_BODY[state])}
        </p>
        <span className="mt-2 flex flex-wrap justify-center gap-2">
          <ReconnectActions onRetry={onRetry} onCheck={onCheck} />
        </span>
      </div>
    </div>
  );
}

const QUALITY_SHORT: Record<VideoQuality, MessageKey> = {
  auto: "voice.stage.quality.auto",
  "1080p": "settings.voice.videoQuality.1080p",
  "720p": "settings.voice.videoQuality.720p",
  "480p": "settings.voice.videoQuality.480p",
  "360p": "settings.voice.videoQuality.360p",
};
const FRAMES_SHORT: Record<ScreenFrameRate, string | null> = {
  auto: null,
  "30": "30",
  "60": "60",
};

/**
 * What our share is going out at, always in view while we share, and one
 * press to change it. The same two settings as the sliders button in the call
 * bar, which keeps the rest (what is arriving, sharpness or motion first).
 *
 * On a narrow stage the two rows of choices become one button that says the
 * current pair and opens that same menu.
 */
export function ShareQualityRow({
  quality,
  qualities,
  onQualityChange,
  frameRate,
  onFrameRateChange,
  onOpenMenu,
  onStop,
}: {
  quality: VideoQuality;
  qualities: readonly VideoQuality[];
  onQualityChange: (quality: VideoQuality) => void;
  frameRate: ScreenFrameRate;
  onFrameRateChange?: (rate: ScreenFrameRate) => void;
  onOpenMenu?: () => void;
  onStop?: () => void;
}) {
  const { t } = useTranslation();
  const frames = (rate: ScreenFrameRate) =>
    FRAMES_SHORT[rate] ?? t("voice.stage.quality.auto");
  const group = "flex items-center gap-2 text-xs text-text-secondary";
  return (
    <div
      data-testid="stage-share-quality"
      className="@container w-full"
    >
      <div className="flex w-full items-center justify-between gap-x-4 gap-y-2">
        <div className="hidden min-w-0 items-center gap-x-4 @min-[38rem]:flex">
          <div className={group}>
            <span aria-hidden="true">{t("voice.stage.quality.size")}</span>
            <RadioGroup
              size="sm"
              fit="content"
              // Each change goes out to everybody: arrows look, Enter picks.
              activation="manual"
              label={t("voice.stage.quality.sizeLabel")}
              value={quality}
              onValueChange={onQualityChange}
              options={qualities.map((value) => ({
                value,
                label: t(QUALITY_SHORT[value]),
              }))}
            />
          </div>
          {onFrameRateChange && (
            <div className={group}>
              <span aria-hidden="true">{t("voice.stage.quality.frames")}</span>
              <RadioGroup
                size="sm"
                fit="content"
                activation="manual"
                label={t("voice.stage.quality.framesLabel")}
                value={frameRate}
                onValueChange={onFrameRateChange}
                options={SCREEN_FRAME_RATES.map((value) => ({
                  value,
                  label: frames(value),
                }))}
              />
            </div>
          )}
        </div>
        <Button
          size="sm"
          variant="secondary"
          data-testid="stage-share-quality-compact"
          className="min-w-0 @min-[38rem]:hidden"
          onClick={onOpenMenu}
        >
          <span className="truncate">
            {t("voice.stage.quality.summary", {
              size: t(QUALITY_SHORT[quality]),
              frames: frames(frameRate),
            })}
          </span>
        </Button>
        {onStop && (
          <Button
            size="sm"
            variant="danger-ghost"
            data-testid="stage-share-stop"
            className="shrink-0"
            aria-label={t("voice.bar.stopShare")}
            onClick={onStop}
          >
            <span className="hidden @min-[46rem]:inline">
              {t("voice.bar.stopShare")}
            </span>
            <span className="@min-[46rem]:hidden">
              {t("voice.stage.quality.stop")}
            </span>
          </Button>
        )}
      </div>
    </div>
  );
}
