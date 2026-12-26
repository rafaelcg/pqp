/**
 * THE EVAL: may Rust answer this group of endpoints yet?
 *
 *   pnpm --filter @pqp/shared build && pnpm --filter @pqp/server build
 *   cargo build --release --manifest-path rust/Cargo.toml -p pqp-server
 *   node tools/rust-contract/eval.mts settings     (or: config)
 *
 *     --only answers,bugs,speed,failure   some of the four parts; no verdict then
 *     --rounds 5   --out file.json   --wait 15  (minutes, for a quiet machine)
 *     --rust-pool 8     Rust with another pool than Node's
 *     --against-itself  Node in both seats: what is left is the noise
 *
 * Four parts: the same ANSWERS (`run.mts`), the planted BUGS that prove the
 * comparison sees something (`mutants.mts`), SPEED and what it costs, and
 * FAILURE. The limits, and why, are in `eval-limits.mts`; the groups are in
 * `eval-groups.mts`.
 *
 * Fair: production builds, Node with NODE_ENV=production, one Postgres and one set of
 * rows, the same pool size, limiters and token checks on both, every cache on.
 * Rust gets one worker thread, because compose gives it one core; Node is the
 * one process it always is. Every round starts new processes and warms them up,
 * and within a round the two take turns, level by level. What each costs the
 * database is counted with that one server running and nothing else.
 *
 * It starts its own Postgres in a temporary folder, on free ports, and leaves
 * nothing behind. `PG_BIN` names other binaries. It needs `caddy` and `openssl`.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { Agent, request as httpsRequest } from "node:https";
import { createRequire } from "node:module";
import { cpus, release, tmpdir } from "node:os";
import { join } from "node:path";
import { makeCertificate, writeCaddyfile } from "./caddy.mts";
import { CLERK_SECRET, startClerk } from "./clerk.mts";
import { GROUPS, tokenOf } from "./eval-groups.mts";
import {
  BUSY_BEFORE,
  GENERATOR_BUSY,
  judge,
  LIMITS,
  LONGEST_WHEN_KILLED_MS,
  median,
  MEMORY_CEILING_MB,
  WRONG_UNDER_LOAD,
  WRONG_WHEN_KILLED,
  type Judged,
  type Limit,
} from "./eval-limits.mts";
import { drive } from "./eval-load.mts";
import { busySince, clock, cores, family, familySpent, hostUnseen, STEP, usage, type Used } from "./meter.mts";
import {
  blankedDotenv,
  freePort,
  launch,
  REPO,
  running,
  send,
  sleep,
  SLOW_MS,
  start,
  startRelay,
  until,
  type Api,
} from "./process.mts";

const { Client } = createRequire(join(REPO, "server/package.json"))("pg") as typeof import("pg");
const option = (name: string) => {
  const at = process.argv.indexOf(`--${name}`);
  return at > 0 ? process.argv[at + 1] : undefined;
};
const group = GROUPS[process.argv[2] ?? ""];
if (!group) throw new Error(`which group? ${Object.keys(GROUPS).join(", ")}`);
const PARTS = option("only")?.split(",") ?? ["answers", "bugs", "speed", "failure"];
/**
 * Does every part start, measure and clean up? One short round of each, on a
 * machine as busy as it is: the numbers are never a result.
 */
const SMOKE = process.argv.includes("--smoke");
const ROUNDS = SMOKE ? 1 : Number(option("rounds") ?? 5);
/** Plant only the bugs with this in their name. */
const MUTANT = option("mutant");
const AGAINST_ITSELF = process.argv.includes("--against-itself");
/** What each API replica has in production (docs/DB_RUNBOOK.md §3). */
const POOL = 32;
const RUST_POOL = Number(option("rust-pool") ?? POOL);
const RUST = process.env.PQP_SERVER_BIN ?? join(REPO, "rust/target/release/pqp-server");
const PRELOAD = join(REPO, "tools/rust-contract/clerk-preload.mjs");

if (hostUnseen && (PARTS.includes("speed") || PARTS.includes("failure"))) {
  console.log("NOT MEASURED: in a container, other work on the computer cannot be seen. Start it with linux.mts");
  process.exit(2);
}
/** Minutes to wait, in all, for other work on this machine to finish. */
const PATIENCE = Number(option("wait") ?? 15);
setTimeout(() => {
  console.error("too long: giving up");
  process.exit(2);
}, (60 + PATIENCE) * 60_000).unref();

// -------------------------------------------------------------- the database

const DIR = mkdtempSync(join(tmpdir(), "pqp-eval-"));
const PG_BIN = process.env.PG_BIN ?? "/opt/homebrew/opt/postgresql@17/bin";
const pg = (bin: string, ...args: string[]) => execFileSync(join(PG_BIN, bin), args, { stdio: "ignore" });
const pgPort = await freePort();
const DATA = join(DIR, "pg");
process.on("exit", () => {
  for (const api of running) api.child.kill("SIGKILL");
  try {
    pg("pg_ctl", "-D", DATA, "-m", "immediate", "stop");
  } catch {
    // It never started.
  }
  rmSync(DIR, { recursive: true, force: true });
});
process.on("SIGINT", () => process.exit(130));
process.on("SIGTERM", () => giveUp("it was told to stop"));
process.on("uncaughtException", (error) => {
  console.error(error);
  giveUp("it fell over");
});

