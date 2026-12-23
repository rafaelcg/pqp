import { useSyncExternalStore } from "react";
import { BELOW_MD_QUERY } from "@/lib/breakpoints";

/**
 * CONVERSAS ON A PHONE (`conversations_home_phone_tabs`): the bottom bar
 * Conversas / Servidores / Tu, and the rules for which tab the app opens on.
 *
 * - The app opens on the LAST TAB USED, remembered per browser (a per-viewer
 *   convenience, so `localStorage` is the right store, wrapped so a private
 *   window or blocked storage just means "no memory").
 * - Nobody's habit moves until they move it: an account with no stored
 *   choice, new or old, starts on Servidores, which is what the app has
 *   always opened on.
 * - Somebody who came FOR a person (an `?add=` link, a `/app/dm/...` link
 *   from a push) lands on Conversas, because that is where the thing they
 *   tapped lives.
 */

export type PhoneTab = "conversas" | "servidores" | "tu";

export const PHONE_TAB_STORAGE_KEY = "pqp:phone-tab";

const TABS: readonly PhoneTab[] = ["conversas", "servidores", "tu"];

export function isPhoneTab(value: unknown): value is PhoneTab {
  return typeof value === "string" && (TABS as readonly string[]).includes(value);
}

export function readStoredPhoneTab(): PhoneTab | null {
  try {
    const raw = localStorage.getItem(PHONE_TAB_STORAGE_KEY);
    return isPhoneTab(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function storePhoneTab(tab: PhoneTab): void {
  try {
    localStorage.setItem(PHONE_TAB_STORAGE_KEY, tab);
  } catch {
    // Private window or blocked storage: the tab is simply not remembered.
  }
}

export function landingPhoneTab({
  stored,
  arrivedForPerson,
  firstSteps = false,
}: {
  stored: PhoneTab | null;
  arrivedForPerson: boolean;
  /**
   * The redesign, for somebody in no server who has not put the first-run
   * checklist away: it stands on Conversas, and Servidores has nothing yet.
   */
  firstSteps?: boolean;
}): PhoneTab {
  if (arrivedForPerson || firstSteps) {
    return "conversas";
  }
  return stored ?? "servidores";
}

/**
 * The window went from wide to phone width with the app already running.
 *
 * What was on screen stays on screen, so nothing opens over a conversation or
 * a call: the tab is only told where the person is. It used to count as the
 * phone's first landing, which opens the tab's list, over the call.
 * `keep` is a phone that was turned sideways and back with nothing changed:
 * its tab and its list are as they were left.
 */
export function phoneTabAfterNarrowing({
  left,
  now,
  onServer,
  conversationOpen,
}: {
  /** What was on screen when the phone width was left; null if it never was. */
  left: string | null;
  now: string;
  onServer: boolean;
  conversationOpen: boolean;
}): { kind: "keep" } | { kind: "stay"; tab: PhoneTab } | { kind: "list" } {
  if (left !== null && left === now) {
    return { kind: "keep" };
  }
  if (onServer) {
    return { kind: "stay", tab: "servidores" };
  }
  return conversationOpen ? { kind: "stay", tab: "conversas" } : { kind: "list" };
}

/** Was this page opened for a person: an `?add=` link or a conversation link? */
export function arrivedForPerson(location: { pathname: string; search: string }): boolean {
  if (location.pathname.startsWith("/app/dm/")) {
    return true;
  }
  try {
    return new URLSearchParams(location.search).has("add");
  } catch {
    return false;
  }
}

/** Tailwind's `md`: below it is the phone layout. Must match the `md:` utilities. */
export const PHONE_QUERY = BELOW_MD_QUERY;

function phoneQuery(): MediaQueryList | null {
  try {
    return window.matchMedia(PHONE_QUERY);
  } catch {
    return null;
  }
}

/** Whether the window is phone width (below `md`). False without matchMedia. */
export function usePhoneWidth(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = phoneQuery();
      if (!list) {
        return () => {};
      }
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    () => phoneQuery()?.matches ?? false,
    () => false,
  );
}
