package gg.pqp.app.ui.screens

import android.os.SystemClock
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import coil3.compose.AsyncImage
import gg.pqp.app.R
import gg.pqp.app.nudge.ui.shake
import gg.pqp.app.attachments.ATTACHMENT_MIME_ALLOWLIST
import gg.pqp.app.attachments.AttachmentRefusal
import gg.pqp.app.attachments.ComposerReadiness
import gg.pqp.app.attachments.ContentAttachmentFiles
import gg.pqp.app.attachments.MAX_ATTACHMENTS_PER_MESSAGE
import gg.pqp.app.attachments.PendingAttachment
import gg.pqp.app.attachments.composerReadiness
import gg.pqp.app.attachments.formatAttachmentSize
import gg.pqp.app.core.ApiClient
import gg.pqp.app.core.Gif
import gg.pqp.app.core.Message
import gg.pqp.app.core.PermissionsCache
import gg.pqp.app.core.PermissionsSnapshot
import gg.pqp.app.core.Reaction
import gg.pqp.app.core.SendGate
import gg.pqp.app.core.SessionPhase
import gg.pqp.app.core.SessionStore
import gg.pqp.app.core.serverPermissions
import gg.pqp.app.core.runSuspendCatching
import gg.pqp.app.push.VisibleChannel
import gg.pqp.app.reports.ReportTarget
import gg.pqp.app.reports.ui.ReportSheet
import gg.pqp.app.social.MissedCallText
import gg.pqp.app.ui.chat.ChanceCard
import gg.pqp.app.ui.chat.ComposerTarget
import gg.pqp.app.ui.chat.DayLabel
import gg.pqp.app.ui.chat.DayLabels
import gg.pqp.app.ui.chat.MentionAutocomplete
import gg.pqp.app.ui.chat.MentionCandidate
import gg.pqp.app.forward.ForwardInputs
import gg.pqp.app.forward.ForwardInput
import gg.pqp.app.forward.forwarderComment
import gg.pqp.app.forward.ui.ForwardCard
import gg.pqp.app.forward.ui.LocalStartForward
import gg.pqp.app.forward.ui.rememberForwardEnabled
import gg.pqp.app.ui.chat.MessageBody
import gg.pqp.app.ui.chat.WebhookEmbedCard
import gg.pqp.app.ui.chat.BauCardState
import gg.pqp.app.ui.chat.BauPostCardSkeleton
import gg.pqp.app.ui.chat.BauPostCardView
import gg.pqp.app.ui.chat.BauPostTarget
import gg.pqp.app.ui.chat.LocalOpenBauPost
import gg.pqp.app.ui.chat.rememberBauCardState
import gg.pqp.app.bau.BauPostRef
import gg.pqp.app.bau.BauShare
import gg.pqp.app.ui.chat.MessagePermissions
import gg.pqp.app.ui.components.Avatar
import gg.pqp.app.ui.components.ChromeDivider
import gg.pqp.app.ui.components.EmptyState
import gg.pqp.app.ui.components.pqpTopBarColors
import gg.pqp.app.ui.media.GifLinks
import gg.pqp.app.ui.media.InlineGif
import gg.pqp.app.ui.media.MessageAttachment
import gg.pqp.app.ui.theme.Motion
import gg.pqp.app.ui.theme.PqpIcons
import gg.pqp.app.ui.theme.lookTokens
import gg.pqp.app.voicenotes.DiscardedNote
import gg.pqp.app.voicenotes.MediaNoteRecorder
import gg.pqp.app.voicenotes.NoteNotice
import gg.pqp.app.voicenotes.RecordingUi
import gg.pqp.app.voicenotes.VoiceNoteQueue
import gg.pqp.app.voicenotes.ui.DiscardedStrip
import gg.pqp.app.voicenotes.ui.LockHint
import gg.pqp.app.voicenotes.ui.LockedRecordingPanel
import gg.pqp.app.voicenotes.ui.MicHoldButton
import gg.pqp.app.voicenotes.ui.RecordingBar
import gg.pqp.app.voicenotes.ui.VoiceDraftChip
import gg.pqp.app.voicenotes.ui.VoiceNoteContext
import gg.pqp.app.voicenotes.ui.VoiceNoticeToast
import gg.pqp.app.voicenotes.ui.rememberMicrophoneAsk
import gg.pqp.app.voicenotes.ui.rememberVoiceNotes
import gg.pqp.app.ui.theme.Sizes
import gg.pqp.app.ui.theme.Spacing
import gg.pqp.app.ui.theme.TabularFigures
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

/** How long a message a jump link landed on stays marked, and how slowly the mark fades. */
private const val FLASH_MILLIS = 1_800L
private const val FLASH_FADE_MILLIS = 700

/** The list key of [ChatExtras.transcriptTop], so the title can tell when it scrolls off. */
private const val TRANSCRIPT_TOP_KEY = "transcript-top"

@OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)
@Composable
fun ChatScreen(
    session: SessionStore,
    channelId: String,
    channelName: String,
    onBack: () -> Unit,
    /**
     * What the app bar says, when the caller knows better than this screen
     * does. A conversation passes a person's name, because there is no channel
     * there to prefix. Left null, a server channel renders `#name`, and a
     * channel opened from a notification tap (which carries ids, never a
     * channel record) renders a placeholder rather than a bare `#`.
     */
    title: String? = null,
    /**
     * The channel's slow mode in seconds, 0 when off or when the caller does
     * not know (a notification tap, a conversation). Only ever a head start:
     * the server's `message-rejected` corrects the countdown if this is stale.
     */
    slowmodeSeconds: Int = 0,
    /**
     * The server this channel belongs to, when the caller knows it. It decides
     * who may delete somebody else's message and who may pin, and whose names
     * `@` completes to. Null in a conversation, and null for a channel opened
     * from a notification tap, which carries ids and no membership.
     */
    serverId: String? = null,
    /**
     * Land on this message instead of the newest one (a forward card's jump
     * link): the page around it is loaded, the list scrolls to it and the row
     * is marked for a moment. A message that is gone leaves the plain chat.
     */
    focusMessageId: String? = null,
    /**
     * Actions for the app bar's trailing edge. A conversation puts the call
     * button here; a server channel has nothing to add. A slot rather than a
     * flag, so that this screen does not have to know what a call is.
     */
    actions: @Composable androidx.compose.foundation.layout.RowScope.() -> Unit = {},
    /**
     * Drawn above the transcript, inside the scaffold. A voice room with a
     * watch party going puts the picture here; every other channel passes
     * nothing and the layout is byte for byte what it was.
     *
     * A slot rather than a flag, for the same reason [actions] is one: this
     * screen does not have to know what a watch party is, and the one place
     * that does (`PqpApp`) already knows which channels open a voice room.
     */
    header: @Composable () -> Unit = {},
    /**
     * Conversas: "Mandar mensagem pra {name}" on a message's sheet, the
     * Android door that a member row is on the web. Null hides it, which is
     * what a conversation (already a DM) and the flag-off app pass.
     */
    onMessageAuthor: ((authorId: String) -> Unit)? = null,
    /** What a forum post adds; see [ChatExtras]. Null for every ordinary chat. */
    extras: ChatExtras? = null,
    /**
     * Chamar a atenção is offered here: a 1:1 with a friend while the `nudge`
     * flag is on. The other person's name, for the lines it draws. Null hides
     * the button; a nudge somebody else sends still renders and shakes.
     */
    nudgeName: String? = null,
) {
    val context = LocalContext.current
    // Built from the application context, so the reader outlives this
    // composition without holding the Activity that started it.
    val files = remember(context) { ContentAttachmentFiles(context) }
    val app = remember(context) { context.applicationContext as? gg.pqp.app.PqpApplication }
    val recorder = remember(context) { MediaNoteRecorder(context) }
    val model: ChatViewModel = viewModel(
        key = channelId,
        factory = ChatViewModel.factory(
            session,
            channelId,
            files,
            slowmodeSeconds,
            serverId,
            recorder = recorder,
            // Read at the moment of use: whether a call is live changes for
            // the whole life of this screen.
            callActive = { app?.callActive?.value == true },
            primaryChannelId = extras?.primaryChannelId,
            aroundMessageId = focusMessageId,
        ),
    )
    val voiceNotes = rememberVoiceNotes()
    val state by model.state.collectAsStateWithLifecycle()
    val phase by session.phase.collectAsStateWithLifecycle()
    val connection by session.realtime.state.collectAsStateWithLifecycle()
    val online = connection == gg.pqp.app.core.RealtimeState.Ready
    val me = (phase as? SessionPhase.Ready)?.me
    // Whether the composer is offered at all. A server channel (and a forum
    // post, which asks its forum's bit) reads the permission snapshot once per
    // server; a conversation and a notification-tap open have no server and are
    // never gated here. Unknown, including a failed read, is allowed: the
    // server stays the gate and says so on send.
    val sendSnapshot by produceState<PermissionsSnapshot?>(null, serverId, me?.id) {
        val id = serverId
        if (id == null) {
            value = null
            return@produceState
        }
        var initial = true
        // Also read again whenever the cache is invalidated (a permissions-update or
        // server-removed frame, a reconnect, a sign-out): this chat holds its snapshot
        // for as long as it is open, and the 30 s TTL only ever applies to the next
        // screen that opens. The collector emits once on subscribe, which is the
        // initial load; a later emission keeps the bits on screen until the new read
        // lands instead of blanking them. collectLatest cancels a read the frame
        // outdated, and the stamp drops one that was already past cancelling.
        PermissionsCache.changes.collectLatest {
            val cached = PermissionsCache.fresh(me?.id, id, System.currentTimeMillis())
            if (initial || cached != null) value = cached
            initial = false
            if (cached != null) return@collectLatest
            val stamp = PermissionsCache.stamp(id)
            // Not runCatching: a read cancelled by the next server must end this
            // producer, not write a null over the one that replaced it.
            val read = try {
                session.api.serverPermissions(id)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                null
            }
            // A refused put means a frame landed while the read was in flight: its bits are
            // already out of date, and the emission that frame caused is reading again.
            if (read != null && !PermissionsCache.put(me?.id, id, read, System.currentTimeMillis(), stamp)) return@collectLatest
            value = read
        }
    }
    val canSendHere = SendGate.canSend(sendSnapshot, extras?.primaryChannelId ?: channelId)
    // Encaminhar is offered while the runtime flag is on (read per use, kept a
    // minute) and never in a conversation: the server refuses a DM as a source.
    val forwardEnabled = rememberForwardEnabled(session.api)
    val startForward = LocalStartForward.current

    // What stops a push firing about the conversation already on screen.
    //
    // A lifecycle effect rather than a plain DisposableEffect, and that is the
    // whole point: this has to be false the moment the app is backgrounded,
    // which is exactly when a notification is wanted most. `LifecycleStartEffect`
    // enters on START and leaves on STOP, so a chat still in the back stack
    // behind a locked screen does not count as being read. See
    // gg.pqp.app.push.PushPresentation.
    LifecycleStartEffect(channelId) {
        VisibleChannel.enter(channelId)

        // And, in the same breath, take the socket's single channel
        // subscription back. There is more than one chat surface now: a
        // conversation, or a chat opened by a notification tap, can be pushed
        // on top of this one and will have claimed it. Popping that screen off
        // does not hand it back, so the screen underneath would sit there
        // looking connected and receive nothing.
        model.resubscribe()

        onStopOrDispose {
            VisibleChannel.leave(channelId)
            // A recording cannot go on in the background; see onStopped.
            model.onStopped()
        }
    }

    // The player continues into the next unheard note of the run it started in,
    // so it is handed this transcript whenever it changes. Nothing is queued
    // for a channel with no voice notes in it.
    LaunchedEffect(state.messages, voiceNotes) {
        voiceNotes?.updateQueue(channelId, VoiceNoteQueue.entriesOf(state.messages))
    }
    VoiceNoticeToast(state.voiceNotice, model::clearVoiceNotice)
    LaunchedEffect(voiceNotes) {
        voiceNotes?.notices?.collect { notice ->
            val message = when (notice) {
                NoteNotice.CallActive -> R.string.voice_note_play_in_call
                NoteNotice.PlayFailed -> R.string.voice_note_play_failed
            }
            android.widget.Toast.makeText(context, context.getString(message), android.widget.Toast.LENGTH_SHORT).show()
        }
    }

    val listState = rememberLazyListState()
    // A `TextFieldValue` rather than a String, because the caret is now
    // load-bearing: the mention menu is keyed to the token under it, and
    // picking a name has to leave the caret after what it inserted.
    var draft by remember { mutableStateOf(TextFieldValue("")) }

    // The server refused a send: the words come back to the box. The box was
    // cleared when the frame left, so without this the only copy of the
    // sentence was the optimistic row that just came down. Anything typed
    // since is kept underneath rather than overwritten, because losing text is
    // the exact failure this hand-off exists to prevent.
    LaunchedEffect(state.restoredDraft) {
        val body = state.restoredDraft ?: return@LaunchedEffect
        val restored = if (draft.text.isBlank()) body else "$body\n${draft.text}"
        draft = TextFieldValue(restored, TextRange(restored.length))
        model.draftRestored()
    }

    var reporting by remember { mutableStateOf<Message?>(null) }
    // The long press opens this; "Report" inside it is what sets `reporting`.
    var acting by remember { mutableStateOf<Message?>(null) }
    var showingPins by remember { mutableStateOf(false) }
    var pickingGif by remember { mutableStateOf(false) }
    val composerFocus = remember { FocusRequester() }

    // Editing loads the message into the box, which is how a phone offers an
    // edit without a second screen. Cancelling puts back whatever was in the
    // box, so an edit started by mistake does not eat a half-written draft.
    var draftBeforeEdit by remember { mutableStateOf<TextFieldValue?>(null) }
    LaunchedEffect(state.composer) {
        when (val target = state.composer) {
            is ComposerTarget.Edit -> {
                if (draftBeforeEdit == null) draftBeforeEdit = draft
                draft = TextFieldValue(target.message.body, TextRange(target.message.body.length))
                runCatching { composerFocus.requestFocus() }
            }

            is ComposerTarget.Reply -> runCatching { composerFocus.requestFocus() }

            ComposerTarget.New -> {
                draftBeforeEdit?.let {
                    draft = it
                    draftBeforeEdit = null
                }
            }
        }
    }

    val mentionQuery = remember(draft) {
        MentionAutocomplete.find(draft.text, draft.selection.start)
    }
    val mentionMatches = remember(mentionQuery, state.members) {
        mentionQuery?.let { MentionAutocomplete.filter(state.members, it.query) }.orEmpty()
    }

    // So an incoming `reaction-broadcast` naming us can mark its own pill.
    // Set from the session rather than inferred, because a reaction of ours
    // made on another device arrives here as somebody else's frame.
    LaunchedEffect(me?.id) { model.setCurrentUser(me?.id) }

    // Chamar a atenção received: buzz, and shake the whole screen once. Only a
    // fresh one from somebody else ever reaches this (`Nudge.isFresh`).
    val shake = remember { androidx.compose.animation.core.Animatable(0f) }
    LaunchedEffect(model) {
        model.nudged.collect {
            gg.pqp.app.nudge.ui.buzz(context)
            shake.shake(context)
        }
    }

    // Follow the tail only when the reader is already there. Yanking somebody
    // back down while they are reading history is the single most annoying
    // thing a chat client does.
    val atBottom by remember {
        derivedStateOf {
            listState.firstVisibleItemIndex <= 1
        }
    }
    // A surface that lands somewhere other than the newest message (a forum
    // post: its question, or the first reply not seen yet) holds the
    // transcript back until it has paged to that point and scrolled to it,
    // so the reader never sees the bottom first and then a jump.
    val landingAsk = extras?.landing
    var landed by remember(channelId) { mutableStateOf(landingAsk == null) }
    var unreadSince by remember(channelId) { mutableStateOf<String?>(null) }
    val density = androidx.compose.ui.platform.LocalDensity.current
    val topMarginPx = with(density) { Spacing.xxl.toPx() }

    /**
     * Bring the message [id] near the top of the screen. The list is reversed,
     * so `scrollToItem` puts an item at the BOTTOM edge; the second step backs
     * the list down until it sits a margin under the top. Index 0 is the
     * newest message, which is where the list already is when nothing newer
     * exists to scroll past, and the clamp makes that a no-op.
     */
    suspend fun bringNearTop(index: Int) {
        listState.scrollToItem(index)
        val info = listState.layoutInfo
        val item = info.visibleItemsInfo.firstOrNull { it.index == index } ?: return
        val viewport = info.viewportEndOffset - info.viewportStartOffset
        val back = viewport - item.size - topMarginPx
        if (back > 0) listState.scrollBy(-back)
    }

    // A jump link lands on its message: scrolled to once the page around it has
    // loaded, then marked for a moment so the eye finds it. Until then the
    // follow-the-tail effect below stands down, or it would drag the list to the
    // newest message the instant the page arrives.
    var focusPending by remember(channelId, focusMessageId) { mutableStateOf(focusMessageId != null) }
    var flashId by remember(channelId, focusMessageId) { mutableStateOf<String?>(null) }
    LaunchedEffect(channelId, focusMessageId, state.loading, state.messages.size) {
        val target = focusMessageId ?: return@LaunchedEffect
        if (!focusPending || state.loading) return@LaunchedEffect
        val index = state.messages.asReversed().indexOfFirst { it.id == target }
        if (index < 0) {
            focusPending = false
            return@LaunchedEffect
        }
        // One frame for the list to lay the page out before scrolling.
        androidx.compose.runtime.withFrameNanos { }
        // Looked up again after the frame: the index is only meaningful against the
        // list the screen is actually showing.
        val shown = model.state.value.messages.asReversed().indexOfFirst { it.id == target }
        if (shown >= 0) bringNearTop(shown)
        flashId = target
        // Only now may anything else (the next page, following the tail) move the list.
        focusPending = false
        delay(FLASH_MILLIS)
        flashId = null
    }
    // The newer pages a jump left unloaded are fetched when the READER scrolls, never
    // on their own. A target near the bottom of the screen leaves the end of the list
    // (and its loading row) in view right after the jump lands, and fetching then
    // appended a page under the list's anchor and carried the view away from the very
    // message the jump was for.
    var readerScrolled by remember(channelId, focusMessageId) { mutableStateOf(focusMessageId == null) }
    LaunchedEffect(channelId, focusMessageId, focusPending) {
        if (focusPending || readerScrolled) return@LaunchedEffect
        androidx.compose.runtime.snapshotFlow { listState.isScrollInProgress }.first { it }
        readerScrolled = true
    }
    // "Ir pra mais recentes" brings the list to the end once the newest page is in.
    LaunchedEffect(state.latestToken) {
        if (state.latestToken > 0) listState.scrollToItem(0)
    }

    LaunchedEffect(channelId, landingAsk?.ready, state.loading) {
        val ask = landingAsk ?: return@LaunchedEffect
        if (landed || !ask.ready || state.loading) return@LaunchedEffect
        var pages = 0
        while (
            pages < gg.pqp.app.forum.FORUM_LANDING_MAX_PAGES &&
            gg.pqp.app.forum.ForumLanding.needsOlder(
                model.state.value.messages,
                model.state.value.hasMore,
                ask.previousReadAt,
            )
        ) {
            pages += 1
            if (model.loadOlderNow() == 0) break
        }
        val messages = model.state.value.messages
        val target = gg.pqp.app.forum.ForumLanding.landing(messages, ask.previousReadAt, me?.id)
        unreadSince = if (target is gg.pqp.app.forum.PostLanding.FirstUnread) ask.previousReadAt else null
        landed = true
        // One frame for the list to lay the loaded pages out before scrolling.
        androidx.compose.runtime.withFrameNanos { }
        val scroll = gg.pqp.app.forum.ForumLanding.scrollFor(
            target = target,
            rows = messages.asReversed(),
            hasMore = model.state.value.hasMore,
            totalItems = listState.layoutInfo.totalItemsCount,
        )
        when (scroll) {
            is gg.pqp.app.forum.LandingScroll.ToItem -> listState.scrollToItem(scroll.index)
            is gg.pqp.app.forum.LandingScroll.NearTop -> bringNearTop(scroll.index)
        }
    }

    // "Ir pra resposta": the message, paging back for it when it is older
    // than what is loaded.
    LaunchedEffect(extras?.scrollRequests) {
        extras?.scrollRequests?.collect { id ->
            var pages = 0
            while (
                model.state.value.messages.none { it.id == id } &&
                model.state.value.hasMore &&
                pages < gg.pqp.app.forum.FORUM_LANDING_MAX_PAGES
            ) {
                pages += 1
                if (model.loadOlderNow() == 0) break
            }
            androidx.compose.runtime.withFrameNanos { }
            val index = model.state.value.messages.asReversed().indexOfFirst { it.id == id }
            if (index >= 0) bringNearTop(index)
        }
    }

    LaunchedEffect(state.messages.size) {
        if (landed && atBottom && !focusPending && !state.hasNewer && state.messages.isNotEmpty()) {
            listState.animateScrollToItem(0)
        }
    }

    // The first reply this reader had not seen, for the "Novas" divider and
    // the jump pill. Only a revisit that landed on it has one.
    val firstUnreadId = remember(state.messages, unreadSince, me?.id) {
        gg.pqp.app.forum.ForumLanding.firstUnread(state.messages, unreadSince, me?.id)?.id
    }
    // Who is still a member, for the "removido" mark on a bot's messages: one
    // set per roster, so each message is a lookup and not a scan.
    val memberIds = remember(state.members) { state.members.mapTo(HashSet()) { it.id } }
    val unreadCount = remember(state.messages, unreadSince, me?.id) {
        gg.pqp.app.forum.ForumLanding.unreadCount(state.messages, unreadSince, me?.id)
    }
    val scope = androidx.compose.runtime.rememberCoroutineScope()

    val oldestId = if (!state.loading && !state.hasMore) state.messages.firstOrNull()?.id else null
    LaunchedEffect(oldestId, extras?.onOldest) { extras?.onOldest?.invoke(oldestId) }

    Scaffold(
        modifier = Modifier
            .fillMaxSize()
            .graphicsLayer { translationX = shake.value * this.density },
        topBar = {
            Column {
                TopAppBar(
                    // A notification tap can open a channel whose name is not
                    // known yet; "#" on its own is not a title. The glyph is
                    // therefore tied to the same condition as the name it
                    // labels: a conversation passes a person's name and gets no
                    // hash, and an unknown channel gets the placeholder alone.
                    title = {
                        val custom = extras?.title
                        val known = channelName.isNotBlank()
                        if (custom != null) {
                            val topVisible by remember {
                                derivedStateOf {
                                    listState.layoutInfo.visibleItemsInfo.any { it.key == TRANSCRIPT_TOP_KEY }
                                }
                            }
                            custom(topVisible)
                        } else Row(verticalAlignment = Alignment.CenterVertically) {
                            if (title == null && known) {
                                Icon(
                                    imageVector = PqpIcons.TextChannel,
                                    contentDescription = null,
                                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier.size(Sizes.iconInline),
                                )
                                Spacer(Modifier.width(Spacing.sm))
                            }
                            Text(
                                text = title
                                    ?: if (known) channelName else stringResource(R.string.chat_untitled),
                                style = MaterialTheme.typography.titleLarge,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    },
                    navigationIcon = {
                        IconButton(onClick = onBack) {
                            Icon(
                                PqpIcons.Back,
                                contentDescription = stringResource(R.string.chat_back),
                                modifier = Modifier.size(Sizes.iconAction),
                            )
                        }
                    },
                    actions = {
                        // Left of pins and call, where the web header keeps it.
                        if (nudgeName != null) {
                            gg.pqp.app.nudge.ui.NudgeButton(
                                holdUntilMs = state.nudgeHoldUntilMs,
                                onNudge = model::nudge,
                            )
                        }
                        if (extras?.showPins != false) IconButton(
                            onClick = {
                                model.loadPins()
                                showingPins = true
                            },
                            modifier = Modifier.testTag("chat.pins"),
                        ) {
                            Icon(
                                PqpIcons.Pin,
                                contentDescription = stringResource(R.string.chat_pins),
                                modifier = Modifier.size(Sizes.iconAction),
                            )
                        }
                        // Whatever the caller adds sits to the right of pins:
                        // a conversation's call button, and nothing at all in
                        // a server channel.
                        actions()
                    },
                    colors = pqpTopBarColors(),
                )
                ChromeDivider()
            }
        },
        bottomBar = {
            Column {
                // The one hairline this end of the screen gets, and it is above
                // everything that stands on the composer's surface rather than
                // between the two halves of it: the typing strip and the
                // composer are one continuous piece of chrome.
                if (lookTokens.composerRule) ChromeDivider()
                gg.pqp.app.nudge.ui.NudgeRefusalLine(
                    refusal = state.nudgeRefusal,
                    otherName = nudgeName ?: title ?: channelName,
                    onExpired = model::clearNudgeRefusal,
                )
                TypingStrip(state.typing)
                gg.pqp.app.bots.ui.BotActivityStrip(state.botWork.values)
                gg.pqp.app.bots.ui.BotNoticeStrip(state.botNotice, onDismiss = model::dismissBotNotice)
                // A locked post, for somebody who may not reply: the reason in
                // place of the box, never a box that refuses on send.
                val replacement = extras?.composerReplacement
                if (replacement != null) {
                    replacement()
                } else if (!canSendHere) {
                    // No SEND_MESSAGES here: the reason, not a box that fails
                    // after the fact with a red line.
                    ComposerNoticeBar(text = stringResource(R.string.chat_read_only), tag = "composer.readOnly")
                } else Column {
                extras?.composerNote?.invoke()
                MentionMenu(mentionMatches) { candidate ->
                    val username = candidate.username
                    val query = mentionQuery
                    if (username != null && query != null) {
                        val (next, caret) = MentionAutocomplete.apply(draft.text, query, username)
                        draft = TextFieldValue(next, TextRange(caret))
                    }
                }
                ComposerTargetStrip(
                    target = state.composer,
                    onCancel = model::cancelComposerTarget,
                )
                Composer(
                    value = draft,
                    onValueChange = {
                        draft = it
                        if (it.text.isNotEmpty()) model.typing()
                    },
                    onSend = {
                        // Cleared only once the frame has actually left the
                        // phone. A send during a reconnect returns false, and
                        // swallowing the box's contents there is how somebody
                        // loses a sentence they watched themselves type.
                        //
                        // An edit takes the same path: `send` routes it to
                        // `saveEdit`, which answers true because the request
                        // is on its way and the box has done its job.
                        if (model.send(draft.text, me)) {
                            draft = TextFieldValue("")
                            draftBeforeEdit = null
                        }
                    },
                    editing = state.composer is ComposerTarget.Edit,
                    gifsEnabled = state.gifsEnabled,
                    onOpenGifs = {
                        model.searchGifs("")
                        pickingGif = true
                    },
                    focusRequester = composerFocus,
                    attachmentsEnabled = state.attachmentsEnabled,
                    attachments = state.attachments,
                    refusal = state.attachmentRefusal,
                    sendRefusal = state.sendRefusal,
                    holdUntilMs = state.sendHoldUntilMs,
                    maxAttachmentBytes = state.maxAttachmentBytes,
                    onAttach = model::attach,
                    onRemoveAttachment = model::removeAttachment,
                    onRetryAttachment = model::retryAttachment,
                    voiceNotesEnabled = state.voiceNotesEnabled,
                    recording = state.recording,
                    discardedNote = state.discardedNote,
                    onStartRecording = model::startRecording,
                    onLockRecording = model::lockRecording,
                    onCancelRecording = model::cancelRecording,
                    onFinishRecording = model::finishRecording,
                    onTogglePauseRecording = {
                        val active = state.recording as? RecordingUi.Active
                        if (active?.paused == true) model.resumeRecording() else model.pauseRecording()
                    },
                    onUndoDiscard = model::undoDiscard,
                    hint = extras?.composerHint,
                )
                }
            }
        },
    ) { padding ->
        Column(Modifier.fillMaxSize().padding(padding)) {
            header()
            Box(Modifier.fillMaxWidth().weight(1f)) {
                when {
                    state.loading -> Box(Modifier.fillMaxSize(), Alignment.Center) {
                        CircularProgressIndicator()
                    }

                    // A history fetch that failed is not an empty channel, and
                    // saying "Nothing here yet. Say something." to somebody whose
                    // transcript just failed to load invites them to retype a
                    // conversation that is still there. `loadInitial` has recorded
                    // the reason since it was written and nothing read it, so the
                    // one screen that could tell the truth showed the one sentence
                    // guaranteed to be wrong. The alert icon carries the same
                    // distinction to anyone reading the shape before the words.
                    state.messages.isEmpty() && state.error != null -> EmptyState(
                        text = stringResource(R.string.chat_load_failed, state.error.orEmpty()),
                        icon = PqpIcons.Warning,
                    )

                    state.messages.isEmpty() && extras?.transcriptTop == null -> EmptyState(
                        text = stringResource(R.string.chat_empty),
                        icon = PqpIcons.Messages,
                    )

                    else -> {
                        // Reversed so the newest message is index 0 and the list
                        // starts pinned to the bottom without measuring anything.
                        val rows = remember(state.messages) { state.messages.asReversed() }

                        // Drawn but invisible while a landing pages back and
                        // scrolls: the list has to exist to be scrolled, and
                        // the reader must not watch it happen.
                        val landingAlpha by animateFloatAsState(
                            targetValue = if (landed) 1f else 0f,
                            animationSpec = tween(Motion.QUICK_MILLIS),
                            label = "chat-landing",
                        )
                        if (!landed) {
                            Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator() }
                        }
                        LazyColumn(
                            state = listState,
                            reverseLayout = true,
                            contentPadding = PaddingValues(vertical = Spacing.md),
                            // A post reads top down from its title: a short
                            // one sits under the bar, not on the composer.
                            verticalArrangement = if (extras?.transcriptTop != null) {
                                Arrangement.Top
                            } else {
                                Arrangement.Bottom
                            },
                            modifier = Modifier
                                .fillMaxSize()
                                .alpha(landingAlpha),
                        ) {
                            // Newest first: this is the BOTTOM of the screen. A jump
                            // left newer messages unloaded, so reaching the bottom
                            // fetches them (`hasNewer` is false in every ordinary chat).
                            if (state.hasNewer) {
                                item(key = "newer") {
                                    // Keyed on `landed` (and the jump settling) only: a page
                                    // arriving changes the message count, and re-running on that
                                    // would chain page after page for as long as the sentinel
                                    // stays in view. Scrolling away and back recomposes it, which
                                    // is the next explicit reach. Not while a jump is still
                                    // scrolling to its message, and not before the reader has
                                    // scrolled: see `readerScrolled`.
                                    LaunchedEffect(landed, focusPending, readerScrolled) {
                                        if (landed && !focusPending && readerScrolled) model.loadNewer()
                                    }
                                    Box(
                                        Modifier.fillMaxWidth().padding(Spacing.gutter),
                                        contentAlignment = Alignment.Center,
                                    ) { CircularProgressIndicator(Modifier.width(24.dp)) }
                                }
                            }
                            items(rows.size, key = { rows[it].id }) { index ->
                                val message = rows[index]
                                // The list is reversed, so the *previous* message in
                                // reading order is the next one in this list.
                                val previous = rows.getOrNull(index + 1)
                                // A new calendar day opens with a row that says
                                // which day, the way the web transcript does. The
                                // oldest loaded message always opens one: the day
                                // has to be named somewhere above the first thing
                                // said in it, and the row moves up when older
                                // history arrives.
                                val startsDay = previous == null ||
                                    !DayLabels.isSameDay(previous.createdAt, message.createdAt)
                                // One item, not two: the separator belongs to the
                                // message that opens the day, and keying it on the
                                // message keeps it from being recycled apart from it.
                                // The message right after the one a post hangs
                                // its accepted answer under starts a new block,
                                // so it never groups into the question.
                                val afterBelow = previous != null && previous.id == extras?.belowMessageId
                                val unreadStart = message.id == firstUnreadId
                                Column {
                                    // Under a post's title the first day goes
                                    // unnamed: the title block already opens it.
                                    val underTop = previous == null && !state.hasMore && extras?.transcriptTop != null
                                    if (startsDay && !underTop) DaySeparator(message.createdAt)
                                    if (unreadStart) NewMessagesDivider()
                                    if (gg.pqp.app.nudge.Nudge.isNudge(message)) {
                                        // Nobody typed it, so it is a line and
                                        // not a bubble; long-press still reaches
                                        // delete and report.
                                        Box(
                                            Modifier.combinedClickable(
                                                onClick = {},
                                                onLongClick = { acting = message },
                                            ),
                                        ) {
                                            gg.pqp.app.nudge.ui.NudgeLine(
                                                authorName = message.authorName,
                                                mine = me?.id == message.authorId,
                                                otherName = nudgeName ?: title ?: channelName,
                                            )
                                        }
                                    } else UnsentRow(
                                        status = state.unsent[message.id],
                                        online = online,
                                        body = message.body,
                                        onRetry = { model.retryUnsent(message.id) },
                                        onDiscard = { model.discardUnsent(message.id) },
                                    ) { MessageRow(
                                        message = message,
                                        grouped = !startsDay && !afterBelow && !unreadStart &&
                                            shouldGroup(previous, message),
                                        selfUsername = me?.username,
                                        selfId = me?.id,
                                        onOpenActions = { if (message.id !in state.unsent) acting = message },
                                        onToggleReaction = { emoji ->
                                            model.toggleReaction(message.id, emoji, me)
                                        },
                                        // Only reached when a video attachment's
                                        // presigned URL has expired, which is why it is
                                        // the client and not a callback: nothing here
                                        // knows the id to re-mint until a player fails.
                                        api = session.api,
                                        badge = extras?.authorBadge?.invoke(message),
                                        highlighted = message.id == extras?.highlightedMessageId,
                                        serverBot = gg.pqp.app.bots.ServerBots.isServerBot(message),
                                        // "removido" only once the member list has
                                        // actually loaded: an empty list is not a
                                        // roster, and would mark every bot gone.
                                        botGone = state.membersLoaded &&
                                            gg.pqp.app.bots.ServerBots.isServerBot(message) &&
                                            message.authorId !in memberIds,
                                        flash = message.id == flashId,
                                    ) }
                                    if (message.id == extras?.belowMessageId) {
                                        extras.belowMessage?.invoke()
                                    }
                                }
                            }

                            val top = extras?.transcriptTop
                            if (top != null && !state.hasMore) {
                                item(key = TRANSCRIPT_TOP_KEY) { top() }
                            }

                            if (state.hasMore) {
                                item(key = "older") {
                                    // Not while a landing pages back on its own:
                                    // two readers of the same cursor would race.
                                    LaunchedEffect(landed) { if (landed) model.loadOlder() }
                                    Box(
                                        Modifier.fillMaxWidth().padding(Spacing.gutter),
                                        contentAlignment = Alignment.Center,
                                    ) { CircularProgressIndicator(Modifier.width(24.dp)) }
                                }
                            }
                        }

                        // "↓ 5 novas": the first unread reply is below the
                        // window (the reader scrolled up past it). Tapping
                        // brings it back under its divider.
                        val unreadIndex = rows.indexOfFirst { it.id == firstUnreadId }
                        val unreadBelow by remember(unreadIndex) {
                            derivedStateOf { unreadIndex >= 0 && unreadIndex < listState.firstVisibleItemIndex }
                        }
                        JumpToNewPill(
                            visible = landed && unreadBelow && unreadCount > 0,
                            count = unreadCount,
                            onClick = { scope.launch { bringNearTop(unreadIndex) } },
                            modifier = Modifier
                                .align(Alignment.BottomCenter)
                                .padding(bottom = Spacing.lg),
                        )
                        // Opened in the middle of history by a jump link: the way back to now.
                        JumpToNewPill(
                            visible = state.hasNewer,
                            count = 0,
                            label = stringResource(R.string.chat_jump_latest),
                            onClick = model::jumpToLatest,
                            modifier = Modifier
                                .align(Alignment.BottomCenter)
                                .padding(bottom = Spacing.lg),
                        )
                    }
                }
            }
        }
    }

    /*
     * A long press on a message opens what can be done to it.
     *
     * It used to go straight to the report sheet, because reporting was the
     * only thing a message row could do and Play requires a way to report
     * user-generated content from inside the app. Reacting is the second thing,
     * and it needed the same gesture: a phone has no hover, so there is nowhere
     * else on a message row for an affordance to live without putting a button
     * on every line of the transcript.
     *
     * Report keeps its own entry in the sheet and its own sheet behind it. It
     * is a Play requirement rather than a feature, and burying it inside a menu
     * with no label would be the way to lose it.
     */
    acting?.let { message ->
        // The role is `admin` or nothing: the view model has already resolved
        // owner-or-admin into one boolean, and the two are the same answer to
        // every question a message can ask (`canManageMessages` in
        // `packages/shared/src/moderation.ts` is a flat manager check).
        val role = if (state.canManage) "admin" else null
        val forwardExcerpt = ForwardInputs.messageExcerpt(message)
        val forwardPreviewText = if (forwardExcerpt.isEmpty()) {
            stringResource(R.string.forward_message_preview_bare, message.authorName)
        } else {
            stringResource(R.string.forward_message_preview, message.authorName, forwardExcerpt)
        }
        MessageActionsSheet(
            message = message,
            canEdit = MessagePermissions.canEdit(message, me?.id),
            canDelete = MessagePermissions.canDelete(
                message = message,
                meId = me?.id,
                role = role,
                isServerChannel = state.isServerChannel,
            ),
            canPin = MessagePermissions.canPin(role, state.isServerChannel),
            onReact = { emoji ->
                model.toggleReaction(message.id, emoji, me)
                acting = null
            },
            onReply = {
                model.reply(message)
                acting = null
            },
            onEdit = {
                model.edit(message)
                acting = null
            },
            onDelete = {
                model.delete(message.id)
                acting = null
            },
            onTogglePin = {
                if (message.pinnedAt == null) model.pin(message.id) else model.unpin(message.id)
                acting = null
            },
            onReport = {
                reporting = message
                acting = null
            },
            // Not on yourself, a webhook (nobody to talk to) or a blocked
            // author (the server would refuse, and the row is hidden anyway).
            onMessageAuthor = onMessageAuthor
                ?.takeIf {
                    state.isServerChannel && me != null && message.authorId != me.id &&
                        !message.isWebhook && !message.blocked
                }
                ?.let { open ->
                    {
                        acting = null
                        open(message.authorId)
                    }
                },
            onForward = if (
                forwardEnabled && state.isServerChannel &&
                MessagePermissions.canForward(message, isServerChannel = true)
            ) {
                {
                    acting = null
                    // A private channel's message cannot leave its server, so the
                    // picker is told before it opens rather than after a refusal.
                    scope.launch {
                        val channels = serverId?.let {
                            runSuspendCatching { session.api.channels(it) }.getOrNull()
                        }
                        startForward(
                            ForwardInputs.forMessage(
                                message = message,
                                previewText = forwardPreviewText,
                                privateChannelServerId = ForwardInputs.privateBoundary(serverId, channelId, channels),
                                knownChannels = if (serverId != null && channels != null) serverId to channels else null,
                            ),
                        )
                    }
                }
            } else {
                null
            },
            onDismiss = { acting = null },
            extraActions = extras?.messageActions?.invoke(message).orEmpty().map { action ->
                action.copy(onClick = {
                    action.onClick()
                    acting = null
                })
            },
        )
    }

    if (showingPins) {
        PinnedSheet(
            pinned = state.pinned,
            loaded = state.pinnedLoaded,
            canUnpin = MessagePermissions.canPin(
                role = if (state.canManage) "admin" else null,
                isServerChannel = state.isServerChannel,
            ),
            selfUsername = me?.username,
            onUnpin = model::unpin,
            onDismiss = { showingPins = false },
        )
    }

    if (pickingGif) {
        GifPickerSheet(
            gifs = state.gifs,
            loading = state.gifsLoading,
            onSearch = model::searchGifs,
            onPick = { gif ->
                model.stageGif(gif)
                pickingGif = false
            },
            onDismiss = { pickingGif = false },
        )
    }

    /*
     * An edit, a delete or a pin the server refused, in the server's own
     * words. It is the only thing on this screen that fails leaving no other
     * trace: the message simply does not change, and somebody told nothing
     * tries again.
     */
    state.actionError?.let { error ->
        ActionErrorDialog(error, model::clearActionError)
    }

    /*
     * The sheet hangs off the screen rather than off the row that opened it,
     * so scrolling the list underneath cannot tear it down mid-report. Nothing
     * about the channel travels with it: the server reads the channel, and
     * therefore the server or the conversation this belongs to, off the
     * message itself, which is what stops a client aiming a report at the
     * wrong moderators.
     */
    reporting?.let { message ->
        ReportSheet(
            api = session.api,
            target = ReportTarget.Message(
                messageId = message.id,
                authorName = message.authorName,
            ),
            onDismiss = { reporting = null },
        )
    }
}

/**
 * Who is mid-sentence, on its own strip immediately above the composer.
 *
 * It used to float over the bottom of the transcript, which meant the newest
 * message, the one somebody is most likely reading, was the one it covered.
 * A strip costs a row of height only while somebody is actually typing, and it
 * stands on the composer's own surface so the two read as one piece of chrome
 * rather than as a caption that landed on the wrong sheet.
 */
@Composable
private fun TypingStrip(typing: Set<String>) {
    val names = typing.takeIf { it.isNotEmpty() } ?: return

    Surface(color = lookTokens.composerBar) {
        Text(
            text = if (names.size == 1) {
                stringResource(R.string.chat_typing_one, names.first())
            } else {
                stringResource(R.string.chat_typing_many)
            },
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = Spacing.gutter, vertical = Spacing.xs),
        )
    }
}

