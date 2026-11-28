import { joinJamBetaSchema } from "@pqp/shared";
import { HttpError, readJsonBody } from "../lib/http.js";
import { createRateLimiter } from "../lib/rate-limit.js";
import type { Router } from "../lib/router.js";
import { getJamBetaState, joinJamBeta } from "../services/jam-beta.js";

/**
 * The Jam beta list's authenticated routes (`services/jam-beta.ts`,
 * `docs/JAM_BETA.md`), behind the global flag `jam_teaser`. Every read answers
 * only the caller's own row; nothing here can list anybody else (the operator's
 * list is the machine-token route in `api/index.ts`).
 */

/**
 * Joining. A person edits their answers a few times at most (the wrong
 * instrument, a server they changed their mind about): a burst of five and one
 * more every half minute, the watch party waitlist's budget.
 */
const joinLimiter = createRateLimiter({ capacity: 5, refillPerSecond: 1 / 30 });

export function resetJamBetaRateLimits(): void {
  joinLimiter.reset();
}

export function registerJamBetaRoutes(router: Router): void {
  router.get("/api/jam-beta", async ({ user }) => getJamBetaState(user.id));

  router.post("/api/jam-beta", async ({ req, res, user }) => {
    const key = `user:${user.id}`;
    if (!joinLimiter.take(key)) {
      res.setHeader("Retry-After", String(joinLimiter.retryAfter(key)));
      throw new HttpError(429, "Slow down");
    }
    const body = joinJamBetaSchema.parse(await readJsonBody(req));
    const entry = await joinJamBeta(user.id, {
      instruments: body.instruments,
      serverId: body.serverId ?? null,
      ref: body.ref,
    });
    return { entry };
  });
}
