import { BASELINE_REJECTION_MESSAGE, type Message } from "@pqp/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createChatController,
  THREAD_CHANNEL_FRAMES,
  failedSendCopy,
  failedSendKey,
  messageCanRetry,
  messageRetryReady,
  remainingWaitSeconds,
  uploadDeadlineMs,
} from "./use-chat";
import type { RealtimeTransport } from "@/lib/realtime";

const notifyOpenChannelMessage = vi.fn();
const notifyOpenChannelWhileAway = vi.fn((..._args: unknown[]) => false);

vi.mock("@/lib/api", () => ({
  apiFetch: vi.fn(),
  editMessage: vi.fn(),
  deleteMessage: vi.fn(),
  bulkDeleteMessages: vi.fn(),
}));

vi.mock("@/lib/notifications", () => ({
  notifyOpenChannelMessage: (...args: unknown[]) =>
    notifyOpenChannelMessage(...args),
  notifyOpenChannelWhileAway: (...args: unknown[]) =>
    notifyOpenChannelWhileAway(...args),
}));

const api = await import("@/lib/api");

interface HistoryPage {
  messages: Message[];
  hasMore: boolean;
  hasNewer: boolean;
}

/** The controller talks to the endpoint directly, so pages arrive as URLs. */
function mockPage(page: Partial<HistoryPage>) {
  vi.mocked(api.apiFetch).mockResolvedValueOnce({
    messages: [],
    hasMore: false,
    hasNewer: false,
    ...page,
  });
}

function requestedUrl(call = 0): string {
  return vi.mocked(api.apiFetch).mock.calls[call]![0];
}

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

function setup() {
  const { transport, sent, state } = createTransport();
  const chat = createChatController(transport);
  chat.setCurrentUser(ME);
  chat.joinChannel(CHANNEL);
  return { chat, sent, transport: state };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  notifyOpenChannelMessage.mockReset();
  notifyOpenChannelWhileAway.mockReset();
  notifyOpenChannelWhileAway.mockReturnValue(false);
});

