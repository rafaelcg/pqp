import SwiftUI
import ClerkKit

@main
struct PqpApp: App {
    @State private var session = SessionStore()
    /// App-wide because a ring is not tied to a screen: `call-incoming` can
    /// arrive while the user is anywhere, and the stage has to outlive whatever
    /// they navigate to mid-call.
    @State private var call = CallModel()
    /// App-wide for the same reason the DM call is. A voice channel session
    /// owned by its screen ended the moment that screen was popped, and popping
    /// it is how you get back to the transcript.
    @State private var voice = VoiceModel()
    /// App-wide for the same reason the call is: a voice screen is popped off
    /// the navigation stack at exactly the moment the call it hosted ended, so
    /// a question owned by that screen would be destroyed before it could be
    /// asked.
    @State private var ratings = CallRatingModel()
    /// App-wide for the same reason `voice` is: hosting a watch party spans
    /// `ChatView` (before a room exists) and `VoiceView` (the full-screen
    /// cover once one does), and the busy/error state an in-flight Ir ao
    /// vivo/Encerrar carries must survive whichever of those is on top. See
    /// `WatchPartyHostController`'s own doc.
    @State private var watchPartyHost = WatchPartyHostController()
    /// The one CXProvider/CXCallController pair for the process. Registering
    /// it here, at launch, and not lazily on the first call is what lets a
    /// cold-launched app still answer a call CallKit is already presenting.
    /// See `docs/IOS_CALLKIT.md`.
    @State private var callKit = CallKitCoordinator()
    /// The one voice-note player. App-wide so a note keeps playing as the person
    /// moves between screens, and so there is never a second voice under it.
    @State private var notePlayer = VoiceNotePlayer()
    /// The only object iOS will hand an APNs device token to. SwiftUI owns its
    /// lifetime; `RootView` attaches the session to it.
    @UIApplicationDelegateAdaptor(PushDelegate.self) private var push

    /// Non-nil only when a publishable key is configured. Held so it can be put
    /// into the SwiftUI environment, which Clerk's own views require.
    private let clerk: Clerk?

    init() {
        LookChrome.follow()
        // Must happen before anything touches `Clerk.shared`, which asserts in
        // debug builds if it is unconfigured. With no key the app runs on the
        // dev bypass and Clerk is never consulted.
        if let key = AppConfig.clerkPublishableKey {
            clerk = Clerk.configure(publishableKey: key)
        } else {
            clerk = nil
        }
    }

    var body: some Scene {
        WindowGroup {
            RootView(push: push, callKit: callKit)
                .environment(session)
                .environment(call)
                .environment(voice)
                .environment(ratings)
                .environment(watchPartyHost)
                .environment(notePlayer)
                // Clerk's views read `@Environment(Clerk.self)`. Configuring is
                // not enough — without this injection, presenting `AuthView`
                // traps inside SwiftUI's environment lookup with a stack that
                // never mentions Clerk at all.
                .modifier(ClerkEnvironment(clerk: clerk))
                .appLookRoot()
                .tint(Palette.signal)
        }
    }
}

/// Injects Clerk only when it exists.
///
/// A modifier rather than an `if` around the view, so both branches stay the
/// same view identity — branching in the body would tear down and rebuild the
/// whole tree when the key is present.
private struct ClerkEnvironment: ViewModifier {
    let clerk: Clerk?

    func body(content: Content) -> some View {
        if let clerk {
            content.environment(clerk)
        } else {
            content
        }
    }
}

/// Decides what the app shows at the top level.
///
/// Kept deliberately thin: the transition between onboarding and the app is
/// the first animation anyone sees, and it is easier to keep it honest when
/// exactly one view owns it.
struct RootView: View {
    @Environment(SessionStore.self) private var session
    @Environment(CallModel.self) private var call
    @Environment(VoiceModel.self) private var voice
    @Environment(CallRatingModel.self) private var ratings
    @Environment(VoiceNotePlayer.self) private var notePlayer
    @Environment(\.scenePhase) private var scenePhase

    let push: PushDelegate
    /// Not `@Observable`, so it travels as a plain stored value rather than
    /// through `.environment`, the same reason `push` does.
    let callKit: CallKitCoordinator

    /// Whether the server can send native pushes at all. Nil until asked — the
    /// explainer must not flash on screen and then vanish because the answer
    /// came back "no APNs key configured".
    @State private var serverSupportsApns: Bool?
    @State private var showingPushExplainer = false
    /// Shared by the welcome's big mark and the wizard's small one, so the
    /// hand-off between them is one mark moving, not two views swapping.
    @Namespace private var brand

