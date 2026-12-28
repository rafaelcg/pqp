import { CaretLeft } from "@phosphor-icons/react";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { CountBadge } from "@/components/ui/count-badge";
import { Icon } from "@/components/ui/icon";
import { useTranslation } from "@/lib/i18n";
import { createPhoneBack, type PhoneBack } from "@/lib/phone-back";
import { EDGE_PX, swipeMenu, type MenuWaiting } from "@/lib/phone-menu";
import { onPopFirst } from "@/lib/pop-first";
import { cn } from "@/lib/utils";

/**
 * THE PHONE MENU's button and behaviour, under the redesign and below `md`
 * only (`docs/DESIGN.md`, "The phone"). Every pane draws its own button at
 * its header's start; what they share is here: the count on it, the words a
 * screen reader hears, and the arrow it becomes with the bottom tabs.
 *
 * With no provider (the toggle off, a desktop width) each of these draws
 * exactly what the pane always drew.
 */
export interface PhoneMenuNav {
  waiting: MenuWaiting;
  /** With the bottom tabs the list is the screen below this one: an arrow. */
  back: boolean;
}

const PhoneMenuContext = createContext<PhoneMenuNav | null>(null);
export const PhoneMenuProvider = PhoneMenuContext.Provider;

/** Everything the open menu is made of: the rail, and the list beside it. */
const PANEL =
  'nav[data-frame="rail"], aside[data-immersive-hide]:not([data-member-sidebar]), aside[data-whats-new-list]';

/** The button's accessible name, with what is waiting behind it. */
export function openNavLabel(
  nav: PhoneMenuNav | null,
  t: ReturnType<typeof useTranslation>["t"],
  label: string,
): string {
  if (!nav) {
    return label;
  }
  const name = nav.back ? t("phoneTabs.back") : t("phoneMenu.open");
  if (nav.waiting.count > 0) {
    return `${name}, ${t("phoneTabs.waitingSr", { count: nav.waiting.count })}`;
  }
  return nav.waiting.dot ? `${name}, ${t("chrome.unreadMessagesSr")}` : name;
}

export function useOpenNavLabel(label: string): string {
  const { t } = useTranslation();
  return openNavLabel(useContext(PhoneMenuContext), t, label);
}

/** The pane's own menu glyph, or the arrow back to the tab's list. */
export function OpenNavGlyph({ children }: { children: ReactNode }) {
  const nav = useContext(PhoneMenuContext);
  return nav?.back ? <Icon icon={CaretLeft} kind="symbol" size="md" /> : <>{children}</>;
}

/**
 * What is waiting outside the open server, on the button's corner. The button
 * needs `relative`. `fallback` is what the corner says when nothing is.
 */
export function OpenNavBadge({
  fallback = null,
  className,
}: {
  fallback?: ReactNode;
  className?: string;
}) {
  const nav = useContext(PhoneMenuContext);
  if (!nav || (nav.waiting.count === 0 && !nav.waiting.dot)) {
    return <>{fallback}</>;
  }
  if (nav.waiting.count === 0) {
    return (
      <span
        aria-hidden="true"
        data-open-nav-dot=""
        className={cn(
          "pointer-events-none absolute right-1.5 top-1.5 h-2.5 w-2.5 rounded-full bg-text ring-2 ring-pane-main",
          className,
        )}
      />
    );
  }
  return (
    <CountBadge
      count={nav.waiting.count}
      pop
      aria-hidden="true"
      data-open-nav-count={nav.waiting.count}
      className={cn(
        "pointer-events-none absolute -right-0.5 top-0 ring-2 ring-pane-main",
        className,
      )}
    />
  );
}

/** Per tab, like the history it is about. */
const HELD_ENTRY = {
  read(): number | null {
    try {
      const raw = sessionStorage.getItem("pqp:phone-back");
      return raw === null ? null : Number(raw);
    } catch {
      return null;
    }
  },
  write(held: number | null) {
    try {
      if (held === null) {
        sessionStorage.removeItem("pqp:phone-back");
      } else {
        sessionStorage.setItem("pqp:phone-back", String(held));
      }
    } catch {
      // Storage refused: a reload costs one extra Back.
    }
  },
};

/** Something in the way of a sideways swipe that scrolls sideways itself. */
function scrollsSideways(target: EventTarget | null, root: HTMLElement): boolean {
  for (
    let at = target instanceof HTMLElement ? target : null;
    at && at !== root;
    at = at.parentElement
  ) {
    if (at.scrollWidth > at.clientWidth + 1) {
      const { overflowX } = getComputedStyle(at);
      if (overflowX === "auto" || overflowX === "scroll") {
        return true;
      }
    }
  }
  return false;
}

/**
 * The menu as a modal surface: the screen under it is inert, focus goes in
 * and comes back, Escape and a swipe close it, a swipe from the left edge
 * opens it, and Back does what the phone's owner expects.
 */
