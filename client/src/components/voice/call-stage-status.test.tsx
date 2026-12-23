// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VoiceState } from "@/hooks/use-voice";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { RealtimeStatus } from "@/lib/realtime";
import { translateMessage } from "@/lib/i18n";
import {
  resetHideScreenPreviewForTests,
  setHideScreenPreview,
} from "@/lib/screen-preview-pref";
import { resetRedesignForTests, setRedesignFlag } from "@/lib/redesign";
import { HiddenStageNoticesContext } from "@/components/layout/call-split";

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

const silent = fakeStream();
// The sound of a share arrives on the same stream as its picture.
const soundTrack = {
  kind: "audio",
  readyState: "live",
  addEventListener: () => {},
  removeEventListener: () => {},
};
const loud = {
  ...fakeStream(),
  getTracks: () => [soundTrack],
  getAudioTracks: () => [soundTrack],
} as unknown as MediaStream;

function state(over: Partial<VoiceState> & { peerShare?: "silent" | "loud" | "apart"; peer?: string } = {}): VoiceState {
  const { peerShare, peer = "connected", ...rest } = over;
  return {
    ...base,
    screenSharePeerIds: [
      ...(peerShare ? ["peer-friend"] : []),
      ...(rest.isSharingScreen ? ["peer-me"] : []),
    ],
    remotePeers: [
      {
        peerId: "peer-friend",
        userId: "user-friend",
        displayName: "Bia",
        avatarUrl: null,
        connectionState: peer,
        cameraStream: null,
        screenStream: peerShare ? (peerShare === "loud" ? loud : silent) : null,
        screenAudioStream: peerShare === "apart" ? loud : null,
      },
    ] as unknown as VoiceState["remotePeers"],
    ...rest,
  };
}
const mine = (sound: boolean): Partial<VoiceState> => ({
  isSharingScreen: true,
  localScreenStream: silent,
  isSharingScreenAudio: sound,
});

let root: Root | null = null;
let host: HTMLElement;
let notices: HTMLElement | null = null;
const calls = {
  retry: vi.fn(),
  again: vi.fn(),
  stop: vi.fn(),
  quality: vi.fn(),
  frames: vi.fn(),
};

function render(
  voiceState: VoiceState,
  connection: RealtimeStatus = "online",
  extra: { watchParty?: boolean } = {},
) {
  if (!root) {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  }
  act(() => {
    root!.render(
      <TooltipProvider>
        <HiddenStageNoticesContext.Provider value={notices}>
          <CallStage
            channelId={CHANNEL}
            title="Sala"
            currentUser={{ id: "user-me", displayName: "Eu", avatarUrl: null }}
            voiceState={voiceState}
            videoQuality="720p"
            screenFrameRate="auto"
            isWatchPartyChannel={extra.watchParty}
            stageStatus={{
              connection,
              onRetryConnection: calls.retry,
              onShareAgain: calls.again,
            }}
            onLeave={() => {}}
            onToggleMute={() => {}}
            onDismissMicFallbackNotice={() => {}}
            onToggleCamera={() => {}}
            onVideoQualityChange={calls.quality}
            onScreenFrameRateChange={calls.frames}
            onStopScreenShare={calls.stop}
          />
        </HiddenStageNoticesContext.Provider>
      </TooltipProvider>,
    );
  });
}
const get = (id: string, from: ParentNode = document) =>
  from.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = (el: HTMLElement | null | undefined) => {
  expect(el).toBeTruthy();
  act(() => el!.click());
};

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  resetHideScreenPreviewForTests();
  resetRedesignForTests();
  act(() => setRedesignFlag(true));
  notices = null;
  Object.values(calls).forEach((fn) => fn.mockClear());
});
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  notices?.remove();
  root = null;
  resetRedesignForTests();
  vi.useRealTimers();
});

describe("a share with no sound", () => {
  it("tells the person sharing, and offers to share again", () => {
    render(state(mine(false)));
    expect(get("stage-own-share-no-sound")).not.toBeNull();
    expect(get("stage-peer-share-no-sound")).toBeNull();
    render(state(mine(true)));
    expect(get("stage-own-share-no-sound")).toBeNull();
  });

  it("closes for this share and says it again for the next one", () => {
    render(state(mine(false)));
    click(get("stage-own-share-no-sound")!.querySelector<HTMLElement>("button:last-of-type"));
    expect(get("stage-own-share-no-sound")).toBeNull();
    render(state({ ...mine(false), localScreenStream: fakeStream() }));
    expect(get("stage-own-share-no-sound")).not.toBeNull();
  });

  it("tells a viewer only once the sound has had time to arrive", () => {
    render(state({ peerShare: "silent" }));
    expect(get("stage-peer-share-no-sound")).toBeNull();
    act(() => void vi.advanceTimersByTime(3100));
    expect(get("stage-peer-share-no-sound")!.textContent).toContain("Bia");
    expect(get("stage-own-share-no-sound")).toBeNull();
    render(state({ peerShare: "loud" }));
    expect(get("stage-peer-share-no-sound")).toBeNull();
  });

  it("hears a share whose sound is a stream of its own, as on LiveKit", () => {
    render(state({ peerShare: "apart", usingSfu: true }));
    act(() => void vi.advanceTimersByTime(3100));
    expect(get("stage-peer-share-no-sound")).toBeNull();
  });
});

