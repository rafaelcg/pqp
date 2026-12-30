import XCTest
@testable import pqp

/// A launch opens on what the phone already holds and asks the server beside
/// it. The server's answer still decides who is signed in.
final class SavedLaunchTests: XCTestCase {
    private let cache = ReadCache(storage: MemoryCacheStorage())

    override func setUp() {
        super.setUp()
        StubAPI.reset()
        UserDefaults.standard.set(true, forKey: "pqp.hasCompletedOnboarding")
    }

    override func tearDown() {
        StubAPI.reset()
        UserDefaults.standard.removeObject(forKey: "pqp.hasCompletedOnboarding")
        super.tearDown()
    }

    private func user(_ id: String = "u1", gate: String? = "passed", onboarded: Bool = true) throws -> CurrentUser {
        var fields: [String: Any] = ["id": id, "clerkId": "clerk-\(id)", "displayName": "Ana"]
        if let gate { fields["ageGate"] = gate }
        if onboarded { fields["preferences"] = ["onboardedAt": "2026-10-01T00:00:00.000Z"] }
        return try Coding.decoder.decode(
            CurrentUser.self, from: JSONSerialization.data(withJSONObject: fields)
        )
    }

    @MainActor
    private func makeStore() -> SessionStore {
        let provider = StubToken()
        return SessionStore(
            authMode: .devBypass, tokenProvider: provider,
            api: APIClient(tokenProvider: provider, cache: cache, protocolClasses: [StubAPI.self])
        )
    }

    @MainActor
    private func wait(_ what: String, until done: () -> Bool) async {
        for _ in 0..<200 where !done() { try? await Task.sleep(for: .milliseconds(20)) }
        XCTAssertTrue(done(), what)
    }

    func testOnlyAnAccountTheServerAlreadyLetInMayOpen() throws {
        XCTAssertTrue(SavedLaunch.mayOpen(as: try user(), signedInAs: "clerk-u1"))
        XCTAssertTrue(SavedLaunch.mayOpen(as: try user(gate: nil), signedInAs: "clerk-u1"))
        XCTAssertFalse(SavedLaunch.mayOpen(as: try user(), signedInAs: "clerk-u2"), "another sign-in")
        XCTAssertFalse(SavedLaunch.mayOpen(as: try user(), signedInAs: nil), "nobody signed in")
        XCTAssertFalse(SavedLaunch.mayOpen(as: try user(gate: "pending"), signedInAs: "clerk-u1"))
        XCTAssertFalse(SavedLaunch.mayOpen(as: try user(gate: "blocked"), signedInAs: "clerk-u1"))
        XCTAssertFalse(SavedLaunch.mayOpen(as: try user(onboarded: false), signedInAs: "clerk-u1"))
    }

    func testTheSavedAccountGoesWithTheRestOnSignOut() async throws {
        await cache.setAccount(try user())
        let held = await cache.account()
        XCTAssertEqual(held?.id, "u1")
        await cache.clear()
        let after = await cache.account()
        XCTAssertNil(after)
    }

    @MainActor
    func testItOpensWithNoServerAndKeepsAsking() async throws {
        await cache.setAccount(try user())
        StubAPI.statusFor = { _, _ in 503 }
        let store = makeStore()
        let launch = Task { await store.restore() }
        defer { launch.cancel() }
        await wait("opened on the saved copy") { store.phase == .ready }
        XCTAssertTrue(store.openedFromSaved)
        XCTAssertEqual(store.currentUser?.id, "u1")
        await wait("asked the server") { StubAPI.count(path: "/api/me") > 0 }
        XCTAssertEqual(store.phase, .ready, "a server that is down signs nobody out")
        await store.signOut()
    }

    @MainActor
    func testAnAgeGateTheServerNowSetsTakesTheScreen() async throws {
        await cache.setAccount(try user())
        StubAPI.body = Data(#"{"id":"u1","clerkId":"clerk-u1","displayName":"Ana","ageGate":"blocked"}"#.utf8)
        let store = makeStore()
        await store.restore()
        XCTAssertEqual(store.phase, .blocked)
        XCTAssertFalse(store.openedFromSaved)
        let saved = await cache.account()
        XCTAssertNil(saved, "the next launch does not open on it")
    }

    @MainActor
    func testWithNothingSavedItWaitsForTheServerAsBefore() async {
        StubAPI.statusFor = { _, _ in 503 }
        let store = makeStore()
        let launch = Task { await store.restore() }
        defer { launch.cancel() }
        await wait("says it cannot reach the server") { store.launchUnreachable }
        XCTAssertEqual(store.phase, .loading)
        XCTAssertNil(store.currentUser)
    }
}

private struct StubToken: TokenProviding {
    func currentToken() async -> String? { "stub-token" }
    func refreshedToken() async -> TokenRefresh { .token("stub-token") }
}
