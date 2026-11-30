import { useCallback, useEffect, useRef, type HTMLAttributes, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { fractionAt, fractionOfSong, msAtFraction, SEEK_TOUCH_SLOP_PX, seekKeyTarget, wholeSeconds } from "@/lib/jam-seek";

/**
 * Seeking, drawn once. `JamSeekSurface` turns any box into something a person
 * can tap or drag to move through the song (the lanes, the ruler); `JamSeekBar`
 * is the slim bar under a transport, which is the one place that is also a
 * keyboard-and-screen-reader slider. The app's song and studio and the public
 * page on the site all use these two, so a tap, a drag and a key press mean the
 * same thing everywhere.
 *
 * MOUSE AND PEN seek on the press and follow the pointer. TOUCH waits: a finger
 * landing on a lane may be about to scroll the page, so a touch seeks when it
 * lifts (a tap) or once it has moved sideways more than `SEEK_TOUCH_SLOP_PX`
 * (a drag), and `touch-action: pan-y` leaves vertical scrolling to the browser
 * (which then cancels the gesture, and nothing is seeked).
 *
 * WHILE THE POINTER IS DOWN the sound is held (`hold`): the playheads follow the
 * engine's clock, so pausing is what makes them follow the pointer; letting go
 * plays on from the new spot when it was playing.
 */

export interface JamSeekSurfaceProps extends Omit<HTMLAttributes<HTMLDivElement>, "onPointerDown" | "onPointerMove" | "onPointerUp" | "onPointerCancel"> {
  /** Where the pointer is, as a fraction of this box (0..1). Called on the press and on every move while it is down. */
  onSeek: (fraction: number) => void;
  /** Hold the sound for the length of a drag; returns the function that lets it go. */
  hold?: () => () => void;
  /** Called once per gesture, at its first seek: the usage counter ("scrubbed"). */
  onScrubbed?: () => void;
  disabled?: boolean;
  children?: ReactNode;
}

export function JamSeekSurface({ onSeek, hold, onScrubbed, disabled = false, className, children, ...rest }: JamSeekSurfaceProps) {
  const gesture = useRef<{ id: number; startX: number; startY: number; touch: boolean; started: boolean; release: (() => void) | null } | null>(null);

  const seekTo = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const box = event.currentTarget.getBoundingClientRect();
      onSeek(fractionAt(event.clientX, box.left, box.width));
    },
    [onSeek],
  );

  const begin = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const current = gesture.current;
      if (!current || current.started) {
        return;
      }
      current.started = true;
      current.release = hold ? hold() : null;
      onScrubbed?.();
      seekTo(event);
    },
    [hold, onScrubbed, seekTo],
  );

  const finish = useCallback((cancelled: boolean, event?: PointerEvent<HTMLDivElement>) => {
    const current = gesture.current;
    if (!current) {
      return;
    }
    gesture.current = null;
    if (event && !cancelled && event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    current.release?.();
  }, []);

  // A surface that goes away mid-drag lets the sound go.
  useEffect(
    () => () => {
      gesture.current?.release?.();
      gesture.current = null;
    },
    [],
  );

  return (
    <div
      {...rest}
      data-jam-seek-surface=""
      style={{ touchAction: "pan-y", ...rest.style }}
      className={cn(!disabled && "cursor-pointer", className)}
      onPointerDown={(event) => {
        if (disabled || gesture.current || (event.pointerType === "mouse" && event.button !== 0)) {
          return;
        }
        const touch = event.pointerType === "touch";
        gesture.current = { id: event.pointerId, startX: event.clientX, startY: event.clientY, touch, started: false, release: null };
        event.currentTarget.setPointerCapture?.(event.pointerId);
        if (!touch) {
          begin(event);
        }
      }}
      onPointerMove={(event) => {
        const current = gesture.current;
        if (!current || current.id !== event.pointerId) {
          return;
        }
        if (!current.started) {
          // A finger: it is a drag once it has gone sideways further than it has gone up or down, and past the slop.
          const dx = Math.abs(event.clientX - current.startX);
          const dy = Math.abs(event.clientY - current.startY);
          if (dx > SEEK_TOUCH_SLOP_PX && dx > dy) {
            begin(event);
          }
          return;
        }
        seekTo(event);
      }}
      onPointerUp={(event) => {
        const current = gesture.current;
        if (!current || current.id !== event.pointerId) {
          return;
        }
        // A tap with a finger: it never moved, so this is the whole gesture.
        if (!current.started) {
          begin(event);
        } else {
          seekTo(event);
        }
        finish(false, event);
      }}
      onPointerCancel={() => finish(true)}
      onLostPointerCapture={() => finish(true)}
    >
      {children}
    </div>
  );
}

