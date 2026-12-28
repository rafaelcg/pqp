# Android release: from `assembleRelease` to a Play closed beta

Companion to [`ANDROID.md`](./ANDROID.md) (what the app **is**) and
[`ANDROID_PLAN.md`](./ANDROID_PLAN.md) (what to build next). This is the third
thing: **what a human has to do by hand**, in order, and nothing left implicit.

Everything here is Rafael-only. An agent must not generate, hold, upload or
paste a keystore, a service-account key or a Play Console credential. The build
side is already wired and tested; what is left is the part with the passwords in
it.

> **The clock is already running.** The Play Console account exists, and Google's
> closed-testing requirement for a new personal developer account is **12 testers
> opted in and 14 continuous days of testing** before production access opens.
> The 14 days do not start until a build is actually live on a closed track with
> testers on it, so step 4 below is the critical path and everything after it can
> happen while the clock runs.

> **The app has been approved on Google Play.** Production access is open. This
> file stays as the record of the manual path that got the first build there —
> §1 through §7 are still accurate for the one-time account and listing
> decisions. For every release *after* the first, use the automated pipeline
> instead of repeating §2's manual upload: [`ANDROID.md` §"Shipping to Google
> Play"](./ANDROID.md#shipping-to-google-play) covers the one-time secret setup
> (reusing the same `pqp-upload.jks` created in §2 below) and the per-release
> flow (`.github/workflows/android-release.yml`, triggered by an
> `android-vX.Y.Z` tag).

---

## What is already done, and what is not

| | State |
|---|---|
| `signingConfigs.release` wired to `local.properties` / `-P` / env | **Done**, and verified end to end against a throwaway keystore |
| `assembleRelease` no longer falls back to the debug key | **Done**, and with no keystore it now produces an *unsigned* APK instead of a plausible-looking rejected one |
| R8, resource shrinking and `proguard-rules.pro` on the release variant | **Done and green**. CI builds release unsigned on every PR |
| `bundleRelease` (the `.aab` Play actually wants) | **Verified working** |
| `.github/workflows/android.yml` | **Done**: build, unit tests, lint, debug APK, unsigned release, sideload APK. `main` (and `workflow_dispatch`) publishes `pqp.apk` to the `android-beta` tag |
| **In-app account deletion** | **Done and exercised on a device.** See §0 |
| Data export in the app | **Done** (`GET /api/me/export`, saved through the system file picker) |
| Play Console: FGS declaration, data safety, listing | **Done.** §5, §6, §7 were completed for the approved submission |
| Voice carrying actual audio | **Still unproven between two humans** as of this build. Join, mute, deafen, the foreground service and a clean teardown are all verified on a device; nobody has heard anybody. See `ANDROID.md` "What is real" for the current state before shipping a voice-dependent release |
| Automated production pipeline (`.github/workflows/android-release.yml`) | **Wired**, gated cleanly on five secrets that are not yet set (`PLAY_SERVICE_ACCOUNT_JSON` and the four `ANDROID_UPLOAD_KEY*`). See `ANDROID.md` §"Shipping to Google Play" |

---

## 0. Account deletion, which is done, and what it cost to prove it

**The old blocker is closed.** This section used to say the Android app had no
way to delete an account and that this was a launch blocker. That was true when
it was written and is now false, and a stale blocker in a runbook costs a real
day when somebody believes it.

In-app deletion and data export both exist, in `android/app/src/main/kotlin/gg/pqp/app/account/`:

- `AccountDeletion.kt` mirrors `deleteConfirmationMatches` in
  `packages/shared/src/api.ts`, so the button lighting up and the request being
  accepted cannot disagree. `AccountDeletionTest.kt` holds it to that.
- `AccountApi.kt` calls `DELETE /api/me` and `GET /api/me/export`.
- `ui/DeleteAccountDialog.kt` is a full-screen, non-dismissible dialog listing
  what is deleted **and what is kept, and why**, requiring you to type your own
  `name#1234`.
- `ui/YourDataSection.kt` puts both on the You screen.

**Exercised on an emulator against a live local server**, not read off a file
list. Both branches:

- *Ordinary deletion.* Typed the tag, pressed Delete for ever. The user row,
  the two communities that account owned alone, and the message it had sent
  were all gone from Postgres, and the app returned to the sign-in screen with
  no crash.
- *Refused deletion.* An account owning a community that still had another
  member got the 409 back, and the dialog grew a section naming the community
  and its member count.

### The dead end the 409 used to lead to, and how it was closed

The 409 branch renders correctly and used to tell the person:

> In each community's settings, either hand it to another member or delete the
> community yourself.

