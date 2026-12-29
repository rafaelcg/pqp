import type { VoiceConfig } from "@/lib/api";
import { isIOSDevice } from "@/lib/downloads";

/**
 * `voice_join_early` as the client learns it: `joinEarly` on the global
 * `GET /api/voice/config`, handed over by `lib/calm-detector-flag.ts`.
 *
 * A join used to do everything in a row: the join sound, the microphone, the
 * seat, the media connection. On, the seat and the connection start at the
 * click, beside the sound and the microphone, and the microphone is added when
 * it opens. When it opens does not change: `voice_fast_join` is what decides
 * whether it still waits for the sound.
 *
 * ONLY WHEN THE BROWSER HAS ALREADY BEEN GIVEN THE MICROPHONE. While it is
 * asking, nobody may be seated in a call they have not agreed to speak in, so
 * the old order stays. A browser that cannot say reads as "asking".
 *
 * Phones keep the old order: there, opening the microphone moves the whole
 * page's sound to the call output, and the others would be heard before that.
 *
 * Unknown is off: an API that predates the flag sends no field.
 */
let enabled = false;
let permission: PermissionStatus | null = null;

export function applyVoiceJoinEarly(answer: VoiceConfig): void {
  enabled = answer.joinEarly === true;
  if (enabled && !permission) {
    void navigator.permissions
      ?.query({ name: "microphone" as PermissionName })
      .then((status) => {
        permission = status;
      })
      .catch(() => {});
  }
}

export function resetVoiceJoinEarly(): void {
  enabled = false;
  permission = null;
}

/** Whether a join takes its seat before its microphone is open. */
export function joinsBeforeMic(): boolean {
  return (
    enabled &&
    permission?.state === "granted" &&
    !isIOSDevice() &&
    !/Android/i.test(navigator.userAgent)
  );
}
