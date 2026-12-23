package gg.pqp.app.social.ui

import android.content.Intent
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyItemScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExtendedFloatingActionButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LargeTopAppBar
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.material3.rememberTopAppBarState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import gg.pqp.app.R
import gg.pqp.app.core.Backend
import gg.pqp.app.core.SessionPhase
import gg.pqp.app.core.SessionStore
import gg.pqp.app.social.ConversationFilter
import gg.pqp.app.social.ConversationList
import gg.pqp.app.social.ConversationPins
import gg.pqp.app.social.ConversationPrefs
import gg.pqp.app.social.PrefOutcome
import gg.pqp.app.social.DmSummary
import gg.pqp.app.social.SocialRepository
import gg.pqp.app.ui.components.ChromeDivider
import gg.pqp.app.ui.screens.SheetAction
import gg.pqp.app.ui.screens.channels.mutedChannelIds
import gg.pqp.app.ui.components.pqpLargeTopBarColors
import gg.pqp.app.ui.theme.LookPage
import gg.pqp.app.ui.theme.Motion
import gg.pqp.app.ui.theme.PqpIcons
import gg.pqp.app.ui.theme.Sizes
import gg.pqp.app.ui.theme.Spacing
import gg.pqp.app.ui.theme.TabularFigures
import gg.pqp.app.ui.theme.lookTokens
import java.time.ZonedDateTime
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Conversas: the conversation list, WhatsApp-style, behind `home` in
 * `GET /api/dms/config` (the web's W1 and W6, `docs/` design in the PR).
 *
 * Friends moved into the header (people icon with the lime request badge) so
 * the third bottom tab can be "Tu". A row says who (presence for friends
 * only, from the friends list this client already holds), what was last said
 * (the server's redacted preview, prefixed for the reader), when, how many are
 * waiting, and "digitando..." while somebody types. Search and the three chips
 * run over the list already in memory: no request per keystroke.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ConversasScreen(
    session: SessionStore,
    social: SocialRepository,
    onOpen: (DmSummary) -> Unit,
    onNewConversation: () -> Unit,
    onOpenFriends: () -> Unit,
    onAddFriend: () -> Unit,
    /** A story's call sticker, from the friends strip. */
    onJoinStoryCall: (serverId: String, channelId: String, channelName: String) -> Unit = { _, _, _ -> },
) {
    val conversations by social.conversations.collectAsStateWithLifecycle()
    val loading by social.loadingConversations.collectAsStateWithLifecycle()
    val loaded by social.conversationsLoaded.collectAsStateWithLifecycle()
    val error by social.error.collectAsStateWithLifecycle()
    val friends by social.friends.collectAsStateWithLifecycle()
    val typing by social.typing.collectAsStateWithLifecycle()
    val selfId by social.selfId.collectAsStateWithLifecycle()
    val phase by session.phase.collectAsStateWithLifecycle()
    val handle = (phase as? SessionPhase.Ready)?.me?.handle

    val scrollBehavior = TopAppBarDefaults.exitUntilCollapsedScrollBehavior(rememberTopAppBarState())
    val snackbars = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    var closing by remember { mutableStateOf<DmSummary?>(null) }
    // The row's actions (Fixar, Silenciar, Fechar), from a long press.
    var acting by remember { mutableStateOf<DmSummary?>(null) }
    var query by rememberSaveable { mutableStateOf("") }
    var filter by rememberSaveable { mutableStateOf(ConversationFilter.All) }

    LaunchedEffect(Unit) { social.refreshConversations() }

    // Presence has no frame of its own; the Friends screen polls while it is
    // on screen, and this list does the same so a dot is never stale for long.
    LaunchedEffect(Unit) {
        while (true) {
            social.refreshFriends()
            delay(PRESENCE_POLL_MS)
        }
    }

    LaunchedEffect(error) {
        val message = error ?: return@LaunchedEffect
        if (message.isNotBlank()) snackbars.showSnackbar(message)
        social.clearError()
    }

    // A friend accepted while Conversas was in front: say who, and offer to say hi.
    FriendAcceptedEffect(social, snackbars) { person ->
        scope.launch { social.openConversation(listOf(person.id)).getOrNull()?.let(onOpen) }
    }

    val statusById = remember(friends) { friends.friends.associate { it.id to it.status } }
    // Fixadas and the mute of a conversation, both from the account's stored
    // preferences (the web writes the same keys), so they follow the person.
    val prefs = remember(session) { ConversationPrefs.of(session) }
    val pinnedIds = (phase as? SessionPhase.Ready)?.me?.preferences?.pinnedConversations.orEmpty()
    val mutedIds = mutedChannelIds((phase as? SessionPhase.Ready)?.me?.preferences?.notifications?.channels)
    val shown = remember(conversations, query, filter) {
        ConversationList.filter(conversations, query, filter)
    }
    val (pinnedRows, recentRows) = remember(shown, pinnedIds) { ConversationPins.split(shown, pinnedIds) }
    val waiting = ConversationList.waiting(conversations, mutedIds)
    val haptics = LocalHapticFeedback.current
    val pinLimitText = stringResource(R.string.conversas_pin_limit)
    val togglePin: (DmSummary) -> Unit = { conversation ->
        haptics.performHapticFeedback(HapticFeedbackType.ContextClick)
        val outcome = prefs.togglePin(conversation.channelId) { message ->
            scope.launch { snackbars.showSnackbar(message) }
        }
        if (outcome == PrefOutcome.PinLimit) scope.launch { snackbars.showSnackbar(pinLimitText) }
    }
    val toggleMute: (DmSummary) -> Unit = { conversation ->
        haptics.performHapticFeedback(HapticFeedbackType.ContextClick)
        prefs.toggleMute(conversation.channelId, muted = conversation.channelId !in mutedIds) { message ->
            scope.launch { snackbars.showSnackbar(message) }
        }
    }

    // Plain resources rather than `stringResource`: the preview lambdas run
    // while a row is built, outside any composable scope of their own.
    val resources = LocalContext.current.resources
    val words = ConversationList.PreviewWords(
        you = { text -> resources.getString(R.string.conversas_preview_you, text) },
        groupAuthor = { name, text -> resources.getString(R.string.conversas_preview_group_author, name, text) },
        voice = { duration -> resources.getString(R.string.conversas_preview_voice, duration) },
        gif = stringResource(R.string.conversas_preview_gif),
        attachment = stringResource(R.string.conversas_preview_attachment),
        nudgeSent = stringResource(R.string.conversas_preview_nudge_sent),
        nudgeReceived = stringResource(R.string.conversas_preview_nudge_received),
    )
    val context = LocalContext.current
    val locale = LocalConfiguration.current.locales[0]
    val yesterday = stringResource(R.string.conversas_yesterday)
    val now = remember(conversations) { ZonedDateTime.now() }

    Scaffold(
        modifier = Modifier
            .fillMaxSize()
            .nestedScroll(scrollBehavior.nestedScrollConnection),
        topBar = {
            Column {
                LargeTopAppBar(
                    title = {
                        val collapsed = scrollBehavior.state.collapsedFraction > 0.5f
                        Text(
                            text = stringResource(R.string.conversas_title),
                            style = if (collapsed) {
                                MaterialTheme.typography.titleLarge
                            } else {
                                MaterialTheme.typography.headlineLarge
                            },
                            maxLines = 1,
                        )
                    },
                    actions = {
                        val pending = friends.pendingCount
                        val friendsLabel = if (pending > 0) {
                            pluralStringResource(R.plurals.conversas_friends_requests, pending, pending)
                        } else {
                            stringResource(R.string.conversas_friends)
                        }
                        IconButton(
                            onClick = onOpenFriends,
                            modifier = Modifier.testTag("conversas.friends"),
                        ) {
                            BadgedBox(badge = { CountBadge(count = pending, loud = true) }) {
                                Icon(
                                    imageVector = PqpIcons.People,
                                    contentDescription = friendsLabel,
                                    modifier = Modifier.size(Sizes.iconAction),
                                )
                            }
                        }
                    },
                    colors = pqpLargeTopBarColors(),
                    expandedHeight = Sizes.largeTopBarExpanded,
                    scrollBehavior = scrollBehavior,
                )
                ChromeDivider()
            }
        },
        floatingActionButton = {
            if (conversations.isNotEmpty()) {
                ExtendedFloatingActionButton(
                    onClick = onNewConversation,
                    icon = {
                        Icon(
                            imageVector = PqpIcons.Edit,
                            contentDescription = null,
                            modifier = Modifier.size(Sizes.iconAction),
                        )
                    },
                    text = { Text(stringResource(R.string.conversas_new)) },
                    shape = lookTokens.fabShape,
                    containerColor = lookTokens.accentFill,
                    contentColor = lookTokens.onAccentFill,
                    modifier = Modifier.testTag("dms.new"),
                )
            }
        },
        snackbarHost = { SnackbarHost(snackbars) },
    ) { padding ->
        Column(
            Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
        // Friends' stories: under the title, above search, and above the
        // empty-list welcome too ("Teu story" is how a first story starts).
        // Outside the lazy list on purpose: a list keeps its place by the first
        // visible key, so a strip arriving a beat after the rows would be
        // inserted above the viewport and never seen.
        gg.pqp.app.stories.ui.StoriesSection(
            session = session,
            serverId = null,
            contextLabel = stringResource(R.string.stories_viewer_friends),
            onJoinCall = onJoinStoryCall,
        )
        PullToRefreshBox(
            isRefreshing = loading,
            onRefresh = social::refreshConversations,
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
        ) {
            if (conversations.isEmpty()) {
                if (!loading && !loaded) {
                    // The inbox never answered: say so and offer a retry,
                    // rather than welcoming the person to an empty list they
                    // may not have.
                    gg.pqp.app.ui.components.EmptyState(
                        text = stringResource(R.string.error_network),
                        actionLabel = stringResource(R.string.connection_retry),
                        onAction = social::refreshConversations,
                        modifier = Modifier.testTag("conversas.loadFailed"),
                    )
                } else if (!loading) {
                    EmptyConversas(
                        onAddFriend = onAddFriend,
                        onInvite = {
                            val link = handle?.let { "${Backend.appUrl.trimEnd('/')}/@$it" } ?: Backend.appUrl
                            val send = Intent(Intent.ACTION_SEND)
                                .setType("text/plain")
                                .putExtra(Intent.EXTRA_TEXT, context.getString(R.string.conversas_invite_text, link))
                            context.startActivity(Intent.createChooser(send, null))
                        },
                    )
                }
            } else {
                LazyColumn(
                    contentPadding = PaddingValues(bottom = 96.dp),
                    modifier = Modifier
                        .fillMaxSize()
                        .testTag("dms.list"),
                ) {
                    item(key = "search") {
                        SearchBox(query = query, onQuery = { query = it })
                    }
                    item(key = "chips") {
                        FilterChips(filter = filter, waiting = waiting, onFilter = { filter = it })
                    }
                    if (shown.isEmpty()) {
                        item(key = "nothing") {
                            Text(
                                text = when {
                                    query.isNotBlank() -> stringResource(R.string.conversas_no_match, query.trim())
                                    filter == ConversationFilter.Unread -> stringResource(R.string.conversas_empty_unread)
                                    else -> stringResource(R.string.conversas_empty_groups)
                                },
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                textAlign = TextAlign.Center,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(Spacing.xl)
                                    .testTag("conversas.nothing"),
                            )
                        }
                    }
                    if (pinnedRows.isNotEmpty()) {
                        item(key = "section-pinned") { SectionLabel(stringResource(R.string.conversas_section_pinned), pinned = true) }
                    }
                    val rowFor: @Composable LazyItemScope.(DmSummary, Boolean) -> Unit = { conversation, pinned ->
                        val other = conversation.participants.singleOrNull()
                        val typists = typing[conversation.channelId].orEmpty()
                        SwipeableConversa(
                            pinned = pinned,
                            onPin = { togglePin(conversation) },
                            onClose = { closing = conversation },
                            modifier = Modifier.animateItem(),
                        ) {
                            ConversaRow(
                                conversation = conversation,
                                status = if (!conversation.isGroup && other != null) statusById[other.id] else null,
                                preview = conversation.lastMessage?.let {
                                    ConversationList.previewLine(it, selfId, conversation.isGroup, words)
                                },
                                typing = when {
                                    typists.isEmpty() -> null
                                    conversation.isGroup ->
                                        stringResource(R.string.conversas_typing_named, typists.first())
                                    else -> stringResource(R.string.conversas_typing)
                                },
                                time = ConversationList.listTime(conversation.lastMessageAt, now, locale, yesterday),
                                pinned = pinned,
                                muted = conversation.channelId in mutedIds,
                                onClick = { onOpen(conversation) },
                                onLongClick = { acting = conversation },
                            )
                        }
                    }
                    // A row that jumps to the top on a new message glides there;
                    // Compose scales the spring by the animator duration scale, so
                    // "remove animations" makes it a jump.
                    items(pinnedRows, key = { it.channelId }) { rowFor(it, true) }
                    if (pinnedRows.isNotEmpty() && recentRows.isNotEmpty()) {
                        item(key = "section-recent") { SectionLabel(stringResource(R.string.conversas_section_recent), pinned = false) }
                    }
                    items(recentRows, key = { it.channelId }) { rowFor(it, false) }
                }
            }
        }
        }
    }

    LookPage {
        acting?.let { conversation ->
            ConversationActionsSheet(
                conversation = conversation,
                pinned = conversation.channelId in pinnedIds,
                muted = conversation.channelId in mutedIds,
                onPin = { acting = null; togglePin(conversation) },
                onMute = { acting = null; toggleMute(conversation) },
                onClose = { acting = null; closing = conversation },
                onDismiss = { acting = null },
            )
        }

        closing?.let { conversation ->
            val title = conversationTitle(conversation)
            AlertDialog(
                onDismissRequest = { closing = null },
                title = { Text(stringResource(R.string.dms_close_prompt, title)) },
                text = { Text(stringResource(R.string.dms_close_explanation)) },
                confirmButton = {
                    TextButton(
                        onClick = {
                            closing = null
                            scope.launch { social.closeConversation(conversation.channelId) }
                        },
                    ) { Text(stringResource(R.string.dms_close)) }
                },
                dismissButton = {
                    TextButton(onClick = { closing = null }) { Text(stringResource(R.string.cancel)) }
                },
            )
        }
    }
}

@Composable
private fun SearchBox(query: String, onQuery: (String) -> Unit) {
    val container = MaterialTheme.colorScheme.surfaceContainerHigh
    TextField(
        value = query,
        onValueChange = { onQuery(it.take(64)) },
        singleLine = true,
        shape = lookTokens.searchShape,
        textStyle = MaterialTheme.typography.bodyLarge,
        leadingIcon = {
            Icon(PqpIcons.Search, contentDescription = null, modifier = Modifier.size(Sizes.iconInline))
        },
        trailingIcon = if (query.isNotEmpty()) {
            {
                IconButton(onClick = { onQuery("") }) {
                    Icon(
                        PqpIcons.Close,
                        contentDescription = stringResource(R.string.cancel),
                        modifier = Modifier.size(Sizes.iconInline),
                    )
                }
            }
        } else {
            null
        },
        placeholder = { Text(stringResource(R.string.conversas_search)) },
        colors = TextFieldDefaults.colors(
            focusedContainerColor = container,
            unfocusedContainerColor = container,
            focusedIndicatorColor = Color.Transparent,
            unfocusedIndicatorColor = Color.Transparent,
            focusedLeadingIconColor = MaterialTheme.colorScheme.onSurfaceVariant,
            unfocusedLeadingIconColor = MaterialTheme.colorScheme.onSurfaceVariant,
            focusedPlaceholderColor = MaterialTheme.colorScheme.onSurfaceVariant,
            unfocusedPlaceholderColor = MaterialTheme.colorScheme.onSurfaceVariant,
            cursorColor = MaterialTheme.colorScheme.primary,
        ),
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Spacing.gutter, vertical = Spacing.sm)
            .testTag("conversas.search"),
    )
}

@Composable
private fun FilterChips(
    filter: ConversationFilter,
    waiting: Int,
    onFilter: (ConversationFilter) -> Unit,
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(Spacing.sm),
        modifier = Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = Spacing.gutter)
            .padding(bottom = Spacing.xs),
    ) {
        ConversationFilter.entries.forEach { entry ->
            FilterChip(
                selected = filter == entry,
                onClick = { onFilter(entry) },
                label = {
                    Text(
                        stringResource(
                            when (entry) {
                                ConversationFilter.All -> R.string.conversas_filter_all
                                ConversationFilter.Unread -> R.string.conversas_filter_unread
                                ConversationFilter.Groups -> R.string.conversas_filter_groups
                            },
                        ),
                    )
                },
                trailingIcon = if (entry == ConversationFilter.Unread && waiting > 0) {
                    { CountBadge(count = waiting, loud = false, danger = true) }
                } else {
                    null
                },
                shape = MaterialTheme.shapes.large,
                // The selected chip is a quiet lime wash with lime text, the
                // same treatment as the bottom bar's selected tab, so the one
                // solid lime object on the screen stays the Nova conversa
                // button.
                colors = FilterChipDefaults.filterChipColors(
                    selectedContainerColor = lookTokens.chipSelected,
                    selectedLabelColor = MaterialTheme.colorScheme.primary,
                    containerColor = lookTokens.chip,
                    labelColor = MaterialTheme.colorScheme.onSurface,
                ),
                border = if (filter == entry && lookTokens.chipSelectedEdge != Color.Transparent) {
                    BorderStroke(1.5.dp, lookTokens.chipSelectedEdge)
                } else {
                    null
                },
                modifier = Modifier.testTag("conversas.filter.${entry.name.lowercase()}"),
            )
        }
    }
}

