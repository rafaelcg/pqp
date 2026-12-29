import XCTest
@testable import pqp

/// What the connection does when the app comes back to the front.
final class ReturnToAppTests: XCTestCase {
    func testTheFirstReconnectAfterComingBackDoesNotWait() {
        XCTAssertEqual(RealtimeClient.reconnectDelay(attempt: 1, sinceActive: .zero), .zero)
        XCTAssertEqual(RealtimeClient.reconnectDelay(attempt: 1, sinceActive: .seconds(9)), .zero)
    }

    /// A server restart finds most phones already open: they keep the spread.
    func testEveryOtherReconnectKeepsItsWait() {
        XCTAssertEqual(RealtimeClient.reconnectDelay(attempt: 1, sinceActive: .seconds(11)), .seconds(1))
        XCTAssertEqual(RealtimeClient.reconnectDelay(attempt: 1, sinceActive: nil), .seconds(1))
        XCTAssertEqual(RealtimeClient.reconnectDelay(attempt: 2, sinceActive: .zero), .seconds(2))
        XCTAssertEqual(RealtimeClient.reconnectDelay(attempt: 9, sinceActive: .zero), .seconds(20))
    }

    func testOnlyASilentConnectionOutsideACallIsReplaced() {
        XCTAssertTrue(RealtimeClient.isDeadAfterReturn(isSameSocket: true, heardSince: false, inCall: false))
        XCTAssertFalse(RealtimeClient.isDeadAfterReturn(isSameSocket: true, heardSince: false, inCall: true))
        XCTAssertFalse(RealtimeClient.isDeadAfterReturn(isSameSocket: true, heardSince: true, inCall: false))
        XCTAssertFalse(RealtimeClient.isDeadAfterReturn(isSameSocket: false, heardSince: false, inCall: false))
    }

    /// The slowest working link measured must fit in the limit.
    func testTheLimitLeavesRoomForASlowLink() {
        XCTAssertGreaterThan(RealtimeClient.returnAnswerLimit, .seconds(7))
        XCTAssertLessThanOrEqual(RealtimeClient.returnAnswerLimit, .seconds(8))
    }
}
