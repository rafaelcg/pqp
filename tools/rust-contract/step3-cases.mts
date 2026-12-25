/**
 * Step 3's contract: what Node answers today for the first five reads in
 * `docs/plans/RUST_STEP_3.md`. Run against Node alone with `step3.mts`.
 *
 * Not part of `openCases()` yet, because Rust serves none of these. A route
 * moves there (or `run.mts` learns these setups) with its Rust code.
 *
 * `status` is what `run.mts` checks. `pins` says which part of Node's body a
 * port is most likely to get wrong, so that this file means something on its
 * own; against Rust the whole answer is compared byte for byte anyway.
 */
import { devToken, type Case } from "./cases.mts";
import { mint } from "./clerk.mts";
import {
  ABOVE_DOUBLE_ID,
  BIG_ID,
  emojiId,
  PAGE_SERVER,
  SUSPENDED_SERVER,
} from "./step3-world.mts";
import { DARK_SERVER, EMPTY_SERVER, NO_SERVER, SERVER, type Person } from "./world.mts";

export type Step3Case = Case & {
  pins?: (body: any) => unknown;
  is?: unknown;
  /** Instead of `is`: what this query's one column holds, on the same database. */
  asDatabase?: string;
};

const as = (who: Person) => ({ authorization: `Bearer ${devToken(who)}` });

export const FUN = "GET /api/fun/config";
export const ONBOARDING = "GET /api/onboarding/config";
export const VOICE = "GET /api/voice/config";
export const EMOJI = "GET /api/servers/:serverId/emoji";
export const AUDIT = "GET /api/servers/:serverId/audit-log";

const fun = "/api/fun/config";
const onboarding = "/api/onboarding/config";
const voice = (query = "") => `/api/voice/config${query}`;
const forServer = (id: string) => voice(`?serverId=${id}`);
const emoji = (server: string) => `/api/servers/${server}/emoji`;
const audit = (server: string, query = "") => `/api/servers/${server}/audit-log${query}`;

function adder(cases: Step3Case[]) {
  return (route: string, name: string, path: string, status: number, rest: Partial<Step3Case> = {}) =>
    cases.push({ name: `${route}: ${name}`, route, path, status, headers: as("owner"), ...rest });
}

const funAnswer = (nudge: boolean, retroLook: boolean, pqpLook: boolean) => ({ nudge, retroLook, pqpLook });
const onboardingAnswer = (inviteMoment = false, discordImportNotice = false, hintDiet = false, hintBudget = false, redesign = false) => ({
  inviteMoment,
  discordImportNotice,
  hintDiet,
  hintBudget,
  redesign,
});
const voiceAnswer = (changed: Record<string, boolean> = {}) => ({
  audienceMode: false,
  audioSelfHeal: true,
  calmDetector: true,
  soundboard: false,
  cleanVoiceDefault: true,
  voiceGate: true,
  raisedHandSticky: true,
  messageListWindowing: true,
  ...changed,
});
const whole = (body: unknown) => body;

/** The three flag reads under one of `SETUPS`. */
function flagCases(expected: {
  fun: object;
  onboarding: object;
  global: object;
  server: object;
  dark: object;
}): Step3Case[] {
  const cases: Step3Case[] = [];
  const add = adder(cases);
  add(FUN, "the answer", fun, 200, { pins: whole, is: expected.fun });
  add(ONBOARDING, "the answer", onboarding, 200, { pins: whole, is: expected.onboarding });
  add(VOICE, "no server", voice(), 200, { pins: whole, is: expected.global });
  add(VOICE, "this server", forServer(SERVER), 200, { pins: whole, is: expected.server });
  add(VOICE, "another server", forServer(DARK_SERVER), 200, { pins: whole, is: expected.dark });
  return cases;
}

