package gg.pqp.app.ui.components

import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.material3.Text
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import gg.pqp.app.core.Backend
import gg.pqp.app.ui.theme.AppLook
import gg.pqp.app.ui.theme.lookTokens

/**
 * A picture when there is one, initials when there is not.
 *
 * ## The colour, which is the part that changed
 *
 * The monogram used to pick from six hand-written literals: a teal, a maroon, a
 * brown, an olive. Six colours chosen one at a time never agree with each other,
 * and a list of them looked like a list of unrelated apps' icons. They also had
 * nothing to do with pqp, and white-on-dark initials at 40dp are hard to read
 * besides.
 *
 * The rule now is the one the iOS client already uses: **hue is derived from a
 * stable hash of the seed, and saturation and lightness are fixed.** Every
 * monogram in the app is therefore a bright colour of the same weight, with the
 * ink colour on top, so a column of them reads as one designed set rather than
 * as six accidents. The same person is the same colour on every screen and
 * between launches, and the same colour as on iOS when the seed is the same id.
 *
 * `seed` defaults to the name so no call site has to change, but anything that
 * has an id should pass it: two people called "Ana" should not be the same
 * colour, and one person who renames themselves should not change colour.
 *
 * In the new look only a person has a colour ([personColor]); a [place] stands
 * on the look's own plate.
 */
@Composable
fun Avatar(
    name: String,
    url: String?,
    modifier: Modifier = Modifier,
    size: Dp = 40.dp,
    cornerRadius: Dp = size / 2,
    seed: String = name,
    /**
     * A lime ring, animated in and out. The one place a person's picture is
     * allowed to carry the signal colour, and it means exactly one thing:
     * this person is talking right now.
     */
    speaking: Boolean = false,
    /** A server's mark rather than somebody's face. */
    place: Boolean = false,
    /** How many initials: one where another face covers part of this one. */
    letters: Int = 2,
) {
    val shape = RoundedCornerShape(cornerRadius)
    val resolved = Backend.absolute(url)
    val tokens = lookTokens
    val ownColor = tokens.look == AppLook.Pqp && !place

    // The ring is drawn INSIDE the avatar's own bounds, with the picture inset
    // to match. Drawing it outside would mean every avatar in a list reserving
    // 6dp it almost never uses, and a row that changes height the moment
    // somebody starts talking.
    val ring by animateDpAsState(
        targetValue = when {
            !speaking -> 0.dp
            tokens.look == AppLook.Pqp -> 2.dp
            else -> 2.5.dp
        },
        animationSpec = spring(dampingRatio = 0.7f, stiffness = 1400f),
        label = "speaking-ring",
    )

    Box(
        modifier = modifier
            .size(size)
            .then(if (ring > 0.dp) Modifier.border(ring, tokens.speaking, shape) else Modifier)
            .padding(speakingRingInset(ring))
            .clip(shape)
            .background(if (ownColor) personColor(seed) else tokens.monogram ?: monogramColor(seed)),
        contentAlignment = Alignment.Center,
    ) {
        // A picture that fails to load (a feed's avatar on a host that is
        // gone, an expired link) falls back to the initials, for that URL.
        // Before, the failed image left an empty coloured disc, which read as
        // a missing person rather than a missing picture (forum QA P20).
        var failedUrl by remember { mutableStateOf<String?>(null) }
        if (resolved != null && resolved != failedUrl) {
            // The small copy first; if that address fails, the original gets
            // its turn before the initials do.
            val sized = avatarAtDrawnSize(resolved, size)
            val shown = if (sized == failedUrl) resolved else sized
            AsyncImage(
                model = shown,
                contentDescription = null,
                contentScale = ContentScale.Crop,
                onError = { failedUrl = shown },
                modifier = Modifier.fillMaxSize(),
            )
        } else {
            // The disc does not grow with the font scale, so at 200% two letters
            // wrapped out of a small one. The new look sizes them to the disc.
            val scale = if (tokens.look == AppLook.Pqp) LocalDensity.current.fontScale else 1f
            val letterSize = (size.value * (if (letters == 1) 0.46f else 0.38f) / scale).sp
            Text(
                text = initials(name).take(letters),
                // Ink, not white. The derived colours below are bright by
                // construction, and white on a bright ground is the one
                // pairing that fails a contrast check at every hue.
                color = if (ownColor) tokens.onPerson else tokens.onMonogram,
                fontFamily = tokens.monogramFont,
                fontWeight = FontWeight.ExtraBold,
                fontSize = letterSize,
                // The face is set solid; a line height taken from the theme
                // would push two capitals off centre in a circle.
                lineHeight = letterSize,
            )
        }
    }
}

