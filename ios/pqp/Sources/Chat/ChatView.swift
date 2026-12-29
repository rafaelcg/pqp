import SwiftUI
import PhotosUI

/// A conversation to push, wrapped so the destination is keyed by a type only
/// this screen registers — `DmSummary` itself is already a destination further
/// up some of the stacks a chat can live in.
struct OpenedConversation: Identifiable, Hashable {
    let summary: DmSummary
    /// Text to seed the composer with. Empty for every path but the depoimento
    /// composer's DM fork, which carries what the author already typed.
    var draft: String = ""
    var id: String { summary.channelId }
}

struct ChatView: View {
    @Environment(SessionStore.self) private var session
    @Environment(CallModel.self) private var call
    @Environment(VoiceModel.self) private var voice
    @Environment(CallRatingModel.self) private var ratings
    @Environment(WatchPartyHostController.self) private var watchPartyHost
    @Environment(VoiceNotePlayer.self) private var notePlayer
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.appLook) private var appLook
    /// Popping this screen from the watch-party theater's own back chevron,
    /// which stands in for the system nav bar's while that bar's fill (and
    /// its back button) is hidden under the film. See `watchTheater`.
    @Environment(\.dismiss) private var dismiss
    /// The people an `@` may name here (`loadMentionCandidates`).
    @State private var mentionCandidates: [MentionCandidate] = []
    @State private var mentionsLoaded = false
    let channelId: String
    let title: String
    /// Set only for a conversation (a channel with no server). Calls are a DM
    /// affordance: a server voice channel is a room you walk into from the
    /// channel list, and putting a call button on its text channel would ring
    /// nobody. Nil here is what keeps the header identical for server channels.
    var conversation: DmSummary? = nil
    /// Only a server text channel can host threads — a DM already is the scoped
    /// side-conversation threads exist to create, and threads do not nest. The
    /// server refuses the other cases with a 400; the call sites that can say
    /// yes pass it, so the action is not offered where it would always fail.
    var canStartThreads: Bool = false
    /// The server this channel belongs to, and this account's rank in it. Nil in
    /// a conversation, which has no moderators at all — the same rule
    /// `requireServerChannel` enforces on the API.
    ///
    /// WHAT IT UNLOCKS. Deleting somebody else's message was gated on `isMine`
    /// here, so an owner reading their own server on a phone could not remove
    /// anything anybody else had posted — the most-used moderation action in the
    /// product, and it had no iOS surface. Pinning had the mirror-image bug: it
    /// was gated on nothing, so a plain member tapped Pin and got a 403.
    var server: Server? = nil

    /// The server whose feature flags apply, for a screen that has no `server`
    /// of its own (a thread). `server` wins when both are there.
    var flagsServerId: String? = nil

    /// Text to open the composer with. Set on exactly one path — the depoimento
    /// composer's DM fork — so somebody who decides mid-sentence that what they
    /// wrote is private does not have to type it twice.
    var initialDraft: String = ""

    /// The channel's slow mode interval, from the channel list. Zero for a
    /// conversation, a thread, or a channel with it off. The composer counts
    /// down from it after each send instead of learning about the rule from a
    /// refusal.
    var slowmodeSeconds: Int = 0
    /// A server voice channel's transcript. The link is intentionally here,
    /// rather than on the list row, so opening messages never joins media.
    var voiceChannel: Channel? = nil
    /// Set when this transcript is a forum post: the title and status above
    /// the question, the accepted answer under it, the closed bar, and a
    /// landing on the question or the first unread reply instead of the tail.
    /// A post is a thread channel, so everything else is this same screen.
    var forumPost: ForumPostModel? = nil
    /// A forwarded message's card brought us here: scroll to this message
    /// once the history has it, outline it for a moment, then say so through
    /// `onJumped` so coming back later does not jump again.
    var jumpToMessageId: String? = nil
    var onJumped: () -> Void = {}

    @State private var model = ChatModel()
    @State private var rowActions = MessageRowActions()
    /// Encaminhar: the flag (`GET /api/forwards/config`), the message whose
    /// picker is up, and the message a jump landed on.
    @State private var forwardsEnabled = false
    @State private var forwardSource: ForwardSource?
    @State private var forwardStart: Task<Void, Never>?
    @State private var jumpTarget: String?
    @State private var highlightedMessageId: String?
    /// This screen was opened on a message. Latched on for the screen's life
    /// (the prop is cleared once the jump is done, which would flip the
    /// scroll view's modifier and rebuild it mid-landing).
    @State private var jumpedHere = false
    private var landsOnMessage: Bool { jumpToMessageId != nil || jumpedHere }
    /// Chamar a atenção: the flag (`GET /api/fun/config`) and whether the other
    /// person in this 1:1 is a friend. Both read when the conversation opens.
    @State private var funConfig = FunConfig.off
    @State private var otherIsFriend = false
    /// Under Reduce Motion a fresh nudge pulses the border instead of shaking.
    @State private var nudgePulse = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// The voice-note microphone. Per screen: a recording belongs to the
    /// conversation it was started in.
    @State private var recorder = VoiceRecorder()
    /// Applied once. Without the guard, coming back to this screen from a thread
    /// would overwrite whatever the person has since typed.
    @State private var hasSeededDraft = false
    @State private var openedThread: ThreadSummary?
    @State private var showingPicker = false
    @State private var showingPins = false
    /// The composer's emoji/GIF panel — inline, below the composer, where the
    /// keyboard was. Not a sheet: a sheet covered the pill and the draft, so
    /// picking an emoji worked and looked like nothing at all had happened.
    @State private var showingExpression = false
    /// The message whose long-press menu is up, and the message whose full
    /// reaction picker is up. Two states, because the menu closes *into* the
    /// picker and both being one would make that a flicker.
    @State private var actionTarget: Message?
    @State private var reactionTarget: Message?
    @State private var reportTarget: ReportTarget?
    /// The message whose author the reader is about to block, from the
    /// long-press menu. Asked once; the block itself is `BlockedUsers.block`.
    @State private var blockTarget: Message?
    @State private var profileSubject: ProfileSubject?
    @State private var openedConversation: OpenedConversation?
    @State private var pickerItem: PhotosPickerItem?
    @FocusState private var composerFocused: Bool
    /// A live watch-party picture is the hero: hide the nav bar fill so the
    /// film sits under the island, and keep chat as the column below it
    /// until native fullscreen takes the screen.
    @State private var watchHero = false
    /// The phone is turned and the stage fills the screen. `watchHero` alone
    /// only clears the nav bar's fill; the title text and the pin button
    /// would still float, fully opaque, over the film. This blanks the
    /// title, pulls the pin button back to portrait, and hands the back
    /// chevron to the overlay's own autohiding one.
    @State private var watchTheater = false
    /// Whether this server may broadcast at all, read only for
    /// `WatchStageView`'s idle card -- see `canHostWatchParty`'s own doc for
    /// why this is fetched here rather than trusted to `voiceChannel`.
    @State private var watchPartyLiveHlsConfig: LiveHlsConfigPayload = .off
    /// This account's own resolved permission bitfields for `voiceChannel`'s
    /// server, the same snapshot `ChannelListView` reads. See
    /// `canHostWatchParty`.
    @State private var watchPartyPermissions: PermissionsSnapshot?
    /// The same snapshot, read for a server text channel so the composer can
    /// give way to a read-only notice where SEND_MESSAGES is denied. Nil for a
    /// conversation and for a forum post (the post model has the forum's).
    @State private var sendPermissions = SendPermissionSlot()

    // Forum post state; inert when `forumPost` is nil.
    /// Where the post opened, once its history reached the landing point.
    @State private var forumLanding: ForumLanding.Target?
    /// The reply the "Novas" divider sits above, fixed for the visit.
    @State private var forumDividerId: String?
    @State private var forumUnreadCount = 0
    @State private var forumDividerOnScreen = false
    /// The reader reached the end after the divider: the pill has done its job.
    @State private var forumPassedDivider = false
    /// The big title is on screen, so the bar says the forum, not the title.
    @State private var forumHeaderOnScreen = true
    @State private var editingForumTags = false
    @State private var editingForumTitle = false
    @State private var forumTitleDraft = ""
    @State private var confirmingForumDelete = false

    /// The transcript has been put on its latest message once. Until then the
    /// list is laid out but not drawn: see `TranscriptOpening`.
    @State private var transcriptPositioned = false
    /// Safety net for the hold above: drawn anyway after a beat, so no path
    /// that never positions (an error, an empty page) can leave a blank screen.
    @State private var transcriptHoldExpired = false
    /// `ChatModel.open` is still swapping the network page in over the cached
    /// one. A tail that moves during it is the open settling, not somebody
    /// talking, so it is followed without animation.
    @State private var transcriptOpening = true

    /**
     `START_WATCH_PARTY` for this room, WITH `voiceChannel.id` as the channel
     id (unlike `ChannelListView`'s own `canHostWatchParty`, which asks with
     none): this screen, unlike the sidebar's Create row, always names a
     channel that already exists, so the more precise question -- does a
     channel-specific overwrite change the answer for THIS room -- is the one
     to ask. See `PermissionsSnapshot.can`'s own doc for the override-falls-
     back-to-server-bits rule this mirrors from `use-permissions.ts`.

     The server stays the real gate: create and go-live are refused there
     for anybody without the bit, whatever this reading says.
     */
    private var canStartWatchPartyHere: Bool {
        guard let voiceChannel else { return false }
        return watchPartyPermissions?.can(PermissionBit.startWatchParty, channelId: voiceChannel.id) ?? false
    }

    /// The server this transcript's SEND_MESSAGES is read from: a server text
    /// channel (or the text pane of a voice room), never a conversation.
    private var sendGateServerId: String? {
        guard conversation == nil, forumPost == nil else { return nil }
        return server?.id ?? flagsServerId ?? voiceChannel?.serverId
    }

    /// Whether the composer is offered. A forum post asks its own model (the
    /// forum's bit); a conversation has no permissions to ask. Unknown is yes.
    private var canSendHere: Bool {
        if let forumPost { return forumPost.maySend }
        return sendPermissions.canSend(channelId: channelId)
    }

    /// The host's card on the stage above the transcript: Create, the setup
    /// card, or a live party with no seat behind it. See
    /// `watchPartyStageHostCard`. Nothing in the theater, where the film has
    /// the whole screen.
    private var watchPartyStageCard: WatchPartyStageHostCard {
        guard let voiceChannel, !watchTheater else { return .hidden }
        return watchPartyStageHostCard(
            isWatchPartyChannel: voiceChannel.isWatchParty,
            serverWatchPartyEnabled: watchPartyLiveHlsConfig.enabled,
            canStartWatchParty: canStartWatchPartyHere,
            party: watchPartyHost.partyKnowledge(for: voiceChannel.id),
            isSeated: voice.channelId == voiceChannel.id && voice.holdsSeat
        )
    }

    /**
     Whether the toolbar's Join belongs on this channel.

     THE SEAT IS NOT OFFERED TO A WATCH PARTY'S AUDIENCE, and it is not the
     host's way in either. A watcher costs one socket in a set on the API; a
     seat costs a participant on the media box and a microphone permission
     prompt, and on the default stage (`hosts_only`) it buys an ordinary
     viewer nothing, since the server denies SPEAK to everyone but the host
     and the co-hosts. Six hundred people arriving at once is the whole
     design constraint, and this was one green phone button away from six
     hundred participants.

     A CHANNEL WITH NO PARTY RUNNING IS STILL AN ORDINARY VOICE ROOM, so the
     button stays where the server's own rule (`mayGoOnAir`) would let
     someone through (`watchPartyMayJoinRoom`, whose doc explains the one way
     it is narrower than the server). But where the stage already shows this
     account's own party, the stage's Go live or Rejoin is the way in: a
     phone button beside it would seat the host as a call, microphone and
     all, which is the one thing a broadcast with voice off is not.
     */
    private func offersJoin(_ voiceChannel: Channel) -> Bool {
        // Not over the film: the theater's only control outside the overlay
        // would be this one, one turn of the phone away in portrait.
        if watchTheater { return false }
        // Not beside the invited call's strip, which has the one join.
        if !voiceChannel.isWatchParty { return session.invitedCallId != voiceChannel.id }
        if watchPartyStageCard.isTheWayIn { return false }
        return watchPartyMayJoinRoom(canStartWatchParty: false, party: watchPartyHost.partyKnowledge(for: voiceChannel.id))
    }

    /// The stage above the transcript: the call an invite brought them to, the
    /// host's card, then the picture.
    /// Its own function so `body` stays small enough to type-check.
    private func watchStage(for voiceChannel: Channel) -> some View {
        let card = watchPartyStageCard
        return VStack(spacing: 0) {
            InvitedCallSlot(channel: voiceChannel, serverName: server?.name)
            WatchPartyStageHostView(
                channel: voiceChannel, serverName: server?.name, card: card,
                lowLatencyAvailable: watchPartyLiveHlsConfig.lowLatency.available
            )
            WatchStageView(channel: voiceChannel, hostCardShown: card != .hidden, onBack: { dismiss() })
                .pinnedDark()
                .ignoresSafeArea(edges: .horizontal)
        }
    }

    var body: some View {
        ZStack {
            Palette.ink.ignoresSafeArea()
            // Removed from this channel's server: this screen closes itself.
            Color.clear.frame(width: 0, height: 0).dismissWhenServerRemoved(server?.id ?? flagsServerId)

            VStack(spacing: 0) {
                // Activities: the strip while one runs in this channel, the toolbar
                // entry and the launcher. Nothing at all in a conversation, a thread
                // or a forum post, or on a server whose `apps` flag is off. Attached
                // here, not at the end of the screen's modifier chain, which the type
                // checker cannot take one more link of.
                messageList.activities(
                    channelId: channelId,
                    channelName: voiceChannel?.name ?? (title.hasPrefix("#") ? String(title.dropFirst()) : title),
                    serverId: conversation == nil && forumPost == nil ? server?.id : nil,
                    isVoice: voiceChannel != nil,
                    origin: .channel,
                    voiceChannel: voiceChannel,
                    serverName: server?.name
                )
                typingRow
                botActivityRow
                botNoticeRow
                nudgeNoticeRow
                sanctionRow
                errorRow
                composerContext
                MentionStrip(
                    model: model,
                    candidates: mentionCandidates,
                    offered: forumPost == nil,
                    loadCandidates: loadMentionCandidates
                )
                attachmentStrip
                slowModeRow
                voiceNoteNotices
                if let forumPost, !forumPost.canReply {
                    ForumLockedBar()
                        .transition(.opacity)
                } else if !canSendHere {
                    ComposerReadOnlyBar()
                        .transition(.opacity)
                } else {
                    if forumPost?.isLocked == true {
                        ForumLockedStaffNote()
                    }
                    DraftComposer(
                        model: model,
                        isSending: model.isSending,
                        isHeld: model.isHeldBySlowMode,
                        canAttach: model.attachmentsEnabled,
                        hasAttachments: !model.pendingAttachments.isEmpty,
                        isExpressing: showingExpression,
                        onSend: { Task { await model.send() } },
                        onType: { model.noteTyping() },
                        onAttach: { showingPicker = true },
                        onExpress: {
                            // The keyboard goes first: the panel takes its place, so
                            // the two never fight over the bottom of the screen.
                            composerFocused = false
                            withAnimation(Motion.standard) { showingExpression.toggle() }
                        },
                        // Off when the deployment, the server or this conversation
                        // has voice notes off, or while a message is being edited
                        // (an edit cannot become a voice note).
                        recorder: model.voiceNotesEnabled && model.editing == nil ? recorder : nil,
                        callIsLive: call.phase.isLive,
                        seatedInVoiceRoom: voice.holdsSeat,
                        placeholder: forumPost == nil ? "Message" : "Reply to the post"
                    )
                    .focused($composerFocused)
                }

                if showingExpression {
                    ExpressionPanel(
                        gifsEnabled: model.gifsEnabled,
                        onEmoji: { model.draft.append($0) },
                        onGif: { gif in Task { await model.sendGif(gif) } },
                        onClose: {
                            withAnimation(Motion.standard) { showingExpression = false }
                        }
                    )
                    .transition(.move(edge: .bottom))
                }
            }
            // The panel and the keyboard occupy the same space, so the one that
            // was asked for wins: typing in the composer collapses the panel
            // rather than stacking a keyboard on top of it. The panel's *own*
            // search field is a different matter — the keyboard covers the
            // panel there, exactly as it does in Discord, and that is fine
            // because the thing being typed into is still on screen.
            .onChange(of: composerFocused) { _, focused in
                if focused, showingExpression {
                    withAnimation(Motion.standard) { showingExpression = false }
                }
            }

            if let target = actionTarget {
                // The row as it is now: it may have been refused meanwhile.
                messageActions(for: model.messages.first { $0.id == target.id } ?? target)
                    .zIndex(10)
            }

            if forumPost?.isRemoved == true {
                ForumRemovedState { dismiss() }
                    .transition(.opacity)
                    .zIndex(20)
            }
        }
        // The theater is a cinema, not a channel: the centred title has
        // nothing to say over a full screen of film, so it is blanked
        // rather than merely uncoloured underneath it.
        .navigationTitle(watchTheater ? "" : title)
        .modifier(ForumPostChrome(
            model: forumPost,
            headerOnScreen: forumHeaderOnScreen,
            replyCount: forumPost?.post?.replyCount ?? 0,
            onShowPins: { showingPins = true },
            onEditTags: { editingForumTags = true },
            onEditTitle: {
                forumTitleDraft = forumPost?.post?.title ?? ""
                editingForumTitle = true
            },
            onDelete: { confirmingForumDelete = true }
        ))
        .navigationBarTitleDisplayMode(.inline)
        // Inside a conversation the screen is the conversation: with the
        // Conversas tabs on, the bar steps aside the way it does in every
        // messenger, and comes back with the back chevron. A no-op without
        // the tabs.
        .toolbar(.hidden, for: .tabBar)
        .toolbarBackground(watchHero ? .hidden : .automatic, for: .navigationBar)
        // A fresh nudge from the other person: the screen shakes on a UIKit
        // spring and the phone buzzes, the way MSN shook the window. Under
        // Reduce Motion the border pulses instead; the buzz stays, it is not
        // motion.
        .onChange(of: model.freshNudges) { _, _ in
            NudgeFeedback.buzz()
            if reduceMotion {
                nudgePulse += 1
            } else {
                NudgeFeedback.shake()
            }
        }
        .overlay {
            NudgeBorderPulse(trigger: nudgePulse)
                .ignoresSafeArea()
                .allowsHitTesting(false)
        }
        .task(id: conversation?.channelId) {
            guard let conversation, conversation.kind == "dm" else { return }
            model.nudgeTargetName = conversation.title
            funConfig = await session.api.funConfig()
            guard funConfig.nudge, let other = conversation.participants.first else { return }
            if let friends = try? await session.api.friends() {
                otherIsFriend = friends.friends.contains { $0.id == other.id }
            }
        }
        // The system chevron would float over the film, exempt from the
        // autohide every other control follows; the overlay draws its own
        // in its place and calls `dismiss()` through `onBack`.
        .navigationBarBackButtonHidden(watchTheater)
        // And the bar itself goes. An empty bar with no fill still takes the
        // touches in its strip, which is where the overlay's own chevron
        // sits, and it still pushes the stage down by its height, which put
        // the bottom controls half off the screen. Measured on the simulator.
        .toolbar(watchTheater ? .hidden : .automatic, for: .navigationBar)
        .animation(Motion.standard, value: model.replyingTo?.id)
        .animation(Motion.standard, value: model.editing?.id)
        .animation(Motion.standard, value: model.error)
        .toolbar {
            // The bar background above makes SwiftUI rebuild the bar and drop the
            // title's own type, so the new look draws this one title itself. A
            // forum post already does (`ForumPostChrome`).
            if appLook == .pqp, forumPost == nil, !watchTheater {
                ToolbarItem(placement: .principal) {
                    Text(verbatim: title)
                        .font(Typography.barTitle)
                        .foregroundStyle(Palette.paper)
                        .lineLimit(1)
                        .accessibilityAddTraits(.isHeader)
                }
            }
            // Who gets a seat from here, and why a host's own party does not:
            // see `offersJoin`.
            if let voiceChannel, offersJoin(voiceChannel) {
                ToolbarItem(placement: .topBarTrailing) {
                    // A button, not a link to the stage: the stage is presented
                    // from the root while the session is live, so this only
                    // has to start the session. Hidden once this room is the
                    // call: the root's banner then owns "back to it".
                    if !voice.isLive || voice.channelId != voiceChannel.id {
                        Button {
                            voice.isCollapsed = false
                            Task {
                                await voice.join(
                                    channel: voiceChannel, session: session, ratings: ratings,
                                    serverName: server?.name
                                )
                            }
                        } label: {
                            Label("Join", systemImage: "phone.fill")
                        }
                        .tint(Palette.signal)
                        .accessibilityIdentifier("chat.joinVoice")
                    }
                }
            }
            if let conversation {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    // Left of the call buttons, the slot the Conversas header
                    // keeps for it. 1:1 with a friend, flag on, and only
                    // while this account has nudges on.
                    if NudgeRules.offersButton(
                        flagOn: funConfig.nudge,
                        conversationKind: conversation.kind,
                        otherIsFriend: otherIsFriend,
                        preferences: session.currentUser?.preferences
                    ) {
                        Button {
                            Haptics.selection()
                            Task { await model.sendNudge() }
                        } label: {
                            Image(systemName: "iphone.radiowaves.left.and.right")
                        }
                        .tint(Palette.warning)
                        .disabled(model.nudgeResting)
                        .accessibilityIdentifier("chat.nudge")
                        .accessibilityLabel("Nudge")
                    }

                    Button {
                        Task { await call.start(conversation: conversation, withVideo: false) }
                    } label: {
                        Image(systemName: "phone.fill")
                    }
                    .tint(Palette.signal)
                    .accessibilityIdentifier("chat.callVoice")
                    .accessibilityLabel("Start a voice call")
                    .disabled(call.phase.isLive)

                    Button {
                        Task { await call.start(conversation: conversation, withVideo: true) }
                    } label: {
                        Image(systemName: "video.fill")
                    }
                    .tint(Palette.signal)
                    .accessibilityIdentifier("chat.callVideo")
                    .accessibilityLabel("Start a video call")
                    .disabled(call.phase.isLive)
                }
            }
            // Not in the theater: a pin over the film is a control the
            // picture never asked for, and this is the same channel's
            // portrait toolbar, one turn of the phone away, so pinning
            // stays reachable there.
            // A forum post keeps its pins in the post menu instead, beside
            // the follow bell (`ForumPostChrome`).
            if !watchTheater {
                if forumPost == nil {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button { showingPins = true } label: { Image(systemName: "pin") }
                            .tint(Palette.signal)
                            .accessibilityLabel("Pinned messages")
                    }
                }
            }
        }
        // Tracks the channel's active party (if any) so the toolbar's Join
        // button above can decide, before anybody has joined anything,
        // whether this is an idle room or a live watch party. See
        // `WatchPartyHostController.open`'s doc: idempotent, and also called
        // from `VoiceView` once a seat is actually taken.
        .task(id: voiceChannel?.id) {
            guard let voiceChannel, voiceChannel.isWatchParty else { return }
            watchPartyHost.open(channelId: voiceChannel.id, session: session)
        }
        // A collapsed call keeps a strip at the top of the thread it belongs to,
        // so "tuck the call away and read" does not mean losing it.
        .safeAreaInset(edge: .top, spacing: 0) {
            if call.isCurrent(channelId), call.isCollapsed {
                CallCollapsedBanner()
                    .transition(.move(edge: .top).combined(with: .opacity))
            }
        }
        // The broadcast, above the transcript it belongs to, for somebody who
        // has not taken a seat. Opening the channel is the whole gesture:
        // watching costs no seat, asks for no microphone and needs no second
        // navigation. `WatchStageView` renders nothing at all when the channel
        // is not being broadcast to, so this is inert on an ordinary voice
        // channel and on every text one.
        //
        // The host's own card sits on the same stage, above the picture:
        // setting a party up and going live need no seat, the way the web's
        // stage does it. See `watchPartyStageCard`.
        .safeAreaInset(edge: .top, spacing: 0) {
            if let voiceChannel {
                watchStage(for: voiceChannel)
            }
        }
        // AFTER the inset, never before it. A preference only reaches the
        // readers above the view that sets it, and the stage is the inset's
        // content, not a child of anything this chain wraps before the inset.
        // Read inside it (where these sat from #468 on), neither value ever
        // arrived: the nav bar kept its fill, and the theater kept the title,
        // the pin and a second back chevron over the film (TestFlight 1.0.6).
        .onPreferenceChange(WatchHeroPreference.self) { watchHero = $0 }
        .onPreferenceChange(WatchTheaterPreference.self) { watchTheater = $0 }
        // For the host's card on the stage, see `watchPartyStageCard`.
        // Fetched off the channel's own server, not the currently open one --
        // `voiceChannel` and `server` name the same server on every call site
        // today, but `voiceChannel` is what actually determines whether this
        // card draws at all.
        .task(id: voiceChannel?.serverId) {
            guard let serverId = voiceChannel?.serverId else { return }
            watchPartyLiveHlsConfig = await session.api.liveHlsConfig(serverId: serverId)
            if let permissions = try? await session.api.fetchMemberPermissions(serverId: serverId) {
                watchPartyPermissions = permissions
            }
        }
        .task(id: sendGateServerId) {
            // See `SendPermissionSlot`: the snapshot is dropped when the
            // destination changes and a late answer for another server is
            // refused.
            sendPermissions.switchTo(sendGateServerId)
            guard let serverId = sendGateServerId else { return }
            let permissions = try? await session.api.fetchMemberPermissions(serverId: serverId)
            guard !Task.isCancelled else { return }
            sendPermissions.accept(permissions, for: serverId)
        }
        .animation(Motion.standard, value: call.isCollapsed)
        .animation(Motion.standard, value: actionTarget?.id)
        .forwardSheet($forwardSource)
        .task { forwardsEnabled = await session.api.forwardConfig().enabled }
        .threadDestination($openedThread, serverId: server?.id)
        // Opening a DM from a profile pushes the conversation onto this stack.
        // Wrapped in its own type rather than pushing `DmSummary` directly:
        // other screens in the same stack already declare a destination for
        // that type, and two registrations for one type is a warning at best.
        .navigationDestination(item: $openedConversation) { opened in
            ChatView(
                channelId: opened.summary.channelId,
                title: opened.summary.title,
                conversation: opened.summary,
                initialDraft: opened.draft
            )
        }
        .sheet(isPresented: $showingPins) { PinnedMessagesView(channelId: channelId) }
        .sheet(item: $reactionTarget) { target in
            ExpressionPicker { emoji in
                Task { await model.toggleReaction(emoji, on: target) }
            }
        }
        .sheet(item: $reportTarget) { target in
            ReportSheet(target: target)
        }
        .sheet(item: $profileSubject) { subject in
            // `server` is what turns a tap on a message author into a moderation
            // surface — the ladder for somebody who may use it, and a report
            // filed with this server's moderators instead of the instance.
            UserProfileSheet(
                subject: subject,
                onOpenConversation: { conversation, draft in
                    openedConversation = OpenedConversation(
                        summary: conversation, draft: draft
                    )
                },
                server: server
            )
        }
        .photosPicker(isPresented: $showingPicker, selection: $pickerItem, matching: .images)
        .onChange(of: pickerItem) { _, item in
            guard let item else { return }
            Task {
                // Loaded as Data and re-encoded rather than passed through:
                // an iPhone stores HEIC, which a web client cannot display.
                if let data = try? await item.loadTransferable(type: Data.self),
                   let image = UIImage(data: data) {
                    model.attach(image)
                }
                pickerItem = nil
            }
        }
        .task {
            // The server waives slow mode for MANAGE_MESSAGES or
            // MANAGE_CHANNELS. This app only knows the rank, and owner/admin
            // are the ranks that always carry both; a custom cargo with either
            // bit sees a countdown the server would not have enforced, which
            // is the harmless direction to be wrong -- the send still goes.
            let isManager = server?.role == "owner" || server?.role == "admin"
            await model.open(
                channelId: channelId,
                session: session,
                slowmodeSeconds: slowmodeSeconds,
                bypassesSlowMode: isManager,
                serverId: server?.id ?? flagsServerId,
                joinsAsThread: forumPost != nil
            )
            transcriptOpening = false
            await landOnJumpTarget()
            if let forumPost {
                let target = await forumPost.land(chat: model)
                let cursor = forumPost.previousReadAt
                let viewerId = session.currentUser?.id
                if case .firstUnread(let id) = target {
                    forumDividerId = id
                } else if case .top = target, cursor != nil {
                    // The question itself is unread: the divider sits on it.
                    forumDividerId = model.messages.first?.id
                }
                forumUnreadCount = ForumLanding.unreadCount(
                    in: model.messages, previousReadAt: cursor, viewerId: viewerId
                )
                forumLanding = target
            }
        }
        // An edit the server refused, said where every other refusal is.
        .onChange(of: forumPost?.notice) { _, notice in
            guard let notice else { return }
            withAnimation(Motion.standard) { model.error = notice }
            forumPost?.notice = nil
        }
        .sheet(isPresented: $editingForumTags) {
            if let forumPost, let post = forumPost.post {
                ForumEditTagsSheet(
                    tags: forumPost.isStaff ? forumPost.tags : forumPost.tags.filter {
                        !$0.moderated || post.tagIds.contains($0.id)
                    },
                    locked: forumPost.isStaff ? [] : Set(forumPost.tags.filter(\.moderated).map(\.id)),
                    selected: post.tagIds
                ) { ids in
                    Task { await forumPost.retag(ids) }
                }
            }
        }
        .alert("Edit title", isPresented: $editingForumTitle) {
            TextField("Title", text: $forumTitleDraft)
            Button("Cancel", role: .cancel) {}
            Button("Save") {
                let title = forumTitleDraft
                Task { await forumPost?.retitle(title) }
            }
        }
        .blockAuthorConfirmation($blockTarget)
        .confirmationDialog(
            "Delete this post?",
            isPresented: $confirmingForumDelete,
            titleVisibility: .visible
        ) {
            Button("Delete post", role: .destructive) {
                Task {
                    if await forumPost?.delete() == true { dismiss() }
                }
            }
        } message: {
            Text(ForumCopy.deleteBody(replies: forumPost?.post?.replyCount ?? 0))
        }
        // After `open`, which resets the model — seeding before it would be
        // overwritten by the load it is racing.
        .onAppear {
            guard !hasSeededDraft, !initialDraft.isEmpty else { return }
            hasSeededDraft = true
            if model.draft.isEmpty { model.draft = initialDraft }
            composerFocused = true
        }
        .onDisappear {
            model.close()
            recorder.abandon()
        }

        .task {
            recorder.onNote = { note in Task { await model.sendVoiceNote(note) } }
        }
        // A hold the system took away, or a lock left open behind the lock
        // screen: the microphone is not ours in the background.
        .onChange(of: scenePhase) { _, phase in
            if phase != .active { recorder.appBecameInactive() }
            // Messages that came in behind the lock screen are read now.
            if phase == .active { model.markReadSoon() }
        }
        // The microphone and the speaker belong to a call the moment one
        // starts: a note stops playing, a recording in progress is paused.
        .onChange(of: call.phase.isLive || voice.holdsSeat) { _, live in
            guard live else { return }
            notePlayer.stop()
            recorder.interrupt()
        }
        .onChange(of: recorder.refusal) { _, refusal in
            guard let refusal else { return }
            model.error = VoiceRecordRefusalCopy.message(for: refusal)
            recorder.refusal = nil
        }
        .onChange(of: recorder.tooShortHint) { _, hint in
            guard hint else { return }
            model.error = VoiceRecordRefusalCopy.tooShort
            recorder.tooShortHint = false
        }
        .onChange(of: recorder.isActive) { _, active in
            // Playing a note under your own voice would be recorded.
            if active { notePlayer.stop() }
        }
        .environment(\.voiceNoteContext, voiceNoteContext)
    }

    /// What a card in this transcript needs to carry on: the order, and a way
    /// to ask for the message again.
    private var voiceNoteContext: VoiceNoteContext {
        VoiceNoteContext(
            next: { [model, notePlayer] finished in
                model.nextUnheardVoiceNote(after: finished, heard: notePlayer.heardIds)
            },
            refresh: { [model] in Task { await model.refreshMessages() } },
            requestTranscript: { [model] message, attachmentId in
                await model.requestTranscript(message: message, attachmentId: attachmentId)
            }
        )
    }

    @ViewBuilder
    private var voiceNoteNotices: some View {
        if let held = model.failedVoiceNote {
            VoiceSendFailedBanner(
                held: held,
                onRetry: { Task { await model.retryFailedVoiceNote() } },
                onDiscard: { withAnimation(Motion.standard) { model.discardFailedVoiceNote() } }
            )
        }
        if let note = recorder.undoable {
            VoiceUndoBanner(note: note) {
                withAnimation(Motion.standard) { recorder.undoDiscard() }
            }
        }
    }

    /// The one `MessageRowActions` of this screen, pointed at what it does now.
    private var boundRowActions: MessageRowActions {
        // No closure here may capture `self`: the object is held in this view's
        // state, so that would keep the screen's model alive for good.
        rowActions.toggleReaction = { [model] emoji, message in
            Task { await model.toggleReaction(emoji, on: message) }
        }
        rowActions.openThread = { [thread = $openedThread] in thread.wrappedValue = $0 }
        rowActions.openProfile = { [profile = $profileSubject] in profile.wrappedValue = $0 }
        rowActions.retrySend = { [model] in model.retrySend($0) }
        rowActions.discardUnsent = { [model] in model.discardUnsent($0) }
        return rowActions
    }

    private var messageList: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 2) {
                    if let forumPost {
                        ForumPostHeader(model: forumPost)
                            .id(ForumScrollAnchor.header)
                            .onAppear { forumHeaderOnScreen = true }
                            .onDisappear { forumHeaderOnScreen = false }
                        // The question is above the loaded window (a long post
                        // opened at its first unread): the answer still sits
                        // right under the title rather than nowhere.
                        if model.hasMore, let answer = forumPost.acceptedAnswer {
                            ForumSolutionCard(answer: answer, viewerId: session.currentUser?.id) {
                                jumpToForumAnswer(proxy)
                            }
                        }
                    }
                    if model.hasMore {
                        Button("Load earlier messages") {
                            // The message the reader was on, before the older
                            // page is put above it: the scroll offset does not
                            // move on its own, so without this the transcript
                            // stays at the top of the NEW page and the reader
                            // is fifty messages from where they were.
                            let keep = model.messages.first?.id
                            Task {
                                await model.loadEarlier()
                                if let keep { keepPlace(on: keep, proxy) }
                            }
                        }
                        .font(Typography.callout)
                        .foregroundStyle(Palette.paperMuted)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 12)
                    }

                    // Without anybody the reader blocked, and live: see
                    // `ChatModel.visibleMessages`.
                    let rows = model.visibleMessages
                    let actions = boundRowActions
                    ForEach(Array(rows.enumerated()), id: \.element.id) { index, message in
                        // A new calendar day opens with a row that says which
                        // day, the way the web transcript does. The oldest
                        // loaded message always opens one: the day has to be
                        // named somewhere above the first thing said in it,
                        // and the row moves up when older history arrives.
                        if message.id == forumDividerId {
                            ForumUnreadDivider()
                                .id(ForumScrollAnchor.divider)
                                .onAppear { forumDividerOnScreen = true }
                                .onDisappear { forumDividerOnScreen = false }
                        }
                        if model.startsDay(at: index, in: rows) {
                            DaySeparator(date: message.createdAt)
                        }
                        if message.isNudge {
                            NudgeLine(
                                message: message,
                                mine: model.isMine(message),
                                name: model.isMine(message) ? title : message.authorName
                            )
                            .id(message.id)
                            .highPriorityGesture(
                                LongPressGesture(minimumDuration: 0.35)
                                    .onEnded { _ in
                                        openActions(for: message)
                                    }
                            )
                        } else {
                        MessageRow(
                            message: message,
                            // Consecutive messages from one person collapse into
                            // a block, the way the web client groups them — a
                            // repeated avatar every line eats a phone screen.
                            // A day boundary always breaks the block.
                            isGrouped: model.isGrouped(at: index, in: rows) && !model.startsDay(at: index, in: rows)
                                && !forumBreaksGroup(at: index, message: message),
                            isOriginalPoster: forumPost?.post.map { $0.authorId == message.authorId } ?? false,
                            actions: actions
                        )
                        .equatable()
                        .overlay(alignment: .leading) {
                            if let answerId = forumPost?.post?.acceptedAnswerId, answerId == message.id {
                                // The chosen reply, marked in the stream too.
                                Capsule()
                                    .fill(Palette.success)
                                    .frame(width: 3)
                                    .padding(.vertical, 2)
                                    .offset(x: -9)
                                    .accessibilityLabel(Text("Solution"))
                            }
                        }
                        .overlay { jumpOutline(for: message) }
                        .id(message.id)
                        // A gesture rather than `.contextMenu`, because the
                        // quick-reaction row's layout is the whole point and a
                        // context menu will not lay one out. The haptic is what
                        // makes it feel like the system menu it replaces.
                        //
                        // High priority, not `.onLongPressGesture`: the row now
                        // contains buttons (the avatar and the author name), and
                        // a plain gesture on the parent loses to them — holding
                        // on the name opened a profile instead of the menu, and
                        // holding near one did it often enough to be a coin
                        // flip. Priority makes "hold anywhere on the message"
                        // mean one thing. A quick tap still fails the long press
                        // and reaches the buttons as normal.
                        .highPriorityGesture(
                            LongPressGesture(minimumDuration: 0.35)
                                .onEnded { _ in
                                    openActions(for: message)
                                }
                        )

                        // Under the question: the answer, then the count that
                        // starts the conversation. Only when the question is
                        // really the first loaded message.
                        if let forumPost, index == 0, !model.hasMore {
                            if let answer = forumPost.acceptedAnswer {
                                ForumSolutionCard(answer: answer, viewerId: session.currentUser?.id) {
                                    jumpToForumAnswer(proxy)
                                }
                            }
                            ForumRepliesLabel(count: forumPost.post?.replyCount ?? max(0, model.messages.count - 1))
                        }
                        }
                    }

                    if model.messages.isEmpty && !model.isLoading && forumPost == nil {
                        EmptyState(
                            icon: "text.bubble",
                            title: "Start the thread",
                            message: "Nothing here yet. Say something."
                        )
                        .padding(.top, 40)
                    } else if rows.isEmpty && !model.messages.isEmpty && session.blocked.hasLoaded && !model.hasMore
                                && !model.isLoading && forumPost == nil {
                        // Everything loaded is by somebody the reader blocked.
                        // Blank would read as a broken screen; this says why,
                        // in the same words the Baú feed uses.
                        EmptyState(
                            icon: "hand.raised",
                            title: "Nothing to show",
                            message: "Every message here is by somebody you blocked."
                        )
                        .padding(.top, 40)
                        .accessibilityIdentifier("chat.allBlocked")
                    }

                    // THE ONLY THING THAT ANSWERS "is the tail on screen".
                    //
                    // `ChatModel.isNearBottom` guards the auto-scroll below and
                    // was initialised to `true` and never written, so every
                    // arriving message yanked the transcript to the bottom —
                    // including while somebody was reading history, which is
                    // the classic chat-app sin the comment there warns about.
                    //
                    // A `LazyVStack` only builds what is near the viewport, so
                    // this one-point marker at the very end appears when the
                    // tail is in reach and goes away when it is not. That is
                    // exactly the question being asked, and unlike measuring
                    // frames it changes no layout: the row is a point tall and
                    // draws nothing.
                    Color.clear
                        .frame(height: 1)
                        .onAppear {
                            model.isNearBottom = true
                            if forumLanding != nil { forumPassedDivider = true }
                        }
                        .onDisappear { model.isNearBottom = false }
                }
                .padding(.horizontal, Metrics.hPadding)
                .padding(.vertical, 12)
            }
            .scrollDismissesKeyboard(.interactively)
            // Not while a link is putting the transcript on one message: the
            // bottom anchor would pull it back to the tail as rows are
            // measured, the same fight a forum post's landing has.
            .modifier(TranscriptBottomAnchor(enabled: forumPost == nil && !landsOnMessage))
            // Held invisible until it is on its latest message: see
            // `TranscriptOpening.isHidden`. Not `.hidden()`, which would also
            // skip the layout the scroll needs.
            .opacity(TranscriptOpening.isHidden(
                isForumPost: forumPost != nil,
                positioned: transcriptPositioned,
                hasMessages: !model.messages.isEmpty,
                isLoading: model.isLoading,
                holdExpired: transcriptHoldExpired
            ) ? 0 : 1)
            .task {
                try? await Task.sleep(for: TranscriptOpening.maxHold)
                transcriptHoldExpired = true
            }
            .onAppear {
                // Back from a thread or a profile with the transcript already
                // there: `onChange` will not fire for a tail that did not move.
                if !transcriptPositioned, forumPost == nil, !model.messages.isEmpty {
                    positionTranscript(proxy)
                }
            }
            // The TAIL, not the count. The count also moves when older history
            // is prepended (which must not scroll anybody) and stays put when
            // the network page replaces the cached one one-for-one, which is
            // exactly when the tail moved.
            .onChange(of: model.tail) {
                // A post lands where `ForumLanding` says, not on the tail.
                if forumPost != nil && forumLanding == nil { return }
                guard let last = model.messages.last else { return }
                if forumPost == nil && !transcriptPositioned {
                    positionTranscript(proxy)
                    return
                }
                // Only follow the tail. Scrolling someone back to the bottom
                // while they are reading history is the classic chat-app sin.
                guard model.isNearBottom else { return }
                if transcriptOpening {
                    // The fresh page landing over the cached one. Animating
                    // it is what made the transcript visibly race through
                    // every message it skipped.
                    var transaction = Transaction()
                    transaction.disablesAnimations = true
                    withTransaction(transaction) { proxy.scrollTo(last.id, anchor: .bottom) }
                } else {
                    withAnimation(Motion.standard) {
                        proxy.scrollTo(last.id, anchor: .bottom)
                    }
                }
            }
            .onChange(of: jumpTarget) { _, id in
                guard let id else { return }
                // Where a link opens is not a navigation the reader made, so
                // it is not animated; the second pass is for the heights a
                // lazy stack only learns once it has built the rows.
                var transaction = Transaction()
                transaction.disablesAnimations = true
                withTransaction(transaction) { proxy.scrollTo(id, anchor: .center) }
                DispatchQueue.main.async {
                    withTransaction(transaction) { proxy.scrollTo(id, anchor: .center) }
                }
            }
            .onChange(of: forumLanding) { _, target in
                guard let target else { return }
                // Where the app opens is not a navigation the reader made, so
                // it is not animated.
                var transaction = Transaction()
                transaction.disablesAnimations = true
                withTransaction(transaction) {
                    switch target {
                    case .top:
                        proxy.scrollTo(ForumScrollAnchor.header, anchor: .top)
                    case .firstUnread:
                        proxy.scrollTo(ForumScrollAnchor.divider, anchor: .top)
                    case .bottom:
                        if let last = model.messages.last { proxy.scrollTo(last.id, anchor: .bottom) }
                    }
                }
            }
            .overlay(alignment: .bottom) {
                if showsForumJumpPill {
                    ForumJumpPill(count: forumUnreadCount) {
                        withAnimation(Motion.standard) {
                            proxy.scrollTo(ForumScrollAnchor.divider, anchor: .top)
                        }
                    }
                    .padding(.bottom, 12)
                    .transition(.scale(scale: 0.8).combined(with: .opacity))
                }
            }
            .animation(Motion.standard, value: showsForumJumpPill)
        }
    }

    /// After older history lands above the reader: put them back on the message
    /// they were on, no animation. Twice, the second pass once the lazy stack
    /// has measured the rows it just built.
    private func keepPlace(on id: String, _ proxy: ScrollViewProxy) {
        var transaction = Transaction()
        transaction.disablesAnimations = true
        withTransaction(transaction) { proxy.scrollTo(id, anchor: .top) }
        DispatchQueue.main.async {
            withTransaction(transaction) { proxy.scrollTo(id, anchor: .top) }
        }
    }

    /// Puts a channel that has just opened on its latest message, with nothing
    /// in between on screen.
    ///
    /// THE BUG THIS REPLACES. The first page arriving was an ordinary "the
    /// count changed while the tail was in view" (an empty list's tail is
    /// always in view), so it got the same `withAnimation` scroll as a new
    /// message, from the TOP of a fresh `LazyVStack` to the bottom of fifty
    /// messages it had never measured. That animation, run during the push,
    /// is the scroll through history somebody sees every time they open a
    /// channel: "Load earlier messages", yesterday, and everything since,
    /// racing past in half a second.
    ///
    /// Now: no animation, a second pass once the rows near the tail have been
    /// built (a lazy stack only knows its real heights after it has made the
    /// rows, so the first jump lands on estimates), and the list stays
    /// invisible until both have run.
    private func positionTranscript(_ proxy: ScrollViewProxy) {
        guard let last = model.messages.last else { return }
        var transaction = Transaction()
        transaction.disablesAnimations = true
        withTransaction(transaction) { proxy.scrollTo(last.id, anchor: .bottom) }
        DispatchQueue.main.async {
            if let tail = model.messages.last {
                withTransaction(transaction) { proxy.scrollTo(tail.id, anchor: .bottom) }
            }
            transcriptPositioned = true
        }
    }

    /// "↓ N novas": there are unread replies and their divider is off screen,
    /// and the reader has not yet scrolled through to the end.
    private var showsForumJumpPill: Bool {
        forumPost != nil && forumLanding != nil && forumDividerId != nil
            && forumUnreadCount > 0 && !forumDividerOnScreen && !forumPassedDivider
            && forumDividerId != model.messages.first?.id
    }

    /// The question and its answer are one block; the conversation starts
    /// after the count, and a new block starts at the "Novas" divider.
    private func forumBreaksGroup(at index: Int, message: Message) -> Bool {
        guard forumPost != nil else { return false }
        if message.id == forumDividerId { return true }
        return index == 1 && !model.hasMore
    }

    private func jumpToForumAnswer(_ proxy: ScrollViewProxy) {
        guard let id = forumPost?.post?.acceptedAnswerId else { return }
        if model.messages.contains(where: { $0.id == id }) {
            withAnimation(Motion.standard) { proxy.scrollTo(id, anchor: .center) }
        } else {
            // Older than the loaded window: read back until it is there.
            Task {
                var pages = 0
                while model.hasMore, pages < ForumLanding.maxPages,
                      !model.messages.contains(where: { $0.id == id }) {
                    await model.loadEarlier()
                    pages += 1
                }
                withAnimation(Motion.standard) { proxy.scrollTo(id, anchor: .center) }
            }
        }
    }

    private func openActions(for message: Message) {
        // A photo on its way out has nothing to offer yet.
        guard !message.isPending || !UnsentAction.offered(for: message).isEmpty else { return }
        Haptics.menuOpened()
        withAnimation(Motion.standard) { actionTarget = message }
    }

    /// The long-press menu. Editing is yours alone; deleting is yours OR
    /// anybody's when you manage this server; pinning is free in a DM and
    /// manager-only in a server channel; reporting is other people's only. Every
    /// one of those is `Moderation`'s answer rather than this file's, so the menu
    /// cannot offer what the API would refuse — or hide what it would allow.
    private func messageActions(for message: Message) -> some View {
        MessageActionsOverlay(
            message: message,
            quickReactions: ChatModel.quickReactions,
            canStartThreads: canStartThreads,
            isMine: model.isMine(message),
            canDelete: Moderation.canDelete(
                isMine: model.isMine(message), serverRole: server?.role
            ),
            canPin: Moderation.canPin(inServer: server != nil, serverRole: server?.role),
            canReport: !model.isMine(message) && !message.isWebhook,
            canForward: canForward(message),
            onForward: { startForward(message) },
            canBlock: !model.isMine(message) && !message.isWebhook && !message.isNudge,
            onBlock: { blockTarget = message },
            onReact: { emoji in
                Task { await model.toggleReaction(emoji, on: message) }
            },
            onMoreReactions: { reactionTarget = message },
            onReply: {
                model.beginReply(to: message)
                composerFocused = true
            },
            onOpenThread: {
                // Start a thread, or open the one this message already has —
                // the server route is idempotent, so both are the same tap.
                if let existing = message.thread {
                    openedThread = existing
                } else {
                    Task { openedThread = await model.startThread(on: message) }
                }
            },
            onCopy: { UIPasteboard.general.string = message.body },
            onRetrySend: { model.retrySend(message) },
            onDiscardUnsent: { model.discardUnsent(message) },
            onTogglePin: { Task { await model.togglePin(message) } },
            onReport: {
                reportTarget = .message(id: message.id, authorName: message.authorName)
            },
            onEdit: {
                model.beginEdit(message)
                composerFocused = true
            },
            onDelete: { Task { await model.delete(message) } },
            onDismiss: { withAnimation(Motion.standard) { actionTarget = nil } },
            solution: forumSolutionAction(for: message),
            onToggleSolution: {
                guard let forumPost else { return }
                Haptics.selection()
                Task {
                    if forumPost.post?.acceptedAnswerId == message.id {
                        await forumPost.clearAnswer()
                    } else {
                        await forumPost.markAnswer(message)
                    }
                }
            }
        )
    }

    // MARK: - Encaminhar

    /// "Forward" is offered on a message of a server channel, a thread or a
    /// forum post, while the flag is on. A conversation is never a source (the
    /// server answers 422), and neither is a nudge or a row it has not
    /// confirmed yet.
    private func canForward(_ message: Message) -> Bool {
        forwardsEnabled && conversation == nil && !message.isNudge
            && !message.isPending && !message.blocked
    }

    /// Opens the picker. Whether this message is stuck in its server is asked
    /// of the channel list first (a cached read), so the picker never offers a
    /// DM or another server for a private channel's message.
    private func startForward(_ message: Message) {
        let serverId = server?.id ?? flagsServerId
        // Only the latest tap may open the picker: a slow read for an earlier
        // message must not land after, and replace, a later one.
        forwardStart?.cancel()
        forwardStart = Task {
            var channels: [Channel]?
            if let serverId { channels = try? await session.api.channels(serverId: serverId) }
            guard !Task.isCancelled else { return }
            let stays = ForwardSource.messageStaysIn(message, serverId: serverId, channels: channels)
            forwardSource = ForwardSource.message(message, stayInServerId: stays)
        }
    }

    /// A forwarded message's card asked for one message: read back until the
    /// history has it (a bounded number of pages), scroll there, outline it for
    /// a moment. A message older than that, or gone, leaves the channel on its
    /// latest message, which is where it would have opened anyway.
    private func landOnJumpTarget() async {
        guard let id = jumpToMessageId else { return }
        jumpedHere = true
        defer { onJumped() }
        var pages = 0
        while model.hasMore, pages < 12, !model.messages.contains(where: { $0.id == id }) {
            await model.loadEarlier()
            pages += 1
        }
        guard model.messages.contains(where: { $0.id == id }) else { return }
        transcriptPositioned = true
        jumpTarget = id
        withAnimation(Motion.standard) { highlightedMessageId = id }
        try? await Task.sleep(for: .seconds(2.5))
        withAnimation(Motion.standard) { highlightedMessageId = nil }
    }

    @ViewBuilder
    private func jumpOutline(for message: Message) -> some View {
        if highlightedMessageId == message.id {
            RoundedRectangle(cornerRadius: Metrics.cornerRadiusSmall, style: .continuous)
                .strokeBorder(Palette.signal, lineWidth: 2)
                .allowsHitTesting(false)
                .transition(.opacity)
                .accessibilityIdentifier("message.jumpOutline")
        }
    }

    /// The author and staff mark a reply as the answer. Never the question
    /// itself, and never a row the server has not confirmed yet.
    private func forumSolutionAction(for message: Message) -> ForumSolutionAction? {
        guard let forumPost, forumPost.canEdit, !message.isPending else { return nil }
        if !model.hasMore, message.id == model.messages.first?.id { return nil }
        return forumPost.post?.acceptedAnswerId == message.id ? .unmark : .mark
    }

    @ViewBuilder
    private var attachmentStrip: some View {
        if !model.pendingAttachments.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(model.pendingAttachments) { item in
                        ZStack(alignment: .topTrailing) {
                            if let image = UIImage(data: item.data) {
                                Image(uiImage: image)
                                    .resizable()
                                    .scaledToFill()
                                    .frame(width: 64, height: 64)
                                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                            }
                            Button {
                                model.removeAttachment(item.id)
                            } label: {
                                Image(systemName: "xmark.circle.fill")
                                    .font(.system(size: 17))
                                    .foregroundStyle(Palette.paper, Palette.inkDeep)
                            }
                            .offset(x: 5, y: -5)
                        }
                    }
                }
                .padding(.horizontal, Metrics.hPadding)
                .padding(.vertical, 8)
            }
            .background(Palette.inkDeep)
            .transition(.move(edge: .bottom).combined(with: .opacity))
        }
    }

    /// The people a mention may name here, read the first time a `@` is typed: a
    /// server's members, or the other people in a conversation.
    private func loadMentionCandidates() async {
        guard !mentionsLoaded else { return }
        mentionsLoaded = true
        if let conversation {
            mentionCandidates = conversation.participants.map(\.mentionCandidate)
        } else if let serverId = server?.id ?? flagsServerId,
                  let members = try? await session.api.members(serverId: serverId) {
            mentionCandidates = members.map(\.mentionCandidate)
        } else {
            // Try again on the next `@`.
            mentionsLoaded = false
        }
    }

    @ViewBuilder
    private var composerContext: some View {
        if let target = model.replyingTo ?? model.editing {
            let isEdit = model.editing != nil
            HStack(spacing: 8) {
                Image(systemName: isEdit ? "pencil" : "arrowshape.turn.up.left.fill")
                    .font(.system(size: 11))
                    .foregroundStyle(Palette.signal)
                Text(isEdit
                     ? String(localized: "Editing message")
                     : String(localized: "Replying to \(target.authorName)"))
                    .font(Typography.caption)
                    .foregroundStyle(Palette.paperMuted)
                    .lineLimit(1)
                Spacer()
                Button {
                    model.cancelComposerContext()
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 11, weight: .bold))
                        .foregroundStyle(Palette.paperMuted)
                }
            }
            .padding(.horizontal, Metrics.hPadding)
            .padding(.vertical, 8)
            .background(Palette.surface)
            .transition(.move(edge: .bottom).combined(with: .opacity))
        }
    }

    /// The timeout notice, rendered verbatim — the server writes the whole
    /// sentence precisely so clients cannot drift into their own explanations.
    /// Dismissible, because it re-arrives on the next refused attempt anyway.
    @ViewBuilder
    private var sanctionRow: some View {
        if let sanction = model.sanction {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: "hand.raised.fill")
                    .font(.system(size: 12))
                    .foregroundStyle(Palette.warning)
                    .padding(.top, 2)
                Text(sanction.message)
                    .font(Typography.caption)
                    .foregroundStyle(Palette.paper)
                Spacer()
                Button {
                    model.sanction = nil
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 11, weight: .bold))
                        .foregroundStyle(Palette.paperMuted)
                }
                .accessibilityLabel("Dismiss")
            }
            .padding(.horizontal, Metrics.hPadding)
            .padding(.vertical, 8)
            .background(Palette.warning.opacity(0.12))
            .transition(.move(edge: .bottom).combined(with: .opacity))
        }
    }

    /// Whatever went wrong, said out loud, directly above the composer.
    ///
    /// `ChatModel.error` was write-only until now: eight code paths set it and
    /// no view ever read it, so a GIF the server refused, a history page that
    /// failed to load and a send that was rejected were all equally silent.
    /// Above the composer rather than over it, because the panel now occupies
    /// the bottom of the screen and a notice underneath it would be a notice
    /// nobody sees — the exact failure being fixed.
    @ViewBuilder
    private var errorRow: some View {
        if let error = model.error {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: "exclamationmark.triangle.fill")
                    .font(.system(size: 12))
                    .foregroundStyle(Palette.danger)
                    .padding(.top, 2)
                Text(error)
                    .font(Typography.caption)
                    .foregroundStyle(Palette.paper)
                    .accessibilityIdentifier("chat.error")
                Spacer()
                Button {
                    withAnimation(Motion.standard) { model.error = nil }
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 11, weight: .bold))
                        .foregroundStyle(Palette.paperMuted)
                }
                .accessibilityLabel("Dismiss")
            }
            .padding(.horizontal, Metrics.hPadding)
            .padding(.vertical, 8)
            .background(Palette.danger.opacity(0.12))
            .transition(.move(edge: .bottom).combined(with: .opacity))
        }
    }

    /// The slow mode countdown, directly above the composer like the other
    /// notices, and only while there is something to count. It replaces the
    /// send button rather than sitting beside a disabled one: a greyed arrow
    /// says "broken", a number that shrinks says "wait".
    @ViewBuilder
    private var slowModeRow: some View {
        if let notice = model.slowModeNotice {
            HStack(spacing: 8) {
                Image(systemName: "hourglass")
                    .font(.system(size: 12))
                    .foregroundStyle(Palette.paperMuted)
                Text(notice)
                    .font(Typography.caption)
                    .foregroundStyle(Palette.paperMuted)
                    .monospacedDigit()
                    .accessibilityIdentifier("chat.slowMode")
                Spacer()
            }
            .padding(.horizontal, Metrics.hPadding)
            .padding(.vertical, 6)
            .transition(.move(edge: .bottom).combined(with: .opacity))
        }
    }

    @ViewBuilder
    private var nudgeNoticeRow: some View {
        if let notice = model.nudgeNotice {
            HStack(spacing: 8) {
                Image(systemName: "iphone.radiowaves.left.and.right")
                    .font(.system(size: 12))
                    .foregroundStyle(Palette.warning)
                Text(notice)
                    .font(Typography.caption)
                    .foregroundStyle(Palette.paperSubtle)
                    .accessibilityIdentifier("chat.nudgeNotice")
                Spacer()
            }
            .padding(.horizontal, Metrics.hPadding)
            .padding(.vertical, 6)
            .transition(.opacity.combined(with: .move(edge: .bottom)))
        }
    }

    /// Server bots at work, in place of "is typing". Nothing is drawn, and
    /// nothing is read beyond an empty dictionary, in a channel with no bot.
    @ViewBuilder
    private var botActivityRow: some View {
        if !model.botWork.isEmpty {
            BotActivityRows(work: model.botWorkRows)
        }
    }

    /// "The bot did not answer you", above the composer and dismissible.
    @ViewBuilder
    private var botNoticeRow: some View {
        if let notice = model.botNotice {
            BotNoticeRow(notice: notice) { model.botNotice = nil }
        }
    }

    @ViewBuilder
    private var typingRow: some View {
        if !model.typingNames.isEmpty {
            HStack(spacing: 8) {
                TypingDots()
                Text(model.typingDescription)
                    .font(Typography.caption)
                    .foregroundStyle(Palette.paperMuted)
                Spacer()
            }
            .padding(.horizontal, Metrics.hPadding)
            .padding(.bottom, 4)
            .transition(.opacity.combined(with: .move(edge: .bottom)))
        }
    }
}

