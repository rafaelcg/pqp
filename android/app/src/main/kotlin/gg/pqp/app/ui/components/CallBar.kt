package gg.pqp.app.ui.components

import android.content.Context
import android.media.projection.MediaProjectionManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import gg.pqp.app.R
import gg.pqp.app.ui.theme.AppLook
import gg.pqp.app.ui.theme.Motion
import gg.pqp.app.ui.theme.PqpIcons
import gg.pqp.app.ui.theme.Sizes
import gg.pqp.app.ui.theme.Spacing
import androidx.compose.ui.res.pluralStringResource
import gg.pqp.app.ui.theme.lookTokens
import gg.pqp.app.voice.AudioOutput
import gg.pqp.app.voice.OutgoingCall
import gg.pqp.app.voice.OutgoingPhase
import gg.pqp.app.voice.VoiceController
import gg.pqp.app.voice.VoiceStage
import gg.pqp.app.voice.VoiceState
import gg.pqp.app.voice.gameAudioSupported
import gg.pqp.app.voice.muteControlEnabled
import gg.pqp.app.voice.serverMutedPeers
import kotlinx.coroutines.delay

/**
 * The persistent "you are in a call" strip.
 *
 * It sits above the content on every screen while a call is up, which is what
 * makes leaving a channel to read another one safe: the call does not belong to
 * the screen that started it. That also makes it the one piece of chrome
 * somebody stares at continuously, so it is treated as chrome and not as a
 * banner: `surfaceContainerLowest` with a hairline under it, so the screen
 * below reads as a sheet laid on a rail rather than as content pushed down by a
 * card. `tonalElevation` is gone rather than left at 3dp because
 * `LocalTonalElevationEnabled` is off theme-wide and the argument no longer
 * paints anything.
 */
