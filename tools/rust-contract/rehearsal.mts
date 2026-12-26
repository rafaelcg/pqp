/**
 * THE REHEARSAL: production's shape on one laptop, with people using it, while
 * things break.
 *
 *   caddy (the real Caddyfile) -> rust -> node a, node b -> Postgres
 *
 *   cargo build --release --manifest-path rust/Cargo.toml -p pqp-server
 *   HARNESS_PG_URL=postgres://... node tools/rust-contract/rehearsal.mts
 *     [settings|config] [--only killed,hangs] [--without-rust]
 *
 * Sixteen clients ask through Caddy without a pause and check every answer
 * against the one Node gave before anything broke. Whatever a person would have
 * noticed is counted: another status, another body, a broken connection.
 * `--without-rust` runs the same with the switch file absent, which is today's
 * production, so that what Rust adds can be told from what was already so.
 *
 * Needs `caddy` and `openssl`. Everything is on 127.0.0.1, in a scratch
 * database and a temporary folder, and the script ends itself after 15 minutes.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { Agent, request as httpsRequest } from "node:https";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeCertificate, writeCaddyfile } from "./caddy.mts";
import { devToken } from "./cases.mts";
import {
  blankedDotenv,
  freePort,
  launch,
  readMetrics,
  REPO,
  running,
  send,
  sleep,
  start,
  startRelay,
  until,
  type Api,
} from "./process.mts";
import { build, CAST, EMPTY_SERVER, SERVER, type Person } from "./world.mts";

setTimeout(() => {
  console.error("fifteen minutes: giving up");
  process.exit(2);
}, 15 * 60_000).unref();

const { Client } = createRequire(join(REPO, "server/package.json"))("pg") as typeof import("pg");
const RUST = process.env.PQP_SERVER_BIN ?? join(REPO, "rust/target/release/pqp-server");
const WITH_RUST = !process.argv.includes("--without-rust");
const only = process.argv.indexOf("--only");
const ONLY = only > 0 ? process.argv[only + 1]!.split(",") : null;
const NAME = process.argv[2]?.startsWith("--") ? "settings" : (process.argv[2] ?? "settings");
const CLIENTS = 16;
const OPERATOR = "rehearsal-operator-token-0123456789abcdef";

const admin = new URL(process.env.HARNESS_PG_URL ?? "");
if (!["127.0.0.1", "localhost"].includes(admin.hostname)) throw new Error("a LOCAL Postgres only");

// ---------------------------------------------------------------- the stage

const DIR = mkdtempSync(join(tmpdir(), "pqp-rehearsal-"));
const database = `pqp_rehearsal_${process.pid}`;
const control = new Client({ connectionString: admin.toString() });
await control.connect();
await control.query(`CREATE DATABASE ${database}`);
const scratch = new URL(admin);
scratch.pathname = `/${database}`;
const db = new Client({ connectionString: scratch.toString() });

/** Node's way to Postgres and Rust's, so that either can lose its own. */
const nodeDb = await startRelay(scratch);
const rustDb = await startRelay(scratch);

const ports = {
  a: await freePort(),
  b: await freePort(),
  rust: await freePort(),
  rustMetrics: await freePort(),
  https: await freePort(),
  caddyMetrics: await freePort(),
  caddyAdmin: await freePort(),
};

const environment = {
  ...blankedDotenv(),
  NODE_ENV: "development",
  LISTEN_HOST: "127.0.0.1",
  DEV_AUTH_BYPASS: "true",
  CLUSTER_BUS: "postgres",
  VOICE_REGISTRY: "postgres",
  TRUST_PROXY: "true",
  PG_POOL_MAX: "8",
  APP_VERSION: "rehearsal",
  // The clients are few and ask without a pause; their limits are not the point.
  RATE_LIMIT_ANON_CAPACITY: "1000000",
  RATE_LIMIT_ANON_REFILL: "1000000",
  RATE_LIMIT_API_CAPACITY: "1000000",
  RATE_LIMIT_API_REFILL: "1000000",
  RATE_LIMIT_OPERATOR_CAPACITY: "1000000",
  RATE_LIMIT_OPERATOR_REFILL: "1000000",
  RATE_LIMIT_WRITE_CAPACITY: "1000000",
  RATE_LIMIT_WRITE_REFILL: "1000000",
};
const startNode = (name: "a" | "b") =>
  start(name, "node", ["dist/index.js"], {
    ...environment,
    DATABASE_URL: nodeDb.url,
    DEV_SEED: "false",
    WORKER_MODE: "api",
    ADMIN_METRICS_TOKEN: OPERATOR,
  }, ports[name]);
