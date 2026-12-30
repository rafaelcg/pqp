import Foundation
import Observation
import UIKit

@MainActor
@Observable
final class ChatModel {
    private(set) var messages: [Message] = []
    private(set) var isLoading = false
    private(set) var isSending = false
    private(set) var hasMore = false
    private(set) var typingNames: [String: Date] = [:]
    /// Server bots at work in this channel, by user id, oldest first on screen.
    /// Empty (and never touched) in a channel with no bot.
    private(set) var botWork: [String: BotWork] = [:]
    /// A bot's "I did not answer you", shown above the composer until it is
    /// dismissed, the bot speaks, or its retry time passes. Only this member
    /// ever receives one.
    var botNotice: BotNotice?
    var draft = ""
    var error: String?

    /// Slow mode, as the composer sees it. `slowmodeSeconds` is the channel's
    /// setting; `slowModeRemaining` is the seconds left on the current hold,
    /// ticked down by `slowModeTicker` so a view can bind a countdown to it.
    /// Zero means nothing is held.
    ///
    /// A hold starts in two places, both the web's rule: after this client's
    /// own send lands in the transcript, for the channel's interval (so the
    /// composer says "wait" before the server has to), and on a `slow-mode`
    /// refusal, for the `retryAfterMs` the server named. Managers skip it:
    /// the server waives slow mode for MANAGE_MESSAGES, and a countdown the
    /// server would not enforce is a lie.
    private(set) var slowmodeSeconds = 0
    private(set) var slowModeRemaining = 0
    private var bypassesSlowMode = false
    private var slowModeHeldUntil: Date?
    private var slowModeTicker: Task<Void, Never>?
    var isHeldBySlowMode: Bool { slowModeRemaining > 0 }

    /// Chamar a atenção. `freshNudges` goes up by one for each fresh nudge
    /// from somebody else that lands in this conversation: the screen watches
    /// it to shake (or pulse its border under Reduce Motion) and buzz.
    private(set) var freshNudges = 0
    /// The short line a refused nudge leaves above the composer. Clears itself.
    private(set) var nudgeNotice: String?
    /// Until when the button rests after a nudge, the server's own cooldown.
    private(set) var nudgeCooldownUntil: Date?
    /// Who the button would nudge, for the refusal copy.
    var nudgeTargetName = ""
    @ObservationIgnored private var nudgeNoticeTask: Task<Void, Never>?
    @ObservationIgnored private var nudgeCooldownTask: Task<Void, Never>?

    var nudgeResting: Bool {
        guard let nudgeCooldownUntil else { return false }
        return nudgeCooldownUntil > Date()
    }

    /// The message being replied to, shown above the composer until cleared.
    var replyingTo: Message?
    /// A timeout notice addressed to us, shown above the composer for this
    /// channel. The server's `message` field is the whole sentence — rendering
    /// it verbatim is the contract.
    var sanction: SanctionNotice?
    /// The message being edited. Mutually exclusive with `replyingTo` — the
    /// composer can only be doing one job at a time.
    var editing: Message?

    /// Files staged in the composer, not yet sent.
    private(set) var pendingAttachments: [PendingAttachment] = []
    private(set) var attachmentsEnabled = false
    /// Voice notes are on for THIS conversation: storage is configured and the
    /// `voice_notes` flag is on for its server (or globally, for a DM). Read
    /// every time the conversation opens, because an operator flips the flag
    /// with no deploy.
    private(set) var voiceNotesEnabled = false
    /// A recording that did not make it (the upload failed, or the server
    /// refused the message). Kept, file and all, until the person retries or
    /// discards it: five minutes of talking is not something to delete on a
    /// transient network error.
    private(set) var failedVoiceNotes: [HeldVoiceNote] = []
    /// The one the banner offers: the oldest that did not go.
    var failedVoiceNote: HeldVoiceNote? { failedVoiceNotes.first }
    /// Bumped every time the screen closes. A send remembers the epoch it began
    /// in, and one that settles in a LATER epoch (the screen closed, and maybe
    /// reopened, in between) deletes its file instead of keeping it: close has
    /// already removed what the new screen could retry.
    @ObservationIgnored private var voiceEpoch = 0
    /// Notes drawn optimistically and not yet confirmed, by the row's id.
    @ObservationIgnored private var inFlightVoice: [String: HeldVoiceNote] = [:]
    private(set) var gifsEnabled = false
    private var uploader: AttachmentUploader?

    /// Quick reactions offered on long-press. Kept short: a picker with
    /// everything is a different feature, and six covers the common cases.
    static let quickReactions = ["👍", "😂", "🔥", "❤️", "🎉", "👀"]

    /// The scroll view reports this; the model only uses it to decide whether
    /// a new message should pull the view down.
    var isNearBottom = true

    /// What the scroll view follows. The last row's id says that something was
    /// added below; `shift` says the last row is the same but was pushed down,
    /// by rows slipped in above it or by growing itself.
    struct Tail: Equatable {
        let id: String?
        let shift: Int
    }
    var tail: Tail { Tail(id: messages.last?.id, shift: tailShift) }
    private var tailShift = 0

    private var session: SessionStore?
    private var channelId: String?
    private var serverId: String?
    /// The first read of this channel failed, so its page and settings are owed.
    private var openFailed = false
    /// Whether the app is in front. A message that lands while the phone is
    /// locked or the app is behind another one has not been read; test seam.
    var appIsActive: () -> Bool = { UIApplication.shared.applicationState == .active }
    /// How "this conversation is read" is written. Production posts to the
    /// server; a test records the call instead. Test seam.
    var markReadAction: ((String) async -> Void)?
    private var markReadTask: Task<Void, Never>?
    private var markReadAgain = false
    /// Opened in the thread slot (a forum post); `close` gives it back.
    private var joinedAsThread = false
    private var handlerKey = UUID().uuidString
    private var lastTypingSentAt: Date?
    private var typingSweeper: Task<Void, Never>?

    var typingDescription: String {
        let names = typingNames.keys.sorted()
        switch names.count {
        case 0: return ""
        case 1: return String(localized: "\(names[0]) is typing")
        case 2: return String(localized: "\(names[0]) and \(names[1]) are typing")
        default: return String(localized: "Several people are typing")
        }
    }

    /// The bots at work, by name, so rows do not swap places between frames.
    var botWorkRows: [BotWork] {
        botWork.values.sorted { ($0.name, $0.userId) < ($1.name, $1.userId) }
    }

