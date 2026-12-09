// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { isThetaError } from "@theta/api-client";
import { thetaApi, unwrapV1 } from "@/lib/api/theta";
import { login, redeemGroupCreation } from "@/lib/api/session";
import { finishStepUp, stepUpOpen, subscribeToStepUp, takeResume, twoStepPath } from "@/lib/twoStep";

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
  http.post("/api/v1/group-creation-requests/redeem", () =>
    HttpResponse.json(
      { data: { sessionId: 1, token: "t", expiresAt: "2026-09-01T10:00:00Z", twoStepRequired: true, redirect: "/", user: { id: 7 } }, meta },
      { status: 201 },
    ),
  ),
);

const assign = vi.fn();
beforeAll(() => {
  server.listen();
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...window.location, assign, pathname: "/grupper/haven", search: "?fane=om", origin: window.location.origin },
  });
});
afterEach(() => {
  server.resetHandlers();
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

describe("a pending session", () => {
  it("goes to the two-step screen from any refused request, and back here after", async () => {
    await thetaApi.http.GET("/sessions", { params: { query: {} } });
    expect(assign).toHaveBeenCalledWith(twoStepPath("/grupper/haven?fane=om"));
  });

  it("is never answered as signed in: a redeem that only signed in is kept to send again", async () => {
    let settled = false;
    void redeemGroupCreation("tok").then(() => (settled = true));
    void login("a@example.org", "x").then(() => (settled = true));
    await new Promise((r) => setTimeout(r, 50));
    expect(settled).toBe(false);
    expect(takeResume()).toEqual({ resume: { kind: "groupCreation", token: "tok" }, from: "/grupper/haven?fane=om" });
    expect(takeResume()).toBeNull();
  });
});
