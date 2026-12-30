import SwiftUI
import UserNotifications

/// The signed-in shell.
///
/// One stack, one hub. There is no tab bar: the two things a chat app is made
/// of — the servers you are in and the people you talk to — are both on the hub
/// at once, so switching between them is a glance rather than a mode. Everything
/// else (you, friends) is a push off the hub, which is what keeps it out of the
/// way once you are reading a channel: a phone screen inside a conversation
/// should be the conversation.
///
/// Launch does not necessarily land here. `LastVisited` remembers the last
/// channel or DM and this stack opens onto it, validated against what the
/// server still says exists — see `restoreLastVisited`.
struct HomeView: View {
    @Environment(SessionStore.self) private var session
    @State private var model = HomeModel()

    /// The restored destination, seeded once at launch. `navigationDestination`
    /// rather than a bound path so every plain `NavigationLink` in the tree
    /// keeps working unchanged — a typed path would have made this the only
    /// legal way to push anything, anywhere.
    ///
    /// A conversation is pushed through the hub's own binding rather than a
    /// second one here: two `navigationDestination(item:)` for the same type in
    /// one stack is one destination too many, and which of them wins is not
    /// something to find out in production.
    @State private var restoredChannel: RestoredChannel?
    @State private var openedConversation: DmSummary?
    @State private var hasAttemptedRestore = false
    /// The public page a card or an alert sends the person to, in the in-app browser.
    @State private var webPage: JamWebPage?
    /// Per song a card names: it opens on the web for this account.
    @State private var cardOpensOnWeb: [String: Bool] = [:]

    /// Server and channel as ONE value.
    ///
    /// They were two `@State`s once, and the channel silently arrived as nil:
    /// the destination closure SwiftUI runs on a push is the one it captured
    /// before the update, so only the state driving the push is reliably fresh.
    /// A single item cannot be half-applied.
    ///
    /// `channel` is optional because a redeemed invite knows the server and
    /// nothing else — landing on the channel list is right there, and it is the
    /// same push either way.
    struct RestoredChannel: Hashable {
        let server: Server
        let channel: Channel?
        /// Open the server's Baú on arrival (a new-post push was tapped).
        var opensBau: Bool = false
        /// Set when the link was a Baú post: the channel list opens the
        /// server's Baú on top of itself, scrolled to the post.
        var bau: BauFocus? = nil
        /// Set when the link was a forum or one of its posts: the channel
        /// list pushes the forum, and the forum the post.
        var forum: ForumFocus? = nil
        /// Set when the link was a message (a forwarded card): the channel
        /// opens scrolled to it.
        var jumpToMessageId: String? = nil
        /// Set when the link was a jam song: `channel` is the jam channel and
        /// its wall opens with this song on top, once.
        var jamSongId: String? = nil
    }

    /// See `earlyChannels`.
    private struct EarlyChannels {
        let serverId: String
        let read: Task<[Channel]?, Never>
    }

    /// Conversas on a phone: which tab is up. Seeded by the landing rule once
    /// the shell knows whether it was opened for a person.
    @State private var tab: PhoneTab = PhoneTab.stored() ?? .servidores
    @State private var hasPickedLandingTab = false
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    /// "Mandar um oi": opens (or reuses) the conversation with the new friend.
    /// A refusal (their DM privacy) is the server's sentence in the usual alert.
    private func sayHi(to friend: Friend) async {
        model.acceptedFriend = nil
        do {
            let conversation = try await session.api.openConversation(userIds: [friend.id])
            tab = .conversas
            openedConversation = conversation
        } catch {
            if let shown = error.userFacingMessage { model.error = shown }
        }
    }

