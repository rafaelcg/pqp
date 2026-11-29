import { z } from "zod";
import { normalizeJoinRef } from "./api.js";

/**
 * The Jam beta list: somebody says "I want in", with what they play, and the
 * operator turns Jam on by hand, server by server (`docs/JAM_BETA.md`). The
 * same shape as the watch party waitlist (`watch-party-waitlist.ts`), one row
 * per account.
 *
 * TWO KINDS OF ROW. A `request` is somebody who owns a server, or holds
 * MANAGE_CHANNELS or MANAGE_SERVER there, asking for it; that is the row the
 * operator acts on. An `interest` is everybody else, and an owner who chose "no,
 * I'll try it in the QG": counted, never acted on, and what tells a request
 * from a room of three apart from one with sixty people behind it. The server
 * decides which kind a row is, so the client never gets to claim it.
 */

/**
 * What a person plays. `listen` is "Não toco, quero ouvir": an answer, not an
 * instrument, and it stands alone (a person who plays something is not "only
 * here to listen").
 */
export const JAM_BETA_INSTRUMENTS = [
  "guitar",
  "bass",
  "drums",
  "vocals",
  "keys",
  "other",
  "listen",
] as const;
export type JamBetaInstrument = (typeof JAM_BETA_INSTRUMENTS)[number];

export const jamBetaInstrumentSchema = z.enum(JAM_BETA_INSTRUMENTS);

export const JAM_BETA_KINDS = ["request", "interest"] as const;
export type JamBetaKind = (typeof JAM_BETA_KINDS)[number];

/** The `ref` a link on the closed site, the corner card or a clip carries: the same short tag as an invite's. */
export const JAM_BETA_REF_MAX = 32;

/**
 * The closed list's own `ref`s. Not a gate (any short tag is stored, like an
 * invite's), only the names this campaign puts on its own doors.
 */
export const JAM_BETA_REFS = {
  site: "jam-teaser",
  card: "jam-card",
  search: "jam-search",
} as const;

/**
 * Put the answers in the one order and shape the table stores: no repeats, the
 * order of `JAM_BETA_INSTRUMENTS`, and `listen` alone.
 */
export function normalizeJamBetaInstruments(
  picked: readonly JamBetaInstrument[],
): JamBetaInstrument[] {
  if (picked.includes("listen")) {
    return ["listen"];
  }
  return JAM_BETA_INSTRUMENTS.filter((one) => one !== "listen" && picked.includes(one));
}

/** `POST /api/jam-beta`. Joining twice replaces the answers. */
export const joinJamBetaSchema = z.object({
  instruments: z
    .array(jamBetaInstrumentSchema)
    .min(1)
    .max(JAM_BETA_INSTRUMENTS.length)
    .transform(normalizeJamBetaInstruments),
  /** The server the person runs and wants Jam in. Null or absent: "no, I'll try it in the QG". */
  serverId: z.string().guid().nullable().optional(),
  /** Which door sent them. Anything that is not a short tag is dropped, never an error. */
  ref: z
    .unknown()
    .optional()
    .transform((raw) => normalizeJoinRef(raw)),
});
export type JoinJamBetaRequest = z.input<typeof joinJamBetaSchema>;

export const jamBetaEntrySchema = z.object({
  kind: z.enum(JAM_BETA_KINDS),
  instruments: z.array(jamBetaInstrumentSchema),
  serverId: z.string().nullable(),
  /** The name of that server today, or null when there is none (or it is gone). */
  serverName: z.string().nullable(),
  ref: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type JamBetaEntry = z.infer<typeof jamBetaEntrySchema>;

/** A server this person may ask Jam for (they own it, or manage its channels or the server). */
export const jamBetaServerSchema = z.object({
  id: z.string(),
  name: z.string(),
});
export type JamBetaServer = z.infer<typeof jamBetaServerSchema>;

/**
 * `GET /api/jam-beta`: only ever the caller's own row, and the servers the
 * question about "a server of yours" may name.
 */
export const jamBetaStateSchema = z.object({
  /** The runtime flag `jam_teaser`. Off, there is nothing to answer. */
  enabled: z.boolean(),
  entry: jamBetaEntrySchema.nullable(),
  /** Servers where this person may ask, and Jam is not on yet. Empty means the second question is never asked. */
  servers: z.array(jamBetaServerSchema),
  /** The account is in a server where Jam is on (`jam_channels`): the per-server beta card owns the corner then. */
  inBetaServer: z.boolean(),
});
export type JamBetaState = z.infer<typeof jamBetaStateSchema>;

export const JAM_BETA_ERRORS = {
  off: "jam_beta_off",
  notAllowed: "jam_beta_server_not_allowed",
  alreadyOn: "jam_beta_server_already_on",
} as const;

// ------------------------------------------------------- "A Jam chegou no {servidor}"

/**
 * A server the caller asked Jam for (a `request` row) where an operator has since
 * switched Jam on, and whose notice they have not answered. `GET
 * /api/jam-beta/approvals`, read once at boot by a client, so somebody who was
 * offline when it happened still hears about it. Only rows the server actually
 * notified: with `jam_beta_notice` off for the server there is nothing here.
 */
export const jamBetaApprovalSchema = z.object({
  serverId: z.string().guid(),
  serverName: z.string(),
  approvedAt: z.string(),
});
export type JamBetaApproval = z.infer<typeof jamBetaApprovalSchema>;

/** `POST /api/jam-beta/approvals/ack`: the person tapped or dismissed the card. */
export const ackJamBetaApprovalSchema = z.object({
  serverId: z.string().guid(),
});

/**
 * The live half: to every socket of each requester whose server just got Jam,
 * over the cluster bus like `watch-party-waitlist-approved`. Not in the chat
 * frame union, like the `jam-public-notice` frames (one account, no channel, and
 * the native clients' frame contract scans that union): the client tells it
 * apart with `isJamBetaApproved`. A nudge only; the durable list is the truth.
 */
export const jamBetaApprovedSchema = z.object({
  type: z.literal("jam-beta-approved"),
  serverId: z.string().guid(),
  serverName: z.string(),
});
export type JamBetaApprovedMessage = z.infer<typeof jamBetaApprovedSchema>;
