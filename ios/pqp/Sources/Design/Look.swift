import os
import SwiftUI
import UIKit

// THE LOOK: which visual identity the app paints.
//
// `classic` is the app as it has always been and the default for everybody.
// `pqp` is "pqp (novo)" (docs/THEMING.md, stage 5.6), and it is on the ACCOUNT:
// `preferences.appearance == "pqp"` on `GET /api/me`. Any other value, known to
// the web or not, is classic here.
//
// Two mechanisms, one for each kind of token:
//
//  - Colours (`Palette`) are dynamic. They resolve against two custom traits,
//    the look and the frame, plus light/dark, so a view keeps saying
//    `Palette.surface` and gets the green step inside a green frame, exactly
//    as `data-frame` does on the web.
//  - Fonts and radii (`Typography`, `Metrics`) cannot be dynamic in that way,
//    so they read `LookStore`, which is observable: a view that used one in
//    its body is drawn again when the look changes.

enum AppLook: Int, Sendable {
    case classic = 0
    case pqp = 1

    /// The value the server stores for the new look.
    static let pqpAppearance = "pqp"
    /// The server's name for the default look, used when leaving `pqp` with
    /// nothing remembered to go back to.
    static let defaultAppearance = "signal"

    init(appearance: String?) {
        self = appearance == Self.pqpAppearance ? .pqp : .classic
    }
}

/// Light, dark or the phone's setting: `preferences.theme`, which this app only
/// follows under the new look. Classic is dark, as it has always been.
enum AppBrightness: String, CaseIterable, Sendable {
    case system
    case light
    case dark

    /// Absent and unknown are dark, which is what the phone app looks like today.
    init(theme: String?) {
        self = theme.flatMap(AppBrightness.init(rawValue:)) ?? .dark
    }
}

/// Where a view sits. The server list, the channel list and Conversas are the
/// green frame; everything somebody reads is the page.
enum AppFrame: Int, Sendable {
    case page = 0
    case sidebar = 1
}

// MARK: - The store

final class LookStore: Observable, @unchecked Sendable {
    struct Setting: Equatable, Sendable {
        var look: AppLook = .classic
        var brightness: AppBrightness = .dark
    }

    static let shared = LookStore()

    private static let lookKey = "pqp.look"
    private static let brightnessKey = "pqp.look.brightness"

    private let registrar = ObservationRegistrar()
    private let stored: OSAllocatedUnfairLock<Setting>
    private let defaults: UserDefaults

    /// Starts from the last look this phone painted, so an account on the new
    /// look does not see today's app flash by before `GET /api/me` answers.
    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        stored = OSAllocatedUnfairLock(initialState: Setting(
            look: AppLook(appearance: defaults.string(forKey: Self.lookKey)),
            brightness: AppBrightness(theme: defaults.string(forKey: Self.brightnessKey))
        ))
    }

    var setting: Setting {
        registrar.access(self, keyPath: \.setting)
        return stored.withLock { $0 }
    }

    var look: AppLook { setting.look }

    /// How many dark-by-design screens are up (`pinnedDarkScreen`).
    private let darkScreens = OSAllocatedUnfairLock(initialState: 0)

    private var isHeldDark: Bool {
        registrar.access(self, keyPath: \.isHeldDark)
        return darkScreens.withLock { $0 > 0 }
    }

    @MainActor
    func holdDark(_ up: Bool) {
        registrar.withMutation(of: self, keyPath: \.isHeldDark) {
            darkScreens.withLock { $0 = max(0, $0 + (up ? 1 : -1)) }
        }
    }

    /// What to pin the window to. Classic stays dark; `system` pins nothing.
    var colorScheme: ColorScheme? {
        let now = setting
        guard now.look == .pqp, !isHeldDark else { return .dark }
        switch now.brightness {
        case .system: return nil
        case .light: return .light
        case .dark: return .dark
        }
    }

    @MainActor
    func apply(_ next: Setting) {
        if next.look == .pqp {
            defaults.set(AppLook.pqpAppearance, forKey: Self.lookKey)
            defaults.set(next.brightness.rawValue, forKey: Self.brightnessKey)
        } else {
            defaults.removeObject(forKey: Self.lookKey)
            defaults.removeObject(forKey: Self.brightnessKey)
        }
        guard next != stored.withLock({ $0 }) else { return }
        registrar.withMutation(of: self, keyPath: \.setting) {
            stored.withLock { $0 = next }
        }
    }

    // MARK: Going back

    private static func previousKey(_ account: String) -> String { "pqp.look.previous.\(account)" }

    /// The web has several looks and this app only turns one on and off, so
    /// turning it off here gives back the one the account had.
    static func remember(previous: String?, for account: String, in defaults: UserDefaults = .standard) {
        guard let previous, previous != AppLook.pqpAppearance else { return }
        defaults.set(previous, forKey: previousKey(account))
    }

    static func previousAppearance(for account: String, in defaults: UserDefaults = .standard) -> String {
        defaults.string(forKey: previousKey(account)) ?? AppLook.defaultAppearance
    }

    /// What to paint for a session. Nil means "keep what is on screen": the
    /// account has not been read yet, or an answer left the preferences out.
    static func setting(phase: SessionPhase, preferences: UserPreferences?) -> Setting? {
        switch phase {
        case .loading:
            return nil
        case .onboarding, .blocked:
            // Signed out. The look belongs to the account, not to the phone.
            return Setting()
        case .ageGate, .ready:
            guard let preferences else { return nil }
            return Setting(
                look: AppLook(appearance: preferences.appearance?.value),
                brightness: AppBrightness(theme: preferences.theme)
            )
        }
    }
}

