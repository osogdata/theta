// Service worker for PWA: caching, push notifications, app badge.
//
// ============================================================================
// THIS FILE OUTLIVES A DEPLOY. READ BEFORE EDITING.
// ============================================================================
//
// A worker installed in somebody's browser keeps running its OWN code until it
// is replaced — so anything here that names a route is a promise the server
// has to keep for one more visit after the route is gone. That is why the
// /theta/* cutover (§4.1 step 4) has to be reflected HERE and not only in the
// app bundle: the app is re-fetched on every navigation, the worker is not.
//
// WHAT THE LEVER IS. The registration URL carries `?v=<build id>`
// (app/layout.tsx); `next dev` registers `?dev=1` instead, which caches
// nothing (NO_CACHE below). A new build id is a NEW SCRIPT URL, so the browser
// registers a fresh worker on the next navigation, `install` calls
// skipWaiting() and `activate` deletes every cache whose name does not carry
// the new version. There is no other way to reach an installed worker, and it
// only fires ONCE THE USER NAVIGATES — so the old worker does get one more
// run against the new server. Everything below is written to fail SOFT in
// that window rather than throw: see updateBadge().
//
// WHAT THIS WORKER MUST NEVER CACHE, and why the rule is a prefix allowlist
// rather than a file-extension test: /api/v1/media/{id}/{rendition} is a
// SIGNED, hour-rounded, per-tier URL (D16). Putting one in Cache Storage
// cache-first stores a credential — it would keep serving a private group's
// photo, or a DM attachment, to whoever uses the browser next, past logout and
// past the signature's own expiry. The same is true of /uploads/*,
// /user_avatar/* and the old /theta/media/*: since the port those paths
// AUTHORIZE (backend/src/routes/uploads.ts), so they are viewer-dependent too.
// An extension test ("does it end in .png?") cannot tell any of them apart
// from an app icon. A path test can.

// Derived from the registration URL (?v=<build id>), so every deploy ships a
// distinct worker that purges the previous build's caches on activate.
const params = new URL(self.location.href).searchParams;
const BUILD_ID = params.get("v");
// `next dev` (`?dev=1`) caches nothing: dev chunk names are file paths, not
// content hashes, so a cached chunk would keep serving code the server has
// long since changed ("useHasUnseenDmActivity is not a function", a week
// after it was deleted). It drops what an older worker cached, too.
// Two older dev registrations count as dev: `?v=v1`, what next dev registered
// until 2026-10-27 — a page its old worker serves from cache still asks for
// it, and that registration updates to this file and stops caching — and
// plain `/sw.js`, briefly registered after. No image build is named "v1" or
// nothing: its id is a commit, or "build".
const NO_CACHE = params.has("dev") || !BUILD_ID || BUILD_ID === "v1";
const CACHE_VERSION = BUILD_ID;
const STATIC_CACHE = `theta-static-${CACHE_VERSION}`;
const SHELL_CACHE = `theta-shell-${CACHE_VERSION}`;

// WHICH PAGES GET A CACHED COPY (OSO-1616): the sections named here, and never
// an address with a query string. A navigation response is stored under its
// own URL, and several of ours carry a one-time credential there: the sign-in
// link (/adgang/<token>), a password reset and an activation (/u/…), an
// invitation, an event sign-up's confirmation (/tilmelding/<token>), a group
// creation's (/opret-faellesskab/bekraeft/<token>), a name change's undo
// (/navn/fortryd/<token>), `?invite=`, MitID's
// `?code=`. Opening one does not spend it, so a copy in Cache Storage is a
// working credential that any script on the origin can read.
//
// A LIST OF WHAT IS CACHED, NOT OF WHAT IS SECRET, because of how each one
// fails: a new page nobody added here has no offline copy, which somebody
// notices; a new token page nobody added to a list of secrets would be stored
// quietly. For the same reason every query string is left out rather than the
// ones whose names look like credentials.
//
// THE LIST NAMES SECTIONS, SO IT IS ONLY AS GOOD AS WHAT IS INSIDE THEM: a
// token route added under /grupper would be stored. __tests__/sw.test.ts is
// what holds that: every first segment under app/ is on this list or on its
// list of the ones left out, and under a section named here the only variable
// segments allowed are [id], [slug] and [postId]. Nothing checks a credential
// carried some other way.
//
// What a worker from before this stored needs no clean-up of its own: every
// deploy registers this file under a new `?v=`, and `activate` below drops
// the previous build's caches whole.
//
// Also out: /login, /indstillinger (the account's own settings), /forbind (a
// consent screen) and /admin. None is a page to read offline.
const SHELL_SECTIONS = new Set([
  "afgoerelser", "anmeld", "begivenheder", "beskeder", "boernesikkerhed", "feed", "feedback", "gemte",
  "gruppe-kanal", "grupper", "hent-appen", "inviter", "kontakter", "kort", "notifikationer", "om", "opslag",
  "privatlivspolitik", "profil", "soeg", "tilgaengelighed", "velkommen", "vilkaar-for-brug",
]);

