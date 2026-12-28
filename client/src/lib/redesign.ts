import { useSyncExternalStore } from "react";
import { getLook, subscribeAppearance } from "@/lib/appearance";
import { chooseLook, lookBeforePqp } from "@/lib/choose-look";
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
 * 2. The look on screen. `pqp` (novo) and the redesign are one thing to a
 *    person, so that look always has the new layout. Nothing on the device can
 *    say otherwise, and it follows the account to another device.
 * 3. The runtime flag `redesign` (global, default off), served as `redesign`
 *    on `GET /api/onboarding/config` and applied by `lib/hint-config.ts` with
 *    the other switches that route carries. On, every other look has the new
 *    layout too, unless the person turned it off on this device
 *    (`pqp-redesign` = "off").
 *
 * THE FLAG'S ANSWER ARRIVES LATE, after sign-in, and a layout that changes
 * under somebody is a jump. So the last answer is kept on the device
 * (`pqp-redesign-flag`) and the next load draws with it from the first frame.
 * `answerRedesignFlag` takes a new answer:
 *
 * - while the boot shell is still up it applies at once;
 * - once the app is on screen it is only kept, and the next load has it. So a
 *   flip of the flag, on or off, never moves an open page.
 *
 * A device with no answer yet (`useRedesignUnsettled`) gets a boot screen that
 * is neither layout, and the app waits behind it for the answer, two seconds at
 * most (`SETTLE_MAX_MS` in `lib/hint-config.ts`). The flag is for `/app` only
 * (`enterRedesignScope`): public pages never followed it.
 *
 * With the flag off every other look keeps its normal layout. A `pqp-redesign`
 * stored by an older build decides nothing then, so it can hold nobody in new
 * shapes with old colours, or the reverse. The boot script in `index.html`
 * repeats the three rules, the third from the kept answer.
 *
 * THE SWITCH (`setRedesignChoice`: the rail's palette button, Settings > Beta)
 * moves between `pqp` (novo) and the look used before it. Only where the flag
 * gives the layout to a look that is not `pqp` does it store on or off, as it
 * did before. Its words follow (`useRedesignSwitchKind`): with the flag on it is
 * a layout switch and says so, because the colours are picked in Aparência.
 *
 * WHO SEES THE SWITCH (`useRedesignOffered`). Not everybody yet: only with the
 * flag on, after a choice on this device (so whoever tried it can always go
 * there and back), while the `pqp` look is on, on a page opened with
 * `?redesign=1`, or in a browser unlocked by hand with the same key as the
 * `pqp` look (`lib/pqp-look.ts`):
 *
 *   localStorage.setItem("pqp:look-preview", "1")   // then reopen Settings
 */

export const REDESIGN_STORAGE_KEY = "pqp-redesign";
/** The flag's last answer on this device: "1", "0", or absent if never asked. */
export const REDESIGN_FLAG_KEY = "pqp-redesign-flag";
const URL_PARAM = "redesign";

type Choice = "on" | "off" | null;

function readKeptFlag(): boolean | null {
  try {
    const raw = localStorage.getItem(REDESIGN_FLAG_KEY);
    return raw === "1" ? true : raw === "0" ? false : null;
  } catch {
    return null;
  }
}

/** `/app` and everything under it. Lockstep with the script in `index.html`. */
export function isRedesignScope(pathname: string): boolean {
  return pathname === "/app" || pathname.startsWith("/app/");
}

function inScope(): boolean {
  return typeof window !== "undefined" && isRedesignScope(window.location?.pathname ?? "");
}

/** The flag as this page draws it. */
let flagDefault = inScope() && readKeptFlag() === true;
/** The app itself, not its boot shell, has been on screen since `/app` opened. */
let appDrawn = false;
const listeners = new Set<() => void>();

/** The look that brings the redesign with it (rule 2 above). */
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
  return lookBringsRedesign() || (flagDefault && readRedesignChoice() !== "off");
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

/**
 * The person's switch (the rail and Settings > Beta). On is `pqp` (novo), off
 * is the look they had before it. See THE SWITCH at the top.
 */
export function setRedesignChoice(on: boolean): void {
  // A `?redesign=` in the address outranks everything, so a switch flipped on
  // such a page would do nothing. The person's click wins: drop it.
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
  const flagLayout = flagDefault && !lookBringsRedesign();
  try {
    // "off" is also what keeps the switch on the rail for the way back.
    localStorage.setItem(REDESIGN_STORAGE_KEY, on ? "on" : "off");
  } catch {
    // The page still switches; it just will not remember.
  }
  if (!flagLayout) {
    if (on) {
      chooseLook("pqp");
    } else if (lookBringsRedesign()) {
      chooseLook(lookBeforePqp());
    }
  }
  changed();
}

/**
 * The new layout over whatever look is on, or not, until the page is reloaded:
 * `?redesign=` without the address. For the token sheet and the tests.
 */
export function setRedesignPreview(on: boolean): void {
  try {
    readSearch = window.location.search;
  } catch {
    // No window: nothing was read from it.
  }
  urlOverride = on ? "on" : "off";
  changed();
}

/**
 * `/app` opened: draw with the kept answer. The returned teardown is for
 * leaving it, for a public page in the same tab.
 */
export function enterRedesignScope(): () => void {
  appDrawn = false;
  setRedesignFlag(readKeptFlag() === true);
  return () => {
    appDrawn = false;
    setRedesignFlag(false);
  };
}

/** The app replaced its boot shell: from here the layout holds still. */
export function markRedesignAppDrawn(): void {
  appDrawn = true;
}

/** The flag's answer from `GET /api/onboarding/config`. See the top. */
export function answerRedesignFlag(on: boolean): void {
  const first = readKeptFlag() === null;
  try {
    localStorage.setItem(REDESIGN_FLAG_KEY, on ? "1" : "0");
  } catch {
    // Not kept: the next load is a first one again.
  }
  if (!appDrawn) {
    setRedesignFlag(on);
  }
  if (first) {
    changed();
  }
}

/** Whether nothing on this device can say yet which layout to draw. */
export function isRedesignUnsettled(): boolean {
  return (
    // The public pages share the loading shell and never have the layout.
    inScope() &&
    !appDrawn &&
    !flagDefault &&
    readUrlOverride() === null &&
    !lookBringsRedesign() &&
    readRedesignChoice() !== "off" &&
    readKeptFlag() === null
  );
}

export function useRedesignUnsettled(): boolean {
  return useSyncExternalStore(subscribe, isRedesignUnsettled, () => false);
}

/** Sets what this page draws, now. The app goes through `answerRedesignFlag`. */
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

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** For the few components whose markup, not just their classes, differs. */
export function useRedesign(): boolean {
  return useSyncExternalStore(subscribe, isRedesignOn, () => false);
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
  return useSyncExternalStore(subscribe, isRedesignOffered, () => false);
}

/**
 * Whether the old look's rail keeps the switch too: only on a device that has
 * used it, so one click is never a one-way trip. Everybody else's old rail is
 * exactly as it was.
 */
export function useRedesignSwitchUsed(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => readRedesignChoice() !== null,
    () => false,
  );
}

/**
 * What the switch does right now, so its words can say it:
 *
 * - `look`: the flag is off. It moves between `pqp` (novo) and the look before.
 * - `layout`: the flag gives the layout. It changes the layout on this device
 *   and leaves the colours alone.
 * - `layout-of-pqp`: the flag is on and `pqp` is on screen. That look only
 *   exists in the new layout, so off also brings back the colours before it.
 */
export type RedesignSwitchKind = "look" | "layout" | "layout-of-pqp";

export function redesignSwitchKind(): RedesignSwitchKind {
  if (!flagDefault) {
    return "look";
  }
  return lookBringsRedesign() ? "layout-of-pqp" : "layout";
}

export function useRedesignSwitchKind(): RedesignSwitchKind {
  return useSyncExternalStore(subscribe, redesignSwitchKind, () => "look");
}

/** Test seam. */
export function resetRedesignForTests(): void {
  flagDefault = false;
  appDrawn = false;
  urlOverride = null;
  readSearch = "";
  listeners.clear();
}