// MARK: - Traits

private struct AppLookTrait: UITraitDefinition {
    static let defaultValue = AppLook.classic
    static let affectsColorAppearance = true
    static let name = "pqp look"
    static let identifier = "gg.pqp.look"
}

private struct AppFrameTrait: UITraitDefinition {
    static let defaultValue = AppFrame.page
    static let affectsColorAppearance = true
    static let name = "pqp frame"
    static let identifier = "gg.pqp.frame"
}

extension UITraitCollection {
    var appLook: AppLook { self[AppLookTrait.self] }
    var appFrame: AppFrame { self[AppFrameTrait.self] }
}

extension UIMutableTraits {
    var appLook: AppLook {
        get { self[AppLookTrait.self] }
        set { self[AppLookTrait.self] = newValue }
    }
    var appFrame: AppFrame {
        get { self[AppFrameTrait.self] }
        set { self[AppFrameTrait.self] = newValue }
    }
}

private struct AppLookKey: UITraitBridgedEnvironmentKey {
    static let defaultValue = AppLook.classic
    static func read(from traits: UITraitCollection) -> AppLook { traits.appLook }
    static func write(to traits: inout UIMutableTraits, value: AppLook) { traits.appLook = value }
}

private struct AppFrameKey: UITraitBridgedEnvironmentKey {
    static let defaultValue = AppFrame.page
    static func read(from traits: UITraitCollection) -> AppFrame { traits.appFrame }
    static func write(to traits: inout UIMutableTraits, value: AppFrame) { traits.appFrame = value }
}

extension EnvironmentValues {
    /// The look on screen. Read it only where the drawing itself differs; a
    /// colour, a font or a radius already follows it.
    var appLook: AppLook {
        get { self[AppLookKey.self] }
        set { self[AppLookKey.self] = newValue }
    }
    var appFrame: AppFrame {
        get { self[AppFrameKey.self] }
        set { self[AppFrameKey.self] = newValue }
    }
}

// MARK: - Modifiers

extension View {
    /// Paints everything below in the green frame (new look only). Put it on
    /// the content and not outside a `.sheet`: a sheet floats over the page.
    func appFrame(_ frame: AppFrame) -> some View {
        environment(\.appFrame, frame)
    }

    /// For the surfaces that are dark by design and were never drawn in light:
    /// jam, stories, the watch stage, a running app. No effect in classic,
    /// which is dark already.
    func pinnedDark() -> some View {
        environment(\.colorScheme, .dark).environment(\.appFrame, .page)
    }

    /// The same for a whole pushed screen. Its bars, the clock above them and
    /// the sheets it opens belong to the window, so the window is dark for as
    /// long as the screen is up.
    func pinnedDarkScreen() -> some View {
        modifier(PinnedDarkScreen())
    }

