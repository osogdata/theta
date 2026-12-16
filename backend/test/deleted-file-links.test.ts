import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetConfig } from "../src/config.ts";
import { mediaUrlV1 } from "../src/modules/media/sign-url.ts";
import { canonicalStorageUrl, originalKey, resetUploadStore, uploadStore } from "../src/modules/uploads/store.ts";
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
import { attachUpload, signIn } from "./groups-factories.ts";

/**
 * A LINK COPIED BEFORE THE DELETE STOPS WORKING WITH IT (GHSA-wccx-7mpp-r2gp).
 *
 * Every fetch here is the attacker's: the signed URL, no session. Each test
 * fetches the URL before as well as after, so a 404 is the delete's doing.
 */

let app: FastifyInstance;
let root: string;
let author: SeededUser;
let peer: SeededUser;
let moderator: SeededUser;
let group: SeededGroup;
const cookies: Record<string, string> = {};
const uploadEnv = ["UPLOADS_DRIVER", "UPLOADS_LOCAL_ROOT"] as const;
const savedEnv = uploadEnv.map((name) => [name, process.env[name]] as const);

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "theta-deleted-links-"));
  process.env.UPLOADS_DRIVER = "local";
  process.env.UPLOADS_LOCAL_ROOT = root;
  resetConfig();
  resetUploadStore();
  app = await buildServer();
  await app.ready();

  author = await createUser({ name: "Forfatter" });
  peer = await createUser({ name: "Modtager" });
  moderator = await createUser({ name: "Moderator" });
  group = await createGroup({ privacyLevel: "secret_group", slug: uniq("links") });
  await createMembership(author.id, group.id, { role: "member" });
  await createMembership(peer.id, group.id, { role: "member" });
  await createMembership(moderator.id, group.id, { role: "moderator" });
  for (const user of [author, peer, moderator]) cookies[user.id] = await signIn(user.id);
});

afterAll(async () => {
  await app.close();
  await closeFactories();
  for (const [name, value] of savedEnv) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  resetConfig();
  resetUploadStore();
  await rm(root, { recursive: true, force: true });
});

/** A real picture in the store, owned by `author`. */
async function seedUpload(): Promise<number> {
  const bytes = await sharp({ create: { width: 60, height: 40, channels: 3, background: "#0a3c78" } })
    .png()
    .toBuffer();
  const sha1 = createHash("sha1").update(uniq("salt")).digest("hex");
  await uploadStore().put(originalKey(sha1, "png"), bytes, "image/png");
  const [row] = await admin<{ id: number }[]>`
    INSERT INTO uploads (user_id, sha1, original_filename, url, extension, content_type, filesize, width, height)
    VALUES (${author.id}, ${sha1}, 'billede.png', ${canonicalStorageUrl({ sha1, extension: "png" })},
            'png', 'image/png', ${bytes.byteLength}, 60, 40)
    RETURNING id`;
  return Number(row!.id);
}

/** What anybody holding the copied link gets. */
const open = async (url: string) => (await app.inject({ method: "GET", url })).statusCode;

const send = (method: "POST" | "PATCH" | "DELETE", url: string, user: SeededUser, payload?: object) =>
  app.inject({
    method,
    url,
    headers: {
      cookie: cookies[user.id]!,
      "x-theta-client": "theta-test/1.0",
      "idempotency-key": uniq("links"),
    },
    ...(payload ? { payload } : {}),
  });

async function postWith(...uploadIds: number[]): Promise<number> {
  const postId = await createPost({ groupId: group.id, authorId: author.id, bodyRaw: "Med billede" });
  for (const [position, id] of uploadIds.entries()) await attachUpload(postId, id, position);
  return postId;
}

describe("a signed link to a file that has been deleted", () => {
  it("stops with the message, in every rendition", async () => {
    const started = await send("POST", "/api/v1/conversations", author, {
      recipientUserIds: [peer.id],
      bodyMarkdown: "Hej",
    });
    expect(started.statusCode).toBe(201);
    const conversationId = started.json().data.id as number;
    const answered = await send("POST", `/api/v1/conversations/${conversationId}/messages`, peer, {
      bodyMarkdown: "Hej selv",
    });
    expect(answered.statusCode).toBe(201);

    const uploadId = await seedUpload();
    await admin`UPDATE uploads SET scope_type = 'conversation', scope_id = ${conversationId} WHERE id = ${uploadId}`;
    const sent = await send("POST", `/api/v1/conversations/${conversationId}/messages`, author, {
      bodyMarkdown: "Ups",
      attachments: [{ uploadId }],
    });
    expect(sent.statusCode).toBe(201);

    const full = mediaUrlV1(uploadId, "full", false);
    const thumb = mediaUrlV1(uploadId, "thumb", false);
    expect(await open(full)).toBe(200);
    expect(await open(thumb)).toBe(200);

    expect((await send("DELETE", `/api/v1/messages/${sent.json().data.id}`, author)).statusCode).toBe(204);
    expect(await open(full)).toBe(404);
    expect(await open(thumb)).toBe(404);
  });

  it("stops with the post, whether its author or a moderator deletes it", async () => {
    for (const user of [author, moderator]) {
      const uploadId = await seedUpload();
      const postId = await postWith(uploadId);
      const url = mediaUrlV1(uploadId, "full", false);
      expect(await open(url)).toBe(200);
      expect((await send("DELETE", `/api/v1/posts/${postId}`, user)).statusCode).toBe(204);
      expect(await open(url)).toBe(404);
    }
  });

  it("stops when the file is taken off the group's document shelf", async () => {
    const uploadId = await seedUpload();
    const [doc] = await admin<{ id: number }[]>`
      INSERT INTO documents (group_id, upload_id, title, uploaded_by_id)
      VALUES (${group.id}, ${uploadId}, 'Referat', ${author.id}) RETURNING id`;
    const url = mediaUrlV1(uploadId, "full", false);
    expect(await open(url)).toBe(200);
    expect((await send("DELETE", `/api/v1/documents/${doc!.id}`, author)).statusCode).toBe(204);
    expect(await open(url)).toBe(404);
  });
});

describe("a signed link to a file that is still in use", () => {
  it("opens a file nothing points at yet: the composer's preview", async () => {
    expect(await open(mediaUrlV1(await seedUpload(), "full", false))).toBe(200);
  });

  it("survives an edit that keeps it, and stops for the one the edit dropped", async () => {
    const kept = await seedUpload();
    const dropped = await seedUpload();
    const postId = await postWith(kept, dropped);
    const edited = await send("PATCH", `/api/v1/posts/${postId}`, author, {
      bodyMarkdown: "Med et billede",
      attachments: [{ uploadId: kept }],
    });
    expect(edited.statusCode).toBe(200);
    expect(await open(mediaUrlV1(kept, "full", false))).toBe(200);
    expect(await open(mediaUrlV1(dropped, "full", false))).toBe(404);
  });

  it("stays open while another post has the same file", async () => {
    const uploadId = await seedUpload();
    const first = await postWith(uploadId);
    await postWith(uploadId);
    expect((await send("DELETE", `/api/v1/posts/${first}`, author)).statusCode).toBe(204);
    expect(await open(mediaUrlV1(uploadId, "full", false))).toBe(200);
  });
});
