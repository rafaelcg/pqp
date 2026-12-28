const {
  app,
  BrowserWindow,
  Menu,
  nativeTheme,
  Notification,
  shell,
  ipcMain,
  session,
  systemPreferences,
  desktopCapturer,
  dialog,
  globalShortcut,
  Tray,
  utilityProcess,
  MessageChannelMain,
  clipboard,
} = require("electron");
const { execFile, execFileSync, spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { loadWindowState, trackWindowState, DEFAULTS } = require("./lib/window-state");
const { readWindowHidden, trackWindowHidden } = require("./lib/window-hidden");
const { loadTheme, saveTheme, BACKGROUNDS } = require("./lib/theme-state");
const { loadLocale, saveLocale } = require("./lib/locale-state");
const { setLanguage, t } = require("./lib/i18n");
const {
  buildContextMenuTemplate,
  spellcheckLanguagesFor,
} = require("./lib/context-menu");
const { startStaticServer } = require("./lib/static-server");
const { waitForUrl, isLocalDevUrl } = require("./lib/wait-for-url");
const { classifyNavigation } = require("./lib/nav-policy");
const {
  PASSKEY_HINT_DELAY_MS,
  mayPromptForPasskey,
} = require("./lib/passkey-hint");
const { initAutoUpdate } = require("./lib/updater");
const { isFlatpak } = require("./lib/flatpak");
const {
  clearWebCache,
  clearWebCacheIfShellUpdated,
} = require("./lib/web-cache");
const { loginItemSupported } = require("./lib/login-item");
const { createDesktopAuthController } = require("./lib/desktop-auth-session");
const { createIpcGuard } = require("./lib/ipc-guard");
const { ALLOW_OVERRIDE_ENV, resolveAppUrlSource } = require("./lib/app-url");
const {
  THUMBNAIL_SIZE,
  MAC_SCREEN_SETTINGS_URL,
  MAC_AUDIO_SETTINGS_URL,
  normalizeSources,
  labelSources,
  pickAutomatically,
  screenPermission,
  captureResponse,
  sourceIsListed,
  shouldRecheckWindow,
  windowsBuildAllowsOwnAudioExclude,
  windowsNtBuild,
  pickerAudioState,
} = require("./lib/display-sources");
const { displayRequestAllowed } = require("./lib/display-origin.js");
const { createMacShareAudio } = require("./lib/mac-share-audio");
const { createShareSilentRetry, requesterKey } = require("./lib/share-silent-retry");
const { createShareRefusal } = require("./lib/share-refusal");
const {
  createLinuxShareAudio,
  SHARE_SOURCE_LABEL: LINUX_SHARE_SOURCE_LABEL,
} = require("./lib/linux-share-audio");
const {
  isAcceptableAccelerator,
  createHoldTracker,
} = require("./lib/global-ptt");
const {
  nativeHookPlatformSupport,
  macAccessibilityPermission,
  requestMacAccessibility,
  MAC_ACCESSIBILITY_SETTINGS_URL,
  MAC_INPUT_MONITORING_SETTINGS_URL,
  createNativeHookSession,
} = require("./lib/native-ptt-hook");
const { DEFAULT_RELEASE_DELAY_MS, clampReleaseDelayMs } = require("./lib/release-delay");
const {
  appUserModelId,
  shouldSetAppUserModelId,
  notificationOptions,
} = require("./lib/notify-options");
const { trayIconKind, trayIconImage } = require("./lib/tray-icon");
const {
  buildTrayTemplate,
  trayTooltip,
  closeAction,
  normalizeVoiceState,
} = require("./lib/tray-menu");
const {
  probeStatusNotifierWatcher,
  linuxTrayHostAvailable,
  trayNeedsRecreate,
} = require("./lib/tray-host");
const {
  DEFAULT_KEEP_IN_TRAY,
  loadTrayPrefs,
  saveTrayPrefs,
} = require("./lib/tray-state");
const { createShareAudioController } = require("./lib/win-share-audio-session");
const { createSharePriority } = require("./lib/share-priority");
const { createFullscreenState } = require("./lib/fullscreen-state");
const { createElevationProbe } = require("./lib/elevation");
const { screenCapturerFor } = require("./lib/capture-backend");
const { summariseGpuStatus, formatGpuStatusLine } = require("./lib/gpu-status");
const {
  PROBE_TONE_PAGE,
  wantsShareAudioProbe,
  runShareAudioProbe,
  formatShareAudioProbe,
} = require("./lib/win-share-audio-probe");

// Windows files toasts, the taskbar group and the Start entry under this id.
// It has to be set before the first Notification, and it has to be the
// installer's appId or the toast shows another name (or, unpackaged, none).
if (shouldSetAppUserModelId(process.platform)) {
  app.setAppUserModelId(appUserModelId(require("./package.json")));
}

const PROTOCOL = "pqp";
const DEFAULT_DEV_URL = "http://localhost:5173/app";
/**
 * Where a packaged build points when nothing overrides it.
 *
 * This is deliberately the hosted app rather than the client bundled into
 * `resources/client`. The API enforces a CORS allowlist in production
 * (`CORS_ALLOWED_ORIGINS`, see `server/src/lib/http.ts`), and the bundled
 * client is served from `http://127.0.0.1:<ephemeral port>` — an origin that
 * is different on every launch and therefore cannot be in any allowlist. A
 * packaged build loading it would render, then fail every single API call.
 * Loading the hosted origin means the desktop app is CORS-identical to the web
 * app, and Clerk sees an origin it already trusts.
 *
 * The bundled-client path still exists for offline and self-host use, behind
 * `PQP_LOAD_STATIC=1`; those deployments have to allow the loopback origin (or
 * leave `CORS_ALLOWED_ORIGINS` unset) themselves.
 */
const DEFAULT_PROD_URL = "https://pqp.gg/app";
const APP_PATH = "/app";

/**
 * Windows 11 (NT build ≥ 22000) can exclude this app from loopback.
 * `os.release()` on Windows 11 is still `10.0.22631`. Other platforms have
 * no mixer tap; the page must not ask for one.
 */
function canExcludeOwnAudioOnThisOs() {
  return (
    process.platform !== "win32" ||
    windowsBuildAllowsOwnAudioExclude(os.release())
  );
}

/**
 * Native share audio on Windows: WASAPI process loopback in a utility
 * process, PCM straight to the page (`lib/win-share-audio*.js`). Created on
 * first use, never on macOS or Linux, and inert until the page arms it, which
 * it only does while the `desktop_share_audio_native` runtime flag is on.
 */
let shareAudioController = null;

function forkShareAudioHost() {
  return utilityProcess.fork(path.join(__dirname, "lib", "win-share-audio-host.js"), [], {
    serviceName: "pqp share audio",
  });
}

function shareAudio() {
  if (!shareAudioController) {
    shareAudioController = createShareAudioController({
      fork: forkShareAudioHost,
      createChannel: () => new MessageChannelMain(),
      ownPid: process.pid,
      log: (message) => console.log(`[pqp] share audio: ${message}`),
      // The capture the page holds ended on its own: the app window (and only
      // it) stops its track and frees its audio graph.
      onSessionEnded: (info) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send("pqp:native-share-audio-ended", info);
        }
      },
    });
  }
  return shareAudioController;
}

/**
 * `share_high_motion_guard`, the shell's half: while a screen share is live,
 * the processes that capture, encode and carry it run one notch above normal
 * (Windows only), and go back afterwards. The page asks through
 * `pqp:share-live`, and only when the runtime flag is on for the call's
 * server; nothing here runs on its own. See `lib/share-priority.js`.
 */
const sharePriority = createSharePriority({
  platform: process.platform,
  listProcesses: () => app.getAppMetrics(),
  getPriority: (pid) => os.getPriority(pid),
  setPriority: (pid, priority) => os.setPriority(pid, priority),
  priorities: {
    NORMAL: os.constants.priority.PRIORITY_NORMAL,
    ABOVE_NORMAL: os.constants.priority.PRIORITY_ABOVE_NORMAL,
  },
  log: (line) => console.log(line),
});

/**
 * `share_game_capture_hint`, the shell's half: one question to Windows about
 * the session, asked only by the page and only when its share already looks
 * dead. See `lib/fullscreen-state.js`.
 */
const fullscreenState = createFullscreenState({
  platform: process.platform,
  execFile,
});

/**
 * Windows only: is this shell elevated ("Executar como administrador")?
 * Windows Graphics Capture refuses an elevated process, so the page words a
 * failed share differently when this says yes. See `lib/elevation.js`.
 */
const elevationProbe = createElevationProbe({
  platform: process.platform,
  execFile,
});

/** Chromium's GPU feature status, read on demand (and once at startup, below). */
function gpuStatusSummary() {
  try {
    return summariseGpuStatus(app.getGPUFeatureStatus());
  } catch {
    return summariseGpuStatus(null);
  }
}

/**
 * One low-volume line saying whether this machine encodes video on the GPU.
 * Logged when the app is ready and once more when Chromium's GPU info lands,
 * because the first read can precede the GPU process. The bundled Chromium
 * turns the Media Foundation hardware encoder on by default on Windows and
 * this shell passes no switch that would turn it off; this is how a machine
 * that ended up on the software encoder anyway shows itself.
 */
function logGpuStatus() {
  console.log(formatGpuStatusLine(gpuStatusSummary(), process.platform));
}

/** @type {BrowserWindow | null} */
let mainWindow = null;
/** @type {{ url: string, close: () => Promise<void> } | null} */
let staticServer = null;
/** @type {string | null} */
let pendingDeepLink = null;
/** @type {string | null} */
let sessionAppOrigin = null;
const desktopAuth = createDesktopAuthController({
  openExternal: (url) => shell.openExternal(url),
  send: (channel, ...args) => sendToRenderer(channel, ...args),
  getAppOrigin: () => sessionAppOrigin,
  onDelivered: () => {
    try {
      app.focus({ steal: true });
    } catch {
      // Electron without steal still gets show/focus below.
    }
    focusMainWindow();
  },
});
/** @type {BrowserWindow | null} */
let pickerWindow = null;
// Every `ipcMain` channel in this shell is registered through this guard, never
// directly. See lib/ipc-guard.js.
const ipcGuard = createIpcGuard({ ipcMain, getAppOrigin: () => sessionAppOrigin });

/** @type {Electron.Tray | null} */
let tray = null;
/** What the renderer last said about the call, for the tray icon and menu. */
let voiceState = { inCall: false, muted: false, deafened: false };
/** Whether the renderer has a signed-in session. Unknown (false) until it says. */
let signedIn = false;
/** `{ keepInTray: boolean }`, read from userData at startup. */
let trayPrefs = { keepInTray: DEFAULT_KEEP_IN_TRAY };
/** True from `before-quit` on, so the close handler stops hiding to the tray. */
let quitting = false;

/**
 * Global push-to-talk.
 *
 * `pttAccelerator` is what the renderer asked for and stays set while the app
 * window is focused; `pttRegistered` is what `globalShortcut` actually holds.
 * They differ on purpose: a registered accelerator is swallowed system-wide,
 * including by our own window, so while the window is focused the shell lets
 * go of the key and the renderer's own keydown / keyup pair does the work.
 * That pair is exact, and the global one has to infer its release from
 * auto-repeat (see lib/global-ptt.js), so the precise half wins wherever it
 * is available.
 */
/** @type {string | null} */
let pttAccelerator = null;
/** @type {string | null} */
let pttRegistered = null;
const pttHold = createHoldTracker((held) => {
  sendToRenderer("pqp:ptt-held", held);
});

/**
 * Native global push-to-talk (Tier 2): a real keyboard/mouse hook via
 * `uiohook-napi`, instead of inferring the release from `globalShortcut`
 * auto-repeat. See `lib/native-ptt-hook.js` for the full design, especially
 * the focus-swap note about uiohook-napi issue #54. This module is only
 * ever asked to listen while the window is NOT focused, same rule as
 * `pttAccelerator` above, and for the same reason.
 *
 * `pttNativeBinding` is what the renderer last asked for (a
 * `DesktopPttBinding`, see `client/src/lib/desktop.ts`), independent of
 * whether the hook is actually running right now. `uiohook` is the
 * lazily-`require`d module, or `null` when it failed to load (missing on
 * this platform's prebuild list, or genuinely not installed). Every use of
 * it is guarded, so a build that ships without it degrades to the
 * `globalShortcut` fallback rather than crashing the main process at import
 * time.
 */
/**
 * @type {{ device: "keyboard" | "mouse", code: string, ctrl: boolean, alt: boolean, shift: boolean, meta: boolean, accelerator: string | null } | null}
 */
let pttNativeBinding = null;
let pttReleaseDelayMs = DEFAULT_RELEASE_DELAY_MS;
let uiohookModule; // undefined = not attempted yet; null = load failed.

function loadUiohook() {
  if (uiohookModule !== undefined) {
    return uiohookModule;
  }
  try {
    // Lazy on purpose: a platform this prebuild does not cover (or a build
    // that stripped node_modules) must not crash the whole app at import
    // time, only degrade this one feature. See `asarUnpack` in package.json
    // for why the binary can be required at all from inside the packaged
    // asar.
    uiohookModule = require("uiohook-napi").uIOhook;
  } catch (err) {
    console.warn("[pqp] uiohook-napi unavailable, push-to-talk falls back to globalShortcut:", err?.message ?? err);
    uiohookModule = null;
  }
  return uiohookModule;
}

