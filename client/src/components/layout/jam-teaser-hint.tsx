import { useEffect, useRef, type FocusEvent } from "react";
import { JamBetaStrip } from "@/components/jam/jam-beta-strip";
import { CornerCard } from "@/components/layout/corner-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/lib/i18n";
import { trackJamFunnel } from "@/lib/jam-funnel";
import { track } from "@/lib/track";

/**
 * "Falta a tua parte": the corner card that says Jam is coming and opens the
 * beta list's popup (`lib/jam-beta.ts` has who, when and the store;
 * `docs/JAM_BETA.md` the campaign). The queue in `App` decides and passes
 * `enabled`; this only draws.
 *
 * The hero is the how-to band with its dashed fourth lane, which says the line
 * itself; an "Em breve" chip sits above the title. One button ("Entrar no
 * beta", which opens the popup and ends the card) and "Agora não".
 *
 * ONCE PER ACCOUNT. `onSeen` fires the first time the card paints and the
 * caller writes the preference (`jamTeaserAt`), so a second device does not
 * ask again. Painting is the impression, as for the listing nudge. It also
 * counts one `jam_teaser_view` per page load. A labelled landmark, never a
 * live region and never takes focus; a keyboard user who tabbed into it gets
 * focus back where they came from when it is dismissed.
 */

let viewedThisLoad = false;

export function JamTeaserHint({
  enabled,
  onSeen,
  onJoin,
  onDismiss,
}: {
  enabled: boolean;
  /** The card painted: write the account's stamp. */
  onSeen: () => void;
  /** "Entrar no beta": the popup opens. */
  onJoin: () => void;
  /** Agora não, the X, Escape. */
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const cameFrom = useRef<HTMLElement | null>(null);
  const holder = useRef<HTMLDivElement | null>(null);
  const stamped = useRef(false);

  useEffect(() => {
    if (!enabled) {
      return;
    }
    if (!stamped.current) {
      stamped.current = true;
      onSeen();
    }
    if (!viewedThisLoad) {
      viewedThisLoad = true;
      track("jam_teaser_view");
    }
    // The funnel (`lib/jam-funnel.ts`): once a load here, once a day on the server.
    trackJamFunnel("teaser_card_shown", { props: { surface: "teaser_card" } });
  }, [enabled, onSeen]);

  const rememberWhereFrom = (event: FocusEvent<HTMLDivElement>) => {
    const from = event.relatedTarget;
    if (from instanceof HTMLElement && !holder.current?.contains(from)) {
      cameFrom.current = from;
    }
  };

  const close = (action: () => void, restore: boolean) => {
    const focusInside =
      typeof document !== "undefined" && holder.current?.contains(document.activeElement) === true;
    action();
    const back = cameFrom.current;
    cameFrom.current = null;
    if (restore && focusInside && back?.isConnected) {
      back.focus();
    }
  };

  const dismiss = () => {
    track("jam_teaser_dismiss");
    trackJamFunnel("teaser_card_dismissed", { props: { surface: "teaser_card" } });
    close(onDismiss, true);
  };

  return (
    <div ref={holder} onFocus={rememberWhereFrom}>
      <CornerCard
        open={enabled}
        onClose={dismiss}
        label={t("jamTeaser.title")}
        dismissLabel={t("jamTeaser.dismiss")}
        dataAttribute="jam-teaser"
        hero={<JamBetaStrip size="card" fourth={{ label: t("jamTeaser.lane"), instrument: null }} />}
        eyebrow={<Badge variant="accent">{t("jamTeaser.chip")}</Badge>}
        title={t("jamTeaser.title")}
        body={t("jamTeaser.body")}
        footer={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              className="cta-lift rounded-full px-4"
              data-jam-teaser-action="join"
              onClick={() => {
                track("jam_teaser_click");
                trackJamFunnel("teaser_card_clicked", { props: { surface: "teaser_card" } });
                close(onJoin, false);
              }}
            >
              {t("jamTeaser.cta")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="rounded-full px-3"
              data-jam-teaser-action="later"
              onClick={dismiss}
            >
              {t("jamTeaser.later")}
            </Button>
          </div>
        }
      />
    </div>
  );
}

/** Test seam. */
export function resetJamTeaserViewForTests(): void {
  viewedThisLoad = false;
}
