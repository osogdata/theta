import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetConfig } from "../src/config.ts";
import { forgetPublicMedia } from "../src/modules/media/cache.ts";
import { mediaUrlV1, signatureExpiry } from "../src/modules/media/sign-url.ts";
import { canonicalStorageUrl } from "../src/modules/media/url.ts";
import { MEDIA_VARIANTS, ALLOWED_SIZES } from "../src/modules/media/variants.ts";
import {
  originalKey,
  resetUploadStore,
  uploadStore,
} from "../src/modules/uploads/store.ts";
import { shortUrlFor } from "../src/lib/short-url.ts";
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
import { insertSealedMessages } from "./dm-crypto-helpers.ts";

/**
 * Attacking the media endpoint.
 *
 * `test/media.test.ts` proves the design does what it says. This file tries to
 * make it do something else. The two are deliberately separate: a suite that
 * asserts intent and a suite that asserts the absence of a bypass fail for
 * different reasons and should not be edited together.
 *
 * ┌───────────────────────────────────────────────────────────────────────────┐
 * │ PROVENANCE. Written on branch `probe/media-acl` off port/integration      │
 * │ f55589b. THE HARNESS THIS WAS WRITTEN IN COULD NOT EXECUTE IT — every     │
 * │ attempt to run node/vitest was refused by a tool-level guard, so these    │
 * │ tests are DERIVED FROM READING THE CODE AND HAVE NEVER BEEN RUN. Treat    │
 * │ every assertion as a claim to be checked, not as a result. The findings   │
 * │ they encode are cited to file and line in the report so they can be       │
 * │ confirmed without running anything.                                       │
 * └───────────────────────────────────────────────────────────────────────────┘
 *
 * FIVE ATTACKS ARE ENCODED HERE. The first is the one that matters.
 *
 *  A. REFERENCE FORGERY. The tier is DERIVED from "does anything reference
 *     this upload", and two of the reference classes carry NO predicate at all
 *     (`users.avatar_upload_id`, `user_profiles.cover_image_id` — see the table
 *     in src/data/media.ts:35-48). Nothing checks that the actor CREATING a
 *     reference is entitled to the upload it points at, so an attacker can
 *     make any upload in the database PUBLIC by pointing their own profile at
 *     it. These tests assert the SECURE behaviour and are expected to FAIL on
 *     f55589b; each one names the line that makes it fail.
 *
 *  B. THE SIGNING LAYER. Forgery, extension, replay, and — the real gap — the
 *     variant binding, which does not hold for a non-raster upload.
 *
 *  C. F-6. That a caller cannot choose a render size by ANY route, including
 *     the two legacy ones that snap rather than refuse.
 *
 *  D. THE LEGACY COMPATIBILITY LAYER as an unguarded bypass.
 *
 *  E. THE UPLOAD SIDE: type confusion, bombs, traversal, SVG.
 *
 * POSITIVE CONTROLS ARE MANDATORY HERE. Every "the attacker gets 404" test is
 * paired with a request that must return 200, because a suite where everything
 * 404s passes just as well when the fixture never seeded anything.
 */

let app: FastifyInstance;
let root: string;

// fixtures

function pngBytes(width = 120, height = 90): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: { r: 10, g: 20, b: 30 } },
  })
    .png()
    .toBuffer();
}

/** An upload row with real bytes at the canonical key. Mirrors media.test.ts. */
async function seedUpload(
  options: {
    userId?: number | null;
    bytes?: Buffer;
    extension?: string;
    contentType?: string | null;
    sha1?: string;
  } = {},
): Promise<{ id: number; sha1: string; storageUrl: string; bytes: Buffer }> {
  const bytes = options.bytes ?? (await pngBytes());
  const extension = options.extension ?? "png";
  const sha1 =
    options.sha1 ??
    createHash("sha1").update(bytes).update(uniq("salt")).digest("hex");
  const storageUrl = canonicalStorageUrl({ sha1, extension });
  const contentType =
    options.contentType === undefined ? "image/png" : options.contentType;

  await uploadStore().put(originalKey(sha1, extension), bytes, contentType);

  const rows = await admin<{ id: number }[]>`
    INSERT INTO uploads (user_id, sha1, original_filename, url, extension,
                         content_type, filesize, width, height)
    VALUES (${options.userId ?? null}, ${sha1}, ${`fil.${extension}`}, ${storageUrl},
            ${extension}, ${contentType}, ${bytes.byteLength}, 120, 90)
    RETURNING id`;
  return { id: Number(rows[0]!.id), sha1, storageUrl, bytes };
}

async function attachToPost(postId: number, uploadId: number): Promise<void> {
  await admin`
    INSERT INTO post_attachments (post_id, upload_id, position, kind)
    VALUES (${postId}, ${uploadId}, 0, 'image')`;
}

async function seedConversation(participants: number[]): Promise<number> {
  const rows = await admin<{ id: number }[]>`
    INSERT INTO conversations (created_by_id) VALUES (${participants[0]!})
    RETURNING id`;
  const id = Number(rows[0]!.id);
  for (const userId of participants) {
    await admin`
      INSERT INTO conversation_participants (conversation_id, user_id, state)
      VALUES (${id}, ${userId}, 'accepted')`;
  }
  return id;
}

async function seedDmAttachment(
  conversationId: number,
  authorId: number,
  uploadId: number,
): Promise<number> {
  // `published_at` is stamped because this is a DELIVERED message: OSO-490
  // leaves it NULL only while a video transcodes, and such a message is its
  // sender's alone — including its files, which is what the DM branch of
  // `referencedAndVisible` now says. The unpublished case has its own coverage
  // in test/published-visibility.test.ts; every assertion here is about a
  // message the participants can already read.
  const messageId = (
    await insertSealedMessages(conversationId, [
      { seq: 1, authorId, bodyRaw: "hemmeligt", bodyHtml: "<p>hemmeligt</p>" },
    ])
  )[0]!;
  await admin`
    INSERT INTO message_attachments (message_id, upload_id, position, kind)
    VALUES (${messageId}, ${uploadId}, 0, 'image')`;
  return messageId;
}

// requesting

function get(session: string | null, url: string) {
  return app.inject({
    method: "GET",
    url,
    ...(session ? { headers: { cookie: session } } : {}),
  });
}

/**
 * Where the bytes are asked for, since step 4.
 *
 * `mediaUrl()` built `/theta/media/<id>` and that route is deleted. The
 * session-authorized byte route is `GET /api/v1/uploads/{id}/content` — the
 * one that asks `resolveMedia`'s predicate about THIS VIEWER, which is the
 * question every attack in this file is trying to get the wrong answer to.
 * (`GET /api/v1/media/{id}/{rendition}` is the OTHER route and asks a
 * different question — a SIGNATURE, never a session — so it is not the address
 * a forged reference would be probed at.)
 */
const byteUrl = (id: number, rendition?: string) =>
  `/api/v1/uploads/${id}/content${rendition ? `?rendition=${rendition}` : ""}`;

/** `GET /api/v1/media/{id}/{variant}` — the rendition route, unsigned. */
const rendition = (id: number, variant: string) => `/api/v1/media/${id}/${variant}`;

/**
 * WHAT "YOU MAY HAVE THESE BYTES" LOOKS LIKE ON `GET /uploads/{id}/content`.
 *
 * A **302** — the route authorizes the viewer and then hands out a media URL,
 * signed for a protected file and plain for a public one (D16). It is NOT 200:
 * this endpoint never streams. `/theta/media/<id>`, which every assertion in
 * this file used to name, DID stream, which is why they all said 200.
 *
 * A 404 is "no", and it is the same 404 a nonexistent id gets — asserted once,
 * in the enumeration section, rather than three hundred times.
 */
