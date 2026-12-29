import assert from "node:assert/strict";
import { test } from "node:test";
import { assertComplete, planLanes, testList, unitsFrom } from "./e2e-plan.mjs";
import { medianTimings, timingsFrom } from "./e2e-timings.mjs";

const spec = (...projects) => ({
  tests: projects.map((projectName) => ({ projectName })),
});
const list = {
  errors: [],
  suites: [
    {
      file: "a.spec.ts",
      specs: [spec("chromium")],
      suites: [{ file: "a.spec.ts", specs: [spec("chromium"), spec("chromium")] }],
    },
    { file: "b.spec.ts", specs: [spec("chromium", "phone")] },
    { file: "deep/c.spec.ts", specs: [spec("chromium")] },
  ],
};

test("a unit is one file in one project, with nested tests counted", () => {
  assert.deepEqual(
    unitsFrom(list).map(({ key, tests }) => [key, tests]),
    [
      ["[chromium] a.spec.ts", 3],
      ["[chromium] b.spec.ts", 1],
      ["[phone] b.spec.ts", 1],
      ["[chromium] deep/c.spec.ts", 1],
    ],
  );
});

test("a list playwright could not finish is refused", () => {
  assert.throws(() => unitsFrom({ ...list, errors: [{ message: "boom" }] }));
});

test("every test lands in exactly one lane, whatever the timings say", () => {
  const units = Array.from({ length: 97 }, (_, i) => ({
    key: `[chromium] ${i}.spec.ts`,
    project: "chromium",
    file: `${i}.spec.ts`,
    tests: (i % 7) + 1,
  }));
  // Half of them never timed, one timing for a file that is gone.
  const timings = { "[chromium] gone.spec.ts": 900 };
  for (let i = 0; i < 97; i += 2) {
    timings[`[chromium] ${i}.spec.ts`] = (i * 37) % 120;
  }
  const lanes = planLanes(units, timings, 14);
  const placed = lanes.flatMap((lane) => lane.units.map((unit) => unit.file));
  assert.equal(placed.length, 97);
  assert.equal(new Set(placed).size, 97);
  assert.ok(!placed.includes("gone.spec.ts"));
  assert.equal(
    lanes.reduce((sum, lane) => sum + lane.tests, 0),
    units.reduce((sum, unit) => sum + unit.tests, 0),
  );
  const seconds = lanes.map((lane) => lane.seconds);
  assert.ok(Math.max(...seconds) - Math.min(...seconds) < 30, String(seconds));
  assert.deepEqual(planLanes([...units].reverse(), timings, 14), lanes);
});

test("a plan that lost or repeated a file is refused", () => {
  const units = unitsFrom(list);
  const lanes = planLanes(units, {}, 2);
  assert.throws(() => assertComplete(units, [lanes[0], { units: [] }]));
  assert.throws(() => assertComplete(units, [lanes[0], lanes[0]]));
  assert.throws(() => planLanes(units, {}, 9), /fewer lanes/);
});

test("the lane is written the way --test-list reads it", () => {
  assert.equal(
    testList({ units: [{ project: "phone", file: "deep/c.spec.ts" }] }),
    "[phone] › deep/c.spec.ts\n",
  );
});

test("timings come out of a CI log, skipped tests as zero, median over runs", () => {
  const log = [
    "e2e\tE2E\t2026-12-28T22:10:32Z [lane 1 9/10]   \u001b[32m✓\u001b[39m   1 [chromium] › e2e/a.spec.ts:12:3 › a (b) c (1.5s)",
    "e2e\tE2E\t2026-12-28T22:10:32Z [lane 1 9/10]   ✘   2 [chromium] › e2e/a.spec.ts:20:3 › slow (1.0m)",
    "e2e\tE2E\t2026-12-28T22:10:32Z [lane 2 10/10]   -   3 [phone] › e2e/deep/c.spec.ts:20:3 › only on request",
    "e2e\tE2E\t2026-12-28T22:10:32Z [lane 1 9/10] [WebServer] noise (3s)",
  ].join("\n");
  const run = timingsFrom(log);
  assert.deepEqual(run, { "[chromium] a.spec.ts": 61.5, "[phone] deep/c.spec.ts": 0 });
  assert.deepEqual(
    medianTimings([run, { "[chromium] a.spec.ts": 9 }, { "[chromium] a.spec.ts": 30 }]),
    { "[chromium] a.spec.ts": 30, "[phone] deep/c.spec.ts": 0 },
  );
});
