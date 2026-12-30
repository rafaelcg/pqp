package gg.pqp.app.attachments

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.ByteBuffer
import java.nio.ByteOrder

/** The cases of `client/src/lib/clean-picture.test.ts`, on the Kotlin copy. */
class CleanPictureTest {
    private val note = "CAMERA-NOTE-1234"

    private fun join(vararg parts: Any): ByteArray = parts.fold(ByteArray(0)) { all, part ->
        all + when (part) {
            is String -> part.toByteArray(Charsets.ISO_8859_1)
            is ByteArray -> part
            is Int -> byteArrayOf(part.toByte())
            else -> error("unexpected $part")
        }
    }
    private fun text(bytes: ByteArray) = String(bytes, Charsets.ISO_8859_1)
    private fun u32(value: Int, little: Boolean = false) = ByteBuffer.allocate(4)
        .order(if (little) ByteOrder.LITTLE_ENDIAN else ByteOrder.BIG_ENDIAN).putInt(value).array()

    /** A camera's TIFF block: two entries and a note after them. */
    private fun tiff(orientation: Int, little: Boolean = false): ByteArray = ByteBuffer.allocate(38 + note.length)
        .put((if (little) "II" else "MM").toByteArray())
        .order(if (little) ByteOrder.LITTLE_ENDIAN else ByteOrder.BIG_ENDIAN)
        .putShort(42).putInt(8).putShort(2)
        .putShort(0x010F).putShort(2).putInt(note.length).putInt(38)
        .putShort(0x0112).putShort(3).putInt(1).putShort(orientation.toShort()).putShort(0)
        .putInt(0).put(note.toByteArray()).array()

    /** Reads it back the way a viewer does, for the small block we write. */
    private fun orientationIn(bytes: ByteArray): Int = bytes[text(bytes).indexOf("MM\u0000*") + 19].toInt()

    private fun cleaned(bytes: ByteArray, type: String): ByteArray =
        (cleanPicture(bytes, type) as CleanedPicture.Cleaned).bytes

    private fun seg(marker: Int, vararg parts: Any): ByteArray {
        val body = join(*parts)
        return join(0xFF, marker, (body.size + 2) shr 8, body.size + 2, body)
    }

    private val soi = join(0xFF, 0xD8)
    private val eoi = join(0xFF, 0xD9)
    private val jfif = seg(0xE0, "JFIF\u0000", 1, 1, 0, 0, 1, 0, 1, 0, 0)
    private val icc = seg(0xE2, "ICC_PROFILE\u0000", 1, 1, "colours")
    private val adobe = seg(0xEE, "Adobe", 0, 100, 0, 0, 0, 0, 1)
    private val tables = join(seg(0xDB, 0, 1, 2), seg(0xC2, 8, 0, 1, 0, 1))
    // Progressive: two scans with a table between, a stuffed zero, a restart mark.
    private val scans = join(
        seg(0xDA, 1, 2), 9, 0xFF, 0, 7, 0xFF, 0xD0, 8, seg(0xC4, 5), seg(0xDA, 3), 1, 2, 0xFF, 0, 3,
    )

    private fun camera(orientation: Int, little: Boolean = false) = join(
        soi, jfif, seg(0xE1, "Exif\u0000\u0000", tiff(orientation, little)),
        seg(0xE1, "http://ns.adobe.com/xap/1.0/\u0000", note), icc, seg(0xE2, "MPF\u0000", note),
        seg(0xED, "Photoshop 3.0\u0000", note), adobe, seg(0xFE, note), tables, scans, eoi,
        soi, seg(0xE1, "Exif\u0000\u0000", tiff(1)), eoi, "ftypmp42", note,
    )

    @Test
    fun `a JPEG loses its notes and keeps every byte that makes the picture`() {
        assertArrayEquals(join(soi, jfif, icc, adobe, tables, scans, eoi), cleaned(camera(1), "image/jpeg"))
    }

    @Test
    fun `a JPEG keeps its orientation, in either byte order`() {
        for (orientation in 2..8) for (little in listOf(false, true)) {
            val out = cleaned(camera(orientation, little), "image/jpeg")
            assertEquals(orientation, orientationIn(out))
            assertFalse(text(out).contains(note))
            assertTrue(text(out).contains(text(scans)))
            // And the block it writes reads back as one with nothing to leave out.
            assertEquals(CleanedPicture.Same, cleanPicture(out, "image/jpeg"))
        }
    }

