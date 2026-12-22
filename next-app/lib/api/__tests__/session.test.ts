// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { isThetaError } from "@theta/api-client";
import type { Me } from "@theta/api-client";
import { QueryClient } from "@tanstack/react-query";
import { setVerificationRule, verificationRule } from "@/lib/verificationSheet";
import {
  deleteAccount,
  fetchMe,
  login,
  logout,
  requestPasswordReset,
  toCurrentUser,
} from "../session";

/**
 * THE AUTH SURFACE, AND THE THREE PROPERTIES THAT ARE EASY TO UNDO
 *
 * None of these is visible from a call site, and each of them is a thing a
 * later change could remove without breaking anything else:
 *
 *  1. NO CSRF HANDSHAKE. `/api/v1` has no CSRF token (D6) — a mutation carries
 *     `X-Theta-Client` and an allow-listed `Origin`. The old `lib/legacy-api`
 *     fetched `/session/csrf.json` before every write, and the test file for
 *     the admin queue had to mock that route or the mutation never fired. The
 *     assertion here is that NO such request is made.
 *  2. ONE ANSWER FOR A KNOWN AND AN UNKNOWN ACCOUNT. A wrong password and an
 *     address with no account are both `401 invalidCredentials`; a screen that
 *     told them apart would be an enumeration oracle.
 *  3. SIGNED OUT IS `null`, NOT AN ERROR (§1.6). The legacy version swallowed
 *     a 403 and a 404 to say the same thing.
 */
const meta = { requestId: "req_test" };

/**
 * `id` is the BRANDED `EntityId<"user">`, so a literal needs one cast to
 * become one — which is the brand doing its job: a group id cannot be handed
 * to something that wants a user id, here or anywhere else.
 */
const me: Me = {
  id: 7 as Me["id"],
  name: "Bruger Brugersen",
  firstName: "Bruger",
  lastName: "Brugersen",
  nameChangesLeft: 1,
  verifiedName: null,
  email: "bruger@example.com",
  hasPassword: true,
  dmSharedGroupsOnly: false,
  whoCanMessage: "everyone",
  locale: null,
  theme: null,
  textSize: null,
  boldText: null,
  highContrast: null,
  experiments: [],
  enabledExperiments: [],
  welcome: false,
  groupActivity: null,
  verification: { isVerified: true, method: "mitid", requiredFrom: null, enforced: false },
  avatar: { small: "/a/s.png", medium: "/a/m.png", large: "/a/l.png" },
  badges: {
    unreadNotificationCount: 3,
    unreadConversationCount: 1,
    unreadMessageCount: 4,
    hasUnseenDmActivity: false,
  },
  can: { createGroup: true, administerSite: false, handleReports: false, invite: true },
  staffLocked: null,
  twoStepOffer: false,
};

let seenPaths: string[] = [];
let seenClientHeaders: (string | null)[] = [];

const server = setupServer(
  http.get("/api/v1/me", () => HttpResponse.json({ data: me, meta })),
  http.post("/api/v1/sessions", async ({ request }) => {
    seenClientHeaders.push(request.headers.get("X-Theta-Client"));
    const body = (await request.json()) as { login: string; password: string };
    if (body.password !== "correct-horse") {
      return HttpResponse.json(
        {
          error: { code: "invalidCredentials", message: "Forkert login.", fields: null, retryAfter: null },
          meta,
        },
        { status: 401 },
      );
    }
    return HttpResponse.json(
      { data: { sessionId: 1, token: "t", expiresAt: "2026-09-01T10:00:00Z", user: me }, meta },
      { status: 201 },
    );
  }),
  http.delete("/api/v1/sessions/current", () => new HttpResponse(null, { status: 204 })),
  http.post("/api/v1/password-resets", () =>
    HttpResponse.json({ data: null, meta }, { status: 202 }),
  ),
);

server.events.on("request:start", ({ request }) => {
  seenPaths.push(new URL(request.url).pathname);
});

beforeAll(() => server.listen());
afterEach(() => {
  server.resetHandlers();
  seenPaths = [];
  seenClientHeaders = [];
});
afterAll(() => server.close());

