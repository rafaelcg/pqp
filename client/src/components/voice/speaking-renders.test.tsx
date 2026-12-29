// @vitest-environment jsdom
import { rendersDuring } from "@/test/render-counter";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Channel, Server, VoiceParticipant } from "@pqp/shared";
import { ChannelList } from "@/components/layout/channel-list";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { VoiceState } from "@/hooks/use-voice";
import { I18nProvider } from "@/lib/i18n";
import { resetRedesignForTests, setRedesignFlag } from "@/lib/redesign";
import { publishVoiceActivity } from "@/lib/voice-activity-store";
import { markCallStarted } from "@/components/dm/call-stage-state";
import { CallDockOutlet, CallDockProvider } from "./call-dock";

/**
 * SOMEBODY TALKING REDRAWS THEM AND NOBODY ELSE, on every surface that lights
 * up for a voice, and a ring that must light still does. A surface that reads
 * who is talking and is not in this file is a ring nobody checks.
 */

vi.mock("@/lib/remote-video-binding", () => ({ bindRemoteVideo: () => () => {} }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let wide = true;
window.matchMedia = ((query: string) => ({
  matches: wide && query.includes("min-width"),
  media: query,
  onchange: null,
  addListener: () => {},
  removeListener: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const { CallStage } = await import("./call-stage");

const ROOM = "33333333-3333-4333-8333-333333333333";
const SERVER = "44444444-4444-4444-8444-444444444444";
const ME = "user-0";

const stream = () =>
  ({
    getTracks: () => [],
    getAudioTracks: () => [],
    getVideoTracks: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
  }) as unknown as MediaStream;

const seat = (n: number, over: Partial<VoiceParticipant> = {}): VoiceParticipant => ({
  peerId: `peer-${n}`,
  userId: `user-${n}`,
  displayName: `Person${n}`,
  avatarUrl: null,
  sharingScreen: false,
  muted: false,
  deafened: false,
  serverMuted: false,
  ...over,
});

const base = {
  status: "connected",
  peerId: "peer-0",
  isMuted: false,
  isDeafened: false,
  canSpeak: true,
  canStream: true,
  canManageMusic: true,
  canUseSoundboard: false,
  canManageSoundboard: false,
  isAudienceSeat: false,
  inputMode: "voice-activity",
  error: null,
  errorKind: null,
  notice: null,
  micFallback: null,
  audioHealthPrompt: null,
  voiceChannelId: ROOM,
  self: seat(0),
  serverMutedPeerIds: [],
  speakLockedPeerIds: [],
  speakReason: null,
  audience: null,
  audienceChange: null,
  handRaisedAt: null,
  peerVolumes: {},
  screenVolumes: {},
  usingSfu: false,
  transportFailure: null,
  roomTransport: "livekit",
  canPromoteTransport: false,
  capacityRoseFrom: null,
  isSharingScreen: false,
  isSharingMic: false,
  micInStream: true,
  voiceTrackMode: "junto",
  screenSharePeerIds: [],
  liveStream: null,
  channelLive: {},
  channelMusic: {},
  cameraPeerIds: [],
  uplinkBps: null,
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
} satisfies Omit<VoiceState, "remotePeers" | "occupancy">;

/** Us and `others` more, everybody with a camera or nobody, maybe one share. */
function room(
  others: number,
  { cameras = false, share = false, over = {} as Partial<VoiceState>, seats = {} as Record<number, Partial<VoiceParticipant>> } = {},
): VoiceState {
  const people = Array.from({ length: others }, (_, at) => at + 1);
  return {
    ...base,
    occupancy: { [ROOM]: [seat(0, seats[0]), ...people.map((n) => seat(n, seats[n]))] },
    screenSharePeerIds: share ? ["peer-1"] : [],
    remotePeers: people.map((n) => ({
      peerId: `peer-${n}`,
      userId: `user-${n}`,
      displayName: `Person${n}`,
      avatarUrl: null,
      connectionState: "connected",
      stream: null,
      cameraStream: cameras ? stream() : null,
      screenStream: share && n === 1 ? stream() : null,
      screenAudioStream: null,
    })) as unknown as VoiceState["remotePeers"],
    ...over,
  };
}

const server = { id: SERVER, name: "Hall", ownerId: ME, role: "member", iconUrl: null } as Server;
const lobby = {
  id: ROOM,
  serverId: SERVER,
  kind: "server",
  name: "Lobby",
  type: "voice",
  position: 0,
  parentId: null,
  isPrivate: false,
} as Channel;
const channels = [lobby];
const noop = () => {};

function Shell({ voiceState, pushToTalk }: { voiceState: VoiceState; pushToTalk: boolean }) {
  return (
    <CallDockProvider viewingChannelId={ROOM}>
      <div data-sidebar="">
        <ChannelList
          server={server}
          channels={channels}
          selectedChannelId={ROOM}
          activeVoiceChannelId={ROOM}
          canManage={false}
          voiceOccupancy={voiceState.occupancy}
          currentUserId={ME}
          unread={{}}
          onSelectChannel={noop}
          onCreateChannel={noop}
          onRenameChannel={noop}
          onDeleteChannel={noop}
          onOpenChannelSettings={noop}
          onMoveChannel={noop}
          onInvite={noop}
          onOpenMembers={noop}
          onOpenServerSettings={noop}
        />
      </div>
      <div data-stage="">
        <CallStage
          channelId={ROOM}
          serverId={SERVER}
          title="Lobby"
          currentUser={{ id: ME, displayName: "Person0", avatarUrl: null }}
          voiceState={voiceState}
          videoQuality="720p"
          inputMode={pushToTalk ? "push-to-talk" : "voice-activity"}
          onLeave={noop}
          onToggleMute={noop}
          onDismissMicFallbackNotice={noop}
          onToggleCamera={noop}
          onVideoQualityChange={noop}
        />
      </div>
      <div data-bar="">
        <CallDockOutlet channelId={ROOM} />
      </div>
    </CallDockProvider>
  );
}

let root: Root;
let host: HTMLElement;

function show(voiceState: VoiceState, pushToTalk = false) {
  act(() =>
    root.render(
      <MemoryRouter>
        <I18nProvider>
          <TooltipProvider>
            <Shell voiceState={voiceState} pushToTalk={pushToTalk} />
          </TooltipProvider>
        </I18nProvider>
      </MemoryRouter>,
    ),
  );
}

const say = (...peers: number[]) =>
  rendersDuring(() =>
    act(() =>
      publishVoiceActivity({
        speakingPeerIds: peers.map((n) => `peer-${n}`),
        isTransmitting: peers.includes(0),
      }),
    ),
  );

const LIT = /shadow-\[var\(--shadow-speaking\)\]|ring-success|--call-speaking\)\]/;
/** Which people have a lit ring inside `where`, by number. */
function lit(where: string, each: string, name: (el: HTMLElement) => string): number[] {
  return [...host.querySelectorAll<HTMLElement>(`${where} ${each}`)]
    .filter((el) =>
      [el, ...el.querySelectorAll<HTMLElement>("*")].some(
        (node) => typeof node.className === "string" && LIT.test(node.className),
      ),
    )
    .map((el) => Number(name(el).match(/\d+/)![0]));
}
const sidebar = () =>
  lit("[data-sidebar]", "[data-voice-occupant]", (el) => el.dataset.voiceOccupant!);
const cards = () =>
  lit("[data-stage]", "[data-call-listener]", (el) => el.dataset.callListener!);
const tiles = () => lit("[data-stage]", "[data-call-tile]", (el) => el.dataset.callTile!);
const barFaces = () =>
  [...host.querySelectorAll<HTMLElement>("[data-bar] [data-call-duration], [data-bar] span")]
    .filter((el) => el.matches(".flex.shrink-0.-space-x-2"))
    .flatMap((row) =>
      [...row.children].map((face, at) => ((face.innerHTML.match(LIT) ? at : -1))),
    )
    .filter((at) => at >= 0);

beforeEach(() => {
  wide = true;
  localStorage.clear();
  resetRedesignForTests();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  act(() => publishVoiceActivity({ speakingPeerIds: [], isTransmitting: false }));
  host.remove();
  resetRedesignForTests();
});

/** Everything around the person: none of it may redraw for a syllable. */
const AROUND = [
  "Shell",
  "ChannelList",
  "VoiceOccupantRow",
  "CallStage",
  "ActiveCall",
  "CallControls",
  "CallDockOutlet",
  "RoomCards",
  "ListenerStrip",
  "OccupantFaces",
];
function expectOnlyThem(counts: Record<string, number>) {
  expect(Object.keys(counts).filter((name) => AROUND.includes(name))).toEqual([]);
}

describe("one person starts talking", () => {
  it("classic look, no picture: their face in the sidebar and in the call bar", () => {
    show(room(2));
    const counts = say(1);
    expect(sidebar()).toEqual([1]);
    expect(barFaces()).toEqual([1]);
    expectOnlyThem(counts);
    expect(counts.LiveVoiceAvatar).toBe(1);
    expect(counts.BannerFace).toBe(1);
    say();
    expect(sidebar()).toEqual([]);
    expect(barFaces()).toEqual([]);
  });

  it("new look: their card", () => {
    act(() => setRedesignFlag(true));
    show(room(3));
    const counts = say(2);
    expect(cards()).toEqual([2]);
    expect(host.querySelectorAll("[data-speaking]")).toHaveLength(1);
    expectOnlyThem(counts);
    expect(counts.RoomCard).toBe(1);
    // A second voice does not touch the first.
    expect(say(2, 3).RoomCard).toBe(1);
    expect(cards()).toEqual([2, 3]);
  });

  it.each([false, true])("cameras: their tile (new look: %s)", (redesign) => {
    act(() => setRedesignFlag(redesign));
    show(room(3, { cameras: true }));
    const counts = say(3);
    expect(tiles()).toEqual([3]);
    expectOnlyThem(counts);
    expect(counts.CameraTile).toBe(1);
  });

  it("beside a share, classic look on a phone: their chip", () => {
    wide = false;
    show(room(3, { share: true }));
    const counts = say(2);
    expect(cards()).toEqual([2]);
    expectOnlyThem(counts);
    expect(counts.ListenerChip).toBe(1);
  });

  it("ourselves, everywhere we are drawn", () => {
    show(room(2));
    say(0);
    expect(sidebar()).toEqual([0]);
    expect(barFaces()).toEqual([0]);
  });
});

describe("a ring that has to go out, or stay out", () => {
  it("muted, deafened and server-muted people never light", () => {
    act(() => setRedesignFlag(true));
    const quiet = room(3, {
      over: { isMuted: true, serverMutedPeerIds: ["peer-1"] },
      seats: { 0: { muted: true }, 1: { muted: true }, 2: { deafened: true } },
    });
    show(quiet);
    say(0, 1, 2, 3);
    expect(cards().filter((n) => n === 0 || n === 1)).toEqual([]);
    expect(sidebar()).toEqual([3]);
  });

  it("muting while talking puts it out", () => {
    show(room(1));
    say(0, 1);
    show(room(1, { over: { isMuted: true }, seats: { 0: { muted: true } } }));
    expect(sidebar()).toEqual([1]);
    expect(barFaces()).toEqual([1]);
  });

  it("somebody who leaves mid-word takes it with them, and comes back dark", () => {
    show(room(2));
    say(2);
    show(room(1));
    expect(sidebar()).toEqual([]);
    say();
    show(room(2));
    expect(sidebar()).toEqual([]);
    say(2);
    expect(sidebar()).toEqual([2]);
  });

  it("a new peer id for the same person (a reconnect) lights on the new one", () => {
    show(room(1));
    const again = room(1);
    again.occupancy = { [ROOM]: [seat(0), seat(1, { peerId: "peer-9" })] };
    again.remotePeers = [{ ...again.remotePeers[0]!, peerId: "peer-9" }];
    show(again);
    say(1);
    expect(sidebar()).toEqual([]);
    say(9);
    expect(sidebar()).toEqual([1]);
  });
});

describe("a room too big to draw", () => {
  it("cameras: whoever talks gets one of the bounded tiles", () => {
    show(room(19, { cameras: true }));
    const drawn = () =>
      [...host.querySelectorAll<HTMLElement>("[data-stage] li[data-call-tile]")].map(
        (el) => el.dataset.callTile,
      );
    expect(drawn()).not.toContain("Person18");
    say(18);
    expect(drawn()).toContain("Person18");
    expect(tiles()).toEqual([18]);
    say();
    expect(drawn()).not.toContain("Person18");
  });

  it("cards: whoever talks comes out from behind +N", () => {
    act(() => setRedesignFlag(true));
    show(room(24));
    const drawn = () => host.querySelector('[data-stage] [data-call-listener="Person23"]');
    expect(drawn()).toBeNull();
    say(23);
    expect(drawn()).not.toBeNull();
    expect(cards()).toEqual([23]);
  });

  it("chips: whoever talks comes out from behind +N", () => {
    show(room(24, { share: true }));
    const drawn = () => host.querySelector('[data-stage] [data-call-listener="Person23"]');
    expect(drawn()).toBeNull();
    say(23);
    expect(drawn()).not.toBeNull();
    expect(cards()).toEqual([23]);
  });
});

describe("the rest of the call bar", () => {
  it("push-to-talk's pill follows the key", () => {
    show(room(1), true);
    const pressed = () => host.querySelector('[data-bar] button[aria-pressed="true"][aria-label]');
    const before = pressed();
    say(0);
    expect(pressed()).not.toBe(before);
    expect(pressed()?.className).toContain("touch-none");
    say();
    expect(pressed()).toBe(before);
  });

  it("the clock starts when somebody joins, with nobody saying a word", () => {
    markCallStarted("another call", 0);
    show(room(0));
    show(room(1));
    expect(host.querySelector("[data-bar]")!.textContent).toMatch(/0:0\d/);
  });
});
