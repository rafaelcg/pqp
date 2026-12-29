import { useId, type ReactNode } from "react";
import type { YearRecapGenre } from "@pqp/shared";
import { fitText, shorten } from "./model";

/**
 * Everything drawn in the Retrospectiva: the tape, its reels, the cassettes,
 * the clapperboard and the ten covers. Five colours in one order, the bots'
 * own (`--color-bot-*`), so the stripes read as one brand of tape.
 */

export const HUES = [
  "var(--color-bot-coral)",
  "var(--color-bot-sun)",
  "var(--color-bot-mint)",
  "var(--color-bot-sky)",
  "var(--color-bot-grape)",
] as const;
const INK = "var(--yr-ink)";
const PAPER = "var(--yr-paper)";

/** One reel of tape. `spin` is seconds per turn, 0 holds it still. */
export function Reel({
  cx,
  cy,
  r,
  hub,
  fill,
  spin = 0,
}: {
  cx: number;
  cy: number;
  r: number;
  hub: number;
  fill: string;
  spin?: number;
}) {
  return (
    <>
      <circle cx={cx} cy={cy} r={r} fill={fill} />
      {r > hub + 8 &&
        [0.35, 0.7].map((at) => (
          <circle
            key={at}
            cx={cx}
            cy={cy}
            r={r * at + hub * (1 - at)}
            fill="none"
            stroke={PAPER}
            strokeOpacity="0.14"
          />
        ))}
      <g className={spin ? "yr-spin" : undefined} style={spin ? { animationDuration: `${spin}s` } : undefined}>
        <circle cx={cx} cy={cy} r={hub} fill={PAPER} />
        {[0, 60, 120, 180, 240, 300].map((turn) => (
          <rect
            key={turn}
            x={cx - hub * 0.12}
            y={cy - hub * 0.92}
            width={hub * 0.24}
            height={hub * 0.42}
            rx="1"
            fill={INK}
            transform={`rotate(${turn} ${cx} ${cy})`}
          />
        ))}
        <circle cx={cx} cy={cy} r={hub * 0.36} fill={INK} />
      </g>
    </>
  );
}

/** The video tape with the person's name on the label. `wound` is how much is on the left reel, 0 to 1. */
export function Tape({
  name,
  year,
  wound,
  fast = false,
}: {
  name: string;
  year: number;
  wound: number;
  /** Rewinding: the reels race. */
  fast?: boolean;
}) {
  const id = useId();
  const label = name ? `${shorten(name, 15)}, ${year}` : String(year);
  const spin = fast ? 0.35 : 9;
  return (
    <svg aria-hidden="true" viewBox="0 0 340 204" className="yr-tape">
      <defs>
        <clipPath id={`${id}l`}>
          <rect x="22" y="20" width="296" height="58" rx="6" />
        </clipPath>
        <clipPath id={`${id}w`}>
          <rect x="22" y="92" width="296" height="92" rx="10" />
        </clipPath>
      </defs>
      <rect x="2" y="2" width="336" height="200" rx="14" fill="var(--yr-card)" stroke="var(--yr-edge)" strokeWidth="3" />
      <g clipPath={`url(#${id}l)`}>
        <rect x="22" y="20" width="296" height="58" fill={PAPER} />
        {HUES.map((hue, at) => (
          <rect key={hue} x={222 + at * 15} y="20" width="15.5" height="58" fill={hue} />
        ))}
      </g>
      <text x="36" y="58" className="yr-tape-label" fontSize={fitText(label, 27, 176, 13)} fill={INK}>
        {label}
      </text>
      <rect x="22" y="92" width="296" height="92" rx="10" fill={INK} />
      <g clipPath={`url(#${id}w)`}>
        <Reel cx={92} cy={138} r={20 + wound * 40} hub={18} fill="var(--yr-reel)" spin={spin} />
        <Reel cx={248} cy={138} r={60 - wound * 40} hub={18} fill="var(--yr-reel)" spin={spin} />
      </g>
      <rect x="150" y="122" width="40" height="32" rx="4" fill="var(--yr-card)" />
    </svg>
  );
}

