import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Which pushes are paced (`lib/push-pacer.ts`) and which start directly, seen
 * through the real fan-out: a real database, the web-push library stubbed.
 */

const vendor = vi.hoisted(() => ({
  signed: 0,
  refuseNext: null as number | null,
  requests: [] as { endpoint: string; authorization?: string; timeout?: number }[],
}));

vi.mock("web-push", () => ({
  getVapidHeaders: () => ({ Authorization: `vapid ${(vendor.signed += 1)}` }),
  sendNotification: async (
    subscription: { endpoint: string },
    _payload: string,
    options: { headers?: { Authorization?: string }; timeout?: number },
  ) => {
    vendor.requests.push({
      endpoint: subscription.endpoint,
      authorization: options.headers?.Authorization,
      timeout: options.timeout,
    });
    const statusCode = vendor.refuseNext;
    vendor.refuseNext = null;
    if (statusCode) {
      throw Object.assign(new Error("refused"), { statusCode });
    }
  },
}));

const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

if (DATABASE_URL) {
  process.env.DATABASE_URL = DATABASE_URL;
}

const { getPool, initDb, closePool } = await import("../db.js");
const { upsertUser } = await import("./users.js");
const {
  sendCallPush,
  sendChannelSessionReminderPush,
  setLiveSocketProbeForTests,
  setPushSenderForTests,
} = await import("./push.js");

describeDb("which pushes are paced", () => {
  let users: string[];

  const remind = (count: number) =>
    sendChannelSessionReminderPush({
      userIds: users.slice(0, count),
      channelId: randomUUID(),
      title: "party",
      kind: "live",
    });

  /** Each send burns a millisecond, so a paced fan-out needs many slices. */
  function slowToStart() {
    const sent: { endpoint: string; paced: boolean }[] = [];
    setPushSenderForTests(async (subscription, _payload, _config, delivery) => {
      sent.push({ endpoint: subscription.endpoint, paced: delivery.paced === true });
      const until = performance.now() + 1;
      while (performance.now() < until);
    });
    return sent;
  }

  beforeAll(async () => {
    await initDb();
    await getPool().query(`TRUNCATE users RESTART IDENTITY CASCADE`);
    users = [];
    for (let i = 0; i < 40; i += 1) {
      const user = await upsertUser({ clerkId: `clerk_p${i}`, displayName: `p${i}`, avatarUrl: null });
      users.push(user.id);
      await getPool().query(
        `INSERT INTO push_subscriptions (user_id, platform, endpoint, p256dh, auth)
         VALUES ($1, 'web', $2, 'p', 'a')`,
        [user.id, `https://push.example.test/${i}`],
      );
    }
  });

  afterAll(async () => {
    await closePool();
  });

  beforeEach(() => {
    vendor.signed = 0;
    vendor.refuseNext = null;
    vendor.requests = [];
    process.env.VAPID_PUBLIC_KEY = `public-${randomUUID()}`;
    process.env.VAPID_PRIVATE_KEY = "test-private-key";
    process.env.VAPID_SUBJECT = "mailto:push@example.test";
    setLiveSocketProbeForTests(() => false);
  });

  afterEach(() => {
    setPushSenderForTests(null);
    setLiveSocketProbeForTests(null);
    delete process.env.PUSH_FANOUT_PACING;
    delete process.env.VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
    delete process.env.VAPID_SUBJECT;
  });

  it("sends a small fan-out and a call exactly as before", async () => {
    await remind(20);
    await sendCallPush({
      conversationId: randomUUID(),
      kind: "group",
      rungUserIds: users,
      callerName: "Ana",
    });
    expect(vendor.requests).toHaveLength(60);
    expect(vendor.signed).toBe(0);
    for (const request of vendor.requests) {
      expect(request.authorization).toBeUndefined();
      expect(request.timeout).toBeUndefined();
    }
  });

  it("paces a large one, and loses or repeats nothing when the flag flips mid-queue", async () => {
    const sent = slowToStart();
    const first = remind(40);
    await vi.waitFor(() => expect(sent.length).toBeGreaterThan(0), { interval: 1 });
    expect(sent.length).toBeLessThan(40);
    process.env.PUSH_FANOUT_PACING = "off";
    const second = remind(40);
    await Promise.all([first, second]);

    const times = new Map<string, number>();
    for (const { endpoint } of sent) {
      times.set(endpoint, (times.get(endpoint) ?? 0) + 1);
    }
    expect(times.size).toBe(40);
    expect([...times.values()].every((n) => n === 2)).toBe(true);
    // The queued one stayed paced; the one after the flip did not.
    expect(sent.filter((s) => s.paced)).toHaveLength(40);
  });

  it("signs once for a large fan-out and drops a refused header", async () => {
    await remind(40);
    expect(vendor.signed).toBe(1);
    for (const status of [401, 403]) {
      const before = vendor.signed;
      vendor.refuseNext = status;
      // Sends already started keep the header; the next fan-out signs afresh.
      await remind(40);
      await remind(40);
      expect(vendor.signed).toBe(before + 1);
      expect(vendor.requests.at(-1)!.authorization).toBe(`vapid ${before + 1}`);
    }
  });
});