// Required once, here, rather than inside `syncPushToTalkRegistration`: a
// native N-API module has nothing to attach until `.start()` is called, so
// requiring it at module load costs nothing extra and `loadUiohook` is
// memoized regardless, so there is no benefit to deferring the attempt further,
// only a second code path to keep in sync.
const pttNativeSession = createNativeHookSession({
  uiohook: loadUiohook(),
  getBinding: () => pttNativeBinding,
  onHeldChange: (held) => sendToRenderer("pqp:ptt-held-native", held),
  releaseDelayMs: pttReleaseDelayMs,
  onError: (err) => {
    console.warn("[pqp] native push-to-talk hook failed to start:", err?.message ?? err);
  },
});

/**
 * Global mute / deafen hotkeys.
 *
 * Same focus-swap idea as push-to-talk above, minus the hold-tracking: these
 * two are plain toggles, so each one is a single `globalShortcut.register`
 * that fires `sendVoiceCommand` once per press, no press/release inference
 * needed.
 *
 * `globalVoiceHotkeys` is what the renderer asked for; `globalVoiceRegistered`
 * is what `globalShortcut` actually holds right now. They differ while the
 * window is focused, on purpose: the in-window path (the app menu's fixed
 * Cmd/Ctrl+Shift+M/D, or the renderer's own key listener for a remapped
 * chord) owns the key while it can see it directly, and letting go of the
 * global registration is what stops a focused press from firing twice, see
 * `syncGlobalVoiceHotkeys`.
 *
 * Gated by the renderer to calls only: `pqp:global-voice-bind` is sent with
 * both accelerators while connected and with both `null` on leave, so a
 * Cmd/Ctrl+Shift+M chord is never swallowed system-wide for someone who is
 * not even in a voice channel.
 */
/** @type {{ toggleMute: string | null, toggleDeafen: string | null }} */
let globalVoiceHotkeys = { toggleMute: null, toggleDeafen: null };
/** @type {{ toggleMute: string | null, toggleDeafen: string | null }} */
let globalVoiceRegistered = { toggleMute: null, toggleDeafen: null };

/**
 * How long the picker window gets to load before the share is abandoned.
 *
 * Only the load is timed, never the decision: a timer running while somebody
 * reads their window titles would snatch the picker away mid-thought. This
 * exists because the alternative to giving up is worse. A picker page that
 * never loads (a missing file in a bad package, a renderer that crashed on
 * start) leaves `getDisplayMedia` pending forever, and a promise that never
 * settles is a share button that does nothing at all and says nothing about
 * it, which is the exact bug class this whole change is here to remove.
 */
const PICKER_LOAD_TIMEOUT_MS = 12_000;

function resolveClientDist() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "client");
  }
  return path.resolve(__dirname, "../client/dist");
}

/**
 * Serving the bundled client is opt-in, never the default.
 *
 * It used to be what a packaged build did automatically, which produced an
 * origin of `http://127.0.0.1:<random>` — see DEFAULT_PROD_URL for why that
 * cannot work against an API with a CORS allowlist.
 */
function wantsStaticLoad() {
  const flag = process.env.PQP_LOAD_STATIC;
  return flag === "1" || flag === "true";
}

/**
 * Desktop shell always opens the main app (`/app`), not the marketing landing page.
 * Explicit non-root paths on PQP_APP_URL / VITE_APP_URL are preserved.
 */
function ensureAppPath(url) {
  try {
    const parsed = new URL(url);
    if (parsed.pathname === "/" || parsed.pathname === "") {
      parsed.pathname = APP_PATH;
    }
    return parsed.toString();
  } catch {
    return url;
  }
}

function remoteOrDevUrl() {
  const picked = resolveAppUrlSource({
    env: process.env,
    isPackaged: app.isPackaged,
    prodUrl: DEFAULT_PROD_URL,
    devUrl: DEFAULT_DEV_URL,
  });
  if (picked.ignored) {
    console.warn(
      `[pqp] ignoring PQP_APP_URL / VITE_APP_URL in a packaged build; loading ${DEFAULT_PROD_URL}. Set ${ALLOW_OVERRIDE_ENV}=1 to test an installed build against another site.`,
    );
  } else if (app.isPackaged && picked.source === "override") {
    console.warn(`[pqp] ${ALLOW_OVERRIDE_ENV} is set: this installed build loads a non-default site.`);
  }
  return ensureAppPath(picked.url);
}

/**
 * Map `pqp://…` deep links to in-app paths under `/app`.
 * Examples:
 *   pqp://                     → /app
 *   pqp://open                 → /app
 *   pqp://server/a/channel/b   → /app/server/a/channel/b
 *   pqp://app/invite/xyz       → /app/invite/xyz
 */
function deepLinkToAppPath(url) {
  if (!url || typeof url !== "string" || !url.startsWith(`${PROTOCOL}://`)) {
    return APP_PATH;
  }
  try {
    const parsed = new URL(url);
    const host = parsed.hostname;
    const rest = parsed.pathname.replace(/^\/+|\/+$/g, "");
    const segments = [host, rest].filter(Boolean).join("/");
    if (!segments || segments === "open" || segments === "app") {
      return APP_PATH;
    }
    if (segments.startsWith("app/")) {
      return `/${segments}`;
    }
    return `${APP_PATH}/${segments}`;
  } catch {
    return APP_PATH;
  }
}

/**
 * Constrain a renderer-supplied route to an in-app path. `//host` is the case
 * that matters: it parses as protocol-relative, so without this a click could
 * navigate the shell off its own origin.
 */
function sanitizeAppPath(value) {
  if (typeof value !== "string" || !value.startsWith(`${APP_PATH}/`)) {
    return APP_PATH;
  }
  return value.includes("\\") || value.startsWith(`${APP_PATH}//`)
    ? APP_PATH
    : value;
}

async function resolveAppUrl() {
  if (wantsStaticLoad()) {
    const dist = resolveClientDist();
    const indexHtml = path.join(dist, "index.html");
    if (!fs.existsSync(indexHtml)) {
      throw new Error(
        `Static client not found at ${indexHtml}. Build the client first (pnpm --filter @pqp/client build) or set PQP_APP_URL / VITE_APP_URL.`,
      );
    }
    staticServer = await startStaticServer(dist);
    return ensureAppPath(staticServer.url);
  }

  const url = remoteOrDevUrl();
  if (!app.isPackaged && isLocalDevUrl(url)) {
    // Wait on origin — Vite may not have the SPA path ready as a distinct resource.
    const origin = new URL(url).origin;
    console.log(`[pqp] Waiting for Vite at ${origin} …`);
    await waitForUrl(origin);
  }
  return url;
}

/**
 * Tell somebody stuck on a Google passkey prompt where the escape hatch is.
 *
 * Electron has no platform authenticator, so the ceremony never completes and
 * Google's page waits forever with no error. We cannot finish it and we will
 * not inject anything into Google's page to try (see lib/passkey-hint.js), so
 * the shell speaks from outside the page: it retitles the window, and if the
 * page is still sitting there after a while it says plainly to use "Try
 * another way".
 *
 * Everything here is best-effort and guarded. A hint that throws would take a
 * working sign-in down with it, which is a far worse outcome than a passkey
 * prompt nobody explained.
 */
function attachPasskeyHint(win) {
  if (!win || win.isDestroyed()) {
    return;
  }
  let timer = null;
  let shown = false;

  const clear = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const onUrl = (url) => {
    if (!mayPromptForPasskey(url)) {
      // Moved on (consent screen, redirect back to Clerk). Whatever it is now,
      // it is not the ceremony we cannot finish.
      clear();
      return;
    }
    try {
      win.setTitle(t("passkey.windowTitle"));
    } catch {
      // A window that will not take a title still gets the dialog below.
    }
    if (shown || timer) {
      return;
    }
    timer = setTimeout(() => {
      timer = null;
      if (shown || win.isDestroyed()) {
        return;
      }
      // Re-check: 22 seconds is long enough to have left the page.
      let current = "";
      try {
        current = win.webContents.getURL();
      } catch {
        return;
      }
      if (!mayPromptForPasskey(current)) {
        return;
      }
      shown = true;
      try {
        dialog.showMessageBox(win, {
          type: "info",
          title: t("passkey.hintTitle"),
          message: t("passkey.hintTitle"),
          detail: t("passkey.hintBody"),
          buttons: [t("passkey.hintDismiss")],
          defaultId: 0,
          noLink: true,
        });
      } catch {
        // Nothing to fall back to; the window still carries the title.
      }
    }, PASSKEY_HINT_DELAY_MS);
  };

  // `did-navigate-in-page` matters: Google moves between challenge steps
  // without a full navigation, and the passkey step is often one of those.
  win.webContents.on("did-navigate", (_event, url) => onUrl(url));
  win.webContents.on("did-navigate-in-page", (_event, url) => onUrl(url));
  win.once("closed", clear);

  try {
    onUrl(win.webContents.getURL());
  } catch {
    // Not loaded yet; the navigation events will catch it.
  }
}

function sendToRenderer(channel, ...args) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return false;
  }
  mainWindow.webContents.send(channel, ...args);
  return true;
}

function focusMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
}

/**
 * One live notification per channel. Electron has no `tag` semantics of its
 * own, so a burst is collapsed by closing the previous one for that channel
 * before showing the replacement.
 *
 * @type {Map<string, Electron.Notification>}
 */
const liveNotifications = new Map();

function showNotification({ title, body, tag, path: appPath, silent }) {
  if (!Notification.isSupported()) {
    return;
  }
  const key = tag || appPath;
  liveNotifications.get(key)?.close();

  // The OS owns Do Not Disturb; overriding it is how a chat app ends up muted
  // at the system level and never heard from again. The alert sound is the
  // renderer's call: silent while the app plays its own cue, the OS sound when
  // app sounds are off (see lib/notify-options.js).
  const notification = new Notification(notificationOptions({ title, body, silent }));
  notification.on("click", () => {
    liveNotifications.delete(key);
    focusMainWindow();
    sendToRenderer("pqp:notification-click", appPath);
  });
  notification.on("close", () => {
    if (liveNotifications.get(key) === notification) {
      liveNotifications.delete(key);
    }
  });
  liveNotifications.set(key, notification);
  notification.show();

  // The OS banner alone can go unseen — Do Not Disturb, a "silent" banner
  // style, or the window simply buried under others. flashFrame bounces the
  // dock icon (macOS) or flashes the taskbar (Windows/most Linux WMs) until
  // the window is focused again, which is the same nudge a ringing call or a
  // waiting mention gets on every other platform.
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isFocused()) {
    mainWindow.flashFrame(true);
  }
}

function applyBadgeCount(count) {
  // macOS and most Linux desktops draw a real number; Windows has no dock, so
  // a taskbar flash is the equivalent nudge. An overlay icon would be better
  // but needs an icon asset the repo does not ship yet.
  if (typeof app.setBadgeCount === "function") {
    app.setBadgeCount(count);
  }
  if (process.platform === "win32" && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.flashFrame(count > 0 && !mainWindow.isFocused());
  }
}

function handleDeepLink(url) {
  if (!url || typeof url !== "string") {
    return;
  }
  if (!url.startsWith(`${PROTOCOL}://`)) {
    return;
  }
  // Prefer /app/… paths so the renderer never lands on marketing `/`.
  const appPath = deepLinkToAppPath(url);
  pendingDeepLink = appPath;
  sendToRenderer("pqp:deep-link", appPath);
}

function registerProtocolClient() {
  if (process.defaultApp) {
    if (process.argv.length >= 2) {
      app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [
        path.resolve(process.argv[1]),
      ]);
    }
  } else {
    app.setAsDefaultProtocolClient(PROTOCOL);
  }
}

/** View > "Reload and clear cache": the cached site is dropped, then the page is fetched fresh. */
async function reloadCleanFromNetwork() {
  try {
    await clearWebCache(session.defaultSession);
  } catch (err) {
    // NOT reloaded: with the worker still in place a reload would show the same
    // stale site and throw away whatever the person had half typed. Say so, and
    // let them retry.
    console.warn("[pqp] could not clear the cached site:", err?.message ?? err);
    dialog.showErrorBox(app.name, t("menu.reloadCleanFailed"));
    return;
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.reloadIgnoringCache();
  }
}

/**
 * Point Chromium's spellchecker at the app's language rather than whatever the
 * OS happens to report (a Brazilian on an English Windows got English
 * underlines on every Portuguese word). macOS uses the system checker and
 * ignores this; elsewhere a dictionary not on disk is downloaded once on first
 * use, so offline it simply stays unchecked. See `spellcheckLanguagesFor`.
 */
function applySpellcheckLanguages(locale) {
  try {
    const ses = session.defaultSession;
    const languages = spellcheckLanguagesFor(locale, ses.availableSpellCheckerLanguages);
    if (languages.length > 0) {
      ses.setSpellCheckerLanguages(languages);
    }
  } catch (err) {
    console.error("[pqp] spellcheck languages:", err?.message || err);
  }
}

