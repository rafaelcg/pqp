# Moving the backend to Rust

Written 2026-12-24 against `main` at `460a2185f`. The owner decided that the
whole backend ends up in Rust, piece by piece, with the product working
throughout. This replaces the "No Rust on the API server" part of
[`RUST.md`](./RUST.md); the desktop and client-core parts of that plan stand.

**Status:** step 0 (the foundation, a contract harness and three routes) is
written and tested. Step 1 is merged. Of step 3, the first group (three configs,
`rust_config_reads`) is written, switched off
([`RUST_STEP_3.md`](./RUST_STEP_3.md)). Nothing is routed to Rust in production.

## 1. In short

- Rust runs **beside** Node and takes over one group of routes at a time. Node
  keeps the code for a group until Rust has served it alone for two weeks, so
  every switch can be undone from the dashboard.
- **The first live piece is not chat.** Chat and voice share one socket, and
  every app in the stores opens only that one. Splitting it is the hardest step
  in the plan, not the first (section 3). The first live piece is three
  read-only server settings pages.
- Voice and watch parties move last. They hold the most state and have caused
  the worst nights.
- `packages/shared` stays the definition of the wire format for good, because
  the web client stays TypeScript. CI fails when Rust and Node disagree.
- Do not expect the app to feel faster. The API box runs at about 3% CPU, and
  its past outages were database locks, missing timeouts and logic errors, which
  can be written in any language. What Rust gives here is a stricter compiler
  and probably less memory per process (not measured yet). What it costs is a long period with two backends.

## 2. Target shape

One Cargo workspace, `rust/`, which already existed for the desktop prototype.

| Crate | Holds | State |
|---|---|---|
| `crates/pqp-protocol` | Wire types and pure rules (permissions). No I/O, so the desktop client can use it | exists |
| `crates/pqp-platform` | Config, logs, Postgres pool, breaker, auth, limits, metrics, drain | exists |
| `apps/pqp-server` | The API binary: routes and gates | exists |
| `crates/pqp-bus` | The `pqp_cluster` NOTIFY bus | step 1 |
| `crates/pqp-services` | Features: SQL and decisions, no HTTP | step 4, when a second binary needs them |
| `apps/pqp-worker` | Batch jobs, with ffmpeg in its image | step 5 |
| `crates/pqp-realtime` | Sockets, chat fan-out, presence | step 9 |
| `crates/pqp-voice`, `crates/pqp-live` | Voice signalling; watch parties | steps 10, 11 |

A crate appears when something uses it, not before.

| Choice | Why |
|---|---|
| tokio + axum | The usual pair, and axum carries WebSockets for step 9. Routing is our own small table, because Node's order of refusals (limit, token, age, route, id) is something clients can see |
| tokio-postgres + deadpool, no ORM | The SQL is copied across as it is and reviewed side by side. The pool exposes its queue, which the breaker needs |
| Unprepared statements | Same as node-postgres. A prepared one can break when the other backend changes a column mid-deploy |
| ring, with Clerk's claim rules written out | "The same token is accepted by both" is the requirement; a general JWT library differs at the edges |
| serde structs with keys in Node's order | Several answers are hashed into an `ETag`, so bytes matter |

## 3. Can chat move first?

No. I looked at splitting `/ws` before anything else.

- **Nothing outside can split it.** Caddy routes by path. Chat and voice frames
  travel on the same connection, and frames from one client are handled strictly
  in order. A second socket would need new versions of every app, and old phone
  apps stay in use.
- **Connecting is already a voice event.** `auth` sends every voice roster,
  restores a held seat and catches up on watch parties. Closing releases the
  seat. These are the paths behind pitfalls 13, 19 and 22.
- **Sending a message touches most of the product:** automod, slow mode,
  blocks, DMs, threads, forums, bots, webhooks, embeds and push.

So a Rust socket layer has to relay voice frames to Node until voice moves. That
is workable (step 9) but adds a hop to live calls. It should wait until Rust
already runs in production, with a bus and message code that are proven there.

The first piece should instead be small, read-only, easy to compare and
harmless when wrong. `GET /api/servers/:id/roles`, `/invites` and `/bans` fit,
and still exercise membership, permissions, dates, nulls and ordering.

## 4. Running both at once

**Routing.** For each path that has moved, Caddy lists Rust first and the Node
replicas after it (`lb_policy first`, the same health checks as today). Rust
down means Node answers. Everything else goes to Node as it does now.

**The switch.** Each group has a runtime flag, `rust_<group>`, off by default,
per server or global, in the same table and dashboard as the others. When it is
off, or when Rust meets something it does not handle, **Rust forwards the
request to Node** and returns that answer. This covers accounts that do not
exist yet, character tokens and load-test tokens, so Rust does not need to
create accounts until step 7. Rolling back is one click, with no deploy.

Caddy only notices a Rust process that is down, not one that answers with
errors. So a **read** that fails inside Rust goes to Node too, and is counted, with an
alert. When the failure is the database being down or slow, Node may be able to
answer or may share it, and asking twice would then make it worse. So Rust cancels
its own query first, and sends at most four such reads at a time. A **write** is
never forwarded after it starts: it may already have happened.

