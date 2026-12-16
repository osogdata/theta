import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import { closeFactories, createUser } from "./factories.ts";
import { signIn } from "./groups-factories.ts";

/** src/http/request-log.ts: one line per request, with the member on it. */
const CLIENT = { "x-theta-client": "theta-test/1.0" };

let app: FastifyInstance;
let lines: Record<string, unknown>[] = [];

beforeAll(async () => {
  app = await buildServer({
    logStream: { write: (l: string) => void lines.push(JSON.parse(l) as Record<string, unknown>) } as never,
  });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await closeFactories();
});
beforeEach(() => {
  lines = [];
});

const completed = () => lines.filter((l) => l.msg === "request completed");

describe("request log", () => {
  it("writes ONE line per request, not Fastify's two", async () => {
    await app.inject({ method: "GET", url: "/api/v1/me", headers: CLIENT });
    expect(lines.filter((l) => l.msg === "incoming request")).toEqual([]);
    expect(completed()).toHaveLength(1);
  });

  it("carries the method, url, status, route template and time", async () => {
    await app.inject({ method: "GET", url: "/api/v1/groups/does-not-exist", headers: CLIENT });
    const [line] = completed();
    expect(line).toMatchObject({
      req: { method: "GET", url: "/api/v1/groups/does-not-exist" },
      res: { statusCode: expect.any(Number) },
      route: expect.stringContaining(":"),
      ms: expect.any(Number),
      reqId: expect.stringMatching(/^req_/),
    });
  });

  it("names the signed-in member, and nobody for an anonymous request", async () => {
    const user = await createUser();
    const cookie = await signIn(user.id);
    await app.inject({ method: "GET", url: "/api/v1/me", headers: { ...CLIENT, cookie } });
    await app.inject({ method: "GET", url: "/api/v1/me", headers: CLIENT });
    const [signedIn, anonymous] = completed();
    expect(signedIn!.userId).toBe(user.id);
    expect(anonymous).not.toHaveProperty("userId");
  });

  /** So a support case or a flow (MitID in the app) can be split by platform. */
  it("names the app's platform from its User-Agent, and none for a browser", async () => {
    const as = (ua: string) => app.inject({ method: "GET", url: "/api/v1/me", headers: { ...CLIENT, "user-agent": ua } });
    await as("Theta-app/1.0.14 (android 35)");
    await as("Theta-app/1.0.14 (ios 18.2)");
    await as("Mozilla/5.0 (Linux; Android 15) Chrome/131.0 Mobile Safari/537.36");
    const [android, ios, browser] = completed();
    expect(android!.platform).toBe("android");
    expect(ios!.platform).toBe("ios");
    expect(browser).not.toHaveProperty("platform");
  });

  it("keeps the logger's query redaction", async () => {
    await app.inject({ method: "GET", url: "/api/v1/places/search?q=Vestergade%2012", headers: CLIENT });
    expect(JSON.stringify(completed())).not.toContain("Vestergade");
  });

  it("leaves out passing probes", async () => {
    await app.inject({ method: "GET", url: "/health/live" });
    expect(completed()).toEqual([]);
  });

  it("logs an unmatched path by its url, as route `unmatched`", async () => {
    await app.inject({ method: "GET", url: "/no/such/path", headers: CLIENT });
    expect(completed()[0]).toMatchObject({ route: "unmatched", req: { url: "/no/such/path" } });
  });
});