/**
 * The text context menu: spelling suggestions, "Add to dictionary", and the
 * standard cut/copy/paste. Nothing else gets a native menu (see
 * `lib/context-menu.js`), and the app's own React menus never reach here.
 */
function attachContextMenu(win) {
  win.webContents.on("context-menu", (_event, params) => {
    const template = buildContextMenuTemplate(params, t, {
      replaceMisspelling: (word) => win.webContents.replaceMisspelling(word),
      addToDictionary: (word) =>
        win.webContents.session.addWordToSpellCheckerDictionary(word),
    });
    if (template.length === 0) {
      return;
    }
    Menu.buildFromTemplate(template).popup({ window: win });
  });
}

function createAppMenu() {
  const isMac = process.platform === "darwin";

  /** @type {Electron.MenuItemConstructorOptions[]} */
  const template = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: "about" },
              { type: "separator" },
              { role: "services" },
              { type: "separator" },
              { role: "hide" },
              { role: "hideOthers" },
              { role: "unhide" },
              { type: "separator" },
              { role: "quit" },
            ],
          },
        ]
      : []),
    {
      label: t("menu.edit"),
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        ...(isMac
          ? [
              { role: "pasteAndMatchStyle" },
              { role: "delete" },
              { role: "selectAll" },
              { type: "separator" },
              {
                label: t("menu.speech"),
                submenu: [{ role: "startSpeaking" }, { role: "stopSpeaking" }],
              },
            ]
          : [{ role: "delete" }, { type: "separator" }, { role: "selectAll" }]),
      ],
    },
    {
      label: t("menu.view"),
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        // For support: drops the cached site (HTTP cache, service worker and its
        // precache; NOT the sign-in) and reloads from the network. The answer
        // for "the app shows an old version of the site", which is what a
        // plain Reload cannot do while a service worker is answering for the
        // page (see `lib/web-cache.js`).
        {
          label: t("menu.reloadClean"),
          accelerator: "CommandOrControl+Shift+Alt+R",
          click: () => {
            void reloadCleanFromNetwork();
          },
        },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
        { type: "separator" },
        {
          label: t("menu.toggleMute"),
          accelerator: "CommandOrControl+Shift+M",
          click: () => {
            sendToRenderer("pqp:toggle-mute");
          },
        },
        {
          label: t("menu.toggleDeafen"),
          accelerator: "CommandOrControl+Shift+D",
          click: () => {
            sendToRenderer("pqp:toggle-deafen");
          },
        },
      ],
    },
    {
      label: t("menu.window"),
      submenu: [
        { role: "minimize" },
        { role: "zoom" },
        ...(isMac
          ? [
              { type: "separator" },
              { role: "front" },
              { type: "separator" },
              { role: "window" },
            ]
          : [{ role: "close" }]),
      ],
    },
    {
      role: "help",
      submenu: [
        {
          label: t("menu.toggleMuteHelp"),
          click: () => {
            sendToRenderer("pqp:toggle-mute");
          },
        },
        {
          label: t("menu.toggleDeafenHelp"),
          click: () => {
            sendToRenderer("pqp:toggle-deafen");
          },
        },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/**
 * `fullscreen` is in here for the same reason `display-capture` is, and it was
 * missing for the same reason: Chromium does not decide it, the embedder does.
 *
 * `element.requestFullscreen()` arrives here as a permission request. An
 * embedder that answers `false` does not reject the renderer's promise — it
 * leaves it **pending forever**. No `fullscreenerror`, no `fullscreenchange`,
 * no rejection, so every `catch` in the client is dead code and the button
 * does nothing at all. Reported verbatim as "the new full screen buttons work
 * great on web, but dont work on electron", and reproduced by handing this
 * exact set to a bare BrowserWindow.
 *
 * `automatic-fullscreen` is deliberately NOT here: that is fullscreen with no
 * user gesture, and every fullscreen in this app is a button press.
 */
const ALLOWED_PERMISSIONS = new Set([
  "media",
  "mediaKeySystem",
  "notifications",
  "clipboard-sanitized-write",
  "clipboard-read",
  "display-capture",
  "fullscreen",
]);

/**
 * macOS gates the microphone behind TCC, which is a *system* prompt separate
 * from the Chromium permission the renderer asked for. Granting the Chromium
 * one without the system one produces a stream of silence with no error
 * anywhere — the failure mode is "nobody can hear me", not a denied promise.
 *
 * `NSMicrophoneUsageDescription` in the Info.plist (electron-builder
 * `mac.extendInfo`) is what lets the prompt appear at all; without it macOS
 * denies silently. `com.apple.security.device.audio-input` in the entitlements
 * is what lets it appear under the hardened runtime.
 */
async function ensureMacMediaAccess(mediaTypes) {
  if (process.platform !== "darwin") {
    return;
  }
  const wanted = Array.isArray(mediaTypes) && mediaTypes.length > 0
    ? mediaTypes
    : ["audio"];
  for (const type of wanted) {
    if (type !== "audio" && type !== "video") {
      continue;
    }
    const kind = type === "audio" ? "microphone" : "camera";
    try {
      if (systemPreferences.getMediaAccessStatus(kind) === "not-determined") {
        await systemPreferences.askForMediaAccess(kind);
      }
    } catch (err) {
      console.warn(`[pqp] ${kind} access request failed:`, err?.message ?? err);
    }
  }
}

/** macOS screen-recording grant, or "ok" everywhere it does not exist. */
function macScreenAccessStatus() {
  if (process.platform !== "darwin") {
    return "granted";
  }
  try {
    return systemPreferences.getMediaAccessStatus("screen");
  } catch {
    // A macOS that will not answer is not a macOS that has said no.
    return "unknown";
  }
}

/** Parent for a modal, or null when the app window is gone. */
function dialogParent() {
  return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
}

async function showModal(options) {
  const parent = dialogParent();
  try {
    return parent
      ? await dialog.showMessageBox(parent, options)
      : await dialog.showMessageBox(options);
  } catch {
    return { response: -1 };
  }
}

/**
 * Say that macOS is the one refusing, and offer the switch.
 *
 * Without this the app has no screens to show, shows none, and looks broken.
 * That is the failure shape already fixed twice this week: a control that does
 * nothing and explains nothing. The OS prompt macOS raises on the first
 * attempt is not a substitute, because the grant only takes effect after a
 * relaunch, so somebody who says yes to it still gets an empty picker until
 * they quit and reopen. The copy says that in as many words.
 */
async function explainScreenPermission() {
  const { response } = await showModal({
    type: "warning",
    title: t("share.permissionTitle"),
    message: t("share.permissionTitle"),
    detail: t("share.permissionBody"),
    buttons: [t("share.permissionOpen"), t("share.permissionDismiss")],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  if (response === 0) {
    shell.openExternal(MAC_SCREEN_SETTINGS_URL).catch(() => {});
  }
}

/** Nothing to offer, and no permission story to tell about it. */
async function explainNoSources() {
  await showModal({
    type: "warning",
    title: t("share.failedTitle"),
    message: t("share.failedTitle"),
    detail: t("share.failedBody"),
    buttons: [t("share.failedDismiss")],
    defaultId: 0,
    noLink: true,
  });
}

/**
 * Put the surfaces in front of the user and wait for an answer.
 *
 * WHY THIS IS A SHELL WINDOW AND NOT REACT. The obvious place for a picker is
 * the client, which already has components, styling and i18n. It is the wrong
 * place. The packaged shell loads the *hosted* client (see DEFAULT_PROD_URL),
 * so the renderer inside any given install is whatever was deployed to Pages
 * today, not what shipped with the binary. A picker over there would mean this
 * handler sending an IPC message and waiting for a reply from code that may
 * predate the message entirely, and there is no reply to wait for: the promise
 * never settles, `getDisplayMedia` hangs, and the share button dies silently
 * in exactly the shells that most need the fix. A `file://` page inside the
 * bundle cannot skew away from the main process that talks to it.
 *
 * Resolves with `{ id, shareAudio }`, or `{ refused }` for every way of saying
 * no: `"cancelled"` for the Cancel button, Escape or closing the window,
 * `"picker-failed"` for a page that never loads, `"busy"` while another
 * picker is open (`lib/share-refusal.js` hands the reason to the page).
 * `shareAudio` is only meaningful on Windows; the handler still ignores it
 * everywhere else. `offersNativeAudio` is true when the shell's own per-process capture is armed for this share, which draws the sound box on any Windows.
 */
function showSourcePicker(labeled, offersNativeAudio, macAudioArmed = false) {
  // One at a time. A second voice channel asking mid-decision would stack two
  // identical windows with no way to tell which call each belongs to.
  if (pickerWindow && !pickerWindow.isDestroyed()) {
    pickerWindow.focus();
    return Promise.resolve({ refused: "busy" });
  }

  return new Promise((resolve) => {
    const parent = dialogParent();
    const dark = nativeTheme.shouldUseDarkColors;
    const win = new BrowserWindow({
      width: 760,
      height: 560,
      minWidth: 460,
      minHeight: 360,
      parent: parent ?? undefined,
      modal: parent !== null,
      show: false,
      title: t("share.title"),
      backgroundColor: dark ? "#1c1c1f" : "#ffffff",
      autoHideMenuBar: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      webPreferences: {
        preload: path.join(__dirname, "picker", "preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    pickerWindow = win;

    let settled = false;
    let loadTimer = setTimeout(() => {
      loadTimer = null;
      console.warn("[pqp] share picker never finished loading");
      finish({ refused: "picker-failed" });
    }, PICKER_LOAD_TIMEOUT_MS);

    // Every one of these channels is answered only for this window's own
    // webContents. The app window has a different preload and cannot reach
    // them, but an ipcMain channel is global and this is one line.
    // `ipcGuard.check` with `sender` accepts exactly this webContents and logs a
    // rejection like every other channel (the picker is a file:// page, so it
    // has no web origin to match).
    const fromPicker = (event, channel) =>
      !win.isDestroyed() && ipcGuard.check(event, channel, { sender: win.webContents });

    const onLoad = (event) =>
      fromPicker(event, "pqp:picker-load")
        ? {
            sources: labeled,
            dark,
// "hidden" (mac/Linux), "checkbox" (Windows 11, a real choice, or any
            // Windows while the shell's own capture is armed for this share;
            // drawn as a sound row whose switch starts ON, see
            // `picker/audio-state.js`) or
            // "explain" (Windows 10, where the checkbox would be a lie). See
            // `pickerAudioState` for why this replaced a plain boolean.
            audioState: offersNativeAudio
              ? "checkbox"
              : pickerAudioState(process.platform, os.release(), {
                  version: macShareAudio.status().version,
                  armed: macAudioArmed,
                }),
            strings: {
              title: t("share.title"),
              subtitle: t("share.subtitle"),
              groupScreens: t("share.groupScreens"),
              groupWindows: t("share.groupWindows"),
              noPreview: t("share.noPreview"),
              cancel: t("share.cancel"),
              confirm: t("share.confirm"),
              empty: t("share.empty"),
              shareAudio: t("share.audio"),
              shareAudioHint:
                process.platform === "darwin"
                  ? t("share.audioHintMac")
                  : t("share.audioHint"),
              shareAudioOffNote: t("share.audioOffNote"),
              shareAudioWin10: t("share.audioWin10Unavailable"),
              shareAudioWin10Hint: t("share.audioWin10UnavailableHint"),
              shareAudioMac: t("share.audioMacUnavailable"),
              shareAudioMacHint: t("share.audioMacUnavailableHint"),
              shareAudioMacOld: t("share.audioMacOld"),
              shareAudioMacOldHint: t("share.audioMacOldHint"),
            },
          }
        : null;

    const onReady = (event) => {
      if (!fromPicker(event, "pqp:picker-ready") || loadTimer === null) {
        return;
      }
      clearTimeout(loadTimer);
      loadTimer = null;
    };

    const onChoose = (event, sourceId, shareAudio) => {
      if (!fromPicker(event, "pqp:picker-choose") || typeof sourceId !== "string") {
        return;
      }
      finish({ id: sourceId, shareAudio: shareAudio === true });
    };

    const onCancel = (event) => {
      if (!fromPicker(event, "pqp:picker-cancel")) {
        return;
      }
      finish({ refused: "cancelled" });
    };

    function finish(choice) {
      if (settled) {
        return;
      }
      settled = true;
      if (loadTimer !== null) {
        clearTimeout(loadTimer);
        loadTimer = null;
      }
      ipcMain.removeHandler("pqp:picker-load");
      ipcMain.removeListener("pqp:picker-ready", onReady);
      ipcMain.removeListener("pqp:picker-choose", onChoose);
      ipcMain.removeListener("pqp:picker-cancel", onCancel);
      resolve(choice);
      if (!win.isDestroyed()) {
        win.close();
      }
    }

    // `handle` throws on a channel that already has one, and a throw here
    // escapes into the display-media handler and kills the share. The
    // one-at-a-time guard above should make this impossible; this makes the
    // impossible case a no-op instead of a broken button.
    ipcMain.removeHandler("pqp:picker-load");
    ipcMain.handle("pqp:picker-load", onLoad);
    ipcMain.on("pqp:picker-ready", onReady);
    ipcMain.on("pqp:picker-choose", onChoose);
    ipcMain.on("pqp:picker-cancel", onCancel);

    win.once("ready-to-show", () => {
      if (!win.isDestroyed()) {
        win.show();
      }
    });

    // The titlebar close button, or the whole app quitting mid-decision.
    // Closing without choosing is a cancel, not a failure.
    win.on("closed", () => {
      if (pickerWindow === win) {
        pickerWindow = null;
      }
      finish({ refused: "cancelled" });
    });

    win.webContents.on("did-fail-load", (_e, code, description) => {
      console.warn(`[pqp] share picker failed to load: ${code} ${description}`);
      finish({ refused: "picker-failed" });
    });
    win.webContents.on("render-process-gone", () => {
      finish({ refused: "picker-failed" });
    });

    // Nothing in this window may navigate anywhere, ever. It renders window
    // titles from other applications and a stray `target=_blank` would be the
    // only way out of a page that has no links in it.
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event) => event.preventDefault());

    win.loadFile(path.join(__dirname, "picker", "index.html")).catch((err) => {
      console.warn("[pqp] share picker load failed:", err?.message ?? err);
      finish({ refused: "picker-failed" });
    });
  });
}

/**
 * The computer's sound in a Linux share, minus the call. See
 * `lib/linux-share-audio.js` for the routing and why it is not Chromium's own
 * loopback. Null off Linux, so nothing below can reach `pactl` on a Mac.
 *
 * `LC_ALL=C` because `pactl`'s long listings are translated; the timeout
 * because a sound server that hangs must cost a share its sound, never the
 * share itself.
 */
const PACTL_ENV = { ...process.env, LC_ALL: "C" };

/**
 * A file that exists only while a share bus may be loaded. It is the one thing
 * that lets the next launch look for a crashed session's leftovers: with no
 * marker, startup never talks to the user's sound server at all, which is what
 * every Linux install without this feature (or with its flag off) must see.
 */
function linuxShareAudioMarkerPath() {
  return path.join(app.getPath("userData"), "linux-share-audio-active");
}

function setLinuxShareAudioMarker(active) {
  try {
    if (active) {
      fs.writeFileSync(linuxShareAudioMarkerPath(), String(Date.now()));
    } else {
      fs.rmSync(linuxShareAudioMarkerPath(), { force: true });
    }
  } catch {
    // A marker that cannot be written costs a crash its startup cleanup; the
    // next share's own start clears leftovers anyway.
  }
}

/**
 * What the last Linux share did with every playback stream it saw (app name,
 * binary, process ids, whether it is pqp's, and what happened: linked, moved,
 * refused with the sound server's own words, kept out). Written only while a
 * share runs or as it ends, so a bug report can be one `cat` instead of a
 * guessing game. App names only, the same ones the desktop's sound settings
 * show; nothing from the call.
 */
function linuxShareAudioReportPath() {
  return path.join(app.getPath("logs"), "linux-share-audio.json");
}

function writeLinuxShareAudioReport(report) {
  if (!report) {
    return;
  }
  try {
    fs.mkdirSync(path.dirname(linuxShareAudioReportPath()), { recursive: true, mode: 0o700 });
    // Owner-only: it lists which apps were playing, which is nobody else's
    // business on a shared machine with a traversable home directory.
    fs.writeFileSync(
      linuxShareAudioReportPath(),
      `${JSON.stringify({ shell: app.getVersion(), writtenAt: new Date().toISOString(), ...report }, null, 2)}\n`,
      { mode: 0o600 },
    );
    fs.chmodSync(linuxShareAudioReportPath(), 0o600);
  } catch {
    // A report that cannot be written costs the next bug report its detail.
  }
}

/** `execFile` that hands the tool's stderr back on failure ("Failure: Invalid argument"). */
function runLinuxAudioTool(tool, args) {
  return new Promise((resolve, reject) => {
    execFile(
      tool,
      args,
      // `pw-dump` of a busy desktop is a few hundred kilobytes of JSON.
      { env: PACTL_ENV, timeout: 5000, maxBuffer: 32 * 1024 * 1024 },
      (err, stdout, stderr) =>
        err ? reject(Object.assign(err, { stderr: String(stderr ?? "") })) : resolve(String(stdout)),
    );
  });
}

/**
 * The Flathub build (`flatpak/gg.pqp.pqp.yml`). Inside it the shell builds no
 * share audio bus: the call is told apart from other apps by process id, and
 * in the sandbox those are pqp's own namespace ids, which another Flatpak's
 * streams can report too. Not offered rather than half working; the page shows
 * the Flatpak copy instead (`capabilities.flatpak`). See `lib/flatpak.js`.
 */
const runningInFlatpak = isFlatpak();

const linuxShareAudio =
  process.platform === "linux" && !runningInFlatpak
    ? createLinuxShareAudio({
        onActive: setLinuxShareAudioMarker,
        onReport: writeLinuxShareAudioReport,
        run: (args) => runLinuxAudioTool("pactl", args),
        // PipeWire's own tools, for linking instead of moving. The module asks
        // for `pw-dump` and `pw-link` only, and only once a share has started.
        runPw: (tool, args) => runLinuxAudioTool(tool, args),
        subscribe: () => {
          try {
            const child = spawn("pactl", ["subscribe"], {
              env: PACTL_ENV,
              stdio: ["ignore", "pipe", "ignore"],
            });
            child.on("error", () => {});
            return child;
          } catch {
            return null;
          }
        },
        // Every process of this app, the audio service included: that is the
        // one whose streams carry the call.
        ownPids: () => new Set(app.getAppMetrics().map((m) => String(m.pid))),
        // Our own executable's name: a second way to recognise the call, for
        // a stream whose process ids say nothing useful.
        ownBinaries: () => new Set([path.basename(process.execPath)]),
        log: (...parts) => console.log("[pqp] linux share audio:", ...parts),
      })
    : null;

/**
 * macOS system audio (`lib/mac-share-audio.js`): Chromium's CoreAudio Tap
 * with this app's own audio process excluded. The object holds only the arm
 * and the OS-version gate; the capture is Chromium's.
 */
const macShareAudio = createMacShareAudio();

let linuxShareAudioStartSeq = 0;

const shareSilentRetry = createShareSilentRetry();

// Why the last request was answered with nothing (`lib/share-refusal.js`):
// every refusal reaches the page as the same `AbortError: Invalid capture
// constraints`, and this is how the page tells a Cancel from a failure.
const shareRefusal = createShareRefusal();

/** How long a share may wait on the sound server before going out silent. */
const LINUX_SHARE_AUDIO_START_TIMEOUT_MS = 3000;

async function startLinuxShareAudio() {
  if (!linuxShareAudio) {
    return { ok: false, reason: "not-linux" };
  }
  let timer = null;
  const requested = ++linuxShareAudioStartSeq;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(
      () => resolve({ ok: false, reason: "timeout" }),
      LINUX_SHARE_AUDIO_START_TIMEOUT_MS,
    );
  });
  const starting = linuxShareAudio.start();
  try {
    const outcome = await Promise.race([starting, timeout]);
    if (outcome.reason === "timeout") {
      // This share is going out silent, so a bus that finishes loading later
      // would reroute other apps for nobody. Take it down when it lands,
      // unless a newer share asked for one in the meantime.
      starting
        .then((late) => {
          if (late?.ok && requested === linuxShareAudioStartSeq) {
            return linuxShareAudio.stop();
          }
          return undefined;
        })
        .catch(() => {});
    }
    return outcome;
  } catch (err) {
    console.warn("[pqp] linux share audio failed to start:", err?.message ?? err);
    return { ok: false, reason: "error" };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Is this window still on the machine? A fresh listing with no thumbnails (the
 * cost of the question is the list, not a screenshot of every surface). A
 * listing that throws answers true: see `sourceIsListed`.
 */
async function windowStillListed(id) {
  try {
    const now = await desktopCapturer.getSources({
      types: ["window"],
      thumbnailSize: { width: 0, height: 0 },
      fetchWindowIcons: false,
    });
    return sourceIsListed(now, id);
  } catch (err) {
    console.warn("[pqp] could not re-check the chosen window:", err?.message ?? err);
    return true;
  }
}

/**
 * The whole "which surface?" decision, from permission to callback payload.
 *
 * Order matters. macOS raises its own screen-recording prompt on the FIRST
 * `getSources` call, so the permission state is read twice: once to skip the
 * listing only when macOS says it can never be granted (`restricted`), and
 * once after, because that listing is what produced whatever answer we now
 * have. `denied` before the listing is NOT a final answer: Electron's screen
 * preflight cannot tell "refused" from "never asked" (see `screenPermission`),
 * and 0.1.5 to 0.1.7 treated it as one, so no Mac was ever prompted. A macOS
 * without the grant does not fail this call, which would be easy to handle. It
 * returns a plausible-looking list of nothing useful, and the only way to know
 * is to ask again.
 */
async function chooseDisplaySource(audioRequested, requester = null) {
  const platform = process.platform;
  // Read first and exactly once per request: an arm is good for the next
  // share only, including one that ends at the permission dialog below.
  const nativeAudio = platform === "win32" && shareAudioController?.consumeArm() === true;
  // Same rule on Linux: the page arms right before a share it has asked the
  // person about, with the runtime flag on. A request that merely carries
  // `audioRequested` (a console probe, a stale page) never builds the bus.
  const linuxAudioArmed = platform === "linux" && linuxShareAudio?.consumeArm() === true;
  // Same rule on macOS (14.2+): the page arms only with the runtime flag on
  // and the shell's capability, so a request that merely carries
  // `audioRequested` is never answered with loopback. Read first and once, for
  // the same reason as the other two: an arm is good for the next request only.
  const macAudioArmed = platform === "darwin" && macShareAudio.consumeArm() === true;
  // Whatever the last share left running belongs to a share that is over.
  shareAudioController?.stop();

  // PQP-31: the previous request carried loopback, Chromium could not open
  // it and failed the whole capture, and the page armed a video-only retry.
  // Same surface, no picker, no sound, and only for the frame that armed it.
  const silentRetrySource = shareSilentRetry.take(audioRequested, requester);
  if (silentRetrySource) {
    return captureResponse(silentRetrySource, platform, false, os.release());
  }

  if (screenPermission(platform, macScreenAccessStatus()) === "blocked") {
    await explainScreenPermission();
    shareRefusal.note("permission", requester);
    return null;
  }

  let raw = [];
  try {
    raw = await desktopCapturer.getSources({
      // The fix, in two words. `["screen"]` alone is why a window could never
      // be picked, and why a second monitor was unreachable behind
      // `sources[0]`.
      types: ["screen", "window"],
      // Previews, because "Untitled" three times over is not a choice. This
      // costs a screenshot of every surface, taken once as the picker opens.
      thumbnailSize: THUMBNAIL_SIZE,
      fetchWindowIcons: true,
    });
  } catch (err) {
    console.warn("[pqp] desktopCapturer.getSources failed:", err?.message ?? err);
  }

  if (screenPermission(platform, macScreenAccessStatus()) !== "ok") {
    // Covers "denied" and the still-undetermined state that means macOS is
    // asking right now: either way the list in hand is not the machine's real
    // surfaces, and showing it would be worse than saying why.
    await explainScreenPermission();
    shareRefusal.note("permission", requester);
    return null;
  }

  const labeled = labelSources(normalizeSources(raw), t);
  if (labeled.length === 0) {
    await explainNoSources();
    shareRefusal.note("no-sources", requester);
    return null;
  }

  const autoId = pickAutomatically(labeled);
  const choice = autoId
    ? { id: autoId, shareAudio: false }
    : await showSourcePicker(labeled, nativeAudio, macAudioArmed);
  if (!choice || typeof choice.id !== "string") {
    shareRefusal.note(choice?.refused ?? "cancelled", requester);
    return null;
  }

  // Back to the object Electron handed us: the normalized copy is plain data
  // for IPC and is not what the callback accepts.
  const source = raw.find((candidate) => candidate.id === choice.id);
  if (!source) {
    shareRefusal.note("source-gone", requester);
    return null;
  }
  // `raw` is the snapshot the picker was drawn from, so the lookup above can
  // never miss. A window closed after that snapshot (while the picker was
  // open, or before Share) is only noticed by asking again; left alone it
  // fails inside Chromium as `NotReadableError` and the page blames the sound.
  // Never on Wayland or after an auto-pick: there `getSources` is the system
  // picker and asking again shows it a second time (`shouldRecheckWindow`).
  if (
    choice.id.startsWith("window:") &&
    shouldRecheckWindow({ platform, autoPicked: Boolean(autoId), env: process.env }) &&
    !(await windowStillListed(choice.id))
  ) {
    shareRefusal.note("source-gone", requester);
    return null;
  }
  // NATIVE: the page armed it and asked Chromium for no audio at all, so the
  // tick starts process loopback for this surface and the callback stays
  // video-only. The sound reaches the page on its own port (`claim`). Never
  // Chromium's loopback beside it: on Windows 10 that is the mixer, the call.
  if (nativeAudio) {
    if (choice.shareAudio === true) {
      shareAudio().start({ sourceId: source.id });
    }
    return captureResponse(source, platform, false, os.release());
  }
  // LINUX: the consent is the page's own "share this computer's audio?"
  // prompt, because on Wayland the portal pre-picks the surface and this
  // picker never opens. The page only arms and asks for audio here when the
  // runtime flag is on AND the person said yes, so `audioRequested` is that
  // answer and the arm is the proof the page asked.
  // The sound never rides on this callback (Chromium's loopback would carry
  // the call, see `captureResponse`); the renderer opens the source this
  // builds, by name, once `getDisplayMedia` has resolved.
  if (linuxAudioArmed && audioRequested) {
    const started = await startLinuxShareAudio();
    if (!started.ok) {
      console.warn("[pqp] linux share audio unavailable:", started.reason);
    }
  }
  // The picker checkbox is the consent. `audioRequested` is only whether the
  // page asked for a track Chromium will accept; an auto-pick (one surface,
  // no dialog) never attaches loopback, because nobody ticked anything.
  // macOS needs more than the tick: the page armed it (flag on, shell
  // capability) AND the Mac is on 14.2+, or the answer stays video-only,
  // because a loopback Chromium cannot open fails the whole capture.
  const macAudioWanted = macAudioArmed && audioRequested && choice.shareAudio === true;
  const response = captureResponse(
    source,
    platform,
    platform === "darwin" ? macAudioWanted : audioRequested && choice.shareAudio === true,
    os.release(),
    platform === "darwin" ? process.getSystemVersion() : undefined,
  );
  if (response?.audio === "loopback") {
    shareSilentRetry.rememberLoopback(source, requester);
  }
  return response;
}

function configureSessionSecurity(appOrigin) {
  const ses = session.defaultSession;

  // Computed up front, not after `setDisplayMediaRequestHandler` below: that
  // handler's callback is a closure over this binding, and the origin check
  // it runs has to have a real value to compare against by the time a page
  // actually calls `getDisplayMedia`, which is well after this function
  // returns. Keeping the two together, in order, is what makes that obvious
  // on read rather than merely true at runtime.
  let allowedOrigin = null;
  try {
    allowedOrigin = new URL(appOrigin).origin;
  } catch {
    allowedOrigin = null;
  }

  // Voice / media permissions for Discord-like UX.
  ses.setPermissionRequestHandler(async (_wc, permission, callback, details) => {
    if (!ALLOWED_PERMISSIONS.has(permission)) {
      callback(false);
      return;
    }
    if (permission === "media") {
      await ensureMacMediaAccess(details?.mediaTypes);
    }
    callback(true);
  });

  ses.setPermissionCheckHandler((_wc, permission) =>
    ALLOWED_PERMISSIONS.has(permission),
  );

  // `getDisplayMedia` exists in the renderer but resolves NOTHING until the
  // shell answers the request: Chromium delegates "which screen?" to the
  // embedder. Without this handler every share attempt rejects and the client
  // reads it as "unsupported by this browser", which is a lie on desktop and
  // the one claim this product cannot afford to break.
  //
  // `useSystemPicker: false`, AND THAT IS THE POINT OF THIS REGISTRATION.
  // It used to be true, which reads as "prefer the nicer native list on macOS
  // 15+" and actually means "on macOS, none of the code below ever runs":
  // Electron does not call this handler at all when the OS picker takes over.
  // So on the one platform where a share is most likely to go wrong, the
  // screen-recording diagnosis, the settings-pane shortcut, the labelled
  // surface list, the auto-pick and the loopback mapping were all dead code,
  // and every test in `lib/display-sources.test.mjs` was testing a path macOS
  // never took. Pitfall 9 and 12, the same shape twice: the flag that changes
  // the code path was not the flag the tests exercised.
  //
  // It also cost real shares. With the OS picker in front, the renderer's
  // request reaches Chromium untouched, so nothing can strip an audio ask that
  // macOS has no device for (3 Sep 2026: "o picker fecha e a stream não
  // começa", the whole capture refused over a track nobody could have
  // delivered), and nothing can notice that the page asked for a surface this
  // embedder does not have. One handler, all three platforms, is the only
  // shape where the desktop app behaves the way its tests say it does.
  //
  // The trade: macOS now needs the Screen Recording grant, where the OS picker
  // could hand over a surface without one. That is what `screenPermission` and
  // `explainScreenPermission` are for, and they now actually run. Flipping
  // this back to `true` is the one-line rollback if that grant turns out to be
  // the bigger problem; `docs/DESKTOP.md` says so out loud.
  ses.setDisplayMediaRequestHandler(
    (request, callback) => {
      // The shell intentionally keeps some third-party pages in-window (game
      // OAuth: Steam, Battle.net, Twitch), and this handler answers ANY frame
      // that calls `getDisplayMedia`, not just ours. Without this check one of
      // those pages, or one compromised, could ask for the desktop and this
      // handler would hand it over exactly as if the request came from pqp.
      // `request.securityOrigin` is Chromium's own read of the requesting
      // frame, not a value the page can spoof. Chromium serialises it WITH a
      // trailing slash, so compare origins through `URL`, never by string
      // equality (0.1.6 refused every pqp share this way).
      if (!displayRequestAllowed(request, allowedOrigin)) {
        shareRefusal.note("origin", requesterKey(request?.frame));
        console.warn(
          "[pqp] refused a display-media request from an untrusted origin:",
          request?.securityOrigin ?? "(unknown)",
        );
        callback(null);
        return;
      }
      chooseDisplaySource(request?.audioRequested === true, requesterKey(request?.frame))
        .then((response) => {
          // `null` cancels. Measured on Electron 44.0.0 and 44.9.1: the page
          // gets `AbortError: Invalid capture constraints`, NOT a
          // NotAllowedError, for a Cancel and for every refusal above alike.
          // So that string from the desktop app means "the shell said no"
          // (see docs/DESKTOP.md 3.6b for the 0.2.8 picker that never loaded).
          // `shareRefusal` holds which refusal it was, for the page to ask.
          if (!response) {
            console.warn("[pqp] display-media request answered with nothing");
          }
          callback(response);
        })
        .catch((err) => {
          console.warn("[pqp] screen capture source failed:", err?.message ?? err);
          shareRefusal.note("error", requesterKey(request?.frame));
          callback(null);
        });
    },
    { useSystemPicker: false },
  );

  // Harden navigation: stay on the app origin; open others externally.
  // (`allowedOrigin` is computed once, above, before it is first needed.)
  ses.webRequest.onHeadersReceived((details, callback) => {
    // Do not override remote CSP; only ensure nosniff on our local static origin.
    if (allowedOrigin && details.url.startsWith(allowedOrigin)) {
      const headers = { ...details.responseHeaders };
      if (!headers["X-Content-Type-Options"] && !headers["x-content-type-options"]) {
        headers["X-Content-Type-Options"] = ["nosniff"];
      }
      callback({ responseHeaders: headers });
      return;
    }
    callback({ responseHeaders: details.responseHeaders });
  });

  return allowedOrigin;
}

function createWindow(appUrl, allowedOrigin) {
  sessionAppOrigin = allowedOrigin;
  const state = loadWindowState(app.getPath("userData"));
  const isMac = process.platform === "darwin";

  // Read before the window exists: backgroundColor cannot be changed later
  // without the user seeing it change.
  const theme = loadTheme(app.getPath("userData"));
  nativeTheme.themeSource = theme;

  mainWindow = new BrowserWindow({
    width: state.width ?? DEFAULTS.width,
    height: state.height ?? DEFAULTS.height,
    x: state.x,
    y: state.y,
    minWidth: DEFAULTS.minWidth,
    minHeight: DEFAULTS.minHeight,
    title: "pqp",
    show: false,
    backgroundColor: BACKGROUNDS[theme],
    autoHideMenuBar: process.platform === "win32",
    // macOS: hiddenInset keeps traffic lights; React draws a slim drag region.
    ...(isMac
      ? {
          titleBarStyle: "hiddenInset",
          trafficLightPosition: { x: 14, y: 12 },
        }
      : {}),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: true,
      // A desktop app has no "first click to allow sound" gate to honour: the
      // people in a call are heard without one, and so is a share's sound. The
      // native share audio graph is created and resumed from the share click
      // anyway; this is the belt to that braces, so a context the page makes
      // outside a gesture (a window that was not focused, a click that went
      // through the picker rather than the page) still starts `running`
      // instead of `suspended`, which is a silent share that looks attached.
      // This is Electron's own default; it is written down because the
      // behaviour now depends on it.
      autoplayPolicy: "no-user-gesture-required",
      // The shell's own version, for the renderer's capability object. A
      // sandboxed preload may only `require("electron")`, so it cannot read
      // package.json and cannot call `app.getVersion()`; `additionalArguments`
      // is the documented way to hand it a build-time fact. Read back in
      // preload.js, which treats a missing one as "unknown" rather than
      // guessing.
      additionalArguments: [
        `--pqp-shell-version=${app.getVersion()}`,
        `--pqp-can-exclude-own-audio=${canExcludeOwnAudioOnThisOs() ? "1" : "0"}`,
        `--pqp-flatpak=${runningInFlatpak ? "1" : "0"}`,
      ],
    },
  });

  trackWindowState(mainWindow, app.getPath("userData"));

  // The priority boost belongs to a share the page is running. A page that
  // reloads, navigates away or crashes cannot say "it is over", so the shell
  // does: nothing stays raised for a share that no longer exists.
  // Main frame only, and not a same-document route change: an embedded frame
  // loading, or the app moving between its own pages, is not the share ending.
  mainWindow.webContents.on("did-start-navigation", (details) => {
    if (details?.isMainFrame === true && details?.isSameDocument !== true) {
      sharePriority.stop();
    }
  });
  mainWindow.webContents.on("render-process-gone", () => sharePriority.stop());

  // A minimized window otherwise throttles timers past the voice-resume TTL
  // (90s). Held media still needs those timers to rejoin after an API restart.
  mainWindow.webContents.setBackgroundThrottling(false);
  // Which also means the page cannot see that it is minimised or hidden, so
  // the shell tells it (only so it can stop receiving video nobody sees).
  trackWindowHidden(mainWindow, (hidden) => {
    sendToRenderer("pqp:window-hidden", hidden);
  });

  if (state.isMaximized) {
    mainWindow.maximize();
  }

  mainWindow.once("ready-to-show", () => {
    mainWindow?.show();
  });

  // Popups we opened for sign-in, so `did-create-window` can wire the passkey
  // hint onto them and nothing else.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    // An auth popup has to stay inside the app: the session it establishes is
    // useless in the system browser. Everything else is a link, and a link
    // belongs in the browser.
    if (classifyNavigation(url, allowedOrigin) === "allow") {
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          width: 480,
          height: 720,
          autoHideMenuBar: true,
          // No `preload`: a sign-in popup gets no `window.pqpDesktop`. Checked
          // against Electron 44.9: a window.open child does not inherit the
          // opener's preload. (The main window DOES keep its preload across
          // an in-window auth hop, which is what `ipcGuard` is for.)
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    }
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        shell.openExternal(url);
      }
    } catch {
      // ignore invalid URLs
    }
    return { action: "deny" };
  });

  // The passkey dead end. See lib/passkey-hint.js for why this is all we can
  // do about it, and why we do not touch Google's page to do better.
  mainWindow.webContents.on("did-create-window", (child) => {
    attachPasskeyHint(child);
  });

  attachContextMenu(mainWindow);

  mainWindow.webContents.on("will-navigate", (event, url) => {
    const decision = classifyNavigation(url, allowedOrigin);
    if (decision === "allow") {
      return;
    }
    event.preventDefault();
    if (decision === "external") {
      shell.openExternal(url);
    }
  });

  // The global push-to-talk key, and the global mute/deafen toggles, are
  // held only while this window is elsewhere. See syncPushToTalkRegistration
  // and syncGlobalVoiceHotkeys for why focus is the switch.
  mainWindow.on("focus", () => {
    syncPushToTalkRegistration();
    syncNativePushToTalk();
    syncGlobalVoiceHotkeys();
    // Whatever asked for attention (a notification, the badge) is answered
    // now that the window is back in front.
    mainWindow?.flashFrame(false);
  });
  mainWindow.on("blur", () => {
    syncPushToTalkRegistration();
    syncNativePushToTalk();
    syncGlobalVoiceHotkeys();
  });

  /**
   * Closing during a call hides to the tray instead of ending the app.
   *
   * Quitting the shell mid-call drops you out of the call, which is not what
   * the close button means to somebody who is talking to five people and
   * wants the window off their screen. Also while signed in on Windows and
   * Linux. Only while the tray preference is on, and never on the way to a
   * real quit, so Cmd+Q, the tray Quit item and an update restart all still
   * work. With no tray to come back from, a call minimizes instead and
   * anything else closes (`closeAction` in lib/tray-menu.js).
   */
  mainWindow.on("close", (event) => {
    const action = closeAction({
      inCall: voiceState.inCall,
      keepInTray: trayPrefs.keepInTray,
      quitting,
      signedIn,
      platform: process.platform,
      trayAvailable: trayCanHoldWindow(),
    });
    if (process.platform === "linux") {
      console.warn(
        `[pqp] close: ${action} (tray host: ${describeTrayHost()}, signed in: ${signedIn}, in call: ${voiceState.inCall})`,
      );
    }
    if (action === "close") {
      return;
    }
    event.preventDefault();
    if (action === "minimize") {
      mainWindow?.minimize();
    } else {
      mainWindow?.hide();
    }
  });

  // The answer about the tray host is refreshed whenever the person comes back
  // to the window, which is shortly before they close it.
  mainWindow.on("focus", () => refreshTrayHost());

  mainWindow.on("closed", () => {
    mainWindow = null;
    // A window that is gone cannot be typing into, so the shell takes the key.
    syncPushToTalkRegistration();
    syncNativePushToTalk();
    syncGlobalVoiceHotkeys();
    shareAudioController?.stop();
  });

  // The page that was playing a share's sound is gone (reload, crash, a new
  // document): nobody is listening to the capture any more.
  mainWindow.webContents.on("render-process-gone", () => shareAudioController?.stop());
  mainWindow.webContents.on("did-navigate", () => shareAudioController?.stop());

  mainWindow.loadURL(appUrl);
}

/**
 * Bring the window back from wherever it went: minimized, hidden to the tray,
 * or closed entirely on macOS. `recreateWindow` is set once the app URL is
 * known; before that there is nothing to show.
 * @type {(() => void) | null}
 */
let recreateWindow = null;

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    recreateWindow?.();
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
}