/// The composer: one floating pill.
///
/// Everything that adds *content* lives inside the pill — attach on the leading
/// edge, the smiley on the trailing one — and the send button only exists when
/// there is something to send. That is deliberate: an always-present grey
/// arrow is a permanent piece of furniture that says "nothing to do here", and
/// the two content buttons flanking the field is what makes the field read as
/// the input rather than as one control among four.
///
/// One smiley, not a smiley and a "GIF": emoji and GIFs are the same errand
/// ("put something expressive in this message") and they now share one sheet.
/// The composer bound to the draft, in a view of its own: reading the draft
/// here keeps a keystroke from re-running the whole of `ChatView`.
private struct DraftComposer: View {
    @Bindable var model: ChatModel
    let isSending: Bool
    let isHeld: Bool
    let canAttach: Bool
    let hasAttachments: Bool
    let isExpressing: Bool
    let onSend: () -> Void
    let onType: () -> Void
    let onAttach: () -> Void
    let onExpress: () -> Void
    let recorder: VoiceRecorder?
    let callIsLive: Bool
    let seatedInVoiceRoom: Bool
    let placeholder: LocalizedStringKey

    var body: some View {
        Composer(
            text: $model.draft,
            isSending: isSending,
            isHeld: isHeld,
            canAttach: canAttach,
            hasAttachments: hasAttachments,
            isExpressing: isExpressing,
            onSend: onSend,
            onType: onType,
            onAttach: onAttach,
            onExpress: onExpress,
            recorder: recorder,
            callIsLive: callIsLive,
            seatedInVoiceRoom: seatedInVoiceRoom,
            placeholder: placeholder
        )
    }
}