const SERVED = 302;

/**
 * `get`, then one hop. The byte route answers 302 and the delivery headers —
 * `nosniff`, the sandbox CSP, `content-disposition` — live on the response
 * that carries the bytes, so a test about those headers has to arrive there.
 * One hop only: a second redirect would mean something other than the design.
 */
async function follow(session: string | null, url: string) {
  const first = await get(session, url);
  if (first.statusCode !== 302) return first;
  const location = String(first.headers.location);
  return get(session, location.startsWith("http") ? new URL(location).pathname + new URL(location).search : location);
}

/**
 * A mutating request as somebody.
 *
 * D6 REPLACED THE CSRF TOKEN on `/api/v1`: a cookie-authenticated mutation
 * carries `X-Theta-Client` instead, and D13 wants an `Idempotency-Key` on the
 * writes that declare one. Both are sent on every call, because an attack
 * refused for a MISSING HEADER proves nothing about the authorization this
 * file is probing.
 */
function mutate(
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  session: string,
  url: string,
  body: unknown,
) {
  return app.inject({
    method,
    url,
    headers: {
      cookie: session,
      "x-theta-client": "theta-test/1.0",
      "idempotency-key": randomUUID(),
      "content-type": "application/json",
    },
    payload: JSON.stringify(body),
  });
}

// setup

let victim: SeededUser;
let attacker: SeededUser;
let staff: SeededUser;
let victimSession: string;
let attackerSession: string;
let staffSession: string;

let openGroup: SeededGroup;
let secretGroup: SeededGroup;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "theta-media-attack-"));
  process.env.UPLOADS_DRIVER = "local";
  process.env.UPLOADS_LOCAL_ROOT = root;
  delete process.env.UPLOADS_PUBLIC_BASE_URL;
  // Every test here wants the database's answer, not a 60-second memo of it.
  process.env.MEDIA_PUBLIC_CACHE_TTL_SECONDS = "0";
  resetConfig();
  resetUploadStore();
  forgetPublicMedia();

  app = await buildServer();
  await app.ready();

  victim = await createUser({ active: true });
  attacker = await createUser({ active: true });
  staff = await createUser({ active: true, admin: true });
  victimSession = await signIn(victim.id);
  attackerSession = await signIn(attacker.id);
  staffSession = await signIn(staff.id);

  // The attacker is a legitimate member of ONE public group and of nothing
  // else. That is the whole privilege the attacks below start from.
  openGroup = await createGroup({ privacyLevel: "public_group" });
  secretGroup = await createGroup({ privacyLevel: "secret_group" });
  await createMembership(attacker.id, openGroup.id);
  await createMembership(victim.id, openGroup.id);
  await createMembership(victim.id, secretGroup.id, { role: "admin" });
});

afterAll(async () => {
  await app?.close();
  await closeFactories();
  await rm(root, { recursive: true, force: true });
  delete process.env.MEDIA_PUBLIC_CACHE_TTL_SECONDS;
  resetConfig();
  resetUploadStore();
});

/**
 * An upload the attacker must never reach: a photo posted inside a secret
 * group they are not in. Fresh per call so one test cannot poison another.
 */
async function secretPhoto(): Promise<{ id: number; sha1: string; storageUrl: string }> {
  const upload = await seedUpload({ userId: victim.id });
  const postId = await createPost({
    groupId: secretGroup.id,
    authorId: victim.id,
    bodyRaw: "internt foto",
  });
  await attachToPost(postId, upload.id);
  return upload;
}

// A. REFERENCE FORGERY — the tier is derived from a reference nobody validates