@Composable
fun CallBar(
    state: VoiceState,
    controller: VoiceController,
    modifier: Modifier = Modifier,
    /**
     * The conversation call this device placed, when the room on the strip is
     * that call. It is the difference between "1 in this call", which reads as
     * a broken call, and "Calling…", which is what is actually happening while
     * a ring is out.
     */
    call: OutgoingCall? = null,
    /**
     * Opens the app's settings screen above whatever is showing, without
     * touching the call. Null hides the row. The bar lives above the NavHost,
     * so the call keeps running under the screen it pushes and back returns to
     * the call.
     */
    onOpenSettings: (() -> Unit)? = null,
) {
    AnimatedVisibility(
        visible = state.isActive,
        enter = expandVertically(),
        exit = shrinkVertically(),
        modifier = modifier,
    ) {
        Surface(color = MaterialTheme.colorScheme.surfaceContainerLowest) {
            Column {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(
                            start = Spacing.gutter,
                            end = Spacing.sm,
                            top = Spacing.sm,
                            bottom = Spacing.sm,
                        ),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    LiveDot(connected = state.stage != VoiceStage.Joining)
                    Spacer(Modifier.width(Spacing.md))

                    Column(Modifier.weight(1f)) {
                        Text(
                            // A moderator move gives us the room's id and not
                            // its name, so there is a case with nothing to
                            // print. "In voice" beats the previous room's name.
                            text = state.channelName
                                ?: stringResource(R.string.voice_notification_title),
                            style = MaterialTheme.typography.titleSmall,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        // A call that reports "2 in this call" while nobody can
                        // hear anybody is worse than one that admits it, so an
                        // unreachable peer takes the line over the head count.
                        val unreachable = state.unreachablePeers > 0 &&
                            state.stage != VoiceStage.Joining
                        // Only while it is this room's own call, and only
                        // until somebody answers: after that the head count is
                        // the truer line.
                        val ringing = call
                            ?.takeIf { it.conversationId == state.channelId }
                            ?.takeIf { it.phase != OutgoingPhase.Answered }
                        Text(
                            text = when {
                                state.stage == VoiceStage.Joining ->
                                    stringResource(R.string.voice_connecting)

                                unreachable -> stringResource(R.string.voice_peer_unreachable)

                                // A listen-only seat first: the rule is the
                                // reason the mic is locked, and it outranks a
                                // moderator's mute the same way the web call
                                // bar orders them.
                                !state.canSpeak -> stringResource(R.string.voice_listen_only)

                                // A moderator muted this device. Said on the
                                // status line for as long as it holds rather
                                // than as a snackbar that vanishes, because
                                // the thing it explains (a mute button that
                                // does nothing) stays on screen until a
                                // moderator lifts it.
                                state.serverMuted ->
                                    stringResource(R.string.voice_server_muted_you)

                                ringing?.phase == OutgoingPhase.NoAnswer ->
                                    stringResource(R.string.call_no_answer)

                                ringing != null && ringing.declinedUserIds.isNotEmpty() ->
                                    pluralStringResource(
                                        R.plurals.call_declined,
                                        ringing.declinedUserIds.size,
                                        ringing.declinedUserIds.size,
                                    )

                                ringing != null -> stringResource(R.string.call_ringing)

                                else -> stringResource(
                                    R.string.voice_participants,
                                    state.participants.size,
                                )
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = if (unreachable || ringing?.phase == OutgoingPhase.NoAnswer) {
                                MaterialTheme.colorScheme.error
                            } else {
                                MaterialTheme.colorScheme.onSurfaceVariant
                            },
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }

                    // Locked, not hidden, on a listen-only seat: a microphone
                    // that is simply absent reads as a broken bar, while a
                    // dimmed one with the sentence on it reads as a rule.
                    CallControl(
                        onClick = controller::toggleMute,
                        icon = if (state.muted) PqpIcons.MicMuted else PqpIcons.Mic,
                        contentDescription = stringResource(
                            when {
                                !state.canSpeak -> R.string.voice_listen_only_locked
                                state.serverMuted -> R.string.voice_server_muted_you
                                state.muted -> R.string.voice_unmute
                                else -> R.string.voice_mute
                            },
                        ),
                        on = state.muted,
                        // Inert while a moderator's mute holds or the seat
                        // may not speak at all. The controller ignores the tap
                        // and the server would refuse the frame, so a button
                        // that still looked pressable would be pretending.
                        enabled = state.muteControlEnabled,
                    )
                    CallControl(
                        onClick = controller::toggleDeafen,
                        // Headphones, not a crossed-out speaker. The old
                        // `VolumeOff` was mute's metaphor one button along, so
                        // the two loudest controls in a call were a crossed
                        // microphone and a crossed speaker. Ears and mouth are
                        // different organs.
                        icon = if (state.deafened) PqpIcons.Deafened else PqpIcons.Listening,
                        contentDescription = stringResource(
                            if (state.deafened) {
                                R.string.voice_undeafen
                            } else {
                                R.string.voice_deafen
                            },
                        ),
                        on = state.deafened,
                    )
                    // Where the sound really is, not what was asked for:
                    // with a headset connected "auto" is the headset, and the
                    // button has to say so. Before the route is known (the
                    // call is still joining) it shows the default, the
                    // loudspeaker.
                    val route = state.audioRoute ?: AudioOutput.Speaker
                    CallControl(
                        onClick = controller::toggleAudioRoute,
                        icon = when (route) {
                            AudioOutput.Bluetooth -> PqpIcons.BluetoothHeadset
                            AudioOutput.UsbHeadset, AudioOutput.WiredHeadset -> PqpIcons.WiredHeadset
                            AudioOutput.Speaker -> PqpIcons.Speakerphone
                            AudioOutput.Earpiece -> PqpIcons.Earpiece
                        },
                        contentDescription = stringResource(
                            when (route) {
                                AudioOutput.Bluetooth -> R.string.voice_route_bluetooth
                                AudioOutput.UsbHeadset, AudioOutput.WiredHeadset -> R.string.voice_route_wired
                                AudioOutput.Speaker -> R.string.voice_route_speaker
                                AudioOutput.Earpiece -> R.string.voice_route_earpiece
                            },
                        ),
                        // Not a toggled-on container: the speaker is a routing
                        // choice with no "wrong" side, and lighting it up would
                        // put a third raised control next to the two that
                        // genuinely mean something is switched off.
                        on = false,
                    )
                    FilledIconButton(
                        onClick = controller::leave,
                        colors = IconButtonDefaults.filledIconButtonColors(
                            containerColor = lookTokens.dangerFill,
                            contentColor = lookTokens.onDangerFill,
                        ),
                    ) {
                        Icon(
                            imageVector = PqpIcons.HangUp,
                            contentDescription = stringResource(R.string.voice_leave),
                            modifier = Modifier.size(Sizes.iconAction),
                        )
                    }
                }

                // Absent, not disabled, where this seat may not present. The
                // button's whole job is to raise Android's consent dialog, and
                // offering that when nothing can be published with the grant is
                // worse than not offering at all. See
                // `VoiceState.screenShareSupported`. Nor on a listen-only seat:
                // the server refuses the announce and the roster never carries
                // it.
                if (state.screenShareSupported && state.canSpeak) {
                    ShareScreenRow(state, controller)
                }
                ServerMutedRow(state)
                WatchScreenRow(state, controller)
                // Per-person volume, in words. Absent when nobody else is here.
                if (state.stage != VoiceStage.Joining) {
                    PeerVolumeEntry(state, controller)
                }
                // The board, only where the room's server has it on.
                if (state.stage != VoiceStage.Joining) {
                    gg.pqp.app.soundboard.SoundboardRow(state.channelId)
                }
                // Also while joining: a call that will not connect is exactly
                // when the connection check on that screen is wanted.
                if (onOpenSettings != null) {
                    SettingsEntry(onOpenSettings)
                }
                // Last of the three, and the only one made of pictures. The
                // two text rows above it stay together; the strip sits against
                // the divider so the chrome ends on the thing you look at.
                CameraRail(state, controller)

                // The rail's edge. Chrome is deeper than the page, and this is
                // the line that says where one stops and the other starts.
                ChromeDivider()
            }
        }
    }
}

/**
 * "Configurações do app", in words, under the call controls.
 *
 * A person in a call asked for settings and could not find them: they live on
 * the Tu tab, which is a screen away from a call and not on the call itself.
 * This opens that same screen on top of the call (the route the profile button
 * uses), so nothing is hung up and back lands here.
 *
 * Named for what is behind it. That screen has the server and version, the
 * notifications nudge, the voice connection check, blocked people and sign out;
 * it has no microphone or camera settings on Android, so the label says "do
 * app" and promises nothing about devices. Quiet on purpose (no container, the
 * muted text colour): it is a way out, not a call control.
 */
@Composable
private fun SettingsEntry(onOpen: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = Spacing.sm, end = Spacing.sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        TextButton(
            onClick = onOpen,
            colors = ButtonDefaults.textButtonColors(
                contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
            ),
            modifier = Modifier.testTag("call.settings"),
        ) {
            Icon(
                imageVector = PqpIcons.Settings,
                contentDescription = null,
                modifier = Modifier.size(Sizes.iconInline),
            )
            Spacer(Modifier.width(Spacing.sm))
            Text(
                text = stringResource(R.string.voice_open_settings),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

/**
 * The one thing on this strip that says "right now" rather than "recently".
 *
 * A pulse rather than a static dot because the strip is otherwise completely
 * still, and a still strip is indistinguishable from a stale one: somebody
 * glancing down needs to know the call is up without reading the head count.
 * Slow, and only down to 0.45f, because this thing is on screen for an hour at
 * a time and anything faster or harder becomes something to look away from.
 *
 * While the call is still connecting there is nothing live to announce, so the
 * dot goes muted and still and the status line does the talking.
 */
@Composable
private fun LiveDot(connected: Boolean) {
    val transition = rememberInfiniteTransition(label = "call-live")
    val pulse by transition.animateFloat(
        initialValue = 0.45f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = PULSE_HALF_MILLIS, easing = LinearEasing),
            repeatMode = RepeatMode.Reverse,
        ),
        label = "call-live-alpha",
    )

    Box(
        modifier = Modifier
            .size(8.dp)
            .alpha(if (connected) pulse else 1f)
            .background(
                color = if (connected) {
                    MaterialTheme.colorScheme.primary
                } else {
                    MaterialTheme.colorScheme.onSurfaceVariant
                },
                shape = CircleShape,
            ),
    )
}

/** Half a cycle, so the dot breathes once every 1.4 seconds. */
private const val PULSE_HALF_MILLIS = 700

/**
 * One control on the strip.
 *
 * A control that is **on** (muted, deafened, sharing) carries a
 * `surfaceContainerHigh` container, so its state is legible without colour and
 * without a second crossed-out glyph doing the work alone. `error` is spent on
 * the one destructive control, hang up, and lime is spent on the live dot;
 * neither is available to a toggle. The container crossfades on
 * `QUICK_MILLIS`, because a spring on a colour overshoots visibly.
 */
@Composable
private fun CallControl(
    onClick: () -> Unit,
    icon: ImageVector,
    contentDescription: String,
    on: Boolean,
    enabled: Boolean = true,
) {
    val container by animateColorAsState(
        targetValue = if (on) lookTokens.callControlOn else lookTokens.callControl,
        animationSpec = tween(durationMillis = Motion.QUICK_MILLIS),
        label = "call-control-container",
    )

    FilledIconButton(
        onClick = onClick,
        enabled = enabled,
        colors = IconButtonDefaults.filledIconButtonColors(
            containerColor = container,
            contentColor = if (on) {
                MaterialTheme.colorScheme.onSurface
            } else {
                MaterialTheme.colorScheme.onSurfaceVariant
            },
            // A disabled control keeps its "on" container so the state it is
            // stuck in stays legible; only the glyph fades.
            disabledContainerColor = container,
            disabledContentColor = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.6f),
        ),
    ) {
        Icon(
            imageVector = icon,
            contentDescription = contentDescription,
            modifier = Modifier.size(Sizes.iconAction),
        )
    }
}

/**
 * "Compartilhar tela", in words, under the call controls.
 *
 * It used to be a sixth glyph in a row of five, and the people asking for
 * screen share from a phone were looking straight at it. A labelled button is
 * the difference between a feature that exists and one people find, and it
 * says up front whether the game's sound goes with it, which is the first
 * thing anybody sharing a game asks.
 *
 * The consent dialog is the system's and can only be raised by a user gesture,
 * which is why the launcher lives on the control rather than anywhere more
 * central. The grant it returns is single use: from Android 15 a fresh one is
 * required for every capture session, so nothing here caches it.
 */
@Composable
private fun ShareScreenRow(state: VoiceState, controller: VoiceController) {
    val context = LocalContext.current
    val consent = rememberLauncherForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        val data = result.data
        if (result.resultCode == android.app.Activity.RESULT_OK && data != null) {
            controller.startScreenShare(data)
        }
        // A refusal is not an error worth a message. The person was asked and
        // said no, and the button they pressed is still there.
    }

    val sharing = state.sharingScreen
    val button: @Composable () -> Unit = {
        FilledTonalButton(
            onClick = {
                if (sharing) {
                    controller.stopScreenShare()
                } else {
                    val manager = context.getSystemService(Context.MEDIA_PROJECTION_SERVICE)
                        as MediaProjectionManager
                    consent.launch(manager.createScreenCaptureIntent())
                }
            },
            // Joining has no media to put a screen on yet.
            enabled = state.stage != VoiceStage.Joining || sharing,
            colors = if (sharing) {
                ButtonDefaults.filledTonalButtonColors(
                    containerColor = lookTokens.accentFill,
                    contentColor = lookTokens.onAccentFill,
                )
            } else {
                ButtonDefaults.filledTonalButtonColors()
            },
            contentPadding = ButtonDefaults.ButtonWithIconContentPadding,
        ) {
            Icon(
                imageVector = if (sharing) PqpIcons.StopSharing else PqpIcons.ShareScreen,
                contentDescription = null,
                modifier = Modifier.size(ButtonDefaults.IconSize),
            )
            Spacer(Modifier.width(ButtonDefaults.IconSpacing))
            Text(
                text = stringResource(
                    if (sharing) R.string.voice_stop_sharing else R.string.voice_share_screen,
                ),
                maxLines = 1,
            )
        }
    }

    // The phone's sound joins a beat after the picture. The coral waits for
    // it, or every share would open with a warning that is about to be wrong.
    var soundHadItsChance by remember { mutableStateOf(false) }
    LaunchedEffect(sharing) {
        soundHadItsChance = false
        if (sharing) {
            delay(SOUND_JOINS_MILLIS)
            soundHadItsChance = true
        }
    }
    if (sharing && !state.sharingScreenAudio && soundHadItsChance && lookTokens.look == AppLook.Pqp) {
        // Falls to its own line on a narrow phone or at a large font.
        FlowRow(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = Spacing.gutter, end = Spacing.sm, bottom = Spacing.xs),
            horizontalArrangement = Arrangement.spacedBy(Spacing.md),
            verticalArrangement = Arrangement.spacedBy(Spacing.xs),
            itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            button()
            NoSoundTag()
        }
    } else Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = Spacing.gutter, end = Spacing.sm, bottom = Spacing.xs),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        button()
        Spacer(Modifier.width(Spacing.md))
        Text(
            text = stringResource(
                when {
                    sharing && state.sharingScreenAudio -> R.string.voice_sharing_with_audio
                    sharing -> R.string.voice_sharing_without_audio
                    gameAudioSupported() -> R.string.voice_share_hint_audio
                    else -> R.string.voice_share_hint_no_audio
                },
            ),
            style = MaterialTheme.typography.bodySmall,
            // "Sem som" beside a running share is the one line here that warns.
            color = if (sharing && !state.sharingScreenAudio) {
                lookTokens.noSound
            } else {
                MaterialTheme.colorScheme.onSurfaceVariant
            },
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
    }
}

