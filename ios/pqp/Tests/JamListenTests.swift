import AVFoundation
import SwiftUI
import XCTest
@testable import pqp

/// THE STUDIO'S EARS: scrub, mute and solo. The rules are pure
/// (`JamListenRules.swift`); the last tests run the real engine offline to say
/// that what the rules decide is what comes out of the speaker, and that none of
/// it touches a take's own numbers.
final class JamListenRulesTests: XCTestCase {
    // MARK: Mute and solo

    func testEverythingIsHeardByDefault() {
        let mix = JamListenMix()
        XCTAssertTrue(mix.isDefault)
        XCTAssertTrue(mix.isAudible("a"))
        XCTAssertTrue(mix.isAudible("take"))
    }

    func testMuteSilencesOnlyThatLaneAndTapAgainBringsItBack() {
        var mix = JamListenMix()
        mix.toggleMute("a")
        XCTAssertFalse(mix.isAudible("a"))
        XCTAssertTrue(mix.isAudible("b"))
        mix.toggleMute("a")
        XCTAssertTrue(mix.isAudible("a"))
        XCTAssertTrue(mix.isDefault)
    }

    func testTheTakeIsALaneLikeAnyOther() {
        // The band alone, then the take alone.
        var mix = JamListenMix()
        mix.toggleMute("take")
        XCTAssertFalse(mix.isAudible("take"))
        XCTAssertTrue(mix.isAudible("band-1"))
        mix.toggleMute("take")
        mix.toggleMute("band-1")
        mix.toggleMute("band-2")
        XCTAssertTrue(mix.isAudible("take"))
        XCTAssertFalse(mix.isAudible("band-1"))
        XCTAssertFalse(mix.isAudible("band-2"))
    }

    func testSoloHearsOnlyThatLaneAndSoloAgainReleasesIt() {
        var mix = JamListenMix()
        mix.toggleSolo("a")
        XCTAssertTrue(mix.isAudible("a"))
        XCTAssertFalse(mix.isAudible("b"))
        XCTAssertFalse(mix.isAudible("take"))
        mix.toggleSolo("a")
        XCTAssertTrue(mix.isAudible("b"))
        XCTAssertTrue(mix.isDefault)
    }

    func testSoloingAMutedLaneIsAskingToHearIt() {
        var mix = JamListenMix()
        mix.toggleMute("a")
        mix.toggleSolo("a")
        XCTAssertTrue(mix.isAudible("a"))
        XCTAssertFalse(mix.muted.contains("a"))
    }

    func testTheSpeakerOfALaneThatIsQuietBecauseAnotherIsSoloedJoinsTheSoloGroup() {
        var mix = JamListenMix()
        mix.toggleSolo("a")
        XCTAssertFalse(mix.isAudible("b"))
        // A tap on b's speaker must make b heard: a button that did nothing is a bug.
        mix.toggleMute("b")
        XCTAssertTrue(mix.isAudible("b"))
        XCTAssertTrue(mix.isAudible("a"))
        XCTAssertFalse(mix.isAudible("c"))
    }

    func testHearEveryoneAgainEndsTheWholeSoloGroup() {
        var mix = JamListenMix()
        mix.toggleSolo("a")
        mix.toggleMute("b")   // b joins the group
        XCTAssertTrue(mix.isAudible("b"))
        mix.toggleSolo("a")
        XCTAssertTrue(mix.isDefault)
        XCTAssertTrue(mix.isAudible("c"))
    }

    func testMutingASoloedLaneTakesItOutOfTheGroup() {
        var mix = JamListenMix()
        mix.toggleSolo("a")
        mix.toggleMute("a")
        XCTAssertFalse(mix.isAudible("a"))
        // No solo left, so the others are back, and a stays muted.
        XCTAssertTrue(mix.isAudible("b"))
        XCTAssertTrue(mix.muted.contains("a"))
    }

