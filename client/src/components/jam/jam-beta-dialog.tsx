import type { JamBetaInstrument } from "@pqp/shared";
import { useEffect, useId, useMemo, useState, type KeyboardEvent } from "react";
import { JamBetaStrip, type JamBetaFourthLane } from "@/components/jam/jam-beta-strip";
import { SettingsSelect } from "@/components/settings/kit/select";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody } from "@/components/ui/dialog";
import { useRovingRadio } from "@/components/ui/radio-group";
import { Skeleton } from "@/components/ui/skeleton";
import { useTranslation, type MessageKey } from "@/lib/i18n";
import {
  JAM_BETA_CHIP_ORDER,
  jamBetaAnswersComplete,
  firstPlayed,
  jamBetaRequestFor,
  laneInstrument,
  loadJamBeta,
  postJamBeta,
  prefilledServerId,
  rememberJamBetaEntry,
  toggleJamBetaInstrument,
  useJamBeta,
} from "@/lib/jam-beta";
import { JAM_INSTRUMENT_LOOK } from "@/lib/jam-instruments";
import { JAM_TILE_LOOK } from "@/lib/jam-tile-look";
import { cn } from "@/lib/utils";

/**
 * "Entra no beta da Jam": the popup behind the teaser card, the Ctrl/Cmd+K row
 * and the closed site's button (`docs/JAM_BETA.md`). Two questions, and the
 * answers are one row on the list (`POST /api/jam-beta`).
 *
 *  1. "O que tu toca?": chips, as many as apply, at least one. "Não toco,
 *     quero ouvir" is the opposite of every instrument, so it clears them and
 *     they clear it.
 *  2. "Quer a Jam num servidor teu?": only for somebody who owns or manages a
 *     server where Jam is not on yet (the server names them, `servers`), as a
 *     two-row list with the server select inline in the first. The open server
 *     is the select's starting value when it is one of them. Required when shown.
 *
 * The strip at the top is the how-to band with a dashed fourth lane that follows
 * question one: it takes the instrument tapped (its colour, its name), stays
 * dashed for "tu ouve primeiro", and when the answer is sent it turns solid
 * with a waveform drawn in (`jam.css`).
 *
 * Already on the list (a reopen from the Ctrl/Cmd+K row, a second device) is
 * the confirmation straight away: there is nothing left to ask.
 */

const CHIP_LABELS: Record<JamBetaInstrument, MessageKey> = {
  guitar: "jamBeta.instrument.guitar",
  bass: "jamBeta.instrument.bass",
  drums: "jamBeta.instrument.drums",
  vocals: "jamBeta.instrument.vocals",
  keys: "jamBeta.instrument.keys",
  other: "jamBeta.instrument.other",
  listen: "jamBeta.instrument.listen",
};

/** The lane's word for an instrument: its ordinary name, lower case ("baixo"), not the chip's longer one. */
const LANE_NAMES = {
  guitar: "jam.instrument.guitar",
  bass: "jam.instrument.bass",
  drums: "jam.instrument.drums",
  vocals: "jam.instrument.vocals",
  keys: "jam.instrument.keys",
  other: "jam.instrument.other",
} as const satisfies Record<string, MessageKey>;

const CHIP =
  "relative inline-flex h-9 items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors duration-[var(--duration-fast)] ease-[var(--ease-standard)] motion-reduce:transition-none sm:h-7 " +
  // 44px to a finger on a phone: the hit area reaches past the drawn pill, as the RadioGroup chips do.
  "max-sm:after:absolute max-sm:after:inset-x-0 max-sm:after:-inset-y-1 max-sm:after:content-[''] " +
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-ring-offset focus-visible:ring-focus-ring";