pg("initdb", "-D", DATA, "-U", "eval", "--auth=trust", "-E", "UTF8", "--locale=C");
appendFileSync(
  join(DATA, "postgresql.conf"),
  `port=${pgPort}\nlisten_addresses='127.0.0.1'\nunix_socket_directories=''\nmax_connections=300\n` +
    `shared_buffers=256MB\nautovacuum=off\nshared_preload_libraries='pg_stat_statements'\n`,
);
pg("pg_ctl", "-D", DATA, "-l", join(DIR, "pg.log"), "-w", "start");
const pgPid = Number(readFileSync(join(DATA, "postmaster.pid"), "utf8").split("\n")[0]);
const pgUrl = (user: string, database: string) => `postgres://${user}@127.0.0.1:${pgPort}/${database}`;

// --------------------------------------------------------------- the servers

const clerk = await startClerk();
const LIMITERS = ["ANON", "API", "SOCKET", "WRITE", "OPERATOR"];
const environment = {
  ...blankedDotenv(),
  NODE_ENV: "production",
  LISTEN_HOST: "127.0.0.1",
  CLERK_SECRET_KEY: CLERK_SECRET,
  CORS_ALLOWED_ORIGINS: "https://pqp.gg",
  CLUSTER_BUS: "postgres",
  TRUST_PROXY: "true",
  APP_VERSION: "eval",
  // The limiters run on both sides; one laptop would only be over the numbers.
  ...Object.fromEntries(
    LIMITERS.flatMap((name) => ["CAPACITY", "REFILL"].map((what) => [`RATE_LIMIT_${name}_${what}`, "1000000000"])),
  ),
};
const startNode = (name: string, url: string, port?: number) =>
  start(name, "node", ["--import", PRELOAD, "dist/index.js"], {
    ...environment,
    DATABASE_URL: url,
    PG_POOL_MAX: String(POOL),
    VOICE_REGISTRY: "postgres",
    WORKER_MODE: "api",
    CONTRACT_CLERK_URL: clerk.url,
  }, port);
const startRust = (name: string, url: string, nodes: Api[], live: boolean, port?: number) =>
  AGAINST_ITSELF
    ? startNode(name, url, port)
    : start(name, RUST, [], {
        ...environment,
        // It only looks at this at boot, and in production it refuses the test
        // hook below. Nothing it does for a request depends on it.
        NODE_ENV: "development",
        DATABASE_URL: url,
        PG_POOL_MAX: String(RUST_POOL),
        TOKIO_WORKER_THREADS: "1",
        CLERK_API_URL: clerk.url,
        NODE_UPSTREAMS: nodes.map((node) => `127.0.0.1:${node.port}`).join(","),
        [group.flag]: String(live),
      }, port);

/** Caddy with production's file, with or without the rule for Rust. */
async function startCaddy(name: string, nodes: Api[], rust: Api | null) {
  const dir = join(DIR, name);
  mkdirSync(join(dir, "rust"), { recursive: true });
  makeCertificate(dir);
  if (rust) writeFileSync(join(dir, "rust/on.caddy"), `import ${group.flag.toLowerCase()}\n`);
  const https = await freePort();
  const file = writeCaddyfile(dir, {
    nodes: nodes.map((node) => node.port),
    rust: rust?.port ?? 1,
    https,
    metrics: await freePort(),
    admin: await freePort(),
  });
  const api = await launch(name, "caddy", ["run", "--config", file], { HOME: dir }, https);
  await until(name, 20_000, async () => {
    if (!running.has(api)) throw new Error(api.lines.slice(-5).join("\n"));
    return ask(https, wanted[0]!).then((answer) => answer.status > 0, () => false);
  });
  return api;
}
async function stopAll(): Promise<void> {
  const all = [...running];
  for (const api of all) api.child.kill("SIGKILL");
  await Promise.all(all.map((api) => api.exited));
}

// -------------------------------------------------------------- what is asked

interface Wanted {
  path: string;
  headers: Record<string, string>;
  status: number;
  body: string;
  request: string;
}
const tokens = new Map(group.people.map((who) => [who, tokenOf(who)]));
const wanted: Wanted[] = group.asks.map((one, index) => {
  const address = `203.0.113.${(index % 250) + 1}`;
  const headers = {
    host: "api.pqp.gg",
    authorization: `Bearer ${tokens.get(one.who)}`,
    "cf-connecting-ip": address,
    "x-forwarded-for": address,
  };
  const lines = Object.entries(headers).map(([name, value]) => `${name}: ${value}\r\n`);
  return {
    ...one,
    headers,
    body: "",
    request: `GET ${one.path} HTTP/1.1\r\n${lines.join("")}\r\n`,
  };
});

const agent = new Agent({ keepAlive: true });
/** One patient request through Caddy, for the failures. */
function ask(port: number, one: Wanted): Promise<{ status: number; body: string }> {
  return new Promise((done, fail) => {
    const req = httpsRequest(
      { host: "127.0.0.1", port, servername: "api.pqp.gg", rejectUnauthorized: false, agent, path: one.path, headers: one.headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("error", fail);
        res.on("end", () => done({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }));
      },
    );
    req.setTimeout(60_000, () => req.destroy(new Error("nothing for a minute")));
    req.on("error", fail);
    req.end();
  });
}