    func testForgetClearsALaneAndResetClearsAll() {
        var mix = JamListenMix()
        mix.toggleMute("take")
        mix.toggleSolo("a")
        mix.forget("take")
        XCTAssertFalse(mix.muted.contains("take"))
        XCTAssertTrue(mix.isSoloed("a"))
        mix.reset()
        XCTAssertTrue(mix.isDefault)
    }

    func testTheHintIsShownUntilItHasBeenSeen() {
        let suite = UserDefaults(suiteName: "jam-listen-hint-\(UUID().uuidString)")!
        let store = JamListenHintStore(defaults: suite)
        XCTAssertFalse(store.seen)
        store.markSeen()
        XCTAssertTrue(JamListenHintStore(defaults: suite).seen)
    }

    // MARK: Scrub arithmetic

    func testAFingerMapsToTheSongAndIsClamped() {
        XCTAssertEqual(JamScrub.position(forX: 0, width: 200, durationMs: 97_000), 0)
        XCTAssertEqual(JamScrub.position(forX: 100, width: 200, durationMs: 97_000), 48_500, accuracy: 0.001)
        XCTAssertEqual(JamScrub.position(forX: 200, width: 200, durationMs: 97_000), 97_000)
        XCTAssertEqual(JamScrub.position(forX: -40, width: 200, durationMs: 97_000), 0, "dragged off the left")
        XCTAssertEqual(JamScrub.position(forX: 900, width: 200, durationMs: 97_000), 97_000, "dragged off the right")
        XCTAssertEqual(JamScrub.position(forX: 50, width: 0, durationMs: 97_000), 0, "no width yet")
        XCTAssertEqual(JamScrub.position(forX: 50, width: 200, durationMs: 0), 0, "no song yet")
    }

    func testVoiceOverMovesFiveSecondsAndStopsAtTheEnds() {
        XCTAssertEqual(JamScrub.stepped(positionMs: 52_000, forward: true, durationMs: 97_000), 57_000)
        XCTAssertEqual(JamScrub.stepped(positionMs: 52_000, forward: false, durationMs: 97_000), 47_000)
        XCTAssertEqual(JamScrub.stepped(positionMs: 2_000, forward: false, durationMs: 97_000), 0)
        XCTAssertEqual(JamScrub.stepped(positionMs: 95_000, forward: true, durationMs: 97_000), 97_000)
        XCTAssertEqual(JamScrub.stepped(positionMs: 0, forward: true, durationMs: 0), 0)
    }

    func testTheEdgeTickFiresOnceOnArrivalAtEitherEnd() {
        XCTAssertTrue(JamScrub.reachedEdge(from: 3_000, to: 0, durationMs: 97_000))
        XCTAssertFalse(JamScrub.reachedEdge(from: 0, to: 0, durationMs: 97_000), "already there")
        XCTAssertTrue(JamScrub.reachedEdge(from: 90_000, to: 97_000, durationMs: 97_000))
        XCTAssertFalse(JamScrub.reachedEdge(from: 97_000, to: 97_000, durationMs: 97_000))
        XCTAssertFalse(JamScrub.reachedEdge(from: 10_000, to: 20_000, durationMs: 97_000))
        XCTAssertFalse(JamScrub.reachedEdge(from: 0, to: 0, durationMs: 0))
    }

    func testASidewaysDragScrubsAndAnUpAndDownOneScrolls() {
        XCTAssertEqual(JamScrub.intent(translation: CGSize(width: 12, height: 3)), .horizontal)
        XCTAssertEqual(JamScrub.intent(translation: CGSize(width: -12, height: 3)), .horizontal)
        XCTAssertEqual(JamScrub.intent(translation: CGSize(width: 3, height: 12)), .vertical)
        XCTAssertEqual(JamScrub.intent(translation: CGSize(width: 9, height: 9)), .horizontal)
    }

