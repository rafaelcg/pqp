/**
 * The three configs of step 3, both sides, as phases of `run.mts`:
 *
 *   config          every flag, row, variable and spelling; tokens
 *   config-switch   the group's own two flags; a flag that is flipped; an
 *                   account that goes away while Rust remembers it
 *   config-proxy    the Caddyfile, with this group's rule and the first group's
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpsRequest } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Client } from "pg";
import { devToken, type Case } from "./cases.mts";
import { makeCertificate, writeCaddyfile } from "./caddy.mts";
import { mint } from "./clerk.mts";
import { freePort, launch, readMetrics, RUST_BIN, send, start, startRelay, until, type Answer, type Api } from "./process.mts";
import { CONFIG_SETUPS, strictStep3Cases, type Step3Case } from "./step3-cases.mts";
import { SUSPENDED_SERVER } from "./step3-world.mts";
import { SERVER, type Person } from "./world.mts";

export const LIVE = "rust_config_reads";
export const SHADOW = "rust_config_reads_shadow";
const OPERATOR = "contract-operator-token-0123456789abcdef";
const PATHS = ["/api/fun/config", "/api/onboarding/config", `/api/voice/config?serverId=${SERVER}`];

interface Pair {
  node: Api;
  rust: Api;
}
interface Tools {
  url: string;
  clerkUrl: string;
  db: Client;
  ids: Record<Person, string>;
  environment: (databaseUrl: string, extra: Record<string, string>) => Record<string, string>;
  startNode: (databaseUrl: string, clerkUrl: string, extra: Record<string, string>) => Promise<Api>;
  startPair: (url: string, clerkUrl: string, extra: Record<string, string>, forRust?: (node: Api) => Record<string, string>) => Promise<Pair>;
  stop: (pair: Pair) => Promise<void>;
  record: (one: Case, problems: string[]) => void;
  differences: (one: Case, node: Answer, rust: Answer) => string[];
  closers: (() => void)[];
}

/** The router's refusals. Rust passes them on, and only with a Node behind it. */
const isNodes = (one: Case) => one.status === 405 || one.path.includes("/config/");

const asWho = (who: string) => ({ authorization: `Bearer ${devToken(who as Person)}` });

async function noRows(db: Client): Promise<void> {
  await db.query(`DELETE FROM feature_flags; DELETE FROM feature_flag_overrides`);
}

/** Both, and Node's own answer against what is written down for it. */
async function ask({ record, differences }: Tools, pair: Pair, one: Step3Case, name = one.name): Promise<void> {
  const node = await send(pair.node.port, one);
  const rust = await send(pair.rust.port, one);
  const problems = differences(one, node, rust);
  if (one.pins && node.status === one.status) {
    const [got, is] = [one.pins(JSON.parse(node.body.toString())), one.is].map((value) => JSON.stringify(value));
    if (got !== is) problems.push(`Node said ${got}, and ${is} is written down`);
  }
  record({ ...one, name }, problems);
}

export async function configs(tools: Tools): Promise<void> {
  const { url, clerkUrl, db, ids, startPair, stop } = tools;
  await db.query(
    `INSERT INTO servers (id, name, owner_id, is_community, is_community_suspended)
     VALUES ($1, 'suspenso', $2, TRUE, TRUE) ON CONFLICT DO NOTHING`,
    [SUSPENDED_SERVER, ids.owner],
  );
  for (const setup of CONFIG_SETUPS) {
    await noRows(db);
    for (const [key, serverId, enabled] of setup.rows) {
      if (serverId) await db.query(`INSERT INTO feature_flag_overrides (key, server_id, enabled) VALUES ($1, $2, $3)`, [key, serverId, enabled]);
      else await db.query(`INSERT INTO feature_flags (key, enabled) VALUES ($1, $2)`, [key, enabled]);
    }
    const extra = { DEV_AUTH_BYPASS: "true", CLUSTER_BUS: "postgres", ...setup.env };
    const cases = setup.cases();
    const alone = await startPair(url, clerkUrl, extra);
    // The second time from what each side remembers of the account.
    for (const turn of ["", ", again"]) {
      for (const one of cases.filter((one) => !isNodes(one))) await ask(tools, alone, one, `${one.name}${turn}`);
    }
    await stop(alone);
    const nodes = cases.filter(isNodes);
    if (nodes.length === 0) continue;
    const behind = await startPair(url, clerkUrl, extra, (node) => ({
      NODE_UPSTREAMS: `127.0.0.1:${node.port}`,
      [LIVE.toUpperCase()]: "true",
    }));
    for (const one of nodes) await ask(tools, behind, one);
    await stop(behind);
  }
  await noRows(db);

  const pair = await startPair(url, clerkUrl, { CLERK_AUTHORIZED_PARTIES: "https://pqp.gg", CLUSTER_BUS: "postgres" });
  const sub = "user_configs";
  const me = await send(pair.node.port, { path: "/api/me", headers: { authorization: `Bearer ${mint({ sub })}` } });
  if (me.status !== 200) throw new Error(`/api/me as ${sub}: ${me.status} ${me.body}`);
  await db.query(`UPDATE users SET age_checked_at = NOW(), age_check_passed = TRUE WHERE clerk_id = $1`, [sub]);
  for (const one of strictStep3Cases(sub, "configs")) await ask(tools, pair, one);
  await stop(pair);
}