/**
 * Consecutive messages from one person within a few minutes lose their header,
 * which is what makes a transcript read as conversation rather than as a log.
 */
private fun shouldGroup(previous: Message?, message: Message): Boolean {
    if (previous == null || previous.authorId != message.authorId) return false
    // A nudge line has no author header to hang a grouped row under.
    if (gg.pqp.app.nudge.Nudge.isNudge(previous) || gg.pqp.app.nudge.Nudge.isNudge(message)) return false
    val a = runCatching { Instant.parse(previous.createdAt) }.getOrNull() ?: return false
    val b = runCatching { Instant.parse(message.createdAt) }.getOrNull() ?: return false
    return b.epochSecond - a.epochSecond in 0..300
}

private val TIME_FORMAT: DateTimeFormatter = DateTimeFormatter.ofPattern("HH:mm")

/**
 * The row that names a day.
 *
 * Between two hairlines rather than on a pill, because a pill is what a message
 * bubble would be and this is not a message: it is the transcript's own rule,
 * the same one the web draws. The time on each message stays where it is; this
 * only says which day those times belong to.
 */
@Composable
private fun DaySeparator(iso: String) {
    val label = when (val day = DayLabels.labelFor(iso)) {
        DayLabel.Today -> stringResource(R.string.chat_day_today)
        DayLabel.Yesterday -> stringResource(R.string.chat_day_yesterday)
        is DayLabel.Dated -> day.text
        null -> return
    }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Spacing.gutter, vertical = Spacing.md)
            .testTag("day-separator"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ChromeDivider(Modifier.weight(1f))
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = Spacing.md),
        )
        ChromeDivider(Modifier.weight(1f))
    }
}

