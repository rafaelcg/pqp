package gg.pqp.app.ui.screens

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import gg.pqp.app.attachments.AttachmentApi
import gg.pqp.app.attachments.AttachmentConfig
import gg.pqp.app.attachments.AttachmentFiles
import gg.pqp.app.attachments.AttachmentRefusal
import gg.pqp.app.attachments.CreateAttachmentRequest
import gg.pqp.app.attachments.CreateVoiceNote
import gg.pqp.app.attachments.PendingAttachment
import gg.pqp.app.attachments.attachmentIdsFor
import gg.pqp.app.attachments.refuseAttachment
import gg.pqp.app.bots.BotActivity
import gg.pqp.app.bots.BotNotice
import gg.pqp.app.bots.BotWork
import gg.pqp.app.bots.ServerBots
import gg.pqp.app.core.Attachment
import gg.pqp.app.core.CreateGifAttachmentRequest
import gg.pqp.app.core.Gif
import gg.pqp.app.core.Message
import gg.pqp.app.core.Unsent
import gg.pqp.app.core.MessagesResponse
import gg.pqp.app.core.PqpJson
import gg.pqp.app.core.RealtimeState
import gg.pqp.app.core.SessionPhase
import gg.pqp.app.core.SessionStore
import gg.pqp.app.core.VoiceNote
import gg.pqp.app.core.runSuspendCatching
import gg.pqp.app.ui.chat.ChatMarkdown
import gg.pqp.app.ui.chat.ComposerTarget
import gg.pqp.app.ui.chat.MentionCandidate
import gg.pqp.app.ui.chat.MessagePermissions
import gg.pqp.app.ui.chat.PinnedMessages
import gg.pqp.app.voicenotes.DiscardedNote
import gg.pqp.app.voicenotes.MediaNoteRecorder
import gg.pqp.app.voicenotes.NoteRecorder
import gg.pqp.app.voicenotes.PeakNormalizer
import gg.pqp.app.voicenotes.RecordedNote
import gg.pqp.app.voicenotes.RecordingRefusal
import gg.pqp.app.voicenotes.RecordingUi
import gg.pqp.app.voicenotes.UNDO_WINDOW_MS
import gg.pqp.app.voicenotes.VOICE_NOTE_CONTENT_TYPE
import gg.pqp.app.voicenotes.VOICE_NOTE_FILENAME
import gg.pqp.app.voicenotes.VOICE_NOTE_MAX_DURATION_MS
import gg.pqp.app.voicenotes.VOICE_NOTE_MIN_DURATION_MS
import gg.pqp.app.voicenotes.VoiceNotice
import gg.pqp.app.voicenotes.noteByteBudget
import gg.pqp.app.voicenotes.recordingRefusal
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull

/**
 * Why a `message-create` never became a broadcast, as `messageRejectReasonSchema`
 * spells it. Hand-copied like every other wire literal in this module and
 * pinned by `WireProtocolTest`, because a token this client does not know is a
 * refusal it can only describe as "failed to send".
 */
enum class MessageRejectReason(val wire: String) {
    RateLimited("rate-limited"),
    NoAccess("no-access"),
    CannotSend("cannot-send"),
    /**
     * Deliberately vague on the wire. A blocked DM answers with this token and
     * nothing more specific, so a client must not paint it as anything but
     * "not delivered" either: naming the block would make it an oracle.
     */
    Undeliverable("undeliverable"),
    SlowMode("slow-mode"),
    /** A server AutoMod rule refused the body. The frame may carry the rule's own copy. */
    Automod("automod"),
    /**
     * A3.1 (docs/plans/ALWAYS_ON.md): the server's DB circuit breaker was
     * open. Unlike every reason above it, no decision was made about this
     * message at all, so it is retriable the moment the database is back —
     * no wait timer (see `onRejected`'s `else -> 0L`), not treated as
     * wait-shaped in `hold()`.
     */
    DatabaseUnavailable("database-unavailable"),
    /**
     * A reply in a forum post that staff closed. The post screen already
     * swaps the composer for the closed bar when it knows, so this is the
     * race: a post locked between the last frame and the send.
     */
    Locked("locked"),
    ;

    companion object {
        fun fromWire(token: String?): MessageRejectReason? = entries.firstOrNull { it.wire == token }
    }
}

/**
 * The server's answer to a send that did not land, for the composer to say.
 *
 * Two shapes because the server has two frames for it. `message-rejected`
 * carries a machine token this client translates; `sanction-notice` carries
 * the whole sentence, already written and already in the person's language,
 * and is shown verbatim for the same reason `voice-moderation` is.
 */
sealed class SendRefusal {
    /** `reason` is null for a token this build has never heard of. The row still comes down. */
    data class Rejected(
        val reason: MessageRejectReason?,
        /** `automodMessage` from the frame: the owner's own words, shown verbatim. */
        val message: String? = null,
    ) : SendRefusal()

    data class Sanctioned(val message: String) : SendRefusal()
}

/** How an unconfirmed row looks: on its way, or stopped, and whether it can be tried again. */
data class UnsentStatus(val failed: Boolean, val canRetry: Boolean)

data class ChatState(
    val messages: List<Message> = emptyList(),
    /** By message id, for the rows at the end of [messages] the server has not confirmed. */
    val unsent: Map<String, UnsentStatus> = emptyMap(),
    val loading: Boolean = true,
    val hasMore: Boolean = false,
    val loadingOlder: Boolean = false,
    /**
     * Newer messages exist past the loaded window: the chat was opened on a
     * message in the middle of history (a forward card's jump link). Live
     * messages are not appended while this is true, because they would sit
     * after a gap; [ChatViewModel.loadNewer] pages forward and
     * [ChatViewModel.jumpToLatest] returns to the end.
     */
    val hasNewer: Boolean = false,
    val loadingNewer: Boolean = false,
    /** Bumped by [ChatViewModel.jumpToLatest] so the screen scrolls to the newest message. */
    val latestToken: Int = 0,
    val typing: Set<String> = emptySet(),
    /**
     * Server bots at work in this channel, by user id. Their typing frames
     * carry `activity`, so they show what they are doing instead of "is
     * typing". Empty, and never touched, where no bot exists.
     */
    val botWork: Map<String, BotWork> = emptyMap(),
    /**
     * A bot's "I did not answer you", sent to this member only. Shown above the
     * composer until dismissed, until that bot speaks, or until its retry time.
     */
    val botNotice: BotNotice? = null,
    /** True once the server's member list has been read, so "removido" is not guessed from an empty list. */
    val membersLoaded: Boolean = false,
    val error: String? = null,
    /**
     * The channel's slow mode in seconds, 0 when off. Carried in from the
     * channel list so the composer can count down from the moment a message
     * leaves, rather than from the moment the server says no.
     */
    val slowmodeSeconds: Int = 0,
    /**
     * Why the last send did not land, or null. Cleared by the next send that
     * leaves the phone and, for a wait, by the wait ending.
     */
    val sendRefusal: SendRefusal? = null,
    /**
     * `SystemClock.elapsedRealtime()` before which the composer must not send,
     * or 0. This is slow mode as the composer sees it: a countdown that starts
     * on a successful send and is corrected by `retryAfterMs` when the server
     * disagrees about how long is left.
     */
    val sendHoldUntilMs: Long = 0L,
    /**
     * Text the server refused, handed back to the composer once.
     *
     * The optimistic row is the only place the words lived after the box was
     * cleared, and that row is coming down. The screen copies this into the
     * draft and calls [ChatViewModel.draftRestored], which is what makes it a
     * one-shot hand-off rather than a second source of truth for the box.
     */
    val restoredDraft: String? = null,
    /**
     * Whether this deployment has object storage at all.
     *
     * False until `GET /api/attachments/config` answers, and false forever on a
     * self-host with no `S3_*` configured. The attach button is absent in that
     * state rather than present and failing, which is the shape the web client
     * uses for the same switch.
     */
    val attachmentsEnabled: Boolean = false,
    /** This deployment's own cap, which may be lower than the built-in one. */
    val maxAttachmentBytes: Long = gg.pqp.app.attachments.DEFAULT_MAX_ATTACHMENT_BYTES,
    /** Files picked for the message being written, in the order picked. */
    val attachments: List<PendingAttachment> = emptyList(),
    /** The last refusal, for the composer to say out loud. Cleared on the next pick. */
    val attachmentRefusal: AttachmentRefusal? = null,
    /**
     * Whether the microphone button may appear: attachments are configured,
     * the `voice_notes` flag is on for this channel's server, and this surface
     * can record at all. Dark everywhere until the flag is flipped.
     */
    val voiceNotesEnabled: Boolean = false,
    /** A note being recorded right now, or [RecordingUi.Idle]. */
    val recording: RecordingUi = RecordingUi.Idle,
    /** Something to say once as a toast. Cleared by [ChatViewModel.clearVoiceNotice]. */
    val voiceNotice: VoiceNotice? = null,
    /** A note thrown away that can still be taken back, for a few seconds. */
    val discardedNote: DiscardedNote? = null,
    /** New message, a reply to one, or an edit of one. */
    val composer: ComposerTarget = ComposerTarget.New,
    /** Newest pin first. Empty until [ChatViewModel.loadPins] has answered. */
    val pinned: List<Message> = emptyList(),
    val pinnedLoaded: Boolean = false,
    /** Whether the caller is owner or admin here. Always false in a conversation. */
    val canManage: Boolean = false,
    /** A server channel, as opposed to a conversation, which has no moderators. */
    val isServerChannel: Boolean = false,
    /** Who `@` can complete to. Server members; a conversation offers nobody. */
    val members: List<MentionCandidate> = emptyList(),
    /** Whether this deployment has a GIF provider key. Off hides the button. */
    val gifsEnabled: Boolean = false,
    val gifs: List<Gif> = emptyList(),
    val gifsLoading: Boolean = false,
    /** A refused edit, delete or pin, in the server's own words. Cleared when read. */
    val actionError: String? = null,
    /** Why the last nudge did not land, or null. Said in one short line. */
    val nudgeRefusal: gg.pqp.app.nudge.NudgeRefusal? = null,
    /** `SystemClock.elapsedRealtime()` before which the nudge button rests, or 0. */
    val nudgeHoldUntilMs: Long = 0L,
)