**The Android app had no community settings.** No delete, no ownership transfer,
no leave. So the one in-app route to deleting your account ended in an
instruction the app could not satisfy, which is a Play User Data policy risk in
exactly the way the old missing-deletion blocker was.

Closed on 2026-08-26. The servers list rows carry an overflow menu offering
**Leave community** to a member and **Delete community** to an owner, the latter
behind a typed confirmation of the community's name, matching the account
deletion dialog. `DELETE /api/servers/:serverId` and
`POST /api/servers/:serverId/leave` already existed
(`server/src/api/index.ts:2574` and `:2585`), so no server change was needed.
The blocked-deletion copy now points at that menu rather than at a screen that
does not exist.

Ownership **transfer** is still absent, and deliberately: it needs a member
picker the app has no screen for, and deleting the community is enough to
unblock the account deletion. Somebody who wants to hand a community over can do
it from the web or desktop client, which the copy says.

Verified end to end on a device: refused with the community named, deleted the
community through the new menu, then deleted the account successfully, with the
user row, the community and its messages all confirmed gone from Postgres.

The **web** deletion URL Play asks for on the data-safety form is the same
Settings dialog on `pqp.gg`; give Play a URL that explains the steps rather than
one that deletes on load.

## 1. Decide the two permanent things

Both are irreversible once the first build is accepted, so decide them before
the first upload rather than after.

1. **`applicationId`.** Currently `gg.pqp.app`. It can never change for this
   listing. It is right; just be aware that it is being frozen here.
2. **The signing key.** With Play App Signing (which you want, and which is
   mandatory for new apps) Google holds the *app* signing key and you hold the
   *upload* key. Losing the upload key is recoverable through Google support;
   losing an app signing key would not have been. Opt in.

Also note the version. `versionCode = 4` / `versionName = "0.3.0"` in
`android/app/build.gradle.kts`. **A `versionCode` can never be reused**, even by
a build that was rejected, so bump it for every single upload.

---

## 2. Create the upload keystore

On the laptop, once, in a directory that is **not** this repo:

```bash
export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"

mkdir -p ~/keys
"$JAVA_HOME/bin/keytool" -genkeypair -v \
  -keystore ~/keys/pqp-upload.jks \
  -alias pqp-upload \
  -keyalg RSA -keysize 4096 -validity 10000 \
  -storetype JKS
```

It asks for a store password, a key password and a name. Use a password manager
for both passwords; there is no recovery. `-validity 10000` (about 27 years) is
what Google asks for, because a key that expires inside the app's life makes
upgrades impossible.

**Back it up somewhere that is not this laptop.** The keystore file *and* both
passwords. `~/keys` is not a backup.

**Never commit it.** `android/.gitignore` already covers `local.properties`, and
the keystore lives outside the repo entirely, which is the stronger version of
the same rule.

### Wire it up locally

Add to `android/local.properties` (already gitignored):

```properties
pqp.keystoreFile=/Users/rafael/keys/pqp-upload.jks
pqp.keystorePassword=<store password>
pqp.keyAlias=pqp-upload
pqp.keyPassword=<key password>

# Five properties, not four. See below: a bundle without this one installs,
# launches, and cannot sign anybody in.
pqp.clerkPublishableKey=pk_live_<the production key>
```

### The fifth property is not optional, whatever it looks like

A Clerk **publishable** key is public by design; the web client ships one in its
JS bundle. It is a build input here only because it differs per deployment. But
a release bundle built without it is useless, and used to be useless *quietly*:
`Backend.authMode` fell back to the dev bypass in every variant, so the signed
release aimed at `https://api.pqp.gg` offered "Continue as a local dev account"
as the only button on its sign-in screen, and that token is refused by any
server not running `DEV_AUTH_BYPASS`.

That is fixed. A release build with no key now says so, on screen, instead of
offering the button. It is still a wasted upload, so pass the key.

**It has to be the production key.** The one in `client/.env` locally is
`pk_test_…`; a release built with it renders Clerk's sign-in card with
"Development mode" printed on it, and its tokens come from the dev Clerk
instance, which the hosted API will reject. The live value is the
`VITE_CLERK_PUBLISHABLE_KEY` GitHub secret that `deploy-web.yml` uses.

**Push needs a file, not a key.** The release workflow writes
`android/app/google-services.json` from the base64 `GOOGLE_SERVICES_JSON` secret
(the same one `android.yml` uses). Without it the bundle builds with push off.
It must name the Firebase project the server's `FCM_PROJECT_ID` points at, and
carry the `gg.pqp.app` client. See "Push on the Play build" in `docs/ANDROID.md`.

