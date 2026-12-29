import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Permission } from "@pqp/shared";

/**
 * An invite made in a call lands on that call, and only for somebody who may
 * enter it. On a real database, because every rule here is a row somewhere:
 * the channel's server, its type, its overwrites, the new membership.
 */

const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const describeDb = DATABASE_URL ? describe : describe.skip;

if (DATABASE_URL) {
  process.env.DATABASE_URL = DATABASE_URL;
}

const { getPool, initDb, closePool } = await import("../db.js");
const { upsertUser } = await import("./users.js");
const { createServer, createChannel } = await import("./servers.js");
const { upsertChannelOverwrite } = await import("./roles.js");
const {
  createInvite,
  getInviteByCode,
  getPublicInvitePreview,
  listInvites,
  mapInvite,
  redeemInvite,
} = await import("./invites.js");

describeDb("an invite made in a call", () => {
  let owner: string;
  let friend: string;
  let serverId: string;
  let lobby: string;

  const user = async (clerkId: string) =>
    (await upsertUser({ clerkId, displayName: clerkId, avatarUrl: null })).id;
  const everyone = async () =>
    (
      await getPool().query<{ id: string }>(
        `SELECT id FROM roles WHERE server_id = $1 AND is_everyone`,
        [serverId],
      )
    ).rows[0]!.id;
  const deny = async (channelId: string, bit: bigint) =>
    upsertChannelOverwrite(channelId, serverId, "role", await everyone(), 0n, bit);

  beforeAll(async () => {
    await initDb();
  });

  beforeEach(async () => {
    await getPool().query(`TRUNCATE users, servers RESTART IDENTITY CASCADE`);
    owner = await user("clerk-owner");
    friend = await user("clerk-friend");
    serverId = (await createServer("Sala", owner)).server.id;
    lobby = (await createChannel(serverId, "Papo", "voice")).id;
  });

  afterAll(async () => {
    await closePool();
  });

  it("tells whoever joins which call it was, new or already a member", async () => {
    const { code } = await createInvite(serverId, owner, { channelId: lobby });
    expect(await redeemInvite(code, friend)).toEqual({
      serverId,
      serverName: "Sala",
      channelId: lobby,
    });
    expect((await redeemInvite(code, friend)).channelId).toBe(lobby);
    // And the second time did not burn a use.
    expect((await getInviteByCode(code))!.uses).toBe(1);
  });

  it("answers an ordinary invite exactly as before", async () => {
    const { code } = await createInvite(serverId, owner);
    expect(await redeemInvite(code, friend)).toEqual({ serverId, serverName: "Sala" });
  });

  it("drops a channel of another server, a text channel and one that is not there", async () => {
    const other = (await createServer("Outra", owner)).server.id;
    const theirs = (await createChannel(other, "Voz", "voice")).id;
    const text = (await createChannel(serverId, "papo", "text")).id;
    for (const channelId of [theirs, text, "00000000-0000-4000-8000-000000000000"]) {
      const invite = await createInvite(serverId, owner, { channelId });
      const stored = await getPool().query(
        `SELECT channel_id FROM server_invites WHERE id = $1`,
        [invite.id],
      );
      expect(stored.rows[0].channel_id).toBeNull();
      expect(await redeemInvite(invite.code, friend)).not.toHaveProperty("channelId");
    }
  });

  it("does not let a member name a channel hidden from them", async () => {
    await deny(lobby, Permission.VIEW_CHANNEL);
    const plain = await createInvite(serverId, owner);
    await redeemInvite(plain.code, friend);
    const { code } = await createInvite(serverId, friend, { channelId: lobby });
    expect(await redeemInvite(code, owner)).not.toHaveProperty("channelId");
  });

  it.each([
    ["see", Permission.VIEW_CHANNEL],
    ["enter", Permission.CONNECT],
  ])("joins without the channel when the friend may not %s it", async (_name, bit) => {
    const { code } = await createInvite(serverId, owner, { channelId: lobby });
    await deny(lobby, bit);
    expect(await redeemInvite(code, friend)).toEqual({ serverId, serverName: "Sala" });
    // The owner still may, so the same link still takes them there.
    expect((await redeemInvite(code, owner)).channelId).toBe(lobby);
  });

  it("still joins after the channel is deleted", async () => {
    const { code } = await createInvite(serverId, owner, { channelId: lobby });
    await getPool().query(`DELETE FROM channels WHERE id = $1`, [lobby]);
    expect(await redeemInvite(code, friend)).toEqual({ serverId, serverName: "Sala" });
  });

  it("says nothing about the channel in either preview or in the list", async () => {
    const { code } = await createInvite(serverId, owner, { channelId: lobby });
    const said = JSON.stringify([
      await getPublicInvitePreview(code),
      mapInvite((await getInviteByCode(code))!),
      (await listInvites(serverId)).map(mapInvite),
    ]);
    expect(said).not.toContain(lobby);
    expect(said).not.toContain("Papo");
    expect(said.toLowerCase()).not.toContain("channel");
  });
});