/// The `@` suggestions above the composer. A view of its own for the same
/// reason as `DraftComposer`: it reads the draft on every keystroke.
private struct MentionStrip: View {
    let model: ChatModel
    let candidates: [MentionCandidate]
    /// False for a forum post's reply.
    let offered: Bool
    let loadCandidates: @MainActor () async -> Void
    @Environment(SessionStore.self) private var session

    private var isTyping: Bool {
        offered && MentionAutocomplete.findAtEnd(of: model.draft) != nil
    }

    /// The members matching the `@token` at the end of the draft, best first
    /// (`MentionAutocomplete`, the web's rules). Nothing while no token is being
    /// typed, and nothing for a forum post's reply (its replies are not mentions
    /// of the people in a channel).
    private var suggestions: [MentionCandidate] {
        guard offered, let active = MentionAutocomplete.findAtEnd(of: model.draft) else { return [] }
        let me = session.currentUser?.id
        return MentionAutocomplete.filter(candidates.filter { $0.id != me }, query: active.query)
    }

    var body: some View {
        let suggestions = self.suggestions
        // The members are read the first time a `@` is typed, not on every open.
        Color.clear.frame(height: 0)
            // Keyed on the draft's length while a token is open, so a members read
            // that failed is tried again on the next keystroke (`mentionsLoaded`
            // keeps a read that worked from repeating).
            .task(id: isTyping ? model.draft.count : -1) {
                if isTyping { await loadCandidates() }
            }
        if !suggestions.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(suggestions) { candidate in
                        Button {
                            insertMention(candidate)
                        } label: {
                            HStack(spacing: 8) {
                                Avatar(name: candidate.displayName, seed: candidate.id, size: 24, url: candidate.avatarUrl)
                                VStack(alignment: .leading, spacing: 0) {
                                    Text(verbatim: candidate.displayName)
                                        .font(Typography.callout.weight(.semibold))
                                        .foregroundStyle(Palette.paper)
                                        .lineLimit(1)
                                    if let username = candidate.username {
                                        Text(verbatim: "@\(username)")
                                            .font(Typography.caption)
                                            .foregroundStyle(Palette.paperMuted)
                                            .lineLimit(1)
                                    }
                                }
                            }
                            .padding(.horizontal, 10)
                            .frame(minHeight: 44)
                            .background(Capsule().fill(Palette.surfaceRaised))
                            .contentShape(Capsule())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(Text(verbatim: "@\(candidate.username ?? candidate.displayName)"))
                        .accessibilityIdentifier("mention.suggestion.\(candidate.username ?? candidate.id)")
                    }
                }
                .padding(.horizontal, Metrics.hPadding)
                .padding(.vertical, 6)
            }
            .background(Palette.surface)
            .transition(.opacity)
            .accessibilityIdentifier("mention.strip")
        }
    }

    private func insertMention(_ candidate: MentionCandidate) {
        guard let username = candidate.username, let active = MentionAutocomplete.findAtEnd(of: model.draft) else { return }
        model.draft = MentionAutocomplete.apply(to: model.draft, active: active, username: username).value
        model.noteTyping()
    }
}