describe("optimistic sending", () => {
  it("shows a message at once while its file uploads and sends it when the file lands", async () => {
    const { chat, sent } = setup();
    let land!: (value: { attachmentId: string; width: number; height: number }) => void;
    const pending = new Promise<{ attachmentId: string; width: number; height: number }>((resolve) => {
      land = resolve;
    });
    chat.sendMessage("o mapa", null, [
      {
        attachmentId: "attachment-1",
        filename: "mapa.png",
        contentType: "image/png",
        byteSize: 10,
        width: null,
        height: null,
        previewUrl: "blob:local",
        pending,
      },
    ]);
    const before = sent.length;
    expect(chat.getMessages()[0]?.uploading).toBe(true);
    expect(chat.getMessages()[0]?.attachments?.[0]?.url).toBe("blob:local");

    land({ attachmentId: "11111111-1111-4111-8111-111111111111", width: 800, height: 600 });
    await vi.runAllTimersAsync();
    expect(sent.length).toBe(before + 1);
    const outgoing = sent.at(-1) as { attachmentIds?: string[] };
    expect(outgoing.attachmentIds).toEqual(["11111111-1111-4111-8111-111111111111"]);
    expect(chat.getMessages()[0]?.uploading).toBe(false);
    expect(chat.getMessages()[0]?.attachments?.[0]?.width).toBe(800);
  });

  it("fails the bubble without a retry when its file never uploads", async () => {
    const { chat, sent } = setup();
    let refuse!: (error: Error) => void;
    const pending = new Promise<{ attachmentId: string; width: null; height: null }>((_, reject) => {
      refuse = reject;
    });
    chat.sendMessage("", null, [
      {
        attachmentId: "attachment-1",
        filename: "mapa.png",
        contentType: "image/png",
        byteSize: 10,
        width: null,
        height: null,
        previewUrl: "blob:local",
        pending,
      },
    ]);
    const before = sent.length;
    refuse(new Error("put 500"));
    await vi.runAllTimersAsync();
    expect(sent.length).toBe(before);
    const [message] = chat.getMessages();
    expect(message?.failed).toBe(true);
    expect(message?.uploadFailed).toBe(true);
    expect(messageCanRetry(message!)).toBe(false);
  });

  it("keeps a failed upload send for its channel when the reader switches away", async () => {
    const { chat, sent } = setup();
    let refuse!: (error: Error) => void;
    const pending = new Promise<{ attachmentId: string; width: null; height: null }>((_, reject) => {
      refuse = reject;
    });
    chat.sendMessage("o mapa", null, [
      {
        attachmentId: "attachment-1",
        filename: "mapa.png",
        contentType: "image/png",
        byteSize: 10,
        width: null,
        height: null,
        previewUrl: "blob:local",
        pending,
      },
    ]);
    chat.joinChannel("other-channel");
    expect(chat.getMessages()).toHaveLength(0);
    const before = sent.length;
    refuse(new Error("put 500"));
    await vi.runAllTimersAsync();
    expect(sent.length).toBe(before);

    chat.joinChannel(CHANNEL);
    chat.setMessages([], false, false);
    const [message] = chat.getMessages();
    expect(message?.body).toBe("o mapa");
    expect(message?.uploadFailed).toBe(true);
  });

  it("still sends an upload to its channel after the reader switches away", async () => {
    const { chat, sent } = setup();
    let land!: (value: { attachmentId: string; width: number; height: number }) => void;
    const pending = new Promise<{ attachmentId: string; width: number; height: number }>((resolve) => {
      land = resolve;
    });
    chat.sendMessage("o mapa", null, [
      {
        attachmentId: "attachment-1",
        filename: "mapa.png",
        contentType: "image/png",
        byteSize: 10,
        width: null,
        height: null,
        previewUrl: "blob:local",
        pending,
      },
    ]);
    chat.joinChannel("other-channel");
    land({ attachmentId: "11111111-1111-4111-8111-111111111111", width: 800, height: 600 });
    await vi.runAllTimersAsync();
    const outgoing = sent.at(-1) as { type: string; channelId: string; attachmentIds?: string[] };
    expect(outgoing.type).toBe("message-create");
    expect(outgoing.channelId).toBe(CHANNEL);
    expect(outgoing.attachmentIds).toEqual(["11111111-1111-4111-8111-111111111111"]);
  });

  it("sends a message typed after an uploading one only after it, in order", async () => {
    const { chat, sent } = setup();
    let land!: (value: { attachmentId: string; width: null; height: null }) => void;
    const pending = new Promise<{ attachmentId: string; width: null; height: null }>((resolve) => {
      land = resolve;
    });
    chat.sendMessage("primeiro", null, [
      {
        attachmentId: "attachment-1",
        filename: "mapa.png",
        contentType: "image/png",
        byteSize: 10,
        width: null,
        height: null,
        previewUrl: "blob:local",
        pending,
      },
    ]);
    const before = sent.length;
    chat.sendMessage("segundo");
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.length).toBe(before);

    land({ attachmentId: "11111111-1111-4111-8111-111111111111", width: null, height: null });
    await vi.advanceTimersByTimeAsync(0);
    const bodies = sent
      .slice(before)
      .filter((frame) => (frame as { type: string }).type === "message-create")
      .map((frame) => (frame as { body: string }).body);
    expect(bodies).toEqual(["primeiro", "segundo"]);
  });

  it("keeps the files that landed when one upload fails, and frees slow mode", async () => {
    const { chat, sent } = setup();
    chat.setSlowMode({ seconds: 30, bypass: false });
    let refuse!: (error: Error) => void;
    const failing = new Promise<{ attachmentId: string; width: null; height: null }>((_, reject) => {
      refuse = reject;
    });
    const landed = Promise.resolve({
      attachmentId: "22222222-2222-4222-8222-222222222222",
      width: 10,
      height: 10,
    });
    chat.sendMessage("dois arquivos", null, [
      {
        attachmentId: "local-a",
        filename: "a.png",
        contentType: "image/png",
        byteSize: 10,
        width: null,
        height: null,
        previewUrl: "blob:a",
        pending: landed,
      },
      {
        attachmentId: "local-b",
        filename: "b.png",
        contentType: "image/png",
        byteSize: 10,
        width: null,
        height: null,
        previewUrl: "blob:b",
        pending: failing,
      },
    ]);
    expect(chat.getSlowModeHeldUntil()).toBeGreaterThan(0);
    const before = sent.length;
    refuse(new Error("put 500"));
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.length).toBe(before);
    const [message] = chat.getMessages();
    expect(message?.uploadFailed).toBe(true);
    expect(message?.attachments?.map((attachment) => attachment.id)).toEqual([
      "22222222-2222-4222-8222-222222222222",
      "local-b",
    ]);
    expect(chat.getSlowModeHeldUntil()).toBe(0);
  });

  it("fails a send whose upload never finishes instead of holding the channel", async () => {
    const { chat, sent } = setup();
    chat.sendMessage("travou", null, [
      {
        attachmentId: "attachment-1",
        filename: "mapa.png",
        contentType: "image/png",
        byteSize: 10,
        width: null,
        height: null,
        previewUrl: "blob:local",
        pending: new Promise(() => {}),
      },
    ]);
    chat.sendMessage("depois");
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    const stuck = chat.getMessages().find((message) => message.body === "travou");
    expect(stuck?.uploadFailed).toBe(true);
    const last = sent.at(-1) as { type: string; body: string };
    expect(last.type).toBe("message-create");
    expect(last.body).toBe("depois");
  });

  it("shows the message immediately as pending and sends a nonce", () => {
    const { chat, sent } = setup();
    chat.sendMessage("hi there");

    const [message] = chat.getMessages();
    expect(message?.body).toBe("hi there");
    expect(message?.pending).toBe(true);

    const outgoing = sent.at(-1) as { type: string; nonce?: string };
    expect(outgoing.type).toBe("message-create");
    expect(outgoing.nonce).toBe(message?.nonce);
  });

  it("replaces the optimistic bubble in place when the broadcast returns", () => {
    const { chat } = setup();
    chat.sendMessage("hi there");
    const nonce = chat.getMessages()[0]!.nonce!;

    chat.handleServerMessage({
      type: "message-broadcast",
      message: serverMessage({ body: "hi there" }),
      nonce,
    } as never);

    const messages = chat.getMessages();
    expect(messages).toHaveLength(1);
    expect(messages[0]!.pending).toBeFalsy();
    expect(messages[0]!.id).not.toContain("pending:");
  });

  it("does not duplicate a broadcast that arrives twice", () => {
    const { chat } = setup();
    const message = serverMessage({ authorId: "someone-else" });

    chat.handleServerMessage({ type: "message-broadcast", message } as never);
    chat.handleServerMessage({ type: "message-broadcast", message } as never);

    expect(chat.getMessages()).toHaveLength(1);
  });

  it("marks a message failed when no broadcast arrives, and retries on demand", () => {
    const { chat, sent } = setup();
    chat.sendMessage("hi");
    const nonce = chat.getMessages()[0]!.nonce!;

    vi.advanceTimersByTime(11_000);
    expect(chat.getMessages()[0]!.failed).toBe(true);
    expect(chat.getMessages()[0]!.pending).toBe(false);

    const before = sent.length;
    chat.retryMessage(nonce);
    expect(sent.length).toBe(before + 1);
    expect(chat.getMessages()[0]!.pending).toBe(true);
    expect(chat.getMessages()[0]!.failed).toBe(false);
  });

  it("discards a failed message on request", () => {
    const { chat } = setup();
    chat.sendMessage("hi");
    const nonce = chat.getMessages()[0]!.nonce!;
    vi.advanceTimersByTime(11_000);

    chat.discardMessage(nonce);
    expect(chat.getMessages()).toHaveLength(0);
  });

  it("marks a message failed with the server's reason, not the send timer", () => {
    const { chat } = setup();
    chat.sendMessage("hi");
    const nonce = chat.getMessages()[0]!.nonce!;

    chat.handleServerMessage({
      type: "message-rejected",
      channelId: CHANNEL,
      nonce,
      reason: "undeliverable",
    });

    const message = chat.getMessages()[0]!;
    expect(message.failed).toBe(true);
    expect(message.pending).toBe(false);
    expect(message.rejectReason).toBe("undeliverable");

    vi.advanceTimersByTime(11_000);
    expect(chat.getMessages()[0]!.rejectReason).toBe("undeliverable");
  });

  it("writes the server reason onto a bubble the send timer already failed", () => {
    const { chat } = setup();
    chat.sendMessage("hi");
    const nonce = chat.getMessages()[0]!.nonce!;
    vi.advanceTimersByTime(11_000);
    expect(chat.getMessages()[0]!.failed).toBe(true);
    expect(chat.getMessages()[0]!.rejectReason).toBeUndefined();

    chat.handleServerMessage({
      type: "message-rejected",
      channelId: CHANNEL,
      nonce,
      reason: "cannot-send",
    });

    expect(chat.getMessages()[0]!.rejectReason).toBe("cannot-send");
    expect(chat.getMessages()[0]!.failed).toBe(true);
  });

  it("holds retry until retryAfterMs has elapsed", () => {
    const { chat, sent } = setup();
    chat.sendMessage("hi");
    const nonce = chat.getMessages()[0]!.nonce!;

    chat.handleServerMessage({
      type: "message-rejected",
      channelId: CHANNEL,
      nonce,
      reason: "rate-limited",
      retryAfterMs: 2000,
    });

    const before = sent.length;
    chat.retryMessage(nonce);
    expect(sent.length).toBe(before);
    expect(chat.getMessages()[0]!.failed).toBe(true);

    vi.advanceTimersByTime(2000);
    chat.retryMessage(nonce);
    expect(sent.length).toBe(before + 1);
    expect(chat.getMessages()[0]!.pending).toBe(true);
    expect(chat.getMessages()[0]!.rejectReason).toBeUndefined();
  });

  it("names a slow-mode rejection", () => {
    expect(failedSendKey("slow-mode")).toBe("chat.reject.slowMode");
  });

  it("uses the composer wait copy on a slow-mode row", () => {
    const copy = failedSendCopy(
      { rejectReason: "slow-mode", retryAvailableAt: Date.now() + 12_000 },
      Date.now(),
    );
    expect(copy.key).toBe("composer.slowMode");
    expect(copy.vars).toEqual({ seconds: 12 });
  });

  it("names an AutoMod rejection and prefers the owner's own copy", () => {
    expect(failedSendKey("automod")).toBe("chat.reject.automod");
    expect(failedSendCopy({ rejectReason: "automod" })).toEqual({
      key: "chat.reject.automod",
    });
    expect(
      failedSendCopy({ rejectReason: "automod", automodMessage: "Aqui não." }),
    ).toEqual({ key: "chat.reject.automod", text: "Aqui não." });
  });

  it("draws pqp's own filter refusal in the reader's language, not as the owner's words", () => {
    expect(
      failedSendCopy({
        rejectReason: "automod",
        automodMessage: BASELINE_REJECTION_MESSAGE,
      }),
    ).toEqual({ key: "chat.reject.baseline" });
  });

  it("names a closed forum post and does not offer retry on it", () => {
    expect(failedSendKey("locked")).toBe("chat.reject.locked");
    expect(messageCanRetry({ failed: true, rejectReason: "locked" })).toBe(false);
  });

  it("does not offer retry on an AutoMod refusal", () => {
    expect(messageCanRetry({ failed: true, rejectReason: "automod" })).toBe(false);
  });

  it("does not offer retry on a permanent refusal", () => {
    for (const reason of ["no-access", "cannot-send", "undeliverable"] as const) {
      expect(messageCanRetry({ failed: true, rejectReason: reason })).toBe(
        false,
      );
      expect(messageRetryReady({ failed: true, rejectReason: reason })).toBe(
        false,
      );
    }
  });

  it("keeps retry visible through a wait, then ready when it elapses", () => {
    const now = Date.now();
    const waiting = {
      failed: true as const,
      rejectReason: "rate-limited" as const,
      retryAvailableAt: now + 2000,
    };
    expect(messageCanRetry(waiting)).toBe(true);
    expect(messageRetryReady(waiting, now)).toBe(false);
    expect(remainingWaitSeconds(waiting.retryAvailableAt, now)).toBe(2);
    expect(messageRetryReady(waiting, now + 2000)).toBe(true);
  });

  it("does not retry a permanent refusal", () => {
    const { chat, sent } = setup();
    chat.sendMessage("hi");
    const nonce = chat.getMessages()[0]!.nonce!;

    chat.handleServerMessage({
      type: "message-rejected",
      channelId: CHANNEL,
      nonce,
      reason: "cannot-send",
    });

    const before = sent.length;
    chat.retryMessage(nonce);
    expect(sent.length).toBe(before);
    expect(chat.getMessages()[0]!.failed).toBe(true);
    expect(chat.getMessages()[0]!.rejectReason).toBe("cannot-send");
  });

  it("holds send after a slow-mode rejection until retryAfterMs", () => {
    const { chat, sent } = setup();
    chat.sendMessage("hi");
    const nonce = chat.getMessages()[0]!.nonce!;

    chat.handleServerMessage({
      type: "message-rejected",
      channelId: CHANNEL,
      nonce,
      reason: "slow-mode",
      retryAfterMs: 3000,
    });

    expect(chat.getMessages()[0]!.rejectReason).toBe("slow-mode");
    expect(chat.getSlowModeHeldUntil()).toBeGreaterThan(Date.now());

    const before = sent.length;
    chat.sendMessage("again");
    expect(sent.length).toBe(before);

    vi.advanceTimersByTime(3000);
    chat.sendMessage("again");
    expect(sent.length).toBe(before + 1);
  });

  /**
   * The refusal must never cost the person their sentence. The draft is
   * already out of the field by the time the server answers, so it lives on
   * as the pending row: it keeps its body, it is marked retryable, and the
   * retry sends that same text rather than an empty frame.
   */
  it("keeps the typed text after a slow-mode refusal and resends it", () => {
    const { chat, sent } = setup();
    chat.setSlowMode({ seconds: 5, bypass: false });
    chat.sendMessage("calma que ja vai");
    const nonce = chat.getMessages()[0]!.nonce!;

    chat.handleServerMessage({
      type: "message-rejected",
      channelId: CHANNEL,
      nonce,
      reason: "slow-mode",
      retryAfterMs: 5000,
    });

    const held = chat.getMessages()[0]!;
    expect(held.body).toBe("calma que ja vai");
    expect(held.rejectReason).toBe("slow-mode");
    expect(messageCanRetry(held)).toBe(true);

    vi.advanceTimersByTime(5000);
    const before = sent.length;
    chat.retryMessage(nonce);
    expect(sent.length).toBe(before + 1);
    expect(sent[sent.length - 1]).toMatchObject({
      type: "message-create",
      body: "calma que ja vai",
    });
    // Still exactly one message in the list -- retry resends the row, it does
    // not leave a corpse behind and add a second.
    expect(chat.getMessages()).toHaveLength(1);
  });

  it("starts a countdown after a successful send when slow mode is on", () => {
    const { chat, sent } = setup();
    chat.setSlowMode({ seconds: 5, bypass: false });
    chat.sendMessage("first");
    expect(chat.getSlowModeHeldUntil()).toBeGreaterThan(Date.now());

    const before = sent.length;
    chat.sendMessage("second");
    expect(sent.length).toBe(before);

    vi.advanceTimersByTime(5000);
    chat.sendMessage("second");
    expect(sent.length).toBe(before + 1);
  });

  it("does not carry a slow-mode hold into another channel", () => {
    const { chat, sent } = setup();
    const other = "c0000000-0000-4000-8000-000000000002";
    chat.setSlowMode({ seconds: 5, bypass: false });
    chat.sendMessage("first");
    expect(chat.getSlowModeHeldUntil()).toBeGreaterThan(Date.now());

    chat.joinChannel(other);
    chat.setSlowMode({ seconds: 5, bypass: false });
    expect(chat.getSlowModeHeldUntil()).toBe(0);

    const before = sent.filter(
      (frame) => (frame as { type?: string }).type === "message-create",
    ).length;
    chat.sendMessage("other channel");
    expect(
      sent.filter((frame) => (frame as { type?: string }).type === "message-create"),
    ).toHaveLength(before + 1);
    expect(chat.getSlowModeHeldUntil()).toBeGreaterThan(Date.now());

    chat.joinChannel(CHANNEL);
    chat.setSlowMode({ seconds: 5, bypass: false });
    expect(chat.getSlowModeHeldUntil()).toBeGreaterThan(Date.now());
    const afterReturn = sent.length;
    chat.sendMessage("back");
    expect(sent.length).toBe(afterReturn);
  });

  it("does not hold a sender who bypasses slow mode", () => {
    const { chat, sent } = setup();
    chat.setSlowMode({ seconds: 5, bypass: true });
    chat.sendMessage("first");
    expect(chat.getSlowModeHeldUntil()).toBe(0);
    chat.sendMessage("second");
    expect(
      sent.filter((frame) => (frame as { type?: string }).type === "message-create"),
    ).toHaveLength(2);
  });

  it("clears a proactive hold when the send is refused for another reason", () => {
    const { chat } = setup();
    chat.setSlowMode({ seconds: 5, bypass: false });
    chat.sendMessage("hi");
    const nonce = chat.getMessages()[0]!.nonce!;
    expect(chat.getSlowModeHeldUntil()).toBeGreaterThan(0);

    chat.handleServerMessage({
      type: "message-rejected",
      channelId: CHANNEL,
      nonce,
      reason: "cannot-send",
    });

    expect(chat.getSlowModeHeldUntil()).toBe(0);
  });

  it("ignores a rejection for another channel", () => {
    const { chat } = setup();
    chat.sendMessage("hi");

    chat.handleServerMessage({
      type: "message-rejected",
      channelId: "c0000000-0000-4000-8000-000000000099",
      nonce: chat.getMessages()[0]!.nonce!,
      reason: "no-access",
    });

    expect(chat.getMessages()[0]!.pending).toBe(true);
    expect(chat.getMessages()[0]!.failed).toBeFalsy();
  });

  it("keeps a message pending while offline instead of failing it", () => {
    // The transport queues and delivers on reconnect, so failing the bubble
    // would invite a retry that sends the same message twice.
    const { chat, transport } = setup();
    transport.connected = false;
    chat.sendMessage("queued while offline");

    vi.advanceTimersByTime(30_000);
    expect(chat.getMessages()[0]!.pending).toBe(true);
    expect(chat.getMessages()[0]!.failed).toBeFalsy();
  });

  it("keeps an in-flight message through a history re-sync", () => {
    // The reconnect path re-fetches history; without this a message typed as
    // the socket dropped would vanish from the UI with no trace.
    const { chat } = setup();
    chat.sendMessage("typed as the socket dropped");
    expect(chat.getMessages()).toHaveLength(1);

    chat.setMessages([serverMessage({ body: "from the server" })], false);

    const bodies = chat.getMessages().map((m) => m.body);
    expect(bodies).toEqual(["from the server", "typed as the socket dropped"]);
    expect(chat.getMessages()[1]!.pending).toBe(true);
  });

  it("keeps a message the broadcast confirmed while the page was in flight", () => {
    // The window that made "start a thread and say something" lose the message
    // on iOS: a thread is opened *in order to type into it*, so the send lands
    // between the history request and its answer — and by the time the page
    // arrives the broadcast has already retired the optimistic row, leaving an
    // ordinary stored message that the page (which predates it) cannot contain.
    const { chat } = setup();
    chat.sendMessage("first thing said in the thread");
    const nonce = chat.getMessages()[0]!.nonce!;
    const confirmed = serverMessage({
      id: "00000000-0000-4000-8000-0000000000aa",
      body: "first thing said in the thread",
    });
    chat.handleServerMessage({
      type: "message-broadcast",
      message: confirmed,
      nonce,
    } as never);
    expect(chat.getMessages()[0]!.pending).toBeFalsy();

    // The page that was already in flight when the thread opened: empty, and
    // the tail (`hasNewer` false), because nothing had been said yet.
    chat.setMessages([], false, false);

    expect(chat.getMessages().map((m) => m.body)).toEqual([
      "first thing said in the thread",
    ]);
  });

  it("keeps somebody else's broadcast that arrived after the retry's snapshot but before its response", () => {
    // The "Try again" path (and the reconnect refetch) read the newest page on
    // the server, and while that request is in flight a live message can be
    // broadcast: it is newer than the page, which cannot contain it, and the
    // page replacing the window must not take it away. The page's own rows
    // come first, in order; the live one follows.
    const { chat } = setup();
    const snapshot = [
      serverMessage({ id: "00000000-0000-4000-8000-000000000001", body: "one" }),
      serverMessage({ id: "00000000-0000-4000-8000-000000000002", body: "two" }),
    ];
    chat.handleServerMessage({
      type: "message-broadcast",
      message: serverMessage({
        id: "00000000-0000-4000-8000-000000000003",
        body: "arrived during the retry",
        authorId: "00000000-0000-4000-8000-0000000000dd",
        createdAt: "2099-01-01T00:00:00.000Z",
      }),
    } as never);

    chat.setMessages(snapshot, false, false);

    expect(chat.getMessages().map((m) => m.body)).toEqual([
      "one",
      "two",
      "arrived during the retry",
    ]);
  });

  it("does not append live traffic onto a jumped-to window of older history", () => {
    // A page that stops short of the newest message is a jump, not a re-sync;
    // hanging live messages off the end of it would show them an hour early.
    const { chat } = setup();
    chat.handleServerMessage({
      type: "message-broadcast",
      message: serverMessage({
        id: "00000000-0000-4000-8000-0000000000bb",
        body: "live",
      }),
    } as never);

    chat.setMessages([serverMessage({ body: "old" })], true, true);

    expect(chat.getMessages().map((m) => m.body)).toEqual(["old"]);
  });

  it("drops an optimistic message the re-sync already contains", () => {
    const { chat } = setup();
    chat.sendMessage("hello");
    const nonce = chat.getMessages()[0]!.nonce!;
    chat.handleServerMessage({
      type: "message-broadcast",
      message: serverMessage({ body: "hello" }),
      nonce,
    } as never);

    chat.setMessages([serverMessage({ body: "hello" })], false);
    expect(chat.getMessages()).toHaveLength(1);
  });

  it("ignores broadcasts for a different channel", () => {
    const { chat } = setup();
    chat.handleServerMessage({
      type: "message-broadcast",
      message: serverMessage({
        channelId: "c0000000-0000-4000-8000-0000000000ff",
      }),
    } as never);
    expect(chat.getMessages()).toHaveLength(0);
  });
});