    var body: some View {
        Group {
            if model.dmsConfig.phoneTabs {
                tabs
            } else {
                NavigationStack {
                    HubView(model: model, openedConversation: $openedConversation)
                        .safeAreaInset(edge: .top, spacing: 0) { noticeCard }
                        .navigationDestination(item: $restoredChannel) { restored in
                            channelList(restored)
                        }
                }
            }
        }
        .tint(Palette.signal)
        // Somebody accepted a request of ours: offer to say hi. Over the root, so
        // it shows on the hub and on every tab; a screen pushed on top covers it
        // and it is there when the person comes back.
        .overlay(alignment: .top) {
            VStack(spacing: 8) {
                if let friend = model.acceptedFriend {
                    FriendAcceptedCard(
                        friend: friend,
                        onSayHi: { Task { await sayHi(to: friend) } },
                        onDismiss: { model.acceptedFriend = nil }
                    )
                    .transition(reduceMotion ? .opacity : .move(edge: .top).combined(with: .opacity))
                }
            }
            .padding(.horizontal, 12)
            .padding(.top, 8)
        }
        .animation(reduceMotion ? nil : Motion.standard, value: model.acceptedFriend?.id)

        .task {
            pickLandingTab()
            // The remembered channel's list, asked beside the hub's own lists:
            // the last place opens as soon as they have answered, not after the
            // badges, preferences and other extras that follow them.
            let early = earlyChannels()
            let place = session.openedFromSaved ? await openSavedPlace() : nil
            var landing: Task<Void, Never>?
            await model.load(session: session) {
                landing = Task {
                    if let place { await confirm(place, channels: early) }
                    await land(channels: early)
                }
            }
            // The lists failed (offline, a server error): the same landing,
            // against whatever the hub could draw from the last visit.
            if landing == nil { await land(channels: early) }
        }
        // A flag flipped while the app was in the background reaches it the
        // next time it comes forward, with no relaunch.
        .onChange(of: scenePhase) { _, phase in
            guard phase == .active else { return }
            Task {
                await model.refreshDmsConfig()
                // Presence is pull-only (the server pushes no friend status),
                // so what the rows and Nova conversa show was true when the
                // app last looked. Look again when it comes forward.
                await model.refreshFriendBadge()
                // A phone that was asleep for an hour has missed the activity
                // frames of every server it was not looking at.
                await model.hydrateServerUnread()
            }
        }
        // And while Conversas is what is on screen, look every so often, the
        // way a friend coming online ought to show on the list within a
        // moment rather than at the next launch.
        .task(id: "\(tab.rawValue)-\(model.dmsConfig.home)-\(model.dmsConfig.phoneTabs)") {
            guard model.dmsConfig.home, tab == .conversas || !model.dmsConfig.phoneTabs else { return }
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(ConversasPresence.pollSeconds))
                guard !Task.isCancelled, scenePhase == .active else { continue }
                await model.refreshFriendBadge()
            }
        }
        .onChange(of: tab) { _, next in next.store() }
        .onChange(of: session.storyReplyRevision) { _, _ in
            Task { await model.refresh() }
        }
        // The app icon says how many conversations are waiting (Conversas I4),
        // the same number as the tab. Set from here, on every change the app
        // sees; the server's push does not carry a badge yet, so a phone that
        // stayed closed shows the count from the last time it was open.
        .onChange(of: model.waitingConversations, initial: true) { _, _ in syncAppBadge() }
        .onChange(of: model.dmsConfig) { _, _ in syncAppBadge() }
        // A link or a notification tap that arrives while the shell is up,
        // resolved against what the server still says exists — the same
        // validation `restoreLastVisited` does, and for the same reason: a stale
        // pointer must land on the hub, not on a screen that can only show an
        // error.
        .onChange(of: session.navigationRequest) { _, request in
            guard let request else { return }
            Task { await follow(request) }
        }
        // A refused invite is the one link failure worth interrupting for: the
        // person tapped something expecting to end up somewhere, and silence
        // would read as the app being broken. The server's sentence, verbatim.
        .alert(
            session.linkTitle ?? String(localized: "Can't open that link"),
            isPresented: Binding(
                get: {
                    LinkAlertRules.isPresented(
                        linkError: session.linkError, firstRunIsUp: session.firstRun != nil
                    )
                },
                set: { if !$0 { session.clearLinkError() } }
            )
        ) {
            if let page = session.linkWebURL {
                Button("Open on the site") {
                    webPage = JamWebPage(url: page)
                    session.clearLinkError()
                }
            }
            Button("OK", role: .cancel) { session.clearLinkError() }
        } message: {
            Text(session.linkError ?? "")
        }
        .sheet(item: $webPage) { page in
            SafariView(url: page.url).ignoresSafeArea()
        }
    }

    /// A part somebody sent to a song of ours, or the starter's answer to one of
    /// ours (`JamTakeNoticeCard`): the durable item, one at a time, IN THE FLOW at
    /// the top of the hub, below the navigation bar, so it covers no control at any
    /// type size. Its button opens the song, or, for a song this account has no
    /// channel for, the song's public page.
    @ViewBuilder
    private var noticeCard: some View {
        let queue = JamNoticeQueue.of(session.jamPublic.cards)
        if let notice = queue.card, !session.jamPublic.cardsAreHeld {
            let web = cardOpensOnWeb[notice.songId] == true
            JamTakeNoticeCard(
                queue: queue,
                opensOnSite: web,
                onOpen: { notice in
                    if web, let url = JamPublicBase.songURL(songId: notice.songId, tagged: false) {
                        // The site IS where this song opens, so the card has done its job.
                        session.jamPublic.ack(notice.id)
                        webPage = JamWebPage(url: url)
                    } else {
                        // Not spent here: the song spends it when it opens, so a link that
                        // fails to land leaves the card to tap again.
                        session.requestNavigation(.publicJam(songId: notice.songId))
                    }
                },
                onDismiss: { notice in session.jamPublic.ack(notice.id) }
            )
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(Palette.ink)
            .appFrame(.sidebar)
            .transition(reduceMotion ? .opacity : .move(edge: .top).combined(with: .opacity))
            .task(id: notice.songId) { await probeCardPlace(songId: notice.songId) }
        }
    }

    /// Whether the song a card names opens on the web for this account (no channel
    /// of its own to land in), so its button says so BEFORE it is tapped.
    private func probeCardPlace(songId: String) async {
        guard cardOpensOnWeb[songId] == nil else { return }
        switch await locatePublicJam(songId: songId) {
        case .place, .unavailable: cardOpensOnWeb[songId] = false
        case .publicOnWeb: cardOpensOnWeb[songId] = true
        case .failed: break
        }
    }

    /// Conversas / Servidores / Tu. Each tab is its own stack, so switching
    /// never loses where you were in the other two, and a call or a voice
    /// room lives above all three (the overlays are on the app root).
    private var tabs: some View {
        TabView(selection: $tab) {
            NavigationStack {
                ConversasView(model: model, openedConversation: $openedConversation)
                    .safeAreaInset(edge: .top, spacing: 0) { noticeCard }
            }
            .tabItem {
                Label("Chats", systemImage: "bubble.left.and.bubble.right.fill")
            }
            .badge(model.waitingConversations)
            .tag(PhoneTab.conversas)

            NavigationStack {
                HubView(model: model, openedConversation: $openedConversation, layout: .servers)
                    .safeAreaInset(edge: .top, spacing: 0) { noticeCard }
                    .navigationDestination(item: $restoredChannel) { restored in
                        channelList(restored)
                    }
            }
            .tabItem {
                Label("Servers", systemImage: "square.grid.2x2.fill")
            }
            .tag(PhoneTab.servidores)

            NavigationStack {
                ProfileView()
            }
            .tabItem {
                Label("You", systemImage: "person.crop.circle.fill")
            }
            .tag(PhoneTab.tu)
        }
    }

    private func channelList(_ restored: RestoredChannel) -> some View {
        ChannelListView(
            server: restored.server,
            initialChannel: restored.channel,
            opensBau: restored.opensBau,
            initialBau: restored.bau,
            initialForum: restored.forum,
            initialMessageId: restored.jumpToMessageId,
            initialJamSongId: restored.jamSongId
        )
    }

    /// Conversas off leaves the icon clean, which is what it has always been.
    private func syncAppBadge() {
        let count = model.dmsConfig.home && model.hasLoadedOnce ? model.waitingConversations : 0
        UNUserNotificationCenter.current().setBadgeCount(count) { _ in }
    }

    /// The landing rule, applied once: the last tab used, Servidores when
    /// nothing is stored, Conversas when the app was opened for a person.
    private func pickLandingTab() {
        guard !hasPickedLandingTab else { return }
        hasPickedLandingTab = true
        var forPerson = false
        if case .conversation = session.navigationRequest { forPerson = true }
        tab = PhoneTab.landing(stored: PhoneTab.stored(), arrivedForPerson: forPerson)
    }

    /// The channel list of the place `restoreLastVisited` is about to check,
    /// asked early. Nil when there is no such place, or a link outranks it.
    private func earlyChannels() -> EarlyChannels? {
        guard session.navigationRequest == nil,
              let serverId = LastVisited.load()?.serverId,
              !model.dmsConfig.phoneTabs || tab == .servidores
        else { return nil }
        let api = session.api
        return EarlyChannels(
            serverId: serverId, read: Task { try? await api.channels(serverId: serverId) }
        )
    }

    /// Where a launch ends up: the link it was opened with, or the last place.
    /// Runs once the hub's lists are in, because both are checked against them.
    private func land(channels: EarlyChannels?) async {
        // Which tabs exist decides whether the last place may be reopened.
        await model.dmsConfigRead?.value
        // BOTH BRANCHES ARE NEEDED, and this one is easy to leave out.
        // A pending invite is consumed inside `becomeReady`, which runs
        // *before* this view exists — so the request can already be sitting
        // there, and `onChange` below never fires for a value it did not see
        // change. Whichever of the two lands first, one of them handles it.
        //
        // An explicit link outranks the remembered place: somebody who
        // tapped an invite meant to go there, not back to yesterday's
        // channel.
        if let request = session.navigationRequest {
            // Marked so a later restore cannot push yesterday's channel on
            // top of where the link just took us.
            hasAttemptedRestore = true
            await follow(request)
        } else {
            await restoreLastVisited(channels: channels)
        }
    }

    /// Navigates to a link's destination.
    ///
    /// Invites never arrive here — `SessionStore.requestNavigation` redeems one
    /// first and then asks for the place it turned into, so by this point
    /// every case is a place that either exists or does not.
    private func follow(_ request: DeepLinkTarget) async {
        // A request that was superseded while this one waited is not
        // "handled" by this call: the newer one is on its own task.
        var superseded = false
        defer { if !superseded { session.navigationHandled() } }

        // A place asked for while a place this stack opened is still up (a
        // forwarded card tapped inside a channel a link brought us to). A
        // `navigationDestination(item:)` only pushes on nil to a value, so
        // swapping one value for another changes nothing on screen: go back to
        // the hub first, then push. Nothing here is a place for an invite or a
        // conversation.
        switch request {
        case .invite, .conversation: break
        // A jam link goes back to the hub only once it is KNOWN to land
        // (`commitJamPlace`): one that fails leaves the person where they were,
        // inside the song they were in, not on the hub.
        case .jamSong, .publicJam, .jamLinkUnsupported: break
        default:
            if restoredChannel != nil {
                restoredChannel = nil
                try? await Task.sleep(for: .milliseconds(500))
                guard !Task.isCancelled, session.navigationRequest == request else {
                    superseded = true
                    return
                }
            }
        }

        switch request {
        case .invite:
            // Unreachable by construction; ignored rather than guessed at.
            return

        case .conversation(let channelId):
            // A DM from a notification may be one this list has never seen —
            // somebody messaging for the first time — so refresh before giving
            // up on it.
            if model.conversations.first(where: { $0.channelId == channelId }) == nil {
                await model.refresh()
            }
            guard let conversation = model.conversations
                .first(where: { $0.channelId == channelId })
            else { return }
            tab = .conversas
            openedConversation = conversation

        case .channel(let serverId, let channelId):
            await openChannel(serverId: serverId, channelId: channelId, messageId: nil)

        case .message(let serverId, let channelId, let messageId):
            // A forwarded message's card: the channel, scrolled to the message.
            await openChannel(serverId: serverId, channelId: channelId, messageId: messageId)

        case .jamSong(let serverId, let channelId, let songId):
            if await openJamSong(request, serverId: serverId, channelId: channelId, songId: songId) {
                superseded = true
                return
            }

        case .publicJam(let songId):
            if await openPublicJam(request, songId: songId) {
                superseded = true
                return
            }

        case .jamLinkUnsupported:
            if await reportLinkFailure(JamSongLinkMessage.linkUnsupported, for: request) {
                superseded = true
                return
            }

        case .forumPost(let serverId, let forumId, let postId):
            guard let server = await resolveServer(serverId) else { return }
            tab = .servidores
            restoredChannel = RestoredChannel(
                server: server, channel: nil, forum: ForumFocus(forumId: forumId, postId: postId)
            )

        case .invitedCall(let serverId, let channelId):
            // The call's screen, not the call. Whatever stops it (the list did
            // not load, the channel is not in it) is the ordinary landing.
            guard let server = await resolveServer(serverId) else { return }
            let call = InviteCall.channel(
                in: try? await session.api.channels(serverId: serverId), id: channelId
            )
            guard session.navigationRequest == request else {
                superseded = true
                return
            }
            tab = .servidores
            session.invitedCallId = call?.id
            restoredChannel = RestoredChannel(server: server, channel: call)

        case .server(let serverId):
            guard let server = await resolveServer(serverId) else { return }
            tab = .servidores
            restoredChannel = RestoredChannel(server: server, channel: nil)

        case .bau(let serverId):
            // The channel list first, with the Baú pushed on top of it, so back
            // lands on the server and not on an empty stack. If the server's
            // Baú is off by now the list simply stays.
            guard let server = await resolveServer(serverId) else { return }
            tab = .servidores
            restoredChannel = RestoredChannel(server: server, channel: nil, opensBau: true)
        case .bauPost(let serverId, let postId):
            // A Baú post card in chat, or a Baú post link. The Baú is a screen
            // on top of the server's channel list, so the list is the landing
            // and it pushes the Baú itself once it knows the instance flag.
            guard let server = await resolveServer(serverId) else { return }
            tab = .servidores
            restoredChannel = RestoredChannel(server: server, channel: nil, bau: BauFocus(postId: postId))
        }
    }

    /// A channel by id, optionally on one message. Not in the list: a forum
    /// post (a push for a reply in one names the post's own channel). The post
    /// knows its forum; anything else, or a post this account cannot see,
    /// lands on the server.
    private func openChannel(serverId: String, channelId: String, messageId: String?) async {
        guard let server = await resolveServer(serverId),
              let channels = try? await session.api.channels(serverId: serverId)
        else { return }
        tab = .servidores
        if let channel = channels.first(where: { $0.id == channelId }) {
            switch ChannelLinkLanding.landing(for: channel) {
            case .chat:
                restoredChannel = RestoredChannel(
                    server: server, channel: channel, jumpToMessageId: messageId
                )
            case .forum:
                restoredChannel = RestoredChannel(
                    server: server, channel: nil, forum: ForumFocus(forumId: channel.id)
                )
            case .jamWall:
                // The wall itself, no song on top (the web opens the Jam the
                // same way). `ChannelListView` pushes it.
                restoredChannel = RestoredChannel(server: server, channel: channel)
            case .serverOnly:
                restoredChannel = RestoredChannel(server: server, channel: nil)
            }
            return
        }
        if let detail = await forumPostOnce(channelId),
           channels.contains(where: { $0.id == detail.post.forumId && $0.isForum }) {
            restoredChannel = RestoredChannel(
                server: server, channel: nil,
                forum: ForumFocus(forumId: detail.post.forumId, postId: channelId)
            )
        } else {
            restoredChannel = RestoredChannel(server: server, channel: nil)
        }
    }

    /// A jam song's link: the server's channel list, the jam's wall on top of
    /// it, the song on top of that (the wall opens it, see `JamWallView`).
    /// Android lands the same way (`DeepLinkTarget.JamSong`). The two ways it
    /// cannot land both end in a sentence rather than in silence: a server this
    /// account is not in, a jam channel it cannot see or that is gone. A song
    /// that is gone inside a jam the person can see is the wall's to say, and
    /// the wall stays under it.
    ///
    /// Two awaits sit before anything is committed, so a newer request that
    /// arrived meanwhile has its own `follow` running: this one stops without
    /// touching the screen and answers true ("superseded"), so it does not
    /// mark the newer request handled either.
    private func openJamSong(
        _ request: DeepLinkTarget, serverId: String, channelId: String, songId: String
    ) async -> Bool {
        guard let server = await resolveServer(serverId) else {
            return await reportLinkFailure(JamSongLinkMessage.unavailable, for: request)
        }
        let channels: [Channel]
        do {
            channels = try await session.api.channels(serverId: serverId)
        } catch {
            return await reportLinkFailure(JamSongLinkMessage.forFailure(error), for: request)
        }
        guard session.navigationRequest == request else { return true }
        guard let jam = channels.first(where: { $0.id == channelId && $0.isJam }) else {
            // The channel is not there for this account: land on the server so
            // the tap still goes somewhere (unless something is open already, which
            // stays), and say why the song did not open.
            if restoredChannel == nil {
                tab = .servidores
                restoredChannel = RestoredChannel(server: server, channel: nil)
            }
            return await reportLinkFailure(JamSongLinkMessage.unavailable, for: request)
        }
        return await commitJamPlace(request, server: server, jam: jam, songId: songId)
    }

    /// The place a jam link names, now known to exist: back to the hub if
    /// something is open (a `navigationDestination(item:)` pushes only on nil to a
    /// value), then the server's list with the wall on top and the song on it.
    /// Answers "superseded" like `openJamSong`.
    private func commitJamPlace(
        _ request: DeepLinkTarget, server: Server, jam: Channel, songId: String
    ) async -> Bool {
        tab = .servidores
        if restoredChannel != nil {
            restoredChannel = nil
            try? await Task.sleep(for: .milliseconds(500))
            guard !Task.isCancelled, session.navigationRequest == request else { return true }
        }
        restoredChannel = RestoredChannel(server: server, channel: jam, jamSongId: songId)
        return false
    }

    /// Where a song named only by its id lives for this account.
    private enum PublicJamPlace {
        case place(Server, Channel)
        /// A public jam the phone has no channel for (a standalone one, or another
        /// server's): it opens on the web.
        case publicOnWeb
        case unavailable
        case failed
    }

    private func locatePublicJam(songId: String) async -> PublicJamPlace {
        let detail: JamSongDetail
        do {
            detail = try await session.api.jamSong(id: songId)
        } catch {
            if JamSongLinkMessage.isUnavailable(error) || JamSongLinkMessage.isUnreadable(error) {
                return await session.api.isPublicJam(id: songId) ? .publicOnWeb : .unavailable
            }
            return .failed
        }
        let song = detail.song
        guard let server = await resolveServer(song.serverId) else {
            return await session.api.isPublicJam(id: songId) ? .publicOnWeb : .unavailable
        }
        guard let channels = try? await session.api.channels(serverId: server.id) else { return .failed }
        guard let jam = channels.first(where: { $0.id == song.channelId && $0.isJam }) else {
            return await session.api.isPublicJam(id: songId) ? .publicOnWeb : .unavailable
        }
        return .place(server, jam)
    }

    /// `/app/jam/<songId>`, the take notice push and the web's address of a
    /// public jam. It names no server and no channel, so the API says where the
    /// song lives and it lands as the link of a channel song does. What the phone
    /// cannot open ends in an alert, and the sentence says WHICH it is: a public
    /// jam opens on the site ("Abrir no site" is in the alert), anything else is
    /// "not available". A failure never moves the person: they stay where they
    /// were, inside the song they were in. Everything goes through
    /// `reportLinkFailure` (`NavigationSettle`, `LinkAlertRules`).
    private func openPublicJam(_ request: DeepLinkTarget, songId: String) async -> Bool {
        let found = await locatePublicJam(songId: songId)
        guard session.navigationRequest == request else { return true }
        switch found {
        case .place(let server, let jam):
            return await commitJamPlace(request, server: server, jam: jam, songId: songId)
        case .publicOnWeb:
            return await reportLinkFailure(
                JamSongLinkMessage.publicOnWeb, for: request,
                title: JamSongLinkMessage.publicOnWebTitle,
                webURL: JamPublicBase.songURL(songId: songId, tagged: false)
            )
        case .unavailable:
            return await reportLinkFailure(JamSongLinkMessage.unavailable, for: request)
        case .failed:
            return await reportLinkFailure(JamSongLinkMessage.failed, for: request)
        }
    }

    /// Says why a link did not land, once the stack has stopped moving (see
    /// `NavigationSettle`: an alert raised mid-push drops the push). Answers
    /// "superseded" the same way `openJamSong` does, so a stale link neither
    /// speaks over a newer one nor marks it handled.
    private func reportLinkFailure(
        _ message: String, for request: DeepLinkTarget, title: String? = nil, webURL: URL? = nil
    ) async -> Bool {
        await NavigationSettle.untilIdle()
        guard !Task.isCancelled, session.navigationRequest == request else { return true }
        session.linkTitle = title
        session.linkWebURL = webURL
        session.linkError = message
        return false
    }

    /// A post a push named, asked twice before giving up: a tap on a
    /// notification often wakes the app with the network still waking too.
    /// A 404 is final.
    private func forumPostOnce(_ id: String) async -> ForumPostDetail? {
        for delay in [0.0, 1.5] {
            if delay > 0 { try? await Task.sleep(for: .seconds(delay)) }
            do {
                return try await session.api.forumPost(id: id)
            } catch APIError.notFound {
                return nil
            } catch {
                continue
            }
        }
        return nil
    }

    /// A server by id, refreshing the list once if it is not already known —
    /// which is exactly the case after joining by invite, where the membership
    /// is seconds old.
    private func resolveServer(_ serverId: String) async -> Server? {
        if let known = model.servers.first(where: { $0.id == serverId }) {
            return known
        }
        await model.refresh()
        return model.servers.first(where: { $0.id == serverId })
    }

    /// Reopens where the user left off, or does nothing.
    ///
    /// Every restore is validated against the lists that were just fetched: a
    /// server you were removed from, a channel someone deleted, a DM that is no
    /// longer yours. A stale pointer is dropped rather than pushed, because the
    /// failure mode of guessing is landing on a screen that can only show an
    /// error — worse than the hub, which is the fallback.
    private func restoreLastVisited(channels early: EarlyChannels?) async {
        guard !hasAttemptedRestore else { return }
        hasAttemptedRestore = true
        guard let target = LastVisited.load() else { return }

        // With the tabs on, a remembered place is reopened only inside the tab
        // the app landed on: the last tab used outranks the last screen, and
        // a conversation pushed onto a tab nobody is looking at would be a
        // surprise waiting behind a tap.
        if model.dmsConfig.phoneTabs {
            switch (target.kind, tab) {
            case (.conversation, .conversas), (.channel, .servidores): break
            default: return
            }
        }
        switch target.kind {
        case .conversation:
            guard let conversation = model.conversations
                .first(where: { $0.channelId == target.channelId })
            else {
                LastVisited.clear()
                return
            }
            push { openedConversation = conversation }

        case .channel:
            guard let serverId = target.serverId,
                  let server = model.servers.first(where: { $0.id == serverId }),
                  let channels = await channelsForRestore(serverId: serverId, early: early),
                  let channel = channels.first(where: { $0.id == target.channelId && $0.isText })
            else {
                LastVisited.clear()
                return
            }
            push {
                restoredChannel = RestoredChannel(server: server, channel: channel)
            }
        }
    }

    /// The last place, opened from the phone's own copy of the lists while the
    /// server is asked. Nil when there is no such place or a link outranks it.
    private func openSavedPlace() async -> LastVisited.Target? {
        guard session.navigationRequest == nil, !hasAttemptedRestore,
              let target = LastVisited.load()
        else { return nil }
        if model.dmsConfig.phoneTabs {
            switch (target.kind, tab) {
            case (.conversation, .conversas), (.channel, .servidores): break
            default: return nil
            }
        }
        switch target.kind {
        case .conversation:
            guard let conversation = await session.api.cachedConversations()?
                .first(where: { $0.channelId == target.channelId })
            else { return nil }
            hasAttemptedRestore = true
            push { openedConversation = conversation }
        case .channel:
            guard let serverId = target.serverId,
                  let server = await session.api.cachedServers()?.first(where: { $0.id == serverId }),
                  let channel = await session.api.cachedChannels(serverId: serverId)?
                    .first(where: { $0.id == target.channelId && $0.isText })
            else { return nil }
            hasAttemptedRestore = true
            push { restoredChannel = RestoredChannel(server: server, channel: channel) }
        }
        return target
    }

    /// The server's lists are in: a saved place they no longer hold is closed.
    /// A channel list that could not be read says nothing either way.
    private func confirm(_ place: LastVisited.Target, channels early: EarlyChannels?) async {
        switch place.kind {
        case .conversation:
            guard !model.conversations.contains(where: { $0.channelId == place.channelId }) else { return }
            if openedConversation?.channelId == place.channelId { openedConversation = nil }
        case .channel:
            if model.servers.contains(where: { $0.id == place.serverId }) {
                guard let serverId = place.serverId,
                      let channels = await channelsForRestore(serverId: serverId, early: early),
                      !channels.contains(where: { $0.id == place.channelId && $0.isText })
                else { return }
            }
            if restoredChannel?.channel?.id == place.channelId { restoredChannel = nil }
        }
        // Not a place the person has opened meanwhile.
        if LastVisited.load() == place { LastVisited.clear() }
    }

    /// The early answer when there is one; a read that failed is asked again.
    private func channelsForRestore(serverId: String, early: EarlyChannels?) async -> [Channel]? {
        if let early, early.serverId == serverId, let channels = await early.read.value {
            return channels
        }
        return try? await session.api.channels(serverId: serverId)
    }

    /// Seeds the stack without animating. The restored screen is where the app
    /// *starts*; sliding it in would stage a navigation the user did not make.
    private func push(_ body: () -> Void) {
        var transaction = Transaction()
        transaction.disablesAnimations = true
        withTransaction(transaction, body)
    }
}

