import Fastify from "fastify";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { sendObject } from "../src/modules/media/serve.ts";

/**
 * A 304 MUST CLOSE THE OBJECT IT DOES NOT SEND (2026-12-12). The body is an
 * open S3 response holding one of the client's 50 sockets; a 304 that left it
 * unread kept the socket forever, and after fifty of them every media request
 * on the pod queued behind a full pool.
 */
describe("sendObject", () => {
  it("destroys the unsent body on a 304, and streams it otherwise", async () => {
    const bodies: PassThrough[] = [];
    const app = Fastify();
    app.get("/x", (request, reply) => {
      const body = new PassThrough();
      bodies.push(body);
      body.end("bytes");
      return sendObject(
        request,
        reply,
        { size: 5, contentType: "image/png", range: null, body },
        { contentType: "image/png", filename: "x.png", etag: "abc", cacheControl: "no-store" },
      );
    });

    const notModified = await app.inject({ url: "/x", headers: { "if-none-match": '"abc"' } });
    expect(notModified.statusCode).toBe(304);
    expect(bodies[0]!.destroyed).toBe(true);

    const full = await app.inject({ url: "/x" });
    expect(full.statusCode).toBe(200);
    expect(full.body).toBe("bytes");
    await app.close();
  });
});
