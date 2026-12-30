/**
 * Recovery for a browser tab left open across a Cloudflare Pages deploy.
 *
 * Every deploy replaces the hashed assets and Pages deletes the old ones, so
 * a tab that has been open since before the deploy 404s the instant it needs
 * a chunk it has not already fetched: a lazy route, a `React.lazy` component,
 * anything `import()`ed on demand. Two different failure shapes reach here,
 * both funnelled through one function so the decision (reload now, wait, or
 * give up) is made in exactly one place rather than scattered across every
 * call site that could hit a stale chunk:
 *
 *  - a failed `<link rel="modulepreload">` Vite injects for prefetching,
 *    which dispatches `vite:preloadError` on `window` and never touches
 *    React's render tree at all (see `main.tsx`);
 *  - a failed dynamic `import()` itself, which is what `React.lazy` uses
 *    under the hood, and which throws during render and is caught by an
 *    error boundary (see `components/error-boundary.tsx`).
 *
 * A single reload almost always fixes it, because the fresh `index.html` that
 * reload fetches points at the CURRENT deploy's asset hashes. The 30-second
 * guard is what stops a genuinely broken deploy (or a flaky connection) from
 * reloading forever: after one attempt inside the window, the error is left
 * to surface normally instead of retrying blind. That guard only works
 * because `sessionStorage` survives the reload it is guarding, so wherever
 * it cannot be read or written (private mode, quota, disabled storage) this
 * refuses to auto-reload at all rather than reload with no way to tell it
 * has already tried.
 */

import {
  MAX_BLIND_RELOADS,
  RELOAD_COOLDOWN_MS as COOLDOWN_MS,
  RELOADED_AT_KEY as STORAGE_KEY,
} from "./boot-recovery";

/**
 * Whether the chat client's own chunk has arrived. Until it has, there is
 * nothing on screen to protect, and a chunk that fails is far more often a lost
 * connection than a deploy: the page waits for the site and says so
 * (`boot-recovery.ts`). Afterwards the app is up and usable without the panel
 * that failed, so it is never covered.
 */
let appLoaded = false;
export function markAppLoaded(loaded = true): void {
  appLoaded = loaded;
}

/** Only `/app` waits like this: another page may be readable without the chunk. */
function isStillLoading(): boolean {
  return (
    !appLoaded &&
    typeof window !== "undefined" &&
    Boolean(window.__pqpWait) &&
    /^\/app(\/|$)/.test(window.location.pathname)
  );
}

let pending: Promise<ChunkErrorAction> | null = null;
let settle: (action: ChunkErrorAction) => void = () => {};
/**
 * The reload on its way, if there is one, and how it ends when it does not
 * happen: `"deferred"` (a call started in the meantime) or `"ignored"` (no
 * answer from the site). Never settles when the page really is replaced.
 */
export function pendingReload(): Promise<ChunkErrorAction> | null {
  return pending;
}

/**
 * A reload while the site cannot be reached swaps the page for the browser's
 * own error page. So ask first; with no answer the app stays as it is, and the
 * panel says it could not open.
 *
 * The question can take seconds, and a call can start in them, so `isBusy` is
 * asked again at the moment of the reload itself.
 */
function reloadIfReachable(
  isBusy: () => boolean,
  onBusy: () => void,
  onlyStyles: boolean,
  waitsForTyping: () => boolean,
): void {
  pending ??= new Promise((resolve) => {
    settle = (action) => {
      pending = null;
      resolve(action);
    };
  });
  const stopForCall = (): boolean => {
    if (!isBusy()) {
      return false;
    }
    onBusy();
    settle("deferred");
    return true;
  };
  if (isStillLoading()) {
    window.__pqpWait?.(stopForCall, onlyStyles);
    return;
  }
  void fetch(`/version.json?t=${Date.now()}`, {
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
  }).then(
    () => {
      if (stopForCall()) {
        return;
      }
      if (waitsForTyping()) {
        settle("waiting");
        return;
      }
      window.location.reload();
    },
    () => settle("ignored"),
  );
}