@MainActor
@Observable
final class HomeModel {
    var servers: [Server] = []
    /// Unread Baú posts per server, for the lime badge on each tile. Servers
    /// with nothing unread are absent. Kept across a failed read: a badge one
    /// behind is better than one that flickers away.
    var bauUnread: [String: Int] = [:]
    var conversations: [DmSummary] = []
    var isLoading = true
    var error: String?
    /// Friend requests waiting on this account — the badge on the Friends
    /// entry point. Only incoming ones count: a badge is a call to action, and
    /// there is nothing to do about a request you sent.
    ///
    /// LIVE now, not only on refresh: the server sends a `friend-activity` nudge
    /// to the person who was asked, and the handler installed in `load` re-reads
    /// this one number when it arrives. The hub is the screen a phone actually
    /// sits on, so this is where the difference is felt.
    var pendingFriendRequests = 0
    /// Depoimentos friends have written about this account and nobody has seen
    /// yet. Folded into the SAME badge as the requests above rather than given
    /// one of its own — see `Depoimentos.waitingOnYou`: the badge promises
    /// "somebody is waiting for you to answer something", and both are answered
    /// from the Friends screen with the same two buttons.
    var pendingDepoimentos = 0
    /// What the badge actually draws.
    var waitingOnYou: Int {
        Depoimentos.waitingOnYou(
            friendRequests: pendingFriendRequests,
            pendingDepoimentos: pendingDepoimentos
        )
    }
    /// How many friends this account has, for the first-run checklist's middle
    /// row. Read off the same fetch the badge above uses — one request answers
    /// both questions.
    var friendCount = 0
    /// Somebody who just accepted a request this account sent: the card that
    /// offers "Mandar um oi". Cleared by the card (its button, its X, its
    /// twelve seconds).
    var acceptedFriend: Friend?
    @ObservationIgnored private var friendsSnapshot: FriendsResponse?
    /// Whether this deployment has a directory at all. False until the config
    /// route says otherwise, and false forever on a deployment with the flag off
    /// — a compass with nothing behind it is worse than no compass.
    var communitiesEnabled = false
    /// This account's stored preferences, or nil until they have been read.
    ///
    /// Nil is load-bearing: `FirstRun.shouldShow` refuses to offer a card it
    /// cannot record a dismissal for, so an unread blob keeps the checklist off
    /// the screen rather than flashing it up and then hiding it once the real
    /// answer lands.
    var preferences: UserPreferences?
    /// Whether the first load has happened. The hub re-reads on every appear so
    /// coming back from a thread clears its badge; without this, launch would
    /// fetch everything twice before the first frame.
    private(set) var hasLoadedOnce = false

    /// Conversas: which layout to draw (`GET /api/dms/config`). Seeded from
    /// the last answer on this device so a launch does not draw the hub and
    /// then swap to tabs a second later.
    var dmsConfig = DmsConfig.load()
    /// Friends' presence, by user id, for the dot on a 1:1 row. Read off the
    /// same friends fetch the badge uses.
    var friendStatus: [String: String] = [:]
    /// Friends, online first, for Nova conversa.
    var friends: [Friend] = []
    /// Who is typing where, for "digitando…" on a row. `typingRevision` is the
    /// observable half: the struct changes without SwiftUI seeing it.
    private(set) var typingRevision = 0
    @ObservationIgnored private var typing = ConversationTyping()
    @ObservationIgnored private var typingSweep: Task<Void, Never>?

    private var session: SessionStore?
    private let handlerKey = "home-" + UUID().uuidString

    /// The launch read of `GET /api/dms/config`, asked beside the lists.
    @ObservationIgnored private(set) var dmsConfigRead: Task<Void, Never>?

