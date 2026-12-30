package gg.pqp.app.ui

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import androidx.navigation.NavBackStackEntry
import androidx.navigation.NavDestination.Companion.hasRoute
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.toRoute
import gg.pqp.app.R
import gg.pqp.app.bau.CommunityHomeConfigs
import gg.pqp.app.bau.ui.BauScreen
import gg.pqp.app.ui.chat.BauPostTarget
import gg.pqp.app.bau.BauPostRef
import gg.pqp.app.core.Backend
import gg.pqp.app.forward.ForwardOpen
import gg.pqp.app.forward.ForwardSent
import gg.pqp.app.jam.jamSongPlace
import gg.pqp.app.jam.ui.drawn
import gg.pqp.app.forward.ui.ForwardHost
import gg.pqp.app.forward.ui.LocalOpenForward
import gg.pqp.app.forward.ui.rememberOpenForward
import gg.pqp.app.ui.chat.LocalEmojiServerId
import gg.pqp.app.ui.chat.LocalOpenBauPost
import gg.pqp.app.core.Permission
import gg.pqp.app.core.PermissionsSnapshot
import gg.pqp.app.core.RealtimeClient
import gg.pqp.app.core.RealtimeState
import gg.pqp.app.core.SessionPhase
import gg.pqp.app.core.SessionStore
import gg.pqp.app.core.channelBits
import gg.pqp.app.core.hasPermission
import gg.pqp.app.core.serverPermissions
import gg.pqp.app.push.DeepLinkTarget
import gg.pqp.app.core.Landing
import gg.pqp.app.invites.InviteCall
import gg.pqp.app.invites.ui.CallInviteStrip
import gg.pqp.app.onboarding.shouldRunOnboarding
import gg.pqp.app.onboarding.ui.ArrivalBanner
import gg.pqp.app.onboarding.ui.ConfettiBurst
import gg.pqp.app.onboarding.ui.OnboardingFlow
import gg.pqp.app.push.PushController
import gg.pqp.app.push.ChannelPushRoute
import gg.pqp.app.push.channelPushRoute
import gg.pqp.app.push.PostLookup
import gg.pqp.app.forum.forumPost
import gg.pqp.app.push.PushPrompt
import gg.pqp.app.social.SocialRepository
import gg.pqp.app.social.ui.ConversationRoute
import gg.pqp.app.social.ui.HomeScreen
import gg.pqp.app.social.ui.conversationDestination
import gg.pqp.app.social.ui.titleOr
import gg.pqp.app.ui.components.CallBar
import gg.pqp.app.ui.components.ConnectionBanner
import gg.pqp.app.ui.components.ConnectionDoctorDialog
import gg.pqp.app.ui.components.IncomingCallBanner
import gg.pqp.app.ui.components.rememberMicrophoneGate
import gg.pqp.app.ui.screens.AgeGateBlockedScreen
import gg.pqp.app.ui.screens.AgeGateScreen
import gg.pqp.app.ui.screens.ChannelsScreen
import gg.pqp.app.ui.screens.ChatScreen
import gg.pqp.app.ui.components.FailedScreen
import gg.pqp.app.ui.screens.SignInScreen
import gg.pqp.app.ui.screens.YouScreen
import gg.pqp.app.ui.theme.AppLook
import gg.pqp.app.ui.theme.LookFrame
import gg.pqp.app.ui.theme.PqpIcons
import gg.pqp.app.ui.theme.Sizes
import gg.pqp.app.ui.theme.lookTokens
import gg.pqp.app.voice.CallController
import gg.pqp.app.voice.VoiceController
import gg.pqp.app.voice.VoiceStage
import gg.pqp.app.voice.voiceRefusalStringRes
import gg.pqp.app.watch.WatchLiveStore
import gg.pqp.app.watch.WatchPartyHostController
import gg.pqp.app.watch.liveHlsConfig
import gg.pqp.app.watch.mayJoinWatchPartyRoom
import gg.pqp.app.watch.mayManageWatchPartyWithoutASeat
import gg.pqp.app.watch.needsHlsHostAck
import gg.pqp.app.watch.confirmHlsHostAck
import gg.pqp.app.watch.watchPartyHostGate
import gg.pqp.app.watch.ui.WatchChannelPane
import gg.pqp.app.watch.ui.WatchPartyHostControls
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.serialization.Serializable

@Serializable object ServersRoute

/** How long a forward card's jump waits for the channel record before opening anyway. */
private const val CHANNEL_LOOKUP_MS = 1_200L

/** Longer than a title is worth: without the row there is no call to open. */
private const val INVITE_CALL_LOOKUP_MS = 5_000L

@Serializable data class ChannelsRoute(val serverId: String, val serverName: String)

/**
 * A server's Baú. Reached from its channel list, or from a post card or address
 * in chat; the latter carries [focusPostId], which the feed scrolls to.
 */
@Serializable data class BauRoute(
    val serverId: String,
    val serverName: String,
    val focusPostId: String? = null,
)

/**
 * `channelName` defaults because a notification tap knows the channel's id and
 * not its name: the push payload carries ids and a rendered sentence, never a
 * channel record. The name is filled in when it is cheap to look up and left
 * blank when it is not, which `ChatScreen` renders as a placeholder rather than
 * as `#`.
 */
@Serializable data class ChatRoute(
    val channelId: String,
    val channelName: String = "",
    /**
     * The channel's slow mode, so the composer can count down on its own
     * rather than learn the rule from the first refusal. Defaults to off for
     * the same notification-tap reason as the name: a push knows no channel
     * record, and a countdown that is missing is only a refusal away.
     */
    val slowmodeSeconds: Int = 0,
    /**
     * Null for a channel whose server is not known (a notification tap
     * carries only ids). The chat then behaves as a plain member there:
     * nothing is offered that only a moderator could do, and `@` offers no
     * names. It cannot be wrong, only quieter.
     */
    val serverId: String? = null,
    /** A server voice room's text transcript. Media remains opt-in in its header. */
    val isVoiceChannel: Boolean = false,
    /**
     * `channel.type == "watch_party"`, as opposed to an ordinary voice room.
     * Both answer [isVoiceChannel] true, so this is what tells the chat
     * header to draw the watch-party stage — with its idle card and its own
     * "Entrar na call" — rather than the bare HLS pane an ordinary voice
     * room gets (which draws nothing at all while no party is running).
     */
    val isWatchParty: Boolean = false,
    /**
     * A message to land on (a forward card's jump link): the chat loads the
     * page around it, scrolls to it and marks it for a moment. Null opens the
     * newest message like any other chat.
     */
    val focusMessageId: String? = null,
)

@Serializable object YouRoute

/** Conversas phone tabs: Friends is opened from the Conversas header, not a tab. */
@Serializable object FriendsRoute
/**
 * A forum's list. [guidelines] is the channel's topic, which is the forum's
 * "Regras do fórum"; a notification tap that knows only ids leaves it null and
 * the row simply is not drawn.
 */
@Serializable data class ForumRoute(
    val serverId: String,
    val forumId: String,
    val forumName: String = "",
    val serverName: String = "",
    val guidelines: String? = null,
)

/** One post of a forum, full screen. Its channel is the post's own id. */
@Serializable data class ForumPostRoute(
    val serverId: String,
    val forumId: String,
    val postId: String,
    val forumName: String = "",
)

/** "Novo post". [title] fills the field when it comes from an empty search ("Postar …"). */
@Serializable data class ForumComposerRoute(
    val serverId: String,
    val forumId: String,
    val title: String? = null,
    val forumName: String = "",
)

/**
 * A jam channel: its wall, and a song opened out of it ([songId], from a song
 * link). The song is state of the screen, not a route of its own; see
 * `JamScreen`.
 */
@Serializable data class JamRoute(
    val serverId: String,
    val channelId: String,
    val channelName: String = "",
    val serverName: String = "",
    val songId: String? = null,
)

