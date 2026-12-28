import CoreMedia
import Foundation

// THE PHONE'S VIDEO, PURE: what is recorded, where its first frame sits against
// the audio take, how the review places it, what is sent and what happens when
// the camera or the upload does not work. A test for each, no camera and no view.
//
// THE CONTRACT IT KEEPS (the web's, `client/src/lib/jam/video-take.ts`): a part
// recorded with a camera is one audio file and one video file that share a TIME
// ZERO, the audio file's sample 0 is the video's first frame, and one `offsetMs`
// (with the same trims) places both on the song. So the video here is cut to
// start at the host time of the take's first captured sample, and nothing else
// about the part's timing changes: "Move earlier / later" in the review moves
// the audio and the picture by the same number because it moves the one
// `offsetMs` (`JamVideoReview`).
//
// WHAT IS A FILE THE SERVER ACCEPTS. `video/mp4`, at most 100 MiB
// (`JAM_VIDEO_MAX_BYTES`). H.264 in a regular MP4 with the `moov` box first is
// the worker's plan "none": nothing is transcoded or copied
// (`planFor` in `server/src/speech/video-transcode.ts`), and AVAssetWriter with
// `shouldOptimizeForNetworkUse` writes exactly that. The file has no audio
// track: the web's own audio track is only a ruler for its alignment measurement
// (the `<video>` is always muted), and this build aligns by the capture clock
// instead, so there is nothing for a ruler to do.

enum JamVideoSpec {
    /// The picture, as the front camera delivers it rotated upright (portrait).
    static let width = 720
    static let height = 1280
    static let framesPerSecond = 30
    /// Average bits per second. The worker's own transcode ceiling is 1800k
    /// (`MAX_RATE`), and staying under it keeps a phone's file the same size as
    /// what the worker would make: 13.5 MB a minute, 27 MB for a two minute part.
    static let bitsPerSecond = 1_800_000
    /// A keyframe every two seconds: a scrub seeks to the one before it.
    static let keyFrameInterval = 60
    static let contentType = "video/mp4"
    /// `JAM_VIDEO_MAX_BYTES`.
    static let maxBytes = 100 * 1024 * 1024

    /// Megabytes a minute at the average rate (audio is separate, and FLAC).
    static var megabytesPerMinute: Double { Double(bitsPerSecond) / 8 * 60 / 1_000_000 }

    /// How long a take can run, at the average rate, before its video reaches the
    /// ceiling (about 7.8 minutes). The encoder does not enforce a peak, so the
    /// finished file is what is checked (`JamVideoSendPlan.problem`).
    static var secondsUntilCeiling: Double { Double(maxBytes) * 8 / Double(bitsPerSecond) }
}

// MARK: - Where the first frame goes

enum JamVideoClock {
    /// How far BEFORE the audio's first sample a frame may be and still stand in
    /// for the picture at that instant (a frame is 33 ms; this is three).
    static let maxLeadSeconds = 0.1

    struct Choice: Equatable, Sendable {
        /// Index into the frames given, in order, of the first one the file keeps.
        var index: Int
        /// The frame is older than the audio's first sample and is stamped AT it
        /// (the picture that was on screen when the sound began).
        var retimeToZero: Bool
        /// Seconds the kept first frame was away from the audio's first sample
        /// (negative: it was captured before). The sync error at the first frame.
        var errorSeconds: Double
    }

    /// Which frame is the file's first, given the host time (seconds) of the
    /// audio's first captured sample and the presentation times (seconds, the
    /// same clock, ascending) of the frames the camera has delivered.
    ///
    /// The last frame at or before `zero`, when it is within `maxLeadSeconds`,
    /// is the picture AT the sound's first sample: it is kept and stamped `zero`.
    /// With none, the first frame after `zero`. Nil when there is no frame at or
    /// after the window at all.
    static func firstFrame(ptsSeconds: [Double], zeroSeconds: Double) -> Choice? {
        var before: Int?
        var after: Int?
        for (i, pts) in ptsSeconds.enumerated() {
            if pts <= zeroSeconds {
                before = i
            } else if after == nil {
                after = i
            }
        }
        if let before, zeroSeconds - ptsSeconds[before] <= maxLeadSeconds {
            return Choice(index: before, retimeToZero: true, errorSeconds: ptsSeconds[before] - zeroSeconds)
        }
        if let after {
            return Choice(index: after, retimeToZero: false, errorSeconds: ptsSeconds[after] - zeroSeconds)
        }
        return nil
    }

    /// One frame at 30 fps, in milliseconds: the sync the take aims for.
    static var frameMs: Double { 1000 / Double(JamVideoSpec.framesPerSecond) }

    /// Whether the first frame is within a frame of the sound.
    static func isWithinAFrame(errorSeconds: Double) -> Bool { abs(errorSeconds) * 1000 <= frameMs }
}

