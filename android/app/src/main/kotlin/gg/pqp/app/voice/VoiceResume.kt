package gg.pqp.app.voice

import gg.pqp.app.core.VoiceParticipant
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * How long a held call waits for its socket before it is rebuilt instead.
 *
 * The server's own `VOICE_RESUME_TTL_MS`: past it the seat has been given up
 * and the room has been told, so media still running behind it would be
 * somebody heard by a room that no longer lists them.
 */
const val VOICE_RESUME_GRACE_MS = 90_000L

/** What `welcome` handed out that proves a seat is ours on another socket. */
internal data class ResumeClaim(val peerId: String, val token: String)

/** What a socket drop means for the call. */
internal enum class DropPlan {
    /** Stop the media and join again from nothing: every peer-to-peer room. */
    Rebuild,

    /** The media is on its own connection and still up. Touch nothing. */
    KeepMedia,

    /** The seat can be reclaimed but its media is not up, so only that is rebuilt. */
    KeepSeat,

    /** Already being held; the socket is only moving between its own states. */
    AlreadyHeld,
}

internal sealed interface WelcomePlan {
    /** The answer to our own promise, on a socket that never dropped. */
    data object Promised : WelcomePlan

    /** The same seat came back and its media never stopped. */
    data object Keep : WelcomePlan

    /**
     * Build the media. [seatLost] is true when the server had a seat to give
     * back and did not, which is the one case the person is told about.
     */
    data class Build(val seatLost: Boolean) : WelcomePlan
}

/**
 * Whether this device's seat outlives its socket, and what it owes the server.
 *
 * ## The promise, and when it is made
 *
 * `join-voice-room.resume` asks the server to hold the seat for ninety seconds
 * after the socket goes. In a LiveKit room this client keeps that promise: the
 * media is a separate connection to a separate host. In a peer-to-peer room it
 * cannot, because it tears every peer connection down, and promising anyway
 * leaves a participant nobody is behind (CLAUDE.md pitfall 13).
 *
 * A first join does not know which kind of room it is walking into, and
 * `GET /api/voice/backend` answers a different question (what a NEW room would
 * get). So the first join promises nothing. Once `welcome` has named the
 * transport and the media is really up, the same seat is claimed again on the
 * same socket with the promise attached ([promiseDue]).
 *
 * Kept free of Android and coroutines so the rules are pinned by a JVM test.
 * Main thread only, like the controller that owns it.
 */
internal class VoiceSeatKeeper {

    private var channelId: String? = null
    private var claim: ResumeClaim? = null
    private var transport: VoiceTransportKind? = null

    /** The server has been told, and has answered, that this seat can be held. */
    private var promised = false

    /** The join now waiting for a `welcome` carried the promise. */
    private var joinPromises = false

    /** A seat we had was given up on; said once, on the next `welcome`. */
    private var seatLost = false

    private var generation = 0

    /** The socket is gone, or back and unanswered, and the seat is being kept. */
    var holding = false
        private set

    /** A seat we left that the server may not have heard about. */
    var owedLeave: ResumeClaim? = null
        private set

    /** The proof for this seat, whatever it is being used for. */
    val currentClaim: ResumeClaim? get() = claim

    fun joinSent(promisesResume: Boolean) {
        joinPromises = promisesResume
    }

    /** [mediaHeldFor] is the peer id the transport has a session for, or null. */
    fun welcomed(
        channelId: String,
        peerId: String,
        token: String?,
        transport: VoiceTransportKind,
        resumed: Boolean,
        mediaHeldFor: String?,
    ): WelcomePlan {
        val sameSeat = resumed &&
            claim?.peerId == peerId &&
            this.channelId == channelId &&
            this.transport == transport
        val wasHolding = holding
        val lost = seatLost || (wasHolding && promised && !sameSeat)

        this.channelId = channelId
        this.transport = transport
        claim = token?.let { ResumeClaim(peerId, it) }
        promised = joinPromises
        joinPromises = false
        holding = false
        seatLost = false
        generation += 1

        return when {
            sameSeat && mediaHeldFor == peerId ->
                if (wasHolding) WelcomePlan.Keep else WelcomePlan.Promised
            else -> WelcomePlan.Build(seatLost = lost)
        }
    }

    /**
     * The room was moved onto the voice server under us: same seat, other
     * transport. The new media has to come up before anything is promised.
     */
    fun promoted(transport: VoiceTransportKind) {
        this.transport = transport
    }

    /**
     * The claim to promise with, when the promise is true and not yet made.
     * Asked once the media is up.
     */
    fun promiseDue(): ResumeClaim? =
        claim.takeIf { transport == VoiceTransportKind.LiveKit && !promised && !holding }

