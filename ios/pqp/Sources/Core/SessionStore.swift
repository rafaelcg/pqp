import Foundation
import Observation
import UIKit
import ClerkKit
import Network
import os

enum SessionPhase: Equatable, Sendable {
    case loading
    case onboarding
    /// Signed in, but the server refuses every route until a date of birth is
    /// declared (`GET /api/me` → `ageGate: "pending"`). The realtime socket is
    /// not even opened in this phase — the server would close it with 4401.
    case ageGate
    /// Declared under 18. Terminal: one attempt, no self-serve way out.
    case blocked
    case ready

    /// Signed in as somebody, whatever the gate says. These are the phases a
    /// dead session has to be torn down from; `.loading` and `.onboarding` have
    /// no account to lose.
    var hasAccount: Bool {
        switch self {
        case .ageGate, .blocked, .ready: true
        case .loading, .onboarding: false
        }
    }
}

/// Owns identity and the two clients, and is the single thing views observe for
/// "am I signed in".
///
/// `@MainActor` on the whole type rather than sprinkled per property: every
/// mutation here drives SwiftUI, and Swift 6 strict concurrency turns the
/// alternative into a pile of hops that are easy to get subtly wrong.
struct DeadlineExceeded: Error {}

/// Runs `work`, or throws `DeadlineExceeded` if it outlives `seconds`.
///
/// A plain `Task.sleep` race rather than anything clever: whichever finishes
/// first wins and the loser is cancelled.
func withDeadline<T: Sendable>(
    seconds: Double,
    _ work: @escaping @Sendable () async throws -> T
) async throws -> T {
    try await withThrowingTaskGroup(of: T.self) { group in
        group.addTask { try await work() }
        group.addTask {
            try await Task.sleep(for: .seconds(seconds))
            throw DeadlineExceeded()
        }
        guard let first = try await group.next() else {
            throw DeadlineExceeded()
        }
        group.cancelAll()
        return first
    }
}

/// Which saved account a launch may open as while the server is asked.
enum SavedLaunch {
    static func isPastGate(_ user: CurrentUser) -> Bool {
        user.ageGate == nil || user.ageGate == "passed"
    }

    static func mayOpen(as saved: CurrentUser, signedInAs clerkId: String?) -> Bool {
        isPastGate(saved)
            && !(saved.preferences?.onboardedAt ?? "").isEmpty
            && saved.clerkId == clerkId
    }
}

@MainActor
@Observable
final class SessionStore {
    private(set) var phase: SessionPhase = .loading
    private(set) var currentUser: CurrentUser?
    private(set) var realtimeStatus: RealtimeStatus = .idle
    private(set) var lastError: String?

    /// Who this account has blocked, applied to every list the moment a block is
    /// made. See `BlockedUsers`.
    let blocked = BlockedUsers()

    /// The one calm sentence the sign-in screen shows after a session ended
    /// under the person ("Your session expired. Sign in again."). Separate from
    /// `lastError`, which is a failure they caused and is drawn as one. Set by
    /// `handleSessionExpired`, cleared by the next sign-in.
    private(set) var sessionNotice: String?

    /// Where a link, or a tapped notification, is asking to go.
    ///
    /// Owned here rather than in a view because the two things that produce one
    /// are both outside the view tree: `PushDelegate` (a notification tap, which
    /// can arrive before any view exists) and `PqpApp`'s `onOpenURL`. `HomeView`
    /// watches it and calls `navigationHandled()`.
    private(set) var navigationRequest: DeepLinkTarget?

    /// Something to tell the user about a link that did not work out — the
    /// server's own refusal sentence, verbatim. Cleared by whoever shows it.
    var linkError: String?
    /// A title for that sentence when "Can't open that link" is not the right
    /// one, and a page that OPENS it ("Abrir no site"): a public jam the phone
    /// has no screen for is a web page, so the alert offers it next to OK.
    var linkTitle: String?
    var linkWebURL: URL?

    /// Clears the alert's sentence and everything that rides with it.
    func clearLinkError() {
        linkError = nil
        linkTitle = nil
        linkWebURL = nil
    }

    /// The first-run wizard while it is up, nil otherwise. Created when an
    /// account lands on the age gate or, past it, when `Onboarding.shouldRun`
    /// says it has never answered. `RootView` draws it over the app.
    private(set) var firstRun: FirstRunSession?

    /// The invite stashed for after sign-in, observable so the welcome screen
    /// can turn into "You're invited to {server}" the moment a link lands,
    /// including one tapped while that screen is already up.
    private(set) var pendingInviteCode: String? = PendingInvite.peek()

    /// The invitee's arrival moment, shown once as the wizard hands over the
    /// room. Cleared by the view that shows it.
    var arrivalCelebration: ArrivalCelebration?

    /// The voice channel an invite was made in, while its offer stands: that
    /// channel's screen says who is inside (`InvitedCallSlot`). Set by the
    /// shell when it opens the screen, cleared by joining or by the X.
    var invitedCallId: String?

    /// The celebration goes with it (and goes first): the strip was its
    /// greeting, so the arrival toast must not follow.
    func clearInvitedCall() {
        arrivalCelebration = nil
        invitedCallId = nil
    }

    /// "Encaminhado, Ver": set by the forward picker when it closes on a
    /// success, drawn at the app root so it outlives the sheet that made it.
    var forwardToast: ForwardToast?

    /// Unread channel messages per server, for the hub's tiles and rows
    /// (`ServerUnread`). Written by the hub (a hydration pass, live frames for
    /// servers that are not open) and by the open server's own channel list,
    /// which is the authority while it is on screen. A server with nothing
    /// unread is absent.
    var serverUnread: [String: ServerUnreadTotals] = [:]

    /// Servers this account was removed from (or that were deleted) since launch,
    /// with why. A screen of such a server watches `removedRevision` and
    /// closes itself; the hub drops the tile.
    private(set) var removedServers: [String: ServerRemovedReason] = [:]
    private(set) var removedRevision = 0
    /// The revision each removal happened at, so a server list read that began
    /// before it is known to be stale (`reconcileFetched`).
    @ObservationIgnored private var removedAt: [String: Int] = [:]

