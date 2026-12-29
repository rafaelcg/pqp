// @vitest-environment jsdom
import { act, useCallback, useMemo, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Channel, Server, VoiceParticipant } from "@pqp/shared";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useStableCallback } from "@/hooks/use-stable-callback";
import type { ServerMember } from "@/lib/api";
import { setAppearancePreference } from "@/lib/appearance";
import { setDraftsAccount, writeDraft } from "@/lib/composer-drafts";
import { I18nProvider } from "@/lib/i18n";
import { setLocalePreference } from "@/lib/locale";
import { setChannelNotificationLevel } from "@/lib/notifications";
import { publishVoiceActivity } from "@/lib/voice-activity-store";
import { forceFullRedraw, seeded } from "@/test/force-redraw";
import { ChannelList } from "./channel-list";
import {
  CHANNEL_LIST_FOOTER,
  CHANNEL_LIST_STORIES,
  ChannelListSlots,
} from "./channel-list-slots";
import { MemberSidebar } from "./member-sidebar";
import { ServerRail } from "./server-rail";

/**
 * A SKIPPED ROW IS NEVER A WRONG ROW, looked for by chance and not by argument.
 *
 * Two copies of the sidebar get the same random events. One is left alone, so
 * it skips whatever its memo boundaries skip. The other is drawn again in full
 * after every event (`test/force-redraw.ts`). They must look the same after
 * every event, and a menu item picked in both must call the same thing with the
 * same arguments, which is what catches an old callback.
 *
 * Handlers go through `useStableCallback`, and what is called while drawing
 * through `useCallback`, as in `App.tsx`. That `App.tsx` really passes the right
 * things is `e2e/sidebar-random.spec.ts`, the same idea against the real app.
 *
 * More seeds: SIDEBAR_SEEDS=200 SIDEBAR_STEPS=300 vitest run sidebar-random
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

// Called while a component draws, a stable callback answers from the render
// BEFORE this one. So here it is an error, whichever component does it.
const drawing = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock("@/hooks/use-stable-callback", async (load) => {
  const real = await load<typeof import("@/hooks/use-stable-callback")>();
  const React = await import("react");
  const internals = (React as unknown as Record<string, { H: Record<string, unknown> | null }>)
    .__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE!;
  return {
    useStableCallback: <Args extends unknown[], Return>(fn: (...args: Args) => Return) =>
      real.useStableCallback((...args: Args) => {
        // Outside a component React swaps in a dispatcher whose hooks are all
        // one and the same "invalid hook call" function.
        const hooks = internals.H;
        if (hooks && hooks.useState !== hooks.useEffect) {
          drawing.calls.push(fn.toString().slice(0, 120));
        }
        return fn(...args);
      }),
  };
});

const ME = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PEOPLE = [ME, id(701), id(702), id(703), id(704)];
const NAMES = ["Ana", "Bia", "Caio", "Duda", "Enzo", "Fefe", "Gabi"];

type Unread = { count: number; mentions: number };
type Model = {
  tick: number;
  servers: Server[];
  serverId: string;
  /** Per server, so a switch swaps the whole list. */
  channels: Record<string, Channel[]>;
  selected: string | null;
  activeVoice: string | null;
  unread: Record<string, Unread>;
  serverUnread: Record<string, Unread>;
  homeUnread: Unread;
  occupancy: Record<string, VoiceParticipant[]>;
  speaking: string[];
  favorites: string[];
  members: ServerMember[];
  can: { manage: boolean; roles: boolean; purge: boolean; move: boolean; mute: boolean; kick: boolean };
  /** Channels nobody here may connect to. */
  locked: string[];
  iconsOnly: boolean;
  mixed: boolean;
  bauUnread: number;
  communities: boolean;
  sessions: Record<string, string>;
  friends: string[];
};

