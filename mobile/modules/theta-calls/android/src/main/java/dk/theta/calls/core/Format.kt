// Ported from ios/Core/Format.swift at 6dac27d9e
package dk.theta.calls.core

import java.util.Locale

/** A call's running time: "05:07" under an hour, "1:02:03" from an hour. */
fun callDuration(seconds: Int): String {
    val s = maxOf(0, seconds)
    val h = s / 3600
    val m = s / 60 % 60
    val sec = s % 60
    return if (h > 0) String.format(Locale.ROOT, "%d:%02d:%02d", h, m, sec) else String.format(Locale.ROOT, "%02d:%02d", m, sec)
}
