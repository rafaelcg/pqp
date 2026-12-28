export interface PqpDesktop {
  platform: string;
  isElectron: true;
  hasCustomTitleBar: boolean;
  onToggleMute(cb: () => void): () => void;
  /** Subscribe to Cmd/Ctrl+Shift+D deafen toggle from the app menu. */
  onToggleDeafen?(cb: () => void): () => void;
  /** In-app path under `/app` (main process maps `pqp://` → `/app/...`). */
  onDeepLink(cb: (appPath: string) => void): () => void;
  getPendingDeepLink(): Promise<string | null>;
  /**
   * Present only in shells that answer display-media requests. Older shells
   * predate the handler, so absence means "too old to share a screen" rather
   * than "unknown" — see `desktopPredatesScreenShare`.
   */
  canShareScreen?: true;
  /**
   * Present when the share picker itself asks "share this computer's audio?"
   * Absence means an older picker that treats `audioRequested` as the whole
   * switch, so the page must ask first — or not request audio at all.
   */
  sharePickerOffersAudio?: true;
  /**
   * What a screen capture can do in THIS shell, said by the shell.
   *
   * Absent in every build before 0.1.6, so absence is not "cannot": it means
   * fall back to the two flags above plus `platform`, which is what the client
   * did for every shell until now. See `DesktopShareCapabilities`.
   */
  capabilities?: DesktopShareCapabilities;
  /**
   * Native share audio on Windows (`capabilities.nativeShareAudio`): can this
   * machine capture a share's sound per process? See
   * `lib/native-share-audio.ts` for the whole handshake.
   */
  nativeShareAudioStatus?(): Promise<NativeShareAudioStatus>;
  /** The next share's picker offers the sound box; call before `getDisplayMedia`. */
  nativeShareAudioArm?(): Promise<boolean>;
  /**
   * The share just requested failed. True when it carried loopback sound and
   * the next `getDisplayMedia({ audio: false })` reuses its surface without
   * a picker. See `capabilities.silentRetry`.
   */
  shareSilentRetryArm?(): Promise<boolean>;
  /**
   * `shareSilentRetryArm` with the reason for a refusal. Only `"no-loopback"`
   * proves the sound was not what failed. See `capabilities.silentRetryReason`.
   */
  shareSilentRetryArmReason?(): Promise<
    "armed" | "no-loopback" | "expired" | "other-frame" | "unknown"
  >;
  /**
   * The share just requested was answered with nothing, which the page sees
   * as `AbortError: Invalid capture constraints` whatever the cause. Which
   * refusal it was, once, or null. See `capabilities.shareRefusalReason` and
   * `lib/share-shell-refusal.ts`.
   */
  shareRefusalReason?(): Promise<string | null>;
  /**
   * Is this shell running elevated ("Executar como administrador")? Windows
   * Graphics Capture refuses an elevated process, so every share fails.
   * `elevated` is null when the shell could not tell, which is never read as
   * elevated. See `capabilities.elevationState` and `lib/desktop-elevation.ts`.
   */
  elevationState?(): Promise<{ elevated: boolean | null }>;
  /**
   * After `getDisplayMedia`: did the share start a capture? If so its PCM
   * port has been posted to this window as a `message` event first.
   */
  nativeShareAudioClaim?(): Promise<NativeShareAudioClaim>;
  /** The share is over; with its `sessionId`, only that capture. */
  nativeShareAudioStop?(sessionId?: string): Promise<void>;
  /**
   * The shell's capture ended on its own (the stream failed, the device went
   * away) and has already cleaned up its side. Returns the unsubscribe.
   * Absent in shells from before this event.
   */
  onNativeShareAudioEnded?(
    callback: (event: { sessionId: string; reason: string }) => void,
  ): () => void;
  /**
   * `share_high_motion_guard`: a screen share is live (true) or over (false).
   * While it is, the shell raises the priority of its renderer and GPU
   * processes on Windows, and puts them back afterwards; everywhere else it
   * does nothing. Resolves with what the shell did. Absent in shells built
   * before it, and the page only calls it with the flag on.
   */
  setShareLive?(live: boolean): Promise<DesktopShareLiveResult>;
  /**
   * What the shell knows about this machine's share pipeline: the GPU feature
   * status (is video encode hardware or software), the priority boost and the
   * versions. For `pqpShareHealth()`.
   */
  shareHealth?(): Promise<DesktopShareHealth>;
  /**
   * `share_game_capture_hint`: whether Windows says a Direct3D app holds the
   * display in exclusive fullscreen right now (`SHQueryUserNotificationState`,
   * `electron/lib/fullscreen-state.js`). Absent in shells before it, which the
   * page reads as "cannot tell" and then never shows the card.
   */
  fullscreenAppState?(): Promise<DesktopFullscreenAppState>;
  /**
   * macOS share audio: is this Mac new enough (14.2+) for Chromium's CoreAudio
   * Tap? `supported: false` off macOS. Absent in shells before it.
   */
  macShareAudioStatus?(): Promise<{ supported: boolean; version: string | null }>;
  /**
   * Right before the `getDisplayMedia` of a share that asks for sound with the
   * runtime flag on: the shell answers loopback to the next request only.
   */
  macShareAudioArm?(): Promise<boolean>;
  /** Opens System Settings at Privacy & Security > System Audio Recording. */
  macShareAudioOpenSettings?(): Promise<boolean>;
  /**
   * Linux share audio: can this machine build the "everything but pqp" bus?
   * `available: false` off Linux and where `pactl` is missing.
   */
  linuxShareAudioStatus?(): Promise<{
    available: boolean;
    server: string | null;
    /** `no-pactl` or `no-server` when unavailable. Absent in shells before 0.2.12. */
    reason?: string | null;
  }>;
  /**
   * Right before the `getDisplayMedia` of a share the person said yes to
   * sound for: lets the shell build the bus for the next display request only.
   */
  linuxShareAudioArm?(): Promise<boolean>;
  /**
   * After `getDisplayMedia` resolved: is this share's bus up, and which
   * `enumerateDevices` label is its capture source?
   */
  linuxShareAudioClaim?(): Promise<{ active: boolean; label: string | null }>;
  /**
   * What the live (or last) Linux share did with every playback stream it
   * saw, for the share diagnostic page (`client/public/share-diagnostic.html`).
   * Null off Linux and before any share; absent in shells before 0.2.4.
   */
  linuxShareAudioDiagnostics?(): Promise<LinuxShareAudioDiagnostics | null>;
  /** Older shells predate theming, so this may be absent. */
  setTheme?(theme: "dark" | "light"): void;
  /** Persist the UI locale in the main process and rebuild the app menu. */
  setLocale?(locale: "en" | "pt-BR" | "es"): Promise<string | null>;
  /**
   * Launch at login. macOS and Windows only: Electron's login-item API has no
   * Linux implementation, so a Linux shell answers `false` to both rather
   * than a toggle that looks like it worked. Absent in shells built before
   * this landed.
   */
  getStartAtLogin?(): Promise<boolean>;
  setStartAtLogin?(value: boolean): Promise<boolean>;
  /** Dock / taskbar mention count. Older shells predate notifications. */
  setBadgeCount?(count: number): void;
  /**
   * Show an OS notification from the main process rather than the renderer,
   * which is the only side that can raise the window when it is clicked.
   */
  notify?(payload: {
    title: string;
    body: string;
    /** Collapses repeats from the same channel onto one notification. */
    tag: string;
    /** In-app path under `/app` to open on click. */
    path: string;
    /**
     * `true`: the app plays its own sound, so the OS banner stays silent.
     * `false`: app sounds are off, so the OS plays its own. Omitted (and in
     * shells that predate the field) the banner is silent.
     */
    silent?: boolean;
  }): void;
  onNotificationClick?(cb: (appPath: string) => void): () => void;
  /**
   * Present only in shells that open Clerk in the system browser. Absence
   * means keep the in-app modal — the hosted client runs inside older
   * binaries, same as `canShareScreen`.
   */
  startDesktopAuth?(
    mode: "sign-in" | "sign-up",
  ): Promise<{ ok: boolean; url: string }>;
  cancelDesktopAuth?(): Promise<void>;
  getDesktopAuthStatus?(): Promise<{ active: boolean; url: string | null }>;
  getPendingDesktopAuthTicket?(): Promise<string | null>;
  onDesktopAuthTicket?(cb: (ticket: string) => void): () => void;
  onDesktopAuthEnded?(cb: (reason: "expired" | "cancelled") => void): () => void;
  /**
   * Global push-to-talk. Hand the shell an Electron accelerator (see
   * `push-to-talk-accelerator.ts`) or `null` to let go of it. Resolves with
   * whether the OS accepted the registration; a key another app already owns
   * comes back `false` and push-to-talk stays in-window only. Older shells
   * predate the bridge, so both may be absent.
   */
  bindPushToTalk?(accelerator: string | null): Promise<boolean>;
  /** Presses and releases of the bound key while another app is focused. */
  onPushToTalk?(cb: (held: boolean) => void): () => void;
  /**
   * The Tier 2 push-to-talk path: a native global keyboard/mouse hook
   * (`uiohook-napi`, `electron/lib/native-ptt-hook.js`) instead of
   * `globalShortcut`'s auto-repeat inference. Absent in a browser and in a
   * shell built before it landed. `usePushToTalk` (`use-push-to-talk.ts`)
   * feature-detects it and falls all the way back to `bindPushToTalk` /
   * `onPushToTalk` above when it is missing, which is the exact behaviour
   * this bridge method superseded, not a degraded stand-in for it.
   *
   * Handles BOTH mechanisms behind one call: the main process tries the
   * native hook first and falls back to `globalShortcut` itself when the
   * hook is unavailable, denied, or the binding is a mouse button on a
   * platform where only the hook can express that (`result.via` says
   * which, or `"none"` when neither could take it (always `"none"` for a
   * mouse binding without the hook). `null` releases the binding.
   */
  bindPushToTalkNative?(
    binding: DesktopPttBinding | null,
    releaseDelayMs: number,
  ): Promise<DesktopPttBindResult>;
  /** Presses and releases of the bound key/button while another app is focused, via the native hook or its `globalShortcut` fallback. */
  onPushToTalkNative?(cb: (held: boolean) => void): () => void;
  /**
   * macOS only: whether Input Monitoring/Accessibility looks granted, so
   * far as Electron can see (`systemPreferences.isTrustedAccessibilityClient`
   * is the Accessibility half; there is no Electron API for Input
   * Monitoring at all, so `"granted"` here is a necessary condition for the
   * hook to work, not a sufficient one). `"not-required"` off macOS.
   */
  getPttPermissionStatus?(): Promise<PttPermissionStatus>;
  /** Opens the macOS Accessibility and Input Monitoring panes. No-op elsewhere. */
  openPttPermissionSettings?(): void;
  /**
   * Whether this platform can run the native hook at all, independent of any
   * binding, so the settings UI can explain the ceiling (Linux/Wayland has
   * none; see `docs/PARITY.md`) before anyone has joined a call to actually
   * try it.
   */
  getPttNativeCapability?(): Promise<DesktopPttNativeCapability>;
  /**
   * Global mute / deafen toggle hotkeys. Same idea as `bindPushToTalk` but
   * two accelerators at once and no hold state: each fires once per press,
   * only while the window is unfocused, and lands back on `onVoiceCommand`
   * ("toggleMute" / "toggleDeafen"), the same channel the tray menu uses.
   * Pass `null` for an accelerator (or the whole call) to let it go, which
   * the caller does on leaving the call as well as on rebind. Resolves with
   * which of the two the OS actually took. Older shells predate the bridge.
   */
  bindGlobalVoiceHotkeys?(accelerators: {
    toggleMute: string | null;
    toggleDeafen: string | null;
  }): Promise<{ toggleMute: boolean; toggleDeafen: boolean }>;
  /**
   * Mirror the call state into the main process so the tray icon and menu
   * can say it. Idle is all three false.
   */
  setVoiceState?(state: DesktopVoiceState): void;
  /**
   * Tell the shell whether somebody is signed in. On Windows and Linux the
   * close button hides to the tray while this is true. Older shells lack it.
   */
  setSignedIn?(signedIn: boolean): void;
  /**
   * Is the window minimised or hidden? Both absent in older shells. See
   * `lib/shell-window-hidden.ts`.
   */
  getWindowHidden?(): Promise<boolean>;
  onWindowHiddenChange?(cb: (hidden: boolean) => void): () => void;
  /** Mute, deafen and leave requested from the tray menu. */
  onVoiceCommand?(cb: (command: DesktopVoiceCommand) => void): () => void;
}

