// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { thetaApi } from "../api/theta";
import { closeVerificationSheet, noteRefusal, openVerificationSheet, subscribeToVerificationSheet, verificationSheetView } from "../verificationSheet";

/**
 * OSO-1577: the catch-all. Whatever screen sent it, a write the server
 * refuses because the account is unverified opens the one sheet.
 */
const refusal = (code: string, status = 403) =>
  new Response(JSON.stringify({ error: { code, message: "x" }, meta: { requestId: "r" } }), {
    status,
    headers: { "content-type": "application/json" },
  });

describe("the verification sheet's store", () => {
  afterEach(() => {
    closeVerificationSheet();
    vi.unstubAllGlobals();
  });

  it("opens for a write refused as unverified", async () => {
    await noteRefusal(refusal("identityVerificationRequired"));
    expect(verificationSheetView()).toBe("write");
  });

  it("opens the scope view for organisationScopeOnly (an organisation's vouch, outside its groups)", async () => {
    await noteRefusal(refusal("organisationScopeOnly"));
    expect(verificationSheetView()).toBe("scope");
  });

  // `joinHeld` is the join button's own to answer: its line takes focus first, then opens the sheet.
  it.each(["forbidden", "membershipRequired", "groupCreationHeld", "joinHeld"])("stays shut for %s", async (code) => {
    await noteRefusal(refusal(code));
    expect(verificationSheetView()).toBeNull();
  });

  it("stays shut for a 403 that is not the API's JSON", async () => {
    await noteRefusal(new Response("<html>Forbidden</html>", { status: 403 }));
    expect(verificationSheetView()).toBeNull();
  });

  it("tells its subscribers, and only when something changed", () => {
    const heard = vi.fn();
    const stop = subscribeToVerificationSheet(heard);
    openVerificationSheet();
    openVerificationSheet();
    closeVerificationSheet();
    stop();
    openVerificationSheet();
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it("is opened by the API client itself, and the caller still gets its error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => refusal("identityVerificationRequired")));
    await expect(
      thetaApi.http.POST("/me/verification/complete-held", {}).then((r) => r.response.status),
    ).resolves.toBe(403);
    await vi.waitFor(() => expect(verificationSheetView()).toBe("write"));
  });

  it("is left alone by the API client for a refusal of another kind", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => refusal("forbidden")));
    await thetaApi.http.POST("/me/verification/complete-held", {});
    await new Promise((r) => setTimeout(r, 0));
    expect(verificationSheetView()).toBeNull();
  });
});
