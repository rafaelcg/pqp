import type { YearRecap } from "@pqp/shared";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type TouchEvent as ReactTouchEvent,
} from "react";
import { createPortal } from "react-dom";
import { PqpWordmark } from "@/components/ui/pqp-mark";
import { usePrefersReducedMotion } from "@/hooks/use-reduced-motion";
import { useTranslation } from "@/lib/i18n";
import { useInertBackground } from "@/lib/use-inert-background";
import { recapSlides, type SlideId } from "./model";
import { BlankTape, ShortTape, SLIDE_HUE, SLIDES, slideName, type RecapViewer } from "./slides";
import { useYearRecap } from "./use-year-recap";
import "./year-recap.css";

/**
 * The Retrospectiva: one person's year as a rental tape, told in slides.
 *
 * IT NEVER MOVES ON BY ITSELF. Every slide has something to read, and a timer
 * would make somebody chase their own year. A tap on the right goes on, on the
 * left goes back; the arrows, a swipe and the two buttons do the same.
 *
 * IT IS A LAYER OVER THE APP, so a call somebody is in keeps going under it.
 */

/** Matches the longest slide change in year-recap.css. */
const CHANGE_MS = 520;
const REWIND_MS = 750;
/** A finger that travelled this far sideways meant to swipe. */
const SWIPE_PX = 48;

export interface YearRecapStoryProps {
  me: RecapViewer;
  onClose: () => void;
  /** Opens the invite panel. Null when there is no server they can invite to. */
  onInvite: (() => void) | null;
}

export function YearRecapStory({ me, onClose, onInvite }: YearRecapStoryProps) {
  const { t } = useTranslation();
  const { load, retry } = useYearRecap();

  if (load.status === "ready" && load.recap.length === "full") {
    return <Player recap={load.recap} me={me} onClose={onClose} />;
  }
  let content: ReactNode;
  if (load.status === "ready") {
    content = <ShortTape recap={load.recap} me={me} onInvite={onInvite} />;
  } else if (load.status === "loading") {
    content = <BlankTape loading title={t("yearRecap.loading")} />;
  } else if (load.status === "missing") {
    content = (
      <BlankTape
        title={t("yearRecap.missing.title")}
        body={t("yearRecap.missing.body")}
        action={{ label: t("yearRecap.close"), run: onClose }}
      />
    );
  } else {
    content = (
      <BlankTape
        title={t("yearRecap.error.title")}
        body={t("yearRecap.error.body")}
        action={{ label: t("yearRecap.retry"), run: retry }}
      />
    );
  }
  return (
    <Shell label={t("yearRecap.name.opening")} hue="ink" onClose={onClose}>
      <section className="yr-slide" data-hue="ink">
        <div className="yr-page">{content}</div>
      </section>
    </Shell>
  );
}

interface Place {
  at: number;
  /** The slide on its way out, drawn under the new one until the change is over. */
  from: number | null;
}

