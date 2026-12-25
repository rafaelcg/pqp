/**
 * The `proxy` phase: Rust behind the Caddyfile that production runs, five second
 * limit and all, with a real Node. In front of Node and of each side's Postgres
 * stands something that can be slow, and that counts.
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Client } from "pg";
import { devToken, type Case } from "./cases.mts";
import { makeCertificate, writeCaddyfile } from "./caddy.mts";
import { freePort, launch, readMetrics, RUST_BIN, send, sleep, start, startRelay, until, type Answer, type Api } from "./process.mts";
import { SERVER } from "./world.mts";

const LIVE = "rust_server_settings";
const SHADOW = "rust_server_settings_shadow";
const OPERATOR = "contract-operator-token-0123456789abcdef";
const VIEWER = "203.0.113.77";
/** Longer than Caddy waits for Rust. */
const SLOW_NODE = 6_000;
const POOL = 8;
/** Of those, what is left for requests: the flags have one. */
const POOLED = POOL - 1;

interface Tools {
  environment: (databaseUrl: string, extra: Record<string, string>) => Record<string, string>;
  startNode: (databaseUrl: string, clerkUrl: string, extra: Record<string, string>) => Promise<Api>;
  record: (one: Case, problems: string[]) => void;
  connect: () => Promise<Client>;
  closers: (() => void)[];
}

