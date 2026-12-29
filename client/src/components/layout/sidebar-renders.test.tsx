// @vitest-environment jsdom
import { rendersDuring } from "@/test/render-counter";
import { act, useCallback, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Channel, Server, VoiceParticipant } from "@pqp/shared";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useStableCallback } from "@/hooks/use-stable-callback";
import { I18nProvider } from "@/lib/i18n";
import { loadLocale } from "@/lib/i18n/instance";
import { setLocalePreference } from "@/lib/locale";
import { ChannelList } from "./channel-list";
import {
  CHANNEL_LIST_FOOTER,
  CHANNEL_LIST_STORIES,
  ChannelListSlots,
} from "./channel-list-slots";
import { ServerRail } from "./server-rail";

/**
 * THE SIDEBAR IS NOT REDRAWN FOR WHAT DOES NOT CONCERN IT, and what it skips it
 * never gets wrong.
 *
 * The app renders on every message, typing tick and presence frame. The two
 * lists sit under it, so each of those used to draw every channel and every
 * server again. The first half counts renders; the second half is the danger
 * of skipping them, a row that still holds a function from an old render.
 *
 * `App.tsx`'s own side of this (that the props it passes keep their identity)
 * is `e2e/sidebar-renders.spec.ts`, against the real app.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const ME = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function server(n: number, over: Partial<Server> = {}): Server {
  return {
    id: id(900 + n),
    name: `Server ${n}`,
    ownerId: ME,
    role: "member",
    createdAt: "2026-07-01T00:00:00.000Z",
    messageRetentionDays: null,
    ssoEmailDomain: null,
    iconUrl: null,
    bannerUrl: null,
    isCommunity: false,
    communityHomeEnabled: false,
    communityTagline: null,
    communityAbout: null,
    communityLinks: [],
    communitySlug: null,
    showOnProfile: true,
    ...over,
  };
}

function channel(n: number, over: Partial<Channel> = {}): Channel {
  return {
    id: id(n),
    serverId: id(901),
    kind: "server",
    name: `room-${n}`,
    type: "text",
    position: n,
    parentId: null,
    isPrivate: false,
    topic: null,
    imageUrl: null,
    slowmodeSeconds: 0,
    voiceTransport: null,
    ...over,
  };
}

const guest: VoiceParticipant = {
  peerId: "peer-guest",
  userId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  displayName: "Guest",
  avatarUrl: null,
  sharingScreen: false,
  muted: false,
  deafened: false,
  serverMuted: false,
};

type AppState = {
  tick: number;
  servers: Server[];
  serverId: string;
  channels: Channel[];
  unread: Record<string, { count: number; mentions: number }>;
  serverUnread: Record<string, { count: number; mentions: number }>;
  occupancy: Record<string, VoiceParticipant[]>;
  favorites: string[];
  canManage: boolean;
  canMove: boolean;
};

const initial: AppState = {
  tick: 0,
  servers: [server(1), server(2), server(3)],
  serverId: id(901),
  channels: [channel(1), channel(2), channel(3), channel(9, { type: "voice", name: "Lobby" })],
  unread: {},
  serverUnread: {},
  occupancy: {},
  favorites: [],
  canManage: true,
  canMove: false,
};

const EMPTY_LIVE = {};
const NO_MEMBERS: [] = [];
const EMPTY_SPEAKING: string[] = [];
const calls = {
  select: vi.fn(),
  move: vi.fn(),
  favorites: vi.fn(),
  leave: vi.fn(),
  invite: vi.fn(),
};

let state: AppState;
let update: (next: Partial<AppState>) => void;

/** Holds state and hands it down the way `App.tsx` does. */
function FakeApp() {
  const [app, setApp] = useState(initial);
  state = app;
  update = (next) => act(() => setApp((now) => ({ ...now, ...next })));
  // Every handler answers from the render it was made in, so a stale one is
  // caught by what it says, not only by not being called.
  const onSelectChannel = useStableCallback((channelId: string) =>
    calls.select(app.serverId, channelId),
  );
  const onMoveChannel = useStableCallback(
    (channelId: string, parentId: string | null, index: number) =>
      calls.move(channelId, parentId, index),
  );
  const onFavorites = useStableCallback((ids: string[]) => calls.favorites(ids));
  const onLeaveServer = useStableCallback((serverId: string) =>
    calls.leave(serverId, app.tick),
  );
  const onInvite = useStableCallback((serverId: string) => calls.invite(serverId, app.tick));
  const noop = useStableCallback(() => {});
  const canMove = app.canMove;
  const canMoveIn = useCallback(() => canMove, [canMove]);
  const [homeUnread] = useState({ count: 0, mentions: 0 });
  return (
    <>
      <ServerRail
        servers={app.servers}
        selectedServerId={app.serverId}
        serverUnread={app.serverUnread}
        homeSelected={false}
        homeUnread={homeUnread}
        onSelectHome={noop}
        onSelectServer={noop}
        onCreateServer={noop}
        onJoinServer={noop}
        onInvite={onInvite}
        onOpenMembers={noop}
        onOpenSettings={noop}
        onLeaveServer={onLeaveServer}
        onReorderServers={noop}
      />
      <ChannelListSlots.Provider
        value={{ footer: <p data-footer="">footer {app.tick}</p>, stories: null }}
      >
        <ChannelList
          server={app.servers.find((one) => one.id === app.serverId) ?? null}
          channels={app.channels}
          selectedChannelId={id(1)}
          activeVoiceChannelId={null}
          canManage={app.canManage}
          voiceOccupancy={app.occupancy}
          channelLive={EMPTY_LIVE}
          speakingPeerIds={EMPTY_SPEAKING}
          currentUserId={ME}
          members={NO_MEMBERS}
          unread={app.unread}
          canMoveIn={canMoveIn}
          onSelectChannel={onSelectChannel}
          onDisconnectVoiceOccupant={noop}
          onCreateChannel={noop}
          onRenameChannel={noop}
          onOpenChannelSettings={noop}
          onDeleteChannel={noop}
          onMoveChannel={onMoveChannel}
          favoriteChannelIds={app.favorites}
          onFavoriteChannelIdsChange={onFavorites}
          onInvite={noop}
          onOpenMembers={noop}
          onOpenServerSettings={noop}
          footer={CHANNEL_LIST_FOOTER}
          storiesSlot={CHANNEL_LIST_STORIES}
        />
      </ChannelListSlots.Provider>
    </>
  );
}

