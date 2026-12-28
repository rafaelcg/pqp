import AVFoundation
import Foundation
import Observation

/// One song on screen: its tracks, what this phone is doing to the mix, the
/// transport, and the live frames that move all of it.
///
/// WHAT IS LOCAL. Mute, solo, volume and auditioning a competing take are this
/// phone's alone (they are how a person listens), and never leave it. What
/// reaches the server is a vote, the in-mix switch (author or moderator) and a
/// delete. The engine plays `JamMixRules.activeTracks`.
/// A refused answer, with the part it belongs to: shown on THAT part's row.
struct JamRequestFailure: Equatable, Sendable {
    let trackId: String
    let message: String
}

@MainActor
@Observable
final class JamSongModel {
    enum Phase: Equatable {
        case loading
        case ready
        case failed(String)
    }

    let channel: Channel
    let server: Server

    private(set) var state: JamSongState
    private(set) var phase: Phase = .loading
    private(set) var isPlaying = false
    /// Stems being fetched, `done` of `total`. Nil when nothing is loading.
    private(set) var loading: (done: Int, total: Int)?
    /// Tracks CoreAudio could not open, so their row says so.
    private(set) var unplayable: Set<String> = []
    /// A track whose download failed (offline, expired link): a retry is one tap.
    private(set) var downloadFailed = false
    private(set) var notice: String?
    /// `GET /api/jam/config`, read when the screen opens: whether this server
    /// takes recordings at all.
    private(set) var config: JamConfig = .off
    private(set) var busyVotes: Set<String> = []
    /// Bumped when the playhead is moved from outside the tick (a scrub), so
    /// the clock redraws while paused.
    private(set) var seekRevision = 0

    var volumes: [String: Double] = [:]
    private(set) var muted: Set<String> = []
    private(set) var soloed: Set<String> = []
    private(set) var auditioning: [JamInstrument: String] = [:]
    var expandedTrackId: String?

    /// Set from the environment (`voice.holdsSeat || call.phase.isInRoom`).
    @ObservationIgnored var callActive = false

    @ObservationIgnored let engine = JamEngine()
    @ObservationIgnored let video = JamVideoSync()
    @ObservationIgnored let audioSession: JamAudioSession
    /// Starts the engine at a position and answers its host start time. The
    /// real one is `engine.play`; a test hands in one that throws.
    @ObservationIgnored var startEngine: ((Double) throws -> UInt64)?
    @ObservationIgnored private weak var session: SessionStore?
    @ObservationIgnored private let handlerKey = "jam-song-\(UUID().uuidString)"
    @ObservationIgnored private var files: [String: URL] = [:]
    @ObservationIgnored private var syncGeneration = 0
    @ObservationIgnored private var ticker: Task<Void, Never>?
    @ObservationIgnored private var started = false
    /// Bumped by `stop`: work that was started before it finds the number
    /// changed and does nothing (a download finishing after the screen left).
    @ObservationIgnored private var lifecycle = 0
    /// Frames that arrive while the detail read is out. The read was produced
    /// before them, so they are applied on top of its answer.
    @ObservationIgnored private var bufferedFrames: [JamFrame] = []
    @ObservationIgnored private var isReading = false
    /// How many batches of stem downloads this screen has started. A screen
    /// that was left before its first read finished starts none.
    @ObservationIgnored private(set) var downloadBatches = 0
    @ObservationIgnored private var interruptionObserver: NSObjectProtocol?
    @ObservationIgnored private var routeObserver: NSObjectProtocol?
    @ObservationIgnored private var lastNowPlaying = Date.distantPast

    init(
        song: JamSongSummary, channel: Channel, server: Server,
        audioSession: JamAudioSession = JamAudioSession()
    ) {
        self.channel = channel
        self.server = server
        self.audioSession = audioSession
        state = JamSongState(song: song, tracks: [], viewer: .none)
    }

    // MARK: - What the screen reads

    var song: JamSongSummary { state.song }
    var tracks: [JamTrack] { state.tracks }
    var viewer: JamSongViewer { state.viewer }
    var viewerId: String? { session?.currentUser?.id }

    /// What a menu may report here: somebody else's song, or their part.
    var reportSubject: JamReportSubject? { .song(song, viewerId: viewerId) }
    func reportSubject(for track: JamTrack) -> JamReportSubject? { .part(track, of: song, viewerId: viewerId) }

    var active: [JamTrack] { JamMixRules.activeTracks(tracks, auditioning: auditioning) }
    var stack: [JamTrack] { JamMixRules.stack(tracks, auditioning: auditioning) }
    /// Competing takes waiting for a vote. A part from outside that waits for the
    /// starter is a QUESTION, not a take to vote on: it is in `requestTracks`.
    var otherTakes: [JamTrack] {
        let waiting = pendingTrackIds
        let blocked = blockedIds
        return JamMixRules.otherTakes(tracks, auditioning: auditioning)
            .filter { !waiting.contains($0.id) && !BlockRules.hides($0, blocked: blocked) }
    }

    private var blockedIds: Set<String> { session?.blocked.ids ?? [] }

