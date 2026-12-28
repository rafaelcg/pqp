/**
 * Whether Aparência offers the new `pqp` look (docs/THEMING.md, stage 5.6).
 *
 * The runtime flag `pqp_look` (global, default off), served as `pqpLook` on
 * `GET /api/fun/config`, is asked only while the picker is on screen. It
 * decides who SEES the tile and nothing else: somebody who picked the look
 * keeps it, and keeps its tile, with the flag off.
 *
 * To try the look before the flag is on, unlock the tile in one browser:
 *
 *   localStorage.setItem("pqp:look-preview", "1")   // then reopen Aparência
 *
 * Remove the key to follow the flag again.
 */
import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { onConfigRefresh } from "@/lib/config-refresh";

export const PQP_LOOK_PREVIEW_KEY = "pqp:look-preview";

export function isPqpLookUnlocked(): boolean {
  try {
    return localStorage.getItem(PQP_LOOK_PREVIEW_KEY) === "1";
  } catch {
    return false;
  }
}

/** The last answer, so reopening Aparência does not make the tile pop in. */
let flagOn = false;

export function usePqpLookOffered(): boolean {
  const [on, setOn] = useState(flagOn);
  useEffect(() => {
    let newest = 0;
    let mounted = true;
    const ask = () => {
      const mine = ++newest;
      apiFetch<{ pqpLook?: unknown }>("/api/fun/config").then(
        (config) => {
          if (mounted && mine === newest) {
            flagOn = config.pqpLook === true;
            setOn(flagOn);
          }
        },
        // An older API or a network blip: keep the last answer.
        () => {},
      );
    };
    ask();
    const stop = onConfigRefresh(ask);
    return () => {
      mounted = false;
      stop();
    };
  }, []);
  return on || isPqpLookUnlocked();
}