/** The five bands that run off both edges behind the opening tape. */
export function Bands() {
  return (
    <svg aria-hidden="true" viewBox="0 0 390 420" className="yr-bands">
      {HUES.map((hue, at) => {
        const y = at * 26;
        return (
          <path
            key={hue}
            d={`M-500 ${237 + y} H200 A${30 + y} ${30 + y} 0 0 0 ${230 + y} ${207} V150 A${124 - y} ${124 - y} 0 0 1 354 ${26 + y} H900`}
            fill="none"
            stroke={hue}
            strokeWidth="26.5"
          />
        );
      })}
    </svg>
  );
}

export function Cassette({ hue }: { hue: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 32 22">
      <rect width="32" height="22" rx="3" fill={INK} />
      <rect x="4" y="4" width="24" height="5" rx="1" fill={hue} />
      <circle cx="11" cy="15" r="3" fill="var(--color-bot-mint)" />
      <circle cx="21" cy="15" r="3" fill="var(--color-bot-mint)" />
    </svg>
  );
}

/** A screen inside a screen inside a screen: what a shared screen looks like from the call. */
export function Screens() {
  return (
    <svg aria-hidden="true" viewBox="0 0 92 66" className="yr-screens">
      {HUES.map((hue, at) => (
        <rect key={hue} x={2 + at * 9} y={2 + at * 6.4} width={88 - at * 18} height={62 - at * 12.8} rx="4" fill={hue} />
      ))}
    </svg>
  );
}

/** The striped bar of a clapperboard. `arm` is the half that swings. */
export function ClapperBar({ arm = false }: { arm?: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox={arm ? "0 0 342 46" : "0 8 342 30"}
      className={arm ? "yr-clapper-arm" : "yr-clapper-bar"}
    >
      {[0, 1, 2, 3, 4, 5, 6].map((at) => (
        <path
          key={at}
          d={`M${at * 70 - 20} 0 H${at * 70 + 15} L${at * 70 - 5} 46 H${at * 70 - 40} Z`}
          fill={HUES[at % HUES.length]}
        />
      ))}
    </svg>
  );
}

function Rings({ cx, cy, r }: { cx: number; cy: number; r: number }) {
  return (
    <>
      {[...HUES, INK].map((hue, at) => (
        <circle key={hue} cx={cx} cy={cy} r={r - (at * r) / 6} fill={hue} />
      ))}
    </>
  );
}

function ClapperCover() {
  const id = useId();
  return (
    <>
      <rect x="22" y="92" width="226" height="118" rx="10" fill={PAPER} />
      <g transform="rotate(-12 22 88)">
        <clipPath id={id}>
          <rect x="22" y="50" width="226" height="36" rx="6" />
        </clipPath>
        <g clipPath={`url(#${id})`}>
          <rect x="22" y="50" width="226" height="36" fill={PAPER} />
          {HUES.map((hue, at) => (
            <path key={hue} d={`M${30 + at * 46} 50 h24 l-16 36 h-24 Z`} fill={hue} />
          ))}
        </g>
      </g>
      <path d="M40 128 H230 M40 156 H170 M40 184 H200" stroke={INK} strokeWidth="8" strokeLinecap="round" />
    </>
  );
}

/*
 * On a 270 by 224 ground. What runs off an edge goes 60 past it: the card
 * people share shows a little more of both sides.
 */
