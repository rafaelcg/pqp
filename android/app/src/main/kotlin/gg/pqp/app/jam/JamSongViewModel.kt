package gg.pqp.app.jam

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import gg.pqp.app.core.ApiException
import gg.pqp.app.core.SessionStore
import gg.pqp.app.jam.audio.JamAlignment
import gg.pqp.app.jam.audio.JamAudioFocus
import gg.pqp.app.jam.audio.JamFocusPolicy
import gg.pqp.app.jam.audio.JamPlayer
import gg.pqp.app.jam.audio.JamStemLoader
import gg.pqp.app.jam.audio.JamStemSpec
import gg.pqp.app.jam.audio.JamVideoStage
import gg.pqp.app.jam.record.BackingStem
import gg.pqp.app.jam.record.JamStudioLaunch
import kotlin.math.max
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient

/** How a stem is doing on its way to the speaker. */
enum class JamStemStatus { Loading, Ready, Unplayable }

/** A one-line thing the screen says and then forgets. */
enum class JamNotice { CallLive, NoFocus, VoteFailed, MixFailed, DeleteFailed, PlaybackFailed }

data class JamSongUi(
    val phase: Phase = Phase.Loading,
    val state: JamSongState? = null,
    /** Local to this phone: what the listener silenced or isolated. Never sent anywhere. */
    val muted: Set<String> = emptySet(),
    val soloed: Set<String> = emptySet(),
    val volumes: Map<String, Float> = emptyMap(),
    /** The out-of-mix take the listener is hearing in place of the mix's, per instrument. */
    val auditioning: Map<JamInstrument, String> = emptyMap(),
    val stems: Map<String, JamStemStatus> = emptyMap(),
    /** A write on this track is in flight. */
    val busy: Set<String> = emptySet(),
    val notice: JamNotice? = null,
    /** The tracks whose video is on the stage, in order. */
    val videoTracks: List<JamTrack> = emptyList(),
    /** Where the transport's zero sits on the song timeline, and how long the mix is, from what is loaded. */
    val originMs: Double = 0.0,
    val durationMs: Double = 0.0,
    val playing: Boolean = false,
    /** A call is live on this device: a song does not start under it. */
    val callLive: Boolean = false,
    /** The take being adjusted, with the edits not yet saved. Heard at once, sent on "Salvar". */
    val adjust: JamAdjust? = null,
    /**
     * The takes asked to be heard whose own file is still on its way, by id: playback starts when THEY are decoded, never
     * before (the button says "preparing" meanwhile). Kept per take, so stopping one is not stopping another.
     */
    val listenPending: Set<String> = emptySet(),
) {
    enum class Phase { Loading, Ready, Failed, Gone }

    /**
     * The tracks as the engine plays them and the lanes draw them: what is stored, except that the take being adjusted
     * has the person's unsaved edits laid on it. Everything that plays, levels or draws reads THIS, never `state.tracks`.
     */
    val liveTracks: List<JamTrack>
        get() {
            val stored = state?.tracks.orEmpty()
            val editing = adjust ?: return stored
            return stored.map { if (it.id == editing.trackId) JamTrackEdit.placed(it, editing.edits) else it }
        }

    /**
     * The adjust editor against the tracks as they now are: its edits are kept while the stored numbers are the ones
     * they were laid on, started again from the stored ones when those moved, and the editor closes with its track.
     */
    fun reconciled(): JamSongUi {
        val editing = adjust ?: return this
        val now = JamAdjusting.reconcile(editing, state?.tracks?.firstOrNull { it.id == editing.trackId })
        return if (now == editing) this else copy(adjust = now)
    }

    /** Unsaved edits are open: leaving, or opening another take's editor, would throw them away and so asks first. */
    val adjustDirty: Boolean
        get() {
            val editing = adjust ?: return false
            val stored = state?.tracks?.firstOrNull { it.id == editing.trackId } ?: return false
            return JamTrackEdit.isEdited(stored, editing.edits)
        }

    val stack: List<JamTrack> get() = JamMixRules.stack(liveTracks, auditioning)
    val otherTakes: List<JamTrack> get() = JamMixRules.otherTakes(liveTracks, auditioning)

    /** Every stem that is wanted has an answer, and at least one can play. */
    val ready: Boolean
        get() {
            val active = stack
            return active.isNotEmpty() &&
                active.none { stems[it.id] == null || stems[it.id] == JamStemStatus.Loading } &&
                active.any { stems[it.id] == JamStemStatus.Ready }
        }

    val preparing: Boolean
        get() = phase == Phase.Ready && stack.any { stems[it.id] == null || stems[it.id] == JamStemStatus.Loading }

    fun audible(trackId: String) = JamMixRules.isAudible(trackId, soloed, muted)
    fun volume(trackId: String) = volumes[trackId] ?: 1f
}

