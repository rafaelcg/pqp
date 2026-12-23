/**
 * THE PHONE'S BACK, for a screen that is not an address.
 *
 * The app writes every selection over the current history entry (`syncRoute`
 * replaces), so on a phone the back button, the Android back gesture and
 * Safari's edge swipe all left pqp, whatever was open. While a phone surface
 * wants Back for itself it holds ONE extra entry: Back takes that entry off
 * and the surface is told, and a surface that goes away on its own takes its
 * entry off too.
 *
 * The entry is written straight to `window.history`, with the router's own
 * state copied and its `idx` one higher. The router needs no push: it reads
 * the index off the entry, so its later replaces and pops stay right, and
 * nothing re-renders. The index is also how the entry is recognised, because
 * a replace on top of it keeps the index and drops any mark of ours.
 *
 * THE ENTRY UNDER OURS IS STALE. A channel picked while ours was held was
 * written over ours only, so the address underneath is the one from before.
 * It is corrected in the same event that lands on it, before the router (and
 * the deep-link effect behind it) reads the address: `lib/pop-first.ts`.
 */
export interface PhoneBackEnv {
  history: Pick<History, "state" | "pushState" | "replaceState" | "back">;
  /** The address bar now: path, query and hash. */
  address: () => string;
  /** The path the app last wrote for its own selection (`routeRef`), or "". */
  routed: () => string;
  /** Back was pressed on the entry we held. */
  onBack: () => void;
  /**
   * Where the held entry's index survives a reload. The entry does, and a
   * second one on top of it would be a Back that does nothing.
   */
  memory?: { read(): number | null; write(held: number | null): void };
}

export interface PhoneBack {
  /** Hold an entry, or let it go. */
  set(active: boolean): void;
  /** `popstate`, ahead of the router. */
  onPop(): void;
}

export function createPhoneBack(env: PhoneBackEnv): PhoneBack {
  let active = false;
  /** The index of the entry we hold, or null. */
  let held: number | null = null;
  const hold = (next: number | null) => {
    held = next;
    env.memory?.write(next);
  };
  /** Our own `back()` is on its way. */
  let leaving = false;
  /** Where things stood when the entry was made. */
  let from = { address: "", routed: "" };

  const index = (): number => {
    const idx = (env.history.state as { idx?: unknown } | null)?.idx;
    return typeof idx === "number" ? idx : 0;
  };

  const settle = () => {
    if (active && held === null) {
      const before = env.memory?.read() ?? null;
      if (before !== null && before === index()) {
        // The same entry, after a reload: what is under it is only known to
        // be older, so whatever the app has routed by then wins.
        held = before;
        from = { address: "", routed: "" };
        return;
      }
      hold(index() + 1);
      from = { address: env.address(), routed: env.routed() };
      env.history.pushState({ ...(env.history.state ?? {}), idx: index() + 1 }, "");
    } else if (!active && held !== null) {
      // Something else pushed on top (a Jam's song): popping ours would take
      // theirs off. Leave it, at the cost of one Back that does nothing.
      const ours = index() === held;
      hold(null);
      if (ours) {
        leaving = true;
        env.history.back();
      }
    }
  };

  /** The entry we landed on, told what the app has on screen. */
  const correctAddress = () => {
    const routed = env.routed();
    const want = routed && routed !== from.routed ? routed : from.address;
    if (want && env.address() !== want) {
      env.history.replaceState(env.history.state, "", want);
    }
  };

  return {
    set(next) {
      if (active === next) {
        return;
      }
      active = next;
      // Mid-traversal the current entry is about to change: wait for it.
      if (!leaving) {
        settle();
      }
    },
    onPop() {
      if (leaving) {
        leaving = false;
        correctAddress();
        settle();
        return;
      }
      if (held !== null && index() < held) {
        // Let go: the caller says again whether it still wants Back.
        hold(null);
        active = false;
        correctAddress();
        env.onBack();
      }
    },
  };
}
