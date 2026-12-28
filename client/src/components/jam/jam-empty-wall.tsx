import { Mic } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/lib/i18n";
import { JamBetaStrip } from "./jam-beta-strip";
import "./jam.css";

/**
 * A Jam channel with no song yet, which is what every server meets first.
 *
 * One screen, one action. The picture is the campaign's own strip (three people
 * on a song and a dashed, empty lane that says "Falta a tua parte"), the headline
 * says what a Jam is, the one button starts a song, and the line under it says
 * that a single rough part is enough and the song stays open for others. The
 * three-step cards that used to sit under the button are gone: the studio says
 * each step when it is the one in front of the person, and the "?" in the header
 * still opens "Como funciona".
 *
 * Somebody who cannot start a song (no SEND_MESSAGES here, or uploads are off) gets
 * the same picture and a plain sentence instead of a button that would refuse.
 *
 * On a phone the button has to be above the corner card that floats over the
 * bottom of the screen (at 390x700 that card starts about 390px down), so there
 * the order is headline, sentence, button, and the picture comes last: it is
 * decoration, and it is fine for a card to cover half of it.
 */
export function JamEmptyWall({ canCreate, onRecord }: { canCreate: boolean; onRecord: () => void }) {
  const { t } = useTranslation();
  return (
    <div
      className="mx-auto flex w-full max-w-xl flex-col items-center gap-4 py-2 text-center sm:min-h-[60vh] sm:justify-center sm:gap-6 sm:py-6"
      data-jam-empty=""
    >
      <JamBetaStrip
        size="card"
        fourth={{ label: t("jam.empty.lane"), instrument: null }}
        className="w-full max-w-lg rounded-[var(--radius-panel)] shadow-[var(--shadow-2)] ring-1 ring-inset ring-border max-sm:order-last"
      />
      <div className="flex max-w-md flex-col gap-2">
        <h2
          data-jam-empty-title=""
          className="font-display text-2xl font-extrabold leading-tight tracking-[-0.01em] text-text [text-wrap:balance] sm:text-4xl"
        >
          {t("jam.empty.title")}
        </h2>
        <p className="text-[15px] leading-relaxed text-text-secondary [text-wrap:pretty] sm:text-base">
          {canCreate ? t("jam.empty.body") : t("jam.empty.bodyReadOnly")}
        </p>
      </div>
      {canCreate && (
        <div className="flex max-w-md flex-col items-center gap-3">
          <Button
            className="h-14 gap-2.5 rounded-full px-8 text-base font-bold shadow-[var(--shadow-2)]"
            onClick={onRecord}
            data-jam-empty-record=""
          >
            <Mic className="h-5 w-5" aria-hidden />
            {t("jam.empty.cta")}
          </Button>
          <p data-jam-empty-hint="" className="text-[13px] leading-snug text-text-secondary [text-wrap:pretty]">
            {t("jam.empty.hint")}
          </p>
        </div>
      )}
    </div>
  );
}
