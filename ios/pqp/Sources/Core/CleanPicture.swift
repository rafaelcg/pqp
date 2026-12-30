import Foundation

/// A picture without the notes a camera or an editor writes around it.
///
/// The pixels are never decoded or encoded again: this walks the file's own
/// blocks and leaves some out. It is `client/src/lib/clean-picture.ts` in
/// Swift, and `CleanPictureTests` holds the same cases as its test.
///
/// Kept, because the picture looks different without it: the orientation (as an
/// EXIF block holding that one number, only when the picture is turned), the
/// colour profile, the JFIF header, Adobe's colour marker, animation. A PNG
/// keeps its ordinary text. Left out: the rest of EXIF, XMP, IPTC, comments,
/// previews, and whatever follows the end of the picture (a motion photo's
/// clip, an HDR gain map).
///
/// The bytes decide what kind of file it is, not the name.
enum CleanPicture: Equatable {
    /// Nothing to leave out, or not a kind this reads. Send the file as it is.
    case same
    case cleaned([UInt8])
    /// The blocks do not add up, so nothing can be said about what is in it.
    case unreadable

    static func clean(_ bytes: [UInt8], declaredType: String) -> CleanPicture {
        do {
            if bytes.count > 2, bytes[0] == 0xFF, bytes[1] == 0xD8 { return try jpeg(bytes) }
            if bytes.has([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A], at: 0) { return try png(bytes) }
            if bytes.has("RIFF", at: 0), bytes.has("WEBP", at: 8) { return try webp(bytes) }
        } catch {
            // A length that runs past the end.
            return .unreadable
        }
        // Says it is one of the three and is not (a HEIC called `.jpg`).
        return ["image/jpeg", "image/png", "image/webp"].contains(declaredType) ? .unreadable : .same
    }

    /// Collects what stays, and knows whether that is still the whole file.
    private struct Pieces {
        let source: [UInt8]
        var out: [UInt8] = []
        var changed = false
        init(_ source: [UInt8]) {
            self.source = source
            out.reserveCapacity(source.count)
        }
        mutating func keep(_ start: Int, _ end: Int) { out += source[start..<end] }
        mutating func replace(_ start: Int, _ end: Int, with next: [UInt8]) {
            out += next
            if !source[start..<end].elementsEqual(next) { changed = true }
        }
        var result: CleanPicture { changed ? .cleaned(out) : .same }
    }

    // MARK: Orientation

    private static let exifHeader = Array("Exif\0\0".utf8)

    /// 1 to 8. A block too broken to read has none: no viewer turns a picture by it either.
    private static func orientation(of block: [UInt8]) -> Int {
        let tiff = block.has(exifHeader, at: 0) ? Array(block.dropFirst(exifHeader.count)) : block
        let little = tiff.has("II", at: 0)
        guard little || tiff.has("MM", at: 0) else { return 1 }
        do {
            let directory = try tiff.u32(4, little: little)
            for index in 0..<(try tiff.u16(directory, little: little)) {
                let entry = directory + 2 + index * 12
                guard try tiff.u16(entry, little: little) == 0x0112 else { continue }
                let value = try tiff.u16(entry + 2, little: little) == 4
                    ? try tiff.u32(entry + 8, little: little) : try tiff.u16(entry + 8, little: little)
                return (1...8).contains(value) ? value : 1
            }
        } catch {}
        return 1
    }

    /// A TIFF block that says the orientation and nothing else. 26 bytes.
    private static func orientationTiff(_ orientation: Int) -> [UInt8] {
        [0x4D, 0x4D, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, UInt8(orientation), 0, 0, 0, 0, 0, 0]
    }

    // MARK: JPEG

