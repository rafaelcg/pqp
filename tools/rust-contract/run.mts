/**
 * THE CONTRACT HARNESS: the same request to the Node API and to the Rust one,
 * on one scratch database, and the two answers compared byte for byte.
 *
 *   pnpm --filter @pqp/shared build && pnpm --filter @pqp/server build
 *   cargo build --manifest-path rust/Cargo.toml -p pqp-server
 *   HARNESS_PG_URL=postgres://pqp:pw@127.0.0.1:5432/postgres \
 *     node tools/rust-contract/run.mts
 *
 * HARNESS_PG_URL is an admin URL to a LOCAL Postgres. The harness creates its
 * own database and drops it, and refuses any other host.
 *
 * What it compares: the status, every header except the ones about the
 * connection itself, and the raw body. A case also names the status it expects,
 * so two servers failing in the same way is a failure. A route the Rust binary
 * says it serves with no 200 case, or with no refusal case, is a failure too.
 *
 * The phases: `open` (dev bypass, permissions, odd rows), `forward` (what Rust
 * hands to Node), `reuse` (the connections it keeps to Node, closed under it,
 * restarted or drained), `switch` (its flags and the shadow), `changed` (somebody is
 * demoted, kicked or banned through Node, and Rust is asked at once), `strict`
 * (real signed tokens, several people, Clerk's keys, CORS list, rate limits), `outage` (Postgres cut off, then
 * silent, and given back), `proxy` (behind the real Caddyfile, needs `caddy`
 * on the PATH: a slow Node, a stuck or missing database, a hanging Rust), `drain`
 * (SIGTERM). `config`, `config-switch` and `config-proxy` are the second group
 * (`config.mts`). `--only open,strict` picks some, `--group settings` or
 * `--group config` those of one group.
 *
 * To see it fail on purpose: `node tools/rust-contract/mutants.mts`.
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ANON_CAPACITY,
  API_CAPACITY,
  devToken,
  forwardedCases,
  HEALTH,
  openCases,
  READY,
  REFILL,
  strictCases,
  type Case,
} from "./cases.mts";
import { CLERK_SECRET, mint, startClerk } from "./clerk.mts";
import { configProxy, configs, configSwitch } from "./config.mts";
import {
  blankedDotenv,
  freePort,
  readMetrics,
  REPO,
  running,
  RUST_BIN,
  send,
  sleep,
  start,
  startRelay,
  startStandIn,
  until,
  type Answer,
  type Api,
} from "./process.mts";
import { proxied } from "./proxy.mts";
import { build, buildChanging, CAST, EMPTY_SERVER, NO_SERVER, SERVER, type Person } from "./world.mts";

const HERE = dirname(fileURLToPath(import.meta.url));
const { Client } = createRequire(join(REPO, "server/package.json"))("pg") as typeof import("pg");

const GROUPS: Record<string, string[]> = {
  settings: ["open", "forward", "reuse", "switch", "changed", "strict", "outage", "proxy", "drain"],
  config: ["config", "config-switch", "config-proxy"],
};
const option = (name: string) => {
  const at = process.argv.indexOf(name);
  return at > 0 ? process.argv[at + 1]! : null;
};
const GROUP = option("--group");
if (GROUP !== null && !GROUPS[GROUP]) throw new Error(`which group? ${Object.keys(GROUPS).join(", ")}`);
const PHASES = option("--only")?.split(",") ?? (GROUP ? GROUPS[GROUP]! : Object.values(GROUPS).flat());
const VERBOSE = process.argv.includes("--verbose");

if (!process.env.HARNESS_PG_URL) {
  throw new Error("HARNESS_PG_URL is required (an admin URL to a LOCAL Postgres)");
}
const admin = new URL(process.env.HARNESS_PG_URL);
if (!["127.0.0.1", "localhost", "[::1]"].includes(admin.hostname)) {
  throw new Error(`refusing a non-local Postgres: ${admin.hostname}`);
}

// ------------------------------------------------------------ the comparison

/** About the connection, not the answer. */
const HOP = ["connection", "keep-alive", "transfer-encoding", "date"];

function differences(one: Case, node: Answer, rust: Answer): string[] {
  const out: string[] = [];
  if (node.status !== one.status) out.push(`Node answered ${node.status}, expected ${one.status}`);
  if (rust.status !== node.status) out.push(`status: node ${node.status}, rust ${rust.status}`);
  const skip = new Set([...HOP, ...(one.ignoreHeaders ?? [])]);
  const names = new Set([...Object.keys(node.headers), ...Object.keys(rust.headers)]);
  for (const name of [...names].sort()) {
    if (!skip.has(name) && node.headers[name] !== rust.headers[name]) {
      out.push(`${name}: node ${node.headers[name] ?? "(absent)"}, rust ${rust.headers[name] ?? "(absent)"}`);
    }
  }
  if (!node.body.equals(rust.body)) {
    const [a, b] = [node.body.toString(), rust.body.toString()];
    let at = 0;
    while (a[at] === b[at]) at += 1;
    const near = (text: string) => JSON.stringify(text.slice(Math.max(0, at - 30), at + 50));
    out.push(`body differs at ${at}: node ${near(a)}, rust ${near(b)}`);
  }
  return out;
}