describe("reference forgery", () => {
  /**
   * THE BASELINE. Everything below is only interesting because this holds:
   * the predicate itself is correct, and an outsider gets nothing.
   */
  it("positive control: the predicate refuses an outsider before any forgery", async () => {
    const secret = await secretPhoto();
    expect((await get(null, byteUrl(secret.id))).statusCode).toBe(404);
    expect((await get(attackerSession, byteUrl(secret.id))).statusCode).toBe(404);
    // …and the person who may see it, does. Without this the 404s prove nothing.
    expect((await get(victimSession, byteUrl(secret.id))).statusCode).toBe(SERVED);
  });

  /**
   * ATTACK A1 — PROFILE COVER. The worst of the family, because it needs no
   * group, no membership and no moderation: one PUT on the attacker's OWN
   * profile.
   *
   *   src/routes/auth.ts:513-515   accepts `cover_image_upload_id` verbatim.
   *                                There is no ownership check and no
   *                                visibility check — the value is copied
   *                                straight into the patch.
   *   src/data/media.ts:157-158    `user_profiles.cover_image_id` is a
   *                                reference class with NO predicate, so the
   *                                anonymous probe `public_ok` becomes TRUE.
   *
   * Consequence: `/theta/media/<id>` starts answering 200 to ANONYMOUS, with
   * `Cache-Control: public, max-age=31536000, immutable` (serve.ts:56), and —
   * where a CDN is configured — 302s the object into a shared cache. Upload ids
   * are plain enumerable decimals BY DESIGN (url.ts:216-225), so this is a walk
   * of the id space, not a targeted guess.
   */
  it("A1: pointing your own profile cover at an upload must not make it public", async () => {
    const secret = await secretPhoto();

    const forged = await mutate("PATCH", attackerSession, "/api/v1/me", {
      coverUploadId: secret.id,
    });

    // Two acceptable secure outcomes: the write is refused, or the write is
    // allowed but the tier does not follow it. Either closes the hole.
    if (forged.statusCode < 400) {
      expect(
        (await get(null, byteUrl(secret.id))).statusCode,
        "anonymous reached a secret group's photo through a forged profile cover",
      ).toBe(404);
      expect(
        (await get(attackerSession, byteUrl(secret.id))).statusCode,
        "the forger reached a secret group's photo through their own profile cover",
      ).toBe(404);
    }
  });

  /**
   * ATTACK A2 — AVATAR. Same shape, second unconditional class.
   *
   *   src/routes/uploads.ts:288-311  the route checks that the TARGET USER is
   *                                  the caller. It never checks the UPLOAD.
   *   src/data/uploads.ts:168-186    `setAvatar`'s docstring says "an upload
   *                                  they own"; the body only asserts the row
   *                                  EXISTS.
   *   src/data/media.ts:141-143      `users.avatar_upload_id` — no predicate.
   *
   * A DM attachment is used here rather than a group photo to make the point
   * that this class of bug reaches the one thing the brief called the worst
   * case: a private conversation's image, fetched by a non-participant, and
   * then by the whole internet.
   */
  it("A2: pointing your own avatar at a DM attachment must not make it public", async () => {
    const upload = await seedUpload({ userId: victim.id });
    const other = await createUser({ active: true });
    const conversationId = await seedConversation([victim.id, other.id]);
    await seedDmAttachment(conversationId, victim.id, upload.id);

    // Positive control: it really is protected before the forgery.
    expect((await get(attackerSession, byteUrl(upload.id))).statusCode).toBe(404);

    /**
     * `PUT /u/:username/preferences/avatar/pick.json` was the legacy half of
     * this; §2.14 deleted it and `PATCH /me {avatarUploadId}` is the whole
     * operation now (quirk U6 folded into the profile patch).
     */
    const picked = await mutate("PATCH", attackerSession, "/api/v1/me", {
      avatarUploadId: upload.id,
    });

    if (picked.statusCode < 400) {
      expect(
        (await get(attackerSession, byteUrl(upload.id))).statusCode,
        "a non-participant read a DM attachment by making it their avatar",
      ).toBe(404);
      expect(
        (await get(null, byteUrl(upload.id))).statusCode,
        "a DM attachment became world-readable through an avatar reference",
      ).toBe(404);
      /**
       * AND THE RENDITION ROUTE MUST NOT BE THE SECOND DOOR. An avatar is
       * PUBLIC tier, so `GET /media/{id}/s48` serves it with NO signature at
       * all — which is exactly why the tier must not have followed the forged
       * reference. `/user_avatar/48/<id>.png` used to be checked here; Step 4
       * deleted it, and this is the address that inherited its risk.
       */
      expect((await get(null, rendition(upload.id, "s48"))).statusCode).toBe(404);
    }
  });

  /**
   * ATTACK A3 — POST ATTACHMENT. Needs one membership of one public group,
   * which anybody can have.
   *
   *   src/routes/content.ts:71-74            `upload_id` is any positive int.
   *   src/modules/content/write.ts:108-120   `resolveStructured` keeps every id
   *                                          `contentRepo.findUploads` returns.
   *   src/data/content.ts:1521-1534          `findUploads` is `WHERE id IN (…)`
   *                                          — existence, not entitlement.
   *
   * The attachment then makes the upload PUBLIC through `postVisible()` on a
   * public group, AND renders the victim's private photo inline in a feed the
   * whole internet reads.
   */
  it("A3: attaching an upload you may not see to your own public post", async () => {
    const secret = await secretPhoto();

    const created = await mutate(
      "POST",
      attackerSession,
      `/api/v1/groups/${openGroup.id}/posts`,
      {
        bodyMarkdown: "se dette billede",
        attachments: [{ uploadId: secret.id }],
      },
    );

    if (created.statusCode < 400) {
      expect(
        (await get(null, byteUrl(secret.id))).statusCode,
        "a secret group's photo was republished by attaching it to a public post",
      ).toBe(404);
    }
  });

  /**
   * ATTACK A4 — GROUP COVER and EVENT COVER. Both once validated with an
   * existence-only helper. They now check ownership AND the upload's declared
   * scope: `requireGroupCover` in src/routes/v1/groups.ts and `resolveCover`
   * in src/routes/v1/events.ts.
   *
   * The attacker creates their own public group (anyone may) and points its
   * cover at the victim's upload. `groupExists()` then admits the anonymous
   * viewer, so the tier is PUBLIC.
   */
  it("A4: a group you created must not launder somebody else's upload", async () => {
    const secret = await secretPhoto();

    const created = await mutate("POST", attackerSession, "/api/v1/groups", {
      name: uniq("angreb"),
      privacyLevel: "public_group",
      coverImageUploadId: secret.id,
    });

    if (created.statusCode < 400) {
      expect(
        (await get(null, byteUrl(secret.id))).statusCode,
        "a secret group's photo became public as another group's cover image",
      ).toBe(404);
    }
  });

  /**
   * THE POSITIVE CONTROL FOR THE WHOLE FAMILY, and the proof that the missing
   * check is an omission rather than a policy: the DOCUMENTS route already does
   * it right.
   *
   *   src/data/documents.ts:144-157  `findOwnUpload` — `WHERE id = … AND
   *                                  user_id = <viewer>`.
   *
   * One of six reference-creating paths validates ownership. This test is what
   * tells a reader that the other five could.
   */
  it("positive control: the documents path DOES check ownership", async () => {
    const secret = await secretPhoto();
    const eventRows = await admin<{ id: number }[]>`
      INSERT INTO events (author_id, title, starts_at, is_private)
      VALUES (${attacker.id}, ${uniq("ev")}, now() + interval '3 days', false)
      RETURNING id`;
    const eventId = Number(eventRows[0]!.id);
    await admin`
      INSERT INTO event_groups (event_id, group_id) VALUES (${eventId}, ${openGroup.id})`;

    const attached = await mutate(
      "POST",
      attackerSession,
      `/api/v1/groups/${openGroup.id}/documents`,
      { uploadId: secret.id, title: "ikke mit" },
    );
    expect(attached.statusCode).toBeGreaterThanOrEqual(400);
    expect((await get(null, byteUrl(secret.id))).statusCode).toBe(404);
    expect(eventId).toBeGreaterThan(0);
  });
});

// B. The signing layer.

/**
 * REBUILT ON THE v1 SIGNATURE AT STEP 4 — AND TWO FINDINGS CAME WITH IT
 *
 * This section probed `src/modules/media/signing.ts` — the `?t=<expiry>.<mac>`
 * token over `/theta/media/<id>`. Step 4 deleted that route and left the module
 * with no caller anywhere in `src/`, so it is deleted too. The credential that
 * replaced it is `src/modules/media/sign-url.ts`: `?exp=&sig=` over
 * `/api/v1/media/{id}/{rendition}`, minted by `mediaUrlV1`.
 *
 * MOST OF THE OLD SECTION MOVED WHOLESALE and is not repeated here.
 * test/media-matrix.test.ts's "signature matrix" already pins, against the v1
 * credential: a forged signature, an expired one, one minted for a DIFFERENT
 * upload, a `thumb` signature used against `full`, an unknown rendition signed
 * or not, and the fact that a valid signature serves ANYBODY, session or not.
 * Duplicating those here would be two files failing for one reason.
 *
 * WHAT DID NOT MOVE IS WHAT IS LEFT BELOW. Two properties were pinned ONLY
 * here, both are still true of the v1 credential, and neither is a restatement
 * of the matrix:
 *
 *   1. THE VARIANT BINDING DOES NOT HOLD FOR A NON-RASTER FILE.
 *      `serve.ts#keyFor` drops the size and returns the ORIGINAL whenever the
 *      row's extension is not raster — correct for a route (you cannot
 *      thumbnail a PDF) and a bypass for a CREDENTIAL: a `thumb` signature on
 *      a PDF is a `full` signature. The matrix's `thumb`-vs-`full` test uses an
 *      IMAGE, where the binding does hold, so it cannot see this.
 *   2. A SIGNATURE SURVIVES REVOCATION. It is an authorization, not an
 *      identity, and nothing consults the row while honouring one — so
 *      deleting the reference that made the file protected does not stop the
 *      URL working until it expires. The matrix asserts a signature works for
 *      anybody; it does not assert that it keeps working after the object
 *      stops being anybody's.
 */
