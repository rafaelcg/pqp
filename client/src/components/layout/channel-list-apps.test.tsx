// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import type { AppConfigEntry, AppSessionSummary, Channel, Server } from "@pqp/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { loadAppsConfig, resetAppsConfigForTests } from "@/hooks/use-apps-config";
import {
  applyCatchUp,
  resetAppSessionsForTests,
  takeAppOpen,
} from "@/lib/apps/app-sessions-store";
import { sectionCollapseKey } from "@/lib/collapsed-categories";
import { resetRedesignForTests, setRedesignPreview } from "@/lib/redesign";
import { ChannelList } from "./channel-list";

/**
 * A running app is a row under its channel, in the new look and only there:
 * whichever channel is open, folded or not, and in the icons-only strip.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

const api = vi.hoisted(() => ({ fetchAppsConfig: vi.fn() }));
vi.mock("@/lib/apps/api", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/apps/api")>();
  return { ...real, fetchAppsConfig: api.fetchAppsConfig };
});

const SERVER = "11111111-1111-4111-8111-111111111111";
const GERAL = "22222222-2222-4222-8222-222222222222";
const MESA = "33333333-3333-4333-8333-333333333333";
const LONGE = "44444444-4444-4444-8444-444444444444";
const CATEGORY = "55555555-5555-4555-8555-555555555555";
const SESSION = "66666666-6666-4666-8666-666666666666";
const ME = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BIA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const server = { id: SERVER, name: "Turma", ownerId: BIA, role: "member" } as unknown as Server;

function channel(id: string, name: string, type: Channel["type"], parentId: string | null = null) {
  return {
    id, serverId: SERVER, kind: "server", name, type, position: 0, parentId,
    isPrivate: false, topic: null, imageUrl: null, slowmodeSeconds: 0, voiceTransport: null,
  } as unknown as Channel;
}

const channels = [
  channel(GERAL, "geral", "text"),
  channel(MESA, "mesa", "voice"),
  channel(CATEGORY, "fundo", "category"),
  channel(LONGE, "longe", "text", CATEGORY),
];

const APP = {
  id: "pqp-locadora",
  icon: "gamepad",
  name: "name",
  players: { min: 1, max: 4, spectators: false, maxSpectators: 0 },
  shareAllowed: true,
  i18n: { "pt-BR": { name: "Locadora" }, en: { name: "Locadora" }, es: {} },
} as unknown as AppConfigEntry;

function session(userIds: string[]): AppSessionSummary {
  return {
    id: SESSION, appId: "pqp-locadora", appVersion: "1.0.0", startedBy: BIA, hostUserId: BIA,
    startedAt: "2026-10-19T09:59:00.000Z",
    participants: userIds.map((userId) => ({
      userId, role: "player" as const, joinedAt: "2026-10-19T10:00:00.000Z", connection: "present" as const,
    })),
    players: userIds.length, spectators: 0, handoff: null,
  };
}

let root: Root;
let host: HTMLElement;
const onSelectChannel = vi.fn();

function mount(extra: Record<string, unknown> = {}) {
  act(() => {
    root.render(
      <MemoryRouter>
        <TooltipProvider>
          <ChannelList
            server={server}
            channels={channels}
            selectedChannelId={GERAL}
            currentUserId={ME}
            canManage={false}
            voiceOccupancy={{}}
            activeVoiceChannelId={null}
            unread={{}}
            onSelectChannel={onSelectChannel}
            onCreateChannel={() => {}}
            onRenameChannel={() => {}}
            onDeleteChannel={() => {}}
            onOpenChannelSettings={() => {}}
            onMoveChannel={() => {}}
            onInvite={() => {}}
            onOpenMembers={() => {}}
            onOpenServerSettings={() => {}}
            {...extra}
          />
        </TooltipProvider>
      </MemoryRouter>,
    );
  });
}

const row = (id: string) => host.querySelector<HTMLElement>(`[data-channel-app="${id}"]`);

async function appsConfig(enabled: boolean) {
  resetAppsConfigForTests();
  api.fetchAppsConfig.mockResolvedValue({ enabled, origin: "https://apps.example", apps: [APP] });
  await loadAppsConfig(SERVER);
}

describe("a running app in the channel list", () => {
  beforeEach(async () => {
    window.localStorage.clear();
    resetAppSessionsForTests();
    resetRedesignForTests();
    onSelectChannel.mockReset();
    await appsConfig(true);
    setRedesignPreview(true);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    resetRedesignForTests();
  });

  it("is a row under a voice channel nobody here has open", () => {
    applyCatchUp(SERVER, [], [{ channelId: MESA, session: session([BIA]) }], 0);
    mount();
    expect(row(MESA)?.textContent).toContain("Locadora");
    expect(row(MESA)?.textContent).toContain("1 of 4");
    expect(row(GERAL)).toBeNull();
    expect(row(MESA)?.querySelector("button")?.getAttribute("aria-label")).toContain("mesa");
  });

  it("opens the channel and leaves the join to it", () => {
    applyCatchUp(SERVER, [], [{ channelId: MESA, session: session([BIA]) }], 0);
    mount();
    act(() => row(MESA)!.querySelector("button")!.click());
    expect(onSelectChannel).toHaveBeenCalledWith(MESA);
    expect(takeAppOpen(MESA, SESSION)).toBe(true);
    expect(takeAppOpen(MESA, SESSION)).toBe(false);
  });

  it("says when it is the app you are in", () => {
    applyCatchUp(SERVER, [], [{ channelId: LONGE, session: session([BIA, ME]) }], 0);
    mount();
    expect(row(LONGE)?.querySelector("[data-app-seated]")).not.toBeNull();
  });

  it("stays under a folded section, naming its channel", () => {
    window.localStorage.setItem(
      "pqp:collapsed-categories",
      JSON.stringify([sectionCollapseKey(SERVER, "voice")]),
    );
    applyCatchUp(SERVER, [], [{ channelId: MESA, session: session([BIA]) }], 0);
    mount();
    expect(host.querySelector(`[data-channel-id="${MESA}"]`)).toBeNull();
    expect(row(MESA)?.textContent).toContain("mesa");
  });

  it("is a tile in the icons-only strip", () => {
    applyCatchUp(SERVER, [], [{ channelId: MESA, session: session([BIA]) }], 0);
    mount({ iconsOnly: true, onExpand: () => {} });
    expect(row(MESA)?.getAttribute("aria-label")).toContain("Locadora");
  });

  it("draws nothing with the redesign off", () => {
    applyCatchUp(SERVER, [], [{ channelId: MESA, session: session([BIA]) }], 0);
    setRedesignPreview(false);
    mount();
    expect(row(MESA)).toBeNull();
  });

  it("draws nothing where the server has no apps", async () => {
    applyCatchUp(SERVER, [], [{ channelId: MESA, session: session([BIA]) }], 0);
    await appsConfig(false);
    mount();
    expect(row(MESA)).toBeNull();
  });
});