/**
 * How far the picture sits inside the speaking ring: the ring plus a 1.5dp gap
 * while it shows, nothing once it is gone.
 *
 * Never negative, and that is the whole reason this is a function. The ring is
 * animated by a spring with `dampingRatio = 0.7f`, which is underdamped: on its
 * way from 2.5dp back to 0dp, when somebody stops talking, it overshoots to
 * about -0.1dp before settling. `Modifier.padding` throws
 * `IllegalArgumentException: Padding must be non-negative` for any value below
 * zero, so the old `padding(ring + ...)` crashed the app for whoever was looking
 * at that avatar. It was the top crash in Play's Android vitals in October 2026
 * (22 people, 44% of everyone who crashed), and the reason the crash rate read
 * 9% on the weekend of 24 and 25 October, when a lot of people were in calls.
 */
internal fun speakingRingInset(ring: Dp): Dp =
    if (ring > 0.dp) ring + 1.5.dp else 0.dp

/**
 * The picture to ask for, given how big it will be drawn.
 *
 * A picture that came with the sign-in (Google, Discord, X) lives on Clerk's
 * image host, which sends the original, often 1000 pixels wide, unless the
 * address says a size. Two sizes and no more, so every list shares one
 * download, each at least three times the drawn size. Any other host is left
 * alone. The web client's rule (`avatarAtDrawnSize` in client/src/lib/avatar.ts).
 */
internal fun avatarAtDrawnSize(url: String, drawn: Dp): String {
    if (!url.startsWith("https://img.clerk.com/") || '?' in url) return url
    val pixels = when {
        drawn <= 40.dp -> 128
        drawn <= 80.dp -> 256
        else -> return url
    }
    return "$url?width=$pixels&height=$pixels&fit=crop"
}

/**
 * The seed's colour.
 *
 * djb2 rather than `String.hashCode`, and that is not superstition:
 * `hashCode` on short similar strings (`general`, `geral`) clusters, so a
 * server list of near-identical names came out three shades of the same teal.
 * The multiply-and-add spreads them.
 *
 * Kept as a plain function so anything that wants to be "this person's colour"
 * (a banner, a chart, a speaking ring on a tile) derives the same one rather
 * than picking its own and drifting.
 */
fun monogramColor(seed: String): Color {
    var hash = 5381L
    for (byte in seed.toByteArray()) {
        hash = (hash * 33 + byte) and 0xFFFFFFFFL
    }
    val hue = (hash % 360L).toFloat()
    return Color.hsv(hue, SATURATION, VALUE)
}

/**
 * A person's colour in the new look: the one iOS gives them (`Avatar.hue` in
 * `ios/pqp/Sources/Design/Components.swift`), so somebody is the same colour on
 * both phones. The seed is their user id.
 *
 * Not [monogramColor]: that one keeps 32 bits of the hash where iOS keeps 64,
 * and past a few characters the two land on different hues. It stays as it is
 * because today's look is painted with it.
 */
fun personColor(seed: String): Color = Color.hsv(personHue(seed).toFloat(), SATURATION, VALUE)

/** 0 to 359. Unsigned 64-bit djb2 over the UTF-8 bytes, wrapping, as Swift's `&*` and `&+` do. */
internal fun personHue(seed: String): Int {
    var hash = 5381uL
    for (byte in seed.toByteArray()) {
        hash = hash * 33uL + byte.toUByte()
    }
    return (hash % 360uL).toInt()
}

// Fixed, so every monogram in the app is the same brightness and the same
// intensity of colour. Matched to the iOS client's 0.55 / 0.82.
private const val SATURATION = 0.55f
private const val VALUE = 0.82f

private fun initials(name: String): String {
    val words = name.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
    return when {
        words.isEmpty() -> "?"
        words.size == 1 -> words[0].take(2).uppercase()
        else -> (words[0].take(1) + words[1].take(1)).uppercase()
    }
}