/**
 * Where the replies this reader has not seen start: the web transcript's red
 * rule with its "Novas" label, the one place in a transcript the danger colour
 * is a signpost rather than a warning.
 */
@Composable
private fun NewMessagesDivider() {
    val red = MaterialTheme.colorScheme.error
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = Spacing.gutter, end = Spacing.gutter, top = Spacing.sm, bottom = Spacing.xs)
            .testTag("chat.newDivider"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            Modifier
                .weight(1f)
                .height(Sizes.hairline)
                .background(red),
        )
        Text(
            text = stringResource(R.string.chat_new_divider),
            style = MaterialTheme.typography.labelMedium,
            color = red,
            modifier = Modifier.padding(start = Spacing.sm),
        )
    }
}

/** The floating "↓ 5 novas" that takes the reader back to the divider. */
@Composable
private fun JumpToNewPill(
    visible: Boolean,
    count: Int,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    /** Words instead of the "N novas" count, for the jump back to the newest message. */
    label: String? = null,
) {
    AnimatedVisibility(
        visible = visible,
        enter = androidx.compose.animation.fadeIn(tween(Motion.QUICK_MILLIS)) +
            androidx.compose.animation.slideInVertically { it / 2 },
        exit = androidx.compose.animation.fadeOut(tween(Motion.QUICK_MILLIS)) +
            androidx.compose.animation.slideOutVertically { it / 2 },
        modifier = modifier,
    ) {
        JumpPillBody(count, onClick, label)
    }
}

@Composable
private fun JumpPillBody(count: Int, onClick: () -> Unit, words: String? = null) {
    val label = words ?: androidx.compose.ui.res.pluralStringResource(R.plurals.chat_jump_new, count, count)
    Surface(
        onClick = onClick,
        shape = androidx.compose.foundation.shape.CircleShape,
        color = lookTokens.accentFill,
        contentColor = lookTokens.onAccentFill,
        shadowElevation = 4.dp,
        modifier = Modifier
            .heightIn(min = 40.dp)
            .testTag("chat.jumpNew"),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = Spacing.lg, vertical = Spacing.sm),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                imageVector = PqpIcons.JumpDown,
                contentDescription = null,
                modifier = Modifier.size(16.dp),
            )
            Spacer(Modifier.width(Spacing.xs + 2.dp))
            Text(
                text = label,
                style = MaterialTheme.typography.labelLarge,
            )
        }
    }
}

