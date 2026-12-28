package gg.pqp.app.look

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.unit.dp
import gg.pqp.app.core.Message
import gg.pqp.app.ui.chat.MentionsYou
import gg.pqp.app.ui.theme.AppLook
import gg.pqp.app.ui.theme.LookGround
import gg.pqp.app.ui.theme.Palette
import gg.pqp.app.ui.theme.PqpTypography
import gg.pqp.app.ui.theme.lookPaint
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class LookTokensTest {

    /** What each screen spelled out before there were tokens. */
    @Test
    fun `today's look is today's values`() {
        listOf(true, false).forEach { dark ->
            val paint = lookPaint(AppLook.Classic, dark)
            assertSame("the frame is the page", paint.page, paint.frame)
            assertSame(PqpTypography, paint.typography)
            val s = paint.page.scheme
            val t = paint.page.tokens
            assertEquals(s.primary, t.accentFill)
            assertEquals(s.onPrimary, t.onAccentFill)
            assertEquals(s.error, t.dangerFill)
            assertEquals(s.onError, t.onDangerFill)
            assertEquals(s.primary, t.loudBadge)
            assertEquals(Palette.Danger, t.waitingBadge)
            assertEquals(Color.White, t.onWaitingBadge)
            assertEquals(s.primary, t.news)
            assertEquals(s.primary.copy(alpha = 0.14f), t.currentRow)
            assertEquals(s.primary.copy(alpha = 0.18f), t.chipSelected)
            assertEquals(s.primary.copy(alpha = 0.18f), t.navIndicator)
            assertEquals(s.primary, t.navSelectedText)
            assertEquals(Color.Transparent, t.callControl)
            assertEquals(s.surfaceContainerHigh, t.callControlOn)
            assertEquals(s.onSurfaceVariant, t.noSound)
            assertEquals(s.surfaceContainer, t.reaction)
            assertEquals(s.outline, t.reactionEdge)
            assertEquals(s.primaryContainer, t.reactionMine)
            assertEquals(s.onPrimaryContainer, t.onReactionMine)
            assertEquals(s.primary, t.mention)
            assertEquals(s.primary.copy(alpha = 0.12f), t.mentionChip)
            assertEquals(s.primary.copy(alpha = 0.26f), t.mentionChipSelf)
            assertNull("no row is marked", t.mentionRow)
            assertEquals(s.surfaceContainer, t.composerBar)
            assertTrue(t.composerRule)
            assertEquals(Color.Transparent, t.composerEdge)
            assertEquals(s.primary, t.app)
            assertEquals(s.primary.copy(alpha = 0.16f), t.appSoft)
            assertEquals(Palette.Success, t.online)
            assertEquals(Palette.Warning, t.idle)
            assertEquals(Palette.Danger, t.dnd)
            assertEquals(Palette.PaperMuted, t.offline)
            assertEquals(Palette.Signal, t.speaking)
            assertNull("a monogram takes its owner's colour", t.monogram)
            assertEquals(Palette.InkDeep, t.onMonogram)
            assertEquals(Palette.InkDeep, t.onPerson)
            assertTrue(t.sectionCaps)
            assertEquals(PqpTypography.labelSmall, t.sectionStyle)
            assertEquals(RoundedCornerShape(10.dp), t.rowShape)
            assertEquals(RoundedCornerShape(10.dp), t.reactionShape)
            assertEquals(RoundedCornerShape(6.dp), t.badgeShape)
            assertEquals(RoundedCornerShape(20.dp), t.fabShape)
        }
    }

    private fun ratio(ink: Color, ground: Color): Double {
        val a = ink.compositeOver(ground).luminance() + 0.05
        val b = ground.luminance() + 0.05
        return (maxOf(a, b) / minOf(a, b)).toDouble()
    }

    /** Every text pair the restyled screens draw, on the ground it sits on. */
    private fun pairs(ground: LookGround): List<Triple<String, Color, Color>> {
        val s = ground.scheme
        val t = ground.tokens
        val row = t.mentionRow!!
        return listOf(
            Triple("text on ground", s.onSurface, s.surface),
            Triple("text on container", s.onSurface, s.surfaceContainer),
            Triple("text on high", s.onSurface, s.surfaceContainerHigh),
            Triple("text on highest", s.onSurface, s.surfaceContainerHighest),
            Triple("quiet on ground", s.onSurfaceVariant, s.surface),
            Triple("quiet on container", s.onSurfaceVariant, s.surfaceContainer),
            Triple("quiet on high", s.onSurfaceVariant, s.surfaceContainerHigh),
            Triple("quiet on current row", s.onSurfaceVariant, t.currentRow),
            Triple("accent on ground", s.primary, s.surface),
            Triple("accent on container", s.primary, s.surfaceContainer),
            Triple("on accent", s.onPrimary, s.primary),
            Triple("filled button", t.onAccentFill, t.accentFill),
            Triple("filled danger", t.onDangerFill, t.dangerFill),
            Triple("danger on ground", s.error, s.surface),
            Triple("danger on container", s.error, s.surfaceContainer),
            Triple("badge", t.onLoudBadge, t.loudBadge),
            Triple("section on ground", s.onSurfaceVariant, s.surface),
            Triple("tab label", t.navSelectedText, s.surface),
            Triple("chip", s.onSurface, t.chipSelected),
            Triple("no sound", t.noSound, s.surface),
            Triple("reaction", s.onSurfaceVariant, t.reaction),
            Triple("my reaction", t.onReactionMine, t.reactionMine),
            Triple("mention chip", t.mention, t.mentionChip.compositeOver(s.surface)),
            Triple("my mention chip", t.mention, t.mentionChipSelf.compositeOver(row)),
            Triple("running app", t.app, s.surface),
            Triple("running app chip", t.app, t.appSoft),
            Triple("monogram", t.onMonogram, t.monogram!!),
        )
    }

    @Test
    fun `every text pair of the new look reads at 4_5 to 1`() {
        val low = mutableListOf<String>()
        listOf(true, false).forEach { dark ->
            val paint = lookPaint(AppLook.Pqp, dark)
            listOf("page" to paint.page, "frame" to paint.frame).forEach { (where, ground) ->
                // Messages are only ever on the page, and so is danger text on a
                // raised surface (sheets and dialogs): on the frame it is on the ground.
                val pageOnly = listOf("mention", "reaction", "danger on container")
                val drawn = pairs(ground).filter { (name) -> where == "page" || pageOnly.none { it in name } }
                drawn.forEach { (name, ink, on) ->
                    val r = ratio(ink, on)
                    println("%-5s %-5s %-22s %.2f".format(if (dark) "dark" else "light", where, name, r))
                    if (r < 4.5) low += "$dark $where $name %.2f".format(r)
                }
                if (where == "page") {
                    val row = ground.tokens.mentionRow!!
                    listOf("text" to ground.scheme.onSurface, "quiet" to ground.scheme.onSurfaceVariant, "link" to ground.scheme.primary)
                        .forEach { (name, ink) ->
                            val r = ratio(ink, row)
                            println("%-5s %-5s %-22s %.2f".format(if (dark) "dark" else "light", where, "$name on mention row", r))
                            if (r < 4.5) low += "$dark $name on mention row %.2f".format(r)
                        }
                }
            }
        }
        assertEquals(emptyList<String>(), low)
    }

    /** The speaking ring, and what a switch is told apart by (`PqpSwitch`). */
    @Test
    fun `every edge of the new look reads at 3 to 1`() {
        val low = mutableListOf<String>()
        listOf(true, false).forEach { dark ->
            val paint = lookPaint(AppLook.Pqp, dark)
            listOf("page" to paint.page, "frame" to paint.frame).forEach { (where, ground) ->
                val s = ground.scheme
                val t = ground.tokens
                listOf(
                    Triple("speaking on ground", t.speaking, s.surface),
                    Triple("speaking on container", t.speaking, s.surfaceContainer),
                    Triple("switch on, edge", s.primary, s.surface),
                    Triple("switch on, knob", t.onAccentFill, t.accentFill),
                    Triple("switch off, edge", s.onSurfaceVariant, s.surface),
                    Triple("switch off, knob", s.onSurfaceVariant, s.surfaceContainerHigh),
                ).forEach { (name, ink, on) ->
                    val r = ratio(ink, on)
                    if (r < 3.0) low += "$dark $where $name %.2f".format(r)
                }
            }
        }
        assertEquals(emptyList<String>(), low)
    }

    private fun message(body: String, author: String = "them", everyone: Boolean = false) = Message(
        id = "m", channelId = "c", authorId = author, authorName = "Gabi", body = body,
        createdAt = "2026-12-23T10:00:00.000Z", mentionEveryone = everyone,
    )

    @Test
    fun `a message names me by the web's rule`() {
        assertTrue(MentionsYou.check(message("oi @Rafa, vem"), "rafa", "me"))
        assertFalse(MentionsYou.check(message("oi @bia"), "rafa", "me"))
        assertFalse("my own", MentionsYou.check(message("sou @rafa", author = "me"), "rafa", "me"))
        assertFalse("code is not a mention", MentionsYou.check(message("```\n@rafa\n```"), "rafa", "me"))
        assertTrue(MentionsYou.check(message("@everyone hoje", everyone = true), "rafa", "me"))
        assertFalse("typed, not allowed", MentionsYou.check(message("@everyone hoje"), "rafa", "me"))
        assertFalse(MentionsYou.check(message("oi"), null, "me"))
    }
}