**Shadow first.** Before a read is switched on, a second flag has Rust send
Node's answer and compare its own in the background. It counts differences by
route and logs which field differed, never the contents.

**Database.** Both use the same Postgres.
- Node owns `schema.sql` and is the only one to run it, until step 12. Rust
  checks at boot that every statement it can run still fits, and refuses to
  start if one does not.
- Rust opens connections read-only until the first write moves (step 4).
- Schema changes follow add, then use, then remove, over separate deploys,
  because either backend may be the older one for a few minutes.
- Rust's connections come out of the existing `PG_POOL_MAX` budget.
- Node encrypts its database connection but does not check the server's
  certificate, and Rust copies that for now. Step 1 should give both the
  provider's CA and turn the check on.

**The bus.** Rust joins `pqp_cluster` as one more instance and must follow the
format exactly: `{origin, topic, data}`; `{batch: [...]}`; payloads over 7,000
bytes spilled to `cluster_bus_payloads`; own frames ignored; one at a time, in
order. The wake-up channels for bots, speech jobs and webhooks stay as they are.

**What is per process.** Rate limits live in memory, so somebody using both
backends briefly has two budgets. That is fine for reads. For writes the group's
budget is divided when it moves. Rust keeps no caches until it listens to the
bus topics that clear them.

**One deliberate difference.** When Clerk cannot be reached, Rust keeps using the
signing keys it already has for up to an hour, and answers 503 without them.
Node answers 401, which signs people out.

**Differences between the runtimes that have to be handled on purpose:**

| Node does | Rust would | So |
|---|---|---|
| Finishes a request after the caller hangs up | Drop it between two statements | Every API request runs in its own task (done) |
| Writes JSON keys in the order written | Sort them, with `json!` | Structs only (the harness caught this one) |
| Prints `1` for the number 1.0 | Print `1.0` | Checked per field with a float |
| Counts string length in UTF-16 units | Count bytes | Every `.max(n)` on text, from step 4 |
| Runs one thing at a time in memory | Run in parallel | State in steps 9 to 11 gets one owner task per room or channel, never a shared lock |

## 5. Keeping the types in step

Zod in `packages/shared` is the only source of truth. Rust types are written by
hand and held to it by three checks, from cheap to thorough:

1. **Rules as data.** TypeScript generates cases and answers; Rust replays them.
   Running today for permissions (309 cases) and, since `RUST.md` A1, for the
   voice frames.
2. **Shapes as data.** The same generator is extended to a group's HTTP bodies,
   chat frames or bus payloads, in the pull request that moves that group.
3. **Whole answers.** The contract harness (section 6).

`rust-contract.yml` also runs when the **Node** side of a moved route changes,
so a fix made only in Node goes red.

Generating Rust from Zod was considered and rejected: length limits, refinements
and "optional but not null" do not survive it, and those are what break.

## 6. Proving a piece equal

`tools/rust-contract/run.mts` starts both real servers on one scratch database,
sends each the same request, and compares status, headers and body **byte for
byte**. Every case also states the status it expects, so two broken servers
cannot agree on an error. A route Rust serves without both a success and a refusal case
fails the run. It covers permissions, forged and expired tokens, CORS, rate
limits, the database being cut off and restored, and shutdown.
`mutants.mts` breaks the code on purpose, one way at a time, and requires every
break to be caught.

For a piece to go live:

1. Its cases are in the harness, including each refusal, and CI is green.
2. For writes: the same calls run against two copies of one database, and the
   rows and bus messages left behind are compared too.
3. Shadow mode in production shows no unexplained difference for a week, and an
   explained `not-ours` share for every route.
4. The flag goes on for the QG, then everybody.
5. The dashboard shows the Rust counter for that route **rising**. Pitfalls 9
   and 12 were both features that were on and never ran.

## 7. The pieces, in order

Sizes are Node lines without tests, rounded. "Switch" is how it is turned on
and off.

| # | Piece | Size | Risk | Needs | Extra proof | Switch |
|---|---|---|---|---|---|---|
| 0 | Foundation, harness, CI | 6k | none live | | done | not routed |
| 1 | Going live: forwarding, flags, listening to the bus, container, Caddy rule, deploy, dashboard and alerts | 3k | **medium**: touches Caddy | 0 | a local rehearsal, including killing Rust under load | flags, all off |
| 2 | **First live piece:** roles, invites and bans (read) | 0.5k | low | 1 | shadow | `rust_server_settings` |
| 3 | Other quiet reads: audit log, configs, emoji, public profile, community and invite pages | 6k | low | 2 | shadow | per group |
| 4 | Server settings writes: roles, bans, channels, categories, webhooks, import | 12k | medium: permissions | 3, sending on the bus | two-database comparison | per group |
| 5 | Worker: retention sweeps, statistics, webhooks out, transcription | 14k | medium: deletes data | 4 | dry run listing what each side would delete | one flag per job, one owner at a time |
| 6 | Messages over HTTP: history, search, threads, DMs, attachments, automod, push | 20k | **high**: the busiest path | 4, 5 | load rehearsal | per group; reads first |
| 7 | Accounts: sign-in, profiles, friends, blocks, connections, reports, age gate, deletion | 12k | **high**: privacy and law | 6 | written review of every deletion and report path | per group |
| 8 | Side features, in any order: stories 4k, forums 3k, Baú and payments 12k, Jam 11k, apps 6k, bots 7k, soundboard and music 2k, operator routes 3k | 48k | medium; payments high | 6, 7 | per feature | per feature |
| 9 | Live connection: chat, presence, typing | 10k | **very high** | 6, 7 | replay of recorded sessions; reconnect harness; old phone apps | share of new sockets, from 1% |
| 10 | Voice signalling, SFU control, mesh | 23k | **very high** | 9 | real calls on web, iOS and Android across both backends | share of new rooms |
| 11 | Watch party: playlists, then transcode control, then recordings | 28k | **very high** | 10 | full event rehearsal | per server |
| 12 | Schema ownership; delete Node | 8k | medium | all | a boot on a copy of production | last |

