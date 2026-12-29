import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const script = path.join(import.meta.dirname, "server-tests-needed.sh");
const made = [];
after(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/** A repo with one commit on main and the given change on top of it. */
function repo(change) {
  const dir = mkdtempSync(path.join(tmpdir(), "server-tests-needed-"));
  made.push(dir);
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir });
  const write = (file, text = "x") => {
    mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  };
  git("init", "-q");
  write("server/src/a.ts", "a server file with enough text to look like a rename");
  write("client/src/a.ts");
  git("add", "-A");
  git("commit", "-qm", "base");
  if (change) {
    change(write, dir);
    git("add", "-A");
    git("commit", "-qm", "change", "--allow-empty");
  }
  return dir;
}
const needed = (dir, event = "pull_request") =>
  execFileSync(script, [event], { cwd: dir, encoding: "utf8" }).trim();

test("a client-only pull request does not need the server suite", () => {
  const dir = repo((write) => {
    write("client/src/a.ts", "y");
    write("docs/A.md");
  });
  assert.equal(needed(dir), "false");
});

test("the same change on main still runs it", () => {
  const dir = repo((write) => write("client/src/a.ts", "y"));
  assert.equal(needed(dir, "push"), "true");
  assert.equal(needed(dir, "workflow_dispatch"), "true");
});

for (const file of [
  "server/src/b.ts",
  "packages/shared/src/b.ts",
  "tools/x/b.js",
  "pnpm-lock.yaml",
  ".github/workflows/ci.yml",
  "clients/x.ts",
  "server/client/x.ts",
]) {
  test(`one file at ${file} is enough to run it`, () => {
    const dir = repo((write) => {
      write("client/src/a.ts", "y");
      write(file);
    });
    assert.equal(needed(dir), "true");
  });
}

test("a file moved from server/ to client/ is a server change", () => {
  const dir = repo((_write, root) =>
    renameSync(path.join(root, "server/src/a.ts"), path.join(root, "client/src/moved.ts")),
  );
  assert.equal(needed(dir), "true");
});

test("no parent commit, or an empty change, runs it", () => {
  assert.equal(needed(repo()), "true");
  assert.equal(needed(repo(() => {})), "true");
});
