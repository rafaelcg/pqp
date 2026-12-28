import SwiftUI
import WebRTC

/// The voice channel stage.
///
/// Presented from the app root as a cover over whatever is on screen, the way
/// the DM call stage is, and for the same reason: the session belongs to the
/// process, not to the screen that started it. This view used to own its
/// `VoiceModel` and leave the room on disappear, so the one gesture a person
/// makes after joining, going back to read the transcript, hung up on them.
/// Now going back collapses the stage to a banner and the call goes on.
struct VoiceView: View {
    @Environment(SessionStore.self) private var session
    @Environment(CallRatingModel.self) private var ratings
    @Environment(VoiceModel.self) private var model
    @Environment(WatchPartyHostController.self) private var watchPartyHost
    let channel: Channel

    /// `nil` while the once-per-host-per-server streaming ack has not been
    /// resolved for this channel. Owned here, not by `WatchPartyHostControls`,
    /// because `controls` below reads it too: see that type's doc for why
    /// the real screen-share button is what the ack gates, rather than a
    /// second control drawn beside it.
    @State private var watchPartyShareCleared: Bool?

    var body: some View {
        ZStack {
            Palette.ink.ignoresSafeArea()

            VStack(spacing: 16) {
                // A share IS the screen while it lasts: the header shrinks to a
                // line and the people become a list under it. Discord makes the
                // same trade, for the same reason — a shared screen is unreadable
                // at thumbnail size and an avatar is not.
                if let screen = model.remoteScreen {
                    compactHeader
                    ScreenShareStage(
                        track: screen,
                        presenterName: model.presenterName,
                        presenters: model.screenPresenters.map {
                            ($0.peerId, $0.name)
                        },
                        focusedPeerId: model.resolvedScreenFocus,
                        onFocus: { model.focusScreen($0) }
                    )
                        .frame(maxHeight: 260)
                    // A rail rather than a grid: the screen is what people are
                    // looking at, and faces beside it are for knowing who is
                    // still here.
                    cameraRail
                    participants
                } else if model.hasCameras {
                    // Faces take the space the speaker icon had. That icon says
                    // "this is audio", which stops being true the moment anyone
                    // turns a camera on.
                    compactHeader
                    cameraGrid
                    participants
                } else {
                    header
                    participants
                }
                Spacer(minLength: 0)
                if let message = model.cameraError {
                    Text(message)
                        .font(Typography.caption)
                        .foregroundStyle(Palette.danger)
                        .multilineTextAlignment(.center)
                        .padding(.bottom, 6)
                }
                if model.isServerMuted {
                    ServerMuteNotice()
                }
                notices
                ScreenSharePresenterBanner(
                    isSharing: model.screenShare.isSharing,
                    errorMessage: model.screenShare.errorMessage,
                    isPictureOnly: model.transport == .mesh
                )
                if channel.isWatchParty {
                    WatchPartyHostControls(channel: channel, shareCleared: $watchPartyShareCleared)
                }
                controls
            }
            .animation(Motion.standard, value: model.remoteScreen != nil)
            .animation(Motion.standard, value: model.hasCameras)
            .padding(.horizontal, Metrics.hPadding)
            .padding(.top, 12)
            .padding(.bottom, 20)
        }
        .navigationTitle(channel.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                Button {
                    model.isCollapsed = true
                } label: {
                    Image(systemName: "chevron.down")
                        .font(.system(size: 15, weight: .bold))
                }
                .tint(Palette.paper)
                .accessibilityIdentifier("voice.collapse")
                .accessibilityLabel("Keep chatting")
            }
        }
        // Activities in the call: the strip when one runs in this room, and the
        // entry to start one. The pane presents from this stage while the call is
        // up (a screen can only show one cover at a time).
        .activities(
            channelId: channel.id, channelName: channel.name, serverId: channel.serverId,
            isVoice: true, origin: .call, voiceChannel: channel
        )
        // A no-op when the stage was merely reopened: `join` returns early for
        // the room we are already in.
        .task { await model.join(channel: channel, session: session, ratings: ratings) }
    }

    /// The sentences under the stage that are news rather than faults. Split out
    /// of `body` so the type checker has less to hold at once.
    @ViewBuilder
    private var notices: some View {
        // Not red: a listen-only seat is a rule, not a failure, and painting
        // it as one teaches people to ignore the colour that is supposed to
        // mean something went wrong.
        if let message = model.speakNotice {
            noticeLine(message, identifier: "voice.speakNotice")
        }
        // Same treatment as the speak notice, and for the same reason: the
        // room growing is news, not a fault, and the sentence is there to
        // explain the second of quiet while the media moves.
        if let message = model.transportNotice {
            noticeLine(message, identifier: "voice.transportNotice")
        }
        // Warning rather than danger: the call is up and working, only this
        // phone's voice is missing, and the unmute button is the way back.
        if model.status == .connected, let message = model.microphoneNotice {
            noticeLine(message, identifier: "voice.microphoneNotice", color: Palette.warning)
        }
    }

    private func noticeLine(
        _ message: String, identifier: String, color: Color = Palette.paperMuted
    ) -> some View {
        Text(message)
            .font(Typography.caption)
            .foregroundStyle(color)
            .multilineTextAlignment(.center)
            .padding(.bottom, 6)
            .accessibilityIdentifier(identifier)
    }

    /// What the header becomes once a shared screen owns the space.
    private var compactHeader: some View {
        Text(statusText)
            .font(Typography.caption)
            .foregroundStyle(statusColor)
    }

    private var header: some View {
        VStack(spacing: 8) {
            ZStack {
                Circle()
                    .fill(Palette.signal.opacity(0.12))
                    .frame(width: 96, height: 96)
                Image(systemName: "speaker.wave.2.fill")
                    .font(.system(size: 34))
                    .foregroundStyle(Palette.signal)
            }
            // A quiet pulse while connecting, so "joining" is legible without
            // a spinner competing with the participant list.
            .scaleEffect(model.status == .joining ? 0.94 : 1)
            .animation(
                model.status == .joining
                    ? .easeInOut(duration: 0.9).repeatForever(autoreverses: true)
                    : Motion.standard,
                value: model.status
            )

            Text(statusText)
                .font(Typography.callout)
                .foregroundStyle(statusColor)
                .animation(Motion.standard, value: model.status)
        }
    }

    private var statusText: String {
        switch model.status {
        case .idle: String(localized: "Not connected")
        case .joining: String(localized: "Connecting…")
        case .connected:
            model.peers.isEmpty
                ? String(localized: "You're the only one here")
                : String(localized: "\(model.participantCount) in this channel")
        case .failed(let message): message
        }
    }

    private var statusColor: Color {
        switch model.status {
        case .connected: Palette.paperMuted
        case .failed: Palette.danger
        default: Palette.paperMuted
        }
    }

    /// Every camera in the room, ours last.
    ///
    /// Ours last rather than first because the tile order is the roster's, and
    /// jumping our own face to the front would reorder everybody else's row the
    /// moment we joined the video.
    @ViewBuilder
    private var cameraGrid: some View {
        let columns = [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)]
        ScrollView {
            LazyVGrid(columns: columns, spacing: 8) {
                ForEach(model.cameraPeers) { peer in
                    VoiceCameraTile(
                        track: model.camera(for: peer.peerId),
                        name: peer.displayName,
                        isSpeaking: peer.isSpeaking,
                        isMuted: model.isMuted(peer.peerId),
                        isServerMuted: model.isServerMuted(peer.peerId)
                    )
                    .aspectRatio(4 / 3, contentMode: .fit)
                }
                if model.isCameraOn, let local = model.localCamera {
                    VoiceCameraTile(
                        track: local,
                        name: String(localized: "You"),
                        isSpeaking: false,
                        isMuted: model.isMuted,
                        isServerMuted: model.isServerMuted,
                        mirrored: true
                    )
                    .aspectRatio(4 / 3, contentMode: .fit)
                    .onTapGesture { Task { await model.flipCamera() } }
                    .accessibilityLabel("Flip camera")
                }
            }
        }
        .frame(maxHeight: 320)
    }

    @ViewBuilder
    private var cameraRail: some View {
        if model.hasCameras {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(model.cameraPeers) { peer in
                        VoiceCameraTile(
                            track: model.camera(for: peer.peerId),
                            name: peer.displayName,
                            isSpeaking: peer.isSpeaking,
                            isMuted: model.isMuted(peer.peerId),
                            isServerMuted: model.isServerMuted(peer.peerId)
                        )
                        .frame(width: 128, height: 96)
                    }
                    if model.isCameraOn, let local = model.localCamera {
                        VoiceCameraTile(
                            track: local,
                            name: String(localized: "You"),
                            isSpeaking: false,
                            isMuted: model.isMuted,
                            isServerMuted: model.isServerMuted,
                            mirrored: true
                        )
                        .frame(width: 128, height: 96)
                        .onTapGesture { Task { await model.flipCamera() } }
                        .accessibilityLabel("Flip camera")
                    }
                }
            }
            .frame(height: 96)
        }
    }

    private var participants: some View {
        VStack(spacing: 8) {
            if case .connected = model.status {
                SelfRow(
                    isMuted: model.isMuted,
                    isDeafened: model.isDeafened,
                    isServerMuted: model.isServerMuted,
                    name: session.currentUser?.displayName ?? "You",
                    avatarUrl: session.currentUser?.avatarUrl
                )
            }
            ForEach(model.peers) { peer in
                PeerRow(
                    peer: peer,
                    volume: model.volume(for: peer),
                    onVolume: { model.setVolume($0, for: peer) },
                    isPresenting: model.video[peer.peerId]?.screen != nil,
                    isServerMuted: model.isServerMuted(peer.peerId)
                )
            }
        }
    }

    /// The control row.
    ///
    /// SIZED BY WHAT FITS, not by a constant. A camera button makes six
    /// controls, and six 60pt circles with 10pt between them is 410pt: wider
    /// than every iPhone this app supports. `ViewThatFits` takes the first row
    /// that does fit, so a large phone keeps the size this screen shipped with
    /// and a small one gets the same six controls slightly smaller, rather than
    /// a hang-up button pushed off the edge.
    private var controls: some View {
        ViewThatFits(in: .horizontal) {
            controlRow(side: 60, spacing: 10)
            controlRow(side: 52, spacing: 8)
            controlRow(side: 46, spacing: 6)
        }
    }

    private func controlRow(side: CGFloat, spacing: CGFloat) -> some View {
        controlButtons(side: side, spacing: spacing)
            // Room for the share control's caption, which hangs below its
            // circle. Reserved whether or not the control shows, so the row
            // does not jump when a grant arrives mid-call.
            .padding(.bottom, ScreenShareControlButton.captionReserve)
    }

    private func controlButtons(side: CGFloat, spacing: CGFloat) -> some View {
        HStack(spacing: spacing) {
            // Locked, not hidden, on a listen-only seat: a microphone that
            // is simply absent reads as a broken screen, while a dimmed one
            // with a sentence under it reads as a rule. A moderator's mute
            // locks the same button for the same reason: the server refuses
            // the target's `set-muted false`, and a control that appears to
            // work and does not is worse than one that is plainly off.
            circleButton(
                icon: model.isServerMuted
                    ? ServerMute.glyph
                    : (model.isMuted ? ServerMute.selfMutedGlyph : "mic.fill"),
                tint: model.isServerMuted
                    ? Palette.warning
                    : (model.isMuted ? Palette.danger : Palette.paper),
                side: side
            ) {
                model.isMuted.toggle()
            }
            .accessibilityIdentifier("voice.mute")
            .accessibilityLabel(
                !model.canSpeak
                    ? VoiceSpeakRule.Notice.listenOnly.text
                    : (model.isServerMuted
                        ? String(localized: "Muted by a moderator")
                        : (model.isMuted ? String(localized: "Unmute") : String(localized: "Mute")))
            )
            .opacity(model.canSpeak ? 1 : 0.4)
            .disabled(!model.canToggleMute)

            circleButton(
                icon: model.isDeafened ? "speaker.slash.fill" : "headphones",
                tint: model.isDeafened ? Palette.danger : Palette.paper,
                side: side
            ) {
                model.isDeafened.toggle()
            }
            .accessibilityIdentifier("voice.deafen")
            .accessibilityLabel(model.isDeafened ? "Undeafen" : "Deafen")
            .disabled(model.status != .connected)

            if model.canSpeak {
                circleButton(
                    icon: model.isCameraOn ? "video.fill" : "video.slash.fill",
                    tint: model.isCameraOn ? Palette.signal : Palette.paper,
                    side: side
                ) {
                    Task { await model.toggleCamera() }
                }
                .accessibilityIdentifier("voice.camera")
                .accessibilityLabel(model.isCameraOn ? "Turn camera off" : "Turn camera on")
                // Also while a toggle is running: opening a capture device
                // takes long enough to tap again, and two starts against one
                // camera is how it ends up opening neither.
                .disabled(model.status != .connected || model.isCameraBusy)
            }

            circleButton(
                icon: model.isSpeakerOn ? "speaker.wave.3.fill" : "iphone.gen3",
                tint: model.isSpeakerOn ? Palette.signal : Palette.paper,
                side: side
            ) {
                model.isSpeakerOn.toggle()
            }
            .accessibilityIdentifier("voice.speaker")
            .accessibilityLabel(model.isSpeakerOn ? "Switch to earpiece" : "Switch to speaker")
            .disabled(model.status != .connected)

            // Only where a broadcast can actually happen and the channel lets
            // us present. The extension cannot run in the simulator, and the
            // bridge refuses to arm there, so a button that opened a sheet
            // leading nowhere would be a lie; and a channel that denies SPEAK
            // would answer the broadcast with `screen-share-denied`. Both
            // rooms read the one rule. See `VoiceSpeakRule`.
            //
            // ON A `watch_party` CHANNEL, ALSO the once-per-host-per-server
            // streaming ack: this IS the only door to the capture there, and
            // `WatchPartyHostControls` is what resolves `watchPartyShareCleared`
            // -- `nil` (checking) and `false` (owed) both hide this button
            // rather than let it open the system picker ahead of the
            // disclosure. See that type's doc for why there is no second,
            // parallel button instead.
            if model.offersScreenShare, !channel.isWatchParty || watchPartyShareCleared == true {
                // The size is passed *in* rather than imposed with an outer
                // `.frame`: the painted circle, the system picker and Apple's
                // own button all have to be the same square, or part of what
                // looks tappable is not. See `ScreenSharePickerTests`.
                ScreenShareControlButton(
                    isSharing: model.screenShare.isSharing,
                    identifier: "voice.share",
                    side: side,
                    onTap: { model.screenShare.noteTapped() },
                    showsCaption: true
                )
                .opacity(model.status == .connected ? 1 : 0.4)
                .allowsHitTesting(model.status == .connected)
            }

            // Leaving is what closes the cover: it is presented while the
            // session is live, so there is nothing to dismiss by hand.
            Button {
                Task { await model.leave() }
            } label: {
                Image(systemName: "phone.down.fill")
                    .font(.system(size: side / 3))
                    .foregroundStyle(Palette.onDanger)
                    .frame(width: side, height: side)
                    .background(Circle().fill(Palette.dangerFill))
            }
            .accessibilityIdentifier("voice.leave")
            .accessibilityLabel("Leave")
        }
    }

    private func circleButton(
        icon: String,
        tint: Color,
        side: CGFloat,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Image(systemName: icon)
                .font(.system(size: side / 3))
                .foregroundStyle(tint)
                .frame(width: side, height: side)
                .background(Circle().fill(Palette.surfaceRaised))
        }
    }
}

