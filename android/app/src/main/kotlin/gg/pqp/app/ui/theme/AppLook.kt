package gg.pqp.app.ui.theme

import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp

/**
 * Which visual identity the app is painted in. It is on the ACCOUNT
 * (`preferences.appearance`, docs/THEMING.md stage 5.6), not on the phone.
 *
 * This client paints two: [Pqp] for `"pqp"`, and [Classic], today's app, for
 * everything else: no value, one of the web's other looks, or a look invented
 * after this build.
 */
enum class AppLook {
    Classic,
    Pqp,
    ;

    companion object {
        /** The one stored value that means the new look. */
        const val PQP_VALUE = "pqp"

        fun of(appearance: String?): AppLook = if (appearance == PQP_VALUE) Pqp else Classic
    }
}

/**
 * The decisions a Material colour role cannot carry, one name per job.
 *
 * [classicTokens] derives every one from the colour scheme with the expression
 * the screens used to spell out, so a screen that reads a token draws today's
 * look exactly. Everything else about a look is the scheme itself.
 */
@Immutable
data class LookTokens(
    val look: AppLook,

    // Fills that say what sits on them. In light, the accent and danger ROLES
    // are dark because they are mostly text; a filled button is still bright.
    val accentFill: Color,
    val onAccentFill: Color,
    val dangerFill: Color,
    val onDangerFill: Color,

    /** A count that names you or asks for an answer (`CountBadge(loud = true)`). */
    val loudBadge: Color,
    val onLoudBadge: Color,
    /** A conversation waiting on a reply (`CountBadge(danger = true)`). */
    val waitingBadge: Color,
    val onWaitingBadge: Color,
    val badgeShape: Shape,
    /** The unread pip, and the time of a conversation with something new. */
    val news: Color,

    // Lists.
    /** The channel whose call this phone is in. */
    val currentRow: Color,
    val rowShape: Shape,
    /** Section names in capitals; otherwise set as words. */
    val sectionCaps: Boolean,
    val sectionStyle: TextStyle,
    val hairline: Color,

    // Controls.
    val fabShape: Shape,
    val searchShape: Shape,
    val chip: Color,
    val chipSelected: Color,
    val chipSelectedEdge: Color,
    val navIndicator: Color,
    val navSelectedText: Color,
    /** A call control at rest; a lit one takes `surfaceContainerHighest`'s step. */
    val callControl: Color,
    val callControlOn: Color,
    /** "Sem som" beside a running share. */
    val noSound: Color,

    // Conversation.
    val reaction: Color,
    val reactionEdge: Color,
    val reactionMine: Color,
    val onReactionMine: Color,
    val reactionShape: Shape,
    val mention: Color,
    val mentionChip: Color,
    val mentionChipSelf: Color,
    /** The row of a message that names you, or null where rows are not marked. */
    val mentionRow: Color?,
    val mentionBar: Color,
    /** The strip under the transcript, and whether a hairline cuts it off. */
    val composerBar: Color,
    val composerRule: Boolean,
    val composerEdge: Color,

    // Running apps.
    val app: Color,
    val appSoft: Color,

    // People.
    val online: Color,
    val idle: Color,
    val dnd: Color,
    val offline: Color,
    val speaking: Color,
    /** The plate behind a place's initials. Null derives a colour from its name or id (`monogramColor`). */
    val monogram: Color?,
    val onMonogram: Color,
    /** The ink on a person's own colour (`personColor`). */
    val onPerson: Color,
    val displayFont: FontFamily,
    val monogramFont: FontFamily,
)

/** A surface somebody can be on: its colour scheme and its [LookTokens]. */
@Immutable
data class LookGround(val scheme: ColorScheme, val tokens: LookTokens)

/** Everything one look paints with, at one brightness. */
@Immutable
class LookPaint(
    /** What a person reads: chat, settings, sheets, dialogs. */
    val page: LookGround,
    /** Around it: the lists, the bottom bar, the call strip. */
    val frame: LookGround,
    val typography: Typography,
    val shapes: Shapes,
)

