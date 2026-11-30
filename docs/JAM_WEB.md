# Jam, the web client

The screens on top of the audio engine (`docs/JAM_ENGINE.md`) and the server half
(`docs/JAM.md`). A `jam` channel is presented as an app: a row in the sidebar, a
wall of songs, an open song, and a studio.

Code: `client/src/components/jam/` (screens), `client/src/hooks/use-jam-*.ts`
(config, playback, studio, sidebar), `client/src/lib/jam-*.ts` (the rules, with no
React in them). The engine itself is `client/src/lib/jam/` and is not touched.

## Where it lives

| Piece | Where |
|---|---|
| Add a Jam | The Texto "+" menu, a category's "+" menu and, in the mixed list, an "Adicionar Jam" row beside "Criar categoria". Once per server, only for MANAGE_CHANNELS, only while `jam_channels` is on. One click, no name prompt: the channel is called `jam` (`handleCreateJam` in `App.tsx`) |
| The row | `ChannelRow` with a `jam` prop: the jam icon (a rounded square in the guitar colour, `JamRowIcon`), "N músicas" under the name, the unread bar and a screen-reader "música nova", on a card with a drifting wash in the instruments' colours (`components/jam/jam-row-art.tsx`, `jam-row.css`). Its face is one function of signals the client already holds (`jamRowMood` in `lib/jam-row-state.ts`: playing, news, empty, quiet; `lib/jam-now-playing.ts` follows the shared engine's transport, so no frame and no request). The wash carries the whole palette and always drifts, about 28 s a loop at rest and faster with attention (hover, then news, the open page, a song playing); news also plays a sheen three times and playing turns the icon into an equaliser. Transform and opacity only, stepped (about 12 compositor frames a second at rest), paused off screen and in a hidden tab, none of it under reduced motion, where the still picture keeps the colour. The classic list draws it in an "Apps" section; the mixed list draws it as an ordinary row |
| The pane | `JamPane`: the wall, the open song beside it (over it on a phone) and the studio over everything. `App` mounts it for `type === "jam"` and never mounts the chat there |
| Realtime | The seven jam frames are in `chatServerMessageSchema` and reach `lib/jam-store.ts` through `lib/jam-frames.ts`; `lib/jam-state.ts` applies each one by id, idempotently (the writer's own socket gets its own frame) |

The flag and storage come from `GET /api/jam/config?serverId=` (`hooks/use-jam-config.ts`).
Off hides every add button and says "paused"; reading is never gated. `uploads:
false` (no bucket) says so on the wall and in the song instead of failing after a
recording.

## The wall

Every song is the SAME card (`JamTile`): its picture on top, clean, and a footer of
its own under it that holds all the words (title, who is on it, what it needs) and
the one round play button. Nothing is ever drawn across the picture, so a cover
photo with big lettering of its own, a dark one, a pale one, a mosaic of faces and
the generated band all sit in the same card. The card is two buttons that are not
nested: a stretched one that opens the song (paused) and the round one that plays
it. The footer is a container: long labels switch to short ones on a narrow card
("Faltam bateria e voz", "Faltam 2", "+2"), so nothing is cut mid-word and the play
button never leaves the card, in pt-BR, English or Spanish.

The grid is `wallColumns(width)` columns (two on a phone, up to six on a big screen,
the content capped at 1720 px and centred). At most ONE card is featured (`planTiles`):
twice as wide, its picture a square twice the size and its footer, taller, carrying
the band's instrument dots too. It is the song with the most people and recordings
in it (what is IN a song, not when it was touched, so a one-take riff is never the
big tile while a six-person band is small), and only when the songs after it can
fill the cells beside it (a count the wall computes from its measured width), so the
grid never has a hole.

A card is drawn from the song SUMMARY alone (the preview fields of `docs/JAM.md`).
The picture is, first that applies: the cover photo the owner chose (a square, the
same frame the crop step shows); a mosaic of the first frames of the song's videos
(one to four, cropped from the top so a face survives; only a card with `hasVideo`
reads its detail, once it comes near the screen); or the band, one lane per
instrument in its colour with the loudest stem's `previewPeaks` running through it
(`BandArt`, lanes capped in height so a riff is one calm band, a dashed lane for each
of the `missingInstruments`). The open song's header draws the same picture
(`JamArtwork`), so the card and the panel tell one story, and opening a card morphs
its picture into the panel's cover (a View Transition where the browser has one).
A swapped cover keeps the old picture on screen until the new one has loaded. Filters
are Tudo, Falta alguém (everything somebody could still add to) and Prontas.

**Click to play.** A click (or Enter) on a card opens the song AND plays it; the
card's round button plays and pauses without changing anything else; a song that is
playing already is only opened. The click and the keypress are the gesture a browser
wants before it lets a page make sound, so they call `unlockJamAudio()`
(`lib/jam-session.ts`) in the very task of the gesture, not later from an effect. A
link or Back still opens a song and waits.

**Keyboard.** Opening a song puts focus in it (its title), and Escape closes it and
gives focus back to the card. Space belongs to the wall (`JamPane`) and plays or
pauses: the open song (playing or paused), else the card the keyboard is on, else
the first card. It leaves a field or a control that owns Space alone, except a card's
own button (which would open and play THAT card). The studio does the same.

**Tão te chamando.** Above the tiles, one card per instrument a `wanted` song is
still missing ("Falta voz em In Bloom"), in that instrument's colour. One click
opens the song behind and the studio over it on that instrument.

**First visit.** An empty Jam shows the how-to picture (three lanes slide in, one
playhead sweeps across all of them, a dashed "tua parte" lane), the one button and
three steps in words. The same picture heads the "Como funciona" sheet.

**Sections.** `JamWallSection` is `{ id, songs }`; the wall renders a list of them.
The public songs from jam.pqp.gg become a second section later. Nothing public is
built here.

**Unread.** Jam frames only reach a socket that joined the channel, so a closed Jam
learns of a new song by asking: when the channels load, on window focus and every
three minutes (`hooks/use-jam-sidebar.ts`). Opening the wall spends the dot
(`lib/jam-seen.ts`, per device).

## An address for a song

`/app/server/<serverId>/channel/<jamChannelId>/song/<songId>` (the forum's
`/post/<postId>` shape; `jamSongRoutePath` and `parseAppRoute` in
`client/src/lib/app-route.ts`). Opening a tile puts it in the address bar,
closing the panel puts the Jam's own address back, and a pasted link opens the
wall with that song open (read by id when it is not on the first page; a song
that does not exist says so). It survives a sign-up redirect like every `/app`
route.

**Wall, song and studio are history steps** (`lib/jam-history.ts`, `jam-pane.tsx`).
Opening a song from a tile pushes an entry (`{ jamStep: "song" }` in the router
state), opening the studio pushes another with the same path (`"studio"`), so the
browser's Back and the phone's go studio, song, wall instead of out of the app.
The flag in the state is what says "the entry below is the previous Jam step", and
it survives a reload, so closing a step in the app goes BACK when the flag is there
and rewrites the address (the forum's way) when it is not (a pasted link). Back from
a studio holding a recording or a take asks the studio's own "Descartar esse take?";
"keep" puts the entry back. A reload on a studio entry lands on the song. A new
song's studio entry becomes the song's when the take is posted.

**Unsent work.** A take that is recorded and not sent, or one going up, makes the
browser ask before a reload or a closed tab (`beforeunload`, in those two phases
only). A song is created before its first take is uploaded, so a closed page leaves
a song with no take; the server keeps it from everybody else (`docs/JAM.md`), the
author sees "Sem faixa ainda" with "Gravar o primeiro take" and "Apagar música", and
leaving the studio of a song it made, with nothing sent, deletes the empty song.

## A song in the conversation

The address above is also how a song travels. All client side; no frame, no route.

**Sending it.** "Mandar no chat" (a pill beside the title and the first row of the "..."
menu; not on a song with no take) opens `JamSharePicker`: the server's TEXT channels the
person may write in (`GET /api/servers/:id/forward-destinations`, the list "Encaminhar"
uses, filtered to `text`). One tap posts the song's address as a plain message over the
socket (`lib/jam-share-send.ts`: the composer's `message-create` frame, answered to that
socket by nonce, never queued). The row says "Mandada" or why not (slow mode, AutoMod,
rate limit).

**The card.** A message holding a song address on this instance (`lib/jam-share.ts`)
gets a `JamLinkCard` under it (`components/jam/jam-link-card.tsx`): one row of 72 px, a
picture, the title (the link that opens the song), who is on it, the instrument dots and
"Falta baixo" when a part is missing, and a round play button. Its data is the song
detail read (`lib/jam-share-card.ts`), so the server's authorization is the card's: a
viewer who may not open the Jam, a song that is gone, a song with no take and a server
whose `jam_channels` is off all get the ordinary link, never a card and never the title.
One card per message (a Baú card wins), and the pasted address is dropped from the text
while the card is there.

**Playing from the card.** Through the same single engine as the wall and the studio
(`lib/jam-chat-player.ts`): the card stops whatever the engine held, loads this song's
stems and plays. The sidebar row (`jamRowMood`: playing off the Jam's page too) and the
wall's tile show it playing; opening the song from the card hands it to the Jam, which plays it again from the top.
The engine is let go when the last card of that song leaves the screen, unless the Jam is
open by then.

**Finding it.** Ctrl/Cmd+K (`QuickSwitcher`): the Jam is an ordinary row among the
channels (its own glyph) and its songs come under "Músicas", asked of the server by title
and artist once two letters are typed (`hooks/use-jam-song-search.ts`).
Enter opens the song at its address. Specs: `e2e/jam-share.spec.ts`.

## The song

All in-mix tracks play through the one engine (`lib/jam-session.ts`, shared with
the studio so a take is placed against the backing on one clock). The panel is a
header (a cover, the title, the people), and **the band**, whose sticky
header holds play and pause right over the lanes: one lane per track as a clip on the song's ONE timeline,
a ruler to click to jump, and a playhead line in every lane.

**The stage is a mosaic of the band.** Every song with at least one in-mix recording
opens on one rectangle (`JamStage`) divided among ALL of its in-mix recordings, with a
video or without. `lib/jam-mosaic.ts` is the arithmetic, pure and unit-tested: an
INTEGER grid (so the tiles cover the stage exactly, no gap, no overlap) chosen from the
tile count and the stage's aspect, which is 16:9 on a panel 720 px or wider, 4:3 from 480
to 720 (the roughly 540 px side panel of a laptop) and square on a phone, capped at about
55vh. One tile is the whole stage; two are halves (stacked when the stage is taller than
wide); three are one big and two small (the big one left on a wide stage, on top on a tall
one) or three in a line, whichever puts every tile nearest a comfortable shape; four are
two by two; five and six are 3x2 (2x3 when tall); seven to nine are 3x3; past nine the
first eight and a "+N" tile. The 2 px gutter is the grid's CSS `gap`. When cells differ in
size, tiles with a video take the larger ones first, then a take with sound only, then the
"your part here" tile. The tiles stay in the document in the band's own order (the
lanes', and the keyboard's) and are only placed on the grid, because moving a `<video>`
in the document pauses it.

A tile is a button: it solos its track ("Só essa", `aria-pressed`, a ring and a badge on
the selected one) and pressing it again clears it; the song panel clears any other solo
first, so the tile is always "only this". A recording with a video shows it,
`object-fit: cover`, muted (the sound is the mix), on the engine's video follower
(`attachVideo`: the file's time is the song's time minus the take's offset). A recording
without one is a person on the ONE neutral tile ground: their picture (or their initial)
as the single focal element, the instrument's chip on it, and, ONLY WHILE THE SONG PLAYS,
a strip of the take's own level under them (`levelStrip`: the precomputed `peaks` around the
song clock, written straight to 29 bars when the peak under the clock changes, no analyser
node, no re-render; the whole take as a still picture under reduced motion). At rest there
is no strip at all: a flat line under a face read as a broken waveform, and a tile that is
just the person is calmer. The strip is out of the flow (it hangs under the person), so the
face never moves when it arrives. A silent stretch of a playing strip is one baseline, not a
row of dots. Every tile has a small caption with the person and the
instrument's mark (a dark pill over a video, plain text on a flat ground; the name goes
below 120 px of tile), and dims when its lane is muted or another lane is soloed.

**Seeking and the listener's own mix are one component and one model on every surface** (the open song, the
studio's setup and review, an in-app public song, and the public site). `lib/jam-seek.ts` is the arithmetic
(fraction under a pointer, the 5 s arrow step, Home and End, `holdForScrub`), `lib/jam-seek-surface.tsx` the two
components: `JamSeekSurface` (a box a pointer taps or drags: the ruler and every lane's waveform) and `JamSeekBar`
(the slim bar under each transport, the one `role="slider"`: arrows seek 5 s, Home, End, the page keys a seventh of
the song; `aria-valuetext` "0:03 de 0:10"; a 44 px tall hit area). A mouse seeks on the press and follows; a touch
seeks on lift or once it has gone sideways past a few pixels, and `touch-action: pan-y` leaves vertical scrolling to
the browser. While a pointer is down the engine is paused, so the playheads (which follow its clock) follow the
pointer, and letting go plays on from the new spot when it was playing (a release on the last millisecond leaves it
paused on the end, like a song that finished, instead of starting over). A seek made while the stems are still loading is
kept (`pendingSeek` in `useJamPlayback`, the player's `parked` on the site), shown at once through `JamClock.preview` and applied
when they are in. `lib/jam-listen-mix.ts` is the mute and solo
model (while anything is soloed only the soloed lanes are heard, and solo wins over that lane's own mute, which comes
back when the solo ends; the engine's own rule lets a mute win, so `enginePatch` hands it `muted: false` for a soloed lane; one test pins it),
`lib/jam-listen-controls.tsx` the buttons (a speaker for mute, "S" for solo, 44 px under a finger) and the line "Só
pra ti ouvir. Não muda a música." that shows the first time a device mutes or solos anything (its line is kept in the layout
from the start of a visit that will show it, so the first press does not move the buttons). Muted and pushed-back
lanes are dimmed; the state resets with the song (the studio's with the studio). In the studio's review the person's
own take and the band can each be muted (the "Tua gravação" and "A banda" chips, and per lane). Usage is counted by
the funnel as `scrubbed`, `track_muted` and `video_chosen`, once per person per day each (`docs/JAM_BETA.md`).

**One tile look for the app and the public site.** The ground, ink, caption, level strip,
person mark and "+N" tile are `lib/jam-tile-look.ts` and `lib/jam-tile-parts.tsx` (and
`lib/jam-tile.css`), drawn by this stage and by `jam-site/` alike. The colours are the
ONE neutral `--color-tile` (an alias of the raised surface, so every look carries it) and a
`--color-tile-<instrument>-ink` per instrument, which the bench measures for every
instrument in every look (ink on ground and on the initial's disc 3:1, text on ground
4.5:1). The ground is NOT tinted per instrument: a tint of each hue, translucent first and
then opaque, put six muddy colours side by side and scored 5.5 to 6 on colour three review
rounds running. The hue lives only where it identifies: the chip, the glyph, the strip, the
initial and a dashed outline. `other` is a violet (`--color-inst-other`), not a grey: grey
beside five hues read as DISABLED. It is the one open stretch of the hue wheel (green is
the accent's) and 14 or more apart in OKLab from every other fill, which
`lib/jam-tile-look.test.ts` pins. "+N" is the number with a stack of the instruments behind
it, not a grey box.

A part the song asks for ("Falta voz") is one dashed tile on a neutral ground with the
instrument's ink on the outline, "Tua voz aqui", only for somebody who may add it, and it
opens the studio on that instrument; it never takes a larger cell than a recording. A video
before the first play shows its first frame (`jamVideoPreload`, `jamVideoStillSrc` in
`lib/jam-video-source.ts`: a small song buffers, a big one loads metadata and one frame per
part, none is ever `preload=none`). The stage can go full screen. Because every song with a
take has a stage, the header is always the compact one, ONE row: a 48 px cover, the title
over "Original · iniciada por ti" (whole; the band is the lanes below, so no avatar stack
repeats it), then two round icon buttons (send to chat, edit song), the play button with the
clock under it and the menu; only a song with no take yet (its author's empty song) keeps
the full header. The lane carries no thumbnail. Spec: `e2e/jam-stage.spec.ts`.

**The band folds under the stage.** The mosaic already says who is on the song, so the
lanes below it (header, mosaic, "A banda", one lane per part) read as a list under a
list. "A banda" is a disclosure (`data-jam-band-toggle`, `aria-expanded`, a chevron):
folded, the stage and the song's header are all there is; open, the lanes with their
mute, "Só essa", volume, "Ajustar" and menu. It starts open when the person last left it
open (`lib/jam-band-pref.ts`, `localStorage`, per account on this device), else when
every lane fits under the stage without scrolling (`bandFitsBelowStage`, measured, so a
tall window opens it and a laptop panel folds it), else when they have just recorded a
take (so the new lane drops in where they can see it). It is held open while "Ajustar"
is open. A song with no stage keeps its lanes open and has no disclosure. The specs that
are about what is IN a lane start with the choice a person makes by pressing it once
(`e2e/jam-band-open.ts`); the fold itself is the last test of `e2e/jam-stage.spec.ts`.

**The record bar is slim.** "Gravar" is a footer of its own, 40 px of pill under a hairline
(44 under a finger), outside the scroll area, so it takes about 53 px instead of 80 and
never covers a lane.

**One lane layout** (`JamLaneFrame`, the song's lanes and the studio's review). Wide
(the band is 40rem or more across, a container query because the song panel is a
side panel): one line, `[badge + name over person (10rem) | waveform | controls]`.
Narrow: two, the identity with the controls and then the waveform, the controls
wrapping to a line of their own only when they do not fit. Every control is an icon
with a tooltip and a name for a screen reader (the headphones icon is the one that
says mute, volume and "Só essa" are only what you hear); "Ajustar" is one of them,
never laid over the name. The waveform is a quiet surface with bars in the
instrument's colour (`look.bar`, pulled toward the text colour so a yellow stays
visible on a light theme), the played part at full strength and the rest dimmer.
A lane has its
person, instrument, mute, solo and volume (the listener's own mix, never sent);
competing takes (more than one for an instrument) carry votes and an "Ouvir no
lugar" audition; the song's author or a moderator gets "Usar este take" (and
"Tirar da mix" in the lane's menu). A missing instrument is a dashed lane with
"Gravar a voz", which opens the studio on it. The videos, locked to the audio,
are the stage above the band. "Gravar" (named for the missing instrument when there is
one) is drawn only when `viewer.addableInstruments` allows it, and says why not
otherwise. Finishing and deleting the song are in the header's menu.

**One sound at a time.** The engine is shared, so opening the studio stops
whatever the song panel was playing (`use-jam-studio.ts`, at boot) and the
panel's autoplay never starts under the studio. (And opening a song never plays
it at all: `JamSongPanel`'s `autoplay` is false unless the wall's round play
button asked, a take just posted lands on a paused song, and a play on a public
song is counted only when a person started it. `docs/JAM_SITE.md` "Playing".) The studio has its own play and
pause for the band before recording and for the take after.

## Mixing: one take per instrument

The server lets several takes of one instrument be in the mix at once. The screens
treat the mix as one take per instrument: **"Usar este take"** on a take that is
out puts it in and then takes the other in-mix takes of its instrument out (two
writes, in that order, so a failure between them leaves both playing and says so,
never a silent instrument). A track's author can **adjust it after posting** from
the "Ajustar" on their own lane, with the same clip editor as the studio (below);
every drag is heard at once and "Guardar" sends only what changed
(`PATCH /api/jam-tracks/:id`).

## Adjusting: the clip editor

`components/jam/jam-clip-editor.tsx`, arithmetic in `lib/jam-clip.ts`. The take is
a clip on the song's timeline with the band's waveform drawn behind it
(`bandEnvelope`: the loudest moment of any in-mix lane per slice, each lane scaled
to itself), and a line where the song starts. Drag an end to cut (the cut parts
stay visible, shaded); drag the middle to move it in time; "Mais cedo" and "Mais
tarde" move it 10 ms; one volume. "O começo de perto" zooms to the three seconds
around the take's start, where lining up is decided. Each end and the middle are
`role="slider"` for the keyboard (arrows; Shift for big steps; Home puts it back).

## The studio

Pick the instrument (pre-selected by `pickInstrument`: what the song is asking for),
press the big button, play, stop, listen with the band, send. Each phase says
what it is asking in one heading ("O que tu vai tocar?", "Gravando voz", "Ficou
bom? Manda pra banda."). Everything else on the screen (input, level, latency,
count-in, camera, adjusting) is for when something is wrong.

**The finished screen stays, and for a public song it helps bring people in.**
"Música criada" and "Mandada" no longer move on by themselves (the 6.5 s timer
took the share button away from whoever was about to press it); the person leaves
with "Ver a música". For a song a stranger can open (a public jam, or a channel
song its starter published and that is `live`; `jamShareOffered`) the screen carries
`JamInviteCard` (`components/jam/jam-invite.tsx`): the song's picture and title, the
message that will go out, one primary action and a quiet copy. On a phone the primary
is the system share sheet; on a desktop it is "Copiar link" with WhatsApp, X and
Telegram beside it. A private channel song gets none of this, as before. The same
card opens from the song's own share button (`Compartilhar` in the header of a public
view, an entry in the `...` menu of a live channel song). Every address it hands out
comes from `jamPublicSongLink` (`ref=share`); see `docs/JAM_SITE.md`.

**Audio only, or audio and video, is a choice made before recording** (`RecordModeChoice`): a two-option segmented
control on the setup step, "Só áudio" (the default, no camera) and "Áudio e vídeo", with a line under it that says why
the camera is asked for ("A câmera é pedida agora, pra tu ver o enquadramento"). The camera opens, and the browser
asks, only when video is picked; one that cannot open puts the choice back on audio and says so. It sits right under
the instrument picker, so it is on the first screen of a phone at 390 x 700. (It used to be a "Gravar vídeo também"
switch that defaulted off and said nothing when off.) A recorded video uploads with the take and the part carries
`videoUrl`; mp4 is the Safari fallback of `lib/jam/video-take.ts`.

**No tempo, no BPM.** The count-in is a switch, "Contar antes de começar" (four
clicks at a fixed speed, then the band), on by default. Its speed was a BPM field
with a tap button; it never changed the song or the placement of a take (the
engine places a take by the clock, not the beat), so a first-time player was
asked a number that did nothing for them. The engine still takes any `countIn`.

- **First use on a pair of devices**: one line in the dock above the record
  button, never a gate: "Quer cravar o tempo?" with "Medir agora" (7 s, by the
  microphone), tap-along, and "Agora não"; the why is its tooltip. The red button records either
  way; pressing it with the check pending is the skip (the browser's estimate is
  used and the skip is remembered for that pair of devices). The engine stores a
  measurement per device pair, so nobody meets the suggestion twice; afterwards
  the latency chip and "Calibrar" in "Teu som" (the header button: input, level,
  count-in, video, delay) remain. The record button's ring follows the microphone
  level before and during a take.
- **Recording**: count-in (one bar), a live clip growing on the same timeline as
  the others with a red edge where it is being written (`lib/jam-live.ts`: a drawn
  bar never changes), the band's lanes showing where they are, the level meter.
- **Review**: the take drops into the mix and plays with the band. "Mandar pra
  banda" is the one big button; posting needs no edit. "Ajustar" is a smaller
  button that opens the clip editor on the take (`lib/jam-take-edit.ts`; a cut
  never reveals the count-in the engine hid).
- **Posting** (`lib/jam-upload.ts`): ticket, `PUT` with progress, claim. The state
  is a value the caller keeps, so a retry continues where the last try stopped and
  reuses the same upload id; a video that will not go can be dropped and the sound
  posted alone. A new song is created at post time, not before, so an abandoned
  studio leaves nothing on the wall.

- **Leaving**: "Voltar" asks before it throws away a live recording, as it does for a take not sent.
- **Replacing a take**: when the poster may switch the mix and already has a take of
  that instrument in it, review asks in one line whether the new one replaces it
  (default yes); after posting the new take goes in and the old one out.
- **The song disappears**: if somebody deletes the song under a recording the studio
  keeps its title and its band, says so, and offers to post the take as a song of its
  own (the recording is kept; only the upload tickets are asked for again) or to
  discard it.
- **The input goes away** (unplugged, permission taken back; the track's `ended`):
  a recording stops at once, keeps what was played when it has a second of sound
  that is not a flat line, and says what happened; otherwise it goes back to the
  start with the same words. Never "Gravando" over a dead input.
- **A silent take** (the part that would be heard never rises above 0.01, about
  -40 dBFS, `lib/jam-take-silence.ts`) asks before it is sent, and can still be sent.
- **A send that fails** keeps the take: try again, back to the take (to adjust it or
  record again), record again, or discard. A song closed to new takes meanwhile says
  so (no retry can work) and offers a song of its own, or the songs list.

**Starting a song** is the same studio with no backing, behind one small sheet:
title, optional artist (empty means an original), who may join (anyone, only the
instruments I am looking for, only me).

## The latency readout

The delay the engine will compensate is always on screen in the studio: a small
chip in the header ("38 ms", with a dot for how sure it is) whose tooltip and
accessible name say the source (measured with the microphone, measured by tapping
along, typed, or estimated by the browser) and the confidence. In the setup
column the card has "Calibrar" and a details disclosure with the source,
confidence, the round trip in use, how many measurements were usable and their
spread, the browser's own estimate, and a field to type the round trip
(`JamEngine.setManualLatency`, kept per pair of devices, cleared with "Voltar ao
medido"). After recording, the review says what the take was corrected by and
from which source. The per-take nudge ("Empurrar o tempo") sits under "Ajustar".

**Plain words on the chip** (user test round 3, m1): the chip says "Atraso do fone
medido" or "Atraso do fone: o navegador chutou" and no longer "Fone · uns 32 ms
(estimado)", and the take's line says "confere de ouvido" instead of "aproximado".
The milliseconds are in the tooltip, for whoever wants them. **The recording clock**
(`RecordingClock`) has a dot beside it that breathes while the take is made (still
under reduced motion): the clock counts whole seconds and sat on 0:00 for the first
one, which read as a stall (round 3, n13). Measured with the fake device, the
count-in beats come about 600 ms apart and recording starts one beat after the
fourth, so there was no dead moment, only a clock that did not move; the band and
the microphone were running the whole time.

## Taps

Measured by `e2e/jam-web.spec.ts`:

| Flow | Taps |
|---|---|
| Server to the studio, over an existing song | 3: the Jam row, the tile, "Gravar por cima" |
| ...then recording | +1 for the big button (the first use of a pair of devices suggests measuring the delay, and does not block) |
| Stop to posted | 1: "Mandar pra banda" |

## Copy, motion, theme

All copy is `jam.*` in the three catalogues; pt-BR is `tu`. Motion is
`components/jam/jam.css`: transform and opacity only, ends on the resting style,
all of it off under `prefers-reduced-motion`. The instrument colours are role
tokens (`docs/DESIGN.md`), measured by the bench in every theme.

## Server contract notes

- The engine uploads FLAC (`audio/flac`). The contract listed only webm, ogg, mp4
  and mpeg until PR #1573 added it; this client needs that change on `main`.
- The song summary carries no `peaks`, no video flag and no list of who is on it,
  which is why the wall reads details. A `hasVideo`, a `coverPeaks` and the first
  three contributors on the summary would remove up to a dozen requests per wall.

## Not here

Public songs in the app (the public website is `docs/JAM_SITE.md`), comments, the iOS and Android clients (both phones leave a `jam`
channel out of their list), punch-in re-record, a server-side sidebar signal for
a Jam nobody has open.

## Try it in five minutes

1. `docker compose --profile storage up -d minio minio-init` (a native Postgres on
   5432 may shadow Docker's: use your own `DATABASE_URL`).
2. `JAM_CHANNELS=true` in the root `.env`, `pnpm dev`.
3. Open http://localhost:5173/app. Sandbox's Texto "+" now offers **Jam**. Click it.
4. **Gravar uma música**, name it, **Ir pro estúdio**. Allow the microphone. Skip
   the latency check (or measure with the speakers). Press the red button, play
   for a few seconds, stop, **Mandar pra banda**. The song opens and plays.
5. In another window set `localStorage.setItem("pqp:dev-user-suffix", "bob")` and
   reload. Jam row, tile, **Gravar por cima**. Back in the first window the new
   lane appears without a reload.
