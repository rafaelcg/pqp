import { useCallback, useEffect, useRef, useState, type ButtonHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

/**
 * The listener's mute and solo buttons and the one line that says what they do,
 * drawn the same way by the open song, the studio and the public page on the
 * site (the mix itself is `lib/jam-listen-mix.ts`). Presentational only: the
 * words arrive as props, because the app and the site have different
 * catalogues, and nothing here imports either.
 */

const KEY = "pqp:jam-listen-hint";

function seen(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

function remember(): void {
  try {
    localStorage.setItem(KEY, "1");
  } catch {
    // Storage is off: the line comes back next visit, which is harmless.
  }
}

/** How long the line stays. Long enough to read twice, short enough to be gone before the next press. */
export const LISTEN_HINT_MS = 7000;

/**
 * The first time a person mutes or solos anything, once per device, a line says
 * the choice is theirs alone ("Só pra ti ouvir. Não muda a música."). `note`
 * is called from every press; only the first ever shows the line.
 */
export function useListenHint(): { visible: boolean; note: () => void; reserve: boolean } {
  const [visible, setVisible] = useState(false);
  // A device that has not seen the line yet is the one it will appear for: its place is kept from the start
  // of the visit, so the first press does not push the buttons down under the finger. A device that has seen
  // it never gets the line, so it takes no room.
  const [reserve] = useState(() => !seen());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) {
        clearTimeout(timer.current);
      }
    },
    [],
  );
  const note = useCallback(() => {
    if (seen()) {
      return;
    }
    remember();
    setVisible(true);
    timer.current = setTimeout(() => setVisible(false), LISTEN_HINT_MS);
  }, []);
  return { visible, note, reserve };
}

/** The line itself. Always in the document (so a screen reader hears it arrive), empty until it is shown. */
export function JamListenHint({ visible, text, reserve = false, className }: { visible: boolean; text: string; reserve?: boolean; className?: string }) {
  return (
    <p
      role="status"
      data-jam-listen-hint=""
      data-visible={visible ? "true" : "false"}
      className={cn(
        "text-[13px] font-semibold leading-snug text-text-secondary [text-wrap:pretty] motion-safe:transition-opacity motion-safe:duration-[var(--duration-base)]",
        // `reserve`: the box is one line tall from the start (18 px, a 13 px line at 1.375), words or not
        visible ? "opacity-100" : reserve ? "opacity-0" : "h-0 overflow-hidden opacity-0",
        reserve && "min-h-[1.125rem]",
        className,
      )}
    >
      {visible ? text : ""}
    </p>
  );
}

/** 32 px with a pointer, 44 px under a finger. */
const BUTTON =
  "grid h-8 w-8 shrink-0 place-items-center rounded-full text-text-secondary outline-none transition-colors duration-[var(--duration-fast)] hover:bg-surface-3 hover:text-text focus-visible:ring-2 focus-visible:ring-focus-ring pointer-coarse:h-11 pointer-coarse:w-11";

type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onClick" | "aria-pressed" | "aria-label" | "title"> & {
  pressed: boolean;
  onPress: () => void;
  /** What the button does right now ("Mutar Voz, tu" / "Tirar o mudo de Voz, tu"): its name and its tooltip. */
  label: string;
};

function SpeakerGlyph({ off }: { off: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M11 5 6 9H2v6h4l5 4z" fill={off ? "currentColor" : "none"} />
      {off ? (
        <>
          <path d="m22 9-6 6" />
          <path d="m16 9 6 6" />
        </>
      ) : (
        <>
          <path d="M15.5 8.5a5 5 0 0 1 0 7" />
          <path d="M18.5 5.5a9 9 0 0 1 0 13" />
        </>
      )}
    </svg>
  );
}

/** Mute this part in my ear. A speaker, crossed out while it is muted, so it reads without knowing what an "M" is. */
export function JamMuteButton({ pressed, onPress, label, className, ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      aria-label={label}
      title={label}
      onClick={onPress}
      className={cn(BUTTON, pressed && "bg-warning-soft text-on-warning-soft hover:bg-warning-soft hover:text-on-warning-soft", className)}
      {...rest}
    >
      <SpeakerGlyph off={pressed} />
    </button>
  );
}

/** Hear only this part. The mixer's "S": the second control, next to mute. */
export function JamSoloButton({ pressed, onPress, label, className, ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      aria-label={label}
      title={label}
      onClick={onPress}
      className={cn(BUTTON, pressed && "bg-accent text-on-accent hover:bg-accent hover:text-on-accent", className)}
      {...rest}
    >
      <span aria-hidden="true" className="text-[13px] font-extrabold leading-none">
        S
      </span>
    </button>
  );
}
