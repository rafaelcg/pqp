import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WebSocket } from "ws";
import type { DbUser } from "../db.js";
import type { BusFrame, BusTransport } from "../lib/bus.js";

/**
 * `presence_lean_fanout`: the same viewer lists for a fraction of the frames.
 *
 * Two instances as two module graphs over one bus (see cluster.test.ts), wired
 * as production is: cluster bus on, one flag per instance so a flip that has
 * reached only one of them can be tested. Every client applies frames through
 * the receiver rule in `presenceDeltaSchema`, and every scenario ends by asking
 * what each client BELIEVES, on both instances.
 *
 * The last block repeats the core of it over Postgres LISTEN/NOTIFY and is
 * skipped without a database.
 */

const denied = vi.hoisted(() => new Set<string>());
const hidden = vi.hoisted(() => new Set<string>());

vi.mock("../services/users.js", () => ({
  resolveMemberName: async (_s: string | null, user: { display_name: string }) =>
    user.display_name,
  canAccessChannel: async (_channelId: string, userId: string) =>
    !denied.has(userId),
}));
vi.mock("../services/sanctions.js", () => ({
  findTimeoutForChannel: async () => null,
  timeoutMessage: () => "",
}));
vi.mock("../services/threads.js", () => ({ getThreadInfo: async () => null }));
vi.mock("./status.js", () => ({
  isInvisible: (userId: string) => hidden.has(userId),
  isPresentForHere: () => true,
  setSocketAttention: () => {},
  setSocketIdle: () => {},
}));

type Bus = typeof import("../lib/bus.js");
type Chat = typeof import("./chat.js");
type Sockets = typeof import("./sockets.js");

interface Instance {
  id: string;
  bus: Bus;
  chat: Chat;
  sockets: Sockets;
  flag: { on: boolean };
  stop: () => void;
}

/** Every frame that crossed, and a way to lose some of them. */
let wire: BusFrame[] = [];
let lose: ((frame: BusFrame) => boolean) | null = null;
let hub: Set<(frame: BusFrame) => void> = new Set();
let instances: Instance[] = [];

function memoryTransport(): BusTransport {
  let handler: ((frame: BusFrame) => void) | null = null;
  const deliver = (frame: BusFrame) => handler?.(frame);
  hub.add(deliver);
  return {
    name: "memory",
    publish(frame) {
      // As it would cross a real wire: no shared references.
      const copy = JSON.parse(JSON.stringify(frame)) as BusFrame;
      wire.push(copy);
      if (lose?.(copy)) {
        return;
      }
      for (const listener of [...hub]) {
        listener(copy);
      }
    },
    onFrame(next) {
      handler = next;
    },
    async close() {
      hub.delete(deliver);
      handler = null;
    },
  };
}

async function boot(
  on = true,
  transport: () => BusTransport = memoryTransport,
): Promise<Instance> {
  vi.resetModules();
  const flag = { on };
  vi.doMock("../lib/flags.js", () => ({
    isEnabled: (key: string) => key === "presence_lean_fanout" && flag.on,
  }));
  const bus = await import("../lib/bus.js");
  const chat = await import("./chat.js");
  const sockets = await import("./sockets.js");
  (await import("./fanout.js")).setCoalesceImmediate(true);
  bus.setBusTransport(transport());
  const instance: Instance = {
    id: bus.INSTANCE_ID,
    bus,
    chat,
    sockets,
    flag,
    // Real ticks are driven by `tick`; this is only the boot announcement.
    stop: () => {},
  };
  instances.push(instance);
  return instance;
}

/** One periodic refresh on `instance`, as the 20 s timer does it. */
async function tick(instance: Instance): Promise<void> {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const stop = instance.chat.startClusterPresenceRefresh(1_000);
  vi.advanceTimersByTime(1_000);
  stop();
  vi.useRealTimers();
  await settle();
}

interface Frame {
  type: string;
  channelId: string;
  users?: Array<{ id: string; name: string }>;
  joined?: Array<{ id: string; name: string }>;
  left?: string[];
  seq: number;
  size?: number;
}

class Client {
  readonly held = new Map<string, string>();
  seq = -1;
  desynced = 0;
  readonly frames: Frame[] = [];
  readonly socket: WebSocket & { bufferedAmount: number };
  private readonly closers: Array<() => void> = [];

