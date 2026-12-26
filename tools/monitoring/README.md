# Event guardrails + live product monitoring

Everything added for `docs/plans/WATCH_PARTY_POSTMORTEM_2026-09-12.md` items
A4 and D2 (the event-window alert rules and dashboard), plus a second,
standing dashboard added later for day-to-day product gauges (online users,
voice by backend, watch party, infra basics) -- both read the same exporter.
The always-on monitoring this repo already runs (uptime, error rate, the SFU
box) is documented in [`docs/MONITORING.md`](../../docs/MONITORING.md) and is
**not** duplicated here.

The alert rules and `grafana-dashboard-event.json` are scoped to an event
window: install and enable them before a party per
[`docs/EVENT_RUNBOOK.md`](../../docs/EVENT_RUNBOOK.md). `grafana-dashboard-live.json`
is meant to stay up permanently instead, same posture as the always-on
dashboards in `docs/MONITORING.md`. It is fine to leave the exporter running
quietly all the time either way (it costs one `GET /api/admin/metrics` every
20s), even though the alert rules are meant to be imported/removed per event
rather than left firing forever -- see the `_comment` block at the top of
`grafana-alert-rules-event.json` for why.

**The exporter is not installed anywhere today.** Every `pqp_api_*` series
below, on either dashboard, exists only once `pqp-api-metrics-exporter.py` is
actually running on a box with a Prometheus textfile collector -- see
"Install" below. Until then those panels correctly read "No data".

