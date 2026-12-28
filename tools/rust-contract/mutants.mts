/**
 * Proof that the harness can fail.
 *
 * Copies the Rust workspace aside, breaks one thing in the copy, builds it and
 * runs `run.mts` against the broken binary. Each break is one somebody could
 * plausibly write, and each has to turn the harness red. The working tree is
 * never touched. A break marked `node` is made in Node's compiled code instead,
 * as it is loaded, for the cases that hold Node to something.
 *
 *   HARNESS_PG_URL=... node tools/rust-contract/mutants.mts ["part of a name"] [--group settings|config]
 */
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const RUST = join(HERE, "..", "..", "rust");
const NODE = join(HERE, "..", "..", "server", "dist");

interface Mutant {
  what: string;
  phase: string;
  file: string;
  from: string;
  to: string;
  node?: true;
  /** Part of a case that has to be among the red ones. */
  caughtBy?: string;
}
const SERVER = "apps/pqp-server/src";
const PLATFORM = "crates/pqp-platform/src";
const PROTOCOL = "crates/pqp-protocol/src";
const [FUN, ONBOARDING, VOICE] = ["fun", "onboarding", "voice"].map((name) => `GET /api/${name}/config: `) as [string, string, string];
const settings: Mutant[] = [
  {
    what: "a slow database keeps a request past the proxy's limit",
    phase: "proxy",
    file: `${SERVER}/app.rs`,
    from: "const OWN_ANSWER: Duration = Duration::from_secs(2);",
    to: "const OWN_ANSWER: Duration = Duration::from_secs(40);",
  },
  {
    what: "a read that Rust's database did not answer in time is refused instead of handed to Node",
    phase: "proxy",
    file: `${SERVER}/app.rs`,
    from: 'stranger: Some(if slow { DATABASE_AWAY } else { "failed" }),',
    to: 'stranger: (!slow).then_some("failed"),',
  },
  {
    what: "everybody is sent to Node while the database is away",
    phase: "proxy",
    file: `${SERVER}/app.rs`,
    from: "const AT_NODE: usize = 4;",
    to: "const AT_NODE: usize = 400;",
  },
  {
    what: "people wait for a place that a hanging Node will not free",
    phase: "proxy",
    file: `${SERVER}/gate.rs`,
    from: "const STILL: Duration = Duration::from_millis(750);",
    to: "const STILL: Duration = Duration::from_secs(60);",
  },
  {
    what: "a busy Node is taken for one that hangs",
    phase: "proxy",
    file: `${SERVER}/gate.rs`,
    from: "const LONGEST: Duration = Duration::from_secs(5);",
    to: "const LONGEST: Duration = Duration::from_millis(250);",
  },
  {
    what: "the flags' connection comes on top of the budget",
    phase: "proxy",
    file: `${PLATFORM}/db.rs`,
    from: "if let Some((client, session)) = self.listener() {",
    to: "if let Some((client, session)) = self.listener().filter(|_| false) {",
  },
  {
    what: "a read that met a connection Node had just closed is given up",
    phase: "reuse",
    file: `${SERVER}/forward.rs`,
    from: "Err(Failure::Lost(CLOSED)) => {}",
    to: "Err(Failure::Lost(CLOSED)) => return Err(Failure::Lost(CLOSED)),",
  },
  {
    what: "connections are kept for longer than Node keeps them",
    phase: "reuse",
    file: `${SERVER}/forward.rs`,
    from: "const KEPT_FOR: Duration = Duration::from_secs(3);",
    to: "const KEPT_FOR: Duration = Duration::from_secs(60);",
  },
  {
    what: "a write whose connection died is sent again",
    phase: "reuse",
    file: `${SERVER}/forward.rs`,
    from: "if safe && body.is_end_stream() {",
    to: "if body.is_end_stream() {",
  },
  {
    what: "a write goes out on a kept connection",
    phase: "reuse",
    file: `${SERVER}/forward.rs`,
    from: "let connection = self.connect().await.ok_or(Failure::Unreachable)?;",
    to: `for node in self.in_order() {
            let kept = node.kept().pop();
            if let Some(mut kept) = kept {
                return ask(&mut kept.sender, Request::from_parts(parts, body), ANSWER_TIMEOUT).await;
            }
        }
        let connection = self.connect().await.ok_or(Failure::Unreachable)?;`,
  },
  {
    what: "a Node that is going away still gets its turn",
    phase: "reuse",
    file: `${SERVER}/forward.rs`,
    from: "nodes.sort_by_key(|node| !node.healthy.load(Ordering::Relaxed));",
    to: "nodes.sort_by_key(|_| false);",
  },
  {
    what: "a difference in shadow is not noticed (the break itself is in the answer)",
    phase: "switch",
    file: `${SERVER}/server_admin.rs`,
    from: "list.position ASC, list.name ASC",
    to: "list.position DESC, list.name ASC",
  },
  {
    what: "a server's own switch is ignored",
    phase: "switch",
    file: `${PLATFORM}/flags.rs`,
    from: ".and_then(|server| row(Some(server)))",
    to: ".and_then(|_| row(None))",
  },
  {
    what: "somebody Rust cannot place is refused instead of handed to Node",
    phase: "forward",
    file: `${SERVER}/app.rs`,
    from: "return self.stranger;",
    to: "return None;",
  },
  {
    what: "somebody outside the server can read its cargos",
    phase: "open",
    file: `${SERVER}/membership.rs`,
    from: '.ok_or(ApiError::not_found("Server not found"))?;',
    to: ".unwrap_or(false);",
  },
  {
    what: "the statement holds back a list from an administrator",
    phase: "open",
    file: `${SERVER}/membership.rs`,
    from: "bit | permissions::ADMINISTRATOR",
    to: "bit",
  },
  {
    what: "a membership is remembered, and never dropped",
    phase: "changed",
    file: `${SERVER}/membership.rs`,
    from: "        is_owner: row.get(3),\n        held: row.get::<_, Option<_>>(4).unwrap_or(0),",
    to: `        is_owner: remembered(format!("{clerk_id} {server:?} {any_of}"), row).0,
        held: remembered(format!("{clerk_id} {server:?} {any_of}"), row).1.unwrap_or(0),
    };
    type Kept = Vec<(String, (Option<bool>, Option<i64>))>;
    fn remembered(key: String, row: &Row) -> (Option<bool>, Option<i64>) {
        static KEPT: std::sync::Mutex<Kept> = std::sync::Mutex::new(Vec::new());
        let mut kept = KEPT.lock().unwrap();
        if let Some((_, old)) = kept.iter().find(|(one, _)| *one == key) {
            return *old;
        }
        kept.push((key, (row.get(3), row.get(4))));
        (row.get(3), row.get(4))`,
  },
  {
    what: "the breaker never opens",
    phase: "outage",
    file: `${PLATFORM}/breaker.rs`,
    from: "if too_long(core.queue_bad_since) || too_long(core.probe_bad_since) {",
    to: "if false && (too_long(core.queue_bad_since) || too_long(core.probe_bad_since)) {",
  },
  {
    what: "Node queues people behind an account lookup that is stuck",
    phase: "outage",
    node: true,
    file: "auth/clerk.js",
    from: "assertMayJoinLookup(existing.startedAt);",
    to: "",
  },
  {
    what: "the breaker never closes",
    phase: "outage",
    file: `${PLATFORM}/breaker.rs`,
    from: "if core.good_trials >= SUCCESSES_TO_CLOSE {",
    to: "if core.good_trials > SUCCESSES_TO_CLOSE + 1_000 {",
  },
  {
    what: "the wrong permission opens the ban list",
    phase: "open",
    file: `${SERVER}/server_admin.rs`,
    from: "permissions::BAN_MEMBERS",
    to: "permissions::KICK_MEMBERS",
  },
  {
    what: "a member who cannot VIEW keeps their other permissions",
    phase: "open",
    file: `${PROTOCOL}/permissions.rs`,
    from: "if !has(permissions, VIEW_CHANNEL) {",
    to: "if false {",
  },
  {
    what: "an account that never confirmed its age gets in",
    phase: "open",
    file: `${SERVER}/identity.rs`,
    from: "(false, _) => Self::Pending",
    to: "(false, _) => Self::Passed",
  },
  {
    what: "timestamps keep their microseconds",
    phase: "open",
    file: `${PROTOCOL}/time.rs`,
    from: "SecondsFormat::Millis",
    to: "SecondsFormat::Micros",
  },
  {
    what: "a list in the other order",
    phase: "open",
    file: `${SERVER}/server_admin.rs`,
    from: `FROM server_bans b JOIN users u ON u.id = b.user_id) b"
            ORDER BY "list.created_at DESC"`,
    to: `FROM server_bans b JOIN users u ON u.id = b.user_id) b"
            ORDER BY "list.created_at ASC"`,
  },
  {
    what: "two JSON keys swapped",
    phase: "open",
    file: `${PROTOCOL}/server_admin.rs`,
    from: "    pub max_uses: Option<i32>,\n    pub uses: i32,\n",
    to: "    pub uses: i32,\n    pub max_uses: Option<i32>,\n",
  },
  {
    what: "a security header with another value",
    phase: "open",
    file: `${PLATFORM}/http.rs`,
    from: '"no-referrer"',
    to: '"origin"',
  },
  {
    what: "a forged signature is accepted",
    phase: "strict",
    file: `${PLATFORM}/auth.rs`,
    from: ".map_err(|_| Rejection::Signature)?;\n        Ok(subject",
    to: ".ok();\n        Ok(subject",
  },
  {
    what: "a token is good for an hour after it expires",
    phase: "strict",
    file: `${PLATFORM}/auth.rs`,
    from: "if expires <= now - CLOCK_SKEW_SECONDS",
    to: "if expires <= now - 3600.0",
  },
  {
    what: "an answer is worked out for whoever asked before",
    phase: "strict",
    file: `${SERVER}/app.rs`,
    from: "    let list = match route.handler {",
    to: `    static BEFORE: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);
    let before = BEFORE.lock().unwrap().replace(clerk_id.clone());
    let clerk_id = before.unwrap_or(clerk_id);
    let list = match route.handler {`,
  },
  {
    what: "a token that was good once is remembered",
    phase: "strict",
    file: `${PLATFORM}/auth.rs`,
    from: "            self.verify(token).await\n",
    to: `            static GOOD: std::sync::Mutex<Vec<(String, String)>> = std::sync::Mutex::new(Vec::new());
            let known = GOOD.lock().unwrap().iter().find(|(one, _)| one == token).cloned();
            match known {
                Some((_, id)) => Ok(id),
                None => self.verify(token).await.inspect(|id| {
                    GOOD.lock().unwrap().push((token.to_owned(), id.clone()));
                }),
            }
`,
  },
  {
    what: "Clerk's keys are never fetched again",
    phase: "strict",
    file: `${PLATFORM}/auth.rs`,
    from: "Some((key.clone(), age >= ttl))",
    to: "Some((key.clone(), age > JWKS_STALE_LIMIT))",
  },
  {
    what: "a caller picks their own address and their own bucket",
    phase: "strict",
    file: `${PLATFORM}/limiter.rs`,
    from: ".checked_sub(hops)",
    to: ".checked_sub(chain.len())",
  },
];
/** The three configs of step 3. */
const config: Mutant[] = [
  {
    what: "a flag with no row and no variable is off, whatever its default",
    phase: "config",
    file: `${PLATFORM}/flags.rs`,
    from: "(flag.key, said.unwrap_or(flag.default))",
    to: "(flag.key, said.unwrap_or(false))",
    caughtBy: `${FUN}the answer`,
  },
  {
    what: "only the word true is read from a variable, so RETRO_LOOK=FALSE is not heard",
    phase: "config",
    file: `${PLATFORM}/flags.rs`,
    from: '"false" | "0" | "off" => Some(false),',
    to: '"false" | "0" | "off" => None,',
    caughtBy: `${FUN}the answer`,
  },
  {
    what: "a server's override counts for a flag that takes none",
    phase: "config",
    file: `${PLATFORM}/flags.rs`,
    from: ".filter(|_| flag.per_server)",
    to: "",
    caughtBy: `${FUN}a server it does not ask about`,
  },
  {
    what: "a global row loses to the variable",
    phase: "config",
    file: `${PLATFORM}/flags.rs`,
    from: ".or_else(|| row(None))\n            .or_else(|| self.flags.without_rows.get(flag.key).copied())",
    to: ".or_else(|| self.flags.without_rows.get(flag.key).copied())\n            .or_else(|| row(None))",
    caughtBy: `${FUN}the answer`,
  },
  {
    what: "variables are trimmed and lowered for every flag, and 1 is true",
    phase: "config",
    file: `${PLATFORM}/flags.rs`,
    from: 'Self::ExactTrue => match raw {\n                "true" => Some(true),',
    to: 'Self::ExactTrue => match raw.trim().to_lowercase().as_str() {\n                "true" | "1" => Some(true),',
    caughtBy: `${ONBOARDING}the answer`,
  },
  {
    what: "two JSON keys of a config in another order",
    phase: "config",
    file: `${PROTOCOL}/configs.rs`,
    from: "    pub hint_diet: bool,\n    pub hint_budget: bool,\n",
    to: "    pub hint_budget: bool,\n    pub hint_diet: bool,\n",
    caughtBy: `${ONBOARDING}the answer`,
  },
  {
    what: "an account that has not confirmed its age is answered, there being no list to guard",
    phase: "config",
    file: `${SERVER}/app.rs`,
    from: "let_in(&known(app.accounts.find(&clerk_id, deadline).await)?)?;",
    to: "known(app.accounts.find(&clerk_id, deadline).await)?;",
    caughtBy: `${ONBOARDING}as pending`,
  },
  {
    what: "HEAD is answered like GET",
    phase: "config",
    file: `${SERVER}/routes.rs`,
    from: '(method == route.method || method == "OPTIONS")',
    to: '(method == route.method || method == "OPTIONS" || method == "HEAD")',
    caughtBy: `${ONBOARDING}HEAD`,
  },
  {
    what: "the id is read as a UUID, so capitals find the override",
    phase: "config",
    file: `${SERVER}/config_reads.rs`,
    from: "id.to_string() == raw)",
    to: "id.to_string().eq_ignore_ascii_case(&raw))",
    caughtBy: `${VOICE}an id in capitals`,
  },
  {
    what: "braces and a bare 32 digits are taken for an id",
    phase: "config",
    file: `${SERVER}/config_reads.rs`,
    from: ".filter(|id| id.to_string() == raw)",
    to: ".filter(|_| raw == raw.to_lowercase())",
    caughtBy: `${VOICE}an id without hyphens`,
  },
  {
    what: "the last of two ids wins",
    phase: "config",
    file: `${SERVER}/config_reads.rs`,
    from: '.find(|(name, _)| name == "serverId")',
    to: '.filter(|(name, _)| name == "serverId")\n        .last()',
    caughtBy: `${VOICE}the first of two ids`,
  },
  {
    what: "an id that is not one is refused",
    phase: "config",
    file: `${SERVER}/app.rs`,
    from: "let (flags, server) = (app.flags.read(), config_reads::server_in(&ask.query));",
    to: `let (flags, server) = (app.flags.read(), config_reads::server_in(&ask.query));
            if server.is_none() && !ask.query.is_empty() {
                return Err(ApiError::not_found("Not found").into());
            }`,
    caughtBy: `${VOICE}an id that is not one`,
  },
  {
    what: "a server's override is ignored in a config",
    phase: "config",
    file: `${PLATFORM}/flags.rs`,
    from: ".and_then(|server| row(Some(server)))",
    to: ".and_then(|_| row(None))",
    caughtBy: `${VOICE}this server`,
  },
  {
    what: "an account that is gone is still remembered",
    phase: "config-switch",
    file: `${SERVER}/main.rs`,
    from: "app.accounts.forget(clerk_id);",
    to: "let _ = clerk_id;",
    caughtBy: "an account is deleted",
  },
  {
    what: "what the bus said while nobody was listening is not made up for",
    phase: "config-switch",
    file: `${SERVER}/main.rs`,
    from: "app.accounts.forget_everybody();",
    to: "",
    caughtBy: "while Rust does not hear the bus",
  },
  {
    what: "every request looks the account up for itself",
    phase: "config-switch",
    file: `${SERVER}/accounts.rs`,
    from: ".filter(|lookup| !lookup.initialized())",
    to: ".filter(|_| false)",
    caughtBy: "forty at once",
  },
  {
    what: "requests that share a lookup that failed each try again, one after another",
    phase: "config-proxy",
    file: `${SERVER}/accounts.rs`,
    from: "let account = outcome.map_err(|failed| error.unwrap_or_else(|| failed.into()))?;",
    to: "if !own && outcome.is_err() {\n                continue;\n            }\n            let account = outcome.map_err(|failed| error.unwrap_or_else(|| failed.into()))?;",
    caughtBy: "nobody waits for the person before them",
  },
  {
    what: "nobody is remembered, so an outage takes away what Node still answers",
    phase: "config-proxy",
    file: `${SERVER}/accounts.rs`,
    from: "const KEPT: Duration = Duration::from_secs(60);",
    to: "const KEPT: Duration = Duration::ZERO;",
    caughtBy: "the database is silent",
  },
];

