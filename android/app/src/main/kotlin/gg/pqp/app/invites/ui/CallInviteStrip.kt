package gg.pqp.app.invites.ui

import android.icu.text.ListFormatter
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import gg.pqp.app.R
import gg.pqp.app.core.VoiceParticipant
import gg.pqp.app.invites.InviteCall
import gg.pqp.app.ui.components.Avatar
import gg.pqp.app.ui.components.pqpButtonColors
import gg.pqp.app.ui.theme.PqpIcons
import gg.pqp.app.ui.theme.Spacing

/**
 * The Android twin of `client/src/components/onboarding/call-invite-strip.tsx`:
 * who is in the call somebody was invited to, and the one button. It joins
 * nothing by itself, and it goes once they are in the call.
 */
@Composable
fun CallInviteStrip(
    people: List<VoiceParticipant>,
    /** The server's name when first run just brought them in, else null. */
    joinedServer: String?,
    onJoin: () -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val named = people.take(InviteCall.NAMES).map { it.displayName }
    val extra = people.size - named.size
    val more = if (extra > 0) pluralStringResource(R.plurals.call_invite_more, extra, extra) else null
    val names = ListFormatter.getInstance(LocalConfiguration.current.locales[0])
        .format(named + listOfNotNull(more))
    val body = stringResource(if (people.isEmpty()) R.string.call_invite_body_empty else R.string.call_invite_body)

    Column(
        Modifier
            .fillMaxWidth()
            .background(colors.surfaceContainer)
            .padding(start = Spacing.lg, end = Spacing.xs, top = Spacing.sm, bottom = Spacing.md)
            .testTag("callInvite"),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (people.isNotEmpty()) {
                val faces = people.take(InviteCall.FACES)
                // The sentence beside them already names these people.
                Box(Modifier.width(Face + Step * (faces.size - 1)).clearAndSetSemantics { }) {
                    faces.forEachIndexed { index, person ->
                        Box(
                            Modifier
                                .offset(x = Step * index)
                                .size(Face)
                                .border(2.dp, colors.surfaceContainer, CircleShape)
                                .background(colors.surfaceContainer, CircleShape),
                        ) {
                            Avatar(
                                name = person.displayName,
                                url = person.avatarUrl,
                                size = Face,
                                seed = person.userId,
                            )
                        }
                    }
                }
                Spacer(Modifier.width(Spacing.md))
            }
            Column(
                Modifier
                    .weight(1f)
                    .semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
            ) {
                Text(
                    text = if (people.isEmpty()) {
                        stringResource(R.string.call_invite_title_empty)
                    } else {
                        pluralStringResource(R.plurals.call_invite_title, people.size, names)
                    },
                    style = MaterialTheme.typography.titleMedium,
                    color = colors.onSurface,
                )
                Text(
                    text = if (joinedServer.isNullOrBlank()) {
                        body
                    } else {
                        stringResource(R.string.arrival_title, joinedServer) + ". " + body
                    },
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.onSurfaceVariant,
                )
            }
            IconButton(onClick = onDismiss, modifier = Modifier.testTag("callInvite.dismiss")) {
                Icon(
                    PqpIcons.Close,
                    contentDescription = stringResource(R.string.arrival_dismiss),
                    tint = colors.onSurfaceVariant,
                    modifier = Modifier.size(18.dp),
                )
            }
        }
        Button(
            onClick = onJoin,
            shape = MaterialTheme.shapes.small,
            colors = pqpButtonColors(),
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = Spacing.sm, end = Spacing.lg - Spacing.xs)
                .heightIn(min = 48.dp)
                .testTag("callInvite.join"),
        ) {
            Icon(PqpIcons.Call, contentDescription = null, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(Spacing.sm))
            Text(stringResource(R.string.voice_join))
        }
    }
}

private val Face = 36.dp
private val Step = 26.dp
