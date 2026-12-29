# Runtime feature flags

Switches that used to need an env edit and a container recreate are now flipped
live from the operator dashboard (**controles → interruptores**), with no deploy
and no restart. Code: `server/src/lib/flags.ts`.

## Precedence

For `isEnabled(key, { serverId })`, first match wins:

1. **Per-server override** (`feature_flag_overrides`), only for flags whose
   registry entry says `perServer: true`.
2. **Global row** (`feature_flags.enabled`, when not NULL).
3. **Environment variable**, parsed exactly the way its old reader parsed it
   (same words, same case sensitivity).
4. **Code default.**

With no row, steps 3 and 4 are the whole answer, which is byte for byte what the
switch did before this existed. "Seguir a variável" on the dashboard writes NULL,
which returns to that.

## Query rollbacks: `channel_access_previous_sql`, `unread_previous_sql`

Both are off by default, global, and only exist to put an older statement back
without a deploy. `channel_access_previous_sql` restores the `EXISTS` wrapper
around `channel_viewable` (every user of `channelVisibleSql`).
`unread_previous_sql` restores the joined count in `listUnread`. Old and new
return the same rows; `channel-visibility-random.test.ts` compares them. Turn
one on only if the new plan misbehaves, and delete both, with the old text,
once the new statements have run in production for a while.

## Adding a flag

One entry in `FEATURE_FLAGS` in `server/src/lib/flags.ts`:

```ts
my_switch: {
  description: "Uma linha pro painel.",
  env: "MY_SWITCH",               // the variable that stays the default
  parseEnv: exactTrue,            // or onUnlessOff, or words({ on, off })
  codeDefault: false,             // or "bound" + bindFlagDefault(key, fn)
  perServer: false,               // true only if EVERY reader knows the server
  clientVia: "GET /api/…/config", // optional, shown on the dashboard
},
```

then replace the env read with `isEnabled("my_switch")`. The key is the variable
in lower case. The write routes only parse registered keys, so nothing else can
be flipped. Add a line to the old-reader table in `flags.test.ts`.

A flag whose client needs to know goes out through the config endpoint that
already carries that feature (`/api/live-hls/config`, `/api/community-home/config`,
the waitlist state). The web client asks those again on focus and every 10 min
(`client/src/lib/config-refresh.ts`, at most once per 2 min). Mobile picks the
change up on its next config read.

## Caching and the cluster

Reads are synchronous: the whole table sits in one in-process snapshot.

- The instance that takes a write reloads before it answers.
- It then publishes `flags.changed` on the cluster bus (`CLUSTER_BUS=postgres`),
  and every sibling reloads as soon as the frame arrives, within milliseconds
  (proved with two real API processes in `flags-two-process.test.ts`).
- If the bus is off, the frame was dropped, or the process only publishes (the
  worker), a read that finds the snapshot older than `FEATURE_FLAGS_TTL_MS`
  (default 10 000) checks in the background. A flip is then up to one TTL late.
  That check is one index-only `MAX(id)` over `feature_flag_audit`, and the full
  reload (every row, overrides included) only runs when that number moved, when
  the bus said so, or every 5 minutes as a backstop. Every write through the API
  adds an audit row in the same transaction, which is what makes this exact.
  **A row changed by hand in SQL without an audit row is picked up by the
  5-minute backstop, not the TTL.** Use the dashboard or the API.
- Flag writes are serialised with one transaction-scoped advisory lock, held
  until commit. That keeps the audit's `previous` true, and it makes audit ids
  commit in order, which is what lets `MAX(id)` stand in for a version.
- A write answers `applied: false` if the row committed but this process could
  not reload its own copy. The dashboard shows that instead of the old value.
- **Database down:** the last snapshot keeps answering, and reloads back off for
  a TTL. Before any snapshot has loaded, the environment answers.
- Before `startFeatureFlags()` (called at boot after `initDb`) nothing touches
  the database, so unit tests that set `process.env.X` behave as before.

## Operator surface

Machine-token routes (in `ADMIN_MACHINE_ROUTES`) and the same routes for an
instance moderator's session:

- `GET /api/admin/flags`: every flag with its effective value, where it came
  from, what the environment alone would say, the overrides, and the last 50
  flips.
- `PUT /api/admin/flags` `{ key, enabled: true | false | null }`
- `PUT /api/admin/flag-overrides` `{ key, serverId, enabled: true | false | null }`

Every change goes into `feature_flag_audit` (who, or "painel" for the machine
token, when, before and after). A write that changes nothing is not recorded.
`GET /api/admin/metrics` → `flags` has every value and source, flips since boot,
flips in the last 24 h per key, and cache health (`loads`, `loadFailures`,
`busInvalidations`, `ageMs`).

## Self-hosting

Nothing to do. Without a dashboard nobody writes a row, and every flag follows
its environment variable exactly as before. The three tables are created by
`schema.sql` on boot and stay empty.

## What is converted, and what deliberately is not

Converted (global unless noted): `WATCH_PARTY_WAITLIST` (per server),
`LIVE_HLS_CAMERA`, `LIVE_HLS_CAMERA_480`, `LIVE_HLS_VOICE_TRACK`,
`LIVE_HLS_MIC_ARCHIVE`, `LIVE_HLS_REAP_ORPHANS`, `HLS_SHARER_RESUME_HOLD`,
`LIVEKIT_REGION_REQUIRE_CAP`, `VOICE_MESH_RESUME_REQUIRES_CAP`,
`SFU_REGION_SCOPED_CALLS` (`sfu_region_scoped_calls`, default **on**: SFU
moderation asks only the box a room lives on, with a per-region budget and
circuit for rooms whose box is unknown; off is the old ask-every-box-and-wait,
see `docs/plans/SFU_REGIONS.md` §"The control plane"),
`SFU_VIDEO_BUDGET_PER_BOX` (`sfu_video_budget_per_box`, default **on**: the
video admission and promotion budget is summed per SFU box instead of over the
whole cluster, with an optional ceiling per region; off is the cluster sum),
`SFU_VIDEO_PRICE_CALIBRATED` (`sfu_video_price_calibrated`, default **on**:
camera fan-out in rooms of 20 or fewer is priced by the layer a grid tile asks
for; off is the flat 1.5 Mbit/s each; shares and large rooms never change;
both in `docs/CAPACITY.md` §"The video budget is per box"),
`TURN_PREFER_STATIC`, `READ_CACHE`,
`STABLE_MEDIA_URLS` (`stable_media_urls`, default **on**, own section below),
`USER_STATS` (`user_stats`, default **on**: the per-person counts the
Retrospectiva is built from; off stops every new write, nothing is deleted;
see `server/src/services/user-stats.ts`),
`YEAR_RECAP` (`year_recap`, default **off**, only `true` turns the variable
on: the Retrospectiva itself, `GET /api/me/year-recap`, December 1 to January
31 São Paulo time; an override turned ON for a server means "the members of
this server may open theirs", an override turned OFF means nothing; off, the
opt-out switch still works, because `USER_STATS` counts all year; see
`server/src/services/year-recap.ts` and `docs/plans/RETROSPECTIVA.md`),
`DEFAULT_TEXT_FILTER` (`default_text_filter`, **per server**, default **off**,
only `true` turns the variable on: the built-in text filter, a short list of
slurs and threats (kill-yourself, rape threats, child sexual content) in
English, Portuguese and Spanish, refused on server messages and edits, forum
posts, stories, Baú comments and posts and profile names with no AutoMod rule
written by anybody; insults and everyday swearing are not on it, and direct
and group messages are never read by it. Off by default: nothing is filtered
until the operator turns it on (globally or for one server, from the
dashboard) or a server's owner turns it on for their own server in AutoMod
settings (`server_text_filter_settings`, either direction, the owner's choice
wins for that server). A profile name has no server and follows only the global
answer. The App Review server has it on. Served as
`GET /api/servers/:id/automod/baseline`.
`docs/CONTENT_SAFETY.md` §"The built-in text filter"),
`COMMUNITY_HOME_ENABLED`, `COMMUNITY_HOME_VIP_ENABLED`
(`community_home_vip`, **per server**: the creator-hub pilot turns VIP on for
one server at a time with `PUT /api/admin/flag-overrides` or the dashboard's
per-server switch; the variable stays the default and a global row still
decides for every server without an override, so with no row nothing changes.
Still needs the global `community_home`. Served as `vipEnabled` on
`GET /api/community-home/config?serverId=`; without `serverId` the answer is the
global one, which is what phones ask today, see `docs/COMMUNITY_HOME.md`),
`BAU_PAYMENTS` (`bau_payments`, **per server**, default off: Baú+, a fan pays
the creator for VIP inside pqp, Pix first; also needs `community_home`,
`community_home_vip` for that server, an active plan, a connected payout
account and a provider (`BAU_PAYMENTS_PROVIDER`, which is not a flag: unset is
the sandbox under the dev bypass and off everywhere else). Off stops NEW
checkouts only; months already paid keep running and still expire on their
date. Served as `enabled` on `GET /api/servers/:id/bau-plus`; see
`docs/BAU_PAYMENTS.md`),
`PARTY_NEWCOMER_EXPERIENCE` (per server; default off; see below),
`COMMUNITY_HOME_TRANSLATION` (`community_home_translation`, **per server**,
default off; automatic translation of Baú posts, which also needs
`OPENROUTER_API_KEY` on the API: no key, no translation, no error; served to
the client as `translationEnabled` on `GET /api/servers/:id/home/posts`; see
`docs/COMMUNITY_HOME.md` §Translation).
`BAU_POST_PUSH` (`bau_post_push`, **per server**, default off, born as a flag):
a push when a Baú post goes live, to members who have not muted the server;
never the author, members-only posts only to people who can open them. Server
only, no client reads it. Counted under `product.pushSkipped.bau.*`; rules in
`docs/COMMUNITY_HOME.md` §"Push on a new post".
`BAU_FOLLOW` (`bau_follow`, **per server, read for the SOURCE**, default off, born
as a flag): Seguir, following a Baú so its new free posts are delivered as forward
cards into a channel of another server. Off for a source: no Seguir button
(`GET /api/servers/:id/home/follow` answers `enabled: false`), creating a follow is
a 404, nothing is delivered (a delivery already queued waits and goes out if the
flag returns within six hours), and removing a follow always works. Turn it on
for the QG with its override first. See `docs/COMMUNITY_HOME.md` §"Seguir".
`BAU_PUBLIC_POSTS` (`bau_public_posts`, **per server**, default off, born as a
flag): a free published Baú post of a community with a public address gets a page
anybody can open, `pqp.gg/c/<slug>/p/<postId>`, with an edge-written unfurl card
and a Compartilhar button. Needs `COMMUNITIES_ENABLED` and the Baú on; with any of
them off the public read answers the same 404 as an unknown post. The clients
learn it as `publicUrl` on each post of `GET /api/servers/:id/home/posts`, which is
null unless the post qualifies. Rules in `docs/COMMUNITY_HOME.md` §"A public page
per post".
`PARTY_FAST_START` (per server, client-only; see `docs/WATCH_PARTY.md` §"Fast first frame").
Born as a flag (no old reader): `COMMUNITY_HOME_VIDEO_CAPTIONS`
(`community_home_video_captions`, **per server**, default off), automatic
subtitles on videos uploaded to the Baú. It sends the video's sound to the
speech provider (Cloudflare Workers AI), so it goes on one server first. Read at
the enqueue (publish and the minute sweep, which is also the backfill for videos
already posted), by the worker before every provider call (a flip mid-queue
drops the job with no call), and on every read: **off hides stored subtitles
too**. Served as `captions` on each post of `GET /api/servers/:id/home/posts`.
The translated track also needs `community_home_translation` on for the server.
Producing anything needs `VOICE_STT_PROVIDER`, its key and ffmpeg on the worker;
it shares `VOICE_STT_DAILY_SECONDS` with voice notes. See
`docs/COMMUNITY_HOME.md` §"Video subtitles".
`DISCORD_BRING_CREW` (`discord_bring_crew`, **per server**, default off, born
as a flag): "Traz tua galera" after a Discord import. The import's last screen
becomes a ready announcement for the old Discord, and whoever manages the
server sees how many people arrived for a week, with one reminder a day later
if fewer than three did. Served as `bringCrew` on `POST /api/import/discord/apply`
(read for the server just made, so the global value decides the last screen)
and `enabled` on `GET /api/servers/:id/import-arrivals`. Web only. See
`docs/DISCORD_IMPORT.md` §"Bring your people".
`DISCORD_IMPORT_EXISTING` (`discord_import_existing`, **per server**, default off,
born as a flag): importing a Discord layout INTO a community that already exists.
Strictly additive (new categories, channels and, if ticked, new cargos; nothing
existing is deleted, renamed, moved or re-permissioned). Read per request for the
server being imported into: off, `GET /api/servers/:id/discord-import/config`
answers `enabled: false` and the preview and apply routes are a 404. Served to the
settings row as `enabled` on that config route; the dashboard override for one
server is the way to turn it on first. Web only. See `docs/DISCORD_IMPORT.md`
§"Into a server that already exists".
`WATCH_PARTY_SERVER_AUDIENCE` (`watch_party_server_audience`, **per server**, default
off, born as a flag): the in-app watch party count is the server's, distinct
accounts on the playlist from every API machine, instead of the sockets one
machine counted. Served as `viewers` on `channel-live` and `GET
/api/channels/:id/live`; absent with the flag off, which is the old frame byte for
byte. Turn it on for one server with `PUT /api/admin/flag-overrides
{ key: "watch_party_server_audience", serverId, enabled: true }` or from controles →
interruptores; open tabs pick it up on the next keyframe (30 s), no reload. See
`docs/WATCH_PARTY.md` §"How many people watched".

Born as a flag (no old reader): `WATCH_PARTY_KEEP_RECORDING`
(`watch_party_keep_recording`, **per server**, default off): whether a new watch
party broadcast is kept (`hls_sessions.keep_replay`) without the host switching
"Manter gravação" on. Read when a row is written; a broadcast keeps the value it
started with. No client config field: the history dialog shows each broadcast's
own value. Turn it on for one server with `PUT /api/admin/flag-overrides
{ "key": "watch_party_keep_recording", "serverId": "…", "enabled": true }` or from
controles → interruptores. It never changes a row already written. See
`docs/WATCH_PARTY.md` §"Past broadcasts".

Born as a flag (no old reader): `MIXED_CHANNEL_LIST` (`mixed_channel_list`,
default off, **per server**), the channel list with categories as the only
headers and every type mixed in one order per parent
(`server/src/services/channel-layout.ts`). **It moves data**: the minute job
migrates every server the flag resolves on for and that has no row in
`channel_layout_migrations` (loose channels into a new "Canais" category at the
top, in the order the web drew them, after a snapshot). Clients read
`GET /api/servers/:id/channel-layout` and draw the new list only when it says
`mixed`, which needs the flag AND the row, so nobody sees a half state. Off again
is the instant rollback for rendering; `POST /api/admin/channel-layout`
`{ serverId, action: "revert" }` restores the data (`"migrate"`, with
`dryRun`, does one server now). On globally, a new server is born with the
category. Counted under `channelLayout` on `GET /api/admin/metrics`.