// --------------------------------------------------------------- measuring it

/**
 * CPU seconds one process used in between; for Postgres, its children too.
 * Process by process: a connection that closed takes its whole past with it,
 * and a difference of sums would go down.
 */
function spent(before: Map<number, Used>, after: Map<number, Used>, pid: number): number {
  let sum = 0;
  for (const [one, { parent, cpu }] of after) {
    if (one === pid || (pid === pgPid && parent === pgPid)) sum += cpu - (before.get(one)?.cpu ?? 0);
  }
  return sum;
}
/** `busySince`, or the end of the run: a meter that stops is not a quiet machine. */
function others(before: ReturnType<typeof clock>, ours = 0): number {
  return busySince(before, ours) ?? giveUp("the computer around this virtual machine could not be measured");
}
/** A process that cannot be read would cost nothing and weigh nothing, and pass. */
function readable(used: Map<number, Used>, pids: number[]): void {
  const lost = pids.filter((pid) => !((used.get(pid)?.rss ?? 0) > 0));
  if (lost.length > 0) giveUp(`CPU and memory of process ${lost.join(", ")} could not be read`);
}
/** Other people's work on this laptop. Waits for it to calm down, and gives up rather than guess. */
const rounds: Round[] = [];
/** What there is, for whoever wants to look, and no verdict. */
function giveUp(why: string): never {
  if (rounds.length > 0) speed(rounds);
  print();
  save();
  console.log(`\nNOT MEASURED: ${why}. ${rounds.length} of ${ROUNDS} speed rounds were done`);
  process.exit(2);
}
let patience = PATIENCE * 60_000;
async function quiet(): Promise<number> {
  const deadline = Date.now() + patience;
  for (let said = false; ; ) {
    const before = clock();
    await sleep(3_000);
    const busy = others(before);
    if (SMOKE || busy <= BUSY_BEFORE) {
      patience = Math.max(0, deadline - Date.now());
      return busy;
    }
    if (Date.now() > deadline) {
      giveUp(`the machine is ${percent(busy)} busy with other work`);
    }
    if (!said) console.log(`  waiting: the machine is ${percent(busy)} busy with other work`);
    said = true;
  }
}

/**
 * Other people's work while ours goes on. Once a second, because a server that
 * is killed takes the account of its time with it.
 */
async function watchOthers(): Promise<() => Promise<number>> {
  const [from, own, began] = [clock(), process.cpuUsage(), performance.now()];
  let [last, ours] = [await usage(), 0];
  let going = true;
  const look = async () => {
    const now = await usage();
    ours += [...[...running].map((api) => api.child.pid!), pgPid].reduce((sum, pid) => sum + spent(last, now, pid), 0);
    last = now;
  };
  const watching = (async () => {
    for (; going; await sleep(1_000)) await look();
  })();
  return async () => {
    going = false;
    await watching;
    await look();
    const { user, system } = process.cpuUsage(own);
    const seconds = (performance.now() - began) / 1000;
    return others(from, (ours + (user + system) / 1e6) / seconds / cores);
  };
}

const percent = (share: number) => `${Math.round(share * 100)}%`;
const show = (value: number) =>
  value >= 1000 ? Math.round(value).toLocaleString("en") : value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2);

/**
 * `node` and `rust` are asked directly. `today` is what production does,
 * `next` is what it would do with the flag on, and `off` with the rule in place
 * and the flag off: through Rust, to Node, and back.
 */
type Seat = "node" | "rust" | "today" | "next" | "off";
const SEATS: Seat[] = ["node", "rust", "today", "next", "off"];
/** 1,000 a second is far more than this group will ever see. */
const PACED = "1,000/s";
const LEVELS: { name: string; connections: number; rate?: number }[] = [
  { name: PACED, connections: 64, rate: 1_000 },
  { name: "1 at a time", connections: 1 },
  { name: "8 at a time", connections: 8 },
  { name: "32 at a time", connections: 32 },
  { name: "128 at a time", connections: 128 },
];
const LEVEL_MS = SMOKE ? 500 : 2_000;
/**
 * For `databaseCost`. Whole cycles of whatever happens by itself: Node reads an
 * account again every 60 s, and its age gate, like Rust its accounts, every 30.
 */
const WINDOW_MS = SMOKE ? 2_000 : 60_000;
const FULL = LEVELS.slice(-2).map((level) => level.name);

interface Measured {
  p50: number;
  p95: number;
  p99: number;
  rps: number;
  /** Milliseconds of CPU for 1,000 requests: every process on the way, the database apart. */
  cpu: number;
  /** What `cpu` can be wrong by: a step of the clock for every process in it. */
  cpuStep: number;
}
type Round = {
  levels: Record<string, Record<Seat, Measured>>;
  idle: Record<"node" | "rust", number>;
  loaded: Record<"node" | "rust", number>;
  connections: Record<"node" | "rust", number>;
  /** `databaseCost`, which says more about each. */
  database: Record<"node" | "rust", DatabaseCost>;
  others: number;
};
interface DatabaseCost {
  /** For 1,000 requests: milliseconds of Postgres's CPU, and what one step of the clock would be. */
  cpu: number;
  step: number;
  queries: number;
  statements: { calls: number; query: string }[];
  others: number;
}

const problems: string[] = [];

