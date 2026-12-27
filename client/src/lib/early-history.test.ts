import type { Message } from "@pqp/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createChatController } from "@/hooks/use-chat";
import { createHistoryLoadTracker } from "@/lib/history-load-tracker";
import type { RealtimeTransport } from "@/lib/realtime";
import {
  GAP_READ_ATTEMPTS,
  LATE_READ_MIN_MS,
  LONG_GAP_MS,
  startGapRead,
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

type Page = { messages: Message[]; hasMore: boolean; hasNewer?: boolean };
const page = (messages: Message[], hasMore = false): Page => ({ messages, hasMore });

/** A channel whose first page (`first`) landed before the socket was ready. */
function setup(first: Message[], hasMore = false) {
  const { transport, sent } = createTransport();
  const chat = createChatController(transport);
  chat.setCurrentUser(ME);
  chat.joinChannel(CHANNEL);
  chat.setMessages(first, hasMore);
  const tracker = createHistoryLoadTracker();
  const state = { open: true };
  const fetchAfter = vi.fn<(id: string) => Promise<Page>>();
  const fetchPage = vi.fn<() => Promise<Page>>();
  const arrived = vi.fn();
  const start = (
    firstRead: Promise<Page> | null = Promise.resolve(page(first, hasMore)),
    firstReadAgeMs = 1_000,
  ) =>
    startGapRead({
      chat,
      firstRead,
      firstReadAgeMs,
      stillOpen: () => state.open,
      fetchAfter,
      fetchPage,
      beginLoad: () => tracker.quiet(CHANNEL),
      onRead: () => {},
      onArrived: arrived,
      jitter: () => 0,
    });
  const bodies = () => chat.getMessages().map((one) => one.body);
  const live = (one: Message) =>
    chat.handleServerMessage({ type: "message-broadcast", message: one });
  const run = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
  return { chat, sent, fetchAfter, fetchPage, arrived, start, state, bodies, live, run };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("the read after the first ready", () => {
  it("asks at once for what came after the page, and shows it once, in order", async () => {
    const t = setup([message(1), message(2)]);
    t.fetchAfter.mockResolvedValue(page([message(3), message(4)]));
    t.start();
    // Nothing before this turn ends: the queued join goes out first.
    expect(t.fetchAfter).not.toHaveBeenCalled();
    // 3 was stored before the join, 4 reached the socket too.
    t.live(message(4));
    await t.run();
    expect(t.fetchAfter).toHaveBeenCalledWith(message(2).id);
    expect(t.bodies()).toEqual(["m1", "m2", "m3", "m4"]);
    expect(t.arrived).toHaveBeenCalledWith([message(3)]);
    t.live(message(3));
    expect(t.bodies()).toEqual(["m1", "m2", "m3", "m4"]);
    await t.run(60_000);
    expect(t.fetchAfter).toHaveBeenCalledTimes(1);
    expect(t.fetchPage).not.toHaveBeenCalled();
  });

  it("waits for a first read that is still on its way", async () => {
    const t = setup([]);
    let land!: (value: Page) => void;
    t.fetchAfter.mockResolvedValue(page([message(2)]));
    t.start(new Promise<Page>((resolve) => (land = resolve)));
    await t.run();
    expect(t.fetchAfter).not.toHaveBeenCalled();
    land(page([message(1)]));
    await t.run();
    expect(t.bodies()).toEqual(["m2"]);
    // The first page is applied after, as `openChannel` does.
    t.chat.setMessages([message(1)], false);
    expect(t.bodies()).toEqual(["m1", "m2"]);
  });

  it("reads the whole page when there is nothing to ask after", async () => {
    for (const firstRead of [
      () => Promise.resolve(page([])),
      () => {
        // `openChannel` handles its own read's failure; so does this.
        const failed = Promise.reject(new Error("offline"));
        failed.catch(() => {});
        return failed;
      },
      () => null,
    ]) {
      const t = setup([]);
      t.fetchPage.mockResolvedValue(page([message(1)]));
      t.start(firstRead());
      await t.run();
      expect(t.bodies()).toEqual(["m1"]);
      expect(t.fetchAfter).not.toHaveBeenCalled();
    }
  });

  it("reads the page instead when the cursor was deleted in the gap", async () => {
    const t = setup([message(1), message(2)]);
    t.fetchAfter.mockRejectedValue(Object.assign(new Error("Unknown cursor"), { status: 400 }));
    t.fetchPage.mockResolvedValue(page([message(1), message(3)]));
    t.start();
    await t.run();
    expect(t.fetchAfter).toHaveBeenCalledTimes(1);
    expect(t.bodies()).toEqual(["m1", "m3"]);
  });

  it("reads the newest page when the gap holds more than one read", async () => {
    const t = setup([message(1)], true);
    t.fetchAfter.mockResolvedValue({ messages: [message(2)], hasMore: true, hasNewer: true });
    t.fetchPage.mockResolvedValue(page([message(200)], true));
    t.start();
    await t.run();
    expect(t.bodies()).toEqual(["m200"]);
  });

  it("after a long gap, also takes away what was deleted, later", async () => {
    const t = setup([message(1), message(2), message(3)]);
    t.fetchAfter.mockResolvedValue(page([]));
    t.fetchPage.mockResolvedValue(page([message(1), message(3)]));
    t.start(undefined, LONG_GAP_MS + 1);
    await t.run(LATE_READ_MIN_MS - 1);
    expect(t.fetchPage).not.toHaveBeenCalled();
    await t.run(1);
    expect(t.bodies()).toEqual(["m1", "m3"]);
    // Past two cache lifetimes (2 s each), so no page from before the join.
    expect(LATE_READ_MIN_MS).toBeGreaterThan(4_000);
  });

  it("empties a channel whose only message was deleted in a long gap", async () => {
    const t = setup([message(1)]);
    t.fetchAfter.mockRejectedValue(Object.assign(new Error("Unknown cursor"), { status: 400 }));
    t.fetchPage.mockResolvedValue(page([]));
    t.start(undefined, LONG_GAP_MS + 1);
    await t.run(LATE_READ_MIN_MS);
    expect(t.bodies()).toEqual([]);
  });

  it("keeps a message that arrived live but is not in a late page", async () => {
    const t = setup([message(1)]);
    t.fetchAfter.mockResolvedValue(page([]));
    t.fetchPage.mockResolvedValue(page([message(1)]));
    t.start(undefined, LONG_GAP_MS + 1);
    t.live(message(5));
    await t.run(LATE_READ_MIN_MS);
    expect(t.bodies()).toEqual(["m1", "m5"]);
  });

  it("drops the old rows rather than leave a hole", async () => {
    const t = setup([message(1), message(2)], true);
    t.fetchAfter.mockResolvedValue({ messages: [], hasMore: true, hasNewer: true });
    t.fetchPage.mockResolvedValue(page([message(80), message(81)], true));
    t.start();
    await t.run();
    expect(t.bodies()).toEqual(["m80", "m81"]);
    expect(t.chat.hasMoreHistory()).toBe(true);
  });

  it("keeps older rows a late page does not reach", async () => {
    const t = setup([message(1), message(2), message(3)], true);
    t.fetchAfter.mockResolvedValue(page([]));
    t.fetchPage.mockResolvedValue(page([message(2), message(3)], true));
    t.start(undefined, LONG_GAP_MS + 1);
    await t.run(LATE_READ_MIN_MS);
    expect(t.bodies()).toEqual(["m1", "m2", "m3"]);
  });

  it("keeps a send still waiting for its echo at the bottom", async () => {
    const t = setup([message(1)]);
    t.chat.sendMessage("typed while connecting");
    t.fetchAfter.mockResolvedValue(page([message(2)]));
    t.start();
    await t.run();
    expect(t.bodies()).toEqual(["m1", "m2", "typed while connecting"]);
  });

  it("does nothing once the reader is on another channel, or after cancel", async () => {
    const t = setup([message(1)]);
    t.start(undefined, LONG_GAP_MS + 1);
    t.state.open = false;
    await t.run(60_000);
    t.state.open = true;
    t.start(undefined, LONG_GAP_MS + 1)();
    await t.run(60_000);
    expect(t.fetchAfter).not.toHaveBeenCalled();
    expect(t.fetchPage).not.toHaveBeenCalled();
  });

  it("does not pull a reader out of older history", async () => {
    const t = setup([message(1)]);
    t.start();
    t.chat.setMessages([message(1)], true, true);
    await t.run();
    expect(t.fetchAfter).not.toHaveBeenCalled();
  });

  it("tries again when the read fails, then stops", async () => {
    const t = setup([message(1)]);
    t.fetchAfter.mockRejectedValue(new Error("offline"));
    t.start();
    await t.run(60_000);
    expect(t.fetchAfter).toHaveBeenCalledTimes(GAP_READ_ATTEMPTS);
    expect(t.bodies()).toEqual(["m1"]);
  });
});
