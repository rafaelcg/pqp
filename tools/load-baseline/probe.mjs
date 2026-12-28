/**
 * Optional Node preload for a server under test: one JSON line a second with
 * event loop delay and utilisation. `node --import probe.mjs dist/index.js`
 * with LOAD_PROBE_FILE set. Local rigs only; nothing in the product imports it.
 * `kill -USR2 <pid>` records a 20 s CPU profile to `<probe file>.cpuprofile`.
 */
import { appendFileSync, writeFileSync } from "node:fs";
import { Session } from "node:inspector/promises";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";

const file = process.env.LOAD_PROBE_FILE;
if (file) {
  process.on("SIGUSR2", async () => {
    const session = new Session();
    session.connect();
    await session.post("Profiler.enable");
    await session.post("Profiler.start");
    setTimeout(async () => {
      const { profile } = await session.post("Profiler.stop");
      writeFileSync(`${file}.cpuprofile`, JSON.stringify(profile));
      session.disconnect();
    }, 20_000);
  });
  const RES = 10;
  const h = monitorEventLoopDelay({ resolution: RES });
  h.enable();
  let elu = performance.eventLoopUtilization();
  const ms = (ns) => Math.max(0, Math.round((ns / 1e6 - RES) * 10) / 10);
  setInterval(() => {
    const now = performance.eventLoopUtilization();
    const used = performance.eventLoopUtilization(now, elu).utilization;
    elu = now;
    if (h.count > 0) {
      appendFileSync(file, JSON.stringify({
        t: Date.now(), p50: ms(h.percentile(50)), p99: ms(h.percentile(99)), max: ms(h.max),
        elu: Math.round(used * 100),
      }) + "\n");
    }
    h.reset();
  }, 1000).unref();
}