let root: Root;
let host: HTMLElement;

beforeEach(() => {
  setLocalePreference("en");
  Object.values(calls).forEach((one) => one.mockClear());
  host = document.createElement("div");
  document.body.append(host);
  mount();
});

function mount() {
  root = createRoot(host);
  act(() =>
    root.render(
      <MemoryRouter>
        <I18nProvider>
          <TooltipProvider>
            <FakeApp />
          </TooltipProvider>
        </I18nProvider>
      </MemoryRouter>,
    ),
  );
}

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const row = (n: number) =>
  host.querySelector<HTMLElement>(`[data-channel-id="${id(n)}"] button`)!;
const tile = (name: string) =>
  host.querySelector<HTMLElement>(`button[aria-label="${name}"]`)!;

function openMenu(target: Element) {
  act(() => {
    target.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }),
    );
  });
}
const menuLabels = () =>
  [...document.querySelectorAll("[role='menuitem']")].map((one) => one.textContent?.trim());
function pick(label: string) {
  const item = [...document.querySelectorAll<HTMLElement>("[role='menuitem']")].find(
    (one) => one.textContent?.trim() === label,
  );
  expect(item, `menu item ${label} in ${menuLabels().join(", ")}`).toBeTruthy();
  act(() => item!.click());
}

describe("what is drawn again", () => {
  it("the counter sees renders at all", () => {
    const seen = rendersDuring(() => update({ channels: state.channels.map((c) => ({ ...c })) }));
    expect(seen).toMatchObject({ FakeApp: 1, ChannelList: 1, ChannelRow: 4 });
  });

  it("a message, a typing tick or a presence frame draws neither list, and the footer still follows", () => {
    const seen = rendersDuring(() => update({ tick: 1 }));
    expect(seen.FakeApp).toBe(1);
    expect(seen.ServerRail).toBeUndefined();
    expect(seen.RailServer).toBeUndefined();
    expect(seen.ChannelList).toBeUndefined();
    expect(seen.ChannelRow).toBeUndefined();
    expect(host.querySelector("[data-footer]")!.textContent).toBe("footer 1");
  });

  it("activity in another channel draws that channel's row and no other", () => {
    const seen = rendersDuring(() =>
      update({ unread: { ...state.unread, [id(2)]: { count: 1, mentions: 1 } } }),
    );
    expect(seen.ChannelRow).toBe(1);
    expect(seen.AppSidebarRow).toBeUndefined();
    expect(row(2).textContent).toContain("unread");
    expect(row(3).textContent).not.toContain("unread");
  });

  it("activity in another server draws that server's tile and no other", () => {
    update({ serverUnread: { [id(902)]: { count: 1, mentions: 0 }, [id(903)]: { count: 2, mentions: 0 } } });
    // Every total is a new object each time, as `unreadByServer` builds them.
    const seen = rendersDuring(() =>
      update({ serverUnread: { [id(902)]: { count: 1, mentions: 0 }, [id(903)]: { count: 3, mentions: 1 } } }),
    );
    expect(seen.RailServer).toBe(1);
    expect(tile("Server 3").textContent).toContain("1");
  });
});

