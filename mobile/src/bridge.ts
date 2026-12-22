import { APP_VERSION, THETA_ORIGIN } from "./config";

/**
 * The JS contract between the shell and the pages inside it. Everything here
 * runs INSIDE the WebView; the web app needs no change for it — except the
 * long-press menu, which only the page can describe (`next-app/lib/nativeMenu.ts`).
 *
 * The app owns the session (src/auth) and talks to the API itself, so the
 * pages are only content now: they report where they are and hand the web's
 * "Log ud" to the app.
 *
 * Page → native (`window.ReactNativeWebView.postMessage`, JSON):
 *   { type: "route", path, nav } — every navigation, SPA ones included; path + query + hash;
 *                           nav: how — "load" | "push" | "replace" | "pop"
 *   { type: "open", path }  — a tapped link the app takes over (`takeOver`); the page stayed put
 *   { type: "logout" }      — the web's "Log ud" was pressed (the request is held back)
 *   { type: "accountDeleted" } — the web's "Slet konto" went through (DELETE /api/v1/me answered 2xx)
 *   { type: "menu", id, rect, reactions?, actions } — a long-press; the shell draws the menu
 *   { type: "close" }       — a page that is done asks its pushed screen to close (an event's `?rediger=`)
 *   { type: "pin", point, address, token? } — /kort/naal's "Brug": the chosen pin (both null: none) and, from a group's
 *                           picker (`?mode=group`), its area token (null: none), for the form that opened the picker
 *
 * What the shell can do is on `<html>`: `data-native-menus="1"` (the menu
 * message) and `data-native-caps` (NATIVE_CAPS, space-separated). A page sends
 * a message only when its token is there — the web ships to prod before phones
 * update (spec 2026-09-24 §3.2). `data-native-app` is the app's version as
 * JSON (`APP_VERSION`), for /om.
 *
 * Native → page (`injectJavaScript`):
 *   window.__thetaShell.go(path, replace?) — a tapped link the app left to the page;
 *                                          replace: undo a navigation the app took over
 *   history.back()                      — undo a pushed navigation the app took over
 *   a `theta:native-menu` event { id, key, emoji? } — what was picked in a menu
 */

/** An action in a page's long-press menu. `copy`/`share` the app does itself. */
export type WebMenuAction = { key: string; label: string; destructive?: boolean; copy?: string; share?: string };

/** A long-press menu, as the page describes it. `rect` is in the WebView's own coordinates. */
export type WebMenuMessage = {
  type: "menu";
  id: number;
  rect: { x: number; y: number; width: number; height: number };
  reactions?: { options: string[]; current: string | null };
  actions: WebMenuAction[];
};

/**
 * The capability tokens this shell announces (spec 2026-09-24 §3.2):
 * `event-discussion` — an event page shows a "Diskussion · N opslag" row,
 * linking to the discussion screen, instead of the discussion inline.
 * `close` — a pushed web screen closes itself on a `close` message.
 * `mitid-banner` is no longer announced: neither the web nor the app has a
 * MitID banner any more (the feed's profile card asks, 2026-12-01).
 * `ready` is no longer announced: only the web's /feedback said it, and the
 * app draws Giv feedback itself now (OSO-953, app/feedback.tsx).
 *
 * `pin-picker` — /kort/naal (the pin picker, src/geo/PinPickerScreen.tsx) may
 * post `pin` to this shell.
 *
 * `composer` is no longer announced: the composer is native (spec 2026-09-25
 * §2.8) and nothing opens the web's `?ramme=1` pages, which the web keeps for
 * app versions installed before it.
 */
export const NATIVE_CAPS = ["event-discussion", "close", "pin-picker"] as const;

export type BridgeMessage =
  | { type: "route"; path: string; nav: "load" | "push" | "replace" | "pop" }
  | { type: "open"; path: string }
  | { type: "logout" }
  | { type: "accountDeleted" }
  | { type: "close" }
  | { type: "pin"; point: { lat: number; lng: number } | null; address: string | null; token?: string | null }
  | WebMenuMessage;

