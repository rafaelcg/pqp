import SwiftUI

/// What is being reported. The server keys the two shapes on `subjectType`;
/// this is the same discriminated union with Swift's spelling.
enum ReportTarget: Identifiable, Hashable {
    case message(id: String, authorName: String)
    case user(id: String, displayName: String, serverId: String?)
    /// A whole community, reported off its directory card by somebody who has
    /// not gone inside — which is the point of it. This one does NOT reach the
    /// server's own moderators: `resolveServerSubject` routes a community report
    /// to the instance queue, because a complaint about a room is not something
    /// its owner should be the judge of.
    case community(serverId: String, name: String)
    /// A story, reported from the viewer. `serverId` is the audience it was
    /// seen through (that server's queue); nil is Amigos (the instance
    /// queue). A minor in sexual content goes to the instance either way.
    case story(id: String, authorName: String, serverId: String?)
    /// A Baú post, or one comment under it. Id only: the server reads the
    /// community, the author and the destination from the post itself (a Baú
    /// in a community goes to the instance queue, like a community report).
    case bauPost(id: String, authorName: String)
    case bauComment(id: String, authorName: String)
    /// A Jam song, or one part of it. See `JamReport.swift` for where it goes.
    case jam(JamReportSubject)

    var id: String {
        switch self {
        case .jam(let subject): subject.trackId.map { "jam-part-\($0)" } ?? "jam-song-\(subject.songId)"
        case .bauPost(let id, _): "bau-post-\(id)"
        case .bauComment(let id, _): "bau-comment-\(id)"
        case .story(let id, _, _): "story-\(id)"
        case .message(let id, _): "message-\(id)"
        case .user(let id, _, _): "user-\(id)"
        case .community(let serverId, _): "server-\(serverId)"
        }
    }
}

/// One report flow for both subjects: pick a reason, optionally say more,
/// submit. A duplicate report answers 200 and reads as success here too —
/// "we already have this" is not a failure the reporter can act on.
struct ReportSheet: View {
    @Environment(SessionStore.self) private var session
    @Environment(\.dismiss) private var dismiss
    let target: ReportTarget

    @State private var reason: ReportReason?
    @State private var details = ""
    @State private var submitting = false
    @State private var sent = false
    /// A Jam report the server did not take: said as that, never as "sent".
    @State private var notFiled: JamReportOutcome?
    @State private var error: String?

    private var subjectLine: String {
        switch target {
        case .message(_, let authorName):
            String(localized: "Report a message by \(authorName)")
        case .user(_, let displayName, _):
            String(localized: "Report \(displayName)")
        case .community(_, let name):
            String(localized: "Report the community \(name)")
        case .story(_, let authorName, _):
            String(localized: "Report a story by \(authorName)")
        case .bauPost(_, let authorName):
            String(localized: "Report a post by \(authorName)")
        case .bauComment(_, let authorName):
            String(localized: "Report a comment by \(authorName)")
        case .jam(let subject):
            // Two names people typed in one sentence: each is isolated.
            if subject.trackId == nil {
                String(localized: "Report the song \(JamBidi.isolate(subject.songTitle)) by \(JamBidi.isolate(subject.authorName))")
            } else {
                String(localized: "Report the part by \(JamBidi.isolate(subject.authorName)) in \(JamBidi.isolate(subject.songTitle))")
            }
        }
    }

    /// A story lists the reason that skips the server's staff first, the
    /// way the design puts it; everything else keeps the shared order.
    private var reasons: [ReportReason] {
        if case .story = target {
            return [.minorSexual, .sexualContent, .harassment, .hateSpeech, .violence, .spam, .other]
        }
        return ReportReason.allCases
    }

    private var isStory: Bool {
        if case .story = target { return true }
        return false
    }

    private var jam: JamReportSubject? {
        if case .jam(let subject) = target { return subject }
        return nil
    }

