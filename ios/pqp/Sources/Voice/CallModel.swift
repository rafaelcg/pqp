import Foundation
import Observation
import AVFoundation
import CoreVideo
import QuartzCore
import WebRTC
import CallKit

/// Owns the one DM call this device can be in.
///
/// A conversation call is a voice room on the conversation's channel id — same
/// join, same mesh, same signalling as a server voice channel — plus a *ring*:
/// the caller joins first and tells the server to buzz everyone who is not in
/// the room yet. That is the whole difference, and it is why this is a separate
/// model from `VoiceModel` rather than a mode of it: a voice channel is a place
/// you walk into, a call is something that happens *to* you, so its state has to
/// outlive whichever screen you are looking at.
///
/// Long-lived and app-wide, therefore: it is injected at the root and holds its
/// realtime handler for the whole session, because `call-incoming` has to be
/// caught wherever the user is.
@MainActor
@Observable
final class CallModel {
    /// `didSet` rather than a line in `hangUp`, because a call has more endings
    /// than it has handlers: hanging up, the far end leaving, a ring that ran
    /// out, being displaced by another voice room. Every one of them moves the
    /// phase, so that is where the rating hangs.
    private(set) var phase: CallPhase = .idle {
        didSet {
            guard phase != oldValue else { return }
            if phase.isInRoom {
                noteCallProgress()
            } else if oldValue.isInRoom {
                endCallRating()
            }
        }
    }
    private(set) var conversationId: String?
    /// Who we are talking to, for the avatars and the title. Synthesised from
    /// the ring when we answer a call for a conversation this device has never
    /// opened.
    private(set) var conversation: DmSummary?
    private(set) var peers: [VoicePeerState] = [] {
        didSet { noteCallProgress() }
    }
    /// Per-peer incoming video, already sorted into camera vs screen share by
    /// `VoiceClient`. Screen shares are view-only on iOS — see `toggleCamera`.
    private(set) var video: [String: PeerVideo] = [:] {
        didSet { noteCallProgress() }
    }
    /// Our own capture, for the self preview. Never sent to a renderer twice.
    private(set) var localCamera: VideoFeed?
    /// What `welcome` said this room runs on. Nil until it has.
    private(set) var transport: VoiceRoomTransport?
    /// Rings arriving at this device, oldest first. Not call state of ours until
    /// one is accepted, so it survives starting/ending unrelated calls.
    private(set) var incoming: [IncomingCall] = []
    /// Conversation ids CallKit is currently presenting as a system incoming
    /// call. A ring in here still lives in `incoming` (so a lock-screen
    /// answer/decline finds it) but is kept off the in-app banner, which
    /// would otherwise be a second, redundant incoming-call surface — the
    /// double ring users reported. See `incomingCallBannerRing`.
    private(set) var presentedByCallKit: Set<String> = []
    private(set) var declinedUserIds: Set<String> = []
    /// When the *conversation* became a call — i.e. when somebody else arrived.
    /// Ringing has no duration worth showing.
    private(set) var startedAt: Date?
    private(set) var selfPeerId: String?
    private(set) var errorMessage: String?
    /// The room moved onto the voice server mid call, and this says why.
    /// See `VoiceModel.transportNotice`; a group call promotes at four people
    /// exactly like a voice channel does.
    private(set) var transportNotice: String?
    private(set) var isCameraOn = false
    /// The roster, by peer id: mute badges and the screen-share flag.
    private(set) var roster: [String: VoiceParticipant] = [:]
    /// Outgoing screen share, driven by the ReplayKit bridge.
    let screenShare = ScreenShareController()
    /// SPEAK as the server resolved it for us. A DM call has no roles, so
    /// this is true in practice; it is read all the same so the two rooms
    /// obey one rule (`screenShareIsOffered`).
    private(set) var canSpeak = true
    /// The STREAM grant, separate from SPEAK. Always true in a conversation
    /// call today (`transport-policy.ts` gives one no roles), and read off the
    /// wire rather than assumed so that stays true by evidence.
    private(set) var canStream = true

    var offersScreenShare: Bool {
        // STREAM, not SPEAK. See `VoiceModel.offersScreenShare`.
        screenShareIsOffered(isAvailable: screenShare.isAvailable, canSpeak: canStream)
    }

    var isMuted = false {
        didSet {
            guard isMuted != oldValue else { return }
            Task {
                // Both transports; the idle one holds no track and no-ops.
                await voice.setMuted(isMuted)
                await sfu.setMuted(isMuted)
                await session?.realtime.setVoiceState(muted: isMuted, deafened: false)
            }
        }
    }

    /// Speaker or earpiece. A DM call is the one place on this platform where
    /// the earpiece is a reasonable default — but the far end is often on a
    /// laptop, so it stays a control rather than a guess.
    var isSpeakerOn = true {
        didSet {
            guard isSpeakerOn != oldValue else { return }
            Task {
                await voice.setSpeaker(isSpeakerOn)
                await sfu.setSpeaker(isSpeakerOn)
            }
        }
    }

    /// Tucked into a banner so the chat underneath can be read. Session-scoped
    /// and deliberately not persisted: "let me read this during THIS call" is
    /// not an account setting.
    var isCollapsed = false

    /// A moderator muted us, per our own roster entry. Same rule as
    /// `VoiceModel`: the server holds the flag and refuses our unmute, so the
    /// control is disabled instead of pretending.
    private(set) var isServerMuted = false

    /// The DM mute button has always been live from the first frame of the
    /// call (muting before the room exists is harmless and sometimes the
    /// point), so the only thing that switches it off is a moderator.
    var canToggleMute: Bool {
        ServerMute.muteControlIsEnabled(connected: true, selfServerMuted: isServerMuted)
    }

