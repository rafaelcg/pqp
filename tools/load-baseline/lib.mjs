/**
 * Shared by the four scenarios: arguments, the target guard, account setup over
 * the public API, the generator threads and the server-side sampler.
 */
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { assertLoadTarget } from "./guard.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function parseArgs(defaults) {
  const opts = {
    url: "http://127.0.0.1:3001",
    "ws-url": "",
    steps: "",
    hold: 30,
    shards: 8,
    pids: "",
    "pg-pid": "",
    probes: "",
    logs: "",
    out: "",
    ...defaults,
  };
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i].replace(/^--/, "");
    if (!(key in opts) || argv[i + 1] === undefined) {
      throw new Error(`unknown or valueless flag ${argv[i]} (flags: ${Object.keys(opts).join(", ")})`);
    }
    opts[key] = typeof opts[key] === "number" ? Number(argv[i + 1]) : argv[i + 1];
  }
  const list = (s) => String(s).split(",").filter(Boolean);
  opts.urls = list(opts.url).map((u) => u.replace(/\/$/, ""));
  opts.wsUrls = opts["ws-url"] ? list(opts["ws-url"]) : opts.urls.map((u) => u.replace(/^http/, "ws") + "/ws");
  const kinds = [...opts.urls, ...opts.wsUrls].map((u) => assertLoadTarget(u));
  opts.local = kinds.every((k) => k === "local");
  opts.secret = process.env.LOAD_TEST_TOKEN ?? (opts.local ? "dev-local-token" : "");
  if (!opts.secret) throw new Error("LOAD_TEST_TOKEN is required for a hosted target");
  opts.stepList = list(opts.steps).map(Number);
  opts.run = Math.random().toString(36).slice(2, 6);
  return opts;
}

export const token = (opts, name) => `${opts.secret}:${opts.run}-${name}`;

