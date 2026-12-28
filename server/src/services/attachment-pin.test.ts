import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `attachment_pin_copy`: what was checked at send is what stays. Storage is a
 * map of key to bytes, so a test can write to the upload key at any moment,
 * which is what a still-valid upload URL allows.
 */
const bucket = vi.hoisted(() => ({
  objects: new Map<string, string>(),
  copies: 0,
  failCopy: false,
  failDelete: false,
  onScan: () => {},
  scanned: [] as string[],
}));

vi.mock("../lib/s3.js", () => ({
  isStorageConfigured: () => true,
  presignPut: (key: string) => `https://storage.test/${key}`,
  presignGet: (key: string) => `https://storage.test/${key}`,
  headObject: async (key: string) => {
    const body = bucket.objects.get(key);
    return body === undefined ? null : { contentType: "image/png", contentLength: body.length };
  },
  copyObject: async (from: string, to: string) => {
    bucket.copies += 1;
    const body = bucket.objects.get(from);
    if (body === undefined) {
      throw new Error("no such object");
    }
    // Landed, but the answer never came: the worst kind of failure.
    bucket.objects.set(to, body);
    if (bucket.failCopy) {
      throw new Error("timed out");
    }
  },
  deleteObject: async (key: string) => {
    if (bucket.failDelete) {
      throw new Error("storage unreachable");
    }
    bucket.objects.delete(key);
  },
}));

vi.mock("./content-scan.js", async (original) => ({
  ...(await original<typeof import("./content-scan.js")>()),
  isContentScanConfigured: () => true,
  scanImage: async ({ imageUrl }: { imageUrl: string }) => {
    const body = bucket.objects.get(imageUrl.replace("https://storage.test/", "")) ?? "";
    bucket.scanned.push(body);
    bucket.onScan();
    const bad = body.startsWith("bad");
    return {
      status: bad ? "rejected" : "clean",
      provider: "test",
      score: bad ? 1 : 0,
      labels: bad ? ["gore"] : [],
      illegal: false,
    };
  },
}));

const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;
if (DATABASE_URL) {
  process.env.DATABASE_URL = DATABASE_URL;
}

const { getPool, initDb, closePool } = await import("../db.js");
const { upsertUser } = await import("./users.js");
const { createServer } = await import("./servers.js");
const { createMessage } = await import("./messages.js");
const {
  attachmentPinMetrics,
  claimAttachments,
  createPendingAttachment,
  sweepOrphanedAttachments,
  sweepPinnedUploads,
  verifyPendingAttachments,
} = await import("./attachments.js");

