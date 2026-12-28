import type { RealtimeStatus } from "@/lib/realtime";

/**
 * What the stage may truthfully say while the call is coming back.
 *
 * The socket and the media are two connections. When the socket drops, the
 * client keeps the media up for `VOICE_RESUME_GRACE_MS` (`use-voice.ts`), so
 * "nobody can hear you" is usually false; past that window the media is torn
 * down and it is true. The three answers:
 *
 * - `held`: the socket is down and at least one person's media is connected.
 * - `lost`: the socket is down and nobody's is (the whole network went).
 * - `away`: the media was dropped; the seat is being taken again.
 *
 * `alone` is `held` with nobody else in the call, where there is no one to
 * claim anything about. `unsure` is a call on the media server: there a
 * peer's `connectionState` only says their tracks are subscribed, which stays
 * true over a dead network, so it can back no claim either way.
 */
export type CallReconnect = "held" | "alone" | "unsure" | "lost" | "away";

export function callReconnect(input: {
  connection: RealtimeStatus;
  voiceStatus: "idle" | "joining" | "connected";
  /** The socket dropped during this call and the call is not back yet. */
  dropped: boolean;
  /** `connectionState` of everybody else in the call. */
  peerStates: readonly (string | undefined)[];
  usingSfu: boolean;
  /** `navigator.onLine`: false means there is certainly no network. */
  online: boolean;
}): CallReconnect | null {
  if (input.voiceStatus === "joining") {
    return input.dropped ? "away" : null;
  }
  if (input.voiceStatus !== "connected" || !socketIsDown(input.connection)) {
    return null;
  }
  if (input.peerStates.length === 0) {
    return "alone";
  }
  if (!input.online) {
    return "lost";
  }
  if (input.usingSfu) {
    return "unsure";
  }
  return input.peerStates.includes("connected") ? "held" : "lost";
}

/**
 * `connecting` is an attempt on the way back, not a recovery. A refused
 * session (`unauthorized`) is not here: that is the app's own banner, which
 * offers to sign in again.
 */
export function socketIsDown(connection: RealtimeStatus): boolean {
  return connection === "reconnecting" || connection === "connecting";
}