struct Composer: View {
    @Environment(\.appLook) private var look
    @Binding var text: String
    let isSending: Bool
    /// Slow mode is counting down. The draft stays editable; only sending is
    /// withheld, because the server would refuse it anyway.
    var isHeld: Bool = false
    var canAttach: Bool = false
    var hasAttachments: Bool = false
    /// Whether the expression panel is currently open. The smiley is a toggle,
    /// so it has to look like one — an unlit button over an open panel reads as
    /// "tap me to open the thing that is already open".
    var isExpressing: Bool = false
    let onSend: () -> Void
    let onType: () -> Void
    var onAttach: () -> Void = {}
    var onExpress: () -> Void = {}
    /// Non-nil when voice notes are on for this conversation. The microphone
    /// takes the send button's place while there is nothing to send.
    var recorder: VoiceRecorder? = nil
    /// A pqp call holds the microphone, so recording is refused (see
    /// `VoiceRecordGate`).
    var callIsLive = false
    var seatedInVoiceRoom = false
    /// What the empty field says. A forum post asks for a reply to the post.
    var placeholder: LocalizedStringKey = "Message"

    private var canSend: Bool {
        // A photo with no caption is a valid message, so attachments alone
        // are enough to enable sending.
        (!text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || hasAttachments)
            && !isSending && !isHeld
    }

