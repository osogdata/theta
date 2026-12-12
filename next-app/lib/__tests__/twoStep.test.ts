// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { isThetaError } from "@theta/api-client";
import { thetaApi, unwrapV1 } from "@/lib/api/theta";
import { activateAccount, login, redeemGroupCreation, redeemGroupCreationCode, redeemPasswordReset } from "@/lib/api/session";
import { finishStepUp, forgetResume, offerDue, requestStepUp, stepUpOpen, subscribeToStepUp, takeResume, twoStepPath } from "@/lib/twoStep";

/**
 * OSO-2225: what the transport does with the two two-step refusals, and what
 * a sign-in does with a pending session. No screen knows about either.
 */
const meta = { requestId: "req_test" };
const refusal = (code: string) =>
  HttpResponse.json({ error: { code, message: "Bekræft igen.", fields: null, retryAfter: null }, meta }, { status: 403 });

let bodies: unknown[] = [];
let stale = true;
const server = setupServer(
  http.post("/api/v1/me/two-step/recovery-codes", async ({ request }) => {
    bodies.push(await request.text());
    if (stale) return refusal("twoStepStepUpRequired");
    return HttpResponse.json({ data: { recoveryCodes: ["aaaaa-bbbbb"] }, meta }, { status: 201 });
  }),
  http.patch("/api/v1/me/two-step/factors/:id", async ({ request }) => {
    bodies.push(await request.json());
    return stale ? refusal("twoStepStepUpRequired") : HttpResponse.json({ data: { id: 1 }, meta });
  }),
  http.get("/api/v1/sessions", () => refusal("twoStepRequired")),
  http.post("/api/v1/sessions", () =>
    HttpResponse.json(
      { data: { sessionId: 1, token: "t", expiresAt: "2026-09-01T10:00:00Z", twoStepRequired: true, user: { id: 7 } }, meta },
      { status: 201 },
    ),
  ),
  // Signed in, but pending: a reset link and an activation link, both spent now.
  http.post("/api/v1/password-resets/redeem", () =>
    HttpResponse.json({ data: { sessionId: 1, token: "t", expiresAt: "2026-09-01T10:00:00Z", twoStepRequired: true, user: { id: 7 } }, meta }),
  ),
  http.post("/api/v1/registrations/activate", () =>
    HttpResponse.json({ data: { sessionId: 1, token: "t", expiresAt: "2026-09-01T10:00:00Z", twoStepRequired: true, user: { id: 7 } }, meta }),
  ),
  // The redeems on a two-step account (#224 review): signed in as pending, nothing done, the token kept.
  http.post("/api/v1/group-creation-requests/redeem", () => refusal("twoStepRequired")),
  http.post("/api/v1/group-creation-requests/redeem-code", () => refusal("twoStepRequired")),
);

const assign = vi.fn();
const replace = vi.fn();
/** As a page restored from the back/forward cache: it may go to the two-step screen again. */
const restored = () => window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
beforeAll(() => {
  server.listen();
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...window.location, assign, replace, pathname: "/grupper/haven", search: "?fane=om", origin: window.location.origin },
  });
});
afterEach(() => {
  server.resetHandlers();
  assign.mockClear();
  replace.mockClear();
  restored();
  forgetResume();
  bodies = [];
  stale = true;
});
afterAll(() => server.close());

/** Resolves once the step-up sheet has been asked for. */
const sheetOpens = () =>
  new Promise<void>((resolve) => {
    const off = subscribeToStepUp(() => {
      if (!stepUpOpen()) return;
      off();
      resolve();
    });
  });

describe("a step-up", () => {
  it("opens the sheet and, once passed, sends the same write again", async () => {
    const opened = sheetOpens();
    const result = thetaApi.http.PATCH("/me/two-step/factors/{id}", { params: { path: { id: 1 } }, body: { name: "Min telefon" } });
    await opened;
    stale = false;
    finishStepUp(true);
    expect(unwrapV1(await result).data).toEqual({ id: 1 });
    expect(bodies).toEqual([{ name: "Min telefon" }, { name: "Min telefon" }]);
  });

  it("fails with the server's sentence when the sheet is closed", async () => {
    const opened = sheetOpens();
    const result = thetaApi.http.POST("/me/two-step/recovery-codes", {});
    await opened;
    finishStepUp(false);
    let error: unknown;
    try {
      unwrapV1(await result);
    } catch (e) {
      error = e;
    }
    expect(isThetaError(error, "twoStepStepUpRequired")).toBe(true);
    expect(bodies).toHaveLength(1);
  });
});

