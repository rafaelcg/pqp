package gg.pqp.app.core

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive

/**
 * One decoder for the whole app.
 *
 * `ignoreUnknownKeys` is not laziness: the API grows fields (threads, embeds,
 * webhook embeds, permissions) faster than this client models them, and a
 * strict parse would turn every one of those into a channel that cannot load
 * rather than a field nobody reads.
 *
 * `explicitNulls = false` keeps outbound frames free of `"replyToId": null`,
 * which the server's zod schemas reject as a present-but-wrong-typed field
 * rather than treating as absent.
 */
val PqpJson: Json = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
    coerceInputValues = true
    encodeDefaults = false
    isLenient = false
}

// --- account ---

@Serializable
data class Me(
    val id: String,
    val displayName: String,
    val username: String? = null,
    val discriminator: String? = null,
    val tag: String? = null,
    val avatarUrl: String? = null,
    val handle: String? = null,
    val bannerUrl: String? = null,
    val dmPrivacy: String = "server_members",
    /**
     * `"pending" | "passed" | "blocked"`.
     *
     * This is the one field that decides whether the rest of the API is usable
     * at all: everything except `/api/me`, the age check itself, export and
     * delete answers 403 until it reads `passed`, and the WebSocket refuses the
     * handshake outright. A client that ignores it looks broken rather than
     * unfinished.
     */
    val ageGate: String? = null,
    /**
     * Whether the age gate says the date back in words before sending it
     * (`age_gate_readback`, a runtime kill switch). The server sends it only
     * while [ageGate] is `pending`, the one moment a client can use it. Absent
     * is read as off, like the web and iOS, see `ageGateReadbackEnabled`.
     */
    val ageGateReadback: Boolean? = null,
    /**
     * The account's stored preferences, of which only `onboardedAt` is read
     * here. Null means the API predates the preference store, which is read
     * as "this deployment cannot record that onboarding ran", so the wizard
     * never runs rather than running on every launch forever. Same rule as
     * `shouldRunOnboarding` in `client/src/lib/onboarding.ts`.
     */
    val preferences: MePreferences? = null,
)

@Serializable
data class MePreferences(
    /** Finished, skipped, or grandfathered. Present means "not again", on every device. */
    val onboardedAt: String? = null,
    /**
     * The notification levels the web's menus write. Only the per-channel map
     * is read on Android, to dim the channels this person silenced.
     */
    val notifications: MeNotificationPreferences? = null,
    /** Chamar a atenção, both ways. Absent reads as on (`nudgesAllowed`). */
    val allowNudges: Boolean? = null,
    /** The manual status (`manualStatusSchema`); absent reads as online (see [OwnStatus]). */
    val status: String? = null,
    /** Voice note transcription, both halves on unless turned off (see [VoiceTranscriptionPrefs]). */
    val voiceTranscription: VoiceTranscriptionPrefs? = null,
    /**
     * Fixadas: conversation (channel) ids pinned to the top of Conversas, newest
     * pin first. The same key the web rail writes, replaced whole on a write.
     */
    val pinnedConversations: List<String>? = null,
    /**
     * The look (`APPEARANCE_PREFERENCES`), the web's key. Only `"pqp"` means anything
     * here; every other value paints today's app. See `gg.pqp.app.look`.
     */
    @Serializable(with = gg.pqp.app.look.LenientAppearance::class)
    val appearance: String? = null,
)

/**
 * `userPreferencesSchema.voiceTranscription`: `mine` (my notes may be transcribed, copied onto each
 * note when it is sent) and `show` (I read transcripts). Absent reads as true, and the preference is
 * replaced as a whole on write, so every write sends both halves.
 */
@Serializable
data class VoiceTranscriptionPrefs(
    val mine: Boolean? = null,
    val show: Boolean? = null,
) {
    val mineOn: Boolean get() = mine != false
    val showOn: Boolean get() = show != false
}

/** `notificationPreferencesSchema`, the two level maps this client reads. */
@Serializable
data class MeNotificationPreferences(
    /** Channel id to `"all" | "mentions" | "none"`. A conversation is a channel here too. */
    val channels: Map<String, String> = emptyMap(),
    /** Server id to the same levels: a server set to `none` badges nothing on the list. */
    val servers: Map<String, String> = emptyMap(),
)

