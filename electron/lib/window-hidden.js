/**
 * Is the main window off screen: minimised, hidden to the tray, or the app
 * hidden (Cmd+H)?
 *
 * WHY THE SHELL HAS TO SAY. `main.js` turns background throttling off (calls
 * must survive an API restart), and with it off the page stays
 * `visibilityState === "visible"` while minimised or hidden, so the client
 * kept downloading and decoding every camera and screen share for nobody.
 *
 * ONLY MINIMISED AND HIDDEN COUNT. A covered window, an unfocused one on a
 * second monitor, another Space and a locked screen are all "on screen": a
 * frozen picture somebody is looking at costs far more than wasted bytes.
 * Whenever this cannot tell, the answer is "not hidden".
 *
 * THE STATE IS READ, NOT INFERRED FROM EVENT NAMES. Events only say when to
 * look. On macOS in particular `hide`/`show` follow occlusion, so a window
 * that is merely covered can emit `hide`.
 */

/** A slow look while the window exists, for a transition no event reported. */
const POLL_MS = 2000;

/** Signs that the window is on screen. They resume without asking anything. */
const ON_SCREEN_EVENTS = ["restore", "show", "focus", "maximize", "enter-full-screen"];
/** Signs that something changed. The window is asked what. */
const LOOK_EVENTS = ["minimize", "hide", "unmaximize", "leave-full-screen", "blur"];

/**
 * Under Wayland a client is not told when the compositor minimises or restores
 * it, so `isMinimized()` cannot be trusted there. Hidden to the tray (our own
 * `hide()`) still can.
 */
function minimiseIsReliable(platform, env) {
  if (platform !== "linux") {
    return true;
  }
  return (
    String(env?.XDG_SESSION_TYPE ?? "").toLowerCase() !== "wayland" &&
    !env?.WAYLAND_DISPLAY
  );
}

function readWindowHidden(win, { platform = process.platform, env = process.env } = {}) {
  if (!win || win.isDestroyed()) {
    return false;
  }
  try {
    // Somebody is typing into it, whatever else it claims.
    if (win.isFocused()) {
      return false;
    }
    if (!win.isVisible()) {
      return true;
    }
    return minimiseIsReliable(platform, env) && win.isMinimized() === true;
  } catch {
    return false;
  }
}

/**
 * Call `send(hidden)` as the window leaves and returns to the screen. Every
 * on-screen event sends `false`, repeats included, so a page that lost a
 * message hears it again; the rest send only a change.
 */
function trackWindowHidden(win, send, options = {}) {
  let last = false;
  const push = (hidden, always) => {
    if (win.isDestroyed() || (!always && hidden === last)) {
      return;
    }
    last = hidden;
    send(hidden);
  };
  const look = () => push(readWindowHidden(win, options), false);
  for (const name of ON_SCREEN_EVENTS) {
    win.on(name, () => push(false, true));
  }
  for (const name of LOOK_EVENTS) {
    win.on(name, look);
  }
  const timer = setInterval(look, options.pollMs ?? POLL_MS);
  timer.unref?.();
  win.once("closed", () => clearInterval(timer));
}

module.exports = { POLL_MS, minimiseIsReliable, readWindowHidden, trackWindowHidden };
