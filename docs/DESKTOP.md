# Desktop app (Electron)

The desktop build of pqp. Native window, dock badge, OS notifications, global
mute shortcut, `pqp://` deep links, and auto-update — around the same React
client the browser runs.

- Code: [`electron/`](../electron) — see [`electron/README.md`](../electron/README.md) for the runtime/IPC surface.
- CI: [`.github/workflows/electron.yml`](../.github/workflows/electron.yml)
- Distribution: GitHub Releases on `rafaelcg/pqp`, tags matching `v*`.
- Public page: [`https://pqp.gg/download`](https://pqp.gg/download)

---

## 1. What the app actually loads

**A packaged build loads the hosted web app (`https://pqp.gg/app`) in a native
window.** It does not run the client bundled inside the `.app`.

This is not an accident, and it is the single most important thing to know
about the desktop build:

The API enforces a CORS allowlist in production (`CORS_ALLOWED_ORIGINS`,
resolved by `resolveCorsOrigin` in `server/src/lib/http.ts`). The shell used to
serve the bundled client from a local HTTP server bound to
`server.listen(0, "127.0.0.1")` — an **ephemeral** port, so the app's origin was
`http://127.0.0.1:<random>`, different on every launch. No static allowlist can
contain that. A packaged build would have rendered perfectly and then failed
every single API call, in production only, because
`resolveCorsOrigin` returns `*` when `CORS_ALLOWED_ORIGINS` is unset — which is
exactly the local-dev configuration where it was tested.

Clerk has the same problem twice over: the publishable key is bound to allowed
origins, and the server checks the token's `azp` claim against
`CLERK_AUTHORIZED_PARTIES`. Both are origin-shaped. A random loopback port
satisfies neither.

Loading the hosted origin makes the desktop app CORS-identical and
Clerk-identical to the web app. It needs no server-side change of its own.

| Mode | When | Origin |
|---|---|---|
| Hosted (default, packaged) | no env override | `https://pqp.gg` |
| Dev | `pnpm electron:dev` | `http://localhost:5173` |
| Explicit | `PQP_APP_URL=https://…` | that URL, in `pnpm electron:dev` only. An installed build ignores it (and `VITE_APP_URL`) and loads production, unless `PQP_ALLOW_APP_URL_OVERRIDE=1` is set too |
| Bundled client | `PQP_LOAD_STATIC=1` | `http://127.0.0.1:<random>` |

**Testing an installed build against staging** needs both variables:
`PQP_ALLOW_APP_URL_OVERRIDE=1 PQP_APP_URL=https://staging.pqp-3yr.pages.dev`
(`set` / `$env:` on Windows). Without the switch a packaged app logs
`ignoring PQP_APP_URL / VITE_APP_URL in a packaged build` and loads
`https://pqp.gg/app`, so a shortcut or launcher that does not know about it
cannot point the signed app, with its microphone, camera and input-monitoring
grants, at another site. See `electron/lib/app-url.js`.

`PQP_LOAD_STATIC=1` is kept for offline use and self-hosting. A self-hoster
either leaves `CORS_ALLOWED_ORIGINS` unset (which falls open to `*`) or accepts
that the loopback origin cannot be allowlisted. It is not the launch path.

> The long-term answer is a custom `app://` protocol via `protocol.handle`,
> which gives the bundled client a stable origin that *can* be allowlisted.
> That is a real piece of work (CSP, service worker, asset resolution) and is
> not needed to ship.

### Server-side config this requires

**Nothing new.** Confirm the values the web app already needs:

| Where | Name | Must contain |
|---|---|---|
| Fly (API) | `CORS_ALLOWED_ORIGINS` | `https://pqp.gg` |
| Fly (API) | `CLERK_AUTHORIZED_PARTIES` | `https://pqp.gg` |
| Clerk dashboard | allowed origins | `https://pqp.gg` |

If the launch domain is not `pqp.gg`, change `DEFAULT_PROD_URL` in
`electron/main.js` — it is the only place the desktop default lives.

### Desktop sign-in

Current shells do not finish Google/Apple inside the `BrowserWindow`.
**Entrar** / **Criar conta** open the default browser on `/desktop-login`.
After the user confirms, the API mints a 90-second Clerk ticket and the
browser sends it to a one-shot `http://127.0.0.1:<port>/callback` listener
in the main process. Electron redeems the ticket and the age gate still
runs inside `/app`.

Older shells have no `startDesktopAuth` and keep the in-app Clerk modal.
Game-connection OAuth (Steam / Battle.net / Twitch) still hops in-window.

If the account has MFA, Clerk spends the ticket and returns
`needs_second_factor` (TOTP, SMS, backup codes) or `needs_client_trust`.
The shell completes the second factor in `/app` rather than treating that
as a failed redeem. `needs_client_trust` keeps the in-app Clerk modal as
a fallback so the ticket is not a dead end. Desktop auth IPC only answers
when `event.senderFrame` is the app origin.

Local and staging use the Clerk **development** instance. Google and Apple
are off there until someone enables them in the Clerk dashboard (SSO
connections, shared credentials, no custom OAuth apps). Production already
has both, so a packaged build against pqp.gg shows those buttons.

### Consequence for update cadence

Because the shell loads the hosted client, **the product updates itself on
reload.** A web deploy reaches every desktop user the same way as a browser: the
page compares its build to `/version.json`, shows the card, reloads by itself at a
safe moment, and obeys an operator's forced update. All of it is in
[`docs/PWA.md`](./PWA.md) ("Nobody stays on an old bundle"), including why a window
that is never closed used to be stranded. Auto-update (§5) only ships changes to
the *shell*: main process, menus, deep links, permissions, entitlements. That is a
much rarer event, which is why the shell updater is allowed to be patient.

The profile keeps the service worker and the HTTP cache across shell updates, and a
shell update must not load the site out of the ones the previous shell left. So
`electron/lib/web-cache.js` clears both (and only both: sign-in, drafts and
everything else stay) the first time a shell version runs against a profile, before
the first load. View > **Reload and clear cache** (Ctrl/Cmd+Shift+Alt+R) does the
same on demand, for support: a plain Reload cannot fix a stale site while a worker
is answering for the page. Those two are shell changes and reach a user with the
next desktop release; the web-side fix needs only a web deploy.

### Voice across an API restart

The main `BrowserWindow` sets `webContents.setBackgroundThrottling(false)`.
Chromium otherwise delays timers in a minimized window, and the voice resume
TTL is 90 seconds. A minimized call must still reconnect before the server
drops the orphaned peer. Auto-update that reloads the page is a tab reload:
media is gone, same as the browser. iOS and Android do not resume yet.

### Screen sharing on the desktop app

`getDisplayMedia` exists in every Electron renderer and resolves **nothing**
until the main process answers: Chromium delegates "which screen?" to the
embedder. `electron/main.js` registers `session.setDisplayMediaRequestHandler`,
and from 0.1.6 it registers it with **`useSystemPicker: false`**, so that
handler answers every request on every platform. It used to be `true`, which
reads as "prefer the nicer native list on macOS 15+" and means "on macOS none
of our code runs": the screen-recording diagnosis, the labelled picker, the
auto-pick and the loopback mapping were all unreachable there, and every test
of them was testing a path that platform never took.

**The picker** (`electron/picker/`, a `file://` page inside the bundle, strings
from `electron/locales/`) lists screens first, then windows, each with a
thumbnail and an app icon, arrow keys and Enter, Escape to cancel. One surface
and no choice to make (Wayland portals, a permission-less macOS) skips the
dialog entirely. Cancelling becomes a `NotAllowedError`, which the client words
as "blocked or cancelled" rather than as a failure.

**Audio, per OS** — `captureResponse` in `electron/lib/display-sources.js`:

| OS | What a share can carry | How |
|---|---|---|
| Windows 11 (NT build ≥ 22000) | The machine's own output, minus pqp's | `{ video: source, audio: "loopback" }` when the page asked for audio **and** the picker's box was ticked. Electron 43.4+ remaps that to `loopbackWithoutChrome` when the page sent `restrictOwnAudio: true`. `os.release()` is still `10.0.22631` on Windows 11; parse the build, never `major === 11` |
| Windows 10 | Video only | Chromium cannot exclude this app from the mixer. The handler returns no loopback, the picker hides the audio box, and the page asks for no audio |
| macOS | The computer's sound minus pqp's on macOS 14.2+ with a shell that publishes `capabilities.macShareAudio` and `mac_desktop_system_audio` on (the default); video only otherwise | The client asks for no audio track unless the flag is on, the shell publishes `capabilities.macShareAudio` and the Mac is on 14.2 or newer, because an audio request the embedder cannot satisfy rejects the **whole** capture, video included (3 Sep 2026: "o picker fecha e a stream não começa"). With all three, Chromium's CoreAudio Tap carries the sound; see "macOS share audio" below. The picker says plainly on a Mac without it (before 14.2, an older shell, or the flag switched off) that sound is not available yet |
| Linux | Video only, or with `linux_desktop_system_audio` on (0.2.3+) the computer's sound minus pqp's | Chromium's loopback carries the call on Linux, so the shell builds its own bus (`electron/lib/linux-share-audio.js`); see "Linux share audio: what is captured and what is not" below. Wayland may hand back one pre-picked surface |

`loopbackWithMute` is deliberately never used. It taps the same output and
silences the machine while it does, so the presenter stops hearing both the call
and the thing they are presenting. Keeping *our own* audio out of the tap is
`restrictOwnAudio`, a different device.

**What the client is told.** `preload.js` publishes a `capabilities` object
(`displayMedia`, `systemAudio: "loopback" | "none"`, `restrictOwnAudio`,
`pickerOffersAudio`, `version`) and the web client reads it through
`desktopShareCapabilities()` / `liveScreenCaptureEnvironment()`. Before 0.1.6
the page inferred the audio half from `process.platform`, which was correct and
still wrong in kind: the hosted client runs inside whatever binary the user
installed, so the binary has to state its own abilities. The older
`canShareScreen` and `sharePickerOffersAudio` flags stay, because absence is the
signal that tells an out-of-date shell ("update the app") apart from a browser
that genuinely cannot capture.

**There are no tab surfaces here.** `desktopCapturer` knows screens and windows,
full stop. A watch party in a browser asks for `displaySurface: "browser"`
because tab audio is the clean path; that member is a **constraint**, not a
hint, so in the shell Chromium refused the whole capture after the picker closed
("Invalid capture constraints") and `startScreenShare` did not retry, because
that name is neither `TypeError` nor `NotSupportedError`. A presenter on the
desktop app could not start a watch party at all (13 Sep 2026). So the shell
never gets the tab steer, and a desktop watch party may take Windows loopback,
which is the only sound it can carry.

**The trade this made.** macOS now needs the Screen Recording grant, where the
system picker could hand over a surface without one. `screenPermission` +
`explainScreenPermission` open the right System Settings pane when it is
missing. Flipping `useSystemPicker` back to `true` in `main.js` is the one-line
rollback if that grant turns out to be the bigger problem.

**When the sound fails, the picture still goes out (PQP-31).** On Windows 11
the loopback device can refuse to open after the picker has closed. Chromium
then rejects the whole capture with `NotReadableError`, and the handler never
learns about it. From the shell that publishes `capabilities.silentRetry`:

1. The handler remembers the surface of a request it answered with loopback
   (`electron/lib/share-silent-retry.js`). Every new request clears it.
2. The page sees a `NotReadableError` and calls `shareSilentRetryArm()`. The
   arm succeeds only if the request that just failed carried loopback, in the
   last 15 seconds, and came from the same frame.
3. The page asks again with `audio: false`. The handler returns the same
   surface, video only, with no second picker. A request from any other frame
   gets the picker.
4. The share starts and the stage shows `voice.notice.shareAudioFallback`:
   shared without sound, plus the Chrome tab path for sound.

An older shell, a browser, or a failed retry keeps the old path: the error and
the "Compartilhar sem som" button. With nothing on stage, both show in the
docked call bar (`components/voice/docked-share-error.tsx`). Before, the
picker closed and nothing was shown. Code: `client/src/lib/share-silent-fallback.ts`.

A watch party goes silent the same way, from the setup preview's pick
(`watchParty.setup.soundFailed` under the preview) and from a share started
during the party. Live, the host gets a warning instead of the 12-second
notice: it sits above the transmission readout and stays until the share
ends or the host closes it (`VoiceState.watchPartyShareSilent`,
`components/voice/watch-party-silent-share-warning.tsx`). The preview marks
its stream, so the call learns at go-live that the sound failed
(`lostSoundToFailure`).

**Frame rate and size** stay the page's business, not the shell's:
`screenCaptureOptions` asks for 1080p at 30 (60 when the HLS ladder wants it)
and the watch party lowers the capture's height with `applyConstraints` while it
runs. A capture that refuses a constraint keeps running unchanged; nothing in
that path stops a track.

### macOS share audio: what is captured and what is not

Behind `mac_desktop_system_audio` (global, default **on** since 2026-11-05, the kill switch), a shell that publishes
`capabilities.macShareAudio` (0.2.10+) and a Mac on macOS 14.2 or newer. Written
2026-11-05 after a user could not share sound from a Mac; **the capture itself
was not run on a Mac when it was written**, so §"What was verified" lists what
is read off the source and what is still to be seen.

**The mechanism is Chromium's, not ours.** Since Electron 39, `audio:
"loopback"` on macOS 14.2+ is Apple's CoreAudio Tap
(`media/audio/mac/catap_audio_input_stream.mm`). When the page asks
`getDisplayMedia({ audio: { restrictOwnAudio: true } })`, Electron remaps
`"loopback"` to `loopbackWithoutChrome` (`electron_browser_context.cc`, the
`IS_MAC` branch, present on the 44 line), and the tap is built with
`initStereoGlobalTapButExcludeProcesses:` over the CoreAudio process objects of
Chromium's audio service process. Every sound this app plays (the call, the
chime, a film) is rendered by that process, so the call stays out of the share
without any routing of ours. Nothing like Linux's bus is needed.

**What the shell adds**, `electron/lib/mac-share-audio.js`:

- The OS gate. Below 14.2 Chromium has no tap (`CreateCatapAudioInputStream`
  answers null) and a loopback request fails the whole capture, so
  `captureResponse` answers loopback only for `macVersionAllowsSystemAudio(
  process.getSystemVersion())`, which is the macOS version, not the Darwin
  number `os.release()` gives.
- The arm. Like Linux, the page arms right before a share it has asked sound
  for with the flag on (`macShareAudioArm()`); a request that merely carries
  `audioRequested` is answered video only. One request per arm, 30 s expiry.
- The picker row. Armed: the sound switch, starting on, with a hint that macOS
  asks permission the first time. Not armed on 14.2+ (flag off, or a page older
  than the shell): one line saying the desktop app does not carry sound on a Mac
  yet and that a Chrome tab does. Before 14.2: one line saying it needs 14.2.
  Never a switch that would be a lie.
- `NSAudioCaptureUsageDescription` in `build.mac.extendInfo`. Without the key
  macOS never shows the permission prompt and the tap is dead.

**The permission, and its silent failure.** The tap sits behind Privacy &
Security > Screen & System Audio Recording > System Audio Recording Only
(`kTCCServiceAudioCapture`), a separate grant from Screen Recording that no API
can read. Two shapes of "not granted", both handled:

1. Chromium probes the tap when it opens it (`kMacCatapProbeTapOnCreation`, on
   by default in 152). A failed probe fails the open, the capture rejects with
   `NotReadableError`, and PQP-31's silent retry gives the same surface without
   sound. On a Mac shell the notice that follows is the permission card, not the
   generic line.
2. Electron's own docs: the audio track is created `ended` and never delivers
   a sample, with no error. `settleMacShareAudio` takes an already-ended track
   off the stream before it can be published, watches a live one for 2.5 s, and
   raises the same card.

The card (`MacShareAudioPermissionNotice`) says what the viewers get, what to
turn on and has one button that opens the pane
(`macShareAudioOpenSettings()` -> `Privacy_AudioCapture`). A track that is live
and silent is indistinguishable from a Mac playing nothing and is not caught.

**Known edges, said plainly.**

- The exclusion is a list of the audio service's process objects taken when the
  tap opens. If that process has produced no sound yet (a share started alone in
  an empty room) the list is empty, Chromium logs it, and a person who joins
  later could be heard in the share. `macShareAudioStatus` cannot tell the
  difference. The card and the picker hint do not promise otherwise, and the
  retry line tells the presenter to wear headphones if the viewers hear the call.
- `stripLeakedSystemAudioTracks` is skipped on the Mac shell: it keys on
  `getSettings().restrictOwnAudio === false`, a setting written for the Windows
  device. The settings are logged (`[share] mac system audio settings`) so a
  leak report comes with the facts.
- The watch party setup preview opens its own capture and never arms, so it
  stays video only on a Mac.
- macOS 15+ `useSystemPicker` is not used (see `configureSessionSecurity`), so
  this path is the only one a share takes.

**What was verified.** Source read, Electron 44.9.1 (Chromium 152.0.7977.169):
the `IS_MAC` remap, the exclude of the audio service pid, the probe, the 14.2
gate, `NSAudioCaptureUsageDescription` in Electron's docs. Unit tests for the
version gate, the arm, the picker states, the capability, the env wiring and the
dead-track watcher. **Not verified:** a real capture, the prompt, the pane link
(`Privacy_AudioCapture` is what Apple's own sample code uses, not tried here),
the leak edge above. Rafael's test list is in the PR.

### Linux share audio: what is captured and what is not

Behind `linux_desktop_system_audio` (global, default off) and a shell that
publishes `capabilities.linuxShareAudio`. The page arms the shell right before a
share the person said yes to sound for; nothing runs, and no process is spawned,
without both. The capture is a remap source, `pqp-share-audio`, over the monitor
of a null sink, `pqp_share_audio` (the "bus"). pqp's own streams (the call, its
sounds, a film it plays) never reach the bus: that is the whole point.

**Not in the Flatpak build.** The Flathub package never offers it and says why
(§7 "Share audio in the sandbox").

**A watch party asks for it in its setup preview (2026-11).** The preview is the
watch party's only picker: go-live publishes that stream as it is and never arms
the shell. Until this, the preview asked the Linux shell for no sound at all, so
a Linux desktop host always went live silent, flag on or not, while an ordinary
share in the same call carried sound. With the bus ready (shell, flag, sound
server) the preview now asks for it, arms, and attaches it after the pick,
defaulting to yes like the ordinary share prompt; the "sem áudio" line under the
preview covers a failed attach. The bus track is skipped by
`stripLeakedSystemAudioTracks` at go-live (`isLinuxShellShareAudioTrack`),
because that check is about Chromium's mixer tap and this is not one. Client
only. Not yet verified on a Linux machine.

**How the bus is fed, since 0.2.4.** The first report from real hardware (a
CachyOS desktop, PipeWire with pipewire-pulse) said browsers and one game reached
viewers while Spotify from Flathub and Helldivers 2 did not. Up to 0.2.3 the
shell MOVED each app's stream into the bus (`pactl move-sink-input`) and looped
the bus back to the speakers. Reproduced in a container on PipeWire 1.4.2 /
WirePlumber 0.5.8 and on PulseAudio 17, two kinds of stream cannot be moved:

| Stream | What `pactl` shows | Moved (0.2.3) | Why |
|---|---|---|---|
| Opened with `PA_STREAM_DONT_MOVE` | a sink input with `node.dont-reconnect = "true"` | No: `Failure: Invalid argument`, retried silently every 2 s | Wine's winepulse sets that flag whenever a game opens a NAMED endpoint instead of the default one (`pulse_stream_connect` in `dlls/winepulse.drv/pulse.c`), so this is the Proton game case |
| Native PipeWire (Spotify since 1.2.86, `pw-play`, SDL3, GStreamer) | a sink input with NO `application.process.id` (it lives on the client object) | No: skipped, because a stream with no process cannot be proven not to be the call | Spotify community threads and PCPanel issue #92 (June 2026): from 1.2.86 the Linux client opens a native stream named `audio-src` with an `aux0,aux1` map, and the Flathub build's sink input carries only `media.name` and `pipewire.access.portal.app_id` |

Moving also wrote `"target": "pqp_share_audio"` into WirePlumber's
`~/.local/state/wireplumber/stream-properties` for every app it moved, for good.

So on PipeWire, when `pw-dump` and `pw-link` are on PATH (they normally come with
PipeWire itself; Debian and Ubuntu put them in `pipewire-bin`), the
shell LINKS instead: every playback stream that is not pqp's and is playing to
the default output gets a second link from its output ports to the bus. The link
to the speakers is untouched, so the person hears exactly what they heard before,
nothing is remembered, and there is no loopback and none of its latency.
WirePlumber leaves links it did not make alone, across a default-device switch
too, and unloading the bus takes every link into it along. PulseAudio, and
PipeWire without those two tools, keep the move path, which now traces a native
stream to its client's process, asks a refused stream once instead of every two
seconds, and says why in the report.

**`pactl` is the one hard requirement (2026-11).** Feedback #133, a `.deb` on
Ubuntu: the mic worked, share sound did not, and a friend's did. Ubuntu's desktop
image runs PipeWire since 23.04 and `pipewire-pulse` only *suggests*
`pulseaudio-utils`; the 24.04 desktop ISO manifest carries `pipewire-pulse`,
`pipewire-bin` and `libpulse0` but not `pulseaudio-utils`, so a stock install has
the sound server and no `pactl`. 22.04 (PulseAudio) has it. The probe answers
`no-pactl`, the page never offers the sound, and it used to show "this app cannot
send sound", which is false there. Now the `.deb` depends on `pulseaudio-utils`
(`build.deb.fpm` in `electron/package.json`; a hard Depends because the in-app
update runs `dpkg -i`, which skips Recommends and falls back to `apt-get install
-f` on an unmet dependency), the page says "install `pulseaudio-utils`" when the
shell can and the flag is on but the probe fails
(`linuxShellShareAudioSoundServerMissing`), and a share the person said yes to
sound for that comes out silent says so (`voice.notice.shareAudioFallback`).
The AppImage cannot declare a dependency, so the page line is its only help.

**Which streams are pqp's.** Process ids only: the stream's own
`application.process.id`, its client's, and its client's `pipewire.sec.pid` (the
socket peer as the kernel reports it, which a Flatpak cannot choose; inside its
sandbox Spotify calls itself pid 2), plus the shell's own executable name. Any
one in pqp's process list makes the stream pqp's. Names are never used, so an
app called "pqp" or another Electron app is shared like anything else. A stream
with no process id at all is never shared.

**What is never shared, on purpose:** pqp's streams; streams playing to another
device than the default output (an app sent to a headset); the sound server's own
streams (loopbacks, filter chains, `node.link-group`); and the output of an app
that relays other sound (it owns a sink, like EasyEffects, or records a sink's
monitor), because that sound can contain the call. Known limit: two separate
processes that record the speakers and play them back (`parec | pacat`) look
like an ordinary player and would be shared, call included; the person would
hear their own feedback loop first.

**The report.** While a share runs and when it ends, the shell writes
`~/.config/pqp/logs/linux-share-audio.json` (Electron's `app.getPath("logs")`):
the mode (`link` or `move`), the output, and one row per playback stream with
its app name, binary, process ids, Flatpak id, whether it is pqp's, and the
outcome (`linked`, `moved`, `refused` with the sound server's words,
`pqp-kept-out`, `other-output`, `skipped-relay`, ...). Inside the desktop app,
`share-diagnostic.html` shows the same report with a copy button
(`pqpDesktop.linuxShareAudioDiagnostics()`).

**Manual test matrix.** Flag on, share a screen with "share this computer's
audio" ticked, and from a second account listen to the share. "Bad" for every
row: the app is heard locally but not by the viewer, or the viewer hears the
call (a voice from the call coming back with a delay).

| Server | App | Expect (0.2.4) | Report row |
|---|---|---|---|
| PipeWire + pw tools | A browser tab with a video | Heard | `linked` |
| PipeWire + pw tools | Spotify from Flathub (`com.spotify.Client`) | Heard | `linked`, `flatpak: com.spotify.Client`, app `audio-src` |
| PipeWire + pw tools | A Proton game that picks its device by name (DONT_MOVE) | Heard | `linked`, `pinned: true` |
| PipeWire + pw tools | Another Proton/Wine game on the default device | Heard | `linked` |
| PipeWire + pw tools | A native PipeWire player (`pw-play file.wav`, an SDL3 game) | Heard | `linked` |
| PipeWire + pw tools | The call itself, a second pqp stream (soundboard, a film in pqp) | NOT heard | `pqp-kept-out` |
| PipeWire + pw tools | An app sent to a second device in pavucontrol | NOT heard (by design) | `other-output` |
| PipeWire, no pw tools | Same rows | Browser and native players heard; DONT_MOVE games not | `moved` / `refused (Failure: Invalid argument)` |
| PulseAudio | Browser, a Wine game on the default device | Heard | `moved` |
| PulseAudio | A DONT_MOVE game | NOT heard (cannot be moved; nothing else isolates one stream on PulseAudio) | `refused` |
| Any | Ending the share | Every app still on the speakers, `pactl list short modules` shows no `pqp_share`, `pw-link -l` shows nothing into `pqp_share_audio` | report `endedReason` |

Commands to confirm a report from a user (run while the apps play and the
share is live):

```bash
cat ~/.config/pqp/logs/linux-share-audio.json
pactl list sink-inputs | grep -E 'Sink Input|Sink:|application.name|application.process.id|media.name|node.dont-reconnect|portal.app_id'
pw-link -l | grep -B1 -A3 pqp_share_audio
```

Reproduced with a container rig (Debian trixie, PipeWire 1.4.2 / WirePlumber
0.5.8, and PulseAudio 17): a libpulse tone generator with and without
`PA_STREAM_DONT_MOVE`, `pw-play` with and without `node.dont-reconnect`, a
`pw-play` inside `bwrap` with a `/.flatpak-info` (what PipeWire reads to decide a
client is a Flatpak) and an `AUX0,AUX1` map, and pqp's own stream, each on its
own frequency, measured on the capture with a Goertzel filter. Before: only the
plain app reached the capture. After: every stream but pqp's, with pqp's at
-119 dB or lower, through a hand-made link into the bus, a hand-made move into
it, the bus made the default, a relay, a late stream and a device switch. Then
end to end in real Electron 44 on PipeWire 1.0.5 / WirePlumber 0.4.17 (the
September rig): a pinned native stream captured at -24 dB, the call and a second
pqp stream at -136 dB or lower across a new app and a device switch. Making the
bus the default output by hand still lets the call through for about 200 ms
until the watcher puts the default back and moves the call out, the same known
gap as 0.2.3; destroying the session manager's link instead of moving the
stream made that gap last seconds on WirePlumber 0.4, which is why a ROUTED
stream is moved and only an extra link is cut.

### A share next to a game at a very high frame rate (`share_high_motion_guard`)

Field report, 2026-09-30, two people in the UK on the London SFU: sharing a CS2
window (or the whole screen, in the desktop app or in Chrome) from a 360 Hz
monitor with the game uncapped gave the viewer heavy lag and freezes; alt-tabbing
out made the share fine, and capping the game at 60 fps fixed it. The machine did
not look overloaded. We do not answer that by asking anybody to cap their game,
so the pipeline has to cope. The flag is runtime (`docs/FEATURE_FLAGS.md`),
default off, per server, read from `GET /api/share/config`.

**What the code says about where the work is.** Read from Chromium's and
WebRTC's sources, not measured on a 360 Hz PC (that is the test below):

- The capture is **paced by the frame rate we ask for, not by the display's.**
  `DesktopCaptureDevice` schedules its next capture at
  `max(2 x the last capture's duration, 1 / requestedFrameRate)` (the 2x is
  `kDefaultMaximumCpuConsumptionPercentage = 50`). `screenCaptureOptions` asks
  for `frameRate: { ideal: 60, max: 60 }`, so a 360 Hz source is read at most 60
  times a second. Where Chromium uses the Windows Graphics Capture capturer, it
  only signals an event when DWM delivers a frame; the readback (`CopyResource`,
  `Map`, a copy into a CPU frame) runs inside the capture call. The constraint limits that work. It
  is a request, so the guard reads `getSettings().frameRate` back and asks
  again in place when it is over (`enforceCaptureFrameRate`).
- What does not shrink with the constraint is what each capture call costs.
  A readback waits for the GPU, a game at 100 % GPU makes that wait long, and the
  rule above turns a long call into a lower rate by itself (a 25 ms call gives at
  most 20 fps whatever was asked). Encode and colour conversion need the same GPU
  (hardware encode) or the same cores (software encode) as the game.
- **Resolution barely helps the capture.** The readback is the native size and
  the wait for the GPU is fixed; `height.max` only scales afterwards. Measured by
  a separate investigation (real capture, real SFU, a GPU load): 60 fps under
  load was cut to 807 lines twice by WebRTC and reported `cpu`, while 30 fps under
  the same load held full height with no limitation, and 1080 to 540 saved about
  a fifth. So the guard spends ONE resolution rung, then the frame rate, and
  only then more pixels.
- **The encode is software, three times.** LiveKit negotiates H.264 profile
  `42e01f` (constrained baseline), which Chromium on Windows does not
  hardware-encode by default (`kPlatformH264CbpEncoding` is off; this is the
  investigation's finding, not something verified on a Windows box here). So a
  pqp share is OpenH264 on the CPU, and an SFU share is a simulcast of three of
  them (1080p, 720p, 360p) competing with the game for cores. The Media
  Foundation hardware encoder is on upstream, and it is simply not the one
  that gets used for this profile. `pqpShareHealth()` reports the negotiated
  profile, how many encodes are running and whether the encoder is hardware or
  software from the stats (`encoderImplementation`, `powerEfficientEncoder`),
  never from an assumption. The shell passes no switch that disables
  acceleration, and logs the GPU feature status once at startup
  (`[pqp] gpu (win32): video_encode=...`); note that `video_encode=enabled` says
  what the GPU can do, not what this profile gets. Fewer simulcast layers would be
  a real lever (two fewer encodes), but `dynacast` re-enables a layer the moment a
  subscriber asks for it and turning layers off for good means a republish (a new
  sid), so it is a follow-up and not in this change.
- `maintain-framerate` plus `contentHint = "motion"` is the right trade for a
  game, and it means libwebrtc answers CPU overuse by lowering resolution, never
  frame rate. Nothing reacted to a CAPTURE that could not keep up.

**What the flag turns on.**

1. **Capture rate is verified** at the start of the share (`getSettings()`
   against the request, re-applied in place if over).
2. **A silent monitor** reads the share's sender stats every 2 s
   (`share-guard-runtime.ts`), on the SFU and on the mesh (worst sender decides).
   Verdicts (`share-high-motion-guard.ts`): *encoder starved* (`qualityLimitationReason
   = cpu`, or encode time per frame over 90 % of its slot, or frames captured but
   not sent), *capture starved* (few frames, each one large), *network*
   (bandwidth limited, not its business), *healthy* (a still picture with few
   frames is healthy).
3. **A ladder**: 1080p60, one resolution rung (720p, bitrate scaled), then 30 fps,
   and only then 540p. An encoder reporting `cpu` (WebRTC has already cut
   resolution itself) and a starved capture both skip straight to the 30 fps
   step, and a starved capture that was already at 30 does nothing. Down needs
   about 5 s of sustained starvation, then 8 s are not trusted while the encoder
   reconfigures. Up needs 45 s healthy with headroom measured against what the
   same machine showed while it was failing (an asynchronous hardware or
   pipelined encoder legitimately shows a long encode time, so there is no
   absolute number), pixels come back before frames do, each step up that is
   undone within 90 s doubles the wait, and three of those keep the share where
   it is. Steps are `applyConstraints` on the capture (over the snapshot of the
   original constraints: `applyConstraints` replaces the set) plus a frame-rate
   ceiling and a bitrate scale on the senders. In place: no republish, no new
   sid, no picker.
4. **Shell priority boost** (`electron/lib/share-priority.js`, Windows only):
   while a share is live the browser, renderer, GPU, audio, video-capture and
   network-service (where WebRTC's sockets live)
   processes go to `ABOVE_NORMAL` and back to exactly what each had. It never
   goes higher, never lowers a process that is already above, and is undone when
   the page reloads, its renderer dies, or the app quits. It does **not** change
   GPU scheduling priority (Windows has a per-process GPU class, Node cannot set
   it; that needs a native call, probably elevation, and is the lever that
   works in OBS and Sunshine). **This boost is CPU only and does not solve GPU
   starvation.** It helps the capture thread, the WebRTC encodes and the packet
   path win cores against the game; it does nothing for the GPU readback wait.
5. **No user-facing copy.** Nothing tells the presenter anything, and nothing
   asks them to touch a game setting.

**Never for a watch party.** The guard is off for `intent.watchParty`, for a
stream the watch party opened, and it gives the share back and stops when a party
starts transcoding from it (`blocked`). The party's ingest has its own pin
(`screenPlanPinned`, `screen-resolution-recovery.ts`).

**Reading a machine: `pqpShareHealth()`** in the console (works with the flag
off, reads two stats samples a second apart): codec, encoder and whether it is
hardware, fps sent / captured / asked, encode ms per frame, limitation reason,
size, bitrate, the capture-rate check, the guard's level, and the shell's GPU
status and priority boost. `pqpShareHealth.force(n)` holds the guard on step `n`
(0 is full quality) to A/B a step by hand. Capture fps far under asked fps with
limited by `none` is a capture that is behind; `cpu`, or encode time near its
slot, is the encoder; a software encoder is what this H.264 profile gets on Windows today, so a
share is three OpenH264 encodes on the CPU and the health line says so.

**Test on a 360 Hz PC**, in `docs/plans/` terms: turn the flag on for one server
from the dashboard (controles, interruptores, `share_high_motion_guard`), open the
desktop app, share the game window with CS2 uncapped, run `pqpShareHealth()`
during the stutter and read it with the paragraph above; then
`pqpShareHealth.force(1)`, `force(2)`, `force(3)` and watch the viewer at each.

### Sharing a game: Fullscreen vs Fullscreen Windowed (`share_game_capture_hint`)

Field report, 2026-10: sharing Counter-Strike 2 from the Windows app works with
the game in **Fullscreen Windowed** and not in plain **Fullscreen**. The
symptom is not pinned yet (black, frozen, or a share that ends). Below,
VERIFIED means read in the cited source (Chromium 152, which Electron 44
ships); UNVERIFIED means inference or a user report. Nothing here was run on
Windows.

**How Chromium captures on Windows (Electron 44 = Chromium 152.0.7977.130,
[electron DEPS](https://github.com/electron/electron/blob/44-x-y/DEPS)).**

- A **screen** source is Windows Graphics Capture (WGC) from **Windows 11 24H2
  (build 26100)** on, and DXGI desktop duplication with GDI behind it before
  that. VERIFIED: `IsWgcEnabledForScreenCapture()` is
  `base::win::GetVersion() >= base::win::Version::WIN11_24H2`, then
  `set_allow_wgc_screen_capturer(true)`
  ([desktop_capture_device.cc](https://chromium.googlesource.com/chromium/src/+/refs/tags/152.0.7977.130/content/browser/media/capture/desktop_capture_device.cc));
  `kDirectXCapturer` is enabled by default, "DirectX as main capture API and
  GDI as fallback"
  ([desktop_capture.cc](https://chromium.googlesource.com/chromium/src/+/refs/tags/152.0.7977.130/content/public/browser/desktop_capture.cc)).
- A **window** source is WGC on every Windows: `set_allow_wgc_window_capturer(true)`
  unconditionally (same file). VERIFIED.
- **No switch changes this.** The old `AllowWgcScreenCapturer` /
  `AllowWgcWindowCapturer` features are gone from Chromium 152; only
  `WebRtcWgcRequireBorder` and `WebRtcAllowWgcUsingTexture` remain, both off
  ([webrtc_features.cc](https://chromium.googlesource.com/chromium/src/+/refs/tags/152.0.7977.130/media/webrtc/webrtc_features.cc)).
  VERIFIED. Turning `DirectXCapturer` off only forces GDI, which is worse.
  Electron offers no Windows capture-method option (`useSystemPicker` is
  macOS only). VERIFIED in
  [session.md](https://github.com/electron/electron/blob/44-x-y/docs/api/session.md).
- A still picture produces **no frames**: the capturer runs in "zero hertz"
  mode and does not deliver a frame whose content did not change
  (`zero_hertz_is_active`, same file). VERIFIED. So "no frames" alone is never
  proof of a dead share.
- Only a **permanent** capturer error ends the track; a temporary one keeps the
  track live with no new frames ("Continue capturing frames in the temporary
  error case", same file). VERIFIED. WebRTC's WGC capturer reports permanent
  when no frame ever arrived (research pass,
  [wgc_capturer_win.cc](https://webrtc.googlesource.com/src/+/6f37672d358475cd17544121a12494da454d85fb/modules/desktop_capture/win/wgc_capturer_win.cc)).
  VERIFIED by the research pass, not re-read here.

**What a game in exclusive fullscreen does to that.**

- Microsoft: DXGI duplication's `AcquireNextFrame` returns
  `DXGI_ERROR_ACCESS_LOST` on a mode change or a "switch from DWM on, DWM off,
  or other full-screen application"
  ([Learn](https://learn.microsoft.com/en-us/windows/win32/api/dxgi1_2/nf-dxgi1_2-idxgioutputduplication-acquirenextframe)).
  VERIFIED. WebRTC treats that as temporary and fills the frame from GDI
  (research pass, `fallback_desktop_capturer_wrapper.cc`). That a GDI copy of
  an exclusive-fullscreen Direct3D surface is black is folklore with no
  Microsoft source: UNVERIFIED.
- Discord: WGC "does not work for full screen exclusive (FSE) games"; they
  detect FSE with `SHQueryUserNotificationState`, fall back to their injected
  hook (which we will never do), and recommend "Borderless". They add that a
  game in "Full Screen" may be misclassified as FSE
  ([Discord support, updated 2026-10-03](https://support.discord.com/hc/en-us/articles/9410427556375)).
  VERIFIED (read through the help-center API). This is the closest primary
  source on WGC and FSE; Microsoft's own WGC docs say nothing about it.
- Fullscreen Optimizations (FSO) run "full screen exclusive games ... in a
  highly optimized borderless windowed format", and the compatibility checkbox
  **"Disable fullscreen optimizations" restores true exclusive fullscreen**
  ([DirectX blog](https://devblogs.microsoft.com/directx/demystifying-full-screen-optimizations/)).
  VERIFIED. So that checkbox makes capture worse, never better. Windows 11's
  "Optimizations for windowed games" only covers windowed and borderless
  DX10/11 games
  ([support](https://support.microsoft.com/en-us/windows/hardware/display-graphics/optimizations-for-windowed-games-in-windows-11)).
  VERIFIED.
- What CS2's "Fullscreen" is on a current Windows build (true exclusive, or
  FSO-promoted flip), on D3D11 and on Vulkan: **no Valve source found.**
  UNVERIFIED. "Fullscreen Windowed" is a borderless window, which every
  capturer sees (a user report says `fullscreen 0` + `nowindowborder 1`).
  `SHQueryUserNotificationState` names Direct3D; whether a Vulkan game in
  exclusive mode reports it is UNVERIFIED.
- Electron issue [#21063](https://github.com/electron/electron/issues/21063)
  is the same symptom ("black screen with mouse on Fullscreen games ...
  windowed mode instantly fixes the issue"), closed without a root cause.
- Others: OBS offers DXGI or WGC for display capture and BitBlt or WGC for
  window capture, and "capture any fullscreen application" is its Game Capture,
  a hook. NVIDIA's NvFBC is deprecated on Windows 10 and later. Parsec and
  Steam Remote Play were not checked.

**So: why "Fullscreen Windowed" works and "Fullscreen" may not.** A borderless
window is composed by DWM like any window, and every Windows capture path reads
what DWM composes. Exclusive fullscreen hands the output to the game. Below
24H2 a screen share hits DXGI's documented `ACCESS_LOST` and limps on GDI (black
or stale, track still live); from 24H2, and for any window share, it is WGC,
which Discord says does not work for FSE (frozen, or a track that ends).
**Sharing the game's window instead of the screen does not help**: a window is
WGC everywhere. **There is no safe code-side fix** in Electron 44: no flag
selects a capturer that sees an exclusive-fullscreen game, and the only thing
that does (a hook into the game) is off the table under VAC. So the flag is not
a capture mode, and nothing about the capture changes.

**What the flag does instead (detect and tell).** Off by default, per server,
`GET /api/share/config` (`docs/FEATURE_FLAGS.md`).

1. The Windows app's share is sampled for its first minute
   (`client/src/lib/share-picture-watch.ts`): a clone of the track through
   `MediaStreamTrackProcessor`, every frame closed at once, one frame every 2 s
   drawn into a 32x18 canvas. Again for a minute after an unmute. Nothing kept,
   nothing sent.
2. `share-picture-check.ts` calls it **black** (mean luma <= 4 and the 98th
   percentile <= 12, unmoving, for 8 s) or **quiet** (no frame for 8 s).
   Thresholds are pinned with synthetic frames: a dark film scene, a near-black
   scene with one light, a fade shorter than the window, a still slide, a game
   in motion, a black capture with the pointer on it, a frozen game.
3. **Nothing is shown on pixels alone.** A still slide is quiet too (zero
   hertz), and so is a healthy capture of a STILL game in fullscreen (a paused
   frame, a static menu). So quiet first needs a failed **refresh probe**: a
   new sink on the track makes Chromium ask the source for a frame
   (`MediaStreamVideoTrack::AddSink` calls `RequestRefreshFrame`, VERIFIED in
   [media_stream_video_track.cc](https://chromium.googlesource.com/chromium/src/+/refs/tags/152.0.7977.130/third_party/blink/renderer/modules/mediastream/media_stream_video_track.cc)),
   and a refresh frame is delivered even when nothing changed (the
   zero-hertz rule skips only non-refresh frames, same
   `desktop_capture_device.cc`). A frame within 3 s is a live capture and
   nothing is said. Every check is tied to the window it was raised in: a
   mute, an unmute, a re-arm, the minute running out or the reader ending
   discards an answer still on its way. The page then asks the shell (`fullscreenAppState()`,
   `electron/lib/fullscreen-state.js`) whether Windows reports
   `QUNS_RUNNING_D3D_FULL_SCREEN`
   ([Learn](https://learn.microsoft.com/en-us/windows/win32/api/shellapi/ne-shellapi-query_user_notification_state)),
   at most every 6 s. Only a yes raises the card: black, frozen ("stalled"),
   or, for a capture whose track ends by itself in its first minute, "ended".
   The shell asks through one PowerShell `Add-Type` P/Invoke and never touches
   a game process; any failure is "cannot tell", and that never shows anything.
4. The card (`ShareGameCaptureNotice`, in the call bar like the mic fallback
   card) says what viewers get, that the game is in exclusive fullscreen, and
   the fix: CS2, Settings, Video, Display Mode, Fullscreen Windowed; other
   games, borderless or windowed fullscreen. "Entendi" closes it; "Não mostrar
   de novo" silences it for good (the hint store), and a silenced presenter is
   not even sampled.
5. `pqpShareHealth()` gains the surface (`monitor` / `window`), a `picture`
   line (what the watch suspects, and the shell's answer), and a `capturer`
   line (WGC or DXGI+GDI for a screen on this Windows build).

Known gaps, said plainly: a capture that keeps delivering a STALE picture of
the desktop behind the game cannot be told from a still slide and is not
reported. The same goes for a WGC session that answers a refresh by handing
back its last frame (the research pass read that WebRTC's WGC session re-emits
the previous frame when its pool is empty): the refresh probe then says
"alive" and a frozen share is not reported, which is the price of never
calling a paused game dead. Black and a capture that ends are not affected. A Vulkan game in exclusive mode may not be reported by Windows as
Direct3D. Discord's misclassification note means a "Fullscreen" game that
captures fine may still report yes, which is why pixels are required too.

**Test matrix for Rafael's PC** (`share-diagnostic.html` in Chrome, then the
desktop app with `pqpShareHealth()`; flag on for one server from the dashboard,
controles, interruptores, `share_game_capture_hint`). First note the Windows
build (`winver`): 26100 or later means a screen share is WGC.

| CS2 mode | Source | Flag | Expected if the analysis is right | What it means otherwise |
|---|---|---|---|---|
| Fullscreen Windowed | screen | off | picture `moving`, share fine | baseline broken: not this problem |
| Fullscreen Windowed | window | off | `moving`, fine | same |
| Fullscreen | screen | off | `black` (build < 26100) or `no frames` / ended (26100+) | `moving` means CS2's Fullscreen is FSO-promoted here and the report is something else (look at `captured` fps and the high-motion section) |
| Fullscreen | window | off | `no frames` or the capture ends | `moving`: window capture survives, tell us, the card's advice would then change |
| Fullscreen | screen | on | as above, plus the card within about 10 s; `pqpShareHealth()` says `exclusive fullscreen yes` | no card with `exclusive fullscreen no`: Windows does not report CS2 as D3D exclusive (try `-vulkan` off / on) |
| Fullscreen | window | on | card (stalled or ended) | same |
| Fullscreen Windowed | screen | on | no card ever, `exclusive fullscreen` not asked or `no` | a card here is a false positive: send the `pqpShareHealth()` output |
| a still slide or paused video | screen | on | no card | same |

Also worth one run each: the game's compatibility tab with "Disable fullscreen
optimizations" ticked (expected worse), and alt-tab in Fullscreen (Discord's
test: a game that minimizes on alt-tab is in exclusive fullscreen).

### Running as administrator breaks every share (Windows)

Windows Graphics Capture refuses an elevated process
([electron/electron#49684](https://github.com/electron/electron/issues/49684)),
so a pqp started with "Executar como administrador" (or the Compatibility
checkbox on the shortcut) fails every screen and window share with
`NotReadableError`, with and without sound. People tick that box exactly when
something else broke, so the generic "could not capture this screen" never
led back to it (a user on 0.2.13 and 0.2.14, two machines; unticking fixed it
at once).

The shell answers `elevationState()` (`capabilities.elevationState`, Windows
only): `whoami /groups` looked at for the High Mandatory Level label
`S-1-16-12288` (`electron/lib/elevation.js`). The SID does not translate, no
service has to be running (unlike `net session`) and there is no native module.
Run hidden, bounded to 5 s, cached for the process. An error, a timeout or no
label at all is `null` and never read as elevated. The page asks only after a
`NotReadableError` (`client/src/lib/desktop-elevation.ts`) and then says to
reopen pqp normally (`voice.error.shareElevated`), with no silent retry and no
"share without sound". A shell without the capability keeps the generic
message, and so does a new shell under an old page.

---

## 1b. Minimised or hidden: the shell tells the page

Background throttling is off, so `document.visibilityState` stays "visible"
when the window is minimised or hidden to the tray. `lib/window-hidden.js` reads
the window and tells the page, which stops receiving remote video
(`client/src/lib/shell-window-hidden.ts`, flag `desktop_hidden_video_pause`).
Only minimised and hidden count: covered, unfocused, another Space and a locked
screen keep their video. Under Wayland only hide to tray counts.

Check by hand on each OS, in a call where somebody shares a screen, flag on.
In each step wait 15 s, come back, and the picture must move within a second or
two:

1. Minimise, restore from the taskbar or dock.
2. Close to tray, open from the tray icon; again by starting the app a second time.
3. macOS: Cmd+H and back. Windows: Win+D twice. Linux: another workspace and back.
4. Cover the window, and leave it unfocused on a second monitor: it must never stop.
5. Pop the share into Picture-in-Picture, minimise: the little window keeps playing.
6. Lock the screen and unlock.
7. Reload (Ctrl/Cmd+R) while hidden through the tray, then open it.

## 2. Build locally

```bash
# From the repo root: the client build is copied in as extraResources.
pnpm --filter @pqp/client build

cd electron
pnpm run pack        # unpacked .app only — fastest smoke test
pnpm run dist:mac    # dmg + zip, arm64 + x64
pnpm run dist:win    # nsis + portable  (run on Windows)
pnpm run dist:linux  # AppImage + deb   (run on Linux)
```

Artifacts land in `electron/release/` (gitignored).

Note: `pnpm pack` is pnpm's own tarball command. Use **`pnpm run pack`**.

All four scripts set `CSC_IDENTITY_AUTO_DISCOVERY=false`, so a local build is
always unsigned even though a Developer ID certificate is in the keychain.
Signing happens in CI, from secrets — see §3. To smoke-test the hosted-load
path without waiting on a deploy:

```bash
PQP_APP_URL=https://pqp-3yr.pages.dev pnpm run dev
```

### Icons

`electron/build/icon.svg` (full bleed) and `icon-mac.svg` (inset for the macOS
Big Sur grid) are the sources. The mark is the same speech-bubble-with-three-dots
as the web icons, at the same geometry — `scripts/generate-icons.py` draws the
web set, `electron/scripts/generate-icons.js` draws the desktop set.

```bash
node electron/scripts/generate-icons.js   # macOS only: needs sips + iconutil
```

That writes `build/icon.icns`, `build/icon.ico`, `build/icon.png`, which are
**committed**. Regenerate and commit only when the mark changes.

---

## 3. What the owner has to do in the Apple Developer account

Most of this is already done. Run this first:

```bash
security find-identity -v -p codesigning
```

Expected, and already present on this machine:

```
Developer ID Application: Rafael Cammarano Guglielmi (WXBFUF9WMA)
```

- **Team ID is `WXBFUF9WMA`** — the parenthesised suffix.
- The certificate already exists. **Do not create a new one.** Developer ID
  certificates are limited per account and revoking the wrong one breaks
  every build already shipped under it.
- The listing also shows an **"Apple Distribution"** identity. That one is for
  the Mac App Store / TestFlight and **will not work** for a `.dmg` people
  download from a website. Exporting it instead of the Developer ID one is the
  most common way this goes wrong. Direct distribution = **Developer ID
  Application**, always.
- **You do not need to add an app to App Store Connect.** Developer ID
  distribution has no App Store record, no app ID to register, no review.
  Notarization is a scan, not a review.

### 3.1 Export the certificate as a .p12

1. Open **Keychain Access** → **login** keychain → **My Certificates**.
2. Find **Developer ID Application: Rafael Cammarano Guglielmi (WXBFUF9WMA)**.
3. Expand the disclosure triangle. It must show a **private key** underneath —
   if it does not, the certificate cannot sign and has to be re-issued on the
   machine that holds the key.
4. Right-click the certificate row (not the key) → **Export "Developer ID
   Application: …"** → format **Personal Information Exchange (.p12)**.
5. Set a password. This is the value of `CSC_KEY_PASSWORD`. Use a generated
   password; it protects the signing key in CI.
6. Save as `developer-id.p12`.

Then base64 it for GitHub (secrets are text):

```bash
base64 -i developer-id.p12 | pbcopy   # now in the clipboard, paste as CSC_LINK
```

Delete the `.p12` from disk afterwards. It is a signing key.

### 3.2 Notarization credentials — pick one

Notarization uploads the signed app to Apple, which scans it and issues a
ticket. Without it, Gatekeeper quarantines the download and the app reads as
broken (macOS says "damaged", not "unsigned"). Tooling is `xcrun notarytool`
(the `altool` path is deprecated and being turned off); electron-builder 26 uses
notarytool via `@electron/notarize`.

**Option A — App Store Connect API key (recommended for CI).**
Does not break when the Apple ID password changes, is scoped, and can be
revoked on its own.

1. <https://appstoreconnect.apple.com/access/integrations/api>
2. **Keys** tab → **+** → name it `pqp-ci`, access role **Developer**.
3. **Download the `.p8`.** It is downloadable exactly once.
4. From the same page, copy:
   - **Issuer ID** (a UUID, above the key table) → `APPLE_API_ISSUER`
   - **Key ID** (the key's row) → `APPLE_API_KEY_ID`
5. Base64 the key file: `base64 -i AuthKey_XXXX.p8 | pbcopy` → `APPLE_API_KEY_P8`

**Option B — Apple ID + app-specific password.**
Simpler, but the password is invalidated whenever the Apple ID password
changes, and the failure is a CI break weeks later with no obvious cause.

1. <https://account.apple.com> → **Sign-In and Security** → **App-Specific
   Passwords** → **+**, name it `pqp-notarize`.
2. Copy the `xxxx-xxxx-xxxx-xxxx` value — shown once.
3. Secrets: `APPLE_ID` (the Apple ID email), `APPLE_APP_SPECIFIC_PASSWORD`,
   `APPLE_TEAM_ID` = `WXBFUF9WMA`.

The workflow prefers Option A and falls back to Option B.

### 3.3 Load the secrets into GitHub

`Settings → Secrets and variables → Actions → New repository secret` on
`rafaelcg/pqp`:

| Secret | Value | Required for |
|---|---|---|
| `CSC_LINK` | base64 of `developer-id.p12` | signing |
| `CSC_KEY_PASSWORD` | the .p12 export password | signing |
| `APPLE_API_KEY_P8` | base64 of `AuthKey_XXXX.p8` | notarization (A) |
| `APPLE_API_KEY_ID` | key ID | notarization (A) |
| `APPLE_API_ISSUER` | issuer UUID | notarization (A) |
| `APPLE_ID` | Apple ID email | notarization (B) |
| `APPLE_APP_SPECIFIC_PASSWORD` | `xxxx-xxxx-xxxx-xxxx` | notarization (B) |
| `APPLE_TEAM_ID` | `WXBFUF9WMA` | notarization (B) |

Every one of these is optional to the workflow. With none of them the mac job
still succeeds and produces an unsigned build — a fork must not fail CI. It
emits `::warning::` lines saying exactly what was skipped, so an unsigned
release is visible in the run summary rather than silent.

### 3.4 What gets notarized, and why the dmg needed its own step

electron-builder's `mac.notarize` notarizes and staples **the `.app` and
nothing else**. It does that inside `signApp`, before the dmg and zip targets
run; the dmg target then wraps the already-stapled bundle and stops. It never
submits the disk image to Apple. (`dmg-builder` has exactly one signing
function, `signDmg`, gated on `dmg.sign` which defaults to `false`, and
`app-builder-lib` contains no call to `stapler` at all.)

That produced run 31183972324: a perfect `.app` inside a `.dmg` that Gatekeeper
rejects with `source=no usable signature` — and the dmg is the file people
download. Apple's rule is to notarize the artifact you distribute.

So there are now three pieces, and all three must hold:

| Artifact | Signed | Ticket | By what |
|---|---|---|---|
| `pqp.app` | yes | stapled | electron-builder (`mac.notarize`) |
| `pqp-<v>-<arch>.dmg` | yes (`dmg.sign: true`) | stapled | [`electron/scripts/notarize-dmg.js`](../electron/scripts/notarize-dmg.js) |
| `pqp-<v>-<arch>.zip` | n/a | **none, correctly** | — |

**The zip does not need a ticket and cannot have one.** `stapler` has nowhere
to write a ticket into a zip archive. It does not need to:

- Squirrel.Mac — what `electron-updater` drives on macOS — validates the
  downloaded bundle's **code signature** against the running app's designated
  requirement. That is a signature check, not a notarization check, and the
  Developer ID signature on the app satisfies it.
- `electron-updater` fetches the zip over Node's HTTP stack, so the staged file
  never gets a `com.apple.quarantine` xattr and Gatekeeper never runs a
  first-launch assessment on it.
- If a human downloads the zip from the release page, the browser *does* set
  quarantine — and the `.app` inside was stapled by electron-builder, so that
  path validates offline too.

The dmg step costs one extra Apple round trip (~90s). The arm64 and x64 dmgs
are submitted concurrently, so it is one round trip of wall clock, not two.
Ordering is load-bearing: **sign → notarize → staple**. `dmg.sign` runs when
the dmg target builds; the hook runs after every artifact exists. Signing a dmg
*after* stapling would strip the ticket.

`dmg.writeUpdateInfo` is `false` for the same reason: stapling rewrites the
dmg, so any sha512 electron-builder computed for it before the hook ran would
be stale in `latest-mac.yml`. Nothing reads it — `electron-updater`'s
`MacUpdater` selects the `.zip` and explicitly ignores `dmg`/`pkg` entries —
but a wrong hash in a published feed is worse than an absent one.

Notarization credentials: on the App Store Connect API key path (`--key`
`--key-id` `--issuer`) **notarytool needs no team id** — it resolves the team
from the issuer that owns the key, and this account has exactly one team
(`WXBFUF9WMA`), so there is nothing to disambiguate. `--team-id` is only
*required* on the Apple ID path, which is why `APPLE_TEAM_ID` is read there and
only there, and why nothing hardcodes the team id.

### 3.5 Verify a signed build

CI does this itself, in the **"Verify macOS signing and notarization"** step —
it fails the job when Gatekeeper rejects an artifact, because a green
`electron-builder` is not evidence. Run the same commands by hand on the
downloaded artifact:

```bash
gh run download <RUN_ID> -R rafaelcg/pqp -n pqp-electron-mac
```

**The dmg — this is what users download, so check it first.**

```bash
spctl -a -vvv -t install pqp-0.0.1-arm64.dmg
```

Must print:

```
pqp-0.0.1-arm64.dmg: accepted
source=Notarized Developer ID
origin=Developer ID Application: Rafael Cammarano Guglielmi (WXBFUF9WMA)
```

`rejected` with `source=no usable signature` is the exact failure this section
exists for: the app inside is fine and the disk image is not.

```bash
xcrun stapler validate pqp-0.0.1-arm64.dmg
```

Must print `The validate action worked!`. `does not have a ticket stapled to
it` means Gatekeeper has to phone Apple on first launch and an offline machine
sees "damaged".

**Then the app inside it.** Mount the dmg (or unzip the `.zip`) and:

```bash
# 1. Signed, by whom, with which entitlements
codesign -dv --verbose=4 /Volumes/pqp*/pqp.app
```

Look for:
- `Authority=Developer ID Application: Rafael Cammarano Guglielmi (WXBFUF9WMA)`
- `Authority=Developer ID Certification Authority` → `Authority=Apple Root CA`
- `TeamIdentifier=WXBFUF9WMA`
- `flags=0x10000(runtime)` — the hardened runtime. Missing = notarization
  would have been rejected.

```bash
# 2. Gatekeeper's own verdict
spctl -a -vvv -t exec /Volumes/pqp*/pqp.app
```

Must print `accepted` and `source=Notarized Developer ID`. If it says
`source=Developer ID` without "Notarized", the app is signed but not notarized:
it will still be quarantined on a machine that has not seen it before.

```bash
# 3. Is the notarization ticket stapled into the bundle (works offline)
xcrun stapler validate /Volumes/pqp*/pqp.app

# 4. Deep verification of every nested binary and framework
codesign --verify --deep --strict --verbose=2 /Volumes/pqp*/pqp.app
```

> Checking only the `.app` is how a broken release ships. The `.app` passed all
> four of these in run 31183972324 while the dmg around it was unsigned and
> unstapled. **Never sign off on a macOS build without the two dmg commands.**

Test on a machine that has **never** seen the app, or simulate the quarantine
bit the browser sets:

```bash
xattr -w com.apple.quarantine "0081;00000000;Safari;" /Applications/pqp.app
open /Applications/pqp.app
```

If it opens with no dialog, the signing chain is right.

To read notarization history when something fails:

```bash
xcrun notarytool history --key AuthKey_XXXX.p8 --key-id "$KEY_ID" --issuer "$ISSUER"
xcrun notarytool log <submission-id> --key … --key-id … --issuer …
```

The log names the exact binary that failed, which is nearly always a missing
entitlement or an unsigned nested helper.

### 3.6 Entitlements

`electron/build/entitlements.mac.plist`, applied to the app and inherited by
the helpers. Notarization requires the hardened runtime, and the hardened
runtime breaks Electron without the first three:

| Entitlement | Why |
|---|---|
| `cs.allow-jit` | V8 |
| `cs.allow-unsigned-executable-memory` | V8 writes pages it then executes |
| `cs.allow-dyld-environment-variables` | Electron's launch environment |
| `cs.disable-library-validation` | Electron's frameworks are signed by Electron, not by us |
| `device.audio-input` | **voice** — see below |
| `device.camera` | video in voice channels |
| `network.client` / `network.server` | API, WS, WebRTC; loopback static server; desktop sign-in callback |
| `files.user-selected.read-write` | attachment pickers |

**Open question, deliberately not changed yet (2026-10-26 audit).**
`allow-dyld-environment-variables` and `disable-library-validation` together let
another local process start pqp with `DYLD_INSERT_LIBRARIES` or load an unsigned
dylib into it, and inherit the app's microphone, camera, Accessibility and Input
Monitoring grants. Removing them is the right direction and cannot be judged
without a signed, notarized build on a real Mac, which is why it is a follow-up
and not part of the Electron 44.9 PR. What that test has to cover:

- Remove `allow-dyld-environment-variables` first. Nothing in the shell sets a
  `DYLD_*` variable; Electron needs it only for debugging. Check the signed app
  launches, notarizes and joins a call.
- Then `disable-library-validation`. With it off, every Mach-O the app loads must
  carry OUR Team ID. electron-builder re-signs Electron's frameworks and helpers
  with our identity, so those should pass. The one to watch is
  `uiohook-napi`'s prebuilt `.node` files (the global push-to-talk hook, in
  `app.asar.unpacked/node_modules/uiohook-napi/prebuilds/darwin-*`): they come
  from npm, so confirm `codesign -dv` on the packaged `.node` shows our Team ID
  and that `pqp:ptt-bind-native` still installs the hook after granting
  Accessibility and Input Monitoring. Every platform's prebuild is packed
  into the app (win32 and linux ones included), but only `darwin-arm64` and
  `darwin-x64` ever load on macOS, and `win-share-audio` is Windows only.
- Test the arm64 and the x64 build, the dmg-installed app and the app after an
  electron-updater (Squirrel.Mac) update.

### 3.6b Electron fuses

`electronFuses` in `electron/package.json` flips, at pack time and before
signing: `RunAsNode`, `EnableNodeOptionsEnvironmentVariable` and
`EnableNodeCliInspectArguments` off (no `ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS` or
`--inspect` against the installed binary; the shell has no use for any of them,
the Windows share-audio helper is a `utilityProcess`, which does not need
`RunAsNode`). `resetAdHocDarwinSignature`
is on because an unsigned arm64 pack is otherwise killed at launch by the broken
ad-hoc signature a fuse flip leaves behind; a signed build is signed after the
flip, so it changes nothing there.

`GrantFileProtocolExtraPrivileges` stays ON, and is written out as `true` so
nobody flips it by reading the list above as "the rest". 0.2.8 turned it off on
the reasoning that the only `file://` page is the share picker and it uses no
`fetch`. The picker lives inside `app.asar`, though, and reading a `file://`
URL out of an asar archive is one of the privileges that fuse grants. With it
off the picker window fails with `ERR_FILE_NOT_FOUND`, `showSourcePicker`
resolves null, the display-media handler calls `callback(null)`, and Electron
turns that into `AbortError: Invalid capture constraints` before any picker is
on screen: no share started on any packaged 0.2.8 (27 Oct 2026). Unpackaged
runs and the smoke specs load the picker from a real folder, where the fuse
changes nothing, so only a packaged build shows it. `lib/fuses.test.mjs` pins
it. Turning the fuse off again means serving the picker from a custom protocol
first (`protocol.handle` reading through the asar-aware `fs`), then proving it
on a packaged build of every OS.

Note also that `callback(null)` from the handler is NOT a `NotAllowedError` in
Electron 44: it is `AbortError: Invalid capture constraints`, the same string a
Cancel in the picker produces. That string from the desktop app means "the
shell answered no", never a bad constraint from the page.

**Why it kept coming back (16 Nov 2026).** The string is Chromium's name for
`INVALID_DISPLAY_CAPTURE_CONSTRAINTS`, and Electron 44.9.1 answers every
`callback(null)`, `undefined` or `{}` from the handler with it
(`DisplayMediaDeviceChosen` in `electron_browser_context.cc`; reproduced on
44.9.1). The 13 Sep fix (no tab steer) and the 27 Oct fix (the fuse) each
removed one cause, but `startScreenShare` printed `err.message` for any error
name it did not know, so the next refusal, a picker already open, a window
that closed before it was handed over, or a plain Cancel, showed the same
English sentence to a Windows 11 desktop user again. Now:

- The handler records which refusal it was (`lib/share-refusal.js`:
  `cancelled`, `busy`, `picker-failed`, `no-sources`, `permission`,
  `source-gone`, `origin`, `error`), every `return null` in
  `chooseDisplaySource` names one (`lib/share-refusal.test.mjs` counts them),
  and the page reads it once through `shareRefusalReason()`
  (`capabilities.shareRefusalReason`). Needs a desktop release.
- The page (`client/src/lib/share-shell-refusal.ts`) never shows Chromium's
  sentence. A Cancel is no error; the other reasons get their own pt-BR line;
  a shell too old to say why (0.2.9 and before) gets "the picker closed
  without a screen chosen, try again". Works on every shell with a web deploy.
- Every refusal is logged (`[share] the desktop shell refused the capture`)
  and sent to Faro as `share_shell_refused` with the reason, the shell
  version, the platform and the request's size, frame rate and audio, so the
  next report says which one it was.
- No retry with smaller constraints: the page only asks `ideal`/`max`, which
  cannot produce this code, and a retry after a Cancel is a second picker.

Not flipped, with the reason: `EnableEmbeddedAsarIntegrityValidation` and
`OnlyLoadAppFromAsar` (the pair is what makes tampering with `app.asar` detectable,
but it is macOS and Windows only, has to be proven on a signed Windows build and on
the auto-update path, and a failure is "does not start" for every user of that OS;
do it as its own release), `EnableCookieEncryption` (one-way: cookies written after
it cannot be read by a build without it, so a rollback would sign everybody out).
Read the state of a build with
`node node_modules/@electron/fuses/dist/bin.js read --app <path to pqp.app>`.
A packaged binary can no longer be driven by Playwright's `_electron.launch`
(that needs `--inspect`); the smoke specs launch the unpackaged Electron and are
unaffected.

### 3.7 Microphone

Three things must all be true or the mic fails, and two of them fail *silently*:

1. `NSMicrophoneUsageDescription` in the Info.plist — set via
   `mac.extendInfo` in `electron/package.json`. Without it macOS denies without
   prompting.
2. `com.apple.security.device.audio-input` in the entitlements — without it the
   hardened runtime denies, again without a prompt.
3. The TCC prompt itself. `main.js` calls
   `systemPreferences.askForMediaAccess("microphone")` on the first `media`
   permission request when the status is `not-determined`, rather than relying
   on Chromium to raise it.

All three are wired. The failure this prevents is "nobody can hear me" with no
error in any console.

To retest the first-run prompt after granting it once:

```bash
tccutil reset Microphone gg.pqp.app
```

### 3.8 The keychain unlock failure, and why it looked like a rotated secret

For two days in September 2026 the macOS job failed on every run while Windows
and Linux stayed green:

```
electron-builder --mac -c.mac.notarize=true --publish never
  ⨯ Exit code: 1. Command failed: /usr/bin/security set-key-partition-list -S apple-tool:,apple: -s -k *** <temp>.keychain
security: SecKeychainUnlock: The user name or passphrase you entered is not correct.
```

It was read at the time as a stale `CSC_KEY_PASSWORD`, and the response was to
path-filter the workflow so it ran less often. Both halves were wrong.

**The cause.** `createKeychain` in `app-builder-lib` 25.1.8 makes a throwaway
keychain with a random password, unlocks it with that password, imports the
`.p12` with `security import -P <p12 password>`, and then runs:

```
security set-key-partition-list -S apple-tool:,apple: -s -k <p12 password> <keychain>
```

`-k` there is the **keychain's own** unlock password, not the password of the
item that was just imported. It has been the wrong argument since the line was
written. The `***` in the CI log is GitHub masking `CSC_KEY_PASSWORD`, which is
the tell: the secret is correct, it is simply being offered to the wrong door.

**Why it was invisible for years.** `set-key-partition-list` only spends the
`-k` password when the keychain is locked. While the keychain is still unlocked
from the `unlock-keychain` two lines earlier, the wrong password is never
checked and the command succeeds. Reproduce both halves on any Mac:

```bash
security create-keychain -p correctpw /tmp/kctest.keychain
security unlock-keychain -p correctpw /tmp/kctest.keychain
security set-keychain-settings /tmp/kctest.keychain

# unlocked: the wrong password is never looked at
security set-key-partition-list -S apple-tool:,apple: -s -k WRONGPW /tmp/kctest.keychain

# locked: the exact CI failure
security lock-keychain /tmp/kctest.keychain
security set-key-partition-list -S apple-tool:,apple: -s -k WRONGPW /tmp/kctest.keychain
# security: SecKeychainUnlock: The user name or passphrase you entered is not correct.

security delete-keychain /tmp/kctest.keychain
```

**What changed.** Nothing in this repo and nothing in the Apple account. The
`macos-26-arm64` runner image rolled from Darwin 25.5.0 to 25.6.0, and on 25.6.0
the keychain is locked by the time that command runs. GitHub rolls an image
across the fleet gradually, so for about a day runs landed on either version and
the failure looked like a coin flip. Every green macOS build in that window
reported `os=25.5.0` and every red one `os=25.6.0`, seven for seven. The
`electron-builder` banner line prints that version, so it is the first thing to
read when this job disagrees with itself between two runs.

**The fix.** `electron-builder` **26.16.1**, published 2026-09-07, passes the
keychain password, with a comment naming the mistake. `electron/package.json` is
on `^26.16.1`. Upstream's own trail, which took three releases to land:

| | |
|---|---|
| [#10066](https://github.com/electron-userland/electron-builder/issues/10066) | 2026-08-07, the bug reported against a macOS beta |
| [#10101](https://github.com/electron-userland/electron-builder/pull/10101) | 2026-08-27, fixed on `master` (the v27 line) |
| [#10167](https://github.com/electron-userland/electron-builder/issues/10167) | 2026-09-03, the fix is missing from 26.16.0 |
| [#10172](https://github.com/electron-userland/electron-builder/pull/10172) | 2026-09-03, backported to `release/v26` |
| 26.16.1 | 2026-09-07, first published version that has it |

That caret is load-bearing, not tidiness. npm's `latest` tag for
`electron-builder` is still **26.15.3**, which does not have the fix, and both
npm and pnpm prefer the `latest` version whenever it satisfies the range. The
first attempt at this fix asked for `^26.15.3`, resolved to 26.15.3, and would
have shipped the same bug under a version number that looks new. `latest` is
held back on purpose: `master` is a CommonJS to ESM rewrite for v27 and
publishes under `next`, while the 26 line lives on `release/v26` and publishes
under the `v26` tag ([#9864](https://github.com/electron-userland/electron-builder/pull/9864)).
So `latest` is not the newest 26, and 26.16.0 is newer than the fix report but
older than the fix. Check the resolved version, never the range:

```bash
grep 'app-builder-lib@' pnpm-lock.yaml | head -1
grep -A1 set-key-partition-list \
  node_modules/.pnpm/app-builder-lib@*/node_modules/app-builder-lib/out/codeSign/macCodeSign.js
```

The second command must print `keychainPassword`. If it prints `password`, the
bug is installed. Widening the range to `^26` puts it back.

**One other thing the 25 to 26 upgrade required.** `mac.notarize` accepted
`{ teamId }` up to 25.1.8 and is a plain boolean from 26.0.0
([#8582](https://github.com/electron-userland/electron-builder/pull/8582)),
so the Apple ID fallback in the workflow no longer passes
`-c.mac.notarize.teamId=...`. It passes `-c.mac.notarize=true` and lets
`@electron/notarize` read `APPLE_TEAM_ID` from the environment, which the step
already exports. That branch is dormant while the App Store Connect API key
secrets are set, so nothing would have failed until the day someone fell back to
the Apple ID path, which is the worst time to find out. The other 26.0.0
breaking changes do not touch this config: `win.*` signing fields moved under
`win.signtoolOptions` (this repo signs Windows through `WIN_CSC_*` env vars, not
config) and `linux.desktop` became an object (this repo does not set it).

**The second-order lesson.** Path-filtering a workflow to quieten it also cuts
how often a real failure is seen. The filter earns its place here (a macOS
runner bills at ten times the Linux rate) but it is not a substitute for
noticing: nothing today alerts when the desktop build has been red for days, and
that is why this went unnoticed for 48 hours across 48 failed runs.

---

## 4. Windows

Historically builds were **unsigned**: SmartScreen showed "Windows protected
your PC" on every first run, forever, because an unsigned binary never
accrues reputation. Windows signing now runs through **SignPath Foundation's
free code signing program for open source projects**: no certificate to buy,
no card on file. It costs an application, an identity check, and a manual
approval click on every release from here on.

Two other routes exist and were considered and rejected for this project. A
paid cloud signing service (Azure Trusted Signing, ~$10/month) works and is
simpler operationally (no per-release approval), but Rafael does not want a
recurring paid subscription for a hobby project when a free program covers
the same need. A traditional CA certificate is worse on both axes: OV
(~$200-400/yr) does not clear SmartScreen any faster than a free cert would,
and EV (~$400-700/yr) requires a legal entity and a cloud-HSM integration
since June 2023. SignPath is free, and the org already qualifies (AGPL,
public GitHub, an existing CI-built release history), so it is the only route
implemented here.

### What SignPath signs, and what it does not

SignPath's GitHub Action ([`SignPath/github-action-submit-signing-request`](https://github.com/SignPath/github-action-submit-signing-request))
signs whatever files an **artifact configuration** points it at. electron-builder's
NSIS installer is a self-extracting `.exe`, not one of SignPath's composite
formats (MSI, APPX, MSIX, ZIP) that it can open, sign the contents of, and
repackage, so SignPath cannot reach inside it.

**Signed:** the two top-level files people actually download and run: the NSIS
installer (`pqp-<version>-x64.exe`) and the portable build
(`pqp-<version>-x64-portable.exe`).

**Not signed:** `pqp.exe`, the Electron binary that ends up in Program Files
after the installer runs, and any DLLs alongside it.

This is fine for what this PR exists to fix. SmartScreen's "Windows protected
your PC" prompt is driven by Windows checking the Mark-of-the-Web on a file
that was just downloaded and is about to run for the first time, which is
exactly the installer and the portable exe. A file written to disk by a local
install never carries that mark and never triggers the same check. If a fully
signed inner binary becomes a real need later (some antivirus heuristics do
weight it), that needs electron-builder's own per-file `win.signtoolOptions.sign`
hook calling out to a *synchronous* signer during packaging, which SignPath's
asynchronous, human-approved signing requests are not built for; that would be
a materially bigger integration than this one.

### Eligibility (already met)

From [SignPath Foundation's published conditions](https://signpath.org/terms.html):
an OSI-approved license with no proprietary or dual-licensed component (AGPL-3.0,
`electron/package.json`'s `license` field), a public source repository, an
actively maintained project, and a release already published in the form that
needs signing (pqp already ships tagged Windows builds via `electron.yml`).
Every requirement is met today; no repo changes are needed to qualify.

### Application steps (Rafael, one-time)

1. **Apply** at [signpath.org/apply](https://signpath.org/apply.html). The
   form asks for the public repo URL, the OSI license name (AGPL-3.0), a link
   showing the app is downloadable for free (the GitHub Releases page, or
   `pqp.gg/download`), and a short description of what pqp is and who signs
   the releases.
2. **Wait for review.** SignPath does not publish a fixed SLA; reported
   turnarounds in the OSS community run from a few days to a few weeks. There
   is nothing to do here except wait; nothing in this PR depends on the
   review finishing before it can merge, since the whole Windows signing path
   stays gated off until the secrets below exist.
3. **On approval**, SignPath creates a project for pqp in its dashboard and
   gives Rafael access. From there:
   - **Create a signing policy** (e.g. slug `release-signing`) using the
     Public Trust certificate SignPath Foundation issues. SignPath Foundation's
     OSS terms require **manual approval on every signing request**, so this
     policy will always pause for a click, not something to configure away.
   - **Create an artifact configuration** that signs every `.exe` in the
     uploaded zip, matched by extension rather than by exact filename since
     the filename changes every release:
     ```xml
     <artifact-configuration xmlns="http://signpath.io/artifact-configuration/v1">
       <zip-file>
         <pe-file-set>
           <include path="*.exe" min-matches="1" max-matches="unbounded"/>
           <for-each>
             <authenticode-sign/>
           </for-each>
         </pe-file-set>
       </zip-file>
     </artifact-configuration>
     ```
   - **Publish the required "Code signing policy" statement** SignPath
     Foundation's Code of Conduct asks every project to carry on its home or
     download page: "Free code signing provided by SignPath.io, certificate
     by SignPath Foundation", plus who the Authors/Reviewers/Approvers are
     (for a solo project, Rafael is all three). This is a SignPath compliance
     requirement, separate from the one-line SmartScreen note this PR adds to
     the download page (§3 of the PR description); it is not implemented
     here and is Rafael's to add once the project is approved.
4. **Note four values** from the SignPath project: the **organization id**,
   the **project slug**, the **signing policy slug** from step 3, and mint an
   **API token** with submitter permissions (project settings, API tokens).
5. **Set them on `rafaelcg/pqp`**: three as repository **variables**
   (`Settings → Secrets and variables → Actions → Variables`, not secrets,
   since none of them are sensitive) and one as a **secret**:

| Name | Kind | Value |
|---|---|---|
| `SIGNPATH_ORGANIZATION_ID` | variable | organization id, step 4 |
| `SIGNPATH_PROJECT_SLUG` | variable | project slug, step 4 |
| `SIGNPATH_SIGNING_POLICY_SLUG` | variable | signing policy slug, step 3 |
| `SIGNPATH_API_TOKEN` | secret | the API token, step 4 |

All four are optional to the workflow. With any of them unset the Windows job
still succeeds and produces an unsigned build (or falls back to
`WIN_CSC_LINK` / `WIN_CSC_KEY_PASSWORD` if that pair happens to be set
instead); a fork must not fail CI, same rule as macOS.

### How this fits the tag-based release flow

Cutting a release is unchanged through step 2 of "Cutting a release" (§5
below): bump the version, tag, push. What changes is what happens on the
Windows runner for that tag:

1. electron-builder builds the NSIS installer and the portable exe
   **unsigned** (SignPath needs unsigned input) and does **not** publish them.
2. The two files are uploaded as a GitHub Actions artifact and submitted to
   SignPath as one signing request.
3. The job **blocks**, waiting for a SignPath project member (Rafael) to open
   the signing request and click approve. The job timeout is set to 3 hours
   to give real headroom for this; a quiet run where nobody needs to click
   anything (WIN_CSC_LINK, or no Windows signing configured at all) finishes
   in minutes as before.
4. Once approved, the action downloads the signed files, the workflow patches
   the auto-update feed's hash to match the now-signed bytes (see
   `electron/scripts/fix-update-feed-hash.js`; skipping this would silently
   break Windows auto-update the moment signing goes live), and publishes to
   the GitHub release exactly like macOS's separate gated publish step does.

**In practice:** after pushing a `v*` tag, check the SignPath dashboard (or
the email it sends) and approve the request within the 3-hour window. Missing
the window fails the Windows job; re-running the failed job from the Actions
UI submits a fresh signing request and does not require redoing the whole
release.

### Verify a Windows release is signed

**On Windows** (PowerShell):

```powershell
Get-AuthenticodeSignature .\pqp-0.1.8-x64.exe | Format-List *
```

Look for `Status : Valid`. `NotSigned` means a fallback path ran (WIN_CSC_LINK
absent too, or the run predates this PR); `HashMismatch` or `UnknownError`
means the binary or signature is corrupted, not merely unsigned.

**On macOS/Linux** (no PowerShell available), use `osslsigncode`, which reads
an Authenticode signature without needing Windows:

```bash
brew install osslsigncode   # or: apt install osslsigncode
osslsigncode verify pqp-0.1.8-x64.exe
```

Look for `Signature verification: ok` and the certificate chain printed below
it naming the publisher (SignPath Foundation). CI itself runs the equivalent
PowerShell check as the **"Verify Windows signing"** step in
`.github/workflows/electron.yml`, and it is a real gate: "Publish Windows
release assets" only runs when it succeeds (a genuinely unsigned build still
passes it, with a warning — that is a known state, not a broken one; an
invalid signature or a signed-but-missing `.exe` fails the job outright).
Windows no longer publishes from inside "Package Electron" the way it used to
for the WIN_CSC_LINK fallback — every Windows path, SignPath included, waits
for this step before anything reaches the release.

One known gap: the update feed's `.blockmap` (used for differential/delta
updates) still describes the unsigned bytes after signing, since only the
`sha512`/`size` fields get patched. `electron-updater` falls back to a full
download when a blockmap does not check out, so the effect of the first
signed release is a bigger download for people updating, not a broken one.

Linux builds are unsigned by convention; AppImage and `.deb` are shipped as-is.

---

## 5. Auto-update

**Wired**, via `electron-updater` against **GitHub Releases**.

Why GitHub Releases: CI already builds and uploads exactly these artifacts, the
repo is public so the feed needs no credentials, and electron-builder generates
and publishes `latest-mac.yml` / `latest.yml` / `latest-linux.yml` in the same
step that uploads the binaries. An R2 bucket would need a second public bucket,
credentials in CI, and a CDN origin to maintain — for a feed that is polled a
few times a day per install. Revisit if release traffic ever justifies it.

Implementation: [`electron/lib/updater.js`](../electron/lib/updater.js).

- **Never runs in development.** Guarded on `app.isPackaged`, so
  `pnpm electron:dev` does not poll a release feed. `PQP_DISABLE_AUTO_UPDATE=1`
  turns it off in a packaged build too.
- **Never runs in the Flatpak build.** Flathub ships those updates; see §7.
- **Fails silently.** No network, DNS failure, a release still in draft — all
  land in the `error` handler and are logged, never dialogued. An update that
  did not happen is invisible; an error box about an unreachable release feed is
  a support ticket.
- **Downloads in the background, then asks.** This matches how the product
  already treats updates: the web client's `UpdatePrompt` never reloads on its
  own because the page holds a live WebSocket, a draft, and possibly a call.
  The shell applies the same rule — a native dialog with **Restart now** /
  **Later**. "Later" is a real answer: `autoInstallOnAppQuit` is on, so the
  staged update applies on the next ordinary quit with no second download and
  no further prompting. That last part is enforced (`lib/update-prompt-policy.js`):
  the six-hourly check reports the same staged update again, so the box used to
  come back every six hours for somebody who had said "Later". It is now shown
  once per version per run of the app, and never over a call (the shell knows
  from the page's `voiceState`): it waits two minutes and asks again.
- First check 10s after launch, then every 6 hours.

### macOS: signing and auto-update are one piece of work

The macOS updater is **Squirrel.Mac**, which verifies that the downloaded build
carries the same valid code signature as the running one. An unsigned or
ad-hoc-signed build **fails this check silently** — the update downloads, the
prompt appears, the user clicks Restart, and the app comes back on the old
version with nothing in any log the user can see.

So: there is no such thing as shipping auto-update before signing. §3 is a
prerequisite for §5, not a parallel task.

The `zip` target is what Squirrel.Mac consumes; `dmg` is only for the human
download. Both are built — do not drop `zip` from `mac.target`.

### Cutting a release

Draft, then **pre-release**, then the gate, then latest. Nothing reaches an
installed app until the last step, and only a workflow that has just run the
share smoke test on all three platforms can take it.

1. Bump `version` in **`electron/package.json`** (plain `MAJOR.MINOR.PATCH`:
   a `-beta` suffix would make the updater follow pre-releases, see below).
   electron-updater compares against this value; a release whose tag is ahead
   of it will never be offered.
2. Commit, tag, push:
   ```bash
   git tag v0.2.9
   git push origin v0.2.9
   ```
3. `electron.yml` builds all three platforms. Each leg runs the share smoke
   test against the app it just packaged; a red one keeps that platform's files
   off the draft. The result is a **draft** release, already marked
   **pre-release**, holding the binaries and the `latest*.yml` feed files.
4. **Publish it as a pre-release.** In the release page leave "Set as a
   pre-release" ticked (it is already) and press Publish, or:
   ```bash
   gh release edit v0.2.9 --draft=false --prerelease
   ```
   A pre-release is public (the gate downloads it like anyone would) but
   invisible to installed apps: electron-updater asks GitHub for
   `/releases/latest`, which skips pre-releases, and so do the website's
   download buttons and the Flatpak bump.
5. Publishing starts **`electron-release-verify.yml`** on its own. Look at its
   run: every job green, and the summary tables (one per OS) say what was
   shared and what each runner could not check.
6. **Promote**, by hand, which verifies everything again from scratch first:
   ```bash
   gh workflow run electron-release-verify.yml -f tag=v0.2.9 -f promote=true
   ```
   Only if every job passes does it run
   `gh release edit v0.2.9 --prerelease=false --latest` and start the Flatpak
   bump. Existing installs pick it up within 6 hours.
7. Do the short list in "What a person still checks" below, on real machines,
   while the release is a pre-release. Promote after, not before.

A push to `main` builds but publishes nothing (`--publish never`), so ordinary
merges cannot rewrite the feed that installed apps are polling.

**Never** publish a desktop release straight as latest, and never edit one to
latest by hand: that is exactly how 0.2.8 shipped. If a promoted release turns
out broken, demote it (`gh release edit vX --prerelease`) and the previous
release is latest again for every app that has not updated yet.

### The release gate: what it proves and what it does not

`electron-release-verify.yml`, on the files as published:

| Job | What it checks |
|---|---|
| Feed and assets | `latest.yml`, `latest-mac.yml`, `latest-linux.yml` exist, name this version, and every file they name is on the release with the same size and sha512 (parsed with electron-updater's own parser, `electron/scripts/verify-release-feed.mjs`). Both dmgs, the installer, the portable exe, the AppImage and the .deb are there. The release is published (not a draft). |
| Share smoke, macOS | The arm64 dmg passes Gatekeeper (`spctl`, `stapler validate`) and so does the app inside it (`codesign --deep --strict`). Then the share smoke test on that app. |
| Share smoke, Windows | The NSIS installer installs silently; the Authenticode status of the installer, the portable exe and the installed `pqp.exe` is reported. Unsigned is a warning today (SignPath is not configured, §4) and a failure once the repository variable `REQUIRE_WINDOWS_SIGNATURE` is `true`; a signature that does not verify always fails. Then the share smoke test on the installed app. |
| Share smoke, Linux | The AppImage, unpacked, under Xvfb. Then the share smoke test. |
| Promote | Only on a manual run with `promote` ticked, only if every job above SUCCEEDED, only if the release is still a published pre-release with exactly the files that were verified. |

**The share smoke test** (`electron/test/share-smoke/`) starts the packaged
binary with its fuses as shipped. Playwright's `_electron` cannot attach to it
(it needs `--inspect`, and the inspect fuse is off), so the test passes
`--remote-debugging-port`, a Chromium switch no fuse gates, and drives the
renderers over CDP; the main process is untouched. The app is pointed at a
local page with the documented `PQP_ALLOW_APP_URL_OVERRIDE=1` + `PQP_APP_URL`.
That page (`client/e2e/desktop-share/`) is the client's real share code
bundled with Vite: `liveScreenCaptureEnvironment`, the native audio arm,
`screenCaptureOptions`, in the order the share button calls them, reading the
real `window.pqpDesktop`. It calls the real `getDisplayMedia`; the shell's
real handler opens its real picker; the test clicks the first screen and
Share. Then it requires: no rejection, a `live` video track with a size, frames
that keep arriving for a second, the audio the picker promised (one live track
with the Windows sound switch on, none with it off), and every track `ended`
after stop. On Windows it runs three shares (sound on, sound off, native share
audio on), elsewhere one, all in one app, so each also proves the last one let
go. Finally it merges an impossible constraint (`width: {max: 0}`, and a
`min`) over what the app built and requires the same judgement to call that a
failure: a green run is evidence that red was possible.

On CI every runner must open the shell's picker and capture real frames
(measured 2026-10-28, all three green on v0.2.7, all three red on v0.2.8):

- **Windows** (`windows-latest`, Server 2025): a 1024x768 screen among three
  sources, the picker's sound switch, Chromium's loopback ("System audio") and
  the native per-process capture both arrive as live tracks.
- **macOS** (`macos-latest`, arm64): a fresh runner has not granted the bundle
  Screen Recording, so `run-ci.sh` writes the grant into TCC (hosted runners
  allow it); the picker then lists the display with previews and frames
  arrive. If the grant ever stops taking, the test fails, it does not pass on
  less. (A developer Mac where only the terminal holds the grant gets a live
  track with no frames; `pnpm electron:smoke-share` then reports frames as
  "not verified" instead of failing.)
- **Linux** (`ubuntu-latest`): Xvfb plus the smallest window manager there is
  (`twm`), so the app's own window is a second source and the shell opens its
  picker; with one source it auto-picks and the picker never runs.

What it does **not** prove, and why:

- **That anybody hears the sound.** On Windows the loopback and native tracks
  are proven live, not that they carry the machine's sound without the call:
  nothing plays on a runner. The call itself, LiveKit, the encoder and the
  viewers are not in this test at all.
- **Real Windows 11 desktops.** The runner is Windows Server 2025 (build
  26100), which the shell treats as Windows 11. GPU, drivers, multiple
  monitors, HDR, a game in exclusive fullscreen: none of that is on a runner.
- **Sign-in, push-to-talk, deep links, auto-update from the previous version.**
  Not exercised.
- **The hosted client.** The page is the client code of the commit the
  workflow runs from. Installed apps load pqp.gg, so run the promotion from
  `main` with no undeployed client change in between.
- **Intel Macs and Windows on ARM.** The gate installs the arm64 dmg and the
  x64 installer only.

### What a person still checks

On the pre-release, before promoting. Five minutes:

1. **Windows 11 PC:** install the pre-release over the current version, join
   a call with a second person, share the screen with the sound switch on.
   They see it move and hear the computer, and do **not** hear themselves.
2. **Mac:** same share; the first time, the Screen Recording prompt appears,
   and after granting it a share starts.
3. **Sign in** on one of those (system browser, back into the app).
4. **Push-to-talk** works with the window in the background.
5. **Auto-update:** an install of the previous version, after promotion, shows
   "Restart now" within six hours (or on relaunch) and comes back on the new
   version.

Run the test locally against a build of your own with
`pnpm electron:smoke-share` (see `scripts/electron-smoke-share.mjs`).

macOS ships **arm64 and x64** as separate artifacts. The `${arch}` in
`artifactName` is load-bearing: electron-updater selects the right file by
matching the architecture in the filename. Removing it makes Intel Macs
download an Apple Silicon build.

---

## 6. Launch checklist

- [ ] `CORS_ALLOWED_ORIGINS`, `CLERK_AUTHORIZED_PARTIES` and the Clerk dashboard
      all list `https://pqp.gg`.
- [ ] `DEFAULT_PROD_URL` in `electron/main.js` matches the live domain.
- [ ] `CSC_LINK` + `CSC_KEY_PASSWORD` set; a tagged build shows no
      `::warning::` about unsigned macOS.
- [ ] Notarization secrets set; `spctl -a -vvv` prints
      `source=Notarized Developer ID`.
- [ ] SignPath secrets/variables set (§4); the SignPath signing request for
      this tag was approved, a tagged build shows no `::warning::` about
      unsigned Windows, and `Get-AuthenticodeSignature` / `osslsigncode
      verify` on the `.exe` prints `Valid` / `Signature verification: ok`.
- [ ] `electron/package.json` `version` bumped to match the tag.
- [ ] Draft release contains the `latest*.yml` feed files.
- [ ] Published as a **pre-release**, `electron-release-verify.yml` green on
      all three platforms, promoted by that workflow and not by hand (§5).
- [ ] Sign in on a signed build. Current shells open the system browser
      (`/desktop-login`) and hand a one-shot ticket back over `127.0.0.1`.
      Confirm Google and Apple (and email) finish there, then land in the
      app. Old shells still use the in-app Clerk modal; for those, each
      social provider must stay in `AUTH_HOST_SUFFIXES`
      (`electron/lib/nav-policy.js`). Game-connection hops still use that
      list.
- [ ] Join a voice channel and confirm the mic prompt appears and audio flows.
- [ ] Share a screen **and** a single window from the picker. On Windows tick
      "share this computer's sound" and confirm the room hears the machine and
      does **not** hear itself. On macOS confirm the grant prompt appears the
      first time, and that a share goes ahead silently rather than failing.
- [ ] Start a watch party from the app (not the browser) and confirm the picker
      opens and the stream starts. That is the 13 Sep 2026 regression.
- [ ] `pqp://` deep link from a browser focuses the app on the right route.
- [ ] Install an older version, publish a newer one, confirm the update prompt
      appears and Restart actually lands on the new version.

---

## 7. Flatpak / Flathub

**Status:** packaging is ready in [`flatpak/`](../flatpak/); **not submitted to
Flathub yet**. Submitting is publishing, and needs Rafael.

| File | What it is |
|---|---|
| `flatpak/gg.pqp.pqp.yml` | The manifest. Repackages the release's `pqp-<version>-amd64.deb` on `org.electronjs.Electron2.BaseApp` 26.08 |
| `flatpak/gg.pqp.pqp.metainfo.xml` | AppStream: description (en + pt-BR), screenshots, releases, OARS |
| `flatpak/gg.pqp.pqp.desktop` | The launcher, with `MimeType=x-scheme-handler/pqp` for `pqp://` links |
| `flatpak/pqp.sh` | Runs Electron through `zypak-wrapper`, with a shared `TMPDIR` |
| `flatpak/bump.mjs` | Points the manifest at a release and adds it to the metainfo |
| `flatpak/build-bundle.sh` | Builds the manifest and exports `pqp-<version>-x86_64.flatpak` |
| `client/public/images/flathub/*.png` | The store screenshots, served at `pqp.gg/images/flathub/` |

**App id `gg.pqp.pqp`.** Flathub derives the domain to verify from the id, so
it is the reverse of pqp.gg, which we control. The electron-builder id,
`gg.pqp.app`, is not allowed there: Flathub refuses ids that end in a generic
word such as `.app`. The last component is the product name.

**Why the .deb and not a source build.** Flathub builds offline, so every npm
package must be a pinned source in the manifest, and its generator
(`flatpak-node-generator`) reads npm and yarn lockfiles, not `pnpm-lock.yaml`.
Repackaging the released .deb is what Signal and Element do. Be ready for the
reviewers to push back: Flathub's requirements say a source-available app
should be built from source, with exceptions case by case. If they insist, the
work is a pnpm-to-sources generator for the `electron/` package (the client is
loaded from pqp.gg, so it does not need to be in the build).

**Build sources are pinned, nothing downloads during the build.** The .deb and
pqp's `LICENSE` are `type: file` sources with a sha256, fetched by
flatpak-builder before the build. `extra-data` is not used: it exists for
software Flathub may not redistribute, and AGPL software it may. x86_64 only,
because the release has no arm64 Linux build; adding one is a second source
with `only-arches: [aarch64]`.

**What the build does to the .deb:** moves `opt/pqp` to `/app/pqp`, deletes
`chrome-sandbox` (zypak replaces it), deletes `resources/app-update.yml` (so
even a build older than the check below never looks for an update), and runs
`patch-electron-desktop-filename` on `app.asar` so Electron's desktop name,
and the Wayland app id, is `gg.pqp.pqp`.

### Permissions (`finish-args`)

| Permission | Why |
|---|---|
| `--socket=wayland`, `--socket=fallback-x11`, `--share=ipc` | Wayland when there is one, X11 otherwise. IPC is X11 shared memory |
| `--device=all` | Webcams (V4L2) and the GPU. Flatpak has no camera-only device |
| `--socket=pulseaudio` | Microphone and call audio |
| `--share=network` | It is a chat app |
| `--talk-name=org.kde.StatusNotifierWatcher` | The tray icon, which keeps a call running with the window closed |
| `--env=XCURSOR_PATH=...` | The host's cursor theme, from Flatpak's Electron guide |

Not needed: notifications (libnotify in the runtime uses the notification
portal in a sandbox), screen capture (ScreenCast portal), file saves
(FileChooser portal), `pqp://` (the .desktop MimeType). No `--filesystem` at all.

### Share audio in the sandbox

Not offered. Tested on PipeWire 1.4.2 / WirePlumber 0.5.8 with the 26.08
runtime, which ships `pactl`, `pw-dump` and `pw-link`:

- With only `--socket=pulseaudio`, a sandboxed client CAN load the bus
  (`module-null-sink`), list every app's stream and `move-sink-input` them into
  it. The move path would work mechanically.
- `pw-dump` and `pw-link` need `--filesystem=xdg-run/pipewire-0`. With it, the
  sandboxed client (`pipewire.access = flatpak`, permissions `rx`) could still
  link another app's ports into the bus.
- What breaks is telling the call apart. The shell recognises its own streams
  by process id, and inside the sandbox a pulse client reports the id from its
  own pid namespace (5, where the host saw 9648), which is the only id
  pipewire-pulse has for it. Every other Flatpak reports the same kind of
  small number, so Spotify from Flathub would be kept out as if it were pqp,
  and nobody has checked that the call itself, played from a zypak child in a
  nested sandbox, is still recognised. A wrong answer there is the call echoing
  back to every viewer.

So `electron/lib/flatpak.js` detects the sandbox (`FLATPAK_ID` or
`/.flatpak-info`), `main.js` builds no bus and runs no audio tool,
`capabilities.linuxShareAudio` is false and `capabilities.flatpak` is true, and
the hint next to the share controls says that the Flatpak build sends no
computer sound and points to the .deb, the AppImage or a Chrome tab
(`voice.share.linuxAudioHint_flatpak`). Turning it on later needs the own-stream
check proven under zypak, plus `xdg-run/pipewire-0` for link mode.

### Updates

`lib/updater.js` returns early when `isFlatpak()`, the wrapper also sets
`PQP_DISABLE_AUTO_UPDATE=1`, and the manifest removes `app-update.yml`. Inside
the sandbox electron-updater would pick its .deb updater, which needs pkexec
and a writable install directory.

Per release, two copies of the manifest move:

- **Here:** `.github/workflows/flatpak-manifest.yml` runs when a `v*` release
  is published. It downloads the .deb, pins its sha256 and the tag's
  `LICENSE`, adds a `<release>` (`node flatpak/bump.mjs <version> <deb-sha256>
  <license-sha256> <date>`), lints with `flatpak-builder-lint` and opens a PR.
  It needs "Allow GitHub Actions to create and approve pull requests"; without
  it the branch is pushed, the job summary links the compare page and the run
  stays green. Independently of the PR, its `bundle` job builds that bumped
  manifest (`flatpak/build-bundle.sh`, read-only, smoke-installed into an empty
  Flatpak installation) and `release` attaches `pqp-<version>-x86_64.flatpak`
  to the release, with Flathub as the bundle's runtime repo so `flatpak install`
  on the file pulls the runtime. A bundle does not update itself.
  `workflow_dispatch` with a tag reruns both (`gh workflow run
  flatpak-manifest.yml -f tag=v0.2.5`); for a tag older than main's manifest
  it attaches the bundle and opens no PR. A PR touching `flatpak/` builds the
  bundle as a run artifact.
- **On Flathub:** the manifest's `x-checker-data` lets Flathub's external data
  checker open the same bump (URL, sha256 and a metainfo release) on
  `flathub/gg.pqp.pqp` within two hours of the release going public. Merge it
  after its test build passes.

### Build and test locally

Needs Linux (or a privileged Linux container) with `flatpak` and
`flatpak-builder`:

```bash
flatpak remote-add --if-not-exists --user flathub https://dl.flathub.org/repo/flathub.flatpakrepo
flatpak install --user flathub org.flatpak.Builder
cd flatpak
flatpak run org.flatpak.Builder --user --install-deps-from=flathub --force-clean \
  --repo=repo --install build gg.pqp.pqp.yml
flatpak run gg.pqp.pqp
flatpak run --command=flatpak-builder-lint org.flatpak.Builder manifest gg.pqp.pqp.yml
flatpak run --command=flatpak-builder-lint org.flatpak.Builder repo repo
appstreamcli validate --pedantic gg.pqp.pqp.metainfo.xml
```

The `repo` lint reports `appstream-screenshots-not-mirrored-in-ostree` locally
(Flathub's own build mirrors them) and, until this lands on pqp.gg,
`appstream-missing-screenshots`.

Checked on 2026-10-10 in Docker on an Apple Silicon Mac: the x86_64 build
completes under emulation up to `patch-electron-desktop-filename`, a Go tool
that crashes under qemu; the same manifest with an arm64 .deb built from this
branch builds natively, starts on Xvfb, loads pqp.gg/app, logs
`[pqp/updater] skipped: running as a Flatpak`, reports
`linuxShareAudio: false, flatpak: true` to the page, and a second
`flatpak run gg.pqp.pqp pqp://invite/test` lands in the running window. Not
checked: Wayland, a webcam, the tray, notifications, a real screen share.
Do those on a Linux desktop before submitting.

### Submitting (Rafael)

1. Merge this, publish the next desktop release (the first with
   `lib/flatpak.js`; 0.2.4 and older would offer the broken share audio when
   the runtime flag is on), and merge the bump PR the workflow opens.
2. Run the local build and the manual checks above on a Linux desktop.
3. Fork `flathub/flathub` with all branches, branch from `new-pr`, add
   `gg.pqp.pqp.yml`, `gg.pqp.pqp.metainfo.xml`, `gg.pqp.pqp.desktop` and
   `pqp.sh` from `flatpak/`, and open a PR against `new-pr` titled
   `Add gg.pqp.pqp`. Comment `bot, build` once review comments are answered.
4. After it is merged, accept the invite to `flathub/gg.pqp.pqp` (needs 2FA).
5. Verify the domain from the developer page on flathub.org: it gives a token
   to serve at `https://pqp.gg/.well-known/org.flathub.VerifiedApps.txt`,
   which is a file in `client/public/.well-known/` here.
6. Add "Flathub" to the download page once the listing is live.

### On Wayland, `getSources` is the system picker: ask once (2026-11-30)

Feedback #134 (CachyOS, AppImage and Flatpak, 0.2.11 and 0.2.12): pick a screen,
get asked to "select a window", then "the window you picked closed before the
share started" (`voice.error.shareSourceGone`, raised by the shell's
`source-gone` refusal). Cause: under Wayland, Electron 44's
`desktopCapturer.getSources` builds ONE generic PipeWire capturer for screens and
windows (treated as window capture) and shows the xdg-desktop-portal dialog on
every call. `windowStillListed` (0.2.11, #1634, a window closed after the picker
opened) called `getSources` a second time to see whether the pick was still
there: a second portal dialog, a new PipeWire session, ids that never match.
`shouldRecheckWindow` (`lib/display-sources.js`) now skips that re-check after an
auto-pick and on any Linux session with `XDG_SESSION_TYPE=wayland` or
`WAYLAND_DISPLAY` set (the Flatpak always); X11, Windows and macOS keep it.
Needs a desktop release. Not run on a real Wayland session, from the code and
Electron's own source only. Unrelated to `linux_desktop_system_audio`: the
re-check runs before the audio bus is touched.