const startRust = (nodes = `127.0.0.1:${ports.a},127.0.0.1:${ports.b}`) =>
  start("rust", RUST, [], {
    ...environment,
    DATABASE_URL: rustDb.url,
    NODE_UPSTREAMS: nodes,
    METRICS_LISTEN: `127.0.0.1:${ports.rustMetrics}`,
  }, ports.rust);

/** The runbook's one line, and taking it away again. */
function route(on: boolean): void {
  mkdirSync(join(DIR, "rust"), { recursive: true });
  const file = join(DIR, "rust", group.file);
  if (on) writeFileSync(file, `import ${group.live}\n`);
  else rmSync(file, { force: true });
}
const reload = () =>
  execFileSync("caddy", ["reload", "--config", join(DIR, "Caddyfile"), "--address", `127.0.0.1:${ports.caddyAdmin}`, "--force"], {
    stdio: "ignore",
    timeout: 20_000,
  });

// -------------------------------------------------------------- the clients

interface Ask {
  method: string;
  path: string;
  who: Person;
  body?: string;
  moved: boolean;
}
const list = (server: string, what: string, who: Person): Ask => ({
  method: "GET",
  path: `/api/servers/${server}/${what}`,
  who,
  moved: true,
});
const config = (path: string, who: Person): Ask => ({ method: "GET", path: `/api/${path}`, who, moved: true });

interface Group {
  /** Its switch, and its snippet in the Caddyfile. */
  live: string;
  file: string;
  perServer: boolean;
  asks: Ask[];
  /** The nearest things to a read that moved, which must not go by way of Rust. */
  others: { method: string; path: string; body?: string }[];
  /** What Rust loses the right to read in `errors`, and whether it has to start again to miss it. */
  table: string;
  forgets: boolean;
}
const groups: Record<string, Group> = {
  settings: {
    live: "rust_server_settings",
    file: "server-settings.caddy",
    perServer: true,
    asks: [
      list(SERVER, "roles", "owner"),
      list(SERVER, "roles", "member"),
      list(SERVER, "invites", "manager"),
      list(SERVER, "invites", "member"),
      list(SERVER, "bans", "admin"),
      list(SERVER, "bans", "owner"),
      list(EMPTY_SERVER, "roles", "stranger"),
    ],
    others: [
      { method: "POST", path: `/api/servers/${EMPTY_SERVER}/roles`, body: "{}" },
      { method: "GET", path: `/api/servers/${SERVER}/roles/x` },
      { method: "GET", path: "/api/servers" },
    ],
    table: "server_bans",
    forgets: false,
  },
  config: {
    live: "rust_config_reads",
    file: "config-reads.caddy",
    perServer: false,
    asks: [
      config("fun/config", "owner"),
      config("onboarding/config", "member"),
      config(`voice/config?serverId=${SERVER}`, "manager"),
      config("voice/config", "stranger"),
      config("fun/config", "pending"),
      config("onboarding/config", "admin"),
      // The first group, whose rule is in place and whose switch is off.
      { ...list(SERVER, "bans", "admin"), moved: false },
    ],
    others: [
      { method: "POST", path: "/api/voice/config", body: "{}" },
      { method: "GET", path: "/api/voice/config/x" },
      { method: "GET", path: "/api/voice/backend" },
    ],
    table: "users",
    forgets: true,
  },
};
const group = groups[NAME]!;
if (!group) throw new Error(`which group? ${Object.keys(groups).join(", ")}`);
const ASKS: Ask[] = [
  ...group.asks,
  { method: "GET", path: "/api/servers", who: "member", moved: false },
  { method: "PATCH", path: "/api/me", who: "banner", body: '{"displayName":"Ensaio"}', moved: false },
];