    /// A take the reader was trying out goes back to the mix when its author is
    /// blocked: its row, with the way to stop it, is gone.
    func dropBlockedAuditions() {
        let blocked = blockedIds
        let gone = tracks.filter { isAuditioned($0) && BlockRules.hides($0, blocked: blocked) }
        guard !gone.isEmpty else { return }
        for track in gone { auditioning.removeValue(forKey: track.instrument) }
        Task { await syncEngine() }
    }

    // MARK: - Sharing

    /// Where the song stands as a public jam (`GET /api/jam-songs/:id/public`),
    /// nil until read, when never published, and when the read failed.
    private(set) var publicationStatus: String?

    /// Only a song a stranger can open is shared with the public message and
    /// link; every other song keeps the channel permalink it always had.
    var publicShareLink: URL? {
        guard session?.jamPublic.enabled == true, JamShare.isShareable(publicationStatus: publicationStatus) else { return nil }
        return JamShare.publicLink(songId: song.id)
    }

    /// "falta baixo nessa. Grava a tua parte:", and what the sender has already
    /// sent that waits for the starter (it is not asked for again).
    var shareText: String {
        JamShare.text(
            song: song,
            pending: JamShare.pending(tracks: tracks, viewerId: viewerId, isStarter: viewer.isAuthor)
        )
    }

    func loadPublication() async {
        guard let session else { return }
        publicationStatus = await session.api.jamPublicationStatus(songId: song.id)
    }

    // MARK: - Parts waiting for the starter

    /// The outside takes of THIS song waiting for this account's answer. The
    /// inbox is the state (`GET /api/jam-public/inbox`, held by the session), so
    /// the song reads the same list the wall's marker and the card read.
    var pendingTrackIds: Set<String> {
        Set(JamWaiting.tracks(in: session?.jamPublic.inbox ?? [], songId: song.id).map(\.id))
    }

    /// The waiting parts, as the detail holds them (it carries their media for
    /// the audition), in the band's order. Empty for anybody but the starter.
    var requestTracks: [JamTrack] {
        let waiting = pendingTrackIds
        let blocked = blockedIds
        return JamMixRules.ordered(
            tracks.filter { waiting.contains($0.id) && !$0.inMix && !BlockRules.hides($0, blocked: blocked) }
        )
    }

    /// What the song's chips and band name: the tracks that are part of it. A
    /// waiting part is not a lane, a chip or an instrument until it is accepted.
    var settledTracks: [JamTrack] {
        let waiting = pendingTrackIds
        let blocked = blockedIds
        return tracks.filter { (!waiting.contains($0.id) || $0.inMix) && !BlockRules.hides($0, blocked: blocked) }
    }

    /// What the starter's last answer did, said where they gave it.
    private(set) var answer: JamAnswer?
    /// The part an answer is in flight for: its two buttons are off.
    private(set) var requestBusy: String?
    /// A refused answer, said next to the buttons it came from (never only in the
    /// song's passing banner).
    private(set) var requestError: JamRequestFailure?
    var timeline: (originMs: Double, durationMs: Double) { JamMixRules.timeline(of: active) }
    var durationMs: Double { timeline.durationMs }

    /// The playhead, ms from the origin. Read from a `TimelineView`, so it is
    /// the engine's own clock sampled at the frame rate and not a published
    /// value fighting for 60 invalidations a second.
    var positionMs: Double { engine.positionMs }

    var isSongGone: Bool { state.wasDeleted }

    func isAudible(_ track: JamTrack) -> Bool {
        JamMixRules.isAudible(trackId: track.id, soloed: soloed, muted: muted)
    }
    func isMuted(_ id: String) -> Bool { muted.contains(id) }
    func isSoloed(_ id: String) -> Bool { soloed.contains(id) }
    func isVoted(_ id: String) -> Bool { viewer.votedTrackIds.contains(id) }
    func volume(_ id: String) -> Double { volumes[id] ?? 1 }
    func isAuditioned(_ track: JamTrack) -> Bool { auditioning[track.instrument] == track.id }

    /// Why this viewer cannot record here, or nil when they can.
    var cannotRecord: JamRecordEligibility.Reason? {
        JamRecordEligibility.cannotRecord(config: config, addable: viewer.addableInstruments, joinMode: song.joinMode)
    }

    /// The studio for this song: the band is what plays now (in the mix), the
    /// instrument is the one the song asks for.
    func makeRecordModel() -> JamRecordModel {
        let mine = tracks.filter { $0.authorId == viewerId }
        let pick = JamRecordEligibility.pickInstrument(song: song, addable: viewer.addableInstruments, mine: mine)
        return JamRecordModel(
            channel: channel, server: server, destination: .song(song),
            band: JamMixRules.ordered(JamMixRules.activeTracks(tracks, auditioning: [:])),
            addable: viewer.addableInstruments, instrument: pick ?? .guitar
        )
    }

    /// The studio is about to open: nothing plays under it, and the audio
    /// session goes back to whoever had it, so the studio takes it clean.
    func suspendForRecording() {
        pause()
        audioSession.deactivate()
        JamNowPlaying.clear()
    }

