# Load baseline, December 2026

Where the backend gives out first as usage grows, and the numbers a Rust
version of the live connection layer (chat delivery and presence) has to beat.
Scenarios: `tools/load-baseline/`. Raw JSON: `tools/load-baseline/results/2026-12-24/`.

**Measured locally on 2026-12-24, not on staging.** Commit `460a2185f` (main at
the time, without PR #1861).

## What gives out, in order

| # | What | Where it gave out | Limiting resource |
|---|---|---|---|
| 1 | First-time invite joins landing together on one instance | **22 at once** (`PG_POOL_MAX`). 21 finish in 45 ms; at 22, half time out and the breaker opens | Postgres pool: nested checkout |
| 2 | One channel with many viewers, two instances | p99 74 ms at 2,000 (1,575 ms on a repeat); **19 s at 4,000**, at only 5 msg/s | Event loop and socket writes: presence bytes grow with viewers squared |
| 3 | Voice join/leave churn | p99 12 ms at 40 joins/s; **7.9 s at 80/s** (1,628 members) | Event loop, then pool (22 busy, 26 waiting) |
| 4 | Idle sockets | No failure at 16,000 (8,000 per instance) | Memory first, about 0.31 MB a socket (extrapolated) |
| 5 | Everybody reconnecting | No server failure at 8,000 sockets, or 1,000 with 600 voice seats | Not reached; the rig's accept queue shows first |

## 1. The invite join burst (not in the brief, found during setup)

`redeemInvite` (`server/src/services/invites.ts`) calls
`recordActivationStep` while it still holds its transaction client, so each
first join needs a second pooled connection. With `PG_POOL_MAX` first joins in
flight, every connection is held by someone waiting for another. They wait out
`connectionTimeoutMillis`, the breaker opens, and every other database route on
that instance answers 503.

| Concurrent | Succeeded | Slowest success | Breaker |
|---|---|---|---|
| 8 / 16 / 20 / 21 | all | 22 / 37 / 39 / 45 ms | closed |
| 22 | 11 of 22 | 10,033 ms | open |
| 22 / 64 / 200 / 500, with the call not awaited | all | 67 / 59 / 286 / 637 ms | closed |

The last row is a one-line change to the built output, made only to confirm the
cause; no product code is changed here. `joinCommunity`, `joinServerBySso` and
`createServer` have the same shape by reading; only the invite path was run.
The fix is to record the step after `client.release()`.

## Setup

| | |
|---|---|
| Machine | Apple M5 Max, 18 cores, 128 GB, macOS. **Shared with other agents**: load average 3 to 29 during the runs |
| Server | 2 API processes (Node 26), `CLUSTER_BUS` and `VOICE_REGISTRY` on Postgres, `PG_POOL_MAX=22` each, `WORKER_MODE=api` |
| Database | PostgreSQL 17, private cluster, same machine, default settings, `max_connections=300` |
| Flags | Code defaults (`ws_shared_deflate` off, `ws_auth_admission` on). Production's dashboard overrides were not checked |
| Auth | Dev bypass, so no Clerk JWT verification |
| Network | Loopback, no TLS, no Caddy or Cloudflare. `permessage-deflate` negotiated |
| Generator | Same machine, 8 threads, busiest 53 % |

CPU is percent of one core per process (over 100 means the zlib and libuv
threads as well). "Loop" is event loop delay p99 in the worst second.

## Idle sockets with presence

200 members a server, 50 viewers a channel, 30 s hold.

| Sockets | Ping p99 | CPU idle / connecting, per instance | RSS per instance | Loop, idle |
|---|---|---|---|---|
| 500 | 1 ms | 2 / n.a. | 293 MB | 7 ms |
| 1,000 | 1 ms | 2 to 3 / n.a. | 347 MB | 11 ms |
| 2,000 | 1 ms | 4 / n.a. | 520 MB | 9 ms |
| 4,000 | 1 ms | 4 / 58 | 831 MB | 8 ms |
| 8,000 | 1 ms | 5 / 96 | 1,445 MB | 7 ms |
| 12,000 | 3 ms | 7 / 96 | 2,073 MB | 18 ms |
| 16,000 | 9 ms | 10 / 100 | 2,704 MB | 21 ms |

No dropped or refused sockets, pool waiting 0. Postgres was at 2 to 6 % idle and
up to 125 % while connecting.

## Chat fan-out, one channel

1,000 viewers, rate ramp (two instances, 20 s a step, delivery 100 %):

| msg/s | Deliveries/s | p50 / p95 / p99 | CPU per instance |
|---|---|---|---|
| 5 | 4,800 | 25 / 45 / 56 ms | 5 |
| 20 | 19,600 | 29 / 43 / 46 ms | 8 |
| 50 | 49,600 | 22 / 36 / 41 ms | 16 |
| 100 | 99,600 | 17 / 31 / 38 ms | 31 |
| 200 | 199,600 | 13 / 32 / 63 ms | 51 |

The message rate was not the limit. Viewer ramp at 5 msg/s:

| Viewers | Instances | p50 / p95 / p99 | Delivered | CPU per instance | RSS | Loop |
|---|---|---|---|---|---|---|
| 2,000 | 2 | 39 / 68 / 74 ms | 100 % | 16 | 875 MB | 58 ms |
| 2,000 (repeat) | 2 | 46 / 140 / 1,575 ms | 100 % | 26 | 798 MB | 175 ms |
| 4,000 | 2 | 4.6 / 15.8 / 19.2 s | 100 % | 130 | 1.3 GB | 352 ms |
| 4,000 (repeat, profiled) | 2 | not comparable | 50 % within 5 s of the last send | | | |
| 2,000 | 1 | 50 / 90 / 114 ms | 100 % | 6 | 999 MB | 19 ms |
| 4,000 | 1 | 92 / 185 / 224 ms | 100 % | 11 | 1.8 GB | 41 ms |
| 8,000 | 1 | 1.3 / 13.5 / 14.9 s | 100 % | 288 | 4.8 GB | 114 ms |

**Two instances are worse than one here.** The same channel with no messages at
all (ping only) shows why: the cost is presence.

| Viewers, one channel, idle | Ping p95 / p99 | Received, uncompressed | Loop p99 | CPU avg / max |
|---|---|---|---|---|
| 1,000 | 0 / 2 ms | 4 MB/s | 116 ms | 10 / 131 |
| 2,000 | 98 / 849 ms | 23 MB/s | 199 ms | 26 / 173 |
| 3,000 | 327 / 794 ms | 72 MB/s | 377 ms | 55 / 260 |
| 4,000 | 238 / 555 ms | 70 MB/s (snapshots being dropped) | 343 ms | 62 / 244 |

A profile of the 4,000 step put 65 % of the instance's samples inside
`sendPresence` called from the cluster bus (57 % is the `writev` under it).
From the code (`server/src/ws/chat.ts`):

- every viewer gets the whole viewer list as a keyframe once 10 s have passed,
  and the other instance's 20 s refresh is enough to trigger one;
- the bus handler calls `sendPresence` directly, skipping the coalescer the
  local join path uses;
- chat from the other instance is delivered through the same ordered dispatch,
  so it waits behind those sends.

The first is the quadratic term. The other two are inferred as the reason two
instances fare worse; neither was tested by changing it.

## Everybody reconnecting

All sockets reset at once, back after 0.5 to 4 s, then the channel's latest
page. No voice seats.

| Sockets | Ready p50 / p95 / p99 | Back, with retries, p99 | CPU | Server errors |
|---|---|---|---|---|
| 500 to 2,000 | at most 1 / 25 / 81 ms | 81 ms | up to 32 | 0 |
| 4,000 | 2 / 16 / 22 ms | 22 ms | 53 | 0 |
| 6,000 | 199 / 448 / 513 ms | 5.9 s | 57 | 0 |
| 8,000 | 164 / 221 / 255 ms | 4.0 s | 54 | 0 |

From 6,000 about 3,300 to 3,700 first attempts got `ECONNRESET`: macOS caps the
accept queue at 128. All came back on retry. Linux has a much larger queue.

An earlier 8,000 run, in which the generator had also run out of ports
(`reconnect-generator-limited.json`), saw the breaker open, the pool at 22 of 22
with 24 waiting, 400 history 503s and 2,218 sockets closed 4401. The clean rerun
did not reproduce it. Worth knowing: a socket can be told 4401, a credential
error, while the real fault is the database.

With voice seats (`tools/reconnect-herd-harness`, real drain, 1 ms added to the
database): 1,000 sockets, 600 seats. All reconnected and resumed; ready p95
425 ms, seat resumed p95 2.0 s; pool 22 of 22 with 58 waiting at peak, longest
wait 24 ms; breaker closed.

## Voice join and leave (signalling only)

20 rooms, each seat held 8 s, 500 idle members plus the joiners.

| Joins/s | Members online | Welcome p50 / p95 / p99 | CPU | Sent, uncompressed | Pool busy / waiting |
|---|---|---|---|---|---|
| 5 | 578 | 5 / 44 / 44 ms | 3 | 1.7 MB/s | 0 / 0 |
| 10 | 648 | 4 / 190 / 1,089 ms | 5 | 3.7 MB/s | 15 / 0 |
| 20 | 788 | 4 / 11 / 400 ms | 8 | 9 MB/s | 5 / 0 |
| 40 | 1,068 | 5 / 9 / 12 ms | 24 | 25 MB/s | 3 / 0 |
| 80 | 1,628 | 2.0 / 7.4 / 7.9 s | 52 (event loop 85 % busy) | 80 MB/s | 22 / 26 |

Every join was welcomed. A profiled repeat of 80/s (p99 9.2 s) spent 62 % of
samples in socket writes. **The member count rose with the rate**, so this does
not separate the two; outbound bytes grew much faster than either.

## Baseline to beat

Same commands, same machine, with the new layer behind `--ws-url`. Re-run the
Node side in the same session: this laptop's load varies.

| Measure | Node, 2 instances |
|---|---|
| RSS per idle socket | 0.31 MB |
| 16,000 idle sockets | ping p99 9 ms, 10 % of a core per instance |
| Connecting | 4,000 new sockets in 1.9 to 2.7 s, 93 to 100 % of a core per instance |
| Fan-out, 1,000 viewers, 200 msg/s | p99 63 ms, 51 % of a core per instance |
| One channel, 2,000 viewers, 5 msg/s | p99 74 to 1,575 ms |
| One channel, 4,000 viewers, 5 msg/s | fails (p99 19 s) |

The last two are mostly the presence protocol. Fixing that in Node first is the
fair comparison: a rewrite that keeps the same frames sends the same bytes.

## What these numbers cannot tell us

- **Production capacity.** It runs on 4 shared-class vCPUs and 8 GB, both
  instances, Caddy and everything else included. An M5 Max core is considerably
  faster, so expect every CPU-bound limit to arrive earlier there.
- The cost of TLS, Caddy, Cloudflare, real network distance and slow clients.
- Real database latency (managed Postgres, about 1 ms) except in the herd run.
- Clerk verification on connect and reconnect.
- Media: nothing here touched an SFU, TURN or HLS.
- Behaviour over hours: no soak, no leak check, holds of 20 to 30 s.
- Real traffic mix: one scenario at a time.

## Staging: why it was not used, and what it needs

On 2026-12-24 `pqp-api-staging` could not serve: its database machine
(`pqp-db-staging-lite`, performance-2x, 4 GB, 1 GB volume) had been stopped
since 2026-09-23, so the API (shared-cpu-1x, 1 GB) crash-looped on boot. Its
build was `55335a459` (2026-11-18), 1,014 commits behind. `docs/STAGING.md`
still describes a 256 MB database.

To measure there:

1. Start the database machine and deploy main to staging (the last two manual
   deploys show as failed; their logs were not read).
2. Two API machines at performance-2x with 4 GB, `CLUSTER_BUS` and
   `VOICE_REGISTRY` on, `PG_POOL_MAX=22`, rate limiters lifted.
3. A load generator in the same region (performance-4x or larger), not a laptop.
4. Scale back and stop everything afterwards.

Cost, from Fly's list price for its cheapest region (performance-2x 4 GB
$66/month, about $0.09 an hour; `gru` is dearer and its price was not
retrieved): a six hour session is likely under $10. Leaving two such machines
running is at least $132 a month.
