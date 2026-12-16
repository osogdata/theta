import Foundation

/// A call's running time: "05:07" under an hour, "1:02:03" from an hour.
func callDuration(_ seconds: Int) -> String {
    let s = max(0, seconds)
    let h = s / 3600, m = s / 60 % 60, sec = s % 60
    return h > 0 ? String(format: "%d:%02d:%02d", h, m, sec) : String(format: "%02d:%02d", m, sec)
}
