import * as Sentry from "@sentry/react-native";
import type { Breadcrumb } from "@sentry/react-native";
import * as Updates from "expo-updates";

import sentryDsn from "../sentry-dsn.json";
import { FIXTURES } from "./config";

/**
 * THE NATIVE HALF OF ERROR REPORTING
 *
 * The web tabs report through the web app's own SDK (next-app's
 * `instrumentation-client.ts`) — they are app.theta.dk in a WebView. This is
 * for everything that is not: the dock, the native Beskeder screens, login,
 * push, and native crashes. Before it, a failure there reached nobody unless
 * a tester thought to send a TestFlight report.
 *
 * Its own Sentry project (`theta-mobile`), so a native crash is not grouped,
 * alerted and quota'd as if it were a browser error.
 *
 * The DSN is public by design (it can only submit events), so it is checked in
 * rather than left to a build variable that could silently be missing. Its one
 * home is `mobile/sentry-dsn.json`: the calls module's config plugin
 * (modules/theta-calls/app.plugin.js) writes the same DSN into the Android
 * manifest and Info.plist, so native Sentry can start before this file runs.
 *
 * INITIALISED ON IMPORT, and `app/_layout.tsx` imports this first, so a module
 * of ours that throws while loading is caught. The native crash handler is
 * started from here too. A crash in native startup before the JS bundle runs
 * is caught only where the calls module starts native Sentry at process start
 * (from that same DSN); elsewhere it is still missed.
 *
 * SYMBOLS: EAS production builds (and `apk`, which extends it) upload the
 * dSYMs, ProGuard mappings and the embedded bundle's source map — see
 * theta-internal/runbooks/error-tracking.md. A JS fix shipped by `eas update` never
 * passes that upload phase: its errors stay minified unless
 * `npx sentry-expo-upload-sourcemaps dist` is run after publishing.
 */
const DSN = sentryDsn.dsn;

/**
 * The same privacy line as the web app's `lib/sentry-shared.ts`, stated rather
 * than left to defaults a future SDK version may change: no identity on the
 * event, no screenshot or view hierarchy (the screen may be somebody's inbox),
 * no session replay (never configured).
 *
 * NO `tracesSampleRate`, NOT EVEN 0. This SDK counts any number as "tracing
 * on" (`hasTracingEnabled` in integrations/default.js): it adds the app-start,
 * frame and stall-tracking integrations and puts `sentry-trace`/`baggage`
 * headers on every request the app makes. Leaving the key out is off.
 */
Sentry.init({
  dsn: DSN,
  // A dev build or the Maestro fixture build is not a member's phone.
  enabled: !__DEV__ && !FIXTURES,
  // The EAS channel the build or update came from: production, preview, …
  // Without one, the SDK's own default.
  environment: Updates.channel || undefined,
  sendDefaultPii: false,
  attachScreenshot: false,
  attachViewHierarchy: false,
  beforeBreadcrumb: withoutQuery,
  // Android kills the activity in the background (low memory) and rebuilds
  // it on reopen; `<NavigationBar>`'s first update lands before the new
  // activity exists and its promise is rejected unhandled. The bar is shown
  // by default anyway: nothing a member sees (THETA-MOBILE-9).
  ignoreErrors: ["Call to function 'ExpoNavigationBar."],
});

/**
 * A request's URL goes on the event as a breadcrumb, and the query string is
 * where a member's words end up — `GET /users?q=<the name they searched>`.
 * The path is enough to see which call it was.
 *
 * Only the JS side: the iOS SDK records its own network breadcrumbs for native
 * crash reports, with a hook the React Native SDK overwrites and no option
 * exposed to turn them off.
 */
function withoutQuery(breadcrumb: Breadcrumb): Breadcrumb {
  const url = breadcrumb.data?.url;
  if (typeof url === "string" && url.includes("?")) {
    return { ...breadcrumb, data: { ...breadcrumb.data, url: url.split("?")[0] } };
  }
  return breadcrumb;
}

export const wrapRoot = Sentry.wrap;