function sendVoiceCommand(command) {
  sendToRenderer("pqp:voice-command", command);
  // Mute and deafen are answered in place; leaving a call is the one where the
  // person almost certainly wants to look at the window afterwards.
  if (command === "leave") {
    showMainWindow();
  }
}

/**
 * Repaint the tray from `voiceState` and `trayPrefs`.
 *
 * Rebuilt whole rather than patched: an Electron menu item's label cannot be
 * changed after `buildFromTemplate`, and a nine-item menu is not worth the
 * bookkeeping to do it any other way.
 */
function refreshTray() {
  if (!tray || tray.isDestroyed()) {
    return;
  }
  try {
    tray.setImage(trayIconImage(trayIconKind(voiceState), process.platform));
    tray.setToolTip(trayTooltip(voiceState, t));
    tray.setContextMenu(
      Menu.buildFromTemplate(
        buildTrayTemplate(voiceState, trayPrefs, t, {
          toggleMute: () => sendVoiceCommand("toggleMute"),
          toggleDeafen: () => sendVoiceCommand("toggleDeafen"),
          leave: () => sendVoiceCommand("leave"),
          show: () => showMainWindow(),
          setKeepInTray: (value) => {
            trayPrefs = { keepInTray: value === true };
            saveTrayPrefs(app.getPath("userData"), trayPrefs);
            refreshTray();
          },
          quit: () => {
            quitting = true;
            app.quit();
          },
        }),
      ),
    );
  } catch (err) {
    console.warn("[pqp] tray refresh failed:", err?.message ?? err);
  }
}

