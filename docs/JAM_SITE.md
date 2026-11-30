# The public jam site

`jam.pqp.gg`: songs anybody can listen to and watch with no account, and the
door into the app for everything that needs one. The contract and the server are
`packages/shared/src/jam-public.ts` and `docs/JAM_PUBLIC.md`; this page is the
website. It is dark until the runtime flag `jam_public` is turned on.

## Addresses and how they are served

| Address | Page |
|---|---|
| `jam.pqp.gg/` | the home |
| `jam.pqp.gg/m/<songId>` | a song |
| `<any host>/jam`, `/jam/m/<songId>` | the same two pages (pqp.gg, a Pages preview, localhost) |

It is **its own HTML entry**, not a route of the app: `client/jam-site/index.html`
and `src/jam-site/entry.tsx`, emitted as `dist/jam-site/index.html`. It loads no
Clerk, no router, no app shell, no socket, no service worker registration and no
analytics tag. A signed-out visitor downloads about 100 kB of JavaScript
gzipped (React, the site at about 22 kB, one shared chunk) and the app's CSS (66
kB gzipped, the cost of the shared tokens: a jam-only Tailwind entry is a
follow-up). The site draws its own eighteen icons (`src/jam-site/icons.tsx`)
instead of loading the app's whole icon chunk, and React sits in a chunk of its
own (`react-core` in `vite.config.ts`) so it is not dragged in with the icons.
The jam engine is
fetched when a song page opens (its JavaScript, not any audio) so the first play
press can unlock the audio inside the gesture (the home fetches it when idle).

The Pages middleware (`client/functions/_middleware.ts`, `handleJam`) is what maps
the addresses to the page, because `_redirects` cannot key on a hostname. It
fetches `/jam-site/` from the asset binding and writes the head
(`src/lib/jam-meta.ts`). The Vite dev and preview servers do the same rewrite
(`jamSiteRouting` in `vite.config.ts`), so `localhost:5173/jam` and
`jam.localhost:5173` behave like the real thing.

Verified with `wrangler pages dev` (4.149.0, the CI version) against a seeded API:
the host mount, `/jam`, a song's head, `noindex`, HEAD, and an unrelated page of
`jam.pqp.gg` passing through.

**Nothing else lives on the host.** A Pages project has one asset set, so
`jam.pqp.gg/download` used to answer with the whole app, indexable, a duplicate of
`pqp.gg/download`. The middleware now answers a 301 to the same path (and query)
on the main site for any path of a `jam.*` host that is not `/`, `/m/<id>` or a
static file (`/assets/`, `/icons/`, `/images/`, or a name with an extension: the
icon, the manifest, robots). `jamHostRedirect` in `src/lib/jam-meta.ts`, tested in
`src/lib/jam-host-redirect.test.ts`. `/jam` and `/jam/m/<id>` on every other host
are unchanged.

