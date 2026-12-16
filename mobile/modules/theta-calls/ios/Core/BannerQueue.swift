import Foundation

/// "Anna og Bo deltager nu" (§7.4): one kind per banner, its people in the order they came.
struct Banner: Equatable {
    enum Kind: Equatable { case joined, left }
    let kind: Kind
    /// User ids; the screen names them (`CallStrings.names`), with a picture for one.
    let people: [Int]
}

/// The join and leave banners: one at a time, what arrives before `next()` batched into one banner per
/// kind, in the order the kinds first came. Nothing before you joined: the people already there are not news.
struct BannerQueue {
    private var pending: [Banner.Kind: [Int]] = [:]
    private var order: [Banner.Kind] = []

    mutating func add(joined: [Int], left: [Int], youJoined: Bool) {
        guard youJoined else { return }
        put(.joined, joined)
        put(.left, left)
    }

    mutating func next() -> Banner? {
        guard !order.isEmpty else { return nil }
        let kind = order.removeFirst()
        let people = pending.removeValue(forKey: kind) ?? []
        return Banner(kind: kind, people: people)
    }

    var isEmpty: Bool { order.isEmpty }

    private mutating func put(_ kind: Banner.Kind, _ ids: [Int]) {
        guard !ids.isEmpty else { return }
        if pending[kind] == nil { order.append(kind) }
        pending[kind, default: []].append(contentsOf: ids)
    }
}
