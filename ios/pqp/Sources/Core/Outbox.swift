import Foundation

/// One `message-create`, whole: everything needed to put the same message on
/// the wire a second time. The nonce is made here, once, because it is what
/// makes a second time safe: the server stores a nonce once per author and
/// channel and answers a copy with the message it already has.
struct OutgoingMessage: Equatable, Sendable {
    let channelId: String
    let body: String
    var replyToId: String? = nil
    var attachmentIds: [String] = []
    let nonce: String

    init(
        channelId: String, body: String, replyToId: String? = nil,
        attachmentIds: [String] = [], nonce: String = UUID().uuidString
    ) {
        self.channelId = channelId
        self.body = body
        self.replyToId = replyToId
        self.attachmentIds = attachmentIds
        self.nonce = nonce
    }

    var frame: [String: Any] {
        var frame: [String: Any] = [
            "type": "message-create",
            "channelId": channelId,
            "body": body,
            "nonce": nonce,
        ]
        if let replyToId { frame["replyToId"] = replyToId }
        if !attachmentIds.isEmpty { frame["attachmentIds"] = attachmentIds }
        return frame
    }
}

/// Why a row of ours is not going out by itself any more.
enum SendFailure: Hashable, Sendable {
    /// Nobody answered for as long as it is worth waiting.
    case unanswered
    /// The server said no. The text is what to tell the person.
    case refused(String)
}

/// Messages on their way out, kept until the server answers for them.
///
/// A send is a socket frame with no ack, and a connection that died silently
/// accepts frames for up to a minute. Those messages used to be lost. Here the
/// whole frame is held until its nonce comes back (stored) or is refused, and
/// everything unanswered is sent again when a new connection is ready.
///
/// It belongs to the session, not to a screen, so leaving the channel does not
/// lose what is still unsent. In memory only: a killed app loses it.
@MainActor
final class Outbox {
    struct Entry {
        enum Phase: Equatable { case waiting, sent, failed(SendFailure) }
        let message: OutgoingMessage
        /// The optimistic row, so a reopened channel can draw it again.
        let row: Message
        /// When the person sent it, or last asked to try again.
        var since: Date
        var phase: Phase = .waiting
        /// Being sent again, so one at a time: the next leaves when this one is
        /// answered. That keeps the order and stays inside the send budget.
        var isReplay = false
        /// Tells the result of an old write from the current one.
        var attempt = 0
        var quietTicks = 0
        /// A replay the server asked to wait.
        var notBefore: Date?

        var isFailed: Bool { if case .failed = phase { true } else { false } }
        var failure: SendFailure? { if case .failed(let why) = phase { why } else { nil } }
    }

    private struct Screen {
        let channelId: String
        let changed: (_ nonce: String, _ failure: SendFailure?) -> Void
    }

    /// Older than this, a message is not sent by itself: it would arrive in a
    /// conversation that has moved on. The row stays and offers "Try again".
    static let maxAge: TimeInterval = 600
    private static let tick: Duration = .seconds(5)
    /// How long a live connection may leave a message unanswered: 75 s. Longer
    /// than the heartbeat needs to notice a dead one, which is the usual reason
    /// and ends in a resend.
    static let maxQuietTicks = 15
    /// "Not now" rather than "no". Only a replay waits these out.
    private static let temporary: Set<String> = ["rate-limited", "slow-mode", "database-unavailable"]

    private(set) var entries: [Entry] = []
    private var screens: [String: Screen] = [:]
    private var ticker: Task<Void, Never>?
    /// The last write of each channel.
    private var lastWrite: [String: Task<Void, Never>] = [:]

    private let write: (OutgoingMessage) async -> Bool
    private let currentUserId: () -> String?
    private let appIsActive: () -> Bool
    private let now: () -> Date

    /// `write` puts one frame on the wire and says whether it left.
    init(
        currentUserId: @escaping () -> String?,
        appIsActive: @escaping () -> Bool,
        now: @escaping () -> Date = Date.init,
        write: @escaping (OutgoingMessage) async -> Bool
    ) {
        self.currentUserId = currentUserId
        self.appIsActive = appIsActive
        self.now = now
        self.write = write
    }

    // MARK: - What the screens do

    func send(_ message: OutgoingMessage, row: Message) {
        // An upload can outlive the account that started it.
        guard row.authorId == currentUserId() else {
            UnsentMedia.drop(row.attachments)
            return
        }
        entries.append(Entry(message: message, row: row, since: now()))
        startTicking()
        pump()
    }

    func retry(nonce: String) {
        guard let index = index(of: nonce), entries[index].isFailed else { return }
        var entry = entries.remove(at: index)
        entry.phase = .waiting
        entry.isReplay = true
        entry.since = now()
        entry.quietTicks = 0
        entry.notBefore = nil
        // Behind whatever was sent since, which is also where it will land.
        entries.append(entry)
        tell(nonce, nil)
        startTicking()
        pump()
    }

    func discard(nonce: String) {
        guard let index = index(of: nonce) else { return }
        forget(at: index)
        pump()
    }

    private func forget(at index: Int) {
        UnsentMedia.drop(entries.remove(at: index).row.attachments)
    }

    func entry(nonce: String) -> Entry? { index(of: nonce).map { entries[$0] } }

    /// What a channel's transcript has to draw besides what the server has.
    func unsent(in channelId: String) -> [Entry] {
        entries.filter { $0.message.channelId == channelId }
    }

    func attach(key: String, channelId: String, changed: @escaping (String, SendFailure?) -> Void) {
        screens[key] = Screen(channelId: channelId, changed: changed)
    }

    func detach(key: String) { screens[key] = nil }