function hasShell(url) {
  return !url.search && SHELL_SECTIONS.has(url.pathname.split("/")[1]);
}

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    Promise.all([
      // Clean up old cache versions
      caches.keys().then((keys) =>
        Promise.all(
          keys
            .filter(
              (k) =>
                k.startsWith("theta-") &&
                // Every one under dev; else all but this build's own, by name
                // — a part of a name would keep a longer id's caches.
                (NO_CACHE || (k !== STATIC_CACHE && k !== SHELL_CACHE))
            )
            .map((k) => caches.delete(k))
        )
      ),
      // Navigation preload for faster SW boot — off where the worker leaves
      // every request to the network: nothing would read the preload, and
      // each page would be asked for twice.
      NO_CACHE
        ? self.registration.navigationPreload?.disable()
        : self.registration.navigationPreload?.enable(),
      self.clients.claim(),
    ])
  );
});

// --- Fetch: tiered caching strategy ---

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Only cache same-origin GET requests
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (NO_CACHE) return;

  // 1) _next/static/* — cache-first (content-hashed, immutable)
  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(cacheFirst(request, STATIC_CACHE));
    return;
  }

  // 2) Self-hosted fonts, and the reaction faces (OSO-1293) — cache-first.
  //    Both are the same file for every viewer, and a feed asks for the
  //    same handful of faces on every visit.
  if (url.pathname.startsWith("/fonts/") || url.pathname.startsWith("/emoji/noto/")) {
    event.respondWith(cacheFirst(request, STATIC_CACHE));
    return;
  }

  // 3) Static public assets (icons, favicon, the marketing svgs) — cache-first.
  //
  //    ONLY TOP-LEVEL FILES IN public/: "/icon-192.png", "/favicon.ico",
  //    "/globe.svg". The single-segment test is what makes this safe, and it
  //    replaces an extension test with a `!startsWith("/theta/")` exclusion
  //    that was one route away from being wrong. Every media address in the
  //    product is nested — /api/v1/media/9/full, /uploads/default/original/…,
  //    /user_avatar/…/48/9.png — so none of them can reach this branch, no
  //    matter what extension it grows or which prefix is deleted next.
  if (
    /^\/[^/]+\.(png|ico|svg|woff2?)$/.test(url.pathname)
  ) {
    event.respondWith(cacheFirst(request, STATIC_CACHE));
    return;
  }

  // 4) Navigation requests (HTML pages) — network-first with cache fallback,
  //    for the sections that have one (SHELL_SECTIONS); the rest from the
  //    network alone. Those are still answered here, so the navigation
  //    preload this worker turned on is the request that is used.
  if (request.mode === "navigate") {
    event.respondWith(
      hasShell(url)
        ? networkFirst(request, SHELL_CACHE, event.preloadResponse, event)
        : fromNetwork(request, event.preloadResponse).catch(
            () => new Response("Offline", { status: 503 })
          )
    );
    return;
  }

  // 5) Everything else — network only, no respondWith, browser handles it.
  //    That is /api/v1/* (including signed media), and it is deliberate: an
  //    API answer is viewer-specific and a media URL carries a credential, so
  //    neither belongs in a shared, origin-scoped cache. Offline reads are
  //    React Query's job, in the page, where the session is known.
});

async function cacheFirst(request, cacheName) {
  const cached = await caches.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) {
    const cache = await caches.open(cacheName);
    cache.put(request, response.clone());
  }
  return response;
}