const words = process.argv.slice(2);
const at = words.indexOf("--group");
const [, group] = at < 0 ? [] : words.splice(at, 2);
const every: Record<string, Mutant[]> = { settings, config };
if (group && !every[group]) throw new Error(`which group? ${Object.keys(every).join(", ")}`);
const mutants = (group ? every[group]! : Object.values(every).flat()).filter(({ what }) => what.includes(words[0] ?? ""));
if (mutants.length === 0) throw new Error("no planted bug has that in its name");

const copy = mkdtempSync(join(tmpdir(), "pqp-rust-mutants-"));
let survived = 0;
try {
  cpSync(RUST, copy, { recursive: true, filter: (path) => path !== join(RUST, "target") });
  const env = { ...process.env, CARGO_TARGET_DIR: join(RUST, "target/mutants") };
  for (const { what, phase, file, from, to, node, caughtBy } of mutants) {
    const path = join(node ? NODE : copy, file);
    const original = readFileSync(path, "utf8");
    if (original.split(from).length !== 2) {
      throw new Error(`${file} has not exactly one ${JSON.stringify(from)}: update this mutant`);
    }
    const planted = join(copy, "planted.mjs");
    if (node) {
      const swap = `String(loaded.source).replace(${JSON.stringify(from)}, () => ${JSON.stringify(to)})`;
      writeFileSync(
        planted,
        `import { registerHooks } from "node:module";
        registerHooks({ load(url, context, next) {
          const loaded = next(url, context);
          return url.endsWith(${JSON.stringify(`/dist/${file}`)}) ? { ...loaded, source: ${swap} } : loaded;
        } });`,
      );
    } else {
      writeFileSync(path, original.replace(from, () => to));
    }
    const build = spawnSync("cargo", ["build", "--quiet", "--locked", "-j4", "-p", "pqp-server"], {
      cwd: copy,
      env,
      encoding: "utf8",
    });
    if (!node) writeFileSync(path, original);
    if (build.status !== 0) throw new Error(`"${what}" does not build:\n${build.stderr}`);

    const run = spawnSync("node", [join(HERE, "run.mts"), "--only", phase], {
      env: {
        ...process.env,
        PQP_SERVER_BIN: join(RUST, "target/mutants/debug/pqp-server"),
        ...(node ? { CONTRACT_NODE_PLANTED: planted } : {}),
      },
      encoding: "utf8",
    });
    // Red because of a comparison, not because something fell over.
    const verdict = run.stdout.match(/NOT EQUAL: .*/)?.[0];
    const red = [...run.stdout.matchAll(/FAIL {2}(.*)/g)].map((match) => match[1]!);
    const first = red.find((name) => name.includes(caughtBy ?? ""));
    if (run.status === 1 && verdict && first) {
      console.log(`caught    ${what}\n          ${verdict}; ${caughtBy ? "among them" : "first"}: ${first}`);
    } else {
      survived += 1;
      console.log(`SURVIVED  ${what}\n${run.stdout}${run.stderr}`);
    }
  }
} finally {
  rmSync(copy, { recursive: true, force: true });
}
console.log(`\n${mutants.length - survived} of ${mutants.length} breaks caught`);
process.exit(survived === 0 ? 0 : 1);
