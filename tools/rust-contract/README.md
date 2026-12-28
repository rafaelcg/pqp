# Node against Rust

| Command | Asks |
|---|---|
| `eval.mts <group>` | May Rust answer this group? All of the below for one group, a scorecard, pass or fail |
| `run.mts` | Do both give the same answers, byte for byte? |
| `run.mts --only changed` | Demoted, kicked, banned: does Rust know at once, as the Node that did it does? |
| `mutants.mts` | Would `run.mts` notice if they did not? |
| `rehearsal.mts [group]` | Does anybody notice when things break, with production's Caddyfile? |
| `tls.mts` | Do both check the database's certificate alike? |
| `step3.mts` | Does Node still answer step 3's next cases as written? Node alone, until Rust serves them |

The groups are `settings` (roles, invites, bans) and `config` (the fun, onboarding
and voice configs). `run.mts` and `mutants.mts` run every group unless told
`--group <group>`; `rehearsal.mts` runs `settings`.

## The eval

```bash
pnpm --filter @pqp/shared build && pnpm --filter @pqp/server build
cargo build --release -j4 --manifest-path rust/Cargo.toml -p pqp-server
node tools/rust-contract/eval.mts settings
```

About 30 minutes on a quiet laptop for `config` and 45 for `settings`. It needs `caddy`, `openssl` and Postgres 17
(`PG_BIN`), starts everything itself on free ports, and removes it afterwards.

### On Linux, as production is

```bash
node tools/rust-contract/linux.mts settings
```

Needs only Docker and Node here. Linux builds of Node, Rust, Caddy and Postgres
(`linux.Dockerfile`), with no network. The first build takes a while and uses
two CPUs. Docker's disk needs a few GB free. Exit codes are the eval's. `--smoke --mutant "<part of a name>"` asks
only whether every part runs.

A virtual machine does not see work on the computer around it, so `linux.mts`
measures that too and the same limit holds for both. On a Mac it is still not
production: ARM and not x86, a virtual machine's CPUs and network, the database
on the same box, and no limit of one CPU and 256 MB on Rust.

**No group goes live without a PASS here.** The limits and their reasons are in
`eval-limits.mts`, and were written before the first measurement. A limit is not
moved to let a result through.

- Exit 0 is a pass, 1 a fail, 2 "not measured": the machine was busy with other
  work. It waits for quiet, and throws away a round that somebody else's work
  got into, without looking at who it helped. The same for a figure that one step
  of the clock it was read from could have turned around (`NOT MEASURED` on its
  line).
- What Postgres spends and is asked is counted with one server running at a time,
  for a minute each: everything that either does by itself comes round within one.
- `same` means the rounds do not agree on who won. `not in every round` means
  that the middle round passes and another one does not, or the other way round.
- `--against-itself` puts Node in both seats. Asked directly, what is left is
  noise. Through Caddy it is not: `now` has two Node replicas, as production
  does, and the other seat has one process.

### Adding a group

An entry in `eval-groups.mts` and in `rehearsal.mts`, its phases in `run.mts`, its
planted bugs in `mutants.mts`, and its Caddy rule, named as its flag is. What later groups need that is not here yet:

| Group | Missing |
|---|---|
| Other quiet reads (step 3) | Requests without an account, public cache headers, redirects to storage |
| Settings writes (4) | Two copies of one database, the same writes to each, then every table compared, with ids and times mapped; the same frames on the bus; two writes at once on one row; what is left when the server is killed half way |
| Worker (5) | A list of what each side would delete or send, compared without doing it; one owner per job when both run |
| Messages (6) | Mixed reads and writes with a real history; a stand-in for storage, push and moderation that records what it was asked |
| Accounts (7) | Every table a deletion touches, compared; a stand-in for Clerk's webhooks |
| Sockets (9) | Recorded sessions replayed: the same frames in the same order for every person, over two processes; memory for each socket; the time from one person sending to the last receiving; a reconnect herd. `tools/load-baseline` measures the last three and speaks only the public protocol |
| Voice (10), watch party (11) | Real calls and a real stream: web, iOS and Android across both backends. A laptop cannot give this verdict |
