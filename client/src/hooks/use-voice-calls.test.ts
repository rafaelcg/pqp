import type { VoiceSignalingMessage } from "@pqp/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RealtimeTransport } from "@/lib/realtime";

/**
 * Conversation calls, client side: the controller rings only once it is
 * genuinely in the room, an incoming ring is state the UI can answer, and the
 * camera is off until its own toggle turns it on — and announced to the room
 * every time it changes.
 */

interface ManagerStub {
  peerIds: string[];
  cameraStreamIds: [string, string | null][];
  localCameraStreams: (MediaStream | null)[];
  /** Ceilings handed to the manager, in order. See the video-quality tests. */
  cameraMaxBitrates: number[];
  /** Screen qualities handed to the manager, in order. */
  screenQualities: string[];
  disposed: boolean;
  failNextCamera: boolean;
  /** What the controller listens to for who is in the mesh. */
  peersChanged?: (peers: unknown[]) => void;
}

const managers: ManagerStub[] = [];

vi.mock("@/lib/sounds", () => ({
  playCue: () => {},
  stopAllSoundLoops: () => {},
  whenCueSettled: async () => {},
}));

vi.mock("@/lib/peer-connection-manager", () => ({
  getDefaultIceServers: () => [],
  createPeerConnectionManager: vi.fn(() => {
    const stub: ManagerStub = {
      peerIds: [],
      cameraStreamIds: [],
      cameraMaxBitrates: [],
      screenQualities: [],
      localCameraStreams: [],
      disposed: false,
      failNextCamera: false,
    };
    managers.push(stub);
    return {
      setLocalStream: () => {},
      // Null is "nothing measured", which is the old constant: these
      // fakes hold no peer connections to read an uplink from.
      measureUplinkBps: async () => null,
      setLocalScreenStream: async () => {},
      setLocalCameraStream: async (stream: MediaStream | null) => {
        stub.localCameraStreams.push(stream);
        if (stub.failNextCamera) {
          stub.failNextCamera = false;
          throw new Error("publish failed");
        }
      },
      setCameraMaxBitrate: (maxBitrate: number) => {
        stub.cameraMaxBitrates.push(maxBitrate);
      },
      setScreenQuality: (quality: string) => {
        stub.screenQualities.push(quality);
      },
      setPeerCameraStreamId: (peerId: string, streamId: string | null) => {
        stub.cameraStreamIds.push([peerId, streamId]);
      },
      setPeerScreenAudioStreamId: () => {},
      setPeerSharingScreen: () => {},
      onPeerStateChange: (listener: ManagerStub["peersChanged"]) => {
        stub.peersChanged = listener;
      },
      connectToPeer: (peerId: string) => stub.peerIds.push(peerId),
      removePeer: () => {},
      handleOffer: async () => {},
      handleAnswer: async () => {},
      handleIceCandidate: async () => {},
      retryPeer: async () => {},
      replaceLocalTrack: async () => {},
      setIceServers: () => {},
      dispose: () => {
        stub.disposed = true;
      },
    };
  }),
}));

vi.mock("@/lib/livekit-session", () => ({
  connectLiveKit: vi.fn(async () => ({
    publish: async () => {},
    replaceTrack: async () => {},
    setMuted: async () => {},
    publishScreen: async () => {},
    unpublishScreen: async () => {},
    unpublishScreenAudio: async () => {},
    publishCamera: async () => {},
    setCameraMaxBitrate: async () => {},
    setScreenMaxBitrate: async () => {},
    setScreenQuality: async () => {},
    setReceiveQuality: async () => {},
    setAudioDelivery: () => {},
    unpublishCamera: async () => {},
    disconnect: async () => {},
    isConnected: () => false,
    setCallActive: () => {},
  })),
}));

const { createVoiceController } = await import("./use-voice");

// ------------------------------------------------------------------ browser

const stoppedTracks: string[] = [];

function fakeTrack(label: string, kind: "audio" | "video") {
  return {
    kind,
    enabled: true,
    onended: null as null | (() => void),
    stop: () => stoppedTracks.push(label),
  };
}

