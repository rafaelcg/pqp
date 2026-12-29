import type { VoiceSignalingMessage } from "@pqp/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RemotePeer } from "@/lib/peer-connection-manager";
import type { RealtimeTransport } from "@/lib/realtime";
import { readVoiceActivity } from "@/lib/voice-activity-store";
import type { VoiceState } from "./use-voice";

/**
 * NOTHING MAY WAIT FOR THE NEXT SYLLABLE.
 *
 * Every speaking change used to redraw the whole app, so a field somebody set
 * without telling the app still showed up a moment later, as long as anybody
 * was talking. Speaking no longer redraws the app, so each change has to say so
 * itself. These tests drive the controller with everybody silent and, after
 * each step, compare what the app was last given with what is true now.
 */

// ------------------------------------------------------------------- mocks

const board = vi.hoisted(() => ({ silenced: 0, stopped: 0 }));
vi.mock("@/lib/soundboard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/soundboard")>()),
  silenceSoundboardClips: () => {
    board.silenced += 1;
  },
  stopSoundboardClips: () => {
    board.stopped += 1;
  },
}));

vi.mock("@/lib/sounds", () => ({
  playCue: () => {},
  stopAllSoundLoops: () => {},
  whenCueSettled: async () => {},
}));

vi.mock("@/lib/voice-leave-beacon", () => ({ beaconVoiceLeave: () => {} }));

vi.mock("@/hooks/use-live-hls-config", () => ({
  loadLiveHlsConfig: async () => ({ voiceTrack: true }),
}));

/** What the mesh and the media server are made to do, reset for each test. */
const wire = vi.hoisted(() => ({
  uplink: null as number | null,
  replaceTrack: null as Promise<void> | null,
  audioPlans: 0,
  audioPlanFails: false,
  hlsSources: 0,
  hlsSourceFails: false,
  sfuPeers: null as ((peers: unknown[]) => void) | null,
  sfuError: null as ((message: string) => void) | null,
  publishFails: false,
}));
/** Putting a camera or a screen on the wire, which can be made to fail. */
const publish = async (stream?: unknown) => {
  if (wire.publishFails && stream) {
    throw new Error("not published");
  }
};

/** Like the real one: it tells the controller whenever its list changes. */
vi.mock("@/lib/peer-connection-manager", () => ({
  getDefaultIceServers: () => [],
  createPeerConnectionManager: () => {
    let peers: RemotePeer[] = [];
    let told: (peers: RemotePeer[]) => void = () => {};
    const tell = () => told(peers.map((peer) => ({ ...peer })));
    return {
      setLocalStream: () => {},
      measureUplinkBps: async () => wire.uplink,
      setLocalScreenStream: (stream: unknown) => publish(stream),
      setLocalCameraStream: (stream: unknown) => publish(stream),
      setCameraMaxBitrate: () => {},
      setScreenQuality: () => {},
      setPeerCameraStreamId: () => {},
      setPeerScreenAudioStreamId: () => {},
      setPeerSharingScreen: () => {},
      onPeerStateChange: (handler: typeof told) => {
        told = handler;
      },
      connectToPeer: (
        peerId: string,
        who: { displayName: string; avatarUrl: string | null },
      ) => {
        if (peers.some((peer) => peer.peerId === peerId)) {
          return;
        }
        peers = [...peers, remotePeer(peerId, who.displayName)];
        tell();
      },
      setPeerIdentity: (peerId: string, who: { displayName: string }) => {
        peers = peers.map((peer) =>
          peer.peerId === peerId
            ? { ...peer, displayName: who.displayName }
            : peer,
        );
        tell();
      },
      removePeer: (peerId: string) => {
        peers = peers.filter((peer) => peer.peerId !== peerId);
        tell();
      },
      handleOffer: async () => {},
      handleAnswer: async () => {},
      handleIceCandidate: async () => {},
      retryPeer: async () => {},
      replaceLocalTrack: async () => {
        await wire.replaceTrack;
      },
      setIceServers: () => {},
      dispose: () => {},
    };
  },
}));

vi.mock("@/lib/livekit-session", () => ({
  connectLiveKit: async (options: {
    onPeersChanged: (peers: unknown[]) => void;
    onError: (message: string) => void;
  }) => {
    wire.sfuPeers = options.onPeersChanged;
    wire.sfuError = options.onError;
    return {
      publish: async () => {},
      replaceTrack: async () => {},
      setMuted: async () => {},
      publishScreen: (stream: unknown) => publish(stream),
      unpublishScreen: async () => {},
      unpublishScreenAudio: async () => {},
      screenPublishLive: () => false,
      publishMicArchive: async () => {},
      unpublishMicArchive: async () => {},
      publishVoiceTrack: async () => {},
      unpublishVoiceTrack: async () => {},
      publishStageMix: async () => {},
      unpublishStageMix: async () => {},
      publishCamera: (stream: unknown) => publish(stream),
      unpublishCamera: async () => {},
      setCameraMaxBitrate: async () => {},
      reconcileCameraLadder: async () => {},
      setScreenMaxBitrate: async () => {},
      setScreenQuality: async () => {},
      setScreenHlsPublishHeight: () => {},
      setReceiveQuality: async () => {},
      setHlsSource: async (source: unknown) => {
        if (source === null) {
          return;
        }
        wire.hlsSources += 1;
        if (wire.hlsSourceFails) {
          throw new Error("no source");
        }
      },
      setAudioDelivery: () => {
        wire.audioPlans += 1;
        if (wire.audioPlanFails) {
          throw new Error("no plan");
        }
      },
      disconnect: async () => {},
      isConnected: () => true,
      setCallActive: () => {},
    };
  },
}));

