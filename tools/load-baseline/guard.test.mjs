// node --test tools/load-baseline/guard.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertLoadTarget } from "./guard.mjs";
import { sumCounts } from "./lib.mjs";

test("local and staging are allowed", () => {
  for (const url of ["http://127.0.0.1:3001", "http://localhost:3001", "ws://[::1]:3001/ws", "https://pqp-api-staging.fly.dev", "https://staging.pqp-3yr.pages.dev"]) {
    assert.doesNotThrow(() => assertLoadTarget(url, {}), url);
  }
});

test("production and unknown hosts are refused", () => {
  for (const url of [
    "https://pqp.gg", "https://api.pqp.gg", "wss://API.PQP.GG/ws", "https://api.pqp.gg./x",
    "wss://sfu.pqp.gg", "https://sfu-104-238-172-169.sslip.io", "https://pqp-api.fly.dev",
    "https://example.com", "https://staging.example.com", "https://other-staging.fly.dev", "http://10.0.0.5:3001",
  ]) {
    assert.throws(() => assertLoadTarget(url, {}), url);
  }
});

test("the override names one host and never unlocks production", () => {
  assert.doesNotThrow(() => assertLoadTarget("http://10.0.0.5:3001", { LOAD_ALLOW_HOST: "10.0.0.5" }));
  assert.throws(() => assertLoadTarget("https://api.pqp.gg", { LOAD_ALLOW_HOST: "api.pqp.gg" }));
});

test("the same failure in two windows is counted twice", () => {
  assert.deepEqual(sumCounts({ failTimeout: 2, dropped: 1 }, { failTimeout: 3, never: 1 }), { failTimeout: 5, dropped: 1, never: 1 });
});
