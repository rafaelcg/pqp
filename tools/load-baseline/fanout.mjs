/**
 * 2. Chat fan-out in one channel. `--steps` is viewers; at each, `--rate`
 * messages a second from random viewers. `--rates` then ramps the rate at
 * `--rate-viewers`.
 */
import { parseArgs, makeServer, joinMembers, spec, startGenerator, startSampler, spread, finish, printStep, failures, sumCounts, sleep } from "./lib.mjs";

const opts = parseArgs({ steps: "250,500,1000,2000,4000,8000,12000", rate: 5, rates: "5,10,20,50,100,200", "rate-viewers": 1000 });
const gen = startGenerator(opts);
const sampler = startSampler(opts);
const server = await makeServer(opts, "big", { text: 1 });
const channelId = server.text[0];
const steps = [];
const limits = [];
let have = 0;

async function grow(total) {
  const fresh = [];
  for (let i = have; i < total; i += 1) fresh.push(spec(opts, i, server, channelId));
  have = Math.max(have, total);
  if (fresh.length === 0) return;
  await joinMembers(opts, fresh);
  await gen.connect(fresh, 48);
}

/** Returns why this step failed, or null. */
async function measure(ramp, viewers, rate) {
  await sleep(5_000);
  const settling = await gen.collect();
  sampler.window();
  console.log(`sending ${rate}/s to ${viewers} viewers`);
  await gen.all("send", () => ({ rate: rate / opts.shards, seconds: opts.hold, channelId }));
  await sleep(5_000);
  const got = await gen.collect();
  const window = sampler.window();
  const sent = got.counters.sent ?? 0;
  const delivered = got.counters.delivered ?? 0;
  const step = {
    ramp,
    viewers,
    live: got.live,
    msgPerSecond: rate,
    sent,
    deliveredRatio: sent ? Math.round((delivered / (sent * got.live)) * 10000) / 10000 : 0,
    deliveriesPerSecond: Math.round(delivered / opts.hold),
    latencyMs: spread(got.histograms.delivery),
    failures: sumCounts(failures(settling.counters), failures(got.counters)),
    generatorBusiestShard: got.busiestShard,
    ...window,
  };
  steps.push(step);
  printStep(step);
  if (got.live < viewers * 0.99) return `${viewers} viewers at ${rate}/s: only ${got.live} connected`;
  if (step.deliveredRatio < 0.999) return `${viewers} viewers at ${rate}/s: ${step.deliveredRatio * 100}% delivered`;
  if (step.latencyMs.p99 > 1000) return `${viewers} viewers at ${rate}/s: p99 ${step.latencyMs.p99} ms`;
  return null;
}

// The rate ramp first, at the smaller size, so the viewer ramp only ever grows.
for (const rate of String(opts.rates).split(",").filter(Boolean).map(Number)) {
  await grow(opts["rate-viewers"]);
  const why = await measure("rate", opts["rate-viewers"], rate);
  if (why) {
    limits.push(why);
    break;
  }
}
for (const viewers of opts.stepList) {
  if (viewers < have) continue;
  await grow(viewers);
  const why = await measure("viewers", viewers, opts.rate);
  if (why) {
    limits.push(why);
    break;
  }
}

sampler.stop();
await gen.stop();
finish(opts, "chat-fanout", steps, limits.join("; ") || null);