    private let voice = VoiceClient()
    /// The SFU half. Idle in a mesh room; in a LiveKit room it is the media.
    /// See `VoiceModel` for the twin and for why the two are kept side by side.
    private let sfu = LiveKitVoiceClient()
    private var sfuJoin: Task<Void, Never>?
    private var sfuIsConnected = false
    /// The `/api/ice-servers` list fetched for the current join, kept so an
    /// SFU room built later in the same join gets the same list the mesh
    /// would, with no second fetch.
    private var iceServers: [IceServerConfig] = []
    /// Whether this DEPLOYMENT has an SFU. Kept for symmetry with
    /// `VoiceModel`, and deliberately not the answer on its own.
    private var deploymentRunsLiveKit = false
    /// What this build promises the server about holding its seat.
    ///
    /// FALSE ON A COLD JOIN, ALWAYS, and that is the fix rather than an
    /// oversight: `transport-policy.ts` pins every conversation call to mesh
    /// before it looks at anything else, and this client cannot resume a mesh
    /// room. Reading the deployment's backend here is what left a seat nobody
    /// was in behind every DM call on production for 90 seconds.
    private var declaresResume: Bool {
        declaresVoiceResume(
            roomKind: .conversation,
            knownTransport: transport,
            deploymentRunsLiveKit: deploymentRunsLiveKit
        )
    }
    private var resumeClaim: VoiceResumeClaim?
    private var session: SessionStore?
    /// Reports this call to CallKit and carries out what CallKit asks back.
    /// See `CallKitCoordinator` and `docs/IOS_CALLKIT.md`. Weak and optional:
    /// a call this device places is a real call with or without it.
    private weak var callKit: CallKitCoordinator?
    private static let handlerKey = "dm-call"
    /// Send `call-ring` when `welcome` lands — set only for a call we placed.
    private var ringOnWelcome = false
    /// The camera the user asked for before the room existed (the video button).
    private var wantsCamera = false
    /// Peers the server says are in the room. `peers` is the *mesh's* view and
    /// arrives a beat later; this is what decides "did everyone leave".
    private var knownPeerIds: Set<String> = []
    private var ringTimeout: Task<Void, Never>?
    private var endedReset: Task<Void, Never>?
    /// Accumulates the shape of the call while it runs. Ignored by Observation
    /// on purpose: it changes on nearly every peer event and nothing should
    /// redraw because a high-water mark moved.
    @ObservationIgnored private var ratingTracker = CallRatingTracker()
    @ObservationIgnored private weak var ratings: CallRatingModel?

    // MARK: - Lifecycle

    /// Register the one long-lived handler. Idempotent: called from the root
    /// view's `task`, which re-runs on every re-entry into the signed-in shell.
    func attach(session: SessionStore, ratings: CallRatingModel? = nil, callKit: CallKitCoordinator? = nil) {
        self.session = session
        if let ratings { self.ratings = ratings }
        if let callKit {
            self.callKit = callKit
            callKit.callDelegate = self
        }
        configureScreenShare()
        session.eventHandlers[Self.handlerKey] = { [weak self] event in
            self?.apply(event)
        }
    }

    /// Place a call. `withVideo` opens the camera as soon as the room exists.
    func start(conversation: DmSummary, withVideo: Bool) async {
        guard !phase.isLive else { return }
        reset()
        self.conversation = conversation
        conversationId = conversation.channelId
        ringOnWelcome = true
        wantsCamera = withVideo
        phase = .connecting
        // Always false, regardless of `withVideo`: the provider configuration
        // (`CXProviderConfiguration.pqp`) declares `supportsVideo = false` on
        // purpose (CallKit's own chrome has no picture to back), and a
        // CXStartCallAction claiming video against a provider that says it
        // does not support video is a contract CallKit can reject or handle
        // inconsistently (Farol review, PR 680). The in-app stage's camera is
        // unaffected either way -- this only controls the system UI's own
        // "video call" framing.
        callKit?.reportOutgoingCall(
            room: .conversation(conversation.channelId),
            displayName: conversation.title,
            hasVideo: false
        )
        await connect()
    }

    /// Answer a ring. There is no accept frame — joining the room *is* the
    /// answer, and the server reads it as one (`noteConversationCallJoin`).
    func accept(_ call: IncomingCall, withVideo: Bool) async {
        dismiss(call.conversationId)
        guard !phase.isLive else { return }
        reset()
        conversationId = call.conversationId
        // Enough of a conversation to draw the stage. The chat screen has the
        // real summary when it is open; answering from the servers tab does not.
        conversation = DmSummary(
            channelId: call.conversationId,
            kind: call.kind,
            participants: [PublicUser(
                id: call.callerUserId,
                displayName: call.callerName,
                username: nil,
                tag: nil,
                avatarUrl: call.callerAvatarUrl
            )],
            lastMessageAt: nil,
            unread: DmUnread(count: 0, mentions: 0)
        )
        ringOnWelcome = false
        wantsCamera = withVideo
        phase = .connecting
        await connect()
    }

    /// Refuse a ring. The caller stops waiting for us and our other devices stop
    /// ringing; the call itself continues for anyone else in it.
    ///
    /// The decline frame goes out BEFORE the CallKit ring is removed, not
    /// after (Farol review, PR 680): unlike a live call's own hang-up, where
    /// the peer connection itself tells the other side we left, a caller who
    /// has not been answered yet has no OTHER signal that we declined until
    /// their own ring timeout fires. `call-decline` has no ack in the
    /// protocol to actually wait on, so this reorder closes the specific
    /// window it can (removing the ring before the frame is even attempted),
    /// not the (unfixable without a protocol change) case of the frame being
    /// silently dropped in flight.
    func decline(_ call: IncomingCall) async {
        await session?.realtime.declineCall(conversationId: call.conversationId)
        callKit?.reportCallEnded(room: .conversation(call.conversationId), reason: .unanswered)
        dismiss(call.conversationId)
    }

    /// Drop the banner on this device only. No frame — everyone else keeps
    /// ringing and the call stays joinable from the conversation.
    func dismiss(_ conversationId: String) {
        incoming.removeAll { $0.conversationId == conversationId }
        presentedByCallKit.remove(conversationId)
    }

    /// The ring the in-app `IncomingCallBanner` should draw, if any: the
    /// oldest pending ring CallKit is not already presenting as a system call.
    /// While CallKit has the ring, our own banner would be the second half of
    /// the double notification, so it is held back here even though the ring
    /// stays in `incoming` for the lock-screen answer/decline path.
    var bannerRing: IncomingCall? {
        incomingCallBannerRing(incoming: incoming, presentedByCallKit: presentedByCallKit)
    }

