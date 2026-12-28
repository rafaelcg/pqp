/**
 * Extra, found while setting up the others: `--steps` people redeem the same
 * invite on ONE instance at the same instant. `redeemInvite` holds a pooled
 * connection while `recordActivationStep` asks for a second, so at PG_POOL_MAX
 * concurrent first joins the pool waits on itself.
 */
import { parseArgs, api, makeServer, startSampler, finish, printStep, token, sleep } from "./lib.mjs";

const opts = parseArgs({ steps: "8,16,20,21,22,24,32,64" });
const sampler = startSampler(opts);
const server = await makeServer(opts, "door", { text: 1 });
const one = { ...opts, urls: [opts.urls[0]] };
const steps = [];
let limit = null;

for (const n of opts.stepList) {
  const who = Array.from({ length: n }, (_, i) => token(opts, `j${n}-${i}`));
  // Accounts exist and have passed the age gate before the burst.
  for (const t of who) await api(one, "POST", "/api/me/age-check", t, { dateOfBirth: "1990-01-01" }).catch(() => {});
  await sleep(2_000);
  sampler.window();
  const started = Date.now();
  const times = [];
  const errors = {};
  await Promise.all(who.map(async (t) => {
    try {
      await api(one, "POST", `/api/invites/${server.invite}/join`, t, {});
      times.push(Date.now() - started);
    } catch (error) {
      const key = /HTTP (\d+)/.exec(error.message)?.[1] ?? error.name;
      errors[key] = (errors[key] ?? 0) + 1;
    }
  }));
  await sleep(1_500);
  times.sort((a, b) => a - b);
  const step = { concurrentJoins: n, ok: times.length, errors, slowestOkMs: times.at(-1) ?? null, allSettledMs: Date.now() - started - 1_500, ...sampler.window() };
  delete step.generator;
  steps.push(step);
  printStep(step);
  if (times.length < n || step.slowestOkMs > 5_000) {
    limit = `${n} concurrent first joins on one instance: ${n - times.length} failed, slowest success ${step.slowestOkMs} ms`;
    break;
  }
}
sampler.stop();
finish(opts, "invite-join-burst", steps, limit);
process.exit(0);
