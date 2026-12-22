import { describe, expect, it } from "vitest";
import { redactQuery } from "../src/http/redact-position.ts";

describe("redactQuery", () => {
  it("drops lat and lng, keeps the rest", () => {
    expect(redactQuery("/api/v1/groups/near?lat=56.1&lng=10.2")).toBe("/api/v1/groups/near");
    expect(redactQuery("/x?a=1&lat=56.1&b=2&lng=10.2&latitude=3")).toBe("/x?a=1&b=2&latitude=3");
  });
  it("leaves a url without a query alone", () => {
    expect(redactQuery("/api/v1/groups")).toBe("/api/v1/groups");
  });
  it("compares the decoded key", () => {
    expect(redactQuery("/x?%6Cat=56.1&l%6eg=10.2&a=1")).toBe("/x?a=1");
    expect(redactQuery("/x?%E0%A4%A=1&LAT=2")).toBe("/x?%E0%A4%A=1&LAT=2");
  });
  it("removes site search terms, cursors and group IDs from request logs", () => {
    expect(redactQuery("/api/v1/search?%71=private&inGroup=2&cursor=abc&types=posts")).toBe("/api/v1/search?types=posts");
  });
  it("drops q on /places/search", () => {
    expect(redactQuery("/api/v1/places/search?q=Vestergade%2012&x=1")).toBe("/api/v1/places/search?x=1");
    expect(redactQuery("/api/v1/places/search?%71=Vestergade")).toBe("/api/v1/places/search");
    expect(redactQuery("/api/v1/groups?q=Vestergade")).toBe("/api/v1/groups?q=Vestergade");
  });

  it("drops the words searched for in messages (OSO-815)", () => {
    expect(redactQuery("/api/v1/conversations/search?q=Nuuk&cursor=abc")).toBe("/api/v1/conversations/search?cursor=abc");
  });
});

describe("serializeErr (OSO-1342)", () => {
  it("drops the Drizzle params tail from message and stack and the params property", async () => {
    const { serializeErr } = await import("../src/server.ts");
    const err = Object.assign(new Error("Failed query: select 1\nparams: 56.15,10.20"), { params: [56.15, 10.2], code: "X" });
    const out = serializeErr(err) as Record<string, unknown>;
    expect(out.message).toBe("Failed query: select 1");
    expect(JSON.stringify(out)).not.toContain("56.15");
    expect(String(out.stack)).toContain("    at ");
    expect(out.code).toBe("X");
  });

  it("keeps aggregateErrors, Error-valued props and cause text; survives a circular cause", async () => {
    const { serializeErr } = await import("../src/server.ts");
    const agg = serializeErr(new AggregateError([new Error("addr one"), new Error("addr two")], "")) as {
      aggregateErrors: { message: string }[];
    };
    expect(agg.aggregateErrors.map((e) => e.message)).toEqual(["addr one", "addr two"]);

    const withProp = serializeErr(Object.assign(new Error("outer"), { original: new Error("inner") })) as {
      original: { message: string };
    };
    expect(withProp.original.message).toBe("inner");

    const loop = new Error("loop");
    (loop as { cause?: unknown }).cause = loop;
    expect(() => serializeErr(loop)).not.toThrow();

    const caused = new Error("Failed query: select 1\nparams: 56.15,10.20", { cause: new Error("connection refused") });
    const out = serializeErr(caused) as { message: string; stack: string };
    const text = `${out.message}\n${out.stack}`;
    expect(text).not.toContain("56.15");
    expect(text).toContain("connection refused");
  });
});
