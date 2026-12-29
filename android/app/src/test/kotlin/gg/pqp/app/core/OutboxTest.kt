package gg.pqp.app.core

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class OutboxTest {

    private var clock = 0L
    private var online = true
    private val sent = mutableListOf<String>()
    private val handedBack = mutableListOf<String>()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val outbox = Outbox(
        scope = scope,
        transmit = { entry -> online.also { if (it) sent += entry.nonce } },
        connected = { online },
        now = { clock },
    )

    @Before
    fun signIn() = outbox.signedIn("me")

    @After
    fun stop() = scope.cancel()

    private fun entry(nonce: String, attachmentIds: List<String> = emptyList()) = Unsent(
        nonce = nonce,
        channelId = "c",
        message = Message(id = nonce, channelId = "c", authorId = "me", authorName = "Me", body = nonce, createdAt = ""),
        attachmentIds = attachmentIds,
        attachments = emptyList(),
    )

    private fun frame(text: String) = outbox.onFrame(Json.parseToJsonElement(text).jsonObject)

    private fun ready() = frame("""{"type":"ready"}""")

    private fun confirm(nonce: String) = frame("""{"type":"message-broadcast","nonce":"$nonce"}""")

    private fun refuse(nonce: String, reason: String, extra: String = "") =
        frame("""{"type":"message-rejected","channelId":"c","nonce":"$nonce","reason":"$reason"$extra}""")

    private fun failure(nonce: String) = outbox.entries.value.single { it.nonce == nonce }.failure

    @Test
    fun `with no connection and nothing waiting, the words stay in the composer`() {
        online = false
        assertFalse(outbox.submit(entry("a")))
        assertTrue(outbox.entries.value.isEmpty())
    }

    @Test
    fun `one is outstanding at a time, so the order holds`() {
        outbox.submit(entry("a"))
        outbox.submit(entry("b"))
        assertEquals(listOf("a"), sent)
        confirm("a")
        assertEquals(listOf("a", "b"), sent)
        confirm("b")
        assertTrue(outbox.entries.value.isEmpty())
    }

    @Test
    fun `a new connection gets the oldest first`() {
        outbox.submit(entry("a"))
        outbox.submit(entry("b"))
        ready()
        assertEquals(listOf("a", "a"), sent)
    }

    @Test
    fun `past the age limit it stops by itself, and the person can send it again`() {
        outbox.submit(entry("a"))
        online = false
        clock += Outbox.MAX_AGE_MS
        online = true
        ready()
        assertEquals(UnsentFailure.NotDelivered, failure("a"))
        assertEquals(listOf("a"), sent)

        outbox.retry("a")
        assertEquals(listOf("a", "a"), sent)
        assertEquals(null, failure("a"))
    }

    @Test
    fun `a frame the server never answers does not hold the line for ever`() {
        outbox.submit(entry("a"))
        outbox.submit(entry("b"))
        clock += Outbox.ANSWER_TIMEOUT_MS
        // Any event looks at the clock; on a phone the timer does.
        outbox.discard("none")
        assertEquals(UnsentFailure.NotDelivered, failure("a"))
        assertEquals(listOf("a", "b"), sent)
    }

    @Test
    fun `a refused resend keeps its row and is never sent again`() {
        outbox.onComposer("c") { handedBack += it.nonce }
        outbox.submit(entry("a"))
        ready()
        refuse("a", "automod")
        assertEquals(UnsentFailure.Refused, failure("a"))
        assertFalse(outbox.canRetry(outbox.entries.value.single()))
        outbox.retry("a")
        ready()
        assertEquals(listOf("a", "a"), sent)
        assertTrue(handedBack.isEmpty())
    }

    @Test
    fun `a first send that is refused goes back to the composer`() {
        outbox.onComposer("c") { handedBack += it.nonce }
        outbox.submit(entry("a"))
        refuse("a", "no-access")
        assertEquals(listOf("a"), handedBack)
        assertTrue(outbox.entries.value.isEmpty())
    }

    @Test
    fun `a rate limit on a resend waits its turn and keeps the order`() {
        outbox.submit(entry("a"))
        outbox.submit(entry("b"))
        ready()
        refuse("a", "rate-limited", ""","retryAfterMs":2000""")
        assertEquals(listOf("a", "a"), sent)
        clock += 2_000
        outbox.discard("none")
        assertEquals(listOf("a", "a", "a"), sent)
    }

    @Test
    fun `a timeout refuses everything waiting for the channel`() {
        outbox.submit(entry("a"))
        outbox.submit(entry("b"))
        frame("""{"type":"sanction-notice","channelId":"c","message":"no"}""")
        assertEquals(UnsentFailure.Refused, failure("a"))
        assertEquals(UnsentFailure.Refused, failure("b"))
        ready()
        assertEquals(listOf("a"), sent)
    }

    @Test
    fun `nothing goes out as somebody else`() {
        outbox.submit(entry("a"))
        outbox.pause()
        ready()
        assertEquals(listOf("a"), sent)
        outbox.signedIn("somebody-else")
        assertTrue(outbox.entries.value.isEmpty())
    }

    @Test
    fun `the same person signing back in after an expiry gets it sent`() {
        outbox.submit(entry("a"))
        outbox.pause()
        outbox.signedIn("me")
        assertEquals(listOf("a", "a"), sent)
    }

    @Test
    fun `an upload the server has swept is not offered again`() {
        outbox.submit(entry("a", attachmentIds = listOf("file")))
        clock += Outbox.UPLOAD_LIFETIME_MS
        outbox.discard("none")
        assertFalse(outbox.canRetry(outbox.entries.value.single()))
    }
}