    /// A row that is `height` tall today. The new look scales its type with
    /// Dynamic Type, so there the same number is a floor and not a ceiling.
    func lookRowHeight(_ height: CGFloat) -> some View {
        modifier(LookRowHeight(height: height))
    }

    /// The rows of a `Form`: the system's grey in classic, the look's own
    /// surface in the new one.
    func lookFormRows() -> some View {
        listRowBackground(LookStore.shared.look == .pqp ? FormRowPaint() : nil)
    }

    /// The root of the app: the look, its brightness, and the default type.
    func appLookRoot() -> some View {
        modifier(AppLookRoot())
    }
}

/// A form's quiet words: section titles, notes and the values on the right. In
/// classic they are left to the system; its grey is too faint on the new look's
/// light page, so there they take the look's own ink. Set on the words and not
/// on the form, where it would take the colour off the buttons too.
struct FormQuiet<Content: View>: View {
    @Environment(\.appLook) private var look
    private let content: Content

    init(@ViewBuilder content: () -> Content) { self.content = content() }

    var body: some View {
        if look == .pqp { content.foregroundStyle(Palette.paperMuted) } else { content }
    }
}

/// The words of a destructive button on a form row. In classic they are left
/// to the system; its red is too faint on the new look's rows, so there they
/// take the look's own danger. Set on the button's label: the role's red wins
/// over a style set on the button.
struct FormDanger: View {
    @Environment(\.appLook) private var look
    @Environment(\.isEnabled) private var isEnabled
    private let text: Text

    init(_ key: LocalizedStringKey) { text = Text(key) }

    var body: some View {
        if look == .pqp {
            text.foregroundStyle(Palette.danger.opacity(isEnabled ? 1 : 0.45))
        } else {
            text
        }
    }
}

/// The small print under a section. The look's default font would draw it at
/// reading size.
struct FormNote: View {
    @Environment(\.appLook) private var look
    let text: Text

    init(_ key: LocalizedStringKey) { text = Text(key) }

    var body: some View {
        if look == .pqp {
            text.font(Typography.caption).foregroundStyle(Palette.paperMuted)
        } else {
            text
        }
    }
}

extension Section where Parent == FormQuiet<Text>, Content: View, Footer == EmptyView {
    @MainActor
    init(quiet title: LocalizedStringKey, @ViewBuilder content: () -> Content) {
        let header = FormQuiet { Text(title) }
        self.init(content: content, header: { header })
    }
}

/// A row's own background is only drawn again when its view changes, so it has
/// to read the brightness itself to follow a switch made on the same form.
private struct FormRowPaint: View {
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        Palette.surface.id(scheme)
    }
}

private struct LookRowHeight: ViewModifier {
    @Environment(\.appLook) private var look
    let height: CGFloat

    func body(content: Content) -> some View {
        // The floor alone would let two lines of large type touch.
        content.padding(.vertical, look == .pqp ? 4 : 0).frame(
            minHeight: height,
            idealHeight: look == .pqp ? nil : height,
            maxHeight: look == .pqp ? nil : height
        )
    }
}

private struct PinnedDarkScreen: ViewModifier {
    func body(content: Content) -> some View {
        content
            .pinnedDark()
            // A screen pushed over this one appears before this one goes, so
            // two dark screens in a row never drop to light between them.
            .onAppear { LookStore.shared.holdDark(true) }
            .onDisappear { LookStore.shared.holdDark(false) }
    }
}

private struct AppLookRoot: ViewModifier {
    @Environment(\.colorScheme) private var shown

    func body(content: Content) -> some View {
        let store = LookStore.shared
        content
            .environment(\.appLook, store.look)
            .environment(\.font, store.look == .pqp ? Typography.body : nil)
            .preferredColorScheme(store.colorScheme)
            .onChange(of: store.look, initial: true) { _, look in LookChrome.apply(look) }
            .onChange(of: store.colorScheme) { _, scheme in
                // After SwiftUI's own pass, which puts the old value back.
                Task { @MainActor in LookChrome.brighten(scheme) }
            }
            // `brighten` pins an open sheet, so a phone that changes under it
            // has to be passed on.
            .onChange(of: shown) {
                guard store.colorScheme == nil else { return }
                Task { @MainActor in LookChrome.brighten(nil) }
            }
    }
}

// MARK: - UIKit chrome

