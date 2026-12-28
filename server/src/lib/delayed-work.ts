/**
 * Work that waits on a timer before it touches the database, and that no
 * caller awaits (a coalesced roster or viewer list). The test setup waits for
 * it between tests (`test/setup/settle-detached-work.ts`); nothing in the
 * product reads this. On `globalThis`, because suites that load the server
 * twice have two copies of this module and one set of tables.
 */
const KEY = Symbol.for("pqp.delayedWork");
const holder = globalThis as unknown as Record<symbol, Set<Promise<void>> | undefined>;
const pending = (holder[KEY] ??= new Set<Promise<void>>());

/** `work` must not reject. */
export function trackDelayedWork(work: Promise<void>): void {
  pending.add(work);
  void work.then(() => pending.delete(work));
}

export function pendingDelayedWork(): Set<Promise<void>> {
  return pending;
}
