import { requireOptionalNativeModule } from "expo";

/**
 * ANDROID'S SHEET OF SAVED LOGINS (Credential Manager): what Google
 * recommends a login screen opens with. The logins saved in the phone's
 * password services (Google's, and from Android 14 any other chosen under
 * Passwords and autofill) slide up from the bottom; one tap and the
 * fingerprint hand the app the address and the password. With none saved,
 * nothing shows. The site and the app share their saved logins
 * (next-app/lib/appLinks.ts, `get_login_creds`).
 *
 * iOS needs no sheet: its keyboard offers the saved login on the address
 * field (`webcredentials:` in app.json).
 *
 * PASSKEYS (OSO-2226), both platforms: the server's WebAuthn options go in
 * as JSON and the credential comes back as WebAuthn's JSON, which the server
 * reads as it reads a browser's (src/auth/passkeys.ts). The relying party is
 * the site, so a passkey made in the app works on the site too. The sign-in
 * is "autofill only" (D3): on Android the account's passkeys join the saved
 * logins' sheet (`pickSavedLoginOrPasskey`); on iOS the address field's
 * keyboard offers them (`startPasskeyAutofill`).
 *
 * Null on the web (`pnpm web`), in Expo Go and on builds before it; a
 * function a build does not have yet is missing.
 */
export type PasskeyAnswer = { json: string } | { error: "cancelled" | "none" | "failed"; message?: string };

type ThetaCredentials = {
  /** Android. */
  pickSavedLogin?(): Promise<{ id: string; password: string } | null>;
  /** Android: the same sheet, with the passkeys the request options allow. */
  pickSavedLoginOrPasskey?(passkeyRequestJson: string): Promise<{ id: string; password: string } | { passkey: string } | null>;
  /** Closes the sheet if it is up (the login screen is gone); its promise resolves null. */
  cancelPick?(): void;
  /** Android: this phone can use passkeys (API 28+, and Google Play services before Android 14). Absent: assume so. */
  passkeysSupported?(): boolean;
  /** How this phone unlocks a passkey, when it has a biometry set up: the setup's button names it ("Brug Face ID"). */
  biometry?(): "faceId" | "touchId" | "fingerprint" | null;
  createPasskey?(creationOptionsJson: string): Promise<PasskeyAnswer>;
  getPasskey?(requestOptionsJson: string): Promise<PasskeyAnswer>;
  /** iOS: offered in the keyboard over a `username` field until picked or cancelled. */
  startPasskeyAutofill?(requestOptionsJson: string): Promise<PasskeyAnswer>;
  cancelPasskeyAutofill?(): void;
};

export default requireOptionalNativeModule<ThetaCredentials>("ThetaCredentials");
