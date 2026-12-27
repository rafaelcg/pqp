/**
 * `next`, or `previous` when they say the same thing.
 *
 * A snapshot copies its lists so nobody outside can touch the original, and a
 * copy is a new identity: every memo that receives it runs again for nothing.
 * `depth` is how many levels of arrays and plain records are compared by
 * content; below that, identity decides.
 */
export function reuseEqual<T>(previous: T, next: T, depth = 1): T {
  if (Object.is(previous, next) || depth <= 0) {
    return next;
  }
  if (Array.isArray(previous) && Array.isArray(next)) {
    const kept = next.map((item, index) =>
      reuseEqual(previous[index], item, depth - 1),
    );
    return previous.length === kept.length &&
      kept.every((item, index) => Object.is(item, previous[index]))
      ? previous
      : (kept as T);
  }
  if (isRecord(previous) && isRecord(next)) {
    const kept: Record<string, unknown> = {};
    for (const key of Object.keys(next)) {
      kept[key] = reuseEqual(previous[key], next[key], depth - 1);
    }
    const keys = Object.keys(kept);
    return Object.keys(previous).length === keys.length &&
      keys.every(
        (key) =>
          Object.hasOwn(previous, key) && Object.is(kept[key], previous[key]),
      )
      ? previous
      : (kept as T);
  }
  return next;
}

/** A plain record: not a MediaStream, a Date or a class instance. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}
