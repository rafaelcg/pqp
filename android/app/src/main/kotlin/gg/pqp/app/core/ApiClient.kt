package gg.pqp.app.core

import gg.pqp.app.watch.ChannelLiveResponse
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Dispatcher
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody

/**
 * A refusal the UI can say something about.
 *
 * Every error body in this API is `{"error": string}`, so the server's own
 * sentence is carried through rather than replaced: only the server knows
 * whether an invite was expired, revoked, exhausted, or the caller banned.
 *
 * [body] is the whole thing, undecoded, because a few refusals carry more than
 * a sentence and the caller has to *act* on it. `DELETE /api/me` answers 409
 * with the communities blocking deletion listed by name; reducing that to its
 * message would leave somebody to go and work out for themselves which
 * community is the problem, which is exactly what the server took the trouble
 * to avoid.
 */
class ApiException(
    val status: Int,
    val serverMessage: String?,
    val code: String? = null,
    val body: JsonObject? = null,
) : IOException(serverMessage ?: "HTTP $status") {
    val isUnauthorized: Boolean get() = status == 401
    val isAgeGated: Boolean get() = status == 403
}

class ApiClient(
    private val tokens: TokenProvider,
    val http: OkHttpClient = defaultHttpClient(),
    @PublishedApi internal val json: Json = PqpJson,
    private val baseUrl: String = Backend.apiUrl,
) {
    suspend fun me(): Me = get("/api/me")

    /**
     * `GET /api/me` with exactly [token], answering the HTTP status or null
     * when there was no answer (offline, a timeout). Asked once by the session
     * expiry handler to learn whether a 401 is a dead session; it carries the
     * [SessionProbeRequest] tag so its own 401 never reports back to that same
     * handler, and it never throws for a network failure.
     */
    suspend fun probeMe(token: String): Int? {
        val request = Request.Builder()
            .url(url("/api/me"))
            .header("Authorization", "Bearer $token")
            .header("Accept", "application/json")
            .tag(SessionProbeRequest::class.java, SessionProbeRequest)
            .build()
        return suspendCancellableCoroutine { continuation ->
            val call = http.newCall(request)
            continuation.invokeOnCancellation { call.cancel() }
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    if (continuation.isActive) continuation.resume(null)
                }

                override fun onResponse(call: Call, response: Response) {
                    val code = response.use { it.code }
                    if (continuation.isActive) continuation.resume(code)
                }
            })
        }
    }

    suspend fun submitAgeCheck(dateOfBirth: String): String {
        val body = json.encodeToString(AgeDeclaration.serializer(), AgeDeclaration(dateOfBirth))
        return post<AgeCheckResponse>("/api/me/age-check", body).ageGate
    }

    suspend fun servers(): List<ServerSummary> =
        get<ServersResponse>("/api/servers").servers

    /** `GET /api/servers/:id/emoji`: the server's custom emoji, for a message that names one. */
    suspend fun serverEmoji(serverId: String): ServerEmojiList =
        get("/api/servers/$serverId/emoji")

    /**
     * `idempotencyKey`, when given, rides the `Idempotency-Key` header: a
     * repeat with the same key inside its 24h window answers with the same
     * room instead of making a second one, which is what lets the onboarding
     * room step and the hub's create dialog retry a create whose response was
     * lost without risking a duplicate. Omitted entirely, this call behaves
     * exactly as it did before the header existed. See
     * `server/src/services/idempotency-keys.ts`.
     */
    suspend fun createServer(name: String, idempotencyKey: String? = null): CreateServerResponse {
        val body = json.encodeToString(CreateServerRequest.serializer(), CreateServerRequest(name, serverLocale()))
        val headers = idempotencyKey?.let { mapOf("Idempotency-Key" to it) } ?: emptyMap()
        return post("/api/servers", body, headers)
    }

    /**
     * `PUT /api/servers/order`: save the order this account drew for its own
     * server list. Per person, nobody else's list moves. The server drops ids
     * this account no longer holds rather than refusing, so a stale list is
     * not an error. The answer (the order as stored) is not read: the caller
     * already shows it, and a refusal still arrives as an [ApiException].
     */
    suspend fun saveServerOrder(serverIds: List<String>, origin: String? = null) {
        val body = json.encodeToString(ServerOrderRequest.serializer(), ServerOrderRequest(serverIds, origin))
        execute(
            Request.Builder()
                .url(url("/api/servers/order"))
                .put(body.toRequestBody(JSON_MEDIA_TYPE)),
        ).close()
    }

    /**
     * `DELETE /api/servers/:serverId`. Owner only, and irreversible: the
     * channels, every message in them and every membership go with it.
     *
     * The body is `{"ok": true}` and nothing reads that flag, so the response
     * is closed rather than decoded. A refusal still arrives as an
     * [ApiException] carrying the server's own sentence, which is the only
     * thing that knows whether the caller stopped being the owner meanwhile.
     */
    suspend fun deleteServer(serverId: String) {
        execute(Request.Builder().url(url("/api/servers/$serverId")).delete()).close()
    }

    /**
     * `POST /api/servers/:serverId/leave`.
     *
     * Refused with a 400 for an owner, in the server's own words, because
     * leaving would strand the community with nobody who can administer it.
     * Show that sentence rather than a local guess about why.
     */
    suspend fun leaveServer(serverId: String) {
        execute(
            Request.Builder()
                .url(url("/api/servers/$serverId/leave"))
                .post("{}".toRequestBody(JSON_MEDIA_TYPE)),
        ).close()
    }

    suspend fun channels(serverId: String): List<Channel> =
        get<ChannelsResponse>("/api/servers/$serverId/channels").channels

    /**
     * Oldest-first, always. `before` walks backwards through history while
     * `hasMore`; only one cursor may be set per call, which the server enforces
     * with a 400 rather than picking one. `around` is the jump: a page with the
     * named message in it and room on both sides, `hasMore` and `hasNewer` both
     * meaningful (a forward card's link lands on its message this way).
     */
    suspend fun messages(
        channelId: String,
        limit: Int = 50,
        before: String? = null,
        after: String? = null,
        around: String? = null,
    ): MessagesResponse = get(
        "/api/channels/$channelId/messages",
        buildMap {
            put("limit", limit.coerceIn(1, 100).toString())
            before?.let { put("before", it) }
            after?.let { put("after", it) }
            around?.let { put("around", it) }
        },
    )

    /** `GET /api/channels/:channelId/pins`, newest pin first. */
    suspend fun pinnedMessages(channelId: String): List<Message> =
        get<MessagesResponse>("/api/channels/$channelId/pins").messages

    /**
     * `PATCH /api/messages/:messageId`. Author only; the server answers with
     * the row as it now stands and broadcasts the same `message-update`.
     */
    suspend fun editMessage(messageId: String, body: String): Message {
        val json = json.encodeToString(EditMessageRequest.serializer(), EditMessageRequest(body))
        return patch<MessageResponse>("/api/messages/$messageId", json).message
    }

    /**
     * `DELETE /api/messages/:messageId`. The author, or a member with
     * MANAGE_MESSAGES in a server channel. The body is `{"ok": true}` and
     * nothing reads it.
     */
    suspend fun deleteMessage(messageId: String) {
        execute(Request.Builder().url(url("/api/messages/$messageId")).delete()).close()
    }

    suspend fun pinMessage(messageId: String): Message =
        post<MessageResponse>("/api/messages/$messageId/pin", "{}").message

    suspend fun unpinMessage(messageId: String): Message =
        decode<MessageResponse>(
            execute(Request.Builder().url(url("/api/messages/$messageId/pin")).delete()),
        ).message

    suspend fun serverMembers(serverId: String): List<ServerMember> =
        memberList(serverId).members

    suspend fun memberList(serverId: String): MembersResponse =
        get("/api/servers/$serverId/members")

    suspend fun memberStatus(serverId: String): MembersStatusResponse =
        get("/api/servers/$serverId/members/status")

    suspend fun gifConfig(): GifConfig = get("/api/gifs/config")

    suspend fun searchGifs(query: String): List<Gif> =
        get<GifsResponse>("/api/gifs/search", mapOf("q" to query)).gifs

    suspend fun trendingGifs(): List<Gif> =
        get<GifsResponse>("/api/gifs/trending").gifs

    /**
     * Stage a picked GIF as an attachment. Nothing is uploaded, the bytes stay
     * with the provider, so this works on a deployment with no `S3_*` at all.
     * The server re-checks the host against the shared allowlist.
     */
    suspend fun createGifAttachment(channelId: String, request: CreateGifAttachmentRequest): Attachment {
        val body = json.encodeToString(CreateGifAttachmentRequest.serializer(), request)
        return post<CreateGifAttachmentResponse>("/api/channels/$channelId/attachments/gif", body).attachment
    }

    /**
     * Redeem an invite code and answer with the server it let us into.
     *
     * A refusal is a 400 carrying the server's own sentence, and it is the only
     * thing that knows which refusal it was: expired, revoked, out of uses, or
     * the caller banned. Show it verbatim; a friendlier local paraphrase would
     * be a guess.
     */
    suspend fun joinInvite(code: String): JoinInviteResponse =
        post("/api/invites/$code/join", "{}")

    /**
     * `GET /api/servers/:serverId/invites`, the live invites of one server.
     *
     * MANAGE_SERVER only: a plain member gets a 403 here while still being
     * allowed to *create* one (CREATE_INVITE is in the default member set). The
     * invite sheet therefore treats a refusal on this call as "nothing to
     * list" rather than as an error, and keeps the create button.
     */
    suspend fun invites(serverId: String): List<Invite> =
        get<InvitesResponse>("/api/servers/$serverId/invites").invites

    /**
     * `POST /api/servers/:serverId/invites`. The same defaults the web's
     * invite panel sends: unlimited uses, seven days.
     */
    suspend fun createInvite(
        serverId: String,
        maxUses: Int? = null,
        expiresInHours: Int? = DEFAULT_INVITE_EXPIRY_HOURS,
    ): Invite {
        val body = json.encodeToString(
            CreateInviteRequest.serializer(),
            CreateInviteRequest(maxUses = maxUses, expiresInHours = expiresInHours),
        )
        return post<InviteResponse>("/api/servers/$serverId/invites", body).invite
    }

    /** `DELETE /api/servers/:serverId/invites/:inviteId`. MANAGE_SERVER only. */
    suspend fun deleteInvite(serverId: String, inviteId: String) {
        execute(Request.Builder().url(url("/api/servers/$serverId/invites/$inviteId")).delete())
            .close()
    }

    /**
     * A fresh read URL for one attachment.
     *
     * The URL baked into a message is presigned and expires, so a channel left
     * open for longer than `ATTACHMENT_URL_TTL_SECONDS` is a channel whose
     * videos will not play. The web client answers the first media error by
     * re-minting exactly once (`fetchAttachmentUrl` in `attachment-grid.tsx`)
     * and this is the same contract, bounded the same way: a second failure is
     * a real failure and gets said out loud rather than retried forever.
     */
    suspend fun attachmentUrl(attachmentId: String): String =
        get<AttachmentUrlResponse>("/api/attachments/$attachmentId/url").url

    suspend fun iceServers(): List<IceServer> =
        get<IceServersResponse>("/api/ice-servers").iceServers

    suspend fun voiceBackend(): String =
        get<VoiceBackendResponse>("/api/voice/backend").backend

    /**
     * What a channel's `channel-live` would say right now.
     *
     * For a screen opened before its socket delivered one, and for the player's
     * own recovery: a share that died and came back has a new session, so the
     * URL the player is holding is gone and this is where the new one is. The
     * `stream.hlsUrl` is API-relative like the frame's, stamped for this caller,
     * and 404s on a server with live HLS off, which the caller reads as
     * "nothing to watch" rather than as an error worth showing.
     */
    suspend fun channelLive(channelId: String): ChannelLiveResponse =
        get("/api/channels/$channelId/live")

    /**
     * SFU credentials for a peer the voice room has already accepted.
     *
     * **Only callable after `welcome`.** The server looks `peerId` up in its
     * live peer table and refuses (403) a peer that is not there or not owned
     * by the caller, so asking before the room has assigned one is not an
     * ordering nicety, it is a request that cannot succeed.
     *
     * A refusal arrives as an [ApiException] and must not be answered by
     * building a mesh instead: the room's transport is pinned by the server and
     * a mesh client in a LiveKit room is a name on the roster that can neither
     * hear nor be heard.
     */
    suspend fun voiceSession(
        voiceChannelId: String,
        peerId: String,
        resumeToken: String? = null,
    ): VoiceSessionResponse {
        val body = json.encodeToString(
            VoiceSessionRequest.serializer(),
            VoiceSessionRequest(
                voiceChannelId = voiceChannelId,
                peerId = peerId,
                resumeToken = resumeToken,
            ),
        )
        return post("/api/voice/token", body)
    }

    /**
     * `POST /api/voice/leave`, the way out when `/ws` is not there to say it.
     *
     * The socket is the normal route (`leave-voice-room`), and this is what the
     * server provides for the case the socket has already gone: the peer's own
     * resume token is the credential, which is why this route is handled
     * *before* Clerk resolution and needs no bearer token to work.
     *
     * Without it, hanging up while offline leaves a ghost on everybody else's
     * roster for the length of the orphan window. Answers 204 and there is
     * nothing to decode; a failure is swallowed by the caller because a failed
     * best-effort leave is not something a person who has already hung up can
     * act on.
     */
    suspend fun leaveVoiceBeacon(resumePeerId: String, resumeToken: String) {
        val body = json.encodeToString(
            VoiceLeaveBeacon.serializer(),
            VoiceLeaveBeacon(resumePeerId = resumePeerId, resumeToken = resumeToken),
        )
        execute(
            Request.Builder()
                .url(url("/api/voice/leave"))
                .post(body.toRequestBody(JSON_MEDIA_TYPE)),
        ).close()
    }

    /**
     * "I am still watching", mirroring `client/src/lib/hls-playback.ts`'s
     * `sendHlsPresence`. `WatchPane`'s presence beat calls this every 30 s
     * while a picture is attached, so a broadcast's PERSISTED peak/unique
     * numbers (`hls_session_viewer_stats`, built server-side from exactly
     * this route plus the playlist proxy and verified telemetry —
     * `noteHlsViewer` in `server/src/voice/hls-viewer-counts.ts`) count a
     * phone watching low-latency straight off the edge, which never makes a
     * playlist request this API can see at all.
     *
     * Fire-and-forget like [leaveVoiceBeacon]: a failed beat is one fewer
     * sighting and the next one is 30 s away, never worth surfacing.
     */
    suspend fun sendHlsPresence(sessionToken: String) {
        val body = json.encodeToString(
            LiveHlsPresenceRequest.serializer(),
            LiveHlsPresenceRequest(sessionToken = sessionToken),
        )
        execute(
            Request.Builder()
                .url(url("/api/live-hls/presence"))
                .post(body.toRequestBody(JSON_MEDIA_TYPE)),
        ).close()
    }

    // --- plumbing ---

    private suspend inline fun <reified T> get(
        path: String,
        query: Map<String, String> = emptyMap(),
    ): T {
        val url = url(path, query)
        val response = execute(Request.Builder().url(url).get())
        return decode(response)
    }

    private suspend inline fun <reified T> patch(path: String, body: String): T {
        val request = Request.Builder()
            .url(url(path))
            .patch(body.toRequestBody(JSON_MEDIA_TYPE))
        return decode(execute(request))
    }

    private suspend inline fun <reified T> post(
        path: String,
        body: String,
        headers: Map<String, String> = emptyMap(),
    ): T {
        val request = Request.Builder()
            .url(url(path))
            .post(body.toRequestBody(JSON_MEDIA_TYPE))
        headers.forEach { (name, value) -> request.header(name, value) }
        return decode(execute(request))
    }

    fun url(path: String, query: Map<String, String> = emptyMap()): HttpUrl {
        val base = (baseUrl + path).toHttpUrlOrNull()
            ?: throw IllegalArgumentException("Not a URL: $baseUrl$path")
        if (query.isEmpty()) return base
        return base.newBuilder().apply {
            query.forEach { (key, value) -> addQueryParameter(key, value) }
        }.build()
    }

    /**
     * Resolves a **fresh** token per request, then hands the call to OkHttp.
     *
     * The suspension is cancellable and cancels the call, so a screen that goes
     * away mid-request does not leave a socket held open behind it.
     *
     * **The body is read here, on OkHttp's own dispatcher thread, and the
     * response handed back carries an in-memory copy of it.** That is not an
     * optimisation, it is the fix for a bug that made every long channel look
     * empty.
     *
     * `continuation.resume` resumes on the *coroutine's* dispatcher, and every
     * caller of this is a `viewModelScope.launch`, which is `Dispatchers.Main`.
     * So `response.body.string()` in `decode` ran on the main thread, and
     * `SocketInputStream.read` there is a `NetworkOnMainThreadException`.
     *
     * It only ever fired on *large* responses, which is what made it look like
     * a network fault. A small body is already sitting in okio's buffer by the
     * time the headers have been parsed, so reading it touches no socket and
     * StrictMode never sees anything; a body past that buffer has to go back to
     * the socket for the rest and throws. The boundary was around 5 KB, so a
     * short channel loaded and a real one did not.
     *
     * Reading it here means no caller can reach the socket from the wrong
     * thread, whatever it does with the response afterwards. `close()` and
     * `use {}` on the returned response stay correct and become no-ops.
     */
    suspend fun execute(builder: Request.Builder): Response {
        val token = tokens.currentToken()
        if (token != null) builder.header("Authorization", "Bearer $token")
        builder.header("Accept", "application/json")

        val call = http.newCall(builder.build())
        val response = suspendCancellableCoroutine { continuation ->
            continuation.invokeOnCancellation { call.cancel() }
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) {
                    if (continuation.isActive) continuation.resumeWithException(e)
                }

                override fun onResponse(call: Call, response: Response) {
                    if (!continuation.isActive) {
                        response.close()
                        return
                    }
                    val buffered = try {
                        response.use {
                            val bytes = it.body.bytes()
                            it.newBuilder()
                                .body(bytes.toResponseBody(it.body.contentType()))
                                .build()
                        }
                    } catch (e: IOException) {
                        continuation.resumeWithException(e)
                        return
                    }
                    continuation.resume(buffered)
                }
            })
        }

        if (!response.isSuccessful) {
            val raw = runCatching { response.body.string() }.getOrNull()
            response.close()
            val parsed = raw?.let { runCatching { json.decodeFromString<ApiError>(it) }.getOrNull() }
            val body = raw?.let {
                runCatching { json.decodeFromString(JsonObject.serializer(), it) }.getOrNull()
            }
            throw ApiException(response.code, parsed?.error, parsed?.code, body)
        }
        return response
    }

    /**
     * Off the main thread: a member list or a page of messages is hundreds of
     * KB, and every caller is on `Dispatchers.Main`. The caller resumes where
     * it was.
     */
    suspend inline fun <reified T> decode(response: Response): T = withContext(Dispatchers.Default) {
        response.use { json.decodeFromString<T>(it.body.string()) }
    }

    companion object {
        val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()

        const val MAX_REQUESTS_PER_HOST = 20

        /** `DEFAULT_EXPIRY_HOURS` in `client/src/components/layout/invite-panel.tsx`. */
        const val DEFAULT_INVITE_EXPIRY_HOURS = 168

        /**
         * One client for HTTP, WebSocket and image loading, which is what lets
         * them share a connection pool and one DNS cache.
         *
         * There is deliberately **no call timeout**: OkHttp's `callTimeout`
         * bounds the whole exchange, and a WebSocket *is* one exchange, so a
         * ceiling here would kill every socket on schedule. `docs/IOS.md`
         * records that exact failure on URLSession, where it looked like a live
         * connection that silently dropped everything it was asked to send.
         * Reads are bounded by `pingInterval` instead.
         */
        fun defaultHttpClient(): OkHttpClient = OkHttpClient.Builder()
            // OkHttp runs five calls per host at a time and queues the rest, over
            // HTTP/2 as well. Opening the app asks some thirty things of one host
            // (avatars included), so the messages waited several round trips
            // behind reads nobody was looking at.
            .dispatcher(Dispatcher().apply { maxRequestsPerHost = MAX_REQUESTS_PER_HOST })
            .connectTimeout(10, TimeUnit.SECONDS)
            .writeTimeout(20, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .retryOnConnectionFailure(true)
            .build()
    }
}

@kotlinx.serialization.Serializable
data class AgeDeclaration(val dateOfBirth: String)

@kotlinx.serialization.Serializable
data class AgeCheckResponse(val ageGate: String)
