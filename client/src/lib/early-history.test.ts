import type { Message } from "@pqp/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createChatController } from "@/hooks/use-chat";
import { createHistoryLoadTracker } from "@/lib/history-load-tracker";
import type { RealtimeTransport } from "@/lib/realtime";
import {
  EARLY_CATCH_UP_ATTEMPTS,
  EARLY_CATCH_UP_MIN_MS,
  startEarlyCatchUp,
} from "./early-history";

vi.mock("@/lib/api", () => ({ apiFetch: vi.fn() }));
vi.mock("@/lib/notifications", () => ({
  notifyOpenChannelMessage: vi.fn(),
  notifyOpenChannelWhileAway: vi.fn(() => false),
}));

function createTransport() {
  const sent: unknown[] = [];
  const state = { connected: true };
  const transport: RealtimeTransport = {
    connect: () => {},
    disconnect: () => {},
    sendChat: (message) => sent.push(message),
    sendVoice: (message) => sent.push(message),
    onMessage: () => {},
    onReady: () => {},
    onError: () => {},
    onClose: () => {},
    onAuthUnavailable: () => {},
    onStatusChange: () => {},
    getStatus: () => (state.connected ? "online" : "reconnecting"),
    isConnected: () => state.connected,
    setCallActive: () => {},
    retryNow: () => {},
    getLastClose: () => null,
    getUnauthorizedStreak: () => 0,
  };
  return { transport, sent, state };
}

const ME = {
  id: "00000000-0000-4000-8000-000000000001",
  displayName: "Me",
  avatarUrl: null,
  tag: "me#0001",
  username: "me",
};

function serverMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: "00000000-0000-4000-8000-00000000000a",
    channelId: "c0000000-0000-4000-8000-000000000001",
    authorId: ME.id,
    authorName: "Me",
    authorTag: "me#0001",
    authorAvatarUrl: null,
    body: "hello",
    createdAt: new Date(0).toISOString(),
    editedAt: null,
    reactions: [],
    replyTo: null,
    attachments: [],
    pinnedAt: null,
    pinnedBy: null,
    embeds: [],
    isWebhook: false,
    isAutomod: false,
    webhookEmbeds: [],
    mentionEveryone: false,
    mentionHere: false,
    thread: null,
    chance: null,
    poll: null,
    ...overrides,
  };
}

const CHANNEL = "c0000000-0000-4000-8000-000000000001";

/** Message number `n`, stored at second `n`, written by somebody else. */
function message(n: number, overrides: Partial<Message> = {}): Message {
  return serverMessage({
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    channelId: CHANNEL,
    authorId: "00000000-0000-4000-8000-0000000000ff",
    createdAt: new Date(n * 1000).toISOString(),
    body: `m${n}`,
    ...overrides,
  });
}