/**
 * NETWORK-FIRST, BUT NOT NETWORK-FOREVER (OSO-741).
 *
 * The fallback below used to be reachable only when the network REJECTED, and
 * a phone whose radio is asleep does not reject — it hangs. Opening the app
 * from a push notification is the worst case for that: the tap wakes a
 * process, a radio and a TLS handshake at once, and until all three finish
 * there is nothing on screen at all. Readers reported "it thinks for a
 * riiiigtig long time, so I always restart" — and restarting is what finally
 * abandons the hung request, which is why it reads as a fix.
 *
 * So the cached shell now wins on TIME as well as on failure: if the network
 * has not answered within NAVIGATION_TIMEOUT_MS and we hold a shell, the
 * reader gets the shell and the app boots against React Query, which is where
 * offline and slow reads were always supposed to be handled.
 *
 * THE SLOW RESPONSE IS STILL WAITED FOR AND STILL CACHED. It is the same
 * promise either way — the race only decides what we RETURN, never whether
 * the network runs — so a slow connection still refreshes the shell for the
 * next navigation instead of pinning whatever was cached first. `waitUntil`
 * is what buys it the time: once we answer from cache the browser is free to
 * kill an idle worker, and the cache write is exactly the work that would be
 * lost.
 *
 * ONLY WHEN THERE IS SOMETHING TO FALL BACK TO. With no cached shell the
 * timeout would trade a slow page for a 503, so we wait however long the
 * network takes. That is also the state of every client for one navigation
 * after each deploy, because `activate` deletes the previous build's caches —
 * the alternative, an unversioned shell cache, would serve a pre-deploy HTML
 * document naming `_next/static` chunks that no longer exist on the server or
 * in STATIC_CACHE, which is a broken page rather than a slow one.
 */
const NAVIGATION_TIMEOUT_MS = 2500;
const TIMED_OUT = Symbol("navigation timeout");

async function fromNetwork(request, preloadResponse) {
  // A rejected/failed navigation preload (seen in Firefox) must not throw us
  // into the stale-cache fallback — fall through to a normal fetch instead.
  let response;
  try {
    response = await preloadResponse;
  } catch {
    response = undefined;
  }
  return response || fetch(request);
}

async function networkFirst(request, cacheName, preloadResponse, event) {
  const network = fromNetwork(request, preloadResponse);

  /**
   * THE WRITE IS NOT IN THE RESPONSE'S PATH, and that is not a style choice:
   * `network` is what the timeout races, so anything awaited inside it is
   * time the reader spends waiting. Cache Storage is the one step here that
   * blocks on a device's disk — a pressured or nearly-full phone can take
   * seconds to store a few hundred kB of HTML — so awaiting the write inside
   * that promise let a document that ARRIVED in 200 ms still lose a 2500 ms
   * race and be thrown away for a stale shell. Exactly backwards.
   *
   * `waitUntil` still covers it, which is the only reason the write survives
   * us answering from cache: the browser may kill an idle worker the moment
   * `respondWith` settles.
   *
   * `clone()` IS THE FIRST STATEMENT, AND NOT AWAITED BEHIND ANYTHING. This
   * handler is attached before the race below, so it runs in the first
   * continuation after `network` resolves — while the body is still
   * pristine. Putting `await caches.open(...)` ahead of the clone broke that:
   * opening a cache is a real storage IPC, orders of magnitude slower than the
   * microtask that settles the race, so by the time it returned `respondWith`
   * held this very Response and the browser had begun reading its body.
   * `clone()` on a disturbed body throws `TypeError`, straight into the catch
   * below — silently, so NOTHING was ever written to the shell cache and the
   * fallback this function exists for had nothing to fall back to.
   *
   * Only real, same-origin successful responses: caching an opaque or error
   * response pins a broken shell that survives reloads.
   */
  event?.waitUntil?.(
    network.then((response) => {
      if (!response || !response.ok || response.type !== "basic") return;
      const copy = response.clone();
      return caches
        .open(cacheName)
        .then((cache) => cache.put(request, copy))
        .catch(() => {
          // A full disk costs the next navigation its shell, nothing more.
        });
    }, () => {})
  );

  const cached = await caches.match(request, { cacheName });
  if (!cached) {
    try {
      return await network;
    } catch {
      return new Response("Offline", { status: 503 });
    }
  }

  const winner = await Promise.race([
    network.catch(() => TIMED_OUT),
    new Promise((resolve) =>
      setTimeout(resolve, NAVIGATION_TIMEOUT_MS, TIMED_OUT)
    ),
  ]);
  return winner === TIMED_OUT || !winner ? cached : winner;
}

// --- Push notification handler ---