    /// What the transcript draws: every message except those by somebody this
    /// account has blocked. The blocked person's rows stay in `messages` (paging,
    /// pending echoes and the cache all index it) and are dropped only here, so
    /// a block hides what is already loaded AND what arrives a second later, and
    /// an unblock brings it back with no refetch. Reads `session.blocked`, so a
    /// view that calls this redraws when the set changes.
    var visibleMessages: [Message] {
        let blocked = session?.blocked.ids ?? []
        let viewerId = session?.currentUser?.id
        let loaded = session?.blocked.hasLoaded ?? true
        let released = session?.blocked.released ?? []
        return messages.compactMap { message in
            guard !BlockRules.hides(
                message, viewerId: viewerId, blocked: blocked, listLoaded: loaded, released: released
            ) else { return nil }
            var shown = message
            // The blocked person's reactions on everybody else's messages go
            // with them, and the chip's count drops by theirs.
            shown.reactions = BlockRules.reactions(message.reactions, blocked: blocked)
            // Fetched while the person was blocked, so it carries the server's
            // stamp; they were unblocked since, and the row must draw in full
            // rather than as the "hidden" placeholder.
            if message.blocked, released.contains(message.authorId) { shown.blocked = false }
            return shown
        }
    }

    func isGrouped(at index: Int, in rows: [Message]) -> Bool {
        guard index > 0, index < rows.count else { return false }
        let current = rows[index]
        let previous = rows[index - 1]
        guard current.authorId == previous.authorId, !current.isWebhook, !previous.isWebhook else {
            return false
        }
        // Same person, but a long pause restarts the block — otherwise a reply
        // hours later reads as part of the earlier burst.
        return current.createdAt.timeIntervalSince(previous.createdAt) < 300
    }

    /// Whether the message at `index` is the first of its calendar day in the
    /// loaded transcript. The first loaded message always is: the day has to
    /// be named somewhere above it, and the row moves up as history loads.
    func startsDay(at index: Int, in rows: [Message]) -> Bool {
        guard index >= 0, index < rows.count else { return false }
        guard index > 0 else { return true }
        return !DayLabels.isSameDay(rows[index - 1].createdAt, rows[index].createdAt)
    }

    /// Cache first, then network.
    ///
    /// The old shape of this method is what the owner was complaining about:
    /// it joined the socket, then asked for the attachment config, then the GIF
    /// config, and only then — three round trips deep — asked for the messages,
    /// showing a spinner for the whole of it. Every visit to every channel,
    /// including one you left ten seconds ago.
    ///
    /// Now the last page is read off disk and drawn before anything network-
    /// bound starts, and there is no spinner at all when there is something to
    /// draw. The join, the two configs (memoised in `APIClient`, so usually
    /// free) and the refetch then run concurrently instead of in single file.
    func open(
        channelId: String,
        session: SessionStore,
        slowmodeSeconds: Int = 0,
        bypassesSlowMode: Bool = false,
        serverId: String? = nil,
        joinsAsThread: Bool = false
    ) async {
        self.session = session
        self.channelId = channelId
        self.serverId = serverId
        openFailed = false
        self.joinedAsThread = joinsAsThread
        self.slowmodeSeconds = slowmodeSeconds
        self.bypassesSlowMode = bypassesSlowMode
        // "This conversation is on screen", for the one consumer that needs it:
        // a push arriving for the channel you are reading must not banner over
        // it. Reported from here because `channelId` is private and this is the
        // only object that knows.
        session.channelBecameVisible(channelId)

        // Registered before the fetch, so a message that lands mid-flight is
        // applied rather than lost; `reconcile` carries it across the swap.
        session.eventHandlers[handlerKey] = { [weak self] event in
            self?.apply(event)
        }
        session.outbox.attach(key: handlerKey, channelId: channelId) { [weak self] nonce, failure in
            self?.markSend(nonce: nonce, failure: failure)
        }
        uploader = AttachmentUploader(api: session.api)

        if let cached = await session.api.cachedMessages(channelId: channelId) {
            messages = cached.messages
            hasMore = cached.hasMore
        }
        drawUnsent()
        // The spinner is the disruption being complained about. It stays only
        // for a channel this device has genuinely never opened.
        isLoading = messages.isEmpty
        startTypingSweeper()

        // A forum post takes the connection's THREAD slot, so the forum it
        // belongs to keeps the primary one and its list stays live behind it
        // (see `ForumHomeModel`). Everything else is the primary slot.
        async let joined: Void = joinsAsThread
            ? session.realtime.joinThread(channelId: channelId)
            : session.realtime.join(channelId: channelId, owner: handlerKey)
        // Attachments are off entirely unless the deployment configured
        // storage, so the button is hidden rather than failing on tap.
        async let attachments = (try? await session.api.attachmentConfig())?.enabled ?? false
        async let voiceConfig = try? await session.api.attachmentConfig(serverId: serverId)
        async let gifs = (try? await session.api.gifConfig())?.enabled ?? false
        async let fetched: MessagesResponse = session.api.messages(channelId: channelId)

        await joined
        do {
            reconcile(try await fetched)
            // Clearing on open is what makes the badge disappear when you
            // actually read something, rather than on some timer.
            try? await session.api.markRead(channelId: channelId)
        } catch {
            // With a cached page already on screen this is a note, not a blank
            // screen — but it is still said out loud rather than swallowed.
            if let shown = error.userFacingMessage { self.error = shown }
            openFailed = true
        }
        attachmentsEnabled = await attachments
        voiceNotesEnabled = (await voiceConfig)?.offersVoiceNotes ?? false
        gifsEnabled = await gifs
        isLoading = false
    }

    /// Swaps a freshly fetched page in over whatever is on screen.
    ///
    /// Two things it has to get right. Identity: message ids are stable and the
    /// list is keyed on them, so an unchanged page must produce an *equal*
    /// array — assigning a re-decoded but identical page is a no-op for
    /// SwiftUI's diff, and skipping the assignment entirely when nothing moved
    /// keeps the scroll position untouched. And anything the socket delivered
    /// while the page was in flight (or an optimistic row we drew ourselves)
    /// has to survive the swap, or a message sent during the open would vanish.
    private func reconcile(_ page: MessagesResponse) {
        // Narrowed to this channel first: `open` is the one entry point a
        // reused model can be handed a *different* channel through, and
        // carrying rows across that would put one channel's messages under
        // another's name.
        let local = messages.filter { $0.channelId == channelId }
        let known = Set(page.messages.map(\.id))
        let carried: [Message]
        if let newest = page.messages.last?.createdAt {
            carried = local.filter {
                !known.contains($0.id) && ($0.isPending || $0.createdAt > newest)
            }
        } else {
            // An empty page still cannot swallow what arrived while it was in
            // flight. A thread is opened *in order to say something*, so the
            // first send routinely races the very first history fetch — and by
            // the time the (empty) page lands, the broadcast may already have
            // confirmed the message, which makes `isPending` alone too narrow:
            // the server HAD the message and assigning the page erased it.
            carried = local.filter { !known.contains($0.id) }
        }
        let merged = page.messages + carried
        if merged != messages {
            messages = merged
        }
        hasMore = page.hasMore
    }

