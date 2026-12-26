/**
 * Step 3's cases for what Rust does not serve yet, against Node alone.
 *
 *   pnpm --filter @pqp/shared build && pnpm --filter @pqp/server build
 *   HARNESS_PG_URL=postgres://... node tools/rust-contract/step3.mts [--print "part of a name"]
 *
 * Like `run.mts`, it creates its own database on a LOCAL Postgres and drops it.
 */
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { devToken } from "./cases.mts";
import { CLERK_SECRET, mint, startClerk } from "./clerk.mts";
import { blankedDotenv, REPO, running, send, start, type Api } from "./process.mts";
import { changeSteps, PLANTED, SETUPS, strictStep3Cases, type Step3Case } from "./step3-cases.mts";
import { buildStep3, fillChanging } from "./step3-world.mts";
import { build, buildChanging, CAST, SERVER, type Person } from "./world.mts";

const HERE = dirname(fileURLToPath(import.meta.url));
const { Client } = createRequire(join(REPO, "server/package.json"))("pg") as typeof import("pg");

const at = process.argv.indexOf("--print");
const PRINT = at > 0 ? process.argv[at + 1]! : null;

if (!process.env.HARNESS_PG_URL) {
  throw new Error("HARNESS_PG_URL is required (an admin URL to a LOCAL Postgres)");
}
const admin = new URL(process.env.HARNESS_PG_URL);
if (!["127.0.0.1", "localhost", "[::1]"].includes(admin.hostname)) {
  throw new Error(`refusing a non-local Postgres: ${admin.hostname}`);
}

// Every planned bug names a case that exists, in the setup it says.
for (const bug of PLANTED) {
  const found =
    bug.phase === "changed" ||
    SETUPS.some((setup) => setup.name.startsWith(bug.phase) && setup.cases().some((one) => one.name.startsWith(bug.caughtBy)));
  if (!found) throw new Error(`no case in "${bug.phase}" for: ${bug.what}`);
}

let asked = 0;
const failures: string[] = [];

/** `?v=` is a hash of the storage key; its value is compared against Rust, not here. */
const steady = (value: unknown) => JSON.stringify(value)?.replace(/\?v=[0-9a-f]{8}/g, "?v=VERSION");

async function ask(api: Api, one: Step3Case): Promise<void> {
  const answer = await send(api.port, one);
  asked += 1;
  const problems: string[] = [];
  if (answer.status !== one.status) problems.push(`answered ${answer.status}, expected ${one.status}`);
  else if (one.pins) {
    const got = steady(one.pins(JSON.parse(answer.body.toString())));
    const is = one.asDatabase
      ? (await db.query({ text: one.asDatabase, rowMode: "array" })).rows.map((row) => row[0])
      : one.is;
    if (got !== steady(is)) problems.push(`pinned ${got}\n        expected ${steady(is)}`);
  }
  if (PRINT && one.name.includes(PRINT)) console.log(`${one.name}\n  ${answer.status} ${answer.body}`);
  if (problems.length === 0) return;
  failures.push(one.name);
  console.log(`  FAIL  ${one.name}`);
  for (const problem of problems) console.log(`        ${problem}`);
  console.log(`        body: ${answer.body.toString().slice(0, 300)}`);
}

const name = `pqp_step3_${process.pid}`;
const control = new Client({ connectionString: admin.toString() });
await control.connect();
await control.query(`CREATE DATABASE ${name}`);
const scratch = new URL(admin);
scratch.pathname = `/${name}`;
const clerk = await startClerk();
const db = new Client({ connectionString: scratch.toString() });

const startNode = (extra: Record<string, string>) =>
  start("node", "node", ["--import", join(HERE, "clerk-preload.mjs"), "dist/index.js"], {
    ...blankedDotenv(),
    NODE_ENV: "development",
    LISTEN_HOST: "127.0.0.1",
    DATABASE_URL: scratch.toString(),
    CLERK_SECRET_KEY: CLERK_SECRET,
    APP_VERSION: "contract",
    PG_POOL_MAX: "5",
    DEV_SEED: "false",
    WORKER_MODE: "api",
    CONTRACT_CLERK_URL: clerk.url,
    // One account asks more than a person would.
    RATE_LIMIT_API_CAPACITY: "100000",
    RATE_LIMIT_ANON_CAPACITY: "100000",
    ...extra,
  });