describe("reactions", () => {
  it("adds, increments and removes a reaction", () => {
    const { chat } = setup();
    chat.setMessages([serverMessage()]);
    const messageId = chat.getMessages()[0]!.id;

    chat.handleServerMessage({
      type: "reaction-broadcast",
      channelId: CHANNEL,
      messageId,
      emoji: "🔥",
      userId: ME.id,
      added: true,
      displayName: "Me",
    } as never);
    expect(chat.getMessages()[0]!.reactions).toEqual([
      {
        emoji: "🔥",
        count: 1,
        me: true,
        users: [{ id: ME.id, displayName: "Me" }],
      },
    ]);

    chat.handleServerMessage({
      type: "reaction-broadcast",
      channelId: CHANNEL,
      messageId,
      emoji: "🔥",
      userId: "someone-else",
      added: true,
      displayName: "Alice",
    } as never);
    expect(chat.getMessages()[0]!.reactions[0]).toMatchObject({
      count: 2,
      me: true,
      users: [
        { id: ME.id, displayName: "Me" },
        { id: "someone-else", displayName: "Alice" },
      ],
    });

    chat.handleServerMessage({
      type: "reaction-broadcast",
      channelId: CHANNEL,
      messageId,
      emoji: "🔥",
      userId: ME.id,
      added: false,
    } as never);
    expect(chat.getMessages()[0]!.reactions[0]).toMatchObject({
      count: 1,
      me: false,
      users: [{ id: "someone-else", displayName: "Alice" }],
    });

    chat.handleServerMessage({
      type: "reaction-broadcast",
      channelId: CHANNEL,
      messageId,
      emoji: "🔥",
      userId: "someone-else",
      added: false,
    } as never);
    expect(chat.getMessages()[0]!.reactions).toEqual([]);
  });

  it("refuses to react to a message that has not been stored yet", () => {
    const { chat, sent } = setup();
    chat.sendMessage("hi");
    const before = sent.length;
    chat.toggleReaction(chat.getMessages()[0]!.id, "🔥");
    expect(sent.length).toBe(before);
  });
});

describe("edit and delete", () => {
  it("applies an edit optimistically and rolls back on failure", async () => {
    const { chat } = setup();
    chat.setMessages([serverMessage({ body: "before" })]);
    const messageId = chat.getMessages()[0]!.id;

    vi.mocked(api.editMessage).mockRejectedValueOnce(new Error("nope"));
    await expect(chat.editMessage(messageId, "after")).rejects.toThrow("nope");
    expect(chat.getMessages()[0]!.body).toBe("before");

    vi.mocked(api.editMessage).mockResolvedValueOnce({
      message: serverMessage({ body: "after" }),
    });
    await chat.editMessage(messageId, "after");
    expect(chat.getMessages()[0]!.body).toBe("after");
  });

  it("removes a message optimistically and restores it on failure", async () => {
    const { chat } = setup();
    chat.setMessages([serverMessage()]);
    const messageId = chat.getMessages()[0]!.id;

    vi.mocked(api.deleteMessage).mockRejectedValueOnce(new Error("nope"));
    await expect(chat.deleteMessage(messageId)).rejects.toThrow("nope");
    expect(chat.getMessages()).toHaveLength(1);

    vi.mocked(api.deleteMessage).mockResolvedValueOnce({ ok: true });
    await chat.deleteMessage(messageId);
    expect(chat.getMessages()).toHaveLength(0);
  });

  it("applies update and delete broadcasts", () => {
    const { chat } = setup();
    chat.setMessages([serverMessage({ body: "before" })]);
    const messageId = chat.getMessages()[0]!.id;

    chat.handleServerMessage({
      type: "message-update",
      message: serverMessage({ body: "after", editedAt: new Date(1).toISOString() }),
    } as never);
    expect(chat.getMessages()[0]!.body).toBe("after");
    expect(chat.getMessages()[0]!.editedAt).not.toBeNull();

    chat.handleServerMessage({
      type: "message-delete",
      channelId: CHANNEL,
      messageId,
    } as never);
    expect(chat.getMessages()).toHaveLength(0);
  });
});

describe("bulk delete", () => {
  function loaded(count: number) {
    return Array.from({ length: count }, (_, index) =>
      serverMessage({
        id: `00000000-0000-4000-8000-0000000000${(index + 10).toString(16)}`,
        body: `m${index}`,
      }),
    );
  }

  it("removes every id a message-bulk-delete frame names, in one pass", () => {
    const { chat } = setup();
    const messages = loaded(4);
    chat.setMessages(messages);

    chat.handleServerMessage({
      type: "message-bulk-delete",
      channelId: CHANNEL,
      messageIds: [messages[0]!.id, messages[2]!.id],
    } as never);

    expect(chat.getMessages().map((m) => m.body)).toEqual(["m1", "m3"]);
  });

  it("ignores a bulk frame for another channel", () => {
    const { chat } = setup();
    const messages = loaded(2);
    chat.setMessages(messages);

    chat.handleServerMessage({
      type: "message-bulk-delete",
      channelId: "c0000000-0000-4000-8000-0000000000ff",
      messageIds: messages.map((m) => m.id),
    } as never);

    expect(chat.getMessages()).toHaveLength(2);
  });

  it("marks replies whose parent went in the sweep", () => {
    const { chat } = setup();
    const parent = serverMessage({
      id: "00000000-0000-4000-8000-0000000000aa",
      body: "parent",
    });
    const child = serverMessage({
      id: "00000000-0000-4000-8000-0000000000bb",
      body: "child",
      replyTo: {
        id: parent.id,
        authorId: ME.id,
        authorName: "Me",
        excerpt: "parent",
        deleted: false,
      },
    });
    chat.setMessages([parent, child]);

    chat.handleServerMessage({
      type: "message-bulk-delete",
      channelId: CHANNEL,
      messageIds: [parent.id],
    } as never);

    const [remaining] = chat.getMessages();
    expect(remaining!.body).toBe("child");
    expect(remaining!.replyTo?.deleted).toBe(true);
  });

  it("removes only the ids the server says actually went", async () => {
    const { chat } = setup();
    const messages = loaded(3);
    chat.setMessages(messages);

    // Somebody else deleted the third one a moment ago, so the server answers
    // with two. Trusting the request instead would blank a row that is still
    // there for everyone else.
    vi.mocked(api.bulkDeleteMessages).mockResolvedValueOnce({
      deleted: 2,
      messageIds: [messages[0]!.id, messages[1]!.id],
    });

    const deleted = await chat.bulkDeleteMessages(messages.map((m) => m.id));
    expect(deleted).toBe(2);
    expect(chat.getMessages().map((m) => m.body)).toEqual(["m2"]);
  });

  it("leaves the messages alone when the request is refused", async () => {
    const { chat } = setup();
    const messages = loaded(2);
    chat.setMessages(messages);
    vi.mocked(api.bulkDeleteMessages).mockRejectedValueOnce(
      new Error("Slow down"),
    );

    await expect(
      chat.bulkDeleteMessages(messages.map((m) => m.id)),
    ).rejects.toThrow("Slow down");
    // Nothing optimistic: a hundred rows put back after a 429 is worse than a
    // beat of latency.
    expect(chat.getMessages()).toHaveLength(2);
  });
});

describe("replies", () => {
  const PARENT = {
    id: "00000000-0000-4000-8000-0000000000aa",
    authorId: "00000000-0000-4000-8000-0000000000bb",
    authorName: "Ana",
    body: "the original question",
  };

  it("quotes the parent optimistically and tells the server which one", () => {
    const { chat, sent } = setup();
    chat.sendMessage("the answer", PARENT);

    expect(chat.getMessages()[0]!.replyTo).toEqual({
      id: PARENT.id,
      authorId: PARENT.authorId,
      authorName: "Ana",
      excerpt: "the original question",
      deleted: false,
    });
    expect(sent.at(-1)).toMatchObject({ replyToId: PARENT.id });
  });

  it("omits replyToId entirely for an ordinary message", () => {
    const { chat, sent } = setup();
    chat.sendMessage("just talking");

    expect(chat.getMessages()[0]!.replyTo).toBeNull();
    expect(sent.at(-1)).not.toHaveProperty("replyToId");
  });

  it("still replies to the same message on retry", () => {
    const { chat, sent } = setup();
    chat.sendMessage("the answer", PARENT);
    const nonce = chat.getMessages()[0]!.nonce!;

    vi.advanceTimersByTime(10_000);
    expect(chat.getMessages()[0]!.failed).toBe(true);

    chat.retryMessage(nonce);
    expect(sent.at(-1)).toMatchObject({ replyToId: PARENT.id });
  });

  it("marks a quote as deleted when its parent is removed live", () => {
    const { chat } = setup();
    chat.setMessages([
      serverMessage({
        id: "00000000-0000-4000-8000-00000000000b",
        body: "the answer",
        replyTo: {
          id: PARENT.id,
          authorId: PARENT.authorId,
          authorName: "Ana",
          excerpt: "the original question",
          deleted: false,
        },
      }),
    ]);

    chat.handleServerMessage({
      type: "message-delete",
      channelId: CHANNEL,
      messageId: PARENT.id,
    } as never);

    // The reply itself must survive — only the quote loses its target.
    const [reply] = chat.getMessages();
    expect(reply!.body).toBe("the answer");
    expect(reply!.replyTo).toEqual({
      id: PARENT.id,
      authorId: null,
      authorName: null,
      excerpt: "",
      deleted: true,
    });
  });
});

