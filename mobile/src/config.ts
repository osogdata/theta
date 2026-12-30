import * as Application from "expo-application";
import Constants from "expo-constants";
import * as Updates from "expo-updates";
import { Platform } from "react-native";

/**
 * The Theta instance the shell wraps. `EXPO_PUBLIC_THETA_URL` wins so a dev
 * build can point at stage (`EXPO_PUBLIC_THETA_URL=https://stage.theta.dk
 * pnpm start`); otherwise `extra.thetaUrl` from app.json, i.e. prod.
 */
export const THETA_URL: string = (
  process.env.EXPO_PUBLIC_THETA_URL ??
  (Constants.expoConfig?.extra?.thetaUrl as string | undefined) ??
  "https://app.theta.dk"
).replace(/\/$/, "");

export const THETA_ORIGIN = new URL(THETA_URL).origin;

/**
 * Hosts a WebView may navigate to without being bounced out to the system
 * browser. MitID login goes through Idura's broker and must stay IN the
 * WebView, or the session cookie it ends with lands in Safari instead of here.
 */
const IN_APP_HOSTS = [/\.idura\.broker$/, /\.criipto\.id$/, /(^|\.)mitid\.dk$/];

export function staysInApp(url: string): boolean {
  if (url.startsWith("about:") || url.startsWith("data:") || url.startsWith("blob:")) return true;
  try {
    const u = new URL(url);
    return u.origin === THETA_ORIGIN || IN_APP_HOSTS.some((re) => re.test(u.hostname));
  } catch {
    return false;
  }
}

/** Appended to the WebView's user agent; the web app can sniff it (step 2 of the plan). */
export const USER_AGENT_SUFFIX = "ThetaApp/1";

/**
 * What Giv feedback's unticked "Send teknisk info med" box offers to send
 * (OSO-794, app/feedback.tsx) — never in the user agent, so nothing leaves
 * the phone without the tick. The native version and build number, not
 * app.json's `version` (EAS bumps only the build), and the EAS Update it runs.
 */
const os = Platform.OS === "ios" ? "iOS" : Platform.OS === "android" ? "Android API" : Platform.OS;
export const APP_CLIENT_INFO = [
  `${os} ${Platform.Version}`,
  `app ${Application.nativeApplicationVersion ?? "?"} (${Application.nativeBuildVersion ?? "?"})`,
  Updates.updateId?.slice(0, 8),
].filter(Boolean).join(" · ");

/**
 * The build and the EAS Update it runs, for the "App" row of /om's version
 * card: `bridge.ts` puts it on `<html data-native-app>`, where the page reads
 * it. WebView errors sent to Sentry can include the validated app version,
 * build and short update ID as tags, not the timestamp or raw attribute.
 */
export const APP_VERSION = {
  version: `${Application.nativeApplicationVersion ?? "?"} (${Application.nativeBuildVersion ?? "?"})`,
  update: Updates.updateId?.slice(0, 8) ?? null,
  builtAt: Updates.createdAt?.toISOString() ?? null,
};

/**
 * Fixture mode — the DM screens on fixture data, no session, no web tabs:
 * `pnpm web` for layout work, and the `e2e-test` build profile
 * (EXPO_PUBLIC_DM_FIXTURES=1) that the Maestro flows in .maestro/ drive.
 */
export const FIXTURES = Platform.OS === "web" || process.env.EXPO_PUBLIC_DM_FIXTURES === "1";

/**
 * App Store screenshots (the `store-screenshots` build profile, flows in
 * .maestro-store/): fixture mode with the dock, and without the posts that
 * exist to test an edge case (src/post/fixtures.ts `testCase`).
 */
export const STORE_SHOTS = FIXTURES && process.env.EXPO_PUBLIC_STORE_SHOTS === "1";

/**
 * The MitID tab test (the `e2e-mitid-tab` build profiles, flows in
 * .maestro-mitid/, Android): fixture data, but the MitID button opens a real
 * browser tab on the website (src/settings/mitid.ts). `MITID_TAB_LEGACY` opens
 * it the old way, in a task of its own, to show what the test catches.
 */
export const MITID_TAB_E2E = FIXTURES && process.env.EXPO_PUBLIC_MITID_TAB_E2E === "1";
export const MITID_TAB_LEGACY = MITID_TAB_E2E && process.env.EXPO_PUBLIC_MITID_TAB_LEGACY === "1";
