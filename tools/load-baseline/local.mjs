/**
 * The local rig, one command: a private Postgres, two APIs wired like
 * production (cluster bus and voice registry on Postgres, pool 22), one
 * scenario against them, then everything torn down.
 *
 *   node tools/load-baseline/local.mjs sockets|fanout|reconnect|voice|join [scenario flags]
 *
 * Needs `pnpm --filter @pqp/shared build && pnpm --filter @pqp/server build`
 * and Postgres binaries (PG_BIN, default the Homebrew postgresql@17 ones).
 * LOCAL_INSTANCES=1 runs a single API.
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, openSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER = join(HERE, "..", "..", "server");
const [scenario, ...rest] = process.argv.slice(2);
if (!["sockets", "fanout", "reconnect", "voice", "join"].includes(scenario)) {
  throw new Error("usage: local.mjs sockets|fanout|reconnect|voice|join [flags]");
}
const PG_BIN = process.env.PG_BIN ?? "/opt/homebrew/opt/postgresql@17/bin";
// Free ports, asked of the kernel: other rigs share this machine.
const freePort = () => new Promise((resolve) => {
  const probe = createServer().listen(0, "127.0.0.1", () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});
const PG_PORT = await freePort();
const INSTANCES = Number(process.env.LOCAL_INSTANCES ?? 2);
const METRICS_TOKEN = "load-baseline-local-metrics-token-000000";

const dir = mkdtempSync(join(tmpdir(), "pqp-load-"));
const data = join(dir, "pg");
const pg = (bin, args) => execFileSync(join(PG_BIN, bin), args, { stdio: "ignore" });
const children = [];
let cleaned = false;

function cleanup() {
  if (cleaned) return;
  cleaned = true;
  for (const child of children) child.kill("SIGKILL");
  try {
    pg("pg_ctl", ["-D", data, "-m", "immediate", "stop"]);
  } catch {
    // never started
  }
  if (process.env.LOCAL_KEEP) console.log(`kept ${dir}`);
  else rmSync(dir, { recursive: true, force: true });
}
process.on("exit", cleanup);
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(130));

pg("initdb", ["-D", data, "-U", "pqp", "--auth=trust", "-E", "UTF8", "--locale=C"]);
pg("pg_ctl", ["-D", data, "-l", join(dir, "pg.log"), "-o", `-p ${PG_PORT} -c max_connections=300 -c listen_addresses=127.0.0.1 -c unix_socket_directories=''`, "-w", "start"]);
pg("createdb", ["-h", "127.0.0.1", "-p", String(PG_PORT), "-U", "pqp", "pqp_load"]);
const pgPid = readFileSync(join(data, "postmaster.pid"), "utf8").split("\n")[0];

const apis = [];
for (let n = 0; n < INSTANCES; n += 1) {
  const port = await freePort();
  const probe = join(dir, `probe-${n}.jsonl`);
  const log = join(dir, `api-${n}.log`);
  writeFileSync(probe, "");
  const fd = openSync(log, "a");
  const child = spawn("node", ["--import", pathToFileURL(join(HERE, "probe.mjs")).href, "dist/index.js"], {
    cwd: SERVER,
    stdio: ["ignore", fd, fd],
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      NODE_ENV: "development",
      PORT: String(port),
      LISTEN_HOST: "127.0.0.1",
      DATABASE_URL: `postgres://pqp@127.0.0.1:${PG_PORT}/pqp_load`,
      DEV_AUTH_BYPASS: "true",
      DEV_SEED: "false",
      CLERK_SECRET_KEY: "sk_test_dummy",
      VOICE_REGISTRY: "postgres",
      CLUSTER_BUS: "postgres",
      PG_POOL_MAX: "22",
      WORKER_MODE: "api",
      ADMIN_METRICS_TOKEN: METRICS_TOKEN,
      LOAD_PROBE_FILE: probe,
      // Rooms past mesh size go to "livekit"; joining never contacts it.
      LIVEKIT_URL: "ws://127.0.0.1:9",
      LIVEKIT_API_KEY: "loadtest",
      LIVEKIT_API_SECRET: "load-baseline-not-a-secret-0000000000",
      // One address drives everything: keep the address backstops out of it.
      ...Object.fromEntries(["ANON", "SOCKET", "API", "WRITE"].flatMap((k) => [
        [`RATE_LIMIT_${k}_CAPACITY`, "1000000"],
        [`RATE_LIMIT_${k}_REFILL`, "1000000"],
      ])),
    },
  });
  children.push(child);
  apis.push({ port, probe, log, child });
  // One at a time: the first boot creates the schema. Wait for THIS child's
  // own log line, never for whatever happens to answer the port.
  for (let i = 0; ; i += 1) {
    if (child.exitCode !== null || i > 600) {
      console.error(readFileSync(log, "utf8").slice(-3000));
      process.exit(1);
    }
    if (readFileSync(log, "utf8").includes("server listening")) break;
    await new Promise((r) => setTimeout(r, 100));
  }
}

const driver = spawn("node", [
  join(HERE, `${scenario}.mjs`),
  "--url", apis.map((a) => `http://127.0.0.1:${a.port}`).join(","),
  "--pids", apis.map((a) => a.child.pid).join(","),
  "--pg-pid", pgPid,
  "--probes", apis.map((a) => a.probe).join(","),
  "--logs", apis.map((a) => a.log).join(","),
  ...rest,
], { stdio: "inherit", env: { ...process.env, ADMIN_METRICS_TOKEN: METRICS_TOKEN, LOAD_TEST_TOKEN: "dev-local-token" } });
children.push(driver);
for (const api of apis) {
  api.child.on("exit", (code, signal) => {
    if (!cleaned && driver.exitCode === null) console.log(`SERVER ON ${api.port} EXITED (${code ?? signal})\n${readFileSync(api.log, "utf8").slice(-3000)}`);
  });
}
driver.on("exit", (code) => {
  const dead = apis.filter((a) => a.child.exitCode !== null).length;
  if (dead) console.log(`${dead} server process(es) died during the run`);
  if (existsSync(dir)) process.exit(code ?? 1);
});