/**
 * One channel's transcript.
 *
 * History comes over HTTP; everything live comes over the socket, and so does
 * **sending**. This API has no `POST /api/channels/:id/messages`, only a
 * `message-create` frame. The only correlation the protocol offers is the
 * `nonce` echoed back on `message-broadcast`. What has not been echoed back
 * lives in [gg.pqp.app.core.Outbox], which sends it again after a reconnect;
 * this class draws those rows at the end of the transcript. There is also a
 * refusal: `message-rejected`, addressed to the sender only and echoing the
 * same nonce, or `sanction-notice` for a timed-out sender.
 */
class ChatViewModel(
    private val session: SessionStore,
    private val channelId: String,
    /**
     * How a picked file is read, or null on a surface that cannot pick one.
     *
     * Injected rather than reached for through a Context, so the upload logic
     * above it is exercised by a JVM test with no device and no provider.
     */
    private val files: AttachmentFiles? = null,
    /** The channel's slow mode, 0 when off or unknown. See [ChatState.slowmodeSeconds]. */
    slowmodeSeconds: Int = 0,
    /**
     * The server this channel belongs to, or null for a conversation. It is
     * what decides who may delete and pin here, and whose names `@` offers.
     */
    private val serverId: String? = null,
    /**
     * The microphone, or null on a surface that cannot record (and in tests).
     * Injected for the reason [files] is.
     */
    private val recorder: NoteRecorder? = null,
    /**
     * Whether a pqp call is live. Read at the moment of recording rather than
     * captured, because it changes for the whole life of this object.
     */
    private val callActive: () -> Boolean = { false },
    /**
     * Set for a forum post: the forum, which keeps the socket's primary slot
     * so its list stays live, while this channel (the post) rides the
     * secondary `thread-join` slot. Null for every other chat, which takes the
     * primary slot exactly as before.
     */
    private val primaryChannelId: String? = null,
    /**
     * Open on the page around this message instead of the newest one, when it
     * exists; a message that is gone falls back to the newest page.
     */
    private val aroundMessageId: String? = null,
) : ViewModel() {

    private val attachmentApi = AttachmentApi(session.api)

    private val _state = MutableStateFlow(ChatState(slowmodeSeconds = slowmodeSeconds.coerceAtLeast(0)))
    val state: StateFlow<ChatState> = _state.asStateFlow()

    /**
     * The nonces of this channel's messages that went through the outbox. Their
     * rows are the outbox's to add and remove; a server id is never one of them.
     */
    private val mine = HashSet<String>()

    private var stopHandingBack: (() -> Unit)? = null

    /** True while the socket has been up since before the first fetch left: the join beat it. */
    private var joinedBeforeFetch = session.realtime.state.value == RealtimeState.Ready

    /** A join went out while the first fetch was in the air. */
    private var catchUpOwed = false

    init {
        // Listening and joining come before the fetch, in this order: whatever
        // is posted from here on arrives as a frame or is in the page.
        viewModelScope.launch { listen() }
        stopHandingBack = session.outbox.onComposer(channelId, ::handBack)
        viewModelScope.launch { session.outbox.entries.collect { syncUnsent() } }
        viewModelScope.launch { followConnection() }
        viewModelScope.launch { loadInitial() }
        viewModelScope.launch { loadAttachmentConfig() }
        viewModelScope.launch { loadGifConfig() }
        viewModelScope.launch { loadMembers() }
        _state.value = _state.value.copy(
            isServerChannel = serverId != null,
            canManage = MessagePermissions.canManage(
                session.servers.value.firstOrNull { it.id == serverId }?.role,
            ),
        )
    }

    // --- edit, delete, reply, pin ---

    fun reply(message: Message) {
        if (message.id in mine) return
        _state.value = _state.value.copy(composer = ComposerTarget.Reply(message))
    }

    fun edit(message: Message) {
        if (message.id in mine) return
        _state.value = _state.value.copy(composer = ComposerTarget.Edit(message))
    }

    fun cancelComposerTarget() {
        _state.value = _state.value.copy(composer = ComposerTarget.New)
    }

    fun clearActionError() {
        _state.value = _state.value.copy(actionError = null)
    }

    private fun refused(failure: Throwable) {
        _state.value = _state.value.copy(
            actionError = failure.message?.takeIf { it.isNotBlank() }
                ?: failure::class.java.simpleName,
        )
    }

    /**
     * Save an edit. Not optimistic: an edit is an HTTP round trip that can be
     * refused (only the author, and never in a conversation that has since
     * blocked them), and the old body staying on screen until the server
     * agrees is the honest picture. The response is the row as it now stands,
     * applied the same way the `message-update` broadcast will be.
     */
    fun saveEdit(body: String): Boolean {
        val target = _state.value.composer as? ComposerTarget.Edit ?: return false
        val trimmed = ChatMarkdown.clampNewlines(body).trim()
        _state.value = _state.value.copy(composer = ComposerTarget.New)
        if (trimmed.isEmpty() || trimmed == target.message.body) return true
        viewModelScope.launch {
            runCatching { session.api.editMessage(target.message.id, trimmed) }
                .onSuccess { replaceMessage(it) }
                .onFailure(::refused)
        }
        return true
    }

    /**
     * Remove a message. Applied on success rather than optimistically: a
     * delete that is refused and then reappears reads as a haunting, and the
     * broadcast that follows is a no-op against the local removal.
     */
    fun delete(messageId: String) {
        if (messageId in mine) return
        viewModelScope.launch {
            runCatching { session.api.deleteMessage(messageId) }
                .onSuccess {
                    _state.value = _state.value.copy(
                        messages = _state.value.messages.filterNot { it.id == messageId },
                        pinned = PinnedMessages.remove(_state.value.pinned, messageId),
                    )
                }
                .onFailure(::refused)
        }
    }

    fun pin(messageId: String) {
        if (messageId in mine) return
        viewModelScope.launch {
            runCatching { session.api.pinMessage(messageId) }
                .onSuccess { replaceMessage(it) }
                .onFailure(::refused)
        }
    }

    fun unpin(messageId: String) {
        viewModelScope.launch {
            runCatching { session.api.unpinMessage(messageId) }
                .onSuccess { replaceMessage(it) }
                .onFailure(::refused)
        }
    }

    /** Fetched on demand: the pin sheet is opened far less often than the chat. */
    fun loadPins() {
        viewModelScope.launch {
            runCatching { session.api.pinnedMessages(channelId) }
                .onSuccess { _state.value = _state.value.copy(pinned = it, pinnedLoaded = true) }
                .onFailure { _state.value = _state.value.copy(pinnedLoaded = true) }
        }
    }

    /** One row changed, whether by us or by the socket: transcript and pins both follow. */
    private fun replaceMessage(message: Message) {
        _state.value = _state.value.copy(
            messages = _state.value.messages.map { if (it.id == message.id) message else it },
            pinned = PinnedMessages.apply(_state.value.pinned, message),
        )
    }

    // --- mentions ---

    /**
     * Who `@` can complete to. A conversation has no member list endpoint
     * and offers nobody; the server still resolves a typed `@username` there.
     */
    private suspend fun loadMembers() {
        val id = serverId ?: return
        session.members.refreshAsync(id)
        // The list the session holds, drawn at once, and again when it is read anew.
        session.members.rosters.map { it[id] }.distinctUntilChanged().collect { members ->
            if (members == null) return@collect
            _state.value = _state.value.copy(
                members = members.map {
                    MentionCandidate(
                        id = it.id,
                        displayName = it.displayName,
                        username = it.username,
                        nickname = it.nickname,
                        avatarUrl = it.avatarUrl,
                    )
                },
                membersLoaded = true,
            )
        }
    }

    /**
     * A writer the member list does not know, or knows by another name, sends it
     * back to the server. [live] is a frame; a fetched page only counts for a
     * server bot, since a page holds plenty of people who have since left.
     */
    private fun noticeAuthor(message: Message, live: Boolean) {
        val id = serverId ?: return
        if (message.isWebhook) return
        if (!live && !gg.pqp.app.bots.ServerBots.isServerBot(message)) return
        if (session.members.noticeAuthor(id, message.authorId, message.authorName.takeIf { live })) {
            session.members.refreshAsync(id)
        }
    }

    // --- gifs ---

    private suspend fun loadGifConfig() {
        val config = runCatching { session.api.gifConfig() }.getOrNull() ?: return
        _state.value = _state.value.copy(gifsEnabled = config.enabled)
    }

    private var gifSearch: Job? = null

    /** Trending for an empty query, search otherwise. The previous search is dropped. */
    fun searchGifs(query: String) {
        gifSearch?.cancel()
        _state.value = _state.value.copy(gifsLoading = true)
        gifSearch = viewModelScope.launch {
            val trimmed = query.trim()
            if (trimmed.isNotEmpty()) kotlinx.coroutines.delay(GIF_SEARCH_DEBOUNCE_MS)
            val result = runCatching {
                if (trimmed.isEmpty()) session.api.trendingGifs() else session.api.searchGifs(trimmed)
            }
            _state.value = _state.value.copy(
                gifs = result.getOrDefault(_state.value.gifs),
                gifsLoading = false,
            )
        }
    }

    /**
     * Stage a picked GIF as an attachment, exactly as the web does
     * (`stageGif` in `message-composer.tsx`): the chip appears at once with
     * the preview, and the id lands when the server has minted the row.
     * Nothing is uploaded, so this works with no `S3_*` configured and is
     * deliberately not gated on [ChatState.attachmentsEnabled].
     */
    fun stageGif(gif: Gif) {
        val localId = UUID.randomUUID().toString()
        val chip = PendingAttachment(
            localId = localId,
            uri = gif.previewUrl,
            filename = gif.title.ifBlank { "GIF" },
            contentType = "image/gif",
            byteSize = 0,
        )
        _state.value = _state.value.copy(
            attachments = _state.value.attachments + chip,
            attachmentRefusal = null,
        )
        viewModelScope.launch {
            val minted = runCatching {
                session.api.createGifAttachment(
                    channelId,
                    CreateGifAttachmentRequest(
                        url = gif.url,
                        width = gif.width,
                        height = gif.height,
                        title = gif.title.takeIf { it.isNotBlank() },
                    ),
                )
            }.getOrNull()
            _state.value = _state.value.copy(
                attachments = _state.value.attachments.map {
                    if (it.localId != localId) it else it.copy(attachmentId = minted?.id, failed = minted == null)
                },
            )
        }
    }

    // --- attachments ---

    /**
     * Ask whether this deployment can take a file at all.
     *
     * A failure is off, not an error: with no `S3_*` configured the endpoint
     * answers `enabled: false`, and an older server has no endpoint at all.
     * Both mean the same thing to the composer, and neither is worth putting a
     * banner on a chat screen for.
     */
    private suspend fun loadAttachmentConfig() {
        if (files == null) return
        val config = runCatching { attachmentApi.config(serverId) }.getOrDefault(AttachmentConfig())
        _state.value = _state.value.copy(
            attachmentsEnabled = config.enabled,
            maxAttachmentBytes = config.maxBytes,
            // A note is an upload, so the flag only means anything with
            // storage behind it; and a surface with no recorder cannot offer
            // one whatever the server says.
            voiceNotesEnabled = config.enabled && config.voiceNotes && recorder != null,
        )
    }

    /**
     * Take a file the picker returned: describe it, show it, then upload it.
     *
     * The chip appears before the upload starts, because that is when the
     * person expects to see what they just picked. It cannot be sent until the
     * upload finishes, which is what [gg.pqp.app.attachments.composerReadiness]
     * enforces: a `message-create` naming a row whose object was never PUT is
     * dropped at claim time, and the message then arrives with the picture
     * missing and nothing anywhere explaining it.
     */
    fun attach(uri: String) {
        val reader = files ?: return
        val current = _state.value
        if (!current.attachmentsEnabled) return

        val localId = UUID.randomUUID().toString()
        _state.value = current.copy(attachmentRefusal = null)

        viewModelScope.launch {
            val local = reader.read(uri, current.maxAttachmentBytes)
            if (local == null) {
                _state.value = _state.value.copy(attachmentRefusal = AttachmentRefusal.Unreadable)
                return@launch
            }

            val size = local.bytes.size.toLong()
            val refusal = refuseAttachment(
                contentType = local.contentType,
                byteSize = size,
                maxBytes = _state.value.maxAttachmentBytes,
                alreadyAttached = _state.value.attachments.size,
            )
            if (refusal != null) {
                _state.value = _state.value.copy(attachmentRefusal = refusal)
                return@launch
            }

            val contentType = local.contentType!!
            val pending = PendingAttachment(
                localId = localId,
                uri = uri,
                filename = local.filename,
                contentType = contentType,
                byteSize = size,
            )
            _state.value = _state.value.copy(attachments = _state.value.attachments + pending)

            upload(localId, contentType, local.filename, size, local.width, local.height, local.bytes)
        }
    }

    private suspend fun upload(
        localId: String,
        contentType: String,
        filename: String,
        byteSize: Long,
        width: Int?,
        height: Int?,
        bytes: ByteArray,
        voice: CreateVoiceNote? = null,
        autoSend: Boolean = true,
    ) {
        val minted = runCatching {
            val response = attachmentApi.mint(
                channelId,
                CreateAttachmentRequest(
                    filename = filename,
                    contentType = contentType,
                    byteSize = byteSize,
                    width = width,
                    height = height,
                    voice = voice,
                ),
            )
            // The type declared here is the one signed into the URL, so the PUT
            // has to send the same string back. Re-deriving it would be a
            // second chance to disagree with the signature.
            attachmentApi.upload(response.uploadUrl, contentType, bytes)
            response.attachmentId
        }.getOrNull()

        _state.value = _state.value.copy(
            attachments = _state.value.attachments.map { attachment ->
                if (attachment.localId != localId) {
                    attachment
                } else {
                    attachment.copy(attachmentId = minted, failed = minted == null)
                }
            },
        )

        // A recorded note goes the moment it is up: there is nothing to
        // review once it has been held, and nothing to add, because the
        // server refuses a voice note that carries text or a second file.
        if (voice != null && minted != null && autoSend) {
            send("", (session.phase.value as? SessionPhase.Ready)?.me)
        }
    }

    fun removeAttachment(localId: String) {
        _state.value.attachments.firstOrNull { it.localId == localId }
            ?.takeIf { it.isVoiceNote }
            ?.let { deleteLocalNote(it.uri) }
        _state.value = _state.value.copy(
            attachments = _state.value.attachments.filterNot { it.localId == localId },
            attachmentRefusal = null,
        )
    }

    /** Read the file again and start over. The URI grant outlives the picker. */
    fun retryAttachment(localId: String) {
        val reader = files ?: return
        val attachment = _state.value.attachments.firstOrNull { it.localId == localId } ?: return
        if (!attachment.failed) return

        _state.value = _state.value.copy(
            attachments = _state.value.attachments.map {
                if (it.localId == localId) it.copy(failed = false) else it
            },
        )

        viewModelScope.launch {
            val local = reader.read(attachment.uri, _state.value.maxAttachmentBytes)
            if (local == null) {
                _state.value = _state.value.copy(
                    attachments = _state.value.attachments.map {
                        if (it.localId == localId) it.copy(failed = true) else it
                    },
                )
                return@launch
            }
            upload(
                localId,
                attachment.contentType,
                local.filename,
                local.bytes.size.toLong(),
                local.width,
                local.height,
                local.bytes,
                attachment.voice,
            )
        }
    }

    // --- voice notes ---

    private var recordingJob: Job? = null
    private var undoJob: Job? = null
    private var discarded: RecordedNote? = null

    /**
     * The finger went down on the microphone. True when a recording began.
     *
     * Every refusal is decided here and not in the composable, so the rules
     * live beside the recorder they protect: no recording while a pqp call is
     * live (the microphone is the call's, and this must never change how it
     * sounds), none while editing, none when the flag is off, and not twice.
     */
    fun startRecording(): Boolean {
        val mic = recorder ?: return false
        val current = _state.value
        when (
            recordingRefusal(
                enabled = current.voiceNotesEnabled,
                alreadyRecording = current.recording is RecordingUi.Active,
                editing = current.composer is ComposerTarget.Edit,
                callActive = callActive(),
            )
        ) {
            null -> Unit
            RecordingRefusal.CallActive -> {
                _state.value = current.copy(voiceNotice = VoiceNotice.CallActive)
                return false
            }
            else -> return false
        }
        if (!mic.start()) {
            _state.value = current.copy(voiceNotice = VoiceNotice.MicBusy)
            return false
        }
        dropDiscarded()
        _state.value = _state.value.copy(
            recording = RecordingUi.Active(0L, locked = false, paused = false, levels = emptyList()),
            voiceNotice = null,
        )
        recordingJob = viewModelScope.launch {
            while (isActive) {
                delay(MediaNoteRecorder.SAMPLE_INTERVAL_MS)
                recordingTick()
            }
        }
        return true
    }

    private fun recordingTick() {
        val mic = recorder ?: return
        val active = _state.value.recording as? RecordingUi.Active ?: return
        if (callActive()) {
            // A call connected under the recording. The call keeps its
            // microphone; the note is dropped, not sent half-finished.
            abortRecording()
            _state.value = _state.value.copy(voiceNotice = VoiceNotice.CallActive)
            return
        }
        val amplitude = mic.sample()
        val elapsed = mic.elapsedMs()
        if (elapsed >= VOICE_NOTE_MAX_DURATION_MS - LIMIT_MARGIN_MS) {
            finishRecording(limit = true)
            return
        }
        val levels = if (active.paused) {
            active.levels
        } else {
            (active.levels + amplitude / PeakNormalizer.MAX_AMPLITUDE.toFloat()).takeLast(LIVE_LEVELS)
        }
        _state.value = _state.value.copy(recording = active.copy(elapsedMs = elapsed, levels = levels))
    }

    /** Slid up: hands-free from here. */
    fun lockRecording() {
        val active = _state.value.recording as? RecordingUi.Active ?: return
        _state.value = _state.value.copy(recording = active.copy(locked = true))
    }

    fun pauseRecording() {
        val active = _state.value.recording as? RecordingUi.Active ?: return
        if (!active.locked || active.paused) return
        recorder?.pause()
        _state.value = _state.value.copy(recording = active.copy(paused = true))
    }

    fun resumeRecording() {
        val active = _state.value.recording as? RecordingUi.Active ?: return
        if (!active.paused) return
        recorder?.resume()
        _state.value = _state.value.copy(recording = active.copy(paused = false))
    }

    /**
     * Stop and send. A note under the minimum is a tap, not a message: it is
     * dropped with a hint about how the gesture works, and nothing is sent.
     */
    fun finishRecording(limit: Boolean = false) {
        val mic = recorder ?: return
        if (_state.value.recording !is RecordingUi.Active) return
        recordingJob?.cancel()
        val note = mic.stop()
        _state.value = _state.value.copy(recording = RecordingUi.Idle)

        if (note == null || note.durationMs < VOICE_NOTE_MIN_DURATION_MS) {
            note?.file?.delete()
            _state.value = _state.value.copy(voiceNotice = VoiceNotice.TooShort)
            return
        }
        if (note.file.length() > noteByteBudget(note.durationMs)) {
            // The server would refuse this at mint. A file that large for its
            // length is a broken encode, and uploading it first would only
            // move the refusal to after the wait.
            note.file.delete()
            return
        }
        if (limit) _state.value = _state.value.copy(voiceNotice = VoiceNotice.LimitReached)
        attachRecordedNote(note)
    }

    /**
     * Throw the recording away, but keep the file for a few seconds. The mock
     * calls it "cinco segundos pra desfazer", and a slide to cancel is the
     * easiest gesture on the screen to make by accident.
     */
    fun cancelRecording() {
        val mic = recorder ?: return
        if (_state.value.recording !is RecordingUi.Active) return
        recordingJob?.cancel()
        val note = mic.stop()
        _state.value = _state.value.copy(recording = RecordingUi.Idle)
        if (note == null || note.durationMs < VOICE_NOTE_MIN_DURATION_MS) {
            note?.file?.delete()
            return
        }
        dropDiscarded()
        discarded = note
        _state.value = _state.value.copy(discardedNote = DiscardedNote(note.durationMs))
        undoJob = viewModelScope.launch {
            delay(UNDO_WINDOW_MS)
            dropDiscarded()
        }
    }

    /** The trash button on the locked panel: gone, with the same short undo. */
    fun discardRecording() = cancelRecording()

    /** Take back a note thrown away in the last few seconds. */
    fun undoDiscard() {
        val note = discarded ?: return
        undoJob?.cancel()
        discarded = null
        _state.value = _state.value.copy(discardedNote = null)
        attachRecordedNote(note, sendNow = false)
    }

    private fun dropDiscarded() {
        undoJob?.cancel()
        discarded?.file?.delete()
        discarded = null
        if (_state.value.discardedNote != null) {
            _state.value = _state.value.copy(discardedNote = null)
        }
    }

    /** Stop and delete with no undo: used when the recording must not survive. */
    private fun abortRecording() {
        recordingJob?.cancel()
        recorder?.cancel()
        _state.value = _state.value.copy(recording = RecordingUi.Idle)
    }

    /**
     * The screen went to the background. A recording cannot continue there (the
     * system silences a background microphone), so a locked one is paused where
     * the person can pick it up, and one still being held is dropped, because
     * the finger that was holding it is gone.
     */
    fun onStopped() {
        val active = _state.value.recording as? RecordingUi.Active ?: return
        if (active.locked) pauseRecording() else cancelRecording()
    }

    fun clearVoiceNotice() {
        if (_state.value.voiceNotice != null) {
            _state.value = _state.value.copy(voiceNotice = null)
        }
    }

    /**
     * Put a finished note in the composer as an attachment and upload it.
     *
     * It goes through the same chip as a picked file, so a failed upload gets
     * the retry the chip already has, and the same readiness rule keeps a send
     * from naming an object that was never PUT. [sendNow] is false for an
     * undone discard: taking a note back puts it where the person can look at
     * it, and sending something they just threw away on their behalf would be
     * the wrong default.
     */
    private fun attachRecordedNote(note: RecordedNote, sendNow: Boolean = true) {
        val voice = CreateVoiceNote(note.durationMs, PeakNormalizer.encode(note.amplitudes))
        val size = note.file.length()
        val localId = UUID.randomUUID().toString()
        val pendingNote = PendingAttachment(
            localId = localId,
            uri = "file://" + note.file.absolutePath,
            filename = VOICE_NOTE_FILENAME,
            contentType = VOICE_NOTE_CONTENT_TYPE,
            byteSize = size,
            voice = voice,
        )
        _state.value = _state.value.copy(
            attachments = _state.value.attachments + pendingNote,
            attachmentRefusal = null,
        )
        viewModelScope.launch {
            val bytes = withContext(Dispatchers.IO) { runCatching { note.file.readBytes() }.getOrNull() }
            if (bytes == null) {
                _state.value = _state.value.copy(
                    attachments = _state.value.attachments.map {
                        if (it.localId == localId) it.copy(failed = true) else it
                    },
                )
                return@launch
            }
            upload(
                localId,
                VOICE_NOTE_CONTENT_TYPE,
                VOICE_NOTE_FILENAME,
                size,
                null,
                null,
                bytes,
                voice,
                autoSend = sendNow,
            )
        }
    }

    private fun deleteLocalNote(uri: String) {
        if (uri.startsWith("file://")) runCatching { java.io.File(uri.removePrefix("file://")).delete() }
    }

    fun dismissAttachmentRefusal() {
        _state.value = _state.value.copy(attachmentRefusal = null)
    }

    /**
     * The first page: around [aroundMessageId] when one was asked for and it
     * answers, otherwise the newest. A message that was deleted, or that this
     * account may not read (the server's 400/403/404), is the plain chat, never
     * an error. Any other failure (a timeout, a 5xx, no network) is a failed
     * load like the newest page's, with the screen's own error state, rather
     * than a chat silently opened somewhere the person did not ask for.
     */
    private suspend fun fetchInitial(): Result<MessagesResponse> {
        val around = aroundMessageId
        if (around != null) {
            val attempt = runSuspendCatching { session.api.messages(channelId, around = around) }
            val failure = attempt.exceptionOrNull()
            val gone = failure is gg.pqp.app.core.ApiException && failure.status in AROUND_GONE_STATUSES
            if (failure == null || !gone) return attempt
        }
        return runSuspendCatching { session.api.messages(channelId) }
    }

    private suspend fun loadInitial() {
        val initial = fetchInitial()
        initial
            .onSuccess { page ->
                _state.value = _state.value.copy(
                    messages = TranscriptMerge.merge(page.messages, _state.value.messages, mine, page.hasNewer),
                    hasMore = page.hasMore,
                    hasNewer = page.hasNewer,
                    loading = false,
                )
                syncUnsent()
            }
            .onFailure { failure ->
                // `it.message` alone is not safe to test for "did this fail".
                // `NetworkOnMainThreadException` carries a null message, so the
                // failure that caused this whole investigation recorded itself
                // as no failure at all and the screen said the channel was
                // empty. Fall back to the class name so a thrown thing is
                // always visibly a thrown thing.
                _state.value = _state.value.copy(
                    loading = false,
                    error = failure.message?.takeIf { it.isNotBlank() }
                        ?: failure::class.java.simpleName,
                )
            }
        subscribe()
        initial.getOrNull()?.messages?.forEach { noticeAuthor(it, live = false) }
        // The join went out after the fetch, so something may sit between them.
        // Or the fetch failed on a connection that is up: ask once more.
        if (catchUpOwed || (initial.isFailure && session.realtime.state.value == RealtimeState.Ready)) {
            catchUpOwed = false
            catchUp(fromLoad = true, anchor = initial.getOrNull()?.messages?.lastOrNull()?.id)
        }
    }

    /** Take this chat's slot on the socket: the primary one, or the thread slot under [primaryChannelId]. */
    private fun subscribe() {
        val primary = primaryChannelId
        if (primary == null) {
            session.realtime.joinChannel(channelId)
        } else {
            session.realtime.joinChannel(primary)
            session.realtime.joinThread(channelId)
        }
    }

    /**
     * One older page, awaited, for a caller that has to land somewhere above
     * the newest page (a forum post opens on its question). Answers how many
     * messages it added; 0 at the start of history or on a failure.
     */
    suspend fun loadOlderNow(): Int {
        if (_state.value.loadingOlder) {
            // The list's own pager has a page out: wait for it and let the
            // caller look again, rather than reading "busy" as "no more".
            val before = _state.value.messages.size
            val settled = _state.first { !it.loadingOlder }
            return (settled.messages.size - before).coerceAtLeast(if (settled.hasMore) 1 else 0)
        }
        val current = _state.value
        if (!current.hasMore) return 0
        val oldest = current.messages.firstOrNull()?.id ?: return 0
        val generation = pagingGeneration
        _state.value = current.copy(loadingOlder = true)
        val page = runCatching { session.api.messages(channelId, before = oldest) }.getOrNull()
        // A jump to latest replaced the window this page was asked about.
        if (generation != pagingGeneration) return 0
        if (page == null) {
            _state.value = _state.value.copy(loadingOlder = false)
            return 0
        }
        val known = _state.value.messages.map { it.id }.toSet()
        val fresh = page.messages.filterNot { it.id in known }
        _state.value = _state.value.copy(
            messages = fresh + _state.value.messages,
            hasMore = page.hasMore,
            loadingOlder = false,
        )
        return fresh.size
    }

    fun loadOlder() {
        val current = _state.value
        if (current.loadingOlder || !current.hasMore) return
        val oldest = current.messages.firstOrNull()?.id ?: return

        val generation = pagingGeneration
        _state.value = current.copy(loadingOlder = true)
        viewModelScope.launch {
            runCatching { session.api.messages(channelId, before = oldest) }
                .onSuccess { page ->
                    // A jump to latest replaced the window this page was asked about.
                    if (generation != pagingGeneration) return@onSuccess
                    val known = _state.value.messages.map { it.id }.toSet()
                    _state.value = _state.value.copy(
                        messages = page.messages.filterNot { it.id in known } + _state.value.messages,
                        hasMore = page.hasMore,
                        loadingOlder = false,
                    )
                }
                .onFailure {
                    if (generation == pagingGeneration) {
                        _state.value = _state.value.copy(loadingOlder = false)
                    }
                }
        }
    }

    /**
     * Bumped by [jumpToLatest]. A paging answer that started under an older
     * value is stale (it was asked about a window that is gone) and is dropped,
     * so it can never append old messages after the newest page or restore
     * `hasNewer`.
     */
    private var pagingGeneration = 0
    private var jumping = false

    /** The next page toward the present, while a jump left newer messages unloaded. */
    fun loadNewer() {
        val current = _state.value
        if (!current.hasNewer || current.loadingNewer || jumping) return
        val newest = current.messages.lastOrNull { it.id !in mine }?.id ?: return
        val generation = pagingGeneration
        _state.value = current.copy(loadingNewer = true)
        viewModelScope.launch {
            runSuspendCatching { session.api.messages(channelId, after = newest) }
                .onSuccess { page ->
                    if (generation != pagingGeneration) return@onSuccess
                    // A newer page can only overlap what was appended last, so the
                    // duplicate check looks at the tail, not the whole transcript.
                    val tail = _state.value.messages.takeLast(page.messages.size + TAIL_DEDUPE_SLACK)
                        .mapTo(HashSet()) { it.id }
                    _state.value = _state.value.copy(
                        messages = _state.value.messages + page.messages.filterNot { it.id in tail },
                        hasNewer = page.hasNewer && page.messages.isNotEmpty(),
                        loadingNewer = false,
                    )
                    syncUnsent()
                    // Live messages were held back until now: fetch anything
                    // that arrived while the last page was in flight.
                    if (!_state.value.hasNewer) catchUp()
                }
                .onFailure {
                    if (generation == pagingGeneration) {
                        _state.value = _state.value.copy(loadingNewer = false)
                    }
                }
        }
    }

    /** Back to the newest page from the middle of history. */
    fun jumpToLatest() {
        if (!_state.value.hasNewer || jumping) return
        jumping = true
        // Whatever paging request is in flight was asked about the old window.
        pagingGeneration += 1
        viewModelScope.launch {
            try {
                runSuspendCatching { session.api.messages(channelId) }
                    .onSuccess { page ->
                        _state.value = _state.value.copy(
                            messages = page.messages,
                            hasMore = page.hasMore,
                            hasNewer = false,
                            loadingNewer = false,
                            loadingOlder = false,
                            latestToken = _state.value.latestToken + 1,
                        )
                        syncUnsent()
                        // Live messages were held back while `hasNewer` was true, and
                        // one may have arrived after this page was cut: ask for
                        // anything past its newest.
                        catchUp()
                    }
                    .onFailure {
                        // The older request that was in flight was invalidated above and
                        // its own failure handler stands down, so this is where its
                        // "loading" state has to be cleared or older paging never restarts.
                        _state.value = _state.value.copy(loadingNewer = false, loadingOlder = false)
                    }
            } finally {
                jumping = false
            }
        }
    }

    /**
     * The channel subscription is per connection, and the server keeps no
     * memory of it across a reconnect. `RealtimeClient` re-sends the last join
     * itself, but a screen that was opened while the socket was down never got
     * one sent, so this re-asserts on every transition into `Ready` and
     * refetches what was missed while it was gone.
     */
    private suspend fun followConnection() {
        session.realtime.state.collect { state ->
            if (state != RealtimeState.Ready) {
                joinedBeforeFetch = false
                return@collect
            }
            subscribe()
            when {
                !_state.value.loading -> {
                    // What was missed is counted from before our own resends
                    // land, or their echo would move the cursor past it.
                    val anchor = if (_state.value.error != null) null else newestConfirmed()
                    awaitUnsent()
                    catchUp(fromLoad = true, anchor = anchor)
                }
                // The page on its way already covers this join.
                !joinedBeforeFetch -> catchUpOwed = true
            }
        }
    }

    private fun newestConfirmed(): String? = _state.value.messages.lastOrNull { it.id !in mine }?.id

    /**
     * Give the resends a moment to be confirmed before reading what was missed:
     * one that the server already had would otherwise be in the page and on
     * screen as an unsent row at the same time.
     */
    private suspend fun awaitUnsent() {
        withTimeoutOrNull(RESEND_WAIT_MS) {
            session.outbox.entries.first { all -> all.none { it.channelId == channelId && it.failure == null } }
        }
    }

    /** Make the unconfirmed rows at the end of the transcript match the outbox. */
    private fun syncUnsent() {
        val current = _state.value
        val entries = session.outbox.entries.value.filter { it.channelId == channelId }
        mine += entries.map { it.nonce }
        if (entries.isEmpty() && current.unsent.isEmpty() && current.messages.none { it.id in mine }) return
        val confirmed = current.messages.filterNot { it.id in mine }
        val rows = if (current.hasNewer) emptyList() else entries
        _state.value = current.copy(
            messages = confirmed + rows.map { it.message },
            unsent = rows.associate {
                it.nonce to UnsentStatus(failed = it.failure != null, canRetry = session.outbox.canRetry(it))
            },
        )
    }

    fun retryUnsent(id: String) {
        session.outbox.retry(id)
        // An upload can expire while the row sits there: the retry is then
        // turned down, and the row has to stop offering it.
        syncUnsent()
        session.realtime.retryNow()
    }

    fun discardUnsent(id: String) = session.outbox.discard(id)

    /**
     * Fetch what was posted past the newest message held. Right after the first
     * load ([fromLoad]) it is past the page's own newest, [anchor], because a
     * frame that arrived meanwhile is newer than what the gap swallowed. With
     * nothing to start from it fetches the latest page.
     */
    private suspend fun catchUp(fromLoad: Boolean = false, anchor: String? = null) {
        // In the middle of history the newest loaded message is not the newest
        // there is: `loadNewer` pages forward from it instead.
        if (_state.value.hasNewer) return
        // A failed read is tried again (a few times, a second apart): live messages
        // were held back while `hasNewer` was true and are only recovered from here.
        repeat(CATCH_UP_ATTEMPTS) { attempt ->
            // Re-read each try: the anchor is whatever is newest NOW, after live frames.
            // With nothing persisted to anchor on (only optimistic rows), ask for the
            // latest page instead of for "after" a row the server has never heard of.
            val newest = when {
                fromLoad -> anchor
                // The first load failed: whatever frames are held, the history is still owed.
                _state.value.error != null -> null
                else -> newestConfirmed()
            }
            val page = runSuspendCatching {
                if (newest != null) session.api.messages(channelId, after = newest) else session.api.messages(channelId)
            }.getOrNull()
            if (page != null) {
                // With no anchor this is the latest page, so it also answers for a failed first load.
                if (newest == null) _state.value = _state.value.copy(hasMore = page.hasMore, error = null)
                if (page.messages.isEmpty()) return
                _state.value = _state.value.copy(
                    messages = TranscriptMerge.merge(page.messages, _state.value.messages, mine, hasNewer = false),
                )
                page.messages.forEach { noticeAuthor(it, live = false) }
                return
            }
            if (attempt < CATCH_UP_ATTEMPTS - 1) kotlinx.coroutines.delay(CATCH_UP_RETRY_MS)
        }
    }

    private suspend fun listen() {
        session.realtime.frames.collect { frame ->
            when (frame.string("type")) {
                "message-broadcast" -> onBroadcast(frame)
                "message-update" -> onUpdate(frame)
                // Both spellings are live on the wire. The server broadcasts
                // `message-delete`; `message-deleted` is the older name and is
                // still relayed. Handling one of them leaves deleted messages
                // on screen for whoever is connected to the wrong instance.
                "message-delete", "message-deleted" -> onDelete(frame)
                // A moderator purged a run of messages. Deliberately the same
                // shape of fact as the single delete (ids only, never bodies),
                // so it folds into the branch above rather than needing one of
                // its own. Without it a purge leaves every message it removed
                // sitting on the phone until the app is relaunched, which
                // looks exactly like the purge having failed.
                "message-bulk-delete" -> onBulkDelete(frame)
                "reaction-broadcast" -> onReaction(frame)
                "typing-broadcast" -> onTyping(frame)
                "bot-notice" -> onBotNotice(frame)
                "message-rejected" -> onRejected(frame)
                "sanction-notice" -> onSanctioned(frame)
                "nudge-refused" -> onNudgeRefused(frame)
            }
        }
    }

    /**
     * One event per fresh nudge from somebody else, for the screen to shake
     * and buzz. A flow of events rather than state: a shake is something that
     * happens once, and replaying it on rotation would be a second poke nobody
     * sent.
     */
    private val _nudged = kotlinx.coroutines.flow.MutableSharedFlow<String>(extraBufferCapacity = 4)
    val nudged: kotlinx.coroutines.flow.SharedFlow<String> = _nudged

    /**
     * Chamar a atenção. The button rests for the cooldown at once rather than
     * on the server's word: a second tap inside it would only be refused.
     */
    fun nudge() {
        val now = android.os.SystemClock.elapsedRealtime()
        if (now < _state.value.nudgeHoldUntilMs) return
        val nonce = java.util.UUID.randomUUID().toString()
        val left = session.realtime.sendNudge(channelId, nonce)
        _state.value = _state.value.copy(
            nudgeRefusal = null,
            nudgeHoldUntilMs = gg.pqp.app.nudge.Nudge.holdAfterSend(left, now),
        )
    }

    fun clearNudgeRefusal() {
        _state.value = _state.value.copy(nudgeRefusal = null)
    }

    /** `nudge-refused`, addressed to this socket only. Nothing was stored. */
    private fun onNudgeRefused(frame: JsonObject) {
        if (frame.string("channelId") != channelId) return
        val reason = gg.pqp.app.nudge.NudgeRefusalReason.fromWire(frame.string("reason"))
        val retryAfterMs = (frame["retryAfterMs"] as? JsonPrimitive)?.longOrNull ?: 0L
        val now = android.os.SystemClock.elapsedRealtime()
        _state.value = _state.value.copy(
            nudgeRefusal = gg.pqp.app.nudge.NudgeRefusal(reason, retryAfterMs),
            // Only a cooldown says when to try again; any other refusal frees
            // the button, since waiting would not change the answer.
            nudgeHoldUntilMs = gg.pqp.app.nudge.Nudge.holdAfterRefusal(retryAfterMs, now),
        )
    }

    private fun onBroadcast(frame: JsonObject) {
        val message = frame.message() ?: return
        if (message.channelId != channelId) return
        val nonce = frame.string("nonce")
        // Opened in the middle of history: a live message would land after a
        // gap. `loadNewer` fetches it in order. Our own echo is the exception.
        if (_state.value.hasNewer && (nonce == null || nonce !in mine)) return

        val current = _state.value.messages
        val withoutOptimistic = if (nonce != null) current.filterNot { it.id == nonce } else current
        if (withoutOptimistic.any { it.id == message.id }) {
            // The page had it already: the optimistic row still has to go.
            if (withoutOptimistic.size != current.size) _state.value = _state.value.copy(messages = withoutOptimistic)
            return
        }
        noticeAuthor(message, live = true)
        botSpoke(message.authorId)
        // Ahead of anything still unconfirmed, which was written to follow it.
        val (waiting, sent) = withoutOptimistic.partition { it.id in mine }
        _state.value = _state.value.copy(
            messages = sent + message + waiting,
            unsent = if (nonce != null) _state.value.unsent - nonce else _state.value.unsent,
        )
        if (gg.pqp.app.nudge.Nudge.isFresh(message, currentUserId, System.currentTimeMillis())) {
            _nudged.tryEmit(message.authorName)
        }
        // They answered, so the "no reply yet" refusal no longer holds.
        if (message.authorId != currentUserId && _state.value.nudgeRefusal != null) {
            clearNudgeRefusal()
        }
    }

    /**
     * The server refused a `message-create` of ours.
     *
     * The reason goes on the composer in plain language. A first send with
     * nothing behind it gets its words back ([handBack]); one that was waiting
     * or resent stays in the transcript, marked, or waits and goes again.
     *
     * A wait (`rate-limited`, `slow-mode`) is taken from `retryAfterMs` when
     * the server says how long, and from the channel's slow mode when it does
     * not. A permanent refusal cancels a countdown that this same send started,
     * since there is no point waiting to be refused again for the same reason.
     *
     * Guarded to this channel like every broadcast: the subscription is per
     * connection and a refusal for the chat that was on screen a second ago
     * still arrives here.
     */
    private fun onRejected(frame: JsonObject) {
        if (frame.string("channelId") != channelId) return
        val nonce = frame.string("nonce")
        val reason = MessageRejectReason.fromWire(frame.string("reason"))
        val retryAfterMs = (frame["retryAfterMs"] as? JsonPrimitive)?.longOrNull ?: 0L
        val automodMessage = frame.string("automodMessage")?.takeIf { it.isNotBlank() }

        // The row, and whether the words go back to the box, are the outbox's
        // decision; see [handBack].
        _state.value = _state.value.copy(sendRefusal = SendRefusal.Rejected(reason, automodMessage))
        val waitMs = when (reason) {
            MessageRejectReason.RateLimited -> retryAfterMs
            MessageRejectReason.SlowMode ->
                if (retryAfterMs > 0) retryAfterMs else _state.value.slowmodeSeconds * 1_000L
            else -> 0L
        }
        if (waitMs > 0) {
            hold(nonce, waitMs)
        } else if (nonce != null && nonce == holdNonce) {
            clearHold()
        }
    }

    /**
     * A moderator's timeout, told to the sender on the send it stopped.
     *
     * The server drops every `message-create` from a timed-out person and
     * answers with this frame instead of `message-rejected` (`B11` in the plan).
     * It names no nonce; what that does to the waiting rows is the outbox's.
     */
    private fun onSanctioned(frame: JsonObject) {
        if (frame.string("channelId") != channelId) return
        val message = frame.string("message") ?: return
        _state.value = _state.value.copy(sendRefusal = SendRefusal.Sanctioned(message))
        clearHold()
    }

    /**
     * A message refused on its first try, with nothing waiting behind it: the
     * words go back to the composer and the row comes down. Attachments too,
     * since the refusal came before the claim and they are still claimable.
     */
    private fun handBack(entry: Unsent) {
        val current = _state.value
        _state.value = current.copy(
            messages = current.messages.filterNot { it.id == entry.nonce },
            unsent = current.unsent - entry.nonce,
            attachments = (current.attachments + entry.attachments).distinctBy { it.localId },
            restoredDraft = entry.message.body.takeIf { it.isNotEmpty() } ?: current.restoredDraft,
        )
    }

    /** The screen has copied [ChatState.restoredDraft] into the box. */
    fun draftRestored() {
        _state.value = _state.value.copy(restoredDraft = null)
    }

    // --- the send hold ---

    /** Which send started the running countdown, so its own refusal can end it. */
    private var holdNonce: String? = null
    private var holdJob: Job? = null

    private fun now(): Long = android.os.SystemClock.elapsedRealtime()

    /**
     * Stop the composer sending for [durationMs].
     *
     * Wall-clock free: `elapsedRealtime` cannot jump when the phone corrects
     * its clock, which would otherwise strand the composer closed for however
     * far the clock moved. The hold releases itself, and takes a wait-shaped
     * refusal with it, because "you can send again in 0s" is not a sentence.
     */
    private fun hold(nonce: String?, durationMs: Long) {
        val until = now() + durationMs
        holdNonce = nonce
        holdJob?.cancel()
        _state.value = _state.value.copy(sendHoldUntilMs = until)
        holdJob = viewModelScope.launch {
            delay(durationMs)
            if (_state.value.sendHoldUntilMs != until) return@launch
            val refusal = _state.value.sendRefusal
            val waitShaped = refusal is SendRefusal.Rejected &&
                (refusal.reason == MessageRejectReason.SlowMode || refusal.reason == MessageRejectReason.RateLimited)
            _state.value = _state.value.copy(
                sendHoldUntilMs = 0L,
                sendRefusal = if (waitShaped) null else refusal,
            )
            holdNonce = null
        }
    }

    private fun clearHold() {
        holdJob?.cancel()
        holdJob = null
        holdNonce = null
        _state.value = _state.value.copy(sendHoldUntilMs = 0L)
    }

    private fun onUpdate(frame: JsonObject) {
        val message = frame.message() ?: return
        if (message.channelId != channelId) return
        replaceMessage(message)
    }

    private fun onDelete(frame: JsonObject) {
        if (frame.string("channelId") != channelId) return
        val id = frame.string("messageId") ?: return
        _state.value = _state.value.copy(
            messages = _state.value.messages.filterNot { it.id == id },
            pinned = PinnedMessages.remove(_state.value.pinned, id),
        )
    }

    /**
     * The same removal, for a run of messages at once. One pass over the list
     * rather than one state write per id, which is the whole reason the server
     * sends one frame instead of a hundred.
     */
    private fun onBulkDelete(frame: JsonObject) {
        if (frame.string("channelId") != channelId) return
        val ids = runCatching {
            frame["messageIds"]!!.jsonArray.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
        }.getOrDefault(emptyList())
        if (ids.isEmpty()) return
        val removed = ids.toSet()
        _state.value = _state.value.copy(
            messages = _state.value.messages.filterNot { it.id in removed },
            pinned = ids.fold(_state.value.pinned) { pinned, id ->
                PinnedMessages.remove(pinned, id)
            },
        )
    }

    /**
     * Somebody reacted, or took a reaction back.
     *
     * The frame is a **delta**, so this is the one path where a count can drift
     * without anything ever erroring: see [applyReactionBroadcast], which this
     * defers the whole rule to and which the web client shares.
     *
     * Guarded to this channel like every other broadcast, because the socket's
     * subscription is per connection and a frame for the chat that was on
     * screen a second ago still arrives here.
     */
    private fun onReaction(frame: JsonObject) {
        if (frame.string("channelId") != channelId) return
        val messageId = frame.string("messageId") ?: return
        val emoji = frame.string("emoji") ?: return
        val userId = frame.string("userId") ?: return
        val added = (frame["added"] as? JsonPrimitive)?.booleanOrNull ?: return

        _state.value = _state.value.copy(
            messages = _state.value.messages.map { message ->
                if (message.id != messageId) {
                    message
                } else {
                    message.copy(
                        reactions = applyReactionBroadcast(
                            reactions = message.reactions,
                            emoji = emoji,
                            userId = userId,
                            displayName = frame.string("displayName"),
                            added = added,
                            currentUserId = currentUserId,
                        ),
                    )
                }
            },
        )
    }

    /**
     * Add or remove one of our own reactions.
     *
     * Applied locally first. A reaction is a round trip over a socket that may
     * be reconnecting, and a pill that does not move until the broadcast comes
     * back reads as a dead control: people tap it again, which sends a second
     * toggle and undoes the first. The broadcast is idempotent against the
     * local change, so the two cannot disagree.
     *
     * A frame that does not leave the phone rolls the pill back rather than
     * leaving it showing a reaction the server never heard about.
     */
    fun toggleReaction(messageId: String, emoji: String, author: gg.pqp.app.core.Me?) {
        // An optimistic row borrows its nonce as its id, and that nonce names
        // no message on the server. The frame would be dropped in silence (this
        // socket has no ack and no error frame) and the pill would sit there
        // looking applied forever. The web client refuses the same case.
        if (messageId in mine) return

        val before = _state.value.messages
        val userId = author?.id ?: return

        currentUserId = userId
        _state.value = _state.value.copy(
            messages = before.map { message ->
                if (message.id != messageId) {
                    message
                } else {
                    message.copy(
                        reactions = toggleOwnReaction(
                            reactions = message.reactions,
                            emoji = emoji,
                            currentUserId = userId,
                            displayName = author.displayName,
                        ),
                    )
                }
            },
        )

        if (!session.realtime.toggleReaction(channelId, messageId, emoji)) {
            _state.value = _state.value.copy(messages = before)
        }
    }

    /**
     * Who we are, for `me` on an incoming reaction.
     *
     * Kept here rather than read from the session on every frame because the
     * broadcast arrives on the socket's collector and the phase is a separate
     * flow; recorded the first time the UI hands us an author, which is also
     * the first time it can matter.
     */
    @Volatile private var currentUserId: String? = null

    /** Told to us by the screen, which is where the session phase is read. */
    fun setCurrentUser(userId: String?) {
        if (userId != null) currentUserId = userId
    }

    /** One expiry per bot, restarted by each frame, so a long run is not cut off by an old timer. */
    private val botWorkExpiry = HashMap<String, Job>()

    private fun onBotNotice(frame: JsonObject) {
        val notice = BotNotice.parse(frame) ?: return
        val now = System.currentTimeMillis()
        if (notice.channelId != channelId || notice.isExpired(now)) return
        _state.value = _state.value.copy(botNotice = notice)
        // "Answers again at 14:00" stops being true at 14:00.
        botNoticeExpiry?.cancel()
        botNoticeExpiry = notice.retryAtMs?.let { retryAt ->
            viewModelScope.launch {
                delay(retryAt - now)
                if (_state.value.botNotice == notice) _state.value = _state.value.copy(botNotice = null)
            }
        }
    }

    private var botNoticeExpiry: Job? = null

    fun dismissBotNotice() {
        if (_state.value.botNotice != null) _state.value = _state.value.copy(botNotice = null)
    }

    private fun onBotActivity(userId: String, name: String, activity: BotActivity) {
        if (userId == currentUserId) return
        _state.value = _state.value.copy(
            botWork = _state.value.botWork + (userId to BotWork(userId, name, activity.tool)),
        )
        botWorkExpiry.remove(userId)?.cancel()
        botWorkExpiry[userId] = viewModelScope.launch {
            kotlinx.coroutines.delay(ServerBots.WORK_LIFETIME_MS)
            botWorkExpiry.remove(userId)
            _state.value = _state.value.copy(botWork = _state.value.botWork - userId)
        }
    }

    /** A bot's row ends with its message, and so does a notice about that bot. */
    private fun botSpoke(authorId: String) {
        if (_state.value.botWork.containsKey(authorId)) {
            botWorkExpiry.remove(authorId)?.cancel()
            _state.value = _state.value.copy(botWork = _state.value.botWork - authorId)
        }
        if (_state.value.botNotice?.botUserId == authorId) {
            _state.value = _state.value.copy(botNotice = null)
        }
    }

    private fun onTyping(frame: JsonObject) {
        if (frame.string("channelId") != channelId) return
        val name = frame.string("displayName") ?: return
        // A bot at work carries `activity`; it is not "typing", it is working.
        val activity = ServerBots.activityOf(frame)
        if (activity != null) {
            val userId = frame.string("userId") ?: return
            onBotActivity(userId, name, activity)
            return
        }
        _state.value = _state.value.copy(typing = _state.value.typing + name)
        viewModelScope.launch {
            kotlinx.coroutines.delay(TYPING_TTL_MS)
            _state.value = _state.value.copy(typing = _state.value.typing - name)
        }
    }

    /**
     * Say something, and answer whether it left the phone.
     *
     * The boolean is load-bearing rather than informational: the composer
     * clears the box on `true` and keeps the typed text on `false`. It used to
     * clear unconditionally, which meant a send during a reconnect swallowed
     * the sentence somebody had just written, with the optimistic row removed a
     * frame later so there was nothing left on screen to retry from.
     */
    fun send(body: String, author: gg.pqp.app.core.Me?): Boolean {
        if (_state.value.composer is ComposerTarget.Edit) return saveEdit(body)
        val trimmed = ChatMarkdown.clampNewlines(body).trim()
        val replyTo = (_state.value.composer as? ComposerTarget.Reply)?.to
        val attachments = _state.value.attachments
        val attachmentIds = attachmentIdsFor(attachments)

        // A message may be text, attachments, or both, never neither: the same
        // rule `requireBodyOrAttachment` puts on the frame server-side. And
        // never while an upload is still running or has failed, because the
        // claim would drop that row and the picture would simply not be there.
        if (attachments.any { it.uploading || it.failed }) return false
        if (trimmed.isEmpty() && attachmentIds.isEmpty()) return false
        // Nor while slow mode is counting down. The server would answer with a
        // `message-rejected` anyway; refusing here keeps the words in the box
        // instead of taking them on a round trip to come back.
        if (_state.value.sendHoldUntilMs > now()) return false
        // Opened in the middle of history, a send would land after a gap. Go to
        // the end first and keep the words in the box; the next tap sends.
        if (_state.value.hasNewer) {
            jumpToLatest()
            return false
        }

        val nonce = UUID.randomUUID().toString()

        // The optimistic row borrows the nonce as its id, which is what makes
        // retiring it a plain filter when the broadcast arrives.
        //
        // Its attachments are drawn from the local URIs rather than from the
        // presigned GETs the server has not sent yet: the file is already on
        // the phone, and a picture that blinks out of the bubble and back in
        // when the broadcast lands is worse than one that never moves. Coil
        // loads a `content://` URI exactly as happily as an https one.
        val optimistic = Message(
            id = nonce,
            channelId = channelId,
            authorId = author?.id.orEmpty(),
            authorName = author?.displayName.orEmpty(),
            authorAvatarUrl = author?.avatarUrl,
            body = trimmed,
            createdAt = java.time.Instant.now().toString(),
            replyTo = replyTo?.let {
                gg.pqp.app.core.ReplyRef(
                    id = it.id,
                    authorId = it.authorId,
                    authorName = it.authorName,
                    excerpt = it.body.take(REPLY_EXCERPT_CHARS),
                )
            },
            attachments = attachments.mapNotNull { attachment ->
                attachment.attachmentId?.let { id ->
                    Attachment(
                        id = id,
                        filename = attachment.filename,
                        contentType = attachment.contentType,
                        byteSize = attachment.byteSize,
                        url = attachment.uri,
                        // The card can draw from the local file before the
                        // server has answered, the way a picture does.
                        voice = attachment.voice?.let {
                            VoiceNote(durationMs = it.durationMs, waveform = it.waveform)
                        },
                    )
                }
            },
        )
        // False means the frame did not leave the phone and nothing is waiting
        // ahead of it: the words stay in the box. `RealtimeClient` is already
        // reconnecting. Once accepted, the outbox keeps it until the server
        // confirms or refuses it.
        mine += nonce
        val accepted = session.outbox.submit(
            Unsent(
                nonce = nonce,
                channelId = channelId,
                message = optimistic,
                attachmentIds = attachmentIds,
                attachments = attachments,
            ),
        )
        if (!accepted) return false
        syncUnsent()
        _state.value = _state.value.copy(
            attachments = emptyList(),
            attachmentRefusal = null,
            sendRefusal = null,
            restoredDraft = null,
            composer = ComposerTarget.New,
        )
        // Slow mode starts counting when the message leaves, the way the web
        // composer does it, so the person sees the wait before the server has
        // to refuse anything. `retryAfterMs` on a refusal corrects it if the
        // two clocks disagree. The one cost: this client knows nothing about
        // permissions, so a member with Manage Messages, whom the server lets
        // through, waits here too. That is the honest price of a countdown
        // that is right for everybody else, until permissions reach Android.
        val slowmode = _state.value.slowmodeSeconds
        if (slowmode > 0) hold(nonce, slowmode * 1_000L)
        return true
    }

    /**
     * Tell the channel somebody is typing, at most once every
     * [TYPING_THROTTLE_MS].
     *
     * The composer calls this on every keystroke, because that is the only
     * moment it knows about. Forwarding every one of them put a frame on the
     * socket per character, which is what the web client's own 2.5 second
     * throttle exists to avoid, and which made a reconnect during typing far
     * worse than a reconnect on its own.
     */
    fun typing() {
        val now = android.os.SystemClock.elapsedRealtime()
        if (!shouldSendTyping(now, lastTypingAt)) return
        lastTypingAt = now
        session.realtime.sendTyping(channelId)
    }

    /**
     * Monotonic, not wall clock: `elapsedRealtime` cannot go backwards when the
     * phone's clock is corrected, which would otherwise strand the throttle
     * closed for however far it jumped.
     */
    private var lastTypingAt = 0L

    override fun onCleared() {
        // An abandoned recording must not keep the microphone open.
        recordingJob?.cancel()
        recorder?.cancel()
        dropDiscarded()
        stopHandingBack?.invoke()
        // Named, because there is more than one chat surface now and the
        // subscription is one per connection. See RealtimeClient.leaveChannel.
        // A forum post leaves only its thread slot: the forum's list, still
        // on the back stack, owns the primary one.
        if (primaryChannelId == null) {
            session.realtime.leaveChannel(channelId)
        } else {
            session.realtime.leaveThread(channelId)
        }
    }

    /**
     * Re-assert this screen's subscription.
     *
     * Called when the screen comes back to the foreground. A second chat opened
     * on top of this one (a notification tap, a conversation) took the single
     * per-connection subscription with it, and popping it back off does not
     * hand it back. Without this the screen underneath sits there looking
     * connected and receives nothing.
     */
    fun resubscribe() {
        subscribe()
    }

    private fun JsonObject.string(key: String): String? =
        this[key]?.jsonPrimitive?.contentOrNull

    private fun JsonObject.message(): Message? = runCatching {
        PqpJson.decodeFromJsonElement(Message.serializer(), this["message"]!!.jsonObject)
    }.getOrNull()

    companion object {
        private const val TYPING_TTL_MS = 4_000L

        private const val RESEND_WAIT_MS = 5_000L
        private const val CATCH_UP_ATTEMPTS = 3
        private const val CATCH_UP_RETRY_MS = 1_000L

        /** What the server answers for a jump target that is deleted or not readable. */
        private val AROUND_GONE_STATUSES = setOf(400, 403, 404)

        /** Extra tail messages the paging duplicate check looks at, beyond the page's own size. */
        private const val TAIL_DEDUPE_SLACK = 50

        /** How many input levels the locked panel's live waveform keeps. */
        private const val LIVE_LEVELS = 48

        /**
         * Stop this far short of the cap, so the recorder's own timer and ours
         * never race to end the same file. The note is still within the
         * server's five minutes and the loss is a tenth of a second.
         */
        private const val LIMIT_MARGIN_MS = 100L
        private const val GIF_SEARCH_DEBOUNCE_MS = 300L

        /** Only for the optimistic row; the server writes the real excerpt. */
        private const val REPLY_EXCERPT_CHARS = 80

        /**
         * Matches `TYPING_THROTTLE_MS` in the web client. The server's own
         * `typing` fan-out has a shorter life than this on the receiving side,
         * which is why it is a floor on sends and not a ceiling on anything.
         */
        internal const val TYPING_THROTTLE_MS = 2_500L

        /** Pure, so the one rule here is pinned by a test. */
        internal fun shouldSendTyping(nowMs: Long, lastSentMs: Long): Boolean =
            lastSentMs == 0L || nowMs - lastSentMs >= TYPING_THROTTLE_MS

        /**
         * Whole seconds left on a hold, rounded up, and 0 once it has passed.
         *
         * Up rather than down because the number is a promise: "1s" that turns
         * into a refusal because 400ms were truncated is the countdown lying.
         * Pure, like [shouldSendTyping], so the one rule here has a test.
         */
        internal fun remainingWaitSeconds(untilMs: Long, nowMs: Long): Int {
            val left = untilMs - nowMs
            if (left <= 0L) return 0
            return ((left + 999L) / 1_000L).toInt()
        }

        fun factory(
            session: SessionStore,
            channelId: String,
            files: AttachmentFiles? = null,
            slowmodeSeconds: Int = 0,
            serverId: String? = null,
            recorder: NoteRecorder? = null,
            callActive: () -> Boolean = { false },
            primaryChannelId: String? = null,
            aroundMessageId: String? = null,
        ) = object : ViewModelProvider.Factory {
            @Suppress("UNCHECKED_CAST")
            override fun <T : ViewModel> create(modelClass: Class<T>): T =
                ChatViewModel(
                    session,
                    channelId,
                    files,
                    slowmodeSeconds,
                    serverId,
                    recorder,
                    callActive,
                    primaryChannelId,
                    aroundMessageId,
                ) as T
        }
    }
}
