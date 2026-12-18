import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * `public/sw.js` is not part of the build — it is shipped verbatim and then
 * OUTLIVES the deploy that shipped it, so nothing else in this project tests
 * it and nothing else can. It is loaded here as source and run against a
 * hand-built worker scope.
 *
 * What is worth the harness is OSO-741: both halves of it are timing, in a
 * file whose failure mode is a phone that sits blank for seconds and a reader
 * who restarts the app. Neither is visible in review and neither reproduces
 * on a desktop with a fast connection.
 */
const SOURCE = readFileSync(
  join(__dirname, "..", "public", "sw.js"),
  "utf8"
);

type FakeResponse = {
  ok: boolean;
  type: string;
  body: string;
  bodyUsed: boolean;
  clone: () => FakeResponse;
};

/**
 * MODELS A DISTURBED BODY, which a plain `{ clone: () => r }` did not — and
 * that omission is exactly why an earlier round of this file scored a worker
 * that never cached anything as green. A `Response` may only be cloned while
 * its body is pristine; once `respondWith` has it and the browser starts
 * reading, `clone()` throws `TypeError`. `navigate()` below marks the body
 * used at that moment, so a clone deferred behind anything fails here too.
 */
function response(body: string, type = "basic", ok = true): FakeResponse {
  const r: FakeResponse = {
    ok,
    type,
    body,
    bodyUsed: false,
    clone: () => {
      if (r.bodyUsed) {
        throw new TypeError("Response body is already used");
      }
      return { ...r, clone: r.clone };
    },
  };
  return r;
}

/** Cache Storage, reduced to what the worker actually calls. */
function fakeCaches() {
  const stores = new Map<string, Map<string, FakeResponse>>();
  const store = (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    return stores.get(name)!;
  };
  /**
   * DELIBERATELY A MACROTASK. Opening a cache is a storage IPC, orders of
   * magnitude slower than the microtask chain that settles the response — and
   * a fake that resolved immediately could not tell a clone taken before it
   * from one taken after.
   */
  const open = async (name: string) => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    return {
      put: async (request: { url: string }, res: FakeResponse) => {
        store(name).set(request.url, res);
      },
    };
  };
  return {
    stores,
    /** Seeds a cache without going through the slow `open` above. */
    seed: (name: string, url: string, res: FakeResponse) =>
      store(name).set(url, res),
    api: {
      open,
      keys: async () => [...stores.keys()],
      delete: async (name: string) => stores.delete(name),
      match: async (
        request: { url: string },
        options?: { cacheName?: string }
      ) => {
        const names = options?.cacheName
          ? [options.cacheName]
          : [...stores.keys()];
        for (const name of names) {
          const hit = stores.get(name)?.get(request.url);
          if (hit) return hit;
        }
        return undefined;
      },
    },
  };
}

class OfflineResponse {
  body: string;
  status: number;
  ok = false;
  type = "error";
  constructor(body: string, init?: { status?: number }) {
    this.body = body;
    this.status = init?.status ?? 200;
  }
}

const ORIGIN = "https://theta.dk";

const CHROME_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const SAFARI_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";

function loadWorker(
  fetchImpl: (request: { url: string }) => Promise<unknown>,
  {
    userAgent = CHROME_UA,
    scriptUrl = `${ORIGIN}/sw.js?v=build-9`,
  }: { userAgent?: string; scriptUrl?: string } = {}
) {
  const handlers = new Map<string, (event: unknown) => void>();
  const caches = fakeCaches();

  const clients = {
    matchAll: vi.fn(async () => [] as unknown[]),
    openWindow: vi.fn(async () => ({})),
    claim: vi.fn(async () => undefined),
  };

  const self = {
    location: { href: scriptUrl, origin: ORIGIN },
    addEventListener: (type: string, fn: (event: unknown) => void) =>
      handlers.set(type, fn),
    skipWaiting: vi.fn(),
    clients,
    registration: {
      showNotification: vi.fn(),
      navigationPreload: { enable: vi.fn(), disable: vi.fn() },
    },
  };

  const run = new Function(
    "self",
    "caches",
    "fetch",
    "clients",
    "Response",
    "navigator",
    SOURCE
  );
  run(
    self,
    caches.api,
    fetchImpl,
    clients,
    OfflineResponse,
    { setAppBadge: vi.fn(), clearAppBadge: vi.fn(), userAgent }
  );

  return { handlers, caches, clients, self };
}