    private var isLocked: Bool {
        if let recorder, case .locked = recorder.phase { return true }
        return false
    }

    private var isHolding: Bool { recorder?.phase == .holding }

    var body: some View {
        Group {
            if let recorder, isLocked {
                VoiceLockedPanel(recorder: recorder)
            } else {
                row
            }
        }
        .animation(Motion.press, value: canSend)
        .padding(.horizontal, Metrics.hPadding)
        .padding(.vertical, 10)
        .background(Palette.inkDeep)
    }

    private var row: some View {
        HStack(alignment: .bottom, spacing: 8) {
            if let recorder, isHolding {
                VoiceRecordingBar(recorder: recorder)
            } else {
            HStack(alignment: .bottom, spacing: 4) {
                if canAttach {
                    Button(action: onAttach) {
                        Image(systemName: "plus")
                            .font(.system(size: 17, weight: .semibold))
                            .foregroundStyle(Palette.paperMuted)
                            .frame(width: 34, height: 34)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("composer.attach")
                    .accessibilityLabel("Add photo")
                }

                // The system's own placeholder grey is too faint on the new
                // look's light field. Nil keeps it, which is classic.
                TextField(
                    placeholder,
                    text: $text,
                    prompt: look == .pqp ? Text(placeholder).foregroundStyle(Palette.paperMuted) : nil,
                    axis: .vertical
                )
                    // Stable identifiers: a SwiftUI TextField's accessibility
                    // label is its placeholder, which vanishes once the field
                    // has text — so a UI test that queries by "Message" stops
                    // finding it exactly when it is being edited.
                    .accessibilityIdentifier("composer.input")
                    .textFieldStyle(.plain)
                    .font(Typography.body)
                    .foregroundStyle(Palette.paper)
                    .lineLimit(1...5)
                    .padding(.vertical, 8)
                    .padding(.leading, canAttach ? 0 : 8)
                    .onChange(of: text) { _, _ in onType() }

                Button(action: onExpress) {
                    Image(systemName: isExpressing ? "keyboard" : "face.smiling")
                        .font(.system(size: 18))
                        .foregroundStyle(isExpressing ? Palette.signal : Palette.paperMuted)
                        .frame(width: 34, height: 34)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("composer.express")
                .accessibilityLabel("Emoji and GIFs")
                .accessibilityAddTraits(isExpressing ? .isSelected : [])
            }
            .padding(.horizontal, 5)
            // A continuous rounded rectangle rather than a Capsule: at one line
            // it reads as a pill, and at five it does not turn into a lozenge
            // with the text swimming in the middle.
            .background(
                RoundedRectangle(cornerRadius: 22, style: .continuous)
                    .fill(Palette.surface)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 22, style: .continuous)
                    .strokeBorder(Palette.cardEdge, lineWidth: 1)
            )
            }

            if canSend {
                Button(action: onSend) {
                    Image(systemName: "arrow.up")
                        .accessibilityHidden(true)
                        .font(.system(size: 16, weight: .bold))
                        .foregroundStyle(Palette.onSignal)
                        .frame(width: 40, height: 40)
                        .background(Circle().fill(Palette.signalFill))
                }
                .accessibilityIdentifier("composer.send")
                .accessibilityLabel("Send")
                .transition(.scale(scale: 0.6).combined(with: .opacity))
            } else if let recorder {
                // Nothing to send, so the button becomes the microphone. Held by
                // slow mode it stays visible but dead, like Send would be.
                VoiceMicButton(
                    recorder: recorder,
                    callIsLive: callIsLive,
                    seatedInVoiceRoom: seatedInVoiceRoom,
                    isDisabled: isHeld || isSending
                )
                .transition(.scale(scale: 0.6).combined(with: .opacity))
            }
        }
    }
}

/// The row that names a day.
///
/// Between two hairlines rather than on a pill, because a pill is what a
/// message bubble would be and this is not a message: it is the transcript's
/// own rule, the same one the web draws. The time on each message stays where
/// it is; this only says which day those times belong to.
struct DaySeparator: View {
    let date: Date

