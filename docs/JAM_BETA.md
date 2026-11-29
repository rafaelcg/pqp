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
- **The card's button** does what the server's own beta card does: opens the jam channel when
  there is one, otherwise opens the server and the existing "Criar a Jam" confirmation. It
  also marks that server's own beta card as seen, so the person is not told twice in a row.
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