/**
 * What one server costs the database, over long enough to count.
 *
 * It is alone, so that whatever a Postgres process does that is not Postgres's
 * own (or ours) is done for it, connections that it opens and closes included.
 */
async function databaseCost(admin: import("pg").Client, seat: "node" | "rust"): Promise<DatabaseCost> {
  await quiet();
  const user = seat === "node" ? "node_a" : "rust_live";
  const url = pgUrl(user, "eval");
  const api = seat === "node" ? await startNode("node", url) : await startRust("rust", url, [], true);
  const load = { port: api.port, tls: false, connections: 64, asks: wanted };
  await drive({ ...load, connections: 32, ms: 2_500 });
  const { rows: own } = await admin.query("SELECT pid FROM pg_stat_activity WHERE backend_type <> 'client backend' OR pid = pg_backend_pid()");
  const apart = new Set<number>(own.map((one: { pid: number }) => one.pid));
  const statements = async () => {
    const { rows } = await admin.query(
      `SELECT query, sum(calls)::float8 AS calls FROM pg_stat_statements WHERE userid = $1::regrole GROUP BY query`,
      [user],
    );
    return new Map<string, number>(rows.map((one: { query: string; calls: number }) => [one.query, one.calls]));
  };
  const [asked, before] = [await statements(), await family(pgPid)];
  const others = await watchOthers();
  let count = 0;
  // In stretches: Node hangs up on a connection that has not asked anything in
  // a minute, and at this rate some never get to.
  for (let left = WINDOW_MS; left > 0; left -= 10_000) {
    const got = await drive({ ...load, rate: 1_000, ms: Math.min(left, 10_000) });
    count += got.took.length;
    if (got.wrong > WRONG_UNDER_LOAD) problems.push(`${seat}, the database's part: ${got.wrong} wrong answers, first: ${got.firstWrong}`);
  }
  const after = await family(pgPid);
  const made = [...(await statements())].map(([query, calls]) => ({ query, calls: calls - (asked.get(query) ?? 0) }));
  const busy = await others();
  await stopAll();
  const { cpu, step } = familySpent(before, after, apart);
  return {
    cpu: (cpu / count) * 1e6,
    step: (step / count) * 1e6,
    queries: made.reduce((sum, one) => sum + one.calls, 0) / count,
    statements: made.filter((one) => one.calls > 0).sort((a, b) => b.calls - a.calls),
    others: busy,
  };
}

async function oneRound(admin: import("pg").Client, first: "node" | "rust"): Promise<Round> {
  await quiet();
  const url = (user: string) => pgUrl(user, "eval");
  const [a, b] = [await startNode("node a", url("node_a")), await startNode("node b", url("node_b"))];
  const live = await startRust("rust", url("rust_live"), [a, b], true);
  const off = await startRust("rust off", url("rust_off"), [a, b], false);
  const caddies = {
    today: await startCaddy("caddy-today", [a, b], null),
    next: await startCaddy("caddy-next", [a, b], live),
    off: await startCaddy("caddy-off", [a, b], off),
  };
  const seats: Record<Seat, { port: number; tls: boolean; on: Api[] }> = {
    node: { port: a.port, tls: false, on: [a] },
    rust: { port: live.port, tls: false, on: [live] },
    today: { port: caddies.today.port, tls: true, on: [caddies.today, a, b] },
    next: { port: caddies.next.port, tls: true, on: [caddies.next, live, a, b] },
    off: { port: caddies.off.port, tls: true, on: [caddies.off, off, a, b] },
  };
  const rss = (used: Map<number, Used>, api: Api) => used.get(api.child.pid!)?.rss ?? 0;
  const resting = await usage();
  readable(resting, [a.child.pid!, live.child.pid!]);
  const round: Round = {
    levels: {},
    idle: { node: rss(resting, a), rust: rss(resting, live) },
    loaded: { node: 0, rust: 0 },
    connections: { node: 0, rust: 0 },
    database: {} as Round["database"],
    others: 0,
  };
  // Long enough for V8 to have compiled what it will compile.
  for (const seat of SEATS) {
    const { port, tls } = seats[seat];
    await drive({ port, tls, connections: 32, ms: 2_500, asks: wanted });
  }
  await quiet();

  const everybody = [a, b, live, off, ...Object.values(caddies)].map((api) => api.child.pid!);
  const [roundClock, roundUsed, roundOwn] = [clock(), await usage(), process.cpuUsage()];
  const roundBegan = performance.now();
  for (const level of LEVELS) {
    round.levels[level.name] = {} as Record<Seat, Measured>;
    for (const seat of SEATS) {
      const { port, tls, on } = seats[seat];
      const before = await usage();
      const began = performance.now();
      let watching = level.connections === 128 && (seat === "node" || seat === "rust");
      const watch = (async () => {
        while (watching) {
          const { rows } = await admin.query(
            `SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename = $1`,
            [seat === "node" ? "node_a" : "rust_live"],
          );
          const at = seat as "node" | "rust";
          round.connections[at] = Math.max(round.connections[at], rows[0].n);
          await sleep(200);
        }
      })();
      const load = await drive({ port, tls, connections: level.connections, rate: level.rate, ms: LEVEL_MS, asks: wanted });
      const seconds = (performance.now() - began) / 1000;
      watching = false;
      await watch;
      const after = await usage();
      readable(after, [...on.map((api) => api.child.pid!), pgPid]);
      round.loaded.node = Math.max(round.loaded.node, rss(after, a));
      round.loaded.rust = Math.max(round.loaded.rust, rss(after, live));
      if (load.wrong > WRONG_UNDER_LOAD) problems.push(`${seat}, ${level.name}: ${load.wrong} wrong answers, first: ${load.firstWrong}`);
      if (load.busy > GENERATOR_BUSY) problems.push(`${seat}, ${level.name}: the generator was ${percent(load.busy)} busy, so this measured the generator`);
      const count = load.took.length;
      load.took.sort((x, y) => x - y);
      const at = (share: number) => load.took[Math.floor((count - 1) * share)]!;
      const spentOn = on.reduce((sum, api) => sum + spent(before, after, api.child.pid!), 0);
      // A smoke level is too short to be sure of a hundredth of a second.
      if (!SMOKE && !(spentOn > 0)) giveUp(`no CPU time was read for ${seat}, ${level.name}`);
      round.levels[level.name]![seat] = {
        p50: at(0.5),
        p95: at(0.95),
        p99: at(0.99),
        rps: count / seconds,
        cpu: (spentOn / count) * 1e6,
        cpuStep: ((STEP * on.length) / count) * 1e6,
      };
    }
  }
  const own = process.cpuUsage(roundOwn);
  const roundEnd = await usage();
  const ours = [...everybody, pgPid].reduce((sum, pid) => sum + spent(roundUsed, roundEnd, pid), 0);
  const cpuSeconds = ours + (own.user + own.system) / 1e6;
  const seconds = (performance.now() - roundBegan) / 1000;
  round.others = others(roundClock, cpuSeconds / seconds / cores);
  await stopAll();
  for (const seat of first === "node" ? (["node", "rust"] as const) : (["rust", "node"] as const)) {
    round.database[seat] = await databaseCost(admin, seat);
    round.others = Math.max(round.others, round.database[seat].others);
  }
  return round;
}

