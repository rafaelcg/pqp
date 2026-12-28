import XCTest
@testable import pqp

// Reporting a Jam song or a part of it: who is offered it, where the report
// goes, and that "sent" is only said when this song really is in a report.

private let reportSong = "11111111-1111-4111-8111-111111111111"
private let reportTrack = "22222222-2222-4222-8222-222222222222"

private func subjectSong(author: String? = "bia") -> JamSongSummary {
    JamSongSummary(
        id: reportSong, channelId: "c1", serverId: "s1", title: "Lua cheia", authorId: author, authorName: "Bia"
    )
}

final class JamReportSubjectTests: XCTestCase {
    func testOnlySomebodyElsesSongIsOffered() {
        XCTAssertNotNil(JamReportSubject.song(subjectSong(), viewerId: "me"))
        XCTAssertNil(JamReportSubject.song(subjectSong(author: "me"), viewerId: "me"))
        XCTAssertNil(JamReportSubject.song(subjectSong(author: nil), viewerId: "me"), "the account is gone")
        XCTAssertNil(JamReportSubject.song(subjectSong(), viewerId: nil), "not known whose it is yet")
    }

    func testAPartNamesItsOwnAuthorAndNotTheSongs() throws {
        let part = JamTrack(id: reportTrack, songId: reportSong, authorId: "caio", authorName: "Caio", instrument: .bass)
        let subject = try XCTUnwrap(JamReportSubject.part(part, of: subjectSong(), viewerId: "me"))
        XCTAssertEqual(subject.authorId, "caio")
        XCTAssertEqual(subject.profile.displayName, "Caio")
        XCTAssertNil(JamReportSubject.part(part, of: subjectSong(), viewerId: "caio"))
        XCTAssertNotNil(JamReportSubject.part(part, of: subjectSong(author: "me"), viewerId: "me"), "a part on MY song")
    }

    func testASongAndItsPartAreDifferentTargets() throws {
        let part = JamTrack(id: reportTrack, songId: reportSong, authorId: "bia")
        let song = try XCTUnwrap(JamReportSubject.song(subjectSong(), viewerId: "me"))
        let track = try XCTUnwrap(JamReportSubject.part(part, of: subjectSong(), viewerId: "me"))
        XCTAssertNotEqual(ReportTarget.jam(song).id, ReportTarget.jam(track).id)
        XCTAssertFalse(track.detailsHeader.hasPrefix(song.detailsHeader))
    }

    func testTheDetailsNameAndLinkTheSongAndFitTheServersLimit() throws {
        let subject = try XCTUnwrap(JamReportSubject.song(subjectSong(), viewerId: "me"))
        XCTAssertEqual(
            subject.details(words: "stolen"),
            "Jam: \"Lua cheia\"\nhttps://pqp.gg/app/server/s1/channel/c1/song/\(reportSong)\n\nstolen"
        )
        XCTAssertEqual(subject.details(words: nil), subject.detailsHeader)
        let words = JamReportSubject.cut(String(repeating: "👩‍👩‍👧", count: 500), to: subject.wordsLimit)
        XCTAssertLessThanOrEqual(subject.details(words: words).utf16.count, 1000)
        XCTAssertTrue(words.allSatisfy { $0 == "👩‍👩‍👧" }, "no character is split")
    }
}

final class JamReportSendTests: XCTestCase {
    private struct Token: TokenProviding {
        func currentToken() async -> String? { "t" }
        func refreshedToken() async -> TokenRefresh { .token("t") }
    }

    override func tearDown() { JamReportStub.answers = [] }

    /// Runs one report against the answers given in order.
    private func send(_ answers: [(Int, String)], part: Bool = false) async throws -> (JamReportOutcome, [JamReportStub.Sent]) {
        JamReportStub.answers = answers
        JamReportStub.sent = []
        let api = APIClient(tokenProvider: Token(), protocolClasses: [JamReportStub.self])
        let track = JamTrack(id: reportTrack, songId: reportSong, authorId: "bia", authorName: "Bia")
        let target: JamReportSubject? = part
            ? .part(track, of: subjectSong(), viewerId: "me") : .song(subjectSong(), viewerId: "me")
        let subject = try XCTUnwrap(target)
        let outcome = try await api.reportJam(subject, reason: "spam", details: "words")
        return (outcome, JamReportStub.sent)
    }