/// One face on the voice-channel screen.
///
/// Never an empty rectangle: a track that has not produced its first frame is
/// indistinguishable from a broken one, so the ground shows through until it
/// does. The name sits on the picture rather than under it, because the tiles
/// are small and a caption row would take a third of the height.
private struct VoiceCameraTile: View {
    let track: VideoFeed?
    let name: String
    var isSpeaking: Bool = false
    var isMuted: Bool = false
    var isServerMuted: Bool = false
    var mirrored: Bool = false

    /// A person the room cannot hear does not get a speaking ring, whatever
    /// their `audioLevel` says. `VoiceClient` already drops it for remote
    /// peers; this keeps the self tile honest too.
    private var showsSpeaking: Bool { isSpeaking && !isServerMuted }

    var body: some View {
        VideoTile(track: track, mirrored: mirrored)
            .clipShape(RoundedRectangle(cornerRadius: Metrics.cornerRadiusSmall,
                                        style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: Metrics.cornerRadiusSmall, style: .continuous)
                    .strokeBorder(showsSpeaking ? Palette.success : Palette.cardEdge,
                                  lineWidth: showsSpeaking ? 2 : 1)
            )
            .overlay(alignment: .bottomLeading) {
                HStack(spacing: 4) {
                    if isServerMuted {
                        Image(systemName: ServerMute.glyph)
                            .font(.system(size: 9))
                            .foregroundStyle(Palette.warning)
                            .accessibilityLabel("Muted by a moderator")
                    } else if isMuted {
                        Image(systemName: ServerMute.selfMutedGlyph)
                            .font(.system(size: 9))
                            .foregroundStyle(Palette.danger)
                    }
                    Text(name)
                        .font(Typography.text(10, .medium))
                        .foregroundStyle(Palette.paper)
                        .lineLimit(1)
                }
                .padding(.horizontal, 6)
                .padding(.vertical, 3)
                .background(Capsule().fill(Palette.inkDeep.opacity(0.7)))
                .padding(6)
            }
    }
}