  constructor(
    readonly instance: Instance,
    readonly userId: string,
    readonly channelId: string,
    readonly deltas = true,
  ) {
    this.socket = {
      readyState: 1,
      bufferedAmount: 0,
      send: (raw: Buffer | string) => this.receive(String(raw)),
      on: (event: string, fn: () => void) => {
        if (event === "close") this.closers.push(fn);
      },
    } as unknown as WebSocket & { bufferedAmount: number };
    instance.sockets.setAuthenticatedSocket(
      this.socket,
      this.user,
      deltas ? ["presence-delta"] : [],
    );
  }

  get user(): DbUser {
    return {
      id: this.userId,
      clerk_id: this.userId,
      display_name: `name-${this.userId}`,
      username: this.userId,
      discriminator: "0001",
      avatar_url: null,
    } as DbUser;
  }

  private receive(raw: string): void {
    const frame = JSON.parse(raw) as Frame;
    if (!frame.type.startsWith("presence-")) return;
    this.frames.push(frame);
    if (frame.type === "presence-update") {
      this.held.clear();
      for (const user of frame.users!) this.held.set(user.id, user.name);
      this.seq = frame.seq;
      return;
    }
    if (frame.seq !== this.seq + 1) {
      this.desynced += 1;
      return;
    }
    for (const user of frame.joined ?? []) this.held.set(user.id, user.name);
    for (const id of frame.left ?? []) this.held.delete(id);
    if (this.held.size !== frame.size) this.desynced += 1;
    this.seq = frame.seq;
  }

  join(): Promise<void> {
    return this.instance.chat.handleChatMessage(
      { socket: this.socket, user: this.user },
      { type: "join-channel", channelId: this.channelId },
    );
  }

  leave(): Promise<void> {
    return this.instance.chat.handleChatMessage(
      { socket: this.socket, user: this.user },
      { type: "leave-channel" },
    );
  }

  close(): void {
    (this.socket as { readyState: number }).readyState = 3;
    for (const fn of this.closers) fn();
    this.instance.sockets.deleteAuthenticatedSocket(this.socket);
  }

  ids(): string[] {
    return [...this.held.keys()].sort();
  }

  count(type: string): number {
    return this.frames.filter((frame) => frame.type === type).length;
  }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function expectAll(clients: Client[], ids: string[]): void {
  for (const client of clients) {
    expect(client.ids(), client.userId).toEqual([...ids].sort());
    expect(client.desynced, client.userId).toBe(0);
  }
}

const presenceFrames = () =>
  wire.filter((frame) => frame.topic.startsWith("chat.presence"));
const wholeLists = () => wire.filter((frame) => frame.topic === "chat.presence");

let channelId = "";

beforeEach(() => {
  wire = [];
  lose = null;
  hub = new Set();
  instances = [];
  denied.clear();
  hidden.clear();
  channelId = randomUUID();
});

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(instances.map((instance) => instance.bus.closeBus()));
});

async function room(a: Instance, b: Instance, perSide = 3): Promise<Client[]> {
  const clients: Client[] = [];
  for (let i = 0; i < perSide; i += 1) {
    clients.push(new Client(a, `a${i}`, channelId));
    clients.push(new Client(b, `b${i}`, channelId));
  }
  for (const client of clients) {
    await client.join();
    await settle();
  }
  return clients;
}

const names = (clients: Client[]) => clients.map((client) => client.userId);
const clear = (clients: Client[]) => {
  for (const client of clients) client.frames.length = 0;
  wire.length = 0;
};

