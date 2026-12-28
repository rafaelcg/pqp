/**
 * Loaded with `node --import` ahead of the API: says WHICH CODE asked the
 * Postgres pool for a connection, and what was outstanding at the worst instant.
 *
 * `runtime.poolWait` on `GET /api/admin/metrics` says the pool filled; it
 * cannot say who filled it. This patches `Pool.prototype.connect` (which
 * `pool.query` also goes through), labels each checkout with the application
 * functions on its stack, and keeps the breakdown of everything checked out or
 * queued at the highest point since the last reset. The parent process asks
 * over IPC: `{ op: "reset" }` or `{ op: "report", id }`.
 *
 * Harness only. Capturing a stack per checkout is far too dear for production.
 */
import { createRequire } from "node:module";
import { join } from "node:path";

const pg = createRequire(join(process.cwd(), "package.json"))("pg");
Error.stackTraceLimit = 40;

/** label -> checkouts asked for and not yet released */
const outstanding = new Map();
const labels = new WeakMap();
const seenPools = new WeakSet();
let total = 0;
let window = fresh();

function fresh() {
  return { checkouts: 0, peak: 0, peakBusy: 0, peakWaiting: 0, at: {}, byLabel: new Map() };
}

function labelOf(stack) {
  const names = [];
  for (const line of stack.split("\n").slice(1)) {
    const match = /at (?:async )?(?:(.+?) \()?(?:file:\/\/)?(.*?\/dist\/.+?):\d+:\d+\)?$/.exec(line.trim());
    if (!match || match[2].includes("node_modules")) continue;
    const file = match[2].split("/dist/")[1];
    if (file === "db.js" || file.startsWith("lib/pool-") || file.startsWith("lib/db-")) continue;
    const name = `${file.replace(/\.js$/, "")}:${match[1] ?? "(anonymous)"}`;
    if (names.at(-1) !== name) names.push(name);
    if (names.length === 4) break;
  }
  return names.join(" < ") || "(no application frame)";
}

function take(label, pool) {
  outstanding.set(label, (outstanding.get(label) ?? 0) + 1);
  total += 1;
  window.checkouts += 1;
  window.byLabel.set(label, (window.byLabel.get(label) ?? 0) + 1);
  if (total > window.peak) {
    window.peak = total;
    window.at = Object.fromEntries(outstanding);
  }
  const max = pool.options.max;
  window.peakBusy = Math.max(window.peakBusy, Math.min(total, max));
  window.peakWaiting = Math.max(window.peakWaiting, total - max);
}

function give(label) {
  const left = (outstanding.get(label) ?? 1) - 1;
  if (left > 0) outstanding.set(label, left);
  else outstanding.delete(label);
  total -= 1;
}

const connect = pg.Pool.prototype.connect;
pg.Pool.prototype.connect = function (callback) {
  if (!seenPools.has(this)) {
    seenPools.add(this);
    this.on("release", (_error, client) => {
      const label = labels.get(client);
      if (label === undefined) return;
      labels.delete(client);
      give(label);
    });
  }
  const label = labelOf(new Error().stack);
  take(label, this);
  const got = (error, client) => {
    if (error || !client) give(label);
    else labels.set(client, label);
  };
  if (callback) {
    return connect.call(this, (error, client, release) => {
      got(error, client);
      callback(error, client, release);
    });
  }
  return connect.call(this).then(
    (client) => {
      got(null, client);
      return client;
    },
    (error) => {
      got(error);
      throw error;
    },
  );
};

const top = (entries, n) => [...entries].sort((a, b) => b[1] - a[1]).slice(0, n);

process.on("message", (message) => {
  if (message?.op === "reset") {
    window = fresh();
  } else if (message?.op === "report") {
    process.send({
      id: message.id,
      checkouts: window.checkouts,
      peak: window.peak,
      peakBusy: window.peakBusy,
      peakWaiting: window.peakWaiting,
      atPeak: top(Object.entries(window.at), 6),
      busiest: top(window.byLabel, 6),
    });
  }
});
process.channel?.unref();