/** No row, no variable: per-server overrides only. */
function flagBase(): Step3Case[] {
  const on = voiceAnswer({ audienceMode: true, soundboard: true });
  const cases = flagCases({
    fun: funAnswer(false, true, false),
    onboarding: onboardingAnswer(),
    global: voiceAnswer(),
    server: on,
    dark: voiceAnswer(),
  });
  const add = adder(cases);
  const vc = (name: string, query: string, is: object) =>
    add(VOICE, name, voice(query), 200, { pins: whole, is });

  for (const [route, path] of [
    [FUN, fun],
    [ONBOARDING, onboarding],
    [VOICE, forServer(SERVER)],
  ] as const) {
    // Any account. Membership is not asked about.
    for (const who of ["member", "stranger", "admin"] as const) add(route, `as ${who}`, path, 200, { headers: as(who) });
    add(route, "as pending", path, 403, { headers: as("pending") });
    add(route, "as blocked", path, 403, { headers: as("blocked") });
    add(route, "no token", path, 401, { headers: {} });
    add(route, "a token that is not one", path, 401, { headers: { authorization: "Bearer nada" } });
    add(route, "a preflight", path, 204, {
      method: "OPTIONS",
      headers: { origin: "https://pqp.gg", "access-control-request-method": "GET" },
    });
    add(route, "HEAD", path, 405, { method: "HEAD" });
    add(route, "POST", path, 405, { method: "POST" });
    add(route, "a trailing slash", path.replace("config", "config/"), 404);
  }
  add(FUN, "a server it does not ask about", `${fun}?serverId=${SERVER}`, 200, { pins: whole, is: funAnswer(false, true, false) });

  vc("a server that does not exist", `?serverId=${NO_SERVER}`, voiceAnswer());
  vc("an id that is not one", "?serverId=geral", voiceAnswer());
  vc("an empty id", "?serverId=", voiceAnswer());
  // The override is looked up by the text as sent; the rows are lower case.
  vc("an id in capitals", `?serverId=${SERVER.toUpperCase()}`, voiceAnswer());
  vc("an id without hyphens", `?serverId=${SERVER.replaceAll("-", "")}`, voiceAnswer());
  vc("an id in braces", `?serverId=%7B${SERVER}%7D`, voiceAnswer());
  vc("an id with a space", `?serverId=${SERVER}%20`, voiceAnswer());
  vc("an escaped id", `?serverId=${SERVER.replaceAll("-", "%2D")}`, on);
  vc("the first of two ids", `?serverId=${SERVER}&serverId=${DARK_SERVER}`, on);
  vc("the first of two ids, which is junk", `?serverId=x&serverId=${SERVER}`, voiceAnswer());
  vc("the name in another case", `?serverid=${SERVER}`, voiceAnswer());
  vc("a broken escape", "?serverId=%zz", voiceAnswer());
  vc("a suspended server", `?serverId=${SUSPENDED_SERVER}`, voiceAnswer());
  return cases;
}

export interface Setup {
  name: string;
  env: Record<string, string>;
  /** Rows of `feature_flags`, and of `feature_flag_overrides` for a server. */
  rows: [key: string, serverId: string | null, enabled: boolean | null][];
  cases: () => Step3Case[];
}

export const SETUPS: Setup[] = [
  {
    name: "flags: overrides only",
    env: {},
    rows: [
      ["audience_mode", SERVER, true],
      ["soundboard", SERVER, true],
      // Neither flag takes a server's override.
      ["voice_gate", SERVER, false],
      ["nudge", SERVER, true],
    ],
    cases: flagBase,
  },
  {
    name: "flags: variables, spelled every way",
    env: {
      AUDIENCE_MODE: "true",
      // Only the exact word, for this kind.
      SOUNDBOARD: "TRUE",
      PQP_LOOK: " true",
      HINT_DIET: "1",
      HINT_BUDGET: "",
      NEWCOMER_INVITE_MOMENT: "false",
      NUDGE: "true",
      DISCORD_IMPORT_NOTICE: "true",
      REDESIGN: "true",
      // On unless false, 0 or off, trimmed, any case.
      VOICE_GATE: " Off ",
      VOICE_CALM_DETECTOR: "0",
      RETRO_LOOK: "FALSE",
      CLEAN_VOICE_DEFAULT: "banana",
      RAISED_HAND_STICKY: "no",
      MESSAGE_LIST_WINDOWING: "",
      VOICE_AUDIO_SELF_HEAL: "off",
    },
    rows: [],
    cases: () => {
      const all = voiceAnswer({ audienceMode: true, audioSelfHeal: false, calmDetector: false, voiceGate: false });
      return flagCases({
        fun: funAnswer(true, false, false),
        onboarding: onboardingAnswer(false, true, false, false, true),
        global: all,
        server: all,
        dark: all,
      });
    },
  },
  {
    name: "flags: rows over variables",
    env: { AUDIENCE_MODE: "false", NUDGE: "false", RETRO_LOOK: "true", VOICE_GATE: "off" },
    rows: [
      ["nudge", null, true],
      ["retro_look", null, false],
      ["audience_mode", null, true],
      ["soundboard", null, true],
      ["soundboard", SERVER, false],
      ["audience_mode", DARK_SERVER, false],
      // A row that decides nothing: the variable does.
      ["voice_gate", null, null],
    ],
    cases: () =>
      flagCases({
        fun: funAnswer(true, false, false),
        onboarding: onboardingAnswer(),
        global: voiceAnswer({ audienceMode: true, soundboard: true, voiceGate: false }),
        server: voiceAnswer({ audienceMode: true, voiceGate: false }),
        dark: voiceAnswer({ soundboard: true, voiceGate: false }),
      }),
  },
];

