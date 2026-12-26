package gg.pqp.app.voice

import gg.pqp.app.core.VoiceParticipant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** When a seat outlives its socket, and when it must not. */
class VoiceResumeTest {

    private val sfu = VoiceTransportKind.LiveKit
    private val mesh = VoiceTransportKind.Mesh

    private fun VoiceSeatKeeper.join(
        peer: String = "p1",
        token: String? = "t1",
        transport: VoiceTransportKind = sfu,
        channel: String = "c1",
    ): WelcomePlan {
        joinSent(promisesResume = false)
        return welcomed(channel, peer, token, transport, resumed = false, mediaHeldFor = null)
    }

    /** Joined, media up, promise made and answered. */
    private fun seated(): VoiceSeatKeeper = VoiceSeatKeeper().apply {
        join()
        val claim = promiseDue()!!
        joinSent(promisesResume = true)
        assertEquals(
            WelcomePlan.Promised,
            welcomed("c1", claim.peerId, "t2", sfu, resumed = true, mediaHeldFor = claim.peerId),
        )
    }

    private fun VoiceSeatKeeper.claimAnswered(
        peer: String,
        resumed: Boolean,
        held: String?,
        transport: VoiceTransportKind = sfu,
    ): WelcomePlan {
        joinSent(promisesResume = true)
        return welcomed("c1", peer, "t3", transport, resumed, mediaHeldFor = held)
    }

    @Test
    fun `a restart keeps the seat and the media`() {
        val seats = seated()
        assertEquals(DropPlan.KeepMedia, seats.dropped(mediaUp = true))
        assertEquals(ResumeClaim("p1", "t2"), seats.currentClaim)
        assertEquals(WelcomePlan.Keep, seats.claimAnswered("p1", resumed = true, held = "p1"))
        assertFalse(seats.holding)
        assertEquals("the next drop uses the newest proof", ResumeClaim("p1", "t3"), seats.currentClaim)
        assertNull("the claiming join already carried the promise", seats.promiseDue())
    }

    @Test
    fun `two restarts in a row keep the first hold and its claim`() {
        val seats = seated()
        seats.dropped(mediaUp = true)
        val ticket = seats.holdTicket
        seats.joinSent(promisesResume = true)
        // Gone again before the welcome landed.
        assertEquals(DropPlan.AlreadyHeld, seats.dropped(mediaUp = true))
        assertTrue(seats.isStillHolding(ticket))
        assertEquals(WelcomePlan.Keep, seats.claimAnswered("p1", resumed = true, held = "p1"))
        assertFalse("the old deadline must not fire", seats.isStillHolding(ticket))
        assertEquals(DropPlan.KeepMedia, seats.dropped(mediaUp = true))
        assertFalse(seats.isStillHolding(ticket))
        assertEquals(WelcomePlan.Keep, seats.claimAnswered("p1", resumed = true, held = "p1"))
    }

    @Test
    fun `a peer to peer room promises nothing and is rebuilt`() {
        val seats = VoiceSeatKeeper()
        seats.join(transport = mesh)
        assertNull(seats.promiseDue())
        assertEquals(DropPlan.Rebuild, seats.dropped(mediaUp = true))
        assertFalse(seats.holding)
        assertNull("the proof of a dead seat is not presented", seats.currentClaim)
        assertNull(seats.owedLeave)
    }

    @Test
    fun `a first join never promises, whatever the server answers`() {
        val frame = joinVoiceRoomFrame("c1")
        assertEquals(setOf("type", "voiceChannelId", "transports"), frame.keys)
    }

    @Test
    fun `a room promoted to the voice server promises once its media is up`() {
        val seats = VoiceSeatKeeper()
        seats.join(transport = mesh)
        seats.promoted(sfu)
        assertEquals(ResumeClaim("p1", "t1"), seats.promiseDue())
    }

    @Test
    fun `a promise the server never answered is not assumed`() {
        val seats = VoiceSeatKeeper()
        seats.join()
        seats.joinSent(promisesResume = true)
        assertEquals(DropPlan.KeepMedia, seats.dropped(mediaUp = true))
        // Released by the server, so the claim is declined. Nothing was lost
        // that this person had been given.
        assertEquals(WelcomePlan.Build(seatLost = false), seats.claimAnswered("p2", resumed = false, held = "p1"))
    }

    @Test
    fun `media that never came up is rebuilt under the same seat`() {
        val seats = VoiceSeatKeeper()
        seats.join()
        assertEquals(DropPlan.KeepSeat, seats.dropped(mediaUp = false))
        assertEquals(WelcomePlan.Build(seatLost = false), seats.claimAnswered("p1", resumed = true, held = null))
    }

    @Test
    fun `media lost during the outage is rebuilt under the same seat`() {
        val seats = seated()
        seats.dropped(mediaUp = true)
        assertEquals(WelcomePlan.Build(seatLost = false), seats.claimAnswered("p1", resumed = true, held = null))
        assertEquals("p1", seats.currentClaim?.peerId)
    }