/**
 * Create the tray once, at startup.
 *
 * It stays there whether or not a call is up: a tray icon that appears and
 * disappears is a tray icon nobody can find, and this one is also the only way
 * back to a window that was closed to the tray. A machine with no tray at all
 * (some minimal Linux desktops) throws here, and the app carries on without
 * one — every action in the menu exists elsewhere.
 */
function createTray() {
  if (tray && !tray.isDestroyed()) {
    return;
  }
  try {
    tray = new Tray(trayIconImage("idle", process.platform));
  } catch (err) {
    console.warn("[pqp] tray unavailable:", err?.message ?? err);
    tray = null;
    return;
  }
  trayHostAtCreation = trayHostWatcher;
  // Windows and Linux: a plain click is how people expect to get the window
  // back. macOS opens the menu on click by convention, so leave it alone.
  if (process.platform !== "darwin") {
    tray.on("click", () => showMainWindow());
  }
  tray.on("double-click", () => showMainWindow());
  refreshTray();
}

/**
 * Linux only: does the session bus have a tray host (`lib/tray-host.js`)?
 * `true` / `false` from the bus, `null` until asked or when it cannot be.
 * @type {boolean | null}
 */
let trayHostWatcher = null;
/** What `trayHostWatcher` said when the tray was created. */
let trayHostAtCreation = null;
let trayHostProbedAt = 0;
let trayHostProbe = null;
const TRAY_HOST_REPROBE_MS = 30_000;

