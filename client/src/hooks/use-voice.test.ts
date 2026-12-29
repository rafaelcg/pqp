import type { VoiceSignalingMessage } from "@pqp/shared";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import type { RealtimeTransport } from "@/lib/realtime";
import type { RemotePeer } from "@/lib/peer-connection-manager";
import type { RemoteAudioPlan } from "@/lib/remote-audio-delivery";
import { defaultMicProcessing } from "@/lib/audio-devices";
import { setOsCanExcludeCallAudioForTests } from "@/lib/screen-capture-audio";
import { resetNativeShareAudioForTests } from "@/lib/native-share-audio";
import { ADVANCED_SAMPLE_RATE } from "@/lib/noise-suppression";
import { moveOccupantSeat } from "@/lib/voice-occupant-dnd";
import { retryShareWithoutSound } from "@/lib/share-silent-fallback";
import { reportFaroEvent } from "@/lib/faro";
import { applyVoiceFastJoin, resetVoiceFastJoin } from "@/lib/voice-fast-join";
import { applyVoiceJoinEarly, resetVoiceJoinEarly } from "@/lib/voice-join-early";
import { translateMessage } from "@/lib/i18n";
import { showsDockedShareError } from "@/components/voice/docked-share-error";

/**
 * The client obeys the room's transport, or leaves and says so.
 *
 * It used to pick mesh-vs-SFU for itself, once per join, silently, and fall
 * back to mesh whenever the SFU path failed for any reason. In a room where
 * everyone else was on the SFU that produced a participant who could neither
 * hear nor be heard, with no error on any screen and no way to tell them apart
 * from someone sitting there muted. Every assertion about `transportFailure`
 * below is really an assertion that the user finds out.
 */

const managers: ManagerStub[] = [];
/** How many of the next `replaceLocalTrack` calls reject (a sender that refuses). */
let replaceTrackFailures = 0;

interface ManagerStub {
  peerIds: string[];
  removedPeerIds: string[];
  disposed: boolean;
  /** Every capture handed to the mesh, in order. `null` means "stop sharing". */
  screenStreams: (MediaStream | null)[];
  /**
   * Every "peer X is/is not presenting" the roster forwarded to the mesh.
   *
   * The mesh cannot work this out for itself — a share announces no stream id,
   * and the sender's `removeTrack` only mutes the receiver's track — so this
   * wiring is the whole of how a receiver learns a share ended.
   */
  sharingScreen: [string, boolean][];
  emitState: ((peers: RemotePeer[]) => void) | null;
  /** Renames pushed onto live peers, so a profile edit can be observed. */
  identities: [string, { displayName: string; avatarUrl: string | null }][];
  /**
   * Offers that reached the mesh. The signaling allowlist is private to the
   * controller, so this is how a test can tell whether a peer is still trusted
   * — an offer from someone off the list is dropped before it gets here.
   */
  offers: string[];
}

/**
 * The shared stats poll, driven by hand: the audio self-repair rides it, and a
 * real two-second interval shared with every other test's leftover call is
 * not something a test can wait on.
 */
const statsListeners = vi.hoisted(() => new Set<(snapshot: unknown) => void>());
// A spy on the one telemetry call a refused desktop share makes; Faro itself
// is off in tests either way.
vi.mock("@/lib/faro", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/faro")>()),
  reportFaroEvent: vi.fn(),
}));
vi.mock("@/lib/voice-stats-probe", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/voice-stats-probe")>();
  return {
    ...actual,
    subscribeVoiceStats: (listener: (snapshot: unknown) => void) => {
      statsListeners.add(listener);
      return () => {
        statsListeners.delete(listener);
      };
    },
  };
});

function emitStatsTick() {
  for (const listener of [...statsListeners]) {
    listener({ senders: [], receivers: [], paths: [], audio: { senders: [], receivers: [] } });
  }
}

const playCueMock = vi.hoisted(() => vi.fn());
const whenCueSettledMock = vi.hoisted(() => vi.fn(async () => {}));

vi.mock("@/lib/sounds", () => ({
  playCue: (...args: unknown[]) => playCueMock(...args),
  stopAllSoundLoops: () => {},
  whenCueSettled: () => whenCueSettledMock(),
}));

// The soundboard's audio needs a real AudioContext. What this suite pins is
// that the controller calls into it at the right moments.
const silenceSoundboardClipsMock = vi.hoisted(() => vi.fn());
const playSoundboardClipMock = vi.hoisted(() => vi.fn(async () => {}));
const noteOwnSoundboardEchoMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/soundboard", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/soundboard")>();
  return {
    ...actual,
    silenceSoundboardClips: () => silenceSoundboardClipsMock(),
    noteOwnSoundboardEcho: (soundId: string) =>
      noteOwnSoundboardEchoMock(soundId),
    playSoundboardClip: (...args: unknown[]) =>
      (playSoundboardClipMock as (...a: unknown[]) => Promise<void>)(...args),
  };
});

const beaconVoiceLeaveMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/voice-leave-beacon", () => ({
  beaconVoiceLeave: (...args: unknown[]) => beaconVoiceLeaveMock(...args),
}));

// Real support detection and a real WASM fetch have no place in this suite:
// `advancedNoiseSuppressionSupported` reaches for `AudioWorkletNode`, which
// Node does not have, and `loadRnnoiseBinary` is a real network call. Both
// stay real for the two functions no test below drives: `connectMicChain`
// and `ADVANCED_SAMPLE_RATE` are plain, deterministic code and worth
// exercising for real rather than reimplementing.
const advancedNoiseSuppressionSupportedMock = vi.hoisted(() => vi.fn(() => false));
const loadRnnoiseBinaryMock = vi.hoisted(() => vi.fn());
const createRnnoiseNodeMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/noise-suppression", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/noise-suppression")>();
  return {
    ...actual,
    advancedNoiseSuppressionSupported: advancedNoiseSuppressionSupportedMock,
    loadRnnoiseBinary: loadRnnoiseBinaryMock,
    createRnnoiseNode: createRnnoiseNodeMock,
  };
});

// The voice gate after RNNoise (`lib/voice-gate/`). Its real factory loads a
// worklet module into the stubbed context; what this suite pins is whether the
// pipeline asks for one, wires it in and tears it down.
const createVoiceGateMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/voice-gate/voice-gate-node", () => ({
  createVoiceGate: (...args: unknown[]) => createVoiceGateMock(...args),
  VOICE_GATE_PROCESSOR: "pqp-voice-gate",
}));

vi.mock("@/lib/peer-connection-manager", () => ({
  getDefaultIceServers: () => [],
  createPeerConnectionManager: vi.fn(() => {
    const stub: ManagerStub = {
      peerIds: [],
      removedPeerIds: [],
      disposed: false,
      screenStreams: [],
      sharingScreen: [],
      emitState: null,
      identities: [],
      offers: [],
    };
    managers.push(stub);
    return {
      setLocalStream: () => {},
      // Null is "nothing measured", which is the old constant: these
      // fakes hold no peer connections to read an uplink from.
      measureUplinkBps: async () => null,
      setLocalScreenStream: async (stream: MediaStream | null) => {
        stub.screenStreams.push(stream);
      },
      setLocalCameraStream: async () => {},
      setCameraMaxBitrate: () => {},
      setScreenQuality: () => {},
      setPeerCameraStreamId: () => {},
      setPeerScreenAudioStreamId: () => {},
      setPeerSharingScreen: (peerId: string, sharing: boolean) => {
        stub.sharingScreen.push([peerId, sharing]);
      },
      onPeerStateChange: (handler: (peers: RemotePeer[]) => void) => {
        stub.emitState = handler;
      },
      connectToPeer: (peerId: string) => {
        if (!stub.peerIds.includes(peerId)) {
          stub.peerIds.push(peerId);
        }
      },
      setPeerIdentity: (
        peerId: string,
        identity: { displayName: string; avatarUrl: string | null },
      ) => stub.identities.push([peerId, identity]),
      removePeer: (peerId: string) => {
        stub.removedPeerIds.push(peerId);
        stub.peerIds = stub.peerIds.filter((id) => id !== peerId);
      },
      handleOffer: async (peerId: string) => {
        stub.offers.push(peerId);
      },
      handleAnswer: async () => {},
      handleIceCandidate: async () => {},
      retryPeer: async () => {},
      replaceLocalTrack: async () => {
        if (replaceTrackFailures > 0) {
          replaceTrackFailures -= 1;
          throw new Error("replace failed");
        }
      },
      setIceServers: () => {},
      dispose: () => {
        stub.disposed = true;
      },
    };
  }),
}));

/** Screen publications the SFU stub was asked for, in order. */
const sfuScreenPublishes: (MediaStream | null)[] = [];
/** Microphone publications the SFU stub was asked for. */
const sfuMicPublishes: MediaStream[] = [];
/** Every LiveKit publication mute the stub was asked for, in order. */
const sfuMuteCalls: boolean[] = [];
/** Every remote-audio plan the stub was handed, in order. */
const sfuAudioPlans: RemoteAudioPlan[] = [];
/**
 * The last options `connectLiveKit` was called with, so a test can play the
 * part of the SFU and hand the hook a roster of remote peers.
 */
let sfuConnectOptions: { onPeersChanged: (peers: RemotePeer[]) => void } | null =
  null;

vi.mock("@/lib/livekit-session", () => ({
  connectLiveKit: vi.fn(async (options: unknown) => ({
    __options: (sfuConnectOptions = options as typeof sfuConnectOptions),
    publish: async (stream: MediaStream) => {
      sfuMicPublishes.push(stream);
    },
    replaceTrack: async () => {},
    setMuted: async (muted: boolean) => {
      sfuMuteCalls.push(muted);
    },
    publishScreen: async (stream: MediaStream) => {
      sfuScreenPublishes.push(stream);
    },
    unpublishScreen: async () => {
      sfuScreenPublishes.push(null);
    },
    unpublishScreenAudio: async () => {},
    publishCamera: async () => {},
    setCameraMaxBitrate: async () => {},
    setScreenMaxBitrate: async () => {},
    setScreenQuality: async () => {},
    setScreenHlsPublishHeight: () => {},
    setReceiveQuality: async () => {},
    setAudioDelivery: (plan: RemoteAudioPlan) => {
      sfuAudioPlans.push(plan);
    },
    unpublishCamera: async () => {},
    disconnect: async () => {},
    isConnected: () => false,
    setCallActive: () => {},
  })),
}));

const { createVoiceController } = await import("./use-voice");
const { connectLiveKit } = await import("@/lib/livekit-session");

// ------------------------------------------------------------------ browser
// Just enough of the media APIs for the mic pipeline; the speaking loop never
// ticks because rAF is a no-op, which is all this suite needs.

const stoppedTracks: string[] = [];

function fakeTrack(label: string, deviceId?: string) {
  return {
    enabled: true,
    stop: () => stoppedTracks.push(label),
    // Real MediaStreamTracks have this; the advanced-noise-suppression
    // fallback paths call it best-effort with no guard, matching the shape a
    // browser actually hands back.
    applyConstraints: async () => {},
    // Only when a test cares which physical device this stream claims to be
    // (the fallback-notice suite, comparing ids rather than labels): most
    // callers leave this off, matching a track with no `getSettings` at all
    // rather than one that reports an empty id.
    ...(deviceId ? { getSettings: () => ({ deviceId }) } : {}),
  };
}

function fakeStream(label: string, deviceId?: string) {
  const tracks = [fakeTrack(label, deviceId)];
  return {
    getTracks: () => tracks,
    getAudioTracks: () => tracks,
  };
}

/** A track with the two things the share paths touch: `stop` and `onended`. */
interface FakeCaptureTrack {
  kind: "video" | "audio";
  onended: (() => void) | null;
  stop: () => void;
  /**
   * Only the video track has one, and only when the test cares which surface
   * the picker returned. Absent is a real shape: Safari and Firefox omit
   * `displaySurface`, and older engines have no `getSettings` on a capture
   * track at all.
   */
  getSettings?: () => { displaySurface?: string; restrictOwnAudio?: boolean };
  getCapabilities?: () => { restrictOwnAudio?: boolean[] };
}

interface FakeCapture {
  id: string;
  getTracks: () => FakeCaptureTrack[];
  getVideoTracks: () => FakeCaptureTrack[];
  getAudioTracks: () => FakeCaptureTrack[];
  removeTrack: (track: FakeCaptureTrack) => void;
  addTrack: (track: FakeCaptureTrack) => void;
}

/**
 * A `getDisplayMedia` result, with or without the system-audio track.
 *
 * Without is the case that must keep working untouched: Safari, Firefox, and
 * every macOS screen or window share land here.
 */
function fakeCapture(
  id: string,
  withAudio: boolean,
  displaySurface?: string,
  audioRestrict?: { restrictOwnAudio?: boolean; caps?: boolean[] },
): FakeCapture {
  let tracks: FakeCaptureTrack[] = [
    {
      kind: "video",
      onended: null,
      stop: () => stoppedTracks.push(`${id}:video`),
      ...(displaySurface ? { getSettings: () => ({ displaySurface }) } : {}),
    },
  ];
  if (withAudio) {
    tracks.push({
      kind: "audio",
      onended: null,
      stop: () => stoppedTracks.push(`${id}:audio`),
      ...(audioRestrict
        ? {
            getSettings: () => ({
              restrictOwnAudio: audioRestrict.restrictOwnAudio,
            }),
            ...(audioRestrict.caps
              ? {
                  getCapabilities: () => ({
                    restrictOwnAudio: audioRestrict.caps,
                  }),
                }
              : {}),
          }
        : {}),
    });
  }
  return {
    id,
    getTracks: () => tracks,
    getVideoTracks: () => tracks.filter((t) => t.kind === "video"),
    getAudioTracks: () => tracks.filter((t) => t.kind === "audio"),
    removeTrack: (track) => {
      tracks = tracks.filter((t) => t !== track);
    },
    addTrack: (track) => {
      tracks.push(track);
    },
  };
}

/** Arguments every `getDisplayMedia` of the current test received. */
let displayMediaCalls: unknown[] = [];
/** What the next `getDisplayMedia` does. Replaced per test. */
let displayMedia: () => Promise<unknown> = async () => fakeCapture("screen", false);