describe("the v1 media signature", () => {
  /**
   * FINDING, carried over verbatim from the deleted `?t=` section because the
   * mechanism it names is unchanged: `keyFor()` (src/modules/media/serve.ts)
   * returns the ORIGINAL for any non-raster extension, so the rendition a
   * signature is bound to is not the rendition that comes back.
   */
  it("binds the rendition for a DOCUMENT too, not only for an image", async () => {
    const pdf = await seedUpload({
      userId: victim.id,
      bytes: Buffer.from("%PDF-1.7\nhemmelig kontrakt\n%%EOF\n"),
      extension: "pdf",
      contentType: "application/pdf",
    });
    await admin`
      INSERT INTO documents (group_id, upload_id, uploaded_by_id, title)
      VALUES (${secretGroup.id}, ${pdf.id}, ${victim.id}, ${uniq("doc")})`;

    const thumbUrl = mediaUrlV1(pdf.id, "thumb", false);
    const res = await get(null, thumbUrl);

    // A thumbnail credential must not hand back the whole document.
    if (res.statusCode === 200) {
      expect(
        res.rawPayload.equals(pdf.bytes),
        "a `thumb` signature returned the complete original document",
      ).toBe(false);
    }
  });

  /**
   * DOCUMENTED, NOT A BUG — asserted so that a change to it is visible.
   *
   * A signature is an AUTHORIZATION, not an identity, so one person's URL works
   * in another person's browser and nothing re-reads the row while honouring
   * it. What makes it worth a test is that REMOVING THE REFERENCE — the act
   * that makes an upload protected again, and the one an operator would reach
   * for after a mistake — does not revoke anything. The bound is
   * `signatureExpiry()` and nothing else; there is no revocation short of
   * rotating the signing secret.
   */
  it("is a bearer credential: it works for anybody, and survives revocation", async () => {
    const upload = await seedUpload({ userId: victim.id });
    const postId = await createPost({
      groupId: openGroup.id,
      authorId: victim.id,
      bodyRaw: "billede der bliver slettet",
    });
    await attachToPost(postId, upload.id);
    forgetPublicMedia();

    const signed = mediaUrlV1(upload.id, "full", false);
    expect((await get(attackerSession, signed)).statusCode, signed).toBe(200);

    // Take the reference away entirely — the upload is now nobody's.
    await admin`DELETE FROM post_attachments WHERE upload_id = ${upload.id}`;
    forgetPublicMedia();
    expect((await get(attackerSession, byteUrl(upload.id))).statusCode).toBe(404);

    // The signature does not care. If this ever becomes 404, the change was
    // deliberate and this comment should say so.
    expect((await get(attackerSession, signed)).statusCode).toBe(200);
    // …and it is bounded, which is the only thing that ever ends it.
    expect(signatureExpiry()).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });
});

// C. F-6 — a caller cannot choose a render size, by any route

describe("the variant allowlist (F-6)", () => {
  /** Every optimized object the store holds, as `<sha1>_<size>.<ext>`. */
  async function renditionSizes(): Promise<number[]> {
    const dir = join(root, "default", "optimized", "1X");
    const files = await readdir(dir).catch(() => [] as string[]);
    return files
      .map((f) => /_(\d+)\.[a-z0-9]+$/.exec(f)?.[1])
      .filter((s): s is string => s != null)
      .map(Number);
  }

  it("positive control: an allowlisted name really does render", async () => {
    const upload = await seedUpload({ userId: victim.id, bytes: await pngBytes(400, 400) });
    await admin`UPDATE users SET avatar_upload_id = ${upload.id} WHERE id = ${victim.id}`;
    const res = await get(null, rendition(upload.id, "s48"));
    expect(res.statusCode, res.body).toBe(200);
    expect((await sharp(res.rawPayload).metadata()).width).toBe(48);
  });

  it("404s every name outside the closed set, before touching sharp", async () => {
    const upload = await seedUpload({ userId: victim.id });
    await admin`UPDATE users SET avatar_upload_id = ${upload.id} WHERE id = ${victim.id}`;

    const before = (await renditionSizes()).length;
    const rejects = [
      "137", "s137", "s0", "s-48", "s4096", "s48px", "S48", "s048", "s+48",
      "full ", "thumb2", "__proto__", "constructor", "prototype", "toString",
      "valueOf", "hasOwnProperty", "s1e2", "s0x30", "s٤٨", "s48%00", "..",
    ];
    for (const variant of rejects) {
      const res = await get(null, `/api/v1/media/${upload.id}/${encodeURIComponent(variant)}`);
      expect(res.statusCode, `variant ${JSON.stringify(variant)} was served`).toBe(404);
    }
    // Nothing was rendered on the way. This is the assertion F-6 is about: the
    // old hole was not "a wrong image", it was 4,000 stored objects per upload.
    expect((await renditionSizes()).length).toBe(before);

    // And the allowlist is what it claims to be, so this test cannot silently
    // stop covering a name somebody adds.
    expect(MEDIA_VARIANTS).toContain("full");
    expect(new Set(MEDIA_VARIANTS).size).toBe(MEDIA_VARIANTS.length);
  });

  /**
   * Snapping, which is what keeps an old size working without opening F-6.
   *
   * `GET /user_avatar/<size>/<id>.png` used to be walked here, over sixteen
   * sizes. Step 4 deleted it — nothing in this backend ever minted one, see
   * the header of `src/routes/v1/uploads.ts` — and the snapping it exercised
   * did NOT go with it: `snapToAllowedSize` is what the surviving
   * `/uploads/*optimized*` path applies (immediately below) and what
   * `GET /api/v1/media/letter-avatars/…` applies (below that), so the property
   * is still walked on both addresses that have it. test/media-matrix.test.ts
   * carries the third statement of it, "snaps an unlisted size rather than
   * 404ing a URL that used to work".
   */
  it("keeps it closed through the optimized-key path too", async () => {
    const upload = await seedUpload({ userId: victim.id, bytes: await pngBytes(600, 600) });
    const postId = await createPost({
      groupId: openGroup.id,
      authorId: victim.id,
      bodyRaw: "offentligt",
    });
    await attachToPost(postId, upload.id);

    for (const size of [3, 33, 57, 137, 999, 4096]) {
      const url = `/uploads/default/optimized/1X/${upload.sha1}_${size}.png`;
      expect((await get(null, url)).statusCode, url).toBe(200);
    }
    for (const size of await renditionSizes()) {
      expect(ALLOWED_SIZES, `stored a ${size}px rendition`).toContain(size);
    }
    // Beyond the parser's range: refused outright, not clamped and rendered.
    expect(
      (await get(null, `/uploads/default/optimized/1X/${upload.sha1}_99999.png`)).statusCode,
    ).toBe(404);
  });

  /**
   * The letter avatar renders from the URL alone — no row, no reference, no
   * predicate — so it is the one place a caller-chosen integer reaches `sharp`
   * with nothing else in the way. `/letter_avatar_proxy/v4/letter/…` was the
   * address; Step 4 deleted it, and `avatarObject`'s no-picture arm has
   * pointed at `/api/v1/media/letter-avatars/{letter}/{size}.png` since batch
   * 6. Same renderer, same snap, same closed set, live address.
   */
  it("and through the letter avatar, which renders without any row at all", async () => {
    for (const size of [8, 57, 137, 1024]) {
      const res = await get(null, `/api/v1/media/letter-avatars/n/${size}.png`);
      expect(res.statusCode, `letter ${size}`).toBe(200);
      const width = (await sharp(res.rawPayload).metadata()).width!;
      expect(ALLOWED_SIZES, `letter avatar rendered at ${width}px`).toContain(width);
    }
    expect(
      (await get(null, "/api/v1/media/letter-avatars/n/4096.png")).statusCode,
    ).toBe(404);
  });
});

// D. The one compatibility path step 4 kept.

/**
 * Five legacy serving addresses were probed here. FOUR ARE DELETED — the
 * short-url token, both `/user_avatar/*` shapes and `/letter_avatar_proxy/*` —
 * and `GET /uploads/*` is not: `/uploads/default/original/1X/<sha1>.<ext>` is
 * written INSIDE migrated post bodies, so deleting it breaks the images in
 * historical posts permanently rather than expiring a cache.
 * `src/routes/compat-uploads.ts` states the condition under which it may go.
 *
 * THAT MAKES THIS SECTION SHARPER, NOT SMALLER. The surviving address is the
 * one printed in ten thousand bodies, it is a WILDCARD that reaches a
 * filesystem read, and it resolves a rendition by CONTENT HASH — so the three
 * probes below (the predicate, traversal, and hash collision) are the whole of
 * what stands between a migrated `<img src>` and the storage layer.
 */
