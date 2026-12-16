import UIKit

/// The pictures of a call's people, loaded once (avatars are small and few).
@MainActor
enum AvatarCache {
    private static var images: [URL: UIImage] = [:]
    private static var waiting: [URL: [(UIImage) -> Void]] = [:]

    static func load(_ url: URL?, _ done: @escaping (UIImage) -> Void) {
        guard let url else { return }
        if let i = images[url] { return done(i) }
        if waiting[url] != nil { waiting[url]?.append(done); return }
        waiting[url] = [done]
        Task { @MainActor in
            let image = (try? await URLSession.shared.data(from: url)).flatMap { UIImage(data: $0.0) }
            let calls = waiting.removeValue(forKey: url) ?? []
            guard let image else { return }
            images[url] = image
            for c in calls { c(image) }
        }
    }
}

/// One person in the group grid (spec §7.3, iOS ref §4.4): their video, or a round picture of
/// `GridLayout.avatarSize` over a blurred copy of it. A person none of whose media has arrived shows a
/// spinner, and after `noMediaTimeout` says so. Radius 10. `compact` (the overflow strip, 72×72): no
/// name, the picture fills the tile less a margin.
@MainActor
final class GroupTile: UIView {
    /// Whose tile it is: the grid keys tiles by it; the speaker page's one tile changes hands.
    var userId: Int
    private let compact: Bool
    private let strings: CallStrings
    private let backdrop = UIImageView()
    private let blur = UIVisualEffectView(effect: UIBlurEffect(style: .dark))
    private let video = RemoteVideoView()
    private let picture = UIImageView()
    private let spinner = UIActivityIndicatorView(style: .large)
    private let noMedia = UILabel()
    private let badge = UIView()
    private let badgeMic = UIImageView(image: CallIcons.image("mic_off", size: 12))
    private let badgeName = UILabel()
    private var avatarURL: URL?
    private var name = ""
    private var waitItem: DispatchWorkItem?
    private var timedOut = false
    private var waiting = false

    init(userId: Int, compact: Bool, strings: CallStrings) {
        self.userId = userId
        self.compact = compact
        self.strings = strings
        super.init(frame: .zero)
        backgroundColor = UIColor(white: 1, alpha: 0.1)
        layer.cornerRadius = 10
        clipsToBounds = true
        backdrop.contentMode = .scaleAspectFill
        backdrop.clipsToBounds = true
        picture.contentMode = .scaleAspectFill
        picture.clipsToBounds = true
        spinner.color = .white
        spinner.hidesWhenStopped = true
        noMedia.font = .preferredFont(forTextStyle: compact ? .caption2 : .footnote)
        noMedia.adjustsFontForContentSizeCategory = true
        noMedia.textColor = UIColor(white: 1, alpha: 0.8)
        noMedia.textAlignment = .center
        noMedia.numberOfLines = 0
        noMedia.isHidden = true
        badge.backgroundColor = UIColor(white: 0, alpha: 0.5)
        badge.isHidden = compact
        badgeMic.tintColor = .white
        badgeName.font = .preferredFont(forTextStyle: .caption1)
        badgeName.adjustsFontForContentSizeCategory = true
        badgeName.textColor = .white
        badge.addSubview(badgeMic)
        badge.addSubview(badgeName)
        for v in [backdrop, blur, picture, spinner, noMedia, video, badge] as [UIView] { addSubview(v) }
        isAccessibilityElement = true
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    func render(_ peer: RemotePeer, name: String, avatar: URL?) {
        self.name = name
        badgeName.text = name
        badgeMic.isHidden = peer.audioOn
        accessibilityLabel = peer.audioOn ? name : "\(name), \(strings("micOff"))"
        video.videoTrack = peer.video
        if avatar != avatarURL {
            avatarURL = avatar
            AvatarCache.load(avatar) { [weak self] image in
                guard let self, self.avatarURL == avatar else { return }
                self.backdrop.image = image
                self.picture.image = image
            }
        }
        // Waiting: a publication of theirs has no track yet (never someone who publishes nothing).
        let wait = !peer.hasMedia && peer.video == nil
        if wait != waiting {
            waiting = wait
            waitItem?.cancel()
            waitItem = nil
            timedOut = false
            if wait {
                let item = DispatchWorkItem { [weak self] in
                    MainActor.assumeIsolated {
                        guard let self, self.waiting else { return }
                        self.timedOut = true
                        self.renderWaiting()
                    }
                }
                waitItem = item
                DispatchQueue.main.asyncAfter(deadline: .now() + CallConstants.noMediaTimeout, execute: item)
            }
        }
        renderWaiting()
        setNeedsLayout()
    }

    private func renderWaiting() {
        let hasVideo = video.videoTrack != nil
        noMedia.text = strings("noMedia", name)
        noMedia.isHidden = hasVideo || !(waiting && timedOut)
        picture.isHidden = hasVideo || waiting
        if waiting && !timedOut && !hasVideo { spinner.startAnimating() } else { spinner.stopAnimating() }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        backdrop.frame = bounds
        blur.frame = bounds
        video.frame = bounds
        let side = compact ? max(0, min(bounds.width, bounds.height) - 16) : CGFloat(GridLayout.avatarSize(tileWidth: Double(bounds.width)))
        let s = max(0, min(side, bounds.height - 16))
        picture.frame = CGRect(x: bounds.midX - s / 2, y: bounds.midY - s / 2, width: s, height: s)
        picture.layer.cornerRadius = s / 2
        spinner.center = CGPoint(x: bounds.midX, y: bounds.midY)
        noMedia.frame = bounds.insetBy(dx: 8, dy: 8)
        // The name in a black 50% capsule, bottom-left, with the mic-slash when muted.
        let mic: CGFloat = badgeMic.isHidden ? 0 : 16
        let textWidth = min(badgeName.intrinsicContentSize.width, max(0, bounds.width - 16 - 16 - mic))
        let h = max(20, badgeName.intrinsicContentSize.height + 4)
        badge.frame = CGRect(x: 4, y: bounds.height - h - 4, width: textWidth + 16 + mic, height: h)
        badge.layer.cornerRadius = h / 2
        badgeMic.frame = CGRect(x: 8, y: (h - 12) / 2, width: 12, height: 12)
        badgeName.frame = CGRect(x: 8 + mic, y: 2, width: textWidth, height: h - 4)
        if compact {
            // Only the mic-slash, in the corner.
            badge.isHidden = badgeMic.isHidden
            badge.frame = CGRect(x: 4, y: bounds.height - 24, width: 20, height: 20)
            badge.layer.cornerRadius = 10
            badgeMic.frame = CGRect(x: 4, y: 4, width: 12, height: 12)
            badgeName.isHidden = true
        }
    }
}