Verified on a device against an R8-shrunk signed release build: with the key,
Clerk's `AuthView` renders in full. The Clerk SDK survives the shrinker with the
ProGuard rules as they stand.

Then confirm, from `android/`:

```bash
export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
export ANDROID_HOME="$HOME/Library/Android/sdk"

./gradlew :app:bundleRelease
"$ANDROID_HOME/build-tools/36.0.0/apksigner" verify --print-certs \
  app/build/outputs/apk/release/app-release.apk   # after :app:assembleRelease
```

The `.aab` to upload is `android/app/build/outputs/bundle/release/app-release.aab`.
If the keystore properties are absent the build still succeeds and produces
`app-release-unsigned.apk`. That is deliberate, and it is what CI does. An
unsigned artifact is a problem you notice in the same minute you caused it; a
debug-signed one is a rejection three days later.

### The shrinker can produce an APK that installs and then dies

Version code 1 on the internal testing track **crashes the moment anybody joins
a voice channel**, on every device. It is fixed on this branch, and the shape of
it is worth keeping.

```
W jni_zero: jni_zero.cc:38 Failed to find class org/jni_zero/JniInit
F libc   : Fatal signal 5 (SIGTRAP), code 1 (TRAP_BRKPT)
```

`io.github.webrtc-sdk:android` is generated with **jni_zero**, Chromium's JNI
generator, and ships four packages: `org.webrtc`, `org.webrtc.audio`,
`org.jni_zero` and `org.jni_zero.internal`. `proguard-rules.pro` kept the first
two. Nothing in Kotlin ever names anything in `org.jni_zero`, so R8 removed it;
`JNI_OnLoad` inside `libjingle_peerconnection_so.so` calls
`FindClass("org/jni_zero/JniInit")`, does not find it, and aborts the process.

The call site is `PeerConnectionFactory.initialize` in `VoiceEngine.start`,
which runs on the `welcome` frame, so the trigger is "tap a voice channel". It
has nothing to do with being alone in the room, with the network, or with the
device.

**Why nothing caught it.** Debug builds are not minified, so every emulator this
project has ever used was fine. CI builds `assembleRelease` on purpose, to prove
"the shrinker and the ProGuard rules survive". But building is not running, and
a stripped class is a perfectly successful build.

**What catches it now.** `verifyReleaseNativeJniClasses` and
`verifyReleaseBundleNativeJniClasses` open the built `.apk` and `.aab`, read the
dex entries, and fail if a class libwebrtc resolves by name is not in them. They
are wired into `assembleRelease` and `bundleRelease`, so neither the CI step nor
a human preparing an upload can produce an artifact with this hole in it. A dex
file stores class descriptors as plain strings, so the check is a byte search
and has no format to keep up with.

To see it fail, delete `-keep class org.jni_zero.** { *; }` and run
`./gradlew :app:assembleRelease`.

**The general rule this leaves behind:** a dependency that resolves Java classes
from native code needs a keep rule for **every package it ships**, not for the
package whose name you recognise. Check with:

```bash
unzip -l "$(find ~/.gradle/caches -path '*webrtc*' -name classes.jar | head -1)" \
  | awk '{print $4}' | grep '\.class$' | sed 's|/[^/]*$||' | sort -u
```

### Native debug symbols, and why the Play warning may not go away

Play warns on every bundle that carries native code with no symbol file, because
without one a crash inside libwebrtc arrives as a column of raw addresses. The
build now asks for the symbols:

```kotlin
release {
    ndk { debugSymbolLevel = "SYMBOL_TABLE" }
}
```

AGP writes what it extracts into the bundle itself, under
`BUNDLE-METADATA/com.android.tools.build.debugsymbols/`, so Play reads it off
the upload. There is no separate file to send and nothing to click.

**It needs the NDK installed, and this machine does not have one.** Without it
AGP has no `objcopy`, the `extractReleaseNativeSymbolTables` task runs, produces
an empty directory, and the build prints BUILD SUCCESSFUL with the bundle
carrying no symbols at all. The only trace is a `--info`-level line:

```
Unable to strip library '.../libjingle_peerconnection_so.so' due to missing
strip tool for ABI 'arm64-v8a'. Packaging it as is.
```

Install it from Android Studio's SDK Manager (SDK Tools, "NDK (Side by side)"),
or with `sdkmanager "ndk;28.2.13676358"` once `cmdline-tools` is installed, which
it is not here either. 28.2.13676358 is the version AGP resolves to; the log
line above names whatever it wants on the day.

**And even then, expect less than the warning implies.** Every native library in
this bundle arrives pre-stripped from its own publisher:

