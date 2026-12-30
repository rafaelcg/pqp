package gg.pqp.app.core

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.SerializationException
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import java.io.IOException
import java.util.concurrent.atomic.AtomicInteger

/** Opening the app with no connection: plain words, and in by itself when it is back. */
class LaunchUnreachableTest {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default.limitedParallelism(1))
    private val asked = AtomicInteger()

    /** What `/api/me` answers now; null is no connection. */
    @Volatile
    private var status: Int? = null

    private val http = OkHttpClient.Builder().addInterceptor { chain ->
        val path = chain.request().url.encodedPath
        if (path == "/ws") throw IOException("no socket in this test")
        if (path == "/api/me") asked.incrementAndGet()
        val code = status ?: throw IOException("unexpected end of stream on http://localhost:3001/...")
        val body = if (path == "/api/me") """{"id":"me","displayName":"Me","ageGate":"blocked"}""" else "{}"
        Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(code).message("x")
            .body((if (code == 200) body else "{}").toResponseBody("application/json".toMediaType())).build()
    }.build()

    private lateinit var store: SessionStore

    @Before
    fun start() {
        assumeTrue(Backend.authMode == AuthMode.DevBypass)
        store = SessionStore(scope, http)
    }

    @After
    fun stop() = scope.cancel()

    private suspend fun waitFor(what: (SessionPhase) -> Boolean) = withTimeout(8_000) { store.phase.first(what) }

    private val unreachable = SessionPhase.Failed("", unreachable = true)

    @Test
    fun `no connection says nothing technical, and the launch finishes by itself`() = runBlocking {
        store.restore()
        assertEquals(unreachable, waitFor { it is SessionPhase.Failed })
        scope.launch { store.keepAsking() }
        withTimeout(8_000) { while (asked.get() < 2) kotlinx.coroutines.delay(20) }
        assertEquals("the screen stays up while it asks", unreachable, store.phase.value)
        status = 200
        waitFor { it is SessionPhase.Blocked }
        Unit
    }

    @Test
    fun `a server that is down is the same`() = runBlocking {
        status = 502
        store.restore()
        assertEquals(unreachable, waitFor { it is SessionPhase.Failed })
        scope.launch { store.keepAsking() }
        status = 200
        waitFor { it is SessionPhase.Blocked }
        Unit
    }

    @Test
    fun `the network coming back asks at once`() = runBlocking {
        store.restore()
        waitFor { it is SessionPhase.Failed }
        scope.launch { store.keepAsking() }
        // Past the short waits, into one of about four seconds.
        withTimeout(8_000) { while (asked.get() < 3) kotlinx.coroutines.delay(20) }
        kotlinx.coroutines.delay(100)
        status = 200
        store.retryLaunch()
        assertTrue(withTimeoutOrNull(1_000) { store.phase.first { it is SessionPhase.Blocked } } != null)
    }

    @Test
    fun `Try again keeps the screen and comes in`() = runBlocking {
        store.restore()
        waitFor { it is SessionPhase.Failed }
        val seen = mutableListOf<SessionPhase>()
        val watching = scope.launch { store.phase.collect { seen += it } }
        status = 200
        store.restore()
        waitFor { it is SessionPhase.Blocked }
        watching.cancel()
        assertFalse("never a blank screen", SessionPhase.Launching in seen)
    }

    @Test
    fun `an answer that is not about the connection is not asked again`() = runBlocking {
        status = 404
        store.restore()
        val failed = waitFor { it is SessionPhase.Failed } as SessionPhase.Failed
        assertFalse(failed.unreachable)
        store.keepAsking()
        assertEquals(1, asked.get())
    }

    @Test
    fun `a refusal still means signed out`() = runBlocking {
        status = 401
        store.restore()
        assertEquals(SessionPhase.SignedOut, waitFor { it !is SessionPhase.Launching })
    }

    @Test
    fun `only the server's own answer has words of its own`() {
        assertEquals(unreachable, SessionStore.launchFailure(IOException("timeout")))
        assertEquals(unreachable, SessionStore.launchFailure(SerializationException("Unexpected JSON token at offset 0")))
        assertEquals(unreachable, SessionStore.launchFailure(ApiException(429, "Too many requests")))
        assertEquals(SessionPhase.Failed("Suspended"), SessionStore.launchFailure(ApiException(403, "Suspended")))
        assertEquals(SessionPhase.Failed(""), SessionStore.launchFailure(ApiException(404, null)))
        val timeout = runBlocking {
            runCatching { withTimeout(1) { kotlinx.coroutines.delay(1_000) } }.exceptionOrNull() as TimeoutCancellationException
        }
        assertEquals(unreachable, SessionStore.launchFailure(timeout))
    }
}
