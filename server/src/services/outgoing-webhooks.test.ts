import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { WebSocket } from "ws";
import type { OutgoingMessageCreatedPayload, OutgoingWebhook } from "@pqp/shared";

/**
 * Outgoing channel webhooks, pinned at the places they can silently stop
 * working: chat send must still succeed when the URL is down, bots must not
 * answer themselves, and a member without MANAGE_WEBHOOKS must not CRUD.
 *
 * POST is stubbed. SSRF itself is proved against a real listener in
 * lib/safe-fetch.test.ts; hanging this file on a live receiver would make
 * "the hook is down" a network flake rather than an assertion.
 */

const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

if (DATABASE_URL) {
  process.env.DATABASE_URL = DATABASE_URL;
}

let actor: { id: string; clerk_id: string } | null = null;

vi.mock("../auth/clerk.js", () => ({
  DEV_AUTH_TOKEN: "dev-local-token",
  isDevAuthBypassEnabled: () => false,
  assertAuthConfig: () => {},
  invalidateUserCache: () => {},
  clearAuthCaches: () => {},
  forgetAuthUser: () => {},
  deleteClerkUser: async () => {},
  resolveAuthUser: async () => (actor ? { user: actor } : null),
  resolveAuthSession: async () =>
    actor ? { user: actor, ageGate: "passed" as const } : null,
  verifyAuthHeader: async () => null,
}));

vi.mock("../lib/safe-fetch.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/safe-fetch.js")>();
  return { ...actual, safePost: vi.fn() };
});

vi.mock("./outgoing-webhook-poller.js", () => ({
  notifyOutgoingWebhookEnqueued: vi.fn(async () => {}),
}));

const { getPool, initDb, closePool } = await import("../db.js");
const { handleApi, resetApiRateLimits } = await import("../api/index.js");
const { upsertUser, invalidateChannelAccessForChannel } = await import("./users.js");
const { createServer: createChatServer, createChannel, deleteChannel } = await import(
  "./servers.js"
);
const { assignRole, createRole } = await import("./roles.js");
const { createWebhook, executeWebhook } = await import("./webhooks.js");
const { handleChatMessage, resetChatRateLimits, settleForumBumps } = await import(
  "../ws/chat.js"
);
const { safePost } = await import("../lib/safe-fetch.js");
const { notifyOutgoingWebhookEnqueued } = await import(
  "./outgoing-webhook-poller.js"
);
const {
  assertOutgoingWebhookUrl,
  enqueueOutgoingMessageCreated,
  resetOutgoingWebhookRateLimit,
  serializeMessageCreatedPayload,
  statusWithCharacterHook,
} = await import("./outgoing-webhooks.js");
const { createCharacterAccount } = await import("./characters.js");
const { createInvite, redeemInvite } = await import("./invites.js");
const { verifySignatureHeader } = await import("../lib/webhook-sign.js");
const { resetFeatureFlagsForTests, setServerFlagOverride } = await import("../lib/flags.js");

let httpServer: Server;
let baseUrl: string;

interface ApiResult<T = Record<string, unknown>> {
  status: number;
  body: T;
}

async function call<T = Record<string, unknown>>(
  as: { id: string; clerk_id: string } | null,
  method: string,
  path: string,
  body?: unknown,
): Promise<ApiResult<T>> {
  actor = as;
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer test",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : {}) as T };
}

function recordingSocket(): { socket: WebSocket; received: string[] } {
  const received: string[] = [];
  const socket = {
    readyState: 1,
    send: (payload: string) => received.push(payload),
    on: () => {},
  } as unknown as WebSocket;
  return { socket, received };
}