    /// A server list as the API just answered it, reconciled with the removals
    /// this session has seen. `startedAt` is `removedRevision` when the read
    /// BEGAN: a server removed after that is still in the answer, which is older
    /// than the frame, so it is dropped. A server removed before it that the
    /// answer still lists was joined again, and its marker is forgotten (a stale
    /// one would close the screens of a server the person is back in).
    func reconcileFetched<S: Identifiable>(_ fetched: [S], startedAt revision: Int) -> [S]
    where S.ID == String {
        fetched.filter { server in
            guard let at = removedAt[server.id] else { return true }
            if at > revision { return false }
            removedServers.removeValue(forKey: server.id)
            removedAt.removeValue(forKey: server.id)
            return true
        }
    }

    /// The status another device of this account just chose, raw. The Tu screen
    /// adopts it (`ProfileView`) on every frame, even a repeat of the same value
    /// (`remoteOwnStatusRevision`); nil until a frame arrives.
    private(set) var remoteOwnStatus: String?
    private(set) var remoteOwnStatusRevision = 0

    /// The server whose channel list is on screen, so the hub does not count a
    /// frame the list is already counting.
    var openedServerId: String?

    /// Bumped on sign-out: a hydration read still in flight for the previous
    /// account checks it before writing (`HomeModel.readUnread`).
    @ObservationIgnored private(set) var unreadEpoch = 0

    /// Which server lists have published their own totals, in order, so a hub
    /// read that began BEFORE a list published is known to be older than it
    /// (`HomeModel.applyUnread`), even after the list has closed.
    @ObservationIgnored private var listSeq = 0
    @ObservationIgnored private var listPublishedAt: [String: Int] = [:]
    var listPublishCount: Int { listSeq }
    func listPublished(_ serverId: String, since seq: Int) -> Bool { (listPublishedAt[serverId] ?? 0) > seq }
    func noteServerUnreadFromList(_ serverId: String, _ totals: ServerUnreadTotals) {
        listSeq += 1
        listPublishedAt[serverId] = listSeq
        noteServerUnread(serverId, totals)
    }

    /// One server's totals, written whole. Absent at zero, and equal writes are
    /// dropped so the hub does not redraw for nothing.
    func noteServerUnread(_ serverId: String, _ totals: ServerUnreadTotals) {
        let next: ServerUnreadTotals? = totals.isUnread ? totals : nil
        if serverUnread[serverId] != next { serverUnread[serverId] = next }
    }

    /// Whether this launch walked the account through the age gate, which is
    /// what marks a brand-new account (see `Onboarding.shouldRun`).
    private var answeredAgeGateThisLaunch = false

    /// Whether the age gate says the date back before sending it, from the
    /// `/api/me` that sent the phase there (`age_gate_readback`). Off until a
    /// pending account is routed: see `AgeGate.readbackEnabled`.
    private(set) var ageGateReadback = false

    /// The account's settings, as the server last stated them.
    ///
    /// COMPUTED off `currentUser` rather than stored beside it, so there is
    /// nothing to keep in step: every path that identifies the account
    /// (`restore`, `adoptExistingSession`, `signIn`, `refreshCurrentUser`)
    /// already re-reads `/api/me`, and `/api/me` has always carried the
    /// preferences blob. A second stored copy would be a second thing to
    /// forget to refresh, which is how `muteOnJoin` came to be written by
    /// Settings and read by nobody.
    ///
    /// Defaults rather than an optional: a preference nobody has set is the
    /// default, and every reader would otherwise write that coalescing itself.
    var preferences: UserPreferences { currentUser?.preferences ?? UserPreferences() }

    /// Write preferences back, and hold what the server actually stored.
    ///
    /// The response is what lands in `currentUser`, not the value that was
    /// sent: the server merges one level deep, so what comes back can carry
    /// keys this client never modelled. Trusting the local value would drop
    /// them from the next save.
    @discardableResult
    func savePreferences(_ next: UserPreferences) async throws -> UserPreferences {
        let saved = try await api.updatePreferences(next)
        currentUser?.preferences = saved
        return saved
    }

    /// Writes the look or its brightness and holds what the server stored, which
    /// is what paints it (`LookStore.setting`).
    func saveLook(appearance: String? = nil, theme: String? = nil) async throws {
        let accountId = currentUser?.id
        let saved = try await api.setLook(appearance: appearance, theme: theme)
        guard currentUser?.id == accountId else { return }
        // Only what this wrote: another save may have landed in the meantime,
        // and this answer can be older than that one.
        var held = preferences
        if appearance != nil { held.appearance = saved.appearance }
        if theme != nil { held.theme = saved.theme }
        currentUser?.preferences = held
        looksSaved += 1
    }

    /// How many look saves have landed, so a read that began before one knows
    /// its look is out of date.
    @ObservationIgnored private var looksSaved = 0
    @ObservationIgnored private var refreshesStarted = 0
    @ObservationIgnored private var newestRefreshLanded = 0

    /// The channel a `ChatModel` currently has open, or nil.
    ///
    /// Reported by `ChatModel.open`/`close` — the model is the only thing that
    /// knows, and its own `channelId` is private. This exists for exactly one
    /// consumer: `PushPresentation.shouldInterrupt`, which uses it to not draw
    /// a banner over the conversation it is announcing.
    private(set) var visibleChannelId: String?

    private let tokenProvider: any TokenProviding
    let authMode: AuthMode

    // Stored, not lazy: @Observable rewrites stored properties into computed
    // ones, and `lazy` is illegal on those.
    let api: APIClient
    let realtime: RealtimeClient
    /// Who is in every voice room this account can see, for the channel list.
    /// Fed from the socket for the whole session; see `VoiceOccupancyStore`.
    let voiceOccupancy = VoiceOccupancyStore()
    /// Live activities (the web's "apps") per channel, and the one this phone is
    /// seated in. Fed from the socket for the whole session; see `AppsStore`.
    /// Inert on a server whose `apps` flag is off.
    let apps = AppsStore()
    /// What is waiting for this account on public jams: the starter's inbox of
    /// outside takes and the take notices. Fed from the socket for the whole
    /// session; see `JamPublicStore`. Inert while public jam is off.
    let jamPublic = JamPublicStore()
    /// Messages on their way out. On the session, so that closing a channel
    /// does not lose what the server has not answered for yet; see `Outbox`.
    @ObservationIgnored private(set) var outbox: Outbox!
    /// Stories being posted in the background: the composer hands a story over
    /// and closes, so the post has to outlive the screen that started it.
    let storyPosts: StoryPostQueue

