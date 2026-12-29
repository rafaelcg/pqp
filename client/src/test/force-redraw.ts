/**
 * Draws a whole React tree again from the state it holds now, as if nothing in
 * it were memoized: every `memo` fails, and every `useMemo` and `useCallback`
 * that depends on something is worked out again.
 *
 * This is the reference a skipped render is compared with. If the page looks
 * the same before and after, nothing on it was stale. If it differs, something
 * was skipped that should not have been.
 *
 * One function with no imports, because a browser test sends it to the page as
 * text. It leans on React's internals (fibers, hook lists), so it also reports
 * how many components it failed to redraw: a React upgrade that breaks it must
 * fail loudly and not pass for "nothing was stale". `missed()` is only
 * meaningful once React has committed.
 *
 * NOT RECOMPUTED: a memo with an empty dependency list, and one that holds a
 * store (something with a `dispose`), like the chat and voice controllers.
 * Making those again would throw away what they hold, and the page would differ
 * for that reason alone. `stores` counts the second kind, so a test can say
 * exactly how many it expects to have been left alone.
 */
export function forceFullRedraw(container: Element): {
  components: number;
  stores: number;
  missed: () => string[];
} {
  type Hook = {
    memoizedState: unknown;
    queue: { lastRenderedReducer?: unknown; dispatch?: (next: unknown) => void } | null;
    next: Hook | null;
  };
  type Fiber = {
    tag: number;
    type: { name?: string; displayName?: string; type?: { name?: string } } | null;
    memoizedProps: Record<string, unknown> | null;
    memoizedState: Hook | null;
    child: Fiber | null;
    sibling: Fiber | null;
    stateNode: { current: Fiber };
  };
  const MARK = "__forced";
  const key = Object.keys(container).find((name) => name.startsWith("__reactContainer$"));
  if (!key) {
    throw new Error("not a React root");
  }
  const root = (container as unknown as Record<string, Fiber>)[key]!.stateNode;

  const visit = (fiber: Fiber | null, each: (fiber: Fiber) => void) => {
    for (let node = fiber; node; node = node.sibling) {
      // Function component, forwardRef, and the two shapes of memo.
      if ([0, 11, 14, 15].includes(node.tag)) {
        each(node);
      }
      visit(node.child, each);
    }
  };

  let components = 0;
  let stores = 0;
  const wake: Array<() => void> = [];
  visit(root.current, (fiber) => {
    components += 1;
    // One prop more than the next render will have: no comparison calls it equal.
    fiber.memoizedProps = { ...fiber.memoizedProps, [MARK]: true };
    if (fiber.tag === 14) {
      return;
    }
    let state: (() => void) | null = null;
    for (let hook = fiber.memoizedState; hook && "queue" in hook; hook = hook.next) {
      const { memoizedState: held, queue } = hook;
      if (queue === null) {
        // `useMemo` and `useCallback` hold [value, deps].
        if (!Array.isArray(held) || held.length !== 2 || !Array.isArray(held[1])) {
          continue;
        }
        const kept = held[0] as { dispose?: unknown } | null;
        if (typeof kept === "object" && typeof kept?.dispose === "function") {
          stores += held[1].length > 0 ? 1 : 0;
        } else {
          held[1] = (held[1] as unknown[]).map(() => ({}));
        }
      } else if (!state && typeof queue.dispatch === "function" && queue.lastRenderedReducer) {
        const { dispatch } = queue;
        state = () => {
          // Without this React compares first and drops a no-op update.
          queue.lastRenderedReducer = null;
          dispatch((same: unknown) => same);
        };
      }
    }
    if (state) {
      wake.push(state);
    }
  });
  wake.forEach((one) => one());

  return {
    components,
    stores,
    missed: () => {
      const names: string[] = [];
      visit(root.current, (fiber) => {
        if (fiber.memoizedProps && MARK in fiber.memoizedProps) {
          names.push(fiber.type?.displayName ?? fiber.type?.name ?? fiber.type?.type?.name ?? "?");
        }
      });
      return names;
    },
  };
}

/** A repeatable source of chance (mulberry32), so a failing seed can be replayed. */
export function seeded(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    int: (below: number) => Math.floor(next() * below),
    chance: (of: number) => next() < of,
    pick: <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)]!,
  };
}
