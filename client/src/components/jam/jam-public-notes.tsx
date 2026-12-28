import { Globe } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/lib/i18n";
import { jamClosedNoteSeen, markJamClosedNoteSeen } from "@/lib/jam-public-closed";

/**
 * Two small notes of a channel song's view for its starter (`jam-public-panel.tsx`), kept as components so
 * what they say is pinned on its own.
 */

/**
 * "Publicar no jam.pqp.gg" for a song that is not public: what it does in one line, the Terms' own rule beside
 * it ("Só posta o que tu fez ou tem direito de usar", linking to the Terms, the same line as the publish sheet and
 * the start sheet while its switch is on), and the button that opens the existing sheet.
 */
export function JamPublishBlock({ onPublish }: { onPublish: () => void }) {
  const { t } = useTranslation();
  return (
    <div
      data-jam-public-line="publish"
      className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-[var(--radius-card)] bg-surface-2 px-3.5 py-2.5"
    >
      <div className="flex min-w-0 flex-1 basis-48 flex-col gap-1 text-[13px] leading-snug text-text-secondary [text-wrap:pretty]">
        <p>{t("jam.public.switch.hint")}</p>
        <p data-jam-public-rights="">
          {t("jam.public.sheet.rights")}{" "}
          <a href="/terms" target="_blank" rel="noreferrer" className="font-semibold underline underline-offset-2">
            {t("jam.public.sheet.rightsLink")}
          </a>
        </p>
      </div>
      <button
        type="button"
        onClick={onPublish}
        data-jam-public-publish=""
        className="inline-flex h-9 shrink-0 items-center gap-2 rounded-full bg-accent px-4 text-sm font-extrabold text-on-accent outline-none transition-[transform,background-color] duration-[var(--duration-fast)] hover:bg-accent-hover focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface-1 pointer-coarse:h-11 motion-safe:active:scale-[0.98]"
      >
        <Globe className="h-4 w-4" aria-hidden />
        {t("jam.public.cta.publish")}
      </button>
    </div>
  );
}

/**
 * Why a song left the public site when its channel stopped being open to everyone, for a starter who was not
 * there when it happened (the live notice only reaches a socket that is open). Drawn from the publication the
 * song view already reads, until the starter dismisses it; the dismissal is remembered per account and song.
 */
export function JamClosedNote({ viewerId, songId }: { viewerId: string | null; songId: string }) {
  const { t } = useTranslation();
  // What was dismissed here is named by account AND song, and "seen" is derived from it and the stored answer on
  // every render: a panel that stays mounted while the person moves to another closed song, or another account,
  // never carries one's dismissal over to the other.
  const identity = `${viewerId ?? ""}:${songId}`;
  const [dismissed, setDismissed] = useState<string | null>(null);
  const seen = viewerId === null || dismissed === identity || jamClosedNoteSeen(viewerId, songId);
  if (seen) {
    return null;
  }
  return (
    <div
      role="status"
      data-jam-public-line="closed"
      className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-[var(--radius-card)] bg-surface-2 px-3.5 py-2.5"
    >
      <p className="min-w-0 flex-1 basis-48 text-[13px] leading-snug text-text-secondary [text-wrap:pretty]">
        {t("jam.public.closed.line")}
      </p>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        data-jam-public-closed-dismiss=""
        onClick={() => {
          if (viewerId !== null) {
            markJamClosedNoteSeen(viewerId, songId);
          }
          setDismissed(identity);
        }}
      >
        {t("jam.public.closed.dismiss")}
      </Button>
    </div>
  );
}
