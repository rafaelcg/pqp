import type { YearRecap } from "@pqp/shared";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type Ref,
  type TouchEvent as ReactTouchEvent,
} from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";
import { PqpWordmark } from "@/components/ui/pqp-mark";
import { usePrefersReducedMotion } from "@/hooks/use-reduced-motion";
import { useTranslation } from "@/lib/i18n";
import { useInertBackground } from "@/lib/use-inert-background";
import type { YearRecapLocationState } from "@/lib/year-recap-path";
import { recapSlides, type SlideId } from "./model";
import { BlankTape, ShortTape, SLIDE_HUE, SLIDES, slideName, type RecapViewer } from "./slides";
import { ShareView } from "./share-view";
import { activeLayer, moveTo, type Direction, type Layer } from "./stack";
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

/** A little longer than the slide's transition in year-recap.css. */
const CHANGE_MS = 600;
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
  const full = load.status === "ready" && load.recap.length === "full" ? load.recap : null;
  const story = useStory(full, me);

  // ONE SHELL FOR EVERY STATE. A second one would unmount the first, and the
  // app underneath would show through while the new one faded in.
  if (story) {
    const { onBack, ...shell } = story;
    return <Shell {...shell} onClose={onBack ?? onClose} />;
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

const FIRST: Layer[] = [{ index: 0, x: 0, from: null }];

/** The eight slides as what `Shell` draws. Null until there is a year to tell. */
function useStory(
  recap: YearRecap | null,
  me: RecapViewer,
): (Omit<ShellProps, "onClose"> & { onBack?: () => void }) | null {
  const { t } = useTranslation();
  const still = usePrefersReducedMotion();
  const slides = useMemo(() => (recap ? recapSlides(recap) : []), [recap]);
  const last = slides.length - 1;
  const [layers, setLayers] = useState(FIRST);
  const [rewinding, setRewinding] = useState(false);
  // The card is a step in the browser's history, so a phone's own Back returns
  // to the last slide instead of leaving the story.
  const { state, pathname } = useLocation();
  const navigate = useNavigate();
  const sharing = (state as YearRecapLocationState)?.yearRecapCard === true;
  const shared = useRef(false);
  const page = useRef<HTMLElement>(null);
  const at = activeLayer(layers).index;

  const go = useCallback(
    (where: (at: number) => number) => {
      setRewinding(false);
      setLayers((before) => {
        const now = activeLayer(before).index;
        const to = Math.max(0, Math.min(last, where(now)));
        if (to === now) {
          return before;
        }
        return still ? [{ index: to, x: 0, from: null }] : moveTo(before, to);
      });
    },
    [last, still],
  );
  const step = useCallback((by: Direction) => go((now) => now + by), [go]);

  useEffect(() => {
    if (layers.length === 1) {
      return;
    }
    const timer = window.setTimeout(() => setLayers((now) => [activeLayer(now)]), CHANGE_MS);
    return () => window.clearTimeout(timer);
  }, [layers]);

  // The opening button: the reels race for a moment, then the story starts.
  useEffect(() => {
    if (!rewinding) {
      return;
    }
    const timer = window.setTimeout(() => step(1), REWIND_MS);
    return () => window.clearTimeout(timer);
  }, [rewinding, step]);

  useEffect(() => {
    if (last < 0 || sharing) {
      return;
    }
    const scroll = (by: number) => () => page.current?.scrollBy({ top: by });
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey) {
        return;
      }
      // Space on a button presses the button.
      const onButton = event.target instanceof Element && event.target.closest("button") !== null;
      const act = {
        ArrowRight: () => step(1),
        ArrowLeft: () => step(-1),
        " ": onButton ? undefined : () => step(event.shiftKey ? -1 : 1),
        Home: () => go(() => 0),
        End: () => go(() => last),
        ArrowDown: scroll(80),
        ArrowUp: scroll(-80),
      }[event.key];
      if (act) {
        event.preventDefault();
        event.stopPropagation();
        act();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [go, last, sharing, step]);

  useLayoutEffect(() => {
    if (last < 0) {
      return;
    }
    if (sharing) {
      shared.current = true;
      setLayers([{ index: last, x: 0, from: still ? null : -1 }]);
    } else if (shared.current) {
      shared.current = false;
      page.current?.querySelector<HTMLElement>(".yr-button-main")?.focus({ preventScroll: true });
    }
  }, [last, sharing, still]);

  if (!recap) {
    return null;
  }
  if (sharing) {
    return {
      label: t("yearRecap.share.title"),
      hue: "ink",
      // Closing the card is one step back, not the way out of the story.
      onBack: () => navigate(-1),
      children: (
        <section className="yr-slide" data-hue="ink" aria-label={t("yearRecap.share.title")}>
          <div className="yr-page yr-share">
            <ShareView recap={recap} me={me} />
          </div>
        </section>
      ),
    };
  }
  const neighbour = (index: number): Neighbour | null => {
    const id = slides[index];
    return id ? { id, name: slideName(id, recap, t) } : null;
  };
  return {
    label: t("yearRecap.title", { year: recap.year }),
    hue: SLIDE_HUE[slides[at]!],
    onStep: step,
    progress: { at, total: slides.length },
    before: neighbour(at - 1),
    after: neighbour(at + 1),
    children: (
      <>
        {layers.map(({ index, x, from }) => {
          const id = slides[index]!;
          const Slide = SLIDES[id];
          return (
            <SlideLayer
              key={id}
              id={id}
              name={slideName(id, recap, t)}
              x={x}
              from={from}
              page={index === at ? page : null}
            >
              <Slide
                recap={recap}
                me={me}
                rewinding={rewinding && index === 0}
                onStart={() => (still ? step(1) : setRewinding(true))}
                onReplay={() => go(() => 0)}
                onShare={() => navigate(pathname, { state: { ...state, yearRecapCard: true } })}
              />
            </SlideLayer>
          );
        })}
        <p className="sr-only" aria-live="polite">
          {t("yearRecap.position", {
            n: at + 1,
            total: slides.length,
            name: neighbour(at)?.name ?? "",
          })}
        </p>
      </>
    ),
  };
}

const placed = (x: number) => (x === 0 ? "none" : `translateX(${x * 100}%)`);

function SlideLayer({
  id,
  name,
  x,
  from,
  page,
  children,
}: {
  id: SlideId;
  name: string;
  x: number;
  from: Direction | null;
  /** Points at the slide on screen, for the keys that scroll it. */
  page: Ref<HTMLElement>;
  children: ReactNode;
}) {
  const self = useRef<HTMLElement>(null);
  useImperativeHandle(page, () => self.current!, []);

  // A new slide starts off screen and is then let go, so that from here on its
  // place is one CSS transition the next tap can bend from where it is.
  useLayoutEffect(() => {
    const element = self.current;
    if (!element || from === null) {
      return;
    }
    const place = element.style.transform;
    element.style.transition = "none";
    element.style.transform = placed(from);
    void element.offsetWidth;
    element.style.transition = "";
    element.style.transform = place;
    // Only as it arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <section
      ref={self}
      className="yr-slide"
      data-slide={id}
      data-hue={SLIDE_HUE[id]}
      // Going back is a second look: the entrances have been seen.
      data-calm={from === -1 || undefined}
      style={{ transform: placed(x) }}
      aria-label={name}
      inert={x !== 0}
    >
      <div className="yr-page">{children}</div>
    </section>
  );
}

interface Neighbour {
  id: SlideId;
  name: string;
}

interface ShellProps {
  label: string;
  hue: (typeof SLIDE_HUE)[SlideId];
  onClose: () => void;
  onStep?: (by: Direction) => void;
  progress?: { at: number; total: number };
  before?: Neighbour | null;
  after?: Neighbour | null;
  children: ReactNode;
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
}: ShellProps) {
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

  // A button that left with its slide, or with the error it was on, takes the
  // focus with it: keep it here. After every render, because either can go.
  useEffect(() => {
    const active = document.activeElement;
    if (!root.current?.contains(active) || active?.closest("[inert]")) {
      root.current?.focus({ preventScroll: true });
    }
  });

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

  const arrow = (by: Direction, to: Neighbour | null) => (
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
  const side = (by: Direction, to: Neighbour | null) => (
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
