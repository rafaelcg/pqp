# Jam beta list

Beats 1 and 2 of the Jam launch campaign: a teaser, and a list people join before Jam is on for
their server. The copy is `~/.config/pqp/jam-launch/CAMPAIGN.md`; this file is how it is built.
Nothing here turns Jam on for anybody. Jam is still switched on by hand, server by server
(`jam_channels`), and the list is what the operator reads to choose where.

Behind the global runtime flag `jam_teaser` (default off, `docs/FEATURE_FLAGS.md`). Off is exactly
the product as it was, including the closed `jam.pqp.gg` page ("A jam ainda não abriu").

## What is on screen

| Where | What | Code |
|---|---|---|
| The app, corner | "Em breve" card, once per account | `components/layout/jam-teaser-hint.tsx`, `lib/jam-beta.ts`, `docs/ONBOARDING.md` |
| The app, popup | "Entra no beta da Jam": what do you play, and (owners and managers) do you want it in a server | `components/jam/jam-beta-dialog.tsx`, `jam-beta-strip.tsx` |
| The app, Ctrl/Cmd+K | Type "jam": "Entrar no beta da Jam", or "Tu tá na lista" | `lib/quick-switcher.ts` |
| `jam.pqp.gg` while `jam_public` is off | "Falta a tua parte", the mosaic with a dashed fourth tile, one button | `client/src/jam-site/teaser.tsx` |

The site loads no auth, so its button always hands over to the app: `pqp.gg/app?intent=jam-beta&ref=jam-teaser`
(the tag the site was opened with when it has one, `?ref=clip-teaser` from a clip). The app stashes the
intent at boot (`lib/handle-intent.ts`, the `?intent=watch-party-waitlist` shape), a signed-out visitor
goes through sign-up and onboarding with it, and the popup opens once the account is ready.
"Tu tá na lista" on the site is a hint the app writes (`lib/jam-beta-listed.ts`: a `.pqp.gg` cookie
`pqp_jam_beta` and the app's own `localStorage`), read only beside the signed-in hint, and removed with the
session. It grants nothing.

## The list

Table `jam_beta_signups`, one row per account (`server/src/schema.sql`). `kind` is decided by the server:

- `request`: the answer to "Quer a Jam num servidor teu?" was a server, and the account owns it or holds
  MANAGE_CHANNELS or MANAGE_SERVER there. A server where `jam_channels` is already on is refused (409), a
  server the account is not in is a 404, one it may not ask for is a 403.
- `interest`: everything else, including an owner who answered "Não, me chama no QG". An account that
  manages no server is never asked the second question.

`instruments` is what the person plays (`guitar`, `bass`, `drums`, `vocals`, `keys`, `other`), or `listen`
alone. Joining twice replaces the answers (and the kind); the first `ref` is kept, like the acquisition
record. A deleted server leaves the row, without the server.

| Route | Who | What |
|---|---|---|
| `GET /api/jam-beta` | the account | its own row, the servers the second question may name, whether it is in a server where Jam is on. `enabled: false` and nothing else with the flag off |
| `POST /api/jam-beta` | the account | `{ instruments, serverId?, ref? }`, idempotent, 404 with the flag off, 5 writes then one per 30 s |
| `GET /api/admin/jam-beta` | the machine token (`ADMIN_MACHINE_ROUTES`) | counts by kind, instrument and door (`ref`), and the newest 500 rows with the account (handle and tag), the server, its member count, whether Jam is on there, `ref` and date. Read-only, and read whatever the flag says |

The operator's read is not on the dashboard Worker's allowlist yet; call it with the machine token
(`curl -H "Authorization: Bearer $ADMIN_METRICS_TOKEN" https://api.pqp.gg/api/admin/jam-beta`).

## Telling the owner

Turning Jam on for a server used to tell the person who asked only through the
server's corner card, the next time they opened the app. In production seven owners
were given access and none had made the channel a day later. Now they are told, the
way the watch party waitlist tells its requesters (`services/jam-beta-approval.ts`):

- **Approval.** An operator write of `jam_channels` or `jam_beta_notice` for a server
  (`PUT /api/admin/flag-overrides`, the dashboard's switch, a moderator's session) that
  leaves `jam_channels` effectively on there stamps `approved_at` on that server's
  `request` rows. `interest` rows are never approved or told.
- **Notice.** With `jam_beta_notice` also on for that server (no new flag), each approved
  row not told yet is claimed by one `UPDATE ... SET notified_at WHERE notified_at IS NULL
  RETURNING`, so two API machines (or two presses) split the rows and every row is told once,
  ever. The person gets "A Jam chegou no {servidor}" / "Tu pediu, a gente ligou. Cria o canal da
  Jam e grava a primeira parte." as a socket frame (`jam-beta-approved`, over `CLUSTER_BUS`),
  a push (`pushJamBetaApproved`), and a durable card (`GET /api/jam-beta/approvals`, spent by
  `POST /api/jam-beta/approvals/ack`, read once at boot so somebody offline still sees it).
  With the notice flag off the approval is recorded and nobody is told; switching the notice on
  later is the write that tells them. Only members of the server are told.
- **The card's button is one tap.** Where the server has no Jam channel it says "Criar a Jam e
  gravar": it opens the server, makes the channel through `createJamOnce` (the never-make-two
  path, so a retry after a lost answer finds the channel instead of making another) and lands on
  the start-a-song sheet in it (`lib/jam-start-intent.ts`: a one-shot wish the pane takes when it
  mounts, two minutes at most), the title filled in as ever. No confirmation question in between,
  because the button names what it does; the "+" menu's "Criar Jam" keeps its own. Where the
  channel exists it says "Abrir a Jam" and opens it. A refusal (no right, Jam off) leaves the
  notice where it was and says why in the banner. The quiet button is "Agora não". The server's
  own beta card does the same one-tap, and the two never draw together: while an unseen notice
  exists for a server the corner card waits, and answering the notice (either button) stamps the
  corner card as seen, so one message is one card.
