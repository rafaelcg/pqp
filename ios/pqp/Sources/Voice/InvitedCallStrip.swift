import SwiftUI

/// Over a voice channel's transcript when an invite made in that call brought
/// this person here: who is inside, and the one button. The Swift twin of
/// `client/src/components/onboarding/call-invite-strip.tsx`. It joins nothing
/// by itself, and it is gone once they are in the call. Draws nothing in any
/// other channel.
struct InvitedCallSlot: View {
    let channel: Channel
    let serverName: String?

    @Environment(SessionStore.self) private var session
    @Environment(VoiceModel.self) private var voice
    @Environment(CallRatingModel.self) private var ratings

    private var isInRoom: Bool { voice.status == .connected && voice.channelId == channel.id }
    /// Back again after a refused microphone or a join that failed.
    private var isOffered: Bool {
        session.invitedCallId == channel.id && !(voice.holdsSeat && voice.channelId == channel.id)
    }

    var body: some View {
        VStack(spacing: 0) {
            if isOffered {
                InvitedCallStrip(
                    people: InviteCall.people(
                        session.voiceOccupancy.participants(in: channel.id),
                        selfId: session.currentUser?.id
                    ),
                    joinedServer: session.arrivalCelebration?.serverName,
                    onJoin: {
                        voice.isCollapsed = false
                        Task {
                            await voice.join(
                                channel: channel, session: session, ratings: ratings,
                                serverName: serverName
                            )
                        }
                    },
                    onDismiss: {
                        withAnimation(Motion.standard) { session.clearInvitedCall() }
                    }
                )
            }
        }
        // In the call, whichever way they got in: the offer is spent, so
        // hanging up later does not bring it back.
        .onChange(of: isInRoom, initial: true) { _, inside in
            if inside, session.invitedCallId == channel.id { session.clearInvitedCall() }
        }
    }
}

private struct InvitedCallStrip: View {
    let people: [VoiceParticipant]
    /// The server's name when first run just brought them in, else nil.
    let joinedServer: String?
    let onJoin: () -> Void
    let onDismiss: () -> Void

    @Environment(\.locale) private var locale

    /// Names said before "2 more", and faces drawn.
    private static let named = 2
    private static let faces = 3

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .center, spacing: 12) {
                if !people.isEmpty {
                    HStack(spacing: -10) {
                        ForEach(people.prefix(Self.faces)) { person in
                            Avatar(name: person.displayName, seed: person.userId, size: 36, url: person.avatarUrl)
                                .overlay(Circle().strokeBorder(Palette.surfaceRaised, lineWidth: 2))
                        }
                    }
                    // The sentence beside them already names these people.
                    .accessibilityHidden(true)
                }
                VStack(alignment: .leading, spacing: 3) {
                    title
                        .font(Typography.bodyMedium)
                        .foregroundStyle(Palette.paper)
                    detail
                        .font(Typography.caption)
                        .foregroundStyle(Palette.paperMuted)
                }
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityElement(children: .combine)
                Spacer(minLength: 0)
                Button(action: onDismiss) {
                    Image(systemName: "xmark")
                        .font(.system(size: 13, weight: .bold))
                        .foregroundStyle(Palette.paperMuted)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text("Dismiss"))
                .accessibilityIdentifier("invitedCall.dismiss")
            }
            Button(action: onJoin) {
                Label("Join the call", systemImage: "phone.fill")
            }
            .buttonStyle(PrimaryButtonStyle())
            .padding(.trailing, 12)
            .accessibilityIdentifier("invitedCall.join")
        }
        .padding(.leading, 16)
        .padding(.trailing, 4)
        .padding(.top, 8)
        .padding(.bottom, 12)
        .background(Palette.surfaceRaised)
        .overlay(alignment: .bottom) {
            Rectangle().fill(Palette.border).frame(height: 1)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("invitedCall")
    }

    private var title: Text {
        if people.isEmpty { return Text("You were invited to this call") }
        let names = joinedNames
        return people.count == 1 ? Text("\(names) is in the call") : Text("\(names) are in the call")
    }

    private var detail: Text {
        let body = people.isEmpty
            ? Text("Join and wait for the others. Your mic only opens once you join.")
            : Text("Your mic only opens once you join.")
        guard let joinedServer else { return body }
        return Text("You're in \(joinedServer)") + Text(verbatim: ". ") + body
    }

    private var joinedNames: String {
        var parts = people.prefix(Self.named).map(\.displayName)
        let extra = people.count - parts.count
        if extra > 0 { parts.append(String(localized: "\(extra) more")) }
        return parts.formatted(.list(type: .and).locale(locale))
    }
}