/** Today's values, spelled the way the screens spelled them. */
internal fun classicTokens(scheme: ColorScheme): LookTokens = LookTokens(
    look = AppLook.Classic,
    accentFill = scheme.primary,
    onAccentFill = scheme.onPrimary,
    dangerFill = scheme.error,
    onDangerFill = scheme.onError,
    loudBadge = scheme.primary,
    onLoudBadge = scheme.onPrimary,
    waitingBadge = Palette.Danger,
    onWaitingBadge = Color.White,
    badgeShape = PqpShapes.extraSmall,
    news = scheme.primary,
    currentRow = scheme.primary.copy(alpha = 0.14f),
    rowShape = PqpShapes.small,
    sectionCaps = true,
    sectionStyle = PqpTypography.labelSmall,
    hairline = scheme.outline,
    fabShape = PqpShapes.large,
    searchShape = PqpShapes.small,
    chip = scheme.surfaceContainerHigh,
    chipSelected = scheme.primary.copy(alpha = 0.18f),
    chipSelectedEdge = Color.Transparent,
    navIndicator = scheme.primary.copy(alpha = 0.18f),
    navSelectedText = scheme.primary,
    callControl = Color.Transparent,
    callControlOn = scheme.surfaceContainerHigh,
    noSound = scheme.onSurfaceVariant,
    reaction = scheme.surfaceContainer,
    reactionEdge = scheme.outline,
    reactionMine = scheme.primaryContainer,
    onReactionMine = scheme.onPrimaryContainer,
    reactionShape = PqpShapes.small,
    mention = scheme.primary,
    mentionChip = scheme.primary.copy(alpha = 0.12f),
    mentionChipSelf = scheme.primary.copy(alpha = 0.26f),
    mentionRow = null,
    mentionBar = Color.Transparent,
    composerBar = scheme.surfaceContainer,
    composerRule = true,
    composerEdge = Color.Transparent,
    app = scheme.primary,
    appSoft = scheme.primary.copy(alpha = 0.16f),
    online = Palette.Success,
    idle = Palette.Warning,
    dnd = Palette.Danger,
    offline = Palette.PaperMuted,
    speaking = Palette.Signal,
    monogram = null,
    onMonogram = Palette.InkDeep,
    onPerson = Palette.InkDeep,
    displayFont = Gabarito,
    monogramFont = Gabarito,
)

/**
 * The new look's colours, from the `[data-appearance="pqp"]` blocks in
 * `client/src/index.css`, converted from oklch to sRGB. The web is the source
 * of truth; the CSS name is beside each value.
 *
 * **Green is the frame, never the page.** The lists, the bottom bar and the
 * call strip are green; everything somebody reads is neutral. Naming a person
 * is the warm yellow, never the lime.
 */
internal object PqpNovo {
    val Lime = Color(0xFFC6F24E) // --color-accent
    val LimeHover = Color(0xFFB2DC3F) // --color-accent-hover
    val OnLime = Color(0xFF10241B) // --color-on-accent
    val Coral = Color(0xFFFF7B6B) // --color-danger
    val OnCoral = Color(0xFF2B0C07) // --color-on-danger

    val dark = LookColors(
        page = Color(0xFF1D201F), // --color-pane-main
        lift = Color(0xFF202423), // --color-surface-1
        raised = Color(0xFF292E2C), // --color-surface-2
        active = Color(0xFF363C3A), // --color-surface-3
        border = Color(0xFF363C3A), // --color-border
        text = Color(0xFFF3F5F0), // --color-text
        textQuiet = Color(0xFFB4BBB6), // --color-text-tertiary
        side = Color(0xFF0A2A22), // --color-sidebar
        sideRaised = Color(0xFF12382D), // --color-sidebar-raised
        sideActive = Color(0xFF1B493B), // --color-sidebar-active
        sideBorder = Color(0xFF1D4639), // --color-sidebar-border
        sideText = Color(0xFFF1F7EC), // --color-on-sidebar
        sideTextQuiet = Color(0xFFA9C6B7), // --color-on-sidebar-muted
        accent = Lime,
        onAccent = OnLime,
        accentSoftInk = Color(0xFFD3F47A), // --color-on-accent-soft
        danger = Coral,
        onDanger = OnCoral,
        warning = Color(0xFFFFD566), // --color-warning
        warningSoft = Color(0xFF332E1C), // --color-warning-soft
        warningInk = Color(0xFFFFD566), // --color-on-warning-soft
        mentionChip = 0.14f,
        mentionChipSelf = 0.20f,
        success = Color(0xFF6FD39A), // --color-success
        speaking = Lime,
    )

