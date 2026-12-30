import { createServer } from "node:http";
import { once } from "node:events";
import { buffer } from "node:stream/consumers";
import { spawnSync } from "node:child_process";
import sharp from "sharp";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { resetConfig } from "../src/config.ts";
import type { UploadRow } from "../src/data/uploads.ts";
import { notificationsRepo } from "../src/data/index.ts";
import { deliverMedia } from "../src/modules/media/serve.ts";
import { runDataExportJob } from "../src/modules/notifications/data-export.ts";
import { runAudioWaveJob } from "../src/modules/uploads/audioWave.ts";
import { resetUploadStore } from "../src/modules/uploads/store.ts";
import { buildServer } from "../src/server.ts";
import { admin, closeFactories, uniq } from "./factories.ts";
import { as, createSignedInUser, signIn } from "./auth-helpers.ts";
import { installMailOutbox, restoreMailOutbox } from "./mail-helpers.ts";

// Model the writer and the old bucket separately, including actual object bytes.
const objects = new Map<string, Buffer>();
const calls: string[] = [];
const key = "default/original/1X/photo.jpg";
const row = { url: `/uploads/${key}`, sha1: "photo", extension: "jpg", contentType: "image/jpeg", originalFilename: "photo.jpg" } as UploadRow;
const server = createServer((req, res) => {
  const path = req.url!.split("?")[0]!;
  calls.push(`${req.method} ${path}`);
  if (req.method === "PUT") {
    void buffer(req).then((body) => {
      objects.set(path, body);
      res.writeHead(200, { etag: '"fixture"' }).end();
    });
    return;
  }
  const value = objects.get(path);
  if (!value) return res.writeHead(404).end("<Error><Code>NoSuchKey</Code></Error>");
  res.writeHead(200, { "content-length": value.length }).end(value);
});
let app: Awaited<ReturnType<typeof buildServer>>;
beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error("No fixture port");
  const endpoint = `http://127.0.0.1:${addr.port}`;
  vi.stubEnv("UPLOADS_DRIVER", "s3");
  vi.stubEnv("MEDIA_PROTECTED_DELIVERY", "stream");
  vi.stubEnv("UPLOADS_S3_ENDPOINT", `${endpoint},${endpoint}`);
  vi.stubEnv("UPLOADS_S3_BUCKET", "aaa,bbb");
  vi.stubEnv("UPLOADS_S3_REGION", "us-east-1,us-east-1");
  vi.stubEnv("UPLOADS_S3_ACCESS_KEY_ID", "id-a,id-b");
  vi.stubEnv("UPLOADS_S3_SECRET_ACCESS_KEY", "secret-a,secret-b");
  vi.stubEnv("UPLOADS_S3_FORCE_PATH_STYLE", "1,1");
  resetConfig();
  resetUploadStore();
  app = await buildServer();
  app.get("/test-poster", (req, reply) => deliverMedia(req, reply, { ...row, extension: "mp4" }, "poster", "protected"));
  app.get("/test-thumbnail", (req, reply) => deliverMedia(req, reply, row, 96, "protected"));
  await app.ready();
  installMailOutbox();
});
afterAll(async () => {
  restoreMailOutbox();
  await app?.close();
  server.closeAllConnections();
  server.close();
  vi.unstubAllEnvs();
  resetConfig();
  resetUploadStore();
  await notificationsRepo.closeSystemData();
  await closeFactories();
});

it("renders a missing thumbnail from an old-only original and streams a protected poster", async () => {
  const image = await sharp({ create: { width: 256, height: 128, channels: 3, background: "red" } }).jpeg().toBuffer();
  objects.set(`/bbb/${key}`, image);
  objects.set("/bbb/default/optimized/1X/photo_poster.jpg", image);
  const poster = await app.inject("/test-poster");
  expect(poster.rawPayload.equals(image)).toBe(true);
  const thumbnail = await app.inject("/test-thumbnail");
  expect(thumbnail.statusCode).toBe(200);
  expect((await sharp(thumbnail.rawPayload).metadata()).width).toBe(96);
  expect(objects.has("/aaa/default/optimized/1X/photo_96.jpg")).toBe(true);
});

it.skipIf(spawnSync("ffmpeg", ["-version"]).status !== 0)("measures an old-only recording", async () => {
  const user = await createSignedInUser();
  const wav = spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=duration=2", "-f", "wav", "pipe:1"]);
  expect(wav.status).toBe(0);
  objects.set("/bbb/default/original/1X/clip.wav", wav.stdout);
  await admin`INSERT INTO uploads (user_id, sha1, original_filename, url, extension, content_type, filesize)
    VALUES (${user.id}, 'clip', 'clip.wav', '/uploads/default/original/1X/clip.wav', 'wav', 'audio/wav', ${wav.stdout.length})`;
  expect((await runAudioWaveJob()).measured).toBe(1);
});

it("exports an old-only file, denies a stranger before storage and downloads an old-only ZIP", async () => {
  const user = await createSignedInUser();
  const owner = await signIn(app, user.email);
  const other = await signIn(app, (await createSignedInUser()).email);
  objects.set(`/bbb/${key}`, Buffer.from("photo"));
  await admin`INSERT INTO uploads (user_id, sha1, original_filename, url, extension, content_type, filesize)
    VALUES (${user.id}, 'photo', 'photo.jpg', ${row.url}, 'jpg', 'image/jpeg', 5)`;
  const ask = await as(app, owner, { method: "POST", url: "/api/v1/me/data-exports", headers: { "idempotency-key": uniq("idem-key") } });
  const exportId = ask.json().data.id;
  calls.length = 0;
  expect(await runDataExportJob({ exportId })).toEqual({ status: "ready" });
  expect(calls).toContain(`GET /bbb/${key}`);
  const zip = [...objects.keys()].find((path) => path.startsWith("/aaa/exports/"))!;
  const bytes = objects.get(zip)!;
  expect(bytes.subarray(0, 2).toString()).toBe("PK");
  objects.set(zip.replace("/aaa/", "/bbb/"), bytes);
  objects.delete(zip);
  calls.length = 0;
  const url = `/api/v1/me/data-exports/${exportId}/download`;
  expect((await as(app, other, { method: "GET", url })).statusCode).toBe(404);
  expect(calls).toEqual([]);
  const download = await as(app, owner, { method: "GET", url });
  expect(download.statusCode).toBe(200);
  expect(download.rawPayload.equals(bytes)).toBe(true);
  expect(calls).toEqual([`GET ${zip}`, `GET ${zip.replace("/aaa/", "/bbb/")}`]);
});