**Pictures the API points at.** A person's `avatarUrl` is `/api/avatars/<id>` for
an uploaded photo: root-relative, because the server does not know its own public
origin. `jam.pqp.gg` and `api.pqp.gg` are two origins and a production build has no
dev proxy, so the bare path resolved against the site, 404ed, and every face in the
mosaic was an initial. `api.ts` now resolves every root-relative address of a
payload (the people on a song, its parts and tracks, the origin's icon, the cover)
against `VITE_API_URL` (`resolveApiUrl`, tested in `api.test.ts`); an absolute URL
(a signed bucket address, a Clerk picture) passes through, and with no API base
(the API serves the page) nothing changes.

**Fonts.** The entry imports `fonts.css` (Gabarito for headlines, Instrument Sans,
Dela Gothic for the wordmark), so the faces are there; what the page lacked was
the early request. A browser asks for a face only once a rendered word needs it,
and here that is after HTML, script, catalogue and render, so the headline of the
"not open yet" page was drawn in the Arial-metric fallback first (`font-display:
swap`). `jam-site/index.html` now preloads the three Latin files, like the app's
`index.html`.

**Hostname step still owed (not done in the PR):** add `jam.pqp.gg` as a custom
domain on the Pages project `pqp` (DNS and the Pages dashboard). Until then the
site is reachable at `pqp.gg/jam`. Accepted as a known gap for launch
(2026-11-20), to follow up after: `docs/JAM_PUBLIC.md` §"Launch gaps accepted
(2026-11-20)".

## The flag

Everything hides behind `GET /api/public/jams/config`. Off, the routes render a
small "em breve" page, make no other data call, and say `noindex` (in the head
and, at the edge, `X-Robots-Tag`). The edge writes the head from the same API:
a song that is not public (a 404, or the 401 a switched-off flag answers) gets
the generic `noindex` card.

## What the pages draw

- **Home (Palco).** A featured song, a three-step "Como funciona" strip, tabs,
  cards. **A song has to EARN the featured slot** (`pickFeatured`,
  `lib/jam-featured.ts`, re-exported by `src/jam-site/featured.ts`; the app's own
  doors into public jams, the "A Jam abriu" card, Novidades, the directory strip,
  search and Cmd+K, pick their song with the same function). It used to be "the
  first song of Em alta", and on launch day the first rough upload by a stranger
  (one part, nine seconds, no cover) would have been the front page for everyone
  (launch screenshots, problem 2). Now a song is **eligible** only when it has a
  **cover**, at least **two parts from at least two different people**
  (`distinctPeople`: by handle, else by name and picture) and is not the
  viewer's own song from the last day (`FeaturedOptions.viewer`, matched by HANDLE
  only: the site knows a signed-in visitor just by a first name, which cannot tell
  two people apart, so it passes none, and the two-people minimum is what keeps a
  song nobody has joined off the front page; `exclude` takes ids for a caller that
  knows them). Hidden, removed and still-in-review songs
  never reach the payload (the server's one "public" rule), so there is nothing
  to check for them here. Among the eligible songs the old preference holds: an
  original (`artist` null) that takes a part (`joinMode` not `closed`), else any
  original, else a song that takes a part, else any. A closed original still
  beats an open cover (the cover is the rights risk), and its page says plainly
  that it takes no part. **Inside a preference class the tie goes to engagement,
  not recency**: `featuredScore` is plays plus five times the likes, halved for
  every 14 days since the song was published (`FEATURED_HALF_LIFE_DAYS`); a tie
  of scores is the page's own Em alta order. The public payload carries LIFETIME
  counters, not a windowed count, so "recent" is that decay; a true window needs
  the server to count plays per day (not built: it would be a new function over
  `jam_public_plays`, never an edit to the song summary). **Em alta is `top`
  (most liked, then newest) and the hero is always one of its first twelve
  (`FEATURED_WINDOW`)**, so the hero never contradicts the list under it.
  **When nothing earned it the home has no hero**: `pickFeatured` is `null`, the
  page leads with "Como funciona" at every width (`data-jam-lead="how"`) and the
  list, and the app's doors offer "Começar uma jam" instead of a song (they
  already treat a `null` featured song as "there is nothing to listen to yet").
  **An operator who wants to pin a song without a deploy has no cheap way
  today.** What exists is the dashboard's unpublish and review routes
  (`/api/admin/jam-public/*`, which take a weak song OFF the list). A pin would
  be a `featured_at` column on `jam_public_songs`, a dashboard route that sets it
  and one clause in the list query that sorts it first: a migration plus a
  service change in `jam-public.ts`, so it was described, not built. When the
  hero IS closed and other
  songs still want one, up to three of them (those asking for an instrument
  first, then open songs; a `wanted` song with nothing missing is left out, its
  listed instruments are not in the payload, `pickWantingParts`) sit under it as "Essas tão pedindo gente" (`wants.*`), with
  "Ver todas" opening Falta alguém, so a visitor always has something to record
  on; nothing extra when the hero takes a part or none does. **The strip**
  (`how-it-works.tsx`, `intro.*` in the catalogues) says "Ouve. Não precisa de
  conta." / "Grava a parte que falta, de fone, em cima da banda." / "Quem começou
  escolhe o que entra na mistura." with the site's own icons on instrument-hue
  chips; static, no request, and it is also on the empty home. It sits under the
  hero from `lg` up, and ABOVE it on a phone (the hero's play button is a screen
  down there, and a cold visitor should know what a jam is before it). The server sorts (`top`,
  `new`); `needs=` filters an instrument. **Em alta** is `top`, **Novas** is
  `new`, **Falta alguém** is `new` with the songs that ask for nobody dropped
  (and a row of instrument chips that become `needs=`), **Prontas** is `new`
  keeping the songs that ask for nobody. A filtered tab reads on until it has a
  dozen to show. Cursor paging by an observer at the end of the list, with a
  "Ver mais" button that does the same. A card's art is a small mosaic of the
  band: a square per part, the person alone on a neutral tile with the
  instrument's chip (no strip: a card is at rest), one dashed square per instrument still asked for, and one
  "+N" square (the number and the instruments behind it) for what did not fit.
  **The cover is not one of the squares**: it is a small thumbnail beside the
  title (the hero's "Em destaque" line, a card's title row), the way the song
  page has it, because a painting drawn as a tile read as a part somebody
  played. **A song with no cover has a generated one** (`SongCover` ->
  `JamGeneratedCover`, `lib/jam-generated-cover.tsx`): see "The cover a song
  has when nobody picked one" below. The play button on a card and the hero's
  "Ouvir na página da música" are LINKS to the song page: **opening a song never
  starts sound**, see "Playing". Nothing on the home downloads audio or video (pinned by
  `e2e/jam-site/jam-site.spec.ts`).
- **Song.** The mosaic is the page. One tile per public part: its video when the
  payload has one (`pickJamVideoUrl`, `canPlayType`, the same function the app
  uses; every video shows its first frame before the first press, a song of
  more than four parts loading only that frame per part), otherwise the person
  (their picture, or an initial) large on the ONE neutral tile ground with the
  instrument's chip, and, only while the song plays, a level strip under them
  that scrolls with the song clock from the track's `peaks` (none at rest). The
  look of a tile is the app's too (`lib/jam-tile-look.ts`,
  `lib/jam-tile-parts.tsx`: the neutral `--color-tile`, a `--color-tile-*-ink`
  per instrument, `other` a violet). The dashed tile
  takes the smallest cell, never a larger one than a recorded part. A dashed tile when `needs` is not
  empty. Layouts for 1 to 9+ tiles, wide and upright (`src/jam-site/mosaic.ts`,
  pure and tested). Tap a tile to hear only that part, large, the band small
  beside it; Escape or the pill's x goes back. One play button, time, a seek
  slider, like, share (Web Share API, else a card with copy, WhatsApp, X and Telegram), the record button
  named for the missing instrument (the bar sits above the mosaic, so play, share and record are all on
  the first screen of a phone), "Quem tocou o quê" lanes (a part's report is
  in its lane's small "more" menu, reachable by keyboard: Enter or the down arrow
  opens it, Escape closes it and gives the focus back; no flag on every row),
  where it was born, report.
- **Scrubbing and listening, the same as the app.** The seek bar is `JamSeekBar` (`lib/jam-seek-surface.tsx`, the
  component the app's song and studio use too: a `role="slider"`, arrows seek 5 s, Home and End, drag or tap with a
  44 px tall hit area), and every lane's waveform is a `JamSeekSurface`: tap or drag to seek, the playhead and the
  clock follow, the sound is held while a finger or pointer is down and plays on from the new spot when it was
  playing (`PublicPlayer.hold`). A touch that starts a vertical scroll over a lane seeks nothing (`touch-action:
  pan-y`, a touch seeks on lift or after a sideways move). Each lane has a mute button (a speaker, crossed out while
  muted) and an "S" (the same as pressing the tile: the spotlight), 44 px, in the listener's ear only: the first press
  of the device says "Só pra ti ouvir. Não muda a música." once (`lib/jam-listen-controls.tsx`). Muted and pushed-back
  lanes are dimmed through the one rule in `lib/jam-listen-mix.ts`. State is the page's: another song, a fresh player.
  This site sends no funnel steps (`scrubbed`, `track_muted`): the funnel is an authenticated call and a visitor has no
  token here.
