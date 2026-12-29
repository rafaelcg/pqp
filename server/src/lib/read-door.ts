import type { IncomingMessage } from "node:http";
import {
  READ_DOOR_HEADER,
  READ_DOOR_MAX_PATH,
  READ_DOOR_PATH,
  READ_DOOR_WRITE,
} from "@pqp/shared";

const HEADER = READ_DOOR_HEADER.toLowerCase();

/**
 * The operator's routes keep their own addresses, because a proxy in front may
 * guard them by path. Judged after `..` is resolved, which is how the address is
 * read further on.
 */
function isOrdinary(path: string): boolean {
  try {
    const { pathname } = new URL(path, "http://localhost");
    return pathname.startsWith("/api/") && !pathname.startsWith("/api/admin/");
  } catch {
    return false;
  }
}

/**
 * Turns `POST /api/read` + `X-Pqp-Read: /api/x` into the `GET /api/x` it stands
 * for, before anything has looked at the request. From here on it IS that GET:
 * the same rate limits, the same token check, the same access rules, the same
 * answer. Nothing is decided here, so there is nothing to keep in step.
 *
 * Signed-in reads only, and the read cursor (`READ_DOOR_WRITE`). The public ones carry no `Authorization`, are not
 * preflighted, and some of them may be cached at the edge, which a POST never is.
 * Anything that does not fit is left alone and falls through to the router's 404.
 *
 * Why it exists: `packages/shared/src/read-door.ts`.
 */
export function openReadDoor(req: IncomingMessage): void {
  if (req.method !== "POST" || req.url !== READ_DOOR_PATH) {
    return;
  }
  const asked = req.headers[HEADER];
  if (typeof asked !== "string") {
    return;
  }
  const isWrite = asked.startsWith("POST ");
  const path = isWrite ? asked.slice(5) : asked;
  if (
    (isWrite && !READ_DOOR_WRITE.test(path)) ||
    path.length > READ_DOOR_MAX_PATH ||
    !path.startsWith("/api/") ||
    !req.headers.authorization ||
    !isOrdinary(path)
  ) {
    return;
  }
  req.method = isWrite ? "POST" : "GET";
  req.url = path;
}