/**
 * How far in from the page gutter a message's text starts: the avatar, then the
 * gutter between it and the words. Derived rather than written as 48 so that a
 * grouped row, which draws nothing where the avatar was, cannot drift off the
 * column its own header sits on the day somebody changes `Sizes.avatarRow`.
 */
private val TEXT_COLUMN_INSET = Sizes.avatarRow + Spacing.md

/** How far a mention's fill stands in from the edge. The text does not move. */
private val MENTION_ROW_INSET = 8.dp

/**
 * A row the server has not confirmed: dimmed while it is on its way, with a line
 * saying so once that stops being instant, and the way out when it has stopped.
 * A confirmed row ([status] null) is drawn as it always was.
 */
@Composable
private fun UnsentRow(
    status: UnsentStatus?,
    online: Boolean,
    body: String,
    onRetry: () -> Unit,
    onDiscard: () -> Unit,
    content: @Composable () -> Unit,
) {
    if (status == null) {
        content()
        return
    }
    // Not on an ordinary send, which is confirmed before anybody could read it.
    var slow by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        delay(UNSENT_LABEL_DELAY_MS)
        slow = true
    }
    Column(Modifier.fillMaxWidth()) {
        Box(if (status.failed) Modifier else Modifier.alpha(UNSENT_ALPHA)) { content() }
        val line = Modifier.padding(start = Spacing.gutter + TEXT_COLUMN_INSET, end = Spacing.gutter)
        if (status.failed) {
            val context = LocalContext.current
            // Wraps: at large text sizes the three do not fit on one line, and a
            // plain row squeezes the last one letter by letter, then off screen.
            FlowRow(
                modifier = line.testTag("message.unsent.failed"),
                itemVerticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = stringResource(R.string.chat_unsent_failed),
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.error,
                )
                if (status.canRetry) {
                    TextButton(onClick = onRetry, modifier = Modifier.testTag("message.unsent.retry")) {
                        Text(stringResource(R.string.chat_unsent_retry))
                    }
                } else if (body.isNotEmpty()) {
                    TextButton(
                        onClick = {
                            context.getSystemService(android.content.ClipboardManager::class.java)
                                ?.setPrimaryClip(android.content.ClipData.newPlainText("pqp", body))
                        },
                    ) { Text(stringResource(R.string.chat_unsent_copy)) }
                }
                TextButton(onClick = onDiscard, modifier = Modifier.testTag("message.unsent.delete")) {
                    Text(stringResource(R.string.chat_unsent_delete))
                }
            }
        } else if (slow || !online) {
            Text(
                text = stringResource(if (online) R.string.chat_unsent_sending else R.string.chat_unsent_offline),
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = line.testTag("message.unsent.pending"),
            )
        }
    }
}

private const val UNSENT_ALPHA = 0.55f
private const val UNSENT_LABEL_DELAY_MS = 3_000L

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun MessageRow(
    message: Message,
    grouped: Boolean,
    /** The reader's own `username`, so a mention of them can be marked. */
    selfUsername: String?,
    /** The reader's id, so a voice note of theirs knows it is theirs. */
    selfId: String?,
    onOpenActions: () -> Unit,
    onToggleReaction: (String) -> Unit,
    api: ApiClient,
    /** A short tag after the author's name ("OP" in a forum post). */
    badge: String? = null,
    /** The success edge: the reply a forum post marked as its answer. */
    highlighted: Boolean = false,
    /** Written by a server bot: BOT and BETA ride beside the name. */
    serverBot: Boolean = false,
    /** A server bot that is no longer a member: "removido" in place of BETA. */
    botGone: Boolean = false,
    /** A jump link just landed here: a wash of the signal colour that fades out. */
    flash: Boolean = false,
) {
    if (message.blocked) return
    val flashWash by androidx.compose.animation.animateColorAsState(
        targetValue = if (flash) {
            MaterialTheme.colorScheme.primary.copy(alpha = 0.16f)
        } else {
            MaterialTheme.colorScheme.primary.copy(alpha = 0f)
        },
        animationSpec = tween(if (flash) Motion.QUICK_MILLIS else FLASH_FADE_MILLIS),
        label = "message-flash",
    )

    // `onLongClickLabel` is what puts the gesture in TalkBack's actions menu,
    // which is the only place it is discoverable without a visible affordance.
    val longPressLabel = stringResource(R.string.chat_message_actions)
    val success = gg.pqp.app.onboarding.ui.successColor()
    val tokens = lookTokens
    // Only the new look marks the row; in today's it is null and nothing below moves.
    val named = tokens.mentionRow != null &&
        remember(message, selfUsername, selfId) { gg.pqp.app.ui.chat.MentionsYou.check(message, selfUsername, selfId) }
    val inset = if (named) MENTION_ROW_INSET else 0.dp
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .then(
                if (named) {
                    Modifier
                        // Off the row above, or a reaction pill there touches the fill.
                        .padding(start = inset, end = inset, top = Spacing.xs)
                        .clip(MaterialTheme.shapes.medium)
                        .background(tokens.mentionRow ?: Color.Transparent)
                        .drawBehind {
                            drawRect(tokens.mentionBar, size = size.copy(width = 2.dp.toPx()))
                        }
                        .testTag("message.mentionsYou")
                } else {
                    Modifier
                },
            )
            .background(flashWash)
            .then(
                if (highlighted) {
                    Modifier
                        .background(success.copy(alpha = 0.08f))
                        .drawBehind {
                            drawRect(success, size = size.copy(width = 3.dp.toPx()))
                        }
                        .testTag("message.answer")
                } else {
                    Modifier
                },
            )
            .combinedClickable(
                onClick = {},
                onLongClick = onOpenActions,
                onLongClickLabel = longPressLabel,
            )
            // Above only. A transcript's rhythm is the gap before a new
            // speaker, and padding both ends doubles every one of those gaps
            // into something that reads as a list of cards.
            .padding(
                start = Spacing.gutter - inset,
                end = Spacing.gutter - inset,
                top = if (grouped) 2.dp else Spacing.xs + 2.dp,
                // Inside its own fill the text needs the same air below.
                bottom = if (!named) 0.dp else if (grouped) 2.dp else Spacing.xs + 2.dp,
            ),
    ) {
        if (grouped) {
            Spacer(Modifier.width(TEXT_COLUMN_INSET))
        } else {
            Avatar(
                name = message.authorName,
                url = message.authorAvatarUrl,
                size = Sizes.avatarRow,
                // The id, not the name. Two people called "Ana" are two
                // colours, and one person who renames themselves keeps theirs.
                seed = message.authorId,
            )
            Spacer(Modifier.width(Spacing.md))
        }

        Column(Modifier.weight(1f)) {
            if (!grouped) {
                Row(verticalAlignment = Alignment.Bottom) {
                    Text(
                        text = message.authorName,
                        style = MaterialTheme.typography.titleSmall,
                    )
                    if (serverBot) {
                        Spacer(Modifier.width(Spacing.xs + 2.dp))
                        gg.pqp.app.bots.ui.ServerBotTags(gone = botGone)
                    }
                    if (badge != null) {
                        Spacer(Modifier.width(Spacing.xs + 2.dp))
                        Text(
                            text = badge,
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.primary,
                            modifier = Modifier
                                .border(
                                    Sizes.hairline,
                                    MaterialTheme.colorScheme.primary.copy(alpha = 0.5f),
                                    MaterialTheme.shapes.extraSmall,
                                )
                                .padding(horizontal = 4.dp)
                                .testTag("message.badge"),
                        )
                    }
                    if (message.isWebhook) {
                        // Says the name is a feed's, not a person's: the web
                        // and iOS tag every webhook row the same way.
                        Spacer(Modifier.width(Spacing.xs + 2.dp))
                        Text(
                            text = stringResource(R.string.chat_webhook_badge),
                            style = MaterialTheme.typography.labelSmall,
                            color = lookTokens.onAccentFill,
                            modifier = Modifier
                                .background(lookTokens.accentFill, MaterialTheme.shapes.extraSmall)
                                .padding(horizontal = 4.dp)
                                .testTag("message.webhook"),
                        )
                    }
                    if (message.pinnedAt != null) {
                        Spacer(Modifier.width(Spacing.sm))
                        Icon(
                            imageVector = PqpIcons.Pin,
                            contentDescription = stringResource(R.string.chat_pinned),
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.size(14.dp),
                        )
                    }
                    Spacer(Modifier.width(Spacing.sm))
                    Text(
                        text = formatTime(message.createdAt),
                        // Tabular, because a column of clock times beside a
                        // column of names is exactly the case proportional
                        // digits ruin: 11:11 and 10:04 should be the same width.
                        //
                        // `labelMedium`, not `labelSmall`: the small role
                        // carries 1.1sp of tracking because it is the app's
                        // uppercase section rule, and that tracking on a
                        // lowercase 12:04 reads as a gap between the digits.
                        style = MaterialTheme.typography.labelMedium
                            .copy(fontFeatureSettings = TabularFigures),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Spacer(Modifier.height(2.dp))
            }

            // A reply to a story: the quote, with the picture only while the
            // story lives and a hatched plate after.
            message.storyId?.let { storyId ->
                gg.pqp.app.stories.ui.StoryQuote(
                    api = api,
                    storyId = storyId,
                    mine = selfId != null && message.authorId == selfId,
                )
            }

            message.replyTo?.let { reply ->
                Row(
                    modifier = Modifier
                        .height(IntrinsicSize.Min)
                        .padding(bottom = 2.dp)
                        .testTag("message.reply"),
                ) {
                    // The rule is what says "quoted" rather than "first
                    // sentence". `primaryContainer` is the scheme's spelling of
                    // SignalDim, so it dims with the palette in light mode
                    // instead of staying a dark lime on white paper.
                    Box(
                        Modifier
                            .width(2.dp)
                            .fillMaxHeight()
                            .background(MaterialTheme.colorScheme.primaryContainer),
                    )
                    Spacer(Modifier.width(Spacing.sm))
                    Text(
                        text = "${reply.authorName.orEmpty()} ${gg.pqp.app.core.CustomEmoji.asText(reply.excerpt)}".trim(),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }

            // A body that is nothing but a GIF link is the picture, not the
            // link. Both other clients do this (`gifMessageMedia` on the web),
            // and without it a pasted Tenor URL reads on Android as a hundred
            // characters of text where everyone else sees a GIF move. See
            // `GifLinks` for the allowlist and why there is one.
            val gifBody = remember(message.body) { GifLinks.mediaBody(message.body) }

            val forward = message.forward
            if (forward != null) {
                // Encaminhar: the forwarder's own words (never the server's
                // fallback line, which only exists for clients with no card)
                // and the card under them. Nothing in the snapshot is
                // re-resolved, so no mention in it pings or links.
                val comment = remember(message.body, forward) { forwarderComment(message.body, forward) }
                if (comment.isNotEmpty() || message.editedAt != null) {
                    MessageBody(
                        body = comment,
                        editedMark = message.editedAt?.let { stringResource(R.string.chat_edited) },
                        selfUsername = selfUsername,
                    )
                }
                Spacer(Modifier.height(Spacing.xs))
                ForwardCard(forward)
            } else if (gifBody != null) {
                Spacer(Modifier.height(Spacing.xs))
                InlineGif(gifBody, onLongPress = onOpenActions)
            } else if (message.chance != null) {
                Spacer(Modifier.height(Spacing.xs))
                ChanceCard(message.chance)
            } else if (message.body.isNotEmpty()) {
                // A Baú post address on this instance is drawn as a card. While
                // the card loads, and once it is shown, the raw URL is hidden
                // (the words around it stay); when the server says the reader
                // may not see the post, the message is exactly what it was.
                val bauSelection = remember(message.body) { BauShare.select(message.body) }
                val bauCard = rememberBauCardState(api, bauSelection)
                val openBau = LocalOpenBauPost.current
                val shownBody = when {
                    bauSelection == null || bauCard is BauCardState.Unavailable -> message.body
                    bauSelection.linkOnly -> ""
                    else -> BauShare.stripLink(message.body, bauSelection.link)
                }
                if (shownBody.isNotEmpty() || message.editedAt != null) {
                    MessageBody(
                        body = MissedCallText.shown(shownBody, stringResource(R.string.dms_missed_call)),
                        editedMark = message.editedAt?.let { stringResource(R.string.chat_edited) },
                        selfUsername = selfUsername,
                    )
                }
                when (bauCard) {
                    is BauCardState.Loading -> {
                        Spacer(Modifier.height(Spacing.xs))
                        BauPostCardSkeleton()
                    }
                    is BauCardState.Ready -> {
                        Spacer(Modifier.height(Spacing.xs))
                        BauPostCardView(
                            card = bauCard.card,
                            onOpen = {
                                openBau(
                                    BauPostTarget(
                                        BauPostRef(bauCard.card.serverId, bauCard.card.postId),
                                        bauCard.card.serverName,
                                    ),
                                )
                            },
                        )
                    }
                    else -> Unit
                }
            }

            message.attachments.forEach { attachment ->
                Spacer(Modifier.height(Spacing.sm))
                MessageAttachment(
                    attachment = attachment,
                    api = api,
                    voiceNote = VoiceNoteContext(
                        messageId = message.id,
                        channelId = message.channelId,
                        authorId = message.authorId,
                        authorName = message.authorName,
                        isMine = selfId != null && message.authorId == selfId,
                    ),
                    onLongPress = onOpenActions,
                )
            }

            // What a webhook sent beside its text: an RSS item's card under a
            // feed post (forum QA P20).
            message.webhookEmbeds.forEach { embed ->
                WebhookEmbedCard(embed)
            }

            ReactionRow(message.reactions, onToggleReaction)
        }
    }
}

/**
 * The pills under a message.
 *
 * A `FlowRow` because the count is unbounded: eight people can each pick a
 * different emoji, and a single row would push the last of them off the screen
 * on a phone. Nothing is drawn at all when there are none, so an ordinary
 * transcript is exactly as dense as it was.
 *
 * Tapping a pill toggles that emoji, which is the whole interaction. Adding a
 * *new* one lives behind the long press, because a phone has no hover and an
 * always-visible "add reaction" button on every line is a button on every line.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ReactionRow(reactions: List<Reaction>, onToggle: (String) -> Unit) {
    if (reactions.isEmpty()) return

    FlowRow(
        modifier = Modifier.padding(top = Spacing.xs),
        horizontalArrangement = Arrangement.spacedBy(Spacing.xs),
        verticalArrangement = Arrangement.spacedBy(Spacing.xs),
    ) {
        reactions.forEach { reaction ->
            val mine = reaction.me
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier
                    .clip(lookTokens.reactionShape)
                    .background(if (mine) lookTokens.reactionMine else lookTokens.reaction)
                    .border(
                        width = Sizes.hairline,
                        // Ours is outlined as well as filled. Fill alone is not
                        // enough of a difference at this size, and "did my
                        // reaction land" is the only question this control has
                        // to answer.
                        color = if (mine) {
                            MaterialTheme.colorScheme.primary
                        } else {
                            lookTokens.reactionEdge
                        },
                        shape = lookTokens.reactionShape,
                    )
                    .clickable { onToggle(reaction.emoji) }
                    .padding(horizontal = Spacing.sm, vertical = 2.dp),
            ) {
                Text(text = reaction.emoji, style = MaterialTheme.typography.bodySmall)
                Spacer(Modifier.width(Spacing.xs))
                Text(
                    text = reaction.count.toString(),
                    style = MaterialTheme.typography.labelSmall,
                    color = if (mine) {
                        lookTokens.onReactionMine
                    } else {
                        MaterialTheme.colorScheme.onSurfaceVariant
                    },
                )
            }
        }
    }
}

/**
 * What a long press on a message offers.
 *
 * Two things, and the second is not optional: Play requires a way to report
 * user-generated content from inside the app, so "Report message" is a labelled
 * row rather than an icon somewhere in the emoji strip.
 *
 * The quick set is [QUICK_REACTIONS], which is the web client's list in the web
 * client's order. A channel with two clients in it must not have two different
 * vocabularies.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
private fun MessageActionsSheet(
    message: Message,
    canEdit: Boolean,
    canDelete: Boolean,
    canPin: Boolean,
    onReact: (String) -> Unit,
    onReply: () -> Unit,
    onEdit: () -> Unit,
    onDelete: () -> Unit,
    onTogglePin: () -> Unit,
    onReport: () -> Unit,
    onDismiss: () -> Unit,
    onMessageAuthor: (() -> Unit)? = null,
    /** Encaminhar. Null hides the row: a conversation, the flag off, nothing to show. */
    onForward: (() -> Unit)? = null,
    /** What the surface adds ([ChatExtras.messageActions]), right after Reply. */
    extraActions: List<ChatMessageAction> = emptyList(),
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    // A nudge line: delete and report only (`MessagePermissions.isSystemLine`).
    val systemLine = MessagePermissions.isSystemLine(message)
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        modifier = Modifier.testTag("message.actions"),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(bottom = Spacing.lg),
        ) {
            if (!systemLine) {
                FlowRow(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = Spacing.gutter),
                    horizontalArrangement = Arrangement.spacedBy(Spacing.sm),
                    verticalArrangement = Arrangement.spacedBy(Spacing.sm),
                ) {
                    QUICK_REACTIONS.forEach { emoji ->
                        val mine = message.reactions.any { it.emoji == emoji && it.me }
                        Box(
                            contentAlignment = Alignment.Center,
                            modifier = Modifier
                                .size(48.dp)
                                .clip(MaterialTheme.shapes.small)
                                .background(
                                    if (mine) {
                                        MaterialTheme.colorScheme.primaryContainer
                                    } else {
                                        lookTokens.reaction
                                    },
                                )
                                .clickable { onReact(emoji) },
                        ) {
                            Text(text = emoji, style = MaterialTheme.typography.titleMedium)
                        }
                    }
                }

                Spacer(Modifier.height(Spacing.md))
                ChromeDivider()

                SheetAction(
                    icon = PqpIcons.Reply,
                    label = stringResource(R.string.chat_reply),
                    testTag = "message.reply-action",
                    onClick = onReply,
                )
                if (onForward != null) {
                    SheetAction(
                        icon = PqpIcons.ForwardMessage,
                        label = stringResource(R.string.forward_action),
                        testTag = "message.forward",
                        onClick = onForward,
                    )
                }
                extraActions.forEach { action ->
                    SheetAction(
                        icon = action.icon,
                        label = action.label,
                        testTag = action.testTag,
                        onClick = action.onClick,
                    )
                }
                if (onMessageAuthor != null) {
                    SheetAction(
                        icon = PqpIcons.Messages,
                        label = stringResource(R.string.conversas_message_author, message.authorName),
                        testTag = "message.dm-author",
                        onClick = onMessageAuthor,
                    )
                }
            }
            if (canEdit) {
                SheetAction(
                    icon = PqpIcons.Edit,
                    label = stringResource(R.string.chat_edit),
                    testTag = "message.edit",
                    onClick = onEdit,
                )
            }
            if (canPin && !systemLine) {
                SheetAction(
                    icon = if (message.pinnedAt == null) PqpIcons.Pin else PqpIcons.Unpin,
                    label = stringResource(
                        if (message.pinnedAt == null) R.string.chat_pin else R.string.chat_unpin,
                    ),
                    testTag = "message.pin",
                    onClick = onTogglePin,
                )
            }
            if (canDelete) {
                SheetAction(
                    icon = PqpIcons.Delete,
                    label = stringResource(R.string.chat_delete),
                    testTag = "message.delete",
                    destructive = true,
                    onClick = onDelete,
                )
            }
            SheetAction(
                icon = PqpIcons.Warning,
                label = stringResource(R.string.report_message_long_press),
                testTag = "message.report",
                onClick = onReport,
            )
        }
    }
}