    convenience init() {
        let mode = AppConfig.authMode
        let provider: any TokenProviding = switch mode {
        case .clerk: ClerkTokenProvider()
        case .devBypass: DevTokenProvider()
        }
        self.init(
            authMode: mode,
            tokenProvider: provider,
            api: APIClient(tokenProvider: provider)
        )
    }

    /// The seam tests use to hand in an `APIClient` aimed at a stub.
    init(authMode mode: AuthMode, tokenProvider provider: any TokenProviding, api client: APIClient) {
        authMode = mode
        tokenProvider = provider
        api = client
        realtime = RealtimeClient(tokenProvider: provider)
        storyPosts = StoryPostQueue(backend: LiveStoryPostBackend(api: client))
        jamPublic.attach(api: client)
        UnsentMedia.dropAll()
        outbox = Outbox(
            currentUserId: { [weak self] in
                guard let self, self.phase.hasAccount else { return nil }
                return self.currentUser?.id
            },
            appIsActive: { UIApplication.shared.applicationState == .active },
            write: { [realtime] in await realtime.sendMessage($0) }
        )
        // ONE door for a dead session: any authenticated call that is refused
        // with a 401 lands in `handleSessionExpired`, so no screen has to
        // notice for itself (it used to be every screen, which is how a dead
        // session left the app "signed in" behind a pile of alerts).
        Task { [weak self] in await self?.installUnauthorizedHandler() }
    }

    /// Idempotent. Also awaited by `restore`, so the door is certainly open
    /// before the first request that could need it.
    func installUnauthorizedHandler() async {
        await api.setUnauthorizedHandler { [weak self] in
            await self?.handleSessionExpired()
        }
    }

    /// Whether Clerk currently holds a session. Meaningless under the bypass,
    /// where there is nothing to hold.
    ///
    /// A session Clerk still holds but has ended (replaced by a sign-in on
    /// another device under single session mode, expired, revoked) is NOT a
    /// session: it keeps `Clerk.shared.session` non-nil, which is how the app
    /// used to believe it was signed in.
    var hasClerkSession: Bool {
        guard authMode == .clerk, let session = Clerk.shared.session else { return false }
        return !ClerkSessionEnd.isOver(session.status)
    }

    private var eventTask: Task<Void, Never>?

    /// Whoever wants to react to realtime events registers here. A single
    /// fan-out point means the socket is consumed once no matter how many
    /// screens are alive.
    var eventHandlers: [String: @MainActor (RealtimeEvent) -> Void] = [:]

    /// Bumped when a reply to a story went out, so the hub re-reads its
    /// conversations: the DM it opened is not announced to the one who sent it.
    var storyReplyRevision = 0

    /// Whether the intro has ever been completed on this device.
    ///
    /// Separate from "is there a session". A restorable session does not mean
    /// the person has seen the product explained — and with the dev bypass a
    /// session always restores, which would otherwise make onboarding
    /// unreachable and therefore untested.
    private static let onboardedKey = "pqp.hasCompletedOnboarding"

    private var hasOnboarded: Bool {
        get { UserDefaults.standard.bool(forKey: Self.onboardedKey) }
        set { UserDefaults.standard.set(newValue, forKey: Self.onboardedKey) }
    }

    func restore() async {
        guard phase == .loading else { return }
        // Before any early return: a fresh install signs in later, and that
        // session can be replaced too.
        await installUnauthorizedHandler()
        startWatchingClerk()
        guard hasOnboarded else {
            phase = .onboarding
            return
        }
        // Clerk restores its own session from the keychain; without a session
        // there is no token to send and `/api/me` would just 401.
        if authMode == .clerk, !hasClerkSession {
            if Clerk.shared.session != nil {
                // Held but over (see `hasClerkSession`): clear it so the
                // sign-in sheet does not refuse with "already signed in", and
                // say what happened once.
                await purgeClerkSessionLocally()
                sessionNotice = Self.sessionExpiredMessage
            }
            phase = .onboarding
            return
        }
        if let saved = await savedAccount() {
            await open(from: saved)
            return
        }
        // Not being able to ask is not an answer. A person with a session waits
        // here, told why, until the server says who they are: the sign-in
        // screen is for somebody who has to sign in.
        var attempt = 0
        while phase == .loading, !Task.isCancelled {
            switch await askWhoThisIs() {
            case .known(let user):
                stopWaitingForServer()
                await route(user)
            case .sessionOver:
                // A Clerk session that cannot produce a working token is dead
                // weight: it blocks the sign-in sheet ("you're already signed
                // in") while the API refuses it — a deadlock the user cannot
                // escape. The concrete way this happens: a keychain session
                // minted against a different Clerk instance (a dev build's
                // pk_test surviving into a pk_live build). Purge it so the
                // next tap starts clean, and say so without alarm.
                stopWaitingForServer()
                await purgeClerkSessionLocally()
                sessionNotice = Self.sessionExpiredMessage
                phase = .onboarding
            case .refused(let message):
                stopWaitingForServer()
                lastError = message
                phase = .onboarding
            case .unreachable:
                await waitForServer(attempt: attempt)
                attempt += 1
            }
        }
    }

    // MARK: - A launch that cannot reach the server

    private enum LaunchAnswer {
        case known(CurrentUser)
        /// Even a freshly refreshed token is refused, or there is none.
        case sessionOver
        /// The server answered, and it was neither a person nor "try later".
        case refused(String?)
        case unreachable
    }

    private func askWhoThisIs() async -> LaunchAnswer {
        do {
            // Hard deadline: anything that can hang here would strand the app
            // on a logo, which is exactly what shipped once already.
            return .known(try await withDeadline(seconds: 12) {
                try await self.api.currentUser()
            })
        } catch APIError.unauthorized {
            // Offline, Clerk hands out no token and the request goes without
            // one, so a 401 can also be a phone whose connection is coming
            // back. Same question `handleSessionExpired` asks: only a session
            // that is really over ends here.
            return await api.probeSession() == .dead ? .sessionOver : .unreachable
        } catch is DeadlineExceeded {
            return .unreachable
        } catch let error as APIError where Self.isTransient(error) {
            return .unreachable
        } catch {
            return .refused(error.userFacingMessage)
        }
    }

    /// The splash is up and the server cannot be reached: it says so and offers
    /// a retry (`SplashView`), while `restore` keeps asking by itself.
    private(set) var launchUnreachable = false
    @ObservationIgnored private var launchWait: Task<Void, Never>?
    @ObservationIgnored private var launchPath: NWPathMonitor?