    /// The studio closed: read the song again (a take may have been added) and
    /// carry on.
    func resumeAfterRecording() async {
        // The screen may have been left (and `stop` run) while the studio was
        // up: start it again rather than syncing an engine that was torn down.
        if !started, let session {
            await start(session: session)
            return
        }
        await load()
        await syncEngine()
    }

    var canSetMix: Bool { JamPermissions.canSetMix(viewer) }
    var canDeleteSong: Bool { JamPermissions.canDeleteSong(viewer) }
    /// The song's author or a moderator, with the flag on for this server.
    var canEditSong: Bool { JamPermissions.canEditSong(viewer, enabled: config.enabled) }
    /// A take's own timing and volume are its author's alone.
    func canAdjust(_ track: JamTrack) -> Bool {
        JamPermissions.canAdjustTrack(track, viewerId: viewerId, enabled: config.enabled)
    }
    func canDelete(_ track: JamTrack) -> Bool {
        JamPermissions.canDeleteTrack(track, viewer: viewer, viewerId: viewerId)
    }

    // MARK: - Lifecycle

    func start(session: SessionStore) async {
        self.session = session
        guard !started else { return }
        started = true
        let mine = lifecycle
        let key = handlerKey
        session.eventHandlers[key] = { [weak self, weak session] event in
            guard let self else {
                session?.eventHandlers.removeValue(forKey: key)
                return
            }
            self.apply(event)
        }
        engine.onInterruption = { [weak self] in self?.engineStopped() }
        observeSystem()
        async let configAnswer = session.api.jamConfig(serverId: server.id)
        await load()
        config = await configAnswer
        guard mine == lifecycle else { return }
        Task { await loadPublication() }
        await syncEngine()
    }

    /// Leaving the screen stops the song: nothing keeps playing behind a wall
    /// the person has gone back to.
    func stop() {
        guard started else { return }
        lifecycle += 1
        syncGeneration += 1
        previewTask?.cancel()
        previewTask = nil
        previews = [:]
        adjustingId = nil
        // A take that was put on only to be adjusted does not stay on after the screen.
        if let adjusted = auditionedForAdjust, auditioning[adjusted.instrument] == adjusted.id {
            auditioning.removeValue(forKey: adjusted.instrument)
        }
        auditionedForAdjust = nil
        pauseInternal(keepSession: false)
        ticker?.cancel()
        video.stop()
        engine.tearDown()
        audioSession.deactivate()
        JamNowPlaying.clear()
        session?.eventHandlers.removeValue(forKey: handlerKey)
        if let interruptionObserver { NotificationCenter.default.removeObserver(interruptionObserver) }
        if let routeObserver { NotificationCenter.default.removeObserver(routeObserver) }
        started = false
    }

    func load() async {
        guard let session else { return }
        isReading = true
        bufferedFrames = []
        defer {
            isReading = false
            bufferedFrames = []
        }
        do {
            let detail = try await session.api.jamSong(id: song.id)
            var next = JamSongState(song: detail.song, tracks: detail.tracks, viewer: detail.viewer)
            for frame in bufferedFrames { next.apply(frame) }
            state = next
            phase = .ready
        } catch {
            if state.tracks.isEmpty {
                phase = .failed((error as? APIError)?.errorDescription ?? error.localizedDescription)
            } else if phase == .loading {
                phase = .ready
            }
        }
    }

    /// After a vote whose outcome is unknown (the answer never came): ask the
    /// server where the viewer stands rather than guessing it back.
    private func reconcileVotes() async {
        guard let session, let detail = try? await session.api.jamSong(id: song.id) else { return }
        var next = state
        for fresh in detail.tracks {
            if let i = next.tracks.firstIndex(where: { $0.id == fresh.id }) { next.tracks[i].voteCount = fresh.voteCount }
        }
        next.viewer.votedTrackIds = detail.viewer.votedTrackIds
        state = next
    }

    // MARK: - Engine

