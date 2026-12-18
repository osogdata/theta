import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { config, middleware } from "../middleware";
import { handoffPage } from "../lib/mitidHandoff";
import { SENTRY_TUNNEL } from "../lib/sentry-shared";
import { resolveLegacyId } from "../lib/api/legacy-ids";

vi.mock("../lib/api/legacy-ids", () => ({ resolveLegacyId: vi.fn() }));
const resolve = vi.mocked(resolveLegacyId);

/** A current group id: random, 15 digits (OSO-883). */
const G = "412345678901234";

/**
 * WHAT THIS FILE PINS, AND WHAT CHANGED UNDER IT
 *
 * It was written as regression cover for the anonymous core-endpoint leak:
 * Theta enforced group privacy only in its own controllers, so any stock
 * Discourse route that reached the browser served private- and secret-group
 * posts to callers with no session at all. The middleware's job was to refuse
 * the ones `next.config.ts` proxied but the app did not use.
 *
 * THE FIX MOVED ONE LAYER OUT. The cutover deletes the rewrites themselves —
 * `/theta/:path*`, `/posts.json`, `/session*`, `/uploads.json`,
 * `/notifications*`, `/polls/*` — so those paths no longer reach the backend
 * from this origin AT ALL, for any method, with or without a session. A guard
 * in the middleware for a path that is not proxied is a rule about nothing,
 * and the assertions below moved with it: the property to pin is now "this is
 * not waved through as an API route", which is exactly the shape the `/t/`
 * case here has had since ITS rewrite was removed.
 *
 * `isApiRoute()` is the thing under test in both shapes. A path on that list
 * skips the session check; a path off it is treated as an app page, so a
 * logged-out browser gets the login redirect and a page that does not exist
 * 404s in Next's own router rather than being proxied anywhere.
 */
function request(path: string, method = "GET", headers: HeadersInit = {}) {
  return new NextRequest(`https://app.theta.dk${path}`, { method, headers });
}

/** A logged-out person in a browser — the case the leak was reachable from. */
const BROWSER = { "sec-fetch-dest": "document" };

/** The assertion for "not on the API allowlist any more". */
function expectsLogin(res: Response) {
  expect(res.status).toBe(307);
  expect(res.headers.get("location")).toContain("/login");
}

describe("middleware: the legacy surface is no longer an API route", () => {
  /**
   * `/posts.json` was proxied so the legacy composer could POST a new post,
   * and core's GET on the same path is the site-wide latest-posts firehose
   * that ignores group privacy — so the middleware had to refuse GET while
   * letting POST through. Nothing is proxied now: writing a post is
   * `POST /api/v1/groups/{ref}/posts`, and BOTH methods are refused by the
   * absence of a rewrite rather than by a method check somebody has to keep.
   */
  it("no longer treats /posts.json as a proxied API route", async () => {
    expectsLogin(await middleware(request("/posts.json", "GET", BROWSER)));
  });

  it("does not special-case POST /posts.json either", async () => {
    const res = await middleware(request("/posts.json", "POST", BROWSER));
    expectsLogin(res);
  });

  it("no longer treats /theta/* as a proxied API route", async () => {
    expectsLogin(await middleware(request("/theta/feed", "GET", BROWSER)));
  });

  it("no longer treats the legacy auth and upload endpoints as API routes", async () => {
    expectsLogin(await middleware(request("/session/csrf.json", "GET", BROWSER)));
    expectsLogin(await middleware(request("/uploads.json", "POST", BROWSER)));
    expectsLogin(await middleware(request("/notifications.json", "GET", BROWSER)));
    expectsLogin(await middleware(request("/polls/vote", "PUT", BROWSER)));
  });

  it("no longer treats /t/ as a proxied API route", async () => {
    // /t/:path* is gone from next.config rewrites, so it must not be waved
    // through as an API path either — a logged-out browser gets the login
    // redirect rather than a pass to core topic JSON.
    expectsLogin(await middleware(request("/t/51087.json", "GET", BROWSER)));
  });
});