/**
 * A running activity (`docs/APPS.md`): the app's bundle in a sandboxed frame, full screen, onto
 * [sessionId]. [spectate] asks for a place to watch, for an app a phone can only look at.
 */
@Serializable data class ActivityRoute(
    val serverId: String,
    val channelId: String,
    val sessionId: String,
    val appId: String,
    val spectate: Boolean = false,
)

/**
 * Where a channel row goes: a forum to its list, a jam to its wall, anything
 * else to its chat. One function so the channel list, a `#channel` in a Baú
 * post and the arrival banner cannot disagree about it.
 */
internal fun androidx.navigation.NavHostController.openChannel(
    channel: gg.pqp.app.core.Channel,
    serverId: String,
    serverName: String,
) {
    if (channel.isForum) {
        navigate(ForumRoute(serverId, channel.id, channel.name, serverName, channel.topic))
        return
    }
    if (channel.isJam) {
        navigate(JamRoute(serverId, channel.id, channel.name, serverName))
        return
    }
    navigate(
        ChatRoute(
            channel.id,
            channel.name,
            channel.slowmodeSeconds,
            serverId = serverId,
            isVoiceChannel = channel.isVoice,
            isWatchParty = channel.type == "watch_party",
        ),
    )
}

@Composable
fun PqpApp(
    session: SessionStore,
    voice: VoiceController,
    push: PushController,
    calls: CallController,
    watch: WatchLiveStore,
    watchPartyHost: WatchPartyHostController,
) {
    val phase by session.phase.collectAsStateWithLifecycle()

    Surface(
        modifier = Modifier.fillMaxSize(),
        color = MaterialTheme.colorScheme.background,
    ) {
        AnimatedContent(
            targetState = phaseKey(phase),
            transitionSpec = {
                // First run rises into place once, from the gate or the
                // sign-in; everything else is the plain cross-fade it was.
                if (targetState == PhaseKey.Onboarding) {
                    (fadeIn(tween(320)) + slideInVertically(spring(dampingRatio = 0.85f, stiffness = 300f)) { it / 12 })
                        .togetherWith(fadeOut(tween(160)))
                } else {
                    fadeIn() togetherWith fadeOut()
                }
            },
            label = "session-phase",
        ) { key ->
            when (key) {
                PhaseKey.Launching -> Box(Modifier.fillMaxSize())
                PhaseKey.SignedOut -> SignInScreen(session, push)
                PhaseKey.AgeGate -> AgeGateScreen(
                    session = session,
                    arrivedOnInvite = push.pendingTarget.value is DeepLinkTarget.Invite,
                )
                PhaseKey.Onboarding -> OnboardingFlow(session, push)
                PhaseKey.Failed -> {
                    // Kept while the screen fades out: the phase has moved on by then.
                    var failed by remember { mutableStateOf(phase as? SessionPhase.Failed) }
                    (phase as? SessionPhase.Failed)?.let { failed = it }
                    FailedScreen(
                        reason = failed?.reason.orEmpty(),
                        unreachable = failed?.unreachable == true,
                        onRetry = session::restore,
                    )
                    val owner = LocalLifecycleOwner.current
                    LaunchedEffect(session, owner) {
                        owner.repeatOnLifecycle(Lifecycle.State.STARTED) { session.keepAsking() }
                    }
                }
                PhaseKey.Blocked -> AgeGateBlockedScreen()
                PhaseKey.Ready -> SignedInNav(session, voice, push, calls, watch, watchPartyHost)
            }
        }
    }
}

/**
 * `AnimatedContent` keys on equality, and `SessionPhase.Ready` carries the
 * account. Without this projection every profile refresh would be a new target
 * state and cross-fade the whole app.
 */
private enum class PhaseKey { Launching, SignedOut, AgeGate, Onboarding, Ready, Failed, Blocked }

private fun phaseKey(phase: SessionPhase): PhaseKey = when (phase) {
    is SessionPhase.Launching -> PhaseKey.Launching
    is SessionPhase.SignedOut -> PhaseKey.SignedOut
    is SessionPhase.AgeGate -> PhaseKey.AgeGate
    // First run is a phase of its own rather than a dialog over the app: on a
    // phone the wizard is the whole screen, and the app behind it would only
    // be something to mount, load and throw away.
    is SessionPhase.Ready -> if (shouldRunOnboarding(phase.me)) PhaseKey.Onboarding else PhaseKey.Ready
    is SessionPhase.Failed -> PhaseKey.Failed
    is SessionPhase.Blocked -> PhaseKey.Blocked
}

