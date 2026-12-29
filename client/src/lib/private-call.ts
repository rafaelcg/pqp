import { useEffect, useState } from "react";
import type { VoiceState } from "@/hooks/use-voice";
import type { MessageKey } from "@/lib/i18n";

/**
 * WHERE A PRIVATE CALL STANDS.
 *
 * A server voice room is people coming and going. A private call is a ring
 * first, and being alone in it means several different things: their phone is
 * ringing, they said no, nobody came, or they left. Only the first one rings.
 */
export type PrivateCallPhase =
  | "connecting"
  | "calling"
  | "declined"
  | "unanswered"
  | "left"
  /** Nobody else here, and this seat neither rang nor met anybody. */
  | "alone"
  | "talking";

/**
 * How long a ring lasts, the server's `CALL_RING_TIMEOUT_MS`. A server that
 * sends `call-ring-state` says when the ring ends; an older one tells only the
 * people it rang (`call-ring-cancelled`), so the caller's side counts.
 */
export const CALL_RING_MS = 45_000;

/**
 * How much longer to wait for a server that said it would tell us. Only for
 * the end that never comes: a dropped socket, or the machine that held the
 * ring going away.
 */
export const CALL_RING_END_GRACE_MS = 5_000;

export function privateCallPhase(input: {
  joining: boolean;
  /** Seats other than ours. */
  others: number;
  /** This seat rang, and the ring still has time. */
  ringOpen: boolean;
  /** This seat rang at all. */
  rang: boolean;
  invited: readonly string[];
  declined: readonly string[];
  /** Who has been in the call with us, here now or not. */
  met: readonly string[];
}): PrivateCallPhase {
  if (input.others > 0) {
    return "talking";
  }
  if (input.joining) {
    return "connecting";
  }
  const waiting = input.invited.filter(
    (id) => !input.declined.includes(id) && !input.met.includes(id),
  );
  if (input.ringOpen && (waiting.length > 0 || input.invited.length === 0)) {
    return "calling";
  }
  if (input.met.length > 0) {
    return "left";
  }
  if (!input.rang) {
    return "alone";
  }
  return waiting.length === 0 ? "declined" : "unanswered";
}

/** What a phone's page says under the face of somebody who is not there. */
export function absentNote(input: {
  phase: PrivateCallPhase;
  /** This person said no. */
  declined: boolean;
  /** This person was here. */
  met: boolean;
}): MessageKey {
  if (input.phase === "connecting") {
    return "call.panel.connecting";
  }
  if (input.met) {
    return "call.phone.left";
  }
  if (input.declined) {
    return "call.phone.declined";
  }
  switch (input.phase) {
    // Somebody is here and another phone still rings.
    case "talking":
    case "calling":
      return "call.panel.calling";
    case "declined":
    case "unanswered":
      return "call.phone.unanswered";
    default:
      return "call.phone.away";
  }
}

export interface PrivateCall {
  phase: PrivateCallPhase;
  /** Somebody may still pick up, whoever is already here. */
  ringOpen: boolean;
  /** Being rung, and in another call we can see. Never read absence as free. */
  busy: string[];
}

export function usePrivateCall(
  voiceState: Pick<
    VoiceState,
    | "status"
    | "remotePeers"
    | "callRungAt"
    | "callMetUserIds"
    | "callDeclinedUserIds"
    | "callRing"
  >,
  /** Everybody in the conversation but us. */
  invited: readonly string[],
): PrivateCall {
  const at = voiceState.callRungAt ?? null;
  const said = voiceState.callRing ?? null;
  const lasts = CALL_RING_MS + (said ? CALL_RING_END_GRACE_MS : 0);
  const [overAt, setOverAt] = useState<number | null>(null);
  useEffect(() => {
    if (at === null) {
      return;
    }
    const timer = window.setTimeout(
      () => setOverAt(at),
      Math.max(0, at + lasts - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [at, lasts]);
  const met = voiceState.callMetUserIds ?? [];
  // Somebody who answers on the other API machine is announced before their
  // seat arrives. Until it does they are on their way, not "didn't answer".
  const arriving = said?.reason === "answered" && met.length === 0;
  const ringOpen =
    at !== null &&
    (said?.state !== "ended" || arriving) &&
    overAt !== at &&
    Date.now() - at < lasts;
  return {
    ringOpen,
    busy: ringOpen
      ? (said?.busyUserIds ?? []).filter(
          (id) =>
            invited.includes(id) &&
            !met.includes(id) &&
            !voiceState.callDeclinedUserIds.includes(id),
        )
      : [],
    phase: privateCallPhase({
      joining: voiceState.status === "joining",
      others: voiceState.remotePeers.length,
      ringOpen,
      rang: at !== null,
      invited,
      declined: voiceState.callDeclinedUserIds,
      met,
    }),
  };
}
