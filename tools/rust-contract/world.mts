/**
 * The database both sides answer from: who exists, what they hold, and rows
 * picked for being awkward to serialize.
 */
import type { Client } from "pg";

export const CAST = [
  "owner",
  "admin",
  "manager",
  "banner",
  "stacked",
  "member",
  "stranger",
  "pending",
  "blocked",
] as const;
export type Person = (typeof CAST)[number];

export const SERVER = "5e000000-0000-4000-8000-000000000001";
/** Nobody here can VIEW, so a cargo's MANAGE_SERVER is worth nothing. */
export const DARK_SERVER = "5e000000-0000-4000-8000-000000000002";
/** No cargos, invites or bans: every list is empty. */
export const EMPTY_SERVER = "5e000000-0000-4000-8000-000000000003";
/** Its owner has no membership row, so nobody at all is in it. */
export const ORPHAN_SERVER = "5e000000-0000-4000-8000-000000000004";
export const NO_SERVER = "5e000000-0000-4000-8000-0000000000ff";

const VIEW = 1n << 6n;
const BITS = {
  everyone: VIEW | (1n << 0n) | (1n << 7n),
  administrator: 1n << 3n,
  manageServer: 1n << 5n,
  banMembers: 1n << 2n,
  kickMembers: 1n << 1n,
};