    /// `cxEndReason` is CallKit's own call-log reason, distinct from `reason`
    /// (the in-app "ended" sentence): `.remoteEnded` for an ordinary hang-up,
    /// but `fail()` below passes `.failed` so a connection failure reads as
    /// one in Recents rather than as "call ended by the other person" (Farol
    /// review, PR 680).
    func hangUp(reason: String? = nil, cxEndReason: CXCallEndedReason = .remoteEnded) async {
        guard let conversationId else { return }
        // Read before `clearCallState()` below wipes it. Not called for a
        // CallKit-initiated end: the CXEndCallAction handler already forgot
        // this room, so this finds nothing left to report.
        callKit?.reportCallEnded(room: .conversation(conversationId), reason: cxEndReason)
        ringTimeout?.cancel()
        ringTimeout = nil
        sfuJoin?.cancel()
        sfuJoin = nil
        if isCameraOn {
            await session?.realtime.setCamera(streamId: nil)
        }
        // Unpublishes and stops listening. The *broadcast* is not ours to stop —
        // it is a system recording — but the track it feeds dies with the call,
        // and iOS keeps showing its own red indicator either way.
        await screenShare.disarm()
        await session?.realtime.leaveVoice()
        await voice.disconnectAll()
        await sfu.disconnect()
        clearCallState()
        phase = .ended(reason)
        // The closing sentence needs a moment to be read; then the stage goes
        // away on its own rather than leaving a dead screen to dismiss.
        endedReset?.cancel()
        endedReset = Task { [weak self] in
            try? await Task.sleep(for: .seconds(reason == nil ? 0.6 : 1.6))
            guard !Task.isCancelled, let self else { return }
            if case .ended = self.phase { self.phase = .idle }
        }
    }

    // MARK: - Controls

    /// True while a start or a stop is running. See `CameraGate`.
    private(set) var isCameraBusy = false
    private var cameraWatchdog: Task<Void, Never>?

    func toggleCamera() async {
        switch CameraGate.act(
            isOn: isCameraOn, isBusy: isCameraBusy,
            isLive: phase == .active || phase == .ringing,
            // A DM call has no roles, so the seat can always publish.
            canPublish: canStream
        ) {
        case .start: await enableCamera()
        case .stop: await disableCamera()
        case .ignore: return
        }
    }

    func flipCamera() async {
        if transport == .livekit {
            await sfu.flipCamera()
        } else {
            await voice.flipCamera()
        }
    }

    private func enableCamera() async {
        guard phase == .active || phase == .ringing else { return }
        isCameraBusy = true
        defer { isCameraBusy = false }
        guard await Self.requestCamera() else {
            errorMessage = CameraFailure.permission.message
            return
        }
        // Re-read: answering a permission alert takes as long as it takes, and
        // the call can end while it is up.
        guard phase == .active || phase == .ringing else { return }
        let started: (feed: VideoFeed, streamId: String)
        do {
            if transport == .livekit {
                started = try await sfu.startCamera()
            } else {
                let mesh = try await voice.startCamera()
                started = (.mesh(mesh.track.value), mesh.streamId)
            }
        } catch {
            errorMessage = (error as? CameraFailure ?? .captureFailed).message
            return
        }
        localCamera = started.feed
        isCameraOn = true
        errorMessage = nil
        // Mesh only: a LiveKit room's audio session belongs to the SDK, and
        // the mesh's `RTCAudioSession` writing a mode into it is a change
        // nothing asked for.
        if transport != .livekit {
            await voice.setVideoMode(true)
        }
        // The announcement is what lets the far end file the arriving track as a
        // face rather than a screen. Sent after the track is published rather
        // than before, because the capture id does not exist until then — the
        // receiver's roster re-check (`setPeerCameraStreamId`) is what makes
        // either ordering correct.
        await session?.realtime.setCamera(streamId: started.streamId)
        watchForFirstFrame()
    }

    private func disableCamera() async {
        isCameraBusy = true
        defer { isCameraBusy = false }
        cameraWatchdog?.cancel()
        cameraWatchdog = nil
        isCameraOn = false
        localCamera = nil
        // Told before the track goes: a peer that sees the stream vanish with no
        // announcement reclassifies it as a screen share and draws a frozen frame.
        await session?.realtime.setCamera(streamId: nil)
        if transport == .livekit {
            await sfu.stopCamera()
        } else {
            await voice.stopCamera()
        }
        if transport != .livekit {
            await voice.setVideoMode(false)
        }
    }

    /// A capture that opened and sent nothing is still a failure. Same
    /// watchdog, same reasoning, as `VoiceModel.watchForFirstFrame`.
    private func watchForFirstFrame() {
        cameraWatchdog?.cancel()
        cameraWatchdog = Task { [weak self] in
            try? await Task.sleep(for: CameraFailure.firstFrameDeadline)
            guard !Task.isCancelled, let self, self.isCameraOn else { return }
            let sawFrames = self.transport == .livekit
                ? await self.sfu.cameraHasFrames()
                : await self.voice.cameraHasFrames()
            guard !Task.isCancelled, self.isCameraOn, !sawFrames else { return }
            self.errorMessage = CameraFailure.noFrames.message
        }
    }

    // MARK: - Derived, for the stage

    /// Whether this call belongs to a given chat screen.
    func isCurrent(_ channelId: String) -> Bool {
        conversationId == channelId && phase.isLive
    }

    /// Screens currently on the wire. The server caps concurrent shares (two
    /// on mesh, four on LiveKit); the phone still shows one at a time.
    var focusedScreenPeerId: String?

    var screenPresenters: [(peerId: String, name: String, track: VideoFeed)] {
        peers.compactMap { peer in
            guard let screen = video[peer.peerId]?.screen else { return nil }
            return (peer.peerId, peer.displayName, screen)
        }
    }

    var resolvedScreenFocus: String? {
        if let focused = focusedScreenPeerId,
           video[focused]?.screen != nil {
            return focused
        }
        return screenPresenters.first?.peerId
    }

