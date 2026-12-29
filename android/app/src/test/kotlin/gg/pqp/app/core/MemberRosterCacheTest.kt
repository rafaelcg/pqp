package gg.pqp.app.core

import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MemberRosterCacheTest {

    private class Server {
        var reads = 0
        var statusReads = 0
        var members = listOf(member("ana", "Ana"), member("bob", "Bob", nickname = "Bobby"))
        var token = "t1"
        var failure: Throwable? = null
        var hold: CompletableDeferred<Unit>? = null
        var now = 1_000_000L

        fun cache(scope: TestScope) = MemberRosterCache(
            scope,
            read = {
                reads += 1
                val answer = MembersResponse(members, token)
                hold?.await()
                failure?.let { throw it }
                answer
            },
            readStatus = {
                statusReads += 1
                failure?.let { throw it }
                MembersStatusResponse(token, members.size)
            },
            clock = { now },
        )

        fun big() {
            members = (1..200).map { member("u$it", "User $it") }
        }
    }

    private fun MemberRosterCache.names(server: String = "s") =
        rosters.value[server]?.map { it.nickname ?: it.displayName }

    @Test
    fun `a fresh list is not read again`() = runTest {
        val server = Server()
        val cache = server.cache(this)
        cache.refresh("s")
        server.now += MemberRosterCache.FRESH_MS - 1
        cache.refresh("s")
        assertEquals(1, server.reads)
        assertEquals(listOf("Ana", "Bobby"), cache.names())
    }

    @Test
    fun `a stale small list is read whole, so a new nickname shows`() = runTest {
        val server = Server()
        val cache = server.cache(this)
        cache.refresh("s")
        server.members = listOf(member("ana", "Ana", nickname = "Aninha"))
        server.now += MemberRosterCache.FRESH_MS
        cache.refresh("s")
        assertEquals(2, server.reads)
        assertEquals(0, server.statusReads)
        assertEquals(listOf("Aninha"), cache.names())
    }

    @Test
    fun `a stale big list asks for the token, and reads whole only when it moved or grew old`() = runTest {
        val server = Server().apply { big() }
        val cache = server.cache(this)
        cache.refresh("s")
        server.now += MemberRosterCache.FRESH_MS
        cache.refresh("s")
        assertEquals(1, server.reads)
        assertEquals(1, server.statusReads)

        server.token = "t2"
        server.now += MemberRosterCache.FRESH_MS
        cache.refresh("s")
        assertEquals(2, server.reads)

        server.now += MemberRosterCache.MAX_AGE_MS
        cache.refresh("s")
        assertEquals(3, server.reads)
        assertEquals(2, server.statusReads)
    }

    @Test
    fun `a permissions change reads again at once`() = runTest {
        val server = Server()
        val cache = server.cache(this)
        cache.refresh("s")
        cache.invalidate("s")
        cache.refresh("s")
        assertEquals(2, server.reads)
    }

    @Test
    fun `a change that lands while the read is in the air is not lost`() = runTest {
        val server = Server()
        val cache = server.cache(this)
        server.hold = CompletableDeferred()
        val first = launch(start = CoroutineStart.UNDISPATCHED) { cache.refresh("s") }
        cache.invalidate("s")
        server.hold!!.complete(Unit)
        first.join()
        cache.refresh("s")
        assertEquals(2, server.reads)
    }

    @Test
    fun `a profile update renames in place and keeps the nickname`() = runTest {
        val server = Server()
        val cache = server.cache(this)
        cache.refresh("s")
        cache.onProfile("bob", "Robert", "robert", "/a.png")
        val bob = cache.rosters.value.getValue("s").single { it.id == "bob" }
        assertEquals("Robert", bob.displayName)
        assertEquals("Bobby", bob.nickname)
        assertEquals("/a.png", bob.avatarUrl)
    }

    @Test
    fun `an unknown or renamed writer marks the list once, not on every message`() = runTest {
        val server = Server()
        val cache = server.cache(this)
        cache.refresh("s")
        server.now += MemberRosterCache.NOTICE_FLOOR_MS
        assertFalse(cache.noticeAuthor("s", "ana", "Ana"))
        assertFalse(cache.noticeAuthor("s", "bob", "Bobby"))
        assertFalse(cache.noticeAuthor("s", "ana", null))
        assertTrue(cache.noticeAuthor("s", "bob", "Bobo"))
        assertTrue(cache.noticeAuthor("s", "cleo", "Cleo"))
        cache.refresh("s")
        assertEquals(2, server.reads)
        // Still not there after the read: somebody who left is not asked about again.
        server.now += MemberRosterCache.NOTICE_FLOOR_MS
        assertFalse(cache.noticeAuthor("s", "cleo", "Cleo"))
    }

    @Test
    fun `a just read list is not read again for a writer it does not know`() = runTest {
        val server = Server()
        val cache = server.cache(this)
        cache.refresh("s")
        assertFalse(cache.noticeAuthor("s", "cleo", "Cleo"))
        server.now += MemberRosterCache.NOTICE_FLOOR_MS
        assertTrue(cache.noticeAuthor("s", "cleo", "Cleo"))
    }

    @Test
    fun `in a very large server an unknown writer waits for the list to grow old`() = runTest {
        val server = Server()
        server.members = (1..MemberRosterCache.HUGE_MIN_MEMBERS + 1).map { member("u$it", "User $it") }
        val cache = server.cache(this)
        cache.refresh("s")
        server.now += MemberRosterCache.MAX_AGE_MS - 1
        assertFalse(cache.noticeAuthor("s", "cleo", "Cleo"))
        server.now += 1
        assertTrue(cache.noticeAuthor("s", "cleo", "Cleo"))
        assertFalse(cache.noticeAuthor("s", "cleo", "Cleo"))
    }

    @Test
    fun `lost access drops the list, a dropped connection keeps it`() = runTest {
        val server = Server()
        val cache = server.cache(this)
        cache.refresh("s")
        server.now += MemberRosterCache.FRESH_MS
        server.failure = IOException("gone")
        cache.refresh("s")
        assertEquals(listOf("Ana", "Bobby"), cache.names())
        server.failure = ApiException(403, "no")
        cache.refresh("s")
        assertNull(cache.names())
    }

    @Test
    fun `clearing empties the lists and a read begun before it never lands`() = runTest {
        val server = Server()
        val cache = server.cache(this)
        cache.refresh("s")
        server.hold = CompletableDeferred()
        val late = launch(start = CoroutineStart.UNDISPATCHED) { cache.refresh("other") }
        cache.clear()
        server.hold!!.complete(Unit)
        late.join()
        assertTrue(cache.rosters.value.isEmpty())
    }

    @Test
    fun `only the last few servers are kept`() = runTest {
        val cache = Server().cache(this)
        (1..MemberRosterCache.SERVERS_KEPT + 2).forEach { cache.refresh("s$it") }
        assertEquals(MemberRosterCache.SERVERS_KEPT, cache.rosters.value.size)
        assertNull(cache.rosters.value["s1"])
    }

    private companion object {
        fun member(id: String, name: String, nickname: String? = null) =
            ServerMember(id = id, displayName = name, username = id, nickname = nickname)
    }
}
