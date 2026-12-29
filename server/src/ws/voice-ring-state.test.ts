import { randomUUID } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { WebSocket } from "ws";
import type { DbUser } from "../db.js";
import { createMemoryHub } from "../lib/bus.js";

/**
 * `call-ring-state`: what the caller is told about the ring they placed. Who
 * is in another call, and when the ring is over. Flag `call_ring_state`.
 *
 * THE PRIVACY RULE IS THE POINT OF THIS FILE. The caller may be told somebody
 * is in another call only when pqp already shows them that call. For everybody
 * else (a call they cannot see, invisible, do-not-disturb, a block either way)
 * the caller's socket must receive the same frames at the same moments as for
 * somebody who is simply not picking up, so those cases are compared whole,
 * with their times, against an ordinary ring.
 */

const CONVERSATION = randomUUID();
/** A server voice room. */
const ROOM = randomUUID();
/** Another private call. */
const OTHER_CALL = randomUUID();
const CALLER = randomUUID();
const CALLEE = randomUUID();
const THIRD = randomUUID();
const STRANGER = randomUUID();

const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;
if (DATABASE_URL) {
  process.env.DATABASE_URL = DATABASE_URL;
}

const fakes = vi.hoisted(() => ({
  participants: [] as string[],
  kind: "dm" as "dm" | "group",
  conversation: "",
  room: "",
  /** Channels the caller may see. */
  visible: new Set<string>(),
  blockersOfCaller: new Set<string>(),
  blockedByCaller: new Set<string>(),
  status: new Map<string, string>(),
  accessQueries: 0,
  accessFails: false,
  /** Set to hold the access answer until the test lets it go. */
  accessGate: null as Promise<void> | null,
}));

vi.mock("../voice/backends.js", () => ({
  getServerVoiceBackend: () => "mesh",
  isLiveKitConfigured: () => false,
}));
vi.mock("../services/users.js", () => ({
  resolveMemberName: async (_s: string | null, user: { display_name: string }) =>
    user.display_name,
  canAccessChannel: async () => true,
  accessibleChannelIds: async (ids: readonly string[]) => {
    fakes.accessQueries += 1;
    if (fakes.accessGate) {
      await fakes.accessGate;
    }
    if (fakes.accessFails) {
      throw new Error("database gone");
    }
    return new Set(ids.filter((id) => fakes.visible.has(id)));
  },
}));
vi.mock("../services/sanctions.js", () => ({
  findTimeoutForChannel: async () => null,
  timeoutMessage: () => "",
}));
vi.mock("../services/permissions.js", () => ({
  computeMemberPermissions: async () => (1n << 64n) - 1n,
  resolveMemberChannelPermissions: async () => ({
    permissions: (1n << 64n) - 1n,
    nickname: null,
  }),
}));
vi.mock("../services/dms.js", () => ({
  isDmSendBlocked: async () => false,
  resolveRingableConversation: async (id: string) =>
    id === fakes.conversation ? fakes.participants : null,
}));
vi.mock("../services/blocks.js", () => ({
  listBlockersOf: async () => fakes.blockersOfCaller,
  listBlockedAmong: async (_viewer: string, ids: string[]) =>
    new Set(ids.filter((id) => fakes.blockedByCaller.has(id))),
}));
vi.mock("../services/servers.js", () => ({
  getChannel: async (id: string) =>
    id === fakes.room
      ? { kind: "server", type: "voice", server_id: randomUUID() }
      : { kind: fakes.kind, type: "text", server_id: null },
  getChannelAudience: async (id: string) => ({
    serverId: null,
    kind: id === fakes.room ? "server" : "dm",
    // Nobody here watches a roster: the caller's frames are the ring's alone.
    has: () => false,
    userIds: [],
  }),
}));
vi.mock("../services/messages.js", () => ({
  createMessage: async () => null,
  mapMessage: (message: unknown) => message,
}));
vi.mock("./chat.js", () => ({
  broadcastToChannel: () => {},
  onPermissionsUpdate: () => () => {},
}));
vi.mock("./status.js", () => ({
  resolveStatus: (id: string) => fakes.status.get(id) ?? "online",
}));
vi.mock("../services/push.js", () => ({
  pushIncomingCall: vi.fn(),
  pushChannelActivity: vi.fn(),
}));
vi.mock("../services/watch-parties.js", () => ({
  listActiveWatchPartyStatusesByChannel: async () => new Map(),
  loadWatchPartySeat: async () => null,
}));
vi.mock("../voice/admin.js", () => ({
  evictSfuRoom: vi.fn(() => Promise.resolve()),
  evictSfuUser: vi.fn(() => Promise.resolve()),
  evictSfuUsersExcept: vi.fn(() => Promise.resolve()),
  setSfuUserCanPublish: vi.fn(() => Promise.resolve()),
  tickSfuResweeps: vi.fn(() => Promise.resolve(0)),
}));