- **A song that takes no part.** The public song carries `joinMode` (`open`,
  `wanted`, `closed`: the song's own value, `packages/shared/src/jam-public.ts`,
  filled by `mapPublicSong`), because `needs` is empty for `open` and `closed`
  alike and the page could not tell them apart: in user test round 1 (B2) people
  signed up to record on a closed song and met "Essa música tá fechada" in the
  app. A three-value field rather than `acceptsParts: boolean` because it is the
  song's real vocabulary (the app, both phones and the operator already speak
  it) and costs the same on the wire; the site derives `takesParts` (not
  `closed`). Additive: absent from an older server it reads `open`, which is
  what every client assumed, and an unknown value from a newer one reads `open`
  too. On a `closed` song the page draws no record button, no dashed tile and no
  "Como entra uma parte" block; in their place one calm line, "Essa música tá
  completa.", and "Começar a tua", which opens the "Começar uma jam" sheet
  (`song.closed.*`). `wanted` with nothing missing still takes a part of the
  listed instruments (the server's `addableInstruments`), so it keeps the
  button. Tested on a real Postgres in `server/src/api/jam-public-join-mode.test.ts`.
  The app, the phones and `docs/JAM_PUBLIC.md` can read the same field; none of
  them do yet. This is a `packages/shared` and `server` change: `restarts-api`.

## Playing

The same engine as the app (`lib/jam-session.ts`: `getJamEngine`,
`syncJamStems`, `unlockJamAudio`), through `src/jam-site/player.ts`. Stems are
placed by `offsetMs` / `trimStartMs` / `trimEndMs`; a video's file time is the
song's time minus its take's `offset` (`JamPlayer.attachVideo`). `syncJamStems`
now takes a `StemTrack` (the five numbers plus `inMix`) so a `PublicJamTrack`
goes through it; the in-app player is unchanged. Audio is fetched and decoded on
the first press, never on the page view. A play is noted (`POST .../play`) on
the first successful start.

**Opening a song never starts sound, and a play is counted only when the person
started it** (launch screenshots, problem 1). After pressing play on one song,
opening another (from the home, a new song's page, a channel song in the app)
started it at once and counted a play, but only after a first listen: the home's
play button carried a "start it" wish in `history.state`, and the page honoured
it only when the engine's code was already warm and the audio context already
unlocked, which is exactly the state after a first listen (a fresh load stayed
paused, so round 3 had called it "no autoplay"). The wish is gone. The home's
buttons are plain links (their label says "Abrir ...", their tooltip "Abre a
página da música"), the song page makes its player and waits, and the only
thing that starts a song is the page's own play button (or Space). A new player
also stops whatever an earlier song left running on the shared engine. Pinned
by `e2e/jam-site/jam-site.spec.ts` ("play song A, then open song B ...": B is
paused at 0:00 and its play count did not change, from the home's round button,
a title link, the hero's link and Back) and, in the app, `lib/jam-open-never-plays.test.ts`.

**A song with no cover** shows a generated one wherever a small cover shows:
see below.

**A sheet covers the player.** The account sheet (and every `Sheet`, through
`jam-site/cover.ts`) pauses the song under it, and uncovering starts nothing
(round 1 m9, still open in round 3). It uses the page's own player API
(`usePauseWhenCovered`), not the engine.

A song is a download of every stem before the first sound (the originals are
FLAC, about 54 MB for three minutes of five parts), so the wait is shown, not
hidden. Three small things, all client side, none of them shortens it (a
smaller copy per track is the real fix, planned for after the flip):

- **A skeleton on first paint.** `client/jam-site/index.html` carries static
  markup and a few rules inside `#root` (header bar, a heading bar, three card
  blocks, no text because the language is not known yet). React replaces it on
  its first commit. Its colours are the site's role tokens, so the stored light
  theme is not flashed dark, and the shimmer is a transform that is off under
  `prefers-reduced-motion`.
- **A busy play button.** While the stems load the button is `aria-busy` and
  named "Carregando" (`transport.loading`).
- **Download progress.** Opt-in: `JamPlayer.decode` / `loadStem` take an
  `onProgress`, and without one they read the body with `arrayBuffer()` exactly
  as the studio does. With one, `lib/jam/fetch-progress.ts` reads `res.body` and
  reports bytes against `Content-Length` (dropped when the response has a
  `Content-Encoding`, because the two would be different units).
  `syncJamStems(engine, tracks, onStatus, onProgress)` reports per stem and
  `jam-site/player.ts` sums them into `PlayerState.bytes`; a stem that has not
  started yet is estimated at the mean of the others, and the label then reads
  "12 de ~54 MB". The transport shows a ring round the button and that label in
  place of the clock until the stems are ready. The public track has no byte
  size (`audioBytes` exists only on the in-app track), so nothing is known before
  the first response.

## Signed-out actions and the intent hand-over

Listening and watching need no account. Like, report (the contract requires one),
record and "Começar uma jam" open one sheet (`auth-sheet.tsx`) that says why and
continues to `/app` with an intent (`src/lib/jam-intent.ts`):

| Intent | URL | Meaning |
|---|---|---|
| record | `/app?jam=<songId>&record=1[&instrument=bass]` | record a part on this public jam |
| song | `/app?jam=<songId>` | take me to this jam |
| like | `/app?jam=<songId>&act=like` | like this jam once I am in |
| report | `/app?jam=<songId>&act=report[&track=<trackId>]` | report this jam, or the one part `track` names |
| copyright | `/app?jam=<songId>&act=report[&track=<trackId>]&reason=copyright` | the same report, and the dialog opens on "Copyright" (the site's "Problema de direitos autorais" item, on the song and in each part's menu) |
| new | `/app?jam=new` | let me start a jam |

The URL is the carrier because the hosted pages live on `jam.pqp.gg` and the app
on `pqp.gg` (two origins, so a `localStorage` stash is invisible across them).
`main.tsx` stashes it at boot (`rememberJamIntentFromLocation`, key
`pqp:pending-jam`, one hour, consumed on read) so it survives Clerk's redirect,
exactly like `?add=` and `?join=`.

**What the app does.** At `bootstrapReady`, `App.tsx` (the block marked "A public
jam somebody came from") takes the intent and calls `openPublicJam`
(`lib/jam-public-nav.ts`); `JamPublicHost` navigates to `/app/jam/<songId>` (or
`/app/jam/new`) and `JamPublicView` acts on it: `record` opens the studio on
`instrument` when `viewer.addableInstruments` allows it (else the first addable
one), `act: "like"` likes once before the view paints, `act: "report"` opens the
report dialog for the song or the one part, `new` opens the start sheet and the
studio, and the take creates a standalone public jam. The intent is dropped after
it is acted on, and `JAM_INTENT_PARAMS` are stripped from the address. The
public page loads no auth, but it is told whether the browser is signed in (next
section): a signed-in visitor never meets the sheet, and every action above goes
straight to `/app`, where the intent is acted on at once. `jamReturnPath` and the site's `?from=app` notice are no
longer used by the app and are kept for an older build still in a tab.
`docs/JAM_PUBLIC.md` section "In the app" says what the view is made of.


## When the flag is off, and the 60 seconds

`GET /api/public/jams/config` is cached for 60 seconds on purpose (a crowd does not
each ask the database). So a tab left on "A jam ainda não abriu" used to stay there
after the flag went on. `useJamConfig` (`jam-site/use-jam-data.ts`) now asks again
while the answer is "off" or an error: when the tab gets focus or comes back into
view (`fetchJamConfig(..., { fresh: true })` skips the browser's own copy) and every
`CONFIG_RECHECK_MS` (65 s, a little past the cache) while it is visible. A re-check
is silent and never runs while the site is on: the home does not turn into the
holding page under somebody who is listening. Pinned in `e2e/jam-site`.

## The cover a song has when nobody picked one

A coverless song used to show whatever each surface improvised (a flat yellow
bar in the share card, a letter, a note icon), which reads as a glitch, and on
launch day most songs have no cover. `lib/jam-generated-cover.tsx` is the one
picture now: **deterministic from the song id** (FNV-1a into mulberry32, with our
own shuffle: an engine's `sort(() => random)` orders differently in Safari and
Chrome), a ground in one instrument's colour and three flat shapes (circle, half,
square, bar, quarter) in the other instruments' colours, all `--color-inst-*`
role tokens, **flat and opaque** (no gradient, no opacity, no blur). A song with
one instrument has no other colour to use, so its shapes are `--color-on-inst`.
It carries the band: the colours are the instruments of the song's parts. Used by
the site's `SongCover` (hero, card title row, song page) and in the app by the
chat link card, the share card ("Chama a galera") and its picker, "Tuas
músicas" and the quick switcher. The wall's tile and the song panel keep the
art they have always had for a coverless song (the band's gradient and faces);
the Novidades shelf keeps its part squares, which also say what is still asked.

**The unfurl image does not use it, on purpose.** A link preview is a PNG that
WhatsApp, X, Discord and Slack fetch and none of them draws an SVG, and the
cover route (`/api/public/jams/<id>/cover`) is a stable address for the
scanner-approved object, which a coverless song has none of (404, `no-store`,
byte for byte like every unknown id). A coverless song's `og:image` is therefore
the generic jam card (`/images/og-jam.png`, the band as a mosaic with one empty
dashed seat), as it was; `lib/jam-edge.test.ts` pins that
("uses the jam card, not the main pqp card, when there is no cover").

## Does the site know who is signed in?

**Short answer: it is told, it does not look.** The site loads no Clerk (decision
kept: about 100 kB, no auth SDK, nothing to refuse a signed-out reader), so it
cannot read a session. The app, which can, leaves a **hint** the site reads
(`lib/jam-signed-in.ts`, `jam-site/session.ts`). User test round 2 (N4) found a
person who had just signed up, and a member who followed "Ver todas no site",
both asked for an account again by a header that said "Entrar".

What the hint is: a boolean and the first word of the display name (at most 20
characters, control characters removed), to draw a header. **It grants nothing.**
No token, id, email or avatar address (those carry an id). Every call the site
hands over still lands in the app, which authorises it with the real session; a
wrong hint (a copied cookie, a sign-out in another browser) costs one click that
ends on the app's own sign-in. Three carriers, read in this order:

1. **A cookie `pqp_jam_in`**, scoped to `.pqp.gg` on the hosted instance (the one
   thing `jam.pqp.gg` and `pqp.gg` share: their `localStorage` is not), `Secure`,
   `SameSite=Lax`, thirty days, not `HttpOnly` (script reads it, nothing in it is
   secret). Host-only everywhere else.
2. **The app's `localStorage` copy** (`pqp:jam-signed-in`), which is the site's own
   on every same-origin mount (`/jam`, a Pages preview, localhost).
3. **`?signed=1` on a link from the app** (`jamSiteHomeUrl`: "Ver todas no site",
   closing a song). The site keeps it for the visit in `sessionStorage` and takes it
   off the address; it covers a browser that refuses the cookie. When the shared
   cookie was there on arrival and is gone later, the session ended on the other
   origin (its sign-out cannot reach this origin's `sessionStorage`), so the copy is
   dropped (`readVisitHint`). The same links
   carry `lang=<locale>` on the hosted instance so the site does not flip to the
   browser's language.

The app writes the hint whenever an account is ready (`App.tsx`, every boot renews
it) and removes it on sign-out (`SignOutButton`, `signInAgain`) and whenever Clerk
answers "nobody" (`ClerkAppGate`). Sent to every request to `pqp.gg` hosts, about
25 bytes, and not on cross-origin API fetches (no credentials).

What a signed-in visitor sees: their initial (a glyph when only the link's marker
arrived) and "Tuas músicas" where "Entrar" was (below 640 px a short word,
"Músicas", beside the initial, `nav.accountShort`; under 360 px, where it does not
fit beside the wordmark and "Começar", the note icon, named by the link's own
`aria-label`; the name is on the chip's title), linking to `/app?jam=mine`, which
opens **Tuas músicas** in the app (`docs/JAM_PUBLIC.md` §"Tuas músicas"; user test
round 3, N-3: the chip used to land on the chat home); every record, like, report
and start goes straight to the app, no sheet. A
signed-out visitor sees "Entrar" at every width (it was hidden below 640 px).

**Could the site read the Clerk session itself?** Clerk's documentation says that
with a root domain set on a production instance "Clerk's authentication will work
across all subdomains" and "user sessions will also be shared across the
subdomains" (clerk.com/docs, "Deploy to production"), and that the Frontend API
accepts cross-origin requests from any subdomain of the root domain unless a
subdomain allowlist is configured. So in principle yes: load `@clerk/clerk-js` on
`jam.pqp.gg` with the production publishable key. **Not verified**: nothing in this
repository or a local run can show it for `jam.pqp.gg` (the dev bypass is not
Clerk), and it costs the auth SDK on a public page. What it would need outside the
repo, none of it done: that the production instance's root domain is `pqp.gg` (the
Frontend API is `clerk.pqp.gg`, which suggests it is), `jam.pqp.gg` allowed if a
subdomain allowlist is set in the Clerk dashboard, and `https://jam.pqp.gg` in
`CLERK_AUTHORIZED_PARTIES` only if the site ever called an authenticated route
(it does not). The cookie hint needs none of those.

**While the app loads for a visitor from the site** (`JamHoldingScreen`): Jam's
surface and word mark, the song's cover and title once the public route answers,
"Abrindo a jam…". It stands in for the chat skeleton ("Carregando comunidades…")
while the bootstrap runs and for Clerk's "Entrando…", and sits behind the age
gate and the name step in a quiet form. **There is no "Voltar pra jam" strip
any more** (round 3, N-4). It lived on the app's home only, and a visitor from the
site never lands there: closing their song leaves for the site, and the account
chip opens "Tuas músicas", which has "Ver no site" and a back arrow that leaves for
the site too (`leavesToJamSite` with the handover target `mine`). Three rounds of
testers, nobody saw it, so it went rather than stay a surface nobody can reach.
The handover record stays: the first run and the leave-on-close read it.

## Your Jam on the site (`jam_site_inbox`)

The way back. An independent two-friends test (2026-11-29) found the first take and
the link fast and clear and **the return broken**: the starter was not told on the
site that a friend sent a part; "Entrar", "Músicas" and "Ver a música" landed in the
chat app (Amigos, "Três coisas e aqui já funciona", a server rail, "Baixa o app");
and the friend learned their part was accepted only inside the app. This is the fix,
behind the global runtime flag `jam_site_inbox` (default off, needs `jam_public`;
`docs/FEATURE_FLAGS.md`). Off, every surface below is today's.

**What a signed-in person sees on the site.**

| Where | What | Code |
|---|---|---|
| Header chip | the initial with a count (parts waiting on their songs, plus answers to their parts not seen yet); opens the site's own "Tuas músicas" | `shell.tsx` `AccountLink`, `inbox.ts` `badgeCount` |
| Top of the home | one plain line, "Bruna mandou uma parte de voz pra "Fim de tarde". Ouvir", or "Rafael aceitou tua parte de baixo em "Fim de tarde"" (and the plain "não entrou desta vez") | `inbox-ui.tsx`, `inbox.ts` `pickLine` |
| "Tuas músicas" (`/?mine=1`, `/jam?mine=1`) | waiting for their answer, the songs they started, the parts they sent, each with its state in words ("Esperando Caio", "Entrou na música", "Não entrou desta vez") | `mine.tsx` |
| A song page | for its starter, "N partes esperando tua resposta" with the way to answer; for a sender, where their part stands | `SongInboxNotice` |

**Why the site can know (the security shape).** The site loads no auth and the account
lives on the app's origin. So the app, which is signed in, hands the site a **scoped,
read-only token**: `POST /api/jam-site/session` (the account, Bearer, 404 while off)
mints `jst1.<payload>.<hmac>`, seven days at most, renewed on every boot, written
next to the signed-in hint (`pqp_jam_tok` on `.pqp.gg`, `localStorage` on a same-origin
mount, removed on sign-out with the hint, `lib/jam-signed-in.ts`). The site sends it as
the Bearer of exactly one route, `GET /api/jam-site/inbox`, which is answered **before
the Bearer resolution** (like the public routes; pitfall 8 and 16: a Clerk token never
reaches it, and this token never reaches a route that resolves a session). It lists
song titles, first names, states and cover addresses: no media, no ids of people, no
write, nothing else accepts the token. The key is derived from `CLERK_SECRET_KEY`
(`pqp-jam-site-inbox`) so the playlist tokens and this one cannot verify as each other.
A token is revocable: it carries the account's generation (`users.jam_site_token_epoch`) and the
read answers only while it is current. **Sign-out** (from the site or from the app), an operator's
**block** of the publisher and the start of an **account deletion** bump it, and the read also refuses
a deleting or blocked account whatever the generation says, so a bump missed on some path is still a
refusal. It lives seven days rather than one on purpose: the person it is for comes back DAYS later to
a friend's part, and a shorter life would take the badge from exactly them; the app renews it on every
boot. It is a bearer secret in a cookie a script on any `*.pqp.gg` host can read, and the cookie is
script-readable **because the site's script must send it as a Bearer to `api.pqp.gg`**; an `HttpOnly`
cookie would need the API to read it from a credentialed cross-origin request, a wider door than the
one read it buys. So it is scoped as tightly as that allows: `Domain=.pqp.gg` (the one thing the two
origins share), `Secure`, `SameSite=Strict`, seven days at most; what it can read is what the page
itself draws.

**"Sair".** The account chip is an account menu while the flag is on ("Tuas músicas", "Sair"), and
jam mode has the same two exits in the song's own "more" menu, with "Abrir o pqp" (the only door
from jam mode into the app, in no strip and no card). From the site, "Sair" ends the account's tokens
with the one in hand (`POST /api/jam-site/signout`, a request that outlives the page), clears
`pqp_jam_tok`, the hint cookie and every stored copy, and goes to the app's origin
(`/app?jamout=1`), which ends the tokens again with the session (`POST /api/jam-site/revoke`), signs
the account out of Clerk and lands on the site signed out. A person already signed out when it
arrives goes straight to the site.

**A jam-born person who types `pqp.gg/app` themselves gets the normal app.** That is intended: they
chose to go there, and jam mode is what a Jam link does, not what an account is. 401 on the site is "nothing", never an
error: no badge, no line, the chip goes back to the app's own "Tuas músicas".

**The choice (A): the site draws the list, the app draws the accept.** Two ways were on
the table: (1) bring "Tuas músicas" and the accept card to the site, or (2) render the
app's Jam views in a chrome-less "jam mode". Both are here, each where it is smaller and
safer. The read-only list (badge, line, "Tuas músicas") is a few KB of JSON and a screen
of plain markup, so the site draws it itself, in the site's look, with the site's
read-only token. The accept card is not: it needs the pending part's media (which is not
public), the lane audition ("Ouvir com a banda", the rest of the band playing) and a
**write** (Aceitar, Recusar, Desfazer). Bringing that to the site would mean a
write-capable credential on a subdomain and a second copy of the audition engine, so it
stays in the app, in **jam mode**, where the real session authorises the write and the
existing card is the only one.

**Jam mode** (`lib/jam-mode.ts`, `components/jam/jam-mode-app.tsx`). An account created
from the site must never be shown the chat app when a Jam link sends it through the app
origin. When the flag is on, the account is jam-born and a Jam link brought it here (the
visit's handover from the site is alive, or the address is already `/app/jam/...`),
`App` returns the Jam view and nothing else: no rail, no Amigos, no first-run checklist,
no corner cards, no "Baixa o app", no import. Closing a song, the back arrow and
"Tuas músicas" all leave for the site (`JamPublicHost`'s `siteOnly`; the way out waits a
moment for the token, `leaveForSite`, because a navigation aborts a request on its way).
While the Jam config is on its way the app holds with the Jam holding screen rather than
drawing the chat app, but only for somebody this browser already knows is jam-born (`pqp:jam-born`,
scoped to one account id): with the flag off, or for anybody else, nothing is ever held. Anybody else is on the app as before: a member of a server who opens
a public jam, and a jam-born account that opens `/app` with no Jam link. The age gate and
the jam path of the first run (`lib/onboarding.ts`, age only) are untouched.

**How an account is known to be jam-born.** There was no durable marker: `acquisition_ref`
is a free label (a clip's `ref=clip-ana` is a jam door too). Every link the site hands
to the app now ends with `site=jam` **while the flag is on** (`jamAttributionQuery`, switched on by
the site's config; with the flag off the links are exactly what they were); `acquisitionFromLocation`
reads it (that one value only) into the first-touch acquisition, which the app already
sends once after sign-up; `recordAcquisition` writes `users.jam_site_origin_at` (only with the flag on) in the same
guarded first-touch UPDATE (a timestamp, no default, a day-old account at most). It reaches
the client as `siteOrigin` on `GET /api/jam-public/config` (flag on only). For the seconds
before that read can say so, the browser keeps a marker scoped to ONE account id
(`pqp:jam-born`). With the flag on, "Entrar" on the site is a Jam link too
(`/app?jam=mine&ref=jam&site=jam`), so signing in lands on "Tuas músicas" and a jam-born
account goes straight back to the site.

**Notices.** The site shows them on its next load, from the same rows the app reads
(`jamPublicInboxFor`, `myPublicParts`, `listJamTakeNotices`), so site and app cannot
disagree. Parts waiting count for as long as they wait. Answers (`accepted`, `refused`)
count until seen, and "seen" is this browser's own memory (opening "Tuas músicas", or
closing the line): the token reads and never writes, so the app's own notice cards are
untouched. The page re-reads when the tab comes back into view and every 90 seconds while
visible. **Not in this change: email and push.** What they would take: the push exists
for the starter (`sendJamTakePush`, `jam_take_notices`), so "a part arrived" already
reaches a phone with a live token; for a person who has only ever been on the site that
is nobody (no device token), so it needs (a) an email address, which the Jam site never
asks for and Clerk holds, (b) a sender (`CLOUDFLARE_EMAIL` or similar, SPF/DKIM on
`pqp.gg`), (c) a per-person opt-in and an unsubscribe route, (d) the same batching as
`jam_take_notices` (one open item per song, at most one send per 30 minutes), and (e)
copy review. Web push on the site is a service worker the site deliberately does not
register. None of that was attempted.

**Verified with** two real accounts on a two-origin rig (a local TLS site that answers
`jam.pqp.gg` and `pqp.gg` over one CONNECT-only proxy, so the browser really holds two
origins and a shared `.pqp.gg` cookie), a fake microphone fed from a wav, phone then
desktop: Camila starts a song and copies the link, Diego sends a voice from it, Camila
opens the bare site and sees the badge and the line, hears the part with the band and
accepts in **three taps from the home** ("Ouvir", "Ouvir com a banda", "Aceitar"), and
Diego's bare site says "Camila aceitou tua parte de voz". At no step either of them
saw the chat app. **What localhost hides:** the real Cloudflare edge (Pages middleware,
the 60 s config cache in front of `inbox`), Clerk (the dev bypass has no Clerk redirect
round trip, so `site=jam` surviving a real sign-up redirect is covered by the stash's
unit tests and by the same stash the other intents use, not observed), the production
`Secure; Domain=.pqp.gg` cookie under Safari's tracking prevention and Brave (same-site,
so they should not matter; not observed), and the real CORS answer from `api.pqp.gg`
(the API's dev origin policy is looser).

## Where visitors came from (attribution)

**Decision D7: no third-party analytics on the site.** It has no tag, pixel or
beacon, and none is to be added. What it has is Cloudflare's own zone analytics
for `pqp.gg`, which reads the edge's logs and needs no code in the page, plus
`ref=jam` on every hand-over, which is how a signup is tied back to the site.

**What Cloudflare zone analytics can answer** (dashboard, zone `pqp.gg`,
filtered to the host `jam.pqp.gg`): requests and unique visitors over time,
countries, top paths (so which `/m/<songId>` pages are visited), top referrers,
and status codes. Counts of visits, and where they came from at the country and
referrer level.

**What it cannot answer**: signups (an account is made on `pqp.gg`, a different
host and a different page, after Clerk's redirect), who anybody is, whether a
visit became a recording, a like or a report, or which visits belong to the same
person. Unique visitors there is an approximation from the edge, not a person.

**How `ref=jam` closes the gap.** The site is one link away from the app, and the
account is where the question can be answered, so the link carries the answer:

- Every sign-up button on the site (the sheet in `auth-sheet.tsx`) and the plain
  links to the main site (sign in, the pqp wordmark in the footer, "Visit" on a
  song's origin) append `ref=<x>` and any `utm_source`, `utm_medium`,
  `utm_campaign` the site was opened with. When the site was opened with no `ref`
  the value is `ref=jam`. Nothing else in the address is forwarded (no `gclid`,
  no `fbclid`). Values are trimmed and cut at 100 characters.
- The site was probably opened on a page and the button is pages away, and it
  moves with `pushState`, so `entry.tsx` writes the arrival's `ref` / `utm_*`
  down at boot (`pqp:jam-attribution` on the site's own origin, first touch, 30
  days, `lib/jam-intent.ts`). A button reads that, else the current address,
  else `jam`.
- The app already has an acquisition mechanism, and this is a door into it, not
  a second one. At boot `main.tsx` stashes the campaign parameters on whatever
  URL it loaded with (`lib/acquisition.ts`), sends them once after the account
  exists, and the server keeps them as first touch on the new account
  (`services/acquisition.ts`, `users.acquisition_ref`, `acquisition_source`,
  `acquisition_medium`, `acquisition_campaign`). So `/app?jam=...&ref=jam` lands as
  `ref = jam`, and a clip's own link `jam.pqp.gg/m/<id>?ref=clip-ana` lands as
  `ref = clip-ana`. No new table, no new endpoint.
- Read it as signups by source from `GET /api/admin/acquisition` (the dashboard's
  acquisition card, grouped by `ref` and by `source / medium / campaign`), and
  retention by channel in the same service (`retentionBySource`). The landing
  recorded is `/app`, because that is the page the account first loaded; the
  `ref` is the signal.

**Shared links carry `ref=share`, and one builder makes every one of them.**
`jamPublicSongLink` (`src/lib/jam-share-link.ts`) is the only place the address of
a public song is built for a share or a copy: the app's "Chama a galera" moment
after a song is created or a part is sent, the song panel's share button and
menu entry, and the song page's Compartilhar on this site. It always answers the
song's PUBLIC page (`jam.pqp.gg/m/<id>` hosted, `<origin>/jam/m/<id>` on a
self-host or a preview), never an `/app/...` address a stranger cannot open, and
only a song that is `live` is offered it (`jamShareOffered`; a private channel
song is not). `jam-share-link.test.ts` reads the source tree and lists the few
files allowed to spell a jam address by hand. Where the person's browser has the
Web Share API (a phone) the share opens the system sheet with a prepared message
(`lib/jam-share-text.ts`: "Falta baixo nessa. Grava a tua parte:" from the song's
`needs`, an invitation to listen for a complete song, in pt-BR, English and
Spanish); anywhere else it is a card with the message, the link, a copy button and
WhatsApp, X and Telegram links. The app counts `jam_share_shown` and
`jam_share_tap` (`target`: native, copy, whatsapp, x, telegram) through
`lib/track.ts`, so they exist only on the hosted build; this site, which carries
no tag (D7), counts nothing and relies on `ref=share`. The share puts the
song's address on `<origin>/<path>?ref=share`, so the people who come in through a shared link
show up as their own row in the acquisition report. When the page was opened
with a `ref` already (a clip, a post, an earlier share) that one is kept: it is
who brought them. The arrival's `utm_*` are not copied onto the link. A visitor
who arrives on `/m/<id>?ref=share` and presses Gravar goes to
`/app?jam=<id>&record=1&instrument=...&ref=share` (the arrival's `ref` is
remembered first-touch like any other), which `lib/acquisition.ts` stores as
`users.acquisition_ref`. Tested in `jam-share-link.test.ts` and
`e2e/jam-site/jam-site.spec.ts`.

Zone analytics says how many people looked, the acquisition report says how many
of them signed up. Put a `?ref=` on every link you hand out for the site (a clip's
caption, a post) and each one shows up as its own row.

## Sharing and SEO

The edge (`handleJam`, `src/lib/jam-meta.ts`) writes the head of `/m/<id>`:
title, who played, "Falta baixo: grava a tua parte", canonical to
`https://jam.pqp.gg/m/<id>` whichever mount served the page, JSON-LD
`MusicRecording`. The language is chosen as for every public page
(`preferredLocale`: `?lang=`, then `Accept-Language`, Portuguese when a crawler
sends neither, Spanish for `es` and `es-*`).

**The page's language and the card's are two things.** The edge writes the
NEGOTIATED language, Spanish included, into `<meta name="pqp:locale">` and into
`<html lang>` (the shell ships `lang="en"`; `injectJamHead` rewrites it), because
the client trusts `pqp:locale` before `navigator.languages`
(`fromServedDocument`, `lib/locale.ts`, which is unchanged). Writing `en` there
for a Mexican browser, as it once did, rendered the whole site in English. The
CARD (title, description, `og:locale`, the picture and its alt) has no Spanish
catalogue, so for Spanish readers it stays English (`cardLocaleOf`): a Spanish
unfurl reads `en_US` and `og-jam-en.png`. Writing a Spanish card is a catalogue
and a third picture, and nothing else to change. Pinned by `lib/jam-edge.test.ts`
(es, pt-BR, en, no header, a junk header, a language the site lacks, `?lang=`
over the header, on the home and a song, on both mounts).

**The picture** is one of two, and never a signed URL:

- **A song with a public cover** (public, and its cover passed the image
  scanner: the song JSON's `coverUrl` is non-null) points `og:image` at
  `<api>/api/public/jams/<id>/cover`, a stable address that serves the CURRENT
  object from our origin (200 with type and length, `ETag`, ranges, 304, HEAD;
  the Baú cover's `serveCover`, `docs/COMMUNITY_HOME.md`). `public, max-age=300,
  s-maxage=300`: a song taken down keeps its cached picture at most five
  minutes. Unknown, malformed, private, unpublished, unscanned, rejected and
  cover-less ids are the same `404 no-store`, byte for byte, behind its own
  address bucket, and the route is not matched at all while `jam_public` is off.
  The signed URL in the JSON is for the page's own player; an unfurler that
  cached it would hold a dead link within the hour, which is why no tag carries
  it. The cover is a square, so the card is `summary`; no size is stated (the
  JSON does not carry one, and a wrong size is worse than none).
- **Everything else** (a song with no cover yet, which until the scanner has run
  is every song; the home; a page that is not public) gets the jam card,
  `/images/og-jam.png` (pt-BR) or `/images/og-jam-en.png`: 1200x630, the band as
  a mosaic in the six `--color-inst-*` fills with one empty dashed seat, "Toca
  junto." / "Play along.". `og:image:width/height/type/alt` are stated and the
  card is `summary_large_image`. It names no song, so a private or unknown page
  reveals nothing. Drawn by `client/scripts/og-image/jam-template.html`
  (`pnpm --filter @pqp/client og:image` re-renders it, with the fonts read from
  `src/assets/fonts`, no network).

Not verified against the real unfurlers (WhatsApp, X, Discord, Slack): there is
no way to run them from a laptop, so check a live link with each once `jam_public`
is on, and `curl -I` the cover address.
There is no sitemap entry: the sitemap generator is
static-only on purpose (`docs/HANDLES.md`), and a song list from the database is
the enumeration surface it refuses to be.

## Copy

Three small catalogues, `src/locales/jam-site/{en,pt-BR,es}.json`, with their own
i18next instance (`lib/i18n/jam-site.ts`) so the site does not carry the app's
500 kB English catalogue. `i18n:check` compares them like the main ones. pt-BR is
`tu`.

**Which language shows** is `detectLocale` (`lib/locale.ts`), the app's own rule,
not a second one: `?lang=`, then the saved choice (`localStorage` `pqp:locale`,
the key the app writes, so on the `/jam` mount the two agree), then the
`pqp:locale` the edge wrote, then `navigator.languages`, then English.

**The language switch** is in the footer (`LanguageSwitch` in `shell.tsx`,
`jam-site/language.ts`): three buttons, Português, English and Español, each
named in its own language and marked with `lang`, in a group labelled
`footer.language`, the current one `aria-pressed`, 44 px tall, no motion. A click
is the app's language picker: save the choice, reload the same path, query and
hash, with `?lang=` removed once the choice is stored (it would outrank the very
choice) and set when storage is blocked (so that load still honours the click).
It is not in the header: at 320 px the wordmark, "Começar" and the theme toggle
already fill it.

**What the hand-over carries.** A language the visitor ASKED for (a `?lang=` on
the address they arrived on, a saved choice, or a click on the switch) is added
as `lang=<locale>` to every link to the app (`mainHref`, the sign-up sheet's
button). The app already reads `?lang=` first, so its first screen speaks it; on
`jam.pqp.gg` the two origins do not share `localStorage`, so without it a
Português pick would be forgotten at the door. A language only implied by the
browser is not added: the app infers the same one from the same browser. The app
does not keep `?lang=` across the sign-up redirect; that is the app's, and
nothing was added there.

## Try it

1. `docker compose --profile storage up -d postgres minio minio-init`, a database
   of your own, the server with `DEV_AUTH_BYPASS=true JAM_CHANNELS=true
   JAM_PUBLIC=true COMMUNITIES_ENABLED=true JAM_PUBLIC_MIN_ACCOUNT_AGE_HOURS=0`
   and the `S3_*` of the MinIO.
2. `node tools/jam-site-seed/seed.mjs --api http://localhost:3001 --db <your db>
   --out /tmp/jam-seed`: sixteen songs, real synthetic audio and video, and the
   states the contract hides.
3. `pnpm dev`, open `http://localhost:5173/jam` or `http://jam.localhost:5173/`.

Tests: `src/jam-site/*.test.ts`, `src/lib/jam-intent.test.ts`,
`src/lib/jam-edge.test.ts`, and `pnpm --filter @pqp/client e2e:jam-site` (the API
mocked in the browser; with `JAM_SITE_API` and `JAM_SITE_IDS` it also checks the
hidden states against a seeded server).