// --- servers and channels ---

@Serializable
data class ServerSummary(
    val id: String,
    val name: String,
    val ownerId: String,
    val role: String? = null,
    val createdAt: String,
    val iconUrl: String? = null,
    val bannerUrl: String? = null,
    val isCommunity: Boolean = false,
    /**
     * The owner's own switch for the Baú (`servers.community_home_enabled`).
     * Defaulted, because a server that predates the feature does not send it
     * and must still decode. The row needs this AND the instance flag from
     * `GET /api/community-home/config`; see `gg.pqp.app.bau`.
     */
    val communityHomeEnabled: Boolean = false,
)

@Serializable
data class ServersResponse(val servers: List<ServerSummary> = emptyList())

/**
 * `locale` names the one category a new server starts with while the mixed
 * channel list is on ("Canais", "Channels", "Canales"). An older server
 * ignores the key.
 */
@Serializable
data class CreateServerRequest(val name: String, val locale: String? = null)

/**
 * `PUT /api/servers/order`: the whole order this account sees, top to bottom.
 * `origin` names the sender (up to 64 characters) and comes back on the
 * `server-order-update` frame, so a phone can tell its own echo from another
 * tab's or device's change.
 */
@Serializable
data class ServerOrderRequest(val serverIds: List<String>, val origin: String? = null)

/** The app's language as the server's `locale` enum spells it: `pt-BR`, `en` or `es`. */
fun serverLocale(language: String = java.util.Locale.getDefault().language): String = when (language.lowercase()) {
    "pt" -> "pt-BR"
    "es" -> "es"
    else -> "en"
}

@Serializable
data class CreateServerResponse(
    val server: ServerSummary,
    val channels: List<Channel> = emptyList(),
)

/**
 * What redeeming an invite answers with.
 *
 * Already being a member is a *success* and needs no special case: the server
 * inserts `ON CONFLICT DO NOTHING`, does not burn a use, and returns the same
 * server. Following a link twice therefore just takes you there.
 *
 * [channelId] is the voice channel the invite was made in, sent only when this
 * person may see and enter it (`JoinInviteResponse` in `packages/shared/src/api.ts`).
 * Absent on every ordinary invite and on a server that predates it.
 */
@Serializable
data class JoinInviteResponse(
    val serverId: String,
    val serverName: String = "",
    val channelId: String? = null,
)

/**
 * One invite, as `mapInvite` in `server/src/services/invites.ts` shapes it.
 *
 * `maxUses` and `expiresAt` are null for "unlimited" and "never"; `uses`
 * counts redemptions that actually added a member (rejoining does not burn
 * one). `serverName` is only filled on the by-code preview, not on a server's
 * own list, so it is defaulted rather than required.
 */
@Serializable
data class Invite(
    val id: String,
    val code: String,
    val serverId: String,
    val serverName: String? = null,
    val maxUses: Int? = null,
    val uses: Int = 0,
    val expiresAt: String? = null,
    val createdAt: String = "",
)

@Serializable
data class InvitesResponse(val invites: List<Invite> = emptyList())

@Serializable
data class InviteResponse(val invite: Invite)

/**
 * `createInviteSchema` in `packages/shared/src/api.ts`. Both fields are
 * optional and null means "no limit"; `encodeDefaults = false` on [PqpJson]
 * keeps an unset field off the wire rather than sending an explicit null.
 */
@Serializable
data class CreateInviteRequest(
    val maxUses: Int? = null,
    val expiresInHours: Int? = null,
)

/**
 * `kind` is what the row *is* (`server` / `dm` / `group`); `type` is what it
 * *carries* (`text` / `voice` / `category`). They are two different fields and
 * conflating them is how a category ends up rendered as an empty text channel.
 */