/**
 * One conversation, WhatsApp anatomy: avatar (with presence for a friend),
 * name and time on the first line, preview or "digitando..." and the count on
 * the second. No divider between rows: the rhythm separates them.
 */
@OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
@Composable
private fun ConversaRow(
    conversation: DmSummary,
    status: String?,
    preview: String?,
    typing: String?,
    time: String?,
    onClick: () -> Unit,
    onLongClick: () -> Unit,
    modifier: Modifier = Modifier,
    pinned: Boolean = false,
    muted: Boolean = false,
) {
    // A muted conversation badges nothing and is not bold: it is quiet on purpose.
    val unread = if (muted) 0 else conversation.unread.count
    val interactions = remember { MutableInteractionSource() }
    val pressed by interactions.collectIsPressedAsState()
    val rowColor by animateColorAsState(
        targetValue = if (pressed) MaterialTheme.colorScheme.surfaceContainerHigh else Color.Transparent,
        animationSpec = tween(if (pressed) 0 else Motion.QUICK_MILLIS),
        label = "conversa-press",
    )

    Row(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = Sizes.conversationRow)
            .combinedClickable(
                interactionSource = interactions,
                indication = null,
                onClick = onClick,
                onLongClick = onLongClick,
            )
            .background(MaterialTheme.colorScheme.surface)
            .background(rowColor)
            .padding(horizontal = Spacing.gutter, vertical = Spacing.sm)
            .testTag("conversas.row"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val other = conversation.participants.singleOrNull()
        if (other != null && !conversation.isGroup) {
            PersonAvatar(
                name = other.displayName,
                avatarUrl = other.avatarUrl,
                status = status,
                size = Sizes.avatarConversation + 4.dp,
                seed = other.id,
            )
        } else {
            ConversationAvatar(conversation.participants, size = Sizes.avatarConversation + 4.dp)
        }
        Spacer(Modifier.width(Spacing.md))
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = conversationTitle(conversation),
                    style = MaterialTheme.typography.titleSmall,
                    color = MaterialTheme.colorScheme.onSurface,
                    fontWeight = if (unread > 0) FontWeight.Bold else null,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                if (pinned) {
                    val words = stringResource(R.string.conversas_pinned_state)
                    Icon(
                        PqpIcons.Pin,
                        contentDescription = words,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(start = Spacing.sm).size(14.dp).testTag("conversas.row.pinned"),
                    )
                }
                if (time != null) {
                    Text(
                        text = time,
                        style = MaterialTheme.typography.labelMedium.copy(fontFeatureSettings = TabularFigures),
                        // The accent says "this one is new" without a word.
                        color = if (unread > 0) {
                            lookTokens.news
                        } else {
                            MaterialTheme.colorScheme.onSurfaceVariant
                        },
                        fontWeight = if (unread > 0) FontWeight.SemiBold else null,
                        maxLines = 1,
                        modifier = Modifier.padding(start = Spacing.sm),
                    )
                }
            }
            Spacer(Modifier.height(2.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                val line = typing ?: preview ?: when {
                    conversation.isGroup -> pluralStringResource(
                        R.plurals.dms_group_people,
                        conversation.participants.size + 1,
                        conversation.participants.size + 1,
                    )
                    conversation.lastMessageAt == null -> stringResource(R.string.dms_no_messages)
                    else -> ""
                }
                Text(
                    text = line,
                    style = MaterialTheme.typography.bodyMedium,
                    color = if (typing != null) {
                        MaterialTheme.colorScheme.primary
                    } else if (unread > 0) {
                        MaterialTheme.colorScheme.onSurface
                    } else {
                        MaterialTheme.colorScheme.onSurfaceVariant
                    },
                    fontStyle = if (typing != null) FontStyle.Italic else null,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier
                        .weight(1f)
                        .testTag(if (typing != null) "conversas.row.typing" else "conversas.row.preview"),
                )
                if (muted) {
                    val words = stringResource(R.string.channels_muted)
                    Icon(
                        PqpIcons.ChannelMuted,
                        contentDescription = words,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(start = Spacing.sm).size(16.dp).testTag("conversas.row.muted"),
                    )
                }
                if (unread > 0) {
                    val label = ConversationList.countLabel(unread)
                    CountBadge(
                        count = unread,
                        loud = false,
                        danger = true,
                        label = label,
                        modifier = Modifier
                            .padding(start = Spacing.sm)
                            .semantics { label?.let { contentDescription = it } },
                    )
                }
            }
        }
    }
}

