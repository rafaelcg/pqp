import { useLayoutEffect, useSyncExternalStore } from "react";
import { useRedesign } from "@/lib/redesign";

/**
 * ONE "COPIAR CONVITE" AT A TIME, under the redesign. An owner alone in a new
 * room had it three times on one screen: the arrival strip, the "só tu por
 * aqui" card on the call's stage and the empty chat. Each still draws its
 * words, and only the loudest one on screen draws the button. Close the strip
 * and the next one takes it.
 */
export type InviteSpot = "banner" | "stage" | "chat";

const ORDER: readonly InviteSpot[] = ["banner", "stage", "chat"];
const mounted: Record<InviteSpot, number> = { banner: 0, stage: 0, chat: 0 };
const listeners = new Set<() => void>();

function changed(): void {
  for (const listener of [...listeners]) {
    listener();
  }
}

/** Puts a spot on screen. Returns the function that takes it off. */
export function claimInviteSpot(spot: InviteSpot): () => void {
  mounted[spot] += 1;
  changed();
  let released = false;
  return () => {
    if (!released) {
      released = true;
      mounted[spot] -= 1;
      changed();
    }
  };
}

export function inviteSpotShown(spot: InviteSpot): boolean {
  return !ORDER.slice(0, ORDER.indexOf(spot)).some((louder) => mounted[louder] > 0);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Whether this spot draws its button. `offers` is false when it has no invite
 * to give, so it never takes the button from another spot.
 */
export function useInviteSpot(spot: InviteSpot, offers: boolean): boolean {
  const redesign = useRedesign();
  useLayoutEffect(
    () => (offers ? claimInviteSpot(spot) : undefined),
    [offers, spot],
  );
  const shown = useSyncExternalStore(
    subscribe,
    () => inviteSpotShown(spot),
    () => true,
  );
  return offers && (shown || !redesign);
}
