package gg.pqp.app.ui.components

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchColors
import androidx.compose.material3.SwitchDefaults
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import gg.pqp.app.ui.theme.AppLook
import gg.pqp.app.ui.theme.lookTokens

/**
 * The app's switch. Material's own colours in today's look; in the new one the
 * lime of a filled button when on, and an edge and a knob somebody can see when
 * off (Material takes both from `outline`, a hairline colour here).
 */
@Composable
fun PqpSwitch(
    checked: Boolean,
    onCheckedChange: ((Boolean) -> Unit)?,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    Switch(
        checked = checked,
        onCheckedChange = onCheckedChange,
        modifier = modifier,
        enabled = enabled,
        colors = if (lookTokens.look == AppLook.Pqp) lookSwitchColors() else SwitchDefaults.colors(),
    )
}

@Composable
private fun lookSwitchColors(): SwitchColors {
    val scheme = MaterialTheme.colorScheme
    return SwitchDefaults.colors(
        checkedThumbColor = lookTokens.onAccentFill,
        checkedTrackColor = lookTokens.accentFill,
        // Lime on a light page is about 1.3:1, so the edge carries the shape.
        checkedBorderColor = scheme.primary,
        uncheckedThumbColor = scheme.onSurfaceVariant,
        uncheckedTrackColor = scheme.surfaceContainerHigh,
        uncheckedBorderColor = scheme.onSurfaceVariant,
    )
}