/** What the shell's updater is doing (`electron/lib/update-state.js`). */
export type DesktopUpdateState =
  | { status: "disabled" }
  | { status: "idle" }
  | { status: "checking" }
  | { status: "up-to-date"; checkedAt: number }
  | { status: "available"; version: string }
  | { status: "downloading"; version: string; percent: number }
  | { status: "downloaded"; version: string }
  | { status: "error"; context: "check" | "download"; version: string | null };

export interface DesktopUpdateBridge {
  getState(): Promise<DesktopUpdateState>;
  check(): Promise<boolean>;
  download(): Promise<boolean>;
  /** Restarts the app into the downloaded update. False when there is none. */
  install(): Promise<boolean>;
  /**
   * The page no longer draws the update button (back to the old look): the
   * shell downloads and asks by itself again. Absent in shells built before it.
   */
  release?(): Promise<boolean>;
  onState(cb: (state: DesktopUpdateState) => void): () => void;
}

/**
 * What the desktop shell says its own screen capture can do.
 *
 * WHY THE SHELL SAYS IT AND THE PAGE DOES NOT WORK IT OUT. Until 0.1.6 the
 * client inferred the two things that matter from `platform`: Windows means
 * loopback audio, anything else means silence. That inference was right, and it
 * was still the wrong design, because the page was reasoning about a binary it
 * cannot see — the hosted client runs inside whatever build the user installed.
 * The failure that proved it was not audio at all: the watch party asks for a
 * browser-tab surface, which is the clean audio path in a browser and does not
 * exist in this shell, and the capture was refused outright rather than falling
 * back to a window.
 *
 * So the shell states its own abilities and the page reads them. Every field is
 * a fact about the installed binary, and an OLD shell has none of this object,
 * which is a perfectly good answer too: keep doing what we did before.
 */