/** Drives the `fetch` handler and returns whatever it passed to respondWith. */
function navigate(
  handlers: Map<string, (event: unknown) => void>,
  url = `${ORIGIN}/feed`
) {
  const request = { url, mode: "navigate", method: "GET" };
  let responded: Promise<unknown> | undefined;
  const waited: Promise<unknown>[] = [];
  handlers.get("fetch")!({
    request,
    preloadResponse: undefined,
    respondWith: (p: Promise<unknown>) => {
      // The browser reads the body it is handed. Anything cloning it after
      // this point is too late — which is the whole point of the modelling.
      responded = p.then((res) => {
        if (res && typeof res === "object") {
          (res as FakeResponse).bodyUsed = true;
        }
        return res;
      });
    },
    waitUntil: (p: Promise<unknown>) => waited.push(p),
  });
  return { request, responded: responded!, waited };
}

describe("sw.js — navigation caching (OSO-741)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("serves the cached shell when the network hangs past the timeout", async () => {
    // A radio waking from sleep does not reject — it stalls. This promise
    // never settles during the test, which is the whole point.
    const { handlers, caches } = loadWorker(() => new Promise(() => {}));
    const shell = response("cached shell");
    caches.seed("theta-shell-build-9", `${ORIGIN}/feed`, shell);

    const { responded } = navigate(handlers);
    await vi.advanceTimersByTimeAsync(2500);

    expect(await responded).toBe(shell);
  });

  it("waits for the network when there is no shell to fall back to", async () => {
    const { handlers } = loadWorker(() => new Promise(() => {}));

    const { responded } = navigate(handlers);
    let settled = false;
    void responded.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(10_000);

    // A 503 here would trade a slow page for a broken one.
    expect(settled).toBe(false);
  });

  it("still caches a slow response after answering from the shell", async () => {
    let land: (value: FakeResponse) => void;
    const slow = new Promise<FakeResponse>((resolve) => {
      land = resolve;
    });
    const { handlers, caches } = loadWorker(() => slow);
    const shell = response("cached shell");
    caches.seed("theta-shell-build-9", `${ORIGIN}/feed`, shell);

    const { responded, waited } = navigate(handlers);
    await vi.advanceTimersByTimeAsync(2500);
    expect(await responded).toBe(shell);

    const fresh = response("fresh shell");
    land!(fresh);
    // The write runs behind the fake `open`'s macrotask, as storage does.
    await vi.advanceTimersByTimeAsync(0);
    await Promise.all(waited);

    // The next navigation gets the new one — the timeout decides what we
    // RETURN, never whether the network runs.
    expect(
      await caches.api.match({ url: `${ORIGIN}/feed` }, {
        cacheName: "theta-shell-build-9",
      })
    ).toMatchObject({ body: "fresh shell" });
  });

  it("returns the network response when it is fast, and caches it", async () => {
    const fresh = response("fresh shell");
    const { handlers, caches } = loadWorker(async () => fresh);

    const { responded, waited } = navigate(handlers);
    await vi.advanceTimersByTimeAsync(0);
    expect(await responded).toBe(fresh);

    await Promise.all(waited);
    expect(
      await caches.api.match({ url: `${ORIGIN}/feed` }, {
        cacheName: "theta-shell-build-9",
      })
    ).toMatchObject({ body: "fresh shell" });
  });

  it("falls back to the shell when the network rejects outright", async () => {
    const { handlers, caches } = loadWorker(async () => {
      throw new TypeError("Failed to fetch");
    });
    const shell = response("cached shell");
    caches.seed("theta-shell-build-9", `${ORIGIN}/feed`, shell);

    const { responded } = navigate(handlers);
    await vi.advanceTimersByTimeAsync(0);

    expect(await responded).toBe(shell);
  });

  it("answers 503 only when the network fails and nothing is cached", async () => {
    const { handlers } = loadWorker(async () => {
      throw new TypeError("Failed to fetch");
    });

    const { responded } = navigate(handlers);
    await vi.advanceTimersByTimeAsync(0);

    expect((await responded) as OfflineResponse).toMatchObject({ status: 503 });
  });

  it("still serves the page when the cache write fails", async () => {
    const fresh = response("fresh shell");
    const { handlers, caches } = loadWorker(async () => fresh);
    caches.api.open = async () => ({
      put: async () => {
        throw new DOMException("QuotaExceededError");
      },
    });

    const { responded, waited } = navigate(handlers);
    await vi.advanceTimersByTimeAsync(0);

    expect(await responded).toBe(fresh);
    await expect(Promise.all(waited)).resolves.toBeDefined();
  });

  it("does not let a slow cache write lose the race for a fast response", async () => {
    // The write blocks on the device's disk. If it sat in the response's path
    // a document that arrived in 200ms would still be thrown away for the
    // stale shell — exactly backwards.
    const fresh = response("fresh shell");
    const { handlers, caches } = loadWorker(async () => fresh);
    const shell = response("cached shell");
    caches.seed("theta-shell-build-9", `${ORIGIN}/feed`, shell);
    caches.api.open = async () => ({
      put: () => new Promise(() => {}),
    });

    const { responded } = navigate(handlers);
    await vi.advanceTimersByTimeAsync(2500);

    expect(await responded).toBe(fresh);
  });

  it("does not cache a response the server did not serve us cleanly", async () => {
    const opaque = response("redirected", "opaqueredirect");
    const { handlers, caches } = loadWorker(async () => opaque);

    const { responded, waited } = navigate(handlers);
    await vi.advanceTimersByTimeAsync(0);
    expect(await responded).toBe(opaque);
    await Promise.all(waited);

    expect(
      await caches.api.match({ url: `${ORIGIN}/feed` }, {
        cacheName: "theta-shell-build-9",
      })
    ).toBeUndefined();
  });
});