const names = (body: any) => body.emoji.map((one: any) => one.name);

function emojiCases(): Step3Case[] {
  const cases: Step3Case[] = [];
  const add = adder(cases);
  const limits = { limit: 50, uploadEnabled: false, maxBytes: 262144, size: 128 };
  const meta = ({ emoji: _, ...rest }: any) => rest;
  add(EMOJI, "the list", emoji(SERVER), 200, {
    pins: (body) => ({ ...meta(body), count: body.emoji.length }),
    is: { ...limits, count: 8 },
  });
  // Not written down: the order is the locale's, and differs between machines.
  add(EMOJI, "ordered by the database's collation", emoji(SERVER), 200, {
    pins: names,
    asDatabase: `SELECT name FROM server_emoji WHERE server_id = '${SERVER}' ORDER BY name`,
  });
  add(EMOJI, "no uploader", emoji(SERVER), 200, {
    pins: (body) => body.emoji.find((one: any) => one.name === "ab"),
    is: {
      id: emojiId(3),
      serverId: SERVER,
      name: "ab",
      url: `/api/emoji/${emojiId(3)}?v=VERSION`,
      createdBy: null,
      createdByName: null,
      createdAt: "2026-12-01T10:00:00.123Z",
    },
  });
  for (const who of ["admin", "manager", "banner", "stacked", "member"] as const) {
    add(EMOJI, `as ${who}`, emoji(SERVER), 200, { headers: as(who) });
  }
  add(EMOJI, "as stranger", emoji(SERVER), 404, { headers: as("stranger") });
  add(EMOJI, "as pending", emoji(SERVER), 403, { headers: as("pending") });
  add(EMOJI, "as blocked", emoji(SERVER), 403, { headers: as("blocked") });
  add(EMOJI, "nothing in the list", emoji(EMPTY_SERVER), 200, { pins: whole, is: { emoji: [], ...limits } });
  add(EMOJI, "nobody can VIEW", emoji(DARK_SERVER), 200, { headers: as("member") });
  add(EMOJI, "a suspended server", emoji(SUSPENDED_SERVER), 200, { headers: as("member"), pins: names, is: ["suspenso"] });
  add(EMOJI, "more than the limit", emoji(PAGE_SERVER), 200, { pins: (body) => body.emoji.length, is: 60 });
  add(EMOJI, "timed out", emoji(PAGE_SERVER), 200, { headers: as("manager") });
  add(EMOJI, "a server that does not exist", emoji(NO_SERVER), 404);
  add(EMOJI, "an id that is not one", emoji("geral"), 404);
  add(EMOJI, "an id in capitals", emoji(SERVER.toUpperCase()), 200, { pins: (body) => body.emoji[0].serverId, is: SERVER });
  add(EMOJI, "an escaped id", emoji(SERVER.replaceAll("-", "%2D")), 200);
  add(EMOJI, "a broken escape", emoji("100%25%"), 400);
  add(EMOJI, "no token", emoji(SERVER), 401, { headers: {} });
  add(EMOJI, "a preflight", emoji(SERVER), 204, {
    method: "OPTIONS",
    headers: { origin: "https://pqp.gg", "access-control-request-method": "GET" },
  });
  return cases;
}