const flipper = (node: Api) => async (key: string, enabled: boolean | null, serverId?: string) => {
  const answer = await send(node.port, {
    method: "PUT",
    path: serverId ? "/api/admin/flag-overrides" : "/api/admin/flags",
    headers: { authorization: `Bearer ${OPERATOR}`, "content-type": "application/json" },
    body: JSON.stringify({ key, enabled, serverId }),
  });
  if (answer.status !== 200) throw new Error(`PUT flag: ${answer.status} ${answer.body}`);
};

export async function configSwitch(tools: Tools): Promise<void> {
  const { url, clerkUrl, db, ids, startPair, stop, record } = tools;
  const metricsPort = await freePort();
  // Ten minutes, so that only the bus can be what brought a change.
  // And no address runs out of requests, however quick the machine.
  const shared = {
    DEV_AUTH_BYPASS: "true",
    CLUSTER_BUS: "postgres",
    FEATURE_FLAGS_TTL_MS: "600000",
    RATE_LIMIT_ANON_CAPACITY: "100000",
  };
  const pair = await startPair(url, clerkUrl, { ...shared, ADMIN_METRICS_TOKEN: OPERATOR }, (node) => ({
    NODE_UPSTREAMS: `127.0.0.1:${node.port}`,
    METRICS_LISTEN: `127.0.0.1:${metricsPort}`,
  }));
  const metrics = () => readMetrics(metricsPort);
  const flip = flipper(pair.node);
  const check = (name: string, ...problems: (string | false)[]) =>
    record({ name: `config-switch: ${name}`, path: "", status: 200 }, problems.filter((one) => one !== false));
  const arrives = (name: string, seen: () => Promise<boolean>) =>
    until(name, 5_000, seen).then(() => check(name), () => check(name, "it did not"));
  const isOn = (key: string, on: number) => async () => (await metrics())("pqp_flag_on", `"${key}"`) === on;
  const everything = async (when: string) => {
    for (const path of PATHS) {
      const one = { name: `config-switch: ${path}, ${when}`, path, headers: asWho("owner"), status: 200 };
      await ask(tools, pair, one);
    }
  };
  const forwarded = async (reason: string) => (await metrics())("pqp_forwarded_total", "/config\"", `reason="${reason}"`);

  await arrives("the bus is connected", async () => (await metrics())("pqp_bus_connected") === 1);
  await everything("off");
  check("off, Node answers", (await forwarded("flag-off")) !== 3 && `${await forwarded("flag-off")} of 3`);
  await flip(SHADOW, true);
  await arrives("the shadow flag arrives", isOn(SHADOW, 1));
  await everything("in shadow");
  await arrives("all three were compared, and the same", async () => (await metrics())("pqp_shadow_total", '/config"', 'result="same"') === 3);

  await flip(LIVE, true);
  await arrives("the live flag arrives", isOn(LIVE, 1));
  const before = (await metrics())("pqp_forwarded_total");
  await everything("live");
  check("live, Node is not asked", (await metrics())("pqp_forwarded_total") !== before && "it was");
  const roles = { name: "config-switch: cargos, with only this group live", path: `/api/servers/${SERVER}/roles`, headers: asWho("owner"), status: 200 };
  await ask(tools, pair, roles);
  check("the first group is still off", (await metrics())("pqp_forwarded_total", "/roles", 'reason="flag-off"') !== 1 && "it is not");

  // Forty requests of one person, whom Rust has not met or never remembers.
  const connections = async () =>
    (await db.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND application_name = 'pqp-server-rs'`)).rows[0].n as number;
  for (const [who, status] of [["admin", 200], ["pending", 403]] as const) {
    const open = await connections();
    const got = await Promise.all(Array.from({ length: 40 }, () => send(pair.rust.port, { path: PATHS[0]!, headers: asWho(who) })));
    const more = (await connections()) - open;
    check(`forty at once as ${who} share a connection or two`,
      got.some((one) => one.status !== status) && "not all were answered as they should be",
      more > 2 && `${more} more were opened`);
  }

  // What a person sees when the operator flips something. Node answers the flip
  // after it has read it itself, so its answer is the new one.
  for (const [what, key, enabled, server] of [
    ["on for everybody", "nudge", true, undefined],
    ["on for one server", "soundboard", true, SERVER],
    ["off again there", "soundboard", null, SERVER],
    ["off for everybody", "voice_gate", false, undefined],
    ["back to its default", "voice_gate", null, undefined],
  ] as const) {
    await flip(key, enabled, server);
    await arrives(`${key} is ${what}, and Rust says so`, async () => {
      const [node, rust] = await Promise.all([pair.node, pair.rust].map((api) =>
        Promise.all(PATHS.map(async (path) => (await send(api.port, { path, headers: asWho("owner") })).body.toString()))));
      return String(node) === String(rust);
    });
  }

  // Somebody deletes their account a second after Rust answered them.
  const goes = async (who: Person, meanwhile?: () => Promise<unknown>) => {
    const headers = { ...asWho(who), "content-type": "application/json" };
    const first = await send(pair.rust.port, { path: PATHS[0]!, headers });
    const { rows } = await db.query(`SELECT username || '#' || discriminator AS tag FROM users WHERE id = $1`, [ids[who]]);
    await meanwhile?.();
    const deleted = await send(pair.node.port, { method: "DELETE", path: "/api/me", headers, body: JSON.stringify({ confirm: rows[0].tag }) });
    if (first.status !== 200 || deleted.status >= 300) throw new Error(`${who}: ${first.status}, deleting ${deleted.status} ${deleted.body}`);
    // Whoever comes back with that token is new, and has not said their age.
    const gone = await until(who, 5_000, async () => (await send(pair.rust.port, { path: PATHS[0]!, headers })).status === 403)
      .then(() => true, () => false);
    return !gone && "Rust still answers them";
  };
  check("an account is deleted", await goes("banner"));
  const cut = () =>
    db.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
        WHERE application_name = 'pqp-server-rs' AND query ~ '^(LISTEN|SELECT payload|SELECT key, NULL)'`,
    );
  check("an account is deleted while Rust does not hear the bus", await goes("stacked", cut));
  await noRows(db);
  await stop(pair);
}

