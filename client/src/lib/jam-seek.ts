/**
 * The arithmetic of seeking, shared by every surface that lets a person move
 * through a song: the song's lanes, the studio's setup and review, the public
 * page on the site and the slim bar under each transport. Pure: no React, no
 * DOM, no engine, so one test pins the numbers for all of them
 * (`jam-seek.test.ts`).
 */

/** What an arrow key moves: five seconds. */
export const SEEK_KEY_STEP_MS = 5000;

/** How far a finger has to travel sideways before a touch is a scrub and not a tap that is about to scroll. */
export const SEEK_TOUCH_SLOP_PX = 6;

/** A fraction of a box: where `clientX` falls between `left` and `left + width`, kept inside 0..1. */
export function fractionAt(clientX: number, left: number, width: number): number {
  if (!(width > 0) || !Number.isFinite(clientX)) {
    return 0;
  }
  return Math.min(1, Math.max(0, (clientX - left) / width));
}

/** A song time, kept inside the song. */
export function clampMs(ms: number, durationMs: number): number {
  if (!Number.isFinite(ms)) {
    return 0;
  }
  return Math.min(Math.max(0, durationMs), Math.max(0, ms));
}

/** The song time a fraction of the bar stands for. */
export function msAtFraction(fraction: number, durationMs: number): number {
  return clampMs(Math.min(1, Math.max(0, fraction)) * durationMs, durationMs);
}

/** How far through the song `ms` is, 0..1 (0 for a song with no length yet). */
export function fractionOfSong(ms: number, durationMs: number): number {
  return durationMs > 0 ? Math.min(1, Math.max(0, ms / durationMs)) : 0;
}

/**
 * Where a key press on the position slider lands, or null for a key that is not
 * ours. Arrows move five seconds (right and up forward, left and down back), the
 * page keys move a seventh of the song, Home and End are the two ends: the same
 * set a native range input answers, with a step a person can feel.
 */
export function seekKeyTarget(key: string, currentMs: number, durationMs: number): number | null {
  switch (key) {
    case "ArrowRight":
    case "ArrowUp":
      return clampMs(currentMs + SEEK_KEY_STEP_MS, durationMs);
    case "ArrowLeft":
    case "ArrowDown":
      return clampMs(currentMs - SEEK_KEY_STEP_MS, durationMs);
    case "PageUp":
      return clampMs(currentMs + durationMs / 7, durationMs);
    case "PageDown":
      return clampMs(currentMs - durationMs / 7, durationMs);
    case "Home":
      return 0;
    case "End":
      return clampMs(durationMs, durationMs);
    default:
      return null;
  }
}

/** The part of a transport the hold needs: the engine's player has all of it. */
export interface HoldablePlayer {
  readonly state: string;
  readonly durationMs: number;
  positionMs(): number;
  pause(): void;
  play(fromMs?: number): Promise<void>;
}

/**
 * Hold the sound while somebody drags: playing pauses (so the playheads, which
 * follow the engine's clock, follow the pointer instead of racing ahead of it),
 * and the returned function lets it go: it plays on from wherever the drag
 * ended, when it was playing, and does nothing when it was not. Letting go twice
 * is harmless.
 *
 * AT THE END IT STAYS THERE. A drag let go on the last millisecond is the song
 * finished, not a request to hear it again: `play()` with no place starts over from
 * 0:00 when it is parked at the end, so a release at or past the end (within the
 * same millisecond the player itself calls "the end") does not play. It is left
 * paused on the end, which is where a song that finishes by itself rests.
 */
export function holdForScrub(player: HoldablePlayer): () => void {
  const wasPlaying = player.state === "playing";
  if (wasPlaying) {
    player.pause();
  }
  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    if (wasPlaying && player.positionMs() < player.durationMs - 1) {
      void player.play().catch(() => undefined);
    }
  };
}

/**
 * The spoken value of the position slider: "0:03" over "0:10" in the person's
 * words (`join` is the catalogue's "{position} of {length}"), kept to whole
 * seconds so a screen reader is not handed a new string for every frame.
 */
export function wholeSeconds(ms: number): number {
  return Math.max(0, Math.floor(ms / 1000));
}
