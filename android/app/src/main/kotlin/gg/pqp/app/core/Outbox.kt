package gg.pqp.app.core

import gg.pqp.app.attachments.PendingAttachment
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull

/** One message the server has not confirmed yet. */
data class Unsent(
    /** Also the optimistic row's id, and what makes sending it again safe. */
    val nonce: String,
    val channelId: String,
    /** The row the transcript draws until the server's own arrives. */
    val message: Message,
    val attachmentIds: List<String>,
    /** The composer's chips, to hand back with the words on a refusal. */
    val attachments: List<PendingAttachment>,
    /** Why it stopped being sent; null while it is still on its way. */
    val failure: UnsentFailure? = null,
    /** When it was written (or retried), on the outbox's clock. */
    val queuedAt: Long = 0L,
    /** When the files were first handed over, which no retry moves. */
    val uploadedAt: Long = 0L,
    val account: String? = null,
    /** Frames that left for this message. */
    val sends: Int = 0,
    /** The first frame left as the person tapped Send, with nothing ahead of it. */
    val direct: Boolean = false,
    /** Not to be sent again before this (a rate limit, a database outage). */
    val notBefore: Long = 0L,
)

enum class UnsentFailure {
    /** No answer in time: the person may try again. */
    NotDelivered,

    /** The server said no. Sending the same thing again is not offered. */
    Refused,
}

/**
 * Every message written on this phone that the server has not confirmed.
 *
 * A socket can die without saying so: the frame "leaves", nothing arrives, and
 * the phone only finds out when a ping goes unanswered. So a message stays here
 * until its own `message-broadcast` (or a refusal) comes back, and is sent again
 * with the same nonce on the next connection. The server stores a nonce once per
 * author and channel and answers a repeat with the message it already has
 * (`findMessageByNonce` in `server/src/ws/chat.ts`, the unique index
 * `idx_messages_nonce` for two machines racing), so sending again cannot post
 * twice.
 *
 * One frame is outstanding at a time whenever anything is waiting, which is what
 * keeps the order. It lives with the session, not with a screen, so leaving the
 * channel does not strand a message. It is in memory only: a killed app forgets.
 */