SETUPS.push(
  { name: "emoji", env: {}, rows: [], cases: emojiCases },
  {
    name: "emoji: storage configured",
    // Nothing is sent there: the list only says whether it is set up.
    env: {
      S3_ENDPOINT: "http://127.0.0.1:9",
      S3_BUCKET: "contract",
      S3_ACCESS_KEY_ID: "contract",
      S3_SECRET_ACCESS_KEY: "contract",
    },
    rows: [],
    cases: () => {
      const cases: Step3Case[] = [];
      adder(cases)(EMOJI, "uploads are on", emoji(EMPTY_SERVER), 200, {
        pins: (body) => body.uploadEnabled,
        is: true,
      });
      return cases;
    },
  },
);

const entryIds = (body: any) => body.entries.map((one: any) => one.id);
/** How many, the first and last id, and whether there are more. */
const page = (body: any) => [body.entries.length, body.entries[0]?.id ?? null, body.entries.at(-1)?.id ?? null, body.hasMore];
const entry = (id: string) => (body: any) => body.entries.find((one: any) => one.id === id);

function auditCases(): Step3Case[] {
  const cases: Step3Case[] = [];
  const add = adder(cases);
  const paged = (name: string, query: string, is: unknown[], server = SERVER) =>
    add(AUDIT, name, audit(server, query), 200, { pins: page, is });

  // 118 entries, newest first by id: the two big ones, then 1116 down to 1001.
  paged("the first page", "", [50, BIG_ID, "1069", true]);
  paged("the next page", "?before=1069", [50, "1068", "1019", true]);
  paged("the last page", "?before=1019", [18, "1018", "1001", false]);
  paged("past the end", "?before=1001", [0, null, null, false]);
  paged("a page that ends on the last one", "?before=1051&limit=50", [50, "1050", "1001", false]);
  paged("one short of that", "?before=1052&limit=50", [50, "1051", "1002", true]);
  paged("the largest page", "?limit=100", [100, BIG_ID, "1019", true]);
  paged("more than the largest", "?limit=101", [100, BIG_ID, "1019", true]);
  paged("a limit past every integer", "?limit=1e300", [100, BIG_ID, "1019", true]);
  paged("a limit of one", "?limit=1", [1, BIG_ID, BIG_ID, true]);
  // Read with JavaScript's Number(), then floored.
  paged("a limit with a fraction", "?limit=1.9", [1, BIG_ID, BIG_ID, true]);
  paged("a limit under one", "?limit=0.5", [0, null, null, true]);
  paged("a limit in hex", "?limit=0x10", [16, BIG_ID, "1103", true]);
  paged("a limit with an exponent", "?limit=1e1", [10, BIG_ID, "1109", true]);
  paged("a limit with spaces", "?limit=%205%20", [5, BIG_ID, "1114", true]);
  for (const junk of ["0", "-1", "abc", "", "Infinity", "NaN", "5abc", "1_0"]) {
    paged(`a limit of ${JSON.stringify(junk)}`, `?limit=${junk}`, [50, BIG_ID, "1069", true]);
  }
  paged("the first of two limits", "?limit=2&limit=9", [2, BIG_ID, ABOVE_DOUBLE_ID, true]);
  paged("exactly one page", "", [50, "2050", "2001", false], PAGE_SERVER);
  paged("one more than the page holds", "?limit=49", [49, "2050", "2002", true], PAGE_SERVER);

  paged("before the biggest id", `?before=${BIG_ID}&limit=2`, [2, ABOVE_DOUBLE_ID, "1116", true]);
  paged("before an id a double cannot hold", `?before=${ABOVE_DOUBLE_ID}&limit=1`, [1, "1116", "1116", true]);
  paged("before the largest bigint", "?before=9223372036854775807&limit=1", [1, BIG_ID, BIG_ID, true]);
  paged("before a negative id", "?before=-1", [0, null, null, false]);
  paged("an empty cursor", "?before=", [50, BIG_ID, "1069", true]);
  paged("a cursor with a space", "?before=%201002", [1, "1001", "1001", false]);
  // Postgres refuses these as a bigint, and Node does not catch it.
  for (const bad of ["abc", "1.5", "1e3", "9223372036854775808"]) {
    add(AUDIT, `a cursor of ${bad}`, audit(SERVER, `?before=${bad}`), 500);
  }

  add(AUDIT, "by action", audit(SERVER, "?action=member.ban"), 200, { pins: entryIds, is: ["1080", "1040"] });
  paged("an action nobody has used", "?action=server.data_export", [0, null, null, false]);
  paged("an action that is not one is ignored", "?action=something.retired", [50, BIG_ID, "1069", true]);
  paged("an empty action", "?action=", [50, BIG_ID, "1069", true]);
  paged("an action in capitals is ignored", "?action=MEMBER.BAN", [50, BIG_ID, "1069", true]);
  add(AUDIT, "by actor", audit(SERVER, "?actorId=ADMIN&limit=3"), 200, {
    pins: (body) => [entryIds(body), body.hasMore],
    is: [[BIG_ID, ABOVE_DOUBLE_ID, "1110"], true],
  });
  add(AUDIT, "by actor, action and cursor", audit(SERVER, "?actorId=ADMIN&action=member.kick&before=1030"), 200, {
    pins: entryIds,
    is: ["1020", "1010"],
  });
  paged("by an actor who did nothing", `?actorId=${NO_SERVER}`, [0, null, null, false]);
  paged("by an empty actor", "?actorId=", [50, BIG_ID, "1069", true]);
  add(AUDIT, "by an actor that is not an id", audit(SERVER, "?actorId=eu"), 500);
  add(AUDIT, "a junk cursor, as a stranger", audit(SERVER, "?before=abc"), 404, { headers: as("stranger") });
  add(AUDIT, "a junk cursor, as a member", audit(SERVER, "?before=abc"), 403, { headers: as("member") });

  add(AUDIT, "numbers and keys inside changes", audit(SERVER, "?before=1112&limit=1"), 200, {
    pins: (body) => JSON.stringify(body.entries[0].changes),
    is: '[{"key":"big","new":1.5,"old":9007199254740992},{"key":"nums","new":null,"old":1},' +
      '{"key":"order","new":0,"old":0.1},{"key":"keys","new":{"2":4,"10":3,"Z":6,"a":2,"bb":1,"é":5}}]',
  });
  add(AUDIT, "changes that are empty, and an empty reason", audit(SERVER, "?before=1113&limit=1"), 200, {
    pins: (body) => [body.entries[0].changes, body.entries[0].reason, body.entries[0].targetType, body.entries[0].targetId],
    is: [[], "", null, null],
  });
  add(AUDIT, "changes that are not a list", audit(SERVER, "?before=1114&limit=1"), 200, {
    pins: (body) => body.entries[0].changes,
    is: { not: "a list" },
  });
  add(AUDIT, "awkward text", audit(SERVER, "?before=1115&limit=1"), 200, {
    pins: (body) => [body.entries[0].reason, body.entries[0].createdAt],
    is: [`</script>"'\\ \u2028\t\u0001 👩‍🚀`, "2026-12-01T10:00:00.123Z"],
  });
  add(AUDIT, "an action this version does not know", audit(SERVER, "?before=1116&limit=1"), 200, {
    pins: (body) => [body.entries[0].action, body.entries[0].createdAt],
    is: ["something.retired", "2026-12-01T10:00:00.999Z"],
  });
  add(AUDIT, "an actor who is gone", audit(SERVER, `?before=${ABOVE_DOUBLE_ID}&limit=1`), 200, {
    pins: (body) => [body.entries[0].actorId, body.entries[0].actorName],
    is: [null, null],
  });
  add(AUDIT, "the account's name, not the nickname", audit(SERVER, "?limit=1"), 200, {
    pins: (body) => body.entries[0].actorName,
    is: "Conta admin",
  });
  add(AUDIT, "keys in order", audit(SERVER, "?limit=1"), 200, {
    pins: (body) => Object.keys(entry(BIG_ID)(body)),
    is: ["id", "actorId", "actorName", "action", "targetType", "targetId", "reason", "changes", "createdAt"],
  });

  for (const who of ["owner", "admin", "manager", "stacked"] as const) {
    add(AUDIT, `as ${who}`, audit(SERVER), 200, { headers: as(who) });
  }
  for (const who of ["banner", "member", "pending", "blocked"] as const) {
    add(AUDIT, `as ${who}`, audit(SERVER), 403, { headers: as(who) });
  }
  add(AUDIT, "as stranger", audit(SERVER), 404, { headers: as("stranger") });
  paged("nothing in the list", "", [0, null, null, false], EMPTY_SERVER);
  add(AUDIT, "nobody can VIEW, as manager", audit(DARK_SERVER), 403, { headers: as("manager") });
  add(AUDIT, "nobody can VIEW, as owner", audit(DARK_SERVER), 200);
  add(AUDIT, "a suspended server", audit(SUSPENDED_SERVER), 200, { headers: as("manager") });
  add(AUDIT, "timed out, and still reading", audit(PAGE_SERVER), 200, { headers: as("manager") });
  add(AUDIT, "a server that does not exist", audit(NO_SERVER), 404);
  add(AUDIT, "an id that is not one", audit("geral"), 404);
  add(AUDIT, "an id in capitals", audit(SERVER.toUpperCase()), 200);
  add(AUDIT, "an escaped id", audit(SERVER.replaceAll("-", "%2D")), 200);
  add(AUDIT, "a broken escape", audit("100%25%"), 400);
  add(AUDIT, "no token", audit(SERVER), 401, { headers: {} });
  add(AUDIT, "a preflight", audit(SERVER), 204, {
    method: "OPTIONS",
    headers: { origin: "https://pqp.gg", "access-control-request-method": "GET" },
  });
  return cases;
}

