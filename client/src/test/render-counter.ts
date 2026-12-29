/**
 * Counts which components React really rendered, by name.
 *
 * IMPORT THIS BEFORE `react-dom`: React looks for the devtools hook once, when
 * it loads. A component counts when it did work in a commit (a memoized one
 * that was skipped does not), which is what a render-count test needs to know
 * and what a counter inside a mocked child cannot see.
 */
type Fiber = {
  tag: number;
  flags: number;
  type: { name?: string; displayName?: string; type?: { name?: string } } | null;
  alternate: Fiber | null;
  child: Fiber | null;
  sibling: Fiber | null;
};

let counts: Record<string, number> = {};

function walk(fiber: Fiber | null) {
  for (let node = fiber; node; node = node.sibling) {
    const before = node.alternate;
    // Function component, forwardRef, and the two shapes of memo.
    const component = [0, 11, 14, 15].includes(node.tag);
    if (component && (!before || node.flags & 1)) {
      const name = node.type?.name || node.type?.type?.name || node.type?.displayName;
      if (name) {
        counts[name] = (counts[name] ?? 0) + 1;
      }
    }
    // Same child pointer: React skipped everything under here.
    if (!before || node.child !== before.child) {
      walk(node.child);
    }
  }
}

(globalThis as Record<string, unknown>).__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
  supportsFiber: true,
  renderers: new Map(),
  inject: () => 1,
  checkDCE() {},
  onScheduleFiberRoot() {},
  onCommitFiberUnmount() {},
  onPostCommitFiberRoot() {},
  onCommitFiberRoot(_id: number, root: { current: Fiber }) {
    walk(root.current);
  },
};

/** What `run` made React render: component name to number of renders. */
export function rendersDuring(run: () => void): Record<string, number> {
  counts = {};
  run();
  return counts;
}
