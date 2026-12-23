package gg.pqp.app.look

import gg.pqp.app.core.MePreferences
import gg.pqp.app.core.PqpJson
import gg.pqp.app.core.SessionPhase
import gg.pqp.app.nudge.FunConfig
import gg.pqp.app.protocol.RepoSources
import gg.pqp.app.ui.theme.AppLook
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AppearanceSyncTest {

    private class Memory : LookMemory {
        override var lastLook = AppLook.Classic
        val previous = mutableMapOf<String, String?>()
        override fun previous(account: String) = previous[account]
        override fun setPrevious(account: String, appearance: String?) {
            previous[account] = appearance
        }
    }

    private class Phone(var held: HeldAppearance?) {
        val memory = Memory()
        val written = mutableListOf<String>()
        var clock = 0L
        var reads = 0
        var read: suspend (String) -> HeldAppearance? = { held }
        var write: suspend (String) -> Unit = {}
        val sync = AppearanceSync(
            held = { held },
            show = { value -> held = held?.copy(appearance = value) },
            read = { account -> reads++; read(account) },
            write = { _, value -> write(value); written += value },
            memory = memory,
            now = { clock },
        )
    }

    private fun preferences(json: String) =
        PqpJson.decodeFromString(MePreferences.serializer(), json)

    @Test
    fun `only pqp is the new look`() {
        assertEquals(AppLook.Pqp, AppLook.of("pqp"))
        listOf(null, "", "signal", "night", "retro", "PQP", "pqp2", "a-look-from-2028").forEach {
            assertEquals("$it", AppLook.Classic, AppLook.of(it))
        }
    }

    @Test
    fun `the server accepts both values this app writes`() {
        val enum = Regex("""APPEARANCE_PREFERENCES\s*=\s*\[([^\]]*)]""")
            .find(RepoSources.stripComments(RepoSources.read("packages/shared/src/api.ts")))!!
            .groupValues[1]
        assertTrue("\"${AppLook.PQP_VALUE}\"" in enum)
        assertTrue("\"${AppearanceSync.DEFAULT_APPEARANCE}\"" in enum)
    }

    @Test
    fun `no value of appearance can fail the account`() {
        assertEquals("pqp", preferences("""{"appearance":"pqp"}""").appearance)
        assertEquals("later", preferences("""{"appearance":"later"}""").appearance)
        assertNull(preferences("{}").appearance)
        assertNull(preferences("""{"appearance":null}""").appearance)
        listOf("7", "true", "{\"id\":\"pqp\"}", "[\"pqp\"]").forEach {
            val read = preferences("""{"appearance":$it,"allowNudges":false}""")
            assertEquals(it, AppLook.Classic, AppLook.of(read.appearance))
            assertEquals("the rest still reads", false, read.allowNudges)
        }
    }

    @Test
    fun `the offer is off unless the server says so`() {
        assertFalse(PqpJson.decodeFromString(FunConfig.serializer(), """{"nudge":true}""").pqpLook)
        assertTrue(PqpJson.decodeFromString(FunConfig.serializer(), """{"pqpLook":true}""").pqpLook)
    }

    @Test
    fun `the last look holds until the account answers, and nobody signed in is today's`() {
        assertEquals(AppLook.Pqp, lookFor(SessionPhase.Launching, AppLook.Pqp))
        assertEquals(AppLook.Pqp, lookFor(SessionPhase.Failed(""), AppLook.Pqp))
        assertEquals(AppLook.Classic, lookFor(SessionPhase.SignedOut, AppLook.Pqp))
    }

    @Test
    fun `a look picked on the web arrives, and the account is not asked again at once`() = runTest {
        val phone = Phone(HeldAppearance("a", "signal"))
        phone.read = { HeldAppearance("a", "pqp") }
        phone.sync.refresh()
        assertEquals("pqp", phone.held?.appearance)
        phone.sync.refresh()
        assertEquals(1, phone.reads)
        phone.clock += AppearanceSync.READ_EVERY_MS
        phone.sync.refresh()
        assertEquals(2, phone.reads)
    }

    @Test
    fun `a read that failed changes nothing and does not hold the next one back`() = runTest {
        val phone = Phone(HeldAppearance("a", "pqp"))
        phone.read = { error("offline") }
        phone.sync.refresh()
        phone.sync.refresh()
        assertEquals("pqp", phone.held?.appearance)
        assertEquals(2, phone.reads)
    }

    @Test
    fun `a read that began before a pick, or for another account, is dropped`() = runTest {
        val gate = CompletableDeferred<Unit>()
        val phone = Phone(HeldAppearance("a", "signal"))
        phone.read = { gate.await(); HeldAppearance("a", "signal") }
        val reading = async { phone.sync.refresh() }
        testScheduler.runCurrent()
        assertTrue(phone.sync.choose(AppLook.Pqp))
        gate.complete(Unit)
        reading.await()
        assertEquals("pqp", phone.held?.appearance)

        val other = Phone(HeldAppearance("a", "signal"))
        other.read = {
            other.held = HeldAppearance("b", "signal")
            HeldAppearance("a", "pqp")
        }
        other.sync.refresh()
        assertEquals(HeldAppearance("b", "signal"), other.held)
    }

    @Test
    fun `leaving the new look gives back the one the account had`() = runTest {
        val phone = Phone(HeldAppearance("a", "night"))
        phone.sync.choose(AppLook.Pqp)
        phone.sync.choose(AppLook.Classic)
        assertEquals(listOf("pqp", "night"), phone.written)

        val onTheWeb = Phone(HeldAppearance("a", "ocean"))
        onTheWeb.sync.note()
        onTheWeb.read = { HeldAppearance("a", "pqp") }
        onTheWeb.sync.refresh()
        onTheWeb.sync.note()
        onTheWeb.sync.choose(AppLook.Classic)
        assertEquals(listOf("ocean"), onTheWeb.written)

        val picked = Phone(HeldAppearance("a", "pqp")) // never seen without it
        picked.sync.choose(AppLook.Classic)
        assertEquals(listOf("signal"), picked.written)
    }

    @Test
    fun `picking the look already on screen writes nothing`() = runTest {
        val phone = Phone(HeldAppearance("a", "night"))
        assertTrue(phone.sync.choose(AppLook.Classic))
        assertEquals(emptyList<String>(), phone.written)
        assertEquals("night", phone.held?.appearance)
    }

    @Test
    fun `a refused write goes back to what the server has, even after two quick taps`() = runTest {
        val gate = CompletableDeferred<Unit>()
        val phone = Phone(HeldAppearance("a", "night"))
        phone.write = { gate.await(); error("refused") }
        val on = async { phone.sync.choose(AppLook.Pqp) }
        testScheduler.runCurrent()
        assertEquals("pqp", phone.held?.appearance)
        val off = async { phone.sync.choose(AppLook.Classic) }
        val onAgain = async { phone.sync.choose(AppLook.Pqp) }
        testScheduler.runCurrent()
        gate.complete(Unit)
        assertTrue(on.await())
        assertTrue(off.await())
        assertFalse(onAgain.await())
        assertEquals("night", phone.held?.appearance)
    }

    @Test
    fun `a write waiting its turn does not follow a sign-out to the next account`() = runTest {
        val gate = CompletableDeferred<Unit>()
        val phone = Phone(HeldAppearance("a", "signal"))
        phone.write = { gate.await() }
        val first = async { phone.sync.choose(AppLook.Pqp) }
        val second = async { phone.sync.choose(AppLook.Classic) }
        testScheduler.runCurrent()
        phone.held = HeldAppearance("b", "ocean")
        gate.complete(Unit)
        first.await()
        second.await()
        assertEquals(listOf("pqp"), phone.written)
        assertEquals(HeldAppearance("b", "ocean"), phone.held)
    }
}