    /// `onLists` runs once the server and conversation lists have come from
    /// the server, before the extras that follow them. Not called if they fail.
    func load(session: SessionStore, onLists: () -> Void = {}) async {
        self.session = session
        dmsConfigRead = Task { await refreshDmsConfig() }
        // Keeps the conversation list honest while the user is elsewhere:
        // activity in a DM (serverId is nil on those frames) bumps the row
        // immediately instead of waiting for a pull-to-refresh.
        session.eventHandlers[handlerKey] = { [weak self] event in
            guard let self else { return }
            // A friend request arrived, or one of ours was accepted. Re-reads
            // only the badge — deliberately not the whole hub — because the two
            // lists on this screen have nothing to do with friendships, and a
            // nudge that reloaded them would make a stranger's tap visibly
            // redraw somebody's servers.
            if case .friendActivity = event {
                Task { await self.refreshFriendBadge() }
                return
            }
            // Removed from a server (or it was deleted): drop its tile, say why.
            if case .serverRemoved(let serverId, let reason) = event {
                self.dropRemovedServer(serverId, reason: reason)
                return
            }
            // The account's other device or tab moved its servers: follow it.
            if case .serverOrderUpdate(let ids, let origin) = event {
                self.followRemoteServerOrder(ids, origin: origin)
                return
            }
            self.handleConversationEvent(event)
        }
        await refresh(onLists: onLists)
    }

    /// The conversation list kept honest while the user is elsewhere:
    /// activity bumps a row (serverId is nil on a conversation's frames), a
    /// message seen in full moves its preview, and typing lights "digitando…".
    func handleConversationEvent(_ event: RealtimeEvent) {
        switch event {
        case .activity(let channelId, let serverId, let mention, let preview):
            if let serverId {
                countServerActivity(channelId: channelId, serverId: serverId, mention: mention)
                return
            }
            if let author = preview?.authorId, typing.clear(channelId: channelId, userId: author) {
                typingRevision += 1
            }
            guard let next = ConversationList.applyingActivity(
                conversations, channelId: channelId, mention: mention, preview: preview
            ) else {
                // A conversation this list has never seen — someone opened a
                // brand-new DM to us. Only the server knows who is in it.
                Task { await self.refresh() }
                return
            }
            conversations = next
        case .messageCreated(let message, _):
            if typing.clear(channelId: message.channelId, userId: message.authorId) {
                typingRevision += 1
            }
            if let next = ConversationList.applyingMessage(conversations, message: message) {
                conversations = next
            }
        case .typing(let channelId, let userId, let displayName):
            // Only conversations feed the list's typing line.
            guard conversations.contains(where: { $0.channelId == channelId }) else { return }
            if typing.note(
                channelId: channelId, userId: userId, name: displayName,
                viewerId: session?.currentUser?.id
            ) {
                typingRevision += 1
            }
            scheduleTypingSweep()
        default:
            return
        }
    }

