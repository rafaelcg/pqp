import { createServer as createHttpServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { WebSocket } from "ws";

/**
 * `auth_profile_background_refresh`: somebody who already has an account is
 * answered before Clerk is. Each case here is one of the rules in `clerk.ts`
 * ("WHAT KEEPS THAT SAFE"), on a real Postgres with only Clerk faked.
 */

const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;
if (DATABASE_URL) {
  process.env.DATABASE_URL = DATABASE_URL;
}
delete process.env.DEV_AUTH_BYPASS;
process.env.CLERK_SECRET_KEY = "sk_test_not_a_real_key";

const FLAG = "AUTH_PROFILE_BACKGROUND_REFRESH";

const stubs = vi.hoisted(() => ({
  getUser: vi.fn(),
  deleteUser: vi.fn(),
  duringAgeGate: null as null | (() => void),
}));

vi.mock("@clerk/backend", () => ({
  createClerkClient: () => ({
    users: { getUser: stubs.getUser, deleteUser: stubs.deleteUser },
  }),
  // The token in these tests is `good:<clerk id>`; anything else is refused.
  verifyToken: async (token: string) => {
    if (!token.startsWith("good:")) {
      throw new Error("bad signature");
    }
    return { sub: token.slice(5) };
  },
}));

vi.mock("../services/age-gate.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../services/age-gate.js")>();
  return {
    ...real,
    getAgeGateStatus: async (userId: string) => {
      const status = await real.getAgeGateStatus(userId);
      stubs.duringAgeGate?.();
      return status;
    },
  };
});

const { getPool, initDb, closePool, forceDbBreakerStateForTests, resetDbBreakerForTests, DatabaseUnavailableError } =
  await import("../db.js");
const { upsertUser } = await import("../services/users.js");
const { createServer, updateSsoEmailDomain } = await import("../services/servers.js");
const { deleteAccount } = await import("../services/account.js");
const { handleApi, resetApiRateLimits } = await import("../api/index.js");
const { deleteAuthenticatedSocket, setAuthenticatedSocket } = await import("../ws/sockets.js");
const {
  authCacheSizes,
  authProfileStats,
  clearAuthCaches,
  evictUserAcrossCluster,
  resolveAuthSession,
  sweepAuthCaches,
} = await import("./clerk.js");

const ID = "user_known";
const bearer = (id = ID) => `Bearer good:${id}`;

function clerkUser(domains: string[] = ["acme.com"], imageUrl: string | null = "https://img.test/new.png") {
  return {
    fullName: "Clerk Name",
    username: null,
    imageUrl,
    emailAddresses: domains.map((domain) => ({
      emailAddress: `person@${domain}`,
      verification: { status: "verified" },
    })),
  };
}
const notFound = () => Object.assign(new Error("Not Found"), { status: 404 });

/** Clerk answers when the test says so. */
function heldClerk() {
  let resolve!: (user: ReturnType<typeof clerkUser>) => void;
  let reject!: (error: Error) => void;
  stubs.getUser.mockImplementationOnce(
    () =>
      new Promise((yes, no) => {
        resolve = yes;
        reject = no;
      }),
  );
  return {
    answer: (user = clerkUser()) => resolve(user),
    fail: (error: Error) => reject(error),
  };
}

async function soFar(promise: Promise<unknown>) {
  return Promise.race([
    promise.then(() => "answered"),
    new Promise((done) => setTimeout(() => done("waiting"), 150)),
  ]);
}

async function addPerson(clerkId = ID, domains = ["acme.com"], avatarUrl: string | null = "https://img.test/old.png") {
  const user = await upsertUser({ clerkId, displayName: "Known", avatarUrl, emailDomains: domains });
  await getPool().query(
    `UPDATE users SET age_checked_at = NOW(), age_check_passed = TRUE WHERE id = $1`,
    [user.id],
  );
  return user;
}

async function row(clerkId = ID) {
  const result = await getPool().query<{ email_domains: string[]; version: string }>(
    `SELECT email_domains, xmin::text AS version FROM users WHERE clerk_id = $1`,
    [clerkId],
  );
  return result.rows[0];
}

const settled = () =>
  vi.waitFor(() => expect(authProfileStats()).toMatchObject({ queued: 0, running: 0 }));

