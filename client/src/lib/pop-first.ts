/**
 * A `popstate` listener that runs BEFORE the router's.
 *
 * `popstate` is dispatched straight at `window`, where a capture listener is
 * not promised its turn first: Chromium runs them in the order they were
 * added. The router adds its own when it mounts and renders the new address
 * inside it, so anything that has to correct an address first
 * (`phone-back.ts`) must have been listening since before that. `main.tsx`
 * imports this module for that reason and no other.
 */
let handler: (() => void) | null = null;

if (typeof window !== "undefined") {
  window.addEventListener("popstate", () => handler?.(), true);
}

/** One holder at a time; the answer lets go. */
export function onPopFirst(next: () => void): () => void {
  handler = next;
  return () => {
    if (handler === next) {
      handler = null;
    }
  };
}
