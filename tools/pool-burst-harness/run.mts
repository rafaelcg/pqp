/**
 * POOL-BURST HARNESS: which ordinary action fills the API's Postgres pool.
 *
 * One real API with production's flags (`CLUSTER_BUS=postgres`,
 * `VOICE_REGISTRY=postgres`, `PG_POOL_MAX=32`, about 1 ms to the database) and
 * 81 sockets, the shape of 2026-12-24 20:51Z when a process with 81 sockets
 * read 32 of 32 busy and 30 to 33 waiting. It runs one kind of traffic at a
 * time and, through `attribute.mjs`, prints for each the highest number of
 * checkouts outstanding at once and which code asked for them, so a fan-out is
 * named by measurement and not by reading. The last phase mixes them all.
 *
 * Usage (server built with `pnpm --filter @pqp/server build`):
 *   HARNESS_PG_URL=postgres://localhost:5432/postgres \
 *   pnpm --filter @pqp/server exec tsx ../tools/pool-burst-harness/run.mts
 *
 * Env: HARNESS_PG_URL (an admin URL to a LOCAL Postgres; the harness creates
 * and drops its own database), BURST_SOCKETS (81), BURST_CHANNELS (64, in the
 * one server everybody is in), BURST_SEATED (24), BURST_IDLE_S (65, long
 * enough for every minute sampler to run once), BURST_PG_LATENCY_MS (1),
 * BURST_POOL_MAX (32), BURST_SERVERS (1; more gives that many people their own
 * server and call, for work that is done per server or per room), BURST_ONLY
 * (a regex: run only the phases it matches), HARNESS_SERVER_DIR (another checkout's `server/`, for a
 * before and after with one script).
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import net from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type PgModule from "pg";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const SERVER_DIR = process.env.HARNESS_SERVER_DIR ?? join(REPO, "server");
const pg = createRequire(join(REPO, "server", "package.json"))("pg") as typeof PgModule;

const SOCKETS = Number(process.env.BURST_SOCKETS ?? 81);
const CHANNELS = Number(process.env.BURST_CHANNELS ?? 64);
const SEATED = Number(process.env.BURST_SEATED ?? 24);
const IDLE_S = Number(process.env.BURST_IDLE_S ?? 65);
const LATENCY_MS = Number(process.env.BURST_PG_LATENCY_MS ?? 1);
const POOL_MAX = process.env.BURST_POOL_MAX ?? "32";
const ADMIN_TOKEN = "burst-harness-admin-token-0123456789abcdef";
/** A free port each run: another harness on this machine must not land here. */
const PORT = await new Promise<number>((done) => {
  const probe = net.createServer().listen(0, "127.0.0.1", () => {
    const { port } = probe.address() as net.AddressInfo;
    probe.close(() => done(port));
  });
});
const VOICE_ROOMS = 6;
const EXTRA_SERVERS = Math.min(SEATED, Number(process.env.BURST_SERVERS ?? 1) - 1);
const ONLY = process.env.BURST_ONLY ? new RegExp(process.env.BURST_ONLY) : null;

const ADMIN_URL = process.env.HARNESS_PG_URL;
if (!ADMIN_URL) {
  throw new Error("HARNESS_PG_URL is required (an admin URL to a LOCAL Postgres)");
}
if (!["127.0.0.1", "localhost", "::1"].includes(new URL(ADMIN_URL).hostname)) {
  throw new Error("refusing a non-local Postgres");
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const tokenOf = (i: number) => `dev-local-token:burst${i}`;

/** Holds every chunk for LATENCY_MS each way: see the reconnect-herd harness. */
async function latencyProxy(target: URL) {
  const targetPort = Number(target.port || 5432);
  const targetHost = target.hostname;
  const server = net.createServer((inbound) => {
    const outbound = net.connect(targetPort, targetHost);
    const relay = (from: net.Socket, to: net.Socket) => {
      from.on("data", (chunk) => {
        setTimeout(() => {
          if (!to.destroyed) to.write(chunk);
        }, LATENCY_MS);
      });
      from.on("close", () => setTimeout(() => to.destroy(), LATENCY_MS));
      from.on("error", () => to.destroy());
    };
    relay(inbound, outbound);
    relay(outbound, inbound);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done()));
  return { port: (server.address() as net.AddressInfo).port, close: () => server.close() };
}

async function http<T>(path: string, token: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`http://127.0.0.1:${PORT}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      ...(init.headers ?? {}),
    },
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${init.method ?? "GET"} ${path}: HTTP ${response.status} ${text.slice(0, 200)}`);
  }
  return (text ? JSON.parse(text) : {}) as T;
}