    /// Make the engine hold exactly the playing tracks: fetch what is missing,
    /// hand it over, and carry on from where the song was.
    func syncEngine() async {
        guard started else { return }
        syncGeneration += 1
        let generation = syncGeneration
        // What plays is the track as stored, or as the person adjusting it is
        // hearing it right now (`previews`): a reload while an adjustment is
        // open must not undo what they are listening to.
        let wanted = active.map(effective)
        video.load(wanted)
        let missing = wanted.filter { files[$0.id] == nil }
        downloadFailed = false
        if !missing.isEmpty {
            downloadBatches += 1
            loading = (0, missing.count)
            var done = 0
            await withTaskGroup(of: (String, URL?).self) { group in
                for track in missing {
                    group.addTask {
                        let url = try? await JamMediaCache.shared.localURL(
                            id: track.id, remote: track.audioUrl,
                            contentType: track.audioContentType, expectedBytes: track.audioBytes
                        )
                        return (track.id, url)
                    }
                }
                for await (id, url) in group {
                    done += 1
                    if let url { files[id] = url } else { downloadFailed = true }
                    if generation == syncGeneration { loading = (done, missing.count) }
                }
            }
            loading = nil
        }
        guard generation == syncGeneration, started else { return }

        let wasPlaying = isPlaying
        let songTime = engine.originMs + engine.positionMs
        let hadStems = engine.durationMs > 0
        // Read again NOW: while the stems downloaded a person may have moved a
        // take (a preview), or a frame may have changed the mix. The stems come
        // from what plays at this moment, not from what played when the sync began.
        let current = active.map(effective)
        video.load(current)
        let stems = JamMixRules.stems(current, files: files)
        if hadStems, !stems.isEmpty, missing.isEmpty, engine.holds(stems) {
            // Nothing the engine plays changed (the echo of a change this phone
            // made itself, a vote that moved a count): the song is not restarted.
            applyMix()
            return
        }
        let failures = engine.load(stems)
        unplayable = Set(failures.keys)
        applyMix()
        if hadStems {
            // The origin may have moved (a stem that starts earlier arrived):
            // keep the same moment of the SONG, not the same number.
            try? engine.seek(to: max(0, songTime - engine.originMs))
        }
        if wasPlaying { startPlayback(from: engine.positionMs) } else { video.park(atSongMs: engine.originMs + engine.positionMs) }
    }

    private func applyMix(only id: String? = nil) {
        for track in active where id == nil || track.id == id {
            engine.setMix(
                JamEngine.Mix(gain: effective(track).gain, volume: volume(track.id), muted: false),
                for: track.id
            )
            engine.setAudible(isAudible(track), for: track.id)
        }
    }

    // MARK: - Adjusting a take

    /// The take being adjusted, while its sheet is open.
    private(set) var adjustingId: String?
    /// The take being adjusted, as stored (nil once it is deleted, which closes
    /// the sheet that is bound to it).
    var adjustingTrack: JamTrack? { adjustingId.flatMap { id in tracks.first { $0.id == id } } }
    /// What each adjusted take sounds like right now, before anything is saved.
    /// Local to this phone, like a mute: only "Save" tells the server.
    @ObservationIgnored private var previews: [String: JamTrackPlacement] = [:]
    /// The take was out of the mix, so opening the adjuster put it on to be
    /// heard (`audition`); closing takes it off again.
    @ObservationIgnored private var auditionedForAdjust: JamTrack?
    @ObservationIgnored private var previewTask: Task<Void, Never>?
    /// How many `jam-song-updated` frames of this song have arrived (see `applySongEdit`).
    @ObservationIgnored private var songFrameRevision = 0
    /// How many updates of each take have arrived as frames (see `saveAdjustment`).
    @ObservationIgnored private var trackRevisions: [String: Int] = [:]
    @ObservationIgnored private var lastPreviewApply = Date.distantPast
    /// A preview moved the song in time and has not been heard yet.
    @ObservationIgnored private var previewPlacementDirty = false
    /// How often a drag may restart the song: it is rescheduled from the file
    /// each time, which is cheap, and a finger moves faster than a restart helps.
    static let previewInterval: TimeInterval = 0.06

    /// The track as the engine should play it: its stored numbers, or the
    /// preview of an adjustment in progress.
    func effective(_ track: JamTrack) -> JamTrack {
        guard let preview = previews[track.id] else { return track }
        var heard = track
        heard.offsetMs = preview.offsetMs
        heard.trimStartMs = preview.trimStartMs
        heard.trimEndMs = preview.trimEndMs
        heard.gain = preview.gain
        return heard
    }

    /// Open the adjuster on one of this person's takes. A take out of the mix
    /// is put on, for this phone only, so what they change is what they hear.
    func beginAdjust(_ track: JamTrack) {
        guard canAdjust(track) else { return }
        if !track.inMix, !isAuditioned(track) {
            auditionedForAdjust = track
            audition(track)
        } else {
            auditionedForAdjust = nil
        }
        adjustingId = track.id
    }

    /// The adjuster closed (saved, or "Back to saved"): what was previewed is
    /// put back to what is stored, which is a no-op after a save because the
    /// stored numbers ARE the preview by then.
    func endAdjust() {
        guard let id = adjustingId else { return }
        adjustingId = nil
        clearPreview(trackId: id)
        if let track = auditionedForAdjust, isAuditioned(track) { audition(track) }
        auditionedForAdjust = nil
    }

    /// Hear these edits at once: the volume now, the placement within a frame
    /// of the drag (restarting the song at the same moment of the song, with a
    /// trailing apply so the last position is always heard).
    func preview(_ track: JamTrack, edits: JamClipEdits) {
        let next = edits.placed(track)
        let gainChanged = (previews[track.id]?.gain ?? track.gain) != next.gain
        let moved = previews[track.id].map { $0.offsetMs != next.offsetMs || $0.trimStartMs != next.trimStartMs || $0.trimEndMs != next.trimEndMs }
            ?? (next.offsetMs != track.offsetMs || next.trimStartMs != track.trimStartMs || next.trimEndMs != track.trimEndMs)
        previews[track.id] = next
        if moved { previewPlacementDirty = true }
        // A drag of the clip changes no volume: only the edited take's mix is
        // touched, and only when its gain moved, not every stem on every tick.
        if gainChanged { applyMix(only: track.id) }
        if previewPlacementDirty { flushPreviewSoon() }
    }

