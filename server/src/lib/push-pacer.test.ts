import { describe, expect, it } from "vitest";
import {
  createPushPacer,
  SMALL_FANOUT_SIZE,
  type PushSend,
} from "./push-pacer.js";

const BULK = SMALL_FANOUT_SIZE + 1;

function deferred() {
  const waiting: (() => void)[] = [];
  return {
    waiting,
    send: () => new Promise<void>((resolve) => waiting.push(resolve)),
    answer(count = waiting.length) {
      for (const resolve of waiting.splice(0, count)) {
        resolve();
      }
    },
  };
}

function sends(
  count: number,
  origin: string,
  send: (index: number) => Promise<void>,
): PushSend[] {
  return Array.from({ length: count }, (_, index) => ({
    origin,
    send: () => send(index),
  }));
}

const turns = async (count = 20) => {
  for (let i = 0; i < count; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
};

describe("push pacer", () => {
  it("lets the event loop run in the middle of a fan-out", async () => {
    const pacer = createPushPacer({ sliceMs: 2 });
    let started = 0;
    let seenByTimer = 0;
    const busy = async () => {
      started += 1;
      const until = performance.now() + 0.5;
      while (performance.now() < until);
    };
    setTimeout(() => (seenByTimer = started), 1);
    await pacer.run(sends(100, "a", busy));
    expect(started).toBe(100);
    expect(seenByTimer).toBeGreaterThan(0);
    expect(seenByTimer).toBeLessThan(100);
  });

  it("resolves only when every send has settled", async () => {
    const pacer = createPushPacer();
    const vendor = deferred();
    let done = false;
    const run = pacer
      .run(sends(3, "a", vendor.send))
      .then(() => (done = true));
    await turns();
    vendor.answer(2);
    await turns();
    expect(done).toBe(false);
    vendor.answer();
    await run;
    expect(done).toBe(true);
  });

  it("rejects like Promise.all and still sends the rest", async () => {
    const pacer = createPushPacer({ perOrigin: 1 });
    let sent = 0;
    await expect(
      pacer.run(
        sends(3, "a", async (index) => {
          sent += 1;
          if (index === 1) {
            throw new Error("boom");
          }
        }),
      ),
    ).rejects.toThrow("boom");
    await turns();
    expect(sent).toBe(3);
    expect(pacer.stats()).toEqual({ origins: 0, inFlight: 0, queued: 0 });
  });

  it("caps unanswered sends per push service and keeps other services moving", async () => {
    const pacer = createPushPacer({ perOrigin: 5 });
    const hanging = deferred();
    let others = 0;
    void pacer.run(sends(BULK, "slow", hanging.send));
    await pacer.run(
      sends(BULK, "fast", async () => {
        others += 1;
      }),
    );
    expect(others).toBe(BULK);
    expect(hanging.waiting).toHaveLength(5);
    expect(pacer.stats().queued).toBe(BULK - 5);
    hanging.answer();
    await turns();
    expect(hanging.waiting).toHaveLength(5);
  });

  it("gives big fan-outs turns instead of finishing the first one first", async () => {
    const pacer = createPushPacer({ perOrigin: 1 });
    const order: string[] = [];
    const note = (name: string) => async () => {
      order.push(name);
    };
    await Promise.all([
      pacer.run(sends(BULK, "a", note("first"))),
      pacer.run(sends(BULK, "a", note("second"))),
    ]);
    expect(order.slice(0, 4)).toEqual(["first", "second", "first", "second"]);
    expect(order).toHaveLength(BULK * 2);
  });

  it("holds the ceiling across push services", async () => {
    const pacer = createPushPacer({ perOrigin: 10, total: 12 });
    const vendor = deferred();
    void pacer.run(sends(BULK, "a", vendor.send));
    void pacer.run(sends(BULK, "b", vendor.send));
    await turns();
    expect(vendor.waiting).toHaveLength(12);
    while (pacer.stats().queued > 0 || vendor.waiting.length > 0) {
      vendor.answer();
      await turns(2);
    }
    expect(pacer.stats()).toEqual({ origins: 0, inFlight: 0, queued: 0 });
  });

  it("survives a send that throws before returning a promise", async () => {
    const pacer = createPushPacer({ perOrigin: 1 });
    const sent: number[] = [];
    await expect(
      pacer.run(
        sends(5, "a", (index) => {
          sent.push(index);
          if (index === 2) {
            throw new Error("sync");
          }
          return Promise.resolve();
        }),
      ),
    ).rejects.toThrow("sync");
    await turns();
    expect(sent).toEqual([0, 1, 2, 3, 4]);
    expect(pacer.stats()).toEqual({ origins: 0, inFlight: 0, queued: 0 });
  });

  it("frees the slot of a send that never settles", async () => {
    const pacer = createPushPacer({ perOrigin: 2, maxSendMs: 20 });
    const sent: number[] = [];
    let late: (() => void) | undefined;
    await pacer.run(
      sends(6, "a", (index) => {
        sent.push(index);
        return new Promise<void>((resolve) => {
          if (index === 0) {
            late = resolve;
          }
          if (index > 1) {
            resolve();
          }
        });
      }),
    );
    expect(sent).toEqual([0, 1, 2, 3, 4, 5]);
    // An answer after it was given up on changes nothing.
    late?.();
    await turns();
    expect(pacer.stats()).toEqual({ origins: 0, inFlight: 0, queued: 0 });
  });
});