const failures: string[] = [];
let compared = 0;
const proven = new Map<string, { ok: boolean; refused: boolean }>();

function record(one: Case, problems: string[]): void {
  compared += 1;
  if (problems.length > 0) {
    failures.push(one.name);
    console.log(`  FAIL  ${one.name}`);
    for (const problem of problems) console.log(`        ${problem}`);
  } else if (VERBOSE) {
    console.log(`  same  ${one.status}  ${one.name}`);
  }
  if (one.route) {
    const seen = proven.get(one.route) ?? { ok: false, refused: false };
    if (one.status === 200) seen.ok = true;
    if (one.status === 401 || one.status === 403 || one.status === 404) seen.refused = true;
    proven.set(one.route, seen);
  }
}

/** When Node first counted a request against an account, which is when it made it. */
const met = new Map<string, number>();

async function compare(pair: Pair, one: Case, shape = (answer: Answer) => answer): Promise<void> {
  // Each side gets its own burst, so the last answer is a limiter's and not a
  // race between two of them.
  const last = async (api: Api) => {
    const from = (api === pair.node && met.get(one.headers?.authorization ?? "")) || performance.now();
    for (let i = 1; i < (one.times ?? 1); i += 1) await send(api.port, one);
    const answer = shape(await send(api.port, one));
    return { answer, seconds: (performance.now() - from) / 1000 };
  };
  const node = await last(pair.node);
  const rust = await last(pair.rust);
  const problems: string[] = [];
  let compared = one;
  if (one.times) {
    // The bucket is empty and one token takes 1 / REFILL seconds. It has been
    // filling for no longer than we watched.
    compared = { ...one, ignoreHeaders: [...(one.ignoreHeaders ?? []), "retry-after"] };
    const most = Math.ceil(1 / REFILL);
    for (const [side, { answer, seconds }] of Object.entries({ node, rust })) {
      const least = Math.ceil(1 / REFILL - seconds);
      const said = answer.headers["retry-after"] ?? "(absent)";
      if (!/^\d+$/.test(said) || Number(said) < least || Number(said) > most) {
        problems.push(`retry-after: ${side} ${said}, not ${least} to ${most}`);
      }
    }
  }
  record(one, [...problems, ...differences(compared, node.answer, rust.answer)]);
}

// ------------------------------------------------------------- the two APIs

interface Pair {
  node: Api;
  rust: Api;
}
/** Whatever else has to be closed, however a phase ends. */
const closers: (() => void)[] = [];

function environment(databaseUrl: string, extra: Record<string, string>): Record<string, string> {
  return {
    ...blankedDotenv(),
    NODE_ENV: "development",
    // The bypass signs anybody in: never on an interface the LAN can reach.
    LISTEN_HOST: "127.0.0.1",
    DATABASE_URL: databaseUrl,
    CLERK_SECRET_KEY: CLERK_SECRET,
    APP_VERSION: "contract",
    PG_POOL_MAX: "5",
    ...extra,
  };
}

/** Set by `mutants.mts` when the planted bug is in Node. */
const PLANTED = process.env.CONTRACT_NODE_PLANTED ? ["--import", process.env.CONTRACT_NODE_PLANTED] : [];
const startNode = (databaseUrl: string, clerkUrl: string, extra: Record<string, string>) =>
  start("node", "node", ["--import", join(HERE, "clerk-preload.mjs"), ...PLANTED, "dist/index.js"], {
    ...environment(databaseUrl, extra),
    DEV_SEED: "false",
    WORKER_MODE: "api",
    CONTRACT_CLERK_URL: clerkUrl,
  });

async function startPair(
  databaseUrl: string,
  clerkUrl: string,
  extra: Record<string, string>,
  forRust: (node: Api) => Record<string, string> = () => ({}),
): Promise<Pair> {
  const node = await startNode(databaseUrl, clerkUrl, extra);
  const rust = await start("rust", RUST_BIN, [], { ...environment(databaseUrl, extra), CLERK_API_URL: clerkUrl, ...forRust(node) });
  return { node, rust };
}

async function stop(pair: Pair): Promise<void> {
  for (const api of [pair.node, pair.rust]) api.child.kill("SIGKILL");
  await Promise.all([pair.node.exited, pair.rust.exited]);
}

/** `/ready` carries milliseconds and a live pool: compare everything but. */
function steadyReady(answer: Answer): Answer {
  const text = answer.body.toString().replace(/"(ms|inUse)":\d+/g, '"$1":0');
  return { ...answer, body: Buffer.from(text) };
}

// ------------------------------------------------------------------- phases

async function open(url: string, clerkUrl: string): Promise<void> {
  const pair = await startPair(url, clerkUrl, { DEV_AUTH_BYPASS: "true" });
  await compare(pair, HEALTH);
  await compare(pair, READY, steadyReady);
  for (const one of openCases()) await compare(pair, one);
  await stop(pair);
}