describeDb("answering before Clerk does", () => {
  beforeAll(async () => {
    await initDb();
  });
  afterAll(async () => {
    await closePool();
  });
  beforeEach(async () => {
    await getPool().query(`TRUNCATE users RESTART IDENTITY CASCADE`);
    clearAuthCaches();
    resetApiRateLimits();
    process.env[FLAG] = "true";
    stubs.duringAgeGate = null;
    stubs.deleteUser.mockReset().mockResolvedValue({});
    stubs.getUser.mockReset().mockResolvedValue(clerkUser());
  });
  afterEach(() => {
    delete process.env[FLAG];
  });

  it("answers a known account while Clerk is still thinking", async () => {
    const person = await addPerson();
    const clerk = heldClerk();
    const session = await resolveAuthSession(bearer());
    expect(session?.user.id).toBe(person.id);
    expect(session?.ageGate).toBe("passed");
    clerk.answer();
    await settled();
    expect(authCacheSizes().profiles).toBe(1);
    // Remembered now, so the next request is today's warm path.
    await resolveAuthSession(bearer());
    expect(stubs.getUser).toHaveBeenCalledTimes(1);
    expect(authProfileStats().answeredFromAccount).toBe(1);
  });

  it("waits for Clerk with the flag off", async () => {
    process.env[FLAG] = "false";
    await addPerson();
    const clerk = heldClerk();
    const session = resolveAuthSession(bearer());
    expect(await soFar(session)).toBe("waiting");
    clerk.answer();
    expect((await session)?.user.clerk_id).toBe(ID);
  });

  it("answers again after the profile expires, and the refresh is one call", async () => {
    await addPerson();
    await resolveAuthSession(bearer());
    await settled();
    sweepAuthCaches(Date.now() + 60 * 60_000);
    const clerk = heldClerk();
    const all = await Promise.all(Array.from({ length: 50 }, () => resolveAuthSession(bearer())));
    expect(all.every((session) => session?.user.clerk_id === ID)).toBe(true);
    clerk.answer();
    await settled();
    expect(stubs.getUser).toHaveBeenCalledTimes(2);
  });

  it("refuses a token that does not verify, whoever it names", async () => {
    await addPerson();
    expect(await resolveAuthSession(`Bearer forged:${ID}`)).toBeNull();
    expect(stubs.getUser).not.toHaveBeenCalled();
  });

  it("never invents an account for somebody it has not seen", async () => {
    const clerk = heldClerk();
    const session = resolveAuthSession(bearer("user_stranger"));
    expect(await soFar(session)).toBe("waiting");
    clerk.fail(new Error("Clerk is down"));
    expect(await session).toBeNull();
    expect(await row("user_stranger")).toBeUndefined();
  });

  it("still creates a new account from what Clerk says", async () => {
    const session = await resolveAuthSession(bearer("user_new"));
    expect(session?.user.display_name).toBe("Clerk Name");
  });

  it("waits for Clerk when the account's deletion has started", async () => {
    await addPerson();
    await getPool().query(`UPDATE users SET deletion_started_at = NOW() WHERE clerk_id = $1`, [ID]);
    const clerk = heldClerk();
    const session = resolveAuthSession(bearer());
    expect(await soFar(session)).toBe("waiting");
    clerk.fail(notFound());
    expect(await session).toBeNull();
  });

  it("waits for Clerk when the avatar is missing, and fills it in", async () => {
    await addPerson(ID, ["acme.com"], null);
    const session = await resolveAuthSession(bearer());
    expect(session?.user.avatar_url).toBe("https://img.test/new.png");
  });

  it("undoes the early answer when Clerk says there is no such person", async () => {
    const person = await addPerson();
    const other = await addPerson("user_other");
    const closes: string[] = [];
    const socketFor = (name: string) =>
      ({
        readyState: 1,
        send: () => {},
        on: () => {},
        close: (code: number) => closes.push(`${name} ${code}`),
      }) as unknown as WebSocket;
    const theirs = socketFor("theirs");
    const bystander = socketFor("bystander");
    setAuthenticatedSocket(theirs, person);
    setAuthenticatedSocket(bystander, other);
    try {
      const clerk = heldClerk();
      expect(await resolveAuthSession(bearer())).not.toBeNull();
      stubs.getUser.mockRejectedValue(notFound());
      clerk.fail(notFound());
      await vi.waitFor(() => expect(closes).toEqual(["theirs 4003"]));
      // Not let in again from the row, however often they ask.
      for (let i = 0; i < 3; i++) {
        expect(await resolveAuthSession(bearer())).toBeNull();
      }
      expect(authCacheSizes()).toEqual({ profiles: 0, users: 0 });
      expect(authProfileStats().goneAfterAnswer).toBe(1);
    } finally {
      deleteAuthenticatedSocket(theirs);
      deleteAuthenticatedSocket(bystander);
    }
  });

  it("refuses a sign-in whose identity is evicted before it finishes", async () => {
    const person = await addPerson();
    heldClerk();
    stubs.duringAgeGate = () => evictUserAcrossCluster(person.id, ID, "test");
    expect(await resolveAuthSession(bearer())).toBeNull();
  });

  it("a refresh that lands after an eviction is not remembered", async () => {
    const person = await addPerson();
    const clerk = heldClerk();
    await resolveAuthSession(bearer());
    evictUserAcrossCluster(person.id, ID, "test");
    clerk.answer();
    await settled();
    expect(authCacheSizes()).toEqual({ profiles: 0, users: 0 });
  });

  it("a refresh that lands after the account is deleted brings nothing back", async () => {
    const person = await addPerson();
    const clerk = heldClerk();
    await resolveAuthSession(bearer());
    await deleteAccount(person.id, ID);
    stubs.getUser.mockRejectedValue(notFound());
    clerk.answer();
    await settled();
    expect(await row()).toBeUndefined();
    expect(authCacheSizes()).toEqual({ profiles: 0, users: 0 });
    expect(await resolveAuthSession(bearer())).toBeNull();
    expect(await row()).toBeUndefined();
  });

  it("nor when this process never heard about the deletion", async () => {
    await addPerson();
    const clerk = heldClerk();
    await resolveAuthSession(bearer());
    // Deleted by a sibling, and the bus frame was lost.
    await getPool().query(`DELETE FROM users WHERE clerk_id = $1`, [ID]);
    stubs.getUser.mockRejectedValue(notFound());
    clerk.answer();
    await settled();
    sweepAuthCaches(Date.now() + 61_000); // the row it remembered for a minute
    expect(await resolveAuthSession(bearer())).toBeNull();
    expect(await row()).toBeUndefined();
  });

  it("writes changed domains down after a single request, and nothing when they match", async () => {
    await addPerson(ID, ["old.com"]);
    await resolveAuthSession(bearer());
    await vi.waitFor(async () => expect((await row())?.email_domains).toEqual(["acme.com"]));
    await settled();
    const before = (await row())!.version;
    clearAuthCaches();
    await resolveAuthSession(bearer());
    await settled();
    expect((await row())!.version).toBe(before);
  });

  it("fails as an outage and not as a bad sign-in while the database is away", async () => {
    await addPerson();
    forceDbBreakerStateForTests("open");
    try {
      await expect(resolveAuthSession(bearer())).rejects.toBeInstanceOf(DatabaseUnavailableError);
    } finally {
      resetDbBreakerForTests();
    }
  });

  it("lets known people in while Clerk fails, and stops waiting for a silent one", async () => {
    await addPerson();
    stubs.getUser.mockReset().mockReturnValue(new Promise(() => {}));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      expect(await resolveAuthSession(bearer())).not.toBeNull();
      expect(authProfileStats().running).toBe(1);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(authProfileStats()).toMatchObject({ running: 0, queued: 1, failed: 1 });
    } finally {
      vi.useRealTimers();
    }
    expect(await resolveAuthSession(bearer())).not.toBeNull();
  });

  describe("joining a server by email domain", () => {
    let http: Server;
    let baseUrl: string;
    let serverId: string;

    beforeAll(async () => {
      http = createHttpServer((req, res) => {
        void handleApi(req, res, new URL(req.url ?? "/", "http://localhost").pathname);
      });
      await new Promise<void>((done) => http.listen(0, "127.0.0.1", done));
      baseUrl = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
    });
    afterAll(() => new Promise<void>((done) => http.close(() => done())));

    beforeEach(async () => {
      const owner = await addPerson("user_owner");
      serverId = (await createServer("Acme", owner.id)).server.id;
      await updateSsoEmailDomain(serverId, "acme.com");
    });

    /** Slower than the reads a route makes, so only waiting for it helps. */
    const slowClerk = (domains: string[]) =>
      stubs.getUser.mockImplementation(
        () => new Promise((done) => setTimeout(() => done(clerkUser(domains)), 200)),
      );
    const join = () =>
      fetch(`${baseUrl}/api/servers/${serverId}/sso-join`, {
        method: "POST",
        headers: { Authorization: bearer(), "Content-Type": "application/json" },
        body: "{}",
      });
    const available = () =>
      fetch(`${baseUrl}/api/servers/sso-available`, { headers: { Authorization: bearer() } });
    const members = async () =>
      (
        await getPool().query(
          `SELECT 1 FROM server_members m JOIN users u ON u.id = m.user_id
           WHERE m.server_id = $1 AND u.clerk_id = $2`,
          [serverId, ID],
        )
      ).rows.length;

    it("does not trust a domain that was taken away since they were last here", async () => {
      await addPerson(ID, ["acme.com"]);
      slowClerk(["home.test"]);
      const listed = (await (await available()).json()) as { servers: unknown[] };
      expect(listed.servers).toEqual([]);
      clearAuthCaches();
      await getPool().query(`UPDATE users SET email_domains = '{acme.com}' WHERE clerk_id = $1`, [ID]);
      expect((await join()).status).toBe(404);
      expect(await members()).toBe(0);
    });

    it("sees a domain verified since they were last here", async () => {
      await addPerson(ID, ["home.test"]);
      slowClerk(["acme.com"]);
      expect((await join()).status).toBe(200);
      expect(await members()).toBe(1);
      expect(stubs.getUser).toHaveBeenCalledTimes(1);
    });

    it("refuses rather than guess when Clerk does not answer", async () => {
      await addPerson(ID, ["acme.com"]);
      stubs.getUser.mockReset().mockRejectedValue(new Error("Clerk is down"));
      expect((await join()).status).toBe(503);
      expect((await available()).status).toBe(503);
      expect(await members()).toBe(0);
    });
  });
});