/** Passes everything on to Node, late if told to, and counts the moved reads. */
async function startFront(node: number) {
  const front = { port: 0, delay: 0, asked: 0, now: 0, most: 0, heard: [] as string[], close: () => {} };
  const server = createServer((req, res) => {
    const moved = /^\/api\/servers\/[^/]+\/(roles|invites|bans)$/.test(req.url ?? "") && req.method === "GET";
    if (moved) {
      front.asked += 1;
      front.now += 1;
      front.most = Math.max(front.most, front.now);
      front.heard = req.rawHeaders;
      res.on("close", () => void (front.now -= 1));
    }
    setTimeout(() => {
      const onward = httpRequest({ port: node, host: "127.0.0.1", method: req.method, path: req.url, headers: req.headers }, (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.rawHeaders);
        answer.pipe(res);
      });
      onward.on("error", () => res.destroy());
      req.pipe(onward);
    }, moved ? front.delay : 0);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  front.port = (server.address() as AddressInfo).port;
  front.close = () => {
    server.close();
    server.closeAllConnections();
  };
  return front;
}

export async function proxied(url: string, clerkUrl: string, db: Client, tools: Tools): Promise<void> {
  const { environment, startNode, record, closers } = tools;
  const check = (name: string, ...problems: (string | false)[]) =>
    record({ name: `proxy: ${name}`, path: "", status: 200 }, problems.filter((one) => one !== false));

  const dir = mkdtempSync(join(tmpdir(), "pqp-contract-caddy-"));
  closers.push(() => rmSync(dir, { recursive: true, force: true }));
  const [nodesRelay, rustsRelay] = [await startRelay(new URL(url)), await startRelay(new URL(url))];
  closers.push(() => nodesRelay.close(), () => rustsRelay.close());
  const shared = {
    DEV_AUTH_BYPASS: "true",
    CLUSTER_BUS: "postgres",
    TRUST_PROXY: "1",
    PG_POOL_MAX: String(POOL),
    RATE_LIMIT_ANON_CAPACITY: "100000",
    RATE_LIMIT_API_CAPACITY: "100000",
  };
  const node = await startNode(nodesRelay.url, clerkUrl, { ...shared, ADMIN_METRICS_TOKEN: OPERATOR });
  const front = await startFront(node.port);
  closers.push(front.close);
  const metricsPort = await freePort();
  const rust = await start("rust", RUST_BIN, [], {
    ...environment(rustsRelay.url, shared),
    CLERK_API_URL: clerkUrl,
    NODE_UPSTREAMS: `127.0.0.1:${front.port}`,
    METRICS_LISTEN: `127.0.0.1:${metricsPort}`,
  });
  const metrics = () => readMetrics(metricsPort);

  makeCertificate(dir);
  mkdirSync(join(dir, "rust"));
  writeFileSync(join(dir, "rust/server-settings.caddy"), "import rust_server_settings\n");
  const [https, caddyMetrics, admin] = [await freePort(), await freePort(), await freePort()];
  const config = writeCaddyfile(dir, { nodes: [front.port], rust: rust.port, https, metrics: caddyMetrics, admin });
  const caddy = await launch("caddy", "caddy", ["run", "--config", config, "--adapter", "caddyfile"], { XDG_DATA_HOME: dir, XDG_CONFIG_HOME: dir }, https);

  const ask = (list = "bans", authorization = `Bearer ${devToken("owner")}`) => {
    const from = performance.now();
    return new Promise<Answer & { took: number }>((done, fail) => {
      const req = httpsRequest(
        {
          host: "127.0.0.1",
          port: https,
          servername: "api.pqp.gg",
          rejectUnauthorized: false,
          agent: false,
          path: `/api/servers/${SERVER}/${list}`,
          // Somebody who knows the header gains nothing by sending it.
          headers: { host: "api.pqp.gg", authorization, "cf-connecting-ip": VIEWER, "x-pqp-proxy": "again" },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk) => chunks.push(chunk));
          res.on("error", fail);
          res.on("end", () => {
            const headers = Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k, String(v)]));
            done({ status: res.statusCode ?? 0, headers, body: Buffer.concat(chunks), took: performance.now() - from });
          });
        },
      );
      req.on("error", fail);
      req.end();
    });
  };
  await until("Caddy to answer", 20_000, () => ask().then(({ status }) => status === 200, () => false)).catch((error) => {
    throw new Error(`${error}\n${caddy.lines.slice(-10).join("\n")}`);
  });
  const expected = (await send(node.port, { path: `/api/servers/${SERVER}/bans`, headers: { authorization: `Bearer ${devToken("owner")}` } })).body;

  const flip = async (key: string, enabled: boolean) => {
    const answer = await send(node.port, {
      method: "PUT",
      path: "/api/admin/flags",
      headers: { authorization: `Bearer ${OPERATOR}`, "content-type": "application/json" },
      body: JSON.stringify({ key, enabled }),
    });
    if (answer.status !== 200) throw new Error(`PUT flag: ${answer.status} ${answer.body}`);
  };
  const flag = async (key: string, enabled: boolean) => {
    await flip(key, enabled);
    await until(`${key} to be ${enabled}`, 5_000, async () => (await metrics())("pqp_flag_on", `"${key}"`) === Number(enabled));
  };

  /** Node takes longer than Caddy would give Rust. */
  const patiently = async (name: string, status: number, authorization?: string) => {
    front.asked = 0;
    front.delay = SLOW_NODE;
    const answer = await ask("bans", authorization);
    front.delay = 0;
    const [names, values] = [0, 1].map((side) => front.heard.filter((_, index) => index % 2 === side)) as [string[], string[]];
    const addresses = values.filter((_, index) => names[index]!.toLowerCase() === "x-forwarded-for");
    check(
      `a slow Node is waited for and asked once: ${name}`,
      answer.status !== status && `got ${answer.status} after ${Math.round(answer.took)} ms`,
      status === 200 && !answer.body.equals(expected) && "the answer is not Node's",
      answer.took < SLOW_NODE && `answered after ${Math.round(answer.took)} ms, before Node had`,
      front.asked !== 1 && `Node was asked ${front.asked} times`,
      (addresses.length !== 1 || addresses[0] !== VIEWER) && `Node was told the address is ${JSON.stringify(addresses)}`,
      "x-pqp-next" in answer.headers && "x-pqp-next was delivered",
    );
  };
  await patiently("switched off", 200);
  await flag(SHADOW, true);
  const before = (await metrics())("pqp_shadow_total", 'result="same"');
  await patiently("in shadow", 200);
  await sleep(300);
  check("and the shadow was compared", (await metrics())("pqp_shadow_total", 'result="same"') !== before + 1 && "it was not");
  await flag(SHADOW, false);
  await flag(LIVE, true);
  await patiently("live, for somebody Rust cannot place", 401, "Bearer character:abc");

  front.asked = 0;
  const own = await ask();
  check("live, Rust answers", !own.body.equals(expected) && "with something else", front.asked !== 0 && "Node was asked");

  // Every statement Rust has for these routes now waits for this lock.
  const working = async () => {
    const { rows } = await db.query(
      `SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND application_name = 'pqp-server-rs' AND state = 'active' AND wait_event_type = 'Lock'`,
    );
    return rows[0].n as number;
  };
  // On a connection of its own: inside a transaction pg_stat_activity stands still.
  let lock = await tools.connect();
  await lock.query("BEGIN; LOCK TABLE server_bans IN ACCESS EXCLUSIVE MODE");
  front.asked = front.most = 0;
  const crowd = Array.from({ length: POOL }, () => ask());
  // Never, if Rust keeps it to itself. The check below says so.
  await until("Node to be asked", 5_000, async () => front.asked > 0).catch(() => {});
  await sleep(1_000);
  const left = await working();
  await lock.end();
  const answers = await Promise.all(crowd);
  const refused = answers.filter((one) => one.status === 503);
  check(
    "a slow database: Rust stops its statements and only a few go on to Node",
    left > 0 && `${left} statements were still running`,
    (front.asked !== 4 || front.most !== 4) && `Node was asked ${front.asked} times, ${front.most} at once`,
    refused.length !== POOL - 4 && `got ${answers.map((one) => one.status)}`,
    refused.some((one) => one.took > 3_000 || one.headers["retry-after"] !== "5") &&
      `the refused heard after ${refused.map((one) => Math.round(one.took))} ms`,
    answers.some((one) => one.status === 200 && !one.body.equals(expected)) && "somebody got another answer",
  );

  lock = await tools.connect();
  await lock.query("BEGIN; LOCK TABLE server_bans IN ACCESS EXCLUSIVE MODE");
  const stuck = Array.from({ length: POOL }, () => ask().catch(() => null));
  await until("the whole pool to be stuck", 3_000, async () => (await working()) >= POOLED).catch(() => {});
  const from = performance.now();
  await flip(LIVE, false);
  const arrived = await until("off", 3_000, async () => (await metrics())("pqp_flag_on", `"${LIVE}"`) === 0).then(() => true, () => false);
  const held = await working();
  const { rows: [open] } = await db.query(
    `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND application_name = 'pqp-server-rs'`,
  );
  check(
    "the off switch works while every connection is stuck",
    !arrived && "it did not in three seconds",
    held < POOLED && `only ${held} were still stuck when it arrived`,
  );
  // The flags, the bus and the breaker all have theirs by now.
  check("no more database connections than a Node with the same setting", open.n !== POOL + 2 && `${open.n}, not ${POOL + 2}`);
  console.log(`  off after ${Math.round(performance.now() - from)} ms, ${held} of ${POOLED} connections stuck`);
  await lock.end();
  await Promise.all(stuck);
  await flag(LIVE, true);

  /** Sixteen people asking without a pause, while something is wrong. */
  const crowded = async (title: string, seconds: number, wrong: () => void, right: () => void) => {
    // From a good state, or the start would be the end of the last fault.
    await until("Rust to ask its own database", 30_000, async () => {
      front.asked = 0;
      return (await ask()).status === 200 && front.asked === 0;
    });
    front.most = 0;
    const log: { at: number; what: string; took: number }[] = [];
    const began = performance.now();
    let stop = false;
    const people = Array.from({ length: 16 }, async () => {
      while (!stop) {
        const at = performance.now() - began;
        const answer = await ask();
        const what = answer.status === 200 ? "200" : `${answer.status}${answer.body.includes("database_unavailable") ? " away" : ""}`;
        log.push({ at, what, took: answer.took });
        await sleep(100);
      }
    });
    wrong();
    await sleep(seconds * 1_000);
    const most = front.most;
    right();
    const fixed = performance.now() - began;
    await until("everybody to be answered again", 30_000, async () => {
      const last = log.slice(-40);
      return last.every((one) => one.at > fixed && one.what === "200");
    });
    const recovered = log.filter((one) => one.what !== "200").reduce((late, one) => Math.max(late, one.at + one.took), fixed) - fixed;
    stop = true;
    await Promise.all(people);
    console.log(`  ${title}: at most ${most} at Node at once; all well ${(recovered / 1000).toFixed(1)} s after the end`);
    for (let second = 0; second < seconds; second += 2) {
      const now = log.filter((one) => one.at >= second * 1_000 && one.at < (second + 2) * 1_000);
      const kinds = [...new Set(now.map((one) => one.what))].sort();
      const say = kinds.map((kind) => {
        const all = now.filter((one) => one.what === kind).map((one) => one.took).sort((x, y) => x - y);
        return `${all.length} x ${kind} (${Math.round(all[0]!)}-${Math.round(all.at(-1)!)} ms)`;
      });
      console.log(`    asked in second ${second}-${second + 2}: ${say.join(", ") || "nothing, all still waiting"}`);
    }
    return { log, most };
  };
  const alone = await crowded("Rust alone loses its database, in silence", 16, () => rustsRelay.set("silent"), () => rustsRelay.set("up"));
  const refusals = alone.log.filter((one) => one.what !== "200");
  const longest = Math.max(...alone.log.map((one) => one.took));
  check(
    "Rust alone without a database: Node answers everybody, from the first moment",
    alone.log.length < 100 && `only ${alone.log.length} answers`,
    refusals.length > 0 && `${refusals.length} were not: ${[...new Set(refusals.map((one) => one.what))]}`,
    longest > 3_500 && `somebody waited ${Math.round(longest)} ms`,
    alone.most > 4 && `${alone.most} at Node at once`,
  );
  // A place at Node is free again after a fifth of a second, so the last of
  // sixteen waits for several of them. That is no reason to refuse anybody.
  front.delay = 200;
  const busy = await crowded("Rust alone loses its database, and Node is busy", 10, () => rustsRelay.set("silent"), () => rustsRelay.set("up"));
  front.delay = 0;
  const turned = busy.log.filter((one) => one.what !== "200");
  check(
    "Rust alone without a database, and a busy Node: still everybody",
    busy.log.length < 60 && `only ${busy.log.length} answers`,
    turned.length > 0 && `${turned.length} of ${busy.log.length} were not: ${[...new Set(turned.map((one) => one.what))]}`,
    busy.most > 4 && `${busy.most} at Node at once`,
  );
  const both = [nodesRelay, rustsRelay];
  const gone = await crowded("the database is silent for everybody", 24, () => both.forEach((one) => one.set("silent")), () => both.forEach((one) => one.set("up")));
  // The few that Node has wait as long as Node does. Nobody else does.
  const waited = gone.log.filter((one) => one.took > 3_500).length;
  // Four reads hang at Node until second 18, and Rust's breaker is open by 10.
  const between = gone.log.filter((one) => one.at > 11_000 && one.at < 16_000).map((one) => one.took).sort((x, y) => x - y);
  const usual = between[Math.floor(between.length / 2)] ?? Infinity;
  check("no database for anybody: nobody waits for places that are not coming free", usual > 100 && `${Math.round(usual)} ms is usual`);
  check(
    "no database for anybody: Node gets no queue from Rust, and everybody else hears in time",
    gone.most > 4 && `${gone.most} at Node at once`,
    waited > 8 && `${waited} waited for longer than Rust and the gate`,
  );

  rust.child.kill("SIGSTOP");
  const frozen = await ask();
  rust.child.kill("SIGCONT");
  check("Rust hangs: Node answers", frozen.status !== 200 && `got ${frozen.status}`, frozen.took > 6_500 && `after ${Math.round(frozen.took)} ms`);

  await flag(LIVE, false);
  for (const api of [caddy, rust, node]) api.child.kill("SIGKILL");
  await Promise.all([caddy, rust, node].map((api) => api.exited));
}
