import { describe, expect, it } from "vitest";
import { isClientAbort } from "./client-abort";

describe("isClientAbort", () => {
  it("matches a client that hung up mid-request", () => {
    expect(isClientAbort(Object.assign(new Error("aborted"), { code: "ECONNRESET" }))).toBe(true);
    expect(isClientAbort(new Error("aborted"))).toBe(true);
    expect(isClientAbort(Object.assign(new Error("Premature close"), { code: "ERR_STREAM_PREMATURE_CLOSE" }))).toBe(true);
  });

  it("leaves real failures alone", () => {
    expect(isClientAbort(new Error("The operation was aborted because the upstream timed out"))).toBe(false);
    expect(isClientAbort(new TypeError("fetch failed"))).toBe(false);
    expect(isClientAbort(null)).toBe(false);
    expect(isClientAbort("aborted")).toBe(false);
  });
});
