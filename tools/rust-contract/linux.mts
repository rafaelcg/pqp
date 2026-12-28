/**
 * `eval.mts` on Linux, in a container, from a computer that has Docker.
 *
 *   node tools/rust-contract/linux.mts settings
 *
 * Takes what `eval.mts` takes. It builds the image from the files git knows
 * about here (two CPUs; cached after the first time), runs the eval in it with
 * no network, and removes the container. All it does outside is write down how
 * busy this computer is, which the container cannot see. The image,
 * `pqp-eval-linux`, stays: `docker rmi pqp-eval-linux` removes it.
 *
 *   --build-only   build the image and stop
 *   --smoke        passed on; the container gets two CPUs
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const IMAGE = "pqp-eval-linux";
const NAME = `pqp-eval-linux-${process.pid}`;
const git = (...args: string[]) => execFileSync("git", args, { cwd: REPO, encoding: "utf8", maxBuffer: 1 << 26 });
const args = process.argv.slice(2);
const buildOnly = args.includes("--build-only");

// What the build needs and nothing else; ignored files (`.env`) never go in.
const files = git("ls-files", "-z", "--cached", "--others", "--exclude-standard", "--",
  "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "tsconfig*.json",
  "server", "packages/shared", "client/package.json", "electron/package.json",
  "rust", "tools/rust-contract", "tools/api-host");
const context = mkdtempSync(join(tmpdir(), "pqp-eval-linux-context-"));
for (const file of files.split("\0").filter(Boolean)) cpSync(join(REPO, file), join(context, file));
const previous = spawnSync("docker", ["images", "-q", "--no-trunc", IMAGE], { encoding: "utf8" }).stdout.trim();
// The old builder, because only it can be held to two CPUs. A directory, not
// a tar on stdin: Docker 20.10 misreads the Dockerfile in one.
const built = spawnSync("docker", ["build", "--cpuset-cpus", "0,1", "--force-rm",
  "-t", IMAGE, "-f", join(context, "tools/rust-contract/linux.Dockerfile"), context], {
  stdio: "inherit",
  env: { ...process.env, DOCKER_BUILDKIT: "0" },
});
rmSync(context, { recursive: true, force: true });
if (built.status !== 0) process.exit(2);
// The image of the last build, when this one replaced it: a few hundred MB.
if (previous && previous !== spawnSync("docker", ["images", "-q", "--no-trunc", IMAGE], { encoding: "utf8" }).stdout.trim()) {
  spawnSync("docker", ["rmi", previous], { stdio: "ignore" });
}
if (buildOnly) process.exit(0);

const dir = mkdtempSync(join(tmpdir(), "pqp-eval-linux-"));
chmodSync(dir, 0o755);
const meter = join(dir, "meter");
mkdirSync(meter, { mode: 0o755 });
let n = 0;
/** The same sum `meter.mts` makes on a Mac, for it to read in there. */
function write(): void {
  let [idle, total] = [0, 0];
  for (const { times } of cpus()) {
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.irq + times.idle;
  }
  writeFileSync(join(meter, "next"), JSON.stringify({ n: (n += 1), busy: total - idle, total, cores: cpus().length }));
  renameSync(join(meter, "next"), join(meter, "cpu"));
}
write();
const writing = setInterval(write, 250);

const run = ["run", "--rm", "--name", NAME, "--init", "--network", "none", "--shm-size", "1g",
  // The database's files, in memory: the Docker disk is not what is measured.
  "--tmpfs", "/tmp:exec,size=1g",
  "-v", `${meter}:/host:ro`, "-e", "PQP_HOST_METER=/host/cpu",
  "-e", `PQP_EVAL_SHA=${git("rev-parse", "--short=9", "HEAD").trim()}`,
  "-e", `PQP_EVAL_DIRTY=${git("status", "--porcelain", "--", "server", "rust", "packages", "tools").trim()}`,
  "-e", `PQP_EVAL_HOST=${cpus()[0]!.model}, ${cpus().length} cores`];
if (args.includes("--smoke")) run.push("--cpuset-cpus", "0,1");
const out = args.indexOf("--out");
if (out >= 0 && args[out + 1]) {
  const file = resolve(args[out + 1]!);
  // The container's user is not this one.
  const results = join(dir, "out");
  mkdirSync(results);
  chmodSync(results, 0o777);
  run.push("-v", `${results}:/out`);
  args[out + 1] = `/out/${basename(file)}`;
  process.on("exit", () => {
    try {
      execFileSync("cp", [join(results, basename(file)), file], { stdio: "ignore" });
    } catch {
      console.error(`no ${basename(file)} was written`);
    }
    rmSync(dir, { recursive: true, force: true });
  });
} else {
  process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
}

const eval_ = spawn("docker", [...run, IMAGE, ...args], { stdio: "inherit" });
const stop = () => spawnSync("docker", ["rm", "-f", NAME], { stdio: "ignore" });
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
eval_.on("exit", (code) => {
  clearInterval(writing);
  process.exitCode = code ?? 2;
});