/**
 * Ask the bus again, at most every 30 s. A tray made while no host was there
 * is made again once one appears, so pqp started with the session, before the
 * panel, still gets an icon people can see.
 */
function refreshTrayHost({ force = false } = {}) {
  if (process.platform !== "linux" || trayHostProbe) {
    return trayHostProbe ?? Promise.resolve();
  }
  if (!force && Date.now() - trayHostProbedAt < TRAY_HOST_REPROBE_MS) {
    return Promise.resolve();
  }
  trayHostProbedAt = Date.now();
  trayHostProbe = probeStatusNotifierWatcher()
    .then((watcher) => {
      trayHostWatcher = watcher;
      if (trayNeedsRecreate(trayHostAtCreation, watcher) && tray && !tray.isDestroyed()) {
        console.warn("[pqp] a tray host appeared, creating the tray again");
        tray.destroy();
        tray = null;
        createTray();
      }
    })
    .catch(() => {})
    .finally(() => {
      trayHostProbe = null;
    });
  return trayHostProbe;
}

/**
 * Whether a window hidden "to the tray" can be got back from it: a tray object
 * exists and, on Linux, something draws it.
 */
function trayCanHoldWindow() {
  if (!tray || tray.isDestroyed()) {
    return false;
  }
  return process.platform !== "linux" || linuxTrayHostAvailable(trayHostWatcher);
}

function describeTrayHost() {
  if (trayHostWatcher === null) {
    return `unknown, guessed ${linuxTrayHostAvailable(null) ? "yes" : "no"} from XDG_CURRENT_DESKTOP=${process.env.XDG_CURRENT_DESKTOP ?? ""}`;
  }
  return trayHostWatcher ? "yes" : "no";
}

/**
 * Hold or release the global push-to-talk key.
 *
 * Registered only while the app window is NOT focused. A `globalShortcut` is
 * consumed system-wide, so keeping it while focused would steal the key from
 * the renderer, which has the real keydown / keyup pair and does not have to
 * infer the release from auto-repeat (see lib/global-ptt.js).
 */
function syncPushToTalkRegistration() {
  const focused = Boolean(
    mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused(),
  );
  const wanted = focused ? null : pttAccelerator;
  if (wanted === pttRegistered) {
    return pttRegistered !== null;
  }
  if (pttRegistered) {
    try {
      globalShortcut.unregister(pttRegistered);
    } catch {
      // Already gone (another app took it, the OS dropped it): nothing to do.
    }
    pttRegistered = null;
    // Never inherit a held key across a registration change.
    pttHold.release();
  }
  if (!wanted) {
    return false;
  }
  let ok = false;
  try {
    ok = globalShortcut.register(wanted, () => pttHold.press());
  } catch (err) {
    console.warn("[pqp] push-to-talk register failed:", err?.message ?? err);
    ok = false;
  }
  if (ok) {
    pttRegistered = wanted;
  }
  return ok;
}

/**
 * Take (or drop) a push-to-talk accelerator on the renderer's behalf.
 *
 * Answers whether the key is usable, which is not the same as whether it is
 * registered right now: a request made while the window is focused registers
 * nothing (by design, above), so the answer is a probe — take the key, see if
 * the OS agrees, hand it straight back, then let the focus rule decide. A key
 * another application already owns comes back false and the client stays
 * in-window only.
 */
function setPushToTalkAccelerator(accelerator) {
  if (accelerator === null) {
    pttAccelerator = null;
    syncPushToTalkRegistration();
    return false;
  }
  if (!isAcceptableAccelerator(accelerator)) {
    return false;
  }
  pttAccelerator = accelerator;
  if (syncPushToTalkRegistration()) {
    return true;
  }
  let available = false;
  try {
    available = globalShortcut.register(accelerator, () => pttHold.press());
    if (available) {
      globalShortcut.unregister(accelerator);
    }
  } catch {
    available = false;
  }
  if (!available) {
    pttAccelerator = null;
  }
  return available;
}

/**
 * `globalShortcut` fallback for the NATIVE-PATH binding specifically. Kept
 * as its own registration slot (`pttNativeShortcutRegistered`,
 * `pttNativeShortcutHold`) rather than reusing `pttRegistered` / `pttHold`
 * above: those belong to the OLD bridge (`pqp:ptt-bind` /
 * `bindPushToTalk`), which stays wired exactly as it always was for a
 * client older than `bindPushToTalkNative`. See the comment on that method
 * in `client/src/lib/desktop.ts`. A new client always uses one bridge or
 * the other, never both, but keeping the state separate means that is true
 * by construction rather than by every caller remembering it.
 */
/** @type {string | null} */
let pttNativeShortcutRegistered = null;
const pttNativeShortcutHold = createHoldTracker((held) =>
  sendToRenderer("pqp:ptt-held-native", held),
);

function syncNativeShortcutFallback(wanted) {
  if (wanted === pttNativeShortcutRegistered) {
    return pttNativeShortcutRegistered !== null;
  }
  if (pttNativeShortcutRegistered) {
    try {
      globalShortcut.unregister(pttNativeShortcutRegistered);
    } catch {
      // Already gone.
    }
    pttNativeShortcutRegistered = null;
    pttNativeShortcutHold.release();
  }
  if (!wanted) {
    return false;
  }
  let ok = false;
  try {
    ok = globalShortcut.register(wanted, () => pttNativeShortcutHold.press());
  } catch (err) {
    console.warn(
      "[pqp] push-to-talk shortcut fallback register failed:",
      err?.message ?? err,
    );
    ok = false;
  }
  if (ok) {
    pttNativeShortcutRegistered = wanted;
  }
  return ok;
}

/**
 * Hold or release the native-path push-to-talk binding, choosing between
 * the native hook and the `globalShortcut` fallback, same focus rule as
 * `syncPushToTalkRegistration`: registered only while the window is NOT
 * focused, for the identical reason (the renderer's own listeners are the
 * precise ones while focused, and a registered global hook/shortcut would
 * only compete with them).
 *
 * @returns {{ registered: boolean, via: "native" | "shortcut" | "none", reason?: "wayland" | "denied" | "unavailable" }}
 */
function syncNativePushToTalk() {
  const focused = Boolean(
    mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused(),
  );
  if (focused || !pttNativeBinding) {
    pttNativeSession.stop();
    syncNativeShortcutFallback(null);
    return { registered: false, via: "none" };
  }

  const support = nativeHookPlatformSupport(process.platform);
  const macPermission = macAccessibilityPermission(process.platform, systemPreferences);
  // Do not even attempt the hook when we already know Accessibility is
  // denied: it would either throw or (worse, unobserved) silently receive
  // nothing. See the permission-proxy caveat in `lib/native-ptt-hook.js`:
  // this is a necessary condition, not a sufficient one, so a start()
  // failure below can still happen even when this check passes (Input
  // Monitoring has no query API at all).
  const hookUsable = support.supported && Boolean(loadUiohook()) && macPermission !== "denied";

  if (hookUsable) {
    const result = pttNativeSession.start();
    if (result.ok) {
      syncNativeShortcutFallback(null);
      return { registered: true, via: "native" };
    }
  } else {
    pttNativeSession.stop();
  }

  // Fallback: globalShortcut. Keyboard only, there is no such thing as a
  // mouse-button globalShortcut, so a mouse binding gets nothing here.
  if (pttNativeBinding.device === "keyboard" && pttNativeBinding.accelerator) {
    if (syncNativeShortcutFallback(pttNativeBinding.accelerator)) {
      return { registered: true, via: "shortcut" };
    }
  } else {
    syncNativeShortcutFallback(null);
  }

  const reason = !support.supported ? "wayland" : macPermission === "denied" ? "denied" : "unavailable";
  return { registered: false, via: "none", reason };
}

/**
 * Take (or drop) the native-path push-to-talk binding on the renderer's
 * behalf. Mirrors `setPushToTalkAccelerator`'s shape but carries the whole
 * `DesktopPttBinding` (device, code, chord, and the accelerator the
 * renderer already computed for the fallback) rather than only an
 * accelerator string, because this path also has to handle a mouse button,
 * which has no accelerator at all.
 */
function setNativePushToTalkBinding(binding, releaseDelayMs) {
  if (binding !== null) {
    const looksValid =
      binding &&
      typeof binding === "object" &&
      (binding.device === "keyboard" || binding.device === "mouse") &&
      typeof binding.code === "string" &&
      binding.code.length > 0;
    if (!looksValid) {
      return { registered: false, via: "none" };
    }
    // A client-computed accelerator we would refuse to register anyway.
    // `globalShortcut.register` throws on garbage and would take the IPC
    // handler down with it. Treat it as absent rather than trusting it.
    if (
      binding.device === "keyboard" &&
      binding.accelerator !== null &&
      !isAcceptableAccelerator(binding.accelerator)
    ) {
      binding = { ...binding, accelerator: null };
    } else if (binding.device === "mouse") {
      binding = { ...binding, accelerator: null };
    }
  }
  pttNativeBinding = binding;
  if (typeof releaseDelayMs === "number") {
    pttReleaseDelayMs = clampReleaseDelayMs(releaseDelayMs);
    pttNativeSession.setReleaseDelayMs(pttReleaseDelayMs);
  }
  return syncNativePushToTalk();
}

