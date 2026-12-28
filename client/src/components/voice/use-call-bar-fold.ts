import { useCallback, useLayoutEffect, useRef, useState } from "react";

/**
 * How much of the call bar is folded into "Mais" so it holds one line.
 *
 * 0: everything is a tile.
 * 1: music and picture-in-picture are in the menu.
 * 2: the hand too.
 * 3: Apps too.
 *
 * Mic, camera, share, "Mais" and hang up are never folded, whatever the width.
 */
export type CallBarFold = 0 | 1 | 2 | 3;
export const CALL_BAR_FOLD_MAX = 3;

/** Whether the row's buttons stand on more than one line. */
export function rowWraps(row: HTMLElement): boolean {
  let top = Number.POSITIVE_INFINITY;
  let bottomOfFirst = Number.POSITIVE_INFINITY;
  const boxes = Array.from(row.querySelectorAll("button"))
    .map((button) => button.getBoundingClientRect())
    .filter((box) => box.width > 0 && box.height > 0);
  for (const box of boxes) {
    if (box.top < top) {
      top = box.top;
      bottomOfFirst = box.bottom;
    }
  }
  return boxes.some((box) => box.top >= bottomOfFirst);
}

/**
 * Measured, not a breakpoint: what the bar holds changes with the call (a
 * picture brings the quality menu, a permission the soundboard), so the width
 * at which it stops fitting does too. Every change of width or of `contents`
 * starts from nothing folded and folds one step at a time, before paint.
 */
export function useCallBarFold(enabled: boolean, contents: string) {
  const [width, setWidth] = useState(0);
  const key = `${enabled}|${contents}|${width}`;
  const [state, setState] = useState<{ key: string; fold: CallBarFold }>({ key, fold: 0 });
  const fold: CallBarFold = !enabled ? 0 : state.key === key ? state.fold : 0;
  const row = useRef<HTMLDivElement | null>(null);

  const ref = useCallback((node: HTMLDivElement | null) => {
    row.current = node;
    // The room the bar is given, not its own size: its size is what folding
    // changes, and watching that would chase itself.
    const room = node?.parentElement?.parentElement;
    if (!room || typeof ResizeObserver === "undefined") {
      return undefined;
    }
    const read = () => setWidth(Math.round(room.clientWidth));
    read();
    const observer = new ResizeObserver(read);
    observer.observe(room);
    return () => {
      observer.disconnect();
      row.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    if (enabled && row.current && fold < CALL_BAR_FOLD_MAX && rowWraps(row.current)) {
      setState({ key, fold: (fold + 1) as CallBarFold });
    }
  }, [enabled, fold, key]);

  return { fold, ref };
}
