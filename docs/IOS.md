# iOS app

A native SwiftUI client in `ios/`. It talks to the same server as the web app —
no mobile-specific backend, no BFF.

## Running it

The Xcode project is **generated** and gitignored; `ios/project.yml` is the
source of truth.

```bash
brew install xcodegen           # once
cd ios && xcodegen generate
open pqp.xcodeproj
```

Debug builds point at `http://localhost:3001` and authenticate with the
dev-bypass token, **so the server has to be running** — without it the app lands
on onboarding with "Could not connect to the server." rather than signing in.
(Plain HTTP to localhost is allowed in Debug only: a build phase adds the App
Transport Security exception to the built Info.plist, `the "Allow local HTTP (Debug only)" phase in `ios/project.yml``,
so the Release plist, the one App Review reads, has none.)

```bash
# root .env
DEV_AUTH_BYPASS=true
```
```bash
docker compose up -d postgres && pnpm dev
```

Release builds point at the hosted API (`Backend.hosted`), which requires a
Clerk key — see **Auth** below.

## Layout

| Path | What |
|---|---|
| `Sources/App` | Entry point, root phase switch, splash |
| `Sources/Design` | Palette, type scale, motion, shared components, the vector mark |
| `Sources/Core` | Models, REST client, WebSocket client, session |
| `Sources/Onboarding` | Welcome (with the public invite preview), first-run wizard V2 (age, you, room doors, ready), hub checklist |
| `Sources/Home` | Servers / conversations / profile tabs |
| `Sources/Chat` | Channel list, transcript, composer |
| `Sources/Voice` | Mesh WebRTC engine, room state, call UI |
| `UITests` | End-to-end against a **running** local server |

## Auth

Two modes, chosen at launch by whether a publishable key is present:

| `CLERK_PUBLISHABLE_KEY` | Mode | Reaches |
|---|---|---|
| unset (default) | dev bypass | local server only |
| `pk_…` | Clerk | any deployment |

The key is a build setting written into `Info.plist`, so a fork changes it
without editing Swift. Clerk publishable keys are public by design — the web
client ships one in its JS bundle — but it is still not committed:

```bash
cd ios
xcodebuild -project pqp.xcodeproj -scheme pqp \
  -destination 'platform=iOS Simulator,name=iPhone 17 Pro' \
  CLERK_PUBLISHABLE_KEY=pk_test_… build
```

Or set it once in Xcode under the target's build settings.

Sign-in uses Clerk's own `AuthView` as shipped rather than a hand-built form.
It covers email codes, OAuth and MFA, none of which can be exercised here
without a real inbox — a bespoke version would be unverifiable code on the one
path where being wrong locks everybody out.

**The sheet shows Google and Apple, and Apple needs an entitlement.**
`AuthView` renders one button per provider enabled on the Clerk instance, and
`clerk.pqp.gg` has `oauth_google` and `oauth_apple` both enabled. Clerk's iOS SDK
takes the *native* path for Apple (`ASAuthorizationAppleIDProvider`), so without
`com.apple.developer.applesignin` the button is offered and fails. Build 12 and
earlier were in exactly that state: Guideline 4.8 requires Sign in with Apple
once Google is offered, and a broken one does not satisfy it. The entitlement is
declared in `ios/project.yml`; the capability still has to be enabled on the App
ID and the `pqp appstore` profile re-minted, or Release signing fails. See
[`TESTFLIGHT.md`](./TESTFLIGHT.md).

`ClerkTokenProvider` reads a **fresh** token per request. Clerk session tokens
live about a minute, so caching one — or capturing it at launch — makes
everything work for sixty seconds and then 401 forever. That exact bug already
shipped once on the web client.

**Configuring Clerk is not enough: it must also be put into the SwiftUI
environment.** Clerk's views read `@Environment(Clerk.self)`, and a missing
environment value traps inside SwiftUI with a stack that never mentions Clerk —
`PqpApp` injects it via `ClerkEnvironment`.

**A dead session is handled in one place.** Any authenticated 401 (`APIClient`), a socket with no token, and Clerk ending the session (`replaced` by a sign-in on another device under single session mode, `expired`, `revoked`) all call `SessionStore.handleSessionExpired()`, which confirms once with a freshly refreshed token, then clears everything locally with no network call, returns to the sign-in screen and shows "Your session expired. Sign in again." once there. Sign out uses the same local teardown, so it works with a dead session and never waits on the network for more than a few seconds.

## Decisions worth knowing

**Sending a message is a WebSocket frame, not an HTTP call.** There is no
`POST /api/channels/:id/messages` — the protocol only offers `message-create`
over `/ws`. That makes the socket load-bearing rather than an enhancement, which
is why `RealtimeClient` reconnects with capped backoff instead of giving up.

**A sent message is held until the server answers for it.** A connection that
died silently accepts frames for up to a minute, so `Outbox` (on `SessionStore`,
so it outlives the screen) keeps the whole `message-create` until its `nonce`
comes back or is refused, and sends what is unanswered again on the next
`ready`: same nonce, one at a time per channel, in order. The server stores a
nonce once per author and channel, so a repeat is answered with the message it
already has. A refusal is never sent again. What cannot go (refused on a resend
or with the screen closed, or older than ten minutes) keeps its row and text,
with "Try again" and "Discard". A photo's row shows the phone's own copy of it
(`UnsentMedia`), deleted with the message. The long-press menu on such a row
offers only what works without a stored message. Memory only: a killed app loses it, and signing
out clears it.

**Coming back to the app.** The socket is pinged at once, and one that says
nothing for 8 s is replaced (the heartbeat alone needs up to a minute). A slow
link that answers within that is left alone, and so is any connection during a
call, because reconnecting rebuilds peer-to-peer media. A connection that was
closed while the app was away is opened again with no wait; every other
reconnect keeps the 1, 2, 4... 20 s backoff.

**There is no ack frame, and the error frames are the exception, not the
rule.** A malformed frame is still silently dropped server-side. Two refusals
explain themselves, both unicast to the sender: `sanction-notice` (you are
timed out) and `message-rejected` (this create will not land, with a reason
token and, for slow mode, a `retryAfterMs`). The `nonce` from `message-create`
is the only correlation: echoed on `message-broadcast` it retires the optimistic
row, echoed on `message-rejected` it removes the row and puts the text back in
the composer. A frame the app does not recognise decodes to `.other` and is
dropped, so a new server answer is invisible until `RealtimeClient.ingest`
learns it; `WireDecodingTests` is where that is pinned.

**Dates need a custom decoding strategy.** The server emits
`Date.toISOString()`, which always carries milliseconds, and
`JSONDecoder.DateDecodingStrategy.iso8601` *rejects* fractional seconds — using
it would fail on literally every message. `Coding.decoder` tries both formats.

**`Message.blocked` is on the wire but not in the zod schema**, and
`Server.role` is genuinely absent (not null) outside `/api/servers`. Both are
decoded defensively; see the comments in `Models.swift`.

**A block hides the person everywhere, at once, from `session.blocked`.** The
server enforces what it can (no new DMs, badges, pushes, mentions or stories)
but keeps a blocked author's rows in a shared channel so paging stays honest, and
a socket frame is never stamped per reader. So hiding is the client's job, and
`BlockedUsers` (an observable set on `SessionStore`, loaded at `.ready`, added to
optimistically on the tap) is what every list reads: the transcript
(`ChatModel.visibleMessages`, which also covers threads, group DMs and forum
posts, live frames included), the Conversas list and hub (`BlockRules.visible`),
story rings and the open viewer, forum lists, thread lists, Baú comments and
reply quotes. Blocking is offered on a message's long-press menu, on a profile,
in Friends and on a Baú post's or comment's menu; each sends a `surface` token
(`message`, `profile`, `friends`, `bau`) so the operators' log line says which.
Guideline 1.2; see `docs/CONTENT_SAFETY.md` §"Blocking a person tells the
operators". Not hidden on purpose: the member list and the voice roster (a
roster is who is in a place, not a feed).

**What a reader can report from the phone** (guideline 1.2: every kind of user
content, two taps). One sheet, `ReportSheet`, one set of reasons and one
"Report sent" confirmation, keyed on `ReportTarget`: a message (long-press
menu), a person (profile, members), a community (directory card), a story (the
viewer), a Baú post and a Baú comment. The Baú ones (`bau_post` / `bau_comment`,
id only) are the post card's ellipsis and the ellipsis on each comment, both
beside Block, hidden on your own words, and a locked (VIP) post offers Block
only because the server refuses to report words the reader cannot see. A Baú in
a community is filed to the instance queue (`docs/COMMUNITY_HOME.md` §"Reporting
a post or a comment"). Forum posts are chat messages in a thread, so they take
the message path. Pinned by `BauReportTests` (request shape) and
`BauReportUITests` (the flow, seeds its own server).

**`presence-update` uses `name`, every other payload uses `displayName`.** One
struct cannot serve both, hence `PresenceUser`.

**Two Swift names had to avoid SwiftUI's.** `Layout` and `Environment` are both
SwiftUI symbols; same-named types resolve to *those* at use sites and fail with
errors that do not mention shadowing at all. They are `Metrics` and `Backend`.

**Nothing on the launch path may wait indefinitely.** The splash has no
controls, so anything that hangs during `restore()` strands the app on a logo
with no way out — which shipped once, because `waitsForConnectivity` parks a
request until the network returns, bounded only by `timeoutIntervalForResource`
(seven days by default). Both clients now fail fast, and `restore()` additionally
carries a 12s deadline as a backstop. `LaunchResilienceUITests` bounds this on
*time*, not just on eventually arriving, so the backstop alone cannot satisfy it.

**Onboarding is gated on a stored flag, not on "is there a session".** A
restorable session does not mean the person has seen the product explained — and
with the dev bypass a session *always* restores, which would have made
onboarding unreachable and therefore untested. Signing out clears the flag,
which is how to see the intro again.

**First run V2 is the web's wizard, native** (`Sources/Onboarding`, web PR #786,
`docs/ONBOARDING.md`). Before sign-in: one welcome screen, or, when a link
stashed an invite, "You're invited to {server}" read from the unauthenticated
`GET /api/public/invites/:code`. After sign-in: the age gate is screen one of
the same shell (dots, mark), then "you" (name, photo presets or upload, the @
chip), then for a cold start the three doors (create, Discord template import,
invite) and "ready" with the invite link, share sheet and pastes
(`?ref=onboarding`). An invitee's is two screens and ends in the room with
confetti. Finishing or skipping stamps the shared `preferences.onboardedAt`, so
the web never asks again. The wizard runs only for an unstamped account that
just answered the age gate or has no server yet (iOS V1 never wrote the stamp,
so settled members are not asked again by an update). Walked end to end by
`FirstRunV2UITests` against a local server with fresh `PQP_DEV_USER` accounts;
the rules are pinned by `OnboardingV2Tests`.

## The look: today's app and the new pqp

There are two looks, and the account decides which. `appearance: "pqp"` in the
preferences on `GET /api/me` paints the new one (green lists, neutral reading
surfaces, Onest and Parkinsans, light and dark). Every other value, a value this
build has never heard of, and no value at all keep today's app, which is always
dark.

- **Where it lives.** `Design/Look.swift` has the look, the store and the UIKit
  part; `Design/Theme.swift` has every colour, font and size. A screen never asks
  which look is on: it uses `Palette`, `Typography` and `Metrics`, and each token
  answers for the look, light or dark, and page or green frame (`.appFrame`).
- **Fill and ink are different roles.** `Palette.signal` is lime *text*, which is
  dark green on a light page. A lime *fill* is `signalFill` with `onSignal` on
  it; the same goes for `dangerFill` and `onDanger`. Using `signal` as a fill
  looks right in dark and unreadable in light.
- **Following the account.** The look comes with the account at launch and every
  time the app comes forward. The last one is cached, so a launch does not flash.
- **The switch** is in Ajustes, under Aparência, only when `GET /api/fun/config`
  says `pqpLook: true` or the account already has the look. It sends only
  `appearance` and `theme`. A whole save of the other preferences leaves both
  out, so it cannot undo a look picked on the web.
- **Light, dark, system** is the account's `theme`. With no `theme`, the phone is
  dark, where the web follows the system: the app was dark-only until now.
- **Dark by design.** Jam, stories and the watch party stage stay dark in light
  (`pinnedDark`, `pinnedDarkScreen`). A new screen over a film needs the same.
- **Sheets** take their traits from the window, not from the view that opened
  them, so `LookChrome` puts the look on the window as well.
- **Type** scales with Dynamic Type. Rows that have a fixed height in today's app
  grow in the new one (`lookRowHeight`).
- **Forms.** Section titles and values on the right go in `FormQuiet` (or
  `Section(quiet:)`), notes in `FormNote`: the system's grey is too faint on the
  light page. Never set `foregroundStyle` on the whole form, it takes the lime
  and the red off the buttons.
- The fonts are in `Resources/Fonts`, both SIL OFL 1.1, with their licences.

`LookTests` holds today's palette to the value and every text pair of the new one
to 4.5:1. `danger` in dark and `success` in light are one step off the web's
colours for that reason.

## Attachments

Sending a photo is the server's three-step dance: mint a presigned PUT, send the
bytes **straight to storage**, then claim by putting the id on `message-create`.
There is no HTTP route that claims — the claim *is* the message.

An uploaded-but-unclaimed attachment is deliberately invisible, and `/url` 404s
for it. Worth knowing, because a test that stops after the PUT passes while the
feature is broken for anyone actually sending a photo; `AttachmentUploadTests`
covers the whole path and downloads the bytes back.

Images are re-encoded to JPEG on the way out. An iPhone stores HEIC, which a web
client cannot display — the other end of the conversation would see nothing.

