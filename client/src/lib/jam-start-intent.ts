/**
 * "Criar a Jam e gravar": the one tap from the owner's notice that makes the Jam
 * channel and lands on the start-a-song sheet, not on an empty channel.
 *
 * The channel is made in `App` (`handleCreateJam`, through `createJamOnce`, which
 * never makes two) and opened with `selectChannel`; the sheet belongs to the pane
 * that draws the channel, a component that does not exist yet at that moment. So
 * the wish is written down here, by channel id, and the pane takes it when it
 * mounts for that channel and is ready to start a song (`JamPane`).
 *
 * ONE-SHOT AND SHORT. Taking it spends it, so a later visit to the channel never
 * reopens the sheet, and it expires (a wish made two minutes ago that nobody took
 * is not a wish anymore, for example because the pane could not start a song).
 * In memory only: a reload is a person who has seen the channel and chose to be
 * there, not one who tapped "criar e gravar" a moment ago.
 */

export const JAM_START_INTENT_TTL_MS = 2 * 60 * 1000;

const wanted = new Map<string, number>();

/** The sheet should open the next time this channel's Jam is drawn. */
export function requestJamStart(channelId: string, now: number = Date.now()): void {
  wanted.set(channelId, now);
}

/** Is a wish waiting for this channel (and still fresh)? Does not spend it. */
export function jamStartWanted(channelId: string, now: number = Date.now()): boolean {
  const at = wanted.get(channelId);
  if (at === undefined) {
    return false;
  }
  if (now - at > JAM_START_INTENT_TTL_MS) {
    wanted.delete(channelId);
    return false;
  }
  return true;
}

/** Spend the wish: true once, for the pane that opens the sheet. */
export function takeJamStart(channelId: string, now: number = Date.now()): boolean {
  const live = jamStartWanted(channelId, now);
  wanted.delete(channelId);
  return live;
}

/** Test seam. */
export function resetJamStartForTests(): void {
  wanted.clear();
}
