import Foundation

/// The group call's pure rules (spec §7, iOS ref §4), as the web's gridLayout.ts and Lobby.tsx.
enum GridLayout {
    struct Remote: Equatable {
        var userId: Int
        var joinedAt: Date
        var lastSpokeAt: Date?
    }

    /// The `max` who spoke last (never: last; ties: who joined first) get tiles, shown in join order;
    /// the rest go in the overflow strip, in join order.
    static func pickTiles(_ r: [Remote], max: Int = 6) -> (grid: [Remote], overflow: [Remote]) {
        let joined = r.enumerated().sorted { a, b in
            a.element.joinedAt != b.element.joinedAt ? a.element.joinedAt < b.element.joinedAt : a.offset < b.offset
        }.map(\.element)
        let ranked = joined.enumerated().sorted { a, b in
            switch (a.element.lastSpokeAt, b.element.lastSpokeAt) {
            case let (x?, y?) where x != y: return x > y
            case (.some, nil): return true
            case (nil, .some): return false
            default: return a.offset < b.offset
            }
        }
        let top = Set(ranked.prefix(Swift.max(0, max)).map(\.element.userId))
        return (joined.filter { top.contains($0.userId) }, joined.filter { !top.contains($0.userId) })
    }

    /// Tiles per row, two at most; two are stacked; a lone tile in its row is full width.
    static func gridShape(_ n: Int) -> [Int] {
        if n == 2 { return [1, 1] }
        return stride(from: n, to: 0, by: -2).map { Swift.min(2, $0) }
    }

    /// The round picture of a tile without video.
    static func avatarSize(tileWidth: Double) -> Double {
        if tileWidth > 180 { return 112 }
        if tileWidth > 102 { return 96 }
        return tileWidth - 36
    }

    /// Only a publication without a track waits: someone who publishes nothing (mic and camera off) has
    /// media, and never gets "Kan ikke modtage lyd og video fra …" (the web's group bug).
    static func hasMedia(publications: Int, withTrack: Int) -> Bool {
        publications == 0 || withTrack > 0
    }

    /// The lobby's status line: who is in the call (a running one), else the starter's line until the
    /// names are known (never an empty list); else who will be rung, or notified when the bell is off or
    /// the group is too big. `key` is a `CallStrings` key, `names` its list.
    static func lobbyStatus(
        ringOn: Bool, members: [String], memberCount: Int, inCall: [String], running: Bool = false, starter: String? = nil
    ) -> (key: String, names: [String]) {
        if !inCall.isEmpty { return ("inCall", inCall) }
        if running { return ("someoneStarted", [starter ?? ""]) }
        if !ringOn || memberCount > CallConstants.groupRingMaxMembers { return ("notified", members) }
        return ("ringingAll", members)
    }

    enum Bell: Equatable { case hidden, disabled, on, off }

    /// Hidden while a call is running (Deltag joins it); drawn disabled above eight members.
    static func bell(ringOn: Bool, memberCount: Int, running: Bool) -> Bell {
        if running { return .hidden }
        if memberCount > CallConstants.groupRingMaxMembers { return .disabled }
        return ringOn ? .on : .off
    }

    /// The create's `ring` field: nil for a join, false (notify) above eight members or with the bell off.
    static func ring(ringOn: Bool, memberCount: Int, running: Bool) -> Bool? {
        if running { return nil }
        return ringOn && memberCount <= CallConstants.groupRingMaxMembers
    }

    enum StartButton: Equatable { case start, join, full }

    /// "Start opkald", "Deltag", or "Opkaldet er fuldt" at 16 joined or once the server said `callFull`.
    static func startButton(running: Bool, joinedCount: Int, refusedFull: Bool) -> StartButton {
        if refusedFull || (running && joinedCount >= CallConstants.callMaxParticipants) { return .full }
        return running ? .join : .start
    }
}

/// The participant sheet's drag (iOS ref §4.6): `progress` 0 is the controls, 1 the list.
enum SheetMotion {
    static let pivot = 0.2

    private static func clamp(_ p: Double) -> Double { min(1, max(0, p)) }

    /// 1 → 0.1 up to the pivot, then 0.1.
    static func controlsAlpha(_ p: Double) -> Double {
        let p = clamp(p)
        return p >= pivot ? 0.1 : 1 - 0.9 * p / pivot
    }

    /// Nothing before the pivot, then 0.1 → 1.
    static func listAlpha(_ p: Double) -> Double {
        let p = clamp(p)
        return p < pivot ? 0 : 0.1 + 0.9 * (p - pivot) / (1 - pivot)
    }

    /// 25 pt down at the pivot, in place when open.
    static func listOffset(_ p: Double) -> Double {
        let p = clamp(p)
        return p <= pivot ? 25 : 25 * (1 - (p - pivot) / (1 - pivot))
    }

    /// On release (velocity in pt/s, positive upward): ≥ 500 up expands, over 200 goes its way, else the nearest.
    static func expands(progress: Double, upwardVelocity v: Double) -> Bool {
        if v >= Double(CallConstants.flingMinVelocity) { return true }
        if abs(v) > 200 { return v > 0 }
        return progress >= 0.5
    }

    /// Half the screen, more for a longer list, up to two thirds.
    static func expandedHeight(screen: Double, content: Double) -> Double {
        min(screen * 2 / 3, max(screen / 2, content))
    }
}