SETUPS.push({ name: "audit log", env: {}, rows: [], cases: auditCases });

/** Real signed tokens, bypass off. `user` is a member of SERVER with MANAGE_SERVER. */
export function strictStep3Cases(user: string): Step3Case[] {
  const cases: Step3Case[] = [];
  const add = adder(cases);
  const now = Math.floor(Date.now() / 1000);
  for (const [route, path] of [
    [FUN, fun],
    [ONBOARDING, onboarding],
    [VOICE, forServer(SERVER)],
    [EMOJI, emoji(SERVER)],
    [AUDIT, audit(SERVER)],
  ] as const) {
    const token = (name: string, status: number, claims: Record<string, unknown>) =>
      add(route, `signed token, ${name}`, path, status, {
        headers: { authorization: `Bearer ${mint({ sub: user, ...claims })}` },
      });
    token("valid", 200, {});
    token("expired", 401, { exp: now - 600 });
    add(route, "signed by another key", path, 401, {
      headers: { authorization: `Bearer ${mint({ sub: user }, { key: "theirs" })}` },
    });
    add(route, "the dev token with the bypass off", path, 401);
  }
  return cases;
}

/**
 * Somebody is demoted, kicked or banned through Node, and the next read says so.
 * The server is `buildChanging` plus `fillChanging`. `answers` carries over from
 * step to step; whoever is not named gets 200.
 */
