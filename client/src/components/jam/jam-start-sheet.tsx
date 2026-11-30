import { JAM_ARTIST_MAX, JAM_TITLE_MAX, type JamInstrument, type JamJoinMode } from "@pqp/shared";
import { Check } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { RadioGroup } from "@/components/ui/radio-group";
import { useMediaQuery } from "@/components/ui/use-media-query";
import type { NewSongDraft } from "@/hooks/use-jam-studio";
import { useTranslation, type MessageKey, type MessageVars } from "@/lib/i18n";
import { JAM_INSTRUMENT_LOOK, JAM_INSTRUMENT_ORDER } from "@/lib/jam-instruments";
import { newJamNonce } from "@/lib/jam-nonce";
import { isolate } from "@/lib/bidi";
import { jamArtistCheck, jamTitleCheck } from "@/lib/jam-text";
import { cn } from "@/lib/utils";

/**
 * Starting a song: one small sheet, then the studio. Nothing here is required:
 * the title comes filled in (the person's name on it, selected, so typing
 * replaces it), the song is an original, and it is open to anybody, which is
 * the point of a jam. The artist and "who may join" are one tap away behind
 * "Mudar", and the line above that tap says what the default is. A first
 * visitor with no song in mind presses one button.
 */

/** The default name of a song, as long as the server's own rule would take it. */
export function defaultJamTitle(
  name: string | null | undefined,
  t: (key: MessageKey, vars?: MessageVars) => string,
): string {
  // The name goes through the server's own rule first: one that draws nothing (zero-width spaces) must not
  // leave a title that is only "'s jam".
  const own = jamTitleCheck([...(name ?? "")].slice(0, 40).join(""));
  if (own.ok) {
    const candidate = t("jam.start.defaultTitle", { name: own.title });
    if (jamTitleCheck(candidate).ok) {
      return candidate;
    }
  }
  return t("jam.start.defaultTitleBare");
}

/**
 * The default title, made different from the person's own songs already in this channel. Three songs
 * started in nine minutes all came out as "Jam de {nome}" and could not be told apart in the list, so
 * the second is "Jam de {nome} 2", the third "... 3". Compared the way a person reads titles
 * (case and spaces aside). Only the pre-filled default goes through this: what somebody types is theirs.
 */
export function uniqueJamTitle(base: string, taken: readonly string[]): string {
  const norm = (value: string) => value.replace(/\s+/g, " ").trim().toLocaleLowerCase();
  const used = new Set(taken.map(norm));
  if (!used.has(norm(base))) {
    return base;
  }
  for (let n = 2; n < 1000; n += 1) {
    const candidate = `${base} ${n}`;
    if (!used.has(norm(candidate))) {
      return jamTitleCheck(candidate).ok ? candidate : base;
    }
  }
  return base;
}

export interface JamStartResult {
  draft: NewSongDraft;
  /** What the author records first. */
  instrument: JamInstrument;
}

