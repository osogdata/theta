# Theta mobile — hybrid Expo shell

A native floating dock over one WebView per tab, each
pointed at the Theta web app. Expo SDK 57 / React Native 0.86.

```sh
cd mobile
pnpm install                 # its OWN workspace — the root install skips it
pnpm start                   # scan the QR code with Expo Go
EXPO_PUBLIC_THETA_URL=https://stage.theta.dk pnpm start   # against stage
pnpm typecheck
pnpm web                     # the native screens on fixture data, in a browser (/feed, /beskeder)
```

`mobile/` is its own pnpm workspace with `nodeLinker: hoisted` (see
`pnpm-workspace.yaml` here and at the root for why).

**EAS** — project `@os-and-data-fmba/theta` (id in `app.json`), profiles in
`eas.json`. The access token goes in `mobile/.env.eas.local` as
`EXPO_TOKEN=…` (gitignored; not `.env`/`.env.local`, which Expo loads into
Metro), and is loaded only for EAS commands:

```sh
set -a; . ./.env.eas.local; set +a
npx eas-cli build --profile development --platform android
```

`requireCommit: true` in `eas.json` is load-bearing: without it EAS uploads
the whole git root *including untracked files*, which on a working machine
means local exports with personal data. With it, EAS builds from a shallow
clone of the commit — commit before you build.


## Before you write code

- **Expo changes between SDKs.** Read the versioned docs for the SDK in use,
  <https://docs.expo.dev/versions/v57.0.0/>, rather than memory of an older one.
- **Build screens from `src/ui/`.** A button, a text box, a label, a sheet, a
  list row: the app has one of each there, and the table is in the root
  [CONVENTIONS.md](../CONVENTIONS.md) ("Shared primitives", "In the app"). Use
  it rather than a `Pressable` with its own `StyleSheet`.
  `node scripts/check-primitives.cjs` fails when a raw `<TextInput>` or a
  hand-filled `t.primary` button is added outside `src/ui/`.

## On a new machine

Nothing secret is in git. What a fresh checkout needs, and where it came from:

| What | Where it goes | Where to get it |
|---|---|---|
| EAS access token | `mobile/.env.eas.local` as `EXPO_TOKEN=…` (gitignored, `chmod 600`) | expo.dev → account **os-and-data-fmba** → Access tokens (a robot token, role Developer) |
| Firebase client config | `mobile/google-services.json` | committed — nothing to do |
| FCM V1 service-account key | **not** in the repo; uploaded to EAS (Credentials → Android) | only needed again when rotating it (Firebase → Service accounts) |
| Apple certificates, APNs key, provisioning | stored on EAS | nothing to do; a new test iPhone needs `eas device:create` + a new build |

```sh
cd mobile && pnpm install
set -a; . ./.env.eas.local; set +a
npx eas-cli whoami                 # → os-and-data-fmba
```

**Builds** upload from disk, and EAS packs the whole git root: build only from
a clean checkout (`requireCommit` enforces it), never from one with local
untracked files. **Workflows** run from GitHub — the EAS project is connected
to `osogdata/theta` with base directory `/mobile` — so always pass `--ref`:

```sh
npx eas-cli workflow:run .eas/workflows/e2e-ios.yml --ref feat/mobile-shell
npx eas-cli workflow:view <run id> --json
```

**Status (2026-09-24):** the app is on `main` (TestFlight). The native feed,
post screen and group page (epic OSO-796, spec
`theta-internal/plans/superpowers/specs/2026-09-24-native-feed.md`)
are built on `feat/native-feed`; its navigation (OSO-797) is in, with the web
standing in for the native screens until they land. iOS development builds
install from the EAS build page; Android needs a build with the rotated FCM
key in EAS.

The iOS development build is "Theta dev" (`dk.theta.app.dev`, see
`app.config.js`), so it sits next to the App Store app. Point it at a dev
server with `theta-dev://expo-development-client/?url=http%3A%2F%2F<host>%3A8081`
(as a link or a QR code) or "Enter URL manually": the Expo CLI's own QR code
uses `exp+theta`, which the App Store app answers too.

Getting builds to test users: [docs/test-users.md](docs/test-users.md).

## How it is put together