    val light = LookColors(
        page = Color(0xFFFCFDFA),
        lift = Color(0xFFF4F8F1),
        raised = Color(0xFFE9EFE6),
        active = Color(0xFFDBE4D8),
        border = Color(0xFFD5DED2),
        text = Color(0xFF17211C),
        textQuiet = Color(0xFF54625A),
        side = Color(0xFFDCEBDD),
        sideRaised = Color(0xFFCBDFCE),
        sideActive = Color(0xFFFFFFFF),
        sideBorder = Color(0xFFBCD3C1),
        sideText = Color(0xFF12271E),
        sideTextQuiet = Color(0xFF3F5D50),
        accent = Color(0xFF3C5A00),
        onAccent = Color(0xFFFCFDFA),
        accentSoftInk = Color(0xFF35500A),
        danger = Color(0xFFB3382A),
        onDanger = Color(0xFFFCFDFA),
        warning = Color(0xFF7A5A00),
        warningSoft = Color(0xFFFFF2C7),
        warningInk = Color(0xFF6B4E00),
        mentionChip = 0.14f,
        mentionChipSelf = 0.14f,
        success = Color(0xFF1E7D55),
        // The web's --shadow-speaking (#7FA71A) is about 2.2:1 on the green; the
        // same hue, dark enough for 3:1 on every step of the frame and the page.
        speaking = Color(0xFF5F8014),
    )

    val darkPaint = paint(dark, isDark = true)
    val lightPaint = paint(light, isDark = false)

    private fun paint(c: LookColors, isDark: Boolean): LookPaint {
        val pageScheme = scheme(
            c, isDark,
            ground = c.page, chrome = c.page, low = if (isDark) c.lift else c.page,
            lift = c.lift, raised = c.raised, active = c.active,
            border = c.border, text = c.text, quiet = c.textQuiet,
        )
        val frameScheme = scheme(
            c, isDark,
            ground = c.side, chrome = c.side, low = c.side,
            lift = c.sideRaised, raised = c.sideRaised, active = c.sideActive,
            border = c.sideBorder, text = c.sideText, quiet = c.sideTextQuiet,
        )
        return LookPaint(
            page = LookGround(pageScheme, tokens(c, pageScheme)),
            frame = LookGround(frameScheme, tokens(c, frameScheme)),
            typography = PqpNovoTypography,
            shapes = PqpShapes,
        )
    }

    private fun scheme(
        c: LookColors,
        isDark: Boolean,
        ground: Color,
        chrome: Color,
        low: Color,
        lift: Color,
        raised: Color,
        active: Color,
        border: Color,
        text: Color,
        quiet: Color,
    ): ColorScheme = (if (isDark) darkColorScheme() else lightColorScheme()).copy(
        primary = c.accent,
        onPrimary = c.onAccent,
        primaryContainer = LimeHover,
        onPrimaryContainer = OnLime,
        inversePrimary = if (isDark) light.accent else Lime,
        secondary = quiet,
        onSecondary = ground,
        secondaryContainer = active,
        onSecondaryContainer = text,
        tertiary = c.accent,
        onTertiary = c.onAccent,
        tertiaryContainer = active,
        onTertiaryContainer = text,
        background = ground,
        onBackground = text,
        surface = ground,
        onSurface = text,
        // Not `lift`: `contentColorFor` answers the QUIET ink for whatever
        // equals `surfaceVariant`, and sheets and menus stand on `lift`.
        // `active` is `secondaryContainer` too, which is asked first.
        surfaceVariant = active,
        onSurfaceVariant = quiet,
        surfaceTint = c.accent,
        surfaceBright = raised,
        surfaceDim = ground,
        surfaceContainerLowest = chrome,
        surfaceContainerLow = low,
        surfaceContainer = lift,
        surfaceContainerHigh = raised,
        surfaceContainerHighest = active,
        outline = border,
        outlineVariant = raised,
        error = c.danger,
        onError = c.onDanger,
        errorContainer = Coral,
        onErrorContainer = OnCoral,
        inverseSurface = text,
        inverseOnSurface = ground,
        scrim = Color(0xB3061C16),
    )