// ------------------------------------------------------------- the scorecard

let failed = 0;
let unmeasured = 0;
const table: string[][] = [];
function row(what: string, node: string, rust: string, change: string, limit: string, verdict: string) {
  table.push([what, node, rust, change, limit, verdict]);
}
function line(what: string, judged: Judged, limit: Limit | null, unit = ""): void {
  const [middle, low, high] = judged.ratio;
  const change = Number.isFinite(high)
    ? `${middle.toFixed(2)}x (${low.toFixed(2)} to ${high.toFixed(2)}) ${judged.verdict}`
    : `from nothing, ${judged.verdict}`;
  if (limit && !judged.measured) unmeasured += 1;
  else if (limit && !judged.pass) failed += 1;
  row(
    what,
    show(judged.node) + unit,
    show(judged.rust) + unit,
    change,
    limit ? `${limit.atLeast ? "≥" : "≤"} ${limit.times}x${limit.plus ? ` + ${limit.plus}${unit}` : ""}` : "(shown only)",
    !limit ? "" : !judged.measured ? "NOT MEASURED, too few steps of the clock" : `${judged.pass ? "pass" : "FAIL"}${judged.shaky ? ", not in every round" : ""}`,
  );
}
function heading(text: string) {
  table.push([text]);
}
function print(): void {
  const width = [0, 1, 2, 3, 4].map((at) => Math.max(...table.filter((cells) => cells.length > 1).map((cells) => cells[at]!.length)));
  for (const cells of table) {
    if (cells.length === 1) console.log(`\n${cells[0]}`);
    else console.log(`  ${cells.map((cell, at) => cell.padEnd(width[at] ?? 0)).join("  ").trimEnd()}`);
  }
  table.length = 0;
}