    /// Wakes when the next typist runs out, so "digitando…" leaves on time
    /// even when no other frame arrives to redraw the list.
    private func scheduleTypingSweep() {
        typingSweep?.cancel()
        guard let soonest = typing.soonestExpiry else { return }
        let delay = max(0.05, soonest.timeIntervalSinceNow)
        typingSweep = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(Int(delay * 1000) + 20))
            guard !Task.isCancelled, let self else { return }
            if self.typing.prune() { self.typingRevision += 1 }
            self.scheduleTypingSweep()
        }
    }

    /// Names typing in a conversation right now. Reads `typingRevision` so a
    /// view drawing it redraws when somebody starts or stops.
    func typingNames(in channelId: String) -> [String] {
        _ = typingRevision
        return typing.names(in: channelId)
    }

    // MARK: - Conversas

    /// Re-reads `GET /api/dms/config`. A failed read keeps what is drawn.
    func refreshDmsConfig() async {
        guard let session, let next = await session.api.dmsConfig() else { return }
        if next != dmsConfig {
            dmsConfig = next
        }
        next.save()
    }

    /// Friend presence for a 1:1 row. Nil for anybody who is not a friend:
    /// a stranger who writes to you does not get to show you whether they
    /// are at their keyboard, and you do not learn it by being written to.
    func presence(for conversation: DmSummary) -> String? {
        guard conversation.kind == "dm", let other = conversation.participants.first else { return nil }
        return friendStatus[other.id]
    }

    var pinnedConversationIds: [String] { preferences?.pinnedConversations ?? [] }

    func isPinned(_ conversation: DmSummary) -> Bool {
        pinnedConversationIds.contains(conversation.channelId)
    }

    /// Fixar / Desafixar. Optimistic, and put back on a failed write.
    func togglePin(_ conversation: DmSummary) async {
        guard let session else { return }
        let previous = preferences
        var ids = pinnedConversationIds
        if let index = ids.firstIndex(of: conversation.channelId) {
            ids.remove(at: index)
        } else {
            guard ids.count < Self.pinnedMax else {
                error = String(localized: "You can pin up to 15 conversations. Unpin one first.")
                return
            }
            ids.insert(conversation.channelId, at: 0)
        }
        var local = preferences ?? UserPreferences()
        local.pinnedConversations = ids
        preferences = local
        do {
            preferences = try await session.api.setPinnedConversations(ids)
        } catch {
            preferences = previous
            self.error = (error as? APIError)?.errorDescription ?? error.localizedDescription
        }
    }

    static let pinnedMax = 15

    /// Fechar conversa. Gone from the list now; a 1:1 comes back with the
    /// next message.
    func close(_ conversation: DmSummary) async {
        guard let session else { return }
        let previous = conversations
        conversations.removeAll { $0.channelId == conversation.channelId }
        do {
            try await session.api.closeConversation(channelId: conversation.channelId)
        } catch {
            conversations = previous
            self.error = (error as? APIError)?.errorDescription ?? error.localizedDescription
        }
    }

    /// The tab badge: conversations waiting, not messages.
    var waitingConversations: Int { ConversationList.waitingCount(conversations) }

    func refresh(onLists: () -> Void = {}) async {
        guard let session else { return }
        // The hub paints from the last visit before the network is asked. Both
        // spinners below are already conditioned on the list being empty, so
        // filling them from disk is the whole of the fix here.
        if servers.isEmpty, let cached = await session.api.cachedServers() {
            servers = cached.filter { session.removedServers[$0.id] == nil }
        }
        if conversations.isEmpty, let cached = await session.api.cachedConversations() {
            conversations = cached
        }
        isLoading = true
        error = nil
        do {
            // Both lists are the hub, side by side — fetching them together
            // means it never assembles in two visible stages.
            let removalsBefore = session.removedRevision
            async let servers = session.api.servers()
            async let conversations = session.api.conversations()
            self.servers = session.reconcileFetched(try await servers, startedAt: removalsBefore)
            self.conversations = try await conversations
            onLists()
            // Separate, non-fatal reads: the badge and the first-run checklist
            // are niceties and must not be able to blank the two lists that are
            // the screen. Both keep their previous value on a failure rather
            // than resetting to zero — a dropped request must not un-tick a row
            // or spring the card back open.
            await refreshFriendBadge()
            if let stored = try? await session.api.preferences() {
                preferences = stored
            }
            // Memoised behind the client, so this is one round trip for the
            // life of the process rather than one per return to the hub.
            communitiesEnabled = await session.api.communitiesEnabled()
            await refreshBauUnread()
        } catch {
            if let shown = error.userFacingMessage { self.error = shown }
        }
        isLoading = false
        hasLoadedOnce = true
        // After the lists are up and off this call's path: the badges are a
        // nicety and must never hold the hub back.
        // A pass cancelled half way must not leave its replacement waiting out
        // the throttle with the other servers never read.
        if unreadPassRunningId != nil { unreadPassAt = nil }
        unreadTask?.cancel()
        unreadTask = Task { await self.hydrateServerUnread() }
    }

    /// The lime Baú badges on the server tiles: one read for all servers, asked
    /// only when the instance has the Baú on (memoised behind the client).
    /// Non-fatal, like the friend badge: it never reaches the hub's error line.
    func refreshBauUnread() async {
        guard let session else { return }
        guard await session.api.communityHomeConfig().enabled else {
            bauUnread = [:]
            return
        }
        // A failed read keeps what is on screen.
        if let all = await session.api.communityHomeUnreadAll() {
            bauUnread = all
        }
    }

    /// Everything `FirstRun` needs, assembled from what the hub already holds.
    func firstRunInputs(session: SessionStore) -> FirstRun.Inputs {
        FirstRun.Inputs(
            avatarURL: session.currentUser?.avatarUrl,
            serverCount: servers.count,
            friendCount: friendCount,
            preferences: preferences
        )
    }

    /// The checklist is answered — put away by hand, or finished.
    ///
    /// Optimistic: the local copy is patched first so the card goes on the tap
    /// rather than after a round trip, and a failed write costs one repeat of a
    /// dismissible card. Patching locally is also what stops the stamp-on-complete
    /// path from firing twice — `FirstRun.shouldStampComplete` reads the same
    /// field and goes false immediately.
    func settleFirstRun() async {
        guard let session else { return }
        guard !FirstRun.isDismissed(preferences ?? UserPreferences()) else { return }
        let stamp = FirstRun.dismissedStamp()
        var local = preferences ?? UserPreferences()
        local.firstRunDismissedAt = stamp
        preferences = local
        if let stored = try? await session.api.dismissFirstRun(at: stamp) {
            preferences = stored
        }
    }

    /// The badge and the checklist's friend count in one read. Its own method
    /// because the friend-activity nudge wants exactly this and nothing else,
    /// and because a failure here must never surface as the hub's error line —
    /// on a dropped request both numbers keep their previous value, since a
    /// badge one behind is better than one that flickers to zero and a request
    /// failure must not un-tick a checklist row.
    func refreshFriendBadge() async {
        guard let session else { return }
        // Two independent reads, both non-fatal, and neither resets its number
        // on a failure: a badge one behind is better than one that flickers to
        // zero. The queue read is separate because it is a different table and
        // a different route; folding them would mean a dropped friends request
        // also hiding a depoimento somebody is waiting on.
        let api = session.api
        async let friendsResponse = try? await api.friends()
        async let queue = try? await api.pendingDepoimentos()
        if let friends = await friendsResponse {
            // Somebody said yes to a request of ours: offer to say hi.
            if let person = FriendsDigest.newlyAccepted(before: friendsSnapshot, after: friends).last {
                acceptedFriend = person
            }
            friendsSnapshot = friends
            pendingFriendRequests = FriendsDigest.pendingActionCount(friends)
            friendCount = friends.friends.count
            self.friends = FriendsDigest.onlineFirst(friends.friends)
            friendStatus = Dictionary(
                friends.friends.map { ($0.id, $0.status) },
                uniquingKeysWith: { first, _ in first }
            )
        }
        if let pending = await queue {
            pendingDepoimentos = pending.count
        }
    }

    // MARK: - Unread on the server list

    @ObservationIgnored private var unreadTask: Task<Void, Never>?
    @ObservationIgnored private var unreadPassAt: Date?
    @ObservationIgnored private var unreadPass = 0
    /// The pass that is running, by identity: an older pass unwinding after a newer
    /// one started must not mark the newer one as finished.
    @ObservationIgnored private var unreadPassRunningId: Int?
    /// When a live frame last touched each server, in the order frames came,
    /// so a read that began earlier cannot overwrite what a frame just said.
    @ObservationIgnored private var activitySeq = 0
    @ObservationIgnored private var activityAt: [String: Int] = [:]

    /// Fills `session.serverUnread` for the servers that are not open: two reads
    /// at a time, muted servers skipped, fifteen at most, one retry for the ones
    /// that failed (`ServerUnread`). Not repeated within a minute of the last
    /// pass, because the hub re-reads on every return from a channel.
    func hydrateServerUnread(force: Bool = false) async {
        guard let session,
              ServerUnread.needsPass(last: unreadPassAt, now: Date(), force: force)
        else { return }
        unreadPassAt = Date()
        unreadPass += 1
        let pass = unreadPass
        unreadPassRunningId = pass
        defer { if unreadPassRunningId == pass { unreadPassRunningId = nil } }
        let preferences = session.preferences
        let ids = ServerUnread.serversToHydrate(servers, skipping: session.openedServerId) {
            ServerUnread.isServerMuted($0.id, preferences: preferences)
        }
        let failed = await readUnread(ids, pass: pass)
        guard !failed.isEmpty, pass == unreadPass, !Task.isCancelled else { return }
        try? await Task.sleep(for: ServerUnread.retryDelay)
        guard pass == unreadPass, !Task.isCancelled else { return }
        _ = await readUnread(failed, pass: pass)
    }

    /// Returns the ids whose read failed.
    private func readUnread(_ ids: [String], pass: Int) async -> [String] {
        guard let session else { return [] }
        let api = session.api
        let startedAt = activitySeq
        let epoch = session.unreadEpoch
        let listsStart = session.listPublishCount
        var failed: [String] = []
        await withTaskGroup(of: (String, [UnreadEntry]?).self) { group in
            var next = 0
            func start() {
                guard next < ids.count else { return }
                let id = ids[next]
                next += 1
                group.addTask { (id, try? await api.unread(serverId: id)) }
            }
            for _ in 0..<min(ServerUnread.concurrency, ids.count) { start() }
            for await (id, entries) in group {
                if pass == unreadPass, !Task.isCancelled, epoch == session.unreadEpoch {
                    if let entries {
                        applyUnread(entries, serverId: id, startedAt: startedAt, listsStart: listsStart)
                    } else {
                        failed.append(id)
                    }
                }
                start()
            }
        }
        return failed
    }

    private func applyUnread(_ entries: [UnreadEntry], serverId: String, startedAt: Int, listsStart: Int) {
        guard let session,
              // The server's own list published after this read began: it is newer,
              // whether or not the list is still open.
              !session.listPublished(serverId, since: listsStart),
              // A frame that landed after the read began is newer than it, and
              // the open server's own list is the authority for itself.
              (activityAt[serverId] ?? 0) <= startedAt,
              session.openedServerId != serverId
        else { return }
        let preferences = session.preferences
        session.noteServerUnread(serverId, ServerUnread.totals(from: entries) {
            ChannelMute.isMuted(channelId: $0, serverId: serverId, preferences: preferences)
        })
    }

    /// A `channel-activity` frame for a server channel: one more unread on that
    /// server's tile, unless its own list is open (it counts for itself), the
    /// channel or server is muted, or the frame is not about this account.
    private func countServerActivity(channelId: String, serverId: String, mention: Bool) {
        guard let session, session.openedServerId != serverId,
              !ChannelMute.isMuted(channelId: channelId, serverId: serverId, preferences: session.preferences)
        else { return }
        activitySeq += 1
        activityAt[serverId] = activitySeq
        session.noteServerUnread(
            serverId,
            ServerUnread.applyingActivity(session.serverUnread[serverId], mention: mention)
        )
    }

    /// Move one server a place up or down in this person's own list, and save
    /// it. Optimistic, like the profile switch below: the list moves on the
    /// tap.
    ///
    /// SAVES RUN ONE AT A TIME. Two requests in the air can be processed in
    /// either order, which would leave the stored order older than the one on
    /// screen. So the first move starts a loop that sends the CURRENT order,
    /// and a move made while a save is in the air only changes `servers`: the
    /// loop sends it next (several quick moves are one request), and stops when
    /// the stored order is the one shown. A refused save puts the order back to
    /// the last one the server confirmed (never an intermediate one that was
    /// not saved), touching nothing else on the rows, and shows the server's
    /// sentence.
    func moveServer(serverId: String, by delta: Int) async {
        guard let session,
              let moved = ServerOrder.moved(servers, id: serverId, by: delta)
        else { return }
        if confirmedServerOrder == nil {
            confirmedServerOrder = servers.map(\.id)
        }
        servers = moved
        guard !serverOrderSaving else { return }
        serverOrderSaving = true
        defer {
            serverOrderSaving = false
            confirmedServerOrder = nil
            if remoteOrderSeen {
                remoteOrderSeen = false
                Task { await self.reloadServerOrder() }
            }
        }
        while true {
            let ids = servers.map(\.id)
            if ids == confirmedServerOrder { return }
            do {
                try await session.api.saveServerOrder(ids, origin: orderOrigin)
                confirmedServerOrder = ids
            } catch {
                if let confirmed = confirmedServerOrder {
                    servers = ServerOrder.applying(confirmed, to: servers)
                }
                if let shown = error.userFacingMessage { self.error = shown }
                return
            }
        }
    }

    private var serverOrderSaving = false
    private var confirmedServerOrder: [String]?
    /// Random per launch: rides every save so this phone can skip the frame the
    /// server sends about it.
    private let orderOrigin = UUID().uuidString.lowercased()
    /// A frame from another device arrived while a save of ours was in the air.
    private var remoteOrderSeen = false
    /// Bumped by every remote order frame, so a re-read that began before one is
    /// known to be older than it (`reloadServerOrder`).
    private var remoteOrderGeneration = 0

    /// Another device of this account moved its server list: this one follows,
    /// unless the frame is the echo of its own save, or a save of its own is
    /// still in the air (then the list is read again once the saves drain, so
    /// the server's answer wins, never a frame applied out of order).
    func followRemoteServerOrder(_ ids: [String], origin: String?) {
        switch ServerOrder.remoteAction(origin: origin, ownOrigin: orderOrigin, saving: serverOrderSaving) {
        case .ignore: return
        case .resyncAfterSave:
            remoteOrderSeen = true
            remoteOrderGeneration += 1
        case .apply:
            remoteOrderGeneration += 1
            servers = ServerOrder.applying(ids, to: servers)
        }
    }

    /// A `server-removed` frame: the server leaves the list, and one sentence
    /// says why (the web puts it in the error slot too). A server this phone does
    /// not hold has nothing to update and nothing to say. The owner's own delete
    /// is quiet: telling them what they just did is noise.
    func dropRemovedServer(_ serverId: String, reason: ServerRemovedReason) {
        guard let gone = servers.first(where: { $0.id == serverId }) else { return }
        servers.removeAll { $0.id == serverId }
        session?.noteServerUnread(serverId, .none)
        if reason == .deleted && gone.role == "owner" { return }
        // Its own slot, not `error`: the hub re-reads on every appear (it is
        // about to, as the closing screen hands the stack back) and a re-read
        // clears `error`, which would wipe the sentence before anyone saw it.
        removalNotice = ServerRemovedCopy.sentence(reason, server: gone.name)
        removalNoticeTask?.cancel()
        removalNoticeTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(12))
            guard !Task.isCancelled else { return }
            self?.removalNotice = nil
        }
    }

    /// Said once after a removal, for a few seconds (`dropRemovedServer`).
    var removalNotice: String?
    @ObservationIgnored private var removalNoticeTask: Task<Void, Never>?

    /// The server list as the server has it now: only the ORDER is taken, every
    /// other field on the rows stays as it is.
    private func reloadServerOrder() async {
        guard let session else { return }
        let generation = remoteOrderGeneration
        // One more try after a pause: the order the other device made is only
        // known from this read, and a single dropped request would otherwise
        // leave the list as it was until some later event happened to fix it.
        var fresh = try? await session.api.servers()
        if fresh == nil, !Task.isCancelled {
            try? await Task.sleep(for: .seconds(3))
            if !Task.isCancelled { fresh = try? await session.api.servers() }
        }
        // A frame that arrived while this was in the air is newer than the answer.
        guard let fresh, generation == remoteOrderGeneration else { return }
        servers = ServerOrder.applying(fresh.map(\.id), to: servers)
    }

    /// One membership's badge opt-out, flipped from the rail's own menu.
    ///
    /// Optimistic, because the switch is a preference about a chip on a card
    /// nobody is looking at right now: the tick moves on the tap, and a failed
    /// write puts it back rather than leaving the menu claiming something the
    /// server does not believe.
    func setProfileVisibility(serverId: String, showOnProfile: Bool) async {
        guard let session,
              let index = servers.firstIndex(where: { $0.id == serverId })
        else { return }
        let previous = servers[index].showOnProfile
        servers[index].showOnProfile = showOnProfile
        do {
            try await session.api.setProfileVisibility(
                serverId: serverId, showOnProfile: showOnProfile
            )
        } catch {
            // By id, not by the index read before the await: the list can have
            // been reordered while the request was in the air.
            if let now = servers.firstIndex(where: { $0.id == serverId }) {
                servers[now].showOnProfile = previous
            }
            if let shown = error.userFacingMessage { self.error = shown }
        }
    }


    /// One key per create attempt, reused across a retry of the same name so
    /// a lost response never makes a second room.
    private let createServerAttempt = IdempotencyAttempt()

    func createServer(named name: String) async {
        guard let session else { return }
        do {
            let server = try await session.api.createServer(
                name: name, idempotencyKey: createServerAttempt.keyFor(name)
            )
            createServerAttempt.reset()
            servers.append(server)
        } catch {
            if let shown = error.userFacingMessage { self.error = shown }
        }
    }
}

/// The hub: servers across the top, conversations below, you at the bottom.
///
/// The server rail is horizontal on purpose. Servers are picked by recognition
/// — a shape and a colour you already know — while conversations are read, so
/// they get the vertical space where names and timestamps are legible. That
/// division is what lets both fit above the fold instead of one pushing the
/// other onto a second screen.
struct HubView: View {
    @Environment(SessionStore.self) private var session
    @Bindable var model: HomeModel
    /// Owned by `HomeView` so a restored DM and a freshly created one push
    /// through the same, single destination.
    @Binding var openedConversation: DmSummary?
    /// The hub (servers and conversations on one screen, today's shell) or the
    /// Servidores tab, where conversations have a tab of their own and "you"
    /// is the Tu tab, so neither the conversation list nor the dock is drawn.
    var layout: Layout = .hub

    enum Layout {
        case hub
        case servers
    }

    @State private var showingCreateServer = false
    @State private var newServerName = ""
    @State private var showingNewConversation = false
    /// Stories from friends, at the top of the conversations: Amigos only.
    @State private var friendStories = StoryStripModel(scope: .friends)
    /// Typing or pasting a code, for the invite that did not arrive as a
    /// tappable link — read out loud over voice chat, or copied out of a
    /// message. The empty-servers card has promised this since it shipped.
    @State private var showingJoinInvite = false
    @State private var inviteCode = ""
    @State private var showingAccountSettings = false
    /// The directory, over everything. A sheet rather than a push because
    /// browsing is a different mode from talking — see `CommunitiesView`.
    @State private var showingCommunities = false
    /// The checklist's Discord door.
    @State private var showingDiscordImport = false
    /// Non-nil pushes the Friends screen with its handle search already open.
    @State private var addingFriend: FriendsDestination?