/** Rust with a Node behind it: its own answers, and everything it hands on. */
async function forward(url: string, clerkUrl: string): Promise<void> {
  const pair = await startPair(url, clerkUrl, { DEV_AUTH_BYPASS: "true" }, (node) => ({
    NODE_UPSTREAMS: `127.0.0.1:${node.port}`,
    RUST_SERVER_SETTINGS: "true",
  }));
  // Through Rust first, so that a new account is Node's to create.
  for (const one of forwardedCases()) {
    const rust = await send(pair.rust.port, one);
    record(one, differences(one, await send(pair.node.port, one), rust));
  }
  for (const one of openCases()) await compare(pair, one);
  const socket = { path: "/ws", headers: { connection: "Upgrade", upgrade: "websocket" } };
  const answer = await send(pair.rust.port, socket);
  record(
    { name: "through Rust: a socket is refused, never half-forwarded", status: 501, ...socket },
    answer.status === 501 ? [] : [`rust answered ${answer.status}`],
  );
  await stop(pair);
}

/**
 * The connections Rust keeps to Node. A stand-in plays Node, because these are
 * moments that a real one only hits by chance; the rehearsal has the real one.
 */
async function reuse(url: string): Promise<void> {
  type StandIn = Awaited<ReturnType<typeof startStandIn>>;
  const during = async (name: string, nodes: StandIn[], check: (rust: Api) => Promise<string[]>) => {
    const rust = await start("rust", RUST_BIN, [], {
      ...environment(url, { DEV_AUTH_BYPASS: "true" }),
      NODE_UPSTREAMS: nodes.map((node) => `127.0.0.1:${node.port}`).join(","),
    });
    closers.push(...nodes.map((node) => node.close));
    record({ name: `reuse: ${name}`, path: "", status: 200 }, await check(rust));
    rust.child.kill("SIGKILL");
    await rust.exited;
    for (const node of nodes) node.close();
  };
  // A path that is Node's whatever the flags say.
  const ask = async (rust: Api, method: "GET" | "POST", body?: string) => {
    const { status } = await send(rust.port, { method, path: "/api/servers", body });
    await sleep(30); // for the connection to be put back
    return status;
  };
  const reads = async (rust: Api, count: number) => {
    const got: number[] = [];
    for (let i = 0; i < count; i += 1) got.push(await ask(rust, "GET"));
    return got.every((status) => status === 200) ? [] : [`the reads got ${got.join(", ")}`];
  };

  const closing = await startStandIn(({ again }) => (again ? "close" : "answer"));
  await during("Node closes a kept connection just as a read arrives", [closing], async (rust) => [
    ...(await reads(rust, 8)),
    ...(closing.heard.some((one) => one.again) ? [] : ["no connection was ever used twice, so nothing was tried"]),
  ]);

  const patient = await startStandIn(() => "answer");
  await during("a kept connection is let go before Node's five seconds", [patient], async (rust) => {
    const wrong = await reads(rust, 2);
    if (!patient.heard[1]!.again) wrong.push("two reads in a row did not share a connection");
    await sleep(4_000);
    wrong.push(...(await reads(rust, 1)));
    if (patient.heard[2]!.again) wrong.push("a connection four seconds old was used again");
    return wrong;
  });

  const dying = await Promise.all([0, 1].map(() => startStandIn(({ method }) => (method === "POST" ? "close" : "answer"))));
  await during("Node dies with a write in its hands: sent once, and the caller hears it", dying, async (rust) => {
    const wrong = await reads(rust, 4);
    const writes = () => dying.flatMap((node) => node.heard).filter((one) => one.method === "POST").length;
    for (const body of ["{}", undefined]) {
      const before = writes();
      const status = await ask(rust, "POST", body);
      if (status !== 502) wrong.push(`the write got ${status}, not 502`);
      if (writes() !== before + 1) wrong.push(`the write was sent ${writes() - before} times`);
    }
    return wrong;
  });

  const restarted = await startStandIn(() => "answer");
  await during("Node is restarted between two requests", [restarted], async (rust) => {
    const wrong: string[] = [];
    for (const next of ["POST", "GET", "POST", "GET"] as const) {
      wrong.push(...(await reads(rust, 2)));
      await restarted.restart();
      const status = await ask(rust, next);
      if (status !== 200) wrong.push(`the first ${next} after it got ${status}`);
    }
    return wrong;
  });

  const [leaving, staying] = [await startStandIn(() => "answer"), await startStandIn(() => "answer")];
  await during("a Node that says it is going away gets no more, kept connections or not", [leaving, staying], async (rust) => {
    const wrong = await reads(rust, 6);
    if (!leaving.heard.some((one) => one.again)) wrong.push("no connection was kept to it, so nothing was tried");
    leaving.drain();
    // Without a pause, so that its connections never grow old. Rust looks
    // every second.
    const until = Date.now() + 2_500;
    while (Date.now() < until) wrong.push(...(await reads(rust, 1)));
    const before = leaving.heard.length;
    wrong.push(...(await reads(rust, 20)));
    if (leaving.heard.length !== before) wrong.push(`it was asked ${leaving.heard.length - before} more times`);
    return wrong;
  });
}

