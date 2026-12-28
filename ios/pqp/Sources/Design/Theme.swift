import SwiftUI
import UIKit

/// The pqp palette, carried over from `client/src/index.css`.
///
/// The web app defines these in oklch; they are converted here to sRGB rather
/// than approximated by eye, so the two clients are the same product rather
/// than two things that look similar.
enum Palette {
    // Each token is `classic` first, today's value untouched, then the new look
    // as `page` and `frame` pairs of (dark, light). The new look's numbers are
    // the `[data-appearance="pqp"]` blocks of `client/src/index.css`, which are
    // the source of truth; `LookTests` measures the text pairs.

    /// oklch(0.16 0.012 250) — the app background.
    static let ink = token(rgb(0.035, 0.055, 0.071), page: (0x1A1D1C, 0xFCFDFA), frame: (0x0A2A22, 0xDCEBDD))
    /// `ink` of the green frame, for a bar: UIKit resolves a bar's background
    /// outside the view tree, where the frame is not known.
    static let frameInk = token(rgb(0.035, 0.055, 0.071), page: (0x0A2A22, 0xDCEBDD), frame: (0x0A2A22, 0xDCEBDD))
    /// oklch(0.13 0.012 250) — the rail, one step deeper than the ground.
    /// The new look has no deeper step: a bar is the page it belongs to.
    static let inkDeep = token(rgb(0.020, 0.031, 0.047), page: (0x1A1D1C, 0xFCFDFA), frame: (0x0A2A22, 0xDCEBDD))
    /// oklch(0.20 0.014 250)
    static let surface = token(rgb(0.071, 0.094, 0.114), page: (0x292E2C, 0xE9EFE6), frame: (0x12382D, 0xCBDFCE))
    /// oklch(0.24 0.016 250)
    static let surfaceRaised = token(rgb(0.110, 0.137, 0.161), page: (0x363C3A, 0xDBE4D8), frame: (0x1B493B, 0xFFFFFF))
    /// oklch(0.30 0.018 250)
    static let border = token(rgb(0.169, 0.204, 0.235), page: (0x363C3A, 0xD5DED2), frame: (0x1D4639, 0xBCD3C1))

    /// oklch(0.88 0.19 125) — the one loud colour. Used sparingly and never
    /// as a background for long-form text. As TEXT, an icon or a tint; under a
    /// label it is `signalFill`, because lime cannot be read on paper.
    static let signal = token(rgb(0.733, 0.925, 0.298), page: (0xC6F24E, 0x3C5A00), frame: (0xC6F24E, 0x35500A))
    static let signalDim = token(rgb(0.573, 0.749, 0.208), page: (0xB2DC3F, 0x2E4600), frame: (0xB2DC3F, 0x2E4600))

    /// oklch(0.93 0.015 95) — warm white, not pure, so it sits on the cool
    /// ground without vibrating.
    static let paper = token(rgb(0.941, 0.933, 0.910), page: (0xF3F5F0, 0x17211C), frame: (0xF1F7EC, 0x12271E))
    static let paperMuted = token(rgb(0.714, 0.706, 0.686), page: (0xB4BBB6, 0x54625A), frame: (0xA9C6B7, 0x3F5D50))
    static let paperSubtle = token(rgb(0.827, 0.816, 0.796), page: (0xD5DAD4, 0x37433C), frame: (0xD0E0D4, 0x274135))

    // `danger` in dark and `success` in light are one step off the web's: the
    // phone sets them as small text on the raised surface, where the web's own
    // values measure under 4.5:1.
    static let danger = token(rgb(0.937, 0.325, 0.314), page: (0xFF9184, 0xB3382A), frame: (0xFF9184, 0x8A2417))
    static let warning = token(rgb(0.976, 0.749, 0.286), page: (0xFFD566, 0x6B4E00), frame: (0xFFD566, 0x6B4E00))
    static let success = token(rgb(0.400, 0.831, 0.459), page: (0x6FD39A, 0x176745), frame: (0x6FD39A, 0x155F40))

    // MARK: Fills and what sits on them
    //
    // In classic a fill and a text of the same meaning are one colour. On paper
    // they cannot be: a filled button stays lime or coral with dark ink in both
    // brightnesses, while the text role goes dark.

    static let signalFill = token(rgb(0.733, 0.925, 0.298), both: 0xC6F24E)
    static let onSignal = token(rgb(0.020, 0.031, 0.047), both: 0x10241B)
    static let dangerFill = token(rgb(0.937, 0.325, 0.314), both: 0xFF7B6B)
    static let onDanger = token(rgb(0.020, 0.031, 0.047), both: 0x2B0C07)
    /// The white (or warm white) ink classic sets on a red badge.
    static let onDangerBadge = token(.white, both: 0x2B0C07)
    static let onLiveBadge = token(rgb(0.941, 0.933, 0.910), both: 0x2B0C07)
    /// "The picture only, without sound": red in the new look, where missing
    /// sound is always red.
    static let noSoundFill = token(rgb(0.733, 0.925, 0.298), both: 0xFF7B6B)
    /// Ink on a black scrim over a picture, which is black in light too.
    static let onPicture = token(rgb(0.941, 0.933, 0.910), both: 0xF3F5F0)
    static let onPictureMuted = token(rgb(0.714, 0.706, 0.686), both: 0xD5DAD4)
    /// Behind a name on a banner: the name is dark on paper, so its halo is paper.
    static let bannerHalo = token(.black, page: (0x000000, 0xFCFDFA), frame: (0x000000, 0xDCEBDD))
    static let warningFill = token(rgb(0.976, 0.749, 0.286), both: 0xFFD566)
    static let successFill = token(rgb(0.400, 0.831, 0.459), both: 0x6FD39A)

