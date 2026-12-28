import SwiftUI

/// Finding `@username` in a message that has already been written, for the new
/// look's yellow. The grammar is `MENTION_PATTERN` (`packages/shared/src/api.ts`),
/// with the one rule the composer adds: the `@` starts a word, so an address
/// (`you@example.com`) is not a mention.
enum MentionText {
    // `nonisolated(unsafe)`: a compiled `Regex` is immutable, just not marked so.
    nonisolated(unsafe) private static let pattern = /(?:^|[^A-Za-z0-9_])(@[A-Za-z0-9_]{2,32})/

    static func ranges(in text: String) -> [Range<String.Index>] {
        guard text.contains("@") else { return [] }
        return text.matches(of: pattern).map { $0.output.1.startIndex..<$0.output.1.endIndex }
    }

    /// Whether the text names this account. Usernames are matched without case,
    /// as the server resolves them.
    static func names(_ username: String?, in text: String) -> Bool {
        guard let username, !username.isEmpty else { return false }
        return ranges(in: text).contains {
            text[$0].dropFirst().compare(username, options: .caseInsensitive) == .orderedSame
        }
    }

    /// Colours every mention that is not already part of a link.
    static func mark(_ text: inout AttributedString) {
        let plain = String(text.characters)
        for range in ranges(in: plain) {
            let lower = text.characters.index(
                text.startIndex, offsetBy: plain.distance(from: plain.startIndex, to: range.lowerBound))
            let upper = text.characters.index(
                text.startIndex, offsetBy: plain.distance(from: plain.startIndex, to: range.upperBound))
            guard text[lower..<upper].runs.allSatisfy({ $0.link == nil }) else { continue }
            text[lower..<upper].foregroundColor = Palette.onMention
            text[lower..<upper].backgroundColor = Palette.mentionChip
        }
    }
}