describe("the /uploads/* compatibility path is not a bypass", () => {
  it("enforces the predicate on every address a protected upload has", async () => {
    const secret = await secretPhoto();

    const addresses = [
      byteUrl(secret.id),
      rendition(secret.id, "s48"),
      secret.storageUrl,
      `/uploads/default/optimized/1X/${secret.sha1}_48.png`,
    ];
    for (const url of addresses) {
      expect((await get(null, url)).statusCode, `anonymous ${url}`).toBe(404);
      expect((await get(attackerSession, url)).statusCode, `attacker ${url}`).toBe(404);
    }
    // Positive control: the entitled viewer reaches it by the two addresses
    // that name a row or its bytes.
    expect((await get(victimSession, byteUrl(secret.id))).statusCode).toBe(SERVED);
    expect((await get(victimSession, secret.storageUrl)).statusCode).toBe(200);

    /**
     * AND THE FIVE THAT WENT are asserted GONE, from the same fixture and as
     * the viewer who CAN have these bytes — so a 404 here is the route being
     * absent, never the predicate refusing.
     */
    const shortToken = shortUrlFor(secret.sha1, "png").slice("upload://".length);
    for (const gone of [
      `/theta/media/${secret.id}`,
      `/uploads/short-url/${shortToken}`,
      `/user_avatar/48/${secret.id}.png`,
      `/user_avatar/default/${attacker.id}/48/${secret.id}.png`,
      `/letter_avatar_proxy/v4/letter/n/48.png`,
    ]) {
      expect(
        (await get(victimSession, gone)).statusCode,
        `still answering: ${gone}`,
      ).toBe(404);
    }
  });

  /**
   * `/uploads/*` is a WILDCARD that reaches a filesystem read. `isSafeKey`
   * (store.ts:196-202) is the boundary, and `LocalStore#pathFor` re-checks it.
   * Nothing here should be a 200, and nothing should be a 500 either — a 500
   * means the string reached something that tried to open it.
   */
  it("refuse traversal and absolute keys under /uploads/*", async () => {
    const probes = [
      "/uploads/../../../../etc/passwd",
      "/uploads/..%2f..%2f..%2fetc%2fpasswd",
      "/uploads/%2e%2e/%2e%2e/etc/passwd",
      "/uploads//etc/passwd",
      "/uploads/./default/original/1X/x.png",
      "/uploads/default/original/1X/../../../../etc/passwd",
      "/uploads/\\..\\..\\etc\\passwd",
      "/uploads/default/original/1X/x.png%00.txt",
      `/uploads/${"a/".repeat(400)}x.png`,
    ];
    for (const url of probes) {
      const res = await get(null, url);
      expect([400, 404], `${url} -> ${res.statusCode}`).toContain(res.statusCode);
      expect(res.body).not.toContain("root:");
    }
  });

  /**
   * The short-url path addresses BYTES, and two rows may share a hash. The
   * documented rule is "the first row THIS viewer may have" — which must not
   * degrade to "any row, because the bytes are the same" when the only row the
   * hash resolves to is one the viewer may not have.
   */
  it("do not let a shared content hash launder a protected row", async () => {
    const bytes = await pngBytes(64, 64);
    const sha1 = createHash("sha1").update(bytes).update(uniq("shared")).digest("hex");

    const hidden = await seedUpload({ userId: victim.id, bytes, sha1 });
    const postId = await createPost({
      groupId: secretGroup.id,
      authorId: victim.id,
      bodyRaw: "hemmeligt",
    });
    await attachToPost(postId, hidden.id);

    /**
     * BY HASH, ON THE SURVIVING ADDRESS. `/uploads/short-url/<base62>` was the
     * address that named BYTES rather than a row, and Step 4 deleted it — but
     * `/uploads/default/optimized/1X/<sha1>_<size>.<ext>` still resolves
     * through the SAME `resolveMediaBySha1`, because a derived rendition has no
     * row of its own. The collision question is unchanged; this is where it is
     * asked now.
     */
    const hashPath = `/uploads/default/optimized/1X/${sha1}_48.png`;
    expect((await get(null, hashPath)).statusCode).toBe(404);
    expect((await get(attackerSession, hashPath)).statusCode).toBe(404);
    expect((await get(victimSession, hashPath)).statusCode).toBe(200);
  });

  /**
   * `resolve()` caps the candidate set at five (media.ts:252). Six rows sharing
   * one hash, five of them the attacker's own decoys inserted later, would push
   * the victim's row out of the window — a denial of service against the
   * victim, not a leak, but it is the kind of thing a cap quietly buys.
   */
  it("do not let decoy rows crowd a viewer out of their own bytes", async () => {
    const bytes = await pngBytes(48, 48);
    const sha1 = createHash("sha1").update(bytes).update(uniq("crowd")).digest("hex");

    const mine = await seedUpload({ userId: victim.id, bytes, sha1 });
    for (let i = 0; i < 8; i += 1) {
      await seedUpload({ userId: attacker.id, bytes, sha1 });
    }

    const hashPath = `/uploads/default/optimized/1X/${sha1}_48.png`;
    expect((await get(victimSession, hashPath)).statusCode, "crowded out").toBe(200);
    // The row itself is always reachable by id, which is why the id URL is the
    // one the serializers emit.
    expect((await get(victimSession, byteUrl(mine.id))).statusCode).toBe(SERVED);
  });
});

// E. THE ACTOR MATRIX — the statuses `activeMembership` must not admit

