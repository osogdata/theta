// Ported from ios/Core/CallLog.swift (written alongside it, 2026-12-02)
package dk.theta.calls.core

/**
 * One call's event log: what happened and when, as codes only, for `POST /calls/{id}/stats` (`log`) and Sentry.
 * Never a name, a user id, message text, a token, a URL's query or an IP address: [code] and [scrub] make sure of
 * the last ones. The newest [MAX] entries are kept. [listener] hears each entry as it is added (the glue makes it a
 * Sentry breadcrumb). [clock] is epoch ms; `t` counts from the log's making, never below 0.
 */
class CallLog(private val clock: () -> Long) {
    data class Entry(val t: Long, val ev: String, val d: String?) {
        internal fun toMap(): Map<String, Any?> = buildMap {
            put("t", t)
            put("ev", ev)
            if (d != null) put("d", d)
        }
    }

    private val opened = clock()
    private val buffer = ArrayDeque<Entry>()
    var listener: ((Entry) -> Unit)? = null

    val entries: List<Entry> get() = buffer.toList()

    fun add(ev: String, d: String? = null) {
        val e = Entry(maxOf(0L, clock() - opened), code(ev), d?.let(::scrub))
        buffer.addLast(e)
        while (buffer.size > MAX) buffer.removeFirst()
        listener?.invoke(e)
    }

    /** `[{"ev":…,"t":…}, …]`, keys sorted as the stats body. */
    fun toJson(): String = sortedJsonValue(entries.map { it.toMap() })

    companion object {
        const val MAX = 300
        private const val MAX_CODE = 48
        private const val MAX_DETAIL = 160
        private val notInCode = Regex("[^a-z0-9_.:-]")
        private val query = Regex("""\?\S*""")
        private val ipv4 = Regex("""\b\d{1,3}(\.\d{1,3}){3}\b""")
        // Full (three or more groups) or compressed with "::" ("2a02:aa7:4600::1f", "::1").
        private val ipv6 = Regex("""\b([0-9a-fA-F]{1,4}:){3,7}[0-9a-fA-F]{1,4}\b|([0-9a-fA-F]{0,4}:){1,7}:[0-9a-fA-F]{0,4}(:[0-9a-fA-F]{1,4})*""")

        /** Fits the route's `ev`, /^[a-z][a-z0-9_.:-]{0,47}$/: lower case, anything else an underscore. */
        fun code(ev: String): String {
            val c = ev.lowercase().replace(notInCode, "_")
            val lead = if (c.firstOrNull()?.let { it in 'a'..'z' } == true) c else "x$c"
            return lead.take(MAX_CODE)
        }

        /** No query strings, no IP addresses, at most 160 characters. */
        fun scrub(d: String): String =
            d.replace(query, "").replace(ipv6, "<ip>").replace(ipv4, "<ip>").take(MAX_DETAIL)
    }
}
