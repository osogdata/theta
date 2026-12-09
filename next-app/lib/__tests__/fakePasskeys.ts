import { vi } from "vitest";

/**
 * A browser with passkeys, for jsdom (which has none): `PublicKeyCredential`
 * and `navigator.credentials` whose `create` and `get` answer fixed bytes, so
 * a test sees exactly what the page sends the server. `cancel()` makes the
 * next prompt end as a person closing it does.
 */
const bytes = (...values: number[]) => new Uint8Array(values).buffer;

export function installFakePasskeys({ autofill = false }: { autofill?: boolean } = {}) {
  const PublicKeyCredential = function PublicKeyCredential() {} as unknown as typeof window.PublicKeyCredential;
  Object.assign(PublicKeyCredential, { isConditionalMediationAvailable: () => Promise.resolve(autofill) });
  Object.defineProperty(window, "PublicKeyCredential", { configurable: true, value: PublicKeyCredential });
  let cancelNext = false;
  const credential = (response: object) => ({
    id: "AQID",
    rawId: bytes(1, 2, 3),
    type: "public-key",
    authenticatorAttachment: "platform",
    response,
    getClientExtensionResults: () => ({}),
  });
  const refuse = () => {
    cancelNext = false;
    return Promise.reject(new DOMException("The operation either timed out or was not allowed.", "NotAllowedError"));
  };
  const create = vi.fn<(options: CredentialCreationOptions) => Promise<unknown>>(() =>
    cancelNext
      ? refuse()
      : Promise.resolve(
          credential({ clientDataJSON: bytes(4), attestationObject: bytes(5), getTransports: () => ["internal"] }),
        ),
  );
  const get = vi.fn((options: CredentialRequestOptions) =>
    cancelNext
      ? refuse()
      : options.mediation === "conditional" && options.signal?.aborted
        ? Promise.reject(new DOMException("Aborted", "AbortError"))
        : Promise.resolve(
            credential({ clientDataJSON: bytes(4), authenticatorData: bytes(6), signature: bytes(7), userHandle: bytes(8) }),
          ),
  );
  Object.defineProperty(navigator, "credentials", { configurable: true, value: { create, get } });
  return {
    create,
    get,
    cancel: () => {
      cancelNext = true;
    },
    remove: () => {
      Reflect.deleteProperty(window, "PublicKeyCredential");
      Reflect.deleteProperty(navigator, "credentials");
    },
  };
}

/** The JSON the page sends for the fake assertion above. */
export const FAKE_ASSERTION = {
  id: "AQID",
  rawId: "AQID",
  type: "public-key",
  response: { clientDataJSON: "BA", authenticatorData: "Bg", signature: "Bw", userHandle: "CA" },
  authenticatorAttachment: "platform",
  clientExtensionResults: {},
};

/** The JSON the page sends for the fake new passkey above. */
export const FAKE_REGISTRATION = {
  id: "AQID",
  rawId: "AQID",
  type: "public-key",
  response: { clientDataJSON: "BA", attestationObject: "BQ", transports: ["internal"] },
  authenticatorAttachment: "platform",
  clientExtensionResults: {},
};

/** Request options as the server sends them (base64url byte strings). */
export const REQUEST_OPTIONS = { challenge: "AAEC", rpId: "app.theta.dk", allowCredentials: [{ id: "AQID", type: "public-key" }], userVerification: "required" };
export const CREATION_OPTIONS = {
  rp: { id: "app.theta.dk", name: "Theta" },
  user: { id: "Nw", name: "a@example.org", displayName: "Anna" },
  challenge: "AAEC",
  pubKeyCredParams: [{ alg: -7, type: "public-key" }],
  excludeCredentials: [{ id: "CQ", type: "public-key" }],
};
