/**
 * Which build this page is running. Written into the page by
 * `client/vite.config.ts` and mirrored in `/version.json`, which is what a
 * running page compares itself to (`lib/version-watch.ts`).
 *
 * This is the only place that reads it. It is not compiled in, because that
 * renamed every file on every deploy (see `vite.config.ts`).
 *
 * Under `vitest` and `vite dev` there is no such note, and this lands on "dev" /
 * 0. "dev" is also what a build with no commit to name reports, and it
 * means "do not compare me": a developer's own tab must never be told it is out
 * of date, or reload itself, because a deploy landed somewhere else.
 *
 * A PRODUCTION build with no note is a fault, never "dev": it says so in the
 * console (which is what error reporting reads) and calls itself "unknown",
 * which compares as out of date, so it still finds every new version.
 */

export const DEV_BUILD_ID = "dev";

export interface BuildIdentity {
  build: string;
  builtAt: number;
  /** One name for the contents of every file of the build, without the two above. */
  files?: string;
}

const page = typeof window === "undefined" ? undefined : window.__PQP_PAGE_BUILD__;

/** What a production page that does not say its build calls itself. */
export const UNKNOWN_BUILD_ID = "unknown";

if (import.meta.env.PROD && !page?.build) {
  console.error("[pqp] this page does not say which build it is");
}

export const BUILD_ID: string =
  page?.build || (import.meta.env.PROD ? UNKNOWN_BUILD_ID : DEV_BUILD_ID);

export const BUILD_TIME: number = page?.builtAt ?? 0;

export const RUNNING_BUILD: BuildIdentity = {
  build: BUILD_ID,
  builtAt: BUILD_TIME,
  files: page?.files,
};