| File | Role |
|---|---|
| `pqp-api-metrics-exporter.py` | Reads `GET /api/admin/metrics` (the `ready`, `runtime`, `voice`, `liveHls`, `cluster`, `users`, `servers`, `messages`, `activation`, `calls`, `streamQuality` and `product` blocks) every 20s and writes a node_exporter textfile, so readiness, Postgres latency, pool queue depth, seated count, sockets, voice-by-backend, HLS rung/session counts, the DB breaker state, the **activation funnel** (per-step cohort counts and step-to-step conversion), **the growth counters** (signups, messages by scope, call attempts/connects/refusals-by-reason and ring outcomes, watch-party starts/restarts and playlist rejections, and push delivery by platform/outcome) **and screen-share/watch-party video quality** (fps/bitrate/resolution buckets by role and transport, and WebRTC's own `qualityLimitationReason` for the presenter) become Prometheus series Grafana can alert and graph on over time, not just read as an instantaneous pull. Scrapes the endpoint repeatedly and dedups by the payload's own `instanceId` (`collect_admin_metrics_snapshots()`), merging the distinct per-replica snapshots (`merge_admin_metrics()`) into one correct, monotonic payload before `render()` runs -- no Caddy route or per-replica URL required; see "Replica-split metrics" below. Adding a field to `/api/admin/metrics` does not surface it here on its own -- `render()` hand-picks fields, so a new metric needs a line here too, and if the field is process-local it needs a merge rule too. |
| `grafana-dashboard-capacity.json` | Standing "pqp Capacity" dashboard (uid `pqp-capacity`): estimated vs measured SFU load and their ratio, admission refusals, CPU and memory per container and Caddy request rate and 5xx on the API box, and the API event-loop lag. Import and leave up. Built on `pqp_api_sfu_admission_*`, `pqp_api_event_loop_*`, Alloy's cAdvisor and Caddy scrapes (`tools/api-host/config.alloy`); see docs/MONITORING.md "Capacity gauges". |
| `grafana-alert-rules-capacity-gauges.json` | Always-on group `pqp-capacity`: "SFU admission estimate far above what the box carries" (estimated/measured above 2.5 for 15m while CPU is under 40%) and "API event loop stalled" (p99 above 200 ms for 5m). Windows are 3 minutes or more on purpose (the series land once a minute). |
| `grafana-dashboard-growth.json` | Standing "pqp Growth" dashboard: signups, messages by scope, call attempts/connect/failure-rate/refusals, ring outcomes, watch-party reliability, playlist rejections, push delivery. Import and leave up. |
| `grafana-dashboard-activation.json` | Standing "pqp Activation" dashboard: the new-user funnel (signup -> age gate -> handle -> first join -> first message -> first voice -> first watch party) as a bar-funnel for the 7- and 30-day signup cohorts, the headline signup -> first-message activation rate, step-to-step conversion, and conversion over time. Import and leave up. Built on `payload.activation`; see docs/MONITORING.md and `server/src/services/activation.ts`. |
| `grafana-alert-rules-growth.json` | Always-on alert rules: "call failure rate high" and "push failure rate high", each with a volume floor in the query so low traffic never pages. Unlike the event rules, meant to stay imported. |
| `grafana-alert-rules-activation.json` | One always-on rule: "activation funnel stalled at the age gate" -- fires only when signups keep arriving (> 20 in 7 days) while the first gated step after signup is near zero for an hour, i.e. a broken step rather than a slow week. Deliberately the only funnel alert: a conversion floor is a threshold guess with no day-0 baseline and would cry wolf. |
| `grafana-dashboard-voice-notes.json` | Standing "pqp Mensagens de voz" dashboard (uid `pqp-voice-notes`): a usage row (sent by scope and recorder, senders, length, first plays, listened share, refused requests) and a health row (oldest due job, queue depth, jobs settled and success rate, time to done, transcript status, speech budget). Built on `payload.voiceNotes`. Import and leave up. |
| `grafana-alert-rules-voice-notes.json` | Always-on group `pqp-voice-notes`: queue stuck, job failure rate high, speech budget exhausted, speech budget at 80%. |
| `grafana-alert-rules-moderation.json` | Always-on group `pqp-moderation`: a report open more than 12 hours (warning) and more than 20 hours (critical), on `pqp_api_reports_oldest_open_age_seconds`. The 24 hour rule; see "Report queue age" below. |
| `grafana-alert-rules-capacity.json` | Always-on group `pqp-capacity` (eight rules, thresholds are fractions of the core count where they can be): SFU CPU busy above 45% for 15m (warn) and 60% for 10m (critical), LiveKit participants above 240 for 5m, outgoing packet loss p95 above 0.5% for 1h, SFU transmit above 600 Mbit/s for 10m, API box root disk above 75% and memory above 75%, and a presence rule for the SFU trigger series. They read node exporter and LiveKit series, not the API exporter above. They hand over to `docs/SFU_RESIZE_RUNBOOK.md`. See "Capacity alerts" below. |
| `pqp-api-metrics.service` / `.timer` | The systemd timer that runs it. |
| `install.sh` | Idempotent installer for the box above. |
| `grafana-dashboard-rust.json` | Standing "pqp Rust" dashboard (uid `pqp-rust`): shadow comparisons, the two switches, who answered what and why, 5xx, time, memory and CPU beside the Node replicas. Reads the `api-rust` scrape in `tools/api-host/config.alloy`. |
| `grafana-alert-rules-rust.json` | Always-on group `pqp-rust`: an answer that differs from Node's, failures handed to Node, 5xx, taken out by Caddy, stale flags, memory. No data (which is OK) until the container runs. See `docs/plans/RUST_STEP_1_RUNBOOK.md`. |
| `grafana-alert-rules-event.json` | Grafana Alerting file-provisioning format: the 6 event-window alert rules (readiness false 60s, `/ready` postgres ms > 200 for 2m, pool queued > 20 for 60s, pool waits over 1 s (see "Pool waits" below), HLS rung deaths > 3 in 5m, API process restarted). Contact point `rafael-email`, same as every other alert in this repo's Grafana stack. |
| `grafana-dashboard-event.json` | Event-scoped "pqp Event" dashboard: sockets, seated, watching (see below), pool in-use/queued, DB latency, egress box CPU, HLS rungs/sessions, restarts, rung deaths. |
| `grafana-dashboard-live.json` | Standing "pqp Live" dashboard: online users, voice calls (mesh vs livekit), voice rooms by backend, largest/peak room size, watch party sessions/rungs (+ the same "no viewer count" note as the event dashboard), SFU box CPU, egress box CPU, DB pool + breaker, and the exporter's own scrape health. See "Live dashboard" below. |
| `test_exporter.py` | `unittest` coverage for the exporter's `render()` (payload dict in, Prometheus text out) -- the by-backend zero-default behaviour, the breaker gauge, that no viewer gauge is invented, and the activation funnel series (both cohort windows, the conversion gauges, and the zero-default when a step has no data) -- plus `collect_admin_metrics_snapshots()`'s `instanceId` dedup (alternating replicas, the `PQP_API_METRICS_MAX_SCRAPES` cap, a single-instance deployment, an older payload with no `instanceId`, partial scrape failures), the `PQP_API_METRICS_ENDPOINTS` override, and `merge_admin_metrics()`'s additive-vs-shared classification (`calls`/`pushDelivery` sum, `messages`/`activation`/`cluster` never double, `voice`/`liveHls`'s mixed fields land on the right side). Run with `python3 -m unittest tools/monitoring/test_exporter.py`. |

## Install

Runs on the self-hosted SFU box (`216.238.114.79`) alongside
`tools/sfu-monitoring/`, which already has Grafana Alloy and a textfile
collector -- no Alloy config change is needed, it just picks up the new
`pqp_api.prom` file the same way it already reads `pqp_sfu_*.prom`. It could
run anywhere else with Python 3 and egress to `api.pqp.gg`; the box is the
obvious choice because it is already always-on and already monitored for its
own liveness.