@Serializable
data class Channel(
    val id: String,
    val serverId: String? = null,
    val kind: String = "server",
    val name: String,
    val type: String,
    val position: Double = 0.0,
    val isPrivate: Boolean = false,
    val topic: String? = null,
    val parentId: String? = null,
    /**
     * Seconds a member must wait between sends; 0 is off. Defaulted so a
     * server that predates slow mode still parses. The composer reads it to
     * start its own countdown, instead of learning about the rule from the
     * first `message-rejected`.
     */
    val slowmodeSeconds: Int = 0,
) {
    val isText: Boolean get() = type == "text"
    // A watch party is a voice room with a gated stage; this app joins it as audience.
    val isVoice: Boolean get() = type == "voice" || type == "watch_party"
    val isCategory: Boolean get() = type == "category"

    /**
     * Holds posts instead of messages (`packages/shared/src/forums.ts`). Its
     * row sits with the text channels and opens the forum screen, never a
     * chat: a forum carries no message of its own.
     */
    val isForum: Boolean get() = type == "forum"

    /**
     * Holds songs instead of messages (`packages/shared/src/jam.ts`). The row is
     * drawn only where `GET /api/jam/config` says `enabled`, so with the flag
     * off nothing changes anywhere; it opens the jam wall, never a chat.
     */
    val isJam: Boolean get() = type == "jam"
}

@Serializable
data class ChannelsResponse(val channels: List<Channel> = emptyList())

// --- messages ---

@Serializable
data class Attachment(
    val id: String,
    val filename: String,
    val contentType: String,
    val byteSize: Long = 0,
    val width: Int? = null,
    val height: Int? = null,
    /** Presigned and expiring. Re-mint through `/api/attachments/:id/url`. */
    val url: String,
    /**
     * Set only on a voice note, absent on every other attachment and on every
     * row an older server sent. Null is the ordinary case, and a note whose
     * block failed to decode degrades to the plain audio chip it always was.
     */
    val voice: VoiceNote? = null,
) {
    val isImage: Boolean get() = contentType.startsWith("image/")

    /** A voice note: audio bytes plus the block the card draws from. */
    val isVoiceNote: Boolean get() = voice != null && contentType.startsWith("audio/")

    /**
     * Media that needs a player rather than a decoder.
     *
     * Split from [isImage] for the reason `isVideoContentType` is split from
     * `isImageContentType` in `packages/shared/src/attachments.ts`: an image is
     * fetched on sight, and a video must cost nothing at all until somebody
     * asks for it. The allowlist is `video/mp4` and `video/webm`; the prefix
     * test matches shared rather than enumerating them here.
     */
    val isVideo: Boolean get() = contentType.startsWith("video/")

    /**
     * Whether this is an animated format, which is only ever a hint.
     *
     * Nothing branches on it to *decide* how to draw: Coil sniffs the bytes.
     * It exists so the accessible name can say "GIF" for a picker GIF whose
     * filename is a title rather than a file, which is the common case.
     */
    val isAnimatedImage: Boolean
        get() = contentType == "image/gif" || contentType == "image/webp"
}

/**
 * The `voice` block of a stored attachment (`voiceNoteSchema` in
 * `packages/shared/src/attachments.ts`).
 *
 * Every field but the first two arrives with later server work, so each one
 * defaults and the whole block is tolerant: a server that predates receipts
 * sends neither `listenedByMe` nor `listenedBy`, and a note must still draw.
 *
 * `listenedBy` is kept as raw JSON because the contract moved while this was
 * being written: the schema on `main` lists user ids, and the listens contract
 * lists `{userId, listenedAt}` objects. [listeners] reads either, so a build
 * does not stop decoding messages the day the server picks one.
 */
@Serializable
data class VoiceNote(
    val durationMs: Long = 0,
    /** 64 peaks, one byte each, base64. Decoded by `decodeWaveform`. */
    val waveform: String = "",
    val listenedByMe: Boolean = false,
    val listenedBy: List<JsonElement>? = null,
    /**
     * Absent when the `voice_note_transcription` flag is off where the note lives, or its sender did
     * not allow one: no block, no transcript line. See [NoteTranscript].
     */
    val transcript: NoteTranscript? = null,
) {
    /** Who has heard it, as far as the server was willing to say. */
    val listeners: List<NoteListener>
        get() = listenedBy.orEmpty().mapNotNull { element ->
            when (element) {
                is JsonPrimitive ->
                    element.contentOrNull?.let { NoteListener(it, null) }

                is JsonObject -> {
                    val id = (element["userId"] as? JsonPrimitive)?.contentOrNull
                    val at = (element["listenedAt"] as? JsonPrimitive)?.contentOrNull
                    id?.let { NoteListener(it, at) }
                }

                else -> null
            }
        }
}

