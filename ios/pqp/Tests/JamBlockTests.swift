import XCTest
@testable import pqp

// What a block hides in a jam: the songs the person started, their takes beside
// the mix and their parts waiting for an answer, at once and both ways. What is
// in the mix stays. A page of only blocked people's songs is not the wall's end.

private func song(_ id: String, by author: String?) -> String {
    """
    {"id":"\(id)","channelId":"chan-1","serverId":"srv-1","title":"Song \(id)","artist":null,
     "joinMode":"open","wantedInstruments":[],"authorId":\(author.map { "\"\($0)\"" } ?? "null"),"authorName":"x",
     "authorAvatarUrl":null,"createdAt":"2026-11-09T22:00:00.000Z","updatedAt":"2026-11-09T22:01:00.000Z",
     "trackCount":1,"instruments":["guitar"],"contributorCount":1,"mixDurationMs":1000}
    """
}

private func summary(_ id: String, by author: String?) throws -> JamSongSummary {
    try Coding.decoder.decode(JamSongSummary.self, from: Data(song(id, by: author).utf8))
}

private func track(_ id: String, inMix: Bool, author: String = "u2") throws -> JamTrack {
    try Coding.decoder.decode(
        JamTrack.self, from: Data(requestTrackJSON(id, instrument: "bass", inMix: inMix, author: author).utf8)
    )
}

@MainActor
final class JamBlockTests: XCTestCase {
    /// The models hold their session weakly, as the app does.
    private var keep: SessionStore?

    // MARK: - The rules

    func testSongsABlockedPersonStartedAreHiddenAndTheOthersStay() throws {
        let songs = [try summary("a", by: "u2"), try summary("b", by: "u3"), try summary("c", by: nil)]
        XCTAssertEqual(BlockRules.visible(songs, blocked: ["u2"]).map(\.id), ["b", "c"])
        XCTAssertEqual(BlockRules.visible(songs, blocked: []).count, 3)
    }

    func testOnlyAPartOutsideTheMixIsHidden() throws {
        XCTAssertTrue(BlockRules.hides(try track("t1", inMix: false), blocked: ["u2"]))
        XCTAssertFalse(BlockRules.hides(try track("t1", inMix: true), blocked: ["u2"]))
        XCTAssertFalse(BlockRules.hides(try track("t1", inMix: false), blocked: ["u3"]))
    }

    // MARK: - The wall