```bash
scp -r tools/monitoring root@216.238.114.79:/opt/
ssh root@216.238.114.79 'bash /opt/monitoring/install.sh'
# paste the token at the hidden prompt -- it is never typed on a command line
```

Do **not** run `ADMIN_METRICS_TOKEN=<value> bash install.sh`, over SSH or
locally: an env var set inline on a command like that lands in the local
shell's history and, on the remote box, is visible to anyone else on it via
`ps` for as long as the process runs. `install.sh` instead prompts for the
token with echo off when it has a real TTY, so pasting it interactively is
the normal path. Scripting the install non-interactively (no TTY to prompt
on) pipes the token over stdin instead, which keeps it out of argv on both
ends:

```bash
printf '%s\n' "$ADMIN_METRICS_TOKEN" | ssh root@216.238.114.79 'bash /opt/monitoring/install.sh'
```

(`$ADMIN_METRICS_TOKEN` there is a local shell variable read once from a
secrets manager or an already-hidden prompt, not typed as part of this
command.) A pre-created `/etc/pqp-api-metrics.env` (mode `0600`, see below)
works too and skips the prompt entirely.

`ADMIN_METRICS_TOKEN` is the same value set as a Fly secret on `pqp-api` (see
CLAUDE.md's env var table and `tools/admin-dashboard/README.md`) -- this
script is a second, read-only consumer of that one token, not a new secret.
Needed only on first install or to rotate; leaving the prompt blank (or
piping an empty line) leaves the existing `/etc/pqp-api-metrics.env` alone.

Check it is working:

```bash
ssh root@216.238.114.79 'systemctl is-active pqp-api-metrics.timer'
ssh root@216.238.114.79 'cat /var/lib/node_exporter/textfile_collector/pqp_api.prom'
```

`pqp_api_metrics_scrape_ok` is `1` on a healthy scrape and `0` on the last
failure (bad token, API unreachable); when it fails, every other gauge in the
file is dropped rather than left stale, so a broken exporter reads as "no
data" in Grafana rather than a confident wrong number.

## Replica-split metrics

The Vultr box runs `api-a` and `api-b` behind Caddy's round-robin load
balancer (`tools/api-host/Caddyfile`'s `(upstreams)` snippet), and each
replica holds its own in-memory counters -- `calls.*`,
`product.pushDelivery.*`, and the in-memory fields of `voice.*`/`liveHls.*`
all live in one process's memory and start at zero on that process's own
boot. Scraping the load-balanced `https://api.pqp.gg/api/admin/metrics` on a
timer means consecutive runs land on a random replica, so the single series
this exporter used to write bounced non-monotonically between each replica's
own count (observed: 26, 13, 26, 14, 27...). Prometheus reads every drop as a
counter reset, so `increase()`/`rate()` inflate wildly across it -- this
produced a false "call failure rate 20%" alert from a cluster that had
actually answered about 18 calls. DB-derived blocks (`users`, `messages`,
`activation`, `servers`, `cluster`) were never affected: every replica
queries the same Postgres and reports the same numbers regardless of which
one answers.

**The fix has no Caddy route in it.** A first attempt added `/_replica/a` /
`/_replica/b` routes to `tools/api-host/Caddyfile` meant to bypass the round
robin and pin straight to one container. It did not work in production --
every request to those routes returned the SPA's catch-all instead of the
metrics JSON, and there was no way to debug the live Caddy config from
outside the box. Those routes are gone.

**The actual fix: dedup by `instanceId`, no routing change required.**
`collect_admin_metrics_snapshots()` scrapes the ordinary, round-robined
`{PQP_API_URL}/api/admin/metrics` REPEATEDLY -- a fresh request each time,
exactly as unpredictably routed as before -- and keys each response by its
own top-level `instanceId`, a per-process UUID regenerated every boot
(`server/src/lib/bus.ts`'s `INSTANCE_ID`, carried on the payload as
`AdminMetrics.instanceId`). Keeping only the latest snapshot per distinct
`instanceId` and stopping once as many distinct ids have been seen as the
payload's own `instanceCount` claims turns a sequence of scrapes against ONE
unpredictable endpoint into one snapshot per live replica -- the same result
a per-replica route would have given, with no Caddy change at all. Bounded
by `PQP_API_METRICS_MAX_SCRAPES` (default 8) so a stuck load balancer or a
topology that never converges cannot spin this forever.

The collected snapshots are merged into one correct payload before
`render()` sees it, exactly as before. A payload with no `instanceId` at all
(an older API) is returned as the single snapshot with no repeated scrapes,
so a self-host or a deployment on an older build needs no config change and
gets byte-for-byte the same output as before.

`PQP_API_METRICS_ENDPOINTS` still exists as an OPTIONAL override
(comma-separated), for the rare deployment shape where each replica
genuinely has its own directly reachable URL. It is no longer the primary
mechanism -- most deployments should leave it unset and let the `instanceId`
dedup do the work.

**The merge itself is the part that has to be correct, not just present.**
`merge_admin_metrics()` in `pqp-api-metrics-exporter.py` classifies every
top-level block on the payload as one of:

- **ADDITIVE** -- process-local in-memory counters, summed across replicas:
  `calls`, `streamQuality`, `product.pushDelivery`, `product.pushSkipped`, `dbTx`, `dbQueries`,
  `readCache`, `presence`, and the in-memory counter fields of `voice.*` /
  `liveHls.*` (join/ring outcomes, push send outcomes, registry writes,
  roster frames, running egress/session counts, lifecycle totals).
  `streamQuality`'s bucket maps are three levels deep (role -> transport ->
  bucket); `deep_sum` recurses on nested dicts regardless of depth, so this
  needed no special case beyond adding the key to the policy table.
- **SHARED** -- DB-derived blocks, taken from one replica, never summed:
  `users`, `servers`, `messages`, `activation`, `acquisition`, `retention`,
  `cluster` (already a cross-instance sum via the `voice_instances`
  heartbeat table -- summing it again here would double it), `voice.rooms`/
  `.participants`/`.activeRooms` (already cluster-wide via the shared
  `voice_peers` registry when `VOICE_REGISTRY=postgres`, production's own
  posture), and `liveHls.uncleaned` (a `hls_sessions` table scan).
- **PER-INSTANCE health** -- `runtime`, `ready`, `sfu`: represent whichever
  replica answered first, not summed and not averaged.
- A per-process **high-water mark** (`voice.peakRoomSizeToday`,
  `liveHls.oldestSessionMinutes`, the batch coalescer's `maxBatch`/
  `flushMsP95`/`maxPending`) is neither summed nor taken from one -- the
  cluster's true peak is the larger of what each replica saw.

Anything on the payload not explicitly classified defaults to take-from-first
(safe against double-counting) and logs a one-line warning to stderr, so a
new counter added to `GET /api/admin/metrics` does not silently ride along
unclassified -- see the module docstring above `merge_admin_metrics()` for
the full policy tables and the source-file line citing each rule.
`test_exporter.py`'s `MergeAdminMetricsTests` pins the additive-vs-shared
distinction directly: two payloads with different `calls` counts and
identical `messages`/`activation` must sum the first and never double the
second.

`pqp_api_metrics_replicas_scraped` reports how many distinct instances (by
`instanceId`) this run actually collected a snapshot for (1 for a
single-replica deployment or an older API with no `instanceId`).
`pqp_api_metrics_instances_expected` is the `instanceCount` the payload
itself reported. Scraped less than expected means a partial collection --
one replica not answering, or a scrape budget that ran out before a second
instance ever showed up -- and does not blank the textfile, it just means
the numbers are one replica short until the other recovers.

## Alert rules

Import `grafana-alert-rules-event.json`: Alerting > Alert rules > "Import"
(or `POST` it to `/api/v1/provisioning/alert-rules` if you'd rather script
it). Replace the two placeholder datasource UIDs first -- the import dialog
also offers to remap them. Full reasoning for each threshold is in the
file's own `annotations.description` and in the postmortem's A4 row.

These are **event-scoped**, not part of the standing `pqp-api-logs` /
`pqp-sfu-box` groups that run forever: "API process restarted" fires on every
ordinary deploy, which is exactly the point during a freeze (A6, see
`docs/EVENT_RUNBOOK.md`) and exactly the noise you don't want the rest of the
time. Import before an event, pause or delete the `pqp-event-guardrails`
group after.

## Dashboard

Import `grafana-dashboard-event.json` the same way: Dashboards > New >
Import. It pulls from three places at once -- the new exporter above, the
existing `tools/sfu-monitoring` Prometheus series (egress box CPU), and Loki
log lines (restarts, HLS rung deaths) -- which is the point of an event
dashboard: the four postmortem panels that needed a genuinely new number
(sockets, seated, pool, DB latency, rungs) sit next to the ones that already
existed.

**"Watching" is a text panel, not a graph.** pqp does not count concurrent
HLS viewers anywhere server-side -- the playlist proxy is a stateless,
unauthenticated-per-request pull with no access log -- and inventing one would
mean touching `server/src/voice/hls-playlist-proxy.ts`, which is runtime
code and out of scope for a monitoring-only change. During a real event, read
the audience size off the stream itself (Twitch/YouTube), the way the
2026-09-12 postmortem's own ~200-watching figure was read. During a rehearsal,
`tools/watch-party-load/src/hls-audience.ts`'s own progress output and final
report are the closest thing pqp has to this number.

## Live dashboard

Import `grafana-dashboard-live.json` the same way: Dashboards > New > Import
(or script it with `POST /api/dashboards/db`, body `{"dashboard": <the JSON>,
"overwrite": true}`, same auth as any other Grafana API call against this
stack). 7-day default range, 1 minute refresh -- meant to be glanced at, not
an event war room (that's `grafana-dashboard-event.json`'s 3h/30s).

Gauges added to the exporter for this dashboard, all on top of the existing
ones (`pqp_api_sockets`, `pqp_api_voice_participants`,
`pqp_api_voice_active_rooms`, `pqp_api_hls_sessions`, `pqp_api_hls_rungs`,
`pqp_api_hls_orphans_stopped_total`, `pqp_api_ready_*`,
`pqp_api_metrics_scrape_ok`, `pqp_api_metrics_collected_seconds`, all
unchanged):

| Gauge | Reads | Notes |
|---|---|---|
| `pqp_api_users_online` | `cluster.sockets` | Closest thing to "people online" this payload has -- pqp has no field deduped by user; see the gauge's own HELP text. |
| `pqp_api_voice_participants_by_backend{backend}` | `voice.rooms[].participants` summed by `voice.rooms[].transport` | `backend` is `mesh` or `livekit`, both always emitted (0 when nobody is on that backend) so the stacked panel never reads "no data" just because a call ended. |
| `pqp_api_voice_rooms_by_backend{backend}` | Count of `voice.rooms[]` by `transport` | Same zero-default behaviour as above. |
| `pqp_api_voice_largest_room_now` | `voice.largestRoomNow` | |
| `pqp_api_voice_peak_room_size_today` | `voice.peakRoomSizeToday` | Resets on deploy and at Sao Paulo midnight, same as the field it reads. |
| `pqp_api_db_breaker_open` | `runtime.db.breaker.state` | `1` when `open` or `half-open`, `0` when `closed` (pitfall 17 in `CLAUDE.md`). |

**No `pqp_api_hls_viewers` and no `pqp_api_hls_active_sessions`.** pqp has no
server-side count of concurrent watch-party viewers anywhere -- same finding
as the event dashboard's "Watching" panel, carried over rather than invented;
see the comment above the `liveHls` gauges in `pqp-api-metrics-exporter.py`.
`pqp_api_hls_sessions` (already exported) is the only session count there is,
so a distinct "active sessions" gauge would just be a second name for the
same number.

## Voice notes (mensagens de voz)

`payload.voiceNotes` (PR #984, `server/src/services/voice-note-metrics.ts`) is
read from Postgres, so both replicas report the same numbers and the exporter
takes it from one. The one exception is `refusals`, counted in memory since
boot by whichever replica turned the request away: `_merge_voice_notes()` sums
it, like `calls`. An API older than the block simply has no `voiceNotes`, and
then the exporter emits no `pqp_api_voice_notes_*` series at all (nothing
logs "unclassified", nothing is written as a fake zero).

| Series | Reads |
|---|---|
| `pqp_api_voice_notes_minted{window}` | `usage.minted24h` / `minted7d` (a row exists, sent or not) |
| `pqp_api_voice_notes_sent{window,scope}` | `usage.byScope24h` / `byScope7d` (dm, group, server) |
| `pqp_api_voice_notes_sent_by_type{window,type}` | `usage.byContentType24h` / `7d` (`audio/mp4`, `audio/webm`, `audio/ogg`; no series for a type with no notes) |
| `pqp_api_voice_notes_senders{window}` | `usage.senders24h` / `senders7d` |
| `pqp_api_voice_notes_duration_seconds{window,stat}` | `usage.durationSeconds` (`stat` is `total` or `median`; no median series when nothing was sent) |
| `pqp_api_voice_notes_listens_24h`, `_listeners_24h` | `usage.listens24h`, `listeners24h` |
| `pqp_api_voice_notes_listened_share_7d` | `usage.listenedShare7d` (omitted when null) |
| `pqp_api_voice_notes_queue{kind,state}` | `health.queue` (`state`: queued, running, retrying, expired_leases) |
| `pqp_api_voice_notes_queue_oldest_seconds{kind}` | `health.queue.*.oldestQueuedSeconds` |
| `pqp_api_voice_notes_jobs_24h{kind,outcome}` | `health.jobs` (`outcome`: ok, skipped, failed) |
| `pqp_api_voice_notes_job_latency_seconds{kind,quantile}` | `health.jobs.*.p50Seconds` / `p95Seconds` (`quantile` 0.5, 0.95; omitted when null) |
| `pqp_api_voice_notes_transcripts_24h{status}` | `health.transcripts24h` |
| `pqp_api_voice_notes_budget_used_seconds`, `_budget_daily_seconds`, `_budget_refused`, `_budget_used_ratio` | `health.budget` (the ratio is omitted when the budget is 0) |
| `pqp_api_voice_notes_refusal_total{reason}` | `refusals`, the only counter; summed across replicas |

`kind` is `transcription` or `transcode`. Everything except the refusal
counter is a **rolling-window gauge** (24 h or 7 d, or "right now"): it falls
as old rows age out, so `rate()` and `increase()` are wrong on it. Use them
only on `pqp_api_voice_notes_refusal_total`.

The refusal counter is summed across replicas like `calls`, so it shares that
caveat: if a replica's scrape is missing for a run (see
`pqp_api_metrics_replicas_scraped`), the sum dips and `increase()` reads it as a
reset. It is a diagnostic panel, not an alert input.

**The failure-rate alert is on a 24 h window, on purpose and with a cost.**
Voice-note volume is far too low for a 1 h window to hold five settled jobs, so
anything shorter would either never reach the volume floor or flap on one bad
note. The price: the series is a rolling count, so after a fix the alert stays
firing until the failures age out of the 24 h window, and a failure that starts
now needs a few jobs to move the ratio. The queue-stuck rule is the fast signal
for a dead worker; this one catches a provider or ffmpeg that is up but
failing. If volume grows, add a 1 h `health.jobs` window to the API and switch
the rule to it.

### Deploying it (the orchestrator does this, in this order)

This is the three manual steps in the memory note
`pqp-metrics-pipeline-manual-steps`; none of them is in the API deploy. Do it
after the API carrying PR #984 is live (before that the block is absent and
every panel reads "No data", which is harmless).