| Library | `.symtab` | `.debug_*` |
|---|---|---|
| `libjingle_peerconnection_so.so` (12 MB, WebRTC) | no | no |
| `libandroidx.graphics.path.so` | no | no |
| `libdatastore_shared_counter.so` (10 KB) | yes | no |

So the library that is 99% of the native code, and the one most likely to crash
on a device nobody here owns, has nothing but its ~450 exported symbols to
offer. `SYMBOL_TABLE` will hand Play those, which resolves a frame to the
nearest exported function rather than to a hex address. `FULL` would ask for
DWARF that is not in the file, which is why it is not set. A genuine C++ stack
trace would need an unstripped build of `io.github.webrtc-sdk:android`, which is
an upstream question and not a build-config one.

The config is still worth having: it is correct, it costs nothing, and it means
the symbols appear the day an NDK is present rather than being remembered about
after the first tester's crash report.

### Optional: the same four values as GitHub secrets

Only needed if you later want CI to produce a signed bundle. The workflow does
not read them today and does not need to.

| Secret | Value |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | `base64 -i ~/keys/pqp-upload.jks` |
| `ANDROID_KEYSTORE_PASSWORD` | store password |
| `ANDROID_KEY_ALIAS` | `pqp-upload` |
| `ANDROID_KEY_PASSWORD` | key password |

A job would decode the first to a temp file and pass all four as `-P` flags.
Deliberately not written yet: a repo with a signing key in its secrets is a
bigger thing to protect than a repo without one, and nothing needs it while the
upload is a manual step.

---

## 3. Decide what happens to the Join button

**Voice has never carried audio between two devices.** Signalling, the roster,
the politeness rule and the ICE restart are all verified; a human hearing
another human is not (`ANDROID.md` §What voice is verified to do).

Shipping a Join button that produces silence is worse than shipping no Join
button, and a tester who hears nothing reports "the app is broken", not "voice
is beta". So before the first upload, one of:

- **A7 lands**, meaning the two-device runbook passes with real TURN credentials on the
  API, measured at the receiver. This is the good outcome and it also needs A8
  (default to the speaker) first, or an earpiece-routed call will be
  misdiagnosed as an ICE failure.
- **Voice hides behind a build flag** for the first beta, and the listing says
  text chat.

Do not upload with this undecided.

---

## 4. Create the app and get a build onto a closed track

In order, in the Play Console:

1. **Create app.** Name, default language **Portuguese (Brazil)**, app not game,
   free.
2. **App integrity → Play App Signing**: opt in (default for new apps).
3. **Testing → Closed testing → Create track.** An email list of testers. Get
   **at least 12** and get them to actually opt in through the link, because
   Google counts opted-in testers, not invited ones.
4. **Upload `app-release.aab`.** Fill the release notes in both languages.
5. Google will refuse to activate the release until the declarations in §5-§7
   are complete. Do them, then activate. **The 14 days start here.**

### 4b. Turn on the web funnel (`/android`)

`pqp.gg/android` is the download landing, and a dismissible corner card in
`/app` tells phone browsers it exists. Desktop users get three marks in the
existing **Baixa o app** sheet (this computer / iPhone / Android). No Google
Group.

**Google Play went live 2026-09-28 (`gg.pqp.app`, verified 200), and it is now
the primary action everywhere Android is offered**, not just here: the
landing hero's Android link, `/download`'s Android button, the footer,
`/vem`'s footer line, and the corner card all lead with Play. The two
variables involved:

| Variable | Value |
|---|---|
| `VITE_PLAY_STORE_URL` | Public Play listing URL. Empty uses the code default (`play-store.ts`, `https://play.google.com/store/apps/details?id=gg.pqp.app`). A single space hides the badge and reverts `/android` to the pre-Play, APK-only page (sideload steps included) — the same trick the APK variable below has always used. |
| `VITE_ANDROID_APK_URL` | Direct URL of the signed APK, offered as a small secondary "ou baixa o APK" link on `/android` only. Empty uses the GitHub default below. A single space hides that link. |

The official "Get it on Google Play" / "Disponível no Google Play" /
"Descárgalo en Google Play" badge is Google's own artwork
(`GooglePlayBadge` in `client/src/components/marketing/google-play-badge.tsx`),
one locale-correct PNG per catalogue language under
`client/public/images/google-play-badge-*.png`, downloaded byte-for-byte from
Google's badge CDN and never recolored or re-encoded, per their brand
guidelines. The link itself carries `&hl=<locale>` (`es` maps to `es-419`,
matching `intlLocale()` in `lib/locale.ts`).

