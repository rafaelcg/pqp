import Testing
@testable import pqp

/// The cases of `client/src/lib/clean-picture.test.ts`, on the Swift copy.
struct CleanPictureTests {
    private let note = "CAMERA-NOTE-1234"

    private func join(_ parts: Any...) -> [UInt8] {
        parts.flatMap { part -> [UInt8] in
            switch part {
            case let text as String: text.unicodeScalars.map { UInt8($0.value) }
            case let bytes as [UInt8]: bytes
            case let numbers as [Int]: numbers.map { UInt8($0) }
            default: fatalError("unexpected \(part)")
            }
        }
    }
    private func number(_ value: Int, _ size: Int, little: Bool = false) -> [UInt8] {
        let bytes = (0..<size).map { UInt8(value >> (8 * $0) & 0xFF) }
        return little ? bytes : bytes.reversed()
    }
    private func text(_ bytes: [UInt8]) -> String { String(String.UnicodeScalarView(bytes.map { Unicode.Scalar($0) })) }
    private func position(of needle: String, in bytes: [UInt8]) -> Int? {
        let wanted = join(needle)
        return (0...max(0, bytes.count - wanted.count)).first { Array(bytes[$0..<min(bytes.count, $0 + wanted.count)]) == wanted }
    }

    /// A camera's TIFF block: two entries and a note after them.
    private func tiff(_ orientation: Int, little: Bool = false) -> [UInt8] {
        func n(_ value: Int, _ size: Int) -> [UInt8] { number(value, size, little: little) }
        return join(
            little ? "II" : "MM", n(42, 2), n(8, 4), n(2, 2),
            n(0x010F, 2), n(2, 2), n(note.count, 4), n(38, 4),
            n(0x0112, 2), n(3, 2), n(1, 4), n(orientation, 2), [0, 0], n(0, 4), note
        )
    }
    /// Reads it back the way a viewer does, for the small block we write.
    private func orientationIn(_ bytes: [UInt8]) -> Int? {
        position(of: "MM\0*", in: bytes).map { Int(bytes[$0 + 19]) }
    }
    private func cleaned(_ bytes: [UInt8], _ type: String) -> [UInt8]? {
        if case .cleaned(let out) = CleanPicture.clean(bytes, declaredType: type) { out } else { nil }
    }

    // MARK: JPEG

    private func seg(_ marker: Int, _ body: [UInt8]) -> [UInt8] {
        join([0xFF, marker], number(body.count + 2, 2), body)
    }
    private let soi: [UInt8] = [0xFF, 0xD8]
    private let eoi: [UInt8] = [0xFF, 0xD9]
    private var jfif: [UInt8] { seg(0xE0, join("JFIF\0", [1, 1, 0, 0, 1, 0, 1, 0, 0])) }
    private var icc: [UInt8] { seg(0xE2, join("ICC_PROFILE\0", [1, 1], "colours")) }
    private var adobe: [UInt8] { seg(0xEE, join("Adobe", [0, 100, 0, 0, 0, 0, 1])) }
    private var tables: [UInt8] { seg(0xDB, [0, 1, 2]) + seg(0xC2, [8, 0, 1, 0, 1]) }
    /// Progressive: two scans with a table between, a stuffed zero, a restart mark.
    private var scans: [UInt8] {
        join(seg(0xDA, [1, 2]), [9, 0xFF, 0, 7, 0xFF, 0xD0, 8], seg(0xC4, [5]), seg(0xDA, [3]), [1, 2, 0xFF, 0, 3])
    }
    private func camera(_ orientation: Int, little: Bool = false) -> [UInt8] {
        let notes = seg(0xE1, join("Exif\0\0", tiff(orientation, little: little)))
            + seg(0xE1, join("http://ns.adobe.com/xap/1.0/\0", note))
        let middle = join(icc, seg(0xE2, join("MPF\0", note)), seg(0xED, join("Photoshop 3.0\0", note)), adobe)
        let after = join(soi, seg(0xE1, join("Exif\0\0", tiff(1))), eoi, "ftypmp42", note)
        return join(soi, jfif, notes, middle, seg(0xFE, join(note)), tables, scans, eoi, after)
    }

    @Test func aJPEGLosesItsNotesAndKeepsEveryByteThatMakesThePicture() {
        #expect(cleaned(camera(1), "image/jpeg") == join(soi, jfif, icc, adobe, tables, scans, eoi))
    }

    @Test(arguments: 2...8, [false, true])
    func aJPEGKeepsItsOrientation(orientation: Int, little: Bool) throws {
        let out = try #require(cleaned(camera(orientation, little: little), "image/jpeg"))
        #expect(orientationIn(out) == orientation)
        #expect(position(of: note, in: out) == nil)
        #expect(position(of: text(scans), in: out) != nil)
        // And the block it writes reads back as one with nothing to leave out.
        #expect(CleanPicture.clean(out, declaredType: "image/jpeg") == .same)
    }