const GLOBAL_VOICE_ACTIONS = ["toggleMute", "toggleDeafen"];

/**
 * Hold or release the global mute/deafen toggles.
 *
 * Registered only while the app window is NOT focused, for the same reason
 * as push-to-talk: a registered `globalShortcut` is swallowed system-wide, so
 * keeping it while focused would steal the chord from the app menu (default
 * chord) or the renderer's own key listener (a remap) and fire the toggle
 * twice for one press. Unlike push-to-talk there is no hold to infer: each
 * one is `globalShortcut.register(accel, () => sendVoiceCommand(action))`,
 * a single fire per press, same as any other toggle.
 */
function syncGlobalVoiceHotkeys() {
  const focused = Boolean(
    mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused(),
  );
  for (const action of GLOBAL_VOICE_ACTIONS) {
    const wanted = focused ? null : globalVoiceHotkeys[action];
    const current = globalVoiceRegistered[action];
    if (wanted === current) {
      continue;
    }
    if (current) {
      try {
        globalShortcut.unregister(current);
      } catch {
        // Already gone (another app took it, the OS dropped it): nothing to do.
      }
      globalVoiceRegistered[action] = null;
    }
    if (!wanted) {
      continue;
    }
    let ok = false;
    try {
      ok = globalShortcut.register(wanted, () => sendVoiceCommand(action));
    } catch (err) {
      console.warn(`[pqp] global ${action} register failed:`, err?.message ?? err);
      ok = false;
    }
    if (ok) {
      globalVoiceRegistered[action] = wanted;
    }
  }
}

/**
 * Take (or drop) the global mute/deafen accelerators on the renderer's
 * behalf. Mirrors `setPushToTalkAccelerator`: probes each requested
 * accelerator so the answer is accurate even while the window is focused and
 * `syncGlobalVoiceHotkeys` is deliberately holding neither of them.
 *
 * @param {{ toggleMute: string | null, toggleDeafen: string | null }} accelerators
 * @returns {{ toggleMute: boolean, toggleDeafen: boolean }}
 */
function setGlobalVoiceHotkeys(accelerators) {
  for (const action of GLOBAL_VOICE_ACTIONS) {
    const accelerator = accelerators?.[action] ?? null;
    globalVoiceHotkeys[action] =
      accelerator !== null && isAcceptableAccelerator(accelerator)
        ? accelerator
        : null;
  }
  syncGlobalVoiceHotkeys();

  const result = { toggleMute: false, toggleDeafen: false };
  for (const action of GLOBAL_VOICE_ACTIONS) {
    const wanted = globalVoiceHotkeys[action];
    if (!wanted) {
      continue;
    }
    if (globalVoiceRegistered[action] === wanted) {
      result[action] = true;
      continue;
    }
    // The window is focused, so `syncGlobalVoiceHotkeys` just let this key
    // go on purpose. Probe it: take it, see if the OS agrees, hand it right
    // back, and let the focus rule register it for real on the next blur.
    let available = false;
    try {
      available = globalShortcut.register(wanted, () => sendVoiceCommand(action));
      if (available) {
        globalShortcut.unregister(wanted);
      }
    } catch {
      available = false;
    }
    if (!available) {
      globalVoiceHotkeys[action] = null;
    }
    result[action] = available;
  }
  return result;
}

function collectDeepLinkFromArgv(argv) {
  const link = argv.find((arg) => arg.startsWith(`${PROTOCOL}://`));
  if (link) {
    handleDeepLink(link);
  }
}

/**
 * `pqp --probe-share-audio`: answer "does process loopback work on this
 * Windows build?" in one run, then quit. See `lib/win-share-audio-probe.js`.
 *
 * Runs INSTEAD of the app, with its own profile and without the single
 * instance lock, so it works beside a pqp that is already open. The result is
 * printed (a console that launched it is attached), copied to the clipboard,
 * written to %TEMP%\pqp-share-audio-probe.txt, and shown in a dialog, because
 * the person running it is on a gaming PC and not reading stdout. English on
 * purpose: it is a diagnostic full of HRESULTs, read by whoever asked for it.
 */
function startShareAudioProbe() {
  app.setPath("userData", path.join(app.getPath("temp"), "pqp-share-audio-probe"));
  app.whenReady().then(async () => {
    let toneWindow = null;
    let text;
    let exitCode = 1;
    try {
      const report = await runShareAudioProbe({
        controller: shareAudio(),
        ownPid: process.pid,
        about: {
          version: app.getVersion(),
          electron: process.versions.electron,
          release: os.release(),
          arch: process.arch,
        },
        playTone: async () => {
          toneWindow = new BrowserWindow({
            show: false,
            webPreferences: {
              sandbox: true,
              contextIsolation: true,
              nodeIntegration: false,
              autoplayPolicy: "no-user-gesture-required",
              backgroundThrottling: false,
            },
          });
          await toneWindow.loadURL(PROBE_TONE_PAGE);
        },
        stopTone: async () => {
          if (toneWindow && !toneWindow.isDestroyed()) {
            toneWindow.destroy();
          }
        },
      });
      text = formatShareAudioProbe(report);
      exitCode = report.summary.exitCode;
    } catch (err) {
      text = `pqp share audio probe crashed: ${err?.stack ?? err}`;
    }
    console.log(text);
    const file = path.join(app.getPath("temp"), "pqp-share-audio-probe.txt");
    try {
      fs.writeFileSync(file, `${text}\n`);
    } catch {
      // The dialog and the clipboard still have it.
    }
    try {
      clipboard.writeText(text);
    } catch {
      // Same.
    }
    await dialog.showMessageBox({
      type: exitCode === 0 ? "info" : "warning",
      title: "pqp share audio probe",
      message: text.split("\n").pop() ?? "",
      detail: `${text}\n\nCopied to the clipboard and saved to ${file}.`,
      buttons: ["OK"],
      noLink: true,
    });
    shareAudioController?.dispose();
    app.exit(exitCode);
  });
}

