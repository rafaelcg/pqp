// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DmSummary } from "@pqp/shared";
import type { VoiceState } from "@/hooks/use-voice";
import { TooltipProvider } from "@/components/ui/tooltip";
import { PrivateCallLine } from "@/components/voice/call-lobby";
import { CALL_RING_MS } from "@/lib/private-call";
import { translateMessage } from "@/lib/i18n";
import { resetRedesignForTests, setRedesignFlag } from "@/lib/redesign";

vi.mock("@/lib/remote-video-binding", () => ({
  bindRemoteVideo: () => () => {},
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { DmCallStage } = await import("./dm-call-stage");

const fakeStream = () =>
  ({
    getTracks: () => [],
    getAudioTracks: () => [],
    getVideoTracks: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
  }) as unknown as MediaStream;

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
const seat = (who: typeof BIA, cameraStream: MediaStream | null = null) =>
  ({
    peerId: `peer-${who.id}`,
    userId: who.id,
    displayName: who.displayName,
    avatarUrl: null,
    connectionState: "connected",
    cameraStream,
    screenStream: null,
    screenAudioStream: null,
  }) as unknown as VoiceState["remotePeers"][number];

let root: Root;
let host: HTMLElement;
const ringAgain = vi.fn();

function render(over: Partial<VoiceState>, called = [BIA], phoneRoom = true) {
  const voiceState = { ...base, ...over };
  act(() =>
    root.render(
      <TooltipProvider>
        <p data-testid="line">
          <PrivateCallLine
            voiceState={voiceState}
            channelId={CHANNEL}
            invited={called.map((one) => one.id)}
            subtitle="bia#0001"
            chatOpen={false}
          />
        </p>
        <DmCallStage
          conversation={
            { channelId: CHANNEL, participants: called } as unknown as DmSummary
          }
          currentUser={{ id: "user-me", displayName: "Eu", avatarUrl: null }}
          voiceState={voiceState}
          videoQuality="720p"
          composerHidden
          onJoinCall={() => {}}
          onLeave={() => {}}
          onToggleMute={() => {}}
          onDismissMicFallbackNotice={() => {}}
          onToggleCamera={() => {}}
          onVideoQualityChange={() => {}}
          phoneRoom={phoneRoom}
          onRingAgain={ringAgain}
        />
      </TooltipProvider>,
    ),
  );
}
const cards = () => [
  ...host.querySelectorAll<HTMLElement>(
    '[data-testid="stage-room-cards"] [data-call-listener]',
  ),
];
const names = () => cards().map((card) => card.dataset.callListener);
const corner = () => host.querySelector("[data-call-pip]");
const again = () =>
  host.querySelector<HTMLElement>('[data-testid="call-ring-again"]');
const line = () => host.querySelector('[data-testid="line"]')!.textContent;
const ring = (...met: string[]) => ({
  callRungAt: Date.now(),
  callMetUserIds: met,
});

beforeEach(() => {
  vi.useFakeTimers();
  ringAgain.mockClear();
  // A phone's page, or the cards have no room to be counted in.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      const banners = this.hasAttribute("data-stage-banners");
      const [width, height] = [390, banners ? 0 : 640];
      return { top: 0, left: 0, width, height, bottom: height, right: width } as DOMRect;
    },
  );
  act(() => setRedesignFlag(true));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  resetRedesignForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a private call's page on a phone", () => {
  it("is their face from the first ring, and answering changes nobody", () => {
    render({ status: "joining", peerId: null });
    expect(names()).toEqual(["Bia"]);
    expect(host.textContent).toContain(translateMessage("call.panel.connecting"));
    render({ ...ring() });
    expect(names()).toEqual(["Bia"]);
    expect(host.textContent).toContain(translateMessage("call.panel.calling"));
    expect(line()).toBe("bia#0001");
    render({ ...ring(BIA.id), remotePeers: [seat(BIA)] });
    expect(names()).toEqual(["Bia"]);
    expect(host.textContent).not.toContain(translateMessage("call.panel.calling"));
    render({ ...ring(BIA.id), remotePeers: [seat(BIA)], isMuted: true });
    expect(line()).toBe("0:00");
  });

  it("puts us in the corner only while our camera is on", () => {
    render({ remotePeers: [seat(BIA)] });
    expect(corner()).toBeNull();
    const camera = { isCameraOn: true, localCameraStream: fakeStream() };
    render({ remotePeers: [seat(BIA)], ...camera });
    expect(corner()).not.toBeNull();
    expect(names()).toEqual(["Bia"]);
    // Both cameras: theirs has the page, and there is one of ours.
    render({ remotePeers: [seat(BIA, fakeStream())], ...camera });
    expect(host.querySelectorAll('[data-call-tile="Bia"]')).toHaveLength(1);
    expect(host.querySelectorAll('[data-call-tile="Eu"]')).toHaveLength(1);
    const pip = corner() as HTMLElement;
    // Our name, then "(you)", as on every other tile of ours.
    expect(pip.textContent).toContain(`Eu ${translateMessage("voice.tile.you")}`);
    expect(pip.style.right).toBe("24px");
    expect(pip.style.bottom).toContain("66px");
    expect(pip.className).not.toContain("right-3");
    // And while it rings.
    render({ ...ring(), ...camera });
    expect(names()).toEqual(["Bia"]);
    expect(corner()).not.toBeNull();
  });

  it("stops saying Chamando when they decline, and rings again on a tap", () => {
    render({ ...ring(), callDeclinedUserIds: [BIA.id] });
    expect(host.textContent).toContain(translateMessage("call.phone.declined"));
    expect(host.textContent).not.toContain(translateMessage("call.panel.calling"));
    // Said once, on the page and not over it too.
    expect(host.textContent).not.toContain(
      translateMessage("call.panel.declined", { name: "Bia" }),
    );
    act(() => again()!.click());
    expect(ringAgain).toHaveBeenCalledTimes(1);
  });

  it("stops when the ring runs out, with nothing from the server", () => {
    const sent = ring();
    render(sent);
    expect(again()).toBeNull();
    act(() => void vi.advanceTimersByTime(CALL_RING_MS + 10));
    expect(host.textContent).toContain(translateMessage("call.phone.unanswered"));
    expect(again()).not.toBeNull();
  });

  it("says they are in another call while it rings, and then stops", () => {
    const sent = ring();
    const busy = translateMessage("call.phone.busy");
    const says = () => cards()[0]!.textContent!.split(busy).length - 1;
    render({ ...sent, callRing: { state: "ringing", busyUserIds: [BIA.id] } });
    expect(says()).toBe(1);
    render({ ...sent, callRing: { state: "ringing", busyUserIds: [] } });
    expect(says()).toBe(0);
    expect(cards()[0]!.textContent).toContain(translateMessage("call.panel.calling"));
    render({ ...sent, callRing: { state: "ended", busyUserIds: [] } });
    expect(says()).toBe(0);
    expect(host.textContent).toContain(translateMessage("call.phone.unanswered"));
  });

  it("does not call them again by itself when they hang up", () => {
    render({ ...ring(BIA.id), remotePeers: [seat(BIA)] });
    render({ ...ring(BIA.id) });
    expect(host.textContent).toContain(translateMessage("call.phone.left"));
    expect(line()).toBe("bia#0001");
  });
});

describe("a group call's page on a phone", () => {
  const both = [BIA, DUDU];

  it("keeps everybody's place while they answer one by one", () => {
    render({ ...ring() }, both);
    expect(names()).toEqual(["Bia", "Dudu", "Eu"]);
    render({ ...ring(DUDU.id), remotePeers: [seat(DUDU)] }, both);
    expect(names()).toEqual(["Bia", "Dudu", "Eu"]);
    expect(cards()[0]!.textContent).toContain(translateMessage("call.panel.calling"));
    expect(cards()[1]!.textContent).not.toContain(translateMessage("call.panel.calling"));
    render(
      {
        ...ring(DUDU.id),
        remotePeers: [seat(DUDU)],
        callDeclinedUserIds: [BIA.id],
      },
      both,
    );
    expect(cards()[0]!.textContent).toContain(translateMessage("call.phone.declined"));
  });

  it("lets go of whoever never came once the ring is over", () => {
    render(
      {
        callRungAt: Date.now() - CALL_RING_MS,
        callMetUserIds: [DUDU.id],
        remotePeers: [seat(DUDU)],
      },
      both,
    );
    expect(names()).toEqual(["Dudu", "Eu"]);
  });
});

describe("a small card's line", () => {
  it("sits beside the name, never over it", () => {
    render({ ...ring(DUDU.id), remotePeers: [seat(DUDU)] }, [BIA, DUDU, { ...BIA, id: "third" }, { ...BIA, id: "fourth" }]);
    const line = [...cards()[0]!.querySelectorAll("*")].filter(
      (one) => one.children.length === 0 && one.textContent?.includes(translateMessage("call.panel.calling")),
    );
    expect(line).toHaveLength(1);
    expect(line[0]!.textContent).toContain("Bia");
  });
});

describe("everywhere else", () => {
  it("keeps the ring it had", () => {
    render({ ...ring() }, [BIA], false);
    expect(cards()).toHaveLength(0);
    expect(again()).toBeNull();
    expect(host.textContent).toContain(translateMessage("call.panel.calling"));
  });
});