- **The Jam config is read again at the moments it moved.** A tab that already had the server open holds
  `jam_channels` as off until a focus or the slow timer, so the channel the one tap made opened as "pausadas"
  and the start sheet never came. The live "A Jam chegou" frame and the tap itself now re-read it
  (`refreshJamConfig`, waiting out any read already in flight across the flip), and a wall drawn as paused
  looks again every 15 s while it is on screen and off (`useJamConfigRecovery`; the server fans a flag change
  out to its machines, not to browsers). The start sheet's wish is only spent when the person answers the sheet.
- **A default title is not a copy.** The pre-filled "Jam de {nome}" gets " 2", " 3" when the same person
  already has a song with that title on the wall (`uniqueJamTitle`); what they type is theirs.
- **The first part is preselected.** The studio's "O que tu vai tocar?" starts on the first
  instrument the person answered at sign-up ("O que tu toca?", their own `jam_beta_signups` row,
  already on `GET /api/jam-beta` as `entry.instruments`), still changeable, with `listen` or no
  answer meaning today's default. On a song that is asking for something they play, that one
  wins. No new question anywhere (`preselectInstrument`, `lib/jam-record.ts`).
- **"Chama a galera" after the first part.** After somebody sends the FIRST part of a NEW song in a
  server's Jam channel the "done" screen offers one card: a line for the server's chat ("Botei uma
  música na Jam: {título}. Falta a tua parte."), editable, with the song's link under it (the chat
  draws it as the Jam song card), "em #canal" (the main chat, **Mudar** for another text channel
  they may write in, the same list "Mandar no chat" offers) and **Avisar a galera**, which posts it
  as THEIR message through the song panel's sender (`lib/jam-share-send.ts`). Nothing is posted
  without that tap. Public songs keep the public-link card (`jam-invite.tsx`); the two share the
  title and the song line.