export function parseBridgeMessage(data: string): BridgeMessage | null {
  try {
    const msg = JSON.parse(data);
    return msg && typeof msg.type === "string" ? (msg as BridgeMessage) : null;
  } catch {
    return null;
  }
}

/**
 * ONLY THETA'S OWN PAGES TALK TO THE APP. A WebView can show other sites too
 * (MitID's pages, `config.ts` `staysInApp`; an embed's frame), and every
 * frame can reach the message handler, so a message counts only when the
 * frame it came from is on Theta's origin. `url` is the message event's
 * `nativeEvent.url`, which react-native-webview (13.16) fills differently:
 * - iOS: the sending frame's own address (`WKScriptMessage.frameInfo`), a
 *   subframe's included;
 * - Android, on a WebView with `WEB_MESSAGE_LISTENER` (any current one): the
 *   sending frame's origin, "null" for an opaque one;
 * - Android without it (an old system WebView): the top page's address, so a
 *   frame inside one of Theta's pages cannot be told from the page.
 * Neither platform says whether the frame was the top one, so a frame on
 * Theta's origin counts as the page.
 */
export function fromTheta(url: string | undefined): boolean {
  if (!url) return false;
  try {
    return new URL(url).origin === THETA_ORIGIN;
  } catch {
    return false;
  }
}

/** What a page may hand to the phone to open outside the app: a web page, a mail, a call. */
export function opensOutside(url: string): boolean {
  return /^(https?|mailto|tel):/i.test(url);
}

/**
 * Hands the session cookie to a page that lost it (Shell.tsx), and reloads
 * `start`. The page checks its own origin when it runs: a WebView may have
 * moved on to another site since the message that asked for it.
 */
export function sessionCookieScript(token: string, start: string): string {
  const secure = THETA_ORIGIN.startsWith("https:") ? "; secure" : "";
  return `if(location.origin===${JSON.stringify(THETA_ORIGIN)}){document.cookie=${JSON.stringify(`_t=${token}; path=/; samesite=lax${secure}`)};location.replace(${JSON.stringify(start)});}true;`;
}

/**
 * Injected before the page's own scripts. `dockSpace` is the height the
 * floating dock covers; it is exposed as `--native-dock-space` and reserved at
 * the bottom of the body so the last post can be scrolled clear of the dock.
 *
 * On `hiddenRoutes` (where the shell hides the dock) `<html>` gets
 * `data-native-dock="hidden"`: no padding, `--native-dock-space: 0`, and no
 * rubber-band overscroll, so a page that fits the screen does not scroll.
 *
 * A tapped link whose path matches `takeOver` (a native screen or a tab's root
 * page, src/shell/routes.ts) never navigates the page: it is stopped before
 * the web's router sees it (Next's Link bails on `defaultPrevented`) and handed
 * to the app as `open`. Navigations the page makes itself still arrive as
 * `route`, and the app undoes those (Shell.tsx).
 *
 * A PUSHED page (WebScreen, under a native header with its back button) gets
 * `data-native-screen="pushed"`: the web hides its own header there (OSO-821).
 * The native header above it has no title — the page names itself.
 *
 * An EMBEDDED page (a group's Statistik, Massepost, Bot under the app's own
 * admin tab row) also gets `data-native-embedded`: the web hides its own way
 * back and its own tab row there. The server never sets it, so the page's
 * own `<html>` cannot take it away again.
 *
 * `theme` is the scheme the app is in ("dark" or "light", its Udseende
 * choice resolved — src/settings/appearance.ts), written where the web's own
 * Udseende page keeps it — before the page's boot script in
 * next-app/app/layout.tsx reads it — so a page opened in the app matches.
 *
 * `look`, the rest of Udseende (src/settings/appearance.ts), the same way: the
 * text size, and the two switches as they are IN EFFECT — a phone's Fed tekst
 * or contrast setting included, which a web page has no way to read.
 */