export interface DesktopShareCapabilities {
  /** The main process answers `getDisplayMedia` with a real picker. */
  displayMedia: boolean;
  /**
   * `"loopback"` where the shell can hand over the machine's output (Windows
   * only: Chromium's loopback device is WASAPI), `"none"` where it cannot. On
   * `"none"` the page must not ask for audio: a display-audio request the
   * embedder cannot satisfy fails the whole capture, video included.
   */
  systemAudio: "loopback" | "none";
  /**
   * The shell honours `restrictOwnAudio` on the capture request, i.e. it keeps
   * this app's own playback (everybody's voices) out of the tap. False is a
   * shell saying it cannot, and the page then never offers computer audio.
   */
  restrictOwnAudio: boolean;
  /** The shell's own picker asks about computer audio, so the page need not. */
  pickerOffersAudio: boolean;
  /**
   * This shell can capture a share's sound per process through WASAPI
   * process loopback (Windows): the shared window's app, or everything but
   * pqp for a screen, Windows 10 included. The sound does NOT arrive on the
   * display stream; see `lib/native-share-audio.ts`. Absent in every shell
   * before it; off unless the runtime flag says so.
   */
  nativeShareAudio?: boolean;
  /**
   * Linux: this shell can build a capture source carrying every app's sound
   * except its own (`electron/lib/linux-share-audio.js`). The sound does NOT
   * arrive on the display stream; the page opens the source by name. Absent
   * in every shell before it, and off unless the runtime flag says so.
   */
  linuxShareAudio?: boolean;
  /**
   * macOS: this shell can carry the computer's sound on the display stream
   * through Chromium's CoreAudio Tap with its own audio excluded
   * (`electron/lib/mac-share-audio.js`), on macOS 14.2+. A SEPARATE field from
   * `systemAudio`, which stays `"none"` on a Mac so an older page never asks
   * for audio the shell would reject. Absent in every shell before it. Used
   * unless the runtime flag (default on) is switched off.
   */
  macShareAudio?: boolean;
  /**
   * The shell is the Flatpak build (`flatpak/gg.pqp.pqp.yml`). It never
   * offers `linuxShareAudio`; the page uses this for copy only. Absent before.
   */
  flatpak?: boolean;
  /** The shell answers `fullscreenAppState()` (Windows). Absent before it. */
  fullscreenAppState?: boolean;
  /**
   * The shell answers `elevationState()` (Windows): whether it runs elevated,
   * in which case Windows refuses every screen capture. Absent before it and
   * off Windows.
   */
  elevationState?: boolean;
  /**
   * The shell answers `shareSilentRetryArm()` (PQP-31): a share that failed
   * because its loopback sound would not open can be asked again without
   * sound on the same surface, with no second picker. Absent before it.
   */
  silentRetry?: boolean;
  /** The shell answers `shareSilentRetryArmReason()`. Absent before it. */
  silentRetryReason?: boolean;
  /**
   * The shell answers `shareRefusalReason()`: why it answered a share
   * request with nothing (a Cancel, a picker that never loaded, a second
   * request while the picker is open). Absent before it.
   */
  shareRefusalReason?: boolean;
  /** The shell's version, for diagnostics. Null when it could not be read. */
  version: string | null;
}