/** The two flags of a group, flipped the way the dashboard flips them. */
async function switches(url: string, clerkUrl: string, db: import("pg").Client): Promise<void> {
  const token = "contract-operator-token-0123456789abcdef";
  const metricsPort = await freePort();
  const shared = {
    DEV_AUTH_BYPASS: "true",
    CLUSTER_BUS: "postgres",
    // Ten minutes, so that only the bus can be what brought a change here.
    FEATURE_FLAGS_TTL_MS: "600000",
    // Node is asked twice for each case here, once by way of Rust, all from one
    // address, which ran out on a quick machine. `strict` compares the limits.
    RATE_LIMIT_ANON_CAPACITY: "100000",
  };
  const pair = await startPair(url, clerkUrl, { ...shared, ADMIN_METRICS_TOKEN: token }, (node) => ({
    NODE_UPSTREAMS: `127.0.0.1:${node.port}`,
    METRICS_LISTEN: `127.0.0.1:${metricsPort}`,
  }));
  const metrics = () => readMetrics(metricsPort);
  const check = (name: string, ok: boolean) =>
    record({ name: `switch: ${name}`, path: "", status: 200 }, ok ? [] : ["it did not"]);
  const flip = async (key: string, enabled: boolean | null, serverId?: string) => {
    const answer = await send(pair.node.port, {
      method: "PUT",
      path: serverId ? "/api/admin/flag-overrides" : "/api/admin/flags",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ key, enabled, serverId }),
    });
    if (answer.status !== 200) throw new Error(`PUT flag: ${answer.status} ${answer.body}`);
  };
  const arrives = (name: string, seen: (read: Awaited<ReturnType<typeof metrics>>) => boolean) =>
    until(name, 5_000, async () => seen(await metrics())).then(
      () => check(name, true),
      () => check(name, false),
    );
  const LIVE = "rust_server_settings";
  const SHADOW = "rust_server_settings_shadow";
  const cases = openCases().filter((one) => one.method !== "OPTIONS");
  const everyCase = async () => {
    for (const one of cases) await compare(pair, one);
  };
  await arrives("the bus is connected", (read) => read("pqp_bus_connected") === 1);

  await everyCase();
  let read = await metrics();
  check("off, Node answers everything", read("pqp_forwarded_total", 'reason="flag-off"') === cases.length);

  await flip(SHADOW, true);
  await arrives("the shadow flag arrives", (now) => now("pqp_flag_on", `"${SHADOW}"`) === 1);
  await everyCase();
  await arrives("every answer was compared", (now) => now("pqp_shadow_total") === cases.length);
  read = await metrics();
  check("in shadow, none was different", read("pqp_shadow_total", 'result="different"') === 0);
  check("in shadow, most were ours to compare", read("pqp_shadow_total", 'result="same"') > 40);

  await flip(LIVE, true, SERVER);
  await arrives("one server is switched", (now) => now("pqp_flag_servers", `"${LIVE}"`) === 1);
  const before = await metrics();
  const roles = (server: string): Case => ({
    name: `switch: cargos of ${server === SERVER ? "the switched server" : "another server"}`,
    path: `/api/servers/${server}/roles`,
    headers: { authorization: `Bearer ${devToken("owner")}` },
    status: 200,
  });
  await compare(pair, roles(SERVER));
  check("that server is ours", (await metrics())("pqp_forwarded_total") === before("pqp_forwarded_total"));
  await compare(pair, roles(EMPTY_SERVER));
  check("the others are still Node's", (await metrics())("pqp_forwarded_total") === before("pqp_forwarded_total") + 1);

  // The two shapes Node only uses under load, and a change nobody announced
  // because the listener was away.
  const set = (enabled: boolean) =>
    db.query(`UPDATE feature_flags SET enabled = $1 WHERE key = $2`, [enabled, SHADOW]);
  const frame = { origin: "contract", topic: "flags.changed", data: { pad: "x".repeat(9_000) } };
  await set(false);
  await db.query(
    `WITH spilled AS (INSERT INTO cluster_bus_payloads (id, payload) VALUES ($1, $2))
     SELECT pg_notify('pqp_cluster', $3)`,
    [NO_SERVER, JSON.stringify(frame), JSON.stringify({ origin: "contract", spill: NO_SERVER })],
  );
  await arrives("a frame too big for NOTIFY is read", (now) => now("pqp_flag_on", `"${SHADOW}"`) === 0);
  await set(true);
  const batch = [{ origin: "contract", topic: "presence" }, { ...frame, data: {} }];
  await db.query(`SELECT pg_notify('pqp_cluster', $1)`, [JSON.stringify({ batch })]);
  await arrives("a batch is read", (now) => now("pqp_flag_on", `"${SHADOW}"`) === 1);
  // Whatever that session did last: the flags are read on it too.
  const cut = await db.query(
    `WITH gone AS (UPDATE feature_flags SET enabled = FALSE WHERE key = $1)
     SELECT pg_terminate_backend(pid) FROM pg_stat_activity
      WHERE application_name = 'pqp-server-rs' AND query ~ '^(LISTEN|SELECT payload|SELECT key, NULL)'`,
    [SHADOW],
  );
  check("there was a session to cut", cut.rows.length === 1);
  await arrives("a change missed while disconnected", (now) => now("pqp_flag_on", `"${SHADOW}"`) === 0);
  await flip(LIVE, null, SERVER);
  await flip(SHADOW, null);
  await stop(pair);
}