    func testTheSpokenPositionNamesTheUnits() {
        XCTAssertEqual(JamScrub.words(ms: 52_000), "52 seconds")
        XCTAssertEqual(JamScrub.words(ms: 97_400), "1 minute, 37 seconds")
        XCTAssertEqual(JamScrub.words(ms: 60_000), "1 minute")
        XCTAssertEqual(JamScrub.words(ms: 0), "0 seconds")
    }

    func testTheLaneGutterKeepsRoomForTheWaveAtEveryTypeSize() {
        let sizes: [DynamicTypeSize] = [.xSmall, .large, .xxxLarge, .accessibility1, .accessibility5]
        for size in sizes {
            let gutter = JamStudioLanes.gutterWidth(for: size)
            XCTAssertGreaterThanOrEqual(gutter, 44, "the speaker button is a 44 pt target")
            // Phone width 320, 16 pt margins and 8 pt spacing: at least 150 pt of wave.
            XCTAssertGreaterThanOrEqual(320 - 32 - 8 - gutter, 150, "\(size)")
        }
    }
}

@MainActor
final class JamListenEngineTests: XCTestCase {
    private var directory: URL!

    override func setUpWithError() throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent("jam-listen-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    }

    override func tearDown() { try? FileManager.default.removeItem(at: directory) }

    private func writeStem(_ name: String, length: Int, spikes: [(Int, Float)]) throws -> URL {
        let url = directory.appendingPathComponent(name + ".wav")
        let format = AVAudioFormat(standardFormatWithSampleRate: 48_000, channels: 1)!
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(length))!
        buffer.frameLength = AVAudioFrameCount(length)
        let data = buffer.floatChannelData![0]
        for i in 0..<length { data[i] = 0 }
        for (frame, amplitude) in spikes { data[frame] = amplitude }
        let settings: [String: Any] = [
            AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 48_000.0, AVNumberOfChannelsKey: 1,
            AVLinearPCMBitDepthKey: 32, AVLinearPCMIsFloatKey: true, AVLinearPCMIsBigEndianKey: false,
        ]
        let file = try AVAudioFile(forWriting: url, settings: settings, commonFormat: .pcmFormatFloat32, interleaved: false)
        try file.write(from: buffer)
        return url
    }

    private func apply(_ mix: JamListenMix, to engine: JamEngine) {
        for id in engine.stemIds { engine.setAudible(mix.isAudible(id), for: id) }
    }

    func testMutingTheBandLeavesTheTakeAloneAndTheOtherWayRound() throws {
        let band = try writeStem("band", length: 4_800, spikes: [(100, 0.5)])
        let take = try writeStem("take", length: 4_800, spikes: [(300, 0.5)])
        let engine = JamEngine()
        engine.load([
            .init(id: "band", url: band, offsetMs: 0, trimStartMs: 0, trimEndMs: 0),
            .init(id: "take", url: take, offsetMs: 0, trimStartMs: 0, trimEndMs: 0),
        ])
        var mix = JamListenMix()

        apply(mix, to: engine)
        var out = try engine.renderOffline(fromPositionMs: 0, frameCount: 4_800)
        XCTAssertGreaterThan(abs(out[100]), 0.1)
        XCTAssertGreaterThan(abs(out[300]), 0.1)

        mix.toggleMute("band")
        apply(mix, to: engine)
        out = try engine.renderOffline(fromPositionMs: 0, frameCount: 4_800)
        XCTAssertLessThan(abs(out[100]), 0.0001, "the band is silent")
        XCTAssertGreaterThan(abs(out[300]), 0.1, "the take alone")

        mix.toggleMute("band")
        mix.toggleMute("take")
        apply(mix, to: engine)
        out = try engine.renderOffline(fromPositionMs: 0, frameCount: 4_800)
        XCTAssertGreaterThan(abs(out[100]), 0.1, "the band alone")
        XCTAssertLessThan(abs(out[300]), 0.0001)

        mix.reset()
        mix.toggleSolo("take")
        apply(mix, to: engine)
        out = try engine.renderOffline(fromPositionMs: 0, frameCount: 4_800)
        XCTAssertLessThan(abs(out[100]), 0.0001)
        XCTAssertGreaterThan(abs(out[300]), 0.1)
    }

