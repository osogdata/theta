// Ported from ios/Core/CallConstants.swift at 6dac27d9e
package dk.theta.calls.core

/** The call timings and limits, named as on the web (next-app/experiments/calls), with Android's values (A17, A19). Seconds are Double. */
object CallConstants {
    const val RING_SECONDS = 60
    const val END_HOLD = 1.0
    const val RINGBACK_DELAY = 0.2
    const val CALLEE_POLL = 1.0
    const val CALLER_POLL = 2.0
    const val AUTO_HIDE = 5.0
    const val TOGGLE_PILL = 2.0
    const val CALL_FULL_TOAST = 8.0
    const val NO_MEDIA_TIMEOUT = 5.0
    const val BUSY_RESET = 2.0
    const val GROUP_RING_MAX_MEMBERS = 8
    const val CALL_MAX_PARTICIPANTS = 16
    const val SIGNAL_TOPIC = "theta.call"
    const val ANSWER_ACTION_TIMEOUT = 5.0
    const val RECONNECT_VIBRATE_MS = 50L
    const val BANNER_HOLD = 10.0
    const val SWIPE_HINT = 3.0
    const val PILL_ENTER_DELAY_MS = 90
    const val PILL_ENTER_MS = 220
    const val PILL_EXIT_MS = 90
    const val PILL_ENTER_SCALE = 0.92f
    const val GRID_ANIM_MS = 350
    const val FLING_DECELERATION = 0.99
    const val PIP_ASPECT_MIN = 0.42
    const val PIP_ASPECT_MAX = 2.38
    const val PIP_ASPECT_CHANGE = 0.10
    const val STATS_INTERVAL = 5.0
    const val FINAL_REQUESTS_CAP_MS = 5000L
    const val AVATAR_FETCH_CAP_MS = 1000L
    val RING_VIBRATION = longArrayOf(0, 1000, 1000)
}