**GitHub is the default, and CI attaches the file.** Do not upload `pqp.apk`
by hand. `.github/workflows/android.yml` builds the `sideload` variant
(prod API, R8, **debug-signed**) and, on `main` or `workflow_dispatch`,
publishes it to a rolling prerelease on the stable tag `android-beta`:

`https://github.com/rafaelcg/pqp/releases/download/android-beta/pqp.apk`

That is **not** `/releases/latest`. `latest` is the Electron version tag;
pointing the APK there would 404 or steal the desktop updater's feed.
`make_latest: false` and `prerelease: true` keep it that way.

Sideload is a separate Gradle build type on purpose. Putting the debug key
back on `assembleRelease` is how a Play upload gets signed with a key Play
will refuse. Testers uninstall the GitHub build when the store opens. The
listing cannot update over a different signature, and the `/android` copy
already says so.

The Clerk publishable key is baked from `secrets.VITE_CLERK_PUBLISHABLE_KEY`
(the same value Pages already has). Empty, the APK compiles and then
refuses to sign in (`AuthMode.Misconfigured`); the publish job fails rather
than shipping that. The debug keystore is cached on the runner
(`android-sideload-debug-keystore-v1`) so an update does not force every
tester to uninstall first. Do not commit a keystore.

An R2 (or any other) URL is an override, not a requirement:

```bash
gh variable set VITE_ANDROID_APK_URL --body 'https://github.com/rafaelcg/pqp/releases/download/android-beta/pqp.apk'
```

Then re-run Deploy Web. Empty is fine: the code default is that same GitHub
URL. The old `VITE_ANDROID_BETA_GROUP_URL` / `VITE_ANDROID_BETA_URL` pair is
gone; do not set them.

The first `/android` click after a merge may 404 for a few minutes, until
the Android workflow's publish job finishes. That is expected. This only
matters for the secondary APK link now; the primary button is the Play
badge and does not depend on that job.

**Done, 2026-09-28.** `androidPage.how.*`, `androidPage.honest`,
`androidPage.badge`, `androidPage.title` and `androidPage.body` all got
Play-aware siblings (`androidPage.honest.play`, `androidPage.badge.play`,
`androidPage.title.play`, `androidPage.body.play`) rather than being
rewritten in place, so the pre-Play copy still renders correctly on a
self-host that hides the Play badge with `VITE_PLAY_STORE_URL=" "`.

The in-app phone card queues with QG, dice/polls, and cargos
(`client/src/lib/corner-hints.ts`). One corner at a time. Playwright and
localhost do not count as seen.

---

## 5. Foreground service declaration

Since Android 14, an app declaring a foreground service type must justify it in
the Console or the release is rejected. This section used to say the manifest
declared exactly one type. **It declares two**, and has since screen sharing
landed:

```xml
<uses-permission android:name="android.permission.FOREGROUND_SERVICE_MICROPHONE" />
<uses-permission android:name="android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION" />
<service android:name=".voice.VoiceService"
         android:foregroundServiceType="microphone|mediaProjection" />
```

Confirmed in the built release artifact rather than in the source, because the
source is not what Play reads: `aapt2 dump xmltree` on `app-release.apk` reports
`foregroundServiceType=0xa0`, which is `MICROPHONE` (0x80) or'd with
`MEDIA_PROJECTION` (0x20).

**So the form below has to be filled in twice, once per type**, each with its
own justification and its own demo video. A declared type with no matching
declaration is a rejection, and this is the single easiest way to lose a day.

**Console → App content → Foreground service permissions**, for `microphone`:

- **What it does:** keeps a live voice call running while the person uses
  another app. The call is WebRTC audio between people who joined the same
  voice channel: peer-to-peer in a small room, forwarded by our own media
  server in a large one.
- **Why a foreground service is required:** Android stops a backgrounded
  process's threads, so without it every call drops the moment the person checks
  a message. There is no alternative API for continuous audio capture.
- **Why not a user-initiated data transfer or a scheduled job:** neither can
  hold the microphone.
- **User-visible:** yes. An ongoing `category=call` notification with a Hang up
  action, shown for the whole call, and the call is started by the person
  pressing Join.

You also need a **demo video** (unlisted YouTube link is fine) showing: open the
app, join a voice channel, the permission prompt, the notification appearing,
pressing Home, the notification still there with the call still running, Hang
up. Thirty seconds is plenty. Record it on a real device with
`adb shell screenrecord`.

### And again for `mediaProjection`

- **What it does:** lets somebody share their screen into a voice call they are
  already in, so the other people in the call can watch it live.
