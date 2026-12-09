import AuthenticationServices
import ExpoModulesCore
import UIKit

/**
 * PASSKEYS ON THE IPHONE (OSO-2226): see modules/theta-credentials/index.ts.
 * The server's WebAuthn options (JSON) in, the credential as WebAuthn's JSON
 * out, so the backend reads the app's passkeys exactly as the browser's. The
 * relying party is the site (`webcredentials:` in app.json), so a passkey
 * made in the app works on the site and the other way round.
 *
 * Each call resolves { json } or { error: "cancelled" | "none" | "failed",
 * message }; nothing rejects.
 */
public class ThetaCredentialsModule: Module {
  /** The sheet up now (one at a time), and the email field's quiet AutoFill request. */
  private var current: PasskeyRequest?
  private var autofill: PasskeyRequest?

  public func definition() -> ModuleDefinition {
    Name("ThetaCredentials")

    AsyncFunction("createPasskey") { (requestJson: String, promise: Promise) in
      self.autofill?.cancel()
      self.autofill = nil
      self.current?.cancel()
      self.current = PasskeyRequest.registration(requestJson, promise: promise)
      self.current?.start(autoFill: false)
    }.runOnQueue(.main)

    AsyncFunction("getPasskey") { (requestJson: String, promise: Promise) in
      self.autofill?.cancel()
      self.autofill = nil
      self.current?.cancel()
      self.current = PasskeyRequest.assertion(requestJson, promise: promise)
      self.current?.start(autoFill: false)
    }.runOnQueue(.main)

    // The login's email field offers the account's passkeys in the keyboard's
    // QuickType bar while it is up (D3, "autofill only"). Resolves when one is
    // picked; `cancelPasskeyAutofill` ends it (resolves { error: "cancelled" }).
    AsyncFunction("startPasskeyAutofill") { (requestJson: String, promise: Promise) in
      self.autofill?.cancel()
      self.autofill = PasskeyRequest.assertion(requestJson, promise: promise)
      self.autofill?.start(autoFill: true)
    }.runOnQueue(.main)

    Function("cancelPasskeyAutofill") {
      DispatchQueue.main.async {
        self.autofill?.cancel()
        self.autofill = nil
      }
    }
  }
}

/** One request to AuthenticationServices, kept alive until it answers. */
final class PasskeyRequest: NSObject, ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
  private let request: ASAuthorizationRequest?
  private let promise: Promise
  private var controller: ASAuthorizationController?
  private var done = false
  /** Itself, while the controller (which holds its delegate weakly) runs. */
  private var keep: PasskeyRequest?

  private init(request: ASAuthorizationRequest?, promise: Promise) {
    self.request = request
    self.promise = promise
  }

  static func registration(_ json: String, promise: Promise) -> PasskeyRequest {
    guard
      let options = parse(json),
      let challenge = b64url(options["challenge"] as? String),
      let rp = options["rp"] as? [String: Any],
      let rpId = rp["id"] as? String,
      let user = options["user"] as? [String: Any],
      let userId = b64url(user["id"] as? String),
      let name = user["name"] as? String
    else { return PasskeyRequest(request: nil, promise: promise) }
    let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: rpId)
    let request = provider.createCredentialRegistrationRequest(challenge: challenge, name: name, userID: userId)
    request.userVerificationPreference = .required
    return PasskeyRequest(request: request, promise: promise)
  }

  static func assertion(_ json: String, promise: Promise) -> PasskeyRequest {
    guard
      let options = parse(json),
      let challenge = b64url(options["challenge"] as? String),
      let rpId = options["rpId"] as? String
    else { return PasskeyRequest(request: nil, promise: promise) }
    let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: rpId)
    let request = provider.createCredentialAssertionRequest(challenge: challenge)
    request.userVerificationPreference = .required
    let allowed = (options["allowCredentials"] as? [[String: Any]]) ?? []
    request.allowedCredentials = allowed.compactMap { b64url($0["id"] as? String) }.map {
      ASAuthorizationPlatformPublicKeyCredentialDescriptor(credentialID: $0)
    }
    return PasskeyRequest(request: request, promise: promise)
  }

  func start(autoFill: Bool) {
    guard let request else { return finish(["error": "failed", "message": "options"]) }
    let controller = ASAuthorizationController(authorizationRequests: [request])
    controller.delegate = self
    controller.presentationContextProvider = self
    self.controller = controller
    keep = self
    if autoFill {
      controller.performAutoFillAssistedRequests()
    } else {
      controller.performRequests()
    }
  }

  func cancel() {
    if done { return }
    controller?.cancel()
    finish(["error": "cancelled", "message": ""])
  }

  private func finish(_ value: [String: Any]) {
    if done { return }
    done = true
    promise.resolve(value)
    controller = nil
    keep = nil
  }

  func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
    let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap { $0.windows }
    return windows.first { $0.isKeyWindow } ?? windows.first ?? ASPresentationAnchor()
  }

  func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
    if let made = authorization.credential as? ASAuthorizationPlatformPublicKeyCredentialRegistration {
      var response: [String: Any] = [
        "clientDataJSON": b64urlString(made.rawClientDataJSON),
        "transports": ["internal", "hybrid"],
      ]
      if let attestation = made.rawAttestationObject { response["attestationObject"] = b64urlString(attestation) }
      return finish(["json": encode(credential(id: made.credentialID, response: response))])
    }
    if let used = authorization.credential as? ASAuthorizationPlatformPublicKeyCredentialAssertion {
      var response: [String: Any] = [
        "clientDataJSON": b64urlString(used.rawClientDataJSON),
        "authenticatorData": b64urlString(used.rawAuthenticatorData),
        "signature": b64urlString(used.signature),
      ]
      if !used.userID.isEmpty { response["userHandle"] = b64urlString(used.userID) }
      return finish(["json": encode(credential(id: used.credentialID, response: response))])
    }
    finish(["error": "failed", "message": "credential"])
  }

  func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
    let code = (error as? ASAuthorizationError)?.code
    let kind = code == .canceled ? "cancelled" : "failed"
    finish(["error": kind, "message": error.localizedDescription])
  }
}

private func credential(id: Data, response: [String: Any]) -> [String: Any] {
  [
    "id": b64urlString(id),
    "rawId": b64urlString(id),
    "type": "public-key",
    "response": response,
    "authenticatorAttachment": "platform",
    "clientExtensionResults": [String: Any](),
  ]
}

private func parse(_ json: String) -> [String: Any]? {
  guard let data = json.data(using: .utf8) else { return nil }
  return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
}

private func encode(_ value: [String: Any]) -> String {
  guard let data = try? JSONSerialization.data(withJSONObject: value) else { return "{}" }
  return String(data: data, encoding: .utf8) ?? "{}"
}

private func b64url(_ text: String?) -> Data? {
  guard var s = text else { return nil }
  s = s.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
  while s.count % 4 != 0 { s += "=" }
  return Data(base64Encoded: s)
}

private func b64urlString(_ data: Data) -> String {
  data.base64EncodedString()
    .replacingOccurrences(of: "+", with: "-")
    .replacingOccurrences(of: "/", with: "_")
    .replacingOccurrences(of: "=", with: "")
}