const { createVoiceController } = await import("./use-voice");

// ----------------------------------------------------------------- browser

/** Classes, so the freeze below leaves them alone, as it would the real ones. */
class FakeTrack {
  enabled = true;
  readyState = "live";
  contentHint = "";
  onended: (() => void) | null = null;
  constructor(readonly kind: "audio" | "video") {}
  stop() {}
  async applyConstraints() {}
  getSettings() {
    return {};
  }
}

class FakeStream {
  private tracks: FakeTrack[];
  constructor(
    readonly id: string,
    ...kinds: ("audio" | "video")[]
  ) {
    this.tracks = (kinds.length > 0 ? kinds : ["audio" as const]).map(
      (kind) => new FakeTrack(kind),
    );
  }
  getTracks() {
    return [...this.tracks];
  }
  getAudioTracks() {
    return this.tracks.filter((track) => track.kind === "audio");
  }
  getVideoTracks() {
    return this.tracks.filter((track) => track.kind === "video");
  }
  addTrack(track: FakeTrack) {
    this.tracks.push(track);
  }
  removeTrack(track: FakeTrack) {
    this.tracks = this.tracks.filter((held) => held !== track);
  }
}

/** Ids of the streams making sound: "mic" is ours, the others are peer ids. */
const loud = new Set<string>();
let frames: FrameRequestCallback[] = [];
let nowMs = 1_000;
let openMic: () => Promise<FakeStream>;
let openScreen: () => Promise<FakeStream>;
let openCamera: () => Promise<FakeStream>;
let polls: (() => void)[] = [];

class FakeNode {
  from: FakeNode | null = null;
  fftSize = 256;
  frequencyBinCount = 128;
  smoothingTimeConstant = 0;
  gain = { value: 1 };
  constructor(readonly streamId: string | null = null) {}
  connect(to: unknown) {
    if (to instanceof FakeNode) {
      to.from = this;
    }
  }
  disconnect() {}
  getByteFrequencyData(data: Uint8Array) {
    const id = sourceOf(this);
    data.fill(id !== null && loud.has(id) ? 80 : 0);
  }
}

/** The stream at the start of the chain a meter sits on. */
function sourceOf(node: FakeNode): string | null {
  return node.from ? sourceOf(node.from) : node.streamId;
}

function installBrowserStubs() {
  const g = globalThis as unknown as Record<string, unknown>;
  g.requestAnimationFrame = (run: FrameRequestCallback) => frames.push(run);
  g.cancelAnimationFrame = () => {
    frames = [];
  };
  g.setInterval = (run: () => void) => polls.push(run);
  g.clearInterval = () => {};
  g.window = { addEventListener: () => {}, dispatchEvent: () => true };
  Object.defineProperty(globalThis.navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: (wanted: MediaStreamConstraints) =>
        wanted.video
          ? openCamera()
          : openMic(),
      getDisplayMedia: () => openScreen(),
    },
  });
  g.AudioContext = class {
    createMediaStreamSource(stream: FakeStream) {
      return new FakeNode(stream.id);
    }
    createGain() {
      return new FakeNode();
    }
    createAnalyser() {
      return new FakeNode();
    }
    createMediaStreamDestination() {
      return Object.assign(new FakeNode(), {
        stream: new FakeStream("processed"),
      });
    }
    async close() {}
  };
}

// --------------------------------------------------------------- the room

const CHANNEL = "00000000-0000-4000-8000-0000000000a1";
const OTHER = "00000000-0000-4000-8000-0000000000a2";
const DM = "00000000-0000-4000-8000-0000000000a3";
const ME = "peer-me";
const ANA = "peer-ana";
const BIA = "peer-bia";
const USER: Record<string, string> = {
  [ME]: "00000000-0000-4000-8000-0000000000b1",
  [ANA]: "00000000-0000-4000-8000-0000000000b2",
  [BIA]: "00000000-0000-4000-8000-0000000000b3",
};
const ANA_AGAIN = "peer-ana-again";
USER[ANA_AGAIN] = USER[ANA]!;

function remotePeer(peerId: string, displayName = peerId): RemotePeer {
  return {
    peerId,
    connectionState: "connected",
    stream: new FakeStream(peerId),
    screenStream: null,
    cameraStream: null,
    screenAudioStream: null,
    userId: USER[peerId],
    displayName,
    avatarUrl: null,
  } as unknown as RemotePeer;
}

