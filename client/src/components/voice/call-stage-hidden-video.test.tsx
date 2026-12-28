// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VoiceState } from "@/hooks/use-voice";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CallSplit } from "@/components/layout/call-split";
import { useShowVideoEachCall } from "@/hooks/use-show-video-each-call";
import { loadCallSplit, saveCallSplit, type CallSplitPreference } from "@/lib/call-split";

// The tiles bind a MediaStream to a <video>; jsdom has neither.
vi.mock("@/lib/remote-video-binding", () => ({
  bindRemoteVideo: () => () => {},
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { CallStage } = await import("./call-stage");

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

function stateWith(shares: { self: boolean; friend: boolean }): VoiceState {
  const friendStream = fakeStream();
  return {
    ...base,
    voiceChannelId: CHANNEL,
    peerId: "peer-me",
    isSharingScreen: shares.self,
    localScreenStream: shares.self ? fakeStream() : null,
    screenSharePeerIds: [
      ...(shares.friend ? ["peer-friend"] : []),
      ...(shares.self ? ["peer-me"] : []),
    ],
    remotePeers: [
      {
        peerId: "peer-friend",
        userId: "user-friend",
        displayName: "Amigo",
        avatarUrl: null,
        connectionState: "connected",
        cameraStream: null,
        screenStream: shares.friend ? friendStream : null,
        screenAudioStream: null,
      },
    ] as unknown as VoiceState["remotePeers"],
  };
}

let root: Root | null = null;
let host: HTMLElement | null = null;

/** The split and the stage wired the way `App` wires them. */
function Call({ voiceState }: { voiceState: VoiceState }) {
  const [preference, setPreference] = useState<CallSplitPreference>(loadCallSplit);
  const [stageHidden, setStageHidden] = useState(false);
  useShowVideoEachCall(voiceState.voiceChannelId ?? "view:x", setPreference);
  return (
    <TooltipProvider>
      <CallSplit
        shape="expanded"
        preference={preference}
        paneSize={{ width: 1200, height: 900 }}
        chatHeader={{ title: "Chat" }}
        onPreferenceChange={(next, persist) => {
          setPreference(next);
          if (persist) saveCallSplit(next);
        }}
        onSplitStateChange={(state) => setStageHidden(state.stageHidden)}
        stage={
          <CallStage
            channelId={CHANNEL}
            title="Sala"
            currentUser={{ id: "user-me", displayName: "Eu", avatarUrl: null }}
            voiceState={voiceState}
            videoQuality="720p"
            stageHidden={stageHidden}
            onLeave={() => {}}
            onToggleMute={() => {}}
            onDismissMicFallbackNotice={() => {}}
            onDismissError={() => {}}
            onToggleCamera={() => {}}
            onVideoQualityChange={() => {}}
          />
        }
      >
        <div />
      </CallSplit>
    </TooltipProvider>
  );
}

function render(voiceState: VoiceState) {
  if (!root) {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  }
  act(() => root!.render(<Call voiceState={voiceState} />));
  return host!;
}

function unmount() {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
}

const pane = (el: HTMLElement) =>
  el.querySelector<HTMLElement>("[data-call-split-stage]")!;
const click = (el: HTMLElement, selector: string) =>
  act(() => el.querySelector<HTMLButtonElement>(selector)!.click());
const hide = (el: HTMLElement) =>
  click(el, "[data-testid=call-split-collapse-stage]");

const inCall = stateWith({ self: false, friend: true });
const hungUp: VoiceState = { ...inCall, status: "idle", voiceChannelId: null };

beforeEach(() => localStorage.clear());
afterEach(unmount);

describe("hiding the video", () => {
  it("lasts for this call only: the next one shows the friend's share", () => {
    const el = render(inCall);
    hide(el);
    expect(pane(el).hidden).toBe(true);
    render(hungUp);
    render(inCall);
    expect(pane(el).hidden).toBe(false);
    expect(el.querySelectorAll("[data-testid=stage-grid] > li")).toHaveLength(1);
  });

  it("holds through re-renders and a reconnect of the same call", () => {
    const el = render(inCall);
    hide(el);
    render({ ...inCall, status: "joining" });
    render({ ...inCall, isMuted: true });
    expect(pane(el).hidden).toBe(true);
  });

  it("is not carried over a reload", () => {
    hide(render(inCall));
    unmount();
    expect(pane(render(inCall)).hidden).toBe(false);
  });

  it("frees somebody whose older build stored it, and keeps their sizes", () => {
    localStorage.setItem(
      "pqp:call-split",
      JSON.stringify({ stacked: 0.4, side: 0.7, collapsed: "stage" }),
    );
    expect(pane(render(inCall)).hidden).toBe(false);
    expect(loadCallSplit()).toMatchObject({
      stacked: 0.4,
      side: 0.7,
      collapsed: "none",
    });
  });

  it("still shows call errors, once, outside the hidden pane", () => {
    const failed: VoiceState = { ...inCall, error: "The window closed" };
    const el = render(failed);
    expect(pane(el).querySelector("[data-voice-error]")).not.toBeNull();
    hide(el);
    const errors = el.querySelectorAll("[data-voice-error]");
    expect(errors).toHaveLength(1);
    expect(errors[0]!.textContent).toContain("The window closed");
    expect(errors[0]!.closest("[hidden]")).toBeNull();
    click(el, "[data-call-split-restore=stage]");
    expect(pane(el).querySelector("[data-voice-error]")).not.toBeNull();
    expect(el.querySelectorAll("[data-voice-error]")).toHaveLength(1);
  });

  it("still shows call notices", () => {
    const el = render({ ...inCall, notice: "Join sounds are off" });
    hide(el);
    const notice = el.querySelector("[data-voice-notice]")!;
    expect(notice.closest("[hidden]")).toBeNull();
    expect(notice.textContent).toContain("Join sounds are off");
  });

  it("offers a labelled way back", () => {
    const el = render(inCall);
    hide(el);
    expect(
      el.querySelector("[data-call-split-restore=stage]")!.textContent,
    ).toBe("Show the video");
  });
});
