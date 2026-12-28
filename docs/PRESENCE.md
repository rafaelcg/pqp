# Channel presence

Who is looking at a channel right now. This is the behaviour another
implementation of the live layer has to match. It describes the server with
`presence_lean_fanout` **on**; the last section says what differs with it off.
Code: `server/src/ws/chat.ts` (`sendPresenceLean`) and
`server/src/ws/presence-cluster.ts`. Online / idle / invisible is a different
question (`server/src/ws/status.ts`), and voice rosters are a different
mechanism; neither is described here.

## Rules

1. A viewer is a socket that sent `join-channel` or `thread-join` and passed the
   channel's access check. Only viewers of a channel receive its presence.
   Losing access removes the socket at once, and a socket removed before its
   first list goes out never gets one.
2. The list is per account: two tabs are one entry, and closing one removes
   nobody.
3. An invisible person is filtered out where an instance builds its own list, so
   they are in no frame and never cross the bus. They still receive presence.
4. A join or leave shows everywhere within a second: at most 250 ms before it is
   published and at most 500 ms before the receiving instance sends.

## To clients

Frames and the receiver rule: `presenceUpdateSchema` and `presenceDeltaSchema`
in `packages/shared/src/chat.ts`. Neither changed.

Changes to a channel are folded into a window sized by its local viewers: 50 ms
up to 20, 250 ms up to 100, 500 ms above. When it closes, the instance compares
the merged list with the last one it sent:

| Socket | List unchanged | List changed |
|---|---|---|
| Holds no list (just joined, or its last one was dropped) | whole list, same `seq` | whole list, new `seq` |
| Declared `presence-delta` | nothing, or the safety net below | delta |
| Did not declare it | nothing | whole list |

- `seq` goes up only when the list changed. A socket gets one frame per window.
- A whole list is skipped for a socket with more than 1 MB queued, which then
  counts as holding none. A delta is never skipped.
- As a safety net, a `presence-delta` socket whose list is older than 10 s gets a
  whole list, changed or not and in place of any delta, oldest first, up to about 512 KB of lists per window. That is
  everybody in a small channel and one or two sockets in a channel of thousands.
- Every 20 s each occupied channel is compared again, which finds what no event
  reports (somebody going invisible) and serves sockets still owed a list.

## Between instances

Each instance publishes only its own visible viewers; everybody merges. Two
topics on the cluster bus:

| Topic | Payload | When |
|---|---|---|
| `chat.presence` | `{channelId, kind, users, seq?, v: 2}` | `kind: "update"`: first viewer here, answered by the others with `kind: "refresh"`, which is never answered. No users and no `seq` withdraws the instance |
| `chat.presence-delta` | `{kind: "delta", channelId, seq, size, joined?, left?}` | something changed, folded into a window of at most 250 ms |
| | `{kind: "digest", channels: [[channelId, seq, size]]}` | every 20 s, every channel this instance has announced |
| | `{kind: "resync", channelId, to}` | the receiver is out of step with instance `to`, which answers with a whole `refresh` |

- A receiver applies a delta when `seq` is the one it holds plus 1 and `size`
  matches afterwards. Otherwise it keeps showing what it had and asks for a
  resync, or forgets the contribution if it has no viewers there.
- A digest renews every contribution it names correctly. One it does not name is
  dropped: the withdrawal was lost.
- A contribution nobody renews for 60 s is dropped. That is the only thing that
  removes a killed instance's viewers, so they can linger for up to 80 s.
- A draining instance publishes its last departures before it closes the bus.
- `chat.presence` without `v` comes from a build that cannot read deltas. While
  one has been heard in the last 60 s, changes are published as whole lists.
- Bus handlers only record and ask for a window. They never send to sockets,
  because chat from the other instance waits behind them.

## With the flag off

Every join and leave publishes the instance's whole list and the other answers
with its own; each such frame is sent on to every viewer at once, outside the
window, as a delta even when it is empty; and once 10 s have passed the next
frame is the whole list for everybody, which the 20 s refresh is enough to
trigger. Both dialects are always understood, so the flag may differ between
instances for a moment.

## Measured

2026-12-24, one Mac, two API instances with `CLUSTER_BUS` and `VOICE_REGISTRY` on
Postgres, one channel, 5 messages a second, `ws_shared_deflate` off. Scenario 2
of `tools/load-baseline` (PR #1868). One run per cell on a laptop other work was
sharing, so read the size of the difference, not the digits: an earlier run with
the flag on had p99 91, 151 and 296 ms in the first table.

Message delivery p50 / p99, CPU as percent of a core per instance, and presence
received by all clients (uncompressed) in the 25 s measured, starting 5 s after
the last viewer joined:

| Viewers | Flag | p50 / p99 | Delivered | CPU | Presence |
|---|---|---|---|---|---|
| 1,000 | off | 28 / 115 ms | 100 % | 11 | 182 MB |
| 1,000 | on | 32 / 154 ms | 100 % | 4 | 1 MB |
| 2,000 | off | 865 ms / 19.3 s | 90 % | 42 | 1,251 MB |
| 2,000 | on | 53 / 633 ms | 100 % | 6 | 1 MB |
| 4,000 | off | 1.9 / 11.1 s | 47 % | 85 | 3,805 MB |
| 4,000 | on | 104 / 423 ms | 100 % | 10 | 1 MB |

The same with 10 viewers a second leaving and coming back a second later, after
the joins had settled for 30 to 40 s (measured just before old lists were also
repeated in quiet channels, which adds at most 512 KB per 20 s to a big one). A viewer who is away misses messages, so
99.6 % is everything at 4,000:

| Viewers | Flag | p50 / p99 | Delivered | CPU | Presence |
|---|---|---|---|---|---|
| 1,000 | off | 55 / 118 ms | 98.4 % | 15 | 263 MB |
| 1,000 | on | 23 / 66 ms | 98.5 % | 6 | 61 MB |
| 2,000 | off | 81 / 369 ms | 99.2 % | 31 | 896 MB |
| 2,000 | on | 36 / 82 ms | 99.2 % | 10 | 108 MB |
| 4,000 | off | 291 ms / 5.4 s | 50 % | 138 | 4,112 MB |
| 4,000 | on | 66 / 187 ms | 99.6 % | 18 | 201 MB |

Clients that never declared `presence-delta` (every Android build so far) still
get a whole list per change and are now the largest cost: with 20 % of them at
2,000 viewers and the same churn, 1.9 GB with the flag on (12.3 GB off).