self.addEventListener("push", (event) => {
  if (!event.data) return;

  const payload = event.data.json();
  // Any push is a chance to take down a call's ring that has run out.
  event.waitUntil(closeExpiredCallRings());

  // A call ringing (OSO-1656, experiment `calls`): an open tab rings itself;
  // otherwise a notification. A ring that has run out by the time the push
  // arrives is dropped.
  if (payload.type === "call_ring") {
    if (Date.parse(payload.expires_at) <= Date.now()) return;
    event.waitUntil(
      (async () => {
        const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
        // Every visible tab rings itself; the notification still shows unless
        // somebody is looking at Theta (focus on Chrome, never on WebKit: see
        // `lookingAtTheta`), so a push is never silent. Same tag, so they collapse.
        for (const w of windows) {
          if (w.visibilityState === "visible") w.postMessage({ type: "theta.call_ring", call: payload });
        }
        if (await lookingAtTheta()) return;
        await self.registration.showNotification(payload.title, {
          body: payload.body,
          icon: "/icon-192.png",
          badge: "/icon-192.png",
          tag: payload.tag,
          data: {
            url: "/beskeder/" + payload.conversation_id + "?opkald=" + payload.call_id,
            call_id: payload.call_id,
            expires_at: payload.expires_at,
          },
        });
      })()
    );
    return;
  }

  const { title, body, icon, badge, tag, data } = payload;

  event.waitUntil(
    (async () => {
      // The badge moves either way; the banner only when nobody is looking,
      // or when the bell will not list it ("I appen" off, OSO-1298). `typeof`,
      // not a bare truthiness test the minifier may fold (OSO-1220).
      const notInBell = typeof data === "object" && data !== null && data.in_bell === false;
      const shown = !notInBell && (await lookingAtTheta())
        ? Promise.resolve()
        : self.registration.showNotification(title, {
            body,
            icon: icon || "/icon-192.png",
            badge: badge || "/icon-192.png",
            tag: tag || "theta-default",
            data,
            vibrate: [100, 50, 100],
            renotify: true,
          });
      await Promise.all([shown, updateBadge()]);
    })()
  );
});

/** A call's ring notification (tag `call-<id>`) whose `data.expires_at` has passed. */
function callRingExpired(n) {
  const data = n.data;
  return (
    typeof n.tag === "string" &&
    n.tag.startsWith("call-") &&
    typeof data === "object" &&
    data !== null &&
    typeof data.expires_at === "string" &&
    Date.parse(data.expires_at) <= Date.now()
  );
}

/**
 * THE CALL'S RING OUTLIVED THE CALL (OSO-1656): with no tab open nothing else
 * closes it, and a worker cannot keep a timer. Fails soft.
 */
async function closeExpiredCallRings() {
  try {
    const shown = await self.registration.getNotifications();
    for (const n of shown) {
      if (callRingExpired(n)) n.close();
    }
  } catch {
    return;
  }
}

/**
 * A THETA WINDOW ON SCREEN, WITH FOCUS (OSO-842). The server sends every push
 * now — it used to skip one for anybody active in the last two minutes on ANY
 * device, so an open laptop silenced the phone — and each device decides
 * whether it is seen. Here: not while the member is looking at Theta, where
 * the bell already has it.
 *
 * NEVER IN SAFARI. WebKit counts a push that shows no notification against
 * the site and revokes its push subscription after a few; Chrome and Firefox
 * allow it while a window of the origin has focus. So WebKit always shows.
 */
async function lookingAtTheta() {
  const ua = navigator.userAgent || "";
  if (/AppleWebKit/.test(ua) && !/Chrome|Chromium|Edg\//.test(ua)) return false;
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  return windows.some((w) => w.focused && w.visibilityState === "visible");
}

// Notification click — open/focus app and navigate to URL
self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  const url = event.notification.data?.url || "/notifikationer";
  const target = new URL(url, self.location.origin);
  // A call that has run out opens its thread, not its ring.
  if (callRingExpired(event.notification)) target.searchParams.delete("opkald");
  const fullUrl = target.href;

  event.waitUntil(
    Promise.all([openNotification(fullUrl), markRead(event.notification.data?.notification_id)])
  );
});

// OSO-905: the tapped notification is read — and the badge with it. Fails soft, like updateBadge.
async function markRead(id) {
  if (typeof id !== "number") return;
  try {
    await fetch("/api/v1/notifications/read", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json", "X-Theta-Client": "theta-web-sw/0.8.0" },
      body: JSON.stringify({ ids: [id] }),
    });
  } catch {
    return;
  }
  await updateBadge();
}

/**
 * THE SECOND HALF OF OSO-741, and the half that hurts a reader who keeps the
 * app open.
 *
 * `client.navigate()` is a DOCUMENT navigation: it throws away a running app
 * — router, React tree, every warm React Query cache — and reloads the shell
 * over the network to reach a route the app could have rendered from memory.
 * On a phone that is the same multi-second blank screen as a cold start, for
 * a window that was ready the whole time.
 *
 * So ask the page to route itself first (`components/ServiceWorkerNavigation.tsx`),
 * and only navigate the document if nothing answers.
 *
 * THE FALLBACK IS THE POINT, not paranoia. This worker outlives a deploy in
 * both directions: it is installed in browsers whose open page came from an
 * older build with no listener in it, and a page with the listener can still
 * be mid-load when the notification is tapped. Both land on `client.navigate`
 * and behave exactly as they did before this change. What must never happen
 * is the third outcome — focusing a window and leaving the reader on the page
 * they were already looking at, wondering what the notification did.
 */
