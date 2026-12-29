import Foundation
import SwiftUI

// REPORTING A JAM SONG, OR ONE PART OF IT, and the way to the person behind it.
// Offered on everything somebody ELSE put there: a wall tile, a search result,
// the song's own menu, a lane, another take, and a part waiting for an answer.
//
// Where a report goes is the server's to decide, and there are two doors:
//
//  1. A song that is PUBLIC has its own (`POST /api/jam-public/reports`, the one
//     the web uses): the pqp team's queue, counted per song. The phone does not
//     guess whether a song is public, it asks there first, and a refusal (404,
//     or 403 with the feature off) means it is not.
//  2. A song that lives only in a channel has no report subject of its own on the
//     server. The report is about its AUTHOR, in this server, and the song is
//     named and linked in the details, so whoever reads it can open it.
//
// The second door holds ONE open report per person and server: another one is
// answered with the report that is already there and nothing is written. A
// person who reported song A and now reports song B by the same author must not
// be told "sent", so `reportJam` reads the answer back and says which it was.

/// The song or the part, with what a report has to name.
struct JamReportSubject: Hashable, Sendable {
    let songId: String
    let songTitle: String
    let channelId: String
    let serverId: String
    /// Nil when it is the whole song.
    let trackId: String?
    let instrument: JamInstrument?
    let authorId: String
    let authorName: String
    let authorAvatarUrl: String?

    /// The whole song. Nil on the viewer's own, and on one whose author's
    /// account is gone: there is nobody left to report.
    static func song(_ song: JamSongSummary, viewerId: String?) -> JamReportSubject? {
        guard let viewerId, let authorId = song.authorId, authorId != viewerId else { return nil }
        return JamReportSubject(
            songId: song.id, songTitle: JamBidi.clean(song.title), channelId: song.channelId,
            serverId: song.serverId, trackId: nil, instrument: nil, authorId: authorId,
            authorName: JamBidi.clean(song.authorName ?? "?"), authorAvatarUrl: song.authorAvatarUrl
        )
    }

    /// One person's part. Nil on the viewer's own.
    static func part(_ track: JamTrack, of song: JamSongSummary, viewerId: String?) -> JamReportSubject? {
        guard let viewerId, track.authorId != viewerId else { return nil }
        return JamReportSubject(
            songId: song.id, songTitle: JamBidi.clean(song.title), channelId: song.channelId,
            serverId: song.serverId, trackId: track.id, instrument: track.instrument,
            authorId: track.authorId, authorName: JamBidi.clean(track.displayName),
            authorAvatarUrl: track.authorAvatarUrl
        )
    }

    var profile: ProfileSubject {
        ProfileSubject(id: authorId, displayName: authorName, tag: nil, avatarUrl: authorAvatarUrl)
    }

    /// The first lines of a report about the author: what it is about, and where.
    /// Not translated: it is read by whoever answers the report.
    var detailsHeader: String {
        var line = "Jam: \"\(songTitle)\""
        if let trackId { line += ", \(instrument?.rawValue ?? "part") (\(trackId))" }
        let link = JamLinks.song(serverId: serverId, channelId: channelId, songId: songId)
        return line + "\n" + (link?.absoluteString ?? songId)
    }

    /// `REPORT_DETAILS_MAX_LENGTH` in `packages/shared/src/reports.ts`.
    static let detailsMax = 1000

    /// How much the person may write, so the header always fits beside it.
    var wordsLimit: Int { max(0, Self.detailsMax - detailsHeader.utf16.count - 2) }

    /// `text` cut to `limit` UTF-16 units without splitting a character.
    static func cut(_ text: String, to limit: Int) -> String {
        var kept = text
        while kept.utf16.count > limit { kept.removeLast() }
        return kept
    }

    func details(words: String?) -> String {
        guard let words, !words.isEmpty else { return detailsHeader }
        return detailsHeader + "\n\n" + words
    }
}

/// What became of a report.
enum JamReportOutcome: Equatable, Sendable {
    /// It is in the queue (or this very song or part already was).
    case filed
    /// An open report about this person exists and this song was not added to it.
    case alreadyOpen
    /// The author is not reachable from here any more (they left the server).
    case unreachable
}

extension APIClient {
    func reportJam(_ subject: JamReportSubject, reason: String, details: String?) async throws -> JamReportOutcome {
        do {
            struct Body: Encodable {
                let songId: String
                let trackId: String?
                let reason: String
                let details: String?
            }
            let _: EmptyResponse = try await post(
                "/api/jam-public/reports",
                body: Body(songId: subject.songId, trackId: subject.trackId, reason: reason, details: details)
            )
            return .filed
        } catch APIError.notFound {
            // Not a public song, or a part of one that is not public.
        } catch APIError.server(let status, _) where status == 403 {
            // Public jams are off on this deployment.
        }
        do {
            return try await reportJamAuthor(subject, serverId: subject.serverId, reason: reason, details: details)
        } catch APIError.notFound {
            // They left the server. The two may still share another place, and a
            // report with no server goes to the pqp team.
        }
        do {
            return try await reportJamAuthor(subject, serverId: nil, reason: reason, details: details)
        } catch APIError.notFound {
            return .unreachable
        }
    }

    private func reportJamAuthor(
        _ subject: JamReportSubject, serverId: String?, reason: String, details: String?
    ) async throws -> JamReportOutcome {
        struct Body: Encodable {
            let subjectType = "user"
            let userId: String
            let serverId: String?
            let reason: String
            let details: String
        }
        struct Response: Decodable {
            struct Report: Decodable { let details: String? }
            let report: Report
        }
        let response: Response = try await post(
            "/api/reports",
            body: Body(
                userId: subject.authorId, serverId: serverId, reason: reason,
                details: subject.details(words: details)
            )
        )
        // A duplicate is answered with the report that already stands.
        let stands = response.report.details ?? ""
        return stands.hasPrefix(subject.detailsHeader) ? .filed : .alreadyOpen
    }
}

// MARK: - The menu

/// What a menu asks its screen to open.
enum JamPersonAction {
    case profile(JamReportSubject)
    case report(JamReportSubject)
}

/// The two rows every menu on somebody else's song or part carries: their
/// profile (where Block is) and Report. Draws nothing for the viewer's own.
struct JamPersonMenuItems: View {
    let subject: JamReportSubject?
    let action: (JamPersonAction) -> Void

    var body: some View {
        if let subject {
            Button { action(.profile(subject)) } label: {
                Label("Open \(subject.authorName)'s profile", systemImage: "person.crop.circle")
            }
            .accessibilityIdentifier("jam.person.profile")
            Button { action(.report(subject)) } label: {
                Label("Report", systemImage: "flag")
            }
            .accessibilityIdentifier("jam.person.report")
        }
    }
}

/// The sheets those rows open, once per screen.
struct JamPersonSheets: ViewModifier {
    @Binding var action: JamPersonAction?
    let server: Server

    private var report: Binding<ReportTarget?> {
        Binding(
            get: { if case .report(let subject)? = action { .jam(subject) } else { nil } },
            set: { if $0 == nil { action = nil } }
        )
    }

    private var profile: Binding<ProfileSubject?> {
        Binding(
            get: { if case .profile(let subject)? = action { subject.profile } else { nil } },
            set: { if $0 == nil { action = nil } }
        )
    }

    func body(content: Content) -> some View {
        content
            .sheet(item: report) { ReportSheet(target: $0) }
            // No conversation to push from inside a jam, so Message is not offered.
            .sheet(item: profile) { UserProfileSheet(subject: $0, server: server) }
    }
}