export interface JamSeekBarProps {
  durationMs: number;
  /** The song position, as it moves: called at once with the current one, then on every change. Returns the unsubscribe. */
  subscribe: (listener: (positionMs: number) => void) => () => void;
  onSeek: (ms: number) => void;
  hold?: () => () => void;
  onScrubbed?: () => void;
  /** "Posição na música". */
  label: string;
  /** "0:03 de 0:10": the spoken value, given whole seconds, so the catalogue words it. */
  valueText: (positionSeconds: number, durationSeconds: number) => string;
  disabled?: boolean;
  className?: string;
}

/**
 * The slim bar under a transport: a 4 px track with a thumb, in a 44 px tall
 * box so a finger can find it. A slider for the keyboard and a screen reader:
 * arrows move five seconds, the page keys a seventh of the song, Home and End the
 * ends. The fill and the thumb are written straight to the element from the
 * clock, never through React state, and `aria-valuenow` follows only when the
 * second changes.
 */
export function JamSeekBar({ durationMs, subscribe, onSeek, hold, onScrubbed, label, valueText, disabled = false, className }: JamSeekBarProps) {
  const root = useRef<HTMLDivElement | null>(null);
  const position = useRef(0);
  const second = useRef(-1);
  const length = Math.max(1, durationMs);

  const draw = useCallback(
    (ms: number) => {
      position.current = ms;
      const element = root.current;
      if (!element) {
        return;
      }
      element.style.setProperty("--p", `${fractionOfSong(ms, length) * 100}%`);
      const whole = wholeSeconds(ms);
      if (whole !== second.current) {
        second.current = whole;
        element.setAttribute("aria-valuenow", String(whole * 1000));
        element.setAttribute("aria-valuetext", valueText(whole, wholeSeconds(length)));
      }
    },
    [length, valueText],
  );

  useEffect(() => subscribe(draw), [subscribe, draw]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled || event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    const target = seekKeyTarget(event.key, position.current, length);
    if (target === null) {
      return;
    }
    event.preventDefault();
    onScrubbed?.();
    draw(target);
    onSeek(target);
  };

  return (
    <JamSeekSurface
      onSeek={(fraction) => {
        const ms = msAtFraction(fraction, length);
        draw(ms);
        onSeek(ms);
      }}
      hold={hold}
      onScrubbed={onScrubbed}
      disabled={disabled}
      className={cn("group/seek relative flex h-11 w-full min-w-0 items-center outline-none", className)}
    >
      <div
        ref={root}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={label}
        aria-orientation="horizontal"
        aria-valuemin={0}
        aria-valuemax={Math.round(length)}
        aria-valuenow={0}
        aria-valuetext={valueText(0, wholeSeconds(length))}
        aria-disabled={disabled || undefined}
        data-jam-seek=""
        onKeyDown={onKeyDown}
        style={{ ["--p" as string]: "0%" }}
        className="peer relative flex h-full w-full items-center rounded-[var(--radius-control)] outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface-1"
      >
        <span aria-hidden="true" className="pointer-events-none relative block h-1 w-full rounded-full bg-surface-3">
          <span className="absolute inset-y-0 left-0 rounded-full bg-text" style={{ width: "var(--p)" }} />
          <span
            className={cn(
              "absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-text",
              disabled && "opacity-40",
            )}
            style={{ left: "var(--p)" }}
          />
        </span>
      </div>
    </JamSeekSurface>
  );
}
