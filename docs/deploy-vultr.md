# Vultr deployment (API + WebSocket)

Runbook for the pqp API and WebSocket server on a single **Vultr** box in
São Paulo, which is production. The API moved here from **Fly.io** on
2026-09-17 (decision and cost arithmetic:
[`docs/plans/WATCH_PARTY_POSTMORTEM_2026-09-12.md`](./plans/WATCH_PARTY_POSTMORTEM_2026-09-12.md)
section E, written after the 2026-09-12 watch party). The Fly rollback apps
`pqp-api` and `pqp-worker`, and the Fly deploy workflow and config
(`deploy-api-fly.yml`, `fly.toml`, `fly.worker.toml`), were **removed on
2026-10-22**. Sections 0 to 6 below are the migration as it happened and double
as the record for rebuilding the box from nothing; **section 7 is the rollback
plan that exists today**. A self-host that wants Fly still has
[`docs/deploy-fly.md`](./deploy-fly.md) and the staging config
`fly.staging.toml`.

The SPA lives on Cloudflare Pages; this box serves `/api/*`, `/health`,
`/ready`, `/status.json` and the `/ws` upgrade, behind Caddy, behind
Cloudflare.

Files this runbook drives: [`tools/api-host/`](../tools/api-host/)
(`cloud-init.yaml`, `provision.sh`, `compose.yaml`, `Caddyfile`,
`config.alloy`) and
[`.github/workflows/deploy-api-vultr.yml`](../.github/workflows/deploy-api-vultr.yml).
The provisioning pattern (idempotent installer, ufw, Alloy for Grafana Cloud,
Docker from Docker's own apt repo) copies
[`tools/sfu/README.md`](../tools/sfu/README.md) and
[`tools/sfu-monitoring/`](../tools/sfu-monitoring/), which already do this for
the self-hosted LiveKit box — read those first if anything below is unclear
about *why* a step exists rather than *what* it does.

**Order, per the postmortem plan: database first, run one party on it, API
second.** This document only covers the API half. The Postgres half (Vultr
Managed PostgreSQL vs. a self-hosted box) is decided in
`docs/DB_RUNBOOK.md` / the postmortem doc; either way this box's `.env` just
needs a `DATABASE_URL` that resolves, which section "Secrets" below covers.

---

## 0. Prerequisites

- A Vultr account, org access, and the box sized per the postmortem's table:
  **High Performance AMD `vhp-4c-8gb-amd`** (4 vCPU / 8 GB), Ubuntu 24.04,
  region São Paulo.
- `ssh`, `scp` locally.
- `gh` authenticated against `rafaelcg/pqp`, for secrets and workflow steps.
- The API's secret values (on a live box they are in `/opt/pqp/.env` and
  `/opt/pqp/worker.env`; for a rebuild, pull them from wherever they are
  actually kept). Fly never showed secret values back, and the Fly copy no
  longer exists.
- Cloudflare dashboard access for the `api` DNS record and, if using Mode A
  in `tools/api-host/Caddyfile`, an Origin CA certificate.

Nothing below bills anything until you create the instance in step 1.

---

## 1. Create the box

Vultr dashboard (or `vultr-cli`): Cloud Compute, **High Performance**, AMD,
`vhp-4c-8gb-amd`, region **São Paulo (bjs? — pick the São Paulo location
code shown at creation, matching the SFU box's region)**, image **Ubuntu
24.04 LTS**, attach your SSH key (this lands on the human account, `pqp` —
see "Two accounts" below), and paste
[`tools/api-host/cloud-init.yaml`](../tools/api-host/cloud-init.yaml) into
**User Data** after replacing `__PQP_DEPLOY_PUBLIC_KEY__` with the *public*
half of a **dedicated deploy key** (generate one just for this:
`ssh-keygen -t ed25519 -f deploy_vultr_api -C pqp-api-deploy`; the private
half becomes the GitHub secret `VULTR_API_SSH_KEY` in step 4, never your own
key) and `__SSH_ALLOWLIST_CIDRS__` with a space-separated list of admin
CIDRs (e.g. your home IP `/32` and any office egress range). Do not open 22
to the world — this box holds `DATABASE_URL` and `CLERK_SECRET_KEY`, unlike
the disposable SFU box, which is why `tools/sfu`'s "22 open to everyone, key
auth only" call does not carry over here.

**Two accounts, two threat models.** `pqp` is for a human, with a human's
own key (docker group, broad-ish scoped sudo, for troubleshooting — see
"Check what is running" below). `pqp-deploy` is what
`VULTR_API_SSH_KEY` actually authenticates to, and it is deliberately
powerless: no docker group, no broad sudo, only a sudoers rule for one
fixed, root-owned script (`/usr/local/bin/pqp-deploy <image-tag>`,
[`tools/api-host/pqp-deploy.sh`](../tools/api-host/pqp-deploy.sh)) that
pulls fixed images and reloads Caddy from fixed files under `/opt/pqp`. A
fully leaked `VULTR_API_SSH_KEY` cannot start an arbitrary container,
mount `/`, or read `/opt/pqp/.env` — the Docker socket a docker-group
account has is root-equivalent, which is exactly what a CI secret must
never be handed.

One more secret closes the loop on that: `pqp-deploy` can still stage
*any* `compose.yaml`/`Caddyfile` it wants in its own home directory (that
is exactly what an attacker holding `VULTR_API_SSH_KEY` could do), but the
root script only installs a staged file when it comes with a checksum
manifest signed using `VULTR_CONFIG_HMAC_KEY` — a second secret that
never touches the SSH connection or the `pqp-deploy` account, only the
GitHub Actions runner (which signs) and `/etc/pqp/deploy-hmac.key` on the
box (which verifies). A key leak on its own can no longer make the root
script apply arbitrary Compose configuration.

**80/443 are not open to the world.** `api.pqp.gg` is proxied (orange
cloud) behind Cloudflare — see "Cutover" below — so cloud-init and
`provision.sh` both restrict 80/443 to Cloudflare's own published IP
ranges (fetched live at boot, refreshed on every `provision.sh` re-run) and
leave everyone else's traffic dropped by `ufw`. If you point DNS straight
at this box instead (no Cloudflare in front), those ranges will refuse
your own real traffic too — open the ports yourself in that case
(`ufw allow 80/tcp`, `ufw allow 443/tcp`) and use Caddyfile Mode B.

Wait for the instance, then confirm cloud-init finished:

```bash
ssh pqp@<new-ip> 'cloud-init status --wait'
```

## 2. Provision

```bash
ssh pqp@<new-ip> 'mkdir -p /tmp/pqp-provision'
scp -r tools/api-host pqp@<new-ip>:/tmp/pqp-provision/
ssh pqp@<new-ip> 'sudo SSH_ALLOWLIST_CIDRS="<your CIDRs>" \
    PQP_DEPLOY_PUBLIC_KEY="$(cat deploy_vultr_api.pub)" \
    VULTR_CONFIG_HMAC_KEY=<same value as the GitHub secret, see step 4> \
    GHCR_USER=<gh username> GHCR_TOKEN=<PAT scoped to read:packages only> \
    GC_PROM_USER=<grafana cloud prom user> GC_PROM_TOKEN=<metrics:write token> \
    LOKI_URL=<grafanacloud loki push url> LOKI_USERNAME=<loki user> LOKI_PASSWORD=<logs:write token> \
    bash /tmp/pqp-provision/api-host/provision.sh'
```

`scp` needs `/tmp/pqp-provision` to already exist first, hence the
`mkdir -p` before it.

`PQP_DEPLOY_PUBLIC_KEY` here is the same public key you already pasted into
`cloud-init.yaml`'s `__PQP_DEPLOY_PUBLIC_KEY__` placeholder in step 1 (now
provisioned onto `pqp-deploy`, not `pqp` — see "Two accounts" above);
passing it again to `provision.sh` is what re-provisioning (or a box that
skipped cloud-init) uses to catch it up. `GHCR_USER`/`GHCR_TOKEN` are only
needed if `ghcr.io/rafaelcg/pqp-api` stays **private** — see "GHCR pull on
the host" below; omit both and make the package public instead if you'd
rather not manage a token on the box.