export async function configProxy(tools: Tools): Promise<void> {
  const { url, clerkUrl, environment, startNode, record, closers } = tools;
  const check = (name: string, ...problems: (string | false)[]) =>
    record({ name: `config-proxy: ${name}`, path: "", status: 200 }, problems.filter((one) => one !== false));
  const dir = mkdtempSync(join(tmpdir(), "pqp-contract-caddy-"));
  const relay = await startRelay(new URL(url));
  closers.push(() => rmSync(dir, { recursive: true, force: true }), () => relay.close());
  const shared = {
    DEV_AUTH_BYPASS: "true",
    CLUSTER_BUS: "postgres",
    TRUST_PROXY: "1",
    RATE_LIMIT_ANON_CAPACITY: "100000",
    RATE_LIMIT_API_CAPACITY: "100000",
  };
  const node = await startNode(relay.url, clerkUrl, { ...shared, ADMIN_METRICS_TOKEN: OPERATOR });
  const metricsPort = await freePort();
  const rust = await start("rust", RUST_BIN, [], {
    ...environment(relay.url, shared),
    CLERK_API_URL: clerkUrl,
    NODE_UPSTREAMS: `127.0.0.1:${node.port}`,
    METRICS_LISTEN: `127.0.0.1:${metricsPort}`,
  });
  const metrics = () => readMetrics(metricsPort);
  makeCertificate(dir);
  mkdirSync(join(dir, "rust"));
  // As it will be: the first group is there already.
  writeFileSync(join(dir, "rust/server-settings.caddy"), "import rust_server_settings\n");
  writeFileSync(join(dir, "rust/config-reads.caddy"), "import rust_config_reads\n");
  const [https, caddyMetrics, admin] = [await freePort(), await freePort(), await freePort()];
  const config = writeCaddyfile(dir, { nodes: [node.port], rust: rust.port, https, metrics: caddyMetrics, admin });
  const caddy = await launch("caddy", "caddy", ["run", "--config", config, "--adapter", "caddyfile"], { XDG_DATA_HOME: dir, XDG_CONFIG_HOME: dir }, https);

  const ask = (path: string, who = "owner", method = "GET") => {
    const from = performance.now();
    return new Promise<{ status: number; body: string; took: number }>((done, fail) => {
      const headers = { host: "api.pqp.gg", "cf-connecting-ip": "203.0.113.77", ...asWho(who) };
      const req = httpsRequest(
        { host: "127.0.0.1", port: https, servername: "api.pqp.gg", rejectUnauthorized: false, agent: false, method, path, headers },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk) => chunks.push(chunk));
          res.on("error", fail);
          res.on("end", () => done({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString(), took: performance.now() - from }));
        },
      );
      req.on("error", fail);
      req.end();
    });
  };
  await until("Caddy to answer", 20_000, () => ask(PATHS[0]!).then(({ status }) => status === 200, () => false)).catch((error) => {
    throw new Error(`${error}\n${caddy.lines.slice(-10).join("\n")}`);
  });
  const moved = [...PATHS, ...["roles", "invites", "bans"].map((list) => `/api/servers/${SERVER}/${list}`)];
  const expected = new Map<string, string>();
  for (const path of moved) expected.set(path, (await send(node.port, { path, headers: asWho("owner") })).body.toString());
  const right = async (name: string, longest: number, paths = moved) => {
    const problems: string[] = [];
    for (const path of paths) {
      const { status, body, took } = await ask(path);
      if (status !== 200 || body !== expected.get(path)) problems.push(`${path}: ${status} ${body.slice(0, 80)}`);
      if (took > longest) problems.push(`${path} took ${Math.round(took)} ms`);
    }
    check(name, ...problems);
  };
  const through = async () => (await metrics())("pqp_http_requests_total", 'route="GET');

  let before = await through();
  await right("both groups off", 2_000);
  check("all six go by way of Rust", (await through()) - before !== 6 && `${(await through()) - before} did`);
  before = (await metrics())("pqp_http_requests_total");
  for (const [method, path, status] of [
    ["HEAD", PATHS[0]!, 405],
    ["POST", PATHS[2]!, 405],
    ["GET", "/api/voice/config/", 404],
    ["GET", "/api/voice/backend", 200],
    ["GET", "/api/dms/config", 200],
  ] as const) {
    const got = await ask(path, "owner", method);
    check(`${method} ${path} is Node's`, got.status !== status && `got ${got.status}`);
  }
  check("and none of those by way of Rust", (await metrics())("pqp_http_requests_total") !== before && "one did");

  const flip = flipper(node);
  await flip(LIVE, true);
  await until("live", 5_000, async () => (await metrics())("pqp_flag_on", `"${LIVE}"`) === 1);
  before = (await metrics())("pqp_forwarded_total");
  await right("live, Rust answers", 2_000, PATHS);
  check("live, Node is not asked", (await metrics())("pqp_forwarded_total") !== before && "it was");

  // Node's breaker may have opened meanwhile, and what follows needs a Node that
  // is well, however long Rust kept it waiting.
  const back = async () => {
    relay.set("up");
    const path = `/api/servers/${SERVER}/roles`;
    await until("Node to have its database back", 30_000, async () => (await send(node.port, { path, headers: asWho("owner") })).status === 200);
  };

  // One person asks many times at once, and nobody is told anything. On its own,
  // so that what is timed is Rust and not the Node behind it.
  const alone = await start("rust alone", RUST_BIN, [], { ...environment(relay.url, shared), CLERK_API_URL: clerkUrl, [LIVE.toUpperCase()]: "true" });
  await send(alone.port, { path: PATHS[0]!, headers: asWho("pending") });
  relay.set("silent");
  const waits = await Promise.all(Array.from({ length: 40 }, async () => {
    const from = performance.now();
    const { status } = await send(alone.port, { path: PATHS[0]!, headers: asWho("pending") });
    return { status, took: performance.now() - from };
  }));
  const longest = Math.max(...waits.map((one) => one.took));
  check("the database is silent: nobody waits for the person before them",
    longest > 3_000 && `the longest wait was ${Math.round(longest)} ms`,
    waits.some((one) => one.status !== 503) && "somebody was answered");
  await back();
  alone.child.kill("SIGKILL");
  await alone.exited;

  // Nobody can reach the database. Node remembers whoever it has just met.
  relay.set("silent");
  await right("the database is silent: whoever was here a moment ago is answered at once", 1_000, PATHS);
  await back();

  rust.child.kill("SIGSTOP");
  await right("Rust hangs: Node answers", 6_500);
  rust.child.kill("SIGKILL");
  await rust.exited;
  await right("Rust is gone: Node answers", 2_500);

  await flip(LIVE, null);
  for (const api of [caddy, node]) api.child.kill("SIGKILL");
  await Promise.all([caddy, node].map((api) => api.exited));
}
