import { useEffect, useMemo } from "react";
import { useLocation } from "react-router-dom";
import { JamHoldingScreen } from "@/components/onboarding/jam-holding-screen";
import { useTranslation } from "@/lib/i18n";
import type { JamHandover } from "@/lib/jam-handover";
import { leaveForSite } from "@/lib/jam-site-session";
import { jamSiteHomeUrl, parsePublicJamPath } from "@/lib/jam-public-links";
import { usePublicJamRequest } from "@/lib/jam-public-nav";
import { JamPublicHost } from "./jam-public-host";

/**
 * The app as somebody who came to jam sees it: the Jam view and nothing else
 * (`lib/jam-mode.ts`, `docs/JAM_SITE.md` "Your Jam on the site").
 *
 * No server rail, no Amigos, no first-run checklist, no corner cards, no "Baixa o app", no import.
 * What is drawn is `JamPublicHost`, the layer the app has always put over the chat product when a
 * public jam opens: the song panel with its accept card, the studio, the start sheet. Behind it
 * is a quiet surface instead of the chat, and every way out of it (closing a song, the back arrow,
 * "Tuas músicas") leaves for the site (`JamPublicHost`'s `siteOnly`).
 *
 * While nothing is open yet (the intent is being acted on, a second or less) it holds with the Jam
 * holding screen; if nothing ever opens (a stale `/app` with a hand-over alive) it goes back to the
 * site rather than stand on an empty surface.
 */

/** Longest the holding screen waits for a Jam view to open before the visitor is sent back to the site. */
export const JAM_MODE_IDLE_MS = 2500;

export function JamModeApp({
  viewerId,
  handover,
  onClosed,
}: {
  viewerId: string | null;
  handover: JamHandover | null;
  onClosed: () => void;
}) {
  const { locale } = useTranslation();
  const location = useLocation();
  const route = parsePublicJamPath(location.pathname);
  const request = usePublicJamRequest();
  const nothingOpen = route === null && request === null;

  useEffect(() => {
    if (!nothingOpen) {
      return;
    }
    const timer = window.setTimeout(() => {
      void leaveForSite(jamSiteHomeUrl(window.location, locale), { replace: true });
    }, JAM_MODE_IDLE_MS);
    return () => window.clearTimeout(timer);
  }, [nothingOpen, locale]);

  const holding = useMemo<JamHandover>(
    () =>
      handover ?? {
        target: route ? (route.kind === "song" ? route.songId : route.kind) : "mine",
        record: false,
        instrument: null,
        title: null,
        at: Date.now(),
      },
    [handover, route],
  );

  return (
    <div data-jam-mode="" className="relative h-full min-h-dvh bg-surface-0 text-text">
      {nothingOpen ? <JamHoldingScreen handover={holding} /> : null}
      <JamPublicHost viewerId={viewerId} ready onClosed={onClosed} siteOnly />
    </div>
  );
}
