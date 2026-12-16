// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ThetaError } from "@theta/api-client";

/**
 * A FAILED UPLOAD REACHES SENTRY (OSO-1759). Thirteen members could not set a
 * picture on launch day and nothing recorded why.
 */

const captured: { message: string; tags: Record<string, string>; extras: Record<string, unknown> }[] = [];
vi.mock("@sentry/nextjs", () => ({
  withScope: (fn: (s: unknown) => void) => {
    const entry = { message: "", tags: {} as Record<string, string>, extras: {} as Record<string, unknown> };
    captured.push(entry);
    fn({
      setLevel: () => {},
      setTags: (t: Record<string, string>) => Object.assign(entry.tags, t),
      setFingerprint: () => {},
      setExtras: (e: Record<string, unknown>) => Object.assign(entry.extras, e),
    });
  },
  captureMessage: (m: string) => {
    captured[captured.length - 1]!.message = m;
  },
}));

const POST = vi.fn();
vi.mock("../theta", () => ({
  thetaApi: { http: { POST: (...a: unknown[]) => POST(...a) } },
  dataOf: (r: { data: unknown }) => r.data,
}));

import { uploadFile } from "../uploads";

const photo = () => new File([new Uint8Array(2048)], "Mit billede.jpg", { type: "image/jpeg" });

describe("uploadFile and Sentry", () => {
  beforeEach(() => {
    captured.length = 0;
    POST.mockReset();
  });

  it("reports a refused file with its status, code, type and size, but not its name", async () => {
    POST.mockRejectedValue(
      new ThetaError({ status: 422, code: "unprocessable", message: "Billedet kunne ikke behandles.", requestId: "r" }),
    );
    await expect(uploadFile(photo(), { scope: { type: "avatar" }, fallbackMessage: "Fejl" })).rejects.toThrow(
      "Billedet kunne ikke behandles.",
    );
    expect(captured).toHaveLength(1);
    expect(captured[0]!.message).toBe("[upload] failed");
    expect(captured[0]!.tags).toMatchObject({ "upload.scope": "avatar", "upload.status": "422", "upload.code": "unprocessable" });
    expect(captured[0]!.extras).toMatchObject({ sentType: "image/jpeg", sizeKb: 2, heic: false });
    expect(JSON.stringify(captured[0])).not.toContain("Mit billede");
  });

  it("reports nothing for an upload that worked in good time", async () => {
    POST.mockResolvedValue({ data: { id: 1 } });
    await uploadFile(photo(), { scope: { type: "avatar" }, fallbackMessage: "Fejl" });
    expect(captured).toHaveLength(0);
  });

  it("leaves a rate limit to the caller, unreported", async () => {
    POST.mockRejectedValue(new ThetaError({ status: 429, code: "rateLimited", message: "", requestId: "r" }));
    await expect(uploadFile(photo(), { scope: { type: "avatar" }, fallbackMessage: "Fejl" })).rejects.toBeTruthy();
    expect(captured).toHaveLength(0);
  });
});