- **Another part on the SAME song.** On 2026-11-29 a server owner made four songs in 17 minutes, each with
  one part of his own and the same title: after sending the first he wanted to add to it, and the "done"
  screen, the wall and the start sheet all led to a NEW song (the only way back into his song was a plain
  "Ver a música" under the invite card, then "Gravar minha parte"). Now every door says which it is
  (`lib/jam-own-song.ts` holds the shared rules: a song the viewer started with one part, by one person):
  the done screen's one green button is **Gravar outra parte** (it lands on the song and opens the studio over
  it, on an instrument the song does not have yet; the invite card is the secondary one, "Ver a música" a
  text button); a wall card of such a song offers **Gravar outra parte** on itself (not in the row layout);
  the wall's button and tile read **Nova música** once the person has a song there; the start sheet opens as
  "Começar uma música nova" with one quiet line above the title, "Quer continuar a '{title}'?" and a button to
  that song's studio (the sheet underneath is untouched, new songs are never blocked); the song view's dock reads
  "Gravar outra parte" once the viewer has a part on it; and the menu of the starter's (or a moderator's)
  own latest part has **Regravar**, which opens the studio on that instrument where the review's "Trocar a
  minha gravação" switch is on by default. Counted by `second_part_started_own_song` and
  `continue_prompt_clicked` above.
- **Phones.** No native work. The push uses the same server path as the waitlist's
  (`/app/server/<id>`), so on a phone it opens the app normally; the frame is not in the chat
  frame union (like `jam-public-notice`), so the native frame contract is untouched. The card
  itself is web and desktop.

**Re-saving is how people already approved get told.** Nothing runs at boot and nothing
runs when this ships: rows for a server where Jam was switched on before keep
`approved_at` and `notified_at` empty. The approval also runs when the operator saves the
override of a server again with the SAME value (the write path runs it whether or not the
value moved), so to notify the owners of a server that is already on, save its `jam_channels`
(or `jam_beta_notice`) override again. A second re-save finds nothing left and tells nobody
twice. If the approval statement itself fails the request errors although the flag is
committed; save again. A global write of `jam_channels` is not per server and does not run it.
A person who asks for a different server starts over for that one.

`GET /api/admin/jam-beta` carries `approvedAt` and `notifiedAt` on every row (null until
then): approved with no `notifiedAt` means the notice flag was off. Pinned by
`server/src/api/jam-beta-approval.test.ts` (real Postgres, real bus, the flags as rows).

## Where people stop (the funnel log)

Seven owners were given the Jam and none made the channel: the beta needed eyes on WHERE people
stop. Table `jam_funnel_events` (`id`, `created_at`, `user_id` and `server_id` nullable, `name`,
`props` JSONB), behind the global runtime flag `jam_funnel_events` (**default off**,
`docs/FEATURE_FLAGS.md`). No free text, no message or song content, no IP, no user agent: `name` is
one of a fixed list and `props` holds only the enumerated keys of `jamFunnelPropsSchema`
(`surface`, `action`, `instrument`, `part`, `by`), each with a closed set of values
(`packages/shared/src/jam-funnel.ts`). A key or value outside them refuses the whole batch.

| Step | Written by | Where |
|---|---|---|
| `teaser_card_shown` `_clicked` `_dismissed` | client | the "Em breve" card |
| `beta_signup` | server | the first time an account joins the list (`POST /api/jam-beta`) |
| `owner_notice_sent` | server | the claim that tells an owner (`services/jam-beta-approval.ts`) |
| `owner_notice_shown` `_clicked` | client | "A Jam chegou" (surface `approval_notice`) and the server's corner card (`beta_card`) |
| `channel_created` | server | a `jam` channel is created |
| `empty_state_shown` `_start_clicked` | client | the empty Jam channel (not drawn as a step when the sheet opened itself) |
| `studio_opened` | client | the studio opens, with the instrument |
| `mic_prompt_shown` `mic_granted` `mic_denied` | client | the press of record that makes the browser ask; its answer |
| `record_started` `take_discarded` | client | the count-in begins; a take is thrown away |
| `part_sent` | server | a part is stored (`part` first or later, `by` starter or other, `instrument`); a retried claim is not a second part |
| `invite_shown` `invite_sent` | client | "Chama a galera" (`chat_invite`) and the public invite card (`public_invite`) |
| `song_opened_by_other` | client | somebody other than the starter opens a song |
| `second_part_started_own_song` | client | the studio opens over a song the person started that has only their own part (`surface`: `done_screen`, `song_view`, `wall_card`, `start_sheet`; a retake is not one) |
| `continue_prompt_clicked` | client | the start sheet's "Quer continuar a '...'?" line (`start_sheet`) |
| `scrubbed` `track_muted` `video_chosen` | client | the studio's controls, so their use is visible: a seek by dragging or tapping a song, the studio, the review (`scrubbed`); muting or soloing a part in one's own ear (`track_muted`); picking "Áudio e vídeo" before recording (`video_chosen`). Once per person per day each, with no `surface`, so a person in three places is one row. The public site sends none (no token there) |
| `public_switch_shown` `public_switch_on` `published_from_channel` | client | the start sheet of a channel song drew "Aparecer no jam.pqp.gg" (`start_sheet`, `initial` on or off: where it started, once per day), Start was pressed with it on, and the song then went public through the ordinary publish (`done_screen`). `docs/JAM_PUBLIC.md`, "The start sheet's switch" |