export function JamBetaDialog({
  open,
  onClose,
  openServerId,
  refTag,
}: {
  open: boolean;
  onClose: () => void;
  /** The server open behind the popup: the select starts on it when the person may ask for it. */
  openServerId: string | null;
  /** The short tag of the door that opened this (`jam-card`, `jam-teaser`, `jam-search`), sent with the row. */
  refTag: string | null;
}) {
  const { t, locale } = useTranslation();
  const ids = { q1: useId(), q2: useId(), server: useId() };
  const beta = useJamBeta(open);
  const [picked, setPicked] = useState<readonly JamBetaInstrument[]>([]);
  const [wantsServer, setWantsServer] = useState<boolean | null>(null);
  const [serverId, setServerId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const servers = beta.servers;
  const asksServer = servers.length > 0;

  // Fresh answers every time the popup opens; the server select starts on the open server.
  useEffect(() => {
    if (!open) {
      return;
    }
    setPicked([]);
    setWantsServer(null);
    // Cleared, so the next effect starts the select on THIS opening's server, not the last one's.
    setServerId(null);
    setBusy(false);
    setFailed(false);
  }, [open]);
  useEffect(() => {
    setServerId((current) =>
      current && servers.some((server) => server.id === current)
        ? current
        : prefilledServerId(servers, openServerId),
    );
  }, [servers, openServerId, open]);

  const answers = { instruments: picked, asksServer, wantsServer, serverId };
  const complete = jamBetaAnswersComplete(answers);
  const entry = beta.entry;
  const view: "loading" | "form" | "done" = !beta.loaded ? "loading" : entry ? "done" : "form";

  const lane = laneInstrument(picked);
  const lowered = (key: MessageKey) => t(key).toLocaleLowerCase(locale);
  const fourth: JamBetaFourthLane = useMemo(() => {
    if (view === "done" && entry) {
      const instrument = firstPlayed(entry.instruments);
      return {
        instrument,
        solid: instrument !== null,
        label: instrument ? lowered(LANE_NAMES[instrument]) : t("jamBeta.lane.listen"),
      };
    }
    if (picked.length === 1 && picked[0] === "listen") {
      return { instrument: null, label: t("jamBeta.lane.listen") };
    }
    if (lane) {
      return { instrument: lane, label: lowered(LANE_NAMES[lane]) };
    }
    return { instrument: null, label: t("jamTeaser.lane") };
    // `lowered` only reads `t` and the language, which `t` already follows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, entry, picked, lane, t]);

  async function submit() {
    if (busy || !complete) {
      return;
    }
    setBusy(true);
    setFailed(false);
    try {
      const sent = await postJamBeta(jamBetaRequestFor(answers, refTag));
      rememberJamBetaEntry(sent.entry);
    } catch (error) {
      setFailed(true);
      const code = (error as { status?: unknown } | null)?.status;
      if (code === 403 || code === 409 || code === 404) {
        // The list of servers I may ask for went out of date: read it again.
        void loadJamBeta({ force: true });
      }
    } finally {
      setBusy(false);
    }
  }

  const yesRadio = useRovingRadio(
    ["yes", "no"] as const,
    wantsServer === null ? "yes" : wantsServer ? "yes" : "no",
    (next) => setWantsServer(next === "yes"),
  );
  // Arrows move between the two rows; inside the select they belong to the select.
  const onRadioKey = (event: KeyboardEvent<HTMLElement>) => {
    if ((event.target as HTMLElement).getAttribute("role") !== "radio") {
      return;
    }
    yesRadio.onKeyDown(event);
  };

  const serverName = entry?.serverName ?? null;
  // The select takes the place of the name inside the sentence; the catalogue's own word order decides where.
  const [yesBefore = "", yesAfter = ""] = t("jamBeta.q2.yes", { server: "\u0000" }).split("\u0000");
  const single = servers.length === 1 ? servers[0]! : null;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="md"
      title={view === "done" ? t("jamBeta.done.title") : t("jamBeta.title")}
      headerKey={view}
      footer={
        view === "done" ? (
          <div className="flex w-full justify-end">
            <Button autoFocus onClick={onClose} data-jam-beta-done="" className="rounded-full px-6">
              {t("jamBeta.done.cta")}
            </Button>
          </div>
        ) : view === "form" ? (
          <div className="flex w-full justify-end">
            <Button
              disabled={!complete || busy}
              onClick={() => void submit()}
              data-jam-beta-submit=""
              className="rounded-full px-6"
            >
              {t("jamBeta.submit")}
            </Button>
          </div>
        ) : undefined
      }
    >
      <DialogBody className="flex flex-col gap-5" data-jam-beta-dialog={view}>
        <JamBetaStrip size="slim" fourth={fourth} />

        {view === "loading" && beta.failed && (
          <p role="alert" className="text-sm text-danger" data-jam-beta-error="">
            {t("jamBeta.error")}
          </p>
        )}
        {view === "loading" && !beta.failed && (
          <div className="flex flex-col gap-3" aria-hidden>
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-7 w-full" />
            <Skeleton className="h-7 w-2/3" />
          </div>
        )}

        {view === "done" && entry && (
          <p
            className="text-pretty text-sm leading-relaxed text-text-secondary"
            data-jam-beta-body={serverName ? "server" : "qg"}
            aria-live="polite"
          >
            {serverName ? t("jamBeta.done.bodyServer", { server: serverName }) : t("jamBeta.done.bodyQg")}
          </p>
        )}

        {view === "form" && (
          <>
            <p className="text-pretty text-sm leading-relaxed text-text-secondary">{t("jamBeta.lead")}</p>

            <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
              <legend className="p-0 text-sm font-semibold text-text" id={ids.q1}>
                {t("jamBeta.q1.label")}
              </legend>
              <p className="text-xs text-text-tertiary">{t("jamBeta.q1.hint")}</p>
              <div role="group" aria-labelledby={ids.q1} className="mt-1 flex flex-wrap gap-2">
                {JAM_BETA_CHIP_ORDER.map((id) => {
                  const on = picked.includes(id);
                  const Icon = id === "listen" ? null : JAM_INSTRUMENT_LOOK[id].icon;
                  const tile = id === "listen" ? null : JAM_TILE_LOOK[id];
                  return (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={on}
                      data-jam-beta-chip={id}
                      onClick={() => setPicked((current) => toggleJamBetaInstrument(current, id))}
                      className={cn(
                        CHIP,
                        on
                          ? "border-accent bg-accent-soft text-on-accent-soft"
                          : "border-border text-text-secondary hover:bg-surface-2 hover:text-text",
                      )}
                    >
                      {Icon && (
                        <Icon
                          aria-hidden
                          className={cn("h-3.5 w-3.5 shrink-0", tile?.ink)}
                          strokeWidth={2}
                        />
                      )}
                      <span>{t(CHIP_LABELS[id])}</span>
                    </button>
                  );
                })}
              </div>
            </fieldset>

            {asksServer && (
              <div className="flex flex-col gap-2" data-jam-beta-q2="">
                <p className="text-sm font-semibold text-text" id={ids.q2}>
                  {t("jamBeta.q2.label")}
                </p>
                <div
                  role="radiogroup"
                  aria-labelledby={ids.q2}
                  onKeyDown={onRadioKey}
                  className="divide-y divide-border overflow-hidden rounded-[var(--radius-card)] border border-border"
                >
                  <div className="flex min-h-12 items-center gap-3 px-3 py-2">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={wantsServer === true}
                      tabIndex={yesRadio.tabIndexFor("yes")}
                      data-jam-beta-q2-option="yes"
                      onClick={() => setWantsServer(true)}
                      className="flex min-h-9 shrink-0 items-center gap-3 rounded-[var(--radius-control)] text-left text-sm text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                    >
                      <RadioDot checked={wantsServer === true} />
                      <span className="whitespace-nowrap">
                        {single ? t("jamBeta.q2.yes", { server: single.name }) : yesBefore.trimEnd()}
                      </span>
                    </button>
                    {!single && (
                      <>
                        <SettingsSelect
                          id={ids.server}
                          aria-label={t("jamBeta.q2.serverLabel")}
                          data-jam-beta-server=""
                          value={serverId ?? ""}
                          onChange={(event) => {
                            setServerId(event.target.value);
                            // Choosing a server is saying yes to it.
                            setWantsServer(true);
                          }}
                          className="h-9 min-w-0 flex-1"
                        >
                          {servers.map((server) => (
                            <option key={server.id} value={server.id}>
                              {server.name}
                            </option>
                          ))}
                        </SettingsSelect>
                        {yesAfter.trim() !== "" && <span className="text-sm text-text">{yesAfter.trim()}</span>}
                      </>
                    )}
                  </div>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={wantsServer === false}
                    tabIndex={yesRadio.tabIndexFor("no")}
                    data-jam-beta-q2-option="no"
                    onClick={() => setWantsServer(false)}
                    className="flex min-h-12 w-full items-center gap-3 px-3 text-left text-sm text-text hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring"
                  >
                    <RadioDot checked={wantsServer === false} />
                    <span>{t("jamBeta.q2.no")}</span>
                  </button>
                </div>
              </div>
            )}

            {failed && (
              <p role="alert" className="text-sm text-danger" data-jam-beta-error="">
                {t("jamBeta.error")}
              </p>
            )}
          </>
        )}
      </DialogBody>
    </Dialog>
  );
}

function RadioDot({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex h-4 w-4 shrink-0 items-center justify-center rounded-full border",
        checked ? "border-accent" : "border-border-strong",
      )}
    >
      {checked ? <span className="h-2 w-2 rounded-full bg-accent" /> : null}
    </span>
  );
}