    var remoteScreen: VideoFeed? {
        if let focused = resolvedScreenFocus {
            return video[focused]?.screen
        }
        return nil
    }

    /// Whose screen it is, for the presenter line.
    var presenterName: String? {
        guard let focused = resolvedScreenFocus else { return nil }
        return screenPresenters.first(where: { $0.peerId == focused })?.name
    }

    func focusScreen(_ peerId: String) {
        focusedScreenPeerId = peerId
    }

    var layout: CallStageLayout {
        callStageLayout(remoteCount: peers.count, hasScreenShare: remoteScreen != nil)
    }

    var title: String {
        conversation?.title ?? String(localized: "Call")
    }

    /// The person on the other end of a 1:1, for the ring avatar.
    var counterpart: PublicUser? { conversation?.participants.first }

    func camera(for peerId: String) -> VideoFeed? { video[peerId]?.camera }

    func isMuted(_ peerId: String) -> Bool { roster[peerId]?.muted ?? false }

    /// Muted by a moderator rather than by themselves; drawn apart because
    /// one is undoable by the person and the other is not.
    func isServerMuted(_ peerId: String) -> Bool { roster[peerId]?.serverMuted ?? false }

    /// The roster entry that is us. See `VoiceModel.applySelf`; the rule is
    /// the same, and for the same reason the mic stays off when the flag
    /// clears rather than springing back mid-sentence.
    private func applySelf(_ participant: VoiceParticipant) {
        let wasServerMuted = isServerMuted
        isServerMuted = participant.serverMuted
        // Before the mute below, so the room already knows the mute is a
        // moderator's when it decides what that mute does to a share's sound.
        // A no-op on mesh and when nothing changed.
        let serverMuted = participant.serverMuted
        Task { await sfu.setSelfServerMuted(serverMuted) }
        guard participant.serverMuted, !wasServerMuted else { return }
        isMuted = ServerMute.selfMuted(currentlyMuted: isMuted, serverMuted: true)
    }

    // MARK: - Joining

    private func connect() async {
        guard let session, let conversationId else { return }
        guard await Self.requestMicrophone() else {
            fail(String(localized: "Microphone access is off. Enable it in Settings to call."))
            return
        }
        // Asked for before the room exists so the permission sheet is not the
        // first thing that happens *during* a live call.
        if wantsCamera {
            _ = await Self.requestCamera()
        }
        do {
            // Asked side by side, as `VoiceModel.join` does and for its reason.
            let api = session.api
            async let backendAnswer: VoiceBackendInfo? = try? await api.get("/api/voice/backend")
            let ice: IceServersResponse = try await api.get("/api/ice-servers")
            iceServers = ice.iceServers
            // Advisory only; see `declaresVoiceResume` for what it decides,
            // which for a conversation call is nothing at all until `welcome`
            // has spoken.
            let backend = await backendAnswer
            deploymentRunsLiveKit = backend?.runsLiveKit ?? false
            try await voice.startAudio()
            // "Mute microphone when joining voice" covers a DM call too, which
            // is how the web client reads it: `handleConversationCall` passes
            // the same `startMuted` its voice-channel join does. Applied
            // between the track existing and the room being joined; the
            // re-declaration on `welcome` is what tells the other end.
            isMuted = session.preferences.muteOnJoin ?? false
            await voice.setMuted(isMuted)
            await voice.setSpeaker(isSpeakerOn)
            await voice.configure(
                selfPeerId: "",
                iceServers: ice.iceServers,
                onStateChange: { [weak self] states in
                    Task { @MainActor in self?.peers = states }
                },
                signal: { [weak self] signal in
                    Task { @MainActor in await self?.relay(signal) }
                },
                onVideoChange: { [weak self] video in
                    Task { @MainActor in self?.video = video }
                },
                onSendStats: { snapshot in
                    Task { @MainActor in VideoSendReport.shared.apply(snapshot) }
                }
            )
            await voice.setVideoQuality(VideoQualitySettings.shared.quality)
            // Registered rather than observed in a view, because the one screen
            // that could observe it is routinely not on screen: a collapsed call
            // is still publishing a camera behind a chat transcript.
            VideoQualitySettings.shared.addListener(Self.handlerKey) { [weak self] quality in
                guard let self else { return }
                Task { await self.voice.setVideoQuality(quality) }
            }
            await sfu.configure(
                onStateChange: { [weak self] states in
                    Task { @MainActor in self?.peers = states }
                },
                onVideoChange: { [weak self] video in
                    Task { @MainActor in self?.video = video }
                }
            )
            await session.realtime.joinVoice(channelId: conversationId, declaresResume: declaresResume)
        } catch {
            fail((error as? APIError)?.errorDescription ?? error.localizedDescription)
        }
    }

    /// One moment of this call, for the rating that may follow it.
    ///
    /// The clock starts when we are actually in the room, not at `.connecting`:
    /// that phase is the microphone sheet and an ICE fetch, and counting it
    /// would let a slow permission prompt push a ten-second call over the
    /// one-minute gate.
    private var ratingSnapshot: CallSnapshot {
        CallSnapshot(
            peerCount: peers.count,
            usingSfu: transport == .livekit,
            screenSharing: remoteScreen != nil || screenShare.isSharing,
            channelId: conversationId
        )
    }

    private func noteCallProgress() {
        guard phase.isInRoom else { return }
        ratingTracker.observe(ratingSnapshot)
    }

    private func endCallRating() {
        ratings?.finish(&ratingTracker)
    }