/**
 * An account with no conversation at all. The biggest drop-off for DMs is an
 * empty list, and the people are already in the account's servers, so the
 * screen leads to people instead of saying "nothing here".
 */
@Composable
private fun EmptyConversas(onAddFriend: () -> Unit, onInvite: () -> Unit) {
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = Spacing.xl)
            .testTag("conversas.empty"),
    ) {
        Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier
                .size(72.dp)
                .background(MaterialTheme.colorScheme.surfaceContainerHigh, MaterialTheme.shapes.extraLarge),
        ) {
            Icon(
                PqpIcons.Messages,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.primary,
                modifier = Modifier.size(32.dp),
            )
        }
        Spacer(Modifier.height(Spacing.lg))
        Text(
            text = stringResource(R.string.conversas_empty_title),
            style = MaterialTheme.typography.headlineSmall,
            color = MaterialTheme.colorScheme.onSurface,
            textAlign = TextAlign.Center,
        )
        Spacer(Modifier.height(Spacing.sm))
        Text(
            text = stringResource(R.string.conversas_empty_body),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
        )
        Spacer(Modifier.height(Spacing.xl))
        Button(
            onClick = onAddFriend,
            shape = lookTokens.rowShape,
            colors = ButtonDefaults.buttonColors(
                containerColor = lookTokens.accentFill,
                contentColor = lookTokens.onAccentFill,
            ),
            modifier = Modifier
                .fillMaxWidth()
                .testTag("conversas.empty.addFriend"),
        ) {
            Icon(PqpIcons.AddFriend, contentDescription = null, modifier = Modifier.size(Sizes.iconInline))
            Spacer(Modifier.width(Spacing.sm))
            Text(stringResource(R.string.friends_add))
        }
        Spacer(Modifier.height(Spacing.sm))
        OutlinedButton(
            onClick = onInvite,
            shape = lookTokens.rowShape,
            modifier = Modifier
                .fillMaxWidth()
                .testTag("conversas.empty.invite"),
        ) {
            Icon(PqpIcons.Link, contentDescription = null, modifier = Modifier.size(Sizes.iconInline))
            Spacer(Modifier.width(Spacing.sm))
            Text(stringResource(R.string.conversas_empty_invite))
        }
    }
}

