# Load baseline

Repeatable ramps against the API and `/ws`. They speak only the public HTTP
and WebSocket protocol, so a rewrite of the live layer is measured by the same
commands. Numbers from the first run: `docs/plans/LOAD_BASELINE_2026-12.md`.

```bash
pnpm install && pnpm --filter @pqp/shared build && pnpm --filter @pqp/server build

node tools/load-baseline/local.mjs sockets    # 1. idle sockets with presence
node tools/load-baseline/local.mjs fanout     # 2. one big channel
node tools/load-baseline/local.mjs reconnect  # 3. everybody reconnects
node tools/load-baseline/local.mjs voice      # 4. voice join/leave, signalling only
node tools/load-baseline/local.mjs join       # extra: invite join burst
```

`local.mjs` starts its own Postgres and two API instances on free ports, wired
like production (`CLUSTER_BUS`, `VOICE_REGISTRY`, pool 22), and removes them
afterwards. `LOCAL_INSTANCES=1` runs one API, `LOCAL_KEEP=1` keeps the logs,
`PG_BIN` points at other Postgres binaries. The reconnect drain with voice seat
resume is `tools/reconnect-herd-harness/`.

## Against a running deployment

```bash
LOAD_TEST_TOKEN=... ADMIN_METRICS_TOKEN=... \
  node tools/load-baseline/sockets.mjs --url https://pqp-api-staging.fly.dev
```

`--url` takes several, comma separated. `--ws-url` points the sockets somewhere
else than the HTTP setup, for a candidate that serves only `/ws`. Targets other
than localhost and staging are refused (`guard.mjs`); `LOAD_ALLOW_HOST` names
one rig of your own, and never unlocks a production host. The runs write
servers, accounts and messages and leave them there: see `docs/STAGING.md` for
the rate limiters to lift and the cleanup.

Common flags: `--steps a,b,c`, `--hold <s>`, `--shards <threads>`, `--out file.json`.

## Reading a result

Check the generator before the server. `generatorBusiestShard` near 80 % means
the run measured this machine. `EADDRNOTAVAIL` means it ran out of local ports
(wait 30 s). `ECONNRESET` with a clean server log on macOS is the 128-entry
accept queue (`kern.ipc.somaxconn`). Server CPU and RSS are sampled only when
`--pids` is given (`local.mjs` does that).
