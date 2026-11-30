import { Check, Copy, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { PublicPublishState } from "@/hooks/use-jam-studio";
import { useTranslation, type MessageKey } from "@/lib/i18n";
import { copyText } from "@/lib/jam-clipboard";
import { jamPublicSongLink } from "@/lib/jam-share-link";

/**
 * What the done screen says about the public site after the first part of a channel song whose start
 * sheet had "Aparecer no jam.pqp.gg" on: one line with the song's public link and a copy button when it
 * is up, the review line for a new account's first jam, and, when the publish was refused or failed, the
 * reason in one line (the song stayed on the server) with a button to try again where a retry can work.
 *
 * Drawn above "Chama a galera", which keeps working beside it.
 */

/** A refusal no retry will change: the rule says no, so there is no button. */
const FINAL: ReadonlySet<string> = new Set(["cover", "privateChannel", "removed", "blocked", "off", "notStarter", "gone"]);

export function JamPublicDone({
  songId,
  publish,
  onRetry,
}: {
  songId: string;
  publish: PublicPublishState;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState<"yes" | "failed" | null>(null);
  const timer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );
  if (publish.state === "idle") {
    return null;
  }
  if (publish.state === "busy") {
    return (
      <p data-jam-public-done="busy" role="status" className="flex items-center justify-center gap-2 text-[13px] font-semibold text-text-secondary">
        <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />
      </p>
    );
  }
  if (publish.state === "review") {
    return (
      <p data-jam-public-done="review" className="text-[13px] font-semibold leading-snug text-text-secondary [text-wrap:pretty]">
        {t("jam.public.done.review")}
      </p>
    );
  }
  if (publish.state === "failed") {
    const known = publish.kind === "cover" || publish.kind === "privateChannel" || publish.kind === "removed" || publish.kind === "blocked";
    return (
      <div data-jam-public-done="failed" className="flex flex-col items-center gap-2">
        <p role="alert" className="text-[13px] leading-snug text-text-secondary [text-wrap:pretty]">
          {known ? t(`jam.public.error.${publish.kind}` as MessageKey) : t("jam.public.done.failed")}
        </p>
        {!FINAL.has(publish.kind) && (
          <Button type="button" variant="secondary" size="sm" onClick={onRetry} data-jam-public-retry="">
            {t("jam.public.done.retry")}
          </Button>
        )}
      </div>
    );
  }
  const link = jamPublicSongLink(songId);
  const shown = jamPublicSongLink(songId, { tagged: false }).replace(/^https?:\/\//, "");
  // The sentence is the catalogue's: its `{link}` slot is where the address goes, split here so the address is a link.
  const marker = "\u0001";
  const [before, after = ""] = t("jam.public.done.live", { link: marker }).split(marker);
  async function copy() {
    setCopied((await copyText(link)) ? "yes" : "failed");
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(null), 2400);
  }
  return (
    <div data-jam-public-done="live" className="flex w-full flex-col items-center gap-2">
      <p className="text-[13px] font-semibold leading-snug text-text-secondary [overflow-wrap:anywhere] [text-wrap:pretty]">
        {before}
        <a
          href={link}
          target="_blank"
          rel="noreferrer"
          data-jam-public-done-link=""
          className="text-accent underline-offset-2 hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          {shown}
        </a>
        {after}
      </p>
      <Button type="button" variant="secondary" size="sm" className="gap-2" onClick={() => void copy()} data-jam-public-copy="">
        {copied === "yes" ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}
        {copied === "yes" ? t("jam.invite.copied") : t("jam.invite.copy")}
      </Button>
      {copied === "failed" && (
        <p role="alert" className="text-[13px] text-danger">
          {t("jam.invite.copyFailed")}
        </p>
      )}
    </div>
  );
}
