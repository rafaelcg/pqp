package gg.pqp.app.voice

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The join goes out beside the relay list, so either answer can come first. */
class JoinGateTest {
    private val gate = JoinGate()

    private fun frame(type: String, n: Int = 0): JsonObject = buildJsonObject { put("type", type); put("n", n) }

    private fun holds(frame: JsonObject, type: String) = gate.holds(type, frame)

    @Test
    fun `a welcome that beats the relay list waits, and what follows it keeps its order`() {
        val pass = gate.begin()
        val welcome = frame("welcome")
        val offer = frame("offer", 1)
        val roster = frame("voice-roster", 2)
        assertTrue(holds(welcome, "welcome"))
        assertTrue(holds(offer, "offer"))
        assertTrue(holds(roster, "voice-roster"))
        assertEquals(listOf(welcome, offer, roster), gate.open(pass))
        assertFalse(holds(frame("offer", 3), "offer"))
    }

    @Test
    fun `a relay list that arrives first leaves the welcome alone`() {
        assertEquals(emptyList<JsonObject>(), gate.open(gate.begin()))
        assertFalse(holds(frame("welcome"), "welcome"))
    }

    @Test
    fun `a refusal before any welcome is not held`() {
        gate.begin()
        assertFalse(holds(frame("voice-room-full"), "voice-room-full"))
        assertFalse(holds(frame("voice-roster"), "voice-roster"))
    }

    @Test
    fun `hanging up drops what waited, and the late relay list opens nothing`() {
        val pass = gate.begin()
        assertTrue(holds(frame("welcome"), "welcome"))
        gate.cancel()
        assertFalse(holds(frame("welcome"), "welcome"))
        assertNull(gate.open(pass))
    }

    @Test
    fun `a second join is not opened by the first one's relay list`() {
        val first = gate.begin()
        val second = gate.begin()
        val welcome = frame("welcome")
        assertTrue(holds(welcome, "welcome"))
        assertNull(gate.open(first))
        assertEquals(listOf(welcome), gate.open(second))
    }

    @Test
    fun `a welcome with no join waiting passes through`() {
        assertFalse(holds(frame("welcome"), "welcome"))
    }
}