/**
 * One song: its tracks, the engine that plays them, and the seven frames
 * applied to both.
 *
 * ENGINE: a single `AudioTrack` fed by `JamMixer` (see its header for why not
 * several players). This object decides which tracks are in the mix (the
 * in-mix ones, or the competing take the listener is auditioning), downloads
 * and decodes them (`JamStemLoader`), places them (`JamAlignment`) and hands
 * the engine the result. A stem that cannot be decoded is marked so and left
 * out; the rest play.
 *
 * Position is read, not collected: [onFrame] is called from the screen's frame
 * clock while it is on screen, so a playhead moving 60 times a second never
 * recomposes anything.
 */
class JamSongViewModel(
    private val backend: JamBackend,
    context: Context,
    http: OkHttpClient,
    private val songId: String,
    private val channelId: String,
    private val callActive: StateFlow<Boolean>,
    private val player: JamPlayer = JamPlayer(),
    /** What the starter's answers to waiting parts change outside the song (the inbox the wall's pill reads). */
    requestsHook: JamRequestsHook = JamRequestsHook.None,
) : ViewModel() {
    private val appContext = context.applicationContext
    private val loader = JamStemLoader(appContext, http)
    private val video = JamVideoStage(appContext)

    private val _ui = MutableStateFlow(JamSongUi(callLive = callActive.value))
    val ui: StateFlow<JamSongUi> = _ui.asStateFlow()

    /** The heard position in ms from the transport's zero. Read in a draw lambda, never in composition. */
    var positionMs by mutableDoubleStateOf(0.0)
        private set

    /** The player of the video on stage `trackId`, for the surface that draws it. */
    fun videoPlayer(trackId: String) = video.player(trackId)

    private val results = HashMap<String, JamStemLoader.Result>()

    /** Frames that arrived while the first read of the song was in flight. */
    private val pendingFrames = ArrayList<JamFrame>()
    private var resumeOnGain = false
    private var ducked = false
    private var lastVideoSyncNanos = 0L

    /** A seek made before the stems were in (the song has no length yet): the place is kept and applied the moment they are. */
    private var pendingSeekMs: Double? = null

    /** One drag or tap on a lane or the bar: the song goes quiet under the finger and goes on where it lets go. */
    private val scrub = JamScrubSession(object : ScrubTransport {
        override val isPlaying: Boolean get() = _ui.value.playing
        override val durationMs: Double get() = seekDurationMs()
        override val positionMs: Double get() = player.positionMs()
        override fun holdForScrub() {
            player.pause()
            video.pause()
        }

        override fun seekTo(ms: Double) = this@JamSongViewModel.seekTo(ms)

        override fun resume() {
            player.play()
            lastVideoSyncNanos = 0
        }

        override fun stopAtEnd() = pause()
    })

    private val focus = JamAudioFocus(
        appContext,
        onChange = ::onFocusChange,
        onBecomingNoisy = { apply(JamFocusPolicy.onBecomingNoisy(_ui.value.playing)) },
    )

    init {
        // The wall's view model owns the channel's socket slot for as long as this screen is up; a song only listens.
        viewModelScope.launch { backend.frames.collect(::onFrame) }
        viewModelScope.launch {
            callActive.collect { active ->
                _ui.update { it.copy(callLive = active) }
                if (active) apply(JamFocusPolicy.onCallActive(_ui.value.playing))
            }
        }
        viewModelScope.launch {
            player.ended.collect {
                focus.release()
                positionMs = 0.0
                _ui.update { it.copy(playing = false) }
                video.park(_ui.value.originMs)
            }
        }
        viewModelScope.launch {
            player.failures.collect {
                // The output died (no device, or the track went away): the song is stopped where it was.
                focus.release()
                _ui.update { it.copy(playing = false, notice = JamNotice.PlaybackFailed) }
                video.pause()
            }
        }
        load()
    }

    // --- reading ---

    fun load() {
        viewModelScope.launch {
            try {
                val detail = backend.song(songId)
                results.clear()
                // What changed while the read was out goes on top of what it says (frames are applied by id).
                val loaded = JamSongState.loaded(detail, pendingFrames.toList())
                pendingFrames.clear()
                _ui.update {
                    it.copy(
                        phase = if (loaded.wasDeleted) JamSongUi.Phase.Gone else JamSongUi.Phase.Ready,
                        state = loaded,
                        stems = emptyMap(),
                    ).reconciled()
                }
                syncStems()
                listenAfterLoad?.let { id ->
                    listenAfterLoad = null
                    loaded.tracks.firstOrNull { it.id == id }?.let(::listen)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiException) {
                _ui.update { it.copy(phase = if (e.status == 404) JamSongUi.Phase.Gone else JamSongUi.Phase.Failed) }
            } catch (_: Exception) {
                _ui.update { if (it.state == null) it.copy(phase = JamSongUi.Phase.Failed) else it }
            }
        }
    }

    // --- the seven frames ---

    private fun onFrame(frame: JamFrame) {
        if (frame.channelId != channelId) return
        val current = _ui.value.state
        if (current == null) {
            // The detail read is still out and its answer may predate this change: keep the frame for after it.
            if (_ui.value.phase == JamSongUi.Phase.Loading) pendingFrames += frame
            return
        }
        val applied = current.apply(frame, auditioned = _ui.value.auditioning.values.toSet())
        if (applied.state == current) return
        _ui.update {
            it.copy(
                state = applied.state,
                phase = if (applied.state.wasDeleted) JamSongUi.Phase.Gone else it.phase,
            ).reconciled()
        }
        if (applied.state.wasDeleted) {
            stopEverything()
            return
        }
        when (applied.effect) {
            JamEffect.ReloadStems -> {
                // A moved or removed stem invalidates what was decoded for it only if its file changed (it did not): keep the cache.
                dropAuditionsOfDeleted(applied.state)
                syncStems()
            }
            JamEffect.Levels -> applyLevels()
            JamEffect.None -> Unit
        }
    }

    private fun dropAuditionsOfDeleted(state: JamSongState) {
        val ids = state.tracks.mapTo(HashSet()) { it.id }
        _ui.update { it.copy(auditioning = it.auditioning.filterValues { id -> id in ids }) }
    }

    // --- stems ---

    private fun syncStems() {
        val ui = _ui.value
        val state = ui.state ?: return
        val active = JamMixRules.activeTracks(state.tracks, ui.auditioning)
        val wanted = active.mapTo(HashSet()) { it.id }
        results.keys.retainAll(wanted)
        _ui.update { it.copy(stems = it.stems.filterKeys { id -> id in wanted }) }
        for (track in active) {
            if (track.id in results || _ui.value.stems[track.id] == JamStemStatus.Loading) continue
            _ui.update { it.copy(stems = it.stems + (track.id to JamStemStatus.Loading)) }
            viewModelScope.launch {
                val result = loader.load(track)
                // The track may have left the mix while it was loading: its result is of no use and must not be kept.
                val stillWanted = _ui.value.state?.let { state ->
                    JamMixRules.activeTracks(state.tracks, _ui.value.auditioning).any { it.id == track.id }
                } == true
                if (!stillWanted) {
                    _ui.update { it.copy(stems = it.stems - track.id) }
                    return@launch
                }
                results[track.id] = result
                _ui.update {
                    it.copy(
                        stems = it.stems + (
                            track.id to if (result is JamStemLoader.Result.Ready) JamStemStatus.Ready else JamStemStatus.Unplayable
                            ),
                    )
                }
                rebuild()
            }
        }
        video.load(JamMixRules.activeTracks(ui.liveTracks, ui.auditioning).filter { it.hasVideo })
        _ui.update { it.copy(videoTracks = video.tracks) }
        rebuild()
    }

    /**
     * Hands the engine the stems that are ready, once none of the wanted ones is still on its way. The tracks are the
     * LIVE ones: the take being adjusted is placed with its unsaved edits, so a drag is heard, and the stored numbers
     * come back the moment the editor closes without saving. The transport keeps its place in SONG time across a
     * change of origin (a trimmed head or a nudged take moves where the transport's zero sits).
     */
    private fun rebuild() {
        val ui = _ui.value
        val active = JamMixRules.activeTracks(ui.liveTracks, ui.auditioning)
        if (active.any { results[it.id] == null }) return
        val readyTracks = active.filter { results[it.id] is JamStemLoader.Result.Ready }
        val specs = readyTracks.map { JamStemSpec(it.id, it.offsetMs, it.trimStartMs, it.trimEndMs, it.gain.toFloat()) }
        val origin = JamAlignment.originMs(specs)
        val placed = readyTracks.mapNotNull { track ->
            val result = results[track.id] as JamStemLoader.Result.Ready
            val spec = specs.first { it.id == track.id }
            JamAlignment.place(spec, result.frames, origin)?.let { it to result.pcm }
        }
        val loadedBefore = ui.durationMs > 0
        val songTimeMs = ui.originMs + player.positionMs()
        player.load(placed)
        val pending = pendingSeekMs
        if (pending != null && player.durationMs.value > 0) {
            // A place chosen while the stems were loading: the song opens there.
            pendingSeekMs = null
            val at = JamScrub.clamp(pending, player.durationMs.value)
            player.seekTo(at)
            positionMs = at
        } else if (loadedBefore && origin != ui.originMs) {
            val keep = (songTimeMs - origin).coerceAtLeast(0.0)
            player.seekTo(keep)
            positionMs = keep
        }
        _ui.update { it.copy(originMs = origin, durationMs = player.durationMs.value) }
        applyLevels()
        video.park(origin + positionMs)
        resolveListens()
    }

    /**
     * The takes asked to be heard start the moment THEIR OWN files are decoded and the band is ready: the tap meant "play
     * it", and starting on the old mix would play the band without the very part that was asked for (`JamListen.resolve`).
     */
    private fun resolveListens() {
        val ui = _ui.value
        if (ui.listenPending.isEmpty()) return
        val step = JamListen.resolve(ui.listenPending, ui.stems, songReady = ui.ready, playing = ui.playing)
        if (step.pending != ui.listenPending) _ui.update { it.copy(listenPending = step.pending) }
        if (step.failed) notice(JamNotice.PlaybackFailed)
        if (step.play) play()
    }

    private fun instrumentOf(trackId: String): JamInstrument? = _ui.value.state?.tracks?.firstOrNull { it.id == trackId }?.instrument

    private fun applyLevels() {
        val ui = _ui.value
        for (track in JamMixRules.activeTracks(ui.liveTracks, ui.auditioning)) {
            val level = if (ui.audible(track.id)) (track.gain * ui.volume(track.id)).toFloat() else 0f
            player.setLevel(track.id, level)
        }
    }

    // --- transport ---

    fun togglePlay() {
        if (_ui.value.playing) pause() else play()
    }

    fun play() {
        val ui = _ui.value
        if (!ui.ready) return
        if (!JamFocusPolicy.mayStart(callActive.value)) {
            notice(JamNotice.CallLive)
            return
        }
        if (!focus.acquire()) {
            notice(JamNotice.NoFocus)
            return
        }
        resumeOnGain = false
        // A song parked on its last moment (a scrub let go at the end) would finish at once and say nothing: from the top.
        if (ui.durationMs > 0 && player.positionMs() >= ui.durationMs - 1) {
            player.seekTo(0.0)
            positionMs = 0.0
        }
        player.play()
        _ui.update { it.copy(playing = true) }
        lastVideoSyncNanos = 0
    }

    fun pause() {
        player.pause()
        _ui.update { it.copy(playing = false) }
        video.pause()
        video.park(_ui.value.originMs + player.positionMs())
        positionMs = player.positionMs()
        if (!resumeOnGain) focus.release()
    }

    /**
     * A touch at [x] across a row [width] pixels wide. The length is read HERE, from the state the engine last
     * published, never from a value a gesture handler captured: a handler built before the stems finished loading
     * held a duration of 0 and sent every tap to the start of the song.
     */
    fun seekToX(x: Float, width: Float) = seekTo(JamPlayhead.position(x, width, seekDurationMs()))

    /**
     * The length a touch is measured against: the engine's once the stems are in, the tracks' own numbers before
     * (they agree within a millisecond), so a tap on a song that is still loading lands where it was aimed.
     */
    fun seekDurationMs(): Double =
        _ui.value.durationMs.takeIf { it > 0 } ?: JamMixRules.timeline(JamMixRules.activeTracks(_ui.value.liveTracks, _ui.value.auditioning)).durationMs

    fun seekTo(ms: Double) {
        val ui = _ui.value
        if (ui.durationMs <= 0) {
            // Nothing is loaded to seek: remember the place, show it, and apply it when the stems are in.
            pendingSeekMs = max(0.0, ms)
            positionMs = pendingSeekMs ?: 0.0
            return
        }
        player.seekTo(ms)
        positionMs = ms
        if (ui.playing && !scrub.active) video.sync(ui.originMs + ms) else video.park(ui.originMs + ms)
    }

    fun beginScrub() = scrub.begin()

    fun scrubToFraction(fraction: Float) = scrub.moveTo(fraction.coerceIn(0f, 1f).toDouble() * seekDurationMs())

    fun endScrub() = scrub.end()

    /** From the screen's frame clock while it is showing: the heard position, and the video kept on it. */
    fun onClock(nowNanos: Long) {
        if (!_ui.value.playing || scrub.active) return
        val pos = player.positionMs()
        positionMs = pos
        if (nowNanos - lastVideoSyncNanos >= VIDEO_SYNC_NANOS) {
            lastVideoSyncNanos = nowNanos
            video.sync(_ui.value.originMs + pos)
        }
    }

    /** The app left the screen: a song with no controls in reach is paused, not left playing to nobody. */
    fun onBackgrounded() {
        if (_ui.value.playing) pause()
    }

    private fun apply(action: JamFocusPolicy.Action) {
        when (action) {
            JamFocusPolicy.Action.None -> Unit
            JamFocusPolicy.Action.Pause -> {
                resumeOnGain = false
                pause()
            }
            JamFocusPolicy.Action.PauseUntilGain -> {
                resumeOnGain = true
                pause()
            }
            JamFocusPolicy.Action.Resume -> {
                resumeOnGain = false
                play()
            }
            JamFocusPolicy.Action.Duck -> {
                ducked = true
                player.setMasterLevel(JamFocusPolicy.DUCKED_LEVEL)
            }
            JamFocusPolicy.Action.Unduck -> {
                ducked = false
                player.setMasterLevel(1f)
            }
        }
    }

    private fun onFocusChange(change: JamFocusPolicy.Change) {
        val decision = JamFocusPolicy.onChange(change, _ui.value.playing, resumeOnGain, callActive.value)
        resumeOnGain = decision.resumeOnGain
        apply(decision.action)
        // A permanent loss gives focus back; a transient one keeps the request to be told when it returns.
        if (decision.action == JamFocusPolicy.Action.Pause) focus.release()
    }

    // --- the mix, locally ---

    fun toggleMute(trackId: String) {
        _ui.update { it.copy(muted = if (trackId in it.muted) it.muted - trackId else it.muted + trackId) }
        applyLevels()
    }

    fun toggleSolo(trackId: String) {
        _ui.update { it.copy(soloed = if (trackId in it.soloed) it.soloed - trackId else it.soloed + trackId) }
        applyLevels()
    }

    fun setVolume(trackId: String, volume: Float) {
        _ui.update { it.copy(volumes = it.volumes + (trackId to volume.coerceIn(0f, 1f))) }
        applyLevels()
    }

    /** Hear this competing take in place of the mix's take(s) of its instrument; [stopAudition] puts the mix back. */
    fun audition(track: JamTrack) {
        _ui.update { it.copy(auditioning = it.auditioning + (track.instrument to track.id)) }
        syncStems()
    }

    fun stopAudition(instrument: JamInstrument) {
        // Only this instrument's wish goes: another take that is still loading keeps its own.
        _ui.update {
            it.copy(
                auditioning = it.auditioning - instrument,
                listenPending = JamListen.stopped(it.listenPending, instrument, ::instrumentOf),
            )
        }
        syncStems()
    }

    /** A take asked to be heard before the song's own read held it: heard as soon as the read lands. */
    private var listenAfterLoad: String? = null

    /** "Ouvir com a banda": hear this take in place of the mix's of its instrument, and play as soon as it can. */
    fun listen(track: JamTrack) {
        if (_ui.value.state?.tracks?.none { it.id == track.id } != false) {
            // The frame is behind the notice: read the song again and hear the take when it is there.
            listenAfterLoad = track.id
            load()
            return
        }
        // Refused up front when it cannot play (a call is live): nothing is auditioned, and the button never says it is
        // playing something that is not.
        if (!_ui.value.playing && !JamFocusPolicy.mayStart(callActive.value)) {
            notice(JamNotice.CallLive)
            return
        }
        audition(track)
        _ui.update { it.copy(listenPending = JamListen.wish(it.listenPending, track.id, track.instrument, ::instrumentOf)) }
        // Decoded already (heard before, or the loader was quick): starts now. Otherwise it waits for ITS file.
        resolveListens()
    }

    // --- writes ---

    /** Vote or take the vote back. Optimistic, settled by the answer, undone by a failure. */
    fun toggleVote(track: JamTrack) {
        val state = _ui.value.state ?: return
        if (track.id in _ui.value.busy) return
        val voted = track.id in state.viewer.votedTrackIds
        val optimistic = state.apply(
            JamVoteResponse(track.id, state.song.id, (track.voteCount + if (voted) -1 else 1).coerceAtLeast(0), !voted),
        )
        _ui.update { it.copy(state = optimistic, busy = it.busy + track.id) }
        viewModelScope.launch {
            try {
                val answer = backend.vote(track.id, voted = !voted)
                _ui.update { ui -> ui.copy(state = ui.state?.apply(answer)) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                _ui.update { ui ->
                    ui.copy(
                        state = ui.state?.apply(JamVoteResponse(track.id, state.song.id, track.voteCount, voted)),
                        notice = JamNotice.VoteFailed,
                    )
                }
            } finally {
                _ui.update { it.copy(busy = it.busy - track.id) }
            }
        }
    }

    fun setInMix(track: JamTrack, inMix: Boolean) {
        val state = _ui.value.state ?: return
        if (!JamPermissions.canSetMix(state.viewer) || track.id in _ui.value.busy) return
        _ui.update { it.copy(busy = it.busy + track.id) }
        viewModelScope.launch {
            try {
                val answer = backend.setInMix(track.id, inMix)
                // The frame will say the same; applying the answer now makes the switch feel instant and is idempotent.
                // But not when something newer already landed (another moderator, a frame that outran this answer).
                val now = _ui.value.state
                if (now == null || now.accepts(answer.song)) {
                    onFrame(JamFrame.TrackUpdated(channelId, answer.song, answer.track))
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                notice(JamNotice.MixFailed)
            } finally {
                _ui.update { it.copy(busy = it.busy - track.id) }
            }
        }
    }

    fun deleteTrack(track: JamTrack) {
        val state = _ui.value.state ?: return
        viewModelScope.launch {
            try {
                backend.deleteTrack(track.id)
                // 204 carries no summary: the same frame the room gets says it, so reuse the song's with a count down.
                onFrame(
                    JamFrame.TrackDeleted(
                        channelId,
                        state.song.copy(trackCount = (state.song.trackCount - 1).coerceAtLeast(0)),
                        track.id,
                    ),
                )
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                notice(JamNotice.DeleteFailed)
            }
        }
    }

    fun deleteSong() {
        viewModelScope.launch {
            try {
                backend.deleteSong(songId)
                stopEverything()
                _ui.update { it.copy(phase = JamSongUi.Phase.Gone) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                notice(JamNotice.DeleteFailed)
            }
        }
    }

    // --- editing the song ---

    /** The answer to a write on the song is the song as it now is: applied like the frame the room is getting, unless something newer already landed. */
    private fun applySongAnswer(song: JamSongSummary) {
        val now = _ui.value.state ?: return
        if (now.accepts(song)) onFrame(JamFrame.SongUpdated(channelId, song))
    }

    /** What this person may do, read again (a 403 says it changed): only the viewer part is taken, the engine is left alone. */
    private fun refreshPermissions() {
        viewModelScope.launch {
            try {
                val detail = backend.song(songId)
                _ui.update { ui -> ui.copy(state = ui.state?.copy(viewer = detail.viewer)) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // The next read says the same thing.
            }
        }
    }

    /** The edit sheet's logic: title, artist and cover, with the state that survives a rotation. */
    val editor = JamSongEditor(backend, viewModelScope, songId, ::applySongAnswer, ::refreshPermissions)

    // --- the song's public state ---

    private val _publication = MutableStateFlow<JamPublication?>(null)

    /**
     * What `GET /api/jam-songs/:id/public` said to this person (null for anybody who is not the starter or a participant,
     * and until it is read). The share button needs its `status` (a public page exists only for `live`) and the waiting
     * block its `autoAcceptOutside`.
     */
    val publication: StateFlow<JamPublication?> = _publication.asStateFlow()

    /** Read it (again). Best effort: a read that fails leaves what was known, and the next screen event asks again. */
    fun readPublication() {
        viewModelScope.launch {
            try {
                _publication.value = backend.publication(songId)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Nothing is lost: the share button falls back to the song's own link, the block to the manual hint.
            }
        }
    }

    // --- answering the parts that wait for the starter ---

    /** Accept (with an undo for a few seconds) or decline the parts people outside sent: `JamRequests`. */
    val requests = JamRequests(
        backend = backend,
        scope = viewModelScope,
        channelId = channelId,
        song = { _ui.value.state?.song },
        apply = ::onFrame,
        accepts = { answer -> _ui.value.state?.accepts(answer) != false },
        endAudition = { track -> if (_ui.value.auditioning[track.instrument] == track.id) stopAudition(track.instrument) },
        permissionsChanged = ::refreshPermissions,
        hook = requestsHook,
    )

    // --- adjusting a take ---

    private var previewJob: Job? = null

    private fun storedTrack(id: String): JamTrack? = _ui.value.state?.tracks?.firstOrNull { it.id == id }

    /**
     * Open the adjust editor on one of the viewer's own takes. A take that is not in the mix is heard by listening to it
     * (the same local audition the row offers), so what is being adjusted can be heard.
     */
    fun startAdjust(track: JamTrack) {
        val stored = storedTrack(track.id) ?: return
        if (stored.authorId != backend.viewerId) return
        _ui.update { it.copy(adjust = JamAdjusting.open(stored)) }
        // A take that is not playing right now (out of the mix, or in it but replaced by a competing take that is being
        // listened to) has no lane to open under, so it is brought on: the mix's own take by going back to the mix,
        // a competing one by listening to it.
        val playing = JamMixRules.activeTracks(_ui.value.state?.tracks.orEmpty(), _ui.value.auditioning).any { it.id == stored.id }
        if (!playing) {
            if (stored.inMix) stopAudition(stored.instrument) else audition(stored)
        }
    }

    private fun edit(change: (JamTrack, TakeEdits) -> TakeEdits) {
        val adjust = _ui.value.adjust ?: return
        val stored = storedTrack(adjust.trackId) ?: return
        if (adjust.saving) return
        val edits = change(stored, adjust.edits)
        if (edits == adjust.edits) return
        _ui.update { it.copy(adjust = JamAdjusting.edit(adjust, edits)) }
        // A gain is a level and is heard at once; a trim or a nudge moves a stem, which re-places the mix a moment later
        // (a drag asks sixty times a second, and each re-placement restarts the buffer).
        if (edits.gain != adjust.edits.gain) applyLevels()
        if (edits.nudgeMs != adjust.edits.nudgeMs || edits.trimStartMs != adjust.edits.trimStartMs || edits.trimEndMs != adjust.edits.trimEndMs) {
            schedulePreview()
        }
    }

    fun adjustTrimStart(ms: Double) = edit { track, edits -> JamTrackEdit.withTrimStart(track, edits, ms) }
    fun adjustTrimEnd(ms: Double) = edit { track, edits -> JamTrackEdit.withTrimEnd(track, edits, ms) }
    fun adjustNudge(ms: Double) = edit { _, edits -> JamTrackEdit.withNudge(edits, ms) }
    fun adjustGainPercent(percent: Int) = edit { _, edits -> JamTrackEdit.withGain(edits, JamTrackEdit.gainOfPercent(percent)) }

    /** Back to what is stored. */
    fun adjustReset() {
        val adjust = _ui.value.adjust ?: return
        val stored = storedTrack(adjust.trackId) ?: return
        _ui.update { it.copy(adjust = JamAdjusting.reset(adjust, stored)) }
        applyLevels()
        schedulePreview()
    }

    /** Close the editor. Anything unsaved is dropped, and the engine plays what is stored again. */
    fun adjustClose() {
        if (_ui.value.adjust == null) return
        _ui.update { it.copy(adjust = null) }
        previewJob?.cancel()
        previewJob = null
        rebuild()
        refreshVideo()
    }

    /** "Salvar": only what changed goes up, and the answer is applied like the frame the room gets. */
    fun adjustSave() {
        val adjust = _ui.value.adjust ?: return
        val stored = storedTrack(adjust.trackId) ?: return
        if (adjust.saving) return
        val patch = JamTrackEdit.patchFor(stored, adjust.edits)
        if (patch.isEmpty) {
            adjustClose()
            return
        }
        _ui.update { it.copy(adjust = JamAdjusting.saving(adjust)) }
        viewModelScope.launch {
            try {
                val answer = backend.updateTrack(adjust.trackId, UpdateJamTrackRequest.of(patch))
                // The editor closes first: what the engine plays IS what is stored now, so closing restores nothing.
                // Only this track's own editor: another take's editor opened while this save was out is not this answer's to close.
                _ui.update { if (it.adjust?.trackId == adjust.trackId) it.copy(adjust = null) else it }
                val now = _ui.value.state
                if (now == null || now.accepts(answer.song)) onFrame(JamFrame.TrackUpdated(channelId, answer.song, answer.track))
                rebuild()
                refreshVideo()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val failure = jamWriteFailureOf(e)
                // Frames that came while the save was out were not applied to the editor: it is reconciled now, so the
                // next try cannot send an old edit over a newer stored value.
                _ui.update { ui ->
                    if (ui.adjust?.trackId != adjust.trackId) ui else ui.copy(adjust = JamAdjusting.failed(ui.adjust, failure)).reconciled()
                }
                if (failure == JamWriteFailure.Denied) refreshPermissions()
            }
        }
    }

    private fun schedulePreview() {
        if (previewJob?.isActive == true) return
        previewJob = viewModelScope.launch {
            delay(PREVIEW_MS)
            previewJob = null
            rebuild()
            refreshVideo()
        }
    }

    private fun refreshVideo() {
        val ui = _ui.value
        video.load(JamMixRules.activeTracks(ui.liveTracks, ui.auditioning).filter { it.hasVideo })
        video.park(ui.originMs + positionMs)
    }

    // --- recording ---

    /**
     * What the studio needs to record over this song: the in-mix stems as they are already decoded here (the studio never
     * downloads or decodes anything, and never closes them), who may add what, and the instruments the song asks for.
     * Null while the band is still being prepared: the record button waits for it, because a take recorded over a band
     * that is not all there would be placed against a mix the person never heard.
     */
    fun studioLaunch(): JamStudioLaunch? {
        val ui = _ui.value
        val state = ui.state ?: return null
        val inMix = JamMixRules.activeTracks(state.tracks, emptyMap())
        if (inMix.any { results[it.id] == null }) return null
        val backing = inMix.mapNotNull { track ->
            (results[track.id] as? JamStemLoader.Result.Ready)?.let { BackingStem(track, it.pcm, it.frames) }
        }
        val addable = state.viewer.addableInstruments
        if (addable.isEmpty()) return null
        // Nothing of the song keeps playing under the studio: it owns the speaker while it is open, and an unsaved adjustment is not carried into it.
        if (ui.adjust != null) adjustClose()
        if (ui.playing) pause()
        return JamStudioLaunch(
            channelId = channelId,
            songId = songId,
            songTitle = state.song.title,
            draft = null,
            backing = backing,
            addable = addable,
            wanted = JamRecordRules.wanted(state.song),
            initialInstrument = JamRecordRules.firstChoice(addable, state.song),
        )
    }

    // --- housekeeping ---

    private fun notice(value: JamNotice) = _ui.update { it.copy(notice = value) }

    fun dismissNotice() = _ui.update { it.copy(notice = null) }

    private fun stopEverything() {
        player.pause()
        video.pause()
        _ui.update { it.copy(playing = false) }
        focus.release()
    }

    /**
     * Frees everything that holds a codec, a file or the speaker. Called when
     * the song screen goes away (the wall stays; the view model outlives the
     * screen inside its navigation entry, so this cannot wait for [onCleared]).
     * Safe to call twice.
     */
    fun releaseMedia() {
        // Nothing may start again on a released engine: stop listening for frames and finish what was in flight.
        viewModelScope.coroutineContext[kotlinx.coroutines.Job]?.children?.forEach { it.cancel() }
        focus.release()
        player.release()
        video.release()
        loader.close()
    }

    override fun onCleared() = releaseMedia()

    companion object {
        /** The video is checked against the audio clock this often. */
        const val VIDEO_SYNC_NANOS = 250_000_000L

        /** A drag on a trim or a nudge re-places the mix at most this often. */
        const val PREVIEW_MS = 60L

        fun factory(
            session: SessionStore,
            context: Context,
            callActive: StateFlow<Boolean>,
            songId: String,
            channelId: String,
        ) = object : ViewModelProvider.Factory {
            @Suppress("UNCHECKED_CAST")
            override fun <T : ViewModel> create(modelClass: Class<T>): T = JamSongViewModel(
                backend = SessionJamBackend(session),
                context = context,
                http = session.http,
                songId = songId,
                channelId = channelId,
                callActive = callActive,
                requestsHook = JamNoticeStore.of(session).asRequestsHook(),
            ) as T
        }
    }
}