function speed(rounds: Round[]): void {
  const of = (level: string, seat: Seat, what: keyof Measured) => rounds.map((round) => round.levels[level]![seat][what]);
  const against = (level: string, one: Seat, other: Seat, what: keyof Measured, limit: Limit) =>
    judge(of(level, one, what), of(level, other, what), limit, what === "cpu" ? [median(of(level, one, "cpuStep")), median(of(level, other, "cpuStep"))] : undefined);
  for (const [title, one, other] of [
    ["SPEED, the way people would reach it: Caddy to Node now, Caddy to Rust next", "today", "next"],
    ["SPEED, asked directly", "node", "rust"],
  ] as const) {
    heading(title);
    row("", "node", "rust", "rust / node, middle (lowest to highest round)", "limit", "");
    for (const { name } of LEVELS) {
      for (const what of ["p50", "p95", "p99"] as const) {
        line(`${name}, ${what}`, against(name, one, other, what, LIMITS[what]), LIMITS[what], " ms");
      }
      const judged = against(name, one, other, "rps", LIMITS.rps);
      // Below full, what comes back a second only says how long one takes.
      line(`${name}, requests/s`, judged, FULL.includes(name) ? LIMITS.rps : null);
    }
  }
  heading("SPEED with the flag off: Caddy, Rust, Node, against Caddy, Node");
  row("", "now", "via rust", "", "limit", "");
  for (const { name } of LEVELS) {
    // Only at a rate: at full tilt this is two servers' work against one's.
    const paced = name === PACED;
    line(`${name}, p50`, against(name, "today", "off", "p50", LIMITS.offP50), paced ? LIMITS.offP50 : null, " ms");
    line(`${name}, p99`, against(name, "today", "off", "p99", LIMITS.offP99), paced ? LIMITS.offP99 : null, " ms");
  }

  heading(`COST, at ${PACED}`);
  row("", "node", "rust", "", "limit", "");
  line("CPU for 1,000 requests, the server", against(PACED, "node", "rust", "cpu", LIMITS.cpu), LIMITS.cpu, " ms");
  line("CPU for 1,000, Caddy and all servers", against(PACED, "today", "next", "cpu", LIMITS.pathCpu), LIMITS.pathCpu, " ms");
  line("  the same with the flag off", against(PACED, "today", "off", "cpu", LIMITS.pathCpu), null, " ms");
  const database = (seat: "node" | "rust", what: "cpu" | "step" | "queries") => rounds.map((round) => round.database[seat][what]);
  const steps: [number, number] = [median(database("node", "step")), median(database("rust", "step"))];
  line("Postgres CPU for 1,000", judge(database("node", "cpu"), database("rust", "cpu"), LIMITS.dbCpu, steps), LIMITS.dbCpu, " ms");
  row("  of which one step of the clock is", `${steps[0].toPrecision(1)} ms`, `${steps[1].toPrecision(1)} ms`, `each alone for ${WINDOW_MS / 1000} s`, "", "");
  line("database queries per request", judge(database("node", "queries"), database("rust", "queries"), LIMITS.queries), LIMITS.queries);
  const both = (what: "idle" | "loaded" | "connections", limit: Limit) =>
    judge(rounds.map((round) => round[what].node), rounds.map((round) => round[what].rust), limit);
  line("database connections, most open", both("connections", LIMITS.connections), LIMITS.connections);
  line("memory, just started", both("idle", LIMITS.memory), LIMITS.memory, " MB");
  const loaded = both("loaded", LIMITS.memory);
  line("memory, most under load", loaded, LIMITS.memory, " MB");
  if (loaded.rust > MEMORY_CEILING_MB) {
    failed += 1;
    row("  and its own ceiling", "", show(loaded.rust), "", `≤ ${MEMORY_CEILING_MB} MB`, "FAIL");
  }
}

// ------------------------------------------------------------------ failures

interface Fault {
  name: string;
  ms: number;
  killed?: boolean;
}
/** A second. */
const ARRIVALS = 100;
const FAULTS: Fault[] = [
  { name: "the server is killed, back after 3 s", ms: 6_000, killed: true },
  { name: `every database reply takes ${SLOW_MS} ms more`, ms: 8_000 },
  { name: "the database refuses connections", ms: 12_000 },
  { name: "the database stops answering", ms: 20_000 },
];
interface Suffered {
  refused: number;
  typical: number;
  longest: number;
  recovery: number;
  got: Map<string, number>;
}

async function failures(rounds: number): Promise<Record<string, Record<"today" | "next", Suffered[]>>> {
  // Everybody behind one relay: this is the database failing, not one server's
  // way to it.
  const relay = await startRelay(new URL(pgUrl("node_a", "eval")));
  const nodes = [await startNode("node a", relay.url), await startNode("node b", relay.url)];
  let rust = await startRust("rust", relay.url, nodes, true);
  const caddies = {
    today: await startCaddy("caddy-today", nodes, null),
    next: await startCaddy("caddy-next", nodes, rust),
  };
  const right = async (port: number) => {
    const all = await Promise.all(
      wanted.map((one) => ask(port, one).then((got) => got.status === one.status && got.body === one.body, () => false)),
    );
    return all.every(Boolean);
  };
  const suffer = async (seat: "today" | "next", fault: Fault): Promise<Suffered> => {
    const { port } = caddies[seat];
    for (let calm = 0; calm < 3; calm += 1) await until("everybody to be well", 60_000, () => right(port));
    const seen: { at: number; took: number; wrong: string | null }[] = [];
    const waiting = new Set<Promise<void>>();
    let turn = 0;
    // People turn up at the same rate whatever happens. Clients that wait for
    // an answer before asking again would hide the very outage: stuck, they
    // send nothing, and nothing goes wrong.
    const arrivals = setInterval(() => {
      const one = wanted[(turn += 1) % wanted.length]!;
      const at = performance.now();
      const visit = ask(port, one).then(
        (got) => (got.status === one.status && got.body === one.body ? null : String(got.status)),
        () => "broken connection",
      ).then((wrong) => {
        seen.push({ at, took: performance.now() - at, wrong });
        waiting.delete(visit);
      });
      waiting.add(visit);
    }, 1_000 / ARRIVALS);
    await sleep(1_000);
    const from = performance.now();
    if (fault.killed) {
      const victim = seat === "today" ? nodes[0]! : rust;
      victim.child.kill("SIGKILL");
      await victim.exited;
      await sleep(3_000);
      if (seat === "today") nodes[0] = await startNode("node a", relay.url, victim.port);
      else rust = await startRust("rust", relay.url, nodes, true, victim.port);
      await sleep(Math.max(0, from + fault.ms - performance.now()));
    } else {
      relay.set(fault.name.includes("refuses") ? "cut" : fault.name.includes("stops") ? "silent" : "slow");
      await sleep(fault.ms);
      relay.set("up");
    }
    const to = performance.now();
    // Until three seconds have gone by with nothing wrong, half a minute at most.
    const bad = () => seen.filter((one) => one.wrong !== null || one.took > 1_000).map((one) => one.at + one.took);
    while (performance.now() - Math.max(to, ...bad()) < 3_000 && performance.now() - to < 30_000) await sleep(200);
    clearInterval(arrivals);
    await Promise.all(waiting);
    const during = seen.filter((one) => one.at >= from && one.at <= to);
    const got = new Map<string, number>();
    for (const one of during) got.set(one.wrong ?? "right", (got.get(one.wrong ?? "right") ?? 0) + 1);
    return {
      refused: (during.filter((one) => one.wrong !== null).length / during.length) * 100,
      typical: median(during.map((one) => one.took)),
      longest: Math.max(...during.map((one) => one.took)),
      recovery: Math.max(0, ...bad().map((at) => at - to)),
      got,
    };
  };
  const out: Awaited<ReturnType<typeof failures>> = {};
  for (let round = 0; round < rounds; ) {
    await quiet();
    const suffered: { fault: Fault; seat: "today" | "next"; how: Suffered; others: number }[] = [];
    for (const fault of FAULTS) {
      for (const seat of ["today", "next"] as const) {
        const others = await watchOthers();
        const how = await suffer(seat, fault);
        suffered.push({ fault, seat, how, others: await others() });
      }
    }
    // As with a speed round: decided without looking at who it helped.
    const most = Math.max(...suffered.map((one) => one.others));
    const spoilt = !SMOKE && most > BUSY_BEFORE;
    console.log(`  failure round ${round + 1} of ${rounds}: other work took ${percent(most)} of the machine at most${spoilt ? ", thrown away" : ""}`);
    if (spoilt) continue;
    for (const { fault, seat, how } of suffered) (out[fault.name] ??= { today: [], next: [] })[seat].push(how);
    round += 1;
  }
  await stopAll();
  relay.close();
  return out;
}