function Player({
  recap,
  me,
  onClose,
}: {
  recap: YearRecap;
  me: RecapViewer;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const still = usePrefersReducedMotion();
  const slides = recapSlides(recap);
  const last = slides.length - 1;
  const [{ at, from }, setPlace] = useState<Place>({ at: 0, from: null });
  const [rewinding, setRewinding] = useState(false);

  const goTo = useCallback(
    (next: number) => {
      setRewinding(false);
      setPlace((place) => {
        const to = Math.max(0, Math.min(last, next));
        return to === place.at ? place : { at: to, from: still ? null : place.at };
      });
    },
    [last, still],
  );
  const step = useCallback(
    (by: 1 | -1) => {
      setRewinding(false);
      setPlace((place) => {
        const to = Math.max(0, Math.min(last, place.at + by));
        return to === place.at ? place : { at: to, from: still ? null : place.at };
      });
    },
    [last, still],
  );

  useEffect(() => {
    if (from === null) {
      return;
    }
    const timer = window.setTimeout(
      () => setPlace((place) => ({ ...place, from: null })),
      CHANGE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [at, from]);

  // The opening button: the reels race for a moment, then the story starts.
  useEffect(() => {
    if (!rewinding) {
      return;
    }
    const timer = window.setTimeout(() => step(1), REWIND_MS);
    return () => window.clearTimeout(timer);
  }, [rewinding, step]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey) {
        return;
      }
      const act = {
        ArrowRight: () => step(1),
        ArrowLeft: () => step(-1),
        Home: () => goTo(0),
        End: () => goTo(last),
      }[event.key];
      if (act) {
        event.preventDefault();
        event.stopPropagation();
        act();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [goTo, last, step]);

  const name = (index: number) => {
    const id = slides[index];
    return id ? slideName(id, recap, t) : null;
  };
  const current = slides[at]!;
  const drawn = (from === null ? [at] : [from, at]).map((index) => ({ index, id: slides[index]! }));
  const forward = from !== null && at > from;

  return (
    <Shell
      label={t("yearRecap.title", { year: recap.year })}
      hue={SLIDE_HUE[current]}
      onClose={onClose}
      onStep={step}
      progress={{ at, total: slides.length }}
      before={at > 0 ? { id: slides[at - 1]!, name: name(at - 1)! } : null}
      after={at < last ? { id: slides[at + 1]!, name: name(at + 1)! } : null}
    >
      {drawn.map(({ index, id }) => {
        const Slide = SLIDES[id];
        const leaving = index === from;
        return (
          <section
            key={id}
            className="yr-slide"
            data-slide={id}
            data-hue={SLIDE_HUE[id]}
            data-move={
              from === null ? undefined : `${leaving ? "out" : "in"}-${forward ? "next" : "back"}`
            }
            aria-label={name(index) ?? undefined}
            inert={leaving}
          >
            <div className="yr-page">
              <Slide
                recap={recap}
                me={me}
                rewinding={rewinding && index === 0}
                onStart={() => (still ? step(1) : setRewinding(true))}
                onReplay={() => goTo(0)}
              />
            </div>
          </section>
        );
      })}
      <p className="sr-only" aria-live="polite">
        {t("yearRecap.position", { n: at + 1, total: slides.length, name: name(at) ?? "" })}
      </p>
    </Shell>
  );
}

interface Neighbour {
  id: SlideId;
  name: string;
}

/** The dark room, the screen in the middle of it, and everything that is not a slide. */
function Shell({
  label,
  hue,
  onClose,
  onStep,
  progress,
  before = null,
  after = null,
  children,
}: {
  label: string;
  hue: (typeof SLIDE_HUE)[SlideId];
  onClose: () => void;
  onStep?: (by: 1 | -1) => void;
  progress?: { at: number; total: number };
  before?: Neighbour | null;
  after?: Neighbour | null;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const root = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const swiped = useRef(false);
  const release = useInertBackground(root);

  // Focus comes in with the layer and goes back where it was when it leaves.
  useLayoutEffect(() => {
    const opener = document.activeElement;
    root.current?.focus({ preventScroll: true });
    return () => {
      release();
      if (opener instanceof HTMLElement && opener.isConnected) {
        opener.focus({ preventScroll: true });
      }
    };
  }, [release]);

  // A button that left with its slide takes the focus with it: keep it here.
  const at = progress?.at;
  useEffect(() => {
    const active = document.activeElement;
    if (!root.current?.contains(active) || active?.closest("[inert]")) {
      root.current?.focus({ preventScroll: true });
    }
  }, [at]);

  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  function onTab(event: ReactKeyboardEvent) {
    if (event.key !== "Tab" || !root.current) {
      return;
    }
    const stops = [...root.current.querySelectorAll<HTMLElement>("button")].filter(
      (one) => !one.closest("[inert]") && one.tabIndex >= 0,
    );
    const first = stops[0];
    const last = stops[stops.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === root.current)) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first?.focus();
    }
  }

  function onTap(event: ReactMouseEvent) {
    if (swiped.current) {
      swiped.current = false;
      return;
    }
    const box = stage.current?.getBoundingClientRect();
    if (
      !onStep ||
      !box ||
      (event.target as Element).closest("button, header") ||
      // Selecting a line to copy it is not a tap.
      window.getSelection()?.isCollapsed === false
    ) {
      return;
    }
    onStep(event.clientX - box.left < box.width * 0.3 ? -1 : 1);
  }

  function onTouchStart(event: ReactTouchEvent) {
    const finger = event.touches.length === 1 ? event.touches[0] : undefined;
    touch.current = finger ? { x: finger.clientX, y: finger.clientY } : null;
    swiped.current = false;
  }
  function onTouchEnd(event: ReactTouchEvent) {
    const finger = event.changedTouches[0];
    const start = touch.current;
    touch.current = null;
    if (!finger || !start || !onStep) {
      return;
    }
    const dx = finger.clientX - start.x;
    if (Math.abs(dx) > SWIPE_PX && Math.abs(dx) > Math.abs(finger.clientY - start.y) * 1.5) {
      swiped.current = true;
      onStep(dx < 0 ? 1 : -1);
    }
  }

  const arrow = (by: 1 | -1, to: Neighbour | null) => (
    <button
      type="button"
      className="yr-arrow"
      data-side={by === 1 ? "next" : "back"}
      aria-label={t(by === 1 ? "yearRecap.next" : "yearRecap.previous")}
      // Not `disabled`: that would drop the focus of somebody clicking through.
      aria-disabled={to === null}
      onClick={() => onStep?.(by)}
    >
      {by === 1 ? <ChevronRight aria-hidden="true" /> : <ChevronLeft aria-hidden="true" />}
    </button>
  );
  // What is on either side, for the mouse only: the arrows say it to everybody else.
  const side = (by: 1 | -1, to: Neighbour | null) => (
    <div
      aria-hidden="true"
      className="yr-side"
      data-side={by === 1 ? "next" : "back"}
      data-hue={to ? SLIDE_HUE[to.id] : undefined}
      data-empty={to === null || undefined}
      onClick={to ? () => onStep?.(by) : undefined}
    >
      {to?.name}
    </div>
  );

  return createPortal(
    <div
      ref={root}
      role="dialog"
      aria-modal="true"
      aria-label={label}
      tabIndex={-1}
      className="yr-root"
      data-year-recap=""
      onKeyDown={onTab}
    >
      {onStep && side(-1, before)}
      {onStep && arrow(-1, before)}
      <div
        ref={stage}
        className="yr-stage"
        data-hue={hue}
        onClick={onTap}
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
      >
        {children}
        <header className="yr-head">
          {progress && (
            <div className="yr-progress" aria-hidden="true">
              {Array.from({ length: progress.total }, (_, index) => (
                <span key={index} data-seen={index <= progress.at || undefined} />
              ))}
            </div>
          )}
          <div>
            <PqpWordmark className="yr-wordmark" />
            <button type="button" aria-label={t("yearRecap.close")} onClick={onClose}>
              <X aria-hidden="true" />
            </button>
          </div>
        </header>
      </div>
      {onStep && arrow(1, after)}
      {onStep && side(1, after)}
    </div>,
    document.body,
  );
}
