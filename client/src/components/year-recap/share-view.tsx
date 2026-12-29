import type { YearRecap } from "@pqp/shared";
import { Check, Copy, Download, Share } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useMediaQuery } from "@/components/ui/use-media-query";
import { isIOSDevice } from "@/lib/downloads";
import { useTranslation } from "@/lib/i18n";
import { downloadImage } from "@/lib/image-actions";
import { track } from "@/lib/track";
import { GenreArt, HUES } from "./art";
import { cardStats, dayAndMonth, dayParts } from "./model";
import { CARD_HEIGHT, CARD_WIDTH, drawShareCard, type ShareCard } from "./share-card";
import { size, useNumbers, type RecapViewer } from "./slides";

/** What the card says, in the reader's language. The viewer's own name and no other. */
function useCard(recap: YearRecap, me: RecapViewer): ShareCard {
  const { t, locale, n, span } = useNumbers();
  return useMemo(() => {
    const stats = cardStats(recap);
    const since = (day: string | null) =>
      day && dayParts(day, locale).month;
    const notes = stats.map((stat) => since(stat.since));
    const agree = notes.every((note) => note === notes[0]);
    const counted = agree ? notes[0] : null;
    const { joinedOn } = recap.opening;
    const plain = stats.length === 0;
    return {
      title: t("yearRecap.title", { year: recap.year }),
      eyebrow: t("yearRecap.card.eyebrow", { name: me.displayName }),
      genre: t(`yearRecap.cover.${recap.genre.genre}`),
      stats: stats.map((stat, at) => ({
        value: stat.kind === "calls" || stat.kind === "screen" ? span(stat.value) : n(stat.value),
        label:
          stat.kind === "calls" || stat.kind === "screen"
            ? t(`yearRecap.card.${stat.kind}`)
            : t(`yearRecap.card.${stat.kind}`, { count: stat.value }),
        note: !agree && notes[at] ? t("yearRecap.card.since", { month: notes[at] }) : null,
      })),
      tagline: plain ? t(`yearRecap.tagline.${recap.genre.genre}`) : null,
      note:
        plain && joinedOn
          ? t("yearRecap.card.joined", { date: dayAndMonth(joinedOn, locale) })
          : counted
            ? t("yearRecap.card.counted", { month: counted })
            : null,
      address: me.handle ? `pqp.gg/@${me.handle}` : "pqp.gg",
    };
    // `n` and `span` follow `locale`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recap, me, t, locale]);
}

type Drawing =
  | { status: "drawing" }
  | { status: "failed" }
  | { status: "ready"; file: File; url: string };

function canShareFile(file: File): boolean {
  try {
    return typeof navigator.share === "function" && navigator.canShare?.({ files: [file] }) === true;
  } catch {
    return false;
  }
}

/**
 * The card, as the picture that will be sent and not a drawing of it, with
 * what this device can do with a picture: a phone's own share sheet, or on a
 * computer the clipboard and a file.
 */
export function ShareView({ recap, me }: { recap: YearRecap; me: RecapViewer }) {
  const { t } = useTranslation();
  const card = useCard(recap, me);
  const art = useRef<HTMLDivElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [drawing, setDrawing] = useState<Drawing>({ status: "drawing" });
  const [said, setSaid] = useState<"copied" | "failed" | null>(null);
  const touch = useMediaQuery("(pointer: coarse)", false);
  const actions = useRef<HTMLDivElement>(null);
  const asking = useRef(false);

  // The button that opened this went away with its slide.
  useLayoutEffect(() => {
    actions.current?.querySelector("button")?.focus({ preventScroll: true });
  }, []);

  // Drawn before anybody presses anything: a browser only opens the share
  // sheet, or the clipboard, while the tap that asked for it is still fresh.
  useEffect(() => {
    let gone = false;
    let url: string | null = null;
    setDrawing({ status: "drawing" });
    void (async () => {
      const blob = await drawShareCard(card, art.current!.querySelector("svg")!, HUES);
      if (gone) {
        return;
      }
      url = URL.createObjectURL(blob);
      setDrawing({
        status: "ready",
        file: new File([blob], `pqp-${recap.year}.png`, { type: "image/png" }),
        url,
      });
    })().catch(() => {
      if (!gone) {
        setDrawing({ status: "failed" });
      }
    });
    return () => {
      gone = true;
      if (url) {
        URL.revokeObjectURL(url);
      }
    };
  }, [card, recap.year, attempt]);

  useEffect(() => {
    if (!said) {
      return;
    }
    const timer = window.setTimeout(() => setSaid(null), 3000);
    return () => window.clearTimeout(timer);
  }, [said]);

  const ready = drawing.status === "ready" ? drawing : null;
  const share = async (file: File) => {
    // The sheet takes a moment to come up, and a second request while it does
    // is refused as an error.
    if (asking.current) {
      return;
    }
    asking.current = true;
    try {
      // The picture and nothing else: beside a text or a link, some apps
      // take those and drop the picture.
      await navigator.share({ files: [file] });
      track("year_recap_share", { via: "native", ok: true });
    } catch (error) {
      // Closing the sheet is an answer, not an error.
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        track("year_recap_share", { via: "native", ok: false });
        setSaid("failed");
      }
    } finally {
      asking.current = false;
    }
  };
  const copy = async (file: File) => {
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": file })]);
      track("year_recap_share", { via: "copy", ok: true });
      setSaid("copied");
    } catch {
      track("year_recap_share", { via: "copy", ok: false });
      setSaid("failed");
    }
  };
  const save = (url: string) => {
    track("year_recap_share", { via: "save" });
    void downloadImage(url, `pqp-${recap.year}.png`);
  };

  const native = touch && (ready === null || canShareFile(ready.file));
  const canCopy =
    !touch && typeof ClipboardItem !== "undefined" && typeof navigator.clipboard?.write === "function";
  // An iPhone saves from its own share sheet, straight to the photos.
  const canSave = !(native && isIOSDevice());

  return (
    <>
      <div ref={art} hidden>
        <GenreArt genre={recap.genre.genre} />
      </div>
      {drawing.status === "failed" ? (
        <>
          <div className="yr-gap" />
          <h2 className="yr-title" style={size(39)}>
            {t("yearRecap.share.broken")}
          </h2>
          <button
            type="button"
            className="yr-button yr-button-main"
            onClick={() => setAttempt((now) => now + 1)}
          >
            {t("yearRecap.retry")}
          </button>
        </>
      ) : (
        <>
          <div className="yr-share-picture">
            {!ready && <div className="yr-share-blank" />}
            {ready && (
              <img
                src={ready.url}
                width={CARD_WIDTH}
                height={CARD_HEIGHT}
                alt={[
                  card.eyebrow,
                  card.genre,
                  ...card.stats.map(({ value, label }) => `${value} ${label}`),
                  ...(card.tagline === null ? [] : [card.tagline, card.note]),
                ]
                  .filter(Boolean)
                  .map((line) => line!.replace(/\.$/, ""))
                  .join(". ")}
              />
            )}
          </div>
          <div ref={actions} className="yr-actions">
            {native && (
              <button
                type="button"
                className="yr-button yr-button-main"
                aria-disabled={!ready}
                onClick={() => ready && void share(ready.file)}
              >
                <Share aria-hidden="true" />
                {t("yearRecap.share.action")}
              </button>
            )}
            {canCopy && (
              <button
                type="button"
                className="yr-button yr-button-main"
                aria-disabled={!ready}
                onClick={() => ready && void copy(ready.file)}
              >
                {said === "copied" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                {t(said === "copied" ? "yearRecap.share.copied" : "yearRecap.share.copy")}
              </button>
            )}
            {canSave && (
              <button
                type="button"
                className={native || canCopy ? "yr-button" : "yr-button yr-button-main"}
                aria-disabled={!ready}
                onClick={() => ready && save(ready.url)}
              >
                <Download aria-hidden="true" />
                {t("yearRecap.share.save")}
              </button>
            )}
          </div>
        </>
      )}
      {/* An app's own browser: it may have no share sheet and drop the download. */}
      {touch && ready && !native && (
        <p className="yr-share-said">{t("yearRecap.share.hold")}</p>
      )}
      <p className={said === "failed" ? "yr-share-said" : "sr-only"} role="status">
        {said && t(`yearRecap.share.${said}`)}
      </p>
    </>
  );
}