const TYPING_CHECK_MS = 1000;
let typingTimer: ReturnType<typeof setInterval> | null = null;
/** One wait, however many files failed: they all end in the same reload. */
function waitForTyping(isTyping: () => boolean, then: () => void): void {
  typingTimer ??= setInterval(() => {
    if (!isTyping()) {
      stopWaitingForTyping();
      then();
    }
  }, TYPING_CHECK_MS);
}

function stopWaitingForTyping(): void {
  if (typingTimer !== null) {
    clearInterval(typingTimer);
    typingTimer = null;
  }
}

const CHUNK_ERROR_PATTERNS = [
  // Vite/Chromium's own wording for a dynamic import() that 404s.
  /failed to fetch dynamically imported module/i,
  // Safari/WebKit's wording for the same failure.
  /error loading dynamically imported module/i,
  // Firefox's wording for the same failure.
  /importing a module script failed/i,
];

/**
 * Vite's wording when a stylesheet a chunk brings with it does not arrive. In a
 * lost connection it is often the first of the two to fail. The chunk works
 * without it, so once the app is up it is no reason to reload (`recoverFromChunkLoadError`).
 */
const CSS_ERROR_PATTERN = /unable to preload css/i;

function errorMessage(error: unknown): string {
  if (typeof error === "string") {
    return error;
  }
  if (error instanceof Error) {
    return error.message;
  }
  if (
    error &&
    typeof error === "object" &&
    "message" in error &&
    typeof (error as { message: unknown }).message === "string"
  ) {
    return (error as { message: string }).message;
  }
  return "";
}

/** Whether `error` looks like a deploy-rotated-the-assets chunk-load failure. */
export function isChunkLoadError(error: unknown): boolean {
  const message = errorMessage(error);
  if (!message) {
    return false;
  }
  return (
    CSS_ERROR_PATTERN.test(message) ||
    CHUNK_ERROR_PATTERNS.some((pattern) => pattern.test(message))
  );
}

type StorageLike = Pick<Storage, "getItem" | "setItem">;