    /// A fetched page plus whatever the page does not already account for.
    ///
    /// Anything still local when a page lands arrived *after* that page was
    /// requested, so it belongs at the end. Deduplicating by id is what stops
    /// the two sources contributing the same message twice — `ForEach(id: \.id)`
    /// cannot render two rows sharing an identity — and an optimistic row can
    /// never collide, because its id is local (`pending-…`) until the nonce echo
    /// swaps it for the server's copy.
    static func merge(page: [Message], with local: [Message]) -> [Message] {
        guard !local.isEmpty else { return page }
        let stored = Set(page.map(\.id))
        return page + local.filter { !stored.contains($0.id) }
    }

    /// Puts the server's copy in place of the optimistic row at `index`, moved
    /// down past anything the server stored before it: a message sent again
    /// after a gap lands behind what others said meanwhile.
    static func confirm(_ message: Message, at index: Int, in rows: inout [Message]) {
        rows.remove(at: index)
        var target = index
        for later in index..<rows.count
        where !rows[later].isPending && rows[later].createdAt < message.createdAt {
            target = later + 1
        }
        rows.insert(message, at: target)
    }

    func close() {
        session?.eventHandlers.removeValue(forKey: handlerKey)
        session?.outbox.detach(key: handlerKey)
        if let channelId {
            session?.channelWentAway(channelId)
        }
        if joinedAsThread, let realtime = session?.realtime, let channelId {
            joinedAsThread = false
            Task { await realtime.leaveThread(channelId: channelId) }
        } else if let realtime = session?.realtime, let channelId {
            // The primary slot: left only if it is still this channel's (a
            // forum post's own channel was never joined there, and the next
            // screen may already hold its own).
            let owner = handlerKey
            Task { await realtime.leave(channelId: channelId, owner: owner) }
        }
        typingSweeper?.cancel()
        typingSweeper = nil
        markReadTask?.cancel()
        markReadTask = nil
        // Leaving the screen is leaving the retry: no file is kept behind it,
        // neither a failed note nor one still in flight (its bytes are already
        // read; the file is only for playing the row and for a retry).
        voiceEpoch += 1
        for held in failedVoiceNotes { Self.removeFile(held.note.fileURL) }
        failedVoiceNotes = []
        for held in inFlightVoice.values { Self.removeFile(held.note.fileURL) }
        inFlightVoice = [:]
    }

    func loadEarlier() async {
        guard let session, let channelId, let oldest = messages.first else { return }
        do {
            // The cursor is the oldest message's *id*, not its timestamp.
            let page = try await session.api.messages(channelId: channelId, before: oldest.id)
            messages.insert(contentsOf: page.messages, at: 0)
            hasMore = page.hasMore
        } catch {
            if let shown = error.userFacingMessage { self.error = shown }
        }
    }

    func attach(_ image: UIImage) {
        guard let pending = PendingAttachment.fromImage(image) else { return }
        pendingAttachments.append(pending)
    }

    /// GIFs skip the upload dance entirely — the server fetches the bytes from
    /// the provider itself, so this posts immediately rather than staging.
    func sendGif(_ gif: Gif) async {
        guard let session, let channelId, let user = session.currentUser else { return }
        isSending = true
        do {
            let attachment = try await session.api.attachGif(channelId: channelId, gif: gif)
            post(
                OutgoingMessage(channelId: channelId, body: "", attachmentIds: [attachment.id]),
                as: user, showing: [attachment]
            )
        } catch {
            if let shown = error.userFacingMessage { self.error = shown }
        }
        isSending = false
    }

    /// A finished recording: draw it now, upload it, send it.
    ///
    /// The row appears BEFORE the upload (unlike a photo) because a note is the
    /// whole message and a few seconds of upload with nothing on screen reads as
    /// a dead button. It plays from the local file until the broadcast replaces
    /// it. The message has an empty body: the server refuses text beside a note.
    func sendVoiceNote(_ note: RecordedVoiceNote) async {
        let replyId = replyingTo?.id
        replyingTo = nil
        await deliver(HeldVoiceNote(note: note, replyId: replyId))
    }

    /// "Tentar de novo" on a note that did not go.
    func retryFailedVoiceNote() async {
        guard let held = failedVoiceNote else { return }
        await deliver(held)
    }

    /// Drops the note the banner is showing; the next one that failed, if any,
    /// takes its place.
    func discardFailedVoiceNote() {
        guard let held = failedVoiceNotes.first else { return }
        Self.removeFile(held.note.fileURL)
        failedVoiceNotes.removeFirst()
    }

    private func keepAsFailed(_ held: HeldVoiceNote, epoch: Int) {
        // After the screen closed nobody can retry; do not strand the file.
        guard epoch == voiceEpoch else {
            Self.removeFile(held.note.fileURL)
            return
        }
        if !failedVoiceNotes.contains(held) { failedVoiceNotes.append(held) }
    }

