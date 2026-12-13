import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";
import { Providers } from "@/components/Providers";
import { SiteHeader } from "@/components/SiteHeader";
import { RouteHistory } from "@/components/RouteHistory";
import { RouteFocus } from "@/components/RouteFocus";
import { NavigationPendingProvider } from "@/components/NavigationPending";
import { ServiceWorkerNavigation } from "@/components/ServiceWorkerNavigation";
import { InstallPrompt } from "@/components/InstallPrompt";
import { PushPrompt } from "@/components/PushPrompt";
import { NoticeHost } from "@/components/NoticeHost";
import { DrawerHost } from "@/components/ui/Drawer";
import { VerificationSheetHost } from "@/components/VerificationSheet";
import { TwoStepStepUpHost } from "@/components/TwoStepStepUpHost";
import { TwoStepOfferHost } from "@/components/TwoStepOfferHost";
import { SignOutUnconfirmedDialog } from "@/components/SignOutUnconfirmedDialog";
import { FeedbackProvider } from "@/components/FeedbackButton";
import { ChatDockProvider } from "@/components/ChatDock";
import { CallProvider } from "@/experiments/calls/CallProvider";
import { ChannelShell } from "@/experiments/channels/ChannelShell";
import { CHANNEL_BOOT_SCRIPT } from "@/experiments/channels/channelBoot";
import { LocaleProvider } from "@/lib/i18n/client";
import { LocaleSync } from "@/components/LocaleSync";
import { ThemeSync } from "@/components/ThemeSync";
import { getLocaleState, isNativeAppRequest } from "@/lib/i18n/server";
import common from "@/lib/i18n/messages/common";
import {
  BOLD_TEXT_CLASS,
  BOLD_TEXT_KEY,
  HIGH_CONTRAST_CLASS,
  HIGH_CONTRAST_KEY,
  MORE_CONTRAST_QUERY,
  TEXT_PERCENT,
  TEXT_SIZE_KEY,
  THEME_DARK_CLASS,
  THEME_STORAGE_KEY,
} from "@/lib/appearance";

/**
 * INTER, SELF-HOSTED (OSO-896). The same file Google Fonts served us — Inter
 * 4.001, latin subset, variable weight 100–900 — committed in ./fonts (SIL OFL,
 * ./fonts/INTER-OFL-LICENSE.txt; taken from @fontsource-variable/inter 5.3.0).
 * `next/font/google` fetched it from fonts.gstatic.com on every build, and a
 * slow Google failed the build. Users were never sent to Google either way.
 */
const inter = localFont({
  src: "./fonts/inter-latin-wght-normal.woff2",
  weight: "100 900",
  style: "normal",
  display: "swap",
  variable: "--font-inter",
});