describe("login", () => {
  it("resolves the full Me document, so the first screen needs no second call", async () => {
    const user = await login("bruger@example.com", "correct-horse");
    expect(user.id).toBe(7);
    expect(user.badges.unreadNotificationCount).toBe(3);
  });

  it("sends X-Theta-Client and NEVER fetches a CSRF token", async () => {
    await login("bruger@example.com", "correct-horse");

    expect(seenClientHeaders).toEqual(["theta-web/0.8.0"]);
    expect(seenPaths).not.toContain("/session/csrf.json");
    expect(seenPaths).toEqual(["/api/v1/sessions"]);
  });

  it.each([
    ["a wrong password", "bruger@example.com", "wrong"],
    ["an address with no account", "nobody@example.com", "wrong"],
  ])("answers %s with the same invalidCredentials error", async (_case, id, password) => {
    await expect(login(id, password)).rejects.toSatisfy((error: unknown) =>
      isThetaError(error, "invalidCredentials"),
    );
  });
});

describe("fetchMe", () => {
  it("resolves the viewer", async () => {
    await expect(fetchMe()).resolves.toMatchObject({ id: 7 });
  });

  it("resolves null when signed out rather than throwing", async () => {
    server.use(http.get("/api/v1/me", () => HttpResponse.json({ data: null, meta })));
    await expect(fetchMe()).resolves.toBeNull();
  });
});

describe("logout", () => {
  it("revokes the current session with no identifier in the path", async () => {
    await logout(new QueryClient());
    expect(seenPaths).toEqual(["/api/v1/sessions/current"]);
  });

  it("drops every saved draft, so the next person on this browser does not open them (OSO-1216)", async () => {
    localStorage.setItem("theta:draft:post:haven", "halvfærdigt opslag");
    localStorage.setItem("theta:draft:event:haven", "{}");
    localStorage.setItem("theta:menu-folds", "keep");
    localStorage.setItem("theta:draft-owner", "7");
    await logout(new QueryClient());
    expect(localStorage.getItem("theta:draft-owner")).toBeNull();
    expect(localStorage.getItem("theta:draft:post:haven")).toBeNull();
    expect(localStorage.getItem("theta:draft:event:haven")).toBeNull();
    expect(localStorage.getItem("theta:menu-folds")).toBe("keep");
    localStorage.clear();
  });

  // OSO-1616: the cookie is HttpOnly, so an unanswered sign-out may have left
  // the session alive. The caller must hear it; what the browser kept goes anyway.
  it.each([
    ["the request never arrives", () => HttpResponse.error()],
    ["the server fails", () => new HttpResponse(null, { status: 503 })],
  ])("rejects when %s, and still drops what this browser kept", async (_case, answer) => {
    server.use(http.delete("/api/v1/sessions/current", answer));
    localStorage.setItem("theta:draft:post:haven", "halvfærdigt opslag");
    setVerificationRule({ isVerified: false, method: null, requiredFrom: "2027-01-15", enforced: true });
    const client = new QueryClient();
    client.setQueryData(["v1", "me"], me);

    await expect(logout(client)).rejects.toBeDefined();

    expect(localStorage.getItem("theta:draft:post:haven")).toBeNull();
    expect(verificationRule()).toBeUndefined();
    expect(client.getQueryData(["v1", "me"])).toBeUndefined();
  });

  // OSO-1577: the rule was the person's who signed out. The next one to sign in
  // in this tab is not read-only because they were.
  it("forgets the verification rule and the query cache", async () => {
    setVerificationRule({ isVerified: false, method: null, requiredFrom: "2027-01-15", enforced: true });
    const client = new QueryClient();
    client.setQueryData(["v1", "me"], me);
    await logout(client);
    expect(verificationRule()).toBeUndefined();
    expect(client.getQueryData(["v1", "me"])).toBeUndefined();
  });

  /**
   * THE SERVER-RENDERED HTML IN `theta-shell-*` IS THIS READER'S. Next seeds
   * the group, the post and the profile into the document with the reader's
   * own cookie (`lib/api/server-reads.ts`), and Cache Storage is scoped to the
   * ORIGIN rather than the session — so a shell left behind here is one the
   * next person to use the browser can be served by `public/sw.js`, after the
   * session that fetched it was revoked.
   */
  describe("the cached shells on disk", () => {
    const deleted: string[] = [];

    beforeEach(() => {
      deleted.length = 0;
      vi.stubGlobal("caches", {
        keys: async () => [
          "theta-shell-build-9",
          "theta-shell-build-8",
          "theta-static-build-9",
        ],
        delete: async (name: string) => {
          deleted.push(name);
          return true;
        },
      });
    });

    afterEach(() => vi.unstubAllGlobals());

    it("go, and the static ones — icons and fonts, which belong to nobody — stay", async () => {
      await logout(new QueryClient());

      expect(deleted.sort()).toEqual(["theta-shell-build-8", "theta-shell-build-9"]);
    });

    it("do not strand the reader when storage refuses", async () => {
      vi.stubGlobal("caches", {
        keys: async () => {
          throw new DOMException("denied");
        },
      });

      await expect(logout(new QueryClient())).resolves.toBeUndefined();
    });

    it("are simply absent in a browser with no Cache Storage", async () => {
      vi.stubGlobal("caches", undefined);

      await expect(logout(new QueryClient())).resolves.toBeUndefined();
    });
  });
});

