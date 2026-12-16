import UIKit
#if canImport(LiveKitClient)
import LiveKitClient
#else
import LiveKit
#endif

/// The minimised call (F8, iOS ref §3.11): 90×160, black, radius 8, the other person's video (their
/// picture for a voice call), your own video at 30% in its bottom-right, radius 6, inset 6. It holds
/// the call screen's own video views while it shows, so the tracks stay attached. A tap brings the call
/// back; the screen moves it (`CallViewController`).
@MainActor
final class MinimisedWindow: UIView {
    private let avatar = UIImageView()
    private let localSlot = UIView()
    private weak var remote: RemoteVideoView?
    private weak var local: VideoView?

    init(strings: CallStrings) {
        super.init(frame: CGRect(origin: .zero, size: CGSize(Geometry.minimised)))
        backgroundColor = .black
        layer.cornerRadius = 8
        clipsToBounds = true
        avatar.contentMode = .scaleAspectFill
        avatar.clipsToBounds = true
        avatar.isAccessibilityElement = false
        addSubview(avatar)
        localSlot.backgroundColor = .black
        localSlot.layer.cornerRadius = 6
        localSlot.clipsToBounds = true
        localSlot.isUserInteractionEnabled = false
        addSubview(localSlot)
        isAccessibilityElement = true
        accessibilityTraits = .button
        accessibilityLabel = strings("returnToCall")
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    var image: UIImage? {
        get { avatar.image }
        set { avatar.image = newValue }
    }

    /// The call screen's video views, moved in (not copied).
    func hold(remote r: RemoteVideoView, local l: VideoView, localOn: Bool) {
        remote = r
        local = l
        insertSubview(r, aboveSubview: avatar)
        localSlot.addSubview(l)
        localSlot.isHidden = !localOn
        setNeedsLayout()
        layoutIfNeeded()
    }

    func setLocalOn(_ on: Bool) { localSlot.isHidden = !on }

    override func layoutSubviews() {
        super.layoutSubviews()
        // The picture: 56 round in the middle, scaled with the window as it shrinks.
        let side = min(bounds.width, bounds.height) * 0.62
        avatar.frame = CGRect(x: bounds.midX - side / 2, y: bounds.midY - side / 2, width: side, height: side)
        avatar.layer.cornerRadius = side / 2
        if let r = remote, r.superview === self { r.frame = bounds }
        let w = bounds.width * 0.3, h = bounds.height * 0.3, inset = bounds.width * 6 / CGFloat(Geometry.minimised.width)
        localSlot.frame = CGRect(x: bounds.width - w - inset, y: bounds.height - h - inset, width: w, height: h)
        if let l = local, l.superview === localSlot { l.frame = localSlot.bounds }
    }
}
