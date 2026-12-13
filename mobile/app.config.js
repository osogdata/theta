/**
 * app.json, and two variants that eas.json picks with APP_VARIANT:
 *
 * - `dev`, a dev box's own build, for the box named by THETA_DEV_URL (e.g.
 *   https://dev-yourname.theta.dk; kept out of the repo, set it in your shell
 *   or in EAS's `preview` environment): "Theta dev" on a green icon (the
 *   brand's Wicked Matrix Light) instead of white, so it is told apart from
 *   the real app on a home screen — and on Android under a package of its own,
 *   `dk.theta.app.dev`, so it installs NEXT TO the Play Store app instead of
 *   replacing it. Push needs that package in Firebase too: its config is
 *   `google-services.dev.json`, and while that file is missing the build
 *   leaves Firebase out (no push in the dev app; everything else works). It
 *   names its update channel itself, so a plain local build (`expo prebuild`
 *   + Gradle, no EAS build credits) still receives `eas update --channel
 *   dev`.
 * - `development`, the dev-client build: "Theta dev" under a bundle id of its
 *   own on iOS, so it installs next to the App Store app instead of replacing
 *   it, with the icon inverted (assets/icon-dev.icon: white θ on black, black
 *   on white in dark mode) to tell the two apart. Its extra `theta-dev` scheme is the one link only it answers: the App
 *   Store app has the dev client's `exp+theta` scheme too (expo-dev-client is
 *   a dependency of every build), so the Expo CLI's QR code opens whichever
 *   app iOS picks. Open a dev server with
 *   `theta-dev://expo-development-client/?url=http%3A%2F%2F<host>%3A8081`.
 *   `theta` stays first, so MitID's return link and the app's own links are
 *   unchanged.
 *
 * Unset (every other build, and `eas update` for them), this returns app.json
 * untouched, so their native fingerprint does not change. An update for a
 * variant's build must set its APP_VARIANT too (docs/test-users.md).
 */
module.exports = ({ config }) => withoutMissingFonts(variant(config));

/**
 * Neureal is not in the public repo (its licence does not allow it); our
 * builds fetch it first (scripts/fetch-private-fonts.sh). When it is there,
 * the config is untouched — same fingerprint as before. When it is not (a
 * clean clone), the expo-font plugin leaves it out and `extra.displayFont`
 * tells src/ui/Text.tsx to draw the display face in Inter instead.
 */
function withoutMissingFonts(config) {
  const fs = require("fs");
  const path = require("path");
  const missing = (f) => typeof f === "string" && !fs.existsSync(path.join(__dirname, f));
  const plugins = (config.plugins ?? []).map((p) =>
    Array.isArray(p) && p[0] === "expo-font" && p[1]?.fonts?.some(missing)
      ? [p[0], { ...p[1], fonts: p[1].fonts.filter((f) => !missing(f)) }]
      : p,
  );
  if (!missing("./assets/fonts/Neureal-Regular.otf")) return config;
  return { ...config, plugins, extra: { ...config.extra, displayFont: "Inter-Regular" } };
}

function variant(config) {
  if (process.env.APP_VARIANT === "dev") {
    const devUrl = (process.env.THETA_DEV_URL ?? "").replace(/\/$/, "");
    if (!/^https:\/\/[^/]+$/.test(devUrl)) {
      throw new Error(
        "APP_VARIANT=dev needs THETA_DEV_URL, the dev box it talks to (https://<host>, no path). " +
          "On EAS it comes from the `preview` environment; locally, export it.",
      );
    }
    const devHost = new URL(devUrl).host;
    const { googleServicesFile, ...android } = config.android;
    const devServices = "./google-services.dev.json";
    return {
      ...config,
      name: "Theta dev",
      android: {
        ...android,
        package: "dk.theta.app.dev",
        adaptiveIcon: { ...config.android.adaptiveIcon, backgroundColor: "#9CED7C" },
        ...(require("fs").existsSync(require("path").join(__dirname, devServices)) ? { googleServicesFile: devServices } : {}),
      },
      extra: { ...config.extra, thetaUrl: devUrl },
      updates: { ...config.updates, requestHeaders: { "expo-channel-name": "dev" } },
      // Its saved logins are the dev box's, never the real site's: Android's
      // (plugins/withAssetStatements.js) and an iPhone build's.
      ios: { ...config.ios, associatedDomains: config.ios.associatedDomains.map((d) => (d === "webcredentials:app.theta.dk" ? `webcredentials:${devHost}` : d)) },
      plugins: config.plugins.map((p) => (p === "./plugins/withAssetStatements.js" ? [p, { site: devUrl }] : p)),
    };
  }
  if (process.env.APP_VARIANT === "development") {
    return {
      ...config,
      name: "Theta dev",
      scheme: [config.scheme, "theta-dev"],
      // Never the real site's saved logins: it talks to stage (EXPO_PUBLIC_THETA_URL) or
      // a dev server on the desk. Stage's, so its passkeys work in it (OSO-2226): a
      // passkey's relying party is the site, and iOS asks the site to name the app
      // (stage's apple-app-site-association must list 7Y6NFV2L2R.dk.theta.app.dev).
      ios: {
        ...config.ios,
        bundleIdentifier: "dk.theta.app.dev",
        icon: "./assets/icon-dev.icon",
        associatedDomains: config.ios.associatedDomains.map((d) => (d === "webcredentials:app.theta.dk" ? "webcredentials:stage.theta.dk" : d)),
      },
    };
  }
  return config;
};