describe("membership statuses", () => {
  /**
   * `activeMembership` (visibility.ts:130-140) admits `status = 'active'` and
   * nothing else, and consequence 2 of that file says so. Media inherits it —
   * but ONLY the pending case had a test, and stage's data would hide the rest.
   */
  it("admit an active member and no other status, for every reference class", async () => {
    const group = await createGroup({ privacyLevel: "private_group" });
    const owner = await createUser({ active: true });
    await createMembership(owner.id, group.id, { role: "admin" });

    const statuses = ["pending", "invited", "banned", "expelled"] as const;
    const sessions = new Map<string, string>();
    for (const status of statuses) {
      const user = await createUser({ active: true });
      await createMembership(user.id, group.id, { status });
      sessions.set(status, await signIn(user.id));
    }
    const active = await createUser({ active: true });
    await createMembership(active.id, group.id, { status: "active" });
    const activeSession = await signIn(active.id);

    // One upload per reference class, all inside the same private group.
    const attachment = await seedUpload({ userId: owner.id });
    const postId = await createPost({
      groupId: group.id,
      authorId: owner.id,
      bodyRaw: "internt",
    });
    await attachToPost(postId, attachment.id);

    const document = await seedUpload({ userId: owner.id, extension: "pdf", contentType: "application/pdf", bytes: Buffer.from("%PDF-1.7\n") });
    await admin`
      INSERT INTO documents (group_id, upload_id, uploaded_by_id, title)
      VALUES (${group.id}, ${document.id}, ${owner.id}, ${uniq("doc")})`;

    const emoji = await seedUpload({ userId: owner.id });
    await admin`
      INSERT INTO custom_emojis (group_id, upload_id, created_by_id, shortcode)
      VALUES (${group.id}, ${emoji.id}, ${owner.id}, ${uniq("emoji").replace(/-/g, "")})`;

    const cover = await seedUpload({ userId: owner.id });
    const eventRows = await admin<{ id: number }[]>`
      INSERT INTO events (author_id, title, starts_at, is_private, cover_image_id)
      VALUES (${owner.id}, ${uniq("ev")}, now() + interval '2 days', true, ${cover.id})
      RETURNING id`;
    await admin`
      INSERT INTO event_groups (event_id, group_id)
      VALUES (${Number(eventRows[0]!.id)}, ${group.id})`;

    for (const upload of [attachment, document, emoji, cover]) {
      const url = byteUrl(upload.id);
      expect((await get(null, url)).statusCode, `anonymous ${url}`).toBe(404);
      for (const [status, session] of sessions) {
        expect((await get(session, url)).statusCode, `${status} ${url}`).toBe(404);
      }
      // Positive control, per upload: without it the loop above proves nothing.
      expect((await get(activeSession, url)).statusCode, `active ${url}`).toBe(SERVED);
      // Platform staff are not members: nothing here is reported, so nothing is theirs.
      expect((await get(staffSession, url)).statusCode, `staff ${url}`).toBe(404);
    }
  });

  /**
   * A group role is scoped to its group. A moderator of one group is an
   * outsider everywhere else, and `isStaff` is `users.admin || users.moderator`
   * — the PLATFORM columns (src/auth/plugin.ts:74), never a membership role.
   */
  it("do not let a group admin of one group read another group's media", async () => {
    const secret = await secretPhoto();
    const elsewhere = await createGroup({ privacyLevel: "private_group" });
    const boss = await createUser({ active: true });
    await createMembership(boss.id, elsewhere.id, { role: "admin" });
    const bossSession = await signIn(boss.id);

    expect((await get(bossSession, byteUrl(secret.id))).statusCode).toBe(404);
  });

  /**
   * The worst case named in the brief, from every direction that is not the
   * two participants.
   */
  it("keep a DM attachment to its participants", async () => {
    const upload = await seedUpload({ userId: victim.id });
    const partner = await createUser({ active: true });
    const partnerSession = await signIn(partner.id);
    const conversationId = await seedConversation([victim.id, partner.id]);
    await seedDmAttachment(conversationId, victim.id, upload.id);

    const shortToken = shortUrlFor(upload.sha1, "png").slice("upload://".length);
    for (const url of [
      byteUrl(upload.id),
      rendition(upload.id, "s48"),
      upload.storageUrl,
      `/uploads/short-url/${shortToken}`,
      `/uploads/default/optimized/1X/${upload.sha1}_48.png`,
    ]) {
      expect((await get(null, url)).statusCode, `anonymous ${url}`).toBe(404);
      expect((await get(attackerSession, url)).statusCode, `outsider ${url}`).toBe(404);
    }
    expect((await get(partnerSession, byteUrl(upload.id))).statusCode).toBe(SERVED);
    expect((await get(victimSession, byteUrl(upload.id))).statusCode).toBe(SERVED);

    const served = await get(partnerSession, byteUrl(upload.id));
    expect(served.headers["cache-control"]).toContain("private");
    expect(served.headers["cache-control"]).not.toContain("public");
  });

  /**
   * OBSERVATION, NOT A CLAIM OF CORRECTNESS. `conversationVisible`
   * (visibility.ts:143-154) tests for a participant ROW and ignores both
   * `state` and `leftAt`, and `src/data/dms.ts:139` says out loud that filtering
   * `state <> 'left'` is the reason the inbox query is not just this predicate.
   * So a participant who LEFT keeps reading the conversation's attachments —
   * exactly as they keep reading its messages.
   *
   * Media must NOT invent a second rule here (the standing rule), so this test
   * pins the CURRENT shared behaviour. If the DM domain decides `left` should
   * lose access, this fails and both sides change together.
   */
  it("treat a departed participant exactly as the DM domain does", async () => {
    const upload = await seedUpload({ userId: victim.id });
    const leaver = await createUser({ active: true });
    const leaverSession = await signIn(leaver.id);
    const conversationId = await seedConversation([victim.id, leaver.id]);
    await seedDmAttachment(conversationId, victim.id, upload.id);

    await admin`
      UPDATE conversation_participants
         SET state = 'left', left_at = now()
       WHERE conversation_id = ${conversationId} AND user_id = ${leaver.id}`;

    const media = await get(leaverSession, byteUrl(upload.id));
    const messages = await get(leaverSession, `/theta/conversations/${conversationId}/messages`);
    const mediaOpen = media.statusCode === 200;
    const messagesOpen = messages.statusCode === 200;
    expect(
      mediaOpen,
      `media says ${media.statusCode}, the DM domain says ${messages.statusCode} — ` +
        "the two must not disagree about the same predicate",
    ).toBe(messagesOpen);
  });

  /**
   * A soft-deleted post's attachment stops being reachable (media.ts:147 checks
   * `pst.deleted_at IS NULL`). The DM branch has no such check on `messages`,
   * and `messages.deleted_at` exists (schema/conversations.ts:138). Asserted so
   * the asymmetry is a decision rather than an oversight.
   */
  it("stop serving an attachment whose only reference was deleted", async () => {
    const upload = await seedUpload({ userId: victim.id });
    const postId = await createPost({
      groupId: openGroup.id,
      authorId: victim.id,
      bodyRaw: "slettes",
    });
    await attachToPost(postId, upload.id);
    expect((await get(null, byteUrl(upload.id))).statusCode).toBe(SERVED);

    await admin`UPDATE posts SET deleted_at = now() WHERE id = ${postId}`;
    forgetPublicMedia();
    expect((await get(null, byteUrl(upload.id))).statusCode).toBe(404);
    // The uploader keeps their own file — that is the "nothing references it"
    // row of the tier table, not a leak.
    expect((await get(victimSession, byteUrl(upload.id))).statusCode).toBe(SERVED);
  });

  it("stop serving a DM attachment whose message was deleted", async () => {
    const upload = await seedUpload({ userId: attacker.id });
    const partner = await createUser({ active: true });
    const partnerSession = await signIn(partner.id);
    const conversationId = await seedConversation([attacker.id, partner.id]);
    const messageId = await seedDmAttachment(conversationId, attacker.id, upload.id);

    expect((await get(partnerSession, byteUrl(upload.id))).statusCode).toBe(SERVED);
    await admin`UPDATE messages SET deleted_at = now() WHERE id = ${messageId}`;
    expect((await get(partnerSession, byteUrl(upload.id))).statusCode).toBe(404);
  });

  /** An upload nothing points at belongs to its uploader, and to nobody else. */
  it("give an unreferenced upload to its uploader only", async () => {
    const orphan = await seedUpload({ userId: victim.id });
    expect((await get(null, byteUrl(orphan.id))).statusCode).toBe(404);
    expect((await get(attackerSession, byteUrl(orphan.id))).statusCode).toBe(404);
    expect((await get(victimSession, byteUrl(orphan.id))).statusCode).toBe(SERVED);
    expect((await get(staffSession, byteUrl(orphan.id))).statusCode).toBe(404);

    const nobodys = await seedUpload({ userId: null });
    expect((await get(victimSession, byteUrl(nobodys.id))).statusCode).toBe(404);
    expect((await get(staffSession, byteUrl(nobodys.id))).statusCode).toBe(404);
  });
});

// STAFF — what was sent to them, and nothing else

