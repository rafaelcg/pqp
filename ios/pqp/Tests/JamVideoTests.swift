import AVFoundation
import CoreMedia
import XCTest
@testable import pqp

/// THE PHONE'S VIDEO: the sync arithmetic, the fallbacks, the flag, the contract
/// the server reads, and the REAL writer fed synthetic camera frames (the
/// simulator has no camera, but H.264 and AVAssetWriter are real here).
final class JamVideoRulesTests: XCTestCase {
    // MARK: Where the first frame goes

    func testTheLastFrameAtOrBeforeTheAudiosFirstSampleIsTheFirstAndIsStampedAtIt() {
        // 30 fps, the audio's first sample at 10.020 s.
        let frames = [9.967, 10.000, 10.033, 10.067]
        let choice = JamVideoClock.firstFrame(ptsSeconds: frames, zeroSeconds: 10.020)
        XCTAssertEqual(choice?.index, 1)
        XCTAssertEqual(choice?.retimeToZero, true)
        XCTAssertEqual(choice!.errorSeconds, -0.020, accuracy: 1e-9)
        XCTAssertTrue(JamVideoClock.isWithinAFrame(errorSeconds: choice!.errorSeconds))
    }

    func testAFrameExactlyAtZeroIsKeptWithNoError() {
        let choice = JamVideoClock.firstFrame(ptsSeconds: [9.9, 10.0, 10.033], zeroSeconds: 10.0)
        XCTAssertEqual(choice?.index, 1)
        XCTAssertEqual(choice!.errorSeconds, 0, accuracy: 1e-9)
    }

    func testWithNoFrameBeforeTheFirstOneAfterIsKeptAndItsErrorIsSaid() {
        let choice = JamVideoClock.firstFrame(ptsSeconds: [10.030, 10.063], zeroSeconds: 10.0)
        XCTAssertEqual(choice?.index, 0)
        XCTAssertEqual(choice?.retimeToZero, false)
        XCTAssertEqual(choice!.errorSeconds, 0.030, accuracy: 1e-9)
        XCTAssertTrue(JamVideoClock.isWithinAFrame(errorSeconds: choice!.errorSeconds))
    }

    func testAStaleFrameIsNotTheSoundsPictureAndTheNextOneIsUsed() {
        // The only frame before zero is 0.25 s old: older than the window.
        let choice = JamVideoClock.firstFrame(ptsSeconds: [9.75, 10.04], zeroSeconds: 10.0)
        XCTAssertEqual(choice?.index, 1)
        XCTAssertEqual(choice?.retimeToZero, false)
    }

    func testNoUsableFrameYetIsNil() {
        XCTAssertNil(JamVideoClock.firstFrame(ptsSeconds: [9.5, 9.6], zeroSeconds: 10.0), "all too old, none after")
        XCTAssertNil(JamVideoClock.firstFrame(ptsSeconds: [], zeroSeconds: 10.0))
    }

    func testAFrameIs33Milliseconds() {
        XCTAssertEqual(JamVideoClock.frameMs, 33.333, accuracy: 0.01)
        XCTAssertFalse(JamVideoClock.isWithinAFrame(errorSeconds: 0.05))
    }

    func testTheHostClockTheCameraIsStampedOnIsTheOneTheAudioIsStampedOn() {
        // CMClockGetHostTimeClock is the camera's clock; JamHostClock is the
        // audio take's. They must be the same clock to the millisecond.
        let camera = CMTimeGetSeconds(CMClockGetTime(CMClockGetHostTimeClock()))
        let audio = JamHostClock.nowSeconds
        XCTAssertEqual(camera, audio, accuracy: 0.05)
    }

    // MARK: The numbers

    func testTheFileStaysWellUnderTheServersCeiling() {
        XCTAssertEqual(JamVideoSpec.width, 720)
        XCTAssertEqual(JamVideoSpec.height, 1280)
        XCTAssertEqual(JamVideoSpec.framesPerSecond, 30)
        XCTAssertEqual(JamVideoSpec.bitsPerSecond, 1_800_000)
        XCTAssertEqual(JamVideoSpec.megabytesPerMinute, 13.5, accuracy: 0.01)
        XCTAssertLessThan(JamVideoSpec.megabytesPerMinute * 2, 30, "a two minute take is about 27 MB")
        XCTAssertLessThan(JamVideoSpec.megabytesPerMinute * 2 * 1_000_000, Double(JamVideoSpec.maxBytes) / 3)
        XCTAssertEqual(JamVideoSpec.maxBytes, 100 * 1024 * 1024)
        XCTAssertEqual(JamVideoSpec.contentType, "video/mp4")
        XCTAssertGreaterThan(JamVideoSpec.secondsUntilCeiling, 450)
    }