    /// Put a take back to its stored numbers in the engine.
    func clearPreview(trackId: String) {
        guard previews.removeValue(forKey: trackId) != nil else { return }
        previewPlacementDirty = true
        applyMix()
        applyPreviewPlacement()
    }

    private func flushPreviewSoon() {
        let since = Date().timeIntervalSince(lastPreviewApply)
        if since >= Self.previewInterval {
            applyPreviewPlacement()
        } else if previewTask == nil {
            previewTask = Task { [weak self] in
                try? await Task.sleep(for: .seconds(Self.previewInterval - since))
                guard !Task.isCancelled, let self else { return }
                self.previewTask = nil
                self.applyPreviewPlacement()
            }
        }
    }

    /// Hand the engine the previewed places and carry on from the same moment
    /// of the SONG (the earliest heard sample may have moved, which moves the
    /// number that "the same position" is).
    private func applyPreviewPlacement() {
        previewTask?.cancel()
        previewTask = nil
        guard started, previewPlacementDirty else { return }
        previewPlacementDirty = false
        lastPreviewApply = Date()
        let wanted = active.map(effective)
        let stems = JamMixRules.stems(wanted, files: files)
        guard !stems.isEmpty, !engine.holds(stems) else { return }
        let wasPlaying = isPlaying
        let songTime = engine.originMs + engine.positionMs
        video.load(wanted)
        engine.place(stems)
        let target = max(0, min(engine.durationMs, songTime - engine.originMs))
        if wasPlaying {
            startPlayback(from: target)
        } else {
            try? engine.seek(to: target)
            video.park(atSongMs: engine.originMs + engine.positionMs)
        }
        seekRevision += 1
    }

    /// Send the edits. The answer is applied to the song the way its frame is,
    /// idempotent by id, so the lane moves without waiting for the socket; the
    /// engine already plays the saved numbers (they were the preview), so
    /// nothing restarts. Throws what the server said.
    func saveAdjustment(_ track: JamTrack, patch: JamTrackPatchBody) async throws {
        guard let session else { throw APIError.transport("No session") }
        let revision = trackRevisions[track.id, default: 0]
        let answer = try await session.api.updateJamTrack(id: track.id, patch: patch)
        // A track has no version number, so "is the answer older than the screen"
        // is read from the screen: if a frame moved this take WHILE the request was
        // out, and what it moved it to is not this answer's own numbers, a later
        // change from another session got here first. The answer is then not laid
        // over it (the frame is what the song holds); the preview is dropped and
        // the engine follows the stored take.
        let now = tracks.first { $0.id == track.id }.map(JamStoredTake.init)
        let superseded = now != nil && trackRevisions[track.id, default: 0] != revision && now != JamStoredTake(answer.track)
        if !superseded {
            var next = state
            next.apply(.trackUpdated(channelId: channel.id, song: answer.song, track: answer.track), auditioned: Set(auditioning.values))
            state = next
        }
        clearPreview(trackId: track.id)
        await syncEngine()
    }

    /// Read just before a song write is sent; hand it back to `applySongEdit`.
    func songWriteRevision() -> Int { songFrameRevision }

    /// Show a song the server answered an edit with (the title, the artist or
    /// the cover): applied like `jam-song-updated`, which the writer's own
    /// socket gets too.
    func applySongEdit(_ song: JamSongSummary, sentAt revision: Int? = nil) {
        // An answer that left the server before a newer change (another moderator,
        // whose frame already arrived) is older than what is on screen: it does not
        // go over it. The bump is the song's `updatedAt`, and two changes can share
        // one (the clock has a resolution), so on a tie the order is the one this
        // phone saw: an answer to a request sent BEFORE a song frame arrived
        // (`sentAt` is `songWriteRevision()` when it was sent) is the older.
        guard song.updatedAt >= state.song.updatedAt else { return }
        if song.updatedAt == state.song.updatedAt, let revision, revision != songFrameRevision { return }
        var next = state
        next.apply(.songUpdated(channelId: channel.id, song: song))
        state = next
    }

    /// The server refused an edit as not this person's to make: what they may
    /// do on this song is read again, because it was wrong.
    func refreshPermissions() async {
        await load()
    }

    /// `GET /api/jam/config` again: the operator flips the flag per server with no
    /// deploy, so a song that stays open (or comes back to the foreground) must not
    /// keep offering what the server now refuses.
    func refreshConfig() async {
        guard let session else { return }
        // A failed read is "do not know", not "off": the answer that hides the
        // pencil is the server's, never a lost connection's.
        let query = [URLQueryItem(name: "serverId", value: server.id)]
        let fresh: JamConfig? = try? await session.api.get("/api/jam/config", query: query)
        if let fresh, fresh != config { config = fresh }
    }

