import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { describe, it } from "node:test";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(path.join(here, "..", "package.json"), "utf8"));

/**
 * "Não consigo compartilhar áudio na call. Eu uso o PQP no .deb no linux
 * ubuntu" (feedback #133, 2026-11-29).
 *
 * The Linux share bus is built entirely with `pactl` (`lib/linux-share-audio.js`).
 * Ubuntu's desktop image since 23.04 runs PipeWire, and `pipewire-pulse` only
 * SUGGESTS `pulseaudio-utils`: the 24.04 desktop ISO manifest has `pipewire-pulse`,
 * `pipewire-bin` and `libpulse0` and does not have `pulseaudio-utils`. So a stock
 * 24.04 install has the sound but not the tool, the probe answers "no-pactl",
 * and the page quietly offers no sound. electron-builder's default `.deb`
 * depends list (gtk, nss, ...) does not name it either.
 *
 * It is a hard `Depends`, not a `Recommends`, on purpose: electron-updater's
 * in-app update runs `dpkg -i` (which never installs Recommends) and only falls
 * back to `apt-get install -f` when a dependency is unmet. Passed through `fpm`
 * because setting `deb.depends` would REPLACE electron-builder's defaults.
 */
describe(".deb dependencies", () => {
  it("depends on pulseaudio-utils so `pactl` exists", () => {
    const args = pkg.build?.deb?.fpm ?? [];
    const at = args.findIndex((a, i) => a === "-d" && args[i + 1] === "pulseaudio-utils");
    assert.ok(at >= 0, "build.deb.fpm must carry `-d pulseaudio-utils`");
  });

  it("does not replace electron-builder's default depends list", () => {
    assert.equal(pkg.build?.deb?.depends, undefined);
    assert.equal(pkg.build?.linux?.depends, undefined);
  });
});