export function changeSteps(ids: Record<Person, string>, server: string, managerCargo: string) {
  const here = `/api/servers/${server}`;
  const asks: [Person, "audit-log" | "emoji"][] = [
    ["owner", "audit-log"],
    ["admin", "audit-log"],
    ["admin", "emoji"],
    ["manager", "audit-log"],
    ["member", "audit-log"],
    ["member", "emoji"],
    ["banner", "emoji"],
    ["stacked", "audit-log"],
  ];
  type Write = [who: Person, method: string, path: string, body?: unknown];
  const steps: { after: string; write?: Write; answers: Record<string, number> }[] = [
    { after: "before", answers: { "member audit-log": 403, "stacked audit-log": 403 } },
    {
      after: "an admin is demoted",
      write: ["owner", "PATCH", `${here}/members/${ids.admin}`, { role: "member" }],
      answers: { "admin audit-log": 403 },
    },
    {
      after: "a cargo is taken away",
      write: ["owner", "DELETE", `${here}/members/${ids.manager}/roles/${managerCargo}`],
      answers: { "manager audit-log": 403 },
    },
    {
      after: "a member is kicked",
      write: ["owner", "DELETE", `${here}/members/${ids.member}`, { ban: false }],
      answers: { "member audit-log": 404, "member emoji": 404 },
    },
    {
      after: "a member is banned",
      write: ["owner", "POST", `${here}/bans`, { userId: ids.banner }],
      answers: { "banner emoji": 404 },
    },
    {
      after: "the server has another owner",
      write: ["owner", "PATCH", here, { ownerId: ids.stacked }],
      answers: { "stacked audit-log": 200 },
    },
    {
      after: "who owned it is demoted",
      write: ["stacked", "PATCH", `${here}/members/${ids.owner}`, { role: "member" }],
      answers: { "owner audit-log": 403 },
    },
    {
      after: "the server is deleted",
      write: ["stacked", "DELETE", here],
      answers: Object.fromEntries(asks.map(([who, list]) => [`${who} ${list}`, 404])),
    },
  ];
  return { asks, steps };
}