    @Test
    fun `a declined resume rebuilds and says so`() {
        // An expired proof, a kick or a move while we were away: all of them
        // arrive as an ordinary welcome with a new peer id.
        val seats = seated()
        seats.dropped(mediaUp = true)
        assertEquals(WelcomePlan.Build(seatLost = true), seats.claimAnswered("p2", resumed = false, held = "p1"))
        assertEquals("p2", seats.currentClaim?.peerId)
        // Said once.
        seats.dropped(mediaUp = true)
        assertEquals(WelcomePlan.Keep, seats.claimAnswered("p2", resumed = true, held = "p2"))
    }

    @Test
    fun `a declined resume into a peer to peer room takes the promise back`() {
        val seats = seated()
        seats.dropped(mediaUp = true)
        seats.claimAnswered("p2", resumed = false, held = "p1", transport = mesh)
        assertEquals("p2", seats.retractionDue()?.peerId)
        seats.joinSent(promisesResume = false)
        assertEquals(
            "the mesh just built is not built twice",
            WelcomePlan.Promised,
            seats.welcomed("c1", "p2", "t4", mesh, resumed = true, mediaHeldFor = "p2"),
        )
        assertNull(seats.retractionDue())
        assertEquals(DropPlan.Rebuild, seats.dropped(mediaUp = true))
    }

    @Test
    fun `resumed for a seat we do not hold is not a resume`() {
        val seats = seated()
        seats.dropped(mediaUp = true)
        assertEquals(WelcomePlan.Build(seatLost = true), seats.claimAnswered("other", resumed = true, held = "p1"))
    }

    @Test
    fun `hanging up during the outage leaves a debt and no seat`() {
        val seats = seated()
        seats.dropped(mediaUp = true)
        val left = seats.release()
        assertEquals(ResumeClaim("p1", "t2"), left)
        assertFalse(seats.holding)
        assertNull("nothing left to claim with", seats.currentClaim)
        assertEquals(left, seats.takeOwedLeave())
        assertNull("sent once", seats.takeOwedLeave())
    }

    @Test
    fun `a delivered beacon settles the debt, and only its own`() {
        val seats = seated()
        val left = seats.release()!!
        seats.leaveDelivered(ResumeClaim("someone-else", "x"))
        assertEquals(left, seats.owedLeave)
        seats.leaveDelivered(left)
        assertNull(seats.owedLeave)
    }

    @Test
    fun `an outage past the grace gives the seat back and says so`() {
        val seats = seated()
        seats.dropped(mediaUp = true)
        assertTrue(seats.isStillHolding(seats.holdTicket))
        seats.abandon()
        assertFalse(seats.holding)
        assertEquals("p1", seats.takeOwedLeave()?.peerId)
        // The socket flaps once more before the new join lands.
        assertEquals(DropPlan.Rebuild, seats.dropped(mediaUp = false))
        assertEquals(WelcomePlan.Build(seatLost = true), seats.join(peer = "p2"))
        assertEquals(WelcomePlan.Build(seatLost = false), seats.join(peer = "p3"))
    }

    @Test
    fun `a server that issues no proof is a rebuild`() {
        val seats = VoiceSeatKeeper()
        seats.join(token = null)
        assertNull(seats.promiseDue())
        assertEquals(DropPlan.Rebuild, seats.dropped(mediaUp = true))
    }

    @Test
    fun `the hold lasts as long as the server's`() {
        val server = gg.pqp.app.protocol.RepoSources.read("server/src/ws/voice-resume-token.ts")
        assertTrue(server.contains("VOICE_RESUME_TTL_MS = 90_000"))
        assertEquals(90_000L, VOICE_RESUME_GRACE_MS)
    }

    @Test
    fun `an empty roster from a server that just started removes nobody`() {
        val held = listOf(person("a"), person("b"))
        assertEquals(held, rosterWhileHolding(held, emptyList()))
    }

    @Test
    fun `a moderator's mute does not wait for the resume`() {
        val held = listOf(person("a"), person("b", sharing = true))
        val shown = rosterWhileHolding(held, listOf(person("b").copy(serverMuted = true)))
        assertEquals(listOf("a", "b"), shown.map { it.peerId })
        assertTrue(shown[1].serverMuted)
        assertTrue("a share is not dropped on a restarted server's word", shown[1].sharingScreen)
    }

    @Test
    fun `a microphone that was muted when the network went is published again`() {
        assertEquals(MicAfterReconnect.Republish, micAfterReconnect(published = false, wasMuted = true, mayPublish = true))
        assertEquals(MicAfterReconnect.Restate, micAfterReconnect(published = true, wasMuted = true, mayPublish = true))
        // The SDK is putting this one back itself; twice would be two microphones.
        assertEquals(MicAfterReconnect.Wait, micAfterReconnect(published = false, wasMuted = false, mayPublish = true))
        assertEquals(MicAfterReconnect.Wait, micAfterReconnect(published = false, wasMuted = true, mayPublish = false))
    }

    private fun person(id: String, sharing: Boolean = false) =
        VoiceParticipant(peerId = id, userId = "u-$id", displayName = id, sharingScreen = sharing)
}
