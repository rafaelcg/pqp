import assert from "node:assert/strict";
import { test } from "node:test";
import { judge, median } from "./eval-limits.mts";

const cost = { times: 0.75, why: "" };
const wait = { times: 1.1, plus: 0.5, why: "" };
const rate = { times: 0.95, atLeast: true, why: "" };

test("rounds that do not agree on a winner are the same", () => {
  const got = judge([10, 10, 10], [9, 10.5, 9.9], wait);
  assert.deepEqual([got.verdict, got.pass, got.shaky], ["same", true, false]);
});
test("better is not enough where the limit asks for more", () => {
  const got = judge([10, 10, 10], [8, 8, 8], cost);
  assert.deepEqual([got.verdict, got.pass], ["better", false]);
});
test("worse can still be inside the limit", () => {
  const got = judge([1, 1, 1], [1.4, 1.5, 1.45], wait);
  assert.deepEqual([got.verdict, got.pass], ["worse", true]);
});
test("one bad round is shaky, not a failure", () => {
  const got = judge([10, 10, 10], [7, 7, 9], cost);
  assert.deepEqual([got.pass, got.shaky], [true, true]);
});
test("for a rate, more is better", () => {
  assert.deepEqual(judge([100, 100], [200, 210], rate).verdict, "better");
  assert.deepEqual(judge([100, 100], [90, 80], rate), {
    node: 100, rust: 85, ratio: [0.8500000000000001, 0.8, 0.9], verdict: "worse", pass: false, shaky: false, measured: true,
  });
});
const work = { times: 1.1, why: "" };
test("a figure below one step of the clock is not measured, whoever it helps", () => {
  assert.equal(judge([0, 0, 0], [5, 5, 5], work, [5, 5]).measured, false);
  assert.equal(judge([0, 0, 0], [0, 0, 0], work, [5, 5]).measured, false);
  assert.equal(judge([0, 0, 0], [500, 500, 500], work, [5, 5]).measured, false);
});
test("nor is one that a step could have turned around", () => {
  assert.equal(judge([10, 10, 10], [10, 10, 10], work, [5, 5]).measured, false);
  assert.equal(judge([20, 20, 20], [30, 30, 30], work, [5, 5]).measured, false);
});
test("many steps are a measurement", () => {
  for (const [rust, pass] of [[90, true], [130, false]] as const) {
    const got = judge([100, 100, 100], [rust, rust, rust], work, [5, 5]);
    assert.deepEqual([got.measured, got.pass], [true, pass]);
  }
});
test("zero against zero is the same", () => {
  assert.equal(judge([0, 0], [0, 0], wait).verdict, "same");
  assert.equal(median([3, 1, 2, 4]), 2.5);
});