    /// A count of mentions. Lime in classic; coral in the new look, where lime
    /// means "you are here" or "do this".
    static let countFill = token(rgb(0.733, 0.925, 0.298), both: 0xFF7B6B)
    static let onCount = token(rgb(0.020, 0.031, 0.047), both: 0x2B0C07)

    /// The ink on a count that names nobody (`UnreadBadge`), which sits on
    /// `paperMuted`.
    static let onQuietCount = token(rgb(0.020, 0.031, 0.047), page: (0x1A1D1C, 0xFCFDFA), frame: (0x0A2A22, 0xFFFFFF))

    /// The chosen chip, the channel you are in. A plain step of the surface in
    /// the new look: a lime wash over green or charcoal turns olive.
    static let selected = token(
        rgb(0.733, 0.925, 0.298, alpha: 0.16), page: (0x363C3A, 0xDBE4D8), frame: (0x1B493B, 0xFFFFFF)
    )
    /// The label on `selected`.
    static let onSelected = token(rgb(0.733, 0.925, 0.298), page: (0xF3F5F0, 0x17211C), frame: (0xF1F7EC, 0x12271E))
    /// A chip that is not chosen: one step under `selected`.
    static let chip = token(rgb(0.110, 0.137, 0.161), page: (0x292E2C, 0xE9EFE6), frame: (0x12382D, 0xCBDFCE))
    /// An empty voice room: quieter than the rest of the list. The new look
    /// keeps it readable instead of fading it below the contrast floor.
    static let paperQuiet = token(rgb(0.714, 0.706, 0.686, alpha: 0.75), page: (0xB4BBB6, 0x54625A), frame: (0xA9C6B7, 0x3F5D50))
    /// Around somebody who is talking.
    static let speaking = token(rgb(0.733, 0.925, 0.298), page: (0xC6F24E, 0x7FA71A), frame: (0xC6F24E, 0x7FA71A))
    /// The edge of a card. The new look tells a card apart by its step.
    static let cardEdge = Color(uiColor: UIColor { traits in
        traits.appLook == .pqp ? .clear : rgb(0.169, 0.204, 0.235)
    })

    /// A message that names you, its bar, and the name itself. Only the new
    /// look draws these, and they are the warm yellow, never the accent.
    static let mentionRow = token(.clear, both: (0x332E1C, 0xFFF2C7))
    static let mentionBar = token(.clear, both: (0xFFD566, 0x6B4E00))
    static let mentionChip = token(.clear, both: (0x5C4F2B, 0xECDDAB))
    static let onMention = token(rgb(0.941, 0.933, 0.910), both: (0xFFD566, 0x6B4E00))

    static let reactionMine = token(rgb(0.071, 0.094, 0.114), page: (0x363C3A, 0xDBE4D8), frame: (0x1B493B, 0xFFFFFF))
    static let reactionCount = token(rgb(0.714, 0.706, 0.686), page: (0xD5DAD4, 0x37433C), frame: (0xD0E0D4, 0x274135))

    /// Dice and playing cards are paper in both brightnesses.
    static let dieFace = token(rgb(0.941, 0.933, 0.910), both: 0xFCFDFA)
    static let dieInk = token(rgb(0.035, 0.055, 0.071), both: 0x17211C)
    static let dieHigh = token(rgb(0.733, 0.925, 0.298), both: 0x3C5A00)
    static let dieLow = token(rgb(0.937, 0.325, 0.314), both: 0xB3382A)

    // MARK: Building a token

    typealias Pair = (dark: UInt32, light: UInt32)

    private static func rgb(_ red: CGFloat, _ green: CGFloat, _ blue: CGFloat, alpha: CGFloat = 1) -> UIColor {
        UIColor(red: red, green: green, blue: blue, alpha: alpha)
    }

    private static func hex(_ value: UInt32) -> UIColor {
        UIColor(
            red: CGFloat((value >> 16) & 0xFF) / 255,
            green: CGFloat((value >> 8) & 0xFF) / 255,
            blue: CGFloat(value & 0xFF) / 255,
            alpha: 1
        )
    }

    private static func token(_ classic: UIColor, page: Pair, frame: Pair) -> Color {
        let pageDark = hex(page.dark), pageLight = hex(page.light)
        let frameDark = hex(frame.dark), frameLight = hex(frame.light)
        return Color(uiColor: UIColor { traits in
            guard traits.appLook == .pqp else { return classic }
            let light = traits.userInterfaceStyle == .light
            switch traits.appFrame {
            case .page: return light ? pageLight : pageDark
            case .sidebar: return light ? frameLight : frameDark
            }
        })
    }