@Composable
private fun SignedInNav(
    session: SessionStore,
    voice: VoiceController,
    push: PushController,
    calls: CallController,
    watch: WatchLiveStore,
    watchPartyHost: WatchPartyHostController,
) {
    val nav = rememberNavController()
    // A Baú post card (or a bare post address) in any chat opens the post here.
    // The server's name rides along when the card knows it; an address alone
    // does not, so the list of servers this phone already holds fills it in.
    val openBauPost = remember(nav, session) {
        { target: BauPostTarget ->
            val name = target.serverName.ifEmpty {
                session.servers.value.firstOrNull { it.id == target.ref.serverId }?.name.orEmpty()
            }
            nav.navigate(BauRoute(target.ref.serverId, name, target.ref.postId))
        }
    }
    val voiceState by voice.state.collectAsStateWithLifecycle()
    val callState by calls.state.collectAsStateWithLifecycle()

    // Encaminhar. A tap on a forward card opens a Baú post or a message on this
    // instance inside the app (anything else goes to a Custom Tab, see
    // `rememberOpenForward`), and the "Ver" on the "Encaminhado" line opens the
    // first place that took it.
    val forwardScope = androidx.compose.runtime.rememberCoroutineScope()
    var forwardNotice by remember { mutableStateOf<String?>(null) }
    val notMember = stringResource(R.string.forward_not_member)
    val servers by session.servers.collectAsStateWithLifecycle()
    val serversLoaded by session.serversLoaded.collectAsStateWithLifecycle()
    // Not in the server a card came from: there is nothing here to open (a channel
    // list that 404s is a dead screen), and the card carries no public page yet, so
    // say so. Judged only once the server list has been answered, and then strictly:
    // an account in no server at all cannot open any card. Before that, try it.
    val canOpen = { serverId: String ->
        !serversLoaded || servers.any { it.id.equals(serverId, ignoreCase = true) }
    }
    val openForward = rememberOpenForward { target ->
        when (target) {
            is ForwardOpen.BauPost ->
                if (canOpen(target.serverId)) {
                    openBauPost(BauPostTarget(BauPostRef(target.serverId, target.postId)))
                } else {
                    forwardNotice = notMember
                }

            is ForwardOpen.Message ->
                if (canOpen(target.serverId)) {
                    forwardScope.launch {
                        // Cancellation-preserving: a sign-out while this is in the air
                        // must not go on to navigate on a host that is gone.
                        // The channel record only fills in the title and the voice flags, so
                        // it gets a short wait: a slow connection opens the chat with a
                        // placeholder title rather than holding the tap.
                        val channel = kotlinx.coroutines.withTimeoutOrNull(CHANNEL_LOOKUP_MS) {
                            gg.pqp.app.core.runSuspendCatching { session.api.channels(target.serverId) }.getOrNull()
                        }?.firstOrNull { it.id == target.channelId }
                        nav.navigate(
                            ChatRoute(
                                target.channelId,
                                channel?.name.orEmpty(),
                                channel?.slowmodeSeconds ?: 0,
                                serverId = target.serverId,
                                isVoiceChannel = channel?.isVoice == true,
                                isWatchParty = channel?.type == "watch_party",
                                focusMessageId = target.messageId,
                            ),
                        )
                    }
                } else {
                    forwardNotice = notMember
                }

            is ForwardOpen.External -> Unit
        }
    }
    val viewForwarded: (ForwardSent) -> Unit = { sent ->
        if (sent.isConversation) {
            nav.navigate(ConversationRoute(sent.channelId, sent.label))
        } else {
            nav.navigate(
                ChatRoute(
                    sent.channelId,
                    sent.label.removePrefix("#"),
                    serverId = sent.serverId,
                ),
            )
        }
    }

    // Asked for on the tap that starts a call, never before. The gate lives
    // here rather than in the conversation screen so that answering a ring and
    // placing a call go through one piece of code.
    val micDenied = stringResource(R.string.voice_mic_denied)
    val context = androidx.compose.ui.platform.LocalContext.current
    val withMicrophone = rememberMicrophoneGate(
        onDenied = {
            android.widget.Toast.makeText(context, micDenied, android.widget.Toast.LENGTH_LONG).show()
        },
    )

    // A story's "Entrar na call": join the room through the same microphone
    // gate as every other join, and open its channel so the call has a place.
    val joinStoryCall: (String, String, String) -> Unit = { serverId, channelId, channelName ->
        withMicrophone { voice.join(channelId, channelName) }
        nav.navigate(ChatRoute(channelId, channelName, serverId = serverId, isVoiceChannel = true))
    }

    // The server's answer to a join or a screen share, and a moderator's
    // notice, shown from here rather than from any one screen. A join starts
    // from a chat screen, a share from the call bar, and the person may have
    // navigated on by the time the answer lands; a collector that lives on the
    // channel list was out of composition for every one of those. A toast,
    // like the microphone refusal above, because there is no scaffold at this
    // level to host a snackbar. The frame's own sentence is shown verbatim for
    // a notice: the server already wrote and translated it.
    //
    // Which SENTENCE a refusal gets is `voiceRefusalStringRes`'s call, not
    // this composable's: a watch party's own room fails the way a stream
    // fails ("could not connect to the stream"), never the way a call does
    // ("the voice server", "this call"), because a broadcast is not one. Fed
    // by whether the room this refusal came from is currently hosting or
    // being watched as a party -- `WatchLiveStore.parties` keyed by the
    // refusal's own `voiceState.channelId`, not by the screen on top, since
    // this toast is shown above the whole nav graph and may outlive the
    // screen that started the join.
    val parties by watch.parties.collectAsStateWithLifecycle()
    val inWatchPartyRefusalContext = voiceState.channelId?.let(parties::containsKey) == true
    val refusalText = voiceState.refusal?.let {
        stringResource(voiceRefusalStringRes(it, inWatchPartyRefusalContext))
    }
    // One sentence per failure class, and the four SFU ones are not
    // interchangeable: a refused token, a room the server says is peer-to-peer,
    // a media box nothing can reach and a handshake that ran out of time have
    // different causes and different next steps. They shared one string until
    // `SfuFailureKind` split them, which made every report of "voice does not
    // work on Android" unactionable.
    LaunchedEffect(voiceState.refusal) {
        val text = refusalText ?: return@LaunchedEffect
        android.widget.Toast.makeText(context, text, android.widget.Toast.LENGTH_LONG).show()
        voice.dismissRefusal()
    }
    LaunchedEffect(voiceState.notice) {
        val notice = voiceState.notice ?: return@LaunchedEffect
        android.widget.Toast.makeText(context, notice, android.widget.Toast.LENGTH_LONG).show()
        voice.dismissNotice()
    }

    // A watch-party hosting action (Criar, Ir ao vivo, Encerrar) that did not
    // land clean. Read here, above the per-channel UI, rather than inside
    // `WatchPartyHostControls`: an Encerrar failure is reported AFTER
    // `voice.leave()` has already dropped `canStartWatchParty`, which is
    // what unmounts that composable, so an inline message there would never
    // be seen. Same toast pattern as the two effects above.
    val hostState by watchPartyHost.state.collectAsStateWithLifecycle()
    LaunchedEffect(hostState.error) {
        val message = hostState.error ?: return@LaunchedEffect
        android.widget.Toast.makeText(context, message, android.widget.Toast.LENGTH_LONG).show()
        watchPartyHost.dismissError()
    }

    // A public jam song the phone has no screen for (a standalone public jam, a channel of a server this account is not in)
    // opens on the web, in a Custom Tab: a signed-in browser reads `/app/jam/<id>`, which is what the web's own push opens.
    val openWeb: (String) -> Unit = remember(context) {
        { url: String ->
            try {
                androidx.browser.customtabs.CustomTabsIntent.Builder().setShowTitle(true).build()
                    .launchUrl(context, android.net.Uri.parse(url))
            } catch (_: android.content.ActivityNotFoundException) {
                // No browser on the phone: there is nowhere else to send it.
            }
        }
    }

    // The take notices: a card above the screen for a part that waits for this person's answer (or "tua parte entrou"),
    // in the flow so it never covers a control, and held back while a song or the studio is open.
    val jamNotices = remember(session) { gg.pqp.app.jam.JamNoticeStore.of(session) }
    // Coming back to the app asks for what was never answered (the flag) and reads the waiting lists again.
    androidx.lifecycle.compose.LifecycleStartEffect(jamNotices) {
        jamNotices.onForeground()
        onStopOrDispose { }
    }
    val jamNoticeState by jamNotices.state.collectAsStateWithLifecycle()
    val jamNoticeHolds by jamNotices.holds.collectAsStateWithLifecycle()
    val jamNoticeShowing = jamNoticeState.drawn(jamNoticeHolds).let { it.toast || it.card != null }
    val noticeScope = androidx.compose.runtime.rememberCoroutineScope()

    // The call an invite opened, offered on that channel's own screen until
    // they are in it or put the strip away (`CallInviteStrip`). Saved, so a
    // rotation does not lose who invited them where.
    var inviteCallId by rememberSaveable { mutableStateOf<String?>(null) }
    // The server's name when first run is what brought them in, else null.
    var inviteCallJoined by rememberSaveable { mutableStateOf<String?>(null) }
    var inviteCallConfetti by remember { mutableStateOf(false) }
    // In the call: the offer is spent, so hanging up later does not bring it back.
    LaunchedEffect(voiceState.channelId, voiceState.stage, inviteCallId) {
        if (voiceState.stage == VoiceStage.Connected && voiceState.channelId == inviteCallId) {
            inviteCallId = null
        }
    }

    // A tapped notification, routed only once the app is signed in and has a
    // NavController. Anything tapped earlier waited on the controller.
    //
    // KEYED ON `Unit`, NOT ON THE TARGET, and that is not a style choice. Keyed
    // on the target, `consumeTarget()` changes the key mid-effect and cancels
    // the coroutine that is still resolving the channel's name, and because
    // `runCatching` catches `CancellationException` like any other throwable,
    // the cancellation is swallowed and the navigation completes with an empty
    // name instead of failing. That produced a chat screen titled
    // "Conversation" for a channel called #general, which is the kind of bug
    // that looks like a missing lookup and is actually a cancelled one.
    LaunchedEffect(Unit) {
        push.pendingTarget.filterNotNull().collect { target ->
            push.consumeTarget()
            navigateToPush(
                nav,
                session,
                target,
                context,
                notify = { forwardNotice = it },
                openWeb = openWeb,
                onInviteCall = { channelId ->
                    inviteCallJoined = null
                    inviteCallId = channelId
                },
            )
        }
    }

    // A server this account lost while the app was open (a kick, a ban, a delete). The list has
    // already dropped it; every screen inside it leaves too, because the API refuses every read and
    // send there and what is left would be a dead screen. Then the reason, once, as the web does.
    LaunchedEffect(Unit) {
        // A state, not an event: what arrived while nothing was collecting is still here, and is
        // acknowledged only once it has been dealt with.
        session.serverGone.collect { pending ->
            if (pending.isEmpty()) return@collect
            for (gone in pending) {
                while (nav.currentBackStackEntry?.serverIdOrNull().equals(gone.serverId, ignoreCase = true)) {
                    if (!nav.popBackStack()) break
                }
                if (!gone.quiet) {
                    forwardNotice = context.getString(
                        when (gone.reason) {
                            gg.pqp.app.core.ServerRemovedReason.Kicked -> R.string.server_removed_kicked
                            gg.pqp.app.core.ServerRemovedReason.Banned -> R.string.server_removed_banned
                            gg.pqp.app.core.ServerRemovedReason.Deleted -> R.string.server_removed_deleted
                        },
                        gone.serverName,
                    )
                }
            }
            session.acknowledgeGone(pending)
        }
    }

    // A `pqp://` link that went nowhere, in the server's own words. A dialog
    // rather than a banner: somebody who followed a link is waiting for an
    // answer, and "nothing happened" is the one answer that reads as a broken
    // app.
    val linkError by session.linkError.collectAsStateWithLifecycle()
    linkError?.let { message ->
        AlertDialog(
            onDismissRequest = session::clearLinkError,
            title = { Text(stringResource(R.string.invite_failed_title)) },
            text = { Text(message.ifBlank { stringResource(R.string.error_generic) }) },
            confirmButton = {
                TextButton(onClick = session::clearLinkError) {
                    Text(stringResource(R.string.ok))
                }
            },
        )
    }

    // Notifications are on by default; on Android 13+ this is the one-time
    // explainer that precedes the system permission dialog.
    PushPrompt(push)

    // Where first run handed over: open that room, and greet the person in it.
    // Consumed once, so a later recomposition cannot navigate a second time.
    var arrival by remember { mutableStateOf<Landing?>(null) }
    LaunchedEffect(Unit) {
        session.landing.filterNotNull().collect { landing ->
            session.consumeLanding()
            nav.navigate(ChannelsRoute(landing.serverId, landing.serverName))
            val inCall = openInviteCall(nav, session, landing.serverId, landing.serverName, landing.callChannelId) {
                inviteCallJoined = landing.serverName
                inviteCallId = it
                inviteCallConfetti = true
            }
            // The strip on the call's own screen is the greeting there.
            if (!inCall) arrival = landing
        }
    }

    // The live connection, app-wide. It used to be a strip inside the chat
    // screen only, so somebody stuck on the home screen saw nothing, and
    // somebody in a chat saw "Something went wrong" with no way out.
    val connection by session.realtime.state.collectAsStateWithLifecycle()
    val refusals by session.realtime.unauthorizedStreak.collectAsStateWithLifecycle()
    val connectionBannerShowing = connection == RealtimeState.Connecting ||
        connection == RealtimeState.Reconnecting ||
        connection == RealtimeState.Refused
    var checkingConnection by remember { mutableStateOf(false) }
    if (checkingConnection) {
        ConnectionDoctorDialog(
            session = session,
            onDismiss = { checkingConnection = false },
            onSignInAgain = {
                checkingConnection = false
                session.signOut()
            },
        )
    }

    // With no call bar above it, the ringing card is the first thing on the
    // screen and stands under the clock. The new look only: today's draws it
    // behind the status bar, and stays as it is.
    val ringHoldsStatusBar = lookTokens.look == AppLook.Pqp && callState.isRinging && !voiceState.isActive

    val onSettingsScreen = nav.currentBackStackEntryAsState().value
        ?.destination?.hasRoute<YouRoute>() == true

    Column(Modifier.fillMaxSize()) {
        // The call bar belongs to the process, not to the screen that started
        // the call, so it lives above the NavHost rather than inside any one
        // destination. It carries the status-bar inset itself while it is
        // showing, and the content below then stops adding that inset a second
        // time. The connection banner sits under it and carries the inset only
        // when the call bar is not there to.
        LookFrame {
            CallBar(
                voiceState,
                voice,
                // The strip's own ground runs up behind the status bar.
                Modifier.background(lookBarGround()).statusBarsPadding(),
                call = callState.outgoing,
                // The same screen the profile button opens, pushed on top of
                // whatever is showing. This bar sits above the NavHost, so the
                // call is untouched and back returns to it.
                // Not offered on that screen itself, where it would do nothing.
                onOpenSettings = if (onSettingsScreen) {
                    null
                } else {
                    { nav.navigate(YouRoute) { launchSingleTop = true } }
                },
            )

            // Above the NavHost and below the call bar: a ring is not part of any
            // screen, and it must not be hidden by the one that happens to be open.
            IncomingCallBanner(
                callState,
                calls,
                Modifier.background(lookBarGround()).then(if (ringHoldsStatusBar) Modifier.statusBarsPadding() else Modifier),
            )
            ConnectionBanner(
                state = connection,
                refusedRepeatedly = RealtimeClient.refusedForGood(refusals),
                onRetry = session.realtime::retryNow,
                onCheck = { checkingConnection = true },
                onSignInAgain = session::signOut,
                modifier = if (voiceState.isActive || ringHoldsStatusBar) Modifier else Modifier.background(lookBarGround()).statusBarsPadding(),
            )
        }
        gg.pqp.app.jam.ui.JamNoticeHost(
            store = jamNotices,
            topInset = !voiceState.isActive && !connectionBannerShowing && !ringHoldsStatusBar,
            onOpenSong = { songId ->
                noticeScope.launch {
                    openJamSongById(nav, session, songId, context, notify = { forwardNotice = it }, openWeb = openWeb)
                }
            },
        )

        Box(
            modifier = Modifier
                .weight(1f)
                .then(
                    if (voiceState.isActive || connectionBannerShowing || jamNoticeShowing || ringHoldsStatusBar) {
                        Modifier.consumeWindowInsets(WindowInsets.statusBars)
                    } else {
                        Modifier
                    },
                ),
        ) {
            // Default transitions are left alone deliberately: Navigation
            // Compose's are the platform's, they cooperate with the predictive
            // back gesture the manifest opts into, and a bespoke slide would
            // break that cooperation.
            CompositionLocalProvider(
                LocalOpenBauPost provides openBauPost,
                LocalOpenForward provides openForward,
            ) {
            ForwardHost(
                session = session,
                onView = viewForwarded,
                notice = forwardNotice,
                onNoticeShown = { forwardNotice = null },
            ) {
            NavHost(navController = nav, startDestination = ServersRoute) {
                composable<ServersRoute> {
                    // The start destination is the three-tab home (servers,
                    // messages, friends) rather than the server list alone.
                    // The route keeps its name so nothing else that addresses
                    // it has to change.
                    HomeScreen(
                        session = session,
                        onOpenServer = { server ->
                            nav.navigate(ChannelsRoute(server.id, server.name))
                        },
                        onOpenConversation = { route -> nav.navigate(route) },
                        onOpenProfile = { nav.navigate(YouRoute) },
                        onOpenFriends = { nav.navigate(FriendsRoute) },
                        onJoinStoryCall = joinStoryCall,
                    )
                }
                conversationDestination(
                    session = session,
                    onBack = nav::popBackStack,
                    onCall = { channelId, title ->
                        withMicrophone { calls.place(channelId, title) }
                    },
                )
                composable<ChannelsRoute> { entry ->
                    val route = entry.toRoute<ChannelsRoute>()
                    LookFrame {
                        ChannelsScreen(
                            session = session,
                            voice = voice,
                            watch = watch,
                            serverId = route.serverId,
                            serverName = route.serverName,
                            onBack = nav::popBackStack,
                            onOpenChannel = { channel ->
                                nav.openChannel(channel, route.serverId, route.serverName)
                            },
                            onOpenBau = {
                                nav.navigate(BauRoute(route.serverId, route.serverName))
                            },
                            onJoinStoryCall = joinStoryCall,
                        )
                    }
                }
                composable<BauRoute> { entry ->
                    val route = entry.toRoute<BauRoute>()
                    BauScreen(
                        session = session,
                        serverId = route.serverId,
                        serverName = route.serverName,
                        focusPostId = route.focusPostId,
                        onBack = nav::popBackStack,
                        callActive = voiceState.isActive || callState.outgoing != null,
                        // A `#channel` in a post opens that channel, the same way
                        // the channel list does.
                        onOpenChannel = { channel ->
                            nav.openChannel(channel, route.serverId, route.serverName)
                        },
                    )
                }
                composable<ForumRoute> { entry ->
                    val route = entry.toRoute<ForumRoute>()
                    CompositionLocalProvider(LocalEmojiServerId provides route.serverId) {
                    gg.pqp.app.forum.ui.ForumScreen(
                        session = session,
                        serverId = route.serverId,
                        serverName = route.serverName.ifEmpty {
                            session.servers.value.firstOrNull { it.id == route.serverId }?.name.orEmpty()
                        },
                        forumId = route.forumId,
                        forumName = route.forumName,
                        guidelines = route.guidelines,
                        onBack = nav::popBackStack,
                        onOpenPost = { post ->
                            nav.navigate(ForumPostRoute(route.serverId, route.forumId, post.id, route.forumName))
                        },
                        onCompose = { title ->
                            nav.navigate(ForumComposerRoute(route.serverId, route.forumId, title, route.forumName))
                        },
                    )
                    }
                }
                composable<JamRoute> { entry ->
                    val route = entry.toRoute<JamRoute>()
                    gg.pqp.app.jam.ui.JamScreen(
                        session = session,
                        serverId = route.serverId,
                        serverName = route.serverName.ifEmpty {
                            session.servers.value.firstOrNull { it.id == route.serverId }?.name.orEmpty()
                        },
                        channelId = route.channelId,
                        channelName = route.channelName,
                        initialSongId = route.songId,
                        onBack = nav::popBackStack,
                    )
                }
                composable<ActivityRoute> { entry ->
                    val route = entry.toRoute<ActivityRoute>()
                    gg.pqp.app.activities.ui.ActivityScreen(
                        session = session,
                        serverId = route.serverId,
                        channelId = route.channelId,
                        sessionId = route.sessionId,
                        appId = route.appId,
                        startAsSpectator = route.spectate,
                        onBack = nav::popBackStack,
                    )
                }
                composable<ForumPostRoute> { entry ->
                    val route = entry.toRoute<ForumPostRoute>()
                    CompositionLocalProvider(LocalEmojiServerId provides route.serverId) {
                        gg.pqp.app.forum.ui.ForumPostScreen(
                            session = session,
                            serverId = route.serverId,
                            forumId = route.forumId,
                            forumName = route.forumName,
                            postId = route.postId,
                            onBack = nav::popBackStack,
                        )
                    }
                }
                composable<ForumComposerRoute> { entry ->
                    val route = entry.toRoute<ForumComposerRoute>()
                    val forumName = route.forumName
                    gg.pqp.app.forum.ui.ForumComposerScreen(
                        session = session,
                        serverId = route.serverId,
                        forumId = route.forumId,
                        initialTitle = route.title,
                        onClose = nav::popBackStack,
                        onOpenPost = { post ->
                            nav.navigate(ForumPostRoute(route.serverId, route.forumId, post.id, forumName))
                        },
                        onPublished = { post ->
                            // The new post takes the composer's place, so back
                            // from it lands on the list, not on an empty form.
                            nav.navigate(ForumPostRoute(route.serverId, route.forumId, post.id, forumName)) {
                                popUpTo<ForumComposerRoute> { inclusive = true }
                            }
                        },
                    )
                }
                composable<ChatRoute> { entry ->
                    val route = entry.toRoute<ChatRoute>()
                    val appContext = androidx.compose.ui.platform.LocalContext.current.applicationContext
                    val conversasConfig by gg.pqp.app.social.ConversasHome.of(appContext)
                        .config.collectAsStateWithLifecycle()
                    val messageScope = androidx.compose.runtime.rememberCoroutineScope()

                    // The channel list now shows unread per channel, so
                    // opening one has to move the read cursor, the way a
                    // conversation already does (`SocialNav`): on the way in,
                    // and on the way out, because the server sends no
                    // `channel-activity` to the socket viewing the channel.
                    if (route.serverId != null) {
                        val social = gg.pqp.app.social.SocialRepository.of(session)
                        androidx.compose.runtime.DisposableEffect(route.channelId) {
                            social.markRead(route.channelId)
                            onDispose {
                                social.markRead(route.channelId)
                                // The server list reads this server's unread again when it comes back.
                                route.serverId?.let { gg.pqp.app.unread.ServerUnreadStore.of(session).markStale(it) }
                            }
                        }
                    }

                    // Offered only while this room is not already the call.
                    // Once joining or connected, the call bar above the
                    // NavHost owns every voice control, and a second `join`
                    // mid-connect would tear the session down and rebuild it.
                    val inThisRoom = voiceState.channelId == route.channelId && voiceState.isActive
                    // AND ONLY TO SOMEBODY WHO MAY HAVE A SEAT.
                    //
                    // `Channel.isVoice` answers true for `watch_party` as well
                    // as `voice`, so a blanket join button would be offered to
                    // a watch party's audience: five hundred people invited
                    // onto the media box for something the pane right below
                    // them plays for free. Watching is already the whole offer
                    // on this screen, and it is one tap and no seat, so a
                    // viewer who is not shown this loses nothing and is not
                    // sent anywhere else.
                    //
                    // The rule is the one the server refuses the join with,
                    // and it answers TRUE for a channel with no active party,
                    // so an ordinary voice room is untouched. See
                    // `WatchPartySeat.kt`.
                    val seats by watch.seats.collectAsStateWithLifecycle()
                    val parties by watch.parties.collectAsStateWithLifecycle()
                    val activeParty = parties[route.channelId]
                    // `welcome.canStream` in this channel, already resolved by
                    // the server to START_WATCH_PARTY for a `watch_party`
                    // channel type (`SpeakRule.kt`), and only known once this
                    // phone has actually joined the channel's own room -- see
                    // `WatchPartyHostGate.kt`'s doc for why that is the honest
                    // answer rather than a gap.
                    val canStartWatchParty = inThisRoom && voiceState.screenShareSupported
                    val maySit = mayJoinWatchPartyRoom(
                        canStartWatchParty = canStartWatchParty,
                        party = seats[route.channelId],
                    )
                    val offersInvitedCall = inviteCallId == route.channelId &&
                        route.isVoiceChannel && !route.isWatchParty && !inThisRoom
                    val onJoinVoice: () -> Unit = {
                        withMicrophone { voice.join(route.channelId, route.channelName) }
                    }

                    // Watch party hosting. `serverId` is null only for a
                    // notification tap that has not resolved a channel record
                    // yet, in which case there is nothing to host onto and
                    // this reads as "off", same direction every other gate
                    // here defaults to.
                    var liveHlsEnabled by remember(route.serverId) { mutableStateOf(false) }
                    var lowLatencyAvailable by remember(route.serverId) { mutableStateOf(false) }
                    var permissions by remember(route.serverId) { mutableStateOf(PermissionsSnapshot()) }
                    LaunchedEffect(route.serverId, route.isWatchParty) {
                        val serverId = route.serverId
                        if (!route.isWatchParty || serverId == null) return@LaunchedEffect
                        // Two independent GETs, run concurrently rather than
                        // one after the other: neither reads the other's
                        // answer, and awaiting them in sequence would make
                        // landing on a watch_party channel wait for both
                        // round trips added together for no reason.
                        coroutineScope {
                            val configDeferred = async {
                                runCatching { session.api.liveHlsConfig(serverId) }.getOrNull()
                            }
                            val permissionsDeferred = async {
                                runCatching { session.api.serverPermissions(serverId) }.getOrNull()
                            }
                            val config = configDeferred.await()
                            liveHlsEnabled = config?.enabled == true
                            lowLatencyAvailable = config?.lowLatency?.available == true
                            permissions = permissionsDeferred.await() ?: PermissionsSnapshot()
                        }
                    }
                    // A watch party is a broadcast, not a call: setting one
                    // up -- seeing "Criar watch party" with nothing running,
                    // or "Ir ao vivo" on a party this account already hosts
                    // -- must never require a voice-room join first
                    // (`docs/WATCH_PARTY.md` "A watch party has no voice by
                    // default"). `mayManageWatchPartyWithoutASeat` is that
                    // seatless path, fed by `Permission.START_WATCH_PARTY`
                    // (`gg.pqp.app.core.Permissions.kt`) and by [activeParty]
                    // 's own server-resolved `viewerRole`; it never widens
                    // `maySit` above, which still reads the bare
                    // `canStartWatchParty` unchanged -- holding the bit, or
                    // being this party's host, is not by itself a seat in
                    // the room.
                    val mayStartWatchParty = route.isWatchParty &&
                        hasPermission(permissions.channelBits(route.channelId), Permission.START_WATCH_PARTY)
                    val hostGate = watchPartyHostGate(
                        isWatchPartyChannel = route.isWatchParty,
                        serverWatchPartyEnabled = liveHlsEnabled,
                        canStartWatchParty = canStartWatchParty ||
                            mayManageWatchPartyWithoutASeat(mayStartWatchParty, activeParty),
                        party = activeParty,
                    )
                    // `hostState` itself is collected once, above, at
                    // `SignedInNav` level -- see the toast effect there.

                    // Activities (docs/APPS.md): a text or voice channel of a server whose config says they are on.
                    // A watch party, a forum, a jam and every conversation answer null and draw nothing.
                    val activityChannel = gg.pqp.app.activities.ui.rememberActivityChannel(
                        session = session,
                        serverId = route.serverId,
                        channelId = route.channelId,
                        channelType = when {
                            route.isWatchParty -> "watch_party"
                            route.isVoiceChannel -> "voice"
                            else -> "text"
                        },
                    )
                    val openActivity: (gg.pqp.app.activities.ui.ActivityOpen) -> Unit = { open ->
                        route.serverId?.let { serverId ->
                            nav.navigate(ActivityRoute(serverId, route.channelId, open.sessionId, open.appId, open.spectate))
                        }
                    }

                    // The server's custom emoji draw in its messages; a conversation (no server) shows `:name:`.
                    CompositionLocalProvider(LocalEmojiServerId provides route.serverId) {
                    ChatScreen(
                        session = session,
                        channelId = route.channelId,
                        channelName = route.channelName,
                        slowmodeSeconds = route.slowmodeSeconds,
                        onBack = nav::popBackStack,
                        serverId = route.serverId,
                        focusMessageId = route.focusMessageId,
                        onMessageAuthor = if (conversasConfig.home && route.serverId != null) {
                            { authorId ->
                                messageScope.launch {
                                    val social = SocialRepository.of(session)
                                    social.openConversation(listOf(authorId))
                                        .onSuccess {
                                            nav.navigate(ConversationRoute(it.channelId, it.titleOr("")))
                                        }
                                        .onFailure {
                                            // The server's own sentence (a privacy
                                            // setting or a block read the same).
                                            social.clearError()
                                            val text = (it as? gg.pqp.app.core.ApiException)?.serverMessage
                                                ?: it.message.orEmpty()
                                            if (text.isNotBlank()) {
                                                android.widget.Toast
                                                    .makeText(appContext, text, android.widget.Toast.LENGTH_LONG)
                                                    .show()
                                            }
                                        }
                                }
                            }
                        } else {
                            null
                        },
                        // The watch party, above the transcript, for anybody
                        // who may see the channel. A `watch_party` channel
                        // gets the full stage — a card even while nothing is
                        // live, and "Entrar na call" on the stage itself
                        // rather than only in the app bar. An ordinary voice
                        // channel gets the bare pane, which draws nothing at
                        // all unless the server says a stream is live (it
                        // never will, off `watch_party`) and is therefore
                        // untouched.
                        header = {
                            // Activities: the strip of a live one (and the first-run hint) above the transcript.
                            gg.pqp.app.activities.ui.ActivityChannelHeader(
                                session = session,
                                state = activityChannel,
                                onOpen = openActivity,
                            )
                            if (offersInvitedCall) {
                                val rooms by voice.rooms.rooms.collectAsStateWithLifecycle()
                                CallInviteStrip(
                                    people = InviteCall.people(
                                        rooms[route.channelId],
                                        (session.phase.value as? SessionPhase.Ready)?.me?.id,
                                    ),
                                    joinedServer = inviteCallJoined,
                                    onJoin = onJoinVoice,
                                    onDismiss = { inviteCallId = null },
                                )
                            }
                            if (route.isVoiceChannel) {
                                WatchChannelPane(
                                    session = session,
                                    store = watch,
                                    channelId = route.channelId,
                                    isWatchPartyChannel = route.isWatchParty,
                                    canJoinCall = route.isWatchParty && !inThisRoom && maySit,
                                    onJoinCall = onJoinVoice,
                                    hostControls = if (route.isWatchParty &&
                                        (hostGate.canCreate || hostGate.canManage)
                                    ) {
                                        {
                                            WatchPartyHostControls(
                                                gate = hostGate,
                                                party = activeParty,
                                                hostState = hostState,
                                                lowLatencyAvailable = lowLatencyAvailable,
                                                selfMuted = voiceState.muted,
                                                sharingScreen = voiceState.sharingScreen,
                                                checkNeedsAck = {
                                                    val serverId = route.serverId
                                                    if (serverId == null) {
                                                        false
                                                    } else {
                                                        // FAIL CLOSED: a lookup that could not be
                                                        // answered must not be read as "already
                                                        // acknowledged". Showing the disclosure one
                                                        // extra time costs a tap; skipping it costs
                                                        // the one thing it exists to guarantee (a
                                                        // Farol finding on the first cut, which
                                                        // defaulted to `false` here).
                                                        runCatching { session.api.needsHlsHostAck(serverId) }
                                                            .getOrDefault(true)
                                                    }
                                                },
                                                confirmAck = {
                                                    // No `runCatching` here: a failure must reach
                                                    // the caller (`HostAckDialog`'s `onConfirm` in
                                                    // `WatchPartyHostPanel.kt`), which keeps the
                                                    // sheet open rather than silently starting the
                                                    // capture without a saved ack (another Farol
                                                    // finding on the first cut).
                                                    val serverId = route.serverId
                                                        ?: error("no server to acknowledge for")
                                                    session.api.confirmHlsHostAck(serverId)
                                                },
                                                onCreate = { name ->
                                                    watchPartyHost.create(route.channelId, name)
                                                },
                                                onGoLive = { lowLatency, consent ->
                                                    val id = activeParty?.id
                                                    if (id != null) {
                                                        withMicrophone {
                                                            watchPartyHost.goLive(
                                                                channelId = route.channelId,
                                                                channelName = route.channelName,
                                                                partyId = id,
                                                                lowLatency = lowLatency,
                                                                consent = consent,
                                                            )
                                                        }
                                                    }
                                                },
                                                onRetryShare = { consent ->
                                                    withMicrophone { watchPartyHost.retryShare(consent) }
                                                },
                                                onEnd = {
                                                    activeParty?.id?.let(watchPartyHost::end)
                                                },
                                                onUnmute = { voice.setMuted(false) },
                                            )
                                        }
                                    } else {
                                        null
                                    },
                                )
                            }
                        },
                        actions = {
                            gg.pqp.app.activities.ui.ActivityChannelAction(
                                session = session,
                                state = activityChannel,
                                onOpen = openActivity,
                            )
                            // Seguir: what this text channel follows. Absent for a
                            // voice room, a conversation, and anybody who may not
                            // manage the channel or whose channel follows nothing.
                            val followServerId = route.serverId
                            if (followServerId != null && !route.isVoiceChannel) {
                                gg.pqp.app.follow.ui.ChannelFollowsAction(
                                    session = session,
                                    serverId = followServerId,
                                    channelId = route.channelId,
                                )
                            }
                            // A watch party's join lives on the stage now (see
                            // above); the app bar icon stays only for an
                            // ordinary voice room, which has no stage to put
                            // it on. Not while the invited call's strip is up:
                            // that has the one join, with the faces.
                            if (route.isVoiceChannel && !route.isWatchParty && !inThisRoom && maySit && !offersInvitedCall) {
                                IconButton(
                                    onClick = onJoinVoice,
                                    modifier = Modifier.testTag("chat.joinVoice"),
                                ) {
                                    Icon(
                                        PqpIcons.Call,
                                        contentDescription = stringResource(R.string.voice_join),
                                        modifier = Modifier.size(Sizes.iconAction),
                                    )
                                }
                            }
                        },
                    )
                    }
                }
                composable<YouRoute> {
                    YouScreen(session = session, onBack = { nav.popBackStack() })
                }
                composable<FriendsRoute> {
                    val social = SocialRepository.of(session)
                    val emptyTitle = stringResource(R.string.dms_empty_conversation)
                    LookFrame {
                        gg.pqp.app.social.ui.FriendsScreen(
                            social = social,
                            api = session.api,
                            onOpenConversation = { conversation ->
                                nav.navigate(ConversationRoute(conversation.channelId, conversation.titleOr(emptyTitle)))
                            },
                            onBack = { nav.popBackStack() },
                        )
                    }
                }
            }
            }
            }

            if (inviteCallConfetti) {
                ConfettiBurst(originY = 0.32f, seed = 11)
            }

            arrival?.let { landing ->
                ArrivalBanner(
                    session = session,
                    landing = landing,
                    onOpenChannel = { channel ->
                        arrival = null
                        nav.openChannel(channel, landing.serverId, landing.serverName)
                    },
                    onDismiss = { arrival = null },
                )
            }
        }
    }
}