function seat(peerId: string, extra: Record<string, unknown> = {}) {
  return {
    peerId,
    userId: USER[peerId]!,
    displayName: peerId,
    avatarUrl: null,
    sharingScreen: false,
    muted: false,
    deafened: false,
    serverMuted: false,
    ...extra,
  };
}

type Transport = "mesh" | "livekit";

const frame = (message: Record<string, unknown>) =>
  message as unknown as VoiceSignalingMessage;

const welcome = (
  transport: Transport,
  extra: Record<string, unknown> = {},
) =>
  frame({
    type: "welcome",
    peerId: ME,
    voiceChannelId: CHANNEL,
    self: seat(ME),
    peers: [seat(ANA)],
    transport,
    resumeToken: "token",
    ...extra,
  });

/** Promises only: no time passes. */
async function settle() {
  for (let i = 0; i < 12; i += 1) {
    await vi.advanceTimersByTimeAsync(0);
  }
}

/**
 * Freeze every plain list and record the app was given. They are shared with
 * the controller, so one changed in place from now on throws in the line that
 * does it: comparing snapshots could not see it, because both hold the object.
 */
function deepFreeze(value: unknown): void {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
    return;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== Array.prototype) {
    return;
  }
  Object.freeze(value);
  Object.values(value).forEach(deepFreeze);
}

function build() {
  const transport = {
    connect: () => {},
    disconnect: () => {},
    sendChat: () => {},
    sendVoice: () => {},
    onMessage: () => {},
    onReady: () => {},
    onError: () => {},
    onClose: () => {},
    onAuthUnavailable: () => {},
    onStatusChange: () => {},
    getStatus: () => "online",
    isConnected: () => true,
    setCallActive: () => {},
    retryNow: () => {},
    getLastClose: () => null,
    getUnauthorizedStreak: () => 0,
  } as unknown as RealtimeTransport;
  const voice = createVoiceController(transport);

  let app: VoiceState | null = null;
  let appAnalyser: AnalyserNode | null = null;
  let redraws = 0;
  voice.onStateChange((next) => {
    deepFreeze(next);
    app = next;
    // `App` reads this one off the controller while it draws.
    appAnalyser = voice.getAnalyser();
    redraws += 1;
  });

  const truth = () => {
    const {
      speakingPeerIds: _speaking,
      isTransmitting: _transmitting,
      ...drawn
    } = voice.getState();
    return drawn;
  };

  /** One step in silence, and then: does the app know everything there is? */
  async function step(
    label: string,
    run: () => unknown,
    { changes = true }: { changes?: boolean } = {},
  ) {
    const before = JSON.stringify(truth());
    const analyserBefore = voice.getAnalyser();
    await run();
    await settle();
    expect(app, `after "${label}"`).toStrictEqual(truth());
    expect(
      appAnalyser === voice.getAnalyser(),
      `the mic meter after "${label}"`,
    ).toBe(true);
    const { speakingPeerIds, isTransmitting } = voice.getState();
    expect(readVoiceActivity(), `the rings after "${label}"`).toEqual({
      speakingPeerIds,
      isTransmitting,
    });
    if (changes) {
      // A step that changes nothing would pass without proving anything.
      expect(
        JSON.stringify(truth()) !== before ||
          voice.getAnalyser() !== analyserBefore,
        `"${label}" should have changed something`,
      ).toBe(true);
    }
  }

  const provideSfu = () =>
    voice.setSessionProvider(async () => ({
      backend: "livekit" as const,
      url: "ws://sfu",
      token: "t",
      room: CHANNEL,
      identity: ME,
    }));

  return { voice, step, provideSfu, redraws: () => redraws };
}

type Built = ReturnType<typeof build>;
const open: Built["voice"][] = [];

async function inCall(transport: Transport, joinOptions = {}) {
  const built = build();
  open.push(built.voice);
  if (transport === "livekit") {
    built.provideSfu();
  }
  await built.step("joining", async () => {
    await built.voice.join(CHANNEL, {
      inputMode: "voice-activity",
      ...joinOptions,
    });
    built.voice.handleSignaling(welcome(transport));
    await settle();
    if (transport === "livekit") {
      wire.sfuPeers?.([remotePeer(ANA)]);
    }
  });
  expect(built.voice.getState().status).toBe("connected");
  expect(built.voice.getState().remotePeers).toHaveLength(1);
  return built;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  installBrowserStubs();
  loud.clear();
  frames = [];
  nowMs = 1_000;
  vi.spyOn(performance, "now").mockImplementation(() => nowMs);
  openMic = async () => new FakeStream("mic");
  openScreen = async () => new FakeStream("screen", "video");
  openCamera = async () => new FakeStream("camera", "video");
  polls = [];
  Object.assign(board, { silenced: 0, stopped: 0 });
  Object.assign(wire, {
    uplink: null,
    replaceTrack: null,
    audioPlans: 0,
    audioPlanFails: false,
    hlsSources: 0,
    hlsSourceFails: false,
    sfuPeers: null,
    sfuError: null,
    publishFails: false,
  });
});

