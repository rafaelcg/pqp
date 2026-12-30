package gg.pqp.app.attachments

import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.zip.CRC32

/** What [cleanPicture] found. */
sealed interface CleanedPicture {
    /** Nothing to leave out, or not a kind this reads. Send the file as it is. */
    data object Same : CleanedPicture
    class Cleaned(val bytes: ByteArray) : CleanedPicture

    /** The blocks do not add up, so nothing can be said about what is in it. */
    data object Unreadable : CleanedPicture
}

/**
 * A chat picture without the notes a camera or an editor writes around it.
 *
 * The pixels are never decoded or encoded again: this walks the file's own
 * blocks and leaves some out. It is `client/src/lib/clean-picture.ts` in
 * Kotlin, and `CleanPictureTest` holds the same cases as its test.
 *
 * Kept, because the picture looks different without it: the orientation (as an
 * EXIF block holding that one number, only when the picture is turned), the
 * colour profile, the JFIF header, Adobe's colour marker, animation. A PNG
 * keeps its ordinary text. Left out: the rest of EXIF, XMP, IPTC, comments,
 * previews, and whatever follows the end of the picture (a motion photo's clip,
 * an HDR gain map).
 *
 * The bytes decide what kind of file it is, not the name.
 */
fun cleanPicture(bytes: ByteArray, declaredType: String?): CleanedPicture =
    try {
        when {
            bytes.size > 2 && bytes.u8(0) == 0xFF && bytes.u8(1) == 0xD8 -> cleanJpeg(bytes)
            bytes.hasText(0, "\u0089PNG\r\n\u001a\n") -> cleanPng(bytes)
            bytes.hasText(0, "RIFF") && bytes.hasText(8, "WEBP") -> cleanWebp(bytes)
            // Says it is one of the three and is not (a HEIC called `.jpg`).
            declaredType == "image/jpeg" || declaredType == "image/png" || declaredType == "image/webp" ->
                CleanedPicture.Unreadable
            else -> CleanedPicture.Same
        }
    } catch (_: IndexOutOfBoundsException) {
        // A length that runs past the end.
        CleanedPicture.Unreadable
    }

private fun ByteArray.u8(at: Int): Int = this[at].toInt() and 0xFF
private fun ByteArray.u16(at: Int, little: Boolean = false): Int =
    if (little) u8(at) or (u8(at + 1) shl 8) else (u8(at) shl 8) or u8(at + 1)
private fun ByteArray.u32(at: Int, little: Boolean = false): Long =
    if (little) u16(at, true).toLong() or (u16(at + 2, true).toLong() shl 16)
    else (u16(at).toLong() shl 16) or u16(at + 2).toLong()

private fun ByteArray.hasText(at: Int, text: String, end: Int = size): Boolean =
    at + text.length <= end && text.indices.all { u8(at + it) == text[it].code }

private fun ByteArray.text(at: Int, length: Int): String =
    String(this, at, length.coerceIn(0, size - at), Charsets.ISO_8859_1)

/** Collects what stays, and knows whether that is still the whole file. */
private class Pieces(private val source: ByteArray) {
    private val out = ByteArrayOutputStream(source.size)
    var changed = false
    fun keep(start: Int, end: Int) = out.write(source, start, end - start)
    fun replace(start: Int, end: Int, next: ByteArray) {
        out.write(next, 0, next.size)
        if (!source.copyOfRange(start, end).contentEquals(next)) changed = true
    }
    fun result(): CleanedPicture =
        if (changed) CleanedPicture.Cleaned(out.toByteArray()) else CleanedPicture.Same
}

// ------------------------------------------------------------- orientation

private const val EXIF_HEADER = "Exif\u0000\u0000"

/** 1 to 8. A block too broken to read has none: no viewer turns a picture by it either. */
private fun orientationOf(block: ByteArray): Int = try {
    val tiff = if (block.hasText(0, EXIF_HEADER)) block.copyOfRange(EXIF_HEADER.length, block.size) else block
    val little = tiff.hasText(0, "II")
    if (!little && !tiff.hasText(0, "MM")) {
        1
    } else {
        val directory = tiff.u32(4, little).toIndex()
        val entry = (0 until tiff.u16(directory, little))
            .map { directory + 2 + it * 12 }
            .firstOrNull { tiff.u16(it, little) == 0x0112 }
        val value = when {
            entry == null -> 1L
            tiff.u16(entry + 2, little) == 4 -> tiff.u32(entry + 8, little)
            else -> tiff.u16(entry + 8, little).toLong()
        }
        if (value in 1L..8L) value.toInt() else 1
    }
} catch (_: IndexOutOfBoundsException) {
    1
}