/** `setShareLive()`: what the shell did with its process priorities. */
export interface DesktopShareLiveResult {
  live: boolean;
  /** Windows only; every other platform answers `unsupported`. */
  boost: "raised" | "restored" | "unsupported" | "failed" | "idle";
  /** How many of the shell's processes now sit above normal priority. */
  processes: number;
}

/** `fullscreenAppState()`: QUERY_USER_NOTIFICATION_STATE, named. */
export interface DesktopFullscreenAppState {
  /** `d3d-fullscreen`, `busy`, `accepts-notifications`, ..., `unknown`, `unsupported`. */
  state: string;
  raw: number | null;
  /** True for QUNS_RUNNING_D3D_FULL_SCREEN; null when the shell could not tell. */
  exclusiveFullscreen: boolean | null;
}

/** `shareHealth()`: the shell's half of `pqpShareHealth()`. */
export interface DesktopShareHealth {
  platform: string;
  versions: { electron: string | null; chrome: string | null };
  /** Chromium's own GPU feature status; `video_encode` is the one that matters. */
  gpu: {
    videoEncode: string | null;
    videoDecode: string | null;
    gpuCompositing: string | null;
    /** True when `video_encode` is enabled, false when it is a software fallback, null when unknown. */
    hardwareVideoEncode: boolean | null;
    status: Record<string, string> | null;
  };
  priority: {
    live: boolean;
    boost: DesktopShareLiveResult["boost"];
    processes: number;
  };
  /**
   * Which capturer Chromium uses here, from the shell's reading of Chromium's
   * source (`electron/lib/capture-backend.js`). Absent in shells before it.
   */
  capture?: {
    build: number | null;
    screen: "wgc" | "dxgi-gdi" | null;
    window: "wgc" | null;
  };
}

