import * as SecureStore from "expo-secure-store";

/**
 * The stored session token, telling "none stored" from "could not read"
 * (OSO-1657). SecureStore keeps it readable only while the phone is unlocked:
 * a VoIP push can launch the app on a locked phone, and a read refused there
 * is not a sign-out. `unreadable` waits for the app to come to the front.
 */
export type StoredSession = { status: "none" } | { status: "unreadable" } | { status: "found"; token: string };

export async function readStoredSession(key: string): Promise<StoredSession> {
  try {
    const token = await SecureStore.getItemAsync(key);
    return token ? { status: "found", token } : { status: "none" };
  } catch {
    return { status: "unreadable" };
  }
}

/** How many times a launch waits for the app to come to the front before it gives up on the keychain. */
export const LOCKED_RETRIES = 3;

/**
 * What a launch does with what it read: `continue` with the token, show the
 * login (`signedOut`), or `wait` in `loading` for the next `active`. Waiting is
 * only for iOS in the background (the locked launch a VoIP push makes), at most
 * `LOCKED_RETRIES` times: a read that fails in the foreground, on Android
 * (an invalidated Keystore key) or past the cap would otherwise load forever.
 */
export function afterRead(
  stored: StoredSession,
  at: { os: string; appState: string | null | undefined; retries: number },
): "continue" | "signedOut" | "wait" {
  if (stored.status === "found") return "continue";
  if (stored.status === "none") return "signedOut";
  return at.os === "ios" && at.appState !== "active" && at.retries < LOCKED_RETRIES ? "wait" : "signedOut";
}