    @Test func oddJPEGs() {
        let bare = join(soi, tables, scans, eoi)
        #expect(CleanPicture.clean(join(soi, jfif, tables, scans, eoi), declaredType: "image/jpeg") == .same)
        let preview = seg(0xE0, join("JFIF\0", [1, 1, 0, 0, 1, 0, 1, 1, 1], [7, 7, 7]))
        #expect(cleaned(join(soi, preview, tables, scans, eoi), "image/jpeg") == join(soi, jfif, tables, scans, eoi))
        // Cut short.
        #expect(cleaned(join(soi, seg(0xFE, join(note)), tables, scans), "image/jpeg") == join(soi, tables, scans))
        for broken in [join("??????????"), join("MM"), join("II", [42, 0, 255, 255, 0, 0])] {
            #expect(cleaned(join(soi, seg(0xE1, join("Exif\0\0", broken)), tables, scans, eoi), "image/jpeg") == bare)
        }
    }

    @Test func blocksThatDoNotAddUp() {
        for file in [join(soi, [0xFF, 0xE1, 0xFF, 0xFF], note), join(soi, note), join([0, 0, 0, 24], "ftypheic", note), []] {
            #expect(CleanPicture.clean(file, declaredType: "image/jpeg") == .unreadable)
        }
    }

    /// Every length the file states is somebody else's number: none may trap.
    @Test func aFileCutAnywhereNeverCrashes() {
        let files = [camera(6), join(pngHead, chunk("eXIf", tiff(6)), pngBody), riff(join(vp8x(0x2C), webpPicture, wchunk("EXIF", tiff(8))))]
        for file in files {
            for end in 0..<file.count { _ = CleanPicture.clean(Array(file[..<end]), declaredType: "image/jpeg") }
            for at in 0..<file.count {
                var broken = file
                broken[at] = 0xFF
                _ = CleanPicture.clean(broken, declaredType: "image/jpeg")
            }
        }
    }

    // MARK: PNG

    private func chunk(_ type: String, _ body: [UInt8]) -> [UInt8] {
        join(number(body.count, 4), type, body, [1, 2, 3, 4])
    }
    private var pngHead: [UInt8] {
        join([0x89], "PNG\r\n\u{1A}\n", chunk("IHDR", [1]), chunk("iCCP", join("colours")), chunk("acTL", [1]))
    }
    private var pngBody: [UInt8] { join(chunk("IDAT", [1, 2]), chunk("fdAT", [3]), chunk("IEND", [])) }

    @Test func aPNGLosesItsNotesAndKeepsOrdinaryText() {
        let kept = chunk("tEXt", join("Title\0Boss fight"))
        let known = join(chunk("eXIf", tiff(1)), chunk("iTXt", join("XML:com.adobe.xmp\0", note)), chunk("tIME", [1]))
        let typed = join(chunk("zTXt", join("Raw profile type exif\0", note)), chunk("tEXt", join("exif:Model\0", note)))
        let notes = known + typed
        #expect(cleaned(join(pngHead, notes, kept, pngBody, note), "image/png") == join(pngHead, kept, pngBody))
        #expect(CleanPicture.clean(pngHead + pngBody, declaredType: "image/jpeg") == .same)
    }

    @Test func aPNGKeepsItsOrientationWithAChecksumThatIsRight() throws {
        let out = try #require(cleaned(join(pngHead, chunk("eXIf", tiff(6, little: true)), pngBody), "image/png"))
        #expect(orientationIn(out) == 6)
        let at = try #require(position(of: "eXIf", in: out))
        // zlib.crc32 of this exact chunk.
        #expect(Array(out[(at + 30)..<(at + 34)]) == [0xD6, 0x67, 0x4B, 0x69])
    }

    // MARK: WebP

    private func riff(_ body: [UInt8]) -> [UInt8] {
        join("RIFF", number(body.count + 4, 4, little: true), "WEBP", body)
    }
    private func wchunk(_ type: String, _ body: [UInt8]) -> [UInt8] {
        join(type, number(body.count, 4, little: true), body, body.count % 2 == 1 ? [0] : [Int]())
    }
    private func vp8x(_ flags: UInt8) -> [UInt8] { wchunk("VP8X", [flags, 0, 0, 0, 1, 0, 0, 1, 0, 0]) }
    private var webpPicture: [UInt8] { wchunk("ICCP", join("colours")) + wchunk("VP8 ", [1, 2, 3]) }

    @Test func aWebPLosesItsNotesAndKeepsItsOrientation() throws {
        let xmp = wchunk("XMP ", join(note))
        let flat = join(riff(join(vp8x(0x2C), webpPicture, wchunk("EXIF", tiff(1)), xmp)), note)
        #expect(cleaned(flat, "image/webp") == riff(join(vp8x(0x20), webpPicture)))
        let turned = riff(join(vp8x(0x2C), webpPicture, wchunk("EXIF", join("Exif\0\0", tiff(8))), xmp))
        let out = try #require(cleaned(turned, "image/webp"))
        #expect(orientationIn(out) == 8)
        #expect(position(of: note, in: out) == nil)
        #expect(Array(out[4..<8]) == number(out.count - 8, 4, little: true))
        #expect(position(of: text(vp8x(0x28) + webpPicture), in: out) != nil)
        #expect(CleanPicture.clean(riff(webpPicture), declaredType: "image/webp") == .same)
        #expect(CleanPicture.clean(join("GIF89a", note), declaredType: "image/gif") == .same)
    }
}
