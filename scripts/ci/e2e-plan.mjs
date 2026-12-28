#!/usr/bin/env node
/**
 * Deals the Playwright spec files out to the e2e lanes by how long they take.
 *
 * Playwright's own `--shard` cuts the list by test COUNT, in file order. Our
 * files are nothing alike (a skipped recorder is 0 s, `screen-watch-now` is
 * three minutes), so ten equal shards came out between 36 s and 343 s of tests
 * and the whole run waited for the longest one.
 *
 * Nothing can fall out of the run here. The files come from what Playwright
 * itself lists for the projects, never from the timings file: the timings only
 * decide WHICH lane a file goes to. A spec with no timing yet is given an
 * estimate and still placed, a timing for a deleted spec is ignored, and
 * `assertComplete` refuses a plan that does not hold every listed test once.
 * Every lane works the same plan out for itself from the same checkout.
 *
 *   playwright test <projects> --list --reporter=json > list.json
 *   node scripts/ci/e2e-plan.mjs list.json <lanes> <lane, from 1> > lane.txt
 *   playwright test --test-list=lane.txt
 *
 * The timings are `e2e-timings.json`; `e2e-timings.mjs` renews them from CI
 * logs. Old timings only make the lanes less even.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** A test nobody has timed yet: about the mean of the suite. */
const SECONDS_PER_UNKNOWN_TEST = 5;
/** Opening a file costs something even when every test in it skips. */
const SECONDS_PER_FILE = 0.5;

/** `{ key, project, file, tests }` for every spec file in every project. */
export function unitsFrom(list) {
  if (list.errors?.length > 0) {
    throw new Error(`playwright --list failed: ${JSON.stringify(list.errors)}`);
  }
  const units = new Map();
  const visit = (suite, file) => {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests) {
        const key = `[${test.projectName}] ${file}`;
        const unit = units.get(key) ?? {
          key,
          project: test.projectName,
          file,
          tests: 0,
        };
        unit.tests += 1;
        units.set(key, unit);
      }
    }
    for (const child of suite.suites ?? []) {
      visit(child, file);
    }
  };
  for (const suite of list.suites) {
    visit(suite, suite.file);
  }
  return [...units.values()];
}

/** Longest file first, each to the lane with the least work so far. */
export function planLanes(units, timings, laneCount) {
  const timed = units
    .map((unit) => ({
      ...unit,
      seconds:
        SECONDS_PER_FILE +
        (timings[unit.key] ?? unit.tests * SECONDS_PER_UNKNOWN_TEST),
    }))
    // The key breaks ties, so every lane computes the same plan.
    .sort((a, b) => b.seconds - a.seconds || (a.key < b.key ? -1 : 1));
  const lanes = Array.from({ length: laneCount }, () => ({
    seconds: 0,
    tests: 0,
    units: [],
  }));
  for (const unit of timed) {
    const lane = lanes.reduce((least, one) =>
      one.seconds < least.seconds ? one : least,
    );
    lane.units.push(unit);
    lane.seconds += unit.seconds;
    lane.tests += unit.tests;
  }
  assertComplete(units, lanes);
  return lanes;
}

/** Every listed file is in exactly one lane, and no lane is empty. */
export function assertComplete(units, lanes) {
  const placed = lanes.flatMap((lane) => lane.units.map((unit) => unit.key));
  const wanted = units.map((unit) => unit.key);
  if (
    placed.length !== wanted.length ||
    new Set(placed).size !== wanted.length ||
    wanted.some((key) => !placed.includes(key))
  ) {
    throw new Error("the e2e plan does not hold every spec file exactly once");
  }
  if (lanes.some((lane) => lane.units.length === 0)) {
    throw new Error("an e2e lane has nothing to run: ask for fewer lanes");
  }
}

/** The lines `playwright test --test-list` reads. */
export function testList(lane) {
  return lane.units.map((unit) => `[${unit.project}] › ${unit.file}\n`).join("");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [listFile, laneCount, laneNumber] = process.argv.slice(2);
  const total = Number(laneCount);
  const index = Number(laneNumber) - 1;
  if (!Number.isInteger(total) || !(index >= 0 && index < total)) {
    throw new Error("usage: e2e-plan.mjs <list.json> <lanes> <lane>");
  }
  const units = unitsFrom(JSON.parse(readFileSync(listFile, "utf8")));
  const timings = JSON.parse(
    readFileSync(
      path.join(import.meta.dirname, "e2e-timings.json"),
      "utf8",
    ),
  );
  const lane = planLanes(units, timings, total)[index];
  const all = units.reduce((sum, unit) => sum + unit.tests, 0);
  console.error(
    `lane ${laneNumber}/${total}: ${lane.tests} of ${all} tests, ` +
      `${lane.units.length} of ${units.length} files, about ${Math.round(lane.seconds)}s`,
  );
  process.stdout.write(testList(lane));
}
