package gg.pqp.app.invites

import gg.pqp.app.core.Channel
import gg.pqp.app.core.VoiceParticipant

/**
 * An invite made in a call opens that call's screen, before joining it.
 *
 * The link is the ordinary one: the server keeps the voice channel beside the
 * code and `POST /api/invites/:code/join` answers `channelId` only when this
 * person may see and enter it. A server without the field, a channel this
 * build cannot find, or a list that would not load all mean the same thing:
 * the server's channel list, exactly as before. Nothing here joins a call.
 */
object InviteCall {
    /** The row to open, or null for the ordinary landing. Never a watch party. */
    fun channel(channels: List<Channel>?, channelId: String?): Channel? =
        if (channelId == null) null else channels?.firstOrNull { it.id == channelId && it.type == "voice" }

    /** Who is inside, once each, without the reader's own other devices. */
    fun people(roster: List<VoiceParticipant>?, selfUserId: String?): List<VoiceParticipant> =
        roster.orEmpty().distinctBy { it.userId }.filter { it.userId != selfUserId }

    /** Names said before "2 more", and faces drawn. */
    const val NAMES = 2
    const val FACES = 3
}
