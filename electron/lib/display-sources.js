"use strict";

/**
 * Everything about "which surface is being shared" that can be decided without
 * a display attached.
 *
 * The window that shows these to a human lives in `electron/picker/`; the code
 * that talks to `desktopCapturer` lives in `main.js`. This file is the part in
 * between, and it is here so it can be tested: CI has no screens, no windows
 * and no screen-recording permission, so any logic left inline in the handler
 * is logic nothing ever runs until a user runs it.
 */

/**
 * Windows NT build from `os.release()` / `process.getSystemVersion()`.
 *
 * Windows 11 is `10.0.22000` and up. `os.release()` on Windows 11 is still
 * `10.0.22631`. Never treat major === 11.
 */
const WINDOWS_11_NT_BUILD = 22000;

function windowsNtBuild(release) {
  if (typeof release !== "string") {
    return 0;
  }
  const parts = release.split(".");
  const build = Number.parseInt(parts[2] ?? "", 10);
  return Number.isFinite(build) ? build : 0;
}

function windowsBuildAllowsOwnAudioExclude(release) {
  return windowsNtBuild(release) >= WINDOWS_11_NT_BUILD;
}

/**
 * macOS system audio: the CoreAudio Tap Chromium uses for `audio: "loopback"`
 * exists from macOS 14.2 (Sonoma). Below that `CreateCatapAudioInputStream`
 * answers null, and a loopback request whose stream cannot open fails the
 * WHOLE capture, picture included. So "is this Mac new enough" is the gate in
 * front of every macOS loopback, and anything unparsable is "no".
 *
 * `version` is `process.getSystemVersion()`: the macOS version ("14.2.1",
 * "15.0", "26.0"), NOT `os.release()`, which is the Darwin kernel number.
 */
const MAC_SYSTEM_AUDIO_MIN = { major: 14, minor: 2 };

function parseMacVersion(version) {
  if (typeof version !== "string") {
    return null;
  }
  const parts = version.split(".");
  const major = Number.parseInt(parts[0] ?? "", 10);
  const minor = Number.parseInt(parts[1] ?? "0", 10);
  if (!Number.isFinite(major)) {
    return null;
  }
  return { major, minor: Number.isFinite(minor) ? minor : 0 };
}

function macVersionAllowsSystemAudio(version) {
  const parsed = parseMacVersion(version);
  if (!parsed) {
    return false;
  }
  return (
    parsed.major > MAC_SYSTEM_AUDIO_MIN.major ||
    (parsed.major === MAC_SYSTEM_AUDIO_MIN.major &&
      parsed.minor >= MAC_SYSTEM_AUDIO_MIN.minor)
  );
}

/**
 * What the picker's audio row should show, before any surface is picked.
 *
 * THE BUG THIS EXISTS FOR (27 Sep 2026, `cap1tao`, Windows desktop app):
 * the row used to be `hidden` outright on Windows 10, because
 * `windowsLoopbackAllowed()` answered a plain boolean and the picker read it
 * as "show the checkbox or show nothing". A Windows 10 user saw a share
 * dialog with no mention of sound at all and had no way to learn that the
 * share genuinely has none to give and why, so they shared blind and then
 * asked in chat why nobody could hear the game.
 *
 * Three states, not two:
 *
 * - `"hidden"`: not Windows. There is no Windows loopback tap on macOS or
 *   Linux, and this row exists to talk about that one tap; a "sound is not
 *   available here" line under a picker that never offered sound anywhere is
 *   noise, not an explanation.
 * - `"checkbox"`: Windows 11 (NT build >= 22000). Chromium can exclude this
 *   app's own output from the mixer tap, so the checkbox is a real choice.
 * - `"explain"`: Windows 10 or older. The checkbox would be a lie: ticking it
 *   cannot exclude the call (Chromium only honours the exclude on Windows
 *   11), and offering it anyway is how the call ends up back in its own
 *   share. The picker shows one line saying so, and the one place that
 *   Windows 10 sound is real: a Chrome tab.
 *
 * macOS used to be `"hidden"` for the same reason the old Windows 10 row was,
 * and it was the same mistake: a Mac user saw a share dialog that never
 * mentioned sound and shared blind (reported 5 Nov 2026, "I cannot share
 * screen with sound on macOS"). It has three states of its own, from `mac`
 * (`{ version, armed }`; `version` is `process.getSystemVersion()`, `armed`
 * is the page's proof that it asked for sound with the runtime flag on):
 *
 * - `"checkbox"`: macOS 14.2+ and the page armed. The switch is real.
 * - `"explain-mac"`: macOS 14.2+ and nobody armed (the flag is off, or the
 *   page is older than this shell). The row says plainly that the desktop app
 *   does not carry sound on a Mac yet, and that a Chrome tab does.
 * - `"explain-mac-old"`: macOS before 14.2, which has no API for it at all.
 *   Says so and names the same Chrome tab way out.
 *
 * A version that cannot be parsed stays `"hidden"`: saying "needs macOS 14.2"
 * to a machine we could not read is an assertion nobody made.
 */