    /// A pushed Friends screen. A type rather than a `Bool` so it can ride the
    /// same item-based `navigationDestination` idiom the conversation uses.
    private struct FriendsDestination: Hashable, Identifiable {
        let id = "friends"
    }

    private var firstRunInputs: FirstRun.Inputs {
        model.firstRunInputs(session: session)
    }

    var body: some View {
        ZStack {
            Palette.ink.ignoresSafeArea()

            if model.isLoading && model.servers.isEmpty && model.conversations.isEmpty {
                ProgressView().tint(Palette.signal)
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 22) {
                        if let error = model.error {
                            errorNote(error)
                        }
                        if let notice = model.removalNotice {
                            Text(notice)
                                .font(Typography.callout)
                                .foregroundStyle(Palette.warning)
                                .padding(.horizontal, Metrics.hPadding)
                                .accessibilityIdentifier("hub.removalNotice")
                        }
                        // First, because on a fresh account it is the reason the
                        // screen is not empty — and because two of its three
                        // errands have no other affordance on this app at all.
                        if FirstRun.shouldShow(firstRunInputs) {
                            FirstRunCard(
                                state: FirstRun.state(firstRunInputs),
                                tag: session.currentUser?.tag,
                                onCreateServer: { showingCreateServer = true },
                                onImportDiscord: { showingDiscordImport = true },
                                onJoinInvite: { showingJoinInvite = true },
                                onAddFriend: { addingFriend = FriendsDestination() },
                                onPickAvatar: { showingAccountSettings = true },
                                onDismiss: { Task { await model.settleFirstRun() } }
                            )
                        }
                        if layout == .servers {
                            serverRows
                        } else {
                            serverSection
                            conversationSection
                        }
                    }
                    .padding(.top, 6)
                    .padding(.bottom, 24)
                }
                .pullToRefresh { await model.refresh() }
                .animation(Motion.gentle, value: FirstRun.shouldShow(firstRunInputs))
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if layout == .hub { profileDock }
        }
        // Below the sheets on purpose: they float over the page.
        .appFrame(.sidebar)
        .navigationTitle(layout == .servers ? String(localized: "Servers") : "")
        .navigationBarTitleDisplayMode(layout == .servers ? .large : .inline)
        .toolbar {
            if layout == .hub {
                ToolbarItem(placement: .principal) { wordmark }
            }
            if layout == .servers, model.communitiesEnabled {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { showingCommunities = true } label: {
                        Image(systemName: "safari")
                    }
                    .tint(Palette.signal)
                    .accessibilityIdentifier("servers.communities")
                    .accessibilityLabel("Find communities")
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    if layout == .hub {
                        Button {
                            showingNewConversation = true
                        } label: {
                            Label("New message", systemImage: "square.and.pencil")
                        }
                    }
                    Button {
                        showingCreateServer = true
                    } label: {
                        Label("New community", systemImage: "plus.square.on.square")
                    }
                    Button {
                        showingJoinInvite = true
                    } label: {
                        Label("Join with invite", systemImage: "envelope.open")
                    }
                } label: {
                    Image(systemName: "plus")
                }
                .tint(Palette.signal)
                .accessibilityIdentifier("hub.new")
                .accessibilityLabel("New")
            }
        }
        // Coming back from a channel or a thread re-reads the lists — the
        // screen behind marked itself read server-side and this is what clears
        // the badge here.
        .onAppear {
            guard model.hasLoadedOnce else { return }
            Task { await model.refresh() }
        }
        .alert("New community", isPresented: $showingCreateServer) {
            TextField("Community name", text: $newServerName)
            Button("Cancel", role: .cancel) { newServerName = "" }
            Button("Create") {
                let name = newServerName.trimmingCharacters(in: .whitespacesAndNewlines)
                newServerName = ""
                guard !name.isEmpty else { return }
                Task { await model.createServer(named: name) }
            }
        }
        // A whole link pastes as happily as a bare code — `normalizeInviteCode`
        // takes the last path segment either way, and a whole link is what
        // people were actually sent.
        .alert("Join a community", isPresented: $showingJoinInvite) {
            TextField("Invite code or link", text: $inviteCode)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            Button("Cancel", role: .cancel) { inviteCode = "" }
            Button("Join") {
                let pasted = inviteCode
                inviteCode = ""
                Task { await session.openInvite(code: pasted) }
            }
        } message: {
            Text("Paste the invite you were sent, or type the code.")
        }
        // Nova conversa lists "Online agora" first: read it fresh on open.
        .onChange(of: showingNewConversation) { _, open in
            guard open else { return }
            Task { await model.refreshFriendBadge() }
        }
        .sheet(isPresented: $showingNewConversation) {
            newConversationSheet { conversation in
                // Refresh so the new thread is in the list behind the sheet,
                // then open it — otherwise dismissing lands on a list that does
                // not yet contain the conversation just created.
                Task { await model.refresh() }
                openedConversation = conversation
            }
        }
        // Only the hub pushes conversations. On the Servidores tab they belong
        // to the Conversas tab's stack, and registering the same binding here
        // too would push one conversation onto two stacks.
        .modifier(ConversationDestination(
            enabled: layout == .hub,
            openedConversation: $openedConversation
        ))
        .navigationDestination(item: $addingFriend) { _ in
            FriendsView(opensAddImmediately: true)
        }
        // The avatar picker's only home. It lives inside `AccountSettingsView`,
        // which the hub otherwise only reaches through the dock pill and a second
        // tap — and nothing on the way there mentions an avatar.
        .sheet(isPresented: $showingAccountSettings) {
            AccountSettingsView()
        }
        // Joining lands in the community through the SAME path an invite link
        // takes — `requestNavigation` is watched by `HomeView`, which resolves
        // the server (refreshing the list, since this membership is seconds old)
        // and pushes its channel list. One navigation, one place it is written.
        .sheet(isPresented: $showingDiscordImport) {
            DiscordImportSheet { server in
                Task {
                    await model.refresh()
                    session.requestNavigation(.server(id: server.id))
                }
            }
        }
        .sheet(isPresented: $showingCommunities) {
            CommunitiesView { serverId in
                Task {
                    await model.refresh()
                    session.requestNavigation(.server(id: serverId))
                }
            }
        }
        // Close the derived-state loop: once all three read as done, record it so
        // that undoing one of them a year from now cannot bring the card back.
        // `settleFirstRun` is a no-op after the first call, so a re-appear cannot
        // write twice.
        .onChange(of: FirstRun.shouldStampComplete(firstRunInputs)) { _, complete in
            guard complete else { return }
            Task { await model.settleFirstRun() }
        }
    }

    // MARK: - Chrome

    private var wordmark: some View {
        HStack(spacing: 7) {
            SpeechMark(size: 17)
            Text("pqp")
                .font(Typography.display(19))
                .foregroundStyle(Palette.paper)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("pqp")
    }

    private func errorNote(_ error: String) -> some View {
        Text(error)
            .font(Typography.callout)
            .foregroundStyle(Palette.danger)
            .padding(.horizontal, Metrics.hPadding)
    }

    /// You, docked. Present on the hub and nowhere else — a profile chip that
    /// followed you into a channel would be a tab bar wearing a hat.
    ///
    /// Two floating capsules rather than one full-width bar, for exactly that
    /// reason: an edge-to-edge strip pinned to the bottom of a phone reads as
    /// navigation chrome no matter what is in it. It still goes in as a safe
    /// area inset, so the list can be scrolled clear of it instead of ending
    /// underneath it.
    private var profileDock: some View {
        HStack(spacing: 10) {
            NavigationLink {
                ProfileView()
            } label: {
                HStack(spacing: 9) {
                    Avatar(
                        name: session.currentUser?.displayName ?? "?",
                        seed: session.currentUser?.id ?? "anon",
                        size: 30,
                        url: session.currentUser?.avatarUrl
                    )
                    .overlay(alignment: .bottomTrailing) {
                        StatusDot(status: connectionDotStatus, size: 10)
                            .offset(x: 2, y: 2)
                    }

                    VStack(alignment: .leading, spacing: 1) {
                        Text(session.currentUser?.displayName ?? String(localized: "You"))
                            .font(Typography.caption)
                            .foregroundStyle(Palette.paper)
                            .lineLimit(1)
                        Text(dockSubtitle)
                            .font(Typography.label)
                            .foregroundStyle(Palette.paperMuted)
                            .lineLimit(1)
                    }
                    .padding(.trailing, 4)
                }
                .padding(6)
                .background(Capsule().fill(Palette.surfaceRaised))
                .overlay(Capsule().strokeBorder(Palette.border, lineWidth: 1))
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("hub.profile")
            .accessibilityLabel("You, profile and settings")

            Spacer(minLength: 8)

            // The two doors out of the hub that lead to people you have not met
            // yet, side by side: a directory of rooms, and the people you
            // already know. Absent entirely on a deployment with the flag off —
            // not disabled, not present-and-empty.
            if model.communitiesEnabled {
                Button { showingCommunities = true } label: {
                    Image(systemName: "safari")
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(Palette.paper)
                        .frame(width: 44, height: 44)
                        .background(Circle().fill(Palette.surfaceRaised))
                        .overlay(Circle().strokeBorder(Palette.border, lineWidth: 1))
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("hub.communities")
                .accessibilityLabel("Find communities")
            }

            NavigationLink {
                FriendsView()
            } label: {
                Image(systemName: "person.2.fill")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(Palette.paper)
                    .frame(width: 44, height: 44)
                    .background(Circle().fill(Palette.surfaceRaised))
                    .overlay(Circle().strokeBorder(Palette.border, lineWidth: 1))
                    .overlay(alignment: .topTrailing) {
                        if model.waitingOnYou > 0 {
                            Circle()
                                .fill(Palette.signal)
                                .frame(width: 10, height: 10)
                                .overlay(Circle().strokeBorder(Palette.ink, lineWidth: 1.5))
                                .offset(x: -1, y: 1)
                        }
                    }
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("hub.friends")
            .accessibilityLabel(
                model.waitingOnYou > 0
                    ? Text("Friends, \(model.waitingOnYou) waiting on you")
                    : Text("Friends")
            )
        }
        .padding(.horizontal, Metrics.hPadding)
        .padding(.top, 10)
        .padding(.bottom, 6)
        // A fade rather than a hard edge, so a long conversation list passes
        // under the pills instead of colliding with them.
        .background {
            LinearGradient(
                colors: [Palette.ink.opacity(0), Palette.ink, Palette.ink],
                startPoint: .top,
                endPoint: .bottom
            )
            .ignoresSafeArea(edges: .bottom)
        }
        .animation(Motion.standard, value: model.waitingOnYou)
    }

    /// The dock says "you"; when the socket is down it says that instead,
    /// because a chat app that hides its own disconnection just looks broken.
    private var dockSubtitle: String {
        switch session.realtimeStatus {
        case .online: session.currentUser?.tag ?? String(localized: "Connected")
        default: RealtimeStatusText.label(session.realtimeStatus)
        }
    }

    private var connectionDotStatus: String {
        switch session.realtimeStatus {
        case .online: "online"
        case .connecting, .reconnecting: "idle"
        case .unauthorized, .idle: "offline"
        }
    }

    // MARK: - Servers

    @ViewBuilder
    private var serverSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                SectionLabel(text: String(localized: "Communities"))
                Spacer()
                if model.communitiesEnabled {
                    Button { showingCommunities = true } label: {
                        HStack(spacing: 4) {
                            Image(systemName: "safari")
                                .font(.system(size: 11, weight: .semibold))
                            Text("Find communities")
                                .font(Typography.caption)
                        }
                    }
                    .tint(Palette.signal)
                    .accessibilityIdentifier("hub.findCommunities")
                }
            }
            .padding(.horizontal, Metrics.hPadding)

            if model.servers.isEmpty {
                // The checklist above already offers the create action with its
                // own button. Two "make a server" cards a thumb apart is not
                // twice the encouragement — it is a screen that looks
                // unfinished. So while the card is up this shrinks to one line,
                // and once it is gone the section offers both doors: create,
                // or join with a typed invite code.
                if FirstRun.shouldShow(firstRunInputs) {
                    Text("Nothing here yet.")
                        .font(Typography.callout)
                        .foregroundStyle(Palette.paperMuted)
                        .padding(.horizontal, Metrics.hPadding)
                } else {
                    VStack(alignment: .leading, spacing: 8) {
                        Button { showingCreateServer = true } label: {
                            HStack(spacing: 12) {
                                Image(systemName: "plus.circle")
                                    .font(.system(size: 20, weight: .light))
                                    .foregroundStyle(Palette.signal)
                                Text("Create a community")
                                    .font(Typography.bodyMedium)
                                    .foregroundStyle(Palette.paper)
                                Spacer()
                            }
                            .padding(14)
                            .pqpSurface()
                        }
                        .buttonStyle(.plain)

                        Button { showingJoinInvite = true } label: {
                            HStack(spacing: 12) {
                                Image(systemName: "envelope.open")
                                    .font(.system(size: 20, weight: .light))
                                    .foregroundStyle(Palette.paperMuted)
                                Text("Join one with an invite")
                                    .font(Typography.bodyMedium)
                                    .foregroundStyle(Palette.paper)
                                Spacer()
                            }
                            .padding(14)
                            .pqpSurface()
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("hub.joinInvite")
                    }
                    .padding(.horizontal, Metrics.hPadding)
                }
            } else {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(alignment: .top, spacing: 12) {
                        ForEach(Array(model.servers.enumerated()), id: \.element.id) { index, server in
                            NavigationLink {
                                ChannelListView(server: server)
                            } label: {
                                ServerTile(
                                    server: server,
                                    bauUnread: server.communityHomeEnabled
                                        ? BauBadge.unread(for: server.id, in: model.bauUnread)
                                        : 0,
                                    unread: ServerUnread.indicator(
                                        session.serverUnread[server.id],
                                        muted: ServerUnread.isServerMuted(server.id, preferences: session.preferences)
                                    )
                                )
                            }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("hub.server.\(server.id)")
                            .accessibilityValue(ServerUnread.spokenValue(
                                session.serverUnread[server.id],
                                muted: ServerUnread.isServerMuted(server.id, preferences: session.preferences)
                            ))
                            // Only for a LISTED community. A private server is
                            // never chipped onto anybody's card, so offering the
                            // switch there would offer a no-op — and worse, imply
                            // that private servers are shown by default, which is
                            // the exact misreading this must not create.
                            .contextMenu {
                                serverMoveButtons(server)
                                if server.isCommunity {
                                    Button {
                                        Task {
                                            await model.setProfileVisibility(
                                                serverId: server.id,
                                                showOnProfile: !server.showOnProfile
                                            )
                                        }
                                    } label: {
                                        Label(
                                            server.showOnProfile
                                                ? "Hide from my profile"
                                                : "Show on my profile",
                                            systemImage: server.showOnProfile
                                                ? "eye.slash" : "eye"
                                        )
                                    }
                                }
                            }
                            // Staggered entrance so the rail assembles rather
                            // than snapping in as one block.
                            .animation(
                                Motion.standard.delay(Motion.stagger(index)),
                                value: model.servers.count
                            )
                        }

                        Button { showingCreateServer = true } label: {
                            AddServerTile()
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("hub.addServer")
                        .accessibilityLabel("Create a community")
                    }
                    .padding(.horizontal, Metrics.hPadding)
                }
                .accessibilityIdentifier("hub.serverRail")
            }
        }
    }

    // MARK: - Conversations

    @ViewBuilder
    private var conversationSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            // Friends' stories, above the conversations they lead to (with the
            // Conversas tabs on they live at the top of that tab instead).
            // Only with the friends flag on; the author's own bubble shows
            // alone only for somebody with friends to post to.
            StoryStripView(model: friendStories, showsOwnBubbleAlone: model.friendCount > 0)
                .padding(.horizontal, Metrics.hPadding)
                .task { await friendStories.start(session: session) }
            HStack {
                SectionLabel(text: String(localized: "Direct messages"))
                Spacer()
                Button { showingNewConversation = true } label: {
                    Image(systemName: "square.and.pencil")
                        .font(.system(size: 14, weight: .semibold))
                }
                .tint(Palette.signal)
                .accessibilityIdentifier("hub.newConversation")
                .accessibilityLabel("New message")
            }
            .padding(.horizontal, Metrics.hPadding)

            if BlockRules.visible(model.conversations, blocked: session.blocked.ids).isEmpty {
                Button { showingNewConversation = true } label: {
                    HStack(spacing: 12) {
                        Image(systemName: "envelope")
                            .font(.system(size: 20, weight: .light))
                            .foregroundStyle(Palette.paperMuted)
                        Text("Start a conversation")
                            .font(Typography.bodyMedium)
                            .foregroundStyle(Palette.paper)
                        Spacer()
                    }
                    .padding(14)
                    .pqpSurface()
                }
                .buttonStyle(.plain)
                .padding(.horizontal, Metrics.hPadding)
            } else {
                if model.dmsConfig.home {
                    // Conversas rows on the hub too: the preview, presence and
                    // "digitando…" do not need a tab bar to be useful.
                    LazyVStack(spacing: 0) {
                        ForEach(BlockRules.visible(model.conversations, blocked: session.blocked.ids)) { conversation in
                            NavigationLink {
                                chat(for: conversation)
                            } label: {
                                ConversationRowV2(
                                    conversation: conversation,
                                    viewerId: session.currentUser?.id,
                                    presence: model.presence(for: conversation),
                                    typing: model.typingNames(in: conversation.channelId),
                                    isPinned: model.isPinned(conversation)
                                )
                            }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("hub.conversation.\(conversation.channelId)")
                        }
                    }
                    .padding(.horizontal, Metrics.hPadding)
                } else {
                    LazyVStack(spacing: 10) {
                        ForEach(BlockRules.visible(model.conversations, blocked: session.blocked.ids)) { conversation in
                            NavigationLink {
                                chat(for: conversation)
                            } label: {
                                ConversationRow(conversation: conversation)
                            }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("hub.conversation.\(conversation.channelId)")
                        }
                    }
                    .padding(.horizontal, Metrics.hPadding)
                }
            }
        }
    }

    /// One place builds a conversation's chat screen, so "opened a DM" and
    /// "remember this DM" cannot drift apart.
    private func chat(for conversation: DmSummary) -> some View {
        ConversationChat(conversation: conversation)
    }

    /// Nova conversa with friends listed when Conversas is on; the search
    /// sheet as it always was when it is off.
    @ViewBuilder
    private func newConversationSheet(onOpened: @escaping (DmSummary) -> Void) -> some View {
        if model.dmsConfig.home {
            NovaConversaView(friends: model.friends, onOpened: onOpened)
        } else {
            NewConversationView(onOpened: onOpened)
        }
    }

    /// Move up / Move down for a server, in the menu of its tile or row. Hidden
    /// at the ends, so there is no item that does nothing. A drag is not
    /// reachable by VoiceOver, and the phone channel list reorders through a
    /// menu for the same reason.
    @ViewBuilder
    private func serverMoveButtons(_ server: Server) -> some View {
        if model.servers.first?.id != server.id {
            Button {
                Task { await model.moveServer(serverId: server.id, by: -1) }
            } label: {
                Label("Move up", systemImage: "arrow.up")
            }
            .accessibilityIdentifier("server.moveUp.\(server.id)")
        }
        if model.servers.last?.id != server.id {
            Button {
                Task { await model.moveServer(serverId: server.id, by: 1) }
            } label: {
                Label("Move down", systemImage: "arrow.down")
            }
            .accessibilityIdentifier("server.moveDown.\(server.id)")
        }
    }

    // MARK: - Servidores (the tab)

    /// Servers as rows, the way the Servidores tab draws them: the mark, the
    /// name, and the Baú's news under it. Below them, one row that creates or
    /// joins, so an account with no servers still has a door.
    @ViewBuilder
    private var serverRows: some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(model.servers) { server in
                NavigationLink {
                    ChannelListView(server: server)
                } label: {
                    ServerRow(
                        server: server,
                        bauUnread: server.communityHomeEnabled
                            ? BauBadge.unread(for: server.id, in: model.bauUnread)
                            : 0,
                        unread: ServerUnread.indicator(
                            session.serverUnread[server.id],
                            muted: ServerUnread.isServerMuted(server.id, preferences: session.preferences)
                        )
                    )
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("servers.server.\(server.id)")
                .accessibilityValue(ServerUnread.spokenValue(
                    session.serverUnread[server.id],
                    muted: ServerUnread.isServerMuted(server.id, preferences: session.preferences)
                ))
                .contextMenu { serverMoveButtons(server) }
            }

            Menu {
                Button {
                    showingCreateServer = true
                } label: {
                    Label("New community", systemImage: "plus.square.on.square")
                }
                Button {
                    showingJoinInvite = true
                } label: {
                    Label("Join with invite", systemImage: "envelope.open")
                }
                if model.communitiesEnabled {
                    Button {
                        showingCommunities = true
                    } label: {
                        Label("Find communities", systemImage: "safari")
                    }
                }
            } label: {
                HStack(spacing: 14) {
                    Image(systemName: "plus")
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundStyle(Palette.paperMuted)
                        .frame(width: 48, height: 48)
                        .background(Avatar.outline(size: 48, isServer: true).fill(Palette.surface))
                        .overlay(Circle().strokeBorder(Palette.cardEdge, lineWidth: 1))
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Create or join a server")
                            .font(Typography.bodyMedium)
                            .foregroundStyle(Palette.paper)
                        Text("With an invite or from the communities list")
                            .font(Typography.caption)
                            .foregroundStyle(Palette.paperMuted)
                    }
                    Spacer(minLength: 0)
                }
                .padding(.vertical, 8)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("servers.createOrJoin")
        }
        .padding(.horizontal, Metrics.hPadding)
    }
}

