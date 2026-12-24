/**
 * DATABASE_CA_CERT, on both servers, against a real Postgres with TLS.
 *
 *   node tools/rust-contract/tls.mts
 *
 * Makes a throwaway cluster and certificate authority in a temporary folder
 * and removes them. Needs `openssl` and the Postgres server binaries
 * (`pg_config --bindir`, or PG_BINDIR).
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { blankedDotenv, freePort, launch, RUST_BIN, running, send, until, type Api } from "./process.mts";

const BIN =
  process.env.PG_BINDIR ?? execFileSync("pg_config", ["--bindir"], { encoding: "utf8" }).trim();
const DIR = mkdtempSync(join(tmpdir(), "pqp-tls-"));
const DATA = join(DIR, "data");
const file = (name: string) => join(DIR, name);
const run = (command: string, ...args: string[]) =>
  execFileSync(command, args, { stdio: ["ignore", "ignore", "pipe"], timeout: 60_000 });
const control = (...args: string[]) =>
  run(join(BIN, "pg_ctl"), "-D", DATA, "-w", "-l", file("log"), ...args);

function authority(name: string): string {
  run("openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2",
    "-subj", `/CN=${name}`, "-keyout", file(`${name}.key`), "-out", file(`${name}.pem`),
    "-addext", "basicConstraints=critical,CA:TRUE");
  return readFileSync(file(`${name}.pem`), "utf8");
}

const port = await freePort();
let failed = 0;

/** What one server does with this environment: serves, or waits and says why. */
async function outcome(api: Api): Promise<string> {
  let answer = "";
  await until(`${api.name} to decide`, 40_000, async () => {
    const refused = api.lines.find((line) => line.includes("db.certificate.refused"));
    if (refused) {
      if (!running.has(api)) answer = "exited";
      else answer = (await send(api.port, { path: "/health" }).catch(() => null)) ? "listening" : "waits";
    } else if (!running.has(api)) {
      answer = `exited: ${api.lines.slice(-3).join(" | ")}`;
    } else {
      const ready = await send(api.port, { path: "/ready" }).catch(() => null);
      const checks = ready && JSON.parse(ready.body.toString()).checks;
      if (checks?.postgres?.ok) answer = "serves";
    }
    return answer !== "";
  });
  return answer;
}

async function expect(want: "serves" | "waits", name: string, env: Record<string, string>) {
  const shared = {
    ...blankedDotenv(),
    NODE_ENV: "development",
    LISTEN_HOST: "127.0.0.1",
    DEV_AUTH_BYPASS: "true",
    DEV_SEED: "false",
    WORKER_MODE: "api",
    DATABASE_URL: `postgres://pqp@localhost:${port}/postgres`,
    ...env,
  };
  for (const [who, command, args] of [
    ["node", "node", ["dist/index.js"]],
    ["rust", RUST_BIN, []],
  ] as const) {
    const api = await launch(who, command, [...args], shared);
    const got = await outcome(api);
    const why = api.lines.find((line) => line.includes("db.certificate.refused"))?.split("problem=")[1];
    console.log(`  ${got === want ? "ok  " : "FAIL"}  ${who}  ${name}: ${got}${why ? ` (${why})` : ""}`);
    if (got !== want) failed += 1;
    api.child.kill("SIGKILL");
    await api.exited;
  }
}

try {
  const ours = authority("ours");
  const other = authority("other");
  run("openssl", "req", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=localhost",
    "-keyout", file("server.key"), "-out", file("server.csr"));
  writeFileSync(file("ext"), "subjectAltName=DNS:localhost\nbasicConstraints=CA:FALSE\n");
  run("openssl", "x509", "-req", "-in", file("server.csr"), "-CA", file("ours.pem"),
    "-CAkey", file("ours.key"), "-CAcreateserial", "-days", "2", "-extfile", file("ext"),
    "-out", file("server.pem"));
  chmodSync(file("server.key"), 0o600);
  run(join(BIN, "initdb"), "-D", DATA, "-U", "pqp", "--auth=trust", "--no-sync");
  appendFileSync(join(DATA, "postgresql.conf"), [
    "", `port = ${port}`, "listen_addresses = 'localhost'", `unix_socket_directories = ''`,
    "ssl = on", `ssl_cert_file = '${file("server.pem")}'`, `ssl_key_file = '${file("server.key")}'`,
    "fsync = off", "",
  ].join("\n"));
  control("start");

  const base64 = Buffer.from(ours).toString("base64");
  await expect("serves", "no authority, encrypted only (today)", { DATABASE_SSL: "true" });
  await expect("serves", "the right authority", { DATABASE_CA_CERT: ours });
  await expect("serves", "the right authority in base64", { DATABASE_SSL: "true", DATABASE_CA_CERT: base64 });
  await expect("waits", "another authority", { DATABASE_SSL: "true", DATABASE_CA_CERT: other });
  await expect("waits", "a host name the certificate does not carry", {
    DATABASE_CA_CERT: base64,
    DATABASE_URL: `postgres://pqp@127.0.0.1:${port}/postgres`,
  });
  await expect("waits", "something that is not a certificate", { DATABASE_CA_CERT: "oops" });
  appendFileSync(join(DATA, "postgresql.conf"), "ssl = off\n");
  control("restart");
  await expect("waits", "a server with TLS switched off", { DATABASE_CA_CERT: ours });
} finally {
  for (const api of running) api.child.kill("SIGKILL");
  try {
    control("stop", "-m", "immediate");
  } catch {
    // It never started.
  }
  rmSync(DIR, { recursive: true, force: true });
}
if (failed > 0) process.exit(1);
console.log("\nBoth servers check the database's certificate alike");
process.exit(0);