function installBrowserStubs() {
  const g = globalThis as unknown as Record<string, unknown>;
  g.requestAnimationFrame = () => 1;
  g.cancelAnimationFrame = () => {};
  g.setInterval = () => 1;
  g.clearInterval = () => {};
  setOsCanExcludeCallAudioForTests(true);
  const pagehideHandlers: Array<() => void> = [];
  g.window = {
    addEventListener: (type: string, handler: () => void) => {
      if (type === "pagehide") {
        pagehideHandlers.push(handler);
      }
    },
    dispatchEvent: (event: { type: string }) => {
      if (event.type === "pagehide") {
        for (const handler of pagehideHandlers) {
          handler();
        }
      }
      return true;
    },
  };
  displayMediaCalls = [];
  displayMedia = async () => fakeCapture("screen", false);
  // Node exposes `navigator` as a getter-only global, so define the one
  // property the mic pipeline reaches for rather than replacing the object.
  Object.defineProperty(globalThis.navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: async () => fakeStream("mic"),
      // Chrome desktop 141+ knows `restrictOwnAudio`. Stubbed as the modern
      // shape so the constraint's feature detection is exercised rather than
      // silently skipped by a stub that answers nothing.
      getSupportedConstraints: () => ({ restrictOwnAudio: true }),
      getDisplayMedia: async (options: unknown) => {
        displayMediaCalls.push(options);
        return displayMedia();
      },
    },
  });
  // What the Windows app's native share sound needs of WebAudio on top of the
  // mic pipeline: a context at the rate the shell sends, that runs, and a
  // worklet module to load into it.
  g.AudioWorkletNode = class {
    port = { postMessage: () => {}, onmessage: null };
    connect() {}
    disconnect() {}
  };
  g.AudioContext = class {
    sampleRate = 48000;
    state = "running";
    audioWorklet = { addModule: async () => {} };
    resume() {
      return Promise.resolve();
    }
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

const CHANNEL = "00000000-0000-4000-8000-0000000000aa";
const PEER = "00000000-0000-4000-8000-0000000000bb";

function welcome(
  transport?: "mesh" | "livekit",
  peers: { peerId: string; sharingScreen?: boolean }[] = [],
  voiceChannelId: string = CHANNEL,
): Extract<VoiceSignalingMessage, { type: "welcome" }> {
  const self = {
    peerId: PEER,
    userId: "00000000-0000-4000-8000-0000000000cc",
    displayName: "Me",
    avatarUrl: null,
    sharingScreen: false,
    muted: false,
    deafened: false,
    serverMuted: false,
  };
  return {
    type: "welcome",
    peerId: PEER,
    voiceChannelId,
    self,
    peers: peers.map((p) => ({ ...self, ...p })),
    ...(transport ? { transport } : {}),
  };
}

/** Let the promise chain inside the welcome handler settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function sfuSession() {
  return {
    backend: "livekit" as const,
    url: "ws://sfu",
    token: "t",
    room: CHANNEL,
    identity: PEER,
  };
}

/**
 * Screen share carries the machine's audio when the browser will give it, and
 * is silent, working and unremarkable when it will not.
 *
 * The silent case is the majority one (Safari, Firefox, every macOS screen or
 * window capture, and anyone who leaves the box unticked), which is why most of
 * what is pinned here is that nothing about it looks like a failure.
 */
describe("screen share audio", () => {
  beforeEach(() => {
    installBrowserStubs();
    managers.length = 0;
    stoppedTracks.length = 0;
    sfuScreenPublishes.length = 0;
    sfuMicPublishes.length = 0;
    sfuMuteCalls.length = 0;
    vi.mocked(connectLiveKit).mockClear();
  });

  async function connectedMesh() {
    const { transport, sent } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL);
    voice.handleSignaling(welcome("mesh"));
    await settle();
    return { voice, sent };
  }

  /** A roster where exactly these peer ids are presenting. */
  function rosterWithShare(
    sharing: string[],
  ): Extract<VoiceSignalingMessage, { type: "voice-roster" }> {
    const one = (peerId: string, sharingScreen: boolean) => ({
      peerId,
      userId: `user-${peerId}`,
      displayName: peerId,
      avatarUrl: null,
      sharingScreen,
      muted: false,
      deafened: false,
      serverMuted: false,
    });
    return {
      type: "voice-roster",
      voiceChannelId: CHANNEL,
      transport: "mesh",
      participants: [one(PEER, false), ...sharing.map((id) => one(id, true))],
    };
  }

  it("lets Chrome offer system audio and strips this document from the tap", async () => {
    // The 23 Aug 2026 echo was `include` without `restrictOwnAudio`. Chrome
    // 141+ can strip this document, so `include` is how its picker shows one
    // "Share system audio" box instead of a hidden pre-arm on our bar.
    const { voice } = await connectedMesh();
    await voice.startScreenShare();

    expect(displayMediaCalls).toHaveLength(1);
    expect(displayMediaCalls[0]).toMatchObject({
      audio: { echoCancellation: false, restrictOwnAudio: true },
      systemAudio: "include",
      windowAudio: "window",
      // The anti-feedback rule: sharing the call's own tab would put the call
      // back into the call.
      selfBrowserSurface: "exclude",
    });
  });

  /**
   * Feedback 135 (2026-12-09): a Chrome-on-Windows presenter picked a window,
   * pressed Share and got a silent share with nothing to say so.
   */
  describe("the no-sound hint for a browser share", () => {
    const WINDOWS_CHROME =
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";
    const MAC_CHROME =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";
    const WINDOWS_FIREFOX =
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:130.0) Gecko/20100101 Firefox/130.0";

    function asBrowser(userAgent: string) {
      Object.defineProperty(globalThis.navigator, "userAgent", {
        configurable: true,
        value: userAgent,
      });
    }

    afterEach(() => {
      // Back to the runtime's own getter.
      delete (globalThis.navigator as unknown as Record<string, unknown>).userAgent;
    });

    it("tells a Windows Chrome presenter once, when the share starts with no sound", async () => {
      asBrowser(WINDOWS_CHROME);
      displayMedia = async () => fakeCapture("cap-window", false, "window");
      const { voice } = await connectedMesh();
      await voice.startScreenShare();

      expect(voice.getState().isSharingScreenAudio).toBe(false);
      expect(voice.getState().notice).toBe(translateMessage("voice.notice.shareNoSound"));
    });

    it("says tab only where the browser cannot carry the whole screen's sound", async () => {
      asBrowser(MAC_CHROME);
      displayMedia = async () => fakeCapture("cap-window-mac", false, "window");
      const { voice } = await connectedMesh();
      await voice.startScreenShare();

      expect(voice.getState().notice).toBe(translateMessage("voice.notice.shareNoSoundTab"));
    });

    it("stays quiet when the share carries sound", async () => {
      asBrowser(WINDOWS_CHROME);
      displayMedia = async () => fakeCapture("cap-tab", true, "browser");
      const { voice } = await connectedMesh();
      await voice.startScreenShare();

      expect(voice.getState().isSharingScreenAudio).toBe(true);
      expect(voice.getState().notice).toBeNull();
    });

    it("stays quiet in a watch party, whose setup sheet already says it", async () => {
      asBrowser(WINDOWS_CHROME);
      displayMedia = async () => fakeCapture("cap-party", false, "window");
      const { voice } = await connectedMesh();
      await voice.startScreenShare(false, { watchParty: true });

      expect(voice.getState().notice).toBeNull();
    });

    it("stays quiet in a browser that has no share-audio box to tick", async () => {
      asBrowser(WINDOWS_FIREFOX);
      displayMedia = async () => fakeCapture("cap-firefox", false, "window");
      const { voice } = await connectedMesh();
      await voice.startScreenShare();

      expect(voice.getState().notice).toBeNull();
    });
  });

  it("asks for the machine's audio only when the caller opted in", async () => {
    const { voice } = await connectedMesh();
    await voice.startScreenShare(true);

    expect(displayMediaCalls[0]).toMatchObject({
      systemAudio: "include",
      audio: { restrictOwnAudio: true },
    });
  });

  it("steers a Watch party toward a tab and ignores the system-audio opt-in", async () => {
    const { voice } = await connectedMesh();
    await voice.startScreenShare(true, { preferBrowserTab: true });

    expect(displayMediaCalls[0]).toMatchObject({
      systemAudio: "exclude",
      windowAudio: "exclude",
      monitorTypeSurfaces: "exclude",
      selfBrowserSurface: "exclude",
      video: { displaySurface: "browser" },
      audio: { echoCancellation: false },
    });
    expect(displayMediaCalls[0]).not.toHaveProperty("preferCurrentTab");
  });

  /**
   * "Share inside Locadora has no sound" (2026-10-21). A share of the app pane is a capture of the pqp tab, and the
   * frame cannot be tapped from the page, so the app hands its sound over and the page makes a track of it
   * (`lib/apps/share-audio.ts`). That track is the share's sound; whatever the capture carried (the tab's, which
   * holds the call's voices) is not.
   */
  describe("the app pane's own sound", () => {
    const appSound = () => ({
      kind: "audio",
      onended: null,
      stop: () => stoppedTracks.push("app:audio"),
    });

    it("is the share's sound, and the capture's own sound (the call's voices) is dropped", async () => {
      displayMedia = async () => fakeCapture("cap-tab", true, "browser");
      const { voice } = await connectedMesh();
      const app = appSound();
      await voice.startScreenShare(false, { preferBrowserTab: true, appAudio: app as never });

      // no sound is asked of the browser: nothing to tick, nothing that could echo the call
      expect(displayMediaCalls[0]).toMatchObject({ audio: false, systemAudio: "exclude", windowAudio: "exclude" });
      const state = voice.getState();
      expect(state.isSharingScreen).toBe(true);
      expect(state.localScreenStream!.getAudioTracks()).toEqual([app]);
      expect(stoppedTracks).toContain("cap-tab:audio");
      expect(state.isSharingScreenAudio).toBe(true);
      // not "sem som": the share has sound
      expect(state.notice).toBeNull();
    });

    it("rides on a picture the caller already cropped (the region capture), with no second picker", async () => {
      const { voice } = await connectedMesh();
      const app = appSound();
      const pane = fakeCapture("pane", false, "browser");
      await voice.startScreenShare(false, { stream: pane as never, appAudio: app as never, maxFrameRate: 30 });

      expect(displayMediaCalls).toHaveLength(0);
      const state = voice.getState();
      expect(state.localScreenStream!.getAudioTracks()).toEqual([app]);
      expect(state.isSharingScreenAudio).toBe(true);
    });

    it("is what a share with no app sound used to be: a picture and a silent share", async () => {
      const { voice } = await connectedMesh();
      const pane = fakeCapture("pane", false, "browser");
      await voice.startScreenShare(false, { stream: pane as never, maxFrameRate: 30 });

      expect(voice.getState().localScreenStream!.getAudioTracks()).toEqual([]);
      expect(voice.getState().isSharingScreenAudio).toBe(false);
    });
  });

  it("flags a whole-screen share that carries sound", async () => {
    // The only surface that can be carrying everybody's voices, and the one
    // the UI says so about while it is live.
    displayMedia = async () => fakeCapture("cap-mon", true, "monitor");
    const { voice } = await connectedMesh();
    await voice.startScreenShare(true);

    expect(voice.getState().isSharingSystemAudio).toBe(true);
  });

  it("does not flag a tab share that carries sound", async () => {
    // The recommended route. A tab capture contains that tab and nothing else.
    displayMedia = async () => fakeCapture("cap-tab", true, "browser");
    const { voice } = await connectedMesh();
    await voice.startScreenShare(true);

    expect(voice.getState().isSharingScreenAudio).toBe(true);
    expect(voice.getState().isSharingSystemAudio).toBe(false);
  });

  it("flags a window share that carries sound", async () => {
    displayMedia = async () => fakeCapture("cap-win", true, "window");
    const { voice } = await connectedMesh();
    await voice.startScreenShare(true);

    expect(voice.getState().isSharingSystemAudio).toBe(true);
  });

  /**
   * The QG report this fix is for: a window shared from the desktop app,
   * "hide my cursor" ticked, the pointer showing anyway with nothing said
   * about it. No engine can actually hide the pointer (see
   * `lib/screen-capture-cursor.ts`), so the honest answer is the warning,
   * and it has to fire on this platform, not just in a browser.
   */
  describe("the cursor-rides-along warning", () => {
    afterEach(() => {
      // Node, not jsdom, so `window` only exists here where a test put it.
      delete (globalThis as { window?: unknown }).window;
    });

    it("fires for a browser window share, same as the audio flag beside it", async () => {
      displayMedia = async () => fakeCapture("cap-win", false, "window");
      const { voice } = await connectedMesh();
      await voice.startScreenShare(false, { hideCursor: true });

      expect(voice.getState().isShareCursorVisible).toBe(true);
    });

    it("stays quiet when nobody asked to hide the cursor", async () => {
      displayMedia = async () => fakeCapture("cap-win", false, "window");
      const { voice } = await connectedMesh();
      await voice.startScreenShare(false, { hideCursor: false });

      expect(voice.getState().isShareCursorVisible).toBe(false);
    });

    it("fires on the desktop shell even when the track reports no surface at all", async () => {
      // What Electron's `setDisplayMediaRequestHandler` has shipped on some
      // versions (electron/electron#39226): a capture track with no usable
      // `displaySurface`. The shell's own picker only ever hands over a
      // screen or a window, never a tab, so the warning must not depend on
      // that reading to know it applies here.
      (globalThis as { window?: unknown }).window = {
        pqpDesktop: { isElectron: true },
      };
      displayMedia = async () => fakeCapture("cap-win", false);
      const { voice } = await connectedMesh();
      await voice.startScreenShare(false, { hideCursor: true });

      expect(voice.getState().isShareCursorVisible).toBe(true);
    });

    it("stays quiet on the desktop shell when the engine did report a tab", async () => {
      // Defensive: the shell never actually offers a tab today, but if a
      // future build's track ever does carry a real surface, that reading
      // wins over the shell fallback rather than being overridden by it.
      (globalThis as { window?: unknown }).window = {
        pqpDesktop: { isElectron: true },
      };
      displayMedia = async () => fakeCapture("cap-tab", false, "browser");
      const { voice } = await connectedMesh();
      await voice.startScreenShare(false, { hideCursor: true });

      expect(voice.getState().isShareCursorVisible).toBe(false);
    });
  });

  /**
   * Windows desktop, native share sound (flag `desktop_share_audio_native`).
   * The capture options for a native share ask Chromium for NO audio because
   * the shell is meant to supply it, so every way the shell can fail to must
   * be handled on the side that built those options.
   */
  describe("the Windows desktop's native share sound", () => {
    function desktopShell(overrides: Record<string, unknown> = {}) {
      return {
        isElectron: true,
        platform: "win32",
        sharePickerOffersAudio: true,
        capabilities: {
          displayMedia: true,
          systemAudio: "loopback",
          restrictOwnAudio: true,
          pickerOffersAudio: true,
          nativeShareAudio: true,
          version: "0.2.0",
        },
        nativeShareAudioStatus: async () => ({
          available: true,
          reason: null,
          stage: null,
          hr: null,
          build: 22631,
        }),
        nativeShareAudioArm: vi.fn(async () => true),
        nativeShareAudioClaim: vi.fn(async () => ({ active: false, reason: "none" })),
        nativeShareAudioStop: vi.fn(async () => {}),
        ...overrides,
      };
    }

    function installShell(shell: unknown) {
      (globalThis as { window?: unknown }).window = {
        addEventListener: () => {},
        removeEventListener: () => {},
        pqpDesktop: shell,
      };
    }

    beforeEach(() => {
      resetNativeShareAudioForTests();
    });

    afterEach(() => {
      resetNativeShareAudioForTests();
      delete (globalThis as { window?: unknown }).window;
    });

    it("asks Chromium for no audio once the shell has armed, and attaches its capture", async () => {
      const shell = desktopShell();
      installShell(shell);
      displayMedia = async () => fakeCapture("cap-native", false, "monitor");
      const { voice } = await connectedMesh();
      await voice.startScreenShare(false, { nativeShareAudio: true });

      expect(shell.nativeShareAudioArm).toHaveBeenCalledTimes(1);
      expect((displayMediaCalls[0] as { audio?: unknown }).audio).toBe(false);
      expect(shell.nativeShareAudioClaim).toHaveBeenCalledTimes(1);
      expect(voice.getState().isSharingScreen).toBe(true);
    });

    it("asks Chromium for audio again when the shell refuses the arm (Windows 11 keeps its sound)", async () => {
      const shell = desktopShell({
        nativeShareAudioArm: vi.fn(async () => {
          throw new Error("ipc rejected");
        }),
      });
      installShell(shell);
      displayMedia = async () => fakeCapture("cap-fallback", false, "monitor");
      const { voice } = await connectedMesh();
      await voice.startScreenShare(false, { nativeShareAudio: true });

      expect(shell.nativeShareAudioArm).toHaveBeenCalledTimes(1);
      expect((displayMediaCalls[0] as { audio?: unknown }).audio).not.toBe(false);
      // Nothing native to attach: the claim is never made for a share that
      // was not armed.
      expect(shell.nativeShareAudioClaim).not.toHaveBeenCalled();
      expect(voice.getState().isSharingScreen).toBe(true);
    });

    it("says so when the capture was armed and then could not start, instead of a silent share", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const shell = desktopShell({
        nativeShareAudioClaim: vi.fn(async () => ({
          active: false,
          reason: "failed",
          stage: "initialize",
          hr: 0x88890010,
        })),
      });
      installShell(shell);
      displayMedia = async () => fakeCapture("cap-native-fail", false, "monitor");
      const { voice } = await connectedMesh();
      await voice.startScreenShare(false, { nativeShareAudio: true });

      expect(voice.getState().isSharingScreen).toBe(true);
      expect(voice.getState().notice).toMatch(/without sound/i);
    });

    it("never arms the shell, and asks Chromium for audio, when the audio graph will not run (suspended context)", async () => {
      const shell = desktopShell();
      installShell(shell);
      const g = globalThis as unknown as Record<string, unknown>;
      const Working = g.AudioContext as new () => object;
      g.AudioContext = class extends Working {
        state = "suspended";
        resume() {
          // Resolves, and the context stays suspended: the autoplay policy's way of saying no.
          return Promise.resolve();
        }
      };
      vi.spyOn(console, "warn").mockImplementation(() => {});
      displayMedia = async () => fakeCapture("cap-suspended", true, "monitor");
      const { voice } = await connectedMesh();
      await voice.startScreenShare(false, { nativeShareAudio: true });

      // The end state that matters: the picker was asked for Chromium's own
      // audio (Windows 11's default path), not for none with nothing behind it.
      expect((displayMediaCalls[0] as { audio?: unknown }).audio).not.toBe(false);
      expect(shell.nativeShareAudioArm).not.toHaveBeenCalled();
      expect(shell.nativeShareAudioClaim).not.toHaveBeenCalled();
      expect(voice.getState().isSharingScreenAudio).toBe(true);
    });

    it("says so when the capture ended before the page could claim it, not a silent unticked-box share", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const shell = desktopShell({
        nativeShareAudioClaim: vi.fn(async () => ({ active: false, reason: "ended" })),
      });
      installShell(shell);
      displayMedia = async () => fakeCapture("cap-ended-early", false, "monitor");
      const { voice } = await connectedMesh();
      await voice.startScreenShare(false, { nativeShareAudio: true });

      expect(voice.getState().isSharingScreenAudio).toBe(false);
      expect(voice.getState().notice).toMatch(/without sound/i);
    });

    it("stays quiet when the box was simply left unticked", async () => {
      const shell = desktopShell();
      installShell(shell);
      displayMedia = async () => fakeCapture("cap-unticked", false, "monitor");
      const { voice } = await connectedMesh();
      await voice.startScreenShare(false, { nativeShareAudio: true });

      expect(voice.getState().notice).toBeFalsy();
    });

    it("never touches the shell when the flag answer was off", async () => {
      const shell = desktopShell();
      installShell(shell);
      displayMedia = async () => fakeCapture("cap-flag-off", false, "monitor");
      const { voice } = await connectedMesh();
      await voice.startScreenShare(false);

      expect(shell.nativeShareAudioArm).not.toHaveBeenCalled();
      expect(shell.nativeShareAudioClaim).not.toHaveBeenCalled();
    });
  });

  /**
   * "Invalid capture constraints", 16 Nov 2026, a Windows 11 desktop user.
   * Electron 44.9.1 rejects `getDisplayMedia` with exactly this (a
   * DOMException named AbortError, Chromium's English sentence) for every
   * `callback(null)` from the shell's display-media handler: a Cancel, a
   * picker that never loaded, a second request while the picker is open. The
   * page used to print that sentence. These tests throw the shape Electron
   * throws, from the request the product really builds on Windows 11.
   */
  describe("a desktop share the shell answered with nothing", () => {
    function windowsShell(overrides: Record<string, unknown> = {}) {
      return {
        isElectron: true,
        platform: "win32",
        sharePickerOffersAudio: true,
        capabilities: {
          displayMedia: true,
          systemAudio: "loopback",
          restrictOwnAudio: true,
          pickerOffersAudio: true,
          silentRetry: true,
          shareRefusalReason: true,
          version: "0.2.10",
        },
        shareSilentRetryArm: vi.fn(async () => false),
        shareRefusalReason: vi.fn(async () => "cancelled"),
        ...overrides,
      };
    }

    /** What 0.2.9, the shell installed today, publishes: no reason to ask for. */
    function shellWithoutReason() {
      const shell = windowsShell({
        capabilities: {
          displayMedia: true,
          systemAudio: "loopback",
          restrictOwnAudio: true,
          pickerOffersAudio: true,
          silentRetry: true,
          version: "0.2.9",
        },
      });
      delete (shell as { shareRefusalReason?: unknown }).shareRefusalReason;
      return shell;
    }

    function installShell(shell: unknown) {
      (globalThis as { window?: unknown }).window = {
        addEventListener: () => {},
        removeEventListener: () => {},
        pqpDesktop: shell,
      };
    }

    /** Electron's rejection for `callback(null)`, as measured on 44.9.1. */
    function shellSaysNo() {
      displayMedia = async () => {
        throw new DOMException("Invalid capture constraints", "AbortError");
      };
    }

    beforeEach(() => {
      setOsCanExcludeCallAudioForTests(true);
      vi.mocked(reportFaroEvent).mockClear();
    });

    afterEach(() => {
      delete (globalThis as { window?: unknown }).window;
    });

    it("never shows Chromium's sentence from a shell that cannot say why", async () => {
      installShell(shellWithoutReason());
      shellSaysNo();
      const { voice } = await connectedMesh();
      // The picker's sound box was ticked: the request carries loopback.
      await voice.startScreenShare(true);

      // The request that failed is the one the product sends on Windows 11.
      expect(displayMediaCalls).toHaveLength(1);
      const asked = displayMediaCalls[0] as { audio?: unknown; video?: { frameRate?: unknown } };
      expect(asked.audio).not.toBe(false);
      expect(asked.video?.frameRate).toEqual({ ideal: 30, max: 30 });

      const state = voice.getState();
      expect(state.isSharingScreen).toBe(false);
      expect(state.error).toBe(translateMessage("voice.error.shareShellRefused"));
      expect(state.error).not.toMatch(/invalid capture constraints/i);
      expect(state.screenShareError).toBe(state.error);
      // The shell refused before any sound was opened: offering "share
      // without sound" would be refused the same way.
      expect(state.screenShareAudioFailed).toBe(false);
      expect(reportFaroEvent).toHaveBeenCalledWith(
        "share_shell_refused",
        expect.objectContaining({ refusal: "unknown", shellVersion: "0.2.9", platform: "win32" }),
      );
    });

    it("treats a closed picker as the person's answer, not an error, and still logs it", async () => {
      const shell = windowsShell();
      installShell(shell);
      shellSaysNo();
      const { voice } = await connectedMesh();
      await voice.startScreenShare(true);

      expect(shell.shareRefusalReason).toHaveBeenCalledTimes(1);
      expect(displayMediaCalls).toHaveLength(1);
      expect(voice.getState().error).toBeNull();
      expect(voice.getState().screenShareError).toBeNull();
      expect(voice.getState().screenShareAudioFailed).toBe(false);
      expect(reportFaroEvent).toHaveBeenCalledWith(
        "share_shell_refused",
        expect.objectContaining({ refusal: "cancelled", shellVersion: "0.2.10" }),
      );
    });

    it.each([
      ["busy", "voice.error.sharePickerBusy"],
      ["picker-failed", "voice.error.sharePickerFailed"],
      ["source-gone", "voice.error.shareSourceGone"],
      ["error", "voice.error.shareFailed"],
      ["from-a-newer-shell", "voice.error.shareFailed"],
    ] as const)("says what the shell's %s refusal means", async (reason, key) => {
      installShell(windowsShell({ shareRefusalReason: vi.fn(async () => reason) }));
      shellSaysNo();
      const { voice } = await connectedMesh();
      await voice.startScreenShare(false);

      expect(displayMediaCalls).toHaveLength(1);
      expect(voice.getState().error).toBe(translateMessage(key));
      expect(voice.getState().screenShareAudioFailed).toBe(false);
    });

    it("never asks a browser's shell for a reason, and words a browser's AbortError plainly", async () => {
      displayMedia = async () => {
        throw Object.assign(new Error("Error starting screen capture"), { name: "AbortError" });
      };
      const { voice } = await connectedMesh();
      await voice.startScreenShare(false);

      expect(voice.getState().error).toBe(translateMessage("voice.error.shareFailed"));
      expect(reportFaroEvent).not.toHaveBeenCalledWith("share_shell_refused", expect.anything());
    });
  });

  /**
   * PQP-31. Windows 11 desktop, Chromium loopback (native sound off): the
   * picker's sound box was ticked, the loopback device would not open, and
   * Chromium rejected the whole capture. A shell with `silentRetry` gives the
   * same surface back without sound; the share goes out and says so.
   */
  describe("a desktop share whose sound will not open", () => {
    function loopbackShell(overrides: Record<string, unknown> = {}) {
      return {
        isElectron: true,
        platform: "win32",
        sharePickerOffersAudio: true,
        capabilities: {
          displayMedia: true,
          systemAudio: "loopback",
          restrictOwnAudio: true,
          pickerOffersAudio: true,
          silentRetry: true,
          version: "0.2.7",
        },
        shareSilentRetryArm: vi.fn(async () => true),
        ...overrides,
      };
    }

    function installShell(shell: unknown) {
      (globalThis as { window?: unknown }).window = {
        addEventListener: () => {},
        removeEventListener: () => {},
        pqpDesktop: shell,
      };
    }

    function audioFailsOnce(surface = "monitor") {
      let attempt = 0;
      displayMedia = async () => {
        attempt += 1;
        if (attempt === 1) {
          const err = new Error("Could not start audio source");
          err.name = "NotReadableError";
          throw err;
        }
        return fakeCapture("cap-silent", false, surface);
      };
    }

    beforeEach(() => {
      setOsCanExcludeCallAudioForTests(true);
    });

    afterEach(() => {
      delete (globalThis as { window?: unknown }).window;
    });

    it("shares the same surface without sound and says so, instead of failing", async () => {
      const shell = loopbackShell();
      installShell(shell);
      audioFailsOnce();
      const { voice } = await connectedMesh();
      await voice.startScreenShare(false);

      expect(displayMediaCalls).toHaveLength(2);
      expect((displayMediaCalls[0] as { audio?: unknown }).audio).not.toBe(false);
      expect(shell.shareSilentRetryArm).toHaveBeenCalledTimes(1);
      const retry = displayMediaCalls[1] as { audio?: unknown; systemAudio?: unknown; video?: unknown };
      expect(retry.audio).toBe(false);
      expect(retry.systemAudio).toBe("exclude");
      // The picture request is untouched: same frame rate, size and cursor.
      expect(retry.video).toEqual((displayMediaCalls[0] as { video?: unknown }).video);

      const state = voice.getState();
      expect(state.isSharingScreen).toBe(true);
      expect(state.isSharingScreenAudio).toBe(false);
      expect(state.error).toBeNull();
      expect(state.screenShareAudioFailed).toBe(false);
      expect(state.notice ?? "").toMatch(/sem som|without sound|sin sonido/);
      expect(state.notice ?? "").toMatch(/Chrome/);
    });

    it("keeps a watch party's warning up for as long as the party is silent", async () => {
      installShell(loopbackShell());
      audioFailsOnce();
      const { voice } = await connectedMesh();
      await voice.startScreenShare(false, { preferBrowserTab: true, watchParty: true });

      const state = voice.getState();
      expect(state.isSharingScreen).toBe(true);
      expect(state.watchPartyShareSilent).toBe(true);
      // The persistent host warning replaces the 12 s notice.
      expect(state.notice).toBeNull();

      await voice.stopScreenShare();
      expect(voice.getState().watchPartyShareSilent).toBe(false);
    });

    it("reads the silent fallback off a stream the watch party preview handed over", async () => {
      const shell = loopbackShell();
      installShell(shell);
      const failed = new Error("Could not start audio source");
      failed.name = "NotReadableError";
      const preview = await retryShareWithoutSound({
        err: failed,
        options: { video: true, audio: true } as never,
        env: { isDesktopShell: true },
        desktop: shell as never,
        getDisplayMedia: async () => fakeCapture("cap-preview", false, "monitor") as unknown as MediaStream,
      });
      expect(preview).not.toBeNull();
      const { voice } = await connectedMesh();
      await voice.startScreenShare(false, {
        preferBrowserTab: true,
        watchParty: true,
        stream: preview!,
      });

      expect(voice.getState().isSharingScreen).toBe(true);
      expect(voice.getState().watchPartyShareSilent).toBe(true);
    });

    it("never raises the watch party warning for an ordinary share", async () => {
      installShell(loopbackShell());
      audioFailsOnce();
      const { voice } = await connectedMesh();
      await voice.startScreenShare(false);

      expect(voice.getState().watchPartyShareSilent).toBe(false);
    });

    function unnamedSourceFails() {
      displayMedia = async () => {
        const err = new Error("Failed to capture");
        err.name = "NotReadableError";
        throw err;
      };
    }

    it("words it as the picture's problem when the shell proves no loopback was asked", async () => {
      // The shell says the request it answered carried no loopback (the
      // picker's sound box was unticked), so the failure cannot be the sound.
      // QG, 12 Dec 2026: "mesmo eu deixando sem som nao compartilha". Blaming
      // the sound, and offering "share without sound", sent that person in
      // circles.
      const base = loopbackShell();
      const shell = loopbackShell({
        capabilities: { ...base.capabilities, silentRetryReason: true },
        shareSilentRetryArmReason: vi.fn(async () => "no-loopback"),
      });
      installShell(shell);
      unnamedSourceFails();
      const { voice } = await connectedMesh();
      await voice.startScreenShare(false);

      expect(displayMediaCalls).toHaveLength(1);
      expect(voice.getState().isSharingScreen).toBe(false);
      expect(voice.getState().error).toBe(
        translateMessage("voice.error.shareCaptureUnavailable"),
      );
      expect(voice.getState().screenShareAudioFailed).toBe(false);
    });

    it("blames nothing and keeps the recovery button when a bare false could mean anything", async () => {
      // A shell that only answers a boolean: false is "no loopback", or "the
      // memory expired", or "the frame could not be read". Not proof.
      const shell = loopbackShell({ shareSilentRetryArm: vi.fn(async () => false) });
      installShell(shell);
      unnamedSourceFails();
      const { voice } = await connectedMesh();
      await voice.startScreenShare(false);

      expect(displayMediaCalls).toHaveLength(1);
      expect(voice.getState().error).toBe(
        translateMessage("voice.error.shareCaptureUnavailableUnsure"),
      );
      expect(voice.getState().screenShareAudioFailed).toBe(true);
    });

    it("treats an expired or unreadable reason like a bare false", async () => {
      for (const reason of ["expired", "other-frame", "unknown"]) {
        const base = loopbackShell();
        installShell(
          loopbackShell({
            capabilities: { ...base.capabilities, silentRetryReason: true },
            shareSilentRetryArmReason: vi.fn(async () => reason),
          }),
        );
        unnamedSourceFails();
        const { voice } = await connectedMesh();
        await voice.startScreenShare(false);
        expect(voice.getState().error).toBe(
          translateMessage("voice.error.shareCaptureUnavailableUnsure"),
        );
        expect(voice.getState().screenShareAudioFailed).toBe(true);
      }
    });

    describe("when the shell runs elevated", () => {
      function elevatedShell(elevated: boolean | null | "throws", overrides = {}) {
        const base = loopbackShell();
        return loopbackShell({
          capabilities: { ...base.capabilities, elevationState: true },
          elevationState: vi.fn(async () => {
            if (elevated === "throws") {
              throw new Error("bridge gone");
            }
            return { elevated };
          }),
          ...overrides,
        });
      }

      it("says to reopen without administrator, retries nothing and offers no sound-less share", async () => {
        const shell = elevatedShell(true);
        installShell(shell);
        audioFailsOnce();
        const { voice } = await connectedMesh();
        await voice.startScreenShare(false);

        expect(displayMediaCalls).toHaveLength(1);
        expect(shell.shareSilentRetryArm).not.toHaveBeenCalled();
        const state = voice.getState();
        expect(state.isSharingScreen).toBe(false);
        expect(state.error).toBe(translateMessage("voice.error.shareElevated"));
        expect(state.screenShareAudioFailed).toBe(false);
      });

      it("keeps the generic message when the shell says no, cannot tell, or errors", async () => {
        for (const answer of [false, null, "throws"] as const) {
          installShell(elevatedShell(answer, { shareSilentRetryArm: vi.fn(async () => false) }));
          unnamedSourceFails();
          const { voice } = await connectedMesh();
          await voice.startScreenShare(false);
          expect(voice.getState().error).toBe(
            translateMessage("voice.error.shareCaptureUnavailableUnsure"),
          );
        }
      });

      it("ignores a shell without the capability even if it has the method", async () => {
        const elevationState = vi.fn(async () => ({ elevated: true }));
        installShell(loopbackShell({ elevationState }));
        unnamedSourceFails();
        const { voice } = await connectedMesh();
        await voice.startScreenShare(false);
        expect(elevationState).not.toHaveBeenCalled();
        expect(voice.getState().error).not.toBe(translateMessage("voice.error.shareElevated"));
      });
    });

    it("trusts Chromium naming the audio source even when the arm is inconclusive", async () => {
      const shell = loopbackShell({ shareSilentRetryArm: vi.fn(async () => false) });
      installShell(shell);
      audioFailsOnce();
      const { voice } = await connectedMesh();
      await voice.startScreenShare(false);

      expect(voice.getState().error).toBe(
        translateMessage("voice.error.shareAudioUnavailable", { context: "desktop" }),
      );
      expect(voice.getState().screenShareAudioFailed).toBe(true);
    });

    it("keeps today's behaviour in a shell built before silentRetry", async () => {
      // 0.2.6 and older: a second getDisplayMedia would open the picker again,
      // so the page must not ask; the banner's one-click button stays.
      const shell = loopbackShell({
        capabilities: {
          displayMedia: true,
          systemAudio: "loopback",
          restrictOwnAudio: true,
          pickerOffersAudio: true,
          version: "0.2.6",
        },
      });
      installShell(shell);
      audioFailsOnce();
      const { voice } = await connectedMesh();
      await voice.startScreenShare(false);

      expect(shell.shareSilentRetryArm).not.toHaveBeenCalled();
      expect(displayMediaCalls).toHaveLength(1);
      expect(voice.getState().error).not.toBeNull();
      expect(voice.getState().screenShareAudioFailed).toBe(true);
      // The docked call bar keys on this to show the error with no stage.
      expect(voice.getState().screenShareError).toBe(voice.getState().error);
    });

    it("never retries a picker the person cancelled", async () => {
      const shell = loopbackShell();
      installShell(shell);
      displayMedia = async () => {
        const err = new Error("Permission denied");
        err.name = "NotAllowedError";
        throw err;
      };
      const { voice } = await connectedMesh();
      await voice.startScreenShare(false);

      expect(shell.shareSilentRetryArm).not.toHaveBeenCalled();
      expect(displayMediaCalls).toHaveLength(1);
      expect(voice.getState().screenShareAudioFailed).toBe(false);
    });

    it("stops blaming the sound when the same surface fails without it too", async () => {
      const shell = loopbackShell();
      installShell(shell);
      displayMedia = async () => {
        const err = new Error("Could not start audio source");
        err.name = "NotReadableError";
        throw err;
      };
      const { voice } = await connectedMesh();
      await voice.startScreenShare(false);

      expect(displayMediaCalls).toHaveLength(2);
      expect(voice.getState().isSharingScreen).toBe(false);
      // The retry asked for no sound at all and failed: the picture is what
      // will not start, so the error says that, and no "share without sound"
      // button is offered for a request that just failed without sound.
      expect(voice.getState().error).toBe(
        translateMessage("voice.error.shareCaptureUnavailable"),
      );
      expect(voice.getState().screenShareAudioFailed).toBe(false);
    });

    it("keeps the sound wording when an older shell cannot say the sound was ruled out", async () => {
      const shell = loopbackShell({
        capabilities: {
          displayMedia: true,
          systemAudio: "loopback",
          restrictOwnAudio: true,
          pickerOffersAudio: true,
          version: "0.2.6",
        },
      });
      installShell(shell);
      audioFailsOnce();
      const { voice } = await connectedMesh();
      await voice.startScreenShare(false);

      expect(voice.getState().error).not.toBe(
        translateMessage("voice.error.shareCaptureUnavailable"),
      );
      expect(voice.getState().screenShareAudioFailed).toBe(true);
    });

    it("names the picture when Chromium says the video source would not start", async () => {
      // No silentRetry shell, a browser: nothing was ruled out by the shell,
      // but Chromium itself said which source failed.
      displayMedia = async () => {
        const err = new Error("Could not start video source");
        err.name = "NotReadableError";
        throw err;
      };
      const { voice } = await connectedMesh();
      await voice.startScreenShare(false);

      expect(voice.getState().error).toBe(
        translateMessage("voice.error.shareCaptureUnavailable"),
      );
      // And the one-click "share without sound" is not offered for a picture
      // failure, even though the request did ask for sound.
      expect(voice.getState().screenShareAudioFailed).toBe(false);
    });
  });

  it("strips mixer audio when restrictOwnAudio came back false", async () => {
    displayMedia = async () =>
      fakeCapture("cap-leak", true, "monitor", { restrictOwnAudio: false });
    const { voice, sent } = await connectedMesh();
    await voice.startScreenShare(true);

    expect(voice.getState().isSharingScreenAudio).toBe(false);
    expect(voice.getState().isSharingSystemAudio).toBe(false);
    expect(sent.at(-1)).toMatchObject({
      type: "set-sharing-screen",
      sharing: true,
      audioStreamId: null,
    });
    expect(voice.getState().notice).toBeTruthy();
  });

  it("does not strip when restrictOwnAudio is omitted from settings", async () => {
    displayMedia = async () => fakeCapture("cap-ok", true, "monitor");
    const { voice, sent } = await connectedMesh();
    await voice.startScreenShare(true);

    expect(voice.getState().isSharingScreenAudio).toBe(true);
    expect(sent.at(-1)).toMatchObject({
      type: "set-sharing-screen",
      audioStreamId: "cap-ok",
    });
  });

  it("publishes a tab share's audio even when restrictOwnAudio came back false", async () => {
    // THE MACOS TAB, end to end. The constraint is a Windows-shaped thing and
    // a Mac reports it false; on a monitor that reading is a strip, and the
    // question asked of this commit on 2026-09-18 was whether it could
    // therefore silence the one share every watch party actually uses. It
    // cannot: the surface is read off the VIDEO track and gates everything
    // after it, so a `"browser"` capture never reaches the restrict reading
    // at all. There is no gain on this path either, so the only two outcomes
    // it can produce are "published whole" and "removed whole".
    displayMedia = async () =>
      fakeCapture("cap-tab", true, "browser", { restrictOwnAudio: false });
    const { voice, sent } = await connectedMesh();
    await voice.startScreenShare(true);

    expect(voice.getState().isSharingScreenAudio).toBe(true);
    expect(voice.getState().isSharingSystemAudio).toBe(false);
    expect(sent.at(-1)).toMatchObject({
      type: "set-sharing-screen",
      sharing: true,
      audioStreamId: "cap-tab",
    });
    // No mixer-strip banner either: nothing was taken, so there is nothing to
    // tell the presenter about.
    expect(voice.getState().notice).toBeFalsy();
  });

  it("publishes a tab share's audio when its capabilities cannot include true", async () => {
    displayMedia = async () =>
      fakeCapture("cap-tab2", true, "browser", {
        restrictOwnAudio: false,
        caps: [false],
      });
    const { voice, sent } = await connectedMesh();
    await voice.startScreenShare(true);

    expect(voice.getState().isSharingScreenAudio).toBe(true);
    expect(sent.at(-1)).toMatchObject({ audioStreamId: "cap-tab2" });
  });

  it("still offers computer sound in a browser the OS probe says is not Win11", async () => {
    // REGRESSION, 2026-09-18. The probe is a UA hint about the OS; the strip
    // above ("strips a monitor share whose restrictOwnAudio came back false")
    // is what the track itself reports, and it is the one that decides. When
    // the probe was allowed to veto the request, a watch party shared as a
    // window or a screen went out silent on every host that is not Windows 11
    // and the audience was left with the presenter's mic branch alone.
    setOsCanExcludeCallAudioForTests(false);
    const { voice } = await connectedMesh();
    await voice.startScreenShare();

    expect(displayMediaCalls[0]).toMatchObject({
      systemAudio: "include",
      windowAudio: "window",
      audio: { restrictOwnAudio: true },
    });
  });

  it("does not flag a silent whole-screen share", async () => {
    displayMedia = async () => fakeCapture("cap-quiet", false, "monitor");
    const { voice } = await connectedMesh();
    await voice.startScreenShare();

    expect(voice.getState().isSharingSystemAudio).toBe(false);
  });

  it("drops the flag when the share stops", async () => {
    displayMedia = async () => fakeCapture("cap-mon2", true, "monitor");
    const { voice } = await connectedMesh();
    await voice.startScreenShare(true);
    await voice.stopScreenShare();

    expect(voice.getState().isSharingSystemAudio).toBe(false);
  });

  it("publishes the capture and announces its audio stream id", async () => {
    displayMedia = async () => fakeCapture("cap-1", true);
    const { voice, sent } = await connectedMesh();
    await voice.startScreenShare();

    expect(managers[0]?.screenStreams).toHaveLength(1);
    expect(sent.at(-1)).toMatchObject({
      type: "set-sharing-screen",
      sharing: true,
      audioStreamId: "cap-1",
    });
    expect(voice.getState().isSharingScreenAudio).toBe(true);
  });

  it("shares silently, with no error, when the browser gives no audio track", async () => {
    displayMedia = async () => fakeCapture("cap-2", false);
    const { voice, sent } = await connectedMesh();
    await voice.startScreenShare();

    expect(sent.at(-1)).toMatchObject({
      type: "set-sharing-screen",
      sharing: true,
      // Not the id: there is no audio to file under it, and a receiver acting
      // on a stale one would mute the presenter's voice.
      audioStreamId: null,
    });
    expect(voice.getState().isSharingScreen).toBe(true);
    expect(voice.getState().isSharingScreenAudio).toBe(false);
    expect(voice.getState().error).toBeNull();
  });

  it("falls back to a plain video request when the audio one is refused", async () => {
    let attempt = 0;
    displayMedia = async () => {
      attempt += 1;
      if (attempt === 1) {
        const err = new Error("nope");
        err.name = "NotSupportedError";
        throw err;
      }
      return fakeCapture("cap-3", false);
    };
    const { voice } = await connectedMesh();
    await voice.startScreenShare();

    expect(displayMediaCalls).toHaveLength(2);
    expect(displayMediaCalls[1]).toEqual({ video: true });
    expect(voice.getState().isSharingScreen).toBe(true);
  });

  it("does not reopen the picker when the capture itself failed", async () => {
    displayMedia = async () => {
      // Raised after the user has already chosen a surface. Asking again would
      // put a second picker on screen with nothing to explain it.
      const err = new Error("Could not start audio source");
      err.name = "NotReadableError";
      throw err;
    };
    const { voice } = await connectedMesh();
    await voice.startScreenShare();

    expect(displayMediaCalls).toHaveLength(1);
    expect(voice.getState().isSharingScreen).toBe(false);
    expect(voice.getState().error).not.toBeNull();
  });

  it("silences a share it was told to stop watching", async () => {
    // "E se eu apenas nao quiser assistir a transmissao do amigo" (QG, 4 Sep
    // 2026). Declining has to take the sound with it: hiding the picture and
    // leaving the game audible would be the worse half of the feature.
    const { voice } = await connectedMesh();
    voice.handleSignaling(rosterWithShare(["p2"]));
    expect(voice.getState().audibleScreenPeerIds).toContain("p2");

    voice.dismissShare("p2");
    expect(voice.getState().dismissedSharePeerIds).toEqual(["p2"]);
    expect(voice.getState().audibleScreenPeerIds).not.toContain("p2");

    voice.watchShare("p2");
    expect(voice.getState().dismissedSharePeerIds).toEqual([]);
    expect(voice.getState().audibleScreenPeerIds).toContain("p2");
  });

  it("forgets a dismissal once that share stops", async () => {
    // A dismissal is about the share in front of you, not a grudge against the
    // presenter. Their next share must arrive visible rather than blank.
    const { voice } = await connectedMesh();
    voice.handleSignaling(rosterWithShare(["p2"]));
    voice.dismissShare("p2");
    expect(voice.getState().dismissedSharePeerIds).toEqual(["p2"]);

    voice.handleSignaling(rosterWithShare([]));
    expect(voice.getState().dismissedSharePeerIds).toEqual([]);

    voice.handleSignaling(rosterWithShare(["p2"]));
    expect(voice.getState().dismissedSharePeerIds).toEqual([]);
    expect(voice.getState().audibleScreenPeerIds).toContain("p2");
  });

  it("moves a share's sound without touching the presenter's voice", async () => {
    // The request, from the QG on 4 Sep 2026: "a separacao das faixas de audio
    // entre a live do amigo e a voz do amigo". Both sinks used to read the same
    // number, so turning a loud game down turned the person down with it.
    const { voice } = await connectedMesh();
    voice.setPeerVolume("u2", 0.9);
    voice.setScreenVolume("u2", 0.2);

    expect(voice.getState().peerVolumes["u2"]).toBe(0.9);
    expect(voice.getState().screenVolumes["u2"]).toBe(0.2);

    // And the other direction: silencing a game leaves the voice alone.
    voice.setScreenVolume("u2", 0);
    expect(voice.getState().screenVolumes["u2"]).toBe(0);
    expect(voice.getState().peerVolumes["u2"]).toBe(0.9);
  });

  it("clamps a screen volume to the playable range", async () => {
    const { voice } = await connectedMesh();
    voice.setScreenVolume("u2", 4);
    expect(voice.getState().screenVolumes["u2"]).toBe(1);
    voice.setScreenVolume("u2", -1);
    expect(voice.getState().screenVolumes["u2"]).toBe(0);
  });

  it("offers a silent retry when sound is what killed the capture", async () => {
    // The 3 Sep 2026 report, in full: "o picker fecha e a stream não começa".
    // Sound is the only part of a capture that can fail on its own and take the
    // picture down with it, and the person has no way to know that: the toggle
    // that did it lives on another bar and was armed minutes earlier. The flag
    // is what puts a one-click way out into the error banner.
    displayMedia = async () => {
      const err = new Error("Could not start audio source");
      err.name = "NotReadableError";
      throw err;
    };
    const { voice } = await connectedMesh();
    await voice.startScreenShare(true);

    expect(voice.getState().screenShareAudioFailed).toBe(true);
  });

  it("does not offer a silent retry when the person cancelled the picker", async () => {
    // Backing out is not a failure, and a red banner offering to fix it would
    // be the app arguing with a decision that was made on purpose.
    displayMedia = async () => {
      const err = new Error("Permission denied");
      err.name = "NotAllowedError";
      throw err;
    };
    const { voice } = await connectedMesh();
    await voice.startScreenShare(true);

    expect(voice.getState().screenShareAudioFailed).toBe(false);
  });

  it("clears the failed banner once a silent share succeeds", async () => {
    displayMedia = async () => {
      const err = new Error("Could not start audio source");
      err.name = "NotReadableError";
      throw err;
    };
    const { voice } = await connectedMesh();
    await voice.startScreenShare(true);
    expect(voice.getState().error).not.toBeNull();

    displayMedia = async () => fakeCapture("screen", false);
    await voice.startScreenShare(false);

    expect(voice.getState().isSharingScreen).toBe(true);
    expect(voice.getState().error).toBeNull();
    expect(voice.getState().screenShareAudioFailed).toBe(false);
    // The docked bar compares the two, so a cleared error hides the row.
    expect(voice.getState().error).not.toBe(voice.getState().screenShareError);
  });

  it("clears the blocked banner once a later share succeeds", async () => {
    // Cancel the picker, then share for real: "bloqueado ou cancelado" used to
    // stay over the share that was running for the rest of the call.
    displayMedia = async () => {
      const err = new Error("Permission denied");
      err.name = "NotAllowedError";
      throw err;
    };
    const { voice } = await connectedMesh();
    await voice.startScreenShare();
    expect(voice.getState().error).not.toBeNull();
    expect(voice.getState().errorKind).toBe("share");

    displayMedia = async () => fakeCapture("screen", false);
    await voice.startScreenShare();

    expect(voice.getState().isSharingScreen).toBe(true);
    expect(voice.getState().error).toBeNull();
    expect(voice.getState().errorKind).toBeNull();
  });

  it("keeps an unrelated error when a share succeeds", async () => {
    displayMedia = async () => {
      const err = new Error("Permission denied");
      err.name = "NotAllowedError";
      throw err;
    };
    const { voice } = await connectedMesh();
    await voice.startScreenShare();
    voice.handleSignaling({ type: "camera-denied", voiceChannelId: CHANNEL });
    await settle();
    const cameraError = voice.getState().error;
    expect(cameraError).not.toBeNull();
    expect(voice.getState().errorKind).toBeNull();

    displayMedia = async () => fakeCapture("screen", false);
    await voice.startScreenShare();

    expect(voice.getState().isSharingScreen).toBe(true);
    expect(voice.getState().error).toBe(cameraError);
  });

  it("closes the error strip on request", async () => {
    displayMedia = async () => {
      const err = new Error("Could not start audio source");
      err.name = "NotReadableError";
      throw err;
    };
    const { voice } = await connectedMesh();
    await voice.startScreenShare(true);
    expect(voice.getState().screenShareAudioFailed).toBe(true);

    voice.dismissError();

    expect(voice.getState().error).toBeNull();
    expect(voice.getState().errorKind).toBeNull();
    // The retry offer lives inside the strip; it goes with it.
    expect(voice.getState().screenShareAudioFailed).toBe(false);
  });

  it("explains a failed audio capture instead of quoting the browser", async () => {
    // A real report from the QG, 24 Aug 2026: "Could not start audio source",
    // in English, with no clue attached, and the share dropped even though the
    // video was fine. The person worked out on their own that unticking the
    // audio box fixed it, which is a thing the product should have told them.
    displayMedia = async () => {
      const err = new Error("Could not start audio source");
      err.name = "NotReadableError";
      throw err;
    };
    const { voice } = await connectedMesh();
    await voice.startScreenShare();

    const message = voice.getState().error ?? "";
    // The specific failure this regressed into: passing the browser's own
    // string through untranslated.
    expect(message).not.toBe("Could not start audio source");
    expect(message).not.toContain("Could not start");
    // And it has to name the fix, not just the symptom.
    expect(message.toLowerCase()).toMatch(/aba|guia|tab/);
  });

  it("does not reopen the picker when the user dismissed it", async () => {
    displayMedia = async () => {
      const err = new Error("denied");
      err.name = "NotAllowedError";
      throw err;
    };
    const { voice } = await connectedMesh();
    await voice.startScreenShare();

    // Asking twice would be arguing with someone who just said no.
    expect(displayMediaCalls).toHaveLength(1);
    expect(voice.getState().isSharingScreen).toBe(false);
    expect(voice.getState().error).not.toBeNull();
  });

  it("stops both tracks and withdraws the announcement", async () => {
    displayMedia = async () => fakeCapture("cap-4", true);
    const { voice, sent } = await connectedMesh();
    await voice.startScreenShare();
    await voice.stopScreenShare();

    expect(stoppedTracks).toContain("cap-4:video");
    expect(stoppedTracks).toContain("cap-4:audio");
    expect(sent.at(-1)).toMatchObject({
      type: "set-sharing-screen",
      sharing: false,
      audioStreamId: null,
    });
    expect(managers[0]?.screenStreams.at(-1)).toBeNull();
    expect(voice.getState().isSharingScreenAudio).toBe(false);
  });

  it("keeps the picture when only the audio track ends", async () => {
    const capture = fakeCapture("cap-5", true);
    displayMedia = async () => capture;
    const { voice, sent } = await connectedMesh();
    await voice.startScreenShare();

    const audio = capture.getAudioTracks()[0]!;
    audio.onended?.();
    await settle();

    expect(voice.getState().isSharingScreen).toBe(true);
    expect(voice.getState().isSharingScreenAudio).toBe(false);
    expect(sent.at(-1)).toMatchObject({
      type: "set-sharing-screen",
      sharing: true,
      audioStreamId: null,
    });
    // Re-published without the audio half rather than TORN DOWN, and the
    // difference is the test. Doubly optional before: no manager gave
    // `undefined`, and `.at(-1)` on an empty `screenStreams` gave `undefined`
    // too, so a share that was dropped and never re-published passed.
    expect(managers[0]).toBeDefined();
    expect(managers[0]!.screenStreams.length).toBeGreaterThan(0);
    expect(managers[0]!.screenStreams.at(-1)).not.toBeNull();
  });

  it("hands the ICE servers this tab already holds to the SFU connection", async () => {
    // Read at connect time: a list refreshed before the join is what the new
    // connection gets, and there is no second fetch anywhere on this path.
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    const relay = {
      urls: "turn:turn.cloudflare.com:3478?transport=udp",
      username: "u",
      credential: "c",
    };
    voice.setIceServers([relay]);
    voice.setSessionProvider(async () => sfuSession());
    await voice.join(CHANNEL);
    voice.handleSignaling(welcome("livekit"));
    await settle();

    expect(connectLiveKit).toHaveBeenCalledTimes(1);
    expect(vi.mocked(connectLiveKit).mock.calls[0]?.[0]?.iceServers).toEqual([
      relay,
    ]);
  });

  it("hands the whole capture to the SFU, audio included", async () => {
    displayMedia = async () => fakeCapture("cap-6", true);
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    voice.setSessionProvider(async () => sfuSession());
    await voice.join(CHANNEL);
    voice.handleSignaling(welcome("livekit"));
    await settle();

    await voice.startScreenShare();
    expect(sfuScreenPublishes).toHaveLength(1);
    expect(
      (sfuScreenPublishes[0] as unknown as FakeCapture).getAudioTracks(),
    ).toHaveLength(1);

    await voice.stopScreenShare();
    expect(sfuScreenPublishes.at(-1)).toBeNull();
  });
});

