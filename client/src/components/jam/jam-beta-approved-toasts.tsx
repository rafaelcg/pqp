import { Music2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/lib/i18n";

export interface JamBetaApprovedCard {
  serverId: string;
  serverName: string;
}

/**
 * "A Jam chegou no {servidor}": the other end of asking for the Jam in a
 * server you run. Fed from two places in `App.tsx`: the durable list the API
 * keeps (`GET /api/jam-beta/approvals`, read once at boot) and the live
 * `jam-beta-approved` frame. It stays until it is answered, because it is the
 * one thing this person asked to be told, and either button spends it on the
 * server so it never comes back.
 *
 * The same corner and shell as the watch party's "liberada" card;
 * `animate-toast-in` is already off under reduced motion.
 */
export function JamBetaApprovedToasts({
  cards,
  onOpen,
  onDismiss,
}: {
  cards: readonly JamBetaApprovedCard[];
  onOpen: (serverId: string) => void;
  onDismiss: (serverId: string) => void;
}) {
  const { t } = useTranslation();
  if (cards.length === 0) {
    return null;
  }
  return (
    <div
      className="pointer-events-none fixed inset-x-0 top-[max(0.5rem,env(safe-area-inset-top))] z-40 flex flex-col items-center gap-2 px-2 sm:top-[4.25rem]"
      data-jam-beta-approved-toasts=""
    >
      {cards.slice(0, 3).map((card) => (
        <div
          key={card.serverId}
          role="status"
          data-jam-beta-approved-toast={card.serverId}
          className="pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-xl border border-border bg-surface-2 p-3 shadow-[var(--shadow-popover)] animate-toast-in"
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent-soft text-on-accent-soft">
            <Music2 className="h-5 w-5" aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-text [overflow-wrap:anywhere]">
              {t("jamBetaApproved.title", { server: card.serverName })}
            </p>
            <p className="text-xs text-text-secondary">{t("jamBetaApproved.body")}</p>
            <div className="mt-2 flex gap-2">
              <Button size="sm" onClick={() => onOpen(card.serverId)}>
                {t("jamBetaApproved.open")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => onDismiss(card.serverId)}>
                {t("jamBetaApproved.dismiss")}
              </Button>
            </div>
          </div>
          <button
            type="button"
            aria-label={t("a11y.closeDialog")}
            className="shrink-0 rounded-[var(--radius-control)] p-1 text-text-tertiary transition-colors hover:bg-surface-3 hover:text-text"
            onClick={() => onDismiss(card.serverId)}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