export async function build(db: Client, ids: Record<Person, string>): Promise<void> {
  const exec = (sql: string, params: unknown[] = []) => db.query(sql, params);
  await exec(
    `UPDATE users SET age_checked_at = NOW(), age_check_passed = TRUE WHERE id = ANY($1::uuid[])`,
    [CAST.filter((who) => who !== "pending" && who !== "blocked").map((who) => ids[who])],
  );
  await exec(`UPDATE users SET age_checked_at = NOW(), age_check_passed = FALSE WHERE id = $1`, [
    ids.blocked,
  ]);

  for (const server of [SERVER, DARK_SERVER, EMPTY_SERVER]) {
    await exec(`INSERT INTO servers (id, name, owner_id) VALUES ($1, 'contrato', $2)`, [
      server,
      ids.owner,
    ]);
    for (const who of CAST.filter((one) => one !== "stranger")) {
      const rank = who === "owner" ? "owner" : who === "admin" ? "admin" : "member";
      await exec(`INSERT INTO server_members (server_id, user_id, role) VALUES ($1, $2, $3)`, [
        server,
        ids[who],
        rank,
      ]);
    }
  }

  await exec(`INSERT INTO servers (id, name, owner_id) VALUES ($1, 'sem ninguém', $2)`, [ORPHAN_SERVER, ids.owner]);

  let next = 0;
  const role = async (
    server: string,
    name: string,
    permissions: bigint,
    options: { key?: string; position?: number; color?: string; to?: Person[] } = {},
  ) => {
    next += 1;
    const id = `c0000000-0000-4000-8000-${String(next).padStart(12, "0")}`;
    await exec(
      `INSERT INTO roles (id, server_id, name, color, hoist, mentionable, permissions, position,
                          is_everyone, system_key, show_badge)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        id,
        server,
        name,
        options.color ?? null,
        next % 2 === 0,
        next % 3 === 0,
        permissions.toString(),
        options.position ?? next,
        options.key === "everyone",
        options.key ?? null,
        next % 4 !== 0,
      ],
    );
    for (const who of options.to ?? []) {
      await exec(`INSERT INTO member_roles (server_id, user_id, role_id) VALUES ($1, $2, $3)`, [
        server,
        ids[who],
        id,
      ]);
    }
  };
  await role(SERVER, "everyone", BITS.everyone, { key: "everyone", position: 0 });
  await role(SERVER, "Admin", BITS.administrator, { key: "admin", color: "#e74c3c", to: ["admin"] });
  await role(SERVER, "Gerência ✨", BITS.manageServer, { to: ["manager", "stacked"] });
  await role(SERVER, "Porteiro", BITS.banMembers, { to: ["banner", "stacked"] });
  // A tie on position, so `name` decides, under the database's own collation.
  await role(SERVER, "ábaco", 0n, { position: 40 });
  await role(SERVER, "Zebra", 0n, { position: 40 });
  await role(SERVER, "abacate", 0n, { position: 40 });
  await role(SERVER, `</script>"'\\ \u2028\t\u0001 👩‍🚀`, (1n << 62n) - 1n, { position: 41 });
  await role(SERVER, "Só expulsa", BITS.kickMembers, { position: 42, to: ["member"] });
  await role(DARK_SERVER, "everyone", 0n, { key: "everyone", position: 0 });
  await role(DARK_SERVER, "Gerente no escuro", BITS.manageServer | BITS.banMembers, {
    to: ["manager"],
  });

  // Microseconds that round up and must not, a whole second, and no limit.
  const invites: [string, number | null, number, string | null, string][] = [
    ["contrato1", null, 0, null, "2026-12-01T10:00:00.123999Z"],
    ["contrato2", 10, 3, "2027-01-01T00:00:00Z", "2026-12-02T10:00:00.999999Z"],
    ["contrato3", 1, 1, "2026-12-03T10:00:00.000500Z", "2026-12-03T10:00:00Z"],
  ];
  for (const [code, maxUses, uses, expires, created] of invites) {
    await exec(
      `INSERT INTO server_invites (server_id, code, created_by, max_uses, uses, expires_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [SERVER, code, ids.owner, maxUses, uses, expires, created],
    );
  }

  const bans: [string, string | null, string | null, string | null, string][] = [
    ["Fulana", "fulana", "0042", "spam", "2026-12-05T01:02:03.004005Z"],
    ["Sem tag", null, null, null, "2026-12-06T01:02:03.456789Z"],
    ["Ünï 🎧", "uni", "9999", 'linha 1\nlinha 2 "aspas"', "2026-12-04T00:00:00Z"],
  ];
  for (const [name, username, discriminator, reason, at] of bans) {
    const { rows } = await exec(
      `INSERT INTO users (clerk_id, display_name, username, discriminator)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [`contract_banned_${name}`, name, username, discriminator],
    );
    await exec(
      `INSERT INTO server_bans (server_id, user_id, banned_by, reason, created_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [SERVER, rows[0].id, ids.owner, reason, at],
    );
  }
}

/** A server of its own for `changed` to take apart. Answers with its cargos. */
export async function buildChanging(db: Client, ids: Record<Person, string>, server: string) {
  await db.query(`INSERT INTO servers (id, name, owner_id) VALUES ($1, 'muda', $2)`, [server, ids.owner]);
  for (const who of ["owner", "admin", "manager", "banner", "stacked", "member"] as const) {
    const rank = who === "owner" || who === "admin" ? who : "member";
    await db.query(`INSERT INTO server_members (server_id, user_id, role) VALUES ($1, $2, $3)`, [server, ids[who], rank]);
  }
  const cargo = async (name: string, permissions: bigint, position: number, key: string | null, to: Person | null) => {
    const { rows } = await db.query(
      `INSERT INTO roles (server_id, name, permissions, position, is_everyone, system_key)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [server, name, permissions.toString(), position, key === "everyone", key],
    );
    const id: string = rows[0].id;
    if (to) await db.query(`INSERT INTO member_roles (server_id, user_id, role_id) VALUES ($1, $2, $3)`, [server, ids[to], id]);
    return id;
  };
  await cargo("everyone", BITS.everyone, 0, "everyone", null);
  await cargo("Admin", BITS.administrator, 9, "admin", "admin");
  await cargo("Porteiro", BITS.banMembers, 2, null, "banner");
  const manager = await cargo("Gerência", BITS.manageServer, 3, null, "manager");
  await db.query(`INSERT INTO server_invites (server_id, code, created_by) VALUES ($1, $2, $3)`, [
    server,
    `muda-${server.slice(-2)}`,
    ids.owner,
  ]);
  return { manager };
}