describeDb("on two instances", () => {
  it("a deletion on one undoes a refresh in flight on the other", async () => {
    process.env[FLAG] = "true";
    const { createMemoryHub } = await import("../lib/bus.js");
    const hub = createMemoryHub();
    const boot = async () => {
      vi.resetModules();
      const bus = await import("../lib/bus.js");
      const db = await import("../db.js");
      const clerk = await import("./clerk.js");
      const account = await import("../services/account.js");
      const users = await import("../services/users.js");
      bus.setBusTransport(bus.createMemoryTransport(hub));
      await db.initDb();
      return { db, clerk, account, users };
    };
    const a = await boot();
    const b = await boot();
    try {
      await a.db.getPool().query(`TRUNCATE users RESTART IDENTITY CASCADE`);
      const person = await a.users.upsertUser({
        clerkId: ID,
        displayName: "Known",
        avatarUrl: "https://img.test/old.png",
        emailDomains: ["acme.com"],
      });
      stubs.duringAgeGate = null;
      stubs.deleteUser.mockReset().mockResolvedValue({});
      stubs.getUser.mockReset();
      const clerk = heldClerk();
      expect(await b.clerk.resolveAuthSession(bearer())).not.toBeNull();
      await a.account.deleteAccount(person.id, ID);
      await vi.waitFor(() => expect(b.clerk.authClusterRelayCounts().evictions).toBe(1));
      stubs.getUser.mockRejectedValue(notFound());
      clerk.answer();
      await vi.waitFor(() => expect(b.clerk.authProfileStats().running).toBe(0));
      expect(b.clerk.authCacheSizes()).toEqual({ profiles: 0, users: 0 });
      expect(await b.clerk.resolveAuthSession(bearer())).toBeNull();
      const left = await a.db.getPool().query(`SELECT 1 FROM users WHERE clerk_id = $1`, [ID]);
      expect(left.rows).toEqual([]);
    } finally {
      delete process.env[FLAG];
      await a.db.closePool();
      await b.db.closePool();
    }
  });
});