describe("middleware: paths that must keep working", () => {
  /**
   * The BYTE-serving compatibility paths. They are still proxied
   * (`next.config.ts`) because their addresses are baked into migrated post
   * bodies and already-sent mail, and `backend/src/routes/uploads.ts` keeps
   * serving them past the cutover — under the visibility predicate now, which
   * is where the access control for them lives. They must not be bounced to
   * /login: an `<img src>` inside a page is not a navigation.
   */
  it("passes the legacy media paths through, even for a logged-out browser", async () => {
    for (const path of [
      "/uploads/default/original/1X/abc.png",
      "/uploads/short-url/xyz.png",
      "/user_avatar/theta/nn/48/9.png",
      "/letter_avatar_proxy/v4/letter/n/ea985e/48.png",
    ]) {
      const res = await middleware(request(path, "GET", BROWSER));
      expect(res.status, path).not.toBe(307);
      expect(res.status, path).not.toBe(404);
    }
  });

  it("passes /api/v1/* through", async () => {
    expect((await middleware(request("/api/v1/feed", "GET", BROWSER))).status).not.toBe(307);
  });

  /**
   * THETA AS AN OIDC PROVIDER (`/oidc/*`, proxied to the backend). An app
   * sends a signed-out browser to `/oidc/auth`, and the provider — not this
   * file — decides where it goes next (its interaction route sends it to
   * /login and back to the consent page). A /login redirect here would drop
   * the authorization request on the floor.
   */
  it("passes /oidc/* through, even for a logged-out browser", async () => {
    for (const path of [
      "/oidc/auth",
      "/oidc/.well-known/openid-configuration",
      "/oidc/interaction/abc",
      "/oidc/session/end",
    ]) {
      const res = await middleware(request(path, "GET", BROWSER));
      expect(res.status, path).not.toBe(307);
    }
  });

  /**
   * A verification provider's signed events (contracts §6), proxied to the
   * backend. Its sender is a server, but it is passed through by PATH, not by
   * its user agent: a /login redirect would turn every delivery into a retry.
   */
  it("passes /hooks/verification/* through, whoever sends it", async () => {
    const res = await middleware(request("/hooks/verification/dn", "POST", BROWSER));
    expect(res.status).not.toBe(307);
  });

  it("sends a logged-out browser from the consent page to /login and back", async () => {
    const res = await middleware(request("/forbind/abc", "GET", BROWSER));
    expectsLogin(res);
    expect(new URL(res.headers.get("location")!).searchParams.get("redirect")).toBe("/forbind/abc");
  });

  it("redirects a logged-out browser away from an app page", async () => {
    expectsLogin(await middleware(request("/feed", "GET", BROWSER)));
  });

  it("still lets a signed-in browser reach an app page", async () => {
    const req = request("/feed", "GET", { ...BROWSER, cookie: "_t=session" });
    expect((await middleware(req)).status).not.toBe(307);
  });
});

/**
 * THE OPEN INVITATION LINK IS REACHED SIGNED OUT, OR IT IS NOT REACHED
 *
 * `/invitationer/link/<token>` (OSO-409) is posted where people who have never
 * heard of Theta are, and its own signup form is what they came for — so a
 * login redirect is not a small inconvenience here, it is the feature not
 * working for its entire audience. It shipped that way once: the page's own
 * test mocks `next/navigation` wholesale, so nothing in it ever meets this
 * file.
 *
 * So is the emailed invitation, `/invitationer/<token>`, since open sign-up
 * (2026-12-02): a new addressee's mail opens it, and it has its own
 * signed-out arm ("Log ind på Theta" / "Ny på Theta? Opret konto").
 */
