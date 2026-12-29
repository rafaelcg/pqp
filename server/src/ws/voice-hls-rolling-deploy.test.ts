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
import { EgressStatus } from "livekit-server-sdk";
import { liveStateFromStream, type LiveHlsStream } from "@pqp/shared";
import type { DbUser } from "../db.js";
import { createMemoryHub } from "../lib/bus.js";

/**
 * A ROLLING DEPLOY MID-SHOW MUST NOT END THE SHOW.
 *
 * The 2026-09-24 rehearsal (channel `ad99074f`, two API replicas on one box)
 * lost its broadcast twice in one rolling deploy, and then never got it back:
 *
 *  1. api-a restarted and its new process ADOPTED the running ladder at boot.
 *     The presenter's socket resumed on api-b. api-b refused to adopt a
 *     session a live machine owned (correct), and api-a, seeing no sharer
 *     among ITS OWN peers, ended the session five seconds later
 *     (`hlsStopped reason=no-share`).
 *  2. The presenter then resumed on api-a, which started a brand-new session;
 *     a minute later the socket moved to api-b again and the same thing
 *     happened. After that nothing restarted it at all: the host was "live
 *     and sharing" with no stream for three minutes.
 *
 * This file plays that deploy with two (then three, then four) real module
 * graphs of the whole voice stack over one memory bus and one real Postgres,
 * `VOICE_REGISTRY=postgres` and the bus on, which is what production runs
 * (pitfall 12). Each graph is one API process: its own peers, its own
 * `rooms`, its own instance id and heartbeat. A "restart" is the real
 * sequence: the process's sockets close with the seat held for resume, the
 * process dies (lease withdrawn, bus closed), a new graph boots and runs the
 * boot reconcile, and the presenter's client resumes its seat on whichever
 * machine it lands on.
 *
 * The media box is one fake shared by every graph, the way the real one is
 * shared by both replicas: it lists, starts and stops egresses (and pqp-remux
 * sessions for the LL half), and a running one's playlist advances with the
 * clock. The viewer polls that playlist throughout and the assertions are the
 * ones the audience cares about: the SAME session the whole way through,
 * its media sequence always moving, exactly one ladder running at every
 * sample (never zero, never two), nothing stopped, nothing ended, and no row
 * closed. And then the other half: a presenter who really stops sharing still
 * ends the broadcast within the ordinary grace.
 *
 * Skips without a database.
 */

const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

if (DATABASE_URL) {
  process.env.DATABASE_URL = DATABASE_URL;
}

const logEvent = vi.hoisted(() => vi.fn());
vi.mock("../lib/log.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/log.js")>();
  return { ...actual, logEvent };
});

vi.mock("../voice/backends.js", () => ({
  getServerVoiceBackend: () => "livekit",
  isLiveKitConfigured: () => true,
}));

vi.mock("../services/users.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/users.js")>();
  return {
    ...actual,
    resolveMemberName: async (
      _serverId: string | null,
      user: { id: string; display_name: string },
    ) => user.display_name,
    canAccessChannel: async () => true,
  };
});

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
  resolveRingableConversation: async () => null,
}));

/** The real server and channel rows, created per test (the session rows need them). */
const fixture = vi.hoisted(() => ({ serverId: "", channelId: "" }));

vi.mock("../services/servers.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/servers.js")>();
  return {
    ...actual,
    getChannel: async (id: string) => ({
      id,
      kind: "server",
      type: "watch_party",
      server_id: fixture.serverId,
      voice_transport: "livekit",
    }),
    getChannelAudience: async () => ({
      serverId: fixture.serverId,
      kind: "server",
      has: () => true,
      userIds: [],
    }),
    getServerVoiceProfile: async () => ({ isCommunity: false, memberCount: 50 }),
  };
});

vi.mock("../voice/admin.js", () => ({
  cancelSfuPrivateResweep: vi.fn(),
  evictSfuRoom: vi.fn(() => Promise.resolve()),
  evictSfuUser: vi.fn(() => Promise.resolve()),
  evictSfuUsersExcept: vi.fn(() => Promise.resolve()),
  setSfuUserCanPublish: vi.fn(() => Promise.resolve(true)),
  tickSfuResweeps: vi.fn(() => Promise.resolve(0)),
}));

// ---------------------------------------------------------------------------
// The media box: one for the whole cluster, as in production.
// ---------------------------------------------------------------------------

interface BoxEgress {
  egressId: string;
  room: string;
  /** The camera or screen track it was started on, as LiveKit was asked. */
  videoTrackId?: string;
  /** `live/<channel>/<startedAt>-<rung>`, parsed back out of the output. */
  startedAt: number;
  rung: string;
  startedMs: number;
  stoppedMs: number | null;
}

interface BoxRemux {
  sessionId: string;
  room: string;
  startedMs: number;
  stoppedMs: number | null;
}

const box = {
  egresses: new Map<string, BoxEgress>(),
  remux: new Map<string, BoxRemux>(),
  starts: [] as string[],
  stops: [] as string[],
  remuxStarts: [] as string[],
  remuxStops: [] as string[],
  /** `POST /sessions/:id/rebind` calls, in order. */
  remuxRebinds: [] as { sessionId: string; presenterIdentity: string }[],
  /** Whether the presenter's screen track is published on the SFU. */
  screenPublished: true,
  /**
   * The presenter's camera tracks as LiveKit lists them, in listing order
   * (empty: no camera). A republished camera is listed beside the old one
   * for a moment, which is the race these tests play.
   */
  cameraTracks: [] as string[],
  /** The sid of that publication: a republish (a resume, a re-pick) changes it. */
  screenTrack: "TR_SCREEN",
  /**
   * The presenter's `mic-archive` publication (`LIVE_HLS_MIC_ARCHIVE`), when
   * they have one. A reloaded page publishes a new one under a new sid.
   */
  archiveTrack: null as string | null,
  /** Every Track Egress output path the archive was started on, in order. */
  archiveOutputs: [] as string[],
  next: 0,
  reset() {
    this.egresses.clear();
    this.remux.clear();
    this.starts = [];
    this.stops = [];
    this.remuxStarts = [];
    this.remuxStops = [];
    this.remuxRebinds = [];
    this.screenPublished = true;
    this.screenTrack = "TR_SCREEN";
    this.cameraTracks = [];
    this.archiveTrack = null;
    this.archiveOutputs = [];
    this.next = 0;
  },
};

const fakeEgress = {
  startTrackCompositeEgress: async (
    roomName: string,
    output: { filenamePrefix?: string },
    tracks?: { videoTrackId?: string },
  ) => {
    box.next += 1;
    const egressId = `EG_${box.next}`;
    // `-r<ms>` is an egress run of an in-place restart: the same session.
    const match = /\/(\d+)-([a-z0-9]+)(?:-r\d+)?$/.exec(output.filenamePrefix ?? "");
    box.egresses.set(egressId, {
      egressId,
      room: roomName,
      startedAt: Number(match?.[1] ?? 0),
      rung: match?.[2] ?? "?",
      startedMs: Date.now(),
      stoppedMs: null,
      videoTrackId: tracks?.videoTrackId,
    });
    box.starts.push(egressId);
    return { egressId };
  },
  startTrackEgress: async (
    roomName: string,
    output: { filepath?: string },
    trackId: string,
  ) => {
    box.next += 1;
    const egressId = `EG_${box.next}`;
    const match = /\/(\d+)-mic(?:-r\d+)?\.ogg$/.exec(output.filepath ?? "");
    box.egresses.set(egressId, {
      egressId,
      room: roomName,
      startedAt: Number(match?.[1] ?? 0),
      rung: "mic",
      startedMs: Date.now(),
      stoppedMs: null,
      videoTrackId: trackId,
    });
    box.archiveOutputs.push(output.filepath ?? "");
    return { egressId };
  },
  stopEgress: async (egressId: string) => {
    const egress = box.egresses.get(egressId);
    if (egress && egress.stoppedMs === null) {
      egress.stoppedMs = Date.now();
    }
    box.stops.push(egressId);
  },
  listEgress: async () =>
    [...box.egresses.values()]
      .filter((egress) => egress.stoppedMs === null)
      .map((egress) => ({
        egressId: egress.egressId,
        status: EgressStatus.EGRESS_ACTIVE,
        roomName: egress.room,
        startedAt: egress.startedMs,
      })),
};

const REMUX_CONTROL = "https://egress.example.test:8443";