export function usePhoneMenu({
  root,
  enabled,
  open,
  tabs,
  holdsBack,
  routed,
  onOpen,
  onClose,
  onBack,
}: {
  root: RefObject<HTMLElement | null>;
  enabled: boolean;
  open: boolean;
  /** The bottom tabs are on: the open menu is the tab's root, not a drawer. */
  tabs: boolean;
  /** Back belongs to us right now (see `lib/phone-back.ts`). */
  holdsBack: boolean;
  /** The path the app last wrote for its selection. */
  routed: () => string;
  onOpen: () => void;
  onClose: () => void;
  onBack: () => void;
}): void {
  const latest = useRef({ routed, onOpen, onClose, onBack });
  latest.current = { routed, onOpen, onClose, onBack };

  const back = useRef<PhoneBack | null>(null);
  // Counts the Backs we answered, so a surface still up afterwards (a dialog
  // closed over a conversation) asks for the next one too.
  const [answered, setAnswered] = useState(0);
  useEffect(() => {
    const own = createPhoneBack({
      history: window.history,
      address: () =>
        `${window.location.pathname}${window.location.search}${window.location.hash}`,
      routed: () => latest.current.routed(),
      memory: HELD_ENTRY,
      onBack: () => {
        // Back closes what is on top first, as Escape does.
        if (document.querySelector('[role="dialog"][data-state="open"], [aria-modal="true"]')) {
          (document.activeElement ?? document.body).dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }),
          );
        } else {
          latest.current.onBack();
        }
        setAnswered((n) => n + 1);
      },
    });
    back.current = own;
    const stop = onPopFirst(() => own.onPop());
    return () => {
      stop();
      back.current = null;
    };
  }, []);
  useEffect(() => {
    back.current?.set(enabled && holdsBack);
  }, [enabled, holdsBack, answered]);

  // Under the open menu nothing can be reached, and focus comes back to
  // wherever it was (the menu button) if the menu closes with it inside.
  useEffect(() => {
    const shell = root.current;
    if (!enabled || !open || !shell) {
      return;
    }
    const main = shell.querySelector("main");
    const before = document.activeElement;
    main?.setAttribute("inert", "");
    if (before instanceof HTMLElement && main?.contains(before)) {
      const panels = Array.from(shell.querySelectorAll<HTMLElement>(PANEL)).reverse();
      const into =
        panels.map((one) => one.querySelector<HTMLElement>('[aria-current="page"]')).find(Boolean) ??
        panels.map((one) => one.querySelector<HTMLElement>("button")).find(Boolean);
      into?.focus({ preventScroll: true });
    }
    return () => {
      main?.removeAttribute("inert");
      const now = document.activeElement;
      const lost =
        !now || now === document.body || now.closest(PANEL) !== null;
      if (lost && before instanceof HTMLElement && before.isConnected) {
        before.focus({ preventScroll: true });
      }
    };
  }, [root, enabled, open]);

  useEffect(() => {
    if (!enabled || !open || tabs) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      // A dialog or a menu opened from in here is portalled out of the
      // panel, and owns its own Escape.
      const inPanel =
        event.target instanceof Element &&
        (event.target === document.body ||
          event.target.closest(PANEL) !== null);
      if (event.key === "Escape" && !event.defaultPrevented && inPanel) {
        event.preventDefault();
        latest.current.onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [enabled, open, tabs]);

  /** A press that began at the edge is ours until the finger lifts. */
  const edgePress = useRef(false);
  useEffect(() => {
    const shell = root.current;
    if (!enabled || !shell) {
      return;
    }
    let from: { x: number; y: number } | null = null;
    const start = (event: TouchEvent) => {
      const touch = event.touches[0];
      from = null;
      edgePress.current = false;
      if (event.touches.length !== 1 || !touch) {
        return;
      }
      const inPanel =
        event.target instanceof Element &&
        event.target.closest(PANEL) !== null;
      if (open ? tabs || !inPanel : touch.clientX > EDGE_PX) {
        return;
      }
      if (!scrollsSideways(event.target, shell)) {
        from = { x: touch.clientX, y: touch.clientY };
        edgePress.current = !open;
      }
    };
    const move = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (!from || !touch) {
        return;
      }
      const said = swipeMenu({
        open,
        startX: from.x,
        dx: touch.clientX - from.x,
        dy: touch.clientY - from.y,
      });
      if (said) {
        from = null;
        if (said === "open") {
          latest.current.onOpen();
        } else {
          latest.current.onClose();
        }
      }
    };
    const end = () => {
      from = null;
      edgePress.current = false;
    };
    // A message row answers a drag to the right by replying to it. One that
    // began at the edge is ours: the row hears of the press and no travel.
    const claim = (event: PointerEvent) => {
      if (edgePress.current && event.pointerType === "touch") {
        event.stopPropagation();
      }
    };
    shell.addEventListener("touchstart", start, { passive: true });
    shell.addEventListener("touchmove", move, { passive: true });
    shell.addEventListener("touchend", end);
    // The browser took the touch: Safari's own edge swipe, a long press.
    shell.addEventListener("touchcancel", end);
    document.addEventListener("pointermove", claim, true);
    return () => {
      shell.removeEventListener("touchstart", start);
      shell.removeEventListener("touchmove", move);
      shell.removeEventListener("touchend", end);
      shell.removeEventListener("touchcancel", end);
      document.removeEventListener("pointermove", claim, true);
    };
  }, [root, enabled, open, tabs]);
}
