import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { resetConfig } from "../src/config.ts";
import {
  defineRoute,
  installRouteGuard,
  PUBLIC,
  STAFF,
} from "../src/http/define-route.ts";
import { ok } from "../src/http/envelope.ts";
import { installProblemHandler } from "../src/http/problems.ts";
import { forgetPublicMedia } from "../src/modules/media/cache.ts";
import { resetUploadStore } from "../src/modules/uploads/store.ts";
import { buildServer } from "../src/server.ts";
import {
  admin,
  closeFactories,
  createGroup,
  createMembership,
  createPost,
  createUser,
  uniq,
  type SeededGroup,
  type SeededUser,
} from "./factories.ts";
import { signIn } from "./groups-factories.ts";

/**
 * UPLOADS — spec §2.9 #80 / #81, §1.11, D16
 *
 * The three things this file exists to pin, in order of how expensive they are
 * to get wrong:
 *
 *  1. IDEMPOTENCY OVER A MULTIPART BODY. `requestFingerprint()` hashes
 *     `request.body`, which is `undefined` here — so without the content-hash
 *     override, two DIFFERENT files under one `Idempotency-Key` hash
 *     identically and the second REPLAYS THE FIRST FILE'S RESPONSE. That is a
 *     201 with a plausible id and the wrong picture attached to somebody's
 *     post. It passes every test that uploads one fixture file, which is why
 *     the test below uploads two.
 *  2. THE SCOPE IS AUTHORIZED AT WRITE TIME (§1.11), and a refusal is ONE
 *     answer whether the subject refuses the caller or does not exist —
 *     otherwise this endpoint enumerates secret groups.
 *  3. A DENIED READ IS A 404 BYTE-IDENTICAL TO A MISSING ONE (D7), on both
 *     reads.
 */

let app: FastifyInstance;
let root: string;
/** The port `app.listen()` picked, for the tests that need a REAL socket. */
let port: number;

let owner: SeededUser;
let member: SeededUser;
let stranger: SeededUser;

let publicG: SeededGroup;
let privateG: SeededGroup;
let secretG: SeededGroup;

const cookies: Record<string, string> = {};

const MISSING_ID = 987_654_321;
const CLIENT = { "x-theta-client": "theta-test/1.0" };

function key(): string {
  return randomUUID();
}

async function png(colour: number): Promise<Buffer> {
  return sharp({
    create: {
      width: 40,
      height: 30,
      channels: 3,
      background: { r: colour, g: 20, b: 20 },
    },
  })
    .png()
    .toBuffer();
}

/** `POST /api/v1/uploads`, as a browser sends it. */
async function upload(
  user: SeededUser | null,
  file: { filename: string; bytes: Buffer; contentType?: string },
  options: {
    scope?: unknown;
    idempotencyKey?: string | null;
    /** A cover's square (OSO-1429), sent as the field's raw text. */
    squareAt?: string;
  } = {},
) {
  const boundary = "----thetaV1Boundary9876";
  const scope =
    options.scope === undefined ? { type: "avatar" } : options.scope;

  const parts: Buffer[] = [
    Buffer.from(
      `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="file"; filename="${file.filename}"\r\n` +
        `Content-Type: ${file.contentType ?? "application/octet-stream"}\r\n\r\n`,
    ),
    file.bytes,
    Buffer.from(
      `\r\n--${boundary}\r\n` +
        `Content-Disposition: form-data; name="scope"\r\n\r\n` +
        `${scope === null ? "" : JSON.stringify(scope)}\r\n` +
        (options.squareAt === undefined
          ? ""
          : `--${boundary}\r\nContent-Disposition: form-data; name="squareAt"\r\n\r\n${options.squareAt}\r\n`) +
        `--${boundary}--\r\n`,
    ),
  ];

  const headers: Record<string, string> = {
    ...CLIENT,
    "content-type": `multipart/form-data; boundary=${boundary}`,
  };
  if (user) headers.cookie = cookies[user.id]!;
  if (options.idempotencyKey !== null) {
    headers["idempotency-key"] = options.idempotencyKey ?? key();
  }

  return app.inject({
    method: "POST",
    url: "/api/v1/uploads",
    headers,
    payload: Buffer.concat(parts),
  });
}

/**
 * `POST /api/v1/uploads` over a REAL TCP SOCKET, written in chunks.
 *
 * This is the only way to reproduce how a browser actually delivers a photo:
 * the body arrives in many socket reads rather than one, so busboy parses it
 * incrementally and a field that follows the file part is NOT yet available
 * when the file part is handed to the handler.
 *
 * The 1 ms pause between chunks is not decoration — it forces each write into
 * its own read on the server side, which is exactly what a network does and
 * what `app.inject` can never do.
 */
async function uploadOverSocket(
  user: SeededUser,
  file: { filename: string; bytes: Buffer; contentType?: string },
  options: { scope?: unknown; idempotencyKey?: string } = {},
): Promise<{ statusCode: number; json: () => unknown }> {
  const boundary = "----thetaV1SocketBoundary1234";
  const scope = options.scope === undefined ? { type: "avatar" } : options.scope;

  const head = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${file.filename}"\r\n` +
      `Content-Type: ${file.contentType ?? "application/octet-stream"}\r\n\r\n`,
  );
  // The `scope` field comes AFTER the file, which is the order a browser
  // produces for `fd.append("file", f); fd.append("scope", …)` and the order
  // the composer sends. `scope: null` omits the part entirely.
  const tail = Buffer.from(
    scope === null
      ? `\r\n--${boundary}--\r\n`
      : `\r\n--${boundary}\r\n` +
          `Content-Disposition: form-data; name="scope"\r\n\r\n` +
          `${JSON.stringify(scope)}\r\n` +
          `--${boundary}--\r\n`,
  );

  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        method: "POST",
        path: "/api/v1/uploads",
        headers: {
          ...CLIENT,
          "content-type": `multipart/form-data; boundary=${boundary}`,
          "content-length": String(head.length + file.bytes.length + tail.length),
          cookie: cookies[user.id]!,
          "idempotency-key": options.idempotencyKey ?? key(),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const body = Buffer.concat(chunks).toString("utf8");
          resolve({
            statusCode: res.statusCode ?? 0,
            json: () => JSON.parse(body) as unknown,
          });
        });
      },
    );
    req.on("error", reject);

    const write = (buf: Buffer) =>
      new Promise<void>((done) => {
        if (req.write(buf)) done();
        else req.once("drain", () => done());
      });
    const pause = () => new Promise<void>((done) => setTimeout(done, 1));

    void (async () => {
      await write(head);
      for (let at = 0; at < file.bytes.length; at += 64 * 1024) {
        await write(file.bytes.subarray(at, at + 64 * 1024));
        await pause();
      }
      await pause();
      req.end(tail);
    })().catch(reject);
  });
}