async function withNode(extra: Record<string, string>, use: (api: Api) => Promise<void>): Promise<void> {
  const api = await startNode(extra);
  try {
    await use(api);
  } finally {
    api.child.kill("SIGKILL");
    await api.exited;
  }
}

try {
  const ids = {} as Record<Person, string>;
  await withNode({ DEV_AUTH_BYPASS: "true" }, async (api) => {
    await db.connect();
    for (const who of CAST) {
      const headers = { authorization: `Bearer ${devToken(who)}` };
      const answer = await send(api.port, { path: "/api/me", headers });
      if (answer.status !== 200) throw new Error(`/api/me as ${who}: ${answer.status} ${answer.body}`);
      const { rows } = await db.query(`SELECT id FROM users WHERE clerk_id = $1`, [`dev_local_user_${who}`]);
      ids[who] = rows[0].id;
    }
  });
  await build(db, ids);
  await buildStep3(db, ids);

  for (const setup of SETUPS) {
    await db.query(`DELETE FROM feature_flags; DELETE FROM feature_flag_overrides`);
    for (const [key, serverId, enabled] of setup.rows) {
      if (serverId) {
        await db.query(`INSERT INTO feature_flag_overrides (key, server_id, enabled) VALUES ($1, $2, $3)`, [key, serverId, enabled]);
      } else {
        await db.query(`INSERT INTO feature_flags (key, enabled) VALUES ($1, $2)`, [key, enabled]);
      }
    }
    const before = asked;
    await withNode({ DEV_AUTH_BYPASS: "true", ...setup.env }, async (api) => {
      for (const one of setup.cases()) {
        // The actor's id is only known once Node has created the account.
        await ask(api, { ...one, path: one.path.replace("actorId=ADMIN", `actorId=${ids.admin}`) });
      }
    });
    console.log(`${setup.name}: ${asked - before} asked`);
  }
  await db.query(`DELETE FROM feature_flags; DELETE FROM feature_flag_overrides`);

  let before = asked;
  await withNode({ CLERK_AUTHORIZED_PARTIES: "https://pqp.gg" }, async (api) => {
    const sub = "user_step3";
    const authorization = `Bearer ${mint({ sub })}`;
    const me = await send(api.port, { path: "/api/me", headers: { authorization } });
    if (me.status !== 200) throw new Error(`/api/me as ${sub}: ${me.status} ${me.body}`);
    await db.query(
      `WITH person AS (
         UPDATE users SET age_checked_at = NOW(), age_check_passed = TRUE WHERE clerk_id = $1 RETURNING id
       ), joined AS (
         INSERT INTO server_members (server_id, user_id, role) SELECT $2, id, 'member' FROM person
       )
       INSERT INTO member_roles (server_id, user_id, role_id)
       SELECT $2, person.id, r.id FROM person, roles r WHERE r.server_id = $2 AND r.name = 'Gerência ✨'`,
      [sub, SERVER],
    );
    for (const one of strictStep3Cases(sub, "lists")) await ask(api, one);
  });
  console.log(`signed tokens: ${asked - before} asked`);

  before = asked;
  await withNode({ DEV_AUTH_BYPASS: "true" }, async (api) => {
    const server = "5e000000-0000-4000-8000-0000000000c3";
    const { manager } = await buildChanging(db, ids, server);
    await fillChanging(db, ids, server);
    const { asks, steps } = changeSteps(ids, server, manager);
    let now: Record<string, number> = {};
    for (const step of steps) {
      if (step.write) {
        const [who, method, path, body] = step.write;
        const headers = { authorization: `Bearer ${devToken(who)}`, "content-type": "application/json" };
        const answer = await send(api.port, { method, path, headers, body: body && JSON.stringify(body) });
        if (answer.status >= 300) throw new Error(`${method} ${path}: ${answer.status} ${answer.body}`);
      }
      now = { ...now, ...step.answers };
      for (const [who, list] of asks) {
        await ask(api, {
          name: `changed: ${step.after}: ${list} as ${who}`,
          path: `/api/servers/${server}/${list}`,
          headers: { authorization: `Bearer ${devToken(who)}` },
          status: now[`${who} ${list}`] ?? 200,
        });
      }
    }
  });
  console.log(`changed: ${asked - before} asked`);
} finally {
  for (const api of running) api.child.kill("SIGKILL");
  clerk.close();
  await db.end().catch(() => {});
  await control.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await control.end();
}

console.log(failures.length ? `\n${failures.length} of ${asked} not as written` : `\nAS WRITTEN: ${asked} requests`);
process.exit(failures.length ? 1 : 0);
