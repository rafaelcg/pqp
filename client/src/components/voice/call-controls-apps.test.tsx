// @vitest-environment jsdom
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VoiceState } from "@/hooks/use-voice";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CallAppsProvider, type RenderCallApps } from "@/components/apps/call-apps";
import { BELOW_MD_QUERY } from "@/lib/breakpoints";
import { resetRedesignForTests, setRedesignPreview } from "@/lib/redesign";

/*
 * APPS ON THE CALL BAR (the new look). Mic, camera, share, "Mais" and hang up
 * are tiles at any width; what gives way is music and picture-in-picture, then
 * the hand, then Apps itself.
 */
vi.mock("@/components/voice/capabilities", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/components/voice/capabilities")>();
  return {
    ...actual,
    supportsScreenShare: () => true,
    canShareScreenAudio: () => false,
  };
});
vi.mock("@/lib/desktop", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/desktop")>();
  return { ...actual, isDesktopApp: () => false };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

class FakeResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", FakeResizeObserver);
Element.prototype.scrollIntoView = () => {};

const { CallControls } = await import("./call-stage");

const idle: VoiceState = {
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
  dismissedCameraPeerIds: [],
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

let host: HTMLDivElement;
let root: Root;

function mount(voiceState: VoiceState, renderApps: RenderCallApps | null) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root.render(
      <TooltipProvider>
        <CallAppsProvider value={renderApps}>
        <CallControls
          voiceState={voiceState}
          collapsed={false}
          canExpand={false}
          userCollapsed={false}
          fullscreenAvailable={false}
          isFullscreen={false}
          onToggleFullscreen={() => {}}
          onToggleMute={() => {}}
          onToggleCamera={() => {}}
          videoQuality="720p"
          onVideoQualityChange={() => {}}
          qualityMenuOpen={false}
          onQualityMenuOpenChange={() => {}}
          onStartScreenShare={() => {}}
          onStopScreenShare={() => {}}
          onToggleCollapsed={() => {}}
          onToggleRaisedHand={() => {}}
          onLeave={() => {}}
        />
        </CallAppsProvider>
      </TooltipProvider>,
    );
  });
  return host;
}


/** What the page's launcher does for the bar: says there are apps, and whether it is open. */
const opened = vi.fn();
function FakeLauncher({ trigger, running }: { trigger: Parameters<RenderCallApps>[0]; running: boolean }) {
  const { onState, openRequest } = trigger;
  useEffect(() => onState({ available: true, running, open: false }), [onState, running]);
  useEffect(() => {
    if (openRequest > 0) opened();
  }, [openRequest]);
  return null;
}
const apps =
  (running = false): RenderCallApps =>
  (trigger) => <FakeLauncher trigger={trigger} running={running} />;

/** jsdom lays nothing out: put `perLine` buttons of the bar on each line. */
function layOut(perLine: number) {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const bar = host?.querySelector("[data-testid='call-more']")?.closest("[class*='flex-wrap']");
    const index = bar ? Array.from(bar.querySelectorAll("button")).indexOf(this as HTMLButtonElement) : -1;
    return index < 0
      ? new DOMRect(0, 0, 0, 0)
      : new DOMRect((index % perLine) * 48, Math.floor(index / perLine) * 48, 44, 44);
  });
}

const names = () =>
  Array.from(host.querySelectorAll("button")).map((button) => button.getAttribute("aria-label") ?? "");
const has = (selector: string) => host.querySelector(selector) !== null;

describe("Apps on the call bar", () => {
  beforeEach(() => {
    window.localStorage.clear();
    opened.mockReset();
    resetRedesignForTests();
    setRedesignPreview(true);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    resetRedesignForTests();
  });

  it("opens the launcher and folds nothing while the bar has room", () => {
    layOut(20);
    mount(idle, apps());
    expect(has("[data-music-dock]")).toBe(true);
    expect(has("[data-raise-hand]")).toBe(true);
    act(() => host.querySelector<HTMLButtonElement>("[data-testid='call-apps']")!.click());
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it("marks an app that is running here", () => {
    mount(idle, apps(true));
    expect(has("[data-testid='call-apps'][data-app-running]")).toBe(true);
  });

  // Eight tiles: mic, camera, share, hand, music, Apps, Mais, hang up.
  it.each([
    [7, { music: false, hand: true, apps: true }],
    [6, { music: false, hand: false, apps: true }],
    [5, { music: false, hand: false, apps: false }],
  ])("with room for %i, folds only what it must", (perLine, expected) => {
    layOut(perLine);
    mount(idle, apps());
    expect({
      music: has("[data-music-dock]"),
      hand: has("[data-raise-hand]"),
      apps: has("[data-testid='call-apps']"),
    }).toEqual(expected);
    expect(has("[data-mic-toggle]")).toBe(true);
    expect(has("[data-testid='call-more']")).toBe(true);
    expect(names().some((name) => /camera/i.test(name))).toBe(true);
    expect(names().some((name) => /share/i.test(name))).toBe(true);
    expect(names().some((name) => /leave/i.test(name))).toBe(true);
  });

  it("is the bar it was with the redesign off, or with nothing to open", () => {
    layOut(5);
    setRedesignPreview(false);
    mount(idle, apps());
    expect(has("[data-testid='call-apps']")).toBe(false);
    expect(has("[data-music-dock]")).toBe(true);
    expect(has("[data-raise-hand]")).toBe(true);
    act(() => root.unmount());
    host.remove();
    setRedesignPreview(true);
    mount(idle, null);
    expect(has("[data-testid='call-apps']")).toBe(false);
    expect(has("[data-music-dock]")).toBe(true);
  });

  it("on a phone is six named tiles in one row, with the rest in Mais", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === BELOW_MD_QUERY,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    try {
      mount({ ...idle, isCameraOn: true }, apps());
      const row = host.querySelector("[data-phone-bar-tiles]")!;
      const tiles = Array.from(row.querySelectorAll("button"));
      expect(tiles.map((tile) => tile.textContent)).toEqual([
        "Mic",
        "Camera",
        "Screen",
        "Apps",
        "More",
        "Leave",
      ]);
      expect(tiles.every((tile) => tile.className.includes("h-[52px]"))).toBe(true);
      expect(has("[data-raise-hand]")).toBe(false);
      act(() => root.unmount());
      host.remove();
      // A raised hand is a state somebody has to see, so it comes back out.
      mount({ ...idle, handRaisedAt: 1 } as VoiceState, apps());
      expect(has("[data-raise-hand='up']")).toBe(true);
    } finally {
      vi.unstubAllGlobals();
      vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    }
  });
});