    private func deliver(_ held: HeldVoiceNote) async {
        let note = held.note
        let epoch = voiceEpoch
        guard let session, let channelId, let user = session.currentUser, let uploader else {
            // Not signed in (or the socket is gone): the recording is kept for a
            // retry, never deleted because the prerequisites were missing.
            keepAsFailed(held, epoch: epoch)
            return
        }
        // A retried note leaves the failed list while it is in flight.
        failedVoiceNotes.removeAll { $0 == held }

        var pending = Message(pendingBody: "", channelId: channelId, author: user)
        pending.attachments = [Attachment(
            id: "pending-\(UUID().uuidString)",
            filename: "voice-note.m4a",
            contentType: "audio/mp4",
            byteSize: note.byteSize,
            url: note.fileURL.absoluteString,
            voice: VoiceNote(durationMs: note.durationMs, waveform: note.waveform, listenedByMe: true)
        )]
        let rowId = pending.id
        messages.append(pending)
        inFlightVoice[rowId] = held
        isNearBottom = true

        do {
            let data = try Data(contentsOf: note.fileURL)
            let attachmentId = try await uploader.upload(
                PendingAttachment(
                    filename: "voice-note.m4a",
                    contentType: "audio/mp4",
                    data: data,
                    width: nil,
                    height: nil,
                    voice: VoiceMintBlock(durationMs: note.durationMs, waveform: note.waveform)
                ),
                channelId: channelId
            )
            let message = OutgoingMessage(
                channelId: channelId, body: "", replyToId: held.replyId, attachmentIds: [attachmentId]
            )
            pending.pendingNonce = message.nonce
            if let index = messages.firstIndex(where: { $0.id == rowId }) {
                messages[index].pendingNonce = message.nonce
            }
            session.outbox.send(message, row: pending)
            if slowmodeSeconds > 0 {
                holdForSlowMode(milliseconds: slowmodeSeconds * 1000)
            }
            // The file stays until the broadcast confirms the message (see
            // `apply`), so a refusal can still hand the recording back. If no
            // broadcast ever reaches this model (the screen closed, the socket
            // dropped) the file is not kept forever either.
            Task { [weak self] in
                try? await Task.sleep(for: .seconds(600))
                // Not if it came back as a failed note in the meantime: that
                // one is waiting for a retry.
                // A released model has nothing left to retry from: delete.
                if let self, self.failedVoiceNotes.contains(held) || self.inFlightVoice.values.contains(held) {
                    return
                }
                Self.removeFile(held.note.fileURL)
            }
        } catch {
            messages.removeAll { $0.id == rowId }
            inFlightVoice[rowId] = nil
            keepAsFailed(held, epoch: epoch)
            if let shown = error.userFacingMessage { self.error = shown }
        }
    }

    /// The server confirmed (or refused) the row `rowId`. A confirmed note's
    /// local file is no longer needed, a little later: the row may be playing it.
    private func settleVoiceRow(_ rowId: String, delivered: Bool) {
        guard let held = inFlightVoice.removeValue(forKey: rowId) else { return }
        if delivered {
            let url = held.note.fileURL
            Task.detached {
                try? await Task.sleep(for: .seconds(30))
                try? FileManager.default.removeItem(at: url)
            }
        } else {
            keepAsFailed(held, epoch: voiceEpoch)
        }
    }

    private static func removeFile(_ url: URL) {
        try? FileManager.default.removeItem(at: url)
    }

    /// The next note to play after `finished`: someone else's, unheard, playable
    /// now, in the order of the transcript.
    func nextUnheardVoiceNote(after finished: VoicePlayable, heard: Set<String>) -> VoicePlayable? {
        guard let me = session?.currentUser?.id else { return nil }
        let notes = messages.flatMap { message in
            message.attachments.compactMap { VoicePlayable(message: message, attachment: $0) }
        }
        return VoiceNoteQueue.next(after: finished.attachmentId, in: notes, me: me, heard: heard)
    }

    func removeAttachment(_ id: UUID) {
        pendingAttachments.removeAll { $0.id == id }
    }

    func send() async {
        guard let session, let channelId, let user = session.currentUser else { return }
        let body = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        // The server accepts an empty body when there are attachments, so a
        // photo with no caption is a valid message.
        guard !body.isEmpty || !pendingAttachments.isEmpty else { return }
        // The composer hides the button while held, but a keyboard "send"
        // does not go through the button.
        guard !isHeldBySlowMode else { return }

        // An in-flight edit takes precedence: the composer is showing that
        // message's text, so sending must save it rather than post a duplicate.
        if let editing {
            await commitEdit(editing, newBody: body)
            return
        }

        let replyId = replyingTo?.id
        let staged = pendingAttachments
        draft = ""
        replyingTo = nil
        pendingAttachments = []
        isSending = true

        // Uploaded before the message is sent, because the ids have to ride on
        // `message-create` — there is no way to attach to a message after the
        // fact.
        var attachments: [Attachment] = []
        for item in staged {
            do {
                if let uploader {
                    let id = try await uploader.upload(item, channelId: channelId)
                    attachments.append(await UnsentMedia.keep(item, as: id))
                }
            } catch {
                if let shown = error.userFacingMessage { self.error = shown }
                UnsentMedia.drop(attachments)
                // Put the text back so the message is not silently lost.
                draft = body
                isSending = false
                return
            }
        }

        // Optimistic echo. There is no ack: the nonce coming back on
        // `message-broadcast` is what retires this row, and the same nonce on
        // `message-rejected` is what removes it and hands the text back.
        post(
            OutgoingMessage(
                channelId: channelId, body: body, replyToId: replyId,
                attachmentIds: attachments.map(\.id)
            ),
            as: user, showing: attachments
        )
        isSending = false
        // Start the wait now rather than on the refusal: the server charges
        // the interval from this send, so the honest thing to show is a
        // countdown that begins here.
        if slowmodeSeconds > 0 {
            holdForSlowMode(milliseconds: slowmodeSeconds * 1000)
        }
    }

    // MARK: - Unsent messages

    /// Draws the row, then hands the message to the outbox, which keeps it
    /// until the server answers.
    private func post(_ message: OutgoingMessage, as user: CurrentUser, showing attachments: [Attachment]) {
        var pending = Message(pendingBody: message.body, channelId: message.channelId, author: user)
        pending.pendingNonce = message.nonce
        pending.attachments = attachments
        messages.append(pending)
        isNearBottom = true
        session?.outbox.send(message, row: pending)
    }

    /// Rows for what this channel still has on its way out, from an earlier
    /// visit to it.
    private func drawUnsent() {
        guard let session, let channelId else { return }
        let drawn = Set(messages.compactMap(\.pendingNonce))
        for entry in session.outbox.unsent(in: channelId) where !drawn.contains(entry.message.nonce) {
            var row = entry.row
            row.sendFailure = entry.failure
            messages.append(row)
        }
    }

    private func markSend(nonce: String, failure: SendFailure?) {
        guard let index = messages.firstIndex(where: { $0.pendingNonce == nonce }) else { return }
        messages[index].sendFailure = failure
        tailShift += 1
    }

    /// "Try again" on a row that did not go. The same nonce, so if it did
    /// arrive after all, this answers with that message instead of a second.
    func retrySend(_ message: Message) {
        guard let nonce = message.pendingNonce else { return }
        session?.outbox.retry(nonce: nonce)
    }