async function deliveryCount(): Promise<number> {
  const result = await getPool().query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM outgoing_webhook_deliveries`,
  );
  return Number(result.rows[0]!.count);
}

async function waitForSafePost(times = 1): Promise<void> {
  for (let i = 0; i < 50; i++) {
    if (vi.mocked(safePost).mock.calls.length >= times) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("serializeMessageCreatedPayload", () => {
  const base: OutgoingMessageCreatedPayload = {
    type: "message.created",
    id: "00000000-0000-4000-8000-000000000010",
    createdAt: "2026-10-12T00:00:00.000Z",
    timestamp: "2026-10-12T00:00:00.000Z",
    serverId: "00000000-0000-4000-8000-000000000011",
    serverName: "Hooks",
    channelId: "00000000-0000-4000-8000-000000000012",
    channelName: "geral",
    messageId: "00000000-0000-4000-8000-000000000013",
    author: {
      id: "00000000-0000-4000-8000-000000000014",
      username: "ana",
      tag: "ana#0001",
      displayName: "Ana",
      isBot: false,
    },
    body: "oi",
    replyToId: null,
  };

  it("leaves a text event without forum fields, and appends them on a post", () => {
    const text = JSON.parse(serializeMessageCreatedPayload(base)) as Record<string, unknown>;
    expect(text).not.toHaveProperty("forumId");
    expect(Object.keys(text).at(-1)).toBe("replyToId");

    const post = JSON.parse(
      serializeMessageCreatedPayload({
        ...base,
        channelName: "Notebook não liga",
        forumId: "00000000-0000-4000-8000-000000000015",
        postTitle: "Notebook não liga",
        isPostStart: false,
      }),
    ) as Record<string, unknown>;
    expect(Object.keys(post).slice(-3)).toEqual(["forumId", "postTitle", "isPostStart"]);
    expect(post.isPostStart).toBe(false);
  });
});

describe("assertOutgoingWebhookUrl", () => {
  it("refuses loopback unless OUTGOING_WEBHOOKS_ALLOW_PRIVATE is on", async () => {
    delete process.env.OUTGOING_WEBHOOKS_ALLOW_PRIVATE;
    await expect(
      assertOutgoingWebhookUrl("http://127.0.0.1:9/hook"),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("refuses credentials in the URL", async () => {
    await expect(
      assertOutgoingWebhookUrl("https://user:pass@example.com/hook"),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe("statusWithCharacterHook", () => {
  it("leaves humans and live sockets alone", () => {
    expect(statusWithCharacterHook("offline", false, true)).toBe("offline");
    expect(statusWithCharacterHook("idle", true, true)).toBe("idle");
    expect(statusWithCharacterHook("dnd", true, true)).toBe("dnd");
    expect(statusWithCharacterHook("online", true, false)).toBe("online");
  });

  it("paints a socketless character online only while a hook is active", () => {
    expect(statusWithCharacterHook("offline", true, true)).toBe("online");
    expect(statusWithCharacterHook("offline", true, false)).toBe("offline");
  });
});

describeDb("outgoing webhooks", () => {
  let owner: { id: string; clerk_id: string };
  let manager: { id: string; clerk_id: string };
  let member: { id: string; clerk_id: string };
  let serverId: string;
  let channelId: string;
  let otherChannelId: string;

  beforeAll(async () => {
    await initDb();
    httpServer = createServer((req, res) => {
      const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
      void handleApi(req, res, pathname);
    });
    await new Promise<void>((resolve) => {
      httpServer.listen(0, "127.0.0.1", resolve);
    });
    baseUrl = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await closePool();
  });

  beforeEach(async () => {
    await settleForumBumps();
    await getPool().query(`TRUNCATE users RESTART IDENTITY CASCADE`);
    resetFeatureFlagsForTests();
    resetApiRateLimits();
    resetChatRateLimits();
    resetOutgoingWebhookRateLimit();
    process.env.OUTGOING_WEBHOOKS_ALLOW_PRIVATE = "true";
    delete process.env.WORKER_MODE;
    vi.mocked(notifyOutgoingWebhookEnqueued).mockClear();
    vi.mocked(safePost).mockReset();
    vi.mocked(safePost).mockResolvedValue({
      statusCode: 500,
      headers: {},
      body: Buffer.from(""),
      finalUrl: "http://127.0.0.1/hook",
    });

    const makeUser = (name: string) =>
      upsertUser({
        clerkId: `clerk_${name}`,
        displayName: name,
        avatarUrl: null,
      });
    owner = await makeUser("owner");
    manager = await makeUser("manager");
    member = await makeUser("member");

    const created = await createChatServer("Hooks", owner.id);
    serverId = created.server.id;
    channelId = created.channels.find((c) => c.type === "text")!.id;
    otherChannelId = (await createChannel(serverId, "other", "text")).id;

    await getPool().query(
      `INSERT INTO server_members (server_id, user_id, role)
       VALUES ($1, $2, 'member'), ($1, $3, 'member')`,
      [serverId, manager.id, member.id],
    );
    const managerRole = await getPool().query<{ id: string }>(
      `SELECT id FROM roles WHERE server_id = $1 AND system_key = 'manager'`,
      [serverId],
    );
    await assignRole(serverId, manager.id, managerRole.rows[0]!.id);
  });

  async function dbUser(userId: string) {
    const result = await getPool().query(`SELECT * FROM users WHERE id = $1`, [
      userId,
    ]);
    return result.rows[0]!;
  }

  async function say(as: { id: string }, channel: string, body: string) {
    const { socket } = recordingSocket();
    await handleChatMessage(
      { socket, user: await dbUser(as.id) },
      { type: "message-create", channelId: channel, body },
    );
  }

  function createBody(overrides: Record<string, unknown> = {}) {
    return {
      name: "Grok Bot",
      url: "http://127.0.0.1:9/hook",
      channelIds: [channelId],
      ...overrides,
    };
  }

  it("returns 403 to a member without MANAGE_WEBHOOKS and lets owner/manager CRUD", async () => {
    const forbidden = await call(member, "GET", `/api/servers/${serverId}/outgoing-webhooks`);
    expect(forbidden.status).toBe(403);

    const memberCreate = await call(
      member,
      "POST",
      `/api/servers/${serverId}/outgoing-webhooks`,
      createBody(),
    );
    expect(memberCreate.status).toBe(403);

    const asOwner = await call<{ webhook: OutgoingWebhook }>(
      owner,
      "POST",
      `/api/servers/${serverId}/outgoing-webhooks`,
      createBody({
        authHeaderName: "Authorization",
        authHeaderValue: "Bearer sender-key",
      }),
    );
    expect(asOwner.status).toBe(201);
    expect(asOwner.body.webhook.signingSecret).toMatch(/^whsec_/);
    const secret = asOwner.body.webhook.signingSecret!;

    const listed = await call<{ webhooks: OutgoingWebhook[] }>(
      owner,
      "GET",
      `/api/servers/${serverId}/outgoing-webhooks`,
    );
    expect(listed.status).toBe(200);
    expect(listed.body.webhooks).toHaveLength(1);
    expect(listed.body.webhooks[0]!.signingSecret).toBeUndefined();
    expect(listed.body.webhooks[0]!.secretHint).toBe(secret.slice(-4));
    expect(listed.body.webhooks[0]!.authHeaderHint).toBe("-key");
    expect(
      JSON.stringify(listed.body.webhooks[0]).includes("Bearer sender-key"),
    ).toBe(false);

    const asManager = await call<{ webhook: OutgoingWebhook }>(
      manager,
      "POST",
      `/api/servers/${serverId}/outgoing-webhooks`,
      createBody({ name: "Manager hook" }),
    );
    expect(asManager.status).toBe(201);
    expect(asManager.body.webhook.signingSecret).toMatch(/^whsec_/);

    const rotated = await call<{ webhook: OutgoingWebhook }>(
      manager,
      "POST",
      `/api/outgoing-webhooks/${asManager.body.webhook.id}/rotate-secret`,
    );
    expect(rotated.status).toBe(200);
    expect(rotated.body.webhook.signingSecret).toMatch(/^whsec_/);
    expect(rotated.body.webhook.signingSecret).not.toBe(
      asManager.body.webhook.signingSecret,
    );
  });

  it("enqueues one row for a human message and none for an unlisted channel", async () => {
    expect(
      (await call(owner, "POST", `/api/servers/${serverId}/outgoing-webhooks`, createBody())).status,
    ).toBe(201);

    await say(owner, channelId, "hello from a human");
    expect(await deliveryCount()).toBe(1);

    await say(owner, otherChannelId, "nothing subscribed here");
    expect(await deliveryCount()).toBe(1);
  });

  /**
   * `notifyOutgoingWebhookEnqueued`'s NOTIFY is only useful when this
   * process is not the one running `outgoing-webhook-poller.ts`'s own loop
   * — a split `WORKER_MODE=api`/`worker` deployment. On the default single
   * process it would be a query with nothing on the other end to wake.
   */
  it("skips the enqueue NOTIFY on a single process, sends it when this process is API-only", async () => {
    expect(
      (await call(owner, "POST", `/api/servers/${serverId}/outgoing-webhooks`, createBody())).status,
    ).toBe(201);

    delete process.env.WORKER_MODE;
    await say(owner, channelId, "single process");
    expect(notifyOutgoingWebhookEnqueued).not.toHaveBeenCalled();

    process.env.WORKER_MODE = "api";
    await say(owner, channelId, "split deployment");
    expect(notifyOutgoingWebhookEnqueued).toHaveBeenCalledTimes(1);
  });

  it("does not enqueue for character, incoming-webhook, or is_bot authors", async () => {
    expect(
      (await call(owner, "POST", `/api/servers/${serverId}/outgoing-webhooks`, createBody())).status,
    ).toBe(201);

    await getPool().query(`UPDATE users SET is_character = TRUE WHERE id = $1`, [
      member.id,
    ]);
    await say(member, channelId, "a character talking");
    expect(await deliveryCount()).toBe(0);

    await getPool().query(
      `UPDATE users SET is_character = FALSE, is_webhook = TRUE WHERE id = $1`,
      [member.id],
    );
    await say(member, channelId, "a webhook talking");
    expect(await deliveryCount()).toBe(0);

    await getPool().query(
      `UPDATE users SET is_webhook = FALSE, is_bot = TRUE WHERE id = $1`,
      [member.id],
    );
    await say(member, channelId, "a labeled bot talking");
    expect(await deliveryCount()).toBe(0);

    const incoming = await createWebhook(
      channelId,
      serverId,
      "Build Bot",
      null,
      owner.id,
    );
    await executeWebhook(incoming, { content: "build passed" });
    expect(await deliveryCount()).toBe(0);
  });

  it("does not enqueue when the author is on the hook skip list", async () => {
    expect(
      (
        await call(
          owner,
          "POST",
          `/api/servers/${serverId}/outgoing-webhooks`,
          createBody({ skipUserIds: [member.id] }),
        )
      ).status,
    ).toBe(201);

    await say(member, channelId, "caio answering");
    expect(await deliveryCount()).toBe(0);

    await say(owner, channelId, "a human asking");
    expect(await deliveryCount()).toBe(1);
  });

  it("lets a manager edit the URL and channels after create", async () => {
    const created = await call<{ webhook: OutgoingWebhook }>(
      owner,
      "POST",
      `/api/servers/${serverId}/outgoing-webhooks`,
      createBody(),
    );
    expect(created.status).toBe(201);

    const updated = await call<{ webhook: OutgoingWebhook }>(
      manager,
      "PATCH",
      `/api/outgoing-webhooks/${created.body.webhook.id}`,
      {
        url: "http://127.0.0.1:9/hook-b",
        channelIds: [otherChannelId],
        skipUserIds: [member.id],
      },
    );
    expect(updated.status).toBe(200);
    expect(updated.body.webhook.url).toBe("http://127.0.0.1:9/hook-b");
    expect(updated.body.webhook.channelIds).toEqual([otherChannelId]);
    expect(updated.body.webhook.skipUserIds).toEqual([member.id]);
  });

  it("keeps a skipped member who left, and still skips them if they rejoin", async () => {
    const created = await call<{ webhook: OutgoingWebhook }>(
      owner,
      "POST",
      `/api/servers/${serverId}/outgoing-webhooks`,
      createBody({ skipUserIds: [member.id.toUpperCase()] }),
    );
    expect(created.status).toBe(201);
    expect(created.body.webhook.skipUserIds).toEqual([member.id]);

    await getPool().query(
      `DELETE FROM server_members WHERE server_id = $1 AND user_id = $2`,
      [serverId, member.id],
    );

    const renamed = await call<{ webhook: OutgoingWebhook }>(
      owner,
      "PATCH",
      `/api/outgoing-webhooks/${created.body.webhook.id}`,
      { name: "Renamed" },
    );
    expect(renamed.status).toBe(200);
    expect(renamed.body.webhook.skipUserIds).toEqual([member.id]);

    // Someone ADDED in this edit who is not a member is refused by name,
    // not dropped: a quiet drop answered 200 for a save that ignored part
    // of what was asked.
    const stranger = "00000000-0000-4000-8000-0000000000cc";
    const refused = await call<{
      code: string;
      users: { id: string }[];
    }>(
      owner,
      "PATCH",
      `/api/outgoing-webhooks/${created.body.webhook.id}`,
      { skipUserIds: [stranger, member.id.toUpperCase(), manager.id] },
    );
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe("outgoing_webhook_skip_users");
    expect(refused.body.users).toEqual([{ id: stranger }]);

    const saved = await call<{ webhook: OutgoingWebhook }>(
      owner,
      "PATCH",
      `/api/outgoing-webhooks/${created.body.webhook.id}`,
      { skipUserIds: [member.id.toUpperCase(), manager.id] },
    );
    expect(saved.status).toBe(200);
    expect(saved.body.webhook.skipUserIds).toEqual([member.id, manager.id]);

    await getPool().query(
      `INSERT INTO server_members (server_id, user_id, role)
       VALUES ($1, $2, 'member')`,
      [serverId, member.id],
    );
    await say(member, channelId, "back in the server");
    expect(await deliveryCount()).toBe(0);
    await say(owner, channelId, "a human asking");
    expect(await deliveryCount()).toBe(1);
  });

  it("refuses a skipped user who is not a member when the hook is created", async () => {
    await getPool().query(
      `DELETE FROM server_members WHERE server_id = $1 AND user_id = $2`,
      [serverId, member.id],
    );
    const refused = await call<{
      code: string;
      users: { id: string }[];
    }>(
      owner,
      "POST",
      `/api/servers/${serverId}/outgoing-webhooks`,
      createBody({ skipUserIds: [member.id, manager.id] }),
    );
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe("outgoing_webhook_skip_users");
    // Ids only: a name looked up from the global users table would let an
    // admin read the display name of any account by probing ids.
    expect(refused.body.users).toEqual([{ id: member.id }]);
    expect(JSON.stringify(refused.body)).not.toContain("member\"");
    const count = await getPool().query(
      `SELECT 1 FROM outgoing_webhooks WHERE server_id = $1`,
      [serverId],
    );
    expect(count.rowCount).toBe(0);
  });

  it("names a channel that is not text and still saves the ones that are", async () => {
    const created = await call<{ webhook: OutgoingWebhook }>(
      owner,
      "POST",
      `/api/servers/${serverId}/outgoing-webhooks`,
      createBody(),
    );
    expect(created.status).toBe(201);
    const voice = await createChannel(serverId, "debug", "voice");
    const rejected = await call<{
      error: string;
      code: string;
      channels: Array<{ name: string; type: string; reason: string }>;
    }>(owner, "PATCH", `/api/outgoing-webhooks/${created.body.webhook.id}`, {
      channelIds: [channelId, voice.id],
    });
    expect(rejected.status).toBe(400);
    expect(rejected.body.code).toBe("outgoing_webhook_channels");
    expect(rejected.body.error).toContain("#debug");
    expect(rejected.body.channels).toEqual([
      expect.objectContaining({ name: "debug", type: "voice", reason: "type" }),
    ]);

    const thread = await getPool().query<{ id: string }>(
      `INSERT INTO channels (server_id, name, type, kind, parent_id)
       VALUES ($1, 'debug', 'thread', 'server', $2)
       RETURNING id`,
      [serverId, channelId],
    );
    const threadRejected = await call<{
      error: string;
      channels: Array<{ name: string; type: string }>;
    }>(owner, "PATCH", `/api/outgoing-webhooks/${created.body.webhook.id}`, {
      channelIds: [channelId, thread.rows[0]!.id],
    });
    expect(threadRejected.status).toBe(400);
    expect(threadRejected.body.error).toContain("#debug is a thread");

    const gone = await createChannel(serverId, "old-debug", "text");
    await deleteChannel(gone.id);
    const saved = await call<{ webhook: OutgoingWebhook }>(
      owner,
      "PATCH",
      `/api/outgoing-webhooks/${created.body.webhook.id}`,
      { channelIds: [gone.id, otherChannelId] },
    );
    expect(saved.status).toBe(200);
    expect(saved.body.webhook.channelIds).toEqual([otherChannelId]);
  });

  it("drops a deleted channel from the hook when another text channel remains", async () => {
    const created = await call<{ webhook: OutgoingWebhook }>(
      owner,
      "POST",
      `/api/servers/${serverId}/outgoing-webhooks`,
      createBody({ channelIds: [channelId, otherChannelId] }),
    );
    expect(created.status).toBe(201);

    expect(await deleteChannel(otherChannelId)).toBe(true);
    const listed = await call<{ webhooks: OutgoingWebhook[] }>(
      owner,
      "GET",
      `/api/servers/${serverId}/outgoing-webhooks`,
    );
    expect(listed.status).toBe(200);
    expect(listed.body.webhooks[0]?.channelIds).toEqual([channelId]);
    expect(listed.body.webhooks[0]?.status).toBe("active");
  });

  it("disables a hook whose only text channel was deleted", async () => {
    const only = await createChannel(serverId, "solo", "text");
    const created = await call<{ webhook: OutgoingWebhook }>(
      owner,
      "POST",
      `/api/servers/${serverId}/outgoing-webhooks`,
      createBody({ channelIds: [only.id] }),
    );
    expect(created.status).toBe(201);

    expect(await deleteChannel(only.id)).toBe(true);
    const listed = await call<{ webhooks: OutgoingWebhook[] }>(
      owner,
      "GET",
      `/api/servers/${serverId}/outgoing-webhooks`,
    );
    expect(listed.body.webhooks[0]?.status).toBe("disabled");
    expect(listed.body.webhooks[0]?.channelIds).toEqual([only.id]);
    expect(listed.body.webhooks[0]?.disabledReason).toBe(
      "The last channel was deleted",
    );
  });

  it("does not treat a stale id as a channel that survived the delete", async () => {
    const created = await call<{ webhook: OutgoingWebhook }>(
      owner,
      "POST",
      `/api/servers/${serverId}/outgoing-webhooks`,
      createBody({ channelIds: [channelId, otherChannelId] }),
    );
    expect(created.status).toBe(201);
    const stale = "00000000-0000-4000-8000-0000000000aa";
    await getPool().query(
      `UPDATE outgoing_webhooks SET channel_ids = $2::uuid[] WHERE id = $1`,
      [created.body.webhook.id, [stale, channelId, otherChannelId]],
    );

    expect(await deleteChannel(channelId)).toBe(true);
    const kept = await call<{ webhooks: OutgoingWebhook[] }>(
      owner,
      "GET",
      `/api/servers/${serverId}/outgoing-webhooks`,
    );
    expect(kept.body.webhooks[0]?.status).toBe("active");
    expect(kept.body.webhooks[0]?.channelIds).toEqual([otherChannelId]);

    expect(await deleteChannel(otherChannelId)).toBe(true);
    const gone = await call<{ webhooks: OutgoingWebhook[] }>(
      owner,
      "GET",
      `/api/servers/${serverId}/outgoing-webhooks`,
    );
    expect(gone.body.webhooks[0]?.status).toBe("disabled");
  });

  it("does not reveal a channel that belongs to another server", async () => {
    const created = await call<{ webhook: OutgoingWebhook }>(
      owner,
      "POST",
      `/api/servers/${serverId}/outgoing-webhooks`,
      createBody(),
    );
    expect(created.status).toBe(201);
    const elsewhere = await createChatServer("Elsewhere", owner.id);
    const secret = await createChannel(elsewhere.server.id, "secret-room", "voice");
    const saved = await call<{ webhook: OutgoingWebhook }>(
      owner,
      "PATCH",
      `/api/outgoing-webhooks/${created.body.webhook.id}`,
      { channelIds: [channelId, secret.id] },
    );
    expect(saved.status).toBe(200);
    expect(saved.body.webhook.channelIds).toEqual([channelId]);
    expect(JSON.stringify(saved.body)).not.toContain("secret-room");
  });

  it("refuses a private text channel the manager cannot view, and allows one they can", async () => {
    const secret = await createChannel(serverId, "staff-only", "text");
    const everyone = await getPool().query<{ id: string }>(
      `SELECT id FROM roles WHERE server_id = $1 AND is_everyone`,
      [serverId],
    );
    // VIEW_CHANNEL is bit 64: denied to @everyone makes the channel private.
    await getPool().query(
      `INSERT INTO channel_overwrites (channel_id, target_type, target_id, allow, deny)
       VALUES ($1, 'role', $2, 0, 64)`,
      [secret.id, everyone.rows[0]!.id],
    );

    const refused = await call<{
      code: string;
      error: string;
      channels: Array<{ id: string; name: string; reason: string }>;
    }>(
      manager,
      "POST",
      `/api/servers/${serverId}/outgoing-webhooks`,
      createBody({ channelIds: [secret.id] }),
    );
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe("outgoing_webhook_channels");
    expect(refused.body.channels).toEqual([
      expect.objectContaining({ id: secret.id, reason: "channel_not_visible" }),
    ]);
    // The private name is not echoed back, in the sentence or the list.
    expect(refused.body.error).not.toContain("staff-only");
    expect(JSON.stringify(refused.body.channels)).not.toContain("staff-only");

    // Adding it to an existing hook is refused the same way.
    const own = await call<{ webhook: OutgoingWebhook }>(
      manager,
      "POST",
      `/api/servers/${serverId}/outgoing-webhooks`,
      createBody(),
    );
    expect(own.status).toBe(201);
    const patched = await call<{ channels: Array<{ reason: string }> }>(
      manager,
      "PATCH",
      `/api/outgoing-webhooks/${own.body.webhook.id}`,
      { channelIds: [channelId, secret.id] },
    );
    expect(patched.status).toBe(400);
    expect(patched.body.channels[0]?.reason).toBe("channel_not_visible");

    // The owner can view it, so the owner can add it.
    const byOwner = await call<{ webhook: OutgoingWebhook }>(
      owner,
      "PATCH",
      `/api/outgoing-webhooks/${own.body.webhook.id}`,
      { channelIds: [channelId, secret.id] },
    );
    expect(byOwner.status).toBe(200);

    // Once on the hook, a manager who still cannot view it keeps it on edit,
    // on a channel list that repeats it, and on re-enable.
    const renamed = await call<{ webhook: OutgoingWebhook }>(
      manager,
      "PATCH",
      `/api/outgoing-webhooks/${own.body.webhook.id}`,
      { name: "renamed" },
    );
    expect(renamed.status).toBe(200);
    expect(renamed.body.webhook.channelIds).toContain(secret.id);
    const resent = await call<{ webhook: OutgoingWebhook }>(
      manager,
      "PATCH",
      `/api/outgoing-webhooks/${own.body.webhook.id}`,
      { channelIds: [channelId, secret.id, otherChannelId] },
    );
    expect(resent.status).toBe(200);
    expect(resent.body.webhook.channelIds).toContain(secret.id);

    // A manager granted a view overwrite may add the private channel.
    await getPool().query(
      `INSERT INTO channel_overwrites (channel_id, target_type, target_id, allow, deny)
       VALUES ($1, 'member', $2, 64, 0)`,
      [secret.id, manager.id],
    );
    const allowed = await call<{ webhook: OutgoingWebhook }>(
      manager,
      "POST",
      `/api/servers/${serverId}/outgoing-webhooks`,
      createBody({ channelIds: [secret.id] }),
    );
    expect(allowed.status).toBe(201);

    // The server owner is not blocked by a deny on @everyone.
    const ownerCreate = await call<{ webhook: OutgoingWebhook }>(
      owner,
      "POST",
      `/api/servers/${serverId}/outgoing-webhooks`,
      createBody({ channelIds: [secret.id] }),
    );
    expect(ownerCreate.status).toBe(201);
  });

  it("asks whoever changes the address to be able to view every channel on the hook", async () => {
    const secret = await createChannel(serverId, "board", "text", true);
    const made = await call<{ webhook: OutgoingWebhook }>(
      owner,
      "POST",
      `/api/servers/${serverId}/outgoing-webhooks`,
      createBody({ channelIds: [channelId, secret.id] }),
    );
    expect(made.status).toBe(201);
    const path = `/api/outgoing-webhooks/${made.body.webhook.id}`;
    const url = "http://127.0.0.1:9/elsewhere";

    for (const body of [{ url }, { url, channelIds: [channelId, secret.id] }]) {
      const refused = await call<{ channels: Array<{ id: string; reason: string }> }>(
        manager,
        "PATCH",
        path,
        body,
      );
      expect(refused.status).toBe(400);
      expect(refused.body.channels).toEqual([
        expect.objectContaining({ id: secret.id, reason: "channel_not_visible" }),
      ]);
      expect(JSON.stringify(refused.body)).not.toContain("board");
    }

    // The same address again is not a change, and neither is a rename.
    const same = await call(manager, "PATCH", path, {
      name: "renamed",
      url: "http://127.0.0.1:9/hook",
    });
    expect(same.status).toBe(200);
    // Without the channel they cannot view, or as somebody who can, it goes.
    expect(
      (await call(owner, "PATCH", path, { url })).status,
    ).toBe(200);
    expect(
      (await call(manager, "PATCH", path, { url: `${url}-2`, channelIds: [channelId] }))
        .status,
    ).toBe(200);
  });

  it("names no channel to a manager who cannot see it, and says how many there are", async () => {
    const secret = await createChannel(serverId, "board", "text", true);
    const room = await createChannel(serverId, "board-call", "voice", true);
    const made = await call<{ webhook: OutgoingWebhook }>(
      owner,
      "POST",
      `/api/servers/${serverId}/outgoing-webhooks`,
      createBody({ channelIds: [channelId, secret.id] }),
    );
    expect(made.body.webhook.channels.map((c) => c.id)).toEqual([channelId, secret.id]);
    expect(made.body.webhook.hiddenChannelIds).toEqual([]);

    const path = `/api/outgoing-webhooks/${made.body.webhook.id}`;
    const list = `/api/servers/${serverId}/outgoing-webhooks`;
    const listed = await call<{ webhooks: OutgoingWebhook[] }>(manager, "GET", list);
    const renamed = await call<{ webhook: OutgoingWebhook }>(manager, "PATCH", path, { name: "x" });
    const rotated = await call<{ webhook: OutgoingWebhook }>(manager, "POST", `${path}/rotate-secret`);
    for (const hook of [listed.body.webhooks[0]!, renamed.body.webhook, rotated.body.webhook]) {
      expect(hook.channels.map((c) => c.id)).toEqual([channelId]);
      expect(hook.hiddenChannelIds).toEqual([secret.id]);
      expect(hook.channelIds).toEqual([channelId, secret.id]);
      expect(JSON.stringify(hook)).not.toContain("board");
    }

    // A refusal does not name one either, whatever type it is.
    const refused = await call(manager, "PATCH", path, { channelIds: [channelId, room.id] });
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).not.toContain("board");
  });

  it("does not carry a stored auth value to a different address", async () => {
    const made = await call<{ webhook: OutgoingWebhook }>(
      owner,
      "POST",
      `/api/servers/${serverId}/outgoing-webhooks`,
      createBody({ authHeaderName: "Authorization", authHeaderValue: "Bearer abc123" }),
    );
    expect(made.status).toBe(201);
    const path = `/api/outgoing-webhooks/${made.body.webhook.id}`;
    const elsewhere = "http://127.0.0.2:9/hook";

    const bare = await call(manager, "PATCH", path, { url: elsewhere });
    expect(bare.status).toBe(400);
    expect(bare.body.code).toBe("outgoing_webhook_auth_value");
    expect(
      (await call(manager, "PATCH", path, { url: "http://127.0.0.1:9/other-path" })).status,
    ).toBe(400);
    // What the settings form sends when the address did not change.
    expect(
      (await call(manager, "PATCH", path, { name: "renamed", url: "http://127.0.0.1:9/hook" }))
        .status,
    ).toBe(200);
    expect(
      (
        await call(manager, "PATCH", path, {
          url: elsewhere,
          authHeaderName: "Authorization",
          authHeaderValue: "Bearer fresh",
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await call(manager, "PATCH", path, {
          url: "http://127.0.0.1:9/hook",
          authHeaderName: null,
          authHeaderValue: null,
        })
      ).status,
    ).toBe(200);
  });

  it("refuses a channel flagged private that the manager is not a member of", async () => {
    const secret = await createChannel(serverId, "board", "text", true);
    const refused = await call<{ channels: Array<{ reason: string }> }>(
      manager,
      "POST",
      `/api/servers/${serverId}/outgoing-webhooks`,
      createBody({ channelIds: [channelId, secret.id] }),
    );
    expect(refused.status).toBe(400);
    expect(refused.body.channels[0]?.reason).toBe("channel_not_visible");
    expect(
      (
        await call(
          owner,
          "POST",
          `/api/servers/${serverId}/outgoing-webhooks`,
          createBody({ channelIds: [channelId, secret.id] }),
        )
      ).status,
    ).toBe(201);
  });

  /** A text channel @everyone cannot view (VIEW_CHANNEL is bit 64). */
  async function privateChannel(name: string) {
    const channel = await createChannel(serverId, name, "text");
    const everyone = await getPool().query<{ id: string }>(
      `SELECT id FROM roles WHERE server_id = $1 AND is_everyone`,
      [serverId],
    );
    await getPool().query(
      `INSERT INTO channel_overwrites (channel_id, target_type, target_id, allow, deny)
       VALUES ($1, 'role', $2, 0, 64)`,
      [channel.id, everyone.rows[0]!.id],
    );
    return channel;
  }

  async function overwrite(
    channel: string,
    type: "role" | "member",
    target: string,
    allow: number,
    deny: number,
  ) {
    await getPool().query(
      `INSERT INTO channel_overwrites (channel_id, target_type, target_id, allow, deny)
       VALUES ($1, $2, $3, $4, $5)`,
      [channel, type, target, allow, deny],
    );
    // The route that edits an overwrite does this; a raw INSERT does not.
    invalidateChannelAccessForChannel(channel);
  }

  it("refuses an incoming webhook on a channel the manager cannot view", async () => {
    const secret = await privateChannel("staff-only");

    // The manager manages channels but is denied this one: 404, as for any
    // hidden channel, on both the list and the create.
    const list = await call(manager, "GET", `/api/channels/${secret.id}/webhooks`);
    expect(list.status).toBe(404);
    const refused = await call(manager, "POST", `/api/channels/${secret.id}/webhooks`, {
      name: "CI",
    });
    expect(refused.status).toBe(404);
    const none = await getPool().query(
      `SELECT 1 FROM webhooks WHERE channel_id = $1`,
      [secret.id],
    );
    expect(none.rowCount).toBe(0);

    // The same manager can still use a channel they can see.
    expect(
      (await call(manager, "POST", `/api/channels/${channelId}/webhooks`, { name: "CI" }))
        .status,
    ).toBe(201);

    // The owner can view it, so the owner can add one.
    const byOwner = await call<{ webhook: { id: string } }>(
      owner,
      "POST",
      `/api/channels/${secret.id}/webhooks`,
      { name: "CI" },
    );
    expect(byOwner.status).toBe(201);

    // A webhook that already sits there is invisible to the manager too.
    expect(
      (await call(manager, "DELETE", `/api/webhooks/${byOwner.body.webhook.id}`)).status,
    ).toBe(404);
    expect(
      (await call(owner, "DELETE", `/api/webhooks/${byOwner.body.webhook.id}`)).status,
    ).toBe(200);

    // A view overwrite for the manager opens it.
    await overwrite(secret.id, "member", manager.id, 64, 0);
    expect(
      (await call(manager, "POST", `/api/channels/${secret.id}/webhooks`, { name: "CI" }))
        .status,
    ).toBe(201);
  });

  it("lets a member deny overwrite beat a role allow for a webhook target", async () => {
    const secret = await privateChannel("ops");
    const ops = await createRole(serverId, { name: "Ops", permissions: 0n });
    await assignRole(serverId, manager.id, ops.id);
    await overwrite(secret.id, "role", ops.id, 64, 0);
    // The member deny is applied after every role, so it wins.
    await overwrite(secret.id, "member", manager.id, 0, 64);

    const outgoing = await call<{
      channels: Array<{ id: string; reason: string }>;
    }>(
      manager,
      "POST",
      `/api/servers/${serverId}/outgoing-webhooks`,
      createBody({ channelIds: [secret.id] }),
    );
    expect(outgoing.status).toBe(400);
    expect(outgoing.body.channels).toEqual([
      expect.objectContaining({ id: secret.id, reason: "channel_not_visible" }),
    ]);
    expect(
      (await call(manager, "POST", `/api/channels/${secret.id}/webhooks`, { name: "CI" }))
        .status,
    ).toBe(404);

    // Take the member deny away and the role allow shows through.
    await getPool().query(
      `DELETE FROM channel_overwrites WHERE channel_id = $1 AND target_type = 'member'`,
      [secret.id],
    );
    invalidateChannelAccessForChannel(secret.id);
    expect(
      (
        await call(
          manager,
          "POST",
          `/api/servers/${serverId}/outgoing-webhooks`,
          createBody({ channelIds: [secret.id] }),
        )
      ).status,
    ).toBe(201);
    expect(
      (await call(manager, "POST", `/api/channels/${secret.id}/webhooks`, { name: "CI" }))
        .status,
    ).toBe(201);
  });

  it("lets a role allow lift an @everyone deny for a webhook target", async () => {
    const secret = await privateChannel("ops");
    const refused = await call(
      manager,
      "POST",
      `/api/servers/${serverId}/outgoing-webhooks`,
      createBody({ channelIds: [secret.id] }),
    );
    expect(refused.status).toBe(400);

    const ops = await createRole(serverId, { name: "Ops", permissions: 0n });
    await assignRole(serverId, manager.id, ops.id);
    await overwrite(secret.id, "role", ops.id, 64, 0);

    expect(
      (
        await call(
          manager,
          "POST",
          `/api/servers/${serverId}/outgoing-webhooks`,
          createBody({ channelIds: [secret.id] }),
        )
      ).status,
    ).toBe(201);
    expect(
      (await call(manager, "POST", `/api/channels/${secret.id}/webhooks`, { name: "CI" }))
        .status,
    ).toBe(201);
  });

  it("stores one id when the same channel is sent in two cases", async () => {
    const created = await call<{ webhook: OutgoingWebhook }>(
      owner,
      "POST",
      `/api/servers/${serverId}/outgoing-webhooks`,
      createBody({ channelIds: [channelId, channelId.toUpperCase()] }),
    );
    expect(created.status).toBe(201);
    expect(created.body.webhook.channelIds).toEqual([channelId]);
  });

  it("refuses to enable a hook whose channels are all gone", async () => {
    const only = await createChannel(serverId, "solo-enable", "text");
    const created = await call<{ webhook: OutgoingWebhook }>(
      owner,
      "POST",
      `/api/servers/${serverId}/outgoing-webhooks`,
      createBody({ channelIds: [only.id] }),
    );
    expect(created.status).toBe(201);
    expect(await deleteChannel(only.id)).toBe(true);

    const enabled = await call<{ error: string }>(
      owner,
      "PATCH",
      `/api/outgoing-webhooks/${created.body.webhook.id}`,
      { status: "active" },
    );
    expect(enabled.status).toBe(400);
    expect(enabled.body.error).toContain("Select at least one text or forum channel");

    const listed = await call<{ webhooks: OutgoingWebhook[] }>(
      owner,
      "GET",
      `/api/servers/${serverId}/outgoing-webhooks`,
    );
    const hook = listed.body.webhooks.find((one) => one.id === created.body.webhook.id);
    expect(hook?.status).toBe("disabled");
  });

  it("asks for a text channel when every selected id is gone", async () => {
    const created = await call<{ webhook: OutgoingWebhook }>(
      owner,
      "POST",
      `/api/servers/${serverId}/outgoing-webhooks`,
      createBody(),
    );
    expect(created.status).toBe(201);
    const rejected = await call<{ error: string }>(
      owner,
      "PATCH",
      `/api/outgoing-webhooks/${created.body.webhook.id}`,
      { channelIds: ["00000000-0000-4000-8000-0000000000bb"] },
    );
    expect(rejected.status).toBe(400);
    expect(rejected.body.error).toBe("Select at least one text or forum channel");
  });

  it("keeps a manager's disable reason when the last channel is deleted", async () => {
    const only = await createChannel(serverId, "solo-reason", "text");
    const created = await call<{ webhook: OutgoingWebhook }>(
      owner,
      "POST",
      `/api/servers/${serverId}/outgoing-webhooks`,
      createBody({ channelIds: [only.id] }),
    );
    expect(created.status).toBe(201);
    const disabled = await call<{ webhook: OutgoingWebhook }>(
      owner,
      "PATCH",
      `/api/outgoing-webhooks/${created.body.webhook.id}`,
      { status: "disabled" },
    );
    expect(disabled.status).toBe(200);
    expect(await deleteChannel(only.id)).toBe(true);
    const listed = await call<{ webhooks: OutgoingWebhook[] }>(
      owner,
      "GET",
      `/api/servers/${serverId}/outgoing-webhooks`,
    );
    const hook = listed.body.webhooks.find((one) => one.id === created.body.webhook.id);
    expect(hook?.status).toBe("disabled");
    expect(hook?.disabledReason).toBe("disabled by a manager");
  });

  it("disables a failing hook when its last channel is deleted", async () => {
    const only = await createChannel(serverId, "solo-failing", "text");
    const created = await call<{ webhook: OutgoingWebhook }>(
      owner,
      "POST",
      `/api/servers/${serverId}/outgoing-webhooks`,
      createBody({ channelIds: [only.id] }),
    );
    expect(created.status).toBe(201);
    await getPool().query(
      `UPDATE outgoing_webhooks SET status = 'failing', disabled_reason = NULL WHERE id = $1`,
      [created.body.webhook.id],
    );
    expect(await deleteChannel(only.id)).toBe(true);
    const listed = await call<{ webhooks: OutgoingWebhook[] }>(
      owner,
      "GET",
      `/api/servers/${serverId}/outgoing-webhooks`,
    );
    const hook = listed.body.webhooks.find((one) => one.id === created.body.webhook.id);
    expect(hook?.status).toBe("disabled");
    expect(hook?.disabledReason).toBe("The last channel was deleted");
    expect(hook?.channels).toEqual([]);
  });

  it("still broadcasts when the POST fails", async () => {
    vi.mocked(safePost).mockRejectedValue(new Error("endpoint down"));
    expect(
      (await call(owner, "POST", `/api/servers/${serverId}/outgoing-webhooks`, createBody())).status,
    ).toBe(201);

    const viewer = recordingSocket();
    await handleChatMessage(
      { socket: viewer.socket, user: await dbUser(member.id) },
      { type: "join-channel", channelId },
    );
    viewer.received.length = 0;

    await handleChatMessage(
      { socket: recordingSocket().socket, user: await dbUser(owner.id) },
      { type: "message-create", channelId, body: "still going out" },
    );

    expect(
      viewer.received.some((raw) => raw.includes("still going out")),
    ).toBe(true);
    const stored = await getPool().query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM messages WHERE channel_id = $1`,
      [channelId],
    );
    expect(Number(stored.rows[0]!.count)).toBe(1);
    expect(await deliveryCount()).toBe(1);
  });

  it("signs the exact body bytes and dual-signs during rotation", async () => {
    const posts: Array<{ body: string; headers: Record<string, string> }> = [];
    vi.mocked(safePost).mockImplementation(async (_url, options) => {
      posts.push({
        body: String(options.body),
        headers: options.headers ?? {},
      });
      return {
        statusCode: 200,
        headers: {},
        body: Buffer.from("ok"),
        finalUrl: String(_url),
      };
    });

    const created = await call<{ webhook: OutgoingWebhook }>(
      owner,
      "POST",
      `/api/servers/${serverId}/outgoing-webhooks`,
      createBody(),
    );
    expect(created.status).toBe(201);
    const firstSecret = created.body.webhook.signingSecret!;

    const rotated = await call<{ webhook: OutgoingWebhook }>(
      owner,
      "POST",
      `/api/outgoing-webhooks/${created.body.webhook.id}/rotate-secret`,
    );
    expect(rotated.status).toBe(200);
    const newSecret = rotated.body.webhook.signingSecret!;

    await say(owner, channelId, "sign me");
    await waitForSafePost(1);
    expect(posts).toHaveLength(1);

    const { body, headers } = posts[0]!;
    const webhookId = headers["webhook-id"];
    const ts = headers["webhook-timestamp"];
    const sig = headers["webhook-signature"];
    expect(webhookId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(sig.split(" ")).toHaveLength(2);
    expect(verifySignatureHeader(newSecret, webhookId, ts, body, sig)).toBe(
      true,
    );
    expect(verifySignatureHeader(firstSecret, webhookId, ts, body, sig)).toBe(
      true,
    );

    const parsed = JSON.parse(body) as {
      type: string;
      body: string;
      author: { isBot: boolean };
    };
    expect(parsed.type).toBe("message.created");
    expect(parsed.body).toBe("sign me");
    expect(parsed.author.isBot).toBe(false);
  });

  it("still enqueues while the hook is failing, not when it is disabled", async () => {
    const created = await call<{ webhook: OutgoingWebhook }>(
      owner,
      "POST",
      `/api/servers/${serverId}/outgoing-webhooks`,
      createBody(),
    );
    expect(created.status).toBe(201);

    await getPool().query(
      `UPDATE outgoing_webhooks SET status = 'failing' WHERE id = $1`,
      [created.body.webhook.id],
    );
    await say(owner, channelId, "during the retry window");
    expect(await deliveryCount()).toBe(1);

    await getPool().query(
      `UPDATE outgoing_webhooks SET status = 'disabled' WHERE id = $1`,
      [created.body.webhook.id],
    );
    await say(owner, channelId, "after disable");
    expect(await deliveryCount()).toBe(1);
  });

  it("signs webhook-timestamp as send time, not the message time", async () => {
    const posts: Array<{ body: string; headers: Record<string, string> }> = [];
    vi.mocked(safePost).mockImplementation(async (_url, options) => {
      posts.push({
        body: String(options.body),
        headers: options.headers ?? {},
      });
      return {
        statusCode: 200,
        headers: {},
        body: Buffer.from("ok"),
        finalUrl: String(_url),
      };
    });

    expect(
      (await call(owner, "POST", `/api/servers/${serverId}/outgoing-webhooks`, createBody())).status,
    ).toBe(201);

    const createdAt = new Date(Date.now() - 60 * 60_000);
    const before = Math.floor(Date.now() / 1000);
    const inserted = await enqueueOutgoingMessageCreated({
      channelId,
      messageId: "00000000-0000-4000-8000-000000000099",
      authorId: owner.id,
      body: "an hour old",
      createdAt,
      replyToId: null,
    });
    expect(inserted).toBe(1);
    await waitForSafePost(1);
    const after = Math.floor(Date.now() / 1000);
    expect(posts).toHaveLength(1);

    const ts = Number(posts[0]!.headers["webhook-timestamp"]);
    expect(ts).toBeGreaterThanOrEqual(before);
    expect(ts).toBeLessThanOrEqual(after);
    expect(ts).toBeGreaterThan(Math.floor(createdAt.getTime() / 1000) + 50);

    const parsed = JSON.parse(posts[0]!.body) as { timestamp: string };
    expect(Date.parse(parsed.timestamp)).toBe(createdAt.getTime());
  });

  it("does not enqueue when the body is empty", async () => {
    expect(
      (await call(owner, "POST", `/api/servers/${serverId}/outgoing-webhooks`, createBody())).status,
    ).toBe(201);
    const inserted = await enqueueOutgoingMessageCreated({
      channelId,
      messageId: "00000000-0000-4000-8000-000000000001",
      authorId: owner.id,
      body: "   ",
      createdAt: new Date(),
      replyToId: null,
    });
    expect(inserted).toBe(0);
    expect(await deliveryCount()).toBe(0);
  });

  it("paints a character online on the member list only while a hook is active", async () => {
    const minted = await createCharacterAccount({
      label: "caio-presence",
      displayName: "Caio",
    });
    const invite = await createInvite(serverId, owner.id, { maxUses: 1 });
    await redeemInvite(invite.code, minted.user.id);

    const before = await call<{
      members: Array<{ id: string; status?: string; isCharacter?: boolean }>;
    }>(owner, "GET", `/api/servers/${serverId}/members`);
    const caioBefore = before.body.members.find((m) => m.id === minted.user.id);
    expect(caioBefore?.isCharacter).toBe(true);
    expect(caioBefore?.status).toBe("offline");
    expect(
      before.body.members.find((m) => m.id === owner.id)?.status,
    ).toBe("offline");

    const created = await call<{ webhook: OutgoingWebhook }>(
      owner,
      "POST",
      `/api/servers/${serverId}/outgoing-webhooks`,
      createBody({ name: "Caio wake" }),
    );
    expect(created.status).toBe(201);

    const active = await call<{
      members: Array<{ id: string; status?: string }>;
    }>(owner, "GET", `/api/servers/${serverId}/members`);
    expect(
      active.body.members.find((m) => m.id === minted.user.id)?.status,
    ).toBe("online");
    expect(
      active.body.members.find((m) => m.id === owner.id)?.status,
    ).toBe("offline");

    await getPool().query(
      `UPDATE outgoing_webhooks SET status = 'failing' WHERE id = $1`,
      [created.body.webhook.id],
    );
    const failing = await call<{
      members: Array<{ id: string; status?: string }>;
    }>(owner, "GET", `/api/servers/${serverId}/members`);
    expect(
      failing.body.members.find((m) => m.id === minted.user.id)?.status,
    ).toBe("offline");
  });

  describe("forum channels", () => {
    async function forums(enabled: boolean) {
      await setServerFlagOverride("forum_channels", serverId, enabled, {
        kind: "dashboard",
      });
    }

    async function insertPost(
      forumId: string,
      title: string,
      openingMessageId: string | null,
    ): Promise<string> {
      const channel = await getPool().query<{ id: string }>(
        `INSERT INTO channels (server_id, name, type, position, kind, parent_id, thread_root_message_id)
         VALUES ($1, $2, 'thread', 0, 'server', $3, NULL)
         RETURNING id`,
        [serverId, title, forumId],
      );
      const postId = channel.rows[0]!.id;
      await getPool().query(
        `INSERT INTO forum_posts
           (channel_id, forum_id, author_id, opening_message_id, published_at)
         VALUES ($1, $2, $3, $4, CASE WHEN $4::uuid IS NULL THEN NULL ELSE NOW() END)`,
        [postId, forumId, owner.id, openingMessageId],
      );
      return postId;
    }

    async function insertMessage(channelId: string, body: string): Promise<string> {
      const result = await getPool().query<{ id: string }>(
        `INSERT INTO messages (channel_id, author_id, body)
         VALUES ($1, $2, $3) RETURNING id`,
        [channelId, owner.id, body],
      );
      return result.rows[0]!.id;
    }

    async function storedPayloads(): Promise<Array<Record<string, unknown>>> {
      const result = await getPool().query<{ payload: Record<string, unknown> }>(
        `SELECT payload FROM outgoing_webhook_deliveries ORDER BY created_at ASC, id ASC`,
      );
      return result.rows.map((row) => row.payload);
    }

    it("accepts a forum when the flag is on, and rejects a post", async () => {
      await forums(false);
      const forum = await createChannel(serverId, "ajuda", "forum");
      const refused = await call<{
        error: string;
        code: string;
        channels: Array<{ type: string; reason: string }>;
      }>(owner, "POST", `/api/servers/${serverId}/outgoing-webhooks`, createBody({
        channelIds: [forum.id],
      }));
      expect(refused.status).toBe(400);
      expect(refused.body.code).toBe("outgoing_webhook_channels");
      expect(refused.body.error).toContain(
        "#ajuda is a forum, and forum channels are off",
      );
      expect(refused.body.channels).toEqual([
        expect.objectContaining({ type: "forum", reason: "forums_off" }),
      ]);

      await forums(true);
      const created = await call<{ webhook: OutgoingWebhook }>(
        owner,
        "POST",
        `/api/servers/${serverId}/outgoing-webhooks`,
        createBody({ channelIds: [forum.id] }),
      );
      expect(created.status).toBe(201);
      expect(created.body.webhook.channelIds).toEqual([forum.id]);
      expect(created.body.webhook.channels).toEqual([
        { id: forum.id, name: "ajuda" },
      ]);

      const postId = await insertPost(forum.id, "Notebook não liga", null);
      const postRejected = await call<{ error: string }>(
        owner,
        "PATCH",
        `/api/outgoing-webhooks/${created.body.webhook.id}`,
        { channelIds: [forum.id, postId] },
      );
      expect(postRejected.status).toBe(400);
      expect(postRejected.body.error).toContain(
        "#Notebook não liga is a thread, not a text or forum channel",
      );
    });

    it("sends the opening message and a reply for a hook on the forum", async () => {
      await forums(true);
      const forum = await createChannel(serverId, "ajuda", "forum");
      expect(
        (
          await call(
            owner,
            "POST",
            `/api/servers/${serverId}/outgoing-webhooks`,
            createBody({ channelIds: [forum.id] }),
          )
        ).status,
      ).toBe(201);

      const postId = await insertPost(forum.id, "Notebook não liga", null);
      const openingId = await insertMessage(postId, "o que eu tentei");
      expect(
        await enqueueOutgoingMessageCreated({
          channelId: postId,
          messageId: openingId,
          authorId: owner.id,
          body: "o que eu tentei",
          createdAt: new Date(),
          replyToId: null,
        }),
      ).toBe(1);

      await getPool().query(
        `UPDATE forum_posts
            SET opening_message_id = $2, published_at = NOW()
          WHERE channel_id = $1`,
        [postId, openingId],
      );
      await say(owner, postId, "e a fonte?");
      await settleForumBumps();
      expect(await deliveryCount()).toBe(2);

      const rows = await storedPayloads();
      const opening = rows.find((row) => row.body === "o que eu tentei");
      const reply = rows.find((row) => row.body === "e a fonte?");
      expect(opening).toMatchObject({
        type: "message.created",
        channelId: postId,
        channelName: "Notebook não liga",
        forumId: forum.id,
        postTitle: "Notebook não liga",
        isPostStart: true,
      });
      expect(reply).toMatchObject({
        channelId: postId,
        channelName: "Notebook não liga",
        forumId: forum.id,
        postTitle: "Notebook não liga",
        isPostStart: false,
      });
    });

    it("refuses a private forum the manager cannot view, and allows one they can", async () => {
      await forums(true);
      const forum = await createChannel(serverId, "staff", "forum");
      const everyone = await getPool().query<{ id: string }>(
        `SELECT id FROM roles WHERE server_id = $1 AND is_everyone`,
        [serverId],
      );
      // VIEW_CHANNEL is bit 64: denied to @everyone makes the forum private.
      await getPool().query(
        `INSERT INTO channel_overwrites (channel_id, target_type, target_id, allow, deny)
         VALUES ($1, 'role', $2, 0, 64)`,
        [forum.id, everyone.rows[0]!.id],
      );

      const refused = await call<{
        code: string;
        error: string;
        channels: Array<{ id: string; name: string; reason: string }>;
      }>(manager, "POST", `/api/servers/${serverId}/outgoing-webhooks`, createBody({
        channelIds: [forum.id],
      }));
      expect(refused.status).toBe(400);
      expect(refused.body.code).toBe("outgoing_webhook_channels");
      expect(refused.body.channels).toEqual([
        expect.objectContaining({ id: forum.id, reason: "forum_not_visible" }),
      ]);
      // The private name is not echoed back.
      expect(refused.body.error).not.toContain("staff");

      // Adding it to an existing hook is refused the same way.
      const own = await call<{ webhook: OutgoingWebhook }>(
        manager,
        "POST",
        `/api/servers/${serverId}/outgoing-webhooks`,
        createBody(),
      );
      expect(own.status).toBe(201);
      const patched = await call<{ channels: Array<{ reason: string }> }>(
        manager,
        "PATCH",
        `/api/outgoing-webhooks/${own.body.webhook.id}`,
        { channelIds: [channelId, forum.id] },
      );
      expect(patched.status).toBe(400);
      expect(patched.body.channels[0]?.reason).toBe("forum_not_visible");

      // The owner can view it, so the owner can add it.
      const byOwner = await call<{ webhook: OutgoingWebhook }>(
        owner,
        "PATCH",
        `/api/outgoing-webhooks/${own.body.webhook.id}`,
        { channelIds: [channelId, forum.id] },
      );
      expect(byOwner.status).toBe(200);

      // Once on the hook, a manager who still cannot view it may keep it.
      const kept = await call<{ webhook: OutgoingWebhook }>(
        manager,
        "PATCH",
        `/api/outgoing-webhooks/${own.body.webhook.id}`,
        { name: "renamed" },
      );
      expect(kept.status).toBe(200);
      expect(kept.body.webhook.channelIds).toContain(forum.id);

      // A manager granted a view overwrite may add a private forum.
      await getPool().query(
        `INSERT INTO channel_overwrites (channel_id, target_type, target_id, allow, deny)
         VALUES ($1, 'member', $2, 64, 0)`,
        [forum.id, manager.id],
      );
      const allowed = await call<{ webhook: OutgoingWebhook }>(
        manager,
        "POST",
        `/api/servers/${serverId}/outgoing-webhooks`,
        createBody({ channelIds: [forum.id] }),
      );
      expect(allowed.status).toBe(201);
    });

    it("still enqueues a post message when the forum lookup fails", async () => {
      await forums(true);
      const forum = await createChannel(serverId, "ajuda", "forum");
      expect(
        (
          await call(
            owner,
            "POST",
            `/api/servers/${serverId}/outgoing-webhooks`,
            createBody({ channelIds: [forum.id] }),
          )
        ).status,
      ).toBe(201);
      const postId = await insertPost(forum.id, "Notebook não liga", null);
      const messageId = await insertMessage(postId, "o que eu tentei");

      const pool = getPool();
      const realQuery = pool.query.bind(pool) as (...args: unknown[]) => unknown;
      const spy = vi
        .spyOn(pool, "query")
        .mockImplementation(((...args: unknown[]) => {
          const text = typeof args[0] === "string" ? args[0] : "";
          if (text.includes("ORDER BY created_at ASC, id ASC")) {
            return Promise.reject(new Error("forum lookup down"));
          }
          return realQuery(...args);
        }) as never);
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        expect(
          await enqueueOutgoingMessageCreated({
            channelId: postId,
            messageId,
            authorId: owner.id,
            body: "o que eu tentei",
            createdAt: new Date(),
            replyToId: null,
          }),
        ).toBe(1);
        expect(logged).toHaveBeenCalledWith(
          expect.stringContaining("forum metadata lookup failed"),
          expect.any(Error),
        );
      } finally {
        spy.mockRestore();
        logged.mockRestore();
      }
      const rows = await storedPayloads();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ messageId, body: "o que eu tentei" });
      expect(rows[0]).not.toHaveProperty("forumId");
    });

    it("answers isPostStart from the channel lookup when the opening id is set", async () => {
      await forums(true);
      const forum = await createChannel(serverId, "ajuda", "forum");
      await call(
        owner,
        "POST",
        `/api/servers/${serverId}/outgoing-webhooks`,
        createBody({ channelIds: [forum.id] }),
      );
      const postId = await insertPost(forum.id, "Notebook não liga", null);
      const openingId = await insertMessage(postId, "primeira");
      await getPool().query(
        `UPDATE forum_posts SET opening_message_id = $2, published_at = NOW()
          WHERE channel_id = $1`,
        [postId, openingId],
      );
      const replyId = await insertMessage(postId, "resposta");
      const pool = getPool();
      const realQuery = pool.query.bind(pool) as (...args: unknown[]) => unknown;
      const seen: string[] = [];
      const spy = vi.spyOn(pool, "query").mockImplementation(((...args: unknown[]) => {
        seen.push(typeof args[0] === "string" ? args[0] : "");
        return realQuery(...args);
      }) as never);
      try {
        expect(
          await enqueueOutgoingMessageCreated({
            channelId: postId,
            messageId: replyId,
            authorId: owner.id,
            body: "resposta",
            createdAt: new Date(),
            replyToId: null,
          }),
        ).toBe(1);
      } finally {
        spy.mockRestore();
      }
      expect(seen.some((text) => /FROM forum_posts WHERE/.test(text))).toBe(false);
      expect(seen.some((text) => text.includes("ORDER BY created_at ASC"))).toBe(false);
      expect((await storedPayloads())[0]).toMatchObject({ isPostStart: false });
    });

    it("stays quiet while the flag is off, and a saved forum can be kept", async () => {
      await forums(true);
      const forum = await createChannel(serverId, "ajuda", "forum");
      const created = await call<{ webhook: OutgoingWebhook }>(
        owner,
        "POST",
        `/api/servers/${serverId}/outgoing-webhooks`,
        createBody({ channelIds: [forum.id] }),
      );
      expect(created.status).toBe(201);
      const postId = await insertPost(forum.id, "Notebook não liga", null);
      const openingId = await insertMessage(postId, "o que eu tentei");
      await getPool().query(
        `UPDATE forum_posts
            SET opening_message_id = $2, published_at = NOW()
          WHERE channel_id = $1`,
        [postId, openingId],
      );

      await forums(false);
      expect(
        await enqueueOutgoingMessageCreated({
          channelId: postId,
          messageId: "00000000-0000-4000-8000-0000000000c1",
          authorId: owner.id,
          body: "ainda aqui",
          createdAt: new Date(),
          replyToId: null,
        }),
      ).toBe(0);
      expect(await deliveryCount()).toBe(0);

      const kept = await call<{ webhook: OutgoingWebhook }>(
        owner,
        "PATCH",
        `/api/outgoing-webhooks/${created.body.webhook.id}`,
        { channelIds: [forum.id], name: "still ajuda" },
      );
      expect(kept.status).toBe(200);
      expect(kept.body.webhook.channelIds).toEqual([forum.id]);
      expect(kept.body.webhook.name).toBe("still ajuda");

      const other = await createChannel(serverId, "outro", "forum");
      const added = await call<{ error: string }>(
        owner,
        "PATCH",
        `/api/outgoing-webhooks/${created.body.webhook.id}`,
        { channelIds: [forum.id, other.id] },
      );
      expect(added.status).toBe(400);
      expect(added.body.error).toContain("#outro is a forum, and forum channels are off");

      await forums(true);
      expect(
        await enqueueOutgoingMessageCreated({
          channelId: postId,
          messageId: "00000000-0000-4000-8000-0000000000c2",
          authorId: owner.id,
          body: "voltou",
          createdAt: new Date(),
          replyToId: null,
        }),
      ).toBe(1);
      const [row] = await storedPayloads();
      expect(row).toMatchObject({
        forumId: forum.id,
        postTitle: "Notebook não liga",
        isPostStart: false,
        body: "voltou",
      });
    });

    it("does not notify a text hook about a post, and a chat thread has no forum fields", async () => {
      await forums(true);
      expect(
        (
          await call(
            owner,
            "POST",
            `/api/servers/${serverId}/outgoing-webhooks`,
            createBody({ channelIds: [channelId] }),
          )
        ).status,
      ).toBe(201);

      const forum = await createChannel(serverId, "ajuda", "forum");
      const postId = await insertPost(forum.id, "Notebook não liga", null);
      const openingId = await insertMessage(postId, "no fórum");
      expect(
        await enqueueOutgoingMessageCreated({
          channelId: postId,
          messageId: openingId,
          authorId: owner.id,
          body: "no fórum",
          createdAt: new Date(),
          replyToId: null,
        }),
      ).toBe(0);

      const rootId = await insertMessage(channelId, "puxa um fio");
      const thread = await getPool().query<{ id: string }>(
        `INSERT INTO channels (server_id, name, type, position, kind, parent_id, thread_root_message_id)
         VALUES ($1, 'fio', 'thread', 0, 'server', $2, $3)
         RETURNING id`,
        [serverId, channelId, rootId],
      );
      const threadId = thread.rows[0]!.id;
      const replyId = await insertMessage(threadId, "no fio");
      expect(
        await enqueueOutgoingMessageCreated({
          channelId: threadId,
          messageId: replyId,
          authorId: owner.id,
          body: "no fio",
          createdAt: new Date(),
          replyToId: null,
        }),
      ).toBe(1);
      const [row] = await storedPayloads();
      expect(row).toMatchObject({
        channelId: threadId,
        channelName: "fio",
        body: "no fio",
      });
      expect(row).not.toHaveProperty("forumId");
      expect(row).not.toHaveProperty("postTitle");
      expect(row).not.toHaveProperty("isPostStart");
    });

    it("keeps the forum when another channel is deleted, and disables when it was the last", async () => {
      await forums(true);
      const forum = await createChannel(serverId, "ajuda", "forum");
      const created = await call<{ webhook: OutgoingWebhook }>(
        owner,
        "POST",
        `/api/servers/${serverId}/outgoing-webhooks`,
        createBody({ channelIds: [channelId, forum.id] }),
      );
      expect(created.status).toBe(201);

      expect(await deleteChannel(channelId)).toBe(true);
      const kept = await call<{ webhooks: OutgoingWebhook[] }>(
        owner,
        "GET",
        `/api/servers/${serverId}/outgoing-webhooks`,
      );
      expect(kept.body.webhooks[0]?.status).toBe("active");
      expect(kept.body.webhooks[0]?.channelIds).toEqual([forum.id]);

      expect(await deleteChannel(forum.id)).toBe(true);
      const gone = await call<{ webhooks: OutgoingWebhook[] }>(
        owner,
        "GET",
        `/api/servers/${serverId}/outgoing-webhooks`,
      );
      expect(gone.body.webhooks[0]?.status).toBe("disabled");
      expect(gone.body.webhooks[0]?.disabledReason).toBe(
        "The last channel was deleted",
      );
    });

    it("does not enqueue a message on the forum channel itself", async () => {
      await forums(true);
      const forum = await createChannel(serverId, "ajuda", "forum");
      expect(
        (
          await call(
            owner,
            "POST",
            `/api/servers/${serverId}/outgoing-webhooks`,
            createBody({ channelIds: [forum.id] }),
          )
        ).status,
      ).toBe(201);
      expect(
        await enqueueOutgoingMessageCreated({
          channelId: forum.id,
          messageId: "00000000-0000-4000-8000-0000000000c3",
          authorId: owner.id,
          body: "direto no fórum",
          createdAt: new Date(),
          replyToId: null,
        }),
      ).toBe(0);
      expect(await deliveryCount()).toBe(0);
    });
  });
});