class Outbox(
    private val scope: CoroutineScope,
    /** Puts a `message-create` on the socket; false when it could not leave. */
    private val transmit: (Unsent) -> Boolean,
    private val connected: () -> Boolean,
    /** Told after a confirmation, so a socket nobody is watching from can unsubscribe. */
    private val confirmed: () -> Unit = {},
    private val now: () -> Long,
) {
    private val _entries = MutableStateFlow<List<Unsent>>(emptyList())

    /** In sending order. */
    val entries: StateFlow<List<Unsent>> = _entries.asStateFlow()

    /** Whose messages may be sent. Null while nobody is signed in. */
    private var account: String? = null

    /** The nonce waiting for its answer on this connection. */
    private var inFlight: String? = null
    private var inFlightSince = 0L
    private var timer: Job? = null

    /** Screens that can take a refused message's words back into the composer. */
    private val composers = mutableMapOf<String, MutableList<(Unsent) -> Unit>>()

    @Synchronized
    fun signedIn(userId: String) {
        account = userId
        _entries.value = _entries.value.filter { it.account == userId }
        inFlight = null
        tick()
    }

    /** The session expired: kept, unsent, for the same person signing back in. */
    @Synchronized
    fun pause() {
        account = null
        inFlight = null
        tick()
    }

    /** Sign out. */
    @Synchronized
    fun clear() {
        account = null
        inFlight = null
        _entries.value = emptyList()
        tick()
    }

    @Synchronized
    fun onComposer(channelId: String, handBack: (Unsent) -> Unit): () -> Unit {
        composers.getOrPut(channelId) { mutableListOf() }.add(handBack)
        return { synchronized(this) { composers[channelId]?.remove(handBack) } }
    }

    /**
     * Take a message. False when it could not leave and nothing is kept, so the
     * composer holds on to the words.
     */
    @Synchronized
    fun submit(entry: Unsent): Boolean {
        val queued = entry.copy(queuedAt = now(), uploadedAt = now(), account = account)
        val waiting = _entries.value.any { it.failure == null && it.account == account }
        if (waiting && connected()) {
            _entries.value = _entries.value + queued
            tick()
            return true
        }
        // Also the call that tells a dead client to reconnect.
        if (!transmit(queued)) return false
        _entries.value = _entries.value + queued.copy(sends = 1, direct = !waiting)
        inFlight = queued.nonce
        inFlightSince = now()
        tick()
        return true
    }

    /** `ready`: whatever was outstanding went to a connection that is gone. */
    @Synchronized
    fun onConnected() {
        inFlight = null
        tick()
    }

    fun onFrame(frame: JsonObject) {
        when (frame.text("type")) {
            "ready" -> onConnected()
            "message-broadcast" -> frame.text("nonce")?.let(::onConfirmed)
            "message-rejected" -> onRejected(frame)
            "sanction-notice" -> frame.text("channelId")?.let(::onSanctioned)
        }
    }

    private fun onConfirmed(nonce: String) {
        synchronized(this) {
            if (_entries.value.none { it.nonce == nonce }) return
            remove(nonce)
            tick()
        }
        confirmed()
    }

    @Synchronized
    private fun onRejected(frame: JsonObject) {
        val entry = _entries.value.firstOrNull { it.nonce == frame.text("nonce") } ?: return
        val reason = frame.text("reason")
        if (inFlight == entry.nonce) inFlight = null
        val composer = composers[entry.channelId]?.lastOrNull()
        when {
            composer != null && isFirstAndAlone(entry) -> {
                remove(entry.nonce)
                composer(entry)
            }
            // No decision was made about the message itself: wait and go again.
            reason in RETRIABLE -> {
                val wait = frame["retryAfterMs"]?.jsonPrimitive?.longOrNull ?: 0L
                replace(entry.copy(notBefore = now() + maxOf(wait, MIN_RETRY_WAIT_MS)))
            }
            else -> replace(entry.copy(failure = UnsentFailure.Refused))
        }
        tick()
    }

    /** A timeout names no nonce: everything waiting for that channel is refused. */
    @Synchronized
    private fun onSanctioned(channelId: String) {
        val waiting = _entries.value.filter { it.channelId == channelId && it.failure == null }
        val composer = composers[channelId]?.lastOrNull()
        val only = waiting.singleOrNull()
        if (only != null && composer != null && isFirstAndAlone(only)) {
            remove(only.nonce)
            composer(only)
        } else {
            waiting.forEach { replace(it.copy(failure = UnsentFailure.Refused)) }
        }
        if (waiting.any { it.nonce == inFlight }) inFlight = null
        tick()
    }

    /** The person asked. It goes to the back of the line, under the same nonce. */
    @Synchronized
    fun retry(nonce: String) {
        val entry = _entries.value.firstOrNull { it.nonce == nonce } ?: return
        if (!canRetry(entry)) return
        remove(nonce)
        _entries.value = _entries.value + entry.copy(failure = null, queuedAt = now(), notBefore = 0L)
        tick()
    }

    @Synchronized
    fun discard(nonce: String) {
        remove(nonce)
        tick()
    }

    /** An unclaimed upload is swept after an hour, and the message would post without it. */
    fun canRetry(entry: Unsent): Boolean =
        entry.failure == UnsentFailure.NotDelivered &&
            (entry.attachmentIds.isEmpty() || now() - entry.uploadedAt < UPLOAD_LIFETIME_MS)

    private fun isFirstAndAlone(entry: Unsent): Boolean =
        entry.direct && entry.sends == 1 &&
            _entries.value.none { it.nonce != entry.nonce && it.failure == null }

    private fun remove(nonce: String) {
        if (inFlight == nonce) inFlight = null
        _entries.value = _entries.value.filterNot { it.nonce == nonce }
    }

    private fun replace(entry: Unsent) {
        _entries.value = _entries.value.map { if (it.nonce == entry.nonce) entry else it }
    }

    /** Give up on what is too old, send the next one, and set the alarm for whichever is due. */
    @Synchronized
    private fun tick() {
        timer?.cancel()
        val time = now()
        if (!connected()) inFlight = null
        _entries.value
            .filter { it.failure == null }
            .filter {
                time - it.queuedAt >= MAX_AGE_MS ||
                    (it.nonce == inFlight && time - inFlightSince >= ANSWER_TIMEOUT_MS)
            }
            .forEach {
                if (it.nonce == inFlight) inFlight = null
                replace(it.copy(failure = UnsentFailure.NotDelivered))
            }

        val next = _entries.value.firstOrNull { it.failure == null && it.account == account }
        if (account != null && inFlight == null && next != null && connected() && time >= next.notBefore) {
            if (transmit(next)) {
                inFlight = next.nonce
                inFlightSince = time
                replace(next.copy(sends = next.sends + 1))
            }
        }

        val due = _entries.value.filter { it.failure == null }.flatMap {
            listOfNotNull(
                it.queuedAt + MAX_AGE_MS,
                it.notBefore.takeIf { at -> at > time },
                (inFlightSince + ANSWER_TIMEOUT_MS).takeIf { _ -> it.nonce == inFlight },
            )
        }.minOrNull() ?: return
        timer = scope.launch {
            delay((due - time).coerceAtLeast(MIN_RETRY_WAIT_MS))
            tick()
        }
    }

    private fun JsonObject.text(key: String): String? =
        runCatching { this[key]?.jsonPrimitive?.contentOrNull }.getOrNull()

    companion object {
        /** Past this a message is not sent on its own: arriving much later would surprise. */
        const val MAX_AGE_MS = 5 * 60_000L

        /**
         * One attempt on a live connection. Longer than it takes the socket's
         * ping to notice a dead one, so only a frame the server dropped in
         * silence gets here.
         */
        const val ANSWER_TIMEOUT_MS = 60_000L

        const val UPLOAD_LIFETIME_MS = 50 * 60_000L
        private const val MIN_RETRY_WAIT_MS = 1_000L
        private val RETRIABLE = setOf("rate-limited", "slow-mode", "database-unavailable")
    }
}