describe("a skipped row still acts on what is true now", () => {
  it("selects in the server that is open now", () => {
    update({ servers: [server(1), server(2)], serverId: id(902) });
    act(() => row(2).click());
    expect(calls.select).toHaveBeenLastCalledWith(id(902), id(2));
  });

  it("moves up from its place in the list as it is now", () => {
    // Pinning row 2 takes it out of the section; row 3 itself is not redrawn,
    // but it is now one step from the top and not two.
    const seen = rendersDuring(() => update({ favorites: [id(2)] }));
    expect(seen.ChannelRow).toBe(1);
    openMenu(row(3));
    pick("Move up");
    expect(calls.move).toHaveBeenLastCalledWith(id(3), null, 0);
  });

  it("pins onto the pins there are now", () => {
    update({ favorites: [id(1)] });
    openMenu(row(3));
    pick("Pin");
    expect(calls.favorites).toHaveBeenLastCalledWith([id(1), id(3)]);
  });

  it("a rail menu opened after the app moved on calls the newest handler", () => {
    update({ tick: 7 });
    openMenu(tile("Server 2"));
    pick("Invite people");
    expect(calls.invite).toHaveBeenLastCalledWith(id(902), 7);
  });

  it("losing the right to manage takes the actions away at once", () => {
    openMenu(row(2));
    expect(menuLabels()).toContain("Delete channel");
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    update({ canManage: false });
    openMenu(row(2));
    expect(menuLabels()).not.toContain("Delete channel");
  });

  it("gaining Move Members reaches the person's menu, though nothing else changed", () => {
    update({ occupancy: { [id(9)]: [guest] } });
    const person = () => host.querySelector(`[data-voice-occupant="${guest.userId}"]`)!;
    openMenu(person());
    expect(menuLabels()).not.toContain("Disconnect");
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    update({ canMove: true });
    openMenu(person());
    expect(menuLabels()).toContain("Disconnect");
  });

  it("a language that finishes loading reaches rows already on screen", async () => {
    act(() => root.unmount());
    setLocalePreference("es");
    mount();
    expect(row(2).textContent).not.toContain("sin leer");
    update({ unread: { [id(2)]: { count: 1, mentions: 0 } } });
    await act(() => loadLocale("es"));
    expect(row(2).textContent).toContain("sin leer");
    openMenu(row(2));
    expect(menuLabels()).toContain("Fijar");
  });
});
