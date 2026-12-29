import XCTest
@testable import pqp

/// Messages sent on a connection that died are sent again, once each and in
/// order, and one that cannot go keeps its text.
@MainActor
final class OutboxTests: XCTestCase {
    private var wire: [OutgoingMessage] = []
    private var connected = true
    private var clock = Date(timeIntervalSince1970: 1_800_000_000)
    private var account: String? = "a"

    private func makeOutbox() -> Outbox {
        Outbox(
            currentUserId: { [unowned self] in account },
            appIsActive: { true },
            now: { [unowned self] in clock },
            write: { [unowned self] message in
                guard connected else { return false }
                wire.append(message)
                return true
            }
        )
    }

    private func author(_ id: String = "a") throws -> CurrentUser {
        try Coding.decoder.decode(
            CurrentUser.self, from: Data(#"{"id":"\#(id)","clerkId":"ck","displayName":"Ana"}"#.utf8)
        )
    }

    private func send(
        _ body: String, on outbox: Outbox, channel: String = "c",
        reply: String? = nil, attachments: [String] = []
    ) async throws {
        let message = OutgoingMessage(
            channelId: channel, body: body, replyToId: reply, attachmentIds: attachments, nonce: "n-\(body)"
        )
        var row = Message(pendingBody: body, channelId: channel, author: try author())
        row.pendingNonce = message.nonce
        outbox.send(message, row: row)
        await breathe()
    }

    /// Lets the write tasks run.
    private func breathe() async {
        for _ in 0..<20 { await Task.yield() }
    }

    private func stored(_ body: String, id: String? = nil, at: String = "2026-08-01T10:00:00.000Z") throws -> Message {
        try Coding.decoder.decode(Message.self, from: Data("""
        {"id":"\(id ?? "m-\(body)")","channelId":"c","authorId":"a","authorName":"Ana","body":"\(body)","createdAt":"\(at)"}
        """.utf8))
    }

    private func answer(_ body: String, on outbox: Outbox) async throws {
        outbox.apply(.messageCreated(try stored(body), nonce: "n-\(body)"))
        await breathe()
    }

    private func refuse(_ body: String, _ reason: String, wait: Int? = nil, on outbox: Outbox) async {
        outbox.apply(.messageRejected(MessageRejection(
            channelId: "c", nonce: "n-\(body)", reason: reason, retryAfterMs: wait
        )))
        await breathe()
    }

    // MARK: - Sending again

    func testAConfirmedMessageIsNotSentAgain() async throws {
        let outbox = makeOutbox()
        try await send("one", on: outbox)
        try await answer("one", on: outbox)
        outbox.apply(.ready)
        await breathe()
        XCTAssertEqual(wire.map(\.body), ["one"])
        XCTAssertTrue(outbox.entries.isEmpty)
    }

    /// Three messages into a dead connection, then a new one: each goes again
    /// with the nonce it had, and the next waits for the one before it.
    func testUnansweredMessagesGoAgainInOrderOneAtATime() async throws {
        let outbox = makeOutbox()
        for body in ["one", "two", "three"] { try await send(body, on: outbox) }
        wire = []

        outbox.apply(.ready)
        await breathe()
        XCTAssertEqual(wire.map(\.body), ["one"])
        try await answer("one", on: outbox)
        XCTAssertEqual(wire.map(\.body), ["one", "two"])
        // Typed while the queue drains: behind it, not through it.
        try await send("four", on: outbox)
        XCTAssertEqual(wire.map(\.body), ["one", "two"])
        try await answer("two", on: outbox)
        try await answer("three", on: outbox)
        XCTAssertEqual(wire.map(\.body), ["one", "two", "three", "four"])
        XCTAssertEqual(wire.map(\.nonce), ["n-one", "n-two", "n-three", "n-four"])
    }

    func testTheWholeFrameIsSentAgain() async throws {
        let outbox = makeOutbox()
        try await send("look", on: outbox, reply: "m0", attachments: ["f1", "f2"])
        outbox.apply(.ready)
        await breathe()
        guard wire.count == 2 else { return XCTFail("sent \(wire.count) times") }
        XCTAssertEqual(wire[0], wire[1])
        XCTAssertEqual(wire[1].frame["replyToId"] as? String, "m0")
        XCTAssertEqual(wire[1].frame["attachmentIds"] as? [String], ["f1", "f2"])
    }

    func testWhatIsTypedWhileOfflineLeavesInOrderOnTheNextConnection() async throws {
        let outbox = makeOutbox()
        connected = false
        try await send("one", on: outbox)
        try await send("two", on: outbox)
        XCTAssertTrue(wire.isEmpty)
        connected = true
        outbox.apply(.ready)
        await breathe()
        try await answer("one", on: outbox)
        XCTAssertEqual(wire.map(\.body), ["one", "two"])
    }

    /// A second drop in the middle of the queue starts it over from what is
    /// still unanswered.
    func testASecondDropContinuesFromTheFirstUnanswered() async throws {
        let outbox = makeOutbox()
        for body in ["one", "two"] { try await send(body, on: outbox) }
        outbox.apply(.ready)
        await breathe()
        try await answer("one", on: outbox)
        wire = []
        outbox.apply(.ready)
        await breathe()
        XCTAssertEqual(wire.map(\.body), ["two"])
    }

    /// Two quick messages on a working connection: the second does not overtake
    /// a first whose write is slow.
    func testQuickMessagesLeaveInOrder() async throws {
        var release: CheckedContinuation<Void, Never>?
        let outbox = Outbox(
            currentUserId: { "a" }, appIsActive: { true },
            write: { [unowned self] message in
                if message.body == "one" { await withCheckedContinuation { release = $0 } }
                wire.append(message)
                return true
            }
        )
        try await send("one", on: outbox)
        try await send("two", on: outbox)
        XCTAssertTrue(wire.isEmpty)
        // A slow write holds its own channel only.
        try await send("elsewhere", on: outbox, channel: "d")
        XCTAssertEqual(wire.map(\.body), ["elsewhere"])
        release?.resume()
        await breathe()
        XCTAssertEqual(wire.map(\.body), ["elsewhere", "one", "two"])
    }

    func testChannelsDoNotWaitForEachOther() async throws {
        let outbox = makeOutbox()
        try await send("here", on: outbox, channel: "c")
        try await send("there", on: outbox, channel: "d")
        wire = []
        outbox.apply(.ready)
        await breathe()
        XCTAssertEqual(Set(wire.map(\.body)), ["here", "there"])
    }

    // MARK: - Refusals

    func testARefusalIsNotSentAgain() async throws {
        for reason in ["no-access", "cannot-send", "undeliverable", "automod", "locked"] {
            wire = []
            let outbox = makeOutbox()
            outbox.attach(key: "s", channelId: "c") { _, _ in }
            try await send("no", on: outbox)
            await refuse("no", reason, on: outbox)
            outbox.apply(.ready)
            await breathe()
            XCTAssertEqual(wire.count, 1, reason)
            // With the screen open the text went back to the composer.
            XCTAssertTrue(outbox.entries.isEmpty, reason)
        }
    }

    func testARefusedResendKeepsItsTextAndLetsTheNextOneGo() async throws {
        let outbox = makeOutbox()
        var marked: [String: SendFailure?] = [:]
        outbox.attach(key: "s", channelId: "c") { marked[$0] = $1 }
        for body in ["one", "two"] { try await send(body, on: outbox) }
        outbox.apply(.ready)
        await breathe()
        wire = []
        await refuse("one", "no-access", on: outbox)

        let expected = SendFailure.refused(ChatModel.rejectionCopy(for: "no-access"))
        XCTAssertEqual(outbox.entry(nonce: "n-one")?.failure, expected)
        XCTAssertEqual(marked["n-one"], expected)
        XCTAssertEqual(wire.map(\.body), ["two"])
        outbox.apply(.ready)
        await breathe()
        XCTAssertFalse(wire.contains { $0.body == "one" })
    }

    /// Nobody was looking: the text cannot go to a composer that is not there.
    func testARefusalAfterLeavingTheChannelKeepsTheText() async throws {
        let outbox = makeOutbox()
        try await send("bye", on: outbox)
        await refuse("bye", "cannot-send", on: outbox)
        XCTAssertEqual(outbox.unsent(in: "c").map(\.row.body), ["bye"])
        XCTAssertNotNil(outbox.unsent(in: "c").first?.failure)
    }

    /// Our own burst of resends may meet the send limit. That is "not now".
    func testAResendToldToWaitGoesAgainAfterTheWait() async throws {
        let outbox = makeOutbox()
        try await send("one", on: outbox)
        try await send("two", on: outbox)
        outbox.apply(.ready)
        await breathe()
        wire = []
        await refuse("one", "rate-limited", wait: 2000, on: outbox)
        outbox.tickOnce()
        await breathe()
        XCTAssertTrue(wire.isEmpty)
        // A new connection does not shorten the wait.
        outbox.apply(.ready)
        await breathe()
        XCTAssertTrue(wire.isEmpty)
        clock += 3
        outbox.tickOnce()
        await breathe()
        XCTAssertEqual(wire.map(\.body), ["one"])
    }

    func testATimeOutMarksWhatWasWaiting() async throws {
        let outbox = makeOutbox()
        try await send("one", on: outbox)
        outbox.apply(.sanctionNotice(SanctionNotice(
            sanction: "timeout", serverId: "s", channelId: "c",
            expiresAt: clock, reason: nil, message: "timed out"
        )))
        XCTAssertNotNil(outbox.entry(nonce: "n-one")?.failure)
    }

    // MARK: - Giving up, trying again

    func testAnOldMessageIsKeptButNotSentByItself() async throws {
        let outbox = makeOutbox()
        try await send("lunch?", on: outbox)
        wire = []
        clock += Outbox.maxAge + 1
        outbox.apply(.ready)
        await breathe()
        XCTAssertTrue(wire.isEmpty)
        XCTAssertEqual(outbox.entry(nonce: "n-lunch?")?.failure, .unanswered)

        outbox.retry(nonce: "n-lunch?")
        await breathe()
        XCTAssertEqual(wire.map(\.nonce), ["n-lunch?"])
        XCTAssertNil(outbox.entry(nonce: "n-lunch?")?.failure)
    }

    func testALiveConnectionThatNeverAnswersEndsInARetry() async throws {
        let outbox = makeOutbox()
        try await send("hm", on: outbox)
        for _ in 1..<Outbox.maxQuietTicks { outbox.tickOnce() }
        XCTAssertNil(outbox.entry(nonce: "n-hm")?.failure)
        outbox.tickOnce()
        XCTAssertEqual(outbox.entry(nonce: "n-hm")?.failure, .unanswered)
        // It had arrived all along.
        try await answer("hm", on: outbox)
        XCTAssertTrue(outbox.entries.isEmpty)
    }

    func testDiscardedMessagesAreGone() async throws {
        let outbox = makeOutbox()
        try await send("never mind", on: outbox)
        outbox.discard(nonce: "n-never mind")
        wire = []
        outbox.apply(.ready)
        await breathe()
        XCTAssertTrue(wire.isEmpty)
    }

    /// The row's own copy of a photo lives exactly as long as the message waits.
    func testAPhotoKeepsItsPictureUntilTheMessageIsGone() async throws {
        let outbox = makeOutbox()
        for (index, end) in ["answered", "discarded", "signed out"].enumerated() {
            let item = PendingAttachment(
                filename: "photo.jpg", contentType: "image/jpeg", data: Data([1, 2, 3]), width: 4, height: 3
            )
            let shown = await UnsentMedia.keep(item, as: "photo-\(index)")
            let message = OutgoingMessage(channelId: "c", body: "", attachmentIds: [shown.id], nonce: "n-\(end)")
            var row = Message(pendingBody: "", channelId: "c", author: try author())
            row.pendingNonce = message.nonce
            row.attachments = [shown]
            outbox.send(message, row: row)
            outbox.apply(.ready)
            await breathe()

            XCTAssertEqual(outbox.unsent(in: "c").first?.row.attachments, [shown])
            let file = try XCTUnwrap(URL(string: shown.url))
            XCTAssertEqual(try Data(contentsOf: file), item.data)
            switch index {
            case 0: try await answer(end, on: outbox)
            case 1: outbox.discard(nonce: message.nonce)
            default: outbox.clear()
            }
            XCTAssertFalse(FileManager.default.fileExists(atPath: file.path), end)
        }
    }

    /// Reply, edit, react and thread need the server's message.
    func testTheMenuOffersOnlyWhatWorksOnAnUnsentMessage() throws {
        var text = Message(pendingBody: "hi", channelId: "c", author: try author())
        var photo = Message(pendingBody: "", channelId: "c", author: try author())
        XCTAssertEqual(UnsentAction.offered(for: text), [.copy])
        XCTAssertEqual(UnsentAction.offered(for: photo), [])
        text.sendFailure = .unanswered
        photo.sendFailure = .unanswered
        XCTAssertEqual(UnsentAction.offered(for: text), [.retry, .copy, .discard])
        XCTAssertEqual(UnsentAction.offered(for: photo), [.retry, .discard])
    }

    // MARK: - Accounts

    func testSigningOutForgetsEverything() async throws {
        let outbox = makeOutbox()
        try await send("mine", on: outbox)
        wire = []
        outbox.clear()
        account = "b"
        outbox.apply(.ready)
        await breathe()
        XCTAssertTrue(wire.isEmpty)
        // An upload that finishes after the switch belongs to nobody here.
        try await send("late", on: outbox)
        XCTAssertTrue(wire.isEmpty)
        XCTAssertTrue(outbox.entries.isEmpty)
    }

    // MARK: - The transcript

    /// A message confirmed after a gap goes behind what was said meanwhile.
    func testTheConfirmedRowMovesBehindOlderMessages() throws {
        var mine = Message(pendingBody: "mine", channelId: "c", author: try author())
        mine.pendingNonce = "n"
        var next = mine
        next.pendingNonce = "n2"
        var rows = [
            try stored("before", at: "2026-08-01T10:00:00.000Z"), mine,
            try stored("theirs", at: "2026-08-01T10:01:00.000Z"), next,
        ]
        ChatModel.confirm(try stored("mine", at: "2026-08-01T10:02:00.000Z"), at: 1, in: &rows)
        XCTAssertEqual(rows.map(\.body), ["before", "theirs", "mine", "mine"])
        XCTAssertFalse(rows[2].isPending)
        XCTAssertTrue(rows[3].isPending)
    }

    /// The common case does not move.
    func testTheConfirmedRowStaysWhenNothingOlderFollows() throws {
        var mine = Message(pendingBody: "mine", channelId: "c", author: try author())
        mine.pendingNonce = "n"
        var rows = [mine, try stored("later", at: "2026-08-01T10:05:00.000Z")]
        ChatModel.confirm(try stored("mine", at: "2026-08-01T10:02:00.000Z"), at: 0, in: &rows)
        XCTAssertEqual(rows.map(\.body), ["mine", "later"])
    }
}