private fun formatTime(iso: String): String = runCatching {
    // The server emits `Date.toISOString()`, which always carries
    // milliseconds. `Instant.parse` handles that; a formatter pinned to
    // seconds would fail on literally every message.
    Instant.parse(iso).atZone(ZoneId.systemDefault()).format(TIME_FORMAT)
}.getOrDefault("")

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Composer(
    value: TextFieldValue,
    onValueChange: (TextFieldValue) -> Unit,
    onSend: () -> Unit,
    /** An edit sends a tick rather than a paper plane: it changes, not adds. */
    editing: Boolean,
    gifsEnabled: Boolean,
    onOpenGifs: () -> Unit,
    focusRequester: FocusRequester,
    attachmentsEnabled: Boolean,
    attachments: List<PendingAttachment>,
    refusal: AttachmentRefusal?,
    sendRefusal: SendRefusal?,
    holdUntilMs: Long,
    maxAttachmentBytes: Long,
    onAttach: (String) -> Unit,
    onRemoveAttachment: (String) -> Unit,
    onRetryAttachment: (String) -> Unit,
    voiceNotesEnabled: Boolean,
    recording: RecordingUi,
    discardedNote: DiscardedNote?,
    onStartRecording: () -> Boolean,
    onLockRecording: () -> Unit,
    onCancelRecording: () -> Unit,
    onFinishRecording: () -> Unit,
    onTogglePauseRecording: () -> Unit,
    onUndoDiscard: () -> Unit,
    /** The placeholder, when the surface has a better one than "Message". */
    hint: String? = null,
) {
    // The slow mode countdown, ticked here because a number that changes while
    // somebody looks at it has to be redrawn by something, and the view model
    // only knows when the wait ends. Re-read four times a second so the label
    // never shows a second that has already gone; the loop exits with the
    // wait, so an idle composer costs nothing.
    var now by remember { mutableLongStateOf(SystemClock.elapsedRealtime()) }
    LaunchedEffect(holdUntilMs) {
        now = SystemClock.elapsedRealtime()
        while (holdUntilMs > now) {
            delay(250)
            now = SystemClock.elapsedRealtime()
        }
    }
    val waitSeconds = ChatViewModel.remainingWaitSeconds(holdUntilMs, now)

    // Whether there is anything to send, which is the one thing this whole
    // surface animates on. It is no longer "is there text": a message may be
    // nothing but a picture, and it may not go while an upload is still
    // running or has failed, or while slow mode is counting down.
    val readiness = composerReadiness(value.text, attachments)
    val active = readiness == ComposerReadiness.Ready && waitSeconds == 0

    // `OpenMultipleDocuments` rather than `PickVisualMedia`: the allowlist is
    // not only pictures, and a chat app that can send a photo but not a PDF has
    // solved the easy half. The MIME filter is the allowlist itself, so the
    // picker refuses what the server would refuse, in the place where a refusal
    // is still just a greyed-out file.
    val picker = rememberLauncherForActivityResult(
        ActivityResultContracts.OpenMultipleDocuments(),
    ) { uris ->
        uris.take(MAX_ATTACHMENTS_PER_MESSAGE).forEach { onAttach(it.toString()) }
    }
    val sendContainer by animateColorAsState(
        targetValue = if (active) {
            lookTokens.accentFill
        } else {
            MaterialTheme.colorScheme.surfaceContainerHigh
        },
        animationSpec = tween(Motion.QUICK_MILLIS),
        label = "composer-send-container",
    )
    val sendContent by animateColorAsState(
        targetValue = if (active) {
            lookTokens.onAccentFill
        } else {
            MaterialTheme.colorScheme.onSurfaceVariant
        },
        animationSpec = tween(Motion.QUICK_MILLIS),
        label = "composer-send-content",
    )

    // Voice notes. The microphone takes the send button's place while there is
    // nothing to send, and keeps its place in the tree for the whole hold: it is
    // the node reading the finger, and a node that leaves mid-gesture ends it.
    val askMic = rememberMicrophoneAsk()
    val voiceDraft = attachments.firstOrNull { it.isVoiceNote }
    val recordingActive = recording as? RecordingUi.Active
    val holding = recordingActive != null && !recordingActive.locked
    val micSlot = voiceNotesEnabled && !editing && voiceDraft == null && waitSeconds == 0 &&
        (readiness == ComposerReadiness.Empty || holding)
    var cancelProgress by remember { mutableFloatStateOf(0f) }
    var lockProgress by remember { mutableFloatStateOf(0f) }

    Surface(color = lookTokens.composerBar) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .imePadding()
                .navigationBarsPadding(),
        ) {
            SendRefusalLine(sendRefusal, waitSeconds)
            AttachmentRefusalLine(refusal, maxAttachmentBytes)
            DiscardedStrip(discardedNote, onUndoDiscard)
            AttachmentStrip(attachments.filterNot { it.isVoiceNote }, onRemoveAttachment, onRetryAttachment)
            if (recordingActive != null && recordingActive.locked) {
                LockedRecordingPanel(
                    active = recordingActive,
                    onDiscard = onCancelRecording,
                    onTogglePause = onTogglePauseRecording,
                    onSend = onFinishRecording,
                    modifier = Modifier.padding(horizontal = Spacing.md, vertical = Spacing.sm),
                )
            } else Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Spacing.md, vertical = Spacing.sm),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Spacing.sm),
            ) {
            if (attachmentsEnabled && !holding && voiceDraft == null) {
                IconButton(
                    onClick = { picker.launch(ATTACHMENT_MIME_ALLOWLIST.toTypedArray()) },
                    enabled = attachments.size < MAX_ATTACHMENTS_PER_MESSAGE,
                    modifier = Modifier.testTag("composer.attach"),
                ) {
                    Icon(
                        PqpIcons.Attach,
                        contentDescription = stringResource(R.string.chat_attach),
                        modifier = Modifier.size(Sizes.iconAction),
                    )
                }
            }
            // A GIF is not an upload and does not need object storage: the
            // bytes stay with the provider and the server mints a row that
            // points at them. So this button is gated on the GIF key alone,
            // never on `attachmentsEnabled`.
            if (gifsEnabled && !holding && voiceDraft == null) {
                IconButton(
                    onClick = onOpenGifs,
                    enabled = attachments.size < MAX_ATTACHMENTS_PER_MESSAGE,
                    modifier = Modifier.testTag("composer.gif"),
                ) {
                    Icon(
                        PqpIcons.Gif,
                        contentDescription = stringResource(R.string.chat_gif),
                        modifier = Modifier.size(Sizes.iconAction),
                    )
                }
            }
            if (recordingActive != null && !recordingActive.locked) {
                RecordingBar(recordingActive, cancelProgress, Modifier.weight(1f))
            } else if (voiceDraft != null) {
                VoiceDraftChip(
                    attachment = voiceDraft,
                    onRetry = { onRetryAttachment(voiceDraft.localId) },
                    onRemove = { onRemoveAttachment(voiceDraft.localId) },
                    modifier = Modifier.weight(1f),
                )
            } else TextField(
                value = value,
                onValueChange = onValueChange,
                placeholder = {
                    Text(
                        text = hint ?: stringResource(R.string.chat_composer_hint),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        style = MaterialTheme.typography.bodyLarge,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                },
                modifier = Modifier
                    .weight(1f)
                    .focusRequester(focusRequester)
                    // Material floors a text field at 56dp, which is a form
                    // field's height and half again what one line of 15sp
                    // needs. The floor is only applied when nothing above has
                    // asked for a minimum, so asking for one here is how the
                    // pill gets to be the height of its own contents.
                    .heightIn(min = 44.dp)
                    .then(
                        if (lookTokens.composerEdge == Color.Transparent) {
                            Modifier
                        } else {
                            Modifier.border(Sizes.hairline, lookTokens.composerEdge, MaterialTheme.shapes.extraLarge)
                        },
                    )
                    .testTag("composer.input"),
                textStyle = MaterialTheme.typography.bodyLarge,
                maxLines = 6,
                shape = MaterialTheme.shapes.extraLarge,
                colors = TextFieldDefaults.colors(
                    // One container colour in every state. A field that changes
                    // shade on focus is a second thing moving on a surface that
                    // already has the send button waking up on it.
                    focusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                    unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                    disabledContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                    focusedTextColor = MaterialTheme.colorScheme.onSurface,
                    unfocusedTextColor = MaterialTheme.colorScheme.onSurface,
                    cursorColor = MaterialTheme.colorScheme.primary,
                    focusedIndicatorColor = Color.Transparent,
                    unfocusedIndicatorColor = Color.Transparent,
                    disabledIndicatorColor = Color.Transparent,
                ),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                keyboardActions = KeyboardActions(onSend = { onSend() }),
            )
            if (micSlot) MicHoldButton(
                holding = holding,
                lockProgress = lockProgress,
                onPress = { askMic() && onStartRecording() },
                onLock = onLockRecording,
                onCancel = onCancelRecording,
                onSend = onFinishRecording,
                onProgress = { cancel, lock ->
                    cancelProgress = cancel
                    lockProgress = lock
                },
            ) else FilledIconButton(
                onClick = onSend,
                // `readiness`, not "is there text". A message may be nothing
                // but a picture, and it may not go while an upload is still
                // running. Gating this on the draft alone painted the button
                // lime for an attachment-only message and then swallowed every
                // tap on it, which is the worst of both answers.
                enabled = active,
                modifier = Modifier.testTag("composer.send"),
                // The disabled pair is the same animated pair on purpose. The
                // button is disabled exactly while there is nothing to send,
                // and Material's default disabled fill is a translucent grey
                // that reads as broken rather than as waiting.
                colors = IconButtonDefaults.filledIconButtonColors(
                    containerColor = sendContainer,
                    contentColor = sendContent,
                    disabledContainerColor = sendContainer,
                    disabledContentColor = sendContent,
                ),
            ) {
                Icon(
                    if (editing) PqpIcons.Confirm else PqpIcons.Send,
                    contentDescription = stringResource(
                        if (editing) R.string.chat_edit_save else R.string.chat_send,
                    ),
                    modifier = Modifier.size(Sizes.iconAction),
                )
            }
            }
        }
    }
}