describeDb("the copy made at send", () => {
  let sender: Awaited<ReturnType<typeof upsertUser>>;
  let channelId: string;

  beforeAll(async () => {
    await initDb();
  });

  afterAll(async () => {
    await closePool();
  });

  beforeEach(async () => {
    vi.stubEnv("ATTACHMENT_PIN_COPY", "true");
    bucket.objects.clear();
    bucket.copies = 0;
    bucket.failCopy = false;
    bucket.failDelete = false;
    bucket.onScan = () => {};
    bucket.scanned.length = 0;
    await getPool().query(
      `TRUNCATE users, attachment_upload_cleanup RESTART IDENTITY CASCADE`,
    );
    sender = await upsertUser({ clerkId: "s", displayName: "S", avatarUrl: null });
    channelId = (await createServer("Hall", sender.id)).channels.find((c) => c.type === "text")!.id;
    return () => vi.unstubAllEnvs();
  });

  async function upload(body: string) {
    const { attachment } = await createPendingAttachment({
      channelId,
      uploaderId: sender.id,
      filename: "a.png",
      contentType: "image/png",
      byteSize: body.length,
    });
    bucket.objects.set(attachment.storage_key!, body);
    return { id: attachment.id, uploadKey: attachment.storage_key! };
  }

  const verify = (id: string) => verifyPendingAttachments(channelId, sender.id, [id]);

  const send = (id: string) => createMessage(channelId, sender, "look", undefined, [id]);

  const row = async (id: string) =>
    (
      await getPool().query<{
        storage_key: string;
        message_id: string | null;
        quarantined_at: Date | null;
      }>(`SELECT storage_key, message_id, quarantined_at FROM message_attachments WHERE id = $1`, [id])
    ).rows[0]!;

  async function hourLater() {
    await getPool().query(
      `UPDATE attachment_upload_cleanup SET delete_after = delete_after - INTERVAL '61 minutes'`,
    );
    return sweepPinnedUploads();
  }

  it("replacing the upload, during the check or after it, changes nothing that was sent", async () => {
    const file = await upload("good");
    bucket.onScan = () => bucket.objects.set(file.uploadKey, "swap");
    await send(file.id);
    const sent = await row(file.id);
    expect(sent.message_id).not.toBeNull();
    expect(sent.storage_key).not.toBe(file.uploadKey);
    expect(bucket.scanned).toEqual(["good"]);
    expect(bucket.objects.get(sent.storage_key)).toBe("good");

    expect(await hourLater()).toBe(1);
    expect([...bucket.objects.keys()]).toEqual([sent.storage_key]);
  });

  it("off, the row keeps the upload and nothing is copied", async () => {
    vi.stubEnv("ATTACHMENT_PIN_COPY", "false");
    const file = await upload("good");
    await send(file.id);
    expect((await row(file.id)).storage_key).toBe(file.uploadKey);
    expect(bucket.copies).toBe(0);
  });

  it("refuses the file when the copy fails, and the next try works", async () => {
    const refusedBefore = attachmentPinMetrics().refused;
    const file = await upload("good");
    bucket.failCopy = true;
    expect(await verify(file.id)).toEqual([]);
    expect(await row(file.id)).toMatchObject({ storage_key: file.uploadKey, message_id: null });
    expect(attachmentPinMetrics().refused).toBe(refusedBefore + 1);

    bucket.failCopy = false;
    await send(file.id);
    const sent = await row(file.id);
    expect(sent.message_id).not.toBeNull();
    // The first copy, which landed late, and the upload both go.
    expect(bucket.objects.size).toBe(3);
    await hourLater();
    expect([...bucket.objects.keys()]).toEqual([sent.storage_key]);
  });

  it("a failed copy sent again with the flag off keeps its object", async () => {
    const file = await upload("good");
    bucket.failCopy = true;
    await verify(file.id);
    vi.stubEnv("ATTACHMENT_PIN_COPY", "false");
    await send(file.id);
    await hourLater();
    expect(bucket.objects.get((await row(file.id)).storage_key)).toBe("good");
  });

  it("quarantine holds the bytes that were refused", async () => {
    const file = await upload("bad!");
    expect(await verify(file.id)).toEqual([]);
    bucket.objects.set(file.uploadKey, "fine");
    await hourLater();
    const held = await row(file.id);
    expect(held.quarantined_at).not.toBeNull();
    expect([...bucket.objects]).toEqual([[held.storage_key, "bad!"]]);
  });

  it("an attachment checked under one key is not claimed under another", async () => {
    vi.stubEnv("ATTACHMENT_PIN_COPY", "false");
    const file = await upload("good");
    const checked = await verify(file.id);
    vi.stubEnv("ATTACHMENT_PIN_COPY", "true");
    await verify(file.id);
    const message = await getPool().query<{ id: string }>(
      `INSERT INTO messages (channel_id, author_id, body) VALUES ($1, $2, 'x') RETURNING id`,
      [channelId, sender.id],
    );
    const client = await getPool().connect();
    try {
      expect(await claimAttachments(client, message.rows[0]!.id, checked)).toEqual([]);
    } finally {
      client.release();
    }
  });

  it("two sends of one file post one copy and leave no other", async () => {
    const file = await upload("good");
    await Promise.all([send(file.id), send(file.id)]);
    const sent = await row(file.id);
    expect(sent.message_id).not.toBeNull();
    await hourLater();
    expect([...bucket.objects.keys()]).toEqual([sent.storage_key]);
  });

  it("a send that never happened leaves nothing behind", async () => {
    const file = await upload("good");
    await verify(file.id);
    await verify(file.id);
    expect(bucket.copies).toBe(1);
    await getPool().query(`UPDATE message_attachments SET created_at = NOW() - INTERVAL '2 hours'`);
    await sweepOrphanedAttachments();
    await hourLater();
    expect(bucket.objects.size).toBe(0);
  });

  it("an upload that could not be deleted is tried again", async () => {
    const file = await upload("good");
    await send(file.id);
    bucket.failDelete = true;
    expect(await hourLater()).toBe(0);
    bucket.failDelete = false;
    expect(await sweepPinnedUploads()).toBe(1);
  });

  it("a voice note keeps its details on the copy", async () => {
    const file = await upload("good");
    await getPool().query(
      `INSERT INTO message_attachment_voice (attachment_id, duration_ms, waveform) VALUES ($1, 3000, 'AAAA')`,
      [file.id],
    );
    const [note] = await verify(file.id);
    expect(note!.row).toMatchObject({ voice_duration_ms: 3000 });
    expect(note!.row.storage_key).toBe((await row(file.id)).storage_key);
    expect(note!.row.storage_key).not.toBe(file.uploadKey);
  });
});