    /// Wires the ReplayKit bridge to whichever transport the call runs on.
    /// See `VoiceModel` for the twin; the two rooms differ in everything but
    /// this.
    private func configureScreenShare() {
        screenShare.configure(
            onFrame: { [weak self] buffer, rotation in
                guard let self else { return }
                let timestamp = Int64(CACurrentMediaTime() * 1_000_000_000)
                let usesSfu = self.transport == .livekit
                Task {
                    if usesSfu {
                        await self.sfu.pushScreenFrame(
                            buffer, rotation: rotation, timeStampNs: timestamp
                        )
                    } else {
                        await self.voice.pushScreenFrame(
                            buffer, rotation: rotation, timeStampNs: timestamp
                        )
                    }
                }
            },
            onStart: { [weak self] in
                guard let self else { return }
                // On mesh this also asks for the voice server, so the share
                // can take its sound (`shareAudioNeedsSfu`). A DM call is
                // where that matters most: it is mesh by policy.
                await self.session?.realtime.setSharingScreen(
                    true, audioNeedsSfu: shareAudioNeedsSfu(transport: self.transport)
                )
                if self.transport == .livekit {
                    _ = await self.sfu.startScreenShare(
                        quality: VideoQualitySettings.shared.quality
                    )
                } else {
                    _ = await self.voice.startScreenShare()
                }
                // Our own share never touches `video`, which is the far end's
                // tracks, so this is the only place it can be recorded.
                self.noteCallProgress()
            },
            onStop: { [weak self] in
                guard let self else { return }
                await self.session?.realtime.setSharingScreen(false)
                await self.sfu.stopScreenShare()
                await self.voice.stopScreenShare()
            }
        )
    }

    private func relay(_ signal: VoiceClient.VoiceSignal) async {
        guard let session, let selfPeerId else { return }
        // Mesh signaling never leaves a room on the SFU. After a promotion the
        // server drops it anyway (`voice.meshRelayInSfuRoom`); an answer or a
        // late candidate from a mesh still being torn down is not sent at all.
        guard transport != .livekit else { return }
        switch signal {
        case .offer(let to, let sdp):
            await session.realtime.sendOffer(to: to, from: selfPeerId, sdp: sdp)
        case .answer(let to, let sdp):
            await session.realtime.sendAnswer(to: to, from: selfPeerId, sdp: sdp)
        case .candidate(let to, let sdp, let sdpMid, let index):
            await session.realtime.sendCandidate(
                to: to, from: selfPeerId, sdp: sdp, sdpMid: sdpMid, sdpMLineIndex: index
            )
        }
    }

    // MARK: - Events

