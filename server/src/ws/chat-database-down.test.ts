import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { WebSocket } from "ws";

/**
 * A CHAT SEND WHILE THE DATABASE GOES AWAY, at every point it can.
 *
 * Two promises (CLAUDE.md pitfall 17): a send that was not stored is answered
 * with `message-rejected` / `database-unavailable`, and a send that WAS stored
 * is never answered that way, because the person sends it again. The first was
 * broken by one read, the timeout gate, that ran outside the catch; the second
 * by one read that ran after the COMMIT. So this does not test the reads
 * somebody remembered: it fails query number 1, then 2, and so on until the
 * send gets through untouched, and checks both promises each time.
 *
 * Real Postgres: whether a row landed is the whole question.
 */

const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;
if (DATABASE_URL) {
  process.env.DATABASE_URL = DATABASE_URL;
}

/**
 * The link card a send starts and does not wait for. The page is answered here
 * and not by the network, and each job is kept so the test can wait for its
 * end: one that finished after the breaker had been reset opened it again under
 * the next check.
 */
const cards: Promise<unknown>[] = [];
vi.mock("../lib/safe-fetch.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/safe-fetch.js")>()),
  safeFetch: async (url: string) => ({
    statusCode: 200,
    headers: { "content-type": "text/html" },
    body: Buffer.from("<title>Oi</title>"),
    finalUrl: url,
  }),
}));
vi.mock("../services/embeds.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/embeds.js")>();
  return {
    ...actual,
    fetchAndCacheEmbed: (url: string) => {
      const card = actual.fetchAndCacheEmbed(url);
      cards.push(card);
      return card;
    },
  };
});

type Fault =
  /** The query runs, its reply is lost: the seconds before the breaker opens. */
  | "reply-lost"
  /** The breaker opens right after the query, so the next one is refused. */
  | "breaker-opens";

let fault: { kind: Fault; at: number } | null = null;
let queries = 0;
let struck = "";

// Under everything `db.ts` wraps, and before the pool makes its first client.
const realQuery = pg.Client.prototype.query as (...args: unknown[]) => unknown;
(pg.Client.prototype as unknown as { query: unknown }).query = function (
  this: pg.Client,
  ...args: unknown[]
) {
  if (!fault) {
    return realQuery.apply(this, args);
  }
  queries += 1;
  if (queries !== fault.at) {
    return realQuery.apply(this, args);
  }
  struck = String(args[0]).trim();
  const { kind } = fault;
  const settle = () => {
    if (kind === "breaker-opens") {
      forceDbBreakerStateForTests("open");
      return null;
    }
    return new Error("Query read timeout");
  };
  const callback = args.at(-1);
  if (typeof callback === "function") {
    return realQuery.call(this, ...args.slice(0, -1), (error: unknown, result: unknown) => {
      const lost = settle();
      callback(lost ?? error, lost ? undefined : result);
    });
  }
  return (realQuery.apply(this, args) as Promise<unknown>).then((result) => {
    const lost = settle();
    if (lost) throw lost;
    return result;
  });
};

const { closePool, forceDbBreakerStateForTests, getPool, initDb, resetDbBreakerForTests } =
  await import("../db.js");
const { upsertUser } = await import("../services/users.js");
const { createServer, createChannel } = await import("../services/servers.js");
const { issueTimeout } = await import("../services/sanctions.js");
const { handleChatMessage, resetChatRateLimits } = await import("./chat.js");

type User = Awaited<ReturnType<typeof upsertUser>>;
type Frame = { type: string; nonce?: string; reason?: string };

const settleBackground = async () => {
  await new Promise((done) => setTimeout(done, 25));
  await Promise.allSettled(cards.splice(0));
};

async function send(user: User, channelId: string, extra: Record<string, unknown> = {}) {
  resetChatRateLimits();
  const nonce = randomUUID();
  const frames: Frame[] = [];
  const socket = {
    readyState: 1,
    send: (raw: string) => frames.push(JSON.parse(raw) as Frame),
    on: () => {},
  } as unknown as WebSocket;
  let threw = false;
  await handleChatMessage(
    { socket, user },
    { type: "message-create", channelId, body: `oi https://example.com/${nonce}`, nonce, ...extra },
  ).catch(() => {
    threw = true;
  });
  return { nonce, threw, answers: frames.filter((frame) => frame.nonce === nonce) };
}

async function isStored(nonce: string): Promise<boolean> {
  const found = await getPool().query(`SELECT 1 FROM messages WHERE nonce = $1`, [nonce]);
  return found.rows.length > 0;
}