function fakeStream(label: string, kind: "audio" | "video" = "audio") {
  const tracks = [fakeTrack(label, kind)];
  return {
    id: `stream-${label}`,
    getTracks: () => [...tracks],
    getAudioTracks: () => tracks.filter((t) => t.kind === "audio"),
    getVideoTracks: () => tracks.filter((t) => t.kind === "video"),
    addTrack: (track: ReturnType<typeof fakeTrack>) => {
      tracks.push(track);
    },
    removeTrack: (track: ReturnType<typeof fakeTrack>) => {
      const index = tracks.indexOf(track);
      if (index >= 0) {
        tracks.splice(index, 1);
      }
    },
  };
}

/** Every `video` constraint the controller asked for, in order. */
const videoRequests: unknown[] = [];
/**
 * Makes the first *constrained* camera request fail, the way a webcam that
 * cannot manage the requested size does. The bare retry still succeeds, which
 * is the behaviour the fallback exists to guarantee.
 */
let refuseConstrainedCamera = false;
/** First camera stays `camera` so existing announce assertions keep working. */
let cameraCaptures = 0;

function installBrowserStubs() {
  const g = globalThis as unknown as Record<string, unknown>;
  g.requestAnimationFrame = () => 1;
  g.setInterval = () => 1;
  g.clearInterval = () => {};
  g.cancelAnimationFrame = () => {};
  Object.defineProperty(globalThis.navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: async (constraints: { video?: unknown }) => {
        if (!constraints.video) {
          return fakeStream("mic", "audio");
        }
        videoRequests.push(constraints.video);
        if (refuseConstrainedCamera && constraints.video !== true) {
          const err = new Error("OverconstrainedError");
          err.name = "OverconstrainedError";
          throw err;
        }
        cameraCaptures += 1;
        const label =
          cameraCaptures === 1 ? "camera" : `camera-${cameraCaptures}`;
        return fakeStream(label, "video");
      },
    },
  });
  g.AudioContext = class {
    createMediaStreamSource() {
      return { connect: () => {} };
    }
    createGain() {
      return { gain: { value: 1 }, connect: () => {} };
    }
    createAnalyser() {
      return { fftSize: 0, smoothingTimeConstant: 0, connect: () => {} };
    }
    createMediaStreamDestination() {
      return { stream: fakeStream("processed") };
    }
    close() {
      return Promise.resolve();
    }
  };
}

function createTransport() {
  const sent: { type: string; [key: string]: unknown }[] = [];
  const transport: RealtimeTransport = {
    connect: () => {},
    disconnect: () => {},
    sendChat: () => {},
    sendVoice: (message) => sent.push(message),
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
  };
  return { transport, sent };
}

const CONVERSATION = "00000000-0000-4000-8000-0000000000aa";
const OTHER_CONVERSATION = "00000000-0000-4000-8000-0000000000ab";
const PEER = "00000000-0000-4000-8000-0000000000bb";
const REMOTE_PEER = "00000000-0000-4000-8000-0000000000bd";
const CALLER_ID = "00000000-0000-4000-8000-0000000000cc";
const REMOTE_USER = "00000000-0000-4000-8000-0000000000cd";

function participant(peerId: string, userId: string, extra = {}) {
  return {
    peerId,
    userId,
    displayName: "Someone",
    avatarUrl: null,
    sharingScreen: false,
    muted: false,
    deafened: false,
    serverMuted: false,
    ...extra,
  };
}

function welcome(
  peers: ReturnType<typeof participant>[] = [],
  voiceChannelId = CONVERSATION,
): VoiceSignalingMessage {
  return {
    type: "welcome",
    peerId: PEER,
    voiceChannelId,
    self: participant(PEER, CALLER_ID),
    peers,
    transport: "mesh",
  };
}