    private func apply(_ event: RealtimeEvent) {
        switch event {
        // --- ringing, which arrives whether or not we are in a call ---
        case .callIncoming(let call):
            // Already in this exact call on this device: there is nothing to
            // answer, and a banner over your own call is nonsense.
            if conversationId == call.conversationId, phase.isLive { return }
            guard !incoming.contains(where: { $0.conversationId == call.conversationId })
            else { return }
            incoming.append(call)
            if let callKit {
                // CallKit is the system incoming-call UI (lock screen,
                // CarPlay, and a presentation over this app even when it is
                // foregrounded). Suppress our own banner while CallKit has
                // the ring, optimistically, so a call is never two competing
                // surfaces at once. If CallKit refuses the report, the
                // completion clears this and the in-app banner takes over.
                presentedByCallKit.insert(call.conversationId)
                callKit.reportIncomingCall(
                    room: .conversation(call.conversationId), callerName: call.callerName
                ) { [weak self] presented in
                    guard let self, !presented else { return }
                    self.presentedByCallKit.remove(call.conversationId)
                }
            }
            // Belt to the server's own 45s timer: if the cancellation frame is
            // lost to a reconnect, the banner must still go away. The CallKit
            // ring has to go with it -- the mirror of the same guard
            // `.callRingCancelled` below uses -- or the lock-screen/CarPlay
            // card outlives the in-app banner, the room stays reported as
            // ringing, and a later real ring for the same conversation is
            // deduplicated away before ever showing again (Farol review, PR
            // 680).
            Task { [weak self] in
                try? await Task.sleep(for: .seconds(callRingTimeout + 2))
                guard let self else { return }
                if self.conversationId != call.conversationId {
                    self.callKit?.reportCallEnded(room: .conversation(call.conversationId), reason: .unanswered)
                }
                self.dismiss(call.conversationId)
            }

        case .callRingCancelled(let conversationId, _):
            // Only for a ring we never answered: our own live call, if this
            // happens to name it, is not this device's business to end here.
            if self.conversationId != conversationId {
                callKit?.reportCallEnded(room: .conversation(conversationId), reason: .unanswered)
            }
            dismiss(conversationId)

        case .callDeclined(let conversationId, let userId):
            guard conversationId == self.conversationId else { return }
            declinedUserIds.insert(userId)
            // A 1:1 with the only callee refusing is over. In a group the call
            // stands — the others may still pick up.
            if conversation?.kind != "group", phase == .ringing {
                Task { await self.hangUp(reason: CallEndReason.declined) }
            }

        // --- the room ---
        case .ready:
            // The socket came back. In a LiveKit room the media is still up on
            // its own connection, so the seat is reclaimed with the claim the
            // last `welcome` issued and nothing is rebuilt unless the server
            // declines (see the `welcome` handler). On the mesh the server
            // dropped our peer with the socket and a reconnect mints a new peer
            // id, so the mesh is unusable and is rebuilt rather than resumed.
            // The ring is NOT re-sent either way: the server refuses a second
            // one, and the far end never stopped ringing.
            guard let conversationId, phase.isLive else { return }
            if transport == .livekit {
                let claim = resumeClaim
                Task {
                    await session?.realtime.joinVoice(
                        channelId: conversationId,
                        declaresResume: declaresResume,
                        resume: claim
                    )
                }
                return
            }
            Task {
                await voice.disconnectAll()
                self.localCamera = nil
                self.isCameraOn = false
                try? await voice.startAudio()
                // New track, same person: carry their mute onto it before the
                // rejoin can send a packet (see VoiceModel.apply(.ready)).
                await voice.setMuted(self.isMuted)
                await session?.realtime.joinVoice(
                    channelId: conversationId, declaresResume: declaresResume
                )
            }

        // `canSpeak` is ignored on purpose: a conversation call has no roles,
        // so the server always resolves it true there.
        case .voiceWelcome(let peerId, let voiceChannelId, let existing, let selfPeer, let transport,
                           let resumed, let resumeToken, _, _):
            guard voiceChannelId == conversationId else {
                // A `welcome` for somewhere else means this socket joined
                // another voice room, and the server keeps exactly one peer per
                // socket (`socketToPeerId`) — so our call's peer has already
                // been dropped and everyone else has seen us leave. Ending it
                // here is the difference between an honest hang-up and a stage
                // that keeps showing a call nobody is in.
                if phase.isLive {
                    Task { await self.hangUp(reason: CallEndReason.ended) }
                }
                return
            }
            // The room's transport is the server's to pin and binding on us.
            // We declare what we can run at join so a current server refuses
            // us before a peer exists; this is the belt to that suspender.
            let plan = VoiceTransportPlan(transport: transport)
            if case .unsupported(let name) = plan {
                Task {
                    await session?.realtime.leaveVoice()
                    await voice.disconnectAll()
                }
                fail(String(localized: "This call runs on \(name), which the iOS app cannot join yet."))
                return
            }
            if let resumeToken {
                resumeClaim = VoiceResumeClaim(peerId: peerId, token: resumeToken)
            }
            let isResume = plan == .livekit && keepsSfuSession(
                resumed: resumed, welcomePeerId: peerId,
                currentPeerId: selfPeerId, sfuConnected: sfuIsConnected
            )
            self.transport = plan.transport
            selfPeerId = peerId
            canSpeak = selfPeer.canSpeak
            canStream = selfPeer.canStream
            // On the mesh the media is up the moment the first peer connects,
            // so the bridge can listen now. On LiveKit it waits for the room
            // (`startSfuSession`): armed before that, it would announce a
            // share no track can back yet. A resume already has the room.
            if plan == .mesh || isResume { screenShare.arm() }
            knownPeerIds = Set(existing.map(\.peerId))
            for participant in existing { roster[participant.peerId] = participant }
            applySelf(selfPeer)
            if existing.isEmpty {
                phase = .ringing
            } else {
                phase = .active
                startedAt = startedAt ?? Date()
                // `conversationId`, matching the room `reportOutgoingCall`
                // registered this call under (and the sibling call at
                // `.voicePeerJoined` below) -- not `voiceChannelId` directly.
                // The two are provably equal at this point (the guard above
                // already returned otherwise), but writing the variable this
                // call was actually keyed on removes any need to trace that
                // guard to see it (Farol review, PR 680).
                callKit?.reportConnected(room: .conversation(conversationId ?? voiceChannelId))
            }
            let shouldRing = ringOnWelcome
            ringOnWelcome = false
            Task {
                if plan == .livekit {
                    await sfu.setRoster(existing)
                } else {
                    await voice.setSelfPeerId(peerId)
                    for participant in existing {
                        await voice.connect(to: participant)
                        await voice.setPeerCameraStreamId(
                            participant.cameraStreamId, for: participant.peerId
                        )
                        await voice.setPeerScreenAudioStreamId(
                            participant.screenAudioStreamId, for: participant.peerId
                        )
                        await voice.setServerMuted(participant.serverMuted, for: participant.peerId)
                    }
                }
                if shouldRing {
                    await session?.realtime.ringCall(conversationId: voiceChannelId)
                }
                await session?.realtime.setVoiceState(muted: isMuted, deafened: false)
                // On LiveKit the camera waits for the media to be up; the join
                // task below turns it on once the room is connected.
                if plan == .mesh, wantsCamera, !isCameraOn {
                    wantsCamera = false
                    await enableCamera()
                }
            }
            if shouldRing { startRingTimeout() }
            if plan == .livekit, !isResume {
                startSfuSession(peerId: peerId, channelId: voiceChannelId)
            }

        case .voicePeerJoined(let participant):
            guard phase.isLive else { return }
            knownPeerIds.insert(participant.peerId)
            roster[participant.peerId] = participant
            ringTimeout?.cancel()
            ringTimeout = nil
            phase = .active
            startedAt = startedAt ?? Date()
            if let conversationId { callKit?.reportConnected(room: .conversation(conversationId)) }
            if transport == .livekit {
                Task { await sfu.setRoster([participant]) }
                return
            }
            Task {
                await voice.connect(to: participant)
                await voice.setPeerCameraStreamId(
                    participant.cameraStreamId, for: participant.peerId
                )
                await voice.setPeerScreenAudioStreamId(
                    participant.screenAudioStreamId, for: participant.peerId
                )
                await voice.setServerMuted(participant.serverMuted, for: participant.peerId)
            }

        // Same rule as `VoiceModel`: the tile's name and picture change, the
        // connection does not. No `voice.connect`, no ring bookkeeping. The
        // exception is `serverMuted`, which goes to the mixer: on mesh the
        // receiver is the only thing that can make a moderator's mute real.
        case .voicePeerUpdated(let participant):
            guard phase.isLive else { return }
            if participant.peerId == selfPeerId {
                applySelf(participant)
                return
            }
            guard roster[participant.peerId] != nil else { return }
            roster[participant.peerId] = participant
            if transport == .livekit {
                Task { await sfu.setRoster([participant]) }
            }
            Task {
                await voice.setPeerScreenAudioStreamId(
                    participant.screenAudioStreamId, for: participant.peerId
                )
                await voice.setServerMuted(participant.serverMuted, for: participant.peerId)
            }

        case .voicePeerLeft(let peerId):
            guard phase.isLive else { return }
            knownPeerIds.remove(peerId)
            roster[peerId] = nil
            Task {
                await voice.remove(peerId: peerId)
                await sfu.forgetPeer(peerId)
            }
            // The last person left. A 1:1 with nobody on the other end is over —
            // sitting on an empty stage waiting for a rejoin that has no reason
            // to come is the worse of the two guesses.
            if knownPeerIds.isEmpty, phase == .active {
                Task { await self.hangUp(reason: CallEndReason.ended) }
            }

        case .voiceRoster(let voiceChannelId, let participants):
            guard voiceChannelId == conversationId, phase.isLive else { return }
            for participant in participants {
                if participant.peerId == selfPeerId {
                    applySelf(participant)
                    continue
                }
                roster[participant.peerId] = participant
                Task {
                    await voice.setPeerCameraStreamId(
                        participant.cameraStreamId, for: participant.peerId
                    )
                    await voice.setPeerScreenAudioStreamId(
                        participant.screenAudioStreamId, for: participant.peerId
                    )
                    await voice.setServerMuted(participant.serverMuted, for: participant.peerId)
                }
            }
            if transport == .livekit {
                let others = participants.filter { $0.peerId != selfPeerId }
                Task { await sfu.setRoster(others) }
            }

        case .voiceRoomFull(let limit):
            guard phase.isLive else { return }
            fail(String(localized: "This call is full (max \(limit))."))

        case .voiceScreenShareDenied(let voiceChannelId):
            guard voiceChannelId == conversationId else { return }
            Task {
                await screenShare.refuse(message: String(
                    localized: "This call already has the maximum number of screen shares."
                ))
            }

        case .voiceCameraDenied(let voiceChannelId):
            guard voiceChannelId == conversationId else { return }
            Task {
                await disableCamera()
                errorMessage = String(
                    localized: "This call already has the maximum number of cameras."
                )
            }

        // The rejoin was refused and we are holding live media. Not in the
        // room, in nobody's roster, audible to nobody. See `VoiceModel`.
        case .voiceJoinRefused(let voiceChannelId, _):
            guard phase.isLive, voiceChannelId == conversationId else { return }
            resumeClaim = nil
            fail(String(localized: "Could not rejoin this call. Join again to come back."))

        case .voiceTransportUnsupported(let voiceChannelId, let transport, let reason):
            guard voiceChannelId == conversationId else { return }
            // See `VoiceModel`: `promoted` means we WERE in this call and the
            // seat was released because we did not follow the move, which this
            // build declares it can do. Saying the app "cannot join" a call it
            // was in a second ago reads as a bug rather than as an explanation.
            fail(
                reason == "promoted"
                    ? String(localized: "This call became a large room and this app could not follow it. Join again to come back.")
                    : String(localized: "This call runs on \(transport), which the iOS app cannot join yet.")
            )

        case .voiceTransportChanged(let voiceChannelId, let transport, let reason, let participants):
            followPromotion(
                voiceChannelId: voiceChannelId, transport: transport,
                reason: reason, participants: participants
            )

        // Mesh signalling, dropped in an SFU room by the server and by us.
        case .voiceOffer(let from, let sdp):
            guard phase.isLive, transport != .livekit else { return }
            Task { await voice.handleOffer(from: from, sdp: sdp) }

        case .voiceAnswer(let from, let sdp):
            guard phase.isLive, transport != .livekit else { return }
            Task { await voice.handleAnswer(from: from, sdp: sdp) }

        case .voiceCandidate(let from, let payload):
            guard phase.isLive, transport != .livekit else { return }
            Task { await voice.handleCandidate(from: from, payload: payload) }

        default:
            break
        }
    }