afterEach(async () => {
  for (const voice of open.splice(0)) {
    voice.leave();
  }
  await settle();
  vi.useRealTimers();
});

const drawFrame = () => {
  for (const run of frames.splice(0)) {
    run(nowMs);
  }
};
const speak = (...who: string[]) => {
  who.forEach((id) => loud.add(id));
  drawFrame();
};
const hush = () => {
  loud.clear();
  nowMs += 5_000;
  drawFrame();
};
const talking = () => readVoiceActivity().speakingPeerIds;

const ROOMS: Transport[] = ["mesh", "livekit"];

describe.each(ROOMS)("the app knows everything, nobody talking (%s)", (kind) => {
  it("after each of the person's own actions", async () => {
    const { voice, step } = await inCall(kind);
    await step("mute", () => voice.toggleMute());
    await step("unmute", () => voice.toggleMute());
    await step("set muted", () => voice.setMuted(true));
    await step("set unmuted", () => voice.setMuted(false));
    await step("deafen", () => voice.toggleDeafen());
    await step("undeafen", () => voice.toggleDeafen());
    await step("raise a hand", () => voice.toggleRaisedHand());
    await step("nobody confirms the hand", () =>
      vi.advanceTimersByTimeAsync(3_100),
    );
    expect(voice.getState().handRaisedAt).toBeNull();
    await step("a person's volume", () => voice.setPeerVolume(USER[ANA]!, 0.4));
    await step("a share's volume", () => voice.setScreenVolume(USER[ANA]!, 0.4));
    await step("push-to-talk", () => voice.setInputMode("push-to-talk"));
    await step("open mic", () => voice.setInputMode("voice-activity"));
    const inStream = voice.getState().micInStream;
    await step("mic in the stream", () => voice.setMicInStream(!inStream));
    await step("and back", () => voice.setMicInStream(inStream));
    await step("voice apart", () => voice.setVoiceTrackMode("separada"));
    await step("voice together", () => voice.setVoiceTrackMode("junto"));
    await step("another microphone", () => voice.setInputDevice("other"));
    await step("camera on", () => voice.toggleCamera());
    await step("another camera", () => voice.setCameraDevice("other"), {
      changes: false,
    });
    await step("camera off", () => voice.toggleCamera());
    await step("share", () => voice.startScreenShare());
    await step("stop sharing", () => voice.stopScreenShare());
    await step("leave", () => voice.leave());
  });

  it("after each frame about the people in the room", async () => {
    const { voice, step } = await inCall(kind);
    const say = (message: Record<string, unknown>) => () =>
      voice.handleSignaling(frame(message));
    // The media server says who is there on its own, so nothing but this
    // frame knows that Bia arrived already muted by a moderator.
    await step(
      "somebody joins, already server-muted",
      say({ type: "peer-joined", peer: seat(BIA, { serverMuted: true }) }),
    );
    await step(
      "Ana is renamed and server-muted",
      say({
        type: "peer-updated",
        peer: seat(ANA, { displayName: "Ana Maria", serverMuted: true }),
      }),
    );
    const room = [
      seat(ME),
      seat(ANA, { sharingScreen: true, cameraStreamId: "cam-ana" }),
      seat(BIA, { sharingScreen: true, serverMuted: true }),
    ];
    await step(
      "a full list",
      say({
        type: "voice-roster",
        voiceChannelId: CHANNEL,
        participants: room,
        seq: 5,
        transport: kind,
      }),
    );
    const focused = voice.getState().focusedScreenPeerId;
    await step("the other share, large", () =>
      voice.focusScreenShare(focused === ANA ? BIA : ANA),
    );
    await step("stop watching a share", () => voice.dismissShare(ANA));
    await step("watch it again", () => voice.watchShare(ANA));
    await step("hide a camera", () => voice.dismissCamera(ANA));
    await step("show it again", () => voice.watchCamera(ANA));
    await step(
      "a small change to the list",
      say({
        type: "voice-roster-delta",
        voiceChannelId: CHANNEL,
        seq: 6,
        size: 3,
        updated: [seat(ANA, { muted: true, handRaisedAt: 5 })],
      }),
    );
    await step(
      "the server-muted person leaves",
      say({ type: "peer-left", peerId: BIA }),
    );
    await step(
      "a moderator mutes us",
      say({
        type: "voice-moderation",
        action: "muted",
        voiceChannelId: CHANNEL,
        message: "",
      }),
    );
    await step(
      "and lifts it",
      say({
        type: "voice-moderation",
        action: "unmuted",
        voiceChannelId: CHANNEL,
        message: "",
      }),
    );
    await step(
      "we may only listen",
      say({
        type: "voice-speak-changed",
        voiceChannelId: CHANNEL,
        canSpeak: false,
      }),
    );
    await step(
      "we may speak",
      say({
        type: "voice-speak-changed",
        voiceChannelId: CHANNEL,
        canSpeak: true,
        canUseSoundboard: true,
      }),
    );
    await step(
      "audience mode",
      say({
        type: "voice-audience",
        voiceChannelId: CHANNEL,
        audience: { speakerUserIds: [] },
        change: { kind: "on" },
      }),
    );
    await step("another room's list", () =>
      voice.replaceOccupancy({
        [CHANNEL]: room as never,
        [OTHER]: [seat("peer-elsewhere", { userId: DM })] as never,
      }),
    );
  });

  it("after each frame about calls, music, streams and refusals", async () => {
    const { voice, step } = await inCall(kind);
    const say = (message: Record<string, unknown>) => () =>
      voice.handleSignaling(frame(message));
    const ring = say({
      type: "call-incoming",
      conversationId: DM,
      kind: "dm",
      caller: { id: USER[BIA], displayName: "Bia", avatarUrl: null },
    });
    await step("somebody calls", ring);
    await step(
      "they give up",
      say({
        type: "call-ring-cancelled",
        conversationId: DM,
        reason: "cancelled",
      }),
    );
    await step("they call again", ring);
    await step("we decline", () => voice.declineIncomingCall(DM));
    await step("and again", ring);
    await step("we hide it", () => voice.dismissIncomingCall(DM));
    await step(
      "somebody declines our call",
      say({
        type: "call-declined",
        conversationId: CHANNEL,
        userId: USER[BIA],
      }),
    );
    await step(
      "music in a channel",
      say({ type: "channel-music", channelId: OTHER, track: { title: "x" } }),
    );
    const stream = {
      hlsUrl: "/playlist/1",
      startedAt: 1,
      presenterPeerId: ANA,
      delaySeconds: 10,
    };
    await step(
      "a channel goes live",
      say({ type: "channel-live", channelId: OTHER, stream, watching: 3 }),
    );
    await step(
      "a count, with no word on the stream",
      say({ type: "channel-live", channelId: OTHER, stream: null, watching: 4 }),
    );
    await step(
      "it ends",
      say({
        type: "channel-live",
        channelId: OTHER,
        stream: null,
        watching: 0,
        ended: true,
      }),
    );
    await step("a channel found live", () =>
      voice.seedChannelLive(DM, { stream: null, watching: 2, ended: true }),
    );
    await step(
      "our room's stream",
      say({ type: "voice-stream", channelId: CHANNEL, stream }),
    );
    await step(
      "and its end",
      say({ type: "voice-stream", channelId: CHANNEL, stream: null }),
    );
    await step(
      "a share refused",
      say({ type: "screen-share-denied", voiceChannelId: CHANNEL }),
    );
    await step("closing the error", () => voice.dismissError());
    await step(
      "a camera refused",
      say({ type: "camera-denied", voiceChannelId: CHANNEL }),
    );
    await step(
      "the connection drops",
      () => voice.notifyDisconnected(),
      { changes: false },
    );
    await step("it comes back", async () => {
      await voice.notifyReconnected();
      voice.handleSignaling(
        welcome(kind, { resumed: true, peers: [seat(ANA, { muted: true })] }),
      );
    });
    await step("it drops for good", async () => {
      voice.notifyDisconnected();
      await vi.advanceTimersByTimeAsync(91_000);
    });
    await step(
      "the room is full",
      say({ type: "voice-room-full", voiceChannelId: CHANNEL, limit: 8 }),
    );
  });
});

