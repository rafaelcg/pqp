import type { JamInstrument } from "@pqp/shared";
import { Mic } from "lucide-react";
import type { CSSProperties } from "react";
import { JAM_INSTRUMENT_LOOK } from "@/lib/jam-instruments";
import { JAM_TILE_LOOK } from "@/lib/jam-tile-look";
import { seededBars } from "@/lib/jam-wall";
import { cn } from "@/lib/utils";
import { JamBars } from "./jam-bars";
import "./jam.css";

/**
 * The Jam beta's picture (`docs/JAM_BETA.md`): the how-to band, three lanes of
 * people already on a song (guitar, bass, drums) and a FOURTH lane that is
 * dashed, in the accent, and empty. The playhead crosses it and leaves nothing
 * behind; that empty pass is the whole ad. It is the same object as the "A Jam
 * abriu" card's hero (`JamHowToHero`, same lanes, same colours, same playhead),
 * so the teaser and the launch read as one story.
 *
 * Two sizes. `card` is the corner card's hero (on a phone the shell caps a
 * hero at 7rem, so the lanes shrink to fit it whole and the dashed one is never
 * the part that is cut). `slim` is the popup's, about 80px tall: the fourth
 * lane is the only one that talks, and it follows the question below it. It
 * takes the instrument the person taps (its colour and its name), stays dashed
 * for "Não toco, quero ouvir" ("tu ouve primeiro"), and on submit turns solid
 * while a waveform draws into it.
 *
 * Decoration, so `aria-hidden`: the card and the popup say everything in words.
 * No gradient, no glow, no fifth lane, no colour outside the tokens.
 */

const BAND: readonly { instrument: JamInstrument; seed: string; from: number; to: number }[] = [
  { instrument: "guitar", seed: "howto-guitar", from: 0, to: 100 },
  { instrument: "bass", seed: "howto-bass", from: 8, to: 92 },
  { instrument: "drums", seed: "howto-drums", from: 0, to: 100 },
];

export interface JamBetaFourthLane {
  /** What the lane says: the line, an instrument's name, or "tu ouve primeiro". */
  label: string;
  /** The instrument whose colour it takes, or null for the accent's empty dashed lane. */
  instrument: JamInstrument | null;
  /** The part was sent: the lane turns solid and its waveform draws in. */
  solid?: boolean;
}

export function JamBetaStrip({
  fourth,
  size,
  className,
}: {
  fourth: JamBetaFourthLane;
  size: "card" | "slim";
  className?: string;
}) {
  const slim = size === "slim";
  const picked = fourth.instrument ? JAM_INSTRUMENT_LOOK[fourth.instrument] : null;
  const tile = fourth.instrument ? JAM_TILE_LOOK[fourth.instrument] : null;
  const FourthIcon = picked?.icon ?? Mic;
  const solid = fourth.solid === true && picked !== null;

  return (
    <div
      aria-hidden="true"
      data-jam-beta-strip={size}
      className={cn(
        "relative overflow-hidden bg-surface-0",
        slim ? "rounded-[var(--radius-card)] px-3 py-1.5" : "px-4 pt-3 pb-3 sm:pt-5 sm:pb-6",
        className,
      )}
    >
      <div className={cn("relative flex flex-col", slim ? "gap-[3px]" : "gap-1 sm:gap-2")}>
        {BAND.map((lane, index) => {
          const look = JAM_INSTRUMENT_LOOK[lane.instrument];
          const Icon = look.icon;
          return (
            <div
              key={lane.instrument}
              style={{ "--jam-l": index } as CSSProperties}
              className="jam-howto-lane flex items-center gap-2.5"
            >
              {!slim && (
                <span
                  className={cn(
                    "grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full sm:h-7 sm:w-7",
                    look.fill,
                  )}
                >
                  <Icon className="h-2.5 w-2.5 sm:h-3.5 sm:w-3.5" />
                </span>
              )}
              <div
                className={cn(
                  "relative min-w-0 flex-1 rounded-[var(--radius-control)] bg-surface-2",
                  slim ? "h-3" : "h-[18px] sm:h-8",
                )}
              >
                <div
                  className={cn(
                    "absolute inset-y-0 rounded-[var(--radius-control)]",
                    slim ? "" : "px-1.5 py-0.5 sm:py-1.5",
                    look.fill,
                  )}
                  style={{ left: `${lane.from}%`, right: `${100 - lane.to}%` }}
                >
                  {/* At 12px a waveform is only noise: the slim band is plain fills (the card's lanes, small), and the one waveform it draws is the part the person sends. */}
                  {!slim && <JamBars bars={seededBars(lane.seed, 44)} className="h-full" barClassName="bg-on-inst" />}
                </div>
              </div>
            </div>
          );
        })}
        <div
          style={{ "--jam-l": BAND.length } as CSSProperties}
          className="jam-howto-lane relative z-20 flex items-center gap-2.5"
          data-jam-beta-fourth={solid ? "solid" : fourth.instrument ? "picked" : "gap"}
        >
          {!slim && (
            <span
              className={cn(
                "grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full border-2 border-dashed sm:h-7 sm:w-7",
                tile ? cn(tile.dashed, tile.ink) : "border-accent text-accent",
              )}
            >
              <FourthIcon className="h-2.5 w-2.5 sm:h-3.5 sm:w-3.5" />
            </span>
          )}
          <div
            className={cn(
              "relative flex min-w-0 flex-1 items-center gap-2 overflow-hidden rounded-[var(--radius-control)] border-2 px-2.5 text-[11px] font-bold leading-none transition-colors duration-[var(--duration-fast)] motion-reduce:transition-none sm:px-3",
              slim ? "h-[22px]" : "h-[18px] border-dashed sm:h-8 sm:text-xs",
              slim && !solid && "border-dashed",
              solid && picked
                ? cn("border-transparent", picked.fill)
                : tile
                  ? cn(tile.dashed, tile.ink)
                  : "border-accent text-accent",
            )}
          >
            {solid && picked && (
              // The waveform that was just sent, drawn in over about 600 ms (instant under reduced motion).
              <div className="jam-beta-draw absolute inset-y-[3px] inset-x-2" key="drawn">
                <JamBars bars={seededBars("beta-" + fourth.instrument, 48)} className="h-full" barClassName="bg-on-inst" />
              </div>
            )}
            {slim && <FourthIcon className={cn("h-3 w-3 shrink-0", solid && "opacity-0")} />}
            <span
              className={cn(
                "relative z-20 truncate rounded-[var(--radius-tick)] px-1",
                solid ? "opacity-0" : "bg-surface-0",
              )}
            >
              {fourth.label}
            </span>
          </div>
        </div>
        {/* one playhead for every lane: it is one song */}
        <span
          className={cn(
            "pointer-events-none absolute inset-y-0 right-0 z-10 [container-type:inline-size]",
            slim ? "left-0" : "left-[1.75rem] sm:left-[2.375rem]",
          )}
        >
          <span className="jam-beta-playhead absolute inset-y-[-4px] left-0 w-0.5 rounded-full bg-text shadow-[var(--shadow-2)]" />
        </span>
      </div>
    </div>
  );
}