describe("concurrent screen shares", () => {
  beforeEach(() => {
    installBrowserStubs();
    managers.length = 0;
    stoppedTracks.length = 0;
    sfuScreenPublishes.length = 0;
    vi.mocked(connectLiveKit).mockClear();
  });

  function participant(peerId: string, sharingScreen: boolean) {
    return {
      peerId,
      userId: "00000000-0000-4000-8000-0000000000dd",
      displayName: peerId,
      avatarUrl: null,
      sharingScreen,
      muted: false,
      deafened: false,
      serverMuted: false,
    };
  }

  async function connectedMesh() {
    const { transport, sent } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL);
    voice.handleSignaling(welcome("mesh"));
    await settle();
    return { voice, sent };
  }

  it("tracks every sharer and plays both when there are two", async () => {
    const { voice } = await connectedMesh();
    voice.handleSignaling({
      type: "voice-roster",
      voiceChannelId: CHANNEL,
      transport: "mesh",
      participants: [
        participant(PEER, false),
        participant("aaa", true),
        participant("bbb", true),
      ],
    });
    const state = voice.getState();
    expect(state.screenSharePeerIds).toEqual(["aaa", "bbb"]);
    expect(state.focusedScreenPeerId).toBe("aaa");
    expect(state.audibleScreenPeerIds).toEqual(["aaa", "bbb"]);
  });

  it("tells the mesh when a peer stops presenting", async () => {
    // The half of the re-share fix that lives up here. A share announces no
    // stream id and the sender's `removeTrack` only *mutes* the receiver's
    // track, so if this hand-off is missing the dead capture stays filed as
    // that peer's screen and their next share renders black behind it.
    const { voice } = await connectedMesh();
    const mesh = managers.at(-1)!;
    voice.handleSignaling({
      type: "voice-roster",
      voiceChannelId: CHANNEL,
      transport: "mesh",
      participants: [participant(PEER, false), participant("aaa", true)],
    });
    voice.handleSignaling({
      type: "voice-roster",
      voiceChannelId: CHANNEL,
      transport: "mesh",
      participants: [participant(PEER, false), participant("aaa", false)],
    });

    expect(mesh.sharingScreen).toContainEqual(["aaa", true]);
    expect(mesh.sharingScreen).toContainEqual(["aaa", false]);
    // Never about ourselves: our own preview does not come off the mesh.
    expect(mesh.sharingScreen.map(([peerId]) => peerId)).not.toContain(PEER);
  });

  it("skips the picker when the mesh cap is already full", async () => {
    const { voice } = await connectedMesh();
    voice.handleSignaling({
      type: "voice-roster",
      voiceChannelId: CHANNEL,
      transport: "mesh",
      participants: [
        participant(PEER, false),
        participant("aaa", true),
        participant("bbb", true),
      ],
    });
    await voice.startScreenShare();
    expect(displayMediaCalls).toHaveLength(0);
    expect(voice.getState().error).toMatch(/2/);
    expect(voice.getState().isSharingScreen).toBe(false);
  });

  it("stops the capture when the server denies a share at the cap", async () => {
    const { voice } = await connectedMesh();
    await voice.startScreenShare();
    expect(voice.getState().isSharingScreen).toBe(true);
    voice.handleSignaling({
      type: "screen-share-denied",
      voiceChannelId: CHANNEL,
    });
    await settle();
    expect(voice.getState().isSharingScreen).toBe(false);
    expect(voice.getState().error).toMatch(/2/);
    // A call shown as the docked bar alone says why too.
    expect(showsDockedShareError(true, voice.getState())).toBe(true);
  });

  /**
   * "Aqui coloco pra transmitir aí abre e fecha" (QG, 2026-10-20). On the
   * voice server the share is priced against the box's budget when the
   * roster claim arrives, which is after the picker closed and the publish
   * went out, so a refusal takes down a share the presenter already saw
   * start. The refusal used to set only `error`, and the docked call bar
   * draws a share error only when it is `screenShareError`: the share opened,
   * closed, and the bar said nothing.
   */
  it("says why in the docked call bar when the voice server refuses a share", async () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    voice.setSessionProvider(async () => sfuSession());
    await voice.join(CHANNEL);
    voice.handleSignaling(welcome("livekit"));
    await settle();
    expect(voice.getState().usingSfu).toBe(true);

    await voice.startScreenShare();
    expect(voice.getState().isSharingScreen).toBe(true);
    expect(sfuScreenPublishes.length).toBe(1);

    voice.handleSignaling({
      type: "screen-share-denied",
      voiceChannelId: CHANNEL,
    });
    await settle();

    const state = voice.getState();
    expect(state.isSharingScreen).toBe(false);
    expect(state.error).toBeTruthy();
    expect(state.screenShareError).toBe(state.error);
    expect(showsDockedShareError(true, state)).toBe(true);
  });

  it("treats a channel switch as a join into live shares, not a newest-diff", async () => {
    const other = "00000000-0000-4000-8000-0000000000ee";
    const { voice } = await connectedMesh();
    voice.handleSignaling({
      type: "voice-roster",
      voiceChannelId: CHANNEL,
      transport: "mesh",
      participants: [
        participant(PEER, false),
        participant("aaa", true),
        participant("bbb", true),
      ],
    });
    expect(voice.getState().focusedScreenPeerId).toBe("aaa");

    await voice.join(other);
    expect(voice.getState().screenSharePeerIds).toEqual([]);

    voice.handleSignaling(
      welcome(
        "mesh",
        [
          { peerId: "ccc", sharingScreen: true },
          { peerId: "ddd", sharingScreen: true },
        ],
        other,
      ),
    );
    await settle();
    expect(voice.getState().screenSharePeerIds).toEqual(["ccc", "ddd"]);
    expect(voice.getState().focusedScreenPeerId).toBe("ccc");
    expect(voice.getState().audibleScreenPeerIds).toEqual(["ccc", "ddd"]);
  });
});

describe("voice transport is the server's decision", () => {
  beforeEach(() => {
    installBrowserStubs();
    managers.length = 0;
    stoppedTracks.length = 0;
    vi.mocked(connectLiveKit).mockClear();
  });

  describe("mesh room", () => {
    it("builds a peer mesh and never asks for an SFU session", async () => {
      const { transport } = createTransport();
      const voice = createVoiceController(transport);
      const provider = vi.fn(async () => sfuSession());
      voice.setSessionProvider(provider);

      await voice.join(CHANNEL);
      voice.handleSignaling(welcome("mesh", [{ peerId: "other" }]));
      await settle();

      // Having an SFU available does not entitle a client to use it: the room
      // is mesh, so the room is mesh for everybody.
      expect(provider).not.toHaveBeenCalled();
      expect(managers[0]?.peerIds).toEqual(["other"]);
      expect(voice.getState().status).toBe("connected");
      expect(voice.getState().usingSfu).toBe(false);
      expect(voice.getState().transportFailure).toBeNull();
    });

    it("declares mesh-only capability when it has no SFU provider", async () => {
      const { transport, sent } = createTransport();
      const voice = createVoiceController(transport);

      await voice.join(CHANNEL);

      expect(sent[0]).toEqual({
        type: "join-voice-room",
        voiceChannelId: CHANNEL,
        transports: ["mesh"],
        resume: true,
      });
    });

    it("declares both transports when it can run either", async () => {
      const { transport, sent } = createTransport();
      const voice = createVoiceController(transport);
      voice.setSessionProvider(async () => sfuSession());

      await voice.join(CHANNEL);

      expect(sent[0]).toMatchObject({ transports: ["mesh", "livekit"] });
    });
  });

  describe("SFU room", () => {
    it("connects to the SFU and reports connected only once media is up", async () => {
      const { transport } = createTransport();
      const voice = createVoiceController(transport);
      let release: (() => void) | null = null;
      voice.setSessionProvider(
        () =>
          new Promise((resolve) => {
            release = () => resolve(sfuSession());
          }),
      );

      await voice.join(CHANNEL);
      voice.handleSignaling(welcome("livekit"));
      await settle();

      // The old code said "Voice connected" here and stayed there for the 15s
      // LiveKit takes to give up on a black-holed host, with no audio either way.
      expect(voice.getState().status).toBe("joining");

      release!();
      await settle();

      expect(voice.getState().status).toBe("connected");
      expect(voice.getState().usingSfu).toBe(true);
      // No mesh was built alongside it.
      expect(managers).toHaveLength(0);
    });

    it("leaves the call when the SFU cannot be reached, instead of joining the mesh", async () => {
      const { transport, sent } = createTransport();
      const voice = createVoiceController(transport);
      voice.setSessionProvider(async () => {
        throw new Error("503 Voice backend unavailable");
      });

      await voice.join(CHANNEL);
      voice.handleSignaling(welcome("livekit"));
      await settle();

      const state = voice.getState();
      // THE FIX. Previously: a peer mesh, a roster entry, and total silence.
      expect(managers).toHaveLength(0);
      expect(state.status).toBe("idle");
      expect(state.transportFailure).toEqual({
        transport: "livekit",
        reason: "unreachable",
      });
      expect(state.error).toContain("you have not joined");
      // Nobody is left seeing a participant who is not in the call.
      expect(sent.map((m) => m.type)).toContain("leave-voice-room");
      // And the mic is released, so the recording indicator does not linger.
      expect(stoppedTracks).toContain("mic");
    });

    it("refuses up front when this build cannot run an SFU at all", async () => {
      const { transport, sent } = createTransport();
      const voice = createVoiceController(transport);
      // e.g. VITE_VOICE_BACKEND=mesh, against a server that predates the
      // server-side capability check.

      await voice.join(CHANNEL);
      voice.handleSignaling(welcome("livekit"));
      await settle();

      expect(managers).toHaveLength(0);
      expect(voice.getState().transportFailure).toEqual({
        transport: "livekit",
        reason: "unsupported",
      });
      expect(sent.map((m) => m.type)).toContain("leave-voice-room");
    });

    it("surfaces a server-side refusal as its own outcome, not a generic drop", async () => {
      const { transport } = createTransport();
      const voice = createVoiceController(transport);

      await voice.join(CHANNEL);
      voice.handleSignaling({
        type: "voice-transport-unsupported",
        voiceChannelId: CHANNEL,
        transport: "livekit",
      });

      const state = voice.getState();
      expect(state.status).toBe("idle");
      expect(state.transportFailure).toEqual({
        transport: "livekit",
        reason: "unsupported",
      });
      expect(state.voiceChannelId).toBeNull();
      expect(managers).toHaveLength(0);
    });

    it("ignores a refusal aimed at a channel it is not joining", async () => {
      const { transport } = createTransport();
      const voice = createVoiceController(transport);

      await voice.join(CHANNEL);
      voice.handleSignaling({
        type: "voice-transport-unsupported",
        voiceChannelId: "00000000-0000-4000-8000-0000000000ff",
        transport: "livekit",
      });

      expect(voice.getState().status).toBe("joining");
      expect(voice.getState().transportFailure).toBeNull();
    });
  });

  describe("server too old to state the transport", () => {
    it("uses mesh, which is what a mesh-only deployment has always done", async () => {
      const { transport } = createTransport();
      const voice = createVoiceController(transport);
      // Provider registered, backend probe said mesh — the old behaviour.
      voice.setSessionProvider(async () => sfuSession(), "mesh");

      await voice.join(CHANNEL);
      voice.handleSignaling(welcome(undefined, [{ peerId: "other" }]));
      await settle();

      expect(managers).toHaveLength(1);
      expect(voice.getState().status).toBe("connected");
      expect(connectLiveKit).not.toHaveBeenCalled();
    });

    it("uses the SFU when the backend probe said so", async () => {
      const { transport } = createTransport();
      const voice = createVoiceController(transport);
      voice.setSessionProvider(async () => sfuSession(), "livekit");

      await voice.join(CHANNEL);
      voice.handleSignaling(welcome());
      await settle();

      expect(managers).toHaveLength(0);
      expect(voice.getState().usingSfu).toBe(true);
    });
  });
});