describe("lean presence, two instances", () => {
  it("joins and leaves reach both sides, and only changes cross", async () => {
    const clients = await room(await boot(), await boot());
    expectAll(clients, names(clients));

    clear(clients);
    const late = new Client(clients[0]!.instance, "late", channelId);
    await late.join();
    await settle();
    expectAll([...clients, late], [...names(clients), "late"]);
    // One arrival: one frame on the bus, naming one person, and one to each.
    expect(presenceFrames()).toHaveLength(1);
    expect(wholeLists()).toHaveLength(0);
    expect(presenceFrames()[0]!.data).toMatchObject({
      kind: "delta",
      joined: [{ id: "late" }],
    });
    for (const client of clients) {
      expect(client.frames.map((frame) => frame.type)).toEqual(["presence-delta"]);
    }

    clear(clients);
    await clients[1]!.leave();
    await settle();
    const rest = [...clients.filter((client) => client !== clients[1]), late];
    expectAll(rest, names(rest));
    expect(presenceFrames()).toHaveLength(1);
  });

  it("says nothing to anybody when nothing changed", async () => {
    const a = await boot();
    const b = await boot();
    const clients = await room(a, b);
    clear(clients);
    await tick(a);
    await tick(b);
    expect(clients.flatMap((client) => client.frames)).toEqual([]);
    expect(wholeLists()).toEqual([]);
  });

  it("a reconnect storm onto the other instance ends right, in a few passes", async () => {
    const a = await boot();
    const b = await boot();
    const clients = await room(a, b, 30);
    const movers = clients.filter((client) => client.instance === a);
    const stayers = clients.filter((client) => client.instance === b);
    clear(clients);

    // Everybody on A drops at once and comes back on B, two of them never.
    for (const mover of movers) mover.close();
    const back = movers
      .slice(2)
      .map((mover) => new Client(b, mover.userId, channelId));
    await Promise.all(back.map((client) => client.join()));
    await settle();

    expectAll([...stayers, ...back], [...names(stayers), ...names(back)]);
    for (const client of back) {
      expect(client.count("presence-update")).toBe(1);
    }
    expect(Math.max(...stayers.map((client) => client.frames.length))).toBeLessThan(6);
  });

  it("a drained and replaced instance leaves nobody behind", async () => {
    const a = await boot();
    const b = await boot();
    const clients = await room(a, b);
    const onB = clients.filter((client) => client.instance === b);
    for (const client of clients) {
      if (client.instance === a) client.close();
    }
    // Before any window has fired, as at the end of a drain.
    a.chat.flushClusterPresence();
    await a.bus.closeBus();
    await settle();
    expectAll(onB, names(onB));

    const replacement = await boot();
    const back = ["a0", "a1", "new"].map(
      (id) => new Client(replacement, id, channelId),
    );
    for (const client of back) await client.join();
    await settle();
    expectAll([...onB, ...back], [...names(onB), ...names(back)]);
  });

  it("a killed instance ages out, and a live quiet one does not", async () => {
    const a = await boot();
    const b = await boot();
    const c = await boot();
    const clients = await room(a, b);
    const quiet = new Client(c, "quiet", channelId);
    await quiet.join();
    await settle();
    await a.bus.closeBus(); // no withdrawal

    const real = Date.now();
    const clock = vi.spyOn(Date, "now");
    for (const later of [20_000, 40_000, 61_000]) {
      clock.mockReturnValue(real + later);
      await tick(c);
      await tick(b);
    }
    clock.mockRestore();
    const left = [...clients.filter((one) => one.instance === b), quiet];
    expectAll(left, names(left));
  });
});

