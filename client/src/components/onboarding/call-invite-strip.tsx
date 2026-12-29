import type { VoiceParticipant } from "@pqp/shared";
import { Phone, X } from "@phosphor-icons/react";
import {
  BANNER_DISMISS_REDESIGN,
  bannerSurfaceRedesign,
} from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Confetti } from "@/components/onboarding/confetti";
import { UserAvatar } from "@/components/user/user-avatar";
import { useTranslation } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** Faces drawn, and names said before "mais 2". */
const FACES = 3;
const NAMES = 2;

/**
 * Somebody opened an invite that was made in this call (`lib/invite-call.ts`):
 * who is in there, and the one button. In the arrival strip's slot, in its
 * place. It joins nothing by itself, and it goes once they are in the call.
 */
export function CallInviteStrip({
  people,
  joinedServer,
  celebrate,
  onJoin,
  onDismiss,
}: {
  people: readonly VoiceParticipant[];
  /** The server's name when they became a member just now, else null. */
  joinedServer: string | null;
  celebrate: boolean;
  onJoin: () => void;
  onDismiss: () => void;
}) {
  const { t, locale } = useTranslation();
  const named = people.slice(0, NAMES).map((one) => one.displayName);
  const extra = people.length - named.length;
  const names = new Intl.ListFormat(locale, { type: "conjunction" }).format(
    extra > 0 ? [...named, t("callInvite.more", { count: extra })] : named,
  );
  return (
    <div
      data-call-invite=""
      role="status"
      className={cn(
        "animate-rise flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2.5 border-b border-border bg-accent-soft px-4 py-3",
        bannerSurfaceRedesign("accent"),
        "redesign:gap-y-2.5",
      )}
    >
      {celebrate && <Confetti />}
      {people.length > 0 && (
        <span className="flex shrink-0 -space-x-2" aria-hidden="true">
          {people.slice(0, FACES).map((one) => (
            <UserAvatar
              key={one.userId}
              name={one.displayName}
              avatarUrl={one.avatarUrl}
              rounded="full"
              className="h-9 w-9 ring-2 ring-[color:var(--color-surface)]"
              fallbackClassName="bg-surface-3 text-sm text-text"
            />
          ))}
        </span>
      )}
      <div className="min-w-0 flex-1">
        <p className="text-balance text-sm font-semibold text-on-accent-soft redesign:text-text">
          {people.length > 0
            ? t("callInvite.title", { count: people.length, names })
            : t("callInvite.titleEmpty")}
        </p>
        <p className="mt-0.5 text-pretty text-sm text-on-accent-soft/80 redesign:text-text-secondary">
          {joinedServer && `${t("arrival.title", { server: joinedServer })}. `}
          {people.length > 0 ? t("callInvite.body") : t("callInvite.bodyEmpty")}
        </p>
      </div>
      {/* On a phone the button is a row of its own, the size of a thumb. */}
      <Button
        data-call-invite-join=""
        className="order-last h-11 w-full shrink-0 sm:order-none sm:h-9 sm:w-auto"
        onClick={onJoin}
      >
        <Icon icon={Phone} size="sm" />
        {t("voice.join")}
      </Button>
      <button
        type="button"
        data-call-invite-close=""
        aria-label={t("arrival.dismiss")}
        onClick={onDismiss}
        className={cn(
          "relative shrink-0 rounded-[var(--radius-control)] p-1.5 text-on-accent-soft/70 transition-colors hover:bg-surface-2 hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring after:absolute after:-inset-1.5 after:content-['']",
          BANNER_DISMISS_REDESIGN,
        )}
      >
        <Icon icon={X} kind="symbol" size="sm" />
      </button>
    </div>
  );
}
