// @vitest-environment jsdom
import type { FirstNightState, User } from "@pqp/shared";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/lib/i18n";
import { awaitFirstFriend, awaitedRoom } from "@/lib/first-night";
import type { OnboardingPath } from "@/lib/onboarding";
import { FirstFriendToast } from "./first-friend-toast";
import { OnboardingFlow } from "./onboarding-flow";

/**
 * The first-night test as the wizard meets it: who is never asked about, that
 * the control half gets today's step, and what the test half can do.
 */

const api = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  updateServer: vi.fn(),
  fetchMembers: vi.fn(),
  updatePreferences: vi.fn(),
}));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  ...api,
}));
vi.mock("@/lib/track", () => ({
  track: vi.fn(),
  trackOnboardingStart: vi.fn(),
  markOnboarded: vi.fn(),
  secondsSinceOnboardingStart: () => null,
}));
vi.mock("@/lib/sounds", () => ({ playCue: vi.fn() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ACTIVE: FirstNightState = {
  active: true,
  room: { serverId: "s1", name: "Sala de Marina", voiceChannelId: "v1", inviteCode: "abc" },
  liveCall: {
    serverId: "qg",
    serverName: "QG",
    channelId: "lobby",
    channelName: "Lobby",
    people: 3,
  },
};

let root: Root;
let host: HTMLElement;
let answers: { GET: FirstNightState; POST: FirstNightState | Error };
const writeText = vi.fn(async () => {});

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  answers = { GET: { active: false }, POST: ACTIVE };
  api.apiFetch.mockImplementation(async (_path: string, options?: RequestInit) => {
    const answer = options?.method === "POST" ? answers.POST : answers.GET;
    if (answer instanceof Error) {
      throw answer;
    }
    return answer;
  });
  api.updateServer.mockResolvedValue({ ok: true });
  api.updatePreferences.mockResolvedValue({});
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  window.localStorage.clear();
  vi.clearAllMocks();
  vi.useRealTimers();
});

const USER = {
  id: "u1",
  displayName: "Marina",
  username: "marina",
  tag: "marina#0417",
  avatarUrl: null,
  preferences: {},
} as unknown as User;

const handlers = () => ({
  onImportDiscord: vi.fn(),
  onUserUpdated: vi.fn(),
  onServerCreated: vi.fn(),
  onServerJoined: vi.fn(),
  onEnterCall: vi.fn(),
  onFirstNightRoom: vi.fn(),
  onDone: vi.fn(),
});

async function open(path: OnboardingPath, firstNight: boolean) {
  const on = handlers();
  await act(async () => {
    root.render(
      <MemoryRouter>
        <I18nProvider>
          <OnboardingFlow user={USER} path={path} firstNight={firstNight} {...on} />
        </I18nProvider>
      </MemoryRouter>,
    );
  });
  return on;
}

const find = (selector: string) => document.querySelector<HTMLElement>(selector);
async function click(selector: string) {
  await act(async () => {
    find(selector)!.click();
  });
}
const step = () => find("[data-onboarding-step]")?.dataset.onboardingStep;
const asked = () =>
  api.apiFetch.mock.calls.filter(([path]) => path === "/api/onboarding/first-night");

describe("who the wizard asks about", () => {
  it("never somebody who came with an intent, or by invite", async () => {
    await open("cold", false);
    await click("[data-onboarding-primary]");
    expect(step()).toBe("room");
    act(() => root.unmount());
    root = createRoot(host);
    await open("invite", true);
    expect(asked()).toEqual([]);
  });

  it("the control half, and a server that failed, get today's room step", async () => {
    answers.POST = { active: false };
    await open("cold", true);
    await click("[data-onboarding-primary]");
    expect(step()).toBe("room");
    expect(find('[data-onboarding-door="create"]')).not.toBeNull();
    act(() => root.unmount());
    root = createRoot(host);
    answers.POST = new Error("404 from an older API");
    await open("cold", true);
    await click("[data-onboarding-primary]");
    expect(step()).toBe("room");
  });
});

describe("the test half", () => {
  async function atCrew() {
    const on = await open("cold", true);
    await click("[data-onboarding-primary]");
    expect(step()).toBe("crew");
    return on;
  }

  it("finds its room named, copies one link, and goes into its call", async () => {
    const on = await atCrew();
    const post = asked().find(([, options]) => options?.method === "POST")!;
    expect(JSON.parse(post[1].body).roomName).toContain("Marina");
    expect(on.onFirstNightRoom).toHaveBeenCalledWith(ACTIVE.active && ACTIVE.room);
    expect(find("[data-crew-name]")).toHaveProperty("value", "Sala de Marina");
    await click("[data-crew-send]");
    expect(writeText).toHaveBeenCalledWith(
      expect.stringMatching(/\/app\/invite\/abc\?ref=onboarding$/),
    );
    await click("[data-crew-enter]");
    expect(on.onEnterCall).toHaveBeenCalledWith({
      kind: "own",
      serverId: "s1",
      channelId: "v1",
    });
    expect(on.onDone).toHaveBeenCalledOnce();
  });

  it("skipping opens the room and ends the first run", async () => {
    const on = await atCrew();
    await click("[data-crew-later]");
    expect(on.onServerCreated).toHaveBeenCalledWith("s1");
    expect(on.onDone).toHaveBeenCalledOnce();
    expect(on.onEnterCall).not.toHaveBeenCalled();
  });

  it("enters a live call only while it still has people", async () => {
    const on = await atCrew();
    answers.GET = { ...ACTIVE, liveCall: null } as FirstNightState;
    await click("[data-crew-live-enter]");
    expect(on.onEnterCall).not.toHaveBeenCalled();
    expect(find("[data-crew-live]")).toBeNull();
    expect(step()).toBe("crew");
  });

  it("shows no call when there is none", async () => {
    answers.POST = { ...ACTIVE, liveCall: null } as FirstNightState;
    await atCrew();
    expect(find("[data-crew-live]")).toBeNull();
  });

  it("keeps the invite and Discord doors, without a second create", async () => {
    await atCrew();
    await click("[data-crew-other]");
    expect(step()).toBe("room");
    expect(find('[data-onboarding-door="invite"]')).not.toBeNull();
    expect(find('[data-onboarding-door="create"]')).toBeNull();
  });

  it("a reload comes back to the same room without making another", async () => {
    answers.GET = ACTIVE;
    await open("cold", true);
    expect(step()).toBe("crew");
    expect(asked().every(([, options]) => options?.method !== "POST")).toBe(true);
  });
});

describe("the first friend", () => {
  const me = { id: "u1", displayName: "Marina", role: "owner", avatarUrl: null };
  const ana = { id: "u2", displayName: "Ana", role: "member", avatarUrl: null };

  async function toast() {
    const onEnterCall = vi.fn();
    await act(async () => {
      root.render(
        <I18nProvider>
          <FirstFriendToast
            userId="u1"
            inRoomCall={null}
            callOccupants={() => 0}
            onEnterCall={onEnterCall}
          />
        </I18nProvider>,
      );
    });
    return onEnterCall;
  }

  it("is announced once, when they come, and leads to the call", async () => {
    vi.useFakeTimers();
    awaitFirstFriend(window.localStorage, "u1", { serverId: "s1", voiceChannelId: "v1" });
    api.fetchMembers.mockResolvedValue({ members: [me] });
    const onEnterCall = await toast();
    expect(find("[data-first-friend]")).toBeNull();
    api.fetchMembers.mockResolvedValue({ members: [me, ana] });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(find("[data-first-friend]")?.textContent).toContain("Ana");
    expect(awaitedRoom(window.localStorage, "u1")).toBeNull();
    await click("[data-first-friend-enter]");
    expect(onEnterCall).toHaveBeenCalledWith("s1", "v1");
    expect(find("[data-first-friend]")).toBeNull();
  });

  it("asks nothing for an account with no room from the test", async () => {
    await toast();
    expect(api.fetchMembers).not.toHaveBeenCalled();
  });
});
