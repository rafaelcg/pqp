import type { JamBetaApproval, JamBetaApprovedMessage } from "@pqp/shared";
import { apiFetch } from "@/lib/api";

/**
 * "A Jam chegou no {servidor}": the notice an owner gets when an operator
 * switches Jam on for the server they asked it for (`docs/JAM_BETA.md`,
 * "Telling the owner"). The durable list is read once at boot, so somebody who
 * was offline when it happened still hears about it; the live frame covers the
 * rest. Same arrangement as the watch party waitlist's "liberada" card.
 */

export const fetchJamBetaApprovals = () =>
  apiFetch<{ approvals: JamBetaApproval[] }>("/api/jam-beta/approvals");

export const ackJamBetaApproval = (serverId: string) =>
  apiFetch<{ ok: true }>("/api/jam-beta/approvals/ack", {
    method: "POST",
    body: JSON.stringify({ serverId }),
  });

/**
 * `jam-beta-approved` is not in the chat frame union (one account, no channel,
 * like the `jam-public-notice` frames): the one handler in App asks this of every
 * frame and gets the card's data, or null. A frame missing its fields is not one.
 */
export function jamBetaApprovedFrame(message: unknown): JamBetaApprovedMessage | null {
  if (!message || typeof message !== "object") {
    return null;
  }
  const frame = message as { type?: unknown; serverId?: unknown; serverName?: unknown };
  return frame.type === "jam-beta-approved" &&
    typeof frame.serverId === "string" &&
    typeof frame.serverName === "string"
    ? { type: "jam-beta-approved", serverId: frame.serverId, serverName: frame.serverName }
    : null;
}

/** Add a card unless that server already has one up. */
export function withJamBetaApprovalCard<T extends { serverId: string }>(
  current: readonly T[],
  card: T,
): T[] {
  return current.some((one) => one.serverId === card.serverId) ? [...current] : [...current, card];
}

/** Is an unanswered notice up for this server? The server's own corner card waits while it is. */
export function hasJamBetaApprovalCard(
  cards: readonly { serverId: string }[],
  serverId: string | null,
): boolean {
  return serverId !== null && cards.some((one) => one.serverId === serverId);
}

/**
 * What the card's button does once the server is open: the jam channel when the
 * server has one the person can see, otherwise make it and land on the start
 * sheet in it ("Criar a Jam e gravar": what the server's own beta card does too,
 * `closeJamBeta` in `App`, with no confirmation question in between).
 */
export type JamBetaApprovalGo = { kind: "open"; channelId: string } | { kind: "create" };

export function jamBetaApprovalGo(channels: readonly { id: string; type: string }[]): JamBetaApprovalGo {
  const jam = channels.find((channel) => channel.type === "jam");
  return jam ? { kind: "open", channelId: jam.id } : { kind: "create" };
}