type VoiceModule = typeof import("./voice.js");
type SocketsModule = typeof import("./sockets.js");
type RegistryModule = typeof import("../voice/registry.js");
type BusModule = typeof import("../lib/bus.js");
type DbModule = typeof import("../db.js");

interface Frame {
  type: string;
  [key: string]: unknown;
}
interface Seat {
  socket: WebSocket;
  user: DbUser;
  frames: Frame[];
  /** Every frame with the moment it was written. */
  timeline: { at: number; frame: Frame }[];
  on: Instance;
}
interface Instance {
  voice: VoiceModule;
  sockets: SocketsModule;
}

const CALL_FRAMES = /^call-/;

function connect(on: Instance, userId: string): Seat {
  const frames: Frame[] = [];
  const timeline: Seat["timeline"] = [];
  const socket = {
    readyState: 1,
    send: (payload: string) => {
      const frame = JSON.parse(payload) as Frame;
      frames.push(frame);
      timeline.push({ at: Date.now(), frame });
    },
    on: () => {},
  } as unknown as WebSocket;
  const user = {
    id: userId,
    display_name: `User ${userId.slice(0, 4)}`,
    avatar_url: null,
  } as unknown as DbUser;
  on.sockets.setAuthenticatedSocket(socket, user);
  return { socket, user, frames, timeline, on };
}
const say = (seat: Seat, message: Record<string, unknown>) =>
  seat.on.voice.handleVoiceMessage(
    { socket: seat.socket, user: seat.user },
    message as never,
  );
const join = async (seat: Seat, voiceChannelId: string) => {
  await say(seat, { type: "join-voice-room", voiceChannelId });
  expect(seat.frames.some((f) => f.type === "welcome")).toBe(true);
};
const leave = (seat: Seat, voiceChannelId: string) =>
  say(seat, { type: "leave-voice-room", voiceChannelId });
const ring = (seat: Seat) =>
  say(seat, { type: "call-ring", conversationId: CONVERSATION });
const decline = (seat: Seat) =>
  say(seat, { type: "call-decline", conversationId: CONVERSATION });
const states = (seat: Seat) =>
  seat.frames
    .filter((f) => f.type === "call-ring-state")
    .map(({ type: _type, conversationId, ...rest }) => {
      expect(conversationId).toBe(CONVERSATION);
      return rest;
    });
const RINGING = (busyUserIds: string[] = []) => ({ state: "ringing", busyUserIds });
const ENDED = (reason: string) => ({ state: "ended", busyUserIds: [], reason });

function resetFakes() {
  fakes.participants = [CALLER, CALLEE];
  fakes.kind = "dm";
  fakes.conversation = CONVERSATION;
  fakes.room = ROOM;
  fakes.visible = new Set([CONVERSATION]);
  fakes.blockersOfCaller = new Set();
  fakes.blockedByCaller = new Set();
  fakes.status = new Map();
  fakes.accessQueries = 0;
  fakes.accessFails = false;
  fakes.accessGate = null;
}

const previousEnv = {
  flag: process.env.CALL_RING_STATE,
  registry: process.env.VOICE_REGISTRY,
};
function restoreEnv() {
  for (const [name, value] of [
    ["CALL_RING_STATE", previousEnv.flag],
    ["VOICE_REGISTRY", previousEnv.registry],
  ] as const) {
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }
}