async function openNotification(fullUrl) {
  const windowClients = await clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });
  const client = windowClients.find((c) =>
    c.url.startsWith(self.location.origin)
  );
  if (!client) return clients.openWindow(fullUrl);

  // CAUGHT, because a rejection here would propagate out of `waitUntil` and
  // skip every branch below — no soft navigation, no `navigate()`, no new
  // window, so the tap does nothing at all. `focus()` rejects on more than one
  // ordinary platform (the client destroyed between `matchAll` and here, a
  // window in another Android task, window-interaction permission spent). The
  // old code never awaited it and always navigated afterwards; failing to
  // raise the window is a much smaller loss than going nowhere.
  await client.focus().catch(() => {});
  if (await requestSoftNavigation(client, fullUrl)) return;

  // `navigate()` rejects on a client this worker does not control — which
  // `includeUncontrolled` deliberately lets through — and on some browsers
  // for a client it merely did not open. A new window beats a dead end.
  try {
    await client.navigate(fullUrl);
  } catch {
    await clients.openWindow(fullUrl);
  }
}

/**
 * Resolves true only once the page has CONFIRMED it will route itself, over a
 * MessageChannel port sent with the request. A bare `postMessage` cannot tell
 * "no listener" apart from "listener handled it", and the difference is
 * whether the reader arrives anywhere.
 *
 * The timeout is short because it is pure added latency on every tap that
 * ends up falling back, and an alive page answers in the same task it
 * receives the message.
 */
const NAVIGATE_ACK_TIMEOUT_MS = 500;

function requestSoftNavigation(client, url) {
  return new Promise((resolve) => {
    let channel;
    try {
      channel = new MessageChannel();
    } catch {
      return resolve(false);
    }
    const settle = (answered) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(answered);
    };
    const timer = setTimeout(() => settle(false), NAVIGATE_ACK_TIMEOUT_MS);
    channel.port1.onmessage = () => settle(true);
    try {
      client.postMessage({ type: "theta:navigate", url }, [channel.port2]);
    } catch {
      settle(false);
    }
  });
}

// Update the app badge with the current unread count.
//
// WAS `GET /theta/notifications`, WHICH STEP 4 DELETES, counting unread rows
// on the client out of a full page of notifications. `GET /api/v1/me` answers
// the same question with two integers the server already computed (§1.10 puts
// both badge counters on one document precisely so nothing has to page a list
// to draw a number), and it is the cheapest authenticated read there is.
//
// The total matches the header's, which adds the same two counters
// (`unreadBadgeTotal` in lib/api/theta.ts) — the badge on the app icon and the
// badge on the bell should never disagree.
//
// FAILS SOFT ON PURPOSE. Signed out, offline, or — for exactly one navigation
// after the cutover deploy — talking to a server that no longer has the route
// this worker was built against: every one of those lands in the same place,
// a generic dot rather than a number, and never an unhandled rejection inside
// a push handler.
async function updateBadge() {
  try {
    const response = await fetch("/api/v1/me", {
      credentials: "include",
      headers: {
        Accept: "application/json",
        // D6: the client header identifies the caller on every request. It is
        // only ENFORCED on cookie-authenticated mutations, and this is a read,
        // but a request with no client name is one nobody can attribute.
        "X-Theta-Client": "theta-web-sw/0.8.0",
      },
    });
    if (!response.ok) return;
    // `{data: Me | null, meta}` — `data` is null when signed out, which is an
    // answer and not an error (§1.6). No badge belongs on a signed-out app.
    const body = await response.json();
    const badges = body?.data?.badges;
    if (!badges) {
      navigator.clearAppBadge();
      return;
    }
    const unreadCount =
      (badges.unreadNotificationCount || 0) + (badges.unreadConversationCount || 0);
    if (unreadCount > 0) {
      navigator.setAppBadge(unreadCount);
    } else {
      navigator.clearAppBadge();
    }
  } catch {
    // Offline or fetch failed — set a generic badge indicator
    try {
      navigator.setAppBadge();
    } catch {
      // Badge API not supported
    }
  }
}
