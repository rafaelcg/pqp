import {
  JAM_BETA_ERRORS,
  JAM_BETA_INSTRUMENTS,
  computePermissions,
  hasPermission,
  Permission,
  type JamBetaEntry,
  type JamBetaInstrument,
  type JamBetaKind,
  type JamBetaServer,
  type JamBetaState,
} from "@pqp/shared";
import { getPool } from "../db.js";
import { isEnabled } from "../lib/flags.js";
import { HttpError } from "../lib/http.js";
import { jamTeaserEnabled } from "../lib/jam-public-config.js";
import { logEvent } from "../lib/log.js";
import { approveJamBetaRequests } from "./jam-beta-approval.js";
import { noteJamFunnel } from "./jam-funnel.js";
import { memberHasPermission } from "./permissions.js";
import { getMemberRole } from "./users.js";

/**
 * The Jam beta list (`docs/JAM_BETA.md`). Behind the global runtime flag
 * `jam_teaser`, read per request.
 *
 * NOTHING HERE TURNS JAM ON. A row is a person saying what they play and, if
 * they run a server, which one. Jam is switched on by hand per server
 * (`jam_channels`), and the operator reads this list to choose where.
 */

/** Beta is on for a server when Jam channels are (`jam_channels`, per server). */
function jamOnFor(serverId: string): boolean {
  return isEnabled("jam_channels", { serverId });
}

interface EntryRow {
  kind: JamBetaKind;
  instruments: JamBetaInstrument[];
  server_id: string | null;
  server_name: string | null;
  ref: string | null;
  created_at: Date;
  updated_at: Date;
}

