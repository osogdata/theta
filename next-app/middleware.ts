import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { isComposerRoute } from "./lib/groupSlug";
import { applyLegacyPlan, planLegacyRedirect } from "./lib/legacyPaths";
import { resolveLegacyId } from "./lib/api/legacy-ids";
import { LOCALE_COOKIE, LOCALE_COOKIE_MAX_AGE, isLocale } from "./lib/i18n/core";
import { followsSchemeRedirect, handoffPage } from "./lib/mitidHandoff";
import { PAGE_HEADER } from "./lib/twoStep";

/** Routes that don't require authentication. */
const PUBLIC_PATHS = [
  "/login",
  /** An old login mail's link: the page that says it no longer works (2026-12-01). */
  "/adgang",
  /** An event sign-up's confirmation link (OSO-785): its reader has no session yet. */
  "/tilmelding",
  /**
   * A name change's "Fortryd" link (backend drizzle/0200): pressing it signs
   * every session of the account out, and its reader may have none.
   */
  "/navn/fortryd",
  "/om",
  "/u/activate-account",
  "/u/password-reset",
  "/begivenheder",
  /** Read before signing up, so it cannot sit behind a login (OSO-698). */
  "/privatlivspolitik",
  /** The terms of use: read before signing up, as the privacy policy. */
  "/vilkaar-for-brug",
  /** How to use Theta with a screen reader, and how to report what fails: read before signing up too (OSO-1339). */
  "/tilgaengelighed",
  /** Linked from Google Play's child safety form, which requires it public (OSO-891). */
  "/boernesikkerhed",
  /** Every way to get Theta (OSO-1176), passed on to people who are not in yet. */
  "/hent-appen",
  /**
   * The launch page (OSO-1500), and the page its confirm mail links to
   * (`/opret-faellesskab/bekraeft/<token>`): both are for people with no
   * session yet. The page has its own signed-in arm.
   */
  "/opret-faellesskab",
  /**
   * The open group invitation link (OSO-409). Signed out is its normal reader:
   * the link is posted where people who have never heard of Theta are, and the
   * page's own signup form is what they came for. Without this entry the
   * feature redirects its entire audience to /login.
   *
   * And `/invitationer/[token]`, a personal group invitation, since open
   * sign-up (2026-12-02): an emailed invitation to a new address now opens it
   * rather than the sign-up form, and the page has its own signed-out arm
   * ("Log ind på Theta" / "Ny på Theta? Opret konto").
   */
  "/invitationer/link",
  /** A member's personal link onto Theta (OSO-454): the same audience, the same reason. */
  "/invitationer/personlig",
  /** A group conversation's invitation link (OSO-1713): sent to friends who are not on Theta yet. */
  "/invitationer/samtale",
  /** A Messenger name's claim link (OSO-1021): sent to people who are not on Theta yet. */
  "/invitationer/messenger",
  /**
   * An organisation's invitation (backend drizzle/0217, OSO-2344): mailed to
   * people who are mostly not on Theta yet; the page signs them up. Outside
   * `/invitationer` because the shipped app claims that path.
   */
  "/organisationsinvitation",
  /**
   * A request for somebody else's MitID Erhverv (backend drizzle/0220): sent
   * to whoever holds the organisation's business login, who may have no
   * Theta account. Outside the paths the shipped app claims.
   */
  "/organisationsbekraeftelse",
  /**
   * Group pages (OSO-698, on OSO-695's visibility model). The privacy policy
   * says a public group's posts "kan læses af alle, også uden login", and the
   * backend already serves them to an anonymous viewer — this redirect was the
   * only thing standing between a signed-out browser and the page. The pages
   * carry their own signed-out arms: a public group renders read-only
   * (`can.createPost` is false with no session), a private group renders its
   * shell with the "Anmod om adgang" card — so does a Skjult one, by its
   * random id (OSO-932) — and a 404 renders "findes ikke"
   * (`GroupLayoutClient`) — the line is the backend's visibility
   * predicate, exactly as for the crawlers this middleware already let
   * through. The two account-bound pages under the prefix are excepted below.
   */
  "/grupper",
  /**
   * The short post link (OSO-883): what a post's share button hands out. The
   * page only redirects — to the post's group page, which is public above, or
   * to /feed when the post does not resolve for this visitor — so a signed-out
   * reader of a public group's post lands on it rather than on /login, exactly
   * as the group-scoped address it replaced did. A private group's post does
   * not resolve without a session and lands on /feed, which asks for a login.
   */
  "/opslag",
  /**
   * The signed link in a notification mail's footer (OSO-924). The token in
   * the path is the credential and opens only that member's email switches,
   * so asking for a login first would defeat the link it exists for.
   */
  "/email-indstillinger",
];