/**
 * What shows behind the status bar above the call strip: the page in today's
 * look, as it always was, and the strip's own green in the new one.
 */
@Composable
private fun lookBarGround(): Color = if (lookTokens.look == AppLook.Pqp) {
    MaterialTheme.colorScheme.surfaceContainerLowest
} else {
    Color.Transparent
}

/** The two yeses the Baú row needs (see `ChannelsScreen`), asked for a push tap. */
/**
 * The server a destination belongs to, or null for one that is not inside any (the home tabs, the
 * account screen, a conversation, a chat that was opened from a notification with no server).
 */
private fun NavBackStackEntry.serverIdOrNull(): String? = when {
    destination.hasRoute<ChannelsRoute>() -> toRoute<ChannelsRoute>().serverId
    destination.hasRoute<BauRoute>() -> toRoute<BauRoute>().serverId
    destination.hasRoute<ForumRoute>() -> toRoute<ForumRoute>().serverId
    destination.hasRoute<JamRoute>() -> toRoute<JamRoute>().serverId
    destination.hasRoute<ActivityRoute>() -> toRoute<ActivityRoute>().serverId
    destination.hasRoute<ForumPostRoute>() -> toRoute<ForumPostRoute>().serverId
    destination.hasRoute<ForumComposerRoute>() -> toRoute<ForumComposerRoute>().serverId
    destination.hasRoute<ChatRoute>() -> toRoute<ChatRoute>().serverId
    else -> null
}