/**
 * Why the last send did not land, or how long until the next one may.
 *
 * On the composer for the reason [AttachmentRefusalLine] is: it is about the
 * box the person is looking at. The wait wins over a stale reason, because
 * while it is counting the number is the useful sentence; once it reaches
 * zero the view model clears a wait-shaped refusal and the line goes away on
 * its own. A `sanction-notice` is rendered verbatim: the server wrote that
 * sentence in the person's language, and a client that shows nothing but the
 * string is a correct client.
 */
@Composable
private fun SendRefusalLine(refusal: SendRefusal?, waitSeconds: Int) {
    val rateLimited = refusal is SendRefusal.Rejected && refusal.reason == MessageRejectReason.RateLimited
    val text = when {
        waitSeconds > 0 && rateLimited -> stringResource(R.string.chat_reject_rate_limited_wait, waitSeconds)
        waitSeconds > 0 -> stringResource(R.string.chat_slow_mode_wait, waitSeconds)
        refusal is SendRefusal.Sanctioned -> refusal.message
        refusal is SendRefusal.Rejected -> when (refusal.reason) {
            MessageRejectReason.RateLimited -> stringResource(R.string.chat_reject_rate_limited)
            MessageRejectReason.NoAccess -> stringResource(R.string.chat_reject_no_access)
            MessageRejectReason.CannotSend -> stringResource(R.string.chat_reject_cannot_send)
            MessageRejectReason.Undeliverable -> stringResource(R.string.chat_reject_undeliverable)
            MessageRejectReason.SlowMode -> stringResource(R.string.chat_reject_slow_mode)
            MessageRejectReason.Automod -> refusal.message ?: stringResource(R.string.chat_reject_automod)
            MessageRejectReason.DatabaseUnavailable -> stringResource(R.string.chat_reject_database_unavailable)
            MessageRejectReason.Locked -> stringResource(R.string.chat_reject_locked)
            null -> stringResource(R.string.chat_reject_generic)
        }
        else -> ""
    }
    AnimatedVisibility(
        visible = text.isNotEmpty(),
        enter = expandVertically(),
        exit = shrinkVertically(),
    ) {
        Text(
            text = text,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.error,
            modifier = Modifier
                .padding(start = Spacing.md, end = Spacing.md, top = Spacing.sm)
                .testTag("composer.refusal"),
        )
    }
}

/**
 * Why the last pick did not become an attachment.
 *
 * On the composer rather than in a snackbar: the refusal is about the thing the
 * person is looking at, and a snackbar that has already gone by the time they
 * look up answers nothing. Every branch names the actual limit, because "that
 * did not work" is the sentence this line exists to replace.
 */
@Composable
private fun AttachmentRefusalLine(refusal: AttachmentRefusal?, maxAttachmentBytes: Long) {
    AnimatedVisibility(
        visible = refusal != null,
        enter = expandVertically(),
        exit = shrinkVertically(),
    ) {
        Text(
            text = when (refusal) {
                AttachmentRefusal.TooLarge -> stringResource(
                    R.string.chat_attachment_too_large,
                    formatAttachmentSize(maxAttachmentBytes),
                )

                AttachmentRefusal.UnsupportedType ->
                    stringResource(R.string.chat_attachment_unsupported)

                AttachmentRefusal.TooMany -> stringResource(
                    R.string.chat_attachment_too_many,
                    MAX_ATTACHMENTS_PER_MESSAGE,
                )

                AttachmentRefusal.Unreadable, null ->
                    stringResource(R.string.chat_attachment_unreadable)
            },
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.error,
            modifier = Modifier.padding(
                start = Spacing.md,
                end = Spacing.md,
                top = Spacing.sm,
            ),
        )
    }
}

/**
 * The files waiting to go, above the box they will go with.
 *
 * A row that scrolls rather than a grid that grows: the composer must not eat
 * the transcript, and ten attachments is a legal message. Each chip carries its
 * own state, because they upload independently and one failing says nothing
 * about the rest.
 */
@Composable
private fun AttachmentStrip(
    attachments: List<PendingAttachment>,
    onRemove: (String) -> Unit,
    onRetry: (String) -> Unit,
) {
    AnimatedVisibility(
        visible = attachments.isNotEmpty(),
        enter = expandVertically(),
        exit = shrinkVertically(),
    ) {
        LazyRow(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = Spacing.md, vertical = Spacing.sm),
            horizontalArrangement = Arrangement.spacedBy(Spacing.sm),
        ) {
            items(attachments, key = { it.localId }) { attachment ->
                AttachmentChip(attachment, onRemove, onRetry)
            }
        }
    }
}