/** `sessionStorage` throws in some locked-down contexts (private mode, iframes). */
function defaultStorage(): StorageLike | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function readReloadedAt(storage: StorageLike | null): number | null {
  if (!storage) {
    return null;
  }
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Returns whether the guard was actually persisted. */
function writeReloadedAt(storage: StorageLike | null, value: number): boolean {
  if (!storage) {
    return false;
  }
  try {
    storage.setItem(STORAGE_KEY, String(value));
    return true;
  } catch {
    // Quota exceeded, storage disabled after the initial read, etc.
    return false;
  }
}

/**
 * True while a reload already taken for this reason is still within its
 * cooldown, i.e. reloading again would not help and risks a loop.
 */
export function reloadedRecently(
  nowMs: number,
  storage: StorageLike | null = defaultStorage(),
): boolean {
  const at = readReloadedAt(storage);
  if (at === null) {
    return false;
  }
  return nowMs - at < COOLDOWN_MS;
}

export type ChunkErrorAction =
  | "reloaded"
  | "deferred"
  /** Somebody is typing: the reload comes by itself when they have stopped. */
  | "waiting"
  | "ignored"
  /** A stylesheet that reloading did not bring: go on without it. */
  | "unstyled";

export interface ChunkErrorRecoveryOptions {
  /** Test seam. Defaults to `Date.now`. */
  now?: () => number;
  /**
   * Test seam. Defaults to `sessionStorage`, guarded against throwing. Pass
   * `null` to simulate storage being unavailable: since the guard cannot be
   * proven to survive the reload it exists to guard, this refuses to
   * auto-reload at all (returns `"ignored"`) rather than reload unguarded.
   */
  storage?: StorageLike | null;
  /** Whether this tab is in an active voice call right now. Defaults to false. */
  isInCall?: () => boolean;
  /**
   * Whether somebody is typing right now. The reload then waits for them, and
   * takes itself. Left out where what they typed into is gone already.
   */
  isTyping?: () => boolean;
  /** Test seam. Defaults to a reload once the site has answered. */
  reload?: () => void;
  /** Called instead of reloading when `isInCall()` is true, now or when the reload is due. */
  onDeferred?: () => void;
}

/**
 * The single decision point every chunk-load failure funnels through.
 *
 * - not a chunk-load error at all: does nothing and returns `"ignored"`,
 *   and the caller should let the error surface like any other bug;
 * - a stylesheet of a chunk, once the app is up: `"ignored"` too, a reload is
 *   too much for it. While the app is loading it counts like the chunk, until
 *   the reloads did not bring it: then `"unstyled"`, and the caller goes on;
 * - no storage that can be relied on to persist the guard (private mode,
 *   storage disabled): also `"ignored"`. The guard only works because
 *   `sessionStorage` survives the reload it is guarding; in-memory state
 *   does not, since the reload throws away this whole module's state. Unable
 *   to prove a reload has not already happened, the safe choice is never to
 *   take one automatically rather than risk looping;
 * - a reload for this reason already happened in the last 30s: also
 *   `"ignored"`, so a genuinely broken deploy surfaces its real error
 *   instead of reloading forever (while the app is still loading, the page
 *   decides instead: see `boot-recovery.ts`);
 * - the tab is in an active call: never reload out from under it. Calls
 *   `onDeferred` (a toast/banner asking the person to reload when they're
 *   done) and returns `"deferred"`;
 * - somebody is typing: the same, but nothing is asked of them. Returns
 *   `"waiting"`, and the reload is decided again once they have stopped;
 * - otherwise: marks the reload so the guard above can see it, reloads, and
 *   returns `"reloaded"`. If marking it fails (write throws, e.g. quota),
 *   the reload is skipped too and this also returns `"ignored"`, because
 *   reloading without a persisted guard is exactly the unguarded case above.
 */
export function recoverFromChunkLoadError(
  error: unknown,
  options: ChunkErrorRecoveryOptions = {},
): ChunkErrorAction {
  if (!isChunkLoadError(error)) {
    return "ignored";
  }
  const onlyStyles = CSS_ERROR_PATTERN.test(errorMessage(error));
  if (onlyStyles) {
    if (appLoaded) {
      return "ignored";
    }
    if (isStillLoading()) {
      const reloads = window.__pqpReloads?.() ?? 0;
      if (reloads < 0 || reloads >= MAX_BLIND_RELOADS) {
        window.__pqpOffer?.();
        return "unstyled";
      }
    }
  }

  const now = options.now ?? Date.now;
  const storage =
    options.storage !== undefined ? options.storage : defaultStorage();

  if (!storage) {
    return "ignored";
  }

  const nowMs = now();
  const reload =
    options.reload ??
    (() =>
      reloadIfReachable(
        () => options.isInCall?.() ?? false,
        () => {
          // Not taken, so it does not count: free to try again after the call.
          writeReloadedAt(storage, 0);
          options.onDeferred?.();
        },
        onlyStyles,
        () => {
          if (!options.isTyping?.()) {
            return false;
          }
          writeReloadedAt(storage, 0);
          waitForTyping(options.isTyping, () => recoverFromChunkLoadError(error, options));
          return true;
        },
      ));

  if (reloadedRecently(nowMs, storage)) {
    if (!options.isInCall?.() && isStillLoading()) {
      // Still loading, and it failed again: `boot-recovery.ts` counts, and says
      // so instead of ending on an error screen.
      reload();
      return "reloaded";
    }
    return "ignored";
  }

  if (options.isInCall?.()) {
    options.onDeferred?.();
    return "deferred";
  }

  if (options.isTyping?.()) {
    waitForTyping(options.isTyping, () => recoverFromChunkLoadError(error, options));
    return "waiting";
  }
  stopWaitingForTyping();

  if (!writeReloadedAt(storage, nowMs)) {
    return "ignored";
  }

  reload();
  return "reloaded";
}