/**
 * OSO-1616: a navigation response was stored under its own URL, so opening a
 * sign-in or reset link and not finishing left the still-valid one-time
 * credential in script-readable Cache Storage. The worker now caches only the
 * sections it names, and nothing with a query string.
 */
describe("sw.js — pages that are never cached (OSO-1616)", () => {
  const SHELL = "theta-shell-build-9";
  const NEVER = [
    "/adgang/tok3n",
    "/adgang/tok3n?app=1",
    "/login",
    "/login/link/tok3n",
    "/login/opret-konto?invite=tok3n",
    "/login/opret-konto/tok3n",
    "/u/password-reset/tok3n",
    "/u/activate-account/tok3n",
    "/tilmelding/tok3n?begivenhed=5",
    "/opret-faellesskab/bekraeft/tok3n",
    "/navn/fortryd/tok3n",
    "/invitationer/tok3n",
    "/invitationer/link/tok3n",
    "/invitationer/personlig/tok3n",
    "/invitationer/messenger/tok3n",
    "/email-indstillinger/tok3n",
    "/verificer?code=abc&state=xyz",
    "/forbind/uid-1",
    "/indstillinger/konto",
    "/admin",
    // A credential in the query of a page that is otherwise cached.
    "/feed?token=tok3n",
    "/kort/naal?token=tok3n",
    // No section of that name: the list decides, not the absence from another.
    "/noget-nyt/tok3n",
  ];

  it.each(NEVER)("%s is answered from the network and not stored", async (path) => {
    const fresh = response("fresh page");
    const { handlers, caches } = loadWorker(async () => fresh);

    const { responded, waited } = navigate(handlers, `${ORIGIN}${path}`);

    expect(await responded).toBe(fresh);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await Promise.all(waited);
    expect(await caches.api.match({ url: `${ORIGIN}${path}` })).toBeUndefined();
    expect(await caches.api.keys()).toEqual([]);
  });

  it.each(["/adgang/tok3n", "/u/password-reset/tok3n", "/feed?token=tok3n"])(
    "%s is not served from a copy an older worker stored, when the network fails",
    async (path) => {
      const { handlers, caches } = loadWorker(async () => {
        throw new TypeError("Failed to fetch");
      });
      caches.seed(SHELL, `${ORIGIN}${path}`, response("stored by an older worker"));

      const { responded } = navigate(handlers, `${ORIGIN}${path}`);

      expect((await responded) as OfflineResponse).toMatchObject({ status: 503 });
    }
  );

  /**
   * EVERY SECTION UNDER app/ IS ON ONE OF THESE LISTS, so a new one fails here
   * until somebody has decided. A section is the first segment of the address:
   * a `(group)` folder is not in the address, so its folders count as if they
   * stood where it does, and an `@slot` is not a page of its own.
   */
  const CACHED = [
    "afgoerelser", "anmeld", "begivenheder", "beskeder", "boernesikkerhed", "feed", "feedback", "gemte",
    "gruppe-kanal", "grupper", "hent-appen", "inviter", "kort", "notifikationer", "om", "opslag",
    "privatlivspolitik", "profil", "soeg", "tilgaengelighed", "velkommen", "vilkaar-for-brug",
  ];
  const NOT_CACHED = [
    // A one-time credential in the address.
    "adgang", "email-indstillinger", "invitationer", "login", "navn", "opret-faellesskab", "organisationsbekraeftelse", "organisationsinvitation", "tilmelding", "u", "verificer",
    // The account's own settings, a consent screen, the site administration.
    "indstillinger", "forbind", "admin",
  ];
  /** Fonts and the Sentry tunnel, not pages. */
  const NOT_PAGES = ["fonts", "kanal"];

  const APP = join(__dirname, "..", "app");
  const folders = (dir: string) =>
    readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !/^[_.@]/.test(entry.name))
      .map((entry) => entry.name);
  /** The first segments of the addresses under `dir`, seen through route groups. */
  const sectionsIn = (dir: string): string[] =>
    folders(dir).flatMap((name) => (name.startsWith("(") ? sectionsIn(join(dir, name)) : [name]));
  /** Where each section's folder is (there may be one per route group). */
  const sectionDirs = (dir: string, section: string): string[] =>
    folders(dir).flatMap((name) =>
      name.startsWith("(") ? sectionDirs(join(dir, name), section) : name === section ? [join(dir, name)] : []
    );
  /** Every `[segment]` folder under `dir`, as "path/from/app". */
  const dynamicIn = (dir: string): string[] =>
    folders(dir).flatMap((name) => [
      ...(name.startsWith("[") ? [join(dir, name).slice(APP.length + 1)] : []),
      ...dynamicIn(join(dir, name)),
    ]);

  it("every section of the app is either cached or deliberately not", () => {
    expect([...CACHED, ...NOT_CACHED, ...NOT_PAGES].sort()).toEqual([...new Set(sectionsIn(APP))].sort());
  });

  /**
   * THE LIST IN sw.js NAMES SECTIONS, NOT PAGES, so a token route added INSIDE
   * a cached section would be stored under its address. What stands between
   * is this: under a cached section the only variable segments are the ones
   * here, each the id or the name of a thing and none a credential.
   */
  const PLAIN_SEGMENTS = ["[id]", "[postId]", "[slug]"];

  it("no cached section has a variable segment other than an id or a slug", () => {
    const others = CACHED.flatMap((section) => sectionDirs(APP, section))
      .flatMap(dynamicIn)
      .filter((path) => !PLAIN_SEGMENTS.includes(path.split("/").pop()!));
    expect(
      others,
      "These routes are under a section public/sw.js caches (SHELL_SECTIONS), and their address has a new variable part. " +
        "If it is a token, a code or anything else that lets its holder in, move the route to a section that is not cached " +
        "(or take the section off SHELL_SECTIONS and CACHED). If it is only the id or the name of a thing, add it to PLAIN_SEGMENTS."
    ).toEqual([]);
  });

  it.each(CACHED)("/%s is cached", async (section) => {
    const { handlers, caches } = loadWorker(async () => response("fresh page"));
    const { waited } = navigate(handlers, `${ORIGIN}/${section}/1`);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await Promise.all(waited);
    expect(await caches.api.match({ url: `${ORIGIN}/${section}/1` }, { cacheName: SHELL })).toBeDefined();
  });

  it.each(NOT_CACHED)("/%s is not", async (section) => {
    const { handlers, caches } = loadWorker(async () => response("fresh page"));
    const { waited } = navigate(handlers, `${ORIGIN}/${section}/1`);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await Promise.all(waited);
    expect(await caches.api.keys()).toEqual([]);
  });
});

