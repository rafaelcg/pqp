import Foundation

/// Somewhere in the app a link or a notification is asking to go.
///
/// The same five cases serve three inputs — a universal link, a `pqp://` URL,
/// and the `path` a push payload carries — because all three are the *web
/// client's own routes*. `server/src/services/push.ts` builds that path with
/// `/app/dm/<id>` and `/app/server/<sid>/channel/<cid>`, the web SPA parses it
/// in `client/src/lib/app-route.ts`, and this parses the identical strings. One
/// routing vocabulary, three clients: a change on the server reaches the phone
/// and the browser or neither.
enum DeepLinkTarget: Equatable, Sendable {
    /// An invite code, not yet redeemed. What happens next depends on whether
    /// anybody is signed in — see `SessionStore.handle(_:)`.
    case invite(code: String)
    /// A DM or group conversation: a channel with no server.
    case conversation(channelId: String)
    case channel(serverId: String, channelId: String)
    /// The call an invite was made in: its screen, before joining, with the
    /// strip that says who is inside. Only a redeemed invite produces it
    /// (`JoinedInvite.landing`); no path parses to it.
    case invitedCall(serverId: String, channelId: String)
    /// A whole server, with no channel picked out. Where a redeemed invite
    /// lands when it was not made in a call.
    case server(id: String)
    /// A server's Baú, from the push for a new post
    /// (`/app/server/<sid>/home`, built by `buildCommunityHomePostPayload` in
    /// `server/src/services/push.ts`). The web client reads the same path as
    /// "this server" and lands on the Baú by itself; here it has to be named,
    /// because the phone opens a server on its channel list.
    case bau(serverId: String)
    /// A Baú post (Community Home), what a Baú post card in chat opens:
    /// `/app/server/<sid>/bau/<postId>`. The channel list is the landing and it
    /// pushes the Baú scrolled to the post. `/bau` with no post is `.bau`.
    case bauPost(serverId: String, postId: String)
    /// A forum post, `/app/server/<sid>/channel/<forumId>/post/<postId>`: the
    /// web's permalink (copy link) and the forum's own deep link. A push for
    /// a reply in a post names the post as a plain channel instead, which the
    /// shell resolves through `GET /api/forum-posts/:id`.
    case forumPost(serverId: String, forumId: String, postId: String)
    /// A message in a channel, `/app/server/<sid>/channel/<cid>/message/<mid>`:
    /// the jump link a forwarded message's card opens (`forwardMessagePath` in
    /// `packages/shared/src/forward.ts`). The channel opens on the message.
    case message(serverId: String, channelId: String, messageId: String)
    /// A jam song, `/app/server/<sid>/channel/<jamChannelId>/song/<songId>`:
    /// what "Copiar link" on a song hands out on every client (`jamSongRoutePath`
    /// in `client/src/lib/app-route.ts`, `DeepLinkTarget.JamSong` on Android).
    /// The jam channel's wall opens with the song on top of it.
    case jamSong(serverId: String, channelId: String, songId: String)
    /// A jam song named by its id alone, `/app/jam/<songId>`: what the take
    /// notice push opens (`sendJamTakePush` in `server/src/services/push.ts`) and
    /// the web's route for a PUBLIC jam (`parsePublicJamPath`). The path carries
    /// no server and no channel, so the shell asks the API where the song lives
    /// (`GET /api/jam-songs/:id` answers its channel and server) and lands it as
    /// a `jamSong`; a song this account cannot read in a channel (a public jam
    /// of somebody else's, which the phone has no view for) ends in a sentence.
    /// `/app/jam/new` and `/app/jam/mine` are web screens and are not this.
    case publicJam(songId: String)
    /// A jam link the app cannot open: not an id (`/app/jam/not-a-uuid`), the
    /// bare `/app/jam`, or the web's own screens (`/app/jam/new`, `/mine`). It is
    /// not a destination, but it is not silence either: the shell says so with the
    /// "Can't open that link" alert.
    case jamLinkUnsupported
}

/// Turns links and notification paths into `DeepLinkTarget`s, and nothing else.
///
/// Deliberately free of any dependency on the session, the network or SwiftUI:
/// the parsing is where the bugs are (a code that arrives percent-encoded, a
/// `pqp://` URL whose first segment is the *host* rather than a path component)
/// and pure functions are the only way to see them before shipping.
enum DeepLink {
    /// The custom scheme, for the contexts where universal links do not fire:
    /// a link typed into Safari's bar, pasted into an app that does not resolve
    /// them, or opened on a device that has not yet fetched the AASA file.
    static let scheme = "pqp"

    /// Invite codes are 8 base64url characters as `generateInviteCode` makes
    /// them (server/src/services/invites.ts). The cap is generous rather than
    /// exact — the server is the authority on whether a code exists, and a
    /// client that refused a code the server would have accepted is a worse
    /// bug than one round trip. What it does is stop a pathological URL from
    /// becoming a pathological request path.
    static let maxInviteCodeLength = 64

    // MARK: - Paths

