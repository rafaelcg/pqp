package gg.pqp.app.core

import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Request
import okhttp3.Response
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * OkHttp holds the sixth request to a host until one of five answers. Opening a
 * channel from a notification makes about thirty, so the messages sat behind
 * reads nobody was looking at.
 */
class ApiClientConcurrencyTest {

    @Test
    fun `twelve requests to the API are on the wire at once`() {
        val arrived = CountDownLatch(12)
        val release = CountDownLatch(1)
        val threads = Executors.newCachedThreadPool()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.executor = threads
        server.createContext("/") { exchange ->
            arrived.countDown()
            release.await(10, TimeUnit.SECONDS)
            exchange.sendResponseHeaders(204, -1)
            exchange.close()
        }
        server.start()
        val http = ApiClient.defaultHttpClient()
        try {
            repeat(12) {
                val request = Request.Builder().url("http://127.0.0.1:${server.address.port}/$it").build()
                http.newCall(request).enqueue(object : Callback {
                    override fun onFailure(call: Call, e: java.io.IOException) = Unit
                    override fun onResponse(call: Call, response: Response) = response.close()
                })
            }
            assertTrue("requests were queued behind a per-host limit", arrived.await(5, TimeUnit.SECONDS))
        } finally {
            release.countDown()
            http.dispatcher.cancelAll()
            server.stop(0)
            threads.shutdownNow()
        }
    }
}