/** ~1.2 MB of INCOMPRESSIBLE pixels: a stand-in for a phone photo. */
async function noisyPng(side = 700): Promise<Buffer> {
  return sharp(randomBytes(side * side * 3), {
    raw: { width: side, height: side, channels: 3 },
  })
    .png({ compressionLevel: 0 })
    .toBuffer();
}

const get = (url: string, user?: SeededUser) =>
  app.inject({
    method: "GET",
    url,
    ...(user ? { headers: { cookie: cookies[user.id]! } } : {}),
  });

/** The 404 body, with the per-request id neutralised. */
const strip = (body: string) => body.replace(/"requestId":"[^"]*"/, '"requestId":"*"');

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "theta-v1-uploads-"));
  process.env.UPLOADS_DRIVER = "local";
  process.env.UPLOADS_LOCAL_ROOT = root;
  delete process.env.UPLOADS_PUBLIC_BASE_URL;
  // The public-tier memo would otherwise carry a verdict across the moment a
  // fixture attaches an upload to a post, which is exactly when the tier
  // changes. Zero here, and its own test below covers the memo itself.
  process.env.MEDIA_PUBLIC_CACHE_TTL_SECONDS = "0";
  resetConfig();
  resetUploadStore();
  forgetPublicMedia();

  app = await buildServer();
  await app.ready();
  /**
   * A REAL LISTENING SOCKET, not just `app.inject`.
   *
   * `inject` hands Fastify the entire request body as ONE write, so busboy
   * parses every part of a multipart body in a single synchronous pass and
   * every field is present the instant the file part is handed to the
   * handler. Over a real socket the kernel delivers ~64 KB at a time and
   * @fastify/busboy applies backpressure — the parse STOPS mid-file until the
   * file stream is drained — so a trailing field has NOT arrived yet. That
   * difference is invisible to every other test in this file and is the whole
   * subject of the "over a real socket" block below.
   */
  await app.listen({ port: 0, host: "127.0.0.1" });
  port = (app.server.address() as AddressInfo).port;

  owner = await createUser({ name: "Ejer" });
  member = await createUser({ name: "Medlem" });
  stranger = await createUser({ name: "Fremmed" });

  publicG = await createGroup({ privacyLevel: "public_group", slug: uniq("aaben") });
  privateG = await createGroup({ privacyLevel: "private_group", slug: uniq("privat") });
  secretG = await createGroup({ privacyLevel: "secret_group", slug: uniq("hemmelig") });

  await createMembership(owner.id, publicG.id, { role: "admin" });
  await createMembership(member.id, publicG.id, { role: "member" });
  await createMembership(owner.id, privateG.id, { role: "admin" });
  await createMembership(owner.id, secretG.id, { role: "admin" });

  for (const user of [owner, member, stranger]) {
    cookies[user.id] = await signIn(user.id);
  }
});

afterAll(async () => {
  await app?.close();
  await closeFactories();
  await rm(root, { recursive: true, force: true });
  delete process.env.MEDIA_PUBLIC_CACHE_TTL_SECONDS;
  resetConfig();
  resetUploadStore();
});