    private static func jpeg(_ bytes: [UInt8]) throws -> CleanPicture {
        var out = Pieces(bytes)
        out.keep(0, 2)
        var at = 2
        var sawPicture = false
        var sawExif = false

        while at < bytes.count {
            guard bytes[at] == 0xFF else { return .unreadable }
            let start = at
            // Any number of 0xFF may pad a marker.
            while at < bytes.count, bytes[at] == 0xFF { at += 1 }
            guard at < bytes.count else { break }
            let marker = bytes[at]
            at += 1

            if marker == 0xD9 {
                out.keep(start, at)
                if at < bytes.count { out.changed = true }
                return sawPicture ? out.result : .unreadable
            }
            if marker == 0x01 || (0xD0...0xD7).contains(marker) {
                out.keep(start, at)
                continue
            }
            if marker == 0x00 || marker == 0xD8 { return .unreadable }

            let length = try bytes.u16(at)
            let body = at + 2
            let end = at + length
            guard length >= 2, end <= bytes.count else { return .unreadable }
            at = end

            if marker == 0xDA {
                sawPicture = true
                at = endOfScan(bytes, from: end)
                out.keep(start, at)
            } else if marker == 0xE1, bytes.has(exifHeader, at: body, before: end) {
                // A reader goes by the first one, so a second must not be able to turn it.
                let turn = sawExif ? 1 : orientation(of: Array(bytes[body..<end]))
                sawExif = true
                if turn == 1 {
                    out.changed = true
                } else {
                    let block = exifHeader + orientationTiff(turn)
                    out.replace(start, end, with: [0xFF, 0xE1, 0, UInt8(block.count + 2)] + block)
                }
            } else if marker == 0xE0, bytes.has("JFIF\0", at: body, before: end), end - body >= 14 {
                if end - body > 14 {
                    // The header can carry a preview of its own.
                    var header: [UInt8] = [0xFF, 0xE0, 0, 16]
                    header += bytes[body..<(body + 12)]
                    header += [0, 0]
                    out.replace(start, end, with: header)
                } else {
                    out.keep(start, end)
                }
            } else if (marker == 0xE2 && bytes.has("ICC_PROFILE\0", at: body, before: end))
                || (marker == 0xEE && bytes.has("Adobe", at: body, before: end)) {
                out.keep(start, end)
            } else if (0xE0...0xEF).contains(marker) || marker == 0xFE {
                out.changed = true
            } else {
                out.keep(start, end)
            }
        }
        // Cut short, which still draws. Everything up to here was read.
        return sawPicture ? out.result : .unreadable
    }

    /// Where the compressed pixels stop: the first 0xFF that is a real marker.
    private static func endOfScan(_ bytes: [UInt8], from: Int) -> Int {
        bytes.withUnsafeBufferPointer { raw in
            var at = from
            while at + 1 < raw.count {
                if raw[at] == 0xFF {
                    let next = raw[at + 1]
                    if next != 0x00, next != 0xFF, !(0xD0...0xD7).contains(next) { return at }
                }
                at += 1
            }
            return raw.count
        }
    }

    // MARK: PNG

    /// Text notes that are one of the left-out blocks under another name.
    private static let pngNotes = ["XML:com.adobe.xmp", "Raw profile type ", "exif:"]

    private static func png(_ bytes: [UInt8]) throws -> CleanPicture {
        var out = Pieces(bytes)
        out.keep(0, 8)
        var at = 8
        var sawPicture = false

        while at + 12 <= bytes.count {
            let length = try bytes.u32(at)
            let name = bytes[(at + 4)..<(at + 8)]
            guard name.allSatisfy({ (0x41...0x5A).contains($0) || (0x61...0x7A).contains($0) }) else {
                return .unreadable
            }
            let type = String(decoding: name, as: UTF8.self)
            let start = at
            let body = at + 8
            let end = at + 12 + length
            if end > bytes.count {
                if type == "IDAT" { sawPicture = true }
                break
            }
            at = end

            if type == "eXIf" {
                let turn = orientation(of: Array(bytes[body..<(end - 4)]))
                if turn == 1 {
                    out.changed = true
                } else {
                    out.replace(start, end, with: pngChunk("eXIf", orientationTiff(turn)))
                }
            } else if type == "tIME" || (["tEXt", "zTXt", "iTXt"].contains(type)
                && pngNotes.contains { bytes.has($0, at: body, before: end) }) {
                out.changed = true
            } else {
                if type == "IDAT" { sawPicture = true }
                out.keep(start, end)
            }
            if type == "IEND" {
                if at < bytes.count { out.changed = true }
                return sawPicture ? out.result : .unreadable
            }
        }
        guard sawPicture else { return .unreadable }
        // Cut short: keep the unfinished pixels, which still draw. An unfinished
        // block of any other kind is not worth sending.
        if at < bytes.count {
            if bytes.has("IDAT", at: at + 4) { out.keep(at, bytes.count) } else { out.changed = true }
        }
        return out.result
    }