function incoming(conversationId = CONVERSATION): VoiceSignalingMessage {
  return {
    type: "call-incoming",
    conversationId,
    kind: "dm",
    caller: { userId: REMOTE_USER, displayName: "Ana", avatarUrl: null },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  installBrowserStubs();
  managers.length = 0;
  stoppedTracks.length = 0;
  videoRequests.length = 0;
  refuseConstrainedCamera = false;
  cameraCaptures = 0;
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

/** The other person, as the mesh reports them. */
const MET = {
  peerId: REMOTE_PEER,
  userId: REMOTE_USER,
  connectionState: "connected",
  audioStream: null,
  cameraStream: null,
  screenStream: null,
};

describe("ringing out", () => {
  it("joinConversationCall rings only after the welcome, never before", async () => {
    const { transport, sent } = createTransport();
    const voice = createVoiceController(transport);

    await voice.joinConversationCall(CONVERSATION);
    expect(sent.map((m) => m.type)).toEqual(["join-voice-room"]);

    voice.handleSignaling(welcome());
    const types = sent.map((m) => m.type);
    expect(types).toEqual(["join-voice-room", "call-ring"]);
    expect(sent[1]!.conversationId).toBe(CONVERSATION);
  });

  it("a plain join (accepting, or a server channel) rings nobody", async () => {
    const { transport, sent } = createTransport();
    const voice = createVoiceController(transport);

    await voice.join(CONVERSATION);
    voice.handleSignaling(welcome());
    expect(sent.filter((m) => m.type === "call-ring")).toEqual([]);
  });

  it("remembers its ring and who came, also long after the ring", async () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);

    await voice.joinConversationCall(CONVERSATION);
    expect(voice.getState().callRungAt ?? null).toBeNull();
    voice.handleSignaling(welcome());
    expect(voice.getState().callRungAt).toEqual(expect.any(Number));
    expect(voice.getState().callMetUserIds ?? []).toEqual([]);

    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
    voice.handleSignaling({
      type: "peer-joined",
      peer: participant(REMOTE_PEER, REMOTE_USER),
    });
    managers.at(-1)!.peersChanged!([MET]);
    now.mockRestore();
    expect(voice.getState().remotePeers).toHaveLength(1);
    expect(voice.getState().callMetUserIds).toEqual([REMOTE_USER]);

    managers.at(-1)!.peersChanged!([]);
    expect(voice.getState().remotePeers).toHaveLength(0);
    expect(voice.getState().callMetUserIds).toEqual([REMOTE_USER]);

    voice.leave();
    expect(voice.getState().callRungAt ?? null).toBeNull();
    expect(voice.getState().callMetUserIds ?? []).toEqual([]);
  });

  it("rings again from the seat it has, as a new ring", async () => {
    const { transport, sent } = createTransport();
    const voice = createVoiceController(transport);

    await voice.joinConversationCall(CONVERSATION);
    voice.handleSignaling(welcome());
    managers.at(-1)!.peersChanged!([MET]);
    managers.at(-1)!.peersChanged!([]);
    voice.ringAgain(CONVERSATION);
    expect(sent.map((m) => m.type)).toEqual([
      "join-voice-room",
      "call-ring",
      "call-ring",
    ]);
    expect(voice.getState().callMetUserIds).toEqual([]);
    voice.ringAgain(OTHER_CONVERSATION);
    expect(sent).toHaveLength(3);
  });

  it("keeps what the server says about our ring, for this call only", async () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    await voice.joinConversationCall(CONVERSATION);
    voice.handleSignaling(welcome());
    expect(voice.getState().callRing ?? null).toBeNull();

    voice.handleSignaling({
      type: "call-ring-state",
      conversationId: "99999999-9999-4999-8999-999999999999",
      state: "ended",
      busyUserIds: [],
      reason: "timeout",
    });
    expect(voice.getState().callRing ?? null).toBeNull();

    voice.handleSignaling({
      type: "call-ring-state",
      conversationId: CONVERSATION,
      state: "ringing",
      busyUserIds: [REMOTE_USER],
    });
    expect(voice.getState().callRing).toEqual({
      state: "ringing",
      busyUserIds: [REMOTE_USER],
    });

    voice.leave();
    expect(voice.getState().callRing ?? null).toBeNull();
  });

  it("a call we answered has no ring of ours", async () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    await voice.acceptIncomingCall(CONVERSATION);
    voice.handleSignaling(welcome([participant(REMOTE_PEER, REMOTE_USER)]));
    expect(voice.getState().callRungAt ?? null).toBeNull();
    managers.at(-1)!.peersChanged!([MET]);
    expect(voice.getState().callMetUserIds).toEqual([REMOTE_USER]);
  });

  it("a ring armed for one channel does not fire for a later join elsewhere", async () => {
    const { transport, sent } = createTransport();
    const voice = createVoiceController(transport);

    await voice.joinConversationCall(CONVERSATION);
    // The user changes their mind and joins a different room instead.
    await voice.join(OTHER_CONVERSATION);
    voice.handleSignaling(welcome([], OTHER_CONVERSATION));
    expect(sent.filter((m) => m.type === "call-ring")).toEqual([]);
  });

  it("surfaces a decline from the room", async () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);

    await voice.joinConversationCall(CONVERSATION);
    voice.handleSignaling(welcome());
    voice.handleSignaling({
      type: "call-declined",
      conversationId: CONVERSATION,
      userId: REMOTE_USER,
    });
    expect(voice.getState().callDeclinedUserIds).toEqual([REMOTE_USER]);

    // Foreign conversations' declines are not ours.
    voice.handleSignaling({
      type: "call-declined",
      conversationId: OTHER_CONVERSATION,
      userId: CALLER_ID,
    });
    expect(voice.getState().callDeclinedUserIds).toEqual([REMOTE_USER]);
  });
});

