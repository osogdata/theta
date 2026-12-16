import Foundation

/// The native strings: `ios/Resources/CallStrings.json`, generated from
/// src/i18n/messages/callsNative.ts (R4). The locale is the account's.
struct CallStrings {
    private let table: [String: String]
    private let fallback: [String: String]

    init(json: Data, locale: String) {
        let all = (try? JSONSerialization.jsonObject(with: json) as? [String: [String: String]]) ?? [:]
        fallback = all["da"] ?? [:]
        table = all[locale] ?? fallback
    }

    func callAsFunction(_ key: String, _ args: CVarArg...) -> String {
        guard let format = table[key] ?? fallback[key] else {
            assertionFailure("unknown call string \(key)")
            return key
        }
        return args.isEmpty ? format : String(format: format, arguments: args)
    }

    /// "A", "A og B", "A, B og C", "A, B og 2 andre" (the web's `nameList`).
    func names(_ list: [String]) -> String {
        switch list.count {
        case 0: return ""
        case 1: return list[0]
        case 2: return "\(list[0]) \(self("and")) \(list[1])"
        case 3: return "\(list[0]), \(list[1]) \(self("and")) \(list[2])"
        default: return "\(list[0]), \(list[1]) \(self("and")) \(self("andOthers", list.count - 2))"
        }
    }
}
