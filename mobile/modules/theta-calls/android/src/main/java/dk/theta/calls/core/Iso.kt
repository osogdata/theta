// Ported from ios/Core/Models.swift (Wire.parseDate) at 6dac27d9e
package dk.theta.calls.core

import java.text.ParsePosition
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone

/** ISO-8601 as epoch ms (A15: no java.time, so API 24 works), with or without fractional seconds. */
object Iso {
    // XXX takes "Z" and "+01:00". SimpleDateFormat is not thread safe: one per call.
    private fun fmt(p: String) = SimpleDateFormat(p, Locale.ROOT).apply {
        timeZone = TimeZone.getTimeZone("UTC")
        isLenient = false
    }

    fun parse(s: String): Long? {
        for (p in listOf("yyyy-MM-dd'T'HH:mm:ss.SSSXXX", "yyyy-MM-dd'T'HH:mm:ssXXX")) {
            val pos = ParsePosition(0)
            val d = fmt(p).parse(s, pos)
            if (d != null && pos.index == s.length) return d.time
        }
        return null
    }

    fun format(ms: Long): String = fmt("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").format(java.util.Date(ms))
}
