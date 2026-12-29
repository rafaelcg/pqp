package gg.pqp.app.core

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * Server member lists, kept for the signed-in account so that opening a channel
 * does not download the whole list again (hundreds of KB in a big community).
 *
 * A list is used as it is for [FRESH_MS]. After that the next open reads it
 * again, except that a list above [LEAN_MIN_MEMBERS] first asks
 * `GET /members/status`, which answers with the same `roster` token while
 * nobody joined or left, and only until the list is [MAX_AGE_MS] old: a
 * nickname change has no frame of its own and the token does not move for it.
 * What does arrive is acted on at once: `permissions-update` (roles), a
 * `profile-update` (name, avatar), a removal, and a message from somebody the
 * list does not know or knows by another name ([noticeAuthor]).
 */
class MemberRosterCache(
    private val scope: CoroutineScope,
    private val read: suspend (serverId: String) -> MembersResponse,
    private val readStatus: suspend (serverId: String) -> MembersStatusResponse,
    private val clock: () -> Long = { System.nanoTime() / 1_000_000 },
) {
    private data class Entry(
        val token: String?,
        val readAt: Long,
        val checkedAt: Long,
        val invalid: Boolean,
    )

    private val lock = Any()
    private val entries = LinkedHashMap<String, Entry>()
    private val mutexes = HashMap<String, Mutex>()

    /** Signals that arrived per server, so a read that was already in the air is not trusted. */
    private val changes = HashMap<String, Int>()

    /** Authors already asked about, so somebody who left is not looked up on every message. */
    private val asked = HashSet<String>()

    /** Bumped by [clear]: a read that began for the last account never lands. */
    private var epoch = 0

    private val _rosters = MutableStateFlow<Map<String, List<ServerMember>>>(emptyMap())
    val rosters: StateFlow<Map<String, List<ServerMember>>> = _rosters.asStateFlow()

    /** Bring [serverId] up to date. Runs on the session's scope, so leaving the screen does not waste the download. */
    fun refreshAsync(serverId: String) {
        scope.launch { refresh(serverId) }
    }

    suspend fun refresh(serverId: String) {
        val mutex = synchronized(lock) { mutexes.getOrPut(serverId) { Mutex() } }
        mutex.withLock {
            val entry: Entry?
            val size: Int
            val startEpoch: Int
            val startChanges: Int
            synchronized(lock) {
                entry = entries[serverId]
                size = _rosters.value[serverId]?.size ?: 0
                startEpoch = epoch
                startChanges = changes[serverId] ?: 0
            }
            if (entry != null && !entry.invalid) {
                val now = clock()
                if (now - entry.checkedAt < FRESH_MS) return
                if (size > LEAN_MIN_MEMBERS && entry.token != null && now - entry.readAt < MAX_AGE_MS) {
                    val status = runSuspendCatching { readStatus(serverId) }
                    val answer = status.getOrNull()
                    if (answer != null && answer.roster == entry.token && answer.count == size) {
                        synchronized(lock) {
                            val current = entries[serverId]
                            if (epoch == startEpoch && current != null) {
                                entries[serverId] = current.copy(checkedAt = clock())
                            }
                        }
                        return
                    }
                    if (lostAccess(status.exceptionOrNull())) {
                        remove(serverId)
                        return
                    }
                }
            }
            runSuspendCatching { read(serverId) }
                .onSuccess { store(serverId, it, startEpoch, startChanges) }
                // Anything but "you may not see this" keeps the list already held.
                .onFailure { if (lostAccess(it)) remove(serverId) }
        }
    }

    private fun store(serverId: String, answer: MembersResponse, startEpoch: Int, startChanges: Int) {
        synchronized(lock) {
            if (epoch != startEpoch) return
            val now = clock()
            entries.remove(serverId)
            entries[serverId] = Entry(
                token = answer.roster,
                readAt = now,
                checkedAt = now,
                invalid = (changes[serverId] ?: 0) != startChanges,
            )
            val next = LinkedHashMap(_rosters.value)
            next[serverId] = answer.members
            while (entries.size > SERVERS_KEPT) {
                val oldest = entries.keys.first()
                entries.remove(oldest)
                next.remove(oldest)
            }
            _rosters.value = next
        }
    }

    /**
     * A message from [authorId] under [authorName]. True when that does not
     * match the held list (somebody who joined, or changed nickname), in which
     * case the list has been marked stale and the caller should [refreshAsync].
     * Pass null for [authorName] when the row may carry an old name.
     */
    fun noticeAuthor(serverId: String, authorId: String, authorName: String?): Boolean = synchronized(lock) {
        val entry = entries[serverId] ?: return@synchronized false
        val held = _rosters.value[serverId].orEmpty()
        val member = held.firstOrNull { it.id == authorId }
        val key = when {
            member == null -> "$serverId:$authorId"
            authorName != null && authorName != member.shownName -> "$serverId:$authorId:$authorName"
            else -> return@synchronized false
        }
        // A busy room must not turn one list into a download a second.
        // In a very large server every phone on the channel would download it
        // together, for one name, so there it waits for the list to grow old.
        val floor = if (held.size > HUGE_MIN_MEMBERS) MAX_AGE_MS else NOTICE_FLOOR_MS
        if (clock() - entry.readAt < floor) return@synchronized false
        if (asked.size >= ASKED_KEPT) asked.clear()
        if (!asked.add(key)) return@synchronized false
        markInvalid(serverId)
        true
    }

    /** Membership or roles may have changed: the next open reads the list again. */
    fun invalidate(serverId: String) {
        synchronized(lock) { markInvalid(serverId) }
    }

    private fun markInvalid(serverId: String) {
        changes[serverId] = (changes[serverId] ?: 0) + 1
        entries[serverId]?.let { entries[serverId] = it.copy(invalid = true) }
    }

    /** A `profile-update`: the new name and picture, in place. A nickname stays. */
    fun onProfile(userId: String, displayName: String, username: String?, avatarUrl: String?) {
        synchronized(lock) {
            var changed = false
            val next = _rosters.value.mapValues { (serverId, members) ->
                if (members.none { it.id == userId }) return@mapValues members
                changed = true
                changes[serverId] = (changes[serverId] ?: 0) + 1
                members.map {
                    if (it.id != userId) it else it.copy(displayName = displayName, username = username, avatarUrl = avatarUrl)
                }
            }
            if (changed) _rosters.value = next
        }
    }

    /** Frames were missed (a reconnect): check before using anything again. */
    fun expire() {
        synchronized(lock) {
            entries.keys.toList().forEach { entries[it] = entries.getValue(it).copy(checkedAt = clock() - FRESH_MS) }
        }
    }

    fun remove(serverId: String) {
        synchronized(lock) {
            changes[serverId] = (changes[serverId] ?: 0) + 1
            entries.remove(serverId)
            _rosters.value = _rosters.value - serverId
        }
    }

    /** Sign-out, or another account: nothing held or in the air survives. */
    fun clear() {
        synchronized(lock) {
            epoch += 1
            entries.clear()
            changes.clear()
            asked.clear()
            _rosters.value = emptyMap()
        }
    }

    private fun lostAccess(error: Throwable?): Boolean =
        error is ApiException && (error.status == 403 || error.status == 404)

    private val ServerMember.shownName: String
        get() = nickname?.takeIf { it.isNotEmpty() } ?: displayName

    companion object {
        const val FRESH_MS = 60_000L
        const val MAX_AGE_MS = 5 * 60_000L
        const val NOTICE_FLOOR_MS = 30_000L
        const val LEAN_MIN_MEMBERS = 100
        const val HUGE_MIN_MEMBERS = 500
        const val SERVERS_KEPT = 4
        private const val ASKED_KEPT = 500
    }
}