function pickerAudioState(platform, windowsRelease, mac = {}) {
  if (platform === "darwin") {
    if (parseMacVersion(mac?.version) === null) {
      return "hidden";
    }
    if (!macVersionAllowsSystemAudio(mac.version)) {
      return "explain-mac-old";
    }
    return mac.armed === true ? "checkbox" : "explain-mac";
  }
  if (platform !== "win32") {
    return "hidden";
  }
  return windowsBuildAllowsOwnAudioExclude(windowsRelease)
    ? "checkbox"
    : "explain";
}

/** Thumbnail size asked of `desktopCapturer`. */
const THUMBNAIL_SIZE = { width: 320, height: 200 };

/**
 * macOS Screen Recording pane, opened when permission is the thing standing in
 * the way. A URL rather than a sentence: "turn it on in System Settings" is
 * five clicks of hunting, and this is one.
 */
const MAC_SCREEN_SETTINGS_URL =
  "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture";

/**
 * macOS "System Audio Recording" pane, where the CoreAudio Tap's grant lives
 * (a separate TCC service from Screen Recording, `kTCCServiceAudioCapture`).
 */
const MAC_AUDIO_SETTINGS_URL =
  "x-apple.systempreferences:com.apple.preference.security?Privacy_AudioCapture";

/**
 * `desktopCapturer` ids are `screen:0:0` / `window:12345:0`. The prefix is the
 * only reliable way to tell a display from a window: names are localized by the
 * OS and a window can legitimately be called "Screen".
 */
function kindOf(id) {
  if (typeof id !== "string") {
    return null;
  }
  if (id.startsWith("screen:")) {
    return "screen";
  }
  if (id.startsWith("window:")) {
    return "window";
  }
  return null;
}

/**
 * Is `id` still among `sources`, a fresh `desktopCapturer` listing?
 *
 * The picker works from a snapshot taken when it opened, and a person can pick
 * a window and then close it before pressing Share (2026-11-16 QA: Calculator
 * quit with its tile selected). Chromium then fails the capture with a
 * `NotReadableError` ("Could not start video source"), which the client words
 * as a problem with the SOUND ("That screen's sound could not be opened"), so
 * the shell checks the surface is still there and refuses as `source-gone`
 * instead. Anything that is not a list answers true: this check may only ever
 * turn a capture that was going to fail into a clear refusal, never block one
 * that would have worked.
 */
function sourceIsListed(sources, id) {
  if (!Array.isArray(sources)) {
    return true;
  }
  return sources.some((candidate) => candidate?.id === id);
}

/**
 * Is it safe to ask `desktopCapturer.getSources` AGAIN to see whether the
 * picked window is still there?
 *
 * Not where the listing is the system's own picker. On Wayland (and in the
 * Flatpak, which is a Wayland app), Electron 44 answers `getSources` with ONE
 * generic PipeWire capturer for screens and windows alike and shows the
 * xdg-desktop-portal dialog every time it is asked (`auto_show_delegated_source_list`
 * in `electron_api_desktop_capturer.cc`). The re-check was a second portal
 * dialog ("select a window"), a new PipeWire session, and ids that never match
 * the first one, so every share ended in `source-gone`: "the window you picked
 * closed before the share started" (feedback #134, CachyOS, AppImage and
 * Flatpak, desktop 0.2.11 and 0.2.12; the check shipped in 0.2.11, #1634).
 *
 * A surface that was auto-picked was chosen a moment ago, from this very
 * request, so there is nothing stale to catch either.
 */
function shouldRecheckWindow({ platform, autoPicked = false, env = {} } = {}) {
  if (autoPicked) {
    return false;
  }
  if (platform === "linux") {
    const session = String(env.XDG_SESSION_TYPE ?? "").toLowerCase();
    if (session === "wayland" || (env.WAYLAND_DISPLAY ?? "") !== "") {
      return false;
    }
  }
  return true;
}

/**
 * A `NativeImage`, a data URL, or nothing.
 *
 * Images cannot cross IPC, so every thumbnail has to become a string before the
 * picker window can show it. An empty image is returned as `null` rather than
 * the 0x0 data URL Electron hands back, because the picker renders a labelled
 * placeholder for `null` and would otherwise render a broken `<img>`.
 */
