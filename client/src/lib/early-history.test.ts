import type { Message } from "@pqp/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createChatController } from "@/hooks/use-chat";
import { createHistoryLoadTracker } from "@/lib/history-load-tracker";
import type { RealtimeTransport } from "@/lib/realtime";
import {
  GAP_READ_ATTEMPTS,
  GAP_READ_LIMIT,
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
  const fetchAround = vi.fn<(id: string) => Promise<Page>>();
  const fetchPage = vi.fn<() => Promise<Page>>();
  const arrived = vi.fn();
  const start = (
    firstPage: Promise<Page> | null = Promise.resolve(page(first, hasMore)),
  ) =>
    startGapRead({
      chat,
      firstPage,
      stillOpen: () => state.open,
      fetchAround,
      fetchPage,
      beginLoad: () => tracker.quiet(CHANNEL),
      onRead: () => {},
      onArrived: arrived,
    });
  const bodies = () => chat.getMessages().map((one) => one.body);
  const live = (one: Message) =>
    chat.handleServerMessage({ type: "message-broadcast", message: one });
  const run = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
  return { chat, sent, fetchAround, fetchPage, arrived, start, state, bodies, live, run };
}

const badCursor = () => Object.assign(new Error("Unknown cursor"), { status: 400 });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("the read after the first ready", () => {
  it("reads around the newest row at once, and shows what is new once, in order", async () => {
    const t = setup([message(1), message(2)]);
    t.fetchAround.mockResolvedValue(page([message(1), message(2), message(3), message(4)]));
    t.start();
    // Nothing before this turn ends: the queued join goes out first.
    expect(t.fetchAround).not.toHaveBeenCalled();
    // 3 was stored before the join, 4 reached the socket too.
    t.live(message(4));
    await t.run();
    expect(t.fetchAround).toHaveBeenCalledWith(message(2).id);
    expect(t.bodies()).toEqual(["m1", "m2", "m3", "m4"]);
    expect(t.arrived).toHaveBeenCalledWith([message(3)]);
    t.live(message(3));
    expect(t.bodies()).toEqual(["m1", "m2", "m3", "m4"]);
    await t.run(60_000);
    expect(t.fetchAround).toHaveBeenCalledTimes(1);
    expect(t.fetchPage).not.toHaveBeenCalled();
    // Half the answer must hold a whole first page of 50.
    expect(GAP_READ_LIMIT).toBe(100);
  });

  it("waits until the first page is on screen", async () => {
    const t = setup([]);
    let shown!: (value: Page) => void;
    t.fetchAround.mockResolvedValue(page([message(1), message(2)]));
    t.start(new Promise<Page>((resolve) => (shown = resolve)));
    await t.run(60_000);
    expect(t.fetchAround).not.toHaveBeenCalled();
    // As `openChannel` does: on screen first, then resolved.
    t.chat.setMessages([message(1), message(3)], false);
    shown(page([message(1), message(3)]));
    await t.run();
    expect(t.fetchAround).toHaveBeenCalledWith(message(3).id);
    expect(t.bodies()).toEqual(["m1", "m2"]);
  });

  it("reads the newest page when there is nothing to read around", async () => {
    for (const firstPage of [
      () => Promise.resolve(page([])),
      () => {
        const failed = Promise.reject(new Error("offline"));
        failed.catch(() => {});
        return failed;
      },
      () => null,
    ]) {
      const t = setup([]);
      t.fetchPage.mockResolvedValue(page([message(1)]));
      t.start(firstPage());
      await t.run();
      expect(t.bodies()).toEqual(["m1"]);
      expect(t.fetchAround).not.toHaveBeenCalled();
    }
  });

  it("reads around an older row when the newest was deleted in the gap", async () => {
    const t = setup([message(1), message(2)]);
    t.fetchAround.mockRejectedValueOnce(badCursor()).mockResolvedValue(page([message(1)]));
    t.start();
    await t.run();
    expect(t.fetchAround).toHaveBeenLastCalledWith(message(1).id);
    expect(t.bodies()).toEqual(["m1"]);
    expect(t.fetchPage).not.toHaveBeenCalled();
  });

  it("empties a channel whose only message was deleted", async () => {
    const t = setup([message(1)]);
    t.fetchAround.mockRejectedValue(badCursor());
    t.fetchPage.mockResolvedValue(page([]));
    t.start();
    await t.run();
    expect(t.bodies()).toEqual([]);
  });

  it("reads the newest page when more came in than one read holds", async () => {
    const t = setup([message(1)], true);
    t.fetchAround.mockResolvedValue({ messages: [message(1), message(2)], hasMore: true, hasNewer: true });
    t.fetchPage.mockResolvedValue(page([message(200)], true));
    t.start();
    await t.run();
    // Sharing no row, so the old ones go rather than leave a hole.
    expect(t.bodies()).toEqual(["m200"]);
    expect(t.chat.hasMoreHistory()).toBe(true);
  });

  it("keeps older rows the answer does not reach", async () => {
    const t = setup([message(1), message(2), message(3)], true);
    t.fetchAround.mockResolvedValue(page([message(2), message(3)], true));
    t.start();
    await t.run();
    expect(t.bodies()).toEqual(["m1", "m2", "m3"]);
  });

  it("keeps a message that arrived live while the read was out", async () => {
    const t = setup([message(1)]);
    let answer!: (value: Page) => void;
    t.fetchAround.mockReturnValue(new Promise<Page>((resolve) => (answer = resolve)));
    t.start();
    await t.run();
    t.live(message(5));
    answer(page([message(1)]));
    await t.run();
    expect(t.bodies()).toEqual(["m1", "m5"]);
  });

  it("keeps a send still waiting for its echo at the bottom", async () => {
    const t = setup([message(1)]);
    t.chat.sendMessage("typed while connecting");
    t.fetchAround.mockResolvedValue(page([message(1), message(2)]));
    t.start();
    await t.run();
    expect(t.bodies()).toEqual(["m1", "m2", "typed while connecting"]);
  });

  it("does nothing once the reader is on another channel, or after cancel", async () => {
    const t = setup([message(1)]);
    t.start();
    t.state.open = false;
    await t.run(60_000);
    t.state.open = true;
    t.start()();
    await t.run(60_000);
    expect(t.fetchAround).not.toHaveBeenCalled();
    expect(t.fetchPage).not.toHaveBeenCalled();
  });

  it("does not pull a reader out of older history", async () => {
    const t = setup([message(1)]);
    t.start();
    t.chat.setMessages([message(1)], true, true);
    await t.run();
    expect(t.fetchAround).not.toHaveBeenCalled();
  });

  it("tries again when the read fails, then stops", async () => {
    const t = setup([message(1)]);
    t.fetchAround.mockRejectedValue(new Error("offline"));
    t.start();
    await t.run(60_000);
    expect(t.fetchAround).toHaveBeenCalledTimes(GAP_READ_ATTEMPTS);
    expect(t.bodies()).toEqual(["m1"]);
  });
});