    private static func token(_ classic: UIColor, both: Pair) -> Color {
        token(classic, page: both, frame: both)
    }

    private static func token(_ classic: UIColor, both: UInt32) -> Color {
        token(classic, page: (both, both), frame: (both, both))
    }
}

/// Type scale.
///
/// Classic maps onto the system faces deliberately: rounded and heavy for
/// display, which is the closest the platform gets to the web's geometric
/// weight, and the default text face for reading, at fixed sizes.
///
/// The new look is Onest for text and Parkinsans for headings, bundled from the
/// web's own files (`Resources/Fonts`), and every size follows Dynamic Type.
enum Typography {
    static func display(_ size: CGFloat) -> Font {
        isNew ? parkinsans(size, .extraBold) : .system(size: size, weight: .heavy, design: .rounded)
    }

    static func title(_ size: CGFloat) -> Font {
        isNew ? parkinsans(size, .bold) : .system(size: size, weight: .bold, design: .rounded)
    }

    /// Text at a size the scale below has no name for. In classic it is exactly
    /// `.system(size:weight:)`. For words only: a symbol keeps `.system`, whose
    /// weights the bundled face does not have.
    static func text(_ size: CGFloat, _ weight: Font.Weight = .regular) -> Font {
        isNew ? onest(size, weight) : .system(size: size, weight: weight)
    }

    static var body: Font { text(16) }
    static var bodyMedium: Font { text(16, isNew ? .semibold : .medium) }
    static var callout: Font { text(14) }
    static var caption: Font { text(isNew ? 13 : 12, .medium) }

    /// Section labels: spaced capitals in classic, words in the new look.

    static var label: Font { text(isNew ? 12 : 11, .semibold) }
    static var section: Font { isNew ? onest(13, .semibold) : label }

    static var mono: Font {
        isNew ? .system(.footnote, design: .monospaced) : .system(size: 13, design: .monospaced)
    }

    // MARK: The bundled faces

    private static var isNew: Bool { LookStore.shared.look == .pqp }

    private enum Parkinsans: String { case bold = "Parkinsans-Bold", extraBold = "Parkinsans-ExtraBold" }

    private static func parkinsans(_ size: CGFloat, _ face: Parkinsans) -> Font {
        .custom(face.rawValue, size: size, relativeTo: textStyle(size))
    }

    private static func onest(_ size: CGFloat, _ weight: Font.Weight) -> Font {
        .custom(onestFace(weight), size: size, relativeTo: textStyle(size))
    }

    static func onestFace(_ weight: Font.Weight) -> String {
        switch weight {
        case .medium: "Onest-Medium"
        case .semibold: "Onest-SemiBold"
        case .bold, .heavy, .black: "Onest-Bold"
        default: "Onest-Regular"
        }
    }

    /// The system style nearest in size, which decides how fast it grows.
    private static func textStyle(_ size: CGFloat) -> Font.TextStyle {
        switch size {
        case ..<12: .caption2
        case ..<13: .caption
        case ..<15: .footnote
        case ..<17: .callout
        case ..<20: .headline
        case ..<24: .title3
        case ..<30: .title2
        default: .title
        }
    }

    /// A navigation title drawn by hand, the same as `uiTitle(17)`: one line,
    /// so it stops growing where a bar has no more room.
    static var barTitle: Font {
        uiTitle(17, style: .headline).map { Font($0) } ?? .headline
    }

    /// For the UIKit bars. Nil when the face is missing, which leaves the
    /// system's own title rather than a fallback nobody chose.
    static func uiTitle(_ size: CGFloat, style: UIFont.TextStyle) -> UIFont? {
        UIFont(name: Parkinsans.bold.rawValue, size: size).map {
            // A bar title has one line and no room to grow into.
            UIFontMetrics(forTextStyle: style).scaledFont(for: $0, maximumPointSize: size * 1.3)
        }
    }

    static func uiText(_ size: CGFloat, weight: Font.Weight) -> UIFont? {
        UIFont(name: onestFace(weight), size: size)
    }
}

enum Metrics {
    static var cornerRadius: CGFloat { isNew ? 14 : 12 }
    static var cornerRadiusSmall: CGFloat { isNew ? 10 : 8 }
    static let cornerRadiusLarge: CGFloat = 20
    static let hPadding: CGFloat = 16

    private static var isNew: Bool { LookStore.shared.look == .pqp }
}

extension View {
    /// The standard raised surface: used for cards, sheets and rows that need
    /// to lift off the ground without a drop shadow doing the work.
    func pqpSurface(cornerRadius: CGFloat = Metrics.cornerRadius) -> some View {
        background(
            RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                .fill(Palette.surface)
        )
        .overlay(
            RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                .strokeBorder(Palette.cardEdge, lineWidth: 1)
        )
    }
}
