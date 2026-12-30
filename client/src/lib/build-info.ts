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
 */

export const DEV_BUILD_ID = "dev";

export interface BuildIdentity {
  build: string;
  builtAt: number;
  /** One name for the contents of every file of the build, without the two above. */
  files?: string;
}

const page = typeof window === "undefined" ? undefined : window.__PQP_PAGE_BUILD__;

export const BUILD_ID: string = page?.build || DEV_BUILD_ID;

export const BUILD_TIME: number = page?.builtAt ?? 0;

export const RUNNING_BUILD: BuildIdentity = {
  build: BUILD_ID,
  builtAt: BUILD_TIME,
  files: page?.files,
};
