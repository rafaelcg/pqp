/**
 * Where the Retrospectiva opens: over the app, not beside it. A page of its
 * own would unmount `App`, and with it a call somebody is in. The short
 * address people type and share is `/retrospectiva` (`main.tsx`), which comes
 * here.
 */
export const YEAR_RECAP_PATH = "/app/retrospectiva";

/** What the history entries of the Retrospectiva carry. */
export type YearRecapLocationState = {
  /** Opened from inside the app: closing goes back instead of to a default place. */
  yearRecapInside?: boolean;
  /** The card to share is open over the last slide. */
  yearRecapCard?: boolean;
} | null;

export function isYearRecapPath(pathname: string): boolean {
  return pathname.replace(/\/+$/, "") === YEAR_RECAP_PATH;
}