@Composable
private fun AttachmentChip(
    attachment: PendingAttachment,
    onRemove: (String) -> Unit,
    onRetry: (String) -> Unit,
) {
    val shape = MaterialTheme.shapes.medium
    Surface(
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        shape = shape,
        modifier = Modifier
            .heightIn(min = 56.dp)
            // Tapping a failed chip retries it. Nothing else about a chip is
            // tappable, so the gesture is unambiguous and the alternative is
            // making somebody remove and re-pick the same file.
            .clickable(enabled = attachment.failed) { onRetry(attachment.localId) },
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Spacing.sm),
            modifier = Modifier.padding(
                start = if (attachment.isImage) 0.dp else Spacing.md,
                end = Spacing.xs,
            ),
        ) {
            if (attachment.isImage) {
                // The local URI, not a presigned GET: the bytes are on the
                // phone and this is drawn before anything has been uploaded.
                AsyncImage(
                    model = attachment.uri,
                    contentDescription = attachment.filename,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier
                        .size(56.dp)
                        .clip(shape),
                )
            }
            Column(
                modifier = Modifier
                    .widthIn(max = 160.dp)
                    .padding(vertical = Spacing.sm),
            ) {
                Text(
                    text = attachment.filename,
                    style = MaterialTheme.typography.bodySmall,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = when {
                        attachment.failed -> stringResource(R.string.chat_attachment_failed)
                        attachment.uploading -> stringResource(R.string.chat_attachment_uploading)
                        else -> formatAttachmentSize(attachment.byteSize)
                    },
                    style = MaterialTheme.typography.labelSmall,
                    color = if (attachment.failed) {
                        MaterialTheme.colorScheme.error
                    } else {
                        MaterialTheme.colorScheme.onSurfaceVariant
                    },
                    maxLines = 1,
                )
            }
            when {
                attachment.uploading -> CircularProgressIndicator(
                    strokeWidth = 2.dp,
                    modifier = Modifier.size(Sizes.iconInline),
                )

                attachment.failed -> Icon(
                    PqpIcons.Retry,
                    contentDescription = stringResource(
                        R.string.chat_attachment_retry,
                        attachment.filename,
                    ),
                    tint = MaterialTheme.colorScheme.error,
                    modifier = Modifier.size(Sizes.iconInline),
                )

                else -> Unit
            }
            IconButton(onClick = { onRemove(attachment.localId) }) {
                Icon(
                    PqpIcons.Close,
                    contentDescription = stringResource(
                        R.string.chat_attachment_remove,
                        attachment.filename,
                    ),
                    tint = LocalContentColor.current,
                    modifier = Modifier.size(Sizes.iconInline),
                )
            }
        }
    }
}

/** One labelled row in the message sheet. The label is the affordance. */
@Composable
internal fun SheetAction(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    label: String,
    testTag: String,
    destructive: Boolean = false,
    onClick: () -> Unit,
) {
    val tint = if (destructive) {
        MaterialTheme.colorScheme.error
    } else {
        MaterialTheme.colorScheme.onSurfaceVariant
    }
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = Spacing.gutter, vertical = Spacing.md)
            .testTag(testTag),
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = tint,
            modifier = Modifier.size(Sizes.iconAction),
        )
        Spacer(Modifier.width(Spacing.md))
        Text(
            text = label,
            style = MaterialTheme.typography.bodyLarge,
            color = if (destructive) MaterialTheme.colorScheme.error else LocalContentColor.current,
        )
    }
}

/**
 * What the next send is for, when it is not a new message.
 *
 * Above the composer and on its surface, the same place the typing strip
 * stands, because both answer "what is this box about to do". Without it a
 * reply is invisible until it lands quoting something, and an edit is
 * indistinguishable from a draft that mysteriously filled itself in.
 */
@Composable
private fun ComposerTargetStrip(target: ComposerTarget, onCancel: () -> Unit) {
    val label = when (target) {
        is ComposerTarget.Reply -> stringResource(R.string.chat_replying_to, target.to.authorName)
        is ComposerTarget.Edit -> stringResource(R.string.chat_editing)
        ComposerTarget.New -> return
    }

    Surface(color = MaterialTheme.colorScheme.surfaceContainer) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = Spacing.gutter, end = Spacing.sm)
                .testTag("composer.target"),
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            IconButton(onClick = onCancel, modifier = Modifier.testTag("composer.target.cancel")) {
                Icon(
                    PqpIcons.Close,
                    contentDescription = stringResource(R.string.chat_cancel),
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.size(Sizes.iconInline),
                )
            }
        }
    }
}

/**
 * The names `@` can complete to, immediately above the composer.
 *
 * A strip rather than a popup: a popup on a phone is drawn over the keyboard
 * or over the transcript, and this has to sit between the two. It draws
 * nothing at all when there is no active token, so an ordinary composer is
 * exactly as tall as it was.
 */
@Composable
private fun MentionMenu(matches: List<MentionCandidate>, onPick: (MentionCandidate) -> Unit) {
    if (matches.isEmpty()) return

    Surface(color = MaterialTheme.colorScheme.surfaceContainer) {
        Column(Modifier.fillMaxWidth().testTag("composer.mentions")) {
            ChromeDivider()
            matches.forEach { candidate ->
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { onPick(candidate) }
                        .padding(horizontal = Spacing.gutter, vertical = Spacing.sm),
                ) {
                    Avatar(
                        name = candidate.displayName,
                        url = candidate.avatarUrl,
                        size = Sizes.avatarSmall,
                        seed = candidate.id,
                    )
                    Spacer(Modifier.width(Spacing.md))
                    Text(
                        text = candidate.nickname?.takeIf { it.isNotBlank() } ?: candidate.displayName,
                        style = MaterialTheme.typography.bodyLarge,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Spacer(Modifier.width(Spacing.sm))
                    // The username, because that is what gets inserted and
                    // what the server resolves. A picker that shows only a
                    // display name is a picker you cannot predict.
                    Text(
                        text = "@${candidate.username.orEmpty()}",
                        style = MaterialTheme.typography.labelMedium,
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
 * What this channel has pinned.
 *
 * Fetched when the sheet opens rather than held with the transcript: pins
 * change rarely and are read rarely, and a channel's pin list is a second
 * page of history nobody asked to load.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PinnedSheet(
    pinned: List<Message>,
    loaded: Boolean,
    canUnpin: Boolean,
    selfUsername: String?,
    onUnpin: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        modifier = Modifier.testTag("chat.pins.sheet"),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(bottom = Spacing.lg),
        ) {
            Text(
                text = stringResource(R.string.chat_pins),
                style = MaterialTheme.typography.titleMedium,
                modifier = Modifier.padding(horizontal = Spacing.gutter, vertical = Spacing.sm),
            )

            when {
                !loaded -> Box(
                    Modifier.fillMaxWidth().padding(Spacing.xl),
                    contentAlignment = Alignment.Center,
                ) { CircularProgressIndicator(Modifier.width(24.dp)) }

                pinned.isEmpty() -> Text(
                    text = stringResource(R.string.chat_pins_empty),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = Spacing.gutter, vertical = Spacing.md),
                )

                else -> LazyColumn(Modifier.heightIn(max = 420.dp)) {
                    items(pinned.size, key = { pinned[it].id }) { index ->
                        val message = pinned[index]
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = Spacing.gutter, vertical = Spacing.sm),
                        ) {
                            Column(Modifier.weight(1f)) {
                                Row(verticalAlignment = Alignment.Bottom) {
                                    Text(
                                        text = message.authorName,
                                        style = MaterialTheme.typography.titleSmall,
                                    )
                                    Spacer(Modifier.width(Spacing.sm))
                                    Text(
                                        text = formatTime(message.createdAt),
                                        style = MaterialTheme.typography.labelMedium
                                            .copy(fontFeatureSettings = TabularFigures),
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                                val forward = message.forward
                                if (forward != null) {
                                    val comment = forwarderComment(message.body, forward)
                                    if (comment.isNotEmpty()) {
                                        MessageBody(body = comment, selfUsername = selfUsername)
                                    }
                                    Spacer(Modifier.height(Spacing.xs))
                                    ForwardCard(forward)
                                } else {
                                    MessageBody(
                                        body = MissedCallText.shown(message.body, stringResource(R.string.dms_missed_call)),
                                        selfUsername = selfUsername,
                                    )
                                }
                            }
                            if (canUnpin) {
                                IconButton(onClick = { onUnpin(message.id) }) {
                                    Icon(
                                        PqpIcons.Unpin,
                                        contentDescription = stringResource(R.string.chat_unpin),
                                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                        modifier = Modifier.size(Sizes.iconInline),
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

/**
 * Picking a GIF.
 *
 * The provider is whatever the API is configured with (Klipy today), reached
 * only through the `/api/gifs` routes: no provider key is on the phone and no
 * upstream host is contacted from here, the same arrangement the web has.
 * The picked GIF is staged as an attachment rather than posted as a body, so
 * it can carry a caption and be edited afterwards.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun GifPickerSheet(
    gifs: List<Gif>,
    loading: Boolean,
    onSearch: (String) -> Unit,
    onPick: (Gif) -> Unit,
    onDismiss: () -> Unit,
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var query by remember { mutableStateOf("") }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        modifier = Modifier.testTag("chat.gifs"),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .imePadding()
                .padding(bottom = Spacing.lg),
        ) {
            TextField(
                value = query,
                onValueChange = {
                    query = it
                    onSearch(it)
                },
                placeholder = { Text(stringResource(R.string.chat_gif_search)) },
                singleLine = true,
                shape = MaterialTheme.shapes.extraLarge,
                colors = TextFieldDefaults.colors(
                    focusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                    unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                    focusedIndicatorColor = Color.Transparent,
                    unfocusedIndicatorColor = Color.Transparent,
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Spacing.gutter)
                    .testTag("gif.search"),
            )
            Spacer(Modifier.height(Spacing.sm))

            when {
                loading && gifs.isEmpty() -> Box(
                    Modifier.fillMaxWidth().padding(Spacing.xl),
                    contentAlignment = Alignment.Center,
                ) { CircularProgressIndicator(Modifier.width(24.dp)) }

                gifs.isEmpty() -> Text(
                    text = stringResource(R.string.chat_gif_none),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = Spacing.gutter, vertical = Spacing.md),
                )

                else -> LazyVerticalGrid(
                    columns = GridCells.Fixed(2),
                    horizontalArrangement = Arrangement.spacedBy(Spacing.sm),
                    verticalArrangement = Arrangement.spacedBy(Spacing.sm),
                    contentPadding = PaddingValues(horizontal = Spacing.gutter),
                    modifier = Modifier.heightIn(max = 420.dp),
                ) {
                    items(gifs, key = { it.id }) { gif ->
                        AsyncImage(
                            model = gif.previewUrl,
                            contentDescription = gif.title.ifBlank {
                                stringResource(R.string.chat_gif)
                            },
                            contentScale = ContentScale.Crop,
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(120.dp)
                                .clip(MaterialTheme.shapes.small)
                                .background(MaterialTheme.colorScheme.surfaceContainerHigh)
                                .clickable { onPick(gif) },
                        )
                    }
                }
            }
        }
    }
}

/**
 * A refusal from the server, said out loud.
 *
 * Verbatim, because only the server knows which refusal it was: an edit
 * aimed at somebody else's message, a pin past this channel's ceiling, a
 * delete by somebody who has stopped being a moderator since the sheet opened.
 */
@Composable
private fun ActionErrorDialog(message: String, onDismiss: () -> Unit) {
    androidx.compose.material3.AlertDialog(
        onDismissRequest = onDismiss,
        confirmButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.ok)) }
        },
        title = { Text(stringResource(R.string.chat_action_failed)) },
        text = { Text(message) },
        modifier = Modifier.testTag("chat.action-error"),
    )
}
