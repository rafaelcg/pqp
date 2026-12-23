package gg.pqp.app.jam.ui

import androidx.compose.animation.AnimatedVisibilityScope
import androidx.compose.animation.ExperimentalSharedTransitionApi
import androidx.compose.animation.SharedTransitionScope
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import gg.pqp.app.R
import gg.pqp.app.jam.JamBidi
import gg.pqp.app.jam.JamInstrument
import gg.pqp.app.jam.JamNaming
import gg.pqp.app.jam.JamNeed
import gg.pqp.app.jam.JamPreview
import gg.pqp.app.jam.JamSongSummary
import gg.pqp.app.jam.JamTileInfo
import gg.pqp.app.jam.JamTileSize
import gg.pqp.app.jam.JamWho
import gg.pqp.app.onboarding.ui.rememberReduceMotion
import gg.pqp.app.ui.theme.PqpIcons
import gg.pqp.app.ui.theme.Spacing
import gg.pqp.app.ui.theme.lookTokens
import kotlinx.coroutines.launch

/** What a tile needs to take part in the tile-to-song shared element transition; null where there is none. */
@OptIn(ExperimentalSharedTransitionApi::class)
class JamSharedScope(val transition: SharedTransitionScope, val visibility: AnimatedVisibilityScope)

/** The shared bounds of a song's card: the same key on the wall's tile and on the song's header. */
@OptIn(ExperimentalSharedTransitionApi::class)
@Composable
fun Modifier.jamSongBounds(scope: JamSharedScope?, songId: String): Modifier {
    if (scope == null) return this
    return with(scope.transition) {
        this@jamSongBounds.sharedBounds(
            sharedContentState = rememberSharedContentState(key = "jam-song-$songId"),
            animatedVisibilityScope = scope.visibility,
            boundsTransform = { _, _ -> spring(dampingRatio = 0.86f, stiffness = 380f) },
            resizeMode = SharedTransitionScope.ResizeMode.scaleToBounds(ContentScale.Crop),
        )
    }
}

/** The colour a song's tile is drawn in: the dominant (first) instrument's. */
fun jamGround(song: JamSongSummary): Color =
    JamWho.instruments(song).firstOrNull()?.color() ?: JamInstrument.Guitar.color()

/**
 * One song as a tile on the wall.
 *
 *  - A song with video shows a poster frame under a scrim, with light text.
 *  - An audio-only song is a block of its instrument's colour drawing the mix's
 *    waveform from `peaks` in ink. A song with no track yet is an outlined
 *    empty tile.
 *  - Title, who is on it (names once the detail has been read), what it needs.
 *
 * It settles in on a spring (once, staggered by [enterDelayMs]), a live arrival
 * pops in with a lime ring and a "nova" mark, a press leans into the tile, and
 * under "remove animations" it simply appears.
 */
