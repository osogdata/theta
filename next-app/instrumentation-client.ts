import * as Sentry from "@sentry/nextjs";

import { dropBrowserNoise } from "./lib/sentry-noise";
import { redactBreadcrumb, redactEvent, redactReplayEvent } from "./lib/sentry-redact";
import { SENTRY_TUNNEL, sharedOptions } from "./lib/sentry-shared";

// The shell writes this before hydration. Unlike /om, only accept bounded
// release identifiers here: the DOM is not trusted telemetry.
function mobileTags(): Record<string, string> | undefined {
  const raw = document.documentElement?.dataset.nativeApp;
  if (!raw || raw.length > 256) return;
  try {
    const app = JSON.parse(raw);
    if (typeof app?.version !== "string") return;
    const match = /^(\d{1,5}(?:\.\d{1,5}){0,2}|\?) \((\d{1,10}|\?)\)$/.exec(app.version);
    if (!match) return;
    const [, version, build] = match;
    const tags: Record<string, string> = {};
    if (version !== "?") tags["mobile.version"] = version;
    if (build !== "?") tags["mobile.build"] = build;
    if (typeof app.update === "string" && /^[a-f0-9]{8}$/i.test(app.update)) {
      tags["mobile.update"] = app.update;
    }
    return tags;
  } catch {
    // A malformed attribute must not cost us the error.
    return;
  }
}

/**
 * THE BROWSER HALF — the only place a member's own screen is involved
 *
 * Next runs this file before any app code in the browser (the successor to
 * `sentry.client.config.ts`). It is also where `onRouterTransitionStart` comes
 * from, which is the App Router's navigation hook — without the export at the
 * bottom, an error after a client-side navigation is attributed to the page
 * the member ARRIVED FROM.
 *
 * SESSION REPLAY, AND THE TWO SETTINGS THAT MAKE IT ACCEPTABLE HERE
 * A replay is a recording of somebody else's screen. On a site holding private
 * messages and group membership that is not a debugging convenience to switch
 * on casually, so both of the settings that bound it are stated here rather
 * than left to a default that a future SDK version may change:
 *
 *   MASKED. `maskAllText` and `blockAllMedia` mean the replay carries LAYOUT
 *   and INTERACTION — which element was clicked, what the DOM did — with every
 *   string and every image replaced. Enough to see that a button did nothing;
 *   not enough to read a member's inbox.
 *
 *   ON ERRORS ONLY. `replaysSessionSampleRate: 0` records nobody's ordinary
 *   browsing. `replaysOnErrorSampleRate: 1` keeps the buffered seconds BEFORE
 *   an error that actually happened. That is the whole feature: the errors we
 *   cannot reproduce come with the clicks that produced them.
 *
 * `beforeSend` IS WHERE THE BROWSER'S OWN NOISE STOPS. It is set here and not
 * in `sharedOptions` because both rules in `lib/sentry-noise.ts` are about
 * things only a browser does — an in-app WebView injecting a script into our
 * page, and a fetch cancelled by navigation. Read that file before adding to
 * it; the second rule is only correct while no client code aborts on a timer.
 */
Sentry.init({
  ...sharedOptions,
  beforeSend(event) {
    if (!dropBrowserNoise(event)) return null;
    const tags = mobileTags();
    if (tags) event.tags = { ...event.tags, ...tags };
    return event;
  },
  // A position travels in a query (`/groups/near?lat=&lng=`): no URL a breadcrumb or the replay records keeps it (OSO-1344).
  beforeBreadcrumb: redactBreadcrumb,
  tunnel: SENTRY_TUNNEL,
  replaysSessionSampleRate: 0,
  replaysOnErrorSampleRate: 1,
  integrations: [
    Sentry.replayIntegration({ maskAllText: true, blockAllMedia: true, beforeAddRecordingEvent: redactReplayEvent }),
  ],
});

// An error's page and a replay's pages name the address too (Begivenheder's place, OSO-2357).
// Every event passes the global scope's processors, replays included; `beforeSend` sees errors only.
Sentry.getGlobalScope().addEventProcessor(redactEvent);

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
