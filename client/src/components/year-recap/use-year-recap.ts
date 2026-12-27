import type { YearRecap } from "@pqp/shared";
import { useCallback, useEffect, useState } from "react";
import { ApiError } from "@/lib/api";
import { fetchYearRecap } from "@/lib/year-recap";

export type RecapLoad =
  | { status: "loading" }
  | { status: "ready"; recap: YearRecap }
  /** Not open for this account: the season, the switch, or they turned it off. */
  | { status: "missing" }
  | { status: "failed" };

/**
 * The first open of the year is counted on the spot, a few at a time, and
 * everybody after that is asked to wait their turn (503 with Retry-After). A
 * short wait is not an error to show somebody, so it is asked again quietly.
 */
const TRIES = 4;
const WAIT_MS = 3000;

export function useYearRecap(): { load: RecapLoad; retry: () => void } {
  const [load, setLoad] = useState<RecapLoad>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const abort = new AbortController();
    let timer: number | undefined;
    const ask = (tries: number) => {
      fetchYearRecap(abort.signal).then(
        (recap) => {
          if (!abort.signal.aborted) {
            setLoad({ status: "ready", recap });
          }
        },
        (error: unknown) => {
          if (abort.signal.aborted) {
            return;
          }
          const status = error instanceof ApiError ? error.status : null;
          if (status === 404) {
            setLoad({ status: "missing" });
          } else if (status === 503 && tries > 1) {
            const wait = error instanceof ApiError ? error.retryAfterMs : null;
            timer = window.setTimeout(() => ask(tries - 1), wait ?? WAIT_MS);
          } else {
            setLoad({ status: "failed" });
          }
        },
      );
    };
    ask(TRIES);
    return () => {
      abort.abort();
      window.clearTimeout(timer);
    };
  }, [attempt]);

  const retry = useCallback(() => {
    setLoad({ status: "loading" });
    setAttempt((before) => before + 1);
  }, []);
  return { load, retry };
}