    // MARK: The review places the picture by the sound's numbers

    func testANudgeMovesThePictureExactlyAsMuchAsTheSound() {
        let timing = JamTakeTiming(offsetMs: 1200, trimStartMs: 700, trimEndMs: 0, durationMs: 9000)
        var edits = JamTakeEdits()
        let before = JamVideoReview.placement(timing: timing, edits: edits)
        XCTAssertEqual(before.offsetMs, edits.placed(timing).offsetMs)
        edits = edits.nudged(by: 40)
        let later = JamVideoReview.placement(timing: timing, edits: edits)
        XCTAssertEqual(later.offsetMs, before.offsetMs + 40, "later by 40 ms")
        XCTAssertEqual(later.offsetMs, edits.placed(timing).offsetMs, "the picture and the sound read one number")
        edits = edits.nudged(by: -90)
        let earlier = JamVideoReview.placement(timing: timing, edits: edits)
        XCTAssertEqual(earlier.offsetMs, before.offsetMs - 50)
        XCTAssertEqual(earlier.trimStartMs, timing.trimStartMs, "a nudge never changes a trim")
    }

    func testTheTakesPictureIsDimmedExactlyWhenItsLaneIsSilenced() {
        var listen = JamListenMix()
        XCTAssertTrue(JamVideoReview.isShown(listen: listen, takeId: "take"))
        listen.toggleMute("take")
        XCTAssertFalse(JamVideoReview.isShown(listen: listen, takeId: "take"))
        listen.toggleMute("take")
        listen.toggleSolo("band-1")
        XCTAssertFalse(JamVideoReview.isShown(listen: listen, takeId: "take"), "out-soloed")
    }

    // MARK: The flag, the choice and the permission

