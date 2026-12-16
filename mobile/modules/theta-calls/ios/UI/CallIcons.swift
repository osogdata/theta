import UIKit

/// The call screens' icons, drawn as the web draws them (next-app/experiments/calls/icons.tsx): `CallIcons.json`
/// from scripts/gen-call-icons.cjs, a 24-unit grid with a 2-unit round stroke (the phone filled), as template
/// images so a view's tint colours them. Android draws the same file's twins (`res/drawable/ic_call_*.xml`).
@MainActor
enum CallIcons {
    private struct Icon {
        let ops: [PathOp]
        let fill: Bool
        let rotate: Double
        let mirror: Bool
    }

    private static let icons: [String: Icon] = {
        guard let url = CallResources.url("CallIcons", "json"), let data = try? Data(contentsOf: url),
              let raw = (try? JSONSerialization.jsonObject(with: data)) as? [String: [String: Any]] else { return [:] }
        var out: [String: Icon] = [:]
        for (name, icon) in raw {
            guard let d = icon["d"] as? String, let ops = try? SVGPath.parse(d) else { continue }
            out[name] = Icon(ops: ops, fill: icon["fill"] as? Bool ?? false, rotate: icon["rotate"] as? Double ?? 0, mirror: icon["mirror"] as? Bool ?? false)
        }
        return out
    }()

    private static var cache: [String: UIImage] = [:]

    /// `name` (a key of CallIcons.json) at `size` points square; nil for an unknown name.
    static func image(_ name: String, size: CGFloat) -> UIImage? {
        let key = "\(name)@\(size)"
        if let hit = cache[key] { return hit }
        guard let icon = icons[name] else {
            assertionFailure("unknown call icon \(name)")
            return nil
        }
        let scale = size / 24
        let path = UIBezierPath()
        for op in icon.ops {
            switch op {
            case let .move(x, y): path.move(to: CGPoint(x: x, y: y))
            case let .line(x, y): path.addLine(to: CGPoint(x: x, y: y))
            case let .cubic(ax, ay, bx, by, x, y):
                path.addCurve(to: CGPoint(x: x, y: y), controlPoint1: CGPoint(x: ax, y: ay), controlPoint2: CGPoint(x: bx, y: by))
            case .close: path.close()
            }
        }
        var transform = CGAffineTransform(translationX: 12, y: 12).rotated(by: icon.rotate * .pi / 180).translatedBy(x: -12, y: -12)
        transform = transform.concatenating(CGAffineTransform(scaleX: scale, y: scale))
        path.apply(transform)
        path.lineWidth = 2 * scale
        path.lineCapStyle = .round
        path.lineJoinStyle = .round
        let drawn = UIGraphicsImageRenderer(size: CGSize(width: size, height: size)).image { _ in
            UIColor.black.set()
            if icon.fill { path.fill() } else { path.stroke() }
        }.withRenderingMode(.alwaysTemplate)
        let image = icon.mirror ? drawn.imageFlippedForRightToLeftLayoutDirection() : drawn
        cache[key] = image
        return image
    }
}