internal suspend fun bauIsOn(session: SessionStore, serverId: String): Boolean {
    if (!CommunityHomeConfigs.resolve(session.api).enabled) {
        return false
    }
    return session.servers.value.firstOrNull { it.id == serverId }?.communityHomeEnabled == true
}

/**
 * Land a notification tap on the thing it is about.
 *
 * THE ROUTE COMES OUT OF THE PUSH, NOT OUT OF APP STATE. `DeepLink.target`
 * parsed `/app/server/<sid>/channel/<cid>` into both ids without consulting
 * anything the app happens to have loaded, which is what makes a tap on a
 * notification from a server this session has never opened land correctly.
 * Names are the only thing looked up, they are cosmetic, and a miss leaves a
 * placeholder rather than a dead end.
 *
 * A server target opens the channel list; a channel target pushes the chat on
 * top of it, so back goes where a person expects rather than to the server
 * list. An invite has nowhere to go on this client yet.
 */
private suspend fun navigateToPush(
    nav: androidx.navigation.NavHostController,
    session: SessionStore,
    target: DeepLinkTarget,
    context: android.content.Context,
    /** A line to say once (a song that is gone). */
    notify: (String) -> Unit = {},
    /** Open an address in the browser (a public song the phone has no screen for). */
    openWeb: (String) -> Unit = {},
    /** An invite made in a call opened that call's screen: the channel's id. */
    onInviteCall: (String) -> Unit = {},
) {
    fun serverName(id: String): String =
        session.servers.value.firstOrNull { it.id == id }?.name.orEmpty()

    when (target) {
        is DeepLinkTarget.Channel -> {
            nav.navigate(ChannelsRoute(target.serverId, serverName(target.serverId)))
            // The row, not just its name. `isVoiceChannel` is what mounts the
            // watch party pane, and a tap on a notification about a live party
            // is exactly the way somebody arrives at one: landing there with no
            // player would be the one route where the feature is missing.
            val channels = runCatching { session.api.channels(target.serverId) }.getOrNull()
            val channel = channels?.firstOrNull { it.id == target.channelId }
            // A forum opens its list. An id that is not in the list is a
            // thread or a forum POST (a reply or a mention in one), and only
            // the server knows which: a post opens on the forum with the post
            // on top, so back goes to the list; a thread opens its chat as it
            // always did. A type this build cannot draw stays on the list.
            val route = channelPushRoute(channel, channels) {
                try {
                    PostLookup.Post(session.api.forumPost(target.channelId).post.forumId)
                } catch (e: kotlinx.coroutines.CancellationException) {
                    throw e
                } catch (e: gg.pqp.app.core.ApiException) {
                    if (e.status == 404) PostLookup.NotAPost else PostLookup.Failed
                } catch (e: Exception) {
                    PostLookup.Failed
                }
            }
            when (route) {
                ChannelPushRoute.Stay -> return
                ChannelPushRoute.Forum -> nav.openChannel(channel!!, target.serverId, serverName(target.serverId))
                is ChannelPushRoute.Post -> {
                    val forum = channels?.firstOrNull { it.id == route.forumId }
                    nav.navigate(
                        ForumRoute(target.serverId, route.forumId, route.forumName, serverName(target.serverId), forum?.topic),
                    )
                    nav.navigate(ForumPostRoute(target.serverId, route.forumId, target.channelId, route.forumName))
                }
                ChannelPushRoute.Chat -> nav.navigate(
                    ChatRoute(
                        target.channelId,
                        channel?.name.orEmpty(),
                        serverId = target.serverId,
                        isVoiceChannel = channel?.isVoice == true,
                        isWatchParty = channel?.type == "watch_party",
                    ),
                )
            }
        }

        // A post's own link (`Copiar link` on any client). The forum first,
        // so back lands on its list; the post screen says so itself when the
        // post is gone or was never visible.
        is DeepLinkTarget.ForumPost -> {
            val name = serverName(target.serverId)
            nav.navigate(ChannelsRoute(target.serverId, name))
            // Only the names and the guidelines come from this; a failure
            // still opens the post. A cancellation is not a failure.
            val forum = try {
                session.api.channels(target.serverId)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                null
            }?.firstOrNull { it.id == target.forumId }
            nav.navigate(ForumRoute(target.serverId, target.forumId, forum?.name.orEmpty(), name, forum?.topic))
            nav.navigate(ForumPostRoute(target.serverId, target.forumId, target.postId, forum?.name.orEmpty()))
        }

        // A jam song's own link: the channel list under it so back lands on the server, then the wall
        // with the song open. A server where jam is off still reads (the flag gates writes, not reads).
        is DeepLinkTarget.JamSong ->
            openJamWall(nav, session, target.serverId, target.channelId, target.songId)

        // `/app/jam/<songId>`: the push that tells a starter a part arrived, and the sender how it went. The path has
        // no server and no channel in it, so the server says where the song lives.
        is DeepLinkTarget.JamPublicSong ->
            openJamSongById(nav, session, target.songId, context, notify = notify, openWeb = openWeb)

        // The web's "Tuas músicas" and "new public song": the phone has no screen for either.
        is DeepLinkTarget.JamWeb -> openWeb("${Backend.appUrl}/app/jam/${target.page}")

        is DeepLinkTarget.Server ->
            nav.navigate(ChannelsRoute(target.serverId, serverName(target.serverId)))

        // The push for a new Baú post. The channel list first, with the Baú on
        // top of it, so back lands on the server like it does for a channel.
        // Only when this server's Baú is actually on (the instance flag and the
        // owner's switch, the two the row itself needs): a tap that outlived
        // the switch stays on the list rather than opening a screen that 404s.
        is DeepLinkTarget.Bau -> {
            val name = serverName(target.serverId)
            nav.navigate(ChannelsRoute(target.serverId, name))
            if (bauIsOn(session, target.serverId)) {
                nav.navigate(BauRoute(target.serverId, name))
            }
        }

        // A conversation id IS a channel id, but it is not a *channel* route:
        // a conversation's app bar is a person's name and opening one moves a
        // read cursor. Both belong to `conversationDestination`, so this goes
        // there rather than to the `#channel` screen it used to open, which
        // titled a DM "Conversation" and left its unread badge standing.
        is DeepLinkTarget.Conversation -> {
            val known = SocialRepository.of(session).conversations.value
                .firstOrNull { it.channelId == target.channelId }
            nav.navigate(
                ConversationRoute(
                    channelId = target.channelId,
                    // Empty rather than invented when the list has not loaded
                    // or the conversation is one this client has not seen: the
                    // screen renders a placeholder, and a wrong name is worse
                    // than none.
                    title = known?.titleOr("").orEmpty(),
                ),
            )
        }

        // `pqp://invite/<code>`, which is what the manifest has advertised
        // since the first commit. Redeemed here rather than shown on a
        // confirmation screen there is no design for, because the server's
        // redeem is idempotent: already being a member returns the same server
        // and burns no use, so following a link twice just takes you there.
        // A refusal is the server's own sentence, surfaced by `linkError`.
        is DeepLinkTarget.Invite -> {
            val joined = session.redeemInvite(target.code) ?: return
            nav.navigate(ChannelsRoute(joined.serverId, joined.serverName))
            openInviteCall(nav, session, joined.serverId, joined.serverName, joined.channelId, onInviteCall)
        }
    }
}

