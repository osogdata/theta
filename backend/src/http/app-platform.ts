/**
 * WHICH OF THE APPS SENT A REQUEST, from the User-Agent the app sets
 * (mobile/src/auth/http.ts: `Theta-app/<version> (<ios|android> <os version>)`).
 * Null for anything else: the website, a browser, a script.
 *
 * Read by the request log (`platform` on every line from the app) and by
 * MitID's app switch (`appSwitchPlatform`), so the two cannot disagree.
 */
export type AppPlatform = "ios" | "android";

export function appPlatform(userAgent: string | undefined): AppPlatform | null {
  const m = /^Theta-app\/\S+ \((ios|android)\b/i.exec(userAgent ?? "");
  return m ? (m[1]!.toLowerCase() as AppPlatform) : null;
}
