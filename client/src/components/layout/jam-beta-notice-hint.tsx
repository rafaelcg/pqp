import { useEffect, useRef, type FocusEvent } from "react";
import { JamHowToHero } from "@/components/jam/jam-howto";
import { CornerCard } from "@/components/layout/corner-card";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/lib/i18n";
import type { JamBetaNoticeAction } from "@/lib/jam-beta-notice";
import { trackJamFunnel } from "@/lib/jam-funnel";
import { track } from "@/lib/track";

/**
 * "A Jam tá no {servidor}": the corner card that tells the members of a server
 * in the Jam closed beta that it is (`lib/jam-beta-notice.ts` has who, when and
 * the store). The queue in `App` decides and passes `enabled` and the `action`;
 * this only draws.
 *
 * `action` says what the one primary button is, and which picture and sentence
 * go with it: "Abrir a Jam" for a jam channel the person can see (three lanes
 * playing and the dashed one, "Falta a tua parte"), "Criar a Jam" for somebody
 * who may create one (the caller opens the existing confirmation, nothing new;
 * four dashed lanes, the first lit, "Começa aqui").
 *
 * Painting records nothing in the store; it does count one `jam_beta_view` per
 * page load. The primary, "Agora não", the X and Escape go through the caller,
 * which stamps the server. Not a live region: it is unsolicited, so it is a
 * labelled landmark a screen reader finds without being interrupted by it, and
 * it never takes focus. Somebody who tabbed into it gets focus back where they
 * came from when it is dismissed; acting on it moves the page, so focus is left
 * to the view that opens.
 */

let viewedThisLoad = false;

export function JamBetaNoticeHint({
  enabled,
  serverName,
  serverId = null,
  action,
  onShowingChange,
  onAct,
  onDismiss,
}: {
  enabled: boolean;
  serverName: string;
  /** The server the card is about, for the funnel's step. */
  serverId?: string | null;
  /** What the primary button does. Null only while the card is leaving. */
  action: JamBetaNoticeAction | null;
  /** Told whether the card is up, so typing only holds its entrance. */
  onShowingChange?: (showing: boolean) => void;
  /** The primary: "Abrir a Jam" or "Criar a Jam". */
  onAct: () => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const cameFrom = useRef<HTMLElement | null>(null);
  const holder = useRef<HTMLDivElement | null>(null);
  // The card keeps its words through the exit: `action` goes null as it leaves.
  const lastKind = useRef<JamBetaNoticeAction["kind"]>("open");
  if (action) {
    lastKind.current = action.kind;
  }
  const kind = action?.kind ?? lastKind.current;

  useEffect(() => {
    onShowingChange?.(enabled);
  }, [enabled, onShowingChange]);

  useEffect(() => {
    if (enabled && !viewedThisLoad) {
      viewedThisLoad = true;
      track("jam_beta_view", { action: kind });
    }
    // The funnel (`lib/jam-funnel.ts`): the same step as the approval notice, told apart by its surface.
    if (enabled) {
      trackJamFunnel("owner_notice_shown", { serverId, props: { surface: "beta_card", action: kind } });
    }
  }, [enabled, kind, serverId]);

  const rememberWhereFrom = (event: FocusEvent<HTMLDivElement>) => {
    const from = event.relatedTarget;
    if (from instanceof HTMLElement && !holder.current?.contains(from)) {
      cameFrom.current = from;
    }
  };

  const close = (run: () => void, restore = true) => {
    const focusInside =
      typeof document !== "undefined" &&
      holder.current?.contains(document.activeElement) === true;
    run();
    const back = cameFrom.current;
    cameFrom.current = null;
    if (restore && focusInside && back?.isConnected) {
      back.focus();
    }
  };

  const dismiss = () => {
    track("jam_beta_dismiss", { action: kind });
    close(onDismiss);
  };

  const title = t("jamBetaNotice.title", { server: serverName });
  const create = kind === "create";

  return (
    <div ref={holder} onFocus={rememberWhereFrom}>
      <CornerCard
        open={enabled}
        onClose={dismiss}
        label={title}
        dismissLabel={t("jamBetaNotice.dismiss")}
        dataAttribute="jam-beta-notice"
        hero={
          create ? (
            <JamHowToHero empty className="pt-9" label={t("jamBetaNotice.stripStart")} />
          ) : (
            <JamHowToHero label={t("jamBetaNotice.stripYou")} />
          )
        }
        phoneHero={false}
        title={
          <>
            <span className="mb-1.5 flex">
              <span
                data-jam-beta-chip=""
                className="max-w-full truncate rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-semibold leading-none text-on-accent-soft"
              >
                {t("jamBetaNotice.chip", { server: serverName })}
              </span>
            </span>
            <span className="block [overflow-wrap:anywhere]">{title}</span>
          </>
        }
        body={create ? t("jamBetaNotice.bodyCreate") : t("jamBetaNotice.bodyOpen")}
        footer={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              className="cta-lift rounded-full px-4"
              data-jam-beta-notice-action={kind}
              onClick={() => {
                track("jam_beta_click", { action: kind });
                trackJamFunnel("owner_notice_clicked", { serverId, props: { surface: "beta_card", action: kind } });
                close(onAct, false);
              }}
            >
              {create ? t("jamBetaNotice.create") : t("jamBetaNotice.open")}
            </Button>
            <Button size="sm" variant="ghost" className="rounded-full px-3" onClick={dismiss}>
              {t("jamBetaNotice.later")}
            </Button>
          </div>
        }
      />
    </div>
  );
}

/** Test seam. */
export function resetJamBetaNoticeViewForTests(): void {
  viewedThisLoad = false;
}