Born as a flag (no old reader): `VOICE_AUDIO_SELF_HEAL`
(`voice_audio_self_heal`, default **on**, global, client-only), the web call
watching its own audio and repairing it (`client/src/lib/audio-health.ts`): a
voice the local meter hears that the room never gets, a voice the SFU says is
talking that never arrives, an element the browser will not play, a speaker
that went away. Quiet repairs first (re-attach the track, reopen the mic,
replay, resubscribe or restart the path), then a card with "Arrumar". Served as
`audioSelfHeal` on the global `GET /api/voice/config`; off stops it on the next
config refresh, mid-call, no reload. The same answer is the client's proof that
the API takes `mediaQuality.audioHealth` on a call rating, which feeds
`callRatings.audioHealthSinceBoot` on `GET /api/admin/metrics` and the Faro
event `voice.audioHealth`.

Born as a flag (no old reader): `VOICE_CALM_DETECTOR`
(`voice_calm_detector`, default **on**, global, client-only, since 2026-11-05), the
web call's speaking detector on a timer instead of every animation frame
(`client/src/lib/speaking-clock.ts`, wired in `hooks/use-voice.ts`). The ring
that lights a speaker, and the music ducking that follows it, were read inside a
`requestAnimationFrame` callback: the display's refresh rate, 120 times a second
on a ProMotion laptop, and the only thing waking an idle page in a quiet call.
On: the same loop runs at 20 Hz (4 Hz while the window is hidden or minimized, so
the ducking still follows speech), the analysers' smoothing is rescaled so a ring
rises as fast as before (`analyserSmoothingFor`), and the voice-activity transmit
gate keeps a 16 ms clock of its own while it has something to decide and the
window is visible (50 ms interval as always when hidden). Nothing touches the
audio, the mic, push-to-talk or what the server hears. Served as `calmDetector` on
the global `GET /api/voice/config`; **unknown is off** (an API older than the flag
sends no field, a failed ask keeps the last answer), and a flip reaches a call
already running at the next config refresh, with no reload: the loop picks its
clock again on every step. Off is the per-frame loop, byte for byte. Your own ring reads the
local analyser at 20 Hz, which in voice-activity mode is already being read
every 16 ms by the gate; in push-to-talk it can light a few tens of ms later than
it used to. Measured in headless Chromium, alone in a silent mesh call
(`client/bench/startup-and-call.mjs call 60`): 16.4 % of a core across the
browser's processes with the frame loop, 11.5 % with the timer (GPU process 1.7 %
to 0, the renderer's main thread 2.3 % to 0.8 %), 120 animation frames a second
to none. What is left is the RNNoise worklet and the audio service. Only
`false` / `0` / `off` turn the variable off.

Born as a flag (no old reader): `INSTANT_SWITCH` (`instant_switch`, default
**off**, global, client-only), going back to a channel or server without waiting
(`client/src/lib/recent-places.ts`). Every switch used to clear the screen and
wait for the API, even to a place left a second ago. On, the newest messages of
the last 30 channels and the channel lists of the last 20 servers stay in the
tab's memory for up to 10 minutes and are shown at once; the same requests go
out as before and their answer replaces what was shown, so a message deleted or
edited meanwhile is right one round trip later. A refused or failed read takes
the remembered copy off the screen. A server this tab has not
opened yet asks for its messages beside the channel list instead of after it,
in the channel it opened on last time (ids only, `pqp:server-landings` in
`localStorage`); the list then has the last word on whether that channel is
there. Nothing is written to disk and nothing
about access is decided on the client. Served as `instantSwitch` on the global
`GET /api/voice/config`; unknown is off; turning it off empties the memory at
the next config refresh.

`INSTANT_SWITCH` also covers in-app links (a forward card, a search result, a
notification) and the back button, when this tab remembers the channel they
name. A link to a post, a thread, a song or a channel it does not know waits for
the list.

Born as a flag (no old reader): `VOICE_FAST_JOIN` (`voice_fast_join`, default
**off**, global, client-only), joining a call without waiting for the join sound
(`client/src/lib/voice-fast-join.ts`). A join plays a sound of about 0.58 s and
used to start nothing until it ended, so that opening the microphone could not
cut the sound. On, a computer opens the microphone and takes the seat at the
click. Phones keep the wait. **Before turning it on, listen with a Bluetooth
headset**: opening the microphone can switch the headset's mode and cut the
sound. Served as `fastJoin` on the global `GET /api/voice/config`; unknown is
off; a flip applies to the next join after the config refresh. A listen-only
seat (watch party audience) opens no microphone and never waits, flag or not.

Born as a flag (no old reader): `VOICE_GATE` (`voice_gate`, default **on**,
global, client-only), the adaptive gate after RNNoise in "Voz limpa"
(`client/src/lib/voice-gate/`, `docs/NOISE_SUPPRESSION.md` §"The voice gate").
Served as `voiceGate` on the global `GET /api/voice/config`; absent (an older
API) is **on**, which is the code default, and only an explicit `false` is the
kill switch. Off sends every running gate a bypass message (it stays in the
chain as a wire and stops expanding), and no new one is built: Voz limpa is plain RNNoise again, mid-call, no rejoin, no
microphone swap, on the next config refresh. Only `false` / `0` / `off` turn
the variable off. Turn it off on reports of a voice that fades inside a
sentence or a word that starts clipped.

Born as a flag (no old reader): `CLEAN_VOICE_DEFAULT` (`clean_voice_default`,
default **on**, global, client-only, since 2026-10-20), "Voz limpa" (RNNoise,
`advanced`) as the microphone's noise suppression for a device that never
chose one (`client/src/lib/clean-voice-default.ts`). Served as
`cleanVoiceDefault` on the global `GET /api/voice/config`; unknown or absent
(an older API) is off. The default lands only where the browser has
AudioWorklet and WebAssembly and `navigator.hardwareConcurrency` is at least 4
(unknown passes). A stored choice of any mode, including the legacy boolean,
is never moved, and the default itself is never written to storage, so **off
is the kill switch for everybody it moved**: on the next config refresh every
defaulted device goes back to the browser's suppressor, a call already running
included (the pipeline is swapped in place, no rejoin). It exists for what
`docs/NOISE_SUPPRESSION.md` said had to be heard first, a low-end Android and a
two-hour call: turn it off on reports of choppy audio or hot phones. Only
`false` / `0` / `off` turn the variable off.

Born as a flag (no old reader): `MESSAGE_LIST_WINDOWING` (`message_list_windowing`,
default **on**, global, client-only, since 2026-11-05), the transcript
(`client/src/components/chat/message-list.tsx`) mounting only the rows near the
viewport plus the few that must stay (the focused row, an edit or open picker, a
text selection) and building a row's hover toolbar, tooltips and popper anchors
on first hover or focus instead of up front. Without it every loaded row stays
mounted: 2,000 messages in the desktop app measured 100,743 DOM nodes and 1.2 GB.
Served as `messageListWindowing` on the global `GET /api/voice/config` (it rides
that answer because the client already asks it and refreshes it; nothing about it
is a voice feature). Unknown, absent (an older API) and a failed first ask all
read as ON; only an explicit `false` turns it off, so **off is the kill switch**:
on the next config refresh (window focus, or up to 10 minutes) a tab renders
every loaded row again, with no reload and nothing to migrate. Turn it off on
reports of the list jumping while scrolling or loading history, a permalink
landing on the wrong message, or lost keyboard focus. Only `false` / `0` / `off`
turn the variable off. Design and limits: `docs/MESSAGE_LIST_WINDOWING.md`.

Born as a flag (no old reader): `RAISED_HAND_STICKY` (`raised_hand_sticky`,
default **on**, global), a raised hand that stays up until the person, a
moderator or leaving takes it down (`docs/RAISED_HANDS.md` §"What lowers a
hand"). The server reads it where it lowers (audience mode's "Liberar o
microfone" no longer lowers the hand; the lower-all route
`POST /api/channels/:id/voice-lower-hands` answers 403 off) and serves it as
`raisedHandSticky` on `GET /api/voice/config`, which the call stage reads to
draw the new controls (your own number on a tile or in the queue lowers your
hand, "Baixar todas" for a moderator). Off restores the previous behaviour
exactly; talking never lowers a hand either way (that stopped in #1427, not
behind this flag). Only `false` / `0` / `off` turn the variable off.