private fun Long.toIndex(): Int = if (this > Int.MAX_VALUE) throw IndexOutOfBoundsException() else toInt()

/** A TIFF block that says the orientation and nothing else. 26 bytes. */
private fun orientationTiff(orientation: Int): ByteArray =
    ByteBuffer.allocate(26)
        .put('M'.code.toByte()).put('M'.code.toByte()).putShort(42).putInt(8)
        .putShort(1).putShort(0x0112).putShort(3).putInt(1).putShort(orientation.toShort())
        .array()

// -------------------------------------------------------------------- JPEG

private fun cleanJpeg(bytes: ByteArray): CleanedPicture {
    val out = Pieces(bytes)
    out.keep(0, 2)
    var at = 2
    var sawPicture = false
    var sawExif = false

    while (at < bytes.size) {
        if (bytes.u8(at) != 0xFF) return CleanedPicture.Unreadable
        val start = at
        // Any number of 0xFF may pad a marker.
        while (at < bytes.size && bytes.u8(at) == 0xFF) at++
        if (at >= bytes.size) break
        val marker = bytes.u8(at++)

        if (marker == 0xD9) {
            out.keep(start, at)
            if (at < bytes.size) out.changed = true
            return if (sawPicture) out.result() else CleanedPicture.Unreadable
        }
        if (marker == 0x01 || marker in 0xD0..0xD7) {
            out.keep(start, at)
            continue
        }
        if (marker == 0x00 || marker == 0xD8) return CleanedPicture.Unreadable

        val length = bytes.u16(at)
        val body = at + 2
        val end = at + length
        if (length < 2 || end > bytes.size) return CleanedPicture.Unreadable
        at = end

        when {
            marker == 0xDA -> {
                sawPicture = true
                at = endOfScan(bytes, end)
                out.keep(start, at)
            }
            marker == 0xE1 && bytes.hasText(body, EXIF_HEADER, end) -> {
                // A reader goes by the first one, so a second must not be able to turn it.
                val orientation = if (sawExif) 1 else orientationOf(bytes.copyOfRange(body, end))
                sawExif = true
                if (orientation == 1) out.changed = true else out.replace(start, end, jpegExif(orientation))
            }
            marker == 0xE0 && bytes.hasText(body, "JFIF\u0000", end) && end - body >= 14 ->
                if (end - body > 14) {
                    // The header can carry a preview of its own.
                    val header = byteArrayOf(0xFF.toByte(), 0xE0.toByte(), 0, 16) + bytes.copyOfRange(body, body + 14)
                    header[16] = 0
                    header[17] = 0
                    out.replace(start, end, header)
                } else {
                    out.keep(start, end)
                }
            (marker == 0xE2 && bytes.hasText(body, "ICC_PROFILE\u0000", end)) ||
                (marker == 0xEE && bytes.hasText(body, "Adobe", end)) -> out.keep(start, end)
            marker in 0xE0..0xEF || marker == 0xFE -> out.changed = true
            else -> out.keep(start, end)
        }
    }
    // Cut short, which still draws. Everything up to here was read.
    return if (sawPicture) out.result() else CleanedPicture.Unreadable
}

/** Where the compressed pixels stop: the first 0xFF that is a real marker. */
private fun endOfScan(bytes: ByteArray, from: Int): Int {
    var at = from
    while (at + 1 < bytes.size) {
        if (bytes[at] == 0xFF.toByte()) {
            val next = bytes.u8(at + 1)
            if (next != 0x00 && next != 0xFF && next !in 0xD0..0xD7) return at
        }
        at++
    }
    return bytes.size
}

private fun jpegExif(orientation: Int): ByteArray {
    val body = EXIF_HEADER.toByteArray(Charsets.ISO_8859_1) + orientationTiff(orientation)
    return byteArrayOf(0xFF.toByte(), 0xE1.toByte(), 0, (body.size + 2).toByte()) + body
}

// --------------------------------------------------------------------- PNG

/** Text notes that are one of the left-out blocks under another name. */
private val PNG_NOTES = listOf("XML:com.adobe.xmp", "Raw profile type ", "exif:")
private val PNG_TYPE = Regex("[A-Za-z]{4}")

