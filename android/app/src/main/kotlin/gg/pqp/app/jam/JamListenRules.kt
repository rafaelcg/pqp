package gg.pqp.app.jam

import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min

/*
 * WHAT A PERSON DOES TO THE SONG IN THEIR OWN EARS, AND HOW THEY MOVE THROUGH IT: the studio's mute, solo and scrub,
 * pure. A test for each (`JamListenRulesTest`), no engine and no view.
 *
 * Everything here is LOCAL to this phone. Nothing in this file reaches the server and nothing changes the file that is
 * recorded or sent: mute and solo move a stem's level while the person listens, and a scrub moves the transport. The
 * song screen has had both since the first build; the studio gets them from the same rules, which are iOS's
 * (`JamListenRules.swift`) and the web's (`lib/jam-listen-mix.ts`, `lib/jam-seek.ts`).
 */

/**
 * Which lanes the person hears, by track id. The person's own new take is a lane too ([take id] in the studio), so the
 * band can be muted to hear the take alone and the take to hear the band alone.
 *
 * THE RULE (`JamMixRules.isAudible`): while anything is soloed only the soloed lanes are heard, and SOLO WINS OVER THAT
 * LANE'S OWN MUTE. With nothing soloed a lane is heard unless it is muted. A mute is not forgotten while a solo is on:
 * it comes back when the solo ends.
 */
data class JamListenMix(
    val muted: Set<String> = emptySet(),
    val soloed: Set<String> = emptySet(),
) {
    val isDefault: Boolean get() = muted.isEmpty() && soloed.isEmpty()

    fun isAudible(id: String): Boolean = JamMixRules.isAudible(id, soloed, muted)

    fun isSoloed(id: String): Boolean = id in soloed

    fun isMuted(id: String): Boolean = id in muted

    /**
     * The speaker button. It does what its icon says, whatever the reason the lane is quiet:
     *  - a lane that is heard goes quiet (and leaves the solo group);
     *  - a lane that is quiet is heard again. If it was quiet because ANOTHER lane is soloed it joins the solo group,
     *    because "unmuting" it and still not hearing it would be a button that did nothing.
     */
    fun toggleMute(id: String): JamListenMix =
        if (isAudible(id)) {
            copy(muted = muted + id, soloed = soloed - id)
        } else {
            copy(muted = muted - id, soloed = if (soloed.isNotEmpty()) soloed + id else soloed)
        }

    /**
     * "Hear only this" (long-press). On a lane that is already soloed it ends the solo for everybody ("hear everyone
     * again", also when other lanes joined the group). The lane's own mute is kept: it comes back with the band.
     */
    fun toggleSolo(id: String): JamListenMix = if (id in soloed) copy(soloed = emptySet()) else copy(soloed = soloed + id)

    /** A lane that is gone (the take was thrown away) leaves no trace on the next one of the same id. */
    fun forget(id: String): JamListenMix = copy(muted = muted - id, soloed = soloed - id)
}

/**
 * Whether the one-line "only you hear this" note has been read. Shown from the first time the lanes appear until the
 * studio closes, then never again on this phone.
 */
class JamListenHintStore(private val store: gg.pqp.app.jam.record.KeyValue?) {
    val seen: Boolean get() = runCatching { store?.get(KEY) == "1" }.getOrDefault(false)

    fun markSeen() {
        runCatching { store?.put(KEY, "1") }
    }

    companion object {
        const val KEY = "listen.hintSeen"
    }
}

object JamScrub {
    /** What TalkBack's adjust gestures move by: five seconds, like the web's arrow keys. */
    const val ACCESSIBILITY_STEP_MS = 5_000.0

    /** A song time, kept inside the song. */
    fun clamp(ms: Double, durationMs: Double): Double =
        if (!ms.isFinite()) 0.0 else min(max(0.0, durationMs), max(0.0, ms))

    /** Where a touch at [x] across a bar of [width] lands, ms from the origin: the song screen's ruler arithmetic. */
    fun position(x: Float, width: Float, durationMs: Double): Double = JamPlayhead.position(x, width, durationMs)