describe("being rung", () => {
  it("an incoming ring becomes answerable state, once per conversation", () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);

    voice.handleSignaling(incoming());
    voice.handleSignaling(incoming());
    const calls = voice.getState().incomingCalls;
    expect(calls).toHaveLength(1);
    expect(calls[0]!.caller.displayName).toBe("Ana");
  });

  it("a server-side cancel dismisses the surface", () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);

    voice.handleSignaling(incoming());
    voice.handleSignaling({
      type: "call-ring-cancelled",
      conversationId: CONVERSATION,
      reason: "timeout",
    });
    expect(voice.getState().incomingCalls).toEqual([]);
  });

  it("declining sends the frame and dismisses; dismissing sends nothing", () => {
    const { transport, sent } = createTransport();
    const voice = createVoiceController(transport);

    voice.handleSignaling(incoming());
    voice.declineIncomingCall(CONVERSATION);
    expect(voice.getState().incomingCalls).toEqual([]);
    expect(sent).toEqual([
      { type: "call-decline", conversationId: CONVERSATION },
    ]);

    voice.handleSignaling(incoming(OTHER_CONVERSATION));
    voice.dismissIncomingCall(OTHER_CONVERSATION);
    expect(voice.getState().incomingCalls).toEqual([]);
    // Still only the decline frame: dismissing is local silence.
    expect(sent).toHaveLength(1);
  });

  it("accepting is joining: the surface comes down when the call is entered", async () => {
    const { transport, sent } = createTransport();
    const voice = createVoiceController(transport);

    voice.handleSignaling(incoming());
    await voice.acceptIncomingCall(CONVERSATION);
    expect(voice.getState().incomingCalls).toEqual([]);
    expect(sent.map((m) => m.type)).toEqual(["join-voice-room"]);
    // And accepting never re-rings the room.
    voice.handleSignaling(welcome());
    expect(sent.filter((m) => m.type === "call-ring")).toEqual([]);
  });

  it("an invitation to another conversation survives leaving this call", async () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);

    await voice.join(CONVERSATION);
    voice.handleSignaling(welcome());
    voice.handleSignaling(incoming(OTHER_CONVERSATION));
    voice.leave();
    expect(voice.getState().incomingCalls).toHaveLength(1);
  });
});

