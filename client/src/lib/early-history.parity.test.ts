import type { Message } from "@pqp/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createChatController } from "@/hooks/use-chat";
import { createHistoryLoadTracker } from "@/lib/history-load-tracker";
import type { RealtimeTransport } from "@/lib/realtime";
import { startGapRead } from "./early-history";

vi.mock("@/lib/api", () => ({ apiFetch: vi.fn() }));
vi.mock("@/lib/notifications", () => ({
  notifyOpenChannelMessage: vi.fn(),
  notifyOpenChannelWhileAway: vi.fn(() => false),
}));

/**
 * The same edit, delete, reaction or new message, at the same moment, against
 * the old order (join and page read together at `ready`) and the new one (page
 * before `ready`, read again behind the join).
 */

const CHANNEL = "c0000000-0000-4000-8000-000000000001";
const READY = 3_000;
/** When the join frame takes effect on the server. */
const JOINED = READY + 100;
/** When the database answers a read asked for at `at`, and when it lands. */
const SNAPSHOT = 200;
const ANSWER = 400;

function message(n: number, overrides: Partial<Message> = {}): Message {
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    channelId: CHANNEL,
    authorId: "00000000-0000-4000-8000-0000000000ff",
    authorName: "Other",
    authorTag: "other#0001",
    authorAvatarUrl: null,
    body: `m${n}`,
    createdAt: new Date(n * 1000).toISOString(),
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

type Change =
  | "edit"
  | "delete"
  | "delete newest"
  | "delete oldest"
  | "reaction"
  | "new message";

async function run(order: "old" | "new", change: Change, at: number) {
  const sent: unknown[] = [];
  const transport = {
    sendChat: (frame: unknown) => sent.push(frame),
    sendVoice: () => {},
    isConnected: () => true,
    getStatus: () => "online",
  } as unknown as RealtimeTransport;
  const chat = createChatController(transport);
  chat.setCurrentUser({
    id: "00000000-0000-4000-8000-000000000001",
    displayName: "Me",
    avatarUrl: null,
    tag: "me#0001",
    username: "me",
  });

  let stored = [message(1), message(2), message(3)];
  let joined = false;
  const apply = () => {
    switch (change) {
      case "edit": {
        const edited = { ...stored[1]!, body: "edited", editedAt: new Date(9_000).toISOString() };
        stored = stored.map((one) => (one.id === edited.id ? edited : one));
        if (joined) {
          chat.handleServerMessage({ type: "message-update", message: edited });
        }
        return;
      }
      case "delete":
      case "delete newest":
      case "delete oldest": {
        const index = change === "delete" ? 1 : change === "delete oldest" ? 0 : 2;
        const gone = stored[index]!;
        stored = stored.filter((one) => one !== gone);
        if (joined) {
          chat.handleServerMessage({ type: "message-deleted", channelId: CHANNEL, messageId: gone.id });
        }
        return;
      }
      case "reaction": {
        const reacted = {
          ...stored[1]!,
          reactions: [{ emoji: "+1", count: 1, me: false, users: [{ id: "00000000-0000-4000-8000-0000000000ff", displayName: "Other" }] }],
        };
        stored = stored.map((one) => (one.id === reacted.id ? reacted : one));
        if (joined) {
          chat.handleServerMessage({
            type: "reaction-broadcast",
            channelId: CHANNEL,
            messageId: reacted.id,
            emoji: "+1",
            userId: "00000000-0000-4000-8000-0000000000ff",
            added: true,
            count: 1,
          } as never);
        }
        return;
      }
      case "new message": {
        const added = message(4);
        stored = [...stored, added];
        if (joined) {
          chat.handleServerMessage({ type: "message-broadcast", message: added });
        }
      }
    }
  };

  /** A read asked for now, as the server would answer it. */
  const read = (cursor?: string) =>
    new Promise<{ messages: Message[]; hasMore: boolean; hasNewer?: boolean }>(
      (resolve, reject) => {
        setTimeout(() => {
          const snapshot = stored;
          setTimeout(() => {
            if (cursor && !snapshot.some((one) => one.id === cursor)) {
              reject(Object.assign(new Error("Unknown cursor"), { status: 400 }));
            } else {
              resolve({ messages: snapshot, hasMore: false, hasNewer: false });
            }
          }, ANSWER - SNAPSHOT);
        }, SNAPSHOT);
      },
    );

  const tracker = createHistoryLoadTracker();
  const open = () => {
    chat.joinChannel(CHANNEL);
    const load = tracker.begin(CHANNEL);
    return read().then((page) => {
      if (load.succeeded()) {
        chat.setMessages(page.messages, page.hasMore);
      }
      return page;
    });
  };

  setTimeout(apply, at);
  setTimeout(() => (joined = true), JOINED);
  if (order === "old") {
    setTimeout(() => void open(), READY);
  } else {
    const firstPage = open();
    setTimeout(() => {
      startGapRead({
        chat,
        firstPage,
        stillOpen: () => true,
        fetchAround: (id) => read(id),
        fetchPage: () => read(),
        beginLoad: () => tracker.quiet(CHANNEL),
        onRead: () => {},
        onArrived: () => {},
      });
    }, READY);
  }
  await vi.advanceTimersByTimeAsync(20_000);

  const view = (list: { id: string; body: string; reactions?: unknown[] }[]) =>
    list.map((one) => `${one.id.slice(-1)} ${one.body} ${one.reactions?.length ?? 0}`);
  return { screen: view(chat.getMessages()), server: view(stored) };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const CHANGES: Change[] = [
  "edit",
  "delete",
  "delete newest",
  "delete oldest",
  "reaction",
  "new message",
];
/** Before, during and after the early read, the join and the second read. */
const MOMENTS = [50, 300, 1_000, 2_900, 3_050, 3_150, 3_250, 3_350, 3_600, 8_000];

describe("nothing is left staler than it was", () => {
  for (const change of CHANGES) {
    it(`${change}: the screen ends true wherever the old order's did`, async () => {
      for (const at of MOMENTS) {
        const old = await run("old", change, at);
        const now = await run("new", change, at);
        if (old.screen.join() === old.server.join()) {
          expect(now.screen, `at ${at} ms`).toEqual(now.server);
        }
      }
    });
  }

  it("ends true for every change before the join", async () => {
    for (const change of CHANGES) {
      for (const at of MOMENTS.filter((one) => one < JOINED)) {
        const now = await run("new", change, at);
        expect(now.screen, `${change} at ${at} ms`).toEqual(now.server);
      }
    }
  });
});
