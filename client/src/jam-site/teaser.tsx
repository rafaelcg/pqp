import { useMemo } from "react";
import { jt } from "@/lib/i18n/jam-site";
import { jamBetaIntentHref } from "@/lib/jam-intent";
import { jamAttribution } from "./attribution";
import { go } from "./go";
import { useHead } from "./head";
import { CheckIcon } from "./icons";
import { INSTRUMENT_LOOK, type Instrument } from "./instruments";
import { withLanguage } from "./language";
import { mosaicLayout } from "./mosaic";
import { mainOrigin } from "./router";
import { useJamBetaListed } from "./session";
import { CONTAINER, ThemeToggle, Wordmark } from "./shell";
import { Badge, MosaicGrid, StillTile } from "./tiles";
import { button } from "./ui";
import { cn } from "./util";

/**
 * jam.pqp.gg while `jam_public` is off and the Jam beta list is open
 * (`jam_teaser`, `docs/JAM_BETA.md`): "A jam ainda não abriu" says what is not
 * there, this says what is missing and whose it is. The page is the product's own
 * sentence, "Falta a tua parte", under the product's own picture: the song's
 * mosaic with three people on it and a dashed fourth tile, in the colour and
 * the glyph of the instrument it asks for.
 *
 * It asks the API for nothing but the config the site already reads (so it
 * makes no audio or video request, like the page it replaces), and it carries no
 * auth, so the one button always hands over to the app:
 *  - a visitor the browser says is signed in goes to the app's popup;
 *  - everybody else goes through sign-up with the same intent in the address
 *    (`?intent=jam-beta&ref=jam-teaser`, or the tag the site was opened with),
 *    and the popup opens once onboarding is done.
 * Either way it is the one link, `jamBetaIntentHref`, and the app decides.
 *
 * "Tu tá na lista" is a hint the app writes when it knows (`useJamBetaListed`):
 * the button becomes a chip and the line under says what happens next.
 */

/** The invented song the mosaic shows: the same three people as the launch clip. */
const BAND: readonly { instrument: Instrument; name: string }[] = [
  { instrument: "keys", name: "Camila" },
  { instrument: "drums", name: "Rodrigo" },
  { instrument: "bass", name: "Thiago" },
];

function MissingGuitar() {
  const look = INSTRUMENT_LOOK.guitar;
  return (
    <div aria-hidden="true" data-jam-teaser-gap="" className="@container/tile absolute inset-0 grid place-items-center bg-surface-1">
      <span className={cn("pointer-events-none absolute inset-[7%] rounded-[var(--radius-card)] border-2 border-dashed", look.tile.dashed)} />
      <Badge instrument="guitar" className="h-10 w-10 @max-[9rem]/tile:h-8 @max-[9rem]/tile:w-8" />
    </div>
  );
}

function TeaserMosaic() {
  // Four tiles on a wide stage: a 2x2, one of them the slot.
  const layout = useMemo(() => mosaicLayout(4, 1.6), []);
  return (
    <div className="overflow-hidden rounded-[var(--radius-panel)]" aria-hidden="true" data-jam-teaser-mosaic="">
      <MosaicGrid layout={layout}>
        {[
          ...BAND.map((person) => (
            <StillTile key={person.name} instrument={person.instrument} name={person.name} avatarUrl={null} caption />
          )),
          <MissingGuitar key="gap" />,
        ]}
      </MosaicGrid>
    </div>
  );
}

export function TeaserPage() {
  useHead({ title: jt("soon.metaTitle"), description: jt("teaser.sub"), noindex: true });
  const listed = useJamBetaListed();

  const join = () => go(withLanguage(jamBetaIntentHref(mainOrigin(), jamAttribution())));

  return (
    <div className="flex min-h-dvh flex-col bg-surface-0 text-text" data-jam-soon="teaser">
      <div className={cn(CONTAINER, "flex h-16 items-center justify-between")}>
        <Wordmark />
        <ThemeToggle />
      </div>
      <main className="mx-auto flex w-full max-w-xl flex-1 flex-col px-5 pb-20 pt-4 sm:px-6 sm:pt-8">
        <TeaserMosaic />
        <p className="mt-8 text-sm font-semibold leading-5 text-accent" data-jam-teaser-kicker="">
          {jt("teaser.kicker")}
        </p>
        <h1 className="mt-2 font-display text-[clamp(2.25rem,9vw,3.5rem)] font-extrabold leading-[1.02] tracking-[-0.025em]">
          {jt("teaser.title")}
        </h1>
        <p className="mt-4 text-pretty text-lg leading-7 text-text-secondary">{jt("teaser.sub")}</p>
        <div className="mt-7 flex min-h-[52px] items-center">
          {listed ? (
            <span
              data-jam-teaser-listed=""
              className="inline-flex h-[52px] items-center gap-2 rounded-[var(--radius-pill)] bg-accent-soft px-6 text-base font-bold text-on-accent-soft"
            >
              <CheckIcon className="h-[18px] w-[18px]" aria-hidden />
              {jt("teaser.listed")}
            </span>
          ) : (
            <button type="button" onClick={join} data-jam-teaser-join="" className={button("primary", "lg")}>
              {jt("teaser.cta")}
            </button>
          )}
        </div>
        <p className="mt-4 text-pretty text-sm leading-5 text-text-tertiary" data-jam-teaser-note="">
          {listed ? jt("teaser.listedNote") : jt("teaser.note")}
        </p>
      </main>
    </div>
  );
}
