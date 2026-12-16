/**
 * APP LINKS (OSO-1010): the paths a link to app.theta.dk opens in the native
 * app instead of the browser, when the app is installed — a notification
 * email read on the phone. The app claims the domain in `mobile/app.json`
 * (`associatedDomains` on iOS, an `autoVerify` intent filter on Android, with
 * THE SAME PATHS — lib/__tests__/appLinks.test.ts holds the two together)
 * and these two files are the site's half of the handshake, served from
 * `/.well-known/`.
 *
 * AN ALLOWLIST, NOT THE WHOLE SITE. These are the paths a notification links
 * to (`notificationHref` in the backend) plus the front page, and the
 * invitations (OSO-1055). Everything else stays in the browser on purpose: a
 * login or signup link (`/login`, `/u/`) carries a token that signs in the
 * BROWSER (and a WebView on /login logs the app out), an old login mail's
 * link (`/adgang`, retired 2026-12-01) lands on a page that says so, the signed
 * email-settings link works without a session, `/verificer` is MitID's return
 * to the web flow, and the public pages (`/om`, `/privatlivspolitik`, `/vilkaar-for-brug`,
 * `/boernesikkerhed`) are read before there is an account: a signed-out app
 * would put them behind its login. Files (`/uploads/`) open in the browser too.
 *
 * An invitation's token signs nobody in: it names the invitation, and the app,
 * always signed in, opens its page in a WebView. Someone new whose app is still
 * signed out is offered the browser's signup from the login screen
 * (mobile/src/auth/LoginScreen.tsx). An iPhone reads this file whatever build
 * it runs, so on one older than 1.0.4 that newcomer meets a login screen
 * without the offer: users were asked to update (Niels, 2026-10-19).
 */
export const APP_LINK_PATHS = [
  "/feed",
  "/notifikationer",
  "/beskeder",
  "/grupper",
  "/opslag",
  "/begivenheder",
  "/profil",
  "/afgoerelser",
  "/indstillinger",
  "/invitationer",
  // Pages a member shares in a chat (OSO-1055): search, "Inviter til Theta",
  // the channel view and the site administration. Not `/kanal`: that is
  // Sentry's tunnel (lib/sentry-shared.ts), a POST route.
  "/soeg",
  "/inviter",
  "/gruppe-kanal",
  "/admin",
] as const;

/** Apple's developer team (App Store Connect, the EAS credentials). */
const APPLE_TEAM_ID = "7Y6NFV2L2R";
/** The store app and the dev client (`APP_VARIANT=development`). */
const IOS_BUNDLE_IDS = ["dk.theta.app", "dk.theta.app.dev"];

/**
 * The SHA-256 fingerprints of the certificates an installed Android app can
 * be signed with: Google Play's app signing key (Play Console → App integrity)
 * for an install from the store, and the EAS upload key for a build installed
 * outside it.
 */
const ANDROID_UPLOAD_CERT_SHA256 = "37:69:53:F7:6D:33:C5:1F:A5:C4:BC:A1:08:6C:48:DE:CF:C5:18:95:02:51:23:2E:1C:CE:6E:E3:EB:07:A4:BC";
const ANDROID_CERT_SHA256 = [
  // Play app signing — read off a Play-signed universal APK (build 15).
  "2D:BE:12:1C:5E:52:EA:C2:B1:40:63:51:98:31:C1:19:64:F8:BB:78:F6:06:30:6A:A3:D9:88:E8:6D:98:C5:2A",
  // The EAS upload key.
  ANDROID_UPLOAD_CERT_SHA256,
];

/**
 * WHICH WORLD A HOST BELONGS TO, for sharing saved logins. The real site
 * (app.theta.dk) shares them with the store apps, a dev box (dev-…, e.g.
 * dev-box.theta.dk) with its dev build. `other` is every host that is
 * neither (a stage, a preview, localhost, a proxy that hides the host): no
 * store app there, only an Android build signed with the EAS upload key on
 * Android (`assetLinks`), and the iPhone dev client on iOS. So a real password is never
 * offered in a dev app and sent to a dev server, nor the other way round.
 */
