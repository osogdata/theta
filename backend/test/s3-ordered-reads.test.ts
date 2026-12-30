import { createServer } from "node:http";
import { once } from "node:events";
import { buffer } from "node:stream/consumers";
import Fastify from "fastify";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { config, resetConfig } from "../src/config.ts";
import type { UploadRow } from "../src/data/uploads.ts";
import { readStoredFile } from "../src/modules/feedback/attachments.ts";
import { deliverMedia } from "../src/modules/media/serve.ts";
import { resetUploadStore, uploadStore, S3Store } from "../src/modules/uploads/store.ts";
import { tusOffset } from "../src/modules/uploads/tus.ts";

// Real SDK, loopback only. Record the credential scope, never a signature.
const calls: string[] = [];
const key = "default/original/1X/photo.jpg";
const row = { url: `/uploads/${key}`, sha1: "photo", extension: "jpg", contentType: "image/jpeg", originalFilename: "photo.jpg" } as UploadRow;
let codes: Record<string, number[]> = {};
const server = createServer((req, res) => {
  const [, bucket] = req.url!.split("/");
  const id = /Credential=([^/]+)/.exec(req.headers.authorization ?? "")?.[1];
  calls.push(`${req.method} ${bucket} ${id} ${req.headers.range ?? ""}`.trim());
  req.resume();
  const sequence = codes[bucket!] ?? [404];
  const code = sequence.length > 1 ? sequence.shift()! : sequence[0]!;
  if (code === -1) return req.socket.destroy();
  if (code === -2) {
    res.writeHead(200, { "content-length": "100" });
    res.write("cut");
    setTimeout(() => res.destroy(), 30);
    return;
  }
  if (code >= 400) {
    const name = code === 404 ? "NoSuchKey" : code === 416 ? "InvalidRange" : "Failure";
    res.writeHead(code, { "content-type": "application/xml" }).end(`<Error><Code>${name}</Code><Message>${bucket}</Message></Error>`);
    return;
  }
  const body = code === 206 ? "bc" : "abcd";
  if (code === 206) res.setHeader("content-range", "bytes 1-2/4");
  res.writeHead(code, { "content-length": String(body.length), "content-type": "image/jpeg" }).end(body);
});
let endpoint: string;
beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error("No fixture port");
  endpoint = `http://127.0.0.1:${addr.port}`;
});
afterAll(() => { server.closeAllConnections(); server.close(); });
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetConfig();
  resetUploadStore();
  calls.length = 0;
  codes = {};
});

function configure(order = ["aaa", "bbb"]) {
  vi.stubEnv("UPLOADS_DRIVER", "s3");
  vi.stubEnv("MEDIA_PROTECTED_DELIVERY", "stream");
  vi.stubEnv("UPLOADS_PUBLIC_BASE_URL", "https://cdn.example");
  vi.stubEnv("AWS_MAX_ATTEMPTS", "2");
  const fields = {
    ENDPOINT: order.map(() => endpoint), BUCKET: order, REGION: order.map(() => "us-east-1"),
    ACCESS_KEY_ID: order.map((b) => `id-${b}`), SECRET_ACCESS_KEY: order.map((b) => `secret-${b}`),
    FORCE_PATH_STYLE: order.map(() => "true"),
  };
  for (const [field, values] of Object.entries(fields)) vi.stubEnv(`UPLOADS_S3_${field}`, values.join(","));
  resetConfig();
  resetUploadStore();
  calls.length = 0;
  return fields;
}

it("validates every column before scalar defaults and never prints credentials", () => {
  const fields = configure();
  for (const [field, values] of Object.entries(fields)) {
    for (const value of [undefined, values[0], `${values.join(",")},${values[0]}`, `${values[0]},`, `,${values[1]}`]) {
      configure();
      vi.stubEnv(`UPLOADS_S3_${field}`, value);
      expect(config).toThrow(/entries|Invalid S3/);
      expect(config).not.toThrow(/secret-aaa|secret-bbb/);
    }
  }
  configure();
  vi.stubEnv("UPLOADS_S3_FORCE_PATH_STYLE", "1,maybe");
  expect(config).toThrow(/provider 2: UPLOADS_S3_FORCE_PATH_STYLE/);
  configure();
  vi.stubEnv("UPLOADS_S3_ENDPOINT", `${endpoint},ftp://invalid`);
  expect(config).toThrow(/provider 2: UPLOADS_S3_ENDPOINT/);
  configure(["aaa"]);
  vi.stubEnv("UPLOADS_S3_REGION", undefined);
  vi.stubEnv("UPLOADS_S3_FORCE_PATH_STYLE", undefined);
  expect(config()).toMatchObject({ UPLOADS_S3_REGION: "us-east-1", UPLOADS_S3_FORCE_PATH_STYLE: true, s3Fallbacks: [] });
  expect(calls).toEqual([]);
});