1. Exporter onto the SFU box (from the repo root, after this PR is merged and
   checked out):

   ```bash
   scp tools/monitoring/pqp-api-metrics-exporter.py root@216.238.114.79:/tmp/pqp-api-metrics-exporter.py
   ssh root@216.238.114.79 'install -m0755 /tmp/pqp-api-metrics-exporter.py /usr/local/bin/pqp-api-metrics-exporter \
     && systemctl start pqp-api-metrics.service \
     && grep -c "^pqp_api_voice_notes" /var/lib/node_exporter/textfile_collector/pqp_api.prom'
   ```

   A count above 0 means the box exporter now emits the series. Do not rerun
   `install.sh`: it prompts for the admin token and the unit files are
   unchanged.

2. Dashboard and alert rules (Grafana API; `~/.config/pqp/grafana.env` has
   `GRAFANA_URL` and `GRAFANA_SA_TOKEN`):

   ```bash
   source ~/.config/pqp/grafana.env
   cd tools/monitoring

   # dashboard
   jq '{dashboard: (del(._comment) + {id: null}), overwrite: true}' grafana-dashboard-voice-notes.json \
     | curl -sS -X POST "$GRAFANA_URL/api/dashboards/db" \
         -H "Authorization: Bearer $GRAFANA_SA_TOKEN" -H 'Content-Type: application/json' -d @-

   # alert rules, one POST per rule, editable in the UI (X-Disable-Provenance)
   jq -c '.groups[] | .name as $g | .rules[] | . + {folderUID: "ffxfigbmjr2f4e", ruleGroup: $g}' \
       grafana-alert-rules-voice-notes.json \
     | while read -r rule; do
         printf '%s' "$rule" | curl -sS -X POST "$GRAFANA_URL/api/v1/provisioning/alert-rules" \
           -H "Authorization: Bearer $GRAFANA_SA_TOKEN" -H 'Content-Type: application/json' \
           -H 'X-Disable-Provenance: true' -d @-
         echo
       done
   ```

   Re-running the rule POSTs fails with a uid conflict; to update, `PUT
   /api/v1/provisioning/alert-rules/<uid>` instead. The dashboard is
   idempotent (`overwrite`).