/**
 * Signed-in-only pages inside the public `/grupper` prefix: "mine" is the
 * viewer's own list and "opret" writes as the viewer. Both are ABOUT a
 * session, so a signed-out visitor gets the login redirect rather than an
 * empty list or a form whose submit can only 401.
 */
const SESSION_ONLY_PATHS = ["/grupper/mine", "/grupper/opret"];
// The composer routes (`/grupper/{slug}/skriv`, `…/opslag/{id}/rediger`) write
// as the viewer too — `isComposerRoute`, since a slug sits in the middle.

/**
 * Prefixes that are proxied to the backend or are internal API routes.
 *
 * This list mirrors `next.config.ts`'s rewrite table and must be kept in step
 * with it: a path here skips the session redirect below, so a prefix that
 * outlives its rewrite proxies nothing and merely exempts a 404 from
 * authentication — harmless, but one more place a reader has to check to answer
 * "is /theta still reachable?".
 *
 * `/theta/` is gone with the rewrite, and so are `/posts.json`, `/session`,
 * `/notifications.json`, `/notifications/`, `/images/` and `/polls/` — legacy
 * API paths §4.1 Step 4 deletes and nothing in this app calls.
 *
 * `/uploads/`, `/user_avatar/` and `/letter_avatar_proxy/` stay because they
 * still proxy: they serve bytes addressed by strings baked into migrated post
 * bodies and already-sent mail, and `backend/src/routes/uploads.ts` keeps
 * serving all three past the cutover. `/api/` covers `/api/v1/*` and Next's own
 * route handlers. `/u/` stays for the fallback rewrite.
 *
 * Note the trailing slash on `/uploads/`. It was `/uploads`, a prefix of
 * `/uploads.json` too — one entry covering the legacy upload API and the legacy
 * byte paths at once. Those have parted company: the API is gone, the bytes
 * stay, so the entry must stop matching both.
 */
const API_PREFIXES = [
  "/api/",
  /**
   * Theta's OIDC provider (connected apps). An app sends a signed-out browser
   * to `/oidc/auth`; the provider decides where it goes from there (its
   * interaction route: /login, then the consent page `/forbind/[uid]`).
   */
  "/oidc/",
  /**
   * A verification provider's signed events (contracts §6, backend
   * `routes/hooks-verification.ts`). Server to server, authenticated by an
   * HMAC; never a page, so never a reason to send anybody to /login.
   */
  "/hooks/verification/",
  "/uploads/",
  "/letter_avatar_proxy/",
  "/user_avatar/",
  "/u/",
];

function isPublic(pathname: string) {
  if (pathname.endsWith("/opengraph-image")) return true;
  // A personal group invitation (see "/invitationer/link" above): one segment, the token.
  if (/^\/invitationer\/[^/]+\/?$/.test(pathname)) return true;
  if (
    isComposerRoute(pathname) ||
    SESSION_ONLY_PATHS.some(
      (p) => pathname === p || pathname.startsWith(p + "/")
    )
  ) {
    return false;
  }
  return PUBLIC_PATHS.some(
    (p) => pathname === p || pathname.startsWith(p + "/")
  );
}

function isApiRoute(pathname: string) {
  return API_PREFIXES.some(
    (p) => pathname === p || pathname.startsWith(p)
  );
}

const CRAWLER_UA_PATTERNS = [
  // Facebook / Meta
  "facebookexternalhit",
  "facebot",
  // Twitter / X
  "twitterbot",
  // LinkedIn
  "linkedinbot",
  // WhatsApp / Telegram / Signal
  "whatsapp",
  "telegrambot",
  // Slack / Discord / Teams
  "slackbot",
  "discordbot",
  "skype",
  // Apple / Google / Bing
  "applebot",
  "googlebot",
  "bingbot",
  "duckduckbot",
  // Pinterest / Flipboard / LINE
  "pinterest",
  "flipboard",
  "line-poker",
  "vkshare",
  // Theta's own link unfurling (Discourse onebox)
  "discourse forum onebox",
  // Preview tools
  "iframely",
  "opengraph",
  "og-",
  "socialsharepreview",
  "prerender",
  "headlesschrome",
];

function isSocialCrawler(request: NextRequest) {
  const ua = (request.headers.get("user-agent") ?? "").toLowerCase();
  return CRAWLER_UA_PATTERNS.some((pattern) => ua.includes(pattern));
}

/**
 * Is this a person navigating in a browser, as opposed to something fetching
 * the page for its OG tags (link unfurlers, preview tools, Discourse onebox)?
 *
 * The UA allowlist above can only ever cover crawlers we thought of, and every
 * one it misses gets bounced to /login and unfurls as the generic Theta card.
 * So we invert the test: redirect only when we're confident it's a browser.
 *
 * Browsers send Sec-Fetch-* on every request (Chrome/Edge/Firefox, Safari 16.4+)
 * and a "Mozilla/5.0 (<platform>)" UA; HTTP clients send neither.
 */