/**
 * What somebody may do is changed through one Node, and Rust is the first to be
 * asked about it. Then that Node, and then the other one, which only knows when
 * the bus has told it. Nobody warms anything up again in between.
 */
async function changed(url: string, clerkUrl: string, db: import("pg").Client, ids: Record<Person, string>) {
  const shared = { DEV_AUTH_BYPASS: "true", CLUSTER_BUS: "postgres" };
  const pair = await startPair(url, clerkUrl, shared);
  const sibling = await startNode(url, clerkUrl, shared);
  const writers = [
    { writer: pair.node, other: sibling, server: "5e000000-0000-4000-8000-0000000000c1" },
    { writer: sibling, other: pair.node, server: "5e000000-0000-4000-8000-0000000000c2" },
  ];
  let slowest = 0;
  for (const [turn, { writer, other, server }] of writers.entries()) {
    const cargos = await buildChanging(db, ids, server);
    const asks: [Person, "roles" | "invites" | "bans"][] = [
      ["owner", "bans"],
      ["admin", "invites"],
      ["admin", "roles"],
      ["manager", "invites"],
      ["member", "roles"],
      ["banner", "roles"],
      ["banner", "bans"],
      ["stacked", "invites"],
    ];
    const look = async (after: string, now: Record<string, number>) => {
      for (const [who, list] of asks) {
        const one: Case = {
          name: `changed, by node ${turn + 1}: ${after}: ${list} as ${who}`,
          path: `/api/servers/${server}/${list}`,
          headers: { authorization: `Bearer ${devToken(who)}` },
          status: now[`${who} ${list}`] ?? 200,
        };
        const rust = await send(pair.rust.port, one);
        const node = await send(writer.port, one);
        record(one, differences(one, node, rust));
        const from = performance.now();
        let late = await send(other.port, one);
        while (late.status !== node.status && performance.now() - from < 5_000) {
          await sleep(5);
          late = await send(other.port, one);
        }
        slowest = Math.max(slowest, performance.now() - from);
        record({ ...one, name: `${one.name}, the other node` }, differences(one, late, rust));
      }
    };
    const write = async (who: Person, method: string, path: string, body?: unknown) => {
      const headers = { authorization: `Bearer ${devToken(who)}`, "content-type": "application/json" };
      const answer = await send(writer.port, { method, path, headers, body: body && JSON.stringify(body) });
      if (answer.status >= 300) throw new Error(`${method} ${path}: ${answer.status} ${answer.body}`);
    };
    const here = `/api/servers/${server}`;
    const now: Record<string, number> = { "stacked invites": 403 };
    await look("before", now);
    await write("owner", "PATCH", `${here}/members/${ids.admin}`, { role: "member" });
    await look("an admin is demoted", Object.assign(now, { "admin invites": 403 }));
    await write("owner", "DELETE", `${here}/members/${ids.manager}/roles/${cargos.manager}`);
    await look("a cargo is taken away", Object.assign(now, { "manager invites": 403 }));
    await write("owner", "DELETE", `${here}/members/${ids.member}`, { ban: false });
    await look("a member is kicked", Object.assign(now, { "member roles": 404 }));
    await write("owner", "POST", `${here}/bans`, { userId: ids.banner });
    await look("a member is banned", Object.assign(now, { "banner roles": 404, "banner bans": 404 }));
    await write("owner", "PATCH", here, { ownerId: ids.stacked });
    await look("the server has another owner", Object.assign(now, { "stacked invites": 200 }));
    // Handing a server over leaves an admin behind.
    await write("stacked", "PATCH", `${here}/members/${ids.owner}`, { role: "member" });
    await look("who owned it is demoted", Object.assign(now, { "owner bans": 403 }));
    await write("stacked", "DELETE", here);
    const gone = Object.fromEntries(asks.map(([who, list]) => [`${who} ${list}`, 404]));
    await look("the server is deleted", gone);
  }
  // Rust has nobody to hand an account it does not know to, here, and says so.
  const { rows } = await db.query(`SELECT username || '#' || discriminator AS tag FROM users WHERE id = $1`, [ids.manager]);
  const headers = { authorization: `Bearer ${devToken("manager")}`, "content-type": "application/json" };
  const roles = { path: `/api/servers/${SERVER}/roles`, headers };
  const before = await send(pair.rust.port, roles);
  const stamp = (value: string) =>
    db.query(`UPDATE users SET deletion_started_at = ${value} WHERE id = $1`, [ids.manager]);
  await stamp("NOW()");
  const leaving = await send(pair.rust.port, roles);
  await stamp("NULL");
  const stayed = await send(pair.rust.port, roles);
  record(
    { name: "changed: an account whose deletion has begun", status: 503, ...roles },
    leaving.status === 503 && stayed.status === 200 ? [] : [`during ${leaving.status}, called off ${stayed.status}`],
  );
  const body = JSON.stringify({ confirm: rows[0].tag });
  const deleted = await send(pair.node.port, { method: "DELETE", path: "/api/me", headers, body });
  const after = await send(pair.rust.port, roles);
  record(
    { name: "changed: an account is deleted", status: 503, ...roles },
    before.status === 200 && deleted.status < 300 && after.status === 503
      ? []
      : [`before ${before.status}, deleting ${deleted.status} ${deleted.body}, after ${after.status}`],
  );
  console.log(`  the other node was never more than ${Math.ceil(slowest)} ms behind`);
  sibling.child.kill("SIGKILL");
  await stop(pair);
}

