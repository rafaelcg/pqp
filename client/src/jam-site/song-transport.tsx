import { HeartIcon as Heart, LoaderIcon as Loader2, MicIcon as Mic, PauseIcon as Pause, PlayIcon as Play, Share2Icon as Share2 } from "./icons";
import { useCallback, useEffect, useRef } from "react";
import { jt } from "@/lib/i18n/jam-site";
import { megabytes, songFraction } from "@/lib/jam/fetch-progress";
import { JamSeekBar } from "@/lib/jam-seek-surface";
import type { Instrument } from "./instruments";
import type { PlayerState, PublicPlayer } from "./player";
import { useClockDraw, usePlayerState } from "./use-player";
import { button, buttonClass, focusRing } from "./ui";
import { INSTRUMENT_LOOK } from "./instruments";
import { clock, cn, instrumentName } from "./util";

/**
 * Play, the time, the seek bar, like, share and the one record button. The
 * clock part (`Seek`) redraws every frame on its own so nothing else on the
 * page re-renders with the song.
 */

/** "Carregando 12 de 54 MB": what the stems have downloaded, in words. */
function loadingLabel(bytes: PlayerState["bytes"]): string {
  if (!bytes || bytes.loaded <= 0) return jt("transport.loading");
  const locale = typeof document === "undefined" ? undefined : document.documentElement.lang || undefined;
  const loaded = megabytes(bytes.loaded, locale);
  if (bytes.total <= 0) return jt("transport.loadingBytes", { loaded });
  // A size that is partly a guess (a stem that has not started) says so.
  const total = `${bytes.exact ? "" : "~"}${megabytes(bytes.total, locale)}`;
  return jt("transport.loadingProgress", { loaded, total });
}

function Seek({ player }: { player: PublicPlayer }) {
  const state = usePlayerState(player);
  const label = useRef<HTMLSpanElement | null>(null);
  const duration = Math.max(1, state.durationMs);
  const loading = state.phase === "loading";

  // The clock text, drawn with the player: every frame while it plays, once per seek, pause or solo.
  const draw = useCallback(() => {
    if (label.current) {
      label.current.textContent = clock(Math.min(duration, player.position()));
    }
  }, [player, duration]);
  useClockDraw(player, draw);

  // The bar follows the same clock (`JamSeekBar` is the one seek component the app's song and studio use too).
  const subscribe = useCallback(
    (listener: (positionMs: number) => void) => {
      const tell = () => listener(Math.min(duration, player.position()));
      tell();
      const stopState = player.subscribe(tell);
      const stopFrames = player.onFrame(tell);
      return () => {
        stopState();
        stopFrames();
      };
    },
    [player, duration],
  );
  const valueText = useCallback((position: number, length: number) => jt("seek.value", { position: clock(position * 1000), length: clock(length * 1000) }), []);
  const hold = useCallback(() => player.hold(), [player]);

  return (
    <>
      {/* The clock stays mounted (its ref is drawn into) and is hidden while the stems download. The words are
          aria-hidden: the play button carries "Carregando" and aria-busy, and a number that changes every
          few hundred milliseconds is not something to read out. */}
      <span className="shrink-0 tabular-nums text-sm text-text-secondary" data-jam-time="" hidden={loading}>
        <span ref={label}>0:00</span> / {clock(state.durationMs)}
      </span>
      {loading && (
        <span className="shrink-0 tabular-nums text-sm text-text-secondary" data-jam-progress="" aria-hidden="true">
          {loadingLabel(state.bytes)}
        </span>
      )}
      <JamSeekBar
        durationMs={duration}
        subscribe={subscribe}
        onSeek={(ms) => player.seek(ms)}
        hold={hold}
        label={jt("seek.label")}
        valueText={valueText}
        disabled={state.durationMs === 0}
        className="order-5 basis-full md:order-none md:basis-auto md:flex-1"
      />
    </>
  );
}

