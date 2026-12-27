import { yearRecapSchema, type YearRecap } from "@pqp/shared";
import { apiFetch } from "@/lib/api";

/**
 * The person's own year. Parsed here, not cast: the contract gives a genre or
 * a reason this build has never heard of a plain fallback, and that only
 * happens in the schema (`packages/shared/src/year-recap.ts`).
 */
export async function fetchYearRecap(signal?: AbortSignal): Promise<YearRecap> {
  return yearRecapSchema.parse(await apiFetch<unknown>("/api/me/year-recap", { signal }));
}