describe("a step-up passed while a write was on its way", () => {
  it("sends that write again without a second sheet", async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    server.use(
      http.patch("/api/v1/me/two-step/factors/:id", async ({ request }) => {
        bodies.push(await request.json());
        if (bodies.length === 1) {
          await held;
          return refusal("twoStepStepUpRequired");
        }
        return HttpResponse.json({ data: { id: 1 }, meta });
      }),
    );
    const result = thetaApi.http.PATCH("/me/two-step/factors/{id}", { params: { path: { id: 1 } }, body: { name: "A" } });
    await new Promise((r) => setTimeout(r, 20));
    // Another act's sheet opens and is passed meanwhile.
    void requestStepUp();
    finishStepUp(true);
    await new Promise((r) => setTimeout(r, 5));
    let opened = false;
    const off = subscribeToStepUp(() => (opened ||= stepUpOpen()));
    release();
    expect(unwrapV1(await result).data).toEqual({ id: 1 });
    off();
    expect(opened).toBe(false);
    expect(bodies).toEqual([{ name: "A" }, { name: "A" }]);
  });
});

describe("a pending session", () => {
  it("goes to the two-step screen from any refused request, in place of this page, and back here after", async () => {
    await thetaApi.http.GET("/sessions", { params: { query: {} } });
    expect(replace).toHaveBeenCalledWith(twoStepPath("/grupper/haven?fane=om"));
    expect(assign).not.toHaveBeenCalled();
  });

  it("keeps a redeem refused with twoStepRequired, then goes to the two-step screen once, from the redeem", async () => {
    let settled = false;
    void redeemGroupCreationCode("a@example.org", "123456").then(() => (settled = true));
    await new Promise((r) => setTimeout(r, 50));
    expect(settled).toBe(false);
    // The transport left this one to the caller, which kept the redeem first.
    expect(replace).not.toHaveBeenCalled();
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith(twoStepPath("/grupper/haven?fane=om"));
    expect(takeResume()).toEqual({
      resume: { kind: "groupCreationCode", email: "a@example.org", code: "123456" },
      from: "/grupper/haven?fane=om",
    });
    expect(takeResume()).toBeNull();
  });

  it("notes no offer of two-step: the account has it", async () => {
    server.use(
      http.post("/api/v1/sessions", () =>
        HttpResponse.json(
          { data: { sessionId: 1, token: "t", expiresAt: "2026-09-01T10:00:00Z", twoStepRequired: true, user: { id: 7, twoStepOffer: true } }, meta },
          { status: 201 },
        ),
      ),
    );
    void login("a@example.org", "x");
    await new Promise((r) => setTimeout(r, 50));
    expect(assign).toHaveBeenCalledTimes(1);
    expect(offerDue()).toBe(false);
  });

  it("drops a kept redeem when somebody signs in another way", async () => {
    void redeemGroupCreation("tok");
    await new Promise((r) => setTimeout(r, 50));
    restored();
    let settled = false;
    void login("a@example.org", "x").then(() => (settled = true));
    await new Promise((r) => setTimeout(r, 50));
    expect(settled).toBe(false);
    expect(takeResume()).toBeNull();
  });
  it("goes on to the feed after a password reset, never back to the spent link", async () => {
    void redeemPasswordReset("tok", "ny-kode");
    await new Promise((r) => setTimeout(r, 50));
    expect(assign).toHaveBeenCalledWith(twoStepPath("/feed"));
  });

  it("goes on to the feed after an activation, or to where its link said", async () => {
    void activateAccount("tok");
    await new Promise((r) => setTimeout(r, 50));
    expect(assign).toHaveBeenCalledWith(twoStepPath("/feed"));
    restored();
    void activateAccount("tok", "kode", "/invitationer/abc");
    await new Promise((r) => setTimeout(r, 50));
    expect(assign).toHaveBeenLastCalledWith(twoStepPath("/invitationer/abc"));
  });
});