    /// Parses a web-client route.
    ///
    /// The leading `/app` is optional so the same function reads a push
    /// payload's `/app/dm/x` and a bare `pqp://dm/x`.
    static func target(path: String) -> DeepLinkTarget? {
        var segments = path
            .split(separator: "/", omittingEmptySubsequences: true)
            .map(String.init)
            .compactMap(decode)
        if segments.first == "app" {
            segments.removeFirst()
        }
        // Matched on shape rather than with array patterns, which Swift does not
        // have: `case ["invite", let code]` is not a thing.
        switch segments.count {
        case 2 where segments[0] == "invite":
            let code = segments[1]
            return isUsableCode(code) ? .invite(code: code) : nil

        case 2 where segments[0] == "dm":
            let channelId = segments[1]
            return channelId.isEmpty ? nil : .conversation(channelId: channelId)

        case 2 where segments[0] == "server":
            let serverId = segments[1]
            return serverId.isEmpty ? nil : .server(id: serverId)

        case 3 where segments[0] == "server" && segments[2] == "home":
            let serverId = segments[1]
            return serverId.isEmpty ? nil : .bau(serverId: serverId)
        case 3 where segments[0] == "server" && segments[2] == "bau":
            let serverId = segments[1]
            return serverId.isEmpty ? nil : .bau(serverId: serverId.lowercased())

        case 4 where segments[0] == "server" && segments[2] == "bau":
            let serverId = segments[1]
            let postId = segments[3]
            guard !serverId.isEmpty, !postId.isEmpty else { return nil }
            return .bauPost(serverId: serverId.lowercased(), postId: postId.lowercased())

        case 1 where segments[0] == "jam":
            return .jamLinkUnsupported

        case 2 where segments[0] == "jam":
            // Only a real id is a song: `new` and `mine` are the web's own
            // screens, and anything else is not a song.
            let songId = segments[1].lowercased()
            return isUuid(songId) ? .publicJam(songId: songId) : .jamLinkUnsupported

        case 6 where segments[0] == "server" && segments[2] == "channel" && segments[4] == "post":
            let serverId = segments[1]
            let forumId = segments[3]
            let postId = segments[5]
            guard !serverId.isEmpty, !forumId.isEmpty, !postId.isEmpty else { return nil }
            return .forumPost(serverId: serverId, forumId: forumId, postId: postId)

        case 6 where segments[0] == "server" && segments[2] == "channel" && segments[4] == "message":
            let serverId = segments[1]
            let channelId = segments[3]
            let messageId = segments[5]
            guard !serverId.isEmpty, !channelId.isEmpty, !messageId.isEmpty else { return nil }
            return .message(serverId: serverId, channelId: channelId, messageId: messageId)

        case 6 where segments[0] == "server" && segments[2] == "channel" && segments[4] == "song":
            let serverId = segments[1]
            let channelId = segments[3]
            let songId = segments[5]
            guard !serverId.isEmpty, !channelId.isEmpty, !songId.isEmpty else { return nil }
            return .jamSong(serverId: serverId, channelId: channelId, songId: songId)

        case 4 where segments[0] == "server" && segments[2] == "channel":
            let serverId = segments[1]
            let channelId = segments[3]
            guard !serverId.isEmpty, !channelId.isEmpty else { return nil }
            return .channel(serverId: serverId, channelId: channelId)

        default:
            // `/app` on its own, and anything unrecognised. Both mean "the hub",
            // which is where the app already is — so nothing to navigate to,
            // rather than an error to show.
            return nil
        }
    }

    // MARK: - URLs

    /// Parses either an `https://…/app/invite/CODE` universal link or a
    /// `pqp://invite/CODE` custom-scheme one.
    ///
    /// THE HOST IS PART OF THE PATH UNDER A CUSTOM SCHEME. `pqp://invite/AB12`
    /// has host `invite` and path `/AB12`, so reading `url.path` alone finds
    /// only the code and reading `pathComponents` finds only `["/", "AB12"]`.
    /// Getting this wrong is the classic custom-scheme bug and it presents as
    /// "the link opens the app and then nothing happens".
    ///
    /// The https host is deliberately NOT checked. A universal link can only
    /// arrive from a domain named in the app's Associated Domains entitlement,
    /// so a second check there would be theatre; and for a *pasted* link,
    /// refusing an unfamiliar host would break a staging deploy while
    /// protecting nothing — the code is meaningless except to this app's own
    /// API, which is the thing that decides whether it is real.
    static func target(url: URL) -> DeepLinkTarget? {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            return nil
        }
        let isCustomScheme = components.scheme?.lowercased() == scheme
        let path = isCustomScheme
            ? "/\(components.host ?? "")\(components.path)"
            : components.path
        return target(path: path)
    }

    // MARK: - Pasted codes

    /// A pasted invite, reduced to the code the API wants — the Swift twin of
    /// `normalizeInviteCode` in `client/src/lib/onboarding.ts`, kept behaviourally
    /// identical because people paste the same links into both clients.
    ///
    /// People paste the whole link, because the whole link is what they were
    /// sent. The last path segment is the code in `/app/invite/<code>`, in
    /// `pqp://invite/<code>`, and in a bare code (which has no segments to drop).
    static func normalizeInviteCode(_ input: String) -> String {
        let trimmed = input.trimmingCharacters(in: .whitespacesAndNewlines)
        let withoutQuery = trimmed.split(separator: "?", maxSplits: 1).first
            .map(String.init) ?? ""
        let withoutFragment = withoutQuery.split(separator: "#", maxSplits: 1).first
            .map(String.init) ?? ""
        let last = withoutFragment
            .split(whereSeparator: { $0 == "/" || $0 == "\\" })
            .last
            .map(String.init) ?? ""
        return decode(last) ?? last
    }

    // MARK: - Helpers

    private static func decode(_ segment: String) -> String? {
        segment.removingPercentEncoding ?? segment
    }

    /// The shape `parsePublicJamPath` accepts (`client/src/lib/jam-public-links.ts`).
    static func isUuid(_ text: String) -> Bool {
        text.range(
            of: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
            options: [.regularExpression, .caseInsensitive]
        ) != nil
    }

    private static func isUsableCode(_ code: String) -> Bool {
        !code.isEmpty && code.count <= maxInviteCodeLength
    }
}