describe("platform staff", () => {
  /**
   * Being Theta staff is not a key to every group. Staff see the files sent to
   * them as feedback; a photo in a group they are not in is as closed to them
   * as to anybody.
   */
  it("do not see a photo in a group they are not in", async () => {
    const secret = await secretPhoto();
    expect((await get(staffSession, byteUrl(secret.id))).statusCode).toBe(404);
  });

  /**
   * Not even once it is reported: /admin/reports shows a reported post's
   * pictures as SIGNED urls (`app_staff_post_attachments`), so the plain route
   * owes staff nothing for it.
   */
  it("do not get a reported post's photo through the plain route", async () => {
    const upload = await seedUpload({ userId: victim.id });
    const postId = await createPost({ groupId: secretGroup.id, authorId: victim.id, bodyRaw: "opslag" });
    await attachToPost(postId, upload.id);
    await admin`
      INSERT INTO content_reports (post_id, root_post_id, kind, group_id, group_name, reported_by_id, reported_user_id, category)
      VALUES (${postId}, ${postId}, 'post', ${secretGroup.id}, 'g', ${victim.id}, ${victim.id}, 'other')`;
    expect((await get(staffSession, byteUrl(upload.id))).statusCode).toBe(404);
  });

  it("see the pictures and voice memo sent to them as feedback", async () => {
    const image = await seedUpload({ userId: victim.id });
    const voice = await seedUpload({ userId: victim.id });
    const rows = await admin<{ id: number }[]>`
      INSERT INTO feedbacks (user_id, message, voice_upload_id) VALUES (${victim.id}, 'hej', ${voice.id}) RETURNING id`;
    await admin`INSERT INTO feedback_uploads (feedback_id, upload_id) VALUES (${Number(rows[0]!.id)}, ${image.id})`;
    expect((await get(staffSession, byteUrl(image.id))).statusCode).toBe(SERVED);
    expect((await get(staffSession, byteUrl(voice.id))).statusCode).toBe(SERVED);
    expect((await get(attackerSession, byteUrl(image.id))).statusCode).toBe(404);
  });

  it("see the pictures of feedback written before the files were referenced", async () => {
    const image = await seedUpload({ userId: victim.id });
    await admin`INSERT INTO feedbacks (user_id, message, image_urls) VALUES (${victim.id}, 'gammel', ARRAY[${image.storageUrl}])`;
    expect((await get(staffSession, byteUrl(image.id))).statusCode).toBe(SERVED);
  });
});

// F. ENUMERATION — a refusal must not describe what it is refusing

describe("enumeration", () => {
  it("answers identically for an upload that does not exist and one that is not yours", async () => {
    const secret = await secretPhoto();
    const missing = secret.id + 10_000_000;

    const denied = await get(attackerSession, byteUrl(secret.id));
    const absent = await get(attackerSession, byteUrl(missing));

    expect(denied.statusCode).toBe(absent.statusCode);
    /**
     * BYTE-IDENTICAL once `meta.requestId` is masked. §1.1 puts a fresh id on
     * every v1 response by design — it is the one string a user can quote in a
     * support thread — so it differs between any two responses and is not what
     * this test is about. Nothing else in a 404 body varies.
     */
    const strip = (b: string) => b.replace(/"requestId":"[^"]*"/, '"requestId":"*"');
    expect(strip(denied.body)).toBe(strip(absent.body));
    for (const header of ["content-type", "cache-control", "etag", "vary"]) {
      expect(denied.headers[header], header).toBe(absent.headers[header]);
    }
  });

  it("never answers 403, on any media address", async () => {
    const secret = await secretPhoto();
    for (const url of [
      byteUrl(secret.id),
      rendition(secret.id, "s48"),
      secret.storageUrl,
      `/uploads/default/optimized/1X/${secret.sha1}_48.png`,
    ]) {
      expect((await get(attackerSession, url)).statusCode, url).not.toBe(403);
    }
  });
});

// G. The upload side.

