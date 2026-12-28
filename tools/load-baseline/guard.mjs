/**
 * Which hosts may be load tested. An ALLOW list, not a deny list: a host this
 * file has never heard of is refused, so a new production name cannot slip in.
 */
const LOCAL = new Set(["localhost", "127.0.0.1", "::1"]);
/** Exact names: a pattern would hand the load and metrics tokens to a lookalike host. */
const STAGING = new Set(["pqp-api-staging.fly.dev", "staging.pqp-3yr.pages.dev"]);
/** Never, whatever the environment says: the product's domain and its media boxes. */
const NEVER = [/(^|\.)pqp\.gg$/, /(^|\.)pqp-api\.fly\.dev$/, /(^|\.)pqp-worker\.fly\.dev$/, /sfu/];

export function assertLoadTarget(raw, env = process.env) {
  const url = new URL(raw);
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (NEVER.some((re) => re.test(host))) {
    throw new Error(`refusing to load test ${host}: production or media host`);
  }
  if (LOCAL.has(host)) return "local";
  if (STAGING.has(host)) return "staging";
  // A rig you built yourself (a Rust candidate on a spare box): name it exactly.
  if (env.LOAD_ALLOW_HOST && env.LOAD_ALLOW_HOST.toLowerCase() === host) return "allowed";
  throw new Error(
    `refusing to load test ${host}: not localhost or staging. ` +
      "Set LOAD_ALLOW_HOST to that exact hostname if it is a rig you own.",
  );
}
