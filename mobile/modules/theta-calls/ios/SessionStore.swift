import Foundation
import Security

/// The module's own copy of the session (R1): a keychain item readable after the first unlock, so a VoIP
/// push on a locked phone can answer. JS writes it (`setSession`) only while `calls` is on, and clears it
/// at sign-out. Also this phone's `deviceId` for the call routes, made once and kept.
/// Safe from any thread: the keychain is.
enum SessionStore {
    struct Session: Codable, Equatable {
        let token: String
        let apiBase: URL
        let locale: String
        let haptics: Bool

        init?(_ d: [String: Any]) {
            guard let token = d["token"] as? String, !token.isEmpty,
                  let base = d["apiBase"] as? String, let apiBase = URL(string: base) else { return nil }
            self.token = token
            self.apiBase = apiBase
            locale = d["locale"] as? String ?? "da"
            haptics = d["haptics"] as? Bool ?? true
        }
    }

    private static let service = "dk.theta.calls"

    static func session() -> Session? {
        read("session").flatMap { try? JSONDecoder().decode(Session.self, from: $0) }
    }

    /// nil clears it.
    static func save(_ s: Session?) {
        let data = s.flatMap { try? JSONEncoder().encode($0) }
        if data == read("session") { return }
        write("session", data)
    }

    /// `ios-<UUID>`, the same for every call from this install.
    static var deviceId: String {
        if let d = read("device"), let id = String(data: d, encoding: .utf8) { return id }
        let id = "ios-\(UUID().uuidString)"
        write("device", Data(id.utf8))
        return id
    }

    private static func query(_ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
    }

    private static func read(_ account: String) -> Data? {
        var q = query(account)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess else { return nil }
        return out as? Data
    }

    private static func write(_ account: String, _ data: Data?) {
        SecItemDelete(query(account) as CFDictionary)
        guard let data else { return }
        var q = query(account)
        q[kSecValueData as String] = data
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(q as CFDictionary, nil)
    }
}