    var body: some View {
        NavigationStack {
            ZStack {
                Palette.ink.ignoresSafeArea()

                if sent {
                    VStack(spacing: 12) {
                        Image(systemName: "checkmark.circle")
                            .font(.system(size: 40))
                            .foregroundStyle(Palette.success)
                        Text("Report sent")
                            .font(Typography.title(20))
                            .foregroundStyle(Palette.paper)
                        Text("The pqp team reviews reports within 24 hours. You won't be named to the person you reported.")
                            .font(Typography.callout)
                            .foregroundStyle(Palette.paperMuted)
                            .multilineTextAlignment(.center)
                            .frame(maxWidth: 300)
                        Button("Done") { dismiss() }
                            .buttonStyle(PrimaryButtonStyle())
                            .padding(.horizontal, 24)
                            .padding(.top, 8)
                    }
                } else if let notFiled, let jam {
                    JamReportNotFiled(outcome: notFiled, subject: jam) { dismiss() }
                } else {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 14) {
                            Text(subjectLine)
                                .font(Typography.bodyMedium)
                                .foregroundStyle(Palette.paper)
                                .accessibilityLabel(Text(verbatim: JamBidi.clean(subjectLine)))

                            if jam != nil {
                                Text("The song's name and link go with your report.")
                                    .font(Typography.callout)
                                    .foregroundStyle(Palette.paperMuted)
                            }

                            if isStory {
                                Text("While someone reviews it, the story won't disappear, even after 24 h. Only moderators see it.")
                                    .font(Typography.callout)
                                    .foregroundStyle(Palette.paperMuted)
                            }

                            SectionLabel(text: String(localized: "Why?"))

                            VStack(spacing: 6) {
                                ForEach(reasons) { choice in
                                    Button {
                                        reason = choice
                                    } label: {
                                        HStack {
                                            VStack(alignment: .leading, spacing: 2) {
                                                Text(choice.label)
                                                    .font(Typography.body)
                                                    .foregroundStyle(Palette.paper)
                                                if choice == .minorSexual {
                                                    Text("Goes straight to the pqp team first")
                                                        .font(Typography.caption)
                                                        .foregroundStyle(Palette.paperMuted)
                                                }
                                            }
                                            Spacer()
                                            if reason == choice {
                                                Image(systemName: "checkmark.circle.fill")
                                                    .foregroundStyle(Palette.signal)
                                            }
                                        }
                                        .padding(12)
                                        .pqpSurface(cornerRadius: Metrics.cornerRadiusSmall)
                                    }
                                    .buttonStyle(.plain)
                                }
                            }

                            SectionLabel(text: String(localized: "Anything else? (optional)"))

                            TextField("What happened?", text: $details, axis: .vertical)
                                .lineLimit(3...6)
                                .font(Typography.body)
                                .foregroundStyle(Palette.paper)
                                .padding(12)
                                .pqpSurface(cornerRadius: Metrics.cornerRadiusSmall)
                                .onChange(of: details) { _, now in
                                    // The song's name and link share the field's limit.
                                    if let limit = jam?.wordsLimit, now.utf16.count > limit {
                                        details = JamReportSubject.cut(now, to: limit)
                                    }
                                }

                            if let error {
                                Text(error)
                                    .font(Typography.callout)
                                    .foregroundStyle(Palette.danger)
                            }

                            Button(submitting ? "Sending…" : "Send report") {
                                Task { await submit() }
                            }
                            .buttonStyle(PrimaryButtonStyle(isEnabled: reason != nil))
                            .disabled(reason == nil || submitting)
                            .padding(.top, 6)
                        }
                        .padding(.horizontal, Metrics.hPadding)
                        .padding(.top, 12)
                    }
                }
            }
            .navigationTitle("Report")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Cancel") { dismiss() }.tint(Palette.paperMuted)
                }
            }
        }
    }

    private func submit() async {
        guard let reason else { return }
        submitting = true
        error = nil
        let trimmed = details.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            switch target {
            case .message(let id, _):
                try await session.api.reportMessage(
                    messageId: id, reason: reason.rawValue,
                    details: trimmed.isEmpty ? nil : trimmed
                )
            case .user(let id, _, let serverId):
                try await session.api.reportUser(
                    userId: id, serverId: serverId, reason: reason.rawValue,
                    details: trimmed.isEmpty ? nil : trimmed
                )
            case .community(let serverId, _):
                try await session.api.reportCommunity(
                    serverId: serverId, reason: reason.rawValue,
                    details: trimmed.isEmpty ? nil : trimmed
                )
            case .story(let id, _, let serverId):
                try await session.api.reportStory(
                    storyId: id, serverId: serverId, reason: reason.rawValue,
                    details: trimmed.isEmpty ? nil : trimmed
                )
            case .bauPost(let id, _):
                try await session.api.reportBauPost(
                    postId: id, reason: reason.rawValue,
                    details: trimmed.isEmpty ? nil : trimmed
                )
            case .bauComment(let id, _):
                try await session.api.reportBauComment(
                    commentId: id, reason: reason.rawValue,
                    details: trimmed.isEmpty ? nil : trimmed
                )
            case .jam(let subject):
                let outcome = try await session.api.reportJam(
                    subject, reason: reason.rawValue, details: trimmed.isEmpty ? nil : trimmed
                )
                guard outcome == .filed else {
                    notFiled = outcome
                    submitting = false
                    return
                }
            }
            sent = true
        } catch {
            if let shown = error.userFacingMessage { self.error = shown }
        }
        submitting = false
    }
}

/// A Jam report the server had no room for: a report about the same person is
/// still open, or they left the server. Says so and gives the address that works.
private struct JamReportNotFiled: View {
    let outcome: JamReportOutcome
    let subject: JamReportSubject
    let onDone: () -> Void

    private var explanation: String {
        let name = JamBidi.isolate(subject.authorName)
        return outcome == .alreadyOpen
            ? String(localized: "You already have an open report about \(name), and this one was not added to it. Email us about this one.")
            : String(localized: "\(name) is not in this server anymore, so the report could not be sent from here. Email us instead.")
    }

    /// The mail opens with the song already named.
    private var mail: URL {
        var parts = URLComponents(url: LegalLinks.contact, resolvingAgainstBaseURL: false)
        parts?.queryItems = [
            URLQueryItem(name: "subject", value: String(localized: "Report")),
            URLQueryItem(name: "body", value: subject.detailsHeader + "\n\n"),
        ]
        return parts?.url ?? LegalLinks.contact
    }

    var body: some View {
        VStack(spacing: 12) {
            Image(systemName: "exclamationmark.circle")
                .font(.system(size: 40))
                .foregroundStyle(Palette.warning)
            Text("This report was not sent")
                .font(Typography.title(20))
                .foregroundStyle(Palette.paper)
            Text(verbatim: explanation)
                .font(Typography.callout)
                .foregroundStyle(Palette.paperMuted)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 300)
                .accessibilityLabel(Text(verbatim: JamBidi.clean(explanation)))
            Link(destination: mail) { Text("Email \(LegalLinks.contactAddress)") }
                .buttonStyle(PrimaryButtonStyle())
                .padding(.horizontal, 24)
                .padding(.top, 8)
            Button("Done", action: onDone)
                .buttonStyle(SecondaryButtonStyle())
                .padding(.horizontal, 24)
        }
    }
}
