import SwiftUI
import XCTest
@testable import pqp

/// A transcript row is drawn again only when `MessageRow.==` says it changed.
/// A difference that `==` misses is a row that shows old words until somebody
/// scrolls it away, so what `==` covers is pinned here.
@MainActor
final class MessageRowEqualityTests: XCTestCase {
    private static func message(_ extra: [String: Any] = [:]) throws -> Message {
        var json: [String: Any] = [
            "id": "m1", "channelId": "c1", "authorId": "u1", "authorName": "Ana",
            "body": "oi", "createdAt": "2026-12-27T12:00:00.000Z",
        ]
        json.merge(extra) { _, new in new }
        return try Coding.decoder.decode(Message.self, from: JSONSerialization.data(withJSONObject: json))
    }

    private let actions = MessageRowActions()

    private func row(
        _ message: Message, grouped: Bool = false, originalPoster: Bool = false
    ) -> MessageRow {
        MessageRow(message: message, isGrouped: grouped, isOriginalPoster: originalPoster, actions: actions)
    }

    /// Anything stored on the row that is not in `==` and not watched by SwiftUI
    /// would be left stale. New input from the screen goes in
    /// `MessageRowContent`; then update this list.
    func testEveryStoredPropertyIsAccountedFor() throws {
        // A property wrapper's storage is named with leading underscores, how
        // many depending on the toolchain.
        let labels = Mirror(reflecting: row(try Self.message())).children
            .compactMap { $0.label.map { String($0.drop { $0 == "_" }) } }
            .sorted()
        XCTAssertEqual(labels, ["actions", "bauState", "content", "look", "session"])
    }

    func testTheSameInputsAreEqual() throws {
        XCTAssertTrue(row(try Self.message()) == row(try Self.message()))
    }

    func testWhatTheScreenDecidesIsCompared() throws {
        let message = try Self.message()
        XCTAssertFalse(row(message) == row(message, grouped: true))
        XCTAssertFalse(row(message) == row(message, originalPoster: true))
        XCTAssertFalse(
            row(message) == MessageRow(message: message, isGrouped: false, actions: MessageRowActions())
        )
    }

    func testEveryChangeToTheMessageIsSeen() throws {
        let before = try Self.message()
        let changes: [(String, (inout Message) -> Void)] = [
            ("edited body", { $0.body = "tchau" }),
            ("edited mark", { $0.editedAt = Date() }),
            ("reaction", { $0.reactions = [MessageReaction(emoji: "👍", count: 1, me: false)] }),
            ("blocked", { $0.blocked = true }),
            ("pinned", { $0.pinnedAt = Date() }),
            ("send state", { $0.isPending = true }),
            ("send failure", { $0.sendFailure = .unanswered }),
        ]
        for (name, change) in changes {
            var after = before
            change(&after)
            XCTAssertFalse(row(before) == row(after), name)
        }
    }

    func testWhoReactedIsSeenAtTheSameCount() throws {
        var first = try Self.message()
        var second = first
        first.reactions = [
            MessageReaction(emoji: "👍", count: 1, me: false, users: [ReactionUser(id: "a", displayName: "A")])
        ]
        second.reactions = [
            MessageReaction(emoji: "👍", count: 1, me: false, users: [ReactionUser(id: "b", displayName: "B")])
        ]
        XCTAssertFalse(row(first) == row(second))
    }

    func testAuthorAndReplyChangesAreSeen() throws {
        let before = row(try Self.message())
        XCTAssertFalse(before == row(try Self.message(["authorName": "Ana B"])))
        XCTAssertFalse(before == row(try Self.message(["authorAvatarUrl": "https://example.com/a.png"])))
        let reply: [String: Any] = ["id": "m0", "authorName": "Bia", "excerpt": "antes", "deleted": false]
        var deleted = reply
        deleted["deleted"] = true
        XCTAssertFalse(before == row(try Self.message(["replyTo": reply])))
        XCTAssertFalse(row(try Self.message(["replyTo": reply])) == row(try Self.message(["replyTo": deleted])))
    }

    /// A thread chip says how long ago its last reply was, so its row is redrawn
    /// by the first change on screen after the minute turns. Other rows are not.
    func testOnlyARowWithAThreadFollowsTheClock() throws {
        let plain = try Self.message()
        let threaded = try Self.message(["thread": [
            "channelId": "t1", "parentChannelId": "c1", "rootMessageId": "m1", "name": "papo",
            "replyCount": 2, "lastActivityAt": "2026-12-27T12:00:00.000Z",
            "createdAt": "2026-12-27T12:00:00.000Z", "archived": false,
        ] as [String: Any]])
        XCTAssertNotNil(threaded.thread)
        let now = Date(timeIntervalSinceReferenceDate: 600)
        func content(_ message: Message, at date: Date) -> MessageRowContent {
            MessageRowContent(message: message, isGrouped: false, now: date)
        }
        XCTAssertEqual(content(plain, at: now), content(plain, at: now.addingTimeInterval(3600)))
        XCTAssertEqual(content(threaded, at: now), content(threaded, at: now.addingTimeInterval(59)))
        XCTAssertNotEqual(content(threaded, at: now), content(threaded, at: now.addingTimeInterval(60)))
    }
}
