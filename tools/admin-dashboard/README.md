# pqp-admin: the operator dashboard

One static page (`site/index.html`) and one small Cloudflare Worker
(`src/index.ts`) in front of it, deployed as the existing `pqp-admin` Worker at
`https://pqp-admin.rafaelcg-a0a.workers.dev/`.

A view of the hosted instance for the person running it, plus the **controles**
section, the only part of the page that writes. It is not part of the product
and it is not linked from anywhere.

## What it shows

A strip of **signals** sits directly under the header: one pill per thing that
can need attention, coloured by state, so a scan does not have to read every
figure below. They are in incident order: health, **capacity**, the **SFU**,
voice load, message volume, call quality, house-cast share, Android APK clicks
today. Capacity and the SFU sit high because they are the two that go red for
something nobody has complained about yet.
Under it, one line of provenance: which account kinds the numbers exclude, the
server's cache window (and that the capacity card sits outside it), and the
page's own refresh interval.

Then a **rail** on the left with seven sections. The whole payload still arrives
in one read, so choosing a section is a pane toggle and never a request (the
exceptions are the ones that carry a memory or a write, each with a read of its
own: **ao longo do tempo**, **bots · beta**, **controles** and **moderação**); the
choice lives in the URL hash, so a reload or a link to yourself opens where you
left off, and arrow keys move between them.

### Why a rail and five sections, and not seven tabs

The page used to have seven tabs across the top, and during an incident the
three things worth looking at lived on three different ones: capacity in
*infra*, the SFU in *voz*, the report queue in *moderação*. The fix was not a
better tab bar. It was to group by **the order the questions arrive** rather
than by which table the data came from, and to put the whole first question on
one screen.

| Section | The question it answers |
|---|---|
| **agora** | Is something on fire, and what is happening this minute |
| **ao longo do tempo** | What has been changing (the only part of the page with a memory) |
| **controles** | What can I turn on and off, right now, without a deploy |
| **pessoas e conteúdo** | Who showed up, who came back, what they wrote |
| **bots · beta** | Are the server bots used, answering, and affordable |
| **moderação** | What is queued |
| **infra** | What is deployed, where, and how available it has been |

The trade is deliberate and it is real: a browser now has to pick a section,
and wandering is one click slower than a tab bar was. In exchange, an incident
never needs a second click. **agora** carries, in this order: the three
verdicts, the health table with 24 h of latency, capacity right now, the SFU,
and the rooms that are open with the media path each one is using. If a change
would push one of those out of **agora**, it is the wrong change.

### The three verdicts

At the top of **agora**, three sentences with the figures that produced them.
Not more pills: a pill says *that* something is off, and every one of these
says *what to conclude*, which is the part an operator otherwise assembles by
hand from three cards.

| Verdict | What it decides |
|---|---|
| **the pool** | A burst absorbed, or the ceiling. A queue on its own is normal after every deploy (pg queues whenever it cannot hand over a connection in the same tick); a queue **with the pool full** is the wall, and only that is red. |
| **latency** | Each component against **its own** median, from `statusHistory`. 241 ms means nothing beside a database at 7 ms and everything beside storage's own p50 of 236 ms, so the usual reading is the reassuring one: the slowest thing on the page is slow on purpose. It alarms only when the **recent window** (the newest ~30 min mean, falling back to the live peek) is **both** a multiple of its own median (1,4x warns, 2x is bad) **and** above its own p95 — see below. |
| **voice** | Today's peak against the last seven days, and what the media server's own peak was. It never adds the three daily numbers: they are independent maxima over the same day, so `mesh + livekit` is not `participants`, and the sentence says so out loud. |

**Why the latency verdict needs two conditions, and then a third.** The first
reading this card ever took against production nearly went red for nothing. The
SFU probe is bimodal — p50 33 ms, p95 235 ms, mostly fast with an occasional
full cold round trip — and it read 220 ms, which is 6,7x its median and would
have alarmed, while sitting *below* its p95: the component had already spent
part of the day up there. The ratio alone says "unusual for the middle of the
distribution"; the p95 alone is crossed 5% of the time by definition and means
nothing on its own. Only the pair is worth waking somebody for, and a strip that
cries wolf on day one is worse than no strip. A reading that is high against the
median and still inside the band gets its own sentence saying exactly that.

The third lesson is the complement. p95 of a bimodal probe *is* the slow
cluster, so 173 ms against a p50 of 22 and a p95 of 171 is 7,9× **and** 2 ms
over p95 — red by the pair — while `/ready`'s own `listRooms` on the same
process answers in ~10 ms. The live peek is one probe; the slow mode is a cold
TLS handshake, not voz falling over. The verdict therefore judges the newest
~30 min mean when `statusHistory` has enough samples **in a contiguous
newest window** (an empty latest bucket is a stopped sampler, not a licence
to read yesterday), and when it only has the peek, a skewed probe (p95 ≥ 3×
p50) has to clear 1,5× its own p95, not 1 ms.

They live in **fixed slots** and there are always three. A slot with no honest
verdict renders dashed and muted and says what is missing (no history yet, no
`runtime` block, fewer than two days of samples) rather than reaching for a
weaker claim.

The arithmetic is in `site/insights.js`: pure functions, no DOM, no fetch, and
`test/insights.test.js` runs against them in CI. That file exists because this
is the one part of the page where being wrong is *believed* rather than seen. A
wrong figure next to a label is visible; "storage está a 3x o normal dele" is
acted on. Each rule was broken on purpose and restored while the tests were
written, including the two claims these functions are forbidden from making: a
pool queue meaning exhaustion, and the three daily voice maxima being a split
of one another.

Under them, in a dashed box, **what stays raw and why**. There is no cost
reading anywhere on this page: no billing source, no R2 byte count, no SFU
minute count, so any number would be invented and would outlive every caveat
around it. What can honestly be said is headroom, and that is the capacity card
directly below. Retention is raw for the same reason: messages are the only
per-user activity this schema records, so somebody who reads without posting
counts as inactive.

### The health table

One row per component: what is probed, 24 h of latency, the reading now, that
component's own p50, and uptime. It replaced seven cards that said "nothing is
wrong" in the most expensive way a screen can say it, and that had nowhere to
put the shape over time.

Each row's sparkline is on **its own** scale, with that component's p50 as a
dashed baseline. A shared axis would flatten four rows into a line at the
bottom (7 ms next to 241 ms); the comparison that matters is each component
against its own past. A bucket with no samples is drawn as a gap, because a
stopped sampler and a steady latency must not draw the same picture. A bucket
with a failed probe gets a red tick, so an outage that healed inside the window
is not smoothed away by the mean of the good samples.

`/ready` and the host moved into the table's footer. Neither is a component
with a latency curve, and giving them tiles the same size as one made the row
read as nine equals.

### What is on each section

| Section | What is on it |
|---|---|
| **agora** | the three verdicts and the raw-numbers note, the health table (24 h latency per component, its own p50, uptime, with `/ready` and the host in the footer), **capacity right now** (open WebSockets and the Postgres pool, see below), **voz / sfu** (the media server, see below), and the rooms open *right now* with each one's media path, who is sharing a screen, and how long it has been open |
| **ao longo do tempo** | the six headline metrics with sparklines, the two 24-hour charts, and **quantas pessoas em chamada**, the one chart on this page with a memory (see below) |
| **pessoas e conteúdo** | who is actually active (24h and 7d), the returning-writer share, what people filled in (handle / avatar / banner / game account / age check), first-touch acquisition, game connections, text-vs-voice composition, the busiest text channels, the shape of the instance (direct and group conversations, private channels, channels that never received a message), the community directory (off by default, and it says so), the five most active servers, the full call-quality distribution with notes, and **apps e produto** (Android APK clicks + GitHub downloads, friendships, attachments, invites, push), and **mensagens de voz** (see below) |
| **bots · beta** | the server bots: a verdict (healthy, spending fast or failing a lot), adoption, use and spend per day, the funnel from call to action, what the bots are asked to do, cost against the day's ceiling, and what the limits held back (see "Server bots" below). This is the `/` view; `/novo` does not carry the section yet |
| **moderação** | the report queue (open / actioned / dismissed / new today), bans, timeouts in force, and the full feedback queue (see "The feedback queue" below). The rail carries a count badge when anything is open |
| **infra** | the deployed commit, region, database latency, worst-component uptime over 24h and 7d, and availability per component |

### mensagens de voz