describe("middleware: the open invitation link", () => {
  it("lets a signed-out browser reach the landing page", async () => {
    const res = await middleware(request("/invitationer/link/abc123", "GET", BROWSER));
    expect(res.status).toBe(200);
  });

  it("lets a signed-out browser reach a member's personal link too (OSO-454)", async () => {
    const res = await middleware(request("/invitationer/personlig/abc123", "GET", BROWSER));
    expect(res.status).toBe(200);
  });

  it("lets a signed-out browser reach a Messenger name's claim link — its audience is not on Theta yet (OSO-1021)", async () => {
    const res = await middleware(request("/invitationer/messenger/abc123", "GET", BROWSER));
    expect(res.status).toBe(200);
  });

  it("lets a signed-out browser reach an emailed group invitation (2026-12-02)", async () => {
    const res = await middleware(request("/invitationer/abc123", "GET", BROWSER));
    expect(res.status).toBe(200);
  });

  it("still gates anything deeper under it", async () => {
    expectsLogin(await middleware(request("/invitationer/abc123/noget", "GET", BROWSER)));
  });
});

/**
 * THE PRIVACY POLICY IS READ BEFORE THERE IS AN ACCOUNT (OSO-698). The signup
 * form and the open invitation link both point at it, and their reader has no
 * session yet — a policy behind the login redirect is a link to /login.
 */
describe("middleware: the privacy policy", () => {
  it("lets a signed-out browser read it", async () => {
    const res = await middleware(request("/privatlivspolitik", "GET", BROWSER));
    expect(res.status).toBe(200);
  });
});

describe("middleware: an old login mail's link", () => {
  it("lets a signed-out browser open it — its page says to sign in with a code", async () => {
    const res = await middleware(request("/adgang/k1.abc", "GET", BROWSER));
    expect(res.status).toBe(200);
  });
});

describe("middleware: an event sign-up's confirmation link (OSO-785)", () => {
  it("lets a signed-out browser open it — the account it confirms has no session yet", async () => {
    const res = await middleware(request("/tilmelding/k1.abc?begivenhed=8", "GET", BROWSER));
    expect(res.status).toBe(200);
  });
});

describe("middleware: a name change's undo link (drizzle/0200)", () => {
  it("lets a signed-out browser open it: the undo signs every session out anyway", async () => {
    const res = await middleware(request("/navn/fortryd/k1.abc", "GET", BROWSER));
    expect(res.status).toBe(200);
  });
});

describe("middleware: the launch page (OSO-1500)", () => {
  it("lets a signed-out browser open the page and its confirm link", async () => {
    expect((await middleware(request("/opret-faellesskab", "GET", BROWSER))).status).toBe(200);
    expect((await middleware(request("/opret-faellesskab/bekraeft/k1.abc", "GET", BROWSER))).status).toBe(200);
  });
});

describe("middleware: the signed email-settings link (OSO-924)", () => {
  it("lets a signed-out browser follow it — the token is the credential", async () => {
    const res = await middleware(request("/email-indstillinger/42.9999999999.k1.abc", "GET", BROWSER));
    expect(res.status).toBe(200);
  });
});

describe("middleware: the terms of use", () => {
  it("lets a signed-out browser read them, before signing up", async () => {
    const res = await middleware(request("/vilkaar-for-brug", "GET", BROWSER));
    expect(res.status).toBe(200);
  });
});

describe("middleware: the child safety standards (OSO-891)", () => {
  it("lets a signed-out browser read them — Google Play requires a public page", async () => {
    const res = await middleware(request("/boernesikkerhed", "GET", BROWSER));
    expect(res.status).toBe(200);
  });
});

/**
 * GROUP PAGES ARE READ SIGNED OUT (OSO-698, on OSO-695's model). The policy
 * says a public group's posts can be read without login, and the backend
 * serves them to an anonymous viewer — so this middleware must not be the one
 * thing that bounces the reader to /login. The line stays the backend's:
 * a private group's page renders its shell with the request-access card and a
 * secret group renders "findes ikke", because the API answers an anonymous
 * viewer exactly that way. Only the two account-bound pages under the prefix
 * keep the redirect.
 */