const agent = new Agent({ keepAlive: true, maxSockets: CLIENTS * 2 });
let viewer = 0;
function ask(one: Ask, agentToUse: Agent = agent): Promise<{ status: number; body: string }> {
  viewer = (viewer + 1) % 250;
  return new Promise((done, fail) => {
    const req = httpsRequest({
      host: "127.0.0.1",
      port: ports.https,
      servername: "api.pqp.gg",
      rejectUnauthorized: false,
      agent: agentToUse,
      method: one.method,
      path: one.path,
      headers: {
        host: "api.pqp.gg",
        "cf-connecting-ip": `203.0.113.${viewer}`,
        authorization: `Bearer ${devToken(one.who)}`,
        ...(one.body ? { "content-type": "application/json", "content-length": Buffer.byteLength(one.body) } : {}),
      },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("error", fail);
      res.on("end", () => done({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }));
    });
    req.setTimeout(30_000, () => req.destroy(new Error("nothing for 30 s")));
    req.on("error", fail);
    req.end(one.body);
  });
}

const expected = new Map<Ask, string>();
const say = (answer: { status: number; body: string }) => `${answer.status} ${answer.body}`;

interface Tally {
  asked: number;
  moved: number;
  wrong: Map<string, number>;
  took: number[];
}

/** Everybody asks until `during` is over, and a second more. */
async function traffic(during: () => Promise<void>): Promise<Tally> {
  const tally: Tally = { asked: 0, moved: 0, wrong: new Map(), took: [] };
  let going = true;
  const client = async (offset: number) => {
    for (let turn = offset; going; turn += 1) {
      const one = ASKS[turn % ASKS.length]!;
      const began = performance.now();
      const problem = await ask(one).then(
        (answer) => (say(answer) === expected.get(one) ? null : `${answer.status} ${answer.body.slice(0, 60)}`),
        (error: Error) => error.message,
      );
      const took = performance.now() - began;
      tally.asked += 1;
      if (one.moved) {
        tally.moved += 1;
        tally.took.push(took);
      }
      if (problem !== null) {
        const what = `${one.moved ? "moved" : "other"}: ${problem}`;
        tally.wrong.set(what, (tally.wrong.get(what) ?? 0) + 1);
      }
      // About a thousand requests a second between them, not a stress test.
      await sleep(8);
    }
  };
  const clients = Array.from({ length: CLIENTS }, (_, index) => client(index));
  try {
    await sleep(1_000);
    await during();
    await sleep(1_000);
  } finally {
    going = false;
  }
  await Promise.all(clients);
  return tally;
}

// ------------------------------------------------------------- the scenarios

let a: Api;
let b: Api;
let rust: Api | null = null;
const rustMetrics = () => readMetrics(ports.rustMetrics);
const flip = async (key: string, enabled: boolean | null, serverId?: string) => {
  const answer = await send(ports.a, {
    method: "PUT",
    path: serverId ? "/api/admin/flag-overrides" : "/api/admin/flags",
    headers: { authorization: `Bearer ${OPERATOR}`, "content-type": "application/json" },
    body: JSON.stringify({ key, enabled, serverId }),
  });
  if (answer.status !== 200) throw new Error(`flag: ${answer.status} ${answer.body}`);
};
const LIVE = group.live;
const SHADOW = `${group.live}_shadow`;
const isLive = () =>
  until("Rust to be live", 15_000, async () => (await rustMetrics())("pqp_flag_on", `"${LIVE}"`) === 1);

async function kill(api: Api, signal: NodeJS.Signals): Promise<void> {
  api.child.kill(signal);
  await api.exited;
}
/** What pqp-deploy.sh does: one replica at a time, the next only when it is back. */
async function deployNode(): Promise<void> {
  await kill(a, "SIGTERM");
  a = await startNode("a");
  await sleep(6_000); // Caddy looks every five seconds
  await kill(b, "SIGTERM");
  b = await startNode("b");
}
async function deployRust(): Promise<void> {
  if (!rust) return;
  await kill(rust, "SIGTERM");
  rust = await startRust();
}

