import { useEffect, useState } from "react";
import { onConfigRefresh } from "@/lib/config-refresh";
import { fetchJamConfig } from "@/lib/jam-api";

/**
 * Jam for one server, from `GET /api/jam/config?serverId=`: the runtime flag
 * `jam_channels` (per server, default off) and whether object storage is
 * configured here.
 *
 * WHAT OFF MEANS ON THIS SIDE. Off only stops CREATING and CHANGING: the add
 * menus offer no Jam, a wall shows "paused" where its Gravar buttons were, and
 * a song panel loses "Gravar por cima". Reading is never gated, so every song
 * that exists stays on the wall and plays. `uploads: false` means a song can be
 * started but no track can be added, and the screens say so instead of failing
 * after a recording.
 *
 * Operator data flipped with no deploy, so every answer held here is asked
 * again on focus and on a slow timer by `lib/config-refresh.ts`. A failed ask
 * keeps what was there; an API that predates the route (404) reads as off.
 * Anything that only OFFERS something treats "not loaded" as off; a surface
 * that SAYS something about the flag waits for `loaded`.
 */
export interface JamConfigState {
  enabled: boolean;
  uploads: boolean;
  /**
   * `jam_beta_notice`: the one-time "A Jam tá no {servidor}" corner card may be offered to
   * this server's members (`lib/jam-beta-notice.ts`). The server only says yes
   * where `enabled` is, and this keeps that promise on its own side too.
   */
  betaNotice: boolean;
  loaded: boolean;
}

const UNKNOWN: JamConfigState = { enabled: false, uploads: false, betaNotice: false, loaded: false };

const settled = new Map<string, JamConfigState>();
const inflight = new Map<string, Promise<void>>();
const listeners = new Map<string, Set<() => void>>();
let refreshRegistered = false;

/**
 * Is Jam on in any server this tab has asked about? The Jam beta list's corner
 * card (`lib/jam-beta.ts`) stops the moment one is: that server's own beta card
 * owns the corner then. Read from what is already held, never a new request;
 * the server says the same for every server the account is in
 * (`inBetaServer` on `GET /api/jam-beta`), this is only the part that moves
 * while a tab is open.
 */
export function jamBetaOnInKnownServers(): boolean {
  for (const state of settled.values()) {
    if (state.enabled) {
      return true;
    }
  }
  return false;
}

function stateFor(serverId: string | null | undefined): JamConfigState {
  return (serverId ? settled.get(serverId) : undefined) ?? UNKNOWN;
}

function load(serverId: string): Promise<void> {
  let pending = inflight.get(serverId);
  if (!pending) {
    pending = fetchJamConfig(serverId)
      .then((answer) => {
        const next = {
          enabled: answer.enabled === true,
          uploads: answer.uploads === true,
          betaNotice: answer.enabled === true && answer.betaNotice === true,
          loaded: true,
        };
        const before = settled.get(serverId);
        settled.set(serverId, next);
        if (
          !before ||
          before.enabled !== next.enabled ||
          before.uploads !== next.uploads ||
          before.betaNotice !== next.betaNotice
        ) {
          for (const listener of listeners.get(serverId) ?? []) listener();
        }
      })
      .catch((error: unknown) => {
        const status = (error as { status?: unknown } | null)?.status;
        if (status === 404) {
          settled.set(serverId, { enabled: false, uploads: false, betaNotice: false, loaded: true });
          for (const listener of listeners.get(serverId) ?? []) listener();
        }
      })
      .finally(() => {
        inflight.delete(serverId);
      });
    inflight.set(serverId, pending);
  }
  return pending;
}

function registerRefresh(): void {
  if (refreshRegistered) {
    return;
  }
  refreshRegistered = true;
  onConfigRefresh(() => {
    for (const serverId of listeners.keys()) {
      void load(serverId);
    }
  });
}

/**
 * The answer for one server, asked once if nobody has asked yet. For code that is not a
 * component (a chat card deciding whether it may draw). A failed ask reads as off.
 */
export async function ensureJamConfig(serverId: string): Promise<JamConfigState> {
  if (!settled.has(serverId)) {
    await load(serverId);
  }
  return stateFor(serverId);
}

/**
 * Ask again NOW, past what is held, and answer with the fresh state. For the moments the page
 * knows the flag just moved (the operator's "A Jam chegou" notice arrived, the owner tapped it):
 * the held answer is "off" until a focus or a ten-minute timer, and a pane that reads it would
 * show "paused" and never offer the start sheet. A read already in flight may have been sent
 * before the flip, so it is waited out and the read is made once more. A failed ask keeps what was
 * held (stale beats blank), same as every other refresh here.
 */
export async function refreshJamConfig(serverId: string): Promise<JamConfigState> {
  const running = inflight.get(serverId);
  if (running) {
    await running;
  }
  await load(serverId);
  return stateFor(serverId);
}

/** How long a tap waits for the config read before it goes on without it. */
export const JAM_CONFIG_TAP_WAIT_MS = 3000;

/**
 * `refreshJamConfig` for a tap: never rejects and never waits longer than `ms`. A read that stalls
 * must not hold the person's action; the read keeps going, and the wall's own recovery
 * (`useJamConfigRecovery`) updates the pane when it lands or on its next look.
 */
export async function refreshJamConfigWithin(serverId: string, ms: number = JAM_CONFIG_TAP_WAIT_MS): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    refreshJamConfig(serverId).then(
      () => undefined,
      () => undefined,
    ),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
    }),
  ]);
  clearTimeout(timer);
}

/** How often a wall that says "paused" looks again, while it is on screen. */
export const JAM_CONFIG_RECOVERY_MS = 15_000;

/**
 * A Jam wall that was drawn while the server's `jam_channels` answered off ("Músicas novas estão
 * pausadas") looks again every `JAM_CONFIG_RECOVERY_MS`, and stops the moment the answer is on.
 * The server fans a flag change out to its own machines, not to browsers, so without this the
 * wall waited for a focus or the slow timer (two to ten minutes) to notice. Only while it is
 * drawn AND off, one tiny read per server, never in a hidden tab.
 */
export function useJamConfigRecovery(serverId: string | null | undefined, config: JamConfigState): void {
  const waiting = Boolean(serverId) && config.loaded && !config.enabled;
  useEffect(() => {
    if (!waiting || !serverId) {
      return;
    }
    const timer = window.setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        void refreshJamConfig(serverId);
      }
    }, JAM_CONFIG_RECOVERY_MS);
    return () => window.clearInterval(timer);
  }, [waiting, serverId]);
}

export function useJamConfig(serverId: string | null | undefined): JamConfigState {
  const [held, setHeld] = useState(() => ({ serverId: serverId ?? null, config: stateFor(serverId) }));
  const config = held.serverId === (serverId ?? null) ? held.config : stateFor(serverId);
  useEffect(() => {
    if (!serverId) {
      setHeld({ serverId: null, config: UNKNOWN });
      return;
    }
    registerRefresh();
    const update = () => setHeld({ serverId, config: stateFor(serverId) });
    let forServer = listeners.get(serverId);
    if (!forServer) {
      forServer = new Set();
      listeners.set(serverId, forServer);
    }
    const set = forServer;
    set.add(update);
    update();
    if (!settled.has(serverId)) {
      void load(serverId);
    }
    return () => {
      set.delete(update);
      if (set.size === 0 && listeners.get(serverId) === set) {
        listeners.delete(serverId);
      }
    };
  }, [serverId]);
  return config;
}
