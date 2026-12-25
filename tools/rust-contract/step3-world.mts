/**
 * Rows for step 3's cases. Runs after `world.mts` `build`, on the same database,
 * and changes nothing the step 2 cases look at.
 *
 * Every id and timestamp is fixed, so an answer can be written down.
 */
import type { Client } from "pg";
import { DARK_SERVER, SERVER, type Person } from "./world.mts";

/** A community the operator has suspended. */
export const SUSPENDED_SERVER = "5e000000-0000-4000-8000-000000000004";
/** Exactly one default page of audit entries, and more emoji than the limit. */
export const PAGE_SERVER = "5e000000-0000-4000-8000-000000000005";

export const BIG_ID = "9223372036854775000";
export const ABOVE_DOUBLE_ID = "9007199254740993";

export const emojiId = (n: number) => `e0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export async function buildStep3(db: Client, ids: Record<Person, string>): Promise<void> {
  const exec = (sql: string, params: unknown[] = []) => db.query(sql, params);
  for (const [who, id] of Object.entries(ids)) {
    await exec(`UPDATE users SET display_name = $2 WHERE id = $1`, [id, `Conta ${who}`]);
  }
  // Audit entries name the account, never the server's nickname.
  await exec(`UPDATE server_members SET nickname = 'Apelido' WHERE server_id = $1 AND user_id = $2`, [
    SERVER,
    ids.admin,
  ]);

  await exec(
    `INSERT INTO servers (id, name, owner_id, is_community, is_community_suspended)
     VALUES ($1, 'suspenso', $2, TRUE, TRUE)`,
    [SUSPENDED_SERVER, ids.owner],
  );
  await exec(`INSERT INTO servers (id, name, owner_id) VALUES ($1, 'página', $2)`, [PAGE_SERVER, ids.owner]);
  for (const server of [SUSPENDED_SERVER, PAGE_SERVER]) {
    for (const [who, rank] of [["owner", "owner"], ["manager", "member"], ["member", "member"]] as const) {
      await exec(`INSERT INTO server_members (server_id, user_id, role) VALUES ($1, $2, $3)`, [
        server,
        ids[who],
        rank,
      ]);
    }
  }
  const view = 1 << 6;
  const manageServer = 1 << 5;
  for (const [server, n] of [[SUSPENDED_SERVER, 1], [PAGE_SERVER, 2]] as const) {
    const cargo = `c3000000-0000-4000-8000-00000000000${n}`;
    await exec(
      `INSERT INTO roles (server_id, name, permissions, position, is_everyone, system_key)
       VALUES ($1, 'everyone', $2, 0, TRUE, 'everyone')`,
      [server, view],
    );
    await exec(`INSERT INTO roles (id, server_id, name, permissions, position) VALUES ($1, $2, 'Gerência', $3, 1)`, [
      cargo,
      server,
      manageServer,
    ]);
    await exec(`INSERT INTO member_roles (server_id, user_id, role_id) VALUES ($1, $2, $3)`, [
      server,
      ids.manager,
      cargo,
    ]);
  }
  // A timeout takes away speaking, not reading.
  await exec(
    `INSERT INTO member_timeouts (server_id, user_id, issued_by, expires_at)
     VALUES ($1, $2, $3, '2099-01-01T00:00:00Z')`,
    [PAGE_SERVER, ids.manager, ids.owner],
  );

  // A private channel whose overwrites deny and grant. Neither route reads them.
  const channel = "cc000000-0000-4000-8000-000000000001";
  await exec(
    `INSERT INTO channels (id, server_id, name, type, is_private) VALUES ($1, $2, 'segredo', 'text', TRUE)`,
    [channel, SERVER],
  );
  const { rows } = await exec(`SELECT id FROM roles WHERE server_id = $1 AND is_everyone`, [SERVER]);
  await exec(
    `INSERT INTO channel_overwrites (channel_id, target_type, target_id, allow, deny)
     VALUES ($1, 'role', $2, 0, $3), ($1, 'member', $4, $5, 0), ($1, 'member', $6, 0, $5)`,
    [channel, rows[0].id, view, ids.member, view | manageServer, ids.manager],
  );

  const audit = (
    server: string,
    id: string,
    action: string,
    extra: {
      actor?: Person | null;
      targetType?: string;
      targetId?: string;
      reason?: string;
      changes?: string;
      at?: string;
    } = {},
  ) =>
    exec(
      `INSERT INTO audit_log (id, server_id, actor_id, action, target_type, target_id, reason, changes, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`,
      [
        id,
        server,
        extra.actor === null ? null : ids[extra.actor ?? "owner"],
        action,
        extra.targetType ?? null,
        extra.targetId ?? null,
        extra.reason ?? null,
        extra.changes ?? null,
        // Later ids are older here: the order is by id, never by time.
        extra.at ?? new Date(Date.UTC(2026, 11, 1) - Number(BigInt(id) % 100_000n) * 1000).toISOString(),
      ],
    );
  // 1001..1110 on the busy server: 118 with the eight odd ones below.
  for (let id = 1001; id <= 1110; id += 1) {
    await audit(SERVER, String(id), id % 40 === 0 ? "member.ban" : "member.kick", {
      actor: id % 10 === 0 ? "admin" : "owner",
      targetType: "user",
      targetId: ids.member,
    });
  }
  await audit(SERVER, "1111", "role.update", {
    // jsonb keeps these; Node reads them into doubles and writes them back.
    changes: `[{"key":"big","old":9007199254740993,"new":1.50},{"key":"nums","old":1.0,"new":1e400},
      {"new":-0.0,"old":0.1000000000000000055511151231257827,"key":"order"},
      {"key":"keys","new":{"bb":1,"a":2,"10":3,"2":4,"é":5,"Z":6}}]`,
  });
  await audit(SERVER, "1112", "channel.update", { changes: "[]", reason: "" });
  await audit(SERVER, "1113", "server.update", { changes: `{"not":"a list"}` });
  await audit(SERVER, "1114", "message.delete", {
    reason: `</script>"'\\ \u2028\t\u0001 👩‍🚀`,
    at: "2026-12-01T10:00:00.123999Z",
  });
  // A name this version of pqp does not know.
  await audit(SERVER, "1115", "something.retired", { at: "2026-12-01T10:00:00.999999Z" });
  // Whoever did it has deleted their account.
  await audit(SERVER, "1116", "invite.create", { actor: null });
  await audit(SERVER, ABOVE_DOUBLE_ID, "member.unban", { actor: "admin" });
  await audit(SERVER, BIG_ID, "member.unban", { actor: "admin" });

  for (let id = 2001; id <= 2050; id += 1) await audit(PAGE_SERVER, String(id), "member.kick");
  await audit(DARK_SERVER, "1050000", "member.kick");
  await audit(SUSPENDED_SERVER, "3001", "server.update");

  const emoji = (server: string, n: number, name: string, by: Person | null = "owner") =>
    exec(
      `INSERT INTO server_emoji (id, server_id, name, storage_key, created_by, created_at, scan_status)
       VALUES ($1, $2, $3, $4, $5, '2026-12-01T10:00:00.123999Z', $6)`,
      [emojiId(n), server, name, `servers/${server}/emoji/pinned/${n}.png`, by && ids[by], n % 2 ? "pass" : "flagged"],
    );
  // Names that byte order and a locale's order disagree about.
  let n = 0;
  for (const name of ["zebra", "a_b", "ab", "a1", "a_1", "_x", "0zero", "aa"]) {
    await emoji(SERVER, (n += 1), name, name === "ab" ? null : name === "a1" ? "admin" : "owner");
  }
  await emoji(DARK_SERVER, 100, "escuro");
  await emoji(SUSPENDED_SERVER, 101, "suspenso");
  for (let i = 0; i < 60; i += 1) await emoji(PAGE_SERVER, 200 + i, `e${String(i).padStart(2, "0")}`);
}

/** For the server `changed` takes apart: something to read while it changes. */
export async function fillChanging(db: Client, ids: Record<Person, string>, server: string) {
  await db.query(
    `INSERT INTO audit_log (server_id, actor_id, action, created_at)
     VALUES ($1, $2, 'server.update', '2026-12-01T00:00:00Z')`,
    [server, ids.owner],
  );
  await db.query(
    `INSERT INTO server_emoji (server_id, name, storage_key, created_by) VALUES ($1, 'muda', $2, $3)`,
    [server, `servers/${server}/emoji/pinned/muda.png`, ids.owner],
  );
}
