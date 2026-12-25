import { ownRequest } from "../lib/pool-hold.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * A request that holds a pooled connection never waits for a second one.
 *
 * 22 simultaneous first invite joins against production's 22 connections used
 * to deadlock the pool: each held its transaction's client and asked for
 * another to stamp the funnel step, until `connectionTimeoutMillis`. Same code
 * shape in community joins, server creation and elsewhere. Every case here
 * sends far more requests at once than the pool has connections.
 */

const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;
if (DATABASE_URL) {
  process.env.DATABASE_URL = DATABASE_URL;
}
// Read when the pool is first built, which is after this.
process.env.PG_POOL_MAX = "3";

const AT_ONCE = 24;

const { getPool, initDb, closePool } = await import("../db.js");
const { upsertUser } = await import("./users.js");
const { createServer } = await import("./servers.js");
const { createInvite, redeemInvite } = await import("./invites.js");
const { joinCommunity } = await import("./communities.js");
const { createMessage } = await import("./messages.js");
const { holdingPoolClient, outsidePoolHold, takeNestedCheckouts } = await import(
  "../lib/pool-hold.js"
);

function atOnce<I, T>(items: I[], fn: (item: I, i: number) => Promise<T>): Promise<T[]> {
  return Promise.all(items.map((item, i) => ownRequest(() => fn(item, i))));
}

let serial = 0;
function signUp() {
  serial += 1;
  return upsertUser({
    clerkId: `clerk_pool_${serial}`,
    displayName: `Pool ${serial}`,
    avatarUrl: null,
  });
}

/** One after another, so the setup itself never leans on the pool. */
async function people(count: number) {
  const out = [];
  for (let i = 0; i < count; i += 1) {
    out.push(await signUp());
  }
  return out;
}

async function firstJoins(userIds: string[]): Promise<number> {
  const result = await getPool().query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM user_activation
      WHERE first_join_at IS NOT NULL AND user_id = ANY($1::uuid[])`,
    [userIds],
  );
  return result.rows[0]!.n;
}

describeDb("the pool under more requests than it has connections", () => {
  beforeAll(async () => {
    await initDb();
    await getPool().query(`TRUNCATE users RESTART IDENTITY CASCADE`);
  });

  afterAll(async () => {
    await closePool();
  });

  it("signs everybody up", async () => {
    const users = await atOnce(Array.from({ length: AT_ONCE }), () => signUp());
    expect(new Set(users.map((user) => user.id)).size).toBe(AT_ONCE);
  });

  it("lets everybody redeem an invite, and records each first join", async () => {
    const [owner, ...joiners] = await people(AT_ONCE + 1);
    const { server } = await createServer("Invited", owner!.id);
    const invite = await createInvite(server.id, owner!.id);

    const results = await atOnce(joiners, (user) =>
      redeemInvite(invite.code, user.id),
    );

    expect(results.map((result) => result.serverId)).toEqual(
      joiners.map(() => server.id),
    );
    expect(await firstJoins(joiners.map((user) => user.id))).toBe(AT_ONCE);
  });

  it("lets everybody join a community, and records each first join", async () => {
    const [owner, ...joiners] = await people(AT_ONCE + 1);
    const { server } = await createServer("Public", owner!.id);
    await getPool().query(
      `UPDATE servers SET is_community = TRUE, community_slug = 'pool-public' WHERE id = $1`,
      [server.id],
    );

    const results = await atOnce(joiners, (user) =>
      joinCommunity(server.id, user.id),
    );

    expect(results.every((result) => result.ok)).toBe(true);
    expect(await firstJoins(joiners.map((user) => user.id))).toBe(AT_ONCE);
  });

  it("lets everybody create a server", async () => {
    const owners = await people(AT_ONCE);
    const created = await atOnce(owners, (owner, i) =>
      createServer(`Own ${i}`, owner.id),
    );
    expect(created).toHaveLength(AT_ONCE);
    expect(await firstJoins(owners.map((user) => user.id))).toBe(AT_ONCE);
  });

  it("posts many polls at once", async () => {
    const [owner] = await people(1);
    const { channels } = await createServer("Polls", owner!.id);
    const text = channels.find((channel) => channel.type === "text")!;
    const sent = await atOnce(Array.from({ length: AT_ONCE }), () =>
      createMessage(text.id, owner!, "", null, undefined, undefined, {
        poll: {
          question: "Which?",
          options: ["a", "b"],
          durationSeconds: 3600,
          allowMultiselect: false,
        },
      }),
    );
    expect(sent.every((result) => result?.poll)).toBe(true);
  });
});

/** The guard itself. */
describeDb("noticing a second checkout", () => {
  beforeAll(async () => {
    await initDb();
    takeNestedCheckouts();
  });

  afterAll(async () => {
    await closePool();
  });

  it("counts a query or a connect made while holding, and nothing after release", async () => {
    const client = await getPool().connect();
    try {
      await client.query("SELECT 1");
      expect(holdingPoolClient()).toBe(true);
      expect(takeNestedCheckouts()).toEqual([]);
      await getPool().query("SELECT 1");
      const second = await getPool().connect();
      second.release();
      expect(takeNestedCheckouts()).toHaveLength(2);
    } finally {
      client.release();
    }
    expect(holdingPoolClient()).toBe(false);
    await getPool().query("SELECT 1");
    expect(takeNestedCheckouts()).toEqual([]);
  });

  it("ignores work nobody holding the client waits on", async () => {
    const client = await getPool().connect();
    try {
      await outsidePoolHold(() => getPool().query("SELECT 1"));
      expect(takeNestedCheckouts()).toEqual([]);
    } finally {
      client.release();
    }
  });

  /** One transaction, and one query once it has given its connection back. */
  async function transaction(ms: number, inside?: () => Promise<unknown>) {
    const client = await getPool().connect();
    try {
      await client.query("BEGIN");
      await new Promise((resolve) => setTimeout(resolve, ms));
      await inside?.();
      await client.query("COMMIT");
    } finally {
      client.release();
    }
    await getPool().query("SELECT 1");
  }

  it("does not mix up what one caller starts side by side", async () => {
    const reads = async () => {
      await getPool().query("SELECT 1");
      await new Promise((resolve) => setTimeout(resolve, 20));
      await getPool().query("SELECT 1");
    };
    // The short one finishes, and queries, while the long one still holds.
    await Promise.all([transaction(60), transaction(1), reads()]);
    void transaction(30);
    await reads();
    expect(takeNestedCheckouts()).toEqual([]);
  });

  it("still finds the one of them that nests", async () => {
    await Promise.all([
      transaction(40),
      transaction(1, () => getPool().query("SELECT 1")),
    ]);
    const found = takeNestedCheckouts();
    expect(found).toHaveLength(1);
    expect(found[0]!.holders).toHaveLength(1);
  });

  it("follows a client that a helper opened and handed over", async () => {
    const open = async () => {
      const client = await getPool().connect();
      await client.query("BEGIN");
      return client;
    };
    const client = await open();
    await client.query("SELECT 1");
    await getPool().query("SELECT 1");
    await client.query("COMMIT");
    client.release();
    expect(takeNestedCheckouts()).toHaveLength(1);
  });

  it("does not blame one request for what another is holding", async () => {
    const holder = ownRequest(async () => {
      const client = await getPool().connect();
      await new Promise((resolve) => setTimeout(resolve, 50));
      client.release();
    });
    const other = ownRequest(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      await getPool().query("SELECT 1");
    });
    await Promise.all([holder, other]);
    expect(takeNestedCheckouts()).toEqual([]);
  });
});