const failures: string[] = [];
/** What reaches Node by way of Rust, and what must never go that way. */
async function checkTheWire(): Promise<void> {
  // In Node's place, something that repeats what it was sent.
  const echo = createServer((req, res) => {
    req.resume();
    res.end(JSON.stringify({ headers: req.rawHeaders }));
  });
  await new Promise<void>((done) => echo.listen(0, "127.0.0.1", done));
  await kill(rust!, "SIGTERM");
  rust = await startRust(`127.0.0.1:${(echo.address() as AddressInfo).port}`);
  // In shadow Rust asks Node itself. Switched off, it leaves that to Caddy.
  await flip(LIVE, false);
  await flip(SHADOW, true);
  let seen: { headers: string[] } = { headers: [] };
  await until("Rust to hand a request to the echo", 30_000, async () => {
    const { body } = await ask(ASKS[0]!);
    if (body.includes('"headers"')) seen = JSON.parse(body);
    return seen.headers.length > 0;
  });
  const values = (name: string) =>
    seen.headers.filter((_, index) => index % 2 === 1 && seen.headers[index - 1]!.toLowerCase() === name);
  const once = (name: string, value: string) => {
    const got = values(name);
    if (got.length !== 1 || got[0] !== value) failures.push(`${name} reached Node as ${JSON.stringify(got)}, not once as ${value}`);
  };
  once("x-forwarded-for", `203.0.113.${viewer}`);
  once("cf-connecting-ip", `203.0.113.${viewer}`);
  once("host", "api.pqp.gg");
  once("authorization", `Bearer ${devToken(ASKS[0]!.who)}`);

  const asked = async () => (await rustMetrics())("pqp_http_requests_total");
  const before = await asked();
  const upgraded = await new Promise<number>((done, fail) => {
    const req = httpsRequest({
      host: "127.0.0.1",
      port: ports.https,
      servername: "api.pqp.gg",
      rejectUnauthorized: false,
      path: "/ws",
      headers: {
        host: "api.pqp.gg",
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": "cGVuc2FuZG8gZW0gdHVkbw==",
      },
    });
    req.on("upgrade", (_, socket) => {
      socket.destroy();
      done(101);
    });
    req.on("response", (res) => done(res.statusCode ?? 0));
    req.on("error", fail);
    req.end();
  });
  if (upgraded !== 101) failures.push(`/ws answered ${upgraded}`);
  for (const one of group.others) {
    const { body } = await ask({ ...one, who: "stranger", moved: false });
    if (body.includes('"headers"')) failures.push(`${one.method} ${one.path} went by way of Rust`);
  }
  if ((await asked()) !== before) failures.push("/ws, a write or another path reached Rust");

  await kill(rust, "SIGTERM");
  echo.close();
  rust = await startRust();
  await flip(SHADOW, false);
  await flip(LIVE, true);
  await isLive();
}

