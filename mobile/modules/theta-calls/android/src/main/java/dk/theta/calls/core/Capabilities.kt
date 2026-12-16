package dk.theta.calls.core

/** What this phone can do (A15): calls need notification channels and PiP, so API 26. */
object Capabilities {
    fun forSdk(sdk: Int): List<String> = if (sdk >= 26) listOf("calls") else emptyList()
}