    // MARK: - SFU

    /// The media half of a LiveKit join. See `VoiceModel.startSfuSession` for
    /// the contract; the one difference here is the ending, which is a hang-up
    /// with the failure as its reason rather than a `.failed` status.
    ///
    /// `promoted` is the mid-call version (`followPromotion`). The status guard
    /// needs no adjusting here, unlike `VoiceModel`'s, because `phase.isLive`
    /// is already true on both paths: a promotion never left the call. What it
    /// adds is restarting the screen capture on the new transport, and the
    /// failure sentence, which cannot say "you have not joined this call"
    /// about a call somebody was in.
    private func startSfuSession(peerId: String, channelId: String, promoted: Bool = false) {
        // Read before `connectSfu` tears the mesh down and the bridge starts
        // pushing frames at an SFU with no screen track to put them in.
        let wasSharing = promoted && screenShare.isSharing
        sfuJoin?.cancel()
        sfuJoin = Task { [weak self] in
            guard let self else { return }
            let outcome: Result<Void, SfuJoinError>
            var roomOpened = false
            do {
                try await withSfuTimeout {
                    try await self.connectSfu(peerId: peerId, channelId: channelId)
                }
                roomOpened = true
                // After the join clock, and with its own error: the room is up,
                // so a microphone that will not publish is not a voice server
                // that could not be reached. See `SfuMicrophoneOutcome`.
                // A call has no listen-only seat to keep, so every failure ends
                // it, each with its own sentence.
                let microphone = await self.sfu.publishMicrophone(muted: self.isMuted)
                if case .end(let error) = sfuMicrophoneDisposition(
                    microphone, wasMuted: self.isMuted, keepsSeat: false
                ) {
                    outcome = .failure(error)
                } else {
                    outcome = .success(())
                }
            } catch let error as SfuJoinError {
                outcome = .failure(error)
            } catch {
                outcome = .failure(.connect(String(describing: error)))
            }
            guard !Task.isCancelled, self.selfPeerId == peerId, self.phase.isLive else {
                // A room this attempt opened is let go, including one whose
                // microphone step decided to end it.
                if roomOpened { await self.sfu.disconnect() }
                return
            }
            switch outcome {
            case .success:
                self.sfuIsConnected = true
                // Idempotent, and on the promoted path deliberately so: the
                // bridge was already armed for the mesh, and re-arming it
                // would be what interrupted a live broadcast.
                self.screenShare.arm()
                if wasSharing {
                    // The broadcast never stopped; only the track its frames
                    // were going into did. `pushScreenFrame` publishes on the
                    // next frame, which is milliseconds away.
                    _ = await self.sfu.startScreenShare(
                        quality: VideoQualitySettings.shared.quality
                    )
                    await self.session?.realtime.setSharingScreen(true)
                }
                // Covers both the camera somebody asked for before the media
                // existed and, on the promoted path, the one that was running
                // on the mesh: `followPromotion` puts it back into this same
                // intent rather than adding a second way to say it.
                if self.wantsCamera, !self.isCameraOn {
                    self.wantsCamera = false
                    await self.enableCamera()
                }
            case .failure(let error):
                guard let message = sfuFailureMessage(error, promoted: promoted) else { return }
                // The behaviour this app had before it followed promotions:
                // the call ends rather than falling back to a mesh the rest of
                // the room has left.
                self.sfuIsConnected = false
                self.transportNotice = nil
                self.fail(message)
            }
        }
    }