const server = (n: number): Server => ({
  id: id(900 + n),
  name: `Server ${n}`,
  ownerId: PEOPLE[1]!,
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
});
const channel = (serverId: string, n: number, over: Partial<Channel> = {}): Channel => ({
  id: id(n),
  serverId,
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
});
const seat = (userId: string, name: string): VoiceParticipant => ({
  peerId: `peer-${userId}`,
  userId,
  displayName: name,
  avatarUrl: null,
  sharingScreen: false,
  muted: false,
  deafened: false,
  serverMuted: false,
});

function start(): Model {
  const servers = [1, 2, 3, 4].map(server);
  return {
    tick: 0,
    servers,
    serverId: servers[0]!.id,
    channels: Object.fromEntries(
      servers.map((one, s) => {
        const base = (s + 1) * 100;
        return [
          one.id,
          [
            channel(one.id, base + 1),
            channel(one.id, base + 2),
            channel(one.id, base + 3),
            channel(one.id, base + 4, { type: "voice", name: `Lobby ${s}` }),
            channel(one.id, base + 5, { type: "voice", name: `Games ${s}` }),
            channel(one.id, base + 6, { type: "category", name: `Extras ${s}` }),
            channel(one.id, base + 7, { parentId: id(base + 6) }),
            channel(one.id, base + 8, { parentId: id(base + 6), type: "voice", name: `Den ${s}` }),
          ],
        ];
      }),
    ),
    selected: id(101),
    activeVoice: null,
    unread: {},
    serverUnread: {},
    homeUnread: { count: 0, mentions: 0 },
    // Somebody in a call from the start: joins are rare, and most of what a
    // room shows needs a person in it.
    occupancy: { [id(104)]: [seat(PEOPLE[1]!, NAMES[1]!), seat(PEOPLE[2]!, NAMES[2]!)] },
    speaking: [],
    favorites: [],
    members: PEOPLE.map((userId, n) => ({
      id: userId,
      displayName: NAMES[n]!,
      username: NAMES[n]!.toLowerCase(),
      tag: `${NAMES[n]!.toLowerCase()}#0001`,
      role: n === 1 ? "owner" : "member",
      avatarUrl: null,
      status: n % 2 ? "online" : "offline",
    })),
    can: { manage: false, roles: false, purge: false, move: false, mute: false, kick: false },
    locked: [],
    iconsOnly: false,
    mixed: false,
    bauUnread: 0,
    communities: false,
    sessions: {},
    friends: [],
  };
}

let model: Model;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
function set(next: Partial<Model>) {
  model = { ...model, ...next };
  act(() => {
    // Who is talking does not come down as a prop: each ring reads it itself.
    publishVoiceActivity({ speakingPeerIds: model.speaking, isTransmitting: false });
    listeners.forEach((one) => one());
  });
}

type Call = [string, ...unknown[]];
const EMPTY: never[] = [];
const NO_LIVE = {};
const BLOCKED: ReadonlySet<string> = new Set();

