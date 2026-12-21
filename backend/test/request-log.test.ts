import { connect, type AddressInfo, type Socket } from "node:net";
import { PassThrough } from "node:stream";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { notificationsRepo } from "../src/data/index.ts";
import { buildServer } from "../src/server.ts";
import { closeFactories, createUser } from "./factories.ts";
import { signIn } from "./groups-factories.ts";

/** src/http/request-log.ts: one line per request, with the member on it. */
const CLIENT = { "x-theta-client": "theta-test/1.0" };

let app: FastifyInstance;
let port: number;
let lines: Record<string, unknown>[] = [];

beforeAll(async () => {
  app = await buildServer({
    logStream: { write: (l: string) => void lines.push(JSON.parse(l) as Record<string, unknown>) } as never,
  });
  // A streamed body for the hang-ups below: one chunk out, the rest held until the test lets go.
  app.get("/__test/stream", (_request, reply) => {
    held = new PassThrough();
    held.write("x".repeat(1024));
    return reply.type("application/octet-stream").send(held);
  });
  // A real port for the hang-ups below; `inject()` cannot destroy a socket.
  await app.listen({ port: 0, host: "127.0.0.1" });
  port = (app.server.address() as AddressInfo).port;
});
afterEach(() => {
  vi.restoreAllMocks();
});

let held: PassThrough | null = null;

/** Send one whole request over a raw socket and resolve with the socket once it is out. */
function overSocket(raw: string): Promise<Socket> {
  return new Promise<Socket>((resolve, reject) => {
    const s = connect(port, "127.0.0.1", () => s.write(raw, () => resolve(s)));
    s.on("error", reject);
  });
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));
afterAll(async () => {
  await app.close();
  await closeFactories();
});
beforeEach(() => {
  lines = [];
});

const completed = () => lines.filter((l) => l.msg === "request completed");
const gone = () => lines.filter((l) => l.msg === "client gone");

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

  /**
   * THETA-APP-24: the app's MitID completion, hung up on behind the MitID app,
   * had no line at all. Over a real socket, because `inject()` cannot hang up,
   * and with the handler held so the socket goes first; the handler then
   * finishes into the closed connection, which Fastify does not log either
   * (test/password-work-socket.test.ts has the finding).
   */
  it("writes ONE 'client gone' line, with the member, for a client that hung up before the response", async () => {
    const user = await createUser();
    const cookie = await signIn(user.id);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const holding = vi.spyOn(notificationsRepo, "unreadNotificationCount").mockImplementation(async () => {
      await held;
      return 0;
    });
    const socket = await overSocket(
      `GET /api/v1/me HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Theta-Client: theta-test/1.0\r\nCookie: ${cookie}\r\n\r\n`,
    );
    await vi.waitFor(() => expect(holding).toHaveBeenCalled());
    socket.destroy();

    await vi.waitFor(() => expect(gone()).toHaveLength(1));
    expect(gone()[0]).toMatchObject({
      aborted: true,
      userId: user.id,
      route: "/api/v1/me",
      req: { method: "GET", url: "/api/v1/me" },
      ms: expect.any(Number),
      reqId: expect.stringMatching(/^req_/),
    });
    expect(gone()[0]).not.toHaveProperty("res");

    release();
    await settle();
    expect(gone()).toHaveLength(1);
    expect(completed()).toEqual([]);
  });

  /** A reader scrolling past an image or a video segment: many a minute, and not news. */
  it("writes no 'client gone' line for a download abandoned after the headers went out", async () => {
    const socket = await overSocket("GET /__test/stream HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n");
    await new Promise<void>((resolve) => socket.once("data", () => resolve()));
    socket.destroy();
    // The server notices the hang-up first, with the body still unfinished; then the stream ends.
    await settle();
    held!.end();
    await settle();
    expect(gone()).toEqual([]);
  });
});