/** A channel whose first page (`first`) landed before the socket was ready. */
function setup(first: Message[], hasMore = false) {
  const { transport, sent } = createTransport();
  const chat = createChatController(transport);
  chat.setCurrentUser(ME);
  chat.joinChannel(CHANNEL);
  chat.setMessages(first, hasMore);
  const tracker = createHistoryLoadTracker();
  const state = { open: true };
  const fetchPage = vi.fn<() => Promise<{ messages: Message[]; hasMore: boolean }>>();
  const arrived = vi.fn();
  const start = () =>
    startEarlyCatchUp({
      chat,
      stillOpen: () => state.open,
      fetchPage,
      beginLoad: () => tracker.quiet(CHANNEL),
      onRead: () => {},
      onCaughtUp: arrived,
      jitter: () => 0,
    });
  const bodies = () => chat.getMessages().map((one) => one.body);
  const live = (one: Message) =>
    chat.handleServerMessage({ type: "message-broadcast", message: one });
  const run = () => vi.advanceTimersByTimeAsync(EARLY_CATCH_UP_MIN_MS);
  return { chat, sent, fetchPage, arrived, start, state, bodies, live, run };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("the read after the first ready", () => {
  it("puts a message from the gap on screen once, in order", async () => {
    const t = setup([message(1), message(2)]);
    t.start();
    // 3 was stored before the join (nobody sent it here), 4 after it.
    t.live(message(4));
    t.fetchPage.mockResolvedValue({
      messages: [message(1), message(2), message(3), message(4)],
      hasMore: false,
    });
    await t.run();
    expect(t.bodies()).toEqual(["m1", "m2", "m3", "m4"]);
    expect(t.arrived).toHaveBeenCalledWith([message(3)]);
    // The same frame again changes nothing.
    t.live(message(3));
    expect(t.bodies()).toEqual(["m1", "m2", "m3", "m4"]);
  });

  it("waits for the server's page cache to age out", async () => {
    const t = setup([message(1)]);
    t.start();
    await vi.advanceTimersByTimeAsync(EARLY_CATCH_UP_MIN_MS - 1);
    expect(t.fetchPage).not.toHaveBeenCalled();
    // Past two cache lifetimes (2 s each), so no page from before the join.
    expect(EARLY_CATCH_UP_MIN_MS).toBeGreaterThan(4_000);
  });

  it("takes away what was deleted in the gap", async () => {
    const t = setup([message(1), message(2), message(3)]);
    t.start();
    t.fetchPage.mockResolvedValue({ messages: [message(1), message(3)], hasMore: false });
    await t.run();
    expect(t.bodies()).toEqual(["m1", "m3"]);
  });

  it("empties a channel whose only messages were deleted", async () => {
    const t = setup([message(1)]);
    t.start();
    t.fetchPage.mockResolvedValue({ messages: [], hasMore: false });
    await t.run();
    expect(t.bodies()).toEqual([]);
  });

  it("keeps a message that arrived live but is not in the page", async () => {
    const t = setup([message(1)]);
    t.start();
    t.live(message(5));
    t.fetchPage.mockResolvedValue({ messages: [message(1)], hasMore: false });
    await t.run();
    expect(t.bodies()).toEqual(["m1", "m5"]);
  });

  it("drops the old rows rather than leave a hole", async () => {
    const t = setup([message(1), message(2)], true);
    t.start();
    t.fetchPage.mockResolvedValue({ messages: [message(80), message(81)], hasMore: true });
    await t.run();
    expect(t.bodies()).toEqual(["m80", "m81"]);
    expect(t.chat.hasMoreHistory()).toBe(true);
  });

  it("keeps older rows the page does not reach", async () => {
    const t = setup([message(1), message(2), message(3)], true);
    t.start();
    t.fetchPage.mockResolvedValue({ messages: [message(2), message(3)], hasMore: true });
    await t.run();
    expect(t.bodies()).toEqual(["m1", "m2", "m3"]);
  });

  it("keeps a send still waiting for its echo", async () => {
    const t = setup([message(1)]);
    t.chat.sendMessage("typed while connecting");
    t.start();
    t.fetchPage.mockResolvedValue({ messages: [message(1)], hasMore: false });
    await t.run();
    expect(t.bodies()).toEqual(["m1", "typed while connecting"]);
  });

  it("does nothing once the reader is on another channel, or after cancel", async () => {
    const t = setup([message(1)]);
    t.start();
    t.state.open = false;
    await t.run();
    expect(t.fetchPage).not.toHaveBeenCalled();
    t.state.open = true;
    const cancel = t.start();
    cancel();
    await t.run();
    expect(t.fetchPage).not.toHaveBeenCalled();
  });

  it("does not pull a reader out of older history", async () => {
    const t = setup([message(1)]);
    t.start();
    t.chat.setMessages([message(1)], true, true);
    await t.run();
    expect(t.fetchPage).not.toHaveBeenCalled();
  });

  it("tries again when the read fails, then stops", async () => {
    const t = setup([message(1)]);
    t.fetchPage.mockRejectedValue(new Error("offline"));
    t.start();
    for (let i = 0; i < EARLY_CATCH_UP_ATTEMPTS + 2; i++) {
      await t.run();
    }
    expect(t.fetchPage).toHaveBeenCalledTimes(EARLY_CATCH_UP_ATTEMPTS);
    expect(t.bodies()).toEqual(["m1"]);
  });
});
