import type { Platform } from "@/lib/downloads";
import {
  offersBrowserSystemAudio,
  offersShellSystemAudio,
  type ScreenCaptureEnvironment,
} from "@/lib/screen-capture-audio";
import type { MessageKey } from "@/lib/i18n";

/**
 * What would really put sound on THIS person's share, for the strip under a
 * silent picture (`stage-status.tsx`, the redesign only).
 *
 * `share-no-sound-hint.ts` decides whether to raise a one-line notice when a
 * share starts and stays quiet wherever another line already spoke. This one
 * answers for every machine, because the strip stands for as long as the share
 * is silent, so it also has to have the honest "not from here" answers.
 *
 * `retry` is whether sharing again from this same window can carry sound. Where
 * it cannot, there is no button: a button that ends in another silent share is
 * a promise the machine cannot keep.
 */
export type ShareNoSoundFix =
  /** Chrome on Windows, where the picker offers the computer's sound. */
  | "screenOrTab"
  /** Any other Chromium: only a tab carries sound. */
  | "tab"
  /** Firefox, Safari: no sound on a share at all. */
  | "otherBrowser"
  /** The desktop app's own picker has a sound switch. */
  | "appPicker"
  /** The desktop app asks about sound before its picker. */
  | "appPrompt"
  /** The desktop app cannot send sound on this machine. */
  | "appNone"
  /** The macOS app, with System Audio Recording refused. */
  | "macPermission"
  | "linuxFlatpak"
  | "linuxNoPactl"
  | "linuxNoSoundServer";

export interface ShareNoSoundFixInput {
  env: ScreenCaptureEnvironment;
  platform: Platform;
  chromium: boolean;
  flatpak: boolean;
  /** `linuxShellShareAudioUnavailableReason()`. */
  linuxUnavailable: "no-pactl" | "unknown" | null;
  /** `getMacShareAudioPermission() !== null`. */
  macPermissionMissing: boolean;
}

export function shareNoSoundFix(input: ShareNoSoundFixInput): ShareNoSoundFix {
  const { env } = input;
  if (env.isDesktopShell) {
    if (input.macPermissionMissing) {
      return "macPermission";
    }
    if (input.platform === "linux" && !env.shellLinuxShareAudio) {
      if (input.flatpak) {
        return "linuxFlatpak";
      }
      if (input.linuxUnavailable !== null) {
        return input.linuxUnavailable === "no-pactl"
          ? "linuxNoPactl"
          : "linuxNoSoundServer";
      }
      return "appNone";
    }
    if (!offersShellSystemAudio(env)) {
      return "appNone";
    }
    return env.sharePickerOffersAudio ? "appPicker" : "appPrompt";
  }
  if (!input.chromium) {
    return "otherBrowser";
  }
  return input.platform === "windows" && offersBrowserSystemAudio(env)
    ? "screenOrTab"
    : "tab";
}

export function shareNoSoundFixCanRetry(fix: ShareNoSoundFix): boolean {
  return (
    fix === "screenOrTab" ||
    fix === "tab" ||
    fix === "appPicker" ||
    fix === "appPrompt"
  );
}

/** The sentence, and the i18next context for the ones that already existed. */
export const SHARE_NO_SOUND_FIX_COPY: Record<
  ShareNoSoundFix,
  { key: MessageKey; context?: string }
> = {
  screenOrTab: { key: "voice.stage.noSound.fix.screenOrTab" },
  tab: { key: "voice.stage.noSound.fix.tab" },
  otherBrowser: { key: "voice.stage.noSound.fix.otherBrowser" },
  appPicker: { key: "voice.stage.noSound.fix.appPicker" },
  appPrompt: { key: "voice.stage.noSound.fix.appPrompt" },
  appNone: { key: "voice.stage.noSound.fix.appNone" },
  macPermission: { key: "voice.macShareAudio.body" },
  linuxFlatpak: { key: "voice.share.linuxAudioHint", context: "flatpak" },
  linuxNoPactl: { key: "voice.share.linuxAudioHint", context: "soundServer" },
  linuxNoSoundServer: {
    key: "voice.share.linuxAudioHint",
    context: "soundServerOther",
  },
};

/**
 * Notices `use-voice.ts` raises about this same silence. The strip says it and
 * stays, so the stage does not also say it in a line that fades.
 *
 * `REPLACED`: the plain "your share has no sound" hint, which the strip's own
 * words cover. `CARRIED`: a line that knows WHY this share lost its sound; the
 * strip shows that line instead of the general fix.
 */
export const SHARE_SOUND_NOTICES_REPLACED: readonly MessageKey[] = [
  "voice.notice.shareNoSound",
  "voice.notice.shareNoSoundTab",
];
export const SHARE_SOUND_NOTICES_CARRIED: readonly MessageKey[] = [
  "voice.notice.shareAudioFallback",
  "voice.notice.nativeShareAudioFailed",
  "voice.notice.nativeShareAudioEnded",
  "voice.notice.systemAudioStripped",
  "voice.notice.systemAudioStrippedWin10Tab",
  "voice.notice.systemAudioStrippedWin10App",
  "voice.notice.systemAudioStrippedGenericTab",
  "voice.notice.systemAudioStrippedGenericApp",
];