describe("middleware: group pages are public", () => {
  it("lets a signed-out browser reach a group's page and a post in it", async () => {
    for (const path of [
      "/grupper",
      `/grupper/${G}`,
      `/grupper/${G}/opslag/512345678901234`,
      `/grupper/${G}/medlemmer`,
    ]) {
      expect((await middleware(request(path, "GET", BROWSER))).status, path).toBe(200);
    }
  });

  it("still gates the account-bound pages under the prefix", async () => {
    expectsLogin(await middleware(request("/grupper/mine", "GET", BROWSER)));
    expectsLogin(await middleware(request("/grupper/opret", "GET", BROWSER)));
    expectsLogin(await middleware(request(`/grupper/${G}/skriv`, "GET", BROWSER)));
    expectsLogin(await middleware(request(`/grupper/${G}/opslag/512345678901234/rediger`, "GET", BROWSER)));
  });
});

/**
 * AN IMAGE PROXY LOOKS EXACTLY LIKE A LOGGED-OUT BROWSER
 *
 * `isBrowserNavigation()` has no `Sec-Fetch-Dest` to read on a request that
 * sends none, so it falls back to the UA — and Gmail's image proxy identifies
 * as `Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via ggpht.com
 * GoogleImageProxy)`, Thunderbird's similarly. Both read as a browser
 * navigation with no session, so the middleware answers 307 -> /login, the
 * proxy follows it, and the reader gets login HTML where the picture should be.
 *
 * NOTHING INSIDE `await middleware()` CAN FIX THAT. The only defence is the matcher
 * in `config`, which Next applies BEFORE the function is entered — so that is
 * what these assert against. `favicon.png` is on the exemption list, which is
 * the entire reason the old mark-plus-text mail header worked;
 * `email-header.png` is the whole header now (OSO-459) and has to be there too.
 */
describe("middleware: the assets an email client fetches", () => {
  /** Gmail's image proxy: no Sec-Fetch-*, and a UA starting `Mozilla/5.0 (`. */
  const IMAGE_PROXY = {
    "user-agent":
      "Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via ggpht.com GoogleImageProxy)",
  };
  const matcher = new RegExp(`^${config.matcher[0]}$`);

  it("would bounce the mail header to /login if the matcher let it through", async () => {
    // Not hypothetical: this is what happens to every top-level public/ file
    // that is NOT named in the matcher, and it is why the exemption is the fix.
    expectsLogin(await middleware(request("/email-header.png", "GET", IMAGE_PROXY)));
  });

  it("exempts the mail header, so the middleware never runs on it", async () => {
    expect(matcher.test("/email-header.png")).toBe(false);
    // The digest's dark-mode lockup (OSO-1130), fetched the same way.
    expect(matcher.test("/email-header-dark.png")).toBe(false);
    // The violet lockups (2026-12-02): new names, so image proxies refetch.
    expect(matcher.test("/email-header-2.png")).toBe(false);
    expect(matcher.test("/email-header-dark-2.png")).toBe(false);
  });

  it("exempts the old header too — that is why THAT one worked", async () => {
    expect(matcher.test("/favicon.png")).toBe(false);
  });

  it("still matches an app page", async () => {
    expect(matcher.test("/feed")).toBe(true);
  });

  it("exempts the reaction faces, which the app fetches without a cookie (OSO-1293)", async () => {
    expect(matcher.test("/emoji/noto/1f44d.webp")).toBe(false);
  });
});

/**
 * SENTRY'S TUNNEL (`app/kanal/route.ts`). The browser SDK POSTs its
 * reports to our own origin so ad blockers cannot drop them; the middleware
 * must never see that request, or an old browser with no `Sec-Fetch-Dest`
 * and no session gets the login redirect instead of a delivered report.
 */
describe("middleware: the Sentry tunnel", () => {
  const matcher = new RegExp(`^${config.matcher[0]}$`);

  it("exempts the tunnel route the SDK is configured with", async () => {
    expect(matcher.test(SENTRY_TUNNEL)).toBe(false);
  });

  it("does not exempt a page that merely starts with the word", async () => {
    expect(matcher.test(`${SENTRY_TUNNEL}er`)).toBe(true);
    expect(matcher.test(`${SENTRY_TUNNEL}/noget`)).toBe(true);
  });
});