/** Holds the state and hands it down the way `App.tsx` does. */
function FakeApp({ log }: { log: Call[] }) {
  const app = useSyncExternalStore(subscribe, () => model);
  // The tick is in every answer: a handler left from an old render says so.
  const say =
    (name: string) =>
    (...args: unknown[]) =>
      void log.push([name, app.tick, app.serverId, ...args]);
  const on = {
    select: useStableCallback(say("select")),
    join: useStableCallback(say("join")),
    remove: useStableCallback(say("remove")),
    purge: useStableCallback(say("purge")),
    settings: useStableCallback(say("settings")),
    move: useStableCallback(say("move")),
    favorites: useStableCallback(say("favorites")),
    disconnect: useStableCallback(say("disconnect")),
    mute: useStableCallback(say("mute")),
    kick: useStableCallback(say("kick")),
    moveTo: useStableCallback(say("moveTo")),
    volume: useStableCallback(say("volume")),
    invite: useStableCallback(say("invite")),
    members: useStableCallback(say("members")),
    leave: useStableCallback(say("leave")),
    server: useStableCallback(say("server")),
    order: useStableCallback(say("order")),
    other: useStableCallback(say("other")),
  };
  const { can, locked } = app;
  // Called while the list draws, so their identity moves with the answer.
  const canMoveIn = useCallback(() => can.move, [can.move]);
  const canMuteIn = useCallback(() => can.mute, [can.mute]);
  const canKick = useCallback((userId: string) => can.kick && userId !== ME, [can.kick]);
  const canConnectIn = useCallback((channelId: string) => !locked.includes(channelId), [locked]);
  const mixedLayout = useMemo(() => (app.mixed ? { version: 1 } : null), [app.mixed]);
  const friendIds = useMemo(() => new Set(app.friends), [app.friends]);
  const channels = app.channels[app.serverId] ?? EMPTY;
  const voiceChannels = useMemo(() => channels.filter((one) => one.type === "voice"), [channels]);
  return (
    <>
      <ServerRail
        servers={app.servers}
        communitiesEnabled={app.communities}
        selectedServerId={app.serverId}
        serverUnread={app.serverUnread}
        homeSelected={false}
        homeUnread={app.homeUnread}
        onSelectHome={on.other}
        onSelectServer={on.server}
        onCreateServer={on.other}
        onJoinServer={on.other}
        onInvite={on.invite}
        onOpenMembers={on.members}
        onOpenSettings={on.settings}
        onLeaveServer={on.leave}
        onReorderServers={on.order}
      />
      <ChannelListSlots.Provider
        value={{ footer: <p data-footer="">footer {app.tick}</p>, stories: null }}
      >
        <ChannelList
          server={app.servers.find((one) => one.id === app.serverId) ?? null}
          communitiesEnabled={app.communities}
          channels={channels}
          selectedChannelId={app.selected}
          activeVoiceChannelId={app.activeVoice}
          canManage={can.manage}
          canManageRoles={can.roles}
          canManageMessages={can.purge}
          voiceOccupancy={app.occupancy}
          channelLive={NO_LIVE}
          currentUserId={ME}
          members={app.members}
          unread={app.unread}
          upcomingSessionStartsAtByChannel={app.sessions}
          canMoveIn={canMoveIn}
          canMuteIn={canMuteIn}
          canKickUser={canKick}
          canConnectIn={canConnectIn}
          mixedLayout={mixedLayout}
          onSelectChannel={on.select}
          onJoinVoice={on.join}
          onMoveVoiceOccupant={on.moveTo}
          onDisconnectVoiceOccupant={on.disconnect}
          onServerMuteOccupant={on.mute}
          onKickOccupant={on.kick}
          onSetPeerVolume={on.volume}
          onCreateChannel={on.other}
          onRenameChannel={on.other}
          onOpenChannelSettings={on.settings}
          onDeleteChannel={on.remove}
          onPurgeChannel={on.purge}
          onMoveChannel={on.move}
          favoriteChannelIds={app.favorites}
          onFavoriteChannelIdsChange={on.favorites}
          onInvite={on.invite}
          onOpenMembers={on.members}
          onOpenServerSettings={on.other}
          iconsOnly={app.iconsOnly}
          onExpand={on.other}
          communityHomeEnabled
          communityHomeUnread={app.bauUnread}
          onSelectCommunityHome={on.other}
          footer={CHANNEL_LIST_FOOTER}
          storiesSlot={CHANNEL_LIST_STORIES}
        />
      </ChannelListSlots.Provider>
      <MemberSidebar
        open
        wide
        onClose={on.other}
        serverId={app.serverId}
        participants={null}
        self={null}
        currentUserId={ME}
        role="member"
        blockedUserIds={BLOCKED}
        members={app.members}
        friendIds={friendIds}
        voiceOccupancy={app.occupancy}
        voiceChannels={voiceChannels}
        canManageNicknames={can.kick}
        onBlockUser={on.other}
        onUnblockUser={on.other}
      />
    </>
  );
}

type Copy = { host: HTMLElement; root: Root; log: Call[]; full: boolean };
let copies: [Copy, Copy];

