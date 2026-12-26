import { useEffect, useRef } from "react";

/** About half a second: joining draws its bar a moment after the page turns. */
const TRIES = 30;

/** A browser lets go of a hidden button only at its next paint. */
const lost = () =>
  document.activeElement === null ||
  document.activeElement === document.body ||
  document.activeElement.closest("[hidden]") !== null;

/**
 * Keep the keyboard and the screen reader where the person is when a tap
 * replaces what was under it. A button that goes away takes the focus with it,
 * and both start again from the top of the document.
 *
 * `view` names what is on screen (null: nothing of ours). When it changes and
 * the focus was lost with the old one, the first element `targets` finds takes
 * it. Never out of anything that still has it, and never on arrival.
 */
export function useFocusKept(
  view: string | null,
  targets: (view: string, previous: string) => string[],
): void {
  const previous = useRef(view);
  const find = useRef(targets);
  find.current = targets;
  useEffect(() => {
    const before = previous.current;
    previous.current = view;
    if (before === null || view === null || before === view) {
      return;
    }
    const selectors = find.current(view, before);
    let frame = 0;
    let left = TRIES;
    const attempt = () => {
      if (!lost()) {
        return;
      }
      for (const selector of selectors) {
        const element = document.querySelector<HTMLElement>(selector);
        element?.focus({ preventScroll: true });
        if (!lost()) {
          return;
        }
      }
      left -= 1;
      if (left > 0) {
        frame = requestAnimationFrame(attempt);
      }
    };
    attempt();
    return () => cancelAnimationFrame(frame);
  }, [view]);
}