describe("sw.js — next dev, no build id", () => {
  it("leaves every request to the network, so a stale chunk is never served", () => {
    const fetchImpl = vi.fn();
    const { handlers } = loadWorker(fetchImpl, { scriptUrl: `${ORIGIN}/sw.js` });
    for (const url of [
      `${ORIGIN}/_next/static/chunks/components_SiteHeader_tsx.js`,
      `${ORIGIN}/feed`,
    ]) {
      const respondWith = vi.fn();
      handlers.get("fetch")!({
        request: { url, mode: "navigate", method: "GET" },
        respondWith,
      });
      expect(respondWith).not.toHaveBeenCalled();
    }
  });

  it("drops another build's caches by name, also one whose id merely contains this one's", async () => {
    const { handlers, caches } = loadWorker(vi.fn(), { scriptUrl: `${ORIGIN}/sw.js?v=abc1234` });
    caches.seed("theta-static-abc12345", `${ORIGIN}/_next/static/x.js`, response("other build"));
    caches.seed("theta-static-abc1234", `${ORIGIN}/_next/static/y.js`, response("this build"));
    const waited: Promise<unknown>[] = [];
    handlers.get("activate")!({ waitUntil: (p: Promise<unknown>) => waited.push(p) });
    await Promise.all(waited);
    expect(await caches.api.keys()).toEqual(["theta-static-abc1234"]);
  });

  it("caches nothing under ?dev=1, what next dev registers", () => {
    const { handlers } = loadWorker(vi.fn(), { scriptUrl: `${ORIGIN}/sw.js?dev=1` });
    const respondWith = vi.fn();
    handlers.get("fetch")!({
      request: { url: `${ORIGIN}/_next/static/chunks/components_SideMenu_tsx.js`, mode: "no-cors", method: "GET" },
      respondWith,
    });
    expect(respondWith).not.toHaveBeenCalled();
  });

  it("drops the caches an old v1 dev worker filled, once that registration updates", async () => {
    const { handlers, caches } = loadWorker(vi.fn(), { scriptUrl: `${ORIGIN}/sw.js?v=v1` });
    caches.seed("theta-static-v1", `${ORIGIN}/_next/static/x.js`, response("stale"));
    caches.seed("theta-shell-v1", `${ORIGIN}/feed`, response("stale"));
    const waited: Promise<unknown>[] = [];
    handlers.get("activate")!({ waitUntil: (p: Promise<unknown>) => waited.push(p) });
    await Promise.all(waited);
    expect(await caches.api.keys()).toEqual([]);
  });

  it("treats an old ?v=v1 registration as dev too — what the page registered without a build id", () => {
    const { handlers } = loadWorker(vi.fn(), { scriptUrl: `${ORIGIN}/sw.js?v=v1` });
    const respondWith = vi.fn();
    handlers.get("fetch")!({
      request: { url: `${ORIGIN}/_next/static/chunks/components_SideMenu_tsx.js`, mode: "no-cors", method: "GET" },
      respondWith,
    });
    expect(respondWith).not.toHaveBeenCalled();
  });

  it("turns navigation preload off, as nothing reads it — and on for a build", async () => {
    for (const [scriptUrl, on] of [[`${ORIGIN}/sw.js`, false], [`${ORIGIN}/sw.js?v=build-9`, true]] as const) {
      const { handlers, self } = loadWorker(vi.fn(), { scriptUrl });
      const waited: Promise<unknown>[] = [];
      handlers.get("activate")!({ waitUntil: (p: Promise<unknown>) => waited.push(p) });
      await Promise.all(waited);
      expect(self.registration.navigationPreload.enable).toHaveBeenCalledTimes(on ? 1 : 0);
      expect(self.registration.navigationPreload.disable).toHaveBeenCalledTimes(on ? 0 : 1);
    }
  });

  it("drops what an older worker cached", async () => {
    const { handlers, caches } = loadWorker(vi.fn(), { scriptUrl: `${ORIGIN}/sw.js` });
    caches.seed("theta-static-v1", `${ORIGIN}/_next/static/x.js`, response("stale"));
    const waited: Promise<unknown>[] = [];
    handlers.get("activate")!({ waitUntil: (p: Promise<unknown>) => waited.push(p) });
    await Promise.all(waited);
    expect(await caches.api.keys()).toEqual([]);
  });
});

