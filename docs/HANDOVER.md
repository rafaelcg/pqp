# Handover: pqp, 2026-10-15 (read this first)

This top section is the current state. The section after it (2026-10-12) and everything below are older history; where they disagree, this section wins. Written at the end of the coordinator session pqp-c4 (Opus 5.5 coordinator, Sonnet 5.5 subagents).

## Where production is

- **No Fly rollback any more (2026-10-22).** The Fly apps `pqp-api`, `pqp-worker` and `pqp-log-shipper` were destroyed, and `deploy-api-fly.yml`, `fly.toml`, `fly.worker.toml` and the rollback-only monitor checks were removed from the repo. The rollback plan is the box: `pqp-deploy <older sha>` by hand, the nightly R2 dump, `docs/deploy-vultr.md` section 7. Staging, `pqp-support` and `pqp-ambient` stay on Fly. Repo variable `DEPLOY_TARGET` must stay `vultr` (it gates the Vultr deploy).
- **API:** Vultr box `216.238.126.103` behind Cloudflare, `/opt/pqp`, compose services `api-a`, `api-b`, `worker`, `caddy`. `ssh root@216.238.126.103` works from Rafael's Mac. Deploys: `deploy-api-vultr.yml` and `deploy-web.yml` after CI is green on `main`. `https://api.pqp.gg/ready` prints the deployed commit (`version`).
- **Database:** Vultr managed Postgres. Agents read only (`~/.config/pqp/prod-db-readonly.env`, `PQP_DB_RO_URL`). The operator does writes and flag flips.
- **Caddy was running a four week old config until today.** See "Caddy" below before touching `tools/api-host/Caddyfile`.
- **Runtime flags** (global, from `feature_flags`, 2026-10-15): on: `forward_messages`, `bau_public_posts`, `mixed_channel_list`, `nudge`, `conversations_home`, `conversations_home_phone_tabs`, `voice_notes`, `voice_note_transcription`, `soundboard`, `bau_post_push`, and the older ones in the table below. Per server: `stories` and `forum_channels` are on for the PQP test server only (`65b56c34-ab0b-4862-982f-43c2cf116a74`); QG (`7c8190e9-6d85-4eef-b819-3b8f877f3baf`) has `bau_mobile_rendition`, `bau_post_push`, `community_home_video_captions`, `voice_note_transcription`. `client_force_update` is unset (NULL, effectively off) and Rafael confirmed both it and `client_force_update_in_call` read off. **Do not flip flags yourself**: Rafael does.
- **Not on yet:** `bau_follow` (Seguir) and its per-source switch, `stories` and `forum_channels` for QG, `stories_friends`.

## What shipped 2026-10-13 to 2026-10-15

