import type { APP_ICON_IDS } from "@pqp/shared";
import {
  ChartColumn,
  Dices,
  FlaskConical,
  Gamepad2,
  Layers,
  Music,
  Pencil,
  Puzzle,
  Sparkles,
  Trophy,
  type LucideIcon,
} from "lucide-react";
import {
  Cards,
  ChartBar,
  DiceFive,
  Flask,
  GameController,
  MusicNotes,
  PencilSimple,
  PuzzlePiece,
  Sparkle,
  Trophy as TrophyFill,
  type Icon as PhosphorIcon,
} from "@phosphor-icons/react";
import { IconSwap } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

type AppIconId = (typeof APP_ICON_IDS)[number];

/**
 * An app's icon is one of a fixed set the manifest names, never an upload and
 * never a URL (RFC: the icon is the platform's, so an app cannot draw outside
 * its tile). Each id is a lucide glyph.
 */
const ICONS: Record<AppIconId, LucideIcon> = {
  gamepad: Gamepad2,
  poll: ChartColumn,
  pencil: Pencil,
  music: Music,
  dice: Dices,
  cards: Layers,
  puzzle: Puzzle,
  trophy: Trophy,
  sparkles: Sparkles,
  flask: FlaskConical,
};

/** The same set as filled Phosphor glyphs, for the redesign. */
const ICONS_REDESIGN: Record<AppIconId, PhosphorIcon> = {
  gamepad: GameController,
  poll: ChartBar,
  pencil: PencilSimple,
  music: MusicNotes,
  dice: DiceFive,
  cards: Cards,
  puzzle: PuzzlePiece,
  trophy: TrophyFill,
  sparkles: Sparkle,
  flask: Flask,
};

export function appIconFor(id: string): LucideIcon {
  return (ICONS as Record<string, LucideIcon>)[id] ?? Sparkles;
}

/** The icon's redesign glyph, for a tile drawn in another shape. */
export function appGlyphFor(id: string): PhosphorIcon {
  return (ICONS_REDESIGN as Record<string, PhosphorIcon>)[id] ?? Sparkle;
}

/**
 * The rounded tile an app wears everywhere: 40px (44px on a phone), icon 20px.
 *
 * Under the redesign `running` paints it yellow (an app that is on, and nothing
 * else); without it the tile is a quiet neutral.
 */
export function AppIconTile({
  icon,
  className,
  dimmed = false,
  running = false,
}: {
  icon: string;
  className?: string;
  dimmed?: boolean;
  running?: boolean;
}) {
  const Icon = appIconFor(icon);
  const IconOn = appGlyphFor(icon);
  return (
    <span
      aria-hidden
      className={cn(
        "flex h-11 w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] bg-accent-soft text-on-accent-soft sm:h-10 sm:w-10 redesign:rounded-[var(--radius-card)]",
        running && !dimmed
          ? "redesign:bg-[color:var(--app-run-fill)] redesign:text-[color:var(--app-run-on)]"
          : "redesign:bg-surface-3 redesign:text-text-secondary",
        dimmed && "bg-surface-2 text-text-tertiary",
        className,
      )}
    >
      <IconSwap off={Icon} on={IconOn} offClassName="h-5 w-5" className="h-5 w-5" />
    </span>
  );
}
