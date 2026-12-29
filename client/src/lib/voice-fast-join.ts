import type { VoiceConfig } from "@/lib/api";
import { isIOSDevice } from "@/lib/downloads";

/**
 * `voice_fast_join` as the client learns it: `fastJoin` on the global
 * `GET /api/voice/config`, handed over by `lib/calm-detector-flag.ts`, which
 * already asks for that config at start-up and on every refresh.
 *
 * A join used to wait for its own sound: the "you are in" cue is about 0.58 s
 * long, and the microphone, the seat and the media all started only once it had
 * ended, so that opening the microphone could never cut the sound off. On, a
 * computer starts all of it at the click and the sound plays over it.
 *
 * PHONES KEEP THE WAIT whatever the flag says: there, opening the microphone
 * moves the whole page's sound to the call output, which is the case the wait
 * was written for. Bluetooth headsets do the same on a computer and a page
 * cannot tell reliably, which is why this is a flag.
 *
 * Unknown is off: an API that predates the flag sends no field.
 */
let enabled = false;

export function applyVoiceFastJoin(answer: VoiceConfig): void {
  enabled = answer.fastJoin === true;
}

export function resetVoiceFastJoin(): void {
  enabled = false;
}

/** Whether a join with a microphone still waits for its sound to finish. */
export function joinWaitsForCue(): boolean {
  return !enabled || isIOSDevice() || /Android/i.test(navigator.userAgent);
}