Born as a flag (no old reader): `WATCH_CAMERA_SYNC` (`watch_camera_sync`,
default off, **per server**, client-only), the presenter's camera held to the
film's wall clock in a viewer's browser (`client/src/lib/camera-sync.ts`),
served as `cameraSync` on `GET /api/live-hls/config`. Measured on the real
player (`client/e2e/camera-sync/`, numbers in `docs/WATCH_PARTY.md` §"The camera
follows the film"), and still off until a person has checked it on a real
party: turn it on for one test server (the server's override), then globally.
Off, the camera plays loose exactly as before: nothing writes its rate or its
position, and nothing reads the film's clock. Only `true` turns the variable
on. An API older than the flag sends no field, which the client reads as off.

Born as a flag (no old reader): `BAU_MOBILE_RENDITION` (`bau_mobile_rendition`,
default off, **per server**), a second, vertical cut of a Baú video that phones
play instead of the main one. Served to the composer as `mobileRenditionEnabled`
on `GET /api/servers/:id/home/posts`. Off, a write that names a cut is refused
and reads leave `media.mobile` null, so everyone plays the main video; stored
cuts are kept. See `docs/COMMUNITY_HOME.md` §"A phone cut of a video".

Born as a flag (no old reader): `BAU_CUSTOM_COVER` (`bau_custom_cover`,
default **on**, **per server**, `false` / `0` / `off` turns it off), the cover
of a Baú video: the author picks a frame of it or uploads an image, and the
player shows that before play instead of the first frame. Served to the
composer as `customCoverEnabled` on `GET /api/servers/:id/home/posts`. Off, a
write that names a cover is refused, reads leave `media.posterUrl` (and the
chat card's `posterUrl`) null so every player paints the first frame again,
and the composer stops offering it; stored covers are kept and come back when
it is on again. See `docs/COMMUNITY_HOME.md` §"A cover for a video".

Born as a flag (no old reader): `BAU_LATEST_PREVIEW` (`bau_latest_preview`,
default **on**, **per server**), the Baú preview in the channel list: `GET
/api/servers/:id/home/latest` serves the newest posts as cards with `isNew`
plus the unread count. On by default because it only reads what the feed
already shows and replaces the unread read rather than adding one. Off (`off`,
`false` or `0`, or the dashboard), the route is 404 and clients go back to
`…/home/unread` and the plain row on their next read. See
`docs/COMMUNITY_HOME.md` §"What is in the pane".

Born as a flag (no old reader): `DESKTOP_SHARE_AUDIO_NATIVE`
(`desktop_share_audio_native`, default off, **per server**), sound on a screen
share from the Windows desktop app through WASAPI process loopback, Windows 10
included, served to the client by `GET /api/share/config?serverId=`. It only
does anything in a desktop build whose preload publishes
`capabilities.nativeShareAudio` and whose self-test opened a process loopback
stream on that machine; see `electron/lib/win-share-audio.js`. With the flag off
the client never asks the shell anything.

`NUDGE` (`nudge`, default off, global), born as a flag: chamar a atenção, a
one-tap shake between two friends in a 1:1 conversation, stored as a message with
`system_kind = 'nudge'` and body `📳` (`packages/shared/src/nudge.ts`). Off, the
server refuses every `nudge` frame as `unavailable` whatever a stale client
thinks; served to clients as `nudge` on `GET /api/fun/config`. Counted under
`nudge` on `GET /api/admin/metrics` (sent, refused by reason). Turn it on only
after the web build that draws the line and the shake is live; until a phone
build renders it, phones show a bare `📳` bubble.

`RETRO_LOOK` (`retro_look`, default **on**, global), born as a flag: the kill
switch for Modo 2005, the hidden look found with `/2005`. Served as `retroLook`
on `GET /api/fun/config`; a client reads anything but `false` as on. Off, the
look falls back to the default on the next config refresh.

`PQP_LOOK` (`pqp_look`, default off, global), born as a flag: whether Aparência
offers the new "pqp (novo)" look. Served as `pqpLook` on `GET /api/fun/config`.
It is not a kill switch: somebody who already picked the look keeps it with the
flag off. One browser can unlock the tile without it, with
`localStorage.setItem("pqp:look-preview", "1")` (`docs/THEMING.md` stage 5.6).

`CLIENT_FORCE_UPDATE` (`client_force_update`, default off, global), born as a flag:
"announce this build now". A web or desktop client that is not on the latest build
normally hears about a new build once a day, at 09:00 UTC, through a small indicator;
with this on it hears at once and the indicator is drawn with emphasis. **It does not
block anybody's screen** (until 2026-10-13 it put up the blocking "atualização
necessária" screen, on every deploy for everybody, and a user wrote that it came "de
10 em 10 segundos") and it never reloads anyone in a call. Served by
`GET /api/client-update/config` (`forceUpdate`); the client only asks when it already
knows it is stale. Turn it off once the rollout is done. Its sibling
`CLIENT_MIN_BUILT_AT` (ISO date or epoch ms) does the same for bundles built before a
moment and is environment-only. See `docs/PWA.md` §"Nobody stays on an old bundle".

`CLIENT_FORCE_UPDATE_IN_CALL` (`client_force_update_in_call`, default off, global),
born as a flag: makes the update CRITICAL. With a force on (the flag above or
`CLIENT_MIN_BUILT_AT`), the forced bundles reload by themselves even in a call, which
ends the call, and a small blocking "atualização necessária" dialog is up. It is the
only thing that blocks a screen or reloads a call. For a critical fix only. Served as
`interruptCalls` by the same endpoint. Its environment-only sibling
`CLIENT_CRITICAL_MIN_BUILT_AT` (same format as `CLIENT_MIN_BUILT_AT`) does the same
for bundles built before a moment, served as `criticalMinBuiltAt`.

Also born as a flag: `SHARE_HIGH_MOTION_GUARD` (`share_high_motion_guard`,
default off, **per server**), served to the client by the same
`GET /api/share/config?serverId=` as `shareHighMotionGuard`. A presenter whose
screen share is starved by a game at a very high frame rate (a 360 Hz CS2 at
100 % GPU) is stepped down in place (one resolution rung, then the frame rate, then
more resolution), recovers slowly with hysteresis, and in the desktop app on Windows the
shell's processes run one notch above normal while the share is live. Client and
Electron only, no user-facing copy, never applied to a watch party's share. Off,
the client behaves exactly as before: no constraint is written, the shell is told
nothing. `pqpShareHealth()` in the console works either way. Design, evidence
and the test steps: `docs/DESKTOP.md` §"A share next to a game at a very high
frame rate".

Also born as a flag: `SHARE_GAME_CAPTURE_HINT` (`share_game_capture_hint`,
default off, **per server**), served by the same `GET /api/share/config?serverId=`
as `shareGameCaptureHint`. On the Windows desktop app, the presenter's client
samples its own share for the first minute (a 32x18 luma grid every 2 s, nothing
kept or sent) and, when the picture is black, no frame arrives for 8 s, or the
capture ends by itself, asks the shell whether Windows sees a Direct3D app in
exclusive fullscreen (`SHQueryUserNotificationState`). Only a yes shows the
presenter one card with the fix (the game's "Fullscreen Windowed" or borderless
mode) and a "não mostrar de novo". It changes nothing about the capture: there is
no safe code-side fix in Electron 44 (see the doc). Off, the client samples
nothing and asks the shell nothing. Needs a desktop build that publishes
`capabilities.fullscreenAppState`; an older shell answers "cannot tell" and the
card never shows. `docs/DESKTOP.md` §"Sharing a game: Fullscreen vs Fullscreen
Windowed".

Born as a flag (no old reader): `SHARE_FAST_START_QUALITY`
(`share_fast_start_quality`, default off, **per server**), served to the client
by `GET /api/share/config?serverId=` as `shareFastStartQuality`. How a screen
share's picture starts in an SFU call, client only (`client/src/lib/share-fast-start.ts`):

- **Viewer:** the share's layer is asked for as soon as the publication is
  known (the join response, or the moment the share is published), before the
  subscription is bound, at the layer a 720-line stage wants. LiveKit binds an
  adaptive-stream subscriber at the 360p copy until the first settings arrive,
  and the client used to send them only after the bind.
- **Presenter:** crossing twenty people (`LARGE_ROOM_PARTICIPANTS`) no longer
  unpublishes and republishes the share, which blanked every viewer and
  restarted every subscription; the top layer's ceiling moves in place.
- **Presenter:** a height chosen by name really reaches the capture. Chrome
  ignores `height: { max: 720 }` while the share's opening `width: { max: 1920 }`
  is still in the constraints; the width ceiling is now scaled to the height.
  Never applied to a watch party's source. The large-room cap itself stays a
  bitrate ceiling (1.5 Mbit/s) and does not shrink the capture: nothing would
  raise it again once the room empties, because a room change no longer
  republishes, and a fullscreen viewer would lose the 1080 lines they get today.

No new copy, no bandwidth change per viewer (the same layers and ceilings, see
`client/e2e/share-fast-start/README.md` for the measurements). Off, the
session behaves exactly as before. The viewer half reads the call's server
answer when the media connects, so it is asked for at join
(`noteCallServer` in `App.tsx`) and cached ten minutes; an answer that arrives
late only means that one join starts the old way. Turn it on for one server
from controles → interruptores (the server's override); the next join and the
next share pick it up.

Born as a flag (no old reader): `LINUX_DESKTOP_SYSTEM_AUDIO`
(`linux_desktop_system_audio`, default off, **global only**), the computer's
sound on a screen share from the Linux desktop app, served to the client by
`GET /api/share/config` as `linuxDesktopSystemAudio`. It only does anything in a
desktop build whose preload publishes `capabilities.linuxShareAudio`; see
`electron/lib/linux-share-audio.js`. From desktop 0.2.4 the shell feeds the bus
by LINKING each app's stream on PipeWire (pinned Proton games and native
PipeWire apps such as Flathub Spotify included, which 0.2.3 could not move) and
writes what it did per stream to `~/.config/pqp/logs/linux-share-audio.json`;
`docs/DESKTOP.md` §"Linux share audio: what is captured and what is not".
Global on purpose: the client asks the
config without a server and keeps one answer per page, so a per-server override
would be accepted and never read; the registry refuses one. Turn it on from
controles → interruptores; the page asks again before every share, so there is
no reload and no desktop update. The server half once went missing from
the merge that shipped the client (#866 into desktop 0.2.3);
`server/src/lib/flag-client-contract.test.ts` now fails when a field the client
reads from `/api/share/config`, or one a flag's `clientVia` names, is not on the
server.

Born as a flag (no old reader): `MAC_DESKTOP_SYSTEM_AUDIO`
(`mac_desktop_system_audio`, default **on**, **global only**; `false` / `0` / `off` is the kill switch), the computer's sound
on a screen share from the macOS desktop app (macOS 14.2+), served by
`GET /api/share/config` as `macDesktopSystemAudio`. Only does anything in a
desktop build whose preload publishes `capabilities.macShareAudio`; Chromium's
CoreAudio Tap does the capture with its own audio process excluded, and the Mac
asks the person for "System Audio Recording" the first time.
`docs/DESKTOP.md` §"macOS share audio". Global for the same reason as the Linux
flag: the client reads the config without a server. On by default (Rafael,
2026-11-05) because a Mac share should carry sound like the other platforms
(Windows 11, the phones); only Linux ships dark. Off, a Mac share is video only
and the picker says sound is not available yet. Turn it off from controles →
interruptores if the permission flow or the exclusion misbehaves; the page asks
again before every share, so there is no reload and no desktop update.

Born as a flag (no old reader): `DESKTOP_HIDDEN_VIDEO_PAUSE`
(`desktop_hidden_video_pause`, default off, **global only**, only `true` turns
the variable on), served by `GET /api/share/config` as
`desktopHiddenVideoPause`. The desktop app keeps its page "visible" when
minimised or hidden to the tray (background throttling is off so a call survives
an API restart), so it kept receiving every camera and screen share. On, the
client treats the shell's "minimised or hidden" like a hidden tab: remote video
stops after the usual ten seconds and resumes at once. Audio, the person's own
camera and share, watch party players and notifications are untouched; mesh
calls have no pause. It does nothing in a browser or in a desktop build without
`onWindowHiddenChange` (the shell half ships only with a desktop release).
Flipping it off reaches an open app at its next config refresh, at most about
ten minutes, and resumes its video.

Born as a flag (no old reader): `SHARE_SOUND_PROMOTION`
(`share_sound_promotion`, default **on**, **global only**, server only). A phone
that can only send its share's sound on the voice server (the iOS app) says so
on a new share in a mesh room (`audioNeedsSfu` on `set-sharing-screen`), and the
server moves the room, a DM call included, through the ordinary promotion so the
share goes out with its sound. Off returns before anything is read or logged:
the share stays on mesh, picture only, exactly as before. Global because a DM
call has no server to name. Read per share, so a flip takes effect on the next
share. `docs/voice-backends.md` §"The share-sound trigger".

Born as a flag (no old reader): `AUDIENCE_MODE` (`audience_mode`, default off,
**per server**), "Modo plateia" in voice calls (`docs/plans/AUDIENCE_MODE.md`):
somebody holding `MUTE_MEMBERS` or `MANAGE_CHANNELS` turns a running call into
a stage where only the staff and the people they let in can talk, enforced on
the SFU grant and the WebSocket. Served to the client by
`GET /api/voice/config?serverId=` as `audienceMode`, which only gates turning it
ON: a room already in audience mode shows its state and its off switch from the
room's own frames whatever the flag says. Off for a server is also the kill
switch: the 15 s audience sweep in `ws/voice.ts` switches off every session
still running there. Turn it on for one server with `PUT /api/admin/flag-overrides
{ key: "audience_mode", serverId, enabled: true }` or from controles →
interruptores; open tabs show the control on the next config refresh (focus or
10 min). `server/src/lib/flag-client-contract.test.ts` checks the served field,
the client reader and the dashboard note.

Born as flags (no old reader), both **off** and **per server**, for the "Watch
now" feature (`docs/plans/WATCH_NOW.md`):

- `WATCH_NOW_BANNER` (`watch_now_banner`): the "Assistir" banner over a text
  channel while somebody in the server shares a screen or a watch party is
  live. Client-only (the roster and `watch-party-update` frames it reads are
  sent either way). Served as `watchNowBanner` on `GET
  /api/live-hls/config?serverId=` (the deployment-wide answer, which a
  conversation reads, is the global value). Turn it on for one server:
  `PUT /api/admin/flag-overrides { key: "watch_now_banner", serverId, enabled: true }`;
  `enabled: null` returns to the default. Open tabs follow on the next config
  refresh (focus or 10 min).
- `STREAM_START_NOTIFICATIONS` (`stream_start_notifications`): the start-of-stream
  notice. The one that can interrupt people, so it is separate from the banner.
  Served as `streamStartNotifications` on the same config answer. Turn it on for
  one server: `PUT /api/admin/flag-overrides { key: "stream_start_notifications",
  serverId, enabled: true }`. Limits that hold with it on: the share must be
  stable for 20 s, one notice per channel per 30 min, a server above 200 members
  and every community notify only people who opted in for that server
  (`notifications.streamAlerts[serverId]`), at most 500 recipients per notice.
  `GET /api/admin/metrics` -> `streamAlerts` counts every stage and every
  reason a person was skipped. Decision code: `server/src/services/stream-alerts.ts`.

Born as a flag (no old reader): `DESKTOP_NOTIFY_DEFAULT_ON`
(`desktop_notify_default_on`, default off, **global only**), client-only. OS banners
were opt-in behind a switch that defaults to off (19 of 7,012 accounts had it on),
and one account default covered both DMs and servers. With the flag on, served as
`desktopNotifyDefaultOn` on `GET /api/push/config`:

- **Desktop app:** the banner switch reads ON until the person touches it
  (`notifications.desktopChosen`). The shell already auto-grants the permission.
- **Split defaults:** `notifications.dmDefault` (falls back to `default`, then
  "all") and `notifications.serverDefault` (falls back to `default`, then
  **"mentions"**), so a plain message in a server is not a banner by default.
  The legacy `default` keeps meaning both until a person sets either. Migrated on
  read, no `UPDATE`. A stored `default: "all"` does not count as a choice for
  servers: the client wrote it on every save, so it cannot be told apart from the
  initial value. Stream-start notices keep their old "all unless muted" reading.
- **Browser:** the first DM or mention that arrives while the tab is hidden, with
  the permission still undecided, leaves a one-time card ("Ativar notificações")
  for when the person comes back (`components/layout/notify-offer-hint.tsx`).
- **Server push:** `resolvePushLevel` honours an explicit `dmDefault` /
  `serverDefault`; an account that set neither resolves exactly as before.

Born as a flag (no old reader): `VOICE_NOTES` (`voice_notes`, default off,
**per server**), voice notes in chat. A note is an ordinary attachment plus a
`message_attachment_voice` side row; the flag is checked at mint against the
channel's own server (a conversation reads the global value), so off is the
kill switch for new notes while notes already sent stay readable. Served as
`voiceNotes` on `GET /api/attachments/config?serverId=`. Turn it on for one
server with `PUT /api/admin/flag-overrides { key: "voice_notes", serverId,
enabled: true }` or from controles → interruptores. The rules beside it (byte
budget per second, a note travels alone with no text) are in
`server/src/services/voice-notes.ts`.

Born as a flag (no old reader): `SOUNDBOARD` (`soundboard`, default off,
**per server**), the call soundboard. The migration grants `USE_SOUNDBOARD`
to `@everyone` on every server, so the bit alone would turn it on
everywhere; the flag is what goes on one server at a time. Read at the play
gate on every click (a flip mid-call silences the room, or opens it with no
rejoin), by the client for the call's button and the settings tab, and by
the upload, claim and rename routes
(403 when off; list and delete stay open). Served as `soundboard` on
`GET /api/voice/config?serverId=`. See `docs/SOUNDBOARD.md`.

Born as a flag (no old reader): `ATTACHMENT_PIN_COPY`
(`attachment_pin_copy`, default off, **per server**; a conversation reads the
global value). On, a file sent in a message is copied to a key no upload URL
was ever signed for, and the copy is what is checked and posted. A failed
copy refuses the file, never the message. Read at the send only, so a flip
reaches the next message and off leaves files already sent where they are.
Watch `attachmentPin` on `GET /api/admin/metrics` (per process since it
started: `refused` belongs at zero, `totalMs / copied` is the time added per
file) and the `attachments.pinFailed` log line. Turn it on only once every
API instance runs a build that has it.

Born as a flag (no old reader): `VOICE_NOTE_TRANSCRIPTION`
(`voice_note_transcription`, default off, **per server**), the text under a
voice note. It sends audio out of Brazil (Cloudflare Workers AI), so it goes
on one server first. Read at four places, all of which know the note's
server (a conversation reads the global value): the enqueue at send (eager
in conversations only), the worker right before it would call the provider
(a flip mid-queue drops the job with no call and no budget spent), the lazy
`POST /api/attachments/:id/transcript` (403 when off), and every read: **off
hides stored transcripts too**, so it is a kill switch and not just "stop
making new ones". Served as `voiceTranscription` on
`GET /api/attachments/config?serverId=`. Producing text also needs
`VOICE_STT_PROVIDER` and its key on the worker; without them a transcript
settles `unavailable`. The AAC playback copy of Opus notes is NOT behind this
flag: it runs for every webm/ogg note while `voice_notes` is on.

Born as a flag (no old reader): `NOTIFY_OPEN_CHANNEL` (`notify_open_channel`,
default off, **global only**), client-only. The server sends no `channel-activity`
for a channel a socket has open, so the open channel never raised an OS banner,
even with the window minimised behind a game. With the flag on, a
`message-broadcast` from somebody else in the open channel (or conversation)
goes through the ordinary banner path when the window is hidden, minimised or
without focus (`notifyOpenChannelWhileAway` in `client/src/lib/notifications.ts`):
levels, channel and server mutes, Do Not Disturb, blocked authors, the desktop
opt-in and the 10 s burst coalescing all apply. A window that is visible and
focused stays quiet, as before. Served as `notifyOpenChannel` on
`GET /api/push/config`; an open tab follows on the next config refresh (focus or
10 min). Global on purpose: that endpoint has no server in hand, so a
per-server override would never be read.

Born as a flag (no old reader): `SEND_FEWER_TRIPS` (`send_fewer_trips`, default
off, **global**, server-only), a message that reaches the others after fewer
trips to the database. A plain send in a server channel ran 16 statements one
after another before anybody else saw it. On, the reads that do not depend on
each other are asked together (`postChannelMessageAttempt` in
`server/src/ws/chat.ts`), the two that can only match a conversation are skipped
for a server channel, the author's nickname comes from the membership row the
permission check already read, and outgoing webhooks are queued after the
broadcast instead of before it. Every rule (access, permission, block, slow
mode, automod) is the same and is judged in the same order. Together means up
to three pooled connections for a moment, so it only happens while nobody waits
for one and half the pool is free (`poolHasRoom` in `server/src/db.ts`); in a
crowd the reads go one by one as before, still fewer in all. Pinned by `server/src/ws/send-fewer-trips.test.ts`.

Born as a flag (no old reader): `MENTION_IDS_FROM_DB` (`mention_ids_from_db`,
default off, **global**), role mentions that actually notify. `recordMentions`
always wrote `message_mentions` rows for the members of a mentioned role (the
badge after a refresh), but the live `channel-activity` `mention` flag and the
push recipient list matched the typed tokens against usernames only, so `@mods`
reached nobody while the message was fresh. With the flag on, `createMessage`
returns the ids the rows were written for (`mentionedUserIds`), the sending
instance reads the flag once, and both the local fan-out and the
`chat.activity` cluster frame carry the ids, so the sibling machine never
consults the flag and cannot disagree. The ids are unioned with the username
match, never replacing it; @everyone, @here, mute levels, DND, blocks and
membership are decided exactly as before. Off, the frame is byte for byte the
old one. Pinned on real Postgres with two instances on the bus by
`server/src/ws/role-mention-recipients.test.ts`.

Born as a flag (no old reader): `PUSH_ATTENTION_GATE` (`push_attention_gate`,
default off, **global only**), which decides whether an open connection silences
the phone. Off is the old rule: any socket anywhere in the cluster suppresses
every push (message, call ring, stream start), so a forgotten tab or a minimised
desktop window kept every phone quiet. On, the server pushes unless at least one
of the account's sockets is **foreground and not idle**. Foreground is the
client's own report, the `set-attention { foreground }` frame (web and desktop:
visible and focused, with a grace before "background"); idle is the old
`set-idle`. Both ride the status registry's cluster snapshot, so a socket on
api-a answers for a push decided on api-b. A socket that never sends
`set-attention` (every phone build today, every bundle from before the frame)
counts as **foreground unless idle**: iOS already reports idle when it goes to
the background, Android keeps today's behaviour until it sends the frame, and no
old client can start getting a push on top of its own banner. Global because
the decision is about a person's sockets and the DM and call paths have no
server. Read it on `GET /api/admin/metrics`: `product.pushAttentionPassed` counts
connected people the gate let through (zero while off), and
`product.pushSkipped.*.attentive_socket` replaces `live_socket` once it is on.
Decision code: `socketRefusal` in `server/src/services/push.ts` and
`socketIsAttentive` in `server/src/ws/status.ts`.

Staying environment-only, on purpose:

- **Boot-time wiring:** `CLUSTER_BUS`, `VOICE_REGISTRY`, `VOICE_REGISTRY_BATCH`,
  `WORKER_MODE`, `WS_COMPRESSION` (negotiated when the socket server is built),
  `PG_*`. Flipping these mid-process would leave half-built state.
- **`DB_BREAKER`:** the breaker guards the pool the flag store reads through. Its
  rollback must not depend on the database being reachable.
- **Auth and security gates:** `DEV_AUTH_BYPASS`, `LOAD_TEST_TOKEN`,
  `CHARACTER_ACCOUNTS_ENABLED`, `OUTGOING_WEBHOOKS_ALLOW_PRIVATE`,
  `LIVE_HLS_SIGNED_URLS`. A dashboard token must not be able to widen who can
  sign in or what is exposed.
- **`COMMUNITIES_ENABLED`:** changes the instance's legal category
  (`docs/CONTENT_SAFETY.md` §Communities). That should be a deliberate deploy,
  not a click.
- **Watch party master switches `LIVE_HLS_ENABLED` / `LIVE_HLS_LL`:** they need
  infrastructure configured beside them, and per-server availability is already
  live data (`servers.live_hls_enabled`, `servers.live_hls_ll_enabled`).
- **Anything that is not a boolean** (limits, URLs, allowlists, TTLs).

Per-server overrides exist only where every reader knows the server. The camera
switches, for example, are read by the egress side with no server in hand, so a
per-server value would make the config endpoint and the transcoder disagree.

## `party_newcomer_experience` (per server, client presentation only)

The newcomer's first minutes in a live watch party, behind one flag
(`PARTY_NEWCOMER_EXPERIENCE`, default off, `perServer: true`). The client learns
it from `GET /api/live-hls/config?serverId=` as `newcomerExperience` (absent on
an older API and on the deployment-wide answer, both read as off), through the
same store and refresh pass as `enabled` / `lowLatency`. Three behaviours, all
in the client (`client/src/lib/party-newcomer.ts`):

- **Phone layout**, for every seatless viewer of a live party on a narrow
  pane: the server rail leaves the flow (it returns over the page while the nav
  drawer is open) and the chat keeps a floor under the picture.
- **Context strip**, for an account whose first-run finished in the last 24 h
  (`preferences.onboardedAt`, or the session that just finished the wizard): one
  dismissible line, remembered in `pqp:party-newcomer-strip-2026-09`.
- **No get-the-app strip** for that same newcomer while the party is live.

Turn it on for one server from the dashboard (controles → interruptores, the
server's override) or `PUT /api/admin/flag-overrides
{ key: "party_newcomer_experience", serverId, enabled: true }` with the machine
token. For MoonKase's server, `serverId` is the id of the server whose community
slug or name is `moonkisticos`. `enabled: null` returns to the default. A tab
that is already open follows within the 10 minute config refresh or on focus.

## `live_preview` (per server, default off)

The signed-out live preview, born as a flag (`LIVE_PREVIEW`, only `true` turns
it on). A visitor with no account who opens a community's page or one of its
invites while a watch party is live can watch the film for a few minutes, then
is asked to sign up. Design, limits and the local test recipe:
`docs/WATCH_PARTY.md` §"Watching without an account".

- **Every reader knows the server.** The public community and invite reads
  resolve the server first; the start route reads the channel row; the playlist
  proxy re-checks the channel it serves on every fetch. So a per-server
  override is exact.
- **Off is byte for byte the old behaviour.** `GET /api/public/communities/:slug`
  and `GET /api/public/invites/:code` carry `livePreview: true` only while the
  flag is on for that server, and the three new public routes are not even
  matched while the flag is off everywhere (they answer the same 401 an unknown
  path does).
- **Also needs `COMMUNITIES_ENABLED`.** The flag never widens past communities.
- **And the host's opt-in, per party.** The flag only lets a community offer
  previews. Each party is previewable only once its host (or a co-host, or
  MANAGE_CHANNELS) turns "Prévia pública" on in its options, off by default.
  With the flag off, `GET /api/live-hls/config?serverId=` carries no
  `livePreview` and the switch is never drawn.
- **The numbers stay in the environment:** `LIVE_PREVIEW_SECONDS` (default 300,
  clamped to 30 to 3600) and `LIVE_PREVIEW_RESET_HOURS` (default 24).
- **Switching it off stops new previews at once, and running ones within the
  window.** The start route and the master playlist (fetched once per player)
  refuse straight away. A rendition poll is not re-checked, because the edge
  Worker shares one origin fetch per rung between preview viewers and members,
  so a preview-only refusal there would reach members. The bound for a player
  already running is its token's expiry: at most `LIVE_PREVIEW_SECONDS`.

Turn it on for one community: `PUT /api/admin/flag-overrides
{ key: "live_preview", serverId, enabled: true }`, or controles → interruptores.
`GET /api/admin/metrics` → `livePreview` counts windows started and resumed,
visitors sent to sign up, refusals by reason, and playlist answers served to a
preview token.

## `community_listing_nudge` (global, default on)

"Aparecer no diretório", once, to the owner of a community that has a public
address (`is_community`) and is not in the directory (`is_community_listed`).
Behind `COMMUNITY_LISTING_NUDGE` (`onUnlessOff`, so on unless `false`, `0` or
`off`), born as a flag. `GET /api/communities/listing-nudge` answers
`{ listingNudge: null }` while it is off, so turning it off live is invisible to
an open tab; with `COMMUNITIES_ENABLED` unset the route is 404 like every
communities route.

Who is asked (`findListingNudge` in `server/src/services/communities.ts`): the
owner only (listing is the owner's switch), of a room that is addressed, not
listed, not suspended, and passes the same quality bar the directory browses
with (3 people, a message from a person in the last 30 days, see
`DIRECTORY_MIN_HUMAN_MEMBERS` in `@pqp/shared`), so the card never invites an
empty shell. The biggest qualifying room when there are several. Asked once per
account: the client stamps `communityListingNudgeAt` in preferences when the
card paints, and the route reads it. The card's button lists the room in place;
nobody's setting changes without that click. Card rules: `docs/ONBOARDING.md`.

Turn it off from controles → interruptores or `PUT /api/admin/flags
{ key: "community_listing_nudge", enabled: false }`.

## `first_night_test` (global, default off)

An A/B test, not a feature switch: on, new accounts that arrive alone are split
in half at the end of the profile step, both halves are written to
`first_night_test`, and the test half gets a ready-made room with a link that
never expires and, when there is one, a call with people in it. Read by the
server on `GET` and `POST /api/onboarding/first-night`, which answer `active`;
the client is told nothing else, so the control half, an account that is not in
the test and the flag being off look the same to it. Off again puts everybody on
the ordinary first run at once and keeps the rows. It is deliberately not on
`GET /api/onboarding/config`: that answer is the same for everybody and the Rust
server mirrors it. Turn it on once and leave it; how to read it and how long it
takes: `docs/FIRST_NIGHT_TEST.md`.

## `newcomer_invite_moment` (global, client presentation only)

"Chama teus amigos pra cá". Behind `NEWCOMER_INVITE_MOMENT` (default off,
global, born as a flag). The client learns it from `GET /api/onboarding/config`
as `inviteMoment`, asked once the age gate has passed (every `/api` route is
403 before that) and again on every config refresh
(`client/src/lib/newcomer-invite.ts`). Two behaviours:

- **The strip.** In the arrival strip's slot, under a public community's
  channel or Baú header: one line and a **Chamar amigos** button that opens
  Criar sala with "Sala de {nome}" in the field. The dialog ends on the invite
  link and the pastes, tagged `?ref=chama`, so the joins it brings are counted
  apart in `server_members.join_ref`. Shown to an account whose first-run
  finished in the last 7 days, with no friends and no sent requests, that is in
  nothing but public communities it does not own (the QG it was placed in, or a
  streamer's community). Never over a live party or a watch-now strip.
  "Agora não" is remembered in `pqp:newcomer-invite-2026-10`.
- **The hub checklist stops counting the placed community.** The first-run
  card's "server" row is done only with a room of your own or a private one you
  were invited to (`ownRoomCount`). Before, the QG placement ticked it on the
  first request, so the only surface that offered Criar said there was nothing
  left to do.

Why, from production on 2026-10-10 (accounts created in the 14 days before):
organic accounts placed in the QG whose own room got a second member came back
the next day at 35%, invited accounts at 26%, and organic accounts with nobody
of their own at 12 to 13%. Half of the QG-only accounts did nothing at all and
3% of those came back. Measure it with Umami (`newcomer_invite_view`,
`newcomer_invite_click`, `newcomer_invite_dismiss`) and with
`SELECT COUNT(*) FROM server_members WHERE join_ref = 'chama'`.

Turn it on from controles → interruptores or `PUT /api/admin/flags
{ key: "newcomer_invite_moment", enabled: true }`. Open tabs follow on the next
config refresh (focus or 10 min).

## `discord_import_notice` (global, client presentation plus one read-only field)

"Veio do Discord? Traz teu servidor pra cá". Behind `DISCORD_IMPORT_NOTICE`
(default off, global, born as a flag). A strip in the arrival strip's slot, in
the **main text channel** (the first text channel) of a small, new server, for
somebody who can manage it, with one **Importar do Discord** button and an X.
The copy says nothing is deleted, here or on the Discord, and names only what
the import really copies (categories and channels, not members or messages).
Rules (`lib/discord-import-notice.ts`, all pinned by
`discord-import-notice.test.ts`): owner or Manage Server; the server was not
made by an import; created under 30 days ago, 20 members or fewer, 8 channels
or fewer (categories not counted); never in a conversation, in a voice or
other channel, over a live watch party or a live stream, during a call, or
while any other strip, corner card or attached hint holds the screen. Closing
it hides it for 14 days, it may then show **once more**, and a second close
ends it; pressing the button ends it for good. History is per user and server,
in the hints store (`pqp:discord-import-notice:<userId>:<serverId>`; nothing
persists on localhost unless `pqp:hints-persist` is `1`).

How the client learns two things:

- The flag: `GET /api/onboarding/config` as `discordImportNotice`, asked once the
  age gate has passed and on every config refresh, like `inviteMoment`.
- "Was this server made by an import?": `imported` on
  `GET /api/servers/:id/import-arrivals`, which the client already asks for
  managers. It is answered **only while this flag is on** (absent otherwise, and
  from an older API), independent of `discord_bring_crew`, and the client shows
  the strip only on an explicit `false`: an unknown answer shows nothing. With
  both flags off that route still reads nothing.

What the button opens depends on `discord_import_existing` for THAT server
(`GET /api/servers/:id/discord-import/config`, read once per server per load by
`lib/use-discord-import-existing.ts`; the card waits for the answer so it never
swaps wording). On: `openDiscordImport({ serverId })`, the additive merge dialog,
and the sentence says "We add your categories and channels here... Nothing
already here is deleted or changed, and your Discord stays as it is". Off, or a
failed read: `openDiscordImport()`, the create-new import (the hub's "Trazer do
Discord"), and the sentence says "We copy your categories and channels...
Nothing gets deleted, here or on your Discord". Neither sentence promises
people or messages. Measure with Umami: `discord_import_notice_view`, `_click`,
`_dismiss` (each with `existing`), against `server.discord_import` rows in
`audit_log`.

Turn it on from controles → interruptores or `PUT /api/admin/flags
{ key: "discord_import_notice", enabled: true }`. Open tabs follow on the next
config refresh (focus or 10 min). Merging this PR restarts the API
(`restarts-api`): it touches `server/` and `packages/shared`.

## `hint_diet` and `hint_budget` (global, client presentation only)

The two switches of the 2026-10-20 hints audit (`docs/ONBOARDING.md` §"The
diet and the quiet contexts"). Both born as flags, default off (`HINT_DIET`,
`HINT_BUDGET`, `exactTrue`), global (a hint belongs to a person's screen, and a
DM has no server to override it for). Merging changes nothing until one is
flipped. The client learns both from `GET /api/onboarding/config` as `hintDiet`
and `hintBudget`, asked once the age gate has passed and on every config refresh
(`client/src/lib/hint-config.ts`), so open tabs follow on their next focus.
Anything but an explicit `true` is off: an older API, a failed ask, a localhost
without the flag.

- **`hint_diet`: hide what repeats the app.** One list of ids
  (`HINT_DIET_IDS`, `lib/hint-diet.ts`): the What's new, cargos, shortcuts,
  Voz limpa and seasonal-look corner cards, the call dock ("controls moved"),
  watch party, music, music field, composer format and channel pin coach marks,
  and the owner empty channel's "Copiar convite" (the arrival banner carries
  it). It is checked where the queues read: `winningCornerHint` and
  `winningFeatureHint` skip a hidden id so the next card takes the slot,
  `isFeatureHintSeen` answers "seen" and `rememberFeatureHint` writes nothing.
  **Nothing is ever stored for a hidden hint**, so turning the flag off restores
  every card exactly as it was, even for an account that used the format bar
  meanwhile. Not on the list on purpose: the Música tile pip (spent by use), the
  Voz limpa NOVO dot, the QG invite, bringFriends, watchNow, the forum hint,
  the notify offer, the mobile beta card and the first-run checklist.
- **`hint_budget`: quiet contexts.** An unsolicited hint waits while voice is
  connected, an app or game session the person sits in is running, they are
  sharing or watching a share or a live watch party, the message composer has
  focus or a draft, or a modal dialog is open (`lib/hint-quiet.ts`, applied at
  the one place the winner is chosen, next to `campaignsYield` in `App.tsx`).
  **Waits, never drops**: nothing is stamped while a hint is held, so it shows
  when the context ends; an attached coach mark that is already up is held
  (the provider's `yielding`), not spent. Never held: real failures (mic
  fallback, audio health, stale chunk, sanctions), the update indicator,
  event notifications (DMs, reminders, a Baú post, the notify offer), the
  arrival banner, and the voice note transcription notice (consent). Not
  implemented yet, later changes of the audit: the global time budget, the queue
  merge, account-level seen state and a master switch.

Until the first answer arrives (or 2 s, or a failed ask) the queues hold every
unsolicited hint, so a card the diet hides cannot paint and stamp itself in the
moment before the flag lands.

Turn either on from controles → interruptores or `PUT /api/admin/flags
{ key: "hint_diet", enabled: true }` (same for `hint_budget`). Start with the
diet, which only hides. The budget is the one that can move a first-run funnel:
compare the QG's `arrival_*` impressions and joins before and after. Merging
this PR restarts the API (`restarts-api`): it touches `server/`. To check either
on localhost: a real browser there sees every card on every reload because
nothing persists (`lib/hints.ts`), so set `localStorage["pqp:hints-persist"] =
"1"` to make dismissals stick like production, and know that an automated
browser (`navigator.webdriver`, Playwright) never sees a hint at all.


## `redesign` (global, client presentation only)

The new look, built element by element (`docs/redesign/LOG.md`). Born as a
flag, default off (`REDESIGN`, `exactTrue`), global: a look belongs to the
person's screen, and a DM has no server to override it for. Served as
`redesign` on `GET /api/onboarding/config` and applied by
`client/src/lib/redesign.ts`, through the same loader as the hint switches.

The flag gives the layout to every look. The person's own switch, Settings >
Beta > Novo visual or the palette button on the rail (`pqp-redesign` on the
device), turns it off and on again there. With the flag off that key decides
nothing: the layout comes with the look `pqp` and the switch moves between
`pqp` and the look before it (`docs/THEMING.md`, stage 5.6). The switch is
named for what it does: "Layout novo" with the flag on, "Novo visual" (which
turns on "pqp (novo)") with it off. `?redesign=1` or
`?redesign=0` on the URL wins over everything until the page is reloaded
without it (the design council capture uses it). On, `<html>` carries
`data-redesign` and the `redesign:` Tailwind variant applies. Off, nothing on
screen differs.

**Who sees the switch while the flag is off.** Nobody who did not go looking:
only somebody who already chose on this device (so they can always go back), a
page opened with `?redesign=1`, or a browser unlocked by hand with the key the
`pqp` look uses:

```js
localStorage.setItem("pqp:look-preview", "1")   // then reopen Settings
```

**When a flip shows.** The answer arrives after sign-in, so every load used to
draw the old layout first and swap. Now the device keeps the last answer
(`pqp-redesign-flag`) and the boot script draws with it, in `/app` only. A flip,
on or off, reaches a person on their next load: if the answer arrives while the
loading screen is up it applies there, otherwise it is kept for the load after.
An open page never changes layout under somebody, so to undo a bad flip turn the
flag off and reload. A device with no kept answer gets a loading screen that is
neither layout and waits for the answer, two seconds at most.

Do not turn it on until the redesign has shipped. Merging the change that adds
it restarts the API (`restarts-api`): it touches `server/`.

## `conversations_home` and `conversations_home_phone_tabs` (global, client presentation only)

Conversas, the DM redesign: conversations become a first-class place instead of
an unlabeled icon at the top of the rail. Two switches, both born as flags,
default off, global (a conversation belongs to no server):

- `conversations_home` (`CONVERSATIONS_HOME`): on desktop and tablet web, the
  rail door is labelled "Conversas" and the people with unread conversations
  surface under it; its badge counts conversations, not messages. The list
  gets presence for friends, the preview, "digitando…", a Fixadas section,
  search and the Tudo / Não lidas / Grupos chips. Nova conversa lists friends
  before asking for a name. Ctrl/Cmd+K becomes the "ir pra" switcher (people,
  conversations, servers, channels) and message search moves to Ctrl/Cmd+F.
- `conversations_home_phone_tabs` (`CONVERSATIONS_HOME_PHONE_TABS`): on a
  phone-width web window, the server rail goes and a bottom bar
  Conversas / Servidores / Tu comes in. It opens on the last tab used; an
  account with no stored choice starts on Servidores, so nobody's habit moves
  until they move it. Only meaningful with `conversations_home` on: the route
  answers `phoneTabs: false` otherwise.

Every client reads both from `GET /api/dms/config` as
`{ home: boolean, phoneTabs: boolean }` (web: `client/src/lib/conversations-config.ts`,
asked once the age gate has passed and again on every config refresh). Anything
but an explicit `true` is off, so a client on an older API keeps today's layout.

How to judge it: `conversations` on `GET /api/admin/metrics`
(`server/src/services/conversation-metrics.ts`, the "Conversas" row under
produto on the dashboard). The primary number is `senders7d / activeSenders7d`,
the share of people who wrote anything this week that wrote in a conversation.
Read 14 days of baseline before the flip. Guardrails: `messages.byScope24h.server`
per active person, voice joins, watch party viewers. If those dip after the
phone tabs go on, turn `conversations_home_phone_tabs` off first; desktop stays.

Turn them on from controles → interruptores, or `PUT /api/admin/flags
{ key: "conversations_home", enabled: true }`. Open tabs follow on the next
config refresh (focus or 10 min).

## `forum_channels` (per server)

Forum channels: a channel type, `forum`, whose posts are thread channels with a
title, tags, pin, lock and resolved state (`docs/plans/FORUM_CHANNELS.md`, the
wire contract in `packages/shared/src/forums.ts`). Behind `FORUM_CHANNELS`
(default off, **per server**, born as a flag). Served as `enabled` on
`GET /api/forum/config?serverId=` (`server/src/lib/forum-config.ts`).

Off gates **creating**, never reading: `POST /api/servers/:id/channels` with
`type: "forum"` answers 403 `forum_channels_off`, and (from the forum server
PR) so does creating a post. Forums and posts that exist stay readable and
repliable, and staff actions on them keep working, so turning it off strands
nobody's writing. Nothing is hidden or deleted. A webhook on a forum follows
the same line: off, an execute that would make a post is 403 with nothing
written, and a `?thread_id=` reply into an existing post still lands
(`docs/BOT_SEND.md`, "Incoming webhooks into a forum").

The Discord import is the one reader with no server in hand (it creates the
server), so it asks the global value only: an import keeps flattening forums to
text channels until the flag is on globally.

Turn it on for one server with `PUT /api/admin/flag-overrides
{ key: "forum_channels", serverId, enabled: true }` or from controles →
interruptores; `enabled: null` returns to the default. Open tabs follow on the
next config refresh (focus or 10 min). Before it goes on anywhere real, the iOS
build that hides unknown channel types must be out, or a forum inside a
category is a dead row there. `server/src/lib/flag-client-contract.test.ts`
pins the route, the field and the create guard.

## `forum_announcement` (per server, client presentation only)

"O fórum abriu": a one-time corner card that tells the members of a server its
forum is live, with **Abrir o fórum** and **Agora não**. Behind
`FORUM_ANNOUNCEMENT` (default off, **per server**, born as a flag). Served as
`announce` on `GET /api/forum/config?serverId=` (`server/src/lib/forum-config.ts`),
which answers true only for a named server where `forum_channels` is on too, so
the card can never send people to a forum whose posts are paused.

Off is nothing at all: no card, nothing stored. On, the client still draws it
only for a member of that server who can see a forum channel there, is not on
it, has not closed it or opened the forum on that browser, and is not in a call,
a share, an app or a live party (`client/src/lib/forum-announcement.ts`,
`docs/ONBOARDING.md`). It is a campaign: turn it on for one server
(`PUT /api/admin/flag-overrides { key: "forum_announcement", serverId,
enabled: true }` or controles → interruptores), and off again (`enabled: null`)
once it has done its job. Open tabs follow on the next config refresh (focus or
10 min). `server/src/lib/flag-client-contract.test.ts` pins the field on both
sides; `server/src/api/forum-flag.test.ts` pins the answer with rows.

## `jam_channels` (per server)

Jam channels: a channel type, `jam`, whose posts are songs made of recorded
tracks that play together (`docs/JAM.md`, the wire contract in
`packages/shared/src/jam.ts`). Behind `JAM_CHANNELS` (default off, **per
server**, born as a flag). Served as `enabled` on
`GET /api/jam/config?serverId=` (`server/src/lib/jam-config.ts`), beside
`uploads` (object storage is configured here).

Off gates **creating and changing**, never reading: `POST
/api/servers/:id/channels` with `type: "jam"` answers 403 `jam_channels_off`,
and so does creating or editing a song, asking for an upload, adding or editing
a track, and voting. A jam and its songs stay readable and playable. The three
removals (delete a song, delete a track, take a vote back) keep working, so
turning it off freezes the feature without stranding a moderator or somebody's
own recording. Nothing is hidden or deleted.

Turn it on for one server with `PUT /api/admin/flag-overrides
{ key: "jam_channels", serverId, enabled: true }` or from controles →
interruptores; `enabled: null` returns to the default. Open tabs follow on the
next config refresh (focus or 10 min). Both phones leave a channel type they do
not know out of the list (iOS `isListed`, Android `drawable`), so a jam channel
is invisible there rather than a dead row. Before it goes on, the bucket's CORS
policy has to allow GET and PUT from the app's origin (`docs/ATTACHMENTS.md`
section 4), because the audio engine fetches the stems from the browser.
`server/src/lib/flag-client-contract.test.ts` pins the route, the field and the
create guard.

## `jam_public` (global, default off)

Public jams: songs anybody hears and watches at jam.pqp.gg without an account
(`docs/JAM_PUBLIC.md`, the wire contract in `packages/shared/src/jam-public.ts`).
Behind `JAM_PUBLIC` (only `true` turns it on), born as a flag. **Global**: a
standalone public jam has no server and the website's visitor has none either.

- **A legal category change.** Like `COMMUNITIES_ENABLED`, on is public content
  to the open web. It goes on when Rafael says so, after
  `docs/CONTENT_SAFETY.md` §"Public jams". One flag, no environment
  acknowledgement on top: the dashboard flip is the decision.
- **Served by** `GET /api/public/jams/config` -> `{ enabled }` and nothing else
  (unauthenticated, never reads `Authorization`, its own address bucket,
  `public, max-age=60`, 200 `{ enabled: false }` when off), and by
  `GET /api/jam-public/config` (signed in: `enabled`, what this account may do,
  whether storage is configured).
- **Off is dark.** Every other `/api/public/jams*` route is not matched (the
  401 an unknown path gets), every publishing write is 403 `jam_public_off`,
  a non-member loses public access to a channel's song, and nothing about
  `jam_channels` changes. The removals stay open (unpublish, a consent of
  `no`, unlike, deleting a track), so off never strands somebody's own content.
- **Read per request, nothing cached per process**, so a flip, an unpublish or
  a takedown is in the next answer on both API containers; a shared cache in
  front holds a list for at most 60 s and a song for 30 s.

Turn it on from controles → interruptores, or `PUT /api/admin/flags
{ key: "jam_public", enabled: true }`. Rollback is the same with `false`.
Pinned by `server/src/api/jam-public.test.ts` (with the flag as a row, the way
production sets it) and `server/src/lib/flag-client-contract.test.ts`.

## `jam_public_new_account_review` (global, default ON, a kill switch)

The hold on new accounts in public jams (`docs/JAM_PUBLIC.md` §"New accounts").
Today an account younger than `JAM_PUBLIC_MIN_ACCOUNT_AGE_HOURS` (default 72)
has its first public song held for an operator, its takes on public songs held
too, and `GET /api/jam-public/config` says `publishing: "review"`. All of that is
one computation, `standingOf()` in `server/src/services/jam-public.ts`; this
flag is the only thing that decides whether it may answer "young".

- **Default ON, today's behaviour byte for byte.** The environment default
  `JAM_PUBLIC_NEW_ACCOUNT_REVIEW` is on unless it says `false`, `0` or `off`, so
  production and every self-host change nothing until a row says otherwise.
  `JAM_PUBLIC_MIN_ACCOUNT_AGE_HOURS` still sets the hours while it is on.
- **Off:** no account is young for public jams. A first public song and a take go
  straight out (subject to everything else below), and the config answers
  `open`.
- **What it does not touch, off or on:** the report auto-hide
  (`JAM_PUBLIC_REPORTS_TO_HIDE`), the cover and video scans, operator blocks,
  deleted accounts, server bans, the per-day rate limits, and auto-accept's other
  gates. Songs and takes already pending when it goes off stay pending: an
  operator still approves them from the queue. Flipping it back on holds the next
  first publish and the next take again; nothing already out is pulled back.
- **Global, read per request**, nothing cached per process, so a flip is in the
  next answer on both API containers. It does not replace `jam_public`: with
  `jam_public` off nothing publishes at all, whatever this one says.

Flip it from controles → interruptores, or `PUT /api/admin/flags
{ key: "jam_public_new_account_review", enabled: false }`. Rollback is the same
with `true`, or deleting the row to follow the variable again. Pinned by
`server/src/api/jam-public.test.ts` (the flag as a row, the way production sets
it: on, off, pending items surviving a flip, and three reports still hiding a
song with it off) and the old-reader table in `server/src/lib/flags.test.ts`.

## `jam_announcement` (global, default off, client presentation only)

"A Jam abriu": a one-time corner card that tells people already on pqp that
public jams exist, with **Ouvir uma jam** (opens the most heard public jam in
the app and plays it; **Começar uma jam** instead when nothing is public yet)
and **Agora não**. Behind `JAM_ANNOUNCEMENT` (only `true` turns it on), born as
a flag. **Global**, like `jam_public`: a public jam belongs to no server.

- **The second step of the launch.** `jam_public` goes on first and is watched
  (the review queue, the reports) for a day or two; this one goes on after, with
  the What's New post and the QG post. Rollback is its own flag, off again once
  it has done its job.
- **Served as** `announce` on `GET /api/jam-public/config` (signed in), which
  answers true only while `jam_public` is on too, so the card can never point at
  a door that is shut (`jamAnnouncementEnabled` in
  `server/src/lib/jam-public-config.ts`). The client reads it through
  `client/src/lib/jam-public-store.ts`.
- **Off is nothing at all**: no card, nothing stored. On, the client draws it
  once per browser for anybody signed in who is not in a call, a share, an app,
  over a live party or the watch-now strip, not while the arrival strip is up and
  not already in Jam (`client/src/lib/jam-announcement.ts`,
  `docs/ONBOARDING.md`). Open tabs follow on the next config refresh (focus or
  10 min).
- **Not behind it**: the Jam door in the Communities directory
  (`docs/ONBOARDING.md`, "Jam door"). It follows `jam_public` alone, so it stays
  after the card is gone and after this flag is turned off.
- Umami (hosted only): `jam_news_view`, `jam_news_click`, `jam_news_dismiss`.

Turn it on from controles → interruptores, or `PUT /api/admin/flags
{ key: "jam_announcement", enabled: true }`. Pinned by
`server/src/api/jam-announcement-flag.test.ts` (with the flag as a row, the way
production sets it) and `server/src/lib/flag-client-contract.test.ts`.

## `jam_site_inbox` (global, default off, the site's inbox and the chrome-less Jam view)

"The way back" for someone who came to jam (`docs/JAM_SITE.md`, "Your Jam on the
site"): the `jam.pqp.gg` header badge, the line at the top of the home ("Fulana
mandou uma parte de voz pra 'Fim de tarde'. Ouvir"), **Tuas músicas** drawn by the
site itself, and, in the app, a Jam link that shows only the Jam (no rail, no
Amigos, no first-run cards) to an account that was created from the site. Behind
`JAM_SITE_INBOX` (only `true` turns it on), born as a flag. **Global**, like
`jam_public`, which it also needs: `jamSiteInboxEnabled()` is
`jamPublicEnabled() && isEnabled("jam_site_inbox")`, so it can never point at a
door that is shut.

- **Served as** `inbox` on `GET /api/public/jams/config` (the site) and
  `siteInbox` plus `siteOrigin` on `GET /api/jam-public/config` (signed in).
  `siteOrigin` is `users.jam_site_origin_at`, set once from the first-touch
  acquisition's `site: "jam"`, and is only read with the flag on.
- **What it adds on the server**: `POST /api/jam-site/session` (the account, 404
  while off) mints a **read-only token** (seven days, HMAC, revocable: it carries the account's `jam_site_token_epoch`, which
  sign-out, a block and a deletion bump), `POST /api/jam-site/signout` and `/revoke` (sign-out), and
  `GET /api/jam-site/inbox` (that token as the Bearer, answered before the Bearer
  resolution, not matched while off) lists what is waiting, the songs, the parts
  sent and where each stands, and the open answers. Nothing else accepts the token.
- **Off is exactly today**: both routes unmatched or 404, no `siteInbox`, the site
  draws no badge and its account chip opens "Tuas músicas" in the app, no link carries
  `site=jam`, nothing is written to `jam_site_origin_at`, the app never enters the Jam
  view for a Jam link and never shows a holding screen for one.
- **No email and no push** in this flag. What it would take is in the PR that
  added it.

Turn it on from controles → interruptores, or `PUT /api/admin/flags
{ key: "jam_site_inbox", enabled: true }`. Pinned by
`server/src/api/jam-site-inbox.test.ts` (with the flag as a row, the way production
sets it) and `server/src/lib/flag-client-contract.test.ts`.

## `jam_teaser` (global, default off, client presentation plus a list)

The Jam beta list (`docs/JAM_BETA.md`): beats 1 and 2 of the launch campaign.
A corner card "Em breve", one popup with two questions ("O que tu toca?", and
for somebody who runs a server "Quer a Jam num servidor teu?"), the closed
`jam.pqp.gg` page ("Falta a tua parte") and a Ctrl/Cmd+K row. Behind
`JAM_TEASER` (only `true` turns it on), born as a flag. **Global**: the list is
about the account, and the public site's visitor has no server.

- **It does not turn Jam on for anybody.** A row is a `request` (the person owns
  the server, or holds MANAGE_CHANNELS or MANAGE_SERVER there, and named it) or
  an `interest` (everybody else, and an owner who chose the QG). Jam is still
  switched on by hand, per server (`jam_channels`), and the operator reads the
  list at `GET /api/admin/jam-beta` (the machine token).
- **Served as** `teaser` on `GET /api/jam-public/config` (signed in) and on
  `GET /api/public/jams/config` (the site), and as `enabled` on
  `GET /api/jam-beta` (the caller's own row). Unlike `announce` it is NOT tied to
  `jam_public`: the list exists to be joined before public jams open.
- **Off is exactly today**: no card, no row in the Ctrl/Cmd+K switcher, the
  write route answers 404, and the closed site page is "A jam ainda não abriu"
  unchanged. Open tabs follow on the next config refresh.
- **The card stops by itself** when the account is on the list, is in a server
  where `jam_channels` is on, or `jam_announcement` is on (the launch card takes
  over), and it is stamped once per account (`jamTeaserAt`, a preference).
- Umami (hosted only): `jam_teaser_view`, `jam_teaser_click`, `jam_teaser_dismiss`.

Turn it on from controles → interruptores, or `PUT /api/admin/flags
{ key: "jam_teaser", enabled: true }`. Pinned by
`server/src/api/jam-beta.test.ts` and `server/src/lib/flag-client-contract.test.ts`.
## `jam_beta_notice` (per server, default off, client presentation and the owner's notice)

Also the gate on telling the owner (`docs/JAM_BETA.md`, "Telling the owner"): an
operator write of `jam_channels` or `jam_beta_notice` for a server approves that
server's Jam beta `request` rows, and notifies them ("A Jam chegou no {servidor}":
socket frame, push, durable card) only while this flag is on for the server. Off,
the approval is recorded and nobody is told; turning it on later tells them. No
second flag.

"A Jam tá no {servidor}": the one-time corner card of the Jam closed beta, the
per-server moment BEFORE the public launch (`docs/ONBOARDING.md`, row "A Jam tá
no {servidor} (beta)"). Behind `JAM_BETA_NOTICE` (only `true` turns it on), born
as a flag, **per server**. The operator turns it on for the few chosen servers
beside `jam_channels`; the public launch flags (`jam_public`,
`jam_announcement`) stay off meanwhile.

- **Served as** `betaNotice` on `GET /api/jam/config?serverId=` (the config the
  "Criar Jam" row already reads, so no new request), true only where
  `jam_channels` is on for that server too and only for a named server
  (`jamConfigForServer` in `server/src/lib/jam-config.ts`). A global row never
  turns it on without a server.
- **Off is nothing at all**: no card, nothing stored. On, a member sees it once
  per person per browser per server: "Abrir a Jam" when a jam channel exists,
  "Criar a Jam" (the existing confirmation) for somebody who may create one and
  there is none, nothing for a member who cannot until a channel exists.
- **The public launch retires it.** With `jam_announcement` on (served as
  `announce`, only ever beside `jam_public`) this card never shows, for
  anybody, so no person gets "A Jam tá no X" and "A Jam abriu" back to back.
  Turn it off per server when the launch goes out.
- Neither phone app reads `betaNotice` or draws the card.

Turn it on from controles → interruptores (per server override), or `PUT
/api/admin/flag-overrides { key: "jam_beta_notice", serverId, enabled: true }`.
Pinned by `server/src/api/jam-beta-notice-flag.test.ts` (with rows, the way
production sets it) and `server/src/lib/flag-client-contract.test.ts`.

## `jam_funnel_events` (global, default off, restarts nothing)

The Jam beta's event log (`docs/JAM_BETA.md`, "Where people stop"): the table
`jam_funnel_events`, one row per step from "an owner was told" to "a second
person sent a part". Behind `JAM_FUNNEL_EVENTS` (only `true` turns it on), born
as a flag, **global**: it is about the beta as a whole and the client's first
steps (the teaser card) have no server.

- **Served as** `funnel` on `GET /api/jam-public/config` (signed in), so the
  client sends nothing while it is off. The server checks the flag on every
  write too.
- **Off is nothing**: `POST /api/jam/funnel` answers 204 and drops, the four
  server-side writers (`beta_signup`, `owner_notice_sent`, `channel_created`,
  `part_sent`) return before touching the database, and the client never sends.
  An open tab follows on the next config refresh.
- **What it holds**: a step name from a fixed list, an account and a server
  (both nullable), a few enumerated props. No free text, no content, no IP, no
  user agent. Rows older than 90 days are deleted daily whatever the flag says.
- **Read it** at `GET /api/admin/jam-funnel?days=14` (machine token). The read
  works with the flag off too and says `enabled: false`.

Turn it on from controles → interruptores, or `PUT /api/admin/flags
{ key: "jam_funnel_events", enabled: true }`. Pinned by
`server/src/api/jam-funnel.test.ts` (with the flag as a row and the cluster bus
on) and `server/src/lib/flag-client-contract.test.ts`.

## `jam_public_default_in_communities` (global, default off, restarts nothing)

The start sheet's "Aparecer no jam.pqp.gg" switch for a channel song starts ON in a public
community's channel (`docs/JAM_PUBLIC.md`, "The start sheet's switch"). Behind
`JAM_PUBLIC_DEFAULT_IN_COMMUNITIES` (only `true` turns it on), **global**, and it rides on
`jam_public`: with that off nothing is offered at all.

- **Served as** `defaultInCommunities` on `GET /api/jam-public/config`, only ever true beside
  `enabled`. The per-channel answer (does the sheet draw the switch here, does it start on) is
  `GET /api/jam-public/channel-offer`; the client draws what it is told.
- **Off is the switch drawn and starting off** wherever `jam_public` is on and the channel is one
  @everyone can view: nobody who just presses Start publishes anything. A private channel never offers
  it, flag or not, and no publish route accepts a song from such a channel. A song with an artist (a cover) is
  treated exactly like an original.
- **On** changes only the starting position, and only in a public community (an address, not
  suspended, `COMMUNITIES_ENABLED`). The person's own last choice per server still wins, and the
  publish keeps every rule of the ordinary path (consent, scans, new-account review, limits).
- **Turning it off later** changes the default of the next sheet; songs already published stay.

Turn it on from controles → interruptores, or `PUT /api/admin/flags
{ key: "jam_public_default_in_communities", enabled: true }`. Pinned by
`server/src/api/jam-public-default.test.ts` (with the flag as a row, the rule table and the
never-publish-private rule) and `server/src/lib/flag-client-contract.test.ts`.

## `jam_phone_video` (global, default off, client presentation, restarts nothing)

Video from the phone's Jam studio (iOS now, Android when it lands). Behind
`JAM_PHONE_VIDEO` (only `true` turns it on), born as a flag, **global**: it is
about which app builds offer the choice, not one server's.

- **Served as** `phoneVideo` on `GET /api/jam/config` (the answer the studio
  already reads for `enabled` and `uploads`). Absent, from an older API, is off.
  The phone offers the choice only when `enabled`, `uploads` and `phoneVideo` are
  all true.
- **What it gates**: the "Só áudio / Áudio e vídeo" control before a take, the
  camera (asked only when video is chosen), the self-view, the video in the
  review and the video upload with the part (`docs/JAM_PHONE_VIDEO.md`).
- **What it does not gate**: the server. A track's video upload is the same
  ticket, PUT and claim the web studio uses, so turning the flag off deletes
  nothing and refuses nothing; it only takes the choice out of the app. Parts
  already sent with a video keep playing.
- **Off is exactly today**: the studio is audio only and never touches the
  camera or its permission.

Turn it on from controles → interruptores, or `PUT /api/admin/flags
{ key: "jam_phone_video", enabled: true }`, after the clap test on a real device.
Pinned by `server/src/api/jam-phone-video-flag.test.ts` (with the flag as a row,
the way production sets it) and `server/src/lib/flag-client-contract.test.ts`.

## `jam_take_notices` (global, default ON, a kill switch)

Notices about parts sent to public jams (`docs/JAM_PUBLIC.md` §"Telling the
starter"): the starter hears that a stranger's part is waiting (a card in the app,
a live frame, a push for a closed phone), and the sender hears when it is accepted
or refused. A burst on one song is one item with a count. Behind
`JAM_TAKE_NOTICES`, on unless it says `false`, `0` or `off`.

- **Why on by default:** strictly additive. A card in the corner the person can
  dismiss, a frame old clients ignore (a distinct frame type), and at most one
  push per song per half hour, which respects DND, an explicit mute, a live socket
  and blocks. It answers the launch test's N1; leaving it dark would ship the
  bug it fixes.
- **Off:** nothing is written to `jam_take_notices`, no decision frame, no push,
  `GET /api/jam-public/notices` answers `{ notices: [] }`, and **no live
  `jam-public-notice` of kind `take` is sent to the starter either** (the frame
  is the live half of the item, and an online starter used to get the toast the
  card replaces; off now means no card, no toast and no push, with no half-state).
  The strip does not trail the song: the web re-reads the inbox when a frame says
  a song the viewer started changed (`jam-public-store.ts`, debounced, one read in
  flight and at most one queued). What it
  does NOT touch: the "N partes esperando tua
  resposta" block on the song, the wall's row and tile pill and the Communities row
  (they read the inbox), and the `needs` rule (a pending take no longer fills what
  a song asks for), which are not notices.
- **Global**, read per request on every API machine; a flip crosses the cluster bus.
- **Rollback:** `PUT /api/admin/flags { key: "jam_take_notices", enabled: false }`
  or controles → interruptores.

Pinned by `server/src/api/jam-take-notices.test.ts` (the flag as a row, both
states), `server/src/ws/jam-take-notices-cluster.test.ts` (two instances on the
Postgres bus, off crossing the bus) and `server/src/api/jam-frame-coherence.test.ts`
(two real API processes and real sockets: with the flag off no notice frame reaches
the starter on either machine, on again it does).

## `jam_audio_copy` (global, default off, restarts nothing)

The Opus listening copy of jam stems (`docs/JAM_ENGINE.md` §"The listening copy"):
the worker makes a 64 kbps Opus copy of every FLAC stem, and the places that only
LISTEN (the public site, jam.pqp.gg, the in-app public view and a conversation's Jam card) download it
instead of the FLAC, about a sixth of the bytes. Behind `JAM_AUDIO_COPY` (only
`true` turns it on), born as a flag. **Global**, like `jam_public`: a public jam
belongs to no server.

- **Off is today's behaviour, byte for byte.** Nothing is enqueued when a track is
  added, the backfill does nothing, `runnableSpeechJobKinds` leaves the kind out
  (so even with libopus a worker never claims it and its rows wait untouched), and
  no read carries `audioSources`: not for a copy that exists, not for anyone. The
  flag is the only off switch; there is no second one to forget.
- **On** does four things. A new FLAC stem queues its copy in the transaction that
  inserts it (a lossy original queues none). The one-minute `jam-audio-copy-backfill`
  job queues the stems that exist already, newest first and the tracks of public
  songs first, at most `JAM_AUDIO_COPY_BACKFILL_PER_MINUTE` a pass (default 5; `0`
  pauses the backfill and leaves new tracks queueing) and never more than ten
  waiting or running. A worker whose ffmpeg has libopus claims one at a time, in a
  lane of its own. And a read that serves listeners (`GET /api/public/jams/:id`,
  and `GET /api/jam-songs/:id` for somebody who is not in the channel) adds
  `audioSources` to a track whose copy is confirmed: the copy first, the original
  last.
- **The client needs no rebuild.** It chooses from the data
  (`client/src/lib/jam-listen-copy.ts`): with no `audioSources` it loads the FLAC as
  always. Open tabs pick the flip up on their next song read (the public song read
  is cached 30 s at the edge).
- **Never blocks playback.** A copy that is missing, failed, still queued, 404s or
  will not decode falls back to the FLAC per stem; a decode failure also stops the
  rest of that page trying copies. The studio never asks for a copy: it records
  against, and exports from, the FLAC.
- **Turning it off stops everything within one flag TTL** (10 s, or at once over
  the cluster bus): the next read has no copies, the next claim skips the kind, a
  job claimed a moment before the flip is dropped at its first step (one already
  encoding finishes, and its copy is simply not offered), and the backfill's pass is a
  no-op. Copies already made stay in the bucket and on their rows (deleted with
  their track), so turning it on again does not make them twice. To pause only the
  backfill, set `JAM_AUDIO_COPY_BACKFILL_PER_MINUTE=0` on the worker (restarts it).
- **Watch** `jamAudioCopy` on `GET /api/admin/metrics`: `failed` belongs at 0 (every
  one also logged `jamAudioCopy.failed` with its reason; the stem still plays from
  its FLAC), `queue.oldestQueuedSeconds` climbing with `enabled: true` means no
  worker with libopus is claiming, `waiting` is the backfill's progress, and
  `bytes` is the saving over the stems that have a copy.

Turn it on from controles → interruptores, or `PUT /api/admin/flags
{ key: "jam_audio_copy", enabled: true }`, and only after the worker image that
carries ffmpeg's libopus is deployed (the API image never makes a copy). Rollout
steps: `docs/JAM_ENGINE.md` §"Rolling it out". Pinned by
`server/src/api/jam-audio-copy.test.ts` (the flag as a row, both states, on a real
Postgres), `server/src/speech/audio-copy.test.ts` (real ffmpeg) and the old-reader
table in `server/src/lib/flags.test.ts`.

## `apps` (per server)

The apps platform: small interactive things (Locadora, a game room) that a person
starts in a text or voice channel and others join from a live card in the
timeline. Behind `APPS` (default off, **per server**, born as a flag). It is the
first of the platform's gates: an app is also released by the operator per server
(`server_apps.operator_enabled`, or for every server at once with the app's `default_operator_enabled`, see `docs/APPS.md` §"The operator's release"), and Locadora needs `emulator_room` on top.

Off means nothing renders and every apps route answers 404, except
`GET /api/apps/config?serverId=` (`enabled`), which answers `{ enabled: false }`
so a client hides the launcher without a 404 storm. See `docs/APPS.md`
§"Availability" for the full list of gates and the reason each one gives.
Turning it off for a server ends that server's live sessions on the next
sweep (the session engine).

Turn it on for one server with `PUT /api/admin/flag-overrides
{ key: "apps", serverId, enabled: true }` or from controles → interruptores,
and only after the rest of the platform is in.

## `app_pane_layout_v2` (global, default on)

The layout of the column beside a running app (`APP_PANE_LAYOUT_V2`, default
**on**, global, only `off` / `false` / `0` turns it off). On: the call keeps
its one set of controls in the column with it (the call dock in the composer
stands down there), "Mais" takes what does not fit one row, a share picture is a
16:9 tile at most half the column, the page header stays up, and the strip
carries a Chat toggle (Cmd/Ctrl+Shift+.) that puts the chat away. The column
is a share of the body (360 to 560 px) the person can drag, a drawer on a
narrow desktop window, and the strip carries the one "Entrar na call". Off: the
column is the old 300 px one with the call docked into the composer. The share
sync with the app (the bridge's `share` push) and the labels are not behind it. A kill
switch for a relayout of the call surface, so it is global: it is about the web
client, not a server, and a client reads it on its next config refresh with no
reload. Served as `paneLayoutV2` on `GET /api/apps/config?serverId=`; an API
from before the flag sends nothing, which the client reads as on. See
`docs/APPS.md` §"In the client", "The strip and the pane".

## `locadora_share` (per server)

Whether an app of `category: "emulator"` (Locadora) may share its game pane and
admit spectators, so people can watch a game that is running (`LOCADORA_SHARE`,
default **off**, per server). A running game shown to other people is an open
legal question (`docs/EMULATOR_ROOM.md` item 6), so this stays off until the
lawyer's written answer (Legal Gate L1b). Every other app shares through the
ordinary path and never reads it. Read by `appShareAllowed` in
`server/src/apps/availability.ts`, served per app as `shareAllowed` on
`GET /api/apps/config`. It does nothing while `apps` is off.

## `locadora_save_sync` (per server)

Saves na conta: Locadora copies a person's battery saves and save states (and a
small picture of each) to their account, so the same game on another device
picks up where they stopped. Never the game file, its name or its title
(`LOCADORA_SAVE_SYNC`, default **off**, per server, only `true` turns it on). It
amends rule 7 of `docs/EMULATOR_ROOM.md`, so it waits for Rafael's go and the
one-line lawyer check there (item 9). Read by `saveContext` in
`server/src/apps/locadora-saves.ts` for the server of the session a request names,
on every route under `/api/apps/pqp-locadora/saves`, and served per app as
`saveSync` on `GET /api/apps/config` (true only for Locadora), which the join
sheet reads. Needs `apps`, `emulator_room` and the attachments bucket (`S3_*`);
without any of them every route is a 404 and the app says the saves stay on the
device. Off after being on: nothing new goes up, and an account that used it in
the last 30 days can still take its saves back and delete them. The daily
retention sweep runs whatever the flag says. Before turning it on anywhere, the
bucket's CORS must allow GET and PUT from the web origin (the page fetches the
presigned URLs itself).

## `emulator_room` (per server)

The emulator room: a window in the server menu where a person opens a game
**from their own disk** in an emulator that runs in their browser. Behind
`EMULATOR_ROOM` (default off, **per server**, born as a flag). Served as `enabled`
on `GET /api/emulator/config?serverId=` (`server/src/lib/emulator-config.ts`).
That route is the whole server side: no route sees a game file. **Do not turn it
on before the lawyer review in `docs/EMULATOR_ROOM.md` is done.** Off, the menu
item is gone and nothing else changes.

## `stories` (per server) and `stories_friends` (global)

Stories: a photo, a video of up to 30 s or a text card that lives for 24 h
(`packages/shared/src/stories.ts` is the contract). Two flags, both born as
flags and both default **off**:

- **`stories`** (`STORIES`, per server) is every server audience: the strip at
  the top of a server's channel list, posting to that server, and every route
  under `/api/servers/:serverId/stories`. Off for a server, its routes answer
  404 and its strip `{ "enabled": false }`, so clients hide it without a 404
  storm. QG goes first, by its override.
- **`stories_friends`** (`STORIES_FRIENDS`, global) is the friends audience: the
  strip at the top of Conversas and posting to Amigos. It stays off until the
  Conversas redesign lands and the per-server run has been judged, because the
  friends audience crosses servers.

Turning either off **deletes nothing** and does not stop the expiry sweep: the
media of a story posted while it was on is still deleted a minute after the
story's 24 h, because that promise does not depend on a flag. Turning it back
on brings back whatever has not expired yet.

Turn the QG on from controles → interruptores (the server's override) or
`PUT /api/admin/flag-overrides { key: "stories", serverId, enabled: true }`;
friends with `PUT /api/admin/flags { key: "stories_friends", enabled: true }`.
Clients read `GET /api/stories/config[?serverId=]` and the strips themselves.

## `custom_bots` and `bot_test_chat` (per server)

Server bots: one AI bot per server that members talk to in chat
(`docs/plans/CUSTOM_BOTS.md`). Both flags were born as flags and both default
**off**.

- **`custom_bots`** (`CUSTOM_BOTS`) is the whole feature. Clients read
  `enabled` on `GET /api/bots/config?serverId=`. Off for a server: the settings
  tab and the member list row are hidden, creating a bot or switching one on
  answers 403 `bots_disabled`, and no bot answers, welcomes or reminds there.
  The runner reads the flag again before each model call, so off also silences
  a reply already queued. Staff can still edit or switch off a bot that exists.
- **`bot_test_chat`** (`BOT_TEST_CHAT`) is the wizard's practice chat. Every
  turn is a model call, so it is separate.

Off everywhere (the default) costs nothing: a chat message never reaches the
database for bots, and the run poller and the reminder job return before they
query. Off is a rollout switch, not a verdict, so it **deletes nothing**: a
reminder that falls due while its server is off waits and goes out when the
flag comes back. More than six hours late, it does not post: a repeating one
moves on to its next slot, and a one-off is dropped.

Turn one server on with `PUT /api/admin/flag-overrides { key: "custom_bots",
serverId, enabled: true }` or from controles → interruptores, then
`bot_test_chat` the same way. Production also needs `ANTHROPIC_API_KEY`: with
no model offered, the config answers `enabled: false` whatever the flag says.


## `apps_landing` (global, default off)

The front door of pqp Apps: `pqp.gg/apps`, `pqp.gg/apps/locadora` and the short
link `pqp.gg/locadora`. Behind `APPS_LANDING` (only `true` turns it on), born as
a flag. **Global**, because a visitor has no server and the page is the same for
everyone; it is also independent of `apps` (the per-server platform switch): it
decides only whether the shop window exists, not whether anything can be opened.

- **Served by** `GET /api/public/apps/config` -> `{ enabled }` and nothing
  else. Unauthenticated (never reads `Authorization`, so a dead token cannot
  veto it), its own address bucket under the anon backstop, `public,
  max-age=60`. Off answers 200 `{ enabled: false }`, never 404.
- **Off is dark.** The three client routes redirect to `/` (`AppsRoute`, which
  also treats a failed or unreadable answer as off, like the donation page and
  the communities band), nothing in the site links to them (this change adds no link at all; the pages
  are for outreach and the short link), the Pages
  middleware answers them with a redirect to `/` once it has read `enabled:
  false`, and the sitemap does not list them. Reaching `/apps` on an older API
  that has no such route is the same as off.
- **On.** The edge injects the page's title, description, canonical, Open Graph
  and Twitter tags (`client/src/lib/apps-meta.ts`, in the visitor's language,
  with `hreflang`).
- **Measurement is the spec's, nothing more.** One closed Umami event through
  `track()` (`apps_door_view`), no properties, no ids. The Google Ads tag does
  not load on `/apps*` or `/locadora*` (decision D3, see
  `lib/google-ads-tag.ts`).
- **Sitemap.** Not listed on purpose: the sitemap is built into the bundle and
  this flag is runtime, so a listed page could answer a redirect. List the three
  paths (`EXTRA_PAGES` in `lib/sitemap-pages.ts`) once the flag is on for good.

Turn it on: controles -> interruptores, or `PUT /api/admin/flags { key:
"apps_landing", enabled: true }` with the machine token. An open tab follows
within the config refresh (a page reads it when it loads); the edge within a minute.


## `locadora_guest` (global, default off)

Locadora without an account: `pqp.gg/locadora/jogar` (and the same page at
`pqp.gg/apps/locadora/play`), with no age question and nothing collected; the
`/apps/locadora` door ("Botar a fita" opens the picker, or a file is dropped,
and the player opens with it already in), "Jogar agora" on the hub's Locadora
card, and the sign-up card inside the player. Behind
`LOCADORA_GUEST` (only `true` turns it on). **Global**: a guest has no server,
no account and no session row.

- **Served by** the same `GET /api/public/apps/config`, as `guest`, beside the
  app's slice of its stored built manifest (`locadora`: bundle URL, assets and
  their hashes, capabilities, caps). `guest` is true only when `apps_landing`
  is on too, `APPS_ORIGIN` is set and Locadora is released (`apps.status =
  'live'`, `global_enabled`, a valid manifest): `publicAppsConfig` in
  `server/src/apps/public-config.ts`. That one database read is memoised per
  process for a minute (ten seconds after a failure) and a failure is "no
  guest", never an error.
- **Off is dark**: both paths redirect to `/` in the router and, once it has
  read `guest: false`, with a 302 at the Pages edge; the landing's big
  "Botar a fita" becomes the sign-up and nothing says there is no sign-up.
- **What it is not.** No server session, no socket, no cookie, no id: the frame
  host runs a session that lives in the page (`client/src/lib/apps/guest-session.ts`),
  the shelf and saves are in the browser's own guest store (`guest:pqp-locadora`,
  apart from any account's), the game file never leaves the device (the
  `e2e/locadora-guest/` canary pins it). It does not need `apps`,
  `emulator_room` or a server release, which is exactly why it is its own
  switch: it is the emulator room's legal question asked for the open web.
- **Measurement**: three closed Umami events through `track()`, no properties:
  `locadora_guest_start`, `locadora_guest_upsell_shown`,
  `locadora_guest_signup_click`. Sign-ups carry `?ref=locadora-guest`
  (`users.acquisition_ref`). No Google tag on these paths.

## `locadora_saves_announced` (global, default off)

One sentence, not a feature: on, the Locadora page and the guest player's
sign-up card say "saves na nuvem pra continuar em outro aparelho" (and the FAQ
mentions them); off, that line is drawn muted with "em breve". Served as
`cloudSaves` on `GET /api/public/apps/config`. It exists because
`locadora_save_sync` is per server and a signed-out page cannot know whether a
new account would get it; turn this on only once Saves na conta is on for
everybody. The claims it gates are data (`client/src/lib/locadora-claims.ts`),
and `locadora-claims.test.ts` fails when a claim that talks about cloud saves
or watching is filed as live.

## `report_attachment_preview` (global, default off)

The Mostrar button on a report card: a moderator clicks, the card asks
`POST /api/reports/:id/attachments/:attachmentId/reveal` for a 60 second signed
URL and shows the image or gif (blurred, un-blurred only after the click). Behind
`REPORT_ATTACHMENT_PREVIEW` (default off, global: the reader is an instance
moderator, who is not "in" any server, and a conversation report has no server).

Off is exactly today: the route answers 404 and the card never draws the button.
The attachment LIST on the card (kind, content type, scanner verdict) is not
behind it and shows either way, served as `attachments` on every report row of
`GET /api/reports/all`, `/api/reports/instance` and `/api/servers/:id/reports`;
each entry carries `preview` (`available` | `off` | `blocked` | `unsupported`)
so the client has no rule of its own to get wrong. The guardrails (scanner
flagged, rejected or error, an `illegal` or `csam_suspected` label, a
quarantined object, a minor-in-sexual-content report, videos and files) hold with
the flag on; see `docs/CONTENT_SAFETY.md`, "What a moderator sees of a reported
attachment". Every reveal writes `report.attachment_reveal` to the audit log.

Turn it on from controles → interruptores, or `PUT /api/admin/flags
{ key: "report_attachment_preview", enabled: true }`. Open tabs follow on the
next load of the queue. Pinned by `server/src/api/report-attachments.test.ts`
(the route and the list) and `client/src/components/layout/report-attachments.test.tsx`
(the card).

## `age_gate_readback` (global, default ON, a kill switch)

The age gate's read-back step: before the date of birth is sent, the dialog says
it back in words in the person's language ("Tu nasceu em 3 de dezembro de 2008.
Confere o dia, o mês e o ano.") with "Está certo" (sends) and "Corrigir" (back to
the fields, values kept). Everybody gets the same screen, pass or block, so it
reveals nothing the gate's own warning does not already say. Behind
`AGE_GATE_READBACK` (default **on**, `false` / `0` / `off` is the rollback,
global: the person is a sign-up with no server).

Off is exactly the direct submit the dialog always had. It is not a rollout
flag: on is the shipped behaviour, and the switch exists so a bad build of the
step can be turned off live. It does not touch the server's plausibility floor
(a date under 10 years back answers 400 `birth_date_implausible` and does not
spend the attempt), which is not a flag: it only ever refuses dates that were
never an answer, and it gives a minor no way to pass.

Served as `ageGateReadback` on `GET /api/me`, and **only while `ageGate` is
`pending`**: a pending account can reach nothing but `/api/me` and the
declaration, so there is no config route it could ask. A client that gets no
field (an API that predates it) takes that as off and submits directly. Web:
`client/src/components/user/age-gate-dialog.tsx` (`readback` prop, wired from
`/api/me` in `App.tsx`). The phones read the same field and the same copy keys
(`ageGate.readback.*`, `ageGate.error.checkYear`, `ageGate.blocked.contact.*`).

Turn it off from controles → interruptores, or `PUT /api/admin/flags
{ key: "age_gate_readback", enabled: false }`. A gate already on screen keeps
the mode it loaded with; the next `/api/me` (a reload) picks the change up.
Pinned by `server/src/api/age-gate.test.ts` (the field, pending only, and the
switch) and `client/src/components/user/age-gate-dialog.test.tsx`.

## `client_wait_for_socket` (global, default off)

`CLIENT_WAIT_FOR_SOCKET`. The off switch for the early first read in the web and
desktop client. Off, the client asks for the open channel's messages as soon as
it knows the channel, and reads the same rows again once the socket is ready, to pick up what changed
in between (`client/src/lib/early-history.ts`). On, it asks for them only when
the socket is ready, one request per load, as before.

The answer travels on `GET /api/me` (`waitForSocket: true`, absent when off), a
read every load already makes, so it applies from the next load of each client.
A page already open keeps what it loaded. An API without the flag sends nothing,
and the client reads early; the reads it uses exist there too. Restarts nothing
to flip.

## `stable_media_urls` (global, default on, server only)

`STABLE_MEDIA_URLS`; only `false` / `0` / `off` turns it off. On, a chat picture
keeps one signed address for half of `ATTACHMENT_URL_TTL_SECONDS` (6 h) and a
member's Baú picture, video, phone cut and cover for 3 h, so a browser reuses
what it downloaded and a Baú video is not reset when somebody posts. Off, every
read signs a new address, as before. The address lives no longer on than off
(`server/src/lib/stable-image-read.ts`, `stablePrivateRead`).

Read at every signature, so a flip applies from the next read, both ways, with
nothing to restart. Addresses already handed out keep working until they expire.
Files, chat videos, the public Baú page and `GET /api/attachments/:id/url` are
signed per request either way. Pinned by
`server/src/lib/stable-private-read.test.ts`.

## `ws_shared_deflate` (global, default off, server only)

Compress-once fan-out. A frame that goes to many sockets (a voice roster, a
presence snapshot, a message in a busy channel) is compressed by `ws` once per
socket today: one 92 KB roster to 1,000 sockets is 1,000 zlib runs of the same
bytes. With the flag on, `broadcastEncoded` (`server/src/ws/fanout.ts`, the one
helper every identical-payload fan-out goes through) compresses it once and
writes the same bytes to every socket that negotiated `permessage-deflate`,
and the plain frame to every socket that did not. Measured with
`tools/ws-shared-deflate-bench` (M5 Max, 1,000 sockets): server processor per
fan-out 324 ms to 20 ms, memory per socket 326 KB to 18 KB.

Behind `WS_SHARED_DEFLATE` (default **off**, only `true` turns the variable
on, global: the fan-out has no server). Off is byte for byte the old path: one
`socket.send(frame, { binary: false })` per socket. On, the shared path is
taken only for frames of at least 1 KB (the compression threshold) going to
at least 8 sockets, and per socket only when it is provably what `ws` would
have written: the socket negotiated `server_no_context_takeover` (every
socket does, `WS_PER_MESSAGE_DEFLATE` has always set it) and its sender is
idle. Anything else is that socket's ordinary `socket.send`. No negotiated
parameter changes, so it applies to clients that are already connected, and
flipping it needs no restart. Why it is safe, in full:
`server/src/lib/ws-shared-deflate.ts`.

Counters: `runtime.wsSharedDeflate` on `GET /api/admin/metrics`, cumulative
since boot: `broadcasts` and `sockets` that took the path, `plainSockets`,
`compressions`, `compressionsAvoided` and `bytesNotCompressed` (the processor
saving), `compressMs`, `skipped.fewRecipients`, and `fallbacks` by reason
(`senderBusy`, `contextTakeover`, `wsInternals`, `compressFailed`,
`verifyFailed`). The last two and `wsInternals` belong at zero; `wsInternals`
for every socket means the installed `ws` is not one of the exact versions in
`AUDITED_WS_VERSIONS` (a patch bump counts), and the path has turned itself
off until someone re-reads the private fields it uses and adds that version.

**Backpressure counts differently with the flag on (no behaviour change, by
design).** While `ws` compresses a frame it counts the frame's UNCOMPRESSED
size toward `bufferedAmount` (and queues anything behind it at uncompressed
size too); a shared frame is written at once and counts at its COMPRESSED
size, roughly a sixth for a roster. So for a slow socket `bufferedAmount`
grows more slowly, `SEND_BACKPRESSURE_BYTES` (1 MB) is crossed later, and the
low-value frames that rule drops (typing, presence and roster snapshots) are
dropped for that socket less often: it is sent more of them before it is
judged slow. Messages are never dropped either way. The number now measures
bytes really waiting on the socket, not bytes waiting on zlib; nothing was
retuned to compensate, so if slow clients start to hold more memory with the
flag on, this is where to look.

**Before flipping it on in production:**

1. One rehearsal with the flag on: the `seat-churn` rehearsal in
   `tools/watch-party-load` (on staging) or `tools/reconnect-herd-harness`
   (local, two real APIs). Watch on `GET /api/admin/metrics`:
   - `runtime.eventLoop` p99, which must not move against a run with the
     flag off (the one compression per broadcast runs on the event loop);
   - `runtime.wsSharedDeflate.compressMs / compressions`, the cost of one
     compression plus its check (about 0.75 ms for a 92 KB roster on the
     bench machine);
   - the fallback counters `verifyFailed`, `compressFailed` and `wsInternals`
     at 0, and `senderBusy` small next to `sockets`.
2. A real iPhone (iOS `URLSessionWebSocketTask`) and a real Android phone
   (OkHttp) on staging, in a server large enough for rosters and presence to
   take the shared path (8 or more sockets on one frame), confirming both keep
   decoding: rosters, presence and messages render, and the socket does not
   reconnect. Chromium is the only engine verified so far
   (`tools/ws-shared-deflate-bench/browser-decode.mts`).

Then flip it on from controles → interruptores outside a live watch party,
and off again the same way if any of those counters move. Pinned by `server/src/lib/ws-shared-deflate.test.ts`
(real servers and clients, byte equality with `ws`'s own output, a receiver
that keeps its window, interleaving, backpressure, 600 sockets) and
`server/src/ws/shared-deflate-product.test.ts` (the chat fan-out over real
compressed sockets).

## `presence_lean_fanout` (global, default off, server only)

Channel presence sends what changed, and nothing when nothing did. Off is the
behaviour before it existed. No client change and no new capability: the frames
are the ones every shipped client already reads. Behind `PRESENCE_LEAN_FANOUT`
(only `true` turns the variable on). The contract is `docs/PRESENCE.md`.

**Turning it on:** first check that both API instances run a build that has the
flag (a build without it is detected and sent whole lists, so this is about
getting the saving, not about safety). Flip it from controles → interruptores
outside a live watch party. On `GET /api/admin/metrics`, per instance:

- `presence.cluster.changes` climbs and `presence.cluster.wholeLists` nearly
  stops;
- `presence.cluster.resyncs` stays near zero. A steady climb means the bus is
  losing frames;
- `presence.snapshots` slows to roughly one per person opening a channel, plus
  the clients that never declared `presence-delta`.

Off again the same way, no restart. Pinned by
`server/src/ws/presence-lean-fanout.test.ts`.

## `call_ring_state` (global, default off, server only)

`CALL_RING_STATE`. What the person who places a private call is told about the
ring, as `call-ring-state` frames to the caller's own sockets and nobody else's
(schema and meaning: `callRingStateMessageSchema` in
`packages/shared/src/signaling.ts`).

- **On**: `ringing` when the ring starts, `ringing` again with `busyUserIds`
  when somebody being rung is in another call, and `ended` with a reason. The
  person is still rung in every case.
- **Off**: no such frame. The caller's app counts the 45 seconds on its own.

Who may be named is a privacy rule, not a detail: only somebody whose other call
the caller can already see in pqp (VIEW on that voice channel, or a private call
the caller is part of). A call they cannot see, an invisible or do-not-disturb
person and a block either way get exactly the frames of an ordinary ring, at the
same moments; `server/src/ws/voice-ring-state.test.ts` compares them whole. Not
counted as another call: a room the caller sits in too, this call on another
device, and watching a stream without a seat.

No config endpoint serves it: the frame itself is how a client knows. Read when
a ring starts and at each look at the seats, so a flip reaches the next ring; a
ring that was announced is always ended. Costs one query per look at the seats: one per ring, and one when a seat of
somebody in it changes (three more only
when somebody is in another call) and nothing per message. With `VOICE_REGISTRY`
off only calls on the ring's own machine are known. During a rolling deploy an
older sibling drops the frame, so turn it on once every API instance runs a
build that has it.

## `rust_server_settings` and `rust_server_settings_shadow` (per server, default off, read by Rust)

The two switches of a group of routes that is moving to the Rust server
(`docs/plans/RUST_BACKEND.md`). This group is three reads of a server's
settings: cargos, invites and bans. Node never reads these flags; they are in
`FEATURE_FLAGS` because that is what the dashboard can write.

They do something only while the `api-rust` container runs and Caddy sends these
routes to it. Then, per server:

| `rust_server_settings` | `..._shadow` | Who answers |
|---|---|---|
| off | off | Node. Rust says so at once and Caddy asks Node |
| off | on | Node, through Rust; Rust works out its own answer afterwards and counts whether it was the same |
| on | either | Rust. What it cannot answer for certain (an account it does not know, its own failure) it still hands to Node |

A flip arrives over the bus within milliseconds, or within
`FEATURE_FLAGS_TTL_MS` without it. Counters, on the Rust server's own metrics
listener: `pqp_forwarded_total{route,reason}`, `pqp_shadow_total{route,result}`
(`same`, `different`, `not-ours`, `skipped`), `pqp_flag_on{flag}`. A difference
is logged as `shadow.different` with the place it was found and never the value.

## `rust_config_reads` and `rust_config_reads_shadow` (global, default off, read by Rust)

The same pair for the second group: `GET /api/fun/config`,
`/api/onboarding/config` and `/api/voice/config`. The table above holds, with two
differences:

- Global only. Two of the three do not say for which server they are asked.
- Its own Caddy rule, `rust_config_reads`, which nobody imports yet.

Rust answers with the same flags as Node, so **a flag that one of these configs
serves is defined twice**: in `server/src/lib/flags.ts` and in
`rust/apps/pqp-server/src/config_reads.rs`. Its default, how its variable is read
and whether it is per server have to agree, and its variable has to be passed to
`api-rust` in `tools/api-host/compose.yaml`. The contract run fails when they do
not.

## `client_start_spread` (global, default off)

`CLIENT_START_SPREAD`. The brake on a crowd of first loads in the web and
desktop client. Off, an ordinary visit starts loading at once and the client
spreads the load over 0 to 3 s only after it has itself seen something a crowd
would reload over (`client/src/lib/reconnect-jitter.ts`). On, every load waits
that random 0 to 3 s.

On, it also brings back the 0 to 2 s wait before a browser reads the messages and
unread counts it missed while its own network was down (`catchUpDelayMs`). After
a deploy or a crash that wait is always there, flag or not.

The answer travels on `GET /api/me` (`startSpread: true`, absent when off), a
read every load already makes. The client remembers the last answer and applies
it to its **next** load. So it does not reach a browser that has never opened
the app, nor the first load after the flip, and a page that stays open hears it
only when it reads the account again. An API without the flag sends nothing,
which clears the memory. Restarts nothing to flip.

## `push_fanout_pacing` (global, default on, a kill switch)

On, a fan-out to more than 20 devices (never a call) starts its sends in slices
of a few milliseconds with the event loop free in between, keeps at most 3000
unanswered per push service (6000 in total), gives its web pushes a 10 s timeout
and reuses the VAPID header for up to an hour. Calls and small fan-outs are sent
directly either way. It also covers the FCM access token: on, callers that find
no cached token share one request. Off is the old behaviour for everything. Read once per
fan-out, so a flip applies to the next one. `server/src/lib/push-pacer.ts`.

## `audience_set_query` (global, default on)

`AUDIENCE_SET_QUERY`. Who is told about a message is computed for the whole
server in one query (`server/src/services/channel-viewers.ts`) instead of one
`channel_viewable` call per member. Off is the rollback: the old queries, which
are slow on large servers. It covers both callers, the channel audience and the
audience of a channel list change. It takes effect on the next read; a cached
audience lasts at most 3 seconds.

This is access control written twice. A change to `channel_viewable`
(`schema.sql`) has to change that query too, and
`channel-viewers.test.ts` fails until it does.

## `member_status_previous_read` (global, default off, server only)

A rollback. `GET /api/servers/:serverId/members/status` reads only ids and the
character flag; on, it reads the whole member list as it did before. Both give
the same roster token and statuses (`member-status-route.test.ts`). Turn it on
only if the new read misbehaves, and delete it, with the old path, once the new
one has run in production for a while.
