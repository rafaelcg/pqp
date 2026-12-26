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
 * How long a ring lasts, the server's `CALL_RING_TIMEOUT_MS`. A decline is
 * sent to the call (`call-declined`), but the end of a ring is only sent to the
 * people it rang (`call-ring-cancelled`), so the caller's side counts too.
 */
export const CALL_RING_MS = 45_000;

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
}

export function usePrivateCall(
  voiceState: Pick<
    VoiceState,
    | "status"
    | "remotePeers"
    | "callRungAt"
    | "callMetUserIds"
    | "callDeclinedUserIds"
  >,
  /** Everybody in the conversation but us. */
  invited: readonly string[],
): PrivateCall {
  const at = voiceState.callRungAt ?? null;
  const [overAt, setOverAt] = useState<number | null>(null);
  useEffect(() => {
    if (at === null) {
      return;
    }
    const timer = window.setTimeout(
      () => setOverAt(at),
      Math.max(0, at + CALL_RING_MS - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [at]);
  const ringOpen =
    at !== null && overAt !== at && Date.now() - at < CALL_RING_MS;
  return {
    ringOpen,
    phase: privateCallPhase({
      joining: voiceState.status === "joining",
      others: voiceState.remotePeers.length,
      ringOpen,
      rang: at !== null,
      invited,
      declined: voiceState.callDeclinedUserIds,
      met: voiceState.callMetUserIds ?? [],
    }),
  };
}
