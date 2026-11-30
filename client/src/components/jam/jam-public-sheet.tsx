import type { JamPublication, JamPublicationPart } from "@pqp/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import type { JamPublicationState } from "@/hooks/use-jam-publication";
import { useTranslation, type MessageKey } from "@/lib/i18n";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { JAM_INSTRUMENT_LOOK } from "@/lib/jam-instruments";
import { answerConsent } from "@/lib/jam-public-store";
import { isolate } from "@/lib/bidi";
import { UserText } from "./user-text";
import { JamConsentChoices, useConsentAnswer } from "./jam-public-parts";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";

/**
 * Making a song public, and looking after it afterwards. One sheet, two states.
 *
 * Not published: says plainly what becomes public (the sound, the picture when
 * a person allows it, their names) and what does not (anything without a yes),
 * and asks only the one thing that is the starter's to decide, whether the
 * server it came from is shown. Published: who has answered, the server
 * switch, what is waiting, and the way back.
 *
 * Quiet on purpose: text, one switch, two buttons. Nothing here celebrates.
 */

export interface JamPublicSheetProps {
  open: boolean;
  onClose: () => void;
  songId: string;
  /** The viewer, to find their own parts in the list. */
  viewerId: string | null;
  songTitle: string;
  /** The server the song came from (a channel song), or null for a standalone one. */
  originName: string | null;
  state: JamPublicationState;
  /** Where the song lives on the open web, for the "Abrir" link. */
  publicUrl: string;
  /** What the server says a publish shows of the server by default: a friend group's name is not printed on the open web unless the starter turns it on. */
  showOriginDefault?: boolean;
}

/** Anything the starter can republish: never published, or taken down by them. An operator's removal is final here. */
function isOn(publication: JamPublication | null): boolean {
  return publication !== null && (publication.status === "live" || publication.status === "review" || publication.status === "hidden");
}