    /** How far through the song [ms] is, 0..1 (0 for a song with no length yet). */
    fun fraction(ms: Double, durationMs: Double): Float =
        if (durationMs > 0) (ms / durationMs).toFloat().coerceIn(0f, 1f) else 0f

    /** One TalkBack step, clamped to the song. */
    fun stepped(positionMs: Double, forward: Boolean, durationMs: Double): Double =
        clamp(positionMs + if (forward) ACCESSIBILITY_STEP_MS else -ACCESSIBILITY_STEP_MS, durationMs)

    /**
     * What a TalkBack "set progress" to [targetSeconds] means: the nearest five second step, so the adjust gesture
     * lands on the same values it announces. The last step is the end of the song.
     */
    fun snapped(targetSeconds: Float, durationMs: Double): Double {
        val step = ACCESSIBILITY_STEP_MS / 1000.0
        val ms = Math.round(targetSeconds / step) * step * 1000.0
        return clamp(if (targetSeconds * 1000.0 >= durationMs - ACCESSIBILITY_STEP_MS / 2) durationMs else ms, durationMs)
    }

    /** The steps a slider has between its ends (one every five seconds), for TalkBack's adjustable node. */
    fun steps(durationMs: Double): Int = max(0, ceil(durationMs / ACCESSIBILITY_STEP_MS).toInt() - 1)

    /** The finger reached the first or the last moment of the song (it was not there a moment ago): the haptic tick. */
    fun reachedEdge(previous: Float, next: Float): Boolean = (next <= 0f && previous > 0f) || (next >= 1f && previous < 1f)
}

/** The transport a scrub holds. The studio's player and the song screen's both implement it. */
interface ScrubTransport {
    /**
     * The song is being heard, or was and only the scrub holds it quiet. It turns false when something else stops it
     * (a pause, a call, a lost audio focus, the app left), which is what cancels the scrub's resume.
     */
    val isPlaying: Boolean
    val durationMs: Double
    val positionMs: Double

    /** Quiet the sound for the length of the drag. Not a pause the person asked for: nothing else changes. */
    fun holdForScrub()

    fun seekTo(ms: Double)

    /** Go on playing from where the finger let go. */
    fun resume()

    /** The finger let go on the very end of a song that was playing: it stays there, like a song that finished. */
    fun stopAtEnd()
}

/**
 * One drag or tap on the lanes or the bar. A song that is playing goes quiet while the finger moves (restarting the
 * engine thirty times a second is a stutter, not a scrub, and the playhead then follows the finger instead of racing
 * ahead of it) and goes on from where the finger lets go. A song that was not playing is only moved.
 *
 * IT NEVER UNDOES A STOP. If a call, a lost audio focus or the person's own pause stops the song while the finger is
 * down, letting go does not start it again (the transport's [ScrubTransport.isPlaying] is asked again at the end).
 *
 * AT THE END IT STAYS THERE. A drag let go on the last millisecond is the song finished, not a request to hear it
 * again: a player asked to play from the very end finishes at once and starts over from zero, so a release at or past
 * the end does not play. Letting go twice is harmless.
 */
class JamScrubSession(private val transport: ScrubTransport) {
    private var wasPlaying = false
    var active: Boolean = false
        private set

    fun begin() {
        if (active) return
        active = true
        wasPlaying = transport.isPlaying
        if (wasPlaying) transport.holdForScrub()
    }

    fun moveTo(ms: Double) {
        if (!active) return
        transport.seekTo(JamScrub.clamp(ms, transport.durationMs))
    }

    fun end() {
        if (!active) return
        active = false
        // Whatever stopped the song during the drag (a call, focus lost, a pause) is not undone by letting go.
        val resume = wasPlaying && transport.isPlaying
        wasPlaying = false
        if (!resume) return
        if (transport.positionMs < transport.durationMs - 1) transport.resume() else transport.stopAtEnd()
    }
}
