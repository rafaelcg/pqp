import type { WebSocket } from "ws";
import type { JamBetaApproval, JamBetaApprovedMessage } from "@pqp/shared";
import { getPool } from "../db.js";
import { isBusEnabled, publishToCluster, subscribeToCluster } from "../lib/bus.js";
import {
  isEnabled,
  onServerFlagWritten,
  reloadFeatureFlags,
  type FlagKey,
} from "../lib/flags.js";
import { logEvent } from "../lib/log.js";
import { broadcastEncoded, encodeFrame } from "../ws/fanout.js";
import { forEachAuthenticatedSocket } from "../ws/sockets.js";
import { noteJamFunnelMany } from "./jam-funnel.js";
import { pushJamBetaApproved } from "./push.js";

/**
 * "A Jam chegou no {servidor}" (docs/JAM_BETA.md, "Telling the owner"): the
 * closed beta's `request` rows, approved and told when an operator switches Jam
 * on for the server they asked about. The watch party waitlist's arrangement
 * (`watch-party-waitlist.ts`, `approveWatchPartyWaitlist`), on the Jam list's own
 * table instead of a parallel one: a durable row the app reads at boot, a socket
 * frame over the cluster bus, and a push.
 *
 * WHEN IT RUNS: after any operator write of `jam_channels` or `jam_beta_notice`
 * for a server (`onServerFlagWritten`), CHANGED OR NOT. That is deliberate and it
 * is how people who were given access before this existed get told: nothing runs
 * at boot, and an operator who re-saves the override of a server that is already
 * on approves and notifies it. A second re-save finds nothing left and tells
 * nobody twice.
 *
 * TWO STEPS, TWO COLUMNS.
 *   1. Approval (`approved_at`): `jam_channels` is effectively on for the server.
 *      Recorded whatever the notice flag says.
 *   2. Notice (`notified_at`): `jam_beta_notice` is also on for the server. The
 *      claim is ONE `UPDATE ... WHERE notified_at IS NULL RETURNING`, so two API
 *      machines running it at once (or the operator pressing twice) split the rows
 *      between them and each row is claimed, and therefore sent, exactly once.
 *      With the notice off nothing is claimed; switching it on later is the write
 *      that tells them. That is why `approved_at` and `notified_at` are two
 *      columns: one column could not tell "approved, not told" from "told".
 *
 * ONLY MEMBERS ARE TOLD: a person who left the server is not told about a room
 * they are no longer in (their row stays unclaimed).
 *
 * The approval UPDATE may fail the write's request (the flag is already
 * committed and the write is idempotent: the operator saves again). The
 * notifications after the claim are best effort on their own.
 */

const APPROVED_TOPIC = "jam.beta-approved";

/**
 * People per bus frame and per push lookup: 150 uuids is about 5.6 KB of JSON,
 * under NOTIFY's 8000-byte payload with room for the envelope and a long name.
 */
const APPROVAL_BATCH = 150;

interface ApprovedEvent {
  serverId: string;
  serverName: string;
  userIds: string[];
}

/** Test seam: every claim this process made, with the people in it. */
const claims: ApprovedEvent[] = [];
export function takeJamBetaClaimsForTests(): ApprovedEvent[] {
  return claims.splice(0);
}

/** This process's sockets for each person. Used for our own claim and for a sibling's bus frame alike. */
function deliverApproved(event: ApprovedEvent): void {
  const recipients = new Set(event.userIds);
  const frame: JamBetaApprovedMessage = {
    type: "jam-beta-approved",
    serverId: event.serverId,
    serverName: event.serverName,
  };
  const targets: WebSocket[] = [];
  forEachAuthenticatedSocket((socket, user) => {
    if (socket.readyState === 1 && recipients.has(user.id)) {
      targets.push(socket);
    }
  });
  broadcastEncoded(targets, encodeFrame(frame));
}

subscribeToCluster(APPROVED_TOPIC, (data) => {
  const event = data as Partial<ApprovedEvent> | null;
  if (
    !event ||
    typeof event.serverId !== "string" ||
    typeof event.serverName !== "string" ||
    !Array.isArray(event.userIds)
  ) {
    return;
  }
  deliverApproved({
    serverId: event.serverId,
    serverName: event.serverName,
    userIds: event.userIds.filter((id): id is string => typeof id === "string"),
  });
});

export interface JamBetaApprovalResult {
  /** Rows whose `approved_at` this call set. */
  approved: number;
  /** Rows this call claimed and told. */
  notified: number;
}

/**
 * Approve this server's `request` rows if Jam is on there, and tell the ones not
 * told yet if the notice is on too. Idempotent; safe to call from any number of
 * machines at once.
 */