    /**
     * The claim to withdraw a promise with. A resume that was declined is an
     * ordinary join, and if the room emptied in between it may have reopened
     * peer to peer, where the promise that join carried is one we cannot keep.
     */
    fun retractionDue(): ResumeClaim? =
        claim.takeIf { transport == VoiceTransportKind.Mesh && promised }

    fun dropped(mediaUp: Boolean): DropPlan {
        if (holding) return DropPlan.AlreadyHeld
        if (transport != VoiceTransportKind.LiveKit || claim == null) {
            val lost = seatLost
            forget()
            // A second flap during a rebuild must not swallow the sentence.
            seatLost = lost
            return DropPlan.Rebuild
        }
        holding = true
        generation += 1
        return if (mediaUp) DropPlan.KeepMedia else DropPlan.KeepSeat
    }

    /** Which hold a deadline belongs to. */
    val holdTicket: Int get() = generation

    fun isStillHolding(ticket: Int): Boolean = holding && ticket == generation

    /**
     * Stop waiting for this seat: the grace ran out. It is still owed a leave,
     * because the server's clock starts when IT notices the drop, which can be
     * later than ours.
     */
    fun abandon() {
        val lost = promised
        release()
        seatLost = lost
    }

    /** Leaving on purpose. Answers the proof to send with the leave. */
    fun release(): ResumeClaim? {
        val leaving = claim
        // Peer-to-peer seats go with their socket, so nothing is owed there.
        if (leaving != null && transport == VoiceTransportKind.LiveKit) owedLeave = leaving
        forget()
        return leaving
    }

    /** The seat ended on the server's side, or never outlives this socket. */
    fun forget() {
        channelId = null
        claim = null
        transport = null
        promised = false
        joinPromises = false
        seatLost = false
        holding = false
        generation += 1
    }

    /** The beacon got through for this seat. */
    fun leaveDelivered(delivered: ResumeClaim) {
        if (owedLeave == delivered) owedLeave = null
    }

    /**
     * For a fresh socket, BEFORE any join on it: `leave-voice-room` on a socket
     * that owns a seat hangs up that seat, whatever proof it carries.
     */
    fun takeOwedLeave(): ResumeClaim? = owedLeave.also { owedLeave = null }
}

/**
 * The room as it should be shown while the seat is being kept.
 *
 * A roster can arrive on the new socket before the resume is answered, and a
 * server that has just started may list nobody. Absence is not departure
 * there, so the people on screen stay; a moderator's mute is the one thing
 * that must not wait.
 */
internal fun rosterWhileHolding(
    held: List<VoiceParticipant>,
    incoming: List<VoiceParticipant>,
): List<VoiceParticipant> {
    val byId = incoming.associateBy { it.peerId }
    return held.map { peer ->
        byId[peer.peerId]?.let { peer.copy(serverMuted = it.serverMuted) } ?: peer
    }
}

/**
 * `join-voice-room`.
 *
 * Both transports are declared up front so the server refuses the join BEFORE
 * creating a peer, rather than admitting somebody who then sits in everyone's
 * roster unable to hear or be heard. Omitting the field would be worse: the
 * server reads an absent `transports` as "both".
 *
 * `resume` is sent only as `true`, and only by a caller that knows this room
 * runs on LiveKit. See [VoiceSeatKeeper].
 */
internal fun joinVoiceRoomFrame(
    channelId: String,
    claim: ResumeClaim? = null,
    promisesResume: Boolean = false,
): JsonObject = buildJsonObject {
    put("type", "join-voice-room")
    put("voiceChannelId", channelId)
    put(
        "transports",
        buildJsonArray {
            add(JsonPrimitive("mesh"))
            add(JsonPrimitive("livekit"))
        },
    )
    if (claim != null) {
        put("resumePeerId", claim.peerId)
        put("resumeToken", claim.token)
    }
    if (promisesResume) put("resume", true)
}

/** `leave-voice-room`, with the proof that lets a fresh socket end an old seat. */
internal fun leaveVoiceRoomFrame(claim: ResumeClaim?): JsonObject = buildJsonObject {
    put("type", "leave-voice-room")
    if (claim != null) {
        put("resumePeerId", claim.peerId)
        put("resumeToken", claim.token)
    }
}

internal const val MIC_RESTORE_CHECKS = 10
internal const val MIC_RESTORE_INTERVAL_MS = 500L

internal enum class MicAfterReconnect { Restate, Wait, Republish }

/**
 * What to do about the microphone once the SFU connection is back.
 *
 * The SDK republishes a track by itself unless it was muted when the
 * connection went. Republishing one it is already handling would publish the
 * microphone twice, so a missing track that was not muted is waited for.
 */
internal fun micAfterReconnect(
    published: Boolean,
    wasMuted: Boolean,
    mayPublish: Boolean,
): MicAfterReconnect = when {
    published -> MicAfterReconnect.Restate
    wasMuted && mayPublish -> MicAfterReconnect.Republish
    else -> MicAfterReconnect.Wait
}
