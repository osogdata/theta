// Android's own (A11, F13): iOS has no full-screen intent to lose; no Swift twin.
package dk.theta.calls.core

/** What keeps a ring from showing (A11), checked in this order: the first problem is the one to fix. */
object Health {
    fun problem(sdk: Int, notificationsEnabled: Boolean, callsChannelImportanceHigh: Boolean, canUseFullScreenIntent: Boolean): String? = when {
        !notificationsEnabled -> "notifications"
        !callsChannelImportanceHigh -> "channel"
        sdk >= 34 && !canUseFullScreenIntent -> "fullScreenIntent"
        else -> null
    }
}