describe("typing indicators", () => {
  it("throttles outbound typing notices", () => {
    const { chat, sent } = setup();
    chat.notifyTyping();
    chat.notifyTyping();
    chat.notifyTyping();
    expect(sent.filter((m) => (m as { type: string }).type === "typing")).toHaveLength(
      1,
    );
  });

  it("tracks other users and expires them", () => {
    const { chat } = setup();
    chat.handleServerMessage({
      type: "typing-broadcast",
      channelId: CHANNEL,
      userId: "u1",
      displayName: "Ana",
    } as never);
    expect(chat.getTypingUsers()).toEqual([
      { userId: "u1", displayName: "Ana" },
    ]);

    vi.advanceTimersByTime(6_000);
    expect(chat.getTypingUsers()).toEqual([]);
  });

  it("drops somebody's typing line the moment their message arrives", () => {
    const { chat } = setup();
    chat.handleServerMessage({
      type: "typing-broadcast",
      channelId: CHANNEL,
      userId: "u1",
      displayName: "Ana",
    } as never);
    chat.handleServerMessage({
      type: "typing-broadcast",
      channelId: CHANNEL,
      userId: "u2",
      displayName: "Bia",
    } as never);
    expect(chat.getTypingUsers()).toHaveLength(2);

    chat.handleServerMessage({
      type: "message-broadcast",
      message: serverMessage({ authorId: "u1" }),
    } as never);
    // Ana sent; Bia is still typing, with no wait for the five-second expiry.
    expect(chat.getTypingUsers()).toEqual([{ userId: "u2", displayName: "Bia" }]);
  });

  it("ignores its own typing echo", () => {
    const { chat } = setup();
    chat.handleServerMessage({
      type: "typing-broadcast",
      channelId: CHANNEL,
      userId: ME.id,
      displayName: "Me",
    } as never);
    expect(chat.getTypingUsers()).toEqual([]);
  });

  // Regression for the busy-watch-party freeze: `getTypingUsers()` is read on
  // every render of whatever displays it, which in a live channel can be
  // dozens of times a second. Rebuilding the array every call hands the
  // caller a new reference each time even when nobody's typing state moved,
  // which defeats a `memo()` boundary downstream (see message-list.tsx's
  // `MessageList`). It must return the SAME array when the active typers are
  // unchanged, and a genuinely new array only when they differ.
  it("returns the same array reference across calls when typers have not changed", () => {
    const { chat } = setup();
    chat.handleServerMessage({
      type: "typing-broadcast",
      channelId: CHANNEL,
      userId: "u1",
      displayName: "Ana",
    } as never);
    const first = chat.getTypingUsers();
    const second = chat.getTypingUsers();
    expect(second).toBe(first);

    chat.handleServerMessage({
      type: "typing-broadcast",
      channelId: CHANNEL,
      userId: "u2",
      displayName: "Beto",
    } as never);
    const third = chat.getTypingUsers();
    expect(third).not.toBe(first);
    expect(third).toEqual([
      { userId: "u1", displayName: "Ana" },
      { userId: "u2", displayName: "Beto" },
    ]);

    vi.advanceTimersByTime(6_000);
    const fourth = chat.getTypingUsers();
    expect(fourth).toEqual([]);
    expect(fourth).not.toBe(third);
    // Empty stays stable too, once settled.
    expect(chat.getTypingUsers()).toBe(fourth);
  });

  // Farol caught this: the cache key used to be user ids alone, so a rename
  // mid-typing (the same person, still actively typing) left the indicator
  // showing the stale name until the active set changed for some other
  // reason. The display name has to be part of what invalidates the cache.
  it("picks up a display name change for a user who stays active", () => {
    const { chat } = setup();
    chat.handleServerMessage({
      type: "typing-broadcast",
      channelId: CHANNEL,
      userId: "u1",
      displayName: "Ana",
    } as never);
    const first = chat.getTypingUsers();
    expect(first).toEqual([{ userId: "u1", displayName: "Ana" }]);

    // Same user, still active, renamed mid-typing (a fresh typing-broadcast
    // carrying the new name, the only way this field can change).
    chat.handleServerMessage({
      type: "typing-broadcast",
      channelId: CHANNEL,
      userId: "u1",
      displayName: "Ana Paula",
    } as never);
    const second = chat.getTypingUsers();
    expect(second).not.toBe(first);
    expect(second).toEqual([{ userId: "u1", displayName: "Ana Paula" }]);
  });

  // A second Farol pass on the same fix: the cache key used to join
  // "userId:displayName" pairs with a plain comma, so a comma inside a
  // display name could make two DIFFERENT active sets stringify to the same
  // key. Concretely, under the old scheme, one user named "1,b:2" and two
  // users named "1" / "2" both joined to the literal string "a:1,b:2" —
  // proof by construction, not just a suspicion.
  it("does not collide when a display name contains the old separator", () => {
    const { chat } = setup();
    chat.handleServerMessage({
      type: "typing-broadcast",
      channelId: CHANNEL,
      userId: "a",
      displayName: "1,b:2",
    } as never);
    const oneUserCommaName = chat.getTypingUsers();
    expect(oneUserCommaName).toEqual([{ userId: "a", displayName: "1,b:2" }]);

    // Switch to the OTHER active set that collided under the old scheme:
    // "a" typing "1" and "b" typing "2".
    chat.handleServerMessage({
      type: "typing-broadcast",
      channelId: CHANNEL,
      userId: "a",
      displayName: "1",
    } as never);
    chat.handleServerMessage({
      type: "typing-broadcast",
      channelId: CHANNEL,
      userId: "b",
      displayName: "2",
    } as never);
    const twoUsersSplit = chat.getTypingUsers();
    expect(twoUsersSplit).not.toBe(oneUserCommaName);
    expect(twoUsersSplit).toEqual(
      expect.arrayContaining([
        { userId: "a", displayName: "1" },
        { userId: "b", displayName: "2" },
      ]),
    );
    expect(twoUsersSplit).toHaveLength(2);
  });
});

describe("history pagination", () => {
  it("prepends older messages and reports how many arrived", async () => {
    const { chat } = setup();
    chat.setMessages([serverMessage({ id: "00000000-0000-4000-8000-00000000000b" })], true);

    mockPage({
      messages: [serverMessage({ id: "00000000-0000-4000-8000-00000000000c" })],
    });

    const added = await chat.loadOlder();
    expect(added).toBe(1);
    expect(chat.getMessages().map((m) => m.id)).toEqual([
      "00000000-0000-4000-8000-00000000000c",
      "00000000-0000-4000-8000-00000000000b",
    ]);
    expect(chat.hasMoreHistory()).toBe(false);
  });

  it("does nothing when there is no more history", async () => {
    const { chat } = setup();
    chat.setMessages([serverMessage()], false);
    expect(await chat.loadOlder()).toBe(0);
    expect(api.apiFetch).not.toHaveBeenCalled();
  });

  it("stops offering history when the server rejects the cursor", async () => {
    const { chat } = setup();
    chat.setMessages([serverMessage()], true);

    const rejected = Object.assign(new Error("Unknown cursor"), { status: 400 });
    vi.mocked(api.apiFetch).mockRejectedValueOnce(rejected);

    expect(await chat.loadOlder()).toBe(0);
    expect(chat.hasMoreHistory()).toBe(false);
  });

  it("keeps history available when a load fails transiently", async () => {
    const { chat } = setup();
    chat.setMessages([serverMessage()], true);

    const offline = Object.assign(new Error("Network error"), { status: 0 });
    vi.mocked(api.apiFetch).mockRejectedValueOnce(offline);

    expect(await chat.loadOlder()).toBe(0);
    expect(chat.hasMoreHistory()).toBe(true);
  });

  it("drops a page that arrives after the channel changed", async () => {
    const { chat } = setup();
    chat.setMessages([serverMessage()], true);

    let resolvePage: (value: HistoryPage) => void = () => {};
    vi.mocked(api.apiFetch).mockReturnValueOnce(
      new Promise((resolve) => {
        resolvePage = resolve as (value: HistoryPage) => void;
      }),
    );

    const pending = chat.loadOlder();
    chat.joinChannel("c0000000-0000-4000-8000-0000000000ff");
    resolvePage({ messages: [serverMessage()], hasMore: false, hasNewer: false });

    expect(await pending).toBe(0);
    expect(chat.getMessages()).toHaveLength(0);
  });
});

/** Ascending ids so a merged window can be checked by order alone. */
function history(count: number, from = 0): Message[] {
  return Array.from({ length: count }, (_, index) => {
    const n = from + index;
    return serverMessage({
      id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
      body: `m${n}`,
      createdAt: new Date(n * 1000).toISOString(),
    });
  });
}

describe("reconnect resync", () => {
  // App.tsx's transport.onReady(reconnected) handler re-subscribes and then
  // refetches only the tail page (`fetchMessages(channelId)`, no cursor),
  // handing it to `chat.setMessages` with the window otherwise untouched.
  it("keeps a scrolled-up older page below a fresh tail, not after it", () => {
    const { chat } = setup();
    // The user had scrolled up (loadOlder) before the disconnect, so the
    // window holds an older page in front of the messages near the tail.
    chat.setMessages(history(6, 0), true);

    // Reconnect resync: only the newest page is refetched and merged in.
    chat.setMessages(history(2, 10));

    expect(chat.getMessages().map((m) => m.body)).toEqual([
      "m0",
      "m1",
      "m2",
      "m3",
      "m4",
      "m5",
      "m10",
      "m11",
    ]);
  });

  it("still carries a message sent during the gap, in order", () => {
    const { chat } = setup();
    chat.setMessages(history(2, 0), true);
    // A message sent while offline, broadcast back before the resync lands.
    chat.setMessages([...history(2, 0), ...history(1, 20)]);

    chat.setMessages(history(2, 10));

    expect(chat.getMessages().map((m) => m.body)).toEqual([
      "m0",
      "m1",
      "m10",
      "m11",
      "m20",
    ]);
  });
});

