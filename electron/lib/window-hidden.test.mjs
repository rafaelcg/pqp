import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

const require = createRequire(import.meta.url);
const { POLL_MS, readWindowHidden, trackWindowHidden } = require("./window-hidden.js");

function fakeWindow() {
  const win = new EventEmitter();
  Object.assign(win, {
    visible: true,
    minimized: false,
    focused: false,
    destroyed: false,
    isVisible: () => win.visible,
    isMinimized: () => win.minimized,
    isFocused: () => win.focused,
    isDestroyed: () => win.destroyed,
  });
  return win;
}

const mac = { platform: "darwin", env: {} };
const wayland = { platform: "linux", env: { XDG_SESSION_TYPE: "wayland" } };

describe("readWindowHidden", () => {
  it("counts minimised and hidden", () => {
    const win = fakeWindow();
    win.minimized = true;
    assert.equal(readWindowHidden(win, mac), true);
    win.minimized = false;
    win.visible = false;
    assert.equal(readWindowHidden(win, mac), true);
  });

  it("does not count an unfocused window that is on screen", () => {
    assert.equal(readWindowHidden(fakeWindow(), mac), false);
  });

  it("never calls a focused window hidden", () => {
    const win = fakeWindow();
    Object.assign(win, { focused: true, minimized: true, visible: false });
    assert.equal(readWindowHidden(win, mac), false);
  });

  it("does not trust minimise under Wayland, but does trust hide", () => {
    const win = fakeWindow();
    win.minimized = true;
    assert.equal(readWindowHidden(win, wayland), false);
    assert.equal(
      readWindowHidden(win, { platform: "linux", env: { WAYLAND_DISPLAY: "wayland-0" } }),
      false,
    );
    assert.equal(readWindowHidden(win, { platform: "linux", env: {} }), true);
    win.visible = false;
    assert.equal(readWindowHidden(win, wayland), true);
  });

  it("says not hidden when it cannot tell", () => {
    assert.equal(readWindowHidden(null, mac), false);
    const win = fakeWindow();
    win.isVisible = () => {
      throw new Error("gone");
    };
    assert.equal(readWindowHidden(win, mac), false);
  });
});

describe("trackWindowHidden", () => {
  let sent;
  let win;
  beforeEach(() => {
    mock.timers.enable({ apis: ["setInterval"] });
    sent = [];
    win = fakeWindow();
    trackWindowHidden(win, (hidden) => sent.push(hidden), mac);
  });
  afterEach(() => mock.timers.reset());

  it("reports minimise, then every sign of coming back", () => {
    win.minimized = true;
    win.emit("minimize");
    assert.deepEqual(sent, [true]);
    for (const name of ["restore", "show", "focus", "maximize", "enter-full-screen"]) {
      sent.length = 0;
      // Even while the window still claims to be minimised.
      win.emit(name);
      assert.deepEqual(sent, [false], name);
    }
  });

  it("ignores a `hide` event for a window that is only covered", () => {
    win.emit("hide");
    assert.deepEqual(sent, []);
  });

  it("notices a return that no event reported", () => {
    win.visible = false;
    win.emit("hide");
    win.visible = true;
    mock.timers.tick(POLL_MS);
    assert.deepEqual(sent, [true, false]);
  });

  it("notices a hide that no event reported, and says it once", () => {
    win.visible = false;
    mock.timers.tick(POLL_MS * 3);
    assert.deepEqual(sent, [true]);
  });

  it("stops looking once the window is closed", () => {
    win.emit("closed");
    win.visible = false;
    mock.timers.tick(POLL_MS * 2);
    assert.deepEqual(sent, []);
  });
});

describe("the wiring in main.js", () => {
  const main = readFileSync(new URL("../main.js", import.meta.url), "utf8");
  it("pushes to the page and answers it through the guard", () => {
    assert.match(main, /trackWindowHidden\(mainWindow,/);
    assert.match(main, /sendToRenderer\("pqp:window-hidden"/);
    assert.match(main, /ipcGuard\.handle\("pqp:get-window-hidden"/);
  });
});
