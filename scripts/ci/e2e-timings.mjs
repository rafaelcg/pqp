#!/usr/bin/env node
/**
 * Renews `e2e-timings.json`, which `e2e-plan.mjs` balances the lanes with, from
 * the logs of finished CI runs. The median over the runs given, so one slow
 * runner does not move a file. Three to five green runs of main are plenty:
 *
 *   gh run view <run id> --log > /tmp/run-1.log     (and so on)
 *   node scripts/ci/e2e-timings.mjs /tmp/run-*.log
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** A skipped test (`-`) has no time: it counts as 0, not as "never timed". */
const LINE =
  /\[lane \d+ [^\]]*\]\s+[✓✘-]\s+\d+ \[([\w-]+)\] › (?:e2e\/)?(\S+?\.spec\.ts):\d+:\d+ › .*?(?:\(([\d.]+)(ms|s|m)\))?\s*$/;
const SECONDS = { ms: 0.001, s: 1, m: 60 };

const COLOURS = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

/** Seconds per `[project] file` in one run's log. */
export function timingsFrom(log) {
  const seconds = {};
  for (const line of log.replace(COLOURS, "").split("\n")) {
    const match = LINE.exec(line);
    if (match) {
      const key = `[${match[1]}] ${match[2]}`;
      seconds[key] = (seconds[key] ?? 0) + (match[3] ? Number(match[3]) * SECONDS[match[4]] : 0);
    }
  }
  return seconds;
}

export function medianTimings(runs) {
  const keys = [...new Set(runs.flatMap((run) => Object.keys(run)))].sort();
  return Object.fromEntries(
    keys.map((key) => {
      const values = runs
        .map((run) => run[key])
        .filter((value) => value !== undefined)
        .sort((a, b) => a - b);
      const median = values[Math.floor((values.length - 1) / 2)];
      return [key, Math.round(median * 10) / 10];
    }),
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const runs = process.argv
    .slice(2)
    .map((file) => timingsFrom(readFileSync(file, "utf8")));
  if (runs.length === 0 || runs.some((run) => Object.keys(run).length === 0)) {
    throw new Error("give it CI logs with e2e lanes in them");
  }
  const out = path.join(import.meta.dirname, "e2e-timings.json");
  writeFileSync(out, `${JSON.stringify(medianTimings(runs), null, 2)}\n`);
  console.log(`${out}: ${Object.keys(medianTimings(runs)).length} files`);
}