export function SongTransport({
  player,
  likes,
  needs,
  onLike,
  onShare,
  onRecord,
  shareSlot,
  className,
}: {
  player: PublicPlayer;
  likes: number;
  /**
   * EVERY instrument the song still asks for, in the order it asks (round 3, n-8: only the first was
   * offered, and a singer on a drums-and-voice song met "Gravar a bateria" and found "Voz" only in the studio).
   */
  needs: readonly Instrument[];
  onLike: () => void;
  onShare: () => void;
  /** Null on a song that takes no part (closed): there is no record button then. `null` instrument: any. */
  onRecord: ((instrument: Instrument | null) => void) | null;
  /** The share card, drawn under the bar when the share button opened it. */
  shareSlot?: React.ReactNode;
  /** Extra layout from the page (it moves the bar above the stage on a phone). */
  className?: string;
}) {
  const state = usePlayerState(player);
  const loading = state.phase === "loading";
  const fraction = loading ? songFraction(state.bytes) : null;
  const toggle = () => player.toggle();

  // Space plays and pauses when the focus is not in something that owns Space.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.code !== "Space" || event.repeat || event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (target && target !== document.body) {
        if (target.closest("input, textarea, select, button, a, [role='button'], [contenteditable='true'], dialog")) return;
      }
      if (document.querySelector("dialog[open]")) return;
      event.preventDefault();
      player.toggle();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [player]);

  return (
    <div className={cn("relative flex flex-wrap items-center gap-x-3 gap-y-3 md:flex-nowrap md:gap-x-4", className)} data-jam-transport="">
      <button
        type="button"
        onClick={toggle}
        aria-label={loading ? jt("transport.loading") : state.playing ? jt("transport.pause") : jt("transport.play")}
        aria-busy={loading}
        data-jam-toggle=""
        data-playing={state.playing ? "true" : "false"}
        data-phase={state.phase}
        className={cn(
          "relative grid h-14 w-14 shrink-0 place-items-center rounded-full bg-text text-surface-0 transition-transform duration-[var(--duration-fast)] hover:scale-105 motion-reduce:transition-none motion-reduce:hover:scale-100",
          focusRing,
        )}
      >
        {fraction !== null && (
          // The download as a ring just outside the button: drawn from the state, never animated.
          <svg className="pointer-events-none absolute -inset-1.5 h-[68px] w-[68px] -rotate-90 text-accent" viewBox="0 0 68 68" aria-hidden="true" data-jam-ring="" data-fraction={fraction.toFixed(3)}>
            <circle cx="34" cy="34" r="32" fill="none" stroke="currentColor" strokeWidth="3" opacity="0.2" />
            <circle cx="34" cy="34" r="32" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" pathLength={100} strokeDasharray={100} strokeDashoffset={100 - fraction * 100} />
          </svg>
        )}
        {loading ? (
          <Loader2 className="h-6 w-6 motion-safe:animate-spin" aria-hidden />
        ) : state.playing ? (
          <Pause className="h-6 w-6" fill="currentColor" aria-hidden />
        ) : (
          <Play className="h-6 w-6 translate-x-[1px]" fill="currentColor" aria-hidden />
        )}
      </button>
      <Seek player={player} />
      <div className="order-3 ml-auto flex items-center gap-1 md:order-none md:ml-0">
        <button
          type="button"
          onClick={onLike}
          aria-label={likes > 1 ? jt("like.labelCount", { likes: jt("card.likes", { count: likes }) }) : jt("like.label")}
          data-jam-like=""
          className={cn(buttonClass.base, "h-11 min-w-11 gap-1.5 px-3 text-sm text-text-secondary hover:bg-surface-2 hover:text-text")}
        >
          <Heart className="h-[18px] w-[18px]" aria-hidden />
          {likes > 1 && <span className="tabular-nums">{likes}</span>}
        </button>
        <button
          type="button"
          onClick={onShare}
          data-jam-share=""
          aria-label={jt("share.label")}
          className={cn(buttonClass.base, "h-11 min-w-11 gap-2 bg-surface-2 px-3 text-sm text-text ring-1 ring-inset ring-border hover:bg-surface-3")}
        >
          <Share2 className="h-[18px] w-[18px]" aria-hidden />
          <span className="max-sm:sr-only">{jt("share.label")}</span>
        </button>
      </div>
      {onRecord && (
        <div className="order-6 flex w-full basis-full flex-col gap-2 md:order-none md:w-auto md:basis-auto md:flex-row md:items-center" data-jam-record-group="">
          <button
            type="button"
            onClick={() => onRecord(needs[0] ?? null)}
            data-jam-record=""
            className={cn(button("primary"), "w-full md:w-auto")}
          >
            <Mic className="h-[18px] w-[18px]" aria-hidden />
            {needs[0] ? jt(`record.${needs[0]}` as Parameters<typeof jt>[0]) : jt("record.any")}
          </button>
          {needs.length > 1 && (
            // The song asks for more than one part: every one is a choice on the first screen, the first as the
            // main button and the rest as smaller ones beside it, each naming its own instrument.
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label={jt("record.others")} data-jam-record-others="">
              <span className="text-[13px] font-semibold text-text-secondary" aria-hidden="true">
                {jt("record.or")}
              </span>
              {needs.slice(1, 6).map((instrument) => {
                const Icon = INSTRUMENT_LOOK[instrument].icon;
                return (
                  <button
                    key={instrument}
                    type="button"
                    onClick={() => onRecord(instrument)}
                    data-jam-record-alt={instrument}
                    aria-label={jt(`record.${instrument}` as Parameters<typeof jt>[0])}
                    className={cn(button("secondary"), "gap-1.5 px-3.5 capitalize")}
                  >
                    <Icon className={cn("h-[18px] w-[18px]", INSTRUMENT_LOOK[instrument].ink)} aria-hidden />
                    {instrumentName(instrument)}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
      {shareSlot}
      {state.phase === "error" && (
        <p className="order-8 basis-full text-sm font-semibold text-danger" role="alert" data-jam-audio-error="">
          {jt("song.audioError")}
        </p>
      )}
    </div>
  );
}
