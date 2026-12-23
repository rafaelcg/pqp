package gg.pqp.app.ui.components

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.border
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import gg.pqp.app.R
import gg.pqp.app.ui.theme.AppLook
import gg.pqp.app.ui.theme.LookPage
import gg.pqp.app.ui.theme.PqpIcons
import gg.pqp.app.ui.theme.Sizes
import gg.pqp.app.ui.theme.Spacing
import gg.pqp.app.ui.theme.lookTokens
import gg.pqp.app.voice.CallController
import gg.pqp.app.voice.CallKind
import gg.pqp.app.voice.CallState
import gg.pqp.app.voice.IncomingCall

/**
 * The ringing surface: one card per conversation calling this account, laid
 * over whatever the person is doing.
 *
 * Drawn at the app root, the way the web's `IncomingCallOverlay` is, because a
 * call arrives wherever you are. Three answers, mirroring a phone: accept
 * joins the room (the join is the acceptance, there is no frame), decline
 * tells the caller no, and the cross is silence on this device only.
 */
@Composable
fun IncomingCallBanner(state: CallState, calls: CallController, modifier: Modifier = Modifier) {
    AnimatedVisibility(
        visible = state.isRinging,
        enter = expandVertically(),
        exit = shrinkVertically(),
        modifier = modifier,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = Spacing.sm, vertical = Spacing.xs),
            verticalArrangement = Arrangement.spacedBy(Spacing.xs),
        ) {
            // A card over the page, on the green strip it hangs from.
            LookPage {
                state.incoming.forEach { call ->
                    IncomingCallCard(
                        call = call,
                        onAccept = { calls.accept(call.conversationId) },
                        onDecline = { calls.decline(call.conversationId) },
                        onDismiss = { calls.dismiss(call.conversationId) },
                    )
                }
            }
        }
    }
}

@Composable
private fun IncomingCallCard(
    call: IncomingCall,
    onAccept: () -> Unit,
    onDecline: () -> Unit,
    onDismiss: () -> Unit,
) {
    val subtitle = stringResource(
        if (call.kind == CallKind.Group) R.string.call_incoming_group_title else R.string.call_incoming_title,
    )
    // The microphone is asked for on the tap, never on the ring: a permission
    // dialog jumping out of a card nobody has touched yet is a card that gets
    // declined by reflex.
    val withMicrophone = rememberMicrophoneGate()
    val label = "${call.caller.displayName}: $subtitle"

    val novo = lookTokens.look == AppLook.Pqp

    Surface(
        // One step up from the page in both brightnesses: `surfaceContainer` is
        // that step in light, and too close to the green around it in dark.
        color = if (novo && !isSystemInDarkTheme()) {
            MaterialTheme.colorScheme.surfaceContainer
        } else {
            MaterialTheme.colorScheme.surfaceContainerHigh
        },
        shape = if (novo) MaterialTheme.shapes.large else MaterialTheme.shapes.medium,
        border = if (novo) BorderStroke(1.dp, MaterialTheme.colorScheme.outline) else null,
        modifier = Modifier
            .fillMaxWidth()
            .testTag("call.incoming")
            .semantics { contentDescription = label },
    ) {
        Row(
            modifier = Modifier.padding(
                start = Spacing.md,
                end = Spacing.xs,
                top = Spacing.sm,
                bottom = Spacing.sm,
            ),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(contentAlignment = Alignment.Center) {
                Avatar(
                    name = call.caller.displayName,
                    url = call.caller.avatarUrl,
                    size = Sizes.avatarRow,
                    // Today's look has always coloured the caller by name here.
                    seed = if (novo) call.caller.userId else call.caller.displayName,
                )
                if (novo) RingingHalo()
            }
            Spacer(Modifier.width(Spacing.md))
            Column(Modifier.weight(1f)) {
                Text(
                    text = call.caller.displayName,
                    style = MaterialTheme.typography.titleSmall,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    // At a large font "Chamada de grupo recebida" needs the second line.
                    maxLines = if (novo) 2 else 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            FilledIconButton(
                onClick = { withMicrophone(onAccept) },
                colors = IconButtonDefaults.filledIconButtonColors(
                    containerColor = lookTokens.accentFill,
                    contentColor = lookTokens.onAccentFill,
                ),
                modifier = Modifier.testTag("call.accept"),
            ) {
                Icon(
                    imageVector = PqpIcons.Call,
                    contentDescription = stringResource(R.string.call_accept),
                    modifier = Modifier.size(Sizes.iconAction),
                )
            }
            if (novo) Spacer(Modifier.width(Spacing.xs))
            FilledIconButton(
                onClick = onDecline,
                colors = IconButtonDefaults.filledIconButtonColors(
                    containerColor = lookTokens.dangerFill,
                    contentColor = lookTokens.onDangerFill,
                ),
                modifier = Modifier.testTag("call.decline"),
            ) {
                Icon(
                    imageVector = PqpIcons.HangUp,
                    contentDescription = stringResource(R.string.call_decline),
                    modifier = Modifier.size(Sizes.iconAction),
                )
            }
            IconButton(onClick = onDismiss) {
                Icon(
                    imageVector = PqpIcons.Close,
                    contentDescription = stringResource(R.string.call_ignore),
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.size(Sizes.iconAction),
                )
            }
        }
    }
}

/** The web's ring round a caller's face: it breathes, the face does not. */
@Composable
private fun RingingHalo() {
    val breath by rememberInfiniteTransition(label = "ringing").animateFloat(
        initialValue = 0.35f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(tween(durationMillis = 800), RepeatMode.Reverse),
        label = "ringing-alpha",
    )
    Box(
        Modifier
            .requiredSize(Sizes.avatarRow + 6.dp)
            .alpha(breath)
            .border(2.dp, lookTokens.online, CircleShape),
    )
}