describe("camera", () => {
  async function connectedController() {
    const { transport, sent } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CONVERSATION);
    voice.handleSignaling(
      welcome([participant(REMOTE_PEER, REMOTE_USER)]),
    );
    await settle();
    return { voice, sent };
  }

  it("is off by default and announces itself to the room when toggled on", async () => {
    const { voice, sent } = await connectedController();
    expect(voice.getState().isCameraOn).toBe(false);

    await voice.toggleCamera();
    const state = voice.getState();
    expect(state.isCameraOn).toBe(true);
    expect(state.localCameraStream).not.toBeNull();

    const announced = sent.filter((m) => m.type === "set-camera");
    expect(announced).toEqual([
      { type: "set-camera", streamId: "stream-camera" },
    ]);
    // And the capture reached the mesh.
    expect(managers[0]!.localCameraStreams).toHaveLength(1);
  });

  it("toggling off stops the capture and announces null", async () => {
    const { voice, sent } = await connectedController();
    await voice.toggleCamera();
    await voice.toggleCamera();

    const state = voice.getState();
    expect(state.isCameraOn).toBe(false);
    expect(state.localCameraStream).toBeNull();
    expect(stoppedTracks).toContain("camera");
    expect(sent.filter((m) => m.type === "set-camera").map((m) => m.streamId))
      .toEqual(["stream-camera", null]);
    expect(managers[0]!.localCameraStreams[1]).toBeNull();
  });

  it("leaving the call releases the camera", async () => {
    const { voice } = await connectedController();
    await voice.toggleCamera();
    voice.leave();
    expect(stoppedTracks).toContain("camera");
    expect(voice.getState().isCameraOn).toBe(false);
  });

  it("asks the hardware for a real size instead of taking whatever it offers", async () => {
    // The bug this replaced: `{ video: true }` resolves to 640x480 in every
    // browser, so 480p was the ceiling of a pqp video call.
    const { voice } = await connectedController();
    await voice.toggleCamera();

    expect(videoRequests).toHaveLength(1);
    expect(videoRequests[0]).toMatchObject({
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 30 },
    });
  });

  it("still opens the camera when the webcam refuses that size", async () => {
    // A 480p webcam must give 480p video, never an error and a dead button.
    refuseConstrainedCamera = true;
    const { voice, sent } = await connectedController();
    await voice.toggleCamera();

    expect(voice.getState().isCameraOn).toBe(true);
    expect(voice.getState().error).toBeNull();
    expect(videoRequests[1]).toBe(true);
    expect(sent.filter((m) => m.type === "set-camera")).toHaveLength(1);
  });

  it("moves the encoder ceiling mid-call without touching the capture", async () => {
    const { voice } = await connectedController();
    await voice.toggleCamera();
    const before = managers[0]!.cameraMaxBitrates.length;

    await voice.setVideoQuality("360p");

    expect(managers[0]!.cameraMaxBitrates.at(-1)).toBe(400_000);
    expect(managers[0]!.cameraMaxBitrates.length).toBeGreaterThan(before);
    // No re-capture: the webcam light does not blink and no video is dropped.
    expect(stoppedTracks).not.toContain("camera");
    expect(voice.getState().isCameraOn).toBe(true);
  });

  it("takes the same choice to the screen sender, not only the camera", async () => {
    // THE REPORTED BUG. "I selected 1080p, shared, it was blurry": the control
    // called setCameraMaxBitrate and stopped there, so the screen sender never
    // heard about the choice at all and ran on a constant nothing could reach.
    const { voice } = await connectedController();
    await voice.setVideoQuality("1080p");

    expect(managers[0]!.screenQualities.at(-1)).toBe("1080p");
  });

  it("tells the screen sender even with no camera and no share running", async () => {
    // Somebody who pins a quality before presenting must have it applied when
    // they do. The manager holds the choice; it does not merely react to a
    // sender that already exists.
    const { voice } = await connectedController();
    await voice.setVideoQuality("480p");

    expect(voice.getState().isCameraOn).toBe(false);
    expect(voice.getState().isSharingScreen).toBe(false);
    expect(managers[0]!.screenQualities).toContain("480p");
  });

  it("moves camera and screen together, every time, in step", async () => {
    const { voice } = await connectedController();
    for (const quality of ["360p", "720p", "1080p"] as const) {
      await voice.setVideoQuality(quality);
    }

    expect(managers[0]!.screenQualities.slice(-3)).toEqual([
      "360p",
      "720p",
      "1080p",
    ]);
    // And the camera kept its own ladder, which is a different set of numbers
    // on purpose: same word, different cost.
    expect(managers[0]!.cameraMaxBitrates.slice(-3)).toEqual([
      400_000, 1_500_000, 2_500_000,
    ]);
  });

  it("opens a later camera at the chosen size", async () => {
    const { voice } = await connectedController();
    await voice.setVideoQuality("1080p");
    await voice.toggleCamera();

    expect(videoRequests.at(-1)).toMatchObject({
      width: { ideal: 1920 },
      height: { ideal: 1080 },
    });
  });

  it("does not open a camera while not in a call", async () => {
    const { transport, sent } = createTransport();
    const voice = createVoiceController(transport);
    await voice.toggleCamera();
    expect(voice.getState().isCameraOn).toBe(false);
    expect(sent).toEqual([]);
  });

  it("skips the capture when the mesh camera cap is already full", async () => {
    const { voice } = await connectedController();
    voice.handleSignaling({
      type: "voice-roster",
      voiceChannelId: CONVERSATION,
      transport: "mesh",
      participants: [
        participant(PEER, CALLER_ID),
        participant("aaa", "11111111-1111-4111-8111-111111111111", {
          cameraStreamId: "a",
        }),
        participant("bbb", "22222222-2222-4222-8222-222222222222", {
          cameraStreamId: "b",
        }),
        participant("ccc", "33333333-3333-4333-8333-333333333333", {
          cameraStreamId: "c",
        }),
      ],
    });
    await voice.toggleCamera();
    expect(videoRequests).toHaveLength(0);
    expect(voice.getState().isCameraOn).toBe(false);
    expect(voice.getState().error).toMatch(/3/);
  });

  it("stops the capture when the server denies a camera at the cap", async () => {
    const { voice } = await connectedController();
    await voice.toggleCamera();
    expect(voice.getState().isCameraOn).toBe(true);
    voice.handleSignaling({
      type: "camera-denied",
      voiceChannelId: CONVERSATION,
    });
    await settle();
    expect(voice.getState().isCameraOn).toBe(false);
    expect(voice.getState().error).toMatch(/3/);
  });

  it("asks for the saved camera when one is chosen", async () => {
    const { voice } = await connectedController();
    await voice.setCameraDevice("cam-2");
    await voice.toggleCamera();
    expect(videoRequests[0]).toMatchObject({
      deviceId: { exact: "cam-2" },
    });
  });

  it("keeps the announced stream when the webcam changes mid-call", async () => {
    const { voice, sent } = await connectedController();
    await voice.toggleCamera();
    const opened = voice.getState().localCameraStream;
    await voice.setCameraDevice("cam-2");

    expect(sent.filter((m) => m.type === "set-camera")).toEqual([
      { type: "set-camera", streamId: "stream-camera" },
    ]);
    expect(voice.getState().localCameraStream).toBe(opened);
    expect(managers[0]!.localCameraStreams[1]).toBe(opened);
    expect(stoppedTracks).toContain("camera");
    expect(stoppedTracks).not.toContain("camera-2");
    expect(voice.getState().isCameraOn).toBe(true);
  });

  it("stops both captures when a mid-call device switch fails to publish", async () => {
    const { voice } = await connectedController();
    await voice.toggleCamera();
    managers[0]!.failNextCamera = true;
    await voice.setCameraDevice("cam-2");

    expect(voice.getState().isCameraOn).toBe(false);
    expect(stoppedTracks).toContain("camera");
    expect(stoppedTracks).toContain("camera-2");
  });

  it("feeds roster camera stream ids to the mesh for classification", async () => {
    const { voice } = await connectedController();
    voice.handleSignaling({
      type: "voice-roster",
      voiceChannelId: CONVERSATION,
      participants: [
        participant(PEER, CALLER_ID),
        participant(REMOTE_PEER, REMOTE_USER, {
          cameraStreamId: "their-camera",
        }),
      ],
      transport: "mesh",
    });
    expect(managers[0]!.cameraStreamIds).toContainEqual([
      REMOTE_PEER,
      "their-camera",
    ]);
    // Our own entry is never pushed down: we do not classify ourselves.
    expect(
      managers[0]!.cameraStreamIds.some(([peerId]) => peerId === PEER),
    ).toBe(false);
  });
});
