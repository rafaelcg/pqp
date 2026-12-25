# Rust, step 1 in production

How three reads (a server's roles, invites and bans) move to the Rust server,
one small step at a time. The plan is [`RUST_BACKEND.md`](./RUST_BACKEND.md).
Only the operator runs this, on a quiet day, with no watch party live.

Every step can be the last one of the day. Merging the pull requests turns on
none of them.

`<ip>` is the API box, `<token>` is `ADMIN_METRICS_TOKEN`.

## If something is wrong

Each one alone is enough to send people back to Node. **If Rust hangs or is slow,
or if you are not sure, start with `docker stop`:** it needs nothing from Rust or
from the database. If answers are wrong but quick, start with the switch.

| What | How | Takes |
|---|---|---|
| Rust is out of the way | `ssh pqp@<ip> 'docker stop --time 5 pqp-api-rust-1'` (check the name with `docker ps`). It stays stopped until the next deploy, or `docker start` | 5 s at most, then Caddy asks Node |
| Rust stops answering | dashboard, controles, interruptores: `rust_server_settings` off, and off for any server that has its own value. Works with Rust's connections all stuck; not while Postgres itself is away, when the last value stands | under a second, 12 s at worst |
| The route is as before | step 3's undo | 30 s later, open sockets reconnect once |

If Rust is down, hanging or failing, the request already goes to Node by itself.
These are for a wrong answer, or for peace of mind.

So does a read whose database query takes more than 2 s: Rust stops its statement
and at most four such requests at a time go on to Node. If only Rust lost the
database, Node answers everybody, 2 to 2.5 s late for the first 8 s or so and then
at once. If everybody lost it, four people wait for as long as Node does and the
rest hear `database_unavailable` within 2.5 s, and sooner once Rust's breaker has
opened.

## 0. Before

1. The pull requests are merged and the ordinary deploy went through.
2. `ssh pqp@<ip> 'curl -sS http://127.0.0.1:3011/ready'` says `ok`.
3. Connections: the Rust server adds 11 at most. `docs/DB_RUNBOOK.md` §3 has the
   budget.

## 1. The database's certificate

Not needed for the rest. It can be done on another day, or never.

1. Test the CA and get its value: the two commands under "Checking the
   database's certificate" in [`docs/deploy-vultr.md`](../deploy-vultr.md).
   Anything other than `Verification: OK` means stop here.
2. Add `DATABASE_CA_CERT=<value>` to `/opt/pqp/.env` with `sudoedit`. The
   API, the worker and the Rust server all read it from there.
3. `ssh pqp@<ip> 'sudo /usr/local/bin/pqp-deploy $(cat /opt/pqp/.deployed-tag)'`

**Check:** the deploy finishes; `docker compose logs --since 10m api-a api-b
worker | grep db.certificate` is empty; `/ready` is `ok`.

**If it refuses:** the deploy stops at `api-a` and `api-b` goes on serving. The
log says why.

**Undo:** empty the variable, run the same deploy command.

## 2. The container, with nobody using it

1. Publish the image, from `main`: `gh workflow run rust-image.yml --ref main`.
   The run's summary prints `RUST_IMAGE_TAG=<sha>`.
2. Add that line to `/opt/pqp/.env`.
3. `ssh pqp@<ip> 'sudo /usr/local/bin/pqp-deploy $(cat /opt/pqp/.deployed-tag)'`.
   It prints `api-rust=<sha>`. A Rust image that does not start is a warning
   and never fails the deploy.

**Check, on the box:**

```bash
curl -sS http://127.0.0.1:3013/health     # "version" is the sha
curl -sS http://127.0.0.1:3013/ready
docker stats --no-stream | grep api       # tens of MB, limit 256 MB
# The same 401 from both, and Rust got its answer from Node:
curl -sS http://127.0.0.1:3011/api/me; curl -sS http://127.0.0.1:3013/api/me
```

Then the monitoring, once: install `tools/api-host/config.alloy` the usual way,
and import `grafana-dashboard-rust.json` and `grafana-alert-rules-rust.json`
from `tools/monitoring/` as its README says. The dashboard shows both switches
at 0 and every Node healthy.

**Undo:** empty `RUST_IMAGE_TAG`, then `docker stop` and `docker rm` the
container. Undo step 3 first if it is done.

## 3. The Caddy rule

From here the three reads go through Rust, and with both switches off Rust hands
every one of them to Node.

A reload that changes the config closes open `/ws` connections 30 s later, and
they reconnect. This one does, and so does taking it back. (A deploy no longer
does, unless it brings another Caddyfile or certificate.) Do it in a quiet minute.

```bash
ssh pqp@<ip>
mkdir -p /opt/pqp/caddy/rust
echo 'import rust_server_settings' > /opt/pqp/caddy/rust/server-settings.caddy
cd /opt/pqp
docker compose exec -T caddy caddy validate --config /etc/caddy/Caddyfile   # "Valid configuration", or stop
docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile
```

**Check:** open a server's settings in the app: Cargos, Convites, Banimentos.
On the dashboard, "Requests by route" moves and "Handed to Node" says `flag-off`
at the same rate. Nothing under "5xx answers".

**Undo:** `rm /opt/pqp/caddy/rust/server-settings.caddy`, then the `validate` and
`reload` lines. Do this before ever taking the snippet out of the Caddyfile: a
file that imports a snippet that is gone makes every reload fail, and with it
the deploy.

## 4. Shadow

Node goes on answering. Rust works out its own answer too and compares.

Dashboard, interruptores: `rust_server_settings_shadow` on. Or:

```bash
curl -sS -X PUT https://api.pqp.gg/api/admin/flags -H "Authorization: Bearer <token>" \
  -H 'Content-Type: application/json' \
  -d '{"key":"rust_server_settings_shadow","enabled":true}'
```

**Check:** leave it for at least two days. "Answers compared" has a few hundred
for each of the three routes, and "answers that differed" is 0. For each one that
differs, `docker compose --profile rust logs api-rust | grep shadow.different`
says which route and how. One alone can be a change that landed between the two
reads. The same route twice is a bug: stop here.

**The share that was not ours has to be explained too.** `not-ours` means Rust
would have left the request to Node, so nothing was compared, and "0 differed"
says nothing about it. For each route, look at "Shadow: share that was not ours"
and count the reasons in the log:

```bash
docker compose --profile rust logs --since 24h api-rust |
  grep -oE 'auth\.(tokenRejected reason=[a-z-]+|unknownAccount|resolveFailed)|http\.internalError' |
  sort | uniq -c
```

- Fine, a few of each: `expired` and `malformed` (Node refuses them as well),
  `auth.unknownAccount` (somebody new, or on their way out), and requests without
  a token, which leave no line.
- Not fine, find out why first: `signature`, `unknown-key`, `authorized-party`,
  `keys-unavailable`, `auth.resolveFailed`, `http.internalError`, and any share
  you cannot account for.

`skipped` should be near 0, or shadow saw less than you think. An
`auth.resolveFailed` that ends in `no reply from Postgres` is Rust's two seconds
running out: live, Node would have answered that person.

**Undo:** the switch off.

**Go on only when** every route has a few hundred compared, none differed without
an explanation, and the share that was not ours is explained.

## 5. Live, for one server

`rust_server_settings` on for the QG only, from the dashboard, or:

```bash
curl -sS -X PUT https://api.pqp.gg/api/admin/flag-overrides -H "Authorization: Bearer <token>" \
  -H 'Content-Type: application/json' \
  -d '{"key":"rust_server_settings","serverId":"<QG id>","enabled":true}'
```

**Check:** on the QG, as its owner and as an ordinary member: create a role, an
invite and a ban in the app and see each in its list; delete them. (The writes
are Node's.) "Handed to Node" with reason `failed` stays at 0. One day.

**Undo:** the same with `"enabled":null`.

## 6. Live, for everybody

`rust_server_settings` on globally, as in step 4. Shadow no longer does anything
and can go off.

**Check:** after an hour and after a day: no `failed`, no 5xx, memory flat, "Mean
time to answer" no higher than before.

**Undo:** the switch off.

## A new Rust image later

Publish, change `RUST_IMAGE_TAG`, run the deploy command: step 2, points 1 to 3.
The order of a Rust and a Node release does not matter for these three reads.
To go back, put the previous sha there and run it again.

## What was rehearsed

`tools/rust-contract/rehearsal.mts` runs the real Caddyfile, two Node processes,
Rust and Postgres on a laptop, with sixteen clients checking every answer. The
pull request has the numbers. To run it again:

```bash
pnpm --filter @pqp/shared build && pnpm --filter @pqp/server build
cargo build --release -j4 --manifest-path rust/Cargo.toml -p pqp-server
HARNESS_PG_URL=postgres://localhost:5432/postgres node tools/rust-contract/rehearsal.mts
```

What a laptop cannot show, and step 2 or 3 does: the container and its limits, the
provider's certificate, a real Clerk token, Docker's name lookup.
