import { spawn } from "node:child_process";
import { createServer as createHttp, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A process killed (SIGKILL) while a sent file is being copied, against a
 * small S3 stand-in that holds the copy's answer back. The next process has to
 * be able to send the same file.
 */
const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;
if (DATABASE_URL) {
  process.env.DATABASE_URL = DATABASE_URL;
}

const { getPool, initDb, closePool } = await import("../db.js");
const { upsertUser } = await import("./users.js");
const { createServer } = await import("./servers.js");
const { createPendingAttachment, sweepPinnedUploads, verifyPendingAttachments } = await import(
  "./attachments.js"
);

const SERVER_DIR = fileURLToPath(new URL("../..", import.meta.url));
const TSX = fileURLToPath(new URL("../../node_modules/.bin/tsx", import.meta.url));
const objects = new Map<string, string>();
/** What a copy does before the process waiting for it dies. */
let stall: "before" | "after" | null = null;
let onStalled = () => {};

describeDb("killed while copying", () => {
  let storage: Server;

  beforeAll(async () => {
    storage = createHttp((req, res) => {
      const key = decodeURIComponent(new URL(req.url!, "http://s3").pathname).replace("/bucket/", "");
      const source = req.headers["x-amz-copy-source"];
      if (typeof source === "string") {
        const body = objects.get(decodeURIComponent(source).replace("/bucket/", ""));
        if (stall !== "before") {
          objects.set(key, body!);
        }
        if (stall) {
          onStalled();
          return;
        }
      } else if (req.method === "DELETE") {
        objects.delete(key);
      } else {
        const body = objects.get(key);
        res.writeHead(body === undefined ? 404 : 200, {
          "content-type": "image/png",
          "content-length": body?.length ?? 0,
        });
        res.end();
        return;
      }
      res.end("<ok/>");
    });
    await new Promise<void>((done) => storage.listen(0, "127.0.0.1", done));
    vi.stubEnv("S3_ENDPOINT", `http://127.0.0.1:${(storage.address() as AddressInfo).port}`);
    vi.stubEnv("S3_BUCKET", "bucket");
    vi.stubEnv("S3_ACCESS_KEY_ID", "key");
    vi.stubEnv("S3_SECRET_ACCESS_KEY", "secret");
    vi.stubEnv("S3_FORCE_PATH_STYLE", "true");
    vi.stubEnv("ATTACHMENT_PIN_COPY", "true");
    vi.stubEnv("CONTENT_SCAN_PROVIDER", "");
    await initDb();
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    storage.closeAllConnections();
    storage.close();
    await closePool();
  });

  beforeEach(async () => {
    objects.clear();
    await getPool().query(`TRUNCATE users, attachment_upload_cleanup RESTART IDENTITY CASCADE`);
  });

  it.each(["before", "after"] as const)("%s the copy lands, the file can still be sent", async (when) => {
    const user = await upsertUser({ clerkId: "s", displayName: "S", avatarUrl: null });
    const channelId = (await createServer("Hall", user.id)).channels.find((c) => c.type === "text")!.id;
    const { attachment } = await createPendingAttachment({
      channelId,
      uploaderId: user.id,
      filename: "a.png",
      contentType: "image/png",
      byteSize: 4,
    });
    objects.set(attachment.storage_key!, "good");

    stall = when;
    const stalled = new Promise<void>((resolve) => {
      onStalled = resolve;
    });
    const log: string[] = [];
    const child = spawn(
      TSX,
      [
        "--eval",
        `import("./src/services/attachments.ts").then((m) =>
           m.verifyPendingAttachments("${channelId}", "${user.id}", ["${attachment.id}"]))`,
      ],
      { cwd: SERVER_DIR, env: process.env, detached: true },
    );
    child.stderr.on("data", (chunk: Buffer) => log.push(chunk.toString()));
    const gone = new Promise<void>((resolve) => child.on("exit", () => resolve()));
    await Promise.race([
      stalled,
      gone.then(() => Promise.reject(new Error(`exited early:\n${log.join("")}`))),
    ]);
    process.kill(-child.pid!, "SIGKILL");
    await gone;
    stall = null;

    const [sent] = await verifyPendingAttachments(channelId, user.id, [attachment.id]);
    expect(sent?.byteSize).toBe(4);
    expect(sent!.row.storage_key).not.toBe(attachment.storage_key);
    await getPool().query(`UPDATE attachment_upload_cleanup SET delete_after = NOW() - INTERVAL '1 minute'`);
    await sweepPinnedUploads();
    expect([...objects]).toEqual([[sent!.row.storage_key, "good"]]);
  }, 60_000);
});
