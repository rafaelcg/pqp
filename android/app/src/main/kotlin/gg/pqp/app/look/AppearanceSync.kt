package gg.pqp.app.look

import android.content.Context
import gg.pqp.app.core.ApiClient
import gg.pqp.app.core.PqpJson
import gg.pqp.app.core.SessionPhase
import gg.pqp.app.core.SessionStore
import gg.pqp.app.ui.theme.AppLook
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.JsonTransformingSerializer
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/**
 * `preferences.appearance`, read so that nothing in it can fail `/api/me`.
 * Any string is kept as it is; anything that is not a string reads as "".
 * This is a colour choice riding on the call that signs somebody in.
 */
object LenientAppearance : JsonTransformingSerializer<String>(String.serializer() as KSerializer<String>) {
    override fun transformDeserialize(element: JsonElement): JsonElement =
        if (element is JsonPrimitive && element.isString) element else JsonPrimitive("")
}

/** What an account holds: whose it is, and the look stored on it. */
data class HeldAppearance(val account: String, val appearance: String?)

/**
 * Keeps the look this phone paints in step with the one on the account.
 *
 * The server sends no frame when a preference changes, so a look picked on the
 * web reaches the phone when the app comes to the front ([refresh]). A pick
 * made here ([choose]) shows at once and is written after, in the order it was
 * tapped; if the newest write fails the look goes back to what the server has.
 *
 * The parts that touch Android and the network are passed in, so the rules
 * are pinned by a JVM test.
 */
class AppearanceSync(
    private val held: () -> HeldAppearance?,
    private val show: (String?) -> Unit,
    private val read: suspend (account: String) -> HeldAppearance?,
    private val write: suspend (account: String, appearance: String) -> Unit,
    private val memory: LookMemory,
    private val now: () -> Long,
) {
    private val writes = Mutex()
    private var newest = 0
    private var inFlight = 0
    private var confirmedFor: String? = null
    private var confirmed: String? = null
    private var lastRead: Pair<String, Long>? = null

    /** Reads the account again, at most every [READ_EVERY_MS], and adopts its look. */
    suspend fun refresh() {
        val account = held()?.account ?: return
        lastRead?.let { (who, at) -> if (who == account && now() - at < READ_EVERY_MS) return }
        if (inFlight > 0) return
        val ticket = newest
        lastRead = account to now()
        val fresh = try {
            read(account)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            lastRead = null
            return
        } ?: return
        // Somebody else signed in, or a pick was made here, while it was read.
        val current = held() ?: return
        if (fresh.account != account || current.account != account || ticket != newest) return
        if (fresh.appearance != current.appearance) show(fresh.appearance)
    }

    /**
     * Keeps the look this account had while it is not the new one, so leaving
     * the new look can give it back even when it was picked on the web.
     */
    fun note() {
        val now = held() ?: return
        if (AppLook.of(now.appearance) == AppLook.Classic) memory.setPrevious(now.account, now.appearance)
    }

    /** Picks [look] for the account. True when it stuck, or a newer pick replaced it. */
    suspend fun choose(look: AppLook): Boolean {
        val before = held() ?: return true
        if (AppLook.of(before.appearance) == look) return true
        val account = before.account
        if (inFlight == 0 || confirmedFor != account) {
            confirmedFor = account
            confirmed = before.appearance
        }
        val value = when (look) {
            AppLook.Pqp -> {
                note()
                AppLook.PQP_VALUE
            }
            // The web has more looks than this app. Leaving the new one gives
            // back the one this account had; the default only when this phone
            // never saw the account without the new look.
            AppLook.Classic -> memory.previous(account) ?: DEFAULT_APPEARANCE
        }
        val ticket = ++newest
        inFlight++
        show(value)
        try {
            return writes.withLock {
                if (held()?.account != account) return@withLock true
                try {
                    write(account, value)
                    if (confirmedFor == account) confirmed = value
                    true
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    if (ticket != newest) return@withLock true
                    if (held()?.account == account && confirmedFor == account) show(confirmed)
                    false
                }
            }
        } finally {
            inFlight--
        }
    }

    companion object {
        const val READ_EVERY_MS = 30_000L

        /** The web's own default look (`APPEARANCE_PREFERENCES`). */
        const val DEFAULT_APPEARANCE = "signal"
    }
}

/** What this phone remembers about looks. Never the source of truth. */
interface LookMemory {
    /** The look last painted for whoever is signed in, for the frames before `/api/me` answers. */
    var lastLook: AppLook

    fun previous(account: String): String?
    fun setPrevious(account: String, appearance: String?)
}

class PrefsLookMemory(context: Context) : LookMemory {
    private val prefs = context.applicationContext.getSharedPreferences("pqp.look", Context.MODE_PRIVATE)

    override var lastLook: AppLook
        get() = AppLook.of(prefs.getString("last", null))
        set(value) = prefs.edit().run {
            if (value == AppLook.Pqp) putString("last", AppLook.PQP_VALUE) else remove("last")
            apply()
        }

    override fun previous(account: String): String? =
        prefs.getString("previous.$account", null)?.takeIf { it.isNotBlank() }

    override fun setPrevious(account: String, appearance: String?) {
        prefs.edit().putString("previous.$account", appearance?.takeIf { it.isNotBlank() }).apply()
    }
}

/**
 * The look to paint in each phase. Before the account has answered it is the
 * one from last time, so a cold start does not flash the other look; with
 * nobody signed in it is today's.
 */
fun lookFor(phase: SessionPhase, remembered: AppLook): AppLook = when (phase) {
    is SessionPhase.Ready -> AppLook.of(phase.me.preferences?.appearance)
    is SessionPhase.Launching, is SessionPhase.Failed -> remembered
    else -> AppLook.Classic
}

/** The app's one [AppearanceSync], over the real session. */
class AccountLook(private val session: SessionStore, val memory: LookMemory) {
    // Outlives the settings screen, so leaving it cannot cancel a write.
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    private val sync = AppearanceSync(
        held = {
            (session.phase.value as? SessionPhase.Ready)?.me?.let { HeldAppearance(it.id, it.preferences?.appearance) }
        },
        show = { value -> session.updatePreferences { it.copy(appearance = value) } },
        read = { account ->
            session.apiFor(account)?.me()?.let { HeldAppearance(it.id, it.preferences?.appearance) }
        },
        write = { account, value ->
            (session.apiFor(account) ?: error("signed out")).setAppearance(value)
        },
        memory = memory,
        now = android.os.SystemClock::elapsedRealtime,
    )

    /** The session's preferences changed: see [AppearanceSync.note]. */
    fun note() = sync.note()

    fun refresh() {
        scope.launch { sync.refresh() }
    }

    fun choose(look: AppLook, onFailed: () -> Unit) {
        scope.launch { if (!sync.choose(look)) onFailed() }
    }
}

@Serializable
private data class AppearancePatch(val appearance: String)

/** `PATCH /api/me/preferences` with this one key; the server merges it into the rest. */
suspend fun ApiClient.setAppearance(value: String) {
    val body = PqpJson.encodeToString(AppearancePatch.serializer(), AppearancePatch(value))
    execute(
        Request.Builder()
            .url(url("/api/me/preferences"))
            .patch(body.toRequestBody(ApiClient.JSON_MEDIA_TYPE)),
    ).close()
}
