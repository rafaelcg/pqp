<div align="center">

# pqp

**Voice, chat and screen sharing for your people. Make a server, share the link. That's it.**

[![CI](https://github.com/rafaelcg/pqp/actions/workflows/ci.yml/badge.svg)](https://github.com/rafaelcg/pqp/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/rafaelcg/pqp)](https://github.com/rafaelcg/pqp/releases/latest)
[![Sponsor](https://img.shields.io/badge/GitHub-Sponsor-ea4aaa?logo=githubsponsors&logoColor=white)](https://github.com/sponsors/rafaelcg)

[**pqp.gg**](https://pqp.gg) · [Download for desktop](https://github.com/rafaelcg/pqp/releases/latest) · [Architecture](./ARCHITECTURE.md) · [Deploy your own](./docs/DEPLOY.md) · [Support the project](https://pqp.gg/apoie)

</div>

---

Open-source, Discord-like, and small enough to actually read. Use the hosted
service at [pqp.gg](https://pqp.gg) or self-host an independent copy: your own
URL, your own database, your own rules.

**Model:** servers (invite links) → public/private channels → text, voice,
watch party, forum or jam channels.
Roles are permission bits behind a seeded staff ladder (owner, admin, manager,
moderator, VIP, `@everyone`) plus whatever a server invents, with per-channel
overwrites. Usernames are `name#1234`; a claimed `@handle` is a public page.

## What it does

|  |  |
|---|---|
| **Voice channels** | The server picks the media path per room, at the first join: peer-to-peer for DM calls and small servers, a LiveKit SFU for communities and servers of ten or more, so a crowded room is not capped at a handful. A small server's room also moves to the SFU when it reaches four people or needs a fourth camera or a third share. SFU boxes run in São Paulo, Miami and London. Push-to-talk, per-peer volume, device pickers. |
| **Screen sharing** | With the machine's audio where the platform allows it. Two presenters at once peer-to-peer, no headcount cap on the SFU. Send from a browser, the desktop app or iOS (Android in peer-to-peer rooms); watch from any client, phones included. |
| **Watch parties** | A channel type: a host shares a screen and the audience watches an HLS stream, with chat, a presenter camera and replay of the recordings the host chooses to keep. Off until the server is configured for it and the channel's server is switched on ([docs/WATCH_PARTY.md](./docs/WATCH_PARTY.md)). |
| **Chat** | Markdown, replies, threads, reactions, pins, edits, forwarding, typing, unread and mention badges. Link previews, GIF picker, voice messages with optional transcription. Incoming webhooks (Discord-shaped payloads) and outgoing webhooks after a human message ([docs](./docs/OUTGOING_WEBHOOKS.md)). |
| **Communities** | A public directory of joinable servers, `pqp.gg/c/<slug>` pages and `pqp.gg/@handle` profiles, plus Baú, a durable media feed for a community. Off unless `COMMUNITIES_ENABLED` is set ([docs/CONTENT_SAFETY.md](./docs/CONTENT_SAFETY.md) says why). |
| **Extras in calls and channels** | A shared music queue in calls ([docs/MUSIC.md](./docs/MUSIC.md)). A soundboard, forum channels and stories ship behind runtime flags that are off until switched on ([docs/FEATURE_FLAGS.md](./docs/FEATURE_FLAGS.md)). |
| **Jam** | Songs recorded in parts and mixed on the client. The public site at [jam.pqp.gg](https://jam.pqp.gg) is open: anyone can start a song, record a part and send a link. Jam channels inside a server are in beta and switched on server by server ([docs/JAM.md](./docs/JAM.md)). |
| **Search** | Full-text across the server, stemmed for Portuguese *and* English, accent-insensitive. |
| **DMs and groups** | Direct messages and group DMs up to 10, found by handle. |
| **Attachments** | Images inline, video/audio as tap-to-play (nothing downloads until pressed). Direct-to-storage uploads; the API never touches the bytes. |
| **Presence and status** | Online / idle / do-not-disturb / invisible, with shape-differentiated dots. |
| **Moderation** | Timeouts, kick, ban (with voice ejection), delete, pin, in-app reporting with an evidence trail, per-server audit log. |
| **Safety** | 18+ age gate, image scanning hooks, LGPD self-serve export and deletion. |
| **Three languages** | pt-BR, English and Spanish (Latin America) in the app, with a missing key failing CI. Terms and privacy are pt-BR and English only. |
| **Apps** | Web and PWA, native iOS and Android, and a desktop app for macOS, Windows and Linux (see below). |

## Quick start (development)

Prereqs: Node 24 (what CI and the Docker image run), pnpm 10, Docker (for Postgres).

```bash
pnpm install
cp .env.example .env
cp .env.example client/.env

docker compose up -d postgres
pnpm dev
# client http://localhost:5173 · api http://localhost:3001 · ws /ws
```

**No Clerk account?** Set `DEV_AUTH_BYPASS=true` in `.env` and
`VITE_DEV_AUTH_BYPASS=true` in `client/.env`, restart, and you're signed in as
a local dev user, in a seeded Sandbox server. The bypass refuses to run when
`NODE_ENV=production`. For a second account in the same browser profile, set
`localStorage["pqp:dev-user-suffix"]` to any `[a-z0-9_-]{1,32}` word and reload.

With Clerk: `pnpm clerk:login && pnpm clerk:init && pnpm clerk:env`, see
[docs/CLERK_SETUP.md](./docs/CLERK_SETUP.md).

## Configuration

Everything lives in [.env.example](./.env.example), documented inline. The ones
that matter:

| Variable | What it does |
|---|---|
| `DATABASE_URL` | Postgres. `initDb()` applies the schema on boot, idempotently. |
| `CLERK_SECRET_KEY` / `VITE_CLERK_PUBLISHABLE_KEY` | Auth. |
| `CORS_ALLOWED_ORIGINS` | Required on any public deploy; empty falls open to `*` for local dev. |
| `TRUST_PROXY` | Set behind a proxy you control (Caddy, Cloudflare, Fly), or every client shares one rate-limit bucket. |
| `TURN_URL` / `TURN_USERNAME` / `TURN_CREDENTIAL` | Voice across NATs. Served via `/api/ice-servers`. |
| `LIVEKIT_URL` / `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET` | Turns on the SFU; the server advertises it, no client rebuild. `LIVEKIT_REGIONS` adds boxes in other regions. |
| `S3_*` | R2/MinIO attachments. Off entirely when unset. |
| `CONTENT_SCAN_PROVIDER` / `OPENAI_API_KEY` | Image safety scanning at claim time. |
| `CLUSTER_BUS=postgres` | Fans chat out over LISTEN/NOTIFY for multi-instance. Off = a single process. pqp.gg runs it on. |
| `VOICE_REGISTRY=postgres` | Puts the voice peer map and transport pins in Postgres so rosters survive a second instance. Off by default, on at pqp.gg; see [docs/plans/MULTI_INSTANCE_VOICE.md](./docs/plans/MULTI_INSTANCE_VOICE.md). |
| Runtime flags | Many features are switched live per server or globally, with no restart. The environment variable is only the default ([docs/FEATURE_FLAGS.md](./docs/FEATURE_FLAGS.md)). |

## Voice backends

The server chooses per room, on the first join, and pins the choice (a small
server's room can be moved up to the SFU mid-call, never the other way) for the
room's lifetime (`server/src/voice/transport-policy.ts`). No client rebuild
switches it, and there are no silent mesh/SFU splits: a client that cannot use
the room's transport is refused rather than left out of the call.

| Mode | When it is used | Capacity | Notes |
|---|---|---|---|
| Mesh | DM calls (always), and servers under ten members. Everything, on a deployment with no `LIVEKIT_*` | `MESH_VOICE_LIMIT`, 8 per channel | P2P; media never touches the server. TURN only across strict NATs. |
| LiveKit SFU | Listed communities of any size, servers of ten or more, watch parties, and a small server's room once it reaches four people or hits a mesh camera or share cap | Big rooms, and live on pqp.gg | Implemented and verified end to end. Regional boxes via `LIVEKIT_REGIONS`. |
| Cloudflare Realtime | never | n/a | Still a stub; falls back to mesh. |

## Self-host

```bash
cp .env.example .env          # set the Clerk keys and TURN; compose sets DATABASE_URL itself
cp .env.example client/.env   # the client's Clerk key is baked in at build time
docker compose up -d          # postgres + api + ws + built client on :3001
```

Or deploy the API to [Fly.io](./docs/deploy-fly.md) / [Railway](./docs/deploy-railway.md)
and the static client to Cloudflare Pages ([docs/DEPLOY.md](./docs/DEPLOY.md)).
pqp.gg itself runs the API as two containers behind Caddy on one VPS in São Paulo
([docs/deploy-vultr.md](./docs/deploy-vultr.md)).
A self-host is an independent copy: own URL, data, and Clerk instance, not
linked to pqp.gg.

## Desktop and mobile

- **Desktop:** [latest release](https://github.com/rafaelcg/pqp/releases/latest)
  (macOS, Windows and Linux: `.deb`, AppImage, Flatpak). macOS is signed and
  notarized with auto-update; the Windows build is unsigned (SmartScreen will
  warn). See [docs/DESKTOP.md](./docs/DESKTOP.md).
- **Mobile:** native clients in [`ios/`](./ios) (SwiftUI, TestFlight beta at
  [pqp.gg/beta](https://pqp.gg/beta); not on the App Store yet) and
  [`android/`](./android) (Kotlin and Compose, on
  [Google Play](https://play.google.com/store/apps/details?id=gg.pqp.app); the
  APK is still at [pqp.gg/android](https://pqp.gg/android)). The PWA still
  installs from any browser ([docs/PWA.md](./docs/PWA.md)).

## API

REST under `/api/*` (Bearer auth, rate-limited per identity) and a WebSocket at
`/ws` (`{type:"auth",token}` first, then chat, presence and voice signalling).
The full route list lives in [`server/src/api/index.ts`](./server/src/api/index.ts);
the wire contracts are the Zod schemas in [`packages/shared/`](./packages/shared/src).

## Scripts

| Command | Description |
|---|---|
| `pnpm dev` | Client + server |
| `pnpm test` | Every package's suite. DB-backed tests need Postgres and truncate tables: set `TEST_DATABASE_URL` to a scratch database (`pqp_test`), never to `DATABASE_URL` |
| `pnpm typecheck` / `pnpm lint` | The obvious |
| `pnpm load:chat` | Chat throughput harness against a built server |
| `pnpm soak:voice` | Voice connection soak |
| `pnpm electron:dev` / `electron:dist` | Desktop shell against Vite / packaged build |

## Known limitations

- **A deployment with no `LIVEKIT_*` tops out at 8 per voice channel**, because
  every room is then peer-to-peer. Cloudflare Realtime remains a stub.
- **Single instance unless you opt in.** `CLUSTER_BUS=postgres` and
  `VOICE_REGISTRY=postgres` let two or more API instances share chat and voice
  (pqp.gg runs two). Rate limits stay per-instance either way.
- **Android sends no camera**, and cannot send a screen share into an SFU
  room. It receives both. Push goes through FCM
  (`server/src/services/fcm.ts`), which needs a Firebase service account.
- **The phones edit no AutoMod rules.** The server enforces them everywhere and
  the phones show a refusal; the rules are edited on the web. See
  [docs/DISCORD_GAPS.md](./docs/DISCORD_GAPS.md) for the census of gaps against
  Discord and [docs/PARITY.md](./docs/PARITY.md) for the client-by-client matrix
  (written in September 2026, so check a row against the code before relying on it).

## Trust & safety

18+ only, self-declared at first use. In-app reporting routes DM reports to
instance moderators, never server admins. The illegal-content risk assessment,
content-safety runbook and moderation posture live in
[docs/RISK_ASSESSMENT.md](./docs/RISK_ASSESSMENT.md) and
[docs/CONTENT_SAFETY.md](./docs/CONTENT_SAFETY.md). Terms and privacy are
bilingual at [pqp.gg/terms](https://pqp.gg/terms) and
[pqp.gg/privacy](https://pqp.gg/privacy).

## Apoie o projeto / Support the project

pqp.gg is built by two brothers and the hosting comes out of our pockets. If it is
useful to you and you want to help with that bill, there is
[GitHub Sponsors](https://github.com/sponsors/rafaelcg) and, for Pix,
[pqp.gg/apoie](https://pqp.gg/apoie). A donation is a gift toward hosting costs:
it unlocks nothing, there are no tiers and no perks, and self-hosting stays free
with every feature.

## Contributing

Bug reports, questions and patches are all welcome, in English or Portuguese.
Start with [`CONTRIBUTING.md`](./CONTRIBUTING.md) ([em português](./CONTRIBUTING.pt-BR.md)):
it covers setup, the handful
of things in this repo that will otherwise waste an hour of your time, and what
the AGPL means for you if pqp ever charges money.

## License

Copyright (C) 2026 [rafaelcg](https://github.com/rafaelcg).

This project is licensed under the [GNU Affero General Public License v3.0](./LICENSE)
(`AGPL-3.0-only`). Anyone who modifies the software and runs it as a network
service must make the corresponding source available to users of that service.