describe("lobby presence sounds", () => {
  beforeEach(() => {
    installBrowserStubs();
    managers.length = 0;
    sfuMicPublishes.length = 0;
    sfuMuteCalls.length = 0;
    playCueMock.mockReset();
    whenCueSettledMock.mockReset();
    whenCueSettledMock.mockImplementation(async () => {});
    advancedNoiseSuppressionSupportedMock.mockReset();
    advancedNoiseSuppressionSupportedMock.mockReturnValue(false);
    loadRnnoiseBinaryMock.mockReset();
    createRnnoiseNodeMock.mockReset();
    createVoiceGateMock.mockReset();
    createVoiceGateMock.mockResolvedValue(null);
  });

  it("plays join as soon as you ask, not after welcome", async () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    const joining = voice.join(CHANNEL);
    expect(playCueMock).toHaveBeenCalledWith("voiceJoin");
    await joining;
    playCueMock.mockClear();
    voice.handleSignaling(welcome("mesh"));
    await settle();
    expect(playCueMock).not.toHaveBeenCalled();
  });

  it("an audience seat opens no microphone, so it does not wait for the cue", async () => {
    whenCueSettledMock.mockImplementation(() => new Promise<void>(() => {}));
    const { transport, sent } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL, { audienceOnly: true });
    expect(playCueMock).toHaveBeenCalledWith("voiceJoin");
    expect(sent.map((message) => message.type)).toContain("join-voice-room");
  });

  it("voice_fast_join: a computer opens the mic at the click, a phone still waits, and off waits again", async () => {
    whenCueSettledMock.mockImplementation(() => new Promise<void>(() => {}));
    const getUserMedia = vi.fn(async () => fakeStream("mic"));
    Object.defineProperty(globalThis.navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia, getDisplayMedia: async () => fakeCapture("screen", false) },
    });
    const userAgent = vi.spyOn(globalThis.navigator, "userAgent", "get");
    try {
      applyVoiceFastJoin({ fastJoin: true });
      const first = createTransport();
      await createVoiceController(first.transport).join(CHANNEL);
      expect(playCueMock).toHaveBeenCalledWith("voiceJoin");
      expect(getUserMedia).toHaveBeenCalledTimes(1);
      expect(first.sent.map((message) => message.type)).toContain("join-voice-room");

      userAgent.mockReturnValue("Mozilla/5.0 (Linux; Android 15) Chrome/140 Mobile");
      void createVoiceController(createTransport().transport).join(CHANNEL);
      await settle();
      expect(getUserMedia).toHaveBeenCalledTimes(1);

      userAgent.mockReturnValue("Mozilla/5.0 (Macintosh) Chrome/140");
      applyVoiceFastJoin({});
      void createVoiceController(createTransport().transport).join(CHANNEL);
      await settle();
      expect(getUserMedia).toHaveBeenCalledTimes(1);
    } finally {
      userAgent.mockRestore();
      resetVoiceFastJoin();
    }
  });

  describe("voice_join_early", () => {
    const desktop = "Mozilla/5.0 (Macintosh) Chrome/140";
    let openMic: (stream: unknown) => void;
    let refuseMic: (err: unknown) => void;
    let getUserMedia: ReturnType<typeof vi.fn>;

    async function turnOn(permission: PermissionState = "granted") {
      Object.defineProperty(globalThis.navigator, "permissions", {
        configurable: true,
        value: { query: async () => ({ state: permission }) },
      });
      applyVoiceJoinEarly({ joinEarly: true });
      await settle();
    }

    beforeEach(() => {
      stoppedTracks.length = 0;
      vi.mocked(connectLiveKit).mockClear();
      getUserMedia = vi.fn(
        () =>
          new Promise((resolve, reject) => {
            openMic = resolve;
            refuseMic = reject;
          }),
      );
      Object.defineProperty(globalThis.navigator, "mediaDevices", {
        configurable: true,
        value: { getUserMedia, getDisplayMedia: async () => fakeCapture("screen", false) },
      });
      vi.spyOn(globalThis.navigator, "userAgent", "get").mockReturnValue(desktop);
    });

    afterEach(() => {
      vi.restoreAllMocks();
      resetVoiceJoinEarly();
      delete (globalThis.navigator as unknown as Record<string, unknown>).permissions;
    });

    const types = (sent: { type: string }[]) => sent.map((message) => message.type);

    it("takes the seat at the click, and the mic still waits for the join sound", async () => {
      await turnOn();
      let releaseCue = () => {};
      whenCueSettledMock.mockImplementation(
        () => new Promise<void>((resolve) => (releaseCue = resolve)),
      );
      const { transport, sent } = createTransport();
      void createVoiceController(transport).join(CHANNEL);
      expect(types(sent)).toContain("join-voice-room");
      await settle();
      expect(getUserMedia).not.toHaveBeenCalled();
      releaseCue();
      await settle();
      expect(getUserMedia).toHaveBeenCalledTimes(1);
    });

    it("keeps the old order while the browser has not granted the mic, and on a phone", async () => {
      await turnOn("prompt");
      const asking = createTransport();
      void createVoiceController(asking.transport).join(CHANNEL);
      await settle();
      expect(types(asking.sent)).not.toContain("join-voice-room");

      resetVoiceJoinEarly();
      await turnOn();
      vi.mocked(vi.spyOn(globalThis.navigator, "userAgent", "get")).mockReturnValue(
        "Mozilla/5.0 (Linux; Android 15) Chrome/140 Mobile",
      );
      const phone = createTransport();
      void createVoiceController(phone.transport).join(CHANNEL);
      await settle();
      expect(types(phone.sent)).not.toContain("join-voice-room");
    });

    it("connects to the SFU without the mic and publishes it once when it opens", async () => {
      await turnOn();
      const { transport, sent } = createTransport();
      const voice = createVoiceController(transport);
      voice.setSessionProvider(async () => sfuSession());
      const joining = voice.join(CHANNEL);
      voice.handleSignaling(welcome("livekit"));
      await settle();
      await settle();
      expect(voice.getState().status).toBe("connected");
      expect(sfuMicPublishes).toHaveLength(0);

      openMic(fakeStream("mic"));
      await joining;
      await settle();
      expect(sfuMicPublishes).toHaveLength(1);
      expect(types(sent).filter((type) => type === "join-voice-room")).toHaveLength(1);
      expect(voice.getState().micUnavailableReason).toBeNull();
    });

    it("holds a mesh room's frames until the mic is open, then answers them in order", async () => {
      await turnOn();
      const { transport } = createTransport();
      const voice = createVoiceController(transport);
      const joining = voice.join(CHANNEL);
      voice.handleSignaling(welcome("mesh", [{ peerId: "other" }]));
      voice.handleSignaling({
        type: "offer",
        from: "other",
        to: PEER,
        sdp: "v=0",
      } as unknown as VoiceSignalingMessage);
      await settle();
      expect(managers).toHaveLength(0);

      openMic(fakeStream("mic"));
      await joining;
      await settle();
      expect(managers).toHaveLength(1);
      expect(managers[0].offers).toEqual(["other"]);
      expect(voice.getState().status).toBe("connected");
    });

    it("a mic that will not open leaves a listening seat, joined once", async () => {
      await turnOn();
      const { transport, sent } = createTransport();
      const voice = createVoiceController(transport);
      const joining = voice.join(CHANNEL);
      voice.handleSignaling(welcome("mesh", [{ peerId: "other" }]));
      await settle();
      refuseMic(new DOMException("busy", "NotReadableError"));
      await joining;
      await settle();
      expect(types(sent).filter((type) => type === "join-voice-room")).toHaveLength(1);
      expect(managers).toHaveLength(1);
      expect(voice.getState().status).toBe("connected");
      expect(voice.getState().micUnavailableReason).not.toBeNull();
    });

    it("leaving while the mic opens gives it back, and the next join is clean", async () => {
      await turnOn();
      const { transport, sent } = createTransport();
      const voice = createVoiceController(transport);
      const joining = voice.join(CHANNEL);
      voice.handleSignaling(welcome("mesh"));
      await settle();
      const openFirst = openMic;
      voice.leave();
      expect(types(sent)).toContain("leave-voice-room");
      expect(voice.getState().status).toBe("idle");

      const again = voice.join(CHANNEL);
      await settle();
      const openSecond = openMic;
      openFirst(fakeStream("first"));
      await joining;
      await settle();
      expect(stoppedTracks).toContain("first");

      voice.handleSignaling(welcome("mesh"));
      openSecond(fakeStream("second"));
      await again;
      await settle();
      expect(stoppedTracks).not.toContain("second");
      expect(managers).toHaveLength(1);
      expect(voice.getState().status).toBe("connected");
    });

    it("mute pressed while the mic opens holds, and a second click changes nothing", async () => {
      await turnOn();
      const { transport, sent } = createTransport();
      const voice = createVoiceController(transport);
      const joining = voice.join(CHANNEL);
      voice.handleSignaling(welcome("mesh"));
      await settle();
      voice.toggleMute();
      expect(voice.getState().isMuted).toBe(true);
      await voice.join(CHANNEL);
      const stream = fakeStream("mic");
      openMic(stream);
      await joining;
      await settle();
      expect(voice.getState().isMuted).toBe(true);
      expect(voice.getState().isTransmitting).toBe(false);
      expect(getUserMedia).toHaveBeenCalledTimes(1);
      expect(types(sent).filter((type) => type === "join-voice-room")).toHaveLength(1);
    });

    it("a socket lost while the mic opens asks for the seat again and drops the old room's frames", async () => {
      await turnOn();
      const { transport, sent } = createTransport();
      const voice = createVoiceController(transport);
      const joining = voice.join(CHANNEL);
      voice.handleSignaling(welcome("mesh", [{ peerId: "gone" }]));
      await settle();
      await voice.notifyReconnected();
      expect(types(sent).filter((type) => type === "join-voice-room")).toHaveLength(2);
      voice.handleSignaling(welcome("mesh", [{ peerId: "here" }]));
      openMic(fakeStream("mic"));
      await joining;
      await settle();
      expect(getUserMedia).toHaveBeenCalledTimes(1);
      expect(managers).toHaveLength(1);
      expect(managers.at(-1)?.peerIds).toEqual(["here"]);
    });

    it("moving to another room while the mic opens lands in the second one, with the mic", async () => {
      await turnOn();
      const SECOND = "00000000-0000-4000-8000-0000000000ab";
      const { transport } = createTransport();
      const voice = createVoiceController(transport);
      const joining = voice.join(CHANNEL);
      voice.handleSignaling(welcome("mesh", [{ peerId: "gone" }]));
      await settle();
      await voice.join(SECOND);
      voice.handleSignaling(welcome("mesh", [{ peerId: "here" }], SECOND));
      openMic(fakeStream("mic"));
      await joining;
      await settle();
      expect(getUserMedia).toHaveBeenCalledTimes(1);
      expect(stoppedTracks).not.toContain("mic");
      expect(voice.getState().voiceChannelId).toBe(SECOND);
      expect(managers.at(-1)?.peerIds).toEqual(["here"]);
    });
  });

  it("does not open the mic until the join cue has settled", async () => {
    let releaseCue = () => {};
    const cueGate = new Promise<void>((resolve) => {
      releaseCue = resolve;
    });
    whenCueSettledMock.mockImplementation(() => cueGate);

    const getUserMedia = vi.fn(async () => fakeStream("mic"));
    Object.defineProperty(globalThis.navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia,
        getDisplayMedia: async () => fakeCapture("screen", false),
      },
    });

    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    const joining = voice.join(CHANNEL);
    expect(playCueMock).toHaveBeenCalledWith("voiceJoin");
    await Promise.resolve();
    expect(getUserMedia).not.toHaveBeenCalled();
    releaseCue();
    await joining;
    expect(getUserMedia).toHaveBeenCalled();
  });

  it("never opens the microphone for an advanced setup abandoned before the WASM load resolves", async () => {
    // Farol #517: the advanced path used to have no cancellation check at
    // all, so a `leave()` (or a superseding join) while `loadRnnoiseBinary()`
    // was still pending did not stop it from opening — and keeping open — a
    // microphone nobody owned any more.
    advancedNoiseSuppressionSupportedMock.mockReturnValue(true);
    let resolveBinary: (buffer: ArrayBuffer) => void = () => {};
    loadRnnoiseBinaryMock.mockImplementation(
      () =>
        new Promise<ArrayBuffer>((resolve) => {
          resolveBinary = resolve;
        }),
    );

    const getUserMedia = vi.fn(async () => fakeStream("mic"));
    Object.defineProperty(globalThis.navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia,
        getDisplayMedia: async () => fakeCapture("screen", false),
      },
    });

    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    const joining = voice.join(CHANNEL, {
      processing: { ...defaultMicProcessing, noiseSuppression: "advanced" },
    });
    // Flush every microtask the join can run through on its own; it cannot
    // get past `loadRnnoiseBinary()` until `resolveBinary` is called below,
    // so however many ticks this takes, execution is parked there.
    for (let i = 0; i < 20; i++) {
      await Promise.resolve();
    }
    expect(getUserMedia).not.toHaveBeenCalled();

    voice.leave();
    resolveBinary(new ArrayBuffer(8));
    await joining;

    // The cancelled setup never captured anything, so there is nothing to
    // release either — this is "never opened", not "opened then closed".
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(voice.getState().status).toBe("idle");
    expect(voice.getState().error).toBeFalsy();
  });

  it("tells the person why Voz limpa is off when the browser cannot run it", async () => {
    // `advancedNoiseSuppressionSupportedMock` is false by default in this
    // block: asking for "advanced" here is the "no AudioWorklet / no
    // WebAssembly" fallback in `docs/NOISE_SUPPRESSION.md`, which used to be
    // silent (a console.warn and nothing else). It must say so in the notice
    // the call stage renders, in the product's own name for the feature.
    const getUserMedia = vi.fn(async () => fakeStream("mic"));
    Object.defineProperty(globalThis.navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia,
        getDisplayMedia: async () => fakeCapture("screen", false),
      },
    });

    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL, {
      processing: { ...defaultMicProcessing, noiseSuppression: "advanced" },
    });

    expect(voice.getState().status).not.toBe("idle");
    expect(voice.getState().notice).toContain("Clean voice");
    expect(voice.getState().notice).not.toContain("RNNoise");
  });

  it("does not stamp the Voz limpa fallback notice for a join it already left", async () => {
    // Farol review of #552: the fallback fires from inside `createMicPipeline`
    // after `await loadRnnoiseBinary()` rejects — on the far side of an
    // await, same as the device-retry ladder's own fallback notice just
    // above. A `leave()` (or a second join) while that load is still pending
    // must stop the rejection from writing into a `state` a newer, unrelated
    // operation now owns.
    advancedNoiseSuppressionSupportedMock.mockReturnValue(true);
    let rejectBinary: (err: unknown) => void = () => {};
    loadRnnoiseBinaryMock.mockImplementation(
      () =>
        new Promise<ArrayBuffer>((_resolve, reject) => {
          rejectBinary = reject;
        }),
    );

    const getUserMedia = vi.fn(async () => fakeStream("mic"));
    Object.defineProperty(globalThis.navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia,
        getDisplayMedia: async () => fakeCapture("screen", false),
      },
    });

    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    const joining = voice.join(CHANNEL, {
      processing: { ...defaultMicProcessing, noiseSuppression: "advanced" },
    });
    for (let i = 0; i < 20; i++) {
      await Promise.resolve();
    }

    voice.leave();
    rejectBinary(new Error("wasm fetch failed"));
    await joining;

    // The abandoned join's own failure must not leak a notice into the idle
    // state the leave already produced.
    expect(voice.getState().status).toBe("idle");
    expect(voice.getState().notice ?? "").not.toContain("Clean voice");
  });

  it("falls back to a standard mic when the browser refuses a 48kHz AudioContext", async () => {
    // Farol #517: `new AudioContext({ sampleRate: 48000 })` threw outside any
    // try/catch, which aborted the whole join (or swap) instead of falling
    // back — and did it after the microphone was already open.
    advancedNoiseSuppressionSupportedMock.mockReturnValue(true);
    loadRnnoiseBinaryMock.mockResolvedValue(new ArrayBuffer(8));

    class FlakyAudioContext {
      constructor(options?: { sampleRate?: number }) {
        if (options?.sampleRate === ADVANCED_SAMPLE_RATE) {
          throw new DOMException(
            "sample-rate is not supported",
            "NotSupportedError",
          );
        }
      }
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
    }
    (globalThis as unknown as { AudioContext: unknown }).AudioContext =
      FlakyAudioContext;

    const getUserMedia = vi.fn(async () => fakeStream("mic"));
    Object.defineProperty(globalThis.navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia,
        getDisplayMedia: async () => fakeCapture("screen", false),
      },
    });

    const { transport, sent } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL, {
      processing: { ...defaultMicProcessing, noiseSuppression: "advanced" },
    });

    // Captured once (no re-capture needed), never torn down, and the join
    // went through as an ordinary join rather than failing.
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(stoppedTracks).not.toContain("mic");
    expect(voice.getState().status).not.toBe("idle");
    expect(voice.getState().error).toBeFalsy();
    expect(sent.some((m) => m.type === "join-voice-room")).toBe(true);
    // The worklet is a mode-"advanced" thing only: falling back means it is
    // never reached at all.
    expect(createRnnoiseNodeMock).not.toHaveBeenCalled();
  });

  describe("the voice gate after RNNoise", () => {
    function advancedJoinSetup() {
      advancedNoiseSuppressionSupportedMock.mockReturnValue(true);
      loadRnnoiseBinaryMock.mockResolvedValue(new ArrayBuffer(8));
      const rnnoise = {
        connect: vi.fn(),
        disconnect: vi.fn(),
        destroy: vi.fn(),
      };
      createRnnoiseNodeMock.mockResolvedValue(rnnoise);
      const getUserMedia = vi.fn(async () => fakeStream("mic"));
      Object.defineProperty(globalThis.navigator, "mediaDevices", {
        configurable: true,
        value: {
          getUserMedia,
          getDisplayMedia: async () => fakeCapture("screen", false),
        },
      });
      return { rnnoise };
    }

    it("wires RNNoise into the gate's first input, tears both down on leave", async () => {
      const { rnnoise } = advancedJoinSetup();
      const gateNode = { connect: vi.fn(), disconnect: vi.fn() };
      const gate = { node: gateNode, setBypass: vi.fn(), destroy: vi.fn() };
      createVoiceGateMock.mockResolvedValue(gate);

      const { transport } = createTransport();
      const voice = createVoiceController(transport);
      await voice.join(CHANNEL, {
        processing: { ...defaultMicProcessing, noiseSuppression: "advanced" },
      });

      expect(createVoiceGateMock).toHaveBeenCalledTimes(1);
      // RNNoise feeds the gate's audio input (0), not the gain node directly.
      expect(rnnoise.connect).toHaveBeenCalledWith(gateNode, 0, 0);
      expect(gateNode.connect).toHaveBeenCalledTimes(1);

      voice.leave();
      await settle();
      expect(gate.destroy).toHaveBeenCalled();
      expect(rnnoise.destroy).toHaveBeenCalled();
    });

    it("falls back to the chain it was before the gate when there is none", async () => {
      const { rnnoise } = advancedJoinSetup();
      createVoiceGateMock.mockResolvedValue(null);

      const { transport, sent } = createTransport();
      const voice = createVoiceController(transport);
      await voice.join(CHANNEL, {
        processing: { ...defaultMicProcessing, noiseSuppression: "advanced" },
      });

      // The join is an ordinary join, RNNoise wired straight to the gain.
      expect(voice.getState().error).toBeFalsy();
      expect(sent.some((m) => m.type === "join-voice-room")).toBe(true);
      expect(rnnoise.connect).toHaveBeenCalledTimes(1);
      expect(rnnoise.connect.mock.calls[0]).toHaveLength(1);
    });

    it("asks for no gate at all on the browser's own suppressor", async () => {
      advancedNoiseSuppressionSupportedMock.mockReturnValue(true);
      const getUserMedia = vi.fn(async () => fakeStream("mic"));
      Object.defineProperty(globalThis.navigator, "mediaDevices", {
        configurable: true,
        value: {
          getUserMedia,
          getDisplayMedia: async () => fakeCapture("screen", false),
        },
      });
      const { transport } = createTransport();
      const voice = createVoiceController(transport);
      await voice.join(CHANNEL, {
        processing: { ...defaultMicProcessing, noiseSuppression: "browser" },
      });
      expect(createVoiceGateMock).not.toHaveBeenCalled();
    });
  });

  it("falls back to the default mic when the saved device is gone, and stops asking for it", async () => {
    // The real failure: a saved `inputDeviceId` outlives the device. Unplug a
    // USB headset and the browser rejects `deviceId: { exact }` with
    // NotFoundError. Joining must still work on the default microphone.
    const notFound = Object.assign(new Error("Requested device not found"), {
      name: "NotFoundError",
    });
    const getUserMedia = vi.fn(async (constraints: MediaStreamConstraints) => {
      const audio = constraints.audio as MediaTrackConstraints;
      if (audio && audio.deviceId) {
        throw notFound;
      }
      return fakeStream("mic");
    });
    Object.defineProperty(globalThis.navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia,
        getSupportedConstraints: () => ({ restrictOwnAudio: true }),
        getDisplayMedia: async () => fakeCapture("screen", false),
      },
    });

    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL, { inputDeviceId: "dead-device-id" });

    // Asked for the dead device, then retried on the default and succeeded.
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(
      (getUserMedia.mock.calls[0][0].audio as MediaTrackConstraints).deviceId,
    ).toEqual({ exact: "dead-device-id" });
    expect(
      (getUserMedia.mock.calls[1][0].audio as MediaTrackConstraints).deviceId,
    ).toBeUndefined();
    expect(voice.getState().status).not.toBe("idle");
    expect(voice.getState().error).toBeFalsy();

    // And the dead id is forgotten, so the next capture does not probe it again.
    getUserMedia.mockClear();
    await voice.leave();
    await voice.join(CHANNEL);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(
      (getUserMedia.mock.calls[0][0].audio as MediaTrackConstraints).deviceId,
    ).toBeUndefined();
  });

  it("tries the default when the saved mic will not start, and says which mic it used", async () => {
    // The QG case of 1 Sep 2026: the device is there, permission is granted,
    // and the OS still refuses it (another app holds it). The person fixed it
    // by picking a different microphone; the join should do that itself.
    const unreadable = Object.assign(new Error("Could not start audio source"), {
      name: "NotReadableError",
    });
    const getUserMedia = vi.fn(async (constraints: MediaStreamConstraints) => {
      const audio = constraints.audio as MediaTrackConstraints;
      if (audio && audio.deviceId) {
        throw unreadable;
      }
      const stream = fakeStream("mic");
      Object.defineProperty(stream.getAudioTracks()[0]!, "label", {
        value: "MacBook Pro Microphone",
      });
      return stream;
    });
    Object.defineProperty(globalThis.navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia,
        enumerateDevices: async () => [],
        getSupportedConstraints: () => ({ restrictOwnAudio: true }),
        getDisplayMedia: async () => fakeCapture("screen", false),
      },
    });

    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL, { inputDeviceId: "busy-headset" });

    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(voice.getState().status).not.toBe("idle");
    expect(voice.getState().error).toBeNull();
    expect(voice.getState().micFallback?.label).toBe("MacBook Pro Microphone");
  });

  it("walks the other microphones when the default will not start either", async () => {
    const unreadable = Object.assign(new Error("Could not start audio source"), {
      name: "NotReadableError",
    });
    const getUserMedia = vi.fn(async (constraints: MediaStreamConstraints) => {
      const audio = constraints.audio as MediaTrackConstraints;
      const exact = (audio?.deviceId as { exact?: string } | undefined)?.exact;
      if (exact === "usb-interface") {
        return fakeStream("mic");
      }
      throw unreadable;
    });
    Object.defineProperty(globalThis.navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia,
        enumerateDevices: async () => [
          { kind: "audioinput", deviceId: "busy-headset", label: "Headset" },
          { kind: "audioinput", deviceId: "usb-interface", label: "USB Audio" },
          { kind: "audiooutput", deviceId: "speakers", label: "Speakers" },
        ],
        getSupportedConstraints: () => ({ restrictOwnAudio: true }),
        getDisplayMedia: async () => fakeCapture("screen", false),
      },
    });

    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL, { inputDeviceId: "busy-headset" });

    // Chosen, default, then the one other input: never the chosen one twice.
    const asked = getUserMedia.mock.calls.map(
      (call) =>
        ((call[0].audio as MediaTrackConstraints).deviceId as
          | { exact: string }
          | undefined)?.exact ?? "default",
    );
    expect(asked).toEqual(["busy-headset", "default", "usb-interface"]);
    expect(voice.getState().status).not.toBe("idle");
    expect(voice.getState().error).toBeNull();
    expect(voice.getState().micFallback).toBeTruthy();
  });

  /**
   * `voiceState.micFallback`'s whole lifecycle: reported 2026-09-14 as a
   * notice that stayed up long after the saved microphone (NVIDIA Broadcast)
   * came back, with no way to close it. `use-voice.ts`'s `setMicFallbackNotice`
   * / `clearMicFallbackNotice` / `tryRecoverPreferredMic` /
   * `dismissMicFallbackNotice` are the whole fix; these are the state
   * transitions, independent of `MicFallbackNotice`'s rendering.
   */
  describe("the fallback-microphone notice", () => {
    const BROADCAST_ID = "nvidia-broadcast";
    const FIFINE_ID = "fifine-id";
    const gone = Object.assign(new Error("Requested device not found"), {
      name: "NotFoundError",
    });

    /**
     * `getUserMedia` for the report's exact shape: a virtual device
     * (NVIDIA Broadcast) that is only sometimes there, falling back to a
     * physical one (fifine) when it is not. Real device ids on both tracks
     * (`getSettings().deviceId`), not just labels: `resolveMicFallback`
     * compares ids, and a test that never gives it any would not catch the
     * bug it exists for (2026-09-14 fix-round finding #2).
     *
     * `addEventListener`/`removeEventListener` are a real (if tiny)
     * `EventTarget`-shaped pair, list-backed, so `dispose()` can be proven
     * against it rather than against a no-op.
     */
    function mediaDevicesForBroadcastMic() {
      let broadcastAvailable = false;
      const deviceChangeHandlers: Array<() => void> = [];
      const getUserMedia = vi.fn(async (constraints: MediaStreamConstraints) => {
        const audio = constraints.audio as MediaTrackConstraints;
        const exact = (audio?.deviceId as { exact?: string } | undefined)
          ?.exact;
        if (exact === BROADCAST_ID) {
          if (!broadcastAvailable) {
            throw gone;
          }
          return fakeStream("NVIDIA Broadcast", BROADCAST_ID);
        }
        const stream = fakeStream("mic", FIFINE_ID);
        Object.defineProperty(stream.getAudioTracks()[0]!, "label", {
          value: "fifine Microphone",
        });
        return stream;
      });
      Object.defineProperty(globalThis.navigator, "mediaDevices", {
        configurable: true,
        value: {
          getUserMedia,
          enumerateDevices: async () =>
            broadcastAvailable
              ? [
                  {
                    kind: "audioinput",
                    deviceId: BROADCAST_ID,
                    label: "NVIDIA Broadcast",
                  },
                ]
              : [],
          addEventListener: (type: string, handler: () => void) => {
            if (type === "devicechange") {
              deviceChangeHandlers.push(handler);
            }
          },
          removeEventListener: (type: string, handler: () => void) => {
            if (type !== "devicechange") {
              return;
            }
            const index = deviceChangeHandlers.indexOf(handler);
            if (index !== -1) {
              deviceChangeHandlers.splice(index, 1);
            }
          },
          getSupportedConstraints: () => ({ restrictOwnAudio: true }),
          getDisplayMedia: async () => fakeCapture("screen", false),
        },
      });
      return {
        getUserMedia,
        setBroadcastAvailable: (next: boolean) => {
          broadcastAvailable = next;
        },
        fireDeviceChange: () => {
          for (const handler of deviceChangeHandlers) {
            handler();
          }
        },
        registeredDeviceChangeHandlers: deviceChangeHandlers,
      };
    }

    it("clears itself once the saved device is reachable again", async () => {
      const { setBroadcastAvailable, fireDeviceChange } =
        mediaDevicesForBroadcastMic();
      const { transport } = createTransport();
      const voice = createVoiceController(transport);

      await voice.join(CHANNEL, { inputDeviceId: BROADCAST_ID });
      expect(voice.getState().micFallback?.label).toBe("fifine Microphone");

      // NVIDIA Broadcast reopens. The OS tells every tab a device changed;
      // this is the one signal that the saved mic might be back.
      setBroadcastAvailable(true);
      fireDeviceChange();
      await settle();

      expect(voice.getState().micFallback).toBeNull();
    });

    it("does not adopt an unrelated device that merely appears", async () => {
      // A devicechange for something else entirely (a webcam's mic, a
      // different headset) must not be read as "the saved mic is back":
      // `tryRecoverPreferredMic` only ever asks for the exact device id the
      // fallback remembers.
      const { fireDeviceChange } = mediaDevicesForBroadcastMic();
      const { transport } = createTransport();
      const voice = createVoiceController(transport);

      await voice.join(CHANNEL, { inputDeviceId: BROADCAST_ID });
      expect(voice.getState().micFallback).toBeTruthy();

      fireDeviceChange();
      await settle();

      // Still there: `enumerateDevices` never listed the broadcast id.
      expect(voice.getState().micFallback?.label).toBe("fifine Microphone");
    });

    it("clears when the person picks a device by hand", async () => {
      const { transport } = createTransport();
      const voice = createVoiceController(transport);
      const getUserMedia = vi.fn(async (constraints: MediaStreamConstraints) => {
        const audio = constraints.audio as MediaTrackConstraints;
        const exact = (audio?.deviceId as { exact?: string } | undefined)
          ?.exact;
        if (exact === "busy-headset") {
          throw gone;
        }
        return fakeStream("mic");
      });
      Object.defineProperty(globalThis.navigator, "mediaDevices", {
        configurable: true,
        value: {
          getUserMedia,
          enumerateDevices: async () => [],
          getSupportedConstraints: () => ({ restrictOwnAudio: true }),
          getDisplayMedia: async () => fakeCapture("screen", false),
        },
      });

      await voice.join(CHANNEL, { inputDeviceId: "busy-headset" });
      expect(voice.getState().micFallback).toBeTruthy();

      // A device that just opens clean, asked for on purpose in Settings or
      // the call bar: nothing left to explain.
      await voice.setInputDevice("usb-interface");
      expect(voice.getState().micFallback).toBeNull();
    });

    it("stays closed through a reconnect's recapture of the same fallback", async () => {
      const { transport } = createTransport();
      const voice = createVoiceController(transport);
      // Always refused, so every attempt at BROADCAST_ID falls back to the
      // same default microphone with the same label.
      const getUserMedia = vi.fn(async (constraints: MediaStreamConstraints) => {
        const audio = constraints.audio as MediaTrackConstraints;
        const exact = (audio?.deviceId as { exact?: string } | undefined)
          ?.exact;
        if (exact === BROADCAST_ID) {
          throw gone;
        }
        const stream = fakeStream("mic");
        Object.defineProperty(stream.getAudioTracks()[0]!, "label", {
          value: "fifine Microphone",
        });
        return stream;
      });
      Object.defineProperty(globalThis.navigator, "mediaDevices", {
        configurable: true,
        value: {
          getUserMedia,
          enumerateDevices: async () => [],
          getSupportedConstraints: () => ({ restrictOwnAudio: true }),
          getDisplayMedia: async () => fakeCapture("screen", false),
        },
      });

      await voice.join(CHANNEL, { inputDeviceId: BROADCAST_ID });
      expect(voice.getState().micFallback).toBeTruthy();

      voice.dismissMicFallbackNotice();
      expect(voice.getState().micFallback).toBeNull();

      // A reconnect recaptures the mic on the same saved id. Same device
      // asked for, same device that answered: the person already closed
      // this exact notice, so it does not reopen.
      await voice.setInputDevice(BROADCAST_ID);
      expect(voice.getState().micFallback).toBeNull();

      // A new call is not "the rest of the call" any more: it can show the
      // notice again.
      await voice.leave();
      await voice.join(CHANNEL, { inputDeviceId: BROADCAST_ID });
      expect(voice.getState().micFallback?.label).toBe("fifine Microphone");
    });

    /**
     * Fix-round finding #2 (2026-09-14): a reconnect's mic recapture asks
     * for whatever `audioOptions.inputDeviceId` already is, which
     * `forgetInputDevice` blanks to "" the moment the fallback happens. So a
     * recapture that lands on the SAME substitute again opens with no
     * substitution this time (`onFallback` never fires) and used to read
     * that as "the preferred device came back" and clear the notice. The fix
     * compares the device that actually opened, by id, against the
     * preferred id — never the label, and never merely "nothing failed this
     * time".
     */
    it("does not read a reconnect's default as the preferred device answering, when it is really still the substitute", async () => {
      mediaDevicesForBroadcastMic();
      const { transport } = createTransport();
      const voice = createVoiceController(transport);

      await voice.join(CHANNEL, { inputDeviceId: BROADCAST_ID });
      expect(voice.getState().micFallback?.label).toBe("fifine Microphone");

      // A reconnect's recapture, mimicked the same way a device swap is:
      // whatever's already selected (here, "" — forgotten), asked for again.
      await voice.setMicProcessing({
        ...defaultMicProcessing,
        echoCancellation: false,
      });

      // Still fifine, by id: nothing about the preferred device changed.
      expect(voice.getState().micFallback?.label).toBe("fifine Microphone");
    });

    it("clears when a reconnect's default happens to be the preferred device itself", async () => {
      let defaultIsPreferredNow = false;
      const getUserMedia = vi.fn(async (constraints: MediaStreamConstraints) => {
        const audio = constraints.audio as MediaTrackConstraints;
        const exact = (audio?.deviceId as { exact?: string } | undefined)
          ?.exact;
        if (exact === BROADCAST_ID) {
          // Asking for it BY ID is still refused; only "give me the
          // default, whatever it is" can ever reach it in this test, which
          // is exactly the shape a forgotten preference takes.
          throw gone;
        }
        return defaultIsPreferredNow
          ? fakeStream("NVIDIA Broadcast", BROADCAST_ID)
          : fakeStream("fifine Microphone", FIFINE_ID);
      });
      Object.defineProperty(globalThis.navigator, "mediaDevices", {
        configurable: true,
        value: {
          getUserMedia,
          enumerateDevices: async () => [],
          getSupportedConstraints: () => ({ restrictOwnAudio: true }),
          getDisplayMedia: async () => fakeCapture("screen", false),
        },
      });

      const { transport } = createTransport();
      const voice = createVoiceController(transport);
      await voice.join(CHANNEL, { inputDeviceId: BROADCAST_ID });
      expect(voice.getState().micFallback).toBeTruthy();

      defaultIsPreferredNow = true;
      await voice.setMicProcessing({
        ...defaultMicProcessing,
        echoCancellation: false,
      });

      expect(voice.getState().micFallback).toBeNull();
    });

    /**
     * Fix-round finding #1 (second pass): an explicit pick of a DIFFERENT
     * microphone that itself falls back must be reported as its own fresh
     * occurrence, even when the ladder happens to land on the OLD preferred
     * device — comparing the opened id only against the standing
     * `activeMicFallback.preferredDeviceId`, with no regard for what THIS
     * attempt actually asked for, read that coincidence as "the preferred
     * device answered" and silently cleared the notice, as if the person's
     * new pick had worked instead of also failing.
     */
    it("does not read an explicit pick's own fallback onto the old preferred device as that device answering", async () => {
      const OTHER_ID = "other-headset";
      const getUserMedia = vi.fn(async (constraints: MediaStreamConstraints) => {
        const audio = constraints.audio as MediaTrackConstraints;
        const exact = (audio?.deviceId as { exact?: string } | undefined)
          ?.exact;
        if (exact === BROADCAST_ID || exact === OTHER_ID) {
          throw gone;
        }
        // The ladder's un-chosen default candidate, which this test rigs to
        // resolve to the OLD preferred device — the coincidence the bug
        // depended on.
        const stream = fakeStream("NVIDIA Broadcast", BROADCAST_ID);
        Object.defineProperty(stream.getAudioTracks()[0]!, "label", {
          value: "NVIDIA Broadcast",
        });
        return stream;
      });
      Object.defineProperty(globalThis.navigator, "mediaDevices", {
        configurable: true,
        value: {
          getUserMedia,
          enumerateDevices: async () => [],
          getSupportedConstraints: () => ({ restrictOwnAudio: true }),
          getDisplayMedia: async () => fakeCapture("screen", false),
        },
      });

      const { transport } = createTransport();
      const voice = createVoiceController(transport);
      await voice.join(CHANNEL, { inputDeviceId: BROADCAST_ID });
      expect(voice.getState().micFallback?.label).toBe("NVIDIA Broadcast");

      // The person explicitly picks a THIRD device. It also fails, and the
      // fallback ladder's next candidate (the plain default) happens to
      // resolve to the OLD preferred device this time.
      await voice.setInputDevice(OTHER_ID);

      // A fresh occurrence for the NEW pick, not a cleared notice: the
      // person's choice did not work, whatever it coincidentally opened
      // instead.
      expect(voice.getState().micFallback?.label).toBe("NVIDIA Broadcast");
    });

    /**
     * Fix-round finding #1: a `devicechange`-driven recovery can race a
     * device the user just selected. Two shapes, both covered:
     *  - recovery already parked on `listAudioDevices()` when the pick
     *    starts (the generation token, `micRecoveryGeneration`);
     *  - a pick already open, still awaiting `getUserMedia`, when
     *    `devicechange` fires (`manualMicPicksInFlight`, which the token
     *    alone cannot see).
     * Both are exercised here: `broadcastAttempts()` proves recovery never
     * even asks for the preferred device again once it should have backed
     * off, in either ordering.
     */
    it("a manual device pick always wins a race with automatic recovery, however the two are interleaved", async () => {
      let broadcastReachable = false;
      let releaseManualPick: (() => void) | null = null;
      const manualPickGate = new Promise<void>((resolve) => {
        releaseManualPick = resolve;
      });
      const deviceChangeHandlers: Array<() => void> = [];
      const getUserMedia = vi.fn(async (constraints: MediaStreamConstraints) => {
        const audio = constraints.audio as MediaTrackConstraints;
        const exact = (audio?.deviceId as { exact?: string } | undefined)
          ?.exact;
        if (exact === BROADCAST_ID) {
          if (!broadcastReachable) {
            throw gone;
          }
          return fakeStream("NVIDIA Broadcast", BROADCAST_ID);
        }
        if (exact === "manual-pick") {
          // The person's own choice: deliberately slow, so it is still open
          // while recovery gets its turn.
          await manualPickGate;
          return fakeStream("Manual pick", "manual-pick");
        }
        return fakeStream("fifine Microphone", FIFINE_ID);
      });
      Object.defineProperty(globalThis.navigator, "mediaDevices", {
        configurable: true,
        value: {
          getUserMedia,
          enumerateDevices: async () =>
            broadcastReachable
              ? [
                  {
                    kind: "audioinput",
                    deviceId: BROADCAST_ID,
                    label: "NVIDIA Broadcast",
                  },
                ]
              : [],
          addEventListener: (type: string, handler: () => void) => {
            if (type === "devicechange") {
              deviceChangeHandlers.push(handler);
            }
          },
          removeEventListener: () => {},
          getSupportedConstraints: () => ({ restrictOwnAudio: true }),
          getDisplayMedia: async () => fakeCapture("screen", false),
        },
      });

      function broadcastAttempts(): number {
        return getUserMedia.mock.calls.filter(
          (call) =>
            ((call[0].audio as MediaTrackConstraints).deviceId as
              | { exact?: string }
              | undefined)?.exact === BROADCAST_ID,
        ).length;
      }

      const { transport } = createTransport();
      const voice = createVoiceController(transport);
      await voice.join(CHANNEL, { inputDeviceId: BROADCAST_ID });
      expect(voice.getState().micFallback).toBeTruthy();
      expect(broadcastAttempts()).toBe(1); // the join's own failed attempt

      // The preferred device becomes reachable, but the person has ALREADY
      // started picking their own — slow, gated, still open.
      broadcastReachable = true;
      const manualPick = voice.setInputDevice("manual-pick");

      // While that is in flight, the OS says a device changed. Recovery
      // wakes up, would find BROADCAST_ID reachable, and would happily
      // reopen it if nothing stopped it.
      for (const handler of deviceChangeHandlers) {
        handler();
      }
      await settle();

      // Recovery backed off without ever asking for BROADCAST_ID again —
      // `manualMicPicksInFlight` refused it before `listAudioDevices` even
      // ran.
      expect(broadcastAttempts()).toBe(1);

      // Let the manual pick finish, and let a SECOND `devicechange` land
      // after it — this time recovery is free to run, but the person's
      // choice is what it would be asking to swap away from.
      releaseManualPick!();
      await manualPick;
      expect(voice.getState().micFallback).toBeNull();

      for (const handler of deviceChangeHandlers) {
        handler();
      }
      await settle();

      // Still never asked for BROADCAST_ID again: there is no fallback
      // active any more (the manual pick cleared it), so recovery has
      // nothing to recover towards.
      expect(broadcastAttempts()).toBe(1);

      // And the device actually in use is still the manual pick, not
      // BROADCAST_ID: asking for it again is a no-op (same id already
      // selected), which only holds if recovery never swapped it out.
      getUserMedia.mockClear();
      await voice.setInputDevice("manual-pick");
      expect(getUserMedia).not.toHaveBeenCalled();
    });

    /**
     * Fix-round finding #3: the `devicechange` listener behind recovery had
     * no teardown, so a controller `App`'s `useMemo` ever replaced would go
     * on firing `tryRecoverPreferredMic` against a `pipeline` it can never
     * touch again — a leak for the lifetime of the page. `dispose()` is the
     * fix; this proves it actually removes the listener it registered, and
     * only that one.
     */
    it("dispose() removes the devicechange listener a replaced controller left behind", async () => {
      const { getUserMedia, fireDeviceChange, registeredDeviceChangeHandlers } =
        mediaDevicesForBroadcastMic();
      const { transport } = createTransport();
      const voice = createVoiceController(transport);

      await voice.join(CHANNEL, { inputDeviceId: BROADCAST_ID });
      expect(registeredDeviceChangeHandlers).toHaveLength(1);

      // The app tears this controller down (its cleanup effect calling
      // `dispose()`) the same moment a new one would take over.
      voice.dispose();
      expect(registeredDeviceChangeHandlers).toHaveLength(0);

      // Idempotent: a second call is a no-op, not a double-remove or a throw.
      expect(() => voice.dispose()).not.toThrow();

      // Whatever the OS fires next reaches nobody: this controller's own
      // recovery never runs again.
      getUserMedia.mockClear();
      fireDeviceChange();
      await settle();
      expect(getUserMedia).not.toHaveBeenCalled();
    });

    /**
     * Fix-round finding #3 (second pass): React StrictMode replays an
     * effect's cleanup and setup once more on every mount. `App`'s cleanup
     * effect calls `voice.attachDeviceWatcher()` from its own setup phase
     * and `voice.dispose()` from its cleanup — this reproduces exactly that
     * sequence (constructor attach, effect setup, forced cleanup, forced
     * re-setup) and checks the listener count after each step, so a future
     * change that makes either call non-idempotent, or drops the setup
     * call and leaves only the cleanup, fails here rather than as "recovery
     * quietly stopped working" three weeks later.
     */
    it("mount, StrictMode's forced cleanup, and its re-mount leave exactly one devicechange listener", () => {
      const { registeredDeviceChangeHandlers } = mediaDevicesForBroadcastMic();
      const { transport } = createTransport();
      const voice = createVoiceController(transport);

      // The constructor already attached one.
      expect(registeredDeviceChangeHandlers).toHaveLength(1);

      // The cleanup effect's own setup phase: a no-op, one already attached.
      voice.attachDeviceWatcher();
      expect(registeredDeviceChangeHandlers).toHaveLength(1);

      // StrictMode's forced cleanup.
      voice.dispose();
      expect(registeredDeviceChangeHandlers).toHaveLength(0);

      // StrictMode's forced re-mount: the setup phase runs again.
      voice.attachDeviceWatcher();
      expect(registeredDeviceChangeHandlers).toHaveLength(1);

      // Calling either again, in either order, still leaves exactly one.
      voice.attachDeviceWatcher();
      expect(registeredDeviceChangeHandlers).toHaveLength(1);
    });
  });

  it("names the fix when no microphone will start, and marks the error as a mic error", async () => {
    const unreadable = Object.assign(new Error("Could not start audio source"), {
      name: "NotReadableError",
    });
    const getUserMedia = vi.fn(async () => {
      throw unreadable;
    });
    Object.defineProperty(globalThis.navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia,
        enumerateDevices: async () => [
          { kind: "audioinput", deviceId: "a", label: "A" },
          { kind: "audioinput", deviceId: "b", label: "B" },
        ],
        getSupportedConstraints: () => ({ restrictOwnAudio: true }),
        getDisplayMedia: async () => fakeCapture("screen", false),
      },
    });

    const { transport, sent } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL);

    // Listen-only: the join still goes out, muted, and the reason rides in
    // the notice rather than an error that ends the attempt.
    expect(voice.getState().status).toBe("joining");
    expect(voice.getState().error).toBeNull();
    expect(voice.getState().isMuted).toBe(true);
    expect(sent.some((m) => m.type === "join-voice-room")).toBe(true);
    // Not the browser's "Could not start audio source": the fix, in our words.
    expect(voice.getState().notice).toMatch(/microphone/i);
    expect(voice.getState().notice).not.toMatch(/audio source/);
  });

  it("does not retry after a permission refusal", async () => {
    const refused = Object.assign(new Error("Permission denied"), {
      name: "NotAllowedError",
    });
    const getUserMedia = vi.fn(async () => {
      throw refused;
    });
    Object.defineProperty(globalThis.navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia,
        enumerateDevices: async () => [
          { kind: "audioinput", deviceId: "a", label: "A" },
        ],
        getSupportedConstraints: () => ({ restrictOwnAudio: true }),
        getDisplayMedia: async () => fakeCapture("screen", false),
      },
    });

    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL, { inputDeviceId: "a" });
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    // Refused is still a join, just a silent one.
    expect(voice.getState().status).toBe("joining");
    expect(voice.getState().isMuted).toBe(true);
    expect(voice.getState().notice).toMatch(/microphone/i);
  });

  it("joins listen-only when the machine has no microphone at all, and the unmute asks again", async () => {
    // 2026-09-05: a streamer's watch party lost people on phones that had not
    // granted the mic and laptops without one. Nobody there needed to talk.
    const missing = Object.assign(new Error("Requested device not found"), {
      name: "NotFoundError",
    });
    Object.defineProperty(globalThis.navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async () => {
          throw missing;
        },
        enumerateDevices: async () => [],
        getSupportedConstraints: () => ({ restrictOwnAudio: true }),
        getDisplayMedia: async () => fakeCapture("screen", false),
      },
    });

    const { transport, sent } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL);
    expect(sent.filter((m) => m.type === "join-voice-room")).toHaveLength(1);

    voice.handleSignaling(welcome("mesh"));
    await settle();
    expect(voice.getState().status).toBe("connected");
    expect(voice.getState().error).toBeNull();
    expect(voice.getState().isMuted).toBe(true);
    expect(voice.getState().isTransmitting).toBe(false);
    expect(voice.getState().notice).toMatch(/microphone/i);

    // Still no microphone on the machine: an unmute asks again (see
    // use-voice-listen-only-unmute.test.ts), the join says why it still
    // cannot, and the seat lands listen-only again rather than crashing.
    voice.toggleMute();
    await settle();
    voice.handleSignaling(welcome("mesh"));
    await settle();
    expect(voice.getState().isMuted).toBe(true);
    expect(voice.getState().error).toBeNull();
    expect(voice.getState().notice).toMatch(/microphone/i);
  });

  it("audio self-repair: a listen-only call offers to fix the mic, and the tap tries the microphone again", async () => {
    const { setAudioSelfHealForTests } = await import("@/lib/audio-self-heal-flag");
    const missing = Object.assign(new Error("Requested device not found"), {
      name: "NotFoundError",
    });
    const getUserMedia = vi.fn(async () => {
      throw missing;
    });
    Object.defineProperty(globalThis.navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia,
        enumerateDevices: async () => [],
        getSupportedConstraints: () => ({ restrictOwnAudio: true }),
        getDisplayMedia: async () => fakeCapture("screen", false),
      },
    });
    setAudioSelfHealForTests(true);
    try {
      const { transport, sent } = createTransport();
      const voice = createVoiceController(transport);
      await voice.join(CHANNEL);
      voice.handleSignaling(welcome("mesh"));
      await settle();
      emitStatsTick();
      await settle();
      expect(voice.getState().audioHealthPrompt).toBe("micUnavailable");

      const callsBefore = getUserMedia.mock.calls.length;
      await voice.repairAudio();
      // The repair is the join path's own way of adding a microphone: leave
      // and come back, asking the browser again.
      expect(getUserMedia.mock.calls.length).toBeGreaterThan(callsBefore);
      expect(sent.filter((m) => m.type === "join-voice-room").length).toBe(2);
      expect(voice.getState().audioHealthPrompt).toBeNull();
      voice.leave();
    } finally {
      setAudioSelfHealForTests(false);
    }
  });

  it("audio self-repair: with the flag off, a listen-only call shows no card", async () => {
    Object.defineProperty(globalThis.navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async () => {
          throw Object.assign(new Error("Requested device not found"), { name: "NotFoundError" });
        },
        enumerateDevices: async () => [],
        getSupportedConstraints: () => ({ restrictOwnAudio: true }),
        getDisplayMedia: async () => fakeCapture("screen", false),
      },
    });
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL);
    voice.handleSignaling(welcome("mesh"));
    await settle();
    emitStatsTick();
    await settle();
    expect(voice.getState().status).toBe("connected");
    expect(voice.getState().audioHealthPrompt).toBeNull();
    voice.leave();
  });

  it("plays join when someone else enters the lobby, leave when they go", async () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL);
    voice.handleSignaling(welcome("mesh"));
    await settle();
    playCueMock.mockClear();

    const other = {
      peerId: "00000000-0000-4000-8000-0000000000dd",
      userId: "00000000-0000-4000-8000-0000000000ee",
      displayName: "Ana",
      avatarUrl: null,
      sharingScreen: false,
      muted: false,
      deafened: false,
      serverMuted: false,
    };
    voice.handleSignaling({ type: "peer-joined", peer: other } as never);
    expect(playCueMock).toHaveBeenCalledWith("voiceJoin");
    playCueMock.mockClear();
    voice.handleSignaling({
      type: "peer-left",
      peerId: other.peerId,
    } as never);
    expect(playCueMock).toHaveBeenCalledWith("voiceLeave");
  });

  it("renames a peer in place, with no join cue and no new connection", async () => {
    // The bug this pins: a nickname or a profile rename reached every surface
    // except the call, because the label is copied onto the peer at join.
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL);
    // The mesh only exists once the room has welcomed us, and the mesh is
    // what holds a tile's label.
    voice.handleSignaling(welcome("mesh"));
    await settle();
    const other = {
      peerId: "peer-2",
      userId: "22222222-2222-4222-8222-222222222222",
      displayName: "Rafael Cammarano",
      avatarUrl: null,
      sharingScreen: false,
      muted: false,
      deafened: false,
      serverMuted: false,
    };
    voice.handleSignaling({ type: "peer-joined", peer: other } as never);
    playCueMock.mockClear();

    voice.handleSignaling({
      type: "peer-updated",
      peer: { ...other, displayName: "Qriox", avatarUrl: "https://x.test/a.png" },
    } as never);

    // The mesh holds the label for the tile, so that is where the rename
    // has to land (`remotePeers` itself is the manager's own state, stubbed
    // out here).
    const manager = managers.at(-1)!;
    expect(manager.identities).toContainEqual([
      "peer-2",
      expect.objectContaining({
        displayName: "Qriox",
        avatarUrl: "https://x.test/a.png",
      }),
    ]);
    // Nobody walked in, so nobody hears anybody walk in.
    expect(playCueMock).not.toHaveBeenCalledWith("voiceJoin");
  });

  it("plays leave when you hang up", async () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL);
    voice.handleSignaling(welcome("mesh"));
    await settle();
    playCueMock.mockClear();
    voice.leave();
    expect(playCueMock).toHaveBeenCalledWith("voiceLeave");
  });

  it("plays leave then join immediately when you switch rooms", async () => {
    const other = "00000000-0000-4000-8000-0000000000ee";
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL);
    voice.handleSignaling(welcome("mesh"));
    await settle();
    playCueMock.mockClear();
    const switching = voice.join(other);
    expect(playCueMock.mock.calls.map((call) => call[0])).toEqual([
      "voiceLeave",
      "voiceJoin",
    ]);
    await switching;
  });

  it("keeps mute and the connected bar when you switch rooms", async () => {
    const other = "00000000-0000-4000-8000-0000000000ee";
    const { transport, sent } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL);
    voice.handleSignaling(welcome("mesh"));
    await settle();
    voice.setMuted(true);
    voice.handleSignaling({
      type: "voice-roster",
      voiceChannelId: CHANNEL,
      participants: [welcome("mesh").self],
    });

    const switching = voice.join(other, { startMuted: false });
    expect(voice.getState().isMuted).toBe(true);
    expect(voice.getState().status).toBe("connected");
    expect(
      voice.getState().occupancy[other]?.some(
        (person) => person.userId === welcome("mesh").self.userId,
      ),
    ).toBe(true);
    expect(voice.getState().occupancy[CHANNEL]).toBeUndefined();
    await switching;

    voice.handleSignaling(welcome("mesh", [], other));
    await settle();
    expect(voice.getState().isMuted).toBe(true);
    expect(voice.getState().status).toBe("connected");
    expect(
      sent.some((m) => m.type === "set-voice-state" && m.muted === true),
    ).toBe(true);
    expect(voice.getState().self?.muted).toBe(true);
    voice.handleSignaling({
      type: "voice-roster",
      voiceChannelId: other,
      participants: [
        {
          ...welcome("mesh", [], other).self,
          muted: false,
          deafened: false,
        },
      ],
    });
    expect(voice.getState().isMuted).toBe(true);
    expect(voice.getState().self?.muted).toBe(true);
    expect(
      voice.getState().occupancy[other]?.every((person) => person.muted),
    ).toBe(true);
  });

  it("keeps mute on the SFU send path after a self-move, even when welcome says unmuted", async () => {
    const other = "00000000-0000-4000-8000-0000000000ee";
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    voice.setSessionProvider(async () => sfuSession(), "livekit");
    await voice.join(CHANNEL);
    voice.handleSignaling(welcome("livekit"));
    await settle();
    voice.setMuted(true);
    sfuMuteCalls.length = 0;
    sfuMicPublishes.length = 0;

    await voice.join(other, { startMuted: false });
    expect(voice.getState().isMuted).toBe(true);

    voice.handleSignaling(welcome("livekit", [], other));
    await settle();

    expect(voice.getState().isMuted).toBe(true);
    expect(voice.getState().self?.muted).toBe(true);
    for (const stream of sfuMicPublishes) {
      for (const track of stream.getAudioTracks()) {
        expect(track.enabled).toBe(false);
      }
    }
    expect(sfuMuteCalls).not.toContain(false);
    expect(sfuMuteCalls.some((muted) => muted === true)).toBe(true);
  });

  it("lets you unmute after a muted room switch", async () => {
    const other = "00000000-0000-4000-8000-0000000000ee";
    const voice = createVoiceController(createTransport().transport);
    await voice.join(CHANNEL);
    voice.handleSignaling(welcome("mesh"));
    await settle();
    voice.setMuted(true);
    await voice.join(other, { startMuted: false });
    voice.handleSignaling(welcome("mesh", [], other));
    await settle();
    voice.setMuted(false);
    expect(voice.getState().isMuted).toBe(false);
    voice.handleSignaling({
      type: "voice-roster",
      voiceChannelId: other,
      participants: [
        {
          ...welcome("mesh", [], other).self,
          muted: false,
          deafened: false,
        },
      ],
    });
    expect(voice.getState().isMuted).toBe(false);
  });

  it("keeps deafen across a room switch", async () => {
    const other = "00000000-0000-4000-8000-0000000000ee";
    const voice = createVoiceController(createTransport().transport);
    await voice.join(CHANNEL);
    voice.handleSignaling(welcome("mesh"));
    await settle();
    voice.toggleDeafen();
    expect(voice.getState().isDeafened).toBe(true);
    expect(voice.getState().isMuted).toBe(true);
    await voice.join(other, { startMuted: false });
    expect(voice.getState().isDeafened).toBe(true);
    expect(voice.getState().isMuted).toBe(true);
    expect(voice.getState().status).toBe("connected");
  });

  it("rolls occupancy back when replaceOccupancy is given the snapshot", async () => {
    const voice = createVoiceController(createTransport().transport);
    const person = welcome("mesh").self;
    voice.replaceOccupancy({ [CHANNEL]: [person] });
    const snapshot = voice.getState().occupancy;
    voice.replaceOccupancy({
      "00000000-0000-4000-8000-0000000000ee": [person],
    });
    expect(voice.getState().occupancy[CHANNEL]).toBeUndefined();
    voice.replaceOccupancy(snapshot);
    expect(voice.getState().occupancy[CHANNEL]).toEqual([person]);
  });
});