function toDataUrl(image) {
  if (!image || typeof image.toDataURL !== "function") {
    return null;
  }
  let url;
  try {
    url = image.toDataURL();
  } catch {
    return null;
  }
  if (typeof url !== "string" || !url.startsWith("data:image/")) {
    return null;
  }
  // Electron's empty image serializes to a valid-but-blank PNG data URL. The
  // shortest real 320x200 thumbnail is far longer than this; anything at or
  // below it is the placeholder, not a picture.
  if (url.length < 64) {
    return null;
  }
  return url;
}

/**
 * Turn raw `desktopCapturer` sources into something the picker window can be
 * handed over IPC: plain data, screens before windows.
 *
 * Screens first because that is the thing most people mean, and the first tile
 * is the one pre-selected, so a one-monitor user presses Enter and shares the
 * only screen they have. Within each group the OS order is kept: on every
 * platform Electron lists the primary display first, and re-sorting would move
 * it.
 *
 * `name` is passed through as the OS gave it, including empty. `labelSources`
 * is what turns an empty one into something a person can read.
 */
function normalizeSources(sources) {
  const screens = [];
  const windows = [];
  for (const source of Array.isArray(sources) ? sources : []) {
    const kind = kindOf(source?.id);
    if (!kind) {
      continue;
    }
    const entry = {
      id: source.id,
      kind,
      name: typeof source.name === "string" ? source.name : "",
      thumbnail: toDataUrl(source.thumbnail),
      appIcon: kind === "window" ? toDataUrl(source.appIcon) : null,
    };
    (kind === "screen" ? screens : windows).push(entry);
  }
  return [...screens, ...windows];
}

/**
 * Give every surface the name it is shown under.
 *
 * Done here rather than in the picker window because naming needs i18next and
 * the picker window cannot have it: it is a `file://` page with no bundler,
 * and the web client's instance lives in a renderer it shares nothing with.
 * Building "Screen " + n in the picker instead would be a sentence assembled
 * from fragments, which is the one thing `docs/I18N.md` rules out.
 *
 * Screens are numbered within their own group: "Screen 2" has to mean the
 * second display, not the second tile on a page that also lists windows.
 *
 * `translate` is injected so this is testable without Electron on the path.
 */
function labelSources(normalized, translate) {
  let screenIndex = 0;
  return (Array.isArray(normalized) ? normalized : []).map((source) => {
    if (source.kind === "screen") {
      screenIndex += 1;
    }
    const given = typeof source.name === "string" ? source.name.trim() : "";
    if (given) {
      return { ...source, label: given };
    }
    const label =
      source.kind === "screen"
        ? translate("share.screenFallback", { index: screenIndex })
        : translate("share.windowFallback");
    return { ...source, label };
  });
}

/**
 * The one case where showing a picker is worse than not showing one.
 *
 * A list of exactly one surface offers no choice, so a dialog asking for one is
 * a click that can only ever produce the same answer. This is not the
 * single-monitor case (that machine still has windows). It is Wayland and the
 * portals that hand back one pre-picked surface, and the permission-less macOS
 * state where the only thing visible is our own window.
 */
function pickAutomatically(normalized) {
  if (!Array.isArray(normalized) || normalized.length !== 1) {
    return null;
  }
  return normalized[0].id;
}

/**
 * What macOS's screen-recording permission means for this attempt.
 *
 * `denied` is deliberately not "blocked" on macOS. Electron answers the
 * screen question with a plain preflight that only knows yes or no, so a Mac
 * that has NEVER been asked reports `denied`, exactly like one that refused.
 * The first `getSources` call is what makes macOS show its own permission
 * prompt and add the app to Privacy & Security, so refusing before that call
 * means the prompt never appears, the app is never listed, and the user is
 * sent to a Settings pane with nothing to turn on (2026-09-13, "pqp cannot
 * see your screen" on a Mac where pqp was absent from the list). Ask first,
 * then look again: the caller re-reads the status after listing, and only
 * then does `denied` get treated as the final answer.
 *
 * `restricted` is the one state that really cannot be asked (a profile or
 * parental control decided), so it stays blocked before the listing.
 *
 * Non-macOS platforms have no such gate. Windows and Linux either capture or
 * throw, and both of those are already handled where they happen.
 */
function screenPermission(platform, status) {
  if (platform !== "darwin") {
    return "ok";
  }
  if (status === "restricted") {
    return "blocked";
  }
  if (status === "denied" || status === "not-determined") {
    return "undetermined";
  }
  // "granted", "unknown", and anything a future macOS invents. `unknown` is
  // what older macOS reports for a capability it does not gate, and treating it
  // as blocked would take screen sharing away from people who have it.
  return "ok";
}

