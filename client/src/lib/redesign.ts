import { useSyncExternalStore } from "react";
import { getLook, subscribeAppearance } from "@/lib/appearance";
import { isPqpLookUnlocked } from "@/lib/pqp-look";

/**
 * The redesign toggle (docs/redesign/LOG.md). On, `<html>` carries
 * `data-redesign` and the `redesign:` Tailwind variant in `index.css` applies,
 * so every redesigned element draws its new look. Off, nothing differs from
 * before: the attribute is absent and no `redesign:` class matches.
 *
 * Who decides, strongest first:
 *
 * 1. `?redesign=1` or `?redesign=0` on the URL, until the page is reloaded
 *    without it. Moving around the app drops the query, so the answer is
 *    kept in memory. It is how the design council capture photographs both
 *    looks of one build.
 * 2. The person's own choice, Settings > Beta > Novo visual, kept on this
 *    device under `pqp-redesign` ("on" or "off"). The boot script in
 *    `index.html` reads the same key, so a chosen look paints on the first
 *    frame with no flash.
 * 3. The look on screen. `pqp` (novo) and the redesign are one visual, so
 *    painting that look turns the redesign on. Nothing is stored: it is read
 *    off the look, so leaving the look gives back whatever the person had, and
 *    it follows the account to another device with the look itself. The boot
 *    script in `index.html` repeats this rule.
 * 4. The runtime flag `redesign` (global, default off), served as `redesign`
 *    on `GET /api/onboarding/config` and applied by `lib/hint-config.ts` with
 *    the other switches that route carries. It is the default for people who
 *    never chose, which is how the new look is eventually rolled out.
 *
 * WHO SEES THE SWITCH (`useRedesignOffered`). Not everybody yet: only with the
 * flag on, after a choice on this device (so whoever opted in can always go
 * back), while the `pqp` look is on, on a page opened with `?redesign=1`, or in
 * a browser unlocked by hand with the same key as the `pqp` look
 * (`lib/pqp-look.ts`):
 *
 *   localStorage.setItem("pqp:look-preview", "1")   // then reopen Settings
 */

export const REDESIGN_STORAGE_KEY = "pqp-redesign";
const URL_PARAM = "redesign";

type Choice = "on" | "off" | null;

let flagDefault = false;
const listeners = new Set<() => void>();

/** The look that brings the redesign with it (rule 3 above). */
function lookBringsRedesign(): boolean {
  return getLook() === "pqp";
}

/** The last `?redesign=` seen on this page load, kept across navigation. */
let urlOverride: Choice = null;
/** The query it was read from, so an unchanged address is not parsed again. */
let readSearch = "";

function readUrlOverride(): Choice {
  try {
    const { search } = window.location;
    if (search !== readSearch) {
      readSearch = search;
      const value = new URLSearchParams(search).get(URL_PARAM);
      if (value === "1" || value === "on") {
        urlOverride = "on";
      } else if (value === "0" || value === "off") {
        urlOverride = "off";
      }
    }
  } catch {
    // No window (tests without a DOM): no override.
  }
  return urlOverride;
}

export function readRedesignChoice(): Choice {
  try {
    const raw = localStorage.getItem(REDESIGN_STORAGE_KEY);
    return raw === "on" || raw === "off" ? raw : null;
  } catch {
    // Safari private mode throws on storage access.
    return null;
  }
}

export function isRedesignOn(): boolean {
  const override = readUrlOverride();
  if (override) {
    return override === "on";
  }
  const choice = readRedesignChoice();
  if (choice) {
    return choice === "on";
  }
  return flagDefault || lookBringsRedesign();
}

/** Puts the attribute on `<html>` to match `isRedesignOn`. */
export function applyRedesign(): void {
  if (typeof document === "undefined") {
    // The look can change with no page to paint (tests without a DOM).
    return;
  }
  const root = document.documentElement;
  if (isRedesignOn()) {
    root.dataset.redesign = "";
  } else {
    delete root.dataset.redesign;
  }
}

function changed(): void {
  applyRedesign();
  for (const listener of [...listeners]) {
    listener();
  }
}

// The look can change from Aparência or from the account's answer, so this
// listens instead of asking every caller to remember.
subscribeAppearance(changed);

/** The person's switch in Settings > Beta. */
export function setRedesignChoice(on: boolean): void {
  try {
    localStorage.setItem(REDESIGN_STORAGE_KEY, on ? "on" : "off");
  } catch {
    // The page still switches; it just will not remember.
  }
  // A `?redesign=` in the address outranks the stored choice, so a switch
  // flipped on such a page would do nothing. The person's click wins: drop it.
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.has(URL_PARAM)) {
      url.searchParams.delete(URL_PARAM);
      window.history.replaceState(window.history.state, "", url);
    }
    readSearch = url.search;
  } catch {
    // No window (tests without a DOM): nothing to drop.
  }
  urlOverride = null;
  changed();
}

/** The runtime flag's answer, from `GET /api/onboarding/config`. */
export function setRedesignFlag(on: boolean): void {
  if (on === flagDefault) {
    return;
  }
  flagDefault = on;
  changed();
}

/** Reads `redesign` off a config answer. Anything but `true` is off. */
export function redesignFromConfig(answer: { redesign?: unknown }): boolean {
  return answer.redesign === true;
}

/** For the few components whose markup, not just their classes, differs. */
export function useRedesign(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    isRedesignOn,
    () => false,
  );
}

/** Whether this browser may see the Novo visual switch (see the top). */
export function isRedesignOffered(): boolean {
  return (
    flagDefault ||
    readRedesignChoice() !== null ||
    readUrlOverride() === "on" ||
    lookBringsRedesign() ||
    isPqpLookUnlocked()
  );
}

export function useRedesignOffered(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    isRedesignOffered,
    () => false,
  );
}

/** Test seam. */
export function resetRedesignForTests(): void {
  flagDefault = false;
  urlOverride = null;
  readSearch = "";
  listeners.clear();
}
