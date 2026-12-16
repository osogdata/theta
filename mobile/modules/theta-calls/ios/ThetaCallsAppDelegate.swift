import ExpoModulesCore

/// Sentry, then CallKit and PushKit come up at launch, before JS: a VoIP push may be what launched the app.
public class ThetaCallsAppDelegate: ExpoAppDelegateSubscriber {
  public func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    CallSentry.start()
    CallCenter.shared.bootstrap()
    return true
  }
}