const refused = (name: string) => async (): Promise<never> => {
  throw Object.assign(new Error(name), { name });
};

describe.each(ROOMS)("the app knows what went wrong (%s)", (kind) => {
  it("with a camera", async () => {
    const { voice, step } = await inCall(kind);
    const works = openCamera;
    openCamera = refused("NotAllowedError");
    await step("blocked", () => voice.toggleCamera());
    await step("close", () => voice.dismissError());
    openCamera = async () => new FakeStream("camera", "audio");
    await step("no picture in it", () => voice.toggleCamera());
    await step("close again", () => voice.dismissError());
    openCamera = works;
    wire.publishFails = true;
    await step("it cannot be sent", () => voice.toggleCamera());
    wire.publishFails = false;
    await step("on", () => voice.toggleCamera());
    const unplug = () => {
      const stream = voice.getState().localCameraStream;
      stream!.getVideoTracks()[0]!.onended!(new Event("ended"));
    };
    await step("unplugged", unplug);
    await step("on again", () => voice.toggleCamera());
    await step("close the old error", () => voice.dismissError());
    openCamera = refused("NotAllowedError");
    await step("another one, blocked", () => voice.setCameraDevice("b"));
    await step("close it", () => voice.dismissError());
    openCamera = async () => new FakeStream("camera", "audio");
    await step("another, no picture", () => voice.setCameraDevice("c"));
    openCamera = works;
    await step("a good one", () => voice.setCameraDevice("d"), {
      changes: false,
    });
    await step("that one unplugged", unplug);
    await step("on once more", () => voice.toggleCamera());
    wire.publishFails = true;
    await step("another, not sent", () => voice.setCameraDevice("e"));
  });

  it("with a share", async () => {
    const { voice, step } = await inCall(kind);
    const works = openScreen;
    openScreen = refused("NotAllowedError");
    await step("blocked", () => voice.startScreenShare());
    await step("close", () => voice.dismissError());
    openScreen = async () => new FakeStream("screen", "audio");
    await step("no picture in it", () => voice.startScreenShare());
    await step("close again", () => voice.dismissError());
    openScreen = works;
    wire.publishFails = true;
    await step("it cannot be sent", () => voice.startScreenShare());
    wire.publishFails = false;
    openScreen = async () => new FakeStream("screen", "video", "audio");
    await step("a share with sound", () => voice.startScreenShare());
    const stream = () => voice.getState().localScreenStream!;
    await step("its sound stops", () =>
      stream().getAudioTracks()[0]!.onended!(new Event("ended")),
    );
    await step("the window closes", () =>
      stream().getVideoTracks()[0]!.onended!(new Event("ended")),
    );
    const { mediaDevices } = globalThis.navigator as unknown as {
      mediaDevices: { getDisplayMedia?: unknown };
    };
    delete mediaDevices.getDisplayMedia;
    await step("a browser that cannot", () => voice.startScreenShare());
  });

  it("when we may not send video", async () => {
    const { voice, step } = await inCall(kind);
    const may = (canSpeak: boolean) => () =>
      voice.handleSignaling(
        frame({
          type: "voice-speak-changed",
          voiceChannelId: CHANNEL,
          canSpeak,
          canStream: false,
        }),
      );
    await step("listen only", may(false));
    await step("a camera", () => voice.toggleCamera());
    await step("speak only", may(true));
    await step("a share", () => voice.startScreenShare());
  });

  it("with a microphone that is not the one that was asked for", async () => {
    const { voice, step } = build();
    open.push(voice);
    let first = true;
    openMic = async () => {
      if (first) {
        first = false;
        return refused("NotFoundError")();
      }
      return new FakeStream("mic");
    };
    await step("join", async () => {
      await voice.join(CHANNEL, { inputDeviceId: "gone" });
      voice.handleSignaling(welcome("mesh"));
    });
    expect(voice.getState().micFallback).not.toBeNull();
    await step("close the note", () => voice.dismissMicFallbackNotice());
  });
});

