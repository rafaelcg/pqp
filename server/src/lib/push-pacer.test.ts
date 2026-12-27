import { describe, expect, it } from "vitest";
import {
  createPushPacer,
  URGENT_FANOUT_SIZE,
  type PushSend,
} from "./push-pacer.js";

const BULK = URGENT_FANOUT_SIZE + 1;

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
    const pacer = createPushPacer({ perOrigin: 1, urgentReserve: 0 });
    let sent = 0;
    await expect(
      pacer.run(
        sends(3, "a", async (index) => {
          sent += 1;
          if (index === 0) {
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
    const pacer = createPushPacer({ perOrigin: 5, urgentReserve: 0 });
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

  it("does not queue a small fan-out or a call behind a full big one", async () => {
    const pacer = createPushPacer({ perOrigin: 5, urgentReserve: 5 });
    const vendor = deferred();
    void pacer.run(sends(100, "a", vendor.send));
    await turns();
    expect(vendor.waiting).toHaveLength(5);

    void pacer.run(sends(1, "a", vendor.send));
    await turns();
    expect(vendor.waiting).toHaveLength(6);

    void pacer.run(sends(BULK, "a", vendor.send), { urgent: true });
    await turns();
    expect(vendor.waiting).toHaveLength(10);
  });

  it("gives big fan-outs turns instead of finishing the first one first", async () => {
    const pacer = createPushPacer({ perOrigin: 1, urgentReserve: 0 });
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
    const pacer = createPushPacer({ perOrigin: 10, urgentReserve: 0, total: 12 });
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
});