private struct SelfRow: View {
    let isMuted: Bool
    let isDeafened: Bool
    var isServerMuted: Bool = false
    let name: String
    var avatarUrl: String?

    var body: some View {
        HStack(spacing: 12) {
            Avatar(name: name, seed: "self", size: 40, isSpeaking: false, url: avatarUrl)
            Text(name)
                .font(Typography.bodyMedium)
                .foregroundStyle(Palette.paper)
            Text("(you)")
                .font(Typography.caption)
                .foregroundStyle(Palette.paperMuted)
            Spacer()
            // The moderator's glyph outranks our own: deafened or not, the
            // thing the room needs to know about us is that we cannot talk.
            if isServerMuted {
                Image(systemName: ServerMute.glyph)
                    .font(.system(size: 13))
                    .foregroundStyle(Palette.warning)
                    .accessibilityLabel("Muted by a moderator")
            } else if isDeafened {
                Image(systemName: "speaker.slash.fill")
                    .font(.system(size: 13))
                    .foregroundStyle(Palette.danger)
            } else if isMuted {
                Image(systemName: ServerMute.selfMutedGlyph)
                    .font(.system(size: 13))
                    .foregroundStyle(Palette.danger)
            }
        }
        .padding(12)
        .pqpSurface()
    }
}

/// The one line the target of a server mute sees, under the room and above
/// the controls. Says who did it and what happens next, and nothing else: the
/// button being off already says "you cannot".
struct ServerMuteNotice: View {
    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: ServerMute.glyph)
                .font(.system(size: 12))
            Text(ServerMute.notice)
                .font(Typography.caption)
                .multilineTextAlignment(.leading)
        }
        .foregroundStyle(Palette.warning)
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(Capsule().fill(Palette.warning.opacity(0.14)))
        .padding(.bottom, 6)
        .accessibilityIdentifier("voice.serverMuted")
    }
}

