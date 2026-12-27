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
 * Privacidade does. Asked again after a while: the feature is switched on for
 * everybody while people have pqp open.
 */
const FRESH_MS = 15 * 60_000;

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

function readConfig(viewerId: string): Promise<void> {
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
  if (asked === version) {
    hold(viewerId, config);
  }
}

export async function setYearRecapOptedOut(viewerId: string, optedOut: boolean): Promise<void> {
  version += 1;
  const body: UpdateYearRecapSettings = { optedOut };
  hold(
    viewerId,
    yearRecapConfigSchema.parse(
      await apiFetch<unknown>("/api/me/year-recap/settings", {
        method: "PUT",
        body: JSON.stringify(body),
      }),
    ),
  );
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Null asks nothing. */
export function useYearRecapConfig(viewerId: string | null): {
  config: YearRecapConfig | null;
  failed: boolean;
  retry: () => void;
} {
  const now = useSyncExternalStore(subscribe, () => held);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!viewerId || (held?.viewerId === viewerId && Date.now() - held.at < FRESH_MS)) {
      return;
    }
    let live = true;
    readConfig(viewerId).catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [viewerId, attempt]);

  const retry = useCallback(() => {
    setFailed(false);
    setAttempt((n) => n + 1);
  }, []);
  const config = viewerId && now?.viewerId === viewerId ? now.config : null;
  return { config, failed: failed && !config, retry };
}

export function resetYearRecapConfigForTests(): void {
  held = null;
  reading = null;
  version += 1;
}
