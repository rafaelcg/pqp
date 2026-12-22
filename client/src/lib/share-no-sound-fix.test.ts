import { describe, expect, it } from "vitest";
import type { ScreenCaptureEnvironment } from "@/lib/screen-capture-audio";
import {
  shareNoSoundFix,
  shareNoSoundFixCanRetry,
  type ShareNoSoundFixInput,
} from "./share-no-sound-fix";

const browser = {
  isDesktopShell: false,
  shellPlatform: null,
  supportsRestrictOwnAudio: true,
  osCanExcludeCallAudio: true,
  sharePickerOffersAudio: false,
  shellSystemAudio: null,
  shellLinuxShareAudio: false,
  shellMacShareAudio: false,
} as unknown as ScreenCaptureEnvironment;
const app = (over: Partial<ScreenCaptureEnvironment>) =>
  ({ ...browser, isDesktopShell: true, ...over }) as ScreenCaptureEnvironment;
const fix = (over: Partial<ShareNoSoundFixInput>) =>
  shareNoSoundFix({
    env: browser,
    platform: "windows",
    chromium: true,
    flatpak: false,
    linuxUnavailable: null,
    macPermissionMissing: false,
    ...over,
  });

describe("the fix for a share with no sound", () => {
  it("in a browser, names what that browser can really send", () => {
    expect(fix({})).toBe("screenOrTab");
    // An engine that cannot leave the call out is never offered the computer's
    // sound. The OS guess does not decide it (`canExcludeCallFromSystemAudio`):
    // where Windows strips the track after all, the notice that says so is the
    // strip's text instead.
    expect(fix({ env: { ...browser, supportsRestrictOwnAudio: false } })).toBe("tab");
    expect(fix({ env: { ...browser, osCanExcludeCallAudio: false } })).toBe("screenOrTab");
    expect(fix({ platform: "mac" })).toBe("tab");
    expect(fix({ platform: "linux" })).toBe("tab");
    expect(fix({ chromium: false })).toBe("otherBrowser");
  });

  it("in the desktop app, follows what the app says about the machine", () => {
    const linux = app({ shellPlatform: "linux", shellSystemAudio: "none" });
    expect(fix({ env: linux, platform: "linux" })).toBe("appNone");
    expect(fix({ env: linux, platform: "linux", flatpak: true })).toBe("linuxFlatpak");
    expect(fix({ env: linux, platform: "linux", linuxUnavailable: "no-pactl" })).toBe("linuxNoPactl");
    expect(fix({ env: app({ shellPlatform: "darwin", shellSystemAudio: "none" }), platform: "mac" })).toBe("appNone");
    expect(fix({ env: app({ shellPlatform: "darwin" }), platform: "mac", macPermissionMissing: true })).toBe("macPermission");
  });

  it("offers to share again only where that can carry sound", () => {
    expect(["screenOrTab", "tab", "appPicker", "appPrompt"].map((f) => shareNoSoundFixCanRetry(f as never))).toEqual([true, true, true, true]);
    expect(["otherBrowser", "appNone", "macPermission", "linuxFlatpak", "linuxNoPactl", "linuxNoSoundServer"].some((f) => shareNoSoundFixCanRetry(f as never))).toBe(false);
  });
});