export type SiteWorld = "real" | "dev" | "other";

export function siteWorld(host: string | null): SiteWorld {
  const name = (host ?? "").split(":")[0].toLowerCase();
  if (name === "app.theta.dk") return "real";
  return name.startsWith("dev-") ? "dev" : "other";
}

/** The host a request for these files was made to, through the proxy. */
export function requestHost(request: Request): string | null {
  return request.headers.get("x-forwarded-host") ?? request.headers.get("host");
}

/** The two files differ by host: a cache in front must keep them apart. */
export const PER_HOST = { Vary: "Host, X-Forwarded-Host" };

export function appleAppSiteAssociation(world: SiteWorld = "real") {
  return {
    // Passwords saved for this site are offered in the app's login, and the
    // other way round. iOS needs both halves: the app claims the site
    // (`webcredentials:` in its associatedDomains) — the store app
    // app.theta.dk, the dev box's iPhone build (same bundle id) its box
    // (app.config.js) — so the store app never takes a dev box's logins.
    // Every other host (stage) names the iPhone dev client
    // (`APP_VARIANT=development`, webcredentials:stage.theta.dk), so a
    // passkey made on stage works in it (OSO-2226); no store app talks there.
    webcredentials: { apps: [`${APPLE_TEAM_ID}.${world === "other" ? "dk.theta.app.dev" : "dk.theta.app"}`] },
    applinks: {
      details: [
        {
          appIDs: IOS_BUNDLE_IDS.map((id) => `${APPLE_TEAM_ID}.${id}`),
          components: [
            { "/": "/" },
            ...APP_LINK_PATHS.flatMap((p) => [
              { "/": p },
              { "/": `${p}/*` },
            ]),
          ],
        },
      ],
    },
  };
}

/** The dev box's Android build (`APP_VARIANT=dev`, its own EAS key), read off its APK. */
const ANDROID_DEV_CERT_SHA256 = "F3:8F:17:1E:00:F6:38:1E:07:11:F2:8B:A9:52:EC:18:04:44:85:DD:E1:97:07:31:A4:05:88:1A:C5:62:DA:C1";

/**
 * `get_login_creds`: a password saved for this site is offered in the app's
 * login, and one saved in the app on the site (Google's password manager,
 * and any Android autofill service that reads it) — the store app's on the
 * real site, the dev build's on a dev box. The dev build opens no links.
 *
 * ON EVERY OTHER HOST (`other`: stage, a preview, localhost): only an app
 * build signed with the EAS upload key (installed outside the store) may use
 * the site's logins, so a passkey made on stage works in that build against
 * stage (OSO-2225). Play's key is not listed there: no store install talks
 * to those hosts.
 */
export function assetLinks(world: SiteWorld = "real") {
  const logins = "delegate_permission/common.get_login_creds";
  return [
    {
      relation: ["delegate_permission/common.handle_all_urls", ...(world === "real" ? [logins] : [])],
      target: {
        namespace: "android_app",
        package_name: "dk.theta.app",
        sha256_cert_fingerprints: ANDROID_CERT_SHA256,
      },
    },
    ...(world === "other"
      ? [
          {
            relation: [logins],
            target: {
              namespace: "android_app",
              package_name: "dk.theta.app",
              sha256_cert_fingerprints: [ANDROID_UPLOAD_CERT_SHA256],
            },
          },
        ]
      : []),
    ...(world === "dev"
      ? [
          {
            relation: [logins],
            target: {
              namespace: "android_app",
              package_name: "dk.theta.app.dev",
              sha256_cert_fingerprints: [ANDROID_DEV_CERT_SHA256],
            },
          },
        ]
      : []),
  ];
}