describe("jumping into history", () => {
  it("fetches a page around a message that is not loaded", async () => {
    const { chat } = setup();
    chat.setMessages(history(2, 8), true);

    mockPage({ messages: history(4), hasMore: true, hasNewer: true });

    expect(await chat.jumpTo("00000000-0000-4000-8000-000000000002")).toBe(true);
    expect(requestedUrl()).toContain(
      "around=00000000-0000-4000-8000-000000000002",
    );
    expect(chat.getMessages().map((m) => m.body)).toEqual([
      "m0",
      "m1",
      "m2",
      "m3",
    ]);
    expect(chat.hasNewerHistory()).toBe(true);
  });

  it("scrolls to a loaded message without asking the server", async () => {
    const { chat } = setup();
    const loaded = history(3);
    chat.setMessages(loaded, true);

    expect(await chat.jumpTo(loaded[1]!.id)).toBe(true);
    expect(api.apiFetch).not.toHaveBeenCalled();
  });

  /** A page held until the test releases it. */
  function holdPage() {
    let release: (page: HistoryPage) => void = () => {};
    vi.mocked(api.apiFetch).mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve as (page: HistoryPage) => void;
      }),
    );
    return (page: HistoryPage) => release(page);
  }

  it("drops a page fetched for a jump that a jump to a loaded message overtook", async () => {
    const { chat } = setup();
    const tail = history(3, 50);
    chat.setMessages(tail, true);

    const release = holdPage();
    const older = chat.jumpTo("00000000-0000-4000-8000-000000000002");
    // The reader then jumps to a message already on screen.
    expect(await chat.jumpTo(tail[1]!.id)).toBe(true);
    release({ messages: history(4), hasMore: true, hasNewer: true });

    expect(await older).toBe(false);
    expect(chat.getMessages().map((m) => m.body)).toEqual(["m50", "m51", "m52"]);
    expect(chat.hasNewerHistory()).toBe(false);
  });

  it("drops a page fetched for a jump when the reader sends meanwhile", async () => {
    const { chat } = setup();
    chat.setMessages(history(3, 50), true);

    const release = holdPage();
    const older = chat.jumpTo("00000000-0000-4000-8000-000000000002");
    chat.sendMessage("sent while fetching");
    release({ messages: history(4), hasMore: true, hasNewer: true });

    expect(await older).toBe(false);
    expect(chat.getMessages().map((m) => m.body)).toEqual([
      "m50",
      "m51",
      "m52",
      "sent while fetching",
    ]);
    expect(chat.hasNewerHistory()).toBe(false);
  });

  it("drops a page fetched for a jump when the reader returns to the present", async () => {
    const { chat } = setup();
    chat.setMessages(history(3, 50), true);

    const releaseJump = holdPage();
    const older = chat.jumpTo("00000000-0000-4000-8000-000000000002");
    mockPage({ messages: history(3, 60), hasMore: true, hasNewer: false });
    expect(await chat.resetToTail()).toBe(true);
    releaseJump({ messages: history(4), hasMore: true, hasNewer: true });

    expect(await older).toBe(false);
    const bodies = chat.getMessages().map((m) => m.body);
    expect(bodies.slice(-3)).toEqual(["m60", "m61", "m62"]);
    expect(bodies).not.toContain("m2");
    expect(chat.hasNewerHistory()).toBe(false);
  });

  it("reports a message it cannot reach instead of emptying the channel", async () => {
    const { chat } = setup();
    chat.setMessages(history(2), true);

    const deleted = Object.assign(new Error("Unknown cursor"), { status: 400 });
    vi.mocked(api.apiFetch).mockRejectedValueOnce(deleted);

    expect(await chat.jumpTo("00000000-0000-4000-8000-00000000ffff")).toBe(
      false,
    );
    expect(chat.getMessages()).toHaveLength(2);
  });

  it("pages forward from the newest loaded message and stops at the present", async () => {
    const { chat } = setup();
    chat.setMessages(history(2), true, true);

    mockPage({ messages: history(2, 2), hasMore: true, hasNewer: false });
    const added = await chat.loadNewer();

    expect(added).toBe(2);
    expect(requestedUrl()).toContain(
      "after=00000000-0000-4000-8000-000000000001",
    );
    expect(chat.getMessages().map((m) => m.body)).toEqual([
      "m0",
      "m1",
      "m2",
      "m3",
    ]);
    expect(chat.hasNewerHistory()).toBe(false);

    expect(await chat.loadNewer()).toBe(0);
    expect(api.apiFetch).toHaveBeenCalledTimes(1);
  });

  it("ignores a live message while the window stops short of the present", () => {
    const { chat } = setup();
    chat.setMessages(history(2), true, true);

    chat.handleServerMessage({
      type: "message-broadcast",
      message: serverMessage({ id: "00000000-0000-4000-8000-0000000000ff" }),
    } as never);

    expect(chat.getMessages()).toHaveLength(2);
  });

  it("keeps a page it already holds out of the next one", async () => {
    const { chat } = setup();
    chat.setMessages(history(3), true, true);

    // The server pages from the cursor, but an overlapping page must not double
    // rows the window is already showing.
    mockPage({ messages: history(3, 2), hasNewer: false });
    const added = await chat.loadNewer();

    expect(added).toBe(2);
    expect(chat.getMessages().map((m) => m.body)).toEqual([
      "m0",
      "m1",
      "m2",
      "m3",
      "m4",
    ]);
  });

  it("returns to the newest page when the reader jumps to the present", async () => {
    const { chat } = setup();
    chat.setMessages(history(2), true, true);

    mockPage({ messages: history(2, 8), hasMore: true, hasNewer: false });
    expect(await chat.resetToTail()).toBe(true);

    expect(requestedUrl()).not.toContain("around=");
    expect(requestedUrl()).not.toContain("after=");
    expect(chat.getMessages().map((m) => m.body)).toEqual(["m8", "m9"]);
    expect(chat.hasNewerHistory()).toBe(false);
  });

  // Sending from a jump takes the reader back to the present, so the send and
  // the tail page race. Either order has to end with the message on screen once.
  it("keeps a send from history that was confirmed before the tail page landed", async () => {
    const { chat, sent } = setup();
    chat.setMessages(history(2), true, true);
    chat.sendMessage("from history");
    const { nonce } = sent.at(-1) as { nonce: string };

    chat.handleServerMessage({
      type: "message-broadcast",
      nonce,
      message: serverMessage({
        id: "00000000-0000-4000-8000-0000000000ff",
        body: "from history",
        createdAt: new Date(20_000).toISOString(),
      }),
    } as never);
    // A page read just before the insert committed: it stops short of the send.
    mockPage({ messages: history(2, 8), hasMore: true, hasNewer: false });
    await chat.resetToTail();

    expect(chat.getMessages().map((m) => m.body)).toEqual([
      "m8",
      "m9",
      "from history",
    ]);
  });

  it("drops a confirmed send from history that is older than the tail page", async () => {
    const { chat, sent } = setup();
    chat.setMessages(history(2), true, true);
    chat.sendMessage("from history");
    const { nonce } = sent.at(-1) as { nonce: string };

    chat.handleServerMessage({
      type: "message-broadcast",
      nonce,
      message: serverMessage({
        id: "00000000-0000-4000-8000-0000000000ff",
        body: "from history",
        createdAt: new Date(20_000).toISOString(),
      }),
    } as never);
    // The present has moved on: the tail page starts after the send, so the
    // send is outside it and must not ride along above it.
    mockPage({ messages: history(2, 30), hasMore: true, hasNewer: false });
    await chat.resetToTail();

    expect(chat.getMessages().map((m) => m.body)).toEqual(["m30", "m31"]);
  });

  it("keeps a confirmed send from history that the tail page's span covers but missed", async () => {
    const { chat, sent } = setup();
    chat.setMessages(history(2), true, true);
    chat.sendMessage("from history");
    const { nonce } = sent.at(-1) as { nonce: string };

    chat.handleServerMessage({
      type: "message-broadcast",
      nonce,
      message: serverMessage({
        id: "00000000-0000-4000-8000-0000000000ff",
        body: "from history",
        createdAt: new Date(20_000).toISOString(),
      }),
    } as never);
    // Somebody else's message stamped after the send but committed before it:
    // the page holds theirs and not the send, which still belongs between.
    mockPage({
      messages: [...history(1, 8), ...history(1, 30)],
      hasMore: true,
      hasNewer: false,
    });
    await chat.resetToTail();

    expect(chat.getMessages().map((m) => m.body)).toEqual([
      "m8",
      "from history",
      "m30",
    ]);
  });

  it("shows a send from history once when the tail page already holds it", async () => {
    const { chat, sent } = setup();
    chat.setMessages(history(2), true, true);
    chat.sendMessage("from history");
    const { nonce } = sent.at(-1) as { nonce: string };

    const stored = serverMessage({
      id: "00000000-0000-4000-8000-0000000000ff",
      body: "from history",
      createdAt: new Date(20_000).toISOString(),
    });
    mockPage({
      messages: [...history(2, 8), stored],
      hasMore: true,
      hasNewer: false,
    });
    await chat.resetToTail();
    chat.handleServerMessage({
      type: "message-broadcast",
      nonce,
      message: stored,
    } as never);

    expect(chat.getMessages().map((m) => m.body)).toEqual([
      "m8",
      "m9",
      "from history",
    ]);
  });

  it("keeps a confirmed send when its broadcast arrives twice", () => {
    const { chat, sent } = setup();
    chat.setMessages(history(2));
    chat.sendMessage("said once");
    const { nonce } = sent.at(-1) as { nonce: string };
    const broadcast = {
      type: "message-broadcast",
      nonce,
      message: serverMessage({
        id: "00000000-0000-4000-8000-0000000000ff",
        body: "said once",
        createdAt: new Date(20_000).toISOString(),
      }),
    } as never;

    chat.handleServerMessage(broadcast);
    chat.handleServerMessage(broadcast);

    expect(chat.getMessages().map((m) => m.body)).toEqual([
      "m0",
      "m1",
      "said once",
    ]);
  });

  it("drops a page forward that lands after the window went back to the present", async () => {
    const { chat } = setup();
    chat.setMessages(history(2), true, true);

    let answerForward!: (page: HistoryPage) => void;
    vi.mocked(api.apiFetch).mockReturnValueOnce(
      new Promise((resolve) => {
        answerForward = resolve;
      }),
    );
    const forward = chat.loadNewer();
    mockPage({ messages: history(2, 8), hasMore: true, hasNewer: false });
    await chat.resetToTail();
    answerForward({ messages: history(2, 2), hasMore: true, hasNewer: true });

    expect(await forward).toBe(0);
    expect(chat.getMessages().map((m) => m.body)).toEqual(["m8", "m9"]);
    expect(chat.hasNewerHistory()).toBe(false);
  });

  it("moves the forward cursor off a message that was deleted", async () => {
    const { chat } = setup();
    const loaded = history(2);
    chat.setMessages(loaded, true, true);

    chat.handleServerMessage({
      type: "message-delete",
      channelId: CHANNEL,
      messageId: loaded[1]!.id,
    } as never);

    mockPage({ messages: history(1, 2), hasNewer: false });
    await chat.loadNewer();

    expect(requestedUrl()).toContain(`after=${loaded[0]!.id}`);
  });
});

describe("channel switching", () => {
  it("clears messages and presence when joining a different channel", () => {
    const { chat } = setup();
    chat.setMessages([serverMessage()]);
    chat.joinChannel("c0000000-0000-4000-8000-0000000000ff");
    expect(chat.getMessages()).toHaveLength(0);
  });

  it("is a no-op when re-joining the channel already open", () => {
    const { chat, sent } = setup();
    chat.setMessages([serverMessage()]);
    const before = sent.length;
    chat.joinChannel(CHANNEL);
    expect(sent.length).toBe(before);
    expect(chat.getMessages()).toHaveLength(1);
  });

  it("resubscribes without wiping what is on screen", () => {
    const { chat, sent } = setup();
    chat.setMessages([serverMessage()]);
    chat.resubscribe();
    expect(chat.getMessages()).toHaveLength(1);
    expect((sent.at(-1) as { type: string }).type).toBe("join-channel");
  });
});

describe("a window shown from memory", () => {
  const row = (n: number, body = `m${n}`) =>
    serverMessage({
      id: `00000000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`,
      body,
      createdAt: new Date(n * 1000).toISOString(),
    });
  const bodies = (chat: ReturnType<typeof createChatController>) =>
    chat.getMessages().map((message) => message.body);

  it("becomes exactly the page that is read: deleted, edited and new rows are right", () => {
    const { chat } = setup();
    chat.showRemembered([row(1), row(2), row(3)], true);
    expect(bodies(chat)).toEqual(["m1", "m2", "m3"]);
    chat.setMessages([row(3, "m3 edited"), row(4)], true);
    expect(bodies(chat)).toEqual(["m3 edited", "m4"]);
    expect(chat.showsRemembered()).toBe(false);
  });

  it("keeps a message sent, and one that arrived live, before the page lands", () => {
    const { chat } = setup();
    chat.showRemembered([row(1), row(2)], false);
    chat.handleServerMessage({
      type: "message-broadcast",
      message: row(5, "live"),
    } as Parameters<typeof chat.handleServerMessage>[0]);
    chat.sendMessage("mine");
    chat.setMessages([row(1), row(2), row(4)], false);
    expect(bodies(chat)).toEqual(["m1", "m2", "m4", "live", "mine"]);
  });

  it("does not read older history until the page has landed", async () => {
    const { chat } = setup();
    chat.showRemembered([row(1)], true);
    expect(chat.hasMoreHistory()).toBe(true);
    expect(await chat.loadOlder()).toBe(0);
    expect(api.apiFetch).not.toHaveBeenCalled();
  });

  it("a refused read takes it off the screen and leaves only what is being sent", () => {
    const { chat } = setup();
    chat.showRemembered([row(1), row(2)], true);
    chat.sendMessage("mine");
    chat.forgetRemembered();
    expect(bodies(chat)).toEqual(["mine"]);
    expect(chat.hasMoreHistory()).toBe(false);
  });

  it("is not carried into the next channel", () => {
    const { chat } = setup();
    chat.showRemembered([row(1)], true);
    chat.joinChannel("c0000000-0000-4000-8000-000000000002");
    expect(chat.getMessages()).toEqual([]);
    expect(chat.showsRemembered()).toBe(false);
  });
});

