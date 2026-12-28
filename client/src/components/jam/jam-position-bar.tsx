import { useCallback } from "react";
import type { JamClock } from "@/hooks/use-jam-playback";
import { useTranslation } from "@/lib/i18n";
import { trackJamFunnel } from "@/lib/jam-funnel";
import { JamSeekBar } from "@/lib/jam-seek-surface";
import { formatClock } from "@/lib/jam-wall";
import { cn } from "@/lib/utils";

/**
 * The slim bar every song surface has under its play button: the song's
 * position, which a finger or a pointer drags and a keyboard moves five seconds
 * an arrow. A thin app wrapper over `JamSeekBar` (`lib/jam-seek-surface.tsx`,
 * the one seek component the site uses too): it feeds the bar from the engine's
 * clock, words the slider in the person's language and counts the first scrub of
 * the day (`scrubbed`).
 */
export function JamPositionBar({
  clock,
  durationMs,
  onSeek,
  hold,
  serverId,
  disabled,
  className,
}: {
  clock: JamClock;
  durationMs: number;
  onSeek: (ms: number) => void;
  hold: () => () => void;
  serverId?: string | null;
  disabled?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  const subscribe = useCallback((listener: (positionMs: number) => void) => clock.subscribe((positionMs) => listener(positionMs)), [clock]);
  const valueText = useCallback(
    (position: number, length: number) => t("jam.song.positionValue", { position: formatClock(position * 1000), length: formatClock(length * 1000) }),
    [t],
  );
  return (
    <div data-jam-position-bar="" className={cn("px-3 sm:px-5", className)}>
      <JamSeekBar
        durationMs={durationMs}
        subscribe={subscribe}
        onSeek={onSeek}
        hold={hold}
        onScrubbed={() => trackJamFunnel("scrubbed", { serverId })}
        label={t("jam.song.position")}
        valueText={valueText}
        disabled={disabled || durationMs <= 0}
      />
    </div>
  );
}