/// Bar titles, which SwiftUI leaves to UIKit. Nil puts the system's own back.
@MainActor
enum LookChrome {
    static func apply(_ look: AppLook) {
        let inline = look == .pqp ? Typography.uiTitle(17, style: .headline) : nil
        let large = look == .pqp ? Typography.uiTitle(32, style: .largeTitle) : nil
        let tab = look == .pqp ? Typography.uiText(10, weight: .semibold) : nil

        let bar = UINavigationBar.appearance()
        bar.titleTextAttributes = attributes(inline)
        bar.largeTitleTextAttributes = attributes(large)
        UITabBarItem.appearance().setTitleTextAttributes(attributes(tab), for: .normal)
        // Today's look never touches the bar, unless it has the new one to undo.
        let paintsTabs = look == .pqp || tabsPainted
        tabsPainted = look == .pqp
        if paintsTabs { paint(UITabBar.appearance(), with: tabs(look)) }

        // An appearance proxy only reaches bars made after it, and the look can
        // change under a bar that is already on screen.
        for scene in UIApplication.shared.connectedScenes {
            guard let scene = scene as? UIWindowScene else { continue }
            for window in scene.windows {
                window.traitOverrides.appLook = look
                refresh(window, tabs: paintsTabs ? .some(tabs(look)) : nil, inline: inline, large: large)
            }
        }
    }

    /// A sheet keeps the brightness it was opened with, and the switch for it
    /// lives on a sheet: without this, turning the look off in Settings leaves
    /// that sheet half light.
    static func brighten(_ scheme: ColorScheme?) {
        for scene in UIApplication.shared.connectedScenes {
            guard let scene = scene as? UIWindowScene else { continue }
            let style: UIUserInterfaceStyle = switch scheme {
            case .light: .light
            case .dark: .dark
            // "Same as the phone": letting go is not enough for an open sheet.
            default: scene.screen.traitCollection.userInterfaceStyle
            }
            for window in scene.windows {
                var sheet = window.rootViewController?.presentedViewController
                while let open = sheet {
                    open.overrideUserInterfaceStyle = style
                    sheet = open.presentedViewController
                }
            }
        }
    }

    /// A sheet or a cover takes its traits from the window and not from the
    /// view that presented it, so the look has to be on the window too, and on
    /// every window made later. Called once, at launch.
    static func follow() {
        NotificationCenter.default.addObserver(
            forName: UIWindow.didBecomeVisibleNotification, object: nil, queue: .main
        ) { note in
            guard let window = note.object as? UIWindow else { return }
            MainActor.assumeIsolated { window.traitOverrides.appLook = LookStore.shared.look }
        }
    }

    private static func attributes(_ font: UIFont?) -> [NSAttributedString.Key: Any]? {
        font.map { [.font: $0] }
    }

    private static var tabsPainted = false

    /// The count on a tab: the look's coral with its dark ink, or the system's
    /// red and white. Only the badge is named, so the bar keeps its own glass.
    private static func tabs(_ look: AppLook) -> UITabBarAppearance? {
        guard look == .pqp else { return nil }
        let bar = UITabBarAppearance()
        for layout in [bar.stackedLayoutAppearance, bar.inlineLayoutAppearance, bar.compactInlineLayoutAppearance] {
            for state in [layout.normal, layout.selected] {
                state.badgeBackgroundColor = UIColor(Palette.countFill)
                state.badgeTextAttributes = [.foregroundColor: UIColor(Palette.onCount)]
                state.titleTextAttributes = attributes(Typography.uiText(10, weight: .semibold)) ?? [:]
            }
        }
        return bar
    }

    private static func paint(_ bar: UITabBar, with appearance: UITabBarAppearance?) {
        bar.standardAppearance = appearance ?? UITabBarAppearance()
        bar.scrollEdgeAppearance = appearance
    }

    private static func refresh(_ view: UIView, tabs: UITabBarAppearance??, inline: UIFont?, large: UIFont?) {
        if let bar = view as? UINavigationBar {
            bar.titleTextAttributes = attributes(inline)
            bar.largeTitleTextAttributes = attributes(large)
        }
        if let tabs, let bar = view as? UITabBar { paint(bar, with: tabs) }
        for child in view.subviews { refresh(child, tabs: tabs, inline: inline, large: large) }
    }
}
