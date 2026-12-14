import { describe, expect, it, vi } from "vitest";
import {
  desktopRunsElevated,
  isCaptureUnavailableError,
  shareFailedBecauseElevated,
} from "./desktop-elevation";

function named(name: string): Error {
  const err = new Error("x");
  err.name = name;
  return err;
}

function shell(answer: unknown, capability = true) {
  return {
    capabilities: { elevationState: capability } as never,
    elevationState: vi.fn(async () => answer as { elevated: boolean | null }),
  };
}

describe("desktopRunsElevated", () => {
  it("is true only when the shell says elevated: true", async () => {
    expect(await desktopRunsElevated(shell({ elevated: true }))).toBe(true);
    expect(await desktopRunsElevated(shell({ elevated: false }))).toBe(false);
    expect(await desktopRunsElevated(shell({ elevated: null }))).toBe(false);
    expect(await desktopRunsElevated(shell(undefined))).toBe(false);
    expect(await desktopRunsElevated(shell("yes"))).toBe(false);
  });

  it("is false for an old shell, no shell, or a bridge that throws", async () => {
    const old = shell({ elevated: true }, false);
    expect(await desktopRunsElevated(old)).toBe(false);
    expect(old.elevationState).not.toHaveBeenCalled();
    expect(await desktopRunsElevated(undefined)).toBe(false);
    expect(await desktopRunsElevated({ capabilities: { elevationState: true } as never })).toBe(false);
    const broken = {
      capabilities: { elevationState: true } as never,
      elevationState: vi.fn(async () => {
        throw new Error("gone");
      }),
    };
    expect(await desktopRunsElevated(broken)).toBe(false);
  });
});

describe("shareFailedBecauseElevated", () => {
  it("needs the capture-unavailable error AND an elevated shell", async () => {
    const elevated = shell({ elevated: true });
    expect(await shareFailedBecauseElevated(named("NotReadableError"), elevated)).toBe(true);
    expect(await shareFailedBecauseElevated(named("NotAllowedError"), elevated)).toBe(false);
    expect(await shareFailedBecauseElevated(named("AbortError"), elevated)).toBe(false);
    expect(await shareFailedBecauseElevated("nope", elevated)).toBe(false);
    expect(
      await shareFailedBecauseElevated(named("NotReadableError"), shell({ elevated: false })),
    ).toBe(false);
  });

  it("does not ask the shell for an error that is not the capture class", async () => {
    const s = shell({ elevated: true });
    await shareFailedBecauseElevated(named("NotAllowedError"), s);
    expect(s.elevationState).not.toHaveBeenCalled();
  });
});

describe("isCaptureUnavailableError", () => {
  it("is NotReadableError only", () => {
    expect(isCaptureUnavailableError(named("NotReadableError"))).toBe(true);
    expect(isCaptureUnavailableError(named("TypeError"))).toBe(false);
    expect(isCaptureUnavailableError(null)).toBe(false);
  });
});