/**
 * Bugs a port could plausibly have, in `mutants.mts`'s shape without `from` and
 * `to`: the Rust they would edit is not written. `file` is where it is expected
 * to live, `phase` the setup (or `changed`, `strict`) that has to go red, and
 * `caughtBy` part of the name of a case that should. None is proven caught yet.
 */
export interface Planned {
  route: string;
  what: string;
  phase: string;
  file: string;
  caughtBy: string;
}

const SERVER_SRC = "apps/pqp-server/src";
const FLAGS = "crates/pqp-platform/src/flags.rs";
const CONFIG = `${SERVER_SRC}/config_reads.rs`;
const READS = `${SERVER_SRC}/server_reads.rs`;
const MEMBERSHIP = `${SERVER_SRC}/membership.rs`;

const plan = (route: string) => (what: string, phase: string, file: string, caughtBy: string): Planned => ({
  route,
  what,
  phase,
  file,
  caughtBy: `${route}: ${caughtBy}`,
});
const [f, o, v, e, a] = [FUN, ONBOARDING, VOICE, EMOJI, AUDIT].map(plan) as ReturnType<typeof plan>[];

export const PLANTED: Planned[] = [
  f!("a flag with no row and no variable is off, whatever its default", "flags: overrides only", FLAGS, "the answer"),
  f!("only the word true is read from a variable, so RETRO_LOOK=FALSE is not heard", "flags: variables", FLAGS, "the answer"),
  f!("a server's override counts for a flag that takes none", "flags: overrides only", FLAGS, "a server it does not ask about"),
  f!("a row that decides nothing, or a global row, loses to the variable", "flags: rows over variables", FLAGS, "the answer"),

  o!("variables are trimmed and lowered for every flag, so HINT_DIET-style words widen", "flags: variables", FLAGS, "the answer"),
  o!("two JSON keys in another order", "flags: overrides only", CONFIG, "the answer"),
  o!("an account that has not confirmed its age is answered, there being no list to guard", "flags: overrides only", CONFIG, "as pending"),
  o!("HEAD is answered like GET", "flags: overrides only", `${SERVER_SRC}/routes.rs`, "HEAD"),

  v!("the id is parsed as a UUID, so capitals find the override", "flags: overrides only", CONFIG, "an id in capitals"),
  v!("braces and a bare 32 digits are taken for an id", "flags: overrides only", CONFIG, "an id without hyphens"),
  v!("the last of two ids wins", "flags: overrides only", CONFIG, "the first of two ids"),
  v!("an id that is not one is refused", "flags: overrides only", CONFIG, "an id that is not one"),
  v!("a server's override is ignored", "flags: overrides only", FLAGS, "this server"),

  e!("names are ordered by bytes", "emoji", READS, "ordered by the database's collation"),
  e!("an inner join drops emoji whose uploader is gone", "emoji", READS, "no uploader"),
  e!("the list is cut at the limit", "emoji", READS, "more than the limit"),
  e!("an outsider gets an empty list", "emoji", MEMBERSHIP, "as stranger"),
  e!("uploads are reported on without storage configured", "emoji", READS, "the list"),
  e!("a membership is remembered and never dropped", "changed", MEMBERSHIP, "a member is kicked"),

  a!("the id is written as a number and rounded", "audit log", READS, "the first page"),
  a!("an action outside the known list fails the whole page", "audit log", READS, "an action this version does not know"),
  a!("changes go through as jsonb text, not as JavaScript would print them", "audit log", READS, "numbers and keys inside changes"),
  a!("ordered by time instead of id", "audit log", READS, "the first page"),
  a!("hasMore is true when the page is exactly full", "audit log", READS, "exactly one page"),
  a!("the limit is parsed as an integer, so 0x10, 1e1 and 1.9 mean the default", "audit log", READS, "a limit in hex"),
  a!("the limit is clamped to at least one", "audit log", READS, "a limit under one"),
  a!("a bad cursor is ignored or refused with 400 instead of Node's 500", "audit log", READS, "a cursor of abc"),
  a!("the server's nickname is given for the actor", "audit log", READS, "the account's name"),
  a!("any member may read it", "audit log", MEMBERSHIP, "as member"),
  a!("a timeout takes the permission away from a read", "audit log", MEMBERSHIP, "timed out"),
];
