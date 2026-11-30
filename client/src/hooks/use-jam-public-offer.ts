import type { JamPublicChannelOffer } from "@pqp/shared";
import { useEffect, useState } from "react";
import { fetchJamPublicChannelOffer } from "@/lib/jam-public-api";

/**
 * What the start sheet of a channel song should say about "Aparecer no jam.pqp.gg" in this channel
 * (`GET /api/jam-public/channel-offer`): the server's rule, read again EVERY time the sheet opens.
 *
 * The answer of an earlier opening is never handed to a later one: between the open and the new answer
 * the hook says `null` and the sheet draws no switch, so a default the operator just flipped (or a channel
 * whose permissions just changed) can never be submitted from a stale answer. The wait is one request.
 * `null` as well whenever the read fails or the flag is off: no switch, the safe side of every doubt.
 */
export function useJamPublicOffer(channelId: string, enabled: boolean, open: boolean): JamPublicChannelOffer | null {
  // One number per opening, moved DURING the render in which `open` turns true (derived state), so no render
  // ever pairs the new opening with the old answer.
  const [opening, setOpening] = useState(0);
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setOpening(opening + 1);
    }
  }
  const [offer, setOffer] = useState<{ channelId: string; opening: number; answer: JamPublicChannelOffer } | null>(null);
  useEffect(() => {
    if (!enabled || opening === 0) {
      return;
    }
    let cancelled = false;
    void fetchJamPublicChannelOffer(channelId).then(
      (answer) => {
        if (!cancelled) setOffer({ channelId, opening, answer });
      },
      () => {
        if (!cancelled) setOffer(null);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [channelId, enabled, opening]);
  return enabled && offer?.channelId === channelId && offer.opening === opening ? offer.answer : null;
}