export type PageLook = { textSize: string; scale: number; bold: boolean; contrast: boolean };

/** next-app/lib/appearance.ts `TEXT_PERCENT`. */
const WEB_TEXT_PERCENT: Record<string, number> = { small: 90, normal: 100, large: 115, larger: 130 };

/** The look's three keys, where the web keeps them (next-app/lib/appearance.ts). */
function storeLook(look: PageLook): string {
  return `try { localStorage.setItem("theta-text-size", ${JSON.stringify(look.textSize)}); localStorage.setItem("theta-bold-text", "${look.bold ? 1 : 0}"); localStorage.setItem("theta-high-contrast", "${look.contrast ? 1 : 0}"); } catch (e) {}`;
}

/**
 * A change of look while a page is open (TabWebView): stored as above, and
 * applied as the web's `applyLook` does — the root's font size and classes.
 */
export function liveLookScript(look: PageLook): string {
  // The web's own steps, not the app's TEXT_SCALE: the app's Normal and Lille
  // are a notch smaller (OSO-1464), the page should look as it does on the web
  // and as it will after a reload, when the web reads `theta-text-size` itself.
  const percent = WEB_TEXT_PERCENT[look.textSize] ?? 100;
  return `${storeLook(look)}(function(){var r=document.documentElement;r.style.fontSize=${JSON.stringify(percent === 100 ? "" : `${percent}%`)};r.classList.toggle("bold-text",${look.bold});r.classList.toggle("high-contrast",${look.contrast});})();true;`;
}