/**
 * A note's transcript as it travels (`voiceNoteTranscriptSchema`): on the `voice` block, on the
 * `voice-note-transcript` frame and as the answer to `POST /api/attachments/:id/transcript`.
 * `text` is set only when [status] is `done`. [status] is a string rather than an enum so a value a
 * newer server adds decodes (and reads as "nothing to draw") instead of failing the whole message.
 */
@Serializable
data class NoteTranscript(
    val status: String = "none",
    val text: String? = null,
    val language: String? = null,
)

/** One person who played a note, and when if the server said. */
data class NoteListener(val userId: String, val listenedAt: String?)

/**
 * `GET /api/attachments/:id/url`: a freshly presigned read URL.
 *
 * `expiresAt` is on the wire and nothing here reads it. A player that has
 * already failed is a better signal than a clock the device may not agree
 * with, so the retry is driven by the error rather than by the expiry.
 */
@Serializable
data class AttachmentUrlResponse(
    val url: String,
    val expiresAt: String? = null,
)

@Serializable
data class ReplyRef(
    val id: String,
    val authorId: String? = null,
    val authorName: String? = null,
    val excerpt: String = "",
    val deleted: Boolean = false,
)

@Serializable
data class ReactionUser(val id: String, val displayName: String)

@Serializable
data class Reaction(
    val emoji: String,
    val count: Int = 0,
    val me: Boolean = false,
    val users: List<ReactionUser> = emptyList(),
)

@Serializable
data class Message(
    val id: String,
    val channelId: String,
    val authorId: String,
    val authorName: String,
    val authorTag: String? = null,
    val authorAvatarUrl: String? = null,
    val body: String = "",
    val createdAt: String,
    val editedAt: String? = null,
    val reactions: List<Reaction> = emptyList(),
    val replyTo: ReplyRef? = null,
    val attachments: List<Attachment> = emptyList(),
    val pinnedAt: String? = null,
    val isWebhook: Boolean = false,
    /**
     * The embeds a webhook sent with the message (`messageSchema.webhookEmbeds`,
     * Discord's shape): an RSS item's card under a feed post. Empty for
     * everything a person writes.
     */
    val webhookEmbeds: List<WebhookEmbed> = emptyList(),
    /** `@everyone` / `@here` that the author was allowed to send, resolved by the server. */
    val mentionEveryone: Boolean = false,
    val mentionHere: Boolean = false,
    /**
     * On the wire but absent from `messageSchema` in `@pqp/shared`: the server
     * adds it in `mapMessage` so a blocked author's row still travels and
     * paging stays correct. Decoded defensively for the same reason iOS does.
     */
    val blocked: Boolean = false,
    val chance: ChancePayload? = null,
    /**
     * `nudge` when the server wrote this message for chamar a atenção; null for
     * an ordinary one and for any kind this build does not know, which then
     * renders as its plaintext body. See `gg.pqp.app.nudge.Nudge`.
     */
    val systemKind: String? = null,
    /**
     * The story a DM reply quotes (`messageSchema.storyId`). The quote card
     * reads `GET /api/stories/:id/card`, which never hands out media after the
     * story expires.
     */
    val storyId: String? = null,
    /**
     * Encaminhar: the snapshot a forwarded message carries
     * (`messageSchema.forward`, `packages/shared/src/forward.ts`). Absent on
     * every ordinary message. Read leniently ([LenientForwardSerializer]): a
     * version this build does not know, or a value that fails today's parse, is
     * null and the message shows its `body`, never a failed page.
     */
    @Serializable(with = gg.pqp.app.forward.LenientForwardSerializer::class)
    val forward: gg.pqp.app.forward.MessageForward? = null,
)

/** `webhookEmbedSchema` in `packages/shared/src/webhooks.ts`. Every field optional, as on Discord. */
@Serializable
data class WebhookEmbed(
    val title: String? = null,
    val description: String? = null,
    val url: String? = null,
    /** A packed 24-bit RGB integer. */
    val color: Int? = null,
    val fields: List<WebhookEmbedField> = emptyList(),
    val footer: WebhookEmbedFooter? = null,
    val timestamp: String? = null,
)

@Serializable
data class WebhookEmbedField(
    val name: String = "",
    val value: String = "",
    val inline: Boolean = false,
)

