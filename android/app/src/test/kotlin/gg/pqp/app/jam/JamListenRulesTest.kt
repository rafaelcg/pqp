package gg.pqp.app.jam

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The studio's mute, solo and scrub rules, with no engine and no view. */
class JamListenRulesTest {
    // --- the mix ---

    @Test
    fun `nothing muted hears everything, and a mute silences one lane`() {
        val mix = JamListenMix()
        assertTrue(mix.isDefault)
        assertTrue(mix.isAudible("a") && mix.isAudible("b"))
        val muted = mix.toggleMute("a")
        assertFalse(muted.isAudible("a"))
        assertTrue(muted.isAudible("b"))
        assertTrue("pressing again brings it back", muted.toggleMute("a").isDefault)
    }

    @Test
    fun `solo wins over that lane's own mute, and the mute comes back when the solo ends`() {
        val mix = JamListenMix().toggleMute("a").toggleSolo("a")
        assertTrue("hear only a, even though a is muted", mix.isAudible("a"))
        assertFalse(mix.isAudible("b"))
        val ended = mix.toggleSolo("a")
        assertFalse("a's own mute is still there", ended.isAudible("a"))
        assertTrue(ended.isAudible("b"))
    }

    @Test
    fun `a lane pushed back by somebody else's solo joins the solo when its speaker is pressed`() {
        val mix = JamListenMix().toggleSolo("a")
        assertFalse(mix.isAudible("b"))
        val joined = mix.toggleMute("b")
        assertTrue("the press did what its icon says: b is heard", joined.isAudible("b"))
        assertTrue(joined.isAudible("a"))
        assertFalse(joined.isAudible("c"))
    }

    @Test
    fun `pressing the speaker of a soloed lane mutes it and takes it out of the solo`() {
        val mix = JamListenMix().toggleSolo("a").toggleMute("b").toggleSolo("b")
        val quiet = mix.toggleMute("a")
        assertFalse(quiet.isAudible("a"))
        assertTrue(quiet.isAudible("b"))
    }

    @Test
    fun `long-press on a soloed lane ends the whole solo, also when others joined it`() {
        val mix = JamListenMix().toggleSolo("a").toggleMute("b")
        assertTrue(mix.isSoloed("b"))
        val ended = mix.toggleSolo("a")
        assertTrue(ended.soloed.isEmpty())
        assertTrue(ended.isAudible("c"))
    }

    @Test
    fun `a lane that is gone leaves no trace, and the others keep their state`() {
        val mix = JamListenMix().toggleMute("band").toggleMute("take").toggleSolo("take")
        val forgotten = mix.forget("take")
        assertFalse(forgotten.isMuted("take"))
        assertFalse(forgotten.isSoloed("take"))
        assertTrue(forgotten.isMuted("band"))
    }

    // --- the arithmetic of scrubbing ---

    @Test
    fun `a touch is a fraction of the bar and is kept inside the song`() {
        assertEquals(15_000.0, JamScrub.position(150f, 300f, 30_000.0), 1e-9)
        assertEquals(0.0, JamScrub.position(-20f, 300f, 30_000.0), 1e-9)
        assertEquals(30_000.0, JamScrub.position(900f, 300f, 30_000.0), 1e-9)
        assertEquals(0.0, JamScrub.position(10f, 0f, 30_000.0), 1e-9)
        assertEquals(0.25f, JamScrub.fraction(7_500.0, 30_000.0), 1e-6f)
        assertEquals(0f, JamScrub.fraction(7_500.0, 0.0), 0f)
        assertEquals(30_000.0, JamScrub.clamp(99_999.0, 30_000.0), 0.0)
        assertEquals(0.0, JamScrub.clamp(Double.NaN, 30_000.0), 0.0)
    }

    @Test
    fun `TalkBack moves five seconds a step and lands on the end`() {
        assertEquals(15_000.0, JamScrub.stepped(10_000.0, forward = true, durationMs = 28_000.0), 0.0)
        assertEquals(5_000.0, JamScrub.stepped(10_000.0, forward = false, durationMs = 28_000.0), 0.0)
        assertEquals(0.0, JamScrub.stepped(2_000.0, forward = false, durationMs = 28_000.0), 0.0)
        assertEquals(28_000.0, JamScrub.stepped(26_000.0, forward = true, durationMs = 28_000.0), 0.0)
        // A set-progress snaps to the same steps it announces, and the last one is the end.
        assertEquals(10_000.0, JamScrub.snapped(9.2f, 28_000.0), 0.0)
        assertEquals(28_000.0, JamScrub.snapped(27.0f, 28_000.0), 0.0)
        assertEquals(5, JamScrub.steps(28_000.0))
        assertEquals(0, JamScrub.steps(0.0))
    }