interface Client {
  token: string;
  ws: WebSocket;
  /** What the web client does on `permissions-update`: read the snapshot again. */
  onPermissions: (() => void) | null;
}

function connect(token: string, textChannelId: string, voiceChannelId: string | null): Promise<Client> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    const client: Client = { token, ws, onPermissions: null };
    const timer = setTimeout(() => reject(new Error("no ready/welcome within 20 s")), 20_000);
    const done = () => {
      clearTimeout(timer);
      resolve(client);
    };
    ws.onopen = () => ws.send(JSON.stringify({ type: "auth", token, caps: ["mesh-resume"] }));
    ws.onclose = (event) => reject(new Error(`closed ${event.code}`));
    ws.onmessage = (event) => {
      const message = JSON.parse(String(event.data));
      if (message.type === "ready") {
        ws.send(JSON.stringify({ type: "join-channel", channelId: textChannelId }));
        if (!voiceChannelId) return done();
        ws.send(
          JSON.stringify({ type: "join-voice-room", voiceChannelId, transports: ["mesh", "livekit"] }),
        );
      } else if (message.type === "welcome") {
        done();
      } else if (message.type === "permissions-update") {
        client.onPermissions?.();
      }
    };
  });
}

interface Report {
  checkouts: number;
  peak: number;
  peakBusy: number;
  peakWaiting: number;
  atPeak: [string, number][];
  busiest: [string, number][];
}

let nextReport = 0;
function report(child: ChildProcess): Promise<Report> {
  const id = ++nextReport;
  return new Promise((resolve) => {
    const onMessage = (message: Report & { id: number }) => {
      if (message.id !== id) return;
      child.off("message", onMessage);
      resolve(message);
    };
    child.on("message", onMessage);
    child.send({ op: "report", id });
  });
}