describe("applyProfileUpdate", () => {
  const OTHER = "00000000-0000-4000-8000-000000000002";

  it("repaints every message that author already has on screen", () => {
    // The author's name and picture are denormalised onto each row when it is
    // read — one query for a transcript instead of one per distinct author —
    // so a profile change is invisible to loaded history until this rewrites it.
    const { chat } = setup();
    chat.setMessages([
      serverMessage({ id: "a", authorId: OTHER, authorName: "Old" }),
      serverMessage({ id: "b", authorId: OTHER, authorName: "Old" }),
      serverMessage({ id: "c", authorId: ME.id, authorName: "Me" }),
    ]);

    chat.applyProfileUpdate({
      userId: OTHER,
      displayName: "New",
      avatarUrl: "/api/avatars/x?v=1",
    });

    const messages = chat.getMessages();
    expect(messages.map((one) => one.authorName)).toEqual(["New", "New", "Me"]);
    expect(messages[0]!.authorAvatarUrl).toBe("/api/avatars/x?v=1");
    // Somebody else's rows are untouched, including their null avatar.
    expect(messages[2]!.authorAvatarUrl).toBeNull();
  });

  it("leaves a webhook's name and picture alone", () => {
    // A webhook's author row *is* the webhook, and the name shown is the
    // webhook's — overwriting it would rename a bot to whoever last edited
    // their own profile.
    const { chat } = setup();
    chat.setMessages([
      serverMessage({
        id: "a",
        authorId: OTHER,
        authorName: "deploy-bot",
        isWebhook: true,
      }),
    ]);

    chat.applyProfileUpdate({
      userId: OTHER,
      displayName: "New",
      avatarUrl: null,
    });

    expect(chat.getMessages()[0]!.authorName).toBe("deploy-bot");
  });

  it("does nothing for somebody with nothing on screen", () => {
    const { chat } = setup();
    chat.setMessages([serverMessage({ id: "a" })]);
    chat.applyProfileUpdate({
      userId: "00000000-0000-4000-8000-0000000000ff",
      displayName: "Nobody",
      avatarUrl: null,
    });
    expect(chat.getMessages()[0]!.authorName).toBe("Me");
  });
});

describe("open-channel sounds", () => {
  const OTHER = "00000000-0000-4000-8000-000000000002";

  describe("banner while the window is away (notify_open_channel)", () => {
    const incoming = (id: string, body = "hey") =>
      ({
        type: "message-broadcast",
        message: serverMessage({ id, authorId: OTHER, body }),
      }) as never;

    it("hands the message to the banner path, and then does not play the old sound too", () => {
      notifyOpenChannelWhileAway.mockReturnValue(true);
      const { chat } = setup();
      chat.handleServerMessage(incoming("00000000-0000-4000-8000-0000000000a1", "hey @me"));

      expect(notifyOpenChannelWhileAway).toHaveBeenCalledWith(
        CHANNEL,
        true,
        expect.objectContaining({ authorId: OTHER }),
      );
      expect(notifyOpenChannelMessage).not.toHaveBeenCalled();
      expect(chat.getMessages()).toHaveLength(1);
    });

    it("falls back to the old sound when the banner path does not take it", () => {
      const { chat } = setup();
      chat.handleServerMessage(incoming("00000000-0000-4000-8000-0000000000a2"));
      expect(notifyOpenChannelWhileAway).toHaveBeenCalledTimes(1);
      expect(notifyOpenChannelMessage).toHaveBeenCalledWith(CHANNEL, false);
    });

    it("never asks for your own message", () => {
      const { chat } = setup();
      chat.handleServerMessage({
        type: "message-broadcast",
        message: serverMessage({ id: "00000000-0000-4000-8000-0000000000a3", body: "mine" }),
      } as never);
      expect(notifyOpenChannelWhileAway).not.toHaveBeenCalled();
    });

    it("never asks for the thread panel's controller", () => {
      const { transport } = createTransport();
      const thread = createChatController(transport, THREAD_CHANNEL_FRAMES);
      thread.setCurrentUser(ME);
      thread.joinChannel(CHANNEL);
      thread.handleServerMessage(incoming("00000000-0000-4000-8000-0000000000a4"));
      expect(notifyOpenChannelWhileAway).not.toHaveBeenCalled();
    });
  });

  it("does not ping when you send a message, even a self-mention", () => {
    const { chat } = setup();
    chat.sendMessage("hello");
    expect(notifyOpenChannelMessage).not.toHaveBeenCalled();
    chat.sendMessage("ping @me");
    expect(notifyOpenChannelMessage).not.toHaveBeenCalled();
  });

  it("plays once for an incoming message, not again on the echo of your own send", () => {
    const { chat } = setup();
    chat.sendMessage("hello");
    const nonce = chat.getMessages()[0]!.nonce!;
    notifyOpenChannelMessage.mockClear();

    chat.handleServerMessage({
      type: "message-broadcast",
      message: serverMessage({ body: "hello" }),
      nonce,
    } as never);
    expect(notifyOpenChannelMessage).not.toHaveBeenCalled();

    chat.handleServerMessage({
      type: "message-broadcast",
      message: serverMessage({
        id: "00000000-0000-4000-8000-00000000000b",
        authorId: OTHER,
        body: "hey",
      }),
    } as never);
    expect(notifyOpenChannelMessage).toHaveBeenCalledWith(CHANNEL, false);
  });

  it("plays the mention cue when someone else tags you in the open channel", () => {
    const { chat } = setup();
    chat.handleServerMessage({
      type: "message-broadcast",
      message: serverMessage({
        authorId: OTHER,
        body: "hey @me",
      }),
    } as never);
    expect(notifyOpenChannelMessage).toHaveBeenCalledWith(CHANNEL, true);
  });

  it("plays the mention cue when someone else fires @everyone or @here", () => {
    const { chat } = setup();
    chat.handleServerMessage({
      type: "message-broadcast",
      message: serverMessage({
        id: "00000000-0000-4000-8000-00000000000c",
        authorId: OTHER,
        body: "hey @everyone",
        mentionEveryone: true,
      }),
    } as never);
    expect(notifyOpenChannelMessage).toHaveBeenCalledWith(CHANNEL, true);

    notifyOpenChannelMessage.mockClear();
    chat.handleServerMessage({
      type: "message-broadcast",
      message: serverMessage({
        id: "00000000-0000-4000-8000-00000000000d",
        authorId: OTHER,
        body: "hey @here",
        mentionHere: true,
      }),
    } as never);
    expect(notifyOpenChannelMessage).toHaveBeenCalledWith(CHANNEL, true);
  });

  it("stays silent for a typed @everyone that was not allowed to fire", () => {
    const { chat } = setup();
    chat.handleServerMessage({
      type: "message-broadcast",
      message: serverMessage({
        authorId: OTHER,
        body: "hey @everyone",
        mentionEveryone: false,
      }),
    } as never);
    expect(notifyOpenChannelMessage).toHaveBeenCalledWith(CHANNEL, false);
  });
});

describe("chance and polls", () => {
  it("sends a roll request without inventing a total", () => {
    const { chat, sent } = setup();
    chat.sendChance({ type: "roll", notation: "2d6+3" });
    expect(chat.getMessages()).toHaveLength(0);
    expect(sent.at(-1)).toMatchObject({
      type: "message-create",
      body: "",
      chance: { type: "roll", notation: "2d6+3" },
    });
  });

  it("merges a poll-update count and this viewer's vote", () => {
    const optionA = "a0000000-0000-4000-8000-000000000001";
    const optionB = "b0000000-0000-4000-8000-000000000002";
    const { chat } = setup();
    chat.setMessages([
      serverMessage({
        poll: {
          question: "Who is in?",
          allowMultiselect: false,
          closesAt: new Date(Date.now() + 86_400_000).toISOString(),
          closedAt: null,
          totalVotes: 0,
          canClose: true,
          options: [
            { id: optionA, label: "Yes", votes: 0, voted: false, voters: [] },
            { id: optionB, label: "No", votes: 0, voted: false, voters: [] },
          ],
        },
      }),
    ]);
    chat.handleServerMessage({
      type: "poll-update",
      channelId: CHANNEL,
      messageId: chat.getMessages()[0]!.id,
      voterId: ME.id,
      optionId: optionA,
      added: true,
      poll: {
        question: "Who is in?",
        allowMultiselect: false,
        closesAt: new Date(Date.now() + 86_400_000).toISOString(),
        closedAt: null,
        totalVotes: 1,
        canClose: false,
        options: [
          {
            id: optionA,
            label: "Yes",
            votes: 1,
            voted: false,
            voters: [{ userId: ME.id, displayName: "Me", avatarUrl: null }],
          },
          { id: optionB, label: "No", votes: 0, voted: false, voters: [] },
        ],
      },
    } as never);
    const poll = chat.getMessages()[0]!.poll;
    expect(poll?.options[0]?.votes).toBe(1);
    expect(poll?.options[0]?.voted).toBe(true);
    expect(poll?.options[0]?.voters).toEqual([
      { userId: ME.id, displayName: "Me", avatarUrl: null },
    ]);
    expect(poll?.canClose).toBe(true);
  });

  it("ignores a second tap on the same poll until the server update lands", () => {
    const optionA = "a0000000-0000-4000-8000-000000000001";
    const optionB = "b0000000-0000-4000-8000-000000000002";
    const { chat, sent } = setup();
    chat.setMessages([
      serverMessage({
        poll: {
          question: "Who is in?",
          allowMultiselect: false,
          closesAt: new Date(Date.now() + 86_400_000).toISOString(),
          closedAt: null,
          totalVotes: 0,
          canClose: true,
          options: [
            { id: optionA, label: "Yes", votes: 0, voted: false, voters: [] },
            { id: optionB, label: "No", votes: 0, voted: false, voters: [] },
          ],
        },
      }),
    ]);
    const messageId = chat.getMessages()[0]!.id;
    chat.votePoll(messageId, optionA);
    chat.votePoll(messageId, optionB);
    const votes = sent.filter((frame) => (frame as { type: string }).type === "poll-vote");
    expect(votes).toHaveLength(1);
    expect(chat.getMessages()[0]!.poll?.options[0]?.votes).toBe(1);
    expect(chat.getMessages()[0]!.poll?.options[1]?.votes).toBe(0);
    expect(chat.getMessages()[0]!.poll?.options[0]?.voters).toEqual([
      { userId: ME.id, displayName: "Me", avatarUrl: null },
    ]);
  });
});

/**
 * The receiver half of `presenceDeltaSchema`.
 *
 * The server may now describe a channel's viewers incrementally, and the whole
 * safety of that rests on this controller refusing to patch when it cannot
 * prove it is still right. These tests are therefore about the REFUSALS as
 * much as the happy path: a controller that applied every delta it was handed
 * would pass a "deltas work" test and still drift out of sync in production.
 */
