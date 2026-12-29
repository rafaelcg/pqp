package gg.pqp.app.core

import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import okhttp3.OkHttpClient
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test

/** Opening the app while a reconnect is waiting on its timer. */
class ForegroundRetryTest {

    private val server = MockWebServer()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val attempts = AtomicInteger()

    /** 0 accepts; anything else is the close code each connection gets. */
    @Volatile private var closeWith = 1011

    private lateinit var client: RealtimeClient

    @Before
    fun start() {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                attempts.incrementAndGet()
                val code = closeWith
                return MockResponse.Builder().webSocketUpgrade(
                    object : WebSocketListener() {
                        override fun onMessage(webSocket: WebSocket, text: String) {
                            if (code == 0) webSocket.send("""{"type":"ready"}""") else webSocket.close(code, null)
                        }

                        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                            webSocket.close(1000, null)
                        }
                    },
                ).build()
            }
        }
        server.start()
        client = RealtimeClient(
            tokens = { "token" },
            scope = scope,
            http = OkHttpClient(),
            url = "ws://${server.hostName}:${server.port}/ws",
            backoff = { _, _ -> 60_000L },
        )
    }

    @After
    fun stop() {
        client.disconnect()
        scope.cancel()
        server.close()
    }

    /** Connect, be turned away, and be left waiting a minute. */
    private suspend fun waitingAfter(code: Int) {
        closeWith = code
        client.connect()
        withTimeout(5_000) { while (client.lastClose == null) delay(20) }
        delay(100)
        closeWith = 0
    }

    private suspend fun ready(within: Long) = withTimeout(within) { client.state.first { it == RealtimeState.Ready } }

    @Test
    fun `a waiting reconnect is tried at once, and only once however often the app is opened`() = runBlocking {
        waitingAfter(1011)
        repeat(5) { client.retryOnForeground() }
        ready(within = RealtimeClient.MIN_FOREGROUND_GAP_MS + 2_000)
        delay(500)
        assertEquals(2, attempts.get())
    }

    @Test
    fun `sockets are never opened closer together than the gap`() = runBlocking {
        waitingAfter(1011)
        val asked = System.nanoTime()
        client.retryOnForeground()
        ready(within = RealtimeClient.MIN_FOREGROUND_GAP_MS + 2_000)
        val waited = (System.nanoTime() - asked) / 1_000_000
        assert(waited >= RealtimeClient.MIN_FOREGROUND_GAP_MS - 1_000) { "came back after $waited ms" }
    }

    @Test
    fun `an open connection is left alone`() = runBlocking {
        closeWith = 0
        client.connect()
        ready(within = 5_000)
        client.retryOnForeground()
        delay(500)
        assertEquals(RealtimeState.Ready, client.state.value)
        assertEquals(1, attempts.get())
    }

    @Test
    fun `a server that said to slow down is not hurried`() = runBlocking {
        waitingAfter(RealtimeClient.CLOSE_RATE_LIMITED)
        delay(RealtimeClient.MIN_FOREGROUND_GAP_MS)
        client.retryOnForeground()
        delay(500)
        assertEquals(1, attempts.get())
    }

    @Test
    fun `signed out, opening the app connects nothing`() = runBlocking {
        client.retryOnForeground()
        delay(300)
        assertEquals(0, attempts.get())
    }
}