interface Scenario {
  name: string;
  what: string;
  /** Pointless with no Rust in the picture. */
  rustOnly?: boolean;
  /** The database is away, so 503 is the right answer. */
  mayRefuse?: boolean;
  run: () => Promise<void>;
}
const scenarios: Scenario[] = [
  { name: "steady", what: "nothing happens for ten seconds", run: () => sleep(10_000) },
  {
    name: "killed",
    what: "Rust is killed (SIGKILL) three times, and comes back",
    rustOnly: true,
    run: async () => {
      for (let i = 0; i < 3; i += 1) {
        await kill(rust!, "SIGKILL");
        await sleep(2_500);
        rust = await startRust();
        // Caddy leaves it alone for a while after it failed. Killing it again
        // before it carries traffic would prove nothing.
        await until("traffic through Rust again", 30_000, async () =>
          (await rustMetrics())("pqp_http_requests_total", 'route="GET') > 500);
      }
    },
  },
  {
    name: "hangs",
    what: "Rust accepts requests and says nothing for twenty seconds (SIGSTOP)",
    rustOnly: true,
    run: async () => {
      rust!.child.kill("SIGSTOP");
      await sleep(20_000);
      rust!.child.kill("SIGCONT");
      await sleep(3_000);
    },
  },
  {
    name: "errors",
    what: `Rust's own query fails (it loses the right to read ${group.table})`,
    rustOnly: true,
    run: async () => {
      await db.query(`REVOKE SELECT ON ${group.table} FROM ${ROLE}`);
      if (group.forgets) await deployRust();
      await sleep(6_000);
      await db.query(`GRANT SELECT ON ${group.table} TO ${ROLE}`);
    },
  },
  {
    name: "own-database",
    what: "Rust alone is cut off from Postgres",
    rustOnly: true,
    run: async () => {
      rustDb.set("cut");
      await sleep(12_000);
      rustDb.set("up");
      await sleep(6_000);
    },
  },
  {
    name: "own-database-silent",
    what: "Rust alone hears nothing from Postgres: Node answers, late until Rust's breaker opens",
    rustOnly: true,
    run: async () => {
      rustDb.set("silent");
      await sleep(12_000);
      rustDb.set("up");
      await sleep(6_000);
    },
  },
  {
    name: "deploy-node-first",
    what: "a rolling deploy: Node a, Node b, then Rust",
    run: async () => {
      await deployNode();
      await deployRust();
    },
  },
  {
    name: "deploy-rust-first",
    what: "a rolling deploy: Rust, then Node a, Node b",
    run: async () => {
      await deployRust();
      await deployNode();
    },
  },
  {
    name: "flags",
    what: `both flags flipped sixty times, for everybody${group.perServer ? " and for one server" : ""}`,
    rustOnly: true,
    run: async () => {
      for (let i = 0; i < 15; i += 1) {
        await flip(LIVE, false);
        await sleep(100);
        await flip(SHADOW, true);
        await sleep(100);
        if (group.perServer) await flip(LIVE, true, SERVER);
        await sleep(100);
        if (group.perServer) await flip(LIVE, null, SERVER);
        await flip(LIVE, true);
        await sleep(100);
      }
    },
  },
  {
    name: "switch",
    what: "the Caddy rule taken out and put back, twice",
    rustOnly: true,
    run: async () => {
      for (const on of [false, true, false, true]) {
        route(on);
        reload();
        await sleep(2_000);
      }
    },
  },
  {
    name: "blip-cut",
    what: "Postgres refuses everybody for twenty seconds",
    mayRefuse: true,
    run: async () => {
      for (const relay of [nodeDb, rustDb]) relay.set("cut");
      await sleep(20_000);
      for (const relay of [nodeDb, rustDb]) relay.set("up");
      await sleep(12_000);
    },
  },
  {
    name: "blip-silent",
    what: "Postgres stops answering everybody for twenty seconds",
    mayRefuse: true,
    run: async () => {
      for (const relay of [nodeDb, rustDb]) relay.set("silent");
      await sleep(20_000);
      for (const relay of [nodeDb, rustDb]) relay.set("up");
      await sleep(12_000);
    },
  },
];

// --------------------------------------------------------------------- main

/** Rust's own database user, so that it can be given a problem of its own. */
const ROLE = `rehearsal_rust_${process.pid}`;

async function cleanUp(): Promise<void> {
  for (const api of running) api.child.kill("SIGKILL");
  nodeDb.close();
  rustDb.close();
  agent.destroy();
  await db.query(`DROP OWNED BY ${ROLE}`).catch(() => {});
  await db.end().catch(() => {});
  await control.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
  await control.query(`DROP ROLE IF EXISTS ${ROLE}`);
  await control.end();
  rmSync(DIR, { recursive: true, force: true });
}
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => void cleanUp().finally(() => process.exit(1)));
}

