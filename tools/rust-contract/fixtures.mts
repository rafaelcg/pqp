/**
 * Rules that live in TypeScript and are re-spelled in Rust, written down as
 * data by the TypeScript side.
 *
 *   node tools/rust-contract/fixtures.mts          write rust/fixtures/*.json
 *   node tools/rust-contract/fixtures.mts --check  fail if they are out of date
 *
 * Needs `pnpm --filter @pqp/shared build` first. The vectors come from a fixed
 * seed, so the file only changes when the rule does.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const { computePermissions, Permission, PERMISSION_ALL, PERMISSION_TIMEOUT_KEEP } =
  await import(join(REPO, "packages/shared/dist/index.js"));

/** mulberry32: small, seeded, the same on every machine. */
function random(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Overwrite {
  allow: bigint;
  deny: bigint;
}
interface Input {
  isOwner: boolean;
  everyonePermissions: bigint;
  rolePermissions: bigint[];
  everyoneOverwrite: Overwrite | null;
  roleOverwrites: Overwrite[];
  memberOverwrite: Overwrite | null;
  timedOut: boolean;
}

const plain: Input = {
  isOwner: false,
  everyonePermissions: Permission.VIEW_CHANNEL,
  rolePermissions: [],
  everyoneOverwrite: null,
  roleOverwrites: [],
  memberOverwrite: null,
  timedOut: false,
};
const VIEW = Permission.VIEW_CHANNEL as bigint;
const SEND = Permission.SEND_MESSAGES as bigint;

const named: [string, Input][] = [
  ["owner with nothing at all", { ...plain, isOwner: true, everyonePermissions: 0n }],
  ["owner who is timed out", { ...plain, isOwner: true, timedOut: true }],
  ["administrator through a cargo", { ...plain, rolePermissions: [Permission.ADMINISTRATOR] }],
  [
    "administrator denied everything on the channel",
    {
      ...plain,
      rolePermissions: [Permission.ADMINISTRATOR],
      memberOverwrite: { allow: 0n, deny: PERMISSION_ALL },
    },
  ],
  [
    "MANAGE_SERVER without VIEW is nothing",
    { ...plain, everyonePermissions: 0n, rolePermissions: [Permission.MANAGE_SERVER] },
  ],
  [
    "one cargo allows what another denies",
    {
      ...plain,
      roleOverwrites: [
        { allow: 0n, deny: SEND },
        { allow: SEND, deny: 0n },
      ],
    },
  ],
  [
    "the member overwrite has the last word",
    {
      ...plain,
      roleOverwrites: [{ allow: SEND, deny: 0n }],
      memberOverwrite: { allow: 0n, deny: SEND },
    },
  ],
  [
    "a channel hidden from everyone and given back to a cargo",
    {
      ...plain,
      everyoneOverwrite: { allow: 0n, deny: VIEW },
      roleOverwrites: [{ allow: VIEW, deny: 0n }],
    },
  ],
  [
    "a timeout leaves reading",
    { ...plain, everyonePermissions: PERMISSION_ALL & ~Permission.ADMINISTRATOR, timedOut: true },
  ],
];

const next = random(20261224);
const mask = (density: number): bigint => {
  let value = 0n;
  for (let bit = 0n; bit < 30n; bit++) {
    // Administrator is rarer than the rest: it short-circuits every later step.
    const odds = bit === 3n ? density / 12 : density;
    if (next() < odds) value |= 1n << bit;
  }
  return value;
};
const overwrite = (): Overwrite => ({ allow: mask(0.15), deny: mask(0.2) });
const some = <T,>(max: number, make: () => T): T[] =>
  Array.from({ length: Math.floor(next() * (max + 1)) }, make);
for (let i = 0; i < 300; i += 1) {
  named.push([
    `random ${i}`,
    {
      isOwner: next() < 0.03,
      everyonePermissions: mask(0.4) | (next() < 0.8 ? VIEW : 0n),
      rolePermissions: some(3, () => mask(0.2)),
      everyoneOverwrite: next() < 0.5 ? overwrite() : null,
      roleOverwrites: some(3, overwrite),
      memberOverwrite: next() < 0.4 ? overwrite() : null,
      timedOut: next() < 0.15,
    },
  ]);
}

const pair = (one: Overwrite | null) =>
  one && { allow: one.allow.toString(), deny: one.deny.toString() };
const permissions = {
  source: "packages/shared/src/permissions.ts",
  regenerate: "node tools/rust-contract/fixtures.mts",
  bits: Object.fromEntries(
    Object.entries(Permission as Record<string, bigint>).map(([k, v]) => [k, v.toString()]),
  ),
  all: PERMISSION_ALL.toString(),
  timeoutKeep: PERMISSION_TIMEOUT_KEEP.toString(),
  vectors: named.map(([name, input]) => ({
    name,
    isOwner: input.isOwner,
    everyone: input.everyonePermissions.toString(),
    roles: input.rolePermissions.map(String),
    everyoneOverwrite: pair(input.everyoneOverwrite),
    roleOverwrites: input.roleOverwrites.map(pair),
    memberOverwrite: pair(input.memberOverwrite),
    timedOut: input.timedOut,
    expected: computePermissions(input).toString(),
  })),
};

const file = join(REPO, "rust/fixtures/permissions.json");
const text = `${JSON.stringify(permissions, null, 1)}\n`;
if (process.argv.includes("--check")) {
  let current = "";
  try {
    current = readFileSync(file, "utf8");
  } catch {
    // Missing reads as out of date below.
  }
  if (current !== text) {
    console.error(
      "rust/fixtures/permissions.json is out of date: permissions.ts changed.\n" +
        "Run `node tools/rust-contract/fixtures.mts`, then `cargo test -p pqp-protocol` " +
        "and change rust/crates/pqp-protocol/src/permissions.rs until it passes.",
    );
    process.exit(1);
  }
  console.log("rust/fixtures is up to date");
} else {
  writeFileSync(file, text);
  console.log(`wrote ${file} (${permissions.vectors.length} vectors)`);
}