private const val SOUND_JOINS_MILLIS = 1_500L

/**
 * "Transmitindo sem som" as the coral strip the web puts under a share. The
 * person sharing cannot hear that nobody hears it, so it is the one line in
 * the call that is filled.
 */
@Composable
private fun NoSoundTag() {
    Row(
        modifier = Modifier
            .background(lookTokens.dangerFill, MaterialTheme.shapes.small)
            .padding(horizontal = Spacing.sm, vertical = Spacing.xs),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            imageVector = PqpIcons.ServerMuted,
            contentDescription = null,
            tint = lookTokens.onDangerFill,
            modifier = Modifier.size(Sizes.iconInline),
        )
        Spacer(Modifier.width(Spacing.xs))
        Text(
            text = stringResource(R.string.voice_sharing_without_audio),
            style = MaterialTheme.typography.labelMedium,
            color = lookTokens.onDangerFill,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

/**
 * "A moderator muted somebody", one line per person.
 *
 * This client has no per-participant tiles yet; the call bar carries a head
 * count and a row per event worth knowing about, and this is such an event.
 * Without it a server-muted peer simply goes quiet on this phone, which is
 * indistinguishable from the silent-connection failure the bar already warns
 * about, and the person holding the phone starts debugging their network.
 *
 * The glyph is a crossed speaker, deliberately not the crossed microphone that
 * marks a self-mute: one of those two states is the peer's own to undo and the
 * other is not. The local person is left out; their case is the status line
 * and the inert mute button above.
 */
@Composable
private fun ServerMutedRow(state: VoiceState) {
    val mutedPeers = state.serverMutedPeers()
    AnimatedVisibility(
        visible = mutedPeers.isNotEmpty(),
        enter = expandVertically(),
        exit = shrinkVertically(),
    ) {
        Column {
            mutedPeers.forEach { participant ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(start = Spacing.gutter, end = Spacing.sm, bottom = Spacing.xs),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(
                        imageVector = PqpIcons.ServerMuted,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.size(Sizes.iconInline),
                    )
                    Spacer(Modifier.width(Spacing.sm))
                    Text(
                        text = stringResource(
                            R.string.voice_server_muted_peer,
                            participant.displayName,
                        ),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}

/**
 * "Somebody is sharing a screen", with a way to look at each one.
 *
 * Two conditions per presenter, not one: the roster has to say they are
 * presenting *and* a video track has to have arrived from them. The roster is
 * the faster of the two and can be true for a second before any frames exist,
 * so offering to open a viewer on the roster alone puts a black rectangle in
 * front of people.
 *
 * A row per presenter, because two people can share at once. Naming whoever is
 * being watched is what makes that usable: with one line reading "watch" and
 * two shares behind it, opening the viewer is a coin toss.
 */
@Composable
private fun WatchScreenRow(state: VoiceState, controller: VoiceController) {
    val remoteScreens by controller.remoteScreens.collectAsStateWithLifecycle()
    var watchingPeerId by remember { mutableStateOf<String?>(null) }

    // Somebody the roster calls a presenter *and* whose picture has arrived.
    // Our own capture is on the roster too and never sends itself a track, so
    // it drops out here without needing a special case.
    val watchable = state.presenters.mapNotNull { participant ->
        remoteScreens[participant.peerId]?.let { participant to it }
    }

    AnimatedVisibility(
        visible = watchable.isNotEmpty(),
        enter = expandVertically(),
        exit = shrinkVertically(),
    ) {
        Column {
            watchable.forEach { (participant, _) ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(start = Spacing.gutter, end = Spacing.sm, bottom = Spacing.xs),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(
                        text = stringResource(
                            R.string.voice_watch_screen,
                            participant.displayName,
                        ),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    TextButton(onClick = { watchingPeerId = participant.peerId }) {
                        Text(stringResource(R.string.voice_watch))
                    }
                }
            }
        }
    }

    val watched = watchable.firstOrNull { it.first.peerId == watchingPeerId }

    // The presenter stopped while the viewer was open. Closed from an effect
    // rather than from composition, because writing state while composing is
    // how a recomposition loop starts.
    LaunchedEffect(watched) {
        if (watched == null) watchingPeerId = null
    }

    // Tell the transport who is being watched, for exactly as long as the
    // viewer is open. On the SFU this is what lifts the pause on the share's
    // video, and the dispose is what puts it back: a viewer closed by the
    // back gesture, by the presenter stopping, or by the call ending all pass
    // through here, so there is no way to leave a share flowing to nobody.
    val watchedPeerId = watched?.first?.peerId
    DisposableEffect(watchedPeerId) {
        if (watchedPeerId != null) controller.setWatchingScreen(watchedPeerId, true)
        onDispose {
            if (watchedPeerId != null) controller.setWatchingScreen(watchedPeerId, false)
        }
    }

    if (watched != null) {
        RemoteVideoDialog(
            feed = watched.second,
            name = watched.first.displayName,
            onClose = { watchingPeerId = null },
        )
    }
}