/// A server on the Servidores tab.
struct ServerRow: View {
    let server: Server
    var bauUnread: Int = 0
    /// Unread channel messages, already resolved for the mute (`ServerUnread`).
    var unread: ServerUnread.Indicator = .none

    var body: some View {
        HStack(spacing: 14) {
            Avatar(name: server.name, seed: server.id, size: 48, url: server.iconUrl, isServer: true)
            VStack(alignment: .leading, spacing: 2) {
                // Semibold with the tick, like a channel row with something new.
                Text(server.name)
                    .font(Typography.bodyMedium)
                    .fontWeight(unread.showsPill ? .bold : .medium)
                    .foregroundStyle(Palette.paper)
                    .lineLimit(1)
                if bauUnread > 0 {
                    Text("New in the Baú")
                        .font(Typography.caption)
                        .foregroundStyle(Palette.signal)
                        .lineLimit(1)
                }
            }
            Spacer(minLength: 0)
            if let label = BauBadge.label(count: bauUnread) {
                UnreadBadge(label: label, isMention: true)
            }
            if unread.mentions > 0 {
                MentionPill(count: unread.mentions)
            } else if unread.showsPill {
                Circle()
                    .fill(Palette.paper)
                    .frame(width: 8, height: 8)
                    .accessibilityHidden(true)
            }
        }
        .padding(.vertical, 8)
        .contentShape(Rectangle())
    }
}

