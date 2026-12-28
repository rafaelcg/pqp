// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DmSummary } from "@pqp/shared";
import type { VoiceState } from "@/hooks/use-voice";
import { TooltipProvider } from "@/components/ui/tooltip";
import { translateMessage, type MessageKey } from "@/lib/i18n";
import { resetRedesignForTests, setRedesignFlag } from "@/lib/redesign";

vi.mock("@/lib/remote-video-binding", () => ({
  bindRemoteVideo: () => () => {},
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const sounds = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn() }));
vi.mock("@/lib/sounds", async (original) => ({
  ...(await original<typeof import("@/lib/sounds")>()),
  startSoundLoop: sounds.start,
  stopSoundLoop: sounds.stop,
}));

const { DmCallStage } = await import("./dm-call-stage");

const base: VoiceState = {
  status: "connected",
  peerId: "peer-me",
  remotePeers: [],
  uplinkBps: null,
  isMuted: false,
  isDeafened: false,
  canSpeak: true,
  canStream: true,
  canManageMusic: true,
  canUseSoundboard: false,
  canManageSoundboard: false,
  isAudienceSeat: false,
  inputMode: "voice-activity",
  isTransmitting: false,
  error: null,
  errorKind: null,
  dismissedCameraPeerIds: [],
  notice: null,
  micFallback: null,
  audioHealthPrompt: null,
  voiceChannelId: "33333333-3333-4333-8333-333333333333",
  self: null,
  speakingPeerIds: [],
  serverMutedPeerIds: [],
  speakLockedPeerIds: [],
  speakReason: null,
  audience: null,
  audienceChange: null,
  handRaisedAt: null,
  occupancy: {},
  peerVolumes: {},
  screenVolumes: {},
  usingSfu: false,
  transportFailure: null,
  roomTransport: "mesh",
  canPromoteTransport: false,
  capacityRoseFrom: null,
  isSharingScreen: false,
  isSharingMic: false,
  micInStream: true,
  voiceTrackMode: "junto",
  screenSharePeerIds: [],
  cameraPeerIds: [],
  focusedScreenPeerId: null,
  dismissedSharePeerIds: [],
  audibleScreenPeerIds: [],
  localScreenStream: null,
  isSharingScreenAudio: false,
  isSharingSystemAudio: false,
  isShareCursorVisible: false,
  shareCaptureHint: null,
  screenShareAudioFailed: false,
  screenShareError: null,
  watchPartyShareSilent: false,
  sharePublishRecovering: false,
  incomingCalls: [],
  isCameraOn: false,
  localCameraStream: null,
  callDeclinedUserIds: [],
  liveStream: null,
  channelLive: {},
  channelMusic: {},
};

const CHANNEL = "33333333-3333-4333-8333-333333333333";
const person = (id: string, displayName: string) => ({
  id,
  displayName,
  tag: `${id}#0001`,
  avatarUrl: null,
});
const BIA = person("user-bia", "Bia");
const DUDU = person("user-dudu", "Dudu");
const seat = (who: typeof BIA) =>
  ({
    peerId: `peer-${who.id}`,
    userId: who.id,
    displayName: who.displayName,
    avatarUrl: null,
    connectionState: "connected",
    cameraStream: null,
    screenStream: null,
    screenAudioStream: null,
  }) as unknown as VoiceState["remotePeers"][number];

/** What the server gives a ring (`CALL_RING_TIMEOUT_MS`). */
const RING_MS = 45_000;

let root: Root;
let host: HTMLElement;

function render(over: Partial<VoiceState>, called = [BIA]) {
  act(() =>
    root.render(
      <TooltipProvider>
        <DmCallStage
          conversation={
            { channelId: CHANNEL, participants: called } as unknown as DmSummary
          }
          currentUser={{ id: "user-me", displayName: "Eu", avatarUrl: null }}
          voiceState={{ ...base, ...over }}
          videoQuality="720p"
          onJoinCall={() => {}}
          onLeave={() => {}}
          onToggleMute={() => {}}
          onDismissMicFallbackNotice={() => {}}
          onToggleCamera={() => {}}
          onVideoQualityChange={() => {}}
        />
      </TooltipProvider>,
    ),
  );
}
/** The last word on the ringing sound. */
const sounding = () =>
  Math.max(0, ...sounds.start.mock.invocationCallOrder) >
  Math.max(0, ...sounds.stop.mock.invocationCallOrder);
const says = (key: MessageKey, name?: string) =>
  host.textContent!.split(translateMessage(key, name ? { name } : undefined))
    .length - 1;
const rung = (met: string[] = []) => ({
  callRungAt: Date.now(),
  callMetUserIds: met,
});

beforeEach(() => {
  vi.useFakeTimers();
  sounds.start.mockClear();
  sounds.stop.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  resetRedesignForTests();
  vi.useRealTimers();
});