    // MARK: - Transport

    func togglePlay() {
        isPlaying ? pause() : play()
    }

    func play() {
        guard !isPlaying else { return }
        guard engine.durationMs > 0 else {
            // Nothing loaded yet: load, then play.
            let mine = lifecycle
            Task {
                await syncEngine()
                // The screen may have gone while the stems downloaded: a song
                // that started after its screen left would take the audio
                // session with nobody there to release it.
                guard mine == lifecycle, started else { return }
                if engine.durationMs > 0 { startPlayback(from: engine.positionMs >= engine.durationMs ? 0 : engine.positionMs) }
            }
            return
        }
        // Parked at the end: from the top.
        let from = engine.positionMs >= engine.durationMs - 5 ? 0 : engine.positionMs
        startPlayback(from: from)
    }

    func startPlayback(from positionMs: Double) {
        guard started else { return }
        audioSession.activate(callActive: callActive)
        do {
            let host = try startEngine?(positionMs) ?? engine.play(from: positionMs)
            isPlaying = true
            video.play(
                atSongMs: engine.originMs + positionMs, startHostTime: host,
                latencySeconds: audioSession.outputLatencySeconds
            )
            startTicker()
            installLockScreen()
            publishNowPlaying(force: true)
        } catch {
            isPlaying = false
            audioSession.deactivate()
            notice = String(localized: "Could not start the audio. Try again.")
        }
    }

    func pause() { pauseInternal(keepSession: true) }

    private func pauseInternal(keepSession: Bool) {
        guard isPlaying else { return }
        engine.pause()
        video.pause()
        isPlaying = false
        ticker?.cancel()
        seekRevision += 1
        publishNowPlaying(force: true)
    }

    /// Scrubbing: move the playhead (and restart if playing).
    func seek(to positionMs: Double) {
        let clamped = max(0, min(positionMs, durationMs))
        let wasPlaying = isPlaying
        if wasPlaying {
            startPlayback(from: clamped)
        } else {
            try? engine.seek(to: clamped)
            video.park(atSongMs: engine.originMs + clamped)
        }
        seekRevision += 1
        publishNowPlaying(force: true)
    }

    private func engineStopped() {
        isPlaying = false
        video.pause()
        ticker?.cancel()
        seekRevision += 1
        publishNowPlaying(force: true)
    }