describe("one machine", () => {
  let one: Instance;

  beforeAll(async () => {
    const voice = await import("./voice.js");
    const sockets = await import("./sockets.js");
    (await import("./fanout.js")).setCoalesceImmediate(true);
    one = { voice, sockets };
  });

  const settle = () => vi.advanceTimersByTimeAsync(20);

  function reset() {
    one.voice.resetConversationCalls();
    one.voice.resetVoicePeers();
    one.voice.resetVoiceRateLimits();
    one.voice.resetVoiceRoomTransports();
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "log").mockImplementation(() => {});
    process.env.CALL_RING_STATE = "true";
    delete process.env.VOICE_REGISTRY;
    resetFakes();
    reset();
  });
  afterEach(() => {
    reset();
    restoreEnv();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("says the ring started, then that they are in a call the caller can see, and still rings them", async () => {
    fakes.visible.add(ROOM);
    const callee = connect(one, CALLEE);
    await join(callee, ROOM);
    const caller = connect(one, CALLER);
    await join(caller, CONVERSATION);
    await ring(caller);
    await settle();
    expect(states(caller)).toEqual([RINGING(), RINGING([CALLEE])]);
    expect(callee.frames.filter((f) => f.type === "call-incoming")).toHaveLength(1);
    // Theirs to know, nobody else's: not even the person being rung.
    expect(states(callee)).toEqual([]);
  });

  it("another private call counts when the caller is in that conversation too", async () => {
    fakes.visible.add(OTHER_CALL);
    const callee = connect(one, CALLEE);
    await join(callee, OTHER_CALL);
    const caller = connect(one, CALLER);
    await join(caller, CONVERSATION);
    await ring(caller);
    await settle();
    expect(states(caller)).toEqual([RINGING(), RINGING([CALLEE])]);
  });

  it("drops the line when they leave the other call, and says so if they join one meanwhile", async () => {
    fakes.visible.add(ROOM);
    const callee = connect(one, CALLEE);
    const caller = connect(one, CALLER);
    await join(caller, CONVERSATION);
    await ring(caller);
    await settle();
    await join(callee, ROOM);
    await settle();
    await leave(callee, ROOM);
    await settle();
    expect(states(caller)).toEqual([RINGING(), RINGING([CALLEE]), RINGING()]);
    expect(one.voice.isConversationRinging(CONVERSATION)).toBe(true);
  });

  it("answering, declining and running out each end it once, with the reason", async () => {
    for (const [act, reason] of [
      [(callee: Seat) => join(callee, CONVERSATION), "answered"],
      [(callee: Seat) => decline(callee), "declined"],
      [() => vi.advanceTimersByTimeAsync(45_000), "timeout"],
    ] as const) {
      reset();
      fakes.visible.add(ROOM);
      const callee = connect(one, CALLEE);
      await join(callee, ROOM);
      const caller = connect(one, CALLER);
      await join(caller, CONVERSATION);
      await ring(caller);
      await settle();
      await act(callee);
      await settle();
      const all = states(caller);
      expect(all[all.length - 1]).toEqual(ENDED(reason));
      expect(all.filter((s) => s.state === "ended")).toHaveLength(1);
    }
  });

  it("the caller hanging up ends it as cancelled on their other devices", async () => {
    const caller = connect(one, CALLER);
    const phone = connect(one, CALLER);
    await join(caller, CONVERSATION);
    await ring(caller);
    await leave(caller, CONVERSATION);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(states(phone)).toEqual([RINGING(), ENDED("cancelled")]);
  });

  it("dialling again while it rings gets the current state back", async () => {
    fakes.visible.add(ROOM);
    const callee = connect(one, CALLEE);
    await join(callee, ROOM);
    const caller = connect(one, CALLER);
    await join(caller, CONVERSATION);
    await ring(caller);
    await settle();
    await ring(caller);
    await settle();
    expect(states(caller)).toEqual([RINGING(), RINGING([CALLEE]), RINGING([CALLEE])]);
    expect(callee.frames.filter((f) => f.type === "call-incoming")).toHaveLength(1);
  });

  it("a group names each person, one list at a time, and drops who answered", async () => {
    fakes.participants = [CALLER, CALLEE, THIRD];
    fakes.kind = "group";
    fakes.visible.add(ROOM);
    const callee = connect(one, CALLEE);
    const third = connect(one, THIRD);
    await join(callee, ROOM);
    await join(third, ROOM);
    const caller = connect(one, CALLER);
    await join(caller, CONVERSATION);
    await ring(caller);
    await settle();
    await decline(callee);
    await settle();
    const all = states(caller);
    expect(all).toHaveLength(3);
    expect(new Set(all[1]!.busyUserIds as string[])).toEqual(new Set([CALLEE, THIRD]));
    expect(all[2]).toEqual(RINGING([THIRD]));
  });

  describe("is not busy", () => {
    it("their other device already in this call", async () => {
      fakes.participants = [CALLER, CALLEE, THIRD];
      const laptop = connect(one, CALLEE);
      await join(laptop, CONVERSATION);
      const caller = connect(one, CALLER);
      await join(caller, CONVERSATION);
      await ring(caller);
      await settle();
      expect(states(caller)).toEqual([RINGING()]);
    });

    it("a room the caller sits in as well, from another device", async () => {
      fakes.visible.add(ROOM);
      const callee = connect(one, CALLEE);
      await join(callee, ROOM);
      const callersLaptop = connect(one, CALLER);
      await join(callersLaptop, ROOM);
      const caller = connect(one, CALLER);
      await join(caller, CONVERSATION);
      await ring(caller);
      await settle();
      expect(states(caller)).toEqual([RINGING()]);
      // They leave that room and the callee stays: now it is another call.
      await leave(callersLaptop, ROOM);
      await settle();
      expect(states(caller)).toEqual([RINGING(), RINGING([CALLEE])]);
    });

    it("a connected person with no seat, which is all a viewer of a stream is", async () => {
      fakes.visible.add(ROOM);
      connect(one, CALLEE);
      const caller = connect(one, CALLER);
      await join(caller, CONVERSATION);
      await ring(caller);
      await settle();
      expect(states(caller)).toEqual([RINGING()]);
      // One look at the seats was enough: nobody's access was asked about.
      expect(fakes.accessQueries).toBe(0);
    });
  });

  describe("privacy: the caller cannot tell it from an ordinary ring", () => {
    /** Everything the caller's socket receives, with its time, start to end. */
    async function wholeRing(setup: () => void, seatIn: string | null) {
      reset();
      resetFakes();
      fakes.participants = [CALLER, CALLEE, THIRD];
      fakes.kind = "group";
      setup();
      vi.setSystemTime(1_800_000_000_000);
      const callee = connect(one, CALLEE);
      if (seatIn) {
        await join(callee, seatIn);
      }
      const caller = connect(one, CALLER);
      await join(caller, CONVERSATION);
      const from = Date.now();
      await ring(caller);
      await settle();
      if (seatIn) {
        await leave(callee, seatIn);
        await settle();
        await join(callee, seatIn);
      } else {
        await settle();
      }
      await vi.advanceTimersByTimeAsync(46_000);
      return caller.timeline
        .filter(({ frame }) => CALL_FRAMES.test(frame.type))
        .map(({ at, frame }) => ({ after: at - from, frame }));
    }

    it("so the ordinary ring is a start and an end, and a visible call is not that", async () => {
      const ordinary = await wholeRing(() => {}, null);
      expect(ordinary.map(({ frame }) => frame.state)).toEqual(["ringing", "ended"]);
      const visible = await wholeRing(() => fakes.visible.add(ROOM), ROOM);
      expect(visible).not.toEqual(ordinary);
    });

    const cases: [string, () => void, string][] = [
      ["a server room the caller cannot see", () => {}, ROOM],
      ["a private call the caller is not part of", () => {}, OTHER_CALL],
      [
        "somebody who blocked the caller",
        () => {
          fakes.visible.add(ROOM);
          fakes.blockersOfCaller = new Set([CALLEE]);
        },
        ROOM,
      ],
      [
        "somebody the caller blocked",
        () => {
          fakes.visible.add(ROOM);
          fakes.blockedByCaller = new Set([CALLEE]);
        },
        ROOM,
      ],
      [
        "do not disturb",
        () => {
          fakes.visible.add(ROOM);
          fakes.status.set(CALLEE, "dnd");
        },
        ROOM,
      ],
      [
        // What `resolveStatus` answers for an invisible person.
        "invisible",
        () => {
          fakes.visible.add(ROOM);
          fakes.status.set(CALLEE, "offline");
        },
        ROOM,
      ],
      [
        "the check itself failing",
        () => {
          fakes.visible.add(ROOM);
          fakes.accessFails = true;
        },
        ROOM,
      ],
    ];
    for (const [name, setup, room] of cases) {
      it(name, async () => {
        const ordinary = await wholeRing(() => {}, null);
        expect(await wholeRing(setup, room)).toEqual(ordinary);
      });
    }

    it("going invisible or on do not disturb while the check runs keeps it quiet", async () => {
      for (const status of ["offline", "dnd"]) {
        reset();
        resetFakes();
        fakes.visible.add(ROOM);
        let open = () => {};
        fakes.accessGate = new Promise((resolve) => {
          open = resolve;
        });
        const callee = connect(one, CALLEE);
        await join(callee, ROOM);
        const caller = connect(one, CALLER);
        await join(caller, CONVERSATION);
        await ring(caller);
        await settle();
        fakes.status.set(CALLEE, status);
        open();
        await settle();
        expect(states(caller)).toEqual([RINGING()]);
      }
    });

    it("tells the caller only, not the others in the call", async () => {
      fakes.participants = [CALLER, CALLEE, THIRD];
      fakes.kind = "group";
      fakes.visible.add(ROOM);
      const callee = connect(one, CALLEE);
      await join(callee, ROOM);
      const third = connect(one, THIRD);
      await join(third, CONVERSATION);
      const bystander = connect(one, STRANGER);
      const caller = connect(one, CALLER);
      await join(caller, CONVERSATION);
      await ring(caller);
      await settle();
      expect(states(caller)).toEqual([RINGING(), RINGING([CALLEE])]);
      expect(states(third)).toEqual([]);
      expect(bystander.frames).toEqual([]);
    });
  });

  it("an answer that lands while the check runs is not followed by a busy line", async () => {
    fakes.visible.add(ROOM);
    let open = () => {};
    fakes.accessGate = new Promise((resolve) => {
      open = resolve;
    });
    const callee = connect(one, CALLEE);
    await join(callee, ROOM);
    const caller = connect(one, CALLER);
    await join(caller, CONVERSATION);
    await ring(caller);
    await settle();
    await join(connect(one, CALLEE), CONVERSATION);
    open();
    await settle();
    expect(states(caller)).toEqual([RINGING(), ENDED("answered")]);
  });

  it("switched off, the caller hears nothing new and nothing is looked up", async () => {
    delete process.env.CALL_RING_STATE;
    fakes.visible.add(ROOM);
    const callee = connect(one, CALLEE);
    await join(callee, ROOM);
    const caller = connect(one, CALLER);
    await join(caller, CONVERSATION);
    await ring(caller);
    await vi.advanceTimersByTimeAsync(46_000);
    expect(caller.frames.filter((f) => CALL_FRAMES.test(f.type))).toEqual([]);
    expect(fakes.accessQueries).toBe(0);
  });
});

