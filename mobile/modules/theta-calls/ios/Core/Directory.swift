import Foundation

/// The subset of `Conversation` the native side needs: names and avatars (R15).
struct Avatar: Decodable, Equatable {
    let small: String
    let medium: String
    let large: String
}

struct Directory: Decodable, Equatable {
    struct User: Decodable, Equatable {
        let id: Int
        let name: String?
        let avatar: Avatar
    }
    struct Seat: Decodable, Equatable {
        let user: User
        let isSelf: Bool
    }
    struct ActiveCall: Decodable, Equatable {
        let id: Int
        let media: Media
        let kind: Call.Kind
        let participantCount: Int
        let startedBy: Int?
        let joined: Bool
    }

    let id: Int
    var name: String?
    let isGroup: Bool
    let participantCount: Int
    let avatar: Avatar
    let participants: [Seat]
    let activeCall: ActiveCall?

    /// The thread's own name, else the other people's names.
    func title(strings: CallStrings, names: (Seat) -> String) -> String {
        if let name, !name.isEmpty { return name }
        return strings.names(participants.filter { !$0.isSelf }.map(names))
    }
}