- **Why a foreground service is required:** `MediaProjection` on Android 14 and
  later refuses to start unless a foreground service of this type is already
  running, and the capture has to survive the person leaving the app, which is
  the entire point of sharing a screen.
- **Why not another type:** `mediaProjection` is the only type that permits
  `MediaProjection`. The service holds the microphone as well, which is why the
  declaration is `microphone|mediaProjection` on one service rather than two
  services.
- **User-visible:** yes, twice over. The system's own consent dialog appears
  before any capture starts, the system screen-cast indicator stays up for the
  duration, and the app's ongoing call notification is already there.
- **No audio is captured.** The screen share publishes video only
  (`audioStreamId` is sent as null); the microphone is separate and is the other
  declared type.

Its demo video: join a voice channel, press Share, the system consent dialog,
the cast indicator appearing, another device seeing the screen, then Stop.

---

## 6. Data safety

**Console → App content → Data safety.** The app's honest answers, from the
code rather than from a template:

| Question | Answer |
|---|---|
| Does the app collect or share user data? | Yes, collects. **Shares: no**. No data goes to a third party for their own use |
| Encrypted in transit | Yes (HTTPS / WSS; the cleartext exemption is `src/debug` only and is not in a release build) |
| Can users request deletion? | **Yes**, in-app and through a web route. The in-app flow exists and was exercised on a device; see §0 for the one remaining dead end in its refusal branch |

Data types to declare:

- **Personal info → Name**: collected, required, for app functionality and
  account management. The display name.
- **Personal info → Email address**: collected via Clerk for sign-in, required,
  account management.
- **Messages → Other in-app messages**: collected, required, app functionality.
  Text messages are stored on the server so a channel has history.
- **Audio → Voice or sound recordings**: **collected: no.** This is the one
  worth getting right, and the reason given matters as much as the answer.
  Voice is WebRTC. In a small room it is peer-to-peer and TURN only relays
  packets it cannot read. In a large room (a listed community, or a server of
  ten or more) it is forwarded by our own LiveKit media server, which decrypts
  in order to forward and writes nothing to disk. Either way the microphone
  stream is never stored. Declare the microphone permission, say audio is
  transmitted in real time and not collected, and do not tick "collected" out
  of caution: an inaccurate data-safety form is itself a policy violation, in
  either direction.
- **Photos** and **Files**: not yet. Attachments (B5) are not built on Android.
  **Revisit this form when they are.**
- **App activity / App info and performance**: no analytics SDK ships in the
  Android app. Umami is web-only.

Also required on the same screen: a **privacy policy URL**. Use the one the web
and iOS listings already use.

---

## 7. Store listing, in two languages

**Português (Brasil) is the default language, not the translation.** It is the
audience.

Assets, all mandatory:

| Asset | Spec |
|---|---|
| App icon | 512 x 512 PNG, 32-bit, no alpha. Export the adaptive icon's foreground on the brand's near-black |
| Feature graphic | 1024 x 500 PNG or JPEG, no alpha |
| Phone screenshots | 2 to 8, 16:9 or 9:16, min 320px on the short side |

Screenshots to take, in both languages, on a Pixel emulator with the status bar
clean (`adb shell cmd statusbar` or demo mode):

1. The server list
2. A channel with a real conversation in it
3. A voice channel with the call bar and two people in it (**only if §3 landed
   on "voice ships"**)
4. The channel list showing categories

Copy: short description (80 chars) and full description (4000), written for pt-BR
first and then English. Do not machine-translate the Portuguese from the
English; the product's voice is Brazilian.

Also on **App content**: target audience and content rating questionnaire. The
app has an 18+ age gate enforced server-side, which the rating questionnaire
should reflect (user-generated content, unmoderated real-time communication).
`docs/CONTENT_SAFETY.md` has the honest description of what is and is not
scanned; answer from it rather than from optimism.

---

## 8. After the first release is live

- Watch **Android vitals** for ANRs and crashes. A crash rate above Google's bad
  behaviour threshold blocks the promotion to production regardless of the 14
  days.
- Bump `versionCode` for every upload, forever.
- Re-open §5 when `mediaProjection` lands and §6 when attachments land.
- The target API requirement moves every year. Check the current one in the
  Console before each release rather than trusting `targetSdk = 37` to stay
  acceptable.

---

## 8b. Getting a tagged build to production (the one-line rule)

**Promote, never re-run.** A pushed `android-vX.Y.Z` tag builds, signs and uploads that `versionCode` to the **internal** track. To ship it to everyone, open Play Console → Testing → Internal testing → that release → **Promote release → Production**, paste the "What's new" text, and start the rollout.