function mount(full: boolean): Copy {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host, { identifierPrefix: full ? "b" : "a" });
  const log: Call[] = [];
  act(() =>
    root.render(
      <MemoryRouter>
        <I18nProvider>
          <TooltipProvider>
            <FakeApp log={log} />
          </TooltipProvider>
        </I18nProvider>
      </MemoryRouter>,
    ),
  );
  return { host, root, log, full };
}

beforeEach(() => {
  vi.stubGlobal("navigator", Object.assign(navigator, { clipboard: { writeText: async () => {} } }));
  localStorage.clear();
  drawing.calls.length = 0;
  setLocalePreference("en");
  setAppearancePreference("signal");
  setDraftsAccount(ME);
  model = start();
  publishVoiceActivity({ speakingPeerIds: [], isTransmitting: false });
  deck = [];
  copies = [mount(false), mount(true)];
});
afterEach(() => {
  act(() => copies.forEach((one) => one.root.unmount()));
  copies.forEach((one) => one.host.remove());
});

/** Ids are the only thing two copies of one tree may differ in. */
const html = (host: HTMLElement) =>
  host.innerHTML.replace(/_[ab]r_\w+_/g, "");

function redraw(copy: Copy) {
  let forced: ReturnType<typeof forceFullRedraw>;
  act(() => {
    forced = forceFullRedraw(copy.host);
  });
  expect(forced!.missed(), "the full redraw left something out").toEqual([]);
}

function compare(what: string) {
  const [skipping, full] = copies;
  if (!process.env.SIDEBAR_CONTROL) {
    redraw(full);
  }
  const a = html(skipping.host);
  const b = html(full.host);
  if (a !== b) {
    let at = 0;
    while (a[at] === b[at]) {
      at += 1;
    }
    const around = (text: string) => text.slice(Math.max(0, at - 160), at + 120);
    // Stale means drawing THIS copy in full changes it. Otherwise the two went
    // different ways for another reason, which fails too but is not the same.
    redraw(skipping);
    const why = html(skipping.host) === a ? "copies differ, not stale," : "stale";
    throw new Error(`${why} after ${what}\n  on screen: ${around(a)}\n  should be: ${around(b)}`);
  }
  expect(skipping.log, `calls after ${what}`).toEqual(full.log);
  expect(drawing.calls, "a stable callback was called while drawing").toEqual([]);
}

/**
 * Do the same thing to both copies, each finding storage as it was: they stand
 * for one page, not for two tabs. Then let go of the focus a menu gives back a
 * moment later, since the document has only one.
 */
async function both(todo: (copy: Copy) => void) {
  const kept = { ...localStorage };
  for (const copy of copies) {
    localStorage.clear();
    Object.entries(kept).forEach(([key, value]) => localStorage.setItem(key, value as string));
    todo(copy);
    // Menus close, and give the focus back, a few turns later.
    const menus = () => document.querySelectorAll("[role='menu']").length;
    for (let turn = 0; turn < 2 || (menus() > 0 && turn < 40); turn += 1) {
      await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
      if (menus() > 0) {
        escape();
      }
      act(() => (document.activeElement as HTMLElement | null)?.blur());
    }
    expect(menus(), "a menu that would not close").toBe(0);
  }
}

const escape = () =>
  act(() => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });

type Find = (host: HTMLElement) => Element | null | undefined;
function openMenu(host: HTMLElement, find: Find) {
  act(() => {
    find(host)?.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 9, clientY: 9 }),
    );
  });
  return [...document.querySelectorAll<HTMLElement>("[role^='menuitem']")];
}

/** The menu on the same thing must say the same in both copies. */
async function compareMenu(find: Find) {
  const seen: string[][] = [];
  await both(({ host }) => {
    seen.push(
      openMenu(host, find).map(
        (one) =>
          `${one.textContent}|${one.getAttribute("aria-checked")}|${one.getAttribute("aria-disabled")}`,
      ),
    );
    escape();
  });
  expect(seen[0], "the menu").toEqual(seen[1]);
  return seen[0]!;
}