describe("sw.js — notification click (OSO-741)", () => {
  /** A window client that answers the soft-navigation request, or doesn't. */
  function windowClient(acks: boolean) {
    return {
      url: `${ORIGIN}/feed`,
      focus: vi.fn(async () => undefined),
      navigate: vi.fn(async () => undefined),
      postMessage: vi.fn((message: unknown, transfer?: MessagePort[]) => {
        if (acks) transfer?.[0]?.postMessage({ ok: true });
      }),
    };
  }

  function click(
    handlers: Map<string, (event: unknown) => void>,
    url = "/gruppe/abc/opslag/12"
  ) {
    const waited: Promise<unknown>[] = [];
    handlers.get("notificationclick")!({
      notification: { close: vi.fn(), data: { url } },
      waitUntil: (p: Promise<unknown>) => waited.push(p),
    });
    return Promise.all(waited);
  }

  it("routes an open window in place instead of reloading the document", async () => {
    const client = windowClient(true);
    const { handlers, clients } = loadWorker(async () => response("x"));
    clients.matchAll.mockResolvedValue([client]);

    await click(handlers);

    expect(client.focus).toHaveBeenCalled();
    expect(client.postMessage).toHaveBeenCalledWith(
      { type: "theta:navigate", url: `${ORIGIN}/gruppe/abc/opslag/12` },
      [expect.anything()]
    );
    expect(client.navigate).not.toHaveBeenCalled();
    expect(clients.openWindow).not.toHaveBeenCalled();
  });

  it("falls back to a full navigation when the page does not answer", async () => {
    // A page from a build older than this worker has no listener in it. The
    // one outcome that must never happen is focusing a window and going
    // nowhere.
    vi.useFakeTimers();
    try {
      const client = windowClient(false);
      const { handlers, clients } = loadWorker(async () => response("x"));
      clients.matchAll.mockResolvedValue([client]);

      const done = click(handlers);
      await vi.advanceTimersByTimeAsync(500);
      await done;

      expect(client.navigate).toHaveBeenCalledWith(
        `${ORIGIN}/gruppe/abc/opslag/12`
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("still navigates when focusing the window rejects", async () => {
    // A rejection here used to propagate out of `waitUntil` and skip every
    // branch below, so the tap did nothing at all.
    vi.useFakeTimers();
    try {
      const client = windowClient(false);
      client.focus.mockRejectedValue(new TypeError("not allowed"));
      const { handlers, clients } = loadWorker(async () => response("x"));
      clients.matchAll.mockResolvedValue([client]);

      const done = click(handlers);
      await vi.advanceTimersByTimeAsync(500);
      await done;

      expect(client.navigate).toHaveBeenCalledWith(
        `${ORIGIN}/gruppe/abc/opslag/12`
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens a window when the app is not already open", async () => {
    const { handlers, clients } = loadWorker(async () => response("x"));
    clients.matchAll.mockResolvedValue([]);

    await click(handlers);

    expect(clients.openWindow).toHaveBeenCalledWith(
      `${ORIGIN}/gruppe/abc/opslag/12`
    );
  });

  it("opens a window when navigating an uncontrolled client rejects", async () => {
    vi.useFakeTimers();
    try {
      const client = windowClient(false);
      client.navigate.mockRejectedValue(new TypeError("not controlled"));
      const { handlers, clients } = loadWorker(async () => response("x"));
      clients.matchAll.mockResolvedValue([client]);

      const done = click(handlers);
      await vi.advanceTimersByTimeAsync(500);
      await done;

      expect(clients.openWindow).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("defaults to the notifications page when the push carries no url", async () => {
    const { handlers, clients } = loadWorker(async () => response("x"));
    clients.matchAll.mockResolvedValue([]);

    const waited: Promise<unknown>[] = [];
    handlers.get("notificationclick")!({
      notification: { close: vi.fn(), data: undefined },
      waitUntil: (p: Promise<unknown>) => waited.push(p),
    });
    await Promise.all(waited);

    expect(clients.openWindow).toHaveBeenCalledWith(`${ORIGIN}/notifikationer`);
  });

  it("marks the tapped notification read (OSO-905)", async () => {
    const fetchImpl = vi.fn(async () => response("{}"));
    const { handlers, clients } = loadWorker(fetchImpl);
    clients.matchAll.mockResolvedValue([]);

    const waited: Promise<unknown>[] = [];
    handlers.get("notificationclick")!({
      notification: { close: vi.fn(), data: { url: "/x", notification_id: 41 } },
      waitUntil: (p: Promise<unknown>) => waited.push(p),
    });
    await Promise.all(waited);

    expect(fetchImpl).toHaveBeenCalledWith(
      "/api/v1/notifications/read",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ ids: [41] }),
        headers: expect.objectContaining({ "X-Theta-Client": expect.any(String) }),
      })
    );
  });
});

/**
 * OSO-842 — THE DEVICE DECIDES WHETHER A PUSH IS SEEN. The server sends every
 * push now (an open laptop used to silence the phone), so a browser that has
 * Theta focused on screen shows nothing: the bell already has it. Safari is
 * the exception — WebKit revokes the push subscription of a site whose pushes
 * show nothing, so there it always shows.
 */
describe("sw.js — push while Theta is on screen (OSO-842)", () => {
  function push(handlers: Map<string, (event: unknown) => void>, data: object = { url: "/notifikationer" }) {
    const waited: Promise<unknown>[] = [];
    handlers.get("push")!({
      data: { json: () => ({ title: "Theta", body: "Ny kommentar", data }) },
      waitUntil: (p: Promise<unknown>) => waited.push(p),
    });
    return Promise.all(waited);
  }
  const focusedWindow = { url: `${ORIGIN}/feed`, focused: true, visibilityState: "visible" };

  it("shows nothing while a Theta window is visible and focused", async () => {
    const { handlers, clients, self } = loadWorker(async () => response("{}", "basic", false));
    clients.matchAll.mockResolvedValue([focusedWindow]);

    await push(handlers);

    expect(self.registration.showNotification).not.toHaveBeenCalled();
  });

  it("shows it when no Theta window has focus", async () => {
    const { handlers, clients, self } = loadWorker(async () => response("{}", "basic", false));
    clients.matchAll.mockResolvedValue([{ ...focusedWindow, focused: false, visibilityState: "hidden" }]);

    await push(handlers);

    expect(self.registration.showNotification).toHaveBeenCalledWith("Theta", expect.objectContaining({ body: "Ny kommentar" }));
  });

  it("shows it while Theta is focused when the bell will not list it (OSO-1298)", async () => {
    const { handlers, clients, self } = loadWorker(async () => response("{}", "basic", false));
    clients.matchAll.mockResolvedValue([focusedWindow]);

    await push(handlers, { url: "/notifikationer", in_bell: false });

    expect(self.registration.showNotification).toHaveBeenCalled();
  });

  it("always shows it in Safari, which revokes push for silent pushes", async () => {
    const { handlers, clients, self } = loadWorker(async () => response("{}", "basic", false), { userAgent: SAFARI_UA });
    clients.matchAll.mockResolvedValue([focusedWindow]);

    await push(handlers);

    expect(self.registration.showNotification).toHaveBeenCalled();
  });
});