/**
 * drizzle/0220: MitID Erhverv on a request's page comes back to /verificer
 * with the state "org.<token>", maybe signed out. It goes back to that page
 * with its query, and never to /login.
 */
describe("middleware: MitID Erhverv back to a request's page", () => {
  const TOKEN = "k1.Zm9vYmFyYmF6cXV4cXV1eGZvb2Jhcg";
  it("302s the callback to /organisationsbekraeftelse/<token>, signed out", async () => {
    const query = `?code=abc-123&state=org.${TOKEN}`;
    const res = await middleware(request(`/verificer${query}`, "GET", { ...BROWSER }));
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`https://app.theta.dk/organisationsbekraeftelse/${TOKEN}${query}`);
  });

  it("lets nothing but a token's characters into the path", async () => {
    const res = await middleware(request(`/verificer?code=x&state=${encodeURIComponent("org.../../admin/x?y=1")}`, "GET", { ...BROWSER }));
    expect(res.headers.get("location") ?? "").not.toContain("organisationsbekraeftelse");
  });

  it("serves the request's page signed out", async () => {
    const res = await middleware(request(`/organisationsbekraeftelse/${TOKEN}`, "GET", { ...BROWSER }));
    expect(res.headers.get("location") ?? "").not.toContain("/login");
  });
});

/**
 * OSO-846: a MitID callback whose state starts "app." belongs to the app's
 * auth session. It is handed to `theta://verificer` with its query untouched,
 * by a server redirect (Custom Tabs may refuse a scripted jump to a custom
 * scheme), and BEFORE the session check — the auth session has no `_t`.
 */