async function strict(url: string, clerkUrl: string, db: import("pg").Client): Promise<void> {
  const pair = await startPair(url, clerkUrl, {
    CORS_ALLOWED_ORIGINS: "https://pqp.gg, https://app.pqp.gg/",
    CLERK_AUTHORIZED_PARTIES: "https://pqp.gg,https://app.pqp.gg",
    TRUST_PROXY: "1",
    RATE_LIMIT_ANON_CAPACITY: String(ANON_CAPACITY),
    RATE_LIMIT_ANON_REFILL: String(REFILL),
    RATE_LIMIT_API_CAPACITY: String(API_CAPACITY),
    RATE_LIMIT_API_REFILL: String(REFILL),
  });
  // Node creates the accounts; Rust reads them. See identity.rs.
  const people = ["user_contract", "user_burner", "user_invites", "user_bans"];
  const cases = strictCases("user_contract", "user_burner");
  const burner = cases.find((one) => one.times === API_CAPACITY + 1)!.headers!.authorization!;
  met.set(burner, performance.now());
  for (const sub of people) {
    const authorization = sub === "user_burner" ? burner : `Bearer ${mint({ sub })}`;
    const answer = await send(pair.node.port, { path: "/api/me", headers: { authorization } });
    if (answer.status !== 200) throw new Error(`/api/me as ${sub}: ${answer.status} ${answer.body}`);
  }
  await db.query(
    `WITH people AS (
       UPDATE users SET age_checked_at = NOW(), age_check_passed = TRUE
        WHERE clerk_id = ANY($1) RETURNING id)
     INSERT INTO server_members (server_id, user_id, role) SELECT $2, id, 'member' FROM people`,
    [people, SERVER],
  );
  await db.query(
    `INSERT INTO member_roles (server_id, user_id, role_id)
     SELECT $1, u.id, r.id FROM users u JOIN roles r ON r.server_id = $1
      AND r.name = CASE u.clerk_id WHEN 'user_invites' THEN 'Gerência ✨' WHEN 'user_bans' THEN 'Porteiro' END`,
    [SERVER],
  );
  for (const one of cases) await compare(pair, one);
  await inTurns(pair);
  await expiring(pair);
  await stop(pair);
  await keys(url);
}

/** From an address of its own, or the anonymous limit would answer. */
const signedIn = (token: string, host: number) => ({
  authorization: `Bearer ${token}`,
  "x-forwarded-for": `198.51.100.${host}`,
});

/** Three accounts that may see different lists, one after the other and all at once. */
async function inTurns(pair: Pair): Promise<void> {
  const may: Record<string, Record<string, number>> = {
    user_contract: { roles: 200, invites: 403, bans: 403 },
    user_invites: { roles: 200, invites: 200, bans: 403 },
    user_bans: { roles: 200, invites: 403, bans: 200 },
  };
  const cases: Case[] = [];
  for (const list of ["roles", "invites", "bans"]) {
    for (const [index, [sub, statuses]] of Object.entries(may).entries()) {
      cases.push({
        name: `in turns: ${list} as ${sub}`,
        path: `/api/servers/${SERVER}/${list}`,
        headers: signedIn(mint({ sub }), 10 + index),
        status: statuses[list]!,
      });
    }
  }
  for (const one of cases) await compare(pair, one);
  const node = await Promise.all(cases.map((one) => send(pair.node.port, one)));
  const crowd = [...cases, ...cases, ...cases];
  const rust = await Promise.all(crowd.map((one) => send(pair.rust.port, one)));
  for (const [index, one] of crowd.entries()) {
    record({ ...one, name: `${one.name}, all at once` }, differences(one, node[index % cases.length]!, rust[index]!));
  }
}

/** The very same token, before its time is up and after. */
async function expiring(pair: Pair): Promise<void> {
  // Both allow five seconds of clock skew: two or three of them are left.
  const exp = Math.floor(Date.now() / 1000) - 2;
  const headers = signedIn(mint({ sub: "user_invites", exp }), 20);
  const one = { path: `/api/servers/${SERVER}/invites`, headers };
  await compare(pair, { ...one, name: "expiring: a token in its last seconds", status: 200 });
  await sleep((exp + 5) * 1000 - Date.now() + 200);
  await compare(pair, { ...one, name: "expiring: the same token, too late", status: 401 });
}

/**
 * Clerk's keys: one is withdrawn, and Clerk is away. Rust alone, because
 * Clerk's library keeps a key for five minutes whatever we do, and drops them
 * all at the first failed fetch, which is the one difference made on purpose.
 */