/** `pqp-remuxd`'s control API, over the same `fetch` seam the real client uses. */
async function fakeRemuxApi(url: string, init: RequestInit): Promise<Response> {
  const path = url.slice(REMUX_CONTROL.length);
  const method = (init.method ?? "GET").toUpperCase();
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  const describeSession = (session: BoxRemux) => ({
    sessionId: session.sessionId,
    room: session.room,
    channelId: session.room,
    subscribed: true,
    startedAtMs: session.startedMs,
    lastPartAtMs: Date.now(),
    lastIdrAtMs: Date.now(),
    openSegmentMs: null,
    partsWritten: 1 + Math.floor((Date.now() - session.startedMs) / 100),
    bytesServed: 0,
    state: "running",
    demoted: false,
    demotedReason: null,
  });
  if (method === "GET" && path === "/sessions") {
    return json({
      sessions: [...box.remux.values()]
        .filter((session) => session.stoppedMs === null)
        .map(describeSession),
    });
  }
  if (method === "POST" && path === "/sessions") {
    const body = JSON.parse(String(init.body)) as { sessionId: string; room: string };
    const existing = box.remux.get(body.sessionId);
    if (!existing || existing.stoppedMs !== null) {
      box.remux.set(body.sessionId, {
        sessionId: body.sessionId,
        room: body.room,
        startedMs: Date.now(),
        stoppedMs: null,
      });
      box.remuxStarts.push(body.sessionId);
    }
    return json(describeSession(box.remux.get(body.sessionId)!), 201);
  }
  const rebind = /^\/sessions\/([^/]+)\/rebind$/.exec(path);
  if (method === "POST" && rebind) {
    const session = box.remux.get(rebind[1]!);
    if (!session || session.stoppedMs !== null) {
      return json({ error: "session not found" }, 404);
    }
    const { presenterIdentity } = JSON.parse(String(init.body)) as { presenterIdentity: string };
    box.remuxRebinds.push({ sessionId: session.sessionId, presenterIdentity });
    return json({ sessionId: session.sessionId, presenterIdentity, result: "bound" });
  }
  if (method === "DELETE" && path.startsWith("/sessions/")) {
    const id = path.slice("/sessions/".length);
    const session = box.remux.get(id);
    if (session && session.stoppedMs === null) {
      session.stoppedMs = Date.now();
    }
    box.remuxStops.push(id);
    return new Response(null, { status: 204 });
  }
  return json({ error: "not found" }, 404);
}

// ---------------------------------------------------------------------------
// One graph per API process.
// ---------------------------------------------------------------------------

type BusModule = typeof import("../lib/bus.js");
type VoiceModule = typeof import("./voice.js");
type SocketsModule = typeof import("./sockets.js");
type EgressModule = typeof import("../voice/hls-egress.js");
type RemuxModule = typeof import("../voice/hls-remux.js");
type CleanupModule = typeof import("../voice/hls-cleanup.js");
type RegistryModule = typeof import("../voice/registry.js");
type DbModule = typeof import("../db.js");

interface Instance {
  name: string;
  bus: BusModule;
  voice: VoiceModule;
  sockets: SocketsModule;
  egress: EgressModule;
  remux: RemuxModule;
  cleanup: CleanupModule;
  registry: RegistryModule;
  db: DbModule;
  dead: boolean;
}

let hub = createMemoryHub();
const pools: DbModule[] = [];
const booted: Instance[] = [];

/**
 * A process starting: its own module graph, joined to the cluster bus, its
 * heartbeat written, and the boot reconcile run exactly as `index.ts` runs it
 * (conventional adoption, then the LL one).
 */
async function bootInstance(name: string): Promise<Instance> {
  vi.resetModules();
  const bus = (await import("../lib/bus.js")) as BusModule;
  const db = (await import("../db.js")) as DbModule;
  const voice = (await import("./voice.js")) as VoiceModule;
  const sockets = (await import("./sockets.js")) as SocketsModule;
  const egress = (await import("../voice/hls-egress.js")) as EgressModule;
  const remux = (await import("../voice/hls-remux.js")) as RemuxModule;
  const cleanup = (await import("../voice/hls-cleanup.js")) as CleanupModule;
  const registry = (await import("../voice/registry.js")) as RegistryModule;
  bus.setBusTransport(bus.createMemoryTransport(hub));
  egress.setLiveHlsTestHooks({
    egress: fakeEgress,
    findTracks: async () =>
      box.screenPublished
        ? {
            videoTrackId: box.screenTrack,
            audioTrackId: "TR_MUSIC",
            sourceHeight: 720,
            ...(box.archiveTrack ? { micArchiveTrackId: box.archiveTrack } : {}),
            ...(box.cameraTracks.length > 0
              ? {
                  cameraTrackId: box.cameraTracks[0],
                  ...(box.cameraTracks.length > 1
                    ? { cameraTrackIds: [...box.cameraTracks] }
                    : {}),
                }
              : {}),
          }
        : null,
    playlistReady: true,
  });
  remux.setHlsRemuxTestHooks({ fetch: fakeRemuxApi });
  await registry.heartbeatVoiceInstance();
  const instance: Instance = {
    name,
    bus,
    voice,
    sockets,
    egress,
    remux,
    cleanup,
    registry,
    db,
    dead: false,
  };
  booted.push(instance);
  await cleanup.reconcileStaleHlsSessions();
  if (remux.isLiveHlsLLEnabled()) {
    await remux.adoptLlHlsSessions();
  }
  return instance;
}

/**
 * A process going away the way a deploy takes it: every socket closes with
 * the seat held for resume (what the drain's 1001 does), the lease is
 * withdrawn (`shutdown` in `index.ts`), and nothing it held in memory
 * survives. The media box is untouched.
 */
async function drainAndKill(instance: Instance, sockets: WebSocket[]): Promise<void> {
  for (const socket of sockets) {
    instance.voice.removeVoicePeerBySocket(socket);
  }
  await instance.registry.settleVoiceRegistryWrites();
  instance.dead = true;
  instance.voice.resetVoicePeers();
  instance.egress.resetLiveHlsForTests();
  await instance.bus.closeBus();
  await pools[0]!.getPool().query(
    `DELETE FROM voice_instances WHERE instance_id = $1`,
    [instance.bus.INSTANCE_ID],
  );
  await instance.db.closePool().catch(() => undefined);
}

interface Frame {
  type: string;
  [key: string]: unknown;
}

function recorder(): { socket: WebSocket; frames: Frame[] } {
  const frames: Frame[] = [];
  const socket = {
    readyState: 1,
    send: (payload: string) => frames.push(JSON.parse(payload) as Frame),
    on: () => {},
    close: () => {},
  } as unknown as WebSocket;
  return { socket, frames };
}

function asUser(id: string): DbUser {
  return {
    id,
    display_name: `User ${id.slice(0, 8)}`,
    avatar_url: null,
  } as unknown as DbUser;
}

