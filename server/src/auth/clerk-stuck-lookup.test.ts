import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { WebSocket } from "ws";

/**
 * An account lookup sent before the breaker opened stays in flight until it
 * times out, and everybody else asking about the same person joins it. A
 * joiner asks the database nothing, so the breaker had nothing to refuse and
 * they queued behind the stuck lookup for seconds.
 *
 * The real `clerk.ts` and the real breaker, with `upsertUser` held open by the
 * test. No Postgres: nothing here should reach it.
 */

process.env.DEV_AUTH_BYPASS = "true";

const stubs = vi.hoisted(() => ({ upsertUser: vi.fn(), getAgeGateStatus: vi.fn() }));

vi.mock("../services/users.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/users.js")>()),
  upsertUser: stubs.upsertUser,
}));

vi.mock("../services/age-gate.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/age-gate.js")>()),
  getAgeGateStatus: stubs.getAgeGateStatus,
}));

const { clearAuthCaches, resolveAuthSession } = await import("./clerk.js");
const { DatabaseUnavailableError, forceDbBreakerStateForTests, resetDbBreakerForTests } =
  await import("../db.js");
const { handleApi, resetApiRateLimits } = await import("../api/index.js");
const { handleWsConnection } = await import("../ws/index.js");

const TOKEN = "dev-local-token:stuck";
const BEARER = `Bearer ${TOKEN}`;
const PERSON = { id: "00000000-0000-4000-8000-0000000000aa", clerk_id: "dev_local_user_stuck" };

let answer: (user: typeof PERSON) => void;

/** The first person in: their lookup was sent `ageMs` ago and nothing came back. */
async function startStuckLookup(ageMs = 5_000) {
  // Boxed, or awaiting this helper would wait for the lookup itself.
  const lookup = { leader: resolveAuthSession(BEARER) };
  await vi.waitFor(() => expect(stubs.upsertUser).toHaveBeenCalledTimes(1));
  vi.setSystemTime(Date.now() + ageMs);
  return lookup;
}

/** What a promise has come to by now: a joiner still waiting is "waiting". */
async function soFar(promise: Promise<unknown>) {
  return Promise.race([
    promise.then(
      () => "answered",
      (error: unknown) => error,
    ),
    new Promise((done) => setTimeout(() => done("waiting"), 100)),
  ]);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  clearAuthCaches();
  resetApiRateLimits();
  resetDbBreakerForTests();
  stubs.getAgeGateStatus.mockReset().mockResolvedValue("passed");
  stubs.upsertUser.mockReset().mockReturnValue(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
});

afterEach(() => {
  delete process.env.DB_BREAKER;
  answer(PERSON);
  resetDbBreakerForTests();
  vi.useRealTimers();
});

describe("joining an account lookup that is already in flight", () => {
  it("is shared while the database is answering", async () => {
    const { leader } = await startStuckLookup();
    const joiner = resolveAuthSession(BEARER);
    expect(await soFar(joiner)).toBe("waiting");
    answer(PERSON);
    expect((await joiner)?.user).toBe(PERSON);
    expect((await leader)?.user).toBe(PERSON);
    expect(stubs.upsertUser).toHaveBeenCalledTimes(1);
  });

  it.each(["open", "half-open"] as const)("is refused at once while the breaker is %s", async (state) => {
    await startStuckLookup();
    forceDbBreakerStateForTests(state);
    expect(await soFar(resolveAuthSession(BEARER))).toBeInstanceOf(DatabaseUnavailableError);
    expect(stubs.upsertUser).toHaveBeenCalledTimes(1);
  });

  it("still joins a lookup too young to call stuck", async () => {
    await startStuckLookup(500);
    forceDbBreakerStateForTests("open");
    const joiner = resolveAuthSession(BEARER);
    expect(await soFar(joiner)).toBe("waiting");
    answer(PERSON);
    expect((await joiner)?.user).toBe(PERSON);
  });

  it("leaves whoever joined before the breaker opened on the lookup they joined", async () => {
    const { leader } = await startStuckLookup();
    const early = resolveAuthSession(BEARER);
    expect(await soFar(early)).toBe("waiting");
    forceDbBreakerStateForTests("open");
    expect(await soFar(early)).toBe("waiting");
    answer(PERSON);
    expect((await early)?.user).toBe(PERSON);
    expect((await leader)?.user).toBe(PERSON);
  });

  it("does not touch a person whose account is remembered", async () => {
    const { leader } = await startStuckLookup();
    answer(PERSON);
    await leader;
    forceDbBreakerStateForTests("open");
    expect((await resolveAuthSession(BEARER))?.user).toBe(PERSON);
  });

  it("still waits with DB_BREAKER=off", async () => {
    process.env.DB_BREAKER = "off";
    await startStuckLookup();
    forceDbBreakerStateForTests("open");
    const joiner = resolveAuthSession(BEARER);
    expect(await soFar(joiner)).toBe("waiting");
    answer(PERSON);
    expect((await joiner)?.user).toBe(PERSON);
  });
});

describe("over HTTP", () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    server = createServer((req, res) => {
      void handleApi(req, res, new URL(req.url ?? "/", "http://localhost").pathname);
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => new Promise<void>((done) => server.close(() => done())));

  it.each(["/api/me", `/api/admin/users/${PERSON.id}/client`])(
    "%s answers the usual 503 with Retry-After",
    async (path) => {
      await startStuckLookup();
      forceDbBreakerStateForTests("open");
      const response = await fetch(`${baseUrl}${path}`, {
        headers: { Authorization: BEARER },
        signal: AbortSignal.timeout(2_000),
      });
      expect(response.status).toBe(503);
      expect(response.headers.get("retry-after")).toBe("5");
      expect(await response.json()).toEqual({ error: "database_unavailable" });
    },
  );
});

describe("over the socket", () => {
  function connect(name: string) {
    const handlers = new Map<string, (...args: unknown[]) => void>();
    const closes: number[] = [];
    const socket = {
      readyState: 1,
      send: () => {},
      ping: () => {},
      terminate: () => {},
      close: (code: number) => {
        closes.push(code);
        socket.readyState = 3;
        handlers.get("close")?.(code, Buffer.from(""));
      },
      on: (event: string, fn: (...args: unknown[]) => void) => {
        handlers.set(event, fn);
        return socket;
      },
    };
    handleWsConnection(socket as unknown as WebSocket, name);
    handlers.get("message")?.(JSON.stringify({ type: "auth", token: TOKEN }));
    return closes;
  }

  it("says try again, never that the sign-in is bad, to somebody who would have joined", async () => {
    await startStuckLookup();
    forceDbBreakerStateForTests("open");
    const closes = connect("stuck-joiner");
    await vi.waitFor(() => expect(closes).toEqual([1013]));
  });

  it("says the same when a new lookup is what the breaker refused", async () => {
    stubs.upsertUser.mockRejectedValue(new DatabaseUnavailableError());
    const closes = connect("stuck-new");
    await vi.waitFor(() => expect(closes).toEqual([1013]));
  });

  it("still closes 4401 for an account the age gate refuses", async () => {
    stubs.upsertUser.mockResolvedValue(PERSON);
    stubs.getAgeGateStatus.mockResolvedValue("pending");
    const closes = connect("stuck-gated");
    await vi.waitFor(() => expect(closes).toEqual([4401]));
  });
});