export async function approveJamBetaRequests(serverId: string): Promise<JamBetaApprovalResult> {
  if (!isEnabled("jam_channels", { serverId })) {
    return { approved: 0, notified: 0 };
  }
  const pool = getPool();
  const approved = await pool.query(
    `UPDATE jam_beta_signups
        SET approved_at = NOW()
      WHERE server_id = $1 AND kind = 'request' AND approved_at IS NULL`,
    [serverId],
  );
  const approvedCount = approved.rowCount ?? 0;
  if (approvedCount > 0) {
    logEvent("jamBeta.approved", { serverId, people: approvedCount });
  }
  if (!isEnabled("jam_beta_notice", { serverId })) {
    return { approved: approvedCount, notified: 0 };
  }

  // THE CLAIM. One statement, so each row is told by whoever updates it first.
  const claimed = await pool.query<{ user_id: string; name: string }>(
    `UPDATE jam_beta_signups b
        SET notified_at = NOW()
       FROM servers s
      WHERE b.server_id = $1 AND s.id = b.server_id
        AND b.kind = 'request'
        AND b.approved_at IS NOT NULL AND b.notified_at IS NULL
        AND EXISTS (SELECT 1 FROM server_members m
                     WHERE m.server_id = b.server_id AND m.user_id = b.user_id)
      RETURNING b.user_id, s.name`,
    [serverId],
  );
  if (claimed.rows.length === 0) {
    return { approved: approvedCount, notified: 0 };
  }
  const serverName = claimed.rows[0]!.name;
  const userIds = claimed.rows.map((row) => row.user_id);
  // The test seam only, never in a running server: the recipients of a big fan-out
  // must not be held by a module-level list.
  if (process.env.VITEST && claims.length < 1000) {
    claims.push({ serverId, serverName, userIds });
  }
  // This machine's own sockets are walked once with every recipient; the bus
  // frames and the push lookups are bounded batches. Each leg has its own try:
  // `notified_at` is already stamped, so a leg that throws must not take the
  // others with it. A lost live frame is not a lost notice (the durable card
  // is the row itself, read at boot); the push is a separate leg for the same reason.
  try {
    deliverApproved({ serverId, serverName, userIds });
  } catch (error) {
    console.error("[jam-beta] approval frame failed:", error);
  }
  for (let start = 0; start < userIds.length; start += APPROVAL_BATCH) {
    const batch = userIds.slice(start, start + APPROVAL_BATCH);
    try {
      if (isBusEnabled()) {
        publishToCluster(APPROVED_TOPIC, { serverId, serverName, userIds: batch });
      }
    } catch (error) {
      console.error("[jam-beta] approval bus frame failed:", error);
    }
    try {
      pushJamBetaApproved({ serverId, serverName, userIds: batch });
    } catch (error) {
      console.error("[jam-beta] approval push failed:", error);
    }
  }
  logEvent("jamBeta.notified", { serverId, people: userIds.length });
  // The funnel's "owner told" (flag `jam_funnel_events`; never throws). After the claim, so
  // two machines splitting the rows write each person once, like the notice itself.
  await noteJamFunnelMany(
    userIds.map((userId) => ({ userId, serverId, name: "owner_notice_sent" as const })),
  );
  return { approved: approvedCount, notified: userIds.length };
}

const WATCHED_KEYS: ReadonlySet<FlagKey> = new Set<FlagKey>(["jam_channels", "jam_beta_notice"]);

// The operator's write path. Registered at import (api/index.ts imports this).
onServerFlagWritten(async ({ key, serverId }) => {
  if (!WATCHED_KEYS.has(key)) {
    return;
  }
  // A write that changed nothing did not reload the snapshot, and a sibling's
  // write may not have reached this process yet: read what the operator sees.
  await reloadFeatureFlags();
  await approveJamBetaRequests(serverId);
});

// ------------------------------------------------------------ the durable card

/**
 * Servers the caller asked Jam for that were switched on and the person was
 * told about, whose card they have not answered. Members only.
 */
export async function listUnseenJamBetaApprovals(userId: string): Promise<JamBetaApproval[]> {
  const result = await getPool().query<{ server_id: string; name: string; approved_at: Date }>(
    `SELECT b.server_id, s.name, b.approved_at
       FROM jam_beta_signups b
       JOIN servers s ON s.id = b.server_id
       JOIN server_members m ON m.server_id = b.server_id AND m.user_id = b.user_id
      WHERE b.user_id = $1 AND b.kind = 'request'
        AND b.notified_at IS NOT NULL AND b.seen_at IS NULL`,
    [userId],
  );
  return result.rows.map((row) => ({
    serverId: row.server_id,
    serverName: row.name,
    approvedAt: row.approved_at.toISOString(),
  }));
}

export async function ackJamBetaApproval(userId: string, serverId: string): Promise<void> {
  await getPool().query(
    `UPDATE jam_beta_signups SET seen_at = NOW()
      WHERE user_id = $1 AND server_id = $2 AND notified_at IS NOT NULL AND seen_at IS NULL`,
    [userId, serverId],
  );
}
