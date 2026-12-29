package gg.pqp.app.ui.screens

import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.viewModelScope
import gg.pqp.app.core.RealtimeState
import gg.pqp.app.core.SessionPhase
import gg.pqp.app.core.SessionStore
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test

/**
 * A message written on a connection that then turns out to be dead. Run over a
 * real socket, so "it left the phone" means what it means on one.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class ChatResendTest {

    /** One frame the server received, and on which connection. */
    private class Received(val socket: WebSocket, val connection: Int, val frame: JsonObject) {
        val type = frame.text("type")
        val body get() = frame.text("body")
        val nonce get() = frame.text("nonce")
    }

    private val received = LinkedBlockingQueue<Received>()
    private var connections = 0
    private val server = MockWebServer()
    private val main = java.util.concurrent.Executors.newSingleThreadExecutor().asCoroutineDispatcher()

    // One thread for the session too, as in the app (`Main.immediate`).
    private val scope = CoroutineScope(SupervisorJob() + main)

    private val http = OkHttpClient.Builder().addInterceptor { chain ->
        val request = chain.request()
        val path = request.url.encodedPath
        if (path == "/ws") {
            chain.proceed(
                request.newBuilder()
                    .url(request.url.newBuilder().host(server.hostName).port(server.port).build())
                    .build(),
            )
        } else {
            val body = when {
                path == "/api/me" -> """{"id":"me","displayName":"Me","ageGate":"passed"}"""
                path.endsWith("/messages") -> """{"messages":[],"hasMore":false}"""
                else -> "{}"
            }
            Response.Builder()
                .request(request)
                .protocol(Protocol.HTTP_1_1)
                .code(200)
                .message("OK")
                .body(body.toResponseBody("application/json".toMediaType()))
                .build()
        }
    }.build()

    private lateinit var session: SessionStore

    @Before
    fun start() {
        Dispatchers.setMain(main)
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val connection = synchronized(this) { ++connections }
                return MockResponse.Builder().webSocketUpgrade(
                    object : WebSocketListener() {
                        override fun onMessage(webSocket: WebSocket, text: String) {
                            val frame = Json.parseToJsonElement(text).jsonObject
                            if (frame.text("type") == "auth") webSocket.send("""{"type":"ready"}""")
                            received.add(Received(webSocket, connection, frame))
                        }

                        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                            webSocket.close(1000, null)
                        }
                    },
                ).build()
            }
        }
        server.start()
        session = SessionStore(scope, http)
        session.restore()
        runBlocking {
            withTimeout(5_000) { session.phase.first { it is SessionPhase.Ready } }
            withTimeout(5_000) { session.realtime.state.first { it == RealtimeState.Ready } }
        }
    }

    @After
    fun stop() {
        // Everything that can resume on Main has to have finished before it is
        // taken away, or the leftover is reported against whichever test runs
        // next.
        runBlocking(main) { store.clear() }
        session.realtime.disconnect()
        scope.cancel()
        runBlocking { withTimeout(5_000) { (models + scope.coroutineContext.job).joinAll() } }
        server.close()
        Dispatchers.resetMain()
        main.close()
    }

    private val store = ViewModelStore()
    private val models = mutableListOf<Job>()

    private fun open(): ChatViewModel {
        val model = ViewModelProvider(store, ChatViewModel.factory(session, "c"))[ChatViewModel::class.java]
        models += model.viewModelScope.coroutineContext.job
        runBlocking { withTimeout(5_000) { model.state.first { !it.loading } } }
        return model
    }

    private fun ChatViewModel.say(body: String) = runBlocking(main) { send(body, null) }

    /** The next `message-create` to arrive, or null if none does. */
    private fun nextCreate(seconds: Long = 8): Received? {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(seconds)
        while (true) {
            val next = received.poll(deadline - System.nanoTime(), TimeUnit.NANOSECONDS) ?: return null
            if (next.type == "message-create") return next
        }
    }

    private fun Received.confirm(id: String) = socket.send(
        """{"type":"message-broadcast","nonce":"$nonce","message":{"id":"$id","channelId":"c",""" +
            """"authorId":"me","authorName":"Me","body":"$body","createdAt":"2026-01-01T00:00:00.000Z"}}""",
    )

    private fun Received.refuse(reason: String) =
        socket.send("""{"type":"message-rejected","channelId":"c","reason":"$reason","nonce":"$nonce"}""")

    private fun drop(connection: Received) = connection.socket.close(1001, null)

    private fun ChatViewModel.await(predicate: (ChatState) -> Boolean): ChatState = runBlocking {
        try {
            withTimeout(5_000) { state.first(predicate) }
        } catch (e: Exception) {
            throw AssertionError("rows=${state.value.messages.map { it.id to it.body }}")
        }
    }

    @Test
    fun `messages lost with the connection are sent again, once each and in order`() {
        val model = open()
        model.say("one")
        val lost = nextCreate()!!
        model.say("two")
        model.say("three")
        drop(lost)

        val sent = mutableListOf<Received>()
        repeat(3) { index ->
            val next = nextCreate() ?: throw AssertionError("only $index of 3 were sent again")
            sent += next
            next.confirm("s$index")
        }
        assertEquals(listOf("one", "two", "three"), sent.map { it.body })
        assertEquals(lost.nonce, sent.first().nonce)
        assertEquals(true, sent.all { it.connection == 2 })

        val rows = model.await { state -> state.messages.map { it.id } == listOf("s0", "s1", "s2") }
        assertEquals(listOf("one", "two", "three"), rows.messages.map { it.body })
        assertNull(nextCreate(2))
    }

    @Test
    fun `a message the server refused is not sent again`() {
        val model = open()
        model.say("nope")
        val first = nextCreate()!!
        first.refuse("cannot-send")
        model.await { it.restoredDraft == "nope" && it.messages.isEmpty() }
        drop(first)
        assertNull(nextCreate(4))
    }

    @Test
    fun `leaving the channel does not strand what is unsent`() {
        val model = open()
        model.say("bye")
        val lost = nextCreate()!!
        runBlocking(main) { store.clear() }
        drop(lost)

        val again = nextCreate() ?: throw AssertionError("not sent again")
        assertEquals(lost.nonce, again.nonce)
        again.confirm("s1")
        // The server subscribes a socket that posts, and nobody here is watching.
        val after = generateSequence { received.poll(5, TimeUnit.SECONDS) }.firstOrNull { it.type == "leave-channel" }
        assertEquals("leave-channel", after?.type)
    }

    @Test
    fun `signing out drops what is unsent`() {
        val model = open()
        model.say("mine")
        val lost = nextCreate()!!
        runBlocking(main) { session.signOut() }
        runBlocking { withTimeout(5_000) { session.phase.first { it is SessionPhase.SignedOut } } }
        drop(lost)
        runBlocking(main) { session.restore() }
        assertNull(nextCreate(4))
    }

    private companion object {
        fun JsonObject.text(key: String): String? = this[key]?.jsonPrimitive?.content
    }
}
