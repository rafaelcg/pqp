import { createHash } from "node:crypto";

/** Written into the page first and replaced once the files are known. */
export const FILES_PLACEHOLDER = "@PQP_FILES@";

/**
 * What no open page runs: feeds, the text twins for readers and crawlers, the
 * prerendered pages, and what only the edge reads. A new release note must not
 * announce a new version.
 */
const NOT_RUN = /^(?:blog|prerender)\/|\.(?:xml|md|txt)$|^(?:edge-config|importmap)\.json$/;

export function isRunByAPage(path: string): boolean {
  return !NOT_RUN.test(path);
}

/**
 * One name for everything a build puts in front of a person: two builds with the
 * same name are the same app, whatever their commits. `vite.config.ts` writes it
 * beside the build id, in the page and in `/version.json`, and an open page uses
 * it to tell a deploy that changed something from one that did not
 * (`hasSameFiles` in `client-version.ts`).
 *
 * `files` is path to contents, with the build's own id and time already taken
 * out. Leaving a file out would hide a change from an open page, so the caller
 * leaves out only what no page runs. Build time only: this imports Node.
 */
export function nameOfFiles(files: Iterable<readonly [string, string | Uint8Array]>): string {
  const lines = [...files].map(
    ([path, contents]) => `${path}\0${createHash("sha256").update(contents).digest("hex")}`,
  );
  return createHash("sha256").update(lines.sort().join("\n")).digest("hex").slice(0, 16);
}