About 16k lines of `api/index.ts` belong to the pieces above and are not counted
in them.

**Step 9 in detail.** Rust terminates `/ws` and relays everything to Node, with
no logic of its own. Then it takes over chat, and then presence, while voice
frames are still relayed. Rust and Node already look the same to each other
here: both are instances on the bus, as `api-a` and `api-b` are today, so people
on either can talk to each other and sockets can be shifted gradually.

Chat brings one rule with it, for the list of who can see a channel
(`getChannelAudience` in `server/src/services/servers.ts`). It decides who is
told about a message, so it is access control before it is a cache:

- Messages that miss together share one lookup, and may only join one begun
  since the last invalidation this process heard, from itself or from the bus.
- Whoever was waiting when an invalidation lands reads again, and the old result
  is not stored.
- An expired list is never served while the new one is read. A failed lookup
  fails its own waiters and is then forgotten.
- A conversation's lookup is neither stored nor shared.

In Node, checking the generation and storing the result cannot be interrupted.
In Rust they have to happen under the same lock the invalidation takes.
`audience-cache.test.ts` has the cases.

**Step 10** relies on the same thing: `VOICE_REGISTRY` already lets two
processes hold seats in one room.

**Steps 5 and 8** can run beside others, since they share little with them. The
rest are in order for a reason.

**On dates:** there are none here. The three routes in step 0 are too small to
predict 190,000 lines from. After step 4 there will be a real pace for reads,
writes and rework, and that is the time to estimate. Steps 9 to 11 are a third
of the code and most of the difficulty.

## 8. Features that land during the move

| The group is | Where the change goes |
|---|---|
| Not started | Node, as today |
| On both (from its first Rust pull request until Node's copy is deleted) | Both, in the same pull request. `rust-contract.yml` enforces it |
| Rust only | Rust |

- `pqp-server routes` prints what is on both or on Rust. That list is the
  answer, not a document.
- No feature freeze. A group moves in small pull requests, and only one or two
  groups are on both at a time.
- An urgent production fix goes to whichever side is live, and the flag can
  send the group back to Node. The other side follows the same day.
- A new feature with no Node code to share may start in Rust once step 4 is
  live.
- No switch is flipped on the day of a watch party.

## 9. What gets deleted, and when

| When | Deleted |
|---|---|
| A group has been on Rust for everybody for 14 days, with no forwarding and one large watch party in that time, and the two-image self-host setup is tested | Its Node code, its Node tests, its `rust_*` flags and Node as its Caddy fallback |
| After step 5 | The Node worker container |
| After step 11 | The Node API containers |
| After step 12 | `server/`, the contract harness, the Node Dockerfile |

After a group's Node code is deleted, undoing it means deploying the previous
images, not clicking a flag. That is why it waits two weeks. Node's 191,000
lines of tests are not translated line by line: rules become shared cases,
behaviour becomes harness cases, and what remains is read before it is deleted.

## 10. Main risks

1. **Stopping halfway.** Two backends for good is worse than either one. Every
   step up to 8 leaves a system that can stay as it is for months. Step 9 should
   only start with the intention of finishing 10 and 11.
2. **Losing what the Node code knows.** Many odd lines exist because of one bad
   night. A port reads the comments and the pitfalls first, and each pitfall in
   that area gets a harness case.
3. **Permission mistakes.** A wrong read leaks private data without an error.
   That is why refusals are compared as strictly as successes.
4. **Double work** on groups that are on both sides.
5. **More to operate:** another image, another process sharing the database and
   the box's four cores.
6. **Voice state in parallel.** Node's single thread hides races that Rust will
   not.

## 11. Decisions

Made on 2026-12-24 by the coordinator, under the owner's mandate.

1. **Settings reads go live first,** not chat.
2. **Step 1 is built now and reaches production after Christmas,** on a quiet
   day. The coordinator does the production part. No agent touches production.
3. **While a group is on both sides, changes are written in both.** Groups stay
   small.
4. **The compose file ships both images.** No Node code is deleted until the
   two-image setup is tested for self-hosters.
5. **Step 1 is rehearsed locally.** No paid staging app.
6. **PR #1561 stays unmerged** and is reused in steps 9 and 10.