Requires storage to be configured, so locally:

```bash
docker compose --profile storage up -d postgres minio minio-init
# then the S3_* block from docs/ATTACHMENTS.md in .env
```

Without it the app hides the attach button rather than failing on tap.

## Voice

Two transports, one screen. The server pins a room to `mesh` or `livekit` and
says which in `welcome.transport`; `VoiceTransportPlan` turns that into the
decision, and the two models (`VoiceModel` for channels, `CallModel` for DM
calls) hand the media to `VoiceClient` (the mesh) or `LiveKitVoiceClient` (the
SFU). Both produce the same `[VoicePeerState]` and `[String: PeerVideo]`, and
`VideoFeed` wraps whichever video track type arrived, so nothing above them
knows there are two. Pinned by `VoiceTransportTests`.

### LiveKit rooms

`join-voice-room` declares `transports: ["mesh", "livekit"]`. On a `livekit`
welcome the app builds no peer connections: it `POST`s `/api/voice/token` with
`{ voiceChannelId, peerId }`, connects a LiveKit `Room` (`client-sdk-swift`
2.16.0, pinned exact in `project.yml`) to the URL it gets back, publishes the
microphone with DTX and RED, and subscribes to remote audio, cameras and screen
shares. Participant identity is the peer id, so tracks are filed beside the
roster entry with the same id. Mute toggles the published track
(`setMicrophone(enabled:)`); deafen sets every remote track's playout volume to
zero through the same `RemoteAudioMixer` the mesh uses; speaker vs earpiece is
`AudioManager.shared.isSpeakerOutputPreferred`, and the SDK owns the
`AVAudioSession` configuration while a room is up. The mesh's own audio session
is released (`disconnectAll`) before the room connects, so the two WebRTC builds
never hold the session at once.

Failure is the web's: a token error, a connect refusal, or 45 s
(`sfuJoinTimeout`) without a connected room leaves the WS room and shows "Could
not reach the voice server, so you have not joined this call". Never a mesh
instead; see `docs/voice-backends.md` "One room, one transport".

**Screen share publishes on both transports.** The ReplayKit bridge is the
same on either: the extension writes NV12 over the App Group socket, and the
app hands the frames to the mesh's `RTCVideoSource` or, in a LiveKit room, to
a `BufferCapturer` track published as `Track.Source.ScreenShareVideo`. The
bridge is armed when the media is up, which on this transport is after the
room connects rather than at `welcome`. The publish waits for the *first
frame*, because the SDK resolves a buffer track's dimensions from what it
captures and a publish before that times out.

The SDK's own broadcast path (`LKSampleHandler`, `BroadcastScreenCapturer`)
is deliberately not used: it JPEG-encodes every frame in the extension and
decodes it in the app, inside a process iOS kills at about 50 MB, and it
would link LiveKit's WebRTC build into that process. Our bridge already
scales to 720 on the short side, clocks to 30 fps and allocates nothing per
frame. The SDK still *thinks* an extension is configured, because the bundle
ids match its convention, but nothing calls `setScreenShare(enabled:)`, so
`BroadcastManager` is never reached.

The share goes up with the web's ladder (`sfuScreenPlan` in `VideoQuality.swift`,
mirroring `screenSimulcastPlan` in `client/src/lib/video-quality.ts`): the
lower rungs declared as simulcast layers, the top capped by
`screenShareEncoding` rather than `encoding`, `maintainFramerate`, and the
large-room cap that holds an unchosen share at 720p past twenty people. So a
phone cannot put an uncapped 1080p30 stream in front of a watch party.
Pinned by `ScreenSharePlanTests`.

Not yet on LiveKit: the receive-side video quality ladder. Receiving shares,
with their audio, works.

**A share carries its sound on LiveKit, and only there.** The extension now
forwards ReplayKit's `.audioApp` buffers over the same socket (a second frame
kind, `"PQPA"`, wire version 2), converted to Int16 little-endian, at most two
channels, at the source rate, by `ScreenShareAudioConverter`, which reads the
buffer's own `AudioStreamBasicDescription` (big-endian, float and planar
included). In a LiveKit room the app hands them to
`AudioManager.shared.mixer.capture(appAudio:)`, which mixes them into the
microphone track (`ScreenShareAppAudio`); the gate is opened by
`LiveKitVoiceClient.startScreenShare` and shut on stop and disconnect. So the
far end hears the game as part of the presenter's voice, not as a separate
share track: no separate share volume, no "stop watching" for the sound.
While that sound is live, a self-mute keeps the track on and zeroes the
microphone in the mixer instead (`SfuMicrophoneRouting`), so muting to cough
does not take the game away from the room; a moderator's mute is never worked
around. The Android app does the same, through its audio device's buffer
callback. A mesh room stays picture only: Google's WebRTC build has no capture
hook short of replacing the whole audio device, and the presenter banner says
"Apresentando só a imagem, sem o som". **Unverified on hardware.**

**So a share on mesh asks for the voice server (2026-11-05).** A DM call and a
small server are mesh by policy, which made them the one place a phone's share
went out silent. A new share in a mesh room now sends `audioNeedsSfu: true` on
`set-sharing-screen` (`shareAudioNeedsSfu`, `RealtimeClient.sharingScreenFrame`),
and with the runtime flag `share_sound_promotion` on (default) the server moves
the room to LiveKit through its ordinary promotion. The `voice-transport-changed`
that follows is the one `followPromotion` already handles: the share is
republished on the SFU, which opens the sound gate. Refused (an operator's mesh
pin, a seat that could not follow, somebody else already sharing, the box's
budget), nothing changes and the banner keeps saying picture only. Builds up to
1.0.39 never send the field, so they behave exactly as before. Device QA owed:
the far end hears the game; the call does not drop during the move; and **the
far end does not hear its own voice echoed back**: ReplayKit's `.audioApp` may
include this app's own playback of the call, which is PR 1030's open item 5 and
is unverified.

**The share control follows SPEAK.** `welcome.self.canSpeak` (and the same
field on every roster entry) is the channel's SPEAK permission, which is the
screen and camera grant as well as the mic one. The control is hidden when it
is false, exactly as the web hides it, because the alternative is a person
starting a system broadcast and being answered with `screen-share-denied`. A
permission that is taken away mid-share arrives as a roster and stops the
bridge re-announcing.

### Mesh rooms

Full-mesh WebRTC, matching the server's default backend. The signalling relay is
the same `/ws` socket the chat uses; `VoiceClient` owns the peer connections.

**The politeness rule has to match `peer-connection-manager.ts` exactly.** There,
the peer whose id sorts *higher* is "impolite" and sends the initial offer.
Invert it and two peers either both offer (glare) or neither does (a silent
deadlock where everyone sits in `connecting` forever) — and it looks fine until
two *different* clients meet in one room, which is exactly the case no
single-client test covers.

Other things the mesh depends on:

- **ICE candidates are queued until a remote description exists.** They routinely
  arrive before the answer, and adding one early throws.
- **A `null` candidate is end-of-candidates**, not an error.
- **The delegate must be retained.** `RTCPeerConnectionFactory` does not hold it,
  so callbacks stop arriving mid-call if it is allowed to deallocate.
- **`RTCIceCandidate` is not `Sendable`** — its fields are copied out on the
  delegate's thread before crossing into the actor, which Swift 6 enforces.
- Audio uses `.playAndRecord` with mode `.voiceChat`, which is what turns on echo
  cancellation; `.playAndRecord` alone does neither that nor sensible routing.

Verified with **two simulators in one room**: both reached `connected`, which
exercises the real negotiation rather than one client talking to itself.

Speaking indicators come from polling each connection's `audioLevel` in the
WebRTC stats report every 300ms — there is no "is speaking" event to subscribe
to. Deafening silences remote tracks and forces the mic off, matching the web
client: being heard while hearing nothing is a trap rather than a feature. That
needs a reference to each remote track, which is why they are captured on
`didAdd stream` — WebRTC plays received audio automatically, so without one
there is no way to turn it off short of tearing the connection down.

**A peer can send more than one audio track.** Sharing a screen with its sound
publishes the machine's audio alongside the microphone, under the screen
capture's own stream id, which the web client has done since 2026-08-22. Remote
audio is therefore filed per peer *and per track* (`RemoteAudioMixer`, covered by
`RemoteAudioTests`). Keyed by peer alone, the second track overwrote the first
and took the only handle on the microphone with it: deafen then silenced the
screen and left the presenter's voice playing, and the per-person slider reached
half of what that person was sending. Neither logged anything.

### Cameras