/** "Fixadas" / "Recentes" over the rows, the web list's two sections. */
@Composable
private fun SectionLabel(text: String, pinned: Boolean) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = Spacing.gutter)
            .padding(top = Spacing.md, bottom = Spacing.xs),
    ) {
        if (pinned) {
            Icon(
                PqpIcons.Pin,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(12.dp),
            )
            Spacer(Modifier.width(Spacing.xs + 2.dp))
        }
        Text(
            text = if (lookTokens.sectionCaps) text.uppercase() else text,
            style = lookTokens.sectionStyle,
            fontWeight = FontWeight.SemiBold,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.testTag(if (pinned) "conversas.section.pinned" else "conversas.section.recent"),
        )
    }
}

/**
 * A row you can swipe: to the right pins (or unpins), to the left closes, both
 * the way iOS does it. A swipe only ASKS: the row springs back, because pinning
 * moves the row to Fixadas by itself and closing asks first, so a half swipe
 * never leaves a row stranded off to one side.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SwipeableConversa(
    pinned: Boolean,
    onPin: () -> Unit,
    onClose: () -> Unit,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    val state = rememberSwipeToDismissBoxState(
        confirmValueChange = { target ->
            when (target) {
                SwipeToDismissBoxValue.StartToEnd -> onPin()
                SwipeToDismissBoxValue.EndToStart -> onClose()
                SwipeToDismissBoxValue.Settled -> Unit
            }
            // Never stays dismissed: the row comes back where it was.
            false
        },
    )
    SwipeToDismissBox(
        state = state,
        modifier = modifier.testTag("conversas.swipe"),
        backgroundContent = {
            val toward = state.dismissDirection
            val pinning = toward == SwipeToDismissBoxValue.StartToEnd
            val closing = toward == SwipeToDismissBoxValue.EndToStart
            val colors = MaterialTheme.colorScheme
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(
                        when {
                            pinning -> colors.primary.copy(alpha = 0.18f)
                            closing -> colors.error.copy(alpha = 0.18f)
                            else -> Color.Transparent
                        },
                    )
                    .padding(horizontal = Spacing.xl),
                contentAlignment = if (closing) Alignment.CenterEnd else Alignment.CenterStart,
            ) {
                if (pinning) {
                    Icon(
                        if (pinned) PqpIcons.Unpin else PqpIcons.Pin,
                        contentDescription = null,
                        tint = colors.primary,
                        modifier = Modifier.size(Sizes.iconAction),
                    )
                } else if (closing) {
                    Icon(
                        PqpIcons.Close,
                        contentDescription = null,
                        tint = colors.error,
                        modifier = Modifier.size(Sizes.iconAction),
                    )
                }
            }
        },
    ) { content() }
}

/** The long-press menu of a conversation: Fixar, Silenciar, Fechar a conversa. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ConversationActionsSheet(
    conversation: DmSummary,
    pinned: Boolean,
    muted: Boolean,
    onPin: () -> Unit,
    onMute: () -> Unit,
    onClose: () -> Unit,
    onDismiss: () -> Unit,
) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        modifier = Modifier.testTag("conversas.actions"),
    ) {
        Column(Modifier.fillMaxWidth().navigationBarsPadding().padding(bottom = Spacing.lg)) {
            Text(
                text = conversationTitle(conversation),
                style = MaterialTheme.typography.titleMedium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(horizontal = Spacing.gutter).padding(bottom = Spacing.sm),
            )
            SheetAction(
                icon = if (pinned) PqpIcons.Unpin else PqpIcons.Pin,
                label = stringResource(if (pinned) R.string.conversas_unpin else R.string.conversas_pin),
                testTag = "conversas.action.pin",
                onClick = onPin,
            )
            SheetAction(
                icon = if (muted) PqpIcons.Notifications else PqpIcons.ChannelMuted,
                label = stringResource(if (muted) R.string.conversas_unmute else R.string.conversas_mute),
                testTag = "conversas.action.mute",
                onClick = onMute,
            )
            SheetAction(
                icon = PqpIcons.Close,
                label = stringResource(R.string.conversas_close_action),
                testTag = "conversas.action.close",
                destructive = true,
                onClick = onClose,
            )
        }
    }
}

private const val PRESENCE_POLL_MS = 15_000L