3. Verify through the datasource before saying it is tracked:

   ```bash
   curl -sG "$GRAFANA_URL/api/datasources/proxy/uid/grafanacloud-prom/api/v1/query" \
     -H "Authorization: Bearer $GRAFANA_SA_TOKEN" \
     --data-urlencode 'query=pqp_api_voice_notes_queue_oldest_seconds'
   ```

   The dashboard lands at `$GRAFANA_URL/d/pqp-voice-notes`. The series arrive
   about a minute after step 1 (the timer ticks every 20 s, Alloy scrapes the
   textfile, remote-write adds a little).

## Report queue age (the 24 hour rule)

`payload.moderation.reports` carries `oldestOpenAgeSeconds` (0 when nothing is
open), `openOver12h` and `openOver24h` next to the old counts
(`server/src/services/report-queue.ts`). It is read from Postgres, so both
replicas agree and `moderation` stays a take-first block. An API older than the
field emits no series at all, and the rules treat no data as silence.

| Series | Reads |
|---|---|
| `pqp_api_reports_oldest_open_age_seconds` | `moderation.reports.oldestOpenAgeSeconds`, every queue |
| `pqp_api_reports_open{age}` | `open` (`age="all"`), `openOver12h`, `openOver24h` |

`grafana-alert-rules-moderation.json` is NOT imported anywhere yet. To import
it, after the API carrying this field is live and the exporter on the SFU box is
redeployed (same two steps as "Voice notes", "Deploying it": `scp` the exporter,
`systemctl start pqp-api-metrics.service`, then check
`grep -c "^pqp_api_reports" /var/lib/node_exporter/textfile_collector/pqp_api.prom`
is above 0):

