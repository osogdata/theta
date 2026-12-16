const { withAndroidManifest, withInfoPlist, withPodfile } = require("expo/config-plugins");

const BACKGROUND_MODES = ["voip", "audio"];
const POD_SOURCES = ["source 'https://cdn.cocoapods.org/'", "source 'https://github.com/livekit/podspecs.git'"];

// Spike section 4, spec 6.3. Non-Telecom: a microphone and camera foreground service, no phone-call type.
const CALL_PERMISSIONS = [
  "android.permission.RECORD_AUDIO",
  "android.permission.CAMERA",
  "android.permission.POST_NOTIFICATIONS",
  "android.permission.USE_FULL_SCREEN_INTENT",
  "android.permission.FOREGROUND_SERVICE",
  "android.permission.FOREGROUND_SERVICE_MICROPHONE",
  "android.permission.FOREGROUND_SERVICE_CAMERA",
  "android.permission.WAKE_LOCK",
  "android.permission.BLUETOOTH_CONNECT",
  "android.permission.MODIFY_AUDIO_SETTINGS",
  "android.permission.VIBRATE",
];
const FORBIDDEN = [
  "android.permission.MANAGE_OWN_CALLS",
  "android.permission.FOREGROUND_SERVICE_PHONE_CALL",
  "android.permission.FOREGROUND_SERVICE_DATA_SYNC",
];

/**
 * The call permissions as uses-permission, once each; the app's own stay.
 * Throws when a forbidden one is present or the app blocks one of ours.
 */
function addCallPermissions(manifest, blocked = []) {
  const mine = manifest.manifest;
  const have = mine["uses-permission"] ?? [];
  const names = have.map((p) => p.$["android:name"]);
  const forbidden = FORBIDDEN.filter((f) => names.includes(f));
  if (forbidden.length) throw new Error(`theta-calls: forbidden permission in the manifest: ${forbidden.join(", ")}`);
  const blockedOurs = CALL_PERMISSIONS.filter((p) => blocked.includes(p));
  if (blockedOurs.length) throw new Error(`theta-calls: android.blockedPermissions blocks ${blockedOurs.join(", ")}`);
  const missing = CALL_PERMISSIONS.filter((p) => !names.includes(p));
  mine["uses-permission"] = [...have, ...missing.map((p) => ({ $: { "android:name": p } }))];
  return manifest;
}

// LiveKit's own manifest declares a screen-share service (type mediaProjection) and its permission. Calls never
// share a screen, and Play asks for a declaration of every foreground service type the app ships, so both go.
const LIVEKIT_SCREEN_CAPTURE = "io.livekit.android.room.track.screencapture.ScreenCaptureService";
const LIVEKIT_SCREEN_CAPTURE_PERMISSION = "android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION";

/** `tools:node="remove"` for LiveKit's screen-capture service and its permission, once each. */
function removeScreenCapture(manifest) {
  const mine = manifest.manifest;
  mine.$ = { ...mine.$, "xmlns:tools": "http://schemas.android.com/tools" };
  const removal = (name) => ({ $: { "android:name": name, "tools:node": "remove" } });
  const others = (list, name) => (list ?? []).filter((e) => e.$?.["android:name"] !== name);
  mine["uses-permission"] = [...others(mine["uses-permission"], LIVEKIT_SCREEN_CAPTURE_PERMISSION), removal(LIVEKIT_SCREEN_CAPTURE_PERMISSION)];
  const app = mine.application?.[0] ?? {};
  app.service = [...others(app.service, LIVEKIT_SCREEN_CAPTURE), removal(LIVEKIT_SCREEN_CAPTURE)];
  mine.application = [app, ...(mine.application?.slice(1) ?? [])];
  return manifest;
}

// Native Sentry (SentryBoot.kt) reads its DSN here; mobile/sentry-dsn.json is the one source (mobile/src/sentry.ts reads it too).
const SENTRY_DSN_META = "dk.theta.calls.SENTRY_DSN";

