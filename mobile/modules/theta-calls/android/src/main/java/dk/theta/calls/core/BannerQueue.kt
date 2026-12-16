// Ported from ios/Core/BannerQueue.swift at 6dac27d9e
package dk.theta.calls.core

/** "Anna og Bo deltager nu" (§7.4): one kind per banner, its people (user ids) in the order they came. */
data class Banner(val kind: Kind, val people: List<Long>) {
    enum class Kind { JOINED, LEFT }
}

/**
 * The join and leave banners: one at a time, what arrives before `next()` batched into one banner per
 * kind, in the order the kinds first came. Nothing before you joined: the people already there are not news.
 * Each shows for `CallConstants.BANNER_HOLD` (A19).
 */
class BannerQueue {
    private val pending = mutableMapOf<Banner.Kind, MutableList<Long>>()
    private val order = ArrayDeque<Banner.Kind>()

    fun add(joined: List<Long>, left: List<Long>, youJoined: Boolean) {
        if (!youJoined) return
        put(Banner.Kind.JOINED, joined)
        put(Banner.Kind.LEFT, left)
    }

    fun next(): Banner? {
        val kind = order.removeFirstOrNull() ?: return null
        return Banner(kind, pending.remove(kind).orEmpty())
    }

    val isEmpty: Boolean get() = order.isEmpty()

    private fun put(kind: Banner.Kind, ids: List<Long>) {
        if (ids.isEmpty()) return
        if (kind !in pending) order.addLast(kind)
        pending.getOrPut(kind) { mutableListOf() } += ids
    }
}