/**
 * The screen of the call an invite was made in, on top of the server's channel
 * list that is already open, and never the call itself. True when it opened.
 *
 * Anything short of that is the ordinary landing and says nothing: no channel
 * in the answer (an ordinary invite, or a server that predates the field), a
 * list that would not load in time, a channel that is not in it, or a person
 * who has already gone somewhere else while it loaded.
 */
private suspend fun openInviteCall(
    nav: androidx.navigation.NavHostController,
    session: SessionStore,
    serverId: String,
    serverName: String,
    channelId: String?,
    onOpened: (String) -> Unit,
): Boolean {
    if (channelId == null) return false
    val channels = kotlinx.coroutines.withTimeoutOrNull(INVITE_CALL_LOOKUP_MS) {
        gg.pqp.app.core.runSuspendCatching { session.api.channels(serverId) }.getOrNull()
    }
    val channel = InviteCall.channel(channels, channelId) ?: return false
    val top = nav.currentBackStackEntry ?: return false
    if (!top.destination.hasRoute<ChannelsRoute>() || top.toRoute<ChannelsRoute>().serverId != serverId) return false
    onOpened(channel.id)
    nav.openChannel(channel, serverId, serverName)
    return true
}

/**
 * A jam channel's wall with [songId] open on it, the server's channel list under it so back lands on the server.
 *
 * ONE WALL PER CHANNEL IN THE BACK STACK. Two identical taps on a push used to stack two walls (five Back presses to
 * leave, round 2 QA). A wall of this channel that is already in the stack, on top or under other screens, is taken out
 * (with everything above it) and opened fresh on the song, so Back leaves in one press and the screen always shows the
 * song that was asked for. The channel list under it is reused rather than pushed again.
 */
