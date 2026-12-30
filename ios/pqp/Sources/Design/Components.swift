import SwiftUI

/// The primary action. Signal-on-ink, which is the one place the loud colour
/// carries a whole surface.
struct PrimaryButtonStyle: ButtonStyle {
    var isEnabled: Bool = true

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(Typography.bodyMedium)
            .foregroundStyle(Palette.onSignal)
            .frame(maxWidth: .infinity)
            .lookRowHeight(52)
            .background(
                RoundedRectangle(cornerRadius: Metrics.cornerRadius, style: .continuous)
                    .fill(isEnabled ? Palette.signalFill : Palette.surfaceRaised)
            )
            .opacity(isEnabled ? 1 : 0.6)
            // Scale rather than opacity for the press: on a dark ground an
            // opacity dip reads as the button breaking rather than depressing.
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .animation(Motion.press, value: configuration.isPressed)
    }
}

struct SecondaryButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(Typography.bodyMedium)
            .foregroundStyle(Palette.paper)
            .frame(maxWidth: .infinity)
            .lookRowHeight(52)
            .background(
                RoundedRectangle(cornerRadius: Metrics.cornerRadius, style: .continuous)
                    .fill(Palette.surfaceRaised)
            )
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .animation(Motion.press, value: configuration.isPressed)
    }
}

/// Motion vocabulary.
///
/// One spring for interface transitions and one, snappier, for touch feedback.
/// Two curves used consistently read as intentional; a different duration per
/// call site reads as noise.
enum Motion {
    static let standard = Animation.spring(response: 0.42, dampingFraction: 0.82)
    static let gentle = Animation.spring(response: 0.6, dampingFraction: 0.9)
    static let press = Animation.spring(response: 0.22, dampingFraction: 0.7)

    /// Staggered entrance delay. Capped so a long list does not turn the
    /// last row's arrival into a wait.
    static func stagger(_ index: Int, step: Double = 0.06, cap: Double = 0.5) -> Double {
        min(Double(index) * step, cap)
    }
}

/// A monogram avatar. Colour is derived from the identifier so the same person
/// is the same colour everywhere without the server sending one.
struct Avatar: View {
    let name: String
    let seed: String
    var size: CGFloat = 40
    var isSpeaking: Bool = false
    /// A real avatar when the account has one; the monogram is the fallback,
    /// not the feature. Passed as the raw string the API sent — a nil or junk
    /// URL just means the monogram shows, never a broken frame.
    var url: String? = nil
    /// A server's mark. The new look draws it as a rounded square, so a place
    /// and a person are told apart by their shape.
    var isServer: Bool = false

    static func outline(size: CGFloat, isServer: Bool) -> AnyShape {
        isServer && LookStore.shared.look == .pqp
            ? AnyShape(RoundedRectangle(cornerRadius: size * 0.3, style: .continuous))
            : AnyShape(Circle())
    }

    private var initials: String { Avatar.initials(of: name) }

    /// The monogram of a name: the first letter of its first two words, or "?".
    /// Static so the rule can be pinned without drawing a view.
    static func initials(of name: String) -> String {
        let parts = name.split(separator: " ").prefix(2)
        let letters = parts.compactMap { $0.first.map(String.init) }
        return letters.isEmpty ? "?" : letters.joined().uppercased()
    }

    /// Static so anything else that wants to be "this person's colour" — the
    /// banner on their profile, for one — derives the same hue from the same id
    /// rather than picking its own and drifting.
    static func hue(seed: String) -> Double {
        // Stable, cheap, and evenly spread — a plain sum clusters similar ids.
        var hash: UInt64 = 5381
        for byte in seed.utf8 {
            hash = (hash &* 33) &+ UInt64(byte)
        }
        return Double(hash % 360) / 360
    }

    private var hue: Double { Avatar.hue(seed: seed) }

    private var imageUrl: URL? { Avatar.resolve(url) }

    /// What the API sent, turned into something an image view may be pointed at.
    ///
    /// Three shapes arrive and only three, matching `resolveAvatarUrl` in the
    /// web client:
    ///
    ///  - `/api/avatars/…` — an avatar uploaded to this deployment. The server
    ///    emits it root-relative because it does not know its own public origin
    ///    (see `avatarPath` in packages/shared), so the backend's base URL is
    ///    what completes it here. A device build points at a Mac on the LAN and
    ///    a release build at api.pqp.gg; a bare path would resolve against
    ///    neither.
    ///  - an absolute `https` URL — a Clerk picture, a preset, a typed link.
    ///  - anything else, which is refused and shows the monogram.
    ///
    /// `http` is refused along with everything else: ATS blocks it on a release
    /// build anyway, so accepting it here would only mean a picture that works
    /// in the simulator and silently does not on a phone. The one exception is
    /// the *backend's own* base URL, which is `http://` for local development —
    /// and that is not a scheme decision made about a URL somebody typed.
    static func resolve(_ raw: String?, backend: Backend = .current) -> URL? {
        guard let raw, !raw.isEmpty else { return nil }
        if raw.hasPrefix("/") {
            return URL(string: raw, relativeTo: backend.apiBaseURL)
        }
        guard let parsed = URL(string: raw), parsed.scheme == "https" else { return nil }
        return parsed
    }

