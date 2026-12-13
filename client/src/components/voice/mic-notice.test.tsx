// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { VoiceState } from "@/hooks/use-voice";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setActiveCatalogue } from "@/lib/i18n";

// The tiles bind a MediaStream to a <video>; jsdom has neither.
vi.mock("@/lib/remote-video-binding", () => ({
  bindRemoteVideo: () => () => {},
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { CallStage } = await import("./call-stage");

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

let root: Root | null = null;
let host: HTMLElement | null = null;

function mount(voiceState: VoiceState) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => {
    root!.render(
      <TooltipProvider>
        <CallStage
          channelId={CHANNEL}
          title="Sala"
          currentUser={{ id: "user-me", displayName: "Eu", avatarUrl: null }}
          voiceState={voiceState}
          videoQuality="720p"
          onLeave={() => {}}
          onToggleMute={() => {}}
          onDismissMicFallbackNotice={() => {}}
          onToggleCamera={() => {}}
          onVideoQualityChange={() => {}}
          onStopScreenShare={() => {}}
        />
      </TooltipProvider>,
    );
  });
  return host;
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  setActiveCatalogue(undefined);
});

const card = (el: HTMLElement) => el.querySelector('[data-corner-card="voice-mic-notice"]');

/**
 * An audio-only call is a COLLAPSED stage, and `VoiceNoticeBar` is only drawn on
 * an expanded one, so a microphone notice put in `voiceState.notice` was never
 * seen by the person it was about. The card sits with the call bar's own notices.
 */
describe("the microphone card on a collapsed stage (audio-only call)", () => {
  // Somebody is in the call with us and nobody shows video: the stage is
  // collapsed to the call bar. (Alone, the stage rings, which is expanded.)
  const audioOnly: VoiceState = {
    ...base,
    voiceChannelId: CHANNEL,
    peerId: "peer-me",
    remotePeers: [
      {
        peerId: "peer-friend",
        userId: "user-friend",
        displayName: "Amigo",
        avatarUrl: null,
        connectionState: "connected",
        cameraStream: null,
        screenStream: null,
        screenAudioStream: null,
      },
    ] as unknown as VoiceState["remotePeers"],
  };

  it("premise: a call with no video is the collapsed stage, which draws no notice strip", () => {
    const el = mount({ ...audioOnly, notice: "something" });
    expect(el.querySelector('[data-testid="call-stage-collapsed"]')).not.toBeNull();
    expect(el.querySelector("[data-voice-notice]")).toBeNull();
  });

  it("shows the lost-microphone card there", () => {
    const el = mount({ ...audioOnly, micNotice: "lost" });
    expect(el.querySelector('[data-testid="call-stage-collapsed"]')).not.toBeNull();
    expect(card(el)).not.toBeNull();
    expect(card(el)?.textContent).toContain("could not be reopened");
  });

  it("shows the muted-by-system card there, without the settings button", () => {
    const el = mount({ ...audioOnly, micNotice: "muted-by-system" });
    expect(card(el)?.textContent).toContain("muted by the headset or by the system");
    // Only the close button.
    expect(card(el)?.querySelectorAll("button")).toHaveLength(1);
  });

  it("draws nothing when there is nothing to say", () => {
    const el = mount({ ...audioOnly, micNotice: null });
    expect(card(el)).toBeNull();
  });

  it("is on an expanded stage too (alone in the call, which rings), exactly once", () => {
    const el = mount({ ...base, voiceChannelId: CHANNEL, peerId: "peer-me", micNotice: "lost" });
    expect(el.querySelector('[data-testid="call-stage"]')).not.toBeNull();
    expect(el.querySelectorAll('[data-corner-card="voice-mic-notice"]')).toHaveLength(1);
  });
});