    private func waitForServer(attempt: Int) async {
        launchUnreachable = true
        watchForNetwork()
        // Spread out, so a server coming back is not met by everybody at once.
        let seconds = min(pow(2, Double(attempt)), 15) * Double.random(in: 0.8...1.2)
        let wait = Task { _ = try? await Task.sleep(for: .seconds(seconds)) }
        launchWait = wait
        await withTaskCancellationHandler { await wait.value } onCancel: { wait.cancel() }
        launchWait = nil
    }

    /// Ask now instead of at the next try: the button, the app coming to the
    /// front, the network coming back. Does nothing while a request is out.
    func retryLaunch() {
        launchWait?.cancel()
    }

    private func watchForNetwork() {
        guard launchPath == nil else { return }
        let monitor = NWPathMonitor()
        launchPath = monitor
        // The first report is the state it starts in, not a change.
        let wasUp = OSAllocatedUnfairLock<Bool?>(initialState: nil)
        monitor.pathUpdateHandler = { [weak self] path in
            let up = path.status == .satisfied
            let before = wasUp.withLock { held in
                defer { held = up }
                return held
            }
            guard up, before == false else { return }
            Task { @MainActor in self?.retryLaunch() }
        }
        monitor.start(queue: .global(qos: .utility))
    }

    private func stopWaitingForServer() {
        launchUnreachable = false
        launchPath?.cancel()
        launchPath = nil
    }

    /// True from a launch drawn from the phone's own copy until the server has
    /// answered for the account. See `open(from:)`.
    private(set) var openedFromSaved = false

    /// The account this phone may open as before the server answers, or nil.
    ///
    /// Only one the server let in last time, past the age gate and the wizard,
    /// and only for the person the sign-in on this phone still belongs to.
    private func savedAccount() async -> CurrentUser? {
        guard let saved = await api.savedAccount(),
              SavedLaunch.mayOpen(
                as: saved,
                signedInAs: authMode == .clerk ? Clerk.shared.user?.id : saved.clerkId
              )
        else { return nil }
        return saved
    }

    /// Opens the app on what the phone already holds and asks the server
    /// beside it, instead of keeping the splash up for the answer. The answer
    /// decides: a dead session is signed out, an age gate takes the screen, and
    /// no connection leaves the saved copy up until there is one.
    private func open(from saved: CurrentUser) async {
        currentUser = saved
        openedFromSaved = true
        storyPosts.restore(userId: saved.id)
        phase = .ready
        // Beside, not before: opening a socket waits for a token and for the
        // connection, and with no connection that never ends.
        Task { await startRealtime() }
        blocked.startLoading(using: api)
        var delay = 1.0
        while openedFromSaved, phase == .ready, currentUser?.id == saved.id {
            do {
                let user = try await api.currentUser()
                guard phase == .ready, currentUser?.id == saved.id else { break }
                openedFromSaved = false
                if user.id == saved.id, SavedLaunch.isPastGate(user) {
                    currentUser = user
                    await api.saveAccount(user)
                    // A socket that found no token while offline has given up.
                    if realtimeStatus == .unauthorized { await realtime.connect() }
                    await uploadPushToken()
                    await consumePendingInvite()
                } else {
                    await api.saveAccount(nil)
                    await route(user)
                }
            } catch {
                if case APIError.unauthorized = error { await handleSessionExpired() }
                guard phase == .ready else { break }
                try? await Task.sleep(for: .seconds(delay))
                delay = min(delay * 2, 30)
            }
        }
        openedFromSaved = false
    }

    /// Tries to reuse a keychain Clerk session before the sign-in sheet is
    /// shown. Returns true when it works and the user has been routed onward.
    ///
    /// This must run *before* the sheet because the keychain outlives an app
    /// uninstall: a fresh install (UserDefaults wiped, so `restore` never gets
    /// past onboarding) can still hold a session — possibly minted by a
    /// different Clerk instance — and the sheet refuses to run while one
    /// exists ("you're already signed in") even though the API refuses its
    /// tokens. A session the API rejects is purged here so the sheet that
    /// follows starts clean.
    func adoptExistingSession() async -> Bool {
        await settleTeardown()
        guard authMode == .clerk, hasClerkSession else { return false }
        do {
            let user = try await withDeadline(seconds: 12) {
                try await self.api.currentUser()
            }
            lastError = nil
            hasOnboarded = true
            await route(user)
            return true
        } catch {
            if case APIError.unauthorized = error {
                await purgeClerkSessionLocally()
                // Not surfaced as an error: the sheet is about to offer a
                // clean sign-in, which is the remedy.
                lastError = nil
            }
            return false
        }
    }

    /// Called when onboarding completes. Separate from `restore` because it
    /// must surface a failure — here the user *did* just ask to sign in.
    func signIn() async {
        await settleTeardown()
        do {
            let user = try await api.currentUser()
            lastError = nil
            hasOnboarded = true
            await route(user)
        } catch {
            if authMode == .clerk, case APIError.unauthorized = error {
                // Purge rather than strand: a refused session left in the
                // keychain would block the next sign-in sheet the same way.
                await purgeClerkSessionLocally()
            }
            if let shown = error.userFacingMessage { lastError = shown }
        }
    }

    /// Where a freshly identified account lands. The age gate outranks
    /// everything: until it says `passed` (or the server predates it and says
    /// nothing) every other route answers 403 and the socket answers 4401, so
    /// proceeding to the app would produce a screen of errors.
    private func route(_ user: CurrentUser) async {
        currentUser = user
        sessionNotice = nil
        // A story the last run did not finish posting comes back with its
        // retry and discard choices; another account's draft stays out.
        storyPosts.restore(userId: user.id)
        switch user.ageGate {
        case "pending":
            // Read from the same `/api/me` that said pending, and never
            // cleared: the gate keeps its screen through the hand-off that
            // follows a pass, like the web.
            ageGateReadback = AgeGate.readbackEnabled(user.ageGateReadback)
            // The gate is screen one of the wizard: it draws the same dots, so
            // the walk starts here rather than after it.
            if firstRun == nil {
                startFirstRun(startedAtGate: true)
            }
            phase = .ageGate
        case "blocked":
            phase = .blocked
        default:
            await becomeReady()
        }
    }