/** `nativeShareAudioStatus()`: whether this machine can, and if not why. */
export interface NativeShareAudioStatus {
  available: boolean;
  /** Why not, for the log: `platform`, `load`, `activate`, `timeout`, ... */
  reason: string | null;
  stage: string | null;
  /** The HRESULT that refused, unsigned. */
  hr: number | null;
  /** Windows NT build, 19045 for Windows 10 22H2. */
  build: number;
}

/** `nativeShareAudioClaim()`: whether the share that just started carries sound. */
export interface NativeShareAudioClaim {
  active: boolean;
  sessionId?: string;
  /** What is captured: `exclude` (everything but pqp) or `include` (one app). */
  target?: { mode: "include" | "exclude"; reason: string; exe: string | null } | null;
  reason?: string;
  stage?: string | null;
  hr?: number | null;
}

/**
 * `linuxShareAudioDiagnostics()`: one row per playback stream the Linux share
 * watcher saw (`electron/lib/linux-share-audio.js`). `outcome` is one of
 * `linked`, `moved`, `refused`, `move-failed`, `link-failed`, `pending`,
 * `pqp-kept-out`, `pqp-pulled-out`, `moved-back`, `other-output`,
 * `not-playing`, `skipped-module`, `skipped-relay`, `skipped-no-process`.
 */