const dbName = `pqp_burst_${process.pid}`;
async function adminQuery(sql: string) {
  const client = new pg.Client({ connectionString: ADMIN_URL });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

let child: ChildProcess | null = null;
let proxy: { port: number; close: () => void } | null = null;
const clients: Client[] = [];
const rows: { phase: string; report: Report; ms: number; errors: number }[] = [];

try {
  await adminQuery(`CREATE DATABASE ${dbName}`);
  const directUrl = new URL(ADMIN_URL);
  directUrl.pathname = `/${dbName}`;
  proxy = await latencyProxy(directUrl);
  const viaProxy = new URL(directUrl);
  viaProxy.hostname = "127.0.0.1";
  viaProxy.port = String(proxy.port);

  const logs: string[] = [];
  child = spawn("node", ["--import", pathToFileURL(join(HERE, "attribute.mjs")).href, "dist/index.js"], {
    cwd: SERVER_DIR,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      PGUSER: process.env.PGUSER ?? process.env.USER,
      NODE_ENV: "development",
      PORT: String(PORT),
      LISTEN_HOST: "127.0.0.1",
      DATABASE_URL: viaProxy.toString(),
      DEV_AUTH_BYPASS: "true",
      DEV_SEED: "false",
      VOICE_REGISTRY: "postgres",
      CLUSTER_BUS: "postgres",
      PG_POOL_MAX: POOL_MAX,
      WORKER_MODE: "api",
      ADMIN_METRICS_TOKEN: ADMIN_TOKEN,
      CLERK_SECRET_KEY: "sk_test_dummy",
      // On in production, and each adds reads of its own.
      COMMUNITIES_ENABLED: "true",
      COMMUNITY_HOME_ENABLED: "true",
      USER_STATS: "true",
      RATE_LIMIT_SOCKET_CAPACITY: "1000000",
      RATE_LIMIT_SOCKET_REFILL: "1000000",
      RATE_LIMIT_ANON_CAPACITY: "1000000",
      RATE_LIMIT_ANON_REFILL: "1000000",
    },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  child.stdout!.on("data", (chunk) => logs.push(String(chunk)));
  child.stderr!.on("data", (chunk) => logs.push(String(chunk)));
  const bootDeadline = Date.now() + 60_000;
  for (;;) {
    if (child.exitCode !== null || Date.now() > bootDeadline) {
      throw new Error(`API did not start:\n${logs.join("").slice(-3_000)}`);
    }
    if (await fetch(`http://127.0.0.1:${PORT}/health`).then((r) => r.ok, () => false)) break;
    await sleep(100);
  }

  // ---- one server everybody is in, with CHANNELS channels
  const owner = "dev-local-token:burstowner";
  const ageCheck = (token: string) =>
    http("/api/me/age-check", token, {
      method: "POST",
      body: JSON.stringify({ dateOfBirth: "1990-01-01" }),
    });
  await ageCheck(owner);
  const created = await http<{ server: { id: string }; channels: { id: string; type: string }[] }>(
    "/api/servers",
    owner,
    { method: "POST", body: JSON.stringify({ name: "Burst" }) },
  );
  const serverId = created.server.id;
  const textId = created.channels.find((c) => c.type === "text")!.id;
  // Nobody else may be on this API, or the attribution describes them too.
  const strangers = async () => {
    const client = new pg.Client({ connectionString: directUrl.toString() });
    await client.connect();
    const found = await client.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM users WHERE clerk_id NOT LIKE '%burst%'`,
    );
    await client.end();
    return found.rows[0]!.n;
  };
  const direct = new pg.Client({ connectionString: directUrl.toString() });
  await direct.connect();
  await direct.query(
    `INSERT INTO channels (server_id, name, type, position)
     SELECT $1, 'canal-' || n, CASE WHEN n <= $3 THEN 'voice' ELSE 'text' END, 100 + n
       FROM generate_series(1, $2) AS n`,
    [serverId, CHANNELS - created.channels.length, VOICE_ROOMS],
  );
  const voiceIds = (
    await direct.query<{ id: string }>(
      `SELECT id FROM channels WHERE server_id = $1 AND name LIKE 'canal-%' AND type = 'voice'`,
      [serverId],
    )
  ).rows.map((row) => row.id);
  await direct.end();

  const { invite } = await http<{ invite: { code: string } }>(`/api/servers/${serverId}/invites`, owner, {
    method: "POST",
    body: "{}",
  });
  for (let i = 0; i < SOCKETS; i += 1) {
    await ageCheck(tokenOf(i));
    await http(`/api/invites/${invite.code}/join`, tokenOf(i), { method: "POST", body: "{}" });
  }
  const roomOf: string[] = Array.from({ length: SEATED }, (_, i) => voiceIds[i % voiceIds.length]!);
  for (let i = 0; i < EXTRA_SERVERS; i += 1) {
    const own = await http<{ channels: { id: string; type: string }[] }>("/api/servers", tokenOf(i), {
      method: "POST",
      body: JSON.stringify({ name: `Burst ${i}` }),
    });
    roomOf[i] = own.channels.find((c) => c.type === "voice")!.id;
  }
  for (let i = 0; i < SOCKETS; i += 1) {
    clients.push(await connect(tokenOf(i), textId, i < SEATED ? roomOf[i]! : null));
  }
  console.log(`${SOCKETS} sockets, ${SEATED} seated, one server with ${CHANNELS} channels, pool ${POOL_MAX}\n`);
  await sleep(3_000);

  let errors = 0;
  const get = (path: string, i: number, token = tokenOf(i % SOCKETS)) =>
    http(path, token).catch((error: Error) => {
      errors += 1;
      if (errors <= 3) console.log(`  ! ${error.message}`);
    });
  const send = (i: number, frame: object) => clients[i % SOCKETS]!.ws.send(JSON.stringify(frame));

  // What the web client asks when a person opens a server.
  const scoped = `serverId=${serverId}`;
  const OPEN_SERVER = [
    `/api/servers/${serverId}/permissions`,
    `/api/servers/${serverId}/channels`,
    `/api/servers/${serverId}/channel-layout`,
    `/api/servers/${serverId}/members`,
    `/api/servers/${serverId}/emoji`,
    `/api/servers/${serverId}/stream-alerts`,
    `/api/live-hls/config?${scoped}`,
    `/api/voice/config?${scoped}`,
    `/api/share/config?${scoped}`,
    `/api/forum/config?${scoped}`,
    `/api/community-home/config?${scoped}`,
    `/api/channels/${textId}/messages?limit=50`,
  ];
  const openServer = (i: number, paths = OPEN_SERVER) => Promise.all(paths.map((path) => get(path, i)));
  const metrics = () => get("/api/admin/metrics", 0, ADMIN_TOKEN);

  /** One cargo edit; every connected client re-reads its permissions. */
  const editRole = async () => {
    const pending: Promise<unknown>[] = [];
    let heard!: () => void;
    const all = new Promise<void>((done) => (heard = done));
    clients.forEach((client, i) => {
      client.onPermissions = () => {
        client.onPermissions = null;
        pending.push(get(`/api/servers/${serverId}/permissions`, i));
        if (pending.length === clients.length) heard();
      };
    });
    await http(`/api/servers/${serverId}/roles`, owner, {
      method: "POST",
      body: JSON.stringify({ name: `cargo_${Date.now()}` }),
    });
    await Promise.race([all, sleep(5_000)]);
    if (pending.length < clients.length) {
      errors += 1;
      console.log(`  ! permissions-update reached ${pending.length} of ${clients.length} sockets`);
    }
    await Promise.all(pending);
  };
  const speak = async (count: number) => {
    for (let n = 0; n < count; n += 1) send(n, { type: "message-create", channelId: textId, body: `oi ${n}` });
    await sleep(1_500);
  };
  const muteAll = async () => {
    for (let i = 0; i < SEATED; i += 1) send(i, { type: "set-voice-state", muted: i % 2 === 0, deafened: false });
    await sleep(1_500);
  };
  const reseat = async () => {
    for (let i = 0; i < SEATED; i += 1) send(i, { type: "leave-voice-room" });
    await sleep(1_500);
    for (let i = 0; i < SEATED; i += 1) {
      send(i, {
        type: "join-voice-room",
        voiceChannelId: roomOf[i],
        transports: ["mesh", "livekit"],
      });
    }
    await sleep(2_000);
  };

  const phase = async (name: string, run: () => Promise<unknown>) => {
    if (ONLY && !ONLY.test(name)) return;
    errors = 0;
    child!.send({ op: "reset" });
    const started = Date.now();
    await run();
    const ms = Date.now() - started;
    await sleep(500);
    rows.push({ phase: name, report: await report(child!), ms, errors });
    const { checkouts, peak, atPeak } = rows.at(-1)!.report;
    console.log(`${name}: peak ${peak} outstanding, ${checkouts} checkouts, ${ms} ms, ${errors} errors`);
    for (const [label, n] of atPeak.slice(0, 3)) console.log(`    ${String(n).padStart(4)}  ${label}`);
  };

  await phase(`idle ${IDLE_S} s (samplers, sweeps, heartbeats)`, () => sleep(IDLE_S * 1_000));
  await phase("operator metrics, cold cache", metrics);
  await phase("operator metrics, warm cache", metrics);
  for (const path of OPEN_SERVER) {
    await phase(`GET ${path.replace(serverId, ":id").replace(textId, ":id")}`, () => get(path, 1));
  }
  await phase("one person opens the server", () => openServer(2));
  await phase("ten people open the server at once", () =>
    Promise.all(Array.from({ length: 10 }, (_, i) => openServer(10 + i))),
  );
  await phase("one cargo edit, every client re-reads", editRole);
  await phase("20 messages at once", () => speak(20));
  await phase(`${SEATED} mutes at once`, muteAll);
  await phase(`${SEATED} people leave and join voice at once`, reseat);
  await phase("mixed evening minute", async () => {
    const until = Date.now() + 60_000;
    for (let tick = 0; Date.now() < until; tick += 1) {
      if (tick % 5 === 0) void openServer(tick);
      if (tick % 20 === 0) void metrics();
      if (tick === 30) void editRole();
      send(tick, { type: "message-create", channelId: textId, body: `minuto ${tick}` });
      send(tick % SEATED, { type: "set-voice-state", muted: tick % 2 === 0, deafened: false });
      await sleep(1_000);
    }
  });

  const foreign = await strangers();
  if (foreign > 0) {
    throw new Error(`${foreign} accounts this harness did not create used the API: discard this run`);
  }

  console.log(`\n${"phase".padEnd(56)} ${"busy".padStart(5)} ${"queue".padStart(6)} ${"checkouts".padStart(10)}`);
  for (const { phase: name, report: r } of rows) {
    console.log(
      `${name.slice(0, 56).padEnd(56)} ${String(r.peakBusy).padStart(5)} ${String(r.peakWaiting).padStart(6)} ${String(r.checkouts).padStart(10)}`,
    );
  }
  const finalMetrics = await http<{
    runtime: { poolWait?: { lastHour?: unknown } };
    dbQueries: { byRoute: Record<string, number> };
  }>(
    "/api/admin/metrics",
    ADMIN_TOKEN,
  );
  console.log("\nqueries by route since boot (setup included):");
  const byRoute = Object.entries(finalMetrics.dbQueries.byRoute).sort((a, b) => b[1] - a[1]);
  for (const [route, n] of byRoute.slice(0, 20)) console.log(`  ${String(n).padStart(6)}  ${route}`);
  console.log("\nthe API's own poolWait:", JSON.stringify(finalMetrics.runtime.poolWait?.lastHour));
} finally {
  for (const client of clients) client.ws.close();
  child?.kill("SIGKILL");
  proxy?.close();
  await sleep(300);
  await adminQuery(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
}
process.exit(0);
