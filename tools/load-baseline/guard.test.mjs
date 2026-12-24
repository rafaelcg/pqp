// node --test tools/load-baseline/guard.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertLoadTarget } from "./guard.mjs";

test("local and staging are allowed", () => {
  for (const url of ["http://127.0.0.1:3001", "http://localhost:3001", "ws://[::1]:3001/ws", "https://pqp-api-staging.fly.dev"]) {
    assert.doesNotThrow(() => assertLoadTarget(url, {}), url);
  }
});

test("production and unknown hosts are refused", () => {
  for (const url of [
    "https://pqp.gg", "https://api.pqp.gg", "wss://API.PQP.GG/ws", "https://api.pqp.gg./x",
    "wss://sfu.pqp.gg", "https://sfu-104-238-172-169.sslip.io", "https://pqp-api.fly.dev",
    "https://example.com", "http://10.0.0.5:3001",
  ]) {
    assert.throws(() => assertLoadTarget(url, {}), url);
  }
});

test("the override names one host and never unlocks production", () => {
  assert.doesNotThrow(() => assertLoadTarget("http://10.0.0.5:3001", { LOAD_ALLOW_HOST: "10.0.0.5" }));
  assert.throws(() => assertLoadTarget("https://api.pqp.gg", { LOAD_ALLOW_HOST: "api.pqp.gg" }));
});