The `voiceNotes` block of `/metrics`, on **pessoas e conteúdo** under apps e produto.
Usage on top (notes sent in 24 h and 7 d, split dm / grupo / servidor, who sent them,
recorded time and its median, first plays and the share of the week's notes heard at
least once), the pipeline under it (the oldest due job per kind, success rate per kind,
today's provider budget), then a per-kind table, where the last day's notes stand by
transcript status, the recorded format, and the refusals counted since boot.

What is **flagged** is decided in `site/insights.js` (`voiceNoteHealth`), where it is
unit tested, and the page only paints the answer. A tile goes amber or red, a line under
the tiles says why, and the strip under the header grows a **mensagens de voz** pill. The
pill is there only while something is flagged, so it costs the strip nothing the rest of
the time.

| Flag | warn | bad |
|---|---|---|
| oldest due job, per kind | 2 min, or any lease that expired (a worker took jobs and died) | 5 min |
| success rate 24 h, per kind | under 90% from 5 settled jobs up, or any failure below that sample | under 50% from 5 jobs up |
| provider budget today | 80% used, or any job refused | |

Reading it honestly: the oldest-due age already leaves out a retry still in its
backoff, so a value is always "due and unclaimed", never "waiting its turn". Jobs that
settled on purpose without doing the work (message deleted, sender declined, over
budget, no provider) are in neither side of the success rate. p50 and p95 run from the
note being sent to the job finishing, queue wait included, because that is what the
listener feels. With the `voice_notes` flag off everywhere and nothing sent in seven
days the state is **off** and the note says so: a row of zeroes there is the feature
being off, not a result. On an API that predates the block the section says so
instead of drawing zeroes, like the others.

The refusals line is the one in-memory part, so it belongs to whichever replica
answered. Everything else is read from the database by the API and is the same on both.
The field list is on `VoiceNoteMetrics` in `server/src/services/voice-note-metrics.ts`.
This is the `/` view; `/novo` does not carry the section yet.

### controles: the only part of this page that writes

A handful of levers. The first two existed before this dashboard and neither
could be reached by the person running the event: one was a Fly environment
variable, the other was a column you changed with hand-written SQL against
production.

| Control | What it writes | When it takes effect |
|---|---|---|
| **watch party por servidor** | `servers.live_hls_enabled` | the next join, the next share, the next config read. No deploy, no restart, no socket closed |
| **baixa latência por servidor** | `servers.live_hls_ll_enabled` | same as above: the next config read. A separate switch, because low latency and watch party availability are two different questions and a server can follow the environment on one while the operator decided the other |
| **caminho de mídia por canal** | `channels.voice_transport` | the next room that opens in that channel. A call already running is not moved |

Above them, **o que está no ar**: how many transcodes this process is running
(from `/metrics`, so it moves on the 30-second poll), how many servers have
been decided either way (from `/operator/servers`), and the waitlist headline
(see below).

### apps: the catalog, the review and the per-server release

The apps platform (`docs/APPS.md`, the program plan) is dark everywhere until
somebody here releases an app, server by server. The API side is seven routes on
the same machine token (and the same instance-moderator session) as the levers
above, in `server/src/api/app-admin-routes.ts` and `server/src/apps/admin.ts`.
Like every other route on that token they are **exact pathnames**: the app id
travels in the body or the query (`PUT /api/admin/apps {appId, ...}`, the way a
flag key does), never as `/api/admin/apps/:id`.

| Route | What it does |
|---|---|
| `GET /api/admin/apps` | every app: publisher, status, `globalEnabled`, `communityUnlocked`, `defaultOperatorEnabled`, `currentVersion`, its versions (manifest summary, review status, checklist, reviewer, date, note), how many servers have it on, how many live sessions, and the last 20 audit rows |
| `PUT /api/admin/apps` `{appId, status?, globalEnabled?, communityUnlocked?, defaultOperatorEnabled?, currentVersion?}` | the app's own switches. `defaultOperatorEnabled: true` releases the app on every server that has not decided (new servers included; an explicit OFF for a server wins; a public community stays locked until `communityUnlocked`), audited as `default-operator`, and "Desligar em todos" clears it. The dashboard shows it as "Padrão em todos" beside Global. `status: "live"` and `globalEnabled: true` need an approved current version, otherwise **409 `not-reviewed`** (the switch disabled with the reason written) |
| `PUT /api/admin/app-review` `{appId, version, reviewStatus, checklist, note?}` | a version's review. `approved` needs every checklist line (`sandbox`, `noNetwork`, `license`, `i18n`, `presence`, plus `romPolicy` for an emulator app), otherwise **409 `checklist-incomplete`**. The approval of the version a live app stands on cannot be taken away (**409 `version-in-use`**) |
| `GET /api/admin/app-servers?appId=&q=&on=1&limit=&offset=` | one app's servers: search by name or id, only the ones switched on, paged (what is on first, then by name, so a page is cut before anything is counted). Each row has member count, `isCommunity`, the operator and owner switches, `released` (whether the operator's release reaches it, the app's default included) and `locked`; `enabledCount` counts released servers |
| `PUT /api/admin/server-apps` `{serverId, appId, operatorEnabled: true \| false \| null}` | the operator's switch for one server. A public community (`servers.is_community`) needs the app's `communityUnlocked` first, otherwise **409 `community-locked`**. Switching a server OFF also ends that server's live sessions of the app (`app-disabled`), and the answer says how many (`sessionsEnded`) |
| `POST /api/admin/app-disable-everywhere` `{appId}` | the master switch off and **every live session of the app ended** with `app-disabled`: `{app, sessionsEnded}`. The switch goes first, so nothing new starts meanwhile; the per server switches are left alone, so the master back on brings the same servers back, but the app's default release (`defaultOperatorEnabled`) is cleared with it and stays off until somebody turns it on again. Audited, with the count written back on the row. Safe to repeat |
| `POST /api/admin/app-session-end` `{sessionId}` | one session ended by the operator, reason `operator`, not behind the server's `apps` flag. Idempotent (`ended: false` when it was already over). The session row carries the record (`end_reason`, `ended_by`, NULL for the token) |

Every write adds one `app_admin_audit` row per field that actually changed, in
the same transaction as the write: who (`dashboard` with a NULL user for the
token, `moderator` and the user id for a session), what, before and after. A
write that changes nothing adds none. After the commit an `apps.changed` frame
goes out on the cluster bus so a sibling process drops anything it cached about
availability (`server/src/apps/changed.ts`). Turning an app on for one server,
as an operator does tomorrow: review the version (`app-review`, `approved`), set
the app `live` and `globalEnabled`, then `server-apps` for the server, and turn
the `apps` flag on for that server (`PUT /api/admin/flag-overrides`).

### lista do beta da Jam: who wants in, and where

One read on the machine token, `GET /api/admin/jam-beta` (`docs/JAM_BETA.md`,
`server/src/services/jam-beta.ts`; no page draws it yet): counts by kind
(`request` for a server, `interest` for everybody else), by instrument and by
door (`ref`, `jam-teaser` from the closed site, `jam-card`, `jam-search`,
`clip-teaser`), and the newest 500 rows with the account's handle and tag, the
server named with its member count and whether Jam is on there, the instruments
and the date. Read-only: Jam is switched on server by server with
`PUT /api/admin/flag-overrides` for `jam_channels`. The list is read whatever the
global flag `jam_teaser` says.

### jams públicas: the list, the review queue and the takedowns

Public jams (`docs/JAM_PUBLIC.md`, contract in `packages/shared/src/jam-public.ts`)
are dark until the global flag `jam_public` is on. Six routes on the same
machine token (and the same instance-moderator session), in
`server/src/api/jam-public-routes.ts` and `server/src/services/jam-public.ts`.
Exact pathnames: every id travels in the body or the query. No page draws them
yet; they are here so a takedown never waits for one.

| Route | What it does |
|---|---|
| `GET /api/admin/jam-public/songs?status=live\|review\|hidden\|removed\|unpublished\|all&cursor=` | published songs, newest first, 50 a page: status, `listed`, the starter (id, name, handle, whether blocked), the origin server, plays, likes, distinct reporters in the auto-hide window (and, of those, `copyrightReports`: the ones whose reason was copyright), public parts, `hiddenAt`, `removedReason`. Names people, like the feedback queue |
| `GET /api/admin/jam-public/queue` | what waits for a human: songs in `review` (a new account's first) or `hidden` (reports), takes in review, and parts whose video the scanner flagged or rejected |
| `PUT /api/admin/jam-public/unpublish` `{songId, reason}` | takes a song down (`removed`): out of every public read at once, the starter is told with the reason (`jam-public-notice`, kind `removed`) and cannot republish it (409 `jam_public_removed`) |
| `PUT /api/admin/jam-public/review` `{kind: "song" \| "track", id, decision: "approve" \| "reject", reason?}` | a queued item. `song` approve lists it (and clears a report hide, and restores a `removed` song); reject removes it with the reason. `track` approve makes a new account's take public; reject keeps it out (the track itself stays in its song) |
| `PUT /api/admin/jam-public/remove-part` `{trackId, reason}` | one part out of the public version; the track stays in its song and channel. Its author is told |
| `PUT /api/admin/jam-public/block` `{userId, blocked, reason?}` | blocks (or unblocks) an account from publishing and recording publicly; every song and part of theirs leaves the public reads at once |

Every write adds a `jam_public_audit` row (action, song, track, user, actor:
`dashboard` with a NULL id for the token, `operator` and the id for a session,
reason). `GET /api/admin/metrics` carries a `jamPublic` block (published, in
review, hidden by reports, removed, plays, likes, verdicts by status,
quarantined objects, and per-process refusals by limit), plus `process.takeNotices`
(notices about parts sent to a song: items created and folded, pushes claimed and
tried, answers sent, `failed`) and `takeNoticesOpen`; see `docs/JAM_PUBLIC.md` §"Telling the starter".

### Jam numbers: does Jam work

`GET /api/admin/metrics` also carries a `jam` block, shown in `/novo` under
**pessoas e conteúdo**, in the detalhes row **Jam** (the classic page does not
draw it). It is computed from the tables Jam already writes
(`server/src/services/jam-metrics.ts`): no table of its own, no per-request
counter, the same on every replica, null when its read failed (the row then
says so instead of showing zeros). Private and public jams are counted
together unless a field sits under `public`. Everything counts live rows: a
deleted song or take is not in it, and deleting a song deletes its takes.

| Field | What it counts |
|---|---|
| `jamChannels`, `serversWithJam` | channels of type `jam`; distinct servers holding one |
| `songs.created24h` / `created7d` / `live` | live songs created in the window, and every live song (a standalone public jam counts) |
| `takes.posted24h` / `posted7d` / `live` / `withVideo7d` | live takes (faixas) posted in the window, every live take, and the 7 day ones with a camera video |
| `recorders.distinct7d` / `distinct30d` | distinct accounts with a live take in the window: activation |
| `firstTakers7d` | accounts with a live take in the last 7 days and **no take of any kind before it**. A deleted older take counts as "has already tried it", so their next take is a return, not a first. Always at most `distinct7d`: the first-take number |
| `returningRecorders7d` | accounts with a live take in the last 7 days **and** a live take in the 7 days before (days 8 to 14): the return number |
| `public.firstPublished7d` | songs first published in the last 7 days and still public (not unpublished, removed or deleted). One waiting in review counts: a new account's first publish waits there |
| `public.outsideTakes7d` | live takes from somebody other than the starter, received through public access in the last 7 days, minus the ones an operator removed |
| `public.outsideTakesAdmitted7d` | "Partes de fora na mix agora (7 dias)": outside takes from the last 7 days that are in the mix now (the starter put them in, or auto-accept did). A starter who takes one back out lowers it; the schema keeps no separate "admitted" event |
| `votes7d` | votes cast in the last 7 days on takes that still exist |

There are **no targets yet**, on purpose: there is no baseline to set them
against. Read the block for a week after the flip, then decide what "works"
means and put the numbers here. Sign-ups from the site are in `GET
/api/admin/acquisition` (`ref=jam`); the dashboard's Umami and Cloudflare
numbers cover visits. The `jam` block starts after the take: it cannot see who
opened `jam.pqp.gg` and never recorded.

### lista de espera: turning "somebody asked" into "somebody can now stream"

First section in the pane, because opening **controles** during a launch is,
in practice, opening this table before anything else. It is `GET
/api/admin/watch-party-waitlist` (proxied as `/operator/watch-party-waitlist`,
same machine token, no query forwarded), one row per server that has at least
one waitlist row, waiting servers first and then biggest.

Each row carries: the server's name and member count, a **comunidade** tag
when it is one, the newest twenty **pedidos** with a "+N mais antigos" line
when there are more (who asked, the audience bucket they picked, an optional
note, an optional stream channel shown as a link only when it is exactly one
`twitch.tv/<name>` or `kick.com/<name>`, otherwise plain text), **interesse**
(how many members said they would watch without asking to host), **público**
(the audience-bucket histogram as one line, biggest group first), the
server's **status** (`esperando` / `liberado` / `recusado`), and **desde**
(when the first request landed). Above the table: totals for waiting,
approved and declined, plus how many people expressed interest with no server
at all (`serverless`).

A request that came from the button on `pqp.gg/streamers` carries a
**streamer** tag after the name (the row's `source`). Streamers who asked
before they had a server are not lost in the `serverless` count: the newest
twenty are listed by name under the table (`serverlessCampaign`), with the
range and channel they gave, because they are somebody to write to.

Two actions, both only on a waiting row:

| Click | What it does | Confirmed |
|---|---|---|
| **Ativar** | `PUT /operator/server-live-hls` with `{ enabled: true, lowLatency: true }`, the exact same write **ligar** makes below, plus low latency. The API approves and notifies that server's waiting requests as a side effect of the write, not of this button | **yes**, names the server and says the list gets notified |
| **Recusar** | `PUT /operator/watch-party-waitlist-decline` with `{ serverId }`. Marks that server's waiting rows `declined`. Nobody is notified | **yes**, names the server and says nobody is notified |

**Approval follows what the server can actually do.** The API approves the
waiting rows only when the write leaves the server effectively on
(`resolveLiveHlsForServer`): with `LIVE_HLS_ENABLED` off nobody is told
"liberada", and the next flip after the master comes on approves them. Both
waitlist buttons take the same lock as the server table's buttons, so an
**Ativar** in flight and a **desligar** on the same server cannot race.

**Ativar is not a separate lever.** It exists so an operator working the
waitlist never has to leave this table to find the server again in **watch
party por servidor**; the write it makes and the write **ligar** makes are the
same route with the same body shape, so the two tables cannot drift into
disagreeing about a server's state.

Loaded when the section opens, after **Ativar** or **Recusar**, and on its own
**atualizar** button (or the page's own, in the header, once the section has
been opened at all), same rules as **watch party por servidor** below it: no
30-second poll, a write disables its own row, and the row is redrawn from the
API's reply. Server side: `server/src/services/watch-party-waitlist.ts`,
`OPERATOR_WAITLIST_PATH` / `OPERATOR_WAITLIST_DECLINE_PATH`.

`GET /api/admin/metrics` also carries `watchPartyWaitlist`
(`joinsTotal` / `joins7d` / `requestsTotal` / `interestTotal` /
`serversWaiting` / `approvedTotal`), null when an API is older than the field.
**o que está no ar** shows the headline from it: how many requests are
waiting, across how many servers, and how many people joined the waitlist in
the last 7 days.

**The three states of watch party availability**, and the sentence the row
shows for each, are in `docs/WATCH_PARTY.md` §"Widening it is a click now".
Short version: the column beats `LIVE_HLS_SERVER_ALLOWLIST` in both
directions, and **seguir a variável** clears it so the variable decides again.
`LIVE_HLS_ENABLED` is above all of it and is not on this page: it is the
master switch and it is a deploy either way.

**What a wrong click costs.**

| Click | Cost | Guarded |
|---|---|---|
| **ligar** a server | a host there can run a party; the SFU carries those bytes | no. One click to undo, and friction on a harmless control teaches people to click through the dialog on the harmful one |
| **desligar** a server with no party live | the create control goes away on the next page load | no |
| **desligar** a server **that is streaming right now** | the egress stops at the next reconcile and **the audience loses the picture** | **yes**, a confirmation naming the server. This is the only genuinely disruptive click here |
| **seguir a variável** | back to whatever the environment said | no |
| **LL ligar** / **LL desligar** / **LL seguir variável** | same three states, for low latency alone. Nothing here can stop a stream that is already live, because low latency changes how a rung is transcoded, not whether one runs | no |
| pin a channel to **ponto a ponto** | the next room there is peer-to-peer | no, except: |
| pin a **watch party** channel to **ponto a ponto** | the next party in that room has no stream at all, and nothing on the host's screen says why | **yes**, a confirmation |
| pin a channel to **servidor de mídia** | the next room there is on the SFU | no |
| **Ativar** on a waitlist row | same cost as **ligar**, plus low latency, plus the waiting requests for that server are approved and their people notified | **yes**, names the server and says the list gets notified |
| **Recusar** on a waitlist row | that server's waiting requests become `declined`. Reversible only by asking again | **yes**, names the server and says nobody is notified |

Nothing on this page deletes anything, and there is no account, ban or
moderation action on it. That is not an oversight: the machine token that
reaches these routes lives in a Cloudflare Worker behind an HTTP Basic
password, and `DELETE /api/admin/users/:id` is deliberately absent from
`ADMIN_MACHINE_ROUTES` (`server/src/api/index.ts`) for exactly that reason.
Terminating an account stays something a signed-in instance moderator does.

**Every write is audited, except one.** `audit_log` is server-scoped, and
`server.live_hls_update` / `channel.voice_transport_update` land in a
server's own log with the old value and the new one in `changes`. The low
latency switch rides the same `server.live_hls_update` action as watch party
availability, as its own `liveHlsLowLatency` entry in `changes`, so **Ativar**
on a waitlist row produces one audit entry naming both fields even though it
is one write. The actor is **NULL** when the write came from this dashboard
(the machine token has no account, and the schema already means NULL as "the
system did it"); an instance moderator writing with their own Clerk session is
recorded by id. The server's owner sees the entry, which is the point: it is a
change to their server made from outside their staff. **Recusar** is the
exception: declining a waitlist request changes rows that belong to the
people who asked, not to the server, so it is not server-scoped and does not
write `audit_log`.

**How the section behaves.** It does not ride the 30-second poll, because a list
that reshuffles under the cursor is how a wrong row gets clicked. It reads
when the section is opened, when you search, after every write, and when you
press **atualizar**. A write disables its own row until it answers, and the
row is redrawn from the API's reply rather than from what the page hoped, so
a write that silently failed cannot look like one that worked.

**One caveat the page states out loud.** Turning a server on does not make
the create button appear in a tab that is already open: the client caches
`GET /api/live-hls/config?serverId=` for the page's lifetime. The server-side
capability is immediate either way. Flip it before the host opens the channel,
or tell them to reload.

### The SFU card names the host, because a rollback is invisible otherwise

Production voice moved on 2026-09-05 from LiveKit Cloud to a self-hosted
LiveKit at `wss://sfu.pqp.gg` (a Vultr box in São Paulo). Pointing the API
back at LiveKit Cloud is one Fly secret and a restart, and **nothing in the
product looks different afterwards**: same calls, same client, same
`backend: "livekit"` everywhere else on this page. So the card states the
host in full and badges it:

| Badge | Means |
|---|---|
| **host esperado** (accent) | `sfu.pqp.gg`. The self-hosted box is serving. |
| **host inesperado** (red) | Some other host, LiveKit Cloud included. The card names the host and repeats what was expected. |
| **sem livekit · só mesh** (amber) | The API has no `LIVEKIT_URL` at all. Every call is peer-to-peer and the ~8-person mesh ceiling is back. |

Beside it: whether `listRooms` answered and how long it took, then the counts
**as the SFU reports them**: rooms, participants, largest room. Those come
from `RoomServiceClient.listRooms` on the API, cached 10 s there, so the
dashboard cannot hammer the SFU whatever its own poll rate is.

The counts exist only when the SFU answered. An unreachable SFU shows dashes,
never zeros: "0 salas" on an SFU nobody can reach reads as a quiet night
instead of as a blind spot.

**The room count is deliberately shown next to the API's own.** `salas abertas
agora` below it is this process's peer map; the SFU card is the SFU's own
count. When they disagree the card says so (`api diz 2 salas`), which is the
symptom of somebody being in a call on one side and not the other.

The same host rides on `/ready`'s `livekit` check (`{ ok, ms, host }`), so an
external monitor sees the rollback too, and in the health table's footer.
Hostname only, ever: never the API key or the secret. Every voice client is
already handed that host in its session token, so it is not a secret; it is
just not repeated anywhere it does not earn its place.

### The capacity card is the one live thing on the page

Every other number here is from the API's 30-second cache. The `runtime` block
is not: the API samples it on each request, because a *cached* queue length
reads as calm during the one event it exists to report.

It shows two things, and they are different kinds of number:

- **WebSockets open now**, plus the peak. Every signed-in client holds one for
  its whole session, so this is the closest thing the process has to "people
  connected". The peak is exact rather than sampled — the API measures it on
  every connection, and a maximum is always reached immediately after one opens.
- **The Postgres pool**: one block per connection it may hold (`PG_POOL_MAX`),
  filled by how many are checked out, amber from 80% and red the moment anything
  queues. Beside it: in use, **na fila**, and the peak queue length.

**`na fila` above zero is the earliest honest warning this system can give**:
nothing is broken, nothing is slow enough for anybody to complain, and requests
are already standing in line for a connection.

**It is not, on its own, proof that the pool is exhausted.** pg queues a request
whenever it cannot hand it a connection *in the same tick* — including while the
pool is still opening its first connections, which is every cold start. Measured
locally: a single `/api/admin/metrics` call against a fresh pool queues 14
requests even with `PG_POOL_MAX=40`, where there was never any shortage. So:

| Reading | Means |
|---|---|
| queue > 0, pool **not** full | amber. A burst the pool absorbed. Normal after a deploy. |
| queue > 0, pool **full** | red. The ceiling is the constraint. This is the wall. |
| `pico em uso` == `PG_POOL_MAX` | the wall was hit at some point since the card started counting, even if everything looks calm now. |

Red is reserved for that middle row, because a colour that appears on every
deploy stops being read.

The queue is deliberately not drawn as more blocks — it is unbounded, and 170
people waiting must not render as a wider bar that looks like more capacity.

The peak queue is observed at checkout (there is no event for *joining* the pool
queue), so it can sit slightly below the true instantaneous peak and can never
exceed it. Both peaks reset on deploy and at São Paulo midnight, and the card
says which by naming the time it has been counting from.

### The occupancy chart is the only thing here with a history

Everything else on this page is "agora" or "last 24 h", and the voice peak in
`/metrics` is a counter this process keeps in memory that every deploy resets.
So the evening after a spike there was nothing left to look at. **quantas
pessoas em chamada** is the persistence: a sampler on the API writes one row a
minute with how many people were in calls and which media path carried them,
rolls each reporting day up into peaks, and this card reads it back.

Three series, drawn as grouped columns and **never stacked**: `total`,
`servidor de mídia` (the LiveKit SFU) and `ponto a ponto` (mesh).

**On the 30-day view the three numbers do not add up, and the card says so.**
They are three independent maxima over the same day: the busiest minute for the
SFU is almost never the busiest minute overall, so `mesh + livekit` is not
`participants` and a stacked chart would draw a total nobody ever measured. The
daily rollup also has no per-path room split, so the room counts are only ever
reported for the day as a whole.

Clicking a column (or picking from the **ver um dia** select, which is the
keyboard way in) re-reads that one day at minute resolution and swaps the card
for three lines, with **voltar aos 30 dias** to come back. Minute points are
instantaneous samples rather than peaks, so on that view the total *is* the sum
of the two paths, and the note under the chart changes to say it.

Retention is asymmetric on purpose: **minute rows are kept 21 days**, which is
long enough to look back at the last few weekends, and the **daily peaks are
kept indefinitely** (365 rows a year).

The footer line is the part that matters when something is wrong. It renders
`lastSampleAt` as a relative time, and when that is null or older than five
minutes it says **amostrador parado** instead. A dead sampler and a quiet night
draw the same flat line, and this dashboard's whole rule is that working and
silently-not-working must not look identical.

### How often it reads, and how it says the reading is old

The page polls every **30 seconds**, which is the API's own cache window:
faster re-reads the same payload, slower throws away freshness the API is
already offering. A **hidden tab does not poll at all** (a phone left on this
page in a pocket used to call the API all night for nobody), and returning to
the tab reads immediately, so what an operator sees after unlocking a phone is
current rather than however old the last poll was. The **atualizar** button in
the header forces a read; a read already in flight is never started twice.

Age is stated in two places rather than left as arithmetic: the header says
`lido <stamp> · há N min`, and once the last good read is older than 75
seconds the live chip turns amber (`leitura parada`) and a banner says how old
the numbers on screen are. The numbers themselves stay: they were real, they
are just not now.

### Nothing on this page is illustrative

The page used to boot with a set of plausible seed numbers and swap them for
live ones once `/metrics` answered. Sections with no live source kept them and
were badged "dados representativos". **That is gone.** A plausible number on a
dashboard gets read as a real one, it survives a screenshot, and at a glance it
is indistinguishable from a stale reading.

What happens instead:

- **Before the first read:** skeletons. They draw the shape of the content and
  never a digit.
- **After a successful read:** real numbers only.
- **If the read fails:** an explicit failure box naming the reason, with a retry
  button. The skeletons stay. No figure appears anywhere on the page.
- **If a read fails *after* a good one:** the last real numbers stay on screen
  and the header chip says when they were read.
- **If the API answers without a block this page knows about** — the dashboard
  deploys in seconds and the API restarts every live call, so the two are
  deliberately not released together — that section hides itself and says the
  API is older than the field. It restores itself on the next poll once the
  field arrives; no reload needed.

Empty and off are also kept distinct from broken: "ninguém em chamada agora" is
a result, and a `COMMUNITIES_ENABLED` that is unset gets its own panel
explaining that the zeros mean the feature is off rather than unused.

### Sources

Live, from `GET https://api.pqp.gg/api/admin/metrics` (proxied as `/metrics`):

- **`runtime`**: open WebSockets and the connection pool (`max` / `total` /
  `idle` / `waiting`, plus `busy` and a `pressure` verdict), with peaks for
  sockets, queue and checked-out connections since `peakTrackedSince`. Sampled
  per request, not cached, and it costs nothing: every value is a property
  read, never a query
- users (total, new in 24h, new per hour, new per day over 14 days), servers
- messages in 24h and per hour, last hour, delta against the previous 24h,
  distinct senders, active text channels
- **automated messages in 24h** (webhooks + the house cast), drawn as a share
  of raw traffic beside the human count and never folded into it
- channel composition (text / voice / category / thread), plus the detail
  behind the canais tab: conversations, private channels, never-used channels,
  busiest channels
- user adoption and activity: handle / avatar / banner / age check, active over
  7 days, accounts in the art. 18 deletion window, and a returning-writer share
  over accounts older than 24 hours. **Messages are the only per-user activity
  this schema records**, so somebody who reads without posting counts as
  inactive; the pane says so rather than letting it read as retention
- **`sfu`**: the media server as the media server sees itself. `configured`,
  `host` (hostname only), `reachable`, `ms`, `failure`, and `rooms` /
  `participants` / `largestRoom` when it answered. Its own 10-second cache in
  `server/src/voice/sfu-stats.ts`, not the 30-second one, and concurrent
  callers share one probe: the API asks the SFU at most six times a minute no
  matter how many dashboards are open
- voice: rooms open now (with names, who is screen-sharing, which media path
  each one is pinned to, and — cluster-wide, when `VOICE_REGISTRY=postgres`
  supplies `voice_rooms.created_at` — how long it has been open; the
  in-process fallback knows the path but not the open time, and the field is
  additive so the previous dashboard build keeps working against it), people
  in them, the largest room now against the practical mesh limit (amber past
  6), and the largest room today (process-local; it resets on deploy and at
  São Paulo
  midnight)
- **call quality, last 7 days**: the full 1-to-5 distribution as bars, the
  average, the share that gave 4 or 5, the split by transport (mesh vs the
  LiveKit SFU, both always listed so "no SFU calls yet" is visible), and the
  notes people wrote, which the client only asks for on a 3 or less. Beside
  the transport split, good calls (4 and 5) against low ones (1 to 3): packet
  loss and RTT medians, the share with a reconnect, the share relayed and the
  audio faults seen, from the media reading every web rating now carries
  (`callRatings.mediaByBand`; the first row says how many of the ratings in
  each band measured anything, since phones and old bundles send none)
- the five most active servers of the last 24h
- first-touch acquisition and landing pages
- **quem fica, por canal**: the same channels, judged on who stayed rather
  than who arrived. A 30-day signup cohort (excluding the last 24h, since
  those have not had a chance to return) against whether they posted in the
  last 7 days. Reading counts as absent here, the same limit the returning-
  writer share carries, so it is a tool for comparing channels and not for
  quoting a retention rate. Cohorts under 10 are greyed as a short sample.
- **game connections**: per provider, how many accounts linked Steam /
  Battle.net / Twitch and how many chose `public`, plus how many accounts linked
  *anything* — which is not the sum of the rows, since one person can link two
  providers. A provider with no credentials on the API is labelled **desligado**,
  because a zero there means nobody could link rather than nobody wanted to.
  Every share is over `connections.ofUsers`, which is `users.total` in the same
  payload: all human accounts that exist, not a window and not actives
- **communities**: totals, per category, and the listed communities with member,
  channel and message counts. Gated on `COMMUNITIES_ENABLED`
- **moderation**: report and feedback queues by status, bans and unexpired
  timeouts. The `recentFeedback` field is still sent for older copies of the
  page; this page reads the feedback queue from its own route instead
- the deployed API commit (`APP_VERSION`) and the excluded account kinds
- **product**: accepted friendships and open friend requests, claimed
  attachments (total and last 24h), invites created in 24h plus cumulative
  invite uses, and push subscriptions by platform (`web` / `apns`)
- **`product.invites.joinsByRef7d`**: every tagged invite join in the last 7
  days, by the `?ref=` a link carried (`convite`, `discord`, ...). Untagged
  invite joins are not listed
- **`product.serverJoins.bySource7d`**: every server join in the last 7 days,
  by DOOR (`server_members.join_source`): `invite`, `sso`, `community_address`
  (the `pqp.gg/c/<slug>` page and its `?join=` intent through sign-up),
  `community_directory` (the directory card), `qg_hint` (the QG corner-card
  nudge), `default_placement` (first-run placement into the instance's
  default community). Instance-wide, not per server — see "joins by source,
  per server" below for that. A join whose door was not recorded is not
  listed here; that is expected for anything joined before this column
  existed and for a server's owner (creating a server is not a join)

Live, from `GET https://api.pqp.gg/api/admin/voice-occupancy` (proxied as
`/occupancy`, same machine token, same 8 s timeout):

- **voice occupancy over time**, which is the one historical block on this
  page. `?days=30` gives one point per reporting day, each the **peak** of that
  day; `?day=YYYY-MM-DD` gives one point per minute of that day, **as sampled**.
  Every point carries `participants` / `mesh` / `livekit`, plus `rooms` and
  `largestRoom`. On daily points the three participant numbers are independent
  maxima and do not sum, and `meshRooms` / `livekitRooms` are always 0 (the
  rollup has no per-path room split), so the card does not draw them
- `lastSampleAt` rides along as proof the sampler is running. Null or older
  than five minutes and the card says the sampler looks stopped rather than
  drawing a flat line that reads as an empty night
- Read on a slower cadence than everything else: **once on load**, then at most
  every five minutes, whichever section is showing. It is read on load rather
  than on first sight of the chart because **agora** states today's peak
  against the last seven days, and that verdict has to be there before anybody
  clicks anything; it is the same endpoint the page already called, at the same
  once-per-five-minutes ceiling. **atualizar** in the header forces it. It is fired and never
  awaited, so a slow occupancy read cannot delay the numbers an incident is
  read from
- Server side: `server/src/services/voice-occupancy.ts`, retention 21 days at
  minute resolution and forever for the daily peaks

Live, from `GET https://api.pqp.gg/api/admin/user-activity` (proxied as
`/activity`, same machine token, only `days` and `weeks` forwarded):

- **quem usa e quem volta**, under **ao longo do tempo**. Daily, weekly and
  monthly actives (DAU, WAU, MAU), DAU/MAU, a 90-day chart, and retention by
  signup week (day 1, days 7 to 13, days 30 to 36 after the signup day).
- "Active" means the app connected that São Paulo day (an authenticated
  WebSocket on web, desktop, iOS or Android), the person did something in it
  (opened a channel, sent, reacted, typed, joined a call or a watch party),
  or sent a message.
  Watch party viewers and voice-only users count. Automatic frames such as
  WebRTC signalling do not. The API writes one row per person per day to
  `user_activity_days`, batched once a minute per process.
- Honest limit: an app left open counts again on any day it reconnects, and an
  API deploy reconnects every open app. Read "ativos" as "had pqp open".
  "Escreveram" is the strict measure.
- `trackingSince` is the day after the first row, because the deploy that
  started tracking landed partway through its day.
- Two measures are shown side by side and never blended. "Escreveram" (sent a
  message) goes back to the first message. "Ativos" only exists from the day
  tracking started (`trackingSince`). A window that reaches back before that
  day is null, not a low number, so the chart does not jump on deploy day.
- A cohort bracket only counts once it is over. A recent week shows "ainda
  não" or "de N" instead of a low rate.
- Headline numbers are yesterday's, the last complete day.
- **custo por ativo · mês** divides `MONTHLY_COST_USD` (a Worker secret, see
  below) by MAU. Unset, the card asks for it. The Worker adds the figure to
  the response as `operatingCost`, so it never reaches the API.
- Read the first time the section is opened, then at most every five minutes
  while it has been opened. The API caches the report for five minutes because
  it scans months of messages.
- Server side: `server/src/services/user-activity.ts`.

### Server bots

Live, from `GET https://api.pqp.gg/api/admin/bots` (proxied as `/bots`, same
machine token, no query forwarded). It is a read, and counts and money only:
no persona, no knowledge text, no message, no user id and no bot id. Server
names are the one label, as in "most active servers". Nothing in the payload
says who asked what.

The window is the 30 São Paulo days before today plus today, 31 days, every one
present (a day with nothing is a row of zeroes). Those are the same days the
daily reply cap and the dollar ceiling reset on. Every "window" total covers
all 31. Distinct people and servers are counted once over the window, never as
a sum of daily counts.

The section shows:

1. **A verdict**, from `botsHealth` in `site/insights.js` (tested in
   `test/bots-health.test.js`). Failing a lot needs at least 10 runs and a 10%
   failure rate (25% is bad), for the last seven days and for today on its own.
   Spending fast is against the ceiling: 70% of it spent, a projection past it
   (only after four hours of the day and a quarter of the ceiling), or three
   times the previous seven days' average. A refused call or a spent ceiling is
   bad. No bots, or no runs in seven days, is "off", not "healthy".
2. **Adoption**: bots that exist now, how many are on, servers with a bot,
   bots created in the window, and bots that ran in the window and no longer
   exist. Two honest limits: a bot deleted before it ever ran leaves nothing
   to count, and "created" counts only bots that still exist.
3. **Use per day**: runs, replies and failures as lines, distinct people and
   servers per day, and today's distinct counts.
4. **The funnel**, today and over the window: called (runs), answered,
   staged a plan, confirmed, actions done. The stages do not nest. A small
   reversible plan runs without a "sim", so "confirmed" is smaller than
   "staged". "Actions done" counts steps, and one plan has several. A "sim" is
   itself a run.
5. **What it is used for**: plan steps by tool (window) and runs by trigger
   (mention, reply, name, follow-up, decision; last seven days).
6. **Cost**: spend per day against the ceiling (`BOTS_MAX_USD_PER_DAY`), today
   as a bar with the time until it resets, dollars per 1,000 replies, cost by
   model for the last seven days, and the ten servers that cost the most.
7. **Limits**: replies the per-server cap refused (`BOTS_REPLIES_PER_SERVER_DAY`)
   and calls the dollar ceiling refused. The notice a member sees when a limit
   holds an answer is sent to their sockets and stored nowhere, so there is no
   count of notices, and none is invented.

Where each number comes from decides what a deleted bot does to it:

- History is the rollups with no foreign key (`server_bot_stats_daily`,
  `server_bot_tools_daily`, `server_bot_people_daily`) and the usage and spend
  tables. A deleted bot or server keeps its past there. A deleted server shows
  as "servidor apagado" in the cost table.
- The trigger mix and the cost by model read `server_bot_runs`, which goes
  away with its bot. A bot deleted last week is in last week's usage and not
  in this week's mix.
- Spend per day is `server_bot_spend_daily.reserved_micros`: what the instance
  reserved and then settled to the real cost of each call, on the same books as
  the ceiling. Dollars per 1,000 replies divide it by replies posted, so a call
  that ended in a skip, a question or a failure costs money and adds no reply.
  Cost by model and cost by server come from two different tables, so their
  totals need not match.
- The people rows are pruned after 90 days. The window is shorter.

Read when the tab opens, then at most once a minute while it has been opened,
and on **atualizar**. The API caches the report for 30 seconds. An API that
predates the route answers 401 or 404 and the section says so instead of
drawing zeroes.

Server side: `server/src/services/bot-admin.ts`. The plan is
`docs/plans/CUSTOM_BOTS.md`.

### The feedback queue

Live, from `GET /api/admin/feedback` (proxied as `/operator/feedback`, only
`status`, `kind`, `before` and `limit` forwarded), and written back through
`PUT /api/admin/feedback/resolve` (`/operator/feedback-resolve`):

1. Every item shows the whole text, its kind, status, time and number.
2. It shows who sent it: display name, tag, @handle linked to the public
   profile, account age, and how many items that person has sent and had
   confirmed. No account id and no email.
3. It shows where they were, from `feedback.context`: platform, app version,
   browser and OS (parsed from the user agent the API read from its own
   request header), window size, language, the app route, whether they were
   in a call and on which media path, whether a watch party was live, and the
   Grafana Faro session id. Items sent before this change, or from a client
   that sends none, say so.
4. Filters: status (open, confirmed, closed, all) and kind. 25 at a time, with
   "carregar mais".
5. **confirmar** sets the status to confirmed. On a bug it also grants the
   author the caça-bugs badge, in the same transaction. **fechar** is for
   handled, duplicate or not actionable.

The web and desktop feedback box says under the button what travels with it.
The iOS and Android apps have no feedback box yet.

This is the first route on the machine token that names a person. That is why
it is its own read, fetched when **moderação** is opened, and not a field on
`/metrics`.

### Which app a user is on

For "I can't hear" and "my share has no sound" reports: the latest platform
and app a named person connected from. Two ways in, one payload:

- `GET /api/admin/users/:userId/client`, for an **instance moderator**
  (`INSTANCE_MODERATOR_CLERK_IDS`). Anybody else, including the person asked
  about, gets the same 404 as the rest of `/api/admin` (the deployment's
  operators are not a fact to confirm), and a signed-out caller a 401.
- `GET /api/admin/user-client?userId=` (or `handle=`, or `tag=name#1234`), for
  the **machine token**; the Worker proxies it as `GET /operator/user-client`.
  A GET and nothing else: there is no write. No page draws it yet; use it
  from the command line:

  ```bash
  curl -s -H "Authorization: Bearer $ADMIN_METRICS_TOKEN" \
    "https://api.pqp.gg/api/admin/user-client?handle=rafa" | jq .
  ```

The answer is `latest` (the most recently seen client), `clients` (one per
platform seen in the last 90 days, newest first) and `notRecorded`. Each
client carries `platform` (`web`, `desktop`, `ios` or `android`), `appVersion`,
`osFamily` (`windows`, `macos`, `linux`, `ios`, `android`, `chromeos`),
`browserFamily` (`chrome`, `edge`, `firefox`, `safari`, `opera`, `samsung`,
`electron`), `firstSeenAt` and `lastSeenAt`.

What is stored, and what is not:

- One row per (account, platform) in `user_client_platforms`, written when a
  WebSocket authenticates, batched once a minute per process. `lastSeenAt` is
  accurate to about an hour (a fact already written is not written again for
  an hour), so it says "was on this recently", not "is online now".
- It is the families parsed from the upgrade request's `User-Agent`
  (`server/src/lib/client-agent.ts`). The string itself, the IP address, a
  device model and browser or OS versions are never stored. Rows not seen for
  90 days are deleted daily; deleting the account deletes the rest.
- **What the apps do not tell us today.** No app sends its version on the
  socket, so the version is only what the server can already see. The desktop
  shell's version comes from Electron's user agent (`pqp/0.2.7`). The iOS app
  gives its **build number** (URLSession's user agent), not the marketing
  version. The Android app (OkHttp's default agent) gives its platform and
  **no version**, and the web client gives no build id: for the web the
  question "which deploy was that tab on" is still not answerable from here.
  The `auth` frame accepts an optional `client: { platform, version }`, so an
  app can start declaring both with no server release; nothing sends it yet.
- Never on a public profile, in `/api/me`, or visible to a member or a server
  owner. Disclosed in the privacy policy ("Which app you use").
- Server side: `server/src/services/client-platforms.ts`.

Live, from `GET /api/admin/servers` and `GET /api/admin/server-channels`
(proxied as `/operator/servers` and `/operator/channels`, same machine token),
and written back through `PUT /operator/server-live-hls`,
`PUT /operator/channel-transport` and `PUT /operator/channel-sfu-region`:

- **servers**, searched by name (`?q=`, `ILIKE`, 25 at a time): member count,
  watch party channels, the `live_hls_enabled` row, the **effective** answer
  and which of the three inputs produced it, the same triple for low latency
  (`live_hls_ll_enabled`, its own effective answer and source), and whether
  this process is running an egress for that server right now
- **a server's voice and watch party channels**: the `voice_transport`
  override, the transport this process has **pinned** for a room that is open,
  and what a room opening now **would** be pinned to plus the reason, computed
  by `resolveVoiceTransport`, the same function the join path calls, so the
  page cannot drift from what actually happens
- **a channel's SFU region**, only when the API runs more than one
  (`LIVEKIT_REGIONS`): "país" (the first joiner's `CF-IPCountry` decides) or
  one region id, applied to the next room that opens. Watch party channels
  show "sempre <home>" and take no override. The voz / sfu section lists each
  box's own reading and how many WebSocket upgrades arrived with a country,
  which is the check to read before routing anybody. See
  `docs/plans/SFU_REGIONS.md`
- Server side: `server/src/services/operator.ts`, the route table in
  `server/src/api/index.ts`, tests in `server/src/api/operator.test.ts`

Live, from `GET /api/admin/watch-party-waitlist` (proxied as
`/operator/watch-party-waitlist`, no query forwarded), and written back
through `PUT /operator/watch-party-waitlist-decline`:

- **the waitlist**: every server with at least one request, waiting first and
  then biggest, each with its individual requests (who asked, their audience
  bucket, an optional note, an optional stream channel), how many members said
  they would watch (`interest`), the bucket histogram, the server's status and
  when its first request landed, plus totals across all servers and how many
  people expressed interest with no server named at all
- the one write here that is not the availability flip above: **decline**,
  which marks a server's waiting rows `declined` and notifies nobody. The
  other action the **lista de espera** table offers, **Ativar**, is not a new
  write: it calls `PUT /operator/server-live-hls` with both `enabled` and
  `lowLatency`, which is the same route "ligar" in **watch party por
  servidor** uses, and the API approves and notifies the waiting requests as a
  side effect of that write landing
- Server side: `server/src/services/watch-party-waitlist.ts`, the same route
  table as above

Live, from `GET /api/admin/flags` (proxied as `/operator/flags`), and written
back through `PUT /operator/flags` and `PUT /operator/flag-overrides`:

- **interruptores** (runtime feature flags, `docs/FEATURE_FLAGS.md`): every
  flag in the registry with its effective value and where it came from (a
  decision here, the environment variable, or the code default), what the
  environment alone would answer (the "sem decisão (env)" column, so an
  operator can see what **seguir a variável** would return to), per-server
  overrides where the flag allows them, and the last 50 changes with who made
  them ("painel" for this Worker's token). **ligar** / **desligar** write the
  global row, **seguir a variável** clears it, and per-server overrides are set
  by searching a server by name inside the flag's row. A flip reaches both API
  instances at once over the cluster bus. The one confirmation: switching a
  `live_hls_*` / `hls_*` flag OFF while a transmission is on air.
- Server side: `server/src/lib/flags.ts`, tests in `server/src/lib/flags*.test.ts`
  and `server/src/api/operator.test.ts`

Live, from this Worker (merged onto `/metrics`, never stored on the API):

- **Android APK button clicks**: `POST /apk-click` from the hosted `/android`
  page, counted in KV, São Paulo day bucket. A click is a click, including
  people who never finish the install. Rate-limited per IP. The path is
  public on purpose; the *read* still needs the password.
- **Android APK downloads**: GitHub `download_count` on `pqp.apk` of the
  rolling `android-beta` prerelease, cached five minutes. That is the file
  leaving GitHub, so it can be lower or higher than clicks.

Live, from `GET https://api.pqp.gg/status.json` (proxied as `/health`): the
component health rows, the headline pill, database latency, and the 24h/7d
uptime behind the infra section.

**A component with no `latencyMs` was not measured, and is never drawn as
`0 ms`.** The row says what is known instead (`respondeu · sem medida própria`,
`no ar · sem sonda recente`), set in the text face rather than the figure face,
because a phrase set like a number reads as a number. `api` cannot time its own round trip from inside itself and never
carries the field; `voice` and `gifs` carry it only once their scheduled
reading has landed. A zero renders as an impossibly fast probe and is
indistinguishable at a glance from a real one, which is the bug this rule
exists to prevent. Say what is actually known instead.

Also on `/metrics`: **`instanceId`**, **`instanceCount`** and **`cluster`** —
which machine answered this request, how many are live, and the same live
counters (sockets, voice participants, HLS sessions, pool) SUMMED across them,
built from the per-instance snapshot each process writes into its own
`voice_instances` row on its 15-second heartbeat. `runtime` stays the local
reading: with two machines behind `api.pqp.gg` a refresh lands wherever the
proxy sends it, so "how big is the service" and "is this machine in trouble"
are two questions and the page now has both. `cluster.reporting` below
`cluster.instances` means the sum is a floor (a worker holds no sockets), and
`cluster.versions` with more than one entry means a deploy is mid-roll.

Also on `/metrics`, and only there: **`statusHistory`**, 24 hours of latency per
component in 30-minute buckets plus that component's own p50 and p95. It draws
the sparkline on each health row and decides the latency verdict, and it is
what makes a number readable — 241 ms means nothing beside a database at 7 ms
and everything beside storage's own p50 of 236 ms. Deliberately not on
`/status.json`: a latency curve is a load curve, and the public page is allowed
to say only "up" and "how often".

`/ready` comes from the `ready` block of
`/metrics`: it is the verdict `GET https://api.pqp.gg/ready` gives UptimeRobot
(200 or 503), with the failing check named, the pool's in-use / max / queued
counts, and the SFU host and its probe latency. It can be red while every `/status.json` row is green, because
it also watches the pool over time (queued for more than 10 s, full for more
than 30 s), which is what the 2026-09-05 Postgres outage looked like from the
inside. See `docs/MONITORING.md`.

The page reads in both light and dark (it follows the system setting; every
colour is a token, so only the palette changes), and nothing scrolls the page
sideways on a phone: wide tables and charts scroll inside their own box, and the
tab bar scrolls rather than wrapping.

Webhook pseudo-accounts and character (house cast) accounts are excluded from
every user and message count, the same way the acquisition report excludes
them; their message volume is reported separately as `messages.automated24h`.

### Joins by source, per server (SQL)

`product.serverJoins.bySource7d` on `/metrics` is instance-wide, which answers
"which doors are people using this week" but not "who found *this* server".
For a single server (an owner asking "where did my 100 new members on
Saturday come from", the 2026-09-26 moonkisticos question this whole feature
exists to answer), run this directly against the database (`docs/DB_RUNBOOK.md`
has the connection string; use the read-only `pqp_ro` role):

```sql
SELECT
  COALESCE(join_source, 'unknown') AS source,
  COUNT(*) AS joins
FROM server_members
WHERE server_id = '<server-id>'
  AND role <> 'owner'
  AND joined_at >= now() - interval '7 days'
GROUP BY 1
ORDER BY 2 DESC;
```

Widen or narrow `joined_at` for a different window (drop it entirely for the
server's whole history), or add `AND join_source = 'community_address'` to
isolate one door. `join_ref` rides alongside `join_source = 'invite'` and adds
the finer `?ref=` tag a shared link carried:

```sql
SELECT
  join_ref,
  COUNT(*) AS joins
FROM server_members
WHERE server_id = '<server-id>'
  AND join_source = 'invite'
  AND joined_at >= now() - interval '7 days'
GROUP BY 1
ORDER BY 2 DESC NULLS LAST;
```

`join_source` is NULL for any membership made before this column existed
(2026-09-27) and for a server's owner, never for a door the app forgot to
name going forward. See the comment on `server_members.join_source` in
`server/src/schema.sql` for the full list of doors and which service writes
each one.

## The redesigned view (`/novo`)

A second page, `site/novo.html`, served at `/novo` behind the same password.
The classic page at `/` is unchanged and stays while both exist.

### Switching between them

1. The classic header has a **visão nova** link. The new header has
   **visão clássica**.
2. Each browser remembers its last choice in `localStorage`
   (`pqp-admin-view`). With "novo" saved, `/` redirects to `/novo` and keeps
   the section (`#tempo` opens `#crescimento`).
3. `/?classico=1` always opens the classic page and saves "classico".

### Six screens

| Screen | Leads with | Details layer (closed rows) |
|---|---|---|
| **Hoje** | a sentence with the conclusion, five numbers with trend lines, "precisa de você", "nas últimas leituras", call peaks for 30 days, busy hours by weekday | the three verdicts, open rooms, service health, voice today, SFU and regions, idle seats |
| **Crescimento** | actives (DAU, WAU, MAU) with a 30/90/180-day chart, the activation funnel, cohort retention, sources with the share that stays | the base, the last 24 hours by hour, signups by day, campaigns, landing pages, 7-day returning |
| **Produto** | call rating and its distribution, low-rating notes, profile completeness rings, top text channels | top servers, communities, game accounts, instance shape, apps and product, calls and rings, Discord imports |
| **Fila** | the feedback inbox: list on the left, the whole item with author and context on the right, confirm and close | report counts, with a link to the full report queue in the app |
| **Apps** | the apps catalog: every app with its state, the global switch, "N de M servidores" and the review; an app opens into its servers (search, only the ones on, a switch each), its review checklist, the public-community unlock and its history | the confirmation of "Desligar em todos" (it says how many sessions end), the reason a switch is locked, written under it |
| **Sistema** | services with 24-hour latency lines and uptime, capacity (pool, WebSockets, SFU), the feature switches | infra, who changed which switch, watch party transmission, and a link to the per-server controls |

### What is real

Every number comes from the same endpoints as the classic page. Nothing is
illustrative.

- **Trend lines** are drawn only from real series: `messages.byHour`,
  `users.byHour`, the daily occupancy peaks, `userDetail.signupsByDay` and
  the `/activity` series. A card with no series has no line.
- **"Nas últimas leituras"** is the difference between two consecutive
  `/metrics` reads: new accounts, servers, rooms that opened, feedback,
  reports and call ratings. There is no event stream behind it.
- **The busy-hours heatmap** averages the minute samples of the last 21 days
  (`/occupancy?day=`, three requests at a time, once per session, only when
  Hoje opens).
- **Before actives are tracked**, the actives cards show who wrote, and say
  when actives start.
- **Apps** (`/novo#apps`, nothing in the classic page): the catalog and its
  writes go through the Worker's `/operator/apps`, `/operator/app-review`,
  `/operator/app-servers`, `/operator/server-apps`,
  `/operator/app-disable-everywhere` and `/operator/app-session-end` routes,
  which forward to the apps routes of the API. A switch changes at once and
  goes back, with the reason in an alert, when the API refuses (a 409 says why:
  `not-reviewed`, `community-locked`, `checklist-incomplete`,
  `version-in-use`). "Desligar em todos" and the community unlock ask first in
  an alertdialog (Cancelar has the first focus, Esc cancels, Enter does not
  confirm). Writes run one at a time, in the order they were asked for. The
  sentences and switch states are in `novo-model.js` and pinned by
  `test/apps-model.test.js`.
- **Every write through the Worker** (not only Apps) must declare
  `application/json` and come from this origin (`src/write-guard.js`, pinned by
  `test/write-guard.test.js`). The browser holds the Basic Auth credentials, so
  without it a page on another site could send a "simple" cross-site POST that
  the Worker would forward with the machine token. A request with a JSON type
  from another site needs a preflight, and the Worker sends no CORS headers.
  On top of that every write carries `X-PQP-Admin: 1`, added by the page's own
  scripts: a header outside the CORS safelist cannot be sent by a plain form or
  a no-cors fetch from another site, so it holds even when a browser sends no
  `Origin`. A request without it is a 403.
- **Writes**: confirm or close a feedback item, and turn a feature switch on
  or off globally. Per-server watch party, low latency, the waitlist and
  channel pins stay on the classic page for now, and the new page links there.

### Motion

The motion is CSS, SVG `stroke-dashoffset` and `requestAnimationFrame`, with
no library. The entrance plays once per screen per session. After it, a 30 s
poll updates text in place: a number that changed tweens and flashes once,
and nothing replays. Charts draw at their container's real width and redraw
on resize. `prefers-reduced-motion` turns all of it off.

### Code

- `site/novo-model.js`: payloads to view models, pure, tested in
  `test/novo-model.test.js`.
- `site/novo.js`: fetching, routing and drawing.
- `site/novo.css`: tokens (the classic palette, dark and light) and motion.
- The verdicts come from `site/insights.js`, shared with the classic page.

## Why it is behind a password

The repo is open source and a `workers.dev` hostname is guessable. The page is
mostly aggregate counts and holds no account id or email, but it is not *only*
counts: the "most active" tables carry the **names of private servers and
channels**, the call-rating notes and feedback entries are **free text people
wrote**, and the feedback queue names **who wrote each item** (tag and handle)
and the device they used.
All of that is more than the public status page is ever allowed to say, and
since the **controles** section landed the password also guards two writes. So
the Worker gates the page, `/metrics`, `/occupancy`, `/activity`, `/bots`, `/health` and every
`/operator/*` route behind HTTP Basic Auth, compared in constant time, and
refuses to serve anything at all (503) while the password is unset. The
`/operator/*` routes are an exact (method, path) table in `src/index.ts`, not a
prefix: `POST` and `DELETE` on one of those paths are a 404, and every other
path stays GET-only as it always was. The one public path is
`POST /apk-click`: it increments a counter and cannot read one. Every response is
`Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Robots-Tag:
noindex`, and `/robots.txt` disallows everything.

Recommended upgrade: put the Worker behind **Cloudflare Access** (free for up
to 50 users). Add an Access application for the `workers.dev` hostname (or a
custom hostname), allow your own email, and the login page replaces the Basic
prompt with a real identity check, MFA, and an audit log. Nothing in this
directory needs to change for that; keep the Basic Auth on as a second layer
or drop it once Access is in front. This is not configured yet.

## Secrets and variables

Nothing secret lives in this directory, in `wrangler.jsonc`, or in the HTML.

| Where | Name | Kind | What |
|---|---|---|---|
| Worker | `ADMIN_DASH_PASSWORD` | secret | Basic Auth password. Unset: the Worker serves nothing. |
| Worker | `ADMIN_DASH_USER` | var (in `wrangler.jsonc`) | Basic Auth username, default `operador`. |
| Worker | `ADMIN_METRICS_TOKEN` | secret | Bearer token sent to the API on `/metrics`, `/occupancy`, `/activity`, `/bots` and the `/operator/*` routes. Never reaches the page. Since the controls landed it can WRITE two columns; what it can reach is the table in `server/src/api/index.ts`. |
| Worker | `API_ORIGIN` | var (in `wrangler.jsonc`) | `https://api.pqp.gg` |
| Worker | `MONTHLY_COST_USD` | secret | What the hosted instance costs a month, in US dollars, for "custo por ativo". A secret only because the repo is public. Unset: the card asks for it. |
| Worker | `APK_CLICKS` | KV | Click counter for `POST /apk-click`. Binding in `wrangler.jsonc`. |
| Worker | `GITHUB_REPO` | var | `rafaelcg/pqp` — release looked up for the APK download count. |
| API (Fly) | `ADMIN_METRICS_TOKEN` | secret | The same value. At least 16 characters or the API treats it as unset. |

Generate the token once (`openssl rand -hex 32`) and set it on both sides:

```bash
# Fly (the API). This restarts the machine.
fly secrets set ADMIN_METRICS_TOKEN=... -a pqp-api

# Worker
cd tools/admin-dashboard
npx wrangler secret put ADMIN_METRICS_TOKEN
npx wrangler secret put ADMIN_DASH_PASSWORD
```

An instance moderator (`INSTANCE_MODERATOR_CLERK_IDS`) can also read the same
endpoint with their own Clerk session; the token exists because the Worker has
no session. Everybody else gets a 404, the same answer as a route that does not
exist. Server side: `server/src/services/metrics.ts`, gate in
`server/src/api/index.ts`, tests in `server/src/api/metrics.test.ts`. The
counts are cached in memory for 30 seconds; the `runtime` block is not, and the
cache is typed as `Omit<AdminMetrics, "runtime">` so it cannot become so by
accident. The live values themselves come from `server/src/lib/runtime.ts`
(tested in `runtime.test.ts`), which nothing queries.

## Further UX work, in priority order

Not done, in the order worth doing. The list is about this page during an
incident, which is the only time it has to be good.

1. **Only voice has any history.** The occupancy card is the one block with a
   memory, and the health table now carries 24 h of latency per component. Two
   things still have none: `runtime` and `sfu`. An operator cannot tell a pool
   queue that has been climbing for ten minutes from one that appeared this
   second, which is exactly the question during the 2026-09-05 Postgres event.
   The page polls every 30 s and could keep its own in-memory ring of the last
   hour of both and draw a sparkline under each, with no API change and no
   storage. It resets on reload, which is honest and still enough.
2. **No alerting anywhere.** Somebody has to be looking at the page. A red
   verdict could at least become the tab title and the favicon (`(!) pqp
   admin`), so a dashboard left open in a background tab is worth something.
3. **The mobile layout still assumes a desk.** The rail collapses to a
   scrolling strip and the health table drops its chart column, but the wide
   tables (busiest channels, communities, acquisition) are still horizontal
   scrollers on a phone, which is a bad way to read a ranking. Under ~620 px
   they should stack into rows instead of scrolling.
4. **Colour is the only channel for state.** Green, amber and red carry every
   verdict on the page, with no icon or shape behind them. Adding a glyph to
   the amber and red states (and checking the palette against a deuteranopia
   simulator) costs nothing and would not need to be revisited.
5. **`aria-live` on nothing.** Numbers change under a screen reader with no
   announcement; the signals strip and the three verdicts are the regions that
   should be polite-live.
6. **The signals strip cannot be scanned in a fixed order.** Pills appear and
   vanish with the data behind them (`elenco da casa` and `apk` hide themselves
   when empty), so the SFU pill is not always in the same place. The three
   verdicts already have fixed slots; the strip above them does not.
7. **No visible tie to the runbook.** `docs/MONITORING.md` says what to do when
   `na fila` is climbing or the SFU is unreachable, and the page that shows
   those states does not link to it.

## Deploy

```bash
cd tools/admin-dashboard
npm install                     # wrangler + types, local only
npm run check                   # tsc over the Worker
npm run dry-run                 # bundles without deploying
npx wrangler deploy             # updates the existing pqp-admin Worker
```

`wrangler deploy` keeps secrets already set on the Worker; only `vars` in
`wrangler.jsonc` are overwritten. To run locally, put the two secrets in a
`.dev.vars` file here (git-ignored) and `npm run dev`.

Test the API side directly, with the token:

```bash
curl -s -H "Authorization: Bearer $ADMIN_METRICS_TOKEN" https://api.pqp.gg/api/admin/metrics | jq .
curl -s -H "Authorization: Bearer $ADMIN_METRICS_TOKEN" "https://api.pqp.gg/api/admin/voice-occupancy?days=30" | jq .
curl -s -H "Authorization: Bearer $ADMIN_METRICS_TOKEN" "https://api.pqp.gg/api/admin/user-activity?days=90&weeks=12" | jq .
# signups by source in the last 3 hours (aggregate counts; ?hours= is 1 to 168, ?days= up to 90)
curl -s -H "Authorization: Bearer $ADMIN_METRICS_TOKEN" "https://api.pqp.gg/api/admin/acquisition?hours=3" | jq .
curl -s -H "Authorization: Bearer $ADMIN_METRICS_TOKEN" "https://api.pqp.gg/api/admin/servers?q=cine" | jq .
# without it: 404
```

To run the whole thing locally, including the writes: a local API with
`DEV_AUTH_BYPASS=true` and an `ADMIN_METRICS_TOKEN`, then

```bash
cd tools/admin-dashboard
npx wrangler dev --var API_ORIGIN:http://127.0.0.1:3001
```

with the two secrets in `.dev.vars` (git-ignored).

## Not in the pnpm workspace

Like `tools/ambient`, this directory has its own `package.json` and its own
`npm install`. The repo's root lint covers the TypeScript here; the repo's
typecheck and `pnpm test` do not, which is what `npm run check` is for.

The one exception is `site/insights.js`, whose tests **do** run in CI:

```bash
node --test tools/admin-dashboard/test/*.test.js
```

No dependencies and no runner: the module is a plain IIFE that assigns
`globalThis.PQPInsights`, so the page loads it with a `<script>` tag and the
test imports it for its side effect. Everything else on this page is markup and
rendering, which CI cannot judge; the verdicts are arithmetic that produces a
sentence somebody acts on, which it can.