    private fun tokens(c: LookColors, s: ColorScheme) = LookTokens(
        look = AppLook.Pqp,
        accentFill = Lime,
        onAccentFill = OnLime,
        dangerFill = Coral,
        onDangerFill = OnCoral,
        loudBadge = Coral,
        onLoudBadge = OnCoral,
        waitingBadge = Coral,
        onWaitingBadge = OnCoral,
        badgeShape = CircleShape,
        news = s.onSurface,
        currentRow = s.surfaceContainerHighest,
        rowShape = CircleShape,
        sectionCaps = false,
        sectionStyle = PqpNovoSection,
        hairline = s.outline,
        fabShape = CircleShape,
        searchShape = CircleShape,
        chip = s.surfaceContainerHigh,
        chipSelected = s.surfaceContainerHighest,
        chipSelectedEdge = s.primary,
        navIndicator = s.surfaceContainerHighest,
        navSelectedText = s.onSurface,
        callControl = s.surfaceContainer,
        callControlOn = s.surfaceContainerHighest,
        noSound = s.error,
        reaction = s.surfaceContainerHigh,
        reactionEdge = Color.Transparent,
        reactionMine = s.surfaceContainerHighest,
        onReactionMine = c.accentSoftInk,
        reactionShape = CircleShape,
        mention = c.warningInk,
        mentionChip = c.warning.copy(alpha = c.mentionChip),
        mentionChipSelf = c.warning.copy(alpha = c.mentionChipSelf),
        mentionRow = c.warningSoft,
        mentionBar = c.warning,
        composerBar = s.background,
        composerRule = false,
        composerEdge = s.outline,
        app = c.warningInk,
        // The web's running-app row is a step of the ground, and the yellow is its ink.
        appSoft = s.surfaceContainerHigh,
        online = c.success,
        idle = c.warning,
        dnd = c.danger,
        offline = s.onSurfaceVariant,
        speaking = c.speaking,
        monogram = s.surfaceContainerHighest,
        onMonogram = s.onSurface,
        onPerson = OnLime,
        displayFont = Parkinsans,
        monogramFont = Onest,
    )
}

/** One brightness of [PqpNovo]. `side*` is the frame, the rest is the page. */
@Immutable
internal class LookColors(
    val page: Color,
    val lift: Color,
    val raised: Color,
    val active: Color,
    val border: Color,
    val text: Color,
    val textQuiet: Color,
    val side: Color,
    val sideRaised: Color,
    val sideActive: Color,
    val sideBorder: Color,
    val sideText: Color,
    val sideTextQuiet: Color,
    val accent: Color,
    val onAccent: Color,
    val accentSoftInk: Color,
    val danger: Color,
    val onDanger: Color,
    val warning: Color,
    val warningSoft: Color,
    val warningInk: Color,
    val mentionChip: Float,
    val mentionChipSelf: Float,
    val success: Color,
    val speaking: Color,
)

internal val LocalLookPaint = staticCompositionLocalOf<LookPaint> { ClassicDark }
private val LocalLookTokens = staticCompositionLocalOf { ClassicDark.page.tokens }

/** The [LookTokens] of the surface being drawn on. */
val lookTokens: LookTokens
    @Composable @ReadOnlyComposable get() = LocalLookTokens.current

/**
 * The frame: a list of places or people, a bar, the call strip. Green in the
 * new look. In today's look it is the page's own scheme, so it changes nothing.
 */
@Composable
fun LookFrame(content: @Composable () -> Unit) = OnGround(LocalLookPaint.current.frame, content)

/**
 * Back to the page's colours, for a menu or a sheet opened from inside a
 * [LookFrame]: it floats over the page, so it is not green.
 */
@Composable
fun LookPage(content: @Composable () -> Unit) = OnGround(LocalLookPaint.current.page, content)

@Composable
private fun OnGround(ground: LookGround, content: @Composable () -> Unit) {
    CompositionLocalProvider(
        LocalLookTokens provides ground.tokens,
        LocalContentColor provides if (ground.tokens.look == AppLook.Classic) {
            LocalContentColor.current
        } else {
            ground.scheme.onSurface
        },
    ) {
        MaterialTheme(
            colorScheme = ground.scheme,
            typography = MaterialTheme.typography,
            shapes = MaterialTheme.shapes,
            content = content,
        )
    }
}

@Composable
internal fun ProvideLook(paint: LookPaint, content: @Composable () -> Unit) {
    CompositionLocalProvider(
        LocalLookPaint provides paint,
        LocalLookTokens provides paint.page.tokens,
    ) {
        MaterialTheme(
            colorScheme = paint.page.scheme,
            typography = paint.typography,
            shapes = paint.shapes,
            content = content,
        )
    }
}

internal fun lookPaint(look: AppLook, dark: Boolean): LookPaint = when (look) {
    AppLook.Classic -> if (dark) ClassicDark else ClassicLight
    AppLook.Pqp -> if (dark) PqpNovo.darkPaint else PqpNovo.lightPaint
}

private fun classicPaint(scheme: ColorScheme): LookPaint {
    val ground = LookGround(scheme, classicTokens(scheme))
    return LookPaint(page = ground, frame = ground, typography = PqpTypography, shapes = PqpShapes)
}

private val ClassicDark by lazy { classicPaint(DarkColors) }
private val ClassicLight by lazy { classicPaint(LightColors) }