    func testMuteIsLocalListeningAndMovesNothingOfTheTake() throws {
        // What would be sent is the take's timing and its file: the engine's
        // mute is a player volume and leaves both alone.
        let take = try writeStem("take", length: 48_000, spikes: [(10, 0.5)])
        let engine = JamEngine()
        let stem = JamEngine.Stem(id: "take", url: take, offsetMs: 120, trimStartMs: 10, trimEndMs: 20)
        engine.load([stem])
        let origin = engine.originMs
        let duration = engine.durationMs
        engine.setAudible(false, for: "take")
        XCTAssertTrue(engine.holds([stem]))
        XCTAssertEqual(engine.originMs, origin)
        XCTAssertEqual(engine.durationMs, duration)
    }

    func testAPausedSeekMovesThePositionWithoutStartingAnything() throws {
        let band = try writeStem("band", length: 96_000, spikes: [(0, 0.5)])
        let engine = JamEngine()
        engine.load([.init(id: "band", url: band, offsetMs: 0, trimStartMs: 0, trimEndMs: 0)])
        try engine.seek(to: 1_250)
        XCTAssertEqual(engine.positionMs, 1_250, accuracy: 0.001)
        XCTAssertFalse(engine.isPlaying)
        try engine.seek(to: 99_999)
        XCTAssertEqual(engine.positionMs, engine.durationMs, accuracy: 0.001, "clamped to the end")
        try engine.seek(to: -5)
        XCTAssertEqual(engine.positionMs, 0)
    }
}

@MainActor
final class JamListenModelTests: XCTestCase {
    private func makeModel(_ store: JamListenHintStore) throws -> JamRecordModel {
        let channel = try Coding.decoder.decode(Channel.self, from: Data("""
        {"id":"chan-1","serverId":"srv-1","kind":"server","name":"jam","type":"jam","position":0,"isPrivate":false}
        """.utf8))
        let server = Server(id: "srv-1", name: "S", ownerId: "u1", role: "owner", createdAt: Date())
        return JamRecordModel(
            channel: channel, server: server, destination: .draft(JamSongDraft()), band: [],
            addable: [.guitar], instrument: .guitar, hintStore: store
        )
    }

    func testMuteAndSoloAreTheModelsStateAndTheHintIsRetiredOnceUsed() throws {
        let suite = UserDefaults(suiteName: "jam-listen-model-\(UUID().uuidString)")!
        let store = JamListenHintStore(defaults: suite)
        let model = try makeModel(store)
        XCTAssertTrue(model.listenHintVisible)
        XCTAssertFalse(store.seen)

        model.toggleMute("a")
        XCTAssertFalse(model.listen.isAudible("a"))
        XCTAssertTrue(store.seen, "the next studio does not say it again")
        XCTAssertTrue(model.listenHintVisible, "but this one keeps it on screen")

        model.toggleSolo("b")
        XCTAssertTrue(model.listen.isSoloed("b"))
        XCTAssertFalse(model.listen.isAudible("a"))

        let again = try makeModel(store)
        XCTAssertFalse(again.listenHintVisible)
        XCTAssertTrue(again.listen.isDefault, "state does not outlive the studio")
    }

    func testNoScrubBeforeThereIsASongToHear() throws {
        let model = try makeModel(JamListenHintStore(defaults: UserDefaults(suiteName: "jam-listen-scrub-\(UUID().uuidString)")!))
        XCTAssertFalse(model.canScrub)
        model.beginScrub()
        XCTAssertFalse(model.isScrubbing)
        model.scrub(to: 5_000)
        model.endScrub()
        XCTAssertEqual(model.positionMs, 0)
    }
}
