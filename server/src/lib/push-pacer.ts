/**
 * How fast a push fan-out may START its sends.
 *
 * Each send does synchronous work before it touches the network (RFC 8291
 * encryption, a VAPID signature), so starting a whole fan-out in one
 * `Promise.all` held the event loop for the length of the fan-out: about a
 * second for 3,000 subscriptions, during which nothing else in the process ran.
 *
 * ONE pacer for the process, because many fan-outs run at once:
 *  - sends start in slices of a few milliseconds, with a `setImmediate` between
 *    slices, so sockets and timers are served in the gaps. A time slice rather
 *    than a count, so a slower CPU yields just as often;
 *  - the pacer never waits for a send to answer before starting the next one;
 *  - at most `perOrigin` sends to one push service are unanswered at a time, so
 *    one slow or hanging vendor queues its own pushes and nobody else's;
 *  - urgent sends (a call, or a fan-out to a handful of devices) go first and
 *    have `urgentReserve` slots of their own, so they never queue behind a big
 *    fan-out;
 *  - big fan-outs take turns, one send each.
 */

export interface PushPacerOptions {
  /** How long one slice may keep starting sends before yielding. */
  sliceMs?: number;
  /** Unanswered sends allowed per push service before bulk sends queue. */
  perOrigin?: number;
  /** Extra slots that only urgent sends may use. */
  urgentReserve?: number;
  /** Unanswered sends allowed across every push service. */
  total?: number;
}

export interface PushSend {
  /** Which push service this goes to: an origin, or the leg's name. */
  origin: string;
  /** Must settle: the transports time out. */
  send: () => Promise<void>;
}

/** A fan-out this small is a person or a few, never a broadcast. */
export const URGENT_FANOUT_SIZE = 20;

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
  urgent: Fifo;
  /** One queue per big fan-out, served round robin. */
  bulk: Fifo[];
}

export function createPushPacer(options: PushPacerOptions = {}) {
  const sliceMs = options.sliceMs ?? 4;
  const perOrigin = options.perOrigin ?? 1000;
  const urgentReserve = options.urgentReserve ?? 100;
  const total = options.total ?? 3000;
  let allInFlight = 0;
  const origins = new Map<string, Origin>();
  let scheduled = false;

  function schedule(): void {
    if (!scheduled) {
      scheduled = true;
      setImmediate(drain);
    }
  }

  function takeNext(): [Origin, Pending] | null {
    for (const origin of origins.values()) {
      if (
        origin.urgent.size > 0 &&
        origin.inFlight < perOrigin + urgentReserve &&
        allInFlight < total + urgentReserve
      ) {
        return [origin, origin.urgent.shift()];
      }
    }
    for (const [key, origin] of origins) {
      const queue = origin.bulk[0];
      if (queue && origin.inFlight < perOrigin && allInFlight < total) {
        const item = queue.shift();
        origin.bulk.shift();
        if (queue.size > 0) {
          origin.bulk.push(queue);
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
    const settled = (): void => {
      origin.inFlight -= 1;
      allInFlight -= 1;
      // Endpoints are whatever a browser registered, so an idle origin is
      // forgotten rather than kept for the life of the process.
      if (
        origin.inFlight === 0 &&
        origin.urgent.size === 0 &&
        origin.bulk.length === 0
      ) {
        origins.delete(origin.key);
      }
      // Any queue may have been waiting on the ceiling this send was under.
      if (origins.size > 0) {
        schedule();
      }
    };
    let result: Promise<void>;
    try {
      result = item.send();
    } catch (error) {
      result = Promise.reject(error);
    }
    result.then(
      () => {
        settled();
        item.resolve();
      },
      (error: unknown) => {
        settled();
        item.reject(error);
      },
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
    run(sends: readonly PushSend[], { urgent = false } = {}): Promise<void> {
      const first = urgent || sends.length <= URGENT_FANOUT_SIZE;
      const own = new Map<Origin, Fifo>();
      const all = sends.map(
        (send) =>
          new Promise<void>((resolve, reject) => {
            let origin = origins.get(send.origin);
            if (!origin) {
              origin = {
                key: send.origin,
                inFlight: 0,
                urgent: new Fifo(),
                bulk: [],
              };
              origins.set(send.origin, origin);
            }
            const pending = { ...send, resolve, reject };
            if (first) {
              origin.urgent.push(pending);
              return;
            }
            let queue = own.get(origin);
            if (!queue) {
              queue = new Fifo();
              own.set(origin, queue);
              origin.bulk.push(queue);
            }
            queue.push(pending);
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
        queued += origin.urgent.size;
        for (const queue of origin.bulk) {
          queued += queue.size;
        }
      }
      return { origins: origins.size, inFlight: allInFlight, queued };
    },
  };
}