/**
 * Production's shape: two processes, `CLUSTER_BUS` and `VOICE_REGISTRY` both
 * on. The ring lives where the caller's socket is; the other call is on the
 * other machine.
 */
describeDb("two machines", () => {
  interface Machine extends Instance {
    bus: BusModule;
    registry: RegistryModule;
    db: DbModule;
  }
  const booted: Machine[] = [];
  let hub = createMemoryHub();
  let main: DbModule;

  async function boot({ bus: busOn = true } = {}): Promise<Machine> {
    vi.resetModules();
    const bus = await import("../lib/bus.js");
    const db = await import("../db.js");
    const voice = await import("./voice.js");
    const sockets = await import("./sockets.js");
    const registry = await import("../voice/registry.js");
    if (busOn) {
      bus.setBusTransport(bus.createMemoryTransport(hub));
    }
    const machine = { bus, db, voice, sockets, registry };
    booted.push(machine);
    return machine;
  }
  const until = (check: () => void) =>
    vi.waitFor(check, { timeout: 8_000, interval: 10 });
  const quiet = () => new Promise((resolve) => setTimeout(resolve, 150));

  beforeAll(async () => {
    vi.resetModules();
    main = await import("../db.js");
    await main.initDb();
  });
  afterAll(async () => {
    await main.closePool().catch(() => {});
  });
  beforeEach(async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    process.env.CALL_RING_STATE = "true";
    process.env.VOICE_REGISTRY = "postgres";
    hub = createMemoryHub();
    resetFakes();
    await main
      .getPool()
      .query(
        `TRUNCATE voice_rooms, voice_audience_mode, voice_audience_speakers, voice_peers, voice_server_mutes, voice_raised_hands, voice_retired_peers, voice_instances, rate_limit_buckets`,
      );
  });
  afterEach(async () => {
    for (const machine of booted) {
      await machine.registry.settleVoiceRegistryWrites();
      machine.voice.resetConversationCalls();
      machine.voice.resetVoicePeers();
      await machine.bus.closeBus();
      await machine.db.closePool().catch(() => {});
    }
    booted.length = 0;
    restoreEnv();
    vi.restoreAllMocks();
  });

  it("sees the other call over there, and its end", async () => {
    fakes.visible.add(ROOM);
    const a = await boot();
    const b = await boot();
    const callee = connect(b, CALLEE);
    await join(callee, ROOM);
    await b.registry.settleVoiceRegistryWrites();
    const caller = connect(a, CALLER);
    const callersPhone = connect(b, CALLER);
    await join(caller, CONVERSATION);
    await ring(caller);
    await until(() => expect(states(caller)).toEqual([RINGING(), RINGING([CALLEE])]));
    // The caller's own socket on the other machine is told the same.
    expect(states(callersPhone)).toEqual([RINGING(), RINGING([CALLEE])]);

    await leave(callee, ROOM);
    await until(() => expect(states(caller)[2]).toEqual(RINGING()));

    await join(callee, ROOM);
    await until(() => expect(states(caller)[3]).toEqual(RINGING([CALLEE])));

    await decline(callee);
    await until(() => expect(states(caller)[4]).toEqual(ENDED("declined")));
    expect(states(caller)).toHaveLength(5);
  });

  it("keeps a call over there private when the caller may not see it", async () => {
    const a = await boot();
    const b = await boot();
    const callee = connect(b, CALLEE);
    await join(callee, OTHER_CALL);
    await b.registry.settleVoiceRegistryWrites();
    const caller = connect(a, CALLER);
    await join(caller, CONVERSATION);
    await ring(caller);
    await quiet();
    await leave(callee, OTHER_CALL);
    await quiet();
    expect(states(caller)).toEqual([RINGING()]);
  });

  it("an answer over there ends it here", async () => {
    const a = await boot();
    const b = await boot();
    const caller = connect(a, CALLER);
    await join(caller, CONVERSATION);
    await ring(caller);
    await join(connect(b, CALLEE), CONVERSATION);
    await until(() => expect(states(caller)).toEqual([RINGING(), ENDED("answered")]));
  });

  it("the registry on with the bus off still answers for this machine's calls", async () => {
    fakes.visible.add(ROOM);
    const a = await boot({ bus: false });
    const callee = connect(a, CALLEE);
    await join(callee, ROOM);
    const caller = connect(a, CALLER);
    await join(caller, CONVERSATION);
    await ring(caller);
    await until(() => expect(states(caller)).toEqual([RINGING(), RINGING([CALLEE])]));
    await leave(callee, ROOM);
    await until(() => expect(states(caller)[2]).toEqual(RINGING()));
  });

  it("the bus on with the registry off knows only this machine, and never guesses", async () => {
    process.env.VOICE_REGISTRY = "off";
    fakes.visible.add(ROOM);
    const a = await boot();
    const b = await boot();
    await join(connect(b, CALLEE), ROOM);
    const caller = connect(a, CALLER);
    await join(caller, CONVERSATION);
    await ring(caller);
    await quiet();
    expect(states(caller)).toEqual([RINGING()]);
  });
});
