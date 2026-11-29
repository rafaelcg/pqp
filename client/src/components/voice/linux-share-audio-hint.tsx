import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { desktopShareCapabilities } from "@/lib/desktop";
import { useTranslation } from "@/lib/i18n";
import {
  ensureLinuxShellShareAudio,
  linuxShellShareAudioReady,
  linuxShellShareAudioUnavailableReason,
} from "@/lib/linux-shell-share-audio";
import {
  isLinuxPlatform,
  isLinuxShareAudioSoundServerHintSeen,
  linuxShareAudioHintContext,
  rememberLinuxShareAudioHint,
  rememberLinuxShareAudioSoundServerHint,
  shouldShowLinuxShareAudioHint,
} from "@/lib/linux-share-audio-hint";
import { cn } from "@/lib/utils";

/**
 * "Does screen share carry sound here?" One line, Linux only, next to the
 * share controls: in a browser, sound rides a Chrome tab and nothing else;
 * in the desktop shell, no share on Linux carries the computer's sound at
 * all (loopback capture is Windows-only in Chromium, and there is no tab to
 * fall back to inside Electron's picker). See `lib/linux-share-audio-hint.ts`.
 *
 * A third case, the one a stock Ubuntu 24.04 install lands in: the shell CAN
 * carry the sound and the flag is on, but `pactl` is not on the machine. The
 * "this app cannot send sound" line would be false there, so it steps aside
 * for one that names the package to install.
 *
 * Remembered only when the person dismisses it: merely showing it does not
 * count, so a call that ends before they read it shows it again next time.
 */
export function LinuxShareAudioHint({
  visible,
  isDesktopShell,
  className,
}: {
  /** The share controls (or the "sharing with no audio" state) are on screen. */
  visible: boolean;
  isDesktopShell: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  const [eligible] = useState(() => shouldShowLinuxShareAudioHint());
  const [open, setOpen] = useState(true);
  // The desktop copy says "this app cannot share sound". Once the runtime
  // flag and the shell say it can (`lib/linux-shell-share-audio.ts`), that
  // is no longer true, so the hint steps aside.
  const [shellCarriesSound, setShellCarriesSound] = useState(
    () => isDesktopShell && linuxShellShareAudioReady(),
  );
  useEffect(() => {
    if (!isDesktopShell || !eligible) {
      return;
    }
    let live = true;
    void ensureLinuxShellShareAudio().then((ready) => {
      if (live) {
        setShellCarriesSound(ready);
      }
    });
    return () => {
      live = false;
    };
  }, [isDesktopShell, eligible]);
  const [soundServerEligible] = useState(
    () => isDesktopShell && isLinuxPlatform() && !isLinuxShareAudioSoundServerHintSeen(),
  );
  const [unavailableReason, setUnavailableReason] = useState(() =>
    isDesktopShell ? linuxShellShareAudioUnavailableReason() : null,
  );
  const [soundServerOpen, setSoundServerOpen] = useState(true);
  useEffect(() => {
    if (!isDesktopShell || !soundServerEligible) {
      return;
    }
    let live = true;
    void ensureLinuxShellShareAudio().then(() => {
      if (live) {
        setUnavailableReason(linuxShellShareAudioUnavailableReason());
      }
    });
    return () => {
      live = false;
    };
  }, [isDesktopShell, soundServerEligible]);
  const showSoundServer =
    soundServerEligible && unavailableReason !== null && visible && soundServerOpen;
  const show = showSoundServer || (eligible && visible && open && !shellCarriesSound && unavailableReason === null);
  // Only a shell that says `no-pactl` gets the install line; every other way
  // of being unavailable (server stopped, an older shell) gets one that does
  // not claim to know the cause.
  const context = showSoundServer
    ? unavailableReason === "no-pactl"
      ? "soundServer"
      : "soundServerOther"
    : linuxShareAudioHintContext(isDesktopShell, desktopShareCapabilities());

  if (!show) {
    return null;
  }

  return (
    <div
      role="note"
      data-linux-share-audio-hint=""
      className={cn(
        "pointer-events-auto flex max-w-[min(100%,26rem)] items-center gap-2 rounded-full bg-ink/80 py-1.5 pl-3 pr-1.5 text-xs text-paper shadow-lg ring-1 ring-ink-4/60 backdrop-blur-sm animate-rise",
        className,
      )}
    >
      <span className="min-w-0">
        {t(
          "voice.share.linuxAudioHint",
          // Taken from the prop rather than `desktopContext()`: the shell
          // flag is what makes this branch reachable from a browser test,
          // the same reason `screenCaptureEnvironment` takes its parts as
          // arguments instead of reading `isDesktopApp()` itself. The
          // Flatpak build has its own copy (`_flatpak`).
          context ? { context } : undefined,
        )}
      </span>
      <button
        type="button"
        aria-label={t("voice.share.linuxAudioHint.dismiss")}
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-paper-muted hover:bg-ink-3 hover:text-paper"
        onClick={() => {
          if (showSoundServer) {
            rememberLinuxShareAudioSoundServerHint();
            setSoundServerOpen(false);
            return;
          }
          rememberLinuxShareAudioHint();
          setOpen(false);
        }}
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