export interface LinuxShareAudioDiagnostics {
  active?: boolean;
  /** `link` (PipeWire, a second link per stream) or `move` (PulseAudio). */
  mode?: "link" | "move";
  server?: string | null;
  output?: string | null;
  startedAt?: number;
  lastReadAt?: number | null;
  endedReason?: string | null;
  probe?: { available: boolean; server: string | null; mode?: string | null } | null;
  streams?: Array<{
    node: number;
    app: string;
    media: string | null;
    binary: string | null;
    pids: string[];
    flatpak: string | null;
    pinned: boolean;
    own: boolean;
    outcome: string;
    detail: string | null;
  }>;
}

export interface DesktopVoiceState {
  inCall: boolean;
  muted: boolean;
  deafened: boolean;
}

export type DesktopVoiceCommand = "toggleMute" | "toggleDeafen" | "leave";

/**
 * A push-to-talk binding as sent to the native-hook bridge. Same fields as
 * the renderer's `PttBinding` (`components/voice/push-to-talk.ts`). This is
 * a separate type rather than a re-export because it crosses the preload
 * bridge as plain IPC-serializable data, not a shared module.
 */
export interface DesktopPttBinding {
  device: "keyboard" | "mouse";
  code: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
  /**
   * The Electron accelerator equivalent, for the `globalShortcut` fallback.
   * `null` for a mouse binding (no such thing exists) or a keyboard code
   * `bindingToAccelerator` has no spelling for (a modifier held alone).
   */
  accelerator: string | null;
}

export interface DesktopPttBindResult {
  /** Whether *something* is holding this binding globally right now. */
  registered: boolean;
  /** Which mechanism is backing `registered`. */
  via: "native" | "shortcut" | "none";
  /**
   * Why `via` is `"none"` (or `"shortcut"` when the hook would have been
   * preferred), for the settings UI to explain rather than just say no:
   * `"wayland"` (Linux, no global capture at all), `"denied"` (macOS
   * permission), `"unavailable"` (module missing / platform prebuild
   * missing / hook failed to start for an unrecognized reason), or absent
   * when there is nothing to explain.
   */
  reason?: "wayland" | "denied" | "unavailable";
}

export type PttPermissionStatus =
  | "not-required"
  | "granted"
  | "denied"
  | "unknown";

export interface DesktopPttNativeCapability {
  supported: boolean;
  /** Set when `supported` is false. `"wayland"` is the one an operator can act on (switch session type); `"platform"` means the prebuild does not cover this OS at all. */
  reason?: "wayland" | "platform";
}

export function getDesktop(): PqpDesktop | undefined {
  if (typeof window === "undefined") {
    return undefined;
  }
  return window.pqpDesktop;
}

