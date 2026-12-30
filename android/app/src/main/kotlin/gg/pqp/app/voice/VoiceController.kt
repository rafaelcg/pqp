package gg.pqp.app.voice

import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.net.ConnectivityManager
import android.util.Log
import gg.pqp.app.R
import gg.pqp.app.core.IceServer
import gg.pqp.app.core.PqpJson
import gg.pqp.app.core.RealtimeClient
import gg.pqp.app.core.RealtimeState
import gg.pqp.app.core.SessionStore
import gg.pqp.app.core.VoiceParticipant
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

enum class VoiceStage { Idle, Joining, Connected, Refused }

data class VoiceState(
    val channelId: String? = null,
    /** Null after a moderator move: the id is known, the name is not. */
    val channelName: String? = null,
    val stage: VoiceStage = VoiceStage.Idle,
    val participants: List<VoiceParticipant> = emptyList(),
    /** Our own peer id from `welcome`, so we can find ourselves on the roster. */
    val localPeerId: String? = null,
    val muted: Boolean = false,
    val deafened: Boolean = false,
    /**
     * A moderator muted this device, and only a moderator can undo it.
     *
     * While set, [muted] is forced true and the mute control is inert: the
     * server refuses `set-voice-state` with `muted: false` from us and snaps
     * the roster back, so offering the switch would be offering a lie. See
     * [absorbServerMute].
     */
    val serverMuted: Boolean = false,
    /**
     * The server's SPEAK rule for this seat, from `welcome.canSpeak` and
     * `voice-speak-changed`. False locks the mute control (the seat is muted
     * and cannot unmute), hides the share button and publishes nothing.
     * Always true in a call that has no roles. See `SpeakRule.kt`.
     */
    val canSpeak: Boolean = true,
    /**
     * What the call bar's route button last asked for. Auto (a connected
     * headset, else the loudspeaker) unless the person chose otherwise. See
     * [AudioRoutePolicy].
     */
    val audioPreference: RoutePreference = RoutePreference.Auto,
    /**
     * Where the call's sound really is right now, for the route button's icon
     * and label. Null outside a call. See [CallAudioRouter].
     */
    val audioRoute: AudioOutput? = null,
    /** This device is capturing and publishing its screen. */
    val sharingScreen: Boolean = false,
    /**
     * The share carries the phone's own sound (a game, a video), mixed into
     * the microphone. False on Android 9 and older, where the platform has no
     * playback capture, and whenever no share is running.
     */
    val sharingScreenAudio: Boolean = false,
    /**
     * Whether this device may put a screen on this room's stage.
     *
     * IT IS THE PERMISSION, NOT THE TRANSPORT. It used to be
     * `kind == Mesh`, because this client could only publish a screen over a
     * peer connection, and that hid the button on exactly the rooms a watch
     * party runs in: a listed community or a server of ten or more is pinned
     * to the SFU, so a host on Android could not present at the one event the
     * feature exists for. LiveKit publishes a screen now, so what is left is
     * the only question that was ever product: may this person.
     *
     * The answer is `welcome.canStream`, which is STREAM in a plain voice
     * channel and START_WATCH_PARTY in a `watch_party` one. The server decides
     * which; this client asks one thing.
     *
     * Watching somebody else's share is a separate question with a different
     * answer: both transports deliver one into
     * [VoiceController.remoteScreens].
     */
    val screenShareSupported: Boolean = true,
    /**
     * Peers this device could not build a media path to, or built one to and
     * heard nothing on.
     *
     * Surfaced, not swallowed. Without this the call bar says "2 in this call"
     * while nobody can hear anybody, which is the exact shape of failure a
     * half-working voice stack hides behind. The usual cause is the one already
     * on the pitfalls list in CLAUDE.md: STUN alone does not cross NAT, and
     * `GET /api/ice-servers` is serving no TURN.
     */
    val unreachablePeers: Int = 0,
    /** The server's own refusal, shown verbatim rather than reinterpreted. */
    val refusal: Refusal? = null,
    /**
     * A sentence from the server about this call, already written.
     *
     * Today that is only voice moderation. The frame carries the whole sentence
     * precisely so a client that renders nothing but this string is a correct
     * client, and so an eviction is never indistinguishable from a network
     * failure.
     */
    val notice: String? = null,
) {
    val isActive: Boolean get() = stage == VoiceStage.Joining || stage == VoiceStage.Connected

    /**
     * Everybody the roster says is presenting, in roster order.
     *
     * A list rather than a single participant: two people can share at once.
     * `self` is on the roster too, so a device sharing its own screen appears
     * here; the caller pairs this with the tracks that actually arrived, and no
     * track ever arrives for our own capture.
     */
    val presenters: List<VoiceParticipant>
        get() = participants.filter { it.sharingScreen }
}

enum class Refusal {
    RoomFull,
    TransportUnsupported,
    ScreenShareDenied,

    /**
     * The server said no to the join, in as many words.
     *
     * `voice-join-refused` answers a join that carried a `resumePeerId`, which
     * is how a held call learns that this person may not be in the room any
     * more (a ban, a timeout, a lost CONNECT bit): the media has to stop, not
     * wait. A first join refused for the same reasons mostly gets no frame at
     * all, and [JoinTimedOut] is the backstop for those.
     */
    JoinRefused,

    /**
     * The join went out and nothing came back inside [VOICE_JOIN_TIMEOUT_MS].
     *
     * THE FAILURE THIS ENDS. Most of the ways a join is refused send no frame
     * at all: `refuseResume()` in `server/src/ws/voice.ts` answers only a join
     * that asked to resume. So a timed-out account, a lost CONNECT bit, a
     * blocked DM, a channel that went away, a watch party viewer asking for a
     * seat, and an ordinary dropped packet all looked the same on this phone,
     * and what they looked like was a call bar that said Conectando until the
     * app was killed. There is no state in which that is the right answer.
     */
    JoinTimedOut,

    /**
     * The room's transport is one this client speaks, and nothing on the way
     * to the media server answered.
     *
     * A distinct refusal from [TransportUnsupported], which is a refusal to
     * *try*. This one and the three below it must never be answered by
     * building a mesh instead: the server pinned this room to LiveKit and a
     * mesh peer in it is somebody on the roster who can neither hear nor be
     * heard.
     *
     * This used to be the whole of the SFU's failure vocabulary: one sentence
     * for a refused token, a room the server says is peer-to-peer, an
     * unreachable media box and a handshake that timed out. See
     * [SfuFailureKind] for what that cost.
     */
    VoiceBackendUnreachable,

    /**
     * `POST /api/voice/token` said no: the seat, the account or the channel,
     * rather than the network. [SfuFailureKind.TokenRefused].
     */
    VoiceTokenRefused,

    /**
     * The server says this room is not on LiveKit after all (409).
     * [SfuFailureKind.TransportMismatch].
     */
    VoiceTransportMismatch,

    /** The media leg ran past its deadline. [SfuFailureKind.TimedOut]. */
    VoiceBackendTimedOut,
}

/**
 * "Am I in a call", for the whole process.
 *
 * Application-scoped, because a call outlives the screen that started it and
 * every Activity that will ever be created for it. The foreground service is
 * started and stopped from here rather than from the UI, so a call cannot end
 * up alive with no notification (which Android kills) or notified with no call
 * (which is worse).
 */
