/**
 * One address for every signed-in read (`one_preflight`).
 *
 * The web app and the API are on different origins, so the browser asks
 * permission (an OPTIONS request) before each authenticated call, and remembers
 * the answer per URL. Every channel, server and person has its own URL, so
 * nearly every first look at something paid a second round trip. A read sent as
 * `POST /api/read` with the real path in this header is answered exactly as
 * `GET <path>` is, and the browser asks permission once for all of them.
 *
 * One write goes the same way, marked by a `POST ` in front of the path: moving
 * the read cursor of a channel. Its answer says where the reader had stopped, and
 * a channel is not drawn before that is known.
 *
 * POST, so that no browser, proxy or edge can ever keep one person's answer
 * under an address everybody shares.
 */
export const READ_DOOR_PATH = "/api/read";
export const READ_DOOR_HEADER = "X-Pqp-Read";
/** Longer than any read this product makes; the rest is refused as unknown. */
export const READ_DOOR_MAX_PATH = 2048;
export const READ_DOOR_WRITE = /^\/api\/channels\/[0-9a-f-]{1,64}\/read$/i;
