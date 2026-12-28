package gg.pqp.app.ui.components

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * Hues printed by the iOS function itself (`Avatar.hue(seed:)` in
 * `ios/pqp/Sources/Design/Components.swift`, times 360), run under Swift. A
 * person is the same colour on both phones only while these hold.
 */
class PersonColorTest {
    @Test
    fun `a person has the hue iOS gives them`() {
        mapOf(
            "cadb4703-b476-4e36-9374-5168a22f5687" to 238,
            "d66ffa36-e336-4d23-a940-79ce460a3ec5" to 294,
            "82c8c6e1-1b82-420c-9cfd-b30d244ad7c4" to 135,
            "ana" to 37,
            // Bytes above 127: Swift's are unsigned.
            "João" to 99,
        ).forEach { (seed, hue) -> assertEquals(seed, hue, personHue(seed)) }
    }
}
