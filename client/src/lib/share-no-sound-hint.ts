import type { MessageKey } from "@/lib/i18n";
import type { Platform } from "./downloads";

/**
 * A screen share that goes out with no sound at all, and the one line that
 * tells the presenter how to fix it.
 *
 * WHY. Feedback 135 (2026-12-09, Chrome on Windows, a DM call): "minha
 * transmisao ta sem som". In Chrome a share only carries sound when the
 * presenter ticks the audio box in the picker, and a single window never
 * carries any, so the most ordinary way to share (pick a window, press Share)
 * is silent, and nothing at that moment said so. The presenter's stage has a
 * small "Sem som" pill (`ShareSoundIndicator`), but it sits on an overlay that
 * fades and lives on a tab the presenter has just left to go and look at the
 * thing they are sharing. This is the same fact said once, as the notice strip
 * every other voice notice uses, at the moment the share starts.
 *
 * WHERE IT DOES NOT SPEAK. Wherever sound is impossible by design and already
 * explained, or already has a line of its own:
 *
 * - the desktop app, which has its own sound path and its own notices
 *   (`shareAudioFallback`, `nativeShareAudioEnded`, the Mac permission card);
 * - a watch party, whose setup sheet says "No audio" itself;
 * - Linux, where `LinuxShareAudioHint` says the same thing for that platform;
 * - a share whose sound was lost to a failure or stripped on purpose, which
 *   raised a more specific notice already (`shareRaisedNotice`);
 * - phones (no `getDisplayMedia` to speak of) and engines that cannot capture
 *   sound at all (Firefox, Safari): "tick the box" would be a promise the
 *   browser cannot keep;
 * - a request that asked for no sound.
 *
 * TWO WORDINGS, because the true advice differs. Where the browser offers the
 * computer's sound (Chrome on Windows, asked for with `systemAudio: "include"`)
 * a tab or the entire screen both work. Everywhere else a Chromium share can
 * only carry a tab's sound, and saying "tela inteira" there would be false.
 */
export type ShareNoSoundHint = "screen" | "tab";

export interface ShareNoSoundHintInput {
  /** The capture carries at least one audio track. */
  hasAudio: boolean;
  isDesktopShell: boolean;
  /** `intent.watchParty`. */
  watchParty: boolean;
  /** The picker was asked for sound at all (`options.audio !== false`). */
  askedForAudio: boolean;
  /** `options.systemAudio === "include"`: the browser's picker shows its box. */
  offeredSystemAudio: boolean;
  /** Sound lost to a failure, or the shell's own capture failing. */
  soundLost: boolean;
  /** This share already put a more specific notice up (stripped sound, etc). */
  shareRaisedNotice: boolean;
  platform: Platform;
  /** Chrome, Edge, Brave, Opera, Electron: engines with a share-audio box. */
  chromium: boolean;
}

export function shareNoSoundHint(input: ShareNoSoundHintInput): ShareNoSoundHint | null {
  if (input.hasAudio || input.isDesktopShell || input.watchParty) {
    return null;
  }
  if (input.soundLost || input.shareRaisedNotice || !input.askedForAudio) {
    return null;
  }
  if (!input.chromium) {
    return null;
  }
  if (input.platform === "linux" || input.platform === "mobile") {
    return null;
  }
  return input.platform === "windows" && input.offeredSystemAudio ? "screen" : "tab";
}

export function shareNoSoundHintKey(hint: ShareNoSoundHint): MessageKey {
  return hint === "screen"
    ? "voice.notice.shareNoSound"
    : "voice.notice.shareNoSoundTab";
}

/**
 * Chromium engines, which are the ones with an "also share audio" box. The
 * Electron shell is excluded by the caller (`isDesktopShell`), not here.
 * Firefox and Safari never match: Firefox has no `Chrome/` token, and
 * Safari's has `Version/` and no `Chrome/`.
 */
export function isChromiumUserAgent(userAgent: string | undefined): boolean {
  return /\b(Chrome|Chromium|Edg)\//.test(userAgent ?? "");
}