    /// The single place the app becomes usable.
    ///
    /// Everything that must happen "once we're actually in" hangs off this
    /// rather than off each of the four paths that get here (restore, adopt,
    /// sign-in, age declaration) — a fifth path would otherwise silently skip
    /// the pending invite and the push token.
    ///
    /// ORDER: realtime first, then `.ready` so the shell renders connected, then
    /// the two things that need an authenticated API. The invite goes last
    /// because it navigates, and navigating before `HomeView` exists is a
    /// request nobody is listening for.
    private func becomeReady() async {
        await api.saveAccount(currentUser)
        await startRealtime()
        // BEFORE `.ready`, so the hub never flashes between the gate and the
        // wizard that is about to cover it.
        await prepareFirstRun()
        phase = .ready
        // Retries with backoff until it lands. Until then live frames from other
        // people are held back (`BlockedUsers`, rule 3): the history fetches carry
        // the server's per-message flag, the socket frames do not.
        blocked.startLoading(using: api)
        await uploadPushToken()
        await consumePendingInvite()
    }

    /// The one-shot declaration. `POST /api/me/age-check` answers **200 for
    /// both outcomes**: a verdict is a routing decision, not an HTTP error.
    /// Returns nil when routed onward, or what the gate has to do about a
    /// refusal that is not a verdict (`AgeGate.Failure`).
    ///
    /// A 400 is never the blocked state: it is a date to fix (the plausibility
    /// floor included) and the server keeps the attempt. A 409 means another
    /// device already answered: the server's record wins, so `/api/me` is
    /// re-read and routed, and the gate lets go of its fields.
    func submitAgeDeclaration(dateOfBirth: String) async -> AgeGate.Failure? {
        let answer: AgeGate.Answer
        do {
            answer = try await api.submitAgeCheck(dateOfBirth: dateOfBirth)
        } catch {
            return .save
        }
        switch answer {
        case .verdict("passed"):
            answeredAgeGateThisLaunch = true
            await refreshCurrentUser()
            await becomeReady()
            return nil
        case .verdict:
            phase = .blocked
            return nil
        case .failure(.stale):
            if let user = try? await api.currentUser() {
                await route(user)
                return nil
            }
            return .save
        case .failure(let failure):
            return failure
        }
    }

    // MARK: - Links and notifications

    /// The one entry point for "something outside the view tree wants to go
    /// somewhere". Called by `PqpApp`'s `onOpenURL` / `onContinueUserActivity`
    /// and by `PushDelegate` on a notification tap.
    ///
    /// An invite is not a destination — it is an action that *produces* one, and
    /// which may have to wait for sign-in — so it forks here. Everything else is
    /// a place, and places are handed straight to `HomeView`.
    func requestNavigation(_ target: DeepLinkTarget) {
        if case .invite(let code) = target {
            Task { await openInvite(code: code) }
            return
        }
        navigationRequest = target
    }

    /// Called by `HomeView` once it has acted on the request, so a later
    /// identical one still registers as new.
    func navigationHandled() {
        navigationRequest = nil
    }

    /// An invite code, from a link or typed in.
    ///
    /// Signed in: redeem now. Not signed in: stash it and let sign-in run — the
    /// landing on `.ready` consumes it (`becomeReady`). The gated phases stash
    /// too: an account that has not answered the age question cannot join
    /// anything, and the invite should survive the answer rather than be lost to
    /// it.
    func openInvite(code: String) async {
        let normalized = DeepLink.normalizeInviteCode(code)
        guard !normalized.isEmpty else { return }
        guard phase == .ready else {
            PendingInvite.stash(normalized)
            pendingInviteCode = PendingInvite.peek()
            return
        }
        await redeemInvite(normalized)
    }

    private func consumePendingInvite() async {
        guard let code = PendingInvite.consume() else { return }
        pendingInviteCode = nil
        await redeemInvite(code)
    }

    /// `POST /api/invites/<code>/join`, then navigate into the server, or to
    /// the screen of the call the invite was made in (`JoinedInvite.landing`).
    ///
    /// ALREADY A MEMBER IS A SUCCESS, and needs no special case here: the server
    /// inserts `ON CONFLICT DO NOTHING`, does not burn a use, and returns the
    /// same `serverId` — so re-opening a link you have already used just takes
    /// you there. What does need handling is refusal (expired, revoked, no uses
    /// left, banned), and the server's sentence is shown verbatim because it is
    /// the only thing that knows which of those it was.
    ///
    /// DURING THE WIZARD the outcome is the wizard's to tell: a join behind it
    /// marks the arrival (so "you" can say which room is waiting), and a refusal
    /// switches its copy to "That invite did not work" instead of raising an
    /// alert over a screen that is asking somebody their name.
    ///
    /// A TRANSIENT failure (no network, a 5xx, the rate limiter) is not a
    /// refusal. It is retried twice with a short pause, and if it still has
    /// not gone through the code is stashed again so the next launch tries
    /// once more, rather than telling a new person their invite is dead.
    private func redeemInvite(_ code: String) async {
        let run = firstRun.flatMap { $0.path == .invite && $0.inviteCode == code ? $0 : nil }
        do {
            let joined = try await joinRetryingTransient(code: code)
            linkError = nil
            run?.arrival = .joined(serverId: joined.serverId)
            navigationRequest = joined.landing
        } catch let error as APIError {
            if Self.isTransient(error) {
                PendingInvite.stash(code)
                pendingInviteCode = PendingInvite.peek()
            }
            if let run {
                run.arrival = .failed
            } else {
                linkError = error.errorDescription
            }
        } catch {
            if let run {
                run.arrival = .failed
            } else {
                linkError = error.localizedDescription
            }
        }
    }

    private func joinRetryingTransient(code: String) async throws -> JoinedInvite {
        var attempt = 0
        while true {
            do {
                return try await api.joinInvite(code: code)
            } catch let error as APIError where Self.isTransient(error) && attempt < 2 {
                attempt += 1
                try? await Task.sleep(for: .seconds(1.5 * Double(attempt)))
            }
        }
    }

    /// Worth trying again: the request never got an answer, or the answer was
    /// "not now" rather than "no".
    static func isTransient(_ error: APIError) -> Bool {
        switch error {
        case .transport, .rateLimited: true
        case .server(let status, _): status >= 500
        default: false
        }
    }

    // MARK: - First run

