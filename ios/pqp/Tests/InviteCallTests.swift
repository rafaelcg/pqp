import XCTest
@testable import pqp

/// An invite made in a call opens that call's screen; every "no" is the
/// ordinary landing, and nothing here joins.
final class InviteCallTests: XCTestCase {
    private func joined(_ json: String) throws -> JoinedInvite {
        try Coding.decoder.decode(JoinedInvite.self, from: Data(json.utf8))
    }

    func testTheAnswerNamesTheCall() throws {
        let invite = try joined(#"{"serverId":"s1","serverName":"Turma","channelId":"c1"}"#)
        XCTAssertEqual(invite.landing, .invitedCall(serverId: "s1", channelId: "c1"))
    }

    /// An ordinary invite, and every server that predates the field.
    func testAnAnswerWithoutACallLandsOnTheServer() throws {
        XCTAssertEqual(try joined(#"{"serverId":"s1","serverName":"Turma"}"#).landing, .server(id: "s1"))
        XCTAssertEqual(try joined(#"{"serverId":"s1","channelId":null}"#).landing, .server(id: "s1"))
    }

    /// It is an answer, not an address: no link opens a call's offer.
    func testNoLinkIsAnInvitedCall() {
        XCTAssertEqual(
            DeepLink.target(path: "/app/server/s1/channel/c1"),
            .channel(serverId: "s1", channelId: "c1")
        )
    }

    func testOnlyAVoiceChannelInTheListIsOpened() throws {
        let channels = try ["text", "voice", "watch_party"].map { type in
            try Coding.decoder.decode(Channel.self, from: Data("""
            {"id":"\(type)","serverId":"s1","kind":"server","name":"n","type":"\(type)","position":0,"isPrivate":false}
            """.utf8))
        }
        XCTAssertEqual(InviteCall.channel(in: channels, id: "voice")?.id, "voice")
        XCTAssertNil(InviteCall.channel(in: channels, id: "text"))
        XCTAssertNil(InviteCall.channel(in: channels, id: "watch_party"))
        XCTAssertNil(InviteCall.channel(in: channels, id: "hidden"))
        XCTAssertNil(InviteCall.channel(in: nil, id: "voice"))
    }

    func testThePeopleInsideAreSaidOnceEachWithoutTheReader() throws {
        let roster = try [("p1", "ana"), ("p2", "me"), ("p3", "ana"), ("p4", "leo")].map { peer, user in
            try Coding.decoder.decode(VoiceParticipant.self, from: Data("""
            {"peerId":"\(peer)","userId":"\(user)","displayName":"\(user)","avatarUrl":null}
            """.utf8))
        }
        XCTAssertEqual(InviteCall.people(roster, selfId: "me").map(\.userId), ["ana", "leo"])
        XCTAssertEqual(InviteCall.people([], selfId: "me").count, 0)
    }
}