@Serializable
data class WebhookEmbedFooter(val text: String = "")

@Serializable
data class ChanceRollGroup(
    val sides: Int,
    val faces: List<Int> = emptyList(),
    val sign: Int = 1,
)

@Serializable
data class ChancePayload(
    val type: String,
    val notation: String? = null,
    val faces: List<Int> = emptyList(),
    val groups: List<ChanceRollGroup> = emptyList(),
    val modifier: Int = 0,
    val total: Int? = null,
    val comment: String? = null,
    val result: String? = null,
    val options: List<String> = emptyList(),
    val picked: String? = null,
    val cards: List<String> = emptyList(),
    val remaining: Int? = null,
    val reshuffled: Boolean? = null,
)

@Serializable
data class MessageResponse(val message: Message)

/** Body of `PATCH /api/messages/:messageId`. */
@Serializable
data class EditMessageRequest(val body: String)

/**
 * One row of `GET /api/servers/:serverId/members`, as much of it as the
 * mention picker needs. `username` is nullable on the wire and a member
 * without one cannot be mentioned at all: the wire format is `@username`.
 */
@Serializable
data class ServerMember(
    val id: String,
    val displayName: String,
    val username: String? = null,
    val nickname: String? = null,
    val avatarUrl: String? = null,
    val role: String? = null,
)

@Serializable
data class MembersResponse(
    val members: List<ServerMember> = emptyList(),
    /** Who is in the list, as one token; `/members/status` answers the same one while nobody joined or left. */
    val roster: String? = null,
)

/** `GET /api/servers/:serverId/members/status`, as much of it as [MemberRosterCache] compares. */
@Serializable
data class MembersStatusResponse(val roster: String, val count: Int)

// --- gifs ---

/** `GET /api/gifs/config`: absent or failing reads as off, like attachments. */
@Serializable
data class GifConfig(val enabled: Boolean = false)

/** `gifSchema` in `packages/shared/src/gifs.ts`. */
@Serializable
data class Gif(
    val id: String,
    /** What the attachment is minted from; must be on the shared host allowlist. */
    val url: String,
    val previewUrl: String,
    val previewStillUrl: String? = null,
    val width: Int,
    val height: Int,
    val title: String = "",
)

@Serializable
data class GifsResponse(val gifs: List<Gif> = emptyList())

/** Body of `POST /api/channels/:channelId/attachments/gif`. */
@Serializable
data class CreateGifAttachmentRequest(
    val url: String,
    val width: Int? = null,
    val height: Int? = null,
    val title: String? = null,
)

@Serializable
data class CreateGifAttachmentResponse(val attachment: Attachment)

@Serializable
data class MessagesResponse(
    val messages: List<Message> = emptyList(),
    val hasMore: Boolean = false,
    val hasNewer: Boolean = false,
)

// --- voice ---

@Serializable
data class VoiceParticipant(
    val peerId: String,
    val userId: String,
    val displayName: String,
    val avatarUrl: String? = null,
    val sharingScreen: Boolean = false,
    val cameraStreamId: String? = null,
    val screenAudioStreamId: String? = null,
    val muted: Boolean = false,
    val deafened: Boolean = false,
    /**
     * A moderator muted this person, and only a moderator can undo it.
     *
     * Distinct from [muted], which is the person's own switch. On a mesh room
     * the server cannot touch anybody's media, so this flag is how the mute is
     * *enforced*: every receiving client stops playing the flagged peer, the
     * same way an eviction works by changing the roster and letting each
     * client act on it. Defaulted so a server that predates the field decodes
     * to "not muted" rather than to an empty roster.
     */
    val serverMuted: Boolean = false,
    /**
     * Set by the server, never self-reported: whether this seat may publish
     * audio at all. Absent on a server that predates SPEAK enforcement, and
     * absent reads as true, which is what every such server resolved.
     */
    val canSpeak: Boolean = true,
)

/**
 * `urls` is a string on some entries and an array on others, which is what the
 * WebRTC spec allows and what `iceServerSchema` mirrors. Decoded as a raw
 * element and normalised here, because a Kotlin field cannot be both.
 */