// OSO-1616: a deleted account's unfinished post and message stayed in
// localStorage, for the next person in this browser profile to read.
describe("deleteAccount", () => {
  afterEach(() => localStorage.clear());

  it("drops the post draft and the message draft, as signing out does", async () => {
    server.use(http.delete("/api/v1/me", () => new HttpResponse(null, { status: 204 })));
    localStorage.setItem("theta:draft:post:haven", "halvfærdigt opslag");
    localStorage.setItem("theta:draft:message:12", "halvfærdig besked");
    localStorage.setItem("theta:draft-owner", "7");
    const client = new QueryClient();
    client.setQueryData(["v1", "me"], me);

    await deleteAccount({ currentPassword: "correct-horse" }, client);

    expect(localStorage.getItem("theta:draft:post:haven")).toBeNull();
    expect(localStorage.getItem("theta:draft:message:12")).toBeNull();
    expect(localStorage.getItem("theta:draft-owner")).toBeNull();
    expect(client.getQueryData(["v1", "me"])).toBeUndefined();
  });

  it("keeps them when the deletion is refused: the account and its drafts are still there", async () => {
    server.use(
      http.delete("/api/v1/me", () =>
        HttpResponse.json(
          { error: { code: "validationFailed", message: "Forkert.", fields: [], retryAfter: null }, meta },
          { status: 422 },
        ),
      ),
    );
    localStorage.setItem("theta:draft:post:haven", "halvfærdigt opslag");
    await expect(deleteAccount({ currentPassword: "wrong" }, new QueryClient())).rejects.toBeDefined();
    expect(localStorage.getItem("theta:draft:post:haven")).toBe("halvfærdigt opslag");
  });
});

describe("requestPasswordReset", () => {
  it("resolves on 202 whatever the address was", async () => {
    await expect(requestPasswordReset("nobody@example.com")).resolves.toBeUndefined();
  });
});

describe("toCurrentUser", () => {
  /**
   * The compat projection unmigrated components still read. `admin` must come
   * from the SERVER's `can.administerSite` and never from a role the client
   * re-derives — a capability recomputed on the client that disagrees with the
   * server's is the exact regression D11 removed the inputs for.
   */
  it("takes admin from can.administerSite", () => {
    expect(toCurrentUser(me).admin).toBe(false);
    expect(toCurrentUser({ ...me, can: { ...me.can, administerSite: true } }).admin).toBe(true);
  });

  it("does not invent a handle — `username` is the id, never a name", () => {
    const projected = toCurrentUser(me);
    expect(projected.username).toBe("7");
    expect(projected.username).not.toContain("Bruger");
  });
});
