import Foundation

/// The answer to `POST /api/invites/<code>/join`.
///
/// `channelId` is the voice channel the invite was made in
/// (`JoinInviteResponse` in `packages/shared/src/api.ts`). The server sends it
/// only when this person may see and enter that channel, so it is absent on
/// every ordinary invite and on a server that predates the field.
struct JoinedInvite: Decodable, Equatable, Sendable {
    let serverId: String
    var channelId: String?

    /// Where it lands: the call's screen when the invite was made in one,
    /// otherwise the server, as always. Never the call itself.
    var landing: DeepLinkTarget {
        guard let channelId, !channelId.isEmpty else { return .server(id: serverId) }
        return .invitedCall(serverId: serverId, channelId: channelId)
    }
}

/// The two decisions about an invite made in a call, with no view attached.
enum InviteCall {
    /// The row to open, or nil for the ordinary landing (a list that did not
    /// load, a channel that is not in it, anything but a plain voice channel).
    static func channel(in channels: [Channel]?, id: String) -> Channel? {
        channels?.first { $0.id == id && $0.type == "voice" }
    }

    /// Who is inside, once each, without the reader's own other devices.
    static func people(_ roster: [VoiceParticipant], selfId: String?) -> [VoiceParticipant] {
        var seen: Set<String> = selfId.map { [$0] } ?? []
        return roster.filter { seen.insert($0.userId).inserted }
    }
}
