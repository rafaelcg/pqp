# Android app

A native Kotlin + Jetpack Compose client in `android/`. It talks to the same
server as the web and iOS apps: no mobile backend, no BFF, no protocol change.

**Read the state of it before quoting it.** Auth, servers, channels, text chat,
direct messages and the friends list are built and verified end to end against a
live local server. Voice carries audio between two clients, measured at both
ends rather than inferred from a connection state. Screen sharing sends and
receives, and the resolution was checked where it arrives rather than where it
was asked for. Push is built on both sides (the server's FCM leg is `server/src/services/fcm.ts`),
is on by default after sign-in, and has not been confirmed on a real Play-installed
phone yet; see **Push on the Play build** below. The
honest boundaries, including the one thing about audio that is still not proven,
are in **What is real** at the bottom, and what the integration itself fixed is
in **What the integration fixed** below.

## Why native, and not the four cheaper options

Umami puts the audience at **Windows 76%, Android 14%, iOS 6%**. Android is
more than twice iOS's reach and had no app at all while two iOS builds shipped
the same night. That is the reason to build something. It is not, on its own, a
reason to build the most expensive thing, so all four options were costed
against the four constraints that actually decide it: **background WebRTC
voice**, **screen capture**, **push**, and **one maintainer**.

| Option | Verdict |
|---|---|
| **Trusted Web Activity / PWA wrapper** | **Rejected, and it is the one that hurts.** See below. |
| **Kotlin Multiplatform** | Rejected. KMP earns its keep by sharing logic between platforms, and iOS is plain Swift with its own hand-written models, socket and mesh. There is nothing to share with. It would add a build system nobody here knows in exchange for sharing code with a target that already has its own copy. |
| **React Native / Capacitor** | Rejected, narrowly. It would genuinely reuse the web client, and its WebRTC story is a real one. But the two features that make an Android app worth having, a call that survives backgrounding and screen capture, are both native modules you end up writing in Kotlin anyway, on top of a bridge, in a third language. For one maintainer that is the worst of both. |
| **Native Kotlin + Compose** | **Chosen.** |

### The TWA case, in detail, because it nearly won

`docs/PWA.md` is not a stub. The PWA is a real installable app: manifest,
service worker, prompted updates, notification clicks routed through the worker
specifically because Chrome on Android refuses `new Notification()`, `dvh`
heights, `visualViewport`-positioned dialogs. Wrapping it in a Trusted Web
Activity is perhaps a day of work and would put *something* on the Play Store
this week.

Three things stop it, and only the third is about feel.

1. **A call cannot survive the app being backgrounded.** Chrome suspends
   timers and throttles a backgrounded tab, and a TWA is a tab. There is no way
   for web code to hold a foreground service, which is the *only* mechanism
   Android offers for "keep running, the user knows". A voice app whose calls
   drop when you check a message is not a voice app.
2. **No mobile browser can share a screen.** `getDisplayMedia` is not
   implemented on Android Chrome. Every mobile visitor today can watch a screen
   share and none can start one, and screen capture is precisely where an
   Android app beats the desktop web, because `MediaProjection` needs no
   separate extension process the way iOS ReplayKit does. This is the largest
   single win available and it is unreachable from a wrapper.
3. **It would not feel native, and would be judged as if it did.** The web
   client is a desktop-shaped layout that has been made to fit a phone. A TWA
   removes the browser chrome and changes nothing else: no Material 3, no
   predictive back, no system share sheet, no launcher-coloured icon.

A TWA remains the right answer for a *reach* problem. This is a *capability*
problem.

### Effort, and what gets cut first

Roughly three weeks of solo evenings to reach rough parity with the iOS client.
This session covers the first of them. The order below is the order to keep, and
the order to cut from the bottom:

1. Auth, servers, channels, text chat. **Done.**
2. Voice with a foreground service. **Done, and audio measured on both sides.**
3. Screen sharing via `MediaProjection`, send and receive, on mesh and LiveKit
   rooms alike. **Done.** From Android 10 the share carries the phone's own
   sound (a game, a video) through `AudioPlaybackCapture`, mixed into the
   microphone track because neither WebRTC build can publish an app-fed second
   audio track (`voice/GameAudioCapture.kt`, `voice/GameAudioMix.kt`). Muting
   yourself zeroes the voice half and keeps the game going out. A game that opts
   out of playback capture arrives silent. **The sound half is unverified on a
   device.**
4. Push via FCM, as the third leg of `server/src/services/push.ts`. **Client
   and server legs built. Whether a Play build receives it depends on the
   `GOOGLE_SERVICES_JSON` secret reaching the release workflow; see the push
   section below.**
5. DMs and the friends list. **Done, and verified between two clients.**
6. Attachments, reactions, invites, everything on the parity list.

Data export and account deletion are not on that list because they are not a
feature to be cut from it: **Play refuses a submission without in-app account
deletion.** Both are built. See **Your data** below.

If time runs short, cut from **6 upward**.

## Running it

The toolchain on the machine this was written on: **Android Studio's bundled
JDK 25**, **SDK platform 37**, **build-tools 36.0.0**, **AGP 9.3.2**, **Kotlin
2.4.10**, **Gradle 9.7.1** (wrapper committed).

There is no JDK on `PATH`, so `JAVA_HOME` has to be pointed at Android Studio's:

```bash
export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
export ANDROID_HOME="$HOME/Library/Android/sdk"
```

Then, from `android/`:

```bash
./gradlew :app:assembleDebug     # build (localhost API, `.debug` applicationId)
./gradlew :app:installDebug      # build and install on the running emulator
./gradlew :app:assembleSideload  # prod API, beta-signed; what CI puts on GitHub
```

Opening `android/` in Android Studio works too and needs neither variable.

### The server has to be reachable, and `10.0.2.2` did not work

Debug builds point at `http://localhost:3001`, which reaches the host machine
through a reverse tunnel:

```bash
adb reverse tcp:3001 tcp:3001
```

**Run that after every emulator boot.** It is the default rather than the
fallback because the emulator's documented `10.0.2.2` host alias did **not**
route on the Pixel 10 Pro / API 37 image here: connections to it timed out after
ten seconds with the host firewall off and the server bound to `*:3001`. The
tunnel works identically on an emulator and on a phone plugged in over USB, so
it is one instruction instead of two.

The cause turned up later, and it is not the emulator. API 36 added local
network protection: an app needs the `ACCESS_LOCAL_NETWORK` app op before it may
open a socket to an RFC 1918 address, and `10.0.2.2` is one. The same `nc` call
succeeds from `adb shell` and times out under `run-as gg.pqp.app.debug`, which
is the tell; `appops get gg.pqp.app.debug ACCESS_LOCAL_NETWORK` reads `ignore`
on a fresh install and the uid-level mode overrides anything set per package.
Loopback is exempt, so the reverse tunnel sidesteps the whole thing rather than
working around it.

The server itself, with the dev bypass on:

```bash
# root .env
DEV_AUTH_BYPASS=true
```
```bash
docker compose up -d postgres
pnpm --filter @pqp/shared build   # the server imports the built dist
pnpm dev
```

Without it the app lands on "The server did not answer." with a Retry button,
which is the intended failure rather than a hang.

To point a build somewhere else, without editing Kotlin:

```bash
./gradlew :app:installDebug -Ppqp.apiUrl=https://api.pqp.gg -Ppqp.wsUrl=wss://api.pqp.gg/ws
```

`android/local.properties` and the environment (`PQP_APIURL`, `PQP_WSURL`,
`PQP_CLERKPUBLISHABLEKEY`) are read the same way. Nothing is committed.

### Two accounts, for the tests that need two clients

A dev-bypass suffix mints a *separate* identity server-side, exactly as on iOS:

```bash
adb -s emulator-5556 shell am start -n gg.pqp.app.debug/gg.pqp.app.MainActivity \
  --es pqp.devUser bob
```

That account is `dev_local_user_bob`. Debug builds only.

Two emulators from one AVD need `-read-only` on **both**, which means restarting
an already-running one. If somebody is using that emulator, a second AVD is
cheaper than an argument: the `.avd` directory only needs a `config.ini` and an
`.ini` pointing at it, and the emulator builds the rest on first boot.

```bash
# two instances of one AVD
emulator -avd Pixel_10_Pro -read-only -port 5554 &
emulator -avd Pixel_10_Pro -read-only -port 5556 &

# or a private clone, leaving the running one alone
mkdir -p ~/.android/avd/pqp_b.avd
sed -e 's/^AvdId=.*/AvdId=pqp_b/' ~/.android/avd/Pixel_10_Pro.avd/config.ini \
  > ~/.android/avd/pqp_b.avd/config.ini
printf 'path=%s/.android/avd/pqp_b.avd\ntarget=android-37.1\n' "$HOME" \
  > ~/.android/avd/pqp_b.ini
```

There is no `avdmanager` in this SDK install (no `cmdline-tools`), which is why
the clone is done by hand.

## Layout

| Path | What |
|---|---|
| `app/src/main/kotlin/gg/pqp/app/core` | Backend config, models, REST client, WebSocket client, session |
| `app/src/main/kotlin/gg/pqp/app/ui` | Compose screens, theme, shared components |
| `app/src/main/kotlin/gg/pqp/app/voice` | Mesh WebRTC engine, call state, foreground service, screen capture, `getStats` reading |
| `app/src/main/kotlin/gg/pqp/app/social` | Friends, blocks, conversations: wire shapes, endpoints, the live repository |
| `app/src/main/kotlin/gg/pqp/app/social/ui` | The three-tab home, the inbox, the friends screen, the two people pickers |
| `app/src/main/kotlin/gg/pqp/app/push` | FCM registration, the notification payload, deep links, per-channel settings |
| `app/src/main/kotlin/gg/pqp/app/invites` | The invite link shape and the invite sheet: make, copy, share, revoke |
| `app/src/main/kotlin/gg/pqp/app/account` | Data export and account deletion: the confirmation rule, the two endpoints, the two screens |
| `app/src/test/kotlin` | JVM unit tests for the pure parts: capture sizing, stats parsing, deep links, push presentation |
| `app/src/main/res/values` | English copy |
| `app/src/main/res/values-pt-rBR` | Portuguese copy |
| `app/src/debug` | Cleartext exemption for the local server, debug builds only |

## Auth

Two modes, chosen at launch by whether a publishable key is present. Same
arrangement as iOS, and stated the same way round so that a release build with
no key is loudly unable to authenticate rather than quietly falling back to a
token only a local server accepts.

| `pqp.clerkPublishableKey` | Mode | Reaches |
|---|---|---|
| unset (default) | dev bypass | local server only |
| `pk_…` | Clerk | any deployment |

Clerk's own `AuthView` (`com.clerk:clerk-android-ui`) is used as shipped rather
than a hand-built form. It covers email codes, OAuth and MFA, none of which can
be exercised without a real inbox, and a bespoke version would be unverifiable
code on the one path where being wrong locks everybody out. iOS made the same
call for the same reason.

**Sign in with Google is what matters here.** `AuthView` renders one button per
provider enabled on the Clerk instance, and `clerk.pqp.gg` has `oauth_google`
on. Unlike iOS there is **no Sign in with Apple requirement**: Guideline 4.8 is
an App Store rule with no Play Store counterpart, so offering Google alone is
fine.

`ClerkTokenProvider` reads a **fresh** token per request. Clerk session tokens
live about a minute, so caching one makes everything work for sixty seconds and
then 401 forever. That bug has already shipped once on the web client.

**Unverified:** completing a real Clerk sign-in. No publishable key was
available in this session, so the app was built and tested on the dev bypass.
Everything after the token lands is the same code the bypass exercises.

## The age gate is not optional

`GET /api/me` answers `ageGate: "pending"` on a fresh account, and until it
reads `passed` **every other endpoint answers 403 and the WebSocket refuses the
handshake outright**. A client that treats it as an ordinary loading failure
looks broken rather than unfinished, so it is a session phase with its own
screen (`AgeGateScreen`). The date travels as a plain `YYYY-MM-DD` with no time
and no zone, because attaching an instant to a date of birth is the classic way
to refuse somebody on their own birthday.

## First run (onboarding V2)

The native reading of the web's onboarding V2 (PR #786, `client/src/components/onboarding/*`,
spec in `docs/ONBOARDING.md`). Same steps, same copy in pt-BR and en, same
rules; the shell is the phone's rather than a dialog's.

| Screen | Shown to | What it does |
|---|---|---|
| Idade | everyone with `ageGate: pending` | Three fields (day, month list, year) with the focus moving itself, the one-attempt warning before the button, no way out. Draws the rail when a wizard follows (`SessionStore.gateLeadsToOnboarding`). |
| Você | everyone the wizard runs for | Name (with the "came from your account" hint), six photo presets, the @ as a chip that copies on tap with a haptic, "Trocar" to rename inline. On an invite link: the room's card (public preview first, then the members once the join lands) and "Entrar em {server}". |
| Sala | cold start only | Three doors, one open at a time: create (name, then `POST /api/servers` + a 7-day invite), the Discord template import (how-to, paste, a preview drawn as the sidebar it becomes, then `/api/import/discord/apply`), and paste an invite. |
| Pronto | after a room is made | The invite link (copy, with a check and a haptic), "Traz a galera" short and long texts with the system share sheet (`ACTION_SEND`), and three lines of what the room can do. Confetti once. |
| Arrival | after the wizard | A banner in the room: invitees get "Você entrou em {server}", the first text and voice channels as one-tap chips, and confetti; organizers get "Sua sala tá pronta" with "Copiar convite". |
| Invited to a call | an invite made in a voice channel | `CallInviteStrip` over that channel's transcript, in place of the banner: who is inside and "Entrar na call". It never joins by itself. The channel comes from `channelId` in the answer to `POST /api/invites/:code/join`; without it (an ordinary invite, an older server, a channel this person may not enter) the landing is the ordinary one (`InviteCall`). Same for a link opened by somebody already signed in. |

**Who sees it.** `GET /api/me` carries `preferences`; the wizard runs when
`preferences.onboardedAt` is absent, and never when `preferences` itself is
absent (an API that cannot record it). Finishing or skipping patches
`onboardedAt` (`PATCH /api/me/preferences`), so an account that onboarded on
the web never sees it here, and the reverse. It is a session phase
(`PhaseKey.Onboarding`), not a dialog over the app.

**Invitees.** An App Link to `/app/invite/<code>` is parked on
`PushController.pendingTarget` through sign-in and the gate. The signed-out
screen names the room from `GET /api/public/invites/:code` (no auth header, on
purpose, see pitfall 16); the wizard takes the code off the controller, joins
behind the "você" step, and lands in the room with the banner. A dead link is
explained by the existing `linkError` dialog once the wizard hands over.

**Motion and access.** Steps slide on a spring and the system back gesture
previews the step behind (`PredictiveBackHandler`, "sala" back to "você"
only: the room made on "sala" exists, so back on "pronto" means go in).
Compose scales its own animations by the animator duration scale; the
confetti and staggered entrances read `ANIMATOR_DURATION_SCALE` themselves and
are skipped at zero. Haptics: a tick for doors and toggles, confirm for a copy
or a room made, a longer one for arriving. The rail reads "Passo 2 de 4" to
TalkBack, doors announce open or closed, presets are labelled, and copy
feedback is a polite live region.

**Verified on an emulator** (Pixel 10 Pro image, 1280x2856, and the same image
at 720x1280 and 1080x1920, dev bypass against a local API): the cold organizer
flow end to end, the invitee flow from an `https://pqp.gg/app/invite/<code>`
intent, the Discord door against the real `discord.new/hgM48av5Q69A`
template, a rename that kept its number, pt-BR dark, en light at 1.3x font,
"remove animations" (no confetti, flow intact), and the predictive back
gesture. **Not verified:** the Clerk signed-out screen with an invite (no
publishable key in this session; the dev sign-in screen carries the same
header), and TalkBack by ear (labels were checked in the accessibility tree).

## The bug that made every real channel look empty

Worth writing down in full, because the symptom pointed at the wrong layer and
two passes read it that way.

**Symptom.** A channel with more than about a dozen messages rendered as
"Nothing here yet. Say something." A channel with a handful rendered fine. The
threshold tracked **response size**, roughly 5 KB working and 10 KB not, which
is what made it look like emulator networking: no client code branches on size.

**It was not networking.** Putting a logging proxy between the device and the
API settled it in one observation. The device asked for
`/api/channels/:id/messages?limit=50` and the proxy delivered **28197 bytes of
`application/json`, complete, status 200**. The bytes arrive. The same payload
decodes to 50 messages in a JVM unit test. The failure is entirely ours and
entirely after the socket.

**Cause.** `ApiClient.execute` used `suspendCancellableCoroutine` around
OkHttp's `enqueue`. `continuation.resume` resumes on the *coroutine's*
dispatcher, and every caller is a `viewModelScope.launch`, which is
`Dispatchers.Main`. So `response.body.string()` inside `decode` ran on the main
thread, and `SocketInputStream.read` on the main thread is
`android.os.NetworkOnMainThreadException`.

**Why size mattered, which is the whole trick.** A small body is already sitting
in okio's buffer by the time the response headers have been parsed, so reading
it touches no socket and StrictMode never sees a thing. A body past that buffer
has to go back to the socket for the remainder, and *that* read throws. The
buffer boundary is the "threshold", and it is why the bug looked like a
transport problem and why it never appeared in a test channel with three
messages in it.

**Why it was silent.** `ChatViewModel.loadInitial` recorded `error = it.message`
and `ChatScreen` never rendered `error` at all, so a failed fetch fell through
to the empty-channel state. Worse, `NetworkOnMainThreadException.getMessage()`
returns **null**, so even code that checked `error != null` would have seen no
error. Two independent silences stacked on one exception.

**Fix.** `execute` now reads the body inside OkHttp's `onResponse`, on OkHttp's
own dispatcher thread, and hands back a response carrying an in-memory copy. No
caller can reach the socket from the wrong thread whatever it does afterwards,
and `close()` / `use {}` stay correct. `loadInitial` falls back to the exception
class name when the message is null, and `ChatScreen` renders the error instead
of claiming the channel is empty.

**Blast radius, before the fix.** Every response over the buffer, not just chat:
the servers list for anybody in several servers, the friends list, the DM list,
and `GET /api/me/export`, which is the data export behind account deletion and
is never small. Any of them would have failed silently.

**Regression cover.** A JVM test cannot catch this: `NetworkOnMainThreadException`
comes from Android's StrictMode and the unit-test `android.jar` is stubs. It
needs an instrumented test or a device. Until there is one, the check is: open a
channel with a hundred messages in it.

## Decisions worth knowing

**Sending a message is a WebSocket frame, not an HTTP call.** There is no
`POST /api/channels/:id/messages`; the protocol only offers `message-create`
over `/ws`. That makes the socket load-bearing rather than an enhancement, which
is why `RealtimeClient` reconnects with capped, jittered backoff and resolves a
fresh token per attempt.

**A send that cannot leave reconnects rather than returning quietly.**
`RealtimeClient.send` returns "this left the phone", and the caller drops its
optimistic row when it did not. A client that looks online and silently discards
everything it is asked to say is the worst failure this class has, and iOS
shipped exactly that once.

**There is no ack. There is a refusal.** A malformed frame is still dropped
server-side in silence, but since PR #204 a well-formed `message-create` the
server will not land is answered with `message-rejected` (sender only, same
`nonce`, a reason token, `retryAfterMs` for slow mode and rate limits), and a
timed-out sender gets `sanction-notice` with the sentence already written. The
`nonce` echoed back on `message-broadcast` is what retires an optimistic row;
the same nonce on `message-rejected` is what removes it, hands the text back to
the composer and puts the reason under the box. The optimistic row borrows the
nonce as its id, which makes both a filter. For months Android had no branch for
either refusal, so a refused message looked sent on the phone until the app was
restarted. `WireProtocolTest` now fails when the server grows a client-bound
frame Android neither handles nor lists as deliberately ignored.

**Both delete spellings are live.** The server broadcasts `message-delete`;
`message-deleted` is the older name and is still relayed. Handling one leaves
deleted messages on screen for whoever is connected to the wrong instance.

**`kind` and `type` on a channel are different fields.** `kind` is what the row
*is* (`server` / `dm` / `group`); `type` is what it *carries* (`text` / `voice`
/ `category`). A category is a channel row, not a separate object, and its
children point at it through `parentId`.

**`position` is unique only within a sibling group**, and top-level text
channels, top-level voice channels and categories are three separate groups that
all carry `parentId == null`. Sorting them as one list interleaves three
sequences of 0, 1, 2, so `ChannelsScreen` renders them as sections.

**`Message.blocked` is on the wire and absent from the zod schema.** The server
adds it in `mapMessage` so a blocked author's row still travels and paging stays
correct. Decoded defensively, like iOS.

**`ignoreUnknownKeys` is not laziness.** The API grows fields (threads, embeds,
webhook embeds, permissions) faster than this client models them, and a strict
parse would turn each one into a channel that cannot load. Inbound socket frames
are dispatched on `type` as raw `JsonObject` for the same reason: an unknown
member of the union has to be ignored, not thrown on.

**There is no OkHttp `callTimeout`.** It bounds a whole exchange, and a
WebSocket *is* one exchange, so a ceiling there would kill every socket on
schedule. `docs/IOS.md` records that exact failure on URLSession, where it
looked like a live connection that dropped everything it was asked to send.

## How it looks, and why

The visual language lives in its own document: **[`ANDROID_DESIGN.md`](./ANDROID_DESIGN.md)**.
Read it before touching anything under `ui/`.

