/**
 * What a group of endpoints has to do before Rust may answer it, and why.
 *
 * Written down before the first measurement. Changing a number here after
 * seeing a result is changing the question: say so in the commit.
 *
 * The plan does not promise people a faster app (the box runs at 3% CPU). So
 * what people feel only has to be NO WORSE, and what the server costs has to be
 * clearly BETTER, or the port is not worth its risk.
 */

/** Rust may be at most `times` what Node is, `plus` a little. */
export interface Limit {
  times: number;
  plus?: number;
  /** Bigger is better, so `times` is a floor. */
  atLeast?: boolean;
  why: string;
}

export const LIMITS = {
  p50: { times: 1.1, plus: 0.5, why: "nobody feels half a millisecond; more would be a real loss" },
  p95: { times: 1.1, plus: 0.5, why: "the same" },
  p99: { times: 1.25, plus: 1, why: "the tail moves by itself between two runs of the same server" },
  rps: { times: 0.95, atLeast: true, why: "the box must not end up carrying less; 5% is noise" },
  offP50: { times: 1, plus: 1.5, why: "with the flag off every request makes one more hop, and that is where a rollback leaves us" },
  offP99: { times: 1.25, plus: 3, why: "the same, for the tail" },
  cpu: { times: 0.75, why: "cost is the reason to move: less than a quarter saved is not worth a second backend" },
  pathCpu: { times: 1, why: "with Caddy and the rest counted, the box must not work harder" },
  queries: { times: 1, plus: 0.05, why: "the database is shared and is what fell over before; a port may not lean on it more. 0.05 is background work" },
  dbCpu: { times: 1.1, why: "the same, in time; 10% is noise" },
  connections: { times: 1, why: "the connection budget is counted by hand (DB_RUNBOOK §3)" },
  memory: { times: 1, why: "and see MEMORY_CEILING_MB" },
  /** During a fault, percentage points of requests not answered properly. */
  refused: { times: 1, plus: 5, why: "a fault hits a few more or fewer requests from run to run" },
  longestWait: { times: 1.25, plus: 1_000, why: "timeouts are whole seconds; one second either way is where the run was cut" },
  // Added AFTER the first trial run, which showed that the list had nothing
  // about it and that Rust did worse here. The only limit that is not older
  // than the numbers.
  typicalWait: { times: 1.25, plus: 100, why: "a slow database is a slow app for everybody; a tenth of a second is what one notices" },
  recovery: { times: 1, plus: 3_000, why: "Caddy looks at a server every 2 to 5 seconds, so 3 is chance" },
} satisfies Record<string, Limit>;

/** Half of what compose gives the container. */
export const MEMORY_CEILING_MB = 128;
/** A read can always be asked again, so a killed server may cost nobody an answer. */
export const WRONG_WHEN_KILLED = 0;
/** Caddy gives Rust five seconds. */
export const LONGEST_WHEN_KILLED_MS = 6_000;
/** Under load every status and body is checked too. */
export const WRONG_UNDER_LOAD = 0;

/** The machine has to be this quiet before a round, or there is no verdict. */
export const BUSY_BEFORE = 0.35;
/** Past this the generator is what is being measured. */
export const GENERATOR_BUSY = 0.8;

export const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

export interface Judged {
  node: number;
  rust: number;
  /** Rust over Node, round by round: the middle, the lowest, the highest. */
  ratio: [number, number, number];
  /** Same: the rounds do not even agree on who won. */
  verdict: "better" | "worse" | "same";
  pass: boolean;
  /** Passes or fails on the median, but not in every round. */
  shaky: boolean;
  /** False: what the clock cannot tell apart could have made it go either way. */
  measured: boolean;
}

/**
 * One number per round from each side, in the same order. `steps` is the most
 * that a number of each can be wrong by, because of what it was read from.
 */
export function judge(node: number[], rust: number[], limit: Limit, steps: [node: number, rust: number] = [0, 0]): Judged {
  const inside = (n: number, r: number) =>
    limit.atLeast ? r >= n * limit.times : r <= n * limit.times + (limit.plus ?? 0);
  const ratios = node.map((n, i) => (n === rust[i] ? 1 : rust[i]! / n));
  const [low, high] = [Math.min(...ratios), Math.max(...ratios)];
  const rounds = node.map((n, i) => inside(n, rust[i]!));
  const [n, r] = [median(node), median(rust)];
  const pass = inside(n, r);
  const seen = (value: number, step: number) => step === 0 || value >= step;
  const holds = [1, -1].every((way) => inside(Math.max(0, n + way * steps[0]), Math.max(0, r - way * steps[1])) === pass);
  const verdict = low <= 1 && high >= 1 ? "same" : high < 1 !== Boolean(limit.atLeast) ? "better" : "worse";
  return {
    node: n,
    rust: r,
    ratio: [median(ratios), low, high],
    verdict,
    pass,
    shaky: rounds.some((one) => one !== pass),
    measured: seen(n, steps[0]) && seen(r, steps[1]) && holds,
  };
}