describe("a share's sound, in the classic look", () => {
  beforeEach(() => act(() => setRedesignFlag(false)));
  // The "(no sound)" beside the presenter's name, found by its explanation.
  const saysSilent = () =>
    document.querySelector(
      `button[aria-label="${translateMessage("voice.share.noAudioTooltip")}"]`,
    ) !== null;

  it("hears a share whose sound is a stream of its own, as on LiveKit", () => {
    render(state({ peerShare: "apart", usingSfu: true }));
    expect(saysSilent()).toBe(false);
  });

  it("hears a share whose sound rides with the picture, as in the mesh", () => {
    render(state({ peerShare: "loud" }));
    expect(saysSilent()).toBe(false);
  });

  it("follows a separate sound that arrives late and then stops", () => {
    render(state({ peerShare: "silent", usingSfu: true }));
    expect(saysSilent()).toBe(true);
    render(state({ peerShare: "apart", usingSfu: true }));
    expect(saysSilent()).toBe(false);
    render(state({ peerShare: "silent", usingSfu: true }));
    expect(saysSilent()).toBe(true);
  });
});

describe("the quality of a share", () => {
  it("shows the current choice and changes it in one press", () => {
    render(state(mine(true)));
    const row = get("stage-share-quality")!;
    const checked = [...row.querySelectorAll('[role="radio"][aria-checked="true"]')];
    expect(checked.map((el) => el.textContent)).toEqual(["720p", "Auto"]);
    const radio = (label: string) =>
      [...row.querySelectorAll<HTMLElement>('[role="radio"]')].find(
        (el) => el.textContent === label,
      );
    click(radio("1080p"));
    expect(calls.quality).toHaveBeenCalledWith("1080p");
    click(radio("60"));
    expect(calls.frames).toHaveBeenCalledWith("60");
    click(get("stage-share-stop"));
    expect(calls.stop).toHaveBeenCalledTimes(1);
  });

  it("is not there for somebody who is only watching", () => {
    render(state({ peerShare: "loud" }));
    expect(get("stage-share-quality")).toBeNull();
  });
});

describe("a hidden preview", () => {
  it("says so on the stage and brings the preview back", () => {
    setHideScreenPreview(true);
    render(state({ ...mine(true), peerShare: "loud" }));
    expect(get("own-share-strip")).not.toBeNull();
    click(get("own-share-strip-show"));
    expect(get("own-share-strip")).toBeNull();
  });
});

describe("still sharing with the call hidden (#1590)", () => {
  it("says so where the chat is, with a way to stop", () => {
    notices = document.createElement("div");
    document.body.append(notices);
    render(state(mine(true)));
    expect(get("still-sharing-strip", notices)).not.toBeNull();
    click(get("still-sharing-stop", notices));
    expect(calls.stop).toHaveBeenCalledTimes(1);
    render(state());
    expect(get("still-sharing-strip")).toBeNull();
  });
});

describe("a call coming back", () => {
  it("keeps the picture and offers a retry while the media holds", () => {
    render(state({ peerShare: "loud" }));
    expect(get("stage-reconnect")).toBeNull();
    render(state({ peerShare: "loud" }), "reconnecting");
    expect(get("stage-reconnect")!.dataset.tone).toBe("quiet");
    click(get("stage-reconnect-retry"));
    expect(calls.retry).toHaveBeenCalledTimes(1);
    render(state({ peerShare: "loud" }));
    expect(get("stage-reconnect")).toBeNull();
  });

  it("on a phone is one line, with the whole sentence a tap away", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("max-width"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    try {
      render(state({ peerShare: "loud" }), "reconnecting");
      const strip = get("stage-reconnect")!;
      expect(strip.dataset.compact).toBe("");
      expect(strip.textContent).not.toContain("connection to pqp");
      const more = strip.querySelector<HTMLElement>("[aria-expanded]")!;
      click(more);
      expect(more.getAttribute("aria-expanded")).toBe("true");
      expect(strip.textContent).toContain("connection to pqp");
      click(get("stage-reconnect-retry"));
      expect(calls.retry).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("covers the stage once nobody can be reached, and through the rejoin", () => {
    render(state({ peerShare: "loud" }));
    render(state({ peerShare: "loud", peer: "failed" }), "reconnecting");
    expect(get("stage-reconnect")!.dataset.state).toBe("lost");
    render(state({ peerShare: "loud", status: "joining" }), "online");
    expect(get("stage-reconnect")!.dataset.state).toBe("away");
    // The socket is already up: there is nothing to retry.
    expect(get("stage-reconnect-retry")).toBeNull();
  });

  it("does not mistake a first join for one", () => {
    render(state({ status: "joining", remotePeers: [] }));
    expect(get("stage-reconnect")).toBeNull();
  });
});

const EVERYTHING = [
  "stage-own-share-no-sound",
  "stage-peer-share-no-sound",
  "stage-share-quality",
  "stage-hidden-preview",
  "stage-reconnect",
  "still-sharing-strip",
];

describe("where none of this may show", () => {
  it.each([
    ["the old look", false, false],
    ["a watch party", true, true],
  ])("%s", (_name, flag, watchParty) => {
    act(() => setRedesignFlag(flag));
    notices = document.createElement("div");
    document.body.append(notices);
    const pane = notices;
    for (const target of [null, pane]) {
      notices = target;
      for (const voiceState of [
        state(mine(false)),
        state({ peerShare: "silent" }),
        state({ peer: "failed" }),
      ]) {
        render(voiceState, "reconnecting", { watchParty });
        act(() => void vi.advanceTimersByTime(3100));
        expect(EVERYTHING.filter((id) => get(id))).toEqual([]);
      }
      notices = pane;
    }
  });
});
