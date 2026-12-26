# Rust, step 3: the other quiet reads

The order to port the reads of step 3 of [`RUST_BACKEND.md`](./RUST_BACKEND.md)
§7 (audit log, configs, emoji, public profile, community and invite pages), and
what Node does for each. Line numbers are `server/src` as of this file's commit.
"Most used" is read off the client code, not measured in production.

## Order

Simplest and most asked first. Each batch brings one new piece of machinery.

| # | Reads | Why here | New machinery |
|---|---|---|---|
| 1 | `fun/config`, `onboarding/config`, `voice/config` | Asked on every app load and again on focus and every 10 minutes (`client/src/lib/config-refresh.ts`); no query per request | The whole flag rule |
| 2 | Server emoji list | Asked for each server opened; one membership check, one query | None |
| 3 | Audit log | Rarely opened, but the same gate as step 2, so it is cheap and it exercises cursors | Query parsing, JSON as JavaScript prints it |
| 4 | The other flag-only configs: `dms`, `share`, `forum`, `forwards`, `communities`, `emulator` | Copies of batch 1 | None |
| 5 | Configs that also read the environment: `avatars`, `me/banner`, `servers/images`, `gifs`, `connections`, `voice/backend`, `attachments`, `community-home`, `bots`, `client-update`, `push` | Each is small, but Rust has to read the same variables as Node | Storage, push and provider "is it configured" |
| 6 | Configs that read the database: `servers/:id/home/config`, `servers/:id/discord-import/config`, `stories/config`, `live-hls/config` | `live-hls` is the most used of these and the hardest; it can wait for step 11 | Per-server columns, worker heartbeats |
| 7 | Public `invites/:code`, `communities/config`, `communities/:slug` | No account | Address limits, `Cache-Control`, HEAD |
| 8 | Public `profiles/:handle`, `apps/config`, `communities/:slug/posts/:postId` and its cover, `emoji/:emojiId` | Many queries, or signed storage addresses | S3 presigning |

Contract cases exist for batches 1 to 3, in `tools/rust-contract/step3-cases.mts`.
Batch 1 runs against both (`run.mts --group config`), 2 and 3 against Node alone
(`step3.mts`).

## Batch 1, as built

Written, and switched off: flags `rust_config_reads` and
`rust_config_reads_shadow`, Caddy rule `(rust_config_reads)`. It goes live the way
step 1 does ([runbook](./RUST_STEP_1_RUNBOOK.md)) and after it, with those names,
the file `/opt/pqp/caddy/rust/config-reads.caddy`, and no "one server first": the
flags are for everybody or nobody.

- **None of the three depends on anything only the Node process holds.** They are
  made of flag rows, the environment and the account.
- **Rust remembers accounts, for this group only** (`accounts.rs`). Node answers
  these without a query, because it remembers the account for 60 s and the age gate
  for 30. Without the same, each would cost a query, and a database outage
  would take away answers Node still gives. An account is read again after 30 s and
  never kept past 60. `auth.evictUser` drops it, a bus that was away drops them
  all, and without `CLUSTER_BUS=postgres` nobody is remembered. Permissions are not:
  step 1's reads still ask every time.
  Requests of one person share a lookup, and two at most are read again at a time.
- **The eval passes on the Mac and on Linux** (2026-12-26, `0e3f1f838`, Linux in a
  container on a Mac), with the limits it had. Before that commit its line for
  Postgres's CPU was too coarse for this group to mean anything. The first run on the Mac missed one: Rust held 34 database
  connections and Node 5. Lookups are shared since, and the pool, which is every
  group's, hands out its warmest connection first (`QueueMode::Lifo`), as
  node-postgres does. In turn, a trickle of queries kept everything a burst had
  opened in use, so nothing was ever idle for long enough to be closed. Now 4 and 4.
  It says nothing about the first moment after a deploy, when nobody is remembered.
- **Both sides need the same variables.** `compose.yaml` passes the sixteen flags'
  to `api-rust`, from the same `.env`.

## The reads

Every signed-in read below first goes through `handleApi` (`api/index.ts:15596`):
address limit, token, account limit, age gate, then the route. The account, age
gate and membership are cached by Node and cleared over the bus. None of the
first three batches is `Etagged`.

| Read | Handler (`api/index.ts`) | Queries of its own | Who may | Cache | Hard to port |
|---|---|---|---|---|---|
| `fun/config` | 7661 | none | any account | flag rows | code defaults |
| `onboarding/config` | 7638 | none | any account | flag rows | the same |
| `voice/config?serverId=` | 3530, `lib/voice-config.ts` | none | any account | flag rows | what counts as an id |
| `servers/:serverId/emoji` | 5973 | `getMemberRole` (`services/users.ts:839`), `listServerEmoji` (`services/server-emoji.ts:153`) | member | member role | collation; `?v=` is SHA-256 of the storage key |
| `servers/:serverId/audit-log` | 13267 | `getMemberRole`, `loadMemberPermissionContext` (`services/permissions.ts`, two queries), `listAuditLog` (`services/audit.ts`) | `MANAGE_SERVER` | member role | see below |
| `dms`, `share`, `forum`, `forwards`, `communities`, `emulator` configs | 3463, 3524, 3536, 10658, 7623, 3543 | none | any account | flag rows, or the environment | little |
| `avatars`, `me/banner`, `servers/images`, `gifs`, `connections` configs | 2029, 2146, 5757, 4231, 2313 | none | any account | none | the same "configured" rule for each |
| `voice/backend`, `client-update`, `push` configs | 3551, 3549, 16132 | none | any account | flag rows | `push` hands out the VAPID key |
| `attachments`, `community-home`, `bots` configs | 5009, 6267, 4450 | none | any account | flag rows | `bots` lists models from the environment |
| `servers/:serverId/home/config` | 6285 | `getMemberRole`, `getServer` | member | member role | |
| `servers/:serverId/discord-import/config` | 5489 | role and permissions | member; `enabled` needs `MANAGE_SERVER` | member role | characters |
| `stories/config` | 7282, `services/stories.ts:287` | a worker heartbeat | any account | flag rows | `videoEnabled` |
| `live-hls/config` | 3562, `voice/hls-egress.ts:1939` | `servers.live_hls_enabled`, `live_hls_ll_enabled` | any account | | the watch party's own rules |
| public `invites/:code` | 15267, `services/invites.ts:210` | one join | anybody; own address limit | 60 s public | `livePreview` |
| public `communities/config`, `apps/config` | 15334, 15385 | none; one memoised row | anybody | 60 s public | |
| public `communities/:slug` | 15043, `services/communities.ts:654` | one | anybody | 60 s public | `toPublicCommunity` parses stored links |
| public `profiles/:handle` | 14943, `services/profiles.ts:327` | the account, then five at once | anybody | 60 s public | badges, achievements, depoimentos, connections |
| public Baú post and cover | 15141, `services/community-home.ts` | one predicate, several reads | anybody | | one identical 404 for every refusal |
| `emoji/:emojiId` | 14884 | one | anybody | 1 h public | signing the same address Node signs |

## What batches 2 and 3 need that Rust does not have

- **Audit ids** are `bigint` sent as strings.
- **`changes`** goes through `JSON.parse` and back: numbers become doubles
  (`1.50` is `1.5`, `9007199254740993` is `9007199254740992`, `1e400` is
  `null`, `-0.0` is `0`), and integer-like keys move to the front.
- **`limit`** is JavaScript's `Number()`, then `floor` (`lib/http.ts:290`): hex
  and exponents work, and `0.5` gives an empty page with `hasMore: true`.
- **`before` and `actorId`** reach Postgres unchecked: junk is a 500.
