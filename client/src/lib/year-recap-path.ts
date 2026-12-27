/**
 * Where the Retrospectiva opens: over the app, not beside it. A page of its
 * own would unmount `App`, and with it a call somebody is in. The short
 * address people type and share is `/retrospectiva` (`main.tsx`), which comes
 * here.
 */
export const YEAR_RECAP_PATH = "/app/retrospectiva";

export function isYearRecapPath(pathname: string): boolean {
  return pathname.replace(/\/+$/, "") === YEAR_RECAP_PATH;
}
