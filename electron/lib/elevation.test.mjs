import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { describe, it } from "node:test";

const require = createRequire(import.meta.url);
const {
  RETRY_AFTER_UNKNOWN_MS,
  createElevationProbe,
  parseWhoamiGroups,
} = require("./elevation.js");

const row = (name, sid) =>
  `"${name}","Well-known group","${sid}","Mandatory group, Enabled by default, Enabled group"`;
const NORMAL = [
  row("Everyone", "S-1-1-0"),
  row("BUILTIN\\Users", "S-1-5-32-545"),
  row("Mandatory Label\\Medium Mandatory Level", "S-1-16-8192"),
].join("\r\n");
const ELEVATED = [
  row("Everyone", "S-1-1-0"),
  row("BUILTIN\\Administrators", "S-1-5-32-544"),
  row("Mandatory Label\\High Mandatory Level", "S-1-16-12288"),
].join("\r\n");
// A translated label name: the SID is what is matched, never the words.
const ELEVATED_PT = row("Rótulo obrigatório\\Nível obrigatório alto", "S-1-16-12288");

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (...parts) => readFileSync(path.join(here, ...parts), "utf8");

describe("parseWhoamiGroups", () => {
  it("reads the High Mandatory Level label as elevated", () => {
    assert.equal(parseWhoamiGroups(ELEVATED), true);
    assert.equal(parseWhoamiGroups(ELEVATED_PT), true);
  });

  it("reads Medium (even for an administrator who did not elevate) as not elevated", () => {
    assert.equal(parseWhoamiGroups(NORMAL), false);
    assert.equal(
      parseWhoamiGroups(`${row("Administrators", "S-1-5-32-544")}\r\n${row("m", "S-1-16-8192")}`),
      false,
    );
  });

  it("is unknown with no mandatory label, or garbage", () => {
    assert.equal(parseWhoamiGroups(row("Everyone", "S-1-1-0")), null);
    assert.equal(parseWhoamiGroups(""), null);
    assert.equal(parseWhoamiGroups(undefined), null);
    assert.equal(parseWhoamiGroups("ERROR: Access is denied."), null);
  });
});

describe("createElevationProbe", () => {
  it("answers not elevated off Windows without spawning anything", async () => {
    let spawned = 0;
    const probe = createElevationProbe({
      platform: "darwin",
      execFile: () => {
        spawned += 1;
      },
    });
    assert.deepEqual(await probe.query(), { elevated: false });
    assert.equal(spawned, 0);
  });

  it("runs whoami once, hidden and bounded, and caches a known answer", async () => {
    const calls = [];
    const probe = createElevationProbe({
      platform: "win32",
      execFile: (file, args, options, cb) => {
        calls.push({ file, args, options });
        cb(null, ELEVATED);
      },
    });
    assert.deepEqual(await probe.query(), { elevated: true });
    assert.deepEqual(await probe.query(), { elevated: true });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].file, "whoami.exe");
    assert.deepEqual(calls[0].args, ["/groups", "/fo", "csv", "/nh"]);
    assert.equal(calls[0].options.windowsHide, true);
    assert.ok(calls[0].options.timeout > 0);
  });

  it("answers not elevated for a normal token", async () => {
    const probe = createElevationProbe({
      platform: "win32",
      execFile: (_f, _a, _o, cb) => cb(null, NORMAL),
    });
    assert.deepEqual(await probe.query(), { elevated: false });
  });

  it("treats an error, a timeout kill or a throw as unknown, never elevated", async () => {
    const timedOut = Object.assign(new Error("timed out"), { killed: true, signal: "SIGTERM" });
    for (const execFile of [
      (_f, _a, _o, cb) => cb(new Error("ENOENT"), ""),
      // A killed child can still hand back partial output: it must not count.
      (_f, _a, _o, cb) => cb(timedOut, ELEVATED),
      () => {
        throw new Error("spawn blew up");
      },
    ]) {
      const probe = createElevationProbe({ platform: "win32", execFile });
      assert.deepEqual(await probe.query(), { elevated: null });
    }
  });

  it("shares one in-flight probe between concurrent callers", async () => {
    let calls = 0;
    let finish = () => {};
    const probe = createElevationProbe({
      platform: "win32",
      execFile: (_f, _a, _o, cb) => {
        calls += 1;
        finish = () => cb(null, ELEVATED);
      },
    });
    const a = probe.query();
    const b = probe.query();
    finish();
    assert.deepEqual(await Promise.all([a, b]), [{ elevated: true }, { elevated: true }]);
    assert.equal(calls, 1);
  });

  it("asks again after an unknown, but only once the retry window passed", async () => {
    let clock = 0;
    let calls = 0;
    const probe = createElevationProbe({
      platform: "win32",
      now: () => clock,
      execFile: (_f, _a, _o, cb) => {
        calls += 1;
        cb(calls === 1 ? new Error("boom") : null, ELEVATED);
      },
    });
    assert.deepEqual(await probe.query(), { elevated: null });
    clock += RETRY_AFTER_UNKNOWN_MS - 1;
    assert.deepEqual(await probe.query(), { elevated: null });
    assert.equal(calls, 1);
    clock += 2;
    assert.deepEqual(await probe.query(), { elevated: true });
    assert.equal(calls, 2);
  });
});

describe("the elevation contract between shell and page", () => {
  const main = read("..", "main.js");
  const preload = read("..", "preload.js");
  const client = read("..", "..", "client", "src", "lib", "desktop.ts");

  it("publishes the capability on Windows only, so an old page and an old shell stay quiet", () => {
    assert.match(preload, /elevationState: process\.platform === "win32"/);
  });

  it("bridges the method over the origin-checking guard and never answers true by default", () => {
    assert.match(preload, /ipcRenderer\.invoke\("pqp:elevation-state"\)/);
    assert.match(
      main,
      /ipcGuard\.handle\("pqp:elevation-state", async \(\) => elevationProbe\.query\(\), \{\s*rejected: \{ elevated: null \},/,
    );
  });

  it("is typed on the page's side, both as a capability and as a method", () => {
    assert.match(client, /\n\s+elevationState\?: boolean;/);
    assert.match(client, /\n\s+elevationState\?\(\): Promise<\{ elevated: boolean \| null \}>;/);
  });
});
