"use strict";

/**
 * "Is this shell running elevated?" (Windows, "Executar como administrador"),
 * asked once, for the page's share error.
 *
 * WHY. Windows Graphics Capture refuses an elevated process
 * (electron/electron#49684), so every screen and window share from an
 * elevated pqp fails with `NotReadableError`, with and without sound. People
 * reach for "run as administrator" precisely when something else failed (a
 * game, a permissions error), so the trap is self-inflicted and the page's
 * generic "could not capture this screen" gives them nothing to act on. With
 * this fact the page can say the one thing that fixes it: open pqp normally.
 *
 * HOW. `whoami /groups` lists the groups of the process token, and an
 * elevated token carries the "High Mandatory Level" label SID,
 * `S-1-16-12288`. A normal token, even an administrator's un-elevated one,
 * carries Medium (`S-1-16-8192`). The SID is locale-independent (the group
 * NAME is translated, the SID is not), `whoami.exe` ships in every Windows
 * since Vista, and it needs no service running (`net session` needs the
 * Server service, which a lot of machines have off) and no privilege.
 * `fltmc` would also work but is absent from stripped images. No native
 * module, and `windowsHide` keeps the console from flashing.
 *
 * WHAT "UNKNOWN" MEANS. Any error, a timeout, output with no mandatory level
 * at all: `null`. `null` is never read as elevated; the page keeps its
 * generic message. One wrong "you are admin" would send somebody to fix
 * something that is not broken.
 *
 * The answer cannot change while the process lives (a token's integrity
 * level is fixed at launch), so a known answer is probed once and kept. An
 * unknown one is asked again after a short window, so a transient failure is
 * not permanent.
 */

const HIGH_MANDATORY_LEVEL = "S-1-16-12288";
const TIMEOUT_MS = 5_000;
const RETRY_AFTER_UNKNOWN_MS = 30_000;

/**
 * `whoami /groups /fo csv /nh` output into `true` (High Mandatory Level),
 * `false` (some other mandatory level) or `null` (no label found at all).
 *
 * @param {string} stdout
 * @returns {boolean | null}
 */
function parseWhoamiGroups(stdout) {
  const text = String(stdout ?? "");
  const levels = text.match(/S-1-16-\d+/g);
  if (!levels) {
    return null;
  }
  return levels.includes(HIGH_MANDATORY_LEVEL);
}

/**
 * @param {{
 *   platform?: string,
 *   execFile: (file: string, args: string[], options: object, cb: (err: Error | null, stdout: string) => void) => void,
 *   now?: () => number,
 * }} deps
 */
function createElevationProbe({ platform = process.platform, execFile, now = () => Date.now() }) {
  /** @type {{ at: number, elevated: boolean | null } | null} */
  let cached = null;
  /** @type {Promise<{ elevated: boolean | null }> | null} */
  let inFlight = null;

  function run() {
    return new Promise((resolve) => {
      let settled = false;
      const done = (value) => {
        if (!settled) {
          settled = true;
          resolve(value);
        }
      };
      try {
        execFile(
          "whoami.exe",
          ["/groups", "/fo", "csv", "/nh"],
          { timeout: TIMEOUT_MS, windowsHide: true, encoding: "utf8" },
          (err, stdout) => done(err ? null : parseWhoamiGroups(stdout)),
        );
      } catch {
        done(null);
      }
    });
  }

  return {
    /** @returns {Promise<{ elevated: boolean | null }>} */
    async query() {
      if (platform !== "win32") {
        return { elevated: false };
      }
      if (cached && (cached.elevated !== null || now() - cached.at < RETRY_AFTER_UNKNOWN_MS)) {
        return { elevated: cached.elevated };
      }
      if (!inFlight) {
        inFlight = run().then((elevated) => {
          cached = { at: now(), elevated };
          inFlight = null;
          return { elevated };
        });
      }
      return inFlight;
    },
  };
}

module.exports = {
  HIGH_MANDATORY_LEVEL,
  RETRY_AFTER_UNKNOWN_MS,
  createElevationProbe,
  parseWhoamiGroups,
};