    @Environment(\.appLook) private var look

    var body: some View {
        HStack(spacing: 12) {
            if look == .pqp {
                // The new look has no hairlines: a quiet pill, centred.
                label
                    .padding(.horizontal, 12)
                    .padding(.vertical, 4)
                    .background(Capsule().fill(Palette.surface))
                    .frame(maxWidth: .infinity)
            } else {
                Rectangle().fill(Palette.border).frame(height: 1)
                label
                Rectangle().fill(Palette.border).frame(height: 1)
            }
        }
        .padding(.vertical, 10)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("chat.day")
    }

    private var label: some View {
        Text(DayLabels.label(for: date))
            .font(Typography.caption)
            .foregroundStyle(Palette.paperMuted)
            .lineLimit(1)
            .fixedSize()
    }
}

/// What a transcript row can ask its screen to do.
///
/// One object for the screen's life, so that handing it to a row never makes the
/// row look changed. The screen re-points the closures on every pass
/// (`ChatView.boundRowActions`), and every row reads them at the moment of the
/// tap, so a row that was not drawn again never acts on an old state.
@MainActor
final class MessageRowActions {
    /// For a transcript that only shows messages (the reported-message preview).
    static let inert = MessageRowActions()

    var toggleReaction: (String, Message) -> Void = { _, _ in }
    var openThread: (ThreadSummary) -> Void = { _ in }
    /// Tapping who said it opens them. This is the discovery path that was
    /// missing: before it, the only way to befriend someone you were talking to
    /// was to already know their full `name#1234` and type it into a different
    /// screen.
    var openProfile: (ProfileSubject) -> Void = { _ in }
    /// On a row that was not sent.
    var retrySend: (Message) -> Void = { _ in }
    var discardUnsent: (Message) -> Void = { _ in }
}

/// Everything the screen tells a row. The row is drawn again only when one of
/// these differs, so whatever a new feature needs from the screen belongs here,
/// where `==` is written by the compiler and cannot forget a field.
struct MessageRowContent: Equatable, Sendable {
    let message: Message
    let isGrouped: Bool
    /// In a forum post, the person who asked: an "OP" beside their name
    /// wherever they appear in it.
    let isOriginalPoster: Bool
    /// The minute, for a row with a thread: its chip says how long ago the last
    /// reply was, and whether the thread has been archived by age. Nil for every
    /// other row, which shows nothing that goes stale.
    let minute: Int?

    init(message: Message, isGrouped: Bool, isOriginalPoster: Bool = false, now: Date = Date()) {
        self.message = message
        self.isGrouped = isGrouped
        self.isOriginalPoster = isOriginalPoster
        minute = message.thread == nil ? nil : Int(now.timeIntervalSinceReferenceDate / 60)
    }
}

/// `Equatable` so that a keystroke, a typing frame or somebody else's message
/// does not redraw every row on screen. What a row reads for itself (the look,
/// the session, the block list, custom emoji pictures) still redraws it: SwiftUI
/// follows those separately from `==`.
///
/// A new stored property here has to be either in `==` or a property wrapper
/// SwiftUI watches. `MessageRowEqualityTests` fails on any other.
struct MessageRow: View, Equatable {
    let content: MessageRowContent
    let actions: MessageRowActions

    init(
        message: Message,
        isGrouped: Bool,
        isOriginalPoster: Bool = false,
        actions: MessageRowActions = .inert
    ) {
        content = MessageRowContent(message: message, isGrouped: isGrouped, isOriginalPoster: isOriginalPoster)
        self.actions = actions
    }

    nonisolated static func == (lhs: MessageRow, rhs: MessageRow) -> Bool {
        lhs.content == rhs.content && lhs.actions === rhs.actions
    }

    private var message: Message { content.message }
    private var isGrouped: Bool { content.isGrouped }
    private var isOriginalPoster: Bool { content.isOriginalPoster }

    /// A webhook has no account behind it, so there is nobody to open.
    private var isPerson: Bool { !message.isWebhook }

    @Environment(\.appLook) private var look
    @Environment(SessionStore.self) private var session
    /// The new look puts a message that names the reader on a warm ground.
    /// Classic has never marked one, and still does not.
    private var namesMe: Bool {
        look == .pqp && !message.blocked
            && MentionText.names(session.currentUser?.username, in: message.body)
    }
    /// The card for a Baú post link in this message; `.loading` until asked.
    @State private var bauState: BauCardState = .loading

    /// The same-instance Baú permalink this message gets a card for, if any.
    /// A blocked message gets none: it is hidden, not unfurled.
    private var bauSelection: BauShare.Selection? {
        // A forward's fallback body carries the permalink its own card opens:
        // a second, Baú card for the same link would say it twice.
        message.blocked || message.hasForwardFallbackBody
            ? nil : BauShare.selectCardLink(in: message.body)
    }