describe("voice session resume", () => {
  beforeEach(() => {
    installBrowserStubs();
    managers.length = 0;
    stoppedTracks.length = 0;
    playCueMock.mockReset();
    beaconVoiceLeaveMock.mockReset();
  });

  const OTHER = "00000000-0000-4000-8000-0000000000dd";
  const TOKEN = "resume-token-1";

  function resumedWelcome(
    extra?: Partial<{ transport: "mesh" | "livekit"; peerId: string }>,
  ): Extract<VoiceSignalingMessage, { type: "welcome" }> {
    const peerId = extra?.peerId ?? PEER;
    return {
      ...welcome(extra?.transport ?? "mesh"),
      peerId,
      self: {
        peerId,
        userId: "00000000-0000-4000-8000-0000000000cc",
        displayName: "Me",
        avatarUrl: null,
        sharingScreen: false,
        muted: false,
        deafened: false,
        serverMuted: false,
      },
      resumed: true,
      resumeToken: TOKEN,
    };
  }

  async function connected(): Promise<{
    voice: ReturnType<typeof createVoiceController>;
    sent: { type: string; [key: string]: unknown }[];
    transport: ReturnType<typeof createTransport>["transport"];
  }> {
    const { transport, sent } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL);
    voice.handleSignaling({
      ...welcome("mesh", [{ peerId: OTHER }]),
      resumeToken: TOKEN,
    });
    await settle();
    return { voice, sent, transport };
  }

  it("holds the mesh across a disconnect and accepts a resumed welcome while connected", async () => {
    const { voice, sent } = await connected();
    expect(managers).toHaveLength(1);
    expect(managers[0]?.disposed).toBe(false);

    sent.length = 0;
    voice.notifyDisconnected();
    expect(voice.getState().status).toBe("connected");
    expect(managers[0]?.disposed).toBe(false);

    voice.handleSignaling(resumedWelcome());
    await settle();

    expect(sent.map((m) => m.type)).not.toContain("leave-voice-room");
    expect(managers).toHaveLength(1);
    expect(managers[0]?.disposed).toBe(false);
    expect(voice.getState().status).toBe("connected");
    expect(voice.getState().peerId).toBe(PEER);
  });

  it("refreshes occupancy from a resumed welcome, not just remotePeers", async () => {
    const { voice } = await connected();
    // The join path's own occupancy (a real client learns this from the
    // `voice-roster` that follows `welcome`, not from `welcome` itself).
    voice.handleSignaling({
      type: "voice-roster",
      voiceChannelId: CHANNEL,
      participants: [
        {
          peerId: PEER,
          userId: "00000000-0000-4000-8000-0000000000cc",
          displayName: "Me",
          avatarUrl: null,
          sharingScreen: false,
          muted: false,
          deafened: false,
          serverMuted: false,
        },
        {
          peerId: OTHER,
          userId: "00000000-0000-4000-8000-0000000000ee",
          displayName: "Other",
          avatarUrl: null,
          sharingScreen: false,
          muted: false,
          deafened: false,
          serverMuted: false,
        },
      ],
    });
    expect(
      voice.getState().occupancy[CHANNEL]?.map((p) => p.peerId).sort(),
    ).toEqual([OTHER, PEER].sort());

    voice.notifyDisconnected();
    // A third peer joins the room while this client has no socket to hear a
    // delta on. The mesh-resume `welcome` is the only frame carrying that
    // fact back: the server built `peers` fresh from the room as it is now.
    const THIRD = "00000000-0000-4000-8000-0000000000f3";
    voice.handleSignaling({
      ...welcome("mesh", [{ peerId: OTHER }, { peerId: THIRD }]),
      peerId: PEER,
      resumed: true,
      resumeToken: TOKEN,
    });
    await settle();

    // `remotePeers` (the stage) recovers either way, via `attachMeshPeers`.
    // The point of this test is that occupancy (the sidebar, the member
    // list) recovers with it, rather than staying frozen at [OTHER, PEER]
    // for the rest of the call because no later `voice-roster-delta` ever
    // repairs a gap it has no way to know exists.
    expect(
      voice.getState().occupancy[CHANNEL]?.map((p) => p.peerId).sort(),
    ).toEqual([OTHER, PEER, THIRD].sort());
  });

  it("sends resumePeerId on reconnect before any other voice frame", async () => {
    const { voice, sent } = await connected();
    voice.notifyDisconnected();
    sent.length = 0;
    await voice.notifyReconnected();

    expect(sent[0]).toMatchObject({
      type: "join-voice-room",
      voiceChannelId: CHANNEL,
      resume: true,
      resumePeerId: PEER,
      resumeToken: TOKEN,
    });
  });

  it("does not wipe known peers when a roster arrives while holding", async () => {
    const { voice } = await connected();
    playCueMock.mockClear();
    voice.notifyDisconnected();
    voice.handleSignaling({
      type: "voice-roster",
      voiceChannelId: CHANNEL,
      participants: [],
    });
    voice.handleSignaling({
      type: "peer-joined",
      peer: {
        peerId: OTHER,
        userId: "00000000-0000-4000-8000-0000000000ee",
        displayName: "Other",
        avatarUrl: null,
        sharingScreen: false,
        muted: false,
        deafened: false,
        serverMuted: false,
      },
    });
    expect(playCueMock).not.toHaveBeenCalled();
    expect(managers[0]?.peerIds).toEqual([OTHER]);
  });

  it("does not play join twice for a duplicate peer-joined", async () => {
    const { voice } = await connected();
    playCueMock.mockClear();
    voice.handleSignaling({
      type: "peer-joined",
      peer: {
        peerId: OTHER,
        userId: "00000000-0000-4000-8000-0000000000ee",
        displayName: "Other",
        avatarUrl: null,
        sharingScreen: false,
        muted: false,
        deafened: false,
        serverMuted: false,
      },
    });
    expect(playCueMock).not.toHaveBeenCalled();
    expect(managers[0]?.peerIds).toEqual([OTHER]);
  });

  it("rebuilds when welcome assigns a new peer id", async () => {
    const { voice } = await connected();
    const first = managers[0]!;
    voice.notifyDisconnected();
    const newId = "00000000-0000-4000-8000-0000000000ff";
    voice.handleSignaling({
      ...welcome("mesh"),
      peerId: newId,
      self: {
        peerId: newId,
        userId: "00000000-0000-4000-8000-0000000000cc",
        displayName: "Me",
        avatarUrl: null,
        sharingScreen: false,
        muted: false,
        deafened: false,
        serverMuted: false,
      },
    });
    await settle();
    expect(first.disposed).toBe(true);
    expect(managers).toHaveLength(2);
    expect(voice.getState().peerId).toBe(newId);
  });

  it("rebuilds when the resumed welcome names a different transport", async () => {
    const { voice } = await connected();
    const first = managers[0]!;
    voice.setSessionProvider(async () => sfuSession());
    voice.notifyDisconnected();
    voice.handleSignaling(resumedWelcome({ transport: "livekit" }));
    await settle();
    expect(first.disposed).toBe(true);
    expect(voice.getState().usingSfu).toBe(true);
  });

  it("drops a failed ghost PC after resume when the roster no longer lists them", async () => {
    const { voice } = await connected();
    const mesh = managers[0]!;
    expect(mesh.peerIds).toEqual([OTHER]);

    voice.notifyDisconnected();
    voice.handleSignaling(resumedWelcome());
    await settle();
    expect(mesh.disposed).toBe(false);
    expect(mesh.peerIds).toEqual([OTHER]);

    mesh.emitState?.([
      {
        peerId: OTHER,
        connectionState: "failed",
        stream: null,
        screenStream: null,
        cameraStream: null,
        screenAudioStream: null,
      },
    ]);
    // Still in the allowlist until an authoritative roster arrives: they may
    // be reconstructing inside the orphan window.
    expect(mesh.removedPeerIds).toEqual([]);

    voice.handleSignaling({
      type: "voice-roster",
      voiceChannelId: CHANNEL,
      participants: [],
    });
    expect(mesh.removedPeerIds).toEqual([OTHER]);
    expect(mesh.peerIds).toEqual([]);
  });

  it("hangs up held media when auth is gone for good", async () => {
    const { voice } = await connected();
    voice.notifyDisconnected();
    expect(managers[0]?.disposed).toBe(false);
    voice.notifyAuthLost();
    expect(voice.getState().status).toBe("idle");
    expect(managers[0]?.disposed).toBe(true);
  });

  it("sends leave-voice-room on pagehide so a closed tab is not an orphan", async () => {
    const { sent } = await connected();
    sent.length = 0;
    beaconVoiceLeaveMock.mockClear();
    (globalThis as unknown as { window: { dispatchEvent: (e: { type: string }) => void } }).window.dispatchEvent(
      { type: "pagehide" },
    );
    expect(sent).toContainEqual({
      type: "leave-voice-room",
      resumePeerId: PEER,
      resumeToken: TOKEN,
    });
    expect(beaconVoiceLeaveMock).toHaveBeenCalledWith({
      resumePeerId: PEER,
      resumeToken: TOKEN,
    });
  });

  it("connects mesh peers that arrived during the outage", async () => {
    const arrived = "00000000-0000-4000-8000-0000000000ee";
    const { voice } = await connected();
    expect(managers[0]?.peerIds).toEqual([OTHER]);

    voice.notifyDisconnected();
    voice.handleSignaling({
      ...resumedWelcome(),
      peers: [
        {
          peerId: OTHER,
          userId: "00000000-0000-4000-8000-0000000000dd",
          displayName: "Other",
          avatarUrl: null,
          sharingScreen: false,
          muted: false,
          deafened: false,
          serverMuted: false,
        },
        {
          peerId: arrived,
          userId: "00000000-0000-4000-8000-0000000000ee",
          displayName: "Arrived",
          avatarUrl: null,
          sharingScreen: false,
          muted: false,
          deafened: false,
          serverMuted: false,
        },
      ],
    });
    await settle();

    expect(managers).toHaveLength(1);
    expect(managers[0]?.disposed).toBe(false);
    expect(managers[0]?.peerIds).toEqual([OTHER, arrived]);
  });

  it("tears down held media when the room is full", async () => {
    const { voice, sent } = await connected();
    voice.notifyDisconnected();
    sent.length = 0;
    voice.handleSignaling({
      type: "voice-room-full",
      voiceChannelId: CHANNEL,
      limit: 8,
    });
    expect(managers[0]?.disposed).toBe(true);
    expect(voice.getState().status).toBe("idle");
    expect(sent[0]).toMatchObject({
      type: "leave-voice-room",
      resumePeerId: PEER,
      resumeToken: TOKEN,
    });
  });

  it("cold-rejoins after the grace window instead of hanging up", async () => {
    const { voice, sent, transport } = await connected();
    transport.isConnected = () => false;
    vi.useFakeTimers();
    try {
      voice.notifyDisconnected();
      expect(voice.getState().status).toBe("connected");
      await vi.advanceTimersByTimeAsync(90_000);
      expect(voice.getState().status).toBe("joining");
      expect(voice.getState().voiceChannelId).toBe(CHANNEL);
      expect(managers[0]?.disposed).toBe(true);
      sent.length = 0;
      await voice.notifyReconnected();
      expect(sent[0]).toMatchObject({
        type: "join-voice-room",
        voiceChannelId: CHANNEL,
        resume: true,
      });
      expect(sent[0]).not.toHaveProperty("resumePeerId");
    } finally {
      vi.useRealTimers();
    }
  });

  it("cold-joins when the grace window ends on a live socket", async () => {
    const { voice, sent } = await connected();
    vi.useFakeTimers();
    try {
      voice.notifyDisconnected();
      sent.length = 0;
      await voice.notifyReconnected();
      expect(sent[0]).toMatchObject({
        type: "join-voice-room",
        resumePeerId: PEER,
        resumeToken: TOKEN,
      });
      sent.length = 0;
      await vi.advanceTimersByTimeAsync(90_000);
      expect(voice.getState().status).toBe("joining");
      expect(managers[0]?.disposed).toBe(true);
      expect(sent[0]).toMatchObject({
        type: "join-voice-room",
        voiceChannelId: CHANNEL,
        resume: true,
      });
      expect(sent[0]).not.toHaveProperty("resumePeerId");
    } finally {
      vi.useRealTimers();
    }
  });

  it("beacons leave when hanging up while the socket is down", async () => {
    const { voice, transport } = await connected();
    transport.isConnected = () => false;
    beaconVoiceLeaveMock.mockClear();
    voice.leave();
    expect(beaconVoiceLeaveMock).toHaveBeenCalledWith({
      resumePeerId: PEER,
      resumeToken: TOKEN,
    });
  });

  it("does not beacon leave when the socket can carry leave-voice-room", async () => {
    const { voice } = await connected();
    beaconVoiceLeaveMock.mockClear();
    voice.leave();
    expect(beaconVoiceLeaveMock).not.toHaveBeenCalled();
  });

  it("hangs up on voice-join-refused", async () => {
    const { voice } = await connected();
    voice.handleSignaling({
      type: "voice-join-refused",
      voiceChannelId: CHANNEL,
    });
    expect(voice.getState().status).toBe("idle");
    expect(managers[0]?.disposed).toBe(true);
  });
});

