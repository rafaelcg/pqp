/** 3. Everybody drops at once and comes back within a deploy's jitter window. */
import { parseArgs, makeServer, joinMembers, spec, startGenerator, startSampler, spread, finish, printStep, failures, sleep } from "./lib.mjs";

const opts = parseArgs({ steps: "500,1000,2000,4000,8000,12000", "server-size": 200, "channel-size": 50, "min-ms": 500, "max-ms": 4000 });
const gen = startGenerator(opts);
const sampler = startSampler(opts);
const steps = [];
let limit = null;
let have = 0;
let server;

for (const total of opts.stepList) {
  const fresh = [];
  for (let i = have; i < total; i += 1) {
    const inServer = i % opts["server-size"];
    if (inServer === 0) {
      server = await makeServer(opts, `s${i}`, { text: Math.ceil(opts["server-size"] / opts["channel-size"]), voice: 4 });
    }
    fresh.push(spec(opts, i, server, server.text[Math.floor(inServer / opts["channel-size"])]));
  }
  await joinMembers(opts, fresh);
  await gen.connect(fresh);
  have = total;
  await sleep(8_000);
  await gen.collect();
  sampler.window();
  const t = Date.now();
  await gen.all("reconnect", { minMs: opts["min-ms"], maxMs: opts["max-ms"], messagesUrl: "/api/channels/:channel/messages?limit=50" });
  const settledSeconds = (Date.now() - t) / 1000;
  const got = await gen.collect();
  const window = sampler.window();
  const step = {
    sockets: total,
    live: got.live,
    settledSeconds,
    /** Socket open to `ready`. */
    readyMs: spread(got.histograms.reready),
    /** First attempt to `ready`, retries and backoff included. */
    backMs: spread(got.histograms.back),
    historyMs: spread(got.histograms.history),
    failures: failures(got.counters),
    generatorBusiestShard: got.busiestShard,
    ...window,
  };
  steps.push(step);
  printStep(step);
  // 12 s is the web client's own join budget.
  if (got.live < total) limit = `${total} sockets: ${total - got.live} never came back`;
  else if (step.failures.retries) limit = `${total} sockets: ${step.failures.retries} attempts had to be retried`;
  else if (step.readyMs.p99 > 12_000) limit = `${total} sockets: ready p99 ${step.readyMs.p99} ms`;
  if (limit) break;
}

sampler.stop();
await gen.stop();
finish(opts, "reconnect-herd", steps, limit);