    /**
     THE CALL MOVED ONTO THE VOICE SERVER AND WE KEEP OUR SEAT.

     A group call promotes at `MESH_ROOM_PROMOTION_SIZE` people exactly like a
     server voice channel, so this frame reaches a DM call too and the handling
     has to exist in both places. See `VoiceModel.followPromotion` for why the
     order is what it is; the only differences here are that the liveness test
     is `phase` and that a camera is restarted through `wantsCamera`, which is
     the intent this model already had for "turn it on once media is up".
     */
    private func followPromotion(
        voiceChannelId: String, transport: String, reason: String?,
        participants: [VoiceParticipant]
    ) {
        guard case .follow(let next) = voicePromotionAction(
            frameChannelId: voiceChannelId,
            frameTransport: transport,
            currentChannelId: conversationId,
            currentTransport: self.transport,
            isLive: phase.isLive,
            selfPeerId: selfPeerId
        ) else { return }
        guard let peerId = selfPeerId else { return }
        self.transport = next
        transportNotice = voicePromotionNotice(reason: reason)
        // Self included in this frame, unlike `welcome.peers`.
        let others = participants.filter { $0.peerId != peerId }
        knownPeerIds = Set(others.map(\.peerId))
        for participant in others { roster[participant.peerId] = participant }
        // The mesh capture dies with the mesh inside `connectSfu`, so the
        // button goes back to off and the intent is handed to the SFU join.
        //
        // ORDER IS LOAD BEARING: the intent has to be recorded before the flag
        // it is read from is cleared, or the camera goes off and never comes
        // back and nothing says so. `VoiceModel` keeps the same pair adjacent
        // inside `startSfuSession` for exactly this reason.
        if isCameraOn { wantsCamera = true }
        cameraWatchdog?.cancel()
        cameraWatchdog = nil
        localCamera = nil
        isCameraOn = false
        Task { await sfu.setRoster(others) }
        startSfuSession(peerId: peerId, channelId: voiceChannelId, promoted: true)
    }

    private func connectSfu(peerId: String, channelId: String) async throws {
        guard let session else { throw SfuJoinError.superseded }
        await voice.disconnectAll()
        sfuIsConnected = false
        let info: VoiceSessionInfo
        do {
            info = try await session.api.post(
                "/api/voice/token",
                body: VoiceSessionRequest(voiceChannelId: channelId, peerId: peerId)
            )
        } catch {
            throw SfuJoinError.token((error as? APIError)?.errorDescription ?? error.localizedDescription)
        }
        try Task.checkCancellation()
        try await sfu.connect(info, muted: isMuted, speaker: isSpeakerOn, iceServers: iceServers)
    }

    /// The caller's own 45s clock.
    ///
    /// The server ends the ring at `CALL_RING_TIMEOUT_MS` and records a missed
    /// call, but it only tells the people it *rang* — `endConversationRing`
    /// notifies `ring.rung`, which never includes the caller. Without this the
    /// calling side sits on "Calling…" forever.
    private func startRingTimeout() {
        ringTimeout?.cancel()
        ringTimeout = Task { [weak self] in
            try? await Task.sleep(for: .seconds(callRingTimeout))
            guard !Task.isCancelled, let self, self.phase == .ringing else { return }
            await self.hangUp(reason: CallEndReason.noAnswer)
        }
    }

    private func fail(_ message: String) {
        errorMessage = message
        Task { await hangUp(reason: message, cxEndReason: .failed) }
    }

    /// Everything about the call itself. `incoming` is deliberately spared: a
    /// second person ringing while this call ends is a separate invitation.
    private func clearCallState() {
        VideoQualitySettings.shared.removeListener(Self.handlerKey)
        VideoSendReport.shared.clear()
        cameraWatchdog?.cancel()
        cameraWatchdog = nil
        isCameraBusy = false
        conversationId = nil
        conversation = nil
        peers = []
        video = [:]
        roster = [:]
        localCamera = nil
        isCameraOn = false
        selfPeerId = nil
        transport = nil
        resumeClaim = nil
        sfuIsConnected = false
        knownPeerIds = []
        declinedUserIds = []
        transportNotice = nil
        startedAt = nil
        isCollapsed = false
        isMuted = false
        isServerMuted = false
        wantsCamera = false
        ringOnWelcome = false
    }

    private func reset() {
        endedReset?.cancel()
        clearCallState()
        errorMessage = nil
        phase = .idle
    }

    // MARK: - Permissions

    private static func requestMicrophone() async -> Bool {
        switch AVAudioApplication.shared.recordPermission {
        case .granted: return true
        case .denied: return false
        default:
            // The async form, not the completion-handler one: AVFoundation
            // calls that handler on a background queue, and a closure written
            // in this main-actor type would trip Swift 6's isolation check
            // there, the way WatchOrientation's geometry handler did.
            return await AVAudioApplication.requestRecordPermission()
        }
    }

    private static func requestCamera() async -> Bool {
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: return true
        case .denied, .restricted: return false
        default: return await AVCaptureDevice.requestAccess(for: .video)
        }
    }
}

// MARK: - CallKitRoomHandling

/// What CallKit asks this device to do to a DM call, from the lock screen,
/// CarPlay, Apple Watch or Siri. See `CallKitCoordinator`.
extension CallModel: CallKitRoomHandling {
    func callKitAnswer(_ room: CallKitRoom) {
        guard case .conversation(let id) = room,
              let ring = incoming.first(where: { $0.conversationId == id })
        else { return }
        Task { await accept(ring, withVideo: false) }
    }

    func callKitEnd(_ room: CallKitRoom) {
        guard case .conversation(let id) = room else { return }
        if conversationId == id, phase.isLive {
            Task { await hangUp() }
        } else if let ring = incoming.first(where: { $0.conversationId == id }) {
            Task { await decline(ring) }
        }
    }

    func callKitSetMuted(_ room: CallKitRoom, muted: Bool) {
        guard case .conversation(let id) = room, conversationId == id else { return }
        isMuted = muted
    }
}