@Composable
fun JamTile(
    song: JamSongSummary,
    size: JamTileSize,
    preview: JamPreview?,
    fresh: Boolean,
    enterDelayMs: Long,
    animateEnter: Boolean,
    shared: JamSharedScope?,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    /** Parts from outside waiting for THIS account's answer on this song (the starter's inbox); 0 draws nothing. */
    waiting: Int = 0,
) {
    val reduce = rememberReduceMotion()
    val colors = MaterialTheme.colorScheme
    val need = remember(song) { JamNeed.of(song) }
    val empty = song.trackCount == 0
    // A cover the author chose beats the poster frame the app would pick out of a video, so a song with one never
    // reads a video just to draw a tile. The cover's own art (the colour and the waveform) is under it until it
    // arrives and stays if it cannot be had.
    var coverStatus by remember(song.coverKey) { mutableStateOf(if (song.coverKey == null) JamCoverStatus.None else JamCoverStatus.Loading) }
    val hasCover = coverStatus == JamCoverStatus.Ready
    val poster = if (song.coverKey == null && preview?.hasVideo == true) rememberJamPoster(preview.posterUrl) else null
    val hasPoster = poster != null
    val picture = hasCover || hasPoster
    val ground = if (empty) colors.surfaceContainer else jamGround(song)
    val onGroundTarget = when {
        empty -> colors.onSurface
        picture -> Color.White
        else -> JamInk
    }
    // The text changes colour as the picture arrives, not with a jump.
    val onGround by animateColorAsState(onGroundTarget, tween(if (reduce) 0 else 250), label = "tile-ink")
    val shape = RoundedCornerShape(if (size == JamTileSize.Small) 18.dp else 22.dp)

    // Entrance: alpha and scale on one spring. Skipped under reduced motion and for tiles that were already settled.
    val enter = remember { Animatable(if (reduce || !animateEnter && !fresh) 1f else 0f) }
    LaunchedEffect(Unit) {
        if (enter.value < 1f) {
            if (enterDelayMs > 0) kotlinx.coroutines.delay(enterDelayMs)
            enter.animateTo(1f, spring(dampingRatio = if (fresh) 0.55f else 0.8f, stiffness = 320f))
        }
    }

    // The waveform draws in once its numbers arrive.
    val draw = remember { Animatable(if (reduce) 1f else 0f) }
    val envelopeReady = JamTileInfo.hasEnvelope(song, preview)
    LaunchedEffect(envelopeReady) {
        if (envelopeReady && draw.value < 1f) draw.animateTo(1f, tween(650, easing = FastOutSlowInEasing))
    }

    val interactions = remember { MutableInteractionSource() }
    val pressed by interactions.collectIsPressedAsState()
    val lean = remember { Animatable(1f) }
    LaunchedEffect(pressed) { lean.animateTo(if (pressed && !reduce) 0.965f else 1f, spring(dampingRatio = 0.7f, stiffness = 1400f)) }

    val who = JamWho.line(song, JamTileInfo.contributorNames(song, preview))
    val subtitle = listOfNotNull(
        // the artist and the people share a line with the app's own dot: each is an isolate (JamBidi)
        JamNaming.drawn(song.artist, stringResource(R.string.jam_original).takeIf { !empty }),
        who.takeIf { it.isNotEmpty() },
    ).joinToString(" · ")
    val needText = need.text()
    // TalkBack reads in logical order: only the explicit bidi controls dropped, no isolate characters
    val baseDescription = stringResource(R.string.jam_tile_description, JamBidi.clean(song.title), JamBidi.clean(subtitle.ifEmpty { who }), needText)
    val waitingBanner = if (waiting > 0) pluralStringResource(R.plurals.jam_requests_banner, waiting, waiting) else null
    val description = if (waitingBanner != null) "$baseDescription, $waitingBanner" else baseDescription

    Box(
        modifier = modifier
            .jamSongBounds(shared, song.id)
            .graphicsLayer {
                alpha = enter.value.coerceIn(0f, 1f)
                val s = (0.86f + 0.14f * enter.value) * lean.value
                scaleX = s
                scaleY = s
            }
            .clip(shape)
            .background(ground)
            .then(
                if (empty) {
                    Modifier.drawBehind {
                        drawRoundRect(
                            color = colors.outline,
                            cornerRadius = androidx.compose.ui.geometry.CornerRadius(22.dp.toPx()),
                            style = Stroke(width = 1.5.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(14f, 10f))),
                        )
                    }
                } else {
                    Modifier
                },
            )
            .then(if (fresh) Modifier.border(BorderStroke(2.dp, colors.primary), shape) else Modifier)
            .clickable(interactionSource = interactions, indication = null, onClick = onClick)
            .clearAndSetSemantics {
                contentDescription = description
                role = Role.Button
            }
            .testTag("jam.tile.${song.id}"),
    ) {
        if (song.coverKey != null && !empty) {
            JamCoverImage(song, onStatus = { coverStatus = it })
            if (hasCover) JamCoverScrim()
        }
        if (poster != null) {
            Image(
                bitmap = poster,
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize(),
            )
            Box(
                Modifier
                    .fillMaxSize()
                    .background(
                        Brush.verticalGradient(
                            0f to Color.Transparent,
                            0.45f to Color(0x33000000),
                            1f to Color(0xCC05080C),
                        ),
                    ),
            )
        } else if (!empty && !hasCover) {
            // The mix's waveform in ink across the upper part of the tile.
            JamWaveform(
                values = JamTileInfo.envelope(song, preview),
                color = JamInk.copy(alpha = 0.78f),
                draw = { draw.value },
                barWidthPx = if (size == JamTileSize.Small) 5f else 7f,
                gapPx = if (size == JamTileSize.Small) 4f else 5f,
                minHeightPx = 4f,
                modifier = Modifier
                    .fillMaxWidth()
                    .fillMaxHeight(if (size == JamTileSize.Hero) 0.5f else 0.42f)
                    .padding(top = 28.dp, start = 14.dp, end = 14.dp),
            )
        }

        // Instruments, top left: one glyph each, so "who plays what" reads before a word does.
        if (!empty) {
            Row(
                Modifier.align(Alignment.TopStart).padding(12.dp),
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                JamWho.instruments(song).take(5).forEach { instrument ->
                    Icon(instrument.icon(), contentDescription = null, tint = onGround, modifier = Modifier.size(16.dp))
                }
                // A camera mark while the poster has not arrived (or cannot be drawn): the song has a video.
                if (poster == null && JamTileInfo.hasVideo(song, preview)) {
                    Icon(PqpIcons.Video, contentDescription = null, tint = onGround, modifier = Modifier.size(16.dp))
                }
            }
        }

        if (fresh || waiting > 0) {
            // Top right: what is waiting on THIS person comes first, a new arrival's mark under it. Opaque palette
            // shapes (the accent), never a translucent wash over the picture.
            Column(
                Modifier.align(Alignment.TopEnd).padding(10.dp),
                horizontalAlignment = Alignment.End,
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                if (waiting > 0) {
                    Text(
                        text = pluralStringResource(R.plurals.jam_requests_count, waiting, waiting),
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.ExtraBold,
                        color = lookTokens.onAccentFill,
                        maxLines = 1,
                        modifier = Modifier
                            .clip(RoundedCornerShape(50))
                            .background(lookTokens.accentFill)
                            .padding(horizontal = 8.dp, vertical = 2.dp)
                            .testTag("jam.tile.waiting.${song.id}"),
                    )
                }
                if (fresh) {
                    Text(
                        text = stringResource(R.string.jam_tile_new),
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.Bold,
                        color = lookTokens.onAccentFill,
                        modifier = Modifier
                            .clip(RoundedCornerShape(50))
                            .background(lookTokens.accentFill)
                            .padding(horizontal = 8.dp, vertical = 2.dp),
                    )
                }
            }
        }

        Column(
            Modifier.align(Alignment.BottomStart).padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                text = JamBidi.clean(song.title),
                style = if (size == JamTileSize.Hero) MaterialTheme.typography.headlineSmall else MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.ExtraBold,
                color = onGround,
                maxLines = if (size == JamTileSize.Hero) 3 else 2,
                overflow = TextOverflow.Ellipsis,
            )
            if (subtitle.isNotEmpty()) {
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.labelMedium,
                    color = onGround.copy(alpha = 0.82f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Spacer6()
            NeedChip(need, text = needText, onGround = onGround, empty = empty, poster = picture)
        }
    }
}

@Composable
private fun Spacer6() = androidx.compose.foundation.layout.Spacer(Modifier.size(width = 1.dp, height = 6.dp))

/** The "falta voz" pill: ink on a lime tile reads as a stamp; on a poster it is a lime pill. */
@Composable
private fun NeedChip(need: JamNeed, text: String, onGround: Color, empty: Boolean, poster: Boolean) {
    val colors = MaterialTheme.colorScheme
    val callout = need.isCallout
    val (background, content) = when {
        callout && poster -> colors.primary to colors.onPrimary
        callout || (!empty && !poster) -> JamInk to Color(0xFFF0EEE8)
        poster -> Color(0x66000000) to Color.White
        else -> colors.surfaceContainerHigh to colors.onSurfaceVariant
    }
    Text(
        text = text,
        style = MaterialTheme.typography.labelMedium,
        fontWeight = FontWeight.SemiBold,
        color = content,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier
            .clip(RoundedCornerShape(50))
            .background(background)
            .padding(horizontal = Spacing.sm + 2.dp, vertical = 3.dp),
    )
}