function toEntry(row: EntryRow): JamBetaEntry {
  return {
    kind: row.kind,
    instruments: row.instruments,
    serverId: row.server_id,
    serverName: row.server_name,
    ref: row.ref,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

const ENTRY_SELECT = `SELECT b.kind, b.instruments, b.server_id, s.name AS server_name,
        b.ref, b.created_at, b.updated_at
   FROM jam_beta_signups b
   LEFT JOIN servers s ON s.id = b.server_id`;

async function readEntry(userId: string): Promise<JamBetaEntry | null> {
  const result = await getPool().query<EntryRow>(`${ENTRY_SELECT} WHERE b.user_id = $1`, [userId]);
  const row = result.rows[0];
  return row ? toEntry(row) : null;
}

/**
 * Who may ASK for a server: the owner, or anybody holding MANAGE_CHANNELS or
 * MANAGE_SERVER there. Whoever creates the channel is the person asking, and
 * everybody else registers interest, which is counted and never acted on.
 */
async function canRequestFor(serverId: string, userId: string): Promise<boolean> {
  const role = await getMemberRole(serverId, userId);
  if (!role) {
    return false;
  }
  if (role === "owner" || role === "admin") {
    return true;
  }
  return (
    (await memberHasPermission(serverId, userId, Permission.MANAGE_CHANNELS)) ||
    (await memberHasPermission(serverId, userId, Permission.MANAGE_SERVER))
  );
}

/** Memberships read for one answer. A person in more servers than this is a bot, and is asked about the first ones. */
const MEMBERSHIP_LIMIT = 300;
interface Membership {
  id: string;
  name: string;
  owner: boolean;
  rank: "owner" | "admin" | "member";
  holdsCargo: boolean;
}

async function memberships(userId: string): Promise<Membership[]> {
  const result = await getPool().query<{
    id: string;
    name: string;
    owner: boolean;
    role: "owner" | "admin" | "member";
    holds_cargo: boolean;
  }>(
    `SELECT s.id, s.name, (s.owner_id = $1) AS owner, sm.role,
            EXISTS (SELECT 1
                      FROM member_roles mr
                      JOIN roles r ON r.id = mr.role_id AND r.server_id = mr.server_id
                     WHERE mr.server_id = s.id AND mr.user_id = $1
                       AND NOT r.is_everyone) AS holds_cargo
       FROM server_members sm
       JOIN servers s ON s.id = sm.server_id
      WHERE sm.user_id = $1
      ORDER BY (s.owner_id = $1) DESC, lower(s.name), s.id
      LIMIT ${MEMBERSHIP_LIMIT}`,
    [userId],
  );
  return result.rows.map((row) => ({
    id: row.id,
    name: row.name,
    owner: row.owner,
    rank: row.role,
    holdsCargo: row.holds_cargo,
  }));
}

/** The owner, or an admin by rank: may ask without looking at any cargo. */
function isStaffRank(server: Membership): boolean {
  return server.owner || server.rank === "owner" || server.rank === "admin";
}

/**
 * Which of these servers does the account manage through a cargo? One read of
 * the roles of all of them and the same pure arithmetic as everywhere else
 * (`computePermissions`: @everyone plus the held cargos, Administrator is
 * everything, and without VIEW_CHANNEL nothing), so a rule changed there changes
 * here. `canRequestFor` stays the answer for the write, one server at a time.
 */
async function managingThroughCargo(userId: string, serverIds: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>();
  if (serverIds.length === 0) {
    return out;
  }
  const result = await getPool().query<{
    server_id: string;
    permissions: string;
    is_everyone: boolean;
    held: boolean;
  }>(
    `SELECT r.server_id, r.permissions::text AS permissions, r.is_everyone,
            (mr.user_id IS NOT NULL) AS held
       FROM roles r
       LEFT JOIN member_roles mr
         ON mr.role_id = r.id AND mr.server_id = r.server_id AND mr.user_id = $1
      WHERE r.server_id = ANY($2::uuid[])`,
    [userId, [...serverIds]],
  );
  const everyone = new Map<string, bigint>();
  const held = new Map<string, bigint[]>();
  for (const row of result.rows) {
    const bits = BigInt(row.permissions);
    if (row.is_everyone) {
      everyone.set(row.server_id, bits);
    } else if (row.held) {
      held.set(row.server_id, [...(held.get(row.server_id) ?? []), bits]);
    }
  }
  for (const id of serverIds) {
    const perms = computePermissions({
      isOwner: false,
      everyonePermissions: everyone.get(id) ?? 0n,
      rolePermissions: held.get(id) ?? [],
      roleOverwrites: [],
    });
    if (hasPermission(perms, Permission.MANAGE_CHANNELS) || hasPermission(perms, Permission.MANAGE_SERVER)) {
      out.add(id);
    }
  }
  return out;
}

/**
 * `GET /api/jam-beta`: the caller's own row and what the second question may
 * name. With the flag off it answers `enabled: false` and nothing else, and
 * reads nothing.
 */
export async function getJamBetaState(userId: string): Promise<JamBetaState> {
  if (!jamTeaserEnabled()) {
    return { enabled: false, entry: null, servers: [], inBetaServer: false };
  }
  const [entry, mine] = await Promise.all([readEntry(userId), memberships(userId)]);
  const inBetaServer = mine.some((server) => jamOnFor(server.id));
  const servers: JamBetaServer[] = [];
  // Cargo holders are resolved together, in one read, not one permission lookup per server.
  const viaCargo = await managingThroughCargo(
    userId,
    mine.filter((server) => !jamOnFor(server.id) && !isStaffRank(server) && server.holdsCargo).map((server) => server.id),
  );
  for (const server of mine) {
    if (jamOnFor(server.id)) {
      continue;
    }
    if (isStaffRank(server) || viaCargo.has(server.id)) {
      servers.push({ id: server.id, name: server.name });
    }
  }
  return { enabled: true, entry, servers, inBetaServer };
}

/**
 * `POST /api/jam-beta`. One row per account: a second submit replaces the
 * answers (a person who picked the wrong instrument, or changed their mind
 * about the server). `kind` is decided here, from the caller's permissions.
 *
 * `ref` keeps the FIRST tag the row ever had, like the acquisition record: the
 * question the operator asks is which door found the person.
 */
export async function joinJamBeta(
  userId: string,
  input: {
    instruments: readonly JamBetaInstrument[];
    serverId: string | null;
    ref: string | null;
  },
): Promise<JamBetaEntry> {
  if (!jamTeaserEnabled()) {
    throw new HttpError(404, "Not found");
  }
  let kind: JamBetaKind = "interest";
  if (input.serverId) {
    // A server the caller is not in is the same 404 as one that does not exist.
    if (!(await getMemberRole(input.serverId, userId))) {
      throw new HttpError(404, "Server not found");
    }
    if (!(await canRequestFor(input.serverId, userId))) {
      throw new HttpError(403, JAM_BETA_ERRORS.notAllowed);
    }
    if (jamOnFor(input.serverId)) {
      throw new HttpError(409, JAM_BETA_ERRORS.alreadyOn);
    }
    kind = "request";
  }
  // ONE statement: the write and the row the answer is built from (with the server's name), so a
  // database that goes away after the commit cannot report a signup that happened as one that did not.
  const result = await getPool().query<EntryRow & { inserted: boolean }>(
    `WITH w AS (
       INSERT INTO jam_beta_signups (user_id, kind, instruments, server_id, ref)
       VALUES ($1, $2, $3::text[], $4, $5)
       ON CONFLICT (user_id) DO UPDATE SET
         kind = EXCLUDED.kind,
         instruments = EXCLUDED.instruments,
         server_id = EXCLUDED.server_id,
         ref = COALESCE(jam_beta_signups.ref, EXCLUDED.ref),
         -- A different server is a different ask: it is approved and told on its own.
         approved_at = CASE WHEN jam_beta_signups.server_id IS NOT DISTINCT FROM EXCLUDED.server_id
                            THEN jam_beta_signups.approved_at END,
         notified_at = CASE WHEN jam_beta_signups.server_id IS NOT DISTINCT FROM EXCLUDED.server_id
                            THEN jam_beta_signups.notified_at END,
         seen_at = CASE WHEN jam_beta_signups.server_id IS NOT DISTINCT FROM EXCLUDED.server_id
                        THEN jam_beta_signups.seen_at END,
         updated_at = NOW()
       RETURNING kind, instruments, server_id, ref, created_at, updated_at, (xmax = 0) AS inserted
     )
     SELECT w.kind, w.instruments, w.server_id, s.name AS server_name, w.ref,
            w.created_at, w.updated_at, w.inserted
       FROM w LEFT JOIN servers s ON s.id = w.server_id`,
    [userId, kind, [...input.instruments], input.serverId, input.ref],
  );
  if (result.rows[0]?.inserted) {
    logEvent("jamBeta.joined", {
      kind,
      instruments: input.instruments.join(","),
      serverId: input.serverId,
      ref: input.ref,
    });
    // The funnel's first step (flag `jam_funnel_events`; never throws). A re-join is not a new signup.
    await noteJamFunnel({ userId, serverId: input.serverId, name: "beta_signup" });
  }
  // THE RACE WITH THE OPERATOR'S SWITCH. The "is Jam on" check above and this write are
  // separate statements, and the operator's approval can run between them: it would not
  // see a row that is not committed yet, and this one would wait for a re-save. Asking
  // again afterwards closes it: if Jam is on now, approving is idempotent and tells this
  // person exactly as the sweep would have. The signup is already stored, so a failure
  // here is logged, never the join's error.
  if (kind === "request" && input.serverId && jamOnFor(input.serverId)) {
    try {
      await approveJamBetaRequests(input.serverId);
    } catch (error) {
      console.error("[jam-beta] approval after join failed:", error);
    }
  }
  return toEntry(result.rows[0]!);
}

// ------------------------------------------------------------ operator

export const OPERATOR_JAM_BETA_PATH = "/api/admin/jam-beta";

/** Rows on the operator's list, newest first. The counts above them are over every row. */
export const OPERATOR_JAM_BETA_ROWS = 500;

export interface OperatorJamBetaRow {
  /** `@handle` when the account has one, else null. */
  handle: string | null;
  /** `name#1234`. */
  tag: string;
  kind: JamBetaKind;
  instruments: JamBetaInstrument[];
  server: { id: string; name: string; memberCount: number; jamOn: boolean } | null;
  ref: string | null;
  createdAt: string;
  updatedAt: string;
  /** An operator write left Jam on for this request's server (`services/jam-beta-approval.ts`); null until then, and always null on an `interest`. */
  approvedAt: string | null;
  /** The owner was told (needs `jam_beta_notice` on too); null while approved-but-not-told. */
  notifiedAt: string | null;
}

export interface OperatorJamBeta {
  /** The runtime flag, so an operator who reads an empty list knows why. */
  enabled: boolean;
  totals: { all: number; request: number; interest: number };
  /** People per answer: a person who plays two things counts under both. */
  byInstrument: Record<JamBetaInstrument, number>;
  /** People per door (`ref`), `none` for a row with no tag. */
  byRef: Record<string, number>;
  /** The newest `OPERATOR_JAM_BETA_ROWS`, with the account and the server named. */
  rows: OperatorJamBetaRow[];
}

/**
 * `GET /api/admin/jam-beta` (the machine token): counts by kind, instrument and
 * door, and the rows with the account, the server and its size, so the operator
 * can pick the first servers to switch on. Read-only, and read whatever the flag
 * says: the list outlives the campaign.
 */
export async function listJamBetaForOperator(): Promise<OperatorJamBeta> {
  const pool = getPool();
  const [kinds, instruments, refs, rows] = await Promise.all([
    pool.query<{ kind: JamBetaKind; n: string }>(
      `SELECT kind, COUNT(*)::text AS n FROM jam_beta_signups GROUP BY kind`,
    ),
    pool.query<{ instrument: JamBetaInstrument; n: string }>(
      `SELECT i AS instrument, COUNT(*)::text AS n
         FROM jam_beta_signups, unnest(instruments) AS i
        GROUP BY i`,
    ),
    pool.query<{ ref: string; n: string }>(
      `SELECT COALESCE(ref, 'none') AS ref, COUNT(*)::text AS n
         FROM jam_beta_signups GROUP BY 1 ORDER BY COUNT(*) DESC, 1 LIMIT 500`,
    ),
    pool.query<{
      handle: string | null;
      username: string;
      discriminator: string | null;
      kind: JamBetaKind;
      instruments: JamBetaInstrument[];
      server_id: string | null;
      server_name: string | null;
      member_count: string | null;
      ref: string | null;
      created_at: Date;
      updated_at: Date;
      approved_at: Date | null;
      notified_at: Date | null;
    }>(
      `SELECT u.handle, u.username, u.discriminator, b.kind, b.instruments,
              b.server_id, s.name AS server_name,
              (SELECT COUNT(*) FROM server_members m WHERE m.server_id = b.server_id)::text
                AS member_count,
              b.ref, b.created_at, b.updated_at, b.approved_at, b.notified_at
         FROM jam_beta_signups b
         JOIN users u ON u.id = b.user_id
         LEFT JOIN servers s ON s.id = b.server_id
        ORDER BY b.created_at DESC, b.user_id
        LIMIT ${OPERATOR_JAM_BETA_ROWS}`,
    ),
  ]);

  const kindCount = (kind: JamBetaKind) =>
    Number(kinds.rows.find((row) => row.kind === kind)?.n ?? 0);
  const byInstrument = Object.fromEntries(
    JAM_BETA_INSTRUMENTS.map((one) => [
      one,
      Number(instruments.rows.find((row) => row.instrument === one)?.n ?? 0),
    ]),
  ) as Record<JamBetaInstrument, number>;
  const request = kindCount("request");
  const interest = kindCount("interest");

  return {
    enabled: jamTeaserEnabled(),
    totals: { all: request + interest, request, interest },
    byInstrument,
    byRef: Object.fromEntries(refs.rows.map((row) => [row.ref, Number(row.n)])),
    rows: rows.rows.map((row) => ({
      handle: row.handle,
      tag: row.discriminator ? `${row.username}#${row.discriminator}` : row.username,
      kind: row.kind,
      instruments: row.instruments,
      server:
        row.server_id && row.server_name
          ? {
              id: row.server_id,
              name: row.server_name,
              memberCount: Number(row.member_count ?? 0),
              jamOn: jamOnFor(row.server_id),
            }
          : null,
      ref: row.ref,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
      approvedAt: row.approved_at ? row.approved_at.toISOString() : null,
      notifiedAt: row.notified_at ? row.notified_at.toISOString() : null,
    })),
  };
}