The Grafana Cloud values are the same stack `tools/sfu-monitoring` and
`tools/log-shipper` already push to — see `docs/MONITORING.md` and
`~/.config/pqp/grafana.env` (or wherever those tokens are actually kept) for
their current values rather than minting new ones. `provision.sh` is
idempotent; re-run it (without the secrets, which persist once set) any time
to check for drift, the same way `tools/sfu/install.sh` works.

**This step does not start `api-a`/`api-b`, `worker` or `caddy`.** It lays out
`/opt/pqp/{compose.yaml,caddy/Caddyfile,.env}`, installs Docker, ufw,
unattended-upgrades, Alloy, `rclone`, and the nightly backup cron
(`tools/api-host/db-backup.sh` installed to `/opt/pqp/backup/run.sh`, run by
root's crontab, see `docs/DB_RUNBOOK.md`). `.env` is written as an empty
template the first time only, fill it in next; the backup has no secrets
file of its own, it reads `DATABASE_URL` and `LIVE_HLS_S3_*` out of `.env`.

## 3. Secrets

`/opt/pqp/.env` on the box (0600, `pqp:pqp`, never in git) holds the API's
secrets. Names only, from CLAUDE.md's env table — copy the actual values from
wherever they are kept:

```
DATABASE_URL              CLERK_SECRET_KEY          CORS_ALLOWED_ORIGINS
CLERK_AUTHORIZED_PARTIES  TRUST_PROXY               PG_POOL_MAX
TURN_URL / TURN_USERNAME / TURN_CREDENTIAL   (or CLOUDFLARE_TURN_* / METERED_*)
LIVEKIT_URL / LIVEKIT_API_KEY / LIVEKIT_API_SECRET
S3_ENDPOINT / S3_BUCKET / S3_REGION / S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY / S3_FORCE_PATH_STYLE / S3_PUBLIC_BASE_URL
MAX_ATTACHMENT_BYTES / ATTACHMENT_URL_TTL_SECONDS
LIVE_HLS_S3_ENDPOINT / LIVE_HLS_S3_BUCKET / LIVE_HLS_S3_REGION / LIVE_HLS_S3_ACCESS_KEY_ID / LIVE_HLS_S3_SECRET_ACCESS_KEY / LIVE_HLS_S3_FORCE_PATH_STYLE
  (watch party recording; also what the nightly backup below uploads to, see docs/DB_RUNBOOK.md)
PUBLIC_APP_URL / STEAM_WEB_API_KEY / BATTLENET_CLIENT_ID / BATTLENET_CLIENT_SECRET / TWITCH_CLIENT_ID / TWITCH_CLIENT_SECRET
CLUSTER_BUS / VOICE_REGISTRY    (both "postgres": api-a and api-b share chat
                                  fan-out and the voice peer map through
                                  Postgres, section 9)
ADMIN_METRICS_TOKEN
COMMUNITIES_ENABLED / COMMUNITY_HOME_ENABLED / COMMUNITY_HOME_VIP_ENABLED
WS_COMPRESSION
```

**`/opt/pqp/worker.env`** (same 0600 `pqp:pqp`, optional) holds what only
the `worker` container may see, read by it on top of `.env`. Today that is
voice note transcription, which the API never calls itself:

```
VOICE_STT_PROVIDER              none | workers-ai | groq
CLOUDFLARE_AI_ACCOUNT_ID / CLOUDFLARE_AI_API_TOKEN   (workers-ai)
GROQ_API_KEY                                         (groq)
VOICE_STT_DAILY_SECONDS         optional, default 36000
```

No file means no provider: transcripts settle "unavailable" and nothing else
changes. The `worker` service runs the `<sha>-worker` image (the Dockerfile's
`worker` target, which adds ffmpeg for the voice note AAC copy);
`deploy-api-vultr.yml` pushes it beside the plain tag.

`TRUST_PROXY=true` means exactly one hop (it was fly-proxy on Fly, and is
Caddy on this box). That hop is only
trustworthy if Caddy itself is configured to trust it: Caddy's
`reverse_proxy`, per its own docs, does not use the `X-Forwarded-For` it
receives from Cloudflare's edge unless the immediate connection is in its
`trusted_proxies` list — without one, it discards whatever Cloudflare sent
and writes its own, carrying only the immediate connection's address, which
behind Cloudflare is a Cloudflare edge IP, the *same* address for every
viewer who lands on that edge. `clientAddress()` (`server/src/lib/rate-limit.ts`)
reads exactly that one hop, so every such viewer would share one anonymous
bucket and one socket bucket — a watch party where 300 people arrive at once
gets closed with 4429 rather than rate-limited per person.
`tools/api-host/Caddyfile` carries it in its GLOBAL `servers { trusted_proxies
static <Cloudflare ranges> client_ip_headers CF-Connecting-IP }` block, and the
`(upstreams)` snippet sends `header_up X-Forwarded-For {client_ip}`, so the one
hop `TRUST_PROXY=true` reads is the real per-viewer address Cloudflare itself
vouches for, not Cloudflare's own edge. It has to be the server-level setting:
a `trusted_proxies` inside `reverse_proxy` (what #713 shipped) is deprecated
since Caddy 2.7 and a tcpdump on the box showed the API still received an edge
IP (2026-09-19). See `tools/api-host/README.md` "Viewer address" for how to
prove it on the box with tcpdump.

**Verify it from two networks**, since this is exactly the kind of bug that
passes every single-machine test: from two different networks (a laptop off
wifi plus a phone on cellular, or two cloud boxes in different regions),
send bursts of requests at the same anonymous endpoint at the same time and
confirm one network exhausting its 240-per-60s budget does not touch the
other's — for example two `curl` loops run in parallel, each hammering
`GET /api/ice-servers` (or any other unauthenticated-but-rate-limited route)
and each expecting its *own* 429 after roughly 240 requests, not before. The
other check needs a live party rather than a synthetic burst: watch
`ws.close code=4429` on the operator dashboard while a room fills up — it
should stay near zero as people join from many networks through the same
Cloudflare edge, not climb with the room size.

**Postgres.** If moving to Vultr Managed PostgreSQL, its instances only
accept TLS connections, but that TLS requirement belongs on `DATABASE_SSL`,
not on the connection string. Do **not** put `?sslmode=require` on
`DATABASE_URL` for the API/worker containers — this codebase's own pool
(`pgSslConfig` in `server/src/lib/db-tls.ts`) turns TLS on from
`DATABASE_SSL=true` (or `PGSSLMODE=require`), encrypted but believing any
certificate, unless `DATABASE_CA_CERT` is set (below);
`sslmode=require` is a libpq-family query parameter for `psql` / `pg_dump`
(and any other tool that reads connection strings the libpq way), not
something this pool interprets itself, and it can quietly appear to take
effect via `pg`'s own connection-string parsing while disagreeing with the
config `pgSslConfig` sets:

```
DATABASE_URL=postgres://<user>:<password>@<host>:16751/<db>
DATABASE_SSL=true
```

Reach for `sslmode=require` only when connecting by hand with `psql` or
`pg_dump` (as `docs/DB_RUNBOOK.md` already does), never in the `.env` this
box's containers read.

**Checking the database's certificate.** `DATABASE_SSL=true` keeps the traffic
private and does not prove who is at the other end. `DATABASE_CA_CERT` does:
the provider's CA certificate, as PEM in base64 on one line. With it, every
connection the API, the worker and the Rust server open must be answered by a
certificate signed by that CA and carrying the host name in `DATABASE_URL`.
Unset, nothing changes.

A process that finds the certificate unacceptable does not exit and does not
listen. It logs `[pqp] db.certificate.refused problem=...` every half minute and
starts by itself if the problem goes away. A rolling deploy therefore stops at
the first replica, with the other one still serving. To go back, empty the
variable and recreate the container.

Test the exact values before relying on them. On the box, with the CA saved as
`/opt/pqp/db-ca.pem` and the host and port of `DATABASE_URL`:

```bash
openssl s_client -starttls postgres -connect <host>:<port> -servername <host> \
  -CAfile /opt/pqp/db-ca.pem -verify_hostname <host> -verify_return_error </dev/null 2>&1 |
  grep -E 'Verif(y|ication)'      # "Verification: OK" and nothing else will do
base64 -w0 /opt/pqp/db-ca.pem     # the value for DATABASE_CA_CERT
```

A running process keeps the connections it has. If the provider ever changes its
CA, new connections start failing on all processes at once, so take the new CA
before the old one is retired (a PEM file may hold both).

Vultr Managed PostgreSQL's port is not 5432 by default — read it off the
instance's **Connection Details** tab, don't assume it.

The nightly backup needs no secrets of its own: it dumps with the same
`DATABASE_URL` above and uploads with the `LIVE_HLS_S3_*` values also above
(the watch party recording bucket, reused rather than minting a dedicated
backup credential). See `docs/DB_RUNBOOK.md` for what it does and the
`trusted_ips` restriction on the managed cluster that this box's address
has to be inside for the dump to connect at all.

**TLS.** Pick Mode A or B in `tools/api-host/Caddyfile` (the file's header
comment explains both). Mode A needs `/opt/pqp/caddy/certs/origin.{pem,key}`
copied onto the box by hand (`scp`, 0600, never in git). `/opt/pqp/caddy` is
the one directory Caddy reads from the host, mounted whole at `/etc/caddy`
(see "Caddy directory layout" in §8), so the pair appears in the container at
the `/etc/caddy/certs/...` path the Caddyfile already names:

```bash
scp -o StrictHostKeyChecking=accept-new origin.pem origin.key pqp@<ip>:/opt/pqp/caddy/certs/
ssh pqp@<ip> 'sudo chown pqp:pqp /opt/pqp/caddy/certs/* && chmod 600 /opt/pqp/caddy/certs/*'
```

## 4. GitHub Actions secrets and variables

```bash
gh secret set VULTR_API_HOST --body '<box public IP or hostname>'
gh secret set VULTR_API_SSH_KEY < deploy_vultr_api   # the PRIVATE half from step 1
gh secret set VULTR_CONFIG_HMAC_KEY --body "$(openssl rand -hex 32)"
```

Keep the exact value `VULTR_CONFIG_HMAC_KEY` prints out — step 2's
`provision.sh` call needs the same string in `/etc/pqp/deploy-hmac.key` on
the box (see "Two accounts" above for what it protects). GitHub never
shows a secret's value back, so save it somewhere (a password manager, not
git) before moving on, the same as the deploy key's private half.

Pin the box's SSH host key too, so a deploy cannot be answered by anything
else. It is a public key, so it is a repository **variable**, not a secret.
Read it off the box over a connection you already trust (not `ssh-keyscan`):

```bash
gh variable set VULTR_API_HOST_KEY --body "$(ssh pqp@<ip> "cut -d' ' -f1,2 /etc/ssh/ssh_host_ed25519_key.pub")"
```

With it set, the deploy runs `StrictHostKeyChecking=yes` against exactly that
key; unset, it falls back to trust on first use and logs a warning. A rebuilt
box has a new host key, so update the variable when you rebuild it.

`GITHUB_TOKEN` already has what it needs to push to
`ghcr.io/rafaelcg/pqp-api` (the workflow requests `packages: write`); no
extra PAT.

**GHCR pull on the host.** The runner pushing an image is a separate
question from the *box* being allowed to pull it back down — GHCR packages
default to private, and a private package needs its own credential on the
box or every `docker compose pull` there fails with "unauthorized",
starting with the very first deploy. Pick one:

- **Make the package public** (Settings → Packages →
  `ghcr.io/rafaelcg/pqp-api` → Package settings → Change visibility). The
  image has no secrets baked in (env vars are injected at container start,
  never at build time), so this is usually the simpler choice.
- **Or** give the box a **read-only** credential: a GitHub PAT scoped to
  `read:packages` only, passed to `provision.sh` as `GHCR_TOKEN` (with
  `GHCR_USER` set to the account that minted it) the same way the Grafana
  Cloud tokens are — it lands at `/etc/pqp/ghcr.env` (0600, root-only), and
  `pqp-deploy` (the script) logs in with it before every pull. Leave both
  unset and the login is skipped, which only works if the package is
  public.

`vars.DEPLOY_TARGET` is `vultr` in production, and `deploy-api-vultr.yml`
only runs while it is (it is the workflow's gate, so do not delete the
variable). On a fresh setup, leave it unset until the box is ready: merging
the workflow changes nothing until you set it. You can still exercise the whole pipeline
early with `gh workflow run "Deploy API (Vultr)"` — the `workflow_dispatch`
branch of the `if:` still requires `vars.DEPLOY_TARGET == 'vultr'`, so a true
dry run before cutover is a manual SSH deploy (`docker compose pull && up -d
api worker` by hand) rather than the workflow.

## 5. First deploy (manual, before CI is trusted with it)

```bash
ssh pqp@<ip> 'cd /opt/pqp && \
  APP_IMAGE_TAG=<a tag you pushed by hand, or build+push once locally> \
  APP_VERSION=<same> \
  COMPOSE_PROFILES=replicas docker compose pull api-a api-b worker && \
  APP_IMAGE_TAG=<same> APP_VERSION=<same> COMPOSE_PROFILES=replicas docker compose up -d api-a api-b worker caddy'
curl -sS https://api.pqp.gg/health   # once DNS points here, or curl the box IP with -H "Host: api.pqp.gg" --insecure first
curl -sS https://api.pqp.gg/ready
```

`COMPOSE_PROFILES=replicas` is what turns `api-b` on — see "Two replicas on
one box" below. Drop it (and `api-b` from the service lists) for a
single-container first deploy instead. Fix anything here before touching
DNS. `docker compose logs api-a api-b worker caddy` on the box is the first
thing to read when either check fails.

**Run these checks from the box, not from your laptop.** `provision.sh` and
`cloud-init.yaml` leave ufw denying 80/443 to everyone except Cloudflare's
own published ranges (`api.pqp.gg` is proxied, orange-cloud), so a `curl`
straight at the box's public IP or hostname from wherever you're sitting has
its TCP connection dropped before TLS even starts — the same failure that
hit the CI deploy workflow's own verification step. Do the pre-cutover
health/ready checks the same way that workflow does now, over SSH:

```bash
ssh pqp@<ip> 'curl -sk --connect-to api.pqp.gg:443:127.0.0.1:443 https://api.pqp.gg/ready'
ssh pqp@<ip> 'curl -sk --connect-to api.pqp.gg:443:127.0.0.1:443 https://api.pqp.gg/health'
```

`--connect-to` still forces the real TLS handshake for `api.pqp.gg` (SNI,
cert, `Host` header) while dialing loopback instead of the public address,
so this proves Caddy itself is serving the site rather than just that
something answers on port 3001. `-k` is required with Caddyfile Mode A (the
default): the box terminates TLS with a Cloudflare Origin CA certificate,
which nothing but Cloudflare's own client trusts, so curl on the box would
otherwise refuse its own reverse proxy's certificate.

## 6. Cutover

1. **DNS first, at low TTL.** In Cloudflare, set the `api.pqp.gg` A/AAAA
   record's TTL to 60 seconds *before* changing anything else — DNS changes
   propagate on whatever TTL was in effect when a resolver cached the
   record, not the new one.
2. Point `api.pqp.gg` at the box's IP, **proxied (orange cloud)**, same as
   today. Confirm SSL/TLS mode is **Full (strict)** in Cloudflare
   (`tools/api-host/Caddyfile`'s header explains why "Flexible" is wrong
   here).
3. Watch clients reconnect (`docs/MONITORING.md` dashboards, or just
   `GET /api/admin/metrics`). At the real cutover Fly was still running the
   old commit at this point; new connections landed on Vultr.
4. Flip CI over:
   ```bash
   gh variable set DEPLOY_TARGET --body vultr
   ```
5. Trigger and watch the first CI-driven deploy:
   ```bash
   gh workflow run "Deploy API (Vultr)"
   gh run watch
   ```
6. **Fly was scaled to zero and kept for 30 days** as the rollback window
   (about $60-80 of insurance), then destroyed on 2026-10-22. Nothing to do
   here any more.
7. Update the deploy table pointer in `CLAUDE.md` and `docs/DEPLOY.md` (both
   point here) and `docs/HANDOVER.md` if it names Fly as current.
8. **Logs.** `tools/log-shipper` read Fly's org-level NATS log stream and had
   nothing to ship once `pqp-api` was scaled to zero; the `pqp-log-shipper`
   Fly app was destroyed with the other two. The box ships its own logs
   (`tools/api-host/config.alloy`, labels `{container="api"}` /
   `{container="worker"}`; the `fly_app_name="pqp-api"` label is kept on those
   lines so older queries and alert rules still match), see
   `docs/MONITORING.md`.

## 7. Rollback

**There is no second production to fail over to.** Fly was the rollback target
until 2026-10-22 and is gone: the apps are destroyed, the secrets they held
went with them, and the deploy workflow, `fly.toml` and `fly.worker.toml` are
deleted (they are in git history). What exists instead, in order of how often
it is needed:

1. **A bad deploy: put an older image back, by hand.** Every deploy is a
   `ghcr.io/rafaelcg/pqp-api:<sha>` image, and the box keeps pulling by tag,
   so any earlier sha that is still in GHCR is a valid target:
   ```bash
   ssh pqp@<ip> 'sudo /usr/local/bin/pqp-deploy <older sha>'
   ```
   `pqp-deploy` is the same rolling script CI runs: `api-a` is recreated and
   confirmed healthy on the old tag before `api-b` is touched, so one
   container is always serving. The workflow already does this by itself when
   its own verification fails (it re-runs `pqp-deploy $PREV`). To stop the
   next merge from redeploying the bad commit meanwhile, set the merge freeze
   (`gh variable set DEPLOY_FREEZE --body true`, which
   `deploy-api-vultr.yml` honours) and clear it after the fix lands.
   "Rolling back a deploy on the box, and the worker's image" below covers the
   worker's `-worker` tag.
2. **A bad config or env change:** edit `/opt/pqp/.env` (or `worker.env`) and
   re-run `sudo /usr/local/bin/pqp-deploy $(cat /opt/pqp/.deployed-tag)`.
   Runtime feature flags (`docs/FEATURE_FLAGS.md`) are flipped from the
   operator dashboard with no deploy.
3. **The box is lost:** rebuild it from this runbook (sections 1 to 5:
   `cloud-init.yaml`, `provision.sh`, the secrets from wherever they are
   kept, the first deploy), then point the `api.pqp.gg` record at the new IP.
   This is full downtime until it is done, and it is the one failure the two
   replicas do not cover. The database is a separate managed cluster, so the
   data is not on the box.
4. **The database is lost or corrupt:** the nightly `pg_dump` the box uploads
   to R2 (`backups/pqp-db/`, 30 days, `tools/api-host/db-backup.sh`), and how
   to verify and restore one, are in `docs/DB_RUNBOOK.md`. Never resize the
   managed cluster during a live event.

The old "decide the point of no easy return up front" warning is moot: there is
no second Postgres to fall back to.

### Rolling back a deploy on the box, and the worker's image

The workflow's own rollback (a failed deploy re-runs `pqp-deploy $PREV`),
and a hand rollback (`sudo /usr/local/bin/pqp-deploy <older sha>`), both run
against the compose.yaml the failed deploy already installed. That file runs
the worker from `<sha>-worker` (the Dockerfile's `worker` target, which adds
ffmpeg for the voice note transcode), and no commit from before that target
existed has such a tag. So `pqp-deploy` asks the registry first
(`docker manifest inspect ghcr.io/rafaelcg/pqp-api:<sha>-worker`, after the
GHCR login) and exports `WORKER_IMAGE_TAG`:

- the tag exists: `WORKER_IMAGE_TAG=<sha>-worker`, the normal case;
- it does not: `WORKER_IMAGE_TAG=<sha>`, the plain API image, and the deploy
  log says `worker-image=<sha> (no <sha>-worker in the registry: the worker
  falls back to the API image, without ffmpeg ...)`. Everything runs as before
  except voice note transcodes, which stay queued, because a process without
  ffmpeg never claims one, until a deploy brings the `-worker` image back.

compose.yaml reads `${WORKER_IMAGE_TAG:-${APP_IMAGE_TAG:?...}-worker}`, so any
historical sha is a valid rollback target. A manual `docker compose up` on the
box without the script still resolves the worker to `<APP_IMAGE_TAG>-worker`,
and still refuses to parse at all without `APP_IMAGE_TAG`. If you hand-recreate
the worker for a pre-worker-image sha, set `WORKER_IMAGE_TAG=<sha>` yourself.
A registry outage during the check reads as "no tag" and also falls back,
which costs transcodes and nothing else.

## 8. Routine operations

**Deploy.** Merge to `main`; `deploy-api-vultr.yml` does the rest once
`DEPLOY_TARGET=vultr`. Manual: `gh workflow run "Deploy API (Vultr)"`.

**Manual ops on the box.** Never run a bare `docker compose up` on the API
box without `APP_IMAGE_TAG=<sha>` in scope (compose.yaml now refuses to
parse without it, so this is enforced, not just a rule to remember). If you
must recreate a container by hand, do one replica at a time (`up -d
api-a`, confirm healthy, then `api-b`), and never during a live watch
party. See the 2026-09-21 incident in `tools/api-host/compose.yaml`'s
header comment. `pqp-deploy.sh` now rewrites `.env`'s `APP_IMAGE_TAG`/
`APP_VERSION` fallback pin to match every deploy it verifies healthy, so a
manual recreate with no tag in scope lands on the last deployed build
instead of whatever sha was last hand-written there.

**Caddy directory layout (and the four-week stale Caddyfile).**
`compose.yaml` mounts the DIRECTORY `/opt/pqp/caddy` at `/etc/caddy`; the
Caddyfile is `/opt/pqp/caddy/Caddyfile` and the Origin CA pair is
`/opt/pqp/caddy/certs/origin.{pem,key}`. It used to bind-mount the single
file `/opt/pqp/Caddyfile`, and a single-file bind mount pins the file's
inode when the container is created. `pqp-deploy.sh` replaces the host file
by rename (a new inode), so from the first deploy after the container was
created the host path moved on while the container kept reading the old
inode: for four weeks (2026-09-16 to 2026-10-15) Caddy ran a 4660-byte
Caddyfile while the host held 8323 bytes, so every change in between (the
Cloudflare viewer-address keying, `stream_close_delay`, ...) never applied,
and `caddy reload --force` reported "config is unchanged". A directory mount
looks the name up on every access, so a rename is seen. Two guards stay on
top: after every reload `pqp-deploy.sh` compares `sha256sum` of the host
Caddyfile with the container's, and on a mismatch recreates ONLY the `caddy`
container and checks again (the deploy fails if it still differs); and
`pqp-deploy.sh` seeds `/opt/pqp/caddy` from the old `/opt/pqp/{Caddyfile,certs}`
when it is missing, then retires the old `/opt/pqp/Caddyfile` once the new
layout is proven live. Check by hand any time:
```bash
ssh pqp@<ip> 'sha256sum /opt/pqp/caddy/Caddyfile; cd /opt/pqp && docker compose exec -T caddy sha256sum /etc/caddy/Caddyfile'
```
The two hashes must match.

**One-time bootstrap on the existing box (the first deploy of this change).**
The installed `/usr/local/bin/pqp-deploy` runs first on every deploy and
installs the new `compose.yaml` before it recreates `caddy`; an older copy
would recreate `caddy` against a directory it never created. The deploy
workflow therefore refuses to deploy (step "Require a pqp-deploy that knows
the Caddy directory layout", before anything is copied or touched) unless
the installed script carries the marker `pqp-deploy-capability:
caddy-dir-v1`. Install the new script by hand, from a checkout that has it
(this restarts nothing):
```bash
scp tools/api-host/pqp-deploy.sh pqp@<ip>:/tmp/pqp-deploy.new
ssh pqp@<ip> 'sudo install -m 0755 -o root -g root /tmp/pqp-deploy.new /usr/local/bin/pqp-deploy && rm /tmp/pqp-deploy.new && grep -c caddy-dir-v1 /usr/local/bin/pqp-deploy'
```
(The `grep -c` must print `1` or more.) Then run, or re-run, the deploy. That
deploy recreates the `caddy` container ONCE, on the new mount, which closes
every open socket without the `stream_close_delay` drain: do it outside a
live party. If a different deploy lands between the install and this one, it
stages the previous script and overwrites yours; the workflow's marker check
then fails the run before touching anything, so just install again and
re-run. Afterwards, once `curl https://api.pqp.gg/health` is fine,
`sudo rm -r /opt/pqp/certs` removes the old, no-longer-read certificate copy
(`pqp-deploy.sh` leaves key material alone on purpose).

**Reverting this layout** means shipping the old `compose.yaml` AND putting
`/opt/pqp/Caddyfile` back first (`cp /opt/pqp/caddy/Caddyfile /opt/pqp/Caddyfile`):
the old file mount of a path that does not exist makes Docker create a
directory there, and Caddy would start with no config.

**Check what is running.**
```bash
ssh pqp@<ip> 'cd /opt/pqp && COMPOSE_PROFILES=replicas docker compose ps && docker compose logs --tail=100 api-a'
curl -sS https://api.pqp.gg/health | jq
```
`COMPOSE_PROFILES=replicas` on the `ps` is only needed to see `api-b` in the
listing when it's running (§9) — a bare `docker compose ps` still shows
`api-a`, `worker` and `caddy` either way, since only `api-b` carries the
profile.

**Rotate a secret.** Edit `/opt/pqp/.env` by hand (`ssh` + `sudoedit` or
`scp` a new copy), then re-run a deploy (`gh workflow run "Deploy API
(Vultr)"`, or `sudo /usr/local/bin/pqp-deploy $(cat /opt/pqp/.deployed-tag)`
on the box) to pick it up — `pqp-deploy.sh` always brings up whichever
replicas `API_REPLICAS` currently calls for, so this is the same motion as
a normal deploy, just against the tag already running. This restarts every
api replica and the worker, with the same WebSocket-drop contract as any
restart, but rolling — see §9.

**Provisioning drift.** Re-run `provision.sh` (see step 2); it changes
nothing that already matches and never touches the running containers.

**Backups.** `cat /var/log/pqp-db-backup.log` on the box, or check the R2
bucket listing, see `docs/DB_RUNBOOK.md` for the verification steps.

**Reboot.** `unattended-upgrades` may schedule a kernel update; a reboot is
manual (`Automatic-Reboot` is left `false`, same call as the SFU box). In a
quiet window: `ssh pqp@<ip> sudo reboot`. Docker's `restart: unless-stopped`
brings `api-a`, `api-b` (if `API_REPLICAS` calls for it), `worker` and
`caddy` back on their own; confirm with `curl https://api.pqp.gg/health`.

## 9. Two replicas on one box

`docs/plans/ALWAYS_ON.md` A0.2. `compose.yaml` runs the API half twice —
`api-a` and `api-b`, same image, same `.env`, same `WORKER_MODE=api` — and
Caddy load-balances `/api/*` and `/ws` across both (`tools/api-host/
Caddyfile`'s `(upstreams)` snippet: `round_robin`, active health checking
on `/health` every 5s). `pqp-deploy.sh` updates them one at a time: pull,
bring up `api-a`, wait for its Docker healthcheck AND confirm its `/health`
reports the tag just deployed, only then touch `api-b`, then `worker`. Cost:
**$0** — same box, same plan, two processes instead of one.

This works because the multi-instance server groundwork is already live in
production: `CLUSTER_BUS=postgres` (chat fan-out over Postgres LISTEN/
NOTIFY) and `VOICE_REGISTRY=postgres` (the shared voice peer map and
transport pins) are both set in this box's `.env` today, M1-M5 of
`docs/plans/MULTI_INSTANCE_VOICE.md`. Two processes serving the same
channel is only safe with those two flags on — without them, two replicas
would just split the userbase, and two people in one channel on different
replicas would silently stop seeing each other's messages and presence.
Each process picks its own random instance id at boot
(`server/src/lib/bus.ts`'s `INSTANCE_ID`, regenerated every boot on
purpose, not configurable) — `api-a` and `api-b` are already distinct rows
in the voice registry with no extra wiring in this file.

**What this protects against.** A redeploy no longer takes every WebSocket
down at once — only the replica being updated drains, the other keeps
serving, and it's the drain contract CLAUDE.md pitfall #11 already
describes: `/health` goes unhealthy on that container first (Caddy's active
health check pulls it out of rotation within ~5s), then its sockets close
in batches, and the reconnects land on the sibling via Caddy the same way a
second machine used to catch them on Fly. A single container crash (OOM, an
unhandled exception that takes the process down, `docker restart` by hand)
fails over the same way, automatically, with no deploy involved.

**What it does not protect against.** This is still ONE box. Losing the
host — power, disk, Vultr maintenance, a `docker compose down` typo — is
still full downtime for both replicas at once, same as before this PR.
That is what `docs/plans/ALWAYS_ON.md` A0.3 (a second box + a Vultr Load
Balancer) is for, and it explicitly depends on A0.2 (this) soaking cleanly
first.

**Flipping `API_REPLICAS`.** Default (unset, or anything other than
exactly `1`) runs both replicas — that is the normal, shipped state.
`API_REPLICAS=1` is the one-line rollback to a single container, kept
around until `docs/plans/ALWAYS_ON.md` A0.1/M6 (a staging rehearsal of the
multi-instance registry under real traffic shape) has reported back:

```bash
ssh pqp@<ip> 'sudoedit /opt/pqp/.env'
# add or change: API_REPLICAS=1
ssh pqp@<ip> 'sudo /usr/local/bin/pqp-deploy $(cat /opt/pqp/.deployed-tag)'
```

`pqp-deploy.sh` reads `API_REPLICAS` out of `.env` on every invocation, so
re-running a deploy (the same tag, or a new one) is what applies a change —
there is no separate switch to flip in CI or in `compose.yaml` itself.
Setting it back to unset (or any value other than `1`) and re-deploying
restores both replicas. `compose.yaml` gates `api-b` behind the `replicas`
Compose profile, which the script activates via `COMPOSE_PROFILES` based on
this same variable, so a fresh box that has never run two replicas never
creates `api-b` at all. A box that WAS running two replicas and is being
switched down to one is different: Compose does not remove a container
just because its profile went inactive, so `pqp-deploy.sh` explicitly
`stop`s and `rm`s an existing `api-b` (once `api-a` is confirmed healthy on
the new tag) as part of applying `API_REPLICAS=1` — without that step a
stale `api-b` would keep running, keep taking a share of Caddy's
round-robin, and keep drifting further from whatever tag `api-a` is on.
Either way, once the transition is applied, a bare `docker compose ps` on
the box correctly shows only `api-a`.

**Database connection budget.** `api-a` and `api-b` each keep their own
independent Postgres pool — nothing here shares one pool between them — so
`pqp-deploy.sh` treats `.env`'s `PG_POOL_MAX` as the TOTAL budget for the
API side and divides it evenly across however many replicas are actually
running (`API_PG_POOL_MAX_PER_REPLICA`, re-derived on every deploy and
passed to `compose.yaml` as each api container's own `PG_POOL_MAX`
override). Production's `PG_POOL_MAX=70` (`docs/plans/
WATCH_PARTY_POSTMORTEM_2026-09-12.md` §E) means two replicas get 35 each —
the SAME total the single `api` container used to hold alone, not double
it, and `API_REPLICAS=1` restores the full 70 to `api-a` on its own. This
is on top of `worker`'s own, already-separate `WORKER_PG_POOL_MAX` (default
4), which this split does not touch. Before changing `.env`'s `PG_POOL_MAX`
itself, check what the box's actual Vultr Managed PostgreSQL plan reports
for `max_connections` in the Vultr dashboard — same "could not fetch this
live" gap `docs/plans/ALWAYS_ON.md`'s A3.5 already flags for Vultr pricing,
so this doc does not repeat a number here that might not match the plan —
and re-derive the total the way `docs/DB_RUNBOOK.md` §3 walks through for
Fly's memory-based ceiling (that section predates the Vultr move and still
describes Fly's tiers, but the reasoning — leave headroom for shared
buffers and the OS, not just backend count — carries over). `PG_POOL_MAX`
in `.env` staying a single number an operator sizes once, rather than a
separate one per replica to keep in sync, is deliberate; `docs/plans/
ALWAYS_ON.md`'s A3.2 (PgBouncer) is the follow-up that raises the ceiling
itself rather than just dividing today's number more ways.

**Migrating an existing box — ONE MANUAL STEP REQUIRED FIRST, before the
first CI-driven deploy of this PR.** `/usr/local/bin/pqp-deploy` on the box
today is whatever `provision.sh` last installed there — the deploy
workflow only ever transfers `compose.yaml`/`Caddyfile` automatically, so
the script itself does not update on its own... except this PR changes
that (see "Keeping `pqp-deploy.sh` itself in sync" below), and that new
self-update logic only exists in the NEW script. An old, pre-this-PR
script has no code path that even looks for a staged `pqp-deploy.sh`, so
it cannot bootstrap itself — the first deploy has to be pushed by hand.
Skip this and the automated pipeline does not degrade gracefully: the old
script's fixed `docker compose pull api worker` line runs against the
NEWLY installed compose.yaml (which the old script *does* know how to
install, since that part hasn't changed) — but that file no longer defines
an `api` service at all, so the pull fails outright, the workflow's
rollback re-invokes the SAME old script against the SAME already-replaced
compose.yaml, and rollback fails the same way. Do this instead:

```bash
# From a checkout of this PR's branch (or main, once merged):
ssh pqp@<ip> 'mkdir -p /tmp/pqp-provision'
scp -r tools/api-host pqp@<ip>:/tmp/pqp-provision/
ssh pqp@<ip> 'sudo bash /tmp/pqp-provision/api-host/provision.sh'
```
No new secrets needed for this re-run (`provision.sh` is idempotent and
keeps whatever it already has — see step 2 above); this only needs to
install the updated `/usr/local/bin/pqp-deploy`. Confirm it landed:
```bash
ssh pqp@<ip> 'sha256sum /usr/local/bin/pqp-deploy'
sha256sum tools/api-host/pqp-deploy.sh   # should match
```
Only after that does the normal CI-driven deploy pick up this PR safely.
From that point on, this is a one-time cost: every deploy after it keeps
`/usr/local/bin/pqp-deploy` current on its own (see below), so the next
change to this file never needs this dance repeated.

**What actually happens once the box's script is current.** A box already
running the old single-`api` service still has an `api` container when
this compose file lands — `api-a`/`api-b` are new service names, not a
rename Compose can follow on its own. `pqp-deploy.sh` passes
`--remove-orphans` on its first `up`, which stops (honouring that old
container's own 60s `stop_grace_period`, set when it was created under the
previous compose file) and removes it once `api-a` is confirmed healthy —
without that flag the old `api` container would keep running forever under
`restart: unless-stopped`, invisible to Caddy (which only ever pointed at
`api`, never `api-a`) and to every check in this script, still holding a
database connection and a cluster-bus identity. Expect this one migration
deploy to cause a one-time full drain of whatever was still connected to
the old container — same shape as any other `restarts-api` deploy, just
folded into adopting the two-replica layout instead of a second, separate
step.

**Keeping `pqp-deploy.sh` itself in sync.** Past that first manual step,
the deploy workflow signs and transfers `pqp-deploy.sh` alongside
`compose.yaml`/`Caddyfile` — same HMAC manifest, same verify-before-install
gate — and `pqp-deploy.sh` installs a newer copy of itself into
`/usr/local/bin/pqp-deploy` mid-run when one is staged. That is safe while
the CURRENTLY EXECUTING copy keeps running: `install` writes the new
content to a fresh inode and renames it into place atomically, so the
already-open script the shell is mid-way through reading is unaffected —
only the NEXT invocation picks up whatever was just installed. Provisioning
drift (routine ops, below) still works the same way for everything else
`provision.sh` owns; this is specifically about the one file that used to
require it.

**Verifying it.**
```bash
# Both replicas answer directly, on their own loopback-only port
# (compose.yaml's 127.0.0.1:3011 / :3012 — not reachable off the box):
ssh pqp@<ip> 'curl -sS http://127.0.0.1:3011/health | jq'
ssh pqp@<ip> 'curl -sS http://127.0.0.1:3012/health | jq'   # empty/refused is expected under API_REPLICAS=1

# The public path, round-robined by Caddy — run it a few times and both
# hits should report the same deployed version:
for i in 1 2 3 4; do curl -sS https://api.pqp.gg/health | jq -r .version; done

# What Caddy itself thinks of each upstream's health (look for api-a/api-b
# in the log lines; a single dial failure right after a redeploy is
# expected and self-heals within one health_interval):
ssh pqp@<ip> 'cd /opt/pqp && docker compose logs --tail=50 caddy'
```
The deploy workflow (`.github/workflows/deploy-api-vultr.yml`) runs the
first two of these itself as part of "Verify the deployed commit" — direct
per-container checks, because the SSH identity it uses (`pqp-deploy`) has
no Docker socket access and can't `exec` into a container the way
`pqp-deploy.sh` does as root — plus the round-robined check through Caddy,
before calling a deploy done.

**Expected noise under `API_REPLICAS=1`.** Caddy still lists `api-b:3001`
as an upstream (the Caddyfile does not change per replica count); with the
container never started, its hostname does not resolve on the compose
network, so Caddy's active health checker logs a dial failure for it every
`health_interval`. That is this mechanism working as designed — Caddy
routes everything to `api-a`, the only thing actually running — not a
misconfiguration to chase.

**Two replicas broke the Prometheus metrics exporter, silently.**
`tools/monitoring/pqp-api-metrics-exporter.py` scrapes `GET
/api/admin/metrics` on a timer and writes a Prometheus series, but `api-a`
and `api-b` each hold their own in-memory counters (`calls.*`,
`product.pushDelivery.*`, the in-memory fields of `voice.*`/`liveHls.*`),
and the exporter used to hit the same round-robined `https://api.pqp.gg`
this section's health checks do, so consecutive scrapes landed on a random
replica and the series bounced between each one's own count instead of
climbing monotonically. Prometheus read every drop as a counter reset and
`increase()`/`rate()` inflated wildly, which produced a false "call failure
rate 20%" alert.

A first fix added two Caddy routes, `/_replica/a` and `/_replica/b`, meant
to bypass the `(upstreams)` round robin above and pin straight to
`api-a:3001` / `api-b:3001` directly (the loopback ports
`127.0.0.1:3011`/`:3012` used for the health checks above were never an
option for this, since the exporter runs on the separate SFU box, off this
machine's loopback). Those routes did not work in production -- every
request to them returned the SPA's catch-all instead of the metrics JSON --
and are no longer in the Caddyfile.

The fix that actually works needs no Caddy change at all: the exporter
scrapes the SAME round-robined `GET /api/admin/metrics` repeatedly and
dedups the responses by the payload's own top-level `instanceId` (a
per-process UUID regenerated every boot, `server/src/lib/bus.ts`'s
`INSTANCE_ID`), stopping once it has seen as many distinct ids as the
payload's `instanceCount` claims, or after `PQP_API_METRICS_MAX_SCRAPES`
scrapes (default 8). See `tools/monitoring/README.md` "Replica-split
metrics" and `docs/MONITORING.md` for the full mechanism and the
classification of which counters sum and which stay shared. Nothing on this
box needs to change for it -- the fix lives entirely in the exporter running
on the SFU box.
