package gg.pqp.app.voice

import kotlinx.serialization.json.JsonObject

/**
 * Holds the server's `welcome`, and everything after it, until the relay list
 * a call is built with has arrived.
 *
 * The join and `GET /api/ice-servers` go out together. When the welcome wins,
 * acting on it would build peer connections with no relay (pitfall 1), and
 * acting on the frames behind it (an `offer`, a roster) before it would lose
 * them, so they wait here and are handed back in the order they came. A frame
 * that arrives before any `welcome`, a refusal above all, is never held.
 *
 * Main thread only, like the controller that owns it.
 */
internal class JoinGate {
    private var generation = 0
    private var waiting = false
    private var held: MutableList<JsonObject>? = null

    /** A join has gone out. Answers the pass that opens the gate for it. */
    fun begin(): Int {
        generation += 1
        waiting = true
        held = null
        return generation
    }

    /** The join is over (hung up, refused, timed out, socket gone): what waited is dropped. */
    fun cancel() {
        generation += 1
        waiting = false
        held = null
    }

    /** True when [frame] was kept for later and must not be acted on now. */
    fun holds(type: String?, frame: JsonObject): Boolean {
        held?.let {
            it += frame
            return true
        }
        if (!waiting || type != "welcome") return false
        held = mutableListOf(frame)
        return true
    }

    /** The relay list is here. What waited, in order, or null when [pass] is not the current join's. */
    fun open(pass: Int): List<JsonObject>? {
        if (!waiting || pass != generation) return null
        waiting = false
        return held.orEmpty().also { held = null }
    }
}
