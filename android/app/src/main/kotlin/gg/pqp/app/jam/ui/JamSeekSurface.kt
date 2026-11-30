package gg.pqp.app.jam.ui

import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import gg.pqp.app.R
import gg.pqp.app.jam.JamScrub

/*
 * ONE SEEK COMPONENT FOR THE STUDIO: a box a finger taps or drags (every lane, the band's lanes before a take and in
 * the review) and the slim bar beside the clock, the one that is a slider for TalkBack. The web's `JamSeekSurface` and
 * `JamSeekBar`, iOS's `JamStudioLanes.Scrub` and `JamScrubBar`.
 *
 * The component only reports: a finger came down ([JamSeekHandler.begin]), where it is as a fraction of the box
 * ([JamSeekHandler.moveTo]) and that it let go ([JamSeekHandler.end]). What that does to the sound (the song goes quiet
 * under the finger and goes on where it lets go, a release on the last millisecond stays there) is `JamScrubSession`,
 * so this file has no engine in it.
 */
internal class JamSeekHandler(
    /** A finger is down: a playing song goes quiet for the length of the drag. */
    val begin: () -> Unit,
    /** Move to this fraction of the song, 0..1. */
    val moveTo: (Float) -> Unit,
    /** The finger let go. */
    val end: () -> Unit,
    /** Where the playhead is now, 0..1: the haptic tick fires when the finger reaches an end it was not at. */
    val fraction: () -> Float,
)

private const val SEEK_MIN_INTERVAL_NANOS = 50_000_000L

/**
 * Tap or drag sideways to seek. A tap seeks where it lands; a drag follows the finger and ticks (haptics) on reaching
 * either end. A drag that starts up or down is not ours (the setup screen scrolls from the lanes). The handler is read
 * fresh, so a recomposition during a drag does not cancel it.
 */
@Composable
internal fun Modifier.jamSeekGestures(handler: JamSeekHandler?): Modifier {
    if (handler == null) return this
    val current by rememberUpdatedState(handler)
    val haptics = LocalHapticFeedback.current
    return this
        .pointerInput(Unit) {
            detectTapGestures { offset ->
                val h = current
                val at = (offset.x / size.width.coerceAtLeast(1)).coerceIn(0f, 1f)
                val before = h.fraction()
                h.begin()
                h.moveTo(at)
                h.end()
                if (JamScrub.reachedEdge(before, at)) haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
            }
        }
        .pointerInput(Unit) {
            var last = 0f
            var sentAt = 0L
            var unsent: Float? = null
            fun move(x: Float) {
                val h = current
                val at = (x / size.width.coerceAtLeast(1)).coerceIn(0f, 1f)
                // A display reports 60 to 120 touches a second; the engine is moved at most every 50 ms, and the last
                // place is always sent when the finger lets go.
                val now = System.nanoTime()
                if (now - sentAt >= SEEK_MIN_INTERVAL_NANOS) {
                    sentAt = now
                    unsent = null
                    h.moveTo(at)
                } else {
                    unsent = at
                }
                if (JamScrub.reachedEdge(last, at)) haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                last = at
            }
            fun finish() {
                unsent?.let { current.moveTo(it) }
                unsent = null
                current.end()
            }
            detectHorizontalDragGestures(
                onDragStart = { offset ->
                    last = current.fraction()
                    sentAt = 0L
                    unsent = null
                    current.begin()
                    // The drag starts a slop's width from where the finger came down: that is where it is now.
                    move(offset.x)
                },
                onDragEnd = { finish() },
                onDragCancel = { finish() },
            ) { change, _ ->
                change.consume()
                move(change.position.x)
            }
        }
}

/**
 * The slim bar beside the clock: a 4 dp track the heard position fills, in a box 48 dp tall so a thumb can find it.
 * [fraction] is read in the draw phase, so a clock running at the display's rate repaints the bar and recomposes
 * nothing. TalkBack gets a slider (`progressBarRangeInfo` and `setProgress`) that moves five seconds a step and says
 * "0:04 de 0:28".
 */
@Composable
internal fun JamSeekBar(
    durationMs: Double,
    fraction: () -> Float,
    positionSeconds: Int,
    handler: JamSeekHandler?,
    modifier: Modifier = Modifier,
    testTag: String = "jam.studio.seekbar",
) {
    val colors = MaterialTheme.colorScheme
    val enabled = handler != null && durationMs > 0
    val label = stringResource(R.string.jam_seek_label)
    val spoken = stringResource(R.string.jam_position, JamTime.clock(positionSeconds * 1000.0), JamTime.clock(durationMs))
    val seconds = (durationMs / 1000.0).toFloat().coerceAtLeast(1f)
    val current by rememberUpdatedState(handler)
    Box(
        modifier
            .heightIn(min = 48.dp)
            .fillMaxWidth()
            .jamSeekGestures(handler.takeIf { enabled })
            .semantics {
                contentDescription = label
                stateDescription = spoken
                if (!enabled) disabled()
                progressBarRangeInfo = ProgressBarRangeInfo(positionSeconds.toFloat().coerceIn(0f, seconds), 0f..seconds, JamScrub.steps(durationMs))
                setProgress { target ->
                    val h = current
                    if (!enabled || h == null) {
                        false
                    } else {
                        h.begin()
                        h.moveTo(JamScrub.fraction(JamScrub.snapped(target, durationMs), durationMs))
                        h.end()
                        true
                    }
                }
            }
            .drawWithContent {
                val trackH = 4.dp.toPx()
                val top = (size.height - trackH) / 2f
                drawRoundRect(colors.surfaceContainerHigh, Offset(0f, top), Size(size.width, trackH), CornerRadius(trackH / 2))
                val f = fraction().coerceIn(0f, 1f)
                drawRoundRect(colors.primary, Offset(0f, top), Size(size.width * f, trackH), CornerRadius(trackH / 2))
                // The thumb, so the place a thumb takes hold of is visible.
                val r = 6.dp.toPx()
                drawCircle(colors.primary, r, Offset((size.width * f).coerceIn(r, size.width - r), size.height / 2f))
            }
            .testTag(testTag),
        contentAlignment = Alignment.Center,
    ) {}
}