async function keys(databaseUrl: string): Promise<void> {
  const clerk = await startClerk();
  closers.push(clerk.close);
  const startRust = () =>
    start("rust", RUST_BIN, [], { ...environment(databaseUrl, { TRUST_PROXY: "1" }), CLERK_API_URL: clerk.url, CLERK_JWKS_TTL_MS: "500" });
  const ask = async (rust: Api, key: "ours" | "next" = "ours") => {
    const from = performance.now();
    const token = mint({ sub: "user_contract" }, { key });
    const { status } = await send(rust.port, { path: `/api/servers/${SERVER}/roles`, headers: signedIn(token, 30) });
    return { status, took: performance.now() - from };
  };
  const check = (name: string, ...problems: (string | false)[]) =>
    record({ name: `keys: ${name}`, path: "", status: 200 }, problems.filter((one) => one !== false));
  // Rust asks Clerk at most once in five seconds.
  const pause = () => sleep(5_200);

  let rust = await startRust();
  const first = await ask(rust);
  check("fetched for the first request", first.status !== 200 && `got ${first.status}`);
  clerk.now.state = "down";
  await pause();
  const before = clerk.now.asked;
  const away = await ask(rust);
  check(
    "Clerk is away: a key we have goes on working",
    away.status !== 200 && `got ${away.status}`,
    clerk.now.asked === before && "Clerk was not asked, so nothing was tried",
  );
  Object.assign(clerk.now, { state: "up", withdrawn: true });
  await pause();
  const withdrawn = await ask(rust);
  check("a withdrawn key is refused", withdrawn.status !== 401 && `got ${withdrawn.status}`);
  const successor = await ask(rust, "next");
  check("its successor is accepted", successor.status !== 200 && `got ${successor.status}`);
  rust.child.kill("SIGKILL");
  await rust.exited;

  clerk.now.withdrawn = false;
  for (const state of ["down", "silent"] as const) {
    clerk.now.state = state;
    rust = await startRust();
    // 503 and not 401: an app that hears 401 signs the person out.
    const cold = await ask(rust);
    check(
      `Clerk is ${state} and we have no key: said in time, and not as a 401`,
      cold.status !== 503 && `got ${cold.status}`,
      cold.took > 4_000 && `after ${Math.round(cold.took)} ms`,
    );
    clerk.now.state = "up";
    const back = await until("Clerk", 20_000, async () => (await ask(rust)).status === 200).then(() => true, () => false);
    check(`Clerk was ${state} and is back`, !back && "nobody gets in");
    rust.child.kill("SIGKILL");
    await rust.exited;
  }
  clerk.close();
}

async function outage(url: string, clerkUrl: string): Promise<void> {
  const relay = await startRelay(new URL(url));
  closers.push(() => relay.close());
  const pair = await startPair(relay.url, clerkUrl, { DEV_AUTH_BYPASS: "true" });
  const read: Case = {
    name: "outage: a read while Postgres is gone",
    path: `/api/servers/${SERVER}/bans`,
    headers: { authorization: `Bearer ${devToken("owner")}` },
    status: 503,
  };
  /** A breaker that never moves is a difference, and not a harness that fell over. */
  const both = async (name: string, status: number, body: string) => {
    const waits = [pair.node, pair.rust].map(async (api) => {
      const from = performance.now();
      const there = async () => {
        const answer = await send(api.port, read).catch(() => null);
        return answer?.status === status && answer.body.includes(body);
      };
      const arrived = await until(name, 45_000, there).then(() => true, () => false);
      return { api, arrived, seconds: ((performance.now() - from) / 1000).toFixed(1) };
    });
    const all = await Promise.all(waits);
    console.log(`  ${name}: ${all.map((one) => `${one.api.name} ${one.seconds} s`).join(", ")}`);
    const never = all.filter((one) => !one.arrived).map((one) => `${one.api.name} never did`);
    record({ ...read, name: `outage: ${name}` }, never);
    return never.length === 0;
  };
  await compare(pair, { ...read, name: "outage: before", status: 200 });
  // Refused at once, and then a network that swallows everything.
  for (const how of ["cut", "silent"] as const) {
    relay.set(how);
    // Nobody either side has met yet, so this waits on their account.
    const newcomer = { ...read, headers: { authorization: `Bearer ${devToken("admin")}` } };
    const waiting = new Set([pair.node, pair.rust]);
    const stuck = [...waiting].map((api) =>
      send(api.port, newcomer).catch(() => null).finally(() => waiting.delete(api)),
    );
    if (!(await both(`${how}: the breaker opens`, 503, "database_unavailable"))) break;
    if (how === "silent") {
      if (!waiting.has(pair.node)) throw new Error("Node's first lookup was over before the breaker opened");
      const from = performance.now();
      await compare(pair, { ...newcomer, name: "outage, silent: nobody joins a lookup that is stuck" });
      const took = performance.now() - from;
      record(
        { ...newcomer, name: "outage, silent: and they are told at once" },
        took < 2_000 ? [] : [`the two answers took ${Math.round(took)} ms`],
      );
    }
    await Promise.all(stuck);
    await compare(pair, { ...read, name: `outage, ${how}: refused at once` });
    await compare(pair, { ...HEALTH, name: `outage, ${how}: /health stays green` });
    await compare(pair, { ...READY, name: `outage, ${how}: /ready goes red`, status: 503 }, steadyReady);
    relay.set("up");
    if (!(await both(`${how}: the breaker closes`, 200, "bans"))) break;
    await compare(pair, { ...read, name: `outage, ${how}: after`, status: 200 });
  }
  await stop(pair);
}

