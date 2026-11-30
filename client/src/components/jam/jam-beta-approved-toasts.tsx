import { Music2, X } from "lucide-react";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/lib/i18n";
import { trackJamFunnel } from "@/lib/jam-funnel";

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
 * ONE TAP. The primary does the whole thing: where the server has no Jam
 * channel yet it says "Criar a Jam e gravar", makes the channel (through the
 * never-make-two path) and lands on the start-a-song sheet in it; where there is
 * one it says "Abrir a Jam" and opens it. `hasJam` is what the caller knows about
 * the server (true: a channel exists; false or null: not that it knows of, which
 * is what a notice for a server nobody has opened yet nearly always is). The
 * secondary is a quiet "Agora não".
 *
 * The same corner and shell as the watch party's "liberada" card;
 * `animate-toast-in` is already off under reduced motion.
 */
export function JamBetaApprovedToasts({
  cards,
  hasJam,
  onOpen,
  onDismiss,
}: {
  cards: readonly JamBetaApprovedCard[];
  /** Does this server already have a Jam channel the person can see? Unknown reads as no. */
  hasJam: (serverId: string) => boolean | null;
  onOpen: (serverId: string) => void;
  onDismiss: (serverId: string) => void;
}) {
  if (cards.length === 0) {
    return null;
  }
  return (
    <div
      className="pointer-events-none fixed inset-x-0 top-[max(0.5rem,env(safe-area-inset-top))] z-40 flex flex-col items-center gap-2 px-2 sm:top-[4.25rem]"
      data-jam-beta-approved-toasts=""
    >
      {cards.slice(0, 3).map((card) => (
        <ApprovedToast
          key={card.serverId}
          card={card}
          open={hasJam(card.serverId) === true}
          onOpen={onOpen}
          onDismiss={onDismiss}
        />
      ))}
    </div>
  );
}

function ApprovedToast({
  card,
  open,
  onOpen,
  onDismiss,
}: {
  card: JamBetaApprovedCard;
  open: boolean;
  onOpen: (serverId: string) => void;
  onDismiss: (serverId: string) => void;
}) {
  const { t } = useTranslation();
  const action = open ? "open" : "create";
  // The funnel (`lib/jam-funnel.ts`): drawn. Once a day on the server, once a load here.
  useEffect(() => {
    trackJamFunnel("owner_notice_shown", {
      serverId: card.serverId,
      props: { surface: "approval_notice", action },
    });
  }, [card.serverId, action]);
  return (
    <div
      role="status"
      data-jam-beta-approved-toast={card.serverId}
      data-jam-beta-approved-action={action}
      className="pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-xl border border-border bg-surface-2 p-3 shadow-[var(--shadow-popover)] animate-toast-in"
    >
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent-soft text-on-accent-soft">
        <Music2 className="h-5 w-5" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-text [overflow-wrap:anywhere]">
          {t("jamBetaApproved.title", { server: card.serverName })}
        </p>
        <p className="text-xs text-text-secondary">
          {open ? t("jamBetaApproved.bodyOpen") : t("jamBetaApproved.body")}
        </p>
        <div className="mt-2 flex gap-2">
          <Button
            size="sm"
            data-jam-beta-approved-primary=""
            onClick={() => {
              trackJamFunnel("owner_notice_clicked", {
                serverId: card.serverId,
                props: { surface: "approval_notice", action },
              });
              onOpen(card.serverId);
            }}
          >
            {open ? t("jamBetaApproved.open") : t("jamBetaApproved.create")}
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
  );
}