```bash
source ~/.config/pqp/grafana.env
cd tools/monitoring
jq -c '.groups[] | .name as $g | .rules[] | . + {folderUID: "ffxfigbmjr2f4e", ruleGroup: $g}' \
    grafana-alert-rules-moderation.json \
  | while read -r rule; do
      printf '%s' "$rule" | curl -sS -X POST "$GRAFANA_URL/api/v1/provisioning/alert-rules" \
        -H "Authorization: Bearer $GRAFANA_SA_TOKEN" -H 'Content-Type: application/json' \
        -H 'X-Disable-Provenance: true' -d @-
      echo
    done
```

Verify through the datasource:
`query=pqp_api_reports_oldest_open_age_seconds` on
`$GRAFANA_URL/api/datasources/proxy/uid/grafanacloud-prom/api/v1/query`. To
prove a rule fires without waiting 12 hours, backdate a report on a staging
database, never production. The contact point is `rafael-email`; for the 24 hour
promise to hold overnight, point it at something that rings.

## Capacity alerts (added 2026-10-25)

`grafana-alert-rules-capacity.json` is the "make the trigger an alert" half of
the SFU decision in the 2026-10-22 capacity review: the home SFU stays on 4 vCPU
and a pre-approved upgrade to 8 vCPU waits behind written triggers, so the
triggers page instead of being remembered. The upgrade itself is
[`docs/SFU_RESIZE_RUNBOOK.md`](../../docs/SFU_RESIZE_RUNBOOK.md).

