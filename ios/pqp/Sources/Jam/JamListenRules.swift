import Foundation

// WHAT A PERSON DOES TO THE SONG IN THEIR OWN EARS, AND WHERE THEY LISTEN FROM:
// the studio's mute, solo and scrub, pure. A test for each, no engine and no view.
//
// Everything here is LOCAL to this phone. Nothing in this file reaches the
// server and nothing changes the file that is recorded or sent: mute and solo
// move a player node's volume while the person listens, and a scrub moves the
// transport. The song screen has had both since the first build; the studio
// (`JamStudioView`) gets them from the same rules.

// MARK: - Mute and solo

/// Which lanes the person hears, by track id. The take is a lane too
/// (`JamRecordModel.takeId`), so the band can be muted to hear the take alone
/// and the take to hear the band alone.
struct JamListenMix: Equatable, Sendable {
    private(set) var muted: Set<String> = []
    private(set) var soloed: Set<String> = []

    var isDefault: Bool { muted.isEmpty && soloed.isEmpty }

    /// Heard right now: with any solo on, only the soloed ones; with none,
    /// everything that is not muted (`JamMixRules.isAudible`, the same rule as
    /// the song screen).
    func isAudible(_ id: String) -> Bool {
        JamMixRules.isAudible(trackId: id, soloed: soloed, muted: muted)
    }

    func isSoloed(_ id: String) -> Bool { soloed.contains(id) }

    /// The speaker button. It does what its icon says, whatever the reason the
    /// lane is quiet:
    /// - a lane that is heard goes quiet (and leaves the solo group);
    /// - a lane that is quiet is heard again. If it was quiet because another
    ///   lane is soloed, it joins the solo group, because "unmuting" it and
    ///   still not hearing it would be a button that did nothing.
    mutating func toggleMute(_ id: String) {
        if isAudible(id) {
            soloed.remove(id)
            muted.insert(id)
        } else {
            muted.remove(id)
            if !soloed.isEmpty { soloed.insert(id) }
        }
    }

    /// Hear only this lane (long-press). On a lane that is already soloed it
    /// ends the solo for everybody ("hear everyone again", also when speakers
    /// joined the group). Soloing a muted lane is asking to hear it, so it also
    /// lifts its mute.
    mutating func toggleSolo(_ id: String) {
        if soloed.contains(id) {
            soloed = []
        } else {
            muted.remove(id)
            soloed.insert(id)
        }
    }

    /// A lane that is gone (the take was thrown away) leaves no trace on the
    /// next one of the same id.
    mutating func forget(_ id: String) {
        muted.remove(id)
        soloed.remove(id)
    }

    mutating func reset() {
        muted = []
        soloed = []
    }
}

/// Whether the one-line "only you hear this" note has been read. Shown from the
/// first time the lanes appear until the studio closes, then never again.
struct JamListenHintStore {
    static let key = "jam.listenHintSeen"
    let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    var seen: Bool { defaults.bool(forKey: Self.key) }
    func markSeen() { defaults.set(true, forKey: Self.key) }
}

// MARK: - Scrubbing

enum JamScrub {
    /// What VoiceOver's increment and decrement move by.
    static let accessibilityStepMs: Double = 5000

    /// Where a touch at `x` across a bar of `width` lands, ms from the origin.
    /// The same arithmetic as the song screen's ruler (`JamPlayhead`).
    static func position(forX x: Double, width: Double, durationMs: Double) -> Double {
        JamPlayhead.position(forX: x, width: width, durationMs: durationMs)
    }

    /// One VoiceOver step, clamped to the song.
    static func stepped(positionMs: Double, forward: Bool, durationMs: Double) -> Double {
        let next = positionMs + (forward ? accessibilityStepMs : -accessibilityStepMs)
        return min(max(0, durationMs), max(0, next))
    }

    /// The finger reached the first or the last moment of the song (it was not
    /// there a moment ago): the haptic tick.
    static func reachedEdge(from previous: Double, to next: Double, durationMs: Double) -> Bool {
        guard durationMs > 0 else { return false }
        return (next <= 0 && previous > 0) || (next >= durationMs && previous < durationMs)
    }

    enum Intent: Equatable { case horizontal, vertical }

    /// A drag that starts on the lanes is a scrub only when it goes sideways.
    /// The setup screen is a scroll view and the lanes sit in the middle of it,
    /// so a thumb moving up or down must keep scrolling it.
    static func intent(translation: CGSize) -> Intent {
        abs(translation.width) >= abs(translation.height) ? .horizontal : .vertical
    }

    /// "52 seconds of 1 minute, 37 seconds": what VoiceOver says for the
    /// position, in the person's language and with the units spelled out.
    static func spoken(positionMs: Double, durationMs: Double) -> String {
        String(localized: "\(words(ms: positionMs)) of \(words(ms: durationMs))")
    }

    static func words(ms: Double) -> String {
        let seconds = max(0, Int((ms / 1000).rounded(.down)))
        let formatter = DateComponentsFormatter()
        formatter.unitsStyle = .full
        formatter.allowedUnits = seconds >= 60 ? [.minute, .second] : [.second]
        formatter.zeroFormattingBehavior = .dropAll
        return formatter.string(from: TimeInterval(seconds)) ?? "\(seconds)"
    }
}