    var body: some View {
        @Bindable var call = call

        return ZStack {
            Palette.ink.ignoresSafeArea()

            switch session.phase {
            case .loading:
                SplashView(unreachable: session.launchUnreachable) { session.retryLaunch() }
                    .transition(.opacity)
            case .onboarding:
                OnboardingView(brand: brand)
                    .transition(.opacity)
            case .blocked:
                AgeBlockedView()
                    .transition(.opacity)
            // ONE case for both, on purpose: the age gate and the rest of the
            // wizard are one shell, and keeping them in the same branch is what
            // keeps that shell (and its dots and mark) the same view when the
            // gate passes, instead of tearing it down and building it again.
            case .ageGate, .ready:
                ZStack {
                    if session.phase == .ready {
                        HomeView()
                            .transition(.asymmetric(
                                insertion: .opacity.combined(with: .scale(scale: 0.98)),
                                removal: .opacity
                            ))
                    }
                    if let run = session.firstRun {
                        FirstRunFlowView(run: run, brand: brand)
                            .pinnedDark()
                            .transition(.asymmetric(
                                insertion: .opacity,
                                removal: .opacity.combined(with: .scale(scale: 1.03))
                            ))
                            .zIndex(1)
                    }
                }
                .animation(Motion.gentle, value: session.firstRun == nil)
            }
        }
        // The ring floats above whatever is on screen. Only ever while signed
        // in — a call cannot reach an account that is not authenticated.
        .overlay(alignment: .top) {
            if session.phase == .ready, let incoming = call.bannerRing {
                IncomingCallBanner(incoming: incoming)
                    .transition(.move(edge: .top).combined(with: .opacity))
            }
        }
        .animation(Motion.standard, value: call.bannerRing)
        // "How was that call?", from the root for the same reason the stage is:
        // the call may have ended by walking out of a voice channel, which pops
        // the screen that hosted it. Bottom-aligned so it does not collide with
        // an incoming ring, which owns the top.
        .overlay(alignment: .bottom) {
            if session.phase == .ready, let pending = ratings.pending {
                CallRatingPrompt(call: pending, api: session.api) {
                    ratings.dismiss()
                }
                // Clear of the bottom chrome rather than on top of it. At 24
                // the card landed exactly over the hub's profile pill and
                // friends button, which then peeked out from underneath and
                // read as a rendering fault. This puts it above the dock here
                // and above the composer on a chat screen, which are the two
                // things that live at the bottom of this app.
                .padding(.bottom, 76)
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(Motion.standard, value: ratings.pending)
        // A collapsed voice channel keeps a strip at the bottom of every
        // screen, the transcript included, so leaving it to look at something
        // else does not mean losing the room. One banner from the root rather
        // than one per screen: the first cut also drew one on the transcript,
        // and the two were on screen together.
        .overlay(alignment: .bottom) {
            if session.phase == .ready, voice.isLive, voice.isCollapsed, ratings.pending == nil {
                VoiceCollapsedBanner()
                    .padding(.horizontal, Metrics.hPadding)
                    .padding(.bottom, 76)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(Motion.standard, value: voice.isCollapsed)
        .animation(Motion.standard, value: voice.isLive)
        // Landscape is unlocked only while a shared screen is fullscreen
        // (`ScreenShareFullscreenView`), and that view hands the unlock back
        // when it goes. This is the net under it: with no screen being shared
        // anywhere, nothing can be fullscreen, so whatever claim is still
        // standing (the room or the call ended and the cover went down with
        // its presenter) is dropped and the app goes back to portrait.
        .onChange(of: voice.remoteScreen == nil && call.remoteScreen == nil) { _, none in
            if none { WatchOrientation.releaseAllScreenShares() }
        }
        // The same net for the call stage's own claim (`CallStageView`): the
        // cover can go down with the call rather than through a dismiss.
        .onChange(of: call.phase.isLive && !call.isCollapsed) { _, shown in
            if !shown { WatchOrientation.setCallStage(false) }
        }
        // Presented from the root rather than from the chat screen: a call
        // answered from the servers tab has to have somewhere to appear, and
        // collapsing it must not depend on which screen started it.
        .fullScreenCover(isPresented: Binding(
            get: { call.phase.isLive && !call.isCollapsed },
            // The only way this cover dismisses itself is the swipe/back path,
            // which means "let me read something", not "hang up".
            set: { if !$0 { call.isCollapsed = true } }
        )) {
            CallStageView()
        }
        // The voice channel stage, from the root for the same reason. Its own
        // cover rather than a branch inside the call's: the two are different
        // models with different lifetimes, and a DM ring can arrive mid-room.
        .fullScreenCover(isPresented: Binding(
            get: { voice.isLive && !voice.isCollapsed && voice.channel != nil },
            // Swipe-down means "let me read something", not "hang up".
            set: { if !$0 { voice.isCollapsed = true } }
        )) {
            if let channel = voice.channel {
                NavigationStack { VoiceView(channel: channel) }
                    .preferredColorScheme(LookStore.shared.colorScheme)
                    .tint(Palette.signal)
            }
        }
        // The pre-permission explainer. A sheet from the root rather than from
        // the hub because it is about the app, not about a screen — and because
        // the hub is not always what `.ready` lands on (a restored channel is).
        .sheet(isPresented: $showingPushExplainer) {
            PushExplainerView { allow in
                showingPushExplainer = false
                guard allow else {
                    // "Not now" still counts as asked. Offering again on the
                    // next launch is how an app teaches people to dismiss it
                    // reflexively, and the system dialog only ever appears once.
                    PushPermission.markAsked()
                    return
                }
                Task { await push.requestAuthorization() }
            }
            .presentationBackground(Palette.ink)
        }
        .animation(Motion.gentle, value: session.phase)
        // The look is on the account, so it follows whatever last read the
        // account: the launch, a save in Settings, the refresh below.
        .onChange(
            of: LookStore.setting(phase: session.phase, preferences: session.currentUser?.preferences),
            initial: true
        ) { _, next in
            if let next { LookStore.shared.apply(next) }
        }
        // Before `restore`, so a notification tap that launched the app has
        // somewhere to deliver its target as soon as the session exists.
        .task { push.attach(session: session) }
        .task { await session.restore() }
        .task { call.attach(session: session, ratings: ratings, callKit: callKit) }
        .task { voice.attachCallKit(callKit) }
        // The player reports listens and refreshes expired links through the
        // session, so it is wired where the session is, not by whichever chat
        // screen happens to open first.
        .task { notePlayer.configure(session: session) }
        #if DEBUG
        // Only ever fires under a launch argument. See
        // `CallRatingModel.offerSyntheticCallIfRequested`.
        .onChange(of: session.phase) { _, phase in
            if phase == .ready { ratings.offerSyntheticCallIfRequested() }
        }
        #endif
        // Deep links. `onOpenURL` covers the custom scheme and a universal link
        // that arrives while the app is running; `onContinueUserActivity` is the
        // universal-link path on a cold launch, which does NOT come through
        // `onOpenURL`. Both are needed — shipping only the first is why "the
        // link works, but only the second time" is such a common bug.
        // A tap on a link in a message: a Baú post of this instance opens in
        // the Baú, everything else goes where the system sends it.
        .environment(\.openURL, OpenURLAction { url in
            guard let target = BauShare.inAppTarget(for: url) else { return .systemAction }
            session.requestNavigation(target)
            return .handled
        })
        .onOpenURL { url in
            guard let target = DeepLink.target(url: url) else { return }
            session.requestNavigation(target)
        }
        .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
            guard let url = activity.webpageURL,
                  let target = DeepLink.target(url: url) else { return }
            session.requestNavigation(target)
        }
        // Idle is reported on transitions only, exactly as `set-idle` is
        // specified. Backgrounding is the phone's version of walking away.
        .onChange(of: scenePhase) { _, phase in
            session.reportIdle(phase == .background)
            if phase == .active { session.retryLaunch() }
            // The realtime heartbeat pauses while suspended — pinging a socket
            // the OS killed during sleep crashed inside CFNetwork on wake.
            Task { [call, voice] in
                await session.realtime.appStateChanged(active: phase == .active) {
                    call.phase.isLive || voice.holdsSeat
                }
            }
            // Preferences have no socket frame, so a look chosen on the web is
            // picked up when the phone comes back to the front.
            if phase == .active, session.phase == .ready {
                Task { await session.refreshCurrentUser() }
            }
        }
        // Notifications are set up on arrival at `.ready` and nowhere earlier:
        // `/api/push/config` needs a token, and asking for permission before
        // somebody has seen the product is the prompt everybody declines.
        //
        // Not while the first-run wizard is up either: a permission sheet over
        // "How should people see you?" is two questions at once. It waits for
        // the wizard to close, and for the arrival moment to have been seen.
        .onChange(of: session.phase) { _, phase in
            guard phase == .ready, session.firstRun == nil else { return }
            Task { await setUpNotifications() }
        }
        .onChange(of: session.firstRun == nil) { _, closed in
            guard closed, session.phase == .ready else { return }
            Task {
                try? await Task.sleep(for: .seconds(3))
                await setUpNotifications()
            }
        }
        // Encaminhado, with a "Ver" that opens the first place it went.
        .overlay(alignment: .top) { ForwardToastLayer() }
        // The invitee's arrival: confetti and "You're in {server}" over the room
        // they just walked into. The organizer had theirs on the ready step.
        .overlay(alignment: .top) {
            if session.phase == .ready, let celebration = session.arrivalCelebration {
                if session.invitedCallId != nil {
                    // The call's own strip says where they are and what to do.
                    ArrivalConfetti().zIndex(2)
                } else {
                    ArrivalToast(celebration: celebration) {
                        withAnimation(Motion.standard) { session.arrivalCelebration = nil }
                    }
                    .transition(.opacity)
                    .zIndex(2)
                }
            }
        }
    }

    /// Two things, in this order: re-register a device token if permission is
    /// already held (tokens rotate between launches, so this is not optional),
    /// and offer the explainer to somebody who has never been asked.
    private func setUpNotifications() async {
        // `??` cannot take an async right-hand side — its default is an
        // autoclosure, which is not a concurrent context.
        let supported: Bool
        if let known = serverSupportsApns {
            supported = known
        } else {
            supported = (try? await session.api.pushConfig())?.apns ?? false
        }
        serverSupportsApns = supported
        guard supported else { return }
        await push.registerIfAlreadyAuthorized()
        if PushPermission.shouldOfferExplainer(
            phase: session.phase,
            serverSupportsApns: supported,
            hasAsked: PushPermission.hasAsked()
        ) {
            showingPushExplainer = true
        }
    }
}

/// Why this app would like to send notifications, said before iOS asks.
///
/// The system dialog appears once per install and a refusal is permanent, so the
/// only chance to explain is beforehand. It says what will actually arrive —
/// which is not "everything": the server only ever pushes a DM, a mention, a
/// reply or a ring, and only when nothing is connected. That is a promise worth
/// making out loud, because it is the reason to say yes.
struct PushExplainerView: View {
    let decide: (Bool) -> Void

    var body: some View {
        ZStack {
            Palette.ink.ignoresSafeArea()

            VStack(spacing: 0) {
                Spacer(minLength: 0)

                SpeechMark(size: 56)
                    .padding(.bottom, 26)

                Text("Know when someone needs you")
                    .font(Typography.display(26))
                    .foregroundStyle(Palette.paper)
                    .multilineTextAlignment(.center)

                Text("pqp can buzz your phone for direct messages, mentions, replies and incoming calls, and only those, only when you're not already online somewhere. No badges for every message in every channel.")
                    .font(Typography.body)
                    .foregroundStyle(Palette.paperMuted)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: 330)
                    .padding(.top, 12)

                Text("By default a notification doesn't say who messaged you or what they said. You can change that in Settings.")
                    .font(Typography.caption)
                    .foregroundStyle(Palette.paperSubtle)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: 330)
                    .padding(.top, 16)

                Spacer(minLength: 0)

                VStack(spacing: 12) {
                    Button("Turn on notifications") { decide(true) }
                        .buttonStyle(PrimaryButtonStyle())
                        .accessibilityIdentifier("push.allow")

                    Button("Not now") { decide(false) }
                        .font(Typography.callout)
                        .foregroundStyle(Palette.paperMuted)
                        .accessibilityIdentifier("push.decline")
                }
                .padding(.horizontal, Metrics.hPadding)
                .padding(.bottom, 24)
            }
            .padding(.top, 32)
        }
    }
}

/// The first frame. Matches the launch screen's colour exactly so the handoff
/// from the static launch image is invisible.
struct SplashView: View {
    /// The server cannot be reached, so who this is cannot be confirmed yet.
    /// Says so, instead of asking a signed-in person to sign in again.
    var unreachable = false
    var onRetry: () -> Void = {}
    @State private var appeared = false

    var body: some View {
        VStack(spacing: 18) {
            SpeechMark(size: 76)
                .scaleEffect(appeared ? 1 : 0.86)
                .opacity(appeared ? 1 : 0)

            Text("pqp")
                .font(Typography.display(30))
                .foregroundStyle(Palette.paper)
                .opacity(appeared ? 1 : 0)
        }
        // An overlay, so the mark does not move when it appears.
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .overlay(alignment: .bottom) {
            if unreachable {
                VStack(spacing: 14) {
                    Text("Couldn't reach pqp. Check your connection.")
                        .font(FirstRunType.callout)
                        .foregroundStyle(Palette.paperMuted)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("splash.unreachable")
                    Button("Try again", action: onRetry)
                        .buttonStyle(SecondaryButtonStyle())
                        .accessibilityIdentifier("splash.retry")
                }
                .padding(.horizontal, 28)
                .padding(.bottom, 24)
                .transition(.opacity)
            }
        }
        .animation(Motion.gentle, value: unreachable)
        .onAppear {
            withAnimation(Motion.gentle) { appeared = true }
        }
    }
}