- **Client steps** go through ONE authenticated `POST /api/jam/funnel` (`server/src/api/jam-funnel-routes.ts`):
  a batch of at most 20, allowlisted names (the four server-only names are refused from a client),
  20 batches then one per 2 s per account (429 beyond), answered **204 whatever the flag says**: off,
  the batch is accepted and dropped. The client (`lib/jam-funnel.ts`) is fire-and-forget: it queues,
  sends after 1.5 s or when hidden (`keepalive`), drops a failure, never retries, never throws, and
  sends nothing at all until `funnel` on `GET /api/jam-public/config` says the flag is on. A server id
  is kept only if the sender is a member of it.
- **Once a day.** `*_shown` steps are one row per account, name and surface per São Paulo day, kept by a
  unique key in the database (`dedupe`), not by the client; the client also sends each once per load.
  `song_opened_by_other` is the same, per song: the client names the song (`songId`) only so the server
  can hash it into the key (16 hex characters of a SHA-256; the id itself is never stored). One open from
  a chat link used to write seven rows, because the pane looks the open song up in a list that the open
  reloads several times; the pane now notes each song once by id.
- **Off is nothing.** The four server writers return before touching the database, and a failure of any
  writer is logged and swallowed: the funnel never fails a channel create or a part upload.
- **Retention.** The daily `jam-funnel` job (`jobs.ts`, the worker's) deletes rows older than 90 days,
  whatever the flag says.
- **Operator read.** `GET /api/admin/jam-funnel?days=14` (machine token, `ADMIN_MACHINE_ROUTES`, 1 to 90
  days): per step the count and distinct people, the same per day, per server that asked for the Jam
  its way from `notifiedAt` to `channelCreatedAt`, `firstPartAt` and `secondPersonPartAt` (read from the
  Jam's own tables, so true for everything before the flag went on), and the headline
  `songsWithTwoPeople` (all time, songs with parts from two or more people). Counts and server names
  only.

Pinned by `server/src/api/jam-funnel.test.ts` (real Postgres, the flag as a row, `CLUSTER_BUS=postgres`),
`client/src/lib/jam-funnel.test.ts` and `server/src/lib/flag-client-contract.test.ts`.

## Phones

None of this touches `ios/` or `android/`: the new route and the `funnel` config field are additive,
and the notice, the sheet and the card are web and desktop.

## Stops and retirement

The corner card stops at once when the account is on the list, when it is in a server where `jam_channels`
is on (the server's own beta card owns the corner; read from `GET /api/jam-beta` and from the servers the
tab already asked about), or when `jam_announcement` is on. It also waits: it is not offered until the
account's first run finished more than 24 hours ago, and never while the first-run checklist is on screen,
because it stamps the account when it paints and a brand-new account would lose it to a reload. The
server's own beta card (`jamBeta`) sits ahead of the QG invite, the listing nudge and the forum news. The card, the popup entry points and the
Ctrl/Cmd+K row all retire with the public launch.

Pinned by `server/src/api/jam-beta.test.ts` (real Postgres), `client/src/lib/jam-beta.test.ts`,
`client/src/components/jam/jam-beta-dialog.test.tsx`, `client/src/components/layout/jam-teaser-hint.test.tsx`
and the closed-page block of `client/e2e/jam-site/jam-site.spec.ts`.