// Single instance — required for deep links on Windows/Linux.
const probingShareAudio = wantsShareAudioProbe(process.argv);
const gotLock = probingShareAudio || app.requestSingleInstanceLock();
if (probingShareAudio) {
  startShareAudioProbe();
} else if (!gotLock) {
  app.quit();
} else {
  // A file dragged out of Finder / Explorer and let go over ANY of our windows
  // is a navigation to `file://...` unless something stops it, and the window
  // it replaces is the app. The main window's own `will-navigate` handler
  // already blocks it (`classifyNavigation` answers "block" for a local file,
  // see lib/nav-policy.js); this covers every other web contents (the sign-in
  // popup, a window opened later) with the same verdict so no window is the
  // exception. `loadFile` / `loadURL` are programmatic and never reach this.
  app.on("web-contents-created", (_event, contents) => {
    contents.on("will-navigate", (event, url) => {
      if (classifyNavigation(url, null) === "block" && /^(file|filesystem):/i.test(url)) {
        event.preventDefault();
      }
    });
  });

  app.on("second-instance", (_event, argv) => {
    collectDeepLinkFromArgv(argv);
    // `showMainWindow` rather than focus: the first instance may be hidden in
    // the tray, and launching the app again is a request to see it.
    showMainWindow();
  });

  // macOS deep links
  app.on("open-url", (event, url) => {
    event.preventDefault();
    handleDeepLink(url);
  });

  // Every channel below goes through `ipcGuard` (lib/ipc-guard.js): the sender
  // must be the app origin, and a sender that is not never reaches the handler.
  // `rejected` is what such a sender is answered.
  ipcGuard.handle(
    "pqp:get-pending-deep-link",
    () => {
      const value = pendingDeepLink;
      pendingDeepLink = null;
      return value;
    },
    { rejected: null },
  );

  ipcGuard.handle(
    "pqp:start-desktop-auth",
    (_event, mode) => desktopAuth.start(mode === "sign-up" ? "sign-up" : "sign-in"),
    { rejected: { ok: false, url: "" } },
  );

  ipcGuard.handle("pqp:cancel-desktop-auth", () => {
    desktopAuth.stop("cancelled");
  });

  ipcGuard.handle("pqp:desktop-auth-status", () => desktopAuth.status(), {
    rejected: { active: false, url: null },
  });

  // Linux share audio. `status` is asked before a share, to decide whether to
  // offer the sound at all; `claim` after `getDisplayMedia` resolved, and
  // names the source to open when this share's bus is up. Both answer "no" off
  // Linux and to any frame that is not the app.
  ipcGuard.handle(
    "pqp:linux-share-audio-status",
    async () => {
      if (!linuxShareAudio) {
        return { available: false, server: null };
      }
      const probe = await linuxShareAudio.probe().catch(() => null);
      return {
        available: probe?.available === true,
        server: probe?.server ?? null,
        // Why not, when not: `no-pactl` (the tool is missing) or `no-server`
        // (it ran and no sound server answered). The page words them apart.
        reason: probe?.available === true ? null : (probe?.reason ?? null),
      };
    },
    { rejected: { available: false, server: null } },
  );

  ipcGuard.handle(
    "pqp:linux-share-audio-arm",
    () => {
      if (!linuxShareAudio) {
        return false;
      }
      linuxShareAudio.arm();
      return true;
    },
    { rejected: false },
  );

  ipcGuard.handle(
    "pqp:linux-share-audio-claim",
    () => {
      if (!linuxShareAudio) {
        return { active: false, label: null };
      }
      const active = linuxShareAudio.isActive();
      return { active, label: active ? LINUX_SHARE_SOURCE_LABEL : null };
    },
    { rejected: { active: false, label: null } },
  );

  // What the live (or last) Linux share did with each stream, for the share
  // diagnostic page. Memory only: reads nothing from the sound server and
  // spawns nothing.
  ipcGuard.handle(
    "pqp:linux-share-audio-diagnostics",
    () => (linuxShareAudio ? linuxShareAudio.diagnostics() : null),
    { rejected: null },
  );

  // macOS share audio. `status` is asked before a share, once the runtime flag
  // is on, to decide whether to offer the sound at all (macOS 14.2+); `arm`
  // right before `getDisplayMedia` for a share the person said yes to sound
  // for; `open-settings` from the notice shown when the System Audio
  // Recording permission is what stands in the way. All answer "no" off macOS
  // and to any frame that is not the app.
  // Asked on page load: a reload or a new renderer while the window is away
  // has missed the push.
  ipcGuard.handle("pqp:get-window-hidden", () => readWindowHidden(mainWindow), {
    rejected: false,
  });

  ipcGuard.handle("pqp:mac-share-audio-status", () => macShareAudio.status(), {
    rejected: { supported: false, version: null },
  });

  ipcGuard.handle("pqp:mac-share-audio-arm", () => macShareAudio.arm(), {
    rejected: false,
  });

  ipcGuard.handle(
    "pqp:mac-share-audio-open-settings",
    () => {
      if (process.platform !== "darwin") {
        return false;
      }
      shell.openExternal(MAC_AUDIO_SETTINGS_URL).catch(() => {});
      return true;
    },
    { rejected: false },
  );

  ipcGuard.handle("pqp:get-pending-desktop-auth-ticket", () => desktopAuth.takePendingTicket(), {
    rejected: null,
  });

  ipcGuard.on("pqp:set-theme", (_event, theme) => {
    if (theme !== "dark" && theme !== "light") {
      return;
    }
    nativeTheme.themeSource = theme;
    saveTheme(app.getPath("userData"), theme);
  });

  ipcGuard.handle("pqp:set-locale", (_event, locale) => {
    saveLocale(app.getPath("userData"), locale);
    const next = loadLocale(app.getPath("userData"), app.getLocale());
    setLanguage(next);
    applySpellcheckLanguages(next);
    createAppMenu();
    // The tray menu is built from the same catalogue and would otherwise keep
    // the old language until the next state change.
    refreshTray();
    return next;
  }, { rejected: null });

  /**
   * Launch at login. Supported on macOS and Windows only (see
   * lib/login-item.js); Linux answers false to both and changes nothing,
   * rather than a toggle that looks like it worked and does not.
   */
  // Same sender-origin check as the desktop-auth handlers above: this
  // toggles an OS-level login item, a host-level persistence setting that
  // an untrusted page navigated into a window retaining this preload (or a
  // renderer XSS) must not be able to flip, unlike, say, pqp:set-theme
  // (Farol review, PR 675).
  ipcGuard.handle(
    "pqp:get-start-at-login",
    () => {
      if (!loginItemSupported(process.platform)) {
        return false;
      }
      try {
        return app.getLoginItemSettings().openAtLogin === true;
      } catch (err) {
        console.warn("[pqp] read start-at-login failed:", err?.message ?? err);
        return false;
      }
    },
    { rejected: false },
  );

  ipcGuard.handle(
    "pqp:set-start-at-login",
    (_event, value) => {
      if (!loginItemSupported(process.platform)) {
        return false;
      }
      const desired = value === true;
      try {
        app.setLoginItemSettings({ openAtLogin: desired });
      } catch (err) {
        console.warn("[pqp] set start-at-login failed:", err?.message ?? err);
        return false;
      }
      // The write already succeeded at this point. Read back only to catch a
      // genuine mismatch (the OS silently refusing) rather than letting a
      // transient readback failure report a successful write as disabled
      // (Farol review, PR 675) -- the renderer would overwrite its toggle to
      // "off" while the app still launches at login.
      try {
        return app.getLoginItemSettings().openAtLogin === true;
      } catch (err) {
        console.warn("[pqp] read-back after set start-at-login failed:", err?.message ?? err);
        return desired;
      }
    },
    { rejected: false },
  );

  ipcGuard.on("pqp:set-badge", (_event, count) => {
    if (!Number.isFinite(count)) {
      return;
    }
    applyBadgeCount(Math.max(0, Math.floor(count)));
  });

  ipcGuard.handle("pqp:ptt-bind", (_event, accelerator) => {
    if (accelerator !== null && typeof accelerator !== "string") {
      return false;
    }
    return setPushToTalkAccelerator(accelerator);
  }, { rejected: false });

  // The global key hook (uiohook): the one channel here that asks the OS for a
  // keyboard-wide listener, so the one that most needs a sender check.
  ipcGuard.handle("pqp:ptt-bind-native", (_event, binding, releaseDelayMs) => {
    if (binding !== null && typeof binding !== "object") {
      return { registered: false, via: "none" };
    }
    return setNativePushToTalkBinding(binding, releaseDelayMs);
  }, { rejected: { registered: false, via: "none" } });

  ipcGuard.handle(
    "pqp:ptt-permission-status",
    () => macAccessibilityPermission(process.platform, systemPreferences),
    { rejected: "unknown" },
  );

  // Read-only, binds nothing: lets the settings UI explain the native hook
  // (or say why it cannot run, Wayland chiefly) before anyone has joined a
  // call to actually try it. `syncNativePushToTalk` re-derives the same
  // thing every time it runs; this is the same probe, just callable without
  // a binding already in place.
  ipcGuard.handle("pqp:ptt-native-capability", () => nativeHookPlatformSupport(process.platform), {
    rejected: { supported: false, reason: "origin" },
  });

  ipcGuard.on("pqp:ptt-open-permission-settings", () => {
    if (process.platform !== "darwin") {
      return;
    }
    // Ask first, so pqp is actually in the Accessibility list the pane opens
    // on (macOS only lists an app once it has asked with the prompt flag).
    // Only here, on an explicit click; every background probe stays silent.
    requestMacAccessibility(process.platform, systemPreferences);
    // Both panes: Accessibility is the half we can even ask about, Input
    // Monitoring is the other half of what a global key/mouse hook needs and
    // Electron exposes no query for it at all. Opening both a second time
    // just re-navigates an already-open System Settings window, it does not
    // spawn a second one.
    shell.openExternal(MAC_ACCESSIBILITY_SETTINGS_URL).catch(() => {});
    shell.openExternal(MAC_INPUT_MONITORING_SETTINGS_URL).catch(() => {});
  });

  ipcGuard.handle("pqp:global-voice-bind", (_event, accelerators) => {
    const toggleMute =
      accelerators && typeof accelerators === "object"
        ? (accelerators.toggleMute ?? null)
        : null;
    const toggleDeafen =
      accelerators && typeof accelerators === "object"
        ? (accelerators.toggleDeafen ?? null)
        : null;
    if (
      (toggleMute !== null && typeof toggleMute !== "string") ||
      (toggleDeafen !== null && typeof toggleDeafen !== "string")
    ) {
      return { toggleMute: false, toggleDeafen: false };
    }
    return setGlobalVoiceHotkeys({ toggleMute, toggleDeafen });
  }, { rejected: { toggleMute: false, toggleDeafen: false } });

  /**
   * Native share audio (Windows). Every channel answers the app window only:
   * the game-connection pages this shell keeps in-window share the preload,
   * and none of them has any business arming a capture of the machine.
   */
  ipcGuard.handle(
    "pqp:native-share-audio-status",
    async () => {
      if (process.platform !== "win32") {
        return { available: false, reason: "platform", stage: null, hr: null, build: 0 };
      }
      const status = await shareAudio().status();
      return { ...status, build: windowsNtBuild(os.release()) };
    },
    { rejected: { available: false, reason: "platform", stage: null, hr: null, build: 0 } },
  );

  ipcGuard.handle(
    "pqp:native-share-audio-arm",
    () => (process.platform !== "win32" ? false : shareAudio().arm()),
    { rejected: false },
  );

  // PQP-31: the share the page just asked for failed. True when that request
  // carried loopback a moment ago, and the next video-only request will reuse
  // its surface without opening the picker (`lib/share-silent-retry.js`).
  ipcGuard.handle(
    "pqp:share-silent-retry-arm",
    (event) => shareSilentRetry.arm(requesterKey(event.senderFrame)),
    { rejected: false },
  );

  // The same arm, with the reason for a refusal ("no-loopback" is the only one
  // that proves sound was not the failure). `capabilities.silentRetryReason`.
  ipcGuard.handle(
    "pqp:share-silent-retry-arm-reason",
    (event) => shareSilentRetry.armWithReason(requesterKey(event.senderFrame)),
    { rejected: "unknown" },
  );

  // The request this frame just made was answered with nothing, and the page
  // saw `AbortError: Invalid capture constraints`. Which refusal it was, once
  // (`lib/share-refusal.js`); null when there is nothing to say.
  ipcGuard.handle(
    "pqp:share-refusal-reason",
    (event) => shareRefusal.take(requesterKey(event.senderFrame)),
    { rejected: null },
  );

  ipcGuard.handle(
    "pqp:native-share-audio-claim",
    async (event) => {
      if (!shareAudioController) {
        return { active: false, reason: "none", stage: null, hr: null };
      }
      const outcome = await shareAudioController.claim();
      if (!outcome.active) {
        return outcome;
      }
      const { port, ...rest } = outcome;
      // The PCM port goes to the page on its own message: `invoke` can only
      // return data, and a MessagePort is not data.
      event.sender.postMessage("pqp:native-share-audio-port", { sessionId: rest.sessionId }, [port]);
      return rest;
    },
    { rejected: { active: false, reason: "none", stage: null, hr: null } },
  );

  ipcGuard.handle("pqp:native-share-audio-stop", (_event, sessionId) => {
    shareAudioController?.stop(typeof sessionId === "string" ? sessionId : undefined);
  });

  /**
   * `share_high_motion_guard`: the page says a screen share is live or over.
   * Answers the app window only, like every channel that changes what this
   * machine does. Not Windows: nothing to do, and it says so.
   */
  ipcGuard.handle(
    "pqp:share-live",
    (_event, live) => (live === true ? sharePriority.start() : sharePriority.stop()),
    { rejected: { live: false, boost: "unsupported", processes: 0 } },
  );

  /** What this shell knows about the share pipeline, for `pqpShareHealth()`. */
  ipcGuard.handle(
    "pqp:share-health",
    () => {
      return {
        platform: process.platform,
        versions: {
          electron: process.versions.electron ?? null,
          chrome: process.versions.chrome ?? null,
        },
        gpu: gpuStatusSummary(),
        priority: sharePriority.status(),
        capture: screenCapturerFor(process.platform, os.release()),
      };
    },
    { rejected: null },
  );

  /**
   * `share_game_capture_hint`: is a Direct3D app holding the display in
   * exclusive fullscreen right now (`SHQueryUserNotificationState`)? Asked by
   * the page only when it already suspects a dead share. Never touches the
   * game: see `lib/fullscreen-state.js`. App window only.
   */
  ipcGuard.handle("pqp:fullscreen-app-state", async () => fullscreenState.query(), {
    rejected: { state: "unsupported", raw: null, exclusiveFullscreen: null },
  });

  /**
   * `capabilities.elevationState`: is this shell running elevated? Asked by
   * the page only after a share failed, or when a share is about to start.
   * `{ elevated: boolean | null }`, null when unknown. App window only.
   */
  ipcGuard.handle("pqp:elevation-state", async () => elevationProbe.query(), {
    rejected: { elevated: null },
  });

  ipcGuard.on("pqp:voice-state", (_event, payload) => {
    const next = normalizeVoiceState(payload);
    if (
      next.inCall === voiceState.inCall &&
      next.muted === voiceState.muted &&
      next.deafened === voiceState.deafened
    ) {
      return;
    }
    voiceState = next;
    refreshTray();
  });

  ipcGuard.on("pqp:signed-in", (_event, value) => {
    signedIn = value === true;
  });

  ipcGuard.on("pqp:notify", (_event, payload) => {
    if (!payload || typeof payload.title !== "string") {
      return;
    }
    showNotification({
      title: payload.title,
      body: typeof payload.body === "string" ? payload.body : "",
      tag: typeof payload.tag === "string" ? payload.tag : "",
      path: sanitizeAppPath(payload.path),
      // Only a real boolean counts; anything else is an older renderer.
      silent: typeof payload.silent === "boolean" ? payload.silent : undefined,
    });
  });

  app.whenReady().then(async () => {
    app.setName("pqp");
    logGpuStatus();
    app.once("gpu-info-update", logGpuStatus);
    registerProtocolClient();
    const locale = loadLocale(app.getPath("userData"), app.getLocale());
    setLanguage(locale);
    applySpellcheckLanguages(locale);
    createAppMenu();
    trayPrefs = loadTrayPrefs(app.getPath("userData"));
    // Asked before the tray exists so `trayHostAtCreation` is the real
    // answer. A no-op off Linux, and never more than half a second of
    // startup: a bus that slow leaves the answer for the next focus.
    await Promise.race([
      refreshTrayHost({ force: true }),
      new Promise((resolve) => setTimeout(resolve, 500)),
    ]);
    createTray();
    collectDeepLinkFromArgv(process.argv);

    let appUrl;
    try {
      appUrl = await resolveAppUrl();
    } catch (err) {
      console.error("[pqp]", err.message || err);
      app.quit();
      return;
    }

    console.log(`[pqp] Loading ${appUrl}`);
    // A share bus left by a crash (or a kill) is harmless but visible in the
    // desktop's sound settings. Clear it before anybody can share again, but
    // only when the marker says a session was live and never ended: otherwise
    // this launch does not touch the sound server at all.
    if (linuxShareAudio && fs.existsSync(linuxShareAudioMarkerPath())) {
      linuxShareAudio
        .cleanup()
        .then((remaining) => {
          // Kept while anything of ours is still loaded: the next launch
          // looks again instead of forgetting it.
          if (remaining === 0) {
            setLinuxShareAudioMarker(false);
          }
        })
        .catch(() => {});
    }
    const allowedOrigin = configureSessionSecurity(appUrl);
    // A shell that has just been updated must not load the site out of the
    // service worker and HTTP cache the PREVIOUS shell left in this profile: a
    // Windows PC ran the new shell around the old website that way on
    // 2026-09-30. Once per shell version, before the first load; never fatal.
    await clearWebCacheIfShellUpdated({
      userDataPath: app.getPath("userData"),
      version: app.getVersion(),
      session: session.defaultSession,
      log: (...args) => console.warn("[pqp]", ...args),
    });
    recreateWindow = () => createWindow(appUrl, allowedOrigin);
    createWindow(appUrl, allowedOrigin);
    // The box never goes over a call: `voiceState` is what the page reports.
    initAutoUpdate(() => mainWindow, () => voiceState.inCall);

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow(appUrl, allowedOrigin);
      } else if (mainWindow) {
        mainWindow.show();
      }
    });
  });

  app.on("window-all-closed", () => {
    // The tray keeps the app alive on every platform now: closing the window
    // during a call hides it, and hiding is not a reason to quit and hang up.
    // Without a tray (or without a call) the old rule stands.
    if (process.platform === "darwin") {
      return;
    }
    if (tray && !tray.isDestroyed() && voiceState.inCall && !quitting) {
      return;
    }
    app.quit();
  });

  app.on("before-quit", () => {
    quitting = true;
    desktopAuth.stop();
    sharePriority.stop();
    if (staticServer) {
      const server = staticServer;
      staticServer = null;
      server.close().catch(() => {});
    }
  });

  // Belt and braces: Electron unregisters on exit anyway, but a stuck global
  // hotkey is the failure people would have to reboot to clear.
  app.on("will-quit", () => {
    pttAccelerator = null;
    pttRegistered = null;
    pttHold.dispose();
    pttNativeBinding = null;
    pttNativeSession.dispose();
    pttNativeShortcutRegistered = null;
    pttNativeShortcutHold.dispose();
    globalVoiceHotkeys = { toggleMute: null, toggleDeafen: null };
    globalVoiceRegistered = { toggleMute: null, toggleDeafen: null };
    globalShortcut.unregisterAll();
    shareAudioController?.dispose();
    // Synchronously, because nothing async runs after this event. Every app
    // sitting on the share bus falls back to the default output when it goes.
    const busModules = linuxShareAudio?.activeModules().reverse() ?? [];
    let unloadFailed = false;
    for (const index of busModules) {
      try {
        execFileSync("pactl", ["unload-module", String(index)], {
          env: PACTL_ENV,
          timeout: 1000,
        });
      } catch {
        // Next launch's cleanup takes what this could not: the marker stays.
        unloadFailed = true;
      }
    }
    if (busModules.length > 0 && !unloadFailed) {
      setLinuxShareAudioMarker(false);
    }
    if (tray && !tray.isDestroyed()) {
      tray.destroy();
    }
    tray = null;
  });
}