    /// `pages` maps a cursor ("" for the first page) to its songs and next cursor.
    private func wall(
        _ pages: [String: (songs: [(String, String)], next: String?)], blocked: Set<String>,
        inbox: String = inboxJSON([])
    ) async -> (JamWallModel, LockedBox<[String]>) {
        let asked = LockedBox<[String]>([])
        let bodies = pages.mapValues { page in
            let songs = page.songs.map { song($0.0, by: $0.1) }.joined(separator: ",")
            return "{\"songs\":[\(songs)],\"nextCursor\":\(page.next.map { "\"\($0)\"" } ?? "null")}"
        }
        let base = publicRoute(log: LockedBox<[Sent]>([]), inbox: LockedBox(inbox))
        JamStubURLProtocol.handler = { request in
            guard request.url?.path.hasSuffix("/jam-songs") == true else { return base(request) }
            let cursor = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?
                .queryItems?.first { $0.name == "cursor" }?.value ?? ""
            asked.value.append(cursor)
            return (0, 200, Data((bodies[cursor] ?? "{\"songs\":[],\"nextCursor\":null}").utf8))
        }
        let session = makePublicSession()
        keep = session
        session.blocked.seed(blocked)
        await session.jamPublic.refresh()
        let model = JamWallModel(channel: requestChannel, server: requestServer)
        model.attach(session: session)
        await model.load()
        return (model, asked)
    }

    func testABlockTakesTheirSongsOffTheWallAndAnUnblockBringsThemBack() async throws {
        let (model, asked) = await wall(["": ([("a", "u2"), ("b", "u3")], nil)], blocked: [])
        XCTAssertEqual(model.visibleSongs.map(\.id), ["a", "b"])
        keep?.blocked.seed(["u2"])
        XCTAssertEqual(model.visibleSongs.map(\.id), ["b"])
        XCTAssertEqual(model.unblocked(model.state.songs).map(\.id), ["b"], "and off a search's answer")
        keep?.blocked.seed([])
        XCTAssertEqual(model.visibleSongs.map(\.id), ["a", "b"])
        XCTAssertEqual(asked.value, [""], "with no refetch either way")
    }

    func testPagesOfOnlyBlockedSongsAreReadPast() async throws {
        let (model, asked) = await wall([
            "": ([("a", "u3")], "c1"),
            "c1": ([("b", "u2")], "c2"),
            "c2": ([("c", "u2")], "c3"),
            "c3": ([("d", "u3")], "c4"),
        ], blocked: ["u2"])
        await model.loadMore()
        XCTAssertEqual(model.visibleSongs.map(\.id), ["a", "d"])
        XCTAssertEqual(asked.value, ["", "c1", "c2", "c3"], "and it stops at the first page with something to show")
    }

    func testAWallThatEndsInBlockedSongsStops() async throws {
        let (model, asked) = await wall(["": ([("a", "u2")], "c1"), "c1": ([("b", "u2")], nil)], blocked: ["u2"])
        await model.loadMore()
        XCTAssertTrue(model.visibleSongs.isEmpty)
        XCTAssertFalse(model.isEmptyWall, "songs exist: it does not say there are none")
        XCTAssertFalse(model.isLoadingMore)
        XCTAssertEqual(asked.value, ["", "c1"])
    }

    func testARefreshWhoseFirstPageIsAllBlockedReadsOn() async throws {
        let (model, _) = await wall(["": ([("a", "u2")], "c1"), "c1": ([("b", "u3")], nil)], blocked: ["u2"])
        await model.refresh()
        XCTAssertEqual(model.visibleSongs.map(\.id), ["b"])
    }

    func testWithNobodyBlockedOnePageIsOnePage() async throws {
        let (model, asked) = await wall(["": ([("a", "u3")], "c1"), "c1": ([("b", "u3")], "c2")], blocked: [])
        await model.loadMore()
        XCTAssertEqual(asked.value, ["", "c1"])
        XCTAssertEqual(model.visibleSongs.count, 2)
    }

    func testAWaitingPartByABlockedPersonIsNotCounted() async throws {
        let (model, _) = await wall(
            ["": ([("s1", "u1")], nil)], blocked: [], inbox: inboxJSON([("t1", "bass"), ("t2", "drums")])
        )
        XCTAssertEqual(model.waitingParts.count, 2)
        keep?.blocked.seed(["u2"])
        XCTAssertTrue(model.waitingParts.isEmpty)
        XCTAssertEqual(model.visibleSongs.map(\.id), ["s1"], "the reader's own song stays")
    }

    // MARK: - The song

    private func openSong(inbox: [(id: String, instrument: String)]) async throws -> JamSongModel {
        let base = publicRoute(log: LockedBox<[Sent]>([]), inbox: LockedBox(inboxJSON(inbox)))
        // t0 (u1) and t3 (u2) are in the mix; t1 and t2 (u2) are not.
        let detail = """
        {"song":\(requestSongJSON()),"tracks":[\(requestTrackJSON("t0", instrument: "guitar", inMix: true, author: "u1")),
         \(requestTrackJSON("t3", instrument: "vocals", inMix: true)),\(requestTrackJSON("t1", instrument: "bass", inMix: false)),
         \(requestTrackJSON("t2", instrument: "drums", inMix: false))],
         "viewer":{"isAuthor":true,"canModerate":false,"addableInstruments":["guitar"],"votedTrackIds":[]}}
        """
        JamStubURLProtocol.handler = { request in
            request.url?.path == "/api/jam-songs/s1" ? (0, 200, Data(detail.utf8)) : base(request)
        }
        let session = makePublicSession()
        keep = session
        session.blocked.seed([])
        await session.jamPublic.refresh()
        let model = JamSongModel(
            song: try Coding.decoder.decode(JamSongSummary.self, from: Data(requestSongJSON().utf8)),
            channel: requestChannel, server: requestServer, audioSession: JamAudioSession(driver: FakeAudioDriver())
        )
        await model.start(session: session)
        return model
    }

    func testWaitingPartsAndOtherTakesGoAndTheMixStays() async throws {
        let model = try await openSong(inbox: [("t1", "bass")])
        XCTAssertEqual(model.requestTracks.map(\.id), ["t1"])
        XCTAssertEqual(model.otherTakes.map(\.id), ["t2"])
        keep?.blocked.seed(["u2"])
        XCTAssertTrue(model.requestTracks.isEmpty)
        XCTAssertTrue(model.otherTakes.isEmpty, "and the waiting part does not turn into another take")
        XCTAssertEqual(Set(model.stack.map(\.id)), ["t0", "t3"], "their part in the mix still plays")
        XCTAssertEqual(Set(model.settledTracks.map(\.id)), ["t0", "t3"])
        keep?.blocked.seed([])
        XCTAssertEqual(model.requestTracks.map(\.id), ["t1"])
        XCTAssertEqual(model.otherTakes.map(\.id), ["t2"])
        model.stop()
    }

    func testATakeBeingTriedOutGoesBackToTheMixWhenItsAuthorIsBlocked() async throws {
        let model = try await openSong(inbox: [])
        model.audition(try XCTUnwrap(model.tracks.first { $0.id == "t1" }))
        XCTAssertTrue(model.stack.contains { $0.id == "t1" })
        model.dropBlockedAuditions()
        XCTAssertTrue(model.stack.contains { $0.id == "t1" }, "nobody is blocked")
        keep?.blocked.seed(["u2"])
        model.dropBlockedAuditions()
        XCTAssertFalse(model.stack.contains { $0.id == "t1" })
        model.stop()
    }
}