describeDb("a chat send while the database goes away", () => {
  let owner: User;
  let member: User;
  let serverId: string;
  let channelId: string;

  beforeAll(async () => {
    await initDb();
    await getPool().query(`TRUNCATE users RESTART IDENTITY CASCADE`);
    owner = await upsertUser({ clerkId: "clerk_dbdown_owner", displayName: "Owner", avatarUrl: null });
    member = await upsertUser({ clerkId: "clerk_dbdown_member", displayName: "Member", avatarUrl: null });
    serverId = (await createServer("Queda", owner.id)).server.id;
    await getPool().query(
      `INSERT INTO server_members (server_id, user_id, role) VALUES ($1, $2, 'member')`,
      [serverId, member.id],
    );
    channelId = (await createChannel(serverId, "geral", "text")).id;
  });

  afterEach(() => {
    fault = null;
    resetDbBreakerForTests();
  });

  afterAll(async () => {
    await closePool();
  });

  it("is refused at once with the breaker open, and goes through when it closes", async () => {
    forceDbBreakerStateForTests("open");
    const refused = await send(member, channelId);
    expect(refused.answers).toEqual([
      expect.objectContaining({ type: "message-rejected", reason: "database-unavailable" }),
    ]);
    resetDbBreakerForTests();
    expect(await isStored(refused.nonce)).toBe(false);

    const sent = await send(member, channelId);
    expect(sent.answers.map((frame) => frame.type)).toEqual(["message-broadcast"]);
  });

  const shapes: [string, Record<string, unknown>][] = [
    ["a message", {}],
    ["a poll", { body: "", poll: { question: "Qual?", options: ["a", "b"] } }],
  ];
  for (const kind of ["reply-lost", "breaker-opens"] as const) {
    for (const [name, extra] of shapes) {
      it(`${name}, ${kind}: answered truthfully whichever query it strikes`, async () => {
        let at = 1;
        let refusals = 0;
        let sent = 0;
        let cardStruck = false;
        for (; ; at += 1) {
          expect(at, "the send never got through").toBeLessThan(80);
          queries = 0;
          struck = "";
          fault = { kind, at };
          const result = await send(member, channelId, extra);
          await settleBackground();
          fault = null;
          resetDbBreakerForTests();
          if (struck === "") {
            break;
          }

          cardStruck ||= struck.startsWith("INSERT INTO link_embeds");
          const where = `${kind} at query ${at}: ${struck.slice(0, 80)}`;
          const stored = await isStored(result.nonce);
          // Nor may the failed send leave a connection inside its transaction
          // for the next borrower.
          // Polled: a destroyed connection takes a moment to go away.
          await expect
            .poll(async () => {
              const open = await getPool().query(
                `SELECT 1 FROM pg_stat_activity
                  WHERE datname = current_database() AND state LIKE 'idle in transaction%'`,
              );
              return open.rows.length;
            }, { message: where })
            .toBe(0);
          const types = result.answers.map((frame) => `${frame.type}:${frame.reason ?? ""}`);
          if (!stored) {
            refusals += 1;
            expect(types, where).toEqual(["message-rejected:database-unavailable"]);
          } else if (kind === "reply-lost" && struck === "COMMIT") {
            // Nobody can know. Silence is the one honest answer: the client's
            // own timer runs out and its retry carries the same nonce.
            expect(types, where).toEqual([]);
          } else {
            sent += 1;
            expect(types, where).toEqual(["message-broadcast:"]);
          }
        }
        // Both halves were reached, or this proved nothing.
        expect(refusals).toBeGreaterThan(5);
        expect(sent).toBeGreaterThan(0);
        // A poll has no link in it.
        expect(cardStruck).toBe(name === "a message");
      });
    }
  }

  it("never lets a timed-out person through because their timeout could not be read", async () => {
    await issueTimeout({ serverId, userId: member.id, issuedBy: owner.id, minutes: 10 });
    queries = 0;
    fault = { kind: "reply-lost", at: 1 };
    const during = await send(member, channelId);
    fault = null;
    expect(struck).toContain("member_timeouts");
    expect(during.answers).toEqual([
      expect.objectContaining({ type: "message-rejected", reason: "database-unavailable" }),
    ]);
    expect(await isStored(during.nonce)).toBe(false);

    const after = await send(member, channelId);
    expect(after.answers).toEqual([]);
    expect(await isStored(after.nonce)).toBe(false);
  });
});