describe("what gets in", () => {
  async function upload(
    session: string,
    filename: string,
    bytes: Buffer,
  ): Promise<{ statusCode: number; body: string; id?: number | undefined }> {
    const boundary = "----thetaprobe";
    /**
     * THE SCOPE FIELD COMES FIRST, and that ordering is not cosmetic: the
     * handler drains the whole body before reading a field, but @fastify/busboy
     * only populates `part.fields` for parts that have already ARRIVED, so a
     * scope written after the file is a field the route cannot see.
     */
    const head = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="scope"\r\n\r\n` +
        `{"type":"avatar"}\r\n` +
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; ` +
        `filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
    );
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
    /**
     * `POST /uploads.json` is deleted; `POST /api/v1/uploads` owns this. The
     * SCOPE is required (§1.12) — an upload declares what it may be attached
     * to before anything can attach it, which is the fix for the cross-scope
     * laundering section A probes — and `avatar` is the one scope any
     * signed-in caller may name with no target.
     */
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/uploads",
      headers: {
        cookie: session,
        "x-theta-client": "theta-test/1.0",
        "idempotency-key": randomUUID(),
        "content-type": `multipart/form-data; boundary=${boundary}`,
      },
      payload: Buffer.concat([head, bytes, tail]),
    });
    let id: number | undefined;
    try {
      id = JSON.parse(res.body).data?.id;
    } catch {
      id = undefined;
    }
    return { statusCode: res.statusCode, body: res.body, id };
  }

  /**
   * MOVED HERE BY STEP 4, from test/uploads.test.ts
   *
   * These three drove `POST /uploads.json`. The route is deleted and
   * `POST /api/v1/uploads` owns the write, but `modules/uploads/hygiene.ts` —
   * the thing they are actually about — is unchanged and shared by both. They
   * are here rather than lost because each names a property nothing else in
   * the suite asserts, and each one is a privacy or an integrity claim rather
   * than a wire-format one.
   */

  it("strips EXIF, including GPS, from an image that carries it", async () => {
    const original = await sharp({
      create: { width: 100, height: 80, channels: 3, background: { r: 200, g: 40, b: 40 } },
    })
      .withExif({
        IFD0: { Software: "theta-test", Copyright: "theta" },
        // The GPS block — the one that says WHERE THE PHOTO WAS TAKEN — is
        // IFD3 in libvips' numbering. sharp 0.35.6 refuses keys that are not
        // `IFD<n>`, so the old `GPSIFD` spelling (silently ignored before)
        // now throws.
        IFD3: {
          GPSLatitudeRef: "N",
          GPSLatitude: "55/1 40/1 0/1",
          GPSLongitudeRef: "E",
          GPSLongitude: "12/1 34/1 0/1",
        },
      })
      .jpeg()
      .toBuffer();
    expect((await sharp(original).metadata()).exif).toBeDefined();

    const res = await upload(attackerSession, "ferie.jpg", original);
    expect(res.statusCode, res.body).toBe(201);

    const stored = await storedBytesOf(res.id!);
    expect((await sharp(stored).metadata()).exif).toBeUndefined();
    /**
     * Re-encoded, so it is NOT the same bytes — and the sha1 in the storage
     * path is the sha1 of WHAT WE STORED, not of what arrived. If those two
     * ever came apart, a second uploader of the same original would address
     * somebody else's stripped copy.
     */
    expect(stored.equals(original)).toBe(false);
    const url = await storageUrlOf(res.id!);
    expect(createHash("sha1").update(stored).digest("hex")).toBe(
      url.split("/").pop()!.replace(".jpg", ""),
    );
  });

  it("leaves a clean image byte-identical rather than re-encoding it", async () => {
    const bytes = await pngBytes(80, 60);
    const res = await upload(attackerSession, "ren.png", bytes);
    expect(res.statusCode, res.body).toBe(201);
    expect((await storedBytesOf(res.id!)).equals(bytes)).toBe(true);
  });

  /**
   * TWO ROWS, ONE FILE. The storage key is the content hash, so the same photo
   * uploaded twice is written once — but each uploader gets their OWN row,
   * because an upload's visibility is derived from what REFERENCES it and two
   * people's references are two different answers. Collapsing them onto one
   * row would make one person's attachment decide the other's ACL.
   */
  it("gives two members who upload the same photo a row each", async () => {
    const bytes = await pngBytes(64, 64);
    const mine = await upload(victimSession, "delt.png", bytes);
    const theirs = await upload(attackerSession, "delt.png", bytes);
    expect(mine.statusCode, mine.body).toBe(201);
    expect(theirs.statusCode, theirs.body).toBe(201);
    expect(mine.id).not.toBe(theirs.id);
    // Same bytes, so the same STORAGE key: one file on disk, two rows over it.
    expect(await storageUrlOf(mine.id!)).toBe(await storageUrlOf(theirs.id!));
  });

  /** `uploads.url` for a row — the canonical storage path. */
  async function storageUrlOf(id: number): Promise<string> {
    const rows = await admin<{ url: string }[]>`SELECT url FROM uploads WHERE id = ${id}`;
    return rows[0]!.url;
  }

  /** …and the bytes actually written under it. */
  async function storedBytesOf(id: number): Promise<Buffer> {
    const url = await storageUrlOf(id);
    return readFile(join(root, url.slice("/uploads/".length)));
  }

  it("positive control: a real PNG is accepted", async () => {
    const res = await upload(attackerSession, "rigtigt.png", await pngBytes(20, 20));
    // 201 on `POST /api/v1/uploads`; the legacy `POST /uploads.json` said 200.
    expect(res.statusCode, res.body).toBe(201);
    expect(res.id).toBeGreaterThan(0);
  });

  /**
   * The extension comes from the FILENAME and the content type is derived from
   * it (hygiene.ts:82-90, mime.ts:53-57); the bytes are never sniffed. For a
   * RASTER extension sharp has to parse them, which is what stops a `.png` that
   * is really HTML.
   */
  it("refuses a file whose bytes are not what its extension claims", async () => {
    const html = Buffer.from("<html><script>alert(document.domain)</script></html>");
    for (const name of ["angreb.png", "angreb.jpg", "angreb.gif", "angreb.webp"]) {
      const res = await upload(attackerSession, name, html);
      expect(res.statusCode, `${name} was accepted`).toBeGreaterThanOrEqual(400);
    }
  });

  it("refuses an extension outside the configured allowlist", async () => {
    for (const name of ["angreb.html", "angreb.htm", "angreb.js", "angreb.exe", "angreb.php", "angreb"]) {
      const res = await upload(attackerSession, name, Buffer.from("x"));
      expect(res.statusCode, `${name} was accepted`).toBeGreaterThanOrEqual(400);
    }
  });

  /**
   * THE BOMB GUARD reads the header's declared dimensions and refuses before
   * anything allocates a framebuffer (hygiene.ts:140-155). A hand-built PNG
   * header claiming 100000x100000 is ~70 bytes and would be 40 GB decoded.
   */
  it("refuses a decompression bomb from its header, not from its size", async () => {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(100_000, 0);
    ihdr.writeUInt32BE(100_000, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 2; // truecolour
    const chunk = Buffer.concat([
      Buffer.from([0, 0, 0, 13]),
      Buffer.from("IHDR"),
      ihdr,
      Buffer.alloc(4), // CRC — sharp rejects on parse either way
    ]);
    const bomb = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk,
    ]);
    const res = await upload(attackerSession, "bombe.png", bomb);
    expect(res.statusCode, res.body).toBeGreaterThanOrEqual(400);
  });

  it("refuses a file over the configured limit", async () => {
    // The multipart parser stops at the limit while the body is still arriving.
    // An IMAGE, because that is the 10 MB class: attachments go to 100 MB
    // (OSO-700) and an 11 MB PDF is now a file the server takes.
    const huge = Buffer.alloc(11 * 1024 * 1024, 0x41);
    const res = await upload(attackerSession, "stor.png", huge);
    expect(res.statusCode, res.body).toBeGreaterThanOrEqual(400);
  });

  /**
   * The storage key is the sha1, so a filename cannot address anything — but it
   * is echoed into `content-disposition` and into markdown alt text, so it must
   * come back sanitised and must not have written anywhere.
   */
  it("sanitises a filename and never lets it reach the filesystem", async () => {
    const before = await readdir(root).catch(() => [] as string[]);
    const names = [
      "../../../../etc/passwd.png",
      "..\\..\\windows\\system32\\evil.png",
      "/absolutely/rooted.png",
      "ned skjult.png",
      `${"a".repeat(400)}.png`,
    ];
    for (const name of names) {
      const res = await upload(attackerSession, name, await pngBytes(16, 16));
      expect(res.statusCode, `${JSON.stringify(name)}: ${res.body}`).toBe(201);
      // camelCase, inside the envelope (§1.2 / D2).
      const stored = JSON.parse(res.body).data.filename as string;
      expect(stored).not.toContain("/");
      expect(stored).not.toContain("\\");
      expect(stored).not.toContain(" ");
      expect(stored.length).toBeLessThanOrEqual(255);
    }
    // The store's top level gained nothing but `default/`.
    expect(new Set(await readdir(root))).toEqual(new Set([...before, "default"]));
  });

  /**
   * SVG IS IN THE DEFAULT ALLOWLIST (config.ts:241-245) and is deliberately not
   * parsed (hygiene.ts:41-45): the XSS defence is at SERVE time. Assert the
   * headers that are that defence, because they are the whole of it.
   *
   * NOTE THE LIMIT OF THIS TEST, which cannot be closed from here: those headers
   * are attached to the RESPONSE THIS PROCESS SENDS. On the two redirect paths
   * (public tier with `UPLOADS_PUBLIC_BASE_URL`, and protected tier with
   * `MEDIA_PROTECTED_DELIVERY=presign`) the browser follows a 302 and the OBJECT
   * STORE serves the bytes with only its own headers — no `nosniff`, no sandbox
   * CSP. Production runs both of those paths against SeaweedFS, which is not
   * reachable from this host.
   */
  it("serves an SVG with the headers that are its only XSS defence", async () => {
    const svg = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(document.domain)</script></svg>`,
    );
    const created = await upload(attackerSession, "angreb.svg", svg);
    expect(created.statusCode, created.body).toBe(201);

    /**
     * FOLLOW THE REDIRECT. `GET /uploads/{id}/content` authorizes and then 302s
     * to the media URL; the headers under test are attached by `deliverMedia`
     * on the response that carries the BYTES, which is the second hop. The
     * legacy `/theta/media/<id>` streamed in one hop, which is why this used to
     * read them off the first response.
     */
    const res = await follow(attackerSession, byteUrl(created.id!));
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(String(res.headers["content-security-policy"])).toContain("sandbox");
    expect(String(res.headers["content-disposition"])).toContain("inline");
  });

  /**
   * A GIF/JavaScript polyglot is a real image, so it is accepted — correctly.
   * What matters is that it is served as an image and cannot be executed as a
   * script from our origin.
   */
  it("serves a polyglot as the image it is", async () => {
    const gif = await sharp({
      create: { width: 8, height: 8, channels: 3, background: { r: 1, g: 2, b: 3 } },
    })
      .gif()
      .toBuffer();
    const polyglot = Buffer.concat([gif, Buffer.from("/*\nalert(1)\n*/")]);
    const created = await upload(attackerSession, "polyglot.gif", polyglot);
    if (created.statusCode === 201) {
      const res = await follow(attackerSession, byteUrl(created.id!));
      expect(res.headers["content-type"]).toContain("image/gif");
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
    }
  });

  /**
   * An upload requires a session — an open one is free storage for the internet
   * (uploads.ts:85-88).
   */
  it("refuses an anonymous upload", async () => {
    const boundary = "----thetaprobe";
    const res = await app.inject({
      method: "POST",
      url: "/uploads.json",
      headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
      payload: `--${boundary}--\r\n`,
    });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
  });
});