/** One button for each server, channel, person in a call and member. */
const TILES = "[data-rail-item]";
const ROWS = "[data-channel-id]";
const SEATS = "[data-voice-occupant]";
const FACES = "[data-member-sidebar-trigger]";
const things = (host: HTMLElement, what: string) =>
  [...host.querySelectorAll<HTMLElement>(what)].map((one) => one.querySelector("button") ?? one);

/**
 * What a person may do shows only in menus, and any other change that redraws
 * the list first would hide that it was stale. So look in all of them.
 */
async function compareMenus(what: string) {
  const ids = [...copies[0]!.host.querySelectorAll(what)].map(
    (one) => one.getAttribute(what.slice(1, -1))!,
  );
  expect(ids.length, `something to right-click: ${what}`).toBeGreaterThan(0);
  // By id and not by place: whatever comes first never has "Move up".
  const seen: Record<string, string[]> = {};
  for (const [n, who] of ids.entries()) {
    seen[who] = await compareMenu((host) => things(host, what)[n]);
  }
  return seen;
}

/** jsdom has no drag events. React only wants the name and a `dataTransfer`. */
function drag(target: Element | null | undefined, type: string) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const dataTransfer = { effectAllowed: "", dropEffect: "", setData() {}, setDragImage() {} };
  Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
  act(() => target?.dispatchEvent(event));
  return dataTransfer.dropEffect;
}
const inSeat = (host: HTMLElement, who: string) =>
  host.querySelector(`[data-voice-occupant="${who}"]`);

/** Drag somebody over every channel, changing something on the way. */
async function dragOver(who: string, meanwhile: () => void) {
  await both(({ host }) => void drag(inSeat(host, who), "dragstart"));
  meanwhile();
  compare("a change during a drag");
  const allowed: string[][] = [];
  await both(({ host }) => {
    allowed.push(things(host, ROWS).map((one) => drag(one, "dragover")));
  });
  expect(allowed[0], "where they may be dropped").toEqual(allowed[1]);
  return allowed[0]!;
}

/** Right-click the same thing in both copies, compare the menus, then pick the same item. */
async function pickFromMenu(find: Find, choose: number) {
  // Look at both before picking in either: a pick may write to a store they share.
  const seen = await compareMenu(find);
  const wanted = seen[choose % Math.max(1, seen.length)]?.split("|")[0];
  await both(({ host }) => {
    const item = openMenu(host, find).find((one) => one.textContent === wanted);
    act(() => item?.click());
    escape();
  });
}