    private var bauCardShown: Bool {
        if case .ok = bauState { return bauSelection != nil }
        return false
    }

    /// The card replaces the link while it loads and once it shows; the words
    /// the sender wrote stay. When the viewer may not see the post the body is
    /// untouched, so the plain link is exactly what it was.
    private var displayBody: String {
        // The forwarder's own words; nothing when the body is only the
        // fallback an old client reads.
        let words = message.forwardComment
        guard let bauSelection, bauState != .unavailable else { return words }
        return BauShare.strippingLink(bauSelection.link, from: words)
    }

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            if isGrouped {
                // Keeps the text column aligned without repeating the avatar.
                Color.clear.frame(width: 36, height: 1)
            } else {
                Button {
                    actions.openProfile(ProfileSubject(message: message))
                } label: {
                    Avatar(name: message.authorName, seed: message.authorId, size: 36,
                           url: message.authorAvatarUrl)
                }
                .buttonStyle(.plain)
                .disabled(!isPerson)
                .accessibilityIdentifier("message.avatar")
                .accessibilityLabel(Text("Open \(message.authorName)'s profile"))
            }

            VStack(alignment: .leading, spacing: 3) {
                if !isGrouped {
                    HStack(spacing: 6) {
                        Button {
                            actions.openProfile(ProfileSubject(message: message))
                        } label: {
                            Text(message.authorName)
                                .font(Typography.bodyMedium)
                                .foregroundStyle(Palette.paper)
                        }
                        .buttonStyle(.plain)
                        .disabled(!isPerson)
                        .accessibilityIdentifier("message.author")
                        if message.isServerBot {
                            ServerBotTags()
                        }
                        if isOriginalPoster && !message.isWebhook {
                            Text("OP")
                                .font(Typography.text(9, .bold))
                                .tracking(0.6)
                                .foregroundStyle(Palette.signal)
                                .padding(.horizontal, 4)
                                .padding(.vertical, 1.5)
                                .background(Capsule().fill(Palette.signal.opacity(0.16)))
                                .accessibilityLabel(Text("Original poster"))
                        }
                        if message.isWebhook {
                            Text("WEBHOOK")
                                .font(Typography.text(9, .bold))
                                .tracking(0.6)
                                .foregroundStyle(Palette.onSignal)
                                .padding(.horizontal, 4)
                                .padding(.vertical, 1.5)
                                .background(Capsule().fill(Palette.signalFill))
                        }
                        Text(message.createdAt, format: .dateTime.hour().minute())
                            .font(Typography.caption)
                            .foregroundStyle(Palette.paperMuted)
                    }
                }

                // A reply to somebody the reader blocked would quote their words
                // in a line of its own, so the quote goes with the person.
                if let reply = message.replyTo,
                   !(reply.authorId.map { session.blocked.contains($0) } ?? false) {
                    ReplyChip(reply: reply)
                }

                if let storyId = message.storyId {
                    StoryQuoteCard(storyId: storyId, authorName: message.authorName)
                }

                if message.blocked {
                    Text("Message hidden. You blocked this person.")
                        .font(Typography.callout)
                        .italic()
                        .foregroundStyle(Palette.paperMuted)
                } else if let gifURL = GifLinks.mediaBody(message.body) {
                    // A body that is nothing but a GIF link is the picture,
                    // not the link. Both other clients do this, and without it
                    // a pasted Klipy URL reads here as a hundred characters of
                    // text where everyone else sees a GIF move. See `GifLinks`
                    // for the allowlist and why there is one.
                    AnimatedImageView(url: gifURL)
                        .frame(maxWidth: 260, maxHeight: 260)
                        .clipShape(RoundedRectangle(cornerRadius: Metrics.cornerRadiusSmall, style: .continuous))
                        .accessibilityLabel(Text("GIF"))
                } else if let chance = message.chance {
                    ChanceCard(chance: chance)
                } else if !displayBody.isEmpty {
                    // Deliberately NOT `.textSelection(.enabled)`: selectable
                    // text eats the long press, and the long press is now how
                    // the whole action menu is reached. "Copy text" is in that
                    // menu, which is the errand selection was serving anyway.
                    MessageBodyText(body: MissedCallText.shown(displayBody))
                        .font(Typography.body)
                        .foregroundStyle(Palette.paper)
                }

                if let forward = message.forward, !message.blocked {
                    ForwardCard(forward: forward)
                }

                if let bauSelection {
                    BauPostCardSlot(link: bauSelection.link, state: bauState)
                }

                ForEach(message.attachments) { attachment in
                    if attachment.isVoiceNote {
                        VoiceNoteCard(message: message, attachment: attachment)
                    } else {
                        AttachmentChip(attachment: attachment)
                    }
                }

                // The card is the preview of a Baú link; a generic unfurl of
                // the same URL beside it would say the same thing twice.
                // Only the Baú link's own unfurl is dropped; a different URL in
                // the same message keeps its preview.
                ForEach(message.embeds.filter { embed in
                    !(bauCardShown && URL(string: embed.url).flatMap { BauShare.inAppTarget(for: $0) } != nil)
                }, id: \.url) { embed in
                    EmbedCard(embed: embed)
                }

                // What a webhook sent beside its text: an RSS item's card
                // under a feed post. Decoded all along and never drawn, so a
                // feed post was a bare link here (forum QA P20).
                ForEach(Array(message.webhookEmbeds.enumerated()), id: \.offset) { _, embed in
                    WebhookEmbedCard(embed: embed)
                }

                if let failure = message.sendFailure {
                    UnsentNotice(
                        failure: failure,
                        onRetry: { actions.retrySend(message) },
                        onDiscard: { actions.discardUnsent(message) }
                    )
                }

                if message.editedAt != nil {
                    Text("edited")
                        .font(Typography.text(10))
                        .foregroundStyle(Palette.paperMuted)
                }

                if !message.reactions.isEmpty {
                    ReactionRow(reactions: message.reactions) { actions.toggleReaction($0, message) }
                }

                if let thread = message.thread {
                    ThreadChip(thread: thread) { actions.openThread(thread) }
                }
            }

            Spacer(minLength: 0)
        }
        .padding(.vertical, isGrouped && !namesMe ? 1 : 6)
        .background {
            if namesMe {
                RoundedRectangle(cornerRadius: Metrics.cornerRadius, style: .continuous)
                    .fill(Palette.mentionRow)
                    .overlay(alignment: .leading) {
                        Capsule()
                            .fill(Palette.mentionBar)
                            .frame(width: 3)
                            .padding(.vertical, 10)
                            .padding(.leading, 3)
                    }
                    .padding(.horizontal, -10)
            }
        }
        // A pending message is dimmed rather than hidden, so the text is
        // visibly "yours already" while the round trip completes.
        // One that is not going out by itself is not on its way: it says so.
        .opacity(message.isPending && message.sendFailure == nil ? 0.55 : 1)
        .animation(Motion.standard, value: message.isPending)
        .animation(Motion.standard, value: message.sendFailure)
        .task(id: bauSelection?.link.ref) { await loadBauCard() }
    }

    private func loadBauCard() async {
        guard let ref = bauSelection?.link.ref else { return }
        bauState = .loading
        let api = session.api
        let card = await BauCardStore.shared.card(
            serverId: ref.serverId, postId: ref.postId, lang: BauShare.cardLanguage()
        ) { serverId, postId, lang in
            try await api.communityHomePostCard(serverId: serverId, postId: postId, lang: lang)
        }
        guard !Task.isCancelled else { return }
        bauState = card.map(BauCardState.ok) ?? .unavailable
    }
}

/// Message bodies are markdown on the web client, so the same text has to
/// render the same way here — `**bold**` shown literally reads as a bug to
/// anyone who typed it on the other platform.
///
/// `inlineOnlyPreservingWhitespace` is deliberate: it covers bold, italics,
/// strikethrough, inline code and links while keeping the author's line breaks,
/// and it cannot produce block elements (headings, quote bars) that would need
/// bespoke layout. Parsing failure falls back to the raw text — a message must
/// never be dropped because its punctuation confused a parser.
struct MessageBodyText: View {
    let raw: String

    init(body: String) { raw = body }

    private var attributed: AttributedString { Self.attributed(raw) }

    /// Also what the Baú draws between `#channel` links, so both read alike.
    static func attributed(_ raw: String) -> AttributedString {
        guard var parsed = try? AttributedString(
            markdown: raw,
            options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        ) else { return AttributedString(raw) }
        // A pasted Baú permalink is not a markdown link, so nothing would
        // answer a tap on it. Mark it as one; the app's `openURL` handler
        // routes it into the Baú instead of Safari.
        let plain = String(parsed.characters)
        for link in BauShare.findLinks(in: plain)
        where BauShare.isOwnInstanceOrigin(link.origin, currentOrigin: BauShare.currentWebOrigin) {
            let lower = parsed.characters.index(
                parsed.startIndex, offsetBy: plain.distance(from: plain.startIndex, to: link.range.lowerBound))
            let upper = parsed.characters.index(
                parsed.startIndex, offsetBy: plain.distance(from: plain.startIndex, to: link.range.upperBound))
            if parsed[lower..<upper].runs.allSatisfy({ $0.link == nil }) {
                parsed[lower..<upper].link = URL(string: link.url)
            }
        }
        // Links get the accent so they are visibly tappable on the dark ground.
        for run in parsed.runs where run.link != nil {
            parsed[run.range].foregroundColor = Palette.signal
            parsed[run.range].underlineStyle = .single
        }
        if LookStore.shared.look == .pqp { MentionText.mark(&parsed) }
        return parsed
    }

    /// What the body shows. With no custom emoji in it, exactly the text it was.
    /// With some, the markdown is parsed with a stand-in character per `<:name:id>`
    /// (so bold or a link around an emoji still works) and the text is then cut at
    /// the stand-ins and put back together with the pictures between the pieces,
    /// `:name:` while a picture loads or when it cannot.
    var body: some View {
        let prepared = CustomEmoji.prepare(raw)
        if prepared.tokens.isEmpty {
            Text(attributed)
        } else {
            Self.compose(prepared.text, tokens: prepared.tokens)
                .accessibilityLabel(Text(verbatim: CustomEmoji.spoken(Self.attributed(prepared.text), tokens: prepared.tokens)))
                .task(id: prepared.tokens.map(\.id)) {
                    let ids = prepared.tokens.map(\.id)
                    // A fetch that failed in a way worth another try is asked
                    // again after its pause while the message stays on screen.
                    for _ in 0..<4 {
                        await EmojiImages.shared.load(ids)
                        guard EmojiImages.shared.hasRetryPending(ids) else { break }
                        try? await Task.sleep(for: .seconds(EmojiImages.retryDelay + 1))
                        if Task.isCancelled { break }
                    }
                }
        }
    }

    private static func compose(_ prepared: String, tokens: [CustomEmoji.Token]) -> Text {
        let parsed = attributed(prepared)
        let images = EmojiImages.shared
        var result = Text(verbatim: "")
        var pieceStart = parsed.startIndex
        var next = 0
        var index = parsed.startIndex
        while index < parsed.endIndex {
            let after = parsed.characters.index(after: index)
            if parsed.characters[index] == CustomEmoji.placeholder, next < tokens.count {
                result = result + Text(AttributedString(parsed[pieceStart..<index]))
                let token = tokens[next]
                if let image = images.image(for: token.id) {
                    result = result + Text(Image(uiImage: image))
                } else {
                    result = result + Text(verbatim: ":\(token.name):")
                }
                next += 1
                pieceStart = after
            }
            index = after
        }
        return result + Text(AttributedString(parsed[pieceStart..<parsed.endIndex]))
    }
}

/// Under a message of ours that did not go: why, and what to do about it.
struct UnsentNotice: View {
    let failure: SendFailure
    let onRetry: () -> Void
    let onDiscard: () -> Void