private struct PeerRow: View {
    let peer: VoicePeerState
    var volume: Double = 1
    var onVolume: (Double) -> Void = { _ in }
    var isPresenting: Bool = false
    var isServerMuted: Bool = false
    @State private var expanded = false

    private var stateColor: Color {
        switch peer.connection {
        case "connected": Palette.success
        case "failed": Palette.danger
        default: Palette.warning
        }
    }

    var body: some View {
        HStack(spacing: 12) {
            Avatar(
                name: peer.displayName,
                seed: peer.userId.isEmpty ? peer.peerId : peer.userId,
                size: 40,
                isSpeaking: peer.isSpeaking && !isServerMuted,
                url: peer.avatarUrl
            )
            Text(peer.displayName)
                .font(Typography.bodyMedium)
                .foregroundStyle(Palette.paper)
                .lineLimit(1)
            if isServerMuted {
                Image(systemName: ServerMute.glyph)
                    .font(.system(size: 12))
                    .foregroundStyle(Palette.warning)
                    .accessibilityLabel("Muted by a moderator")
            }
            if isPresenting {
                Image(systemName: "rectangle.on.rectangle")
                    .font(.system(size: 11))
                    .foregroundStyle(Palette.signal)
                    .accessibilityLabel("Sharing their screen")
            }
            Spacer()
            // Connection state is shown per peer rather than as one overall
            // status: in a mesh one leg can fail while the rest are fine, and
            // hiding that makes "I can't hear Sam" unexplainable.
            HStack(spacing: 5) {
                Circle().fill(stateColor).frame(width: 6, height: 6)
                Text(PeerConnectionText.label(for: peer.connection))
                    .font(Typography.caption)
                    .foregroundStyle(Palette.paperMuted)
            }
            .animation(Motion.standard, value: peer.connection)
        }
        .padding(12)
        // The slider is behind a tap rather than always shown: a row per person
        // with a permanent slider turns a four-person call into a mixing desk.
        //
        // It keeps showing the chosen level while the person is server-muted.
        // The mixer plays them at zero regardless and the glyph beside the
        // name says why; dragging the slider to zero to match would throw
        // away the level they come back at.
        .overlay(alignment: .bottom) {
            if expanded {
                HStack(spacing: 8) {
                    Image(systemName: volume == 0 ? "speaker.slash.fill" : "speaker.fill")
                        .font(.system(size: 11))
                        .foregroundStyle(volume == 0 ? Palette.danger : Palette.paperMuted)
                    Slider(
                        value: Binding(get: { volume }, set: onVolume),
                        in: 0...2
                    )
                    .tint(Palette.signal)
                    Text(verbatim: "\(Int(volume * 100))%")
                        .font(.system(size: 10, design: .monospaced))
                        .foregroundStyle(Palette.paperMuted)
                        .frame(width: 38, alignment: .trailing)
                }
                .padding(.horizontal, 12)
                .padding(.bottom, 8)
                .offset(y: 26)
            }
        }
        .padding(.bottom, expanded ? 34 : 0)
        .pqpSurface()
        .onTapGesture { withAnimation(Motion.standard) { expanded.toggle() } }
    }
}

/// What a person's row says about the line to them. The state itself is the
/// voice clients' own word and is compared, so only what is drawn is translated.
enum PeerConnectionText {
    static func label(for state: String) -> String {
        switch state {
        case "connected": String(localized: "connected")
        case "failed": String(localized: "failed")
        default: String(localized: "connecting")
        }
    }
}