private suspend fun openJamWall(
    nav: androidx.navigation.NavHostController,
    session: SessionStore,
    serverId: String,
    channelId: String,
    songId: String,
) {
    val name = session.servers.value.firstOrNull { it.id == serverId }?.name.orEmpty()
    val existing = nav.currentBackStack.value.lastOrNull { entry ->
        entry.destination.hasRoute<JamRoute>() && entry.toRoute<JamRoute>().channelId == channelId
    }
    if (existing != null) {
        // Everything above it goes, then it.
        while (nav.currentBackStackEntry != null && nav.currentBackStackEntry != existing) {
            if (!nav.popBackStack()) break
        }
        nav.popBackStack()
    }
    val top = nav.currentBackStackEntry
    val listIsUnder = top != null && top.destination.hasRoute<ChannelsRoute>() &&
        top.toRoute<ChannelsRoute>().serverId.equals(serverId, ignoreCase = true)
    if (!listIsUnder) nav.navigate(ChannelsRoute(serverId, name))
    val jam = try {
        session.api.channels(serverId)
    } catch (e: kotlinx.coroutines.CancellationException) {
        throw e
    } catch (e: Exception) {
        null
    }?.firstOrNull { it.id == channelId }
    nav.navigate(JamRoute(serverId, channelId, jam?.name.orEmpty(), name, songId))
}