    private func startFirstRun(startedAtGate: Bool) {
        let code = PendingInvite.peek()
        let run = FirstRunSession(
            path: code == nil ? .cold : .invite,
            inviteCode: code,
            startedAtGate: startedAtGate
        )
        firstRun = run
        if let code {
            Task { run.preview = await APIClient.publicInvitePreview(code: code) }
        }
    }

    /// Decides, on the way into `.ready`, whether the wizard covers the app.
    private func prepareFirstRun() async {
        // A finish whose stamp never reached the server (offline at the time)
        // is still a finish: honour it here and try the write again, rather
        // than walking the same person through the wizard twice.
        if let accountId = currentUser?.id,
           (currentUser?.preferences?.onboardedAt ?? "").isEmpty,
           let owed = Self.owedOnboardedStamp(for: accountId) {
            var local = currentUser?.preferences ?? UserPreferences()
            local.onboardedAt = owed
            currentUser?.preferences = local
            firstRun = nil
            Task { await writeOnboardedStamp(owed, for: accountId) }
            return
        }
        let preferences = currentUser?.preferences
        var serverCount: Int?
        // Only asked when the answer matters: a fresh gate already decides it,
        // and a stamped account never runs it.
        //
        // Bounded, because this sits between the splash and the app: an
        // account that does not answer in three seconds is treated as settled
        // (no wizard) rather than kept waiting for a question it may not need.
        // The list lands in the read cache, so the hub's own fetch is warm.
        if !answeredAgeGateThisLaunch,
           let preferences,
           (preferences.onboardedAt ?? "").isEmpty {
            serverCount = try? await withDeadline(seconds: 3) {
                try await self.api.servers().count
            }
        }
        guard Onboarding.shouldRun(
            preferences: preferences,
            answeredAgeGateThisLaunch: answeredAgeGateThisLaunch,
            serverCount: serverCount
        ) else {
            firstRun = nil
            return
        }
        if firstRun == nil {
            startFirstRun(startedAtGate: false)
        }
    }

    /// The wizard saved something about the account; reflect it everywhere.
    ///
    /// Keeps the preferences already held when the response leaves them out,
    /// because a profile PATCH is about the profile, and an absent blob there
    /// is not a statement that the settings were wiped.
    func adoptUpdatedUser(_ user: CurrentUser) {
        var next = user
        if next.preferences == nil {
            next.preferences = currentUser?.preferences
        }
        currentUser = next
    }

    /// Finished or skipped: close the wizard and stamp `onboardedAt`, on this
    /// device and every other one.
    ///
    /// Optimistic, like `settleFirstRun`: the local copy is stamped first so the
    /// wizard goes on the tap, and a failed write costs one more walk through a
    /// wizard that can be skipped from its first screen.
    ///
    /// The write is retried (three tries, backing off) because a lost stamp is
    /// the one failure here somebody would see again: the web would walk them
    /// through a wizard they already finished on the phone. Every write is
    /// checked against the account it was made for, so a sign-out in the
    /// middle cannot land one account's stamp on the next.
    func finishFirstRun() async {
        guard let run = firstRun else { return }
        let accountId = currentUser?.id
        firstRun = nil
        let stamp = Onboarding.completedStamp()
        var local = currentUser?.preferences ?? UserPreferences()
        local.onboardedAt = stamp
        currentUser?.preferences = local

        if let serverId = run.joinedServerId {
            var name = run.serverName
            if name == nil {
                name = (try? await api.servers())?.first { $0.id == serverId }?.name
            }
            if let name {
                arrivalCelebration = ArrivalCelebration(serverName: name)
            }
        }

        guard let accountId else { return }
        await writeOnboardedStamp(stamp, for: accountId)
    }

    /// Three tries, backing off; on the last failure the stamp is remembered
    /// on this device for this account, and `prepareFirstRun` settles it next
    /// launch. Never applied to an account other than the one it is for.
    private func writeOnboardedStamp(_ stamp: String, for accountId: String) async {
        for attempt in 0..<3 {
            if attempt > 0 {
                try? await Task.sleep(for: .seconds(Double(attempt) * 2))
            }
            guard currentUser?.id == accountId else { break }
            if let saved = try? await api.markOnboarded(at: stamp) {
                if currentUser?.id == accountId {
                    currentUser?.preferences = saved
                }
                UserDefaults.standard.removeObject(forKey: Self.owedStampKey(accountId))
                return
            }
        }
        UserDefaults.standard.set(stamp, forKey: Self.owedStampKey(accountId))
    }

    private static func owedStampKey(_ accountId: String) -> String {
        "pqp.owedOnboardedAt.\(accountId)"
    }

    static func owedOnboardedStamp(for accountId: String, defaults: UserDefaults = .standard) -> String? {
        guard let stamp = defaults.string(forKey: owedStampKey(accountId)), !stamp.isEmpty else {
            return nil
        }
        return stamp
    }

    // MARK: - Push registration

    /// The freshest APNs token iOS has handed this launch, whether or not the
    /// server has been told yet.
    private var deviceToken: String?

    /// Called by `PushDelegate` when iOS produces a device token.
    ///
    /// The token can land before the session is authenticated — on a launch
    /// where permission is already held, registration starts as soon as the app
    /// does — so it is remembered and flushed by `becomeReady`. Posting it
    /// unauthenticated would just 401.
    func registerPushToken(_ token: String) async {
        deviceToken = token
        await uploadPushToken()
    }

    private func uploadPushToken() async {
        guard phase == .ready, let deviceToken else { return }
        // Silent on failure. The user did not ask for this and there is nothing
        // for them to do about it; the next launch re-registers, which is the
        // retry.
        try? await api.registerApnsToken(deviceToken)
    }

    /// Re-reads `/api/me` after a profile edit so the change is visible without
    /// signing out and back in.
    func refreshCurrentUser() async {
        refreshesStarted += 1
        let mine = refreshesStarted
        let looksBefore = looksSaved
        guard var user = try? await api.currentUser() else { return }
        // Coming to the front twice in a row starts two of these, and the first
        // can answer last.
        guard mine > newestRefreshLanded else { return }
        newestRefreshLanded = mine
        if looksSaved != looksBefore, user.id == currentUser?.id {
            var fresh = user.preferences ?? UserPreferences()
            fresh.appearance = preferences.appearance
            fresh.theme = preferences.theme
            user.preferences = fresh
        }
        currentUser = user
    }

