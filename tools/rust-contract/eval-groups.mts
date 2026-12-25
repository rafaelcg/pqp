/**
 * The groups of endpoints `eval.mts` can judge: what to ask, as whom, and the
 * rows to ask about. A new group is a new entry here, plus its cases in
 * `cases.mts` and its planted bugs in `mutants.mts`.
 */
import type { Client } from "pg";
import { mint } from "./clerk.mts";

export interface Ask {
  path: string;
  /** A session token's subject. */
  who: string;
  status: number;
}
export interface Group {
  name: string;
  /** Its switch, as an environment variable. */
  flag: string;
  /** Everybody who has to have an account. Node creates them. */
  people: string[];
  build(db: Client, ids: Map<string, string>): Promise<void>;
  asks: Ask[];
  /** Printed under the scorecard. */
  proves: string;
}

/** Signed like Clerk's and good for a day: a run is longer than Clerk's minute. */
export const tokenOf = (who: string) =>
  mint({ sub: who, exp: Math.floor(Date.now() / 1000) + 86_400 });

const HALL = "5e000000-0000-4000-8000-0000000000e0";
const members = Array.from({ length: 40 }, (_, i) => `user_eval_member_${i}`);
const staff = Array.from({ length: 8 }, (_, i) => `user_eval_staff_${i}`);
const strangers = ["user_eval_stranger_0", "user_eval_stranger_1"];
const path = (list: string) => `/api/servers/${HALL}/${list}`;

const settings: Group = {
  name: "settings",
  flag: "RUST_SERVER_SETTINGS",
  people: ["user_eval_owner", ...staff, ...members, ...strangers],
  /** A busy server among many: 25 cargos, 30 invites, 100 bans, 5,000 members. */
  async build(db, ids) {
    const id = (who: string) => ids.get(who)!;
    await db.query(`UPDATE users SET age_checked_at = NOW(), age_check_passed = TRUE`);
    await db.query(
      `INSERT INTO users (clerk_id, display_name, username, discriminator, age_checked_at, age_check_passed)
       SELECT 'user_bulk_' || n, 'Pessoa ' || n, 'pessoa' || n, lpad((n % 10000)::text, 4, '0'), NOW(), TRUE
         FROM generate_series(1, 20000) n`,
    );
    await db.query(
      `INSERT INTO servers (id, name, owner_id)
       SELECT ('5e000000-0000-4000-9000-' || lpad(n::text, 12, '0'))::uuid, 'Servidor ' || n, $1
         FROM generate_series(1, 400) n`,
      [id("user_eval_owner")],
    );
    await db.query(`INSERT INTO servers (id, name, owner_id) VALUES ($1, 'Avaliação', $2)`, [HALL, id("user_eval_owner")]);
    await db.query(
      `INSERT INTO server_members (server_id, user_id, role)
       SELECT s.id, u.id, 'member'
         FROM (SELECT id, row_number() OVER (ORDER BY id) AS n FROM servers WHERE id <> $1) s
         JOIN (SELECT id, row_number() OVER (ORDER BY id) AS n FROM users WHERE clerk_id LIKE 'user_bulk_%') u
           ON u.n % 400 = s.n - 1
       UNION ALL
       (SELECT $1, id, 'member' FROM users WHERE clerk_id LIKE 'user_bulk_%' ORDER BY id LIMIT 5000)`,
      [HALL],
    );
    for (const who of ["user_eval_owner", ...staff, ...members]) {
      const rank = who === "user_eval_owner" ? "owner" : "member";
      await db.query(`INSERT INTO server_members (server_id, user_id, role) VALUES ($1, $2, $3)`, [HALL, id(who), rank]);
    }
    const everyone = (1 << 6) | 1 | (1 << 7);
    const manage = (1 << 5) | (1 << 2);
    await db.query(
      `INSERT INTO roles (id, server_id, name, color, hoist, mentionable, permissions, position, is_everyone, system_key)
       SELECT ('c0000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, $1,
              CASE n WHEN 0 THEN 'everyone' ELSE 'Cargo ' || n END, '#e74c3c', n % 2 = 0, n % 3 = 0,
              CASE n WHEN 0 THEN $2::bigint WHEN 1 THEN $3::bigint ELSE 0 END, n, n = 0,
              CASE n WHEN 0 THEN 'everyone' END
         FROM generate_series(0, 24) n`,
      [HALL, everyone, manage],
    );
    await db.query(
      `INSERT INTO member_roles (server_id, user_id, role_id)
       SELECT $1, u.id, r.id FROM users u CROSS JOIN roles r
        WHERE r.server_id = $1 AND ((u.clerk_id LIKE 'user_eval_staff_%' AND r.position IN (1, 5))
           OR (u.clerk_id LIKE 'user_eval_member_%' AND r.position IN (6, 9, 12)))`,
      [HALL],
    );
    await db.query(
      `INSERT INTO server_invites (server_id, code, created_by, max_uses, uses, expires_at, created_at)
       SELECT $1, 'aval' || n, $2, CASE WHEN n % 2 = 0 THEN 10 END, n % 7, NULL, '2026-12-01'::timestamptz + n * interval '1 hour'
         FROM generate_series(1, 30) n`,
      [HALL, id("user_eval_owner")],
    );
    await db.query(
      `INSERT INTO server_bans (server_id, user_id, banned_by, reason, created_at)
       SELECT $1, id, $2, 'motivo de costume, por extenso', '2026-12-01'::timestamptz + row_number() OVER (ORDER BY id) * interval '1 minute'
         FROM users WHERE clerk_id LIKE 'user_bulk_%' ORDER BY id DESC LIMIT 100`,
      [HALL, id("user_eval_owner")],
    );
  },
  // Half are people opening the cargos, a third staff in the settings, and one
  // in six is refused.
  asks: [
    ...members.map((who) => ({ path: path("roles"), who, status: 200 })),
    ...staff.flatMap((who) => [
      { path: path("invites"), who, status: 200 },
      { path: path("bans"), who, status: 200 },
      { path: path("roles"), who, status: 200 },
    ]),
    ...members.slice(0, 5).flatMap((who) => [
      { path: path("invites"), who, status: 403 },
      { path: path("bans"), who, status: 403 },
    ]),
    ...strangers.map((who) => ({ path: path("roles"), who, status: 404 })),
  ],
  proves:
    "Three reads out of several hundred routes, among the least used and the simplest. It shows that\n" +
    "Rust can check a token, a member and their permissions, and answer the same bytes. It says nothing\n" +
    "about writes, messages, sockets, voice, presence, memory with thousands of people connected, or how\n" +
    "the whole backend would compare.",
};

export const GROUPS: Record<string, Group> = { settings };