describe("the app knows everything, nobody talking, in the odd places", () => {
  it("too many cameras or shares for a room between people", async () => {
    const { voice, step } = await inCall("mesh");
    const others = [1, 2, 3, 4, 5].map((n) =>
      seat(`peer-${n}`, {
        userId: `00000000-0000-4000-8000-0000000000c${n}`,
        sharingScreen: true,
        cameraStreamId: `cam-${n}`,
      }),
    );
    await step("a busy room", () =>
      voice.handleSignaling(
        frame({
          type: "voice-roster",
          voiceChannelId: CHANNEL,
          participants: [seat(ME), ...others],
          seq: 1,
          transport: "mesh",
        }),
      ),
    );
    await step("one camera more", () => voice.toggleCamera());
    await step("one share more", () => voice.startScreenShare());
  });

  it("asking for the microphone where there is none", async () => {
    const { voice, step } = build();
    open.push(voice);
    const works = openMic;
    openMic = refused("NotAllowedError");
    await step("listen only", async () => {
      await voice.join(CHANNEL);
      voice.handleSignaling(welcome("mesh"));
    });
    await step("my voice apart", () => voice.setVoiceTrackMode("separada"));
    await step("a share", () => voice.startScreenShare());
    await step("unmute, which would end it", () => voice.toggleMute());
    await step("leave", () => voice.leave());
    openMic = works;
    await step("only watching, and nobody may speak", async () => {
      await voice.join(CHANNEL, { audienceOnly: true });
      voice.handleSignaling(
        welcome("mesh", { canSpeak: false, speakReason: "audience" }),
      );
    });
    await step("asking to speak", () => voice.takeTheMicrophone());
  });

  it("a join still waiting for the permission question", async () => {
    const { voice, step } = build();
    open.push(voice);
    openMic = () => new Promise(() => {});
    await step("join", () => {
      void voice.join(CHANNEL);
    });
    expect(voice.getState().status).toBe("joining");
  });

  it("an error from the media server, and a crowd that ends the join sounds", async () => {
    const { voice, step } = await inCall("livekit");
    await step("an error", () => wire.sfuError?.("broken"));
    for (let n = 0; n < 60; n += 1) {
      await step(
        `person ${n}`,
        () =>
          voice.handleSignaling(
            frame({
              type: "peer-joined",
              peer: seat(`peer-crowd-${n}`, { userId: DM }),
            }),
          ),
        { changes: false },
      );
    }
    expect(voice.getState().notice).not.toBeNull();
  });

  it("a join with no microphone, one that only watches, and ones that fail", async () => {
    const { voice, step } = build();
    open.push(voice);
    const join = async (options = {}) => {
      await voice.join(CHANNEL, options);
      voice.handleSignaling(welcome("mesh"));
    };
    openMic = async () => {
      throw Object.assign(new Error("no"), { name: "NotAllowedError" });
    };
    await step("listen only", () => join());
    expect(voice.getState().micUnavailableReason).not.toBeNull();
    await step("leave", () => voice.leave());
    openMic = async () => new FakeStream("mic");
    await step("only watching", () => join({ audienceOnly: true }));
    expect(voice.getState().isAudienceSeat).toBe(true);
    await step("leave again", () => voice.leave());
    await step("nobody answers", async () => {
      await voice.join(CHANNEL);
      await vi.advanceTimersByTimeAsync(13_000);
    });
    expect(voice.getState().status).toBe("idle");
    await step("a room this build cannot join", async () => {
      await voice.join(CHANNEL);
      voice.handleSignaling(welcome("livekit"));
    });
    expect(voice.getState().transportFailure).not.toBeNull();
  });

  it("switches changed with no call", async () => {
    const { voice, step } = await inCall("livekit");
    await step("voice apart", () => voice.setVoiceTrackMode("separada"));
    await step("leave", () => voice.leave());
    await step("voice together", () => voice.setVoiceTrackMode("junto"));
    const inStream = voice.getState().micInStream;
    await step("mic in the stream", () => voice.setMicInStream(!inStream));
    await step("and back", () => voice.setMicInStream(inStream));
  });

  it("the measured upload while the share picker is still open", async () => {
    const { voice, step } = await inCall("mesh");
    let pick: (stream: FakeStream) => void = () => {};
    openScreen = () =>
      new Promise((resolve) => {
        pick = resolve;
      });
    wire.uplink = 9_000_000;
    await step("the picker opens", () => {
      void voice.startScreenShare();
    });
    expect(voice.getState().uplinkBps).toBe(9_000_000);
    await step("a window is picked", () => pick(new FakeStream("s", "video")));
  });

  it("a voice server found during a call, and the room moving to it", async () => {
    const { voice, step, provideSfu } = await inCall("mesh");
    await step("the server is there", provideSfu);
    expect(voice.getState().canPromoteTransport).toBe(true);
    await step("the room moves", () =>
      voice.handleSignaling(
        frame({
          type: "voice-transport-changed",
          voiceChannelId: CHANNEL,
          transport: "livekit",
          reason: "cameras",
          participants: [seat(ME), seat(ANA)],
        }),
      ),
    );
    await step(
      "the server carries Ana",
      () => wire.sfuPeers?.([remotePeer(ANA)]),
      { changes: false },
    );
    await step(
      "the old connections close",
      () => vi.advanceTimersByTimeAsync(9_000),
      { changes: false },
    );
  });
});