export function bootstrapScript(dockSpace: number, hiddenRoutes: RegExp, takeOver: RegExp, pushed = false, theme = "system", embedded = false, waitStart?: number, look?: PageLook): string {
  return `
(function () {
  // ONE WAIT, NOT TWO: the page's loader counts from when the app opened it,
  // so the app's loader over the view and the page's own are one (the web's
  // lib/loadClock.ts). Only the first document's: a later one (a reload, a
  // link the page follows) is the page's own — this runs for every document,
  // each in a fresh window, so the view's session remembers it was used.
  ${waitStart === undefined ? "" : `try { if (!sessionStorage.getItem("theta-wait-start-used")) { sessionStorage.setItem("theta-wait-start-used", "1"); window.__thetaWaitStart = ${Math.round(waitStart)}; } } catch (e) {}`}
  if (window.__thetaShell) return;
  try { localStorage.setItem("theta-theme", ${JSON.stringify(theme)}); } catch (e) {}
  ${look ? storeLook(look) : ""}
  var post = function (m) { window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify(m)); };
  var origFetch = window.fetch.bind(window);

  // THE APP LOGS OUT, NOT THE PAGE. The session is the app's (its token is in
  // the Keychain/Keystore, the page shares it through the cookie), so the web's
  // "Log ud" is handed to the app, which unregisters push, revokes the session
  // and shows its own login. The page's request never leaves: answering it
  // with a 204 lets the web's own code carry on as if it had.
  window.fetch = function (input, init) {
    try {
      var url = typeof input === "string" ? input : (input && input.url) || String(input);
      var method = ((init && init.method) || (input && input.method) || "GET").toUpperCase();
      if (method === "DELETE" && url.split("?")[0].endsWith("/api/v1/sessions/current")) {
        post({ type: "logout" });
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      // "Slet konto" (OSO-692) is the page's to do — it asks for the password
      // and shows the refusals — but once it has gone through, the session the
      // app holds is dead too, and the app has to hear it before the page
      // lands on /login and looks like a lost cookie.
      if (method === "DELETE" && url.split("?")[0].endsWith("/api/v1/me")) {
        return origFetch(input, init).then(function (res) {
          if (res.ok) post({ type: "accountDeleted" });
          return res;
        });
      }
    } catch (e) {}
    return origFetch(input, init);
  };

  // THE PAGE'S MARKS AND THE DOCK'S ROOM, once there is a page to mark: a
  // script run this early can come before <html> exists, and one thrown error
  // here stopped everything below it (the links, the route, \`close\`).
  var root = function (fn) {
    if (document.documentElement || !window.MutationObserver) return fn();
    var o = new MutationObserver(function () {
      if (!document.documentElement) return;
      o.disconnect();
      fn();
    });
    o.observe(document, { childList: true });
  };
  var style = document.createElement("style");
  style.textContent =
    ":root{--native-dock-space:${dockSpace}px}" +
    ":root[data-native-dock=hidden]{--native-dock-space:0px;overscroll-behavior:none}" +
    "body{padding-bottom:var(--native-dock-space)!important}";
  // In <head>, and back there if it goes: React's hydration removes from the
  // document what it did not draw itself, and a page whose end lay under the
  // dock was what was left (Thea, 2026-10-07: "cut off by the menu").
  var keepStyle = function () {
    if (style.parentNode !== document.head && document.head) document.head.appendChild(style);
    else if (!style.parentNode) document.documentElement.appendChild(style);
  };
  root(function () {
    var html = document.documentElement;
    html.dataset.nativeShell = "1";
    // What this shell can do beyond the dock, so a page never sends a message an
    // older shell would choke on: an app still running a bundle from before the
    // long-press menu reads every unknown message as a route change.
    html.dataset.nativeMenus = "1";
    html.dataset.nativeCaps = ${JSON.stringify(NATIVE_CAPS.join(" "))};
    html.dataset.nativeApp = ${JSON.stringify(JSON.stringify(APP_VERSION))};
    if (${embedded}) html.dataset.nativeEmbedded = "1";
    if (${pushed}) html.dataset.nativeScreen = "pushed";
    keepStyle();
    if (window.MutationObserver) new MutationObserver(keepStyle).observe(html, { childList: true, subtree: true });
  });

  var hiddenRoutes = ${hiddenRoutes.toString()};
  var takeOver = ${takeOver.toString()};
  window.addEventListener("click", function (e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
    if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
    var u = new URL(a.href, location.href);
    // Another site, or this page's own hash/query: the page's.
    if (u.origin !== location.origin || u.pathname === location.pathname) return;
    if (!takeOver.test(u.pathname)) return;
    e.preventDefault();
    // Ours now, and no business of the page's: let through, the page's own
    // "a page is on its way" (NavigationPending) read the cancelled link as
    // a navigation and hid the page behind its placeholder for 15 seconds.
    e.stopPropagation();
    post({ type: "open", path: u.pathname + u.search + u.hash });
  }, true);

  var lastPath = null;
  var reportRoute = function (nav) {
    // With the hash: a link to a post's #kommentar-N opens the native post at that comment.
    var p = location.pathname + location.search + location.hash;
    if (p === lastPath) return;
    lastPath = p;
    root(function () { document.documentElement.dataset.nativeDock = hiddenRoutes.test(p) ? "hidden" : "shown"; });
    post({ type: "route", path: p, nav: nav });
  };
  history.pushState = (function (orig) {
    return function () { var r = orig.apply(this, arguments); reportRoute("push"); return r; };
  })(history.pushState);
  history.replaceState = (function (orig) {
    return function () { var r = orig.apply(this, arguments); reportRoute("replace"); return r; };
  })(history.replaceState);
  window.addEventListener("popstate", function () { reportRoute("pop"); });
  window.addEventListener("hashchange", function () { reportRoute("pop"); });

  window.__thetaShell = {
    go: function (path, replace) {
      var r = window.next && window.next.router;
      // window.next.router exists a moment before the app router is ready, and
      // a call then throws "Router action dispatched before initialization"
      // (a news push opening /om/nyheder, 2026-12-22): load the page instead.
      if (r && r.push) {
        try { r[replace ? "replace" : "push"](path); return; } catch (e) {}
      }
      location[replace ? "replace" : "assign"](path);
    },
  };

  reportRoute("load");
})();
true;`;
}