| Area | What | Notes |
|---|---|---|
| Stories v2 | Composer rebuilt on web, iOS, Android (layers, text/photo/drawing/call sticker, camera + import), viewer never crops, compact Instagram-like chrome | Independent QA ran on all three. Spec: `docs/plans/STORIES.md` and the scratchpad spec |
| Stories speed | Post closes the composer at once, eager uploads while editing (`POST/DELETE /api/stories/uploads`, `publish: true`), progress ring on your own ring, "Esperando conexao" auto-retry, preloading, a story appears whole in one frame, crisp scaled text, mute in the top bar, bigger "+" on the own ring | Post to live about 1 s when the upload finished during editing |
| Update UX | Quiet indicator, announced once a day at 09:00 UTC, blocking only for critical builds, no auto reload in a call, chunk 404s contained (#1218) | Bug #120 root cause |
| Server rail | Per-user order, drag and drop on web, Move up/down on phones (#1212 to #1217) | |
| Unread badges | Other servers hydrate their unread after load (#1211) | Phones still show no channel unread on the server list |
| Moderation | `GET /api/reports/:id/context` and the **Contexto** panel on every report (Settings > Moderacao), direct timeout/ban/terminate actions, reporter stats, reported message in place (#1234, #1235, #1236) | Instance moderators only for DM and cross-server data |
| Encaminhar | Forward a Baú post or message to up to 5 channels/DMs as a card (`messages.forward`, `POST /api/forwards`, `forward_messages` flag). Server #1242 #1251 #1256, web #1244 #1257, Android #1247 #1252 #1253, iOS #1248 #1254 #1255. Contract: `docs/FORWARD.md` | Restricted sources (private channel, VIP) stay in their server |
| Public Baú page | `/c/<slug>/p/<postId>`, Compartilhar menu (X, Reddit, WhatsApp, Telegram, native share), edge OG tags, `bau_public_posts` flag (#1241, #1246, #1249, #1260) | HEAD, Range, 304 now answered; `/cover` serves bytes from our origin |
| Seguir | Follow a Baú so new free posts arrive in a channel (server #1243, web #1245). `bau_follow` flag plus a per-source "Permitir seguir" switch in Baú settings (off by default) | No phone UI yet; phones render the delivered card |
| CI | Sharded: about 8 min instead of 16 (#1239), date-dependent test pinned (#1240) | Jobs `checks` and `e2e` are aggregators; no branch protection exists |
| Webhooks and RSS | 48 h soak passed (#1124, docs #1232). n8n gives up after 3 tries; MonitoRSS-style senders catch up | One webhook per tool, 60 posts/hour each |
| Android share bug | Foreground service type below Android 14 (#1184), shipped | Phynack reply is drafted in the session notes; post after promotion |
| Voice | Cross-machine roster fix (#1186) | **Decision: no one-voice-seat-per-person limit.** Only fix ghost seats if they recur |

## Apps platform and Locadora (2026-10-21, everything dark)

The apps platform's remaining layers and Locadora, the retro game app, are on `main` in one PR that folded the stacked ones (#1390, #1404, #1409 to #1416). Nothing is visible to anybody until flags go on: `apps` (per server, the platform), `emulator_room` (per server, Locadora and the old emulator dialog), `locadora_share` (per server, watching a game) and `locadora_save_sync` (per server, Saves na conta), all default off. The rollout plan is `apps` and `emulator_room` on the QG only, from controles, interruptores, and only after the lawyer answers items 1 to 4 of `docs/EMULATOR_ROOM.md`; `locadora_share` waits for item 7 and `locadora_save_sync` for item 9 plus Rafael's go on amending rule 7, and the bucket's CORS must allow GET and PUT from the web origin first. Eco went to 1.0.1 (the SDK changed its bytes); Enquete was removed, so its 1.0.0 row stays `draft` in the production catalog and is no longer served. Reading order: `docs/APPS.md`, then `docs/EMULATOR_ROOM.md`.

## Mobile releases

- iOS latest **1.0.32** (Encaminhar, Compartilhar, picker fixes; 1.0.30 had the story reveal, 1.0.29 fast posting, 1.0.28 the camera freeze fix). Tag `ios-vX.Y.Z` on `main`.
- Android latest **0.4.24** (versionCode 31). Bump PR, merge, tag `android-vX.Y.Z` on the merge commit. **Rafael promotes in Play Console**; promote 0.4.24 and skip 0.4.21 to 0.4.23. The tag push starts the workflow twice; the duplicate fails with "Version code N has already been used", harmless.
- Always cut mobile releases after mobile code merges, without asking. No Seguir UI on phones yet.

## Open PRs and decisions

| PR | What | State |
|---|---|---|
| #1259 | Caddy: mount the directory, not the file, and verify what Caddy runs | Green. **Needs Rafael's go** and one-time box steps in its body (install the new `pqp-deploy.sh` on the box FIRST or the deploy guard fails the run; the first deploy recreates caddy once, which drops every `/ws`). Do it outside a live watch party |
| #1031 | Discord import "Traz tua galera" | On hold by Rafael |
| #1238, #1228, #1205, #1204, #1193, #1191, #1188, #1183, #1179, #1168 | Andre's PRs | Never touch Andre's PRs |

Waiting on Rafael: promote Android 0.4.24; close reports #36, #37, #38 (notes: #38 looks like a bad-faith report, #37's message is already deleted, #36 is an inactive troll account; Encerrar conta refuses because it owns a server); the Cloudflare **Cache Rule** for `/api/public/communities/*` (without it the 60 s edge cache does nothing); Grafana false alarms (decision below); a reversible site-wide ban and saving attachment copies when a message is reported are proposed, not built.

## Caddy (read before editing `tools/api-host/Caddyfile`)

- `compose.yaml` bind-mounts the single file `/opt/pqp/Caddyfile`. `pqp-deploy.sh` replaces it with `install` (new inode), so the container kept the 2026-09-16 file for four weeks and `caddy reload` said "config is unchanged". #713 and `stream_close_delay` never ran. Fixed 2026-10-15 by hand: PR #1250 then `cd /opt/pqp && docker compose up -d --no-deps --force-recreate caddy`.
- Until #1259 lands, **any Caddyfile change needs that recreate**. Check: `docker exec pqp-caddy-1 stat -c "%i %s" /etc/caddy/Caddyfile` against the host file.
- Verified live: the API now sees the real viewer in `X-Forwarded-For` (tcpdump on port 3001), a forged header is ignored, a burst from one address gets 429 while another stays 200. Anonymous limiter: `RATE_LIMIT_ANON_CAPACITY=600`, `REFILL=150` in `/opt/pqp/.env`. Rollback: `/opt/pqp/Caddyfile.bak-20261015-xff` then recreate.

## Known gaps

- **Real devices untested:** the iPhone camera (selfie mirror, torch, zoom, mic prompt), the freeze after record then X (iOS 1.0.28 fix is a 60% guess, the TestFlight crash never reached the API), two-finger pinch/rotate, VoiceOver, Dynamic Type in the composer, a real Clerk sign-up through the public post CTA, background uploads past about 12 s on iOS.
- **Stories:** no text-story background families, no manual alt text, video plays with sound in the editor, Safari/Firefox/Electron untested, iOS "Load earlier messages" jump, iOS trimmer preview crops 16:9 to portrait, a 28 px dialog close icon (hit area is 44 px).
- **Encaminhar:** threads are not offered as destinations (need a threads endpoint); the picker loads two requests per server cold; a Baú card's image has no public thumbnail unless the post has a public page.
- **Seguir:** a source with several staff can amplify role pings; followers list capped at 500 rows from the API; the destination picker only lists servers where you hold MANAGE_WEBHOOKS or MANAGE_CHANNELS server-wide.
- **Public page:** banner/icon fallback images and `/@handle` avatars are still GET-only redirects (HEAD answers 401); neither phone app ships Spanish for Compartilhar; the chat card has no share button.
- **Phones:** no unread on the server list, no live server-order follow, collapsed category shows only a white dot for a mention, Android Conversas pin/mute/swipe, "Mandar um oi" after accepting a friend request.
- **Forum minors:** tag filter "+7", closed-post strip clipping, embed-only card snippet.
- **Share popout (`share_popout`, off, issue 1736):** web and desktop only. TODO: iOS (`ios/pqp/Sources/Voice/CallStageView.swift`) and Android (`RemoteVideoView.kt`) still draw every share on the stage and receive it on arrival. While the popout owns the pictures, your own camera is not shown anywhere until you maximize. See `docs/SHARE_POPOUT.md`.
- **Grafana:** when its Prometheus datasource is unreachable the rules (`execErrState: Alerting`) email FIRING then RESOLVED. 2026-10-14 20:13 to 20:36 UTC was exactly that; prod was healthy. Proposed fix: set those rules to keep last state and add one "Grafana cannot query" rule. Not done.

## How we work (lessons from this push)

- **QA must be independent and use real input.** A builder never grades its own UI. A separate agent walks the user's real journey with real mouse/touch (Playwright `page.mouse.click` plus `elementFromPoint`, adb taps, XCUITest taps) and the coordinator looks at the screenshots before saying "works". The dead story editor shipped once because this was skipped. Re-QA only the failed or changed steps.
- **Never merge before every check is green.** `gh pr merge` does not wait. Loop `gh pr checks` until nothing is non-pass, then merge. (#1236 was merged once with a red shard; it was a flake, but do not rely on that.)
- **Commits pushed after a squash merge are lost.** Check `git log origin/main..origin/<branch>` and cherry-pick onto a fresh branch (#1252 happened this way).
- **Stacked PRs:** retarget to `main`, merge the parent first, then rebase the child (it keeps the parent's commits until then).
- **Farol lags and re-lists old findings.** Read every finding on the final head, fix the real ones, reply with evidence on the rest. A "missing" Farol or CI run usually means a conflict.
- **Subagents:** always pass `model` (Sonnet 5.5 for building, QA and docs; Opus only when asked). They use worktrees, never the main checkout (Rafael's uncommitted work lives there). Session limits (429) kill running agents; resume them with `SendMessage` after the reset. `TaskStop` does not stop children: run `ListAgents`.
- **Laptop heat:** one headless simulator (`simctl`, no Simulator.app) or emulator (`-no-window`) per agent, one heavy QA job at a time, kill only your own PIDs (a broad `pkill` once killed the soak rig and hung Docker). Rafael decided against buying a test machine.
- **Copy:** pt-BR uses "tu", never "voce"; no em dashes; no emoji as UI; icons only.
- **Production:** agents never touch credentials, `fly secrets`, deploys or flags. The coordinator runs box operations and read-only DB probes. Say `restarts-api` on any PR touching `server/` or `packages/shared`.
- **Rafael hates update prompts.** Treat any user-visible update prompt as a bug.

## Leftovers on the laptop

Local scratch databases (`pqp_flaky`, `pqp_androidqa`, `pqp_storyqa`, `pqp_av2`, `pqp_stfix`, `pqp_test_modctx`, `pqp_forward_android`, `pqp_test_p2pub`, `pqp_qa_p2pub` and others) and many agent worktrees under `.claude/worktrees` can be removed. QA reports and screenshots live in the session scratchpad (`/private/tmp/claude-501/-Users-rafael-Projects-pqp/555020cc-f53b-4c4b-ab74-54f3d74abd53/scratchpad/`: `stories/`, `encaminhar/`, `moderation/`, `forum/WEBHOOK-SOAK.md`), which is temporary.

---

# Previous handover: pqp, 2026-10-12

Superseded by the section above. Kept for the flag history and rollout recipes.

## Where production is

- **API:** Vultr box behind Cloudflare, `/opt/pqp`, docker compose services `api-a` and `api-b` (two rolling replicas). Deploys run from GitHub Actions after CI goes green on `main` (`deploy-api-vultr.yml`, `deploy-web.yml`). Fly apps are kept at zero machines; ignore the Fly sections further down.
- **Database:** Vultr managed Postgres. Agents get read-only access only; writes and box operations are done by the operator.
- **Web:** Cloudflare Pages, `https://pqp.gg`. `https://pqp.gg/version.json` and `https://api.pqp.gg/health` both print the deployed commit.
- **As of writing:** production runs `68ef3552`; `main` is at `4c02358c` with CI in progress.
- **Runtime flags:** flipped live with `PUT /api/admin/flags` (`{ "key", "enabled" }`, plus per-server overrides), using the operator's `ADMIN_METRICS_TOKEN`. No deploy needed. Read the whole table with `GET /api/admin/flags`.

## Feature flags shipped in the last two days

| Flag | Scope | State now | What it gates | Before turning on |
|---|---|---|---|---|
| `forum_channels` | per server | off globally, on for one test server ("PQP") | Forum channels (web, iOS, Android, webhooks, Discord import) | QA verdict: ready for QG. Turn on for QG via a per-server override. Webhook/RSS feeds want a 48 h staging run with real tools (MonitoRSS, n8n) first |
| `conversations_home` + `conversations_home_phone_tabs` | global | **on** | DM redesign "Conversas" (rail item, WhatsApp-style list, Ctrl/Cmd+K, phone bottom bar) on web, iOS, Android | Already on; watch `conversations` on `/api/admin/metrics` (success metric: senders7d / activeSenders7d) |
| `nudge` | global | off | "Chamar a atenção" in 1:1 friend DMs (web, iOS, Android) | QA with two accounts on web + both phones |
| `retro_look` | global | on (kill switch) | "Modo 2005", the hidden MSN-inspired look (`/2005` or Konami code), synced to the account | Nothing; turn off only if it breaks |
| `pqp_look` | global | off | The new "pqp (novo)" look offered in Aparência (web). Who picked it keeps it with the flag off | Try it with the `pqp:look-preview` key (`docs/THEMING.md` stage 5.6), then flip |
| `stories` / `stories_friends` | per server / global | off / off | Stories (server, web, iOS, Android) | QA pass on all three clients, QG first. Upload and scanning were only tested against local fakes, so test one real upload on QG |
| `bau_latest_preview` | global | on | Latest Baú post card in the sidebar and phone channel list | n/a |
| `bau_custom_cover` | per server | on | Choose a video cover in the Baú composer | n/a |
| `community_listing_nudge` | global | on | One-time card asking owners of good unlisted communities to list them | n/a |
| `mixed_channel_list` | per server | off | New sidebar: categories are the only headers, drag to reorder | See "Sidebar rollout" below |
| `voice_audio_self_heal` | global | on | Call audio self-repair and the "Arrumar" card | It was off for 3 hours on 2026-10-12 while #1089 (false repairs froze screen shares) shipped; back on since 05:10Z |

## Mobile releases

- iOS: push tag `ios-vX.Y.Z` on `main`; the workflow uploads to TestFlight. Latest: **1.0.22** (Forum, Conversas, nudge, Stories, cancellation fix). iOS inline YouTube (#1106) merged after the 1.0.22 cut, so it ships in the next tag.
- Android: open a PR bumping `versionCode` and `versionName` in `android/app/build.gradle.kts`, merge it, then push tag `android-vX.Y.Z` on the merge commit. That builds to the Play internal track. **Rafael promotes it in Play Console; never re-run production.** Latest: **0.4.15**, not yet promoted.
- Cut both after any mobile code merges, without asking.
- Desktop: bump `electron/package.json`, merge, push tag `vX.Y.Z`, publish the draft release. Every published release gets a `.flatpak` attached automatically (`flatpak-manifest.yml`). Latest: **0.2.6**. Do not submit to Flathub: its policy forbids AI-written manifests and agent-driven PRs.

## Open PRs and next steps

| PR | What | Next step |
|---|---|---|
| #1118 | Sidebar on web (mixed channel list, drag with a drop line, Criar categoria) | Rebasing onto main after #1110 (server, merged); then CI and merge |
| #1119 | Sidebar on iOS (mixed list, "Organizar canais") | In progress; Android sidebar PR follows from the same agent |
| #1120, #1121 | Forum video thumbnail on the iOS / Android post cards, plus a card alignment fix Rafael asked for | Merge when green; then cut mobile builds |
| #1031 | Discord import "Traz tua galera" | On hold by Rafael's choice; it also carries André's #966 |
| #1076, #1026, #1024, #975, #966, #952, #936 | André's PRs | Do not push to André's branches without asking him |

## Sidebar rollout (`mixed_channel_list`)

Plan, migration SQL and contract: [`plans/MIXED_CHANNEL_LIST.md`](./plans/MIXED_CHANNEL_LIST.md). To turn it on for one server: flip the per-server override, then `POST /api/admin/channel-layout` with `{ serverId, action: "migrate", dryRun: true }`, check the output, run it without `dryRun`. `action: "revert"` undoes it from the snapshot. Do QG only after #1118 and both phone PRs are live and QA'd. Old store builds (iOS 1.0.21, Android 0.4.14) keep working by server-side compatibility rules.

## Owed and known gaps

- **Forum polish:** 21 small items and 2 spec notes in [`plans/FORUM_QA_2026-10-12.md`](./plans/FORUM_QA_2026-10-12.md). None blocks launch. Forum webhooks still re-post a moderator-deleted item only outside the dedupe window (tombstones landed in #1098).
- **Stories:** design and contract in [`plans/STORIES.md`](./plans/STORIES.md). Farol left one open point: the order the server applies reaction writes needs a server-side version to fix. Real R2 upload and a real scanner provider are untested.
- **Directory:** opt-in listing stays (legal reasons in `CONTENT_SAFETY.md`). On 2026-10-12, the 19 AI-seeded demo communities from 2026-08-08 were unlisted (not deleted). The quality bar (#1108) hides listed rooms with fewer than 3 humans or no messages in 30 days; search still finds them.
- **Linux desktop (Tebaldi, CachyOS):** "no sound" is undiagnosed. In the Flatpak, share audio is off by design; for the AppImage we need his `pactl info`, `linux-share-audio.json` and `XDG_CURRENT_DESKTOP`. Tray detection and the share area fit shipped in 0.2.6.
- **Baú YouTube inline (#1106, #1107):** checked on simulator and emulator only. A real phone in a call and full-screen rotation are unverified.
- **Content scanning gaps:** avatars, profile banners, server icons and banners, and the community featured image are still unscanned (table in `CONTENT_SAFETY.md`).

## How we work (lessons from this push)

- **Merge policy:** merge green PRs any time; hold anything `restarts-api` while a watch party is live (`hls_sessions where ended_at is null`).
- **Squash merges and stacked PRs:** a PR based on another feature branch merges INTO that branch, not `main`. #1066 was lost that way and redone as #1077. Retarget a stacked PR to `main` before merging, and only merge PRs whose base is `main`. After its parent is squash-merged, cherry-pick the child's own commits onto `main` rather than rebasing.
- **CI:** GitHub runs no CI on a PR that conflicts with `main`, so a "missing" run usually means a conflict. Re-running a failed job reuses the old merge commit, so a fix that landed on `main` is not picked up: use `gh pr update-branch` (or push) instead. CI was halved by #1069 (parallel server DB workers, prebuilt client for e2e, 2 lanes per e2e runner); about 48 job-minutes and 11 minutes per PR.
- **Flaky tests fixed at the root this week:** call-stage-strip (registry-off roster race, #1075), screen-quality-received (stats poller stole the audio repair's packet data, #1089), voice-stage-controls-autohide (hover on a removed node pinned the bar, #1112), hls keep-warm owner race, forum settings race test. If a test fails twice on `main`, assume a real bug first.
- **Farol (the PR reviewer bot):** fix findings a real user can hit. Farol does not re-check old threads, so its score lags; reply with the fixing commit and move on rather than pushing again and again.
- **Agents on this laptop:** at most one simulator or emulator per agent, shut it down after screenshots; stop containers and dev servers; run only touched tests locally and let CI run the rest; poll CI every 5 minutes.
- **Copy:** pt-BR first with "tu" and spoken verbs (`AGENTS.md`); no em dashes anywhere, comments included.
- **Production credentials:** agents never touch them; the operator runs DB writes, flag flips and box operations.

---

# Older handover notes (as of 2026-08-25)

Cold-start status for agents and humans. Companion: [`../CLAUDE.md`](../CLAUDE.md). Roadmap checklist: [`PLAN_STATUS.md`](./PLAN_STATUS.md).

**2026-09-14, M6 rehearsal 3:** the production two-machine switch (PR #594) is gated on
[`docs/plans/M6_REHEARSAL_2026-09-14b.md`](./plans/M6_REHEARSAL_2026-09-14b.md) — three fix PRs
(#593 age-gate cache, #595 cross-instance cache audit, #596 WS frame ordering) re-verified live at
three `pqp-api-staging` machines in #594's own shape. 200-seat ramp 200/200, watch-party race fixed
on all three machines, rolling deploy under load 0 failures. Named gaps and one process incident
(a self-forked research task acted on live shared staging infra) are in that doc's own sections —
read before treating the flip as unconditionally clear.

**Open work (13 Sep 2026):** screen-share audio echo, PR #537, branch `feat/screen-share-echo`. Code and staging are up. The hearing is a Windows 11 box (build ≥ 22000). If this chat is on that PC, start at [`plans/SCREEN_SHARE_AUDIO_ECHO.md`](./plans/SCREEN_SHARE_AUDIO_ECHO.md). Do not merge until the probe rows are on the PR.

## Product

**pqp** — open-source Discord-like voice + text chat. Hosted twin aimed at **pqp.gg**; self-host is an independent copy (own URL, DB, Clerk).

- **Repo:** https://github.com/rafaelcg/pqp
- **Model:** servers (invite codes) → public/private channels → text chat + full-mesh voice
- **Roles:** `owner` / `admin` / `member` compatibility rank plus a staff ladder of cargos (`Owner`, `Admin`/`Adm`, `Manager`/`Gerente`, `Moderator`/`Mod`, `VIP`, `@everyone`). Assignment is checkboxes on the profile card. Seeded staff cargos paint gold / wine / blue / teal / lilac unless a colour was already set. Bot is an account mark (`users.is_character`), not a cargo. A translated seed name yields to a homemade cargo that already uses that label. Nicknames are display-only.

## Live endpoints (hosted)

| Service | URL |
|---|---|
| Web (Cloudflare Pages, project `pqp`) | https://pqp.gg (also https://pqp-3yr.pages.dev) |
| API (Fly.io app `pqp-api`, region `gru`) | https://api.pqp.gg |
| WebSocket | `wss://api.pqp.gg/ws` |
| Status | `GET https://api.pqp.gg/status.json` (always 200 — the state is in the body) |
| Uptime probe | `GET https://api.pqp.gg/ready` (**200 or 503**, with each check named: Postgres, pool over time, LiveKit, storage; for UptimeRobot and Grafana, see [`docs/MONITORING.md`](./MONITORING.md)). `/up` still answers with the older one-bit, 45 s grace contract. |

ICE config: `GET https://api.pqp.gg/api/ice-servers`.

A staging environment exists (Clerk dev instance, Fly app `pqp-api-staging`, Pages branch deploy at https://staging.pqp-3yr.pages.dev); it is documented in [`STAGING.md`](./STAGING.md).

**Multi-instance rehearsal (M6, `pqp-api` still one machine in production).** Two-machine signaling-only rehearsal 2026-09-13, three-machine rehearsal with real LiveKit media, a rolling deploy under load and a 3→2→3 scale test 2026-09-14: [`plans/M6_REHEARSAL_2026-09-14.md`](./plans/M6_REHEARSAL_2026-09-14.md). Closed: rings across instances, moderator mute against real published media, the stale `ADMIN_METRICS_TOKEN` blocker, `deploy-staging.yml`'s rolling strategy exercised at three machines. A same-instant multi-machine boot was found to flap Postgres's circuit breaker on a small database (every unset-`WORKER_MODE` machine runs every batch sweep on its own timer, so N machines means N× the sweep query rate in synchronized bursts) — `WORKER_MODE=api` on `pqp-api` is now a prerequisite for the production flip, not a follow-up, since `pqp-worker` already exists. Two findings (cross-instance delivery of an attachment message and of watch-party state to a third socket) were not root-caused and are not yet filed as defects. See the doc's "Blockers before production" before scaling `pqp-api` past one machine.

**How many people fit in one voice room, measured (2026-09-07).** Measured on staging sized like production, three times against shipping `main`, as the occupancy at which joins stop fitting the client's own 12 second budget. **The figure is not in this repository**: it is in the operator's copy at `~/.config/pqp/capacity-measured.md`, for the reason set out at the top of [`CAPACITY.md`](./CAPACITY.md). What is worth carrying here is the shape. What runs out is **bandwidth**, not CPU (which stayed in the thirties as a percentage of two cores) and not the Postgres pool (saturated seconds at a time, behind the wire rather than ahead of it): voice signalling fan-out is O(room size) per arrival, and `presence-update` is now the largest thing on the wire at roughly 70 % of the bytes. The roster delta work bought about 1.4x. Any figure from this rig is a floor, because the harness concentrates every simulated client on one link, and it predates the WebSocket compression and audience roster work that was in flight when it was taken. Method, safety rules and how to run it again: [`STAGING.md`](./STAGING.md) under "Load testing staging"; the media rig and its method: [`CAPACITY.md`](./CAPACITY.md).

**The API moved off Railway.** A stale copy may still answer at
`api-production-206d.up.railway.app`, and nothing points at it. This table said
so for three weeks after it stopped being true, which is the kind of error that
sends a cold-starting agent to debug a machine nobody is using. If you find a
Railway URL anywhere else in the docs, it is wrong.

Note that `curl` against `/api/...` returns 401 without a Bearer token: there is
no public-route allowlist. See CLAUDE.md pitfall 8 for the handful of genuine
exceptions.

## Monorepo

pnpm workspaces: `client/` · `server/` · `packages/shared/` · `electron/`

```bash
docker compose up -d postgres
pnpm install && pnpm dev          # :5173 + :3001
# With DEV_AUTH_BYPASS, boot seeds Sandbox (dummy members). DEV_SEED=false skips.
# Point TEST_DATABASE_URL at pqp_test so Vitest cannot truncate this database.
pnpm electron:dev                 # desktop shell vs Vite

# Optional profiles
docker compose --profile livekit up -d                        # SFU
docker compose --profile storage up -d postgres minio minio-init   # attachments
```

Never commit `.env`. Template: [`.env.example`](../.env.example).

## Phase status

| Phase | Status |
|---|---|
| 0 Shell + docs | Done |
| 1 Auth + DB + API | Done |
| 2 Text chat | Done |
| 3 Voice (mesh) | Done (cross-NAT FIXED 2026-07-11) |
| 4 Self-host / Fly + Pages | Done (live) |
| 5 SFU | LiveKit is **live in production** on a self-hosted server (`sfu.pqp.gg`, the Vultr box in São Paulo); `GET /ready` reports it healthy. Rooms are routed automatically: listed communities and servers of ten or more members get LiveKit, DM calls and small servers stay on mesh (`server/src/voice/transport-policy.ts`). A watch party of over a hundred people ran on it 2026-09-05. Not verified against LiveKit Cloud or cross-NAT on the SFU path; Cloudflare Realtime still a stub. Scope: [`voice-backends.md`](./voice-backends.md#verification-status) |
| 6 Electron + billing | **Partial** (shell + CI artifacts + deep links; no app icon, no Stripe UI) |

Detail and “still open” list: [`PLAN_STATUS.md`](./PLAN_STATUS.md).

## Recent shipped work (context for next agents)

- **Stories, server half (2026-10-11, dormant):** a photo, a video of up to 30 s or a text card that lives 24 h, posted to servers (flag `stories`, per server, off; QG first) and/or friends (flag `stories_friends`, global, off until the Conversas redesign). Contract in `packages/shared/src/stories.ts`, rules in `server/src/services/stories.ts`, the video job and the expiry sweep in `server/src/services/story-media.ts` (cold paths), the `stories-update` frame in `server/src/ws/stories.ts`. Images are scanned before they are visible; video is probed and its poster plus three frames are scanned before it is. New permission `POST_STORIES` (bit 25, on for @everyone). Holds, reports and the operator runbook: `docs/CONTENT_SAFETY.md` §Stories. Clients (web, iOS, Android) are separate PRs.
- **Stories, web (2026-10-12, dormant):** the strip at the top of the channel sidebar (and of Conversas while `stories_friends` is on), the viewer modal, the composer, the DM quote card and `POST_STORIES` in the role editor, all hidden while a server's strip answers `enabled: false`. Code in `client/src/lib/stories/` (the viewer's state machine is `viewer-state.ts`) and `client/src/components/stories/`; motion follows the design's Movimento spec with reduced-motion fades. End to end: `client/e2e/stories.spec.ts`.
- **Audience mode, "Modo plateia" (2026-10-05, dormant):** a host (`MUTE_MEMBERS` or `MANAGE_CHANNELS`) turns a running voice call into a stage with one tap; only the staff and the people they let in can talk, enforced on the LiveKit grant (room-wide pass, region-routed) and the WebSocket, with the reason on every locked mic and a one-tap "Liberar o microfone" on the raised-hand queue. Per call, cleared when the room empties or nobody who runs it is left. Runtime flag `audience_mode`, **per server, default off**: turn it on for one server from the dashboard override. Native iOS and Android still only see a locked mic. See [`plans/AUDIENCE_MODE.md`](./plans/AUDIENCE_MODE.md).
- **Past broadcasts can be downloaded (2026-09-14):** each available row of "Transmissões anteriores" gets a **Baixar** panel with up to three files: the film (the top ladder rung's MPEG-TS segments, concatenated in playlist order), the presenter's camera pip, and the host's voice archive (only when `LIVE_HLS_MIC_ARCHIVE` was on for that broadcast). Nothing is transcoded and nothing is buffered: the API signs the objects the egress already wrote and pipes them through with backpressure, so a three-hour broadcast never enters the API process's memory. Sizes are a bucket listing per file, asked per broadcast when the panel opens rather than on every history load, and cached for five minutes. `GET .../watch-party/history/:sessionAt/download` lists what exists, `GET .../download/:kind` (`film | camera | voice`) is the bytes, both behind the same permission and the same availability rule as replay (404 unknown kind, 409 once swept). The link is a plain `<a href download>` carrying the `?t=` capability, so the byte route has the same headerless door the replay proxy has. Merging **restarts `pqp-api`**. See [`WATCH_PARTY.md`](./WATCH_PARTY.md) §"Baixar: the film, the camera and the voice".
- **Two `pqp-api` machines, executed live 2026-09-14 13:46–13:49 UTC:** blue-green flip via `fly machine clone` (`docs/deploy-fly.md` §6a-bis) — cloned two `performance-1x`/2048mb machines, verified each individually (`/health`, `/ready`, `runtime.pool.max`, the `[role]` log line, `voice.cluster.*` counters, one real WS connect, all via `fly-force-instance-id`), then stopped the old `performance-2x`/4gb machine: its drain moved 34 sockets onto the new pair with zero proxy gap. `WORKER_MODE`, `CLUSTER_BUS`, `VOICE_REGISTRY` and `PG_POOL_MAX=70` were already live Fly secrets, so both clones inherited role `api` and the rest automatically — no per-machine env step was needed. `PQP_API_MACHINES=2` is set live; this PR (ops/two-machines-fly) must merge before the next `pqp-api` deploy so `fly.toml` (`min_machines_running=2`, the same four names moved into `[env]`, `PG_POOL_MAX=70`) matches the shape already running, or the next ordinary merge diffs a stale file against two machines it didn't create. `deploy-api-fly.yml`'s post-deploy check now verifies `/health` on every started machine individually via `fly-force-instance-id` rather than trusting the load-balanced hostname. Background: `docs/plans/M6_REHEARSAL_2026-09-13.md` and `docs/plans/M6_REHEARSAL_2026-09-14.md`.
- **The camera divides the room too (2026-09-08):** `retuneAllCameraSenders` gave every peer the same `cameraMaxBitrate`, undivided, so a mesh four-way call permitted about 4.46 Mbps of camera off one machine — measured and recorded on 25 Aug and left alone since, while the screen path divided the room from the day it was written and, after #340, divides a *measured* budget. The argument for leaving it undivided was that dividing a chosen "720p" makes the setting mean something different in every call. That is true of a label, and the label is not what is divided: `cameraProfileFor` still pins the capture size, so 720p stays 720p and what shrinks is what the encoder may spend on it. Not dividing did not keep the promise either, it moved the breakage, because four copies of a 1.5 Mbps camera do not fit down a link that carries two and the encoder then misses the ceiling on all four. `meshCameraBitrate` is the twin of `meshScreenBitrate`. **The two senders also stop double-committing the link:** they ride one uplink, `availableOutgoingBitrate` measures that whole uplink, and handing it all to the screen while the camera bid separately is the state `tuneCameraSender`'s own comment described ("the two video senders then bid against each other for one bandwidth estimate with nothing arbitrating, which is how a camera ends up at 240p while the share looks fine"). The room's share is now split between them in proportion to what each was asked for, so a 720p camera (1.5 Mbps) stays modest beside an Auto screen (3 Mbps). The camera follows every move of the measured budget, both edges of a share, and every change of room size. **Measured (2026-09-08).** The harness learned `WITH_CAMERA=true`, which turns the sharer's camera on before the share so a run exercises two senders on one uplink. **Both orderings are measured** (`CAMERA_ORDER=before|after`), because the one that broke was camera-on-during-a-share: nothing retuned the screen on that edge, so it kept the whole share and the pair asked for 133 % of it, and camera-first is the one ordering that cannot show it. Shaped to 3 Mbit the pair settles at screen 783 + camera 391 = 1174 kbps a copy in the `after` run and screen 987 in the `before` one. They do not land on identical numbers and should not be expected to: the budget is measured live off a noisy link. What holds is the shape — the ratio is 2:1 (783/391 = 2.00), the proportion of their chosen ladders, and the pair times the viewers fits inside the link instead of exceeding it. The 2:1 ratio is the proportion of their chosen ladders (Auto screen 3 Mbps, Auto camera 1.5). Before this the camera took its full chosen ceiling per viewer regardless of the room, so the same 3 Mbit run would have asked for about 2994 kbps a copy, nearly double the link. Two harness lessons worth keeping: an env var exported beside `node run.mjs` never reaches the agents, which run in containers with their own environment (the mode now travels in `room.json`, after a first attempt silently ran with no camera and looked like a pass), and `docker compose ... --force-recreate` is unreliable here — do a clean `down -v` then `up -d`. **Web mesh only**, no API change, does not restart `pqp-api`.
- **"Sua conexão está segurando esta transmissão" (2026-09-08):** the app could already tell a weak uplink from a chosen rung (`describeLimitation`, 25 Aug) and kept the answer in a drawer: `OutboundVideoReadout` prints it, but only inside the video quality menu and Settings. Nobody watching a bad share opens a menu; they open #geral and say the app is bad. The sentence now says itself, on the share's own status line, to the presenter only. **Presenter only is a decision, not a gap:** a viewer's machine cannot see the sender's limitation (`VideoReceiverSample` has no counterpart, deliberately), so telling a viewer "your connection is bad" when the presenter's uplink is the cause would be false in the direction that reads as an app deflecting blame. Naming the presenter to the room needs their limitation on the wire, which is a roster field and a server change: worth doing, not done here. Two things had to be right for it to be honest, and running the bandwidth harness is what found both. **One:** once the budget controller adapts, the encoder is handed a ceiling it can meet and reports `qualityLimitationReason: "none"`, so a streak built on that alone reset every few seconds and the sentence was never said, with the adaptation working being the very thing that silenced the explanation for it. The durable signal is the ceiling itself sitting under what was asked for. **Two:** that ceiling is also shrunk by the room, because a mesh sends one copy per viewer, so the rule compares against what the *starting* budget would have allowed for this many viewers, and a five-way call on fibre stays silent. It also fixes a misattribution this same PR would otherwise have introduced: with the budget now moving the ceiling, `describeLimitation` called a budget-imposed ceiling "your quality setting", so the readout would have told somebody on a strained link that their own preference was the limit (`describeLimitationAgainst` is the correction, used by both surfaces). Fires after five consecutive 2 s samples, about ten seconds, so a ramp-up or a re-probe never trips it. Web + Electron, client-only, does not restart `pqp-api`.
- **The mesh screen budget follows the measured uplink (2026-09-07):** `meshScreenBitrate` split a **constant** 5 Mbps across the room, a copy per viewer, and never asked the link what it had. Wrong in both directions: a 3 Mbps uplink sharing to two viewers was granted 2 x 2.5 Mbps, both connections' estimators backed off on their own and fought over the same pipe; fibre sharing to four got 1.25 Mbps a copy with the link barely touched. **This is for rooms of 3 to 8, and that is now enforced rather than merely asserted.** A two-person call has one connection, nothing to split, and Chrome's own congestion control already governs it far better than a 2 s poll can. The first cut of this change *claimed* that in a comment and did not do it: the sampler only skipped an empty room, so a 1:1 call had its ceiling clamped to a measured dip and could then climb back only at 1.3x per tick, undoing recovery the browser would have managed in a second. Caught by an independent review pass, fixed in both places (`nextScreenUploadBudget` declines under two samples; the manager skips sampling and *releases* any clamp left over when a crowded room empties back to one viewer). The 29 Aug QG report ("144p e uns 5 fps", two people) is *not* this bug and still needs the DM diagnosis Raf offered. `client/src/lib/screen-upload-budget.ts` is the fix, an AIMD controller over the room: while a share is up the manager reads `availableOutgoingBitrate` off every peer's selected candidate pair every 2 s (`sampleScreenBudget`), **cuts at once** when the readings say the link is under 90 % of the budget (floor 1 Mbps), and **raises by 1.3x per tick only when every peer** reports more than 1.25x its share (cap 16 Mbps). The asymmetry is deliberate: each estimator only probes a little past what it is sending, so on an unsaturated link the readings under-report and are only a licence to try more, never a reading of capacity. **How the cut reads the paths went through three models, two of them wrong and both caught by review:** `availableOutgoingBitrate` is per-path, bounded by whichever end of that path is narrowest, so the plain **sum** read one 50 kbps viewer as a 50 kbps uplink and dragged a fibre room to its floor in three ticks, punishing the healthy viewer for somebody else's wifi; and the **widest path** alone read one good viewer as a wide uplink and, since every reading is bounded by the ceiling we set, tracked its own past output and sat 2.8x over a 1 Mbps link forever. What ships drops paths narrower than a third of the widest as independently bottlenecked (that viewer's downlink, or a relay on that pair) and takes the mean of the rest times the room — with the guard that outliers must be a minority, since a link everybody divides unevenly is not six outliers and one good path. A peer that cannot be read is assumed to look like the ones that could. The default is unchanged, so the first seconds of a share behave exactly as before, and the budget resets when a share ends (a laptop that moved networks between shares is the ordinary case). The chosen rung and the 4 Mbps per-sender ceiling apply on top exactly as they did; the 600 kbps per-copy floor is gone (see below). **Web mesh only**, no API change, does not restart `pqp-api`. Pinned by `screen-upload-budget.test.ts` and the last `describe` in `peer-connection-tuning.test.ts` (fake timers, fake `getStats`). **Measured on a real shaped link (2026-09-08):** `client/e2e/bandwidth/` is a Docker harness — three real Chromium processes in three real containers, a real mesh call, one container's real upload capped by the Linux kernel (`tc netem`) rather than a mocked stats object. A 3-person call shaped to 3 Mbit mid-share drops the per-copy ceiling to **1494 kbps** and holds, and at 1 Mbit to **500 kbps**; two copies of each is 2988 and 1000 kbps, which is the link in both cases. The harness now also prints the per-path `availableOutgoingBitrate` the controller reads, because the ceiling alone cannot say *why* it chose what it chose, and that is the question two rejected models turned on: at 3 Mbit the paths read `[1729, 1608]`, the same order as each other, so both count as sharing one link rather than one being dropped. Manual, on-demand only (not in CI): see its README for why and for two Chromium gotchas worth not rediscovering. **That harness immediately found a weak-link bug in this same change, which matters because most of this app's users are Brazilian and the weak tail is who this is for.** A 600 kbps *per-copy* floor sat under `meshScreenBitrate`. Against the old constant budget it never fired (5 Mbps across the seven remote peers a mesh can hold is 714 kbps, already above it), so making the budget a measurement woke it up in exactly the case it gets wrong: a room cut to the 1 Mbps minimum floored each of seven copies back to 600 kbps and asked a *measured* 1 Mbps link for 4.2 Mbps, which is the over-commit this whole change exists to stop. The floor is gone; the measured budget is authoritative, and the room-level `MIN_SCREEN_UPLOAD_BUDGET_BPS` is where a floor belongs. At `SHARE_RATE=1mbit` the picture holds 640x360 to 1280x720 at about 20 fps rather than collapsing. The camera path was untouched here and fixed separately (see the entry above).
- **iOS screen share publishes into LiveKit rooms (2026-09-06):** the share control was hidden on the SFU because the ReplayKit bridge only fed the mesh's `RTCVideoSource`. It now feeds a LiveKit `BufferCapturer` track as well, published as `Track.Source.ScreenShareVideo` on the first frame (the SDK resolves a buffer track's dimensions from what it captures, so a publish before the first frame times out). The bridge itself is unchanged and still NV12 over the App Group socket: the SDK's own broadcast path was rejected because it JPEG-encodes every frame inside the ~50 MB extension process. The publish carries the web's PR #237 ladder, layer for layer, including the large-room cap, so a phone cannot put an uncapped 1080p30 stream in front of a watch party. The control now also follows `welcome.self.canSpeak` on both transports, which is what the web does. **iOS-only, no API change, does not restart `pqp-api`. Device-only and unverified:** ReplayKit broadcast has no simulator equivalent, so the extension, the socket and the rotation mapping are still only exercised by `-pqp.fakeScreenShare`.
- **Character HTTP send (2026-09-04):** `POST /api/channels/:channelId/messages` with `Bearer character:<token>`. Same create + fan-out as the WebSocket `message-create` frame (history, notify, thread replies, outgoing-webhook skip for `is_character`), and the same per-user send bucket, so switching doors buys no extra burst. Clerk sessions get 403. The shared path also refuses a character into any non-server channel, on the socket too; that matches the `dms.ts` rule that a character never opens a conversation. A socketless character is online on that server's member list while an outgoing hook is `active`, and grey when the hook is `failing` or `disabled`. Inert until `CHARACTER_ACCOUNTS_ENABLED=true` on Fly. Caio is still a Clerk user: provisioning mints a **new** account, so he needs a fresh invite and the runner needs the new token. Mint tokens with the existing provision scripts; there is no admin UI. Merging **restarts `pqp-api`**. [`BOT_SEND.md`](./BOT_SEND.md).
- **Outgoing channel webhooks (2026-08-29):** server settings → Integrations. After a human message commits, pqp enqueues a Standard Webhooks-signed `message.created` POST. Skips `is_webhook`, `is_character`, `is_bot`, and per-hook `skip_user_ids` (Caio is a normal user: tick him on the hook). Merging **restarts `pqp-api`**. Incoming webhooks are unchanged. [`OUTGOING_WEBHOOKS.md`](./OUTGOING_WEBHOOKS.md).
- **What's New on the rail, and pinned DMs (staging, 2026-09-03):** Sparkle at the foot of the rail (above Communities) opens the same notes as `/blog`. Lime pip when the newest slug is unseen (`pqp:whats-new-feed`). A one-shot corner card (`novidades-rail`) points at it. Notes are a **weekly catch-up**, not a per-PR duty: do not write one in a feature PR; when Andre asks, follow `.cursor/skills/whats-new/SKILL.md`. Never edit a post already on `main`. Pinned DMs sit under Home, above halls (right-click a conversation: Fixar na barra; cap 15, preference `pinnedConversations`; closing a conversation unpins it). Web + Electron only. Native has neither the sparkle nor the pins. Merging to `main` **restarts `pqp-api`**: `pinnedConversations` is a key in the existing JSONB `settings`, not a new column. Zod on the API strips unknown keys, so a pin is kept in the client and silently dropped until the API image redeploys. The catch-up note claims Baú as shipped: production needs `COMMUNITY_HOME_ENABLED` in the same ship. `main` already has `call-que-se-conserta` for the same day; this branch's note is only Baú, pins, `/android`, and the August leftovers.
- **Voice session resume (web / Electron):** an API restart closes `/ws` with 1001. Web and Electron keep the mesh or LiveKit session and rejoin with the same peer id (HMAC token, hours; 90s orphan TTL in-process). Only a join that sent `resume: true` becomes an orphan; iOS, Android, and old tabs leave as soon as the socket closes. A deploy down longer than 90s cold-rejoins instead of hanging up. Closing a tab sends `leave-voice-room` on `pagehide`, plus a keepalive `POST /api/voice/leave` with the resume HMAC, so a closed tab is not an orphan. Electron turns off background throttling on the main window so a minimized call can still resume. Merging this **restarts `pqp-api`** and drops live voice once (old JS). After a refresh, later API deploys should not cut web/Electron audio.
- **Baú / Community Home (on `main` 2026-09-03, dormant):** Patreon-like durable media feed inside a server, persisted on the API (`community_home_*` tables, `/api/servers/:id/home/*`). Two **server** flags, both default off: `COMMUNITY_HOME_ENABLED` (the surface; off = every route 404s, row hidden) and `COMMUNITY_HOME_VIP_ENABLED` (members-only posts + lock; off = free feed only, no tier chips). Client follows `GET /api/community-home/config`; no `VITE_` flag. On top, each server opts in from Server settings (`servers.community_home_enabled`, default off). Members get a one-time intro card (a preference), managers get an empty-state guide, a composer with preview, drafts and schedule, likes, two-comment teasers. Merged to `main` on 2026-09-03 with **both flags unset**, so the tables exist, every route 404s and no row renders until an operator sets them. Turning it on is `fly secrets set COMMUNITY_HOME_ENABLED=true` plus the per-server opt-in; that restart is the only one it needs. Pricing / owner-set plans analysis in [`BAU_VIP_STRATEGY.md`](./BAU_VIP_STRATEGY.md). See [`COMMUNITY_HOME.md`](./COMMUNITY_HOME.md).
- **Donations page (2026-09-01):** `/apoie` and `/support`, GitHub Sponsors plus optional Pix, with a footer link. Donations only: no tiers, no perks, nothing unlocked. Hosted-only through `VITE_SPONSOR_URL` / `VITE_PIX_KEY` / `VITE_PIX_BRCODE` (`client/src/lib/support-links.ts`); all empty hides the page and the link, so a self-host inherits nothing. `.github/FUNDING.yml` puts the Sponsor button on the repo. Client-only, does not restart `pqp-api`.
- **Copy Discord layout (2026-08-25, bits/icon 2026-08-30):** paste a Guild Template link (`discord.new/…`) when creating a community. Preview names the private channels and what will be dropped, then one transaction creates the pqp server. Roles get a named permission subset (never Administrator), VIEW/SEND/CONNECT overwrites, and the Discord icon when storage is on. Voice bitrate stays dropped. No Discord OAuth, no bot, no members or messages. See [`DISCORD_IMPORT.md`](./DISCORD_IMPORT.md).
- **Staff ladder (2026-08-28, PR #141):** Owner / Admin / Manager / Moderator / `@everyone`, seeded on every server. Authz is permission bits, not compatibility rank. Only the owner person bypasses role hierarchy. Kick and ban are separate bits. Profile card ticks cargos instead of Promote/Demote. Cargos settings has Display / Permissions / Members. Merging this **restarts `pqp-api`** and drops live voice for a moment. iOS Promote/Demote still maps to the Admin cargo. The contact sheet from [#139](https://github.com/rafaelcg/pqp/pull/139) is already on `main`; this PR sits on top of it.
- **In-app profile card (2026-08-28, PR #139):** restyled as a contact sheet. Equal action tiles, rank marks (crown / shield) beside the name, and an about pane (Depoimentos / Contas / Comunidades; Contas first when connections exist). Turma and caça-bugs render as a medal and a pin, not chips. Member list search is in the same pass. Client-only. Cargos ticks land in PR #141.
- **Members dialog (2026-08-28):** same Dono / cargo / Online / Offline groups as the sidebar, with counts. The ⋯ opens the portaled context menu (it flips above the last row instead of clipping). Banidos stays last and lazy.
- **Cargos hint (2026-08-28, PR #141):** one corner card for people who can manage cargos, once per device. CTA opens server settings on Cargos. localhost never records the impression, so a refresh brings the card back. Playwright (`navigator.webdriver`) does not show it.
- **Cargos settings tab (2026-08-28):** inset grouped list + editor (same language as the Members dialog). Drag a cargo to reorder it (ghost preview, grab cursor); Dono stays at the top and `@everyone` at the bottom. Colour is an in-app HSV picker (presets + hex still there; the OS colour panel stays hidden). Staff cargos can reset name, colour, and permissions to the seed. Homemade cargos reset colour by clearing it, and permissions back to none. Members add/remove are short equal-width actions.
- **An Android app exists, and it is native (2026-08-25, branch `android-app`, PR open):** Umami puts the audience at Windows 76%, **Android 14%**, iOS 6%, which is more than twice iOS's reach with no app at all while two iOS builds shipped the same night. A Trusted Web Activity over the existing PWA was costed first and rejected on capability, not on taste: a tab cannot hold a foreground service, so a call would die the moment somebody switched apps, and **no mobile browser implements `getDisplayMedia`**, so a wrapper can never share a screen. KMP has nothing to share with (iOS is plain Swift); React Native would need the two features that matter written in Kotlin anyway. What landed in `android/` is Kotlin + Compose + Material 3: dev-bypass auth (Clerk's `AuthView` wired but keyless here), the age gate, servers, channels with categories, and the full text round trip, **verified against a live local server** with the message persisted under a real id. Voice is built with the mandatory foreground service and was tested with **two emulators in one room**: politeness matched `peer-connection-manager.ts`, exactly one side offered, one side drove the ICE restart, both reached `CONNECTING`. Both then hit `FAILED`, which is pitfall #1 reproduced rather than a bug, because `/api/ice-servers` was serving STUN only (local `.env` has placeholder `VITE_TURN_*`) and two emulators are cross-NAT. That exposed a real one: the call bar said "2 in this call" while nobody could hear anybody, so per-peer media state is now reported and the bar says so. **Do not write "Android voice works" until somebody has heard somebody.** Screen sharing via `MediaProjection` is the biggest remaining win and is not started; push (FCM) is not started; no CI job was added, deliberately. Detail: [`ANDROID.md`](./ANDROID.md).
- **Turma dos 1000 (2026-08-26):** numbered founding mark (`user_badges.ordinal`, slug `turma-1000`) for the first 1,000 human accounts (`NOT is_webhook AND NOT is_character`), ordered by `created_at, id`. Numbers are never recycled. It renders as a struck medal (the number lives on the face), not a text chip, on the public profile and the in-app card. **Nothing is granted until that count is reached.** `insertNewUser` calls `stampTurma1000()` after every new human (advisory lock, one-shot, skipped under Vitest). Until then the achievements array stays empty and the medal hides itself. Manual fallback: `server/scripts/grant-turma-1000.mjs` against `DATABASE_URL` (not in the Fly image). Merging this restarts `pqp-api` and drops live voice.
- **Appearance presets (2026-08-25):** Settings → Appearance picks Classic (default; id `signal`), Harmony, Hearth, or Night. Second axis beside light/dark/system (`data-appearance`, `pqp-appearance`, synced on the account). Night is dark-only: it pins brightness to dark and turns Light / System off. Token skins only; no layout clone and no other product's hex values. High contrast is a third axis (`data-contrast="more"`, `pqp-contrast`, default `system` follows `prefers-contrast: more`). Accent hue is a fourth axis (`data-accent="custom"`, `pqp-accent-hue`, `default` or 0–360). See [`THEMING.md`](./THEMING.md).
- **iOS builds 12 and 13, and the Sign in with Apple trap (2026-08-25):** build 11 was five weeks old. Build 12 carried the six commits since, including in-app account deletion (the App Store blocker). Build 13 then carried two device-only fixes worth their own upload. The **Share button did nothing**, for two stacked reasons: `RPSystemBroadcastPickerView` lays its `UIButton` out at `(5, 5)` with the picker's *full* width and height, so inside 62x62 bounds the live area was a 57x57 square in the bottom-right and the top-left of the painted circle was dead; and the picker sat at `.opacity(0.02)` while SwiftUI multiplies opacity down the tree, so `VoiceView`'s `.opacity(0.4)` while connecting gave 0.008, under UIKit's 0.01 hit-testing floor. Separately, **Clerk serves `oauth_apple`** (verified against the live FAPI environment endpoint) and its iOS SDK takes the *native* `ASAuthorizationAppleIDProvider` path, but `pqp.entitlements` had no `com.apple.developer.applesignin`: an offered-and-broken Apple button under Guideline 4.8. `APPLE_ID_AUTH` was already enabled on App ID `gg.pqp.app`; enabling it had **invalidated** the `pqp appstore` profile, which App Store Connect was already reporting as `INVALID` and nothing was reading. Re-minted via the API. Verify entitlements in the SIGNED BINARY (`codesign -d --entitlements - --xml pqp.app`), not in the source: the source said the right thing while the profile could not carry it. **Still open, device-only:** whether iOS then *finds* the broadcast extension when the picker is tapped.
- **The marketing pages were promising things the product does not do (2026-08-25):** `/beta` sold "compartilha a tela e liga a camera na chamada, do celular". Sharing your own screen from the phone had never worked, and the camera is published in **DM calls only** (in a server voice channel iOS classifies peers' `cameraStreamId` and then draws nothing). Rewritten to sell watching somebody else's share from your phone, which is true and is what people away from a desk actually want. Separately `/tela` unfurled as "Discord sem compartilhar tela no Brasil? O que usar agora", a blanket present-tense claim about another company's product that an unfurl card carried into every reply the link appeared in; three engagement passes running chose the root link over `/tela` purely to avoid attaching it. A link nobody will send is not a landing page. Both descriptions were left alone because they already carry the date rather than asserting a present state. Note `marketing-meta.ts` holds a hardcoded copy of every title for the Pages middleware to inject at the edge, and `marketing-meta.test.ts` fails if it drifts from the catalogue, so all copies move together.
- **The outbound readout had never printed a number (2026-08-25):** `RTCStatsReport` is maplike, so iterating it yields `[id, stat]` pairs; `voice-stats-probe.ts` handed the report straight to the parser as an `Iterable`, every row arrived as a two-element array with no `type`, and `pqpVoiceStats.report()` said "no mesh connections" from inside a live call. The unit tests fed arrays, which iterate as elements, so the only shape that mattered was the only shape never tested. The sentence it wanted to print was also false: the encoder reports `qualityLimitationReason: "bandwidth"` even with 3.3 Mbps of headroom, because our own `maxBitrate` is the binding constraint, so "held back by your connection" would have shown to everybody on fibre forever. Now split at 90 percent of the ceiling. **Measured but not fixed:** `retuneAllCameraSenders` applies one ceiling to *every* peer rather than splitting a budget the way the screen path does, so a 4-way call permits 4.46 Mbps of camera from one machine; and the screen upload budget was, until 2026-09-07 (see the entry above), a fixed 5 Mbps global assumption that never consulted the sender's own `availableOutgoingBitrate`.
- **Fix: the screen-share quality menu now changes the picture, not just the bitrate (2026-08-25):** reported as "I picked 360p in a voice channel and it felt far too good to be 360p", which matters because some people here are on slow connections. Measured at the **receiver** for the first time (`client/e2e/screen-quality-received.spec.ts`, two real browsers in a server voice channel, `inbound-rtp`): every rung below 1080p arrived as **1920x1080**. The choice only ever wrote `maxBitrate`, and a ceiling with nothing behind it does not make a smaller picture, it makes the same picture worse. The old comment claiming the encoder would scale down on its own under `maintain-framerate` is refuted by that measurement: once it has ramped up to the capture size it stays there. `tuneScreenSender` now also sets `scaleResolutionDownBy`, computed from the track's own height (a divisor, so a hard-coded one would be 360p on a 1080p monitor and 480p on a 1440p one). Received now: 1080p → 1920x1080, 720p → 1280x720, 480p → 853x480, 360p → 640x360; Auto still pins nothing. Capture stays 1080p30 on every rung, so moving back up is instant and free, and the camera path (which shrinks via `applyConstraints`) is untouched. **Still open:** the SFU path has the identical gap at `client/src/lib/livekit-session.ts:244` and was not changed, because no LiveKit server was available to measure it.
- **iOS can delete its own account (2026-08-25, branch `feat/ios-account-deletion`):** the App Store submission blocker. Guideline 5.1.1(v) requires in-app deletion for any app that supports account creation, and iOS had neither that nor a personal export. Both now sit in a "Your data" section of Settings against `DELETE /api/me` and `GET /api/me/export`, with the web flow's safeguards intact (type your own tag; the 409 lists the communities in the way by name). Verified end to end on the simulator against a local server: the account really is destroyed and the app signs out. Same branch: **"mute microphone when joining voice" is finally read** (it was written by Settings and read by nobody, so ticking it still joined with a live mic), voice channels now report mute/deafen to the roster at all (`VoiceModel` never sent `set-voice-state`), and a message arriving no longer drags somebody out of the history (`ChatModel.isNearBottom` was a constant). Detail: [`IOS.md`](./IOS.md).
- **Voice overwrite extras (2026-09-06):** Video (`STREAM`) is its own bit, split from Speak. Mute Members and Move Members resolve against the voice channel, so a cargo can mute in Lobby and not in Staff. The channel editor does not offer those two: they live on Cargos. Existing Speak overwrites were copied onto Stream. Admins get a settings cog on hover in the channel list (Discord's pattern). Rename, private, permissions, and webhooks are one "Channel settings" item, not four menu rows. Owner and Administrator stay locked on in Quem fala: they skip overwrites, same as private channels. `restarts-api`.
- **Channel permissions, hoist, colours (2026-08-24):** Access on any server channel opens a three-state overwrite editor (allow / inherit / deny) for the bits the server actually enforces. A VIEW deny evicts live viewers and drops the channel from their sidebar through a `permissions-update` frame. Roles can hoist into member-list sections. Role colours tint message names and the member sidebar. The private-channel checkbox and member allowlist are unchanged.
- **Chat log: NEW divider, mention rows, composer ArrowUp / `:emoji:` (2026-08-24):** Opening a channel snapshots the previous read cursor (`POST /read` returns `previousLastReadAt`) and keeps a NEW rule on the first unread message until you leave. The rule skips your own messages, and a message from somebody else that arrives while the channel is on screen moves the read cursor about a second later (visible tab only, never over a Mark unread; `client/src/lib/live-read-ack.ts`), so leaving and coming back or reloading does not mark what you watched arrive as new. Rows that mention you, `@everyone`, or `@here` get an accent wash. Your own messages do not wash or ping. A fired `@everyone` / `@here` from someone else does. Empty composer ArrowUp edits your last message. Typing `:fire` autocompletes (and `:fire:` expands as you type).
- **In-app sounds (2026-08-23, demo on `feat/in-app-sounds`):** cinematic UI SFX (CC0): mention = `mention`, voice join/leave = `select`/`deselect`. No ping for ordinary messages. Incoming call rings are synthesised: Classic plus Chime, Pulse, Marimba and Glass in Settings → Notifications. Outgoing stays a quieter dual-tone. OS banners stay silent. Settings → Notifications has a Sounds block. DND still mutes mention. Your own join/leave play on the click, not after mic/welcome; the mic pipeline waits until that cue finishes (or 750ms) so opening capture cannot cut the tail. One sample at a time so join cannot stack on leave or the outgoing ring. Mentions also play in the open channel. Other people joining/leaving the lobby you are in still play.
- **Fix: a screen share no longer dies because the connection was busy (2026-08-25):** reported through the in-app form on 23 Aug as `Failed to execute 'setLocalDescription' on 'RTCPeerConnection': Failed to set local offer sdp: ...`, in English, in a Portuguese app. `setLocalScreenStream` offered unconditionally, but an offer is only legal from a `stable` connection, and a click arrives whenever it arrives: land it during any other exchange (answering a peer's offer, an ICE restart after a blip, the other person turning their camera on) and the rejection escaped the manager, `startScreenShare` caught it and ran `stopScreenShareInternal`. The capture was destroyed by its own timing. Offers are now *requested* rather than commanded (`requestNegotiation`), and one that cannot go out yet waits in the retry loop that already existed for tracks with no m-line; a peer owed an offer is tracked explicitly (`owedOffer`), because a *removal* leaves no sender behind to notice. The offer itself is applied with argument-less `setLocalDescription()`, which closes the second half of the same fault: `setLocalDescription(await createOffer())` is two steps with a gap, and an offer built before that gap describes a session that no longer exists. `setLocalCameraStream` had the same fault and the same fix. Not screen-audio specific, but a share with audio is the heaviest renegotiation the mesh does, which is why it surfaced the day after that shipped.
- **i18n (en + pt-BR):** i18next core, JSON catalogues, lazy Portuguese, Electron menus. See [`I18N.md`](./I18N.md).
- **Unlimited screens on the voice server, and a mesh limit that is a measurement (2026-09-08):** the ask was "unlimited webcams and screens for all channels". On the voice server, yes: `SCREEN_SHARE_LIMIT.livekit` was 4 because Zoom says 4, and a presenter uploads once whatever the room size, so it is `null` now and the box is priced instead (`decideVideoAdmission`, `VOICE_PROMOTION_MAX_SFU_MBPS`), refused as "no room for more screens right now" rather than as a count. **A share is now charged at a share's bitrate**: `estimateRoomMbps` was charging every publication 1.5 Mbit/s, the top of the CAMERA ladder, when a share asks for 4 on an explicit 1080p, so dropping the count without this would have swapped a too-strict count for a too-generous price by nearly three. Shares are charged 4 Mbit/s at or below 20 participants and 1.5 above it, exactly where `screenSimulcastPlan` holds the top layer; shares have published a simulcast ladder since 2026-09-06, so a small tile of a share already gets a small layer. On mesh, no, and 2 shares / 3 cameras were wrong in the other direction: they were guesses about a typical home link applied to every link. `meshVideoLimit` derives the number from the uplink `screen-upload-budget.ts` already measures and the room size, clamped to at least 1 and at most 4 shares / 6 cameras, so three people on fibre can all share and five people on 2 Mbit/s are stopped at one, and reaching it still **promotes**. After the room-size trigger (PR #388, a room moves at four people on its own), the measured mesh limit is consulted only for two and three person calls on the hosted deployment, which are exactly the ones kept peer to peer on purpose, and for every room on a self-host with no voice server. A client that reports nothing (every native client today) gets exactly the old constant. A client that lies gains nothing: the report is clamped to the 1 to 16 Mbit/s window the controller itself runs in, the server takes the narrowest report in the room, and on the voice server no client number is read at all. `stageTileSlots` now holds two slots back for faces so a room of twelve shares still draws your own picture and whoever is talking. `restarts-api`. Not verified on a real phone or on the production box. Detail: [`voice-backends.md`](./voice-backends.md) "Unlimited screens, and a mesh limit that is a measurement".
- **Everyone in a voice-server room can turn a camera on (2026-09-08):** the camera published `simulcast: false`, so there was one copy of a face on the SFU and every viewer received it whatever size their tile was; twenty cameras was twenty full-size streams into every phone, and that is what `CAMERA_LIMIT.livekit = 8` was really protecting. Three changes and the count is gone. **The camera publishes a ladder** (720p / 360p / 180p, `CAMERA_SIMULCAST_RUNGS`), so `adaptiveStream` finally has something to pick from: measured against a local LiveKit, a 160x90 tile went from receiving 1280x720 at 675 kbps and 0.81 ms of decode per frame to 320x180 at 149 kbps and 0.10 ms, and one viewer's total in a 24-camera grid went from 45.8 to 6.0 Mbit/s. **The grid is bounded** at 12 tiles on a laptop and 6 on a phone (`stageTileSlots`), shares and the pin and our own camera always kept, speakers promoted out of the overflow, and everything past it becomes a chip in the strip whose stream the server then stops forwarding. **`CAMERA_LIMIT.livekit` is `null`**: a room already on the SFU asks `decideVideoAdmission`, the same `VOICE_PROMOTION_MAX_SFU_MBPS` budget the promotion guard uses, and is refused with `camera-denied` plus `voice.videoAdmissionRefused` when the box's estimated egress would go over it. `CAMERA_LIMIT.mesh` was still 3 and still promoted on the fourth; it became a measured number the same day, see the row above. The budget prices the worst case (every participant on every publisher's top layer), so a client that lies about its tile size gains nothing. `restarts-api`. Not verified on a real phone or on the production box. Detail: [`voice-backends.md`](./voice-backends.md) "Cameras: the ladder, the bounded grid and the end of the count".
- **A fourth camera moves the call to the voice server instead of being refused (2026-09-08, PR #366):** reported in the QG as *"não dá pra ter mais de 3 câmeras ligadas nessa porra"*. `CAMERA_LIMIT.mesh` is 3 and stays 3, because a mesh camera is a full uplink copy per peer; what changed is the answer. Where LiveKit is configured, a camera (or a share) past the mesh cap **promotes the whole room to the SFU** and turns on, and the cap after the move is the SFU's (4 shares; the camera count was removed entirely on 2026-09-08, see the row above). The pin is rewritten with one conditional UPDATE so two clicks promote once, `voice.transport` moves the seats on the other machine, and each seat that negotiated `voice-transport-changed` swaps its media in place keeping its peer id, mute, camera and share. A seat that did not (**iOS and Android today**) is released with a notice and rejoins onto the SFU rather than being left on a mesh nobody relays. `VOICE_PROMOTION_MAX_SFU_MBPS` (default 600, against a box measured clean at 880 to 935) refuses the promotion when the media server is already loaded, and the old camera limit stands. Nothing changes without `LIVEKIT_*`. `restarts-api`. Detail: [`voice-backends.md`](./voice-backends.md) "The one time a live room changes transport"; the native follow-up is item 14c in [`PARITY.md`](./PARITY.md).
- **More than one person can share a screen (2026-08-23):** the exclusive presenter lock is gone. Caps were **2 concurrent shares on mesh, 4 on LiveKit** (`SCREEN_SHARE_LIMIT`); on 2026-09-08 the LiveKit count went away entirely and the mesh one became a measurement, see the row above. The web layout auto-shows every share (split on a wide window for two; focus + chips otherwise). Screen audio follows hook state: one share is that share, two are both, three-plus is the focused share only. Old clients that still take the first `sharingScreen` roster entry see only that first sharer.

- **Screen share carries the machine's audio (2026-08-22):** `getDisplayMedia` now asks for audio (`systemAudio: "include"`, plus `selfBrowserSurface: "exclude"` so the call's own tab cannot be shared back into itself). Mesh publishes the system-audio track alongside the video under the same capture msid and the roster's new `screenAudioStreamId` is what lets receivers tell it from the presenter's microphone; LiveKit publishes it as `Track.Source.ScreenShareAudio`. Receivers play it through a second `<audio>` in `VoiceAudioSinks`, so deafen, output device and the per-person volume all apply. A capture with no audio track is the normal case (Safari, Firefox, any macOS screen or window share, box left unticked) and degrades to exactly the old behaviour, with a quiet pt-BR hint under the share control. Not yet verified with two real browsers in one call.
- **Operator dashboard (2026-08-30):** `tools/admin-dashboard/` (Cloudflare Worker `pqp-admin`, Basic Auth on the page / `/metrics` / `/health`) renders `GET /api/admin/metrics` plus an Android block the Worker owns itself: APK button clicks (`POST /apk-click` → KV) and GitHub `download_count` on `android-beta` / `pqp.apk`. The API also sends a `product` block (friends, attachments, invites, push). No seed numbers — skeletons until the first real read. See `tools/admin-dashboard/README.md`.
- Discord-like **voice sidebar** + **speaking rings**
- Channel **topics / icons**
- **Avatar presets**
- Fix: Clerk **`getToken` remount loop**
- Production voice plumbing: ICE via `/api/ice-servers`, Railway `TURN_*` (ExpressTURN); Metered / Cloudflare TURN still supported as alternatives
- **Fix (2026-07-11):** cross-NAT mesh voice — real TURN + client Retry / ICE restart; dead Open Relay removed

### Audit hardening (2026-07-11)

A full app audit produced a batch of security, robustness, and hygiene fixes:

- **Realtime disconnects fixed:** WS heartbeat (server ping/pong) + client
  auto-reconnect with backoff and fresh-token resolution; WS handlers wrapped
  in try/catch and `pool.on("error")` + process guards so one bad message no
  longer crashes the server (which had shown as "Realtime connection closed").
- **Voice signaling scoped to rooms:** relay and rosters were instance-wide
  (cross-server mic-audio eavesdropping risk); now room/member scoped, with a
  client peer allowlist. Mesh cap enforced server-side; mic released on join
  timeout; old peer managers disposed on rejoin.
- **Auth/abuse:** `DEV_AUTH_BYPASS` ignored in production, request body size
  cap, per-user rate limits (API + WS), Clerk `authorizedParties`, CORS
  allowlist (`CORS_ALLOWED_ORIGINS`).
- **Moderation added:** kick, ban (blocks rejoin), and message delete (live).
- **Infra:** Dockerfile pins pnpm 10 + non-root + `.dockerignore`; pg pool
  config; `/health` checks the DB.
- **Tests + CI:** vitest suite (unit + DB-backed ACL/moderation) run in CI
  against a Postgres service; `deploy-web` gated on CI success.

New env names: `CLERK_AUTHORIZED_PARTIES`, `CORS_ALLOWED_ORIGINS`,
`DATABASE_SSL` / `PG_POOL_MAX`.

### Voice random-disconnect investigation (2026-07-11)

Reported: two phones in the same voice channel (WiFi, screen on, foreground)
get kicked out of the call at random, uncorrelated times.

- **Observability added:** the server now logs greppable WS/voice lifecycle
  lines — `ws.connect` / `ws.auth` / `ws.close` (with close code + `wasInVoice`)
  / `ws.heartbeatTerminate` / `voice.join|leave|roomFull` (`server/src/lib/log.ts`).
  Next repro, `railway logs | grep '\[pqp\]'` names the cause (client close vs
  heartbeat reap vs proxy-injected 1006).
- **Repro tool:** `pnpm soak:voice` (`scripts/voice-soak.mjs`) spawns the
  server, joins N simulated clients to a voice room, and soaks the connections.
  A local 70s soak of 2 idle clients showed **zero drops** — so the cause is
  not a plain server bug; it points at real-network latency and/or the Railway
  edge proxy, which localhost doesn't have.
- **Client hardening (the fix):** the keepalive was dropping a healthy link
  after a single 10s pong gap — each phone's independent timer explains the
  random uncorrelated drops. Now it tolerates missed pongs
  (`MAX_MISSED_PONGS`, ~40s) before declaring the link dead, handles
  `visibilitychange`, and — most importantly — a brief WS reconnect now
  **auto-rejoins the voice room** (`voice.notifyReconnected`) instead of
  ejecting the user (`client/src/lib/realtime.ts`, `client/src/hooks/use-voice.ts`).
  Verified: the transport survives 30s of silence (old code dropped at 10s),
  still detects a truly dead link, and reconnects.

## Resolved (2026-07-11)

**Cross-NAT mesh: remote peer FAILED** — fixed via ExpressTURN on Railway (`TURN_URL` / `TURN_USERNAME` / `TURN_CREDENTIAL` → `/api/ice-servers`) plus client Retry and ICE restart. Dead Open Relay creds removed.

**Retest:** hard-refresh both clients, leave and rejoin the voice channel.

## CI / secrets checklist (names only)

### GitHub Actions

| Workflow | File |
|---|---|
| CI | `.github/workflows/ci.yml` |
| Deploy Web (Pages) | `.github/workflows/deploy-web.yml` |
| Electron | `.github/workflows/electron.yml` |

**GH secret names:** `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `VITE_CLERK_PUBLISHABLE_KEY`, `VITE_API_URL`, `VITE_WS_URL`.

Do **not** put `CLERK_SECRET_KEY`, `DATABASE_URL`, or TURN credentials in Pages/client secrets.

### Railway (API)

**Env names:** `DATABASE_URL`, `CLERK_SECRET_KEY`, `PORT` (optional), and one ICE path:

- `TURN_URL` + `TURN_USERNAME` + `TURN_CREDENTIAL` (production: ExpressTURN), or
- `CLOUDFLARE_TURN_KEY_ID` + `CLOUDFLARE_TURN_API_TOKEN`, or
- `METERED_API_KEY` (+ optional `METERED_DOMAIN`)

Optional features, each off until its names are set: `KLIPY_API_KEY` (GIF search), `LIVEKIT_*`
(SFU), `S3_*` (attachments — see [`ATTACHMENTS.md`](./ATTACHMENTS.md)), `STEAM_WEB_API_KEY` /
`BATTLENET_*` / `TWITCH_*` plus `PUBLIC_APP_URL` (game connections — see [`CONNECTIONS.md`](./CONNECTIONS.md)).

Do **not** put `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` in a `VITE_` variable or a Pages
secret; they would ship in the public bundle.

## Auth notes

- Clerk on client + `@clerk/backend` verify on server.
- Local bypass: `DEV_AUTH_BYPASS` + `VITE_DEV_AUTH_BYPASS` (see README / CLAUDE.md).
- Allow Pages origin(s) and API origin in Clerk dashboard.

## Docs map

| Doc | Use |
|---|---|
| [`../ARCHITECTURE.md`](../ARCHITECTURE.md) | System design, WS protocols, voice backends |
| [`DEPLOY.md`](./DEPLOY.md) | Pages + GH Actions + client wiring |
| [`deploy-railway.md`](./deploy-railway.md) | Railway + TURN options |
| [`CLERK_SETUP.md`](./CLERK_SETUP.md) | Clerk CLI |
| [`voice-backends.md`](./voice-backends.md) | SFU notes |
| [`ATTACHMENTS.md`](./ATTACHMENTS.md) | File uploads: R2 in prod, MinIO locally, limits, sweeper |
| [`CONNECTIONS.md`](./CONNECTIONS.md) | Steam / Battle.net / Twitch account linking |
| [`CONTENT_SAFETY.md`](./CONTENT_SAFETY.md) | Image scanning, what is *not* scanned, CSAM runbook, what the operator must apply for |
| [`billing.md`](./billing.md) | Future Plus/Pro |
| [`PLAN_STATUS.md`](./PLAN_STATUS.md) | Phase checklist |
| [`DISCORD_GAPS.md`](./DISCORD_GAPS.md) | Ranked feature gaps vs Discord, with implementation sketches |
| [`THEMING.md`](./THEMING.md) | Theming scope: role tokens, light mode, synced preferences, named appearance presets, high contrast, accent hue |
| [`DECISIONS.md`](./DECISIONS.md) | Choices that shape work not yet built (attachment storage, DM model) |

## Hardening + product pass (2026-07-31)

A large pass landed across security, reliability, chat UX, moderation, and engineering health.
Full list in [`PLAN_STATUS.md`](./PLAN_STATUS.md). The parts most likely to surprise you:

- **Client API calls no longer take a token.** `client/src/lib/api.ts` holds a provider that
  resolves a fresh Clerk token per request and retries once on 401. Passing a captured token
  around was why actions failed with "Unauthorized" about a minute into a session.
- **The WebSocket reconnects.** `client/src/lib/realtime.ts` owns backoff, an app-level
  ping/pong, and a silence watchdog. `onReady(reconnected)` fires on every connect — that is
  where channel resubscription and history re-sync happen.
- **Routes live in a table.** `server/src/api/index.ts` registers against
  `server/src/lib/router.ts`. Params named `*Id` must be UUIDs or the request 404s before
  reaching Postgres.
- **New env vars:** `CORS_ALLOWED_ORIGINS`, `TRUST_PROXY`, `PG_POOL_MAX`. Set `CORS_ALLOWED_ORIGINS` on
  Railway; without it CORS stays permissive.
- **Rate limiting and chat presence are in-process**, so the API is single-instance for now.
- **Schema additions** apply on boot via `initDb()`: `messages.edited_at`, `message_mentions`,
  `channel_reads`, `server_bans`.

## Search, notifications, and history navigation (2026-08-01)

- **Message search** — `GET /api/servers/:serverId/search?q=`. Postgres full-text: a
  `messages.search_tsv` generated column plus a GIN index, both applied on boot. **Portuguese and
  English, both accent-folded, indexed side by side** (2026-08-07 — it was `'english'` alone,
  which found 2 of 30 Portuguese word pairs). Everything the index and the query must agree on
  lives in one block in `server/src/schema.sql`: the `pqp_pt` / `pqp_en` configurations, the
  column expression, and the `pqp_search_query()` / `pqp_search_headline()` functions the service
  calls — `search.ts` names no configuration, because a query stemmed differently from the index
  matches nothing and raises nothing. Re-running the schema is a no-op: a fingerprint in the
  column's `COMMENT` is what decides whether to rewrite the table. See `docs/DECISIONS.md` for the
  measurements and the known `canal`/`canais` gap. The visibility
  predicate is lifted verbatim into one `VISIBLE_CHANNEL` const in `server/src/services/search.ts`
  so it can never drift from `isChannelMember`. Highlights are delimited with the control characters `U+0002` / `U+0003`,
  which `messageBodySchema` already rejects, so no message body can forge one and the client never
  treats server text as markup. ⌘K opens it.
- **Desktop notifications** ride the existing `user_preferences` JSONB — no new table, no new
  endpoint. Levels are `all` / `mentions` / `none`, resolved channel → server → account default.
  Permission is only ever requested from a click.
- **Notifications fire on the live `channel-activity` frame in `App.tsx`, not on a diff of the
  unread map.** The map also fills in bulk from `loadUnread` when a server is first opened, so
  diffing it announced every channel with a backlog as new. If you move this, keep that property.
- **Permalinks work on a cold load.** They did not before: the bootstrap opened the first text
  channel regardless, and `syncRoute` rewrote the address bar before the deep-link effect read it,
  so a shared `/message/<id>` link only worked in a tab that was already running. Bootstrap now
  yields to a URL that names a channel (`deepLinksChannel` in `App.tsx`).
- **Jumping into history no longer gets yanked back.** While `hasNewer` is true the list stops
  pinning to the bottom and drops live broadcasts rather than faking continuity; "Jump to present"
  reloads the tail. That button scrolls from a layout effect keyed on `messages`, because a tail
  reset swaps the whole window — a scroll scheduled when the fetch resolves runs against the
  outgoing layout and the browser then drops the container to the top.

## File attachments (2026-08-01)

Uploads to S3-compatible object storage — **Cloudflare R2** hosted, **MinIO** locally. Full
setup, R2 CORS and limits: [`ATTACHMENTS.md`](./ATTACHMENTS.md). Rationale:
[`DECISIONS.md`](./DECISIONS.md).

- **Off unless configured.** No `S3_*` env → `GET /api/attachments/config` says
  `{"enabled":false,"maxBytes":10485760}` and the composer hides the attach button. Same shape as
  GIF search.
- **Image dimensions travel with the mint**, not with the send: the browser measures the file
  before `POST …/attachments` and the row carries `width` / `height` from birth, so every reader
  can reserve the box. Display-only and bounded at 65535 px (`ATTACHMENT_MAX_DIMENSION`) — a
  client that lies mis-sizes its own placeholder.
- **Bytes never touch the API.** The server signs a PUT and the browser uploads straight to
  storage; reads are presigned GETs minted per row. Railway egress and Node memory both stay out
  of it.
- **Signing is hand-rolled SigV4** in `server/src/lib/s3.ts` over `node:crypto`. No new
  dependency — the S3 SDK is ~50 packages for one operation.
- **Size is enforced twice, and the two catch different things.** The mint signs
  `Content-Length` as well as `Content-Type` into the presigned PUT, so the store rejects a body
  of any other length — the client's declared `byteSize` can no longer become bytes the bucket
  pays for. The claim then requires `uploader_id` = sender, `channel_id` = the target channel and
  `message_id IS NULL`, and `HEAD`s each object, which is still the only thing that tells "never
  uploaded" from "uploaded", catches an object stored as a type other than the one signed, and
  covers a store that ignores a signed length. An attachment that fails it is dropped from the
  message.
- **The HEAD runs before the claim transaction opens**, on the pool. Inside it, a bucket that
  blackholes packets parks a pooled connection idle-in-transaction for the full ten second
  timeout, and a few concurrent image sends drain `PG_POOL_MAX` — every unrelated query, down to
  the membership check on each WS frame, then queues behind a storage outage. The insert, claim
  and mentions still share one transaction; ownership is re-stated in the claim `UPDATE`'s own
  `WHERE` under its row lock, so verifying on another connection gives up nothing.
- **Deleting a channel or server deletes its objects.** `message_attachments.channel_id` is
  `ON DELETE CASCADE` and the sweeper's predicate is `message_id IS NULL`, so a cascaded row is
  unreachable to it — both delete paths therefore read the storage keys *before* the delete and
  fire the bucket deletes afterwards, unawaited, in batches of 8, capped at 5000 objects
  (`server/src/services/servers.ts`). Past the cap the objects leak; the read is on the request
  path and must not be unbounded. Failures log `[attachments] leaked object <key>`.
- **The sweeper also runs once at boot**, right after `initDb()` and unawaited, on top of the
  hourly interval — a process that redeploys more often than the interval would otherwise never
  sweep once in its life.
- **A caption can be cleared.** `PATCH /api/messages/:id` accepts `body: ""` when the message
  carries attachments and only then; for a text-only message an empty body is a delete wearing an
  edit's clothes, so `updateMessageSchema` keeps its one-character floor.
- **Local:** `docker compose --profile storage up -d postgres minio minio-init`. The `minio-init`
  one-shot exists because a fresh MinIO has no bucket, and the first upload would then 404 on a
  URL that was signed perfectly correctly.
- **New env names:** `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`,
  `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE`, `S3_PUBLIC_BASE_URL`, `MAX_ATTACHMENT_BYTES`,
  `ATTACHMENT_URL_TTL_SECONDS`. The key and secret are credentials — API only, never `VITE_`.

**The thing that will waste your afternoon:** an R2 bucket has **no CORS policy by default**, and
a browser cannot PUT to it without one. The mint call returns 200, the API logs are silent
because the upload never touches the API, and the browser reports a CORS error against a URL that
is entirely valid. `AllowedHeaders` must include `content-type`, because the presigned PUT signs
it — but *not* `content-length`, which is a forbidden header name the browser sets itself and
which therefore never appears in a preflight. MinIO allows all origins by default, which is
precisely why this only shows up in production.

**The second thing:** every `/api` route needs a Bearer token, including
`/api/attachments/config`. A bare `curl` answers 401 and looks exactly like a broken feature.
Locally use `-H "Authorization: Bearer dev-local-token"` with `DEV_AUTH_BYPASS=true`.

### Verified against a real MinIO (2026-08-01)

`docker compose --profile storage up -d postgres minio minio-init` (naming the services, because
a bare `--profile storage up -d` also starts `app`, which then fights `pnpm dev` for `:3001`),
then the opt-in suite: `S3_TEST_ENDPOINT=http://localhost:9000 S3_TEST_BUCKET=pqp-attachments
S3_TEST_ACCESS_KEY_ID=pqpminio S3_TEST_SECRET_ACCESS_KEY=pqpminio-dev-secret pnpm --filter
@pqp/server test s3` — 19 passed, including the three cases that skip without `S3_TEST_*`.

- Full round trip passes for a plain key and for one holding a space, `+ ( ) * ' ! ~` and
  non-ASCII, so the hand-rolled RFC-3986 canonical-URI encoder is right against a real
  implementation.
- **The signed `Content-Length` is enforced.** Same URL with an over-size body → `403
  SignatureDoesNotMatch`; with an under-size body → the same. `Transfer-Encoding: chunked` with no
  length → `411 MissingContentLength`, nothing stored. A lying `Content-Length` header stores only
  the framed bytes, and an `aws-chunked` envelope cannot amplify because the envelope is what is
  signed.
- `presignGet` with a download filename survives a space, a quote and `ó` across both the
  `filename=` fallback and `filename*=UTF-8''`. `deleteObject` is idempotent.

**Caveat, and production runs on R2:** MinIO's enforcement is a side effect of signature
verification (`SignatureDoesNotMatch`, not `EntityTooLarge`), so it only holds where
`content-length` is reconstructed verbatim into the string-to-sign. R2 sits behind Cloudflare's
edge, which is the class of proxy that re-frames request bodies. **Treat the signed length as
verified on MinIO and unverified on R2.** The claim-time HEAD is what makes that tolerable: an
oversized object can never be attached to a message on any backend, so the exposure is one
unclaimed row for one sweeper grace period. A 10-minute check against a real R2 bucket would
close it.

## Direct messages, group DMs, and blocking (2026-08-02)

Gaps #17, #18 and #19 shipped together — #18 needs #17 to find anyone you share no server with,
and #19 stops being optional the moment #18 exists.

**The important structural change is `canAccessChannel`.** The channel-visibility predicate used
to exist as five verbatim copies (`isChannelMember`, `listUnread`, `listChannels`,
`getChannelAudience`, and search's `VISIBLE_CHANNEL`). It is now generated from one fragment in
`server/src/services/users.ts` and branches on `channels.kind`. That refactor was landed on its
own, with the whole existing suite passing untouched, *before* any DM code depended on it — and
the SQL was proved identical to the originals mechanically (`git show HEAD:` + whitespace-
normalised comparison), not by eye.

For `kind` of `dm` or `group`, membership is `channel_members` and nothing else. **There is
deliberately no owner/admin branch**: the server-channel predicate grants access to owners and
admins, and inheriting that unexamined would have put every server admin inside their members'
private conversations.

Conversations are channels with a null `server_id`, so messages, edits, reactions, typing, read
cursors, unread, mentions, attachments and voice all reuse the existing routes unchanged. A 1:1
is made idempotent by `dm_pairs` on the sorted uuid pair; a group deliberately has no pair row.

**Blocking bugs worth knowing about, because they all lived in the same place.** Review found six
defects and every one was in the conversation *lifecycle*, not the happy path — blocking then
sending was correct; blocking, *closing*, then sending was not:

- `isDmSendBlocked` resolved the other party through `channel_members`, which closing a
  conversation deletes. Block-then-close — two items in the same context menu, in the order a
  person actually performs them — silently disabled the block. It reads `dm_pairs` now, which
  survives a close. Pinned by a test that fails if you revert it.
- A group that had shrunk to two people was exempt entirely (the guard was gated on `kind='dm'`,
  and a group never becomes one). Now gated on whether a third participant remains, so one
  person's block still cannot silence a real group.
- `DELETE /api/dms/:channelId` dropped the membership row without evicting the live WS view, so
  leaving a group kept delivering its message bodies.
- Editing is a send: `PATCH /api/messages/:messageId` had no block guard, so a blocked person
  could rewrite a pre-block message into anything and it re-broadcast live. Every WebSocket path
  was guarded and the one HTTP path was not — worth remembering when adding routes.

Server-channel messages are **not** filtered server-side; that would corrupt the keyset
pagination counts. The payload carries `blocked: boolean` and the client collapses it behind a
reveal affordance.

## iOS screen sharing, both directions (2026-08-08)

**Two bugs and one feature.** Reported as "you cannot see a screen share on iOS,
and you cannot share your iPhone screen" against build 9.

1. **Voice channels dropped every remote video track.** `VoiceView`/`VoiceModel`
   predate video entirely: the model never passed `onVideoChange` to
   `VoiceClient`, so `emitVideo` classified each arriving track and handed the
   answer to nobody, and the screen had no surface to draw one on. Reproduced
   with a simulator in a voice channel and a real Chrome peer sharing into it —
   the peer showed `connected` and the screen showed a name and nothing else.
   Fixed: the model now wires the callback, files `cameraStreamId` from
   `welcome` / `peer-joined` / `voice-roster`, and the screen grows a share stage
   (letterboxed, tap for fullscreen) with a presenter line and a per-peer badge.
2. **Every WebSocket send was silently dropped ~30s after connecting.** The
   socket's `URLSession` set `timeoutIntervalForResource = 30`, which is a
   ceiling on the whole resource load — and a WebSocket *is* the resource.
   Buffered frames kept arriving, so the app looked online while nothing it sent
   ever left: answering a DM call sat on "Connecting…" forever because
   `join-voice-room` never went out. Fixed by removing the lifetime ceiling and
   by making an unsendable frame reconnect instead of returning quietly. This
   affected messages, calls and voice equally, not just screen sharing.
3. **Sending a screen** is now a ReplayKit broadcast upload extension
   (`gg.pqp.app.broadcast`) bridged to the app over a Unix domain socket in the
   `group.gg.pqp.app` container. See [`docs/IOS.md`](./IOS.md#screen-sharing).

Verified on a simulator against the local server with a real Chrome peer, in both
rooms and both directions; the extension itself needs a physical device.
## Native iOS notifications and invite links (2026-08-08)

APNs shipped as a **second leg of the existing push feature**, not as a parallel system. Every
decision about who gets a notification stays in `sendChannelPush` / `sendCallPush` — mentions,
replies, DMs and rings only, only when the recipient has no live socket anywhere in the cluster,
respecting stored DND and per-channel levels — and `deliverToUsers` now fans out to Web Push *or*
APNs per row. That is the whole integration: one query, one payload, two envelopes. A platform
added later is a branch there, not a pipeline.

**`push_subscriptions` holds both shapes**, discriminated by a new `platform` column and kept
honest by a `CHECK`: a `web` row has an endpoint and keys, an `apns` row has a device token and
none of them. A second table would have meant a second query on every fan-out and two places that
could disagree about the per-user cap (which is now deliberately shared — a phone's token costs
the same round trip as a laptop's endpoint). Uniqueness on `token` is a *partial* index, so
`ON CONFLICT (token) WHERE platform = 'apns'` is required, not optional — omit the predicate and
every insert fails.

**No APNs dependency.** `server/src/services/apns.ts` is an ES256 provider JWT (cached 40
minutes) plus one reused HTTP/2 session. The `web-push` dependency is justified by RFC 8291
payload encryption; APNs has none — the body is plain JSON over TLS — so there is nothing here
this codebase should not hand-roll. Two things in it are easy to get wrong and fail only against
the real gateway: the signature must be raw P1363 rather than DER (`dsaEncoding: "ieee-p1363"`),
and `400 BadDeviceToken` is *also* what the production gateway says about a valid **sandbox**
token — so pruning it is right, and the log line beside the prune is the only thing that points at
a misconfigured `APNS_ENVIRONMENT`.

**VoIP / PushKit is out of scope.** A ring arrives as an ordinary alert push (priority 10,
expiring with the 50s ring, collapsed on the conversation). CallKit would be better and costs a
second push type, a `PKPushRegistry`, and a hard OS rule that every VoIP push reports a call or
the app is killed.

On the phone: permission is asked **once, after a real sign-in reaches `.ready`**, behind an
explainer — the system dialog is one-shot per install and a refusal is permanent, so the timing
*is* the feature. The token is re-sent every launch because iOS rotates it silently. Sign-out
unregisters first, while the call can still authenticate, or a shared phone keeps buzzing with the
previous account's DMs.

**Invite links** reuse the shape the web already copies (`/app/invite/<code>`) — universal links
via `applinks:pqp.gg` and an AASA claiming that path (and, since the song link, a jam song's own), plus `pqp://invite/<code>` for where
universal links do not fire. A pending invite is stashed in `UserDefaults`, not a property:
Clerk sign-in can hand off to a web flow and return through a relaunch, which is exactly the
brand-new-user case the feature exists for. Notification taps and invite links share one parser
(`DeepLink`), which reads the same paths the server emits and the web SPA parses.

Details, env names and the end-to-end device check: [`IOS.md`](./IOS.md).

## Ambient life: character accounts and the five launch communities (2026-08-08)

The spike in `tools/ambient/` is production-ready. Two halves, and the first one is auth work.

**Character accounts** (§02 Option C of `docs/research/ambient-agents.html`) are the production
identity the runner was missing: an ordinary `users` row that a long-lived bearer token can
authenticate as. `character_accounts` holds `user_id`, a unique operator `label`, the SHA-256 of a
256-bit secret, and `revoked_at`. One branch in `verifyAuthHeader`, between the dev bypass and
Clerk, accepts `Bearer character:<token>` — and **only** when `CHARACTER_ACCOUNTS_ENABLED=true`,
which is off by default and checked before the branch touches the database. The token is never
stored and never logged; the lookup is an index probe on the digest followed by a constant-time
compare, so a hand-edited `token_hash` fails closed instead of authenticating whoever the row now
names. Revocation is one UPDATE and takes effect on the next request.

`users.is_character` is a real column, not an inference from the `clerk_id` prefix, and it is what
the guardrails name. A character clears the age gate and the onboarding flag **at creation** —
otherwise its socket closes 4401 and nothing says why — and a fingerprint-guarded block in
`schema.sql` repairs those invariants on boot the same way the email scrub and the search-vector
migration do. Deliberately **not** `is_webhook`: that flag carries the client's "not a member"
badge, a disabled profile popover, and no reactions, presence or typing, which is the opposite of
what a cast member needs. A `CHECK` refuses a row claiming both.

**What a character cannot do**, all enforced on the server so a config mistake cannot switch one
off: send or receive a DM (`dm_privacy = 'nobody'` at creation, plus an actor check in `dms.ts`),
join voice (refused at the `join-voice-room` chokepoint), be friended in either direction (refused
with the *same generic message as a block*, so it is not an oracle — a silent no-op was rejected
because a request pending forever is both worse to use and a louder tell), appear in user search or
handle lookup outside a shared server (`discoverableSql`), delete or export its own account, or
**own a server** — a character joins communities, it never becomes the landlord of one, which is
the last way a leaked token could create a durable public artifact.

**Provisioning is a script against `DATABASE_URL`**, not an API route: an operator endpoint would
put a second, permanent, credential-minting surface in the API to save a `fly ssh console` on an
operation that happens a handful of times ever. `tools/ambient/scripts/provision.mjs` imports the
server's own `characters.js` rather than writing SQL, so there is exactly one implementation of how
an account is minted — the one under test.

**The five communities** are real content in `tools/ambient/personas.yaml`: Resenha FC (futebol),
Maratona (séries e filmes), Fone com Fio (música), Sala de Espera do Ranked (games), Véspera de
Prova (estudos) — 25 personas, five each, with channel structures, topics and pinned welcome posts
created by `scripts/seed-servers.mjs` over the real API and WebSocket.

**The runner** now schedules all five from one process, authenticates from a mounted secrets file,
and screens inbound human messages before planning a reply — hostility, banned topics, advice
requests, off-platform approaches, and *identity probes*, which are answered with silence because a
persona may neither claim to be human nor volunteer being software. The model's own verdict rides in
the same generation call. A per-human hourly cap stops one chatty visitor draining the budget. The
kill switch is checked before **every line**, and `SIGTERM` engages it in-process, so a
`fly secrets set` restart finishes the line being typed and stops rather than publishing half a
conversation.

Runbook, exact first-run commands and the guardrail table: [`ambient-deploy.md`](./ambient-deploy.md).
Owner decision: launch personas ship `disclosure: undisclosed`. §04 of the design doc argues against
that and the argument stands; the flag is one line so the decision stays one line.

## Sectioned server settings + server icon and banner (2026-08-08)

**Server settings is a sectioned dialog now**, the same category-rail-plus-one-pane shape the
account settings modal got (`Dialog size="xl" fill`, a real `role="tablist"` rail, arrow keys, phone
strip above the pane). Five sections for an owner — **Overview** (name, icon, banner, community
listing), **Access** (SSO email domain), **Moderation** (reports queue, message retention),
**Audit log**, **Danger zone** (export, transfer, delete) — and two for an admin (Moderation, Audit
log). Nothing was dropped and nothing invented; there is no Channels, Members or Webhooks section
because all three already have their own surfaces. Every string is in the catalogue with a pt-BR
translation, including the audit-action verb phrases, which were hardcoded English before.

**Servers have an icon and a banner.** Four nullable columns (`icon_key`/`icon_url`,
`banner_key`/`banner_url`) added boot-idempotently, and the whole upload path is the avatar path
with one structural difference: an avatar key contains the claiming account's own id and therefore
authorises itself, while a server key names a server many people belong to — so `requireOwner` gates
the mint, the claim and the delete, and the prefix check only ever proves "this object belongs to
this server". Caps are per kind (5 MiB icon, 8 MiB banner) and applied in the route, since the
shared schema does not know which kind it is parsing. Both are served through unauthenticated 302s
(`GET /api/servers/:id/icon|banner`) exactly as `/api/avatars/:userId` is, and both ride in
`SERVER_COLUMNS` so they reach every server payload and the communities directory card.

In the client: the banner is a ~120px band above the channel list with the name over a scrim, absent
entirely when unset; the icon draws in the rail and the channel-list header (desktop only there —
the 390px drawer has one more control and the icon was what truncated the name). Cropping is
client-side and reuses the avatar machinery — `centerCropRectForAspect` is the square crop
generalised, and `cropImageToRect` is `cropImageToSquare` with two dimensions.
## Depoimentos and community badges on profiles (2026-08-08)

Concept 2 of `docs/research/communities-orkut.html` (§05), the one the doc recommends building
first. A friend writes a short thing about you; it lands in **your** queue, invisible to everyone —
its author after sending very much included — until **you** publish it. Published ones sit on your
profile card newest-accepted first, and you can take any of them down at any time without notice.

**The load-bearing decision is what happens to a refusal, and it is the "Não aceita!" fix.** §02
documents the failure: because Orkut's pending queue was readable by the recipient *indefinitely*,
Brazilians worked out that a depoimento was a private message and wrote confessions into it opening
with "don't accept this" — and the canonical folklore is the recipient publishing one anyway. An
approval queue that **retains** what it refuses is a covert DM channel with a publish button on it.
So two things ship together: **refusing DELETES the row** (no `status`, no graveyard, nothing to
mine or to publish later), and the compose sheet carries a **real DM fork** — "isso vai ser público
no perfil — quer mandar por DM?" — that opens the conversation *carrying what was already typed*.
An escape hatch that makes you retype is one nobody takes.

**Schema** (`depoimentos`): `author_id`, `subject_id`, `body`, `created_at`, `approved_at` nullable,
`UNIQUE (author_id, subject_id)`, `CHECK (author_id <> subject_id)`, both FKs cascading.
`approved_at` **is** the state machine — NULL is pending — so there is no second column to disagree
with it. Writing again replaces the standing row and returns it to pending, which is also how
"editable while pending" is spelled without an edit route. Two triggers, both beside
`friendships_end_on_block()` and for its reasons: a **block** deletes the pair's depoimentos in both
directions, published or not; an **unfriend** withdraws only the **pending** one, because an
approved one is the subject's — they published it, and a falling-out must not silently rewrite
somebody's profile.

**Gates.** Only FRIENDS write (`areFriendsSql` verbatim, and the predicate rides *inside* the
INSERT so an unfriend cannot be raced); only the SUBJECT publishes; characters neither write nor
receive. Every refusal answers one sentence, so the route is not an oracle for who has blocked you.
Budgets: `depoimentoLimiter` (5, refill 0.05/s) plus `DEPOIMENTOS_PER_DAY = 10` counted in Postgres
— a count of ROWS, which bounds *breadth* (ten people a day) and deliberately not depth, since
anything stronger would need a log of depoimentos that no longer exist.

**Routes.** `POST /api/users/:id/depoimentos` · `GET /api/users/:id/depoimentos` (approved only;
**empty list, not 403**, for somebody outside the audience — friends or a shared server, matching
the profile card's own visibility) · `GET /api/me/depoimentos/pending` · `POST
/api/depoimentos/:id/approve` · `DELETE /api/depoimentos/:id` (refuse / take down / withdraw, one
route, silent either way). Realtime rides the existing content-free friend frame with a new kind,
`depoimento` — sent to the subject on a write and to the author on a publish, and **never** on a
refusal, which would hand the author the one fact the deletion exists to withhold.

**Community badges.** `server_members.show_on_profile` (default TRUE), `GET
/api/users/:id/communities` and `PATCH /api/servers/:id/profile-visibility` — the member's own
switch, deliberately not the owner's server PATCH. Only `is_community AND NOT
is_community_suspended` memberships are ever chipped, so a private server can never leak through a
profile and the operator's kill switch reaches every card at once. Capped at six with a "+N".

**UI.** The profile popover grew both sections (hidden entirely when empty — §05's
"auge ou ostracismo" note: never render a zero, and no count anywhere but the subject's own queue).
The queue lives in the friends view's Pending tab and shares the friends store, so one badge on the
front door counts both errands. Publishing is two taps over a preview of the exact text. pt-BR is
the source language for this feature's copy; English follows it.

## The public pages: `/@handle` redesigned, and `/c/<slug>` (2026-08-08)

The two surfaces this product serves to people with **no account**, treated as pages rather than as
cards. The brief was "profile pages need to look rad — think MySpace, Orkut, Twitter" plus a new
address for discovery.

**`/@rafa` is now a page, not a card.** Full-bleed hero (an uploaded banner, or a gradient generated
from the *handle's* hue — seeded from the handle rather than the display name so a rename does not
recolour a page already in screenshots), a large overlapping avatar, the name at headline size, a
quiet "no pqp desde julho de 2026", one CTA, then the two things that make somebody that person: the
**community badges as a proud grid** under the sentence "membro de 5 comunidades", and the
**depoimentos rendered** — the words, not a count.

**Why rendering depoimentos publicly is safe**, having previously been a deliberate refusal: a
depoimento is the one feature here whose mechanic is an act of approval. The author wrote it *for a
profile*; the subject published it from a preview that said exactly where it would go. Two people
consented to this page. What still does not travel is the author's id or tag — a name, a picture,
and a handle only if they claimed one, because a depoimento must never become a way to enumerate the
people who know somebody. Pending ones are, of course, still invisible to everyone but the subject.

**New columns.** `users.banner_key` / `banner_url` (the avatar machinery, self-scoped key, its own
`banners/<id>/` prefix so the 5 MiB avatar cap cannot be spent through the 8 MiB banner signature),
uploadable in Settings → Profile above the avatar. `servers.community_slug`, **unique among LISTED
communities** (partial on `is_community`, so unlisting frees the address rather than squatting it),
derived from the name on opt-in by `slugifyCommunityName` (accent-folding, hyphenating, capped at
40). A collision **refuses the listing** with a 409 and a field to pick another; a name that cannot
fold into a slug refuses with 422. Nothing is ever auto-suffixed — `valorant-2` is a URL nobody
chose and nobody would share. Existing listings get a one-shot backfill in schema.sql; collisions
there are left NULL (the card simply has no share button) rather than suffixed.

**`/c/<slug>` is a poster, not a window.** Name, address, tagline, about,
official-link chips, one featured YouTube/Twitch/image, category pill, member
count as a footnote, the two pictures, a month, and one button. **No member
list** — who is in a room is a fact about those people — no messages, no Baú
posts, no channels, no owner, and **no id field**: the join intent travels as a
slug and is resolved behind auth. Uploaded pictures are still served at
`/api/servers/<id>/{icon,banner,featured}`, so those URLs name the server. The
in-app Overview is the same identity in a compact header, then the Baú feed on
one scroll. Staff with Manage Server edit that header in place (cover, icon,
tagline, about, official links). With no cover uploaded, Overview and `/c/`
paint a tiled pqp.gg mosaic over the hashed hue wash rather than a flat
gradient. Communities land there even if Baú is still off. Suspended, unlisted,
unknown and "communities are off on this deployment" are one byte-identical 404.

**The intent flow**, reusing `?add=<handle>`'s machinery exactly: the CTA is `/app?join=<slug>` for
somebody signed in, and for somebody signed out the slug is stashed in `localStorage` *before* Clerk
takes over (a modal is a navigation the component does not survive) with the same URL as
`forceRedirectUrl`. At `bootstrapReady` — after the account exists and after the 18+ gate — the app
resolves the slug through `GET /api/communities/by-slug/:slug` and posts the **ordinary** join.
There is deliberately no join-by-slug route: a second door into the same room is a second door to
remember to lock.

**Edge SEO.** `client/src/lib/community-meta.ts` is the `/c/` half of the Pages middleware, a
separate head builder rather than a parameterised one because the cards genuinely differ — a profile
image is a square avatar and gets `summary`, a community banner is 3:1 and gets
`summary_large_image`. The directory card in-app grew a share button that copies `pqp.gg/c/<slug>`.

**Tokens.** `--hero-tint-near` / `--hero-tint-far`, `--hero-mosaic-tile` /
`--hero-mosaic-mark`, `--scrim-hero`, `--shadow-hero-avatar`,
`--shadow-testimonial`, `--glow-accent-soft`, with light-mode overrides. Every colour literal stays
in the token layer; `client/src/lib/hero-tint.ts` emits custom properties and a gradient and never
names a colour, which is what keeps `BENCH_MAX_LEAKS=0` at zero.

## Game connections: Steam, Battle.net, Twitch (2026-08-23)

Discord-style Connections, not a second login. Clerk stays how people sign in. Full setup:
[`CONNECTIONS.md`](./CONNECTIONS.md). Decision: [`DECISIONS.md`](./DECISIONS.md).

- **Off per provider** until that provider's credentials are set. `GET /api/connections/config`
  is the same contract as GIFs and attachments.
- **The SPA keeps the session.** Connect → provider → `/app/connections/callback/:provider` →
  POST the query string with the existing Bearer token. Access tokens are discarded after the
  identity snapshot. Refreshing a nick is Connect again.
- **Visibility** defaults to `shared` (in-app profile card). `public` is opt-in on `pqp.gg/@handle`.
  `hidden` is Settings only. One Steam (or Battle.net, or Twitch) per pqp user, and the reverse.
- **In-app card audience** matches approved depoimentos: self, friends, or a shared server, and
  never a blocked pair. A stranger gets `[]`, not 403. The public page still filters to `public`.
- **Unconfigured providers** show as coming soon in Settings, with no Connect button.
- **Reconnect** of the same provider account keeps visibility. A different account on that slot
  resets it to `shared`. Steam OpenID `openid.signed` must include `claimed_id`.
- **Callback errors** are stashed in `sessionStorage` (`pqp.connection.error`) and shown on
  Settings → Connections after the overlay returns.
- **Characters cannot connect.** Included in `GET /api/me/export` (with `avatarUrl`). iOS Settings
  UI is not built. Electron only allows Steam OpenID and Battle.net login paths in-window.

## Verification status

| Checked | How |
|---|---|
| Public profile + `/c/<slug>`: payload key sets, month truncation, pending depoimentos never rendered, author identity withheld, the six-plus-remainder cap, banner reaching `/api/me` but not `publicUserSchema`, slug derivation / collision / reserved / unlisting-frees-the-address, the audit entry for a slug nobody typed, suspended-equals-unknown, cacheability, and the by-slug lookup 404ing for a banned viewer | 58 tests in `server/src/services/communities.test.ts`, 32 in `server/src/api/profiles.test.ts`, 39 in `server/src/api/avatars.test.ts`, all against real Postgres and the real router; plus 30 contract tests in `packages/shared` |
| The public pages in a real browser, signed out | 8 Playwright specs (`client/e2e/public-pages.spec.ts`): depoimentos rendered to a fresh context with no storage/cookie/token; a pending one absent from the same page; the badge grid and the tenure line; `/c/<slug>` rendering with no session and deriving its address; the join CTA carrying the intent through to an actual membership; a collision refused and the retry accepted; a pulled listing 404ing byte-identically to an unknown slug. Screenshots at `/tmp/rad-{profile,community}-{1440,390}.png` |
| The `/c/` edge SEO | 24 unit tests (`client/src/lib/community-meta.test.ts`) against the real `index.html`, including the `summary_large_image`-only-with-a-banner rule, escaping, and the JSON-LD that must not imply a member list |
| **The public pages against a hosted deploy** | **Not verified** — the Pages middleware's `/c/*` branch has only been exercised as its pure half; no wrangler runtime has run it, exactly as was true of the `/@` branch when it shipped |
| **A user banner against R2** | **Not verified** — same gap as attachments and server images; signing is exercised on MinIO only |
| Authorization matrix | 24 integration tests against real Postgres (`server/src/api/api.test.ts`) |
| DM access + blocking lifecycle | 25 conversation tests + 20 route tests; the two critical guards are mutation-checked (revert the fix, exactly those tests fail) |
| DMs in a browser | Home view, `/app/dm/:id` routing, opening a 1:1, sending, and switching Home ↔ server both ways — no console errors. Group DMs and two simultaneous clients were not driven |
| Reconnect, optimistic send, chat reducers | 30 client unit tests |
| Send, multi-line, markdown + mentions, reconnect after restart, dialogs | Driven in a browser |
| SigV4 signing + presigned round trip, signed `Content-Length` | 19 tests against a real MinIO (`server/src/lib/s3.test.ts`, opt in with `S3_TEST_*`) |
| **Attachments against R2** | **Not verified** — signing is exercised on MinIO only; the CORS policy and the signed length are unconfirmed on Cloudflare's edge |
| **Voice (mesh, deafen, per-peer volume)** | **Not verified** — no microphone was available |
| iOS screen share, receiving | Simulator + a real Chrome peer sharing, in a voice channel and in a DM call: both drew live frames |
| iOS screen share, sending (wire) | Chrome peer saw `a=msid:pqp-screen-…`, roster `sharingScreen: true`, and decoded 640×360 H.264 frames |
| **iOS screen share, the extension itself** | **Not verified** — ReplayKit broadcast has no simulator equivalent; the extension, the App Group socket and the rotation mapping are device-only |
| **iOS screen share into a LiveKit room** | **Not verified**. The publish path builds and its ladder is unit-tested (`ScreenSharePlanTests`), but no phone has published a share into an SFU room |
| Image scanning: fail-closed paths | 36 provider tests (unreachable, timeout, 401, HTML body, unparseable scores, missing verdict) + 13 DB tests for quarantine, reports and the sweepers |
| **Image scanning against a real provider** | **Not verified** — every provider call in the suite is a stubbed `fetch`. No live OpenAI / Sightengine / Worker round trip has been made |
| APNs JWT, headers, token pruning, disabled-when-unconfigured | 16 tests in `server/src/services/apns.test.ts` (the JWT is cryptographically *verified*, not shaped) + 18 in `push.test.ts` against a real database |
| Deep-link parsing and pending-invite ordering | 29 iOS unit tests (`DeepLinkTests`, `PushNotificationTests`) |
| **A real APNs push on a real device** | **Not verified** — simulators cannot receive APNs and no signed device build was made. The whole transport is exercised against a faked HTTP/2 layer. Runbook: the "Checking a real push end to end" section of `IOS.md` |
| Character accounts: gate off/on, unknown token, tampered hash, revoke/rotate, age-gate bypass, discovery, DM/friend/voice refusals | 16 tests against real Postgres and the real router (`server/src/services/characters.test.ts`) |
| Ambient runner: multi-community config, inbound screen, identity seam, kill switch | 29 tests added to `tools/ambient` (114 total, no network, no key) |
| Ambient end to end, locally | 5 characters provisioned, Resenha FC seeded (5 channels + pinned welcome), 3 scenes posted over the real WS as character accounts, read back through the API; reply-to-human answered by name; identity-probe / hostile / banned-topic / per-human-cap all declined with a logged reason; `SIGTERM` halted a scene at `posted=2 remaining=2` |
| **A live Claude generation** | **Not verified** — no `ANTHROPIC_API_KEY` was available in the environment, so every run above was `--canned`. The live path differs only in where the transcript string comes from (`generate.js`), but it has not been exercised since the spike |
| **Ambient against a deploy** | **Not verified** — character accounts have never authenticated against a hosted API, and no Fly app exists yet |
| Server icon/banner: auth, owner gate, per-kind caps, claim HEAD, cross-server and cross-kind key theft, payload + directory presence, orphan cleanup, the unauthenticated image route | 38 tests against real Postgres and the real router (`server/src/api/server-images.test.ts`) |
| Server icon/banner in a browser, against MinIO | 6 Playwright specs (`client/e2e/server-identity.spec.ts`) — real crop, real direct-to-storage PUT, real claim, picture appearing in the column, on the card, and at 390px. Skips itself when the API under test has no `S3_*`; `playwright.config.ts` passes them through |
| Sectioned server settings: every section reachable, arrow keys, a setting that persists across close/reopen, Esc, 1440 and 390 layouts | 7 Playwright specs (`client/e2e/server-settings-sections.spec.ts`) |
| **Server icon/banner against R2** | **Not verified** — same gap as attachments; signing is exercised on MinIO only |
| **Universal links** | **Not verified** — Apple's CDN must fetch `/.well-known/apple-app-site-association` from `pqp.gg` first, so this cannot work until the web deploy lands. `pqp://invite/<code>` is testable now |
| Depoimentos: friend gate, half-a-handshake, approve/refuse-deletes, replace-returns-to-pending, character exclusion, block both ways, unfriend withdraws only the pending one, audience, ordering, and the badge opt-out / suspended-community / ban / cap cases | 34 tests against real Postgres and the real router (`server/src/services/depoimentos.test.ts`), plus 16 contract tests in `packages/shared` and 14 client model tests |
| Depoimentos in two real browsers | 3 Playwright specs (`client/e2e/depoimentos.spec.ts`): A writes from B's card → B's front door badges with no reload → B publishes from the two-tap preview → it renders on B's profile for A; the DM fork opens the conversation carrying the typed text *and writes no depoimento*; the community chip appears and the per-membership opt-out hides it. Screenshots at `/tmp/depo-*.png` |
| **Depoimentos on iOS** | **Not verified** — `UserProfileSheet.swift` has no parity for either section yet |
| Game connections: origin allowlist, uniqueness, visibility, Steam OpenID checks, config-off-until-env, public page key set and public-only filter | Unit + API tests in `packages/shared`, `server/src/services/connections*.test.ts`, `server/src/api/connections.test.ts`, `server/src/api/profiles.test.ts` |
| **Game connections against live Steam / Battle.net / Twitch apps** | **Not verified** — needs operator keys on Fly and a real hop from Settings |

## Suggested next work (priority)

1. **Exercise voice with a real mic** — mesh join, deafen, per-peer volume, and the persistent
   voice bar all changed and none were run against real hardware.
2. **Verify LiveKit end-to-end** — `docker compose --profile livekit up -d`, set `LIVEKIT_*`, join from two clients. Token minting is verified; the browser join/publish path is not.
3. **Confirm the signed `Content-Length` against a real R2 bucket** — PUT a body longer than the
   one that was minted and check it is refused. It holds on MinIO; Cloudflare's edge may re-frame
   the request, and if it does the mint-time size cap is decoration and only the claim-time HEAD
   is real. Ten minutes with a scratch bucket settles it.
4. **Close the CSAM gap — the highest-consequence item on this list.** Partly done as of
   **24 Aug 2026**, and the remaining part is not what it looks like.

   Done: `CONTENT_SCAN_PROVIDER` **is set** on the production API, so claim-time classifier
   scanning is live and fail-closed. The **illegal content risk assessment** is written
   ([`RISK_ASSESSMENT.md`](./RISK_ASSESSMENT.md)). **Cloudflare's CSAM Scanning Tool is
   enabled** on the `pqp.gg` zone.

   Still open, and this is the trap: **the Cloudflare tool cannot see the attachments.** It
   scans what Cloudflare serves for the zone, and `S3_PUBLIC_BASE_URL` is unset, so
   `presignGet` hands out bucket-endpoint URLs that never traverse `pqp.gg`
   (`server/src/lib/s3.ts:242`). Separately, the OpenAI provider's `sexual/minors` category is
   text-only and scores zero on image input, so the classifier gives **no CSAM coverage** either.
   **Upload-path CSAM detection is therefore still absent.** The cheap fix is to point
   `S3_PUBLIC_BASE_URL` at a Cloudflare-proxied custom domain on the bucket; the real fix is
   **IWF Image Intercept** (free under 1M checks/month, the only one that hash-matches on the
   upload path). Also still outstanding: register on the **NCA CSEA-IRP** (OSA 2023 s.66, live
   7 Apr 2026, no size threshold). Full detail, costs and the runbook:
   [`CONTENT_SAFETY.md`](./CONTENT_SAFETY.md).
5. **Set `CORS_ALLOWED_ORIGINS` on Railway** to the Pages origin (and pqp.gg when it exists).
6. **pqp.gg is unregistered** — canonical/OG tags in `client/index.html` and `SITE_URL` in `seo.tsx` point at a domain nobody owns, so shared links render a broken preview. Buy the domain or repoint the metadata.
7. **Electron app icon** — no `electron/build` icons; packaged apps use the default Electron icon.
8. Move rate limiting + presence to Redis before running more than one API instance.
9. Cloudflare Realtime SFU adapter (optional — LiveKit covers the need)
10. Clerk Billing (Plus/Pro) when ready
