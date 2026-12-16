/**
 * The store listings for `dk.theta.app` (theta-internal/mobile/app-store-release.md:
 * App Store Connect id 6815147326). Here, without React, so the app's update
 * card (mobile/src/screens/FeedPrompts.tsx, OSO-1682) links the same pages.
 */
export const APP_STORE_URL = "https://apps.apple.com/dk/app/id6815147326";
export const PLAY_STORE_URL = "https://play.google.com/store/apps/details?id=dk.theta.app";

/**
 * The Android app for a phone without Google Play (OSO-1176): the `apk` build
 * profile in `mobile/eas.json`, uploaded over this one file at each store
 * release (theta-internal/mobile/app-store-release.md, "APK"). A fixed address, so the page
 * never has to know the version.
 */
export const APK_URL = "https://cdn.theta.dk/theta-app-uploads/app/theta.apk";

/**
 * Every way to get Theta, with a guide for each (OSO-1176). Here and not in
 * `GetTheApp`, a client module, because /om reads it on the server.
 */
export const GET_THE_APP_PATH = "/hent-appen";