Do **not** run the workflow with `track=production` for a version the tag already uploaded: it rebuilds the same `versionCode` and Play refuses it with `Version code N has already been used` (what happened with 0.4.2 on 2026-09-28, run 36423076492). A `workflow_dispatch` run to production is only for a `versionCode` that has never been uploaded to any track.

## 9. What's new text, per release

There is no `fastlane/metadata` directory in this repo, and
`.github/workflows/android-release.yml` does not read one: its "Prepare
release notes" step writes `whatsnew-en-US` / `whatsnew-pt-BR` straight from
the `release_notes` input of a `workflow_dispatch` run (falling back to a
generic "Melhorias e correções. / Improvements and fixes." line when that
input is blank, which is what an ordinary `android-v*` tag push does — a tag
push carries no input at all). So the text below is **not consumed
automatically**. Paste it by hand into either:

- the `release_notes` field of a manual `workflow_dispatch` run of "Android
  release" (same text for both locales, that step trims to 500 chars and
  writes it into both files), or
- Play Console → Release → the release's "What's new" fields, once a build
  from the internal track is being promoted to production, since Play asks
  for one string per locale there regardless of what the upload carried.

### 0.4.43 (`versionCode` 50)

Since 0.4.42 (`versionCode` 49): #1860. "Missed call" is translated where it is
shown. The rest of #1860 (person colours, contrast, very large text) only shows
in the new pqp look, which stays hidden until the `pqp_look` flag is on, so it is
left out of the text below.

**pt-BR**:

```
"Chamada perdida" agora aparece no teu idioma, e a gente deu uma arrumada por
baixo do capô.
```

**en-US**:

```
"Missed call" now shows in your language, plus some tidying under the hood.
```

### 0.4.42 (`versionCode` 49)

