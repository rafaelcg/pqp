import { useEffect, useRef } from "react";
import { ApiError } from "@/lib/api";

/**
 * "Couldn't load the messages" goes away by itself once the connection is back.
 *
 * A reconnect of the live socket already reads the channel again. A short drop
 * often fails the read and leaves the socket standing, and then nothing did:
 * the error stayed until somebody pressed Try again.
 */

/** The wait before each automatic try. Then it is up to the button. */
export const SELF_HEAL_DELAYS_MS = [5_000, 10_000, 20_000, 40_000, 60_000];

/** Worth trying again unasked: no answer, or an answer that says "not now". */
export function historyFailureCanHeal(error: unknown): boolean {
  if (!(error instanceof ApiError)) {
    return true;
  }
  return (
    error.status === 0 ||
    error.status === 408 ||
    error.status === 429 ||
    error.status >= 500
  );
}

/**
 * Runs `attempt` while `failedChannelId` is set: as soon as the browser says
 * the network is back, and on a slowing timer for the drops it does not see.
 * The timer waits up to twice its step, at random, so tabs that failed together
 * do not come back together. A hidden tab waits until it is looked at.
 */
export function useHistorySelfHeal(
  failedChannelId: string | null,
  attempt: () => Promise<unknown>,
): void {
  const attemptRef = useRef(attempt);
  attemptRef.current = attempt;

  useEffect(() => {
    if (!failedChannelId) {
      return;
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    let tries = 0;
    let running = false;
    let missedWhileHidden = false;
    let stopped = false;

    const run = async () => {
      if (running) {
        return;
      }
      running = true;
      await attemptRef.current().catch(() => undefined);
      running = false;
      if (!stopped && timer === null) {
        wait();
      }
    };
    const wait = () => {
      const step = SELF_HEAL_DELAYS_MS[tries];
      if (step === undefined) {
        return;
      }
      tries += 1;
      timer = setTimeout(() => {
        timer = null;
        if (document.visibilityState === "hidden") {
          missedWhileHidden = true;
          return;
        }
        void run();
      }, step * (1 + Math.random()));
    };
    const onOnline = () => void run();
    const onVisible = () => {
      if (document.visibilityState !== "hidden" && missedWhileHidden) {
        missedWhileHidden = false;
        void run();
      }
    };

    wait();
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      if (timer !== null) {
        clearTimeout(timer);
      }
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [failedChannelId]);
}