    func testTheChoiceIsOfferedOnlyWithTheFlagAServerThatRecordsAndStorage() throws {
        func config(_ json: String) throws -> JamConfig { try JSONDecoder().decode(JamConfig.self, from: Data(json.utf8)) }
        XCTAssertFalse(JamVideoGate.isOffered(config: try config(#"{"enabled":true,"uploads":true}"#)), "missing is off")
        XCTAssertFalse(JamVideoGate.isOffered(config: try config(#"{"enabled":true,"uploads":true,"phoneVideo":false}"#)))
        XCTAssertTrue(JamVideoGate.isOffered(config: try config(#"{"enabled":true,"uploads":true,"phoneVideo":true}"#)))
        XCTAssertFalse(JamVideoGate.isOffered(config: try config(#"{"enabled":false,"uploads":true,"phoneVideo":true}"#)), "jam paused here")
        XCTAssertFalse(JamVideoGate.isOffered(config: try config(#"{"enabled":true,"uploads":false,"phoneVideo":true}"#)), "no storage")
        XCTAssertFalse(JamVideoGate.isOffered(config: JamConfig.off))
        XCTAssertEqual(try config(#"{"enabled":true,"uploads":true,"phoneVideo":"yes"}"#).phoneVideo, false, "a malformed field is off")
    }

    func testRecordingNeverWaitsOnVideoAndAFailedCameraFallsBackToSound() {
        typealias G = JamVideoGate
        XCTAssertEqual(G.outcome(wanted: .audio, offered: true, permission: .granted), .audio, "audio is the default and never touches the camera")
        XCTAssertEqual(G.outcome(wanted: .video, offered: false, permission: .granted), .audio, "flag off")
        XCTAssertEqual(G.outcome(wanted: .video, offered: true, permission: .granted), .video)
        XCTAssertEqual(G.outcome(wanted: .video, offered: true, permission: .denied), .audioInstead(.denied))
        XCTAssertEqual(G.outcome(wanted: .video, offered: true, permission: .unavailable), .audioInstead(.unavailable))
        XCTAssertEqual(G.outcome(wanted: .video, offered: true, permission: .undetermined), .audioInstead(.unavailable))
    }

    // MARK: What is sent, and the fallbacks

    func testAPartGoesWithItsPictureUnlessSomethingSaysOtherwise() {
        typealias P = JamVideoSendPlan
        XCTAssertEqual(P.plan(hasVideo: true, skipped: false, videoBytes: 20_000_000, videoFailed: false), .withVideo)
        XCTAssertEqual(P.plan(hasVideo: false, skipped: false, videoBytes: 0, videoFailed: false), .audioOnly)
        XCTAssertEqual(P.plan(hasVideo: true, skipped: true, videoBytes: 20_000_000, videoFailed: false), .audioOnly, "Mandar so o audio")
        XCTAssertEqual(P.plan(hasVideo: true, skipped: false, videoBytes: 20_000_000, videoFailed: true), .audioOnly, "the picture failed")
        XCTAssertEqual(P.plan(hasVideo: true, skipped: false, videoBytes: JamVideoSpec.maxBytes + 1, videoFailed: false), .audioOnly)
        XCTAssertEqual(P.plan(hasVideo: true, skipped: false, videoBytes: JamVideoSpec.maxBytes, videoFailed: false), .withVideo)
        XCTAssertEqual(P.plan(hasVideo: true, skipped: false, videoBytes: 0, videoFailed: false), .audioOnly, "an empty file is no picture")
        XCTAssertEqual(P.problem(videoBytes: JamVideoSpec.maxBytes + 1), .tooLarge)
        XCTAssertNil(P.problem(videoBytes: 1_000))
    }

    func testOnlyThePicturesOwnFailuresFallBackToSoundAlone() {
        typealias P = JamVideoSendPlan
        // The bucket refused it, the server did not verify it, it is too large.
        XCTAssertTrue(P.fallsBackToAudio(JamErrorKind.of(JamStorageUpload.UploadError.rejected(403))))
        XCTAssertTrue(P.fallsBackToAudio(.tooLarge))
        XCTAssertTrue(P.fallsBackToAudio(.other))
        XCTAssertTrue(P.fallsBackToAudio(.storageOff))
        // Everybody's failures are the part's: a retry, not a silent downgrade.
        XCTAssertFalse(P.fallsBackToAudio(JamErrorKind.of(URLError(.notConnectedToInternet))))
        XCTAssertFalse(P.fallsBackToAudio(.network))
        XCTAssertFalse(P.fallsBackToAudio(.rateLimited))
        XCTAssertFalse(P.fallsBackToAudio(.gone))
        XCTAssertFalse(P.fallsBackToAudio(.songFull))
        XCTAssertFalse(P.fallsBackToAudio(.closed))
    }

    // MARK: A public song's consent

    func testAPublicSongsConsentIsTheWebsAnswer() {
        typealias C = JamPublicConsent
        XCTAssertEqual(C.state(status: "live", lookupFailed: false), .isPublic)
        XCTAssertEqual(C.state(status: "review", lookupFailed: false), .isPublic)
        XCTAssertEqual(C.state(status: "hidden", lookupFailed: false), .isPublic)
        XCTAssertEqual(C.state(status: nil, lookupFailed: false), .notPublic)
        XCTAssertEqual(C.state(status: "unpublished", lookupFailed: false), .notPublic)
        XCTAssertEqual(C.state(status: "live", lookupFailed: true), .unknown, "an unreadable answer is not a guess")

        XCTAssertEqual(C.answer(state: .isPublic, hasVideo: true, shareVideo: true), "yes")
        XCTAssertEqual(C.answer(state: .isPublic, hasVideo: true, shareVideo: false), "audio_only")
        XCTAssertEqual(C.answer(state: .isPublic, hasVideo: false, shareVideo: false), "yes", "no picture, nothing to hold back")
        XCTAssertNil(C.answer(state: .notPublic, hasVideo: true, shareVideo: true), "ignored on a song that is not public")
        XCTAssertNil(C.answer(state: .unknown, hasVideo: true, shareVideo: true))

        XCTAssertTrue(C.mustWait(publicEnabled: true, state: .unknown))
        XCTAssertFalse(C.mustWait(publicEnabled: false, state: .unknown), "public jams are off here")
        XCTAssertFalse(C.mustWait(publicEnabled: true, state: .notPublic))
    }

    // MARK: The contract the server reads

    func testTheClaimCarriesThePictureAndTheConsentAndNothingElseChanges() throws {
        let timing = JamTakeTiming(offsetMs: 120, trimStartMs: 700, trimEndMs: 0, durationMs: 5000)
        let plain = JamUploadPlan.body(
            timing: timing, edits: JamTakeEdits(), instrument: .guitar, label: nil, audioUploadId: "a1", peaks: [0.5]
        )
        let plainJSON = try JSONSerialization.jsonObject(with: JSONEncoder().encode(plain)) as! [String: Any]
        XCTAssertTrue(plainJSON["videoUploadId"] is NSNull, "sound only still says null, as before")
        XCTAssertNil(plainJSON["publicConsent"], "absent when the song is not public")

        let full = JamUploadPlan.body(
            timing: timing, edits: JamTakeEdits(), instrument: .guitar, label: nil, audioUploadId: "a1", peaks: [0.5],
            videoUploadId: "v1", publicConsent: "audio_only"
        )
        let json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(full)) as! [String: Any]
        XCTAssertEqual(json["videoUploadId"] as? String, "v1")
        XCTAssertEqual(json["publicConsent"] as? String, "audio_only")
        XCTAssertEqual(json["audioUploadId"] as? String, "a1")
        XCTAssertEqual(json["offsetMs"] as? Double, 120)
    }

    func testTheVideoTicketAsksForAnMp4ByItsByteCount() throws {
        let request = JamUploadRequest.video(contentType: JamVideoSpec.contentType, byteSize: 12_345)
        let json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(request)) as! [String: Any]
        XCTAssertEqual(json["kind"] as? String, "video")
        XCTAssertEqual(json["contentType"] as? String, "video/mp4")
        XCTAssertEqual(json["byteSize"] as? Int, 12_345)
    }

    func testTheVideoTicketIsKeptAcrossRetriesLikeTheSoundsAndExpires() throws {
        var state = JamPostState()
        XCTAssertFalse(state.videoTicketUsable())
        let fresh = try JSONDecoder().decode(JamUploadTicket.self, from: Data(#"{"uploadId":"v","uploadUrl":"https://x.invalid/v","expiresAt":null}"#.utf8))
        state.videoTicket = fresh
        XCTAssertTrue(state.videoTicketUsable())
    }
}

// MARK: - The real writer

final class JamVideoWriterTests: XCTestCase {
    private var directory: URL!

    override func setUpWithError() throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent("jam-video-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    }

    override func tearDown() { try? FileManager.default.removeItem(at: directory) }

    /// Frames at 30 fps from `start` for `seconds`, stamped on the host clock like a camera's.
    private func frames(from start: Double, seconds: Double) -> [CMSampleBuffer] {
        let count = Int(seconds * 30)
        return (0..<count).compactMap { i in
            JamVideoCapture.fakeFrame(index: i, hostSeconds: start + Double(i) / 30)
        }
    }

    private struct Inspected {
        var videoTracks: Int
        var audioTracks: Int
        var size: CGSize
        var codec: String
        var firstPTS: Double
        var duration: Double
        var moovBeforeMdat: Bool
    }

    private func inspect(_ url: URL) async throws -> Inspected {
        let asset = AVURLAsset(url: url)
        let video = try await asset.loadTracks(withMediaType: .video)
        let audio = try await asset.loadTracks(withMediaType: .audio)
        let track = try XCTUnwrap(video.first)
        let size = try await track.load(.naturalSize)
        let descriptions = try await track.load(.formatDescriptions)
        let codec = descriptions.first.map { fourCC(CMFormatDescriptionGetMediaSubType($0)) } ?? ""
        let reader = try AVAssetReader(asset: asset)
        let output = AVAssetReaderTrackOutput(track: track, outputSettings: nil)
        reader.add(output)
        reader.startReading()
        let first = output.copyNextSampleBuffer()
        let firstPTS = first.map { CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp($0)) } ?? .nan
        let duration = CMTimeGetSeconds(try await asset.load(.duration))
        let data = try Data(contentsOf: url)
        let moov = data.range(of: Data("moov".utf8))?.lowerBound ?? Int.max
        let mdat = data.range(of: Data("mdat".utf8))?.lowerBound ?? Int.max
        return Inspected(
            videoTracks: video.count, audioTracks: audio.count, size: size, codec: codec,
            firstPTS: firstPTS, duration: duration, moovBeforeMdat: moov < mdat
        )
    }

    private func fourCC(_ code: FourCharCode) -> String {
        String(bytes: [UInt8((code >> 24) & 255), UInt8((code >> 16) & 255), UInt8((code >> 8) & 255), UInt8(code & 255)], encoding: .ascii) ?? ""
    }

    func testTheFileStartsAtTheAudiosFirstSampleWhenZeroArrivesAfterTheFrames() async throws {
        let base = JamHostClock.nowSeconds
        let zero = base + 0.215   // between two frames
        let writer = JamVideoWriter(url: directory.appendingPathComponent("a.mp4"), realTime: false)
        // The camera has been running; frames from before zero are in the ring.
        for sample in frames(from: base, seconds: 0.30) { writer.offer(sample) }
        writer.setAudioZero(zero)
        for sample in frames(from: base + 0.30, seconds: 1.0) { writer.offer(sample) }
        let result = try await XCTUnwrapAsync(await writer.finish())
        XCTAssertEqual(result.firstFrameErrorSeconds * 1000, -15, accuracy: 34, "within a frame of the sound")
        XCTAssertTrue(JamVideoClock.isWithinAFrame(errorSeconds: result.firstFrameErrorSeconds))

        let facts = try await inspect(result.url)
        XCTAssertEqual(facts.videoTracks, 1)
        XCTAssertEqual(facts.audioTracks, 0, "no sound track: the sound is the FLAC")
        XCTAssertEqual(facts.codec, "avc1")
        XCTAssertEqual(facts.size, CGSize(width: 360, height: 640))
        XCTAssertEqual(facts.firstPTS, 0, accuracy: 1.0 / 30 + 0.001, "the file's time zero is the audio's first sample")
        XCTAssertEqual(facts.duration, 0.215 + 0.0 + 1.085 - 0.215, accuracy: 0.2, "about the time from zero to the last frame")
        XCTAssertTrue(facts.moovBeforeMdat, "moov first: the worker leaves it alone (plan none)")
        XCTAssertGreaterThan(result.bytes, 0)
        XCTAssertEqual(result.bytes, try FileManager.default.attributesOfItem(atPath: result.url.path)[.size] as? Int)
        XCTAssertGreaterThan(result.frames, 25)
    }

    func testTheFramesBeforeZeroAreDroppedAndOrderDoesNotMatter() async throws {
        let base = JamHostClock.nowSeconds
        let writer = JamVideoWriter(url: directory.appendingPathComponent("b.mp4"), realTime: false)
        writer.setAudioZero(base + 0.5)      // zero first, frames after
        for sample in frames(from: base, seconds: 1.5) { writer.offer(sample) }
        let result = try await XCTUnwrapAsync(await writer.finish())
        // 1.5 s of frames, the first 0.5 s before zero: about 30 kept, not 45.
        XCTAssertLessThan(result.frames, 36)
        XCTAssertGreaterThan(result.frames, 24)
        let facts = try await inspect(result.url)
        XCTAssertEqual(facts.firstPTS, 0, accuracy: 1.0 / 30 + 0.001)
        XCTAssertEqual(facts.duration, 1.0, accuracy: 0.2)
    }

    func testAFrameThatPredatesTheSoundIsStampedAtItAndOnlyOnce() async throws {
        let base = JamHostClock.nowSeconds
        let zero = base + 0.020
        let writer = JamVideoWriter(url: directory.appendingPathComponent("c.mp4"), realTime: false)
        writer.setAudioZero(zero)
        for sample in frames(from: base, seconds: 0.8) { writer.offer(sample) }
        let result = try await XCTUnwrapAsync(await writer.finish())
        // Frame 0 is at `base`, 20 ms before zero: kept and stamped at zero.
        XCTAssertEqual(result.firstFrameErrorSeconds, -0.020, accuracy: 0.001)
        let facts = try await inspect(result.url)
        XCTAssertEqual(facts.firstPTS, 0, accuracy: 0.002)
    }

    func testNothingIsLeftWhenNoFrameEverStartedIt() async {
        let url = directory.appendingPathComponent("d.mp4")
        let writer = JamVideoWriter(url: url)
        writer.setAudioZero(JamHostClock.nowSeconds)
        let result = await writer.finish()
        XCTAssertNil(result)
        XCTAssertFalse(FileManager.default.fileExists(atPath: url.path))
    }

    func testCancelDeletesTheFile() async throws {
        let base = JamHostClock.nowSeconds
        let url = directory.appendingPathComponent("e.mp4")
        let writer = JamVideoWriter(url: url)
        writer.setAudioZero(base)
        for sample in frames(from: base, seconds: 0.4) { writer.offer(sample) }
        writer.cancel()
        // `finish` waits behind the frames and the cancel on the writer's queue,
        // so by now the file was made and removed. The wait is for the disk.
        let again = await writer.finish()
        XCTAssertNil(again, "a cancelled take has no video")
        let deadline = ContinuousClock.now + .seconds(10)
        while FileManager.default.fileExists(atPath: url.path), ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertFalse(FileManager.default.fileExists(atPath: url.path))
    }

    /// `XCTUnwrap` with an async autoclosure.
    private func XCTUnwrapAsync<T>(_ value: @autoclosure () async throws -> T?, file: StaticString = #filePath, line: UInt = #line) async throws -> T {
        let resolved = try await value()
        return try XCTUnwrap(resolved, file: file, line: line)
    }
}

// MARK: - The choice, on the model

@MainActor
final class JamVideoModelTests: XCTestCase {
    private func makeModel(access: JamCameraAccess, offered: Bool = true) throws -> JamRecordModel {
        let channel = try Coding.decoder.decode(Channel.self, from: Data("""
        {"id":"chan-1","serverId":"srv-1","kind":"server","name":"jam","type":"jam","position":0,"isPrivate":false}
        """.utf8))
        let server = Server(id: "srv-1", name: "S", ownerId: "u1", role: "owner", createdAt: Date())
        let model = JamRecordModel(
            channel: channel, server: server, destination: .draft(JamSongDraft()), band: [],
            addable: [.guitar], instrument: .guitar,
            hintStore: JamListenHintStore(defaults: UserDefaults(suiteName: "jam-video-model-\(UUID().uuidString)")!),
            cameraAccess: access
        )
        model.enterSetupForTesting(videoOffered: offered)
        return model
    }

    private func access(
        current: JamCameraPermission, requested: JamCameraPermission? = nil, camera: Bool = true
    ) -> JamCameraAccess {
        JamCameraAccess(current: { current }, request: { requested ?? current }, hasCamera: { _ in camera })
    }

    func testAudioOnlyIsTheDefaultAndTheCameraIsNeverAskedForUntilVideoIsChosen() async throws {
        nonisolated(unsafe) var asked = false
        let spy = JamCameraAccess(current: { .undetermined }, request: { asked = true; return .granted }, hasCamera: { _ in true })
        let model = try makeModel(access: spy)
        XCTAssertEqual(model.videoMode, .audio)
        XCTAssertFalse(asked)
        XCTAssertNil(model.camera)
        await model.chooseMode(.audio)
        XCTAssertFalse(asked, "choosing audio is not a reason to ask")
    }

    func testAChoiceIsIgnoredWhenTheFlagIsOff() async throws {
        let model = try makeModel(access: access(current: .granted), offered: false)
        await model.chooseMode(.video)
        XCTAssertEqual(model.videoMode, .audio)
        XCTAssertNil(model.camera)
        XCTAssertNil(model.videoNotice)
    }

    func testADeniedCameraFallsBackToSoundWithALineAndNeverBlocks() async throws {
        let model = try makeModel(access: access(current: .denied))
        await model.chooseMode(.video)
        XCTAssertEqual(model.videoMode, .audio)
        XCTAssertEqual(model.videoNotice, .denied)
        XCTAssertFalse(model.cameraReady)
        XCTAssertEqual(model.phase, .setup, "still able to record")
    }

    func testTheAnswerToThePromptIsWhatCountsAndARefusalFallsBack() async throws {
        let refused = try makeModel(access: access(current: .undetermined, requested: .denied))
        await refused.chooseMode(.video)
        XCTAssertEqual(refused.videoMode, .audio)
        XCTAssertEqual(refused.videoNotice, .denied)
    }

    func testAGrantedPermissionWithNoCameraToOpenFallsBackToSoundWithALine() async throws {
        // The simulator has no camera: a real session cannot start.
        let none = try makeModel(access: access(current: .granted, camera: false))
        await none.chooseMode(.video)
        XCTAssertEqual(none.videoMode, .audio)
        XCTAssertEqual(none.videoNotice, .unavailable)
    }

    func testChoosingAudioAgainClearsTheLineAndReturnsToTheDefault() async throws {
        let model = try makeModel(access: access(current: .denied))
        await model.chooseMode(.video)
        XCTAssertEqual(model.videoNotice, .denied)
        await model.chooseMode(.audio)
        XCTAssertNil(model.videoNotice)
        XCTAssertEqual(model.videoMode, .audio)
    }

    func testAPartWithNoPictureSendsSoundOnly() throws {
        let model = try makeModel(access: access(current: .granted))
        XCTAssertFalse(model.sendsVideo)
        XCTAssertNil(model.takeVideo)
    }
}