function failureCard(all: Awaited<ReturnType<typeof failures>>): void {
  for (const fault of FAULTS) {
    const { today, next } = all[fault.name]!;
    heading(`FAILURE: ${fault.name}`);
    row("", "now", "with rust", "", "limit", "");
    const of = (what: "refused" | "typical" | "longest" | "recovery", limit: Limit) =>
      judge(today.map((one) => one[what]), next.map((one) => one[what]), limit);
    if (fault.killed) {
      const worst = Math.max(...next.map((one) => one.refused));
      const longest = Math.max(...next.map((one) => one.longest));
      const ok = [worst <= WRONG_WHEN_KILLED, longest <= LONGEST_WHEN_KILLED_MS];
      failed += ok.filter((one) => !one).length;
      row("not answered properly, worst round", `${show(Math.max(...today.map((one) => one.refused)))}%`, `${show(worst)}%`, "", "none", ok[0] ? "pass" : "FAIL");
      row("longest wait, worst round", `${show(Math.max(...today.map((one) => one.longest)))} ms`, `${show(longest)} ms`, "", `≤ ${LONGEST_WHEN_KILLED_MS} ms`, ok[1] ? "pass" : "FAIL");
    } else {
      line("not answered properly", of("refused", LIMITS.refused), LIMITS.refused, "%");
      line("longest wait", of("longest", LIMITS.longestWait), LIMITS.longestWait, " ms");
      line("well again after", of("recovery", LIMITS.recovery), LIMITS.recovery, " ms");
    }
    line("typical wait", of("typical", LIMITS.typicalWait), fault.killed ? null : LIMITS.typicalWait, " ms");
    const sum = (runs: Suffered[]) => {
      const total = new Map<string, number>();
      for (const one of runs) for (const [what, n] of one.got) total.set(what, (total.get(what) ?? 0) + n);
      return [...total].sort((x, y) => y[1] - x[1]).map(([what, n]) => `${what} ${n}`).join(", ");
    };
    row("what they got, all rounds", sum(today), sum(next), "", "", "");
  }
}

// --------------------------------------------------------------------- main

// A copy of the files without their history (`linux.mts`) says which they are.
const git = (...args: string[]) => execFileSync("git", args, { cwd: REPO, encoding: "utf8" }).trim();
const sha = process.env.PQP_EVAL_SHA ?? git("rev-parse", "--short=9", "HEAD");
const dirty = process.env.PQP_EVAL_DIRTY ?? git("status", "--porcelain", "--", "server", "rust", "packages", "tools");
console.log(`${group.name}, ${sha}${dirty ? " with uncommitted changes" : ""}, ${cpus()[0]!.model}, ${cores} cores, node ${process.version}`);
console.log(`${process.platform} ${release()} ${process.arch}${process.env.PQP_EVAL_HOST ? `, in a container on ${process.env.PQP_EVAL_HOST}` : ""}`);
console.log(`pools: node ${POOL}, rust ${RUST_POOL}${AGAINST_ITSELF ? "; NODE IN BOTH SEATS" : ""}`);
const record: Record<string, unknown> = { group: group.name, sha, dirty: dirty !== "", platform: process.platform, smoke: SMOKE, limits: LIMITS, rounds };

