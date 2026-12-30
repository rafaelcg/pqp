package gg.pqp.app.ui.components

import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Test

class AvatarAtDrawnSizeTest {
    private val clerk = "https://img.clerk.com/eyJ0eXBlIjoicHJveHkifQ"

    @Test
    fun `lists share one small copy, cards a middle one, bigger keeps the original`() {
        for (size in listOf(16.dp, 32.dp, 40.dp)) {
            assertEquals("$clerk?width=128&height=128&fit=crop", avatarAtDrawnSize(clerk, size))
        }
        assertEquals("$clerk?width=256&height=256&fit=crop", avatarAtDrawnSize(clerk, 80.dp))
        assertEquals(clerk, avatarAtDrawnSize(clerk, 96.dp))
    }

    @Test
    fun `every other address is left alone`() {
        for (url in listOf(
            "https://api.example.test/api/avatars/abc?v=1",
            "https://img.clerk.com.example.com/a",
            "$clerk?width=80",
        )) {
            assertEquals(url, avatarAtDrawnSize(url, 40.dp))
        }
    }
}
