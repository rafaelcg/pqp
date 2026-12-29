/**
 * Whether a voice join should start with the mic muted.
 *
 * The user's own "mute mic when joining" setting always wins. On top of it,
 * a room that already holds a crowd is joined muted regardless: on
 * 2026-09-05 a streamer's 100-person watch party spent the evening asking
 * newcomers to mute, because every phone that joined came in hot. Nobody
 * walks into a cinema talking. The person can unmute the moment they want
 * to; this only decides the first second. The server-side lock (the SPEAK
 * permission) is a separate change; this is the client's part and ships
 * without an API restart.
 */
export const LARGE_ROOM_JOIN_MUTED_THRESHOLD = 10;

export function shouldJoinMuted(
  muteOnJoinPreference: boolean,
  occupantsAlreadyInRoom: number,
): boolean {
  if (muteOnJoinPreference) {
    return true;
  }
  return occupantsAlreadyInRoom >= LARGE_ROOM_JOIN_MUTED_THRESHOLD;
}

/** What joining will do to the microphone, said before the join. */
export type JoinMic =
  /** It opens. */
  | "open"
  /** It opens while the push-to-talk button is held. */
  | "hold"
  /** Muted, and one tap from talking. */
  | "muted"
  /** The channel does not let this person speak. */
  | "listen";

/**
 * The line over "Entra na call", or null where it could be wrong: nobody should
 * walk into a room live after reading that they would not, or the other way
 * round. `startMuted` is the answer the join itself uses.
 */
export function joinMic(input: {
  startMuted: boolean;
  /** SPEAK in this channel; null until the permissions have arrived. */
  canSpeak: boolean | null;
  /**
   * Audience mode may be on in there and may silence this person. Only the
   * welcome says whether it does.
   */
  mayBeAudience: boolean;
  /** The browser refuses the microphone, or this account's last seat was muted by a moderator. */
  mayBeBlocked: boolean;
  pushToTalk: boolean;
}): JoinMic | null {
  if (input.canSpeak === false) {
    return "listen";
  }
  if (input.canSpeak === null || input.mayBeAudience) {
    // Muted by the join itself stays true whatever the room's rules are.
    return input.startMuted ? "muted" : null;
  }
  if (input.startMuted) {
    return "muted";
  }
  if (input.mayBeBlocked) {
    return null;
  }
  return input.pushToTalk ? "hold" : "open";
}
