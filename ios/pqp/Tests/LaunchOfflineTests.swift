import XCTest
@testable import pqp

/// A signed-in person who opens the app with no connection used to land on the
/// sign-up screen and stay there after the connection returned. Not being able
/// to ask is not an answer: the launch waits, says why, and recovers by itself.
final class LaunchOfflineTests: XCTestCase {
    override func setUp() {
        super.setUp()
        StubAPI.reset()
        UserDefaults.standard.set(true, forKey: "pqp.hasCompletedOnboarding")
        // "blocked" is an answer that stops before the socket and the hub.
        StubAPI.body = Data(#"{"id":"u1","clerkId":"c1","displayName":"Ana","ageGate":"blocked"}"#.utf8)
    }

    override func tearDown() {
        StubAPI.reset()
        UserDefaults.standard.removeObject(forKey: "pqp.hasCompletedOnboarding")
        super.tearDown()
    }

    @MainActor
    private func makeStore(_ provider: StubToken = StubToken()) -> SessionStore {
        SessionStore(
            authMode: .devBypass, tokenProvider: provider,
            api: APIClient(tokenProvider: provider, protocolClasses: [StubAPI.self])
        )
    }

    @MainActor
    private func wait(_ what: String, until done: () -> Bool) async {
        for _ in 0..<250 where !done() { try? await Task.sleep(for: .milliseconds(20)) }
        XCTAssertTrue(done(), what)
    }

    /// Launches while `broken` holds, checks that nobody is signed out, then
    /// lets the server answer and expects the launch to finish by itself.
    @MainActor
    private func launch(_ store: SessionStore, thenFix fix: () -> Void) async {
        let launch = Task { await store.restore() }
        defer { launch.cancel() }
        await wait("says it cannot reach the server") { store.launchUnreachable }
        XCTAssertEqual(store.phase, .loading)
        XCTAssertNil(store.sessionNotice)
        XCTAssertNil(store.currentUser, "nobody is shown before the server says who they are")
        fix()
        await wait("came in by itself") { store.phase == .blocked }
        XCTAssertFalse(store.launchUnreachable)
    }

    @MainActor
    func testNoConnectionWaitsAndRecoversByItself() async {
        StubAPI.fail = true
        await launch(makeStore()) { StubAPI.fail = false }
    }

    @MainActor
    func testAServerThatIsDownWaitsAndRecoversByItself() async {
        StubAPI.statusFor = { _, _ in 503 }
        await launch(makeStore()) { StubAPI.statusFor = { _, _ in 200 } }
    }

    /// Offline, Clerk has no token to give and the request goes without one.
    @MainActor
    func testARefusalWithoutAFreshTokenSignsNobodyOut() async {
        StubAPI.statusFor = { _, _ in 401 }
        await launch(makeStore(StubToken(refresh: .unavailable))) { StubAPI.statusFor = { _, _ in 200 } }
    }

    @MainActor
    func testTryAgainAsksAtOnce() async {
        StubAPI.fail = true
        let store = makeStore()
        let launch = Task { await store.restore() }
        defer { launch.cancel() }
        // Past the short waits, into one of several seconds.
        await wait("a few tries") { StubAPI.count(path: "/api/me") >= 3 }
        try? await Task.sleep(for: .milliseconds(200))
        StubAPI.fail = false
        store.retryLaunch()
        for _ in 0..<50 where store.phase != .blocked { try? await Task.sleep(for: .milliseconds(20)) }
        XCTAssertEqual(store.phase, .blocked)
    }

    @MainActor
    func testASessionThatIsReallyOverStillGoesToSignIn() async {
        StubAPI.statusFor = { _, _ in 401 }
        let store = makeStore()
        await store.restore()
        XCTAssertEqual(store.phase, .onboarding)
        XCTAssertEqual(store.sessionNotice, SessionStore.sessionExpiredMessage)
        XCTAssertFalse(store.launchUnreachable)
    }
}

private struct StubToken: TokenProviding {
    var refresh: TokenRefresh = .token("stub-token")
    var tokenDelay: Duration = .zero
    func currentToken() async -> String? {
        if tokenDelay > .zero { try? await Task.sleep(for: tokenDelay) }
        return "stub-token"
    }
    func refreshedToken() async -> TokenRefresh { refresh }
}
