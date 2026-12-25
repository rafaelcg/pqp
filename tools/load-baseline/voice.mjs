/**
 * 4. Voice join/leave churn, signalling only (no media, no SFU contacted).
 * `--steps` is joins a second. `--audience` sockets are members of the same
 * server, so every roster change fans out to them.
 */
import { parseArgs, makeServer, joinMembers, spec, startGenerator, startSampler, spread, finish, printStep, failures, sleep } from "./lib.mjs";

const opts = parseArgs({ steps: "5,10,20,40,80,160,320,640", audience: 500, rooms: 20, "hold-ms": 8000 });
const gen = startGenerator(opts);
const sampler = startSampler(opts);
const server = await makeServer(opts, "voice", { text: 4, voice: opts.rooms });
const clients = Array.from({ length: opts.audience }, (_, i) => spec(opts, i, server, server.text[i % 4]));
let have = 0;

async function grow(total) {
  for (let i = have; i < total; i += 1) if (!clients[i]) clients[i] = spec(opts, i, server, null);
  const fresh = clients.slice(have, total);
  await joinMembers(opts, fresh);
  await gen.connect(fresh);
  have = total;
}
await grow(opts.audience);

const steps = [];
let limit = null;
for (const rate of opts.stepList) {
  // A dedicated pool of joiners on top of the idle audience: each is busy
  // for hold + join time, with room for the server to be slow.
  const pool = Math.ceil(rate * (opts["hold-ms"] / 1000 + 6)) + opts.shards;
  await grow(Math.max(have, opts.audience + pool));
  await sleep(5_000);
  await gen.collect();
  sampler.window();
  console.log(`churning ${rate}/s`);
  await gen.all("churn", (n) => ({
    rate: rate / opts.shards,
    seconds: opts.hold,
    holdMs: opts["hold-ms"],
    rooms: server.voice,
    ids: clients.slice(opts.audience, have).filter((c) => c.i % opts.shards === n).map((c) => c.i),
  }));
  const got = await gen.collect();
  const window = sampler.window();
  const attempted = got.counters.attempted ?? 0;
  const joined = got.counters.joined ?? 0;
  const step = {
    joinsPerSecond: rate,
    sockets: got.live,
    seatsAtSteadyState: Math.round(rate * (opts["hold-ms"] / 1000)),
    attempted,
    joined,
    welcomeMs: spread(got.histograms.welcome),
    failures: failures(got.counters),
    outKBps: Math.round((got.counters.bytes ?? 0) / 1024 / opts.hold),
    generatorBusiestShard: got.busiestShard,
    ...window,
  };
  steps.push(step);
  printStep(step);
  if (joined < attempted * 0.99) limit = `${rate} joins/s: ${attempted - joined} of ${attempted} failed`;
  else if (step.welcomeMs.p99 > 2000) limit = `${rate} joins/s: welcome p99 ${step.welcomeMs.p99} ms`;
  if (limit) break;
}

sampler.stop();
await gen.stop();
finish(opts, "voice-churn", steps, limit);