let failed = 0;
try {
  a = await startNode("a");
  b = await startNode("b");
  await db.connect();
  const ids = {} as Record<Person, string>;
  for (const who of CAST) {
    const answer = await send(ports.a, { path: "/api/me", headers: { authorization: `Bearer ${devToken(who)}` } });
    if (answer.status !== 200) throw new Error(`/api/me as ${who}: ${answer.status}`);
    const { rows } = await db.query(`SELECT id FROM users WHERE clerk_id = $1`, [`dev_local_user_${who}`]);
    ids[who] = rows[0].id;
  }
  await build(db, ids);
  await control.query(`CREATE ROLE ${ROLE} LOGIN`);
  await db.query(`GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${ROLE}`);
  const own = new URL(rustDb.url);
  own.username = ROLE;
  rustDb.url = own.toString();

  makeCertificate(DIR);
  const caddyfile = writeCaddyfile(DIR, {
    nodes: [ports.a, ports.b],
    rust: ports.rust,
    https: ports.https,
    metrics: ports.caddyMetrics,
    admin: ports.caddyAdmin,
  });
  route(false);
  if (WITH_RUST && NAME !== "settings") writeFileSync(join(DIR, "rust", groups.settings!.file), `import ${groups.settings!.live}\n`);
  // Its own HOME, so that nothing of this laptop's Caddy is touched.
  const caddy = await launch("caddy", "caddy", ["run", "--config", caddyfile], { HOME: DIR });
  await until("Caddy", 20_000, async () => {
    if (!running.has(caddy)) throw new Error(caddy.lines.slice(-5).join("\n"));
    return ask(ASKS[0]!).then((answer) => answer.status === 200, () => false);
  });
  for (const one of ASKS) {
    // The second time, so that a write has already had its effect.
    await ask(one);
    expected.set(one, say(await ask(one)));
  }
  if (WITH_RUST) {
    rust = await startRust();
    route(true);
    reload();
    await flip(LIVE, true);
    await isLive();
    await checkTheWire();
    for (const failure of failures) console.log(`FAIL  ${failure}`);
    failed += failures.length;
    if (failures.length === 0) console.log("ok    the wire: one client address, one host, one token; no /ws, no write, no other path through Rust");
  }

  for (const scenario of scenarios) {
    if ((ONLY && !ONLY.includes(scenario.name)) || (scenario.rustOnly && !WITH_RUST)) continue;
    const before = rust ? await rustMetrics() : null;
    const from = rust;
    const tally = await traffic(scenario.run);
    tally.took.sort((x, y) => x - y);
    const at = (share: number) => Math.round(tally.took[Math.floor((tally.took.length - 1) * share)] ?? 0);
    const wrong = [...tally.wrong].filter(([what]) => !(scenario.mayRefuse && /: 50[03] /.test(what)));
    if (wrong.length > 0) failed += 1;
    console.log(`\n${wrong.length > 0 ? "FAIL" : "ok  "}  ${scenario.name}: ${scenario.what}`);
    console.log(
      `      ${tally.asked} requests, ${tally.moved} for moved routes: p50 ${at(0.5)} ms, p99 ${at(0.99)} ms, slowest ${at(1)} ms`,
    );
    for (const [what, count] of tally.wrong) console.log(`      ${count} x ${what}`);
    if (rust && running.has(rust)) {
      const now = await rustMetrics();
      const change = (name: string, ...labels: string[]) =>
        now(name, ...labels) - (from === rust && before ? before(name, ...labels) : 0);
      const reasons = ["flag-off", "shadow", "failed", "database-unavailable"]
        .map((reason) => `${reason} ${change("pqp_forwarded_total", `reason="${reason}"`)}`)
        .join(", ");
      console.log(`      since Rust last started or since before: ${change("pqp_http_requests_total", 'route="GET')} through Rust; to Node: ${reasons}`);
      const different = change("pqp_shadow_total", 'result="different"');
      if (different > 0) {
        failed += 1;
        console.log(`      FAIL  ${different} answers differed in shadow`);
      }
    }
    // Everybody well again before the next one.
    await until("everybody to recover", 40_000, async () => {
      const answers = await Promise.all(ASKS.map((one) => ask(one).then((answer) => say(answer) === expected.get(one), () => false)));
      return answers.every(Boolean);
    });
    if (rust) await isLive();
  }

  if (rust && !ONLY) {
    const rss = (api: Api) => {
      const kb = execFileSync("ps", ["-o", "rss=", "-p", String(api.child.pid)], { encoding: "utf8" });
      return `${Math.round(Number(kb) / 1024)} MB`;
    };
    console.log(`\nmemory now: rust ${rss(rust)}, node a ${rss(a)}`);
  }
} finally {
  await cleanUp();
}
console.log(
  failed > 0
    ? `\n${failed} scenarios had an effect a person would see`
    : "\nNothing a person would see, except 500 and 503 while the database was away for everybody",
);
process.exit(failed > 0 ? 1 : 0);
