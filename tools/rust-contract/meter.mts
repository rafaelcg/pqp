/**
 * What `eval.mts` reads from the operating system: CPU time and memory by
 * process, and how busy the machine is with other people's work. macOS and
 * Linux; anywhere else it refuses.
 *
 * Linux reads /proc: `ps time=` there counts whole seconds, which would turn
 * every CPU cost into noise without saying so. /proc counts in hundredths of a
 * second, as macOS `ps` does.
 *
 * In a container, /proc/stat is the virtual machine's and cannot see work on
 * the computer around it. `linux.mts` writes that computer's CPU times to the
 * file `PQP_HOST_METER` names, and both are held to the same limit.
 */
import { execFile, execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { cpus } from "node:os";
import { promisify } from "node:util";

if (process.platform !== "darwin" && process.platform !== "linux") {
  throw new Error(`NOT MEASURED: no CPU or memory reading for ${process.platform}`);
}

const run = promisify(execFile);
export interface Used {
  parent: number;
  cpu: number;
  rss: number;
}

const ticks = process.platform === "linux" ? Number(execFileSync("getconf", ["CLK_TCK"], { encoding: "utf8" })) : 0;

function fromProc(): Map<number, Used> {
  const out = new Map<number, Used>();
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = readFileSync(`/proc/${name}/stat`, "utf8");
      // The program's name is in brackets and may hold spaces.
      const field = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      const rss = /^VmRSS:\s+(\d+) kB/m.exec(readFileSync(`/proc/${name}/status`, "utf8"));
      out.set(Number(name), {
        parent: Number(field[1]),
        cpu: (Number(field[11]) + Number(field[12])) / ticks,
        rss: rss ? Number(rss[1]) / 1024 : 0,
      });
    } catch {
      // Gone between the listing and the reading.
    }
  }
  return out;
}

/** CPU seconds and MB, by process. */
export async function usage(): Promise<Map<number, Used>> {
  if (process.platform === "linux") return fromProc();
  const { stdout } = await run("ps", ["-Ao", "pid=,ppid=,time=,rss="], { maxBuffer: 1 << 24 });
  const out = new Map<number, Used>();
  for (const line of stdout.trim().split("\n")) {
    const [pid, parent, time, rss] = line.trim().split(/\s+/);
    const cpu = time!.split(/[:-]/).reduce((sum, part) => sum * 60 + Number(part), 0);
    out.set(Number(pid), { parent: Number(parent), cpu, rss: Number(rss) / 1024 });
  }
  return out;
}

export const cores = cpus().length;

interface Times {
  busy: number;
  total: number;
}
function machine(): Times {
  if (process.platform === "linux") {
    // user nice system idle iowait irq softirq steal. Node's `cpus()` leaves
    // out softirq, where loopback traffic is paid for, and steal.
    const line = readFileSync("/proc/stat", "utf8").split("\n")[0]!.trim().split(/\s+/).slice(1, 9).map(Number);
    const total = line.reduce((sum, one) => sum + one, 0);
    return { busy: total - line[3]! - line[4]!, total };
  }
  let [idle, total] = [0, 0];
  for (const { times } of cpus()) {
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.irq + times.idle;
  }
  return { busy: total - idle, total };
}

const hostFile = process.env.PQP_HOST_METER;
/** True when work outside this virtual machine would go unseen. */
export const hostUnseen = !hostFile && existsSync("/.dockerenv");

interface Host extends Times {
  n: number;
  cores: number;
}
const host = (): Host | null => {
  if (!hostFile) return null;
  try {
    return JSON.parse(readFileSync(hostFile, "utf8")) as Host;
  } catch {
    return null;
  }
};

export const clock = () => ({ vm: machine(), host: host() });

const share = (from: Times, to: Times) => (to.busy - from.busy) / (to.total - from.total);

/**
 * The share of the machine that went to other people's work since `before`,
 * `ours` being the share this eval used itself. With a computer around the
 * virtual one, the worse of the two. Null: it could not be measured.
 */
export function busySince(before: ReturnType<typeof clock>, ours = 0): number | null {
  const now = clock();
  const inside = share(before.vm, now.vm);
  const others = Math.max(0, inside - ours);
  if (!hostFile) return others;
  if (!before.host || !now.host || now.host.n <= before.host.n) return null;
  // What the computer did beyond what this virtual machine did.
  const around = share(before.host, now.host) - (inside * cores) / now.host.cores;
  return Math.max(others, around);
}
