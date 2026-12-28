import {
  yearRecapConfigSchema,
  yearRecapSchema,
  type UpdateYearRecapSettings,
  type YearRecap,
  type YearRecapConfig,
} from "@pqp/shared";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { apiFetch } from "@/lib/api";

/**
 * The person's own year. Parsed here, not cast: the contract gives a genre or
 * a reason this build has never heard of a plain fallback, and that only
 * happens in the schema (`packages/shared/src/year-recap.ts`).
 */
export async function fetchYearRecap(signal?: AbortSignal): Promise<YearRecap> {
  return yearRecapSchema.parse(await apiFetch<unknown>("/api/me/year-recap", { signal }));
}

/**
 * Whether there is a year to open, and whether they turned it off. One answer
 * for the whole app, so the card in Conversas goes the moment the switch in
 * Privacidade does.
 *
 * PEOPLE LEAVE PQP OPEN FOR DAYS, over the launch, over New Year and over the
 * last day. So whoever uses this looks at the clock again when the tab comes
 * back and every few minutes while it is on screen, and asks the server again
 * once the answer is old. A tab nobody is looking at asks nothing.
 */
const FRESH_MS = 15 * 60_000;
const LOOK_MS = 5 * 60_000;

let held: { viewerId: string; config: YearRecapConfig; at: number } | null = null;
/** Every answer that changed `held` and every change under way, so a read that started before one is dropped. */
let version = 0;
const listeners = new Set<() => void>();

function hold(viewerId: string, config: YearRecapConfig) {
  version += 1;
  held = { viewerId, config, at: Date.now() };
  listeners.forEach((listener) => listener());
}

/** The read under way: the card and the switch may ask at the same moment. */
let reading: { viewerId: string; done: Promise<void> } | null = null;
/** Who last asked for or changed anything: an answer to anybody else has come too late. */
let current: string | null = null;

function readConfig(viewerId: string): Promise<void> {
  current = viewerId;
  if (reading?.viewerId !== viewerId) {
    const done = askConfig(viewerId).finally(() => {
      if (reading?.done === done) {
        reading = null;
      }
    });
    reading = { viewerId, done };
  }
  return reading.done;
}

async function askConfig(viewerId: string): Promise<void> {
  const asked = version;
  const config = yearRecapConfigSchema.parse(await apiFetch<unknown>("/api/me/year-recap/config"));
  // Not if it changed meanwhile, nor if somebody else has signed in since.
  if (asked === version && current === viewerId) {
    hold(viewerId, config);
  }
}

export async function setYearRecapOptedOut(viewerId: string, optedOut: boolean): Promise<void> {
  version += 1;
  current = viewerId;
  const body: UpdateYearRecapSettings = { optedOut };
  const config = yearRecapConfigSchema.parse(
    await apiFetch<unknown>("/api/me/year-recap/settings", {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  );
  if (current === viewerId) {
    hold(viewerId, config);
  }
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Null asks nothing. Renders its component again as time passes, so a date read there stays right. */
export function useYearRecapConfig(viewerId: string | null): {
  config: YearRecapConfig | null;
  failed: boolean;
  retry: () => void;
} {
  const now = useSyncExternalStore(subscribe, () => held);
  const [failed, setFailed] = useState(false);
  const [look, setLook] = useState(0);

  useEffect(() => {
    const again = () => {
      if (document.visibilityState === "visible") {
        setLook((n) => n + 1);
      }
    };
    const timer = window.setInterval(again, LOOK_MS);
    document.addEventListener("visibilitychange", again);
    window.addEventListener("focus", again);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", again);
      window.removeEventListener("focus", again);
    };
  }, []);

  useEffect(() => {
    if (!viewerId || (held?.viewerId === viewerId && Date.now() - held.at < FRESH_MS)) {
      return;
    }
    let live = true;
    readConfig(viewerId).catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [viewerId, look]);

  const retry = useCallback(() => {
    setFailed(false);
    setLook((n) => n + 1);
  }, []);
  const config = viewerId && now?.viewerId === viewerId ? now.config : null;
  return { config, failed: failed && !config, retry };
}

export function resetYearRecapConfigForTests(): void {
  held = null;
  reading = null;
  current = null;
  version += 1;
}