describe.each([
  ["the classic look", false],
  ["the new look", true],
])("a ring that ends, in %s", (_name, redesign) => {
  beforeEach(() => act(() => setRedesignFlag(redesign)));

  it("rings while their phone does", () => {
    render(rung());
    expect(sounding()).toBe(true);
    expect(says("call.panel.calling")).toBeGreaterThan(0);
  });

  it("stops when they decline, and says it once", () => {
    const sent = rung();
    render(sent);
    render({ ...sent, callDeclinedUserIds: [BIA.id] });
    expect(sounding()).toBe(false);
    expect(says("call.panel.calling")).toBe(0);
    expect(says("call.panel.declined", "Bia")).toBe(1);
  });

  it("stops when nobody picks up, and a late answer still connects", () => {
    const sent = rung();
    render(sent);
    act(() => void vi.advanceTimersByTime(RING_MS + 10));
    expect(sounding()).toBe(false);
    expect(says("call.panel.calling")).toBe(0);
    expect(says("call.panel.noAnswer", "Bia")).toBe(1);
    render({ ...sent, callMetUserIds: [BIA.id], remotePeers: [seat(BIA)] });
    expect(says("call.panel.noAnswer", "Bia")).toBe(0);
    expect(sounding()).toBe(false);
  });

  it("does not ring again when they hang up", () => {
    const met = rung([BIA.id]);
    render({ ...met, remotePeers: [seat(BIA)] });
    render(met);
    expect(sounding()).toBe(false);
    expect(says("call.panel.calling")).toBe(0);
    expect(says("call.panel.left", "Bia")).toBe(1);
  });

  it("does not ring for a call this side answered", () => {
    render({ callMetUserIds: [BIA.id] });
    expect(sounding()).toBe(false);
    expect(says("call.panel.left", "Bia")).toBe(1);
  });

  it("says they are in another call and keeps ringing", () => {
    const sent = rung();
    render(sent);
    const busy = { state: "ringing" as const, busyUserIds: [BIA.id] };
    render({ ...sent, callRing: busy });
    expect(sounding()).toBe(true);
    expect(says("call.panel.busy", "Bia")).toBe(1);
    // They left the other call.
    render({ ...sent, callRing: { ...busy, busyUserIds: [] } });
    expect(sounding()).toBe(true);
    expect(says("call.panel.busy", "Bia")).toBe(0);
    expect(says("call.panel.calling")).toBeGreaterThan(0);
    // A list that arrives with their no is about nobody.
    render({ ...sent, callRing: busy, callDeclinedUserIds: [BIA.id] });
    expect(says("call.panel.busy", "Bia")).toBe(0);
    expect(says("call.panel.declined", "Bia")).toBe(1);
  });

  it("ends when the server says so, not on our count", () => {
    const sent = rung();
    const ringing = { state: "ringing" as const, busyUserIds: [] };
    render({ ...sent, callRing: ringing });
    act(() => void vi.advanceTimersByTime(RING_MS + 1_000));
    expect(sounding()).toBe(true);
    render({ ...sent, callRing: { state: "ended", busyUserIds: [] } });
    expect(sounding()).toBe(false);
    expect(says("call.panel.noAnswer", "Bia")).toBe(1);
  });

  it("never says nobody answered while an answer is on its way", () => {
    // Answered on the other API machine: the news arrives before the seat.
    const answered = {
      ...rung(),
      callRing: { state: "ended" as const, busyUserIds: [], reason: "answered" as const },
    };
    render(answered);
    expect(says("call.panel.noAnswer", "Bia")).toBe(0);
    render({ ...answered, callMetUserIds: [BIA.id], remotePeers: [seat(BIA)] });
    expect(sounding()).toBe(false);
    render({ ...answered, callMetUserIds: [BIA.id] });
    expect(says("call.panel.left", "Bia")).toBe(1);
  });

  it("does not ring forever when the server's end never comes", () => {
    const sent = rung();
    render({ ...sent, callRing: { state: "ringing", busyUserIds: [BIA.id] } });
    act(() => void vi.advanceTimersByTime(RING_MS + 6_000));
    expect(sounding()).toBe(false);
    expect(says("call.panel.busy", "Bia")).toBe(0);
    expect(says("call.panel.noAnswer", "Bia")).toBe(1);
  });

  it("gives a group one line, whoever it is about", () => {
    const sent = rung();
    const both = [BIA, DUDU];
    render({ ...sent, callRing: { state: "ringing", busyUserIds: [DUDU.id] } }, both);
    expect(says("call.panel.busy", "Dudu")).toBe(1);
    render(
      { ...sent, callRing: { state: "ringing", busyUserIds: [BIA.id, DUDU.id] } },
      both,
    );
    expect(says("call.panel.busy", "Bia")).toBe(0);
    expect(host.textContent).toContain(
      translateMessage("call.panel.busyMany", { count: 2 }),
    );
    expect(says("call.panel.calling")).toBeGreaterThan(0);
  });

  it("keeps ringing a group while one phone still rings", () => {
    const sent = rung();
    const both = [BIA, DUDU];
    render({ ...sent, callDeclinedUserIds: [BIA.id] }, both);
    expect(sounding()).toBe(true);
    // Bia came and went, and Dudu's phone still rings.
    render({ ...sent, callMetUserIds: [BIA.id] }, both);
    expect(sounding()).toBe(true);
    render({ ...sent, callDeclinedUserIds: [BIA.id, DUDU.id] }, both);
    expect(sounding()).toBe(false);
    expect(says("call.panel.nobodyAnswered")).toBe(1);
    render({ ...sent, callMetUserIds: [BIA.id, DUDU.id] }, both);
    expect(sounding()).toBe(false);
    expect(says("call.panel.onlyYou")).toBe(1);
  });
});