describe("when only speaking changes", () => {
  it.each(ROOMS)("the app is not redrawn (%s)", async (kind) => {
    const { redraws } = await inCall(kind);
    const before = redraws();
    for (let i = 0; i < 5; i += 1) {
      speak(ANA);
      expect(talking()).toEqual([ANA]);
      speak("mic");
      expect(talking()).toEqual([ANA, ME].sort());
      hush();
      expect(talking()).toEqual([]);
    }
    expect(redraws()).toBe(before);
  });

  it("something still unsaid goes out with the next syllable, as before", async () => {
    // The new microphone is in use, and the swap has not finished saying so.
    const { voice, redraws } = await inCall("mesh");
    let finish: () => void = () => {};
    wire.replaceTrack = new Promise((resolve) => {
      finish = resolve;
    });
    const swapping = voice.setInputDevice("other");
    await settle();
    const before = redraws();
    speak(ANA);
    expect(redraws()).toBe(before + 1);
    hush();
    expect(redraws()).toBe(before + 1);
    finish();
    await swapping;
  });

  it("the server is told about sound again only when the plan failed", async () => {
    const { voice } = await inCall("livekit");
    wire.audioPlans = 0;
    speak(ANA);
    hush();
    expect(wire.audioPlans).toBe(0);
    wire.audioPlanFails = true;
    voice.toggleDeafen();
    await settle();
    const tried = wire.audioPlans;
    expect(tried).toBeGreaterThan(0);
    wire.audioPlanFails = false;
    // One retry, on the first syllable, and then quiet.
    speak(ANA);
    expect(wire.audioPlans).toBe(tried + 1);
    hush();
    expect(wire.audioPlans).toBe(tried + 1);
  });

  it("the soundboard is cut by deafening and leaving, never by a voice", async () => {
    const { voice } = await inCall("livekit");
    speak(ANA, "mic");
    hush();
    expect(board).toEqual({ silenced: 0, stopped: 0 });
    voice.toggleDeafen();
    expect(board.silenced).toBe(1);
    speak(ANA);
    hush();
    expect(board).toEqual({ silenced: 1, stopped: 0 });
    voice.leave();
    expect(board.stopped).toBe(1);
  });

  it("the live stream's source is asked for again only when that failed", async () => {
    const { voice } = await inCall("livekit");
    await voice.startScreenShare();
    await settle();
    wire.hlsSourceFails = true;
    voice.handleSignaling(
      frame({
        type: "voice-stream",
        channelId: CHANNEL,
        stream: {
          hlsUrl: "/playlist/1",
          startedAt: 1,
          presenterPeerId: ME,
          delaySeconds: 10,
          topHeight: 1080,
        },
      }),
    );
    await settle();
    const tried = wire.hlsSources;
    expect(tried).toBeGreaterThan(0);
    wire.hlsSourceFails = false;
    speak(ANA);
    await settle();
    expect(wire.hlsSources).toBe(tried + 1);
    hush();
    speak(ANA);
    await settle();
    expect(wire.hlsSources).toBe(tried + 1);
  });

  it("the open mic is on screen from the background check too", async () => {
    // A hidden window draws no frames; the interval opens the microphone.
    await inCall("mesh");
    loud.add("mic");
    polls.forEach((run) => run());
    expect(readVoiceActivity().isTransmitting).toBe(true);
  });

  it("push-to-talk opens and closes the microphone with the key alone", async () => {
    const { voice, redraws } = await inCall("mesh", {
      inputMode: "push-to-talk",
    });
    const before = redraws();
    speak("mic");
    expect(readVoiceActivity().isTransmitting).toBe(false);
    expect(talking()).toEqual([]);
    voice.setPushToTalkActive(true);
    expect(readVoiceActivity().isTransmitting).toBe(true);
    drawFrame();
    expect(talking()).toEqual([ME]);
    voice.setPushToTalkActive(false);
    expect(readVoiceActivity().isTransmitting).toBe(false);
    drawFrame();
    expect(talking()).toEqual([]);
    expect(redraws()).toBe(before);
  });
});