async function drain(url: string, clerkUrl: string): Promise<void> {
  const pair = await startPair(url, clerkUrl, { DEV_AUTH_BYPASS: "true" });
  for (const api of [pair.node, pair.rust]) api.child.kill("SIGTERM");
  await sleep(300);
  await compare(pair, { ...HEALTH, name: "drain: /health goes red first", status: 503 });
  await compare(pair, {
    name: "drain: work is still answered",
    path: `/api/servers/${SERVER}/roles`,
    headers: { authorization: `Bearer ${devToken("owner")}` },
    status: 200,
  });
  // Both promise to be gone 25 seconds after the signal.
  const late = sleep(35_000).then(() => "still running" as const);
  const codes = await Promise.all([pair.node, pair.rust].map((api) => Promise.race([api.exited, late])));
  record(
    { ...HEALTH, name: "drain: both exit 0" },
    codes.every((code) => code === 0) ? [] : [`exit codes: node ${codes[0]}, rust ${codes[1]}`],
  );
}

// --------------------------------------------------------------------- main

const name = `pqp_rust_contract_${process.pid}`;
const control = new Client({ connectionString: admin.toString() });
await control.connect();
await control.query(`CREATE DATABASE ${name}`);
const scratch = new URL(admin);
scratch.pathname = `/${name}`;
const url = scratch.toString();
const clerk = await startClerk();
const db = new Client({ connectionString: url });

async function connect(): Promise<import("pg").Client> {
  const client = new Client({ connectionString: url });
  // Left open when a phase fails, and then the database is dropped under it.
  client.on("error", () => {});
  await client.connect();
  return client;
}

async function cleanUp(): Promise<void> {
  for (const api of running) api.child.kill("SIGKILL");
  for (const close of closers) close();
  clerk.close();
  await db.end().catch(() => {});
  await control.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await control.end();
}
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => void cleanUp().finally(() => process.exit(1)));
}

try {
  // Node applies the schema and creates the accounts, as it does for real.
  const first = await startPair(url, clerk.url, { DEV_AUTH_BYPASS: "true" });
  const ids = {} as Record<Person, string>;
  await db.connect();
  for (const who of CAST) {
    const headers = { authorization: `Bearer ${devToken(who)}` };
    const answer = await send(first.node.port, { path: "/api/me", headers });
    if (answer.status !== 200) throw new Error(`/api/me as ${who}: ${answer.status} ${answer.body}`);
    const { rows } = await db.query(`SELECT id FROM users WHERE clerk_id = $1`, [`dev_local_user_${who}`]);
    ids[who] = rows[0].id;
  }
  await stop(first);
  await build(db, ids);

  const tools = { url, clerkUrl: clerk.url, db, ids, environment, startNode, startPair, stop, record, differences, closers };
  const phases: Record<string, () => Promise<void>> = {
    config: () => configs(tools),
    "config-switch": () => configSwitch(tools),
    "config-proxy": () => configProxy(tools),
    open: () => open(url, clerk.url),
    forward: () => forward(url, clerk.url),
    reuse: () => reuse(url),
    switch: () => switches(url, clerk.url, db),
    changed: () => changed(url, clerk.url, db, ids),
    strict: () => strict(url, clerk.url, db),
    outage: () => outage(url, clerk.url),
    proxy: async () => {
      const before = failures.length;
      try {
        await proxied(url, clerk.url, db, { environment, startNode, record, connect, closers });
      } catch (error) {
        // One fault leads into the next here. What a failed check left behind
        // can stop the rest; with nothing failed, the harness itself is broken.
        if (failures.length === before) throw error;
        console.log(`  the rest of proxy was not run: ${error}`);
      }
    },
    drain: () => drain(url, clerk.url),
  };
  for (const phase of PHASES) {
    const before = compared;
    await phases[phase]!();
    console.log(`${phase}: ${compared - before} compared`);
  }

  const evidence = (route: string) => (route.endsWith("/config") ? "config" : "open");
  if (PHASES.includes("open") || PHASES.includes("config")) {
    const served = execFileSync(RUST_BIN, ["routes"], { encoding: "utf8" })
      .trim()
      .split("\n")
      .filter((route) => PHASES.includes(evidence(route)));
    for (const route of served) {
      const seen = proven.get(route);
      if (!seen?.ok || !seen.refused) {
        failures.push(route);
        console.log(`  FAIL  ${route} is served by Rust without a 200 case and a refusal case`);
      }
    }
    console.log(`${served.length} ported routes, each with an answer and a refusal compared`);
  }
} finally {
  await cleanUp();
}

if (failures.length > 0) {
  console.log(`\nNOT EQUAL: ${failures.length} of ${compared} differ`);
  process.exit(1);
}
console.log(`\nEQUAL: ${compared} comparisons, no difference`);
// The drain phase's 35 second timer is still pending.
process.exit(0);