async function waitFor(check: () => boolean | Promise<boolean>, what: string, ms = 8_000) {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) {
      if (process.env.DEBUG_DRILL) {
        for (const [name, detail] of logEvent.mock.calls) {
          if (/hls|resume|Resume|orphan/i.test(String(name))) {
            console.error(name, JSON.stringify(detail).slice(0, 300));
          }
        }
      }
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/**
 * How long a test waits for a session to move to the other machine. A
 * handover is about six database round trips in a row across two processes:
 * the new seat is written, the owner hears over the bus, reads the registry,
 * releases the rows, and the other machine reads them and adopts. Delaying
 * every registry read in this file showed the wait grows by about six times
 * the read latency (100 ms per read: 0.7 s, 1 s per read: 6.2 s), so 8 s runs
 * out at roughly 1.3 s per read. CI runs three test files at once on a small
 * runner against one Postgres. If a lookup also answers before the new seat
 * lands, the owner asks again after its 10 s recheck (`SHARER_RECHECK_MS`), so
 * 15 s keeps a slow run from failing a session that was still arriving.
 * A session that really never moves still fails, 15 s later.
 */
const HANDOVER_WAIT_MS = 15_000;

interface Presenter {
  userId: string;
  peerId: string;
  resumeToken: string;
  socket: WebSocket;
  /** Every frame this presenter's socket was sent, in order. */
  frames: Frame[];
}

async function presenterJoinsAndShares(
  instance: Instance,
  userId: string,
  channel: string,
): Promise<Presenter> {
  const rec = recorder();
  const user = asUser(userId);
  instance.sockets.setAuthenticatedSocket(rec.socket, user);
  await instance.voice.handleVoiceMessage(
    { socket: rec.socket, user },
    { type: "join-voice-room", voiceChannelId: channel, resume: true },
  );
  const welcome = rec.frames.find((frame) => frame.type === "welcome");
  if (!welcome) {
    throw new Error(`join was refused: ${JSON.stringify(rec.frames)}`);
  }
  await instance.voice.handleVoiceMessage(
    { socket: rec.socket, user },
    { type: "set-sharing-screen", sharing: true },
  );
  return {
    userId,
    peerId: welcome.peerId as string,
    resumeToken: welcome.resumeToken as string,
    socket: rec.socket,
    frames: rec.frames,
  };
}

/** The presenter's client reconnecting and resuming its seat on `instance`. */
async function presenterResumes(
  instance: Instance,
  presenter: Presenter,
  channel: string,
): Promise<void> {
  const rec = recorder();
  const user = asUser(presenter.userId);
  instance.sockets.setAuthenticatedSocket(rec.socket, user);
  await instance.voice.handleVoiceMessage(
    { socket: rec.socket, user },
    {
      type: "join-voice-room",
      voiceChannelId: channel,
      resume: true,
      resumePeerId: presenter.peerId,
      resumeToken: presenter.resumeToken,
    },
  );
  const welcome = rec.frames.find((frame) => frame.type === "welcome");
  if (!welcome || welcome.peerId !== presenter.peerId || welcome.resumed !== true) {
    throw new Error(`resume did not reattach the seat: ${JSON.stringify(rec.frames)}`);
  }
  presenter.socket = rec.socket;
  if (typeof welcome.resumeToken === "string") {
    presenter.resumeToken = welcome.resumeToken;
  }
  // What every client does after a resume: re-declare its state, the share
  // included. This is the frame that reached `pushLiveHls` on api-b at
  // 06:00:42.936 in the rehearsal.
  await instance.voice.handleVoiceMessage(
    { socket: rec.socket, user },
    { type: "set-sharing-screen", sharing: true },
  );
}

/** A viewer with a seat arriving and leaving: both reach `pushLiveHls`. */
async function viewerVisits(instance: Instance, channel: string): Promise<void> {
  const rec = recorder();
  const user = asUser(randomUUID());
  instance.sockets.setAuthenticatedSocket(rec.socket, user);
  await instance.voice.handleVoiceMessage(
    { socket: rec.socket, user },
    { type: "join-voice-room", voiceChannelId: channel, resume: true },
  );
  await instance.voice.handleVoiceMessage(
    { socket: rec.socket, user },
    { type: "leave-voice-room" },
  );
  await instance.registry.settleVoiceRegistryWrites();
}

function owners(channel: string): string[] {
  return booted
    .filter((instance) => !instance.dead && instance.egress.liveHlsOwnsChannel(channel))
    .map((instance) => instance.name);
}

/**
 * What the audience sees, sampled every 25 ms for the whole drill: which
 * session is on the box for this channel, how many ladders are running, and
 * the playlist's media sequence, which advances only while its transcode is
 * alive.
 */
function startViewer(channel: string, mode: "conventional" | "ll") {
  const samples: { at: number; sessions: number[]; running: number; sequence: number | null }[] = [];
  const read = () => {
    const now = Date.now();
    if (mode === "conventional") {
      const live = [...box.egresses.values()].filter(
        (egress) => egress.room === channel && egress.stoppedMs === null,
      );
      const sessions = [...new Set(live.map((egress) => egress.startedAt))];
      const primary = live.sort((a, b) => a.startedMs - b.startedMs)[0];
      samples.push({
        at: now,
        sessions,
        running: sessions.length,
        sequence: primary ? Math.floor((now - primary.startedMs) / 25) : null,
      });
    } else {
      const live = [...box.remux.values()].filter(
        (session) => session.room === channel && session.stoppedMs === null,
      );
      samples.push({
        at: now,
        sessions: live.map((session) => session.startedMs),
        running: live.length,
        sequence: live[0] ? Math.floor((now - live[0].startedMs) / 25) : null,
      });
    }
  };
  read();
  const timer = setInterval(read, 25);
  return {
    samples,
    stop: () => {
      clearInterval(timer);
      read();
    },
  };
}

async function sessionRows(channel: string) {
  const result = await pools[0]!.getPool().query<{
    object_prefix: string;
    ended_at: Date | null;
    instance_id: string | null;
    mode: string;
  }>(
    `SELECT object_prefix, ended_at, instance_id, mode
       FROM hls_sessions WHERE channel_id = $1 ORDER BY object_prefix`,
    [channel],
  );
  return result.rows;
}

const ENV_KEYS = [
  "VOICE_REGISTRY",
  "HLS_NO_SHARER_GRACE_MS",
  "HLS_PRESENTER_RETURN_GRACE_MS",
  "LIVE_HLS_ENABLED",
  "LIVE_HLS_PUBLIC_BASE_URL",
  "LIVE_HLS_S3_BUCKET",
  "LIVE_HLS_S3_ACCESS_KEY_ID",
  "LIVE_HLS_S3_SECRET_ACCESS_KEY",
  "LIVE_HLS_S3_ENDPOINT",
  "LIVE_HLS_LADDER",
  "LIVE_HLS_LL",
  "LIVE_HLS_REMUX_CONTROL_URL",
  "LIVE_HLS_REMUX_CONTROL_SECRET",
  "LIVE_HLS_REMUX_ORIGIN_URL",
  "LIVE_HLS_PLAYLIST_BASE_URL",
  "LIVE_HLS_MIC_ARCHIVE",
] as const;
const savedEnv = new Map<string, string | undefined>();

describeDb("a watch party survives a rolling deploy of both API machines", () => {
  beforeAll(async () => {
    vi.resetModules();
    const db = (await import("../db.js")) as DbModule;
    await db.initDb();
    pools.push(db);
  });

  afterAll(async () => {
    await Promise.all(pools.map((db) => db.closePool().catch(() => undefined)));
  });

  beforeEach(async () => {
    for (const key of ENV_KEYS) {
      savedEnv.set(key, process.env[key]);
    }
    process.env.VOICE_REGISTRY = "postgres";
    // SHORT ON PURPOSE. The grace is what ended the rehearsal's party, and at
    // five seconds a regression would only show up if the drill happened to
    // outlast it. At 300 ms the old behaviour ends the session inside every
    // single step below, so this file cannot pass by being quick.
    process.env.HLS_NO_SHARER_GRACE_MS = "300";
    // Short for the same reason: the drill's genuine end of share has to end
    // the broadcast within its bound, and the return window tests set their
    // own.
    process.env.HLS_PRESENTER_RETURN_GRACE_MS = "1000";
    process.env.LIVE_HLS_ENABLED = "true";
    process.env.LIVE_HLS_PUBLIC_BASE_URL = "https://live.example.test";
    process.env.LIVE_HLS_S3_BUCKET = "pqp-live-test";
    process.env.LIVE_HLS_S3_ACCESS_KEY_ID = "ak";
    process.env.LIVE_HLS_S3_SECRET_ACCESS_KEY = "sk";
    process.env.LIVE_HLS_S3_ENDPOINT = "https://s3.example.test";
    process.env.LIVE_HLS_LADDER = "720p30,480p30";
    hub = createMemoryHub();
    box.reset();
    logEvent.mockClear();
    vi.spyOn(console, "log").mockImplementation(() => {});
    const pool = pools[0]!.getPool();
    await pool.query(
      `TRUNCATE voice_rooms, voice_peers, voice_retired_peers, voice_instances,
                hls_sessions, channel_sessions, users, servers, channels
       RESTART IDENTITY CASCADE`,
    );
    const owner = await pool.query<{ id: string }>(
      `INSERT INTO users (clerk_id, display_name, username, discriminator)
       VALUES ($1, 'Host', $1, '0001') RETURNING id`,
      [`clerk_${randomUUID().slice(0, 8)}`],
    );
    const server = await pool.query<{ id: string }>(
      `INSERT INTO servers (name, owner_id) VALUES ('Ensaio', $1) RETURNING id`,
      [owner.rows[0]!.id],
    );
    fixture.serverId = server.rows[0]!.id;
    const channel = await pool.query<{ id: string }>(
      `INSERT INTO channels (server_id, name, type, position)
       VALUES ($1, 'cinema', 'watch_party', 0) RETURNING id`,
      [fixture.serverId],
    );
    fixture.channelId = channel.rows[0]!.id;
  });

  afterEach(async () => {
    for (const instance of booted) {
      if (instance.dead) {
        continue;
      }
      instance.voice.resetVoicePeers();
      instance.egress.resetLiveHlsForTests();
      await instance.bus.closeBus();
      await instance.db.closePool().catch(() => undefined);
    }
    booted.length = 0;
    for (const key of ENV_KEYS) {
      const value = savedEnv.get(key);
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
    vi.restoreAllMocks();
  });

  async function drill(mode: "conventional" | "ll") {
    const channel = fixture.channelId;
    const a1 = await bootInstance("api-a#1");
    const b1 = await bootInstance("api-b#1");
    const presenter = await presenterJoinsAndShares(a1, randomUUID(), channel);

    // Announced, not merely started: the room exists before its first playlist.
    await waitFor(
      () => (a1.egress.liveHlsStreamFor(channel) ?? a1.remux.llStreamFor(channel)) !== null,
      "the show to go live",
    );
    expect(owners(channel)).toEqual(["api-a#1"]);
    const liveStream =
      a1.egress.liveHlsStreamFor(channel) ?? a1.remux.llStreamFor(channel);
    expect(liveStream?.mode ?? "conventional").toBe(mode);
    const startedAt = liveStream!.startedAt;
    const startsAtGoLive = mode === "conventional" ? box.starts.length : box.remuxStarts.length;
    expect(startsAtGoLive).toBeGreaterThan(0);
    // The other machine has heard about the party (its audience needs it).
    await waitFor(
      async () => (await b1.voice.getChannelLiveState(channel)).stream?.startedAt === startedAt,
      "api-b to learn the show is live",
    );

    const viewer = startViewer(channel, mode);
    const ownership: string[][] = [];
    const watchOwners = setInterval(() => ownership.push(owners(channel)), 25);

    // ---- api-a restarts. Its new process adopts the ladder at boot, and the
    // presenter's socket resumes on api-b: the rehearsal's first failure.
    await drainAndKill(a1, [presenter.socket]);
    const a2 = await bootInstance("api-a#2");
    expect(owners(channel)).toEqual(["api-a#2"]);
    await presenterResumes(b1, presenter, channel);
    await waitFor(() => owners(channel).join() === "api-b#1", "the session to follow the presenter to api-b", HANDOVER_WAIT_MS);
    // Longer than the grace that used to end it, with the presenter on api-b.
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(owners(channel)).toEqual(["api-b#1"]);

    // ---- api-b restarts. Its new process adopts at boot BEFORE the presenter
    // is back, and the presenter lands on api-a#2.
    await drainAndKill(b1, [presenter.socket]);
    const b2 = await bootInstance("api-b#2");
    expect(owners(channel)).toEqual(["api-b#2"]);
    // A beat with the presenter nowhere at all, while the audience keeps
    // arriving on api-b#2 (every join and leave reconciles the channel, which
    // is how the rehearsal's owner found "no sharer" in the first place). The
    // seat is held for resume, so the broadcast is too.
    await viewerVisits(b2, channel);
    await new Promise((resolve) => setTimeout(resolve, 800));
    await viewerVisits(b2, channel);
    await b2.voice.sweepHlsSharersWithoutSession();
    expect(owners(channel)).toEqual(["api-b#2"]);
    await presenterResumes(a2, presenter, channel);
    await waitFor(() => owners(channel).join() === "api-a#2", "the session to follow the presenter to api-a#2", HANDOVER_WAIT_MS);

    // ---- no deploy, just a blip: the presenter's socket drops on api-a#2
    // and reconnects through the proxy to api-b#2, both machines alive. The
    // rehearsal's second failure.
    a2.voice.removeVoicePeerBySocket(presenter.socket);
    await a2.registry.settleVoiceRegistryWrites();
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(owners(channel)).toEqual(["api-a#2"]);
    await presenterResumes(b2, presenter, channel);
    await waitFor(() => owners(channel).join() === "api-b#2", "the session to follow the presenter to api-b#2", HANDOVER_WAIT_MS);
    await new Promise((resolve) => setTimeout(resolve, 800));
    // And the sweep, run on both machines, changes nothing on a healthy party.
    await a2.voice.sweepHlsSharersWithoutSession();
    await b2.voice.sweepHlsSharersWithoutSession();

    clearInterval(watchOwners);
    viewer.stop();

    // ---- what the audience saw.
    const samples = viewer.samples;
    expect(samples.length).toBeGreaterThan(100);
    // Exactly one ladder at every sample: never zero, never two.
    expect(samples.filter((sample) => sample.running !== 1)).toEqual([]);
    // The same session all the way through, so no viewer reloaded anything.
    const sessions = new Set(samples.flatMap((sample) => sample.sessions));
    expect(sessions.size).toBe(1);
    // And its playlist kept moving.
    for (let i = 1; i < samples.length; i += 1) {
      expect(samples[i]!.sequence!).toBeGreaterThanOrEqual(samples[i - 1]!.sequence!);
    }
    expect(samples.at(-1)!.sequence! - samples[0]!.sequence!).toBeGreaterThan(100);
    // At most one machine monitoring it at any moment (zero only in the
    // instant between a handover's release and the adoption).
    expect(ownership.filter((names) => names.length > 1)).toEqual([]);
    // Nothing started after go-live, nothing stopped, no row closed.
    expect(mode === "conventional" ? box.starts.length : box.remuxStarts.length).toBe(startsAtGoLive);
    expect(box.stops).toEqual([]);
    expect(box.remuxStops).toEqual([]);
    const rows = await sessionRows(channel);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.filter((row) => row.ended_at !== null)).toEqual([]);
    expect(rows.every((row) => row.instance_id === b2.bus.INSTANCE_ID)).toBe(true);
    expect(logEvent).not.toHaveBeenCalledWith("voice.hlsStopped", expect.anything());
    expect(logEvent).not.toHaveBeenCalledWith("voice.hlsLlStopped", expect.anything());
    // The paths that did it, counted where they ran.
    expect(logEvent).toHaveBeenCalledWith(
      "voice.hlsHandedOver",
      expect.objectContaining({ channelId: channel, mode }),
    );
    expect(logEvent).toHaveBeenCalledWith(
      "voice.hlsSharerHeld",
      expect.objectContaining({ channelId: channel, reason: "seat-orphaned" }),
    );

    // ---- and a presenter who REALLY stops sharing still ends it promptly.
    const stoppedAt = Date.now();
    await b2.voice.handleVoiceMessage(
      { socket: presenter.socket, user: asUser(presenter.userId) },
      { type: "set-sharing-screen", sharing: false },
    );
    await waitFor(
      () =>
        mode === "conventional"
          ? [...box.egresses.values()].every((egress) => egress.stoppedMs !== null)
          : [...box.remux.values()].every((session) => session.stoppedMs !== null),
      "a genuine end of share to end the broadcast",
    );
    expect(Date.now() - stoppedAt).toBeLessThan(3_000);
    expect(owners(channel)).toEqual([]);
    return { startedAt };
  }

  it("conventional ladder: the same session, one ladder, a moving playlist, through both restarts and a blip", async () => {
    await drill("conventional");
  }, 90_000);

  /**
   * 2026-09-24 07:51:37 to 07:51:41: the new process adopted the ladder after
   * a rolling restart, the presenter resumed and republished the screen on a
   * new track sid, and the session was stopped and a new one started. Then
   * an egress died. Both are the same party now: new egress RUNS under the
   * same `startedAt`, recorded on the rows, the audience never re-attaching.
   */
  it("conventional: a screen track replaced after a deploy's adoption, then a dead egress, keep the session", async () => {
    const channel = fixture.channelId;
    const a1 = await bootInstance("api-a#1");
    const presenter = await presenterJoinsAndShares(a1, randomUUID(), channel);
    // Announced, not merely started: the room exists before its first playlist.
    await waitFor(() => a1.egress.liveHlsStreamFor(channel) !== null, "the show to go live");
    const startedAt = a1.egress.liveHlsStreamFor(channel)!.startedAt;
    const viewer = startViewer(channel, "conventional");

    await drainAndKill(a1, [presenter.socket]);
    const a2 = await bootInstance("api-a#2");
    expect(owners(channel)).toEqual(["api-a#2"]);
    // The resumed client republishes its screen: a new sid on the SFU.
    box.screenTrack = "TR_SCREEN_AFTER_RESUME";
    await presenterResumes(a2, presenter, channel);
    await waitFor(
      () =>
        logEvent.mock.calls.some(
          ([name, detail]) =>
            name === "voice.hlsRungRestartedInPlace" &&
            (detail as { reason?: string }).reason === "screen-track-replaced",
        ),
      "the ladder to restart in place on the new track",
    );
    expect(a2.egress.liveHlsStreamFor(channel)?.startedAt).toBe(startedAt);

    // Then the new primary egress dies on the media box.
    const primary = [...box.egresses.values()]
      .filter((egress) => egress.room === channel && egress.stoppedMs === null)
      .find((egress) => egress.rung === "480p30")!;
    primary.stoppedMs = Date.now();
    await a2.egress.checkLiveHlsHealth(Date.now() + 60_000);
    await waitFor(
      () =>
        logEvent.mock.calls.some(
          ([name, detail]) =>
            name === "voice.hlsRungRestartedInPlace" &&
            (detail as { reason?: string }).reason === "egress-ended",
        ),
      "the ladder to restart in place after the egress died",
      12_000,
    );
    viewer.stop();

    // One session on the box, from go-live to now.
    expect(new Set(viewer.samples.flatMap((sample) => sample.sessions))).toEqual(
      new Set([startedAt]),
    );
    expect([...box.egresses.values()].every((egress) => egress.startedAt === startedAt)).toBe(true);
    // Never two ladders at once.
    expect(viewer.samples.filter((sample) => sample.running > 1)).toEqual([]);
    expect(logEvent).not.toHaveBeenCalledWith("voice.hlsStopped", expect.anything());

    // The rows: one per rung, still open, with every run on them in order and
    // one monotonic sequence line.
    const rows = await pools[0]!.getPool().query<{
      rung: string;
      ended_at: Date | null;
      runs: { suffix: string; base: number }[] | null;
      egress_id: string;
    }>(
      `SELECT rung, ended_at, runs, egress_id FROM hls_sessions
        WHERE channel_id = $1 AND rung IN ('480p30', '720p30') ORDER BY rung`,
      [channel],
    );
    expect(rows.rows).toHaveLength(2);
    for (const row of rows.rows) {
      expect(row.ended_at).toBeNull();
      expect(row.runs).toHaveLength(3);
      expect(row.runs![0]).toEqual({ suffix: "", base: 0 });
      expect(row.runs![1]!.base).toBeGreaterThan(0);
      expect(row.runs![2]!.base).toBeGreaterThan(row.runs![1]!.base);
      expect(row.runs![1]!.suffix).toMatch(/^-r\d+$/);
      // The row names the egress writing the LAST run.
      expect(box.egresses.get(row.egress_id)?.stoppedMs).toBeNull();
    }
  }, 60_000);

  it("low-latency (pqp-remux): the same, for an LL session", async () => {
    process.env.LIVE_HLS_LL = "true";
    process.env.LIVE_HLS_REMUX_CONTROL_URL = REMUX_CONTROL;
    process.env.LIVE_HLS_REMUX_CONTROL_SECRET = "test-remux-secret";
    process.env.LIVE_HLS_REMUX_ORIGIN_URL = "https://hls-origin.example.test";
    // The edge front: nothing else can serve an LL playlist, so without it
    // the mode resolves to the ladder (`llPlaylistFrontConfigured`).
    process.env.LIVE_HLS_PLAYLIST_BASE_URL = "https://hls.example.test";
    const pool = pools[0]!.getPool();
    const host = await pool.query<{ owner_id: string }>(
      `SELECT owner_id FROM servers WHERE id = $1`,
      [fixture.serverId],
    );
    await pool.query(
      `INSERT INTO channel_sessions
         (channel_id, title, status, created_by, low_latency_requested)
       VALUES ($1, 'Ensaio', 'live', $2, TRUE)`,
      [fixture.channelId, host.rows[0]!.owner_id],
    );
    await drill("ll");
  }, 90_000);

  it("low-latency: the same person back under a NEW peer id on the other machine keeps the session, rebound on the box", async () => {
    // A reconnect that could NOT resume (a fresh peer id), landing on the
    // other replica: the case #802's handover did not cover, because a new
    // peer id was a new presenter to both machines. The old seat is held for
    // its resume window, which used to freeze the broadcast on api-a for that
    // whole window while api-b stood down, and then end it for a new one.
    process.env.LIVE_HLS_LL = "true";
    process.env.LIVE_HLS_REMUX_CONTROL_URL = REMUX_CONTROL;
    process.env.LIVE_HLS_REMUX_CONTROL_SECRET = "test-remux-secret";
    process.env.LIVE_HLS_REMUX_ORIGIN_URL = "https://hls-origin.example.test";
    process.env.LIVE_HLS_PLAYLIST_BASE_URL = "https://hls.example.test";
    const pool = pools[0]!.getPool();
    const host = await pool.query<{ owner_id: string }>(
      `SELECT owner_id FROM servers WHERE id = $1`,
      [fixture.serverId],
    );
    await pool.query(
      `INSERT INTO channel_sessions
         (channel_id, title, status, created_by, low_latency_requested)
       VALUES ($1, 'Ensaio', 'live', $2, TRUE)`,
      [fixture.channelId, host.rows[0]!.owner_id],
    );
    const channel = fixture.channelId;
    const a = await bootInstance("api-a");
    const b = await bootInstance("api-b");
    const userId = randomUUID();
    const presenter = await presenterJoinsAndShares(a, userId, channel);
    await waitFor(() => owners(channel).join() === "api-a", "the show to go live on api-a");
    const live = a.remux.llStreamFor(channel)!;
    expect(live.mode).toBe("ll");
    const [sessionId] = box.remuxStarts;
    const viewer = startViewer(channel, "ll");

    // The socket drops on api-a (its seat held for resume), and the client
    // comes back WITHOUT resuming: a new peer id, on api-b.
    a.voice.removeVoicePeerBySocket(presenter.socket);
    await a.registry.settleVoiceRegistryWrites();
    const again = await presenterJoinsAndShares(b, userId, channel);
    expect(again.peerId).not.toBe(presenter.peerId);
    await b.registry.settleVoiceRegistryWrites();
    // api-a's next look finds the same person sharing on api-b.
    await viewerVisits(a, channel);
    await waitFor(() => owners(channel).join() === "api-b", "the session to follow the person to api-b", HANDOVER_WAIT_MS);
    await waitFor(
      () => box.remuxRebinds.some((call) => call.presenterIdentity === again.peerId),
      "the box to be told who to follow now",
    );
    await waitFor(() => llRebindWritten(channel, again.peerId), "the rebind to reach the row", HANDOVER_WAIT_MS);
    await new Promise((resolve) => setTimeout(resolve, 500));
    viewer.stop();

    // One session on the box the whole way through, rebound, never replaced.
    expect(box.remuxStarts).toEqual([sessionId]);
    expect(box.remuxStops).toEqual([]);
    expect(box.remuxRebinds).toEqual([{ sessionId, presenterIdentity: again.peerId }]);
    expect(viewer.samples.filter((sample) => sample.running !== 1)).toEqual([]);
    expect(b.remux.llStreamFor(channel)).toEqual(
      expect.objectContaining({
        startedAt: live.startedAt,
        hlsUrl: live.hlsUrl,
        presenterPeerId: again.peerId,
      }),
    );
    const rows = await pool.query<{ presenter_peer_id: string; ended_at: Date | null; instance_id: string }>(
      `SELECT presenter_peer_id, ended_at, instance_id FROM hls_sessions WHERE channel_id = $1 AND mode = 'll'`,
      [channel],
    );
    expect(rows.rows).toEqual([
      expect.objectContaining({
        presenter_peer_id: again.peerId,
        ended_at: null,
        instance_id: b.bus.INSTANCE_ID,
      }),
    ]);
    expect(logEvent).toHaveBeenCalledWith(
      "voice.hlsLlRebound",
      expect.objectContaining({
        channelId: channel,
        reason: "presenter-reconnected",
        from: presenter.peerId,
        to: again.peerId,
      }),
    );
    expect(logEvent).not.toHaveBeenCalledWith("voice.hlsLlStopped", expect.anything());
  }, 60_000);

  // -------------------------------------------------------------------------
  // THE PRESENTER RELOADS THE PAGE. Production rehearsal B, 2026-09-24 ~17:15Z:
  // a reload is a clean leave (the seat is gone, not held for resume), the
  // five-second grace ended the LL session before the page was back, and the
  // presenter's return under a new peer id started a new one. Now the party
  // waits for its presenter (`HLS_PRESENTER_RETURN_GRACE_MS`).
  // -------------------------------------------------------------------------

  async function enableLlParty(): Promise<void> {
    process.env.LIVE_HLS_LL = "true";
    process.env.LIVE_HLS_REMUX_CONTROL_URL = REMUX_CONTROL;
    process.env.LIVE_HLS_REMUX_CONTROL_SECRET = "test-remux-secret";
    process.env.LIVE_HLS_REMUX_ORIGIN_URL = "https://hls-origin.example.test";
    process.env.LIVE_HLS_PLAYLIST_BASE_URL = "https://hls.example.test";
    const pool = pools[0]!.getPool();
    const host = await pool.query<{ owner_id: string }>(
      `SELECT owner_id FROM servers WHERE id = $1`,
      [fixture.serverId],
    );
    await pool.query(
      `INSERT INTO channel_sessions
         (channel_id, title, status, created_by, low_latency_requested)
       VALUES ($1, 'Ensaio', 'live', $2, TRUE)`,
      [fixture.channelId, host.rows[0]!.owner_id],
    );
  }

  /**
   * The END of a rebind. The box is asked first and the API writes the
   * presenter's row and logs `voice.hlsLlRebound` only after it answers, so
   * seeing the box call does not mean either has happened yet.
   */
  async function llRebindWritten(channel: string, peerId: string): Promise<boolean> {
    const rows = await pools[0]!.getPool().query<{ presenter_peer_id: string }>(
      `SELECT presenter_peer_id FROM hls_sessions WHERE channel_id = $1 AND mode = 'll'`,
      [channel],
    );
    return (
      rows.rows.some((row) => row.presenter_peer_id === peerId) &&
      logEvent.mock.calls.some(([event]) => event === "voice.hlsLlRebound")
    );
  }

  async function presenterLeaves(instance: Instance, presenter: Presenter): Promise<void> {
    await instance.voice.handleVoiceMessage(
      { socket: presenter.socket, user: asUser(presenter.userId) },
      { type: "leave-voice-room" },
    );
    await instance.registry.settleVoiceRegistryWrites();
  }

  it("low-latency: a presenter page reload continues the SAME session (same machine)", async () => {
    await enableLlParty();
    process.env.HLS_PRESENTER_RETURN_GRACE_MS = "30000";
    const channel = fixture.channelId;
    const a = await bootInstance("api-a");
    await bootInstance("api-b");
    const userId = randomUUID();
    const presenter = await presenterJoinsAndShares(a, userId, channel);
    await waitFor(() => owners(channel).join() === "api-a", "the show to go live");
    const live = a.remux.llStreamFor(channel)!;
    const [sessionId] = box.remuxStarts;

    await presenterLeaves(a, presenter);
    // Well past the five-second blink's 300 ms here: still live.
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(a.remux.llStreamFor(channel)?.startedAt).toBe(live.startedAt);
    expect(box.remuxStops).toEqual([]);

    const back = await presenterJoinsAndShares(a, userId, channel);
    expect(back.peerId).not.toBe(presenter.peerId);
    // Wait for the END of the rebind, not for the box to be asked: after the
    // box answers, `rebindLlSession` still writes the presenter row and only
    // then logs `voice.hlsLlRebound` and moves `llStreamFor`. Waiting on the
    // box call alone raced that write and failed on busy CI runners with the
    // log assertion below seeing 12 calls and no rebind.
    await waitFor(
      () =>
        box.remuxRebinds.some((call) => call.presenterIdentity === back.peerId) &&
        logEvent.mock.calls.some(([event]) => event === "voice.hlsLlRebound"),
      "the box to follow the reloaded page",
    );

    expect(box.remuxStarts).toEqual([sessionId]);
    expect(box.remuxStops).toEqual([]);
    expect(a.remux.llStreamFor(channel)).toEqual(
      expect.objectContaining({ startedAt: live.startedAt, presenterPeerId: back.peerId }),
    );
    expect(logEvent).toHaveBeenCalledWith(
      "voice.hlsPresenterReturnHeld",
      expect.objectContaining({ channelId: channel, presenterPeerId: presenter.peerId }),
    );
    expect(logEvent).toHaveBeenCalledWith(
      "voice.hlsPresenterReturned",
      expect.objectContaining({ channelId: channel, samePerson: true, to: back.peerId }),
    );
    expect(logEvent).toHaveBeenCalledWith(
      "voice.hlsLlRebound",
      expect.objectContaining({ reason: "presenter-reconnected", result: "bound" }),
    );
    expect(logEvent).not.toHaveBeenCalledWith("voice.hlsLlStopped", expect.anything());
  }, 30_000);

  it("low-latency: the reloaded page itself is told the stream names it once it shares, on either machine", async () => {
    // Production rehearsal E, 2026-09-25: after a presenter reload the new
    // page's share was never given the ingest pin and went out at 280x180 for
    // the rest of the show. The client half is `hlsSourceInputsKey` in the
    // web client; this is the server half it no longer depends on but the
    // camera cap and the audience count still read: the page that shares
    // again is sent a `voice-stream` naming its NEW peer, same session.
    await enableLlParty();
    process.env.HLS_PRESENTER_RETURN_GRACE_MS = "30000";
    const channel = fixture.channelId;
    const a = await bootInstance("api-a");
    const b = await bootInstance("api-b");
    const userId = randomUUID();
    const presenter = await presenterJoinsAndShares(a, userId, channel);
    await waitFor(() => owners(channel).join() === "api-a", "the show to go live");
    const live = a.remux.llStreamFor(channel)!;

    const toldItself = (who: Presenter) => (): boolean =>
      who.frames.some(
        (frame) =>
          frame.type === "voice-stream" &&
          (frame.stream as LiveHlsStream | null)?.presenterPeerId === who.peerId &&
          (frame.stream as LiveHlsStream | null)?.startedAt === live.startedAt,
      );

    // Reload 1, back on the same machine.
    await presenterLeaves(a, presenter);
    const again = await presenterJoinsAndShares(a, userId, channel);
    expect(again.peerId).not.toBe(presenter.peerId);
    await waitFor(toldItself(again), "the reloaded page on api-a to be told it presents");

    // Reload 2, landing on the other machine.
    await presenterLeaves(a, again);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const elsewhere = await presenterJoinsAndShares(b, userId, channel);
    await b.registry.settleVoiceRegistryWrites();
    await waitFor(toldItself(elsewhere), "the reloaded page on api-b to be told it presents");

    expect(box.remuxStops).toEqual([]);
  }, 30_000);

  it("low-latency: a reloaded presenter back in the room is named as the presenter, not counted as a viewer", async () => {
    // Rehearsal C, 2026-09-25: after the reload the stream still named the
    // OLD peer until the server rebound it, the presenter sat in the room
    // under a new one, and the audience count read them as a viewer: "2
    // assistindo" with one real viewer, and three "+1 assistindo" lines in
    // the host's feed. The frames now carry the person (`presenterUserId`),
    // on this machine and on the other one the bus reaches.
    await enableLlParty();
    process.env.HLS_PRESENTER_RETURN_GRACE_MS = "30000";
    const channel = fixture.channelId;
    const a = await bootInstance("api-a");
    const b = await bootInstance("api-b");
    const userId = randomUUID();
    const presenter = await presenterJoinsAndShares(a, userId, channel);
    await waitFor(() => owners(channel).join() === "api-a", "the show to go live");
    await presenterLeaves(a, presenter);

    // The page is back and seated, and has not shared yet: the return hold is
    // still the session, under the old peer id.
    const rec = recorder();
    const user = asUser(userId);
    a.sockets.setAuthenticatedSocket(rec.socket, user);
    await a.voice.handleVoiceMessage(
      { socket: rec.socket, user },
      { type: "join-voice-room", voiceChannelId: channel, resume: true },
    );
    const welcome = rec.frames.find((frame) => frame.type === "welcome");
    expect(welcome?.peerId).not.toBe(presenter.peerId);
    const onJoin = rec.frames.find((frame) => frame.type === "voice-stream") as unknown as
      | { stream: LiveHlsStream | null }
      | undefined;
    expect(onJoin?.stream).toEqual(
      expect.objectContaining({ presenterPeerId: presenter.peerId, presenterUserId: userId }),
    );
    // What the host's own count then reads: the room is the presenter alone.
    const seats = [welcome!.self as { peerId: string; userId: string; sharingScreen: boolean }];
    expect(liveStateFromStream(onJoin!.stream, seats, 0).viewerCount).toBe(0);

    // A seatless watcher on the OTHER machine is told the same person.
    const watcher = recorder();
    const watcherUser = asUser(randomUUID());
    b.sockets.setAuthenticatedSocket(watcher.socket, watcherUser);
    await b.voice.handleVoiceMessage(
      { socket: watcher.socket, user: watcherUser },
      { type: "watch-live", channelId: channel, watching: true },
    );
    await waitFor(
      () => watcher.frames.some((frame) => frame.type === "channel-live" && frame.stream),
      "the watcher on api-b to be told the stream",
    );
    const told = watcher.frames.find(
      (frame) => frame.type === "channel-live" && frame.stream,
    ) as unknown as { stream: LiveHlsStream };
    expect(told.stream).toEqual(
      expect.objectContaining({ presenterPeerId: presenter.peerId, presenterUserId: userId }),
    );
  }, 30_000);

  it("low-latency: a presenter page reload landing on the OTHER machine continues the session there", async () => {
    await enableLlParty();
    process.env.HLS_PRESENTER_RETURN_GRACE_MS = "30000";
    const channel = fixture.channelId;
    const a = await bootInstance("api-a");
    const b = await bootInstance("api-b");
    const userId = randomUUID();
    const presenter = await presenterJoinsAndShares(a, userId, channel);
    await waitFor(() => owners(channel).join() === "api-a", "the show to go live");
    const live = a.remux.llStreamFor(channel)!;
    const [sessionId] = box.remuxStarts;
    const viewer = startViewer(channel, "ll");

    await presenterLeaves(a, presenter);
    await new Promise((resolve) => setTimeout(resolve, 500));
    // The reloaded page lands on api-b: a fresh peer id, nothing left of the
    // old seat anywhere.
    const back = await presenterJoinsAndShares(b, userId, channel);
    await b.registry.settleVoiceRegistryWrites();
    await waitFor(() => owners(channel).join() === "api-b", "the session to follow the presenter to api-b", HANDOVER_WAIT_MS);
    await waitFor(
      () => box.remuxRebinds.some((call) => call.presenterIdentity === back.peerId),
      "the box to follow the reloaded page",
    );
    await waitFor(() => llRebindWritten(channel, back.peerId), "the rebind to reach the row", HANDOVER_WAIT_MS);
    viewer.stop();

    expect(box.remuxStarts).toEqual([sessionId]);
    expect(box.remuxStops).toEqual([]);
    expect(viewer.samples.filter((sample) => sample.running !== 1)).toEqual([]);
    expect(b.remux.llStreamFor(channel)).toEqual(
      expect.objectContaining({ startedAt: live.startedAt, presenterPeerId: back.peerId }),
    );
    const rows = await pools[0]!.getPool().query<{
      presenter_peer_id: string;
      presenter_user_id: string | null;
      ended_at: Date | null;
    }>(
      `SELECT presenter_peer_id, presenter_user_id, ended_at FROM hls_sessions
        WHERE channel_id = $1 AND mode = 'll'`,
      [channel],
    );
    expect(rows.rows).toEqual([
      expect.objectContaining({ presenter_peer_id: back.peerId, presenter_user_id: userId, ended_at: null }),
    ]);
    expect(logEvent).toHaveBeenCalledWith(
      "voice.hlsHandedOver",
      expect.objectContaining({ channelId: channel, mode: "ll" }),
    );
    expect(logEvent).not.toHaveBeenCalledWith("voice.hlsLlStopped", expect.anything());
  }, 60_000);

  it("low-latency: the host's voice archive survives a reload onto the OTHER machine, and its row is closed at the end (rehearsal D)", async () => {
    // Production rehearsal D, 2026-09-25: the same reload as above, with the
    // voice archive on. The reload took the presenter out of LiveKit, so the
    // archive's Track Egress ended; the session was handed to api-b, which
    // skipped the open `mic` row (its egress no longer listed) without
    // closing it, and never recorded the new page's archive either. The
    // history only offers a row with `ended_at`, so the whole voice file was
    // "gravação da voz desligada".
    await enableLlParty();
    process.env.LIVE_HLS_MIC_ARCHIVE = "true";
    // Long enough for the reload, short enough that the end below is quick.
    process.env.HLS_PRESENTER_RETURN_GRACE_MS = "3000";
    const channel = fixture.channelId;
    const a = await bootInstance("api-a");
    const b = await bootInstance("api-b");
    const userId = randomUUID();
    box.archiveTrack = "TR_ARCHIVE_1";
    const presenter = await presenterJoinsAndShares(a, userId, channel);
    await waitFor(() => owners(channel).join() === "api-a", "the show to go live");
    const live = a.remux.llStreamFor(channel)!;
    await waitFor(() => box.archiveOutputs.length === 1, "the voice archive to start on api-a");
    expect(box.archiveOutputs[0]).toMatch(new RegExp(`/${live.startedAt}-mic\\.ogg$`));

    // The page reloads: a clean leave, and the presenter's tracks leave
    // LiveKit with it, which ends the archive's Track Egress on the box.
    await presenterLeaves(a, presenter);
    box.archiveTrack = null;
    for (const egress of box.egresses.values()) {
      if (egress.rung === "mic" && egress.stoppedMs === null) {
        egress.stoppedMs = Date.now();
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    // Back on api-b under a new peer id, publishing a new archive track.
    box.archiveTrack = "TR_ARCHIVE_2";
    const back = await presenterJoinsAndShares(b, userId, channel);
    await b.registry.settleVoiceRegistryWrites();
    await waitFor(() => owners(channel).join() === "api-b", "the session to follow the presenter to api-b", HANDOVER_WAIT_MS);
    await waitFor(
      () => box.archiveOutputs.length === 2,
      "the voice archive to continue on api-b",
    );
    // The next run of the SAME file, never a first run over api-a's.
    expect(box.archiveOutputs[1]).toMatch(new RegExp(`/${live.startedAt}-mic-r\\d+\\.ogg$`));
    const recording = [...box.egresses.values()].filter(
      (egress) => egress.rung === "mic" && egress.stoppedMs === null,
    );
    expect(recording.map((egress) => egress.videoTrackId)).toEqual(["TR_ARCHIVE_2"]);

    // The host presses Encerrar: the share ends, and so does the broadcast.
    await b.voice.handleVoiceMessage(
      { socket: back.socket, user: asUser(userId) },
      { type: "set-sharing-screen", sharing: false },
    );
    await presenterLeaves(b, back);
    const micRow = async () =>
      (
        await pools[0]!.getPool().query<{ ended_at: Date | null; runs: unknown }>(
          `SELECT ended_at, runs FROM hls_sessions WHERE object_prefix = $1`,
          [`live/${channel}/${live.startedAt}-mic`],
        )
      ).rows[0];
    await waitFor(async () => (await micRow())?.ended_at != null, "the voice row to be closed", 15_000);
    const row = await micRow();
    expect(row?.runs).toEqual([
      { suffix: "", base: expect.any(Number) },
      { suffix: expect.stringMatching(/^-r\d+$/), base: expect.any(Number) },
    ]);
  }, 90_000);

  it("a DIFFERENT person sharing inside the window is a new session, at once", async () => {
    await enableLlParty();
    process.env.HLS_PRESENTER_RETURN_GRACE_MS = "30000";
    const channel = fixture.channelId;
    const a = await bootInstance("api-a");
    await bootInstance("api-b");
    const presenter = await presenterJoinsAndShares(a, randomUUID(), channel);
    await waitFor(() => owners(channel).join() === "api-a", "the show to go live");
    const live = a.remux.llStreamFor(channel)!;
    await presenterLeaves(a, presenter);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await presenterJoinsAndShares(a, randomUUID(), channel);
    await waitFor(
      () => (a.remux.llStreamFor(channel)?.startedAt ?? live.startedAt) !== live.startedAt,
      "a new session for the new presenter",
    );
    expect(box.remuxStarts).toHaveLength(2);
    expect(box.remuxRebinds).toEqual([]);
    expect(logEvent).toHaveBeenCalledWith(
      "voice.hlsPresenterReturned",
      expect.objectContaining({ channelId: channel, samePerson: false }),
    );
  }, 30_000);

  it("nobody back by the end of the window ends the session, and says so", async () => {
    await enableLlParty();
    process.env.HLS_PRESENTER_RETURN_GRACE_MS = "900";
    const channel = fixture.channelId;
    const a = await bootInstance("api-a");
    await bootInstance("api-b");
    const presenter = await presenterJoinsAndShares(a, randomUUID(), channel);
    await waitFor(() => owners(channel).join() === "api-a", "the show to go live");
    const left = Date.now();
    await presenterLeaves(a, presenter);
    await waitFor(() => box.remuxStops.length === 1, "the session to end after the window");
    expect(Date.now() - left).toBeGreaterThanOrEqual(850);
    expect(logEvent).toHaveBeenCalledWith(
      "voice.hlsPresenterReturnExpired",
      expect.objectContaining({ channelId: channel }),
    );
  }, 30_000);

  it("conventional ladder: a presenter page reload restarts the ladder IN PLACE, same session", async () => {
    process.env.HLS_PRESENTER_RETURN_GRACE_MS = "30000";
    const channel = fixture.channelId;
    const a = await bootInstance("api-a");
    await bootInstance("api-b");
    const userId = randomUUID();
    const presenter = await presenterJoinsAndShares(a, userId, channel);
    await waitFor(() => owners(channel).join() === "api-a", "the show to go live");
    await waitFor(() => a.egress.liveHlsStreamFor(channel) !== null, "the ladder to announce");
    const live = a.egress.liveHlsStreamFor(channel)!;

    await presenterLeaves(a, presenter);
    // The share went away with the page: its egress ends.
    box.screenPublished = false;
    for (const egress of box.egresses.values()) {
      if (egress.stoppedMs === null && egress.rung !== "cam360p30") {
        egress.stoppedMs = Date.now();
      }
    }
    await a.egress.checkLiveHlsHealth(Date.now() + 20_000);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(owners(channel)).toEqual(["api-a"]);

    // The page is back, sharing a new track.
    box.screenPublished = true;
    box.screenTrack = "TR_SCREEN_RELOADED";
    const back = await presenterJoinsAndShares(a, userId, channel);
    await waitFor(
      () => a.egress.liveHlsStreamFor(channel)?.presenterPeerId === back.peerId,
      "the ladder to follow the reloaded page",
    );
    expect(a.egress.liveHlsStreamFor(channel)?.startedAt).toBe(live.startedAt);
    expect(logEvent).not.toHaveBeenCalledWith(
      "voice.hlsStopped",
      expect.objectContaining({ reason: "presenter-gone" }),
    );
    expect(logEvent).not.toHaveBeenCalledWith(
      "voice.hlsStopped",
      expect.objectContaining({ reason: "no-share" }),
    );
  }, 30_000);

  // -------------------------------------------------------------------------
  // THE CAMERA ACROSS AN LL HANDOVER. Rehearsal B, 17:18:29Z: at the rolling
  // restart's handover the camera recording died, was restarted onto the
  // presenter's OLD camera track (LiveKit still listed it beside the new one),
  // died again 31 s later with "track not found" and came back at 17:19:04:
  // 52.8 s missing from the camera download.
  // -------------------------------------------------------------------------

  it("low-latency: the camera is adopted across a handover, and a restart goes to the CURRENT camera track", async () => {
    await enableLlParty();
    const channel = fixture.channelId;
    box.cameraTracks = ["TR_CAM_1"];
    const a1 = await bootInstance("api-a#1");
    const b = await bootInstance("api-b");
    const presenter = await presenterJoinsAndShares(a1, randomUUID(), channel);
    await waitFor(() => owners(channel).join() === "api-a#1", "the show to go live");
    await waitFor(
      () => [...box.egresses.values()].some((e) => e.rung === "cam360p30" && e.stoppedMs === null),
      "the camera recording to start",
    );
    const camStartsBefore = [...box.egresses.values()].filter((e) => e.rung === "cam360p30").length;

    // A rolling restart of api-a: the presenter resumes on api-b, and the
    // resumed client republished its camera, which LiveKit lists beside the
    // old one (old first) until the old one's unpublish lands.
    await drainAndKill(a1, [presenter.socket]);
    await bootInstance("api-a#2");
    box.cameraTracks = ["TR_CAM_1", "TR_CAM_2"];
    await presenterResumes(b, presenter, channel);
    await waitFor(() => owners(channel).join() === "api-b", "the session to follow the presenter to api-b", HANDOVER_WAIT_MS);
    await new Promise((resolve) => setTimeout(resolve, 300));
    // Adopted, not restarted: the camera it inherited is still listed.
    const cams = () => [...box.egresses.values()].filter((e) => e.rung === "cam360p30");
    expect(cams()).toHaveLength(camStartsBefore);
    expect(cams().filter((e) => e.stoppedMs === null)).toHaveLength(1);

    // The old camera track goes away and its egress dies with it. The clock
    // moves past the monitor's start-up grace for everything at once (the
    // death cooldown is measured on the same clock as the death).
    const realNow = Date.now.bind(Date);
    vi.spyOn(Date, "now").mockImplementation(() => realNow() + 20_000);
    for (const cam of cams()) {
      cam.stoppedMs ??= Date.now();
    }
    await b.egress.checkLiveHlsHealth();
    await waitFor(
      () => cams().some((e) => e.stoppedMs === null),
      "the camera to be restarted",
      10_000,
    );
    const restarted = cams().filter((e) => e.stoppedMs === null);
    expect(restarted.map((e) => e.videoTrackId)).toEqual(["TR_CAM_2"]);
    // Never back onto the dead track.
    expect(cams().slice(camStartsBefore).every((e) => e.videoTrackId === "TR_CAM_2")).toBe(true);
    expect(logEvent).toHaveBeenCalledWith(
      "voice.hlsCameraTrackStaleSkipped",
      expect.objectContaining({ channelId: channel, stale: "TR_CAM_1", chosen: "TR_CAM_2" }),
    );
  }, 60_000);

  it("a session whose rows never landed is not handed over: it stays where it is monitored", async () => {
    const channel = fixture.channelId;
    const a = await bootInstance("api-a");
    const b = await bootInstance("api-b");
    // A room in memory with no `hls_sessions` row behind it (its insert
    // failed at start). Nothing anywhere could adopt it.
    const startedAt = Date.now() - 30_000;
    a.egress.adoptLiveHlsSession({
      channelId: channel,
      egressId: "EG_rowless",
      startedAt,
      presenterPeerId: "peer-presenter",
      videoTrackId: "TR_SCREEN",
      rung: "480p30",
    });

    const released = await a.egress.releaseLiveHlsSession({
      channelId: channel,
      startedAt,
      toInstanceId: b.bus.INSTANCE_ID,
      presenterPeerId: "peer-presenter",
    });

    expect(released).toBe(false);
    expect(owners(channel)).toEqual(["api-a"]);
    expect(logEvent).toHaveBeenCalledWith(
      "voice.hlsHandoverCancelled",
      expect.objectContaining({ channelId: channel, reason: "no-session-row" }),
    );
  }, 30_000);

  it("rows left naming a machine that holds nothing are given back to the machine with the presenter", async () => {
    const channel = fixture.channelId;
    const a = await bootInstance("api-a");
    const b = await bootInstance("api-b");
    // A handover landed on api-b after the presenter had already moved on,
    // so nothing was adopted: the rows name api-b, api-b holds no room, and
    // the presenter is sharing on api-a.
    const rec = recorder();
    const userId = randomUUID();
    a.sockets.setAuthenticatedSocket(rec.socket, asUser(userId));
    await a.voice.handleVoiceMessage(
      { socket: rec.socket, user: asUser(userId) },
      { type: "join-voice-room", voiceChannelId: channel, resume: true },
    );
    const peerId = rec.frames.find((frame) => frame.type === "welcome")!.peerId as string;
    const startedAt = Date.now() - 60_000;
    const egressId = (
      await fakeEgress.startTrackCompositeEgress(channel, {
        filenamePrefix: `live/${channel}/${startedAt}-480p30`,
      })
    ).egressId;
    await pools[0]!.getPool().query(
      `INSERT INTO hls_sessions
         (channel_id, object_prefix, started_at, egress_id, presenter_peer_id,
          video_track_id, audio_track_id, rung, instance_id)
       VALUES ($1, $2, to_timestamp($3 / 1000.0), $4, $5, 'TR_SCREEN', 'TR_MUSIC', '480p30', $6)`,
      [channel, `live/${channel}/${startedAt}-480p30`, startedAt, egressId, peerId, b.bus.INSTANCE_ID],
    );
    // api-a has been told there is a party (it relays only then).
    a.bus.publishToCluster(a.voice.VOICE_LIVE_TOPIC, {
      channelId: channel,
      stream: {
        hlsUrl: `/api/voice/hls-playlist/${channel}/${startedAt}`,
        startedAt,
        presenterPeerId: peerId,
        delaySeconds: 10,
      },
      endsStartedAt: null,
      at: Date.now(),
    });
    b.bus.publishToCluster(b.voice.VOICE_LIVE_TOPIC, {
      channelId: channel,
      stream: {
        hlsUrl: `/api/voice/hls-playlist/${channel}/${startedAt}`,
        startedAt,
        presenterPeerId: peerId,
        delaySeconds: 10,
      },
      endsStartedAt: null,
      at: Date.now(),
    });
    const startsBefore = box.starts.length;

    await a.voice.handleVoiceMessage(
      { socket: rec.socket, user: asUser(userId) },
      { type: "set-sharing-screen", sharing: true },
    );

    await waitFor(() => owners(channel).join() === "api-a", "api-a to adopt the given-back session", HANDOVER_WAIT_MS);
    expect(a.egress.liveHlsStreamFor(channel)?.startedAt).toBe(startedAt);
    expect(box.starts.length).toBe(startsBefore);
    expect(box.stops).toEqual([]);
    expect(logEvent).toHaveBeenCalledWith(
      "voice.hlsRowsDisowned",
      expect.objectContaining({ channelId: channel }),
    );
  }, 45_000);

  it("a host still sharing with no session anywhere gets one back from the sweep", async () => {
    const channel = fixture.channelId;
    const a = await bootInstance("api-a");
    // The share arrives before the SFU has the track (or the start failed
    // for any other reason): no session, and no further event will come.
    box.screenPublished = false;
    await presenterJoinsAndShares(a, randomUUID(), channel);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(owners(channel)).toEqual([]);
    box.screenPublished = true;

    const pushed = await a.voice.sweepHlsSharersWithoutSession();

    expect(pushed).toBe(1);
    await waitFor(() => owners(channel).length === 1, "the sweep to start the broadcast");
    expect(logEvent).toHaveBeenCalledWith(
      "voice.hlsSharerWithoutSession",
      expect.objectContaining({ channelId: channel }),
    );
    // Once running, the sweep leaves it alone.
    const starts = box.starts.length;
    expect(await a.voice.sweepHlsSharersWithoutSession()).toBe(0);
    expect(box.starts.length).toBe(starts);
  }, 30_000);
});