// MARK: - The review

enum JamVideoReview {
    /// The take's picture as the review's video player is given it: the SAME
    /// numbers as the audio stem, edits included, so a nudge moves both.
    static func placement(timing: JamTakeTiming, edits: JamTakeEdits) -> JamTakeTiming {
        edits.placed(timing)
    }

    /// The take's video lane is heard (not muted away, not out-soloed): a lane
    /// the person silenced is drawn quiet.
    static func isShown(listen: JamListenMix, takeId: String) -> Bool {
        listen.isAudible(takeId)
    }
}

// MARK: - The choice, the permission and the flag

enum JamVideoMode: Equatable, Sendable {
    case audio
    case video
}

enum JamCameraPermission: Equatable, Sendable {
    case undetermined, denied, granted, unavailable
}

enum JamVideoGate {
    /// The choice is on the studio at all: the flag (`jam_phone_video`, served as
    /// `phoneVideo`), a server where a part can be recorded, and storage to put
    /// it in. Missing is off.
    static func isOffered(config: JamConfig) -> Bool {
        config.phoneVideo && config.enabled && config.uploads
    }

    enum Outcome: Equatable, Sendable {
        /// Record with the camera.
        case video
        /// Record sound only, and say nothing: it is what was chosen.
        case audio
        /// Video was chosen and cannot be: sound only, and a line says why.
        case audioInstead(Why)
    }

    enum Why: Equatable, Sendable {
        /// Camera permission was refused: the line says how to turn it on.
        case denied
        /// No camera could be opened (none on this device, or another app has it).
        case unavailable
    }

    /// What recording does with what the person chose. Never blocks recording.
    static func outcome(wanted: JamVideoMode, offered: Bool, permission: JamCameraPermission) -> Outcome {
        guard wanted == .video, offered else { return .audio }
        switch permission {
        case .granted: return .video
        case .denied: return .audioInstead(.denied)
        case .undetermined, .unavailable: return .audioInstead(.unavailable)
        }
    }
}

// MARK: - What is sent

enum JamVideoSendPlan {
    enum Plan: Equatable, Sendable {
        case audioOnly
        case withVideo
    }

    /// Whether a part goes up with its video: there is one, the person did not
    /// choose "only the audio", it fits the ceiling, and the first try has not
    /// already failed.
    static func plan(hasVideo: Bool, skipped: Bool, videoBytes: Int, videoFailed: Bool) -> Plan {
        guard hasVideo, !skipped, !videoFailed, videoBytes > 0, videoBytes <= JamVideoSpec.maxBytes else { return .audioOnly }
        return .withVideo
    }

    /// Why a recorded video is not going, for the line the review shows.
    static func problem(videoBytes: Int) -> Problem? {
        videoBytes > JamVideoSpec.maxBytes ? .tooLarge : nil
    }

    enum Problem: Equatable, Sendable { case tooLarge }

    /// A failure of the VIDEO's ticket or PUT is not a failure of the part: the
    /// sound goes alone and the person is told. The same for a claim the server
    /// refused only because of the video's own object (not verified, too large).
    /// A lost connection, a rate limit or a deleted song are everybody's.
    static func fallsBackToAudio(_ error: JamErrorKind) -> Bool {
        switch error {
        case .network, .rateLimited, .gone, .off, .closed, .instrumentNotWanted, .songFull, .authorTrackLimit:
            false
        case .tooLarge, .storageOff, .other:
            true
        }
    }
}

// MARK: - A public song's consent

enum JamPublicConsent {
    /// Where a channel's song stands as a public jam (`GET /api/jam-songs/:id/public`).
    enum State: Equatable, Sendable {
        /// Not asked yet, or the lookup failed: a part must wait, never go
        /// without its answer (the web's `publicUnknown`).
        case unknown
        case notPublic
        case isPublic
    }

    static func state(status: String?, lookupFailed: Bool) -> State {
        if lookupFailed { return .unknown }
        // The web's `["live", "review", "hidden"]`.
        return ["live", "review", "hidden"].contains(status ?? "") ? .isPublic : .notPublic
    }

    /// The `publicConsent` of the add-track request: "yes" (sound and picture),
    /// "audio_only" (the person switched their video off for the public), or
    /// nothing on a song that is not public (the field is ignored there).
    static func answer(state: State, hasVideo: Bool, shareVideo: Bool) -> String? {
        guard state == .isPublic else { return nil }
        return hasVideo && !shareVideo ? "audio_only" : "yes"
    }

    /// Posting waits for the lookup when the jam's public side is on and the
    /// answer is unknown.
    static func mustWait(publicEnabled: Bool, state: State) -> Bool {
        publicEnabled && state == .unknown
    }
}