describe("lean presence repairs itself", () => {
  it("a lost change is noticed at the next one", async () => {
    const a = await boot();
    const b = await boot();
    const clients = await room(a, b);
    lose = (frame) => frame.topic === "chat.presence-delta";
    // One in, one out: the size still matches, only the number can tell.
    const unseen = new Client(a, "unseen", channelId);
    await unseen.join();
    await clients[0]!.leave();
    await settle();
    lose = null;
    const next = new Client(a, "next", channelId);
    await next.join();
    await settle();
    const all = [...clients.slice(1), unseen, next];
    expectAll(all, names(all));
    expect(b.chat.getPresenceFanoutStats().cluster.resyncs).toBe(1);
  });

  it("a lost change in a channel that then goes quiet is found by the digest", async () => {
    const a = await boot();
    const b = await boot();
    const clients = await room(a, b);
    lose = (frame) => frame.topic === "chat.presence-delta";
    await clients[0]!.leave();
    await settle();
    lose = null;
    await tick(a);
    expectAll(clients.slice(1), names(clients.slice(1)));
  });

  it("a lost withdrawal is found by the digest", async () => {
    const a = await boot();
    const b = await boot();
    const clients = await room(a, b, 1);
    lose = () => true;
    await clients[0]!.leave();
    await settle();
    lose = null;
    await tick(a);
    expectAll([clients[1]!], ["b0"]);
  });

  it("a socket whose list was dropped gets no delta, then a fresh list", async () => {
    const a = await boot();
    const b = await boot();
    const clients = await room(a, b);
    const stuck = new Client(a, "stuck", channelId);
    stuck.socket.bufferedAmount = 2 * 1024 * 1024;
    await stuck.join();
    await clients[1]!.leave();
    await settle();
    expect(stuck.frames).toEqual([]);

    stuck.socket.bufferedAmount = 0;
    await tick(a);
    const all = [...clients.filter((client) => client !== clients[1]), stuck];
    expectAll(all, names(all));
  });

  it("a client that lost its place in a quiet channel is put right by the tick", async () => {
    const a = await boot();
    const b = await boot();
    const clients = await room(a, b);
    clients[0]!.held.clear();
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 11_000);
    await tick(a);
    clock.mockRestore();
    expectAll(clients, names(clients));
  });

  it("old lists are repeated oldest first, a few per pass in a big channel", async () => {
    const a = await boot();
    const big = "x".repeat(100);
    const clients = Array.from(
      { length: 1500 },
      (_, i) => new Client(a, `${big}${i}`, channelId),
    );
    await Promise.all(clients.map((client) => client.join()));
    await settle();
    clear(clients);
    const real = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(real + 11_000);
    const repeated = new Set<Client>();
    for (let pass = 1; pass <= 3; pass += 1) {
      const extra = new Client(a, `extra${pass}`, channelId);
      await extra.join();
      await settle();
      for (const client of clients) {
        if (client.count("presence-update") > 0) repeated.add(client);
        expect(client.frames).toHaveLength(1);
        client.frames.length = 0;
      }
      expect(repeated.size).toBe(pass * 2);
    }
    clock.mockRestore();
    expect(clients.every((client) => client.desynced === 0)).toBe(true);
    expect(clients.every((client) => client.held.size === 1503)).toBe(true);
  });
});

describe("lean presence keeps the rules", () => {
  it("nobody without access gets a list, however briefly they were let in", async () => {
    const a = await boot();
    const b = await boot();
    const clients = await room(a, b);
    denied.add("stranger");
    const stranger = new Client(a, "stranger", channelId);
    await stranger.join();

    // Admitted, then evicted before the window that would have served them.
    const revoked = new Client(a, "revoked", channelId);
    const joining = revoked.join();
    await Promise.resolve();
    await Promise.resolve();
    b.chat.evictChannelViewers(channelId, { onlyUserIds: ["revoked", "a1"] });
    await joining;
    await settle();
    const evicted = clients.find((client) => client.userId === "a1")!;
    evicted.frames.length = 0;
    revoked.frames.length = 0;

    const rest = clients.filter((client) => client !== evicted);
    const other = new Client(b, "other", channelId);
    await other.join();
    await settle();
    expect(stranger.frames).toEqual([]);
    expect(revoked.frames).toEqual([]);
    expect(evicted.frames).toEqual([]);
    expectAll([...rest, other], [...names(rest), "other"]);
  });

  it("an invisible viewer never crosses the bus, and still sees the channel", async () => {
    const a = await boot();
    const b = await boot();
    const clients = await room(a, b);
    clear(clients);
    hidden.add("ghost");
    const ghost = new Client(a, "ghost", channelId);
    await ghost.join();
    await settle();
    expectAll([...clients, ghost], names(clients));
    expect(clients.flatMap((client) => client.frames)).toEqual([]);
    expect(JSON.stringify(wire)).not.toContain("ghost");

    // Going invisible while here has no event: the periodic pass finds it.
    hidden.add("a0");
    await tick(a);
    expectAll(clients, names(clients).filter((id) => id !== "a0"));
  });

  it("the first viewer on an instance is invisible and still learns who is elsewhere", async () => {
    const a = await boot();
    const other = new Client(a, "other", channelId);
    await other.join();
    await settle();
    const b = await boot();
    hidden.add("ghost");
    const ghost = new Client(b, "ghost", channelId);
    await ghost.join();
    await settle();
    expectAll([ghost, other], ["other"]);
  });

  it("a second tab gets the list although the list did not change", async () => {
    const a = await boot();
    const b = await boot();
    const clients = await room(a, b);
    clear(clients);
    const tab = new Client(b, "a0", channelId);
    await tab.join();
    await settle();
    expectAll([...clients, tab], names(clients));
  });

  it("a client without the capability only ever sees whole lists", async () => {
    const a = await boot();
    const b = await boot();
    const old = new Client(a, "old", channelId, false);
    await old.join();
    const clients = await room(a, b);
    await clients[1]!.leave();
    await settle();
    expect(old.count("presence-delta")).toBe(0);
    for (const frame of old.frames) {
      expect(Object.keys(frame).sort()).toEqual(["channelId", "seq", "type", "users"]);
    }
    const rest = clients.filter((client) => client !== clients[1]);
    expectAll([old, ...rest], ["old", ...names(rest)]);
  });
});

