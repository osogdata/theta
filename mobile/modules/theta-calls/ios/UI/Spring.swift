import UIKit

/// "spring(R, D)" of the plan's motion rule: response `R` seconds, damping ratio `D`, as mass 1,
/// stiffness (2π/R)², damping 4πD/R. The same physics on every iOS version; the duration follows from it.
@MainActor
enum Spring {
    static func animator(response: Double, damping: Double, animations: @escaping () -> Void) -> UIViewPropertyAnimator {
        let stiffness = pow(2 * Double.pi / response, 2)
        let params = UISpringTimingParameters(
            mass: 1, stiffness: CGFloat(stiffness), damping: CGFloat(4 * Double.pi * damping / response), initialVelocity: .zero)
        let a = UIViewPropertyAnimator(duration: 0, timingParameters: params)
        a.addAnimations(animations)
        return a
    }

    /// Reduce Motion: positions and sizes snap, opacity still fades.
    static var reduced: Bool { UIAccessibility.isReduceMotionEnabled }
}
