package gg.pqp.app.social

/**
 * The record of a missed call is an ordinary message whose body the server
 * writes in English (`MISSED_CALL_BODY` in `packages/shared/src/dm.ts`). Drawn
 * in the reader's language; the stored text, and a copy of it, stay as they
 * are. iOS does the same (`MissedCallText` in `Conversations.swift`).
 */
object MissedCallText {
    const val BODY = "\uD83D\uDCDE Missed call"

    /** [translated] is `R.string.dms_missed_call`. */
    fun shown(text: String, translated: String): String = if (text == BODY) translated else text
}
