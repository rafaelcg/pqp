import { jamFunnelBatchSchema } from "@pqp/shared";
import { HttpError, readJsonBody } from "../lib/http.js";
import { createRateLimiter } from "../lib/rate-limit.js";
import { NoContent } from "../lib/route-results.js";
import type { Router } from "../lib/router.js";
import { recordClientJamFunnel } from "../services/jam-funnel.js";

/**
 * `POST /api/jam/funnel`: the client's steps of the Jam beta funnel
 * (`services/jam-funnel.ts`, `docs/JAM_BETA.md` "Where people stop"), batched.
 *
 * ALWAYS 204 for a well-formed batch, whatever the flag `jam_funnel_events`
 * says: off, the batch is accepted and dropped (the service checks the flag on
 * every write), so a client that has not read the config yet, or an open tab
 * across a flip, never sees an error for it. A malformed batch is a 400 (a name
 * outside the list, a props key outside the enumerated ones: nothing of it is
 * stored). The four steps only the server can witness are not in the client's
 * list, so a browser cannot write them.
 *
 * Per account: a burst of 20 batches and one more every 2 seconds. The studio
 * fires a handful of steps within a few seconds and the client batches them, so
 * an honest person never meets the limit; a loop does, and gets a 429.
 */
const limiter = createRateLimiter({ capacity: 20, refillPerSecond: 0.5 });

export function resetJamFunnelRateLimits(): void {
  limiter.reset();
}

export function registerJamFunnelRoutes(router: Router): void {
  router.post("/api/jam/funnel", async ({ req, res, user }) => {
    const key = `user:${user.id}`;
    if (!limiter.take(key)) {
      res.setHeader("Retry-After", String(limiter.retryAfter(key)));
      throw new HttpError(429, "Slow down");
    }
    const body = jamFunnelBatchSchema.parse(await readJsonBody(req));
    await recordClientJamFunnel(user.id, body.events);
    return new NoContent();
  });
}