let turn = 0;
export async function api(opts, method, path, who, body) {
  for (let attempt = 0; ; attempt += 1) {
    const res = await fetch(`${opts.urls[turn++ % opts.urls.length]}${path}`, {
      method,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${who}` },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    if (res.ok) return text ? JSON.parse(text) : {};
    if (res.status === 429 && attempt < 20) {
      await sleep(1_000);
      continue;
    }
    throw new Error(`${method} ${path}: HTTP ${res.status} ${text.slice(0, 200)}`);
  }
}

export async function each(items, limit, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      await fn(items[i], i);
    }
  }));
}

const ageCheck = (opts, who) =>
  api(opts, "POST", "/api/me/age-check", who, { dateOfBirth: "1990-01-01" }).catch(() => {});

/** A server with `text` text channels and `voice` voice channels, plus an invite. */
export async function makeServer(opts, label, { text = 1, voice = 0 } = {}) {
  const owner = token(opts, `own-${label}`);
  await ageCheck(opts, owner);
  const created = await api(opts, "POST", "/api/servers", owner, { name: `Load ${opts.run} ${label}` });
  const id = created.server.id;
  const channels = { text: [], voice: [] };
  for (const c of created.channels) channels[c.type]?.push(c.id);
  for (const [type, want] of [["text", text], ["voice", voice]]) {
    while (channels[type].length < want) {
      const made = await api(opts, "POST", `/api/servers/${id}/channels`, owner, { name: `lb-${type}-${channels[type].length}`, type });
      channels[type].push(made.channel.id);
    }
    channels[type].length = want;
  }
  const { invite } = await api(opts, "POST", `/api/servers/${id}/invites`, owner, {});
  return { id, ...channels, invite: invite.code };
}

export async function joinMembers(opts, clients) {
  // Well under PG_POOL_MAX per instance: see join.mjs for why.
  await each(clients, 8 * opts.urls.length, async (c) => {
    await ageCheck(opts, c.token);
    await api(opts, "POST", `/api/invites/${c.invite}/join`, c.token, {});
  });
}

export const spec = (opts, i, server, channelId) => ({
  i,
  token: token(opts, `u${i}`),
  invite: server.invite,
  channelId,
  httpUrl: opts.urls[i % opts.urls.length],
  wsUrl: opts.wsUrls[i % opts.wsUrls.length],
});

// ---------------------------------------------------------------- generator

export function percentileOf(histogram, p) {
  if (!histogram) return null;
  const total = histogram.reduce((a, b) => a + b, 0);
  if (!total) return null;
  let seen = 0;
  for (let ms = 0; ms < histogram.length; ms += 1) {
    seen += histogram[ms];
    if (seen >= (p / 100) * total) return ms;
  }
  return histogram.length - 1;
}
export const spread = (h) => ({ p50: percentileOf(h, 50), p95: percentileOf(h, 95), p99: percentileOf(h, 99), max: percentileOf(h, 100) });

export function startGenerator(opts) {
  const serverPackage = join(HERE, "..", "..", "server", "package.json");
  let nextId = 0;
  const shards = Array.from({ length: opts.shards }, () => {
    const worker = new Worker(join(HERE, "worker.mjs"), { workerData: { serverPackage } });
    const waiting = new Map();
    worker.on("message", ({ id, result, error }) => {
      const [resolve, reject] = waiting.get(id);
      waiting.delete(id);
      if (error) reject(new Error(error));
      else resolve(result);
    });
    worker.on("error", (error) => {
      console.error("generator shard died:", error);
      process.exit(2);
    });
    return {
      worker,
      call: (cmd, args) => new Promise((resolve, reject) => {
        const id = ++nextId;
        waiting.set(id, [resolve, reject]);
        worker.postMessage({ id, cmd, args });
      }),
    };
  });
  return {
    all: (cmd, args) => Promise.all(shards.map((s, n) => s.call(cmd, typeof args === "function" ? args(n) : args))),
    connect: (list, concurrency = 96) =>
      Promise.all(shards.map((s, n) => s.call("connect", {
        list: list.filter((c) => c.i % opts.shards === n),
        concurrency: Math.ceil(concurrency / opts.shards),
      }))),
    async collect() {
      const parts = await Promise.all(shards.map((s) => s.call("collect")));
      const counters = {};
      const histograms = {};
      for (const part of parts) {
        for (const [k, v] of Object.entries(part.counters)) counters[k] = (counters[k] ?? 0) + v;
        for (const [k, h] of Object.entries(part.histograms)) {
          const into = (histograms[k] ??= new Array(h.length).fill(0));
          for (let i = 0; i < h.length; i += 1) into[i] += h[i];
        }
      }
      return {
        counters,
        histograms,
        live: parts.reduce((a, p) => a + p.live, 0),
        busiestShard: Math.round(Math.max(...parts.map((p) => p.busy)) * 100),
      };
    },
    async stop() {
      await Promise.all(shards.map((s) => s.call("close")));
      await Promise.all(shards.map((s) => s.worker.terminate()));
    },
  };
}

// ----------------------------------------------------------------- sampling

const cpuSeconds = (text) => text.trim().split(/[:-]/).reduce((a, part) => a * 60 + Number(part), 0);

/**
 * `ps` once a second from ONE long-lived shell, started before any socket is
 * open: macOS cannot spawn from a process holding ten thousand descriptors
 * (EBADF).
 */
function startProcessTable() {
  const child = spawn("/bin/sh", ["-c", "while :; do ps -A -o pid=,ppid=,time=,rss=; echo END; sleep 1; done"], { stdio: ["ignore", "pipe", "ignore"] });
  let latest = null;
  let carry = "";
  child.stdout.on("data", (chunk) => {
    const parts = (carry + chunk).split("END\n");
    carry = parts.pop();
    if (!parts.length) return;
    latest = {
      at: Date.now(),
      rows: parts.at(-1).trim().split("\n").map((line) => {
        const [pid, ppid, time, rss] = line.trim().split(/\s+/);
        return { pid: Number(pid), ppid: Number(ppid), cpu: cpuSeconds(time), rss: Number(rss) };
      }),
    };
  });
  return { read: () => latest, stop: () => child.kill() };
}

/**
 * Once a second: CPU and RSS of the server pids and of Postgres (local rigs),
 * and `runtime` from /api/admin/metrics when ADMIN_METRICS_TOKEN is set.
 * `window()` summarises what was seen since the last call.
 */
export function startSampler(opts) {
  const pids = String(opts.pids).split(",").filter(Boolean).map(Number);
  const pgPid = Number(opts["pg-pid"] || 0);
  const probes = String(opts.probes).split(",").filter(Boolean);
  const logs = String(opts.logs).split(",").filter(Boolean);
  const metricsToken = process.env.ADMIN_METRICS_TOKEN;
  let samples = [];
  let previous = new Map();
  let previousAt = 0;
  let since = Date.now();
  let logOffsets = logs.map((f) => readFileSync(f, "utf8").length);
  const lag = monitorEventLoopDelay({ resolution: 10 });
  lag.enable();
  let generatorCpu = process.cpuUsage();

  const processes = pids.length ? startProcessTable() : null;
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    const sample = { servers: [], runtime: [] };
    try {
      const taken = processes?.read();
      if (taken && taken.at !== previousAt) {
        const { rows: table, at } = taken;
        const seconds = (at - previousAt) / 1000;
        const next = new Map();
        const usage = (rows) => rows.reduce((acc, row) => {
          next.set(row.pid, row.cpu);
          acc.cpu += previous.has(row.pid) && seconds ? ((row.cpu - previous.get(row.pid)) / seconds) * 100 : 0;
          acc.rssMb += row.rss / 1024;
          return acc;
        }, { cpu: 0, rssMb: 0 });
        sample.servers = pids.map((pid) => usage(table.filter((r) => r.pid === pid)));
        if (pgPid) sample.pg = usage(table.filter((r) => r.pid === pgPid || r.ppid === pgPid));
        previous = next;
        previousAt = at;
      }
      if (metricsToken) {
        sample.runtime = await Promise.all(opts.urls.map(async (url) => {
          try {
            const res = await fetch(`${url}/api/admin/metrics`, {
              headers: { Authorization: `Bearer ${metricsToken}` },
              signal: AbortSignal.timeout(5_000),
            });
            return res.ok ? (await res.json()).runtime : null;
          } catch {
            return null;
          }
        }));
      }
      samples.push(sample);
    } finally {
      busy = false;
    }
  }, 1_000);

  const max = (values) => (values.length ? Math.max(...values) : null);
  const avg = (values) => (values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : null);

  return {
    window() {
      const taken = samples;
      samples = [];
      const from = since;
      since = Date.now();
      const out = {
        servers: pids.map((_, n) => {
          const probe = probes[n]
            ? readFileSync(probes[n], "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((p) => p.t >= from)
            : [];
          return {
            cpuAvg: avg(taken.map((s) => s.servers[n]?.cpu).filter((v) => v !== undefined)),
            cpuMax: Math.round(max(taken.map((s) => s.servers[n]?.cpu ?? 0)) ?? 0),
            rssMb: Math.round(max(taken.map((s) => s.servers[n]?.rssMb ?? 0)) ?? 0),
            loopP99Ms: max(probe.map((p) => p.p99)),
            loopMaxMs: max(probe.map((p) => p.max)),
            loopUtil: avg(probe.map((p) => p.elu)),
          };
        }),
        postgresCpuAvg: avg(taken.filter((s) => s.pg).map((s) => s.pg.cpu)),
      };
      const runtimes = taken.flatMap((s) => s.runtime).filter(Boolean);
      if (runtimes.length) {
        out.pool = {
          max: runtimes[0].pool?.max,
          busyMax: max(runtimes.map((r) => r.pool?.busy ?? 0)),
          waitingMax: max(runtimes.map((r) => r.pool?.waiting ?? 0)),
          // Per-minute histogram, so a wait can show in the step after it.
          waitMaxMs: max(runtimes.map((r) => r.poolWait?.lastMinute?.maxMs ?? 0)),
          loopP99Ms: max(runtimes.map((r) => r.eventLoop?.p99Ms ?? 0)),
          breaker: [...new Set(runtimes.map((r) => r.db?.breaker?.state))].join("/"),
          authQueuedPeak: max(runtimes.map((r) => r.wsAuth?.peakQueued ?? 0)),
        };
      }
      if (logs.length) {
        const fresh = logs.map((f, n) => {
          const text = readFileSync(f, "utf8");
          const part = text.slice(logOffsets[n]);
          logOffsets[n] = text.length;
          return part;
        }).join("");
        const hits = (re) => (fresh.match(re) ?? []).length;
        out.serverLog = {
          errors: hits(/failed:|Error:|unhandled/g),
          deadlocks: hits(/deadlock/g),
          breaker: hits(/breaker\.stateChange/g),
          dbTimeouts: hits(/timeout exceeded when trying to connect|Query read timeout|statement timeout/g),
        };
      }
      const usage = process.cpuUsage(generatorCpu);
      generatorCpu = process.cpuUsage();
      out.generator = {
        cpuPercent: Math.round((usage.user + usage.system) / 10 / Math.max(1, since - from)),
      };
      return out;
    },
    stop: () => {
      clearInterval(timer);
      processes?.stop();
    },
  };
}

export function finish(opts, scenario, steps, limit) {
  const report = {
    scenario,
    at: new Date().toISOString(),
    target: opts.urls,
    shards: opts.shards,
    holdSeconds: opts.hold,
    limit: limit ?? "none reached: the ramp ran out of steps",
    steps,
  };
  if (opts.out) writeFileSync(opts.out, JSON.stringify(report, null, 2) + "\n");
  console.log(`\nLIMIT (${scenario}): ${report.limit}`);
}

export function printStep(step) {
  console.log(JSON.stringify(step));
}

export const failures = (counters) =>
  Object.fromEntries(Object.entries(counters).filter(([k]) => /^(fail|dropped|never|retries)/.test(k)));
/** Adds two windows' counts. Spreading them together keeps only the later one. */
export const sumCounts = (a, b) => {
  const sum = { ...a };
  for (const [k, v] of Object.entries(b)) sum[k] = (sum[k] ?? 0) + v;
  return sum;
};
export const failureCount = (counters) =>
  Object.entries(counters).filter(([k]) => /^(fail|dropped|never)/.test(k)).reduce((a, [, v]) => a + v, 0);
