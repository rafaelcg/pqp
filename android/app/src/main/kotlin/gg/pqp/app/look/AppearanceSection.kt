package gg.pqp.app.look

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import gg.pqp.app.R
import gg.pqp.app.core.SessionPhase
import gg.pqp.app.core.SessionStore
import gg.pqp.app.nudge.FunConfigs
import gg.pqp.app.ui.components.SectionLabel
import gg.pqp.app.ui.theme.AppLook
import gg.pqp.app.ui.theme.LocalIsDark
import gg.pqp.app.ui.theme.Sizes
import gg.pqp.app.ui.theme.Spacing
import gg.pqp.app.ui.theme.lookPaint

/**
 * Aparência: today's look or the new one. Here only while the server offers
 * the new look (`pqpLook`), or for an account that already has it, so nobody
 * is left in a look they cannot leave.
 */
@Composable
fun AppearanceSection(session: SessionStore, look: AccountLook) {
    val phase by session.phase.collectAsStateWithLifecycle()
    val current = AppLook.of((phase as? SessionPhase.Ready)?.me?.preferences?.appearance)
    var offered by remember { mutableStateOf(current == AppLook.Pqp) }
    var failed by remember { mutableStateOf(false) }
    LaunchedEffect(session) {
        FunConfigs.forget()
        if (FunConfigs.resolve(session.api).pqpLook) offered = true
    }
    // Once on screen it stays for the visit: leaving the look must not take
    // away the row that would bring it back.
    if (!offered && current != AppLook.Pqp) return

    SectionLabel(stringResource(R.string.appearance_title))
    Column(Modifier.selectableGroup()) {
        AppLook.entries.forEach { option ->
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier
                    .fillMaxWidth()
                    .selectable(selected = option == current, role = Role.RadioButton) {
                        offered = true
                        failed = false
                        look.choose(option) { failed = true }
                    }
                    .heightIn(min = Sizes.personRow)
                    .padding(horizontal = Spacing.gutter, vertical = Spacing.sm)
                    .testTag("you.appearance.${option.name.lowercase()}"),
            ) {
                LookSwatch(option)
                Spacer(Modifier.width(Spacing.md))
                Text(
                    text = stringResource(
                        if (option == AppLook.Pqp) R.string.appearance_pqp else R.string.appearance_classic,
                    ),
                    style = MaterialTheme.typography.bodyLarge,
                    modifier = Modifier.weight(1f),
                )
                RadioButton(selected = option == current, onClick = null)
            }
        }
    }
    Text(
        text = stringResource(if (failed) R.string.appearance_failed else R.string.appearance_hint),
        style = MaterialTheme.typography.bodySmall,
        color = if (failed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier
            .padding(horizontal = Spacing.gutter, vertical = Spacing.xs)
            .semantics { liveRegion = LiveRegionMode.Polite },
    )
    Spacer(Modifier.size(Spacing.lg))
}

/** The look in small: its list, its page and its accent, at today's brightness. */
@Composable
private fun LookSwatch(look: AppLook) {
    val paint = lookPaint(look, LocalIsDark.current)
    val shape = MaterialTheme.shapes.small
    Row(
        modifier = Modifier
            .size(width = 44.dp, height = 32.dp)
            .clip(shape)
            .background(paint.page.scheme.background)
            .border(Sizes.hairline, MaterialTheme.colorScheme.outline, shape),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.width(16.dp).fillMaxHeight().background(paint.frame.scheme.surfaceContainer))
        Spacer(Modifier.width(9.dp))
        Box(
            Modifier
                .size(10.dp)
                .clip(androidx.compose.foundation.shape.CircleShape)
                .background(paint.page.tokens.accentFill),
        )
    }
}
