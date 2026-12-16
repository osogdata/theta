import UIKit

/// The call's own window over the app (React Native stays underneath): made from the foreground-active
/// scene, key while shown, hidden and released on `.close`.
@MainActor
final class CallWindow {
    private var window: UIWindow?
    private weak var previousKey: UIWindow?
    /// Over the app: the call at +2, the permission sheet at +3.
    private let level: CGFloat

    /// The call window turns the app's status bar light while it is full screen (the app's
    /// `UIViewControllerBasedStatusBarAppearance` is false, so a view controller's own style is ignored).
    private let lightStatusBar: Bool
    private var savedStatusBarStyle: UIStatusBarStyle?

    init(level: CGFloat = 2, lightStatusBar: Bool = false) {
        self.level = level
        self.lightStatusBar = lightStatusBar
    }

    /// `UIApplication.setStatusBarStyle` (deprecated, and the API that works while the app opts out of
    /// view-controller-based status bars).
    private func setStatusBar(light: Bool) {
        guard lightStatusBar else { return }
        let app = UIApplication.shared
        if light {
            if savedStatusBarStyle == nil { savedStatusBarStyle = app.statusBarStyle }
            app.setStatusBarStyle(.lightContent, animated: true)
        } else if let saved = savedStatusBarStyle {
            savedStatusBarStyle = nil
            app.setStatusBarStyle(saved, animated: true)
        }
    }

    var isShown: Bool { window != nil }

    /// Shows `root`; already shown, a different root takes its place, full screen and key (the lobby
    /// and the group call trade places).
    func show(_ root: UIViewController) {
        if let w = window {
            guard w.rootViewController !== root else { return }
            if let scene = w.windowScene { w.frame = scene.coordinateSpace.bounds }
            UIView.transition(with: w, duration: 0.2, options: [.transitionCrossDissolve, .allowUserInteraction]) {
                w.rootViewController = root
            }
            takeKey()
            return
        }
        guard let scene = UIApplication.shared.connectedScenes
                .compactMap({ $0 as? UIWindowScene })
                .first(where: { $0.activationState == .foregroundActive }) else { return }
        previousKey = scene.windows.first(where: { $0.isKeyWindow })
        let w = UIWindow(windowScene: scene)
        w.windowLevel = UIWindow.Level(rawValue: UIWindow.Level.normal.rawValue + level)
        w.rootViewController = root
        w.makeKeyAndVisible()
        window = w
        setStatusBar(light: true)
    }

    /// The app's own root, which decides its status bar while the call is minimised.
    var appRootViewController: UIViewController? { previousKey?.rootViewController }

    /// Minimised (F8): the window shrinks to the floating window's frame, so touches outside it reach the
    /// app, and the app's window is key again (its composer and keyboard).
    func releaseKey() {
        previousKey?.makeKey()
        setStatusBar(light: false)
    }

    /// Back to the full call: key again, and the app's keyboard goes down.
    func takeKey() {
        guard let w = window else { return }
        previousKey?.endEditing(true)
        w.makeKey()
        setStatusBar(light: true)
    }

    /// `fade`: a group call goes out over that many seconds (spec §7.4); a 1:1 call at once.
    func hide(fade: TimeInterval = 0) {
        guard let w = window else { return }
        window = nil
        previousKey?.makeKey()
        setStatusBar(light: false)
        let gone = {
            w.isHidden = true
            w.rootViewController = nil
        }
        guard fade > 0 else { return gone() }
        w.isUserInteractionEnabled = false
        UIView.animate(withDuration: fade, animations: { w.alpha = 0 }, completion: { _ in gone() })
    }
}