Cameras work in a **server voice channel** as well as in a DM call, matching the
web client (PR #77). The mesh never cared which kind of room it was carrying:
`VoiceClient` publishes and classifies video identically either way, and until
now a voice channel simply had no button and no tiles. It filed every peer's
`cameraStreamId` correctly and drew nothing with the answer, so the app received
everyone's camera and showed none of them.

Turning one on is `VoiceModel.toggleCamera`, which is the same three calls
`CallModel` already made: publish, announce over `set-camera`, and (on the mesh
only) switch the audio session to `.videoChat`. A LiveKit room's audio session
belongs to the SDK, and the mesh's `RTCAudioSession` writing a mode into it is a
change nothing asked for. Faces take the space the speaker icon had when nobody
is sharing a screen, and a rail beside the screen when somebody is. Tapping your
own tile flips the camera, as on the DM stage.

**A camera that does not come on says so.** `VoiceClient.startCamera` used to
run `try? await capturer.startCapture(…)` and carry on regardless, so a capture
session that refused to open still produced a published track, a lit button and
a black tile at the far end, with nothing anywhere to read. It throws now
(`CameraFailure`), and four things guard the path:

- `CameraGate.act` resolves a tap against what is already running, so a second
  tap while the first start is still opening the device does nothing. Two
  `AVCaptureSession`s against one `AVCaptureDevice` is how neither of them ends
  up running, and it took only an impatient double tap.
- A failed start closes its own half-built capture, so the device is free for
  the next attempt rather than held by an object nobody has a reference to.
- `disconnectAll` **awaits** the capture stop. `AVCaptureDevice` is exclusive,
  and the next thing after a socket reconnect is a rejoin followed by somebody
  pressing the camera button again.
- `CameraFrameProbe` (mesh) and `LiveKitCameraFrameProbe` (SFU) count frames, and
  a watchdog reports a capture that started and delivered nothing after five
  seconds. Same shape and same reason as the silent-broadcast watchdog in
  `ScreenShareController`: iOS can interrupt a session the instant it opens and
  report it through neither API.

Copy for all four failures is in `CameraGate.swift`, pt-BR included. **None of
the AVFoundation half runs on a simulator**, which has no capture device at all.
`CameraGateTests` covers every decision around it; the capture itself needs a
device, and the sequence worth running is: camera on, camera off, camera on
again; camera on then background the app and come back; camera on while a
screen share is running; and camera on right after an API deploy has bounced
the socket.

### Quality

One picker, in Settings, governing **both** the camera and the screen share:
auto / 1080p / 720p / 480p / 360p, mirroring `client/src/lib/video-quality.ts`.
Device-local (`UserDefaults`, like the web's `LocalSettings`) rather than an
account preference, because what a phone can encode and what its uplink can carry
are facts about the phone. It applies live, to senders already on the wire.

**A label names a size, and a size is not a bitrate.** The web ladder shipped as
a `maxBitrate` and nothing else, and every rung below 1080p still arrived at the
far end as 1920x1080: a ceiling with nothing behind it does not make a smaller
picture, it makes the same picture worse. That was caught by eye and fixed in
PR #84. So every rung here also sets `scaleResolutionDownBy`, computed from the
source's own line count rather than hard-coded, because it is a divisor: a
constant 3 is 360p on a 1080-line source and 480p on a 1440-line one.

**Until now this client called `setParameters` nowhere at all.** No sender had a
bitrate ceiling, a frame rate, a size, or a degradation preference, on any track,
ever. That is almost certainly why a share documented as 720p was reported from a
phone arriving at roughly 360p: the default preference is `maintain-framerate`,
which means *shrink the picture* under pressure, and with no ceiling to reach for
there was nothing holding the encoder at the size it captured. Both senders now
state a ceiling, a frame rate and a size, and the screen's ceiling is split
across the room by `meshScreenBitrate` the way the web splits it, because a mesh
uploads one copy per peer.

Both roles ask for `maintain-framerate`. An earlier draft gave the screen
`maintain-resolution`, on the argument that a legible slideshow beats a smooth
blur; that argument assumed the 12 fps below, and Rafael's verdict on 12 fps was
"unusable". Under pressure the picture now gets smaller rather than stuttering,
which is what the web has always asked for too. The ladder is the lever: on a
link that cannot do 720p30, picking 480p buys a crisp 480p30.

`videoSource(forScreenCast:)` was considered and deliberately not used: it turns
the quality scaler off, but it also puts VP8 into `ScreenshareLayers`, whose base
temporal layer targets about 5 fps. See the comment in `startScreenShare`.

**The size ceiling is the real limit on the top rung.** The broadcast
extension packs at `ScreenShareWire.maxShortSide` (720 on the short side, the
Android rule; it was 1280 on the long side, which is 590x1280 on a modern
iPhone), for the memory reasons in that file's header, so 1080p and 720p send
the same picture with a different allowance behind it. Settings says so out loud. Raising it means
letting the extension read the choice out of the App Group, in a ~50 MB process,
on a path nobody has yet run on a phone.

### 30 fps

The wire ran at 12 fps until it was called unusable from a phone, which it is.
The old constant was defended on two grounds and neither survives contact.

"Screen content is mostly static" is a claim about the *average* frame, and the
average is what a codec already handles for free: a still page costs almost
nothing however often it is sampled. What a frame rate buys is the moments that
are not static, which is every moment anybody is scrolling, dragging, playing
something or moving a cursor. Sampling those at 12 Hz does not make them cheaper,
it makes them unreadable.

"Every frame is an encode per peer in a mesh" is true, and is an argument for a
governor rather than for this constant. The governor now exists:
`meshScreenBitrate` splits one upload budget across the room (5 Mbps to start,
and on the web moved by the measured uplink, `screen-upload-budget.ts`), so a crowded
call spends its budget on fewer bits per frame, which WebRTC decides continuously
and well, rather than on a frame rate chosen once by a number that could not see
the room. The web has run its screen at 30 since it had one
(`SCREEN_MAX_FRAMERATE`); this was never a considered difference between the
platforms, only an unexamined one.

**What 30 costs on the local bridge.** 720p NV12 is ~1.38 MB a frame, so the
socket carries ~41 MB/s rather than ~17. An iPhone's memory bandwidth is GB/s, so
the copy was never the wall; the walls are syscalls and buffers in flight inside
a ~50 MB process, and both are now addressed where they live:

- the extension **allocates nothing per frame**. `ScreenShareScaler` keeps its
  planes and hands them out in place, and the socket writes the header and the
  planes separately. The `Data` concatenation that used to sit between them cost
  two 1.38 MB copies a frame, which at 30 fps would be 83 MB/s of pure churn in
  the one process the OS kills rather than warns;
- send and receive buffers are raised to about one and a half frames, so a
  frame's write is usually one pass instead of hundreds of kernel round trips;
- the app reads 256 KB at a time instead of 64 KB, into a buffer it keeps: six
  syscalls a frame rather than twenty two;
- a frame is **dropped whole** when the socket is not writable at all, rather
  than parking ReplayKit's thread inside a write while more frames queue behind
  it. Dropped is not failed, and only failed tears the bridge down.

**Battery and thermals are the honest open question.** 720p30 is 27.6 Mpx/s of
encode *per peer*, so a four-way mesh asks the phone for four of those. Nobody
has run it on hardware, so there is no number to quote here. What can be said is
that the rungs trade against each other almost exactly: 720p12 was 11.1 Mpx/s and
480p30 is 12.3, so somebody who finds 720p30 too warm has a real answer in the
picker rather than a regression to report.

### Reading what is actually transmitted

`VideoSendReport` polls `outbound-rtp` on the live connections and Settings shows
it: the encoded size, the frame rate, the kbps, and `qualityLimitationReason`
(your connection / this phone / the encoder). **This is an instrument, not a
readout.** What a sender asks for and what its encoder produces are different
things, only the second reaches anybody, and every check that compared a request
against a request passed while the web ladder was broken. iOS could not say what
it transmitted at all, which is why "the iOS share arrives at 360p" had to be
reported by eye and could not be confirmed by anyone without a phone.

To settle it: join a call, share the screen or turn the camera on, open Settings,
read the Video section. Numbers well under the choice with "limited by your
connection" is bandwidth; under it with "limited by this phone" is the encoder
giving up on CPU; at the choice is the ladder working.

A **mesh** call survives a socket drop by being **rebuilt, not resumed**. The
server drops the voice peer when the socket closes and a reconnect mints a
*new* peer id, so the old mesh is unusable; `ready` tears everything down and
rejoins. A **LiveKit** call keeps its media: on an SFU deployment (read from
`GET /api/voice/backend` before joining) the join declares `resume: true`, the
`resumeToken` from `welcome` is presented on the rejoin, and when the next
`welcome` says `resumed` for the same peer id nothing is rebuilt. When the
server declines and mints a new id, media is reconnected once for that id.

### The socket that looked online and was not

`RealtimeClient` used `URLSessionConfiguration.timeoutIntervalForResource = 30`.
That is a ceiling on the *whole* resource load, and a WebSocket **is** the
resource — so URLSession timed out every socket thirty seconds after it opened.
The failure was invisible: frames already buffered kept arriving through the
pending `receive`, so presence, other people's messages and incoming call rings
all still worked, while every outgoing frame was dropped by the `.running` guard
in `send`. Answering a DM call therefore sat on "Connecting…" forever (the
`join-voice-room` never left the phone) and a message typed after half a minute
simply vanished.

Two things changed. A long-lived socket gets **no lifetime ceiling** — only an
idle timeout comfortably longer than the ping interval — and a send that cannot
leave now **reconnects instead of returning quietly**. This connection is the
only way the app can say anything, so a swallowed frame is a client that looks
online and does nothing.

### Watch party (audience)

Seatless HLS, not a LiveKit viewer. Open a `watch_party` channel; the film
plays above the transcript. Tap the picture for chrome (quality, jump to
live, collapse). The expand control presents a real `AVPlayerViewController`
fullscreen — landscape, film fills the screen, chat is not a column there.

If it plays for a few seconds and stops, that was Auto writing a 720 cap
*after* `play()` because `readyToPlay` was treated as already playing, so
ABR climbed and the short live window froze. The cap is applied before the
first `play()` now; see `docs/WATCH_PARTY.md` Native apps and
`WatchQualityRetune.hasStartedPlayback`.

If instead it plays and hitches on a **rhythm** (every ten to fifteen
seconds, indefinitely) while web viewers of the same party are clean, look
at the playlist before the app. `AVPlayer` treats a segment's URI as the
segment's identity, so a proxy that re-signs the same object into a new
presigned URL on every refresh makes every reload look like a playlist of
strangers and the player refetches its own buffer. That was the whole of the
2026-09-12 report and the fix is `segmentSigningTime` in
`server/src/voice/hls-playlist-proxy.ts`, not anything on the phone. hls.js
and Media3 key on the media sequence number, which is why only iOS showed it.

If it hitches on a rhythm that matches `LIVE_HLS_SEGMENT_SECONDS` instead
(every ~4 s when production runs 4 s segments), that is the same shape of
bug the Android sibling player hit the same day (see `docs/ANDROID.md`,
"A hardcoded live offset held the playhead on the tip"): `WatchQuality.swift`
used to write `configuredTimeOffsetFromLive` as a literal 6 s, three target
durations at the 2 s segments production ran when it was written, which
became 1.5 target durations — hugging the tip — the day the operator moved
to 4 s. Fixed by not writing a constant there at all: it is left unset, so
`AVPlayerItem` uses its own `recommendedTimeOffsetFromLive`, Apple's reading
of the actual playlist. `WatchLiveEdge.swift`'s own rejoin/jump math
(`liveTargetOffset`, `minRunway`, `jumpOffset`, `tipBehind`) takes the same
segment length, learned the same way, rather than a fixed number of seconds.
**Fullscreen was a one-way door in build 28.** Reported from a real phone on
2026-09-12: "pressing full screen freezes the app... can somehow zoom on the
image but everything is frozen. no playback. nothing reacts to presses other
than zoom." Two defects from #467/#468, both in the theater, both fixed in
build 30.

The chrome was never mounted. `WatchTheaterAnchor` read
`AVPlayerViewController.contentOverlayView` on a freshly allocated controller,
and that property is nil until the controller's view is loaded — nothing above
it loaded one. The `if let` fell through silently, so the `UIHostingController`
holding the cinema chrome was built and added to nothing. With
`showsPlaybackControls = false` that leaves a theater with **no controls at
all**: no play, no quality, and no X. The only recogniser still answering was
AVKit's own pinch-to-zoom, which is exactly what the report describes. The
chrome now goes on `controller.view` after `loadViewIfNeeded()`, and
`makeTheater` is split from the presentation so a test can assert the mounting
without a window (`WatchPartyTests.testTheTheaterMountsTheChromeThatIsTheWayBackOut`).

The picture froze because opening the theater *lowered* the quality ceiling.
`surfacePixels` is reported by `WatchVideoSurface`, and the surface is taken
out of the hierarchy for the whole of fullscreen, so the last size it ever
reported was the inline strip's. `applyQuality(trigger: .fullscreen)` is one
of only two writes allowed onto a *playing* item, so entering fullscreen wrote
a phone-strip `preferredMaximumResolution` onto a full screen: a rendition
switch on a live window, which is the freeze this page already warns about
twice. `toggleFullscreen` now supplies `WatchOrientation.screenPixels` first.
`testFullscreenAllowsTheTallestRungAgain` had been green the whole time — it
fed the pure rule a fullscreen rectangle the app never produced.

Two smaller ones alongside: the theater no longer takes a second
`AVPictureInPictureController` on the same player (the inline layer owns PiP),
and `WatchVideoSurface.dismantleUIView` releases the player on removal so one
`AVPlayer` is never rendering into two layers during the transition.

**Build 30 fixed the chrome and not the fullscreen.** The owner's build-30
screenshot shows the cinema chrome drawing correctly in the theater (LIVE,
the delay badge, the audience count, the X, the quality chip, AirPlay and a
green pause button) and none of it responding. Pinch-to-zoom still worked.
Two causes, both of them AVKit's controller, both fixed in build 31 by not
using it.

*Taps.* Dumping the hierarchy of a presented, laid-out `AVPlayerViewController`
with `showsPlaybackControls = false` shows its content view carrying **fifteen**
gesture recognisers, among them `AVTouchGestureRecognizer`,
`AVCenterTapGestureRecognizer`, `AVUserInteractionObserverGestureRecognizer`
and, by name, `AVExternalGestureRecognizerPreventer`. Hit testing was never
the problem: a tap does land on our hosting view, and a `hitTest` in the
simulator confirms it. AVKit simply outranks anything a caller adds, which is
why its own pinch kept working while every button of ours was inert. The
theater is a plain `UIHostingController` now (`WatchTheaterController`), so
there is no foreign gesture stack in it at all.

*The frozen picture.* Build 30's theater was a second render target: AVKit's
controller has an `AVPlayerLayer` of its own and it was handed the same
`AVPlayer` the strip's layer already held. An `AVPlayer` drives one layer at a
time and the loser keeps its last frame. Every measurement the app takes comes
off the PLAYER, so `timeControlStatus` said `.playing`, `isPlaying` was true,
the overlay drew a pause button, the delay badge counted and the stall watchdog
saw a moving playhead: nothing in the app could see it, because nothing
measures whether frames reach the screen. So the layer stopped belonging to a
SwiftUI view. `WatchPicture` owns one `AVPlayerLayer` per broadcast, is handed
the player once, and going fullscreen **moves** it (`addSubview` re-parents)
rather than building a second one. Only one of the two rectangles is ever
mounted, which is why the strip still draws a black 16:9 hole while the
theater is up.

**And build 31 still froze, because neither of those was THE bug.** Rotation
worked, no button responded, the stream paused. The cause is one property:
UIKit removes the presenting view controller's view from the window when a
`.fullScreen` presentation finishes. SwiftUI reads that as the whole of
`ChatView` going away and fires `onDisappear` on the watch stage, whose
`onDisappear` calls `tearDown()` and `model.close()`. So the film was paused
and the player dropped by our own code, the watchdog task was cancelled, and
every chrome button wrote into a `@State` box SwiftUI had stopped rendering,
the X included. Rotation kept working because rotation is UIKit's, not ours.

**Build 32 has no fullscreen button and presents nothing.** Fullscreen is the
phone: turn it on its side and the stage fills the screen, turn it back and
the transcript returns. It is the same view, the same `WatchPicture` layer and
the same overlay given a bigger frame, which is why the film does not blink on
the way in or out. `WatchStageView` lives in `ChatView`'s top safe-area inset,
so an inset as tall as the screen IS the screen. Landscape is unlocked only
while a party is live and the viewer has no seat (`WatchOrientation`, still
named enter/leaveTheater); the app is portrait everywhere else. Three presented
theaters failed in three different ways, and the fourth attempt was to stop
presenting.

**A shared screen turns too.** Tapping a screen share in a voice room or a DM
call opens `ScreenShareFullscreenView`, and that cover holds the landscape
unlock for as long as it is on screen. `WatchOrientation` keeps a set of
owners (`.watchParty`, `.screenShare(id)`), not a bool and not a counter: the
watch party calls `leaveTheater()` from several places that were never
balanced against an enter, and one stage letting go must not lock the other
back to portrait. `PqpApp` drops any stranded share claim once no share is
left anywhere, for the room or call ending with the cover up. The inline
stage in the room does not rotate; only the fullscreen does.

The lesson is the one on the pitfalls list: every source-text assertion about
the theater was green for both broken builds. The tests that replaced them run
the code — `testNothingInTheTheaterOutranksTheChromesOwnButtons` walks the
presented controller's gesture recognisers, and
`testGoingFullscreenMovesTheLayerInsteadOfMakingASecondOne` asserts the layer
never lets go of the player.

## Screen sharing

Receiving works and is verified. Receiving is the mesh's ordinary video path;
**sending needs a ReplayKit broadcast upload extension**, because that is the
only way iOS lets an app capture the system screen rather than its own window.

**The sending half is built and has never been run on a phone.** Read
**Device-only** below before repeating anything about it: what is settled is
that the code exists and is wired up, and that is a different claim from "it
works".

| Piece | Where |
|---|---|
| Extension (`gg.pqp.app.broadcast`) | `pqp/Broadcast/SampleHandler.swift` |
| Wire format, downscale, frame clock | `pqp/ScreenShare/ScreenShareWire.swift` |
| Socket, both ends | `pqp/ScreenShare/ScreenShareSocket.swift` |
| App-side receive → `CVPixelBuffer` | `Sources/Voice/ScreenShareReceiver.swift` |
| "Am I sharing" state machine | `Sources/Voice/ScreenShareController.swift` |
| Picker, share stage, fullscreen | `Sources/Voice/ScreenShareViews.swift` |

The extension is a **separate process**, and the WebRTC peer connections live in
the app, so frames cross an App Group (`group.gg.pqp.app`) over a **Unix domain
socket** carrying tightly packed NV12 at ≤720p / 30fps. The reasoning for both
choices is in the header comment of `ScreenShareWire.swift`; the short version is
that a socket gives ordering and backpressure for free and a failed write tells
the extension the app is gone, and that raw NV12 avoids an encode/decode round
trip across what is local memory.

### The control that did nothing (build 12)

Reported from a real phone against build 12: tapping Share did nothing at all.
Two faults in our own composition were found and fixed, both measured rather
than reasoned about, and both pinned by `ScreenSharePickerTests`:

- **Apple's button is not where its view is.** `RPSystemBroadcastPickerView`
  lays its single `UIButton` out at `(5, 5)` with the picker's *full* width and
  height. Inside 62x62 bounds that runs from 5 to 67, so the part that both
  hit-tests and overlaps the bounds is a 57x57 square in the bottom-right
  corner: the top and left five points of the circle we paint were dead, and a
  tap there reached the picker, which has no action. `alignHitTarget` now pins
  the button to the bounds on every layout pass, so what is painted and what is
  tappable are the same square.
- **The invisibility was one rounding step from killing the control.** UIKit
  refuses to hit-test a view at alpha 0.01 or below. The picker sat at
  `.opacity(0.02)` in SwiftUI, and SwiftUI's opacity *multiplies* down the tree,
  so `VoiceView` wrapping the control in `.opacity(0.4)` while the room was
  connecting produced 0.008 and a control that could not be touched at all. The
  alpha now lives on the `UIView` itself, where UIKit reads each view's own
  value and no ancestor can multiply it under the floor.

`VoiceView` also passes its 60pt size *into* the control rather than imposing it
with an outer `.frame`, so the circle, the picker and Apple's button are one
square by construction.

**What this does not settle.** Whether iOS then finds the extension and opens
its sheet is device-only. What can be said off-device is that the tap reaches
Apple's button (asserted on a grid, corners included), the `.appex` is embedded
with the bundle id `preferredExtension` names, its `NSExtensionPointIdentifier`
is `com.apple.broadcast-services-upload`, and its principal class resolves
(`_TtC12pqpBroadcast13SampleHandler` is in the binary).

**To settle it, on a phone:** join a voice channel, tap Share. Either the system
sheet appears, which means the picker and the extension are fine and anything
still wrong is downstream, or nothing appears, which means iOS is not finding
the extension and the next thing to check is the App Group on both App IDs.
If the sheet appears and Start Broadcast produces no picture within five
seconds, the app now says so rather than sitting there: a capture that begins
within fifteen seconds of a tap on our own control, and then sends no frame, is
reported. That window is what keeps AirPlay and the built-in screen recorder,
which also set `isCaptured`, from being blamed on us.

Things iOS makes awkward, and how they are handled:

- **Starting is the system's decision.** `RPSystemBroadcastPickerView` is the only
  door, and it must be tapped by the user — so the real control is laid over ours
  at an alpha UIKit still hit-tests, rather than reaching in for the private
  button. Nothing changes state until a frame actually arrives, so a picker that
  is opened and dismissed leaves no trace.
- **Stopping is the system's decision too**, from the status-bar indicator, and
  iOS tells the app *nothing* — frames simply stop. Going quiet is the only stop
  signal that exists, hence the two-second watchdog in `ScreenShareController`.
- **The socket path must fit `sockaddr_un`** (104 bytes). A device's App Group
  container path plus `s.sock` fits; the *simulator's* does not, which is one
  reason the share affordance hides itself there (`isAvailable == false`).

`-pqp.fakeScreenShare` feeds a synthetic moving pattern through the same publish
path, which is how the wire half is verified without a device: the far end must
see a stream id of `pqp-screen-…`, a roster with `sharingScreen: true`, and real
decoded frames.

**Device-only, and therefore unverified.** ReplayKit broadcast has no simulator
equivalent, so the extension itself, the App Group container socket, and the
`.left`/`.right` ↔ 90°/270° rotation mapping can only be confirmed on hardware.
Nobody has pointed a real iPhone at this yet.

What that leaves is a wiring check, not a result. All of this is true and none
of it is evidence the feature works:

- the extension target exists, is embedded in the app (`embed: true` in
  `project.yml`, without which the picker's sheet is empty), and declares
  `RPBroadcastProcessModeSampleBuffer`;
- both targets carry the `group.gg.pqp.app` App Group entitlement, which is the
  only filesystem they share and where the frame socket lives;
- the picker sets `preferredExtension` to `gg.pqp.app.broadcast`;
- `-pqp.fakeScreenShare` proves the *app-side* publish path end to end, which
  is the half after the socket.

The simulator cannot even be used to poke at it by hand: its App Group container
path does not fit `sockaddr_un`, so `isAvailable` is false there and the share
affordance hides itself.

**Do not write "iOS can share its screen" or "iOS cannot share its screen"
anywhere** — a blog post, `tools/support-bot/facts.md`, a release note — until
somebody has run a TestFlight build on a phone. Both sentences are currently
unsupported. It is cheap to settle: one build, one phone, thirty seconds.

Per-peer volume is done. Screen share receiving is done; screen share sending is
written for both transports and, as of build 12, reported broken from a phone
(see above). The LiveKit half has never run on a phone either: the app-side
publish path is exercised by `-pqp.fakeScreenShare`, and everything past the
socket is device-only.
Camera-in-voice-channels is done, and so is the camera and screen quality ladder
that the web got in PR #84. Neither has been seen on a phone yet: the picture a
quality choice produces exists only on a live connection, which is what
`VideoSendReport` and the Video section of Settings are for.

## Stories: the camera and the sources

The composer opens on the camera (`StoryCameraView`), the way Instagram's does.
It replaced `UIImagePickerController`, which could not show a progress ring,
flip on a double tap or hold a flash across a recording.

- **Tap the shutter for a photo, hold it for a video** up to 30 s with a ring
  that fills as it records. The tap/hold decision is `StoryShutterPress`, pure
  and tested; the recording starts under the finger at 0.35 s, not after it
  lifts. Past 30 s the recording ends on its own and the release that follows
  does not take a photo. Dragging up while holding zooms.
- **Front and back**, by the button or a double tap on the preview. Pinch to
  zoom (a phone with an ultra-wide lens shows 0.5x below 1x), tap to focus,
  flash off/on/auto (a torch while a video records; a white screen for a
  selfie, since the front camera has no flash).
- **The front camera is mirrored in the photo and the video**, to match the
  preview, as every selfie camera of a social app does it. It is one line,
  `connection.isVideoMirrored` in `StoryCaptureCore.applyOrientationAndMirroring`.
- **Gallery** is `PhotosPicker` (photos and videos, no library permission),
  **Files** is `fileImporter`. A video past 30 s opens `StoryTrimView`: a
  filmstrip of the clip and a window of exactly 30 s that slides along it, the
  chosen part looping above. Up to a second over is cut to the limit without
  asking, because a recording stops a frame or two late (the server accepts up
  to `STORY_MAX_PROBED_VIDEO_MS`, 31 s).
- **Permission states** are `StoryCameraAccess`: needs prompt, denied (offers
  Settings), restricted, no device, and "the camera is on in your call" (a
  device has one owner). Every one of them still offers the gallery and Files.
- **The microphone is asked for the first time somebody holds for a video**
  (`prepareForVideo`), never when the camera opens and never for a photo: a tap
  on the shutter needs only the camera, so it works with the microphone refused
  or never asked. If the sheet takes the finger with it, that hold records
  nothing and the next one does. A video with no microphone is silent and the
  badge says so.
- **In a call, videos are silent.** A capture session with a microphone input
  takes the audio session from WebRTC, so while `voice.holdsSeat` or a DM call
  is up the camera records without a mic input, and the recording badge says so.

The AVFoundation half (`StoryCaptureCore`) runs only on a phone. A simulator has
no capture device, so a debug build with `PQP_STORY_CAMERA=mock` swaps in
`MockStoryCameraEngine` (a moving gradient, a rendered photo, a real H.264 file
of the held length). It is compiled out of the choice on a release build.
`PQP_STORY_CAMERA_ACCESS=denied|restricted|undetermined` forces a permission
screen and `PQP_STORY_FIXTURE_VIDEO=<seconds>` feeds the composer a synthetic
clip, both debug only. `StoryCameraTests` covers the decisions, the scripted
camera and the trim export; `StoryCameraUITests` drives the whole flow on the
mock. **Owed: a pass on a real phone** (front/back flip, torch, pinch, hold to
record, the mic prompt, an interruption by a call).

## Stories: the editor and its layers

A shot or a picked file (and the Text and Call tabs, on a card background)
opens `StoryEditorView`: a 9:16 canvas with layers on it, over a dark page with
the tools in the corner, the way Instagram's is. A layer is DATA
(`StoryLayer`: id, x, y as 0..1 of the canvas, scale, rotation in radians, and
one of text / image / drawing / call / mention), never burned into the picture.

- **One gesture surface** (`StoryGestureSurface`, UIKit) owns every touch on the
  canvas. The first finger picks the topmost layer under it (hit-tested through
  the layer's own rotation and scale, `StoryCanvas.hit`), and that layer keeps
  the drag, the pinch and the twist, which run at the same time, until the last
  finger lifts. A pan is only recognised after the finger has moved, so the
  layer is looked for where the finger went DOWN, not where it is when the
  recogniser fires; a fast drag recognised late on the wrong spot was the first
  bug the UI test found. A pinch with the fingers beside a small line of text
  still scales the picked layer.
- **Snap and bin** (`StorySnap`, pure): the center lines pull within 7 pt with
  a light haptic once per entry, rotation sticks to 0 / 90 / 180 degrees within
  about 4, a bin appears while dragging and a drop on it deletes with a second
  haptic. Undo keeps the last 20 actions (a move is one action).
- **Text** (`StoryTextEditView`): five fonts, the twelve palette colors, none /
  solid / soft backgrounds, alignment, a size slider; a `UITextView` sized to
  its text so the box behind it hugs the words while typing. Tapping a text
  layer edits it. **Photos** come from `PhotosPicker` (re-encoded to 1440 px,
  no EXIF, at most 6), **drawing** is PencilKit (pen, marker, highlighter,
  eraser) exported as ONE transparent 810x1440 PNG. Layer order is creation
  order for every type, the drawing included: a new drawing goes on top, an
  existing one redrawn keeps its place. **Stickers**: the call (one per story, picked from the voice rooms of the
  servers you can post to, with who is in them now) and mentions (friends and the
  members of the server the composer opened from, up to 5, each once).
- **Posting**: `POST /api/stories` with `layers` (picture layers declare an
  upload, never a key) and `altText`, then each file is PUT to its
  `layerUploads` URL, then publish. The caption of a media story carries the text
  layers for builds that predate layers.
- **Shared layout.** Every size is a fraction of the canvas WIDTH, so a story
  looks the same on every platform. The numbers are the web's
  (`STORY_LAYOUT` / `STORY_TEXT_COLOR_HEX` in `packages/shared/src/stories.ts`)
  and `StoryLayersTests.testTheLayoutConstantsMatchTheSharedReference` pins
  them: text 0.08 x width x size, wrapping at 0.84 of the width, line height
  1.14; a photo 0.40 of the width; the call card 0.82; the mention pill's font
  0.05. A picture within 12% of 9:16 fills the canvas, anything else is shown
  whole over a blurred copy of itself (a video over black).
- VoiceOver: every layer is an element with its text as the label and actions
  for edit, move (four ways), bigger, smaller, bring to front and delete; a
  muted-sound toggle, a size slider and the trimmer are adjustable.

Tests: `StoryLayersTests` (decoding, lenient reads, encoding, geometry, snapping,
the editor's state), `StoryEditorUITests` (text card, drag and bin and undo,
tap to edit, photo with text and a call sticker, a mention, drawing, mute,
discard). **Owed: a pass on a real phone** for two-finger pinch and twist
together, the haptics, and PencilKit with a finger; the simulator drives single
finger gestures only.

## Stories: the viewer with layers, and the call sticker

`StoryViewer` draws the base and then every layer over it (`StoryStage.swift`),
on the same 9:16 canvas the editor used.

- **The author's canvas is never cropped**: it is the biggest 9:16 box that
  FITS the card (contain), centered, and what the card has left over (a tall phone
  has a little above and below) is filled by the base itself, blurred for a photo
  or a video and the background color for a card. The chrome sits over the canvas
  as it always has. Everything a layer is, is a fraction of the canvas, so it sits
  where the author put it, and the viewer and the editor share the same canvas
  rule (`StoryViewerLayersTests`).
- **Base**: a picture within 12% of 9:16 fills the canvas; any other photo is
  shown whole over a blurred copy of itself and a video over black. A text card
  is its background plus its text layers; a card from before layers keeps its
  one line in the middle.
- **Touches**: the layers sit above the tap zones, but only the call's door and a
  mention take touches; a tap on a title still goes to the next story. A mention
  opens that person's profile over the story, which pauses it.
- **VoiceOver** reads the story once, from `altText` (else the caption, else the
  card's text); the text and photo layers are hidden from it, the call sticker
  reads as one sentence (room, server, who is in, or that nobody is / it ended)
  and the mention is a button.
- **The call sticker** (`StoryCallStickerCard`): the room's name, the server's
  icon, up to three faces and a "+n", the count, a pulsing live dot (still under
  Reduce Motion) and "Entrar", which joins through the existing path. A call is
  `live` whenever the room exists and its author can still use it, so an empty
  room says "Ninguém na call agora" and keeps its door (there is no warning in
  the editor about the author being outside the room); a viewer without CONNECT
  sees it live with no door; a full room says so; `ended` ("A call acabou", no
  door) is only a deleted channel (it arrives with no name, and the card says
  "Call") or an author who lost CONNECT. No `call` from the server means the
  viewer cannot see the channel, and nothing is drawn. The same view is the editor's preview, so what
  you place is what is seen. Its live data is the story's own `call` (the server
  answers it at read time); the server's icon is read once from `GET
  /api/servers` when a story on screen has a call layer.
- A server that predates layers has no call layer; the old card keeps its place
  at the bottom of the viewer.

## Copy and pt-BR

All UI copy lives inline in Swift and is collected into
`pqp/Resources/Localizable.xcstrings`, which is **keyed on the English source
string**. Three checks cover it, and each sees something the other two cannot:

| Check | Where | Catches |
|---|---|---|
| Every catalogue key still has its pt-BR | `NoEmDashTests` | a translation orphaned by editing the English literal, which renames its key |
| Every English literal is *in* the catalogue | `Check localisation coverage` build phase (`Scripts/check-localization.py`) | copy that never reached the catalogue at all |
| The compiled bundle answers in Portuguese | `LocalizationCoverageTests`, `LocalizationUITests` | a catalogue that is in the repo and not in the app |

The middle one is the one with no Xcode equivalent, and it is why
`SWIFT_EMIT_LOC_STRINGS` is on: the compiler writes one `.stringsdata` per file
naming every localised literal it saw, which is the only authority on which
strings are copy. Nothing else can tell `Text("Hang up")` from `Text(name)`. It
found **126** untranslated strings the first time it ran, on an app whose
catalogue was 100% translated by the other measure: the whole Friends screen,
the whole DM call UI, threads, screen share and every audit-log phrase.

Two ways to be wrong, both silent before that phase existed:

- **A new literal with no catalogue entry.** `Text("Hang up")` falls back to its
  own key, so a Brazilian reader gets English and nothing anywhere says so. The
  build phase now fails with the file, the line and the string.
- **A translation that is never asked for.** `Text(someString)` is the
  *verbatim* initialiser, so a picker built from a `[(String, String)]` renders
  English however good the translation is. Four settings pickers and all
  nineteen audit-log phrases were in this state. The fix is `String(localized:)`
  at the point the literal is written, and the symptom to watch for is a
  catalogue key that no `.stringsdata` mentions.

Anything that is a value rather than words takes `Text(verbatim:)`: a reaction
count, a separator, an already-localised phrase being joined to another. Left as
`Text("\(count)")` it mints a catalogue key of `%lld` that no translator can do
anything with.

## Writing UI tests here

Three things this suite learned the hard way.

**Tests must be hermetic — which means cleaning up, not just seeding.** The
message-action tests originally ran against a shared channel, so every run added
to the same transcript; once it held eighteen messages *and an inline image* the
suite went from 20s to 223s and failed with "Timed out while evaluating UI
query". Seeding a fresh server per test fixed that and then reproduced it one
level up: nothing deleted them, so 24 servers accumulated and the *list* became
the slow screen. `TestSeed` now creates and deletes, and the suite is checked by
asserting the server count returns to zero after a run.

**Never poll `.value` in a loop.** Every XCUITest query snapshots the entire
accessibility tree. A 10Hz poll against a long transcript costs minutes — that
"fix" for a race made the test ten times slower and still failed.

**Screenshots find what assertions cannot.** Two separate bugs this session were
diagnosed from screenshots taken mid-run, not from failure messages: an app that
had crashed while its test still passed, and an edit race that surfaced as an
unrelated-looking assertion about a message body.

## UI test identifiers

Controls that tests drive carry an explicit `accessibilityIdentifier`
(`composer.input`, `composer.send`). This is not decoration: a SwiftUI
`TextField`'s accessibility label is its *placeholder*, which disappears the
moment the field has text — so a test that queries by `"Message"` silently stops
finding the composer exactly when it is mid-edit, and fails somewhere later with
an unrelated-looking assertion.

## Notifications (APNs)

Native pushes are the **second leg of the server's existing push feature**, not a
system of their own. `server/src/services/push.ts` decides *who* gets told —
mentions, replies, DMs and rings only, only when the person has no live socket
anywhere, respecting do-not-disturb and per-channel levels — and then fans out to
Web Push and APNs from one place (`deliverToUsers`). The iOS app re-decides none
of that.

Server env (all in `.env.example`); the leg is off entirely unless the first
three are set:

| Name | Notes |
|---|---|
| `APNS_KEY_ID`, `APNS_TEAM_ID` | from the auth key in the developer portal |
| `APNS_PRIVATE_KEY` | the PEM **contents** of the `.p8`, not a path. Literal `\n` between lines is accepted |
| `APNS_TOPIC` | the bundle id. Defaults to `gg.pqp.app` |
| `APNS_ENVIRONMENT` | `sandbox` or `production`. **Defaults to production**, which is right for TestFlight and the App Store; only a build run from Xcode needs `sandbox` |

The transport is `server/src/services/apns.ts`: an ES256 provider JWT cached 40
minutes, HTTP/2 to `api.push.apple.com` over one reused session, and no new
dependency (APNs bodies are plain JSON over TLS — there is no RFC 8291 payload
encryption to justify a library the way Web Push does). Calls go out as
`apns-push-type: alert`, priority 10, expiring with the 50s ring, collapsed on
the conversation id. **VoIP / PushKit is deliberately out of scope**: it would
let the app present the system call UI before the user touches anything, but it
needs a second push type, a `PKPushRegistry`, and CallKit reporting on every
single push or the OS kills the app.

On the device: permission is asked **once, after a real sign-in lands on
`.ready`**, behind an explainer sheet (`PushExplainerView`) — the system dialog
appears once per install and a refusal is permanent, so the timing is the
feature. The token is re-sent on **every** launch, because iOS may hand over a
different one (`registerIfAlreadyAuthorized`). A notification for the
conversation already on screen is listed but not banner-ed
(`PushPresentation.shouldInterrupt`, fed by `SessionStore.visibleChannelId`).
Tapping one routes through `DeepLink`, which parses the very same
`/app/dm/<id>` and `/app/server/<sid>/channel/<cid>` paths the server puts in the
payload and the web SPA parses in `client/src/lib/app-route.ts`.

Signing out unregisters the token first, while the call can still authenticate —
otherwise a shared phone keeps buzzing with the previous account's DMs.

### Checking a real push end to end

Simulators cannot receive APNs, so this needs a device.

1. `fly secrets list -a pqp-api` — confirm the four `APNS_*` names are present.
   A secret is only picked up by a **new** machine, so deploy after setting them.
2. `curl -s https://api.pqp.gg/api/push/config -H "Authorization: Bearer <token>"`
   → must answer `"apns": true`. False means the three required names are not all
   set, and nothing else below will work.
3. Install a TestFlight build on a device, sign in, accept the explainer, accept
   the system dialog. In the server log the registration is a plain
   `POST /api/push/subscriptions`; confirm the row exists with
   `SELECT platform, left(token, 8), created_at FROM push_subscriptions;`
4. **Force-quit the app** (swipe it away). A backgrounded app still holds its
   WebSocket, and a live socket is exactly what suppresses the push — this is the
   step that makes people think the feature is broken.
5. From another account, DM that user. The phone should show "pqp / New direct
   message" within a second or two. Tap it: the app opens on that conversation.
6. If nothing arrives, the log says which: `[apns] send failed (403
   InvalidProviderToken)` is the key/team id or the `.p8` contents; `[apns]
   pruning device token … 400 BadDeviceToken` is almost always
   `APNS_ENVIRONMENT` disagreeing with how the build was signed (Xcode build →
   `sandbox`, TestFlight → `production`); `TopicDisallowed` is `APNS_TOPIC` not
   matching the bundle id.
7. Then a ring: start a call to the same user. The push must arrive within the
   ring, and must **not** arrive a minute later — that expiry is what
   `apns-expiration` buys.

## Invite links

An invite is `https://pqp.gg/app/invite/<code>` — the same URL the web client
copies to the clipboard (`client/src/components/layout/invite-panel.tsx`).

Two ways it reaches the app:

- **Universal links.** `applinks:pqp.gg` in the entitlements (generated from
  `ios/project.yml`), plus
  `client/public/.well-known/apple-app-site-association` served by Cloudflare
  Pages (`_headers`: `application/json`, five minutes), which claims **two**
  paths: `/app/invite/*` and a jam song's `/app/server/*/channel/*/song/*`. Not
  `/*`, which would hijack every link on the site, and not the plain
  `/app/server/*/channel/*`: a channel can be a voice room or a watch party,
  which the app does not open from a link (`ChannelLinkLanding.serverOnly`), and
  a claimed link the app then drops is worse than the web opening it. Add a path
  to that file only when the app lands on it; `apple-app-site-association.test.ts`
  in `client/src/lib/` pins the list. Apple's CDN fetches that file, so a
  universal link cannot work until it is deployed, and a change is cached stale
  for about a day (a device picks it up after Apple's CDN does, and a build
  installed before then keeps the old list until it re-checks). It is a web
  deploy: client only, no API restart.
- **`pqp://invite/<code>`**, registered in `Info.plist`, for everywhere universal
  links do not fire. During development this is the only one that works:
  `xcrun simctl openurl booted "pqp://invite/ABC123"`.

Both land in `SessionStore.requestNavigation`. Signed in: join and navigate.
Not signed in: the code is stashed in `UserDefaults` (`PendingInvite`) — not a
property, because Clerk sign-in can hand off to a web flow and come back through
a relaunch — and consumed exactly once when the session reaches `.ready`.
Already a member is a success and just navigates (the server's insert is `ON
CONFLICT DO NOTHING` and burns no use); a refusal shows the server's own
sentence verbatim, because only it knows whether the code was expired, revoked,
exhausted or the user is banned.

An invite made in a call carries that voice channel: the join answers
`channelId`, only when this person may see and enter it, and the app opens that
channel's screen instead of the channel list, with a strip that says who is
inside and "Join the call" (`JoinedInvite`, `InvitedCallSlot`). It never joins
by itself. Without the field (an ordinary invite, an older server) or when the
channel is not in the list, the landing is the server, as before. Through first
run the strip takes the arrival toast's place; the confetti stays.

## Tests

The UI tests run against a **live local server** rather than mocks. That is the
point: a decode mismatch on one field name is the most likely thing to ship, and
a mocked test cannot see it. `testSendingAMessageEchoesBackFromTheServer` covers
the whole round trip — connect, auth, join, send, broadcast, render.

```bash
cd ios
xcodebuild -project pqp.xcodeproj -scheme pqp \
  -destination 'platform=iOS Simulator,name=iPhone 17 Pro' test
```

They will fail without the server running. That is intentional. The unit
target alone needs nothing (`-only-testing:pqpTests`, minus
`AttachmentUploadTests`, which wants the API and MinIO).

### A phantom missing-string error from a build you ran months ago

`Scripts/check-localization.py` compares the string catalogue against the
compiler's `.stringsdata`, and it reads **every architecture directory** under
`Objects-normal`, unioning the result. Nothing prunes a directory for an
architecture the current destination does not build.

So a derived-data folder that once built an `x86_64` simulator keeps that
architecture's `.stringsdata` forever. Build for an Apple Silicon simulator
today and only `arm64` is regenerated; the check still reads the stale
`x86_64` copy and reports errors from a version of the source that no longer
exists. The symptom is specific and very convincing:

```
CallModel.swift:252: error: "Could not start the camera." is user-facing copy
with no entry in Localizable.xcstrings
```

The string IS in the catalogue, and `CallModel.swift:252` is not even a string
literal any more. The line number belongs to the file as it was on the day of
the stale build.

Two tells: the reported line does not contain the string, and
`ls -la <derivedData>/Build/Intermediates.noindex/pqp.build/Debug-iphonesimulator/pqp.build/Objects-normal/`
shows one architecture dated months before the other. The fix is a fresh
`-derivedDataPath`, or deleting the stale architecture directory. Do not go
looking for the string: it is not missing.

## Your own data: export and deletion

**Account deletion is an App Store submission requirement, not a feature.**
Review Guideline 5.1.1(v): an app that supports account creation must let the
account be deleted from inside the app. Both rights live in the last section of
Settings (`Sources/Home/AccountDataViews.swift`), against the same endpoints the
web client uses.

- **Export** — `GET /api/me/export`. The bytes are written to a temp file and
  handed to the share sheet, because a phone has nowhere to "download" to. Same
  arrangement as the community export in Server settings; both go through
  `APIClient.rawGet`.
- **Deletion** — `DELETE /api/me`, with the account's own tag typed by hand.
  `AccountDeletion` mirrors `deleteConfirmationMatches` from `@pqp/shared`, so
  the button being enabled and the server accepting the request cannot drift
  apart. Three refusals matter: 400 (what was typed does not match), 409 with
  `code: "owned_servers"` (communities other people are still in, listed by name
  so the screen can say which), and 502 (the identity provider refused; nothing
  was deleted and retrying is safe). Afterwards the app calls
  `SessionStore.signOut`, which is the right local teardown even though there is
  no session left to end.

The UI test deletes a **throwaway** dev-bypass account rather than the shared
one. `PQP_DEV_USER=<suffix>` makes `DevTokenProvider` send
`dev-local-token:<suffix>`, which the server's bypass mints as a separate
identity; without that, running the suite would destroy the servers,
conversations and handle every other test reads. Debug-only, like
`PQP_API_OVERRIDE`.

## What App Review reads inside the bundle

Settings ends in an **About** section (`Sources/Home/AboutSection.swift`):
Terms of Service and Privacy Policy (the web's own pages, in the same in-app
Safari sheet as the sign-in line), "Contact us or report abuse"
(`mailto:contato@pqp.gg`, the one address the Terms name; there is no contact
page on the web, so the address is also printed in the row), and the version and
build. Guidelines 5.1.1(i) and 1.2. The sheet hangs on the screen's
`NavigationStack`, never on the section (see `YourDataSection`).

- **Privacy manifest.** `pqp/PrivacyInfo.xcprivacy` (app) and
  `pqp/Broadcast/PrivacyInfo.xcprivacy` (extension, declares nothing), wired in
  `project.yml`. No tracking, no tracking domains. The one required-reason API
  the code calls is `UserDefaults.standard` (`CA92.1`, our own defaults only);
  there is no file-timestamp, boot-time or disk-space call in `Sources/`,
  `Broadcast/` or `ScreenShare/` (`attributesOfItem` is read for `.size` only).
  The bundled SDKs (WebRTC, LiveKit, the Rust FFI) ship their own manifests.
  Collected data types follow the Privacy Policy's "What we collect": email
  (Clerk), name, user id, device id (push token), photos or videos, audio (voice
  notes), other user content (messages), feedback, coarse location (the
  country code, never an IP) and product interaction (the active-days record).
  All linked to the account, none used for tracking. Change it when the app
  starts calling a new required-reason API or collecting a new kind of data, and
  keep the App Store Connect nutrition label in step.
- **Local network.** `NSLocalNetworkUsageDescription` is set because WebRTC (the
  mesh and LiveKit alike) gathers host candidates and resolves mDNS ones, which
  is what makes iOS ask. `NSBonjourServices` is not needed: nothing browses or
  advertises a Bonjour service.
- **Background modes.** `audio` only. `voip` was removed in November 2026: it is
  for PushKit, `PKPushRegistry` is not wired (`docs/IOS_CALLKIT.md`), and the
  CallKit incoming call needs no background mode when it is reported from the
  live socket. Put it back in the same change that registers for VoIP pushes.

## The server list: unread, order, "Mandar um oi"

Four things the hub shares with the web rail (`ServerUnread.swift`, `HomeView.swift`):

- **Unread channel messages on each server.** A white pill on the tile's leading
  edge for any unread, and the lime `@N` (`MentionPill`, the channel rows' own)
  at its foot when somebody named you; on the Servidores tab a bold name and the
  same dot or pill. Muted servers and muted channels show nothing. The numbers
  come from `GET /api/servers/:id/unread`, hydrated by the hub (two at a time, muted
  servers skipped, fifteen at most, not repeated within a minute: the hub re-reads
  on every return from a channel), from the open server's own channel list (the
  authority while it is up, written to `SessionStore.serverUnread`), and from
  `channel-activity` frames for servers that are not open. **Leaving a chat now sends
  `leave-channel`** (`RealtimeClient.leave(channelId:)`, only if that channel is
  still the one held): the server does not send `channel-activity` for the channel a
  socket is joined to, and this client never left one, so after reading a channel
  every later message in it was swallowed (no badge in the list, none on the tile)
  until some other channel was opened.
- **A folded section that hides a mention** shows the lime `@N` instead of the white
  dot (the web draws a dot for both).
- **The list follows another device's order** (`server-order-update`). The phone's
  own saves carry a random `origin` so it skips their echo; a frame that arrives
  while a save is in the air only schedules a re-read when the saves drain
  (`ServerOrder.remoteAction`, the web's `server-order-saver.ts` rule).
- **"Mandar um oi"**: when somebody accepts a request this account sent
  (`FriendsDigest.newlyAccepted`, the web's `newlyAcceptedFriends`), a card offers
  to open the conversation, for twelve seconds.

Tests: `PhoneGapsTests`; UI journeys in `ServerUnreadUITests` and
`PhoneGapsUITests` (a local API and a second dev account, not run in CI).

## Jam: the wall and the song

A `jam` channel holds songs, each a stack of recorded stems (`docs/JAM.md`, the
wire contract in `packages/shared/src/jam.ts`). This build SEES, HEARS, REACTS
and RECORDS (audio only; "Gravar minha parte", see "Recording a part" below).
Code is in `Sources/Jam/`, tests in `JamContractTests`, `JamRulesTests`,
`JamEngineTests` and `JamRecordingTests`.

**Invisible without the flag.** `Channel.isJam` is deliberately not part of
`isListed`. The channel list draws a jam row only when
`GET /api/jam/config?serverId=` says `enabled` (`JamListModel`), and asks
nothing at all on a server that has no jam channel. Flag off, the list is
exactly what it was.

**The row** has the `music.note.list` glyph, the song count (first page, so a
full page reads `50+`) and an unread mark. A jam carries no messages and the
server has no per-person cursor for it, so "unread" is device-local: somebody
else's bump newer than the newest one this device saw when it last opened the
wall (`JamUnread`, `JamSeenStore`). It is kept out of `unread`, so it never
reaches the server tile's badge.

**The wall** is a mosaic (`JamMosaic`: dense first-fit on a 2 column grid, 4 on
a regular width, the newest or most active song is the only hero). The list
carries no media, no peaks and no names, so each tile reads its song's detail
once, lazily, three at a time (`JamPreview`): the mix's loudness for a coloured
tile's waveform, the people on it, and a poster frame from the first in-mix MP4
video. Filters are Tudo / Falta alguem (songs that want somebody, open ones
included) / Prontas.

**The engine** is one `AVAudioEngine` with one `AVAudioPlayerNode` per stem
(`JamEngine`). Stems are scheduled as file segments (streamed from disk, never
decoded whole) at a sample time relative to one host start, with the frames
computed in `JamAlignment`, the only place a track's numbers are arithmetic:
the stored file's FIRST sample sits at `offsetMs` and only
`audio[trimStart, length - trimEnd]` is heard, so a trim hides audio and never
moves it. That is how the web recorder writes a take (a count-in stays in the
file, hidden by `trimStartMs`) and how the web player plays it
(`planSegment`); the header of `jam.ts` words `offsetMs` as "the first PLAYED
sample", and following that wording put every web take `trimStartMs` early
(fixed 2026-11-10: two takes a count-in apart sounded seconds apart). The
transport's zero is the earliest heard sample, and a negative offset is not
special. `renderOffline` runs the same graph with no hardware, which is how
`JamEngineTests` proves, frame by frame, where each stem's first sample lands
(a negative offset and both trims, FLAC and WAV, 44.1 kHz against 48), and how
`JamWebTakeAlignmentTests` plays three takes made by the web's own FLAC encoder
with the recorder's numbers (count-in, head and tail trims, one at 44.1 kHz)
from the top, after a seek and for four minutes, and then live through the
hardware with a pause and a resume, tapping the mixer: every click within one
frame (48 kHz stems) or half a millisecond (the 44.1 kHz one).
Gain (0 to 2) times the person's slider goes through a one-band EQ's
`globalGain`, because a player node's volume stops at 1.

**Formats.** What AVFoundation opens, measured with an impulse at frame 24000
through `AVAudioFile` (iOS 27 simulator and macOS 27 agree): WAV, FLAC, AAC in
M4A/MP4 and Opus in Ogg land on frame 24000 exactly; MP3 lands 576 frames (12
ms) late, the same number the web engine measured in WebKit; **WebM does not
open at all**. The contract accepts `audio/webm`, so a stem recorded by a
Chromium `MediaRecorder` is silent on a phone: its row says "Ainda nao toca no
iPhone" and the others keep playing. Ogg Opus was only verified on iOS 27;
the deployment target is 17.

**Audio session.** `.playback` with the default mode, taken only when nothing
else owns the session, by the same rule the watch party, the Bau's video and
voice notes use (`BauPlaybackPolicy.audioPlan`): a call, or a recording
category, is left alone and the song plays through the call's session; the lock
screen is then left to the call. Leaving the song stops it. A route change
(headphones out) and an interruption pause it and keep the place.

**Video** stems are muted `AVPlayer`s started at the engine's host time plus
the output latency, and put back with a seek when they drift past 90 ms
(`JamVideoSync`). MP4 only.

### Covers and colours

`JamSongSummary.coverUrl` (a presigned GET, new on every read) is drawn on the
wall tile (picture under a shade, the old coloured tile until it lands or when
it never does) and as the song header. The identity of a picture is the SONG
plus the PATH of the address (`JamCoverKey`): the key inside it never changes
for one picture, a replaced cover is a new path, and the payload has no other
version. `JamCoverRef` compares by path, so a song frame that carries a fresh
signature changes nothing and redraws nothing. `JamCoverStore` keeps the
bytes on disk (48 MB) and a down-sampled bitmap in memory (32 MB), fetches once,
and leaves a failed key alone for a minute. The instrument colours are the
web's `--color-inst-*` tokens converted to sRGB (guitar yellow, bass blue,
drums orange, vocals pink, keys cyan, other lilac); `JamInstrumentColorTests`
reads `client/src/index.css` and fails when they drift.

### Editing a song and adjusting a take

Slice 1 of phone parity with the web's edit sheet and clip editor. Both are
client only: they use routes the server already has, with the web's rules.

**Edit a song** (`JamEditSongSheet`, `JamEditSongModel`, rules in
`JamEditRules.swift`). A pencil in the song's header and "Editar música" in its
menu, drawn only when `JamPermissions.canEditSong` says the viewer is the song's
author or a moderator AND `GET /api/jam/config` says the flag is on; the server
decides again on every write. The sheet edits the name, the artist and the
cover, under a live tile. Save sends only what changed, in the order
`PATCH /api/jam-songs/:id` (`artist: null` is an original; a title put back to
what it was is not a write), then the cover, and applies each answer to the song
as `jam-song-updated` does. The text is checked with the server's own rule
(`JamText`, the port of `jamTitleSchema` and `jamArtistSchema`: bidi controls
stripped, whitespace collapsed, something visible to read, UTF-16 length), so
Save is never offered for text the server refuses. The cover follows the web's
flow: a `PhotosPicker` photo is checked BEFORE anything is encoded (unreadable,
under 400 px a side), centre-cropped to a 1024 px square JPEG with ImageIO (a
48 MP original is never held whole; HEIC and the rest become JPEG), a ticket is
minted for exactly its byte count (`POST /api/jam-songs/:id/uploads`, kind
`cover`, the 4 MiB ceiling checked here first), the bytes `PUT` straight to
storage with a progress ring on the tile, and `PUT /api/jam-songs/:id/cover`
claims it only when Save is pressed, so closing the sheet leaves the old cover
and the server sweeps the unclaimed object. Removing a cover is a `DELETE`
(not gated by the flag on the server). Refusals are said in the web's words:
403 `jam_channels_off` ("Recording is paused on this server."), any other 403
("You cannot edit this song", and the song's permissions are read again because
they were wrong), 413, 503, 429, offline. Unlike the web there is no framing
step (the iPhone's avatar does not have one either): the crop is the centre.

**Adjust a take** (`JamAdjustSheet`, `JamClipEditorView`, `JamAdjustModel`, rules
in `JamTakeEditRules.swift`). "Adjust my recording" in the expanded lane, its
menu and an own take under "Other takes", for the take's AUTHOR alone (the
song's author and moderators do not nudge somebody else's take) and only with
the flag on. The take is a clip on the song's one timeline under the band's
waveform: drag an end to cut (the cut parts stay visible, on the quiet surface),
drag the middle to move it, "Move earlier" / "Move later" (a tap is 10 ms, a hold
repeats after 400 ms every 90 ms and speeds up to 50 then 100 ms), one volume
from 0 to 200 %, "Whole song" or "Just the start" zoom. Every number is the
web's (`jam-take-edit.ts`, `jam-clip.ts`), pinned by `JamTakeEditTests` against
values produced by running those two files: a cut keeps 500 ms audible, a nudge
is +/- 500 ms in whole milliseconds, gain is 0 to 2, and rounding is JavaScript's
`Math.round` (halves go up), so a take adjusted here and on the web asks the
server for the same thing. The offset follows the one reading of `offsetMs`
(PR #1595): the nudge changes `offsetMs`, the file's FIRST sample; a trim hides
audio and never moves it. Save sends `PATCH /api/jam-tracks/:id` with only the
fields that moved.

Heard at once, saved on Save. Every change goes to `JamSongModel.preview`: the
volume reaches the one-band EQ at once, the placement goes to `JamEngine.place`
(numbers only, the file and the player stay) and the song restarts at the same
moment of the SONG (the transport's zero is the earliest heard sample, which a
move can change), at most every 60 ms with a trailing apply so the last position
is always the one heard. A take that is out of the mix is put on for this phone
(`audition`) while its sheet is open. `JamSongModel.effective` is the one view of
a track the engine plays (stored, or previewed), so a reload during an
adjustment does not undo what the person is hearing, and an echo of a change this
phone already made does not restart the song (`JamEngine.holds`).

Reconciling with live frames (`JamAdjustDraft`, same rule as the web's
`TrackAdjust`): when the STORED numbers move (the same account changed the take on
the web, or the answer to this very save) the edits start over from them, unless
a save is out; a frame that moves nothing an edit can change (a vote, a label)
leaves the edits alone; a save that fails leaves them for another try. A take
deleted under the sheet leaves nothing to adjust. A swipe down cannot throw edits
away: the button reads "Voltar ao salvo" and says so.

**What stays on screen** (`JamSheetSupport.swift`). A refused Save is pinned under
the toolbar (`JamNoticeBar`), never at the end of a scroll view, and so is the
one-line note that the same account changed the take on another device; the
reason the edit sheet's Save is unavailable ("Give the song a name.") is pinned
above the keyboard; Reset lives in the adjuster's transport; all of them are
announced to VoiceOver when they appear. Close, "Back to saved" and a swipe down
on a sheet with unsaved work ask "Discard your changes?" (`jamGuardDismiss`:
SwiftUI's `interactiveDismissDisabled` refuses the swipe without telling anyone on
iOS 27, so a pan recognizer on the sheet's navigation bar hears the attempt). The
flag is read again when the app returns to the foreground and after a refused
write (`JamSongModel.refreshConfig`; a failed read is "do not know", never "off").
The song's playhead is drawn by each lane, so it is never over an expanded row's
controls. "Other takes" rows keep identity and vote on one line and let the
actions (Listen, Adjust, Put in the mix) flow as whole pills beneath, so no label
breaks mid-word and the vote is one column in every row, in either language, from
the smallest phone to the largest type.

**Design.** Opaque palette colours only (the band is thin muted bars, the heard
stretch is the instrument's colour, a cut is the raised surface with border
coloured bars, the song's start one lime line), the song screen's own cards,
pills and spring (`Animation.jam`), a handle that widens under a finger and a
cover that lands with a small pop, none of it under Reduce Motion. Every target
is 44 pt, type scales with Dynamic Type (`JamFont`), the handles and the middle
are adjustable elements for VoiceOver (swipe up or down; 50 ms for an end, 10 ms
for the middle) and the people's text goes through `JamBidi`.

**Not verified here:** a physical device (the simulator has no real latency and
its mic is the Mac's, so the DRAG feel, haptics and the audible result on
AirPods are for a phone), and Android, which has neither yet.

The "Not here" list below still says "trimming": that is the studio's review,
which only nudges; a POSTED take can be cut and re-volumed from this adjuster.

### Recording a part

From a song, "Gravar minha parte"; from the wall, "Gravar uma música" (a name
and who may join, then the same studio; the song is made when the first take is
SENT, and deleted again with `?ifEmpty=true` if the studio made it and left).
Setup (what you play, the band's lanes and "Ouvir a banda", the headphones
card, count-in), count-in, recording over the band's lanes with a large clock,
review (the take plays with the band; nudge it earlier or later in 5 ms steps,
held buttons repeat faster; record again) and send. Flow and wording follow the
web studio. Files: `JamRecordModel` (the order of things), `JamRecorder` (the
audio), `JamRecordingRules` and `JamLatency` (the arithmetic, pure),
`JamStudioView` / `JamStudioParts` (screens).

**One engine, one clock.** The band (`JamEngine`), the count-in (one buffer,
a click per beat) and the microphone's tap live on ONE `AVAudioEngine`, and
every start is a host time: the count-in at T0, the band at H0 = T0 + count-in,
the first captured sample stamped Hc by the tap. The take is placed at
`from + (Hc - H0) - L` where `from` is the song time the band started from (its
earliest heard sample) and `L` the round trip; the file's first sample is
`offsetMs` (a whole millisecond, reached by dropping fewer than one ms of
leading samples), the count-in stays in the file and `trimStartMs = from -
offsetMs` hides it, exactly what the web writes. A recorder lives for one take:
the engine that recorded has its input node in the graph, so review and the
band preview use a fresh one that never opens the microphone. The tap is
installed from a NONISOLATED function (`JamCaptureSink.install`): a closure
written in a main-actor method is main-actor isolated and AVAudioEngine runs it
on its own queue, where Swift traps (the first build crashed on the first
buffer).

**Latency.** `L` is, best first: a calibration for this audio ROUTE (input and
output UIDs and the sample rate, stored in `UserDefaults`), by loopback (sweeps
found in the capture by cross-correlation, to a fraction of a millisecond) or by
tapping along (wired headphones, where the microphone cannot hear the output);
otherwise `AVAudioSession.outputLatency + inputLatency` (10 ms input assumed
when the session reports under a millisecond), labelled low confidence. A
stored calibration goes stale when the reported output latency moves more than
8 ms under the same route. The sheet is "Fone ajustado · 33 ms" when measured.

**Upload.** FLAC, 16-bit mono at the capture rate (`audio/flac`, in the
contract's allowed list; lossless, so the server moves nothing), the same file
that is heard in review. `POST uploads` (kind `audio`), `PUT` to the bucket with
the exact `Content-Type` and the file's length, `POST tracks` (idempotent on
`audioUploadId`; a retry reuses the ticket and the stored file). Fields:
`offsetMs` (with the nudge), whole-ms `trimStartMs`, `trimEndMs 0`, `durationMs`,
`gain 1`, 400 peaks, `videoUploadId null`. Not here: the camera, replacing the
viewer's old take in the mix, trimming and volume in review.

**Audio session.** `.playAndRecord`, mode `.default` (never voice chat: voice
processing would thin an instrument and duck the band), `.defaultToSpeaker`,
`.allowBluetoothA2DP` (not the hands-free profile), 48 kHz and a 5 ms buffer
asked for, the previous category put back on close. While a call holds the
session the studio does not record: "Sai da call pra gravar" (`JamRecordingGate`,
the voice notes' rule). The route card warns about the speaker (the band leaks
into the microphone) and about Bluetooth (100 to 300 ms that move), and allows
recording anyway. A call, a route change (headphones out, a device joined), a
lost microphone or a full disk stops the take and KEEPS what was captured when
there is something to hear (a second and not silence); closing asks first while
a take exists; a song deleted while a take waits offers "send as a new song".
Microphone permission denied says so and opens Settings.

**What only a device can say.** The simulator has no real latency (it reports
none, and its microphone is the Mac's), so what is proved is everything above
the hardware: `JamRecordingPlacementTests` builds takes from synthetic captures
(a perfect player, N ms into the song, L ms of round trip, 44.1 and 48 kHz, with
and without a count-in, a band that starts at 500 ms) with the real builder and
checks them by the web's own formula and through this engine rendered offline,
to one frame. Not provable without a phone: what stamp the hardware gives the
tap's first buffer, whether `outputLatency + inputLatency` is the round trip on
a given route (the calibration exists because it often is not), Bluetooth,
the speaker's acoustics. Checklist for a device: record over a click track with
wired headphones before and after "Calibrar" and check the take against the
band on the web; repeat with the speaker and with AirPods (expect the warning
and a take that needs a nudge); take a call mid-take; pull the headphones mid-take.

**Scrub, mute and solo in the studio** (`JamListenRules.swift`, `JamStudioLanes`).
Before a take and in the review the lanes can be scrubbed (a tap, a sideways
drag, or the slim bar by the clock) and every lane has a 44 pt speaker button:
tap mutes it, long-press hears only that lane (VoiceOver: the default action and
a named one). The take is a lane too, so the band can be muted to hear the take
and the take to hear the band. All of it is local listening (a player node's
volume, `JamEngine.setAudible`, and the recorder's band while recording) and
never changes the recorded file or what is sent; the one-line "Só pra ti ouvir"
note shows until the studio has been closed once with lanes on screen. A scrub
while playing pauses the engine while the finger moves and goes on from where it
lets go; recording always starts from the beginning of the song. A drag that
starts up or down is refused at the recogniser (`JamHorizontalTouchSurface`), so
the setup screen still scrolls from the lanes. Differences from the web studio
(`jam-studio.tsx`): the web mutes only the band, has no solo in the studio and
scrubs only on its ruler (its transport slider is off), and its speaker is an
"M". The wording is the web's (`jam.lane.*`). iOS has no `es` localisation, so
Spanish speakers get the English source.

**Video from the studio** (behind the runtime flag `jam_phone_video`, served as `phoneVideo`
on `GET /api/jam/config`; `docs/JAM_PHONE_VIDEO.md` has the numbers, the sync design and the
device test). Before a take the person chooses "Só áudio" (default) or "Áudio e vídeo"; the
camera is asked only for video, with a self-view, a flip button, a self-view that stays in the
corner while recording, the picture in the review in sync with the band, "Mandar só o áudio", and
the upload as a second ticket with `videoUploadId` on the claim (and `publicConsent` on a public
jam). A refused permission or a camera that will not open falls back to sound with a line, and a
picture the server refuses goes without it. Code: `JamVideoRules`, `JamVideoWriter`,
`JamVideoCapture`. `NSCameraUsageDescription` now says Jam, and is localised in
`Resources/InfoPlist.xcstrings`. A DEBUG launch argument, `-pqp.fakeJamCamera`, feeds the same
pipeline from a drawn feed on the simulator, which has no camera.

**A song link opens in the app.** `JamLinks.song` builds the web's own route,
`/app/server/<server>/channel/<jam channel>/song/<song>` (shaped like the forum's
`/post/` link), and `DeepLink` parses the same string into
`DeepLinkTarget.jamSong`, from a `pqp://server/<s>/channel/<c>/song/<id>` URL, a
universal link, a push `path` and a tap on a same-instance link in a message
(`BauShare.inAppTarget`). The shell lands on the server's channel list, the jam's
wall on top of it and the song on top of that: `HomeView.openJamSong` finds the
jam in the server's channels, and `JamWallView` reads the song once the wall is
up (`initialSongId`) and opens it only when it belongs to that jam
(`JamSongLinkRules.belongs`). Android does the same (`DeepLinkTarget.JamSong`).
A song that cannot open never leaves a blank screen: a server this account is not
in, a jam it cannot see, a song that was deleted or that lives in another jam all
end in the "Can't open that link" alert with a sentence
(`JamSongLinkMessage.unavailable`), on the wall or on the server; a failed read
says to try again.

**The alert waits for the stack to stop moving.** The song read can fail faster
than the push into the wall finishes, and an alert raised in that window is
presented by the shell's root, which makes UIKit drop the push: the person ended
on the channel list with the wall nowhere in the stack, or on the wall, depending
on whether the read beat the animation. Every "could not land" sentence now goes
through `NavigationSettle.untilIdle()` (it reads
`UINavigationController.transitionCoordinator` twice, a beat apart, with a two
second safety cap) before it sets `SessionStore.linkError`, so the person always
ends on the screen the link got to, the wall, with the alert above it. A slow
read needs no wait and behaves as it did.

**A link before the person is in the app** (at the age question, or in the
first-run wizard) is held the way an invite is, and every kind of link, the song
among them, is replayed as soon as the shell exists: `SessionStore.requestNavigation`
keeps the place in `navigationRequest`, and `HomeView` follows it behind the
wizard, so one that lands is under it when it closes. Only an invite is stashed
in `UserDefaults` (it has to survive a sign-in that leaves the app). What used
to differ for the song was its failure: a brand-new account is in none of the
servers a link points at, and the "not available" alert came up over "How should
people see you?". `LinkAlertRules.isPresented` holds that alert until the wizard
is closed and it is said over the hub; a server, channel or message link that
cannot land is still silent, as it was.

**A plain jam channel link** (`/app/server/<s>/channel/<jam>`) opens the jam's
wall with no song on top, as the web does (`ChannelLinkLanding.jamWall`,
`HomeView.openChannel`). A voice room or watch party link lands on the server's
channel list instead of doing nothing; Android stops there for a jam too (its
channel push opens text, forum and voice only), so the wall from a plain link is
the web's and iOS's behaviour.

**Universal links for songs.** The apple-app-site-association file now claims
the song path (see "Invite links"). It cannot be proven on a simulator against a
local host: iOS fetches the file through Apple's CDN for the real domain, so the
check that remains is on a phone with the build installed, after the file is
live and Apple has refreshed it: tap a song link in Messages or Notes and it
should open the app, long-press shows "Open in pqp".

**Take notices** (phone parity slice 2; the web's PR #1775, `docs/JAM_PUBLIC.md`
"Telling the starter"). The server tells a song's STARTER when somebody outside
sent a part, and tells the SENDER when it went in or was declined. The phone reads
all of it from the session's `JamPublicStore` (`SessionStore.jamPublic`, fed by the
socket for the whole session, empty and silent while `GET /api/jam-public/config`
says public jam is off; a 404 or 403 is off, any other failure is "do not know" and
keeps what is held):

- **Wire** (`JamPublicModels.swift`, `JamPublicAPI.swift`): `GET
  /api/jam-public/inbox` (the outside takes waiting, the state), `GET
  /api/jam-public/notices` (the durable items, empty while `jam_take_notices` is
  off: the flag is the server's to state, the phone has no copy of it), `POST
  .../notices/ack`, and the two frames, `jam-public-notice` (kind `take` is the
  starter's nudge; an unknown kind reads as `consent`, never as a take) and
  `jam-take-decision`. Both are `RealtimeEvent.jamPublic`, decoded before the shared
  envelope, a frame this build cannot read dropped. Every frame, a reconnect and
  every opened wall or song only READ AGAIN; a read asked for while one is out runs
  once more when it ends.
- **The push path** `/app/jam/<songId>` is `DeepLinkTarget.publicJam` (a UUID only:
  `/app/jam/new` and `/mine` are web screens). It names no server and no channel, so
  `HomeView.openPublicJam` asks `GET /api/jam-songs/:id` where the song lives and lands
  it as a `jamSong` (same wall, same failure rules as #1771: every failure goes through
  `reportLinkFailure`, so it ends on the screen the link got to with the alert above
  it, never mid-transition and never over the first-run wizard). What the phone cannot
  open is a public jam it has no channel for (a standalone one, or another server's):
  the sentence then says "This is a public jam, and public jams open on the web for
  now" when `GET /api/jam-public/songs/:id` confirms it is public, and "not available"
  otherwise (the alert is titled "Essa jam abre no site" and has "Abrir no site" next
  to OK, which opens the public page in the in-app browser). A jam link the app cannot
  open at all (`pqp://jam/not-a-uuid`, `/jam/`, `/jam/new`, `/jam/mine`) is
  `DeepLinkTarget.jamLinkUnsupported`, the same alert with its own sentence. A jam link
  does not touch the stack until it is KNOWN to land (`commitJamPlace`), so one that fails
  while the person is inside a song leaves them on that song. **`/app/jam/*` is deliberately NOT in the apple-app-site-association
  file**: the pattern would capture `/app/jam/new`, `/mine` and every public jam the app
  cannot open, and a claimed link the app then drops is worse than the web opening it
  (the song path `/app/server/*/channel/*/song/*` stays the only jam claim). The push
  tap itself is `PushPresentation`/`requestNavigation`, so it reaches this code.
- **The starter's answer** (`JamRequestsView`, top of the song, above the stage):
  "N partes esperando tua resposta", the waiting parts first, each with "Ouvir com a
  banda" (the lane audition: in place of the same instrument, the band playing),
  "Aceitar" (`PATCH inMix: true`; says what the public sees now and offers "Desfazer"
  for 8 seconds, which is `PATCH inMix: false` on the same take) and "Recusar" (a
  confirmation first, then `DELETE`; no undo, the API cannot bring a take back). A
  waiting part is a QUESTION: it is out of "Other takes", out of the chips, and does
  not fill what the song asks for (the server stopped counting it in #1775). A refusal
  from the server is a `JamNoticeBar` next to the buttons, on screen and announced.
- **The wall**: a row "N partes esperando tua resposta" with "Ver" (one song opens it,
  several ask which in a sheet) and a pill "N esperando" on each tile, both read from
  the inbox, so they stay with `jam_take_notices` off.
- **The card** (`JamTakeNoticeCard`): one at a time, the newest first with "Mais N
  esperando depois dessa", no timer (it stays until it is answered, like the web's), a
  44 pt X that spends it. It sits IN THE FLOW at the top of each hub root, below the
  navigation bar (a `safeAreaInset`), never as an overlay: an overlay covered the server
  rail, the "+" and, in a chat, the back button and the title, and at the largest
  type size the whole rail. Pushed screens do not show it (it is durable, and it is
  there when the person comes back to the hub); it is also held while a jam wall or song
  is open. The song, not the tap, spends it: "Ver e responder" only asks for the
  song, and `JamSongView` spends the song's notices once it has been on screen
  (a link that fails to land leaves the card to tap again). For a song this account has
  no channel for (a sender's, a standalone jam) the button is "Abrir no site" and opens
  the public page in the in-app browser, which also spends the card; the probe is the
  same `locatePublicJam` a link uses. With the notices flag off a live `take` frame the
  server wrote no item for is a local card that is never sent back, and one kept
  until a read that succeeded in full has judged it.
- **Not on the phone, because public jam is not**: the sender of an outside part has no
  channel for the song, so "Ver a música" on their "tua parte entrou" card ends in the
  "opens on the web" sentence; a starter of a standalone public jam (no Jam channel)
  gets the card and the sentence, and no wall to hold the marker; "Tuas músicas"
  (`/app/jam/mine`), the studio's after-send copy about how the sender hears back, and
  the consent card for a part of yours that went public are web only.

**Opening a song after the wall's push.** A link's song is the SECOND push (the wall is
the first) and UIKit drops a push that starts while another is sliding in, which
showed up twice in QA as a link that left the wall with no song and no alert. The wall
now waits for `NavigationSettle.untilIdle()` before pushing the song, waits again, and
when `JamSongView` has not held the cards by then (it is not on top) pushes it once
more (`JamSongOpenRule`: one retry, never more). 20 `openurl` runs after cancelling a
search, 20 from a chat and 20 song to song inside a voice call: 60 of 60.

**The starter's block, in numbers.** Past three waiting parts the block shows two and
"Ver todas (N)" so the song stays on the first screen (a part whose answer failed is
never folded away). A refusal is shown on the part's own row. An answer on a part that
no longer exists (a 404) says "Essa parte não existe mais" as an answer of its own, and
the whole song is read again so no chip, lane or "Other takes" row is left. "Recusar" asks
by naming the part and the sender, in an alert with an explicit "Cancelar" (a
confirmation dialog anchored to a button is a popover without one).

**Share a song.** A song whose publication is `live` (`GET /api/jam-songs/:id/public`,
read when the song opens; "do not know" is "not public") offers "Compartilhar a música"
and "Copiar link público" in the song's menu, with the web's "chama a galera" rules
(`JamShare`, `client/src/lib/jam-share-text.ts`): the message asks for what the song
still misses (`jamStillNeeds`: wanted, minus in the band, minus what the SHARER sent
that waits for the starter, which the message also says), and the link is the song's
public page, `jam.pqp.gg/m/<id>?ref=share` on the hosted app and `<origin>/jam/m/<id>` on any
other deployment (`JamPublicBase`, the web's `jamPublicSongLink` rule, from the app's
configured web origin and not a host written in a screen), never an `/app/...` address. The
share sheet gets the message and the link as ONE string, the way the web composes it
for WhatsApp. A song that is not public keeps today's menu: "Copiar link" and "Compartilhar
link" with the channel permalink. Not here: sharing into a chat of the same server
("Mandar no chat") and the playable song card the web draws in a chat from that link.

**Search.** The wall has a search field (`.searchable`): the server matches title and
artist, accent- and case-blind (`GET /api/channels/:id/jam-songs?q=`), asked once two
letters have stayed still for 180 ms, the answer for words that are no longer the words
dropped; a failure is its OWN state (not "no song found", which says something about the jam
that a lost connection cannot): "Não deu pra buscar agora" with "Tentar de novo", announced,
and what was on screen stays under it. While a search is up, any song created or edited is
asked again (debounced), so a song that newly matches appears without a keystroke. Rows
carry the "N esperando" pill and the waiting text in their VoiceOver label, like tiles. The results are a list of rows in place of the mosaic
(the web's palette shows 6, the wall shows a page of 25). Not here: reporting a part.

**The record button** chooses its label by the width there is (`ViewThatFits`: the whole
sentence, then "Gravar", then the icon), not by type size, so it is never cut mid-word
at any phone width.

**Not here.** Recording a camera, replacing the viewer's old take in the mix,
trimming, comments, Spanish (the app ships en and pt-BR only).

## Activities (apps in a channel)

The web's apps platform (`docs/APPS.md`: a sandboxed bundle somebody starts in a
text or voice channel and others join) on the phone. **Invisible unless the
server says so:** nothing is drawn or asked until `GET /api/apps/config?serverId=`
answers `enabled` with an apps origin and at least one app this build can show or
run (`LauncherRules.offersEntry`). Code: `ios/pqp/Sources/Apps/`.

| File | Role |
|---|---|
| `AppsModels.swift` | the config, the session summary and the six frames (`channel-app`, `app-session`, `app-state`, `app-event`, `app-ended`, `app-error`), decoded leniently |
| `AppsStore.swift` | the one source of truth for "an activity runs in this channel": fed by `GET /api/servers/:id/app-sessions` on open and on every reconnect, and by the frames; a frame that lands during a read wins over the read |
| `AppsRules.swift` | pure rules: what a phone may do with an app, the launcher's reasons, the strip's states |
| `AppBridge.swift` | the phone's half of the sandbox message API v1, ported from `bridge-host.ts` (strict parsing, manifest caps on the MERGED state, token buckets, participants built from scratch) |
| `AppFrameController.swift` | the `WKWebView` and its isolation |
| `ActivityRunner.swift` | one seat: join, resume on a new socket, state patches answered by the next `app-state`, leave |
| `ActivitiesChannelModel.swift`, `ActivitiesHost.swift` | per channel: strip, toolbar entry, launcher, consent sheet, pane |

**The isolation, which is the point.** The bundle runs as `<iframe sandbox="allow-scripts" allow="" referrerpolicy="no-referrer">` inside a wrapper document loaded with the pqp web origin as its base URL (what the bundle's `frame-ancestors` names) and a NON-persistent data store. The wrapper has no script of the page's world: the only code is a relay injected into an ISOLATED `WKContentWorld`, where the native message handler is registered, so the app's own scripts cannot see the handler, the port or the wrapper (`ActivitiesFrameIsolationTests` serves a hostile page and fails if the handler is registered in the page world instead, which was checked). The relay answers `app-hello` only from the frame's own window, hands over one `MessageChannel` port, and carries its messages to Swift as JSON text. Swift is the host. Navigation is decided natively: the wrapper loads once, the frame loads its entry once, a second load of the frame is cancelled and the frame removed (`frame-navigated`), popups are refused, no `hello` in 20 s removes it (`timeout`). The apps origin's own `Content-Security-Policy` header applies as on the web because the bundle is fetched from there with its headers. The auth token, user ids, channel and server ids and the socket never exist in the webview.

**What a phone does today (phase A).** `AppPhoneSupport` is a short list in code, because the config does not carry the manifest's `platforms`: `pqp-eco` is playable (join, shared state, events, theme, roster with avatars as data URLs); `pqp-locadora` is watch-only (the strip says it is running and, in a voice channel, "Ver na call" joins the call where the host's share is drawn, with no seat in the app); everything else is dimmed in the launcher as "Só no computador por enquanto". The bridge answers `not-allowed` to `assets`, `files`, `store`, `sync` and `share`, the answer an app already reads as "this host has no such grant". Enquete no longer exists (removed from `apps/` in #1426); Eco is the platform's test app and is not released anywhere in production, so until a phone-first app ships there is no live participation on a phone outside a dev box.

**Consent.** The join sheet shows the first time per app (`GET /api/me/app-consents`, `POST /api/apps/:app/consent`); a consent on file that is not stale goes straight in.

**Copy** is the web's own (`apps.*` keys in `client/src/locales`), so both clients say the same thing; en and pt-BR in `Localizable.xcstrings`.

**Verified** against a local server with `APPS=true` and the apps bundles served by `pnpm apps:dev`, with the web client and a scripted second user as the other participants: start on either side and join on the other, shared counter and events both ways, an end by the host, by somebody else and by the operator switching the app off, a socket drop and resume of the same seat. **Not verified:** a real device, a real Clerk account, any app other than Eco playing on a phone, Locadora's share on a phone (`locadora_share` is off until the legal answer).

## Parity with the web client

Both clients talk to the same API — there is no mobile backend and no BFF — so
parity is a matter of building the remaining screens, not of architecture.

Done: servers, channels (create/rename/delete), text chat with reply/edit/
delete/react/pin, attachments, DMs and DM creation, invites, message search,
members with kick/ban/roles and a ban list, leaving a server, and mesh voice
with mute/deafen/speaking indicators.

Also done: link-embed cards, emoji and GIF pickers, notification preferences,
blocking, profile editing, server settings (rename, retention, SSO domain, audit
log, delete), webhook management, and speaker/earpiece routing in voice.

Also done: channel categories with move-between, the private-channel member
picker, group DMs, data export (via the share sheet), ownership transfer, and
per-peer volume.

Also done: **native push notifications** (APNs — see above) and invite links that
open the app, by universal link or `pqp://`.

Also done: **your own data** — the personal export and account deletion, in
their own Settings section. See below.

Still only on web, as of 2026-08-25:

| Gap | Note |
|---|---|
| **Roles and permissions** (PR #75) | 20 permission bits, role management, per-channel overwrites. iOS knows only the legacy `owner`/`admin`/`member` rank (`Moderation.swift`). **Not a leak:** `listChannels` resolves VIEW_CHANNEL in Postgres and the server evicts sockets, so a permission-blind client is never shown content it should not have. What iOS now also does is act on `permissions-update` and re-read the list, so a channel you have lost no longer sits in the sidebar until relaunch. |
| ~~Camera in a channel call~~ | **Done.** See **Cameras** above. |
| ~~Screen-share quality selector~~ | **Done**, with one platform difference: the screen is still *captured* at 720 on the short side, so the top two rungs send the same picture. See **Quality** above. |
| **In-app sounds** (PR #62) | No cue playback of any kind on iOS. Haptics only. |
| **Game connections** (PR #58) | Steam / Battle.net / Twitch are absent entirely. |
| **Public profile viewer** | The handle can be claimed and shared from Settings, but `UserProfileSheet` shows the `name#1234` tag and never a `pqp.gg/@handle`, and there is no deep link for one. |
| Drag-to-reorder within a category | Channels move between categories, but not into a position. |
| Attachments | Outbound is JPEG-only, from the photo picker. No document picker, so no video, audio, PDF or text upload. |
| Threads | No `GET /api/channels/:id/threads` exists, so the list is derived from the last ~100 messages; no archive action. |

> Screen share used to be on that list and was left there by mistake. It landed
> the day after this file was written (`e6027ba`, "See and send screen shares on
> iOS"), which updated the detailed section above without updating this summary,
> so the document spent two weeks contradicting itself one screen apart.
>
> What git settles is only that the code exists: `e6027ba` (8 Aug) is a
> descendant of `f68bfcb` (7 Aug), which is where "still only on web" came from.
> **Receiving is verified. Sending is written and has never run on a phone** and
> must not be described either way. See **Screen sharing** above.

## Not built yet

This is the foundation, not the finished app.

- **A completed Clerk sign-in.** The flow is wired and the sheet renders against
  the real Clerk application, but finishing a sign-in needs a working inbox, so
  the post-authentication path (token → `/api/me` → `.ready`) is unverified on
  device. Everything after that point is the same code the bypass already
  exercises.
- **VoIP pushes (PushKit + CallKit).** An incoming call arrives as an ordinary
  notification, not as the system call screen. See the Notifications section for
  what that would cost.
- **Group DMs.** The API takes up to nine participants; the picker starts one
  conversation with one person.
- **iPad layout.** iPhone only: `TARGETED_DEVICE_FAMILY: "1"` in
  `project.yml`. Every layout here is phone-first, so the target does not
  claim to be an iPad app. Both would have to change together.