/**
 * Open a song from its id alone: a take notice's push (`/app/jam/<songId>`) and the card that follows the person around
 * the app. Where the song lives is the server's to say (`GET /api/jam-songs/:id`), and [JamSongOpening] turns the answer
 * into one of four outcomes: the wall of its channel with the song open, the web (a public song the phone has no screen
 * for: a standalone public jam, or a channel of a server this account is not in), or a line saying the song is gone or
 * could not be read. Nothing is guessed: a failed read changes nothing and says so.
 */
internal suspend fun openJamSongById(
    nav: androidx.navigation.NavHostController,
    session: SessionStore,
    songId: String,
    context: android.content.Context,
    notify: (String) -> Unit,
    openWeb: (String) -> Unit,
) {
    var status: Int? = null
    val place = try {
        session.api.jamSongPlace(songId)
    } catch (e: kotlinx.coroutines.CancellationException) {
        throw e
    } catch (e: gg.pqp.app.core.ApiException) {
        status = e.status
        null
    } catch (e: Exception) {
        null
    }
    // Judged only once the server list has been answered, and then strictly: a song of a server this account is not in
    // would be a dead wall. Before that, try it.
    val servers = session.servers.value
    val serversLoaded = session.serversLoaded.value
    val opening = gg.pqp.app.jam.JamSongOpening.of(place, status) { serverId ->
        !serversLoaded || servers.any { it.id.equals(serverId, ignoreCase = true) }
    }
    fun say(res: Int) = notify(context.getString(res))
    when (opening) {
        is gg.pqp.app.jam.JamSongOpening.InApp -> openJamWall(nav, session, opening.serverId, opening.channelId, songId)
        gg.pqp.app.jam.JamSongOpening.Web -> openWeb(gg.pqp.app.jam.jamPublicSongAppLink(Backend.appUrl, songId))
        gg.pqp.app.jam.JamSongOpening.Gone -> say(R.string.jam_open_gone)
        gg.pqp.app.jam.JamSongOpening.Failed -> say(R.string.jam_open_failed)
    }
}
