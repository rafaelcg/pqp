import { updateYearRecapSettingsSchema } from "@pqp/shared";
import type { ServerResponse } from "node:http";
import { HttpError, readJsonBody } from "../lib/http.js";
import { createRateLimiter } from "../lib/rate-limit.js";
import type { Router } from "../lib/router.js";
import {
  getYearRecap,
  getYearRecapConfig,
  setYearRecapOptedOut,
  YearRecapBusyError,
} from "../services/year-recap.js";

/**
 * The Retrospectiva's routes (`services/year-recap.ts`), behind the runtime
 * flag `year_recap`. Every one answers only about the caller: there is no user
 * id anywhere in them, so there is nobody else's year to ask for.
 */

/** Opening it, watching again, a second device: ten at once, then one every six seconds. */
const recapLimiter = createRateLimiter({ capacity: 10, refillPerSecond: 1 / 6 });
/** A switch in settings. */
const settingsLimiter = createRateLimiter({ capacity: 10, refillPerSecond: 1 / 6 });

export function resetYearRecapRateLimits(): void {
  recapLimiter.reset();
  settingsLimiter.reset();
}

function take(
  limiter: ReturnType<typeof createRateLimiter>,
  userId: string,
  res: ServerResponse,
): void {
  const key = `user:${userId}`;
  if (!limiter.take(key)) {
    res.setHeader("Retry-After", String(limiter.retryAfter(key)));
    throw new HttpError(429, "Slow down");
  }
}

export function registerYearRecapRoutes(router: Router): void {
  router.get("/api/me/year-recap/config", async ({ user }) => getYearRecapConfig(user));

  router.get("/api/me/year-recap", async ({ user, res }) => {
    take(recapLimiter, user.id, res);
    try {
      const recap = await getYearRecap(user);
      if (!recap) {
        throw new HttpError(404, "No year recap to open");
      }
      return recap;
    } catch (error) {
      if (error instanceof YearRecapBusyError) {
        res.setHeader("Retry-After", String(error.retryAfterSeconds));
      }
      throw error;
    }
  });

  // Not behind the flag or the season: the counting this stops runs all year.
  router.put("/api/me/year-recap/settings", async ({ req, res, user }) => {
    if (user.is_character) {
      throw new HttpError(403, "Character accounts have no year recap");
    }
    take(settingsLimiter, user.id, res);
    const { optedOut } = updateYearRecapSettingsSchema.parse(await readJsonBody(req));
    await setYearRecapOptedOut(user.id, optedOut);
    return getYearRecapConfig(user);
  });
}
