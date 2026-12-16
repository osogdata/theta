import ExpoModulesCore

/// The JS surface (index.ts). Functions run on the JS thread: the session goes to the keychain, and what
/// JS reads of the call comes from `JSBridge`, never from the main-actor `CallCenter`.
public class ThetaCallsModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ThetaCalls")

    Events("callState", "voipToken", "openConversation", "callEnded")

    OnCreate {
      JSBridge.shared.setEmitter(self) { [weak self] name, body in self?.sendEvent(name, body) }
    }

    OnDestroy {
      JSBridge.shared.clearEmitter(self)
    }

    // R1: `{token, apiBase, locale, haptics}` while `calls` is on, null otherwise and at sign-out.
    Function("setSession") { (s: [String: Any]?) in
      SessionStore.save(s.flatMap { SessionStore.Session($0) })
    }

    // A 1:1 call through CallKit, or a group's lobby; the live call's own conversation brings it back;
    // another one rejects with the code `alreadyInCall`.
    AsyncFunction("startCall") { (opts: [String: Any]) async throws in
      let conversationId = (opts["conversationId"] as? NSNumber)?.intValue ?? 0
      let media: Media = (opts["media"] as? String) == "video" ? .video : .audio
      let isGroup = (opts["isGroup"] as? Bool) ?? false
      try await ThetaCallsModule.onMain { try CallCenter.shared.startCall(conversationId: conversationId, media: media, isGroup: isGroup) }
    }

    // "Tilbage" to the live call, else the group's lobby with "Deltag" for that running call.
    AsyncFunction("joinCall") { (opts: [String: Any]) async throws in
      let callId = (opts["callId"] as? NSNumber)?.intValue ?? 0
      let conversationId = (opts["conversationId"] as? NSNumber)?.intValue ?? 0
      try await ThetaCallsModule.onMain { try CallCenter.shared.joinCall(callId: callId, conversationId: conversationId) }
    }

    // The app navigated while the call is full screen: the call shrinks to its window (spec §6.7).
    AsyncFunction("minimise") { () async throws in
      try await ThetaCallsModule.onMain { CallCenter.shared.minimiseForNavigation() }
    }

    Function("callCapabilities") { () -> [String] in ["calls"] }

    Function("currentCall") { () -> [String: Any]? in JSBridge.shared.currentCall }

    Function("currentVoipToken") { () -> [String: Any]? in JSBridge.shared.voipToken }

    // The last call that reached active, if it ended within 30 minutes; cleared as it is read (the
    // feedback prompt asks once).
    Function("takeEndedCall") { () -> [String: Any]? in EndedCall.take(UserDefaults.standard, now: Date())?.body }
  }

  /// Runs on the main actor; a `CallRefusal` reaches JS as a rejection with its `code`.
  private static func onMain(_ work: @escaping @MainActor @Sendable () throws -> Void) async throws {
    do {
      try await MainActor.run { try work() }
    } catch let r as CallRefusal {
      throw Exception(name: r.rawValue, description: "ThetaCalls: \(r.rawValue)", code: r.rawValue)
    }
  }
}