    @Test
    fun `the haptic tick fires on reaching an end the finger was not at, not while it stays there`() {
        assertTrue(JamScrub.reachedEdge(0.4f, 0f))
        assertTrue(JamScrub.reachedEdge(0.6f, 1f))
        assertFalse(JamScrub.reachedEdge(0f, 0f))
        assertFalse(JamScrub.reachedEdge(1f, 1f))
        assertFalse(JamScrub.reachedEdge(0.2f, 0.3f))
        assertTrue("a tap on the first moment of a song that is parked in the middle", JamScrub.reachedEdge(0.5f, 0f))
    }

    // --- a scrub holds the sound ---

    private class FakeTransport(var playing: Boolean, override val durationMs: Double = 30_000.0, var position: Double = 10_000.0) : ScrubTransport {
        val log = mutableListOf<String>()
        override val isPlaying get() = playing
        override val positionMs get() = position
        override fun holdForScrub() {
            // The engine goes quiet; what the transport reports is the intent, which only something else changes.
            log += "hold"
        }

        override fun seekTo(ms: Double) {
            log += "seek:${ms.toInt()}"
            position = ms
        }

        override fun resume() {
            log += "resume"
            playing = true
        }

        override fun stopAtEnd() {
            log += "stopAtEnd"
        }
    }

    @Test
    fun `a playing song goes quiet under the finger and goes on from where it lets go`() {
        val t = FakeTransport(playing = true)
        val session = JamScrubSession(t)
        session.begin()
        session.moveTo(20_000.0)
        session.moveTo(5_000.0)
        session.end()
        assertEquals(listOf("hold", "seek:20000", "seek:5000", "resume"), t.log)
        assertTrue(t.playing)
    }

    @Test
    fun `a call or a pause during the drag is not undone by letting go`() {
        val t = FakeTransport(playing = true)
        val session = JamScrubSession(t)
        session.begin()
        session.moveTo(8_000.0)
        // A call arrives: the owner pauses the song and gives the audio focus back.
        t.playing = false
        session.end()
        assertEquals(listOf("hold", "seek:8000"), t.log)
        assertFalse(t.playing)
    }

    @Test
    fun `a song that was not playing is only moved`() {
        val t = FakeTransport(playing = false)
        val session = JamScrubSession(t)
        session.begin()
        session.moveTo(12_000.0)
        session.end()
        assertEquals(listOf("seek:12000"), t.log)
        assertFalse(t.playing)
    }

    @Test
    fun `a release on the last millisecond stays at the end instead of starting over`() {
        val t = FakeTransport(playing = true)
        val session = JamScrubSession(t)
        session.begin()
        session.moveTo(99_999.0)
        session.end()
        assertEquals(30_000.0, t.position, 0.0)
        assertEquals(listOf("hold", "seek:30000", "stopAtEnd"), t.log)
    }

    @Test
    fun `letting go twice, or moving with no finger down, is harmless`() {
        val t = FakeTransport(playing = true)
        val session = JamScrubSession(t)
        session.moveTo(1_000.0)
        session.end()
        assertTrue(t.log.isEmpty())
        session.begin()
        session.begin()
        session.end()
        session.end()
        assertEquals(listOf("hold", "resume"), t.log)
        assertFalse(session.active)
    }

    // --- the first-time note ---

    @Test
    fun `the note is remembered, and a store that cannot be read says it was never seen`() {
        val map = HashMap<String, String>()
        val kv = object : gg.pqp.app.jam.record.KeyValue {
            override fun get(key: String) = map[key]
            override fun put(key: String, value: String) {
                map[key] = value
            }

            override fun remove(key: String) {
                map.remove(key)
            }
        }
        val store = JamListenHintStore(kv)
        assertFalse(store.seen)
        store.markSeen()
        assertTrue(store.seen)
        assertTrue(JamListenHintStore(kv).seen)
        assertFalse(JamListenHintStore(null).seen)
        JamListenHintStore(null).markSeen()
        assertNull(map["nothing"])
    }
}
