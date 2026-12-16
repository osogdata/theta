import UIKit

/// Keeps the app running for work sent as CallKit ends a call (the decline, the cancel, the stats, the
/// leave): ended on completion, or by the expiration handler, whichever comes first.
@MainActor
final class BackgroundTask {
    private var id = UIBackgroundTaskIdentifier.invalid

    static func run(_ name: String, _ work: @escaping @MainActor () async -> Void) {
        let task = BackgroundTask()
        task.id = UIApplication.shared.beginBackgroundTask(withName: name) {
            MainActor.assumeIsolated { task.end() }
        }
        Task { @MainActor in
            await work()
            task.end()
        }
    }

    private func end() {
        guard id != .invalid else { return }
        UIApplication.shared.endBackgroundTask(id)
        id = .invalid
    }
}