    private func startTicker() {
        ticker?.cancel()
        ticker = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(250))
                guard let self, !Task.isCancelled else { return }
                self.tick()
            }
        }
    }

    private func tick() {
        guard isPlaying else { return }
        if engine.positionMs >= engine.durationMs - 2 {
            engine.finish()
            video.pause()
            video.park(atSongMs: engine.originMs + engine.durationMs)
            isPlaying = false
            ticker?.cancel()
            seekRevision += 1
            publishNowPlaying(force: true)
            return
        }
        video.correctDrift(
            songMs: engine.originMs + engine.positionMs,
            latencySeconds: audioSession.outputLatencySeconds
        )
        publishNowPlaying(force: false)
    }

    // MARK: - Mix controls (local)

    func toggleMute(_ track: JamTrack) {
        if muted.contains(track.id) { muted.remove(track.id) } else { muted.insert(track.id) }
        applyMix()
    }

    func toggleSolo(_ track: JamTrack) {
        if soloed.contains(track.id) { soloed.remove(track.id) } else { soloed.insert(track.id) }
        applyMix()
    }

    func setVolume(_ value: Double, for track: JamTrack) {
        volumes[track.id] = max(0, min(1, value))
        applyMix()
    }

    /// Hear a competing take in place of the in-mix one, on this phone only.
    func audition(_ track: JamTrack) {
        if auditioning[track.instrument] == track.id {
            auditioning.removeValue(forKey: track.instrument)
        } else {
            auditioning[track.instrument] = track.id
        }
        Task { await syncEngine() }
    }

    // MARK: - Server actions

    /// "Ouvir com a banda": the waiting part plays in place of the same
    /// instrument with the rest of the band, on this phone only, and the song
    /// starts if it was stopped. Again, and it is the band as it was.
    func hear(_ request: JamTrack) async {
        if isAuditioned(request) {
            auditioning.removeValue(forKey: request.instrument)
            await syncEngine()
            return
        }
        auditioning[request.instrument] = request.id
        await syncEngine()
        if !isPlaying { play() }
    }

    /// Aceitar: the part goes into the mix (`PATCH inMix: true`), the public sees
    /// it now, and the sender is told. Undo is offered for a few seconds.
    func accept(_ request: JamTrack) async {
        guard let session, requestBusy == nil else { return }
        requestBusy = request.id
        requestError = nil
        defer { requestBusy = nil }
        do {
            let reply = try await session.api.updateJamTrack(id: request.id, patch: .init(inMix: true))
            if auditioning[request.instrument] == request.id { auditioning.removeValue(forKey: request.instrument) }
            let effect = state.apply(.trackUpdated(channelId: channel.id, song: reply.song, track: reply.track))
            session.jamPublic.dropInboxTake(trackId: request.id)
            answer = JamAnswer(kind: .accepted, trackId: request.id, instrument: request.instrument, name: request.authorName)
            // The part is part of the song now: heard from the next play, with the band.
            if effect == .reloadStems { await syncEngine() }
        } catch {
            if Self.isMissing(error) { await partIsGone(request); return }
            requestError = JamRequestFailure(trackId: request.id, message: Self.message(for: error))
            session.jamPublic.waitingMayHaveChanged()
        }
    }

    /// Recusar, after the person confirmed: the recording is deleted (the API has
    /// no way to bring it back) and the sender is told. No undo.
    func decline(_ request: JamTrack) async {
        guard let session, requestBusy == nil else { return }
        requestBusy = request.id
        requestError = nil
        defer { requestBusy = nil }
        do {
            try await session.api.deleteJamTrack(id: request.id)
            if auditioning[request.instrument] == request.id { auditioning.removeValue(forKey: request.instrument) }
            var next = state
            let effect = next.apply(.trackDeleted(channelId: channel.id, song: state.song, trackId: request.id))
            state = next
            files.removeValue(forKey: request.id)
            session.jamPublic.dropInboxTake(trackId: request.id)
            answer = JamAnswer(kind: .refused, trackId: request.id, instrument: request.instrument, name: request.authorName)
            if effect == .reloadStems { await syncEngine() }
        } catch {
            if Self.isMissing(error) { await partIsGone(request); return }
            requestError = JamRequestFailure(trackId: request.id, message: Self.message(for: error))
            session.jamPublic.waitingMayHaveChanged()
        }
    }

    /// Desfazer, after Aceitar: the same take is taken out of the mix again and
    /// goes back to the queue. The sender's "entrou" item goes with it (the
    /// server voids it), and the inbox is read again because it is what lists a
    /// waiting part.
    func undoAccept(_ previous: JamAnswer) async {
        guard let session, requestBusy == nil, previous.kind == .accepted else { return }
        requestBusy = previous.trackId
        requestError = nil
        defer { requestBusy = nil }
        do {
            let reply = try await session.api.updateJamTrack(id: previous.trackId, patch: .init(inMix: false))
            let effect = state.apply(.trackUpdated(channelId: channel.id, song: reply.song, track: reply.track))
            answer = JamAnswer(kind: .undone, trackId: previous.trackId, instrument: previous.instrument, name: previous.name)
            // Back in the inbox at once, whatever the read that follows does.
            session.jamPublic.restoreInboxTake(JamPublicInboxItem(songId: song.id, songTitle: song.title, track: reply.track))
            session.jamPublic.waitingMayHaveChanged()
            if effect == .reloadStems { await syncEngine() }
        } catch {
            if Self.isMissing(error) { await partIsGone(JamTrack(id: previous.trackId, songId: song.id, authorId: "", instrument: previous.instrument)); return }
            requestError = JamRequestFailure(trackId: previous.trackId, message: Self.message(for: error))
            // The undo may have committed with its answer lost: ask where things stand.
            session.jamPublic.waitingMayHaveChanged()
        }
    }

    /// A part that no longer exists (a 404 on its answer): said where the block
    /// was, and the WHOLE song read again so no ghost chip, lane or "other take"
    /// is left behind.
    private func partIsGone(_ request: JamTrack) async {
        guard let session else { return }
        answer = JamAnswer(kind: .gone, trackId: request.id, instrument: request.instrument, name: request.authorName)
        if auditioning[request.instrument] == request.id { auditioning.removeValue(forKey: request.instrument) }
        files.removeValue(forKey: request.id)
        session.jamPublic.dropInboxTake(trackId: request.id)
        session.jamPublic.waitingMayHaveChanged()
        await load()
        await syncEngine()
    }

    private static func isMissing(_ error: Error) -> Bool {
        if case .notFound = error as? APIError { return true }
        return false
    }

    func clearAnswer() { answer = nil }
    func clearRequestError() { requestError = nil }

    func vote(_ track: JamTrack) async {
        guard let session, !busyVotes.contains(track.id) else { return }
        busyVotes.insert(track.id)
        defer { busyVotes.remove(track.id) }
        let want = !isVoted(track.id)
        // Optimistic: the count and the mark move at once, from the count as it
        // is NOW (a frame may have moved it since the row was drawn), and the
        // answer (or the failure) settles them.
        let current = state.tracks.first { $0.id == track.id }?.voteCount ?? track.voteCount
        var optimistic = state
        optimistic.apply(vote: JamVoteResponse(
            trackId: track.id, songId: song.id,
            voteCount: max(0, current + (want ? 1 : -1)), voted: want
        ))
        state = optimistic
        do {
            let answer = try await session.api.setJamVote(trackId: track.id, voted: want)
            state.apply(vote: answer)
        } catch {
            // The server may or may not have taken it: do not put a captured
            // count back over a newer one, ask where things stand.
            notice = Self.message(for: error)
            await reconcileVotes()
        }
    }

    func setInMix(_ track: JamTrack, _ inMix: Bool) async {
        guard let session else { return }
        do {
            let answer = try await session.api.updateJamTrack(id: track.id, patch: .init(inMix: inMix))
            let effect = state.apply(.trackUpdated(channelId: channel.id, song: answer.song, track: answer.track))
            if effect == .reloadStems { await syncEngine() }
        } catch {
            notice = Self.message(for: error)
        }
    }

    func deleteTrack(_ track: JamTrack) async {
        guard let session else { return }
        do {
            try await session.api.deleteJamTrack(id: track.id)
            // The frame carries the refreshed song; apply the removal now too,
            // idempotent by id, so the row goes without waiting for the socket.
            var next = state
            let effect = next.apply(.trackDeleted(channelId: channel.id, song: state.song, trackId: track.id))
            state = next
            files.removeValue(forKey: track.id)
            if effect == .reloadStems { await syncEngine() }
        } catch {
            notice = Self.message(for: error)
        }
    }

    /// Deletes the song. True when it is gone (the screen then closes).
    func deleteSong() async -> Bool {
        guard let session else { return false }
        do {
            try await session.api.deleteJamSong(id: song.id)
            return true
        } catch {
            notice = Self.message(for: error)
            return false
        }
    }

    func clearNotice() { notice = nil }
    func say(_ text: String) { notice = text }
    func clearFresh(_ id: String) { state.fresh.remove(id) }

    static func message(for error: Error) -> String {
        if let api = error as? APIError, let text = api.errorDescription { return text }
        return error.localizedDescription
    }

    // MARK: - Live frames

    func apply(_ event: RealtimeEvent) {
        guard case .jam(let frame) = event, frame.channelId == channel.id else { return }
        if isReading { bufferedFrames.append(frame) }
        // Every update of a take that arrives is counted, so a request in flight can
        // tell "something changed it meanwhile" even when it changed back (A, B, A).
        if case .trackUpdated(_, _, let changed) = frame { trackRevisions[changed.id, default: 0] += 1 }
        if case .songUpdated(_, let changed) = frame, changed.id == song.id { songFrameRevision += 1 }
        noteWaitingMayHaveChanged(by: frame)
        var next = state
        var effect = next.apply(frame, auditioned: Set(auditioning.values))
        guard next != state else { return }
        state = next
        // A track that left must not be the one auditioned.
        let stillThere = auditioning.filter { entry in next.tracks.contains { $0.id == entry.value } }
        if stillThere != auditioning {
            // The take being auditioned was deleted: the in-mix take of its
            // instrument comes back, which is a change of stems.
            auditioning = stillThere
            effect = .reloadStems
        }
        switch effect {
        case .reloadStems:
            Task { await syncEngine() }
        case .levels:
            applyMix()
        case .none:
            break
        }
        if state.wasDeleted {
            pause()
            notice = String(localized: "This song was deleted.")
        }
    }

    /// A take of this song arrived out of the mix, or left: the inbox (the state
    /// the requests block reads) is read again, for the starter or a moderator
    /// only, since nobody else has an inbox.
    private func noteWaitingMayHaveChanged(by frame: JamFrame) {
        guard viewer.isAuthor || viewer.canModerate else { return }
        switch frame {
        case .trackAdded(_, let changed, let track), .trackUpdated(_, let changed, let track):
            if changed.id == song.id, !track.inMix || pendingTrackIds.contains(track.id) {
                session?.jamPublic.waitingMayHaveChanged()
            }
        case .trackDeleted(_, let changed, let id):
            if changed.id == song.id, pendingTrackIds.contains(id) { session?.jamPublic.waitingMayHaveChanged() }
        default:
            break
        }
    }

    // MARK: - System

    private func observeSystem() {
        interruptionObserver = NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification, object: nil, queue: .main
        ) { [weak self] note in
            let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
            guard raw == AVAudioSession.InterruptionType.began.rawValue else { return }
            MainActor.assumeIsolated { self?.pause() }
        }
        // Headphones pulled out: a song does not blast out of the speaker.
        routeObserver = NotificationCenter.default.addObserver(
            forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main
        ) { [weak self] note in
            let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
            guard raw == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue else { return }
            MainActor.assumeIsolated { self?.pause() }
        }
    }

    private func installLockScreen() {
        guard audioSession.ownsLockScreen else { return }
        JamNowPlaying.installCommands(
            play: { [weak self] in self?.play() },
            pause: { [weak self] in self?.pause() },
            seek: { [weak self] ms in self?.seek(to: ms) }
        )
    }

    private func publishNowPlaying(force: Bool) {
        guard audioSession.ownsLockScreen else { return }
        guard force || Date().timeIntervalSince(lastNowPlaying) > 1 else { return }
        lastNowPlaying = Date()
        JamNowPlaying.publish(
            // the lock screen draws each in its own field: dropped controls only
            title: JamBidi.clean(song.title),
            artist: (song.artist ?? song.authorName).map(JamBidi.clean),
            positionMs: engine.positionMs,
            durationMs: engine.durationMs,
            isPlaying: isPlaying
        )
    }
}
