import UIKit
#if canImport(LiveKitClient)
import LiveKitClient
#else
import LiveKit
#endif

/// The other person's camera, through LiveKit's own `VideoView` (iOS ref §3.5): with adaptive stream on,
/// a video not drawn by a `VideoView` counts as unseen and the SFU pauses it (the web's frozen-video
/// lesson). Fill, or fit when its orientation is the other way round (`Geometry.remoteFit`). The same
/// view moves into the minimised window and back, so the track stays attached. Hidden without a track:
/// the blurred avatar under it shows.
@MainActor
final class RemoteVideoView: UIView, TrackDelegate {
    private let video = VideoView()
    private weak var observed: Track?

    var videoTrack: VideoTrack? {
        get { video.track }
        set {
            guard newValue !== video.track else { return }
            observed?.remove(delegate: self)
            video.track = newValue
            newValue?.add(delegate: self)
            observed = newValue
            isHidden = newValue == nil
            setNeedsLayout()
        }
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        clipsToBounds = true
        isUserInteractionEnabled = false
        isAccessibilityElement = false
        isHidden = true
        video.layoutMode = .fill
        video.mirrorMode = .off
        video.frame = bounds
        video.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        addSubview(video)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func layoutSubviews() {
        super.layoutSubviews()
        let d = video.track?.dimensions
        let fit = Geometry.remoteFit(
            remote: .init(width: Double(d?.width ?? 0), height: Double(d?.height ?? 0)),
            local: .init(width: Double(bounds.width), height: Double(bounds.height)))
        let mode: VideoView.LayoutMode = fit == .fill ? .fill : .fit
        if video.layoutMode != mode { video.layoutMode = mode }
    }

    /// The other side turned their phone: fill or fit again.
    nonisolated func track(_ track: VideoTrack, didUpdateDimensions dimensions: Dimensions?) {
        Task { @MainActor [weak self] in self?.setNeedsLayout() }
    }
}