export const metadata: Metadata = {
  // Every og:image is resolved against this, so hardcoding prod made stage
  // advertise app.theta.dk images — unfurlers then rendered prod's generic
  // Theta card for a stage link. Same env var (and fallback) the per-group
  // opengraph-image route already uses.
  metadataBase: new URL(process.env.NEXT_PUBLIC_BASE_URL ?? "https://app.theta.dk"),
  // Pages that set a server-side title get " | Theta" appended, matching what
  // useTitle produces client-side. Use `title: { absolute: ... }` to opt out.
  title: { default: "Theta", template: "%s | Theta" },
  // Danish whatever the reader chose: this is what a link preview shows, and
  // an unfurler carries no language cookie.
  description: "Find dit fællesskab", // i18n-ignore
    icons: {
    icon: [
      { url: "/favicon.ico", sizes: "32x32" },
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
    ],
    apple: "/icon-180.png",
  },
  manifest: "/manifest.json",
  other: {
    "mobile-web-app-capable": "yes",
    "apple-mobile-web-app-status-bar-style": "default",
  },
  /**
   * NO `title` OR `description` HERE, DELIBERATELY — OSO-619.
   *
   * They used to be the literal strings "Theta" / "Find dit fællesskab", and
   * because a crawler reads `og:title` BEFORE `<title>`
   * (`backend/src/modules/link-previews/fetch.ts`), that literal won on every
   * page — including the ones that had set a perfectly good title of their own.
   * A link to `/indstillinger/verificering` unfurled as "Theta · Find dit
   * fællesskab", which is what it looked like from the outside: a platform with
   * one page.
   *
   * Left out rather than templated, so a page's own title reaches the card by
   * whichever route survives — Next's own fallback, or failing that the
   * `<title>` the crawler reads next. `siteName` still says Theta, which is the
   * job it was actually doing.
   *
   * This does NOT fix every page. Most routes still set their title from a
   * client-side `useTitle` effect, which no crawler runs; those need real
   * server metadata one at a time, and that is the rest of OSO-619.
   */
  openGraph: {
    siteName: "Theta",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
};

/**
 * The service worker's address: `?v=` the build it caches for (public/sw.js),
 * which every image build sets (Containerfile, `NEXT_PUBLIC_BUILD_ID`) — a
 * build without one caches under "build", as it did under "v1" before.
 * UNDER `next dev`, `?dev=1`, and the worker caches nothing: dev chunk names
 * are file paths, not content hashes. Dev used to register "v1" like any
 * build, so a dev box's worker kept old chunks and served them first: an app
 * WebView that had held on to it opened pages on code the server no longer
 * had ("module factory is not available … deleted in an HMR update", Udforsk
 * grupper's map in the dev app, 2026-10-27).
 */
function serviceWorkerUrl(): string {
  if (process.env.NODE_ENV === "development") return "/sw.js?dev=1";
  return `/sw.js?v=${process.env.NEXT_PUBLIC_BUILD_ID || "build"}`;
}

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { locale, enabled } = await getLocaleState();
  const inApp = await isNativeAppRequest();
  const t = common[locale];
  return (
    // The boot script below adds `dark` to this element before React
    // hydrates, so the server-rendered class never matches for a reader with
    // that preference stored. The mismatch is intended and confined to this
    // one attribute; without the suppression every such reader files a
    // recoverable hydration error on every page load.
    // INSIDE THE APP, marked by the server (the WebView's user agent): every
    // web page there sits under the app's own header and dock, so the site's
    // header and its MitID banner are never drawn — not even for the moment
    // before the app's injected script (mobile/src/bridge.ts, which sets the
    // same attributes) has run, which on Android can be after the first paint.
    <html
      lang={locale}
      className={inter.variable}
      data-native-shell={inApp ? "1" : undefined}
      data-native-screen={inApp ? "pushed" : undefined}
      suppressHydrationWarning
    >
      <head>
        {/* The wordmark's face (the header's "Theta", the login pitch); page
            headings left it for Inter on 2026-12-08. Fetched with the page
            instead of when the wordmark is laid out, so it is there for the
            first paint — see `font-display: optional` in globals.css. */}
        <link
          rel="preload"
          href="/fonts/neureal-regular.woff2"
          as="font"
          type="font/woff2"
          crossOrigin="anonymous"
        />
        <meta
          name="theme-color"
          content="#6e31ff"
          media="(prefers-color-scheme: light)"
        />
        <meta
          name="theme-color"
          content="#27046a"
          media="(prefers-color-scheme: dark)"
        />
        <script
          dangerouslySetInnerHTML={{
            /**
             * BEFORE FIRST PAINT. Applying the theme from React instead
             * would paint the light palette and then correct it — a flash
             * on every navigation for every reader who chose dark.
             *
             * The key and class name are interpolated from
             * `lib/appearance.ts`, so the two sides cannot drift. The
             * stored VALUES (`"dark"`, `"system"`) are spelled here as
             * well; they are members of `THEME_VALUES`, and
             * `LayoutBootScript.test.tsx` runs this string against real
             * storage to hold them together.
             *
             * GUARDED, because a browser set to block site data throws from
             * the `localStorage` ACCESSOR — an unguarded read takes the
             * whole IIFE down — and `matchMedia` can be missing or throw in
             * an old embedded WebView.
             *
             * THERE USED TO BE A SECOND PREFERENCE HERE, contrast (OSO-304),
             * read in its own earlier `try` so that a storage failure could
             * not drag the theme down with it. OSO-636 made its values the
             * defaults, so there is one preference again.
             *
             * AND NOW THERE ARE FOUR (OSO-1243/1244/1245): the text size (the
             * root's font size), bold text and high contrast (classes), in a
             * `try` of their own after the theme's. The browser's own ask for
             * more contrast is read first, so blocked storage cannot lose it.
             *
             * AND THE SERVICE-WORKER REGISTRATION IS GUARDED TOO, which it
             * was not. `navigator.serviceWorker.register()` returns a promise
             * that REJECTS in several ordinary situations — private
             * browsing, a WebView with storage locked down, an insecure
             * context that still exposes the property — and with nothing
             * attached to it that rejection reaches `window.onunhandled\
             * rejection` and is reported as an application error. It arrived
             * in Sentry as `Error: Rejected` on `/login` and on an invitation
             * link (THETA-APP-A/B), attributed to our own page, with the
             * WebView's shim for `register` as the only frame — which reads
             * exactly like the injected noise `lib/sentry-noise.ts` filters,
             * and is not: the call is ours.
             *
             * `console.warn` RATHER THAN SILENCE, because the one failure
             * here that WOULD be actionable is a genuinely broken `/sw.js`,
             * and swallowing it without trace is how that becomes invisible.
             * The synchronous `try` is for the browsers that throw from
             * `register` itself instead of rejecting.
             *
             * What this does NOT change: registration still fails in those
             * contexts, and push notifications still do not work there. That
             * was already true. The only difference is that it is no longer
             * reported as a crash.
             *
             * UNDER `next dev` IT IS REGISTERED WITH `?dev=1`, AND CACHES
             * NOTHING (`serviceWorkerUrl`).
             *
             * CHANNEL MODE (OSO-855) marks the root here too, in its own
             * `try` — see `components/channels/channelBoot.ts`.
             */
            __html: `(function(){var r=document.documentElement;try{var t=localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)})||"system";if(t==="dark"||(t==="system"&&matchMedia("(prefers-color-scheme:dark)").matches))r.classList.add(${JSON.stringify(THEME_DARK_CLASS)})}catch(e){}try{if(window.matchMedia&&matchMedia(${JSON.stringify(MORE_CONTRAST_QUERY)}).matches||localStorage.getItem(${JSON.stringify(HIGH_CONTRAST_KEY)})==="1")r.classList.add(${JSON.stringify(HIGH_CONTRAST_CLASS)});if(localStorage.getItem(${JSON.stringify(BOLD_TEXT_KEY)})==="1")r.classList.add(${JSON.stringify(BOLD_TEXT_CLASS)});var p=${JSON.stringify(TEXT_PERCENT)}[localStorage.getItem(${JSON.stringify(TEXT_SIZE_KEY)})];if(p&&p!==100)r.style.fontSize=p+"%"}catch(e){}${CHANNEL_BOOT_SCRIPT}})();if("serviceWorker"in navigator){try{navigator.serviceWorker.register(${JSON.stringify(serviceWorkerUrl())}).catch(function(e){console.warn("sw",e)})}catch(e){console.warn("sw",e)}}`,
          }}
        />
      </head>
      <body>
        <LocaleProvider locale={locale} enabled={enabled}>
        <Providers>
          {/* Render nothing; adopt a language and a theme chosen on another device. */}
          <LocaleSync />
          <ThemeSync />
          <ChatDockProvider>
            {/* Experiment `calls` (OSO-1656): the tab's one call session, so a call survives navigation. Off inside the app. */}
            <CallProvider inApp={inApp}>
            {/* Wraps the header so the mobile menu can open the feedback modal. */}
            <FeedbackProvider>
              {/* Renders nothing; remembers which page the reader came from so
                  a screen can offer a back affordance that actually steps back
                  (OSO-630). Here because a navigation between two pages that
                  never ask the question still has to be recorded. */}
              <RouteHistory />
              {/* Renders nothing; moves focus to the new page after a
                  navigation, as a page load would (WCAG 2.4.3). */}
              <RouteFocus />
              {/* Renders nothing; lets the service worker hand a tapped
                  notification to the running router instead of reloading
                  the document to reach it (OSO-741). */}
              <ServiceWorkerNavigation />
              {/* THE FIRST FOCUSABLE THING ON EVERY PAGE (OSO-635).
                  Off-screen until focused, so it costs a sighted reader
                  nothing and saves a keyboard one the 26 tab stops that
                  the header and the left sidebar cost before the first
                  post's author link on `/feed`. */}
              <a
                href="#indhold"
                className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[100] focus:rounded-lg focus:bg-surface focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-foreground focus:shadow-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-600"
              >
                {t.skipToContent}
              </a>
              <SiteHeader />
              <VerificationSheetHost />
              <SignOutUnconfirmedDialog />
              {/* THE ONE `main` IN THE APP, and it has to be here rather than
                  per-route: there are ~40 page components and a landmark that
                  40 authors have to remember is a landmark that 10 of 11 pages
                  went without. `tabIndex={-1}` is what lets the skip link
                  above actually move focus here — an element with no tabindex
                  is a scroll target and nothing more, so the next Tab would
                  resume from the header the reader just skipped.

                  `MessengerLayout` used to carry the app's only `main`; it is
                  a plain `div` now, because two would be worse than none —
                  `landmark-unique` fails and a rotor offers a choice with no
                  meaning. */}
              <ChannelShell>
                <main id="indhold" tabIndex={-1} className="outline-none">
                  {/* A tapped link answers at once, with the new page's own
                      placeholders, until the page arrives. */}
                  <NavigationPendingProvider>{children}</NavigationPendingProvider>
                </main>
              </ChannelShell>
              {/* After `main`: drawn over the dialog whose act asked for a step-up. */}
              <TwoStepStepUpHost />
              <TwoStepOfferHost />
              <InstallPrompt />
              <PushPrompt />
              <NoticeHost />
              {/* The phone's one drawer, which every menu and short list of
                  choices opens in below `sm` (components/ui/Drawer). */}
              <DrawerHost />
            </FeedbackProvider>
            </CallProvider>
          </ChatDockProvider>
        </Providers>
        </LocaleProvider>
      </body>
    </html>
  );
}
