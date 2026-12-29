import { READ_DOOR_HEADER, READ_DOOR_PATH, READ_DOOR_WRITE } from "@pqp/shared";
import { getApiBaseUrl } from "@/lib/utils";

/**
 * `one_preflight`: signed-in reads all go to one address, so the browser asks
 * the API's permission once and not once per channel, server and person. Why and
 * how: `packages/shared/src/read-door.ts`.
 *
 * The answer to "is it on" comes with the global voice config, which is itself
 * one of the first reads of a page. So it is remembered on the device, for the
 * next start to use from its very first request.
 *
 * An API that does not know the address (an older build, during a deploy or
 * after a rollback) must cost a retry and never a broken screen: see `viaDoor`.
 */
const KEY = "pqp:one-preflight";

let enabled: boolean | null = null;
/** The API behind this tab has answered through the door at least once. */
let proven = false;

function remembered(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

function set(next: boolean): void {
  enabled = next;
  try {
    if (next) {
      localStorage.setItem(KEY, "1");
    } else {
      localStorage.removeItem(KEY);
    }
  } catch {
    // Storage blocked: this tab still knows, the next one asks again.
  }
}

export function applyOnePreflight(answer: { onePreflight?: boolean }): void {
  set(answer.onePreflight === true);
}

/** Same origin (a self-host, the dev server) has no preflight to save. */
function crossOrigin(): boolean {
  try {
    return new URL(getApiBaseUrl(), location.href).origin !== location.origin;
  } catch {
    return false;
  }
}

/**
 * Reads the hosted proxy sends to another service by their path
 * (`tools/api-host/Caddyfile`). Behind one address it could not tell, so they
 * keep their own. Missing one here is not a fault: this API answers it too.
 */
const ROUTED_BY_PATH =
  /^\/api\/(?:(?:fun|onboarding|voice)\/config|servers\/[^/?]+\/(?:roles|invites|bans))(?:\?|$)/;

/** What to put in the door's header for this request, or null: it goes as it is. */
export function throughDoor(
  path: string,
  method: string | undefined,
  token: string | null,
): string | null {
  enabled ??= remembered();
  if (!enabled || token === null || !crossOrigin()) {
    return null;
  }
  const verb = (method ?? "GET").toUpperCase();
  if (verb === "GET") {
    return path.startsWith("/api/") && !ROUTED_BY_PATH.test(path) ? path : null;
  }
  return verb === "POST" && READ_DOOR_WRITE.test(path) ? `POST ${path}` : null;
}

/**
 * The read through the door, and the plain one when the door itself is the
 * problem. A browser resends a GET whose connection had just been closed and
 * does not resend a POST, and a proxy does the same, so those two (a network
 * error, a 502) are asked again plainly once. A 404 or 405 is only suspicious
 * until the door has worked once; after that it is the answer.
 */
export async function viaDoor(
  asked: string,
  path: string,
  send: (path: string, extra: RequestInit | null) => Promise<Response>,
): Promise<Response> {
  let first: Response | null = null;
  try {
    first = await send(READ_DOOR_PATH, {
      method: "POST",
      headers: { [READ_DOOR_HEADER]: asked },
    });
    const unknown = !proven && (first.status === 404 || first.status === 405);
    if (!unknown && first.status !== 502) {
      proven ||= first.ok;
      return first;
    }
  } catch (error) {
    if (!(error instanceof TypeError)) {
      throw error;
    }
  }
  const plain = await send(path, null);
  if (plain.ok && !proven) {
    // The API is there and the door is not. The next config read decides again.
    set(false);
  }
  return plain;
}

/** Test seam. */
export function resetReadDoorForTests(): void {
  enabled = null;
  proven = false;
}
