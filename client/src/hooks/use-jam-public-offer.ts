import type { JamPublicChannelOffer } from "@pqp/shared";
import { useEffect, useState } from "react";
import { fetchJamPublicChannelOffer } from "@/lib/jam-public-api";

/**
 * What the start sheet of a channel song should say about "Aparecer no jam.pqp.gg" in this channel
 * (`GET /api/jam-public/channel-offer`): the server's rule, read when the pane opens and again each
 * time `refreshKey` changes (the pane passes whether the sheet is open), so a flag the operator
 * flipped or a channel whose permissions changed is answered by the next sheet and not the next
 * page load.
 *
 * `null` until it answers and whenever it cannot (a failure, the flag off): the sheet then draws no
 * switch at all, which is the safe side of every doubt.
 */
export function useJamPublicOffer(channelId: string, enabled: boolean, refreshKey: unknown): JamPublicChannelOffer | null {
  const [offer, setOffer] = useState<{ channelId: string; answer: JamPublicChannelOffer } | null>(null);
  useEffect(() => {
    if (!enabled) {
      return;
    }
    let cancelled = false;
    void fetchJamPublicChannelOffer(channelId).then(
      (answer) => {
        if (!cancelled) setOffer({ channelId, answer });
      },
      () => {
        if (!cancelled) setOffer(null);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [channelId, enabled, refreshKey]);
  return enabled && offer?.channelId === channelId ? offer.answer : null;
}