    /// Ends the Clerk session for real, whatever state it is in.
    ///
    /// `auth.signOut()` is only a network call against the *current* frontend
    /// API — a keychain session minted by a different Clerk instance (a dev
    /// build's pk_test surviving into a pk_live build) makes it 401 and throw,
    /// leaving the dead session in the keychain and the sign-in sheet still
    /// insisting "you're already signed in". This shipped as build 3: the
    /// `try?` swallowed exactly that throw and nothing changed. When the
    /// session survives the polite path, reconfigure with the same key —
    /// `Clerk.reconfigure` is the SDK's public "clear local state" operation,
    /// documented as requiring everyone to sign in again afterwards.
    ///
    /// The polite path is BOUNDED: it is a network call, and a Sign out button
    /// that waits on a request with a dead session behind it is a button that
    /// looks stuck.
    private func purgeClerkSession() async {
        _ = try? await withDeadline(seconds: 4) {
            try await Clerk.shared.auth.signOut()
        }
        await purgeClerkSessionLocally()
    }

    /// The same end without asking Clerk's servers anything, for a session the
    /// server has already refused (a polite sign-out would 401 again).
    private func purgeClerkSessionLocally() async {
        guard authMode == .clerk else { return }
        if Clerk.shared.session != nil, let key = AppConfig.clerkPublishableKey {
            try? await Clerk.reconfigure(publishableKey: key)
        }
    }

    // MARK: - A session that ended under the person

    static var sessionExpiredMessage: String {
        String(localized: "Your session expired. Sign in again.")
    }

    /// Set while a session is being ended, whichever way, so the several things
    /// that can notice a dead session at the same moment (thirty requests
    /// refused together, the socket, Clerk's own event) make ONE transition.
    @ObservationIgnored private var endingSession = false
    @ObservationIgnored private var clerkEventsTask: Task<Void, Never>?

    /// THE place a dead session is dealt with. Everything that can find out
    /// calls this: the API client on any 401 (`setUnauthorizedHandler`), the
    /// socket when it has no token or keeps being refused, and Clerk when it
    /// says the session is over (`startWatchingClerk`).
    ///
    /// Idempotent by construction: the check and the claim are synchronous on
    /// the main actor, so the first caller owns the transition and every other
    /// one returns at once. It asks the server once whether the session is
    /// really gone, with a freshly refreshed token (`APIClient.probeSession`),
    /// because a 401 can also be one stale token, and signing somebody out
    /// over that is worse than the alert it replaces. Offline answers
    /// "unknown", which is never a reason to sign anybody out.
    ///
    /// What follows is local only: nothing here needs a session that works.
    func handleSessionExpired() async {
        guard phase.hasAccount, !endingSession else { return }
        endingSession = true
        switch await api.probeSession() {
        case .alive, .unknown:
            endingSession = false
            return
        case .dead:
            break
        }
        // The person may have tapped Sign out while the probe was in the air.
        guard phase.hasAccount else {
            endingSession = false
            return
        }
        await endSession(reason: .expired)
    }

    private enum EndReason { case userRequested, expired }

    /// The teardown in progress, if any. The sign-in screen is already showing
    /// while its slow tail runs (the polite Clerk call, the disk), so a person
    /// who signs in straight away must not have the NEW session picked up by the
    /// OLD teardown: `adoptExistingSession` and `signIn` wait here first.
    @ObservationIgnored private var teardown: Task<Void, Never>?

    func settleTeardown() async {
        await teardown?.value
    }

    /// One teardown at a time: a second caller (Sign out tapped while an expiry
    /// is still finishing) waits for the first instead of running a second.
    private func endSession(reason: EndReason) async {
        if let running = teardown {
            await running.value
            return
        }
        let task = Task { await self.performEndSession(reason: reason) }
        teardown = task
        await task.value
        teardown = nil
    }

    /// Everything a sign-out does, in an order that cannot wedge: the screen
    /// changes first and every network step after it is optional and bounded.
    private func performEndSession(reason: EndReason) async {
        endingSession = true
        defer { endingSession = false }
        // Calls in the air belong to the account that is leaving, and a late
        // refusal of one must not read as the next account's session dying.
        await api.cancelInFlight()
        // The screen goes first. Whatever is slow below (the polite Clerk
        // call, the disk) must not keep a dead session's UI on screen.
        let leaving = phase
        phase = .onboarding
        sessionNotice = reason == .expired ? Self.sessionExpiredMessage : nil
        lastError = nil
        // A link tapped by the previous account is not the next one's to follow.
        navigationRequest = nil
        clearLinkError()
        firstRun = nil
        clearInvitedCall()
        // The next account's tiles are not lit by this one's unread.
        serverUnread = [:]
        openedServerId = nil
        unreadEpoch += 1
        listPublishedAt = [:]
        removedServers = [:]
        removedAt = [:]
        remoteOwnStatus = nil
        answeredAgeGateThisLaunch = false
        PendingInvite.clear()
        pendingInviteCode = nil
        visibleChannelId = nil
        // Deliberately also forgets onboarding: signing out is the only way
        // back to a first-run state, and on a dev build that is how the intro
        // gets exercised.
        hasOnboarded = false
        // The next account to use this device must not be dropped into the
        // previous one's conversation.
        LastVisited.clear()
        outbox.clear()
        await realtime.stop()
        eventTask?.cancel()
        eventTask = nil
        eventHandlers.removeValue(forKey: Self.cacheHandlerKey)
        eventHandlers.removeValue(forKey: Self.occupancyHandlerKey)
        eventHandlers.removeValue(forKey: Self.appsHandlerKey)
        eventHandlers.removeValue(forKey: Self.jamPublicHandlerKey)
        voiceOccupancy.clear()
        apps.clear()
        jamPublic.clear()
        storyPosts.clear()
        blocked.clear()
        StoryPreloader.shared.reset()

        // BEFORE the token is revoked, because this needs an authenticated call,
        // and only when the session still works: a dead one would 401, which is
        // the thing being avoided. `cancelInFlight` bumped the epoch, so even a
        // 401 here cannot start another transition.
        //
        // Not politeness, a correctness fix for the shared-phone case. The
        // server owns one row per device token, so it would move to whoever
        // signs in next; but if nobody does, the row stays pointed at the
        // account that just left and this phone keeps buzzing with their DMs on
        // somebody else's lock screen. For the expired case the server drops a
        // token it cannot deliver to on its first failed push.
        if reason == .userRequested, leaving == .ready, let deviceToken {
            _ = try? await withDeadline(seconds: 4) {
                try await self.api.unregisterApnsToken(deviceToken)
            }
        }
        deviceToken = nil
        // The server row cannot be removed without a session (the route is
        // scoped to its caller). What CAN be done is to stop this install
        // receiving anything for it: iOS invalidates the device token, so the
        // previous account's pushes stop arriving whether or not the server
        // still holds the row. The next sign-in registers again
        // (`setUpNotifications` runs on `.ready`), and the server moves a
        // token's row to whoever registers it.
        if reason == .expired {
            UIApplication.shared.unregisterForRemoteNotifications()
        }

        if authMode == .clerk {
            switch reason {
            case .userRequested: await purgeClerkSession()
            case .expired: await purgeClerkSessionLocally()
            }
        }
        // Cached pages are one account's private messages sitting in
        // Application Support. The next person to sign in on this device must
        // not find them, so the whole directory goes.
        await ReadCache.shared.clear()
        await BauCardStore.shared.clear()
        currentUser = nil
    }

