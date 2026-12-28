/**
 * How fast a LARGE push fan-out may start its sends. Calls and small fan-outs
 * never come here: `services/push.ts` starts those directly.
 *
 * Each send does synchronous work before it touches the network (RFC 8291
 * encryption), so starting a whole fan-out in one `Promise.all` held the event
 * loop for the length of the fan-out, during which nothing else in the process
 * ran.
 *
 * ONE pacer for the process, because several large fan-outs can run at once:
 *  - sends start in slices of a few milliseconds, with a `setImmediate` between
 *    slices, so sockets and timers are served in the gaps. A time slice rather
 *    than a count, so a slower CPU yields just as often;
 *  - the pacer never waits for a send to answer before starting the next one;
 *  - at most `perOrigin` sends to one push service are unanswered at a time, so
 *    one slow or hanging vendor queues its own pushes and nobody else's;
 *  - fan-outs take turns, one send each;
 *  - a send that never settles gives its slot back after `maxSendMs`.
 */

export interface PushPacerOptions {
  /** How long one slice may keep starting sends before yielding. */
  sliceMs?: number;
  /** Unanswered sends allowed per push service. */
  perOrigin?: number;
  /** Unanswered sends allowed across every push service. */
  total?: number;
  /** After this a send is given up on: its slot is freed and it counts as done. */
  maxSendMs?: number;
}

export interface PushSend {
  /** Which push service this goes to: an origin, or the leg's name. */
  origin: string;
  send: () => Promise<void>;
}

/** A fan-out this small is a person or a few, never a broadcast. */
export const SMALL_FANOUT_SIZE = 20;

interface Pending extends PushSend {
  resolve: () => void;
  reject: (error: unknown) => void;
}

/** A plain array with a read index: `shift()` on thousands of entries is O(n). */
class Fifo {
  private items: Pending[] = [];
  private head = 0;

  push(item: Pending): void {
    this.items.push(item);
  }

  get size(): number {
    return this.items.length - this.head;
  }

  shift(): Pending {
    const item = this.items[this.head]!;
    this.head += 1;
    if (this.head === this.items.length) {
      this.items = [];
      this.head = 0;
    }
    return item;
  }
}

interface Origin {
  key: string;
  inFlight: number;
  /** One queue per fan-out, served round robin. */
  queues: Fifo[];
}

export function createPushPacer(options: PushPacerOptions = {}) {
  const sliceMs = options.sliceMs ?? 4;
  const perOrigin = options.perOrigin ?? 3000;
  const total = options.total ?? 6000;
  const maxSendMs = options.maxSendMs ?? 30_000;
  const origins = new Map<string, Origin>();
  let allInFlight = 0;
  let scheduled = false;

  function schedule(): void {
    if (!scheduled) {
      scheduled = true;
      setImmediate(drain);
    }
  }

  function takeNext(): [Origin, Pending] | null {
    if (allInFlight >= total) {
      return null;
    }
    for (const [key, origin] of origins) {
      const queue = origin.queues[0];
      if (queue && origin.inFlight < perOrigin) {
        const item = queue.shift();
        origin.queues.shift();
        if (queue.size > 0) {
          origin.queues.push(queue);
        }
        // Push services take turns too: move this one to the back.
        origins.delete(key);
        origins.set(key, origin);
        return [origin, item];
      }
    }
    return null;
  }

  function start(origin: Origin, item: Pending): void {
    origin.inFlight += 1;
    allInFlight += 1;
    let done = false;
    const finish = (settle: () => void): void => {
      if (done) {
        return;
      }
      done = true;
      clearTimeout(timer);
      origin.inFlight -= 1;
      allInFlight -= 1;
      // Endpoints are whatever a browser registered, so an idle origin is
      // forgotten rather than kept for the life of the process.
      if (origin.inFlight === 0 && origin.queues.length === 0) {
        origins.delete(origin.key);
      }
      // Any queue may have been waiting on the ceiling this send was under.
      if (origins.size > 0) {
        schedule();
      }
      settle();
    };
    const timer = setTimeout(() => finish(item.resolve), maxSendMs);
    timer.unref?.();
    let result: Promise<void>;
    try {
      result = item.send();
    } catch (error) {
      result = Promise.reject(error);
    }
    result.then(
      () => finish(item.resolve),
      (error: unknown) => finish(() => item.reject(error)),
    );
  }

  function drain(): void {
    scheduled = false;
    const deadline = performance.now() + sliceMs;
    do {
      const next = takeNext();
      if (!next) {
        // Empty, or every queue's push service is full: the next answer wakes it.
        return;
      }
      start(...next);
    } while (performance.now() < deadline);
    schedule();
  }

  return {
    /**
     * Queue one fan-out. Resolves when every send has settled, and rejects with
     * the first rejection without stopping the others, as `Promise.all` did.
     */
    run(sends: readonly PushSend[]): Promise<void> {
      const own = new Map<Origin, Fifo>();
      const all = sends.map(
        (send) =>
          new Promise<void>((resolve, reject) => {
            let origin = origins.get(send.origin);
            if (!origin) {
              origin = { key: send.origin, inFlight: 0, queues: [] };
              origins.set(send.origin, origin);
            }
            let queue = own.get(origin);
            if (!queue) {
              queue = new Fifo();
              own.set(origin, queue);
              origin.queues.push(queue);
            }
            queue.push({ ...send, resolve, reject });
          }),
      );
      if (sends.length > 0) {
        schedule();
      }
      return Promise.all(all).then(() => undefined);
    },
    /** Test seam: how many origins are remembered and how much is waiting. */
    stats(): { origins: number; inFlight: number; queued: number } {
      let queued = 0;
      for (const origin of origins.values()) {
        for (const queue of origin.queues) {
          queued += queue.size;
        }
      }
      return { origins: origins.size, inFlight: allInFlight, queued };
    },
  };
}
