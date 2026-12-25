/**
 * Every request both sides must answer alike.
 *
 * `status` is what the answer HAS to be. Without it two servers that are both
 * broken would agree with each other.
 */
import { mint } from "./clerk.mts";
import { DARK_SERVER, EMPTY_SERVER, NO_SERVER, ORPHAN_SERVER, SERVER, type Person } from "./world.mts";

export interface Case {
  name: string;
  /** The ported route this is evidence for, as `pqp-server routes` prints it. */
  route?: string;
  method?: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
  status: number;
  /**
   * Sent this many times; only the last answer is compared. Each side has its
   * own bucket, filling again since its own first request, so `Retry-After` is
   * held against that side's clock and not against the other side.
   */
  times?: number;
  /** Headers this case may differ in, with the reason beside it. */
  ignoreHeaders?: string[];
}

export const devToken = (who: Person) => `dev-local-token:${who}`;
const as = (who: Person) => ({ authorization: `Bearer ${devToken(who)}` });

const roles = (server: string) => `/api/servers/${server}/roles`;
const invites = (server: string) => `/api/servers/${server}/invites`;
const bans = (server: string) => `/api/servers/${server}/bans`;
const ROLES = "GET /api/servers/:serverId/roles";
const INVITES = "GET /api/servers/:serverId/invites";
const BANS = "GET /api/servers/:serverId/bans";

/** The dev bypass on, no CORS list: how a laptop runs. */
export function openCases(): Case[] {
  const cases: Case[] = [];
  const who = (
    route: string,
    path: (server: string) => string,
    expected: Partial<Record<Person, number>>,
  ) => {
    for (const [person, status] of Object.entries(expected) as [Person, number][]) {
      const name = `${route} as ${person}`;
      cases.push({ name, route, path: path(SERVER), headers: as(person), status });
    }
  };
  const gate = { stranger: 404, pending: 403, blocked: 403 };
  who(ROLES, roles, { owner: 200, admin: 200, member: 200, ...gate });
  who(INVITES, invites, {
    owner: 200,
    admin: 200,
    manager: 200,
    stacked: 200,
    banner: 403,
    member: 403,
    ...gate,
  });
  who(BANS, bans, {
    owner: 200,
    admin: 200,
    banner: 200,
    stacked: 200,
    manager: 403,
    member: 403,
    ...gate,
  });

  for (const [route, path] of [
    [ROLES, roles],
    [INVITES, invites],
    [BANS, bans],
  ] as const) {
    const add = (name: string, status: number, rest: Partial<Case> & { path: string }) =>
      cases.push({ name: `${route}: ${name}`, route, status, headers: as("owner"), ...rest });
    add("nothing in the list", 200, { path: path(EMPTY_SERVER) });
    add("a server that does not exist", 404, { path: path(NO_SERVER) });
    add("its owner, who is not a member of it", 404, { path: path(ORPHAN_SERVER) });
    add("an id that is not one", 404, { path: path("geral") });
    add("an id in capitals", 200, { path: path(SERVER.toUpperCase()) });
    add("an escaped id", 200, { path: path(SERVER.replaceAll("-", "%2D")) });
    add("a broken escape", 400, { path: path("100%25%") });
    add("a query string nobody reads", 200, { path: `${path(SERVER)}?limit=1&x=%zz` });
    add("no token", 401, { path: path(SERVER), headers: {} });
    add("a preflight", 204, {
      path: path(SERVER),
      method: "OPTIONS",
      headers: { origin: "https://pqp.gg", "access-control-request-method": "GET" },
    });
  }
  const dark = (route: string, path: string, person: Person, status: number) =>
    cases.push({ name: `${route}: nobody can VIEW, as ${person}`, route, path, headers: as(person), status });
  dark(INVITES, invites(DARK_SERVER), "manager", 403);
  dark(BANS, bans(DARK_SERVER), "manager", 403);
  dark(INVITES, invites(DARK_SERVER), "owner", 200);
  dark(ROLES, roles(DARK_SERVER), "member", 200);

  const header = (name: string, authorization: string, status = 401) =>
    cases.push({ name: `Authorization: ${name}`, path: roles(SERVER), headers: { authorization }, status });
  header("nothing after Bearer", "Bearer ");
  header("lower case scheme", `bearer ${devToken("owner")}`);
  header("another scheme", "Basic b3duZXI6");
  header("a dev suffix in capitals", "Bearer dev-local-token:Owner");
  header("a dev suffix too long", `Bearer dev-local-token:${"a".repeat(33)}`);
  header("a character token while they are off", "Bearer character:abc");
  return cases;
}