    private func report(_ details: String) throws -> String {
        let data = try JSONSerialization.data(withJSONObject: ["report": ["id": "1", "details": details]])
        return String(decoding: data, as: UTF8.self)
    }

    func testAPublicSongGoesToThePublicDoorAndNowhereElse() async throws {
        let (outcome, sent) = try await send([(201, #"{"duplicate":false}"#)], part: true)
        XCTAssertEqual(outcome, .filed)
        XCTAssertEqual(sent.map(\.path), ["/api/jam-public/reports"])
        XCTAssertEqual(sent[0].json["songId"] as? String, reportSong)
        XCTAssertEqual(sent[0].json["trackId"] as? String, reportTrack)
        XCTAssertEqual(sent[0].json["details"] as? String, "words", "the server names the song itself")
    }

    func testAChannelSongIsAReportAboutItsAuthorInThatServer() async throws {
        let header = try XCTUnwrap(JamReportSubject.song(subjectSong(), viewerId: "me")).detailsHeader
        for refusal in [404, 403] {
            let (outcome, sent) = try await send([(refusal, "{}"), (201, try report(header + "\n\nwords"))])
            XCTAssertEqual(outcome, .filed)
            XCTAssertEqual(sent.map(\.path), ["/api/jam-public/reports", "/api/reports"])
            XCTAssertEqual(sent[1].json["subjectType"] as? String, "user")
            XCTAssertEqual(sent[1].json["userId"] as? String, "bia")
            XCTAssertEqual(sent[1].json["serverId"] as? String, "s1")
            XCTAssertEqual(sent[1].json["details"] as? String, header + "\n\nwords")
        }
    }

    func testAnOlderOpenReportAboutAnotherSongIsNotCalledSent() async throws {
        let (outcome, _) = try await send([(404, "{}"), (200, try report("Jam: \"Outra\"\nhttps://pqp.gg/x"))])
        XCTAssertEqual(outcome, .alreadyOpen)
    }

    func testAnAuthorWhoLeftIsTriedWithoutTheServerAndThenSaidToBeOutOfReach() async throws {
        let (outcome, sent) = try await send([(404, "{}"), (404, "{}"), (404, "{}")])
        XCTAssertEqual(outcome, .unreachable)
        XCTAssertEqual(sent.count, 3)
        XCTAssertNil(sent[2].json["serverId"] as? String)
    }

    func testAnyOtherFailureIsAnErrorAndFilesNothingElse() async throws {
        do {
            _ = try await send([(500, #"{"error":"x"}"#)])
            XCTFail("a failed send is not an outcome")
        } catch {}
        XCTAssertEqual(JamReportStub.sent.count, 1)
    }
}

/// Answers from a list, in order, and keeps what was asked.
final class JamReportStub: URLProtocol, @unchecked Sendable {
    struct Sent { let path: String; let json: [String: Any] }
    nonisolated(unsafe) static var answers: [(Int, String)] = []
    nonisolated(unsafe) static var sent: [Sent] = []

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        var data = request.httpBody ?? Data()
        if data.isEmpty, let stream = request.httpBodyStream {
            stream.open()
            var buffer = [UInt8](repeating: 0, count: 4096)
            while case let read = stream.read(&buffer, maxLength: buffer.count), read > 0 {
                data.append(buffer, count: read)
            }
            stream.close()
        }
        let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        Self.sent.append(Sent(path: request.url?.path ?? "", json: json))
        let (status, body) = Self.answers.isEmpty ? (500, "{}") : Self.answers.removeFirst()
        let response = HTTPURLResponse(
            url: request.url!, statusCode: status, httpVersion: nil,
            headerFields: ["Content-Type": "application/json"]
        )!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}