    /// The picture to ask for, given how big it will be drawn.
    ///
    /// A picture that came with the sign-in (Google, Discord, X) lives on
    /// Clerk's image host, which sends the original, often 1000 pixels wide,
    /// unless the address says a size. Two sizes and no more, so every list
    /// shares one download, each at least three times the drawn size. Any other
    /// host is left alone. The web client's rule (`avatarAtDrawnSize` in
    /// client/src/lib/avatar.ts).
    static func atDrawnSize(_ url: URL, points: CGFloat) -> URL {
        guard url.scheme == "https", url.host() == "img.clerk.com", url.query() == nil, points <= 80 else { return url }
        let pixels = points <= 40 ? 128 : 256
        return URL(string: "\(url.absoluteString)?width=\(pixels)&height=\(pixels)&fit=crop") ?? url
    }

    var body: some View {
        ZStack {
            monogram
            if let imageUrl {
                let sized = Avatar.atDrawnSize(imageUrl, points: size)
                CachedImage(key: sized.absoluteString, url: sized, maxEdge: size, fill: true) { phase in
                    if let image = phase.image {
                        image.resizable().scaledToFill()
                    } else if phase.error != nil, sized != imageUrl {
                        // The small copy could not be had: the original gets its turn.
                        CachedImage(key: imageUrl.absoluteString, url: imageUrl, maxEdge: size, fill: true) { phase in
                            if let image = phase.image {
                                image.resizable().scaledToFill()
                            } else {
                                Color.clear
                            }
                        }
                    } else {
                        // The monogram underneath is the placeholder.
                        Color.clear
                    }
                }
                .frame(width: size, height: size)
                .clipShape(Avatar.outline(size: size, isServer: isServer))
            }
        }
        .overlay(
            Circle()
                .strokeBorder(Palette.speaking, lineWidth: isSpeaking ? 2.5 : 0)
                .padding(-3)
        )
        .animation(Motion.standard, value: isSpeaking)
    }

    private var monogram: some View {
        Text(initials)
            .font(.system(size: size * 0.38, weight: .bold, design: .rounded))
            .foregroundStyle(Palette.onSignal)
            .frame(width: size, height: size)
            .background(
                Avatar.outline(size: size, isServer: isServer).fill(
                    Color(hue: hue, saturation: 0.55, brightness: 0.82)
                )
            )
    }
}

/// A section heading, matching the web sidebar's rhythm.
struct SectionLabel: View {
    let text: String

    var body: some View {
        SectionLabelText(text: text)
            .foregroundStyle(Palette.paperMuted)
    }
}

/// The type of a section heading without its colour: spaced capitals in
/// classic, the words as written in the new look.
struct SectionLabelText: View {
    @Environment(\.appLook) private var look
    let text: String

    var body: some View {
        Text(look == .pqp ? text : text.uppercased())
            .font(Typography.section)
            .tracking(look == .pqp ? 0 : 1.2)
    }
}

/// Shown wherever a list can legitimately be empty. Empty states are a place
/// products usually say nothing; saying something specific is most of the
/// difference between "broken" and "ready".
struct EmptyState: View {
    let icon: String
    /// Keys, not strings — the literals at call sites are what the string
    /// catalog translates, and a `String` parameter silently opts out of that.
    let title: LocalizedStringKey
    let message: LocalizedStringKey
    var actionTitle: LocalizedStringKey?
    var action: (() -> Void)?

    var body: some View {
        VStack(spacing: 14) {
            Image(systemName: icon)
                .font(.system(size: 34, weight: .light))
                .foregroundStyle(Palette.paperMuted)

            Text(title)
                .font(Typography.title(20))
                .foregroundStyle(Palette.paper)
                .multilineTextAlignment(.center)

            Text(message)
                .font(Typography.callout)
                .foregroundStyle(Palette.paperMuted)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 280)

            if let actionTitle, let action {
                Button(actionTitle, action: action)
                    .buttonStyle(PrimaryButtonStyle())
                    .frame(maxWidth: 220)
                    .padding(.top, 4)
            }
        }
        .padding(32)
        .frame(maxWidth: .infinity)
    }
}

/// Three dots that rise in sequence — the same typing motif as the app icon.
struct TypingDots: View {
    @State private var phase = 0.0

    var body: some View {
        HStack(spacing: 3) {
            ForEach(0..<3, id: \.self) { index in
                Circle()
                    .fill(Palette.paperMuted)
                    .frame(width: 5, height: 5)
                    .offset(y: offset(for: index))
            }
        }
        .onAppear {
            withAnimation(.easeInOut(duration: 0.6).repeatForever(autoreverses: true)) {
                phase = 1
            }
        }
    }

    private func offset(for index: Int) -> CGFloat {
        // The per-dot delay comes from sampling the same phase at three points
        // rather than three animations, which keeps them locked together.
        let shifted = phase - Double(index) * 0.18
        return -3 * CGFloat(max(0, sin(shifted * .pi)))
    }
}