Group `pqp-capacity`, always on, meant to stay imported. Nothing here reads the
API exporter: every series is node exporter or LiveKit's own `:6789`, both
shipped by Alloy from the boxes.

| Rule | Expression, threshold, for |
|---|---|
| SFU CPU busy above 45% (warning) | `sum(rate(node_cpu_seconds_total{box="sfu-pqp",mode!="idle"}[5m])) / count(node_cpu_seconds_total{box="sfu-pqp",mode="idle"})` above 0.45 for 15m |
| SFU CPU busy above 60% (critical) | same expression above 0.60 for 10m |
| LiveKit participants above 240 | `max_over_time(livekit_participant_total{box="sfu-pqp"}[2m])` above 240 for 5m |
| Packet loss p95 above 0.5% | `histogram_quantile(0.95, ... livekit_packet_loss_percent_bucket{direction="outgoing"}[15m])` above 0.5 for 1h, only while more than 5000 samples landed in the window |
| SFU transmit above 600 Mbit/s | `rate(node_network_transmit_bytes_total{device="enp1s0"}[5m])` in Mbit/s above 600 for 10m |
| API box root disk above 75% | filesystem used percent on `box="api-vultr"` above 75 for 30m |
| API box memory above 75% | `100 * (1 - MemAvailable / MemTotal)` on `box="api-vultr"` above 75 for 10m |
| SFU trigger series missing | `sum(absent(...) or absent(...) ...)` over the node CPU, `enp1s0` transmit, `livekit_participant_total` and outgoing loss series, above 0 for 30m. Present because the rules above are `noDataState: OK`: without it a renamed interface would silence the transmit rule for good |

**Fractions on purpose.** The CPU rules divide by the core count (the number of
`mode="idle"` series), so resizing the SFU from 4 to 8 cores does not change
what "45%" means. The participants and transmit thresholds are absolute; the
runbook's "After" section says which to re-read after a resize.

**What already existed and is not repeated here**, checked against
`GET /api/v1/provisioning/alert-rules` on 2026-10-25: `sfu box: CPU above 85%
for 10m`, `sfu box: egress past 60% / 80% of the monthly allowance`, `sfu box:
load average above 6 for 10m`, `sfu box: root filesystem above 85%`, and `api and
egress boxes: root filesystem above 80%` (which already covers the egress box,
`box="sfu-hls"`, so there is no new egress disk rule; the API box gets an
earlier 75% rule because it grew about 2 GB a day in the review).

**Quiet by design.** `noDataState` and `execErrState` are `OK` on every rule: a
dead exporter or Alloy is the job of the existing "no metrics for 10m" rules,
and one missed scrape must not page. A single series vanishing while the
exporter lives is the eighth rule's job (30 minutes). Each rule has a `for` of 5 to 60 minutes,
and the packet loss rule also has a sample-count floor so a quiet hour cannot
trip it. No mute timing: a capacity trigger is valid at any hour.