/** The DSN as the application's meta-data, once; no DSN removes ours. */
function addSentryDsnMeta(manifest, dsn) {
  const mine = manifest.manifest;
  const app = mine.application?.[0] ?? {};
  const others = (app["meta-data"] ?? []).filter((m) => m.$?.["android:name"] !== SENTRY_DSN_META);
  app["meta-data"] = dsn ? [...others, { $: { "android:name": SENTRY_DSN_META, "android:value": dsn } }] : others;
  mine.application = [app, ...(mine.application?.slice(1) ?? [])];
  return manifest;
}

/** UIBackgroundModes plus voip and audio, once each; what was there stays. */
function addBackgroundModes(plist) {
  const modes = Array.isArray(plist.UIBackgroundModes) ? plist.UIBackgroundModes : [];
  return { ...plist, UIBackgroundModes: [...new Set([...modes, ...BACKGROUND_MODES])] };
}

/**
 * The app's Sentry DSN from `mobile/sentry-dsn.json` (`{ "dsn": "..." }`, also read by src/sentry.ts), for
 * the native Sentry that starts before JS. Null without the file, with no `dsn`, or in the fixtures build
 * (`EXPO_PUBLIC_DM_FIXTURES=1`), which reports nothing.
 */
function sentryDsn(env = process.env, read = () => require("../../sentry-dsn.json")) {
  if (env.EXPO_PUBLIC_DM_FIXTURES === "1") return null;
  try {
    const dsn = read()?.dsn;
    return typeof dsn === "string" && dsn.length > 0 ? dsn : null;
  } catch {
    return null;
  }
}

/** Info.plist's `ThetaCallsSentryDSN` (read by ios/CallSentry.swift); without a DSN, no key. */
function addSentryDsnPlist(plist, dsn) {
  const { ThetaCallsSentryDSN: _old, ...rest } = plist;
  return dsn ? { ...rest, ThetaCallsSentryDSN: dsn } : rest;
}

/** The CDN and LiveKit's podspec repo as the Podfile's first lines, once (R5). */
function addPodSources(podfile) {
  const missing = POD_SOURCES.filter((s) => !podfile.includes(s));
  return missing.length === 0 ? podfile : `${missing.join("\n")}\n${podfile}`;
}

/**
 * Calls: on iOS the voip and audio background modes and LiveKit's podspec
 * source; on Android the call permissions, without LiveKit's screen capture; on both the native Sentry DSN.
 * PushKit needs `aps-environment`, which expo-notifications adds, so
 * it must run before this plugin (app.json order).
 */
function withThetaCalls(config) {
  config = withAndroidManifest(config, (c) => {
    c.modResults = addSentryDsnMeta(removeScreenCapture(addCallPermissions(c.modResults, c.android?.blockedPermissions ?? [])), sentryDsn());
    return c;
  });
  config = withInfoPlist(config, (c) => {
    if (!c.ios?.entitlements?.["aps-environment"]) {
      throw new Error("theta-calls: ios.entitlements['aps-environment'] is missing; expo-notifications must run before this plugin");
    }
    c.modResults = addSentryDsnPlist(addBackgroundModes(c.modResults), sentryDsn());
    return c;
  });
  return withPodfile(config, (c) => {
    c.modResults.contents = addPodSources(c.modResults.contents);
    return c;
  });
}

module.exports = withThetaCalls;
module.exports.addBackgroundModes = addBackgroundModes;
module.exports.addPodSources = addPodSources;
module.exports.addSentryDsnPlist = addSentryDsnPlist;
module.exports.addSentryDsnMeta = addSentryDsnMeta;
module.exports.sentryDsn = sentryDsn;
module.exports.addCallPermissions = addCallPermissions;
module.exports.CALL_PERMISSIONS = CALL_PERMISSIONS;
module.exports.FORBIDDEN = FORBIDDEN;
module.exports.removeScreenCapture = removeScreenCapture;
module.exports.SENTRY_DSN_META = SENTRY_DSN_META;
