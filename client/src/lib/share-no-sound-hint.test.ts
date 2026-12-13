import { describe, expect, it } from "vitest";
import {
  isChromiumUserAgent,
  shareNoSoundHint,
  shareNoSoundHintKey,
  type ShareNoSoundHintInput,
} from "./share-no-sound-hint";

/** Chrome on Windows, a silent share, nothing else said: the reported case. */
const base: ShareNoSoundHintInput = {
  hasAudio: false,
  isDesktopShell: false,
  watchParty: false,
  askedForAudio: true,
  offeredSystemAudio: true,
  soundLost: false,
  shareRaisedNotice: false,
  platform: "windows",
  chromium: true,
};

describe("shareNoSoundHint", () => {
  it("speaks for a silent Chrome share on Windows, where a screen can carry sound", () => {
    expect(shareNoSoundHint(base)).toBe("screen");
  });

  it("says tab only where the screen's sound is not on offer", () => {
    expect(shareNoSoundHint({ ...base, platform: "mac" })).toBe("tab");
    expect(shareNoSoundHint({ ...base, offeredSystemAudio: false })).toBe("tab");
  });

  it("has nothing to say about a share that carries sound", () => {
    expect(shareNoSoundHint({ ...base, hasAudio: true })).toBeNull();
  });

  it.each([
    ["the desktop app, which has its own sound path", { isDesktopShell: true }],
    ["a watch party, whose setup sheet says it", { watchParty: true }],
    ["a share whose sound failed and said so", { soundLost: true }],
    ["a share that already raised a notice about its sound", { shareRaisedNotice: true }],
    ["a request that asked for no sound", { askedForAudio: false }],
    ["Firefox and Safari, with no box to tick", { chromium: false }],
    ["Linux, where its own hint speaks", { platform: "linux" as const }],
    ["a phone", { platform: "mobile" as const }],
  ])("stays quiet for %s", (_label, change) => {
    expect(shareNoSoundHint({ ...base, ...change })).toBeNull();
  });

  it("maps each wording to its own key", () => {
    expect(shareNoSoundHintKey("screen")).toBe("voice.notice.shareNoSound");
    expect(shareNoSoundHintKey("tab")).toBe("voice.notice.shareNoSoundTab");
  });
});

describe("isChromiumUserAgent", () => {
  it("matches Chrome and Edge", () => {
    expect(
      isChromiumUserAgent(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
      ),
    ).toBe(true);
    expect(isChromiumUserAgent("Mozilla/5.0 Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0")).toBe(true);
  });

  it("does not match Firefox, Safari or nothing", () => {
    expect(isChromiumUserAgent("Mozilla/5.0 (Windows NT 10.0; rv:130.0) Gecko/20100101 Firefox/130.0")).toBe(false);
    expect(
      isChromiumUserAgent(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
      ),
    ).toBe(false);
    expect(isChromiumUserAgent(undefined)).toBe(false);
  });
});
