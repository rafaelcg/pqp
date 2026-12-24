import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Which route label the current async call stack is running inside, for
 * `db.queries.byRoute` (`lib/db-tx-metrics.ts`) — the per-route half of the
 * 2026-09-13 Vultr cutover's query budget work. `handleApi` (api/index.ts)
 * sets it once, per request, to the matched route's own path template
 * (`"GET /api/servers/:serverId/members"`, never the interpolated id — an
 * id-keyed label would grow without bound); every Postgres round trip that
 * happens anywhere in that request's call stack, including inside a service
 * function several layers down, is then countable against it with no
 * parameter threading.
 *
 * A WebSocket frame runs as `ws <type>` (`ws/index.ts`). A cold job, a timer
 * and anything at boot runs with no route set — `currentRoute()` answers
 * `"other"` for those rather than throwing, so adding this cannot become a new
 * way for either to fail.
 */
const storage = new AsyncLocalStorage<string>();

/** The label `handleApi` uses for auth resolution and the pre-router gates
 *  (age gate, timeout) — work that runs before any route has matched and
 *  is shared across every route, not business logic belonging to whichever
 *  endpoint happens to follow it. Exported so callers can name it precisely
 *  rather than repeating the string. */
export const AUTH_ROUTE_LABEL = "auth";

/** Run `fn` with `route` as the current route label for anything it awaits. */
export function runWithRoute<T>(route: string, fn: () => Promise<T>): Promise<T> {
  return storage.run(route, fn);
}

export function currentRoute(): string {
  return storage.getStore() ?? "other";
}

/**
 * Is this a read only an operator is waiting for? Those share a few pool slots
 * (`operatorReadGate` in `db.ts`), so a dashboard never competes with people.
 */
export function isOperatorRead(route: string): boolean {
  return route.startsWith("GET /api/admin/");
}