export function isDesktopApp(): boolean {
  return getDesktop()?.isElectron === true;
}

/** i18next `context` for permission copy that must not say "browser" in Electron. */
export function desktopContext(): { context: "desktop" } | undefined {
  return isDesktopApp() ? { context: "desktop" } : undefined;
}

/**
 * True in a desktop shell too old to capture a screen.
 *
 * WHY ABSENCE IS THE TEST. The shell gained
 * `setDisplayMediaRequestHandler` in 92ab7f7, which never reached a tagged
 * release — so every installed build was one that Chromium happily gave a
 * `getDisplayMedia` to and then had no embedder to answer it. The rejection
 * looks identical to a browser that cannot capture at all, and the client
 * said so, which was wrong and unactionable: the user's app *can* do this,
 * theirs is just old.
 *
 * The shell loads the live web client, so a client deployed today runs inside
 * a shell built weeks ago. Feature-detecting the shell is therefore the only
 * honest way to tell those two failures apart, and a missing key is a
 * perfectly good detector: old shells cannot have opted in to a flag that did
 * not exist when they were built.
 *
 * False in a browser. A browser that cannot share is genuinely unsupported and
 * already has its own wording; telling somebody on Firefox to update a desktop
 * app they do not have would be worse than the bug this replaces.
 */
export function desktopPredatesScreenShare(): boolean {
  const desktop = getDesktop();
  if (desktop === undefined) {
    return false;
  }
  // Either signal is enough. `capabilities.displayMedia` is what a current
  // shell says; `canShareScreen` is what 0.1.3 through 0.1.5 said and what the
  // hosted client still meets every day. A shell that says neither is old, and
  // saying "update the app" to somebody whose app CAN share is the mistake this
  // whole function exists to avoid.
  return (
    desktop.capabilities?.displayMedia !== true && desktop.canShareScreen !== true
  );
}

/**
 * The shell's screen-capture abilities, or null in a browser / an old shell.
 *
 * Null is not "cannot share": it is "this shell does not say", and every caller
 * has to keep the answer it had before the object existed.
 */
export function desktopShareCapabilities(): DesktopShareCapabilities | null {
  return getDesktop()?.capabilities ?? null;
}

const SHELL_VERSION_PATTERN = /^\d+\.\d+\.\d+([-+][\w.]+)?$/;

/**
 * The Electron shell's own version (`0.2.9`), which is not the web bundle's
 * build id. Null in a browser, in a shell that predates
 * `capabilities.version`, and for anything not shaped like a semver: the value
 * comes from a launch argument and ends up in a line people paste to support.
 */
export function desktopShellVersion(): string | null {
  return sanitizeShellVersion(getDesktop()?.capabilities?.version);
}

/** The version if it is shaped like a semver, otherwise null. */
export function sanitizeShellVersion(version: unknown): string | null {
  return typeof version === "string" && SHELL_VERSION_PATTERN.test(version)
    ? version
    : null;
}

/**
 * Normalize a deep-link payload to an `/app` path.
 * Accepts either a mapped path (`/app/...`) or a raw `pqp://` URL.
 */
export function deepLinkToAppPath(input: string): string {
  if (!input) {
    return "/app";
  }
  if (input.startsWith("/app")) {
    return input;
  }
  if (input.startsWith("/")) {
    return `/app${input === "/" ? "" : input}`;
  }
  if (!input.startsWith("pqp://")) {
    return `/app/${input.replace(/^\/+/, "")}`;
  }
  try {
    const parsed = new URL(input);
    const host = parsed.hostname;
    const rest = parsed.pathname.replace(/^\/+|\/+$/g, "");
    const segments = [host, rest].filter(Boolean).join("/");
    if (!segments || segments === "open" || segments === "app") {
      return "/app";
    }
    if (segments.startsWith("app/")) {
      return `/${segments}`;
    }
    return `/app/${segments}`;
  } catch {
    return "/app";
  }
}
