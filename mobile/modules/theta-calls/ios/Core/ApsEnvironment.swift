import Foundation

enum ApsEnvironment {
    /// `"sandbox"` for a profile with `aps-environment` = `development`; `"production"`
    /// for anything else, including no profile (App Store, TestFlight) (R6).
    static func parse(mobileprovision: Data?) -> String {
        guard let data = mobileprovision,
              let start = data.range(of: Data("<?xml".utf8)),
              let end = data.range(of: Data("</plist>".utf8), in: start.lowerBound..<data.endIndex),
              let plist = try? PropertyListSerialization.propertyList(from: data[start.lowerBound..<end.upperBound], format: nil) as? [String: Any],
              let ent = plist["Entitlements"] as? [String: Any],
              ent["aps-environment"] as? String == "development" else { return "production" }
        return "sandbox"
    }
}
