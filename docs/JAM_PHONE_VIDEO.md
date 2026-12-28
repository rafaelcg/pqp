# Jam: video from the phone

Behind the global runtime flag `jam_phone_video` (default off, `docs/FEATURE_FLAGS.md`), served
as `phoneVideo` on `GET /api/jam/config`. iOS is built; Android reads the same field. Off is exactly
today: the studio is audio only and never touches the camera or its permission.

The web studio's "Só áudio / Áudio e vídeo" control (PR #1807) is the model. The phone says the
same words and behaves the same way: audio only by default, the camera asked only when video is
picked, never a reason not to record.

## What the person sees (iOS)

1. **Before a take**, under the heading and above the instruments (on screen without scrolling on
   an iPhone SE, at every text size): "Como tu quer gravar?" with "Só áudio" (selected) and
   "Áudio e vídeo". Video asks for the camera now, so the person can frame themselves: a small
   self-view with a flip button (front by default; flipping is only possible before a take).
2. **Permission refused, or no camera that opens**: back to "Só áudio" with a line ("A câmera tá
   bloqueada. Libera nas Configurações..." with an Open Settings button, or "Não deu pra abrir a
   câmera. Grava só o áudio."). Recording is never blocked.
3. **While recording**: the self-view stays in the top corner (72 pt wide), away from the lanes and
   the record button.
4. **Review**: the take's picture plays in sync with the band, as the song's stage will crop it
   (16:9, filling), obeys scrub, play and pause, and "Move earlier / later" (it is placed by the
   same `offsetMs` as the sound). Muting the take's lane dims the picture. "Mandar só o áudio"
   leaves the picture out of this part (and "Mandar com o vídeo" puts it back).
5. **Send**: the sound goes up first, then the picture (progress counts both), then one claim with
   `videoUploadId`. On a public jam the part carries `publicConsent` ("yes", or "audio_only" when
   the person switched "Mostrar meu vídeo" off), like the web.

## What is recorded

| | |
|---|---|
| Camera | front by default; flip before a take |
| Picture | 720x1280 upright portrait (1280x720 delivered, rotated at the connection), 30 fps |
| Codec | H.264 High, average 1.8 Mbit/s (the worker's own ceiling), keyframe every 2 s, no B-frames |
| File | MP4, `moov` first (`shouldOptimizeForNetworkUse`), **no audio track** |
| Size | about 13.5 MB a minute, 27 MB for a two minute part; the 100 MiB ceiling is about 7.8 minutes |
| Mirroring | the self-view is mirrored, the file is not (what everyone else sees, like the web) |
| Orientation | FIXED upright portrait for the take. The picture does not turn with the phone, so a phone held sideways records a sideways picture; the setup says to hold it upright |

An H.264 MP4 with `moov` first is the worker's plan "none" (`planFor` in
`server/src/speech/video-transcode.ts`): nothing is transcoded or copied. The web's file also holds
an audio track, but only as a ruler for its alignment measurement (its `<video>` is muted); this
build aligns by the capture clock, so it sends none.

A part whose video is over `JAM_VIDEO_MAX_BYTES` is sent with sound only, and the review says so.

## The sync design

1. The audio take's first captured sample carries a HOST time (the input tap's
   `AVAudioTime.hostTime`, `JamCaptureSink.Capture.startHostSeconds`). Camera frames carry a host
   time too (the capture session's clock on iOS is `CMClockGetHostTimeClock`). Same clock: nothing
   is measured and no wall clock is read.
2. The video file's time zero is that instant: `JamVideoWriter` starts its session AT the audio's
   first sample (`startSession(atSourceTime:)`), so the audio file's sample 0 and the video's first
   frame are the same moment, the web's contract ("one `offsetMs` places both").
3. The frame that was on the sensor at that instant is the first (`JamVideoClock.firstFrame`): the
   last frame at or before zero (within 100 ms) is kept and stamped at zero, else the first after.
   The first-frame error is at most one frame (33 ms) and is reported (`firstFrameErrorSeconds`).
4. The audio's first buffer arrives after the engine starts, so the last four frames wait in a ring
   until `onCaptureStart` says where zero is; frames before zero are dropped.
5. The camera session runs from the moment video is chosen, before the count-in, has no audio
   input and is told not to use the app's audio session
   (`automaticallyConfiguresApplicationAudioSession = false`, `usesApplicationAudioSession = false`):
   no category, mode, route or latency changes when it starts. The take's own `offsetMs`, which
   already subtracts the measured round trip, places the picture too.

What this does NOT correct: the audio input's own latency against the camera's (a few ms on the
phone's own microphone and wired headphones, more over Bluetooth). That is what the clap test
measures (below).

## The device test (five minutes)

On an iPhone with the flag on for your account's build. Use a song with a click or any steady
beat, so the band plays under you.

1. Open a jam song, "Add my part", pick "Áudio e vídeo". Allow the camera. See yourself, flip the
   camera and flip back.
2. **Wired headphones** (or the phone's own earpiece-less wired set): record 10 seconds. At
   about second 5, CLAP once, close to the lens, hands in frame.
3. In the review, watch the video and listen: do the hands meet at the same instant as the clap
   sound? Pause on the frame where the hands touch, then scrub frame by frame (the bar) and note the
   frame where the clap's waveform spike is.
4. Repeat with **AirPods** (record 10 seconds, clap), and on the **speaker** (no headphones, a
   quiet song).
5. "Move later" by 40 ms and watch both move together.
6. Send once with video and once with "Mandar só o áudio". Open the song: the first shows the
   picture in the stage, the second does not.
7. Turn the camera permission off in Settings and pick "Áudio e vídeo": you should land on "Só
   áudio" with the Settings line, and still be able to record.

If it is off, send: how many frames the hands are from the clap (picture early or late), the
route (wired, AirPods, speaker), the phone model, and whether "Delay corrected by N ms" in the
review read a measured or an estimated delay.

## Where it lives

`ios/pqp/Sources/Jam/`: `JamVideoRules.swift` (pure: sync choice, gate, send plan, consent),
`JamVideoWriter.swift` (frames in, MP4 out, time zero at the audio's), `JamVideoCapture.swift`
(the session, the self-view, the fake camera), and the studio's model and view. The server half is
one flag and one field (`server/src/lib/jam-config.ts`, `packages/shared/src/jam.ts`), pinned by
`server/src/api/jam-phone-video-flag.test.ts`. Tests: `ios/pqp/Tests/JamVideoTests.swift`.

**The fake camera.** The simulator has none. A DEBUG build launched with `-pqp.fakeJamCamera`
draws frames stamped with the host clock and sends them through the same writer, upload and
review, which proves the plumbing (not a lens, not the real clock offset).