describe("middleware: the MitID hand-off to the app", () => {
  const CHROME_ANDROID =
    "Mozilla/5.0 (Linux; Android 16; FP6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Mobile Safari/537.36";
  const SAFARI_IOS =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Mobile/15E148 Safari/604.1";
  const GECKO_ANDROID = "Mozilla/5.0 (Android 16; Mobile; rv:146.0) Gecko/146.0 Firefox/146.0";
  const CODE = "?code=abc-123&state=app.t1x2y3.Zm9vYmFyYmF6cXV4cXV1eA";

  it("302s an app callback to theta://verificer with the whole query, signed out, off Android", async () => {
    for (const ua of [SAFARI_IOS, null]) {
      for (const query of [CODE, "?error=access_denied&error_description=user_aborted&state=app.t1x2y3.Zm9vYmFy"]) {
        const headers: Record<string, string> = { ...BROWSER };
        if (ua) headers["user-agent"] = ua;
        const res = await middleware(request(`/verificer${query}`, "GET", headers));
        expect(res.status).toBe(302);
        expect(res.headers.get("location")).toBe(`theta://verificer${query}`);
      }
    }
  });

  it("gives every Android browser a page that jumps by itself and has an intent button (2026-12-03, /e/OS)", async () => {
    for (const ua of [CHROME_ANDROID, GECKO_ANDROID]) {
      const res = await middleware(request(`/verificer${CODE}`, "GET", { ...BROWSER, "user-agent": ua }));
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");
      const html = await res.text();
      expect(html).toContain(`href="intent://verificer${CODE.replace(/&/g, "&amp;")}#Intent;scheme=theta;end"`);
      expect(jumps(html, fakeStorage())).toBe(`theta://verificer${CODE}`);
      expect(html).toContain("Åbn Theta");
    }
  });

  /** Runs the page's script; returns where it sent the tab, or null. */
  function jumps(html: string, sessionStorage: Pick<Storage, "getItem" | "setItem">): string | null {
    const script = html.match(/<script>([\s\S]*)<\/script>/)![1];
    const location = { href: null as string | null };
    new Function("sessionStorage", "location", script)(sessionStorage, location);
    return location.href;
  }
  function fakeStorage(): Pick<Storage, "getItem" | "setItem"> {
    const m = new Map<string, string>();
    return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
  }

  it("jumps by itself once per link: a reload leaves it to the button (THETA-MOBILE-12)", () => {
    const tab = fakeStorage();
    const first = handoffPage(CODE, CHROME_ANDROID, "da");
    expect(jumps(first, tab)).toBe(`theta://verificer${CODE}`);
    expect(jumps(first, tab)).toBeNull();
    // A new attempt in the same tab has its own link, and jumps.
    const next = "?code=def-456&state=app.t1x2y4.YmF6cXV4Zm9vYmFycXV1eA";
    expect(jumps(handoffPage(next, CHROME_ANDROID, "da"), tab)).toBe(`theta://verificer${next}`);
    // Storage refused, on reading or only on writing: it jumps every time, as before.
    const refused = { getItem: () => { throw new Error("SecurityError"); }, setItem: () => {} };
    expect(jumps(first, refused)).toBe(`theta://verificer${CODE}`);
    const full = { getItem: () => null, setItem: () => { throw new Error("QuotaExceededError"); } };
    expect(jumps(first, full)).toBe(`theta://verificer${CODE}`);
    expect(jumps(first, full)).toBe(`theta://verificer${CODE}`);
  });

  it("cannot be made to close the script or the attribute by the query", () => {
    // Raw characters, as no URL parser would leave them: the escaping itself is what is tested.
    const html = handoffPage(`?state=app.x&code="'></a></script><script>alert(1)</script>`, GECKO_ANDROID, "da");
    expect(html.match(/<script>/g)).toHaveLength(1);
    expect(html.match(/<\/script>/g)).toHaveLength(1);
    expect(html).not.toContain(`"'></a>`);
    expect(html).toContain("&quot;&#39;&gt;&lt;/a&gt;");
    expect(html).toContain("\\u003c/script>");
  });

  it("speaks the reader's language from the locale cookie, Greenlandic included", async () => {
    const page = (locale: string) =>
      middleware(request(`/verificer${CODE}`, "GET", { ...BROWSER, "user-agent": GECKO_ANDROID, cookie: `theta_locale=${locale}` }));
    const en = await (await page("en")).text();
    expect(en).toContain("Open Theta");
    expect(en).toContain('<html lang="en">');
    const kl = await (await page("kl")).text();
    expect(kl).toContain("Theta ammaruk");
    expect(kl).toContain('<html lang="kl">');
  });

  it("leaves the website's own callback to the page", async () => {
    const query = "?code=abc&state=c29tZS13ZWItc3RhdGU";
    expectsLogin(await middleware(request(`/verificer${query}`, "GET", BROWSER)));
    const signedIn = await middleware(
      request(`/verificer${query}`, "GET", { ...BROWSER, cookie: "_t=session" }),
    );
    expect(signedIn.headers.get("location")).toBeNull();
    expect(signedIn.headers.get("x-middleware-next")).toBe("1");
  });
});

/**
 * THE SHORT POST LINK IS READ SIGNED OUT (OSO-883). It is what a post's share
 * button hands out, and it only redirects — to the group page (public above)
 * or to /feed — so bouncing it to /login would break every shared link to a
 * public group's post for the people it was shared with.
 */
describe("middleware: the short post link", () => {
  it("lets a signed-out browser follow it", async () => {
    const res = await middleware(request("/opslag/512345678901234", "GET", BROWSER));
    expect(res.status).toBe(200);
  });
});

/**
 * ADDRESSES FROM BEFORE OSO-883. Every id became a random 15-digit number and
 * a group's address `/grupper/{id}`; links in mail, chats and bookmarks still
 * carry old slugs and old sequential ids. Each is ONE 308 to the current
 * address — and a current address costs no lookup at all, which is the
 * property that keeps this affordable on every request.
 */
