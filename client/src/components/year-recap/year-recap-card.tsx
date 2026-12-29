import { Rewind, X } from "lucide-react";
import { useTranslation } from "@/lib/i18n";
import { track } from "@/lib/track";
import { HUES, Tape } from "./art";
import { dayAndMonth } from "./model";
import "./year-recap.css";

/** The X goes with its card: whoever is on the keyboard carries on at the next thing in the list. */
function focusAfter(card: Element) {
  const stops = [...(card.closest("aside")?.querySelectorAll<HTMLElement>("button, input") ?? [])];
  const next =
    stops.find((one) => card.compareDocumentPosition(one) & Node.DOCUMENT_POSITION_FOLLOWING && !card.contains(one)) ??
    stops[0];
  next?.focus({ preventScroll: true });
}

/** The tape has arrived: the card on top of Conversas. In the Retrospectiva's own colours, whatever look the app wears. */
export function YearRecapCard({
  name,
  year,
  lastDay,
  running,
  onOpen,
  onHide,
}: {
  name: string;
  year: number;
  lastDay: string;
  running: boolean;
  onOpen: () => void;
  onHide: () => void;
}) {
  const { t, locale } = useTranslation();
  return (
    <section className="yr-entry" aria-labelledby="year-recap-entry">
      <div aria-hidden="true" className="yr-entry-stripes">
        {HUES.map((hue) => (
          <span key={hue} style={{ background: hue }} />
        ))}
      </div>
      <div className="yr-entry-body">
        <div className="yr-entry-tape">
          <Tape name={name} year={year} wound={0.2} />
        </div>
        <div className="yr-entry-words">
          <h3 id="year-recap-entry">
            {t(running ? "yearRecap.entry.titleRunning" : "yearRecap.entry.title", { year })}
          </h3>
          <p>
            {running
              ? t("yearRecap.entry.bodyRunning")
              : t("yearRecap.entry.body", { day: dayAndMonth(lastDay, locale) })}
          </p>
        </div>
        <button
          type="button"
          className="yr-button yr-button-main"
          onClick={() => {
            track("year_recap_open", { via: "card" });
            onOpen();
          }}
        >
          <Rewind aria-hidden="true" fill="currentColor" />
          {t("yearRecap.opening.action")}
        </button>
      </div>
      <button
        type="button"
        className="yr-entry-hide"
        aria-label={t("yearRecap.entry.hide")}
        onClick={(event) => {
          focusAfter(event.currentTarget.closest("section")!);
          onHide();
        }}
      >
        <X aria-hidden="true" />
      </button>
    </section>
  );
}