    func discardUnsent(_ message: Message) {
        guard let nonce = message.pendingNonce else { return }
        session?.outbox.discard(nonce: nonce)
        messages.removeAll { $0.pendingNonce == nonce }
        if let held = inFlightVoice.removeValue(forKey: message.id) {
            Self.removeFile(held.note.fileURL)
        }
    }

    // MARK: - Slow mode

    private func holdForSlowMode(milliseconds: Int) {
        guard !bypassesSlowMode, milliseconds > 0 else { return }
        let until = Date().addingTimeInterval(Double(milliseconds) / 1000)
        slowModeHeldUntil = until
        tickSlowMode()
        slowModeTicker?.cancel()
        slowModeTicker = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(250))
                guard let self else { return }
                self.tickSlowMode()
                if self.slowModeRemaining == 0 { return }
            }
        }
    }

    /// Whole seconds, rounded up: "1s" for 300ms left, never "0s" while the
    /// server would still refuse.
    private func tickSlowMode() {
        guard let until = slowModeHeldUntil else {
            slowModeRemaining = 0
            return
        }
        let left = until.timeIntervalSinceNow
        slowModeRemaining = left > 0 ? Int(left.rounded(.up)) : 0
        if slowModeRemaining == 0 { slowModeHeldUntil = nil }
    }

    /// The composer's line while held. Nil when it is not.
    var slowModeNotice: String? {
        guard isHeldBySlowMode else { return nil }
        return String(localized: "Slow mode. You can send again in \(slowModeRemaining)s.")
    }

    /// The reason tokens of `messageRejectReasonSchema`, in the web client's
    /// words (`chat.reject.*` in `client/src/locales`). A token this build does
    /// not know gets the generic line: it is still a refusal.
    static func rejectionCopy(for reason: String) -> String {
        switch reason {
        case "rate-limited": String(localized: "You're sending too fast")
        case "no-access": String(localized: "You can't send in this channel")
        case "cannot-send": String(localized: "You don't have permission to send here")
        case "undeliverable": String(localized: "This message wasn't delivered")
        case "slow-mode": String(localized: "Slow mode is on.")
        case "automod": String(localized: "AutoMod blocked this message.")
        case "database-unavailable": String(localized: "Service is temporarily unavailable. Try again in a moment.")
        // A forum post staff closed to replies.
        case "locked": String(localized: "This post is closed. Only staff can reply.")
        default: String(localized: "This message wasn't sent.")
        }
    }

    /// Test seam. `open` is the only production path that sets a channel, and
    /// it needs a socket and an API; a test of what one frame does to the
    /// transcript needs neither.
    func stage(channelId: String, messages: [Message], draft: String = "") {
        self.channelId = channelId
        self.messages = messages
        self.draft = draft
    }

    /// Test seam: a voice note that is "on its way", as `deliver` records it.
    func stageInFlightVoice(rowId: String, held: HeldVoiceNote) {
        inFlightVoice[rowId] = held
    }

    // MARK: - Message actions

    func beginReply(to message: Message) {
        editing = nil
        draft = ""
        replyingTo = message
    }

    func beginEdit(_ message: Message) {
        replyingTo = nil
        editing = message
        draft = message.body
    }

    func cancelComposerContext() {
        replyingTo = nil
        editing = nil
        draft = ""
    }

    private func commitEdit(_ message: Message, newBody: String) async {
        guard let session else { return }
        editing = nil
        draft = ""
        isSending = true
        do {
            let updated = try await session.api.editMessage(id: message.id, body: newBody)
            // The broadcast will also arrive; applying it here means the change
            // is visible immediately rather than after a round trip.
            if let index = messages.firstIndex(where: { $0.id == updated.id }) {
                messages[index] = updated
            }
        } catch {
            if let shown = error.userFacingMessage { self.error = shown }
        }
        isSending = false
    }

    func delete(_ message: Message) async {
        guard let session else { return }
        // Nothing on the server to delete.
        if message.sendFailure != nil { return discardUnsent(message) }
        // Removed locally first; the broadcast confirms it for everyone else.
        let previous = messages
        messages.removeAll { $0.id == message.id }
        do {
            try await session.api.deleteMessage(id: message.id)
        } catch {
            // Put it back rather than leaving a gap that looks like it worked.
            messages = previous
            if let shown = error.userFacingMessage { self.error = shown }
        }
    }

    func toggleReaction(_ emoji: String, on message: Message) async {
        guard let session, let channelId else { return }
        // Applied locally straight away; `reaction-broadcast` is a delta and
        // will echo this back, so the local edit is skipped for our own id.
        if let index = messages.firstIndex(where: { $0.id == message.id }) {
            var reactions = messages[index].reactions
            if let existing = reactions.firstIndex(where: { $0.emoji == emoji }) {
                if reactions[existing].me {
                    reactions[existing].count -= 1
                    reactions[existing].me = false
                    if let meId = session.currentUser?.id {
                        reactions[existing].users.removeAll { $0.id == meId }
                    }
                    if reactions[existing].count <= 0 { reactions.remove(at: existing) }
                } else {
                    reactions[existing].count += 1
                    reactions[existing].me = true
                    if let me = session.currentUser,
                       !reactions[existing].users.contains(where: { $0.id == me.id }) {
                        reactions[existing].users.append(
                            ReactionUser(id: me.id, displayName: me.displayName)
                        )
                    }
                }
            } else {
                let mine = session.currentUser.map {
                    [ReactionUser(id: $0.id, displayName: $0.displayName)]
                } ?? []
                reactions.append(MessageReaction(emoji: emoji, count: 1, me: true, users: mine))
            }
            messages[index].reactions = reactions
        }
        await session.realtime.toggleReaction(
            channelId: channelId, messageId: message.id, emoji: emoji
        )
    }

    func togglePin(_ message: Message) async {
        guard let session else { return }
        do {
            let updated = try await session.api.setPinned(
                messageId: message.id, pinned: message.pinnedAt == nil
            )
            if let index = messages.firstIndex(where: { $0.id == updated.id }) {
                messages[index] = updated
            }
        } catch {
            // Includes the per-channel pin limit, which the server answers with
            // a 409 and its own wording.
            if let shown = error.userFacingMessage { self.error = shown }
        }
    }

    /// Start a thread on a message, or get back the one it already has — the
    /// server is idempotent here, so tapping twice cannot make two threads.
    ///
    /// The chip is written onto the local row immediately: the `thread-update`
    /// broadcast goes to the parent channel's viewers, and we are one, but the
    /// person who tapped should not watch a round trip to learn it worked.
    /// Returns the thread so the caller can push straight into it.
    func startThread(on message: Message) async -> ThreadSummary? {
        guard let session else { return nil }
        do {
            let thread = try await session.api.createThread(messageId: message.id)
            if let index = messages.firstIndex(where: { $0.id == message.id }) {
                messages[index].thread = thread
            }
            return thread
        } catch {
            // 400 here is the server refusing the *target*: a DM (already the
            // scoped side-conversation threads exist to create) or a message
            // inside a thread (they do not nest). Its wording says which.
            if let shown = error.userFacingMessage { self.error = shown }
            return nil
        }
    }

    func isMine(_ message: Message) -> Bool {
        message.authorId == session?.currentUser?.id
    }

    /// Sends a nudge. The line arrives as an ordinary `message-broadcast`; a
    /// refusal arrives as `nudge-refused`. The button rests for the cooldown
    /// either way, so a double tap is one nudge.
    func sendNudge() async {
        guard let session, let channelId, !nudgeResting else { return }
        restNudge(for: NudgeRules.cooldown)
        await session.realtime.sendNudge(channelId: channelId, nonce: UUID().uuidString)
    }

    private func restNudge(for seconds: TimeInterval) {
        nudgeCooldownUntil = Date().addingTimeInterval(seconds)
        nudgeCooldownTask?.cancel()
        nudgeCooldownTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(Int(seconds * 1000) + 50))
            guard !Task.isCancelled else { return }
            self?.nudgeCooldownUntil = nil
        }
    }

    private func showNudgeNotice(_ text: String) {
        nudgeNotice = text
        nudgeNoticeTask?.cancel()
        nudgeNoticeTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(5))
            guard !Task.isCancelled else { return }
            self?.nudgeNotice = nil
        }
    }

    /// Writes "read" for the open conversation, one request at a time: a burst
    /// of messages while the previous write is in flight asks for one more
    /// write afterwards rather than one per message.
    func markReadSoon() {
        guard let channelId else { return }
        if markReadTask != nil {
            markReadAgain = true
            return
        }
        markReadTask = Task { [weak self] in
            repeat {
                guard let self else { return }
                self.markReadAgain = false
                if let action = self.markReadAction {
                    await action(channelId)
                } else {
                    try? await self.session?.api.markRead(channelId: channelId)
                }
            } while self?.markReadAgain == true
            self?.markReadTask = nil
        }
    }

    // MARK: - Refusal banner

    /// How long a refusal stays above the composer when nothing else clears it.
    var refusalBannerSeconds: Double = 10

    /// The refusal currently on screen, with the draft it handed back. A
    /// refusal is about one message; once the person moves on (types something
    /// new, or a later send lands) it is stale and reads as if it were about
    /// the next one. Only this banner is cleared here: an upload failure or a
    /// history error set elsewhere is not a refusal and keeps its own life.
    private var refusalBanner: (text: String, draft: String)?
    private var refusalBannerTimer: Task<Void, Never>?

    private func armRefusalBanner(_ text: String) {
        refusalBanner = (text, draft)
        refusalBannerTimer?.cancel()
        let seconds = refusalBannerSeconds
        refusalBannerTimer = Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled else { return }
            self?.clearRefusalBanner()
        }
    }

    /// Drops the refusal banner if it is still the one showing.
    func clearRefusalBanner() {
        refusalBannerTimer?.cancel()
        refusalBannerTimer = nil
        if let banner = refusalBanner, error == banner.text { error = nil }
        refusalBanner = nil
    }

    /// The composer's text changed. The refusal restores the refused text into
    /// the composer, which also reports as a change, so the restored text
    /// itself does not count: only a draft that differs from it does.
    func noteDraftEdited() {
        guard let banner = refusalBanner, draft != banner.draft else { return }
        clearRefusalBanner()
    }

    func noteTyping() {
        noteDraftEdited()
        guard let session, let channelId, !draft.isEmpty else { return }
        // The server rate-limits typing to ~1/s and silently drops the rest, so
        // there is no point sending one per keystroke.
        let now = Date()
        if let last = lastTypingSentAt, now.timeIntervalSince(last) < 2 { return }
        lastTypingSentAt = now
        Task { await session.realtime.sendTyping(channelId: channelId) }
    }

    // MARK: - Realtime

    /// Internal rather than private for the same reason `RealtimeClient.ingest`
    /// is: what a frame does to the transcript is the contract, and it is
    /// tested by feeding the event straight in.
    func apply(_ event: RealtimeEvent) {
        switch event {
        case .messageCreated(let received, let nonce):
            guard received.channelId == channelId else { return }
            var message = received
            message.arrivedLive = true
            // A bot's "working" row ends with its message, not with a timer,
            // and so does a notice about that bot.
            if !botWork.isEmpty { botWork[message.authorId] = nil }
            if botNotice?.botUserId == message.authorId { botNotice = nil }
            // Replace our optimistic row if this is the echo of it; the server
            // copy has the real id, timestamp and any resolved embeds. If a
            // history page already delivered that copy, the optimistic row is
            // dropped instead of overwritten — otherwise the swap would put two
            // rows with the same id in the list.
            if let nonce, let index = messages.firstIndex(where: { $0.pendingNonce == nonce }) {
                // Our own message went through: the refusal above the composer
                // was about an earlier one.
                clearRefusalBanner()
                settleVoiceRow(messages[index].id, delivered: true)
                if messages.contains(where: { $0.id == message.id }) {
                    messages.remove(at: index)
                } else {
                    ChatModel.confirm(message, at: index, in: &messages)
                }
            } else if !messages.contains(where: { $0.id == message.id }) {
                messages.append(message)
                // Only a message seen for the first time can shake: a replay
                // of one already on screen is not news.
                if NudgeRules.isFresh(message, viewerId: session?.currentUser?.id) {
                    freshNudges += 1
                }
                // Looking at it is reading it. Without this the row stays
                // unread behind the screen, and the Conversas tab, the Não
                // lidas chip and the app icon count a message already seen.
                if ChatReadRules.shouldMarkRead(
                    message, viewerId: session?.currentUser?.id, appIsActive: appIsActive()
                ) {
                    markReadSoon()
                }
            }

        case .messageUpdated(let message):
            guard message.channelId == channelId else { return }
            if let index = messages.firstIndex(where: { $0.id == message.id }) {
                messages[index] = message
            }

        case .messageDeleted(let deletedChannelId, let messageId):
            guard deletedChannelId == channelId else { return }
            messages.removeAll { $0.id == messageId }

        case .reaction(let reactionChannelId, let messageId, let emoji, let userId, let added, let displayName):
            guard reactionChannelId == channelId,
                  let index = messages.firstIndex(where: { $0.id == messageId }) else { return }
            // Our own toggle was already applied optimistically; applying the
            // echo too would double-count it.
            if userId == session?.currentUser?.id { return }
            // A delta, not a count — apply it rather than replacing.
            var reactions = messages[index].reactions
            if let existing = reactions.firstIndex(where: { $0.emoji == emoji }) {
                reactions[existing].count += added ? 1 : -1
                if added {
                    if let displayName,
                       !reactions[existing].users.contains(where: { $0.id == userId }) {
                        reactions[existing].users.append(
                            ReactionUser(id: userId, displayName: displayName)
                        )
                    }
                } else {
                    reactions[existing].users.removeAll { $0.id == userId }
                }
                if reactions[existing].count <= 0 {
                    reactions.remove(at: existing)
                }
            } else if added {
                let users = displayName.map { [ReactionUser(id: userId, displayName: $0)] } ?? []
                reactions.append(MessageReaction(emoji: emoji, count: 1, me: false, users: users))
            }
            messages[index].reactions = reactions

        case .typing(let typingChannelId, let typingUserId, let displayName):
            guard typingChannelId == channelId else { return }
            // The server drops a blocked person's "typing" in a conversation;
            // in a server channel it is the reader's job, like their messages.
            guard session?.blocked.contains(typingUserId) != true else { return }
            typingNames[displayName] = Date()

        case .botActivity(let activityChannelId, let userId, let displayName, let tool):
            guard activityChannelId == channelId, userId != session?.currentUser?.id else { return }
            botWork[userId] = BotWork(userId: userId, name: displayName, tool: tool, updatedAt: Date())

        case .botNotice(let notice):
            guard notice.channelId == channelId, !notice.isExpired() else { return }
            botNotice = notice

        case .threadUpdate(let parentChannelId, let messageId, let thread):
            // The chip on the origin message, live. `channelId` on this frame
            // is the PARENT — a thread's own messages never travel here, so
            // this is only ever a count and a timestamp moving.
            guard parentChannelId == channelId,
                  let index = messages.firstIndex(where: { $0.id == messageId }) else { return }
            messages[index].thread = thread

        case .messageRejected(let rejection):
            guard rejection.channelId == channelId else { return }
            // The web ignores a refusal with no nonce, and so does this: the
            // frame cannot say which row it answers, and taking down every
            // pending row would punish a send that may still land.
            guard let nonce = rejection.nonce,
                  let index = messages.firstIndex(where: { $0.pendingNonce == nonce }) else { return }
            // The outbox kept it: it will go again by itself, or the row now
            // says why not. Either way the text stays where it is.
            guard session?.outbox.entry(nonce: nonce) == nil else { return }
            let body = messages[index].body
            // A refused voice note is handed back for a retry, not dropped.
            settleVoiceRow(messages[index].id, delivered: false)
            messages.remove(at: index)
            // Back into the composer, so nothing typed is lost. Ahead of
            // whatever has been typed since rather than instead of it.
            // Attachments are not restored: their bytes are already in
            // storage under an id the server refused to claim, and the
            // person picks the photo again.
            if !body.isEmpty {
                draft = draft.isEmpty ? body : body + "\n" + draft
            }
            // An AutoMod refusal may carry the owner's own words; they win.
            let refusal = rejection.automodMessage ?? ChatModel.rejectionCopy(for: rejection.reason)
            error = refusal
            armRefusalBanner(refusal)
            // A temporary refusal names its wait; the composer counts it
            // down. A `slow-mode` without one falls back to the channel's
            // interval, which is the most the server would charge.
            if let wait = rejection.retryAfterMs, wait > 0 {
                holdForSlowMode(milliseconds: wait)
            } else if rejection.reason == "slow-mode", slowmodeSeconds > 0 {
                holdForSlowMode(milliseconds: slowmodeSeconds * 1000)
            }

        case .nudgeRefused(let refusal):
            guard refusal.channelId == channelId else { return }
            showNudgeNotice(NudgeRules.refusalCopy(refusal.reason, name: nudgeTargetName))
            if refusal.reason == "cooldown", let wait = refusal.retryAfterMs, wait > 0 {
                restNudge(for: TimeInterval(wait) / 1000)
            } else {
                // Nothing was stored: the button is free again for whatever
                // the line tells them to do instead.
                nudgeCooldownTask?.cancel()
                nudgeCooldownUntil = nil
            }

        case .sanctionNotice(let notice):
            // Attached to the composer the person is actually looking at; a
            // notice for some other channel would read as a non sequitur.
            guard notice.channelId == channelId else { return }
            sanction = notice
            // The optimistic rows this notice answers will never be confirmed.
            // What the outbox holds keeps its row, marked as not sent.
            let gone = messages.filter { row in
                row.isPending && row.pendingNonce.flatMap { session?.outbox.entry(nonce: $0) } == nil
            }
            for row in gone { settleVoiceRow(row.id, delivered: false) }
            messages.removeAll { row in gone.contains { $0.id == row.id } }

        case .voiceNoteListened(let noteChannelId, let messageId, let attachmentId, let userId, let listenedAt):
            guard noteChannelId == channelId else { return }
            applyListen(messageId: messageId, attachmentId: attachmentId,
                        userId: userId, listenedAt: listenedAt)

        case .voiceNoteTranscript(let noteChannelId, let messageId, let attachmentId, let transcript):
            guard noteChannelId == channelId else { return }
            applyTranscript(messageId: messageId, attachmentId: attachmentId, transcript: transcript)

        case .voiceNoteUpdated(let noteChannelId, let messageId, _, let playbackReady):
            guard noteChannelId == channelId, playbackReady,
                  messages.contains(where: { $0.id == messageId }) else { return }
            // The AAC copy exists now; its signed URL is on the message, so read
            // the page again to pick up `voice.playbackUrl`.
            Task { await refreshMessages() }

        case .ready:
            // The socket came back after a gap. Whatever was said while it was
            // down was never delivered here, so the visible page is refetched
            // rather than trusted.
            Task { await reloadAfterReconnect() }

        // Voice frames arrive on the same socket and are none of this
        // model's business. Neither is a friend nudge: it is addressed to this
        // account rather than to this channel, and the hub and the friends screen
        // are the two places that draw anything from it.
        // A permissions change is the channel list's business, not the
        // transcript's: if this channel is one you have just lost, the server
        // has already evicted this socket from it, so nothing more arrives here
        // either way.
        case .friendActivity, .permissionsUpdate, .communityHomeUpdate, .channelsUpdate, .serverOrderUpdate, .serverRemoved, .ownStatus,
             .presence, .activity, .other, .storiesUpdate,
             .voiceWelcome, .voicePeerJoined, .voicePeerUpdated, .voicePeerLeft, .voiceRoster,
             .voiceSpeakChanged, .voiceRoomFull, .voiceTransportUnsupported,
             .voiceTransportChanged, .voiceJoinRefused, .voiceScreenShareDenied,
             .voiceModeration,
             // The broadcast belongs to the stage above this transcript, not
             // to the transcript. `WatchModel` is what reads these, and
             // `WatchPartyHostController` reads `watchPartyUpdate`.
             .voiceStream, .channelLive, .watchPartyUpdate,
             .voiceCameraDenied,
             .voiceOffer, .voiceAnswer, .voiceCandidate,
             // Ringing is `CallModel`'s, and deliberately not this model's: a
             // call outlives the thread it was placed from.
             .callIncoming, .callRingCancelled, .callDeclined,
             // A forum's list frames are the forum screen's. An open post
             // reads its own state from them in `ForumPostModel`.
             .forumPostUpsert, .forumPostRemoved, .forumConfigUpdate,
             // A jam's frames belong to the jam wall and the open song.
             .jam,
             // The take notices concern the account, and the session's
             // `JamPublicStore` reads them.
             .jamPublic,
             // An activity's frames belong to the activity store and the open pane.
             .apps:
            break
        }
    }

    /// A listen receipt. Two meanings, told apart by who listened: ME on another
    /// device (the dot clears here too), or SOMEONE ELSE on a note I sent (the
    /// "Ouviu" line appears).
    private func applyListen(messageId: String, attachmentId: String, userId: String, listenedAt: Date?) {
        guard let index = messages.firstIndex(where: { $0.id == messageId }),
              let attachment = messages[index].attachments.firstIndex(where: { $0.id == attachmentId }),
              var voice = messages[index].attachments[attachment].voice
        else { return }
        if userId == session?.currentUser?.id {
            voice.listenedByMe = true
        } else {
            var listeners = voice.listenedBy ?? []
            guard !listeners.contains(where: { $0.userId == userId }) else { return }
            listeners.append(VoiceListener(userId: userId, listenedAt: listenedAt))
            voice.listenedBy = listeners
        }
        messages[index].attachments[attachment].voice = voice
    }

    /// A transcript landed (a frame, or the answer to asking for one): into the
    /// note it belongs to. A note this model does not hold is none of its business.
    func applyTranscript(messageId: String, attachmentId: String, transcript: VoiceNoteTranscript) {
        guard let index = messages.firstIndex(where: { $0.id == messageId }),
              let attachment = messages[index].attachments.firstIndex(where: { $0.id == attachmentId }),
              var voice = messages[index].attachments[attachment].voice
        else { return }
        voice.transcript = VoiceNoteTranscript.merged(current: voice.transcript, incoming: transcript)
        messages[index].attachments[attachment].voice = voice
    }

    /// "Transcrever": ask for a transcript of someone else's note. The answer is
    /// merged at once (usually `pending`; the text follows on the frame).
    func requestTranscript(message: Message, attachmentId: String) async -> VoiceTranscriptRequest {
        guard let session else { return .failed }
        do {
            let transcript = try await session.api.requestTranscript(attachmentId: attachmentId)
            applyTranscript(messageId: message.id, attachmentId: attachmentId, transcript: transcript)
            return .idle
        } catch {
            return VoiceTranscriptRequest.from(error)
        }
    }

    /// Read the visible page again. A pending Opus note becomes playable on the
    /// next fetch even if the update frame was missed.
    func refreshMessages() async {
        await reloadAfterReconnect()
    }

    private func reloadAfterReconnect() async {
        guard let session, let channelId else { return }
        // The outbox is sending again whatever was unanswered. One whose
        // confirmation was lost is already on the server, so its answer comes
        // before the page: the other way round draws it twice for a moment.
        await session.outbox.settle(channelId: channelId)
        let before = Set(messages.map(\.id))
        guard let page = try? await session.api.messages(channelId: channelId) else { return }
        // Whatever landed since the page was asked for, then what is still
        // unsent.
        let landed = messages.filter { !$0.isPending && !before.contains($0.id) }
        let merged = ChatModel.merge(page: page.messages, with: landed + messages.filter(\.isPending))
        if merged != messages {
            messages = merged
            tailShift += 1
        }
        hasMore = page.hasMore
        // Opened with no connection (a launch drawn from the saved page): what
        // `open` could not read is read now, and its error is over.
        guard openFailed else { return }
        openFailed = false
        error = nil
        try? await session.api.markRead(channelId: channelId)
        attachmentsEnabled = (try? await session.api.attachmentConfig())?.enabled ?? false
        voiceNotesEnabled = (try? await session.api.attachmentConfig(serverId: serverId))?.offersVoiceNotes ?? false
        gifsEnabled = (try? await session.api.gifConfig())?.enabled ?? false
    }

    /// There is no "stopped typing" frame, so indicators have to expire locally.
    private func startTypingSweeper() {
        typingSweeper?.cancel()
        typingSweeper = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                guard let self else { return }
                let cutoff = Date().addingTimeInterval(-4)
                self.typingNames = self.typingNames.filter { $0.value > cutoff }
                if !self.botWork.isEmpty {
                    let botCutoff = Date().addingTimeInterval(-BotWork.lifetime)
                    self.botWork = self.botWork.filter { $0.value.updatedAt > botCutoff }
                }
                if let notice = self.botNotice, notice.isExpired() { self.botNotice = nil }
            }
        }
    }
}

/// A recording that is on its way to the server, or did not get there.
struct HeldVoiceNote: Equatable, Sendable {
    let note: RecordedVoiceNote
    /// The message it answers, if it was a reply.
    let replyId: String?
}


/// When a message that arrives in the open conversation counts as read.
enum ChatReadRules {
    /// Somebody else's message, with the app in front. Your own echo is not
    /// news, and a message that lands behind a locked screen has not been seen
    /// (the screen marks the conversation read again when the app returns).
    static func shouldMarkRead(_ message: Message, viewerId: String?, appIsActive: Bool) -> Bool {
        appIsActive && message.authorId != viewerId
    }
}