function save(): void {
  const out = option("out");
  if (out) writeFileSync(out, `${JSON.stringify(record, null, 1)}\n`);
}
const child = (script: string, env: Record<string, string>, args: string[] = []) => {
  const done = spawnSync("node", [join(REPO, "tools/rust-contract", script), ...args], {
    env: { ...process.env, HARNESS_PG_URL: pgUrl("eval", "postgres"), ...env },
    encoding: "utf8",
  });
  const last = done.stdout.trim().split("\n").at(-1) ?? "";
  if (done.status !== 0) {
    failed += 1;
    console.log(done.stdout.split("\n").filter((one) => /FAIL|SURVIVED/.test(one)).join("\n") + done.stderr);
  }
  return { ok: done.status === 0, last };
};
if (PARTS.includes("answers") || PARTS.includes("bugs")) heading("ANSWERS");
if (PARTS.includes("answers")) {
  const { ok, last } = child("run.mts", { PQP_SERVER_BIN: RUST }, ["--group", group.name]);
  row("status, headers and body, every caller", last, "", "", "no difference", ok ? "pass" : "FAIL");
}
if (PARTS.includes("bugs")) {
  const { ok, last } = child("mutants.mts", {}, [...(MUTANT ? [MUTANT] : []), "--group", group.name]);
  row("bugs planted in Rust", last, "", "", "all caught", ok ? "pass" : "FAIL");
}

if (PARTS.includes("speed") || PARTS.includes("failure")) {
  const admin = new Client({ connectionString: pgUrl("eval", "eval") });
  const control = new Client({ connectionString: pgUrl("eval", "postgres") });
  await control.connect();
  await control.query("CREATE DATABASE eval");
  // A user for each server, so that Postgres can say who asked what.
  for (const who of ["node_a", "node_b", "rust_live", "rust_off"]) await control.query(`CREATE ROLE ${who} LOGIN SUPERUSER`);
  await control.end();
  await admin.connect();
  admin.on("error", () => {});
  await admin.query("CREATE EXTENSION pg_stat_statements");
  const first = await startNode("node", pgUrl("node_a", "eval"));
  const ids = new Map<string, string>();
  for (const who of group.people) {
    const answer = await send(first.port, { path: "/api/me", headers: { authorization: `Bearer ${tokens.get(who)}` } });
    if (answer.status !== 200) throw new Error(`/api/me as ${who}: ${answer.status} ${answer.body}`);
    const { rows } = await admin.query("SELECT id FROM users WHERE clerk_id = $1", [who]);
    ids.set(who, rows[0].id);
  }
  await stopAll();
  await group.build(admin, ids);
  await admin.query("VACUUM ANALYZE");
  const again = await startNode("node", pgUrl("node_a", "eval"));
  for (const one of wanted) {
    const answer = await send(again.port, one);
    if (answer.status !== one.status) throw new Error(`Node says ${answer.status}, not ${one.status}: ${one.path} ${answer.body}`);
    one.body = answer.body.toString();
  }
  await stopAll();

  if (PARTS.includes("failure")) {
    const all = await failures(SMOKE ? 1 : Number(option("failure-rounds") ?? 3));
    record.failures = Object.fromEntries(
      Object.entries(all).map(([name, both]) => [
        name,
        Object.fromEntries(Object.entries(both).map(([seat, runs]) => [seat, runs.map((one) => ({ ...one, got: Object.fromEntries(one.got) }))])),
      ]),
    );
    failureCard(all);
  }
  if (PARTS.includes("speed")) {
    while (rounds.length < ROUNDS) {
      // They take turns at going first where only one runs at a time.
      const round = await oneRound(admin, rounds.length % 2 ? "rust" : "node").catch((error: unknown) => {
        // A free port that somebody else on this laptop took first. Anything
        // else that stops a server from starting is a result, not bad luck.
        if (!/address already in use|EADDRINUSE/i.test(String(error))) throw error;
        return null;
      });
      if (!round) {
        console.log("  a port was taken by somebody else: this round starts again");
        await stopAll();
        continue;
      }
      // Somebody else's work in the middle of it. Decided without looking at
      // who it helped.
      const spoilt = !SMOKE && round.others > BUSY_BEFORE;
      console.log(`  round ${rounds.length + 1} of ${ROUNDS}: other work took ${percent(round.others)} of the machine${spoilt ? ", thrown away" : ""}`);
      if (!spoilt) rounds.push(round);
    }
    speed(rounds);
  }
  await admin.end();
}
clerk.close();
print();
for (const problem of problems) console.log(`\nFAIL  ${problem}`);
failed += problems.length;
save();
console.log(`\nWhat this proves: ${group.proves}`);
const whole = PARTS.length === 4 && !AGAINST_ITSELF && ROUNDS >= 5 && !MUTANT;
if (SMOKE) {
  console.log(`\nNOT MEASURED: a smoke test. Every part ran; no number above is a result (${failed} outside their limits).`);
  process.exit(2);
}
if (failed === 0 && unmeasured > 0) {
  console.log(`\nNOT MEASURED: ${unmeasured} figures were too small for the clock they were read from`);
  process.exit(2);
}
console.log(`\n${failed > 0 ? `FAIL: ${failed} limits missed` : whole ? "PASS" : "nothing failed, but this was not the whole eval: no verdict"}`);
process.exit(failed > 0 ? 1 : 0);