/**
 * `Permission.SPEAK`, as the client honours it.
 *
 * On the SFU the server has already refused the publish grant, so most of
 * this is the UI agreeing with a fact. In a mesh room the media never touches
 * the server and this IS the enforcement (see docs/voice-backends.md, "Speak
 * permission"), which is why every path that could open the mic is pinned
 * here: the toggle, push-to-talk, a device swap, and the SFU publish.
 */
describe("speak permission", () => {
  beforeEach(() => {
    installBrowserStubs();
    managers.length = 0;
    stoppedTracks.length = 0;
    sfuScreenPublishes.length = 0;
    sfuMicPublishes.length = 0;
    sfuMuteCalls.length = 0;
    vi.mocked(connectLiveKit).mockClear();
  });

  function listenerWelcome(transport?: "mesh" | "livekit") {
    const message = welcome(transport);
    return { ...message, canSpeak: false, self: { ...message.self, canSpeak: false } };
  }

  it("joins a mesh room muted, with the mic locked shut", async () => {
    const { transport, sent } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL);
    voice.handleSignaling(listenerWelcome("mesh"));
    await settle();

    const state = voice.getState();
    expect(state.status).toBe("connected");
    expect(state.canSpeak).toBe(false);
    expect(state.isMuted).toBe(true);
    expect(state.isTransmitting).toBe(false);
    expect(state.notice).toContain("do not have permission to speak");

    // The unmute is a no-op, not a toggle.
    voice.toggleMute();
    expect(voice.getState().isMuted).toBe(true);
    expect(voice.getState().isTransmitting).toBe(false);
    voice.setMuted(false);
    expect(voice.getState().isMuted).toBe(true);

    // Push-to-talk cannot open it either.
    voice.setInputMode("push-to-talk");
    voice.setPushToTalkActive(true);
    expect(voice.getState().isTransmitting).toBe(false);
    voice.setPushToTalkActive(false);

    // The roster is told we are muted, never unmuted.
    const declared = sent.filter((m) => m.type === "set-voice-state");
    expect(declared.every((m) => m.muted === true)).toBe(true);
  });

  it("refuses to share a screen or open a camera", async () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL);
    voice.handleSignaling(listenerWelcome("mesh"));
    await settle();

    await voice.startScreenShare();
    expect(displayMediaCalls).toHaveLength(0);
    expect(voice.getState().isSharingScreen).toBe(false);
    await voice.toggleCamera();
    expect(voice.getState().isCameraOn).toBe(false);
    expect(voice.getState().notice).toContain(
      "No camera or screen share in this channel",
    );
  });

  it("treats a missing canStream as canSpeak", async () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL);
    voice.handleSignaling(welcome("mesh"));
    await settle();
    expect(voice.getState().canSpeak).toBe(true);
    expect(voice.getState().canStream).toBe(true);

    voice.handleSignaling({
      type: "voice-speak-changed",
      voiceChannelId: CHANNEL,
      canSpeak: false,
    });
    await settle();
    expect(voice.getState().canSpeak).toBe(false);
    expect(voice.getState().canStream).toBe(false);
  });

  it("keeps the mic when Stream is denied and refuses camera or share", async () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL);
    voice.handleSignaling({
      ...welcome("mesh"),
      canSpeak: true,
      canStream: false,
    });
    await settle();

    expect(voice.getState().canSpeak).toBe(true);
    expect(voice.getState().canStream).toBe(false);
    expect(voice.getState().notice).toContain(
      "No camera or screen share in this channel",
    );

    voice.setMuted(false);
    expect(voice.getState().isMuted).toBe(false);
    // The microphone is still this person's to open. Voice activity is the
    // default input mode and its gate only opens on sound, so push-to-talk is
    // what shows the Stream refusal did not reach the mic.
    voice.setInputMode("push-to-talk");
    voice.setPushToTalkActive(true);
    expect(voice.getState().isTransmitting).toBe(true);
    voice.setPushToTalkActive(false);
    voice.setInputMode("voice-activity");

    await voice.startScreenShare();
    expect(displayMediaCalls).toHaveLength(0);
    expect(voice.getState().isSharingScreen).toBe(false);
    await voice.toggleCamera();
    expect(voice.getState().isCameraOn).toBe(false);
  });

  it("never publishes a microphone to the SFU without SPEAK", async () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    voice.setSessionProvider(async () => sfuSession());
    await voice.join(CHANNEL);
    voice.handleSignaling(listenerWelcome("livekit"));
    await settle();
    await settle();

    expect(voice.getState().status).toBe("connected");
    expect(voice.getState().usingSfu).toBe(true);
    expect(sfuMicPublishes).toHaveLength(0);
  });

  it("unlocks when SPEAK arrives mid-call, staying muted until the person unmutes", async () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    voice.setSessionProvider(async () => sfuSession());
    await voice.join(CHANNEL);
    voice.handleSignaling(listenerWelcome("livekit"));
    await settle();
    await settle();

    voice.handleSignaling({
      type: "voice-speak-changed",
      voiceChannelId: CHANNEL,
      canSpeak: true,
    });
    await settle();

    const state = voice.getState();
    expect(state.canSpeak).toBe(true);
    expect(state.canStream).toBe(true);
    expect(state.isMuted).toBe(true);
    expect(state.notice).toContain("You can speak now");
    // The mic is published (muted) so the unmute is instant.
    expect(sfuMicPublishes).toHaveLength(1);

    voice.toggleMute();
    expect(voice.getState().isMuted).toBe(false);
    // Voice activity waits for a level above the gate; unmute is not a transmit.
    expect(voice.getState().isTransmitting).toBe(false);
  });

  it("mutes and stops presenting when SPEAK is taken away mid-call", async () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL);
    voice.handleSignaling(welcome("mesh"));
    await settle();
    await voice.startScreenShare();
    expect(voice.getState().isSharingScreen).toBe(true);
    expect(voice.getState().isTransmitting).toBe(false);

    voice.handleSignaling({
      type: "voice-speak-changed",
      voiceChannelId: CHANNEL,
      canSpeak: false,
    });
    await settle();

    const state = voice.getState();
    expect(state.canSpeak).toBe(false);
    expect(state.canStream).toBe(false);
    expect(state.isMuted).toBe(true);
    expect(state.isTransmitting).toBe(false);
    expect(state.isSharingScreen).toBe(false);
    expect(state.notice).toContain("do not have permission to speak");
    voice.toggleMute();
    expect(voice.getState().isMuted).toBe(true);
  });

  it("ignores a speak change aimed at another room, and resets on leave", async () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL);
    voice.handleSignaling(welcome("mesh"));
    await settle();

    voice.handleSignaling({
      type: "voice-speak-changed",
      voiceChannelId: "00000000-0000-4000-8000-0000000000ff",
      canSpeak: false,
    });
    expect(voice.getState().canSpeak).toBe(true);

    voice.handleSignaling({
      type: "voice-speak-changed",
      voiceChannelId: CHANNEL,
      canSpeak: false,
    });
    expect(voice.getState().canSpeak).toBe(false);
    expect(voice.getState().canStream).toBe(false);
    voice.leave();
    expect(voice.getState().canSpeak).toBe(true);
    expect(voice.getState().canStream).toBe(true);
  });
});

/**
 * The receiving half of a server mute.
 *
 * The server never touches media on a mesh room, so the mute there is the
 * eviction trick: the roster carries `serverMuted`, and every client enforces
 * it. What this pins is that the hook actually reads the flag from every frame
 * a participant travels in, keeps the muted person out of the speaking set,
 * and turns the target's own unmute into a no-op while the flag stands.
 */
describe("server mute", () => {
  beforeEach(() => {
    installBrowserStubs();
    managers.length = 0;
    stoppedTracks.length = 0;
  });

  const OTHER = "00000000-0000-4000-8000-0000000000dd";

  function participant(
    peerId: string,
    overrides: Partial<{ serverMuted: boolean; muted: boolean }> = {},
  ) {
    return {
      peerId,
      userId: peerId === PEER ? "00000000-0000-4000-8000-0000000000cc" : OTHER,
      displayName: peerId === PEER ? "Me" : "Other",
      avatarUrl: null,
      sharingScreen: false,
      muted: false,
      deafened: false,
      serverMuted: false,
      ...overrides,
    };
  }

  it("reads a peer's flag from welcome", async () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL);

    voice.handleSignaling({
      type: "welcome",
      peerId: PEER,
      voiceChannelId: CHANNEL,
      self: participant(PEER),
      peers: [participant("quiet", { serverMuted: true, muted: true })],
      transport: "mesh",
    } as never);
    await settle();

    expect(voice.getState().serverMutedPeerIds).toEqual(["quiet"]);
    expect(voice.getState().self?.serverMuted).toBe(false);
  });

  it("follows the flag on voice-roster and peer-updated, both ways", async () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL);
    voice.handleSignaling(welcome("mesh"));
    await settle();
    voice.handleSignaling({
      type: "peer-joined",
      peer: participant("loud"),
    } as never);
    expect(voice.getState().serverMutedPeerIds).toEqual([]);

    // The moderator acted: the room's roster says so.
    voice.handleSignaling({
      type: "voice-roster",
      voiceChannelId: CHANNEL,
      participants: [participant(PEER), participant("loud", { serverMuted: true })],
      transport: "mesh",
    } as never);
    expect(voice.getState().serverMutedPeerIds).toEqual(["loud"]);

    // A per-peer frame clears it again.
    voice.handleSignaling({
      type: "peer-updated",
      peer: participant("loud", { serverMuted: false }),
    } as never);
    expect(voice.getState().serverMutedPeerIds).toEqual([]);

    // And sets it again.
    voice.handleSignaling({
      type: "peer-updated",
      peer: participant("loud", { serverMuted: true }),
    } as never);
    expect(voice.getState().serverMutedPeerIds).toEqual(["loud"]);
  });

  it("ignores another room's roster", async () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL);
    voice.handleSignaling(welcome("mesh"));
    await settle();

    voice.handleSignaling({
      type: "voice-roster",
      voiceChannelId: "00000000-0000-4000-8000-0000000000ee",
      participants: [participant("elsewhere", { serverMuted: true })],
      transport: "mesh",
    } as never);

    expect(voice.getState().serverMutedPeerIds).toEqual([]);
  });

  it("pins the target's own mic: unmute is a no-op while server-muted", async () => {
    const { transport, sent } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL);
    voice.handleSignaling(welcome("mesh"));
    await settle();
    expect(voice.getState().isMuted).toBe(false);

    voice.handleSignaling({
      type: "voice-roster",
      voiceChannelId: CHANNEL,
      participants: [participant(PEER, { serverMuted: true, muted: true })],
      transport: "mesh",
    } as never);

    expect(voice.getState().self?.serverMuted).toBe(true);
    expect(voice.getState().isMuted).toBe(true);
    // Our own peer id is never in the list: that is what we play, not what
    // we are.
    expect(voice.getState().serverMutedPeerIds).toEqual([]);

    voice.setMuted(false);
    expect(voice.getState().isMuted).toBe(true);
    voice.toggleMute();
    expect(voice.getState().isMuted).toBe(true);
    // Deafen and undeafen must not sneak the mic back open either.
    voice.toggleDeafen();
    voice.toggleDeafen();
    expect(voice.getState().isDeafened).toBe(false);
    expect(voice.getState().isMuted).toBe(true);
    expect(voice.getState().isTransmitting).toBe(false);
    expect(
      sent.filter((m) => m.type === "set-voice-state" && m.muted === false),
    ).toEqual([]);
  });

  it("lets the person unmute again once a moderator clears it", async () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL);
    voice.handleSignaling(welcome("mesh"));
    await settle();
    voice.handleSignaling({
      type: "voice-roster",
      voiceChannelId: CHANNEL,
      participants: [participant(PEER, { serverMuted: true, muted: true })],
      transport: "mesh",
    } as never);

    voice.handleSignaling({
      type: "peer-updated",
      peer: participant(PEER, { serverMuted: false, muted: true }),
    } as never);

    // Clearing is not an unmute: the mic stays off until the person says.
    expect(voice.getState().self?.serverMuted).toBe(false);
    expect(voice.getState().isMuted).toBe(true);
    voice.setMuted(false);
    expect(voice.getState().isMuted).toBe(false);
  });

  it("comes back muted when the welcome that seats us already carries the flag", async () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL);

    // A rejoin after a moderator mute: the server kept the flag for the room.
    voice.handleSignaling({
      type: "welcome",
      peerId: PEER,
      voiceChannelId: CHANNEL,
      self: participant(PEER, { serverMuted: true, muted: true }),
      peers: [],
      transport: "mesh",
    } as never);
    await settle();

    expect(voice.getState().self?.serverMuted).toBe(true);
    expect(voice.getState().isMuted).toBe(true);
    voice.toggleMute();
    expect(voice.getState().isMuted).toBe(true);
  });

  it("forgets a server-muted peer when they leave", async () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL);
    voice.handleSignaling(welcome("mesh"));
    await settle();
    voice.handleSignaling({
      type: "peer-joined",
      peer: participant("loud", { serverMuted: true }),
    } as never);
    expect(voice.getState().serverMutedPeerIds).toEqual(["loud"]);

    voice.handleSignaling({ type: "peer-left", peerId: "loud" } as never);

    expect(voice.getState().serverMutedPeerIds).toEqual([]);
  });
});

/**
 * ROSTER DELTAS: the client must end up holding the room the server holds.
 *
 * The server stopped sending a whole roster on every change (a 130-person room
 * in a 508-member community was ~45 KB to every socket, twice a second, which
 * is what stopped arrivals being welcomed on 2026-09-05). What arrives instead
 * is a patch, and a patch is only safe while the receiver can tell that it is
 * still in step. These tests pin that rule rather than the saving: apply, and
 * check the resulting occupancy; break the stream, and check the client
 * REFUSES rather than quietly diverging.
 */
describe("voice roster deltas", () => {
  beforeEach(() => {
    installBrowserStubs();
    managers.length = 0;
  });

  function person(peerId: string, overrides: Record<string, unknown> = {}) {
    return {
      peerId,
      userId: `user-${peerId}`,
      displayName: peerId,
      avatarUrl: null,
      sharingScreen: false,
      muted: false,
      deafened: false,
      serverMuted: false,
      ...overrides,
    };
  }

  function snapshot(
    seq: number,
    peers: ReturnType<typeof person>[],
    voiceChannelId = CHANNEL,
  ) {
    return {
      type: "voice-roster",
      voiceChannelId,
      transport: "mesh",
      seq,
      participants: peers,
    } as unknown as VoiceSignalingMessage;
  }

  function delta(
    seq: number,
    size: number,
    parts: {
      joined?: ReturnType<typeof person>[];
      updated?: ReturnType<typeof person>[];
      left?: string[];
    },
    voiceChannelId = CHANNEL,
  ) {
    return {
      type: "voice-roster-delta",
      voiceChannelId,
      transport: "mesh",
      seq,
      size,
      ...parts,
    } as unknown as VoiceSignalingMessage;
  }

  const idsIn = (voice: ReturnType<typeof createVoiceController>) =>
    (voice.getState().occupancy[CHANNEL] ?? []).map((p) => p.peerId).sort();

  it("builds occupancy from a snapshot and the deltas that follow it", () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);

    voice.handleSignaling(snapshot(4, [person("a"), person("b")]));
    expect(idsIn(voice)).toEqual(["a", "b"]);

    voice.handleSignaling(delta(5, 3, { joined: [person("c")] }));
    expect(idsIn(voice)).toEqual(["a", "b", "c"]);

    voice.handleSignaling(delta(6, 2, { left: ["a"] }));
    expect(idsIn(voice)).toEqual(["b", "c"]);

    voice.handleSignaling(
      delta(7, 2, { updated: [person("b", { muted: true })] }),
    );
    expect(
      voice.getState().occupancy[CHANNEL]?.find((p) => p.peerId === "b")?.muted,
    ).toBe(true);
    // The update must not have been mistaken for an arrival.
    expect(idsIn(voice)).toEqual(["b", "c"]);
  });

  it("drops a room the new socket's catch-up never mentions, and keeps the ones it does", async () => {
    // The ghost: a room emptied while this socket was down, or whose `left`
    // never arrived. The catch-up on the next socket names occupied rooms
    // only, an empty room never changes again, and so nothing would ever
    // correct the sidebar. Rooms the catch-up does mention are the server's
    // word and stay; the one it does not is gone after the grace.
    vi.useFakeTimers();
    try {
      const { transport } = createTransport();
      const voice = createVoiceController(transport);
      const OTHER_ROOM = "00000000-0000-4000-8000-0000000000a2";
      const EMPTIED_ROOM = "00000000-0000-4000-8000-0000000000a3";

      voice.handleSignaling(snapshot(1, [person("a")]));
      voice.handleSignaling(snapshot(1, [person("b")], OTHER_ROOM));
      voice.handleSignaling(snapshot(1, [person("ghost")], EMPTIED_ROOM));

      await voice.notifyReconnected();
      // Right after the reconnect nothing blinks: the old picture stands in.
      expect(Object.keys(voice.getState().occupancy).sort()).toEqual(
        [CHANNEL, OTHER_ROOM, EMPTIED_ROOM].sort(),
      );

      // The catch-up: the two occupied rooms, in full. The emptied one is
      // simply absent from it.
      voice.handleSignaling(snapshot(3, [person("a"), person("c")]));
      voice.handleSignaling(snapshot(2, [person("b")], OTHER_ROOM));
      await vi.advanceTimersByTimeAsync(15_000);

      const occupancy = voice.getState().occupancy;
      expect(Object.keys(occupancy).sort()).toEqual([CHANNEL, OTHER_ROOM].sort());
      expect(idsIn(voice)).toEqual(["a", "c"]);

      // And the dropped room starts clean: its next call's first delta is
      // seq 1, which a client holding the old number would read as a gap.
      voice.handleSignaling(delta(1, 1, { joined: [person("d")] }, EMPTIED_ROOM));
      expect(
        (voice.getState().occupancy[EMPTIED_ROOM] ?? []).map((p) => p.peerId),
      ).toEqual(["d"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("applies the first delta of a room it has never seen", () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);

    // No baseline at all: `seq` 1 is what the server restarts an empty room
    // from, and a client holding nothing holds 0, so this is in step.
    voice.handleSignaling(delta(1, 1, { joined: [person("a")] }));
    expect(idsIn(voice)).toEqual(["a"]);
  });

  it("refuses a delta that skips a sequence, and recovers on the next snapshot", () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);

    voice.handleSignaling(snapshot(1, [person("a")]));
    // seq 2 never arrived. Applying seq 3 would leave whoever seq 2 described
    // invisible with nothing to notice it, so it is refused outright.
    voice.handleSignaling(delta(3, 3, { joined: [person("c")] }));
    expect(idsIn(voice)).toEqual(["a"]);

    // Later deltas keep being refused: the client is out of step until the
    // server's periodic snapshot arrives, which is what repairs it.
    voice.handleSignaling(delta(4, 4, { joined: [person("d")] }));
    expect(idsIn(voice)).toEqual(["a"]);

    voice.handleSignaling(
      snapshot(4, [person("a"), person("b"), person("c"), person("d")]),
    );
    expect(idsIn(voice)).toEqual(["a", "b", "c", "d"]);

    // And it is back in step, not stuck refusing.
    voice.handleSignaling(delta(5, 5, { joined: [person("e")] }));
    expect(idsIn(voice)).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("refuses a delta whose size disagrees with what applying it produced", () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);

    voice.handleSignaling(snapshot(1, [person("a")]));
    // In sequence, and still wrong: the size is the second, independent check,
    // and it catches a divergence no sequence number can see.
    voice.handleSignaling(delta(2, 9, { joined: [person("b")] }));
    expect(idsIn(voice)).toEqual(["a"]);
  });

  it("forgets the sequence when the room empties, so the next call starts clean", () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);

    voice.handleSignaling(snapshot(6, [person("a")]));
    voice.handleSignaling(delta(7, 0, { left: ["a"] }));
    expect(voice.getState().occupancy[CHANNEL]).toBeUndefined();

    // The server restarts an empty room at 1. A client that had kept 7 would
    // read this as a gap and sit out the whole next call.
    voice.handleSignaling(delta(1, 1, { joined: [person("z")] }));
    expect(idsIn(voice)).toEqual(["z"]);
  });

  it("keeps the signaling allowlist in step: a delta adds and removes, never clears", async () => {
    const offer = (from: string) =>
      ({ type: "offer", from, to: PEER, sdp: "s" }) as never;
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL);
    voice.handleSignaling(welcome("mesh"));
    await settle();

    voice.handleSignaling(snapshot(1, [person(PEER), person("friend")]));
    voice.handleSignaling(offer("friend"));
    await settle();
    expect(managers[0]?.offers).toEqual(["friend"]);

    // A delta that mentions only the newcomer must not cost the other peer its
    // place on the list: absence from a delta means unchanged, so this path can
    // never clear the way a snapshot does.
    voice.handleSignaling(delta(2, 3, { joined: [person("later")] }));
    voice.handleSignaling(offer("friend"));
    voice.handleSignaling(offer("later"));
    await settle();
    expect(managers[0]?.offers).toEqual(["friend", "friend", "later"]);

    // And a departure does take the trust away with it.
    voice.handleSignaling(delta(3, 2, { left: ["friend"] }));
    voice.handleSignaling(offer("friend"));
    await settle();
    expect(managers[0]?.offers).toEqual(["friend", "friend", "later"]);
    expect(idsIn(voice)).toEqual([PEER, "later"].sort());
  });

  it("does not touch a room the delta is not about", () => {
    const other = "00000000-0000-4000-8000-0000000000ee";
    const { transport } = createTransport();
    const voice = createVoiceController(transport);

    voice.handleSignaling(snapshot(1, [person("a")]));
    voice.handleSignaling(snapshot(1, [person("x")], other));
    voice.handleSignaling(delta(2, 2, { joined: [person("b")] }));

    expect(idsIn(voice)).toEqual(["a", "b"]);
    expect(voice.getState().occupancy[other]?.map((p) => p.peerId)).toEqual([
      "x",
    ]);
  });

  /**
   * A moderator's drag-and-drop move (`moveOccupantSeat` in
   * `voice-occupant-dnd.ts`) paints the destination channel optimistically
   * with the person's CURRENT peer id, because it cannot know the fresh one
   * their reconnect will mint — and tags that entry `isOptimisticVoiceEntry`
   * so the delta merge knows it is this client's own guess, not the room's
   * word. If a stale entry like that survives past the real `joined` for the
   * same person, `byId.size` never agrees with the server's count and every
   * delta is refused (a wrong badge "for a few seconds" that, moved-and-back,
   * becomes forever) — which is the reported bug: the sidebar keeps reading
   * the abandoned peer id, `speakingPeerIds` only ever names the live one,
   * and that person's ring never lights again.
   */
  it("collapses an OPTIMISTIC entry for the same user under a different peer id, so a delta converges instead of waiting on the next keyframe", () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    const channelB = "00000000-0000-4000-8000-0000000000bb";

    // Friend starts seated in A, then the mover drags them to B: the
    // optimistic paint carries the CURRENT ("stale-to-be") peer id into B,
    // marked, exactly what a real drag does.
    voice.handleSignaling(
      snapshot(1, [person("stale", { userId: "user-friend" })], CHANNEL),
    );
    const moved = moveOccupantSeat(
      voice.getState().occupancy,
      "user-friend",
      channelB,
    );
    voice.replaceOccupancy(moved.next);

    // The room's real word: the same person, freshly reconnected into B
    // under a different peer id — exactly what a moderator's move produces.
    voice.handleSignaling(
      delta(1, 1, { joined: [person("fresh", { userId: "user-friend" })] }, channelB),
    );

    expect(
      (voice.getState().occupancy[channelB] ?? []).map((p) => p.peerId),
    ).toEqual(["fresh"]);
  });

  /**
   * Farol's second-round catch: `updated` frames are a fresh object every
   * time (a mute toggle, a rename, anything), so if one lands on the SAME
   * still-unconfirmed peer id an optimistic entry occupies, replacing it
   * without carrying the tag forward would silently un-mark it — and the
   * NEXT delta that actually needs to collapse that peer id (the real
   * reconnect finally arriving) would find nothing to collapse, landing
   * right back in the original bug for that one peer id.
   */
  it("keeps the optimistic tag across an `updated` for the still-unconfirmed peer id", () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    const channelB = "00000000-0000-4000-8000-0000000000bb";

    voice.handleSignaling(
      snapshot(1, [person("stale", { userId: "user-friend" })], CHANNEL),
    );
    const moved = moveOccupantSeat(
      voice.getState().occupancy,
      "user-friend",
      channelB,
    );
    voice.replaceOccupancy(moved.next);

    // Something updates the still-optimistic entry in place before the real
    // reconnect lands — a fresh object at the same peer id.
    voice.handleSignaling(
      delta(
        1,
        1,
        {
          updated: [
            person("stale", { userId: "user-friend", muted: true }),
          ],
        },
        channelB,
      ),
    );
    expect(
      voice.getState().occupancy[channelB]?.find((p) => p.peerId === "stale")
        ?.muted,
    ).toBe(true);

    // The room's real word finally arrives, under a genuinely different peer
    // id. Without the tag surviving the `updated` above, this would sit
    // beside "stale" forever instead of replacing it.
    voice.handleSignaling(
      delta(2, 1, { joined: [person("fresh", { userId: "user-friend" })] }, channelB),
    );

    expect(
      (voice.getState().occupancy[channelB] ?? []).map((p) => p.peerId),
    ).toEqual(["fresh"]);
  });

  /**
   * Farol's catch on the first version of this fix: collapsing by user id
   * ALONE would also swallow a second genuine session of the same person —
   * two tabs, or a phone and a desktop, both seated in the same call at once
   * is one user id legitimately holding two different peer ids. Neither
   * entry here is `moveOccupantSeat`'s optimistic guess — both are the
   * server's own word — so both must survive every delta untouched.
   */
  it("keeps both sessions when the same user id is legitimately seated under two peer ids at once", () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);

    voice.handleSignaling(
      snapshot(1, [person("tab-1", { userId: "user-two-tabs" })]),
    );
    // A second real session for the same person joins — never routed through
    // `moveOccupantSeat`, so never marked optimistic.
    voice.handleSignaling(
      delta(2, 2, { joined: [person("tab-2", { userId: "user-two-tabs" })] }),
    );
    expect(idsIn(voice)).toEqual(["tab-1", "tab-2"]);

    // A later, unrelated delta (someone else present) must not disturb
    // either session of the two-tab user.
    voice.handleSignaling(
      delta(3, 3, { joined: [person("someone-else")] }),
    );
    expect(idsIn(voice)).toEqual(["someone-else", "tab-1", "tab-2"]);

    // And an `updated` for one of the two sessions (a mute toggle, say) must
    // land on that session only, leaving the other alone.
    voice.handleSignaling(
      delta(
        4,
        3,
        {
          updated: [
            person("tab-1", { userId: "user-two-tabs", muted: true }),
          ],
        },
      ),
    );
    expect(idsIn(voice)).toEqual(["someone-else", "tab-1", "tab-2"]);
    expect(
      voice.getState().occupancy[CHANNEL]?.find((p) => p.peerId === "tab-1")
        ?.muted,
    ).toBe(true);
    expect(
      voice.getState().occupancy[CHANNEL]?.find((p) => p.peerId === "tab-2")
        ?.muted,
    ).toBe(false);
  });

  /**
   * The full reported shape, end to end: drag friend out to another channel
   * and back, using the same optimistic-then-reconciled choreography the app
   * runs (`replaceOccupancy` for the paint, a delta for the server's word).
   * Without the fix, channel A ends the sequence still keyed on friend's
   * very first peer id ("x") — the one from before either move — because the
   * optimism from the FIRST move survives the size-mismatch rejection on the
   * way there and gets carried into the second move by `moveOccupantSeat`'s
   * own `findIndex` lookup, one call in `App.tsx`'s `handleMoveVoiceOccupant`
   * for both hops.
   */
  it("ends up on the current peer id after a move away and a move back, not the id from before either move", () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    const channelB = "00000000-0000-4000-8000-0000000000bb";

    // Friend starts seated in A under their original peer id.
    voice.handleSignaling(
      snapshot(1, [person("x", { userId: "user-friend" })], CHANNEL),
    );

    // Move #1, A -> B: the mover's optimistic paint (`moveOccupantSeat`)
    // carries the CURRENT entry ("x") into B ahead of the server.
    const move1 = moveOccupantSeat(voice.getState().occupancy, "user-friend", channelB);
    voice.replaceOccupancy(move1.next);

    // The server's real word for both rooms: A empties, and friend reconnects
    // into B under a brand-new peer id ("y") — the cold join a moved user
    // always gets, never the id the mover's paint guessed at.
    voice.handleSignaling(delta(2, 0, { left: ["x"] }, CHANNEL));
    voice.handleSignaling(delta(1, 1, { joined: [person("y", { userId: "user-friend" })] }, channelB));

    // Move #2, B -> A: the mover drags friend back, reading B's occupancy —
    // which must already say "y", not the stale "x" from before move #1.
    const move2 = moveOccupantSeat(voice.getState().occupancy, "user-friend", CHANNEL);
    expect(move2.moved?.peerId).toBe("y");
    voice.replaceOccupancy(move2.next);

    // And the server's real word for the return: friend reconnects into A
    // under yet another fresh peer id ("z"). Channel A emptied when "x" left
    // it, which forgets its sequence (a room the server forgot too — see
    // "forgets the sequence when the room empties" above), so this delta
    // is the room's first again, seq 1, not a continuation of the seq 2 that
    // emptied it.
    voice.handleSignaling(delta(2, 0, { left: ["y"] }, channelB));
    voice.handleSignaling(delta(1, 1, { joined: [person("z", { userId: "user-friend" })] }, CHANNEL));

    expect(idsIn(voice)).toEqual(["z"]);
  });
});

/**
 * Watch mode without a seat.
 *
 * `channel-live` reaches every socket that may view the channel, in the room
 * or not, and is what the sidebar pill and the seatless watch stage read.
 * `watch-live` is the one thing that stage says back, and the server counts
 * sockets, so the controller has to say it once, take it back when the stage
 * goes, say it again on a fresh socket, and never say it for the room this
 * person actually sits in.
 */
