package gg.pqp.app.invites

import gg.pqp.app.core.Channel
import gg.pqp.app.core.VoiceParticipant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Where an invite made in a call lands. Every "no" is the ordinary landing. */
class InviteCallTest {
    private fun channel(id: String, type: String) =
        Channel(id = id, serverId = "s1", name = id, type = type)

    private fun person(user: String, peer: String = user) =
        VoiceParticipant(peerId = peer, userId = user, displayName = user)

    private val channels = listOf(channel("text", "text"), channel("lobby", "voice"), channel("film", "watch_party"))

    @Test
    fun `the voice channel the server named is opened`() {
        assertEquals("lobby", InviteCall.channel(channels, "lobby")?.id)
    }

    @Test
    fun `anything else is the ordinary landing`() {
        // An ordinary invite, or a server without the field.
        assertNull(InviteCall.channel(channels, null))
        // A list that did not load, and a channel this person cannot see.
        assertNull(InviteCall.channel(null, "lobby"))
        assertNull(InviteCall.channel(channels, "hidden"))
        assertNull(InviteCall.channel(channels, "text"))
        assertNull(InviteCall.channel(channels, "film"))
    }

    @Test
    fun `the people inside are said once each, without the reader`() {
        val roster = listOf(person("ana", "p1"), person("me", "p2"), person("ana", "p3"), person("leo", "p4"))
        assertEquals(listOf("ana", "leo"), InviteCall.people(roster, "me").map { it.userId })
        assertTrue(InviteCall.people(null, "me").isEmpty())
        assertTrue(InviteCall.people(listOf(person("me")), "me").isEmpty())
    }
}