describe.each(ROOMS)("a ring goes dark mid-word (%s)", (kind) => {
  const listed = (peers: RemotePeer[]) => {
    // On a mesh the frame itself changes the list; the media server says so
    // separately.
    if (kind === "livekit") {
      wire.sfuPeers?.(peers);
    }
  };

  it("when the person leaves", async () => {
    const { voice } = await inCall(kind);
    speak(ANA);
    expect(talking()).toEqual([ANA]);
    voice.handleSignaling(frame({ type: "peer-left", peerId: ANA }));
    listed([]);
    drawFrame();
    expect(talking()).toEqual([]);
  });

  it("when they come back with a new id, and the new one lights", async () => {
    const { voice } = await inCall(kind);
    speak(ANA);
    voice.handleSignaling(frame({ type: "peer-left", peerId: ANA }));
    voice.handleSignaling(
      frame({ type: "peer-joined", peer: seat(ANA_AGAIN) }),
    );
    listed([remotePeer(ANA_AGAIN)]);
    speak(ANA_AGAIN);
    expect(talking()).toEqual([ANA_AGAIN]);
  });

  it("when a moderator mutes them, though their sound still arrives", async () => {
    const { voice } = await inCall(kind);
    speak(ANA);
    voice.handleSignaling(
      frame({ type: "peer-updated", peer: seat(ANA, { serverMuted: true }) }),
    );
    drawFrame();
    expect(talking()).toEqual([]);
    voice.handleSignaling(
      frame({ type: "peer-updated", peer: seat(ANA, { serverMuted: false }) }),
    );
    drawFrame();
    expect(talking()).toEqual([ANA]);
  });

  it("when a moderator mutes us", async () => {
    const { voice } = await inCall(kind);
    speak("mic");
    expect(talking()).toEqual([ME]);
    voice.handleSignaling(
      frame({
        type: "voice-moderation",
        action: "muted",
        voiceChannelId: CHANNEL,
        message: "",
      }),
    );
    expect(readVoiceActivity().isTransmitting).toBe(false);
    drawFrame();
    expect(talking()).toEqual([]);
  });

  const dark = { speakingPeerIds: [], isTransmitting: false };
  const endings: [string, (voice: Built["voice"]) => unknown][] = [
    ["we hang up", (voice) => voice.leave()],
    ["we are signed out", (voice) => voice.notifyAuthLost()],
    [
      "the room turns out full",
      (voice) =>
        voice.handleSignaling(
          frame({ type: "voice-room-full", voiceChannelId: CHANNEL, limit: 8 }),
        ),
    ],
    [
      "the server refuses the seat",
      (voice) =>
        voice.handleSignaling(
          frame({ type: "voice-join-refused", voiceChannelId: CHANNEL }),
        ),
    ],
    [
      "the room moves where we cannot follow",
      (voice) =>
        voice.handleSignaling(
          frame({
            type: "voice-transport-unsupported",
            voiceChannelId: CHANNEL,
            transport: "livekit",
          }),
        ),
    ],
  ];
  it.each(endings)("when %s", async (_label, end) => {
    const { voice } = await inCall(kind);
    speak(ANA, "mic");
    expect(talking()).toEqual([ANA, ME].sort());
    end(voice);
    // At once: nothing is left running that would put them out later.
    expect(readVoiceActivity()).toEqual(dark);
  });

  it("when the connection is gone for good", async () => {
    const { voice } = await inCall(kind);
    speak(ANA);
    voice.notifyDisconnected();
    await vi.advanceTimersByTimeAsync(91_000);
    expect(talking()).toEqual([]);
  });
});