export function JamStartSheet({
  open,
  onClose,
  onStart,
  standalone = false,
  viewerName = null,
  ownTitles = [],
  continueSong = null,
  onContinue,
}: {
  /** Titles of this person's own songs in this channel, so the pre-filled one is not a copy of one of them. */
  ownTitles?: readonly string[];
  /**
   * A song this person started here that has only their own part on it. The sheet is for a NEW song, and
   * four of them in 17 minutes were somebody trying to add to the first: one quiet line above the title
   * goes straight to that song's studio. Never in the way: the sheet below is untouched.
   */
  continueSong?: { id: string; title: string } | null;
  onContinue?: (songId: string) => void;
  /** A public jam with no server: it says so, and "anybody" is anybody. */
  standalone?: boolean;
  /** Whose name goes on the default title. */
  viewerName?: string | null;
  open: boolean;
  onClose: () => void;
  onStart: (result: JamStartResult) => void;
}) {
  const { t } = useTranslation();
  const formId = useId();
  const [title, setTitle] = useState("");
  const [artist, setArtist] = useState("");
  const [joinMode, setJoinMode] = useState<JamJoinMode>("open");
  const [wanted, setWanted] = useState<JamInstrument[]>([]);
  const [touched, setTouched] = useState(false);
  /** The artist and "who may join" stay folded away until somebody asks. */
  const [moreOpen, setMoreOpen] = useState(false);
  // A touch screen's keyboard would cover the sheet before it is read; the Dialog settles focus on the panel instead.
  const fine = useMediaQuery("(any-pointer: fine)", true);
  const nameRef = useRef(viewerName);
  nameRef.current = viewerName;
  const ownTitlesRef = useRef(ownTitles);
  ownTitlesRef.current = ownTitles;
  const titleRef = useRef<HTMLInputElement>(null);
  /** The default title was just put in the field: select it, so typing replaces it. */
  const selectNext = useRef(false);

  // The sheet stays mounted between songs: every time it opens it is a fresh
  // sheet for a new song, not the last song's answers.
  useEffect(() => {
    if (open) {
      setTitle(uniqueJamTitle(defaultJamTitle(nameRef.current, t), ownTitlesRef.current));
      setArtist("");
      setJoinMode("open");
      setWanted([]);
      setTouched(false);
      setMoreOpen(false);
      selectNext.current = fine;
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps -- a fresh sheet per opening; the name and language are read at that moment

  useEffect(() => {
    if (open && selectNext.current && title !== "") {
      selectNext.current = false;
      titleRef.current?.select();
    }
  }, [open, title]);

  // The server's own rule (`jam-text.ts`): bidi controls out, one line, and something to read. A
  // title of only zero-width spaces is "invisible", told apart from an empty one, and never reaches
  // the studio: the take would be recorded for a song the server then refuses.
  const titleCheck = jamTitleCheck(title);
  const artistCheck = jamArtistCheck(artist.replace(/\s+/g, " ").trim());
  const cleanTitle = titleCheck.ok ? titleCheck.title : "";
  const titleMissing = !titleCheck.ok;
  const titleMessage = !titleCheck.ok && titleCheck.problem === "invisible" ? t("jam.start.titleInvisible") : t("jam.start.needTitle");
  const artistInvalid = !artistCheck.ok;
  // Empty waits for a press of Start; text that draws nothing is said as soon as it is typed.
  const showTitleError = titleMissing && (touched || (!titleCheck.ok && titleCheck.problem === "invisible"));
  const wantedMissing = joinMode === "wanted" && wanted.length === 0;
  const invalid = titleMissing || artistInvalid || wantedMissing;

  function submit() {
    setTouched(true);
    if (invalid || !titleCheck.ok || !artistCheck.ok) {
      return;
    }
    const cleanArtist = artistCheck.artist ?? "";
    // The author's own instrument: the first one they are not asking others
    // for, so a song looking for a voice starts as the guitar it has.
    const mine = JAM_INSTRUMENT_ORDER.find((one) => !wanted.includes(one)) ?? "guitar";
    onStart({
      draft: {
        title: cleanTitle,
        artist: cleanArtist === "" ? null : cleanArtist,
        joinMode,
        wantedInstruments: joinMode === "wanted" ? wanted : [],
        // One per draft: a retried create of THIS song lands on one song, and a
        // song started later from the same sheet is a different one.
        nonce: newJamNonce(),
      },
      instrument: joinMode === "wanted" ? mine : "guitar",
    });
  }

  return (
    <Dialog
      open={open}
      title={continueSong ? t("jam.start.titleNew") : t("jam.start.title")}
      size="sm"
      onClose={onClose}
      footer={
        <div className="flex w-full justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t("jam.start.cancel")}
          </Button>
          <Button type="submit" form={formId} data-jam-start-go="" className="gap-2">
            {t("jam.start.go")}
          </Button>
        </div>
      }
    >
      <DialogBody>
      {standalone && (
        <p data-jam-start-public="" className="mb-4 text-[13px] leading-snug text-text-secondary">
          {t("jam.public.start.note")}
        </p>
      )}
      <form
        id={formId}
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        {continueSong && onContinue && (
          <div
            data-jam-start-continue=""
            className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-[var(--radius-card)] bg-surface-2 px-3 py-2.5"
          >
            <p className="min-w-0 flex-1 basis-40 text-[13px] leading-snug text-text-secondary [overflow-wrap:anywhere] [text-wrap:pretty]">
              {t("jam.start.continueLine", { title: isolate([...continueSong.title].slice(0, 60).join("")) })}
            </p>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="shrink-0"
              data-jam-start-continue-go=""
              onClick={() => onContinue(continueSong.id)}
            >
              {t("jam.start.continueGo")}
            </Button>
          </div>
        )}
        <label className="flex flex-col gap-1.5 text-xs font-semibold text-text-secondary">
          {t("jam.start.songTitle")}
          <Input
            ref={titleRef}
            autoFocus={fine}
            value={title}
            maxLength={JAM_TITLE_MAX}
            onChange={(event) => setTitle(event.target.value)}
            placeholder={t("jam.start.songTitlePlaceholder")}
            aria-invalid={showTitleError ? true : undefined}
            aria-describedby={showTitleError ? `${formId}-title-error` : undefined}
            className={cn(showTitleError && "border-danger")}
            data-jam-start-title=""
          />
          {showTitleError && (
            <span id={`${formId}-title-error`} role="alert" className="text-xs font-normal text-danger">
              {titleMessage}
            </span>
          )}
          {title.length >= JAM_TITLE_MAX - 20 && (
            <span
              data-jam-title-count=""
              aria-live="polite"
              className={cn("self-end text-xs font-medium tabular-nums", title.length >= JAM_TITLE_MAX ? "text-danger" : "text-text-secondary")}
            >
              {title.length >= JAM_TITLE_MAX
                ? t("jam.start.titleMax", { max: JAM_TITLE_MAX })
                : t("jam.start.titleCount", { count: title.length, max: JAM_TITLE_MAX })}
            </span>
          )}
        </label>

        {!moreOpen && (
          <div className="flex items-start justify-between gap-3" data-jam-start-summary="">
            <p className="text-[13px] leading-snug text-text-secondary [text-wrap:pretty]">
              {standalone ? t("jam.public.start.summary") : t("jam.start.summary")}
            </p>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="shrink-0"
              aria-expanded={false}
              onClick={() => setMoreOpen(true)}
              data-jam-start-more=""
            >
              {t("jam.start.change")}
            </Button>
          </div>
        )}

        {moreOpen && (
        <>
        <label className="flex flex-col gap-1.5 text-xs font-semibold text-text-secondary">
          {t("jam.start.artist")}
          <Input
            value={artist}
            maxLength={JAM_ARTIST_MAX}
            onChange={(event) => setArtist(event.target.value)}
            placeholder={t("jam.start.artistPlaceholder")}
            aria-invalid={artistInvalid ? true : undefined}
            aria-describedby={artistInvalid ? `${formId}-artist-error` : undefined}
            className={cn(artistInvalid && "border-danger")}
          />
          {artistInvalid && (
            <span id={`${formId}-artist-error`} role="alert" className="text-xs font-normal text-danger">
              {t("jam.start.artistInvisible")}
            </span>
          )}
        </label>

        <div className="flex flex-col gap-2">
          <span className="text-xs font-semibold text-text-secondary">{t("jam.start.who")}</span>
          <RadioGroup<JamJoinMode>
            label={t("jam.start.who")}
            variant="list"
            value={joinMode}
            onValueChange={(next) => {
              setJoinMode(next);
              setTouched(false);
            }}
            options={[
              { value: "open", label: t("jam.start.open"), description: standalone ? t("jam.public.start.openHint") : t("jam.start.openHint") },
              { value: "wanted", label: t("jam.start.wanted"), description: t("jam.start.wantedHint") },
              { value: "closed", label: t("jam.start.closed"), description: t("jam.start.closedHint") },
            ]}
          />
        </div>

        {joinMode === "wanted" && (
          <div className="flex flex-col gap-2">
            <span className="text-xs font-semibold text-text-secondary">{t("jam.start.pickWanted")}</span>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("jam.start.pickWanted")}>
              {JAM_INSTRUMENT_ORDER.map((instrument) => {
                const look = JAM_INSTRUMENT_LOOK[instrument];
                const Icon = look.icon;
                const on = wanted.includes(instrument);
                return (
                  <button
                    key={instrument}
                    type="button"
                    aria-pressed={on}
                    onClick={() =>
                      setWanted((before) =>
                        before.includes(instrument)
                          ? before.filter((one) => one !== instrument)
                          : [...before, instrument],
                      )
                    }
                    className={cn(
                      "flex h-11 items-center gap-2 rounded-full px-4 text-sm font-bold outline-none transition-[background,color,transform,box-shadow] duration-[var(--duration-fast)] focus-visible:ring-2 focus-visible:ring-focus-ring active:scale-[0.96]",
                      // Chosen is unmistakable: the instrument's colour, a tick, and a ring in the text colour.
                      on
                        ? cn(look.fill, "ring-2 ring-text ring-offset-2 ring-offset-surface-1")
                        : "border border-dashed border-border-strong bg-transparent text-text-secondary hover:bg-surface-2 hover:text-text",
                    )}
                  >
                    {on ? <Check className="h-4 w-4" strokeWidth={3} aria-hidden /> : <Icon className="h-4 w-4" aria-hidden />}
                    {t(look.nameKey as MessageKey)}
                  </button>
                );
              })}
            </div>
            {touched && wantedMissing && (
              <span role="alert" className="text-xs text-danger">
                {t("jam.start.needWanted")}
              </span>
            )}
          </div>
        )}
        </>
        )}
      </form>
      </DialogBody>
    </Dialog>
  );
}
