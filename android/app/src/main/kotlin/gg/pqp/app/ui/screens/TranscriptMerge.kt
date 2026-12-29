package gg.pqp.app.ui.screens

import gg.pqp.app.core.Message

/** Joining a fetched page to what is already on screen, which may hold frames the page missed. */
object TranscriptMerge {

    /**
     * [page] is the server's, oldest first; [held] is the transcript as it
     * stands. Messages held but not in the page are kept, in time order;
     * optimistic rows ([pending] ids) stay at the end. With [hasNewer] the
     * page ends in the middle of history, so only optimistic rows are kept.
     */
    fun merge(page: List<Message>, held: List<Message>, pending: Set<String>, hasNewer: Boolean): List<Message> {
        if (held.isEmpty()) return page
        val known = page.mapTo(HashSet()) { it.id }
        val extra = held.filterNot { it.id in known }
        val (sending, sent) = extra.partition { it.id in pending }
        if (hasNewer || sent.isEmpty()) return page + sending
        // Stable, so the server's own order holds where times are equal.
        return (page + sent).sortedBy { it.createdAt } + sending
    }
}