/** What Rust does not answer itself, asked through it: Node's answer, whole. */
export function forwardedCases(): Case[] {
  const cases: Case[] = [];
  const add = (name: string, status: number, path: string, rest: Partial<Case> = {}) =>
    cases.push({ name: `through Rust: ${name}`, path, status, headers: as("member"), ...rest });
  const json = { ...as("member"), "content-type": "application/json" };
  const patch = { method: "PATCH", headers: json };
  // More than one TCP segment, and more than Node takes.
  const big = JSON.stringify({ displayName: "x".repeat(100_000) });
  const newcomer = { authorization: "Bearer dev-local-token:nunca-vi" };

  add("an account Node has not created yet", 403, roles(SERVER), { headers: newcomer });
  add("a read that has not moved", 200, "/api/me");
  add("a write", 200, "/api/me", { ...patch, body: JSON.stringify({ displayName: "Atrás ✨" }) });
  add("a write Node refuses", 400, "/api/me", { ...patch, body: '{"displayName":' });
  add("a body with its length", 413, "/api/me", {
    method: "PATCH",
    headers: { ...json, "content-length": String(big.length) },
    body: big,
  });
  add("a body in chunks", 413, "/api/me", {
    method: "PATCH",
    headers: { ...json, "transfer-encoding": "chunked" },
    body: big,
  });
  add("a write beside a read that has moved", 403, roles(SERVER), {
    method: "POST",
    headers: json,
    body: JSON.stringify({ name: "não pode" }),
  });
  add("a path nobody has", 404, "/api/nada");
  add("HEAD", 405, "/api/me", { method: "HEAD" });
  add("a query string, untouched", 200, "/api/servers?x=%2F&x=+&y");
  return cases;
}

/** No bypass, a CORS list, authorized parties, small buckets: how production runs. */
export function strictCases(user: string, burner: string): Case[] {
  const cases: Case[] = [];
  let address = 0;
  const add = (name: string, status: number, headers: Record<string, string>, rest: Partial<Case> = {}) => {
    // A bucket per case, so that only the limiter cases meet the limiter.
    address += 1;
    const forwarded = { "x-forwarded-for": `198.51.100.1, 203.0.113.${address}` };
    cases.push({ name, status, path: roles(SERVER), headers: { ...forwarded, ...headers }, ...rest });
  };
  const token = (
    name: string,
    status: number,
    claims: Record<string, unknown> = {},
    options: Parameters<typeof mint>[1] = {},
  ) => add(`token: ${name}`, status, { authorization: `Bearer ${mint({ sub: user, ...claims }, options)}` });
  const now = Math.floor(Date.now() / 1000);

  token("valid", 200);
  token("valid, with an aud nobody asked for", 200, { aud: "convex" });
  token("from an authorized party", 200, { azp: "https://pqp.gg" });
  token("from somebody else's site", 401, { azp: "https://evil.example" });
  // Honestly signed, but the key in the JWKS says it is for RS256.
  token("RS512", 401, {}, { header: { alg: "RS512" } });
  token("no typ", 200, {}, { header: { typ: undefined } });
  token("typ at+jwt", 401, {}, { header: { typ: "at+jwt" } });
  token("expired ten minutes ago", 401, { exp: now - 600 });
  token("no exp", 401, { exp: undefined });
  token("exp as a string", 401, { exp: String(now + 60) });
  token("not valid for ten minutes yet", 401, { nbf: now + 600 });
  token("issued ten minutes from now", 401, { iat: now + 600 });
  token("no nbf and no iat", 200, { nbf: undefined, iat: undefined });
  token("no sub", 401, { sub: undefined });
  token("signed by another key", 401, {}, { key: "theirs" });
  token("an unknown kid", 401, {}, { header: { kid: "ins_other" } });
  token("no kid", 401, {}, { header: { kid: undefined } });
  token("alg none", 401, {}, { header: { alg: "none" } });
  token("HS256 with the public key as the secret", 401, {}, { header: { alg: "HS256" }, key: "hmac" });
  const valid = mint({ sub: user });
  const [head, , mac] = valid.split(".");
  const forged = Buffer.from(JSON.stringify({ sub: "user_somebody", exp: now + 60 })).toString("base64url");
  add("token: a payload swapped under a real signature", 401, { authorization: `Bearer ${head}.${forged}.${mac}` });
  add("token: no signature", 401, { authorization: `Bearer ${head}.${forged}.` });
  for (const garbage of ["a", "a.b.c", "a.b.c.d", "....", "e30.e30.e30"]) {
    add(`token: ${garbage}`, 401, { authorization: `Bearer ${garbage}` });
  }
  add("token: the dev token with the bypass off", 401, { authorization: `Bearer ${devToken("owner")}` });

  const signedIn = { authorization: `Bearer ${valid}` };
  add("CORS: a listed origin", 200, { ...signedIn, origin: "https://pqp.gg" });
  add("CORS: the Jam site nobody listed", 200, { ...signedIn, origin: "https://jam.pqp.gg" });
  add("CORS: a stranger", 200, { ...signedIn, origin: "https://evil.example" });
  add("CORS: a stranger's preflight", 204, { origin: "https://evil.example" }, { method: "OPTIONS" });
  add("CORS: a refusal carries the headers too", 401, { origin: "https://pqp.gg" });

  add("limit: one address too many times", 429, {}, { times: ANON_CAPACITY + 1 });
  add(
    "limit: one account too many times",
    429,
    { authorization: `Bearer ${mint({ sub: burner })}` },
    { times: API_CAPACITY + 1 },
  );
  return cases;
}

export const ANON_CAPACITY = 30;
export const API_CAPACITY = 25;
/** Tokens a second in the strict phase. One takes a hundred seconds. */
export const REFILL = 0.01;

/** Node streams these without a length; the bytes are the same. */
const STREAMED = ["content-length"];
export const HEALTH: Case = {
  name: "/health",
  path: "/health",
  status: 200,
  ignoreHeaders: STREAMED,
};
export const READY: Case = { ...HEALTH, name: "/ready", path: "/ready" };