describe("presence deltas", () => {
  const A = {
    id: "a0000000-0000-4000-8000-00000000000a",
    name: "Ana",
    avatarUrl: null,
  };
  const B = {
    id: "b0000000-0000-4000-8000-00000000000b",
    name: "Bia",
    avatarUrl: null,
  };
  const C = {
    id: "c0000000-0000-4000-8000-00000000000c",
    name: "Caio",
    avatarUrl: null,
  };

  type Chat = ReturnType<typeof createChatController>;

  function baseline(chat: Chat, seq = 1) {
    chat.handleServerMessage({
      type: "presence-update",
      channelId: CHANNEL,
      users: [A, B],
      seq,
    } as never);
  }

  function ids(chat: Chat) {
    return chat
      .getPresence()
      .map((u) => u.id)
      .sort();
  }

  it("applies an arrival and a departure without a whole list", () => {
    const { chat } = setup();
    baseline(chat);

    chat.handleServerMessage({
      type: "presence-delta",
      channelId: CHANNEL,
      seq: 2,
      size: 3,
      joined: [C],
    } as never);
    expect(ids(chat)).toEqual([A.id, B.id, C.id].sort());

    chat.handleServerMessage({
      type: "presence-delta",
      channelId: CHANNEL,
      seq: 3,
      size: 2,
      left: [A.id],
    } as never);
    expect(ids(chat)).toEqual([B.id, C.id].sort());
  });

  it("refuses a delta that is not the next one, rather than guessing", () => {
    const { chat } = setup();
    baseline(chat);

    // seq 3 arrives with 2 never applied: a gap. Applying it would silently
    // omit whatever seq 2 said, which is the exact failure the rule exists to
    // prevent — a viewer invisible until the next whole list.
    chat.handleServerMessage({
      type: "presence-delta",
      channelId: CHANNEL,
      seq: 3,
      size: 3,
      joined: [C],
    } as never);
    expect(chat.getPresence()).toHaveLength(2);

    // And it stays stopped: the next delta is still a gap against the
    // sequence it actually holds.
    chat.handleServerMessage({
      type: "presence-delta",
      channelId: CHANNEL,
      seq: 4,
      size: 3,
      joined: [C],
    } as never);
    expect(chat.getPresence()).toHaveLength(2);
  });

  it("refuses a delta whose size does not match what applying it produced", () => {
    const { chat } = setup();
    baseline(chat);

    // The sequence is right, so `seq` alone would wave this through. The size
    // is the second, independent check: this client and the server disagree
    // about the channel for a reason the sequence cannot see.
    chat.handleServerMessage({
      type: "presence-delta",
      channelId: CHANNEL,
      seq: 2,
      size: 9,
      joined: [C],
    } as never);
    expect(chat.getPresence()).toHaveLength(2);
  });

  it("a whole list repairs a client that stopped patching", () => {
    const { chat } = setup();
    baseline(chat);
    chat.handleServerMessage({
      type: "presence-delta",
      channelId: CHANNEL,
      seq: 5,
      size: 3,
      joined: [C],
    } as never);
    expect(chat.getPresence()).toHaveLength(2);

    // The server's periodic keyframe. Authoritative whatever went wrong, and
    // it re-anchors the sequence so patching resumes.
    chat.handleServerMessage({
      type: "presence-update",
      channelId: CHANNEL,
      users: [A, B, C],
      seq: 6,
    } as never);
    expect(chat.getPresence()).toHaveLength(3);

    chat.handleServerMessage({
      type: "presence-delta",
      channelId: CHANNEL,
      seq: 7,
      size: 2,
      left: [C.id],
    } as never);
    expect(ids(chat)).toEqual([A.id, B.id].sort());
  });

  it("ignores a delta for a channel it is not showing", () => {
    const { chat } = setup();
    baseline(chat);
    chat.handleServerMessage({
      type: "presence-delta",
      channelId: "d0000000-0000-4000-8000-0000000000dd",
      seq: 2,
      size: 0,
      left: [A.id, B.id],
    } as never);
    expect(chat.getPresence()).toHaveLength(2);
  });

  it("forgets the sequence on a channel switch", () => {
    const { chat } = setup();
    baseline(chat, 40);
    const other = "e0000000-0000-4000-8000-0000000000ee";
    chat.joinChannel(other);

    // The new channel restarts at 1. A controller that kept 40 would read this
    // as a gap and show an empty channel until the next keyframe, which is a
    // regression a "deltas work" test would never catch.
    chat.handleServerMessage({
      type: "presence-update",
      channelId: other,
      users: [],
      seq: 0,
    } as never);
    chat.handleServerMessage({
      type: "presence-delta",
      channelId: other,
      seq: 1,
      size: 1,
      joined: [C],
    } as never);
    expect(ids(chat)).toEqual([C.id]);
  });

  it("still reads a whole list from a server that sends no sequence at all", () => {
    const { chat } = setup();
    // A server mid-rollout, or one that predates deltas entirely: `seq` absent
    // reads as 0 and the list is applied exactly as it always was.
    chat.handleServerMessage({
      type: "presence-update",
      channelId: CHANNEL,
      users: [A, B, C],
    } as never);
    expect(chat.getPresence()).toHaveLength(3);
  });
});