class VoiceController(
    private val context: Context,
    private val session: SessionStore,
    private val scope: CoroutineScope,
) {
    private val _state = MutableStateFlow(VoiceState())
    val state: StateFlow<VoiceState> = _state.asStateFlow()

    /**
     * Who is in every voice room this account can see, for the channel list.
     * Built here because this object lives as long as the app and so is
     * already listening when the socket's catch-up rosters arrive after `auth`.
     */
    val rooms: VoiceRoomsStore = VoiceRoomsStore(
        frames = session.realtime.frames,
        realtimeState = session.realtime.state,
        scope = scope,
    )

    private val _speakingPeers = MutableStateFlow<Set<String>>(emptySet())

    /**
     * Peer ids talking right now in THIS device's call, local peer included.
     *
     * Only the media server reports it today (LiveKit's active speakers); a
     * peer-to-peer call leaves it empty and draws no ring rather than a guess.
     * Never anything about rooms this device is not in: the roster does not
     * carry `speaking`, on purpose (see `packages/shared/src/signaling.ts`).
     */
    val speakingPeers: StateFlow<Set<String>> = _speakingPeers.asStateFlow()

    private val peerVolumes = PeerVolumes()
    private val _peerVolumeLevels = MutableStateFlow<Map<String, Double>>(emptyMap())

    /**
     * userId to the level this listener chose for that person, 1 being what
     * they send. Only people who were moved are present; absent is 1. Kept by
     * user for the life of the app and not cleared by a call ending, as on the
     * web. See [PeerVolumes].
     */
    val peerVolumeLevels: StateFlow<Map<String, Double>> = _peerVolumeLevels.asStateFlow()

    /** The per-person slider. [volume] is clamped to 0 through [PEER_VOLUME_MAX]. */
    fun setPeerVolume(userId: String, volume: Double) {
        peerVolumes.set(userId, volume)
        publishPeerVolume(userId)
    }

    /** The mute button beside the slider: zero, or back to the last level above it. */
    fun togglePeerMute(userId: String) {
        peerVolumes.toggleMute(userId)
        publishPeerVolume(userId)
    }

    private fun publishPeerVolume(userId: String) {
        val level = peerVolumes.volumeFor(userId)
        _peerVolumeLevels.value = _peerVolumeLevels.value + (userId to level)
        _state.value.participants
            .filter { it.userId == userId && it.peerId != _state.value.localPeerId }
            .forEach { engine.setPeerVolume(it.peerId, level) }
    }

    private val _remoteScreens = MutableStateFlow<Map<String, RemoteVideoFeed>>(emptyMap())

    /**
     * Every screen being shared *to* this device, keyed by the presenter's peer
     * id.
     *
     * A map rather than one handle because a voice room can hold more than one
     * presenter: the server allows it and the web client renders it. Held as a
     * single track, the second share to arrive simply overwrote the first, so
     * one of the two presenters disappeared from this device with nothing
     * anywhere saying why.
     *
     * A [RemoteVideoFeed] rather than a track, because which renderer can draw
     * it depends on which transport it came over, and both feed this map.
     */
    val remoteScreens: StateFlow<Map<String, RemoteVideoFeed>> = _remoteScreens.asStateFlow()

    private val _remoteCameras = MutableStateFlow<Map<String, RemoteVideoFeed>>(emptyMap())

    /**
     * Every camera arriving at this device, keyed by the peer id of whoever has
     * it on.
     *
     * The twin of [remoteScreens], and separate from it rather than one map of
     * "video" because one person can have both up at once: the 5 Sep watch
     * party had a presenter sharing her screen with her camera on, and a single
     * slot per peer is exactly how one of the two goes missing.
     *
     * A camera **in this map is one to draw**. A publisher who mutes their
     * camera without unpublishing it drops out of here (`LiveKitEngine`), so
     * nothing downstream has to decide whether a track that receives no frames
     * is worth a tile.
     */
    val remoteCameras: StateFlow<Map<String, RemoteVideoFeed>> = _remoteCameras.asStateFlow()

    private val peerMedia = java.util.concurrent.ConcurrentHashMap<String, PeerMediaState>()

    /**
     * The baseline every `voice-roster-delta` is applied to, and the sequence
     * that says whether it may be applied at all. Written only by
     * [onRoster] and [onRosterDelta]; forgotten whenever this device's
     * relationship to a room changes under it (join, leave, socket drop),
     * because a sequence held across one of those is a number the server no
     * longer shares.
     */
    private val rosterTracker = VoiceRosterTracker()

    /**
     * Whether the join this device is waiting on is still the one it wants.
     *
     * `join-voice-room` has no acknowledgement and most refusals send no frame
     * at all, so without a deadline a refused join is a spinner forever. See
     * [JoinWatchdog] for the whole argument.
     */
    private val joinWatchdog = JoinWatchdog()

    /**
     * The media half of the current call, and it changes with the room.
     *
     * A `var` because the server decides a room's transport and pins it, so
     * which implementation is correct is not known until `welcome` arrives,
     * and a person can walk from a mesh channel into a LiveKit one without the
     * process restarting. Everything *around* the media (the roster, the
     * foreground service, mute, deafen, the audio route) stays here and is
     * shared by both.
     *
     * Mesh until told otherwise, so that a server that sends no `transport` at
     * all behaves exactly as it did before this existed.
     */
    private var engine: VoiceTransport = createMeshEngine()

    /** Which implementation [engine] currently is. See [swapTransport]. */
    private var engineKind: VoiceTransportKind = VoiceTransportKind.Mesh

    private fun onPeerMediaState(peerId: String, mediaState: PeerMediaState) {
        peerMedia[peerId] = mediaState
        _state.value = _state.value.copy(
            // Silent counts as unreachable, because to the person holding
            // the phone it is the same thing. A connection that came up and
            // carries no audio is the failure this line exists to admit;
            // hiding it behind a green state is how a voice app ships
            // broken and reads as finished.
            unreachablePeers = peerMedia.values.count {
                it == PeerMediaState.Failed || it == PeerMediaState.Silent
            },
        )
    }

    private fun createMeshEngine(): VoiceEngine = VoiceEngine(
        context = context,
        scope = scope,
        signal = { frame -> session.realtime.send(frame.toJsonObject()) },
        onPeerState = ::onPeerMediaState,
        onRemoteScreen = ::onRemoteScreen,
        onRemoteCamera = ::onRemoteCamera,
        // Posted rather than run inline: this arrives on the projection's own
        // callback thread, from inside the capturer we are about to dispose.
        onScreenShareEnded = { scope.launch { stopScreenShare() } },
        onScreenAudioChanged = ::onScreenAudioChanged,
    )

    /**
     * Both engines file into the same map; the UI does not care which one did.
     *
     * `update` rather than a read of `.value` and a write back. These arrive on
     * libwebrtc's signalling thread, on LiveKit's event collector and on the
     * controller's own coroutines, and two of them announcing different people
     * at once through a read-modify-write is one of the two disappearing with
     * nothing anywhere saying why. `update` retries on the compare-and-set,
     * which is exactly the guarantee that was missing.
     */
    private fun onRemoteScreen(peerId: String, screen: RemoteVideoFeed?) {
        _remoteScreens.update { current ->
            current.toMutableMap().apply {
                if (screen == null) remove(peerId) else put(peerId, screen)
            }
        }
    }

    /**
     * The same, for cameras.
     *
     * Handing back a rebuilt map rather than mutating one is what makes the
     * mesh side's habit of announcing on every roster frame free: `StateFlow`
     * drops a value equal to what it already holds, and both feed cases are
     * data classes over a track reference, so an unchanged camera is an equal
     * map and no recomposition.
     */
    private fun onRemoteCamera(peerId: String, camera: RemoteVideoFeed?) {
        _remoteCameras.update { current ->
            current.toMutableMap().apply {
                if (camera == null) remove(peerId) else put(peerId, camera)
            }
        }
    }

    private fun createLiveKitEngine(): LiveKitEngine = LiveKitEngine(
        context = context,
        scope = scope,
        session = { peerId ->
            val channelId = _state.value.channelId
                ?: error("No voice channel to mint an SFU token for")
            // The HMAC `welcome` minted for exactly this peer, when we have
            // one. It is the only proof that works when the mint lands on an
            // API instance that never saw the join, which is every promotion
            // followed on a two-machine deployment.
            session.api.voiceSession(channelId, peerId, seats.currentClaim?.token)
        },
        onPeerState = ::onPeerMediaState,
        // Same callback and the same reason as the mesh engine's: the system's
        // "Stop sharing" chip and a refused publish both have to take the
        // roster claim down with them.
        onScreenShareEnded = { scope.launch { stopScreenShare() } },
        onScreenAudioChanged = ::onScreenAudioChanged,
        onFailed = { failure -> onSfuFailure(failure) },
        onConnected = {
            // Only now is the call actually a call. `welcome` arrived long
            // before this, and reporting Connected there would put a green dot
            // and a participant count in front of somebody whose microphone is
            // not yet on the wire.
            if (_state.value.isActive) {
                _state.value = _state.value.copy(stage = VoiceStage.Connected)
            }
            // The server resets the peer to unmuted on every join, so this is
            // re-declared once the SFU leg exists as well as on `welcome`:
            // between the two, the publication was created from the local
            // flags and the roster has to be told the same thing.
            pushVoiceState()
            promiseResume()
        },
        onRemoteScreen = ::onRemoteScreen,
        onRemoteCamera = ::onRemoteCamera,
        onActiveSpeakers = { speakers -> _speakingPeers.value = speakers },
        isMetered = {
            // Mobile data, or a hotspot the OS knows is metered: the SFU is
            // asked for the 360p layer of a share instead of 720p.
            val connectivity =
                context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            connectivity?.isActiveNetworkMetered == true
        },
    )

    /**
     * Point [engine] at the implementation this room needs.
     *
     * The outgoing engine is **disposed**, not merely stopped, and that is the
     * whole reason this is a method. Both implementations hold an
     * `AudioDeviceModule` with an open `AudioRecord`, from two libwebrtc builds
     * that know nothing about each other (`org.webrtc` and
     * `livekit.org.webrtc`). Leaving the old one alive across a transport
     * change gives the device two recorders competing for one microphone, and
     * the loser is silent with nothing logged anywhere.
     *
     * `VoiceEngine.dispose` had never once run before this call site existed.
     */
    private fun swapTransport(kind: VoiceTransportKind) {
        if (kind == engineKind) return
        Log.i(TAG, "voice transport ${engineKind.name} -> ${kind.name}; disposing the old engine")
        runCatching { engine.dispose() }
        _speakingPeers.value = emptySet()
        _remoteScreens.value = emptyMap()
        _remoteCameras.value = emptyMap()
        engine = when (kind) {
            VoiceTransportKind.Mesh -> createMeshEngine()
            VoiceTransportKind.LiveKit -> createLiveKitEngine()
        }
        engineKind = kind
    }

    /**
     * The viewer for a share opened or closed. On the SFU this is what starts
     * and stops the video actually flowing; see [VoiceTransport.setWatchingScreen].
     */
    fun setWatchingScreen(peerId: String, watching: Boolean) {
        engine.setWatchingScreen(peerId, watching)
    }

    /**
     * A tile or the full-screen viewer started or stopped drawing a camera.
     *
     * Called from the composables that draw one, for exactly as long as they
     * are on screen. On the SFU this is the whole bandwidth rule for cameras;
     * on a mesh it is a no-op. See [VoiceTransport.setCameraViewer].
     */
    fun setCameraViewer(peerId: String, surface: CameraSurface, viewing: Boolean) {
        engine.setCameraViewer(peerId, surface, viewing)
    }

    private val audioManager =
        context.getSystemService(Context.AUDIO_SERVICE) as AudioManager

    private var focusRequest: AudioFocusRequest? = null
    private var previousAudioMode: Int = AudioManager.MODE_NORMAL

    /** Where the call's sound goes. Started on `welcome`, stopped on teardown. */
    private val audioRouter = CallAudioRouter(
        context = context,
        audioManager = audioManager,
        telecomLive = {
            val roomId = _state.value.channelId
            roomId != null && telecomAudio?.hasLiveConnection(roomId) == true
        },
        telecomRequest = { output ->
            val roomId = _state.value.channelId
            roomId != null && telecomAudio?.requestRoute(roomId, output) == true
        },
        onChanged = { preference, route ->
            _state.update { it.copy(audioPreference = preference, audioRoute = route) }
        },
    )

    /** Kept so a socket reconnect can rejoin the same room. */
    @Volatile private var wantedChannel: Pair<String, String?>? = null

    /**
     * Set by [join]'s own parameter, and re-told to whichever engine is
     * current on every [onWelcome] and [onTransportChanged] -- both call
     * [VoiceTransport.setTolerateMicrophonePublishFailure] right before
     * [VoiceTransport.start], because a promotion mid-call swaps the engine
     * out for a fresh one that remembers nothing about the call it replaced.
     * See that interface member's own doc.
     */
    @Volatile private var toleratesMicrophonePublishFailure = false

    /**
     * The socket dropped while we were in a call, so the room has to be rebuilt.
     *
     * Set on the way *down* rather than inferred on the way up. The previous
     * version tried to notice a second `Ready` and computed
     * `wasReady && state == Ready` inside the branch where `state` is by
     * definition not `Ready`, so it was always false and the rejoin never fired
     * once. Meanwhile the server had already dropped the peer, which left the
     * app showing a live call, with a live microphone, in a room it was no
     * longer in.
     */
    @Volatile private var needsRejoin = false

    private var pendingIce: List<IceServer> = emptyList()

    /** What the room says while this join's relay list is still on its way. */
    private val joinGate = JoinGate()

    /**
     * Whether this seat outlives its socket, and the proof that it is ours.
     *
     * The proof has three uses: reclaiming the seat on a new socket (LiveKit
     * rooms only), `POST /api/voice/leave` when the socket is already gone,
     * and `POST /api/voice/token` when the mint lands on an API instance that
     * never saw the join. See [VoiceSeatKeeper] for when a promise to resume
     * is made and why a first join never makes it.
     */
    private val seats = VoiceSeatKeeper()

    /**
     * The last roster of our room that arrived while the seat was being kept.
     * It lists people whose own sockets are still coming back, whom `welcome`
     * leaves out on purpose.
     */
    private var rosterDuringHold: List<VoiceParticipant> = emptyList()

    /** A share went down with the media; said if the seat turns out lost too. */
    private var shareStoppedWithMedia = false

    init {
        scope.launch { listen() }
        scope.launch { followConnection() }
        // A session that ended (expired, or signed out) takes its call with it,
        // while the socket can still say so. Nothing else would: the socket
        // closing is read as a drop to rebuild from.
        scope.launch {
            session.sessionEnded.collect {
                if (wantedChannel != null || _state.value.isActive) leave()
            }
        }
    }

    /**
     * The caller is responsible for having RECORD_AUDIO granted, because the
     * permission prompt belongs to the screen that asked, and a foreground
     * service of type `microphone` cannot legally start without it.
     *
     * [tolerateMicrophonePublishFailure] is `false` for every ordinary
     * caller and stays that way: an ordinary call with no working microphone
     * must keep failing to join, the way it always has. Watch-party hosting
     * is the one caller that passes `true` -- a broadcast whose picture came
     * up fine must not fail to start because a microphone would not publish.
     * See [VoiceTransport.setTolerateMicrophonePublishFailure]'s own doc.
     */
    fun join(channelId: String, channelName: String?, tolerateMicrophonePublishFailure: Boolean = false) {
        if (_state.value.channelId == channelId && _state.value.stage == VoiceStage.Connected) {
            return
        }
        this.toleratesMicrophonePublishFailure = tolerateMicrophonePublishFailure
        // Walking out of one room into another. On a live socket the server
        // swaps the seats itself; on one that is away it is still keeping the
        // old seat, and the join that would replace it will arrive on a socket
        // that never owned it. Either way the old seat stays owed until a
        // fresh socket has said so.
        if (seats.holding) releaseSeat() else seats.release()
        enter(channelId, channelName)
    }

    private fun enter(channelId: String, channelName: String?) {
        wantedChannel = channelId to channelName
        needsRejoin = false
        peerMedia.clear()
        // A new room, or the same room rebuilt after a drop. Either way the
        // sequence this device was following belongs to the call it is
        // leaving, and `welcome` carries no sequence of its own: the first
        // full roster after the join is what supplies the next baseline.
        rosterTracker.forget()
        _speakingPeers.value = emptySet()
        _state.value = VoiceState(
            channelId = channelId,
            channelName = channelName,
            stage = VoiceStage.Joining,
            muted = _state.value.muted,
            deafened = _state.value.deafened,
            audioPreference = _state.value.audioPreference,
        )

        // The notification comes up before the microphone is touched. Android
        // 14 and later refuse a `microphone` foreground service started the
        // other way round, and a call held by a backgrounded process with no
        // notification is killed within a minute regardless of version.
        VoiceService.start(context)

        // Armed before the frame goes out rather than after, and settled only
        // once `welcome` is acted on: a `/api/ice-servers` that hangs holds
        // the welcome back and is one of the ways a join never happens.
        val ticket = joinWatchdog.arm(channelId)
        scope.launch {
            delay(VOICE_JOIN_TIMEOUT_MS)
            joinWatchdog.claim(ticket)?.let { onJoinTimedOut(it) }
        }

        // The join goes out beside the relay list and not after it: one after
        // the other was a whole round trip added to every call. Media needs
        // both, so a `welcome` that wins the race waits in [joinGate].
        val pass = joinGate.begin()
        // No promise to resume: which kind of room this is is not known
        // until `welcome`. See [promiseResume].
        seats.joinSent(promisesResume = false)
        // A socket still coming up takes nothing. Its `Ready` sends the join,
        // which the time spent on the relay list used to cover by luck.
        if (!session.realtime.send(joinVoiceRoomFrame(channelId))) needsRejoin = true
        scope.launch {
            val servers = resolveIceServers()
            // Null: hung up, refused, or gone elsewhere in the meantime.
            val waiting = joinGate.open(pass) ?: return@launch
            pendingIce = servers
            waiting.forEach(::onFrame)
        }
    }

    /**
     * The room is on LiveKit and our media is up, so the seat can outlive the
     * socket. Tell the server, by claiming the seat we already have.
     *
     * A second `join-voice-room` on the same socket is a reattach: same peer
     * id, nothing torn down, nobody told that anybody left. It is the only
     * frame that carries the promise, and sending it with the first join would
     * be a guess that costs a 90 second ghost in every peer-to-peer room.
     */
    private fun promiseResume() {
        val channelId = _state.value.channelId ?: return
        val claim = seats.promiseDue() ?: return
        seats.joinSent(promisesResume = true)
        session.realtime.send(joinVoiceRoomFrame(channelId, claim, promisesResume = true))
    }

    /**
     * ICE servers, and never an empty list.
     *
     * A failed call to `/api/ice-servers` used to leave the peer connection
     * with no servers at all, which is not "degraded, STUN only" but "host
     * candidates only": it works on one wifi and nowhere else, and it looks
     * exactly like pitfall #1 arriving through a different door. The web client
     * has always fallen back to the same public STUN hosts the API serves, so
     * this does too.
     */
    private suspend fun resolveIceServers(): List<IceServer> {
        val fetched = runCatching { session.api.iceServers() }.getOrNull()
        if (!fetched.isNullOrEmpty()) return fetched
        Log.w(TAG, "no ICE servers from the API; falling back to public STUN")
        return DEFAULT_STUN.map { url -> IceServer(urls = JsonPrimitive(url)) }
    }

    /**
     * Hang up, and make sure the server hears about it.
     *
     * **The frame goes out before the media is torn down**, in that order and
     * not the other way round: on LiveKit, `room.disconnect()` is what removes
     * this device from the SFU, and doing it first would race the socket frame
     * that removes it from the roster.
     *
     * `send` answers false when the socket is not there to carry the frame, and
     * that is not a rare case: hanging up is exactly what people do when a
     * call has gone wrong. The HTTP beacon is the server's own fallback for it.
     * Skipping this leaves a ghost sitting in everybody else's roster until the
     * orphan window expires.
     */
    fun leave() {
        joinWatchdog.settled()
        wantedChannel = null
        needsRejoin = false
        if (_state.value.channelId != null) releaseSeat()
        teardown()
        _state.value = VoiceState(
            muted = _state.value.muted,
            audioPreference = _state.value.audioPreference,
        )
    }

    /**
     * Tell the server the seat is over, by whichever door is open.
     *
     * The proof travels on the socket frame too, because a socket that has
     * just come back does not own the seat yet. When there is no socket the
     * HTTP beacon carries it, and when that fails as well (the server is the
     * thing that is down) [VoiceSeatKeeper.owedLeave] keeps it for the next
     * `Ready`. A frame can also be accepted by a socket that is already dead,
     * so the debt stands even after a send that said yes.
     */
    private fun releaseSeat() {
        val claim = seats.release()
        val sent = session.realtime.send(leaveVoiceRoomFrame(claim))
        if (sent || claim == null) return
        scope.launch {
            runCatching { session.api.leaveVoiceBeacon(claim.peerId, claim.token) }
                .onSuccess { seats.leaveDelivered(claim) }
                .onFailure { Log.w(TAG, "leave beacon failed: ${it.message}") }
        }
    }

    /** First thing on a fresh socket: end a seat we left while it was away. */
    private fun sendOwedLeave() {
        val owed = seats.takeOwedLeave() ?: return
        session.realtime.send(leaveVoiceRoomFrame(owed))
    }

    /**
     * The join went out and the server never answered.
     *
     * ENDS THE ATTEMPT RATHER THAN RETRYING IT. A retry would be guessing that
     * the cause was transient, and the likeliest causes are not: a refusal
     * this client cannot see, a timeout, a seat in a watch party that is not
     * this account's to take. A person told what happened can tap the button
     * again in one gesture; a phone retrying a refusal in a loop cannot be
     * told to stop.
     *
     * `leave-voice-room` goes out first, because "nothing came back" does not
     * mean "the server never saw it": a `welcome` lost on the way here leaves
     * a seat on everybody else's roster, and this is the only chance to
     * release it. The HTTP beacon is not usable, since it needs a resume token
     * that only `welcome` carries.
     */
    private fun onJoinTimedOut(channelId: String) {
        if (_state.value.channelId != channelId || !_state.value.isActive) return
        if (seats.holding) {
            // Not a join that failed: a call we are still in, on a server that
            // has not answered yet. Asking for the same seat twice is one
            // reattach, so ask again; the hold's own deadline ends the waiting.
            Log.w(TAG, "resume unanswered after ${VOICE_JOIN_TIMEOUT_MS}ms in $channelId")
            claimSeat(channelId)
            return
        }
        Log.w(TAG, "join timed out after ${VOICE_JOIN_TIMEOUT_MS}ms in $channelId")
        wantedChannel = null
        needsRejoin = false
        session.realtime.send(buildJsonObject { put("type", "leave-voice-room") })
        teardown()
        _state.value = VoiceState(
            stage = VoiceStage.Refused,
            refusal = Refusal.JoinTimedOut,
            muted = _state.value.muted,
            audioPreference = _state.value.audioPreference,
        )
    }

    /**
     * The media leg of a LiveKit room did not happen, in one of four ways.
     *
     * Leaves rather than degrading, whichever way it was. There is no mesh to
     * fall back to, because the server pinned this room, so the honest outcome
     * is to be out of the call with a sentence about it.
     *
     * The log line is the point of the `kind` and `status` fields: an SFU join
     * that fails on somebody's phone leaves nothing behind on the server (the
     * mint's 403 and 409 are logged there, but a TLS or ICE failure never
     * reaches it at all), so the only record of what happened is this line and
     * whatever `adb logcat` catches. Its shape is fixed by
     * [SfuFailure.logLine]; see the PR that introduced it for the filter.
     */
    private fun onSfuFailure(failure: SfuFailure) {
        if (!_state.value.isActive) return
        Log.w(
            TAG,
            failure.logLine(_state.value.channelId, _state.value.localPeerId, SFU_CONNECT_ATTEMPTS),
        )
        if (seats.holding) {
            // The network took the media as well as the socket. The seat is
            // still ours, so keep it and rebuild the media when it is back:
            // hanging up here would end a call for walking out of the Wi-Fi.
            stopMedia()
            return
        }
        joinWatchdog.settled()
        wantedChannel = null
        needsRejoin = false
        releaseSeat()
        teardown()
        _state.value = VoiceState(
            stage = VoiceStage.Refused,
            refusal = refusalFor(failure.kind),
            muted = _state.value.muted,
            audioPreference = _state.value.audioPreference,
        )
    }

    fun toggleMute() = setMuted(!_state.value.muted)

    /**
     * Set mute to a specific value rather than flip whatever this device
     * currently has.
     *
     * `toggleMute` is what a tap on our own mic button means: a request to
     * flip. [android.telecom.Connection.onCallAudioStateChanged] is not a
     * request, it is a fact ("the Bluetooth headset's mute button was
     * pressed, mute is now X") delivered on a schedule this client does not
     * control, and can be re-delivered unchanged. Toggling on a re-delivery
     * would desync the microphone from every other client's roster view of
     * it with nothing on screen explaining why.
     */
    fun setMuted(muted: Boolean, reaskForeground: Boolean = true) {
        // Neither a moderator's mute nor a listen-only seat is ours to lift.
        // The server would refuse the frame anyway; refusing here keeps the
        // control honest and saves the round trip that would otherwise flicker
        // the microphone icon. `muteControlEnabled` is the one expression the
        // call bar draws from, so the two cannot disagree.
        if (!_state.value.muteControlEnabled) return
        if (_state.value.muted == muted) return
        _state.value = _state.value.copy(muted = muted)
        engine.setMuted(muted || _state.value.deafened)
        pushVoiceState()
        // A toggle in the app is a moment Android counts the microphone as
        // usable, so a call held on a rung without it asks for the full set.
        // The notification's own toggle asks for it itself and passes false.
        if (reaskForeground) VoiceService.onMuteToggled(context)
    }

    /** The app came to the foreground; see [VoiceService.onAppForeground]. */
    fun onAppForeground() = VoiceService.onAppForeground(context)

    fun toggleDeafen() {
        val deafened = !_state.value.deafened
        _state.value = _state.value.copy(deafened = deafened)
        engine.setDeafened(deafened, _state.value.muted)
        pushVoiceState()
    }

    /** The call bar's route button. See [AudioRoutePolicy.toggled] for what one tap means. */
    fun toggleAudioRoute() = audioRouter.toggle()

    /**
     * Set by [gg.pqp.app.voice.telecom.TelecomController], the same way it
     * sets [CallController.telecomHooks]: when this call has a live Telecom
     * connection, the route is asked of Telecom rather than set underneath it.
     */
    var telecomAudio: TelecomAudioRoute? = null

    /** Telecom finished building the connection for [roomId]; hand it the route. */
    fun onTelecomConnectionReady(roomId: String) {
        if (roomId != _state.value.channelId) return
        audioRouter.onTelecomConnectionReady()
    }

    /** Telecom's own report of where [roomId]'s sound is (`CallAudioState.route`). */
    fun onTelecomRouteReported(roomId: String, route: Int) {
        if (roomId != _state.value.channelId) return
        audioRouter.onTelecomRouteReported(AudioRoutePolicy.fromTelecomRoute(route))
    }

    fun dismissRefusal() {
        // A refused *join* leaves nothing behind, so the stage goes back to
        // idle. A refused screen share happened inside a live call and must not
        // end it: clearing the stage there would hang up on everybody because
        // the room was already carrying two screens.
        val wasJoinRefusal = _state.value.refusal != Refusal.ScreenShareDenied
        _state.value = _state.value.copy(
            refusal = null,
            stage = if (wasJoinRefusal) VoiceStage.Idle else _state.value.stage,
        )
    }

    fun dismissNotice() {
        _state.value = _state.value.copy(notice = null)
    }

    // --- screen share ---

    /**
     * Publish this device's screen, with a consent grant the UI just obtained.
     *
     * The order below is the whole feature and it is the order Android
     * enforces: consent first (only a user gesture can raise that dialog), then
     * the foreground service has to already be running with the
     * `mediaProjection` type, and only then may the projection be created. From
     * Android 14 a projection created before its service throws, and the throw
     * lands inside the capturer where it reads like a capture failure rather
     * than an ordering one.
     */
    fun startScreenShare(permission: Intent) {
        if (!_state.value.isActive) return
        if (_state.value.sharingScreen) return
        // The server refuses the announce from a listen-only seat and the
        // roster never carries it; the button is hidden, this is the guard.
        if (!_state.value.canSpeak) return
        // The capture is started from inside the service, after its
        // `startForeground` has returned. Doing it here would race that call
        // and lose. See the class comment on [VoiceService].
        VoiceService.startProjection(context, permission)
    }

    /**
     * Called by [VoiceService] when Android would not let it take the
     * projection type, so the share never starts. Said the same way as a
     * capture that failed to start, for the same reason: the person granted
     * the system dialog and silence would read as a broken button.
     */
    internal fun screenCaptureRefused() {
        _state.value = _state.value.copy(
            notice = context.getString(R.string.voice_screen_share_failed),
        )
    }

    /**
     * Called by [VoiceService] once it is foreground with the projection type.
     *
     * Not public: the ordering rule above is the whole reason this is a
     * separate entry point, and a caller that skipped [startScreenShare] would
     * be skipping it.
     */
    internal fun beginScreenCapture(permission: Intent) {
        if (!_state.value.isActive || !_state.value.screenShareSupported || !_state.value.canSpeak) {
            // The button is hidden on a transport that cannot publish a screen,
            // so reaching here means the room changed under a consent dialog
            // that was already open. Give the projection straight back.
            VoiceService.dropProjection(context)
            return
        }

        val (width, height) = displaySizeOf(context)
        val profile = screenCaptureProfileFor(width, height)
        if (!engine.startScreenShare(permission, profile)) {
            VoiceService.dropProjection(context)
            // Said, not swallowed: the person pressed a labelled button and
            // granted the system dialog, so silence here reads as a broken
            // button rather than a refusal.
            _state.value = _state.value.copy(
                notice = context.getString(R.string.voice_screen_share_failed),
            )
            return
        }

        // The game's sound is claimed only once its recorder is running; see
        // [onScreenAudioChanged].
        _state.value = _state.value.copy(
            sharingScreen = true,
            sharingScreenAudio = engine.isSharingScreenAudio,
        )
        // Announced after the capture is alive, never before: a roster that
        // says somebody is presenting while nothing is on the wire puts an
        // empty tile in front of everybody else.
        sendSharingScreen(true)
    }

    /**
     * The share's game sound went live, or failed for good. Engines post this
     * on [scope]; a stale one after the share ended is ignored.
     */
    private fun onScreenAudioChanged(live: Boolean) {
        val current = _state.value
        // A server mute lands on the roster path, a recorder starting on a
        // posted coroutine; either way a share that has ended stays silent.
        if (live && !current.sharingScreen) return
        if (current.sharingScreenAudio == live) return
        _state.value = current.copy(sharingScreenAudio = live)
    }

    fun stopScreenShare() {
        if (!engine.isSharingScreen && !_state.value.sharingScreen) return
        engine.stopScreenShare()
        VoiceService.dropProjection(context)
        _state.value = _state.value.copy(sharingScreen = false, sharingScreenAudio = false)
        sendSharingScreen(false)
    }

    private fun sendSharingScreen(sharing: Boolean) {
        session.realtime.send(
            buildJsonObject {
                put("type", "set-sharing-screen")
                put("sharing", sharing)
                // No separate share-audio stream. From Android 10 the phone's
                // playback (the game) is captured and mixed into the
                // microphone track instead (see [GameAudioCapture]), because
                // neither WebRTC build here can publish an app-fed second
                // audio track. Announcing a stream id would tell receivers to
                // look for a track that does not exist.
                put("audioStreamId", JsonNull)
            },
        )
    }

    private fun pushVoiceState() {
        // Both flags travel together. A partial update would make the server
        // merge stale halves after a missed frame, and the client always knows
        // both values anyway.
        session.realtime.send(
            buildJsonObject {
                put("type", "set-voice-state")
                put("muted", _state.value.muted)
                put("deafened", _state.value.deafened)
            },
        )
    }

    // --- signalling ---

    private suspend fun listen() {
        session.realtime.frames.collect { frame ->
            if (!joinGate.holds(frame.str("type"), frame)) onFrame(frame)
        }
    }

    private fun onFrame(frame: JsonObject) {
        when (frame.str("type")) {
            "welcome" -> onWelcome(frame)
            "peer-joined" -> onPeerJoined(frame)
            "peer-updated" -> onPeerUpdated(frame)
            "peer-left" -> onPeerLeft(frame)
            "voice-roster" -> onRoster(frame)
            "voice-roster-delta" -> onRosterDelta(frame)
            "voice-speak-changed" -> onSpeakChanged(frame)
            "voice-room-full" -> onRefused(frame, Refusal.RoomFull)
            "voice-transport-unsupported" -> onRefused(frame, Refusal.TransportUnsupported)
            "voice-join-refused" -> onRefused(frame, Refusal.JoinRefused)
            "voice-transport-changed" -> onTransportChanged(frame)
            "screen-share-denied" -> onScreenShareDenied(frame)
            "voice-moderation" -> onModeration(frame)
            "offer" -> frame.str("sdp")?.let { engine.handleOffer(frame.str("from")!!, it) }
            "answer" -> frame.str("sdp")?.let { engine.handleAnswer(frame.str("from")!!, it) }
            "ice-candidate" -> onCandidate(frame)
        }
    }

    /**
     * What a socket drop does to a call depends on where its media is.
     *
     * **LiveKit:** the media is a separate connection to a separate host and
     * does not notice an API restart. It is left running, the seat is claimed
     * back with the proof `welcome` issued, and nobody sees anybody leave.
     *
     * **Peer to peer:** rebuilt, not resumed. The server drops the peer with
     * the socket and a reconnect mints a new peer id, so every connection in
     * the old mesh is addressed to a peer that no longer exists.
     *
     * The decision is taken on the way down, in the branch that observes the
     * drop. Inferring it from a second `Ready` does not work: the socket
     * always passes through `Reconnecting` first.
     */
    private suspend fun followConnection() {
        session.realtime.state.collect { state ->
            when (state) {
                RealtimeState.Ready -> {
                    sendOwedLeave()
                    val wanted = wantedChannel
                    if (wanted == null) return@collect
                    if (seats.holding) {
                        claimSeat(wanted.first)
                    } else if (needsRejoin) {
                        Log.i(TAG, "socket back; rebuilding the call in ${wanted.first}")
                        engine.stop()
                        enter(wanted.first, wanted.second)
                    }
                }

                RealtimeState.Refused -> {
                    if (wantedChannel == null) return@collect
                    // One refusal is a stale token and the socket is about to
                    // try again with a fresh one, so the call is held for the
                    // rejoin like any other drop. Two in a row is a session
                    // the server will not have back, and a call cannot outlive
                    // that.
                    if (RealtimeClient.refusedForGood(session.realtime.unauthorizedStreak.value)) {
                        leave()
                    } else {
                        onSocketLost()
                    }
                }

                RealtimeState.Connecting,
                RealtimeState.Reconnecting,
                RealtimeState.Idle,
                -> {
                    if (wantedChannel == null) return@collect
                    onSocketLost()
                }
            }
        }
    }

    private fun onSocketLost() {
        // The attempt this deadline belongs to is over; the join that goes out
        // when the socket comes back arms a fresh one. Without this the old
        // deadline fires during the reconnect and refuses a call nobody refused.
        joinWatchdog.settled()
        // A `welcome` still waiting was for a seat on the socket that is gone.
        joinGate.cancel()
        // The socket is what carried the sequence, and a fresh one may land on
        // a server process that restarted its numbering at 1. Holding the old
        // number would refuse every delta until a keyframe.
        rosterTracker.forget()
        val mediaUp = engineKind == VoiceTransportKind.LiveKit &&
            _state.value.stage == VoiceStage.Connected
        when (seats.dropped(mediaUp)) {
            DropPlan.Rebuild -> {
                needsRejoin = true
                stopMedia()
            }

            DropPlan.KeepMedia -> {
                Log.i(TAG, "socket lost; keeping the media and the seat")
                startHoldDeadline()
            }

            DropPlan.KeepSeat -> {
                stopMedia()
                startHoldDeadline()
            }

            DropPlan.AlreadyHeld -> Unit
        }
    }

    private fun startHoldDeadline() {
        rosterDuringHold = emptyList()
        val ticket = seats.holdTicket
        scope.launch {
            delay(VOICE_RESUME_GRACE_MS)
            if (seats.isStillHolding(ticket)) {
                Log.w(TAG, "socket away for ${VOICE_RESUME_GRACE_MS}ms; rebuilding the call instead")
                giveUpSeat()
            }
        }
    }

    /** The socket is back: ask for the seat we never gave up. */
    private fun claimSeat(channelId: String) {
        val claim = seats.currentClaim ?: return
        Log.i(TAG, "socket back; claiming seat ${claim.peerId} in $channelId")
        val ticket = joinWatchdog.arm(channelId)
        scope.launch {
            delay(VOICE_JOIN_TIMEOUT_MS)
            joinWatchdog.claim(ticket)?.let { onJoinTimedOut(it) }
        }
        seats.joinSent(promisesResume = true)
        session.realtime.send(joinVoiceRoomFrame(channelId, claim, promisesResume = true))
    }

    /** The seat is not coming back. Stop the media and join from nothing. */
    private fun giveUpSeat() {
        joinWatchdog.settled()
        seats.abandon()
        stopMedia()
        needsRejoin = true
        val wanted = wantedChannel ?: return
        if (session.realtime.state.value != RealtimeState.Ready) return
        sendOwedLeave()
        enter(wanted.first, wanted.second)
    }

    /**
     * The media is gone or has to go, and the call is not over. Say so rather
     * than keep showing a room this device is not hearing.
     */
    private fun stopMedia() {
        shareStoppedWithMedia = shareStoppedWithMedia || _state.value.sharingScreen
        engine.stop()
        peerMedia.clear()
        _speakingPeers.value = emptySet()
        _remoteScreens.value = emptyMap()
        _remoteCameras.value = emptyMap()
        // `engine.stop` released the capture, so the service must stop
        // claiming the projection type as well. A foreground service that
        // declares `mediaProjection` with no live projection behind it is one
        // the platform is entitled to kill, which would take the rejoining
        // call with it.
        VoiceService.dropProjection(context)
        _state.value = _state.value.copy(
            stage = VoiceStage.Joining,
            participants = emptyList(),
            unreachablePeers = 0,
            sharingScreen = false,
            sharingScreenAudio = false,
        )
    }

    /**
     * Our seat, back on a new socket, with the media never having stopped.
     *
     * No engine call that builds or tears down, no change of stage (Telecom
     * and the notification follow it) and no audio focus dance. What happened
     * while nobody could tell us is applied from the frame, and what this
     * person did while we could not tell anybody is sent.
     */
    private fun onSeatKept(frame: JsonObject) {
        val self = frame.participant("self")
        val rule = speakRule(canSpeakFrom(frame), was = _state.value.canSpeak, source = SpeakRuleSource.Change)
        val canStream = rule.canSpeak && canStreamFrom(frame)
        val spokeBefore = _state.value.canSpeak
        if (!canStream && (_state.value.sharingScreen || engine.isSharingScreen)) stopScreenShare()

        // `welcome` leaves out people whose own socket is still away, which
        // after a restart can be everybody. The roster that came with the new
        // socket has them.
        val listed = frame.participants("peers") + listOfNotNull(self)
        val listedIds = listed.map { it.peerId }.toSet()
        val room = listed + rosterDuringHold.filterNot { it.peerId in listedIds }
        rosterDuringHold = emptyList()

        _state.value = _state.value.copy(
            canSpeak = rule.canSpeak,
            screenShareSupported = canStream,
            muted = _state.value.muted || rule.mute,
            notice = rule.notice?.let(::noticeText) ?: _state.value.notice,
        )
        if (rule.canSpeak != spokeBefore) engine.setCanPublishAudio(rule.canSpeak)
        engine.setCanPublishScreen(canStream)
        engine.setMuted(_state.value.muted || _state.value.deafened)
        absorbRoster(room)

        // A restarted server rebuilt this seat unmuted and not sharing.
        pushVoiceState()
        if (_state.value.sharingScreen || self?.sharingScreen == true) {
            sendSharingScreen(_state.value.sharingScreen)
        }
    }

    private fun onWelcome(frame: JsonObject) {
        val channelId = frame.str("voiceChannelId") ?: return
        if (channelId != _state.value.channelId) {
            // Hung up while a join was in flight. Whatever seat this frame
            // names, nobody is behind it.
            if (wantedChannel == null) {
                session.realtime.send(leaveVoiceRoomFrame(frame.resumeClaim()))
            }
            return
        }

        // The server answered, so the deadline is over whatever it goes on to
        // say. Cleared before the transport check below rather than after,
        // because that branch refuses the join and a deadline still armed
        // would refuse it a second time twelve seconds later.
        joinWatchdog.settled()

        // Binding, not advisory. The server pins a room's transport for the
        // room's lifetime, so this is what the call runs on or the call does
        // not happen; a client that built the other one would be a name on the
        // roster that can neither hear nor be heard.
        val kind = voiceTransportKindFor(frame.str("transport"))
        if (kind == null) {
            onRefused(frame, Refusal.TransportUnsupported)
            return
        }

        val peerId = frame.str("peerId") ?: return
        val plan = seats.welcomed(
            channelId = channelId,
            peerId = peerId,
            token = frame.str("resumeToken"),
            transport = kind,
            resumed = (frame["resumed"] as? JsonPrimitive)?.booleanOrNull == true,
            mediaHeldFor = engine.sessionPeerId.takeIf { engineKind == kind },
        )
        val seatLost = when (plan) {
            WelcomePlan.Promised -> return
            WelcomePlan.Keep -> {
                Log.i(TAG, "seat $peerId kept, and the media with it")
                onSeatKept(frame)
                return
            }
            is WelcomePlan.Build -> plan.seatLost
        }
        if (seatLost) Log.w(TAG, "the seat was not given back; joining again as $peerId")
        // Media of a seat that is no longer ours, or none at all.
        if (engine.sessionPeerId != null) stopMedia()
        val lostNotice = when {
            !seatLost -> null
            shareStoppedWithMedia -> context.getString(R.string.voice_seat_lost_share)
            else -> context.getString(R.string.voice_seat_lost)
        }
        shareStoppedWithMedia = false

        swapTransport(kind)
        acquireAudioFocus()

        // Before any media is built, so a listen-only seat is muted from the
        // first packet and the SFU join below publishes nothing at all. A
        // fresh engine from `swapTransport` starts out allowed, so the rule is
        // told to it on every welcome, not only when it changes.
        val rule = speakRule(canSpeakFrom(frame), was = _state.value.canSpeak, source = SpeakRuleSource.Welcome)
        // The stage bit, and never inferred from `canSpeak`: a member with
        // SPEAK and no STREAM is the ordinary case in a watch party, and it is
        // exactly the person who must not be offered the button.
        val canStream = rule.canSpeak && canStreamFrom(frame)
        engine.setCanPublishAudio(rule.canSpeak)
        // Told on every `welcome`, same reasoning as the call above: a
        // fresh engine remembers nothing about the join that is about to
        // call `start` on it.
        engine.setTolerateMicrophonePublishFailure(toleratesMicrophonePublishFailure)

        val peers = frame.participants("peers")
        // Written **before** the engine is started, not after. On the SFU path
        // `start` hands the join to a coroutine that reports Connected when the
        // media is up, and a state write sequenced after it would overwrite
        // that with the Joining it was already too late to claim.
        _state.value = _state.value.copy(
            // Mesh is up as soon as `welcome` lands: the peer connections are
            // built from this frame and the roster is the call. The SFU leg is
            // an HTTP round trip and a second handshake away, so it stays
            // "Joining…" until [LiveKitEngine] says it is publishing. Claiming
            // Connected there would show a green dot over a dead microphone.
            stage = if (kind == VoiceTransportKind.Mesh) {
                VoiceStage.Connected
            } else {
                VoiceStage.Joining
            },
            participants = peers + listOfNotNull(frame.participant("self")),
            localPeerId = peerId,
            screenShareSupported = canStream,
            canSpeak = rule.canSpeak,
            muted = _state.value.muted || rule.mute,
            notice = rule.notice?.let(::noticeText) ?: lostNotice ?: _state.value.notice,
        )

        engine.start(peerId, pendingIce)
        // The engine gets told too, and not only the UI. On the SFU the publish
        // grant lives in a token that outlives a revocation, so the transport
        // has to hold the live answer or a revoked presenter can publish again.
        // AFTER `start`, which on the SFU begins with `stop` and puts the stage
        // back to refused.
        engine.setCanPublishScreen(canStream)
        engine.setMuted(_state.value.muted || _state.value.deafened)
        peers.forEach { engine.addPeer(it.peerId) }

        // The roster's enforcement steps (a moderator's mute on us or on a
        // peer, the screen bookkeeping) run once the engine knows the peers.
        // Stage is left alone: on the SFU it is Joining until the media is up.
        absorbRoster(peers + listOfNotNull(frame.participant("self")))

        // Re-declare mute and deafen, every single join.
        //
        // The server creates the peer with `muted: false, deafened: false` and
        // waits to be told otherwise (`server/src/ws/voice.ts`, where the reset
        // is commented as expecting exactly this frame). It is not an
        // optimisation to skip it when both are false: this client only ever
        // sent `set-voice-state` from the two toggles, so joining with a
        // standing mute, switching channels, or rebuilding the room after a
        // dropped socket all left everyone else's roster saying this person was
        // live while their microphone was off. The web does the same thing on
        // every new peer id (`client/src/components/voice/voice-state-sync.ts`).
        pushVoiceState()

        seats.retractionDue()?.let { claim ->
            seats.joinSent(promisesResume = false)
            session.realtime.send(joinVoiceRoomFrame(channelId, claim))
        }
    }

    /**
     * THE ROOM MOVED ONTO THE VOICE SERVER, MID-CALL, AND WE FOLLOW IT.
     *
     * Somebody turned on a fourth camera, or the room simply reached
     * `MESH_ROOM_PROMOTION_SIZE`, and the server moved the whole room rather
     * than refusing them. Our seat, our peer id, our mute and our place on the
     * roster all survive: only the media path changes.
     *
     * Deliberately NOT a rejoin, which is what makes it different from every
     * other way this client rebuilds a call (see [followConnection]). A rejoin
     * would mint a new peer id and tell the room we left and arrived; the seat
     * is still ours and the server still holds it, so this is the media half of [onWelcome]'s SFU branch and nothing else,
     * run against the peer id we already have.
     *
     * Which branches move and which stay put is [transportChangePlan], where a
     * JVM test can hold them to the rule. Reaching this method at all is the
     * promise `RealtimeClient.WIRE_CAPS` makes: the server only sends this
     * frame to a socket that declared `voice-transport-changed`, and it stops
     * releasing that socket's seat in exchange. A build that declared it and
     * then did nothing here would leave the person seated in a room whose
     * media they cannot reach, which is worse than the visible drop it
     * replaced.
     *
     * **Audio does cut, briefly.** The mesh is disposed here and the SFU leg
     * is an HTTP token mint plus a LiveKit handshake away, so the call goes
     * quiet for that round trip and the bar says "Joining…" until
     * [LiveKitEngine] reports it is publishing. The web client has the same
     * gap for the same reason. It is a pause in a call that continues, rather
     * than the hang-up this replaces.
     */
    private fun onTransportChanged(frame: JsonObject) {
        val plan = transportChangePlan(
            frameChannelId = frame.str("voiceChannelId"),
            frameTransport = frame.str("transport"),
            reason = frame.str("reason"),
            frameParticipants = frame.participants("participants"),
            heldParticipants = _state.value.participants,
            inChannelId = _state.value.channelId,
            active = _state.value.isActive,
            // The engine is the honest reading of where this device's media
            // actually is, and it is what [swapTransport] keys off.
            currentTransport = engineKind,
            localPeerId = _state.value.localPeerId,
            sharingScreen = _state.value.sharingScreen || engine.isSharingScreen,
        ) ?: return

        Log.i(TAG, "room moved to ${plan.transport.name}; keeping peer ${plan.peerId}")

        // First, and while the mesh engine that owns the capture is still
        // alive. It also sends `set-sharing-screen false`, so the roster stops
        // showing a presenter this device is about to stop being.
        if (plan.stopScreenShare) stopScreenShare()

        // The mesh goes unconditionally. Every peer connection in it is
        // addressed to a room whose `offer` / `answer` / `ice-candidate` the
        // server has stopped relaying, so leaving one up is a dead connection
        // and a stale tile; disposing it is also what hands the microphone
        // back before LiveKit's own recorder asks for it.
        swapTransport(plan.transport)
        seats.promoted(plan.transport)
        peerMedia.clear()

        // Before any media is built, exactly as on `welcome`: a fresh engine
        // starts out knowing nothing, so it has to be told again.
        engine.setCanPublishAudio(_state.value.canSpeak)
        // Same reasoning: a promotion mid-call swaps in a fresh engine that
        // remembers nothing about the tolerance the original join asked for.
        engine.setTolerateMicrophonePublishFailure(toleratesMicrophonePublishFailure)

        // Written **before** the engine is started, for the same reason
        // [onWelcome] does it: `LiveKitEngine.start` hands the join to a
        // coroutine that reports Connected once the media is up, and a state
        // write sequenced after it would overwrite that with the Joining it
        // was already too late to claim.
        _state.value = _state.value.copy(
            stage = VoiceStage.Joining,
            unreachablePeers = 0,
            // The capture goes, the permission does not. Every mesh peer
            // connection is disposed with the engine, and Android 15 requires a
            // fresh projection grant per capture session anyway, so a share
            // cannot be carried across a promotion and the person has to press
            // the button again. The button is therefore still there, which is
            // the whole difference from before: it used to disappear for the
            // rest of the call, on exactly the rooms a watch party runs in.
            screenShareSupported = _state.value.screenShareSupported,
            notice = context.getString(
                when (plan.notice) {
                    PromotionNotice.Cameras -> R.string.voice_promoted_cameras
                    PromotionNotice.Screens -> R.string.voice_promoted_screens
                    PromotionNotice.Room -> R.string.voice_promoted_room
                },
            ),
        )

        engine.start(plan.peerId, pendingIce)
        // After `start`, which wipes it. The new engine mints a NEW token, and
        // a presenter whose stage was revoked before the promotion must not get
        // it back because the room grew.
        engine.setCanPublishScreen(_state.value.screenShareSupported)
        engine.setMuted(_state.value.muted || _state.value.deafened)
        engine.setDeafened(_state.value.deafened, _state.value.muted)
        plan.participants.forEach { engine.addPeer(it.peerId) }
        // The roster's enforcement steps, on the new engine: a moderator's
        // mute on us or on a peer, and the camera and screen bookkeeping.
        // Stage is left alone; it stays Joining until the media is up.
        absorbRoster(plan.participants)

        // The seat is the same one; the publication behind it is brand new.
        // The SFU built the microphone track from this device's flags and
        // nobody has told the roster, so both flags go out again, exactly as
        // on every join.
        pushVoiceState()
    }

    /**
     * A role or override edit mid-call. `false` is the safety half: on
     * LiveKit the SFU has already dropped the grant, and in a mesh room this
     * branch is the only thing that closes the microphone. `true` after
     * `false` unlocks the control and leaves the unmute to the person.
     */
    private fun onSpeakChanged(frame: JsonObject) {
        if (frame.str("voiceChannelId") != _state.value.channelId) return
        if (!_state.value.isActive) return
        val next = (frame["canSpeak"] as? JsonPrimitive)?.booleanOrNull ?: return
        val rule = speakRule(next, was = _state.value.canSpeak, source = SpeakRuleSource.Change)
        // The stage half of the same frame. Optional on the wire, so absent
        // leaves the answer this seat already had rather than inventing one;
        // present and false has to take the capture down, because losing the
        // bit mid-party is a moderator stopping a broadcast and the server has
        // already stopped relaying it.
        val canStream = streamRule(
            canSpeak = rule.canSpeak,
            next = (frame["canStream"] as? JsonPrimitive)?.booleanOrNull,
            was = _state.value.screenShareSupported,
        )
        if (
            (rule.stopPublishing || !canStream) &&
            (_state.value.sharingScreen || engine.isSharingScreen)
        ) {
            stopScreenShare()
        }
        _state.value = _state.value.copy(
            canSpeak = rule.canSpeak,
            screenShareSupported = canStream,
            muted = _state.value.muted || rule.mute,
            notice = rule.notice?.let(::noticeText) ?: _state.value.notice,
        )
        engine.setCanPublishAudio(rule.canSpeak)
        // The moderation half. Without this the engine keeps the connect-time
        // token grant and a revoked presenter can start again.
        engine.setCanPublishScreen(canStream)
        engine.setMuted(_state.value.muted || _state.value.deafened)
        if (rule.mute) pushVoiceState()
    }

    private fun noticeText(notice: SpeakNotice): String = context.getString(
        when (notice) {
            SpeakNotice.ListenOnly -> R.string.voice_listen_only_locked
            SpeakNotice.SpeakGranted -> R.string.voice_speak_granted
        },
    )

    private fun onPeerJoined(frame: JsonObject) {
        if (!_state.value.isActive) return
        val peer = frame.participant("peer") ?: return
        engine.addPeer(peer.peerId)
        absorbRoster(_state.value.participants.filterNot { it.peerId == peer.peerId } + peer)
    }

    /**
     * Somebody already in the room changed their name or picture.
     *
     * The same body as [onPeerJoined] minus `engine.addPeer`: the media path
     * to this peer exists and is fine, and renegotiating it over a rename
     * would drop their audio for the length of an ICE round trip. Before this
     * branch existed the frame fell through the `when` and the roster kept
     * the old name for the rest of the call, which is a small wrong thing
     * that looks exactly like a bug in the rename.
     *
     * A peer the roster does not know is ignored rather than added. Adding one
     * here would create a participant with no media path behind it; their
     * `peer-joined` is the frame that carries the invitation to build one.
     */
    private fun onPeerUpdated(frame: JsonObject) {
        if (!_state.value.isActive) return
        val peer = frame.participant("peer") ?: return
        if (_state.value.participants.none { it.peerId == peer.peerId }) return
        applyVideoRoster(listOf(peer))
        _state.value = _state.value.copy(
            participants = _state.value.participants.map {
                if (it.peerId == peer.peerId) peer else it
            },
        )
    }

    private fun onPeerLeft(frame: JsonObject) {
        val peerId = frame.str("peerId") ?: return
        engine.removePeer(peerId)
        peerMedia.remove(peerId)
        _state.value = _state.value.copy(
            participants = _state.value.participants.filterNot { it.peerId == peerId },
        )
    }

    private fun onRoster(frame: JsonObject) {
        val channelId = frame.str("voiceChannelId") ?: return
        if (channelId != _state.value.channelId) return
        // Recorded even though the participants are used verbatim: a snapshot
        // is the baseline every following delta is measured against, and its
        // `seq` is the number they have to follow on from.
        absorbRosterFrame(
            rosterTracker.snapshot(
                channelId,
                frame.participants("participants"),
                frame.int("seq"),
            ),
        )
    }

    /**
     * What changed in the room, rather than the whole room.
     *
     * Only ever sent to a socket that asked for it on `auth`
     * ([RealtimeClient.WIRE_CAPS]), and applied only when [VoiceRosterTracker]
     * says the sequence and the size both line up. A refused delta is not an
     * error and is deliberately silent about the participant list: it leaves
     * everything exactly as it was and lets the server's next full roster,
     * which it sends every ~10s for precisely this purpose, replace the state
     * wholesale.
     *
     * The result goes through [absorbRoster] like any other roster, so the
     * moderator mutes, the camera stream ids and the screen bookkeeping cannot
     * drift between a delta and a snapshot: there is one code path for both.
     */
    private fun onRosterDelta(frame: JsonObject) {
        val channelId = frame.str("voiceChannelId") ?: return
        if (channelId != _state.value.channelId) return
        val seq = frame.int("seq") ?: return
        val size = frame.int("size") ?: return
        val participants = rosterTracker.delta(
            channelId = channelId,
            seq = seq,
            size = size,
            joined = frame.participants("joined"),
            updated = frame.participants("updated"),
            left = frame.peerIds("left"),
        ) ?: return
        absorbRosterFrame(participants)
    }

    /** While the seat is being kept, a roster is remembered and not believed. */
    private fun absorbRosterFrame(participants: List<VoiceParticipant>) {
        if (seats.holding) {
            rosterDuringHold = participants
            absorbRoster(rosterWhileHolding(_state.value.participants, participants))
        } else {
            absorbRoster(participants)
        }
    }

    /**
     * A new picture of the room, from whichever frame carried it.
     *
     * Everything the roster says is applied from here, in one place, because
     * the roster is the *only* channel the server has to a mesh room: it cannot
     * touch media, so eviction, screen bookkeeping and now a moderator's mute
     * all work by changing the roster and trusting every client to enforce it.
     * A frame that updated the participant list but skipped one of the
     * enforcement steps would be a client that shows the mute and keeps
     * playing the person.
     */
    private fun absorbRoster(participants: List<VoiceParticipant>) {
        val before = _state.value
        val after = before
            .copy(participants = participants)
            .absorbServerMute(participants, before.localPeerId)
        _state.value = after
        // Every roster, not only on a change: a promotion hands over a fresh
        // engine that starts out knowing nothing.
        engine.setSelfServerMuted(after.serverMuted)
        if (after.muted != before.muted) {
            // Forced on by a moderator. Not pushed back over the socket: the
            // server already holds us as muted, which is how we got here, and
            // answering a roster with a state frame invites a loop.
            engine.setMuted(after.muted || after.deafened)
        }
        applyVideoRoster(participants)
        participants.forEach { participant ->
            if (participant.peerId != before.localPeerId) {
                // Stream id first, then the flag, so a mute landing in the same
                // frame as a new share already knows which track to spare.
                engine.setPeerScreenAudioStreamId(participant.peerId, participant.screenAudioStreamId)
                engine.setPeerServerMuted(participant.peerId, participant.serverMuted)
                // The listener's own level, by user: the peer id is new every
                // join, so this is what carries it across a reconnect.
                engine.setPeerVolume(participant.peerId, peerVolumes.volumeFor(participant.userId))
            }
        }
    }

    /**
     * Tell the engine what the roster says about everybody's video.
     *
     * Two facts travel on every participant and neither can be read off the
     * media itself. `cameraStreamId` names which of a peer's video streams is
     * their camera, and without it every inbound video is filed as a screen
     * share: a web peer with their camera on had it rendered as if it were
     * their desktop. `sharingScreen` is the only end-of-share signal there is,
     * because the screen is the one stream defined negatively and so announces
     * no id to go null.
     *
     * Re-applied from whole rosters rather than from diffs. The roster and the
     * track race in both directions, and the index absorbs a repeat for free.
     */
    private fun applyVideoRoster(participants: List<VoiceParticipant>) {
        participants.forEach { participant ->
            engine.setPeerCameraStreamId(participant.peerId, participant.cameraStreamId)
            engine.setPeerSharingScreen(participant.peerId, participant.sharingScreen)
        }
    }

    private fun onRefused(frame: JsonObject, refusal: Refusal) {
        if (frame.str("voiceChannelId") != _state.value.channelId) return
        joinWatchdog.settled()
        wantedChannel = null
        needsRejoin = false
        teardown()
        _state.value = VoiceState(
            stage = VoiceStage.Refused,
            refusal = refusal,
            audioPreference = _state.value.audioPreference,
        )
    }

    /**
     * The room already has as many screens as its transport allows.
     *
     * The capture is torn down rather than left running quietly: the roster
     * will not carry us as a presenter, so a live projection would be a
     * recording nobody asked for and nobody can see.
     */
    private fun onScreenShareDenied(frame: JsonObject) {
        if (frame.str("voiceChannelId") != _state.value.channelId) return
        engine.stopScreenShare()
        VoiceService.dropProjection(context)
        _state.value = _state.value.copy(
            sharingScreen = false,
            sharingScreenAudio = false,
            refusal = Refusal.ScreenShareDenied,
        )
    }

    /**
     * A moderator acted on this device's voice session.
     *
     * This is the one frame where doing nothing is a safety problem rather than
     * a missing feature. The server drops the peer straight after sending it
     * and never sends us our own `peer-left`, so a client that ignores it keeps
     * a frozen roster, a foreground service and, worst of all, an open
     * microphone: somebody removed from a call is still recording.
     *
     * Guarded to the room we are actually in, so a stale or forged frame about
     * some other channel does nothing.
     */
    private fun onModeration(frame: JsonObject) {
        if (frame.str("voiceChannelId") != _state.value.channelId) return
        val message = frame.str("message")
        when (frame.str("action")) {
            "moved" -> {
                val target = frame.str("movedToChannelId")
                if (target != null) {
                    // Followed with an ordinary join, which re-runs every
                    // server-side admission check, so this can never put us
                    // somewhere we could not have gone ourselves. The name is
                    // not on the frame and there is no endpoint to ask; the bar
                    // says "in voice" until the roster names it.
                    teardown()
                    enter(target, null)
                } else {
                    leave()
                }
            }

            "disconnected" -> leave()

            // "muted" / "unmuted" are informational: the server has already
            // applied them, and the notice below is the whole client response.
            else -> Unit
        }
        _state.value = _state.value.copy(notice = message)
    }

    private fun onCandidate(frame: JsonObject) {
        val from = frame.str("from") ?: return
        val candidate = frame["candidate"]
        if (candidate == null || candidate is JsonNull) return
        val obj = candidate.jsonObject
        engine.handleCandidate(
            from = from,
            sdpMid = obj.str("sdpMid"),
            sdpMLineIndex = obj["sdpMLineIndex"]?.jsonPrimitive?.intOrNull,
            candidate = obj.str("candidate"),
        )
    }

    // --- audio session ---

    private fun acquireAudioFocus() {
        previousAudioMode = audioManager.mode
        // `MODE_IN_COMMUNICATION` enables the platform's own echo cancellation
        // and puts the volume rocker on the call stream instead of the media
        // one.
        audioManager.mode = AudioManager.MODE_IN_COMMUNICATION

        val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build(),
            )
            .setOnAudioFocusChangeListener { }
            .build()
        focusRequest = request
        audioManager.requestAudioFocus(request)
        audioRouter.start(_state.value.audioPreference)
    }

    private fun releaseAudioFocus() {
        // Before the mode goes back: listeners off and any device this call
        // asked for cleared, so no route outlives the call.
        audioRouter.stop()
        focusRequest?.let { audioManager.abandonAudioFocusRequest(it) }
        focusRequest = null
        audioManager.mode = previousAudioMode
    }

    private fun teardown() {
        joinGate.cancel()
        engine.stop()
        // The proof belongs to the seat that just went away. A leave the
        // server may have missed is kept apart from it.
        seats.forget()
        rosterDuringHold = emptyList()
        shareStoppedWithMedia = false
        peerMedia.clear()
        rosterTracker.forget()
        _speakingPeers.value = emptySet()
        _remoteScreens.value = emptyMap()
        _remoteCameras.value = emptyMap()
        releaseAudioFocus()
        VoiceService.stop(context)
    }

    private fun JsonObject.str(key: String): String? =
        (this[key] as? JsonPrimitive)?.contentOrNull

    private fun JsonObject.resumeClaim(): ResumeClaim? {
        val peerId = str("peerId") ?: return null
        return str("resumeToken")?.let { ResumeClaim(peerId, it) }
    }

    private fun JsonObject.participant(key: String): VoiceParticipant? = runCatching {
        PqpJson.decodeFromJsonElement(VoiceParticipant.serializer(), this[key]!!.jsonObject)
    }.getOrNull()

    private fun JsonObject.int(key: String): Int? =
        (this[key] as? JsonPrimitive)?.intOrNull

    /** `voice-roster-delta.left`, which is peer ids and not participants. */
    private fun JsonObject.peerIds(key: String): List<String> = runCatching {
        this[key]!!.jsonArray.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
    }.getOrDefault(emptyList())

    private fun JsonObject.participants(key: String): List<VoiceParticipant> = runCatching {
        this[key]!!.jsonArray.mapNotNull { element ->
            runCatching {
                PqpJson.decodeFromJsonElement(VoiceParticipant.serializer(), element.jsonObject)
            }.getOrNull()
        }
    }.getOrDefault(emptyList())

    private fun Map<String, Any?>.toJsonObject(): JsonObject = buildJsonObject {
        forEach { (key, value) -> put(key, value.toJsonElement()) }
    }

    private fun Any?.toJsonElement(): JsonElement = when (this) {
        null -> JsonNull
        is String -> JsonPrimitive(this)
        is Number -> JsonPrimitive(this)
        is Boolean -> JsonPrimitive(this)
        is Map<*, *> -> buildJsonObject {
            forEach { (key, value) -> put(key.toString(), value.toJsonElement()) }
        }
        else -> JsonPrimitive(toString())
    }

    companion object {
        private const val TAG = "pqp.voice"

        /**
         * The same three hosts `server/src/services/ice.ts` serves when it has
         * no TURN of its own. Duplicated rather than fetched, because the point
         * of a fallback is that the fetch is what failed.
         */
        private val DEFAULT_STUN = listOf(
            "stun:stun.l.google.com:19302",
            "stun:stun1.l.google.com:19302",
            "stun:stun.cloudflare.com:3478",
        )
    }
}