private fun cleanPng(bytes: ByteArray): CleanedPicture {
    val out = Pieces(bytes)
    out.keep(0, 8)
    var at = 8
    var sawPicture = false

    while (at + 12 <= bytes.size) {
        val length = bytes.u32(at)
        val type = bytes.text(at + 4, 4)
        if (!PNG_TYPE.matches(type)) return CleanedPicture.Unreadable
        val start = at
        if (at + 12 + length > bytes.size) {
            if (type == "IDAT") sawPicture = true
            break
        }
        val body = at + 8
        val end = at + 12 + length.toInt()
        at = end

        when {
            type == "eXIf" -> {
                val orientation = orientationOf(bytes.copyOfRange(body, end - 4))
                if (orientation == 1) {
                    out.changed = true
                } else {
                    out.replace(start, end, pngChunk("eXIf", orientationTiff(orientation)))
                }
            }
            type == "tIME" -> out.changed = true
            (type == "tEXt" || type == "zTXt" || type == "iTXt") &&
                PNG_NOTES.any { bytes.hasText(body, it, end) } -> out.changed = true
            else -> {
                if (type == "IDAT") sawPicture = true
                out.keep(start, end)
            }
        }
        if (type == "IEND") {
            if (at < bytes.size) out.changed = true
            return if (sawPicture) out.result() else CleanedPicture.Unreadable
        }
    }
    if (!sawPicture) return CleanedPicture.Unreadable
    // Cut short: keep the unfinished pixels, which still draw. An unfinished
    // block of any other kind is not worth sending.
    if (at < bytes.size) {
        if (bytes.hasText(at + 4, "IDAT")) out.keep(at, bytes.size) else out.changed = true
    }
    return out.result()
}

private fun pngChunk(type: String, data: ByteArray): ByteArray {
    val named = type.toByteArray(Charsets.ISO_8859_1) + data
    val crc = CRC32().apply { update(named) }.value
    return ByteBuffer.allocate(8 + named.size).putInt(data.size).put(named).putInt(crc.toInt()).array()
}

// -------------------------------------------------------------------- WebP

private const val WEBP_HAS_EXIF = 0x08
private const val WEBP_HAS_XMP = 0x04

private fun cleanWebp(bytes: ByteArray): CleanedPicture {
    val riffEnd = minOf(8 + bytes.u32(4, little = true), bytes.size.toLong()).toInt()
    val out = ByteArrayOutputStream(bytes.size)
    out.write(bytes, 0, 12)
    var flagsAt = -1
    var orientation = 1
    var sawExif = false
    var sawPicture = false
    var changed = riffEnd < bytes.size
    var at = 12

    while (at + 8 <= riffEnd) {
        val type = bytes.text(at, 4)
        val length = bytes.u32(at + 4, little = true)
        if (at + 8 + length > riffEnd) return CleanedPicture.Unreadable
        val body = at + 8
        val end = body + length.toInt()
        val next = minOf(end + (length % 2).toInt(), riffEnd)
        when (type) {
            "EXIF" -> {
                if (!sawExif) orientation = orientationOf(bytes.copyOfRange(body, end))
                sawExif = true
                changed = true
            }
            "XMP " -> changed = true
            else -> {
                if (type == "VP8X" && flagsAt < 0 && length > 0) flagsAt = out.size() + 8
                if (type == "VP8 " || type == "VP8L" || type == "ANMF") sawPicture = true
                out.write(bytes, at, next - at)
            }
        }
        at = next
    }
    if (!sawPicture) return CleanedPicture.Unreadable
    if (!changed) return CleanedPicture.Same

    // Without the extended header a reader looks for neither, so there was no
    // orientation in force to keep.
    var flags = 0
    if (flagsAt >= 0) {
        val was = out.toByteArray().u8(flagsAt)
        flags = was and (WEBP_HAS_EXIF or WEBP_HAS_XMP).inv()
        if (orientation != 1 && was and WEBP_HAS_EXIF != 0) {
            flags = flags or WEBP_HAS_EXIF
            val tiff = orientationTiff(orientation)
            out.write("EXIF".toByteArray(Charsets.ISO_8859_1))
            out.write(byteArrayOf(tiff.size.toByte(), 0, 0, 0))
            out.write(tiff)
        }
    }
    val result = out.toByteArray()
    if (flagsAt >= 0) result[flagsAt] = flags.toByte()
    ByteBuffer.wrap(result).order(ByteOrder.LITTLE_ENDIAN).putInt(4, result.size - 8)
    return CleanedPicture.Cleaned(result)
}