| File | Job |
|---|---|
| `app/` | Expo Router routes — the web's paths: `(tabs)/(feed)/feed`, `(tabs)/beskeder/[id]`, …; the screens every tab can push live once in `(tabs)/(feed,grupper,begivenheder,notifikationer,profil)/`; `[...path]` sends anything else through the route table |
| `app/_layout.tsx` | Providers and the auth gate: login, offline, or the tabs |
| `src/shell/` | The route table (`routes.ts`), the shell state and navigation shared by the tabs (`Shell.tsx`), the dock as tab bar, a tab's web root (`WebTab`) and a pushed web screen (`WebScreen`) |
| `src/screens/` | The native screens: the Feed tab's root, and those pushed on a tab — post, group and event discussion |
| `src/comments/` | The thread and comment box: polling, writes, which comments show and the "+" buttons (`visibility.ts`, the web's OSO-646 rules, checked by `node scripts/check-comment-view.cjs`), @-mentions (`mentions.ts`, checked by `node scripts/check-mentions.cjs`), drafts |
| `src/i18n/` | The UI text, Danish and English, per area (`messages/`); the locale is `me.locale` (docs/i18n/README.md) |
| `src/cache.ts` | The query client, and the slice of it kept on disk for a cold start (the feed's first page, recent posts and groups); wiped on logout |
| `src/group/` | The group page's header, Om, tab rules and data (`GroupScreen`, `EventDiscussionScreen`) |
| `src/compose/` | The composer frame: `openComposer({mode, slug, postId?})` presents `app/skriv.tsx`, a native modal around the web's `/grupper/{slug}/skriv?ramme=1` (or `…/opslag/{id}/rediger?ramme=1`) |
| `src/Dock.tsx` | The floating pill: icons, active pill, badges, avatar |
| `src/TabWebView.tsx` | One tab's WebView: link policy, cookies, the injected bridge |
| `src/bridge.ts` | The JS injected into every page, and the message contract both ways |
| `src/tabs.ts` | The five tabs, and the routes where the dock hides |
| `src/config.ts` | Which instance, and which hosts stay in-app |
| `src/push.ts` | Permission, the Expo push token, tapped-notification paths |
| `src/dm/` | The native Beskeder tab (OSO-758) — design in [docs/native-dms.md](docs/native-dms.md) |
| `src/notifications/` | The native Notifikationer tab root (OSO-803): the list, its polling and mark-read hooks, fixtures |
| `src/thetaNews/` | Nyheder fra Theta (OSO-2326): the blog's screen (`/om/nyheder`), its card at the top of the feed with the push question, and the two switches it shares with Notifikationer; a post on it is the post screen |
| `src/experiments/` | Features on trial with a few people, one folder each with a README listing its touch points (the web's `next-app/experiments/` shape): `news/`, the feed's Nyheder tab (OSO-1075) |

- **The app owns the session** (`src/auth/`, OSO-778): a native login screen
  (`POST /sessions`), the token in SecureStore, bearer calls from native code.
  The login's `_t` cookie reaches the WebViews through the shared cookie store,
  and the shell mounts only after login. The web's "Log ud" is handed to the
  native logout, which unregisters push first.
- **Deleting the account** is the web's (Profil → menu → Indstillinger → "Slet
  konto", OSO-692): the dialog shows what goes and asks for the password. The
  bridge sees `DELETE /api/v1/me` succeed and tells the app, which forgets
  the dead session and shows the login with "Din konto er slettet". This is
  Apple's 5.1.1(v) requirement (OSO-782); App Review needs that path in the
  review notes.
- **Routes mirror the web** (OSO-780): a web path with a native screen is an
  Expo Router route; `src/shell/routes.ts` decides for push taps, links inside
  a WebView and deep links alike. Porting a screen = a route file + a pattern.
- **Every tab but Beskeder is a stack** (OSO-797) over its kept-alive web
  root (Notifikationer's root is native, OSO-803). A group, a post or an event's discussion opens on top of the tab you
  are in, whether from a link in any WebView or from a native screen
  (`useShell().openPath(path)`; `openWeb(path)` for a page that must stay web).
  Every open is a fresh screen; a tab's own root page (`/grupper/mine`,
  `/notifikationer`, your profile) opens as the tab itself. A tapped link the
  app opens is stopped in the page before it navigates (the bootstrap's
  `takeOver` pattern); a navigation the page makes itself is undone after. A
  pushed web page's other links navigate inside it, as a browser would, and back (header,
  swipe, Android's key) walks that history before it pops the screen. A
  notification opens on the Notifikationer stack; a `theta://` link through
  the same table (`app/+native-intent.tsx`). The dock hides over screens that
  own the bottom edge (`DOCKLESS_SCREENS` in `src/tabs.ts`) and over any page,
  root or pushed, on `DOCK_HIDDEN_ROUTES`.
- **Beskeder is native** (`src/dm/`): inbox, thread, long-press menu,
  reactions, swipe-to-reply — see [docs/native-dms.md](docs/native-dms.md).
  Web links into a conversation open natively. `pnpm web` renders it on
  fixture data (`src/dm/fixtures.ts`) for layout work.
- **Feed, Grupper and Profil's roots are one WebView each**, mounted on first visit and then kept alive, so
  every tab keeps its own history and scroll position. Cookies are shared
  between them, so a login in one tab is a login in all of them.
- **Badges and avatar** come from `GET /api/v1/me`, polled natively while the app is in front,
  and re-read at once after a native write that moves a badge (marking notifications read).
- **Re-tapping a tab** pops its stack to the root; on the root it goes back
  to the tab's root page through `window.next.router.push`, or scrolls to
  the top if it is already there; a native root scrolls to the top
  (`useScrollToTop`).
- **Links:** Theta's origin and the MitID/Idura broker stay in the WebView;
  any other top-frame navigation opens in the system browser.
- **The dock** is native Liquid Glass on iOS 26 (`expo-glass-effect`) and an
  opaque pill on Android and older iOS. It hides while the keyboard is up, on
  the login/invitation pages, and inside an open conversation
  (`/beskeder/:id`), where the composer owns the bottom edge
  (`DOCK_HIDDEN_ROUTES` in `src/tabs.ts`).
- **Push** (OSO-751): the backend already stores Expo tokens and sends to
  them. After login the app asks for permission, gets the token and registers
  it natively (`POST /api/v1/me/push-subscriptions`, `kind: "expo"`). Logout
  unregisters the device before revoking the session, so a signed-out phone
  stops getting the last user's pushes. A tap opens `data.url` in Beskeder (messages)
  or on the Notifikationer stack (everything else); the icon badge follows `/me`.
  Remote push needs a development build — Expo Go on Android has none.
- The page gets `data-native-shell="1"` on `<html>`, a `--native-dock-space`
  CSS variable and a matching `padding-bottom` on `<body>` — dropped, with
  overscroll, where the dock is hidden (`data-native-dock="hidden"`), so the
  login page does not scroll. The user agent ends in `ThetaApp/1`.
  `data-native-caps` lists what else the shell understands (`NATIVE_CAPS` in
  `src/bridge.ts`); the web sends a newer message only when its token is there.

## v1 plan

Crude on purpose. Each step is shippable on its own.

1. **Shell + dock** — *this commit.* Runs in Expo Go against prod or stage.
2. **Web app knows it is inside the shell.** In `next-app`, read
   `data-native-shell` / the `ThetaApp` UA and: hide the SiteHeader items the
   dock now covers (feed/grupper/beskeder/bell/avatar), keep search and "+";
   make fixed-bottom UI (chat composer, toasts, FeedbackButton, InstallPrompt,
   PushPrompt) sit above `var(--native-dock-space, 0px)`; don't offer PWA
   install or web push inside the app.
3. **Push notifications.** App side written (see above); the backend already
   had it. Left: credentials — Firebase project + `google-services.json`
   (then `android.googleServicesFile` in `app.json`) and the FCM V1 key in
   EAS; the APNs key, which EAS creates on the first interactive iOS build —
   and a real send to a development build.
4. **Uploads and media.** Check that `<input type=file>` (photos, video to
   Bunny over TUS) and audio recording work in both WebViews; add the camera /
   photo-library / microphone permission strings to `app.json`.
5. **MitID round-trip on a device.** Confirm the Idura flow completes inside
   the WebView (the host list in `src/config.ts` is a guess until then). If
   Idura refuses embedded WebViews, move login to `expo-web-browser`'s auth
   session and hand the session back.
6. **Store builds.** Development build via EAS (`eas build --profile
   development`), real icon and splash from the Theta assets, bundle id
   `dk.theta.app`, TestFlight + Play internal testing.

Not in v1: native screens other than the dock, offline, native navigation
transitions inside a tab, and hiding the dock on scroll.

## Open questions

- **Tab set.** Feed · Grupper · Beskeder · Notifikationer · Profil mirrors the
  SiteHeader. Begivenheder is the obvious candidate if one of them should
  give way.
- **Profile tab** opens `/profil/:id`; settings are one tap further. A menu
  (profile, settings, om, log ud) is the alternative.
- **Bundle id** `dk.theta.app` is a placeholder; pick the real one before the
  first store build.
