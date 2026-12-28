import SwiftUI
import XCTest
@testable import pqp

/// The two looks: who gets which, that classic is still today's app to the
/// value, and that the new one can be read.
final class LookTests: XCTestCase {
    // MARK: Decoding

    private func preferences(_ json: String) throws -> UserPreferences {
        try Coding.decoder.decode(UserPreferences.self, from: Data(json.utf8))
    }

    func testOnlyPqpIsTheNewLook() throws {
        XCTAssertEqual(AppLook(appearance: try preferences(#"{"appearance":"pqp"}"#).appearance?.value), .pqp)
        for other in [#"{"appearance":"signal"}"#, #"{"appearance":"something-from-2029"}"#, #"{"appearance":""}"#, "{}"] {
            XCTAssertEqual(AppLook(appearance: try preferences(other).appearance?.value), .classic, other)
        }
    }

    func testAnUnreadableAppearanceNeverFailsTheAccount() throws {
        for odd in ["7", "null", "true", "[1]", #"{"name":"pqp"}"#] {
            let read = try preferences(#"{"muteOnJoin":true,"appearance":\#(odd)}"#)
            XCTAssertEqual(AppLook(appearance: read.appearance?.value), .classic, odd)
            XCTAssertEqual(read.muteOnJoin, true, odd)
        }
    }

    func testAWholeSaveLeavesTheLookAlone() throws {
        var saved = UserPreferences()
        saved.appearance = AppearancePreference("pqp")
        saved.theme = "light"
        saved.muteOnJoin = true
        let body = try JSONEncoder().encode(APIClient.wholeSave(of: saved))
        let keys = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any]).keys
        XCTAssertEqual(Set(keys), ["muteOnJoin"])
    }

    func testFunConfigOffersTheLookOnlyOnAnExplicitTrue() throws {
        func offered(_ json: String) throws -> Bool {
            try Coding.decoder.decode(FunConfig.self, from: Data(json.utf8)).pqpLook
        }
        XCTAssertTrue(try offered(#"{"nudge":false,"pqpLook":true}"#))
        XCTAssertFalse(try offered(#"{"nudge":true}"#))
        XCTAssertFalse(try offered(#"{"pqpLook":"true"}"#))
    }

    // MARK: Which look a session gets

    func testTheLookBelongsToTheAccount() {
        var mine = UserPreferences()
        mine.appearance = AppearancePreference("pqp")
        mine.theme = "system"
        XCTAssertEqual(LookStore.setting(phase: .ready, preferences: mine), .init(look: .pqp, brightness: .system))
        // Signed out is classic, and "not read yet" keeps what is on screen.
        XCTAssertEqual(LookStore.setting(phase: .onboarding, preferences: mine), .init())
        XCTAssertNil(LookStore.setting(phase: .loading, preferences: mine))
        XCTAssertNil(LookStore.setting(phase: .ready, preferences: nil))
    }

    @MainActor
    func testClassicStaysDarkWhateverTheThemeSays() throws {
        let store = LookStore(defaults: try scratchDefaults())
        XCTAssertEqual(store.colorScheme, .dark)
        store.apply(.init(look: .classic, brightness: .light))
        XCTAssertEqual(store.colorScheme, .dark)
        store.apply(.init(look: .pqp, brightness: .light))
        XCTAssertEqual(store.colorScheme, .light)
        store.apply(.init(look: .pqp, brightness: .system))
        XCTAssertNil(store.colorScheme)
        store.holdDark(true)
        XCTAssertEqual(store.colorScheme, .dark)
        store.holdDark(false)
        XCTAssertNil(store.colorScheme)
        XCTAssertEqual(AppBrightness(theme: nil), .dark)
        XCTAssertEqual(AppBrightness(theme: "sepia"), .dark)
    }

    @MainActor
    func testTheLastLookIsPaintedOnTheNextLaunch() throws {
        let defaults = try scratchDefaults()
        LookStore(defaults: defaults).apply(.init(look: .pqp, brightness: .light))
        XCTAssertEqual(LookStore(defaults: defaults).setting, .init(look: .pqp, brightness: .light))
        LookStore(defaults: defaults).apply(.init())
        XCTAssertEqual(LookStore(defaults: defaults).setting, .init())
    }

    func testTurningItOffGivesBackTheLookTheAccountHad() throws {
        let defaults = try scratchDefaults()
        XCTAssertEqual(LookStore.previousAppearance(for: "a", in: defaults), "signal")
        LookStore.remember(previous: "pqp", for: "a", in: defaults)
        XCTAssertEqual(LookStore.previousAppearance(for: "a", in: defaults), "signal")
        LookStore.remember(previous: "retro", for: "a", in: defaults)
        XCTAssertEqual(LookStore.previousAppearance(for: "a", in: defaults), "retro")
        XCTAssertEqual(LookStore.previousAppearance(for: "b", in: defaults), "signal")
    }

    private func scratchDefaults() throws -> UserDefaults {
        let name = "LookTests.\(UUID().uuidString)"
        addTeardownBlock { UserDefaults().removePersistentDomain(forName: name) }
        return try XCTUnwrap(UserDefaults(suiteName: name))
    }

    // MARK: Colours

    private func resolve(
        _ color: Color, _ look: AppLook, _ style: UIUserInterfaceStyle = .dark, _ frame: AppFrame = .page
    ) -> [Double] {
        let traits = UITraitCollection {
            $0.appLook = look
            $0.appFrame = frame
            $0.userInterfaceStyle = style
        }
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        UIColor(color).resolvedColor(with: traits).getRed(&r, green: &g, blue: &b, alpha: &a)
        return [r, g, b, a].map(Double.init)
    }

    /// The values `Theme.swift` had before there were two looks.
    func testClassicIsTodaysPaletteToTheValue() {
        let today: [(String, Color, [Double])] = [
            ("ink", Palette.ink, [0.035, 0.055, 0.071]),
            ("inkDeep", Palette.inkDeep, [0.020, 0.031, 0.047]),
            ("surface", Palette.surface, [0.071, 0.094, 0.114]),
            ("surfaceRaised", Palette.surfaceRaised, [0.110, 0.137, 0.161]),
            ("border", Palette.border, [0.169, 0.204, 0.235]),
            ("cardEdge", Palette.cardEdge, [0.169, 0.204, 0.235]),
            ("signal", Palette.signal, [0.733, 0.925, 0.298]),
            ("signalFill", Palette.signalFill, [0.733, 0.925, 0.298]),
            ("signalDim", Palette.signalDim, [0.573, 0.749, 0.208]),
            ("onSignal", Palette.onSignal, [0.020, 0.031, 0.047]),
            ("paper", Palette.paper, [0.941, 0.933, 0.910]),
            ("paperMuted", Palette.paperMuted, [0.714, 0.706, 0.686]),
            ("paperSubtle", Palette.paperSubtle, [0.827, 0.816, 0.796]),
            ("danger", Palette.danger, [0.937, 0.325, 0.314]),
            ("dangerFill", Palette.dangerFill, [0.937, 0.325, 0.314]),
            ("warning", Palette.warning, [0.976, 0.749, 0.286]),
            ("success", Palette.success, [0.400, 0.831, 0.459]),
            ("onPicture", Palette.onPicture, [0.941, 0.933, 0.910]),
            ("onLiveBadge", Palette.onLiveBadge, [0.941, 0.933, 0.910]),
            ("onDangerBadge", Palette.onDangerBadge, [1, 1, 1]),
            ("countFill", Palette.countFill, [0.733, 0.925, 0.298]),
            ("onCount", Palette.onCount, [0.020, 0.031, 0.047]),
        ]
        // Neither the phone's setting nor the frame may reach classic.
        for style in [UIUserInterfaceStyle.dark, .light] {
            for frame in [AppFrame.page, .sidebar] {
                for (name, color, expected) in today {
                    for (got, want) in zip(resolve(color, .classic, style, frame), expected + [1]) {
                        XCTAssertEqual(got, want, accuracy: 0.0005, name)
                    }
                }
            }
        }
    }

    private func contrast(_ a: [Double], _ b: [Double]) -> Double {
        func luminance(_ c: [Double]) -> Double {
            let l = c.prefix(3).map { $0 <= 0.04045 ? $0 / 12.92 : pow(($0 + 0.055) / 1.055, 2.4) }
            return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2]
        }
        let (x, y) = (luminance(a), luminance(b))
        return (max(x, y) + 0.05) / (min(x, y) + 0.05)
    }

    /// WCAG AA for text, 4.5:1, on every ground each role is drawn on.
    func testEveryTextPairOfTheNewLookCanBeRead() {
        let grounds: [(String, Color)] = [
            ("ink", Palette.ink), ("surface", Palette.surface), ("surfaceRaised", Palette.surfaceRaised),
        ]
        let texts: [(String, Color)] = [
            ("paper", Palette.paper), ("paperSubtle", Palette.paperSubtle), ("paperMuted", Palette.paperMuted),
            ("signal", Palette.signal), ("danger", Palette.danger), ("warning", Palette.warning),
            ("success", Palette.success),
        ]
        let fixed: [(String, Color, Color)] = [
            ("primary button", Palette.onSignal, Palette.signalFill),
            ("danger button", Palette.onDanger, Palette.dangerFill),
            ("count badge", Palette.onDangerBadge, Palette.dangerFill),
            ("live badge", Palette.onLiveBadge, Palette.dangerFill),
            ("mention count", Palette.onCount, Palette.countFill),
            ("quiet count", Palette.onQuietCount, Palette.paperMuted),
            ("no sound", Palette.onSignal, Palette.noSoundFill),
            ("selected chip", Palette.onSelected, Palette.selected),
            ("chip", Palette.paperSubtle, Palette.chip),
            ("mention", Palette.onMention, Palette.mentionChip),
            ("mention row", Palette.paper, Palette.mentionRow),
            ("mention row time", Palette.paperMuted, Palette.mentionRow),
            ("my reaction", Palette.signal, Palette.reactionMine),
            ("reaction", Palette.reactionCount, Palette.surface),
            ("die high", Palette.dieHigh, Palette.dieFace),
            ("die low", Palette.dieLow, Palette.dieFace),
        ]
        var lowest = (21.0, "")
        for style in [UIUserInterfaceStyle.dark, .light] {
            for frame in [AppFrame.page, .sidebar] {
                let pairs = grounds.flatMap { ground in
                    texts.map { ("\($0.0) on \(ground.0)", $0.1, ground.1) }
                } + fixed
                for (name, text, ground) in pairs {
                    let ratio = contrast(resolve(text, .pqp, style, frame), resolve(ground, .pqp, style, frame))
                    let label = "\(name), \(style == .dark ? "dark" : "light"), \(frame)"
                    XCTAssertGreaterThanOrEqual(ratio, 4.5, "\(label): \(ratio)")
                    if ratio < lowest.0 { lowest = (ratio, label) }
                }
            }
        }
        print("LOWEST CONTRAST \(lowest)")
    }

    /// Destructive words on a form row (`FormDanger`).
    func testDestructiveWordsOnAFormRowCanBeRead() {
        for style in [UIUserInterfaceStyle.dark, .light] {
            let ratio = contrast(resolve(Palette.danger, .pqp, style), resolve(Palette.surface, .pqp, style))
            XCTAssertGreaterThanOrEqual(ratio, 4.5, "\(style == .dark ? "dark" : "light"): \(ratio)")
            print("FORM DANGER \(style == .dark ? "dark" : "light") \(ratio)")
        }
    }

    func testAppsAreToldTheDarkPage() {
        // The look is named: the host app may have the new one saved.
        XCTAssertEqual(AppTheme.css(Palette.ink, look: .classic), "rgb(9 14 18)")
        XCTAssertEqual(AppTheme.css(Palette.ink, look: .pqp), "rgb(26 29 28)")
    }

    // MARK: Type

    func testTheBundledFacesAreRegistered() {
        for face in ["Onest-Regular", "Onest-Medium", "Onest-SemiBold", "Onest-Bold", "Parkinsans-Bold", "Parkinsans-ExtraBold"] {
            XCTAssertNotNil(UIFont(name: face, size: 16), face)
        }
    }

    // MARK: Mentions

    func testMentionsAreFoundLikeTheServerFindsThem() {
        let text = "oi @dev_user_duda, manda pra ze@example.com e @caio @bia"
        XCTAssertEqual(MentionText.ranges(in: text).map { String(text[$0]) }, ["@dev_user_duda", "@caio", "@bia"])
        XCTAssertTrue(MentionText.names("dev_user_duda", in: text))
        XCTAssertTrue(MentionText.names("CAIO", in: text))
        XCTAssertFalse(MentionText.names("dev_user", in: text))
        XCTAssertFalse(MentionText.names("example", in: text))
        XCTAssertFalse(MentionText.names(nil, in: text))
    }
}