/** Dealt from a shuffled deck, so that everything happens in every run. */
let deck: string[] = [];
async function step(rnd: ReturnType<typeof seeded>): Promise<string> {
  const list = model.channels[model.serverId]!;
  const any = () => rnd.pick(list);
  const room = () => rnd.pick(list.filter((one) => one.type === "voice"));
  const edit = (next: Channel[]) =>
    set({ channels: { ...model.channels, [model.serverId]: next } });
  const seated = Object.entries(model.occupancy).filter(([, people]) => people.length > 0);
  const events: Record<string, () => unknown> = {
    "message here": () => set({ tick: model.tick + 1 }),
    typing: () => set({ tick: model.tick + 1 }),
    unread: () => {
      const { id: at } = any();
      const now = model.unread[at] ?? { count: 0, mentions: 0 };
      set({
        unread: {
          ...model.unread,
          [at]: { count: now.count + 1, mentions: now.mentions + (rnd.chance(0.3) ? 1 : 0) },
        },
      });
    },
    read: () => set({ unread: { ...model.unread, [any().id]: { count: 0, mentions: 0 } } }),
    "unread elsewhere": () =>
      // Every total is a new object each time, as `unreadByServer` builds them.
      set({
        serverUnread: Object.fromEntries(
          model.servers.map((one) => {
            const now = model.serverUnread[one.id] ?? { count: 0, mentions: 0 };
            const more = rnd.chance(0.3) ? 1 : 0;
            return [one.id, { count: now.count + more, mentions: now.mentions + (more && rnd.int(2)) }];
          }),
        ),
      }),
    "home unread": () => set({ homeUnread: { count: rnd.int(3), mentions: rnd.int(2) } }),
    presence: () => {
      const who = rnd.pick(PEOPLE);
      const status = rnd.pick(["online", "idle", "dnd", "offline"] as const);
      set({ members: model.members.map((one) => (one.id === who ? { ...one, status } : one)) });
    },
    "member renamed": () => {
      const who = rnd.pick(PEOPLE);
      const displayName = rnd.pick(NAMES);
      set({ members: model.members.map((one) => (one.id === who ? { ...one, displayName } : one)) });
    },
    "member handle": () => {
      const who = rnd.pick(PEOPLE);
      set({
        members: model.members.map((one) =>
          one.id === who ? { ...one, handle: one.handle ? null : "somebody" } : one,
        ),
      });
    },
    "voice join": () => {
      const who = rnd.int(PEOPLE.length);
      const at = room().id;
      const gone = Object.fromEntries(
        Object.entries(model.occupancy).map(([key, people]) => [
          key,
          people.filter((one) => one.userId !== PEOPLE[who]),
        ]),
      );
      set({
        occupancy: { ...gone, [at]: [...(gone[at] ?? []), seat(PEOPLE[who]!, NAMES[who]!)] },
        ...(who === 0 ? { activeVoice: at } : {}),
      });
    },
    "voice leave": () => {
      if (seated.length === 0) return;
      const [at, people] = rnd.pick(seated);
      const [, ...rest] = people;
      set({
        occupancy: { ...model.occupancy, [at]: rest },
        ...(people[0]!.userId === ME ? { activeVoice: null } : {}),
      });
    },
    "voice state": () => {
      if (seated.length === 0) return;
      const [at, people] = rnd.pick(seated);
      const who = rnd.int(people.length);
      const field = rnd.pick(["muted", "deafened", "serverMuted", "sharingScreen", "hand"] as const);
      set({
        occupancy: {
          ...model.occupancy,
          [at]: people.map((one, n) =>
            n !== who
              ? one
              : field === "hand"
                ? { ...one, handRaisedAt: one.handRaisedAt ? null : 1 + rnd.int(50) }
                : { ...one, [field]: !one[field] },
          ),
        },
      });
    },
    speaking: () => {
      const peers = seated.flatMap(([, people]) => people.map((one) => one.peerId));
      set({ speaking: peers.filter(() => rnd.chance(0.5)) });
    },
    "channel renamed": () => {
      const { id: at } = any();
      const name = `renamed-${rnd.int(9)}`;
      edit(list.map((one) => (one.id === at ? { ...one, name } : one)));
    },
    "channel private": () => {
      const { id: at } = any();
      edit(list.map((one) => (one.id === at ? { ...one, isPrivate: !one.isPrivate } : one)));
    },
    "channel moved": () => {
      const { id: at, type } = any();
      const folder = list.find((one) => one.type === "category")!;
      const parentId = type === "category" || rnd.chance(0.5) ? null : folder.id;
      const position = rnd.int(12);
      edit(list.map((one) => (one.id === at ? { ...one, position, parentId } : one)));
    },
    "channel made or gone": () => {
      const extra = list.find((one) => one.position >= 1000);
      edit(
        extra
          ? list.filter((one) => one !== extra)
          : [...list, channel(model.serverId, 5000 + rnd.int(900), { position: 1000 })],
      );
    },
    "same channels, new objects": () => edit(list.map((one) => ({ ...one }))),
    permission: () => {
      const bit = rnd.pick(Object.keys(model.can) as Array<keyof Model["can"]>);
      set({ can: { ...model.can, [bit]: !model.can[bit] } });
    },
    "connect denied": () => set({ locked: rnd.chance(0.5) ? [room().id] : [] }),
    "server switch": () => {
      const next = rnd.pick(model.servers).id;
      set({ serverId: next, selected: model.channels[next]![0]!.id });
    },
    "server renamed": () => {
      const who = rnd.pick(model.servers).id;
      const name = `Server ${rnd.int(9)}`;
      set({ servers: model.servers.map((one) => (one.id === who ? { ...one, name } : one)) });
    },
    "servers reordered": () => {
      const [first, ...rest] = model.servers;
      set({ servers: [...rest, first!] });
    },
    "server public": () => {
      const who = rnd.pick(model.servers).id;
      set({
        servers: model.servers.map((one) =>
          one.id === who
            ? { ...one, isCommunity: !one.isCommunity, communitySlug: one.isCommunity ? null : "s" }
            : one,
        ),
        communities: rnd.chance(0.7),
      });
    },
    "channel switch": () => {
      const { id: at, type } = any();
      if (type !== "category") {
        set({
          selected: at,
          ...(model.unread[at]?.count
            ? { unread: { ...model.unread, [at]: { count: 0, mentions: 0 } } }
            : {}),
        });
      }
    },
    pins: () => set({ favorites: list.filter((one) => one.type !== "category" && rnd.chance(0.2)).map((one) => one.id) }),
    draft: () => act(() => writeDraft(any().id, rnd.chance(0.5) ? "half a thought" : "")),
    "notification level": () =>
      act(() => setChannelNotificationLevel(any().id, rnd.pick(["all", "mentions", "none"] as const))),
    "session planned": () =>
      set({
        sessions: rnd.chance(0.3)
          ? {}
          : { [room().id]: new Date(Date.now() + rnd.int(90) * 60_000).toISOString() },
      }),
    bau: () => set({ bauUnread: rnd.int(3) }),
    friends: () => set({ friends: PEOPLE.slice(1).filter(() => rnd.chance(0.5)) }),
    "icons only": () => set({ iconsOnly: !model.iconsOnly }),
    "mixed list": () => set({ mixed: !model.mixed }),
    look: () =>
      act(() => {
        const on = document.documentElement.dataset.testLook !== "pqp";
        document.documentElement.dataset.testLook = on ? "pqp" : "signal";
        setAppearancePreference(on ? "pqp" : "signal");
      }),
    collapse: () => {
      const n = rnd.int(6);
      return both(({ host }) => {
        const heads = host.querySelectorAll<HTMLElement>("[data-section-toggle]");
        act(() => heads[n % Math.max(1, heads.length)]?.click());
      });
    },
    "click a row": () => {
      const { id: at } = any();
      return both(({ host }) =>
        act(() => host.querySelector<HTMLElement>(`[data-channel-id="${at}"] button`)?.click()),
      );
    },
    "channel menu": () => {
      const { id: at } = any();
      return pickFromMenu((host) => host.querySelector(`[data-channel-id="${at}"] button`), rnd.int(30));
    },
    "permission, then a menu": async () => {
      const bit = rnd.pick(Object.keys(model.can) as Array<keyof Model["can"]>);
      set({ can: { ...model.can, [bit]: !model.can[bit] } });
      const what = rnd.pick([ROWS, SEATS, FACES]);
      const n = rnd.int(9);
      await compareMenu((host) => things(host, what)[n]);
    },
    "somebody dragged to a room": async () => {
      if (seated.length === 0) return;
      const who = rnd.pick(rnd.pick(seated)[1]).userId;
      const allowed = await dragOver(who, () => set({ locked: rnd.chance(0.5) ? [room().id] : [] }));
      // Only where it may land: a refusal shows a hint that goes away on a timer.
      const at = allowed.indexOf("move");
      await both(({ host }) => {
        if (at >= 0) {
          drag(things(host, ROWS)[at], "drop");
        }
        drag(inSeat(host, who), "dragend");
      });
    },
    // Each of these reaches the real app on its own as well as with the roster.
    "my own call": () => set({ activeVoice: rnd.chance(0.3) ? null : room().id }),
    "communities on or off": () => set({ communities: !model.communities }),
    "server menu": () => {
      const { id: at } = rnd.pick(model.servers);
      return pickFromMenu((host) => host.querySelector(`[data-rail-item="${at}"] button`), rnd.int(30));
    },
    "person menu": () => {
      if (seated.length === 0) return;
      const who = rnd.pick(rnd.pick(seated)[1]).userId;
      return pickFromMenu((host) => host.querySelector(`[data-voice-occupant="${who}"]`), rnd.int(30));
    },
  };
  if (deck.length === 0) {
    deck = Object.keys(events);
  }
  const name = deck.splice(rnd.int(deck.length), 1)[0]!;
  await events[name]!();
  // After "Move up" the rail focuses the tile that moved. Both copies do, the
  // document has one focus, and a focused tile shows its tooltip.
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  return name;
}

