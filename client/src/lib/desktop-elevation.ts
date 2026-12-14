/**
 * Windows Graphics Capture refuses an elevated process, so a desktop app
 * started with "Executar como administrador" cannot share a screen or a
 * window at all: every request fails with `NotReadableError`, sound or not.
 * People reach for that checkbox when something else breaks, so the generic
 * "could not capture this screen" sends them in circles. A shell with
 * `capabilities.elevationState` can say it is elevated, and the page then
 * tells them the one thing that fixes it (`electron/lib/elevation.js`).
 *
 * Fail-safe both ways: an older shell has no such capability and a shell that
 * cannot tell answers `null`. Neither is ever read as elevated, so the page
 * keeps the message it always had.
 */

import type { PqpDesktop } from "./desktop";

/** Whether `err` is the class of failure an elevated shell produces. */
export function isCaptureUnavailableError(err: unknown): boolean {
  return err instanceof Error && err.name === "NotReadableError";
}

/** True only when the shell says, in so many words, that it runs elevated. */
export async function desktopRunsElevated(
  desktop: Pick<PqpDesktop, "capabilities" | "elevationState"> | null | undefined,
): Promise<boolean> {
  if (desktop?.capabilities?.elevationState !== true || typeof desktop.elevationState !== "function") {
    return false;
  }
  try {
    const answer = await desktop.elevationState();
    return answer?.elevated === true;
  } catch {
    return false;
  }
}

/**
 * Whether a failed share should be worded as "you are running as
 * administrator": the capture-unavailable class of error AND an elevated
 * shell. Asked only after a failure, so a healthy share never pays for it.
 */
export async function shareFailedBecauseElevated(
  err: unknown,
  desktop: Pick<PqpDesktop, "capabilities" | "elevationState"> | null | undefined,
): Promise<boolean> {
  return isCaptureUnavailableError(err) && (await desktopRunsElevated(desktop));
}