**Packet loss, honestly.** LiveKit exports loss as a histogram of per-track loss
percent samples (`livekit_packet_loss_percent_*`, with `direction`) and as
counters (`livekit_packet_loss_total`, `livekit_packet_total`). The rule uses the
histogram because the trigger is worded as a p95. About 97% of samples are
exactly 0, so the p95 sits at 0 and moves only when more than 5% of tracks lose
more than 0.5%. A back-test on the 30 days before import found it sustained for
an hour about ten times, so expect it to fire now and then and read it as "look
at CPU and tx", not as a page. The alternative, the aggregate ratio of the two
counters, fired about six hours in the same 30 days.

Import (the pattern from the voice notes section, one POST per rule, editable in
the UI; the rule bodies need `folderUID` and `ruleGroup` added, and the folder
uid below is the one every `pqp-*` group already uses):

```bash
set -a; . ~/.config/pqp/grafana.env; set +a
cd tools/monitoring
jq -c '.groups[] | .name as $g | .rules[] | . + {folderUID: "ffxfigbmjr2f4e", ruleGroup: $g}' \
    grafana-alert-rules-capacity.json \
  | while read -r rule; do
      printf '%s' "$rule" | curl -sS -X POST "$GRAFANA_URL/api/v1/provisioning/alert-rules" \
        -H "Authorization: Bearer $GRAFANA_SA_TOKEN" -H 'Content-Type: application/json' \
        -H 'X-Disable-Provenance: true' -d @-
      echo
    done
```

A second run fails with a uid conflict; update with
`PUT /api/v1/provisioning/alert-rules/<uid>`. Check afterwards that all eight
show under group `pqp-capacity` in Alerting.

## Pool waits (added 2026-10-01)

`runtime.poolWait` on `GET /api/admin/metrics` (`server/src/lib/pool-wait.ts`)
is how long each Postgres checkout waited for a connection, as a per-minute
histogram over the last hour, and `runtime.wsAuth` is the WebSocket arrival
gate. `runtime` is per process and the merge takes it from the first replica,
which is wrong for this: a reconnect herd lands on the ONE replica that stayed
up. So `pool_wait_across()` combines every scraped snapshot (max of each wait
and peak, sum of the waits over a second) and `render()` emits:

| Series | Meaning |
|---|---|
| `pqp_api_pool_wait_p95_ms_5m` / `pqp_api_pool_wait_max_ms_5m` | p95 and longest wait for a connection, last 5 min, worst replica |
| `pqp_api_pool_waited_over_1s_5m` | checkouts that waited more than 1 s, last 5 min, summed: the one a person felt |
| `pqp_api_pool_peak_busy_5m` / `pqp_api_pool_peak_waiting_5m` | the pool's busy and queue peaks, last 5 min, worst replica |
| `pqp_api_ws_auth_peak_queued` / `pqp_api_ws_auth_overflowed` | the arrival gate's deepest queue and its fail-open count, since process start |

All of them are omitted (not zero) against an API older than the field. New in
the JSON here, **not imported anywhere yet**: the "Pool wait (5 min, worst
replica)" panel on `grafana-dashboard-event.json` and the
`pqp-event-pool-felt-wait` rule in `grafana-alert-rules-event.json` (more than
5 waits over 1 s in 5 minutes, NoData OK, window 3m per the rule about 1/min
series in `docs/MONITORING.md`). The three manual steps below apply: redeploy
the exporter on the SFU box after the API change is live, then import the
panel and the rule.

## What still needs a human, every time

- Datasource UIDs in all three JSON files are placeholders (`<PROMETHEUS_DATASOURCE_UID>`,
  `<LOKI_DATASOURCE_UID>`) -- nothing here is provisioned from the repo, matching
  every other dashboard and alert group in `docs/MONITORING.md`: the Grafana UI
  is the source of truth once imported, and these files are the starting point.
  On this stack today those resolve to the Grafana Cloud built-ins, uid
  `grafanacloud-prom` and `grafanacloud-logs` -- the import dialog's own
  "remap datasource" step is still the way to set them, this is just a
  shortcut for finding the right ones.
- The exporter has to actually be running before the three Prometheus-backed
  alert rules mean anything; `noDataState: Alerting` on those three is
  deliberate (treat "the exporter died" the same as "the API is unhealthy"),
  which is also why it is worth glancing at `pqp_api_metrics_scrape_ok` once
  at T-1h per the runbook. The same is true of every panel on the live
  dashboard, all the time, not just around an event -- it is only as good as
  whether the exporter's systemd timer is still active on whichever box runs
  it.
