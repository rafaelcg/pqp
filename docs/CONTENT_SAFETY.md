# Content safety: image scanning

pqp.gg accepts user-uploaded images. This document says what is checked, what is
not, what happens on a hit, and what the operator has to obtain to close the
gaps that code alone cannot.

It is deliberately blunt about the residual risk. A safety document that reads
like a feature announcement is worse than none, because it makes the untouched
parts invisible.

> **Status:** `CONTENT_SCAN_PROVIDER` is **set on the production API** (since
> 24 August 2026, see `docs/HANDOVER.md`), so image scanning is live and
> fail-closed there. A deployment without it records `scan_status =
> 'unscanned'` on every attachment and Baú upload row, which is the honest state
> and not a pass. Turning it on is a variable and a restart —
> [Turning it on](#turning-it-on). **Text** has its own, separate check that
> needs no configuration: [The built-in text filter](#the-built-in-text-filter).

---

## The built-in text filter

Image scanning does nothing for words, and AutoMod (below) is an empty list an
owner has to fill in. App Store Guideline 1.2 asks for "a method for filtering
objectionable content", so pqp has a **built-in baseline**: a short list of
slurs and threats that needs no rule written by anybody. **It is OFF by
default.** Nothing is filtered on any surface until somebody turns it on
(Rafael's decision, 2026-11-05: friendly text is not ours to filter). It is
turned on by the operator, globally or for one server, from the dashboard, or by
a server's owner for their own server in AutoMod settings. The App Review
demo server ("pqp review", seeded by `review-seed.ts`) has it on.

Code: the list and the matcher are `packages/shared/src/automod-baseline.ts`
(pure, shared with the web settings page's test box); the enforcement is
`checkBaselineText` / `checkAutomod` in `server/src/services/automod.ts`.

**Where it runs, once it is on.** Public surfaces only: every surface that already ran AutoMod
(a server message and its edit, a forum post title and body, a story), plus the
ones that never did: Baú comments and Baú posts (title, body, teaser), and the
names a person picks for themselves (display name, tag name, handle, the
recado). It does **not** read: **direct messages and group messages, nor their
edits** (a private conversation between people who chose each other is not read
by the built-in filter; the owner's own AutoMod rules never applied there
either, there being no server, and the image scanning, reports and blocking are
unchanged), a name that comes from the sign-in provider at first registration
(refusing it would refuse the account), voice, file names, link previews, or a
server's own name and channel names.

**What is on the list.** Two classes, English, Portuguese and a short Spanish
list, whole words and phrases only:

| Class | What it holds | Examples (the full list is `BASELINE_TEXT_LISTS`) |
|---|---|---|
| `slur` | racist, homophobic, transphobic and ableist slurs; hate slogans | `nigger`, `faggot`, `retard`, `viado`, `crioulo`, `maricón`, `white power` |
| `threat` | telling somebody to kill themselves, rape threats, calls to kill a group, sexual content about children | `kill yourself`, `kys`, `vou te estuprar`, `te voy a violar`, `vai se matar` |

**What is deliberately not on it.** Insults: `fuck you`, `fuck off`, `cunt`,
`slut`, `vai tomar no cu`, `arrombado`, `chinga tu madre` and their kind were on
the first version of the list as an `abuse` class and were taken out, because
banter between friends is not ours to filter. Ordinary swearing (shit, damn,
merda, porra, caralho, mierda, joder, "puta que pariu", "filho da puta"), a
plain "I'll kill you" or "vou te matar" (it is how people trash-talk in a
game), and every word that is also an ordinary word (veado, macaco, mongol,
retrasado, Niger, snigger, fagot) are not on it either. A filter that fires on
how friends talk gets turned off or left; the point is the worst of it. Widening the list is an edit to
`BASELINE_TEXT_LISTS` and a case in `automod-baseline.test.ts`.

**How it matches.** The text is folded by `normalizeForAutomod` (lowercase,
accents stripped so `você`/`voce` and `maricón`/`maricon` are one word,
fullwidth, Cyrillic and Greek look-alikes mapped to Latin, zero-width characters
dropped) and matched as whole words, never substrings (so "Scunthorpe",
"assassin" and "viaduto" pass). Then it is read four more ways, and a hit in any
counts: leetspeak (`n1gg3r`, `f@ggot`, `sh!t`), stretching (`niiiigger`,
`kiiiill yourself`), spelled-out letters (`k i l l  y o u r s e l f`,
`n.i.g.g.e.r`) and phrases typed solid (`killyourself`). It does not catch sarcasm, a quoted slur, a
new coinage, another language, or a word censored with `*`. It is a first line.

**What the author sees.** The message is not sent and the sender gets
`message-rejected` with `reason: "automod"` and a fixed sentence,
`BASELINE_REJECTION_MESSAGE`: "This message was not sent: it breaks pqp's rules
on abusive language." The web client draws that in the reader's language
(`chat.reject.baseline`); the native clients show the sentence as it comes. A
Baú comment or post and a profile name answer 400 or 422 with the same sentence.

**What is kept.** Never the text. A hit in a server writes the usual
`automod.block` audit row (visible to the server's admins) with `reason:
"baseline"` and `matched` set to the **class** (`slur`, `threat`), not
the word, plus a `[pqp] automod.baseline surface=... class=...` log line. A hit
in a profile name writes the log line only (surface, class, user id).

**Who can switch it on or off, and who is exempt.**

- The **operator**, live, with the runtime flag `default_text_filter` (**default
  off**, global or per server; dashboard, controles, interruptores; env
  `DEFAULT_TEXT_FILTER=true`, only the word `true` turns it on). Precedence is
  the usual one: the server's override, the global row, the variable, off.
- A server's **owner** (Manage Server), for their own server, in AutoMod
  settings (the row at the top, "pqp's built-in filter"): `PUT
  /api/servers/:id/automod/baseline {enabled}`. Either direction writes one row
  in `server_text_filter_settings` (`disabled = FALSE` is on, `TRUE` is off;
  no row follows the operator's flag), and the owner's row wins for that server,
  so a later change of the flag never flips a server whose owner chose. A Manage
  Messages cargo can read the state but not change it. A change is audited as
  an `automod.rule_update`.
- **Nobody is exempt** once it is on, owners and admins included: AutoMod's
  staff bypass exists so an owner is never locked out by their own list, and the
  baseline is not their list. Profile names have no server, so they follow only
  the operator's global answer (an owner's opt-in does not reach them). Direct
  and group messages are not read at all.

---

## What is scanned

Every place a user can put an image in front of other people, and whether the
scanner sees it once `CONTENT_SCAN_PROVIDER` is set. "Skipped" is recorded on
the row and is not a pass.

| Surface | Scanned | When | Where the verdict lives |
|---|---|---|---|
| Chat attachments, images (stored, and remote GIFs) | **yes** | On send, before the message claims it | `message_attachments.scan_*` |
| Chat attachments, video / audio / PDF | skipped | same | same |
| Baú (Community Home) media, images | **yes** | On `POST .../home/media/claim`, before the upload can go on any post | `community_home_media_uploads.scan_*` |
| Baú video cover (custom poster) | **yes** | A cover is an ordinary Baú image upload through the same claim | same |
| Baú video (main file and phone cut) / PDF | skipped | same claim | same |
| Server icon imported from Discord | **yes** | During the import, before it is set | not recorded; refused icons are discarded |
| Custom server emoji | **yes** | On `POST /api/servers/:id/emoji`, before the emoji exists | `server_emoji.scan_*`; refused ones in `server_emoji_quarantine` |
| Chat text in server channels, forum posts, stories, Baú comments and posts, profile names | **only where it is switched on**, the [built-in text filter](#the-built-in-text-filter) (off by default) | Before the text is stored | `automod.block` audit row (servers) or a log line |
| Direct and group messages (text) | **no**, by decision: the built-in text filter does not read private conversations | | |
| Avatars and profile banners (`avatars.ts`) | **no** | | |
| Server icon / banner / community featured image uploaded in the app (`server-images.ts`) | **no** | | |
| Jam song cover (`PUT /api/jam-songs/:songId/cover`) | **no** in a channel | | The claim checks the bytes are a real JPEG, PNG or WebP, not that they are acceptable. The author or a moderator can remove one at any time, even with the flag off. |
| Public jam cover (`jam_public`, [Public jams](#public-jams)) | **yes** | On the worker, once per picture, at least 16 minutes after its upload; not public until it passed | `jam_public_cover_scans`; refused ones in `jam_public_quarantine` |
| Public jam camera video | **yes**, sampled frames (the first, then one every 5 s, at most 24) | Same, only on a process with ffmpeg; the part is audio only publicly until it passed | `jam_public_tracks.video_scan_*`; refused ones in `jam_public_quarantine` |
| Public jam audio | **no** | | Nothing here listens to audio. Stated in docs/JAM_PUBLIC.md too. |

The last two rows are open gaps, not decisions. The community featured image
in particular is shown on the public `pqp.gg/c/<slug>` page.

---

## Two problems, two answers

These get conflated constantly and they have almost nothing in common.

|  | CSAM | Everything else |
|---|---|---|
| The technique | Perceptual **hash matching** against a curated list of known material | **Classifier** scoring a novel image |
| What it answers | "Is this a file investigators have already seen" | "Does this look like nudity / gore" |
| False positives | Near zero. A match is a match. | Routine. |
| Availability | Every list is behind vetting and a signed agreement | Self-serve, minutes |
| Legal weight | A reporting duty attaches to a hit | A policy decision |

A classifier is **not** a CSAM control. It is trained on adult content and will
neither reliably find novel abuse material nor produce a signal anyone can act
on legally. Anybody who tells you an NSFW model covers this is selling
something.

The corollary matters more: **the part of this that is genuinely dangerous is
the part that needs an application**, and no amount of code closes it. What the
code does is make the hookup a config change and make the current state
explicit.

---

## What is prohibited here, which is not what you would assume

Read `client/src/pages/terms-page.tsx` before tuning a threshold. pqp.gg is an
18+ service and its acceptable-use list **does not prohibit adult nudity**. It
prohibits:

- sexualising minors, and CSAM — "the one rule with no warning step"
- intimate images shared without the subject's consent
- harassment, incitement to violence or self-harm, hate speech
- illegal activity generally

So a stock moderation configuration is actively wrong for this deployment. A
scanner that blocked explicit images would enforce a rule this service does not
have, and would fill the moderation queue with reports no moderator can action —
which trains whoever reads that queue to clear it without reading, which is how
the one report that mattered gets missed.

The policy in `content-scan.ts` follows from that:

| Signal | Verdict | Why |
|---|---|---|
| Sexual content involving an apparent minor | **reject** | The one hard block |
| Provider says "known illegal material" | **reject** | A hash match is not a probability |
| An apparent minor present at all | flag | No version of this service is for minors |
| Graphic violence / gore | flag | Adjacent to the incitement rule; a human decides |
| Adult sexual content | ignored | Not against the rules |
| Non-consensual intimate imagery | **undetectable** | Consent is not visible in pixels |

That last row is not an oversight. It is against the rules, it is one of the
most damaging things that happens on platforms like this, and no classifier in
existence detects it. It stays a human-report problem.

---

## Where the scan runs, and why there

The attachment design has one rule above all others: **object bytes never pass
through the API**. The browser PUTs straight to R2 with a presigned URL and the
server only signs URLs and `HEAD`s the object. Pulling 10 MiB into a Railway
container to post at a classifier would undo the whole point.

So nothing here reads an image. Every provider is handed a **presigned GET valid
for 120 seconds** and fetches the object itself. The API moves a URL and a
verdict.

The scan happens in `verifyPendingAttachments`, on the send path, concurrently
with the `HEAD` that already runs there. Three properties come out of that, and
no other placement has all three:

1. **No transaction is open.** `createMessage` documents the rule: nothing
   between `BEGIN` and `COMMIT` may touch the network, because a bucket that
   blackholes packets would park pooled connections idle-in-transaction and turn
   a storage outage into an API outage. Verification is already outside the
   transaction for exactly this reason.
2. **The image has never been visible.** An attachment is invisible until a
   message claims it — unclaimed rows are hidden even from their uploader.
   Scanning before the claim makes the window in which unsafe content is
   readable **zero**.
3. **Failure is already defined.** An attachment that fails verification is
   dropped from the message and left for the sweeper. "The scan said no" is the
   same event as "the HEAD said no" and needs no new semantics.

The alternatives, and what each gives up:

| Design | Visibility window | Why not |
|---|---|---|
| **At claim time (chosen)** | zero | Costs latency on sends that carry a new image |
| Async after claim | seconds to minutes | The image is live in the channel while it is checked. On a small platform that window *is* the incident. |
| R2 event notification → Worker | seconds to minutes | Same window, plus a queue and a second deployment to keep alive |
| At the edge on read | zero for cached, unbounded otherwise | Cannot stop the bytes being stored, and re-checks the same object forever |

Baú media gets the same three properties one step earlier. Its upload goes
mint, PUT, then `POST .../home/media/claim`, which HEADs the object, sniffs an
image's bytes, and sets `verified_at`. Nothing can put an upload on a post
without `verified_at` (`claimUploadOntoPost` refuses it), so the scan runs at
the end of that claim (`checkCommunityHomeUpload` in
`server/src/services/community-home-scan.ts`): no transaction is open, the
upload has never been on any post, draft or cover, and a refusal is the same
"Upload could not be verified" a failed HEAD already answers. Every Baú
picture, a video's custom cover included, goes through that one claim, on web,
iOS and Android alike.

Before a Baú image is scanned, the claim copies it server-side (`CopyObject`,
no bytes through the API) to a `community-home/<server>/pinned/` key that no
presigned PUT was ever signed for, points the row there, and deletes the
original. The scan, the HEAD and the sniff all run on that copy, and every post
serves it, so the bytes judged are the bytes shown (residual risk 9 below, which
chat attachments still carry). Only while a scanner is configured: with nothing
judging the bytes, there is nothing for a swap to get past. An upload is judged
once: a re-claim of a row that passed, was flagged or was skipped does not call
the provider again, while an `error` is scanned again on retry and a
quarantined row is refused outright.

Custom server emoji follow the Baú rules on their own claim,
`POST /api/servers/:id/emoji` (`checkServerEmojiUpload` in
`server/src/services/server-emoji-scan.ts`). The claim copies the upload to a
`servers/<server>/emoji/pinned/` key, deletes the original, HEADs and scans the
copy, and only then writes the `server_emoji` row, so a refused emoji is never
served: `/api/emoji/:id` answers only for a row. A claim naming a `pinned/` key
itself is refused. A rejection answers the same "could not be verified" as a
failed HEAD, and the pinned object is kept in `server_emoji_quarantine`. An
`error` under the default fail mode is refused and the object discarded,
because nothing was found wrong with it. With no provider configured the claim
neither copies nor scans, and the row says `unscanned`.

The cost is latency, bounded by `CONTENT_SCAN_TIMEOUT_MS` (default 6s) and paid
only by messages carrying a freshly uploaded image (and, for Baú, by the claim
of a freshly uploaded image). That bound is the "never
block on a slow third party" rule: a provider that hangs is a provider that
answered `error` six seconds ago.

---

## Fail closed

There are two different unconfigured-looking states and conflating them is how
this kind of code ends up lying.

**No provider configured** — the feature is off, exactly like S3 with no `S3_*`.
Attachments go through, recorded `unscanned`. Not a pass; the truthful statement
that nobody looked. This is the default because a scanner nobody can enable is
worse than an honest gap. A provider *named* without its credentials also reads
as unconfigured, so a half-typed environment does not brick every upload.

**A provider configured that cannot answer** — down, timing out, refusing the
credentials, or returning something that is not a verdict. This is `error`, and
under the default `CONTENT_SCAN_FAIL_MODE=closed` **the attachment is dropped**.
The sender keeps their message and loses the file.

That is the deliberate choice. An operator who turned scanning on asked for
images to be checked; silently publishing unchecked ones the moment the checker
breaks is the single failure this whole feature exists to prevent — and it is
the state that lasts longest and gets noticed least.

`CONTENT_SCAN_FAIL_MODE=open` exists so that trade can be made out loud. It
changes what happens to the image and never what the row says happened: the
verdict is still recorded as `error`, so the gap is auditable afterwards.

Specifically, all of these are `error` and therefore a drop:

- DNS failure, connection refused, TLS failure
- HTTP 4xx (including a revoked or mistyped API key) and 5xx
- a timeout
- a 200 carrying HTML, an empty body, or JSON in an unexpected shape
- a response whose every score field is missing or is not a number in 0..1

That last one is the dangerous shape and the one most likely to be wrong in a
naive implementation. If a provider renames a field, every score reads
`undefined`, nothing crosses a threshold, and the image looks spotless. The
adapters therefore fail when they understand **nothing** in a response, and
`content-scan.test.ts` pins that specific case for all three providers.

---

## What happens on a hit

### Rejected

1. The attachment is **never claimed**, so it never appears in any channel. The
   message still sends, without it.
2. The row records `scan_status='rejected'`, the provider, the top score, the
   labels, and `scanned_at`.
3. `quarantined_at` is stamped, which takes the row **out of the orphan
   sweeper's reach**. Without it, row and object would be deleted within the
   hour — destroying the only evidence the upload ever happened, at the exact
   moment a human is being asked to look at it.
4. A report is filed into the existing moderation queue (`reports`), with
   `reporter_id` NULL. For a chat attachment it reaches the same place a human
   report would: the server's owner and admins for a server channel, the
   instance queue for a conversation. **A Baú upload always goes to the
   instance queue** (`createAutomatedInstanceReport`, `context_kind = 'none'`,
   `channel_label` "Baú · <server name>"): only Manage Server can upload to a
   Baú, so the uploader is somebody who reads that server's own queue, and the
   finding would land in front of the accused. Same rule as a community
   report. **A custom emoji goes there too**, for the same reason, with
   `channel_label` "Emoji · <server name>".

A refused emoji has no row in `server_emoji` to stamp, so steps 2 and 3 are one
row in `server_emoji_quarantine` (server, uploader, name, pinned key, provider,
score, labels, `quarantined_at`) instead. The row outlives the server: deleting
the server sets its `server_id` to NULL, and the retention rules below still
apply.

### Flagged

The image **is** posted. A flag means "a human should look at this", not "this
is prohibited". A report is filed exactly as above.

### Illegal

A verdict a provider marks `illegal` — which is what a CSAM hash-match adapter
returns — additionally:

- logs `[content-safety] ILLEGAL-CONTENT MATCH` with the attachment id, the
  uploader id and the provider,
- and the object is **never auto-deleted, at any age**. See
  [the runbook](#runbook-an-illegal-content-hit).

### The queue does not flood

One open automated report per uploader per server, deduplicated in SQL. Without
that, a script uploading in a loop is a way to bury every report a real person
ever filed. Per-object evidence lives on the `message_attachments.scan_*`
columns; the queue entry points a moderator at them:

```sql
SELECT id, uploader_id, channel_id, scan_status, scan_provider,
       scan_score, scan_labels, scanned_at, quarantined_at
FROM message_attachments
WHERE quarantined_at IS NOT NULL
ORDER BY quarantined_at DESC;

-- Baú uploads: same columns, no channel; the server is the place.
SELECT id, uploader_id, server_id, scan_status, scan_provider,
       scan_score, scan_labels, scanned_at, quarantined_at
FROM community_home_media_uploads
WHERE quarantined_at IS NOT NULL
ORDER BY quarantined_at DESC;

-- Custom emoji: every row here was refused.
SELECT id, uploader_id, server_id, name, storage_key, scan_provider,
       scan_score, scan_labels, quarantined_at
FROM server_emoji_quarantine
ORDER BY quarantined_at DESC;
```

### Retention

| Row | Held for |
|---|---|
| Ordinary rejection (e.g. gore) | `CONTENT_SCAN_QUARANTINE_DAYS`, default 30 |
| Labelled `illegal` or `csam_suspected` | **Forever, until deleted by hand** |

All three tables follow this, each with its own sweep
(`sweepQuarantinedAttachments`, `sweepQuarantinedCommunityHomeMedia`,
`sweepQuarantinedServerEmoji`), and the ordinary orphan sweeps skip a
quarantined row on the first two. Emoji have no orphan sweep.

Thirty days is long enough to answer an appeal and short enough that the bucket
does not become a private archive of everything the scanner ever disliked. The
second row is a deliberate refusal to automate, and it means an unattended
deployment accumulates these rows indefinitely. That is intended: it is the one
place in this codebase where a growing number is the correct alarm.

### Operator review of server queues

An automated report is filed the same way whether the channel it fired in
belongs to a server or a conversation (see `createAutomatedReport` above),
and until 2026-09-14 that mattered: a report about a server channel goes into
*that server's own queue*, readable only by that server's owner and admins —
the same rule a human-filed report follows. A gore flag inside a two-member
server was therefore invisible to the instance moderator entirely, while the
operator dashboard's "abertas" count summed it in anyway, because that count
reads every server's queue at once. The dashboard said one was open; there
was no screen to open it.

`GET /api/reports/all` closes that gap:

| Route | Gate | What it adds over the existing routes |
|---|---|---|
| `GET /api/reports/all` | `isInstanceModerator` — 404 for anyone else, route effectively absent with `INSTANCE_MODERATOR_CLERK_IDS` unset, same as `GET /api/reports/instance` | Every report on the instance in one page, server-scoped or not. Each row names its server (`serverId`/`serverName`, both null for the instance queue) and, for an automated report (`reporterId` null), the scanner's own evidence — `scan_status` / `scan_score` / `scan_labels` / `scan_provider`, content type, and whether the attachment is still attached to a live message — the same columns the SQL above reads by hand |
| `PATCH /api/reports/:reportId` | Unchanged route, widened rule: a manager of the report's server, **or now also** an instance moderator regardless of standing in that server | An instance moderator may close any report. Issuing a **timeout** through the same request still requires an actual management permission in that particular server — a timeout is a server-rank sanction, and resolving the queue entry is not the same grant as silencing one of its members |
| `POST /api/reports/:reportId/remove-message` | Same rule as the PATCH above | Deletes the reported message outright (the existing attachment sweep then removes any object it carried, same as any other message delete) and writes `[moderation] operator removed message` to the log with the report id, the message id and the moderator's id — unconditionally, because a conversation message has no server and therefore no `audit_log` row to carry the removal otherwise |

| `GET /api/reports/:reportId/context` | `isInstanceModerator` (instance lens), or the same permissions as the server queue for a server-scoped report (server lens). 404 for everyone else, indistinguishable from a missing report | What a card needs to be judged: the reported account's age, last country (instance only), counts of DMs started and missed calls to non-friends, how many people blocked it, its other reports, bans and timeouts, its last 20 server messages, servers it owns, and for a message report five messages either side. The reporter/reported 1:1 thread is shown to an instance moderator only. A server's staff get the same shape narrowed to their server, with every cross-instance field null or empty. Never the content of a conversation with a third party, and a group conversation's neighbours are withheld |

The client surfaces this as **Moderação da instância** in Settings, visible
only when `GET /api/reports/all` answers 200.

Nothing here changes where a report is *filed* — that routing is still
decided once, by `createReport`/`createAutomatedReport`, from the reported
thing, never by the client. This only widens who may *read and close* what
was already filed.

### Blocking a person tells the operators

App Store guideline 1.2 asks that blocking "also notify the developer". A block
is the one moderation act a user performs for themselves, so it is not a
report, and it is not filed as an accusation by the blocker. Every NEW block
(`POST /api/blocks`, not a repeat) does three things in
`services/block-notice.ts`, none of which can fail the block:

- logs `social.block blocker=<id> blocked=<id> surface=<message|profile|friends>
  queued=<bool> capped=<bool>`: two account ids and where it was made, never a
  message or a name;
- counts it under `blocks` on `GET /api/admin/metrics` (`blocks`,
  `reportsFiled`, `reportsCapped`, `failures`; per process);
- opens one ticket in the INSTANCE report queue, through the same machinery as
  the image scanner (`createAutomatedInstanceReport`): no reporter, reason
  `other`, place label "Bloqueio", one open ticket per blocked person. The
  context card on that ticket already says how many people blocked the account
  and shows its recent messages, so a second blocker moves a number, not the
  queue. Closing the ticket re-arms it.

One account can file at most `BLOCK_REPORTS_PER_DAY` (20) tickets a day this
way, counted in a durable per-account daily counter (`user_block_days`) so a
block/unblock cycle cannot reset it; past that the block is still logged and
counted. A flood of blocks is therefore a counter, not a denial of moderation.

These tickets are informational, not reports of objectionable content, so they
are left out of the report-age figures that drive the 12 h and 20 h alerts
(`oldestOpenAgeSeconds`, `openOver12h`, `openOver24h` in
`services/report-queue.ts`). They still count in `open`.

### Reporting a Baú post or comment

`createReportSchema` also takes `bau_post` and `bau_comment` (id only), filed
from the web and from iOS (App Store guideline 1.2, two taps on either). The
reporter must be able to READ the post (the feed's own VIP lock decides, so a
members-only post is reportable by staff and VIPs only), and the words are
copied into `reports.bau_snapshot` so the report outlives the post. **A Baú in
a community is routed to the instance queue**, like a community report, because
the posts are written by the staff who would otherwise read the report; another
server's Baú goes to its own queue, and `minor_sexual` always goes to the
instance. The card's "Contexto" panel opens the post past the VIP lock:
`GET /api/reports/:id/context` carries `bau`, the one read that skips the lock,
behind the same gate as the rest of the card, text and media metadata only,
audited as `report.bau_view` (server-scoped reports) plus a `[moderation]` log
line (all), never in a community's own audit log. See
[`COMMUNITY_HOME.md`](./COMMUNITY_HOME.md) §"Reporting a post or a comment".

### What a moderator sees of a reported attachment

A report on a message that carries only an image used to show an empty bar, and
an instance moderator cannot open a private server's channel to look. The card
now has two layers, and only the second can show a pixel.

**1. The list, always.** Every report row (`GET /api/reports/all`,
`/api/reports/instance`, `/api/servers/:id/reports`) carries `attachments`: the
files on the REPORTED message only (never a neighbour, never another message by
the same author), each with its kind (image, gif, video, file), content type and
the scanner's verdict straight off `message_attachments` (`scan_status`,
`scan_provider`, `scan_score`, `scan_labels`), plus `preview` and `blockReason`.
No bytes, no URL, no new scanning, and not behind the flag. A report on a
deleted message has none: the rows were orphaned for the sweeper.

**2. One look, on a click, behind a flag.** `report_attachment_preview` (global,
default **off**, `docs/FEATURE_FLAGS.md`). The card draws a placeholder with a
warning and makes no request for the picture. "Mostrar" calls

```
POST /api/reports/:reportId/attachments/:attachmentId/reveal
```

which answers `{ url, expiresInSeconds: 60 }` with `Cache-Control: no-store`,
and the card puts the picture away again on "Esconder", when the minute is
nearly up, when the tab is hidden and when the card leaves the screen. Who may
ask is the rule for reading the report: an instance moderator, or staff of the
report's own server (KICK, BAN or MODERATE members). Everybody else, a missing
report and a flag that is off are the same 404. The attachment must belong to
that report's message, and the report must be open or resolved within 30 days.
Rate limited per moderator (burst of 10, then one every 5 seconds).

**The guardrails** are this document's runbook as a predicate
(`guardrail` in `server/src/services/report-attachments.ts`), asked by the list
and again, on a fresh read of the row, by the route. A reveal is refused, with a
403 that says why, and the card shows the same reason and points here, when:

| Condition | Reason |
|---|---|
| `scan_labels` contains `illegal` or `csam_suspected` | `illegal_label` |
| `quarantined_at` is set | `quarantined` |
| `scan_status` is `flagged`, `rejected` or `error` | `scan_status` |
| any report on that message has reason `minor_sexual` | `minor_report` |
| not a picture we may fetch (video, any file, SVG, no storage configured) | `unsupported` |

`unscanned` and `skipped` are not on the list on purpose: they are "nobody has
looked", the card prints the status, and a moderator is entitled to resolve that
by looking. If an instance would rather refuse those too, that is one line in
`guardrail`.

**The audit entry.** Every granted reveal writes `report.attachment_reveal` to
`audit_log` BEFORE the URL leaves the server (a failed write fails the request,
so nobody looks without a record): actor, target = the attachment, `changes`
carries the report id. The URL is never stored or logged. A conversation report
has no server to file an audit row under (`audit_log.server_id` is NOT NULL, the
same reason `report.resolve` is server-only), so it leaves the line
`[moderation] report attachment revealed: report <id>, attachment <id>,
moderator <id>` in the log instead, as `remove-message` does.

Still true, flag or no flag: do not open anything the runbook says not to. The
flag removes the reason to copy a file out of the bucket, it does not make a
suspected-illegal file safe to look at.

---

## What the operator must obtain

Ordered by ratio of risk closed to effort.

### 1. Register with the NCA CSEA Industry Reporting Portal — legally required

Online Safety Act 2023 **s.66**, commenced **7 April 2026** by SI 2026/268,
creates a duty for UK providers of regulated user-to-user services to report
detected CSEA content to the National Crime Agency. Ofcom's guidance is explicit
that **the duty applies regardless of service size or assessed risk** — there is
no small-operator exemption, and "it's a hobby project" is not a defence.

The duty does *not* require you to detect anything. It requires you to report
what you do detect, by any means, including a user report or your own eyes.

You must be registered on the portal **before** you can report. Do that now
rather than while holding something you need to report.
<https://www.nationalcrimeagency.gov.uk/what-we-do/crime-threats/child-sexual-abuse-and-exploitation/the-child-sexual-exploitation-abuse-industry-reporting-portal>

Providing false information in purported compliance is an offence under s.69,
up to two years on indictment.

### 2. Write the illegal content risk assessment — legally required, now written

**Done — [`RISK_ASSESSMENT.md`](./RISK_ASSESSMENT.md), v1 dated 2026-08-07.** It
follows Ofcom's four-step methodology and Table 8 record structure, assesses all
18 kinds of priority illegal content, and concludes pqp is a **multi-risk
service** under paragraph 5.6 of the Codes. Read §5 of it: the items only the
operator can close (NCA registration, IWF Image Intercept, Cloudflare CSAM
Scanning, and reviewing the assessment himself) are the same list as this
section, and it records which of them Ofcom's Codes actually require.

Ofcom's illegal harms codes came into force **17 March 2025** and the "suitable
and sufficient" illegal content risk assessment was due **16 March 2025** — for
services operating then. pqp was not (first commit 2026-07-11), so the
"already overdue" framing this section previously carried was wrong;
`RISK_ASSESSMENT.md` §0 sets out the timing honestly. The OSA has no size
exemption either way; duties scale by proportionality, not by switching off, and
s.23 requires the written record to be kept and updated.

### 3. Enable Cloudflare's CSAM Scanning Tool — free, zero approval, do it today

Free on all plans including Free. Since February 2025 it **no longer requires
your own NCMEC credentials** — a verified email address is the whole onboarding.
It compares content Cloudflare serves for your zone against NCMEC and other
child-safety hash lists using fuzzy hashing, emails you on a match, and blocks
the matched URL with a 451.

<https://developers.cloudflare.com/cache/reference/csam-scanning/>

Three caveats, and none is small:

- It is a **serving-path** control, not an upload-path one. It cannot stop bytes
  landing in R2, only stop them being served once matched.
- The setting is **zone-scoped** and the docs describe it as scanning content
  served through the Cloudflare cache. An R2 bucket behind a **proxied custom
  domain on a zone in your account** is the configuration that can be in scope;
  `r2.dev` is explicitly not (no caching, no WAF, no access control). **There is
  no official Cloudflare statement confirming R2-via-custom-domain coverage** —
  open a support ticket rather than assuming it, and do not let it be your only
  line.
- **The documentation speaks of images.** It names images ("identify and block
  images identified as CSAM"), lists no other supported type and no size limit,
  and never mentions video or audio. Treat video and audio as **not covered**
  unless Cloudflare says otherwise in writing. This matters for public jams
  ([Public jams](#public-jams)): their audio has no scanner of ours either.

If you do this: serve attachments through a proxied custom domain, add a
cache-everything rule for the attachment path, and **disable `r2.dev` public
access** so nothing bypasses it.

### 4. Apply for IWF Image Intercept — free, and the highest-value item on this list

Launched April 2025, Home Office funded, PhotoDNA plus cryptographic hashing
against the IWF hash list, and **free under 1,000,000 checks per month**. It is
aimed explicitly at smaller companies and startups — this deployment is exactly
its target. It requires an eligibility form and IWF review, not a purchase.

<https://www.iwf.org.uk/our-technology/image-intercept>

This is the one that gives real **upload-path** hash matching, which is what
Cloudflare's serving-path tool cannot provide. Once approved, wire it through
the `webhook` provider — see [Wiring a hash matcher](#wiring-a-hash-matcher).

### 5. Apply for Project Arachnid Shield — free, good redundancy

Canadian Centre for Child Protection. Free REST API, PhotoDNA plus perceptual
hashing, detects known CSAM and a broader "harmful-abusive imagery of children"
class. Official SDKs. Sign-up and an API key request rather than a procurement.

<https://projectarachnid.ca/>

### Not worth pursuing at this scale

| | Why |
|---|---|
| Thorn Safer | ~$27,000–$118,000/year |
| Hive CSAM detection | Enterprise sales only |
| IWF full membership | £5,000–£100,000+/year — Image Intercept is the free path to the same list |
| PhotoDNA Cloud Service | Still open, but case-by-case vetting with no SLA; Image Intercept is PhotoDNA anyway |
| Google Child Safety Toolkit | Selective; applications from small operators are declined |
| Ofcom fee registration | Threshold is £250M qualifying worldwide revenue. Not applicable. |

### There is no zero-approval hash list

Meta's PDQ algorithm is open source and free — and ships with **no hash list**,
which detects nothing. Every meaningful corpus (NCMEC's, IWF's, Thorn's) sits
behind vetting and a binding agreement, by design: a publicly downloadable CSAM
hash list would be an evasion-testing tool. So the honest answer to "can I hash
match today with no application" is **no**. The applications above are free and
their bar is low; that is the path.

---

## Turning it on

Set on Railway, then restart. Off is the default and unconfigured is harmless.

### `openai` — free, self-serve, the recommended first step

```
CONTENT_SCAN_PROVIDER=openai
OPENAI_API_KEY=sk-…
```

`omni-moderation-latest` is not billed and does not count against usage limits,
at any volume this service will reach. It accepts an `image_url`, so OpenAI
fetches the object from the bucket and the bytes never touch Railway. It returns
calibrated per-category floats.

**Its limit is the one that matters:** `sexual/minors` is a **text-only**
category. Image input scores it zero regardless of content. So this gives real
coverage of graphic violence, real coverage of adult sexual content (which is
not against the rules here), and **no coverage of the thing that matters most**.
The adapter reads the field anyway, so the day it becomes multimodal this starts
working with no code change.

Cost: **$0** at 1,000 images/month and **$0** at 100,000. Free-tier rate limits
(~250 requests/minute, 5,000/day) cap you around 150k images/month.

### `sightengine` — best taxonomy for an adult platform

```
CONTENT_SCAN_PROVIDER=sightengine
SIGHTENGINE_API_USER=…
SIGHTENGINE_API_SECRET=…
SIGHTENGINE_MODELS=nudity-2.1,gore,face-attributes
```

Self-serve, no sales call. Free tier is **2,000 operations/month, max 500/day**;
models in different groups count as separate operations, so a
nudity+gore+faces call is ~3 ops per image and 1,000 images/month lands at
about 3,000 ops — just over the free tier, i.e. **$29/month** on Starter.
Nudity-only stays free. At 100,000 images/month it is **$209–609/month**, which
is where it stops being viable here.

It is the only provider on the list that separates *minor* from *sexual* as
independent signals, which is why the adapter multiplies them: it takes real
confidence in **both** to reach the reject threshold. That is the right bar for
an automated block a human may never revisit.

### `webhook` — anything you control

```
CONTENT_SCAN_PROVIDER=webhook
CONTENT_SCAN_URL=https://scan.your-worker.workers.dev/
CONTENT_SCAN_TOKEN=<a long random string>
```

Request:

```json
{ "imageUrl": "https://…presigned…", "contentType": "image/png" }
```

with `Authorization: Bearer <CONTENT_SCAN_TOKEN>`. Response, and it is strict:

```json
{
  "verdict": "pass" | "flag" | "reject",
  "score": 0.0,
  "labels": ["gore"],
  "illegal": false,
  "provider": "iwf-image-intercept"
}
```

`verdict` is required and must be one of the three. Anything else — a missing
verdict, a JSON array, a 200 with an empty body — is `error`, which under the
default fail mode drops the attachment. A Worker route that exists but has not
been written yet must not read as a pass.

`illegal` must be literally `true` to take effect; a truthy string does not
count. `provider` overrides the recorded name, so a dispute months later shows
which list matched rather than the word "webhook".

#### A Cloudflare Worker that implements it

The intended shape. Bound directly to the R2 bucket, so it reads the object with
no egress and does not even need the presigned URL; Workers AI runs on the free
10,000 neurons/day allowance. Nothing leaves Cloudflare's network.

```js
export default {
  async fetch(request, env) {
    if (request.headers.get("authorization") !== `Bearer ${env.SCAN_TOKEN}`) {
      return new Response("no", { status: 401 });
    }
    const { imageUrl } = await request.json();

    // Read from the bucket binding rather than the URL: same account, no
    // egress, and the presigned URL never has to be trusted or followed.
    const key = decodeURIComponent(new URL(imageUrl).pathname.slice(1));
    const object = await env.ATTACHMENTS.get(key);
    if (!object) {
      // Refuse rather than guess. The API treats a non-verdict as `error`,
      // which under the default fail mode drops the attachment.
      return new Response("{}", { status: 404 });
    }
    const bytes = await object.arrayBuffer();

    // 1. Hash match first — this is the one with legal weight, and it is
    //    cheap. Wire your approved provider here.
    // const hit = await checkHashList(bytes, env);
    // if (hit) {
    //   return Response.json({ verdict: "reject", score: 1, illegal: true,
    //     labels: ["illegal"], provider: "iwf-image-intercept" });
    // }

    // 2. Classifier second, for everything a hash list cannot know about.
    const out = await env.AI.run("@cf/microsoft/resnet-50", { image: [...new Uint8Array(bytes)] });

    return Response.json({ verdict: "pass", score: 0, labels: [], provider: "cf-workers-ai", _: out });
  },
};
```

`wrangler.toml`:

```toml
[[r2_buckets]]
binding = "ATTACHMENTS"
bucket_name = "pqp-attachments"

[ai]
binding = "AI"
```

Note what that example is and is not. The R2 read, the auth check, the
fail-by-refusing and the response shape are real. `resnet-50` is ImageNet-1k and
has **no nudity or gore classes** — Cloudflare ships no purpose-built moderation
classifier, so a Workers AI implementation means prompting a vision model
(`llama-3.2-11b-vision-instruct`, roughly $0 at 1,000 images/month and ~$7 at
100,000) with accuracy nobody has measured for adversarial input. Treat the
Worker as the place the **hash matcher** goes; the classifier is better served
by `openai`.

### Wiring a hash matcher

Once approved for IWF Image Intercept or Project Arachnid Shield: implement
their call inside the Worker above, at step 1, and return
`{"verdict":"reject","illegal":true,"labels":["illegal"],"provider":"<name>"}`
on a match. Everything downstream already works — block, quarantine, no
auto-delete, the shouty log, the report. **That is the entire integration**, and
it is the reason the plumbing exists in this shape.

---

## Runbook: an illegal-content hit

Triggered by `[content-safety] ILLEGAL-CONTENT MATCH` in the logs, or a
`csam_suspected` / `illegal` row in the quarantine query above.

**Do not open the file.** Nothing about this process requires you to look at it,
and the legal protection for handling it covers what is *necessary*, not what is
curious.

1. **Preserve.** Do not delete the object, the row, or the surrounding logs.
   The CPS/NPCC memorandum on s.46 of the Sexual Offences Act 2003 — the
   provision that protects service operators who encounter this material in the
   course of their duties — expects reasonable steps to preserve data relevant
   to the discovery, held securely with restricted access. The quarantine sweep
   already refuses to touch these rows at any age.
2. **Suspend the account.** Ban the uploader; the terms make this the one rule
   with no warning step.
3. **Report to the IWF.** Reports made to the IWF in line with its procedures
   are accepted as a report to a relevant authority.
   <https://report.iwf.org.uk/>
4. **Report to the NCA** via the CSEA-IRP. This is the s.66 statutory duty.
   Content already reported to NCMEC counts, since NCMEC refers UK-linked
   reports onward — but if you are UK-based, the NCA portal is the direct route.
5. **Record it.** Report reference, timestamps, attachment id, uploader id,
   what was preserved and where. Keep it with the s.23 records.
6. **Delete only when told to**, and record who told you.

Relevant offences, so the shape of the risk is clear rather than vague:
Protection of Children Act 1978 s.1 (taking, *making* — which includes causing a
copy to exist — distributing, or possessing with a view to distribution) and
Criminal Justice Act 1988 s.160 (simple possession). PCA 1978 s.1B, inserted by
s.46 SOA 2003, provides a defence where the handling was necessary for the
prevention, detection or investigation of crime. That defence protects the
process above; it does not protect browsing, collecting, or "verifying" beyond
need.

---

## Communities: the public directory

> **Status as shipped: `COMMUNITIES_ENABLED` is unset, so there is no directory,
> no server can be listed, and every route below answers 404.**

A *community* is an ordinary server with two public switches, and they are two
because they are two different decisions.

| Switch | Column | Who | What it does |
|---|---|---|---|
| **Public address** | `is_community` | Manage Server | The server gets a page at `pqp.gg/c/<slug>` that anybody on the internet can read, and anybody holding that link can join with one tap, no invite and no approval. It is **not** findable: nobody reaches it without being sent the link. |
| **Directory** | `is_community_listed` | **owner only** | On top of the address, the room is browsable and searchable by every signed-in account. Strangers who were sent nothing can find it and walk in. |

The directory needs an address (a CHECK enforces it), and turning the address off
takes the listing down with it. Nothing else about the server changes under
either: the same channels, the same roles, the same bans.

**The section below is about the directory.** It is the switch that moves the
instance out of Art. 19's shelter, because it is the one that makes rooms
*findable by strangers*, and it is why that switch stayed with the owner when the
address moved to Manage Server. A public page somebody has to be sent is closer
to an invite link than to a directory; that is the reason for the split, not a
claim that the page carries no duty at all. Reports about **either** go to the
instance queue, and the operator's kill switch takes both down at once.

### Why this section is in the content-safety document and not in a feature guide

Because turning it on changes what kind of service this is.

Brazilian platform liability turns on a distinction the STF drew on **26 June
2025**, when it held Art. 19 of the Marco Civil da Internet partially
unconstitutional (8–3). The exemption the ruling left standing covers **e-mail
providers, private video/voice meeting platforms, and instant messaging
services**. A private chat app plausibly sits inside it. **A public, searchable
directory of rooms strangers can join is what takes an instance out of it** and
into "platform hosting public content", which carries:

* **presumed liability**, with immediate removal expected, for paid/boosted
  content and content distributed by bot networks — escapable only by proving
  diligent, timely action;
* a **duty of care** for massively circulating grave content: anti-democratic
  acts, terrorism, incitement to suicide or self-harm, racial/religious/sexual/
  gender hate speech, misogyny, child sexual abuse material and crimes against
  minors, human trafficking;
* **affirmative duties on all platforms**: notification and due process, an
  accessible complaint channel, a Brazilian legal representative with full
  authority, and annual transparency reports.

Layered on top and already in force: **Lei 15.211/2025 (ECA Digital)**, in force
since 17 March 2026, applying to any digital service accessed by children in
Brazil regardless of where the company is, enforced by the ANPD with fines,
suspension and prohibition available.

There is precedent for exactly this feature, at exactly this scale of failure.
Roughly **90% of all human-rights-abuse reports SaferNet Brasil received about
the entire internet concerned content on Orkut** — a free, public, self-service
group primitive with one owner and no default moderation. About 40% of those
were CSAM. It ended with a TAC carrying a R$ 25,000/day penalty, Google moving
Orkut's global operation to Belo Horizonte to staff a Portuguese-speaking
content team, and, in 2014, two Google Brasil legal directors charged personally
with *desobediência*. `docs/research/communities-orkut.html` §08 has the full
timeline.

**Before setting `COMMUNITIES_ENABLED=true`:** configure and prove
`CONTENT_SCAN_PROVIDER`, set `INSTANCE_MODERATOR_CLERK_IDS`, and have a rate of
report arrival you can personally sustain. A public directory of rooms where
anyone can upload an image, with nothing looking at the images, is the Orkut
failure mode reproduced with better latency.

### What ships with the directory, not after it

| Affordance | Where |
|---|---|
| Every directory read requires auth | the router's own gate; there is no anonymous browsing, so the 18+ gate cannot be routed around |
| The one public page — `pqp.gg/c/<slug>` — is a **poster, not a window**, and it exists for an addressed community whether or not it is listed | `publicCommunitySchema`: name, address, tagline, about, official links, one featured clip or image, category, member **count**, the two pictures, a month. No member list, no messages, no channels, no owner, no id **field** (the server id is nonetheless readable in the uploaded picture URLs, `/api/servers/<id>/{icon,banner,featured}`, and joining by id needs auth, so it is not a secret). The poster carries no Baú post either; the one exception is the opt-in post page below |
| A Baú post can be read by anybody **only** behind the runtime flag `bau_public_posts` (per server, default off), and only if it is published, **free**, and in an addressed, unsuspended community | `GET /api/public/communities/:slug/posts/:postId`; `bauPublicUrlFor` in `server/src/services/community-home.ts` is the single predicate. A members-only post, a draft, a scheduled post and every other reason to refuse are **one** 404, so a guessed id cannot sort posts into VIP and not. The answer has no author, no comments, no member data. A channel mention keeps its name and id only when `@everyone` can view that channel (a staff-only channel is a neutral reference), and the signed media URLs carry the server id in their path (`community-home/<serverId>/…`, the same id the icon URLs already expose) and live ten minutes. Cloudflare may keep an answer for up to two minutes, so a post made private can still be read from the edge for that long. The one exception is the post's picture (`/cover`, served from our origin since the unfurl fix, `s-maxage=3600`): a cached copy of the image can outlive the post at a shared cache for up to an hour, while the page and every refusal go dark within two minutes. The origin itself refuses it at once. This is public hosted content the operator publishes on purpose: turning the flag on is the same decision as `COMMUNITIES_ENABLED`, one community at a time |
| A server you are banned from is **invisible**, not merely un-joinable | `LISTED_SQL` in `server/src/services/communities.ts` — grid, search and direct-id lookup alike |
| Report a whole community from its card | `subjectType: "server"` on `POST /api/reports` |
| Community reports go to the **instance** queue, never to that community's owner | `resolveServerSubject` writes `context_kind = 'none'` and a NULL `server_id`; the subject lives in `reported_server_id` |
| The operator can pull a listing over the owner's head | `servers.is_community_suspended` — see below |
| The opt-in is audited | `server.community_update`; directory joins are `member.community_join` |
| An empty room is not browsable | `listCommunities` shows a listed room only while it has 3 people (the house cast, webhooks and bots do not count) and a person wrote in it within 30 days; the instance's default community always passes. A read-time filter: nobody's listing changes, search still finds it. Constants `DIRECTORY_MIN_HUMAN_MEMBERS` / `DIRECTORY_ACTIVE_WINDOW_DAYS` in `@pqp/shared` |
| The directory stays opt-in when the product asks | the address switch offers the directory right under it, **unticked**; the one-time owner card (`community_listing_nudge`) lists only on its button, and only asks about rooms that pass the bar above |
| **Listing is the owner's; the public address is Manage Server** | `PATCH /api/servers/:id/community` runs `requirePermission(MANAGE_SERVER)`, and `updateCommunitySettings` refuses a *change* to `is_community_listed` from anyone but the owner, under the row lock — including the sideways one, an admin emptying the address underneath a live listing. An admin can set `pqp.gg/c/<slug>` and write the pitch; only the owner can put the room in the directory |

The routing rule is the one worth restating: **a community owner must never be
able to read or close a report about their own community.** `listServerReports`
is readable by owners and admins, so filing a community report into that queue
would hand the accusation to the accused. It goes to `listInstanceReports`
instead, which is gated on `INSTANCE_MODERATOR_CLERK_IDS` and on no role held
inside the app.

### Pulling a listing

`servers.is_community_suspended` is the operator's kill switch. It is set with
SQL and nothing else — there is deliberately **no route, no role and no setting**
that writes it, because a switch an owner could flip is not a moderation tool.

Suspending **unlists; it does not delete**. The server, its members, its channels
and its history carry on exactly as a private server would. What stops is being
findable and being joinable without an invite. That asymmetry is the point:
pulling a listing is a reversible, low-evidence act you should be willing to take
within the hour, and deleting a room full of people is not.

**It also takes the public page down** — both switches, in one UPDATE, so an
operator never has to work out which of the two an owner had turned on. That is
the half that matters most for a report that arrived from outside the instance: `pqp.gg/c/<slug>` answers the
byte-identical 404 an unknown slug gets, so a link already circulating stops
resolving and nobody can read the suspension off the response. The address stays
on the row — an owner who is later cleared keeps the URL that is in screenshots
— but no read path will serve it. Note that the Pages middleware caches a
rendered page for **60 seconds** at the edge, so a pulled listing can unfurl from
a crawler's cache for up to a minute after the UPDATE; the page itself is gone
immediately.

```sql
-- Pull one listing. Takes effect on the next request; nothing is cached.
UPDATE servers SET is_community_suspended = TRUE WHERE id = '<server-uuid>';

-- Find it by name first, if the report gave you a name rather than an id.
SELECT id, name, community_category, member_count, is_community_suspended
FROM servers
WHERE is_community AND name ILIKE '%<fragment>%';

-- Everything currently suspended, which is the list to review periodically.
SELECT id, name, member_count FROM servers WHERE is_community_suspended;

-- Restore it, once the report is resolved in the community's favour.
UPDATE servers SET is_community_suspended = FALSE WHERE id = '<server-uuid>';

-- Pull the whole directory, for an incident. Faster than a redeploy and it
-- leaves every server working; only the listings go dark.
UPDATE servers SET is_community_suspended = TRUE WHERE is_community;
```

An owner who re-ticks their opt-in after a suspension changes nothing: the
column still keeps the server out of every read path, and the settings panel
tells them in so many words that the listing was removed by the people who run
the instance and that their server itself is untouched.

Unsetting `COMMUNITIES_ENABLED` is the bigger hammer and needs a restart: it
takes the entire feature down — directory, join path, opt-in, and community
reports — leaving every server exactly as it was.

### Runbook: a reported community

1. **Read the queue, not the room.** `GET /api/reports/instance` as an instance
   moderator. A `subjectType: "server"` row names the community in
   `reportedUserName` and its owner in `reportedUserId`.
2. **Decide on the listing first.** If the name, the tagline or the evident
   purpose is the problem, suspend it with the UPDATE above. This is the
   reversible step and it stops new people walking in.
3. **Then decide on the room.** Content inside a community is reported,
   scanned and moderated exactly like any other server's — the ordinary
   message-report, attachment-scan and Baú-scan paths already cover it, and the
   illegal-content runbook above takes precedence over everything here.
4. **Close the report** with a note saying which of the two you did. A
   community report carries no `serverId`, so `PATCH /api/reports/:id` will
   refuse a `timeoutMinutes` on it: the remedy for a bad listing is the
   suspension, not a timeout on its owner, because timing the owner out changes
   nothing about what strangers are still walking into.
5. **Record it** alongside the s.23 records, same as any other action.


---

## Stories: 24 hours, and what can make one last longer

> **Status as shipped: the `stories` flag is off for every server and
> `stories_friends` is off globally.** Nothing below happens until a server's
> override turns it on.

A story is a photo, a video of up to 30 s or a text card, visible to the
members of the servers it was posted to and/or to the author's friends, for
24 hours (`packages/shared/src/stories.ts`, `server/src/services/stories.ts`).
Its safety rules are the attachment rules above, plus three of its own.

**Images are scanned before they are visible**, the same way an attachment is:
`POST /api/stories/:id/publish` HEADs the object, reads its first bytes (a file
that is not the image type it claims is refused), and calls `scanImage` with a
two-minute presigned GET, all before the story goes `live`. The verdict follows
`scanAllowsAttachment`: rejected never shows, `error` never shows while the
scanner fails closed, flagged shows. Nothing is in a transaction while the
network is waited on. A text card is not an image: it goes through AutoMod's
text rules for every target server instead, the same matcher messages use.

**Video is sampled, which is more than chat and Baú get.** A published video
stays `processing` until the stories job (`services/story-media.ts`, a cold
path, so on the worker) has probed it (at most 31 s, H.264, or it is refused),
cut a poster at 0.5 s and three frames at 25, 50 and 75 %, and scanned all
four. The worst verdict of the four decides. The three frames are deleted the
moment the scanner has fetched them. With a scanner configured and no process
that has ffmpeg, video is refused at `POST /api/stories` (`videoEnabled: false`
in `GET /api/stories/config`) rather than posted unscanned or left waiting.
Three frames is a sample, not a scan of every frame: something shown for one
second between two samples is not seen. That gap is stated, not closed.

**What is held, and for how long.** The 24 h promise has exactly these
exceptions, all checked by the sweep in one SQL fragment (`STORY_HELD_SQL`):

| What | Held until |
|---|---|
| A refused scan (`rejected`) | `CONTENT_SCAN_QUARANTINE_DAYS` (default 30) |
| A flagged scan (visible) | the same |
| An open report about the story | the report is resolved |
| A resolved report | 30 days after it was resolved |
| An illegal-content match (`hold_forever`) | **never deleted by anything automatic**. The runbook above applies, word for word |

A refused or flagged story files an automated report (`subject_type = 'story'`,
`reporter_id` NULL), deduplicated per uploader per place, into the first
server the story went to, or the instance queue for a friends-only story. An
illegal match always goes to the instance queue and logs
`[content-safety] ILLEGAL-CONTENT MATCH` with the story id.

**Reports.** `POST /api/reports` takes `subjectType: "story"` with the audience
it was seen through: a server's story goes to that server's queue, a friends
story to the instance queue. The reason `minor_sexual` ("Menor de idade em
conteúdo sexual") goes to the instance queue whatever the subject, a message
included, so a server's own staff never hold that accusation. A story report
copies the caption or text (`story_snapshot`), never the picture: the picture
is held instead. `GET /api/reports/all` shows a story's scan evidence the way it
shows an attachment's.

**Taking one down.** Staff with Manage Messages take a story out of their own
server only (`DELETE /api/servers/:serverId/stories/:storyId`, audited as
`story.remove`, the author gets a one-time in-app notice with the reason); it
may still be up for the author's friends or in another server. The operator
removes it everywhere from the report (`POST /api/reports/:id/remove-story`,
logged as `[moderation] operator removed story`). Neither deletes the bytes of
a reported story: the report holds them.

**Listed communities** add a rule: an account must be 72 hours old to post a
story there, on top of `POST_STORIES`. Stories inside a listed community are
content in a public directory and inherit the Communities section above; they
add no new regime.

**Screenshots** are not blocked and not detected. The help text says so.

---

## Reports: the 24 hour rule

Apple Guideline 1.2 asks that a developer "act on objectionable content reports
within 24 hours by removing the content and ejecting the user who provided the
offending content", and our Terms say the same. This section is how that is
kept, and what tells us when it is not. Nothing here is a new moderation system;
it is the existing report queue plus a clock on it.

### Where a report lands

A report is one row in `reports` (`createReport`, `server/src/services/reports.ts`),
filed from `POST /api/reports` by any client, the iOS `ReportSheet` included
(messages, people, stories, whole communities, and a Baú post or comment; forum
posts are messages in a thread and take the message path). The client never names the destination; it is decided once, from
the reported thing:

| What was reported | Queue it lands in | Who can read and close it |
|---|---|---|
| A message or a person, in a server | That server's own queue | The server's owner and staff with KICK, BAN or MODERATE, **and** an instance moderator |
| A message or a person in a DM or group | The instance queue | Instance moderators only |
| A story seen through a server | That server's queue | Same as the first row |
| A friends (Amigos) story | The instance queue | Instance moderators only |
| A whole community, or a Baú in a community | The instance queue, never the owner's | Instance moderators only |
| Anything under the reason `minor_sexual` | The instance queue, always | Instance moderators only |
| An automated scanner hit (`reporter_id` NULL) | The server's queue if it fired in a server, else the instance's | As above |

**An instance moderator** is an account whose Clerk id is in
`INSTANCE_MODERATOR_CLERK_IDS` (operator configuration, not an in-app role).
They see every report in one list, `GET /api/reports/all`, which the app shows
as **Settings > Moderation** (only for them). That list is what closes the gap a
server queue has: a report sitting in a server owner's queue that the owner
never reads is still readable, and closable, by the instance moderator.

**A server's own staff closing a report does not remove pqp's review.** An
owner or admin who closes a user-filed report from their server's queue
(`PATCH /api/reports/:id`, not an instance moderator) leaves **one copy** in the
instance queue, written in the same statement as the close (`resolveReport`,
`secondLook`): `server_id` NULL, `context_kind` `none`, still `open`, the
original's `created_at` (the 24 hour clock does not restart), `escalated_from`
naming the original, and a line in `details` saying what the staff decided. The
copy is an ordinary instance report: it shows in `GET /api/reports/instance` and
`/all`, **Contexto** and **Remove message** work on it, and it is counted by the
age figures below. The server's own queue is unchanged (the owner still sees
their one report, closed), the reporter still has one report in `/mine`, and the
flood cap, a moderator's "other reports" list and the data export all skip
copies (`escalated_from IS NULL`). Closing the copy never copies again. Not
copied: a report an instance moderator closed, and a scanner's own report
(`reporter_id` NULL). A report the owner leaves **open** needs no copy: it is
already in `/all` and the clock.

**Nobody is paged when a report is filed.** The row is written and that is all.
The dashboard's moderation card shows the open count, and the in-app list is
where a moderator looks. Closing that gap, per report, is not built; the clock
below is what covers it.

### The clock

`GET /api/admin/metrics` carries, under `moderation.reports`:

| Field | Meaning |
|---|---|
| `open` | Reports still open, in every queue |
| `oldestOpenAgeSeconds` | Age of the oldest open one. **0 when none is open.** This is the 24 hour promise as a number |
| `openOver12h`, `openOver24h` | How many open reports are past those lines |

(`server/src/services/report-queue.ts`.) The exporter in `tools/monitoring/`
turns them into `pqp_api_reports_oldest_open_age_seconds` and
`pqp_api_reports_open{age}`, and `tools/monitoring/grafana-alert-rules-moderation.json`
defines two rules on them, both to the `rafael-email` contact point:

* **Warning at 12 hours** open: half the window is gone.
* **Critical at 20 hours** open: four hours left.

A rule fires after 5 minutes over its line, so a report is mentioned between
12h and 12h06 and again between 20h and 20h06 after it was filed, give or take
the exporter's minute of lag. The rules file is in the repo, not in Grafana,
until somebody imports it (`tools/monitoring/README.md`,
"Report queue age"). No data (an API or exporter older than the field) is
treated as silence, not as an incident; the readiness rule watches the exporter
itself.

Two honest limits. The alert is **email only**, so it reaches a person only as
fast as that person reads email; if the 24 hour promise is to hold on a night or
a weekend, route this contact point to something that rings. And the figure is
the age of the oldest report, so one stale report keeps it high however many
newer ones were answered; that is the intent.

### The steps, for the person holding the clock

1. Sign in to the app as an instance moderator. **Settings > Moderation** opens
   the list of every report. (The operator dashboard's "abrir fila completa"
   link opens the same list at `pqp.gg/app?modAllReports=1`.) Oldest first is
   the order the alert is about; the list is newest first, so scroll or filter
   by status `open`.
2. Open the card's **Contexto** panel to see the account's age, history,
   sanctions and the messages around the reported one.
3. **A minor in sexual content, or anything that looks like it:** stop and
   follow the illegal-content runbook above first. That takes precedence over
   everything here.
4. **Remove the content.** On a message report, **Remove message**
   (`POST /api/reports/:id/remove-message`); on a story report, **Remove story**
   (`POST /api/reports/:id/remove-story`). Both work for an instance moderator
   whatever server it is in, and both log `[moderation]` lines. A community's
   listing is pulled with `is_community_suspended` (see "Runbook: a reported
   community"). There is no one-click remove for a Baú post or comment: its own
   staff remove it, or the community is suspended.
5. **Eject the person.** In the Contexto panel, as far as the case warrants:
   **Timeout** (a server-rank sanction, needs a real role in that server),
   **Ban** from that server, or **Terminate account**
   (`DELETE /api/admin/users/:userId`). Termination deletes the account and
   everything it wrote and closes its live sockets, and it **refuses with a 409
   when the account owns a server other people are in**: transfer or delete the
   server first. Termination is deliberately not on `ADMIN_METRICS_TOKEN`; it
   needs a signed-in human.
6. **Resolve the report** with a note saying what was done (`actioned`) or why
   nothing was (`dismissed`). The oldest-open figure drops the moment the last
   old report is closed, and the alert resolves on its own.

### What this does not cover

* A report about something no client has a Report button for. Profile
  bios and usernames are reported through the person (a user report), not the
  text; there is no text filter on them either, see below.
* The reporter is not told the outcome today beyond the status shown in their
  own list (`GET /api/reports/mine`).
* "Within 24 hours" is kept by a person reading an alert. There is one
  operator contact point and no second reader.

---

## Public jams

`jam_public` (global, default off) publishes songs to people with no account
at jam.pqp.gg. Like [Communities](#communities-the-public-directory), turning it
on changes the instance's category: it is public content, not private
messaging. The whole model, the limits and the operator runbook are
`docs/JAM_PUBLIC.md`; this section is what it adds to the scanning story.
The gaps the owner accepted for launch (2026-11-20) are listed in
`docs/JAM_PUBLIC.md` §"Launch gaps accepted (2026-11-20)".

- **What is scanned before it is public.** The cover (the image scanner) and
  each part's camera video (frames sampled by ffmpeg, each through the same
  scanner). Audio is not scanned at all. Titles, artists and labels do not go
  through the built-in text filter.
- **Fail closed, and stricter than a channel.** Only `pass` is public. A
  `flagged` cover or video stays private (and files a report); a scan error is
  retried three times, then recorded `unscanned` and stays private; with no
  provider configured nothing is ever judged and the cover and video are simply
  never public (`unscanned`), which is the honest state.
- **No bytes judged that can still be swapped.** A cover or video is not claimed
  for scanning until its presigned PUT has expired (16 minutes), so the bytes
  judged are the bytes shown. Residual risk 9 below does not apply here.
- **On a rejection** the cover is taken off the song, or the video (and the
  worker's MP4 copy of it) off the track, in its channel as well; the objects go
  to `jam_public_quarantine` (no foreign key, skipped by every sweep and every
  cascade key read); a report is filed to the **instance** queue
  (`createAutomatedInstanceReport`, "Jam pública · <title>"). `illegal` or
  `csam_suspected` logs `ILLEGAL-CONTENT MATCH` and is never auto-deleted;
  anything else expires after `CONTENT_SCAN_QUARANTINE_DAYS`
  (`sweepJamPublicQuarantine`).
- **Reports** from people (signed in only) go to the instance queue, never to a
  server owner, and enough distinct reporters hide the song until an operator
  looks (`JAM_PUBLIC_REPORTS_TO_HIDE`).
- **The edge seam and what it does and does not cover.**
  `JAM_PUBLIC_MEDIA_BASE_URL` routes public media through
  `tools/jam-media-edge`, a Worker on a pqp.gg hostname (proposed
  `jam-media.pqp.gg`), so public jam bytes are served through our zone and its
  colo cache. That is the precondition for Cloudflare's
  [CSAM Scanning Tool](#3-enable-cloudflares-csam-scanning-tool--free-zero-approval-do-it-today)
  to see them, and it is **only** a precondition. Per Cloudflare's own
  documentation (read 2026-11-14): the tool compares "content served for your
  website through the Cloudflare cache" to known CSAM lists, the documentation
  names **images** and mentions neither video nor audio, and says nothing about
  Workers, the Cache API or R2. So:
  - **Public audio is not scanned by anything**, with or without the Worker.
    The tool is not documented to look at audio, and nothing of ours listens.
  - **Public video is not documented as covered either.** Our own control for it
    is the ffmpeg frame sampling above, which exists regardless of the Worker.
  - **Covers** are already scanned by our image scanner before they are public;
    the Cloudflare tool, if it applies, is a second, hash-list check of the same
    pictures.
  - **Whether the Worker's cache entries are in the tool's scope is not
    confirmed.** The Worker is built so the answer can be yes (our zone, our
    hostname, the colo cache), and the runbook asks Cloudflare support in
    writing (`tools/jam-media-edge/README.md` step 4.3). Until that is
    answered, do not describe the tool as covering public jams.
  - It is a serving-path control. It cannot stop bytes landing in R2, and a
    match is an email once a day plus a block "if possible".
  - Without `JAM_PUBLIC_MEDIA_BASE_URL` set, public media is served from the
    bucket's own endpoint, which the tool does not see at all.
  The Worker also has an effect that is not about scanning: the URL names no
  object key (the key is encrypted), so the origin server's id is not readable
  in a media URL. A removal reaches the Worker as the URL's own expiry, at most
  60 minutes (`tools/jam-media-edge/README.md` §"How long a removal takes").

```sql
SELECT storage_key, kind, song_id, track_id, uploader_id, scan_provider,
       scan_score, scan_labels, quarantined_at
FROM jam_public_quarantine
ORDER BY quarantined_at DESC;
```

## Residual risk, stated plainly

Everything below is true with the recommended configuration (`openai`) turned
on. This is the honest list.

1. **Novel CSAM is not detected.** With `openai`, `sexual/minors` is text-only,
   so image input scores it zero — the category exists in the adapter and
   returns nothing. Until a hash-matching provider is wired through the
   `webhook` adapter, **the CSAM control on this platform is a user report, an
   operator's eyes, and Cloudflare's serving-path scanner if enabled**. This is
   the largest remaining gap and it is closed by an application, not by code.
2. **Hash matching only ever finds known material.** Even with IWF Image
   Intercept live, first-generation material has no hash and will not match.
   Nothing available at this price detects it.
3. **Non-consensual intimate imagery is undetectable.** Prohibited by the terms,
   invisible to every classifier. Human reports only.
4. **Video, audio and PDF are not scanned at all.** They are recorded `skipped`,
   which is not `pass`. Only the five raster image types are checked. A video
   attachment is entirely unexamined, and so is a Baú video (up to 100 MiB,
   and its phone cut). A Baú video's custom cover is scanned, because it is an
   image upload; the first frame a player paints when there is no cover is
   not. A story's video is the exception, and a partial one: its poster and
   three sampled frames are scanned (see Stories). A public jam's camera video
   is scanned by sampled frames too, but **public jam audio is not scanned by
   anything**, including when it is served through the edge Worker and
   Cloudflare's tool is on (see Public jams).
5. **Nothing uploaded before scanning was enabled has been checked.** Those rows
   read `unscanned` and there is no backfill. Writing one is possible — iterate
   the rows, presign, scan — but it is not implemented, and on a free tier it is
   rate-limited rather than instant.
6. **A classifier's judgement is probabilistic.** The reject threshold is 0.9 by
   default. Something at 0.89 is posted and flagged. Something at 0.91 is
   blocked and might be a false positive with no appeal path in the product yet
   — the sender is told the file did not attach, and is not told why.
7. **`flagged` content is live while it waits.** A flag posts the image and
   files a report. If nobody reads the queue, that is where it stays.
8. **The presigned URL is handed to a third party** and lands in their logs for
   120 seconds of validity. Short, but not zero. A `webhook` provider inside
   Cloudflare avoids this entirely by reading the bucket binding.
9. **An object can still be replaced after it is scanned.** The presigned PUT
   stays valid for its 15-minute TTL and an S3 PUT is an unconditional
   overwrite, so a body of *identical length* can be swapped in after the scan
   and after the claim. This predates scanning (see the note on `presignPut` in
   `lib/s3.ts`) and scanning does not close it for chat attachments **while
   the runtime flag `attachment_pin_copy` is off, which is the default**. On,
   the file is copied to a server-made key first, the copy is what is measured,
   scanned, posted and quarantined, and the upload is deleted an hour later
   (`pinUpload` in `services/attachments.ts`). **Baú
   images are closed**: the claim pins them to a server-made key before the
   scan (see "Where the scan runs"). A PUT through the old URL can still
   recreate the original key as a stray object no row names and nothing
   serves.
10. **`CONTENT_SCAN_FAIL_MODE=open` disables the protection** during exactly the
    outage in which it matters. It is not the default; do not set it and forget.
11. **Age assurance is a separate, unaddressed duty.** A self-declared "18 or
    over" checkbox is not "highly effective age assurance" under the OSA Part 3
    / Part 5 duties, live since 25 July 2025. If pornographic content can appear
    here, that is a distinct compliance surface this document does not cover.

---

## Reference

### Environment

Full annotations in `.env.example`.

| Variable | Default | Effect |
|---|---|---|
| `CONTENT_SCAN_PROVIDER` | *(empty)* | `openai` \| `sightengine` \| `webhook`. Empty = off. |
| `CONTENT_SCAN_FAIL_MODE` | `closed` | `open` posts images a broken scanner could not judge |
| `CONTENT_SCAN_TIMEOUT_MS` | `6000` | Hard ceiling on how long a send waits |
| `CONTENT_SCAN_REJECT_THRESHOLD` | `0.9` | Block at or above. Values outside 0..1 ignored. |
| `CONTENT_SCAN_FLAG_THRESHOLD` | `0.55` | Queue for review at or above |
| `CONTENT_SCAN_FLAG_MINORS` | `true` | Flag an apparent minor even with no sexual context |
| `CONTENT_SCAN_QUARANTINE_DAYS` | `30` | Ordinary rejections only; never illegal ones |
| `OPENAI_API_KEY` | | provider=openai |
| `OPENAI_MODERATION_MODEL` | `omni-moderation-latest` | provider=openai |
| `SIGHTENGINE_API_USER` / `_SECRET` | | provider=sightengine |
| `SIGHTENGINE_MODELS` | `nudity-2.1,gore,face-attributes` | provider=sightengine |
| `CONTENT_SCAN_URL` / `CONTENT_SCAN_TOKEN` | | provider=webhook |
| `COMMUNITIES_ENABLED` | `false` | The public directory. Read §"Communities" first — this one changes the instance's legal category, not just its feature set. |

### Columns on `message_attachments`

| Column | |
|---|---|
| `scan_status` | `unscanned` \| `skipped` \| `pass` \| `flagged` \| `rejected` \| `error` |
| `scan_provider` | Who said so. Null only while `unscanned`. |
| `scan_score` | Top category score, 0..1, normalised by the adapter |
| `scan_labels` | JSONB array of categories over threshold |
| `scanned_at` | When |
| `quarantined_at` | Set on rejection. Excludes the row from the orphan sweeper. |

`unscanned` is **not** a synonym for `pass` and nothing in this codebase treats
it as one.

### Columns on `community_home_media_uploads` (Baú)

The same six columns as `message_attachments` above (`scan_status`,
`scan_provider`, `scan_score`, `scan_labels`, `scanned_at`, `quarantined_at`),
with the same meaning. A rejected row stays unclaimed and unverified, so
nothing can put it on a post.

### Columns on `servers` (communities)

| Column | |
|---|---|
| `is_community` | **The public address.** The room answers at `pqp.gg/c/<slug>` and admits whoever holds the link. Manage Server sets it. False for every server until somebody ticks the box. |
| `is_community_listed` | **The directory**, and **only** the owner's. Requires `is_community` (CHECK), and goes down with it. Backfilled to `is_community` once, when the column was added, so every community listed before the split kept both halves. |
| `community_tagline` | One line, ≤140 chars, written by anyone with Manage Server. Null is normal. |
| `community_about` | The paragraph, ≤2,000 chars, `safeText`. Null is normal. Tagline stays the joke. |
| `community_links` | JSONB array of `{ kind, url }`, max 8, https only, allowlisted hosts (YouTube, Twitch, Instagram, TikTok, X) or any other https site. |
| `community_featured_kind` / `_embed_url` / `_url` / `_key` | One 16:9 on `/c/` only: youtube, twitch, or an uploaded image. Not on the in-app header. |
| `community_category` | One of the ten slugs in `COMMUNITY_CATEGORIES`; `geral` is the default and the catch-all. |
| `is_community_suspended` | **The operator's kill switch.** Set by SQL only — no route, no role, no setting writes it. Unlists without deleting anything. |
| `member_count` | Maintained by a trigger on `server_members`. Decorative: it orders the directory and is authorised by nothing. |

### Columns on `reports` (communities)

| Column | |
|---|---|
| `subject_type = 'server'` | A report about a whole community — the listing, not anything said inside it. |
| `reported_server_id` | The community. Separate from `server_id` on purpose: `server_id` means "route to that server's own queue", which is the one place a community report must never go. |

### Cost at a glance

| Provider | 1,000 img/mo | 100,000 img/mo | Approval |
|---|---|---|---|
| OpenAI omni-moderation | **$0** | **$0** | none |
| Cloudflare Workers AI (via webhook) | $0 | ~$7 | none |
| Sightengine (nudity only) | $0 | ~$209 | none |
| Sightengine (nudity+gore+faces) | ~$29 | ~$609 | none |
| AWS Rekognition | $1 | $100 | none |
| Google Vision SafeSearch | $0 | ~$149 | none |
| Azure AI Content Safety | $0 (F0, 5k/mo) | ~$75 | none |
| **IWF Image Intercept (CSAM)** | **$0** | **$0** (<1M/mo) | **application** |
| **Project Arachnid Shield (CSAM)** | **$0** | **$0** | **application** |
| Cloudflare CSAM Scanning Tool | $0 | $0 | none (email only) |

Anthropic's Claude is deliberately absent: its acceptable use policy forbids
processing explicit images, so it is the wrong tool here regardless of price.

### Code

| File | |
|---|---|
| `server/src/services/content-scan.ts` | Providers, policy, fail-closed rule |
| `server/src/services/attachments.ts` | Where the scan runs, quarantine, escalation |
| `server/src/services/community-home-scan.ts` | The Baú scan: verdict, quarantine, instance-queue report, quarantine expiry |
| `server/src/services/community-home.ts` | `claimCommunityHomeMediaUpload`, where the Baú scan runs |
| `server/src/services/server-emoji-scan.ts` | The custom emoji scan: verdict, quarantine, instance-queue report, quarantine expiry |
| `server/src/services/reports.ts` | `createAutomatedReport` |
| `server/src/services/content-scan.test.ts` | Failure modes, per provider |
| `server/src/services/attachments.test.ts` | `describe("scanning")` — the DB consequences |
| `server/src/services/community-home-media-scan.test.ts` | The same consequences for Baú, through the real claim route |
| `server/src/api/server-emoji-scan.test.ts` | The same consequences for custom emoji, through the real claim route |