    func signOut() async {
        // Works with a session that is dead or half-dead: everything that needs
        // the network is bounded and optional inside `endSession`.
        await endSession(reason: .userRequested)
    }

    /// Clerk says the session is over (replaced by a sign-in elsewhere, ended,
    /// expired, revoked, removed): the same door as a 401, with no waiting for
    /// the next request to find out. Started from `restore`, which runs after
    /// `Clerk.configure`.
    private func startWatchingClerk() {
        guard authMode == .clerk, clerkEventsTask == nil else { return }
        clerkEventsTask = Task { [weak self] in
            for await event in Clerk.shared.auth.events {
                guard let self else { return }
                if case .sessionChanged(let old, let new) = event,
                   old != nil, ClerkSessionEnd.isOver(new?.status) {
                    await self.handleSessionExpired()
                }
            }
        }
    }

    /// Test seam: lands the store in a signed-in phase without a network.
    func seedPhaseForTesting(_ next: SessionPhase) { phase = next }

    // MARK: - Where the user is looking

    /// Reported by `ChatModel.open`. See `visibleChannelId`.
    func channelBecameVisible(_ channelId: String) {
        visibleChannelId = channelId
    }

    /// Reported by `ChatModel.close`. Guarded on identity because SwiftUI can
    /// build the next screen's model before tearing down the last one's, and an
    /// unguarded clear would blank the channel that is now on screen.
    func channelWentAway(_ channelId: String) {
        if visibleChannelId == channelId {
            visibleChannelId = nil
        }
    }

    /// Whether this device has told the server it is idle. Kept here because
    /// the flag is socket-scoped server-side: a reconnect wipes it and it has
    /// to be re-asserted, or a phone in a pocket reads as freshly active.
    private var reportedIdle = false

    /// Called from scene-phase changes. On a phone "nobody is touching this"
    /// is the app leaving the foreground — there is no cursor to watch.
    func reportIdle(_ idle: Bool) {
        guard phase == .ready, reportedIdle != idle else { return }
        reportedIdle = idle
        Task { await realtime.sendIdle(idle) }
    }

    /// The one handler that is not a screen. Registered here because the cache
    /// has to stay current for channels *nobody is looking at* — a `ChatModel`
    /// only exists while its channel is open, so leaving this to the views
    /// would mean reopening a busy channel showed a page that is visibly
    /// behind until the refetch landed.
    private static let cacheHandlerKey = "read-cache"
    /// The other one: voice rooms are listed with who is inside before anybody
    /// opens the server, so the rosters sent at `auth` have to land somewhere.
    private static let occupancyHandlerKey = "voice-occupancy"
    /// The activity frames arrive for every channel the account can view, not
    /// only the open one, so they land in the session's store.
    private static let appsHandlerKey = "apps"
    /// The take notices (`jam-public-notice`, `jam-take-decision`) concern the
    /// account, not the screen on top, so they land in the session's store.
    private static let jamPublicHandlerKey = "jam-public"

    /// The two frames about the account itself, handled here (not in a screen)
    /// because the screen they concern may not be the one on top, or on screen.
    func applyAccountFrame(_ event: RealtimeEvent) {
        switch event {
        case .serverRemoved(let serverId, let reason):
            removedServers[serverId] = reason
            removedRevision += 1
            removedAt[serverId] = removedRevision
            serverUnread.removeValue(forKey: serverId)
        case .ownStatus(let status):
            remoteOwnStatus = status
            remoteOwnStatusRevision += 1
        default:
            break
        }
    }

    private func startRealtime() async {
        guard eventTask == nil else { return }
        eventHandlers[Self.cacheHandlerKey] = { event in
            Task { await ReadCache.shared.apply(event) }
        }
        eventHandlers[Self.occupancyHandlerKey] = { [voiceOccupancy] event in
            voiceOccupancy.apply(event)
        }
        apps.attach { [weak self] in self?.currentUser?.id }
        eventHandlers[Self.appsHandlerKey] = { [apps] event in
            apps.apply(event)
        }
        eventHandlers[Self.jamPublicHandlerKey] = { [jamPublic] event in
            switch event {
            case .jamPublic(let frame): jamPublic.apply(frame)
            // The first `.ready` is the boot read; every later one is a socket
            // that came back, and frames sent while it was down are gone.
            case .ready: jamPublic.reconnected()
            default: break
            }
        }
        let stream = await realtime.events()
        await realtime.onStatusChange { [weak self] status in
            Task { @MainActor in
                self?.realtimeStatus = status
                self?.apps.noteStatus(status)
                // No token to open a socket with: the session is gone. Same
                // door as a 401.
                if status == .unauthorized { await self?.handleSessionExpired() }
            }
        }
        // A socket the server keeps refusing is either a network or a dead
        // session; the probe tells them apart and only a dead one signs out.
        await realtime.onAuthSuspect { [weak self] in
            Task { @MainActor in await self?.handleSessionExpired() }
        }
        eventTask = Task { [weak self] in
            for await event in stream {
                guard let self else { return }
                if case .ready = event, self.reportedIdle {
                    // The new socket does not know what the old one was told.
                    Task { await self.realtime.sendIdle(true) }
                }
                self.applyAccountFrame(event)
                self.outbox.apply(event)
                for handler in self.eventHandlers.values {
                    handler(event)
                }
            }
        }
        await realtime.connect()
    }
}