describe("offline outbox", () => {
  const store = new Map<string, string>();

  beforeEach(() => {
    store.clear();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stored(): Array<{ nonce: string; body: string }> {
    const raw = store.get(`pqp:outbox:${ME.id}`);
    return raw ? (JSON.parse(raw) as Array<{ nonce: string; body: string }>) : [];
  }

  it("holds an offline send in storage, marked queued, and does not put it on the wire", () => {
    const { chat, sent, transport } = setup();
    transport.connected = false;
    const before = sent.length;

    chat.sendMessage("typed on the train");

    const [bubble] = chat.getMessages();
    expect(bubble?.pending).toBe(true);
    expect(bubble?.queued).toBe(true);
    expect(sent.length).toBe(before);
    expect(stored().map((entry) => entry.body)).toEqual(["typed on the train"]);
    // No failure clock while offline: it would only invite a duplicate retry.
    vi.advanceTimersByTime(11_000);
    expect(chat.getMessages()[0]!.failed).toBeFalsy();
  });

  it("sends the outbox once the socket is ready and forgets it on the broadcast", () => {
    const { chat, sent, transport } = setup();
    transport.connected = false;
    chat.sendMessage("later");
    const nonce = chat.getMessages()[0]!.nonce!;

    transport.connected = true;
    chat.resubscribe();

    const outgoing = sent.at(-1) as { type: string; nonce?: string; body?: string };
    expect(outgoing.type).toBe("message-create");
    expect(outgoing.nonce).toBe(nonce);
    expect(chat.getMessages()[0]!.queued).toBe(false);

    chat.handleServerMessage({
      type: "message-broadcast",
      message: serverMessage({ body: "later" }),
      nonce,
    } as never);
    expect(stored()).toEqual([]);
    expect(chat.getMessages()[0]!.pending).toBeFalsy();
  });

  it("restores a saved send after a reload, as a queued bubble, and replays it", () => {
    const { chat, transport } = setup();
    transport.connected = false;
    chat.sendMessage("before the reload");
    const nonce = chat.getMessages()[0]!.nonce!;

    // A fresh controller on the same account, the way a reload makes one.
    const next = createTransport();
    next.state.connected = false;
    const reloaded = createChatController(next.transport);
    reloaded.setCurrentUser(ME);
    reloaded.joinChannel(CHANNEL);
    reloaded.setMessages([serverMessage({ id: "stored-1", authorId: "someone" })]);

    const bubbles = reloaded.getMessages();
    expect(bubbles.map((message) => message.body)).toEqual(["hello", "before the reload"]);
    expect(bubbles[1]!.nonce).toBe(nonce);
    expect(bubbles[1]!.queued).toBe(true);

    next.state.connected = true;
    reloaded.flushOutbox();
    const outgoing = next.sent.at(-1) as { type: string; nonce?: string };
    expect(outgoing.type).toBe("message-create");
    expect(outgoing.nonce).toBe(nonce);
  });

  it("forgets a send the server answered in another channel", () => {
    const { chat, transport } = setup();
    transport.connected = false;
    chat.sendMessage("elsewhere");
    const nonce = chat.getMessages()[0]!.nonce!;
    chat.joinChannel("c0000000-0000-4000-8000-000000000002");

    chat.handleServerMessage({
      type: "message-broadcast",
      message: serverMessage({ body: "elsewhere" }),
      nonce,
    } as never);

    expect(stored()).toEqual([]);
  });

  it("forgets a send that was rejected, timed out, or discarded", () => {
    const { chat } = setup();
    chat.sendMessage("one");
    chat.sendMessage("two");
    chat.sendMessage("three");
    const [one, two, three] = chat.getMessages().map((message) => message.nonce!);
    expect(stored()).toHaveLength(3);

    chat.handleServerMessage({
      type: "message-rejected",
      channelId: CHANNEL,
      nonce: one,
      reason: "cannot-send",
    } as never);
    chat.discardMessage(two!);
    vi.advanceTimersByTime(11_000);
    expect(chat.getMessages().find((m) => m.nonce === three)?.failed).toBe(true);

    expect(stored()).toEqual([]);
  });

  it("does not keep a send that carries attachments", () => {
    const { chat, transport } = setup();
    transport.connected = false;
    chat.sendMessage("with a file", null, [
      {
        attachmentId: "a1",
        filename: "x.png",
        contentType: "image/png",
        byteSize: 10,
        width: 1,
        height: 1,
        previewUrl: "blob:x",
      },
    ]);
    expect(stored()).toEqual([]);
    expect(chat.getMessages()[0]!.queued).toBeFalsy();
  });
});

describe("offline outbox, review follow-ups", () => {
  const store = new Map<string, string>();

  beforeEach(() => {
    store.clear();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("replays a send that was in flight when the socket dropped", () => {
    const { chat, sent, transport } = setup();
    chat.sendMessage("in flight");
    const nonce = chat.getMessages()[0]!.nonce!;
    const before = sent.length;

    // The socket dropped and came back before the failure clock ran out.
    transport.connected = false;
    vi.advanceTimersByTime(3_000);
    transport.connected = true;
    chat.resubscribe();

    const replayed = sent
      .slice(before)
      .filter((frame) => (frame as { type: string }).type === "message-create");
    expect(replayed).toHaveLength(1);
    expect((replayed[0] as { nonce: string }).nonce).toBe(nonce);
    // The clock restarted with the replay: not failed at the old deadline,
    // failed at the new one when nothing answers.
    vi.advanceTimersByTime(8_000);
    expect(chat.getMessages()[0]!.failed).toBeFalsy();
    vi.advanceTimersByTime(3_000);
    expect(chat.getMessages()[0]!.failed).toBe(true);
    expect(chat.getOutbox()).toHaveLength(0);
  });

  it("keeps its bookkeeping no larger than the outbox", () => {
    const { chat, transport } = setup();
    transport.connected = false;
    for (let i = 0; i < 260; i += 1) {
      chat.sendMessage(`m${i}`);
    }
    expect(chat.getOutbox()).toHaveLength(200);
    expect(chat.getOwnedNonceCount()).toBe(200);
    transport.connected = true;
    chat.flushOutbox();
    vi.advanceTimersByTime(60_000);
    // Everything timed out: rows, owners and generations all gone.
    expect(chat.getOutbox()).toHaveLength(0);
    expect(chat.getOwnedNonceCount()).toBe(0);
    expect(chat.getTrackedSendCount()).toBe(0);
  });

  it("does not replay a send the current socket already carries", () => {
    const { chat, sent } = setup();
    chat.sendMessage("once");
    const before = sent.length;
    chat.flushOutbox();
    expect(sent.length).toBe(before);
  });

  it("drops the outbox from memory on sign-out and never flushes without an account", () => {
    const { chat, sent, transport } = setup();
    transport.connected = false;
    chat.sendMessage("private");
    expect(chat.getOutbox()).toHaveLength(1);

    chat.setCurrentUser(null);
    transport.connected = true;
    const before = sent.length;
    chat.flushOutbox();
    chat.resubscribe();

    expect(chat.getOutbox()).toHaveLength(0);
    expect(
      sent.slice(before).filter((f) => (f as { type: string }).type === "message-create"),
    ).toHaveLength(0);
    // Storage still has it for that person's next sign-in.
    expect(store.get(`pqp:outbox:${ME.id}`)).toContain("private");
  });

  it("caps what it holds in memory and fails the oldest bubble", () => {
    const { chat, transport } = setup();
    transport.connected = false;
    for (let i = 0; i < 201; i += 1) {
      chat.sendMessage(`m${i}`);
    }
    expect(chat.getOutbox()).toHaveLength(200);
    expect(chat.getOutbox()[0]!.body).toBe("m1");
    const first = chat.getMessages().find((m) => m.body === "m0")!;
    expect(first.failed).toBe(true);
    expect(first.queued).toBeFalsy();
  });

  it("paces a large replay instead of sending it in one burst", () => {
    const { chat, sent, transport } = setup();
    transport.connected = false;
    for (let i = 0; i < 50; i += 1) {
      chat.sendMessage(`m${i}`);
    }
    const before = sent.length;
    const creates = () =>
      sent.slice(before).filter((f) => (f as { type: string }).type === "message-create")
        .length;

    transport.connected = true;
    chat.flushOutbox();
    expect(creates()).toBe(30);
    vi.advanceTimersByTime(500);
    expect(creates()).toBe(38);
    vi.advanceTimersByTime(1_500);
    expect(creates()).toBe(50);
  });
});

describe("sends queued behind an upload", () => {
  const store = new Map<string, string>();
  const OTHER = "c0000000-0000-4000-8000-000000000002";

  beforeEach(() => {
    store.clear();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function upload(pending: Promise<{ attachmentId: string; width: null; height: null }>, abort?: () => void) {
    return {
      attachmentId: "local-1",
      filename: "mapa.png",
      contentType: "image/png",
      byteSize: 10,
      width: null,
      height: null,
      previewUrl: "blob:local",
      pending,
      abort,
    };
  }

  function creates(sent: unknown[]) {
    return sent
      .filter((frame) => (frame as { type: string }).type === "message-create")
      .map((frame) => (frame as { body: string }).body);
  }

  it("keeps a queued text in the outbox and on screen over a channel switch", async () => {
    const { chat, sent } = setup();
    let land!: (value: { attachmentId: string; width: null; height: null }) => void;
    chat.sendMessage("foto", null, [upload(new Promise((resolve) => (land = resolve)))]);
    chat.sendMessage("olha isso");
    const raw = store.get(`pqp:outbox:${ME.id}`) ?? "[]";
    expect((JSON.parse(raw) as { body: string }[]).map((entry) => entry.body)).toEqual(["olha isso"]);

    chat.joinChannel(OTHER);
    chat.joinChannel(CHANNEL);
    chat.setMessages([]);
    expect(chat.getMessages().map((message) => message.body)).toEqual(["foto", "olha isso"]);

    land({ attachmentId: "11111111-1111-4111-8111-111111111111", width: null, height: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(creates(sent)).toEqual(["foto", "olha isso"]);
  });

  it("spaces two queued sends by the slow-mode gap", async () => {
    const { chat, sent } = setup();
    chat.setSlowMode({ seconds: 5, bypass: false });
    let land!: (value: { attachmentId: string; width: null; height: null }) => void;
    chat.sendMessage("foto", null, [upload(new Promise((resolve) => (land = resolve)))]);
    await vi.advanceTimersByTimeAsync(5_000);
    chat.sendMessage("legenda");
    land({ attachmentId: "11111111-1111-4111-8111-111111111111", width: null, height: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(creates(sent)).toEqual(["foto"]);
    // The server window plus a margin, so timer jitter is not refused.
    await vi.advanceTimersByTimeAsync(5_000);
    expect(creates(sent)).toEqual(["foto"]);
    await vi.advanceTimersByTimeAsync(500);
    expect(creates(sent)).toEqual(["foto", "legenda"]);
  });

  it("cancels the upload when the uploading bubble is discarded, and sends nothing", async () => {
    const { chat, sent } = setup();
    let refuse!: (error: Error) => void;
    const abort = vi.fn(() => refuse(new Error("aborted")));
    chat.sendMessage("foto", null, [upload(new Promise((_, reject) => (refuse = reject)), abort)]);
    const nonce = chat.getMessages()[0]!.nonce!;
    chat.discardMessage(nonce);
    await vi.advanceTimersByTimeAsync(0);
    expect(abort).toHaveBeenCalledTimes(1);
    expect(chat.getMessages()).toEqual([]);
    expect(creates(sent)).toEqual([]);
  });

  it("aborts a stalled upload at the deadline", async () => {
    const { chat } = setup();
    const abort = vi.fn();
    chat.sendMessage("foto", null, [upload(new Promise(() => {}), abort)]);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(abort).toHaveBeenCalledTimes(1);
    expect(chat.getMessages()[0]?.uploadFailed).toBe(true);
  });

  it("sends nothing queued after dispose or under another account", async () => {
    const first = setup();
    let land!: (value: { attachmentId: string; width: null; height: null }) => void;
    first.chat.sendMessage("foto", null, [upload(new Promise((resolve) => (land = resolve)))]);
    first.chat.sendMessage("depois");
    first.chat.dispose();
    land({ attachmentId: "11111111-1111-4111-8111-111111111111", width: null, height: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(creates(first.sent)).toEqual([]);

    const second = setup();
    let land2!: (value: { attachmentId: string; width: null; height: null }) => void;
    second.chat.sendMessage("foto", null, [upload(new Promise((resolve) => (land2 = resolve)))]);
    second.chat.setCurrentUser(null);
    land2({ attachmentId: "11111111-1111-4111-8111-111111111111", width: null, height: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(creates(second.sent)).toEqual([]);
  });
});

describe("queued sends, review follow-ups", () => {
  const OTHER = "c0000000-0000-4000-8000-000000000002";

  function upload(pending: Promise<{ attachmentId: string; width: null; height: null }>, abort?: () => void) {
    return {
      attachmentId: "local-1",
      filename: "mapa.png",
      contentType: "image/png",
      byteSize: 10,
      width: null,
      height: null,
      previewUrl: "blob:local",
      pending,
      abort,
    };
  }

  function creates(sent: unknown[]) {
    return sent
      .filter((frame) => (frame as { type: string }).type === "message-create")
      .map((frame) => (frame as { body: string }).body);
  }

  it("stops the uploads of a queued send on dispose", () => {
    const { chat } = setup();
    const abort = vi.fn();
    chat.sendMessage("foto", null, [upload(new Promise(() => {}), abort)]);
    chat.dispose();
    expect(abort).toHaveBeenCalledTimes(1);
  });

  it("keeps the slow-mode gap of the channel a queued send came from after a switch", async () => {
    const { chat, sent } = setup();
    chat.setSlowMode({ seconds: 5, bypass: false });
    let land!: (value: { attachmentId: string; width: null; height: null }) => void;
    chat.sendMessage("foto", null, [upload(new Promise((resolve) => (land = resolve)))]);
    await vi.advanceTimersByTimeAsync(5_000);
    chat.sendMessage("legenda");
    chat.joinChannel(OTHER);
    chat.setSlowMode({ seconds: 0, bypass: false });
    land({ attachmentId: "11111111-1111-4111-8111-111111111111", width: null, height: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(creates(sent)).toEqual(["foto"]);
    // The server window plus a margin, so timer jitter is not refused.
    await vi.advanceTimersByTimeAsync(5_000);
    expect(creates(sent)).toEqual(["foto"]);
    await vi.advanceTimersByTimeAsync(500);
    expect(creates(sent)).toEqual(["foto", "legenda"]);
  });
});

describe("upload sends answered after a channel switch", () => {
  const OTHER = "c0000000-0000-4000-8000-000000000002";
  const REAL_ID = "11111111-1111-4111-8111-111111111111";
  type Done = { attachmentId: string; width: null; height: null };

  function upload(pending: Promise<Done>, byteSize = 10, abort?: () => void) {
    return {
      attachmentId: "local-1",
      filename: "mapa.png",
      contentType: "image/png",
      byteSize,
      width: null,
      height: null,
      previewUrl: "blob:local",
      pending,
      abort,
    };
  }

  function lastCreate(sent: unknown[]) {
    return sent
      .filter((frame) => (frame as { type: string }).type === "message-create")
      .at(-1) as { nonce: string; body: string; channelId: string };
  }

  function storedRow(id: string): Message {
    return serverMessage({
      id,
      channelId: CHANNEL,
      body: "o mapa",
      createdAt: "2026-11-18T12:00:00.000Z",
      attachments: [
        {
          id: REAL_ID,
          filename: "mapa.png",
          contentType: "image/png",
          byteSize: 10,
          width: null,
          height: null,
          url: "https://files.example/mapa.png",
        },
      ],
    });
  }

  async function sendAndLeave() {
    const ctx = setup();
    let land!: (value: Done) => void;
    ctx.chat.sendMessage("o mapa", null, [upload(new Promise((resolve) => (land = resolve)))]);
    ctx.chat.joinChannel(OTHER);
    land({ attachmentId: REAL_ID, width: null, height: null });
    await vi.advanceTimersByTimeAsync(0);
    const frame = lastCreate(ctx.sent);
    expect(frame.channelId).toBe(CHANNEL);
    return { ...ctx, nonce: frame.nonce };
  }

  it("shows a refusal that landed in another channel as a failed bubble on the way back", async () => {
    const { chat, nonce } = await sendAndLeave();
    chat.handleServerMessage({
      type: "message-rejected",
      channelId: CHANNEL,
      nonce,
      reason: "automod",
      automodMessage: "Sem links aqui.",
    });
    expect(chat.getMessages()).toHaveLength(0);

    chat.joinChannel(CHANNEL);
    chat.setMessages([], false, false);
    const [message] = chat.getMessages();
    expect(message?.body).toBe("o mapa");
    expect(message?.failed).toBe(true);
    expect(message?.pending).toBe(false);
    expect(message?.rejectReason).toBe("automod");
    expect(message?.automodMessage).toBe("Sem links aqui.");
    expect(message?.attachments?.[0]?.id).toBe(REAL_ID);
  });

  it("fails a text queued behind the upload when it is refused while away", async () => {
    const { chat, sent } = setup();
    let land!: (value: Done) => void;
    chat.sendMessage("foto", null, [upload(new Promise((resolve) => (land = resolve)))]);
    chat.sendMessage("legenda");
    chat.joinChannel(OTHER);
    land({ attachmentId: REAL_ID, width: null, height: null });
    await vi.advanceTimersByTimeAsync(0);
    const caption = lastCreate(sent);
    expect(caption.body).toBe("legenda");
    chat.handleServerMessage({
      type: "message-rejected",
      channelId: CHANNEL,
      nonce: caption.nonce,
      reason: "slow-mode",
      retryAfterMs: 4_000,
    });

    chat.joinChannel(CHANNEL);
    chat.setMessages([], false, false);
    const refused = chat.getMessages().find((message) => message.body === "legenda");
    expect(refused?.failed).toBe(true);
    expect(refused?.rejectReason).toBe("slow-mode");
    expect(messageRetryReady(refused!)).toBe(false);
    await vi.advanceTimersByTimeAsync(4_000);
    const unlocked = chat.getMessages().find((message) => message.body === "legenda");
    expect(messageRetryReady(unlocked!)).toBe(true);
  });

  it("drops the held bubble when its broadcast lands in another channel", async () => {
    const { chat, nonce } = await sendAndLeave();
    chat.handleServerMessage({
      type: "message-broadcast",
      nonce,
      message: storedRow("m-stored"),
    });
    chat.joinChannel(CHANNEL);
    chat.setMessages([storedRow("m-stored")], false, false);
    expect(chat.getMessages().map((message) => message.id)).toEqual(["m-stored"]);
  });

  it("shows one row when the page holds the stored message and no broadcast came", async () => {
    const { chat } = await sendAndLeave();
    chat.joinChannel(CHANNEL);
    chat.setMessages([storedRow("m-stored")], false, false);
    expect(chat.getMessages().map((message) => message.id)).toEqual(["m-stored"]);
  });

  it("still fails a held send the server never answers", async () => {
    const { chat } = await sendAndLeave();
    chat.joinChannel(CHANNEL);
    chat.setMessages([], false, false);
    expect(chat.getMessages()[0]?.pending).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(chat.getMessages()[0]?.failed).toBe(true);
  });

  it("keeps an unanswered send held over a second switch", async () => {
    const { chat, nonce } = await sendAndLeave();
    chat.joinChannel(CHANNEL);
    chat.setMessages([], false, false);
    chat.joinChannel(OTHER);
    chat.handleServerMessage({
      type: "message-rejected",
      channelId: CHANNEL,
      nonce,
      reason: "cannot-send",
    });
    chat.joinChannel(CHANNEL);
    chat.setMessages([], false, false);
    expect(chat.getMessages()[0]?.rejectReason).toBe("cannot-send");
  });

  it("forgets held sends on dispose and on an account change", async () => {
    const first = await sendAndLeave();
    first.chat.dispose();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(first.chat.getMessages()).toEqual([]);

    const second = await sendAndLeave();
    second.chat.setCurrentUser(null);
    second.chat.setCurrentUser(ME);
    second.chat.joinChannel(CHANNEL);
    second.chat.setMessages([], false, false);
    expect(second.chat.getMessages()).toEqual([]);
  });

  it("waits longer for a large file before failing the send", async () => {
    const { chat } = setup();
    const abort = vi.fn();
    const bytes = 40 * 1024 * 1024;
    const deadline = uploadDeadlineMs(bytes);
    expect(deadline).toBeGreaterThan(20 * 60_000);
    expect(uploadDeadlineMs(10)).toBe(5 * 60_000);
    chat.sendMessage("video", null, [upload(new Promise(() => {}), bytes, abort)]);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(abort).not.toHaveBeenCalled();
    expect(chat.getMessages()[0]?.uploading).toBe(true);
    await vi.advanceTimersByTimeAsync(deadline - 5 * 60_000);
    expect(abort).toHaveBeenCalledTimes(1);
    expect(chat.getMessages()[0]?.uploadFailed).toBe(true);
  });
});