    /// Waits until nothing in the channel is on its way out, or `limit` passes.
    func settle(channelId: String, limit: Duration = .seconds(2)) async {
        let deadline = ContinuousClock.now + limit
        while ContinuousClock.now < deadline, entries.contains(where: {
            $0.message.channelId == channelId && !$0.isFailed && $0.notBefore == nil
        }) {
            try? await Task.sleep(for: .milliseconds(50))
        }
    }

    /// Sign-out: the next account must neither see nor send these.
    func clear() {
        for entry in entries { UnsentMedia.drop(entry.row.attachments) }
        entries = []
        lastWrite = [:]
        ticker?.cancel()
        ticker = nil
    }

    // MARK: - What the connection says

    /// Runs before any screen reads the same event.
    func apply(_ event: RealtimeEvent) {
        switch event {
        case .ready:
            connectionReady()
        case .messageCreated(_, let nonce):
            // Stored, whatever this side thought of it.
            if let nonce { discard(nonce: nonce) }
        case .messageRejected(let rejection):
            refused(rejection)
        case .sanctionNotice(let notice):
            // The answer to a send from somebody in a time-out. It names no
            // message, and nothing else in that channel would get through.
            for entry in unsent(in: notice.channelId) where !entry.isFailed {
                fail(entry.message.nonce, .refused(ChatModel.rejectionCopy(for: "")))
            }
        default:
            break
        }
    }

    private func connectionReady() {
        for entry in entries where !entry.isFailed {
            let nonce = entry.message.nonce
            guard now().timeIntervalSince(entry.since) < Self.maxAge else {
                fail(nonce, .unanswered)
                continue
            }
            guard let index = index(of: nonce) else { continue }
            entries[index].phase = .waiting
            entries[index].isReplay = true
            entries[index].quietTicks = 0
            // `notBefore` stays: a new connection does not shorten a wait the
            // server asked for.
        }
        pump()
    }

    private func refused(_ rejection: MessageRejection) {
        guard let nonce = rejection.nonce, let index = index(of: nonce) else { return }
        let entry = entries[index]
        if entry.isReplay, Self.temporary.contains(rejection.reason) {
            let wait = max(1, Double(rejection.retryAfterMs ?? 5000) / 1000)
            let until = now().addingTimeInterval(wait)
            if until.timeIntervalSince(entry.since) < Self.maxAge {
                entries[index].phase = .waiting
                entries[index].notBefore = until
                Task { [weak self] in
                    try? await Task.sleep(for: .seconds(wait))
                    self?.pump()
                }
                return
            }
        }
        // A first refusal with the screen open is handed back to the composer
        // by `ChatModel`. Otherwise the composer is gone, or has moved on: the
        // row stays, with its text.
        let onScreen = screens.values.contains { $0.channelId == rejection.channelId }
        if entry.isReplay || !onScreen {
            fail(nonce, .refused(rejection.automodMessage ?? ChatModel.rejectionCopy(for: rejection.reason)))
        } else {
            forget(at: index)
        }
        pump()
    }

    // MARK: - Sending

    private func pump() {
        // Channels do not wait for each other.
        var held: Set<String> = []
        for entry in entries where !entry.isFailed {
            let channelId = entry.message.channelId
            if !held.contains(channelId), entry.phase == .waiting,
               entry.notBefore.map({ $0 <= now() }) ?? true {
                put(entry.message)
            } else if entry.phase == .waiting {
                held.insert(channelId)
            }
            if entry.isReplay { held.insert(channelId) }
        }
    }

    private func put(_ message: OutgoingMessage) {
        guard let index = index(of: message.nonce) else { return }
        entries[index].phase = .sent
        entries[index].notBefore = nil
        entries[index].quietTicks = 0
        entries[index].attempt += 1
        let attempt = entries[index].attempt
        // One write at a time per channel, so two quick messages leave in order.
        let previous = lastWrite[message.channelId]
        lastWrite[message.channelId] = Task {
            await previous?.value
            guard entry(nonce: message.nonce)?.attempt == attempt else { return }
            let left = await write(message)
            // It never left, so it waits for the next connection, and what was
            // typed after it waits behind it.
            guard !left, let index = self.index(of: message.nonce),
                  entries[index].attempt == attempt, entries[index].phase == .sent else { return }
            entries[index].phase = .waiting
            entries[index].isReplay = true
        }
    }

    private func fail(_ nonce: String, _ why: SendFailure) {
        guard let index = index(of: nonce) else { return }
        entries[index].phase = .failed(why)
        tell(nonce, why)
    }

    private func tell(_ nonce: String, _ failure: SendFailure?) {
        guard let channelId = entry(nonce: nonce)?.message.channelId else { return }
        for screen in screens.values where screen.channelId == channelId {
            screen.changed(nonce, failure)
        }
    }

    private func index(of nonce: String) -> Int? {
        entries.firstIndex { $0.message.nonce == nonce }
    }

    // MARK: - Giving up

    private func startTicking() {
        guard ticker == nil else { return }
        ticker = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: Self.tick)
                guard !Task.isCancelled, let self else { return }
                guard self.tickOnce() else {
                    self.ticker = nil
                    return
                }
            }
        }
    }

    /// False when there is nothing left to watch. Counted in ticks, not by the
    /// clock: the clock runs while the app is suspended, and coming back must
    /// end in a resend rather than in "not sent".
    @discardableResult
    func tickOnce() -> Bool {
        guard appIsActive() else { return true }
        for entry in entries where !entry.isFailed {
            guard let index = index(of: entry.message.nonce) else { continue }
            if entry.phase == .sent { entries[index].quietTicks += 1 }
            if entries[index].quietTicks >= Self.maxQuietTicks
                || now().timeIntervalSince(entry.since) >= Self.maxAge {
                fail(entry.message.nonce, .unanswered)
            }
        }
        pump()
        return entries.contains { !$0.isFailed }
    }
}