describe("watch mode without a seat", () => {
  beforeEach(() => {
    installBrowserStubs();
    managers.length = 0;
    stoppedTracks.length = 0;
    playCueMock.mockReset();
  });

  const WATCHED = "00000000-0000-4000-8000-0000000000ee";
  const stream = {
    hlsUrl: "/api/voice/hls-playlist/ee/1700000000000?t=tok",
    startedAt: 1700000000000,
    presenterPeerId: "host",
    delaySeconds: 10,
  };

  it("keeps channel-live per channel, with the playlist URL resolved", () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    voice.handleSignaling({
      type: "channel-live",
      channelId: WATCHED,
      stream,
      watching: 4,
    });
    const live = voice.getState().channelLive[WATCHED];
    expect(live?.watching).toBe(4);
    expect(live?.stream?.presenterPeerId).toBe("host");
    expect(live?.stream?.hlsUrl.endsWith(stream.hlsUrl)).toBe(true);
    // The room we are in is `liveStream`'s business, untouched by this frame.
    expect(voice.getState().liveStream).toBeNull();

    // A NULL THE SERVER DID NOT VOUCH FOR KEEPS THE STREAM. On 2026-09-14
    // the API machine that was not running the egress sent exactly this for
    // a party live on the other machine, and every viewer whose socket was
    // there lost the stream `GET /live` had just given them. The count is
    // still taken: it is per machine and always was.
    voice.handleSignaling({
      type: "channel-live",
      channelId: WATCHED,
      stream: null,
      watching: 2,
    });
    expect(voice.getState().channelLive[WATCHED]?.stream?.presenterPeerId).toBe(
      "host",
    );
    expect(voice.getState().channelLive[WATCHED]?.watching).toBe(2);
    expect(voice.getState().channelLive[WATCHED]?.streamEnded).toBe(false);

    // The server's own word ends it.
    voice.handleSignaling({
      type: "channel-live",
      channelId: WATCHED,
      stream: null,
      watching: 0,
      ended: true,
    });
    expect(voice.getState().channelLive[WATCHED]).toEqual({
      stream: null,
      watching: 0,
      streamEnded: true,
    });
  });

  it("shows the server's `viewers` in place of `watching` when the frame has one, and `watching` when it does not", () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    // `watch_party_server_audience` on: this machine counted 49 sockets, the
    // server counted 73 accounts.
    voice.handleSignaling({
      type: "channel-live",
      channelId: WATCHED,
      stream,
      watching: 49,
      viewers: 73,
    });
    expect(voice.getState().channelLive[WATCHED]?.watching).toBe(73);

    // A null the server did not vouch for keeps the stream and still takes
    // the number the same way.
    voice.handleSignaling({
      type: "channel-live",
      channelId: WATCHED,
      stream: null,
      watching: 40,
      viewers: 70,
    });
    expect(voice.getState().channelLive[WATCHED]?.stream?.presenterPeerId).toBe("host");
    expect(voice.getState().channelLive[WATCHED]?.watching).toBe(70);

    // Flag off again (or an older API): no field, today's number.
    voice.handleSignaling({
      type: "channel-live",
      channelId: WATCHED,
      stream,
      watching: 49,
    });
    expect(voice.getState().channelLive[WATCHED]?.watching).toBe(49);

    // The one-time GET /live seed reads it the same way.
    const OTHER = "00000000-0000-4000-8000-0000000000ef";
    voice.seedChannelLive(OTHER, { stream, watching: 3, viewers: 12 });
    expect(voice.getState().channelLive[OTHER]?.watching).toBe(12);
    const THIRD = "00000000-0000-4000-8000-0000000000f0";
    voice.seedChannelLive(THIRD, { stream, watching: 3 });
    expect(voice.getState().channelLive[THIRD]?.watching).toBe(3);
  });

  it("a null for a channel never described is not an end, and the GET seed's null is", () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    voice.handleSignaling({
      type: "channel-live",
      channelId: WATCHED,
      stream: null,
      watching: 0,
    });
    expect(voice.getState().channelLive[WATCHED]?.streamEnded).toBe(false);

    // The route's null is an END only when it says so: `ended` is absent when
    // the server could not reach the session table, and a failed query must
    // not hang a viewer up.
    const OTHER = "00000000-0000-4000-8000-0000000000ef";
    voice.seedChannelLive(OTHER, { stream: null, watching: 0, ended: true });
    expect(voice.getState().channelLive[OTHER]?.streamEnded).toBe(true);

    const UNSURE = "00000000-0000-4000-8000-0000000000ee";
    voice.seedChannelLive(UNSURE, { stream: null, watching: 0 });
    expect(voice.getState().channelLive[UNSURE]?.streamEnded).toBe(false);
  });

  it("says watch-live once, takes it back once, and repeats neither", () => {
    const { transport, sent } = createTransport();
    const voice = createVoiceController(transport);
    voice.setWatchingLive(WATCHED, true);
    voice.setWatchingLive(WATCHED, true);
    expect(sent).toEqual([
      { type: "watch-live", channelId: WATCHED, watching: true },
    ]);
    voice.setWatchingLive(WATCHED, false);
    voice.setWatchingLive(WATCHED, false);
    expect(sent).toEqual([
      { type: "watch-live", channelId: WATCHED, watching: true },
      { type: "watch-live", channelId: WATCHED, watching: false },
    ]);
  });

  it("re-announces the watched channel on a fresh socket", async () => {
    const { transport, sent } = createTransport();
    const voice = createVoiceController(transport);
    voice.setWatchingLive(WATCHED, true);
    sent.length = 0;
    await voice.notifyReconnected();
    expect(sent).toEqual([
      { type: "watch-live", channelId: WATCHED, watching: true },
    ]);
  });

  it("stops watching the room it joins: a seat is already counted", async () => {
    const { transport, sent } = createTransport();
    const voice = createVoiceController(transport);
    voice.setWatchingLive(WATCHED, true);
    sent.length = 0;
    await voice.join(WATCHED);
    const watchFrames = sent.filter((m) => m.type === "watch-live");
    expect(watchFrames).toEqual([
      { type: "watch-live", channelId: WATCHED, watching: false },
    ]);
    // And does not start again for the room we now sit in.
    sent.length = 0;
    voice.setWatchingLive(WATCHED, true);
    expect(sent.filter((m) => m.type === "watch-live")).toEqual([]);
  });

  it("seeds a channel from the API only until the socket has spoken", () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    voice.seedChannelLive(WATCHED, { stream, watching: 2 });
    expect(voice.getState().channelLive[WATCHED]?.watching).toBe(2);
    voice.handleSignaling({
      type: "channel-live",
      channelId: WATCHED,
      stream,
      watching: 5,
    });
    voice.seedChannelLive(WATCHED, { stream: null, watching: 0 });
    expect(voice.getState().channelLive[WATCHED]?.watching).toBe(5);
  });
});

/**
 * The listener's audio plan, from the hook's side of the seam.
 *
 * `remote-audio-delivery.test.ts` owns the rule and
 * `livekit-session-audio-delivery.test.ts` owns what the session does with
 * it. What is left, and what nothing else would notice going wrong, is
 * whether the hook ever tells the session anything: a plan that is built
 * correctly and never sent saves nothing, and every other test in this file
 * would still pass.
 */
describe("telling the SFU what this listener wants to hear", () => {
  beforeEach(() => {
    installBrowserStubs();
    managers.length = 0;
    sfuAudioPlans.length = 0;
    vi.mocked(connectLiveKit).mockClear();
  });

  async function connectedSfu() {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    voice.setSessionProvider(async () => sfuSession());
    await voice.join(CHANNEL);
    voice.handleSignaling(welcome("livekit"));
    await settle();
    expect(voice.getState().usingSfu).toBe(true);
    return voice;
  }

  it("sends a plan that wants everybody as soon as the session is up", async () => {
    await connectedSfu();
    expect(sfuAudioPlans.length).toBeGreaterThan(0);
    const first = sfuAudioPlans[0]!;
    expect(first.deafened).toBe(false);
    expect(first.silentVoicePeerIds).toEqual([]);
  });

  it("sends a deafened plan when the button is pressed, and takes it back", async () => {
    const voice = await connectedSfu();
    sfuAudioPlans.length = 0;

    voice.toggleDeafen();
    await settle();
    expect(sfuAudioPlans.at(-1)?.deafened).toBe(true);

    voice.toggleDeafen();
    await settle();
    expect(sfuAudioPlans.at(-1)?.deafened).toBe(false);
  });

  it("cuts the soundboard clips already sounding when the listener deafens", async () => {
    const voice = await connectedSfu();
    silenceSoundboardClipsMock.mockClear();

    voice.toggleDeafen();
    await settle();
    expect(silenceSoundboardClipsMock).toHaveBeenCalledTimes(1);

    // Undeafening cuts nothing, and a second deafen cuts again.
    voice.toggleDeafen();
    await settle();
    expect(silenceSoundboardClipsMock).toHaveBeenCalledTimes(1);
    voice.toggleDeafen();
    await settle();
    expect(silenceSoundboardClipsMock).toHaveBeenCalledTimes(2);
  });

  it("hands a played clip to the speaker with the player's id, for the per-person mute", async () => {
    const voice = await connectedSfu();
    playSoundboardClipMock.mockClear();
    voice.handleSignaling({
      type: "soundboard-play",
      channelId: CHANNEL,
      userId: "user-2",
      displayName: "Rafa",
      emoji: "x",
      soundId: "builtin:buzina",
    } as VoiceSignalingMessage);
    expect(playSoundboardClipMock).toHaveBeenCalledWith(
      "builtin:buzina",
      expect.any(Function),
      "user-2",
    );
  });

  it("counts this person's own echo only when it comes from the room they sit in", async () => {
    const voice = await connectedSfu();
    noteOwnSoundboardEchoMock.mockClear();
    const self = voice.getState().self!.userId;
    // A late echo from a room this seat already left spends nothing here.
    voice.handleSignaling({
      type: "soundboard-play",
      channelId: "00000000-0000-4000-8000-0000000000ff",
      userId: self,
      displayName: "Me",
      emoji: "x",
      soundId: "builtin:buzina",
    } as VoiceSignalingMessage);
    expect(noteOwnSoundboardEchoMock).not.toHaveBeenCalled();
    voice.handleSignaling({
      type: "soundboard-play",
      channelId: CHANNEL,
      userId: self,
      displayName: "Me",
      emoji: "x",
      soundId: "builtin:buzina",
    } as VoiceSignalingMessage);
    expect(noteOwnSoundboardEchoMock).toHaveBeenCalledWith("builtin:buzina");
  });

  it("takes a moderator mute from the moderation frame even when no roster delta arrives", async () => {
    // A seat of ours still held for its resume window can put this client's
    // view of the room out of step, so the server's delta is refused. The
    // mic and the soundboard lock must follow the moderator anyway.
    const voice = await connectedSfu();
    expect(voice.getState().self?.serverMuted).toBe(false);
    voice.handleSignaling({
      type: "voice-moderation",
      action: "muted",
      voiceChannelId: CHANNEL,
      message: "A moderator muted you",
    } as VoiceSignalingMessage);
    expect(voice.getState().self?.serverMuted).toBe(true);
    expect(voice.getState().isMuted).toBe(true);
    voice.handleSignaling({
      type: "voice-moderation",
      action: "unmuted",
      voiceChannelId: CHANNEL,
      message: "A moderator unmuted you",
    } as VoiceSignalingMessage);
    expect(voice.getState().self?.serverMuted).toBe(false);
    // Another room's frame changes nothing here.
    voice.handleSignaling({
      type: "voice-moderation",
      action: "muted",
      voiceChannelId: "00000000-0000-4000-8000-0000000000ff",
      message: "x",
    } as VoiceSignalingMessage);
    expect(voice.getState().self?.serverMuted).toBe(false);
  });

  it("names the peer whose voice was turned all the way down", async () => {
    const voice = await connectedSfu();

    // Play the part of the SFU: somebody's microphone is now in the room.
    sfuConnectOptions!.onPeersChanged([
      { peerId: "peer-2", userId: "user-2" } as RemotePeer,
    ]);
    await settle();
    sfuAudioPlans.length = 0;

    voice.setPeerVolume("user-2", 0);
    await settle();
    expect(sfuAudioPlans.at(-1)?.silentVoicePeerIds).toEqual(["peer-2"]);

    voice.setPeerVolume("user-2", 0.5);
    await settle();
    expect(sfuAudioPlans.at(-1)?.silentVoicePeerIds).toEqual([]);
  });

  it("does not re-send a plan that says the same thing", async () => {
    const voice = await connectedSfu();
    sfuAudioPlans.length = 0;
    voice.setPeerVolume("somebody-not-here", 0.5);
    await settle();
    voice.setPeerVolume("somebody-not-here", 0.6);
    await settle();
    expect(sfuAudioPlans).toEqual([]);
  });
});

/**
 * THE HALF OF THE RAISED HAND THAT ONLY THIS MACHINE CAN DO.
 *
 * The queue's order is the server's and is tested there. What is here is the
 * one rule the server cannot enforce, because `speaking` is deliberately not
 * on the roster (see the fan-out note on `voiceParticipantSchema`): the person
 * who takes their turn puts their own hand down.
 *
 * Plus the optimistic half. A raise button that waits a round trip to look
 * pressed feels broken, and a button that believes itself forever would hide
 * a moderator lowering it, so this pins both ends of that trade.
 */
describe("raising a hand", () => {
  beforeEach(() => {
    installBrowserStubs();
    managers.length = 0;
    vi.mocked(connectLiveKit).mockClear();
  });

  async function connected() {
    const { transport, sent } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL);
    voice.handleSignaling(welcome("mesh"));
    await settle();
    sent.length = 0;
    return { voice, sent };
  }

  /** A roster for our own channel saying what our hand is doing. */
  function rosterWithSelfHand(
    handRaisedAt: number | null,
  ): Extract<VoiceSignalingMessage, { type: "voice-roster" }> {
    return {
      type: "voice-roster",
      voiceChannelId: CHANNEL,
      participants: [
        {
          peerId: PEER,
          userId: "00000000-0000-4000-8000-0000000000cc",
          displayName: "Me",
          avatarUrl: null,
          sharingScreen: false,
          muted: false,
          deafened: false,
          serverMuted: false,
          handRaisedAt,
        },
      ],
    };
  }

  it("declares the raise and looks pressed before the roster comes back", async () => {
    const { voice, sent } = await connected();
    voice.toggleRaisedHand();
    expect(sent).toContainEqual({ type: "set-raised-hand", raised: true });
    expect(voice.getState().handRaisedAt).not.toBeNull();
  });

  it("keeps your hand up while you talk, since it is your place in the queue", async () => {
    const { voice, sent } = await connected();
    voice.setInputMode("push-to-talk");
    voice.toggleRaisedHand();
    sent.length = 0;

    voice.setPushToTalkActive(true);
    voice.setPushToTalkActive(false);
    voice.setPushToTalkActive(true);
    expect(voice.getState().isTransmitting).toBe(true);
    expect(sent.filter((f) => f.type === "set-raised-hand")).toHaveLength(0);
    expect(voice.getState().handRaisedAt).not.toBeNull();
  });

  it("ignores a roster that still describes the hand we just changed", async () => {
    const { voice } = await connected();
    voice.toggleRaisedHand();

    // Built by the server before our frame reached it. Adopting it would snap
    // the button back for a beat and then forward again.
    voice.handleSignaling(rosterWithSelfHand(null));
    expect(voice.getState().handRaisedAt).not.toBeNull();
  });

  it("lets a moderator lowering it reach us, since the roster is the only word", async () => {
    const { voice } = await connected();
    voice.toggleRaisedHand();
    // Our own declaration, echoed: from here the room is the authority again.
    voice.handleSignaling(rosterWithSelfHand(1_000));
    expect(voice.getState().handRaisedAt).toBe(1_000);

    voice.handleSignaling(rosterWithSelfHand(null));
    expect(voice.getState().handRaisedAt).toBeNull();
  });

  it("applies a moderator lower once the echo window expires, instead of keeping the button pressed", async () => {
    const { voice } = await connected();
    vi.useFakeTimers();
    try {
      voice.toggleRaisedHand();
      expect(voice.getState().handRaisedAt).not.toBeNull();

      // Arrives inside the window: keep the optimistic raise, but retain the
      // null so it is not forgotten.
      voice.handleSignaling(rosterWithSelfHand(null));
      expect(voice.getState().handRaisedAt).not.toBeNull();

      await vi.advanceTimersByTimeAsync(3_000);
      expect(voice.getState().handRaisedAt).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reverts a raise that never echoed, so a dropped frame cannot stick forever", async () => {
    const { voice } = await connected();
    vi.useFakeTimers();
    try {
      voice.toggleRaisedHand();
      expect(voice.getState().handRaisedAt).not.toBeNull();
      await vi.advanceTimersByTimeAsync(3_000);
      expect(voice.getState().handRaisedAt).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  // A moderator's "Baixar todas" is a burst of deltas, each about one
  // person. The stored occupancy carries our own hand overlaid with what we
  // believe, and a delta is merged onto that stored copy, so the SECOND delta
  // used to hand our stale belief back as if the room had said it and the hand
  // came back up on our screen only. Found driving three real browsers.
  it("keeps a hand down that a moderator lowered, when the next roster delta is about somebody else", async () => {
    const { voice } = await connected();
    const ME = "00000000-0000-4000-8000-0000000000cc";
    const OTHER = "00000000-0000-4000-8000-0000000000ee";
    const entry = (peerId: string, userId: string, handRaisedAt: number | null) => ({
      peerId,
      userId,
      displayName: userId,
      avatarUrl: null,
      sharingScreen: false,
      muted: false,
      deafened: false,
      serverMuted: false,
      handRaisedAt,
    });
    const roster = (seq: number, size: number, extra: object) =>
      ({
        type: "voice-roster-delta",
        voiceChannelId: CHANNEL,
        transport: "mesh",
        seq,
        size,
        ...extra,
      }) as unknown as VoiceSignalingMessage;

    voice.toggleRaisedHand();
    voice.handleSignaling({
      type: "voice-roster",
      voiceChannelId: CHANNEL,
      seq: 1,
      participants: [entry(PEER, ME, 1_000), entry("other", OTHER, 2_000)],
    } as unknown as VoiceSignalingMessage);
    expect(voice.getState().handRaisedAt).toBe(1_000);

    // The moderator lowers ours, then theirs.
    voice.handleSignaling(
      roster(2, 2, { updated: [entry(PEER, ME, null)] }),
    );
    expect(voice.getState().handRaisedAt).toBeNull();
    voice.handleSignaling(
      roster(3, 2, { updated: [entry("other", OTHER, null)] }),
    );
    expect(voice.getState().handRaisedAt).toBeNull();
    const mine = voice.getState().occupancy[CHANNEL]!.find((p) => p.peerId === PEER);
    expect(mine?.handRaisedAt ?? null).toBeNull();
  });

  it("leaves the queue behind when the call ends", async () => {
    const { voice } = await connected();
    voice.toggleRaisedHand();
    voice.leave();
    expect(voice.getState().handRaisedAt).toBeNull();
  });
});

describe("audience mode", () => {
  beforeEach(() => {
    installBrowserStubs();
    managers.length = 0;
    vi.mocked(connectLiveKit).mockClear();
  });

  const HOST = "00000000-0000-4000-8000-0000000000dd";
  const OTHER_PEER = "00000000-0000-4000-8000-0000000000ee";
  const audienceState = {
    since: 1_000,
    byUserId: HOST,
    speakerUserIds: [],
    unenforcedUserIds: [],
  };

  it("a welcome locked by audience mode says so, and does not blame the channel", async () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL);
    const message = welcome("mesh");
    voice.handleSignaling({
      ...message,
      canSpeak: false,
      canStream: false,
      speakReason: "audience",
      audience: audienceState,
      self: { ...message.self, canSpeak: false },
    });
    await settle();
    const state = voice.getState();
    expect(state.canSpeak).toBe(false);
    expect(state.isMuted).toBe(true);
    expect(state.speakReason).toBe("audience");
    expect(state.audience).toEqual(audienceState);
    // The audience line says it; the generic "no permission" sentence would
    // be wrong (the channel does allow it).
    expect(state.notice ?? "").not.toContain("permission");
    voice.toggleMute();
    expect(voice.getState().isMuted).toBe(true);
  });

  it("follows voice-audience for our room only, and keeps the change for the notice", async () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL);
    voice.handleSignaling(welcome("mesh"));
    await settle();
    voice.handleSignaling({
      type: "voice-audience",
      voiceChannelId: "00000000-0000-4000-8000-00000000ffff",
      audience: audienceState,
      change: { kind: "on", byUserId: HOST },
    });
    expect(voice.getState().audience).toBeNull();
    voice.handleSignaling({
      type: "voice-audience",
      voiceChannelId: CHANNEL,
      audience: audienceState,
      change: { kind: "on", byUserId: HOST },
    });
    expect(voice.getState().audience).toEqual(audienceState);
    expect(voice.getState().audienceChange).toMatchObject({ kind: "on", byUserId: HOST });
    voice.handleSignaling({
      type: "voice-audience",
      voiceChannelId: CHANNEL,
      audience: null,
      change: { kind: "off", byUserId: null, reason: "no-host" },
    });
    expect(voice.getState().audience).toBeNull();
    voice.leave();
    expect(voice.getState().audienceChange).toBeNull();
  });

  it("a host letting us talk unlocks the mic, keeps us muted, and clears the reason", async () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL);
    voice.handleSignaling(welcome("mesh"));
    await settle();
    voice.handleSignaling({
      type: "voice-speak-changed",
      voiceChannelId: CHANNEL,
      canSpeak: false,
      canStream: false,
      speakReason: "audience",
    });
    expect(voice.getState().speakReason).toBe("audience");
    expect(voice.getState().isMuted).toBe(true);
    voice.handleSignaling({
      type: "voice-speak-changed",
      voiceChannelId: CHANNEL,
      canSpeak: true,
      canStream: false,
    });
    expect(voice.getState().canSpeak).toBe(true);
    expect(voice.getState().speakReason).toBeNull();
    expect(voice.getState().isMuted).toBe(true);
  });

  it("silences, on this receiver, a peer the roster says may not speak", async () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL);
    voice.handleSignaling(welcome("mesh", [{ peerId: OTHER_PEER }]));
    await settle();
    const base = {
      userId: "00000000-0000-4000-8000-0000000000cc",
      displayName: "Me",
      avatarUrl: null,
      sharingScreen: false,
      muted: false,
      deafened: false,
      serverMuted: false,
    };
    voice.handleSignaling({
      type: "voice-roster",
      voiceChannelId: CHANNEL,
      participants: [
        // Our own lock is not a receiver's business.
        { ...base, peerId: PEER, canSpeak: false },
        { ...base, peerId: OTHER_PEER, userId: HOST, canSpeak: false },
      ],
    });
    expect(voice.getState().speakLockedPeerIds).toEqual([OTHER_PEER]);
    voice.handleSignaling({
      type: "voice-roster",
      voiceChannelId: CHANNEL,
      participants: [
        { ...base, peerId: PEER },
        { ...base, peerId: OTHER_PEER, userId: HOST, canSpeak: true },
      ],
    });
    expect(voice.getState().speakLockedPeerIds).toEqual([]);
  });
});