/**
 * The object Electron's display-media callback wants.
 *
 * Loopback audio is Windows-only in Chromium: asking for it anywhere else does
 * not degrade to a silent share, it fails the entire request, which is how a
 * share becomes "Could not start audio source" and hands over nothing at all.
 * It is also skipped when the page never asked for audio, so a video-only
 * request cannot be failed by an audio track nobody wanted.
 *
 * `audioRequested` is whether the page asked for a track Chromium will accept.
 * The picker checkbox is the consent that turns it into loopback; main ANDs
 * the two before calling this. This function must keep returning `"loopback"`
 * when it is true, not a homemade device id: that string is what Electron
 * documents, and from 43.4.0 the embedder remaps it to `loopbackWithoutChrome`
 * when the page asked `getDisplayMedia({ audio: { restrictOwnAudio: true } })`.
 * That device is WASAPI process-loopback excluding this app's tree, which is
 * the 23 Aug 2026 report (the call playing in this window, sent back into the
 * call). Passing `"loopbackWithoutChrome"` here fails the whole capture on
 * Windows 10. Chromium only honours the exclude on Windows 11 (NT build ≥
 * 22000). `windowsRelease` is `os.release()`, which is still `10.0.BUILD` on
 * Windows 11. Missing or below 22000 is video-only.
 *
 * The renderer still sends `audio: false` unless the user opted in
 * (`client/src/lib/screen-capture-audio.ts`). A shell that never asked for
 * audio cannot be failed by an audio track, and a v0.1.3 install that has
 * not taken this binary still needs that off switch. This picker lists
 * screens and windows, never tabs, so there is no tab-audio path for
 * `audio: false` to take away.
 *
 * THE MOUSE POINTER IS NOT ANSWERABLE HERE, and it is worth saying so because
 * this is where you would look. The callback names a SOURCE, not a capture
 * option, and Chromium then wraps every screen and every window capturer in a
 * `DesktopAndCursorComposer` with no flag between it and the embedder, so the
 * shell has no more control over the cursor than the page does. Nothing to add
 * to this function: the desktop app and the browser are in the same position,
 * which is why `client/src/lib/screen-capture-cursor.ts` treats them alike.
 *
 * Do not "helpfully" default this to loopback. A true `audioRequested` is a
 * statement that a human ticked something, and it is the only such statement
 * this function will ever get. macOS carries loopback only from 14.2 (the
 * CoreAudio Tap, see `macVersionAllowsSystemAudio`); below that loopback
 * fails the whole request, so it stays video-only. Linux stays video-only: it does NOT fail (measured on
 * Electron 44, 2026-09-27): Chromium records the default output's monitor,
 * which carries the call, and `restrictOwnAudio` is not honoured there. So
 * the Linux sound comes from `lib/linux-share-audio.js`, never from here.
 */
function captureResponse(source, platform, audioRequested, windowsRelease, macVersion) {
  if (!source) {
    return null;
  }
  // macOS: Chromium's loopback is the CoreAudio Tap from 14.2 on, and Electron
  // remaps `"loopback"` to `loopbackWithoutChrome` when the page asked
  // `restrictOwnAudio` (electron_browser_context.cc, `IS_MAC`), which taps
  // everything but Chromium's audio service process, the one that plays the
  // call. Only for a request the caller has already established is wanted
  // (page armed, picker ticked); `macVersion` undefined (an older caller that
  // never passes one) stays video-only, which is every existing call site.
  if (
    platform === "darwin" &&
    audioRequested &&
    macVersionAllowsSystemAudio(macVersion)
  ) {
    return { video: source, audio: "loopback" };
  }
  if (
    platform === "win32" &&
    audioRequested &&
    windowsBuildAllowsOwnAudioExclude(windowsRelease)
  ) {
    return { video: source, audio: "loopback" };
  }
  return { video: source };
}

module.exports = {
  THUMBNAIL_SIZE,
  MAC_SCREEN_SETTINGS_URL,
  MAC_AUDIO_SETTINGS_URL,
  MAC_SYSTEM_AUDIO_MIN,
  parseMacVersion,
  macVersionAllowsSystemAudio,
  WINDOWS_11_NT_BUILD,
  windowsNtBuild,
  windowsBuildAllowsOwnAudioExclude,
  pickerAudioState,
  kindOf,
  sourceIsListed,
  shouldRecheckWindow,
  toDataUrl,
  normalizeSources,
  labelSources,
  pickAutomatically,
  screenPermission,
  captureResponse,
};