describe("middleware: legacy addresses", () => {
  const SIGNED_IN = { ...BROWSER, cookie: "_t=session" };
  const fetchSpy = vi.fn();

  beforeEach(() => {
    resolve.mockReset();
    fetchSpy.mockReset();
    vi.stubGlobal("fetch", fetchSpy);
  });
  afterEach(() => vi.unstubAllGlobals());

  /** Answers each `kind/old` from the table, null (a 404) otherwise. */
  function resolves(table: Record<string, number>) {
    resolve.mockImplementation(async (kind, old) => table[`${kind}/${old}`] ?? null);
  }

  async function redirectOf(path: string, headers: HeadersInit = SIGNED_IN) {
    const res = await middleware(request(path, "GET", headers));
    return { status: res.status, location: res.headers.get("location") };
  }

  it("makes no lookup for a current address", async () => {
    for (const path of [
      `/grupper/${G}`,
      `/grupper/${G}/medlemmer`,
      `/grupper/${G}/opslag/512345678901234`,
      `/grupper/${G}/dokumenter/612345678901234`,
      `/gruppe-kanal/${G}?traad=512345678901234`,
      "/opslag/512345678901234",
      "/profil/712345678901234",
      "/begivenheder/812345678901234",
      "/begivenheder/812345678901234/opslag/512345678901234",
      "/beskeder/912345678901234",
      "/afgoerelser/112345678901234",
      "/grupper",
      "/grupper/mine",
      "/grupper/opret",
      "/gruppe-kanal",
      "/begivenheder",
      "/feed",
      "/api/v1/groups/havehjaelp",
    ]) {
      const res = await middleware(request(path, "GET", SIGNED_IN));
      expect(res.status, path).not.toBe(308);
    }
    expect(resolve).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("resolves an old group slug, keeping the rest of the path and the query", async () => {
    resolves({ "group/havehjaelp": Number(G) });
    const { status, location } = await redirectOf("/grupper/havehjaelp/medlemmer?q=1");
    expect(status).toBe(308);
    expect(location).toBe(`https://app.theta.dk/grupper/${G}/medlemmer?q=1`);
  });

  it("resolves an old numeric group id", async () => {
    resolves({ "group/1487": Number(G) });
    const { status, location } = await redirectOf("/grupper/1487");
    expect(status).toBe(308);
    expect(location).toBe(`https://app.theta.dk/grupper/${G}`);
  });

  it("hands the lookup the visitor's cookie and address", async () => {
    resolves({ "group/hemmelig": Number(G) });
    await redirectOf("/grupper/hemmelig", {
      ...BROWSER,
      cookie: "_t=abc; other=1",
      "x-forwarded-for": "203.0.113.7",
    });
    const incoming = resolve.mock.calls[0]![2];
    expect(resolve.mock.calls[0]!.slice(0, 2)).toEqual(["group", "hemmelig"]);
    expect(incoming.get("cookie")).toBe("_t=abc; other=1");
    expect(incoming.get("x-forwarded-for")).toBe("203.0.113.7");
  });

  it("passes an old slug that does not resolve through, to 404 as before", async () => {
    resolves({ "post/187": 512345678901234 });
    const res = await middleware(request("/grupper/findes-ikke/opslag/187", "GET", SIGNED_IN));
    expect(res.status).not.toBe(308);
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  it("combines several old parts into ONE redirect", async () => {
    resolves({ "group/albumklubben": Number(G), "post/187": 512345678901234 });
    const { status, location } = await redirectOf("/grupper/albumklubben/opslag/187");
    expect(status).toBe(308);
    expect(location).toBe(`https://app.theta.dk/grupper/${G}/opslag/512345678901234`);
  });

  it("resolves old ids in every position that carries one", async () => {
    resolves({
      "post/7": 512345678901234,
      "user/8": 712345678901234,
      "event/9": 812345678901234,
      "conversation/10": 912345678901234,
      "notification/11": 112345678901234,
      "document/12": 612345678901234,
    });
    const cases: [string, string][] = [
      ["/opslag/7", "/opslag/512345678901234"],
      ["/profil/8", "/profil/712345678901234"],
      ["/begivenheder/9", "/begivenheder/812345678901234"],
      ["/begivenheder/9/opslag/7", "/begivenheder/812345678901234/opslag/512345678901234"],
      ["/beskeder/10", "/beskeder/912345678901234"],
      ["/afgoerelser/11", "/afgoerelser/112345678901234"],
      [`/grupper/${G}/opslag/7`, `/grupper/${G}/opslag/512345678901234`],
      [`/grupper/${G}/dokumenter/12`, `/grupper/${G}/dokumenter/612345678901234`],
    ];
    for (const [from, to] of cases) {
      const { status, location } = await redirectOf(from);
      expect(status, from).toBe(308);
      expect(location, from).toBe(`https://app.theta.dk${to}`);
    }
  });

  it("resolves the channel's group and its ?traad= thread in one go", async () => {
    resolves({ "group/haven": Number(G), "post/7": 512345678901234 });
    const { location } = await redirectOf("/gruppe-kanal/haven?traad=7");
    expect(location).toBe(`https://app.theta.dk/gruppe-kanal/${G}?traad=512345678901234`);
  });

  it("passes an old id that does not resolve through", async () => {
    resolves({});
    const res = await middleware(request("/opslag/7", "GET", SIGNED_IN));
    expect(res.status).not.toBe(308);
  });

  it("redirects before the login check, so a signed-out reader keeps the address", async () => {
    resolves({ "post/7": 512345678901234 });
    const { status, location } = await redirectOf("/opslag/7", BROWSER);
    expect(status).toBe(308);
    expect(location).toBe("https://app.theta.dk/opslag/512345678901234");
  });
});

/**
 * theta.gl redirects to `app.theta.dk/…?lang=kl`, because a cookie for this
 * host cannot be set from another domain. The middleware turns the parameter
 * into the same `theta_locale` cookie the language setting writes, and drops
 * it from the address.
 */
describe("middleware: a link that chooses the language", () => {
  it("stores ?lang=kl as the locale cookie and redirects without it", async () => {
    const res = await middleware(request("/grupper?lang=kl&tab=mine", "GET", BROWSER));
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://app.theta.dk/grupper?tab=mine");
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("theta_locale=kl");
    expect(cookie).toContain("Path=/");
    expect(cookie.toLowerCase()).toContain("samesite=lax");
  });

  it("works on the front page for a signed-out visitor, before the login redirect", async () => {
    const res = await middleware(request("/?lang=kl", "GET", BROWSER));
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://app.theta.dk/");
    expect(res.headers.get("set-cookie")).toContain("theta_locale=kl");
  });

  it("ignores a value that is not a language Theta speaks", async () => {
    const res = await middleware(request("/?lang=xx", "GET", BROWSER));
    expect(res.headers.get("set-cookie") ?? "").not.toContain("theta_locale");
  });

  it("leaves API calls alone", async () => {
    const res = await middleware(request("/api/v1/meta?lang=kl"));
    expect(res.headers.get("set-cookie") ?? "").not.toContain("theta_locale");
    expect(res.headers.get("location")).toBeNull();
  });
});

/**
 * OSO-2225: a signed-in page load tells its server reads which page it is, so
 * a session that has not passed two-step is sent to the two-step screen and
 * back here after (`lib/api/theta-server.ts`).
 */
describe("middleware: the page, for the two-step screen", () => {
  it("passes the page and its query on to the server reads of a signed-in page load", async () => {
    const res = await middleware(request("/feed?vis=nyeste", "GET", { ...BROWSER, cookie: "_t=session" }));
    expect(res.headers.get("x-middleware-request-x-theta-page")).toBe("/feed?vis=nyeste");
  });

  it("does not on a public page", async () => {
    const res = await middleware(request("/login", "GET", { ...BROWSER, cookie: "_t=session" }));
    expect(res.headers.get("x-middleware-request-x-theta-page")).toBeNull();
  });
});