/**
 * Each thing that shows only in a menu, in a drag, or beside another change,
 * changed ALONE and looked at at once. Chance rarely does that.
 */
async function eachAlone() {
  const change = (what: string, next: Partial<Model>) => {
    set(next);
    compare(what);
  };
  const allow = (bit: keyof Model["can"]) =>
    change(bit, { can: { ...model.can, [bit]: true } });
  const here = () => model.channels[model.serverId]!;
  const edit = (what: string, each: (one: Channel) => Channel) =>
    change(what, { channels: { ...model.channels, [model.serverId]: here().map(each) } });
  const inMenus = async (what: string, changes: Array<() => void>) => {
    let before = await compareMenus(what);
    for (const make of changes) {
      make();
      const after = await compareMenus(what);
      // Without this a menu that never shows the thing would pass for a fresh one.
      expect(after, "the change shows in a menu").not.toEqual(before);
      before = after;
    }
  };

  change("another channel, nothing unread", { selected: id(102) });
  change("somebody speaks", { speaking: [`peer-${PEOPLE[1]}`] });
  await inMenus(SEATS, [
    () => allow("kick"),
    () => allow("mute"),
    () => allow("move"),
    () =>
      change("a handle", {
        members: model.members.map((one) =>
          one.id === PEOPLE[1] ? { ...one, handle: "bia" } : one,
        ),
      }),
  ]);
  await inMenus(ROWS, [
    () => allow("purge"),
    () => allow("manage"),
    () =>
      edit("a category renamed", (one) =>
        one.type === "category" ? { ...one, name: "Else" } : one,
      ),
    // The rows it moves past gain and lose "Move up" and "Move down".
    () =>
      edit("a channel to the end", (one) =>
        one.id === id(101) ? { ...one, position: 103.5 } : one,
      ),
  ]);
  await inMenus(TILES, [
    () =>
      change("servers reordered", { servers: [...model.servers.slice(1), model.servers[0]!] }),
  ]);
  // May I connect there: asked only while I drag myself.
  change("me in a room", { occupancy: { [id(104)]: [seat(ME, NAMES[0]!)] } });
  const open = await dragOver(ME, () => set({ locked: [] }));
  await both(({ host }) => void drag(inSeat(host, ME), "dragend"));
  const shut = await dragOver(ME, () => set({ locked: [id(105)] }));
  await both(({ host }) => void drag(inSeat(host, ME), "dragend"));
  expect(shut, "a closed room takes nobody").not.toEqual(open);
}

const SEEDS = Number(process.env.SIDEBAR_SEEDS ?? 2);
const STEPS = Number(process.env.SIDEBAR_STEPS ?? 100);
const FIRST = Number(process.env.SIDEBAR_FIRST_SEED ?? 1);

it("what shows only in a menu or a drag is never stale", { timeout: 120_000 }, eachAlone);

describe("whatever happens, in whatever order", () => {
  for (let seed = FIRST; seed < FIRST + SEEDS; seed += 1) {
    it(`seed ${seed}: the sidebar looks and acts as if it were drawn in full`, { timeout: 120_000 }, async () => {
      const rnd = seeded(seed);
      compare("mounting");
      const trail: string[] = [];
      for (let n = 0; n < STEPS; n += 1) {
        trail.push(await step(rnd));
        compare(`step ${n} (${trail.slice(-6).join(" > ")})`);
      }
    });
  }
});