The short version. The first build carried pqp's palette onto stock Material 3
and stopped there, so the app was idiomatic Android and not designed: Roboto,
Material's density, Material's shapes and `Icons.Default`. It has since been
given two shipped typefaces (Instrument Sans and Gabarito, the web's pair), a
stated type scale, a surface hierarchy in which chrome is **deeper** than
content, Material's tonal elevation switched off so no surface drifts off that
ramp, a Lucide icon set drawn from checked-in path data, and row heights chosen
per row rather than inherited. The palette itself did not change. What changed
is where each colour is allowed to appear, and the lime signal now has a written
list of the places it may show up.

None of that touched navigation, gestures or platform behaviour, which were
already right and are listed below.

## Android conventions, deliberately

- **Edge to edge**, with `SystemBarStyle.auto` rather than `dark`. Pinning the
  bar icons light painted white icons onto the light scheme's near-white ground,
  where the clock and the battery disappeared. The emulator boots in light mode,
  which is how it was caught.
- **Predictive back**: `android:enableOnBackInvokedCallback="true"`, and
  Navigation Compose's default transitions are left alone because they cooperate
  with the gesture and a bespoke slide would not.
- **Material 3 throughout**: large collapsing app bar, extended FAB, pull to
  refresh, snackbars, date picker, filled icon buttons.
- **Not Material You.** Dynamic colour would repaint the one thing the product
  is recognised by, and pqp's identity is a lime signal on near-black. The
  Android feel comes from the components, the motion and the navigation; it does
  not have to come from the wallpaper. Discord and Slack make the same call on
  this platform. The palette is the same sRGB conversion `ios/…/Theme.swift`
  already did from `client/src/index.css`, so the three clients are one product.
- **Adaptive icon** with a themed monochrome layer, drawn as vectors. The three
  dots are punched out of the bubble with an even-odd fill so the themed variant
  survives the system's tint.
- The launcher icon is a squircle for servers and a circle for people, because
  Material draws that distinction and a server is a place.

## Copy and pt-BR

Both languages live in Android's own resource system: `res/values/strings.xml`
is the English source, `res/values-pt-rBR/strings.xml` the Portuguese. No copy
is a Kotlin literal. `androidResources.localeFilters` pins the APK to `en` and
`pt-rBR` so a dependency's forty other translations are dropped rather than
offered as a half-translated surface.

The gap versus iOS: **there is no equivalent of `check-localization.py`.**
Android has no `.stringsdata`, so nothing currently proves that a new
`stringResource` call has a Portuguese counterpart, or that a Portuguese string
is still reachable from English. A lint rule or a small script comparing the two
files' `name` attributes would cover most of it and is not written.

## What the integration fixed, and how each fix was checked

Four branches (#103 foundation, #106 DMs and friends, #105 the FCM client,
#107 voice audio and screen sharing) are one branch here. The conflicts were
small and are listed in the PR; the bugs each branch's review had found were
not, and they are fixed on the integrated branch rather than in whichever branch
happened to notice them.

Every claim below was checked on a running emulator against a live local server,
and where a check needed a third party it was measured **on the wire** rather
than inferred from the UI. The one thing no emulator can prove is at the bottom.

**Mute and deafen survive a join.** The server creates a voice peer
`muted: false` and waits to be told otherwise; `server/src/ws/voice.ts` says so
in a comment. Android only ever sent `set-voice-state` from the two toggles, so
a standing mute, a channel switch, or a room rebuilt after a dropped socket left
everyone else's roster saying a person with their microphone off was live.
`onWelcome` now re-declares both, as `voice-state-sync.ts` does on the web.
*Checked* by joining as a third account on a plain WebSocket and reading the
roster: on rejoin the frames were `peer-joined muted=false` at `00:48:18.816`
and `voice-roster muted=true` at `00:48:18.828`, twelve milliseconds later,
which is the re-declaration arriving and correcting the server.

**A send during a reconnect no longer cancels the reconnect.** `socket` is
non-null from the moment `newWebSocket` returns, right through the auth
handshake, so "there is no socket" was never true while an attempt was in
flight; every frame sent during one cancelled the attempt that was about to
succeed. `RealtimeClient.fallbackFor` now waits on an attempt in flight and
tears down only a socket that is `Ready` and still will not take the frame.
*Checked* by putting a killable TCP proxy between the phone and the dev server:
with the proxy down, thirty keystrokes and a send produced **no**
`send could not leave; reconnecting` lines at all, and the retry timestamps
(17.2s, 17.8s, 19.1s, 22.0s, 27.7s, 36.8s) are the plain backoff, untouched.

**Typing is throttled to 2.5 seconds**, the web's own figure, because
`ChatScreen` calls `typing()` per keystroke and that is what made the bug above
so much worse. *Checked* on the wire: a third account watching the channel
counted **one** `typing-broadcast` for thirty-six characters typed.

**A failed send keeps the typed text.** `ChatViewModel.send` answers whether the
frame left the phone and the composer clears on that, rather than clearing first
and dropping the optimistic row a moment later. *Checked* with the proxy down:
the sentence stayed in the box under *Offline. Trying to reconnect…*, survived
the reconnect, and sent on the next tap.

**`pqp://` links are read.** The manifest has advertised the scheme since the
first commit and nothing ever looked at `intent.data`. Links are now consumed
like a notification's extras, an invite code is validated before it becomes a
URL path (any app on the phone can fire that intent), and redeeming is
idempotent server-side so following a link twice just takes you there. A refusal
is shown in the server's own words. *Checked* both ways on a second emulator:
`pqp://invite/<code>` landed on the server's channel list with its name filled
in from the redeem response and the membership row present in Postgres;
`pqp://invite/NOPENOPE` showed *That invite did not work / Invite not found*.

**The chat subscription is owned, not global.** There is one `join-channel` per
connection and there are now two chat surfaces. `leaveChannel` takes the channel
it is leaving and ignores a subscription somebody else has taken, and a chat
returning to the foreground re-asserts its own, because popping a screen off the
top does not hand the subscription back. *Checked* by opening `#general`,
stacking a conversation on it through a notification-shaped intent, popping it,
and then watching a message sent from the other phone arrive live. Without the
fix the screen underneath stays subscribed to nothing and shows nothing, with no
visible symptom until somebody notices the messages stopped.

From the DM review, all four:

- The comment claiming a closed conversation comes back "the instant either side
  speaks" now says *which* conversations. A group has no `dm_pairs` row, so
  `restoreDmParticipants` matches nothing and no frame is sent. The strings were
  always right; only the comment lied, which is worse than saying nothing.
- `refreshConversations` runs one at a time, coalescing rather than dropping a
  request that arrives during one, because the in-flight read may predate the
  row it is being asked about. Five fast messages into a closed DM used to open
  five concurrent reads of the whole inbox.
- A locally bumped `lastMessageAt` is written in the server's format and floored
  at the newest timestamp the server has given us. `Instant.now().toString()`
  prints more fractional digits than `toISOString()` does and these strings are
  compared lexicographically, so a row this client bumped sorted *under* a
  server row from the same millisecond; and a phone running slow filed a message
  that had just arrived into the middle of the list. Six unit tests.
- `markRead` holds the badge it cleared until a snapshot started *after* the
  server confirmed the read. The hold releases itself, so there is no timer to
  tune and no set to remember to empty. Four unit tests.

Also: a notification tap on a conversation opens the conversation destination
rather than the `#channel` screen, which titled a DM "Conversation" and left its
unread badge standing.

## Voice

Two transports, and the server picks which one a room runs on. Full-mesh WebRTC
(`io.github.webrtc-sdk:android`) and LiveKit SFU audio
(`io.livekit:livekit-android`), behind one `VoiceTransport` interface that
`VoiceController` swaps at `welcome`. Signalling, presence and the roster are
the same `/ws` socket the chat uses on both; only the media moves.

The SFU path is **audio only** and its credentials come from
`POST /api/voice/token` after `welcome`, never from `welcome` itself. See
*What voice is verified to do* for the (short) list of what has actually been
observed on it.

**Audio has been heard end to end between two clients.** The measurement and the
rig are in *What voice is verified to do* below; the short version is that both
sides' `getStats()` show `inbound-rtp` audio bytes and packets climbing, samples
reaching the audio device, and the platform routing the call to the speaker.

### Negotiation is the whole perfect-negotiation pattern, not one line of it

**The politeness comparison matches `client/src/lib/peer-connection-manager.ts`
exactly:** `isImpolite(local, remote) = local > remote`, so the peer whose id
sorts *higher* sends the initial offer, and on a collision that same higher peer
is the one that rolls its own offer back and takes the other's while the lower
one drops the incoming offer on the floor. That is the *opposite* of the roles
the WebRTC spec gives those two words, and it does not matter: what matters is
that both clients yield in the same direction, and the web client is the one
already in production.

Getting only the *first* offer right is not enough, and an earlier version of
this file only had that. The web client offers from **either** side whenever a
track appears: a screen share, a camera, or its four-second ICE-restart
fallback. An Android peer that applied every incoming offer unconditionally
calls `setRemoteDescription(offer)` while in `have-local-offer`, and libwebrtc
fails the call. In practice that meant an Android user's call broke the moment
the web user on the other end shared a screen. What is there now:

- `makingOffer` and a signalling-state check, so a collision is detected rather
  than walked into.
- A real `ROLLBACK` on the yielding side.
- `owedOffer`, cleared **on the answer** and never on the send, because glare is
  resolved by one side dropping an offer and a debt cleared on send is forgotten
  exactly when it was not paid.
- A retrying `settleAfterExchange`, which is what gets a screen share negotiated
  when the person tapped share while the connection happened to be busy, and
  what re-offers a track that was added *before* a peer's first negotiation and
  therefore sits on a transceiver with no mid.
- Up to **three** ICE restarts rather than one, driven by the impolite side
  only, because two simultaneous restarts are glare wearing a different hat.
- Every description for one peer runs under that peer's `Mutex`, and the
  callback-shaped `SdpObserver` API is wrapped into suspend functions, because
  order rules spread across four nested callbacks are order rules nobody can
  read.

`onRenegotiationNeeded` stays `Unit` deliberately: libwebrtc fires it from
inside the operations chain, where taking a lock and starting another exchange
is a deadlock waiting to happen. Every track this client adds is added by a path
that knows it did so and asks for the offer itself.

Other things the mesh depends on, each of which is a comment at its site:

- **ICE candidates are queued until a remote description exists.** They
  routinely arrive first, and adding one early is an error rather than a no-op.
- **A `null` candidate is end-of-candidates**, not a failure.
- **Remote audio is filed per peer *and per track*.** A peer can send more than
  one audio track: sharing a screen with its sound publishes the machine's audio
  alongside the microphone. Keyed by peer alone, the second overwrites the first
  and takes the only handle on the microphone with it, so deafening silences the
  screen and leaves the presenter's voice playing.
- **Deafening forces the microphone off too.** Being heard while hearing nothing
  is a trap rather than a feature, and it is what both other clients do.
- **`transports: ["mesh", "livekit"]` is declared on `join-voice-room`.** The
  room's transport is decided by the server and is binding; declaring up front
  lets it refuse *before* creating a peer, so a client never appears in the
  roster of a room it cannot run as somebody who can neither hear nor be heard.
  Widening that array is the one line that turns a clean refusal into a silent
  ghost, so it is also the last line to change, and `WireProtocolTest` pins both
  literals. Omitting the field entirely is worse again: the server reads an
  absent `transports` as "both".
- **ICE servers always exist.** A failed `/api/ice-servers` used to leave the
  peer connection with an empty server list, which is not "STUN only" but "host
  candidates only": it works on one wifi and nowhere else, and it looks exactly
  like pitfall #1 in `CLAUDE.md` arriving through a different door. The client
  now falls back to the same three public STUN hosts the API itself serves.

### A socket drop: a LiveKit call is kept, a peer-to-peer call is rebuilt

What happens when the `/ws` socket goes (an API restart, a switch from Wi-Fi to
mobile data) depends on **this room's pinned transport**, from `welcome`.

**LiveKit.** The media is its own connection to its own host and does not notice.
It is left running, the seat is claimed back on the new socket with the
`resumePeerId` / `resumeToken` pair, and nobody in the room sees a leave. Mute,
deafen and the share flag are declared again after the resume, because a
restarted server rebuilds the seat without them. The rules are
`voice/VoiceResume.kt` (`VoiceSeatKeeper`), pinned by `VoiceResumeTest`.

- **The promise is made second, never first.** The server only holds a seat
  whose join said `resume: true`, and a first join cannot know what kind of room
  it is entering. So the first join promises nothing; once the room is known to
  be LiveKit and the media is up, the same seat is claimed again on the same
  socket with the promise attached. `GET /api/voice/backend` is not consulted:
  it answers what a *new* room would get (CLAUDE.md pitfall 13).
- **Media lost as well** (the network took both): the seat is still claimed and
  only the media is rebuilt, under the same peer id.
- **A microphone that was muted when the network went** is published again by
  `LiveKitEngine.restoreMicrophone`. The SDK republishes everything after a full
  reconnect except muted tracks, so without this the person could unmute and
  still not be heard.
- **The hold ends after 90 s**, the server's own window. Then the call is joined
  again from nothing. A resume that is not answered in 12 s is asked for again.
- **A declined resume** (expired proof, removed or moved while away) is an
  ordinary join: media rebuilt, share stopped, and the person is told
  (`voice_seat_lost`). A *refused* one (`voice-join-refused`: ban, timeout, lost
  CONNECT) stops the media and ends the call.
- **A hangup during the outage** goes to the HTTP beacon, and if that fails too
  it is owed and sent first on the next socket, before any join.

**Peer to peer.** The server drops the peer with the socket and a reconnect mints
a *new* peer id, so every connection in the old mesh addresses a peer that no
longer exists. That call is **rebuilt, not resumed**, and never declares
`mesh-resume`: this client cannot keep that promise.

An earlier version of this file claimed that worked. It did not. The rejoin was
gated on noticing a second `Ready`, computed as `wasReady && state == Ready`
inside the branch where `state` is by definition not `Ready`, so it was always
false and it never fired once. Even if it had, `join()` returned early at its
`channelId == channelId && isActive` guard because nothing reset the state on a
drop. Net effect: the person was out of the call while the app showed a live one
with the microphone still hot.

The flag is now set on the way *down*, in the branch that actually observes the
drop, and the rejoin goes through an internal `enter()` that the guard does not
cover. Verified by killing the server under a live two-client call: both sides
logged `CLOSED`, then `socket back; rebuilding the call in <id>`, then a **new**
peer id reaching `CONNECTED` with audio flowing again, about twenty seconds
later.

### A room promoted mid-call is followed, and it is the one thing that is not a rebuild

A peer-to-peer call is rebuilt on a socket drop. The one time it changes shape
without being rebuilt is not a socket drop: the server may move a live mesh
room onto the voice server, so that a fourth camera, a third screen, a ninth
person, or simply a fourth seat, fits. `MESH_ROOM_PROMOTION_SIZE` is 4, so an
ordinary five-friend call meets this.

Before this, the phone was **dropped out of the call** when that happened. The
server only sends `voice-transport-changed` to a socket that declared
`SOCKET_CAPS.voiceTransportChanged` at `auth`; every other seat is released and
told with `voice-transport-unsupported { reason: "promoted" }`. Measured on
production over 24 hours: five rooms promoted, nine seats followed the move,
**nine seats were released**, and every one of those was a person whose call
ended mid-sentence.

Android now declares the capability (`RealtimeClient.WIRE_CAPS`) and follows
the frame. The seat, the peer id, the mute and the place on the roster are all
kept: only the media path changes, so nobody sees a leave and a join. The
branches that decide whether to move are a pure function in
`voice/TransportChange.kt` and the swap is `VoiceController.onTransportChanged`,
which stops any outgoing screen share (this client publishes one on mesh only),
disposes the mesh engine, and brings `LiveKitEngine` up against the same peer
id.

**Declaring the capability is a promise with teeth.** In exchange for it the
server stops releasing this seat, so a build that asks for the frame and then
fails to act on it leaves the person listed in everybody's roster in a room
whose media they cannot reach: a silent dead call instead of a visible drop.
That is why the frame is on `WireProtocolTest`'s cannot-work-without list
rather than its ignore list, and why `declaring the promotion capability means
the frame is handled` also asserts the branch still reaches
`transportChangePlan`, still calls `swapTransport(plan.transport)` and still
starts the engine on `plan.peerId`.

Be clear about what that last test is. It is a **call-graph assertion read off
the source**, not a behavioural one, because no JVM test can start
`LiveKitEngine`: it wants a `Context`, a token from the API and a real SFU. It
catches the two regressions that actually happen, deleting the branch and
stubbing it out, and it would not catch a handler that kept all three calls
behind an early return. The first version of this guard was weaker still and
missed even the stub: the whole 565-test suite passed with the body replaced by
`if (true) return`, which is exactly the "green without exercising anything"
shape this repo keeps getting bitten by. The device check below is what the
assertion stands in for, not a formality.

**Audio does cut, briefly.** The mesh is disposed before the SFU leg exists,
and that leg is an HTTP token mint plus a LiveKit handshake away, so the call
goes quiet for that round trip and the bar says "Joining…" until the SFU
reports it is publishing. The web client has the same gap for the same reason.
A pause in a call that continues, rather than a hang-up.

**Not verified on hardware.** The decision logic is covered by
`TransportChangeTest`, and every branch of it was proven by breaking the code
on purpose. The actual mid-call swap needs a room of four real clients against
a real LiveKit deployment, which no emulator pair here can produce. What a
device has to show: the phone stays in the call, the participant count does not
flicker, audio comes back, and the notice reads *Essa call virou uma sala
grande…*.

### Audio goes to a headset if one is connected, else the speaker

`MODE_IN_COMMUNICATION` on its own routes to the **earpiece**. That is right for
a phone call held against a face and completely wrong for a voice channel
somebody joined while doing something else: the audio is technically playing, at
a volume nobody more than three centimetres away can hear, and it presents as
"voice does not work". So with no headset the call goes to the loudspeaker.

**A headset was never handled, and the old comment said it was.** The call used
to ask for the loudspeaker unconditionally (`setCommunicationDevice(TYPE_BUILTIN_SPEAKER)`
on API 31+, `isSpeakerphoneOn = true` below) on the theory that "a headset
still wins". It does not: an explicit communication device or speakerphone
request beats the platform's own preference, so a person with a wired, USB or
Bluetooth headset heard the call on the loudspeaker and was heard through the
phone's microphone. A user reported exactly that.

Now the route is a preference, decided by pure functions in
`voice/AudioRoutePolicy.kt` (pinned by `AudioRoutePolicyTest`) and applied by
`voice/CallAudioRouter.kt`:

- **Auto** (the default): a connected headset, in the order Bluetooth (SCO, LE
  audio, hearing aid), USB headset, wired headset or headphones; the
  loudspeaker when none is connected, which is what every call did before.
- **Speaker**: the loudspeaker even with a headset connected.
- **Earpiece**: a headset if one is connected, else the earpiece.

The call bar's button reads where the sound **is** and moves it: headset to
loudspeaker, loudspeaker back to the headset, and with no headset loudspeaker
to earpiece and back (the old toggle, unchanged). Its icon and label are the
real route. A headset connected mid-call takes the call in Auto and also ends
an earlier forced loudspeaker; unplugging falls back to the loudspeaker. A
forced loudspeaker does not carry into the next call; the earpiece choice does,
as it always did.

How it is applied, per API level and per actor:

- **A live Telecom connection** (the usual case, see
  [`ANDROID_TELECOM.md`](./ANDROID_TELECOM.md)): the route is asked of Telecom
  with `Connection.setAudioRoute`, never set underneath it, because Telecom
  runs its own route state machine for a self-managed call. Its
  `onCallAudioStateChanged` route is read back for the button below API 31.
- **No connection** (Telecom refused the account, or has not built the
  connection yet): API 31+ picks from `availableCommunicationDevices` and calls
  `setCommunicationDevice`, and `clearCommunicationDevice` on hangup. Below 31
  it is `isSpeakerphoneOn` plus `startBluetoothSco`/`stopBluetoothSco`, with
  `ACTION_SCO_AUDIO_STATE_UPDATED` deciding whether SCO actually came up; a
  wired or USB headset needs neither switch. When the connection arrives,
  the route is handed to Telecom and the direct request is released.
- An `AudioDeviceCallback` re-decides on every device change, and on API 31+ an
  `OnCommunicationDeviceChangedListener` keeps the button truthful. A route
  report is shown, never answered with another request, so nothing here pulls
  against Telecom or the system output switcher. Everything is unregistered on
  hangup.

`BLUETOOTH_CONNECT` is still not requested at runtime: none of these calls need
it (`AudioManager` and Telecom do the Bluetooth work themselves).

**Not verified on hardware** beyond the unit tests: plugging a headset during a
call, Bluetooth SCO below API 31, and whether every OEM's Telecom honours
`setAudioRoute` for a self-managed call. With no headset,
`adb shell dumpsys audio` during a live call should still show:

```
Active communication device: AudioDeviceAttributes: role:output type:speaker
- Actual mode = MODE_IN_COMMUNICATION
```

### `voice-moderation` is handled, because ignoring it leaves a hot microphone

The server sends `voice-moderation` to the sanctioned participant **and then
drops their peer**, so the target never receives their own `peer-left`. A client
that ignores the frame keeps a frozen roster, a foreground service, and an open
microphone: somebody removed from a call is still recording. That is a safety
bug, not a missing feature, and it is why this is handled before anything
cosmetic.

- `disconnected` leaves the call outright.
- `moved` follows `movedToChannelId` with an ordinary `join-voice-room`, which
  re-runs every server-side admission check, so a forged or replayed frame can
  never place a client somewhere the server would not have admitted it anyway.
  The frame carries no channel *name* and there is no endpoint to ask for one,
  so the bar reads "In voice" until the roster names it.
- `muted` / `unmuted` are informational: the server has already applied them.
- Every action is guarded to the room this client is actually in, so a stale or
  forged frame about some other channel does nothing.
- The `message` is rendered **verbatim**. The server writes the whole sentence
  precisely so that a client which renders nothing else is a correct client.

Verified end to end: with two clients in a room, `POST
/api/servers/:id/members/:userId/voice-disconnect` produced, on the target's
phone, the snackbar "A moderator disconnected you from voice.", the call bar
gone, the foreground service gone, and `dumpsys audio` showing `rec stop` for
the app's `VOICE_COMMUNICATION` session at that second.

### The foreground service is the feature, not the plumbing

Android stops a backgrounded app's threads, and a foreground service with a
visible notification is the only sanctioned exemption. `VoiceService` is started
**before the microphone is touched**, because Android 14 and later refuse a
`microphone`-typed service started the other way round, and it holds no call
state: `VoiceController` owns the mesh and lives on the `Application`, so a
service restart cannot desynchronise the two. The service is `START_NOT_STICKY`,
because a call the system restarted without its signalling socket is a
notification with nothing behind it.

It does own one piece of *ordering*, and that is deliberate. See the screen
sharing section below.

**Swiping pqp out of Recents during a call does not end the call.** The manifest
sets no `android:stopWithTask`, so Android delivers `onTaskRemoved` to a running
foreground service and then leaves it running: the call carries on behind its
ongoing notification, and the Hang up action on that notification is how it
ends. This is what every other voice app does, so `VoiceService` deliberately
does not hang up on task removal, and there is a comment at the site saying so.

`POST_NOTIFICATIONS` is requested alongside `RECORD_AUDIO`. Only the microphone
gates the call, but a refused notification leaves a call running that nothing on
screen mentions.

Audio uses `MODE_IN_COMMUNICATION` with a `USAGE_VOICE_COMMUNICATION` focus
request, which is what puts the volume rocker on the call stream and turns on
the platform's echo cancellation.

### DM calls ring, and the ring is foreground only

A conversation call is an ordinary voice room on the conversation's channel id:
same `join-voice-room`, same pinned transport, same roster. What makes it a
call is the ring, and that is five frames in `packages/shared/src/signaling.ts`
(`call-ring`, `call-decline`, `call-incoming`, `call-ring-cancelled`,
`call-declined`).

Three rules carry over from the web client and each one is a bug if it is
broken:

1. **The ring waits for the room.** The server only accepts `call-ring` from a
   live peer of exactly that room, so it is sent when the voice state says the
   join is connected, never on the tap. Sent early it is dropped in silence and
   nobody's phone rings.
2. **Answering is joining.** There is no accept frame. `CallEffect.JoinCall`
   is the whole answer, and the server stops ringing the account's other
   devices itself.
3. **Dismissing the card sends nothing.** Decline tells the caller no; the
   cross is silence on this device only, and the call stays joinable while the
   caller keeps ringing.

The decisions live in `CallMachine`, a pure function with no Android in it, so
they are pinned by plain JVM tests (`CallMachineTest`, 25 of them) rather than
by an emulator. `CallController` owns the socket, the clocks and the ringtone
and does what the machine says. `CallFramesTest` reads the shared schemas off
disk the way the rest of `protocol/` does, so a renamed frame fails the Android
build instead of becoming a phone that never rings.

The ringtone is the phone's own, on the ringtone stream, so the volume rocker
and the silent switch apply as they would to a phone call. Silent is silent,
vibrate is vibrate, and Do Not Disturb wins outright; the card appears in every
case, only the noise is gated.

**Foreground only.** A ring with the app closed needs a push that wakes the
process, and the FCM server leg does not exist (see the push row above). Nothing
here is verified on hardware yet: it compiles, the state machine is tested, and
no two phones have rung each other.

### What voice is verified to do, and what it is not

Tested with **two emulators in one room** on two separate dev-bypass accounts,
which is the only arrangement that exercises anything a single client cannot.

**"Connected" is not evidence, so the app measures.** `VoiceStats.kt` reads
`getStats()` every three seconds and logs one line per peer under `pqp.voice`,
naming the selected ICE candidate pair as well as the counters. A connection
that has been up for eight seconds and has received **zero** audio packets is
reported as `Silent`, which counts as unreachable and puts *Cannot reach
everyone in this call* in the call bar. `PeerConnectionState.CONNECTED` is never
allowed to stand in for "somebody can hear somebody" again.

The line, from a real two-client call:

```
peer d25cad61-… pair=srflx/srflx udp audio rx=282301B/7271pkt tx=281956B/7281pkt
  samples=6900000 concealed=1723 level=0.0001 mic=0.0000 rtt=2ms
```

Read left to right, that is: ICE chose a server-reflexive pair over UDP; 282 kB
in 7,271 packets arrived; 281 kB in 7,281 packets left; **6.9 million PCM
samples were handed to the audio device**, which is the decoder and the playout
side and not just the network; 1,723 samples were concealed, so essentially
nothing was lost; round trip 2 ms. Both clients logged the same shape at the
same time. Audio flows, in both directions, through to the speaker.

**The one thing still not proven is a human ear**, and the reason is the rig
rather than the app. `mic=0.0000` with a tone playing in the room is the
emulator's virtual microphone feeding digital silence: it is not wired to the
host's input, and the emulator console offers no audio command to wire it. So
what crosses the wire is a faithfully encoded, transported, decoded and rendered
stream of **silence**. Everything in the chain except the acoustic ends is
measured; the acoustic ends are the two the emulator does not have.

Screen sharing closes most of that gap by another route, and deliberately: the
capture is *real content* rather than silence, it rides the same peer
connection, the same ICE pair and the same DTLS transport, and it arrives at the
far end and renders. See below.

Also verified between the two clients:

- The permission flow, and the foreground service coming up with
  `types=0x00000080` (`FOREGROUND_SERVICE_TYPE_MICROPHONE`) carrying an ongoing
  `category=call` notification with a Hang up action.
- `join-voice-room` out, `welcome` back, and both call bars reaching **2 in this
  call** with each other in the roster.
- **The politeness rule**, including a mid-call renegotiation *from the polite
  side* (a screen share started by the peer with the lower id) applied cleanly
  with no glare and no dropped offer.
- The moderator eviction, the socket-drop rebuild, and speaker routing, each
  above.

Still known-missing rather than broken: no speaking indicators on mesh, no
push-to-talk, no camera **to send**, and no screen-share audio.
Receiving somebody else's camera arrived later and is described below.

**LiveKit rooms are now joined rather than refused, and the join has been run
for real on an emulator (6 Sep 2026).** Against a local server with the
`livekit` compose profile: `welcome` said `livekit`, the app minted a token,
connected, and LiveKit listed the participant under the WS peer id with one
`MICROPHONE` publication (`audio/red`, DTX). The mute button flipped that
publication to `muted: true` on the SFU. An `lk room join --publish tone.ogg`
bot was subscribed to (LiveKit's own log shows the phone's downtrack for that
one track) and an `lk room join --publish-demo` video bot was not, which is
the audio-only rule doing its job. Hanging up removed the participant from the
SFU and logged `voice.leave`, and walking straight into a `mesh`-pinned channel
logged `voice transport LiveKit -> Mesh; disposing the old engine` and came up
Connected with the screen-share button back. What was **not** heard: audio
itself, because the emulator has no microphone input and nothing was listening
on the host, so the claim is "tracks flow", not "voices flow". Publishing a
screen is deliberately absent on this transport (the button is hidden rather
than left to fail) and `statsFor` answers null, because LiveKit's stats arrive
in the *other* libwebrtc's types. Mesh is untouched.

Watching somebody else's share on this transport was added afterwards and is
**unverified on hardware**: it compiles, the subscription rule and the layer
ceiling are unit-tested, and the wiring is verified by reading, but no phone
has yet drawn a frame that came from an SFU. What that verification needs is
the rig two paragraphs down plus a web participant presenting into the same
`livekit`-pinned channel.

The failure path was also exercised, by accident first: with `LIVEKIT_URL`
pointing at the host's LAN IP the app refused the SFU leg (`CLEARTEXT
communication to 192.168.50.245 not permitted by network security policy`),
left the WS room (server: `voice.join` then `voice.leave`, no ghost) and showed
the "could not reach the voice server" snackbar. It never built a mesh.

**None of that has been run against `sfu.pqp.gg`.** The rig above is a local
container; the hosted media box is a different network path entirely (grey-cloud
DNS straight to the Vultr IP, UDP mux 7882 to 7885, a Let's Encrypt certificate
Caddy owns, and TURN on `turn.pqp.gg` whose TLS half is dead because Caddy owns
443). The first real report from a phone in a production LiveKit room came on
18 Sep 2026 and said only "Não foi possível conectar ao servidor de voz desta
chamada", which was the whole vocabulary this client had.

### Which of the four things went wrong

`SfuJoinFailure.kt` classifies it, `LiveKitEngine` logs it and the toast says
it. The four classes, and what each one means:

| `SfuFailureKind` | What it is | Retried |
|---|---|---|
| `TokenRefused` | `POST /api/voice/token` answered 400, 401, 403, 404 or 429. The seat, the account or the channel, not the network. A 404 is also what a ban looks like. | 429 only |
| `TransportMismatch` | 409 `This room runs peer-to-peer`: the room's pin is not visible to the instance that served the request, or the room was unpinned between `welcome` and the mint. | no |
| `Unreachable` | Nothing answered: an IO or TLS failure to `wss://sfu.pqp.gg`, a 5xx from the mint, or a `Room.connect` that never completed ICE inside livekit-android's own 20 s ceiling. | yes, twice |
| `TimedOut` | The whole sequence ran past `JOIN_TIMEOUT_MS` (45 s, the same budget the web and iOS allow). | no |

Each has its own string in both languages, so the toast is now a first
diagnosis rather than a shrug. The retry is bounded twice, by
`SFU_CONNECT_ATTEMPTS` (3) and by the single 45 s deadline over the whole
sequence, and only `Unreachable` and 429 are tried again: a phone that retries
a refusal cannot be told to stop. The waits are **jittered**, half to one and a
half times the schedule, for the same reason `reconnect-jitter.ts` exists on
the web: the retry is most useful exactly when the SFU has started failing,
which is when every phone in every room is retrying at once, and a fixed
schedule would put all of them on the same two instants.

**The log line.** Fixed field order, fixed field count, `-` for anything
absent, because for a TLS or ICE failure this is the *only* record that exists
anywhere (the server never sees the attempt):

```
sfu-join-failed kind=Unreachable status=- attempt=1 channel=… peer=… detail=…
```

To capture the next one from a phone with USB debugging on:

```bash
adb logcat -c
adb logcat -v time pqp.voice:V AndroidRuntime:E '*:S' | tee /tmp/pqp-voice.log
```

`sfu-join-ok` is the success line, and it carries the SFU URL the token named.

**A failing connect used to report itself twice, and the wrong one won.**
`RTCEngine.onError` raises `Room.onFailToConnect` for anything thrown while the
connection state is CONNECTING, which emits `RoomEvent.FailedToConnect`; then
`Room.connect` throws the same failure with more in it. Both called `fail`,
`fail` is one-shot, and the collector usually got there first, so the
`RoomException.ConnectException` that says whether the signalling socket, TLS
or ICE was the problem went into a `catch` that could no longer do anything
with it. `handshakesInFlight` in `LiveKitEngine` is what stops that, and
`SfuJoinFailureTest` reads the two collector branches off disk to keep it
stopped.

**Local LiveKit rig for a debug build.** The debug network security config
allows cleartext only to `localhost`, `127.0.0.1` and `10.0.2.2`, and the SFU
URL the app dials is whatever the server's `LIVEKIT_URL` says. So run the API
with `LIVEKIT_URL=ws://localhost:7880`, add `adb reverse tcp:7880 tcp:7880` and
`adb reverse tcp:7881 tcp:7881` next to the existing 3001 tunnel, and start
the LiveKit container with `--node-ip <host LAN IP>` so its ICE candidates
point somewhere the guest can route to. The media then goes to that LAN IP
over UDP 7882 (or TCP 7881), which on API 36+ needs the local-network app op:
`adb shell appops set --uid gg.pqp.app.debug ACCESS_LOCAL_NETWORK allow`. A
production build talks `wss://` to a public host and needs none of this.

Two properties of that path are worth stating precisely, because both are the
kind of thing that is easy to believe without checking:

- **It subscribes to audio, screen shares and cameras, and to nothing else.**
  The room is joined with `autoSubscribe = false` and each publication is asked
  for by kind and source, so a source LiveKit adds later is refused by default
  rather than decoded into a `return`. The first version of this path
  auto-subscribed and dropped the frames in the callback, which looks identical
  on screen and is not identical on a mobile bill. `livekitSubscribesTo` is the
  whole decision and is unit-tested. Cameras were refused here until
  `feat/android-livekit-cameras`; what makes them affordable now is not the
  subscription but the delivery rules below.
- **The people already in the room are read from the join response.** LiveKit
  builds them without emitting `ParticipantConnected`, so joining a call in
  progress relies on seeding from `room.remoteParticipants` right after
  `connect()` returns. That is also what subscribes to their microphones.
  `LiveKitPeerIndex.seedAll` is unit-tested; the call site that feeds it is
  verified by reading, because nothing in the module can build a `Room` without
  a device.

### Getting real ICE locally, which is what unblocked all of this

The previous session's voice test failed at `FAILED` on both peers because
`GET /api/ice-servers` was serving **STUN only**: the local `.env` carries
placeholder `VITE_TURN_*` values, and two emulators on one host are on separate
NATs. That is pitfall #1 in `CLAUDE.md` word for word.

The cheapest fix is a TURN server on the host, which also gives both emulators a
STUN server that sees them on the LAN rather than from the public internet, and
that is what the candidate pair above turned out to use. `brew install coturn`,
then a config that binds everywhere and relays on the host's LAN address:

```ini
listening-port=3478
relay-ip=192.168.50.245     # the host's own LAN address, not 127.0.0.1
external-ip=192.168.50.245
min-port=49160
max-port=49220
lt-cred-mech
user=pqp:pqplocal
realm=pqp.local
fingerprint
no-tls
no-dtls
```

```bash
turnserver -c turnserver.conf
# prove it relays before blaming the app:
turnutils_uclient -u pqp -w pqplocal -e <lan-ip> -n 2 -m 1 -y <lan-ip>
```

Then start the API with the credentials in its environment, **not** in `.env`,
which is Rafael's and should stay untouched:

```bash
TURN_URL="turn:<lan-ip>:3478" TURN_USERNAME=pqp TURN_CREDENTIAL=pqplocal \
  pnpm --filter @pqp/server dev
```

`curl -H "Authorization: Bearer dev-local-token" .../api/ice-servers` must now
list a `turn:` entry beside the three STUN ones.

Two notes that cost time. The host's LAN address is a DHCP lease and **it
changes**: it moved once mid-setup here, and coturn fails to bind with
`Can't assign requested address` rather than saying so. And 127.0.0.1 does not
work as the TURN address even through `adb reverse`, because libwebrtc ignores
loopback adapters by default, so it has nothing to bind a TURN port to.

The emulator reaches the host's LAN address over both TCP and UDP, which is
worth knowing on its own: the `10.0.2.2` alias that does not route on this image
is not the only way out.

## Screen sharing, which is the point of the whole exercise

Built, and verified between two clients. **No mobile browser can share a
screen**, because `getDisplayMedia` is not implemented on Android Chrome, so
this is the one capability no pqp user on a phone had at all.

Android makes it considerably easier than iOS did. `MediaProjection` runs in the
app's own process: no broadcast upload extension, no App Group, no Unix domain
socket carrying NV12 between two processes, none of the machinery
`ios/pqp/ScreenShare` exists to work around.

### Sending

The button lives on the call bar and raises Android's own consent dialog, which
only a user gesture can raise. The grant it returns is single use: from Android
15 a fresh one is required per capture session, so nothing caches it.

**The ordering is the feature, and it is enforced by putting the grant inside
the service.** From Android 14 a `MediaProjection` may only be created once a
foreground service of type `mediaProjection` is already running, and
`startForegroundService` is asynchronous: a caller that starts the service and
then immediately builds the projection loses that race and gets a
`SecurityException` from inside `ScreenCapturerAndroid`, where it reads like a
capture failure rather than an ordering one. So the consent Intent travels
*into* `VoiceService` as an extra, and the capture starts from `onStartCommand`
after `startForeground` has returned. There is no way to lose that race.

The type is added to the **running voice service** rather than carried by a
second one, because a projection and the microphone narrating it are one
session. `startForeground` is called again with the reduced type set when the
share stops, which is how a type is dropped.

**Android 10 to 13 needed the type too, and did not get it (fixed 2026-10-13).**
The service declared no foreground type below Android 14, on the theory that
older releases fall back to the manifest. They do not: `startForeground(id, n, 0)`
means "no type" and only `-1` reads the manifest. `getMediaProjection` checks the
*running* type from Android 10, so on every Android 10, 11, 12 and 13 phone a share
died inside the capturer with "Media projections require a foreground service of
type ... MEDIA_PROJECTION" and the call bar said "Android would not start the
screen capture". Everything above was verified on an API 37 emulator only, which is
why nobody saw it; a user on the app reported it. Reproduced and fixed on an API 33
emulator (`voiceForegroundTypes`, pinned for every API level by
`ForegroundTypesTest`). The same applies to anything else that needs a typed
foreground service: test on an Android 13 image, not only on the newest one.

### A bitrate ceiling is not a resolution

The web client shipped a quality menu whose lower rungs all still arrived at
1920x1080: once an encoder has ramped up to the capture size it stays there and
pays a smaller allowance in artefacts rather than in pixels. The browser only
offers `scaleResolutionDownBy` over a capture it sized itself, which is what
`screenScaleFactor` in `client/src/lib/video-quality.ts` exists for.

Android hands us the knob the browser refused to. `MediaProjection` builds a
VirtualDisplay at whatever size we ask for, so `ScreenCaptureProfile` is a real
capture size. The rules, all in `ScreenCapture.kt` and all unit tested:

- The target is **720 lines on the short side**, not the height. A phone is
  shared in portrait, where the height is the long side and "720p" applied to it
  would mean a 720x322 letterbox slot of a phone screen.
- The display's aspect ratio is preserved exactly. A VirtualDisplay of a
  different shape bakes black bars into the pixels, and no layout at the far end
  can remove them.
- Both dimensions are rounded to even numbers. H.264 chroma is defined on 2x2
  blocks and some hardware encoders refuse an odd dimension outright, which
  presents as a share that starts and sends nothing.
- Never an upscale.

The bitrate ceiling is then only a ceiling, split across the mesh because the
presenter uploads a full copy per peer: 3 Mbps of budget, clamped to
500 kbps to 2 Mbps per sender, re-split whenever somebody joins or leaves.
Smaller than the web's 5 Mbps starting budget and 4 Mbps cap on purpose: this is a phone,
on a domestic uplink at best, spending its own battery.

**Verified at the far end, which is the only place worth measuring.** A Pixel
10 Pro emulator (1280x2856) sharing its whole screen logged
`screen capture started at 720x1606@30fps`, and the *receiving* client's
`inbound-rtp` reported:

```
video rx=58541B @720x1606@1fps
```

720x1606 is what `screenCaptureProfileFor(1280, 2856)` computes, and it is what
arrived. The frame rate sits at 1–3 fps because the shared screen was a static
channel list; that is what screen content is supposed to do.

Stopping the share removed the video from the far end's stats cleanly: the
renegotiation dropped the m-line rather than leaving a frozen last frame.

### Receiving

**Both transports.** Sending is mesh-only, watching is not: a phone in a
LiveKit room sees the share and hears it. That is where watch parties happen,
and being able to hear the room but not see the film was the gap.

The mesh's ordinary video path came first, plus a renderer, and it was built
**before** sending was called done because it is the only honest way to see
what sending produces.

On the mesh, an incoming video track carries nothing but a stream id, and the
roster's `cameraStreamId` is what says which one is a camera; everything else
from that peer is a screen (`RemoteVideoIndex`, the same elimination
`classifyVideo` does on the web). On the SFU there is no elimination to do,
because LiveKit labels the publication `SCREEN_SHARE` or `CAMERA`. Either way,
when a participant's roster entry says
`sharingScreen` **and** a track has actually arrived (two conditions, because
the roster is the faster of the two and offering a viewer on it alone puts a
black rectangle in front of people), the call bar grows a "*Name* is sharing a
screen / Watch" row.

Watching opens a full-screen `Dialog` around a `SurfaceViewRenderer`, not a
navigation destination. A share starts and stops on somebody else's schedule, so
it must not be a place in the back stack that outlives it. The renderer is
scaled `SCALE_ASPECT_FIT`: cropping a shared screen to a phone's aspect ratio
hides whatever the presenter was pointing at.

**Two renderers, and the compiler picks.** There are two libwebrtc builds in
this process (`org.webrtc` for the mesh, `livekit.org.webrtc` for the SFU) and
a renderer initialised on one cannot draw the other's frames: it compiles and
then fails at the first frame. So a video leaves a transport as a
`RemoteVideoFeed`, a sealed type with one case per namespace, each carrying the
GL context or the `Room` its own renderer needs, and `RemoteVideoView` is a
`when` over the two. The LiveKit case uses LiveKit's own `SurfaceViewRenderer`
initialised through `Room.initVideoRenderer`, which is the only way to get the
SFU's GL context, and attaches with `addRenderer`. Cameras go through the same
type and the same two renderers; the only thing they change is the scaling,
`SCALE_ASPECT_FILL` for a small tile and fit everywhere else.

**What the SFU is asked for, and when.** Two rules, both about the bill, and
both mirroring the web:

- **Nothing flows until somebody taps Watch.** The publication is subscribed
  and immediately `setEnabled(false)`, and only the open viewer lifts it
  (`VoiceTransport.setWatchingScreen`, driven by a `DisposableEffect` around
  the dialog). So a share in a room this phone is only listening to costs a
  signalling frame and no video. The back gesture, the presenter stopping and
  the call ending all pass through the same dispose, so a share cannot be left
  flowing to nobody.
- **The layer is capped at 720p, or 360p on a metered link**
  (`screenReceiveLayerFor`, tested). The presenter publishes simulcast layers,
  so there is a phone-sized copy on the server to ask for. `HIGH` is never
  asked for, because it is the SDK's resting value and means "whatever the
  publisher's top layer is". The metered signal is
  `ConnectivityManager.isActiveNetworkMetered`, read each time a layer is
  chosen, so a phone that leaves Wi-Fi mid-call is noticed by the next share it
  opens.

**Adaptive stream is off here, and that is the opposite of the web's setting.**
It is a difference between the two SDKs, not a preference. In livekit-client
the two compose: the library measures the element and a manual
`setVideoQuality` is a ceiling over that measurement. In livekit-android 2.28.1
they do not compose, they replace each other:
`RemoteTrackPublication.setEnabled` and `setVideoQuality` both begin
`if (isAutoManaged()) return`, and `isAutoManaged` is the track's
`autoManageVideo`, which the room sets from `adaptiveStream` (read from the
2.28.1 bytecode). With adaptive stream on, both controls above would compile,
run, and do nothing. The thing that most needs controlling is also the case a
measurement cannot see: a share nobody has opened has no renderer, so it has no
computed visibility and is delivered until one is attached and removed. The
viewer is a full-screen dialog, so there is little else for a measurement to
find that `screenReceiveLayerFor` does not already know.

**A share's sound is carried on the SFU**, and only there: the mesh path
never announced an `audioStreamId` from this client and the web's
`screenAudioStreamId` is not read yet. The `SCREEN_SHARE_AUDIO` publication is
subscribed with the voice, silenced by deafen like everything else, never
counted as the presenter being audible, and gated on the roster having
announced the share, exactly as `audibleScreenPeerIds` does on the web: an
unannounced publication stays silent.

`set-sharing-screen` is sent **after** the capture is alive, and
`screen-share-denied` (the server's `SCREEN_SHARE_LIMIT`, 2 on mesh) tears the
capture down rather than leaving a live projection nobody can see.

### Sending on the SFU, which is where a watch party actually happens

The share button used to be hidden on a LiveKit room, and `screenShareSupported`
was literally `transport == mesh`. That hid it on exactly the rooms a watch
party runs in: `server/src/voice/transport-policy.ts` pins a listed community
or a server of ten or more to the SFU, so a host on Android could not present
at the one event the feature exists for. Both engines publish a screen now.

**The button follows the permission, not the transport.** `welcome.canStream`
is the answer, and the server has already decided which question it was: STREAM
in a plain voice channel, START_WATCH_PARTY in a `watch_party` one
(`canStartWatchPartyStream`). This client asks one thing and never compares
channel types. Absent on the wire reads as `canSpeak`, which is the shared
schema's own rule and the safe direction, since a listen-only seat must not be
offered a share button. `voice-speak-changed` carries the same bit optionally,
so a moderator can stop a broadcast mid-party; absent there leaves the answer
alone rather than retiring the button on every self-host whose server predates
the field.

**Not `setScreenShareEnabled`.** The one-line SDK entry point starts LiveKit's
own foreground service to carry the `mediaProjection` type, and this app already
runs one that already juggles that type for the mesh path. Two services fighting
over one projection is either a duplicate notification or a lost grant. So the
track is built by hand: `createScreencastTrack`, then `startCapture()`, then
`publishVideoTrack`. The ordering rule is unchanged and is the same one the mesh
path obeys: consent, then a foreground service already carrying
`mediaProjection`, and only then may the projection be created.

**`Track.Source.SCREEN_SHARE` is not cosmetic.** The HLS egress lists the room's
participants and takes the first track whose source is `SCREEN_SHARE`
(`defaultFindTracks` in `server/src/voice/hls-egress.ts`). Publishing the same
pixels under any other source is a share every human in the room can see and no
watch party can transcode.

**The token is a ceiling, never a permission.** This is the correction that
matters most, and it was a moderation bypass before review caught it.

`VoiceSessionResponse.stream` is minted once, at connect, and the SFU token
carrying it is never re-minted. So when a moderator takes the stage away
mid-party, the server stops relaying the roster claim and stops the egress, but
the LiveKit grant this phone is holding stays valid. An engine that remembered
only that grant let the revoked presenter press share again and go straight back
on air: the revocation was a suggestion they took once. At a hosted event, where
the host deciding who broadcasts is the entire point, that is the worst place
for it.

So publishing needs **both** answers, every time (`canPublishScreenNow`): the
token's ceiling AND the roster's live answer, which arrives on `welcome` and on
every `voice-speak-changed` through `VoiceTransport.setCanPublishScreen`, the
twin of `setCanPublishAudio`. Revoking also takes down a share already running,
because the moderator's decision has to reach the wire rather than only the
button. A fresh engine starts out refusing until it has been told, so the
promotion path cannot hand the stage back to somebody who lost it just because
the room grew.

Mesh implements that method as a no-op, and that is the difference between the
transports rather than an omission: a mesh share is a track on peer connections
this device owns, with no server-side grant to outlive a revocation.

**One publish at a time, and the room never keeps what nobody is driving.**
Publishing is a capture, a track and an awaited publish, and four ordinary
things can happen in between: the person stops, the room promotes (at four
participants, which this client follows, so an engine swap mid-share is a
Saturday event rather than an edge case), the share is restarted quickly, or the
old capturer's `onStop` arrives late. Each one used to be able to publish a
stopped track, publish into a room being disconnected, or tear down the share
that was working. `ScreenPublishGuard` is a generation counter answering one
question for all four: is the thing that just finished still the thing we are
doing. A publish that lands stale is undone rather than left in the room.

**A failed unpublish is retried.** It used to be logged and forgotten, which is
the quietest bad outcome here: the presenter's UI says they stopped, their
capture really has stopped, and everybody else keeps a frozen rectangle with no
way to know it is stale. Bounded and short, because by then the local track is
already stopped and this is chasing a server-side row, not keeping a feature
alive.

**Simulcast off, `MAINTAIN_RESOLUTION`, 2 Mbps.** The web publishes a screen the
same way and for the same reason: the egress transcodes from the published
track, so a second low layer buys the ladder nothing and costs this phone a
second encoder. The ceiling does not scale with the room, unlike
`meshScreenBitrate`, because on the SFU the phone uploads exactly once however
many people watch. `StageRuleTest` pins that difference.

**A promotion still stops the share, and now the button comes back.** The mesh
engine is disposed with its capture, and from Android 15 a fresh projection
grant is required per capture session anyway, so a share cannot be carried
across. What changed is that `screenShareSupported` survives the promotion, so
the host presses the button again instead of watching it disappear for the rest
of the call.

**What is not verified: any of it, on a device.** No screen has been published
to a LiveKit room from this code. The moderation rule, the generation guard and
the retry policy are pure and tested, and the fact that every permission path
tells the transport both halves is checked by reading `VoiceController.kt`;
what none of that proves is the behaviour of a real `MediaProjection`, a real
SFU and a real moderator pressing the button. It compiles, it is shaped like the web's
publisher and the LiveKit API it calls was read out of the 2.28.1 bytecode
rather than from memory, and the pure rules around it are tested. Whether a
phone's capture actually reaches the SFU, whether the egress finds it, and
whether the picture that comes out is watchable all need a phone, a LiveKit
room and somebody looking at the result.

### What screen sharing still does not do

No **screen audio out of this device**. `MediaProjection` can record device
playback from Android 10, but only from apps that allow it, so a system-audio
track nobody can rely on would be worse than an honest silent share.
`audioStreamId` is therefore always null, which the protocol already treats as
the common case. Hearing somebody *else's* share is a different question and is
answered above, on the SFU.

No window or app picker of our own: Android's consent dialog offers "one app"
or "entire screen", and that is the platform's choice to present, not ours. No
quality menu: there is one rung, and it is 720 lines.

## Watch party, the HLS path

A watch party's audience does not join the call. That is the entire economy of
the feature: a viewer costs one playlist reader and nothing on the media
server, so six hundred people can watch a room that seats eight. On 5 September
a Twitch watch party sent 212 signups in twenty minutes at a mesh room with a
limit of eight, and every one of them was refused. Android had no watch surface
at all until this: the two frames arrived and nothing drew them.

### The seam, exactly

The server transcodes the presenter's LiveKit screen share into an HLS
playlist (`server/src/voice/hls-egress.ts`) and tells clients about it on two
frames, both defined in `packages/shared/src/live-hls.ts`:

| Frame | Who gets it | Carries |
|---|---|---|
| `voice-stream` | seats in the room | `{ channelId, stream \| null }` |
| `channel-live` | everybody with VIEW on the channel, seat or not | `{ channelId, stream \| null, watching }` |

`channel-live` arrives at socket auth for every live channel this account may
see, again whenever the egress starts, stops or changes URL, and on the
server's audience keyframe clock (30 s) while the channel is live or watched.
`GET /api/channels/:id/live` answers the same thing over HTTP, for a screen
opened before the socket said anything.

To be counted, a client sends `watch-live { channelId, watching }`. That is the
**only** frame the audience path sends. No `join-voice-room`, no
`POST /api/voice/token`, no `PeerConnection`, no LiveKit `Room`, and therefore
no microphone permission: watching asks for no device at all. The server checks
VIEW, counts the *socket*, and refuses to double count one that already holds a
seat. `gg.pqp.app.watch.WatchLiveStore` is that path and it has no reference to
`VoiceController`, which is what makes "seatless" structural rather than a
promise. `WatchLiveStoreTest` asserts the exact frames that leave the phone, by
type, in order, because a regression that quietly joined the call would still
play a picture on a laptop with two viewers and would only show up at the
event.

### The URL is a credential, and it changes every thirty seconds

`hlsUrl` is `/api/voice/hls-playlist/<channel>/<startedAt>?t=<token>`, and the
token is minted **per recipient**, bound to that user, channel and session
(`server/src/voice/hls-viewer-token.ts`). Two consequences that shape the
player:

- **No `Authorization` header, anywhere.** The `?t=` exists precisely so no
  header is needed. A Media3 `DefaultHttpDataSource` applies its default
  headers to every request it makes, and the segment lines inside the playlist
  are presigned absolutes on the bucket's own origin, so a bearer set on the
  data source would send a user's Clerk-derived token to R2. The player sets
  none.
- **A new URL is not a new stream.** The audience keyframe restamps the token
  twice a minute, so `hlsUrl` is a different string every thirty seconds for a
  stream nobody touched. `watchSourceChanged` compares `startedAt` (the egress
  session) and nothing else. Re-attaching on the URL would rebuffer every
  viewer twice a minute for the whole party, and would read as a bad
  connection rather than as one line of code.

### The player

`media3-exoplayer-hls`, a new artifact: `media3-exoplayer` alone has no `.m3u8`
parser at all. It is told twice that this is HLS, because the path has no
`.m3u8` extension for anything to sniff: `MimeTypes.APPLICATION_M3U8` on the
media item, and an explicit `HlsMediaSource.Factory` on the player.

The second one is the load-bearing half. `DefaultMediaSourceFactory` finds the
HLS source by **reflection**, so nothing in this module would reference it and
R8 is entitled to strip it out of the release build: debug plays, the signed
sideload APK does not, and the only symptom is a playback error. Naming the
class is a reference. Same reasoning as registering the GIF decoder by hand in
`PqpApplication` rather than trusting a `META-INF/services` entry through the
shrinker.

`HlsWatchdog` is a port of the web's `client/src/lib/hls-stall.ts`, sharing
most of its numbers on purpose, and it exists because Media3's own retry
cannot fix the failure that actually happens: the *session* changed. Four
triggers, each one something seen at a party:

- a fatal `PlaybackException`;
- `STATE_ENDED`, which is `#EXT-X-ENDLIST`. LiveKit writes it when the egress
  stops, and a reused `live.m3u8` stays that finished VOD until the next share
  overwrites it. A player handed one plays to the end and freezes on a black
  frame, which is exactly what the web hit on 7 September;
- buffering for more than 12 s with nothing playing (raised from 8 s once the
  player started running a `DefaultLoadControl` with a real, legitimate 8 s
  refill window after a stall — see "A deep buffer needed a slower trigger
  finger" below);
- the playlist's media sequence not advancing for 15 s, which is what a dead
  egress looks like while the playlist still answers 200.

Each of those refetches `GET /api/channels/:id/live` for the new session. Three
inside five minutes and the stream is called dead: a button, not a spinner,
because a phone retrying forever is somebody's data plan.

**The token is renewed on a clock, not on a failure.** `HLS_VIEWER_TOKEN_TTL_MS`
is an hour and a film is longer, so the token stamped into the attached URL
expires mid-party if nothing is done: the proxy answers 401 and the recovery is
a fatal error plus a reconnect. That recovery works and is not good enough, so
the swap is scheduled at fifty minutes instead, re-attaching with the URL the
audience keyframe has already restamped. iOS renews at the same moment for the
same reason (`WatchStreamSwap`), and the two were written without either side
reading the other. `WatchSourceTest` pins the margin against the TTL and
against the keyframe cadence that supplies the replacement.

Backgrounding pauses and coming back seeks to the live edge, rather than
resuming ten minutes behind everybody else. This app's foreground-service
exemption is for a *call*; a film does not get one.

### A hardcoded live offset held the playhead on the tip, and it stalled once a second

**#480 (2026-09-12) sat the player 6 s behind live and stalled it every four
seconds in production**, hours after shipping, because the numbers assumed
the wrong segment length. `HlsLiveEdge.kt` set an explicit
`MediaItem.LiveConfiguration` — `TARGET_OFFSET_MS = 6_000`,
`MIN_OFFSET_MS = 4_000`, `MAX_OFFSET_MS = 8_000` — applied in
`ui/WatchPane.kt` right before `player.prepare()`. Those were three, two and
four **segments** at the 2 s `LIVE_HLS_SEGMENT_SECONDS` production ran that
day. `LIVE_HLS_SEGMENT_SECONDS` moved to 4 s the same day (#495), and nobody
touched these millisecond constants, so in real segment terms they silently
became 1.5, 1 and 2 segments: a band hugging the bleeding tip of the
playlist instead of sitting comfortably behind it.

**The mechanism, exactly.** Media3's `DefaultLivePlaybackSpeedControl`
continuously adjusts playback rate (up to `MAX_PLAYBACK_SPEED = 1.5`) to
hold the actual live offset inside that band. A live playlist only grows one
segment at a time, once per target duration, so a player pinned to a single
segment's distance from the edge exhausts that one segment of runway in
about one target duration (4 s) and then has nothing published left to
decode — genuinely nothing exists there yet, not a bug in the request path.
It stalls (`Player.STATE_BUFFERING`), the next segment appears on the next
playlist refresh, playback resumes (`Player.STATE_READY`) for another ~4 s,
and the cycle repeats: play a segment, hit the tip, wait for the next one,
forever. That reads to a viewer as "plays a few seconds, pauses, reloads,
over and over," and the period is one target duration because the band was
never wider than one segment to begin with.

This is a **different** failure from `HlsWatchdog`'s reconnect
(`stallMs = 8_000` at the time, `sequenceStuckMs = 15_000`, both above; see
"A deep buffer needed a slower trigger finger" below for why `stallMs` moved
to 12_000): each micro-stall
here is a real, short, genuine rebuffer that Media3 resolves on its own well
under 8 s, so `watchdog.onPlaying()` keeps resetting the stall clock and a
full reconnect (a new `MediaItem`, `attempt += 1`) never fires. Nothing was
"broken" in the sense of an exception or a dead stream; the configured band
was simply the wrong width for the segment length actually running.

**Fixed** by not fighting the playlist with a guessed constant at all.
`ui/WatchPane.kt` no longer calls `setLiveConfiguration`. With none set, and
with no `#EXT-X-SERVER-CONTROL` in this playlist (there is none), Media3
resolves `targetLiveOffsetUs` itself as `3 * targetDurationUs`, read off the
manifest it is actually playing (confirmed against the androidx/media
source, `HlsMediaPeriod`'s live-offset fallback,
[PR #8764](https://github.com/androidx/media/pull/8764)) — the same ratio
`HlsLiveEdge.kt` documents, computed from the real segment length instead of
one baked in at build time. Correct at 2 s segments, correct at 4 s, correct
at whatever `LIVE_HLS_SEGMENT_SECONDS` is set to next, with no client
release required to follow it.

**To confirm the mechanism from a live device** (no app rebuild needed,
since this build has no `AnalyticsListener`/`EventLogger` wired in, so there
is no per-event Media3 log line to grep for):

```
adb logcat --pid=$(adb shell pidof -s gg.pqp.app) -v time
```

Watch the timestamps of the stalls in the UI against this stream while a
watch party is live. A tight, near-exact ~4 s (one `LIVE_HLS_SEGMENT_SECONDS`)
period between pauses, each one resolving on its own within a second or two,
is this mechanism. A period of 8 s or more, coinciding with the picture
jumping to a new live position rather than continuing forward, is
`HlsWatchdog`'s reconnect path instead
(`ui/WatchPane.kt`, the `WatchdogDecision.Reconnect` branch) — a different
bug with a different fix. Attaching `androidx.media3.exoplayer.util.EventLogger`
as an `AnalyticsListener` would turn this from a timing inference into a
`state [... BUFFERING]` log line per transition; it is not wired in today
and is a reasonable fast follow, not part of this fix.

Pinned by `HlsLiveEdgeTest`, which asserts the ratios rather than a
millisecond figure, and by a source check that `ui/WatchPane.kt` does not
reintroduce `setLiveConfiguration`.

### A deep buffer needed a slower trigger finger (2026-09-12)

The no-`LiveConfiguration` fix above shipped and cleared the once-a-segment
loop, and the same day the owner reported it on the new APK anyway:
"android is better but still too close a buffer... it pauses every now and
then. can we guarantee it will load enough?" Media3's own fallback holds
exactly 3 target durations of cushion (12 s at 4 s segments) with no
configurable floor or ceiling — correct in *ratio*, but a fixed ratio with no
slack either side of it is still a thin margin against an ordinary publish
hiccup, and Farol's review of the same PR separately flagged that dropping
`setLiveConfiguration` had also dropped its `1.5f` playback-speed catch-up
cap.

**Fixed** by going back to an explicit `LiveConfiguration`, deeper this time
and never a millisecond guess: `HlsLiveEdge.TARGET_DURATION_MULTIPLIER` moved
3 → 5 (20 s at 4 s), `MIN_DURATION_MULTIPLIER` 2 → 3 (12 s), and
`MAX_DURATION_MULTIPLIER` 6 → 10 (40 s, still inside the 60 s playlist
window). `offsetsFor` also clamps all three against `LIVE_WINDOW_MS` (a
hand-copy of the proxy's 60 s window) so the multipliers stay sane past a 4 s
segment: the max offset is floored to `LIVE_WINDOW_MS - 2 * target` once 10x
the target would otherwise exceed the window (first true at a 6 s segment,
where 10x is exactly 60 s), and the target itself is capped at half the
window so there is always room for the max-offset slack in front of it.

Farol's review of that PR (1/5, seven inline MEDIUMs) caught three more
things worth a second commit before merge:

1. **The join itself, not just the correction, has to start on the real
   target.** `ui/WatchPane.kt`'s first attempt attached with no
   `LiveConfiguration` at all, same as the #498 fix, and relied on the poll
   below to correct it once the manifest loaded. That is wrong on its own
   terms: `DefaultLivePlaybackSpeedControl` only closes the gap between the
   *current* offset and the target at `MAX_PLAYBACK_SPEED` (1.05x), so
   joining on Media3's own 3x fallback (12 s) and correcting the target to
   20 s only once the manifest loads would spend the first four and a half
   minutes of every watch drifting the last 8 s open — on the very shallow
   buffer the "still too close" report was about. Fixed: the initial
   `MediaItem` now carries a real `LiveConfiguration` too, built from
   `HlsLiveEdge.ASSUMED_TARGET_DURATION_MS` (4 s, today's
   `LIVE_HLS_SEGMENT_SECONDS`) run through the same `offsetsFor` ratios. The
   join lands at the real 20 s target immediately; the poll below only
   replaces the item if the manifest's real target duration turns out to
   *differ* from the assumption, which is the ordinary attach's common case
   and costs nothing extra.
2. **The manifest poll must not give up.** The first version polled 30 times
   at 150 ms (4.5 s) and left the assumption uncorrected forever past that.
   There is no bounded worst case for a first playlist fetch, so the poll is
   now an unbounded loop, safe because it is cancelled for free the moment
   its `LaunchedEffect` is — a reattach (`attempt` or `startedAt` changing)
   or the pane leaving composition both cancel it along with everything else
   the effect started. It never outlives the attach it belongs to.
3. **The window clamp needed documented, tested edges**, not just a
   description of the common case. `HlsLiveEdgeTest` now pins `offsetsFor`'s
   ordering and window bound at 2/4/6/8/10 s targets, and the exact point
   the max-offset clamp starts biting (unclamped at 4 s, clamped from 6 s
   on).

The `1.5f` playback-speed cap came back too, but lower:
`setMaxPlaybackSpeed(1.05f)` / `setMinPlaybackSpeed(0.97f)`, gentle enough
that closing a lag is an inaudible nudge over tens of seconds rather than
pitch-shifted catch-up, which is the right trade once the cushion itself is
carrying the resilience.

The `LiveConfiguration` alone only decides where the playhead sits; whether a
buffer that *deep* is actually sitting behind it is `DefaultLoadControl`'s
job, and the ExoPlayer in `ui/WatchPane.kt` did not have one — it ran on
Media3's own defaults (15 s / 50 s / 2.5 s / 5 s), noticeably shallower than
the new 20 s target. It is built once, before any manifest exists to read a
real target duration off, so it is sized off `ASSUMED_TARGET_DURATION_MS`
rather than `offsetsFor`: `setBufferDurationsMs(minBufferMs = 20_000,
maxBufferMs = 60_000, bufferForPlaybackMs = 4_000,
bufferForPlaybackAfterRebufferMs = 8_000)`, expressed in `HlsLiveEdge` as 1x,
2x and `TARGET_DURATION_MULTIPLIER`x the assumption plus the window ceiling,
never as independent literals — roughly two segments before first play, up
to 60 s held (never asking the proxy for more than it can serve), and about
two segments refilled before resuming from a stall rather than the default
one, because resuming into another immediate stall on the very next tick of
jitter is worse than waiting one extra segment to resume solidly.

Because that load control is fixed for the whole session, it only actually
*covers* `offsetsFor`'s live-edge target at the assumed 4 s segment length
itself — `HlsLiveEdgeTest` proves the floor holds exactly there and no
longer past it (6 s, 8 s, 10 s). An operator move of
`LIVE_HLS_SEGMENT_SECONDS` beyond `ASSUMED_TARGET_DURATION_MS` needs a
client release alongside it — a new assumption *and* a rebuilt load control —
not just a config change, even though `offsetsFor`'s own window clamp keeps
the live-edge numbers themselves well-formed well past that point.

That last number is exactly `HlsWatchdog`'s `stallMs` from the previous
section, which is the trap: after a real stall, Media3 will now legitimately
sit in `STATE_BUFFERING` for up to 8 s on purpose, refilling, and
`HlsWatchdog.onBuffering` cannot tell that apart from a dead source by state
alone — both look like "buffering, position frozen." A `stallMs` at 8_000
could therefore call a healthy, about-to-resume refill dead in the same
instant it was going to recover. `stallMs` moved 8_000 → 12_000, 4 s of
margin over the refill window and still under `sequenceStuckMs`'s 15_000, so
a legitimate deep-buffer refill and the "give up" verdict no longer race.
`HlsWatchdog`'s own doc comment on `stallMs` carries this coupling forward:
if either number moves again, the other has to be re-read against it.

Pinned by `HlsLiveEdgeTest` (the new ratios and playback-speed constants) and
by a new `HlsWatchdogTest` case asserting that an 8 s buffering spell — the
`DefaultLoadControl`'s own designed refill window — does not trip the
default watchdog.

### What it looks like

An `AO VIVO` pill on the channel row, so a person scrolling the list can find
the party. Opening the channel puts a 16:9 player above the transcript with the
audience count and the delay under it, and a tap on the corner takes it full
screen. Watching is one tap, costs nobody a seat, and is the whole offer on
this screen for anybody who is not running the party: the join button in the
app bar is drawn only for somebody who may actually have a seat. See "The seat,
and who is offered one" below.

The pane draws **nothing** on a voice channel with no watch party. Not a
placeholder, not an apology for a stream that was never running.

### What it says when it cannot work

Every state has words, in Portuguese, and none of them is a black rectangle:

| State | pt-BR |
|---|---|
| live, no picture yet | Esperando a imagem chegar |
| stalled, refetching | A transmissão travou, reconectando |
| given up | A transmissão caiu, plus **Tentar de novo** |
| the stream stopped | A transmissão acabou / Quem estava na call continua lá. |

A stream the server says is over outranks both trouble states, so nobody is
offered a retry button for something no retry can bring back.

### What is verified, and what is not

On this machine: the module compiles debug and release, R8 and the resource
shrinker survive the new artifact, `lintVitalRelease` passes, and the unit
suite is green including 40 new tests. Every one of those was proven by
breaking the code it covers and watching it fail by name.

On a Pixel 10 Pro emulator (API 37) against a local API with the dev bypass:

- **The seatless path, measured rather than argued.** Opening the seeded voice
  channel took `GET /api/channels/:id/live` from
  `{"watching":0,"participants":0}` to `{"watching":1,"participants":0}`, and
  leaving it put the count back. A watcher, and no seat.
- **The player decodes a real HLS playlist.** With a temporary local patch
  feeding the pane a public test playlist (reverted; not in the branch), video
  rendered above the transcript with `AO VIVO`, `3 assistindo` and `~10s de
  atraso` on a device set to pt-BR, and fullscreen handed the same player
  between two `PlayerView`s without dropping playback.
- **A channel with nothing live is untouched.** No pane on a plain voice
  channel and none on a text channel, which is the check that matters for the
  `ChatScreen` restructure.
- **No crash.** `logcat` carries nothing from the app across the whole session.

**Not verified: our own stream, end to end.** That test played somebody else's
playlist. Untested against the real thing: the `?t=` viewer token at the
playlist proxy, the master playlist and its rungs, ladder switching, whether
the delay badge is honest about our transcode, and whether a share that dies
and restarts mid-party is followed (the `startedAt` rule and `HlsWatchdog` are
unit-tested, and the wiring around them has never seen a real session change).
Also untested: a real phone on mobile data with the screen off, because an
emulator's lifecycle and network are not a phone's. Say so rather than
reporting green.

### The seat, and who is offered one

A watch party's audience is seatless, and until this the phone enforced that on
the way **out** and not on the way **in**. `Channel.isVoice` answers true for
`watch_party` as well as `voice`, so `chat.joinVoice` in the app bar was drawn
for a watch party: a green button putting a viewer on the media box for
something the pane right above it plays for free. At five hundred viewers that
is the exact cost the HLS path exists to avoid. The web stopped offering it in
#436; this client had not followed.

**It could not be a blanket removal.** The host is the reason the screen-share
work exists, and the phone could not tell a host from a viewer before joining:
`welcome.canStream` is the answer and `welcome` only arrives once the seat is
already taken.

`watch-party-update` is what closes that, and it is why the frame came off the
deliberately-ignored list. It carries `viewerRole`, resolved **per recipient**
by the server, and `catchUpWatchParties` sends one at socket auth for every
active party this account may see, so the answer is here before anybody can tap
anything. `stage.invited` rides along and is public on the wire (who is UP is
public, who is ASKING is not), so an invited guest recognises themselves with no
second request.

The rule itself is `mayTakeWatchPartySeat` in
`android/.../watch/WatchPartySeat.kt`, a transcription of the function of the
same name in `packages/shared/src/watch-party-session.ts`: the one the server
refuses `join-voice-room` with, and the one the web panel draws from. Three
implementations of a permission rule is how they drift, so this one is meant to
read as a copy: same name, same terms, same order. Who is let in: the host and
co-hosts by name, anybody invited up to speak, and everybody once a host turns
voice on. A channel with **no active party is not a closed room** and joins like
the ordinary voice room it is.

Two things it gets deliberately wrong, both stated rather than hidden:

- **`canStartWatchParty` is always false here.** The phone models no permission
  bits. Staff who hold `START_WATCH_PARTY` and are neither the host nor a
  co-host of the party currently running see no join button while it runs. A tap
  they never get is a smaller failure than a seat sold to five hundred viewers,
  and the parameter is kept so wiring a real answer in later is one line.
- **A `draft` party is invisible to a viewer**, so the phone sees no party and
  offers the button, and the server refuses. That is not new and the web has the
  same blind spot; what makes it survivable is the deadline below, which turns
  it into a sentence instead of a spinner.

**`voiceEnabled` arrives with the change that turns voice off by default.** A
server that has never heard of it sends no such key, and it ran watch parties as
ordinary voice rooms, so the decoder reads an absent key as **on**
(`LEGACY_VOICE_ENABLED`). Reading it as off would hide the button on exactly the
servers that would have honoured the join, which is the mirror of the bug being
fixed. Pinned by `a party from a server that has never heard of voiceEnabled
reads as voice on`.

### A join that is refused now says so

`join-voice-room` has no acknowledgement, and **most refusals send no frame at
all**: `refuseResume()` in `server/src/ws/voice.ts` sends `voice-join-refused`
only when the join carried a `resumePeerId`, which a first join never does. So
a timed-out account, a lost CONNECT bit, a blocked DM, a channel that went away,
a seat in a watch party that is not yours, and an ordinary dropped packet all
produced the same thing here: silence, and a call bar reading `Entrando…` until
somebody killed the app.

`JoinWatchdog` ends every one of them. Twelve seconds, the same
`JOIN_TIMEOUT_MS` the web client uses and asserted against that file so the two
cannot drift. It covers the socket leg only; the media leg after `welcome` keeps
its own 45 s deadline inside `LiveKitEngine`, which ends in one of the four
refusals in the table above rather than a single sentence. On expiry the app sends `leave-voice-room`
first, because "nothing came back" is not "the server never saw it" and a lost
`welcome` leaves a seat on everybody's roster; then it stops and says *Não deu
para entrar na call. Tenta de novo.*

It does not retry. The likeliest causes are not transient, and a person told
what happened taps the button again in one gesture, while a phone retrying a
refusal in a loop cannot be told to stop. The **media** leg is the one
exception, and a narrow one: a classified `Unreachable` (or a 429) is tried up
to `SFU_CONNECT_ATTEMPTS` times inside the same 45 s budget, because a phone is
the client that most often fails on the first packet of a handshake and
succeeds on the second. A refusal is still never retried.

The generation counter is the whole of the correctness argument: a socket drop
rebuilds the call from scratch, so a second `enter` happens while the first
attempt's deadline is still asleep, and firing it would hang up the room that
had just come back. `claim` is one-shot for the same reason a refusal must not
be delivered twice.

`voice-join-refused` is handled as well, and came off the ignore list with it.
It is a floor rather than a live path today, and it turns a twelve second wait
into an immediate answer the day the server starts answering a cold join.

### Still not done

- **Picture in picture**, and playing on with the screen off. Both want a media
  session and a service, which is a different piece of work with its own
  battery argument.
- **Co-host promote/demote, Convidados, and scheduling a party ahead of time.**
  The REST client (`WatchPartyApi.kt`) and the transition table both already
  cover them server-side; only the Android UI does not exist yet. See
  "Hosting from Android (2026-09-26)" below.
- **The `mic-archive` recording track and a published camera.** Android has no
  outgoing camera-capture pipeline at all today (it only *receives* remote
  cameras), and does not publish the second, `LIVE_HLS_MIC_ARCHIVE`-gated mic
  track the web does for presenters. Both are default-off server features;
  neither blocks a phone hosting an ordinary watch party.

### Hosting from Android (2026-09-26)

A member holding START_WATCH_PARTY can now create a watch party, go live
sharing the phone's screen, and end it, from this client —
`WatchPartyHostController.kt`, `WatchPartyHostGate.kt`,
`WatchPartyHostSequence.kt`, the REST client in `WatchPartyApi.kt`, and the
Compose panel in `watch/ui/WatchPartyHostPanel.kt`. This closes the two
"still not done" bullets that used to be here — sending a screen on the SFU
was actually fixed by PR #420 already (finding 3 of
`SCREEN_SHARE_AND_HOSTING_REVIEW.md`), and hosting the *party* itself is what
this section replaces.

**`canStartWatchParty` is read off `welcome.canStream`**, the same bit
`VoiceState.screenShareSupported` already carries, which the server resolves
to START_WATCH_PARTY for a `watch_party` channel type. That is only known
once this phone has joined the channel's own voice room — open to anyone
while no party is running, exactly like an ordinary voice channel — so the
host-only controls (`WatchPartyHostGate.kt`) only appear once the actual host
has joined that room, one tap earlier than the web's own "Criar watch party"
button, which reads a client-side permission tree Android does not model at
all yet (see `ChatViewModel.kt`'s own note on the same gap). Nobody else
pays that cost.

**Go-live order is state, then join, then capture** — `POST
/api/watch-parties/:id/state {state:"live"}`, then `join-voice-room`, then
the existing `MediaProjection` capture/publish path — pulled out as
[`performWatchPartyGoLive`](../android/app/src/main/kotlin/gg/pqp/app/watch/WatchPartyHostSequence.kt)
so the ordering is a JVM-tested fact. A failed state transition joins
nothing; a failed capture after a successful one leaves the party genuinely
live with no picture, which is the intended failure mode over a silent
broadcast.

**Out of scope, deliberately, in the first PR:** co-host promote/demote, the
Convidados stage, scheduling a party ahead of time (always an immediate
`draft`), the reactions/slow-mode options dialog, and the `mic-archive`
track. All reuse the same REST client and transition table when built.

### The stage, not a voice room (2026-09-25)

The first line above ("What it looks like") used to end with "the pane draws
nothing on a voice channel with no watch party," stated as the whole answer.
It still is, for a plain `voice` channel — but a `watch_party` channel got the
same nothing while no party was running, and that was the report: "watch
party shows as a regular voice channel," the identical complaint iOS's build
22 fixed (see "The player was not enough" above) with nothing on Android to
match. `ChatRoute.isWatchParty` (`channel.type == "watch_party"`, carried
alongside `isVoiceChannel` at all three places a chat is opened) is what a
plain voice channel and a watch party finally answer differently:

- **Idle draws a card**, not silence — `WatchPane`'s `isWatchPartyChannel`
  parameter, `false` everywhere a plain voice channel opens it, so that
  channel is untouched byte for byte. `true` only for `route.isWatchParty`
  draws "Ainda ninguém está transmitindo" / "Quando o host entrar ao vivo,
  começa aqui" in place of the early return.
- **"Entrar na call" moved onto the stage itself**, as its own secondary
  button under the badge row, independent of whether anything is live — a
  call can run before, during or after a broadcast. The app bar icon
  (`chat.joinVoice`) is now drawn only for a plain voice room, which has no
  stage to put a second one on; a watch party's is `route.isWatchParty &&
  !inThisRoom && mayTakeWatchPartySeat(...)`, the same rule as before, just
  relocated.
- **The presenter's camera**, `LiveHlsStream.cameraHlsUrl` (`docs/WATCH_PARTY.md`,
  "The presenter's camera, floating over the film"), reaches Android for the
  first time: a second `ExoPlayer`, muted unless `cameraHasVoiceAudio`, drawn
  over the film per the viewer's own choice of four layouts (`WatchCameraLayout`
  — a corner PiP, side by side, hide camera, hide stream), a port of
  `client/src/lib/watch-camera-pip.ts`'s pure placement function
  (`watchStagePlacement` in `WatchCameraLayout.kt`, unit-tested the same way).
  The corner is draggable to any of the stage's four corners and snaps on
  release; the choice (corner + layout) is remembered per phone in a
  DataStore (`WatchCameraPipPrefsStore`), not per channel — a whole-device
  preference, same as web's one `localStorage` key. **The same restamp rule
  the film already had** applies a second time: `watchCameraSourceChanged` in
  `WatchSource.kt` reattaches the camera player only when the playlist's PATH
  changes (a camera run or the session restarting), never on the query-string
  token the audience keyframe rewrites every 30 s — unit-tested the same way
  `watchSourceChanged` is. A failure here is silent by design, matching web's
  `WatchCameraPip`: no retry banner, nothing that competes with the film for
  attention.
- **The channel list** draws `PqpIcons.WatchParty` (the clapperboard-shaped
  `tv` glyph) instead of the plain speaker for `channel.type == "watch_party"`,
  same rule as iOS's `ChannelListView`.

Not done in this pass: system Android Picture-in-Picture (the OS-level kind,
distinct from the camera corner above) and a dedicated create/host surface —
both already tracked above. Verified on a Pixel 10 Pro emulator (API 37)
against a public test HLS stream fed through the pane directly (a temporary
harness, not shipped): idle card, live picture with the camera corner PiP,
all four layouts including the layout picker menu, and both `en` and
`pt-rBR` strings. Not verified against a real production watch party's own
camera rung, or on a physical device.

## Cameras, receiving

A phone in the 5 Sep watch party saw the film and not one face. Every other
client drew the webcams; Android refused the publications by rule
(`livekitSubscribesTo` answered false for `CAMERA`) and said so in its own
source. That is now the other way round on both transports.

**What it looks like.** The call bar grows a strip of faces along its bottom
edge when somebody in the room turns a camera on, and a tap on a face makes it
full screen. That is the whole interface; nothing is announced and nothing has
to be explained. It is deliberately not a row of "*Name* turned their camera
on" lines like the Watch row above it: opening a share is a decision worth a
sentence because it takes the whole phone, while a camera is something you want
to *see*, and there can be a dozen at once. It lives on the call bar because a
call outlives the screen that started it, so reading a channel next door does
not hide the room's faces.

**What the SFU is asked for, and when.** The same shape as the share rules, and
tighter, because a room can hold many more cameras than screens.

- **Only what is on screen is delivered.** A camera arrives *flowing* (the
  opposite of a share, which arrives paused) and is paused a second later if
  nothing has bound it, so the tile that appears one frame after the track is
  never a black rectangle. Each tile and the viewer tell the transport they are
  drawing that camera through `LifecycleStartEffect`, so being composed is not
  enough: the app going to the background pauses every camera, and coming back
  resumes them within a round trip. A `LazyRow` composes what fits and no more,
  which makes scrolling the strip the thing that starts and stops paying for a
  face.
- **The claims are counted, not flagged** (`CameraDemand`, unit-tested). The
  viewer is a `Dialog`, so the tile behind it stays composed and bound the whole
  time it is open. With a boolean, closing the viewer would pause a camera that
  is still on screen in the strip: a face that goes black when you stop looking
  at it closely, and stays black. The *largest* surface still bound decides the
  layer.
- **The layer is capped per surface** (`cameraReceiveLayerFor`, tested): the
  bottom layer for a tile, 360p for the viewer on Wi-Fi, the bottom layer again
  on a metered link. `HIGH` is never asked for, for the same reason it is never
  asked for of a share. Stated honestly: against a **web** publisher this
  ceiling buys nothing, because `livekit-session.ts` publishes the camera with
  `simulcast: false` and there is one layer on the server to give. iOS
  publishes through `setCamera`, which does simulcast. The ceiling is applied to
  both rather than remembered as something to switch on later.
- **`setEnabled`, never `setSubscribed`.** Unsubscribing tears the receiver down
  and re-subscribing renegotiates: a second of black and a new track for the
  tile to rebind. Pausing is one signalling frame each way. Same call the web
  makes in `remote-video-delivery.ts`, whose one-second grace period this also
  copies so that a tile scrolled just past the strip's edge and back does not
  blink.

All of that needs `adaptiveStream = false`, for the reason spelled out under
screen sharing: on this SDK the two controls are ignored outright on an
adaptively managed track.

**Lifecycle, the four cases that are easy to get wrong.**

- **A camera for somebody already sharing a screen.** Separate slots, per peer,
  on both transports. One slot per peer is exactly how the presenter in the
  watch party would have lost one of her two pictures.
- **A camera turned off and on again.** Every pqp client *unpublishes* rather
  than muting, so the ordinary case is an unsubscribe and a fresh subscribe, and
  the index accepts the new sid because the old one cleared its slot. The other
  route, a publisher who mutes, drops the tile and the delivery until the
  unmute; the subscription is left alone.
- **A peer leaving mid-render.** The tile, the delivery claim and any pending
  pause are all dropped together, and a stale `onDispose` arriving afterwards is
  absorbed rather than driving a counter negative.
- **A reconnect.** The SFU keeps neither the subscriptions nor the track
  settings across one, so `RoomEvent.Reconnected` re-seeds the participants and
  re-states delivery for every video this client holds, including which share a
  viewer is open on. The index accepts a re-subscribe of the *same* sid for the
  same reason: refusing it as a duplicate would leave the tile holding the track
  from before the drop, which never receives another frame.

**On the mesh there is nothing to ask for**, and that is why it was cheap to
draw there too. A mesh sender encodes one stream per receiver and pushes it, so
the camera was already arriving down the peer connection and being filed
correctly by `RemoteVideoIndex`; it was simply shown to nobody. Rendering it
costs no bytes that were not already being paid, and `setCameraViewer` is a
no-op on that transport.

**Not verified on hardware.** No phone has drawn a camera from either transport
on this branch. The pure rules are unit-tested and every one of those tests was
checked against a deliberately broken copy of the module it covers; the wiring
is verified by reading. Confirming it needs the local LiveKit rig above plus a
web participant with their camera on: expect the strip to appear, a face in it,
the layer to rise when the tile is tapped, and the delivery to stop when the app
goes to the background.

## Reactions

Built and verified between two emulators and the web client. The transcript
already decoded `reactions` off every message and drew none of them, and the
socket already carried both halves of the protocol; this is the client that
uses them.

- The pills sit under a message and wrap, because eight people can pick eight
  emoji and a single row would push the last of them off a phone.
- Tapping a pill toggles that emoji. Adding a *new* one is on the long press,
  which now opens a small actions sheet instead of going straight to the report
  flow. **Report keeps a labelled row in that sheet**: it is a Play requirement
  rather than a feature, and burying it behind an icon would be how it gets
  lost.
- The quick set is `QUICK_REACTIONS` from
  `client/src/lib/emoji-shortcodes.ts`, read off that file by a test, so a
  channel does not have two vocabularies depending on which client somebody is
  holding.

### The one thing worth reading before changing it

`reaction-broadcast` is a **delta**: "this person added or removed this emoji".
Everything a pill shows is the client's own running total, and the server only
re-sends the true list on the next page load. So a fold applied twice is wrong
forever, on that device, with nothing erroring anywhere.

This client is optimistic where the web client is not: the pill moves the
instant it is tapped, because a control that waits for a socket round trip
reads as dead and gets tapped again, which sends a second toggle and undoes the
first. That optimism is what makes the double fold reachable here and not on
the web, and it is why `applyReactionBroadcast` has a guard the web version
does not: **a broadcast about us that agrees with `me` has already been
applied.**

That is not a theoretical hazard. It shipped in this branch and two emulators
found it in about ten seconds: taking your own reaction back off a message two
people had liked took the count from 2 to 1 optimistically, and then the echo
of your own frame ran the reducer again, saw `count <= 1`, and deleted the
pill. The other person's reaction vanished from your screen until the next page
load. Every unit test passed the whole time, because the one that covered
idempotent removal only covered the case where the count was already 1.

### Verified by running

Two emulators plus the web client, one message:

- Ana reacts. Both emulators show the pill; hers is filled, Bruno's is
  outlined. One row in `message_reactions`.
- Bruno taps the pill. Both show 2, both filled. Two rows.
- Bruno taps again. Both show **1**, Ana's filled, Bruno's outlined. One row.
  (This is the case that was broken; before the fix Bruno's pill disappeared.)
- The web client shows "You and Ana Beatriz reacted with 🔥" and 🔥 2, and a
  reaction made from the web appears on the Android transcript live.

A message that has not been acknowledged yet cannot be reacted to: its id is
the client's own nonce, which names nothing server-side, so the frame would be
dropped in silence and the pill would sit there looking applied. The web client
refuses the same case. That guard is written, and it is the one part of this
that was **not** exercised on a device, because reproducing it needs a message
to sit un-acknowledged for as long as it takes to long-press it.

**Not verified:** that guard, and the server's cap on how many distinct emoji
one message may carry.

## Chat basics: markdown, edit, delete, reply, pins, mentions, GIFs

The gap this closes is the one `docs/PARITY.md` ranked ninth: the transcript
could send, receive, react and report, and could do nothing else the web has
been doing since the first month.

**Markdown is parsed here, not by a library.** `ui/chat/ChatMarkdown.kt` reads
a body into blocks and styled runs; `ui/chat/MessageBody.kt` draws them. No
markdown dependency was added, and that is deliberate: chat markdown is
Discord-shaped rather than CommonMark-shaped, so every general-purpose parser
would have to be *disabled* into the right shape. `# announcement` is a
sentence, a single newline is a line break rather than a space, and a blank
line survives. A CommonMark renderer gets all three wrong by default, which is
exactly what `client/src/lib/chat-markdown.ts` spends its length undoing.

The vocabulary is the web's: `**bold**`, `*italic*`, `_italic_`,
`~~strike~~`, `` `code` ``, ``` fences, `> quotes`, links (bare and
labelled) and `@mentions`. Headings, indented code, HTML and `---` rules stay
literal, which is the same set `remarkDisableChatBlocks` turns off. Keeping the
parser out of Compose is what makes it testable: `ChatMarkdownTest` is 20 cases
over strings, no device and no screenshot.

**A mention is marked when the server would resolve it**, not when it looks
tidy. `MENTION_PATTERN` in `packages/shared/src/api.ts` has no word boundary,
so `me@example.com` really does notify an account called `example` if one
exists, and the renderer marks it for that reason. The *picker* is stricter and
refuses an `@` mid-word, because that is a different question: what to offer
while somebody types, not what they typed. `ChatMarkdownTest` reads the shared
pattern off disk and fails when the copy drifts.

**Edit, delete and pin are HTTP, not socket frames.** There is no
`message-edit` on this wire: it is `PATCH /api/messages/:id`,
`DELETE /api/messages/:id` and `POST` / `DELETE /api/messages/:id/pin`, and the
socket's only part is relaying the `message-update` (or `message-delete`) that
follows. `ChatActionsApiTest` pins the verb and the path of each against a real
socket, because a wrong one is a 404 the view model catches and turns into a
dialog: nothing crashes, and nothing works.

None of the three is optimistic, unlike a reaction. A reaction is a pill that
has to move under the finger; an edit that reverts a second later, or a deleted
message that comes back, reads as a haunting. The local state changes when the
server has agreed, and the broadcast that follows is then a no-op.

**Who is offered what** is `ui/chat/MessageActions.kt`, restating the server's
own rules so the sheet cannot show a row that always 403s. Only an author
edits, ever, including a moderator looking at somebody else's words. An author
deletes their own anywhere; a moderator deletes anyone's *in a server channel*.
A conversation has no moderators at all, so `serverId` being null is an answer
rather than a missing lookup, and anybody in one may pin. This is the shape iOS
got wrong in both directions at once, which is why `canManageMessages` lives in
shared; `MessageActionsTest` reads it off disk.

The screen learns which server it is in from `ChatRoute.serverId`. A chat
opened by a notification tap carries ids and no membership, so it behaves as a
plain member there and `@` offers no names: quieter than it could be, never
wrong.

**Replying and editing share the composer**, because a phone has nowhere else
to put them. A strip above the box says which of the two is happening and
offers a way out; cancelling an edit puts back whatever draft was in the box
before it started. The send button becomes a tick while editing, since an edit
changes a message rather than adding one.

**The GIF picker** goes through `/api/gifs/config`, `/search` and `/trending`,
so the provider is whatever the API is configured with (Klipy today) and no
provider key is ever on the phone. A picked GIF is *staged as an attachment*
(`POST /api/channels/:id/attachments/gif`) exactly as the web does it: nothing
is uploaded, the bytes stay with the provider, and the message can therefore
carry a caption and be edited afterwards. The button is gated on the GIF key
alone and not on `attachmentsEnabled`: a deployment with no `S3_*` at all can
still send a GIF.

**Not verified on a device or an emulator.** This is compiled, and the pure
parts are covered by 59 new JVM tests, but nobody has watched a pin sheet open
on a phone. Two emulators and a web client would settle it in ten minutes,
which is what the reactions work above cost and what it found.

## Direct messages and the friends list

Three peer destinations behind a bottom `NavigationBar`: **Servers**, with the
list #103 built, unchanged; **Messages**, the conversation list; and
**Friends**. Both new tabs carry a live count, which is the whole reason the bar
exists rather than a link somewhere: a friend request and a DM both arrive as
socket frames while you are looking at something else, and a badge nobody can
see is a badge that does not work.

Everything lives in `gg/pqp/app/social/` (`SocialModels`, `SocialApi`,
`SocialRepository`) and `gg/pqp/app/social/ui/`. Outside that package the branch
touches four files, on purpose: two lines of `PqpApp.kt` (the start destination
renders `HomeScreen`, and `conversationDestination(...)` registers one route),
one default parameter on `ChatScreen`, and an append to each `strings.xml`.

### A conversation is a channel, so it is the same chat screen

`channels.kind` is `dm` or `group` instead of `server`, and everything a
conversation carries after that point is the ordinary channel protocol:
`join-channel`, `message-create`, `message-broadcast`, the same paging endpoint,
the same nonce. So `ChatScreen` and `ChatViewModel` are reused as they are. The
only difference a conversation needs is its title, which is why `ChatScreen`
gained a `title` parameter that defaults to `#$channelName`: a conversation has
no name of its own, and `#` in front of a person's name is wrong.

`channels.name` is stored empty server-side, deliberately, because any name
invented there would be wrong the moment somebody renamed themselves. The
participant list is the title, and the server has already left the viewer out of
it.

### The rule that is easy to get wrong

**Closing a conversation deletes only your own `channel_members` row.** The
channel, its history and the other person are untouched, and the server puts you
back in it the instant either side speaks: `restoreDmParticipants` in
`server/src/services/dms.ts`, run *before* the message is written so that you
are in its audience for the badge.

The consequence for a client is one branch. A `channel-activity` frame naming a
conversation this client has never heard of is **not** a frame to drop; it is a
conversation that has just come back, and only the server knows who is in it, so
the answer is to re-read `GET /api/dms`. Drop it and a reopened DM reaches
nobody: the sender watches their message land, and it never appears on the other
phone until somebody pulls to refresh. `SocialRepository.onChannelActivity`
carries that branch and the comment saying why.

This is also why the repository is not a `ViewModel`. The frames arrive when
neither tab is on screen, so something has to be listening then; it lives for
the process the way `VoiceController` does, and empties both lists on sign-out.

### What the protocol does and does not offer

- `GET /api/friends` is the whole relationship surface in one read: friends with
  a status, requests waiting on you, requests you have standing.
- **A refusal is not an oracle.** Every rejected friend request and every
  refused conversation answers with one sentence, whichever reason it was.
  The server's wording is shown verbatim, and the sheets show it *inside*
  themselves rather than on a snackbar the sheet is covering, which was a real
  bug found while testing: the refusal was posted to a screen nobody could see,
  so the button read as broken.
- **Declining is silent**, and so are cancelling and unfriending. All three are
  one `DELETE` and the other side is never told.
- **Pending entries carry no presence.** Until you accept, the other person is a
  stranger, and the server sends no status for one, so there is no dot to draw.
- **`friend-activity` is content-free.** It names nobody: the client re-reads
  the bounded endpoint it was already entitled to read. It fires for a new
  request and for an acceptance, and deliberately never for a decline, a cancel,
  an unfriend or a block.
- **Presence has no frame of its own.** A friend's status only changes here when
  `GET /api/friends` is read again, so the Friends tab polls every 15s while it
  is on screen and stops when it leaves. Same cadence as iOS.
- **Discovery has two paths**, and both are budgeted server-side: a prefix
  search over handles, and an exact `name#1234` lookup for somebody who already
  knows the full tag. The field is debounced by 300ms and refuses to search
  below two characters, because that endpoint is the tightest-budgeted one in
  the API and a request per keystroke gets rate limited inside a word. A tag
  that matches nobody is a 404, which is an answer and not an error.
- **A group is always created new.** There is no canonical identity for a set of
  people, so two taps make two groups. That is the server's intent, not a bug.
  The picker stops at nine others because the server caps a conversation at ten.

Blocking is offered from a friend row and ends the friendship through a database
trigger, so no separate unfriend call is issued beside it. The blocked list
itself has no screen yet.

### Verified, with two emulators and two accounts

Two dev-bypass accounts against a live local server, driven through the UI on
both phones rather than through curl:

- Adding by exact tag, the request landing in the other client's **Pending** tab
  with a live badge, accepting it there, and the acceptance arriving back on the
  first phone as a snackbar plus a friend row with a green dot. Both sides
  confirmed in `GET /api/friends`.
- **A DM in both directions.** Sent from one phone, rendered on the other, and
  the row present in Postgres as `kind = 'dm'`. The reply arrived live on the
  first phone without a refresh.
- **The reopened conversation.** One side closed the conversation (its
  `GET /api/dms` then answered `{"conversations":[]}`), the other side sent a
  message, and the conversation came back in the closed side's list with its
  unread badge and all three messages of history, live and with no manual
  refresh.
- A group of three, created from the picker, titled by its participants, with
  the row showing a stacked avatar and "3 people" on the far side.
- Unread badges clearing on open, and the refusal path: a stranger the server
  will not let you message shows "Cannot open a conversation with this user"
  inside the sheet.
- pt-BR, through `cmd locale set-app-locales`. The system supplies the relative
  timestamps ("Há 2 min."), so those follow the locale for free.

**Not verified:** a conversation with somebody who has blocked you (the block
path is server-side and untried from this client), attachments in a DM, and
anything about how the list behaves at a few hundred conversations. There are
still no instrumented tests. Blocking is wired but was not exercised end to end.

### Conversas (the DM redesign, behind `GET /api/dms/config`)

Two runtime flags, read on launch and on every resume (throttled to five
minutes), with the last answer kept in SharedPreferences (`pqp.conversas`) so a
cold start draws the right shell straight away. A 404 or both flags off is the
home above, unchanged.

- **`home`**: the Messages tab becomes the Conversas list
  (`social/ui/ConversasScreen.kt`). Rows have presence for friends, the
  server's preview with "tu:" or a group author's first name in front, the time
  in lime while unread, a red count (99+, the server caps at 100), and
  "digitando..." from `typing-broadcast` (own frames dropped, five second life,
  cleared by that person's next `channel-activity`). Search and Tudo / Não
  lidas / Grupos run over the list in memory. Nova conversa lists Online agora
  and Amigos, and a name with nothing ticked opens directly. A message in a
  server channel offers "Mandar mensagem pra {nome}", the Android door for the
  web's member-row "Mensagem" (there is no member list here).
- **`phoneTabs`**: the bar becomes Conversas / Servidores / Tu, Friends moves
  to the Conversas header, and the app opens on the last tab used
  (Servidores for somebody who never chose). Back from another tab returns to
  that landing tab.

The rules are pure and tested in `ConversasTest` (`social/ConversationList.kt`).

## Phone gaps closed (2026-10-16)

The phone gaps listed in `docs/HANDOVER.md` ("Phones"), each against what the web and iOS do.

- **Conversas: Fixadas, mute and swipe.** `social/ConversationPrefs.kt`. A row swipes right to pin or unpin (iOS does the same) and left to close (the existing confirmation), and a long press opens Fixar, Silenciar and Fechar conversa. The pin is the web rail's own `pinnedConversations` (the whole array, newest pin first like iOS, 15 at most, a snackbar says so at the limit), drawn as a **Fixadas** section over **Recentes** with a pin glyph. A mute is the per-channel notification level `none` (a conversation is a channel in that map), the same one the web's notification menu writes: the row dims, loses its badge and shows a bell-off, and the Chats tab badge and the Não lidas chip stop counting it. Both are optimistic and saved one at a time (the last tap wins, a refused save puts back what the server last confirmed, in the server's own sentence). **A mute reads the levels fresh before it writes**, because the server replaces `notifications.channels` whole (it merges `notifications` one level deep): sending the sign-in copy would erase a mute set on the web a minute ago.
- **Unread on the server list.** `unread/ServerUnread.kt`. There is no all-servers endpoint, so the list reads `GET /api/servers/:id/unread` per server like the web rail (two at a time, thirty at most, a server muted as a whole skipped), when it comes to the front (at most every 30 s, and at once for a server whose channel was just read) and keeps it right with live `channel-activity` frames in between. The row shows a lime `@N` at the icon's bottom corner when somebody pinged this person, otherwise a dot, and the name goes bold; the Baú keeps the top corner. A failed read keeps what was on screen.
- **Collapsed category.** A folded category adds up the mentions inside (muted channels left out) and shows the lime `@N` the rows show, instead of the plain dot; a mention with no unread count (a forum) still counts as news.
- **Server order follows live.** The `server-order-update` frame is handled in `SessionStore`: another tab's or device's drag reorders the list at once. The phone names its own saves (`origin`) and ignores its echo, and ignores a frame while one of its own saves is in flight.
- **"Mandar um oi".** When a friendship starts, a snackbar says "Tu e Bia agora são amigos" with **Mandar um oi**, which opens (or reuses) the conversation. It shows after the person accepts a request, and when somebody accepts one they sent (the web's rule, `newlyAcceptedFriends`: the friends list gained somebody who was not an incoming request), on Conversas or Friends, once, and not at all if it is more than two minutes old.
- **Spanish for Compartilhar: not done, on purpose.** Neither phone ships Spanish at all (`localeFilters` on Android, `knownRegions` on iOS). Adding `values-es` for one feature would give Spanish phones an English app with one translated menu, and adding `es` to the filters promises a language nobody has translated. A whole-app pass (about 1,100 Android strings) is the real fix and is its own piece of work.

## Stories

`stories/` and `stories/ui/`, against `packages/shared/src/stories.ts`. The
design is the stories study (strip, viewer, composer); this is what the phone
does with it.

- **Where.** A server strip below the channel list's banner (the server's
  `stories` flag, through `GET /api/servers/:id/stories`), and a friends strip
  above the Messages list (`stories_friends`, `GET /api/stories/friends`). Off
  draws nothing; nothing is deleted.
- **Live.** `StoriesStore` holds every strip on screen for the process.
  `stories-update` is content-free: it re-reads the strip it names, drops any
  `removedStoryIds`, and `own` bumps the viewers sheet. Expiry sends no frame;
  a timer drops a ring when its last story runs out. Views are batched after
  1 s on screen.
- **Viewer.** A full-screen dialog over whatever opened it: tap to step, hold
  to pause, swipe across for the next person (a deck: the outgoing card
  recedes), swipe down to close. Clocks are linear (photo 5 s, text 5 s plus
  50 ms a character, call card 8 s, video its own length; words on any story
  stretch its clock the same way, ten seconds at most). Replies become a
  DM quoting the story; reactions stay on the story. The menu has mute, report
  (`subjectType: "story"`, `minor_sexual` included), delete for the author and
  "Tirar do {servidor}" for each server the viewer moderates.
  - **Layers.** `StoryCanvas` draws the base and then each layer in order on a
    9:16 canvas as wide as the screen allows, clipped at its edge, through the
    same `PlacedLayer` and layer drawings as the editor, so a story reads as it
    was made. The author's canvas is never cropped: on a screen taller or
    wider than 9:16 it is shown whole and the rest of the screen is the story's
    own base, softened (a clip's poster, the photo, decoded at 48 px and stretched,
    which costs no render effect; a card's gradient end colours). The progress bars, the header and
    the reply row sit inside the canvas (`CanvasInsets`), never across its edge. `Story.layers` is decoded one element at a time
    (`StoryLayersSerializer`): a layer this build cannot read (a type a later
    server added, a field that does not decode) is dropped, order kept, and the
    story is never lost to it. A story from before layers is drawn as it always
    was: its photo, its centred text, its call card where the sticker sat
    (`visibleLayers` synthesises the call layer for a server that does not).
  - **When the story cannot be read** (the API is unreachable) the viewer shows the one line and **Tentar de novo** and **Fechar**; it used to be a black screen with no way out but the system back gesture.
  - **What is tappable.** Mentions (a sheet with the person, "Adicionar amigo"
    and, when they have a handle, "Ver perfil" on their public page) and the
    call card (joins, then closes the viewer). Text and photos are not: a tap on
    them steps the story. The story waits while the sheet is up.
  - **The call card** is one drawing for the editor's preview and the viewer's
    result (`StoryCallCard`): the server's icon, the room, up to three live
    faces and "+n", the head count, a live dot that pulses while people are in,
    and "Entrar" when the server says it can be joined. Five states from the
    live `call` object (`callCardState`, #1210 semantics): in the call; live
    with nobody in it ("Ninguém na call agora" and still "Entrar", the room is
    the author's and open); live but `joinable` false for this viewer (no
    button, "Tu não pode entrar nessa sala"); full (a mesh room at its seat
    limit, no button); and a quiet dimmed "A call acabou" only when the channel
    was deleted (its name is then blank and the card leaves the line out) or the
    author lost CONNECT. The ring badge on the strip follows `hasCall`, which is
    true only while somebody is in the room. The whole card is one TalkBack button ("Na call agora: Lobby,
    Sandbox, 3 pessoas na call. Entrar").
  - **TalkBack.** The base carries the story's `altText` (its text layers, in
    order, else its caption) as its description, and the text layers are hidden
    from the reader when it is there, so nothing is read twice.
- **Posting is the outbox's, not the composer's.** "Postar" hands the story to
  `StoryOutbox` (app-scoped) and the composer closes at once. The outbox makes
  the files and the request ready, writes them as a draft under
  `files/story-outbox/<id>/` (`StoryDraftStore`), creates the story, PUTs every
  file streamed from disk with a running byte count, and publishes. The own
  ring on every strip draws that count as a progress ring (`PostingRing`,
  capped at 96% until the story is live; no number for a card of only words;
  a fixed arc, not a spinning one, with "Remove animations" on). A failure
  turns the ring red ("Não postou"); tapping it offers "Tentar de novo" (same
  request id, so a lost answer never posts twice) or "Descartar". Red is for a
  real answer from the server, or for a link error that a second try (two
  seconds later, with a connection) did not fix. A post that stopped because
  there is **no connection** is not a failure: its ring is grey ("Esperando
  conexão", `StoryOutboxRules.outcome`), and it goes on by itself when the
  system reports a validated network (a `NetworkCallback` in the outbox) and
  whenever the app comes to the front; tapping it offers "Tentar agora" or
  "Descartar". Tapping a ring that is still posting offers "Descartar" too,
  which stops the upload and deletes the story the server had already made.
  The draft survives leaving the composer and the app; a draft found on disk
  after the process died comes back waiting and is sent again by itself (red
  only if that fails). Signing out wipes drafts. There is
  no foreground service: a post is a few seconds of upload, and one that loses
  its process is a draft, not a loss. The one gap is the moment between "Postar"
  and the draft reaching disk (the files being made ready: milliseconds for a
  photo, seconds for a clip whose sound is taken out): a process that dies in it
  loses that post.
- **Files go ahead of the story (eager uploads).** Where the server says
  `eagerUploads` in `GET /api/stories/config`, `EagerSession` (one per composer)
  starts each file the moment its bytes are final: the base when the composer
  holds the picked, taken or trimmed-and-cut media, a photo layer when it is
  placed, a drawing when its tool closes ("Pronto"; not stroke by stroke). Each
  is `POST /api/stories/uploads` then a PUT from memory (`StoryEagerUploads`,
  app-scoped, so it outlives the composer). Backing out, removing a layer,
  redrawing or re-trimming stops that PUT and `DELETE`s the upload; closing the
  composer does the same for everything it started. At "Postar" the outbox waits
  for any still going (the ring follows them), names the finished ones by
  `uploadId` in the create (`EagerRequest`), and asks for `publish: true` when
  every file is eager, which is one round trip. A mix works: eager where the
  bytes were ready, the old per-file URLs for the rest. A file whose eager
  upload failed (link down, no budget) simply goes the old way. A create that
  answers 409 or 404/400 for an upload (not finished, gone, a mismatch) is sent
  once more after a short wait and then every file goes the old way: each create
  counts against the story budget, so it is not hammered. The ids are kept on
  the draft the moment it is made (those finished by then), so a retry after
  the process died still claims them. A clip posted
  muted is a different file from the one sent ahead: that one is thrown away and
  the muted clip is sent at "Postar".
- **The "+" on the own ring** is drawn at 22 dp and touched at 48 dp
  (`StoryStripRules.inBadge`, kept inside the 68 dp bubble): a tap in that square
  makes a story, wherever the ring would have opened the stories, and holding the
  ring is the other way to "Novo story" (also a TalkBack custom action).
- **Preload.** `StoryPreloader` has the next story ready before the tap: with a
  story open, the next two of the queue (across authors, from where the viewer
  would open each deck) and the first of the next author; with the tray
  showing, the first unseen story of its first three rings. Pictures go through
  Coil (memory and disk) and clips through a Media3 cache writer into
  `StoryVideoCache` (first 1 MB and last 256 KB, so a clip with its index at
  the end starts too), all under stable per-story keys (`StoryPreloadRules`),
  which is what lets a freshly signed link for the same picture still hit. At
  most two stories at a time, cancelled when they leave the window, clips
  skipped with Data Saver on, and everything pauses while the story on screen is
  still loading, so a slow link is that story's alone. Debug builds log the
  numbers under `adb logcat -s pqp.perf` (`StoryPerf`) and `files/no-preload`
  turns the preloader off to measure the same build without it.
  - **One finished picture.** A story is held behind the veil until everything
    it is drawn from is decoded (`StoryAssets`: the base, each photo layer, the
    drawing, the faces and icon of a call card, the author's face), then the base
    and every layer go on the canvas together and the veil fades in one frame.
    The preloader fetches the same list, so a preloaded story appears at once. A
    clip starts buffering straight away and its layers wait for the assets.
    Words, mentions and call cards are laid out at their final size (`CrispLayer`:
    canvas width times scale) and only turned, never scaled, so they are crisp at
    any scale.
  - **The clock waits for the picture.** A story's bar, its "seen" count and the
    preloader all start at its first frame, not at the tap: while it has none the
    viewer shows the author's colour over black, and a small spinner after 300
    ms (`stories.viewer.waiting`), so a 5 s photo that arrives 3 s late is still
    5 s on screen. A clip keeps its bar with its position (a stall pauses both)
    and shows the player's own spinner mid-clip. A clip also holds the preloader
    while it is still loading, buffers at most 10 s ahead, and a preloaded clip
    keeps only its first megabyte when its index is up front (`indexFirst`),
    its end too only when the index is last.
- **Composer.** TEXTO / CÂMERA / CALL, then "Quem vê". CÂMERA opens on a live
  camera (`stories/camera/`, CameraX), not on buttons: a 9:16 preview, a
  shutter that takes a photo on a tap and records while it is held (a ring
  fills over 30 s, sliding up zooms), front and back lens (the button or a
  double tap, with a blurred still covering the swap), flash (the screen
  lights up on the front lens, which has no unit; the torch lights while
  filming), pinch to zoom, tap to focus. Photo, preview and clip share one 9:16
  view port, so the file is cropped to what the screen showed, and a front shot
  is mirrored into the file (EXIF flip, honoured by hand below API 28) so it
  matches the preview. The gallery is the system photo picker (photos and
  videos), so no storage permission. The camera permission has its own states:
  asked on first open, "allow" while the system will still ask, "open settings"
  once it will not (re-read on resume), and a photo-picker fallback in every
  one of them. **Only the camera is asked for on open.** The microphone is
  asked the first time a hold turns into a recording (the dialog takes that
  touch, so nothing is filmed; the next hold films), never on a plain tap, so a
  tap on the shutter always takes the photo. No microphone permission records
  a silent clip and says so; a clip with no audio track has no mute button in
  the editor (`PreparedMedia.hasAudio`) and no sound button in the viewer
  (read from the player's tracks).
  A photo is re-encoded (1440 px long side, EXIF gone). A video that fits goes
  as it is; one over 30 s opens "Escolhe os 30 segundos" (a 30 s window to slide
  over a filmstrip, looping while it moves) and one over 25 MB or sharper than
  1080p is shrunk, both by Media3 Transformer to 720p H.264/AAC
  (`VideoPrep`, rules in `TrimRules`). A refusal still happens before any byte
  leaves.
- **Editor and layers.** After the camera (or the TEXTO and CALL tabs, which
  open a card with no picture) comes the editor, `stories/editor/`: a 9:16
  canvas with the base under it and up to 20 layers on top, posted as data next
  to the base (`layers` and `altText` on `POST /api/stories`), never burned in.
  The layers are text (five fonts, twelve color tokens, no / solid / soft
  background, alignment, size), photos from the gallery or the camera (rect,
  rounded or circle), freehand ink (pen, marker, highlighter, eraser; one
  layer, exported as a transparent PNG by the same renderer that draws it
  on screen), a mention and the call card. **Layer order is creation order, for
  every type, the drawing included**: a new drawing is added at the top, whatever
  is made after it goes above it, and "bring forward" works on it like any layer.
  There is one drawing per story, so a new drawing session that starts with
  layers above it brings it back to the top (one undo step) rather than
  drawing under a photo placed since (`LayerOps.inkToFront`, `withStroke`). The
  earlier rule, "ink is always the lowest layer", made a stroke over a photo
  invisible. A text card is `kind: "text"`, a
  `background` and layers, with no `text`.
  - **Tools stay on the canvas.** On a screen taller than 9:16 the tool buttons
    sit inside the canvas, a little in from its edge, instead of straddling it
    (a translucent disc across the edge reads as a dark half circle on the
    picture): `CanvasInsets`, used by the editor, the camera, the text tool and
    the viewer. On a 9:16 screen they sit under the system bars as before.
  - **Limits say so.** At 20 layers, or 6 photos, the text, photo and sticker
    tools are drawn faint and a tap says why (the draw tool stays while a
    drawing exists). A tap on empty canvas opens the text tool; an empty text
    card says "Toca pra escrever". "Trazer pra frente" is only offered on a
    layer with something above it.
  - **Gestures.** One finger drags, two scale and turn, and once a layer has
    been touched a pinch anywhere on the canvas turns it. It clicks onto the
    middle lines and quarter turns with a light haptic and lets go again when
    the finger moves on (the finger's own numbers are kept unsnapped); a trash
    circle appears while one is held and deletes it on release; a tap on text
    edits it; a long press opens bring forward / shape / delete. Undo steps
    back one action at a time (a whole drag is one step). `StoryEditorGestureTest`
    (instrumented, `connectedDebugAndroidTest`) sends real pinches.
  - **Sizes are shares of the canvas width**, never dp, so a story reads the
    same on any phone: a text layer's `size` 1 is 7% of the width, a photo at
    scale 1 is 40% (the schema's own rule), text wraps at 84%. A picture near
    9:16 fills the canvas, anything else is shown whole over a blurred copy of
    itself (a video gets black bars): `BaseFit`.
  - **Accessibility.** Every layer is a node with its own description and
    TalkBack actions (move up, down, left, right, bigger, smaller, turn, bring
    forward, edit, delete), since a drag cannot be done without sight. The
    story's `altText` is its text layers read in order.
  - **The audience list recovers.** The composer reads "who sees it" with a
    backoff (1 s doubling to 15 s), again the moment the live connection is back
    and from a "Tentar de novo" button on the pill, so a composer opened while
    the API is down keeps the photo and the words and posts once it is back.
    A call card for an empty room, or one its author is not in, posts without a
    question: the server keeps it live while the room exists.
  - **The photo picker** is asked for one item through `PickVisualMediaList`,
    which hands back everything that came back (a long press on a thumbnail
    starts a selection in recent pickers, though with one item allowed the
    picker keeps only the last tap). The story's base takes the first and
    says so; each photo picked for a layer becomes a layer, up to the limits,
    and what did not fit is said.
  - **Call card.** Picking the room is a sheet whose header is fixed and whose
    list scrolls on its own (the old picker was one fixed-height scroll, and the
    "you are not in the room" line pushed the second room under the edge). Each
    room says who is in it now. The server stays ticked and locked in "Quem vê".
  - A server that predates layers (`layersMax` 0) gets the old shape: the words
    folded into the card's `text`, or a photo's `caption`, with only the text
    tool left.
  - Muting a video story drops its audio track with Media3 before the upload.
- **Motion.** All Compose, so it follows the animator duration scale; at zero
  the deck transform and the drag shrink are skipped and the gestures keep
  working. The recording clock and the trim loop read the wall clock, never an
  animation, so a clip still stops at 30 s with "Remove animations" on
  (`CameraTest` pins it), and the long press that opens a layer's menu is
  timed against the clock too.

Rules are pure and tested in `StoriesTest` (`stories/StoriesRules.kt`).

## Encaminhar (forward)

Contract: `packages/shared/src/forward.ts`, rules in `docs/FORWARD.md`. Code: `app/src/main/kotlin/gg/pqp/app/forward`.

- **The card.** `Message.forward` is read with `LenientForwardSerializer`: a version or kind this build does not know, a missing required key or a wrong type is `null` and the message shows its `body`, never a failed page. `ForwardCard` draws it inside `MessageRow`, so channels, DMs, threads, forum posts and the pins sheet all get it. The server's fallback body (`Encaminhado: <title> <url>`) is hidden when it equals `forwardFallbackBody(forward)`, a byte-for-byte port of the shared helper (pinned in `ForwardModelsTest`); a comment that merely starts with the word stays.
- **Tap.** `ForwardLinks.resolve`: a Baú post or message jump link on this instance (`Backend.appUrl` or `pqp.gg`) opens in the app (`BauRoute` with the post focused, `ChatRoute.focusMessageId`); any other URL or path goes to a Custom Tab, `http(s)` only. The jump loads `GET /channels/:id/messages?around=<id>`, scrolls, flashes the row, and while newer messages are unloaded (`hasNewer`) live messages are held back and "Ir pras mais recentes" returns to the end. A message that is gone (400/403/404) falls back to the newest page; any other failure is the chat's normal load error. Newer pages load only once the reader scrolls (loading on arrival appended a page under the list's anchor and carried the view away from the target). A card for a server this account is not in shows "Tu não participa desse servidor" instead of opening a screen that cannot load (the snapshot carries no public URL yet).
- **The action.** "Encaminhar" is on a server-channel message's long press (never a DM, nudge, blocked author, or a voice note alone: the server answers 422 for those) and on a Baú post's menu. It shows only while `GET /api/forwards/config` says enabled (`ForwardConfigs`, kept 60 s, off on any failure; cards in history keep drawing with the flag off).
- **The picker.** One `ForwardSheet` owned by `ForwardHost` in `PqpApp`. Text channels you hold SEND_MESSAGES in (`GET /servers/:id/permissions`), DMs and groups, and friends with no DM yet; recent first (device-local), search ignores case and accents, up to five. A message in a private channel, or in a channel this client cannot place in the loaded list (a thread, a forum post, a failed load), is restricted to its server before the picker opens (`ForwardInputs.privateBoundary`). A members-only post offers only its own server, and a forward of a restricted card offers only `restrictedToServerId ?? sourceServerId` (never a DM or another server). It stays open on a per-target refusal with the reason on that row; a lost connection retries with the same nonce.
- **Tests.** `ForwardViewModelTest` builds the view model for real (through `ForwardBackend`, on an unconfined Main): an earlier push crashed the picker because `init` ran `load()` before its own fields existed, and no pure-function test could see it.
- **Local QA.** Run the API from the server PR with `FORWARD_MESSAGES=true COMMUNITY_HOME_ENABLED=true`, build with `-Ppqp.appUrl=http://localhost:5173` (the origin the server writes into `url` when a phone sends no `Origin`), and use `pqp.devUser` for a second account.

## Seguir (follow a Baú into a channel)

Contract: `packages/shared/src/bau-follow.ts`, rules in `docs/COMMUNITY_HOME.md` §"Seguir". Code: `app/src/main/kotlin/gg/pqp/app/follow`. The phone sets follows up and takes them down; the delivery is the server's, and the card it posts is the forward card the app already draws.

- **The button.** `FollowButton` on the Baú top bar, "Seguir" or "Seguindo" once the viewer follows it somewhere. Drawn only while `GET /api/servers/:id/home/follow` says `enabled` (the `bau_follow` flag for that source, the owner's switch, and the viewer being allowed); a failed read is "not followable", so a button that cannot be trusted is absent. The state is read again when the sheet opens.
- **The picker.** `BauFollowSheet`: what the viewer already follows of this Baú (Deixar de seguir, Retomar when paused, with the reason), then the server (`.../home/follow/destinations`, the viewer's own servers where they hold MANAGE_WEBHOOKS or MANAGE_CHANNELS), a free text channel, and an optional role to mention. A server at its cap, or with every channel already following, says so and offers no submit. Errors are the web's table (`FollowFailures.ofCreate`): 429 slow down, 403 "not that channel" versus "this community does not accept that server" (told apart by the server's sentence), 409 "already follows" versus the cap of 20, 400 the role, 404 "no longer accepts follows" (and the button goes). A lost response re-reads what is true instead of guessing.
- **The staff side.** For a viewer who manages the server and where the flag is on (`GET .../home/followers` answers `flagOn`), a menu on the Baú bar opens `BauFollowersSheet`: **Permitir seguir** (the owner's switch, `PATCH .../home/follow-config`; it lives here because the phone has no server settings, and the button on the header follows it at once), the follower count and list (server and channel names, never people; fifty at a time), **Remover**, **Remover e bloquear** (asks first), and Desbloquear. Changes show at once and a read reconciles.
- **The channel.** `ChannelFollowsAction` puts a bell-ring in a text channel's top bar, only for somebody who holds MANAGE_WEBHOOKS or MANAGE_CHANNELS in that channel (the permissions snapshot, asked before the follows read, so members never ask) and only when the channel follows something or the read failed (403 and 404 are quiet). It opens the list with Deixar de seguir and Retomar.
- **Tests.** `FollowContractTest` pins every model against the shared schema and the routes against the server; `FollowOutcomeTest` the status and sentence table; `FollowViewModelsTest` drives the three view models for real through `FollowBackend`.
- **Local QA.** `COMMUNITIES_ENABLED=true COMMUNITY_HOME_ENABLED=true`, an `INSERT INTO feature_flags (key, enabled) VALUES ('bau_follow', true)` in the scratch database, the Baú on for a community you own, then switch **Permitir seguir** on from the phone. `POST .../home/follow` as another dev-bypass account is the quickest way to give the follower list rows.

## Attachments

Sending a file is built and verified end to end. Receiving already worked: the
transcript has rendered images and file chips since the first PR, because
`messageSchema` carries them and `mapMessage` mints a presigned GET per row on
every read.

The client half is the flow in [`ATTACHMENTS.md`](./ATTACHMENTS.md), unchanged:
`POST /api/channels/:id/attachments` to mint, a `PUT` straight to object storage,
then `message-create` carrying `attachmentIds`. No protocol was added and nothing
server-side was touched.

Three things about it are worth knowing before quoting it.

**The attach button is absent, not disabled, when the deployment has no
storage.** `GET /api/attachments/config` decides, the same switch the web
composer uses. A self-host with no `S3_*` shows no paperclip at all.

**A message cannot be sent while an upload is running or after one failed.**
That is not politeness, it is the only thing standing between a user and a
message that arrives with the picture missing: the server HEADs each object
before the claim transaction opens and silently drops the rows that are not
there. A failed chip says "Did not upload", stays put, and retries on tap.

**The upload does not go through `ApiClient`.** The `PUT` is addressed to object
storage and signed in the query string, so adding our `Authorization: Bearer`
header makes S3 refuse it as doubly authenticated. It is built against the raw
OkHttp client, on `Dispatchers.IO`, and both facts are load-bearing.

### Verified by running

Two emulators against a local server with MinIO, plus the web client in the same
channel:

- An image alone, an image with a caption, and a PNG plus a PDF in one message.
  Every one of them arrives on the other emulator, and the row in
  `message_attachments` has `message_id` set (claimed), the right content type,
  the right byte size, and the width and height read off the file.
- The **web client** renders the Android upload at its true 900x600, which is
  the cross-platform half.
- The failure path, by removing the `adb reverse` for MinIO's port: the chip
  turns red, the send button greys out, and tapping the chip after restoring the
  tunnel uploads it and re-enables the send.

**Not verified:** R2 rather than MinIO (the presigned PUT has been proven against
R2 from the server's own test suite, not from this client), a file large enough
to make the in-memory read hurt, and the image-scanning path in
[`CONTENT_SAFETY.md`](./CONTENT_SAFETY.md), which is off on this machine.

Local dev note: debug builds reach the API through `adb reverse tcp:3001`, and
the presigned upload URL points at `S3_ENDPOINT`, which is `localhost:9000` for
MinIO. So local attachment testing needs a second tunnel,
`adb reverse tcp:9000 tcp:9000`. Hosted builds do not, because R2 is a public
host.

## Push notifications: the message leg is wired end to end; the ringing-call leg is the one thing left

The client half was already here and works. **The server FCM leg now exists**
(`server/src/services/fcm.ts`, wired into `push.ts`, PR
`fix/android-call-notifications`, 2026-09-20), inert until a Firebase service
account is configured, exactly as the APNs leg is inert without its key. The
one piece still unbuilt is the *ringing-call* path: a backgrounded phone that
gets an ordinary message/mention/DM push will draw a tray notification the
moment Firebase is provisioned, but making it *ring* full-screen from a push
still needs a client change (below). Read the boundary before quoting any half.

### What used to stop an Android device registering (all three now fixed)

`server/src/services/push.ts` decides *who* gets told: no live socket anywhere
in the cluster, not on do-not-disturb, and a per-channel notification level that
allows it. That decision is made once and handed to the transports; FCM is the
third leg of the same feature, and the client re-decides none of it.

Three things used to stop an Android device registering, all server-side, all
now fixed by the FCM leg:

1. **`PushPlatform` was `"web" | "apns"`.** It is now `"web" | "apns" | "fcm"`.
2. **`pushRegistrationSchema` was a two-member zod union.** It now has a third
   member, `fcmSubscriptionSchema` (`platform: "fcm"` plus an opaque token),
   tried before the Web Push member so every existing request still parses.
3. **The database would have refused it.** `push_subscriptions_platform_shape`
   in `server/src/schema.sql` now admits `platform IN ('apns', 'fcm')` for the
   token shape, with a separate `idx_push_subscriptions_fcm_token` partial
   unique index so the FCM upsert has an index to infer.

### The server leg, as built (was: "what the server needs, precisely")

Seven edits, in the shape the existing APNs leg established — `apns.ts` was the
template throughout, and every one of these is now in the tree. Kept as the
design record; the code is the authority.

The blast radius is `server/src/` plus `server/src/schema.sql`, and **nothing
else**. In particular `packages/shared/` is not involved: `PushPlatform` and
`pushRegistrationSchema` live in `server/src/services/push.ts`, and there are no
push schemas in shared at all.

**1. `server/src/schema.sql`** gains an `fcm` branch on the CHECK constraint,
identical in shape to the `apns` one (a token, no endpoint, no keys), plus its
own partial unique index:

```sql
ALTER TABLE push_subscriptions
  DROP CONSTRAINT IF EXISTS push_subscriptions_platform_shape;
ALTER TABLE push_subscriptions
  ADD CONSTRAINT push_subscriptions_platform_shape CHECK (
    (platform = 'web'
      AND endpoint IS NOT NULL AND p256dh IS NOT NULL AND auth IS NOT NULL
      AND token IS NULL)
    OR
    (platform IN ('apns', 'fcm')
      AND token IS NOT NULL
      AND endpoint IS NULL AND p256dh IS NULL AND auth IS NULL)
  );

CREATE UNIQUE INDEX IF NOT EXISTS idx_push_subscriptions_fcm_token
  ON push_subscriptions (token) WHERE platform = 'fcm';
```

A **separate** index, and the reason runs the opposite way to the obvious one.
`ON CONFLICT` inference does not need the index predicate to *match* the
restated one, it needs the index predicate to be *implied* by it. So widening
the existing index to `WHERE platform IN ('apns', 'fcm')` would **not** break
`saveApnsSubscription`: Postgres proves `platform = ANY('{apns,fcm}')` from
`platform = 'apns'` and the upsert keeps working. This was tested against the
project's own Postgres 16 container, not reasoned about.

What actually fails is the other direction. An FCM upsert restating
`WHERE platform = 'fcm'` cannot infer an index predicated on
`platform = 'apns'`, because that implication does not hold, and it errors with
"no unique or exclusion constraint matching the ON CONFLICT specification".
Hence a second index scoped to `fcm`, which the FCM upsert then restates the
same way `saveApnsSubscription` restates its own.

**2. `PushPlatform`** gains `"fcm"`, and a `saveFcmSubscription` mirrors
`saveApnsSubscription` exactly, upserting on the token for the same reason: one
device has one token, and if two accounts sign in on one phone the token must
follow whoever is signed in now.

**3. `pushRegistrationSchema`** gains a third member, tried **before** the Web
Push member for the same compatibility reason the APNs one is:

```ts
export const fcmSubscriptionSchema = z.object({
  platform: z.literal("fcm"),
  // Registration tokens are ~150-200 chars today, of the form
  // "<instance-id>:APA91b<...>", but Google documents the length as not
  // fixed. Bounded generously and checked for shape, not pinned.
  token: z.string().min(64).max(4096).regex(/^[A-Za-z0-9_:.-]+$/),
});
```

**4. A new `server/src/services/fcm.ts`**, mirroring `apns.ts`. Config from a
service account (`FCM_PROJECT_ID`, `FCM_CLIENT_EMAIL`, `FCM_PRIVATE_KEY`), a
self-signed JWT exchanged for an OAuth2 access token against
`https://oauth2.googleapis.com/token` with scope
`https://www.googleapis.com/auth/firebase.messaging`, then
`POST https://fcm.googleapis.com/v1/projects/<project>/messages:send`. Cache the
access token for its hour rather than minting one per push. `isFcmEnabled()`
answers whether all three variables are set, exactly as `isApnsEnabled` does.

**5. The send body must be DATA-ONLY. This is the part that is easy to get
wrong and expensive to get wrong.**

```jsonc
{
  "message": {
    "token": "<registration token>",
    // NO "notification" key. See below.
    "data": {
      "title": "<payload.title>",
      "body":  "<payload.body>",
      "path":  "<payload.path>",
      "tag":   "<payload.tag>"
    },
    "android": {
      // BOTH OF THESE COME FROM `PushDeliveryOptions`, WHICH ALREADY EXISTS.
      // Do not hardcode either. `MESSAGE_DELIVERY` is urgency "normal" and TTL
      // 24h; `CALL_DELIVERY` is urgency "high" and TTL 50s, because a ring
      // delivered at minute two is not late, it is wrong. Hardcoding "HIGH"
      // would send every mention and DM at ring urgency and make Android
      // diverge from web by accident.
      "priority": "<delivery.urgency === 'high' ? 'HIGH' : 'NORMAL'>",
      "ttl": "<delivery.ttlSeconds>s",
      "collapse_key": "<payload.tag>"   // same job as apns-collapse-id
    }
  }
}
```

The four `data` keys are the ones `buildApnsBody` already carries to iOS under
exactly those names, so the three clients keep one vocabulary.

The reason is **control of how the notification is drawn**, not suppression.

It is worth being exact, because the tempting justification is wrong. With a
`notification` key, `onMessageReceived` *is* still called while the app is in
the foreground; the SDK only draws the message itself when the app is
backgrounded. And backgrounded is precisely the case where
`PushPresentation.shouldNotify` returns true unconditionally, because nothing is
being read. So "a `notification` block would smuggle a push past the redundancy
check" describes a failure that cannot actually happen.

What a `notification` block really costs is everything about the notification
this client decides:

- **The channel.** The SDK draws on whatever
  `default_notification_channel_id` names, not on `pqp.messages` with its
  importance and description.
- **The tag, and therefore collapsing.** One live notification per conversation
  is a `notify(tag, id)` call; the SDK does not make it.
- **The tap.** The PendingIntent carrying `path` and `tag` into `MainActivity`
  is what lands a tap on the right channel. The SDK's default launches the
  activity with none of it.

Two shapes of the same event drawn two different ways, depending on whether the
app happened to be backgrounded, is a worse outcome than either. Data-only makes
the client the only thing that draws.

Note also what is *not* a cost of this choice: a force-stopped app receives no
FCM message of any kind, `notification` or `data`, so that is not a trade-off
data-only makes. Delivery to a dozing device is governed by `priority`, which is
set above.

**6. Wiring.** `isAnyPushEnabled()` gains `|| isFcmEnabled()`. `PushTransports`
gains an `fcm` leg and `readTransports` reads it. `deliverToUsers` gains one
branch, next to the APNs one, and that is the only place the platforms diverge.
`GET /api/push/config` gains `fcm: isFcmEnabled()`, and the POST route's
two-way `isApns ? ... : ...` guard becomes a three-way switch so a server with
no FCM config refuses tokens it can never send to.

**Prune on `UNREGISTERED` (404) and `SENDER_ID_MISMATCH` (403), and on nothing
else.** Specifically **not** on `INVALID_ARGUMENT`: that is FCM's answer to a
malformed *message body*, not only to a bad token, so pruning on it means one
payload bug deletes every Android subscription in the table on the next fan-out.
`isApnsTokenGone` in `services/apns.ts` is careful about exactly this class of
ambiguity for APNs, and documents why; inherit that care rather than the shape
of the code. An `fcmTokenGone` helper with the same comment is the right place
for it.

**7. Unregistering, which is the one that is a security bug if it is skipped.**

`deleteApnsSubscription` is hard-scoped to one platform:

```sql
DELETE FROM push_subscriptions
 WHERE user_id = $1 AND platform = 'apns' AND token = $2
```

and `DELETE /api/push/subscriptions?token=...` routes to it **unconditionally**
whenever a `token` parameter is present. So an FCM token sent to that endpoint
matches zero rows and the route still answers `{ ok: true }`. Silent, and it
looks like it worked.

That is not cosmetic. The Android client calls this endpoint on sign-out and on
switching notifications off, in that order and before the credential goes, for
the reason written at the call site: **the row has to go before the credential
does, or the next person to hold this phone gets the last one's
notifications.** Leave this edit out and that is exactly what happens: sign out,
hand the phone over, and the previous account's DM pushes keep arriving on it.

The fix is to widen the delete rather than add a parallel route, because the
client sends only a token and the server cannot tell the platform from it:

```sql
DELETE FROM push_subscriptions
 WHERE user_id = $1 AND token = $2 AND platform IN ('apns', 'fcm')
```

Still scoped by `user_id`, so nobody can delete another account's row, and
`platform IN ('apns', 'fcm')` keeps a `web` row (whose token is null) out of
reach. Renaming it to something like `deleteDeviceSubscription` says what it now
covers. **No client change is needed**: the Android client already sends
`?token=`, the same shape iOS does.

**Deploying this drops every live voice call**, because `server/` redeploys the
API. It is not urgent and should ride along with something else.

### What Rafael has to create

Nothing in this repo can produce these, and none of them may be invented:

1. **A Firebase project** on the Google account that will own it, with an
   **Android app** added to it. It needs **two** package names registered, since
   debug builds carry a suffix: `gg.pqp.app` and `gg.pqp.app.debug`.
2. **`google-services.json`**, downloaded from that project, dropped at
   `android/app/google-services.json`. It is **gitignored** (it names a live
   project on somebody's billing account, and this repo is public), and its
   absence is what keeps the whole surface switched off.
3. **A service account key** for the same project, with the Firebase Cloud
   Messaging API enabled, for the server's `FCM_PROJECT_ID` / `FCM_CLIENT_EMAIL`
   / `FCM_PRIVATE_KEY`. Those are Fly secrets and never go near the client.

Until (2) exists the app compiles, runs, and says so on the You screen. Until
(3) exists the server answers `fcm: false` and the client offers no toggle.

### How the client is gated

The same posture as the web client's analytics: absent config means the feature
is absent, not broken.

`app/build.gradle.kts` applies the `com.google.gms.google-services` plugin
**only when `google-services.json` exists**, because the plugin fails the build
outright when it does not, and turns that into a `BuildConfig.PUSH_AVAILABLE`
flag the Kotlin side reads. `firebase-messaging` is a dependency either way: it
compiles and links with no config, and every call into it is behind the flag.
With no config Firebase logs `FirebaseApp initialization unsuccessful` once at
launch and nothing else happens.

The second gate is the server's. `GET /api/push/config` **now carries an `fcm`
member** (`isFcmEnabled()`), which answers false until the three `FCM_*` secrets
are set, so `PushServerConfig.fcm` stays false and the switch stays disabled
until then. The day those secrets exist the config answers `fcm: true`, and
already-installed builds start offering it with no client change — which is the
whole reason that gate was a config read rather than a build flag.

### Push on the Play build

Three things kept a Play-installed phone from ever receiving a push, all fixed
together:

1. **`android-release.yml` never wrote `google-services.json`.** Only
   `android.yml` (the sideload APK) did, so the Play bundle compiled with
   `PUSH_AVAILABLE=false` and could not register no matter what the server had.
   The release workflow now writes it from the same `GOOGLE_SERVICES_JSON`
   secret, before the build. The Firebase project that file names must be the
   one the server's `FCM_PROJECT_ID` points at, or the server sends to a
   project that never issued the token.
2. **Opt-in, default off.** Nobody found the switch on the You screen. After
   sign-in the app now turns notifications on by itself. Below Android 13 there
   is nothing to ask. From 13 up, an in-app explainer (`PushPrompt`) comes
   first, then the system `POST_NOTIFICATIONS` dialog, only for someone who
   tapped "Turn on". The question is asked **once**: any answer, including
   "Not now" and a refusal, is stored (`prompted` in the `pqp.push` prefs) and
   the app never asks again. The switch stays and turns it off or back on.
3. **Every failure said "this server cannot send notifications to Android
   yet".** `PushFailures` (`push/PushFailure.kt`, pinned by `PushFailureTest`)
   now tells them apart, each with its own sentence under the switch:

| Cause | State | Retried |
|---|---|---|
| `fcm: false` from `/api/push/config`, or a 409 on register | `ServerUnsupported` | no |
| Offline, timeout, 5xx, 429, 408, 425, 401 | `Offline` | yes, 5s / 15s / 45s / 2m / 5m, then on the next launch or token rotation |
| Android refuses notifications | `PermissionDenied` | no |
| No (or disabled) Google Play services | `PlayServicesMissing` | no |
| Any other 4xx, or an unexpected error | `Rejected` | no |

Not done here, on purpose (separate PRs): call pushes carry no `kind`, and DMs
and mentions share one notification channel (`pqp.messages`).

### What the client does

| Piece | Where |
|---|---|
| Route parsing, shared vocabulary with the web worker and iOS | `push/DeepLink.kt` |
| The FCM data frame | `push/PushMessage.kt` |
| Whether to draw, and what is on screen | `push/PushPresentation.kt` |
| The tray, the channel, the tap intent | `push/PushNotifier.kt` |
| Token, registration, session and foreground tracking | `push/PushController.kt` |
| The FCM entry point | `push/PqpMessagingService.kt` |
| The switch on the You screen | `push/PushSettings.kt` |

**Notification channel ids** are a shared surface, so they are namespaced:
`pqp.messages` (mentions, replies, DMs; IMPORTANCE_HIGH) is this feature's, and
the only one it creates. `voice` belongs to `VoiceService` and its ongoing
`category=call` notification. The two must never converge: they want opposite
settings, and a ringing-call push would want a third id rather than either.

**Mute, notification level and do-not-disturb are not re-decided here.** All
three are settled server-side at send time, in `shouldPush`, because the client
that would normally suppress an interruption is by definition not running. The
one decision the client makes is local: is the person already looking at this.

**That check cannot repeat the web client's #79 bug.** The frame is
self-describing: the channel id and the server id are parsed out of the push's
own `path`, with no reference to any channel list the app happens to hold. That
was the actual fault in #79 (the server id was discarded and recovered from a
directory that only ever held the selected server's channels), and there is no
directory here to miss. The second half is that "visible" means foregrounded
**and** parked on that channel: `ChatScreen` reports through a
`LifecycleStartEffect`, so a chat sitting in the back stack behind a locked
screen does not count as being read.

### What is verified, and what is not

Verified on an emulator (API 37, Play Store image), against a live local server,
with a debug-only receiver (`src/debug/.../PushDebugReceiver.kt`) that feeds a
frame into `PushController.onMessageReceived`, the exact method
`PqpMessagingService` calls, with the data map the server's FCM leg would send:

- A push for a channel not on screen draws one notification on `pqp.messages`,
  id 2, tagged with the channel id, `category=msg`, importance 4.
- Tapping it lands on that channel, titled `#general`, with the channel list
  behind it.
- The same push while that channel is open draws **nothing**.
- A push for a different channel, while the first is open, still draws.
- The same push with the app backgrounded draws, which is the case a stale
  "visible channel" would silently swallow.
- 21 unit tests over the route parser and the presentation rule. Neutering the
  foreground guard fails exactly the test that names it.

**Not verified, and not verifiable here: FCM itself, on either side.** No
Firebase project exists, so there is no registration token, no delivery, and no
round trip. On the server, `fcm.ts` is unit-tested at every seam that fails
silently (the RS256 assertion is *verified* against its public key, the
data-only body is asserted field by field, the token-gone rule is pinned so a
payload bug cannot prune the table) and `push.test.ts` drives a message and a
call push through the fake FCM transport against a real Postgres — but the real
`oauth2.googleapis.com` token exchange and `fcm.googleapis.com` send are faked,
because what they would test is Google's server. Do not write "Android push
works" until a real device has received a real message from a real server.

Also unbuilt: no toggle for `dmDetails` (the server owns it and the client only
reads it), no notification actions such as reply or mark-as-read, and — the one
that matters for calls — **the ringing-call path from a push**. The server leg
delivers a call push to a backgrounded phone as an ordinary high-priority data
message, which today's `PqpMessagingService.onMessageReceived` draws as a tray
notification rather than raising the full-screen Telecom incoming-call UI. The
precise, small client change that closes that gap (a fifth `data` key
`kind: "call"` on the call payload, and a `TelecomController.ringFromPush`
branch off it) is specified in **[`ANDROID_TELECOM.md`](./ANDROID_TELECOM.md)
§"What is gated on the server: cold-start incoming calls"**. It is client-only
now that the server leg exists, and it needs a real device plus a Firebase
project to verify, which is why it is a separate follow-up rather than folded in
here.

## The connection check

"Fica conectando" (2 Sep 2026): one person, the PC app and the phone app, two
networks, and a spinner on both while the API was healthy for everybody else.
From the client that could have been a refused session, a token fetch that
never returns (Clerk behind a DNS filter), a firewall that lets HTTPS through
but not WebSockets, or a network with no path to a TURN relay. All four look
identical on screen. The web shipped a check that tells them apart (#187,
`client/src/lib/connection-doctor.ts`); this is the Android half of it.

**Where it is.** Two entry points. The connection strip, which is now app-wide
(`ui/components/ConnectionBanner.kt`, mounted in `PqpApp` under the call bar)
rather than a strip inside the chat screen alone, so somebody stuck on the home
screen sees it too. It carries **Tentar agora** and **Verificar conexão**, and
after two refused connects in a row swaps its wording and offers **Entrar de
novo**. And Settings, under **Voz**, because a call is what people notice
failing first and the banner is only on screen while the socket is down.

**What it checks.** Five bounded steps, each result shown as it lands
(`core/ConnectionDoctor.kt`): `GET /health` over HTTPS (any status counts; the
question is reachability, and a 503 is a real answer with a real code); a
session token from the provider within eight seconds; the realtime socket as
`RealtimeClient` sees it, with the last close code and reason; a STUN probe
(server-reflexive candidate, against the API's list or a public fallback); a
TURN probe with the transport policy set to relay only, so the only candidate
that can appear is one that went through the relay. The two ICE probes use a
throwaway `PeerConnectionFactory` with a data channel and no media
(`voice/IceProbe.kt`), so they work with no call up and do not disturb one that
is. The verdict rules and the advice strings are the web's, key for key, so a
report from either app reads the same in the QG.

**The report.** **Copiar relatório** puts plain text on the clipboard in the
web's `formatReport` shape: a header with the timestamp and app version, one
line per check (`OK ` / `FAIL` / `SKIP`, the check id, a short detail, the
milliseconds), the advice, and the Android version and device model where the
browser puts its user agent. It never contains the token, a relay credential
or a URL; the details are fixed words (`present`, `null`, `timeout`) rather
than the thing itself, and a test pins that.

**What changed underneath, and why.** A `4401` close used to end the reconnect
loop for good, on the theory that a refusal needs a human. It mostly does not:
the server closes 4401 for an auth frame that arrived late (a slow network),
and for a token Clerk would not verify, which on a phone is usually one that
expired between `currentToken()` and the handshake, because the device was
asleep. Both are fixed by the next attempt with a fresh token, which is what
the web does. Android now does the same: 4401 and a null token both count
toward `unauthorizedStreak`, retry on the throttled schedule (five seconds and
up, the same as a 4429, so a genuinely dead session is not hammered), and two
in a row is the cue for the banner and the check to say **sign in again**
rather than **wait**. `ready` clears the count; an ordinary drop between two
refusals leaves it alone. A call held through a single refusal is rebuilt on
the next `ready` like any other drop; two refusals hang it up
(`VoiceController`). Pinned by `UnauthorizedStreakTest` and
`ConnectionDoctorTest` on the JVM; the ICE probes themselves are not, since
they need the native WebRTC library.

**Not verified on a device yet.** The change was written on a machine with no
Java runtime, so CI is the only thing that has compiled it. The probes should
be run once on a phone on mobile data and once on a network known to block
UDP, and the report compared with the web's from the same network, before
anybody quotes the advice to a user.

**A dead session is handled in one place.** Any authenticated 401 (`SessionExpiryInterceptor`, on the one OkHttp client every request path shares), a socket refused with 4401 or given no token, and Clerk ending the session (`replaced` by a sign-in on another device under single session mode, `expired`, `revoked`) all call `SessionStore.handleSessionExpired()`, which confirms once with a freshly refreshed token and `GET /api/me` (only a 401 or no session counts; offline or a 5xx never signs anybody out), then ends the call, stops the socket, clears the account's state, returns to the sign-in screen and shows "Your session expired. Sign in again." there once, muted. Sign out uses the same teardown with the screen changing first and every network step (push unregister, Clerk's own sign-out) bounded to four seconds, so it works with a dead session; Clerk's Android SDK has no local-only clear, but its sign-out empties local state even when the server refuses it. Pinned by `SessionExpiryTest`.

## Invites: making one, and the https links that open the app

Before this, an Android user could redeem an invite but could not produce one:
the answer to "how do I get my friend in" was "ask somebody on a desktop".
Both halves are here now.

**Making one.** The overflow menu on a community row has *Invite people*, which
opens a sheet over the three routes the web's `invite-panel.tsx` already uses:
`GET /api/servers/:id/invites` to list, `POST` the same path to make one,
`DELETE /api/servers/:id/invites/:inviteId` to revoke. Copy puts the link on the
clipboard; Share hands it to the system share sheet (`Intent.ACTION_SEND`), so
where it goes is the phone's business.

The two permissions are not the same, and the sheet is shaped around that.
Listing needs MANAGE_SERVER; creating needs CREATE_INVITE, which every member
has by default. So a plain member opens the sheet to an empty list and a working
button, and the 403 from the list call is swallowed rather than shown: it is not
an error, it is the role. Every other refusal is printed in the server's own
words, because only the server knows which refusal it was.

**The link is the web's link.** `InviteLinks.link` builds
`https://pqp.gg/app/invite/<code>`, the exact string `inviteLink` in
`client/src/components/layout/invite-panel.tsx` builds. That matters because it
is also the path the manifest claims and the path `DeepLink` parses back, so
three places have to agree on one shape. `InviteLinksTest` asserts the round
trip (build a link, parse it, get the same code back) rather than the string, so
a change in either half fails a test instead of a friend's tap.

The origin is a build input (`pqp.appUrl`, defaulting to `https://pqp.gg`) and
it does **not** follow `pqp.apiUrl`. A debug build talks to `localhost:3001`
through `adb reverse` and still shares `https://pqp.gg/...` links, because the
person receiving the link has no tunnel to the laptop.

### App Links

`https://pqp.gg/app/invite/<code>` is claimed by an `autoVerify` intent filter,
the Android twin of iOS's `applinks:pqp.gg`. Only that path prefix is claimed.
Claiming `/app` would swallow every pqp.gg link somebody taps into an app that
has no screen for most of them.

`MainActivity` is `singleTask` now. A notification tap already asked for
SINGLE_TOP on the intent it built; a browser's VIEW intent cannot be asked to,
and without this a link tapped while the app was running would stack a second
`MainActivity`, with a second NavHost and a second call bar, on top of the
browser's task. Cold start and warm start both end in
`PushController.onActivityIntent`, which is the one place that reads
`intent.data`, consumes it and parks a target for the NavHost to pick up.

**The web half is `client/public/.well-known/assetlinks.json`.** It has to list
the SHA-256 of the certificate that signs the APK a person actually installed.
That APK is the sideload build, signed with a key that lives in Actions secrets
and has never existed on any laptop, so the value cannot be computed from a
checkout.

The value committed is read from the artifact itself, which is the one source
that cannot be wrong about what people have installed:

```bash
curl -sL -o pqp.apk https://github.com/rafaelcg/pqp/releases/download/android-beta/pqp.apk
"$ANDROID_HOME/build-tools/36.0.0/apksigner" verify --print-certs pqp.apk
# Signer #1 certificate SHA-256 digest: cdd20531...  (colon-separate it, upper case)
```

The Android workflow reads the fingerprint back off the signed artifact and
checks it against `SIDELOAD_CERT_SHA256`, pinned at the top of
`.github/workflows/android.yml`, in the *Verify the sideload signature* step;
it also puts it in the job summary under *Sideload signing certificate*. A
build signed by anything else is red. Nothing about the number is secret: a
certificate fingerprint is public by construction, every installed APK exposes
its own.

`sha256_cert_fingerprints` lists **two** keys, and the order is the point. The
first is the durable sideload key from Actions secrets, which is what every
build now signs with and what the workflow verifies. The second is the
throwaway debug key that a build signed while the keystore lived in an
`actions/cache` entry, before the durable key existed: GitHub evicts a cache
after seven days without a hit, so a quiet week rotated the signing key and the
0.3.0 publish went out signed by a stranger (see *Why the cache approach broke*
below). Testers holding that APK cannot update over it and have to reinstall,
but until they do, the second entry keeps their App Links verifying. Drop it
once nobody is on that build. A rotation is always added rather than swapped
while the old build is still out there.

With the right fingerprint in place, the phone verifies at install and the link
opens the app with no chooser. With the wrong one, nothing breaks: the link
opens the web client in the browser, which is the same page, and a person who
wants the app instead turns on *Open supported links* for it in system
settings.

To check verification on a device:

```bash
adb shell pm get-app-links gg.pqp.app
# and to re-run it after fixing the file
adb shell pm verify-app-links --re-verify gg.pqp.app
```

*Not verified:* no device has yet opened an `https://` invite link into this
app, because that needs a real fingerprint in the deployed file. The parsing,
the sheet and the three routes are unit-tested and compile; the verification
handshake is the part that is still on paper.

## Your data: export and account deletion

**This is a Play Store submission blocker, not a nicety.** Google requires an
app that supports account creation to let the account be deleted from inside
the app, which is the same rule that held the iOS build at App Store Guideline
5.1.1(v) until build 12. Before this, `YouScreen` offered Sign out and nothing
else, and the only route to deletion on an Android phone was to email an
address and wait for somebody to run SQL by hand.

Nothing was needed on the server. `GET /api/me/export` and `DELETE /api/me`
have existed since the privacy policy promised them (LGPD art. 18, IV and VI),
and this is the same flow the web client and iOS use against the same
endpoints. `gg/pqp/app/account/` holds it, in its own package rather than as
more lines in `ui/screens`, and it is its own section on the profile screen
rather than a footer at the end of a scroll: the right to leave belongs
somewhere a person can find it on purpose.

### The confirmation rule lives in three languages, and must not drift

`AccountDeletion.confirmationMatches` is a Kotlin mirror of
`deleteConfirmationMatches` in `packages/shared/src/api.ts` and of
`ios/pqp/Sources/Core/AccountDeletion.swift`. Its whole job is that the button
lighting up and the request being accepted can never disagree: the server
refuses with a 400 when the typed value does not match, and a client that
enabled the button on a looser rule would produce a refusal the user could do
nothing about.

The fallback phrase for an account with no `name#1234` yet is
`delete my account`, **in English even in Portuguese**, because the server
compares against that exact string. It is drawn in a monospace face for the
same reason: it is a value to copy, not a sentence to read.

### The refusals are acted on, not printed

- **400**, the confirmation does not match. Cannot happen from this client,
  because the button is disabled until it does; the rule above is what
  guarantees that.
- **409**, `code: "owned_servers"`, the caller owns communities other people
  are in. The body lists them **by name** with a member count, and the screen
  renders them under *Do one of these first, for each community you own* with
  the two remedies. A delete button that fails silently on this is worse than
  no delete button at all, which is why `ApiException` now carries the whole
  refusal body rather than only its sentence.
- **502**, Clerk would not delete the identity. Nothing local was touched and
  retrying is safe; the server's own sentence says so and is shown verbatim.

### Export goes through the system file picker

The web client mints a blob URL and clicks an invisible link; iOS writes a temp
file and hands it to the share sheet. Android's own answer is
`ActivityResultContracts.CreateDocument`, which needs **no** `FileProvider`
entry in the manifest and no storage permission, and which lets somebody put the
file where they will find it again rather than where the app chose.

The bytes are fetched **before** the picker opens. The other order is a file the
user has already named and filed away that turns out to be empty.

### What is verified

On an emulator against a live local server:

- The export saved as `pqp-my-data-2026-08-26.json` through the system picker,
  4494 bytes, valid JSON, `format: "pqp.personal-data-export.v1"` with
  `account`, `messages`, `servers`, `conversations`, `blockedUsers`,
  `auditEntries` and `reportsYouFiled` present.
- *Delete for ever* stayed disabled for an empty field and for
  `dev_user_integ1#617`, one character short, and lit up on the exact tag.
- The 409 rendered the blocking community by name (*Integracao*, *2 other
  members*) with the remedy, rather than failing quietly.
- A throwaway account deleted itself for real: the app dropped to the sign-in
  screen and the `users` row and every `server_members` row for that id were
  gone from Postgres.

**Unverified:** the 502 path, which needs Clerk to refuse, and deletion under a
real Clerk session rather than the dev bypass. One dev-bypass artefact worth
knowing about: the bypass token is a fixed string that mints an account on any
authenticated request, so a socket that reconnects in the moment between the
delete returning and the sign-out landing creates a *fresh* account with the
same `clerk_id` and a new id. That cannot happen with Clerk, where the identity
itself is gone and no token works.

## The sideload signing key

The APK on the `android-beta` release tag, the one `pqp.gg/android` hands out,
is signed by a key that has to stay the same forever. Android refuses to install
an update over an app signed by a different key: the install simply fails, the
message a tester sees is not worth reading, and the only way out is to uninstall
and lose whatever the app kept on device. So the signing key is not an
implementation detail of the build, it is the thing that decides whether an
update is an update.

### Why the cache approach broke

CI used to sign the sideload variant with `~/.android/debug.keystore`, the
throwaway key the Android tooling generates on any machine that does not have
one, and keep the runner's copy alive between runs with `actions/cache` under
the stable key `android-sideload-debug-keystore-v1`.

That cannot be durable, and the reason is in GitHub's own rules: **a cache entry
is evicted after seven days without a read**. This workflow only runs when
`android/**`, `packages/shared/src/**`, `server/src/ws/**` or
`client/src/lib/peer-connection-manager.ts` changes. A quiet fortnight on the
Android side is completely ordinary, and every one of them silently threw the
signing key away. The next publish generated a fresh one, went out green, and
every tester holding an older APK simply could not update. Nothing in the build
noticed, because from the build's point of view nothing had gone wrong.

That is what happened to the 0.3.0 publish: the cache was gone, and the APK on
`android-beta` was signed by a key that had existed for about four minutes.

### What replaces it

A real keystore, generated once, held in repository secrets, and pinned by its
certificate fingerprint so it cannot change quietly again.

| Actions secret | What it holds |
|---|---|
| `ANDROID_SIDELOAD_KEYSTORE_B64` | `base64 -i pqp-sideload.jks \| tr -d '\n'`, one line |
| `ANDROID_SIDELOAD_KEYSTORE_PASSWORD` | the store password |
| `ANDROID_SIDELOAD_KEY_ALIAS` | `pqp-sideload` |
| `ANDROID_SIDELOAD_KEY_PASSWORD` | the key password (the same value here) |

The key itself: PKCS12, RSA 2048, 10000 days, alias `pqp-sideload`, subject
`CN=pqp sideload, OU=pqp, O=pqp.gg, L=Sao Paulo, ST=SP, C=BR`. Certificate
SHA-256, which is public by construction and is what the assetlinks file below
publishes on purpose:

```
EE:28:41:C9:89:FD:20:0D:27:8B:32:D4:30:A3:63:A1:E7:D2:2E:20:0F:86:19:E2:82:D6:F0:6B:DA:46:BB:F3
```

`.github/workflows/android.yml` decodes the secret into `$RUNNER_TEMP`, hands
the path to Gradle as `PQP_SIDELOADKEYSTOREFILE` and friends, and then does two
things the old version could not:

1. **Refuses to publish without it.** On a `push` to `main` or a
   `workflow_dispatch`, an empty `ANDROID_SIDELOAD_KEYSTORE_B64` is an
   `::error::` and a failed job, not a fallback. A publish that breaks every
   tester's update should be a red build, not a green one.
2. **Reads the signature back off the artifact.** `apksigner verify
   --print-certs` on the built APK, compared against `SIDELOAD_CERT_SHA256`
   pinned in the workflow's `env:` block. Checking the artifact rather than the
   config is the only version of this check that would have caught the cache
   eviction, because the config was fine; it was the file underneath it that
   disappeared.

`android/app/build.gradle.kts` creates a `sideloadRelease` signing config only
when those inputs are present, and the `sideload` build type falls back to the
local debug key when they are not. So `./gradlew :app:assembleSideload` still
works on a laptop with no secrets and no keystore, and on a fork PR, which gets
no secrets at all. The fallback is a convenience for local builds only; the loud
check is in the one place it matters, the publishing run.

### The local backup, which is the only recoverable copy

GitHub Actions secrets are write-only. Once set, nobody, including the repo
owner, can read the value back. If the keystore is lost, it is lost, and every
tester uninstalls.

So it also lives at **`~/.config/pqp/android-sideload-keystore/`** on the
maintainer's machine (`pqp-sideload.jks`, `password.txt`, `README.txt`, all mode
0600). That directory is the durable copy. Back it up wherever the things that
cannot be regenerated are backed up. It is not in this repo and must never be:
no keystore, no password, in git, ever.

To build a signed sideload APK locally with it:

```bash
cd android
PQP_SIDELOADKEYSTOREFILE=~/.config/pqp/android-sideload-keystore/pqp-sideload.jks \
PQP_SIDELOADKEYSTOREPASSWORD="$(cat ~/.config/pqp/android-sideload-keystore/password.txt)" \
PQP_SIDELOADKEYALIAS=pqp-sideload \
PQP_SIDELOADKEYPASSWORD="$(cat ~/.config/pqp/android-sideload-keystore/password.txt)" \
./gradlew :app:assembleSideload
```

### App Links

`client/public/.well-known/assetlinks.json` has to list this fingerprint for
`https://pqp.gg/app/invite/<code>` to open the app instead of a browser chooser.
It is the same value as `SIDELOAD_CERT_SHA256`, in the same colon-separated
uppercase form. When the Play listing opens, the Play App Signing certificate
goes in that array **as well**, not instead: a store install and a sideload
install are different signatures and both have to be claimed.

### Rotating it, deliberately

Only for a real reason (a leak, or moving to Play signing). It costs every
tester a reinstall, the same as losing it, so it is not a tidy-up.

1. `keytool -genkeypair -v -keystore pqp-sideload.jks -storetype PKCS12 -alias
   pqp-sideload -keyalg RSA -keysize 2048 -validity 10000` in a directory
   outside the repo.
2. Replace all four `ANDROID_SIDELOAD_*` secrets (`gh secret set NAME --repo
   rafaelcg/pqp < file` keeps the value off your screen and out of your shell
   history).
3. Replace the copy in `~/.config/pqp/android-sideload-keystore/`.
4. Update `SIDELOAD_CERT_SHA256` in `.github/workflows/android.yml` **and** the
   fingerprint in `client/public/.well-known/assetlinks.json`. The verify step
   fails the build if you forget either.
5. Tell testers to uninstall and reinstall before they will get another update.

### The one-time cost of this fix

Every tester who installed a beta before this landed has an APK signed by some
evicted-cache key. The first correctly signed publish cannot update over it.
They uninstall pqp once, install the new APK from `pqp.gg/android`, and every
update after that is an ordinary in-place update.

## Shipping to Google Play

The app was approved on Google Play. This is the pipeline that ships a
**production** release, and it is deliberately a second workflow rather than a
mode of `android.yml`: that one runs on nearly every push and holds a key Play
must never see (the sideload key, previous section); this one runs rarely and
holds two credentials that only exist for Play.

### The upload key is not the sideload key

`docs/ANDROID_RELEASE.md` §2 already walked through creating it, and the
keystore that exists at `~/pqp-upload.jks` on the maintainer's laptop (dated
2026-08-26, ahead of the approved submission) is that upload key, not the
sideload one in `~/.config/pqp/android-sideload-keystore/` — that directory's
own `README.txt` says so explicitly: *"This is NOT the Play upload key. Play
has never seen it and never will."* `android/app/build.gradle.kts` keeps them
as two named signing configs (`release` for the upload key, `sideloadRelease`
for the beta key) for exactly this reason.

**Rafael, confirm this before trusting it**, since nobody but the account
holder can read a Play Console page: Play Console → your app → **Setup → App
signing**, and compare the **Upload key certificate** SHA-256 fingerprint
shown there against:

```bash
keytool -list -v -keystore ~/pqp-upload.jks -alias pqp-upload
```

If they match, `~/pqp-upload.jks` is confirmed as the live upload key and
`ANDROID_UPLOAD_KEYSTORE_B64` below should be built from it. If they do not
match, or the alias is not `pqp-upload`, something else signed the approved
build and it needs to be found before any CI upload is attempted — an upload
signed with the wrong key is a hard rejection from Play, not a warning.

**Back this file up properly first.** It currently lives only at
`~/pqp-upload.jks`, unlike the sideload key, which has a durable copy at
`~/.config/pqp/android-sideload-keystore/` with its own password file and
README. Losing the upload key is recoverable through Google support (unlike
losing an app signing key, which Play App Signing exists to avoid), but it is
still a support ticket and a delay. Move it to
`~/.config/pqp/android-upload-keystore/` alongside a `password.txt` and a short
README the same shape as the sideload one, and keep that directory backed up
off this laptop.

### Requirements check, against what is actually configured

| Requirement | State |
|---|---|
| Target API level | `targetSdk = 37` (`android/app/build.gradle.kts`). Play's rule moves every year; 37 is ahead of any current floor. Recheck the live number at [developer.android.com/google/play/requirements/target-sdk](https://developer.android.com/google/play/requirements/target-sdk) before a release if this doc is more than a few months old |
| 64-bit | Met by construction. No `abiFilters`/`splits` block restricts the native libraries, so `bundleRelease` ships all four ABIs (including `arm64-v8a`) in the `.aab` and Play generates the per-device APK |
| App Bundle, not APK | `bundleRelease` is what this pipeline builds and uploads. `android.yml`'s sideload path stays an APK on purpose — GitHub's release asset is a sideload, not a store artifact |
| `versionCode` strictly increasing | Currently `6` (`versionName = "0.3.1"`), a hand-bumped literal with a comment at the call site explaining why the last bump mattered (crash on version 1's SIGTRAP, fixed but unshippable until the number moved). See "The versionCode scheme" below — this pipeline verifies it, it does not derive it |
| Privacy policy URL | `pqp.gg/privacy` (`client/src/pages/legal/privacy.en.tsx` / `privacy.pt-BR.tsx`), already what the iOS listing uses |
| Data safety form | Already filled in, per `docs/ANDROID_RELEASE.md` §6. What the *build* has to keep matching it: the manifest declares `RECORD_AUDIO`, `BLUETOOTH_CONNECT`, `POST_NOTIFICATIONS`, `VIBRATE`, and the two foreground-service types (`FOREGROUND_SERVICE_MICROPHONE`, `FOREGROUND_SERVICE_MEDIA_PROJECTION`) — if `android-telecom` (open PR) lands and adds call-management permissions, or attachments (B5) ship on Android, revisit the form before the next release; neither is on this branch |

### The versionCode scheme

There is no automatic derivation here, on purpose. `versionCode` and
`versionName` live in `android/app/build.gradle.kts` as literals, bumped by
hand for every release, exactly as `docs/ANDROID_RELEASE.md` §1 and §8 already
say. The release workflow does not compute a new number from the tag or the
run number; it **reads** the two values out of that file and, on a tag push,
refuses to build if the tag's version does not match `versionName` — a cheap
guard against tagging before bumping, not a replacement for bumping.

**Before every release:** bump both in `android/app/build.gradle.kts`
(`versionCode` up by at least 1, `versionName` to the new version), commit,
then tag `android-v<versionName>`.

### One-time setup (Rafael only — an agent must not do this)

1. **Play Console → Setup → API access.** Create or link a Google Cloud
   project if none is linked yet.
2. **Create a service account** from that page (or in the linked Cloud
   project's IAM), then in Play Console grant it access to this app with the
   **Release manager** permission (upload and release to any track; it does
   not need "Admin").
3. **Create a JSON key** for that service account and download it.
4. Set five GitHub Actions secrets on `rafaelcg/pqp`:

   | Secret | Value |
   |---|---|
   | `PLAY_SERVICE_ACCOUNT_JSON` | the full contents of the service-account JSON file |
   | `ANDROID_UPLOAD_KEYSTORE_B64` | `base64 -i ~/pqp-upload.jks \| tr -d '\n'` (after moving it to the durable location above, use that path) |
   | `ANDROID_UPLOAD_KEYSTORE_PASSWORD` | the store password chosen in `docs/ANDROID_RELEASE.md` §2 |
   | `ANDROID_UPLOAD_KEY_ALIAS` | `pqp-upload` |
   | `ANDROID_UPLOAD_KEY_PASSWORD` | the key password (same value as the store password, if that is how it was generated) |

   ```bash
   base64 -i ~/pqp-upload.jks | tr -d '\n' | gh secret set ANDROID_UPLOAD_KEYSTORE_B64 --repo rafaelcg/pqp
   gh secret set ANDROID_UPLOAD_KEYSTORE_PASSWORD --repo rafaelcg/pqp
   gh secret set ANDROID_UPLOAD_KEY_ALIAS --repo rafaelcg/pqp --body pqp-upload
   gh secret set ANDROID_UPLOAD_KEY_PASSWORD --repo rafaelcg/pqp
   gh secret set PLAY_SERVICE_ACCOUNT_JSON --repo rafaelcg/pqp < service-account.json
   ```

   `gh secret set NAME` with no `--body` reads from stdin, so a password never
   touches shell history. Until all five are set, `.github/workflows/android-release.yml`
   still builds, lints, tests and attaches the `.aab` as a workflow artifact —
   it skips only the Play upload, loudly, with a job-summary note saying which
   secret is missing.

5. **Create the `play-production` GitHub Environment** (repo Settings →
   Environments → New environment, name it exactly `play-production`) and add
   at least one **Required reviewer** (Rafael). The workflow already
   references this environment — `environment:` on the `release` job resolves
   to `play-production` only when `track: production` is chosen from
   `workflow_dispatch`, and to a separate, unrestricted `play-internal`
   environment otherwise — but a referenced environment with no protection
   rule configured on it is a no-op: creating it here, with the reviewer, is
   what actually makes choosing `production` from the dropdown pause for
   approval instead of publishing immediately (Farol review on PR 679, before
   which there was no such gate at all). `play-internal` needs no setup;
   letting it not exist yet is fine too — an unconfigured environment simply
   has no protection rules, which is the correct behaviour for it.
6. **Restrict who can create `android-v*` tags**, with a repository ruleset
   (Settings → Rules → Rulesets → New tag ruleset, target pattern
   `android-v*`, restrict tag creation to specific people/teams or require it
   to come from a signed/verified commit). A tag is not a reviewed change the
   way a merged PR is, and this job runs with the Play upload keystore and
   service account the moment a matching tag exists — the workflow's own
   "Verify the tag is reachable from main" step is a code-level backstop
   (refuses a tag pointing at a commit not on `main`), not a substitute for
   controlling who can push the tag in the first place.

### Per-release flow

1. Bump `versionCode` and `versionName` in `android/app/build.gradle.kts`
   (see "The versionCode scheme" above). Merge that to `main` like any other
   change.
2. Tag it: `git tag android-v0.3.2 && git push origin android-v0.3.2` (the tag
   must equal the `versionName` you just set, prefixed `android-v`).
3. Watch the **Android release** workflow run. It builds `bundleRelease`
   (which also runs `lint`, `testDebugUnitTest`, and the native-JNI-class
   check that already guards `android.yml`), verifies the bundle is actually
   signed, uploads it to Play on the **internal** track with status
   `completed`, and attaches the `.aab` as a workflow artifact either way.
4. **Promote to production the way Play expects**: Play Console → your
   release on the internal track → **Promote release** → Production. This
   reuses the exact bundle already on the internal track; it does not
   re-upload. **Do not** re-run this workflow with `track: production` to
   "promote" a build that already went to internal — Play refuses a second
   upload of a `versionCode` it has already seen, so that would fail with a
   duplicate-version error. `workflow_dispatch` with `track: production` is
   for the separate case of building a *fresh* release and sending it
   straight to production, skipping internal entirely — only do that once the
   normal internal-first flow has been used a few times without surprises.
5. Fill in the release notes in Play Console (per-locale, pt-BR and en-US) if
   the `release_notes` workflow input was left blank; it falls back to a
   generic line rather than blocking the upload.

### Rollback

`status: completed` means the workflow's own upload goes to 100% of the
track's audience immediately; there is no staged-rollout percentage set from
here. Two levers exist once something is live and wrong, both in Play
Console, neither of them this repo's CI:

- **Halt the rollout** on the affected release (Production → Releases → the
  release → Halt rollout / Remove from tracks) to stop it reaching more
  devices. It does not un-install anything already delivered.
- **Roll forward**, not back: Play does not let a `versionCode` already seen
  be re-served, so recovering from a bad release means bumping the version
  again with the fix and shipping it through the same per-release flow above,
  same as every other platform in this repo (Fly, Cloudflare Pages).

## CI

**Deliberately not added.** The build needs an Android SDK, an accepted licence
and a JDK, and the existing `ci.yml` is a pnpm/Node pipeline; bolting an Android
job onto it risks the pipeline that guards the API for a build nobody is
releasing yet. What it would look like, when it is wanted, as its own workflow
file (`.github/workflows/android.yml`) so a failure cannot block the web or API
deploys:

```yaml
name: android
on:
  pull_request:
    paths: ["android/**", ".github/workflows/android.yml"]
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-java@v4
        with: { distribution: temurin, java-version: "21" }
      - uses: android-actions/setup-android@v3
      - run: ./gradlew :app:assembleDebug lint
        working-directory: android
```

Two things to know before writing it: `compileSdk = 37` is newer than AGP 9.3.2
knows about (hence `android.suppressUnsupportedCompileSdk` in
`gradle.properties`), and CI would need that platform installed or the compile
SDK lowered to 36.

## What is real

Built and **verified against a live local server on two emulators**: launch, the
dev-bypass session, the age gate, the server list with create and pull to
refresh, the channel list with categories and text/voice sections, the full
message round trip (join, send, broadcast, render, and the row persisted
server-side with a real id), reconnect handling, sign-out, and the two
languages.

**Voice carries audio.** Two clients on two accounts, `getStats()` read on both
sides: `inbound-rtp` bytes and packets climbing in both directions over a
selected `srflx/srflx` UDP pair, millions of PCM samples reaching the audio
device with almost nothing concealed, and `dumpsys audio` confirming
`MODE_IN_COMMUNICATION` routed to `type:speaker`. Also verified between the two
clients: a mid-call renegotiation from the *polite* side, a moderator eviction
that stops the microphone and drops the notification, and a call rebuilt from
scratch after the socket died.

**The one thing still not proven is a human ear.** The emulator's virtual
microphone is not wired to the host's input (`mic=0.0000` with a tone playing in
the room), so what the pipeline is faithfully carrying is silence. Every link
in the chain is measured except the two acoustic ends the emulator does not
have. Screen sharing covers most of that gap by another route: it puts *real
content* on the same peer connection, the same ICE pair and the same DTLS
transport, and it arrives and renders.

**Screen sharing sends and receives.** Capture at 720x1606 from a 1280x2856
display, and 720x1606 is what the receiving client's `inbound-rtp` reported:
checked where it arrives, not where it was asked for. Stopping the share removed
the video cleanly rather than freezing a last frame.

Built and **verified between two clients**: direct messages, group
conversations, and the friends list. The detail, including which parts were
exercised and which were not, is in **Direct messages and the friends list**
above.

Built and **partly verified**: push. Everything downstream of delivery is
exercised on a device, including the guard that keeps a notification off a
channel already on screen; FCM delivery itself is not confirmed on a Play
install. **Do not write "Android push works"** until a real device running the
Play build has received a real message from the production server.

There are JVM unit tests over the pure parts worth pinning: the capture sizing
arithmetic, the stats parsing, deep-link parsing, push presentation, the chat
markdown grammar and who may edit, delete or pin. There
are still **no instrumented tests**, and nothing proves a new `stringResource`
has a Portuguese counterpart.

Built, unit-tested and **not yet exercised on a device**: chat markdown, edit,
delete, reply, the pinned list, mention autocomplete and the GIF picker. See
**Chat basics** above for what each one is and what would settle it.

Built and **verified against a live local server**: personal data export and
in-app account deletion, including the 409 that lists the communities blocking
deletion by name. The Play requirement is met. The detail, and the two things
about it that are not proven, are in **Your data** above.

### Media in a message

This is about **rendering**. Sending is its own section (**Attachments**
above) for files, and **Chat basics** for the GIF picker, which now exists here
too: a picker GIF may have come from any of the three clients.

- **GIFs animate.** They did not before `coil-gif` was added, and nothing said
  so: Coil decodes a still image with no help, so an `ImageLoader` with no
  animated decoder registered answers a GIF with its first frame and no error
  anywhere. Both attachment routes are covered, because both arrive as
  `image/gif` and go through the same decoder: the picker's (`POST
  /api/channels/:id/attachments/gif`, a row holding a GIF provider URL) and a `.gif`
  uploaded as a file, which since **Attachments** can now be uploaded from here
  too. `AnimatedImageDecoder` is registered from API 28 and `GifDecoder` below
  it, because `minSdk` here is 26 and the former is `@RequiresApi(28)`.
- **A pasted GIF link renders as the GIF**, the way
  `client/src/lib/gif-media.ts` does it, so a Tenor URL somebody typed does not
  read as a hundred characters of text on the phone and a picture everywhere
  else. The host allowlist is copied from `packages/shared/src/gifs.ts` into
  `ui/media/GifLinks.kt` and pinned against it by `MediaContractTest`.
- **Video plays, in the app.** Before this there was no player in the module at
  all, so a `video/mp4` fell through to the download chip: not broken, never
  written. It is a full-screen Media3 player opened by tapping the attachment,
  and the card itself fetches nothing until then, which is what `preload="none"`
  buys the web. The honest consequence is that there is no poster frame, since
  producing one means downloading the video to decide whether to download the
  video. The cheaper hand-off to the system player was rejected on two grounds:
  the read URL is presigned and expires, and `toPublicAttachment` signs
  everything that is not an image with `Content-Disposition: attachment`, so an
  external handler is as likely to download it as to stream it.
- **One player at a time**, and only while the dialog is open. A per-row
  `ExoPlayer` means a `MediaCodec`, a surface and a buffer per visible video in
  a `LazyColumn`, all bidding for the same audio focus as a call.
- **It costs 0.72 MB.** `media3-exoplayer` plus `media3-ui` plus `coil-gif`,
  measured as the difference between two shrunk release APKs rather than from
  the artifact sizes, on what was then a 55 MB APK that is mostly the WebRTC
  native libs. It is a 103 MB APK now: LiveKit ships a second, prefixed
  libwebrtc (`liblkjingle_peerconnection_so.so`, 47.6 MB compressed across the
  four ABIs) alongside the app's own. Play splits an AAB per ABI so a phone
  downloads roughly 12 MB more; the universal GitHub-beta APK carries all of it.
- **Audio attachments are still a download chip.** The web renders an `<audio>`
  element with `preload="none"`; this does not. That is the next obvious piece,
  and `MediaContractTest` pins it as a decision rather than an oversight.

**Not built:** a GIF picker, replies, editing, pinning, threads,
search, members and moderation surfaces, profile editing, communities, game
connections. No camera **to send**, no screen-share audio *out of* this device,
no speaking indicators on mesh, no push-to-talk. Per-person volume exists (see below). LiveKit rooms are
joined and can now be watched in: an incoming screen share renders, with the
presentation's sound, at a capped layer, and remote cameras render as a strip
of tiles under the call bar. No audio has been heard over that path from this
client and no SFU frame has been drawn on hardware. Publishing a screen stays
mesh-only.
`assembleRelease` is unsigned unless a Play upload keystore is provided
(see [`ANDROID_RELEASE.md`](./ANDROID_RELEASE.md)). The GitHub beta APK is
a separate `sideload` build type, debug-signed on purpose.

## Per-person volume in a call

The call bar has a "Volume de cada um" row whenever somebody else is in the
room. It opens a bottom sheet: a face, a name, a percentage, a mute button and
a slider per person. The row is a labelled button on purpose, not a long press:
the web version sat behind a hover for months and nobody found it.

- **Range and default:** 0 to 200%, default 100%, in 5% steps. iOS has the same
  range; the web stops at 100%.
- **Remembered:** per user id (the peer id changes on every join), in memory
  for the app session, as on web and iOS. Not written to disk, and a call
  ending does not reset it. `PeerVolumes` in `voice/PeerVolumes.kt`.
- **Mute** is the slider at zero. Unmuting goes back to the last level above
  zero, not to 100%.
- **Mesh:** `RemoteAudioGate` keeps a level per peer and applies it to every
  audio track of that peer (the microphone and a share's sound, one slider per
  person) through `AudioTrack.setVolume`, including to a track that arrives
  after the slider moved. A moderator's server mute disables the track and
  leaves the chosen level alone, so lifting it brings the person back at that
  level.
- **LiveKit:** `LiveKitEngine.setPeerVolume` holds the level per peer and calls
  `RemoteAudioTrack.setVolume` on every audio publication, again at subscribe
  time. The server mute is the SFU's business there.
- **Verified:** unit tests for the rules and the gate, and the sheet driven on
  an emulator against a local API with a second web participant. **Not
  verified:** that the gain is audible, which needs real audio from the other
  end.

## Settings from inside a call

The call bar has a quiet "Configurações do app" row (gear, muted text, no
container) under the share and soundboard rows. It pushes `YouRoute`, the same
screen the Tu tab and the profile button show, above whatever is open. The bar
lives above the `NavHost`, so the call is untouched and back returns to the
call. It is hidden while that screen is itself showing. The label says "do app"
because that screen has the server and version, status, notifications, the voice
connection check, blocked people, your data and sign out, and no microphone or
camera settings. It also shows while a call is still joining, which is when the
connection check on that screen is most wanted.

## Jam

The phone half of **jam** (`docs/JAM.md`, `docs/JAM_ENGINE.md`): see it, hear
it, react to it. A `jam` channel holds songs; a song is a pile of stems, one per
person; the phone plays the in-mix stems together, and **records a part of its
own** ("Gravar minha parte" on a song, "Gravar" on the wall for a first take of
a new song; see "Recording a part" below). Code is `app/.../jam/` (the studio is
`jam/record/`); iOS drew the playing scope (`docs/IOS.md`), and where a choice
was arbitrary (the tile sizes, "falta voz", the unread rule, the audition)
Android follows it so the two phones agree. It also **edits a song** (name, artist
and cover) and **adjusts a take** of its own (volume, place in time, cuts); see
"Editing a song and adjusting a take" below. Not here: recording a camera video
(the studio is audio only), framing a cover photo (the phone sends the centred
square), and the public jam site.

### Invisible without the flag

A jam channel is drawn only where `GET /api/jam/config?serverId=` says
`enabled` (`drawable(channel, includeJam)` in `ChannelListRules.kt`). A server
with no jam channel asks nothing. One with jam channels asks the config once
per visit and, only when it is on, one first page per jam channel for the row's
count; flag off, the list is exactly what it was and no song is read.
`ChannelListRulesTest` and `JamWallViewModelTest` pin both halves. The row has
its own glyph (lucide `music`), the song count where a voice room keeps its head
count (`50+` on a full page: the list has no total), and a bold name and the
edge tick when somebody else made or touched a song since this device last
opened the wall (the server has no per-person cursor for jam yet; the cursor is
a per-device `SharedPreferences` value, `JamSeenStore`).

### The engine, and why it is not several players

One `AudioTrack` fed by `JamMixer`, our own sum. Several `MediaPlayer` or
`ExoPlayer` instances "started at the same time" do not line up: each has its
own codec, buffering and clock, start-up differs by tens of milliseconds and
varies run to run, and nothing ties their drift together, which is the one
thing a jam cannot have. The mixer has one clock by construction: output frame
`f` is the sum of every stem's sample at `f`, so the relative position of two
stems is whatever `JamAlignment` says and nothing can move it, and a seek or a
pause cannot de-sync anything because the next buffer is just rendered from the
new frame. It is pure Kotlin (a stem is a `PcmSource`: an array in tests, a
memory-mapped file in the app, so eight ten-minute stems cost page cache and not
heap), so it is tested on the JVM against known impulses.

- **Decode** (`JamDecoder`): `MediaExtractor` + `MediaCodec`, the platform's own
  decoder for every format the server accepts, to mono 16-bit at 48 kHz in the
  cache directory, two decodes at a time, cancellable. A stem that cannot be
  decoded is a `JamStemStatus.Unplayable` row ("Essa não toca no teu celular")
  and the rest of the mix plays.
- **Resample** (`JamResampler`): a stem not at 48 kHz is brought there offline
  with a windowed sinc (Blackman-Harris, 16 taps each side, the cutoff pulled
  to the destination's Nyquist when the rate goes down) and **no delay**: output
  `j` is the source at exactly `j * src / dst`. A streaming resampler's group
  delay is what put the iOS engine's 44.1 kHz impulse 17 frames late.
- **Place** (`JamAlignment`): `offsetMs` is the song time of the stored file's
  FIRST sample and a trim hides audio without moving it, so stored frame `j`
  sounds at `frames(offsetMs - origin) + j` and only
  `audio[trimStart, length - trimEnd]` is heard (the web recorder's rule and the
  web player's `planSegment`; every stored track was recorded there). The
  transport's zero is the earliest HEARD sample of any stem
  (`offsetMs + trimStartMs`), so a count-in take (`offsetMs -2023`,
  `trimStartMs 2023`) starts at 0 and nothing is cut off. Trims count from the
  decoded file's real ends. Until 2026-11-10 this followed the old wording in the
  header of `jam.ts` ("where the first PLAYED sample sits") and played every
  stem `trimStartMs` early: a take with a count-in two seconds ahead of one
  without (`JamWebTakeAlignmentTest`).
- **Output** (`JamPlayer`): one audio thread writing non-blocking, every sink
  call on that thread, a 1024-frame buffer, about 130 ms of track buffer. The
  position the playhead and the video follow is the sink's PRESENTED frame
  (`AudioTrack.getTimestamp`, interpolated), what is heard.
- **Levels** ramp across a buffer (a mute is not a click); the mix is identity
  below 0.9 and a smooth tanh ceiling above it.

### Alignment, measured

`JamMixerTest` renders real stems (impulses at known file positions) through the
real mixer and reads where each lands in the output, against the hand-computed
timeline rule. No hardware. `JamWebTakeAlignmentTest` does the same with three
takes shaped like the web recorder's uploads (guitar 48 kHz `offset -2023,
trimStart 2023`; bass 48 kHz `offset -137, trimStart 637, trimEnd 1000`; keys
44.1 kHz `offset -2050, trimStart 2050`), one-sample clicks at known song times,
read from the output from the top and after a seek: every click is 0 frames from
where the web plays it (the 44.1 kHz stem too, the resampler has no delay), and
the mix is 60 000 ms long. On the previous arithmetic the same test read the
first click -2023, -637 and -2050 ms from the web's.

| Case | Expected frame (48 kHz) | Measured |
|---|---|---|
| B, offset -250 ms (count-in): first and last sample | 0, 5999 | 0, 5999 |
| A, offset 0: first and last sample | 12000, 23999 | 12000, 23999 |
| C, offset 100 ms, 200 ms off the head, 300 ms off the tail: first heard / last heard (the file starts at 16800 and a trim moves nothing) | 26400, 62399 | 26400, 62399 |
| C, the frames just outside both trims | absent | absent |
| a stem 837 ms late | 52176 | 52176 |
| a stem 37 ms behind another | 1776 apart | 1776 apart |
| start in the middle of the song | same frames from there | identical |
| render block of 1, 7, 333, 1000, 4096 frames | no change | identical |
| 44.1 kHz stem, impulse at 0.5 s | 24000 | 24000 |
| 44.1 kHz stem with offset and head trim | 12000 | 12000 |
| 1 kHz tone, 44.1 to 48 kHz, worst error | | 1 of 10000 |
| 30 kHz at 96 kHz brought to 48 kHz, aliased energy | | 0 |
| one stem at unity | sample for sample | identical |

`JamResamplerTest` also holds 8, 16, 22.05, 32, 44.1, 88.2 and 96 kHz impulses
to half a sample. `JamPlayerTransportTest` drives the thread against a sink
that plays instantly: play renders in order from the start, a seek restarts
rendering at the new frame, a pause stops writing, pauses the sink and holds the
position, the end is reported once.

### What the platform's decoders do to time, measured

`JamCodecAlignmentTest` (instrumented; `assets/jam/make-fixtures.sh` makes the
files) decodes one second with a 10 ms 3 kHz burst at exactly 0.5 s, encoded
every way the server accepts (plus WAV), through the real `JamDecoder`, and finds
the burst by cross-correlation. Pixel 10 Pro emulator, Android 17 (API 37.1),
2026-11-10. Lag is mix frames after where it was recorded (48 per ms).

| File | Lag | Decoded length (of 48000) |
|---|---|---|
| WAV 16-bit, 48 kHz and 44.1 kHz | 0 | 48000 |
| FLAC, 48 kHz and 44.1 kHz (what the web engine uploads) | 0 | 48000 |
| Opus in Ogg and in WebM | 0 | 48648 |
| MP3 (LAME header), 48 kHz and 44.1 kHz | 0 (the 576-frame delay is removed by the platform) | 48000 |
| AAC in M4A (edit list), 48 kHz and 44.1 kHz | 0 (the 1024 is removed by the platform) | 48128 and 49041 |
| AAC in **fragmented** MP4 (Safari's MediaRecorder) | **1024 frames, 21.3 ms late** | 49152 |

Opus and AAC keep a few milliseconds of padding at the tail, which only matters
to `trimEndMs` (measured back from the decoded end; 13.5 ms for Opus, 2.7 ms for
AAC). The fragmented-MP4 case is the one place the platform leaves the encoder's
priming in the head: the container declares no encoder delay, so the decoder
cannot know. `JamDecoder` drops the 1024 frames itself, and only for AAC with no
declared delay (`UNDECLARED_AAC_PRIMING`); with the delay declared the platform
already removed it and doing it again would move the stem the other way. After
the fix every format above measures 0. Unlike iOS, MP3 is exact here and WebM
opens.

### Recording a part

A full-screen studio (`JamStudioScreen`, state in `JamStudioViewModel`, hardware
behind `Duplex`) over the song or the wall, in the web studio's order and words:
what you play (the six instruments, the ones the song asks for marked), the
headphones, a count-in, one big red button, then the take is played back WITH
the band while you nudge it earlier or later, record it again, or send it.
Starting a new song asks its name, artist and who may join first (`JamStartSheet`)
and creates the song only when its first take is sent (a nonce makes a retry land
on one song; a take thrown away removes a song made for it while it is still
empty, `DELETE ?ifEmpty=true`). The files are `jam/record/`:

| File | What it holds |
|---|---|
| `JamDuplex` | One `AudioTrack` (the count-in and the band) and one `AudioRecord` (the microphone, `UNPROCESSED` where supported, never `VOICE_COMMUNICATION`, which echo-cancels against the band and disturbs a call), on two threads, keeping every `getTimestamp` either stream gives. |
| `JamTakePlacement` | The arithmetic below. Pure. |
| `JamLatency`, `JamSignals` | The calibration: sweeps and claps, cross-correlation and onset detection, judging and choosing. Pure. |
| `JamRoute`, `JamLatencyStore` | The audio route (output and input device type and name, sample rate) and the calibrations stored per route. |
| `JamTakeRenderer` | What the output plays as a function of the stream frame: pre-roll, count-in clicks, then the band through the real `JamMixer`. |
| `JamFlac` | The upload format (below). |
| `JamTakeStore` | A finished take on disk until it is sent. |
| `JamPostApi` | The three upload steps, and the song create. |

**Where a take lands (`JamTakePlacement`).** The web has one `AudioContext`, so the
backing and the capture are stamped in one unit and only the round trip is guessed.
A phone has two streams on two clocks, so their relation is measured:
`AudioTrack.getTimestamp` says at what monotonic nanosecond an OUTPUT frame is
presented, `AudioRecord.getTimestamp` at what nanosecond an INPUT frame was
captured. Each stream's stamps are folded into the nanosecond its frame 0 sits at
(the median of `nanos - frame/rate` over the stamps nearest the frame that matters,
so a late poll or an earlier under-run moves nothing), and the take's first sample is

    offsetMs = fromMs + (captureAnchor - playbackAnchor) - p0/rate - correction

with `fromMs` the song time at the band's transport zero, `p0` the output frame the
band starts on (after the count-in), and `correction` the one thing a platform gets
wrong and cannot be asked: some audio HALs leave a stage out of a capture or output
timestamp, by a constant that is stable on one route and different on another. It is
measured, never taken from what the phone reports about its own latency. Then the
web's rules, unchanged: the offset is made a whole millisecond by dropping fewer
than a millisecond of leading samples, `trimStartMs = clamp(fromMs - offsetMs, 0,
duration)` hides the count-in and whatever was recorded before the band started (a
trim hides, it never moves), `trimEndMs 0`, and the worked example of the contract
(1 bar count-in, 23 ms round trip: `offsetMs -2023, trimStartMs 2023`) is a test.

**The calibration is required** before the first take on a route, and the record
button is not offered without one. Two measurements: *Medir agora* (loopback: ten
sweeps play out of the phone and are found in the microphone; with headphones, one
cup is held against the microphone) and *Bater no ritmo* (twelve clicks, the person
claps or taps the phone on each; the median is their own habit too, as on the web),
and a typed number (also what a nudge becomes with *Usar esse ajuste nas próximas*).
Either measurement is `lag = where the sound was in the capture - where the
timestamps said it would be`, taken through the same two streams and the same fit a
take uses, so what it absorbs is exactly what a take needs. The window is 150 ms
before to 500 ms after the prediction with the sweeps 700 ms apart, so a pulse can
never be mistaken for its neighbour; the earliest strong peak wins (a wall's echo is
louder and later); a result that found fewer than half the pulses, or whose spread is
large, is "low" and is neither stored nor used. Stored in `SharedPreferences` under
the route's key, one result per method, so a failed re-measure never replaces a good
one. A route that changes (headphones in, Bluetooth on) is a new key and asks again.
The route is previewed from `AudioManager` (and `getAudioDevicesForAttributes` on
Android 13) and read again from the live streams the moment they run.

**Format.** `audio/flac`, 16-bit mono at 48 kHz: it is in `JAM_AUDIO_CONTENT_TYPES`,
it is what the web uploads, and it is the one format every client decodes without
moving a sample (iOS cannot open WebM or Ogg; MP3 and AAC move the audio by a codec-
and platform-dependent amount, `JamCodecAlignmentTest`). The platform has no FLAC
muxer (`MediaMuxer` writes MP4, WebM and Ogg), so `JamFlac` is a port of the web's
hand-written encoder (CONSTANT, FIXED 0..4 with partitioned Rice, VERBATIM), streamed
a block at a time from the mapped capture file. `JamFlacTest` decodes what it writes
with an independent decoder (every CRC, every sample), and `ffmpeg` reads the same
bytes bit-exact. Ten minutes is about 15 to 25 MB, under the 32 MiB ceiling; a take
stops itself five seconds before ten minutes.

**What keeps a take from being lost or wrong.**

- **In a call, it does nothing**, and says so ("Sai da call pra gravar"): recording
  opens the microphone and the speaker the call is using, and the call's audio is
  not touched. A call that connects under a recording stops it and keeps what was
  played.
- **A finished take is on disk before the review shows** (`JamTakeStore`: the raw
  capture, and the placement and the nudge in a sidecar) and leaves only when it is
  sent or thrown away. Leaving the studio asks (keep for later / discard); the app
  being killed, the phone dying or the person leaving costs a tap: the next studio
  for that song (or that channel's new song, with its draft) opens in the review.
- **A take cut short is kept** when at least a second of it can be heard: audio focus
  lost (a navigation prompt, another player), the headphones pulled (`BECOMING_NOISY`),
  the app left (a microphone cannot be held in the background without a foreground
  service, which this does not add), the microphone silenced by the system
  (`AudioRecordingCallback.isClientSilenced`), the route changed, the stream died.
  Shorter than that is dropped and the person is told.
- **A send is retried safely.** The ticket and the upload of a take are kept for the
  life of the studio and a retry reuses them, so a claim whose answer was lost and is
  sent again returns the same track instead of making a second.
- **Speaker and Bluetooth** are warned about ("Bota o fone", "Fone Bluetooth atrasa
  demais") and allowed: a speaker bleeds the band into the take, a Bluetooth route has
  a delay that changes from session to session and that no stored calibration holds.
- A silent take is flagged before it is sent, a route that changed during the take or
  that was not calibrated says so on the review, and the microphone permission is asked
  when the studio opens, with *Abrir configurações* for a refusal that stuck.

**Scrub, mute and solo in the studio** (`jam/JamListenRules.kt`, `jam/ui/JamSeekSurface.kt`, `JamStudioScreen`).
Before a take and in the review the band can be heard (the setup step has a play button, the clock and a slim bar,
the same `JamPlayer` the review uses, loaded with the band alone) and moved through: a tap or a sideways drag on any
lane, or on the 48 dp bar beside the clock (an `android.widget.SeekBar` for TalkBack, "0:04 de 0:28", five seconds a
step). A song that is playing goes quiet under the finger and goes on where it lets go; a release on the last
millisecond stays on the end instead of starting over (`JamScrubSession`); a tick of haptics on reaching either end.
A drag that starts up or down is left to the scroll view. Recording always starts from the beginning of the song and
the lanes are not seekable while a take is made (the setup says so once the playhead is past a second). Every lane has
a 48 dp speaker: a tap mutes it, a long-press hears only that lane (TalkBack gets "Ouvir só" as an action). Solo wins
over that lane's own mute, which comes back when the solo ends (`JamListenMix`, the web's rule; iOS drops the mute on
solo). The person's own take is a lane too, so the band can be muted to hear the take and the take to hear the band.
It is all local listening (a stem's level in the player, and in the recorder's mixer on headphones) and never changes
the file recorded or sent. **Over the phone's speaker the band always plays in full while a take is made**, the
microphone would otherwise carry the change into the take, so the speakers are not drawn on the recording screen
there (the route is re-read from the live stream on the first tick). The line "Só pra ti ouvir. Não muda a música."
shows until the studio has been closed once with lanes on screen (`JamListenHintStore`). On the open song the same
seek component drives the lanes and the bar, a seek made while the stems are still loading is kept and applied when
they are in (`pendingSeekMs`, measured against the tracks' own numbers), and the speaker and solo buttons are 48 dp
under a 36 dp disc. Pinned by `JamListenRulesTest` and eight cases in `JamStudioViewModelTest` (a muted band is silent
in the take on headphones and in full on the speaker). Not verified without a real phone: how the hold-and-resume
sounds on a real output (the emulator's audio was not listened to), TalkBack's adjust gesture on the bar (the node
is a `SeekBar`, the step arithmetic is a unit test).

**Tested without a phone** (`jam/record/`, 100+ cases): `JamRecordPlacementTest` runs a
simulated phone (`SimulatedWorld`: an output and an input with their own latency, two
streams that start apart, and timestamps that are wrong by a constant) through the real
count-in, calibration, placement and mixer, with a player who plays along perfectly,
and reads where each click of the band comes out of the MIXER: within 0.3 ms for three
very different simulated phones (8 to 130 ms of output latency, stamp errors of -45 to
+60 ms), and exactly the calibration's absence (20.5 ms early) without it.
`JamStudioViewModelTest` drives the whole state machine against the same world.

**Not verifiable off a device.** How good any real phone's `getTimestamp` is, the
spread of a real speaker-to-microphone loopback, Bluetooth, a wired headset, a call
actually arriving, the system silencing a microphone, and the capture clock drifting
from the playback clock over a ten minute take (reported by `JamTakePlacement.driftPpm`,
not corrected). The first take on a new model of phone is the test of it, and the
calibration card exists so that person can fix it in seven seconds and a nudge can
teach the route.

### Covers and colours

A song's `coverUrl` (a presigned GET that changes on every read and expires) is drawn
on the wall's tile and the song's header over the instrument-coloured plate and its
waveform, which are what show while it loads and what stays if it cannot be had. The
image is cached under `JamSongSummary.coverKey` (the song and the picture's PATH, the
contract's "the key inside it never changes for a given picture"), in Coil's memory and
disk caches, never under the URL: a song read again, a frame arriving or a new
signature twelve hours on is the same key, and a replaced cover is a new one. A cover
beats the poster frame the app would pick out of a video for the tile (and a song
that has one never reads a video for it), and the playing video still beats a cover in
the header.

The instrument colours are the web's tokens (`--color-inst-*`, `--color-on-inst`,
`client/src/index.css`): guitar yellow, bass blue, drums orange, vocals pink, keys cyan,
other lilac, carried by `JamInstrumentColors` and pinned to the CSS by
`JamRecordContractTest`, which parses the tokens and converts them again. The guitar
was the app's lime and is yellow now, so a guitar lane never reads as one more button.

### The song screen

A header the wall's tile grows into (a shared element: the song is state of
`JamScreen`, not a route, because both ends of a shared transition have to sit
under one `SharedTransitionLayout` and so the wall keeps its pages and scroll
position underneath), every in-mix stem as a row with its waveform under one
playhead (tap or drag any waveform or the bar above the transport to scrub),
per-track mute, solo and volume (local to the phone, never sent), the competing
takes you can hear in place of the mix's and vote on, the in-mix switch for the
song's author or a moderator, and delete where the contract allows it
(`JamPermissions`). Video stems are muted ExoPlayers with their audio track
disabled (no decoder, no audio focus) and locked to the audio clock: a drift
under 45 ms is left alone, up to 350 ms is eased out with a 4 % speed change, past
that a seek (`JamVideoPlan`); at most four play, and before its slice starts a
video waits on its first frame. File time is `song - offset` (kept inside the heard
slice), one `offsetMs` for picture and sound, as on the web.

### Editing a song and adjusting a take

Both are the web's (`jam-edit-sheet.tsx`, `jam-track-adjust.tsx`, `jam-clip-editor.tsx`) with its words, ranges,
steps and rounding, and both are **client only**: `PATCH /api/jam-songs/:id`, `POST /api/jam-songs/:id/uploads` with
`kind: "cover"`, `PUT` and `DELETE /api/jam-songs/:id/cover`, and `PATCH /api/jam-tracks/:id`, all of which existed.
Every one of these writes respects the per-server `jam_channels` flag the way the other Jam writes do: a 403
`jam_channels_off` is said as "Gravar tá pausado neste servidor", and the controls are not drawn at all when
`GET /api/jam/config` says the flag is off. A 403 that is **not** the flag is a permission ("Tu não pode editar essa
música") and the screen reads what the person may do again (`refreshPermissions`).

**Who sees what.** The song's author or a moderator (`viewer.isAuthor || viewer.canModerate`, flag on) sees a pencil
in the song's top bar and "Editar música" in its menu (`JamEditPermissions.canEditSong`). A take's AUTHOR alone, flag
on, sees the faders icon on that take's row (`canAdjustTrack`): the contract gives `gain`, `offsetMs` and the trims to the
track's author only, so the song's author and a moderator do not nudge somebody else's take, they leave it out of the
mix or delete it. Removing a cover is the one edit the flag does not gate, as on the server.

**The edit sheet** (`JamEditSheet`, logic in `JamSongEditor`, tested without a screen): the song as the wall will draw it
(the photo, square, with the name and artist as they are typed), a photo button, and the two fields. The text is
checked with the server's own rule (`JamText`: bidi controls stripped, whitespace collapsed, something visible left,
100 characters), so "Salvar" is never offered for a name the server refuses and a name of zero-width spaces says so.
An untouched field follows the song (a name changed elsewhere is never written back over), only what changed is sent
(`artist` cleared with an explicit `null`, which the app's JSON would otherwise omit), and a save that got halfway
(the name went, the picture did not) asked again sends only the picture. The photo comes from the system photo picker
(`PickVisualMedia.ImageOnly`, no storage permission). It is judged before it is decoded in full (no size or a side under
400 px is refused in words, the web's `JAM_COVER_MIN_SIDE`), decoded at the smallest power-of-two subsample that keeps
the 1024 square, made upright (`ImageDecoder` applies EXIF, the API 26 to 27 path does it by hand), cropped to the
centred square, flattened onto the near-white of `--color-on-media` and sent as a 1024 x 1024 JPEG, under the 4 MiB
`JAM_COVER_MAX_BYTES` (lower qualities are tried before it is refused). The bytes go to the presigned URL with exactly the
signed `Content-Type` and `Content-Length` **when the photo is picked**, and are claimed (`PUT .../cover`) **when the
person saves**, so closing the sheet leaves the old cover exactly as it was. A swipe or a tap outside does not throw away
what was typed or picked: it asks first. Differences from the web, all deliberate: no framing step (the phone sends the
centred square and the tile above the button shows exactly that), and the "too large" line says the photo and its 4 MB
limit where the web reuses the recording's.

**Adjusting a take** (`JamAdjustPanel`, arithmetic in `JamTrackEdit` and `JamClip`, state in `JamAdjust`): the faders
icon opens an editor under the take's lane, with the transport still at the bottom so the take is **heard while it is
moved**. It is a clip on the song's timeline with the band's waveform on its own row above it: drag an end to cut, drag
the middle to move it, or step it earlier and later (a tap is 10 ms, holding repeats after 400 ms every 90 ms and
speeds up to 50 and then 100 ms a step), one volume from 0 to 200 % in a box that says it is what everybody hears, a
zoom between the whole song and its first three seconds, and "Voltar ao automático". The numbers are the web's, pinned to
its source by `JamTrackEditTest`: a nudge is whole milliseconds within +-500 and is **added to the stored `offsetMs`**
(the song time of the file's first sample, #1595) and nothing else; the head trim may go back to 0, neither trim leaves
less than 500 ms to hear; the gain is clamped to 0..2, rounded to a hundredth, and a difference under 0.005 is no
change; only the fields that changed are sent (`patchFor`), JavaScript's `Math.round` is reproduced (a half goes up, also
below zero). Nothing is sent until "Salvar".

*Heard at once.* While the editor is open the engine and the lanes read `JamSongUi.liveTracks`, the stored tracks with
the unsaved edits laid on the one being adjusted. A volume is a level and changes the next buffer; a trim or a nudge
re-places the mix, at most every 60 ms during a drag (each re-placement restarts the buffer), and the transport keeps
its place in **song** time when the origin moves (`rebuild`). Closing without saving puts the stored numbers back.
Adjusting a take that is not in the mix listens to it first (the row's own audition), so what is adjusted can be heard.

*Against the live frames.* The edits are laid on a baseline, the stored numbers they started from
(`JamAdjusting.reconcile`). A frame that leaves the stored numbers alone (a vote, a label) keeps them. Stored numbers that
moved under the editor (the same person adjusting on another device) start the edits again from the new ones, because
"so many ms on top of the stored offset" means something else once the offset moved, and the editor says so. While a
save is out the editor is left alone (its own echo is about to say the same); the answer closes it and is applied like a
frame, unless something newer already landed (`accepts`). A track deleted under the editor closes it. The one playhead
across the lanes skips the open editor, which has one of its own on a different scale.

*Staying reachable.* Save and the way out of the editor are a bar pinned over the transport (`JamAdjustBar`), with the
error of a refused save directly above them, so they are on screen however far the editor is scrolled; the editor scrolls
itself up under the top bar when it opens. Unsaved edits are never dropped silently: system Back, the back arrow, another
take's editor and the studio all ask "Descartar as mudanças?" first (`JamSongUi.adjustDirty`). Every row of actions (the
expanded controls, a competing take's Ouvir, Colocar na mix, faders and Apagar a faixa) is a `FlowRow` of whole buttons, so
none disappears or breaks mid-word between 320 and 430 dp and from font scale 1.0 to 2.0; from 1.4 the lane's four
controls drop under its title, the timing buttons stack and the volume readout sits above its slider. The stage reacts
to horizontal drags only, so a vertical swipe that starts on it still scrolls the list. A flag that goes off under an
open sheet leaves the sheet and its typed changes with an error, and the flag is read again when the screen comes back to
the front or a write is refused for it, so the pencil and the faders follow it in both directions.

**Motion** is a spring on the editor opening and closing, a handle that widens while it is held, a photo that lands
with a small spring and a progress ring while it goes up; all of it is skipped under "remove animations"
(`rememberReduceMotion`). The cut parts of a take are the instrument's colour pulled toward the stage by a fixed share
(a flat shape), never a translucent wash. TalkBack gets each handle as an adjustable slider, and every control has
a label.

**Verified on an emulator** (Pixel 10 Pro profile, Android 17, local API with the dev bypass, `jam_channels` on, MinIO,
device in pt-BR, light and dark, two accounts): the pencil and "Editar música" for the song's author and no faders icon on
somebody else's take; a name and an artist edited, a photo from the system picker (a 1600 x 1200 JPEG) uploaded and
claimed on Save, the song on the server read back as `title`, `artist` and a 1024 x 1024 JPEG of 75 KB at the cover's
URL; a take nudged by holding "Mais tarde" (clamped at 500 ms), both ends dragged, the volume dragged to +62 %,
playback continuing under it and the editor's clip and lane moving, then "Salvar": the server read back
`offsetMs 500, trimStartMs 1546, trimEndMs 1099, gain 1.62`; another client changing the same take's offset and gain while the
editor was open (the editor started again from the new numbers, said so, and showed the new volume); "Voltar ao guardado"
closing with nothing sent; 403 from the API for another person editing the song or a moderator adjusting a take. **Not
verified, needs a person or a real phone**: that the adjusted audio is actually audible and lines up by ear (the
emulator's output was not listened to; the evidence is the engine's own mix length, the playhead and the lanes), a swipe
on a small phone with a 2.0 font scale, TalkBack on the handles, the flag turned off while a sheet is open (the 403
`jam_channels_off` mapping is unit-tested and was not driven on a device), and a non-moderator member (the local owner is
always a moderator, so "no pencil for people who may not" is a unit test of `canEditSong`, not a screenshot).

### Parts that wait for the starter, and "tua parte entrou" (take notices)

The phone half of "Telling the starter" (`docs/JAM_PUBLIC.md`, `jam_take_notices`): a stranger sends a part to a song that is
public, it waits out of the mix, and the server tells the song's starter, and tells the sender how it went. **Client only**:
`GET /api/jam-public/config`, `/inbox`, `/notices`, `POST /notices/ack`, `GET /api/jam-songs/:id` and
`PATCH`/`DELETE /api/jam-tracks/:id` all existed. Code: `jam/JamNotices.kt` (wire models and the two frames),
`JamNoticeStore.kt` (the state), `JamNoticeRules.kt` (pure rules), `JamRequests.kt` (accept, undo, decline),
`jam/ui/JamNoticeCard.kt`, `JamRequestsBlock.kt`, `JamWaitingStrip.kt`. Pinned by `JamPublicContractTest` (every field against
the zod schemas, both frames, kinds), `WireProtocolTest` (the two frames are in its floor), `JamNoticeStoreTest`,
`JamNoticeRulesTest`, `JamRequestsTest`, `DeepLinkTest`, `JamApiTest`.

- **The push.** Its path is `/app/jam/<songId>` (no server, no channel). `DeepLink.target` reads it as
  `DeepLinkTarget.JamPublicSong` (a UUID only: `/app/jam/mine`, `/app/jam/new` and anything else open nothing). Before this
  the path parsed to null and the push's `tag` (`jam-take:<song>:<kind>`) fell through to `Conversation(tag)`, a conversation
  screen on an id that is not one. The router asks the server where the song lives (`openJamSongById`, one read of
  `GET /api/jam-songs/:id`, decoded as `JamSongPlace` because a standalone song has a null channel that `JamSongSummary` cannot
  hold) and `JamSongOpening.of` turns it into: the wall of its channel with the song open (a server this account is in), the
  web in a Custom Tab (`/app/jam/<id>`: a standalone public jam, or a channel of a server the account is not in, which the
  phone has no screen for), "gone" (404, said in a line) or "failed" (nothing changes, said in a line).
- **Frames.** `jam-public-notice` (kind `take` only is drawn: the other kinds are the public jam's takedown and review
  notices, which the phone has no screen for) and `jam-take-decision` are nudges that read the durable lists again
  (`JamNoticeStore`), exactly as the web: a take frame whose song has no card after the read becomes a small toast
  (`jam_take_notices` off on the server writes no item), `admitted: true` is a toast that says it joined by itself. Reads are
  coalesced, a read that did not fully arrive keeps the old list and is asked again 3, 10 and 30 seconds later, a socket that
  comes back reads again, and another account signing in empties everything.
- **The card.** One at a time, the newest, with "Mais N esperando depois dessa", in the FLOW above the screen (it moves the
  content down, it never covers a control) and held back while a song or the studio is open (`JamNoticeStore.hold`, taken by
  `JamScreen`). "Ver e responder" (a take) or "Ver a música" (accepted, refused) spends the item (`ack`) and opens the song; the X
  spends it without opening.
- **On the wall.** A row "N partes esperando tua resposta" with "Ver" (one song: opens it; several: a sheet listing them) and a
  "N esperando" pill on the tile, from the starter's inbox, for the songs the wall holds. They read the STATE, not the notice,
  so they stay with `jam_take_notices` off.
- **In the song.** The block is the first thing on the page, above the stage, with the waiting parts oldest first: "Ouvir com a
  banda" (the take heard in place of the mix's of its instrument, playing as soon as its file is ready), "Aceitar" and "Recusar"
  (asks first: the recording is deleted). Accepting says what the public sees now and offers "Desfazer" for 8 seconds (the same
  take goes back out of the mix, back in the queue); declining says the part was refused and the sender is told, with no undo.
  A refused write is said directly under the part it is about and the part stays where it was. Anything that arrives or answers
  while the list is scrolled down is brought back to the top. Rows are `FlowRow`s of whole buttons (nothing is pushed off or
  broken mid-word from 320 dp at font scale 2.0). A waiting part is not drawn a second time under "Outras versões".
- **The sender.** Needs nothing of their own on the phone beyond the card: "Tua parte de bateria entrou em ..." or "... não
  entrou". The durable item and the live frame arrive wherever the part was sent from (web, another phone).

**What only makes sense with a public jam on the phone, and is not here.** The phone has no public song view. So: a starter of a
STANDALONE public jam (no channel) gets the card and the push, and "Ver e responder" opens the web, where the waiting parts are
answered; the wall strip and pill exist for songs of a channel this account is in; a sender who is not in the song's server sees
"Ver a música" open the web too. The consent notices (`consent`, `removed`, `unpublished`, `part-removed`, `approved`, `rejected`
on `jam-public-notice`) and "Tuas músicas" are not drawn.

**Sharing a song.** The song's menu "Compartilhar link" hands out the web's "chama a galera" message through the system share
sheet (`JamShare`, `jamShareMessage`): it asks for the instruments the song still needs (`stillNeeds`: what it asks for, minus the
band, minus the parts the sender sent that wait for the starter, which the message says are waiting), and the link is the song's
PUBLIC page with `ref=share` (`jam.pqp.gg/m/<id>` on the hosted instance, `<origin>/jam/m/<id>` elsewhere), only for a song that
really has one: `jam_public` on for the account and the song's publication `live` (read for its starter and anybody with a part in
it). "Copiar link" copies the same link. A private channel song keeps today's behaviour (the app's own link). Not here: sending a
song into a chat channel as a card (see the PR for what is deferred).

**Verified on an emulator** (Pixel 10 Pro profile, Android 17, dev bypass, `jam_public` and `jam_channels` on, MinIO, a second
account sending parts over the API): the card arriving live on the wall (pt-BR, 360 dp and font 1.3), the wall's strip and pill,
"Ver e responder" opening the song with the part first, Aceitar then Desfazer, Recusar with its confirmation and the sender's
"refused" item on the server, a refused decline with the server down (said under the part, the part kept), the sender's "entrou"
card live on the phone, a push tap fired as the same intent on a cold start (the song opens), a missing song (the line), a
standalone song (Chrome opens), the share sheet's text and link, 320 dp at font scale 2.0 and English. **Not verified**: a real
push (FCM is not configured for an emulator; the tap was driven by firing the intent the push carries), TalkBack, dark mode on
these surfaces, a phone with a notification permission or a Custom Tab with a signed-in browser, and the emulator's audio output
was not listened to (a take was heard "with the band" by its transport and its lane, not by ear).

### Audio focus, calls and the background

The rule is the voice notes' (`VoiceNotes`): a song never starts while a call
is live, a call that connects under a playing song pauses it (not stops it), and
otherwise it asks for `AUDIOFOCUS_GAIN` as `USAGE_MEDIA` / `CONTENT_TYPE_MUSIC`.
Loss pauses and gives focus back, a transient loss pauses and resumes on gain
unless a call is live by then, "may duck" drops the level to 25 % instead of
pausing, and the headphones coming out (`ACTION_AUDIO_BECOMING_NOISY`) pauses.
The decisions are `JamFocusPolicy`, pure and tested. **Leaving the app pauses**:
there is no foreground service or media session, so a song is never left playing
to nobody with no controls in reach; lock-screen and notification controls (iOS
has them) are the follow-up, and want `media3-session` over a `SimpleBasePlayer`
wrapping `JamPlayer` and a `mediaPlayback` foreground service. Closing the song
screen frees the codecs, the mapped files and the speaker; a rotation does not.

### Live

`JamFrame.decode` has a real branch for each of the seven frames
(`WireProtocolTest` names them in its required floor and `JamContractTest`
holds them against `JAM_FRAME_TYPES`, because they are not in
`chatServerMessageSchema` yet). The wall applies them by id, idempotently (a
change reaches the writer's own socket too), with the frames that arrive while a
page is being read applied on top of the answer, a new song settling in on a
spring with a lime ring and a "nova" mark, and the order following the bump. An
open song applies them to its tracks and reloads the engine only when a stem
came, went or moved (a vote, a label or a gain tweak is not a reload).
Tiles read each song's detail lazily for the waveform, the names and the poster
frame (`MediaMetadataRetriever` on the first in-mix video, two at a time):
three requests at most, queued, and a tile that leaves the screen before its turn
is dropped. The wall's view model owns the channel's slot on the socket
(`join-channel`) for as long as the screen is up.

A song's own link (`/app/server/<sid>/channel/<jamId>/song/<id>`, what "Copiar
link" and the record sheet hand out) opens the wall with the song on top
(`DeepLinkTarget.JamSong`, and an App Links filter beside the forum post's).

### Motion, type and accessibility

Tiles settle in on a spring, staggered; a tile expands into the song; waveforms
draw in; a press leans into the tile; a vote pops; play, pause and vote give a
haptic. All of it is skipped under "remove animations" (`rememberReduceMotion`).
From a 1.5x font scale the wall is one column and the filter chips scroll; from
1.4x the record button is its glyph, still named. Every control has a
TalkBack label and the transport's bar is adjustable (`setProgress`). Light and
dark follow the app. Strings are in `values` and `values-pt-rBR` (tu, no em
dashes; `LocalizationTest` holds both).

### What is verified, and what is not

Unit tests: the contract and the seven frames, the tile rules and the mosaic, the
song rules and the live reducer, the alignment, the resampler, the transport, the
focus and video rules, the wall's view model and the row's flag rule. On an
emulator (Pixel 10 Pro profile, Android 17, local API, MinIO, FLAC, Opus, AAC,
MP3 and a broken stem, an MP4 video): the row, the wall (hero, wide,
small, poster, waveform tiles), filters, a song opening, play with the playhead
and the video counter moving together, scrub, mute, solo, volume, a vote
(confirmed on the server), auditioning a take, the studio end to end (a typed delay, count-in, recording, review, nudge, send, the take on the server as FLAC, a restored unsent take, mic denied, app left mid-take, covers, a 1.6 font scale, dark), a song
arriving live, a broken stem, pt-BR, dark, a 2.0 font scale, the song link,
pause on leaving the app, and the flag off. **Not verified, needs a real phone**:

- audio routing: the speaker, a wired headset, and the headphones-out pause;
- Bluetooth: its output latency and whether the video still meets what is heard
  (the clock is the presented frame, which includes the sink's reported latency,
  but a Bluetooth stack reports it badly);
- real output latency and the video's lock to it;
- a call starting mid-song (the song must pause and not resume under the call),
  and a song refusing to start under a live call;
- another app taking focus (a navigation prompt: pause and resume; a music app:
  pause for good);
- the app going to the background and coming back mid-song, and the screen
  locking;
- the underrun behaviour of the audio thread on a busy low-end phone, and decode
  time and memory for a ten-minute, eight-stem song;
- AAC and Opus decoders on other vendors' codec builds (the table above is one
  Google image).

## Activities (the apps platform on a phone)

Product word "activity", platform word "app": `docs/APPS.md` is the contract, this is the phone's half. Invisible unless
`GET /api/apps/config?serverId=` says `enabled` and something is released for the kind of channel (text or voice; a
forum, a jam, a watch party and every conversation draw nothing). Code: `app/src/main/kotlin/gg/pqp/app/activities/`.

- **What a person sees.** A lime chip with the app's name on the channel row while one runs; above the transcript, a
  strip (who started it, how many are in, one button: Entrar, Assistir or Voltar pra ela); an app-bar button that opens
  the picker (a sheet, one tap on a tile starts it, the consent sheet comes first the first time per app); a one-time
  "Novo: atividades" card; and the full-screen activity (`ui/ActivityScreen.kt`) with a quiet bar (who is in, full screen,
  leave, end). Every failure has its own face: refused seat, ended, no answer in 20 s, a dropped link (the seat is held 90 s
  and taken back by the same `app-join`).
- **Frames.** `ActivityFrame` decodes the six server frames of `packages/shared/src/apps/frames.ts` and builds the four the
  phone sends. `channel-app` reaches every socket that can VIEW the channel, so the row and strip need no subscription;
  `ActivitiesStore` seeds from `GET /api/servers/:id/app-sessions` on open and after a reconnect and a frame that lands
  during a read wins over it. `ActivitySeat` is the seat over `/ws` (join answered by `app-session` or `app-error`, a write
  answered by the next `app-state`, resume on reconnect). `WireProtocolTest` no longer ignores these frames.
- **The sandbox.** The SDK's `connect()` refuses a page that is its own parent, so the bundle runs as on the web, in
  `<iframe sandbox="allow-scripts">` (opaque origin, its own CSP), inside a thin first-party wrapper page loaded with
  `loadDataWithBaseURL("https://pqp.gg/")` (the bundles' `frame-ancestors` already lists that origin, so no change to
  `tools/apps-build`, the API or the apps site; `ActivityContractTest` fails if that list moves). The wrapper does the web
  host's handshake (the frame's hello is answered only from `iframe.contentWindow`) and relays the message port to Kotlin
  through ONE `WebMessagePort` handed to the MAIN frame with `WebView.postWebMessage`: there is no `addJavascriptInterface`
  (it is injected into every frame, the sandboxed one included), and the page takes the native port only from a message
  whose source is null. All validation is Kotlin (`BridgeHost`, strict like `bridge-host.ts`: unknown key is `invalid`,
  caps enforced again, a flood answered `rate-limited`, no user id or token ever built into a message). The web view
  fetches only the apps origin (`shouldInterceptRequest`), never navigates its main frame, has no storage, files or popups,
  and the API client is not reachable from anything the app can touch. The page tells the app the phone's design tokens
  (`ActivityTheme`, the web host's allowlist, checked by a test) and follows light and dark.
- **What a phone has not.** The device store, local files, Saves na conta, share sound and a pane share: the wrapper
  answers `unavailable` (`share.*` `not-allowed`) without a byte reaching Kotlin, as the contract says an older host does.
- **Eco is played, Locadora is watched.** Any app that is not `category: "emulator"` gets a full seat. Locadora needs a
  keyboard or a gamepad, so a phone joins it as a spectator (which the server allows only where `locadora_share` is on;
  off, the strip says "Só no computador"). Its picture arrives through the call's screen share, which the phone's call
  already receives; the frame shows who plays.
- **Debug.** In debug builds the page and frame console go to logcat (tag `pqp.activities`) and the web view is
  inspectable (`chrome://inspect`). The rig: `APPS=true`, `APPS_ORIGIN=http://localhost:5175`, `pnpm apps:dev`, and
  `adb reverse` for the API and 5175 (the apps origin is plain http on a dev box, so mixed content is allowed there only;
  an https origin keeps `MIXED_CONTENT_NEVER_ALLOW`).