describe("lean presence beside an instance that does not have it", () => {
  it("one side on, one side off: both still right, whichever flips", async () => {
    const a = await boot(true);
    const b = await boot(false);
    const clients = await room(a, b);
    expectAll(clients, names(clients));

    const steps: Array<[boolean, boolean]> = [
      [true, true],
      [false, true],
      [false, false],
      [true, false],
    ];
    for (const [index, [onA, onB]] of steps.entries()) {
      a.flag.on = onA;
      b.flag.on = onB;
      for (const instance of [a, b]) {
        const more = new Client(instance, `${instance.id}-${index}`, channelId);
        await more.join();
        await settle();
        clients.push(more);
        expectAll(clients, names(clients));
      }
      const gone = clients.shift()!;
      await gone.leave();
      await settle();
      expectAll(clients, names(clients));
    }
  });

  it("a build from before the changes dialect keeps being sent whole lists", async () => {
    const a = await boot();
    const first = new Client(a, "first", channelId);
    await first.join();
    await settle();
    // What such a build publishes: no `v`, no number.
    for (const listener of [...hub]) {
      listener({
        origin: "old-build",
        topic: "chat.presence",
        data: {
          channelId,
          kind: "update",
          users: [{ id: "far", name: "far", avatarUrl: null }],
        },
      });
    }
    await settle();
    wire.length = 0;
    const second = new Client(a, "second", channelId);
    await second.join();
    await settle();
    expectAll([first, second], ["far", "first", "second"]);
    expect(presenceFrames().map((frame) => frame.topic)).toEqual(["chat.presence"]);
    expect(
      (wire[0]!.data as { users: Array<{ id: string }> }).users.map((u) => u.id),
    ).toEqual(["first", "second"]);
  });
});

const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;

describe.skipIf(!DATABASE_URL)("lean presence over Postgres LISTEN/NOTIFY", () => {
  it("joins, a storm and a replaced instance all end with the same list", async () => {
    process.env.DATABASE_URL = DATABASE_URL;
    const { initDb } = await import("../db.js");
    await initDb();
    const { createPostgresBusTransport } = await import("../lib/bus-postgres.js");
    const connected: Array<Promise<void>> = [];
    const postgres = () => {
      const transport = createPostgresBusTransport(DATABASE_URL);
      connected.push(transport.whenConnected());
      return transport;
    };
    const a = await boot(true, postgres);
    const b = await boot(true, postgres);
    await Promise.all(connected);
    const expectSoon = (clients: Client[], ids: string[]) =>
      vi.waitFor(() => expectAll(clients, ids), { timeout: 5_000, interval: 20 });

    const clients: Client[] = [];
    for (let i = 0; i < 40; i += 1) {
      clients.push(new Client(i % 2 ? a : b, `u${i}`, channelId));
    }
    await Promise.all(clients.map((client) => client.join()));
    await expectSoon(clients, names(clients));

    const stay = clients.filter((client) => client.instance === b);
    for (const client of clients) {
      if (client.instance === a) client.close();
    }
    a.chat.flushClusterPresence();
    await expectSoon(stay, names(stay));
    await a.bus.closeBus();

    const c = await boot(true, postgres);
    await Promise.all(connected);
    const back = Array.from(
      { length: 20 },
      (_, i) => new Client(c, `back${i}`, channelId),
    );
    await Promise.all(back.map((client) => client.join()));
    await expectSoon([...stay, ...back], [...names(stay), ...names(back)]);
  });
});
