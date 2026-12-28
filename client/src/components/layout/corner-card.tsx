import { X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { escapeOwnedByOverlay } from "@/lib/escape-unless-overlay";
import { reserveCornerSpace } from "@/lib/corner-space";
import { cn } from "@/lib/utils";
import { X as XBold } from "@phosphor-icons/react";
import { IconSwap } from "@/components/ui/icon";

/**
 * The one shell every corner card wears.
 *
 * QG, the mobile beta invite, What's new, the cargos tip and the update
 * prompt used to each draw their own frame: five radii, three shadows, two
 * z-indexes, one with no entrance at all. This is the frame, once: bottom
 * right on a desktop, full width above the safe area on a phone, or inline
 * next to a control (`layout="inline"`). A pop in (rise + fade) on mount and
 * a short fade out on close so the corner never blinks. Escape closes. Reduced
 * motion keeps the cards and drops the movement.
 *
 * On a phone a corner card never covers what is under it: it asks the shell to
 * stop above it (`lib/corner-space.ts`), so the page it floats over is shorter
 * for as long as it is up and nothing is hidden behind it.
 *
 * `open` false starts the exit; the card unmounts itself when the animation
 * ends, so a parent can flip the flag and forget. A `hero` (image, live
 * component preview) sits above the copy with the close button floating on
 * it; without one the close button sits in the title row.
 */

const EXIT_MS = 180;

export function CornerCard({
  open,
  onClose,
  label,
  hero,
  eyebrow,
  title,
  body,
  children,
  footer,
  dismissLabel,
  tone = "default",
  layout = "corner",
  elevated = false,
  dismissOnEscape = true,
  phoneHero = true,
  dataAttribute,
}: {
  open: boolean;
  onClose: () => void;
  /** aria-label of the landmark. */
  label: string;
  hero?: ReactNode;
  /** A marker above the title (the "Em breve" chip of a campaign that has not opened). */
  eyebrow?: ReactNode;
  title?: ReactNode;
  body?: ReactNode;
  /** Anything between the copy and the footer: a preview, a slide. */
  children?: ReactNode;
  footer?: ReactNode;
  dismissLabel: string;
  /** `status` renders as a live region (the update prompt). */
  tone?: "default" | "status";
  /**
   * `corner` is the bottom-right queue. `inline` is the same frame next to
   * the control it explains (composer Aa, Watch party on the call bar).
   */
  layout?: "corner" | "inline";
  /**
   * Sits above the other corner cards rather than beside them.
   *
   * `corner-hints.ts` is supposed to keep the corner to one card, and every
   * campaign card obeys it. This is the backstop for the one card that must
   * never be covered by a card that forgets: the update notice. See its file.
   */
  elevated?: boolean;
  /**
   * Escape closes this card. True everywhere except the update notice, which
   * is the only card in the product the person cannot get back on their own.
   */
  dismissOnEscape?: boolean;
  /**
   * Draw the hero on a phone. A phone's card is the whole width and it now takes its height from the
   * page (it never floats over it), so a tall hero is a card that eats the screen: pass false to leave
   * it to the desktop, where the card is a corner.
   */
  phoneHero?: boolean;
  /** A `data-*` hook for tests, e.g. `data-corner-card="qg"`. */
  dataAttribute?: string;
}) {
  const [mounted, setMounted] = useState(open);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    if (open) {
      setMounted(true);
      setLeaving(false);
      return;
    }
    if (!mounted) {
      return;
    }
    setLeaving(true);
    const timer = setTimeout(() => {
      setMounted(false);
      setLeaving(false);
    }, EXIT_MS);
    return () => clearTimeout(timer);
  }, [open, mounted]);

  // A phone's corner card is what the page stops above (`lib/corner-space.ts`).
  const shell = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!mounted || layout !== "corner" || !shell.current) {
      return;
    }
    return reserveCornerSpace(shell.current);
  }, [mounted, layout]);

  useEffect(() => {
    if (!open || !dismissOnEscape) {
      return;
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || escapeOwnedByOverlay(event)) {
        return;
      }
      event.preventDefault();
      onClose();
    }
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose, dismissOnEscape]);

  if (!mounted) {
    return null;
  }

  const closeButton = (
    <button
      type="button"
      onClick={onClose}
      aria-label={dismissLabel}
      className={cn(
        "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-signal/60",
        hero
          ? "absolute right-2 top-2 z-10 bg-ink/70 text-paper backdrop-blur-sm hover:bg-ink hover:text-paper"
          : "-mr-1 -mt-1 text-paper-muted hover:bg-ink-3 hover:text-paper",
        hero && !phoneHero && "max-sm:hidden",
        // Round under the redesign: glass on a hero, a ghost on the card.
        "redesign:rounded-full redesign:focus-visible:ring-[color:var(--color-focus-ring)]",
        hero
          ? // Glass on a hero: dark in dark, light with a hairline in light.
            "redesign:right-2.5 redesign:top-2.5 redesign:h-8 redesign:w-8 redesign:bg-[color:var(--glass-bg)] redesign:text-[color:var(--glass-fg)] redesign:ring-[color:var(--glass-border)] redesign:[:root[data-theme=light]_&]:ring-1"
          : "redesign:-mr-1.5 redesign:-mt-1.5 redesign:h-8 redesign:w-8 redesign:text-text-tertiary redesign:hover:bg-[color:var(--menu-row-hover)] redesign:hover:text-text",
      )}
    >
      <IconSwap off={X} on={XBold} kind="symbol" offClassName="h-3.5 w-3.5" className="h-4 w-4" />
    </button>
  );
  // With the hero left to the desktop, a phone's close button sits in the title row instead.
  const phoneClose =
    hero && !phoneHero ? (
      <button
        type="button"
        onClick={onClose}
        aria-label={dismissLabel}
        className="-mr-1 -mt-1 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-paper-muted outline-none hover:bg-ink-3 hover:text-paper focus-visible:ring-2 focus-visible:ring-signal/60 sm:hidden"
      >
        <X className="h-3.5 w-3.5" aria-hidden />
      </button>
    ) : null;

  return (
    <aside
      ref={shell}
      role={tone === "status" ? "status" : undefined}
      aria-label={label}
      data-corner-card={dataAttribute ?? ""}
      className={cn(
        layout === "inline"
          ? "relative z-30 w-[min(100%,17rem)]"
          : cn(
              "safe-pb fixed inset-x-3 bottom-3 sm:inset-x-auto sm:right-4 sm:bottom-4 sm:w-[22rem]",
              elevated ? "z-40" : "z-30",
            ),
        leaving ? "animate-pop-out" : "animate-pop-in",
      )}
    >
      <div className="relative overflow-hidden rounded-2xl border border-ink-4 bg-ink-2 shadow-[var(--shadow-popover)] redesign:rounded-[var(--popover-radius)] redesign:border-[color:var(--popover-border)] redesign:bg-[color:var(--popover-surface)] redesign:shadow-[var(--popover-shadow)]">
        {hero && (
          <div
            aria-hidden
            // On a phone the card is the whole width of the screen, so a
            // 10rem hero is most of what the person sees; cap it there.
            className={cn("relative max-h-28 overflow-hidden bg-ink-1 sm:max-h-none redesign:bg-[color:var(--popover-surface)]", !phoneHero && "max-sm:hidden")}
          >
            {hero}
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-ink-2 to-transparent redesign:from-[color:var(--popover-surface)]" />
          </div>
        )}
        {hero && closeButton}
        <div className="p-4 redesign:p-5">
          {eyebrow && <div className="mb-2">{eyebrow}</div>}
          {(title || !hero || phoneClose) && (
            <div className="flex items-start gap-2">
              {title && (
                <h2 className="min-w-0 flex-1 font-display text-sm font-bold tracking-tight text-paper redesign:text-[0.9375rem] redesign:text-text">
                  {title}
                </h2>
              )}
              {!hero && closeButton}
              {phoneClose}
            </div>
          )}
          {body && (
            <p className="mt-1.5 text-pretty text-sm leading-relaxed text-paper-muted redesign:text-text-secondary">
              {body}
            </p>
          )}
          {children}
          {/* The shell owns the CTA's width: a footer's primary action carries
              `data-cta`, and every one is the same size. */}
          {footer && <div className="mt-3 redesign:[&_[data-cta]]:min-w-[7.5rem]">{footer}</div>}
        </div>
      </div>
    </aside>
  );
}