function isBrowserNavigation(request: NextRequest) {
  const dest = request.headers.get("sec-fetch-dest");
  if (dest) return dest === "document";
  return /^Mozilla\/5\.0 \(/.test(request.headers.get("user-agent") ?? "");
}

/**
 * ADDRESSES FROM BEFORE OSO-883, REDIRECTED FOREVER (308).
 *
 * An old group slug or an old sequential id is rewritten to the current
 * address in ONE redirect, however many old parts the path carries
 * (`/grupper/albumklubben/opslag/187`). `planLegacyRedirect` is pure and finds
 * nothing in a current address, so a normal request makes no lookup; only a
 * path that carries an old part asks the backend — with the visitor's cookie,
 * because the mapping is viewer-scoped (a member resolves their own Skjult
 * group's old slug or number; a stranger gets the 404 of a group that does
 * not exist — OSO-932).
 * Anything that does not resolve passes through.
 */
async function legacyRedirect(request: NextRequest): Promise<NextResponse | null> {
  const parts = planLegacyRedirect(request.nextUrl.pathname, request.nextUrl.searchParams);
  if (parts.length === 0) return null;
  const resolved = await Promise.all(
    parts.map((p) => resolveLegacyId(p.kind, p.old, request.headers)),
  );
  const target = applyLegacyPlan(parts, resolved, request.nextUrl);
  return target ? NextResponse.redirect(target, 308) : null;
}

export async function middleware(request: NextRequest): Promise<NextResponse> {
  const { pathname } = request.nextUrl;

  /**
   * MITID FOR THE APP (OSO-846). MitID refuses embedded WebViews, so the app
   * runs the flow in the system's auth session with /verificer — the redirect
   * URI already registered at Idura — as its callback, and a state starting
   * "app.". That callback belongs to the app: send code/state (or error) to
   * `theta://verificer` untouched. A server redirect and not a script, because
   * Chrome Custom Tabs may refuse a JS jump to a custom scheme without a user
   * gesture; and FIRST, because the auth session carries no `_t` cookie and
   * would otherwise be sent to /login below.
   *
   * Not on Android: some Android browsers drop that redirect silently, so
   * they get a page with a button instead (lib/mitidHandoff.ts).
   */
  /**
   * MITID ERHVERV ON A REQUEST'S PAGE (backend drizzle/0220). The page starts
   * the login with /verificer, the redirect URI registered at Idura, and a
   * state of "org." and its own token. The holder may be signed out, so the
   * callback goes straight back to that page, which finishes the login
   * (the SDK reads code/state wherever it lands, and its PKCE verifier is in
   * this tab's storage). Only a token's characters are let through.
   */
  const orgState = pathname === "/verificer" ? request.nextUrl.searchParams.get("state") : null;
  if (orgState?.startsWith("org.") && /^[A-Za-z0-9._-]{20,200}$/.test(orgState.slice(4))) {
    const back = request.nextUrl.clone();
    back.pathname = `/organisationsbekraeftelse/${orgState.slice(4)}`;
    return NextResponse.redirect(back, 302);
  }

  if (
    pathname === "/verificer" &&
    request.nextUrl.searchParams.get("state")?.startsWith("app.")
  ) {
    const ua = request.headers.get("user-agent");
    if (followsSchemeRedirect(ua)) {
      return NextResponse.redirect(`theta://verificer${request.nextUrl.search}`, 302);
    }
    const cookieLocale = request.cookies.get(LOCALE_COOKIE)?.value;
    return new NextResponse(handoffPage(request.nextUrl.search, ua, isLocale(cookieLocale) ? cookieLocale : "da"), {
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        // The query carries a one-time code: never cached, never sent on.
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
      },
    });
  }

  /**
   * A LINK THAT CHOOSES THE LANGUAGE: `?lang=kl` (or `da`, `en`). theta.gl
   * redirects here with it, because a cookie for this host cannot be set from
   * another domain. Store the choice the way the language setting does — the
   * `theta_locale` cookie — and send the reader to the same address without
   * the parameter, so it is not bookmarked or shared along. An unknown value
   * is left alone. A signed-in member who has chosen a language under
   * Udseende keeps it: `LocaleSync` follows the account, not the link.
   */
  const lang = request.nextUrl.searchParams.get("lang");
  if (isLocale(lang) && !isApiRoute(pathname)) {
    const clean = request.nextUrl.clone();
    clean.searchParams.delete("lang");
    const response = NextResponse.redirect(clean, 302);
    response.cookies.set(LOCALE_COOKIE, lang, {
      path: "/",
      maxAge: LOCALE_COOKIE_MAX_AGE,
      sameSite: "lax",
    });
    return response;
  }

  // The /posts.json GET guard went with the route it guarded. It existed
  // because `/posts.json` was proxied so the legacy composer could POST, while
  // core's GET on the same path is a site-wide "latest posts" firehose that
  // ignores Theta's group privacy — so the middleware refused the method the
  // app did not use. `next.config.ts` no longer proxies the path at all, which
  // refuses both methods for every caller with no rule to remember. Writing a
  // post is `POST /api/v1/groups/{ref}/posts`.

  if (isApiRoute(pathname)) return NextResponse.next();

  // Before the session check: an old address resolves under whatever session
  // arrived, and a signed-out visitor sent to /login would only come back to
  // the old address afterwards.
  const legacy = await legacyRedirect(request);
  if (legacy) return legacy;

  // Never intercept static assets or public pages
  if (isPublic(pathname)) return NextResponse.next();

  // Discourse sets the `_t` cookie for authenticated sessions
  const hasSession = request.cookies.has("_t");

  // Let anything that isn't a person in a browser through, so link previews
  // resolve.
  //
  // THE SHELL IS NO LONGER EMPTY, and this comment used to say it was. OSO-673
  // seeds `/grupper/{slug}` and the post page from server-side reads, and those
  // reads forward whatever cookie arrived — which for a request let through
  // here is none. The row-level rules then answer as they do for any anonymous
  // caller: a private or secret group's post is a 404 and nothing is seeded,
  // while a PUBLIC group's post is served, so its body is now in the HTML this
  // branch returns.
  //
  // That is still not a disclosure. `GET /api/v1/posts/{id}` is viewer-scoped
  // rather than session-required, so the same anonymous caller can already read
  // the same document straight from the API; the page having it too saves a
  // scraper one request and grants it nothing. What matters is that the line is
  // drawn by the backend's visibility predicate and not here, and that
  // generateMetadata exposes no post of a non-public group.
  if (isSocialCrawler(request) || !isBrowserNavigation(request)) {
    return NextResponse.next();
  }

  if (!hasSession) {
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = "/login";
    loginUrl.searchParams.set("redirect", pathname);
    return NextResponse.redirect(loginUrl);
  }

  // A signed-in page load: its server reads send a session that has not passed
  // two-step to the two-step screen, and this is where it comes back to
  // (OSO-2225, `lib/api/theta-server.ts`).
  const headers = new Headers(request.headers);
  headers.set(PAGE_HEADER, `${pathname}${request.nextUrl.search}`);
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: [
    /*
     * Match all paths except:
     * - _next/static, _next/image (Next.js internals)
     * - favicon.ico, favicon.png, and other static files
     *
     * A TOP-LEVEL `public/` FILE IS NOT EXEMPT UNLESS IT IS NAMED HERE, AND
     * ONE THAT AN EMAIL LOADS MUST BE (OSO-459). `isBrowserNavigation()` is
     * true for any request with no `Sec-Fetch-Dest` whose UA starts
     * `Mozilla/5.0 (`, which is exactly what Gmail's image proxy
     * (`… (via ggpht.com GoogleImageProxy)`) and Thunderbird send — so a
     * cookieless fetch of an unlisted asset is answered with a 307 to
     * `/login`, the proxy follows it, and the reader gets login HTML where the
     * picture should be. `email-header-2.png` is the header of every system
     * mail we send (`email-header-dark-2.png` the digest's, in dark mode) and
     * is always fetched exactly that way. The un-suffixed indigo lockups stay
     * listed: mail already sent still points at them.
     *
     * `/kanal` IS SENTRY'S TUNNEL (`app/kanal/route.ts`, and `SENTRY_TUNNEL`
     * in lib/sentry-shared.ts, which the middleware test holds this to). The
     * browser SDK POSTs error reports there, and on a browser old enough to send
     * no `Sec-Fetch-Dest` a signed-out member's report would be answered with
     * the login redirect and lost. Anchored with `$` so it does not also exempt
     * a page that merely starts with the word.
     *
     * `.well-known/` IS THE APP LINK HANDSHAKE (lib/appLinks.ts). Apple's CDN
     * refuses a redirect, and the files are the same for every caller. It also
     * serves security.txt (lib/securityTxt.ts), which must reach a signed-out
     * reader, so keep the whole prefix exempt.
     *
     * `emoji/noto/` ARE THE REACTION FACES (OSO-1293, lib/emoji/noto.ts),
     * which the app fetches with expo-image: a cookieless request with no
     * `Sec-Fetch-Dest`, the same for every caller.
     */
    "/((?!_next/static|_next/image|favicon\\.ico|favicon\\.png|email-header\\.png|email-header-dark\\.png|email-header-2\\.png|email-header-dark-2\\.png|manifest\\.json|sw\\.js|icon-.*\\.png|fonts/|emoji/noto/|robots\\.txt|kanal$|\\.well-known/).*)",
  ],
};