    private var reason: String {
        switch failure {
        case .unanswered: ChatModel.rejectionCopy(for: "")
        case .refused(let copy): copy
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Label {
                Text(reason)
                    .foregroundStyle(Palette.paper)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("message.unsent")
            } icon: {
                Image(systemName: "exclamationmark.triangle.fill")
                    .font(.system(size: 11))
                    .foregroundStyle(Palette.danger)
            }
            .labelStyle(.titleAndIcon)
            // Side by side, or one under the other when the text is too large.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 20) { buttons }
                VStack(alignment: .leading, spacing: 0) { buttons }
            }
            .buttonStyle(.plain)
            .fontWeight(.semibold)
        }
        .font(Typography.caption)
        .padding(.top, 2)
        .transition(.opacity)
    }

    @ViewBuilder
    private var buttons: some View {
        Button(action: onRetry) {
            Text("Try again")
                .foregroundStyle(Palette.signal)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .accessibilityIdentifier("message.unsent.retry")
        Button(action: onDiscard) {
            Text("Discard")
                .foregroundStyle(Palette.paperMuted)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .accessibilityIdentifier("message.unsent.discard")
    }
}

struct ReplyChip: View {
    @Environment(\.appLook) private var look
    let reply: MessageReplyRef

    var body: some View {
        HStack(spacing: 5) {
            Image(systemName: "arrowshape.turn.up.left.fill")
                .font(.system(size: 9))
            Text(reply.deleted
                 ? String(localized: "Deleted message")
                 : "\(reply.authorName ?? String(localized: "Someone")): \(CustomEmoji.asText(reply.excerpt))")
                .lineLimit(1)
        }
        .font(Typography.caption)
        .foregroundStyle(Palette.paperMuted)
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(
            RoundedRectangle(cornerRadius: look == .pqp ? 10 : 6, style: .continuous).fill(Palette.surface)
        )
    }
}

struct AttachmentChip: View {
    let attachment: Attachment
    @Environment(SessionStore.self) private var session
    @State private var playing = false
    @State private var viewingFullscreen = false
    /// Set when the original presigned URL failed and a fresh one was fetched.
    @State private var refreshedUrl: URL?
    @State private var refetched = false

    var body: some View {
        // Images (and GIFs) are shown, not described, and tap open the same
        // fullscreen viewer the web client's lightbox is for — a filename
        // chip for a photo is the one case where the chip is strictly worse
        // than the thing itself.
        if attachment.isImage {
            Button { viewingFullscreen = true } label: { inlineImage }
                .buttonStyle(.plain)
                .fullScreenCover(isPresented: $viewingFullscreen) {
                    MediaFullscreenView(attachment: attachment)
                }
        } else if attachment.isVideo {
            // Tap-to-open rather than autoplay, matching the web client: a
            // chat log that starts making noise on scroll is hostile.
            Button { viewingFullscreen = true } label: { fileChip }
                .buttonStyle(.plain)
                .fullScreenCover(isPresented: $viewingFullscreen) {
                    MediaFullscreenView(attachment: attachment)
                }
        } else if attachment.isPlayable {
            // Audio has no fullscreen visual to show — the existing
            // AVPlayer-backed sheet is exactly right for it.
            Button { playing = true } label: { fileChip }
                .buttonStyle(.plain)
                .fullScreenCover(isPresented: $playing) {
                    MediaPlayerView(attachment: attachment)
                }
        } else {
            fileChip
        }
    }

    @ViewBuilder
    private var inlineImage: some View {
        if attachment.isGif {
            AnimatedImageView(
                url: refreshedUrl ?? URL(string: attachment.url),
                onFailure: { Task { await refreshUrlOnce() } }
            )
            .frame(width: reservedBox?.width, height: reservedBox?.height)
            .frame(maxWidth: 260, maxHeight: 260)
            .clipShape(RoundedRectangle(cornerRadius: Metrics.cornerRadiusSmall, style: .continuous))
        } else if let url = refreshedUrl ?? URL(string: attachment.url) {
            CachedImage(key: attachment.id, url: url, maxEdge: 260) { phase in
                switch phase {
                case .success(let image):
                    image.resizable().scaledToFit()
                        .frame(width: reservedBox?.width, height: reservedBox?.height)
                case .failure:
                    // Presigned URLs expire; ask for a new one exactly once —
                    // the server route exists for precisely this — then admit
                    // defeat as a chip rather than a permanently broken frame.
                    if refetched {
                        fileChip
                    } else {
                        placeholder.task { await refreshUrlOnce() }
                    }
                default:
                    placeholder
                }
            }
            .frame(maxWidth: 260, maxHeight: 260)
            .clipShape(RoundedRectangle(cornerRadius: Metrics.cornerRadiusSmall, style: .continuous))
        }
    }

    private func refreshUrlOnce() async {
        guard !refetched else { return }
        refetched = true
        if let fresh = try? await session.api.attachmentUrl(id: attachment.id) {
            refreshedUrl = URL(string: fresh)
        }
    }

    /// The picture's final size, from the dimensions the upload declared, so
    /// the row does not change height when the bytes arrive. See `MediaBox`.
    private var reservedBox: CGSize? {
        MediaBox.fitted(width: attachment.width, height: attachment.height, maxWidth: 260, maxHeight: 260)
    }

    private var placeholder: some View {
        RoundedRectangle(cornerRadius: Metrics.cornerRadiusSmall, style: .continuous)
            .fill(Palette.surface)
            // The real box when it is known; the old guess when it is not.
            .frame(width: reservedBox?.width, height: reservedBox?.height ?? 140)
            .overlay(ProgressView().tint(Palette.paperMuted))
    }

    private var fileChip: some View {
        HStack(spacing: 8) {
            Image(systemName: chipIcon)
                .foregroundStyle(Palette.signal)
            VStack(alignment: .leading, spacing: 1) {
                Text(attachment.filename)
                    .font(Typography.callout)
                    .foregroundStyle(Palette.paper)
                    .lineLimit(1)
                Text(ByteCountFormatter.string(fromByteCount: Int64(attachment.byteSize), countStyle: .file))
                    .font(Typography.text(10))
                    .foregroundStyle(Palette.paperMuted)
            }
            if attachment.isPlayable {
                Image(systemName: "play.circle.fill")
                    .font(.system(size: 20))
                    .foregroundStyle(Palette.signal)
            }
        }
        .padding(10)
        .pqpSurface(cornerRadius: Metrics.cornerRadiusSmall)
    }

    private var chipIcon: String {
        if attachment.isImage { return "photo" }
        if attachment.isVideo { return "film" }
        if attachment.isAudio { return "waveform" }
        return "doc"
    }
}

struct ReactionRow: View {
    let reactions: [MessageReaction]
    var onTap: (String) -> Void = { _ in }

    var body: some View {
        HStack(spacing: 6) {
            ForEach(reactions, id: \.emoji) { reaction in
                Button { onTap(reaction.emoji) } label: {
                HStack(spacing: 4) {
                    Text(reaction.emoji).font(Typography.text(13))
                    Text(verbatim: "\(reaction.count)")
                        .font(Typography.text(11, .semibold))
                        .foregroundStyle(reaction.me ? Palette.signal : Palette.reactionCount)
                }
                .padding(.horizontal, 7)
                .padding(.vertical, 3)
                .background(
                    Capsule()
                        .fill(reaction.me ? Palette.reactionMine : Palette.surface)
                        .overlay(
                            Capsule().strokeBorder(
                                reaction.me ? Palette.signal : .clear,
                                lineWidth: 1
                            )
                        )
                )
                }
                .buttonStyle(.plain)
                .accessibilityLabel(reactionWhoLabel(reaction))
            }
        }
        .padding(.top, 2)
        .animation(Motion.press, value: reactions)
    }
}

private func reactionWhoLabel(_ reaction: MessageReaction) -> String {
    let names = reaction.users.map(\.displayName).filter { !$0.isEmpty }
    if names.isEmpty {
        return "\(reaction.emoji), \(reaction.count)"
    }
    return "\(reaction.emoji), \(names.joined(separator: ", "))"
}

/// Structured slash randomizer. The English `body` stays on the wire for
/// search; this is what a person actually reads.
struct ChanceCard: View {
    let chance: ChancePayload

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Text(commandLabel)
                    .font(Typography.label)
                    .foregroundStyle(Palette.paperMuted)
                if let notation = chance.notation, chance.type == "roll" {
                    Text(notation)
                        .font(Typography.mono)
                        .foregroundStyle(Palette.paperMuted)
                }
                if let comment = chance.comment, !comment.isEmpty {
                    Text(comment)
                        .font(Typography.callout)
                        .foregroundStyle(Palette.paper)
                }
            }
            content
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .frame(maxWidth: 360, alignment: .leading)
        .pqpSurface(cornerRadius: Metrics.cornerRadiusLarge)
    }

    @ViewBuilder
    private var content: some View {
        switch chance.type {
        case "roll":
            HStack(alignment: .center, spacing: 10) {
                HStack(spacing: 6) {
                    ForEach(Array(dieFaces.enumerated()), id: \.offset) { _, face in
                        dieView(value: face.value, sides: face.sides)
                    }
                }
                Text(verbatim: "\(chance.total ?? 0)")
                    .font(Typography.display(28))
                    .foregroundStyle(totalColor)
                    .monospacedDigit()
            }
        case "flip":
            Text(chance.result == "heads"
                 ? String(localized: "Heads")
                 : String(localized: "Tails"))
                .font(Typography.display(24))
                .foregroundStyle(Palette.paper)
        case "choose":
            Text(chance.picked ?? "")
                .font(Typography.display(22))
                .foregroundStyle(Palette.paper)
        case "draw":
            VStack(alignment: .leading, spacing: 6) {
                let cards = chance.cards ?? []
                if cards.count <= 5 {
                    HStack(spacing: -10) {
                        ForEach(Array(cards.enumerated()), id: \.offset) { _, code in
                            playingCard(code)
                        }
                    }
                } else {
                    LazyVGrid(
                        columns: [GridItem(.adaptive(minimum: 36), spacing: 6)],
                        alignment: .leading,
                        spacing: 6
                    ) {
                        ForEach(Array(cards.enumerated()), id: \.offset) { _, code in
                            playingCard(code)
                        }
                    }
                }
                if let left = chance.remaining {
                    Text(chance.reshuffled == true
                         ? String(localized: "New deck · \(left) left")
                         : String(localized: "\(left) left"))
                        .font(Typography.caption)
                        .foregroundStyle(Palette.paperMuted)
                }
            }
        case "shuffle":
            Text(String(localized: "Shuffled · \(chance.remaining ?? 52) left"))
                .font(Typography.display(20))
                .foregroundStyle(Palette.paper)
        default:
            EmptyView()
        }
    }

    private var commandLabel: String {
        switch chance.type {
        case "roll": return "/roll"
        case "flip": return "/flip"
        case "choose": return "/choose"
        case "draw": return "/draw"
        case "shuffle": return "/shuffle"
        default: return "/\(chance.type)"
        }
    }

    private var dieFaces: [(value: Int, sides: Int)] {
        if let groups = chance.groups, !groups.isEmpty {
            return groups.flatMap { group in group.faces.map { (value: $0, sides: group.sides) } }
        }
        let sides = dieSides(chance.notation ?? "1d20")
        return (chance.faces ?? []).map { (value: $0, sides: sides) }
    }

    private var totalColor: Color {
        let faces = chance.faces ?? []
        let total = chance.total ?? 0
        if (chance.notation ?? "").contains("d20"), faces.count == 1, (chance.modifier ?? 0) == 0 {
            if total == 20 { return Palette.signal }
            if total == 1 { return Palette.danger }
        }
        return Palette.paper
    }

    private func dieView(value: Int, sides: Int) -> some View {
        let crit20 = sides == 20 && value == 20
        let crit1 = sides == 20 && value == 1
        // Explicit: a body with `let`s ahead of the view is not a single
        // expression, and Swift 6 refuses to infer the opaque type without it.
        return Text(verbatim: "\(value)")
            .font(Typography.title(16))
            .monospacedDigit()
            .foregroundStyle(crit20 ? Palette.dieHigh : crit1 ? Palette.dieLow : Palette.dieInk)
            .frame(width: 36, height: 36)
            .background(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(Palette.dieFace)
            )
    }

    private func playingCard(_ code: String) -> some View {
        let suit = code.suffix(1)
        let rank = String(code.dropLast())
        let red = suit == "H" || suit == "D"
        let pip = ["S": "♠", "H": "♥", "D": "♦", "C": "♣"][String(suit)] ?? String(suit)
        return VStack(spacing: 2) {
            Text(rank)
                .font(Typography.caption)
            Text(pip)
                .font(Typography.text(16))
        }
        .foregroundStyle(red ? Palette.dieLow : Palette.dieInk)
        .frame(width: 36, height: 52)
        .background(
            RoundedRectangle(cornerRadius: 6, style: .continuous)
                .fill(Palette.dieFace)
        )
    }

    private func dieSides(_ notation: String) -> Int {
        if let match = notation.range(of: #"d(\d+)"#, options: .regularExpression) {
            return Int(notation[match].dropFirst()) ?? 20
        }
        return 20
    }
}