Since 0.4.41 (`versionCode` 48): sharing your screen works again in the voice
channels of larger servers, where the app refused it (#1855). The build also
carries the new pqp look (#1849, #1854), which stays hidden until the `pqp_look`
flag is on, so it is left out of the text below.

**pt-BR**:

```
Compartilhar a tela voltou a funcionar nos canais de voz dos servidores
maiores. Antes o app recusava, mesmo pra quem tinha permissão.
```

**en-US**:

```
Sharing your screen works again in the voice channels of larger servers. The
app used to refuse it, even for people who were allowed to share.
```

### 0.4.41 (`versionCode` 48)

Since 0.4.40 (`versionCode` 47): in Jam you can drag anywhere on a song to jump
to that point, in the studio, in the review and in the open song. You can also
silence any track, or listen to just one, while you record or review, which
only changes what you hear.

**pt-BR**:

```
No Jam, dá pra arrastar em qualquer ponto da música pra pular direto pra ali,
no estúdio, na revisão e na música aberta. Tu também pode silenciar qualquer
faixa ou ouvir só uma enquanto grava ou revisa. Isso só muda o que tu ouve.
```

**en-US**:

```
In Jam you can drag anywhere on a song to jump straight to that point, in the
studio, in the review and in the open song. You can also silence any track, or
listen to just one, while you record or review. That only changes what you hear.
```

### 0.4.40 (`versionCode` 47)

Since 0.4.39 (`versionCode` 46): in Jam you hear when someone sends a part to a
song you started, and you can listen, accept or refuse it right there. You also
get a notice when your part gets in, tapping a notice opens the song, you can
share a song with a ready-made message, and you can search songs on the Jam
wall.

**pt-BR**:

```
No Jam, agora tu fica sabendo quando alguém manda uma parte pra uma música que
tu começou. Dá pra ouvir, aceitar ou recusar ali mesmo. Tu também é avisado
quando a tua parte entra, e tocar no aviso abre a música. Dá pra compartilhar
uma música com uma mensagem pronta e buscar músicas no mural do Jam.
```

**en-US**:

```
In Jam you now hear when someone sends a part to a song you started. You can
listen, accept or refuse it right there. You also get a notice when your part
gets in, and tapping a notice opens the song. You can share a song with a
ready-made message, and search songs on the Jam wall.
```

### 0.4.37 (`versionCode` 44)

Since 0.4.36 (`versionCode` 43): a call uses a connected wired, USB or
Bluetooth headset instead of forcing the loudspeaker, and the call bar's audio
button shows where the sound really is (#1703).

**pt-BR**:

```
Se tu conectar um fone (com fio, USB ou Bluetooth), a chamada passa a usar ele
em vez de forçar o viva-voz. O botão de áudio da barra da chamada mostra por
onde o som está saindo de verdade.
```

**en-US**:

```
When a wired, USB or Bluetooth headset is connected, calls now use it instead
of forcing the loudspeaker. The audio button in the call bar shows where the
sound is really going.
```

### 0.4.39 (`versionCode` 46)

Since 0.4.38 (`versionCode` 45): in Jam you can edit a song's name, artist and
cover, and adjust your own take (cut the ends, line it up in time, change its
volume).

**pt-BR**:

```
No Jam, agora dá pra editar o nome, o artista e a capa de uma música, e ajustar
a sua gravação: cortar as pontas, alinhar no tempo e mudar o volume.
```

**en-US**:

```
In Jam you can now edit a song's name, artist and cover, and adjust your own
take: cut the ends, line it up in time, and change its volume.
```

### 0.4.38 (`versionCode` 45)

Since 0.4.37 (`versionCode` 44): the Portuguese copy says "tu" everywhere (a
handful of strings still said "você", #1721), and names and song titles in Jam
no longer scramble the app's own sentences when they mix scripts such as Arabic
or Hebrew with Latin text (#1716).

**pt-BR**:

```
O texto em português fala de "tu" em todo canto, sem sobrar "você". No Jam, nomes
e títulos de música em outro alfabeto (árabe, hebraico) não bagunçam mais as
frases do app.
```

**en-US**:

```
Portuguese copy now consistently addresses you as "tu". In Jam, names and song
titles in other scripts (Arabic, Hebrew) no longer scramble the app's own
sentences.
```

### 0.4.2 (`versionCode` 9)

Watch party no celular: tela do filme com a câmera de quem apresenta, dá pra apresentar direto do celular, e a lista de canais mostra só a watch party ao vivo ou o botão pra criar uma.

Since 0.4.1: watch-party stage and camera PiP (#832), hosting from the phone (#834, #836), the channel list follows the web (#840), setup without joining the call (#844).

### 0.4.0 (`versionCode` 7)

Since 0.3.1 (`versionCode` 6): Telecom `ConnectionService` integration (#678,
calls ring and answer like a native phone call), a blocked-users list and
nicer `@mention` rendering (#676), and a fix for long watch-party streams
stalling after about an hour once their viewer token expired (#527).

**pt-BR** (used first; this is the audience):

```
Chamadas de voz agora tocam e se comportam como ligação de verdade, com tela
de chamada e botões de atender/recusar. Nova lista de usuários bloqueados nas
configurações. Menções (@nome) ficam mais bonitas no chat. Corrigido: watch
parties longas paravam de tocar depois de um tempo.
```

**en-US**:

```
Voice calls now ring and behave like a real phone call, with a call screen
and answer/decline buttons. New blocked users list in settings. Mentions
(@name) look better in chat. Fixed: long watch party streams could stop
playing after a while.
```

### 0.4.1 (`versionCode` 8)

Since 0.4.0 (`versionCode` 7): a rebuilt first-run flow, a full-screen wizard
instead of a dialog, with the age gate, handle and room steps, an invite
link with a share sheet, and an arrival banner (#806); plus small parity
fixes against recent web changes, carrying the SFU region field through
voice sessions like the other clients already do (#804).

**pt-BR** (used first; this is the audience):

```
Primeiro acesso reformulado: um assistente em tela cheia para escolher seu
nome, criar ou entrar numa sala e compartilhar o convite. Pequenos ajustes
de paridade com o app web.
```

**en-US**:

```
Reworked first run: a full-screen wizard to pick your name, create or join
a room, and share the invite. Small parity fixes with the web app.
```

---

## Why `compileSdk` is still 37

`ANDROID_PLAN.md` A5 asked for 36, on the reasoning that 37 was newer than AGP
9.3.2 knew about and only worked because this laptop had the platform installed.
Half of that turned out to be wrong and the fix for the other half is not a
version number.

- **36 does not build.** Sixteen dependencies floor at 37 and fail the build
  outright: every `androidx.compose.*` in the 2026.08.00 BOM,
  `androidx.core:core:1.19.0`, `androidx.lifecycle:*:2.11.0` and
  `com.squareup.okhttp3:okhttp-android:5.5.0`. Lowering `compileSdk` means
  downgrading all sixteen, which is a much larger change than the one being
  avoided.
- **AGP 9.3.2 knows API 37 perfectly well.** `android.suppressUnsupportedCompileSdk=37`
  was removed and the build emits no warning at all, so the flag was suppressing
  nothing and would have hidden the next real warning.
- **The actual worry is fixed properly.** `.github/workflows/android.yml`
  installs the platform explicitly and prints what it installed, so "it builds"
  is now a property of the repo rather than of one laptop. That was the point of
  the request, and a version number was never going to deliver it.