describe("a microphone that goes quiet on its own", () => {
  beforeEach(() => {
    installBrowserStubs();
    managers.length = 0;
    stoppedTracks.length = 0;
  });

  /**
   * A capture track that can end the way a real one does: by firing `ended`
   * at its listeners, which `track.stop()` (our own teardown) never does.
   */
  function endableMic(label: string) {
    const listeners = new Map<string, Set<() => void>>();
    const track = {
      ...fakeTrack(label),
      readyState: "live",
      addEventListener: (type: string, fn: () => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        listeners.get(type)?.delete(fn);
      },
      end() {
        track.readyState = "ended";
        for (const fn of [...(listeners.get("ended") ?? [])]) fn();
      },
      muted: false,
      /** The browser flags a source that stopped delivering; the track stays live. */
      goMute() {
        track.muted = true;
        for (const fn of [...(listeners.get("mute") ?? [])]) fn();
      },
      goUnmute() {
        track.muted = false;
        for (const fn of [...(listeners.get("unmute") ?? [])]) fn();
      },
    };
    return track;
  }

  function micDevices() {
    const opened: ReturnType<typeof endableMic>[] = [];
    /** Set to make every open after the first fail, like a device another app holds. */
    const control = {
      failOpens: false,
      /** Every open after the first comes back muted, like a headset switch left off. */
      openMuted: false,
      /** The microphone ids the browser lists. */
      inputs: ["mic-a"],
      /** When set, the next open waits for it (then it is cleared). */
      holdNext: null as Promise<void> | null,
    };
    const deviceListeners: Array<() => void> = [];
    const getUserMedia = vi.fn(async () => {
      if (control.holdNext && opened.length > 0) {
        const hold = control.holdNext;
        control.holdNext = null;
        await hold;
      }
      if (control.failOpens && opened.length > 0) {
        throw new Error("Could not start audio source");
      }
      const track = endableMic(`mic-${opened.length + 1}`);
      if (control.openMuted && opened.length > 0) {
        track.muted = true;
      }
      opened.push(track);
      return { getTracks: () => [track], getAudioTracks: () => [track] };
    });
    Object.defineProperty(globalThis.navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia,
        addEventListener: (type: string, fn: () => void) => {
          if (type === "devicechange") deviceListeners.push(fn);
        },
        removeEventListener: () => {},
        enumerateDevices: async () =>
          control.inputs.map((id) => ({ kind: "audioinput", deviceId: id, label: id })),
        getSupportedConstraints: () => ({ restrictOwnAudio: true }),
        getDisplayMedia: async () => fakeCapture("screen", false),
      },
    });
    return {
      getUserMedia,
      opened,
      control,
      plugDevice: () => deviceListeners.forEach((fn) => fn()),
    };
  }

  async function connectedMeshCall() {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    await voice.join(CHANNEL);
    voice.handleSignaling(welcome("mesh", [{ peerId: "other" }]));
    await settle();
    expect(voice.getState().status).toBe("connected");
    return voice;
  }

  it("reopens the microphone when the capture ends mid-call, instead of publishing silence until a rejoin", async () => {
    const { getUserMedia, opened } = micDevices();
    await connectedMeshCall();
    expect(getUserMedia).toHaveBeenCalledTimes(1);

    // A Bluetooth headset sleeps, a USB headset hiccups: the browser ends the
    // capture. The published (processed) track stays live and enabled, so
    // nothing else in the call would ever notice.
    opened[0]!.end();
    await settle();
    await settle();

    expect(getUserMedia).toHaveBeenCalledTimes(2);
    // The dead pipeline is released, not leaked alongside the new one.
    expect(stoppedTracks).toContain("mic-1");
    expect(stoppedTracks).not.toContain("mic-2");
  });

  it("watches the reopened microphone too", async () => {
    const { getUserMedia, opened } = micDevices();
    await connectedMeshCall();
    opened[0]!.end();
    await settle();
    await settle();
    opened[1]!.end();
    await settle();
    await settle();
    expect(getUserMedia).toHaveBeenCalledTimes(3);
  });

  it("gives up after a few reopens rather than looping on a device that dies every time", async () => {
    const { getUserMedia, opened } = micDevices();
    await connectedMeshCall();
    for (let i = 0; i < 6; i++) {
      opened[opened.length - 1]!.end();
      await settle();
      await settle();
    }
    // The join's own open, plus the three the budget allows.
    expect(getUserMedia).toHaveBeenCalledTimes(4);
  });

  it("does not reopen anything for a capture that ends after the call is left", async () => {
    const { getUserMedia, opened } = micDevices();
    const voice = await connectedMeshCall();
    voice.leave();
    await settle();
    opened[0]!.end();
    await settle();
    await settle();
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });

  describe("a capture that is muted and never ends", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("reopens it once it has stayed muted past the grace", async () => {
      const { getUserMedia, opened } = micDevices();
      await connectedMeshCall();
      vi.useFakeTimers();
      // Another app takes the device in exclusive mode: `mute`, no `ended`.
      opened[0]!.goMute();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(getUserMedia).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(getUserMedia).toHaveBeenCalledTimes(2);
      expect(stoppedTracks).toContain("mic-1");
    });

    it("leaves a blip alone", async () => {
      const { getUserMedia, opened } = micDevices();
      await connectedMeshCall();
      vi.useFakeTimers();
      opened[0]!.goMute();
      await vi.advanceTimersByTimeAsync(2_000);
      opened[0]!.goUnmute();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(getUserMedia).toHaveBeenCalledTimes(1);
    });
  });

  it("reopens on a LiveKit call as well, through the same swap", async () => {
    const { getUserMedia, opened } = micDevices();
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    voice.setSessionProvider(async () => sfuSession());
    await voice.join(CHANNEL);
    voice.handleSignaling(welcome("livekit"));
    await settle();
    expect(voice.getState().usingSfu).toBe(true);
    opened[0]!.end();
    await settle();
    await settle();
    expect(getUserMedia).toHaveBeenCalledTimes(2);
  });

  describe("when the device will not open again", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("tries again, then tells the person, instead of staying silently mute", async () => {
      const { getUserMedia, opened, control } = micDevices();
      const voice = await connectedMeshCall();
      vi.useFakeTimers();
      control.failOpens = true;
      opened[0]!.end();
      await vi.advanceTimersByTimeAsync(10);
      // First try, immediately.
      expect(getUserMedia).toHaveBeenCalledTimes(2);
      expect(voice.getState().micNotice).toBeNull();
      await vi.advanceTimersByTimeAsync(3_000);
      expect(getUserMedia).toHaveBeenCalledTimes(3);
      expect(voice.getState().micNotice).toBeNull();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(getUserMedia).toHaveBeenCalledTimes(4);
      // Out of tries: the card is up, and nothing loops.
      expect(voice.getState().micNotice).toBe("lost");
      await vi.advanceTimersByTimeAsync(120_000);
      expect(getUserMedia).toHaveBeenCalledTimes(4);
    });

    it("recovers on a later try and clears the error the failed ones left", async () => {
      const { getUserMedia, opened, control } = micDevices();
      const voice = await connectedMeshCall();
      vi.useFakeTimers();
      control.failOpens = true;
      opened[0]!.end();
      await vi.advanceTimersByTimeAsync(10);
      expect(voice.getState().error).toBeTruthy();
      control.failOpens = false;
      await vi.advanceTimersByTimeAsync(3_000);
      expect(getUserMedia).toHaveBeenCalledTimes(3);
      expect(opened).toHaveLength(2);
      expect(voice.getState().error).toBeNull();
      expect(voice.getState().micNotice).toBeNull();
    });

    /** Gives up, with the browser listing one microphone. */
    async function givenUp() {
      const rig = micDevices();
      const voice = await connectedMeshCall();
      vi.useFakeTimers();
      rig.control.failOpens = true;
      rig.opened[0]!.end();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(voice.getState().micNotice).toBe("lost");
      return { ...rig, voice };
    }

    it("tries once more when the list of microphones really changes, and clears the card on success", async () => {
      const { getUserMedia, opened, control, plugDevice, voice } = await givenUp();
      const before = getUserMedia.mock.calls.length;
      control.failOpens = false;
      control.inputs = ["mic-a", "mic-b"];
      plugDevice();
      await vi.advanceTimersByTimeAsync(10);
      expect(getUserMedia).toHaveBeenCalledTimes(before + 1);
      expect(opened).toHaveLength(2);
      expect(voice.getState().micNotice).toBeNull();
    });

    it("does not loop on devicechange events that carry no change (a reopen can raise one)", async () => {
      const { getUserMedia, control, plugDevice, voice } = await givenUp();
      const before = getUserMedia.mock.calls.length;
      // The same list, over and over: nothing to retry.
      for (let i = 0; i < 5; i++) {
        plugDevice();
        await vi.advanceTimersByTimeAsync(10);
      }
      expect(getUserMedia).toHaveBeenCalledTimes(before);
      // One real change, one attempt, even when it fails and fires again.
      control.inputs = ["mic-a", "mic-b"];
      for (let i = 0; i < 5; i++) {
        plugDevice();
        await vi.advanceTimersByTimeAsync(10);
      }
      expect(getUserMedia).toHaveBeenCalledTimes(before + 1);
      expect(voice.getState().micNotice).toBe("lost");
    });

    it("keeps its own small cap and never refills the main budget", async () => {
      const { getUserMedia, control, plugDevice } = await givenUp();
      const before = getUserMedia.mock.calls.length;
      for (let i = 0; i < 6; i++) {
        control.inputs = [...control.inputs, `mic-${i}`];
        plugDevice();
        await vi.advanceTimersByTimeAsync(10);
      }
      // Three real changes are all it allows, however many there are.
      expect(getUserMedia).toHaveBeenCalledTimes(before + 3);
    });
  });

  describe("a capture that stays muted because somebody muted it", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("gets one reopen, and a fresh capture that is muted too ends the episode quietly", async () => {
      const { getUserMedia, opened, control } = micDevices();
      const voice = await connectedMeshCall();
      vi.useFakeTimers();
      control.openMuted = true;
      opened[0]!.goMute();
      await vi.advanceTimersByTimeAsync(5_100);
      expect(getUserMedia).toHaveBeenCalledTimes(2);
      // The reopened capture came back muted: a headset switch, the OS.
      await vi.advanceTimersByTimeAsync(60_000);
      expect(getUserMedia).toHaveBeenCalledTimes(2);
      expect(voice.getState().micNotice).toBe("muted-by-system");
      // And it spent nothing else: a real failure afterwards still reopens.
      control.openMuted = false;
      opened[1]!.end();
      await vi.advanceTimersByTimeAsync(10);
      expect(getUserMedia).toHaveBeenCalledTimes(3);
      expect(voice.getState().micNotice).toBeNull();
    });

    it("never reports it as lost, however long it stays muted", async () => {
      const { getUserMedia, opened, control } = micDevices();
      const voice = await connectedMeshCall();
      vi.useFakeTimers();
      control.openMuted = true;
      opened[0]!.goMute();
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(getUserMedia).toHaveBeenCalledTimes(2);
      expect(voice.getState().micNotice).toBe("muted-by-system");
      expect(voice.getState().error).toBeNull();
    });

    it("ends the episode on unmute: the card goes, and the next mute is watched afresh", async () => {
      const { getUserMedia, opened, control } = micDevices();
      const voice = await connectedMeshCall();
      vi.useFakeTimers();
      control.openMuted = true;
      opened[0]!.goMute();
      await vi.advanceTimersByTimeAsync(5_100);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(voice.getState().micNotice).toBe("muted-by-system");
      opened[1]!.goUnmute();
      expect(voice.getState().micNotice).toBeNull();
      // A new episode: one more reopen is allowed.
      control.openMuted = false;
      opened[1]!.goMute();
      await vi.advanceTimersByTimeAsync(5_100);
      expect(getUserMedia).toHaveBeenCalledTimes(3);
    });

    it("a healthy replacement ends the episode: a genuinely new mute is reopened, not read as the same", async () => {
      const { getUserMedia, opened } = micDevices();
      const voice = await connectedMeshCall();
      vi.useFakeTimers();
      opened[0]!.goMute();
      await vi.advanceTimersByTimeAsync(5_100);
      expect(getUserMedia).toHaveBeenCalledTimes(2);
      // The replacement is healthy (a healthy track never emits `unmute`).
      // Well inside the two minutes, it is muted again.
      await vi.advanceTimersByTimeAsync(10_000);
      opened[1]!.goMute();
      await vi.advanceTimersByTimeAsync(5_100);
      expect(getUserMedia).toHaveBeenCalledTimes(3);
      expect(voice.getState().micNotice).toBeNull();
    });

    it("a mute that shows up shortly after the reopen is the same episode: one reopen in total", async () => {
      const { getUserMedia, opened } = micDevices();
      const voice = await connectedMeshCall();
      vi.useFakeTimers();
      opened[0]!.goMute();
      await vi.advanceTimersByTimeAsync(5_100);
      expect(getUserMedia).toHaveBeenCalledTimes(2);
      // The replacement opened healthy and the source reports its mute a
      // moment later, as a persistent hardware mute does.
      await vi.advanceTimersByTimeAsync(300);
      opened[1]!.goMute();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(getUserMedia).toHaveBeenCalledTimes(2);
      expect(voice.getState().micNotice).toBe("muted-by-system");
    });

    it("a new mute after the settle window is a new episode and is recovered", async () => {
      const { getUserMedia, opened } = micDevices();
      const voice = await connectedMeshCall();
      vi.useFakeTimers();
      opened[0]!.goMute();
      await vi.advanceTimersByTimeAsync(5_100);
      expect(getUserMedia).toHaveBeenCalledTimes(2);
      // Stayed un-muted past the window: the episode is over.
      await vi.advanceTimersByTimeAsync(3_100);
      opened[1]!.goMute();
      await vi.advanceTimersByTimeAsync(5_100);
      expect(getUserMedia).toHaveBeenCalledTimes(3);
      expect(voice.getState().micNotice).toBeNull();
    });

    it("an unrelated capture (the person picks another microphone) starts a clean episode", async () => {
      const { getUserMedia, opened } = micDevices();
      const voice = await connectedMeshCall();
      vi.useFakeTimers();
      opened[0]!.goMute();
      await vi.advanceTimersByTimeAsync(5_100);
      expect(getUserMedia).toHaveBeenCalledTimes(2);
      // Inside the settle window the person switches microphones by hand.
      await vi.advanceTimersByTimeAsync(500);
      await voice.setInputDevice("mic-a");
      await vi.advanceTimersByTimeAsync(50);
      expect(getUserMedia).toHaveBeenCalledTimes(3);
      // The new microphone is then muted, well inside two minutes: that is a
      // new episode of its own and gets its one reopen.
      await vi.advanceTimersByTimeAsync(1_000);
      opened[2]!.goMute();
      await vi.advanceTimersByTimeAsync(5_100);
      expect(getUserMedia).toHaveBeenCalledTimes(4);
      expect(voice.getState().micNotice).toBeNull();
    });

    it("cancels the settle timer when the call is left", async () => {
      const { opened } = micDevices();
      const voice = await connectedMeshCall();
      vi.useFakeTimers();
      opened[0]!.goMute();
      await vi.advanceTimersByTimeAsync(5_100);
      // The replacement is up and its settle window is running.
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      voice.leave();
      expect(vi.getTimerCount()).toBe(0);
    });

    it("never calls a muted capture lost when the reopen budget is spent", async () => {
      const { getUserMedia, opened } = micDevices();
      const voice = await connectedMeshCall();
      // The three reopens the budget allows, used up by genuine faults.
      for (let i = 0; i < 3; i++) {
        opened[opened.length - 1]!.end();
        await settle();
        await settle();
      }
      expect(getUserMedia).toHaveBeenCalledTimes(4);
      vi.useFakeTimers();
      // A headset switch flipped once more: muted, no budget left.
      opened[opened.length - 1]!.goMute();
      await vi.advanceTimersByTimeAsync(5_100);
      expect(getUserMedia).toHaveBeenCalledTimes(4);
      expect(voice.getState().micNotice).toBe("muted-by-system");
    });

    it("clears a lost card when the capture delivers again (unmute)", async () => {
      const { opened, control } = micDevices();
      const voice = await connectedMeshCall();
      vi.useFakeTimers();
      control.failOpens = true;
      opened[0]!.end();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(voice.getState().micNotice).toBe("lost");
      opened[0]!.goUnmute();
      expect(voice.getState().micNotice).toBeNull();
    });

    it("does not retry a muted episode's reopen when that reopen fails", async () => {
      const { getUserMedia, opened, control } = micDevices();
      const voice = await connectedMeshCall();
      vi.useFakeTimers();
      control.failOpens = true;
      opened[0]!.goMute();
      await vi.advanceTimersByTimeAsync(5_100);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(getUserMedia).toHaveBeenCalledTimes(2);
      expect(voice.getState().micNotice).toBe("lost");
    });
  });

  describe("a replacement that is installed and then fails to reach the senders", () => {
    afterEach(() => {
      vi.useRealTimers();
      replaceTrackFailures = 0;
    });

    it("is the recovery target: it is retried, not left stuck on the dead pipeline", async () => {
      const { getUserMedia, opened } = micDevices();
      const voice = await connectedMeshCall();
      vi.useFakeTimers();
      replaceTrackFailures = 1;
      opened[0]!.end();
      await vi.advanceTimersByTimeAsync(10);
      // The replacement opened (mic-2) and the sender refused it.
      expect(getUserMedia).toHaveBeenCalledTimes(2);
      expect(voice.getState().error).toBeTruthy();
      await vi.advanceTimersByTimeAsync(3_100);
      // Retried against the replacement, and this time it lands.
      expect(getUserMedia).toHaveBeenCalledTimes(3);
      expect(stoppedTracks).toContain("mic-2");
      expect(voice.getState().error).toBeNull();
      expect(voice.getState().micNotice).toBeNull();
    });

    it("keeps the card on the replacement when a devicechange retry installs it and the senders refuse", async () => {
      const { getUserMedia, opened, control, plugDevice } = micDevices();
      const voice = await connectedMeshCall();
      vi.useFakeTimers();
      control.failOpens = true;
      opened[0]!.end();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(voice.getState().micNotice).toBe("lost");

      control.failOpens = false;
      replaceTrackFailures = 1;
      control.inputs = ["mic-a", "mic-b"];
      plugDevice();
      await vi.advanceTimersByTimeAsync(10);
      // Installed, then refused: still not delivering, so still told.
      expect(opened).toHaveLength(2);
      expect(voice.getState().micNotice).toBe("lost");

      // The next real change is acted on (it used to exit at a stale guard).
      const before = getUserMedia.mock.calls.length;
      control.inputs = ["mic-a", "mic-b", "mic-c"];
      plugDevice();
      await vi.advanceTimersByTimeAsync(10);
      expect(getUserMedia).toHaveBeenCalledTimes(before + 1);
      expect(voice.getState().micNotice).toBeNull();
    });
  });

  describe("a recovery that outlives its call", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("does not touch the card of the call that is there now", async () => {
      const { opened, control } = micDevices();
      const { transport } = createTransport();
      const voice = createVoiceController(transport);
      await voice.join(CHANNEL);
      voice.handleSignaling(welcome("mesh", [{ peerId: "other" }]));
      await settle();
      // The reopen is waiting on the device when the person leaves and comes back.
      let release!: () => void;
      control.holdNext = new Promise<void>((resolve) => {
        release = resolve;
      });
      opened[0]!.end();
      await settle();
      voice.leave();
      await voice.join(CHANNEL);
      voice.handleSignaling(welcome("mesh", [{ peerId: "other" }]));
      await settle();
      expect(voice.getState().status).toBe("connected");

      // The new call has its own card: a source muted on purpose.
      vi.useFakeTimers();
      control.openMuted = true;
      opened[opened.length - 1]!.goMute();
      await vi.advanceTimersByTimeAsync(5_100);
      await vi.advanceTimersByTimeAsync(5_100);
      expect(voice.getState().micNotice).toBe("muted-by-system");

      // Now the old call's reopen comes back. It belongs to nobody.
      release();
      await vi.advanceTimersByTimeAsync(50);
      expect(voice.getState().micNotice).toBe("muted-by-system");
    });
  });

  describe("a devicechange heard while the call is not connected", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("is kept and acted on once the call is connected again", async () => {
      const { getUserMedia, opened, control, plugDevice } = micDevices();
      const { transport } = createTransport();
      const voice = createVoiceController(transport);
      await voice.join(CHANNEL);
      voice.handleSignaling(welcome("mesh", [{ peerId: "other" }]));
      await settle();
      vi.useFakeTimers();
      control.failOpens = true;
      opened[0]!.end();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(voice.getState().micNotice).toBe("lost");
      const before = getUserMedia.mock.calls.length;

      // The socket drops and the resume grace runs out: the seat is retaken.
      voice.notifyDisconnected();
      await vi.advanceTimersByTimeAsync(91_000);
      expect(voice.getState().status).toBe("joining");

      // The headset comes back while the call is joining.
      control.failOpens = false;
      control.inputs = ["mic-a", "mic-b"];
      plugDevice();
      await vi.advanceTimersByTimeAsync(10);
      expect(getUserMedia).toHaveBeenCalledTimes(before);

      voice.handleSignaling(welcome("mesh", [{ peerId: "other" }]));
      await vi.advanceTimersByTimeAsync(2_500);
      expect(voice.getState().status).toBe("connected");
      expect(getUserMedia).toHaveBeenCalledTimes(before + 1);
      expect(voice.getState().micNotice).toBeNull();
    });
  });

  describe("the card after a recovery", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("is cleared by leaving the call", async () => {
      const { opened, control } = micDevices();
      const voice = await connectedMeshCall();
      vi.useFakeTimers();
      control.failOpens = true;
      opened[0]!.end();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(voice.getState().micNotice).toBe("lost");
      voice.leave();
      expect(voice.getState().micNotice).toBeNull();
    });

    it("clears the recovery timer on leave", async () => {
      vi.useFakeTimers();
      const { opened } = micDevices();
      const { transport } = createTransport();
      const voice = createVoiceController(transport);
      await voice.join(CHANNEL);
      const before = vi.getTimerCount();
      // Not connected yet, so the fault waits on a timer.
      opened[0]!.end();
      await vi.advanceTimersByTimeAsync(10);
      expect(vi.getTimerCount()).toBe(before + 1);
      voice.leave();
      // Gone with the call, not left to fire into the next one.
      expect(vi.getTimerCount()).toBeLessThan(before + 1);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  it("does not drop a fault that arrives while the call is still joining", async () => {
    vi.useFakeTimers();
    try {
      const { getUserMedia, opened } = micDevices();
      const { transport } = createTransport();
      const voice = createVoiceController(transport);
      await voice.join(CHANNEL);
      expect(voice.getState().status).toBe("joining");
      opened[0]!.end();
      await vi.advanceTimersByTimeAsync(10);
      // Not connected yet: nothing may be swapped into a call that is not up.
      expect(getUserMedia).toHaveBeenCalledTimes(1);
      voice.handleSignaling(welcome("mesh", [{ peerId: "other" }]));
      await vi.advanceTimersByTimeAsync(2_500);
      expect(voice.getState().status).toBe("connected");
      expect(getUserMedia).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("resumes a context that was suspended under the call, and reopens only if it will not run", async () => {
    const { getUserMedia } = micDevices();
    const contexts: Array<{
      state: string;
      suspend: () => void;
      resumeWorks: boolean;
    }> = [];
    const Base = (globalThis as unknown as { AudioContext: new () => object })
      .AudioContext;
    (globalThis as unknown as { AudioContext: unknown }).AudioContext = class extends Base {
      state = "running";
      resumeWorks = true;
      private listeners = new Set<() => void>();
      constructor() {
        super();
        contexts.push(this);
      }
      addEventListener(type: string, fn: () => void) {
        if (type === "statechange") this.listeners.add(fn);
      }
      removeEventListener(type: string, fn: () => void) {
        if (type === "statechange") this.listeners.delete(fn);
      }
      suspend() {
        this.state = "suspended";
        for (const fn of [...this.listeners]) fn();
      }
      resume() {
        if (this.resumeWorks) this.state = "running";
        return this.resumeWorks ? Promise.resolve() : Promise.reject(new Error("no"));
      }
    };

    await connectedMeshCall();
    expect(getUserMedia).toHaveBeenCalledTimes(1);

    // A context the browser suspended and lets run again: resumed in place,
    // no second capture.
    contexts[0]!.suspend();
    await settle();
    await settle();
    expect(contexts[0]!.state).toBe("running");
    expect(getUserMedia).toHaveBeenCalledTimes(1);

    // One that refuses to run: the published track would be silence, so the
    // pipeline is rebuilt.
    contexts[0]!.resumeWorks = false;
    contexts[0]!.suspend();
    await settle();
    await settle();
    expect(getUserMedia).toHaveBeenCalledTimes(2);
  });
});

/**
 * Deafening and the mic are coupled the way Discord couples them.
 *
 * The user-panel buttons, the in-call mute button, Ctrl+Shift+D and the
 * desktop global shortcut all call `toggleDeafen` / `toggleMute` here.
 */
describe("deafen restores the mic the person had", () => {
  beforeEach(() => {
    installBrowserStubs();
    managers.length = 0;
    sfuMuteCalls.length = 0;
    vi.mocked(connectLiveKit).mockClear();
  });

  async function connected(transport: "mesh" | "livekit" = "mesh") {
    const { transport: rt, sent } = createTransport();
    const voice = createVoiceController(rt);
    if (transport === "livekit") {
      voice.setSessionProvider(async () => sfuSession());
    }
    await voice.join(CHANNEL);
    voice.handleSignaling(welcome(transport));
    await settle();
    return { voice, sent };
  }

  it("puts an open mic back when hearing returns", async () => {
    const { voice } = await connected();
    voice.toggleDeafen();
    expect(voice.getState().isDeafened).toBe(true);
    expect(voice.getState().isMuted).toBe(true);
    voice.toggleDeafen();
    expect(voice.getState().isDeafened).toBe(false);
    expect(voice.getState().isMuted).toBe(false);
  });

  it("leaves a muted mic muted across deafen and undeafen", async () => {
    const { voice } = await connected();
    voice.toggleMute();
    voice.toggleDeafen();
    voice.toggleDeafen();
    expect(voice.getState().isDeafened).toBe(false);
    expect(voice.getState().isMuted).toBe(true);
    expect(voice.getState().isTransmitting).toBe(false);
  });

  it("keeps a mute chosen while deafened", async () => {
    const { voice } = await connected();
    voice.toggleDeafen();
    voice.setMuted(true);
    voice.toggleDeafen();
    expect(voice.getState().isDeafened).toBe(false);
    expect(voice.getState().isMuted).toBe(true);
  });

  it("undeafens when the mic button unmutes", async () => {
    const { voice } = await connected();
    voice.toggleMute();
    voice.toggleDeafen();
    voice.toggleMute();
    expect(voice.getState().isDeafened).toBe(false);
    expect(voice.getState().isMuted).toBe(false);
  });

  it("reopens an open mic after a room switch and undeafen", async () => {
    const other = "00000000-0000-4000-8000-0000000000ee";
    const { voice } = await connected();
    voice.toggleDeafen();
    await voice.join(other, { startMuted: false });
    voice.handleSignaling(welcome("mesh", [], other));
    await settle();
    voice.toggleDeafen();
    expect(voice.getState().isDeafened).toBe(false);
    expect(voice.getState().isMuted).toBe(false);
  });

  it("stays muted through a room switch and the undeafen after it", async () => {
    const other = "00000000-0000-4000-8000-0000000000ee";
    const { voice } = await connected();
    voice.toggleMute();
    voice.toggleDeafen();
    await voice.join(other, { startMuted: false });
    voice.handleSignaling(welcome("mesh", [], other));
    await settle();
    expect(voice.getState().isDeafened).toBe(true);
    expect(voice.getState().isMuted).toBe(true);
    voice.toggleDeafen();
    expect(voice.getState().isDeafened).toBe(false);
    expect(voice.getState().isMuted).toBe(true);
  });

  it("keeps an open mic choice when a join times out while deafened and is retried", async () => {
    const { transport } = createTransport();
    const voice = createVoiceController(transport);
    vi.useFakeTimers();
    try {
      await voice.join(CHANNEL);
      // Deafen while the join is still waiting for its welcome, then let the
      // join time out so the controller is idle and still deafened.
      voice.toggleDeafen();
      await vi.advanceTimersByTimeAsync(13_000);
      expect(voice.getState().status).toBe("idle");
      expect(voice.getState().isDeafened).toBe(true);
      expect(voice.getState().isMuted).toBe(true);

      await voice.join(CHANNEL);
      voice.handleSignaling(welcome("mesh"));
      await vi.advanceTimersByTimeAsync(0);
      // Still deafened after the join: the outgoing mic stays closed.
      expect(voice.getState().isDeafened).toBe(true);
      expect(voice.getState().isMuted).toBe(true);
      expect(voice.getState().isTransmitting).toBe(false);

      voice.toggleDeafen();
      expect(voice.getState().isDeafened).toBe(false);
      expect(voice.getState().isMuted).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not publish an open mic on the SFU when undeafen restores a mute", async () => {
    const { voice } = await connected("livekit");
    voice.toggleMute();
    // The stub records. Clearing after this is what makes the next expect
    // mean "undeafen did not open it", rather than "nothing was called".
    expect(sfuMuteCalls.at(-1)).toBe(true);
    sfuMuteCalls.length = 0;
    voice.toggleDeafen();
    voice.toggleDeafen();
    expect(voice.getState().isMuted).toBe(true);
    expect(sfuMuteCalls).not.toContain(false);
  });

  it("publishes the mic on the SFU when undeafen restores an open one", async () => {
    const { voice } = await connected("livekit");
    sfuMuteCalls.length = 0;
    voice.toggleDeafen();
    voice.toggleDeafen();
    expect(voice.getState().isMuted).toBe(false);
    expect(sfuMuteCalls).toContain(false);
  });

  it("keeps a moderator mute that arrived during a room switch", async () => {
    const other = "00000000-0000-4000-8000-0000000000ee";
    const { voice } = await connected();
    voice.toggleDeafen();
    await voice.join(other, { startMuted: false });
    const arrived = welcome("mesh", [], other);
    voice.handleSignaling({
      ...arrived,
      self: { ...arrived.self, serverMuted: true },
    });
    await settle();
    expect(voice.getState().isDeafened).toBe(true);
    expect(voice.getState().self?.serverMuted).toBe(true);
    voice.handleSignaling({
      type: "peer-updated",
      peer: { ...arrived.self, serverMuted: false, muted: true },
    } as never);
    expect(voice.getState().self?.serverMuted).toBe(false);
    voice.toggleDeafen();
    expect(voice.getState().isDeafened).toBe(false);
    expect(voice.getState().isMuted).toBe(true);
  });
});

/**
 * `share.endedEarly`: every way a share can end inside its first ten seconds
 * says why, as a closed enum, on the console line a person can copy. The Faro
 * half and the limit are pinned in `lib/share-ended-early.test.ts`; this is the
 * join between each trigger in the controller and its reason.
 */
describe("share.endedEarly", () => {
  let now = 1_000_000;
  let warn: MockInstance<typeof console.warn>;

  beforeEach(() => {
    installBrowserStubs();
    managers.length = 0;
    stoppedTracks.length = 0;
    sfuScreenPublishes.length = 0;
    now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // An earlier suite may have left its own spy on `console.warn`; spying
    // again returns that one with its calls, so start from nothing.
    warn.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** The fields of every early-end line the console got. */
  function lines(): Record<string, string>[] {
    return warn.mock.calls
      .filter((call) => call[0] === "[pqp] screen share ended early")
      .map((call) => call[1] as Record<string, string>);
  }

  async function connected(transport: "mesh" | "livekit" = "mesh") {
    const { transport: wire } = createTransport();
    const voice = createVoiceController(wire);
    if (transport === "livekit") {
      voice.setSessionProvider(async () => sfuSession());
    }
    await voice.join(CHANNEL);
    voice.handleSignaling(welcome(transport));
    await settle();
    return voice;
  }

  it("says track-ended, with the surface and sound, when the source ends", async () => {
    const capture = fakeCapture("e-1", true, "window");
    displayMedia = async () => capture;
    const voice = await connected();
    await voice.startScreenShare();
    now += 3_000;
    capture.getVideoTracks()[0]!.onended?.();
    await settle();
    expect(lines()).toEqual([
      {
        reason: "track-ended",
        surface: "window",
        audio: "with",
        platform: "web",
        transport: "mesh",
        elapsedBucket: "2to5s",
      },
    ]);
  });

  it("says refused-by-server on the SFU when the voice server turns the share down", async () => {
    displayMedia = async () => fakeCapture("e-2", false, "monitor");
    const voice = await connected("livekit");
    await voice.startScreenShare();
    now += 500;
    voice.handleSignaling({ type: "screen-share-denied", voiceChannelId: CHANNEL });
    await settle();
    expect(lines()).toEqual([
      {
        reason: "refused-by-server",
        surface: "screen",
        audio: "without",
        platform: "web",
        transport: "sfu",
        elapsedBucket: "lt2s",
      },
    ]);
  });

  it("says user-stopped for a stop inside the window and nothing after it", async () => {
    displayMedia = async () => fakeCapture("e-3", false, "browser");
    const voice = await connected();
    await voice.startScreenShare();
    now += 6_000;
    await voice.stopScreenShare();
    expect(lines()).toMatchObject([
      { reason: "user-stopped", surface: "tab", elapsedBucket: "5to10s" },
    ]);

    warn.mockClear();
    displayMedia = async () => fakeCapture("e-3b", false);
    await voice.startScreenShare();
    now += 10_000;
    await voice.stopScreenShare();
    expect(lines()).toEqual([]);
  });

  it("says nothing when the source ends after ten seconds", async () => {
    const capture = fakeCapture("e-4", false);
    displayMedia = async () => capture;
    const voice = await connected();
    await voice.startScreenShare();
    now += 30_000;
    capture.getVideoTracks()[0]!.onended?.();
    await settle();
    expect(lines()).toEqual([]);
  });

  it("says room-left when the call ends under a fresh share", async () => {
    displayMedia = async () => fakeCapture("e-5", false);
    const voice = await connected();
    await voice.startScreenShare();
    now += 1_000;
    voice.leave();
    expect(lines()).toMatchObject([{ reason: "room-left", surface: "unknown" }]);
  });

  it("says republish-failed when the voice server rejects the publish, and forwards no error text", async () => {
    displayMedia = async () => fakeCapture("e-6", false, "window");
    const voice = await connected("livekit");
    const session = (await vi.mocked(connectLiveKit).mock.results.at(-1)!.value) as {
      publishScreen: () => Promise<void>;
    };
    session.publishScreen = async () => {
      throw new Error("publish rejected: C:\\secret\\path");
    };
    await voice.startScreenShare();
    expect(lines()).toMatchObject([
      { reason: "republish-failed", surface: "window", transport: "sfu" },
    ]);
    expect(JSON.stringify(warn.mock.calls.filter((c) => c[0] === "[pqp] screen share ended early"))).not.toContain(
      "secret",
    );
  });

  it("says transport-changed when the room moves to a transport this client cannot follow", async () => {
    displayMedia = async () => fakeCapture("e-9", false, "monitor");
    const voice = await connected();
    await voice.startScreenShare();
    now += 4_000;
    voice.handleSignaling({
      type: "voice-transport-unsupported",
      voiceChannelId: CHANNEL,
      transport: "livekit",
      reason: "promoted",
    });
    await settle();
    expect(lines()).toMatchObject([
      { reason: "transport-changed", surface: "screen", transport: "mesh", elapsedBucket: "2to5s" },
    ]);
  });

  it("says permission-denied when the operating system refuses the capture", async () => {
    displayMedia = async () => {
      const err = new Error("Permission denied by system");
      err.name = "NotAllowedError";
      throw err;
    };
    const voice = await connected();
    await voice.startScreenShare();
    expect(lines()).toEqual([
      {
        reason: "permission-denied",
        surface: "unknown",
        audio: "without",
        platform: "web",
        transport: "mesh",
        elapsedBucket: "lt2s",
      },
    ]);
  });

  it("says capture-failed, and that the sound was the casualty when it was asked for", async () => {
    displayMedia = async () => {
      const err = new Error("Could not start video source");
      err.name = "NotReadableError";
      throw err;
    };
    const voice = await connected();
    await voice.startScreenShare(true);
    expect(lines()).toMatchObject([{ reason: "capture-failed", audio: "failed" }]);
  });

  it("says nothing when the person simply closes the picker", async () => {
    displayMedia = async () => {
      const err = new Error("Permission denied");
      err.name = "NotAllowedError";
      throw err;
    };
    const voice = await connected();
    await voice.startScreenShare();
    expect(lines()).toEqual([]);
  });

  it("marks the sound as failed when it ends under a share that then ends early", async () => {
    const capture = fakeCapture("e-7", true, "monitor");
    displayMedia = async () => capture;
    const voice = await connected();
    await voice.startScreenShare();
    capture.getAudioTracks()[0]!.onended?.();
    await settle();
    now += 1_500;
    capture.getVideoTracks()[0]!.onended?.();
    await settle();
    expect(lines()).toMatchObject([{ reason: "track-ended", audio: "failed" }]);
  });

  it("never puts a capture label, a title or an id on the line", async () => {
    const capture = fakeCapture("e-8", false, "window");
    (capture.getVideoTracks()[0] as unknown as { label: string }).label =
      "Chrome - Bank statement - rafael@example.com";
    displayMedia = async () => capture;
    const voice = await connected();
    await voice.startScreenShare();
    capture.getVideoTracks()[0]!.onended?.();
    await settle();
    const text = JSON.stringify(warn.mock.calls);
    expect(text).not.toContain("Bank statement");
    expect(text).not.toContain("rafael@example.com");
    expect(text).not.toContain(CHANNEL);
    expect(text).not.toContain(PEER);
  });
});