    private static func pngChunk(_ type: String, _ data: [UInt8]) -> [UInt8] {
        let named = Array(type.utf8) + data
        var crc: UInt32 = 0xFFFF_FFFF
        for byte in named {
            crc ^= UInt32(byte)
            for _ in 0..<8 { crc = crc & 1 == 1 ? (crc >> 1) ^ 0xEDB8_8320 : crc >> 1 }
        }
        crc ^= 0xFFFF_FFFF
        return big(UInt32(data.count)) + named + big(crc)
    }

    private static func big(_ value: UInt32) -> [UInt8] {
        [UInt8(value >> 24), UInt8(value >> 16 & 0xFF), UInt8(value >> 8 & 0xFF), UInt8(value & 0xFF)]
    }

    // MARK: WebP

    private static let webpHasExif: UInt8 = 0x08
    private static let webpHasXMP: UInt8 = 0x04

    private static func webp(_ bytes: [UInt8]) throws -> CleanPicture {
        let riffEnd = min(8 + (try bytes.u32(4, little: true)), bytes.count)
        var out = Array(bytes[0..<12])
        out.reserveCapacity(bytes.count)
        var flagsAt: Int?
        var turn = 1
        var sawExif = false
        var sawPicture = false
        var changed = riffEnd < bytes.count
        var at = 12

        while at + 8 <= riffEnd {
            let length = try bytes.u32(at + 4, little: true)
            let body = at + 8
            let end = body + length
            guard end <= riffEnd else { return .unreadable }
            let next = min(end + length % 2, riffEnd)
            if bytes.has("EXIF", at: at) {
                if !sawExif { turn = orientation(of: Array(bytes[body..<end])) }
                sawExif = true
                changed = true
            } else if bytes.has("XMP ", at: at) {
                changed = true
            } else {
                if flagsAt == nil, length > 0, bytes.has("VP8X", at: at) { flagsAt = out.count + 8 }
                sawPicture = sawPicture || ["VP8 ", "VP8L", "ANMF"].contains { bytes.has($0, at: at) }
                out += bytes[at..<next]
            }
            at = next
        }
        guard sawPicture else { return .unreadable }
        guard changed else { return .same }

        // Without the extended header a reader looks for neither, so there was
        // no orientation in force to keep.
        if let flagsAt {
            let was = out[flagsAt]
            out[flagsAt] = was & ~(webpHasExif | webpHasXMP)
            if turn != 1, was & webpHasExif != 0 {
                out[flagsAt] |= webpHasExif
                let tiff = orientationTiff(turn)
                out += Array("EXIF".utf8) + [UInt8(tiff.count), 0, 0, 0] + tiff
            }
        }
        out.replaceSubrange(4..<8, with: big(UInt32(out.count - 8)).reversed())
        return .cleaned(out)
    }
}

/// Reads that say no instead of trapping when a length runs past the end.
private extension Array where Element == UInt8 {
    struct PastTheEnd: Error {}

    func u16(_ at: Int, little: Bool = false) throws -> Int {
        guard at >= 0, at + 2 <= count else { throw PastTheEnd() }
        let (first, second) = (Int(self[at]), Int(self[at + 1]))
        return little ? first | second << 8 : first << 8 | second
    }

    func u32(_ at: Int, little: Bool = false) throws -> Int {
        let (first, second) = (try u16(at, little: little), try u16(at + 2, little: little))
        return little ? first | second << 16 : first << 16 | second
    }

    func has(_ text: String, at: Int, before end: Int? = nil) -> Bool {
        has(Array(text.utf8), at: at, before: end)
    }

    func has(_ other: [UInt8], at: Int, before end: Int? = nil) -> Bool {
        at + other.count <= (end ?? count) && self[at..<(at + other.count)].elementsEqual(other)
    }
}
