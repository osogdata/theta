/**
 * "DER ER EN NY VERSION AF THETA" (OSO-1682): the rules of the feed's update
 * card, pure so scripts/check-app-update.cjs can hold them. `GET /meta` says
 * the newest version live in each store (`latestApp`); the phone compares its
 * own with it, and sends the server nothing about which it runs.
 */

/** The card's × answer, kept on the phone: the version it was shown for, and when. */
export type UpdateDismissal = { version: string; at: number };

/** Closed, it stays away this long while the phone is still behind. */
const SNOOZE_MS = 14 * 24 * 60 * 60_000;

/** `1.0.9` < `1.0.13`, part by part; anything that is not a version is never older. */
export function isOlder(installed: string, latest: string): boolean {
  const a = installed.split(".").map(Number);
  const b = latest.split(".").map(Number);
  if ([...a, ...b].some((n) => !Number.isInteger(n))) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
  }
  return false;
}

/** Whether the card is due: behind the store, and not closed for this version in the last 14 days. */
export function updateDue(installed: string | null, latest: string | null | undefined, dismissed: UpdateDismissal | null, now: number): boolean {
  if (!installed || !latest || !isOlder(installed, latest)) return false;
  return !dismissed || dismissed.version !== latest || now - dismissed.at >= SNOOZE_MS;
}

export type UpdateStore = "appStore" | "googlePlay" | "apk";

/**
 * Where the update is, the first as the button and a second as the small link
 * under it. Android's Play install and the APK from theta.dk are signed with
 * different keys and cannot update each other, so each goes back where it came
 * from: `installer` is ThetaNotify's `installerPackage()`, `undefined` on a
 * build from before it (1.0.13 and older), which cannot tell and offers both.
 */
export function updateStores(os: "ios" | "android", installer: string | null | undefined): UpdateStore[] {
  if (os === "ios") return ["appStore"];
  if (installer === undefined) return ["googlePlay", "apk"];
  return installer === "com.android.vending" ? ["googlePlay"] : ["apk"];
}
