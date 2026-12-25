/** 1. Idle sockets with presence. `--steps` is the total socket count at each step. */
import { parseArgs, makeServer, joinMembers, spec, startGenerator, startSampler, spread, finish, printStep, failures, sumCounts, sleep } from "./lib.mjs";

const opts = parseArgs({ steps: "500,1000,2000,4000,8000,12000,16000", "server-size": 200, "channel-size": 50 });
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
      server = await makeServer(opts, `s${i}`, { text: Math.ceil(opts["server-size"] / opts["channel-size"]) });
    }
    fresh.push(spec(opts, i, server, server.text[Math.floor(inServer / opts["channel-size"])]));
  }
  await joinMembers(opts, fresh);
  await sleep(2_000);
  sampler.window();
  const t = Date.now();
  await gen.connect(fresh);
  const connectSeconds = (Date.now() - t) / 1000;
  const arriving = await gen.collect();
  const connectWindow = sampler.window();
  await sleep(opts.hold * 1000);
  const idle = await gen.collect();
  const idleWindow = sampler.window();
  have = total;
  const step = {
    sockets: total,
    live: idle.live,
    connectSeconds,
    connectMs: spread(arriving.histograms.connect),
    pingMs: spread(idle.histograms.ping),
    failures: sumCounts(failures(arriving.counters), failures(idle.counters)),
    idleKBps: Math.round((idle.counters.bytes ?? 0) / 1024 / opts.hold),
    generatorBusiestShard: Math.max(arriving.busiestShard, idle.busiestShard),
    whileConnecting: connectWindow,
    idle: idleWindow,
  };
  steps.push(step);
  printStep(step);
  if (idle.live < total * 0.99) limit = `${total} sockets: only ${idle.live} stayed connected`;
  else if ((step.pingMs.p99 ?? 0) > 1000) limit = `${total} sockets: ping p99 ${step.pingMs.p99} ms`;
  if (limit) break;
}

sampler.stop();
await gen.stop();
finish(opts, "idle-sockets", steps, limit);