@Serializable
data class IceServer(
    val urls: JsonElement,
    val username: String? = null,
    val credential: String? = null,
) {
    val urlList: List<String>
        get() = when (urls) {
            is JsonPrimitive -> listOf(urls.content)
            else -> urls.let { element ->
                runCatching {
                    (element as kotlinx.serialization.json.JsonArray).map { it.jsonPrimitive.content }
                }.getOrDefault(emptyList())
            }
        }
}

@Serializable
data class IceServersResponse(val iceServers: List<IceServer> = emptyList())

@Serializable
data class VoiceBackendResponse(@SerialName("backend") val backend: String = "mesh")

/**
 * What `POST /api/voice/token` is asked for.
 *
 * `peerId` is the id the WS voice room assigned in its `welcome`, and the
 * server refuses any other: it looks the peer up, checks it is live and owned
 * by the caller, and mints the SFU token with that id as the LiveKit
 * *identity*. That is what keeps one roster across both halves of the call:
 * `/ws` says who is in the room, LiveKit says whose audio this is, and the peer
 * id is the only thing that joins them.
 *
 * Pinned field-for-field against `voiceSessionRequestSchema` in
 * `packages/shared/src/voice-backend.ts` by `WireProtocolTest`.
 */
@Serializable
data class VoiceSessionRequest(
    val voiceChannelId: String,
    val peerId: String,
    /**
     * The resume HMAC `welcome` handed out for this peer id. Optional on the
     * wire, and null is not encoded (see `PqpJson`), so a `welcome` from a
     * server that predates the field still mints a token: the server then
     * proves ownership against its own peer map, which is exact on a single
     * instance.
     *
     * Sent when we have one, because the peer map is *not* exact once the API
     * runs on more than one machine: HTTP is balanced per request and the
     * socket lives on one of them, so a mint can land on an instance that
     * never saw this peer. The HMAC already binds user, peer and channel, so
     * it is the proof that works from anywhere.
     */
    val resumeToken: String? = null,
)

/**
 * The SFU credentials, which `welcome` deliberately does not carry.
 *
 * Mirrors `voiceSessionSchema`. `identity` is echoed back rather than trusted
 * blindly anywhere: it is the peer id that was sent, and a mismatch would mean
 * the server minted a token for somebody else.
 */
@Serializable
data class VoiceSessionResponse(
    val backend: String,
    val url: String,
    val token: String,
    val room: String,
    val identity: String,
    /**
     * Whether the token carries a publish grant (`Permission.SPEAK` in this
     * channel). Absent reads as true, matching `voiceSessionSchema`. The
     * client does not act on it yet: a listen-only member's publish is
     * refused by LiveKit itself.
     */
    val speak: Boolean = true,
    /**
     * Whether the token carries a camera or screen-share grant
     * (`Permission.STREAM` in this channel). Absent reads as [speak], matching
     * `voiceSessionSchema`. Like [speak] the client does not act on it yet:
     * LiveKit itself refuses a publish the grant does not cover.
     */
    val stream: Boolean = speak,
    /**
     * The SFU region the room is pinned to (`sao`, `mia`, ...), present only
     * when the deployment runs more than one. Informational: [url] already
     * names the box, and that is what `LiveKitEngine` dials, so a room this
     * build opens follows the server's region policy like any other. It
     * declares `sfu-region` in `RealtimeClient.WIRE_CAPS`, and builds that do
     * not are trusted too unless the server sets `LIVEKIT_REGION_REQUIRE_CAP`;
     * see `docs/plans/SFU_REGIONS.md`.
     */
    val region: String? = null,
)

/**
 * The body of the leave beacon. See `ApiClient.leaveVoiceBeacon`.
 *
 * Field names are matched loosely by the server (`typeof … === "string"`),
 * which means a typo here is a 204 that does nothing rather than an error.
 * `WireProtocolTest` pins them against `server/src/api/index.ts`.
 */
@Serializable
data class VoiceLeaveBeacon(
    val resumePeerId: String,
    val resumeToken: String,
)

/**
 * The body of `POST /api/live-hls/presence`, mirroring `liveHlsPresenceSchema`.
 * See `ApiClient.sendHlsPresence` and `WatchPane`'s presence beat.
 */
@Serializable
data class LiveHlsPresenceRequest(
    val sessionToken: String,
)

// --- errors ---

@Serializable
data class ApiError(val error: String? = null, val code: String? = null)