it("preserves primary streams, retries, redirects, misses, range errors and writes with empty B", async () => {
  const app = Fastify();
  app.get("/public", (req, reply) => deliverMedia(req, reply, row, null, "public"));
  app.get("/protected", (req, reply) => deliverMedia(req, reply, row, null, "protected"));
  try {
    for (const order of [["aaa"], ["aaa", "bbb"]]) {
      configure(order);
      const store = uploadStore();
      const redirect = await app.inject("/public");
      expect(redirect.statusCode).toBe(302);
      expect(redirect.headers.location).toBe(`https://cdn.example/aaa/${key}`);
      expect(calls).toEqual([]);
      codes = { aaa: [500, 200] };
      expect((await app.inject("/protected")).body).toBe("abcd");
      expect(calls).toEqual(["GET aaa id-aaa", "GET aaa id-aaa"]);
      codes.aaa = [206];
      const range = await app.inject({ url: "/protected", headers: { range: "bytes=1-2" } });
      expect([range.statusCode, range.body, range.headers["content-range"]]).toEqual([206, "bc", "bytes 1-2/4"]);
      codes.aaa = [200];
      expect(await store.exists(key)).toBe(true);
      await store.put(key, Buffer.from("x"), null);
      await store.delete(key);
      expect(calls.some((c) => c.includes("bbb"))).toBe(false);
      codes.aaa = [404];
      expect(await store.get(key)).toBeNull();
      expect(await store.exists(key)).toBe(false);
      codes.aaa = [416, 200];
      await expect(store.get(key, { start: 5, end: 9 })).rejects.toMatchObject({ size: 4 });
      expect(calls.at(-1)).toBe("HEAD aaa id-aaa");
      for (const status of [403, 500]) {
        calls.length = 0;
        codes.aaa = [status];
        await expect(store.get(key)).rejects.toMatchObject({ message: "aaa", $metadata: { httpStatusCode: status } });
        expect(calls.filter((c) => c.includes("aaa"))).toHaveLength(status === 500 ? 2 : 1);
        expect(calls.filter((c) => c.includes("bbb"))).toHaveLength(order.length - 1);
      }
    }
  } finally { await app.close(); }
});

it.each([400, 401, 403, 404, 416, 429, 503])("re-signs each range in order after %i", async (status) => {
  configure(["aaa", "bbb", "ccc"]);
  codes = { aaa: [404], bbb: [status], ccc: [206] };
  const object = await uploadStore().get(key, { start: 1, end: 2 });
  expect(object?.size).toBe(4);
  expect(await buffer(object!.body)).toEqual(Buffer.from("bc"));
  expect(calls).toEqual(["aaa", "bbb", "ccc"].map((b) => `GET ${b} id-${b} bytes=1-2`));
});

it("reads old-only media and exports but never uses a stale object to complete a move or TUS", async () => {
  configure(["aaa", "bbb", "ccc"]);
  codes = { aaa: [404], bbb: [200], ccc: [200] };
  const store = uploadStore();
  expect(await store.exists(key)).toBe(true);
  expect((await readStoredFile({ url: row.url }))?.data.toString()).toBe("abcd");
  for (const path of ["default/optimized/1X/photo_poster.jpg", "exports/1/archive.zip"]) {
    expect((await buffer((await store.get(path))!.body)).toString()).toBe("abcd");
  }
  expect(calls.some((c) => c.includes("ccc"))).toBe(false);
  calls.length = 0;
  await expect(store.move(key, "destination")).rejects.toThrow(/not there/);
  await expect(tusOffset({ ...row, url: "/uploads/default/staging/1X/id" }, "id", 3)).rejects.toThrow();
  expect(calls).toEqual(["GET aaa id-aaa", "GET aaa id-aaa", "HEAD aaa id-aaa"]);
  configure(["bbb", "aaa"]);
  expect(await uploadStore().exists(key)).toBe(true);
  await uploadStore().put(key, Buffer.from("x"), null);
  expect(calls).toEqual(["HEAD bbb id-bbb", "PUT bbb id-bbb"]);
});

it("matches SDK timeouts, retains A after B times out and never tries C on transport failure", async () => {
  configure(["aaa", "bbb", "ccc"]);
  const clients = new Set<Awaited<ReturnType<S3Store["s3"]>>>();
  const original = S3Store.prototype.s3;
  vi.spyOn(S3Store.prototype, "s3").mockImplementation(async function (this: S3Store) {
    const client = await original.call(this);
    clients.add(client);
    return client;
  });
  const store = uploadStore();
  codes = { aaa: [404], bbb: [200], ccc: [200] };
  expect(await store.exists(key)).toBe(true);
  expect(clients.size).toBe(2);
  const [a, b] = [...clients];
  const timeouts = (client: NonNullable<typeof a>) => {
    const handler = client.config.requestHandler as { httpHandlerConfigs(): Record<string, unknown> };
    const { requestTimeout, connectionTimeout, socketTimeout } = handler.httpHandlerConfigs();
    return { requestTimeout, connectionTimeout, socketTimeout };
  };
  expect(timeouts(b!)).toEqual(timeouts(a!));
  expect(await b!.config.maxAttempts()).toBe(1);
  const timeout = Object.assign(new Error("simulated timeout"), { name: "TimeoutError" });
  vi.spyOn(b!.config.requestHandler, "handle").mockRejectedValueOnce(timeout);
  codes.aaa = [403];
  await expect(store.get(key)).rejects.toMatchObject({ $metadata: { httpStatusCode: 403 } });
  expect(clients.size).toBe(2);
});

it("stops on transport failure, abort or a partial stream and preserves A on exhaustion", async () => {
  configure(["aaa", "bbb", "ccc"]);
  const store = uploadStore() as S3Store;
  for (const status of [403, 500, -1]) {
    codes = { aaa: [404], bbb: [status], ccc: [404] };
    calls.length = 0;
    expect(await store.get(key)).toBeNull();
    expect(calls).toHaveLength(status === -1 ? 2 : 3);
  }
  calls.length = 0;
  await expect(store.get(key, null, AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
  expect(calls).toHaveLength(0);
  codes = { aaa: [-2], bbb: [200] };
  await expect(buffer((await store.get(key))!.body)).rejects.toThrow();
  expect(calls).toEqual(["GET aaa id-aaa"]);
});
