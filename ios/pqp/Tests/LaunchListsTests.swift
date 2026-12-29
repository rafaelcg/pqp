import XCTest
@testable import pqp

/// A launch reopens the last channel as soon as the hub's two lists are in. It
/// used to wait for the friend badge, preferences, communities, Baú and the
/// Conversas settings too, one after the other.
final class LaunchListsTests: XCTestCase {

    override func setUp() {
        super.setUp()
        StubAPI.reset()
        StubAPI.body = Data(#"{"servers":[],"conversations":[]}"#.utf8)
    }

    override func tearDown() {
        StubAPI.reset()
        super.tearDown()
    }

    @MainActor
    private func makeStore() -> SessionStore {
        let provider = StubToken()
        return SessionStore(
            authMode: .devBypass,
            tokenProvider: provider,
            api: APIClient(
                tokenProvider: provider,
                cache: ReadCache(storage: MemoryCacheStorage()),
                protocolClasses: [StubAPI.self]
            )
        )
    }

    @MainActor
    func testTheListsAreAnnouncedBeforeTheExtrasAreAsked() async {
        let model = HomeModel()
        var calls = 0
        await model.load(session: makeStore()) {
            calls += 1
            XCTAssertEqual(StubAPI.count(path: "/api/servers"), 1)
            XCTAssertEqual(StubAPI.count(path: "/api/dms"), 1)
            XCTAssertEqual(StubAPI.count(path: "/api/friends"), 0)
            XCTAssertEqual(StubAPI.count(path: "/api/me"), 0)
            XCTAssertEqual(StubAPI.count(path: "/api/communities/config"), 0)
        }
        XCTAssertEqual(calls, 1)
        XCTAssertEqual(StubAPI.count(path: "/api/friends"), 1, "the extras still follow")
        await model.dmsConfigRead?.value
        XCTAssertEqual(StubAPI.count(path: "/api/dms/config"), 1)
    }

    @MainActor
    func testListsThatFailedAreNotAnnounced() async {
        StubAPI.statusFor = { path, _ in path == "/api/servers" ? 503 : 200 }
        let model = HomeModel()
        await model.load(session: makeStore()) { XCTFail("no lists to check a place against") }
        XCTAssertTrue(model.hasLoadedOnce)
    }
}

private struct StubToken: TokenProviding {
    func currentToken() async -> String? { "stub-token" }
    func refreshedToken() async -> TokenRefresh { .token("stub-token") }
}
