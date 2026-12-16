import Foundation
import Sentry

/// Native Sentry for calls, started at launch (`ThetaCallsAppDelegate`) so a call that runs before
/// React Native boots (a VoIP push that woke the app) still reports a crash. `@sentry/react-native`'s
/// `Sentry.init` starts the SDK again later with the same DSN; that is expected. The privacy line is
/// `mobile/src/sentry.ts`'s: no identity, no screenshot, no view hierarchy, and no tracing (no sample
/// rate set at all). Off in debug builds, and where the config plugin wrote no DSN (the fixtures build,
/// or no `mobile/sentry-dsn.json`).
enum CallSentry {
    /// Written by `app.plugin.js` from `mobile/sentry-dsn.json`.
    static let dsnKey = "ThetaCallsSentryDSN"

    static func start() {
        #if !DEBUG
        guard let dsn = Bundle.main.object(forInfoDictionaryKey: dsnKey) as? String, !dsn.isEmpty else { return }
        SentrySDK.start { options in
            options.dsn = dsn
            options.sendDefaultPii = false
            options.attachScreenshot = false
            options.attachViewHierarchy = false
            options.enableWatchdogTerminationTracking = true
            // Until RN starts the SDK again: request URLs carry a member's search words in their query, and the
            // JS scrub (`withoutQuery`) is not running yet.
            options.enableCaptureFailedRequests = false
            options.enableNetworkBreadcrumbs = false
        }
        #endif
    }

    /// Every `CallLog` entry, category `calls`. A no-op while the SDK is not started.
    static func breadcrumb(_ e: CallLog.Entry) {
        let b = Breadcrumb(level: .info, category: "calls")
        b.message = e.d.map { "\(e.ev) \($0)" } ?? e.ev
        b.data = ["t": e.t]
        SentrySDK.addBreadcrumb(b)
    }

    /// A call that failed: one event, with its log, grouped by cause and platform.
    static func callFailed(_ cause: EndCause, log: CallLog) {
        let entries: [[String: Any]] = log.entries.map { e in
            var row: [String: Any] = ["t": e.t, "ev": e.ev]
            if let d = e.d { row["d"] = d }
            return row
        }
        // An Event, not `capture(message:block:)`: the HybridSDK pod exposes no block overload to Swift. Qualified: CallMachine has its own `Event`.
        let event = Sentry.Event(level: .warning)
        event.message = SentryMessage(formatted: "[calls] call failed: \(cause.rawValue)")
        event.extra = ["log": entries]
        event.fingerprint = ["calls", cause.rawValue, "ios"]
        _ = SentrySDK.capture(event: event)
    }
}