    @Test
    fun `odd JPEGs`() {
        assertEquals(CleanedPicture.Same, cleanPicture(join(soi, jfif, tables, scans, eoi), "image/jpeg"))
        val preview = seg(0xE0, "JFIF\u0000", 1, 1, 0, 0, 1, 0, 1, 1, 1, 7, 7, 7)
        assertArrayEquals(
            join(soi, jfif, tables, scans, eoi),
            cleaned(join(soi, preview, tables, scans, eoi), "image/jpeg"),
        )
        // Cut short.
        assertArrayEquals(join(soi, tables, scans), cleaned(join(soi, seg(0xFE, note), tables, scans), "image/jpeg"))
        for (broken in listOf(join("??????????"), join("MM"), join("II", 42, 0, 255, 255, 0, 0))) {
            assertArrayEquals(
                join(soi, tables, scans, eoi),
                cleaned(join(soi, seg(0xE1, "Exif\u0000\u0000", broken), tables, scans, eoi), "image/jpeg"),
            )
        }
    }

    @Test
    fun `a file whose blocks do not add up is unreadable`() {
        for (bytes in listOf(
            join(soi, 0xFF, 0xE1, 0xFF, 0xFF, note),
            join(soi, note),
            soi,
            join(0, 0, 0, 24, "ftypheic", note),
            ByteArray(0),
        )) assertEquals(CleanedPicture.Unreadable, cleanPicture(bytes, "image/jpeg"))
    }

    private fun chunk(type: String, vararg parts: Any): ByteArray {
        val body = join(*parts)
        return join(u32(body.size), type, body, 1, 2, 3, 4)
    }
    private val pngHead = join("\u0089PNG\r\n\u001a\n", chunk("IHDR", 1), chunk("iCCP", "colours"), chunk("acTL", 1))
    private val pngBody = join(chunk("IDAT", 1, 2), chunk("fdAT", 3), chunk("IEND"))

    @Test
    fun `a PNG loses EXIF, XMP and the time, and keeps ordinary text`() {
        val kept = chunk("tEXt", "Title\u0000Boss fight")
        val file = join(
            pngHead, chunk("eXIf", tiff(1)), chunk("iTXt", "XML:com.adobe.xmp\u0000", note), chunk("tIME", 1),
            chunk("zTXt", "Raw profile type exif\u0000", note), chunk("tEXt", "exif:Model\u0000", note),
            kept, pngBody, note,
        )
        assertArrayEquals(join(pngHead, kept, pngBody), cleaned(file, "image/png"))
        // The bytes decide, whatever the name said.
        assertEquals(CleanedPicture.Same, cleanPicture(join(pngHead, pngBody), "image/jpeg"))
    }

    @Test
    fun `a PNG keeps its orientation, with a checksum that is right`() {
        val out = cleaned(join(pngHead, chunk("eXIf", tiff(6, true)), pngBody), "image/png")
        assertEquals(6, orientationIn(out))
        assertEquals(0xD6674B69.toInt(), ByteBuffer.wrap(out).getInt(text(out).indexOf("eXIf") + 30))
    }

    private fun webpChunk(type: String, vararg parts: Any): ByteArray {
        val body = join(*parts)
        return join(type, u32(body.size, true), body, ByteArray(body.size % 2))
    }
    private fun riff(vararg parts: Any): ByteArray = join("WEBP", *parts).let { join("RIFF", u32(it.size, true), it) }
    private fun vp8x(flags: Int) = webpChunk("VP8X", flags, 0, 0, 0, 1, 0, 0, 1, 0, 0)

    @Test
    fun `a WebP loses its notes, says so in the header, and keeps its orientation`() {
        val picture = join(webpChunk("ICCP", "colours"), webpChunk("VP8 ", 1, 2, 3))
        assertArrayEquals(
            riff(vp8x(0x20), picture),
            cleaned(
                join(riff(vp8x(0x2C), picture, webpChunk("EXIF", tiff(1)), webpChunk("XMP ", note)), note),
                "image/webp",
            ),
        )
        val turned = cleaned(riff(vp8x(0x2C), picture, webpChunk("EXIF", tiff(8))), "image/webp")
        assertEquals(8, orientationIn(turned))
        assertTrue(text(turned).contains(text(join(vp8x(0x28), picture))))
        assertEquals(turned.size - 8, ByteBuffer.wrap(turned).order(ByteOrder.LITTLE_ENDIAN).getInt(4))
        assertEquals(CleanedPicture.Same, cleanPicture(riff(picture), "image/webp"))
    }

    @Test
    fun `other files pass`() {
        assertEquals(CleanedPicture.Same, cleanPicture(join("GIF89a", note), "image/gif"))
        assertEquals(CleanedPicture.Same, cleanPicture(join("%PDF", note), "application/pdf"))
        assertEquals(CleanedPicture.Same, cleanPicture(ByteArray(0), null))
    }
}
