package gg.pqp.app.ui.chat

import gg.pqp.app.core.Message
import gg.pqp.app.forward.forwarderComment

/**
 * Whether a message names the reader, by the web's rule
 * (`client/src/lib/message-mentions-you.ts`): their own message never does,
 * and an `@everyone` counts only when the server said it was a real one.
 */
object MentionsYou {
    fun check(message: Message, username: String?, readerId: String?): Boolean {
        if (readerId != null && message.authorId == readerId) return false
        if (message.mentionEveryone || message.mentionHere) return true
        if (username.isNullOrEmpty()) return false
        // The snapshot under a forward mentions nobody, only the forwarder's own words can.
        val text = message.forward?.let { forwarderComment(message.body, it) } ?: message.body
        return ChatMarkdown.parse(text).any { block ->
            val spans = when (block) {
                is ChatBlock.Paragraph -> block.spans
                is ChatBlock.Quote -> block.spans
                is ChatBlock.Code -> emptyList()
            }
            spans.any { it.mention.equals(username, ignoreCase = true) }
        }
    }
}
