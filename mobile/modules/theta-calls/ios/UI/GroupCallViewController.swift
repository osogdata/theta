import UIKit

/// The group call's stage inside `CallViewController` (spec §7.3, iOS ref §4.4): the grid of the six
/// latest speakers, and with two or more people a second page below it, the active speaker, on a
/// vertical paging scroll view (a light haptic on each page change); the overflow strip; the one-time
/// swipe hint; the join and leave banners. The call screen keeps the header, the PiP, the controls,
/// the participant sheet and the minimised window, as for 1:1.
@MainActor
final class GroupCallViewController: UIViewController, UIScrollViewDelegate {
    /// `theta.calls.swiped`: once the person has paged, the hint never shows again.
    static let swipedKey = "theta.calls.swiped"
    private static let hintAfter: TimeInterval = 3

    private weak var controller: CallController?
    private let strings: CallStrings
    private let pager = UIScrollView()
    private let grid: GridView
    private let speakerPage = UIView()
    private var speakerTile: GroupTile?
    let overflow: OverflowStrip
    let banner: JoinLeaveBanner
    private let hint = UILabel()
    private var hintItem: DispatchWorkItem?
    private var page = 0
    /// The header's bottom and the controls' top: the pages fill what is between them.
    private var insets = UIEdgeInsets.zero
    private var drawnIds: [Int] = []

    init(controller: CallController) {
        self.controller = controller
        strings = controller.strings
        grid = GridView(strings: controller.strings)
        overflow = OverflowStrip(strings: controller.strings)
        banner = JoinLeaveBanner(strings: controller.strings)
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .clear
        pager.isPagingEnabled = true
        pager.showsVerticalScrollIndicator = false
        pager.contentInsetAdjustmentBehavior = .never
        pager.alwaysBounceVertical = false
        pager.delegate = self
        pager.addSubview(grid)
        pager.addSubview(speakerPage)
        view.addSubview(pager)
        view.addSubview(overflow)
        hint.text = strings("swipeHint")
        hint.font = .preferredFont(forTextStyle: .subheadline)
        hint.adjustsFontForContentSizeCategory = true
        hint.textColor = UIColor(white: 1, alpha: 0.85)
        hint.textAlignment = .center
        hint.layer.shadowColor = UIColor.black.cgColor
        hint.layer.shadowOpacity = 0.6
        hint.layer.shadowRadius = 3
        hint.layer.shadowOffset = .zero
        hint.alpha = 0
        hint.isUserInteractionEnabled = false
        view.addSubview(hint)
        view.addSubview(banner)
        banner.name = { [weak self] in self?.controller?.name($0) ?? "" }
        banner.avatar = { [weak self] in self?.controller?.avatar($0) }
    }

    /// From the call screen's layout: the room between the header and the controls.
    func setInsets(_ i: UIEdgeInsets) {
        guard i != insets else { return }
        insets = i
        view.setNeedsLayout()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let b = view.bounds
        pager.frame = b
        let pageHeight = b.height
        let area = CGRect(x: 0, y: insets.top, width: b.width, height: max(0, b.height - insets.top - insets.bottom))
        grid.frame = area
        speakerPage.frame = CGRect(x: 0, y: pageHeight, width: b.width, height: pageHeight)
        speakerTile?.frame = CGRect(x: 6, y: insets.top + 6, width: b.width - 12, height: max(0, area.height - 12))
        pager.contentSize = CGSize(width: b.width, height: pageHeight * CGFloat(pages))
        overflow.frame = CGRect(x: 0, y: b.height - insets.bottom - 16 - OverflowStrip.tile, width: b.width, height: OverflowStrip.tile)
        let hintSize = hint.sizeThatFits(CGSize(width: b.width - 32, height: .greatestFiniteMagnitude))
        hint.frame = CGRect(x: 16, y: b.height - insets.bottom - 16 - OverflowStrip.tile - 8 - hintSize.height, width: b.width - 32, height: hintSize.height)
        banner.frame = CGRect(x: 0, y: insets.top + 8, width: b.width, height: 0)
    }

    private var pages: Int { (controller?.remotePeers.count ?? 0) >= 2 ? 2 : 1 }

    /// The people changed (LiveKit): the tiles, the strip, the speaker page.
    func render(pipRoom: CGFloat) {
        guard isViewLoaded, let c = controller else { return }
        let peers = c.remotePeers
        let byId = Dictionary(peers.map { ($0.userId, $0) }, uniquingKeysWith: { a, _ in a })
        let (tiles, rest) = GridLayout.pickTiles(peers.map(\.remote))
        let name: (Int) -> String = { [weak c] in c?.name($0) ?? "" }
        let avatar: (Int) -> URL? = { [weak c] in c?.avatar($0) }
        let ids = tiles.map(\.userId)
        grid.render(tiles.compactMap { byId[$0.userId] }, name: name, avatar: avatar, animated: drawnIds != ids && !drawnIds.isEmpty)
        drawnIds = ids
        overflow.pipRoom = pipRoom
        overflow.render(rest.compactMap { byId[$0.userId] }, name: name, avatar: avatar)

        // The speaker page: who spoke last (never: who joined first), only with two or more people.
        let paging = peers.count >= 2
        pager.isScrollEnabled = paging
        if !paging && page != 0 { pager.setContentOffset(.zero, animated: false); page = 0 }
        let speaker = c.activeSpeaker
        if paging, let s = speaker {
            // One tile, handed to whoever speaks now (its video view stays).
            let t = speakerTile ?? GroupTile(userId: s.userId, compact: false, strings: strings)
            if speakerTile == nil {
                speakerPage.addSubview(t)
                speakerTile = t
            }
            t.userId = s.userId
            t.render(s, name: name(s.userId), avatar: avatar(s.userId))
        } else {
            speakerTile?.removeFromSuperview()
            speakerTile = nil
        }
        view.setNeedsLayout()
        syncHint(paging)
    }

    /// The hint fades in 0.2 s after 3 s with the pager, unless the person has ever paged.
    private func syncHint(_ paging: Bool) {
        let wanted = paging && !UserDefaults.standard.bool(forKey: Self.swipedKey)
        if !wanted {
            hintItem?.cancel()
            hintItem = nil
            if hint.alpha > 0 { UIView.animate(withDuration: 0.2) { self.hint.alpha = 0 } }
            return
        }
        guard hintItem == nil, hint.alpha == 0 else { return }
        let item = DispatchWorkItem { [weak self] in
            MainActor.assumeIsolated {
                guard let self else { return }
                UIView.animate(withDuration: 0.2) { self.hint.alpha = 1 }
            }
        }
        hintItem = item
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.hintAfter, execute: item)
    }

    func peopleChanged(joined: [Int], left: [Int], youJoined: Bool) {
        guard isViewLoaded else { return }
        banner.add(joined: joined, left: left, youJoined: youJoined)
    }

    // MARK: - UIScrollViewDelegate

    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
        UserDefaults.standard.set(true, forKey: Self.swipedKey)
        syncHint(false)
    }

    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {
        let h = max(1, scrollView.bounds.height)
        let now = Int((scrollView.contentOffset.y / h).rounded())
        guard now != page else { return }
        page = now
        if controller?.haptics == true { UIImpactFeedbackGenerator(style: .light).impactOccurred() }
    }
}