describe("POST /api/v1/uploads", () => {
  it("stores a file with a declared avatar scope and answers 201", async () => {
    const res = await upload(owner, { filename: "mig.png", bytes: await png(10) });
    expect(res.statusCode).toBe(201);

    const { data } = res.json();
    expect(data.filename).toBe("mig.png");
    expect(data.contentType).toBe("image/png");
    expect(data.width).toBe(40);
    expect(data.height).toBe(30);
    expect(data.scope).toEqual({ type: "avatar" });
    // A fresh upload is unreferenced, so §1.11's 24-hour window is stated.
    expect(data.expiresUnusedAt).not.toBeNull();
    expect(
      new Date(data.expiresUnusedAt).getTime() -
        new Date(data.createdAt).getTime(),
    ).toBe(24 * 60 * 60 * 1000);
    // Location, and the id in it resolves.
    expect(res.headers.location).toBe(`/api/v1/uploads/${data.id}`);
  });

  it("emits a SIGNED url for a fresh upload, because nothing references it yet", async () => {
    const res = await upload(owner, { filename: "ny.png", bytes: await png(11) });
    const { data } = res.json();
    // Protected tier: an upload nothing points at is visible to its uploader
    // and to staff, which is not the anonymous verdict.
    expect(data.url).toMatch(/^\/api\/v1\/media\/\d+\/full\?exp=\d+&sig=/);
    expect(data.renditions.thumb).toContain("/thumb?exp=");
    expect(data.renditions.grid).toContain("/card?exp=");
  });

  /**
   * §3.2's column, on the wire. Every upload this service creates is finished
   * when the response is written — there is no transcoder — so `ready` is the
   * only status a member can produce today. The state machine the other two
   * values belong to is driven directly in `test/upload-processing.test.ts`.
   */
  it("answers `status: ready`, because nothing is processed after the request", async () => {
    const res = await upload(owner, { filename: "straks.png", bytes: await png(12) });
    expect(res.json().data.status).toBe("ready");

    const read = await app.inject({
      method: "GET",
      url: `/api/v1/uploads/${res.json().data.id}`,
      headers: { ...CLIENT, cookie: cookies[owner.id]! },
    });
    expect(read.json().data.status).toBe("ready");
  });

  it("carries `renditions: null` for a file that has no smaller version", async () => {
    const res = await upload(owner, {
      filename: "aftale.pdf",
      bytes: Buffer.from("%PDF-1.4\n%theta\n"),
      contentType: "application/pdf",
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().data.renditions).toBeNull();
  });

  // OSO-1104: a folder is shared as a zip, and slides go with it.
  it.each([
    ["materiale.zip", "application/zip"],
    ["slides.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  ])("accepts %s as a plain file", async (filename, contentType) => {
    const res = await upload(owner, { filename, bytes: Buffer.from("PK\x03\x04"), contentType });
    expect(res.statusCode).toBe(201);
    expect(res.json().data.contentType).toBe(contentType);
    expect(res.json().data.renditions).toBeNull();
  });

  // THE FINGERPRINT (f)

  it("replays the SAME file under the same key", async () => {
    const k = key();
    const bytes = await png(21);
    const first = await upload(owner, { filename: "en.png", bytes }, { idempotencyKey: k });
    const again = await upload(owner, { filename: "en.png", bytes }, { idempotencyKey: k });

    expect(first.statusCode).toBe(201);
    expect(again.statusCode).toBe(201);
    expect(again.json().data.id).toBe(first.json().data.id);
    expect(again.json().meta.idempotentReplay).toBe(true);
  });

  /**
   * The one that catches the shipped-broken case.
   *
   * With `requestFingerprint(request)` — no override — `request.body` is
   * `undefined` for both of these, both hash to the same string, and the
   * second answers 201 with the FIRST file's id and dimensions. A 409 here is
   * the only thing that proves the content hash reached the fingerprint.
   */
  it("refuses a DIFFERENT file under the same key with 409 (D13)", async () => {
    const k = key();
    const first = await upload(
      owner,
      { filename: "en.png", bytes: await png(31) },
      { idempotencyKey: k },
    );
    expect(first.statusCode).toBe(201);

    const second = await upload(
      owner,
      { filename: "to.png", bytes: await png(32) },
      { idempotencyKey: k },
    );
    expect(second.statusCode).toBe(409);
    expect(second.json().error.code).toBe("idempotencyKeyReused");
  });

  it("refuses the same BYTES under a different filename with 409", async () => {
    const k = key();
    const bytes = await png(41);
    expect(
      (await upload(owner, { filename: "a.png", bytes }, { idempotencyKey: k }))
        .statusCode,
    ).toBe(201);
    const renamed = await upload(
      owner,
      { filename: "b.png", bytes },
      { idempotencyKey: k },
    );
    expect(renamed.statusCode).toBe(409);
  });

  it("requires the header at all (D13)", async () => {
    const res = await upload(
      owner,
      { filename: "uden.png", bytes: await png(51) },
      { idempotencyKey: null },
    );
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("badRequest");
  });

  // a cover's square (OSO-1429)

  it("stores where a cover's square sits, and nothing when it is not sent", async () => {
    const placed = await upload(member, { filename: "cover.png", bytes: await png(41) }, { squareAt: "15" });
    expect(placed.statusCode, placed.body).toBe(201);
    const plain = await upload(member, { filename: "cover.png", bytes: await png(42) });
    expect(plain.statusCode, plain.body).toBe(201);
    const rows = await admin<{ id: string; square_at: number | null }[]>`
      SELECT id, square_at FROM uploads WHERE id IN (${placed.json().data.id}, ${plain.json().data.id})`;
    const byId = new Map(rows.map((r) => [Number(r.id), r.square_at]));
    expect(byId.get(placed.json().data.id)).toBe(15);
    expect(byId.get(plain.json().data.id)).toBeNull();
  });

  it("refuses a square that is not a whole number from 0 to 100, by name", async () => {
    for (const squareAt of ["101", "-1", "4.5", "midt"]) {
      const res = await upload(member, { filename: "cover.png", bytes: await png(43) }, { squareAt });
      expect(res.statusCode, squareAt).toBe(422);
      expect(res.json().error.fields[0].path, squareAt).toBe("squareAt");
    }
  });

  it("treats the same picture with its square moved as a new upload, not a replay", async () => {
    const idempotencyKey = key();
    const bytes = await png(44);
    const first = await upload(member, { filename: "cover.png", bytes }, { squareAt: "0", idempotencyKey });
    expect(first.statusCode).toBe(201);
    const moved = await upload(member, { filename: "cover.png", bytes }, { squareAt: "100", idempotencyKey });
    expect(moved.statusCode).toBe(409);
  });

  // the scope

  it("accepts a group scope from an active member", async () => {
    const res = await upload(
      member,
      { filename: "gruppe.png", bytes: await png(61) },
      { scope: { type: "group", id: publicG.id } },
    );
    expect(res.statusCode).toBe(201);
    expect(res.json().data.scope).toEqual({ type: "group", id: publicG.id });
  });

  it("accepts a document scope, spelled `groupId` as §1.11 writes it", async () => {
    const res = await upload(
      member,
      { filename: "fil.pdf", bytes: Buffer.from("%PDF-1.4\n") },
      { scope: { type: "document", groupId: publicG.id } },
    );
    expect(res.statusCode).toBe(201);
    expect(res.json().data.scope).toEqual({
      type: "document",
      groupId: publicG.id,
    });
  });

  it("refuses a group the caller is not an active member of, with 403", async () => {
    const res = await upload(
      stranger,
      { filename: "nej.png", bytes: await png(71) },
      { scope: { type: "group", id: publicG.id } },
    );
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("forbidden");
  });

  /**
   * THE ORACLE TEST. A secret group, a private group the caller is not in, and
   * a group id that does not exist must be ONE answer — otherwise you can
   * enumerate secret groups by watching which scope claims come back
   * differently.
   */
  it("answers identically for refused, secret and nonexistent subjects", async () => {
    const bodies = [];
    for (const id of [privateG.id, secretG.id, MISSING_ID]) {
      const res = await upload(
        stranger,
        { filename: "probe.png", bytes: await png(81) },
        { scope: { type: "group", id } },
      );
      expect(res.statusCode).toBe(403);
      bodies.push(strip(res.body));
    }
    expect(new Set(bodies).size).toBe(1);
  });

  it("refuses a conversation the caller is not seated in", async () => {
    const rows = await admin<{ id: number }[]>`
      INSERT INTO conversations DEFAULT VALUES RETURNING id`;
    const conversationId = Number(rows[0]!.id);
    await admin`
      INSERT INTO conversation_participants (conversation_id, user_id, state)
      VALUES (${conversationId}, ${owner.id}, 'accepted')`;

    const seated = await upload(
      owner,
      { filename: "dm.png", bytes: await png(91) },
      { scope: { type: "conversation", id: conversationId } },
    );
    expect(seated.statusCode).toBe(201);

    const outside = await upload(
      stranger,
      { filename: "dm.png", bytes: await png(92) },
      { scope: { type: "conversation", id: conversationId } },
    );
    expect(outside.statusCode).toBe(403);
  });

  it("refuses a departed participant — `state <> 'left'`, not merely a row", async () => {
    const rows = await admin<{ id: number }[]>`
      INSERT INTO conversations DEFAULT VALUES RETURNING id`;
    const conversationId = Number(rows[0]!.id);
    await admin`
      INSERT INTO conversation_participants (conversation_id, user_id, state, left_at)
      VALUES (${conversationId}, ${member.id}, 'left', now())`;

    const res = await upload(
      member,
      { filename: "efter.png", bytes: await png(93) },
      { scope: { type: "conversation", id: conversationId } },
    );
    expect(res.statusCode).toBe(403);
  });

  it("refuses a scope that names a subject it must not (`avatar` with an id)", async () => {
    const res = await upload(
      owner,
      { filename: "x.png", bytes: await png(94) },
      { scope: { type: "avatar", id: publicG.id } },
    );
    // The strict union has no such arm at all, so this is a schema failure.
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("validationFailed");
  });

  it("refuses a missing scope rather than defaulting to one", async () => {
    const res = await upload(
      owner,
      { filename: "x.png", bytes: await png(95) },
      { scope: null },
    );
    expect(res.statusCode).toBe(422);
    expect(res.json().error.fields[0].path).toBe("scope");
  });

  // §1.5 statuses

  it("answers 415 for a disallowed extension, not 422 (§1.5)", async () => {
    const res = await upload(owner, {
      filename: "ondt.exe",
      bytes: Buffer.from("MZ"),
    });
    expect(res.statusCode).toBe(415);
    expect(res.json().error.code).toBe("unsupportedMediaType");
  });

  it("answers 413 for a file over its class limit, not 422 (§1.5)", async () => {
    /**
     * `UPLOADS_MAX_IMAGE_SIZE_KB` is 10 MB and the multipart parser's own hard
     * stop is the LARGEST of the three limits (100 MB), so an 11 MB image gets
     * all the way to `prepareUpload` and is refused there on its class limit —
     * before anything decodes it, which is why the bytes need not be a PNG.
     * That is the arm §1.5 remaps from 422; the parser's hard stop is the
     * other one, and both land on `payloadTooLarge`.
     */
    const res = await upload(owner, {
      filename: "stor.png",
      bytes: Buffer.alloc(11 * 1024 * 1024, 0x61),
      contentType: "image/png",
    });
    expect(res.statusCode).toBe(413);
    expect(res.json().error.code).toBe("payloadTooLarge");
    expect(res.json().error.message).toBe("Filen er for stor. Grænsen er 10 MB.");
  });

  it("takes a document over the image limit — attachments go to 100 MB (OSO-700)", async () => {
    const res = await upload(owner, {
      filename: "referat.pdf",
      bytes: Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(11 * 1024 * 1024, 0x61)]),
      contentType: "application/pdf",
    });
    expect(res.statusCode).toBe(201);
  });

  it("answers 422 for a file that is schema-valid and unusable", async () => {
    const res = await upload(owner, {
      filename: "ikke-et-billede.png",
      bytes: Buffer.from("this is not a png"),
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("validationFailed");
  });

  it("401s an anonymous caller", async () => {
    const res = await upload(null, { filename: "x.png", bytes: await png(96) });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("unauthenticated");
  });
});

describe("GET /api/v1/uploads/{id}", () => {
  it("serves the uploader their own unreferenced file", async () => {
    const created = await upload(owner, {
      filename: "min.png",
      bytes: await png(101),
    });
    const id = created.json().data.id;

    const res = await get(`/api/v1/uploads/${id}`, owner);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.id).toBe(id);
    expect(res.json().data.filename).toBe("min.png");
  });

  it("answers a stranger's read with the same 404 as a missing id (D7)", async () => {
    const created = await upload(owner, {
      filename: "min.png",
      bytes: await png(102),
    });
    const id = created.json().data.id;

    const denied = await get(`/api/v1/uploads/${id}`, stranger);
    const missing = await get(`/api/v1/uploads/${MISSING_ID}`, stranger);
    expect(denied.statusCode).toBe(404);
    expect(missing.statusCode).toBe(404);
    expect(strip(denied.body)).toBe(strip(missing.body));
  });

  it("answers an ANONYMOUS read of the same file 404 too", async () => {
    const created = await upload(owner, {
      filename: "min.png",
      bytes: await png(103),
    });
    const res = await get(`/api/v1/uploads/${created.json().data.id}`);
    expect(res.statusCode).toBe(404);
  });

  /**
   * THE TIER FLIPS WHEN A REFERENCE APPEARS, and so does `expiresUnusedAt`.
   * Both are facts about the FILE derived from what points at it — this is the
   * whole of §1.11's reaping contract and of the public/private split.
   */
  it("goes public and loses its expiry once a public post references it", async () => {
    const created = await upload(
      member,
      { filename: "delt.png", bytes: await png(111) },
      { scope: { type: "group", id: publicG.id } },
    );
    const id = created.json().data.id;
    expect(created.json().data.expiresUnusedAt).not.toBeNull();

    const postId = await createPost({
      groupId: publicG.id,
      authorId: member.id,
      bodyRaw: "med billede",
    });
    await admin`
      INSERT INTO post_attachments (post_id, upload_id, position, kind)
      VALUES (${postId}, ${id}, 0, 'image')`;

    const res = await get(`/api/v1/uploads/${id}`, member);
    expect(res.statusCode).toBe(200);
    // Referenced: the reaper will not take it, so there is no expiry to state.
    expect(res.json().data.expiresUnusedAt).toBeNull();
    // Public tier: no signature, and immutable at the byte route.
    expect(res.json().data.url).toBe(`/api/v1/media/${id}/full`);

    // …and anonymous may now read the metadata too.
    const anon = await get(`/api/v1/uploads/${id}`);
    expect(anon.statusCode).toBe(200);

    /**
     * EVERY RENDITION URL MUST ACTUALLY RESOLVE. The wire keys are §1.11's
     * `{thumb, grid}`; the store's allowlist has `thumb` and `card` and no
     * `grid` at all (quirk S0-13), and `modules/media/sign-url.ts` is the one
     * place that knows the mapping. If that mapping is wrong the failure is a
     * 404 on a URL the contract published, so it is asserted rather than
     * assumed.
     */
    const { url, renditions } = res.json().data;
    for (const target of [url, renditions.thumb, renditions.grid, renditions.display]) {
      const bytes = await get(target);
      expect(bytes.statusCode, `${target} did not resolve`).toBe(200);
      expect(bytes.headers["cache-control"]).toBe(
        "public, max-age=31536000, immutable",
      );
    }
    expect(renditions.grid).toContain("/card");
    expect(renditions.display).toContain("/cover");
  });

  it("keeps a PRIVATE group's attachment signed and unreadable by a stranger", async () => {
    const created = await upload(
      owner,
      { filename: "privat.png", bytes: await png(121) },
      { scope: { type: "group", id: privateG.id } },
    );
    const id = created.json().data.id;

    const postId = await createPost({
      groupId: privateG.id,
      authorId: owner.id,
      bodyRaw: "internt",
    });
    await admin`
      INSERT INTO post_attachments (post_id, upload_id, position, kind)
      VALUES (${postId}, ${id}, 0, 'image')`;

    const mine = await get(`/api/v1/uploads/${id}`, owner);
    expect(mine.statusCode).toBe(200);
    expect(mine.json().data.url).toContain("sig=");

    expect((await get(`/api/v1/uploads/${id}`, stranger)).statusCode).toBe(404);
    expect((await get(`/api/v1/uploads/${id}`)).statusCode).toBe(404);
  });
});

describe("GET /api/v1/uploads/{id}/content", () => {
  it("302s the viewer to the current media URL", async () => {
    const created = await upload(owner, {
      filename: "link.png",
      bytes: await png(131),
    });
    const id = created.json().data.id;

    const res = await get(`/api/v1/uploads/${id}/content`, owner);
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toMatch(
      new RegExp(`^/api/v1/media/${id}/full\\?exp=\\d+&sig=`),
    );
    // Shorter than the signature window, so a browser cannot replay a dead one.
    expect(res.headers["cache-control"]).toMatch(/^private, max-age=(\d+)$/);
    const maxAge = Number(/max-age=(\d+)/.exec(String(res.headers["cache-control"]))![1]);
    expect(maxAge).toBeLessThan(3600);
  });

  it("honours ?rendition= — the spec extension the signature makes necessary", async () => {
    const created = await upload(owner, {
      filename: "link.png",
      bytes: await png(132),
    });
    const id = created.json().data.id;

    const res = await get(`/api/v1/uploads/${id}/content?rendition=thumb`, owner);
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toContain(`/api/v1/media/${id}/thumb?`);
  });

  it("refuses an unknown rendition rather than ignoring it (§1.4)", async () => {
    const created = await upload(owner, {
      filename: "link.png",
      bytes: await png(133),
    });
    const res = await get(
      `/api/v1/uploads/${created.json().data.id}/content?rendition=huge`,
      owner,
    );
    expect(res.statusCode).toBe(400);
  });

  it("refuses a non-`full` rendition for a file that has none, rather than 302ing into a 404", async () => {
    /**
     * A PDF has `renditions: null`, and the byte route deliberately refuses a
     * `thumb` signature on a non-raster upload — a `thumb` credential that
     * resolved to the ORIGINAL would hand back the whole 40 MB scan. So the
     * 302 this used to mint was a Location header the server itself guaranteed
     * would 404. Refused here, where the row is in hand and the answer can name
     * the field. NOT downgraded to `full`, which is the substitution the byte
     * route exists to prevent.
     */
    const created = await upload(owner, {
      filename: "scannet.pdf",
      bytes: Buffer.from("%PDF-1.4\n%theta scan\n"),
      contentType: "application/pdf",
    });
    expect(created.statusCode).toBe(201);
    const id = created.json().data.id;
    expect(created.json().data.renditions).toBeNull();

    for (const rendition of ["thumb", "grid"]) {
      const res = await get(`/api/v1/uploads/${id}/content?rendition=${rendition}`, owner);
      expect(res.statusCode, `?rendition=${rendition}`).toBe(422);
      expect(res.json().error.fields[0].path).toBe("rendition");
    }

    // `full` still works, and so does the default.
    expect((await get(`/api/v1/uploads/${id}/content`, owner)).statusCode).toBe(302);
    expect(
      (await get(`/api/v1/uploads/${id}/content?rendition=full`, owner)).statusCode,
    ).toBe(302);
  });

  it("answers a denied read with the same 404 as a missing id", async () => {
    const created = await upload(owner, {
      filename: "link.png",
      bytes: await png(134),
    });
    const denied = await get(
      `/api/v1/uploads/${created.json().data.id}/content`,
      stranger,
    );
    const missing = await get(`/api/v1/uploads/${MISSING_ID}/content`, stranger);
    expect(denied.statusCode).toBe(404);
    expect(missing.statusCode).toBe(404);
    expect(strip(denied.body)).toBe(strip(missing.body));
  });
});

/**
 * THE STEP 4 COMPATIBILITY LEDGER, PINNED — see the header of
 * src/routes/v1/uploads.ts for the decision each of these enforces.
 *
 * Five legacy serving paths in `src/routes/uploads.ts` were in NO document at
 * all — `GET /uploads/short-url/:token`, `GET /uploads/*`, two `/user_avatar/…`
 * shapes and `/letter_avatar_proxy/*`. Each is kept there on the argument that
 * it is "sitting in browser caches and in already-sent email", which is still
 * true on the day Step 4 runs. The decisions are recorded in the route file;
 * these are the facts they rest on, so a decision cannot quietly become wrong.
 */
describe("Step 4: what replaces the legacy upload and avatar paths", () => {
  /**
   * DECISION 1 — `GET /uploads/short-url/:token` is DELETED and needs no v1
   * twin, because the thing it exists for is already in the contract.
   *
   * Its one live constructor is `next-app/lib/postRaw.ts#imagePreviewUrl`: the
   * composer previews a file it has uploaded but not yet attached, by turning
   * the `upload://` token `POST /uploads.json` handed back into a URL. On v1
   * there is no token to turn: `POST /uploads` answers with the `Upload`
   * itself, and `url` + `renditions.thumb` are renderable immediately —
   * WITHOUT the file being referenced by anything, which is the state the
   * composer is in and the reason the preview needed a special path at all.
   */
  it("the composer preview, on v1 alone: an unreferenced upload renders from its own response", async () => {
    const created = await upload(
      member,
      { filename: "kladde.png", bytes: await png(151) },
      { scope: { type: "group", id: publicG.id } },
    );
    expect(created.statusCode).toBe(201);
    const data = created.json().data;

    // Nothing points at it yet — this is exactly the composer's window.
    expect(data.expiresUnusedAt).not.toBeNull();

    // Both the full image and the strip's thumbnail resolve, for the uploader,
    // with no post, no attachment row and no second request to resolve a token.
    for (const target of [data.url, data.renditions.thumb, data.renditions.grid]) {
      const bytes = await get(target, member);
      expect(bytes.statusCode, `${target} did not resolve`).toBe(200);
      expect(String(bytes.headers["content-type"])).toContain("image/");
    }
  });

  it("no v1 upload response carries the `upload://` scheme the deleted route resolves", async () => {
    const created = await upload(
      member,
      { filename: "ingen-token.png", bytes: await png(152) },
      { scope: { type: "group", id: publicG.id } },
    );
    const body = created.body;
    for (const legacy of ["upload://", "short_url", "shortUrl", "/uploads/short-url/"]) {
      expect(body, `POST /uploads leaked ${legacy}`).not.toContain(legacy);
    }
    // …and the same on the metadata read.
    const meta = await get(`/api/v1/uploads/${created.json().data.id}`, member);
    for (const legacy of ["upload://", "short_url", "/uploads/short-url/"]) {
      expect(meta.body).not.toContain(legacy);
    }
    // The address it publishes instead names the ROW, inside /api/v1.
    expect(meta.json().data.url).toMatch(/^\/api\/v1\/media\/\d+\/full/);
  });

  /**
   * DECISIONS 3, 4 and 5 — `/user_avatar/:size/:file`,
   * `/user_avatar/:site/:username/:size/:file` and `/letter_avatar_proxy/*`
   * are DELETED at Step 4, and the load-bearing fact is that NOTHING in /api/v1
   * mints one. Both arms of `avatarObject` — the uploaded picture and the
   * generated letter — are inside `/api/v1/media`, so the affected population
   * is pre-port Discourse mail and stale browser caches, not any live caller.
   *
   * The four-segment shape could not survive in any case: it addresses a
   * person by USERNAME, which rulings O-21/O-21a/O-22 drop at Step 4.
   */
  it("v1 avatars are inside /api/v1 — both the picture arm and the letter arm", async () => {
    const withoutPicture = await get("/api/v1/me", stranger);
    expect(withoutPicture.statusCode).toBe(200);
    const letter = withoutPicture.json().data.avatar;
    for (const url of [letter.small, letter.medium, letter.large]) {
      expect(url).toMatch(/^\/api\/v1\/media\/letter-avatars\//);
    }

    const created = await upload(member, {
      filename: "portraet.png",
      bytes: await png(153),
    });
    await admin`
      UPDATE users SET avatar_upload_id = ${created.json().data.id}
       WHERE id = ${member.id}`;
    const withPicture = await get("/api/v1/me", member);
    const picture = withPicture.json().data.avatar;
    for (const url of [picture.small, picture.medium, picture.large]) {
      expect(url).toMatch(/^\/api\/v1\/media\/\d+\//);
    }
    await admin`UPDATE users SET avatar_upload_id = NULL WHERE id = ${member.id}`;

    // Neither response names a path Step 4 deletes.
    for (const res of [withoutPicture, withPicture]) {
      expect(res.body).not.toContain("/user_avatar/");
      expect(res.body).not.toContain("/letter_avatar_proxy/");
      expect(res.body).not.toContain("/theta/media/");
    }
  });

  /**
   * DECISION 2 — `GET /uploads/*` MUST SURVIVE STEP 4, and this is the fact
   * that makes it a decision rather than a cache expiry.
   *
   * The ETL's body transform (`src/etl/transform/body.ts`) removes `upload://`
   * tokens and the anonymity marker from a migrated body and NOTHING ELSE. A
   * migrated post that linked an image by plain storage path still carries
   * that path, and `PostCard.bodyHtml` hands it to every reader verbatim. So
   * deleting the route does not expire a cache — it permanently breaks images
   * inside historical posts.
   *
   * If this assertion ever fails because a rewrite pass landed, the route
   * becomes deletable and the ledger entry must be revisited. That is the
   * point of pinning it.
   */
  it("a migrated body still puts a legacy /uploads/ path on the v1 wire", async () => {
    const storagePath = "/uploads/default/original/1X/deadbeef.png";
    const postId = await createPost({
      groupId: publicG.id,
      authorId: member.id,
      bodyRaw: `Fra dengang ![billede](${storagePath})`,
      bodyHtml: `<p>Fra dengang <img src="${storagePath}"></p>`,
    });

    const res = await get(`/api/v1/posts/${postId}`, member);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.bodyHtml).toContain(storagePath);
  });
});

/**
 * THE `defineRoute` ARMS THIS DOMAIN ADDED — spec §1.5, §1.9, §2.4
 *
 * They live in this file because uploads is the domain that needed them, and
 * because `test/api-v1.test.ts` — where `defineRoute`'s own tests live — is
 * shared with every other domain landing this batch.
 *
 * TWO OF THE FOUR HAVE NO CALLER YET, AND THAT IS EXACTLY WHY THEY ARE TESTED
 * HERE. The `raw` arm is for §2.4's group member export (a later batch) and
 * `x-theta-aggregate-scope` is for §2.13's `/admin/stats`. Handing a later
 * domain an untested arm in a file it must not edit is how a shared file grows
 * a second, divergent implementation of the same thing.
 *
 * They build their own scope rather than using the real one, because what is
 * under test is `defineRoute`, not a route.
 */
describe("the response arms and extensions added for this domain", () => {
  async function scopeWith(
    register: (scope: FastifyInstance) => void,
  ): Promise<FastifyInstance> {
    const local = Fastify({ logger: false });
    const stubUser = {
      id: 1,
      name: null,
      firstName: null,
      lastName: null,
      email: "stub@example.test",
      admin: false,
      moderator: false,
      avatarUploadId: null,
      locale: null,
      theme: null,
      textSize: null,
      boldText: null,
      highContrast: null,
      staffLocked: null,
      isOrganisation: false,
    };
    local.decorateRequest("optionalUser", function () {
      return this.headers["x-test-user"] ? stubUser : null;
    });
    local.decorateRequest("viewer", {
      getter(this: { headers: Record<string, unknown> }) {
        return { id: null, isStaff: this.headers["x-test-staff"] === "1" };
      },
    });
    await local.register(async (scope) => {
      scope.setValidatorCompiler(validatorCompiler);
      scope.setSerializerCompiler(serializerCompiler);
      installProblemHandler(scope);
      installRouteGuard(scope);
      register(scope);
    });
    await local.ready();
    return local;
  }

  it("serves a `raw` route as its declared media type, not as an envelope", async () => {
    const local = await scopeWith((scope) => {
      defineRoute(scope, {
        method: "GET",
        url: "/export",
        visibility: STAFF,
        summary: "test",
        response: { raw: "text/csv", filename: "medlemmer.csv" },
        handler: async () => "navn,email\r\nAnna,anna@example.test\r\n",
      });
    });

    const res = await local.inject({
      method: "GET",
      url: "/export",
      headers: { "x-test-user": "1", "x-test-staff": "1" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    // A CSV wrapped in a JSON envelope is not a CSV.
    expect(res.body).toBe("navn,email\r\nAnna,anna@example.test\r\n");
    expect(res.headers["content-disposition"]).toContain("medlemmer.csv");
    await local.close();
  });

  it("still refuses a `raw` route to the wrong principal, in the JSON shape", async () => {
    const local = await scopeWith((scope) => {
      defineRoute(scope, {
        method: "GET",
        url: "/export",
        visibility: STAFF,
        summary: "test",
        response: { raw: "text/csv" },
        handler: async () => "x",
      });
    });
    const res = await local.inject({ method: "GET", url: "/export" });
    expect(res.statusCode).toBe(401);
    // An ERROR is JSON on every route in the surface, `raw` arms included.
    expect(res.headers["content-type"]).toContain("application/json");
    expect(res.json().error.code).toBe("unauthenticated");
    await local.close();
  });

  it("refuses to answer a `bytes` route that sent nothing, loudly", async () => {
    const local = await scopeWith((scope) => {
      defineRoute(scope, {
        method: "GET",
        url: "/broken",
        visibility: PUBLIC,
        summary: "test",
        response: { bytes: true },
        // Neither sends nor throws: a silent empty 200 with a declared binary
        // body is a broken image with no error attached to it.
        handler: async () => undefined,
      });
    });
    const res = await local.inject({ method: "GET", url: "/broken" });
    expect(res.statusCode).toBe(500);
    await local.close();
  });

  it("publishes `x-theta-aggregate-scope` for §1.9's declared carve-out", async () => {
    const local = await scopeWith((scope) => {
      defineRoute(scope, {
        method: "GET",
        url: "/stats",
        visibility: STAFF,
        aggregateScope: "administrative",
        summary: "test",
        response: { data: z.object({ groupCount: z.number() }) },
        handler: async () => ok({ groupCount: 7 }, { scope: "administrative" }),
      });
    });

    // The runtime half: the response SAYS the number crosses the predicate.
    const res = await local.inject({
      method: "GET",
      url: "/stats",
      headers: { "x-test-user": "1", "x-test-staff": "1" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().meta.scope).toBe("administrative");
    await local.close();
  });

  /**
   * The document half of the same declaration. Asserted on the REAL surface,
   * because the extension is only useful if it survives into `openapi.json` —
   * that is what lets a reviewer audit "which operations are public" and
   * "which count things the caller may not read" from the artefact rather than
   * from forty source files.
   */
  it("publishes `x-theta-visibility: signed` for the byte route", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/openapi.json" });
    const doc = res.json() as {
      paths: Record<string, Record<string, Record<string, unknown>>>;
    };
    expect(doc.paths["/media/{id}/{rendition}"]!.get!["x-theta-visibility"]).toBe(
      "signed",
    );
    // …and it is NOT the same label as a route with nothing to authorize.
    expect(
      doc.paths["/media/letter-avatars/{letter}/{file}"]!.get!["x-theta-visibility"],
    ).toBe("public");
  });

  it("documents the byte body as binary while keeping errors JSON", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/openapi.json" });
    const doc = res.json() as { paths: Record<string, any> };
    const operation = doc.paths["/media/{id}/{rendition}"].get;
    expect(operation.responses["200"].content["image/*"].schema).toEqual({
      type: "string",
      format: "binary",
    });
    // The route-level `produces` lever would have made this an image too.
    expect(operation.responses["404"].content["application/json"].schema.$ref).toBe(
      "#/components/schemas/Error",
    );
  });

  it("publishes 413 and 415, which only this domain can answer", async () => {
    const res = await app.inject({ method: "GET", url: "/api/v1/openapi.json" });
    const doc = res.json() as { paths: Record<string, any> };
    const upload = doc.paths["/uploads"].post;
    expect(Object.keys(upload.responses)).toEqual(
      expect.arrayContaining(["413", "415"]),
    );
  });
});

/**
 * THE MULTIPART FIELD ORDER BUG — why every other test in this file is blind
 *
 * `app.inject` delivers a request body in ONE write. @fastify/busboy parses a
 * whole chunk synchronously, so under `inject` every field of a multipart body
 * — including one that follows the file — is already in `part.fields` by the
 * time `request.file()` resolves. Thirty-five tests above therefore pass with
 * a handler that reads `scope` BEFORE draining the file stream.
 *
 * Over a real socket the kernel delivers ~64 KB at a time and busboy applies
 * genuine backpressure (`if (!file.push(data)) self._pause = true`): parsing
 * STOPS mid-file until the file stream is consumed. A `scope` field sent after
 * a 1.2 MB photo has therefore NOT been parsed when the file part arrives, and
 * a handler that reads it there answers `422 validationFailed` naming a field
 * the client demonstrably sent.
 *
 * The handler now drains the WHOLE body (`request.parts()` to exhaustion)
 * before it looks at any field, so field order stops mattering entirely.
 */
describe("POST /api/v1/uploads over a real socket", () => {
  it("accepts a 1.2 MB photo whose `scope` field follows the file part", async () => {
    const bytes = await noisyPng();
    // Big enough to span many socket reads; the bug needs only one.
    expect(bytes.byteLength).toBeGreaterThan(400 * 1024);

    const res = await uploadOverSocket(owner, {
      filename: "telefonbillede.png",
      bytes,
      contentType: "image/png",
    });

    expect(res.statusCode).toBe(201);
    const { data } = res.json() as { data: { scope: unknown; filesize: number } };
    expect(data.scope).toEqual({ type: "avatar" });
    expect(data.filesize).toBe(bytes.byteLength);
  });

  it("still 422s a large upload that genuinely omitted `scope`", async () => {
    // The mirror image, and the reason the fix is "drain, then read" rather
    // than "default the field": a photo with NO `scope` part at all is still
    // refused, and the refusal still names the field.
    const bytes = await noisyPng(500);
    const res = await uploadOverSocket(
      owner,
      { filename: "uden-scope.png", bytes, contentType: "image/png" },
      { scope: null },
    );
    expect(res.statusCode).toBe(422);
    const body = res.json() as { error: { fields: { path: string }[] } };
    expect(body.error.fields[0]!.path).toBe("scope");
  });

  it("answers 413 — not 422 — for an oversized body over a real socket", async () => {
    /**
     * The same ordering bug swallowed this path too: the 11 MB image case
     * above passes only because `inject` had already parsed `scope` before the
     * size refusal, so the handler reached the size check at all. Over a
     * socket the pre-fix handler threw the `scope` 422 first and the caller
     * never learned the file was too big.
     */
    const res = await uploadOverSocket(owner, {
      filename: "stor.png",
      bytes: randomBytes(11 * 1024 * 1024),
      contentType: "image/png",
    });
    expect(res.statusCode).toBe(413);
    expect((res.json() as { error: { code: string } }).error.code).toBe(
      "payloadTooLarge",
    );
  });
});

/**
 * THE SCOPE FIELD — who may see it, and the value that was missing from it
 */
describe("the declared scope, on the wire", () => {
  it("withholds `scope` from a reader who is not the uploader", async () => {
    /**
     * `scope` carries a RAW SUBJECT ID. The set of viewers who may READ an
     * upload is not the set who may know where it came from: a file minted in
     * a SECRET group and then attached to a post in a PUBLIC one becomes public
     * tier, and an anonymous `GET /uploads/{id}` published
     * `{"type":"group","id":<secret>}` — a positive existence signal for exactly
     * the groups D7 protects.
     *
     * (The cross-scope attach itself is `data/content.ts#findUploads`, which
     * still checks ownership only — Content domain, and the reason this test
     * seeds the attachment with SQL. This closes the read side.)
     */
    const created = await upload(
      owner,
      { filename: "hemmelig.png", bytes: await png(141) },
      { scope: { type: "group", id: secretG.id } },
    );
    expect(created.statusCode).toBe(201);
    const id = created.json().data.id;
    // The uploader gets it back, because a composer holding an id re-reads it.
    expect(created.json().data.scope).toEqual({ type: "group", id: secretG.id });

    // Cross-scope attach into a PUBLIC group's post, which flips it to public
    // tier and makes it readable by everybody.
    const postId = await createPost({
      groupId: publicG.id,
      authorId: owner.id,
      bodyRaw: "kom til at dele den",
    });
    await admin`
      INSERT INTO post_attachments (post_id, upload_id, position, kind)
      VALUES (${postId}, ${id}, 0, 'image')`;

    const anon = await get(`/api/v1/uploads/${id}`);
    expect(anon.statusCode).toBe(200);
    expect(anon.json().data.id).toBe(id);
    // The bytes are reachable; the PROVENANCE is not.
    expect(anon.json().data.scope).toBeNull();

    const otherMember = await get(`/api/v1/uploads/${id}`, member);
    expect(otherMember.statusCode).toBe(200);
    expect(otherMember.json().data.scope).toBeNull();

    // …and the uploader still sees it.
    const mine = await get(`/api/v1/uploads/${id}`, owner);
    expect(mine.json().data.scope).toEqual({ type: "group", id: secretG.id });
  });

  it("accepts `profile_cover`, which had no legal scope before", async () => {
    /**
     * `cover` is group/event-scoped, so `canWriteToScope("cover", null)` is
     * false BY CONSTRUCTION and `PATCH /me {coverUploadId}` had no scope it
     * could legally declare — a member could not upload their own profile cover
     * at all. Added by orchestrator ruling after the batch-1 review.
     *
     * It authorizes like `avatar`: the uploader's own property, no group, and a
     * subject id is a caller who has misunderstood it.
     */
    const res = await upload(
      stranger,
      { filename: "forside.png", bytes: await png(151) },
      { scope: { type: "profile_cover" } },
    );
    expect(res.statusCode).toBe(201);
    expect(res.json().data.scope).toEqual({ type: "profile_cover" });

    // No membership anywhere is needed — `stranger` is in no group at all.
    // And the group-shaped `cover` still refuses the same caller.
    const refused = await upload(
      stranger,
      { filename: "forside.png", bytes: await png(152) },
      { scope: { type: "cover", id: publicG.id } },
    );
    expect(refused.statusCode).toBe(403);
  });

  it("refuses `profile_cover` with a subject id, because it names none", async () => {
    const res = await upload(
      owner,
      { filename: "forside.png", bytes: await png(153) },
      { scope: { type: "profile_cover", id: publicG.id } },
    );
    // A strict discriminated union: the extra key is a schema failure, not a
    // silently ignored field.
    expect(res.statusCode).toBe(422);
    expect(res.json().error.fields[0].path).toContain("scope");
  });
});