/// Registers the conversation push only where conversations are pushed from.
private struct ConversationDestination: ViewModifier {
    let enabled: Bool
    @Binding var openedConversation: DmSummary?

    func body(content: Content) -> some View {
        if enabled {
            content.navigationDestination(item: $openedConversation) { conversation in
                ConversationChat(conversation: conversation)
            }
        } else {
            content
        }
    }
}

/// A conversation's chat screen, and "remember this DM" with it, in one
/// place so the two cannot drift apart.
struct ConversationChat: View {
    let conversation: DmSummary

    var body: some View {
        ChatView(
            channelId: conversation.channelId,
            title: conversation.title,
            conversation: conversation
        )
        .onAppear { LastVisited.record(conversationId: conversation.channelId) }
    }
}

/// A server in the rail: the mark, then the name under it.
///
/// The name is not decoration. Monograms collide (two servers starting with the
/// same letter are the same shape), and a rail you have to hover to read is a
/// desktop pattern that a phone cannot support.
struct ServerTile: View {
    let server: Server
    /// Unread Baú posts, drawn as a lime count at the tile's corner. Zero is
    /// nothing at all.
    var bauUnread: Int = 0
    /// Unread channel messages, already resolved for the mute (`ServerUnread`).
    var unread: ServerUnread.Indicator = .none

    var body: some View {
        VStack(spacing: 7) {
            // The community's own icon when it set one; the monogram is the
            // fallback, not the feature. `Avatar` already resolves a
            // root-relative path against the API base and falls back on its own,
            // so an icon route that 404s costs nothing.
            Avatar(name: server.name, seed: server.id, size: 58, url: server.iconUrl, isServer: true)
                .overlay(alignment: .topTrailing) {
                    if let label = BauBadge.label(count: bauUnread) {
                        // Lime, the brand signal: a new Baú post is news for
                        // the whole server. The only other lime here is the
                        // "@N" of a mention, which is told apart by its glyph
                        // and its corner.
                        UnreadBadge(label: label, isMention: true)
                            .overlay(Capsule().strokeBorder(Palette.ink, lineWidth: 2))
                            .offset(x: 6, y: -4)
                            .accessibilityIdentifier("hub.server.bau.\(server.id)")
                    }
                }
                // Unread channel messages: the pill on the leading edge (the
                // web rail's), and "@N" at the foot when somebody named you.
                .overlay(alignment: .leading) {
                    if unread.showsPill {
                        Capsule()
                            .fill(Palette.paper)
                            .frame(width: 5, height: unread.mentions > 0 ? 22 : 10)
                            .offset(x: -9)
                            .accessibilityHidden(true)
                    }
                }
                .overlay(alignment: .bottomTrailing) {
                    if unread.mentions > 0 {
                        MentionPill(count: unread.mentions)
                            .overlay(Capsule().strokeBorder(Palette.ink, lineWidth: 2))
                            .offset(x: 6, y: 4)
                    }
                }

            Text(server.name)
                .font(Typography.caption)
                .foregroundStyle(Palette.paperSubtle)
                .lineLimit(2)
                .multilineTextAlignment(.center)
                .frame(width: 74)
        }
        .frame(width: 74)
    }
}

struct AddServerTile: View {
    var body: some View {
        VStack(spacing: 7) {
            Image(systemName: "plus")
                .font(.system(size: 20, weight: .semibold))
                .foregroundStyle(Palette.signal)
                .frame(width: 58, height: 58)
                .background(Circle().fill(Palette.surface))
                .overlay(
                    Circle().strokeBorder(
                        Palette.border,
                        style: StrokeStyle(lineWidth: 1, dash: [4, 4])
                    )
                )

            Text("New")
                .font(Typography.caption)
                .foregroundStyle(Palette.paperMuted)
                .frame(width: 74)
        }
        .frame(width: 74)
    }
}

struct ConversationRow: View {
    let conversation: DmSummary

    var body: some View {
        HStack(spacing: 14) {
            Avatar(
                name: conversation.participants.first?.displayName ?? "?",
                seed: conversation.channelId,
                size: 46,
                url: conversation.kind == "dm" ? conversation.participants.first?.avatarUrl : nil
            )

            VStack(alignment: .leading, spacing: 3) {
                Text(conversation.title)
                    .font(Typography.bodyMedium)
                    .foregroundStyle(Palette.paper)
                    .lineLimit(1)
                if let last = conversation.lastMessageAt {
                    Text(last, format: .relative(presentation: .named))
                        .font(Typography.caption)
                        .foregroundStyle(Palette.paperMuted)
                }
            }

            Spacer()

            if conversation.unread.count > 0 {
                UnreadBadge(count: conversation.unread.count,
                            isMention: conversation.unread.mentions > 0)
            }
        }
        .padding(14)
        .pqpSurface()
    }
}

struct UnreadBadge: View {
    let label: String
    var isMention: Bool = false

    init(count: Int, isMention: Bool = false) {
        self.label = count > 99 ? "99+" : "\(count)"
        self.isMention = isMention
    }

    /// A caller that has already decided what the badge says (the Baú's "9+").
    init(label: String, isMention: Bool = false) {
        self.label = label
        self.isMention = isMention
    }

    var body: some View {
        Text(verbatim: label)
            .font(Typography.text(12, .bold))
            .foregroundStyle(isMention ? Palette.onCount : Palette.onQuietCount)
            .padding(.horizontal, 7)
            .padding(.vertical, 3)
            .background(
                Capsule().fill(isMention ? Palette.countFill : Palette.paperMuted)
            )
    }
}

struct ProfileView: View {
    @Environment(SessionStore.self) private var session
    @State private var showingSettings = false
    /// What the menu shows and what the server last confirmed (`OwnStatusMenu`).
    @State private var statusMenuState = OwnStatusMenu()
    private var manualStatus: String { statusMenuState.shown }

    /// Only the two assertable states plus the default. `idle` is absent on
    /// purpose — it is a fact the device reports, not an opinion to pick.
    private let statusChoices: [(value: String, label: LocalizedStringKey, dot: String)] = [
        ("online", "Online", "online"),
        ("dnd", "Do not disturb", "dnd"),
        ("invisible", "Invisible", "offline"),
    ]

    var body: some View {
        ZStack {
            Palette.ink.ignoresSafeArea()

            VStack(spacing: 20) {
                if let user = session.currentUser {
                    Avatar(name: user.displayName, seed: user.id, size: 84, url: user.avatarUrl)
                        .padding(.top, 24)

                    VStack(spacing: 4) {
                        Text(user.displayName)
                            .font(Typography.title(22))
                            .foregroundStyle(Palette.paper)
                        if let tag = user.tag {
                            Text(tag)
                                .font(Typography.mono)
                                .foregroundStyle(Palette.paperMuted)
                        }
                    }

                    HStack(spacing: 10) {
                        statusMenu
                        ConnectionPill(status: session.realtimeStatus)
                    }
                }

                Spacer()

                VStack(spacing: 10) {
                    Button("Settings") { showingSettings = true }
                        .buttonStyle(PrimaryButtonStyle())
                    Button("Sign out") {
                        Task { await session.signOut() }
                    }
                    .buttonStyle(SecondaryButtonStyle())
                }
                .padding(.horizontal, Metrics.hPadding)
                .padding(.bottom, 20)
            }
        }
        .navigationTitle("You")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $showingSettings) { AccountSettingsView() }
        .task {
            statusMenuState.loaded((try? await session.api.preferences())?.status ?? "online")
        }
        // Another device of this account picked a status: follow it, unless this
        // screen has a write of its own in the air (that answer is the truth and
        // an older frame must not flick the menu back mid-choice).
        .onChange(of: session.remoteOwnStatusRevision) { _, _ in
            guard let next = session.remoteOwnStatus else { return }
            statusMenuState.remote(next)
        }
    }

    /// Sends a status and whatever was chosen meanwhile, one write at a time
    /// (`OwnStatusMenu`), then reads the server when a frame from another device
    /// arrived during them.
    private func driveStatusWrites(_ first: String) async {
        var next = OwnStatusMenu.Next.send(first)
        while true {
            switch next {
            case .send(let value):
                var ok = true
                do { _ = try await session.api.setStatus(value) } catch { ok = false }
                next = statusMenuState.completed(sent: value, ok: ok)
            case .reread:
                if let status = (try? await session.api.preferences())?.status {
                    statusMenuState.serverStatus(status)
                }
                return
            case .nothing:
                return
            }
        }
    }

    private var statusMenu: some View {
        Menu {
            ForEach(statusChoices, id: \.value) { choice in
                Button {
                    if let first = statusMenuState.choose(choice.value) {
                        Task { await driveStatusWrites(first) }
                    }
                } label: {
                    Label(choice.label, systemImage: manualStatus == choice.value ? "checkmark" : "circle")
                }
            }
        } label: {
            HStack(spacing: 6) {
                StatusDot(status: statusChoices.first { $0.value == manualStatus }?.dot)
                Text(statusChoices.first { $0.value == manualStatus }?.label ?? "Online")
                    .font(Typography.caption)
                    .foregroundStyle(Palette.paperMuted)
                Image(systemName: "chevron.up.chevron.down")
                    .font(.system(size: 9))
                    .foregroundStyle(Palette.paperMuted)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(Capsule().fill(Palette.surface))
        }
    }
}

/// How connection state is worded, in one place: the hub dock and the profile
/// pill are the same fact shown at two sizes, and they must not disagree.
enum RealtimeStatusText {
    static func label(_ status: RealtimeStatus) -> String {
        switch status {
        case .online: String(localized: "Connected")
        case .connecting: String(localized: "Connecting…")
        case .reconnecting: String(localized: "Reconnecting…")
        case .unauthorized: String(localized: "Signed out")
        case .idle: String(localized: "Offline")
        }
    }

    static func color(_ status: RealtimeStatus) -> Color {
        switch status {
        case .online: Palette.success
        case .connecting, .reconnecting: Palette.warning
        case .unauthorized, .idle: Palette.paperMuted
        }
    }
}

/// Connection state, shown as a fact rather than an alert. A chat app that
/// hides its own disconnection just looks broken.
struct ConnectionPill: View {
    let status: RealtimeStatus

    var body: some View {
        HStack(spacing: 6) {
            Circle().fill(RealtimeStatusText.color(status)).frame(width: 7, height: 7)
            Text(RealtimeStatusText.label(status))
                .font(Typography.caption)
                .foregroundStyle(Palette.paperMuted)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(Capsule().fill(Palette.surface))
        .animation(Motion.standard, value: status)
    }
}


/// A page to show in the in-app browser.
struct JamWebPage: Identifiable {
    let url: URL
    var id: String { url.absoluteString }
}