export function JamPublicSheet({ open, onClose, songId, viewerId, songTitle, originName, state, publicUrl, showOriginDefault = false }: JamPublicSheetProps) {
  const { t } = useTranslation();
  const { publication, busy, error } = state;
  const on = isOn(publication);
  const removed = publication?.status === "removed";
  // The choice made before publishing; once published it is the stored one.
  const [showOriginDraft, setShowOriginDraft] = useState(showOriginDefault);
  useEffect(() => {
    if (open) {
      setShowOriginDraft(publication?.showOrigin ?? showOriginDefault);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps -- a fresh draft each time it opens

  const hasOrigin = originName !== null && (publication?.hasOrigin ?? true);

  async function publish() {
    const done = await state.publish(hasOrigin ? showOriginDraft : undefined);
    if (done) {
      void state.refresh();
    }
  }

  const answer = useConsentAnswer(answerConsent);
  const [confirmOff, setConfirmOff] = useState(false);
  const [confirmAuto, setConfirmAuto] = useState(false);
  const errorText = error ? t(`jam.public.error.${error}` as MessageKey) : null;

  if (!on) {
    return (
      <Dialog
        open={open}
        title={t("jam.public.sheet.title")}
        description={songTitle}
        size="sm"
        onClose={onClose}
        footer={
          <div className="flex w-full justify-end gap-2">
            <Button variant="ghost" onClick={onClose} disabled={busy}>
              {t("jam.public.sheet.cancel")}
            </Button>
            {!removed && (
              <Button onClick={() => void publish()} disabled={busy} data-jam-public-go="">
                {t("jam.public.sheet.go")}
              </Button>
            )}
          </div>
        }
      >
        <DialogBody>
          <div className="flex flex-col gap-4 text-sm leading-snug text-text-secondary" data-jam-public-sheet="off">
            {removed ? (
              <p role="status">
                {t("jam.public.sheet.removed")}
                {publication?.removedReason ? ` ${publication.removedReason}` : ""}
              </p>
            ) : (
              <>
                <p className="text-text">{t("jam.public.sheet.lead")}</p>
                <ul className="flex flex-col gap-1.5 pl-4 [&>li]:list-disc [&>li]:marker:text-text-tertiary">
                  <li>{t("jam.public.sheet.audio")}</li>
                  <li>{t("jam.public.sheet.video")}</li>
                  <li>{t("jam.public.sheet.names")}</li>
                </ul>
                <p>{t("jam.public.sheet.consent")}</p>
                {hasOrigin && (
                  <div className="rounded-[var(--radius-card)] bg-surface-2 px-2 py-1">
                    <Switch
                      checked={showOriginDraft}
                      onCheckedChange={setShowOriginDraft}
                      label={t("jam.public.sheet.showOrigin")}
                      description={t("jam.public.sheet.showOriginHint", { name: isolate(originName ?? "") })}
                    />
                  </div>
                )}
                <p className="text-text" data-jam-public-rights="">
                  {t("jam.public.sheet.rights")}{" "}
                  <Link to="/terms" target="_blank" rel="noreferrer" className="font-semibold underline underline-offset-2">
                    {t("jam.public.sheet.rightsLink")}
                  </Link>
                </p>
                <p>{t("jam.public.sheet.undo")}</p>
              </>
            )}
            {errorText && (
              <p role="alert" className="text-danger">
                {errorText}
              </p>
            )}
          </div>
        </DialogBody>
      </Dialog>
    );
  }

  const pub = publication!;
  // Parts in the mix. An outside request is a question for the starter, listed apart.
  const parts = pub.parts.filter((part) => part.inMix);
  const answered = parts.filter((part) => part.consent !== "pending").length;
  const mine = parts.filter((part) => viewerId !== null && part.authorId === viewerId);
  const mineAnswer = mine.length > 0 && mine.every((part) => part.consent === mine[0]!.consent) ? mine[0]!.consent : null;
  return (
    <>
    <Dialog
      open={open}
      title={t("jam.public.manage.title")}
      description={songTitle}
      size="sm"
      onClose={onClose}
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <Button variant="ghost" className="text-danger" onClick={() => setConfirmOff(true)} disabled={busy} data-jam-public-off="">
            {t("jam.public.manage.unpublish")}
          </Button>
          <Button variant="secondary" onClick={onClose}>
            {t("jam.public.sheet.close")}
          </Button>
        </div>
      }
    >
      <DialogBody>
        <div className="flex flex-col gap-4 text-sm leading-snug text-text-secondary" data-jam-public-sheet="on">
          <p role="status" className="text-text" data-jam-public-status={pub.status}>
            {pub.status === "live" && pub.listed ? (
              <a
                href={publicUrl}
                target="_blank"
                rel="noreferrer"
                className="font-semibold text-accent underline-offset-2 hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              >
                {t("jam.public.status.live")}
              </a>
            ) : pub.status === "live" ? (
              t("jam.public.status.liveUnlisted")
            ) : (
              t(`jam.public.status.${pub.status}` as MessageKey)
            )}
          </p>
          {pub.status === "live" && !pub.listed && <p>{t("jam.public.manage.notListed")}</p>}

          {parts.length > 0 && (
            <section aria-labelledby="jam-public-parts" className="flex flex-col gap-1.5">
              <h3 id="jam-public-parts" className="flex items-baseline justify-between text-xs font-bold uppercase tracking-wide text-text-tertiary">
                <span>{t("jam.public.manage.parts")}</span>
                <span className="font-semibold normal-case tracking-normal">
                  {t("jam.public.manage.answered", { done: answered, total: parts.length })}
                </span>
              </h3>
              <ul className="flex flex-col divide-y divide-border rounded-[var(--radius-card)] bg-surface-2">
                {parts.map((part) => (
                  <PartRow key={part.trackId} part={part} />
                ))}
              </ul>
              {mine.length > 0 && (
                <div className="mt-2 flex flex-col gap-2" data-jam-public-mine="">
                  <span className="text-[13px] font-semibold text-text-secondary">{t("jam.public.consent.legend")}</span>
                  <JamConsentChoices
                    current={mineAnswer && mineAnswer !== "pending" ? mineAnswer : undefined}
                    busy={answer.busy}
                    onChoose={(choice) => void answer.choose(songId, choice).then(() => state.refresh())}
                  />
                  {answer.error && (
                    <p role="alert" className="text-danger">
                      {answer.error}
                    </p>
                  )}
                </div>
              )}
            </section>
          )}

          {pub.hasOrigin && originName !== null && (
            <div className="rounded-[var(--radius-card)] bg-surface-2 px-2 py-1">
              <Switch
                checked={pub.showOrigin}
                busy={busy}
                onCheckedChange={(next) => void state.setShowOrigin(next)}
                label={t("jam.public.sheet.showOrigin")}
                description={t("jam.public.sheet.showOriginHint", { name: isolate(originName ?? "") })}
              />
            </div>
          )}

          {pub.status !== "removed" && (
            <div className="rounded-[var(--radius-card)] bg-surface-2 px-2 py-1" data-jam-auto-accept={pub.autoAcceptOutside ? "on" : "off"}>
              <Switch
                checked={pub.autoAcceptOutside}
                busy={busy}
                onCheckedChange={(next) => {
                  // Turning it on says what it does first; turning it off needs no question.
                  if (next) setConfirmAuto(true);
                  else void state.setAutoAccept(false);
                }}
                label={t("jam.public.sheet.autoAccept")}
                description={t("jam.public.sheet.autoAcceptHint")}
              />
            </div>
          )}

          {pub.plays > 0 && (
            <p className="text-[13px]" data-jam-public-numbers="">
              {t("jam.public.plays", { count: pub.plays, countLabel: pub.plays })}
              {pub.likes > 1 && ` · ${t("jam.public.likes", { count: pub.likes, countLabel: pub.likes })}`}
            </p>
          )}
          {errorText && (
            <p role="alert" className="text-danger">
              {errorText}
            </p>
          )}
        </div>
      </DialogBody>
    </Dialog>
    <ConfirmDialog
      open={confirmAuto}
      title={t("jam.public.autoAccept.confirmTitle")}
      description={t("jam.public.autoAccept.confirmBody")}
      confirmLabel={t("jam.public.autoAccept.confirmOn")}
      destructive={false}
      cancelLabel={t("jam.public.autoAccept.confirmCancel")}
      onClose={() => setConfirmAuto(false)}
      onConfirm={() => {
        setConfirmAuto(false);
        void state.setAutoAccept(true);
      }}
    />
    <ConfirmDialog
      open={confirmOff}
      title={t("jam.public.manage.offTitle")}
      description={t("jam.public.manage.offBody")}
      confirmLabel={t("jam.public.manage.unpublish")}
      cancelLabel={t("jam.public.manage.keep")}
      onClose={() => setConfirmOff(false)}
      onConfirm={() => {
        setConfirmOff(false);
        // Done is done: the sheet closes instead of turning into the publish sheet under the person's hands.
        void state.unpublish().then((done) => {
          if (done) onClose();
        });
      }}
    />
    </>
  );
}

function PartRow({ part }: { part: JamPublicationPart }) {
  const { t } = useTranslation();
  const look = JAM_INSTRUMENT_LOOK[part.instrument];
  return (
    <li className="flex items-center justify-between gap-3 px-3.5 py-2.5" data-jam-public-part={part.consent}>
      <span className="min-w-0 truncate text-text">
        <span className="font-semibold">{t(look.nameKey as MessageKey)}</span>
        <span className="text-text-secondary"> · <UserText>{part.authorName ?? t("jam.tile.anonymous")}</UserText></span>
      </span>
      <span className="shrink-0 text-[13px] font-semibold text-text-secondary">
        {t(`jam.public.consent.state.${part.consent}` as MessageKey)}
      </span>
    </li>
  );
}