const COVER_ART: Record<YearRecapGenre, () => ReactNode> = {
  // An owl: two wide-open eyes and a beak.
  "night-owl": () => (
    <>
      <Rings cx={82} cy={112} r={66} />
      <Rings cx={188} cy={112} r={66} />
      <path d="M121 150 H149 L135 178 Z" fill="var(--color-bot-sun)" />
      <path d="M20 52 L58 34 M250 52 L212 34" stroke={PAPER} strokeWidth="10" strokeLinecap="round" />
    </>
  ),
  // The afternoon sun on the water.
  matinee: () => (
    <>
      {HUES.map((hue, at) => (
        <path
          key={hue}
          d={`M${15 + at * 21} 180 A${120 - at * 21} ${120 - at * 21} 0 0 1 ${255 - at * 21} 180 Z`}
          fill={hue}
        />
      ))}
      <path d="M-60 194 H330 M-60 212 H330" stroke={PAPER} strokeWidth="6" />
    </>
  ),
  // A television, showing its colour bars.
  "prime-time": () => (
    <>
      <path d="M135 52 L96 12 M135 52 L174 12" stroke={PAPER} strokeWidth="8" strokeLinecap="round" />
      <rect x="22" y="48" width="226" height="150" rx="18" fill={PAPER} />
      {HUES.map((hue, at) => (
        <rect key={hue} x={38 + at * 38.8} y="64" width="38.8" height="118" fill={hue} />
      ))}
      <path d="M72 198 L60 218 M198 198 L210 218" stroke={PAPER} strokeWidth="10" strokeLinecap="round" />
    </>
  ),
  // A running track.
  marathon: () => (
    <>
      {HUES.map((hue, at) => (
        <rect
          key={hue}
          x={14 + at * 16}
          y={24 + at * 16}
          width={242 - at * 32}
          height={182 - at * 32}
          rx={91 - at * 16}
          fill={hue}
        />
      ))}
      <rect x="94" y="104" width="82" height="22" rx="11" fill={INK} />
    </>
  ),
  // A level meter.
  musical: () => (
    <>
      {[90, 160, 120, 186, 70].map((height, at) => (
        <rect key={height} x={22 + at * 46} y={210 - height} width="38" height={height} rx="6" fill={HUES[at]} />
      ))}
    </>
  ),
  // A screen inside a screen, with a play button at the end of it.
  "making-of": () => (
    <>
      {HUES.map((hue, at) => (
        <rect
          key={hue}
          x={16 + at * 22}
          y={26 + at * 17}
          width={238 - at * 44}
          height={178 - at * 34}
          rx="8"
          fill={hue}
        />
      ))}
      <path d="M126 104 L148 115 L126 126 Z" fill={INK} />
    </>
  ),
  director: () => <ClapperCover />,
  // Five lines of subtitles.
  subtitled: () => (
    <>
      {[150, 214, 120, 236, 180].map((width, at) => (
        <rect key={width} x={(270 - width) / 2} y={30 + at * 37} width={width} height="27" rx="6" fill={HUES[at]} />
      ))}
    </>
  ),
  // A strip of film with no end in sight.
  "feature-film": () => (
    <g transform="rotate(-9 135 112)">
      <rect x="-90" y="36" width="450" height="152" fill={PAPER} />
      {Array.from({ length: 21 }, (_, at) => (
        <g key={at} fill={INK}>
          <rect x={-86 + at * 22} y="44" width="12" height="12" rx="3" />
          <rect x={-86 + at * 22} y="168" width="12" height="12" rx="3" />
        </g>
      ))}
      {Array.from({ length: 7 }, (_, at) => (
        <rect key={at} x={-84 + at * 64} y="66" width="56" height="92" rx="6" fill={HUES[(at + 4) % 5]} />
      ))}
    </g>
  ),
  // One reel, a little tape left on it.
  "short-film": () => (
    <>
      <path d="M135 60 H330" stroke="var(--color-bot-coral)" strokeWidth="14" />
      <Rings cx={110} cy={124} r={71} />
    </>
  ),
};

export function GenreArt({ genre }: { genre: YearRecapGenre }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 270 224" className="yr-cover-art">
      {COVER_ART[genre]()}
    </svg>
  );
}

export function Stripes({ className }: { className?: string }) {
  return (
    <div aria-hidden="true" className={className}>
      {HUES.map((hue) => (
        <span key={hue} style={{ background: hue }} />
      ))}
    </div>
  );
}
